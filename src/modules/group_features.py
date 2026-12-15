"""
群功能模块 - 处理 QQ 群事件

事件（依据 QQ Bot API v2 官方文档 https://bot.q.qq.com/wiki）：

消息方向：
  - GROUP_AT_MESSAGE_CREATE      群内 @机器人 消息
  - GROUP_MESSAGE_CREATE          群内所有消息
  - C2C_MESSAGE_CREATE            私聊消息

群成员：
  - GROUP_MEMBER_ADD / INCREASE   成员加入群（进群欢迎）
  - GROUP_MEMBER_DECREASE / REMOVE  成员离开群（退群提示）

机器人进出群：
  - GROUP_ADD_ROBOT               机器人被拉入群
  - GROUP_DEL_ROBOT               机器人被移出群

消息推送开关：
  - GROUP_MSG_RECEIVE             群打开消息推送（启用机器人）
  - GROUP_MSG_REJECT              群关闭消息推送（停用机器人）

入群申请：
  - GROUP_JOIN_REQUEST            用户申请加入群

订阅授权：
  - SUBSCRIBE_MESSAGE_STATUS      订阅授权状态变更（频道向）

官方事件体字段（按事件类型各有差异）：
  timestamp      integer  事件时间戳(Unix 秒)
  group_openid   string   群 OpenID
  member_openid  string   成员 OpenID（视事件）
  op_member_openid  string  操作者 OpenID（邀请人 / 踢人者）
  user_openid    string   用户的全局 OpenID（跨应用）

说明：
  - 群事件不是消息事件，没有 msg_id，必须用「主动推送」方式发消息
    （send_group_message 传 client_msg_id）
  - 事件数据不含成员昵称、不含群名。我们用 get_group_member_info /
    get_group_info 实时查询，并缓存供后续使用
  - 节流按 (group_openid, 场景) 隔离，进群 / 退群 / 机器人入群 独立计算窗口
"""
import time
import uuid
import json
import os
import asyncio
from datetime import datetime

from src.modules.bot_api import bot_api
from src.modules.community_features import record_broadcast_group
from src.modules.group_events import record_group_event
from src.utils.config import config
from src.utils.logger import logger


# ═══════════════════════════════════════════════════════════════
# 节流（避免短时间内多人进群刷屏 / 触发频率上限）
# ═══════════════════════════════════════════════════════════════
# key: (group_openid, 场景)  其中场景 ∈ {"welcome", "leave", "add_robot", "msg_receive", "msg_reject"}
_last_push: dict = {}  # { (group_openid, scene): 上次发送时间戳 }


# ═══════════════════════════════════════════════════════════════
# 成员昵称缓存：进群时写入，退群时读（退群后查询接口往往失效）
# ═══════════════════════════════════════════════════════════════
# key: (group_openid, member_openid)
#   -> {"nickname": str, "join_time": int, "role": int,
#       "avatar_url": str, "saved_at": float}
_MEMBER_TTL = 24 * 3600   # 24 小时
_member_cache: dict = {}

# 白名单接口禁用开关：首次探测到 11253（应用无接口访问权限）后永久禁用
# 实时查询，避免每次群事件都打一次必败的 API 请求刷 WARNING 日志。
# 一旦申请到白名单，重启进程即可自动恢复（开关归零）。
_member_api_disabled = False
_group_api_disabled = False


# ─────────────────────────────────────────────────────────────
# 头像 URL（官方公开 CDN，无需 API 鉴权，绕过 11253 限制）
# ─────────────────────────────────────────────────────────────
_QQ_AVATAR_BASE = "https://thirdqq.qlogo.cn/qqapp"
_APP_ID_CACHE: str = ""


def _get_app_id() -> str:
    """读取 QQ_APP_ID，进程内缓存一次"""
    global _APP_ID_CACHE
    if _APP_ID_CACHE:
        return _APP_ID_CACHE
    _APP_ID_CACHE = os.getenv("QQ_APP_ID") or config.get("app_id", "") or ""
    return _APP_ID_CACHE


def _get_member_avatar_url(member_openid: str, size: int = 100) -> str:
    """构造成员头像 URL（QQ 开放平台公开 CDN，无需鉴权）

    规则：https://thirdqq.qlogo.cn/qqapp/{appid}/{openid}/{size}
    支持 size = 0(原图) / 40 / 100 / 640
    默认 100 - 群里展示够用，比 640 省带宽
    即使 openid 无效 CDN 也会返回默认企鹅图，不会有 404。
    """
    appid = _get_app_id()
    if not appid or not member_openid:
        return ""
    return f"{_QQ_AVATAR_BASE}/{appid}/{member_openid}/{size}"


def _get_group_avatar_url(group_openid: str, size: int = 100) -> str:
    """构造群头像 URL（同上规则）"""
    return _get_member_avatar_url(group_openid, size)


# ═══════════════════════════════════════════════════════════════
# 群名缓存：避免每次都 GET /v2/groups/{g}（30 分钟 TTL）
# ═══════════════════════════════════════════════════════════════
# key: group_openid -> {"name": str, "member_count": int, "max_member_count": int, "saved_at": float}
_GROUP_TTL = 30 * 60       # 30 分钟
_group_cache: dict = {}


# ─────────────────────────────────────────────────────────────
# 待观察成员：进群时记账，等该用户首次发言时立即回填昵称
# key: group_openid -> set[member_openid]
# TTL 24h（与 _member_cache 一致）；超时未发言视为流失
# ─────────────────────────────────────────────────────────────
_pending_members: dict = {}


def _pending_add(group_openid: str, member_openid: str):
    if not (group_openid and member_openid):
        return
    _pending_members.setdefault(group_openid, set()).add(member_openid)


def _pending_remove(group_openid: str, member_openid: str) -> bool:
    """当该用户首次发言时调用，移除待观察。
    返回 True 表示该用户确实在待观察名单里（首次发言）。
    """
    s = _pending_members.get(group_openid)
    if s and member_openid in s:
        s.discard(member_openid)
        return True
    return False


# ─────────────────────────────────────────────────────────────
# 成员昵称缓存辅助
# ─────────────────────────────────────────────────────────────
def _get_broadcast_groups_path() -> str:
    """解析 data/community/broadcast_groups.json 绝对路径（兼容 src/ 包内调用）"""
    try:
        from src.utils.config import data_dir
        return os.path.normpath(os.path.join(str(data_dir()), "community", "broadcast_groups.json"))
    except Exception:
        return ""


def list_cached_groups() -> list[str]:
    """列出进程内已确认存在的所有群 openid。

    数据来源：
      1. group_features._group_cache（被 on_group_msg_receive 解析过群名的群）
      2. data/community/broadcast_groups.json（注册过群发功能的群）

    返回去重后的 openid 列表。
    供 GUI 控制面板「群聊管理」下拉选择使用。
    """
    seen: set[str] = set()
    for g, _row in _group_cache.items():
        if g:
            seen.add(g)
    try:
        path = _get_broadcast_groups_path()
        if path and os.path.exists(path):
            with open(path, "r", encoding="utf-8") as f:
                bg = json.load(f) or {}
            for g in bg.keys():
                if g:
                    seen.add(g)
    except Exception:
        pass
    return sorted(seen)


def list_cached_members(group_openid: str) -> list[dict]:
    """列出进程缓存内指定 group 的所有成员。

    数据来源：_member_cache（由 MSG_RECEIVE/ADD_ROBOT 等事件写入，TTL 24h）。
    仅返回 bot 在该群里有事件记录过的成员；从未发言的成员不在此列。

    返回结构（按 nickname 升序）：
      [{"member_openid":"...", "nickname":"...", "role":int}, ...]
    空列表表示该群暂无可识别成员。
    """
    if not group_openid:
        return []
    out: list[dict] = []
    cutoff = time.time() - _MEMBER_TTL
    for (g, m), row in _member_cache.items():
        if g != group_openid:
            continue
        if row.get("saved_at", 0) < cutoff:
            continue
        out.append({
            "member_openid": m,
            "nickname": row.get("nickname", "") or "",
            "role": int(row.get("role", 0) or 0),
        })
    out.sort(key=lambda x: (x["nickname"] or "", x["member_openid"]))
    return out


def _cache_get(group_openid: str, member_openid: str):
    row = _member_cache.get((group_openid, member_openid))
    if not row:
        return None
    if time.time() - row.get("saved_at", 0) > _MEMBER_TTL:
        _member_cache.pop((group_openid, member_openid), None)
        return None
    return row


