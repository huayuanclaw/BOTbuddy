# -*- coding: utf-8 -*-
"""插件包 channel：命令自注册层（由 command_handlers.py 迁移，勿手改归属）。"""
from src.handlers.common import *  # noqa: F401,F403
from src.modules.plugin_api import command  # 入口自注册装饰器

@command("查频道", aliases=["频道ID", "查子频道", "channel_id", "chid", "查频道ID"])
async def cmd_show_channel(ctx: CommandContext):
    """回显当前消息所在的频道(服务器)ID 与子频道ID，方便复制用于论坛/频道命令

    在目标子频道里发「/查频道」即可看到该子频道的 channel_id。
    """
    lines = ["📡 **当前频道信息**\n"]
    if ctx.scene == "channel":
        lines.append("• 场景：频道（子频道消息）")
        lines.append(f"• 频道ID(guild_id)：`{ctx.guild_id or '空'}`")
        lines.append(f"• 子频道ID(channel_id)：`{ctx.channel_id or '空'}`")
        if ctx.guild_id and ctx.channel_id:
            lines.append(f"\n💡 论坛命令可直接用：发帖 {ctx.channel_id} 标题 内容")
    elif ctx.scene == "group":
        lines.append("• 场景：群聊")
        lines.append(f"• 群ID(group_openid)：`{ctx.group_openid or '空'}`")
        lines.append("\n💡 群聊没有子频道概念，子频道ID仅在频道(服务器)内有效")
    else:
        lines.append(f"• 场景：{ctx.scene}")
        lines.append(f"• 用户ID(user_openid)：`{ctx.user_openid or ctx.sender_id or '空'}`")
        lines.append("\n💡 私聊/群聊没有子频道，请在目标频道(服务器)子频道内发此命令")
    await _reply(ctx, "\n".join(lines))

@command("发帖", aliases=["publish_feed", "发布帖子"])
async def cmd_forum_publish(ctx: CommandContext):
    """在论坛子频道发表帖子。用法：
    /发帖 [论坛子频道ID] [标题] [正文]
    省略子频道ID 时，发到当前频道（请在论坛子频道内 @机器人）。
    """
    if not await _admin_guard(ctx):
        return
    args = list(ctx.args)
    channel_id = ctx.channel_id or ""
    if not channel_id and args and args[0].isdigit():
        channel_id = args[0]
        args = args[1:]
    if len(args) < 2:
        await _reply_admin(
            ctx,
            "⚠️ 用法：/发帖 [论坛子频道ID] [标题] [正文]\n"
            "例：/发帖 12345678901234567 多肉养护 今天聊聊玉露的浇水\n"
            "（若在论坛子频道内 @机器人，可省略子频道ID：/发帖 标题 正文）",
        )
        return
    title, content = args[0], " ".join(args[1:])
    if not channel_id:
        await _reply_admin(ctx, "⚠️ 未识别到论坛子频道，请显式指定子频道 ID，或在论坛子频道内 @机器人")
        return
    await _reply_admin(ctx, f"📝 正在发表帖子《{title}》…")
    try:
        res = await _bot.publish_feed(channel_id, title, content)
        err = _errcode(res)
        if err:
            await _reply_admin(ctx, f"❌ 发帖失败（err={err}）{_forum_err_hint(err)}")
            return
        task_id = res.get("task_id") or res.get("id") or ""
        await _reply_admin(
            ctx,
            f"✅ 已提交发帖《{title}》\n🆔 任务ID：`{task_id}`\n"
            "（论坛为异步创建，稍候会在子频道/帖子广场出现）"
        )
    except Exception as e:
        await _reply_admin(ctx, f"❌ 发帖异常：{sanitize_error(e)}")

@command("改帖", aliases=["alter_feed", "修改帖子"])
async def cmd_forum_alter(ctx: CommandContext):
    """修改帖子标题/正文。用法：/改帖 [帖子ID] [新标题] [新正文]"""
    if not await _admin_guard(ctx):
        return
    ch, args = _forum_chan_args(ctx)
    if len(args) < 3:
        await _reply_admin(ctx, "⚠️ 用法：/改帖 [帖子ID] [新标题] [新正文]\n（在论坛子频道内 @机器人 可省略子频道ID）")
        return
    if not ch:
        await _reply_admin(ctx, "⚠️ 未识别到论坛子频道，请在论坛子频道内 @机器人，或首参带子频道ID")
        return
    tid, title, content = args[0], args[1], " ".join(args[2:])
    try:
        res = await _bot.alter_feed(ch, tid, title=title, content=content)
        err = _errcode(res)
        if err:
            await _reply_admin(ctx, f"❌ 修改失败（err={err}）{_forum_err_hint(err)}")
            return
        await _reply_admin(ctx, f"✅ 已修改帖子 `{tid}`")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 修改异常：{sanitize_error(e)}")

