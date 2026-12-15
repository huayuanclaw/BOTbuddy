# -*- coding: utf-8 -*-
"""插件包 group：命令自注册层（由 command_handlers.py 迁移，勿手改归属）。"""
from src.handlers.common import *  # noqa: F401,F403
from src.modules.plugin_api import command  # 入口自注册装饰器

@command("禁言", aliases=["mute"])
async def cmd_mute(ctx: CommandContext):
    if not await _admin_guard(ctx):
        return
    if not ctx.args:
        await _reply_admin(ctx, f"⚠️ 用法：/禁言 @用户 [分钟]，默认 {_default_mute_minutes()} 分钟")
        return
    target = _resolve_target_id(ctx.args[0])
    if not target:
        await _reply_admin(ctx, "⚠️ 未识别到目标用户，请 @ 该成员或填写用户 ID")
        return
    minutes = _parse_minutes(ctx.args[1] if len(ctx.args) > 1 else None, _default_mute_minutes())
    try:
        res = await _bot.mute_member(ctx.guild_id, target, mute_seconds=minutes * 60)
        if _errcode(res):
            await _reply_admin(ctx, f"❌ 禁言失败（err={_errcode(res)}）：机器人可能无管理员权限，或目标不可被禁言")
        else:
            await _reply_admin(ctx, f"🔇 已禁言 <@{target}> {minutes} 分钟")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 禁言异常：{sanitize_error(e)}")

@command("解禁", aliases=["unmute"])
async def cmd_unmute(ctx: CommandContext):
    if not await _admin_guard(ctx):
        return
    if not ctx.args:
        await _reply_admin(ctx, "⚠️ 用法：/解禁 @用户")
        return
    target = _resolve_target_id(ctx.args[0])
    if not target:
        await _reply_admin(ctx, "⚠️ 未识别到目标用户，请 @ 该成员或填写用户 ID")
        return
    try:
        res = await _bot.unmute_member(ctx.guild_id, target)
        if _errcode(res):
            await _reply_admin(ctx, f"❌ 解禁失败（err={_errcode(res)}）")
        else:
            await _reply_admin(ctx, f"🔊 已解除 <@{target}> 的禁言")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 解禁异常：{sanitize_error(e)}")

@command("全员禁言", aliases=["muteall"])
async def cmd_mute_all(ctx: CommandContext):
    if not await _admin_guard(ctx):
        return
    minutes = _parse_minutes(ctx.args[0] if ctx.args else None, _default_mute_minutes())
    try:
        res = await _bot.mute_all(ctx.guild_id, mute_seconds=minutes * 60)
        if _errcode(res):
            await _reply_admin(ctx, f"❌ 全员禁言失败（err={_errcode(res)}）")
        else:
            await _reply_admin(ctx, f"🔇 已开启全员禁言 {minutes} 分钟")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 全员禁言异常：{sanitize_error(e)}")

@command("全员解禁", aliases=["unmuteall"])
async def cmd_unmute_all(ctx: CommandContext):
    if not await _admin_guard(ctx):
        return
    try:
        res = await _bot.mute_all(ctx.guild_id, mute_seconds=0)
        if _errcode(res):
            await _reply_admin(ctx, f"❌ 全员解禁失败（err={_errcode(res)}）")
        else:
            await _reply_admin(ctx, "🔊 已解除全员禁言")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 全员解禁异常：{sanitize_error(e)}")

@command("踢", aliases=["kick"])
async def cmd_kick(ctx: CommandContext):
    if not await _admin_guard(ctx):
        return
    if not ctx.args:
        await _reply_admin(ctx, "⚠️ 用法：/踢 @用户")
        return
    target = _resolve_target_id(ctx.args[0])
    if not target:
        await _reply_admin(ctx, "⚠️ 未识别到目标用户，请 @ 该成员或填写用户 ID")
        return
    try:
        res = await _bot.kick_member(ctx.guild_id, target)
        if _errcode(res):
            await _reply_admin(ctx, f"❌ 踢出失败（err={_errcode(res)}）：机器人可能无权限")
        else:
            await _reply_admin(ctx, f"👢 已踢出 <@{target}>")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 踢出异常：{sanitize_error(e)}")

