# -*- coding: utf-8 -*-
"""命令公共层：原 command_handlers.py 的非命令顶层定义（helper + 共享 imports）。
插件命令通过 `from src.handlers.common import *` 复用其中的 helper 与外部模块引用。
"""

from src.modules.command_router import router, CommandContext
import asyncio
from src.modules.news_fetcher import news_fetcher
from src.modules.history_today import fetch_today_in_history
from src.modules.flower_care import get_flower_knowledge
from src.modules.seasonal_care import get_seasonal_care, get_seasonal_care_weather_enhanced
from src.modules.weather_alert import get_weather_alert
from src.modules.weather import fetch_weather
from src.modules.disease_diagnosis import diagnose_plant
from src.modules.bind_qq import cmd_bind
from src.modules.flower_commands import cmd_identify as do_identify
from src.modules.reminder import cmd_remind
from src.modules.fun_test import (
    get_personality,
    get_daily_lucky_flower,
    get_flower_language,
    get_fortune,
)
from src.utils.config import config, data_dir
from src.modules.group_features import _is_send_success
from src.utils.logger import logger, truncate_id
from src.utils.error_handler import sanitize_error
from src.utils.image_utils import send_local_image, send_url_image, send_multiple_images, upload_and_send_image
import time as _time
import re
from src.modules.bot_api import bot_api as _bot
from src.handlers.message_handler import _reply as _reply_admin
from src.modules.channel_features import get_role_id_by_name as _get_role_id
from src.modules.community_features import (
    build_community_main_markdown,
    build_community_main_keyboard,
    is_community_admin,
    get_community_status,
    cmd_location, cmd_weather, cmd_service, cmd_service_list,
    cmd_market_publish, cmd_market_search,
    cmd_companion_publish, cmd_companion_list,
    cmd_help_publish, cmd_help_list, cmd_help_respond,
    cmd_announce_publish, cmd_announce_list,
    cmd_checkin, cmd_my_points, cmd_points_leaderboard,
    cmd_review,
    cmd_express, cmd_express_history, cmd_express_h5,
    cmd_food,
    cmd_reminder_create, cmd_reminder_list, cmd_reminder_delete,
)
from src.modules.community_features import (
    get_sub_keyboard_for, build_group_mgmt_keyboard, build_admin_keyboard,
    cmd_distance, cmd_navigate,
    cmd_clear_location, cmd_my_location,
    cmd_my_id, cmd_set_admin,
    cmd_my_list_groups, cmd_set_group_broadcast,
    record_broadcast_group,
)

"""
内置命令集合 - 中文指令版
主命令均为中文，英文作为别名保持向后兼容：

📖 通用指令
  /在线      — 在线检测       (别名: /ping)
  /菜单      — 功能菜单(按钮)  (别名: /menu)
  /帮助      — 帮助菜单(按钮)  (别名: /help)
  /新闻      — 今日热点新闻   (别名: /news)
  /历史      — 历史上的今天   (别名: /history)

🔗 账号绑定
  /绑定      — 查看/绑定小程序 (别名: /bind)

🌻 花园游戏（精简版）
  /花园游戏       — 查看花园状态   (别名: /hgarden)
  /花园游戏指令   — 花园专属帮助
  /种             — 播种           (别名: /plant)
  /浇             — 花园浇水       (别名: /hwater)
  /全收           — 一键收获       (别名: /harvestall)
  /签到           — 每日签到       (别名: /signin)
  /等级榜         — 等级排行榜     (别名: /rank)
  /种子商城       — 查看种子商城   (别名: /shop)
  /我的信息       — 查看我的信息   (别名: /myinfo)
  [保留但不显示]: /施肥 /打药 /收获 /铲除 /水滴榜

🌸 花卉知识
  /花卉      — 花卉养护知识   (别名: /flower)
  /识花      — 拍照识花       (别名: /identify)
  /诊断      — 拍照诊断病虫害 (别名: /diagnose)
  /养护      — 当月养护日历   (别名: /season)

🌤️ 天气 / 资讯
  /天气      — 天气预报       (别名: /weather)
  /天气提醒  — 天气联动提醒   (别名: /alert)
  /提醒      — 定时提醒       (别名: /remind)

🌱 微信/QQ小程序
  BOTbuddy — 微信/QQ小程序，数据与QQ机器人互通
"""
_pending_inputs = {}  # { sender_id: { "action": str, "created_at": float } }
_PENDING_TIMEOUT = 300  # 5分钟超时
def set_pending_input(sender_id: str, action: str):
    """设置用户等待输入状态"""
    _pending_inputs[sender_id] = {"action": action, "created_at": _time.time()}