@command("删帖", aliases=["del_feed", "删除帖子"])
async def cmd_forum_delete(ctx: CommandContext):
    """删除帖子（不可逆）。用法：/删帖 [帖子ID]（论坛子频道内 @机器人 可省略子频道ID）"""
    if not await _admin_guard(ctx):
        return
    ch, args = _forum_chan_args(ctx)
    if not args:
        await _reply_admin(ctx, "⚠️ 用法：/删帖 [帖子ID]")
        return
    if not ch:
        await _reply_admin(ctx, "⚠️ 未识别到论坛子频道，请在论坛子频道内 @机器人，或首参带子频道ID")
        return
    tid = args[0]
    try:
        res = await _bot.del_feed(ch, tid)
        err = _errcode(res)
        if err:
            await _reply_admin(ctx, f"❌ 删除失败（err={err}）{_forum_err_hint(err)}")
            return
        await _reply_admin(ctx, f"🗑️ 已删除帖子 `{tid}`")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 删除异常：{sanitize_error(e)}")

@command("精华", aliases=["essence", "设精华", "加精"])
async def cmd_forum_essence(ctx: CommandContext):
    """设置帖子精华。用法：/精华 [帖子ID]（论坛子频道内 @机器人 可省略子频道ID）"""
    if not await _admin_guard(ctx):
        return
    ch, args = _forum_chan_args(ctx)
    if not args:
        await _reply_admin(ctx, "⚠️ 用法：/精华 [帖子ID]")
        return
    if not ch:
        await _reply_admin(ctx, "⚠️ 未识别到论坛子频道，请在论坛子频道内 @机器人，或首参带子频道ID")
        return
    tid = args[0]
    try:
        res = await _bot.batch_essence(ch, [tid], is_essence=True)
        err = _errcode(res)
        if err:
            await _reply_admin(ctx, f"❌ 设精华失败（err={err}）{_forum_err_hint(err)}")
            return
        await _reply_admin(ctx, f"⭐ 已设精华：`{tid}`")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 设精华异常：{sanitize_error(e)}")

@command("取消精华", aliases=["unessence"])
async def cmd_forum_unessence(ctx: CommandContext):
    """取消帖子精华。用法：/取消精华 [帖子ID]（论坛子频道内 @机器人 可省略子频道ID）"""
    if not await _admin_guard(ctx):
        return
    ch, args = _forum_chan_args(ctx)
    if not args:
        await _reply_admin(ctx, "⚠️ 用法：/取消精华 [帖子ID]")
        return
    if not ch:
        await _reply_admin(ctx, "⚠️ 未识别到论坛子频道，请在论坛子频道内 @机器人，或首参带子频道ID")
        return
    tid = args[0]
    try:
        res = await _bot.batch_essence(ch, [tid], is_essence=False)
        err = _errcode(res)
        if err:
            await _reply_admin(ctx, f"❌ 取消精华失败（err={err}）{_forum_err_hint(err)}")
            return
        await _reply_admin(ctx, f"🔄 已取消精华：`{tid}`")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 取消精华异常：{sanitize_error(e)}")

@command("置顶", aliases=["top_feed", "置顶帖"])
async def cmd_forum_top(ctx: CommandContext):
    """置顶帖子。用法：/置顶 [帖子ID]（论坛子频道内 @机器人 可省略子频道ID）"""
    if not await _admin_guard(ctx):
        return
    ch, args = _forum_chan_args(ctx)
    if not args:
        await _reply_admin(ctx, "⚠️ 用法：/置顶 [帖子ID]")
        return
    if not ch:
        await _reply_admin(ctx, "⚠️ 未识别到论坛子频道，请在论坛子频道内 @机器人，或首参带子频道ID")
        return
    tid = args[0]
    try:
        res = await _bot.top_feed_action(ch, tid, is_top=True)
        err = _errcode(res)
        if err:
            await _reply_admin(ctx, f"❌ 置顶失败（err={err}）{_forum_err_hint(err)}")
            return
        await _reply_admin(ctx, f"📌 已置顶：`{tid}`")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 置顶异常：{sanitize_error(e)}")

