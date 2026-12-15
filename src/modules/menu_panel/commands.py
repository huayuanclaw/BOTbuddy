# -*- coding: utf-8 -*-
"""插件包 menu_panel：命令自注册层（由 command_handlers.py 迁移，勿手改归属）。"""
from src.handlers.common import *  # noqa: F401,F403
from src.modules.plugin_api import command  # 入口自注册装饰器

@command("查菜单", aliases=["get_menu", "menu_get", "查看自定义菜单"])
async def cmd_get_custom_menu(ctx: CommandContext):
    """查询当前 C2C 单聊自定义菜单配置。
    用法：/查菜单
    """
    try:
        res = await _bot.get_custom_menu()
        if isinstance(res, dict) and res.get("errcode"):
            await _reply_admin(ctx, f"❌ 查询失败：{_fmt_res(res)}")
            return
        items = (res or {}).get("menu", {}).get("items", []) if isinstance(res, dict) else []
        ver = (res or {}).get("version", "?")
        await _reply_admin(ctx, f"📋 当前自定义菜单（版本 v{ver}，仅 C2C 单聊展示）：\n"
                                f"{_fmt_menu_items(items)}\n"
                                f"提示：/设菜单 预设 可一键恢复默认菜单")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 查询异常：{sanitize_error(e)}")

@command("设菜单", aliases=["set_menu", "menu_set", "自定义菜单"])
async def cmd_set_custom_menu(ctx: CommandContext):
    """设置 C2C 单聊自定义菜单（覆盖式）。
    用法：/设菜单 预设                  ← 一键设置默认菜单
          /设菜单 [items JSON]           ← 自定义完整菜单
    JSON 示例：
      /设菜单 [{"type":"send_message","name":"帮助","send_message":"/帮助"},
               {"type":"link","name":"官网","link":"https://example.com"}]
    按钮类型：send_message / link / switch / menu（折叠，最多5个子项）
    """
    if not ctx.args:
        await _reply_admin(ctx, "⚠️ 用法：/设菜单 预设 或 /设菜单 [items JSON]")
        return
    arg = " ".join(ctx.args).strip()
    if arg == "预设":
        items = _DEFAULT_MENU_ITEMS
    else:
        items, err = _parse_menu_json(arg)
        if err:
            await _reply_admin(ctx, err)
            return
    try:
        res = await _bot.set_custom_menu(items)
        if isinstance(res, dict) and res.get("errcode"):
            await _reply_admin(ctx, f"❌ 设置失败：{_fmt_res(res)}")
            return
        await _reply_admin(ctx, f"✅ 菜单已更新（版本 v{(res or {}).get('version', '?')}），"
                                f"重新打开机器人单聊窗口即可看到。\n{_fmt_menu_items(items)}")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 设置异常：{sanitize_error(e)}")

@command("清菜单", aliases=["clear_menu", "menu_clear", "删除自定义菜单"])
async def cmd_clear_custom_menu(ctx: CommandContext):
    """清空 C2C 单聊自定义菜单。
    用法：/清菜单
    """
    try:
        res = await _bot.clear_custom_menu()
        if isinstance(res, dict) and res.get("errcode"):
            await _reply_admin(ctx, f"❌ 清空失败：{_fmt_res(res)}")
            return
        await _reply_admin(ctx, f"✅ 自定义菜单已清空（版本 v{(res or {}).get('version', '?')}）")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 清空异常：{sanitize_error(e)}")

@command("查面板", aliases=["panel_list", "list_panels", "指令面板列表"])
async def cmd_list_panels(ctx: CommandContext):
    """查询指令面板列表（四个场景全部遍历）。
    用法：/查面板
    """
    scope_names = {"c2c": "单聊", "group": "群聊", "channel": "子频道", "dm": "频道私信"}
    try:
        lines = []
        total = 0
        for scope in ("c2c", "group", "channel", "dm"):
            res = await _bot.list_panels(scope)
            if isinstance(res, dict) and res.get("errcode"):
                lines.append(f"  {scope_names[scope]}：查询失败 {_fmt_res(res)}")
                continue
            records = res.get("records", []) if isinstance(res, dict) else []
            if not records:
                lines.append(f"  {scope_names[scope]}：（空）")
                continue
            total += len(records)
            for p in records:
                pid = p.get("panel_id", "")
                tt = p.get("target_type", "all")
                panel_cfg = p.get("panel", {}) or {}
                remark = panel_cfg.get("remark", "")
                n_items = len(panel_cfg.get("items", []))
                lines.append(f"  • {pid} [{scope_names[scope]}/{tt}] {n_items}项"
                             f" {('备注:' + remark) if remark else ''}")
        await _reply_admin(ctx, f"📋 指令面板（共 {total} 个）：\n" + "\n".join(lines)
                                + "\n删除：/删面板 面板ID；修改：/改面板 面板ID [items JSON]")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 查询异常：{sanitize_error(e)}")

