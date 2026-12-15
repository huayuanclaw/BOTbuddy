"""
频道功能模块 - 处理 QQ 频道（Guild / Channel）事件

事件覆盖（依据 QQ Bot API v2 官方文档 https://bot.q.qq.com/wiki/）：

频道结构：
  - GUILD_CREATE                频道创建 / 机器人加入频道
  - GUILD_UPDATE                频道资料变更
  - GUILD_DELETE                频道删除 / 机器人退出频道
  - CHANNEL_CREATE              子频道创建
  - CHANNEL_UPDATE              子频道修改
  - CHANNEL_DELETE              子频道删除

频道成员：
  - GUILD_MEMBER_ADD            成员加入
  - GUILD_MEMBER_REMOVE         成员离开
  - GUILD_MEMBER_UPDATE         成员资料变更

消息（私域 / 公域）：
  - AT_MESSAGE_CREATE           公域 @机器人（已在 message_handler 处理）
  - MESSAGE_CREATE              频道内全部消息
  - MESSAGE_DELETE              频道消息被撤回
  - PUBLIC_MESSAGE_DELETE       公域消息撤回
  - DIRECT_MESSAGE_CREATE       频道私信（已在 message_handler 处理）
  - DIRECT_MESSAGE_DELETE       频道私信撤回

表态（表情反应）：
  - MESSAGE_REACTION_ADD        添加表态
  - MESSAGE_REACTION_REMOVE     删除表态

审核：
  - MESSAGE_AUDIT_PASS          消息审核通过
  - MESSAGE_AUDIT_REJECT        消息审核不通过

论坛（频道内论坛）：
  - FORUM_THREAD_CREATE / UPDATE / DELETE   主题增删改
  - FORUM_POST_CREATE / DELETE              帖子增删
  - FORUM_REPLY_CREATE / DELETE             回复增删

公域论坛：
  - OPEN_FORUM_THREAD_CREATE / UPDATE / DELETE
  - OPEN_FORUM_POST_CREATE / DELETE
  - OPEN_FORUM_REPLY_CREATE / DELETE

音频（语音频道）：
  - AUDIO_START / FINISH        音频开始 / 结束
  - AUDIO_ON_MIC / OFF_MIC      机器人上麦 / 下麦

互动：
  - INTERACTION_CREATE          互动事件

设计原则：
  1. 默认只记录日志 + 缓存变更，不主动给每个事件都发消息（避免刷屏）
  2. 所有主动行为可由 channel.yaml 配置开关控制
  3. 与 group_features 对称：节流、缓存、白名单探测禁用、CDN 头像降级
  4. 关注「高价值」事件：欢迎 / 表态统计 / 论坛通知 / 麦序提醒
"""
import time
import uuid
import os
from datetime import datetime

from src.modules.bot_api import bot_api
from src.utils.config import config
from src.utils.logger import logger


# ═══════════════════════════════════════════════════════════════
# 配置文件（来自 config.{yaml|prod.yaml} 的 channel: 段）
# ═══════════════════════════════════════════════════════════════
def _ch_cfg() -> dict:
    """读取 channel 配置（懒加载，避免 config.load() 之前读取）"""
    return config.get("channel", default={}) or {}


# ═══════════════════════════════════════════════════════════════
# 节流：key = (guild_id, scene)
# ═══════════════════════════════════════════════════════════════
_last_push: dict = {}  # {(guild_id, scene): ts}


def _throttle_ok(guild_id: str, scene: str, seconds: int) -> bool:
    """节流：同一 (guild, scene) 在 seconds 秒内只放行一次"""
    seconds = seconds or 30
    key = (guild_id, scene)
    last = _last_push.get(key, 0)
    now = time.time()
    if now - last < seconds:
        return False
    _last_push[key] = now
    return True


# ═══════════════════════════════════════════════════════════════
# 成员 / 频道缓存
# ═══════════════════════════════════════════════════════════════
# 频道成员：(guild_id, user_id) -> {nickname, joined_at, role, avatar_url, saved_at}
_MEMBER_TTL = 24 * 3600
_member_cache: dict = {}

# 频道信息：guild_id -> {name, member_count, owner_id, saved_at}
_GUILD_TTL = 30 * 60   # 30 分钟
_guild_cache: dict = {}

# 白名单接口禁用开关：首次探测到 11253 / 40012010 后永久禁用该实时查询，
# 避免每次事件都打一次必败的 API 请求刷 WARNING 日志。申请到白名单重启即恢复。
_member_api_disabled = False
_guild_api_disabled = False


