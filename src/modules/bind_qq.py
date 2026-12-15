"""
QQ绑定模块
处理QQ号与微信小程序的绑定
"""

import re
from typing import Optional, Tuple
from src.modules.miniprogram_api import get_api
from src.modules.menu_manager import build_bind_success_keyboard, build_bound_status_keyboard
from src.utils.logger import logger

# 绑定状态存储（生产环境应使用数据库）
# 格式: {qq_id: {openid, code, created_at}}
_pending_binds: dict = {}


def parse_bind_command(args: str) -> Tuple[str, Optional[str]]:
    """
    解析绑定命令参数

    Args:
        args: 命令参数

    Returns:
        (子命令, 值)
    """
    args = args.strip() if args else ""

    if not args:
        return ("status", None)

    parts = args.split(maxsplit=1)
    subcmd = parts[0].lower()

    if subcmd in ["status", "状态", "info"]:
        return ("status", None)

    if subcmd in ["unbind", "解绑", "取消绑定"]:
        return ("unbind", None)

    if subcmd in ["update", "更新昵称", "昵称"]:
        parts = args.split(maxsplit=1)
        nickname = parts[1].strip() if len(parts) > 1 else None
        return ("update_nickname", nickname)

    # 如果参数看起来像 openid（以 o 开头且较长），直接绑定
    if args.startswith("o") and len(args) > 20:
        return ("direct_bind", args)

    # openid 子命令
    if subcmd in ["openid", "open_id", "oid"]:
        openid = parts[1].strip() if len(parts) > 1 else None
        return ("direct_bind", openid)

    if subcmd in ["generate", "gen", "生成", "create"]:
        openid = parts[1].strip() if len(parts) > 1 else None
        return ("generate", openid)

    # 6位数字 - 直接绑定（简化流程）
    if re.match(r"^\d{6}$", subcmd):
        return ("direct_bind_by_code", subcmd)

    # 其他当作 openid 或绑定码
    return ("direct_bind", args)


async def cmd_bind(qq_id: str, args: str) -> Tuple[str, dict | None]:
    """
    处理绑定命令（异步版本）

    Args:
        qq_id: 用户QQ号
        args: 命令参数

    Returns:
        (回复消息, keyboard字典或None)
    """
    api = get_api()
    subcmd, value = parse_bind_command(args)

    BIND_OK_PREFIX = "🎉 **绑定成功！**"

    try:
        if subcmd == "status":
            result = await _handle_bind_status(qq_id, api)
            # 未绑定返回 (text, keyboard)，已绑定返回纯文本
            if isinstance(result, tuple):
                return result
            return (result, None)

        elif subcmd == "unbind":
            return (await _handle_unbind(qq_id), None)

        elif subcmd == "update_nickname":
            return (await _handle_update_nickname(qq_id, api, value), None)

        elif subcmd == "generate":
            return (await _handle_generate_bind(qq_id, api, value), None)

        elif subcmd == "verify":
            text = await _handle_verify_bind(qq_id, api, value)
            kb = build_bind_success_keyboard() if text.startswith(BIND_OK_PREFIX) else None
            return (text, kb)

        elif subcmd == "direct_bind":
            text = await _handle_direct_bind(qq_id, api, value)
            kb = build_bind_success_keyboard() if text.startswith(BIND_OK_PREFIX) else None
            return (text, kb)

        elif subcmd == "direct_bind_by_code":
            text = await _handle_direct_bind_by_code(qq_id, api, value)
            kb = build_bind_success_keyboard() if text.startswith(BIND_OK_PREFIX) else None
            return (text, kb)

        else:
            return (_usage_bind(), None)

    except Exception as e:
        logger.error(f"绑定命令异常: {e}")
        return (f"⚠️ 操作失败：{str(e)}", None)


