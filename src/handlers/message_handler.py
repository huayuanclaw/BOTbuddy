"""
消息事件处理器 - 处理三种场景的消息事件：
  - AT_MESSAGE_CREATE    频道 @消息
  - GROUP_AT_MESSAGE_CREATE  群 @消息
  - C2C_MESSAGE_CREATE   C2C 私聊消息
  - DIRECT_MESSAGE_CREATE  频道私信

优化：
  - 添加限流保护
  - 统一错误处理
  - 使用公共图片发送模块
"""
import json
import os
import time
from pathlib import Path
import re
from src.modules.bot_api import bot_api
from src.modules.command_router import router, CommandContext
from src.modules.keyword_matcher import keyword_matcher
from src.modules.ai_client import ai_client
from src.modules.group_features import record_member, record_member_nickname, _pending_remove
from src.modules.community_features import record_broadcast_group
from src.modules.bot_health import record_message as _health_record_message, record_command as _health_record_command
from src.modules.md_template import get_template
from src.utils.logger import logger, truncate_id
from src.utils.rate_limiter import get_limiter
from src.utils.error_handler import sanitize_error
from src.utils.image_utils import send_url_image


def _extract_image_url(content: str, raw_data: dict) -> str:
    """
    从消息内容或原始数据中提取图片 URL
    优先级：CQ码中的url > attachments中的url > raw_data中的image_url
    """
    # 1. 从 CQ 码 [CQ:image,url=...] 中提取
    cq_matches = re.findall(r'\[CQ:image,(?:[^]]*url=([^],]+)[^]]*|[^]]*file=([^],]+)[^]]*)\]', content)
    for match in cq_matches:
        url = match[0] or match[1]
        if url and url.startswith("http"):
            return url

    # 2. 从 attachments 字段提取
    attachments = raw_data.get("attachments", [])
    if attachments:
        for att in attachments:
            url = att.get("url", "") or att.get("content_url", "")
            if url and url.startswith("http"):
                return url

    # 3. 从 media 字段提取
    media = raw_data.get("media", [])
    if media:
        for m in media:
            url = m.get("url", "") or m.get("content_url", "")
            if url and url.startswith("http"):
                return url

    return ""


def _clean_content(content: str, scene: str = "channel") -> str:
    """
    清理消息内容，移除 @机器人 标记
    - 频道/群聊：移除 <@!xxx>、<@xxx>、[@xxx] 等格式（xxx 不限数字）
    - C2C/私信：移除 @机器人 文字形式（可能出现在消息末尾）
    """
    # 移除 <@!xxx> 和 <@xxx> 格式（兼容任意 ID，不限纯数字）
    text = re.sub(r"<@!?[^>]+>\s*", "", content).strip()
    # 移除纯文本 @ 格式（如 [@123456] 或 [@abc_def]）
    text = re.sub(r"\[@[^\]]+\]\s*", "", text).strip()
    # C2C/私信：移除 @机器人 文字形式（区分大小写）
    if scene in ("c2c", "direct"):
        text = re.sub(r"@\S+\s*$", "", text).strip()
    return text


# ─── AI 开关（通过文件 GUI ↔ Bot 通信） ────────────────────

def _is_ai_enabled() -> bool:
    """检查 AI 自动回复是否启用。GUI 控制台通过写入 ai_status.json 控制。"""
    # message_handler.py 在 src/handlers/，需要回退两级到项目根目录
    status_file = Path(__file__).parent.parent.parent / "data" / "ai_status.json"
    try:
        if status_file.exists():
            with open(status_file, "r", encoding="utf-8") as f:
                data = json.load(f)
            return data.get("enabled", True)
    except Exception:
        pass
    return True  # 默认启用

def _set_ai_status(enabled: bool):
    """设置 AI 状态（供 GUI 调用）"""
    status_file = Path(__file__).parent.parent.parent / "data" / "ai_status.json"
    status_file.parent.mkdir(parents=True, exist_ok=True)
    with open(status_file, "w", encoding="utf-8") as f:
        json.dump({"enabled": enabled}, f)