@command("角色列表", aliases=["roles"])
async def cmd_roles(ctx: CommandContext):
    if not await _admin_guard(ctx):
        return
    try:
        data = await _bot.get_guild_roles(ctx.guild_id)
        roles = data.get("roles", []) if isinstance(data, dict) else (data or [])
        if not roles:
            await _reply_admin(ctx, "🏷️ 该频道暂无自定义身份组")
            return
        lines = ["# 🏷️ 频道身份组", ""]
        for r in roles:
            lines.append(f"- {r.get('name')}  `ID:{r.get('id')}`")
        await _reply_admin(ctx, "\n".join(lines))
    except Exception as e:
        await _reply_admin(ctx, f"❌ 获取角色列表失败：{sanitize_error(e)}")

@command("给角色", aliases=["role", "grant"])
async def cmd_grant_role(ctx: CommandContext):
    if not await _admin_guard(ctx):
        return
    if len(ctx.args) < 2:
        await _reply_admin(ctx, "⚠️ 用法：/给角色 @用户 角色名")
        return
    target = _resolve_target_id(ctx.args[0])
    if not target:
        await _reply_admin(ctx, "⚠️ 未识别到目标用户，请 @ 该成员或填写用户 ID")
        return
    role_name = " ".join(ctx.args[1:]).strip()
    role_id = await _get_role_id(ctx.guild_id, role_name)
    if not role_id:
        await _reply_admin(ctx, f"❌ 未找到身份组「{role_name}」")
        return
    try:
        res = await _bot.grant_guild_role(ctx.guild_id, target, role_id)
        if _errcode(res):
            await _reply_admin(ctx, f"❌ 授权失败（err={_errcode(res)}）")
        else:
            await _reply_admin(ctx, f"✅ 已给 <@{target}> 授予身份组「{role_name}」")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 授权异常：{sanitize_error(e)}")

@command("建角色", aliases=["addrole", "createrole"])
async def cmd_create_role(ctx: CommandContext):
    if not await _admin_guard(ctx):
        return
    name = " ".join(ctx.args).strip()
    if not name:
        await _reply_admin(ctx, "⚠️ 用法：/建角色 角色名称")
        return
    try:
        res = await _bot.create_guild_role(ctx.guild_id, name)
        if _errcode(res):
            await _reply_admin(ctx, f"❌ 创建身份组失败（err={_errcode(res)}）")
        else:
            await _reply_admin(ctx, f"✅ 已创建身份组「{name}」")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 创建异常：{sanitize_error(e)}")

@command("删角色", aliases=["delrole", "deleterole"])
async def cmd_delete_role(ctx: CommandContext):
    if not await _admin_guard(ctx):
        return
    name_or_id = " ".join(ctx.args).strip()
    if not name_or_id:
        await _reply_admin(ctx, "⚠️ 用法：/删角色 角色名称或ID")
        return
    role_id = name_or_id if name_or_id.isdigit() else await _get_role_id(ctx.guild_id, name_or_id)
    if not role_id:
        await _reply_admin(ctx, f"❌ 未找到身份组「{name_or_id}」")
        return
    try:
        res = await _bot.delete_guild_role(ctx.guild_id, role_id)
        if _errcode(res):
            await _reply_admin(ctx, f"❌ 删除身份组失败（err={_errcode(res)}）")
        else:
            await _reply_admin(ctx, f"🗑️ 已删除身份组")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 删除异常：{sanitize_error(e)}")

@command("公告", aliases=["announce"])
async def cmd_announce(ctx: CommandContext):
    if not await _admin_guard(ctx):
        return
    if not ctx.args:
        await _reply_admin(ctx, "⚠️ 用法：/公告 <消息ID> [子频道ID]\n提示：右键某条消息→复制消息ID，将该消息置顶为频道公告")
        return
    msg_id = _resolve_target_id(ctx.args[0])
    if not msg_id:
        await _reply_admin(ctx, "⚠️ 未识别到消息 ID，请填写正确的消息 ID")
        return
    ch_id = ctx.args[1] if len(ctx.args) > 1 else ctx.channel_id
    try:
        res = await _bot.create_announce(ctx.guild_id, msg_id, ch_id)
        if _errcode(res):
            await _reply_admin(ctx, f"❌ 发布公告失败（err={_errcode(res)}）")
        else:
            await _reply_admin(ctx, "📌 已发布频道公告")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 发布公告异常：{sanitize_error(e)}")