# ═══════════════════════════════════════════════════════════════
# 表态统计：message_id -> {emoji_id: count}
# ═══════════════════════════════════════════════════════════════
_reaction_stats: dict = {}
_REACTION_STATS_MAX = 5000   # 最多保留最近 N 条消息的表态统计


# ═══════════════════════════════════════════════════════════════
# 论坛主题缓存（用于给用户查"频道里有哪些主题"等场景）
# ═══════════════════════════════════════════════════════════════
# channel_id -> [thread_id, ...]（LRU 简化版）
_recent_threads: dict = {}
_RECENT_THREADS_MAX = 200


# ═══════════════════════════════════════════════════════════════
# 头像 CDN（绕过 11253 限制）
# ═══════════════════════════════════════════════════════════════
_QQ_AVATAR_BASE = "https://thirdqq.qlogo.cn/qqapp"
_APP_ID_CACHE = ""


def _get_app_id() -> str:
    global _APP_ID_CACHE
    if _APP_ID_CACHE:
        return _APP_ID_CACHE
    _APP_ID_CACHE = (
        os.getenv("QQ_APP_ID")
        or (config.get("bot", "app_id") or "")
        or ""
    )
    return _APP_ID_CACHE


def _get_member_avatar_url(user_id: str, size: int = 100) -> str:
    """频道成员头像 URL（QQ 开放平台 CDN，无需鉴权）

    规则：https://thirdqq.qlogo.cn/qqapp/{appid}/{user_id}/{size}
    size: 0=原图 / 40 / 100 / 640
    """
    appid = _get_app_id()
    if not appid or not user_id:
        return ""
    return f"{_QQ_AVATAR_BASE}/{appid}/{user_id}/{size}"


# ═══════════════════════════════════════════════════════════════
# 缓存读写
# ═══════════════════════════════════════════════════════════════
def _cache_get(guild_id: str, user_id: str) -> dict | None:
    v = _member_cache.get((guild_id, user_id))
    if not v:
        return None
    if time.time() - v.get("saved_at", 0) > _MEMBER_TTL:
        _member_cache.pop((guild_id, user_id), None)
        return None
    return v


def _cache_put(guild_id: str, user_id: str, **fields):
    key = (guild_id, user_id)
    if key in _member_cache:
        _member_cache[key].update(fields)
        _member_cache[key]["saved_at"] = time.time()
    else:
        fields["saved_at"] = time.time()
        _member_cache[key] = fields


def record_member(guild_id: str, user_id: str, nickname: str = None,
                  avatar_url: str = None, joined_at: int = None):
    """公开 API：把频道成员昵称 / 头像写入缓存（供 message_handler 调用）"""
    if not guild_id or not user_id:
        return
    fields = {}
    if nickname:
        fields["nickname"] = nickname
    if avatar_url:
        fields["avatar_url"] = avatar_url
    if joined_at:
        fields["joined_at"] = joined_at
    if fields:
        _cache_put(guild_id, user_id, **fields)


# ═══════════════════════════════════════════════════════════════
# 频道信息缓存
# ═══════════════════════════════════════════════════════════════
def _guild_cache_get(guild_id: str) -> dict | None:
    v = _guild_cache.get(guild_id)
    if not v:
        return None
    if time.time() - v.get("saved_at", 0) > _GUILD_TTL:
        _guild_cache.pop(guild_id, None)
        return None
    return v


def _guild_cache_put(guild_id: str, **fields):
    if guild_id in _guild_cache:
        _guild_cache[guild_id].update(fields)
        _guild_cache[guild_id]["saved_at"] = time.time()
    else:
        fields["saved_at"] = time.time()
        _guild_cache[guild_id] = fields