def _record_c2c_reply(ctx: CommandContext, r, text: str, msg_type: int = 0):
    """C2C 场景：bot 自动回复后记录到控制面板「最近发送」（供查看/撤回）。

    只在单聊场景生效；内部异常不外抛，避免影响回复主流程。
    """
    if ctx.scene != "c2c":
        return
    try:
        from src.modules.gui_bridge import record_c2c_sent
        sent_id = ""
        if isinstance(r, dict):
            sent_id = str(r.get("id") or r.get("msg_id") or "")
        record_c2c_sent({
            "ts": time.time(),
            "openid": ctx.user_openid,
            "msg_id": sent_id,
            "msg_type": msg_type,
            "content": (text or "")[:200],
            "ok": True,
            "auto": True,   # 标记为 bot 自动回复（非 GUI 手动发送）
        })
    except Exception as e:
        logger.debug(f"[c2c] 记录自动回复失败: {e}")


async def _reply(ctx: CommandContext, text: str):
    """根据场景发送回复"""
    try:
        if ctx.scene == "channel":
            await bot_api.send_channel_message(ctx.channel_id, text, msg_id=ctx.msg_id)
        elif ctx.scene == "group":
            result = await bot_api.send_group_message(ctx.group_openid, text, msg_id=ctx.msg_id)
            logger.info(f"[群聊回复] group_openid={ctx.group_openid[:20]}..., 结果: {result.get('code', '?')}")
        elif ctx.scene == "c2c":
            r = await bot_api.send_c2c_message(ctx.user_openid, text, msg_id=ctx.msg_id)
            _record_c2c_reply(ctx, r, text)
        elif ctx.scene == "direct":
            await bot_api.send_direct_message(ctx.guild_id, text, msg_id=ctx.msg_id)
    except Exception as e:
        logger.error(f"发送回复失败 [{ctx.scene}]: {e}")


async def _reply_image(ctx: CommandContext, file_info: str, content: str = ""):
    """根据场景发送图片消息（主动推送模式，避免消息去重），返回发送结果 dict"""
    import uuid
    media = {"file_info": file_info}
    try:
        if ctx.scene == "c2c":
            # 使用 client_msg_id 主动推送，避免 msg_id 去重问题
            r = await bot_api.send_c2c_message(
                ctx.user_openid, content=content, media=media,
                client_msg_id=str(uuid.uuid4())
            )
            _record_c2c_reply(ctx, r, content or "[图片]", msg_type=7)
            return r
        elif ctx.scene == "direct":
            # 频道私信暂不支持图片，走文字回复
            return await bot_api.send_direct_message(ctx.guild_id, content=content, msg_id=ctx.msg_id)
        elif ctx.scene == "channel":
            return await bot_api.send_channel_message(
                ctx.channel_id, content, media=media
            )
        elif ctx.scene == "group":
            return await bot_api.send_group_message(
                ctx.group_openid, content=content, media=media
            )
    except Exception as e:
        logger.error(f"发送图片失败 [{ctx.scene}]: {e}")
        return {}


async def _reply_ark(ctx: CommandContext, ark: dict):
    """根据场景发送 Ark 模板消息（小程序卡片等）"""
    import uuid
    try:
        if ctx.scene == "c2c":
            r = await bot_api.send_c2c_message(
                ctx.user_openid, ark=ark,
                client_msg_id=str(uuid.uuid4())
            )
            _record_c2c_reply(ctx, r, "[Ark 卡片]", msg_type=3)
        elif ctx.scene == "group":
            await bot_api.send_group_message(
                ctx.group_openid, ark=ark, msg_id=ctx.msg_id
            )
        elif ctx.scene == "channel":
            await bot_api.send_channel_message(
                ctx.channel_id, ark=ark, msg_id=ctx.msg_id
            )
        elif ctx.scene == "direct":
            # 频道私信不支持 Ark，忽略
            logger.debug(f"[{ctx.scene}] Ark 消息暂不支持")
    except Exception as e:
        logger.error(f"发送 Ark 失败 [{ctx.scene}]: {e}")