@command("频道列表", aliases=["chlist", "channels"])
async def cmd_channel_list(ctx: CommandContext):
    if not await _admin_guard(ctx):
        return
    try:
        channels = await _bot.get_channels(ctx.guild_id)
        if not channels:
            await _reply_admin(ctx, "📺 该频道暂无子频道")
            return
        lines = ["# 📺 子频道列表", ""]
        for c in channels:
            lines.append(f"- {c.get('name')}  `ID:{c.get('id')}` 类型{c.get('type')}")
        await _reply_admin(ctx, "\n".join(lines))
    except Exception as e:
        await _reply_admin(ctx, f"❌ 获取子频道失败：{sanitize_error(e)}")

@command("建频道", aliases=["addch", "createchannel"])
async def cmd_create_channel(ctx: CommandContext):
    if not await _admin_guard(ctx):
        return
    name = " ".join(ctx.args).strip()
    if not name:
        await _reply_admin(ctx, "⚠️ 用法：/建频道 子频道名称")
        return
    try:
        channels = await _bot.get_channels(ctx.guild_id)
        max_pos = max([int(c.get("position", 0)) for c in channels if isinstance(c, dict)] or [0])
        res = await _bot.create_channel(ctx.guild_id, name, ctype=0, position=max_pos + 1)
        if _errcode(res):
            code = str(_errcode(res))
            if code in ("11253", "40012010", "100005", "500000"):
                await _reply_admin(ctx, "❌ 创建子频道失败：当前为**公域机器人**，该功能仅私域机器人可用。请到 QQ 开放平台申请私域权限。")
            else:
                await _reply_admin(ctx, f"❌ 创建子频道失败（err={code}）")
        else:
            await _reply_admin(ctx, f"✅ 已创建文字子频道「{name}」")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 创建异常：{sanitize_error(e)}")

@command("删频道", aliases=["delch", "deletechannel"])
async def cmd_delete_channel(ctx: CommandContext):
    if not await _admin_guard(ctx):
        return
    name_or_id = " ".join(ctx.args).strip()
    if not name_or_id:
        await _reply_admin(ctx, "⚠️ 用法：/删频道 子频道名称或ID（不可逆，请谨慎）")
        return
    target_id = name_or_id
    if not name_or_id.isdigit():
        try:
            channels = await _bot.get_channels(ctx.guild_id)
            for c in channels:
                if (c.get("name") or "") == name_or_id:
                    target_id = c.get("id")
                    break
        except Exception:
            pass
    if not target_id or not target_id.isdigit():
        await _reply_admin(ctx, f"❌ 未找到子频道「{name_or_id}」")
        return
    try:
        res = await _bot.delete_channel(target_id)
        if _errcode(res):
            code = str(_errcode(res))
            if code in ("11253", "40012010", "100005", "500000"):
                await _reply_admin(ctx, "❌ 删除子频道失败：当前为**公域机器人**，该功能仅私域机器人可用。")
            else:
                await _reply_admin(ctx, f"❌ 删除子频道失败（err={code}）")
        else:
            await _reply_admin(ctx, f"🗑️ 已删除子频道")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 删除异常：{sanitize_error(e)}")