def get_pending_action(sender_id: str) -> str | None:
    """获取用户当前等待的操作类型，超时自动清除"""
    state = _pending_inputs.get(sender_id)
    if not state:
        return None
    if _time.time() - state["created_at"] > _PENDING_TIMEOUT:
        del _pending_inputs[sender_id]
        return None
    return state["action"]
def clear_pending_input(sender_id: str):
    """清除用户等待状态"""
    _pending_inputs.pop(sender_id, None)
async def _reply(ctx: CommandContext, text: str):
    from src.handlers.message_handler import _reply as send_reply
    await send_reply(ctx, text)
async def _send_ark(ctx: CommandContext, ark: dict):
    """发送 Ark 模板消息"""
    from src.handlers.message_handler import _reply_ark
    await _reply_ark(ctx, ark)
async def _send_menu(ctx: CommandContext, markdown: dict, keyboard: dict,
                  image_path: str = None):
    """
    发送 Markdown 消息 + 消息按钮 + 图片

    统一方案：Markdown+Keyboard 在前，图片在后。不论 C2C 还是群聊都遵循此顺序。
    """
    import os
    from src.handlers.message_handler import _reply_markdown_keyboard

    # ── 统一方案：Markdown+Keyboard 在前，图片在后 ──
    await _reply_markdown_keyboard(ctx, markdown, keyboard)

    if image_path and os.path.isfile(image_path):
        with open(image_path, 'rb') as f:
            await _reply_image_bytes(ctx, f.read())
    elif image_path:
        logger.warning(f"菜单头图不存在: {image_path}")
async def _handle_plant_menu(ctx: CommandContext, api):
    """
    处理「种植」菜单：先显示地块选择，再选花卉
    新流程：点击「🌱 种植」→ 选择地块(1-6) → 显示花卉按钮 → 执行种植
    不需要调API，直接展示地块选择
    """
    from src.modules.menu_manager import build_plant_land_select_message
    msg = build_plant_land_select_message()
    await _send_menu(ctx, msg["markdown"], msg["keyboard"])
async def _reply_image_bytes(ctx: CommandContext, png_bytes: bytes, content: str = "") -> bool:
    """上传 PNG 字节并通过正确方式发送图片，返回是否成功"""
    import base64
    import uuid
    from src.handlers.message_handler import _reply_image
    from src.modules.bot_api import bot_api
    try:
        image_b64 = base64.b64encode(png_bytes).decode("utf-8")
        # C2C / group 用 upload_file；channel 也用同样接口
        openid = ctx.user_openid or ctx.sender_id
        file_info_resp = await bot_api.upload_file(
            openid=openid,
            file_type=1,
            file_data=image_b64,
        )
        file_info = file_info_resp.get("file_info", "")
        if not file_info:
            logger.warning(f"upload_file 未返回 file_info: {file_info_resp}")
            return False
        result = await _reply_image(ctx, file_info, content=content)
        # _request 在 400 时不抛异常只打 warning，必须用成功判据确认图片是否真发出去
        if not _is_send_success(result):
            logger.warning(f"_reply_image_bytes 发送未成功: {result}")
            return False
        return True
    except Exception as e:
        logger.warning(f"_reply_image_bytes 失败: {e}")
        return False