async def _reply_markdown_keyboard(ctx: CommandContext, markdown: dict, keyboard: dict):
    """
    根据场景发送 Markdown 消息 + 消息按钮(Keyboard)
    支持群聊和 C2C 单聊场景
    
    :param markdown: {"content": "..."} 或 {"custom_template_id": "...", "params": [...]}
    :param keyboard: {"content": {"rows": [...]}} 或 {"id": "..."}
    """
    import uuid
    try:
        if ctx.scene == "c2c":
            # C2C 单聊：优先用 msg_id 被动回复（避免主动消息权限报错 40034105）
            # 只在 msg_id 为空时才退回到 client_msg_id 主动推送
            if ctx.msg_id:
                r = await bot_api.send_c2c_message(
                    ctx.user_openid, markdown=markdown, keyboard=keyboard,
                    msg_id=ctx.msg_id
                )
            else:
                r = await bot_api.send_c2c_message(
                    ctx.user_openid, markdown=markdown, keyboard=keyboard,
                    client_msg_id=str(uuid.uuid4())
                )
            _record_c2c_reply(
                ctx, r, markdown.get("content", "") or "[Markdown 卡片]", msg_type=2)
        elif ctx.scene == "group":
            # 群聊：被动回复
            await bot_api.send_group_message(
                ctx.group_openid, markdown=markdown, keyboard=keyboard,
                msg_id=ctx.msg_id
            )
        elif ctx.scene == "channel":
            # 频道：需要内邀开通 Markdown，降级为纯文本
            content = markdown.get("content", "")
            if content:
                await bot_api.send_channel_message(
                    ctx.channel_id, content, msg_id=ctx.msg_id
                )
            else:
                logger.debug(f"[channel] Markdown 模板消息暂不支持，降级跳过")
        elif ctx.scene == "direct":
            # 频道私信：降级为纯文本
            content = markdown.get("content", "")
            if content:
                await bot_api.send_direct_message(
                    ctx.guild_id, content, msg_id=ctx.msg_id
                )
        logger.info(f"[{ctx.scene}] Markdown+Keyboard 消息已发送")
    except Exception as e:
        logger.error(f"发送 Markdown+Keyboard 失败 [{ctx.scene}]: {e}")
        # 降级：尝试发送纯文本
        try:
            content = markdown.get("content", "菜单加载失败，请发送 帮助")
            await _reply(ctx, content)
        except:
            pass


# ─────────────────────────────────────────────────────────────
#  QQ 验证码登录（生成 + 存云端）
# ─────────────────────────────────────────────────────────────

def _generate_qq_verify_code(qq_openid: str) -> str:
    """生成 6 位验证码并存入云端 qq_verification_codes 集合。"""
    import random
    import httpx
    import os
    from src.modules.cloudbase_command_consumer import KV_SHARED_TOKEN

    api_url = os.environ.get("MINIPROGRAM_API_URL", "")

    code = f"{random.randint(100000, 999999)}"
    try:
        with httpx.Client(timeout=10.0) as client:
            resp = client.post(
                api_url,
                json={
                    "action": "auth/store_qq_code",
                    "qqOpenid": qq_openid,
                    "code": code,
                    "_token": KV_SHARED_TOKEN,
                },
            )
            resp.raise_for_status()
            result = resp.json()
            if result.get("code") != 0:
                logger.warning(f"[验证码] 云端存储失败: {result}")
        logger.info(f"[验证码] 已为 {qq_openid} 生成 {code}")
    except Exception as e:
        logger.error(f"[验证码] 云端存储异常: {e}")
        # 即使云端写入失败也返回 code（用户可重试）
    return code


# ─────────────────────────────────────────────────────────────
# 通用消息处理（被所有场景调用）
# ─────────────────────────────────────────────────────────────

async def process_message(ctx: CommandContext):
    """统一消息处理逻辑：命令 → 关键词 → 图片识别 → AI回复（仅C2C/私信）"""
    from src.modules.bot_health import record_error as _health_record_error
    try:
        return await _process_message_inner(ctx)
    except Exception as _e:
        _health_record_error(f"process_message:{ctx.scene}", repr(_e))
        logger.exception(f"process_message 未捕获异常: {_e}")
        try:
            await _reply(ctx, "⚠️ 内部处理异常，请稍后重试。")
        except Exception:
            pass