# ═══════════════════════════════════════════════════════════════
# 解析频道成员：缓存 → API 实时查询 → CDN 头像降级
# ═══════════════════════════════════════════════════════════════
async def resolve_member(guild_id: str, user_id: str) -> dict:
    """获取频道成员信息

    返回 dict：{nickname, joined_at, avatar_url, mention}
    降级：拿不到 nickname 时返回 ""（由调用方决定如何展示）
    """
    global _member_api_disabled
    fallback_avatar = _get_member_avatar_url(user_id)

    cached = _cache_get(guild_id, user_id)
    if cached and cached.get("nickname"):
        return {
            "nickname": cached.get("nickname", ""),
            "joined_at": cached.get("joined_at", 0),
            "avatar_url": cached.get("avatar_url") or fallback_avatar,
            "mention": cached.get("nickname", ""),
        }

    # 缓存缺失或没昵称 → 实时查（如果还没被白名单禁用）
    if not _member_api_disabled:
        try:
            data = await bot_api.get_guild_member(guild_id, user_id)
            err = (
                data.get("errcode")
                or data.get("code")
                or data.get("retcode")
                or data.get("err_code")
            )
            if not err and data:
                nick = (
                    data.get("nickname")
                    or data.get("user", {}).get("username", "")
                    or ""
                )
                joined_at = int(data.get("joined_at", 0))
                avatar = (
                    data.get("avatar_url")
                    or data.get("avatar")
                    or fallback_avatar
                )
                if nick:
                    _cache_put(
                        guild_id, user_id,
                        nickname=nick, joined_at=joined_at, avatar_url=avatar,
                    )
                    return {
                        "nickname": nick,
                        "joined_at": joined_at,
                        "avatar_url": avatar,
                        "mention": nick,
                    }
            elif str(err) in ("11253", "40012010"):
                _member_api_disabled = True
                logger.info(
                    f"[频道功能] 频道成员查询无权限（errcode={err}），"
                    f"已永久降级用 CDN 头像+缓存昵称，后续不再请求该接口。"
                    f"如需真名请申请「获取频道成员信息」白名单。"
                )
        except Exception as e:
            logger.debug(f"[频道功能] 查询频道成员异常: {e}")

    # 兜底：缓存里可能有 avatar 但没 nickname
    if cached and cached.get("avatar_url"):
        return {
            "nickname": "",
            "joined_at": cached.get("joined_at", 0),
            "avatar_url": cached.get("avatar_url"),
            "mention": "一位频道成员",
        }
    return {
        "nickname": "",
        "joined_at": 0,
        "avatar_url": fallback_avatar,
        "mention": "一位频道成员",
    }


async def resolve_guild_name(guild_id: str) -> str:
    """解析频道名：缓存 → /guilds/{id} 实时查 → yaml 降级"""
    global _guild_api_disabled
    cached = _guild_cache_get(guild_id)
    if cached and cached.get("name"):
        return cached["name"]

    if not _guild_api_disabled:
        try:
            data = await bot_api.get_guild(guild_id)
            err = data.get("errcode") or data.get("code")
            if not err and data:
                name = data.get("name") or data.get("guild_name") or ""
                if name:
                    _guild_cache_put(guild_id, name=name, owner_id=data.get("owner_id", ""))
                    return name
            elif str(err) in ("11253", "40012010"):
                _guild_api_disabled = True
                logger.info(
                    f"[频道功能] 频道详情查询无权限（errcode={err}），"
                    f"已永久降级用 yaml 频道名。"
                )
        except Exception as e:
            logger.debug(f"[频道功能] 查询频道详情异常: {e}")

    yaml_fallback = (_ch_cfg().get("default_guild_name") or "").strip()
    return yaml_fallback or "本频道"


# ═══════════════════════════════════════════════════════════════
# 发送辅助：失败时不抛、不刷错误（频道主动消息可能被审计拦）
# ═══════════════════════════════════════════════════════════════
async def _safe_send_channel(channel_id: str, content: str = "",
                             markdown: dict = None,
                             message_reference_id: str = None,
                             scene: str = "channel") -> bool:
    """安全发送频道消息（带日志）"""
    try:
        result = await bot_api.send_channel_message(
            channel_id=channel_id,
            content=content,
            markdown=markdown,
        )
        ok = (
            result is not None
            and not (isinstance(result, dict)
                     and (result.get("errcode") or result.get("code")))
        )
        if ok:
            logger.info(f"[频道功能] {scene} 已发送到 channel={channel_id[:16]}...")
        else:
            errcode = (
                (result or {}).get("errcode")
                or (result or {}).get("code")
                or "?"
            )
            logger.warning(
                f"[频道功能] {scene} 发送失败 channel={channel_id[:16]}... "
                f"errcode={errcode}（可能是审计拦截或无权限）"
            )
        return ok
    except Exception as e:
        logger.error(f"[频道功能] {scene} 发送异常: {e}")
        return False


def _format_ts(ts: int) -> str:
    if not ts:
        return "未知"
    try:
        return datetime.fromtimestamp(ts).strftime("%Y-%m-%d %H:%M:%S")
    except Exception:
        return str(ts)