def _cache_put(group_openid: str, member_openid: str, nickname: str = "",
               join_time: int = 0, role: int = 0, avatar_url: str = ""):
    if not member_openid:
        return
    avatar_url = avatar_url or _get_member_avatar_url(member_openid)
    _member_cache[(group_openid, member_openid)] = {
        "nickname": nickname or "",
        "join_time": int(join_time) if join_time else 0,
        "role": int(role) if role else 0,
        "avatar_url": avatar_url or "",
        "saved_at": time.time(),
    }


def record_member_nickname(group_openid: str, member_openid: str,
                           nickname: str = ""):
    """公开 API（旧）：仅缓存昵称，新代码请用 record_member()"""
    record_member(group_openid, member_openid, nickname=nickname)


def record_member(group_openid: str, member_openid: str, *,
                  nickname: str = "", avatar_url: str = "",
                  join_time: int = 0, role: int = 0):
    """公开 API：缓存发言成员信息（昵称 + 头像）

    使用场景：message_handler 在群/私聊消息回调里调用，把发言成员的
    nickname + avatar 写入缓存。退群事件触发时优先读缓存，
    因为退群后该成员已不在群，GET /v2/groups/{g}/members/{m} 通常查不到。

    调用：
      record_member(g, m, nickname="小明", avatar_url="https://...")
    或仅存头像：
      record_member(g, m, avatar_url=author.get("avatar", ""))
    """
    if not (group_openid and member_openid):
        return

    existing = _member_cache.get((group_openid, member_openid))
    if existing:
        # 已有缓存：增量更新（nickname/avatar 为空时不覆盖）
        if nickname:
            existing["nickname"] = nickname
        if avatar_url:
            existing["avatar_url"] = avatar_url
        if join_time:
            existing["join_time"] = int(join_time)
        if role:
            existing["role"] = int(role)
        existing["saved_at"] = time.time()
        return

    _cache_put(
        group_openid, member_openid,
        nickname=nickname,
        join_time=join_time,
        role=role,
        avatar_url=avatar_url,
    )


# ─────────────────────────────────────────────────────────────
# 群名缓存辅助
# ─────────────────────────────────────────────────────────────
def _group_cache_get(group_openid: str):
    row = _group_cache.get(group_openid)
    if not row:
        return None
    if time.time() - row.get("saved_at", 0) > _GROUP_TTL:
        _group_cache.pop(group_openid, None)
        return None
    return row


def _group_cache_put(group_openid: str, name: str, member_count: int = 0,
                     max_member_count: int = 0):
    if not group_openid or not name:
        return
    _group_cache[group_openid] = {
        "name": name,
        "member_count": int(member_count) if member_count else 0,
        "max_member_count": int(max_member_count) if max_member_count else 0,
        "saved_at": time.time(),
    }


def invalidate_group_cache(group_openid: str):
    """公开 API：群事件发生时如果携带群名差异，可手动失效缓存"""
    _group_cache.pop(group_openid, None)


# ─────────────────────────────────────────────────────────────
# 字段提取兼容（不同事件字段名差异）
# ─────────────────────────────────────────────────────────────
def _extract_member_openid(data: dict) -> str:
    """兼容多种写法提取成员 openid"""
    v = data.get("member_openid")
    if v:
        return str(v)
    lst = data.get("member_openids")
    if isinstance(lst, list) and lst:
        return str(lst[0])
    return ""


def _extract_op_openid(data: dict) -> str:
    """提取操作者 openid（邀请人 / 踢人者），可能为空"""
    v = data.get("op_member_openid") or data.get("operator_openid") or ""
    return str(v) if v else ""


def _short_openid(openid: str) -> str:
    """把 32 位 openid 截短成「前4后4」，用于降级显示"""
    if not openid or len(openid) <= 8:
        return openid or "?"
    return f"{openid[:4]}***{openid[-4:]}"


def _format_join_time(ts: int) -> str:
    """Unix 秒 → 'YYYY-MM-DD HH:MM'；0 / 负数返回空串"""
    if not ts or ts <= 0:
        return ""
    try:
        return datetime.fromtimestamp(ts).strftime("%Y-%m-%d %H:%M")
    except (ValueError, OSError):
        return ""


def _format_timestamp(ts: int) -> str:
    """事件时间戳 → 'YYYY-MM-DD HH:MM:SS'，失败返回空串"""
    if not ts or ts <= 0:
        return ""
    try:
        return datetime.fromtimestamp(ts).strftime("%Y-%m-%d %H:%M:%S")
    except (ValueError, OSError):
        return ""


# ─────────────────────────────────────────────────────────────
# 解析成员信息（含缓存）
# ─────────────────────────────────────────────────────────────
def _format_avatar_markdown(avatar_url: str, size: int = 100) -> str:
    """构造头像 markdown。

    QQ Bot markdown 文档明确要求图片带尺寸 hint（`![图片 #WxH](url)`），
    没有尺寸 hint 时部分客户端直接当文本显示、不渲染图片。
    CDN 是 `thirdqq.qlogo.cn`，服务在 QQ 内，对网络要求低，100x100 够用在群里展示。
    """
    if not avatar_url:
        return ""
    return f"![avatar #{size}px #{size}px]({avatar_url})"


async def _resolve_member(group_openid: str, member_openid: str,
                          *, allow_query: bool = True,
                          scene: str = "welcome") -> dict:
    """解析成员信息：返回 {nickname, join_time, role, mention, avatar_url}

    优先级：
      1. 内存缓存（退群时尤为重要，因为查询接口可能已失效）
      2. 实时 GET /v2/groups/{g}/members/{m}
      3. 降级显示「新成员」/「该成员」+ 用 CDN 构造头像 URL
         （不再显示 ID 短码，避免噪音）

    scene:
      "welcome" → 降级 mention 渲染为「新成员」
      "leave"   → 降级 mention 渲染为「该成员」
      其他      → 渲染为「新成员」

    头像 URL：通过 _get_member_avatar_url() 用官方 CDN 构造，无需 API 鉴权，
    即使 openid 无效也只会返回默认企鹅图，不会 404。
    """
    global _member_api_disabled
    # 头像 URL 一定能拿到（即使 API 不通）→ 提前算好
    fallback_avatar = _get_member_avatar_url(member_openid)

    cached = _cache_get(group_openid, member_openid)
    if cached and cached.get("nickname"):
        return {
            "nickname": cached["nickname"],
            "join_time": cached.get("join_time", 0),
            "role": cached.get("role", 0),
            "mention": cached["nickname"],
            "avatar_url": cached.get("avatar_url") or fallback_avatar,
        }

    if allow_query and not _member_api_disabled:
        try:
            data = await bot_api.get_group_member_info(group_openid, member_openid)
            # 生产环境真实字段是 code / err_code（不是 errcode），统一兜底
            err = (data.get("errcode") or data.get("retcode")
                   or data.get("code") or data.get("err_code"))
            if not err:
                nickname = (
                    data.get("nickname")
                    or data.get("member_name")
                    or data.get("name")
                    or ""
                )
                join_time = int(data.get("join_time") or 0)
                role = int(data.get("role") or 0)
                avatar = data.get("avatar_url") or data.get("avatar") or fallback_avatar
                if nickname:
                    _cache_put(group_openid, member_openid,
                               nickname=nickname, join_time=join_time,
                               role=role, avatar_url=avatar)
                    return {
                        "nickname": nickname,
                        "join_time": join_time,
                        "role": role,
                        "mention": nickname,
                        "avatar_url": avatar,
                    }
            else:
                if str(err) in ("11253", "40012010"):
                    # 白名单接口无权限 → 永久禁用实时查询，避免每次群事件
                    # 都打一次必败的 API 请求刷 WARNING 日志。
                    _member_api_disabled = True
                    logger.info(
                        f"[群功能] 群成员查询接口无权限（errcode={err}），"
                        f"已永久降级为「缓存/CDN头像」模式，后续不再请求该接口。"
                        f"如需显示真名，请到 QQ 开放平台申请「获取群成员信息」白名单。"
                    )
                else:
                    logger.debug(
                        f"[群功能] 查询成员信息返回错误 err={err} "
                        f"group={group_openid[:12]}... "
                        f"member={_short_openid(member_openid)}"
                    )
        except Exception as e:
            logger.debug(f"[群功能] 查询成员信息失败 (group={group_openid[:12]}... member={_short_openid(member_openid)}): {e}")

    # 降级：不暴露 ID 短码，统一显示「新成员」/「该成员」
    # 这样卡片文案里就不会再出现 1710***4883 这种噪音 ID
    fallback_mention = "新成员" if scene == "welcome" else "该成员"
    return {
        "nickname": "",
        "join_time": 0,
        "role": 0,
        "mention": fallback_mention,
        "avatar_url": fallback_avatar,
    }