async def _handle_bind_status(qq_id: str, api) -> str:
    """处理查询绑定状态"""
    try:
        result = await api.check_bind_status(qq_id)

        if result.get("bound"):
            user = result["user"]
            # 兼容昵称字段大小写
            nickname = user.get('nickName') or user.get('nickname') or '未知'
            text = f"""🔗 **绑定状态：已绑定**

✅ 你的QQ已绑定到小程序账号

**用户信息：**
• 昵称：{nickname}
• 绑定时间：{_format_time(user.get('bound_at'))}

**请点击下方按钮选择功能：**

🌱 **我的花园** — 同步小程序花园植物
🎮 **花园游戏** — 种花浇水收获，开心农场"""
            return (text, build_bound_status_keyboard())

        else:
            return (unbound_text(), build_unbind_keyboard())

    except Exception as e:
        return f"""🔗 **绑定状态查询失败**

⚠️ {str(e)}

请确保云函数已部署并启用HTTP访问。"""


def unbound_text(openid: str = None) -> str:
    """构建未绑定状态的提示文本（与 /bind status 共用）

    :param openid: C2C 场景下能直接拿到用户 openid，可自动填入模板；
                   传 None 则显示 <你的openid> 占位符。
    """
    openid_hint = openid if openid else "<你的openid>"
    return f"""🔗 **绑定状态：未绑定**

❌ 你的QQ还未绑定到小程序

**绑定步骤：**
1. 打开「BOTbuddy」小程序
2. 进入「我的」→「绑定QQ」
3. 小程序会生成一个绑定码
4. 回到QQ发送：/bind <绑定码>

**或直接发送：**
/bind generate {openid_hint}
（小程序「我的」→「复制OpenID」）"""


def build_unbind_keyboard() -> dict:
    """构建未绑定状态的按钮键盘：帐号绑定 + 小程序入口"""
    from src.modules.menu_manager import MINI_PROGRAM_LINK
    return {
        "content": {
            "rows": [
                {
                    "buttons": [
                        {
                            "id": "goto_bind",
                            "render_data": {"label": "🔗 帐号绑定", "visited_label": "🔗 帐号绑定", "style": 1},
                            "action": {
                                "type": 2,
                                "permission": {"type": 2},
                                "data": "菜单 绑定",
                                "enter": True,
                                "unsupport_tips": "请更新QQ版本"
                            }
                        },
                        {
                            "id": "open_miniprogram",
                            "render_data": {"label": "📱 小程序入口", "visited_label": "📱 小程序入口", "style": 1},
                            "action": {
                                "type": 2,
                                "permission": {"type": 2},
                                "data": MINI_PROGRAM_LINK,
                                "enter": True,
                                "unsupport_tips": "请更新QQ版本"
                            }
                        },
                    ]
                }
            ]
        }
    }


async def reply_unbound(ctx, openid: str = None) -> None:
    """统一的「未绑定」回复：发送 Markdown + 双按钮。

    适用场景：
    - 命令主动调用 _ensure_bound 检测到未绑定（_ensure_bound 内部已用）
    - 命令调 API 后，API 返回的 msg 包含「绑定」「未绑定」等关键字
    - 任何 C2C 场景下需要引导用户绑定的位置

    :param ctx: CommandContext
    :param openid: C2C 场景下能直接拿到用户 openid，可自动填入 /bind generate 模板
    """
    from src.handlers.message_handler import _reply_markdown_keyboard
    text = unbound_text(openid)
    keyboard = build_unbind_keyboard()
    await _reply_markdown_keyboard(
        ctx,
        markdown={"content": text},
        keyboard=keyboard,
    )


async def _handle_unbind(qq_id: str) -> str:
    """处理解绑（暂不支持自动解绑）"""
    return """⚠️ **解绑功能**

自动解绑暂不支持。

如需解绑，请：
1. 进入「BOTbuddy」小程序
2. 进入「我的」→「设置」
3. 点击「解除QQ绑定」"""