@command("取消置顶", aliases=["untop"])
async def cmd_forum_untop(ctx: CommandContext):
    """取消置顶。用法：/取消置顶 [帖子ID]（论坛子频道内 @机器人 可省略子频道ID）"""
    if not await _admin_guard(ctx):
        return
    ch, args = _forum_chan_args(ctx)
    if not args:
        await _reply_admin(ctx, "⚠️ 用法：/取消置顶 [帖子ID]")
        return
    if not ch:
        await _reply_admin(ctx, "⚠️ 未识别到论坛子频道，请在论坛子频道内 @机器人，或首参带子频道ID")
        return
    tid = args[0]
    try:
        res = await _bot.top_feed_action(ch, tid, is_top=False)
        err = _errcode(res)
        if err:
            await _reply_admin(ctx, f"❌ 取消置顶失败（err={err}）{_forum_err_hint(err)}")
            return
        await _reply_admin(ctx, f"🔄 已取消置顶：`{tid}`")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 取消置顶异常：{sanitize_error(e)}")

@command("查帖", aliases=["feed_detail", "帖子详情"])
async def cmd_forum_detail(ctx: CommandContext):
    """查询帖子详情。用法：/查帖 [帖子ID]（论坛子频道内 @机器人 可省略子频道ID）"""
    if not await _admin_guard(ctx):
        return
    ch, args = _forum_chan_args(ctx)
    if not args:
        await _reply_admin(ctx, "⚠️ 用法：/查帖 [帖子ID]")
        return
    if not ch:
        await _reply_admin(ctx, "⚠️ 未识别到论坛子频道，请在论坛子频道内 @机器人，或首参带子频道ID")
        return
    tid = args[0]
    try:
        res = await _bot.get_feed_detail(ch, tid)
        err = _errcode(res)
        if err:
            await _reply_admin(ctx, f"❌ 查询失败（err={err}）{_forum_err_hint(err)}")
            return
        title = (
            res.get("title")
            or (res.get("data") or {}).get("title")
            or "（无标题）"
        )
        await _reply_admin(ctx, f"📄 **帖子详情**\n🆔 `{tid}`\n📌 {title}")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 查询异常：{sanitize_error(e)}")

@command("评论", aliases=["do_comment", "发评论"])
async def cmd_forum_comment(ctx: CommandContext):
    """在帖子下发表评论。用法：/评论 [帖子ID] [内容]（论坛子频道内 @机器人 可省略子频道ID）"""
    if not await _admin_guard(ctx):
        return
    ch, args = _forum_chan_args(ctx)
    if len(args) < 2:
        await _reply_admin(ctx, "⚠️ 用法：/评论 [帖子ID] [内容]")
        return
    if not ch:
        await _reply_admin(ctx, "⚠️ 未识别到论坛子频道，请在论坛子频道内 @机器人，或首参带子频道ID")
        return
    tid, content = args[0], " ".join(args[1:])
    try:
        res = await _bot.do_comment(ch, tid, content)
        err = _errcode(res)
        if err:
            await _reply_admin(ctx, f"❌ 评论失败（err={err}）{_forum_err_hint(err)}")
            return
        cid = (
            res.get("id")
            or res.get("comment_id")
            or (res.get("data") or {}).get("comment_id")
            or ""
        )
        await _reply_admin(ctx, f"💬 已评论帖子 `{tid}`\n🆔 评论ID：`{cid}`")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 评论异常：{sanitize_error(e)}")

@command("搜内容", aliases=["search", "搜索内容", "search_content"])
async def cmd_search_content(ctx: CommandContext):
    """按关键词搜索频道内容。用法：/搜内容 [频道ID] [关键词]"""
    guild_id, rest = _guild_and_rest(ctx)
    if not guild_id:
        await _reply_admin(ctx, "⚠️ 用法：/搜内容 [频道ID] [关键词]\n（频道内 @机器人 可省略频道ID）")
        return
    if not rest:
        await _reply_admin(ctx, "⚠️ 请提供搜索关键词，如：/搜内容 多肉")
        return
    keyword = " ".join(rest)
    try:
        res = await _bot.search_guild_content(guild_id, keyword)
        await _reply_admin(ctx, f"🔍 搜索「{keyword}」：{_fmt_res(res)}")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 搜索异常：{sanitize_error(e)}")