async def _resolve_operator(group_openid: str, op_openid: str) -> str:
    """解析邀请人 / 操作者昵称；查不到时返回空串"""
    if not op_openid:
        return ""
    info = await _resolve_member(group_openid, op_openid)
    return info.get("mention") or info.get("nickname") or ""


async def resolve_group_name(group_openid: str) -> dict:
    """解析群信息：返回 {name, member_count, max_member_count}

    优先级：
      1. 内存缓存（30 分钟 TTL）
      2. 实时 GET /v2/groups/{group_openid}
      3. 降级 yaml 硬编码 → 再降级「本群」

    返回 dict 便于调用方同时拿到 member_count 等附加信息。
    """
    global _group_api_disabled
    cached = _group_cache_get(group_openid)
    if cached:
        return {
            "name": cached["name"],
            "member_count": cached["member_count"],
            "max_member_count": cached["max_member_count"],
        }

    # 实时查（官方接口：/v2/groups/{g}/info，仅白名单机器人可用）
    if not _group_api_disabled:
        try:
            data = await bot_api.get_group_info(group_openid)
            err = data.get("errcode") or data.get("retcode")
            if not err:
                name = (
                    data.get("group_name")
                    or data.get("name")
                    or ""
                )
                if name:
                    # 官方字段是 group_member_num；兼容旧字段名 member_count
                    real_count = int(
                        data.get("group_member_num")
                        or data.get("member_count")
                        or 0
                    )
                    _group_cache_put(
                        group_openid,
                        name=name,
                        member_count=real_count,
                        max_member_count=0,  # 官方接口不返回上限，留 0
                    )
                    return {
                        "name": name,
                        "member_count": real_count,
                        "max_member_count": 0,
                    }
                else:
                    # 有返回但无 group_name（极少数情况）→ 记日志降级
                    logger.debug(
                        f"[群功能] 群详情返回但无 group_name "
                        f"(group={group_openid[:12]}...): {data}"
                    )
            else:
                # 典型：errcode=11253 应用无接口访问权限（未加白名单）
                if str(err) in ("11253", "40012010"):
                    _group_api_disabled = True
                    logger.info(
                        f"[群功能] 群详情接口无权限（errcode={err}），已永久降级用 yaml 群名，"
                        f"后续不再请求该接口。如需真实群名，请申请「获取群基础信息」白名单。"
                    )
                else:
                    logger.info(
                        f"[群功能] 群详情接口失败，降级用 yaml 群名 "
                        f"(group={group_openid[:12]}... errcode={err} "
                        f"errmsg={data.get('errmsg') or data.get('message')})"
                    )
        except Exception as e:
            logger.debug(f"[群功能] 查询群详情异常 (group={group_openid[:12]}...): {e}")

    # 降级：yaml 硬编码 → 再降级「本群」
    fallback = (config.get("group", default={}) or {}).get("group_name") or "本群"
    return {"name": fallback, "member_count": 0, "max_member_count": 0}


# ─────────────────────────────────────────────────────────────
# 构造键盘
# ─────────────────────────────────────────────────────────────
def _build_welcome_keyboard() -> dict:
    """入群欢迎卡片按钮：签到 / 菜单 / 我的信息

    按钮 data 与 command_handlers.py 命令名一致，能直接复用现有 router。
    """
    def _btn(btn_id: str, label: str, data: str,
             style: int = 1, enter: bool = True) -> dict:
        return {
            "id": btn_id,
            "render_data": {
                "label": label,
                "visited_label": label,
                "style": style,
            },
            "action": {
                "type": 2,
                "data": data,
                "enter": enter,
                "permission": {"type": 2},
                "unsupport_tips": "请更新QQ版本以使用此功能",
            },
        }

    return {
        "content": {
            "rows": [
                {"buttons": [
                    _btn("welcome_signin", "📋 签到", "签到"),
                    _btn("welcome_menu",   "📖 菜单", "菜单"),
                ]},
                {"buttons": [
                    _btn("welcome_info",   "👤 我的信息", "我的信息"),
                ]},
            ]
        }
    }


def _build_robot_joined_keyboard() -> dict:
    """机器人被拉入群时给群成员发的「自我介绍」按钮"""

    def _btn(btn_id: str, label: str, data: str,
             style: int = 1, enter: bool = True) -> dict:
        return {
            "id": btn_id,
            "render_data": {
                "label": label,
                "visited_label": label,
                "style": style,
            },
            "action": {
                "type": 2,
                "data": data,
                "enter": enter,
                "permission": {"type": 2},
                "unsupport_tips": "请更新QQ版本以使用此功能",
            },
        }

    return {
        "content": {
            "rows": [
                {"buttons": [
                    _btn("bot_help", "📖 查看菜单", "菜单"),
                    _btn("bot_signin", "📋 签到", "签到"),
                ]},
            ]
        }
    }


# ─────────────────────────────────────────────────────────────
# v34: 欢迎词页自定义按钮键盘渲染（欢迎词配置 welcome_buttons → QQ 官方键盘 schema）
# v42: 退群提示词同款（leave_buttons → QQ 官方键盘 schema），复用同一 _build_welcome_buttons_keyboard
# ─────────────────────────────────────────────────────────────
def _build_welcome_buttons_keyboard(rows: list) -> dict:
    """把 GUI 编辑的 welcome_buttons（List[List[Dict]]）渲染为 QQ 官方 markdown 键盘 schema。

    每按钮字段：
        text        : 显示文本（必填，没文本的按钮会被 WelcomeStore 归一过滤掉）
        data        : 动作数据：
                       action_type=1（回调）→ 自定义 data
                       action_type=2（命令）→ 命令名（bot router 直接命中）
                       action_type=3（链接）→ URL
        action_type : 1=回调 / 2=命令 / 3=链接
        permission  : 2=所有人 / 3=管理员+群主
    """
    def _btn(btn_id: str, text: str, action_type: int, data: str,
             permission: int) -> dict:
        # 兜底白名单（虽然 WelcomeStore 已经归一，但这里再做一次防止 GUI 直传）
        if action_type not in (1, 2, 3):
            action_type = 2
        if permission not in (2, 3):
            permission = 2
        action = {
            "type": int(action_type),
            "permission": {"type": int(permission)},
            "unsupport_tips": "请更新QQ版本以使用此功能",
        }
        if action_type == 3:  # URL：QQ 官方要求 data 字段直接填 URL，无 enter
            action["data"] = data
            action["enter"] = False
        else:  # 命令/回调：保留 enter=True（QQ 默认）
            action["data"] = data
            action["enter"] = True
        return {
            "id": btn_id,
            "render_data": {
                "label": text,
                "visited_label": text,
                "style": 1,
            },
            "action": action,
        }

    out_rows = []
    for r_idx, row in enumerate(rows or []):
        if not isinstance(row, list) or not row:
            continue
        row_buttons = []
        for b_idx, b in enumerate(row):
            if not isinstance(b, dict):
                continue
            text = str(b.get("text") or "").strip()
            if not text:
                continue
            try:
                btn_action_type = int(b.get("action_type") or 2)
            except (TypeError, ValueError):
                btn_action_type = 2
            try:
                btn_permission = int(b.get("permission") or 2)
            except (TypeError, ValueError):
                btn_permission = 2
            btn_id = f"welcome_r{r_idx}_b{b_idx}"
            row_buttons.append(_btn(
                btn_id,
                text,
                btn_action_type,
                str(b.get("data") or ""),
                btn_permission,
            ))
        if row_buttons:
            out_rows.append({"buttons": row_buttons})

    if not out_rows:
        return {}
    return {"content": {"rows": out_rows}}