# ═══════════════════════════════════════════════════════════════
# 欢迎卡片（GUILD_MEMBER_ADD）
# ═══════════════════════════════════════════════════════════════
async def _send_welcome_card(data: dict):
    """发送新人欢迎卡片到指定子频道"""
    guild_id = data.get("guild_id", "")
    user_id = data.get("user_id") or (data.get("user") or {}).get("id", "")
    op_user_id = data.get("op_user_id") or ""
    channel_id = data.get("channel_id", "")

    if not guild_id or not user_id:
        return

    cfg = _ch_cfg()
    if not cfg.get("welcome_enabled", False):
        logger.debug(f"[频道功能] welcome_enabled=false，跳过欢迎 guild={guild_id}")
        return

    # 节流：同频道 60s 内只放一条欢迎
    if not _throttle_ok(guild_id, "welcome", cfg.get("welcome_throttle_seconds", 60)):
        logger.debug(f"[频道功能] 欢迎被节流 guild={guild_id}")
        return

    # 没有默认子频道则无法主动发消息（被动回复需要 msg_id，事件里没）
    target_channel = channel_id or cfg.get("default_channel_id", "")
    if not target_channel:
        logger.info(
            f"[频道功能] 欢迎需主动推送但未配置 default_channel_id，"
            f"guild={guild_id} 跳过主动欢迎。"
        )
        return

    member = await resolve_member(guild_id, user_id)
    guild_name = await resolve_guild_name(guild_id)

    mention = member["mention"] or "新成员"
    inviter_text = ""
    if op_user_id:
        inviter = await resolve_member(guild_id, op_user_id)
        inviter_text = f"（邀请人：{inviter['mention'] or '一位群友'}）"

    # 头像 markdown：QQ markdown 要求尺寸 hint
    avatar_md = (
        f"![avatar #100px #100px]({member['avatar_url']})"
        if member.get("avatar_url") else ""
    )
    nickname_line = (
        f"🆔 昵称：{mention}" if member["nickname"] else "🆔 昵称：新成员（待发言后自动显示）"
    )

    content = (
        f"{avatar_md}\n"
        f"🎉 欢迎 **{mention}** 加入「{guild_name}」{inviter_text}\n"
        f"\n"
        f"{nickname_line}\n"
        f"\n"
        f"🌱 我是 BOTbuddy，直接 @ 我可以问养花问题噢～\n"
        f"📋 发送 `帮助` 查看全部功能。"
    )

    await _safe_send_channel(
        target_channel, content=content, scene="guild_member_welcome"
    )


# ═══════════════════════════════════════════════════════════════
# 论坛事件通用辅助
# ═══════════════════════════════════════════════════════════════
def _parse_forum_event(data: dict) -> dict:
    """把论坛事件体归一为 {guild_id, channel_id, author_id, title, content, thread_id, post_id, reply_id}"""
    info = data.get("info") if isinstance(data.get("info"), dict) else {}
    guild_id = data.get("guild_id", "")
    channel_id = data.get("channel_id", "")
    author_id = data.get("author_id", "")
    title = data.get("title", "") or info.get("title", "")
    content = data.get("content", "") or info.get("content", "")
    thread_id = data.get("thread_id", "") or data.get("id", "")
    post_id = data.get("post_id", "")
    reply_id = data.get("reply_id", "")
    return {
        "guild_id": guild_id,
        "channel_id": channel_id,
        "author_id": author_id,
        "title": title,
        "content": content,
        "thread_id": thread_id,
        "post_id": post_id,
        "reply_id": reply_id,
    }