PLANT_CATEGORIES = [
    {"id": "caoben",   "name": "草本植物", "icon": "🌱",   "desc": "草质茎，柔软多汁"},
    {"id": "muben",   "name": "木本植物", "icon": "🌳",   "desc": "木质茎，多年生"},
    {"id": "tengben",  "name": "藤本植物", "icon": "🍇",   "desc": "攀援或匍匐生长"},
    {"id": "lanke",    "name": "兰科植物", "icon": "🌺",   "desc": "花形优雅，高观赏价值"},
    {"id": "shuisheng","name": "水生植物", "icon": "💧",   "desc": "生长在水中或湿地"},
    {"id": "qiugen",   "name": "球根植物", "icon": "🧅",   "desc": "地下贮藏器官发达"},
    {"id": "sugen",   "name": "宿根植物", "icon": "🌿",   "desc": "多年生，地下部分存活"},
    {"id": "duorou",   "name": "多肉植物", "icon": "🌵",   "desc": "肉质茎叶，耐旱好养"},
    {"id": "guanye",   "name": "观叶植物", "icon": "🍃",   "desc": "叶片美观，净化空气"},
]
def build_flower_qa_keyboard() -> dict:
    """构建花卉问答页面的快捷操作键盘"""
    rows = [
        {"buttons": [
            _make_button("fq_rose", "🌹 玫瑰", "/花卉 玫瑰"),
            _make_button("fq_sunflower", "🌻 向日葵", "/花卉 向日葵"),
            _make_button("fq_succulent", "🪴 多肉", "/花卉 多肉"),
        ]},
        {"buttons": [
            _make_button("fq_hydrangea", "💮 绣球", "/花卉 绣球花"),
            _make_button("fq_lavender", "💜 薰衣草", "/花卉 薰衣草"),
            _make_button("fq_tulip", "🌷 郁金香", "/花卉 郁金香"),
        ]},
        {"buttons": [
            _make_button("fq_care", "📖 养护指南", "养护指南", style=0),
            _make_button("fq_back", "⬅️ 返回主菜单", "帮助", style=0),
        ]},
    ]
    return {"content": {"rows": rows}}
async def handle_pending_flower_qa(ctx: CommandContext) -> bool:
    """处理等待中的花卉问答输入。返回 True 表示已处理。"""
    text = ctx.raw_content.strip()
    if not text:
        return False
    clear_pending_input(ctx.sender_id)
    logger.info(f"花卉问答(交互式) [{text}] [{truncate_id(ctx.sender_id)}]")
    try:
        result = await get_flower_knowledge(text)
        # 追加"继续提问"提示
        result += "\n\n---\n💡 继续提问可再次点击 **花卉问答** 按钮"
        await _reply(ctx, result)
    except Exception as e:
        logger.error(f"花卉知识失败: {e}")
        await _reply(ctx, "⚠️ 获取失败，请稍后再试。")
    return True
def _get_land_num(args: str, default: int = 1) -> int:
    """从参数中提取地块编号（1-6），默认1
    
    支持各种写法：1、 1、浇1、第1块、地块1 等
    """
    import re
    # 匹配 1-6，且前后是边界/非数字（如 浇1、1块、地块1、1）
    m = re.search(r'(?:^|[^\d])([1-6])(?=[^\d]|$)', args)
    return int(m.group(1)) if m else default
async def _ensure_bound(ctx: CommandContext, api) -> bool:
    """检查绑定状态，未绑定则提示并返回 False

    注意：群聊场景下 sender_id 是 member_openid，与 C2C 的 user_openid 不同，
    绑定系统存的是 user_openid，因此群聊不做绑定检查，直接放行让 API 报错。
    """
    # 群聊场景：member_openid 与绑定系统的 user_openid 不同，跳过检查
    if ctx.scene == "group":
        return True
    try:
        status = await api.check_bind_status(ctx.sender_id)
        if not status.get("bound"):
            from src.modules.bind_qq import reply_unbound
            # C2C 场景下 ctx.sender_id 即 user_openid，可自动填入模板
            openid = ctx.sender_id if ctx.scene == "c2c" else None
            await reply_unbound(ctx, openid)
            return False
        return True
    except Exception:
        return True  # 查询失败时放行，让后续接口报具体错误