# ─────────────────────────────────────────────────────────────
# v41: 抽出「欢迎词是否需要附 keyboard」的显式判断（与菜单/养护/口令一致 schema）
# ─────────────────────────────────────────────────────────────
# 决策表（三选项互斥）：
#   "custom"  → 使用 WelcomeStore.welcome_buttons 自定义键盘（GUI 配的）
#   "default" → 使用 _build_welcome_keyboard() 默认 3 按钮（兼容 v33 硬编码）
#   "none"    → 不附任何按钮
#
# 决策优先级（v41: 与现有菜单/养护/口令模块「同款 schema」保持完全一致，
# 即 {content:{rows:[{buttons:[{id, render_data, action}, ...]}]}}）：
#   1. cfg=None                                        → "default"（向后兼容）
#   2. cfg.enabled=False                               → "none"   （早被 do_send=False 拦截）
#   3. cfg.welcome_buttons 非空                        → "custom" （v34 集成）
#   4. cfg.include_buttons=True                        → "default"
#   5. 其余                                            → "none"   （管理员显式关）
def _resolve_welcome_keyboard(cfg):
    """v41: 显式判断欢迎词消息是否附 keyboard，返回 {source, reason, keyboard, buttons_count}。

    设计：纯函数，方便 GUI 端做 dry-run 预览（与现有 `_make_button` 范式完全一致）。
    返回 keyboard 与 menu_manager._make_button / plant_care._make_button
    输出 schema 完全相同 → 下发到 bot_api.send_group_message(keyboard=...) 通用。
    """
    if cfg is None:
        # 无群级 WelcomeStore 配置：沿用 v33 硬编码默认（签到/菜单/我的信息）
        return {
            "source": "default",
            "reason": "无群级 WelcomeStore 配置，沿用硬编码默认键盘（v33 兼容路径）",
            "keyboard": _build_welcome_keyboard(),
            "buttons_count": 3,
        }
    # enabled=False 实际被外层 do_send=False 拦截，这里仍补全"none"防御
    if not cfg.get("enabled", True):
        return {
            "source": "none",
            "reason": "群级配置 enabled=False（管理员显式关闭欢迎词）",
            "keyboard": None,
            "buttons_count": 0,
        }
    wb = cfg.get("welcome_buttons") or []
    if wb:
        kb = _build_welcome_buttons_keyboard(wb)
        if kb:
            cnt = sum(
                len(r.get("buttons") or [])
                for r in (kb.get("content") or {}).get("rows") or []
            )
            return {
                "source": "custom",
                "reason": f"使用群级 welcome_buttons 自定义键盘（{cnt} 个按钮，{len(wb)} 行）",
                "keyboard": kb,
                "buttons_count": cnt,
            }
    if cfg.get("include_buttons", True):
        return {
            "source": "default",
            "reason": "未配 welcome_buttons，但 include_buttons=True（默认 3 按钮）",
            "keyboard": _build_welcome_keyboard(),
            "buttons_count": 3,
        }
    return {
        "source": "none",
        "reason": "include_buttons=False（管理员显式不要附按钮）",
        "keyboard": None,
        "buttons_count": 0,
    }


# ─────────────────────────────────────────────────────────────
# 进群欢迎词「群级配置」渲染辅助（v33）
# ─────────────────────────────────────────────────────────────
# 模板可用占位符（供 GUI 提示与 bot 渲染共用）
WELCOME_TEMPLATE_VARS = (
    "nickname",       # 新成员昵称
    "group_name",     # 群名
    "join_time",      # 入群时间
    "operator",       # 邀请人
    "event_time",     # 事件时间
    "member_count",   # 群人数
)


def _render_welcome_template(template: str, vars: dict) -> str:
    """安全渲染欢迎语模板：逐占位符替换 {key}，不抛异常（容忍模板里多余花括号）。"""
    if not template:
        return ""
    out = str(template)
    for k, v in (vars or {}).items():
        out = out.replace("{" + str(k) + "}", str(v))
    return out


# ─────────────────────────────────────────────────────────────
# v42: 退群提示词「群级配置」决策函数 + 模板渲染（与欢迎词 v41 同款 4 级决策）
# ─────────────────────────────────────────────────────────────
# 模板可用占位符（供 GUI 提示与 bot 渲染共用）
LEAVE_TEMPLATE_VARS = (
    "member",          # 退群者称呼（_member_text：有真名=真名，否则"一位群友"）
    "nickname",        # 同 member（语义别名，兼容 WelcomeStore 占位符写法）
    "group",           # 群名（_render_welcome_template 用的别名）
    "group_name",      # 群名
    "leave_kind",      # "主动退群" / "被踢出"
    "operator",        # 操作人称呼（被踢时=踢人者；主动退时=空字符串）
    "leave_time",      # 事件时间（已格式化字符串）
    "event_time",      # 同 leave_time（语义别名）
    "member_count",    # 剩余群成员数（带 max_member_count 时显示 "N/M"）
)


def _render_leave_template(template: str, vars: dict) -> str:
    """v42: 退群提示词模板渲染——与欢迎词 _render_welcome_template 完全同款逻辑。"""
    if not template:
        return ""
    out = str(template)
    for k, v in (vars or {}).items():
        out = out.replace("{" + str(k) + "}", str(v))
    return out


def _leave_rules_allow(rules: list, leave_kind: str) -> bool:
    """v42: 判断本次退群事件是否应发送退群提示（依据 include_rules）。

    规则 token（参考欢迎词 from_invite/new_member 范式）：
    - 含 "all" / "all_leave"   → 一律发送
    - 含 "left" / "主动退群"   → 主动退群时发送（op_openid 为空）
    - 含 "kicked" / "被踢出"   → 被踢时发送（op_openid 非空）
    - 其它已知规则未命中        → 不发送（管理员显式限定范围）
    """
    if not rules:
        return True
    tokens = [str(r).strip().lower() for r in rules]
    if "all" in tokens or "all_leave" in tokens:
        return True
    is_kicked = (leave_kind == "被踢出")
    if is_kicked and ("kicked" in tokens or "被踢出" in tokens):
        return True
    if (not is_kicked) and ("left" in tokens or "主动退群" in tokens):
        return True
    logger.debug(f"[群功能] leave_rules 不命中：rules={tokens} leave_kind={leave_kind}")
    return False


def _resolve_leave_keyboard(cfg):
    """v42: 显式判断退群提示是否附 keyboard，返回 {source, reason, keyboard, buttons_count}。

    决策优先级（与 _resolve_welcome_keyboard 完全同款 4 级）：
        1. cfg=None                                         → "none"   （向 v32 兜底兼容：全局无键盘）
        2. cfg.enabled=False                                → "none"   （早被外层 do_send=False 拦截）
        3. cfg.leave_buttons 非空                           → "custom" （v42 集成）
        4. cfg.include_buttons=True                         → "default"（默认 3 按钮）
        5. 其余                                             → "none"

    关键差异（vs 欢迎词）：退群提示默认 include_buttons=False（避免打扰），所以「无配置」即"none"。
    """
    if cfg is None:
        # 无群级 LeaveConfigStore 配置：v32 行为 = 不附键盘
        return {
            "source": "none",
            "reason": "无群级 LeaveConfigStore 配置，沿用 v32 默认（不发键盘）",
            "keyboard": None,
            "buttons_count": 0,
        }
    if not cfg.get("enabled", True):
        return {
            "source": "none",
            "reason": "群级配置 enabled=False（管理员显式关闭退群提示）",
            "keyboard": None,
            "buttons_count": 0,
        }
    lb = cfg.get("leave_buttons") or []
    if lb:
        kb = _build_welcome_buttons_keyboard(lb)
        if kb:
            cnt = sum(
                len(r.get("buttons") or [])
                for r in (kb.get("content") or {}).get("rows") or []
            )
            return {
                "source": "custom",
                "reason": f"使用群级 leave_buttons 自定义键盘（{cnt} 个按钮，{len(lb)} 行）",
                "keyboard": kb,
                "buttons_count": cnt,
            }
    if cfg.get("include_buttons", False):
        return {
            "source": "default",
            "reason": "未配 leave_buttons，但 include_buttons=True（默认 3 按钮）",
            "keyboard": _build_welcome_keyboard(),
            "buttons_count": 3,
        }
    return {
        "source": "none",
        "reason": "include_buttons=False（管理员显式不要附按钮）",
        "keyboard": None,
        "buttons_count": 0,
    }


def _welcome_rules_allow(rules: list, op_openid: str) -> bool:
    """判断本次进群成员是否应发送欢迎（依据 include_rules）。

    - 空 / 含 "all"            → 一律发送
    - 含 "new_member"          → 进群事件本身就是新成员，一律发送
    - 含 "from_invite"         → 仅当存在邀请人(op_openid)时发送
    - 其它已知规则未命中        → 不发送（管理员显式限定范围）
    """
    if not rules:
        return True
    tokens = [str(r).strip().lower() for r in rules]
    if "all" in tokens or "new_member" in tokens:
        return True
    if "from_invite" in tokens:
        return bool(op_openid)
    return False


