# -*- coding: utf-8 -*-
"""插件包 core：命令自注册层（由 command_handlers.py 迁移，勿手改归属）。"""
from src.handlers.common import *  # noqa: F401,F403
from src.modules.plugin_api import command  # 入口自注册装饰器

@command("在线", aliases=["ping", "status"])
async def cmd_ping(ctx: CommandContext):
    await _reply(ctx, "🟢 我在！机器人运行正常～")

@command("验证码", aliases=["verifycode", "登录码", "login"])
async def cmd_verify_code(ctx: CommandContext):
    """生成 6 位随机码（5 分钟 TTL），写入 data/qq_verify_codes.json。
    用户在 GUI 登录弹窗的「QQ 一键登录」tab 输入码完成绑定。
    """
    import _auth  # noqa: lazy import
    openid = (getattr(ctx, "sender_id", "") or "").strip()
    nickname = (getattr(ctx, "sender_name", "") or "").strip()
    if not openid:
        await _reply(ctx, "❌ 无法获取您的 QQ 身份，请稍后再试")
        return
    code = _auth.generate_qq_code(openid, nickname)
    await _reply(
        ctx,
        f"🔐 **您的 BOTbuddy 登录验证码**\n\n"
        f"  验证码：`{code}`\n\n"
        f"⏱ 有效期 5 分钟，过期请重新获取\n"
        f"📱 在 BOTbuddy 控制面板的「QQ 一键登录」输入此码完成绑定",
    )

@command("菜单", aliases=["menu", "功能", "功能菜单"])
async def cmd_menu(ctx: CommandContext):
    """发送一级菜单（Markdown消息 + 消息按钮）— 支持多级导航

    若控制面板「口令回复编辑器」保存了对应 slot 模板，优先使用模板覆盖默认菜单。
    """
    from src.modules.menu_manager import (
        build_main_menu_message, SUB_MENU_COMMANDS, build_sub_menu_message,
        build_care_menu_message,
    )
    from src.modules.miniprogram_api import mp_api
    from src.modules.md_template import get_template

    # 检查是否有参数：/菜单 花园游戏 → 展示二级子菜单
    # 支持多种参数格式：["花园游戏"] 或 ["菜单", "花园游戏"]
    slot = "菜单"
    sub_cmd = ""
    if ctx.args:
        full_args = " ".join(ctx.args)
        if full_args.startswith("菜单 "):
            full_args = full_args[3:].strip()

        # ── 特殊：三级/四级菜单导航 ──
        if full_args == "种植":
            tpl = get_template("菜单 种植")
            if tpl:
                await _send_menu(ctx, {"content": tpl.get("content", "")}, tpl.get("keyboard"))
            else:
                await _handle_plant_menu(ctx, mp_api)
            return
        elif full_args == "养护":
            tpl = get_template("菜单 养护")
            if tpl:
                await _send_menu(ctx, {"content": tpl.get("content", "")}, tpl.get("keyboard"))
            else:
                msg = build_care_menu_message()
                await _send_menu(ctx, msg["markdown"], msg["keyboard"])
            return

        # 尝试直接匹配二级分类
        cat_idx = SUB_MENU_COMMANDS.get(full_args, -1)
        if cat_idx < 0:
            first_word = ctx.args[0]
            cat_idx = SUB_MENU_COMMANDS.get(first_word, -1)

        if cat_idx >= 0:
            sub_cmd = full_args if cat_idx >= 0 else first_word
            slot = f"菜单 {sub_cmd}"
            tpl = get_template(slot)
            if tpl:
                await _send_menu(ctx, {"content": tpl.get("content", "")}, tpl.get("keyboard"))
                return
            msg = build_sub_menu_message(cat_idx)
            await _send_menu(ctx, msg["markdown"], msg["keyboard"])
            return

    # 无参数：展示一级菜单（带头图）
    tpl = get_template(slot)
    if tpl:
        await _send_menu(ctx, {"content": tpl.get("content", "")}, tpl.get("keyboard"))
        return
    user_name = ctx.sender_name or ""
    garden_summary = ""
    msg = build_main_menu_message(user_name=user_name, garden_summary=garden_summary)
    import os
    _menu_image_path = os.path.join(str(data_dir()), "menu_header.png")
    await _send_menu(ctx, msg["markdown"], msg["keyboard"], image_path=_menu_image_path)

@command("帮助", aliases=["help", "h"])
async def cmd_help(ctx: CommandContext):
    """帮助菜单 — 发送 Markdown + 按钮菜单

    若「口令回复编辑器」保存了 "帮助" 模板，优先使用模板。
    """
    from src.modules.menu_manager import build_main_menu_markdown, build_main_menu_keyboard
    from src.modules.md_template import get_template

    tpl = get_template("帮助")
    if tpl:
        await _send_menu(ctx, {"content": tpl.get("content", "")}, tpl.get("keyboard"))
        return

    user_name = ctx.sender_name or ""
    md_content = build_main_menu_markdown(user_name=user_name)

    markdown = {"content": md_content}
    keyboard = build_main_menu_keyboard()
    import os
    _menu_image_path = os.path.join(str(data_dir()), "menu_header.png")
    await _send_menu(ctx, markdown, keyboard, image_path=_menu_image_path)