@command("搜帖", aliases=["search_feed", "搜索帖子", "搜帖子"])
async def cmd_search_feed(ctx: CommandContext):
    """按关键词搜索论坛子频道帖子（best-effort）。用法：/搜帖 [论坛子频道ID] [关键词]"""
    channel_id, rest = _forum_chan_args(ctx)
    if not channel_id:
        await _reply_admin(ctx, "⚠️ 用法：/搜帖 [论坛子频道ID] [关键词]\n（在论坛子频道内 @机器人 可省略子频道ID）")
        return
    if not rest:
        await _reply_admin(ctx, "⚠️ 请提供搜索关键词，如：/搜帖 玉露")
        return
    keyword = " ".join(rest)
    try:
        res = await _bot.search_feed(channel_id, keyword)
        await _reply_admin(ctx, f"🔍 搜帖「{keyword}」：{_fmt_res(res)}")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 搜帖异常：{sanitize_error(e)}")

@command("点赞", aliases=["like", "点赞评论"])
async def cmd_like(ctx: CommandContext):
    """对评论/回复点赞或取消（best-effort）。用法：/点赞 [论坛子频道ID] [帖子ID] [评论ID] [回复ID?] [-取消]"""
    channel_id, rest = _forum_chan_args(ctx)
    if not channel_id or len(rest) < 2:
        await _reply_admin(ctx, "⚠️ 用法：/点赞 [论坛子频道ID] [帖子ID] [评论ID] [回复ID?] [-取消]")
        return
    thread_id = rest[0]
    comment_id = rest[1] if len(rest) > 1 else ""
    reply_id = rest[2] if len(rest) > 2 else None
    is_like = "-取消" not in rest
    try:
        res = await _bot.do_like(channel_id, thread_id, comment_id, reply_id=reply_id, is_like=is_like)
        await _reply_admin(ctx, f"👍 点赞{'取消' if not is_like else ''}：{_fmt_res(res)}")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 点赞异常：{sanitize_error(e)}")

@command("喜欢", aliases=["prefer", "帖子点赞"])
async def cmd_prefer(ctx: CommandContext):
    """对帖子点赞/取消（喜欢，best-effort）。用法：/喜欢 [论坛子频道ID] [帖子ID] [-取消]"""
    channel_id, rest = _forum_chan_args(ctx)
    if not channel_id or not rest:
        await _reply_admin(ctx, "⚠️ 用法：/喜欢 [论坛子频道ID] [帖子ID] [-取消]")
        return
    thread_id = rest[0]
    is_prefer = "-取消" not in rest
    try:
        res = await _bot.do_feed_prefer(channel_id, thread_id, is_prefer=is_prefer)
        await _reply_admin(ctx, f"💛 喜欢{'取消' if not is_prefer else ''}：{_fmt_res(res)}")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 喜欢异常：{sanitize_error(e)}")

@command("加频道", aliases=["join_guild", "加入频道"])
async def cmd_join_guild(ctx: CommandContext):
    """机器人加入指定频道。用法：/加频道 [频道ID]"""
    guild_id, _ = _guild_and_rest(ctx)
    if not guild_id:
        await _reply_admin(ctx, "⚠️ 用法：/加频道 [频道ID]")
        return
    try:
        res = await _bot.join_guild(guild_id)
        await _reply_admin(ctx, f"➕ 加入频道：{_fmt_res(res)}")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 加入异常：{sanitize_error(e)}")

@command("退频道", aliases=["leave_guild", "退出频道"])
async def cmd_leave_guild(ctx: CommandContext):
    """机器人退出指定频道。用法：/退频道 [频道ID]"""
    guild_id, _ = _guild_and_rest(ctx)
    if not guild_id:
        await _reply_admin(ctx, "⚠️ 用法：/退频道 [频道ID]")
        return
    try:
        res = await _bot.leave_guild(guild_id)
        await _reply_admin(ctx, f"➖ 退出频道：{_fmt_res(res)}")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 退出异常：{sanitize_error(e)}")

@command("我的频道", aliases=["my_guilds", "已加入频道"])
async def cmd_my_guilds(ctx: CommandContext):
    """查看机器人已加入的频道列表。"""
    try:
        res = await _bot.get_my_join_guild_info()
        await _reply_admin(ctx, f"📋 已加入频道：{_fmt_res(res)}")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 查询异常：{sanitize_error(e)}")