# ─────────────────────────────────────────────────────────────
# 发送工具（统一日志格式 / 错误检测）
# ─────────────────────────────────────────────────────────────
def _is_send_success(result: dict) -> bool:
    """统一判定 QQ API 发送结果：成功返回 True"""
    errcode = result.get("errcode") or result.get("retcode") or result.get("code")
    if errcode and errcode not in (0, "0"):
        return False
    if result.get("errmsg") or result.get("message"):
        return False
    return True


def _log_send_failure(scene: str, group_openid: str, result: dict):
    log_payload = json.dumps(result, ensure_ascii=False)
    errcode = (result.get("errcode") or result.get("retcode")
               or result.get("code") or result.get("err_code"))
    errmsg = result.get("errmsg") or result.get("message") or ""
    # 把常见权限错误翻译成可操作的修复指引
    hint = ""
    s_err = str(errcode)
    if s_err in ("40034105",) or "主动消息" in errmsg:
        hint = (" → 群未开启「机器人消息推送」或机器人无主动发消息权限："
                "① 群主在 QQ 群设置→管理机器人 中开启【消息推送】；"
                "② 在 QQ 开放平台给机器人开通【群消息推送】scope。"
                "开启后机器人才能主动推送欢迎/退群等消息")
    elif s_err in ("11253",) or "接口访问权限" in errmsg:
        hint = (" → 该接口为白名单接口（errcode=11253），需向 QQ 平台运营申请权限；"
                "未申请前自动降级")
    logger.warning(
        f"[群功能] {scene} 发送失败 group={group_openid[:16]}... "
        f"errcode={errcode} errmsg={errmsg}{hint} result={log_payload}"
    )


def _log_send_success(scene: str, group_openid: str, extra: str = ""):
    logger.info(
        f"[群功能] {scene} 已发送 group={group_openid[:16]}... {extra}"
    )


# ─────────────────────────────────────────────────────────────
# 节流
# ─────────────────────────────────────────────────────────────
def _throttled(group_openid: str, scene: str, seconds: int) -> bool:
    """返回 True 表示被节流（应跳过本次发送）"""
    key = (group_openid, scene)
    now = time.time()
    last = _last_push.get(key, 0)
    if now - last < seconds:
        logger.info(
            f"[群功能] 节流跳过，{seconds}s 内同场景(scene={scene})已发过 "
            f"(group={group_openid[:16]}...)"
        )
        return True
    _last_push[key] = now
    return False


# ═════════════════════════════════════════════════════════════
# 事件 handler
# ═════════════════════════════════════════════════════════════

# ─────────────────────────────────────────────────────────────
# 1. 群成员加入（进群欢迎卡片）
# ─────────────────────────────────────────────────────────────
async def on_group_member_increase(data: dict):
    """GROUP_MEMBER_ADD / GROUP_MEMBER_INCREASE - 群成员加入"""
    group_cfg = config.get("group", default={}) or {}
    if not group_cfg.get("welcome_enabled", True):
        logger.info("[群功能] 进群欢迎已关闭，跳过")
        return

    group_openid = data.get("group_openid", "")
    member_openid = _extract_member_openid(data)
    op_openid = _extract_op_openid(data)
    timestamp = data.get("timestamp", 0)

    if not group_openid or not member_openid:
        logger.warning(f"[群功能] 进群事件字段缺失，跳过: {str(data)[:200]}")
        return

    # 机器人自己被拉进群时不欢迎自己
    bot_openid = getattr(bot_api, "bot_member_openid", None)
    if bot_openid and member_openid == bot_openid:
        logger.info("[群功能] 机器人自身入群，跳过欢迎")
        return

    # ── 解析成员 / 邀请人 / 群名（先于节流，确保每条事件都落库展示）──
    # 把 member_openid 加入待观察列表，等该用户首次发言时回填昵称
    _pending_add(group_openid, member_openid)

    # v35: 累积到群注册表（事件驱动的"已加入群"快照）
    try:
        from src.modules.group_registry import GroupRegistry
        GroupRegistry.record_seen(
            group_openid=group_openid,
            event_type="join",
            event_ts=timestamp,
        )
    except Exception:
        pass

    member = await _resolve_member(group_openid, member_openid, scene="welcome")
    if member.get("nickname"):
        record_member_nickname(group_openid, member_openid, member["nickname"])
    operator_text = (
        await _resolve_operator(group_openid, op_openid) if op_openid else ""
    )
    group_info = await resolve_group_name(group_openid)
    group_name = group_info["name"]

    nickname = member["nickname"] or "新成员"
    join_time_str = _format_join_time(member.get("join_time") or 0)
    event_time_str = _format_timestamp(timestamp)
    avatar_url = member.get("avatar_url") or ""

    # 昵称行策略：
    #   - 有真名 → head / 昵称行都用真名
    #   - 无真名 → head 行直接说「新成员」，不再显示「昵称：xxx」噪音行
    # 避免之前那种带 ID 短码的「群友(1710***4883)」标签。
    has_real_nickname = bool(member.get("nickname"))

    # ── 落库：供控制面板「群友进出通知」展示 ──
    try:
        record_group_event(
            event_type="join",
            group_openid=group_openid,
            member_openid=member_openid,
            member_name=nickname if has_real_nickname else "",
            operator_openid=op_openid,
            operator_name=(operator_text or "") if operator_text else "",
            timestamp=timestamp,
            extra={
                "join_time": member.get("join_time") or 0,
                "group_name": group_name,
                "member_count": group_info.get("member_count") or 0,
            },
        )
    except Exception as _e:
        logger.debug(f"[群功能] 进群事件落库失败（不影响发卡片）: {_e}")

    # ── 节流：仅控制是否发送群消息卡片，不影响事件记录 ──
    throttle = int(group_cfg.get("throttle_seconds", 60))
    if _throttled(group_openid, "welcome", throttle):
        return

    # ── 构造 markdown 卡片 ──
    nickname_for_head = nickname if has_real_nickname else "新成员"
    mention_line = f"🎉 欢迎 {nickname_for_head} 加入「{group_name}」~"

    info_lines = []
    # 只有拿到真名时才显示「昵称：xxx」一行，避免「昵称：新成员」这种自指噪音
    if has_real_nickname:
        info_lines.append(f"🆔 昵称：{nickname}")
    if join_time_str:
        info_lines.append(f"📅 入群时间：{join_time_str}")
    if operator_text:
        info_lines.append(f"🤝 邀请人：{operator_text}")
    elif op_openid:
        # 有邀请人但查不到昵称（同样 11253 限制）
        info_lines.append(f"🤝 邀请人：群友({_short_openid(op_openid)})")
    if event_time_str:
        info_lines.append(f"⏱️ 事件时间：{event_time_str}")
    if group_info.get("member_count"):
        mc = group_info["member_count"]
        mm = group_info.get("max_member_count") or 0
        scale = f"{mc} 人" if not mm else f"{mc}/{mm} 人"
        info_lines.append(f"👥 群规模：{scale}")

    keyboard = _build_welcome_keyboard()

    # 优先用独立富媒体图片消息发送头像（手机端 QQ 才能渲染图片，
    # markdown 内联图片在手机端不显示）。上传/发送失败则降级为 markdown 内联头像。
    avatar_file_info = None
    if avatar_url:
        try:
            up = await bot_api.upload_group_file(group_openid, 1, url=avatar_url)
            avatar_file_info = (up or {}).get("file_info")
            if avatar_file_info:
                img_msg = await bot_api.send_group_message(
                    group_openid,
                    content=mention_line,
                    media={"file_info": avatar_file_info},
                    client_msg_id=str(uuid.uuid4()),
                )
                if not _is_send_success(img_msg):
                    _log_send_failure("进群头像图片", group_openid, img_msg)
                    avatar_file_info = None
        except Exception as e:
            logger.debug(f"[群功能] 上传群头像失败，降级内联: {type(e).__name__}: {e}")
            avatar_file_info = None

    # 成功发图后不再内联头像（避免重复）；降级时内联头像并保留欢迎语
    avatar_md = (
        _format_avatar_markdown(avatar_url)
        if (not avatar_file_info and avatar_url) else ""
    )
    head_section = "" if avatar_file_info else f"{mention_line}\n\n"

    markdown_content = (
        f"{avatar_md}\n" if avatar_md else ""
    ) + (
        f"{head_section}"
        f"📌 **群规速览**\n"
        f"> • 请勿发送广告、政治、色情违规内容\n"
        f"> • 交流请保持友善，互相尊重\n"
        f"> • 如有问题，请 @群主/管理员\n"
        f"> • 祝您在本群玩的开心~\n"
        f"\n"
        f"🌱 我是 BOTbuddy，直接 @ 我可以问养花问题噢~\n"
        + "\n".join(info_lines)
    )

    # ── v33：进群欢迎词「群级配置」覆盖 ──
    # 默认行为（无配置 / 关闭）沿用上面硬编码 markdown_content + keyboard
    do_send = True
    try:
        from src.modules.group_welcome import WelcomeStore, DEFAULT_TEMPLATE
        cfg = WelcomeStore.get(group_openid)
        if cfg is None:
            # 无配置 → 沿用默认硬编码欢迎（向后兼容）
            pass
        elif not cfg.get("enabled", True):
            logger.info(
                f"[群功能] 该群欢迎词已关闭(enabled=False)，跳过 group={group_openid[:16]}..."
            )
            do_send = False
        else:
            rules = cfg.get("include_rules") or ["all"]
            if not _welcome_rules_allow(rules, op_openid):
                logger.info(
                    f"[群功能] 进群欢迎被 include_rules 过滤，跳过 group={group_openid[:16]}..."
                )
                do_send = False
            else:
                tpl_vars = {
                    "nickname": nickname,
                    "group_name": group_name,
                    "join_time": join_time_str,
                    "operator": operator_text or "",
                    "event_time": event_time_str,
                    "member_count": (
                        str(group_info.get("member_count") or "")
                        if group_info.get("member_count") else ""
                    ),
                }
                tpl = cfg.get("message_template") or DEFAULT_TEMPLATE
                rendered = _render_welcome_template(tpl, tpl_vars)
                # 无头像图片时把提及行顶在模板前，避免丢欢迎语
                markdown_content = (
                    (head_section if not avatar_file_info else "") + rendered
                )
                # v34: 优先用 welcome_buttons（custom）渲染，否则回退到 include_buttons 布尔开关（默认键盘）
                # v41: 用 _resolve_welcome_keyboard 显式判断（决策表见函数注释，4 级优先级）
                #   1. enabled=False         → 不附键盘
                #   2. welcome_buttons 非空   → custom（v34 自定义）
                #   3. include_buttons=True   → default（3 按钮 默认）
                #   4. 其余                   → 不附键盘
                _kb_resolution = _resolve_welcome_keyboard(cfg)
                keyboard = _kb_resolution["keyboard"]
                logger.debug(
                    f"[群功能] 欢迎词 keyboard 决策：source={_kb_resolution['source']}, "
                    f"reason={_kb_resolution['reason']}, "
                    f"buttons={_kb_resolution['buttons_count']}, "
                    f"group={group_openid[:16]}..."
                )
                send_mode = cfg.get("send_mode", "immediate")
                send_delay = int(cfg.get("send_delay", 5) or 5)
                if send_mode == "delayed" and send_delay > 0:
                    logger.info(
                        f"[群功能] 进群欢迎延迟 {send_delay}s 发送 group={group_openid[:16]}..."
                    )
                    await asyncio.sleep(send_delay)
    except Exception as _ce:
        logger.warning(f"[群功能] 读取欢迎词配置异常，走默认欢迎: {_ce}")

    if not do_send:
        return

    try:
        result = await bot_api.send_group_message(
            group_openid,
            content="",
            markdown={"content": markdown_content},
            keyboard=keyboard,
            client_msg_id=str(uuid.uuid4()),
        )
        if _is_send_success(result):
            _log_send_success(
                "进群欢迎卡片",
                group_openid,
                f"nickname={nickname!r} avatar={'image' if avatar_file_info else 'inline/None'}",
            )
        else:
            _log_send_failure("markdown 卡片", group_openid, result)
            # 降级：纯文本+按钮
            fallback = await bot_api.send_group_message(
                group_openid, content=markdown_content,
                keyboard=keyboard,
                client_msg_id=str(uuid.uuid4()),
            )
            if _is_send_success(fallback):
                _log_send_success("进群欢迎（降级文本）", group_openid, f"nickname={nickname!r}")
            else:
                _log_send_failure("降级文本", group_openid, fallback)
    except Exception as e:
        logger.error(f"[群功能] 进群欢迎发送异常: {type(e).__name__}: {e}")