@command("频道诊断", aliases=["chdiag", "channeldiag", "频道检查", "checkchannel"])
async def cmd_channel_diag(ctx: CommandContext):
    """核验机器人是否某频道的成员、子频道可读，定位 @ 收不到的根因"""
    arg = " ".join(ctx.args or [])
    guild_id = _resolve_target_id(arg) or (ctx.guild_id or "")
    if not guild_id:
        await _reply_admin(ctx,
            "⚠️ 用法：/频道诊断 <guild_id>\n"
            "例如：/频道诊断 89035961637891081\n"
            "（在频道内触发可省略 ID，自动用当前频道）")
        return

    lines = [f"🔍 频道诊断  guild_id={guild_id}", ""]

    # 1. 频道详情
    try:
        g = await _bot.get_guild(guild_id)
        err = g.get("errcode") or g.get("code")
        if err:
            lines.append(f"❌ 频道详情查询失败：errcode={err}")
            lines.append("   → 机器人很可能不是该频道成员，或应用无 guild 接口权限（11253）")
        else:
            name = g.get("name") or g.get("guild_name") or "未知"
            owner = g.get("owner_id", "")
            lines.append(f"✅ 频道名：{name}")
            if owner:
                lines.append(f"   频道主 ID：{owner}")
            lines.append("   → 能查到详情 = 机器人已是频道成员且有读权限")
    except Exception as e:
        lines.append(f"❌ 频道详情异常：{sanitize_error(e)}")

    lines.append("")

    # 2. 子频道列表
    try:
        chs = await _bot.get_channels(guild_id)
        if isinstance(chs, dict):
            err = chs.get("errcode") or chs.get("code")
            if err:
                lines.append(f"❌ 子频道查询失败：errcode={err}")
            else:
                lines.append(f"⚠️ 子频道返回异常结构：{str(chs)[:120]}")
        elif isinstance(chs, list):
            lines.append(f"✅ 子频道数量：{len(chs)}")
            for c in chs[:10]:
                lines.append(f"   - {c.get('name', '?')}  id={c.get('id', '?')}  类型={c.get('type', '?')}")
            if len(chs) > 10:
                lines.append(f"   …共 {len(chs)} 个")
        else:
            lines.append(f"⚠️ 子频道返回未知类型：{type(chs).__name__}")
    except Exception as e:
        lines.append(f"❌ 子频道异常：{sanitize_error(e)}")

    lines.append("")
    lines.append("📌 结论指引：")
    lines.append("• 若上面两项都 ✅ → 机器人是频道成员，@ 收不到多半是「子频道未接收机器人消息」或手打 @ 非真实 mention")
    lines.append("• 若都 ❌ → 机器人未接入该频道，需在 QQ 把机器人加进频道/子频道成员")

    # 私信场景回显发送者 openid，便于配置 channel.admin.allowed_user_ids 白名单
    if ctx.scene in ("c2c", "direct"):
        lines.append("")
        lines.append(f"🆔 你的 openid：{ctx.sender_id}")
        lines.append("   将上面的 openid 加入 config 的 channel.admin.allowed_user_ids，")
        lines.append("   之后即可私信直接触发 13 个管理命令（格式：/命令 频道ID [其余参数]）")

    await _reply_admin(ctx, "\n".join(lines))

@command("禁言", aliases=["shut_up", "mute", "modify_member_shut_up", "解除禁言", "解禁"])
async def cmd_member_shut_up(ctx: CommandContext):
    """对指定用户禁言（或解禁）。0/解除 = 解禁。
    用法（频道内）：/禁言 [用户ID] [时长]
    用法（群聊）：  /禁言 [频道ID] [用户ID] [时长]
    时长：30 / 30s / 5m / 1h / 1d / 0（解除）
    """
    if ctx.scene == "channel":
        if len(ctx.args) < 2:
            await _reply_admin(ctx, "⚠️ 用法：/禁言 [用户ID] [时长]  时长示例：30 / 5m / 1h / 1d / 0(解禁)")
            return
        user_id = _resolve_target_id(ctx.args[0]) or ctx.args[0]
        duration = _duration_to_seconds(ctx.args[1])
        guild_id = ctx.guild_id
    else:
        if len(ctx.args) < 3:
            await _reply_admin(ctx, "⚠️ 用法：/禁言 [频道ID] [用户ID] [时长]")
            return
        guild_id = ctx.args[0]
        user_id = _resolve_target_id(ctx.args[1]) or ctx.args[1]
        duration = _duration_to_seconds(ctx.args[2])
    try:
        res = await _bot.modify_member_shut_up(guild_id, user_id, duration)
        await _reply_admin(ctx, f"🔇 {user_id} → {_fmt_seconds(duration)}：{_fmt_res(res)}")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 禁言异常：{sanitize_error(e)}")