async def _handle_update_nickname(qq_id: str, api, nickname: str = None) -> str:
    """处理更新昵称"""
    if not nickname:
        return """⚠️ **更新昵称**

请提供昵称：
/bind update <你的昵称>

示例：/bind update 我的花园"""
    if len(nickname) > 20:
        return "⚠️ 昵称不能超过20个字符"

    try:
        result = await api.update_nickname(qq_id, nickname)
        if result.get("success"):
            # 同时更新本地显示
            return f"""✅ **昵称更新成功！**

你的昵称已设置为：**{nickname}**

现在发送 /bind status 确认显示效果。"""
        else:
            return f"⚠️ 更新失败：{result.get('message', '未知错误')}"
    except Exception as e:
        logger.error(f"更新昵称失败: {e}")
        return f"⚠️ 更新失败：{str(e)}"


async def _handle_generate_bind(qq_id: str, api, openid: str = None) -> str:
    """处理生成绑定码"""
    if not openid:
        return """⚠️ **生成绑定码**

请提供你的微信OpenID：
/bind generate <你的openid>

获取OpenID方法：
1. 打开「BOTbuddy」小程序
2. 进入「我的」页面
3. 点击头像下方的ID区域
4. 点击复制OpenID"""

    try:
        result = await api.generate_bind_code(openid)

        # 如果已经绑定
        if result.get("bound"):
            return f"""⚠️ **该账号已绑定**

OpenID: {openid[:10]}...
QQ: {result.get('qq_id', '未知')}

如需重新绑定，请先解绑。"""

        code = result.get("code")
        expires = result.get("expires_in", 300)

        # 临时存储（生产环境应存数据库）
        _pending_binds[qq_id] = {
            "code": code,
            "openid": openid,
            "created_at": result.get("timestamp")
        }

        return f"""🎫 **绑定码生成成功**

**绑定码：** `{code}`

⏰ 有效期：{expires // 60}分钟

**下一步：**
在QQ发送：/bind {code}

或发送：/bind verify {code}"""

    except Exception as e:
        return f"""⚠️ **生成绑定码失败**

{str(e)}

请检查OpenID是否正确，或稍后重试。"""


async def _handle_verify_bind(qq_id: str, api, code: str = None) -> str:
    """处理验证绑定码"""
    if not code:
        return """⚠️ **验证绑定码**

请提供绑定码：
/bind verify <6位数字>

或直接发送：
/bind <6位数字>

绑定码有效期5分钟，过期需重新生成。"""

    if not re.match(r"^\d{6}$", code):
        return f"""⚠️ **无效的绑定码**

绑定码必须是6位数字，当前：`{code}`

请检查后重新输入。"""

    try:
        result = await api.verify_bind_code(code, qq_id)

        # 清理临时存储
        _pending_binds.pop(qq_id, None)

        user = result.get("user", {})
        nickname = user.get('nickName') or user.get('nickname') or '未知'
        return f"""🎉 **绑定成功！**

✅ 你的QQ已成功绑定到小程序

**账号信息：**
• 昵称：{nickname}
• 绑定时间：{_format_time(user.get('bound_at'))}

**现在你可以使用花园游戏：**
🌿 /花园游戏 - 查看花园状态
🌿 /种 <种子> - 播种
🌿 /签到 - 每日签到得水滴"""

    except Exception as e:
        error_msg = str(e)
        if "Invalid or expired" in error_msg:
            return f"""⚠️ **绑定码无效或已过期**

当前码：`{code}`

请重新生成绑定码：
1. 打开小程序「BOTbuddy」
2. 进入「我的」→「绑定QQ」
3. 获取新的绑定码
4. 再次发送 /bind <新码>"""
        else:
            return f"""⚠️ **绑定失败**

{error_msg}

请稍后重试。"""