logger.info(f"已注册 {len(router._commands)} 个命令")
async def _do_exchange_gold(ctx, api, num_str: str, prefix: str):
    """执行金币兑换水滴"""
    try:
        exchange_amount = int(num_str)
    except ValueError:
        await _reply(ctx, f"⚠️ 请输入有效的数字。用法：{prefix}兑换 金币 100")
        return

    if exchange_amount % 5 != 0:
        await _reply(ctx, f"⚠️ 金币兑换必须为 5 的整数倍（5 金币 = 1 水滴）。{exchange_amount} 不是 5 的倍数。")
        return
    if exchange_amount <= 0:
        await _reply(ctx, "⚠️ 兑换数量必须大于 0。")
        return

    try:
        res = await api.happy_exchange_gold(ctx.sender_id, exchange_amount)
        droplet_gain = exchange_amount // 5
        if res.get("code") == 0:
            msg = res.get("msg", "")
            lines = [
                "# ✅ 兑换成功",
                "",
                f"消耗 💰 **{exchange_amount}** 金币",
                f"获得 💧 **{droplet_gain}** 水滴",
            ]
            if msg:
                lines.append("")
                lines.append(msg)
            lines.append("")
            lines.append(f"💡 发送 {prefix}我的信息 查看最新数据")
            await _reply(ctx, "\n".join(lines))
        else:
            err_msg = res.get('msg') or res.get('message') or '兑换失败，请稍后再试'
            logger.error(f"金币兑换失败: code={res.get('code')}, msg={err_msg}, full={res}")
            await _reply(ctx, f"⚠️ {err_msg}")
    except Exception as e:
        logger.error(f"金币兑换异常: {e}", exc_info=True)
        await _reply(ctx, f"⚠️ 兑换异常：{str(e)[:100]}")
async def _do_exchange_points(ctx, api, num_str: str, prefix: str):
    """执行积分兑换水滴"""
    try:
        exchange_amount = int(num_str)
    except ValueError:
        await _reply(ctx, f"⚠️ 请输入有效的数字。用法：{prefix}兑换 积分 100")
        return

    if exchange_amount % 10 != 0:
        await _reply(ctx, f"⚠️ 积分兑换必须为 10 的整数倍（10 积分 = 1 水滴）。{exchange_amount} 不是 10 的倍数。")
        return
    if exchange_amount <= 0:
        await _reply(ctx, "⚠️ 兑换数量必须大于 0。")
        return

    try:
        res = await api.happy_exchange_points(ctx.sender_id, exchange_amount)
        droplet_gain = exchange_amount // 10
        if res.get("code") == 0:
            msg = res.get("msg", "")
            lines = [
                "# ✅ 兑换成功",
                "",
                f"消耗 ⭐ **{exchange_amount}** 积分",
                f"获得 💧 **{droplet_gain}** 水滴",
            ]
            if msg:
                lines.append("")
                lines.append(msg)
            lines.append("")
            lines.append(f"💡 发送 {prefix}我的信息 查看最新数据")
            await _reply(ctx, "\n".join(lines))
        else:
            err_msg = res.get('msg') or res.get('message') or '兑换失败，请稍后再试'
            logger.error(f"积分兑换失败: code={res.get('code')}, msg={err_msg}, full={res}")
            await _reply(ctx, f"⚠️ {err_msg}")
    except Exception as e:
        logger.error(f"积分兑换异常: {e}", exc_info=True)
        await _reply(ctx, f"⚠️ 兑换异常：{str(e)[:100]}")