@command("建面板", aliases=["panel_create", "create_panel", "创建指令面板"])
async def cmd_create_panel(ctx: CommandContext):
    """创建指令面板（面板展示指令/链接，支持 c2c/group/channel/dm 场景）。
    用法：/建面板 <场景> 预设            ← 场景: c2c/group/channel/dm（预设口令与自定义菜单一致）
          /建面板 <场景> [items JSON]
    JSON 示例：
      /建面板 c2c [{"type":"command","name":"我的花园","desc":"查看我的花园"},
                    {"type":"link","name":"更多服务","link":"https://example.com"}]
    注意：面板 name 既是展示名也是指令触发词，须填纯口令（如「我的花园」），不要带 emoji 或 `/` 前缀。
    """
    import json
    if len(ctx.args) < 2:
        await _reply_admin(ctx, "⚠️ 用法：/建面板 <c2c|group|channel|dm> 预设 或 /建面板 <场景> [items JSON]")
        return
    scope = ctx.args[0].lower()
    if scope not in ("c2c", "group", "channel", "dm"):
        await _reply_admin(ctx, "⚠️ 场景仅支持 c2c / group / channel / dm")
        return
    rest = " ".join(ctx.args[1:]).strip()
    if rest == "预设" or rest.startswith("预设 "):
        # 口令与自定义菜单（_DEFAULT_MENU_ITEMS）严格一致，避免两套 UI 触发词割裂
        items = _DEFAULT_PANEL_ITEMS
        panel = {"items": items, "remark": f"{scope} 预设面板（口令同自定义菜单）"}
    else:
        try:
            obj = json.loads(rest)
        except Exception as e:
            await _reply_admin(ctx, f"⚠️ JSON 解析失败：{sanitize_error(e)}")
            return
        if isinstance(obj, list):
            panel = {"items": obj}
        elif isinstance(obj, dict):
            panel = obj
        else:
            await _reply_admin(ctx, "⚠️ JSON 应为 items 数组或面板对象")
            return
        if not isinstance(panel.get("items"), list):
            await _reply_admin(ctx, "⚠️ 面板对象须包含 items 数组（最多 20 个元素）")
            return
    try:
        res = await _bot.create_panel(scope, panel)
        if isinstance(res, dict) and res.get("errcode"):
            await _reply_admin(ctx, f"❌ 创建失败：{_fmt_res(res)}")
            return
        pid = (res or {}).get("panel_id", "?")
        await _reply_admin(ctx, f"✅ 面板已创建（panel_id={pid}，场景 {scope}）。\n"
                                f"管理：/查面板 查看全部；/删面板 {pid} 删除")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 创建异常：{sanitize_error(e)}")

@command("改面板", aliases=["panel_update", "update_panel", "修改指令面板"])
async def cmd_update_panel(ctx: CommandContext):
    """修改指令面板内容。
    用法：/改面板 <面板ID> [items JSON]
    """
    import json
    if len(ctx.args) < 2:
        await _reply_admin(ctx, "⚠️ 用法：/改面板 <面板ID> [items JSON]（面板ID 用 /查面板 查看）")
        return
    panel_id = ctx.args[0]
    rest = " ".join(ctx.args[1:]).strip()
    try:
        obj = json.loads(rest)
    except Exception as e:
        await _reply_admin(ctx, f"⚠️ JSON 解析失败：{sanitize_error(e)}")
        return
    panel = {"items": obj} if isinstance(obj, list) else obj
    if not isinstance(panel.get("items"), list):
        await _reply_admin(ctx, "⚠️ JSON 应为 items 数组或含 items 的面板对象")
        return
    try:
        res = await _bot.update_panel(panel_id, panel)
        if isinstance(res, dict) and res.get("errcode"):
            await _reply_admin(ctx, f"❌ 修改失败：{_fmt_res(res)}")
            return
        await _reply_admin(ctx, f"✅ 面板 {panel_id} 已更新")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 修改异常：{sanitize_error(e)}")

@command("删面板", aliases=["panel_delete", "delete_panel", "删除指令面板"])
async def cmd_delete_panel(ctx: CommandContext):
    """删除指令面板。
    用法：/删面板 <面板ID>
    """
    if not ctx.args:
        await _reply_admin(ctx, "⚠️ 用法：/删面板 <面板ID>（面板ID 用 /查面板 查看）")
        return
    panel_id = ctx.args[0]
    try:
        res = await _bot.delete_panel(panel_id)
        if isinstance(res, dict) and res.get("errcode"):
            await _reply_admin(ctx, f"❌ 删除失败：{_fmt_res(res)}")
            return
        await _reply_admin(ctx, f"✅ 面板 {panel_id} 已删除")
    except Exception as e:
        await _reply_admin(ctx, f"❌ 删除异常：{sanitize_error(e)}")