async def _maybe_forum_notify(scene: str, data: dict, action_label: str):
    """论坛事件：可选轻量通知（开关控制）"""
    cfg = _ch_cfg()
    if not cfg.get("forum_notify_enabled", False):
        return
    info = _parse_forum_event(data)
    if not info["guild_id"]:
        return
    # 论坛通知必须发往【普通文字子频道】。论坛子频道本身（type=10006/10007/10011 等）
    # 不支持普通文本消息（/channels/{id}/messages），发过去会被拒（304026 message id error）。
    # 因此优先用 default_channel_id（应在 config 配成普通文字子频道），未配置时回退到事件子频道，
    # 但若目标就是论坛子频道本身则跳过，避免刷 304026 错误。
    target_channel = cfg.get("default_channel_id") or info["channel_id"]
    if not target_channel:
        return
    if not cfg.get("default_channel_id") and target_channel == info["channel_id"]:
        logger.debug(
            "[频道功能] 论坛通知未配置 default_channel_id 且目标为论坛子频道本身，"
            "跳过发送以避免 304026（在 config 的 channel.default_channel_id 指定一个普通文字子频道即可）"
        )
        return
    if not _throttle_ok(info["guild_id"], f"forum_{scene}", cfg.get("forum_throttle_seconds", 30)):
        return

    # 论坛事件体可能没有作者昵称
    author_id = info["author_id"]
    if author_id:
        try:
            author = await resolve_member(info["guild_id"], author_id)
            author_name = author["mention"] or "某位成员"
        except Exception:
            author_name = "某位成员"
    else:
        author_name = "某位成员"

    title_part = f"《{info['title']}》" if info["title"] else ""
    content = (
        f"📚 **论坛{action_label}**\n"
        f"👤 作者：{author_name}\n"
        f"{title_part}\n"
        f"🔗 thread_id: `{info['thread_id'] or '-'}`"
    )
    await _safe_send_channel(target_channel, content=content, scene=f"forum_{scene}")


# ═══════════════════════════════════════════════════════════════
# 频道事件 Handler - 注册到 gateway
# ═══════════════════════════════════════════════════════════════

# 频道结构（仅记录日志）：频道/子频道增删改
async def on_guild_create(data: dict):
    guild_id = data.get("id", "")
    name = data.get("name", "")
    _guild_cache_put(guild_id, name=name, owner_id=data.get("owner_id", ""))
    logger.info(f"[频道功能] 加入新频道：{name} ({guild_id})")


async def on_guild_update(data: dict):
    guild_id = data.get("id", "")
    name = data.get("name", "")
    if guild_id and name:
        _guild_cache_put(guild_id, name=name)
    logger.info(f"[频道功能] 频道资料变更：{name} ({guild_id})")


async def on_guild_delete(data: dict):
    guild_id = data.get("id", "")
    _guild_cache.pop(guild_id, None)
    logger.info(f"[频道功能] 频道删除/退出：{data.get('name', '')} ({guild_id})")


async def on_channel_create(data: dict):
    guild_id = data.get("guild_id", "")
    name = data.get("name", "")
    logger.info(f"[频道功能] 新建子频道：{name} ({data.get('id', '')}) in guild={guild_id[:12]}...")


async def on_channel_update(data: dict):
    logger.info(f"[频道功能] 子频道修改：{data.get('name', '')} ({data.get('id', '')})")


async def on_channel_delete(data: dict):
    logger.info(f"[频道功能] 子频道删除：{data.get('id', '')}")


# ─────────────────────────────────────────────────────────────
# 频道角色自动授权（新人进频道自动授予默认角色）
# ─────────────────────────────────────────────────────────────
async def get_role_id_by_name(guild_id: str, role_name: str):
    """按名称查找频道身份组 ID，找不到返回 None"""
    try:
        data = await bot_api.get_guild_roles(guild_id)
        roles = data.get("roles", []) if isinstance(data, dict) else (data or [])
        for r in roles:
            if (r.get("name") or "").strip() == role_name.strip():
                return str(r.get("id") or r.get("role_id") or "")
    except Exception as e:
        logger.warning(f"[频道功能] 获取角色列表失败 guild={guild_id[:12]}...: {e}")
    return None


async def auto_grant_newbie_role(guild_id: str, user_id: str):
    """新人进频道自动授权默认角色（配置 channel.admin.newbie_role_name）"""
    cfg = _ch_cfg() or {}
    role_name = cfg.get("admin", {}).get("newbie_role_name", "")
    if not role_name:
        return
    try:
        role_id = await get_role_id_by_name(guild_id, role_name)
        if not role_id:
            logger.info(
                f"[频道功能] 未找到默认角色「{role_name}」，跳过自动授权 "
                f"guild={guild_id[:12]}..."
            )
            return
        res = await bot_api.grant_guild_role(guild_id, user_id, role_id)
        err = (res.get("code") or res.get("errcode") or res.get("retcode"))
        if not err:
            logger.info(
                f"[频道功能] 已为新人 {user_id[:12]}... 授权角色「{role_name}」"
            )
        else:
            logger.warning(
                f"[频道功能] 自动授权角色失败 err={err} guild={guild_id[:12]}..."
            )
    except Exception as e:
        logger.warning(f"[频道功能] 自动授权角色异常: {e}")