async def _check_channel_admin(ctx: CommandContext) -> bool:
    """判断执行者是否有频道管理权限。

    优先级：1) channel.admin.allowed_user_ids 白名单；
            2) 无白名单时，检查执行者是否为频道管理员/群主（role>=2）。
    API 失败时默认拒绝，避免越权。
    """
    admin_cfg = (config.get("channel") or {} or {}).get("admin", {}) or {}
    allowed = admin_cfg.get("allowed_user_ids", []) or []
    if allowed:
        return str(ctx.sender_id) in [str(x) for x in allowed]
    try:
        m = await _bot.get_guild_member(ctx.guild_id, ctx.sender_id)
        role = int(m.get("role", 1) or 1)
        return role >= 2
    except Exception as e:
        logger.warning(f"[频道管理] 权限校验异常（默认拒绝）: {e}")
        return False
def _resolve_target_id(arg: str) -> str:
    """从 <@!id> 或纯数字中提取用户/消息 ID"""
    if not arg:
        return ""
    m = re.search(r"<@!?(\d+)>", arg)
    if m:
        return m.group(1)
    m = re.search(r"(\d{6,})", arg)
    return m.group(1) if m else ""
def _parse_minutes(arg, default: int) -> int:
    try:
        return max(1, int(float(arg)))
    except (ValueError, TypeError):
        return default