@command("小程序", aliases=["miniapp", "花园小程序", "打开小程序"])
async def cmd_miniprogram(ctx: CommandContext):
    """返回小程序入口指引（花园已并入 BOTbuddy，不再有外部小程序跳转链接）"""
    from src.modules.menu_manager import MINI_PROGRAM_TIP
    lines = [
        "📱 **BOTbuddy 小程序入口**",
        "",
        f"{MINI_PROGRAM_TIP}",
        "",
        "🌸 花园游戏 → 花园 →「花园游戏」",
        "🌿 我的花园 → 花园 →「我的花园」",
        "🔐 账号绑定 → 花园 →「绑定 QQ」",
        "",
        "💡 首次使用请在小程序中完成QQ绑定，",
        "   绑定后花园数据将与QQ机器人同步。",
    ]
    await _reply(ctx, "\n".join(lines))

@command("绑定", aliases=["bind", "bindqq", "bind_qq"])
async def cmd_bind_h(ctx: CommandContext):
    """绑定QQ与小程序账号"""
    user_id = ctx.sender_id
    args = (ctx.args or "").strip() if isinstance(ctx.args, str) else " ".join(ctx.args).strip()

    try:
        text, keyboard = await cmd_bind(user_id, args)
        if keyboard:
            from src.handlers.message_handler import _reply_markdown_keyboard
            await _reply_markdown_keyboard(ctx, {"content": text}, keyboard)
        else:
            await _reply(ctx, text)
    except Exception as e:
        logger.error(f"绑定失败: {e}")
        await _reply(ctx, "⚠️ 绑定失败，请稍后再试。")

@command("提醒", aliases=["remind", "定时", "日程"])
async def cmd_remind_h(ctx: CommandContext):
    user_id = ctx.sender_id
    try:
        result = cmd_remind(ctx.args, user_id)
        await _reply(ctx, result)
    except Exception as e:
        logger.error(f"提醒设置失败: {e}")
        await _reply(ctx, "⚠️ 设置失败，请稍后再试。")

@command("我的ID", aliases=["myid", "查看ID"])
async def cmd_my_id_router(ctx: CommandContext):
    result = await cmd_my_id(ctx.sender_id, ctx.sender_name or "")
    await _community_reply(ctx, result)

@command("设置管理员")
async def cmd_set_admin_router(ctx: CommandContext):
    args = ctx.args.strip() if isinstance(ctx.args, str) else " ".join(ctx.args).strip()
    result = await cmd_set_admin(ctx.sender_id, args)
    await _community_reply(ctx, result)

@command("群列表", aliases=["群组", "查看群"])
async def cmd_list_groups_router(ctx: CommandContext):
    result = await cmd_my_list_groups(ctx.sender_id)
    await _community_reply(ctx, result)

@command("开启群发")
async def cmd_enable_broadcast_router(ctx: CommandContext):
    args = ctx.args.strip() if isinstance(ctx.args, str) else " ".join(ctx.args).strip()
    result = await cmd_set_group_broadcast(ctx.sender_id, args, enable=True)
    await _community_reply(ctx, result)

@command("关闭群发")
async def cmd_disable_broadcast_router(ctx: CommandContext):
    args = ctx.args.strip() if isinstance(ctx.args, str) else " ".join(ctx.args).strip()
    result = await cmd_set_group_broadcast(ctx.sender_id, args, enable=False)
    await _community_reply(ctx, result)

@command("清除定位")
async def cmd_clear_location_router(ctx: CommandContext):
    args = ctx.args.strip() if isinstance(ctx.args, str) else " ".join(ctx.args).strip()
    result = await cmd_clear_location(ctx.sender_id, args)
    await _community_reply(ctx, result)

@command("我的位置", aliases=["我在哪", "我的定位"])
async def cmd_my_location_router(ctx: CommandContext):
    result = await cmd_my_location(ctx.sender_id)
    await _community_reply(ctx, result)