# 频道成员
async def on_guild_member_add(data: dict):
    guild_id = data.get("guild_id", "")
    user = data.get("user") or {}
    user_id = user.get("id") or data.get("user_id", "")
    nickname = user.get("username", "")
    avatar = user.get("avatar", "")
    if user_id:
        record_member(
            guild_id, user_id,
            nickname=nickname or None,
            avatar_url=avatar or None,
        )
    # 准备发欢迎需要的 data 字段
    welcome_payload = dict(data)
    welcome_payload.setdefault("user_id", user_id)
    if not welcome_payload.get("channel_id"):
        # 主动推送场景：从配置取默认子频道
        welcome_payload["channel_id"] = (
            _ch_cfg().get("default_channel_id", "")
        )
    await _send_welcome_card(welcome_payload)
    # 新人自动授权默认角色（如配置 channel.admin.newbie_role_name）
    await auto_grant_newbie_role(guild_id, user_id)
    logger.info(f"[频道功能] 成员加入：{nickname or user_id} → guild={guild_id[:12]}...")


async def on_guild_member_remove(data: dict):
    guild_id = data.get("guild_id", "")
    user = data.get("user") or {}
    user_id = user.get("id") or data.get("user_id", "")
    nickname = user.get("username", "") or (_cache_get(guild_id, user_id) or {}).get("nickname", "")
    # 清掉缓存
    _member_cache.pop((guild_id, user_id), None)

    cfg = _ch_cfg()
    if not cfg.get("leave_enabled", False):
        return
    if not _throttle_ok(guild_id, "leave", cfg.get("leave_throttle_seconds", 60)):
        return

    channel_id = data.get("channel_id") or cfg.get("default_channel_id", "")
    if not channel_id:
        logger.debug(f"[频道功能] 离开事件但无 default_channel_id，跳过主动通知")
        return
    guild_name = await resolve_guild_name(guild_id)
    display = nickname or "一位频道成员"
    avatar_md = (
        f"![avatar #100px #100px]({_get_member_avatar_url(user_id)})"
        if user_id else ""
    )
    content = (
        f"{avatar_md}\n"
        f"👋 **{display}** 离开了频道「{guild_name}」\n"
        f"\n"
        f"📌 方式：{(data.get('op_user_id') and '被移除') or '主动离开'}"
    )
    await _safe_send_channel(channel_id, content=content, scene="guild_member_leave")


async def on_guild_member_update(data: dict):
    guild_id = data.get("guild_id", "")
    user = data.get("user") or {}
    user_id = user.get("id") or data.get("user_id", "")
    nickname = user.get("username", "")
    avatar = user.get("avatar", "")
    if user_id:
        record_member(
            guild_id, user_id,
            nickname=nickname or None,
            avatar_url=avatar or None,
        )
    logger.debug(
        f"[频道功能] 成员资料更新 nickname={nickname!r} "
        f"guild={guild_id[:12]}... user={user_id[:12]}..."
    )


# 消息事件（MESSAGE_CREATE / DELETE / PUBLIC_MESSAGE_DELETE / DIRECT_MESSAGE_DELETE）
async def on_message_create(data: dict):
    """频道全部消息（用于日志记录 / 关键词监听）

    注意：AT 消息走 AT_MESSAGE_CREATE 走 message_handler.process_message，
    这里仅做"路过日志"——防止 freq 太多，默认不主动回复。
    """
    content = (data.get("content") or "").strip()
    author = data.get("author", {}) or {}
    sender = author.get("username") or author.get("id", "未知")
    guild_id = data.get("guild_id", "")
    channel_id = data.get("channel_id", "")
    if not content:
        return
    # 关键词监听（可选）
    cfg = _ch_cfg()
    if cfg.get("keyword_log_enabled", False):
        logger.info(
            f"[频道消息] {guild_id[:12]}/{channel_id[:12]} "
            f"{sender}: {content[:80]}"
        )


async def on_message_delete(data: dict):
    """频道消息撤回"""
    msg_id = (
        data.get("message", {}).get("id")
        if isinstance(data.get("message"), dict)
        else data.get("id", "")
    )
    op_user_id = data.get("op_user", {}).get("id", "") if isinstance(data.get("op_user"), dict) else ""
    logger.info(
        f"[频道功能] 消息撤回 msg_id={msg_id[:24] if msg_id else '-'}... "
        f"op={op_user_id[:12] if op_user_id else '-'}"
    )