def _default_mute_minutes() -> int:
    cfg = (config.get("channel") or {} or {}).get("admin", {}) or {}
    return max(1, int(cfg.get("default_mute_seconds", 600) // 60))
def _errcode(res: dict):
    if not isinstance(res, dict):
        return None
    # 兼容新旧文档字段：errcode（旧）/ err_code（新 API v2）/ retcode / code
    return (res.get("code")
            or res.get("errcode")
            or res.get("err_code")
            or res.get("retcode"))
_GEN_URL_ERR = {
    "10001": "请求参数异常，请检查参数（callback_data 最长 32 字符）",
    "10002": "请求头异常，请检查 Authorization 是否正确",
    "10003": "查询机器人信息异常，请确认机器人是否存在/已上线",
    "10044": "从协议头获取 uin 失败，请检查 Authorization Header 是否正确",
    "11004": "生成分享 ARK 失败，请稍后重试",
    "100017": "接口调用超过频率限制，请稍后重试",
    "40023001": "接口调用超过频率限制，请稍后重试",
}
def _is_guild_id(arg: str) -> bool:
    """判断是否为合法频道 ID（15-19 位纯数字）"""
    a = (arg or "").strip()
    return a.isdigit() and 15 <= len(a) <= 19
async def _admin_guard(ctx: CommandContext) -> bool:
    """权限 + 场景前置检查，返回 True 表示通过。

    支持两种触发场景：
    1) 频道内（scene=='channel'）：直接用事件自带的 guild_id，需 @机器人 触发。
    2) 私信/群（scene 为 c2c/group/direct）：首参必须是目标频道 guild_id，
       其余参数位置保持不变（如 /禁言 频道ID @用户 [分钟]），以此绕开
       「频道内 @ 收不到」导致管理命令无法触发的死结。
    """
    admin_cfg = (config.get("channel") or {} or {}).get("admin", {}) or {}
    if not admin_cfg.get("enabled", True):
        await _reply_admin(ctx, "⚠️ 频道管理命令未启用（channel.admin.enabled=false）")
        return False

    # 非频道场景：从首参提取 guild_id，并移位剩余参数给命令体使用
    if ctx.scene != "channel":
        if not ctx.args or not _is_guild_id(ctx.args[0]):
            await _reply_admin(
                ctx,
                "⚠️ 私信/群触发需先指定频道 ID（放在命令最前面）：\n"
                "/命令 频道ID [其余参数]\n"
                "例：/角色列表 89035961637891081",
            )
            return False
        ctx.guild_id = ctx.args[0].strip()
        ctx.args = ctx.args[1:]

    if not ctx.guild_id:
        await _reply_admin(ctx, "⚠️ 该命令仅能在频道内使用")
        return False
    if not await _check_channel_admin(ctx):
        await _reply_admin(
            ctx,
            "⚠️ 无权限：仅频道管理员或白名单用户可执行此操作\n"
            "（将你的 openid 填入 config 的 channel.admin.allowed_user_ids 即可）",
        )
        return False
    return True
async def _community_reply(ctx, result, keyboard=None):
    """统一回复：text 走 markdown + 可选 keyboard"""
    from src.handlers.message_handler import _reply_markdown_keyboard, _reply
    text = result.get("text", "")
    if not text:
        return
    # 结果内联键盘优先（如 高德查看），否则用参数传入的
    kb = result.get("keyboard") or keyboard
    if kb:
        await _reply_markdown_keyboard(ctx, {"content": text}, kb)
    else:
        await _reply(ctx, text)
async def _dispatch_sub_menu_async_wrapper(ctx, name: str) -> bool:
    from src.handlers.message_handler import _reply_markdown_keyboard
    if name == "群管理":
        await _reply_markdown_keyboard(ctx, {"content": "🛡️ **群管理**\n\n管理员工具：群发、群列表等"}, build_group_mgmt_keyboard())
        return True
    if name in ("管理员命令", "设置"):
        await _reply_markdown_keyboard(ctx, {"content": "⚙️ **管理员命令**\n\n系统级与管理功能"}, build_admin_keyboard())
        return True
    sub = get_sub_keyboard_for(name)
    if sub:
        kbd, md = sub
        await _reply_markdown_keyboard(ctx, {"content": md}, kbd)
        return True
    return False
def _forum_err_hint(err) -> str:
    """论坛 API 常见权限错误的友好提示"""
    if str(err) in ("11253", "40012010", "40012009"):
        return "（需在 QQ 开放平台为机器人开通「论坛管理」权限）"
    return ""
def _forum_chan_args(ctx: CommandContext):
    """提取论坛子频道 ID 与剩余参数（新 API v2 论坛为 channel 维度）。

    优先用当前频道 ctx.channel_id；若命令首参为纯数字 ID 则视为子频道 ID。
    返回 (channel_id, 剩余 args 列表)。
    """
    ch = ctx.channel_id or ""
    args = list(ctx.args)
    if not ch and args and args[0].isdigit():
        ch = args[0]
        args = args[1:]
    return ch, args
def _guild_and_rest(ctx: CommandContext):
    """从命令上下文提取 guild_id 与剩余参数。

    频道内：直接用 ctx.guild_id，剩余参数为 ctx.args；
    私信/群：首参为频道 ID，剩余参数后移。
    """
    if ctx.scene == "channel" and ctx.guild_id:
        return ctx.guild_id, list(ctx.args)
    if ctx.args and _is_guild_id(ctx.args[0]):
        return ctx.args[0], list(ctx.args[1:])
    return None, list(ctx.args)
def _fmt_res(res: dict) -> str:
    """把 API 返回安全地摘要成可读文本（结构不确定时也能跑）"""
    if not isinstance(res, dict):
        return str(res)[:500]
    if _errcode(res):
        return f"（err={_errcode(res)}）{_forum_err_hint(_errcode(res))}"
    # 尝试取列表类结果的数量
    for key in ("threads", "feeds", "items", "list", "guilds", "data"):
        v = res.get(key)
        if isinstance(v, list):
            return f"✅ 成功，共 {len(v)} 条"
    if "task_id" in res or "id" in res:
        return f"✅ 成功（id={res.get('id') or res.get('task_id')}）"
    return "✅ 操作成功"
def _member_mgmt_args(ctx):
    """从 ctx.args 取 guild_id、user_id、rest。
    频道场景：优先 ctx.guild_id；user_id 取首参；rest 为剩余参数。
    群聊场景：必须首参为 guild_id，第二参为 user_id。
    """
    if ctx.scene == "channel":
        guild_id = ctx.guild_id
        if len(ctx.args) < 1:
            return None, None, []
        user_id = _resolve_target_id(ctx.args[0]) or ctx.args[0]
        return guild_id, user_id, ctx.args[1:]
    # 群聊 / 私聊：从首参取 guild_id
    if len(ctx.args) < 2:
        return None, None, []
    guild_id = ctx.args[0]
    user_id = _resolve_target_id(ctx.args[1]) or ctx.args[1]
    return guild_id, user_id, ctx.args[2:]
def _duration_to_seconds(s: str) -> int:
    """把人类可读时长转秒：30 / 30s / 5m / 1h / 1d / 0（解除）"""
    s = (s or "0").strip().lower()
    if s in ("0", "off", "no", "解", "解除"):
        return 0
    import re
    m = re.match(r"^(\d+)\s*([smhd]?)$", s)
    if not m:
        try:
            return int(s)
        except Exception:
            return 0
    n = int(m.group(1))
    unit = m.group(2)
    mul = {"s": 1, "m": 60, "h": 3600, "d": 86400}.get(unit, 1)
    return n * mul
def _fmt_seconds(sec: int) -> str:
    if sec <= 0:
        return "解除禁言"
    if sec < 60:
        return f"{sec}秒"
    if sec < 3600:
        return f"{sec // 60}分钟"
    if sec < 86400:
        return f"{sec // 3600}小时"
    return f"{sec // 86400}天"
_DEFAULT_MENU_ITEMS = [
    {"type": "send_message", "name": "🏠同城助手", "send_message": "/同城助手"},
    {"type": "send_message", "name": "🌿我的花园", "send_message": "/我的花园"},
    {"type": "send_message", "name": "🌻花园游戏", "send_message": "/花园游戏"},
    {
        "type": "menu", "name": "📋更多",
        "sub_menu_items": [
            {"type": "send_message", "name": "⏰我的签到", "send_message": "/签到"},
            {"type": "send_message", "name": "🆔我的ID", "send_message": "/我的id"},
            {"type": "send_message", "name": "📍定位系统", "send_message": "/定位系统"},
            {"type": "send_message", "name": "🌸花卉分类", "send_message": "/花卉分类"},
            {"type": "send_message", "name": "🎯趣味测试", "send_message": "/人格"},
        ],
    },
]
_DEFAULT_PANEL_ITEMS = [
    {"type": "command", "name": "同城助手", "desc": "本地生活与同城服务"},
    {"type": "command", "name": "我的花园", "desc": "查看我的花园"},
    {"type": "command", "name": "花园游戏", "desc": "进入花园小游戏"},
    {"type": "command", "name": "签到", "desc": "每日签到领水滴"},
    {"type": "command", "name": "我的id", "desc": "查看我的帐号ID"},
    {"type": "command", "name": "定位系统", "desc": "定位与附近服务"},
    {"type": "command", "name": "花卉分类", "desc": "浏览花卉分类"},
    {"type": "command", "name": "人格", "desc": "趣味人格测试"},
]
def _fmt_menu_items(items: list) -> str:
    """把自定义菜单 items 渲染成可读文本"""
    if not items:
        return "（空菜单）"
    lines = []
    for i, it in enumerate(items, 1):
        t = it.get("type", "?")
        name = it.get("name", "")
        if t == "send_message":
            lines.append(f"  {i}. [{t}] {name} → {it.get('send_message', '')}")
        elif t == "link":
            lines.append(f"  {i}. [{t}] {name} → {it.get('link', '')}")
        elif t == "switch":
            sw = it.get("switch", {})
            lines.append(f"  {i}. [{t}] {name} (id={sw.get('switch_id', '')} "
                         f"默认={'开' if sw.get('default') else '关'})")
        elif t == "menu":
            subs = it.get("sub_menu_items", [])
            sub_txt = "、".join(
                f"{s.get('name', '')}→{s.get('send_message') or s.get('link')}"
                for s in subs
            )
            lines.append(f"  {i}. [折叠] {name} ▸ {sub_txt}")
        else:
            lines.append(f"  {i}. [{t}] {name}")
    return "\n".join(lines)
def _parse_menu_json(text: str):
    """解析菜单 items JSON；失败返回 (None, 错误提示)"""
    import json
    try:
        obj = json.loads(text)
    except Exception as e:
        return None, f"⚠️ JSON 解析失败：{sanitize_error(e)}"
    if isinstance(obj, dict) and isinstance(obj.get("items"), list):
        obj = obj["items"]
    if not isinstance(obj, list):
        return None, "⚠️ JSON 应为 items 数组（或含 items 字段的对象）"
    if not obj or len(obj) > 10:
        return None, "⚠️ 菜单项数量须为 1~10 个"
    return obj, ""

__all__ = [
    "CommandContext",
    "PLANT_CATEGORIES",
    "_DEFAULT_MENU_ITEMS",
    "_DEFAULT_PANEL_ITEMS",
    "_GEN_URL_ERR",
    "_PENDING_TIMEOUT",
    "_admin_guard",
    "_bot",
    "_check_channel_admin",
    "_community_reply",
    "_default_mute_minutes",
    "_dispatch_sub_menu_async_wrapper",
    "_do_exchange_gold",
    "_do_exchange_points",
    "_duration_to_seconds",
    "_ensure_bound",
    "_errcode",
    "_fmt_menu_items",
    "_fmt_res",
    "_fmt_seconds",
    "_forum_chan_args",
    "_forum_err_hint",
    "_get_land_num",
    "_get_role_id",
    "_guild_and_rest",
    "_handle_plant_menu",
    "_is_guild_id",
    "_is_send_success",
    "_member_mgmt_args",
    "_parse_menu_json",
    "_parse_minutes",
    "_pending_inputs",
    "_reply",
    "_reply_admin",
    "_reply_image_bytes",
    "_resolve_target_id",
    "_send_ark",
    "_send_menu",
    "_time",
    "asyncio",
    "build_admin_keyboard",
    "build_community_main_keyboard",
    "build_community_main_markdown",
    "build_flower_qa_keyboard",
    "build_group_mgmt_keyboard",
    "clear_pending_input",
    "cmd_announce_list",
    "cmd_announce_publish",
    "cmd_bind",
    "cmd_checkin",
    "cmd_clear_location",
    "cmd_companion_list",
    "cmd_companion_publish",
    "cmd_distance",
    "cmd_express",
    "cmd_express_h5",
    "cmd_express_history",
    "cmd_food",
    "cmd_help_list",
    "cmd_help_publish",
    "cmd_help_respond",
    "cmd_location",
    "cmd_market_publish",
    "cmd_market_search",
    "cmd_my_id",
    "cmd_my_list_groups",
    "cmd_my_location",
    "cmd_my_points",
    "cmd_navigate",
    "cmd_points_leaderboard",
    "cmd_remind",
    "cmd_reminder_create",
    "cmd_reminder_delete",
    "cmd_reminder_list",
    "cmd_review",
    "cmd_service",
    "cmd_service_list",
    "cmd_set_admin",
    "cmd_set_group_broadcast",
    "cmd_weather",
    "config",
    "data_dir",
    "diagnose_plant",
    "do_identify",
    "fetch_today_in_history",
    "fetch_weather",
    "get_community_status",
    "get_daily_lucky_flower",
    "get_flower_knowledge",
    "get_flower_language",
    "get_fortune",
    "get_pending_action",
    "get_personality",
    "get_seasonal_care",
    "get_seasonal_care_weather_enhanced",
    "get_sub_keyboard_for",
    "get_weather_alert",
    "handle_pending_flower_qa",
    "is_community_admin",
    "logger",
    "news_fetcher",
    "record_broadcast_group",
    "router",
    "sanitize_error",
    "send_local_image",
    "send_multiple_images",
    "send_url_image",
    "set_pending_input",
    "truncate_id",
    "upload_and_send_image",
]