# ─────────────────────────────────────────────────────────────
# 2. 群成员离开（退群提示）
# ─────────────────────────────────────────────────────────────
async def on_group_member_decrease(data: dict):
    """GROUP_MEMBER_DECREASE / GROUP_MEMBER_REMOVE - 群成员离开"""
    group_cfg = config.get("group", default={}) or {}
    if not group_cfg.get("leave_enabled", False):
        logger.info("[群功能] 退群提示已关闭，跳过")
        return

    group_openid = data.get("group_openid", "")
    member_openid = _extract_member_openid(data)
    op_openid = _extract_op_openid(data)
    timestamp = data.get("timestamp", 0)

    if not group_openid or not member_openid:
        logger.warning(f"[群功能] 退群事件字段缺失，跳过: {str(data)[:200]}")
        return

    # ── 解析成员 / 操作者 / 群名（先于节流，确保每条事件都落库展示）──
    member = await _resolve_member(group_openid, member_openid, allow_query=True, scene="leave")
    if member.get("nickname"):
        record_member_nickname(group_openid, member_openid, member["nickname"])
    # 移除待观察（该用户如果是从未发言的待观察成员，标记为"流失"）
    _pending_remove(group_openid, member_openid)
    has_real_nickname = bool(member.get("nickname"))
    # 退群原因：被踢 vs 主动退
    leave_kind = "被踢出" if op_openid else "主动退群"

    # v35: 累积到群注册表（有 decrease 事件 = 这群仍在机器人视野内）
    try:
        from src.modules.group_registry import GroupRegistry
        GroupRegistry.record_seen(
            group_openid=group_openid,
            event_type="leave",
            event_ts=timestamp,
        )
    except Exception:
        pass
    # head 行的称呼：有真名 → 真名；否则 → 「一位群友」（去掉噪音标签）
    if has_real_nickname:
        member_text = member["nickname"]
    else:
        member_text = "一位群友"
    operator_text = (
        await _resolve_operator(group_openid, op_openid) if op_openid else ""
    )
    group_info = await resolve_group_name(group_openid)
    group_name = group_info["name"]
    event_time_str = _format_timestamp(timestamp)
    avatar_url = member.get("avatar_url") or ""

    # ── 落库：供控制面板「群友进出通知」展示（不受节流影响）──
    try:
        record_group_event(
            event_type="leave",
            group_openid=group_openid,
            member_openid=member_openid,
            member_name=member["nickname"] if has_real_nickname else "",
            operator_openid=op_openid,
            operator_name=(operator_text or "") if operator_text else "",
            timestamp=timestamp,
            extra={
                "leave_kind": leave_kind,
                "group_name": group_name,
                "member_count": group_info.get("member_count") or 0,
            },
        )
        # v32: 落库后立即为这条新 leave 记录补 _id 字段（GUI 端 LeaveStore.list/update/delete 依赖 _id 主键）
        # 简单调 backfill_all：O(n) 但 n<=200 + 退群事件本身不频繁（一次一人），可接受
        try:
            from src.modules.group_leave import LeaveStore
            LeaveStore.backfill_all()
        except Exception:
            pass
    except Exception as _e:
        logger.debug(f"[群功能] 退群事件落库失败（不影响发卡片）: {_e}")

    # ── v42: 群级 LeaveConfigStore 配置覆盖全局 ──
    # 优先级：全局 group.leave_enabled 总开关（False = 整体跳过）→ 群级 enabled（False = 该群跳过）
    # → 群级 include_rules 过滤 → 群级 template + 群级 keyboard
    leave_cfg = None
    try:
        from src.modules.group_leave_config import LeaveConfigStore
        leave_cfg = LeaveConfigStore.get(group_openid)
    except Exception as _ce:
        logger.debug(f"[群功能] 读取退群提示词配置异常（不影响发送）: {_ce}")

    # ── 节流：仅控制是否发送群消息卡片，不影响事件记录 ──
    throttle = int(group_cfg.get("throttle_seconds", 60))
    if _throttled(group_openid, "leave", throttle):
        return

    # ── 构造提示 ──
    # v42 决策表：
    #   - 群级 enabled=False  → 跳过该群发送
    #   - 群级 enabled=True   → 用群级 template + 群级 keyboard
    #   - 群级无配置 / enabled=True 但 rule 不命中 → 走 v32 全局兜底
    send_via_group_cfg = False
    if leave_cfg is not None and leave_cfg.get("enabled", True):
        # 群级配置存在且启用，再判断规则
        if _leave_rules_allow(leave_cfg.get("include_rules") or ["all"], leave_kind):
            send_via_group_cfg = True
            template = leave_cfg.get("message_template") or (
                group_cfg.get("leave_message") or "👋 {member} 离开了「{group}」，有缘再会～🌿"
            )
            # 用 _render_leave_template 渲染（v42 同款 _render_welcome_template）
            tpl_vars = {
                "member": member_text,
                "nickname": member_text,
                "group": group_name,
                "group_name": group_name,
                "leave_kind": leave_kind,
                "operator": operator_text or "",
                "leave_time": event_time_str,
                "event_time": event_time_str,
                "member_count": (f"{group_info.get('member_count') or 0}"
                                 f"/{group_info.get('max_member_count') or 0} 人"
                                 if group_info.get("max_member_count")
                                 else f"{group_info.get('member_count') or 0} 人"),
            }
            rendered_template = _render_leave_template(template, tpl_vars)
            kb_resolution = _resolve_leave_keyboard(leave_cfg)
            keyboard = kb_resolution["keyboard"]
            logger.info(
                f"[群功能] 退群提示用群级配置 group={group_openid[:16]}... "
                f"source={kb_resolution['source']}, "
                f"reason={kb_resolution['reason']}, "
                f"buttons={kb_resolution['buttons_count']}, "
                f"leave_kind={leave_kind}"
            )
        else:
            logger.info(f"[群功能] 退群提示规则不命中 group={group_openid[:16]}... "
                        f"rules={leave_cfg.get('include_rules')} kind={leave_kind}")

    if send_via_group_cfg:
        # ── 群级配置路径（v42）──
        head = _format_avatar_markdown(avatar_url) + "\n" + rendered_template
        content = head  # 群级模板自带完整 markdown，不需要 extra_lines 后缀
        # 群级可能用 delayed 模式
        if (leave_cfg.get("send_mode") or "immediate") == "delayed":
            await asyncio.sleep(int(leave_cfg.get("send_delay") or 0))
        try:
            result = await bot_api.send_group_message(
                group_openid,
                content="",
                markdown={"content": content},
                keyboard=keyboard,
                client_msg_id=str(uuid.uuid4()),
            )
            if _is_send_success(result):
                _log_send_success(
                    "退群提示（群级配置）",
                    group_openid,
                    f"nickname={member['nickname']!r} operator={operator_text!r} "
                    f"kind={leave_kind} keyboard={kb_resolution['source']}",
                )
            else:
                _log_send_failure("退群提示（群级配置）", group_openid, result)
        except Exception as e:
            logger.error(f"[群功能] 退群提示（群级）发送异常: {type(e).__name__}: {e}")
        return  # 群级路径走完直接返回，不走 v32 兜底

    # ── v32 全局兜底路径（向后兼容 config.yaml 配置）──
    template = (
        group_cfg.get("leave_message")
        or "👋 {member} 离开了「{group}」，有缘再会～🌿"
    )

    extra_lines = []
    # 只有当拿到了真名时才显示「昵称：xxx」行
    # 否则 head 已经显示「一位群友」，避免「昵称：该成员」这种噪音
    if has_real_nickname:
        extra_lines.append(f"🆔 昵称：{member['nickname']}")
    extra_lines.append(f"📌 方式：{leave_kind}")
    if operator_text:
        extra_lines.append(f"👮 操作人：{operator_text}")
    elif op_openid:
        extra_lines.append(f"👮 操作人：群友({_short_openid(op_openid)})")
    if event_time_str:
        extra_lines.append(f"⏱️ 事件时间：{event_time_str}")
    if group_info.get("member_count"):
        mc = group_info["member_count"]
        mm = group_info.get("max_member_count") or 0
        scale = f"{mc} 人" if not mm else f"{mc}/{mm} 人"
        extra_lines.append(f"👥 剩余群成员：{scale}")

    # 第一行带头像（QQ markdown 要求尺寸 hint `![图片 #WxH](url)` 才能渲染）
    head = _format_avatar_markdown(avatar_url) + "\n" + (
        template.replace("{member}", member_text)
                .replace("{operator}", operator_text or "群友")
                .replace("{group}", group_name)
    )

    content = head + "\n\n" + "\n".join(extra_lines)

    try:
        # 注意：必须走 msg_type=2 markdown 模式，否则头像图片语法
        # `![avatar #100px #100px](url)` 在纯文本下不渲染，会显示成一段 URL 文本。
        result = await bot_api.send_group_message(
            group_openid,
            content="",  # markdown 模式下 content 可空
            markdown={"content": content},
            client_msg_id=str(uuid.uuid4()),
        )
        if _is_send_success(result):
            _log_send_success(
                "退群提示",
                group_openid,
                f"nickname={member['nickname']!r} operator={operator_text!r} kind={leave_kind}",
            )
        else:
            _log_send_failure("退群提示", group_openid, result)
    except Exception as e:
        logger.error(f"[群功能] 退群提示发送异常: {type(e).__name__}: {e}")