async def on_public_message_delete(data: dict):
    """公域消息撤回"""
    logger.info(f"[频道功能] 公域消息撤回 event")


async def on_direct_message_delete(data: dict):
    """频道私信撤回"""
    logger.info(f"[频道功能] 频道私信撤回 event")


# 表态（表情反应）
async def on_message_reaction_add(data: dict):
    """消息被添加表情表态"""
    msg_id = data.get("message_id", "")
    emoji = data.get("emoji", {}) or {}
    emoji_id = str(emoji.get("id") or emoji.get("name") or "?")
    user_id = data.get("user_id", "")
    # 统计
    if msg_id:
        stats = _reaction_stats.setdefault(msg_id, {})
        stats[emoji_id] = stats.get(emoji_id, 0) + 1
        # 简单 LRU
        if len(_reaction_stats) > _REACTION_STATS_MAX:
            for old in list(_reaction_stats.keys())[:1000]:
                _reaction_stats.pop(old, None)
    logger.info(
        f"[频道功能] 表态+ {emoji_id} by {user_id[:12]}... on msg={msg_id[:24] if msg_id else '-'}..."
    )


async def on_message_reaction_remove(data: dict):
    """消息被删除表情表态"""
    msg_id = data.get("message_id", "")
    emoji = data.get("emoji", {}) or {}
    emoji_id = str(emoji.get("id") or emoji.get("name") or "?")
    user_id = data.get("user_id", "")
    if msg_id and msg_id in _reaction_stats:
        stats = _reaction_stats[msg_id]
        if emoji_id in stats:
            stats[emoji_id] -= 1
            if stats[emoji_id] <= 0:
                stats.pop(emoji_id, None)
    logger.info(
        f"[频道功能] 表态- {emoji_id} by {user_id[:12]}... on msg={msg_id[:24] if msg_id else '-'}..."
    )


def get_reaction_stats(message_id: str) -> dict:
    """获取某消息的表态统计（供命令调用）"""
    return dict(_reaction_stats.get(message_id, {}))


# 审核
async def on_message_audit_pass(data: dict):
    audit_id = (
        data.get("audit_id")
        or data.get("id")
        or data.get("message", {}).get("id", "")
    )
    logger.info(f"[频道功能] 审核通过 audit_id={audit_id}")


async def on_message_audit_reject(data: dict):
    audit_id = (
        data.get("audit_id")
        or data.get("id")
        or data.get("message", {}).get("id", "")
    )
    reason = data.get("reason", "")
    logger.info(
        f"[频道功能] 审核拒绝 audit_id={audit_id} reason={reason!r}"
    )


# 论坛事件（频道内论坛）
async def on_forum_thread_create(data: dict):
    info = _parse_forum_event(data)
    if info["thread_id"]:
        # 记录到最近主题
        rec = _recent_threads.setdefault(info["channel_id"], [])
        rec.append(info["thread_id"])
        if len(rec) > _RECENT_THREADS_MAX:
            del rec[: len(rec) - _RECENT_THREADS_MAX]
    await _maybe_forum_notify("thread_create", data, "新主题")


async def on_forum_thread_update(data: dict):
    await _maybe_forum_notify("thread_update", data, "主题更新")


async def on_forum_thread_delete(data: dict):
    info = _parse_forum_event(data)
    _recent_threads.get(info["channel_id"], []).remove(
        info["thread_id"]
    ) if info["thread_id"] in _recent_threads.get(info["channel_id"], []) else None
    logger.info(
        f"[频道功能] 论坛主题删除 thread_id={info['thread_id']}"
    )


async def on_forum_post_create(data: dict):
    await _maybe_forum_notify("post_create", data, "新帖")


async def on_forum_post_delete(data: dict):
    logger.info(f"[频道功能] 论坛帖子删除 event")


async def on_forum_reply_create(data: dict):
    await _maybe_forum_notify("reply_create", data, "新回复")


async def on_forum_reply_delete(data: dict):
    logger.info(f"[频道功能] 论坛回复删除 event")


# 公域论坛事件（仅做日志）
async def on_open_forum_thread_create(data: dict):
    logger.info(f"[频道功能] 公域论坛-主题创建 event")


async def on_open_forum_thread_update(data: dict):
    logger.info(f"[频道功能] 公域论坛-主题更新 event")


async def on_open_forum_thread_delete(data: dict):
    logger.info(f"[频道功能] 公域论坛-主题删除 event")