async def _process_message_inner(ctx: CommandContext):
    """process_message 的真实实现（被外层 try/except 包装）"""

    # 0. 限流检查
    limiter = get_limiter()
    allowed, retry_after = await limiter.is_allowed(ctx.sender_id)
    if not allowed:
        await _reply(ctx, f"⚠️ 操作太频繁，请 {retry_after} 秒后再试～")
        return
    
    # 1. 用户发送了图片（无文字命令）→ 自动触发拍照识花
    if ctx.image_url and not ctx.raw_content.strip():
        if ctx.scene in ("c2c", "direct"):
            from src.modules.flower_commands import cmd_identify
            logger.info(f"自动触发拍照识花 [{truncate_id(ctx.sender_id)}]")
            try:
                result = await cmd_identify(image_url=ctx.image_url)
                # 处理返回结果 (文本, 二维码图片, 百科图片URL列表)
                if isinstance(result, tuple):
                    text, qr_image, baike_images = result
                    # 发送百科图片
                    openid = ctx.user_openid or ctx.sender_id
                    for img_url in baike_images[:2]:
                        await send_url_image(
                            openid, img_url,
                            content="📷 百度百科图片",
                            scene=ctx.scene
                        )
                    # 发送文字（包含小程序入口）
                    await _reply(ctx, text)
                else:
                    await _reply(ctx, result)
            except Exception as e:
                logger.error(f"自动拍照识花失败: {e}")
                await _reply(ctx, "⚠️ 识别失败，请稍后再试。")
            return
        # 频道/群聊：图片不自动触发
        logger.debug(f"[{ctx.scene}] 收到图片但无命令")
        return

    # 1.5 群发 / 公告 前缀（#群发# / #公告#，管理员专用，群聊/C2C 均支持）
    if ctx.raw_content.startswith("#群发#") or ctx.raw_content.startswith("#公告#"):
        if ctx.raw_content.startswith("#群发#"):
            from src.modules.community_features import cmd_broadcast
            content = ctx.raw_content[len("#群发#"):].strip()
            logger.info(f"[群发] 触发广播: 用户={truncate_id(ctx.sender_id)} 长度={len(content)}")
            result = await cmd_broadcast(content, ctx.sender_id)
        else:
            from src.modules.community_features import cmd_announce
            content = ctx.raw_content[len("#公告#"):].strip()
            logger.info(f"[公告] 触发发布: 用户={truncate_id(ctx.sender_id)} 长度={len(content)}")
            result = await cmd_announce(content, ctx.sender_id)
        text = result["text"] if isinstance(result, dict) else str(result)
        await _reply(ctx, text)
        return

    # 1.6 QQ 验证码登录（/验证码 → 生成 6 位数字码存云端）
    _raw = ctx.raw_content.strip()
    if _raw == "/验证码" or _raw == "验证码":
        logger.info(f"[验证码] 用户 {truncate_id(ctx.sender_id)} 请求登录验证码")
        try:
            code = _generate_qq_verify_code(ctx.user_openid or ctx.sender_id)
            await _reply(ctx, f"✅ 您的登录验证码是：{code}\n⏱ 5 分钟内有效，请输入小程序「QQ 一键登录」页面。")
        except Exception as _ve:
            logger.exception("[验证码] 生成失败")
            await _reply(ctx, "⚠️ 验证码生成失败，请稍后重试。")
        return

    # 2. 尝试处理为命令
    try:
        # 先取出命令名（去掉 / 前缀和首词）用于统计
        _cmd_first = ctx.raw_content.strip().split(maxsplit=1)[0] if ctx.raw_content.strip() else ""
        if _cmd_first.startswith("/"):
            _cmd_first = _cmd_first[1:] or "unknown"
        if _cmd_first:
            _health_record_command(_cmd_first)
        handled = await router.handle(ctx)
        if handled:
            return
    except Exception as e:
        logger.error(f"命令处理失败: {e}")
        await _reply(ctx, sanitize_error(e))
        return

    # 3. 自定义口令模板匹配（非注册命令的 slot，如「测试」）
    tpl = get_template(ctx.raw_content)
    if tpl:
        content = tpl.get("content", "")
        if content:
            await _reply_markdown_keyboard(
                ctx,
                {"content": content},
                tpl.get("keyboard")
            )
            return

    # 4. 关键词匹配
    reply_text = keyword_matcher.match(ctx.raw_content)
    if reply_text:
        await _reply(ctx, reply_text)
        return

    # 4.5 六位数字识别：自动路由到绑定命令（新用户常用场景）
    if ctx.scene in ("c2c", "direct"):
        stripped = ctx.raw_content.strip()
        if re.match(r'^\d{6}$', stripped):
            from src.modules.bind_qq import cmd_bind
            logger.info(f"自动识别6位绑定码 [{truncate_id(ctx.sender_id)}]: {stripped}")
            try:
                result = await cmd_bind(ctx.sender_id, stripped)
                await _reply(ctx, result)
            except Exception as e:
                logger.error(f"自动绑定失败: {e}")
                await _reply(ctx, f"⚠️ 绑定失败：{str(e)}")
            return

    # 4.6 会话等待状态检查（如花卉问答等待输入）
    from src.handlers.common import get_pending_action, handle_pending_flower_qa
    pending_action = get_pending_action(ctx.sender_id)
    if pending_action == "flower_qa":
        handled = await handle_pending_flower_qa(ctx)
        if handled:
            return

    # 5. C2C/私信：自动转发给 AI（DeepSeek）回复，无需 /ai 命令
    if ctx.scene in ("c2c", "direct"):
        if not _is_ai_enabled():
            logger.info(f"[AI开关] 已关闭，忽略消息: {ctx.raw_content[:30]}...")
            return
        if ctx.raw_content.strip():
            try:
                answer = await ai_client.chat(ctx.sender_id, ctx.raw_content)
                await _reply(ctx, f"🤖 {answer}")
            except Exception as e:
                logger.error(f"AI 回复失败: {e}")
                await _reply(ctx, "⚠️ AI 服务暂时不可用，请稍后重试。")
        return

    # 6. 频道/群聊：未匹配时不回复（避免刷屏），但记录日志
    logger.info(f"[{ctx.scene}] 未匹配消息: {ctx.raw_content[:50]}")