@command("推送", aliases=["push_msg", "推送消息"])
async def cmd_push_qq(ctx: CommandContext):
    """向指定用户推送一条 QQ 消息。用法：/推送 [用户ID] [内容]"""
    if len(ctx.args) < 2:
        await _reply_admin(ctx, "⚠️ 用法：/推送 [用户ID] [内容]")
        return
    user_id = _resolve_target_id(ctx.args[0]) or ctx.args[0]
    content = " ".join(ctx.args[1:])
    try:
        res = await _bot.push_qq_msg(user_id, content)
        await _reply_admin(ctx, f"📨 推送：{_fmt_res(res)}")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 推送异常：{sanitize_error(e)}")

@command("推精华", aliases=["push_essence", "推送精华"])
async def cmd_push_essence(ctx: CommandContext):
    """将帖子设为精华并推送通知（best-effort）。用法：/推精华 [论坛子频道ID] [帖子ID]"""
    channel_id, rest = _forum_chan_args(ctx)
    if not channel_id or not rest:
        await _reply_admin(ctx, "⚠️ 用法：/推精华 [论坛子频道ID] [帖子ID]")
        return
    try:
        res = await _bot.push_essence_feed(channel_id, rest[0])
        await _reply_admin(ctx, f"⭐ 推送精华：{_fmt_res(res)}")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 推送精华异常：{sanitize_error(e)}")

@command("推私信", aliases=["push_dm", "推送群消息"])
async def cmd_push_dm(ctx: CommandContext):
    """向指定群推送一条普通消息。用法：/推私信 [群ID] [内容]"""
    if len(ctx.args) < 2:
        await _reply_admin(ctx, "⚠️ 用法：/推私信 [群ID] [内容]")
        return
    group_openid = ctx.args[0]
    content = " ".join(ctx.args[1:])
    try:
        res = await _bot.push_group_normal_dm_msg(group_openid, content)
        await _reply_admin(ctx, f"📨 群推送：{_fmt_res(res)}")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 群推送异常：{sanitize_error(e)}")

@command("成员列表", aliases=["guild_member_list", "get_guild_member_list", "成员", "查看成员"])
async def cmd_guild_member_list(ctx: CommandContext):
    """查看频道成员列表（支持按角色筛选）。
    用法（频道内）：/成员列表 [角色ID] [limit=50]
    用法（群聊）：  /成员列表 [频道ID] [角色ID] [limit=50]
    """
    if ctx.scene == "channel":
        guild_id = ctx.guild_id
        role_id = ctx.args[0] if len(ctx.args) >= 1 else ""
        limit = int(ctx.args[1]) if len(ctx.args) >= 2 and ctx.args[1].isdigit() else 50
    else:
        if len(ctx.args) < 1:
            await _reply_admin(ctx, "⚠️ 用法：/成员列表 [频道ID] [角色ID] [limit]")
            return
        guild_id = ctx.args[0]
        role_id = ctx.args[1] if len(ctx.args) >= 2 else ""
        limit = int(ctx.args[2]) if len(ctx.args) >= 3 and ctx.args[2].isdigit() else 50
    try:
        res = await _bot.get_guild_member_list(guild_id, limit=limit, role_id=role_id)
        if isinstance(res, dict) and res.get("members"):
            lines = [f"👥 频道 {guild_id} 成员（{role_id or '全部'}，{len(res['members'])}人）："]
            for m in res["members"][:20]:
                nick = m.get("nick") or m.get("nickname") or m.get("user", {}).get("username", "")
                uid = m.get("user_id") or m.get("user", {}).get("id", "")
                roles = ",".join(map(str, m.get("roles", []))) or "-"
                lines.append(f"  • {nick} ({uid}) 角色={roles}")
            if len(res["members"]) > 20:
                lines.append(f"  ... 共 {len(res['members'])} 人，next={res.get('next','')}")
            await _reply_admin(ctx, "\n".join(lines))
        else:
            await _reply_admin(ctx, f"👥 成员列表：{_fmt_res(res)}")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 查询异常：{sanitize_error(e)}")