async def on_open_forum_post_create(data: dict):
    logger.info(f"[频道功能] 公域论坛-帖子创建 event")


async def on_open_forum_post_delete(data: dict):
    logger.info(f"[频道功能] 公域论坛-帖子删除 event")


async def on_open_forum_reply_create(data: dict):
    logger.info(f"[频道功能] 公域论坛-回复创建 event")


async def on_open_forum_reply_delete(data: dict):
    logger.info(f"[频道功能] 公域论坛-回复删除 event")


# 音频 / 麦
async def on_audio_start(data: dict):
    channel_id = data.get("channel_id", "")
    audio_url = data.get("audio_url", "")
    logger.info(
        f"[频道功能] 音频开始 channel={channel_id[:16]}... url={audio_url[:40]}"
    )


async def on_audio_finish(data: dict):
    channel_id = data.get("channel_id", "")
    logger.info(f"[频道功能] 音频结束 channel={channel_id[:16]}...")


async def on_audio_on_mic(data: dict):
    guild_id = data.get("guild_id", "")
    channel_id = data.get("channel_id", "")
    cfg = _ch_cfg()
    if not cfg.get("mic_notify_enabled", False):
        return
    if not _throttle_ok(guild_id, "audio_mic", cfg.get("mic_throttle_seconds", 60)):
        return
    target = channel_id or cfg.get("default_channel_id", "")
    if not target:
        return
    logger.info(f"[频道功能] 上麦 channel={channel_id}")
    # 默认不发送文字（麦场景通常文字反而不合适）；如果需要可改成发一条提示


async def on_audio_off_mic(data: dict):
    logger.info(f"[频道功能] 下麦 event")


# 互动事件
async def on_interaction_create(data: dict):
    """互动事件（按钮回调、快捷菜单等）

    - 对 type=11/12 调用 PUT /interactions/{id} 回应，避免客户端一直 loading。
    - 如果按钮 custom_id 命中了 md_template 模板，则直接用模板发送覆盖消息。
    """
    typ = data.get("type", "")
    id_ = data.get("id", "")
    scene = data.get("scene", "")
    logger.info(f"[频道功能] 互动事件 type={typ} id={id_} scene={scene}")

    # 仅按钮点击/快捷菜单需要回应
    if typ in (11, 12) and id_:
        try:
            await bot_api.edit_interaction(id_, code=0)
            logger.info(f"[互动] 已回应 interaction_id={id_}")
        except Exception as e:
            logger.warning(f"[互动] 回应 interaction_id={id_} 失败: {e}")

    # 解析按钮数据
    resolved = (data.get("data") or {}).get("resolved") or {}
    button_id = resolved.get("button_id", "")
    button_data = resolved.get("button_data", "")
    if not button_id:
        return

    # 如果有覆盖模板，直接发模板消息（优先按 button_id）
    from src.modules.md_template import get_template
    tpl = get_template(button_id)
    if not tpl:
        # 也支持按按钮 data（如 "菜单 绑定"）匹配
        tpl = get_template(button_data)
    if not tpl:
        return

    content = (tpl.get("content") or "").strip()
    if not content:
        return

    keyboard = tpl.get("keyboard")
    markdown = {"content": content}

    # 按场景发送
    try:
        if scene == "c2c":
            user_openid = data.get("user_openid", "")
            if user_openid:
                await bot_api.send_c2c_message(
                    user_openid, markdown=markdown,
                    keyboard=keyboard, client_msg_id=str(uuid.uuid4())
                )
                logger.info(f"[互动] 已按模板回复 C2C 按钮 {button_id}")
        elif scene == "group":
            group_openid = data.get("group_openid", "")
            if group_openid:
                await bot_api.send_group_message(
                    group_openid, markdown=markdown,
                    keyboard=keyboard, client_msg_id=str(uuid.uuid4())
                )
                logger.info(f"[互动] 已按模板回复群按钮 {button_id}")
    except Exception as e:
        logger.warning(f"[互动] 按模板回复按钮 {button_id} 失败: {e}")


# ═══════════════════════════════════════════════════════════════
# 公开统计接口（命令可调用）
# ═══════════════════════════════════════════════════════════════
def get_guild_cache_size() -> int:
    return len(_guild_cache)


def get_member_cache_size() -> int:
    return len(_member_cache)


def get_reaction_cache_size() -> int:
    return len(_reaction_stats)