# ─────────────────────────────────────────────────────────────
# 频道 @消息 处理器
# ─────────────────────────────────────────────────────────────

async def on_at_message_create(data: dict):
    """AT_MESSAGE_CREATE - 频道内 @机器人 消息"""
    author = data.get("author", {})
    raw_content = data.get("content", "")
    sender_id = author.get("id", "")
    _health_record_message("channel", sender_id, "")
    ctx = CommandContext(
        scene="channel",
        msg_id=data.get("id", ""),
        sender_id=sender_id,
        sender_name=author.get("username", ""),
        guild_id=data.get("guild_id", ""),
        channel_id=data.get("channel_id", ""),
        raw_content=_clean_content(raw_content, "channel"),
        image_url=_extract_image_url(raw_content, data),
        raw_data=data
    )
    logger.info(f"[频道] {ctx.sender_name}: {ctx.raw_content[:80]}")
    await process_message(ctx)


# ─────────────────────────────────────────────────────────────
# 群 @消息 处理器
# ─────────────────────────────────────────────────────────────

async def on_group_at_message_create(data: dict):
    """GROUP_AT_MESSAGE_CREATE - QQ 群内 @机器人 消息"""
    author = data.get("author", {})
    raw_content = data.get("content", "")
    group_openid = data.get("group_openid", "")
    sender_id = author.get("member_openid", "") or author.get("id", "")
    sender_name = author.get("username", "") or author.get("member_openid", "")[:8]
    sender_avatar = (
        author.get("avatar", "")
        or author.get("avatar_url", "")
    )

    # ── ★ 顺手缓存发言成员的昵称 + 头像，供未来的「退群提示」使用 ──
    # QQ API 的 author.avatar 字段会返回完整 HTTPS 头像 URL，比手工构造
    # 的 CDN URL 更稳（带 token）；手工构造的 URL 作为兜底。
    if group_openid and sender_id:
        try:
            # 标记该成员首次发言：从「待观察」里移除
            was_pending = _pending_remove(group_openid, sender_id)
            record_member(
                group_openid, sender_id,
                nickname=sender_name,
                avatar_url=sender_avatar,
            )
            if was_pending:
                logger.info(
                    f"[群功能] 首次发言回填昵称: group={group_openid[:16]}... "
                    f"member={sender_id[:12]}... nickname={sender_name!r}"
                )
        except Exception:
            pass  # 缓存失败绝不能影响主流程

    # ★ 顺手登记群组到 broadcast_groups（CLA-qq-bot 自动注册设计）
    # 群内 @ 机器人 → 自动写入 groups.json，群列表就有了
    if group_openid:
        try:
            gname = data.get("group_name", "") or data.get("group_info", {}).get("name", "")
            record_broadcast_group(group_openid, gname)
        except Exception:
            pass

    cleaned = _clean_content(raw_content, "group")
    logger.info(f"[群消息] 原始: {raw_content[:120]} → 清理后: {cleaned[:80]}")
    logger.info(f"[群消息] author keys: {list(author.keys())}, group_openid={data.get('group_openid', '')[:20]}")
    _health_record_message("group", sender_id, group_openid)

    ctx = CommandContext(
        scene="group",
        msg_id=data.get("id", ""),
        sender_id=sender_id,
        sender_name=sender_name,
        group_openid=data.get("group_openid", ""),
        raw_content=cleaned,
        image_url=_extract_image_url(raw_content, data),
        raw_data=data
    )
    logger.info(f"[群聊] {truncate_id(ctx.sender_id)}: {ctx.raw_content[:80]}")
    await process_message(ctx)