# ─────────────────────────────────────────────────────────────
# 3. 机器人被拉入群（自我介绍）
# ─────────────────────────────────────────────────────────────
async def on_group_add_robot(data: dict):
    """GROUP_ADD_ROBOT - 机器人被拉入群"""
    group_openid = data.get("group_openid", "")
    timestamp = data.get("timestamp", 0)

    logger.info(
        f"[群事件] GROUP_ADD_ROBOT group={group_openid[:16]}... "
        f"timestamp={timestamp}"
    )

    if not group_openid:
        return

    # v35: 累积到群注册表（机器人被拉入群 = 已加入）
    try:
        from src.modules.group_registry import GroupRegistry
        GroupRegistry.record_seen(
            group_openid=group_openid,
            event_type="add_robot",
            event_ts=timestamp,
        )
    except Exception:
        pass

    # ★ 登记群组到 broadcast_groups（CLA-qq-bot 自动注册设计）
    try:
        record_broadcast_group(group_openid, group_name or "")
    except Exception:
        pass  # 记录失败不影响主流程

    # 主动预热群名缓存
    group_info = await resolve_group_name(group_openid)
    group_name = group_info["name"]
    event_time_str = _format_timestamp(timestamp)

    throttle = int((config.get("group", default={}) or {}).get("throttle_seconds", 60))
    if _throttled(group_openid, "add_robot", throttle):
        return

    markdown_content = (
        f"🤖 **大家好，我是「BOTbuddy」~**\n"
        f"\n"
        f"🌿 我被新拉进了「{group_name}」，先做个自我介绍：\n"
        f"\n"
        f"✨ **我能做什么**\n"
        f"> • @我 提问任何养花问题\n"
        f"> • 发送「每日一花」获取今日植物科普\n"
        f"> • 发送「帮助」/「菜单」查看全部功能\n"
        f"> • 发送「签到」每日打卡\n"
        f"> • 发送「我的信息」查看账户详情\n"
        f"\n"
        f"📋 **群规速览**\n"
        f"> • 请勿发送广告、政治、色情违规内容\n"
        f"> • 交流请保持友善，互相尊重\n"
        f"\n"
        f"🆔 群ID：{_short_openid(group_openid)}\n"
        f"⏱️ 入群时间：{event_time_str or '刚刚'}"
    )

    keyboard = _build_robot_joined_keyboard()

    try:
        result = await bot_api.send_group_message(
            group_openid, content="",
            markdown={"content": markdown_content},
            keyboard=keyboard,
            client_msg_id=str(uuid.uuid4()),
        )
        if _is_send_success(result):
            _log_send_success("机器人入群自我介绍", group_openid, f"group_name={group_name!r}")
        else:
            _log_send_failure("机器人入群自我介绍", group_openid, result)
    except Exception as e:
        logger.error(f"[群功能] 机器人入群自我介绍发送异常: {type(e).__name__}: {e}")