async def _handle_direct_bind(qq_id: str, api, openid: str = None) -> str:
    """一步完成绑定（简化流程）"""
    if not openid:
        return """⚠️ **绑定QQ**

请提供小程序的 OpenID：

/bind <你的openid>

**获取 OpenID 方法：**
1. 打开「BOTbuddy」小程序
2. 进入「我的」→「绑定QQ」
3. 复制 OpenID"""

    # 验证 openid 格式
    if not openid.startswith("o") or len(openid) < 20:
        return f"""⚠️ **OpenID 格式不正确**

你输入的：`{openid[:20]}...`

OpenID 通常以 "o" 开头，长度约 32 位。

请检查后重新输入。"""

    try:
        result = await api.direct_bind(qq_id, openid)

        if result.get("success"):
            return f"""🎉 **绑定成功！**

✅ 你的QQ已成功绑定到小程序

**绑定信息：**
• QQ号：{qq_id}
• OpenID：{openid[:15]}...

**现在你可以使用花园游戏：**
🌿 /花园游戏 - 查看花园状态
🌿 /种 <种子> - 播种
🌿 /签到 - 每日签到得水滴"""

        else:
            return f"""⚠️ **绑定失败**

{result.get('message', '未知错误')}"""

    except Exception as e:
        logger.error(f"直接绑定失败: {e}")
        return f"""⚠️ **绑定失败**

{str(e)}

请稍后重试。"""


async def _handle_direct_bind_by_code(qq_id: str, api, code: str = None) -> str:
    """通过绑定码完成绑定（简化流程）
    
    qq_id 在这里是 QQ OpenID（加密的），用于关联绑定关系
    """
    try:
        # qq_id 实际上就是 QQ OpenID（sender_id 在 C2C 场景下就是 user_openid）
        # 但 check_bind_by_code 需要的是 qq_openid 参数
        result = await api.check_bind_by_code(code, qq_id)

        if result.get("success") and result.get("bound"):
            return f"""🎉 **绑定成功！**

✅ 你的QQ已成功绑定到小程序

**现在你可以使用花园游戏：**
🌿 /花园游戏 - 查看花园状态
🌿 /种 <种子> - 播种
🌿 /签到 - 每日签到得水滴"""

        elif result.get("success") and not result.get("bound"):
            return f"""⚠️ **绑定失败**

{result.get('message', '未知错误')}

请重新生成绑定码：
1. 打开小程序「BOTbuddy」
2. 进入「我的」→「绑定QQ」
3. 获取新的绑定码
4. 再次发送 /bind <新码>"""

        else:
            return f"""⚠️ **绑定失败**

{result.get('message', '未知错误')}"""

    except Exception as e:
        logger.error(f"绑定码验证失败: {e}")
        return f"""⚠️ **绑定失败**

{str(e)}

绑定码有效期10分钟，过期请重新生成。"""


def _usage_bind() -> str:
    """显示绑定命令使用说明"""
    return """📖 **QQ绑定命令**

将你的QQ与小程序账号绑定，享受完整功能。

**命令格式：**
```
/bind                  - 查看绑定状态
/bind status           - 查看绑定状态
/bind openid <OpenID>  - 通过OpenID绑定（推荐）
/bind <6位数字>        - 通过绑定码绑定
/bind unbind           - 解除绑定
```

**绑定步骤（推荐方式）：**
1. 打开「BOTbuddy」小程序
2. 进入「我的」→「绑定QQ」
3. 复制你的 OpenID
4. 发送：/bind openid 粘贴你的OpenID

**示例：**
```
/bind openid oWx1234567890abcdef
```

**绑定后可用功能：**
🌿 浇水助手 - /water
🏠 我的花园 - /garden"""


def _format_time(time_str: str) -> str:
    """格式化时间"""
    if not time_str:
        return "未知"
    try:
        from datetime import datetime
        dt = datetime.fromisoformat(time_str.replace("Z", "+00:00"))
        return dt.strftime("%Y-%m-%d %H:%M")
    except:
        return time_str[:16] if time_str else "未知"