# ─────────────────────────────────────────────────────────────
# C2C 私聊消息处理器
# ─────────────────────────────────────────────────────────────

async def on_c2c_message_create(data: dict):
    """C2C_MESSAGE_CREATE - 用户直接私聊机器人"""
    author = data.get("author", "")
    raw_content = data.get("content", "")
    user_id = author.get("user_openid", "")
    _health_record_message("c2c", user_id, "")
    ctx = CommandContext(
        scene="c2c",
        msg_id=data.get("id", ""),
        sender_id=user_id,
        user_openid=user_id,
        raw_content=_clean_content(raw_content, "c2c"),
        image_url=_extract_image_url(raw_content, data),
        raw_data=data
    )
    logger.info(f"[C2C] {truncate_id(ctx.sender_id)}: {ctx.raw_content[:80]}")
    # 单聊控制面板：把收到的消息入队供 GUI 轮询（失败不影响主流程）
    try:
        from src.modules.gui_bridge import push_c2c_event
        push_c2c_event({
            "ts": time.time(),
            "openid": user_id,
            "msg_id": ctx.msg_id,
            "msg_type": data.get("msg_type", 0),
            "content": raw_content[:500],
            "author": ctx.raw_content[:200] or "",
        })
    except Exception:
        logger.exception("[c2c] push_c2c_event 入队失败，详见日志")
    await process_message(ctx)


# ─────────────────────────────────────────────────────────────
# 频道私信消息处理器
# ─────────────────────────────────────────────────────────────

async def on_direct_message_create(data: dict):
    """DIRECT_MESSAGE_CREATE - 频道私信消息"""
    author = data.get("author", {})
    raw_content = data.get("content", "")
    ctx = CommandContext(
        scene="direct",
        msg_id=data.get("id", ""),
        sender_id=author.get("id", ""),
        sender_name=author.get("username", ""),
        guild_id=data.get("guild_id", ""),
        channel_id=data.get("channel_id", ""),
        raw_content=_clean_content(raw_content, "direct"),
        image_url=_extract_image_url(raw_content, data),
        raw_data=data
    )
    logger.info(f"[私信] {ctx.sender_name}: {ctx.raw_content[:80]}")
    await process_message(ctx)