@command("reload", aliases=["重载", "重载配置", "模块", "modules"])
async def cmd_reload_config(ctx: CommandContext):
    """热重载配置：重新读取 config（含 modules 开关）→ 按模块门禁重建命令表
    → 重载 community key / 关键词规则 / 统计模块，无需重启进程。"""
    from src.modules.community_features import reload_keys, is_community_admin
    from src.modules.keyword_matcher import keyword_matcher
    from src.modules.bot_health import health, reload_trackers
    from src.utils.config import config

    if not await is_community_admin(ctx.sender_id):
        await _reply(ctx, "❌ 权限不足，仅管理员可重载配置")
        return

    items = []
    # 1) 重新读取配置文件（含 modules 段）
    try:
        config.load()
        items.append(("✅ 配置文件", "已重新读取"))
    except Exception as e:
        items.append(("❌ 配置文件", repr(e)))

    # 2) 按 modules 开关重建命令分发表（模块热重载 / 注册期剔除生效）
    try:
        router.apply_module_gates()
        items.append(("✅ 模块门禁", "命令表已重建"))
    except Exception as e:
        items.append(("❌ 模块门禁", repr(e)))

    # 3) 原有重载逻辑
    try:
        reload_keys()
        items.append(("✅ community keys", "已重载"))
    except Exception as e:
        items.append(("❌ community keys", repr(e)))
    try:
        keyword_matcher.reload()
        items.append(("✅ 关键词规则", "已重载"))
    except Exception as e:
        items.append(("❌ 关键词规则", repr(e)))
    try:
        reload_trackers()
        items.append(("✅ 健康/统计", "已重置"))
    except Exception as e:
        items.append(("❌ 健康/统计", repr(e)))

    health.record_alert("info", f"配置热重载 by {ctx.sender_id}")
    logger.info(f"[reload] 配置热重载 by {truncate_id(ctx.sender_id)}")

    text = "🔄 **配置热重载完成**\n\n"
    for label, detail in items:
        text += f"{label} {detail}\n"

    # 模块开关状态一览
    text += "\n📦 **功能模块状态**\n"
    status = config.modules_status()
    for mod, info in status.items():
        flag = "🟢" if info["enabled"] else "🔴"
        text += f"{flag} {info['name']}（`{mod}`）\n"

    text += (
        f"\n💡 已生效：配置文件全部改动、模块开关（关闭的模块命令已被剔除）、"
        f"community 模块 API key、关键词规则、统计模块\n"
        f"⚠️ 未生效：bot.app_id / bot.token / intents — 需重启"
    )
    await _reply(ctx, text)

@command("撤回", aliases=["recall", "撤回消息"])
async def cmd_recall_group(ctx: CommandContext):
    """撤回机器人自己在群内发送的消息。用法：/撤回 [消息ID]
    ⚠️ 仅能撤回机器人自己发的消息，且发送超过 2 分钟不可撤回
       （errcode 40064004）。消息ID 取机器人发送消息回带 / 事件日志。
    """
    if not ctx.group_openid:
        await _reply(ctx, "⚠️ 该命令仅能在群聊中使用")
        return
    if not ctx.args:
        await _reply(ctx, "⚠️ 用法：/撤回 [消息ID]")
        return
    msg_id = ctx.args[0].strip()
    await _reply(ctx, "⏳ 正在撤回消息…")
    try:
        res = await _bot.recall_group_message(ctx.group_openid, msg_id)
        err = _errcode(res)
        if err:
            hints = {
                "40064004": "（消息发送超过 2 分钟，不可撤回）",
                "40062003": "（机器人无操作权限）",
                "40061001": "（消息ID 无效，请检查）",
            }
            await _reply(ctx, f"❌ 撤回失败（err={err}）{hints.get(str(err), '')}")
            return
        await _reply(ctx, "✅ 已撤回该消息")
    except Exception as e:
        await _reply(ctx, f"❌ 撤回异常：{sanitize_error(e)}")

@command("分享链接", aliases=["生成分享链接", "share_link", "gen_url", "分享"])
async def cmd_generate_share_link(ctx: CommandContext):
    """生成机器人分享链接，邀请用户添加机器人为好友。
    用法：/分享链接 [自定义参数]       ← 自定义参数最长 32 字符，用户通过链接加机器人时回传
          /分享链接                     ← 不带参数，生成普通分享链接
    示例：/分享链接 公众号引流
    """
    arg = " ".join(ctx.args).strip()
    # 容错：用户若带了斜杠前缀（如 /分享链接 /xxx），去掉以免当成参数
    if arg.startswith("/"):
        arg = arg[1:].strip()
    # callback_data 最长 32 字符（按 UTF-8 字节计），超限提前拦截
    if len(arg.encode("utf-8")) > 32:
        await _reply_admin(ctx, "⚠️ 自定义参数过长（最长 32 字符），请精简后重试")
        return
    try:
        res = await _bot.generate_url_link(callback_data=arg)
        code = _errcode(res)
        if code:
            msg = _GEN_URL_ERR.get(str(code), f"生成失败（errcode={code}）")
            raw = res.get("errmsg") or res.get("message") or res.get("err_msg") or ""
            await _reply_admin(ctx, f"❌ {msg}" + (f"\n（{raw}）" if raw else ""))
            return
        link = (res or {}).get("url_link") or ((res or {}).get("data") or {}).get("url")
        if not link:
            await _reply_admin(ctx, f"❌ 接口未返回链接：{_fmt_res(res)}")
            return
        tip = f"自定义参数：{arg}" if arg else "普通分享链接（无自定义参数）"
        await _reply_admin(
            ctx,
            f"🔗 机器人分享链接（{tip}）：\n{link}\n\n"
            f"把链接发给好友，对方点开即可添加「BOTbuddy」为好友。"
        )
    except Exception as e:
        await _reply_admin(ctx, f"❌ 生成异常：{sanitize_error(e)}")