# ─────────────────────────────────────────────────────────────
# 4. 机器人被移出群（仅日志）
# ─────────────────────────────────────────────────────────────
async def on_group_del_robot(data: dict):
    """GROUP_DEL_ROBOT - 机器人被移出群"""
    group_openid = data.get("group_openid", "")
    op_openid = _extract_op_openid(data)
    timestamp = data.get("timestamp", 0)

    group_info = await resolve_group_name(group_openid)
    operator_text = (
        await _resolve_operator(group_openid, op_openid) if op_openid else ""
    )

    extras = [f"group_name={group_info['name']!r}"]
    if operator_text:
        extras.append(f"operator={operator_text!r}")
    if timestamp:
        extras.append(f"timestamp={_format_timestamp(timestamp)}")

    logger.info(
        f"[群事件] GROUP_DEL_ROBOT group={group_openid[:16]}... "
        + " ".join(extras)
    )

    # 清理缓存
    invalidate_group_cache(group_openid)
    # 清理该群的所有成员缓存（机器人被移出群后该群成员信息会失效）
    stale_keys = [k for k in _member_cache if k[0] == group_openid]
    for k in stale_keys:
        _member_cache.pop(k, None)
    if stale_keys:
        logger.debug(f"[群功能] 清理 {group_openid[:16]}... 共 {len(stale_keys)} 条成员缓存")

    # v35: 机器人被移出群 → 从群注册表 forget，避免 GUI 永久显示
    try:
        from src.modules.group_registry import GroupRegistry
        GroupRegistry.forget(group_openid)
    except Exception:
        pass


# ─────────────────────────────────────────────────────────────
# 5. 群打开消息推送（启用机器人）
# ─────────────────────────────────────────────────────────────
async def on_group_msg_receive(data: dict):
    """GROUP_MSG_RECEIVE - 群打开消息推送（机器人被启用）"""
    group_openid = data.get("group_openid", "")
    timestamp = data.get("timestamp", 0)

    logger.info(
        f"[群事件] GROUP_MSG_RECEIVE group={group_openid[:16]}... "
        f"timestamp={timestamp}"
    )

    if not group_openid:
        return

    # v35: 累积到群注册表
    try:
        from src.modules.group_registry import GroupRegistry
        GroupRegistry.record_seen(
            group_openid=group_openid,
            event_type="msg_receive",
            event_ts=timestamp,
        )
    except Exception:
        pass

    throttle = int((config.get("group", default={}) or {}).get("throttle_seconds", 60))
    if _throttled(group_openid, "msg_receive", throttle):
        return

    group_info = await resolve_group_name(group_openid)
    group_name = group_info["name"]
    event_time_str = _format_timestamp(timestamp)

    content = (
        f"🟢 群消息推送已开启\n"
        f"\n"
        f"🏷️ 群名：{group_name}\n"
        f"🆔 群ID：{_short_openid(group_openid)}\n"
        f"⏱️ 启用时间：{event_time_str or '刚刚'}\n"
        f"\n"
        f"✅ 现在可以直接 @我 或 发送「菜单」使用功能啦~"
    )
    try:
        result = await bot_api.send_group_message(
            group_openid, content=content,
            client_msg_id=str(uuid.uuid4())
        )
        if _is_send_success(result):
            _log_send_success("启用通知", group_openid, f"group_name={group_name!r}")
        else:
            _log_send_failure("启用通知", group_openid, result)
    except Exception as e:
        logger.error(f"[群功能] 启用通知发送异常: {type(e).__name__}: {e}")


# ─────────────────────────────────────────────────────────────
# 6. 群关闭消息推送（停用机器人）
# ─────────────────────────────────────────────────────────────
async def on_group_msg_reject(data: dict):
    """GROUP_MSG_REJECT - 群关闭消息推送（机器人被停用）"""
    group_openid = data.get("group_openid", "")
    timestamp = data.get("timestamp", 0)

    logger.info(
        f"[群事件] GROUP_MSG_REJECT group={group_openid[:16]}... "
        f"timestamp={timestamp}"
    )

    if not group_openid:
        return

    # v35: 累积到群注册表
    try:
        from src.modules.group_registry import GroupRegistry
        GroupRegistry.record_seen(
            group_openid=group_openid,
            event_type="msg_reject",
            event_ts=timestamp,
        )
    except Exception:
        pass

    throttle = int((config.get("group", default={}) or {}).get("throttle_seconds", 60))
    if _throttled(group_openid, "msg_reject", throttle):
        return

    group_info = await resolve_group_name(group_openid)
    group_name = group_info["name"]
    event_time_str = _format_timestamp(timestamp)

    content = (
        f"🔴 群消息推送已关闭\n"
        f"\n"
        f"🏷️ 群名：{group_name}\n"
        f"🆔 群ID：{_short_openid(group_openid)}\n"
        f"⏱️ 关闭时间：{event_time_str or '刚刚'}\n"
        f"\n"
        f"💡 机器人已停止推送此群消息，需要时请重新启用。"
    )
    try:
        result = await bot_api.send_group_message(
            group_openid, content=content,
            client_msg_id=str(uuid.uuid4())
        )
        if _is_send_success(result):
            _log_send_success("停用通知", group_openid, f"group_name={group_name!r}")
        else:
            _log_send_failure("停用通知", group_openid, result)
    except Exception as e:
        logger.error(f"[群功能] 停用通知发送异常: {type(e).__name__}: {e}")


# ─────────────────────────────────────────────────────────────
# 7. 入群申请
# ─────────────────────────────────────────────────────────────
async def on_group_join_request(data: dict):
    """GROUP_JOIN_REQUEST - 用户申请加入群

    事件体字段（QQ 官方）：
      group_openid     string  群 OpenID
      user_openid      string  申请人 OpenID
      application_id   string  申请 ID（用于审核/拒绝）
      message          string  申请留言（可选）
      timestamp        integer 申请时间

    机器人默认只记录日志 + 通知申请结果（由群主手动审核）。
    如果想自动通过/拒绝，请配置 config.group.auto_approve / auto_reject。
    """
    group_openid = data.get("group_openid", "")
    user_openid = data.get("user_openid", "")
    application_id = data.get("application_id", "")
    message = data.get("message", "") or data.get("comment", "")
    timestamp = data.get("timestamp", 0)

    logger.info(
        f"[群事件] GROUP_JOIN_REQUEST group={group_openid[:16]}... "
        f"user={_short_openid(user_openid)} application_id={application_id} "
        f"message={message[:50]!r} timestamp={timestamp}"
    )

    if not group_openid:
        return

    # v35: 累积到群注册表
    try:
        from src.modules.group_registry import GroupRegistry
        GroupRegistry.record_seen(
            group_openid=group_openid,
            event_type="join_request",
            event_ts=timestamp,
        )
    except Exception:
        pass

    # 拿到申请人昵称（如果可能）
    applicant = await _resolve_member(group_openid, user_openid)
    applicant_name = applicant.get("mention") or "申请人"

    group_info = await resolve_group_name(group_openid)
    group_name = group_info["name"]
    event_time_str = _format_timestamp(timestamp)

    # 群内通知（提示群主审核）
    content = (
        f"📥 **新的入群申请**\n"
        f"\n"
        f"👤 申请人：{applicant_name}\n"
        f"🆔 申请人ID：{_short_openid(user_openid)}\n"
        f"🏷️ 申请群：{group_name}\n"
        f"📝 留言：{message or '（无）'}\n"
        f"⏱️ 申请时间：{event_time_str or '刚刚'}\n"
        f"\n"
        f"💡 请群主/管理员在 QQ 群管理后台审核。"
    )

    # 节流按群隔离
    throttle = int((config.get("group", default={}) or {}).get("throttle_seconds", 60))
    if _throttled(group_openid, "join_request", throttle):
        return

    try:
        result = await bot_api.send_group_message(
            group_openid, content=content,
            client_msg_id=str(uuid.uuid4())
        )
        if _is_send_success(result):
            _log_send_success(
                "入群申请通知", group_openid,
                f"applicant={applicant_name!r} application_id={application_id}",
            )
        else:
            _log_send_failure("入群申请通知", group_openid, result)
    except Exception as e:
        logger.error(f"[群功能] 入群申请通知发送异常: {type(e).__name__}: {e}")


# ─────────────────────────────────────────────────────────────
# 8. 订阅授权状态变更
# ─────────────────────────────────────────────────────────────
async def on_subscribe_message_status(data: dict):
    """SUBSCRIBE_MESSAGE_STATUS - 订阅授权状态变更（频道向）"""
    logger.info(
        f"[群事件] SUBSCRIBE_MESSAGE_STATUS: {json.dumps(data, ensure_ascii=False)}"
    )