@command("成员信息", aliases=["user_info", "查成员", "get_user_info", "成员详情"])
async def cmd_user_info(ctx: CommandContext):
    """查看频道内指定用户的个人信息。
    用法（频道内）：/成员信息 [用户ID]
    用法（群聊）：  /成员信息 [频道ID] [用户ID]
    """
    if ctx.scene == "channel":
        if len(ctx.args) < 1:
            await _reply_admin(ctx, "⚠️ 用法：/成员信息 [用户ID]")
            return
        guild_id, user_id = ctx.guild_id, (_resolve_target_id(ctx.args[0]) or ctx.args[0])
    else:
        if len(ctx.args) < 2:
            await _reply_admin(ctx, "⚠️ 用法：/成员信息 [频道ID] [用户ID]")
            return
        guild_id, user_id = ctx.args[0], (_resolve_target_id(ctx.args[1]) or ctx.args[1])
    try:
        res = await _bot.get_user_info(guild_id, user_id)
        await _reply_admin(ctx, f"👤 成员信息：{_fmt_res(res)}")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 查询异常：{sanitize_error(e)}")

@command("踢人", aliases=["kick", "kick_guild_member", "踢出频道"])
async def cmd_kick_member(ctx: CommandContext):
    """将指定用户踢出频道。
    用法（频道内）：/踢人 [用户ID]
    用法（群聊）：  /踢人 [频道ID] [用户ID]
    """
    guild_id, user_id, _ = _member_mgmt_args(ctx)
    if not guild_id or not user_id:
        await _reply_admin(ctx, "⚠️ 用法：/踢人 [用户ID]（频道内） 或 /踢人 [频道ID] [用户ID]（群聊）")
        return
    try:
        res = await _bot.kick_guild_member(guild_id, user_id)
        await _reply_admin(ctx, f"👢 踢出 {user_id}：{_fmt_res(res)}")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 踢人异常：{sanitize_error(e)}")

@command("创建身份组", aliases=["create_role", "create_guild_role_group"])
async def cmd_create_role(ctx: CommandContext):
    """创建频道身份组。
    用法（频道内）：/创建身份组 [名称] [颜色] [是否置顶:0/1]
    用法（群聊）：  /创建身份组 [频道ID] [名称] [颜色] [是否置顶]
    """
    if ctx.scene == "channel":
        if len(ctx.args) < 1:
            await _reply_admin(ctx, "⚠️ 用法：/创建身份组 [名称] [颜色(0xRRGGBB)] [置顶:0/1]")
            return
        guild_id = ctx.guild_id
        name = ctx.args[0]
        color = int(ctx.args[1], 0) if len(ctx.args) >= 2 else 0
        hoist = int(ctx.args[2]) if len(ctx.args) >= 3 else 0
    else:
        if len(ctx.args) < 2:
            await _reply_admin(ctx, "⚠️ 用法：/创建身份组 [频道ID] [名称] [颜色] [置顶]")
            return
        guild_id = ctx.args[0]
        name = ctx.args[1]
        color = int(ctx.args[2], 0) if len(ctx.args) >= 3 else 0
        hoist = int(ctx.args[3]) if len(ctx.args) >= 4 else 0
    try:
        res = await _bot.create_guild_role_group(guild_id, name, color=color, hoist=hoist)
        await _reply_admin(ctx, f"🎭 创建身份组「{name}」：{_fmt_res(res)}")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 创建异常：{sanitize_error(e)}")

@command("改身份组", aliases=["modify_role", "modify_guild_role_group", "编辑身份组"])
async def cmd_modify_role(ctx: CommandContext):
    """修改频道身份组的名称等资料。
    用法（频道内）：/改身份组 [角色ID] [新名称] [新颜色] [新置顶:0/1]
    用法（群聊）：  /改身份组 [频道ID] [角色ID] [新名称] [新颜色] [新置顶]
    """
    if ctx.scene == "channel":
        if len(ctx.args) < 2:
            await _reply_admin(ctx, "⚠️ 用法：/改身份组 [角色ID] [新名称] [新颜色] [新置顶]")
            return
        guild_id = ctx.guild_id
        role_id = ctx.args[0]
        name = ctx.args[1] if len(ctx.args) >= 2 else None
        color = int(ctx.args[2], 0) if len(ctx.args) >= 3 else None
        hoist = int(ctx.args[3]) if len(ctx.args) >= 4 else None
    else:
        if len(ctx.args) < 3:
            await _reply_admin(ctx, "⚠️ 用法：/改身份组 [频道ID] [角色ID] [新名称] [新颜色] [新置顶]")
            return
        guild_id = ctx.args[0]
        role_id = ctx.args[1]
        name = ctx.args[2] if len(ctx.args) >= 3 else None
        color = int(ctx.args[3], 0) if len(ctx.args) >= 4 else None
        hoist = int(ctx.args[4]) if len(ctx.args) >= 5 else None
    try:
        res = await _bot.modify_guild_role_group(guild_id, role_id, name=name, color=color, hoist=hoist)
        await _reply_admin(ctx, f"✏️ 修改身份组 {role_id}：{_fmt_res(res)}")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 修改异常：{sanitize_error(e)}")

@command("删身份组", aliases=["delete_role", "delete_guild_role_group", "删除身份组"])
async def cmd_delete_role(ctx: CommandContext):
    """删除频道身份组。
    用法（频道内）：/删身份组 [角色ID]
    用法（群聊）：  /删身份组 [频道ID] [角色ID]
    """
    if ctx.scene == "channel":
        if len(ctx.args) < 1:
            await _reply_admin(ctx, "⚠️ 用法：/删身份组 [角色ID]")
            return
        guild_id, role_id = ctx.guild_id, ctx.args[0]
    else:
        if len(ctx.args) < 2:
            await _reply_admin(ctx, "⚠️ 用法：/删身份组 [频道ID] [角色ID]")
            return
        guild_id, role_id = ctx.args[0], ctx.args[1]
    try:
        res = await _bot.delete_guild_role_group(guild_id, role_id)
        await _reply_admin(ctx, f"🗑️ 删除身份组 {role_id}：{_fmt_res(res)}")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 删除异常：{sanitize_error(e)}")

@command("身份组列表", aliases=["role_list", "list_roles", "get_guild_role_groups"])
async def cmd_role_list(ctx: CommandContext):
    """获取频道身份组列表。
    用法（频道内）：/身份组列表
    用法（群聊）：  /身份组列表 [频道ID]
    """
    if ctx.scene == "channel":
        guild_id = ctx.guild_id
    elif len(ctx.args) >= 1:
        guild_id = ctx.args[0]
    else:
        await _reply_admin(ctx, "⚠️ 用法：/身份组列表 [频道ID]（群聊）")
        return
    try:
        res = await _bot.get_guild_role_groups(guild_id)
        if isinstance(res, dict) and (res.get("roles") or res.get("role_groups")):
            arr = res.get("roles") or res.get("role_groups") or []
            lines = [f"🎭 频道 {guild_id} 身份组（{len(arr)}）："]
            for r in arr[:30]:
                rid = r.get("id") or r.get("role_id")
                name = r.get("name", "")
                cnt = r.get("member_count", "?")
                lines.append(f"  • [{rid}] {name}  成员={cnt}")
            await _reply_admin(ctx, "\n".join(lines))
        else:
            await _reply_admin(ctx, f"🎭 身份组列表：{_fmt_res(res)}")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 查询异常：{sanitize_error(e)}")

@command("改成员身份组", aliases=["change_role", "change_role_member", "设身份组", "移除身份组"])
async def cmd_change_role_member(ctx: CommandContext):
    """变更频道身份组的成员（加入或移除）。
    用法（频道内）：/改成员身份组 [角色ID] [用户ID] [add|remove]
    用法（群聊）：  /改成员身份组 [频道ID] [角色ID] [用户ID] [add|remove]
    """
    if ctx.scene == "channel":
        if len(ctx.args) < 2:
            await _reply_admin(ctx, "⚠️ 用法：/改成员身份组 [角色ID] [用户ID] [add|remove]")
            return
        guild_id = ctx.guild_id
        role_id = ctx.args[0]
        user_id = _resolve_target_id(ctx.args[1]) or ctx.args[1]
        action = ctx.args[2] if len(ctx.args) >= 3 else "add"
    else:
        if len(ctx.args) < 3:
            await _reply_admin(ctx, "⚠️ 用法：/改成员身份组 [频道ID] [角色ID] [用户ID] [add|remove]")
            return
        guild_id = ctx.args[0]
        role_id = ctx.args[1]
        user_id = _resolve_target_id(ctx.args[2]) or ctx.args[2]
        action = ctx.args[3] if len(ctx.args) >= 4 else "add"
    if action not in ("add", "remove"):
        action = "add"
    try:
        res = await _bot.change_role_member(guild_id, role_id, user_id, action=action)
        await _reply_admin(ctx, f"🎭 {role_id} {action} {user_id}：{_fmt_res(res)}")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 变更异常：{sanitize_error(e)}")

