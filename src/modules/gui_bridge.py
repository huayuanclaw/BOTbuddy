"""
gui_bridge - 控制面板 ↔ 机器人 本地管理通道

在 bot 的主事件循环里启动一个【仅绑定 127.0.0.1】的 HTTP 服务，
控制面板（launch_gui.py）通过 POST /api/gui/command 把论坛操作派发给 bot_api 执行，
再把结果以 JSON 返回给控制面板。

安全模型：
  1. 仅监听 127.0.0.1 —— 外部机器无法连接；
  2. 共享 token 校验 —— 启动时把一次性 token 写入 data/gui_bridge_token.txt，
     控制面板读取后用 X-Gui-Token 头带上，防止本机其他进程随意调用。
"""
import json
import os
import time
import threading
import asyncio
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from src.modules.bot_api import bot_api
from src.modules import group_features as _group_features
from src.modules import group_events as _group_events
from src.utils.logger import logger
from src.utils.config import config, data_dir
from src.modules.command_router import router
from src.modules.module_map import MODULE_ORDER


# ── 配置（launch_gui.py 必须与之保持一致）──────────────────
GUI_BRIDGE_PORT = 18790
# frozen 态下 __file__ 位于临时解压目录，必须用 data_dir() 解析到 exe 同级 data/
_TOKEN_FILE = os.path.join(str(data_dir()), "gui_bridge_token.txt")

_loop = None
_token = None


# ── 支持的操作 + 必填参数 ──────────────────────────────────
# op -> 必填参数列表（用于请求校验）

# 插件变更信号文件：bot 检测到插件增删改后写入，GUI 轮询它以主动刷新功能列表
_PLUGIN_RELOAD_SIGNAL = os.path.join(str(data_dir()), "plugin_reload_signal.json")


def notify_gui_reload_plugins():
    """插件热加载后通知 GUI 刷新功能列表（轻量文件信号，GUI 轮询读取）。"""
    try:
        with open(_PLUGIN_RELOAD_SIGNAL, "w", encoding="utf-8") as f:
            json.dump({"ts": time.time(), "reason": "plugin_changed"}, f)
    except Exception:
        pass


_OPS = {
    "publish_feed": ["channel_id", "title", "content"],
    "essence":      ["channel_id", "thread_id"],
    "unessence":    ["channel_id", "thread_id"],
    "top":          ["channel_id", "thread_id"],
    "untop":        ["channel_id", "thread_id"],
    "comment":      ["channel_id", "thread_id", "content"],
    "feed_detail":  ["channel_id", "thread_id"],
    # 列出 bot 已加入的所有 guild 及每个 guild 下的子频道（供控制面板下拉用）
    "list_forum_channels": [],
    "list_forum_threads": ["channel_id"],
    # 成员管理 ops（频道维度）
    "list_my_guilds": [],
    "list_guild_members": ["guild_id"],
    "list_guild_roles": ["guild_id"],
    "kick_member": ["guild_id", "user_id"],
    "shut_up": ["guild_id", "user_id", "duration_seconds"],
    "create_role": ["guild_id", "name"],
    "modify_role": ["guild_id", "role_id"],
    "delete_role": ["guild_id", "role_id"],
    "change_role_member": ["guild_id", "role_id", "user_id", "action"],
    "get_user_info": ["guild_id", "user_id"],
    # 群聊管理 ops（v2 groups 维度）
    "set_group_member_mute": ["group_openid", "member_openid"],
    "approve_join_request": ["group_openid", "member_openid"],
    "list_join_approval_strategies": [],
    "create_join_approval_strategy": [],
    "update_join_approval_strategy": ["strategy_id"],
    "delete_join_approval_strategy": ["strategy_id"],
    "update_join_approval_whitelist": ["strategy_id", "whitelist_op", "whitelist_users"],
    "get_group_info": ["group_openid"],
    "get_bot_group_status": ["group_openid"],
    "list_group_join_requests": ["group_openid"],
    "get_group_mute_status": ["group_openid"],
    # GUI 控制面板下拉专用：从 bot 进程缓存拉取群/成员 openid，避免手动粘贴
    "list_cached_groups": [],
    "list_cached_members": ["group_openid"],
    # 指令面板管理 ops（复用 bot 进程 token，便于修正面板口令与自定义菜单一致）
    "list_panels": ["scope"],
    "create_panel": ["scope", "panel"],
    "update_panel": ["panel_id", "panel"],
    "delete_panel": ["panel_id"],
    "get_panel": ["panel_id"],
    "update_panel_target": ["panel_id"],
    # 自定义菜单 ops（v2 /v2/menu，覆盖式；与指令面板分两套全局菜单）
    "get_custom_menu": [],
    "set_custom_menu": ["items"],
    "clear_custom_menu": [],
    # 分享链接 ops（v2_generate_url_link，复用 bot token）
    "generate_url_link": [],
    # 富媒体 ops（文件上传 / 分片上传，复用 bot token）
    "upload_user_file": ["openid", "file_type"],
    "upload_group_file": ["group_openid", "file_type"],
    "upload_prepare": ["target_id", "file_type", "file_size", "file_name", "md5", "sha1", "md5_10m"],
    "upload_part_finish": ["target_id", "upload_id", "part_index", "block_size", "md5"],
    "send_media_message": ["scope", "target_id", "file_info"],
    "chunked_upload": ["target_id", "file_path", "file_type"],
    # 单聊（C2C）控制面板 ops
    "c2c_send": ["openid"],
    "c2c_recall": ["openid", "msg_id"],
    "c2c_stream": ["openid"],
    "c2c_inbox_poll": [],
    "c2c_sent_list": [],
    "c2c_clear_inbox": [],
    # 模块开关（服务应用页控制面板：启用/禁用功能模块）
    "get_modules_status": [],
    "reload_modules": [],
    "set_module": ["module", "enabled"],
    "reset_modules": [],
    # 模块命令明细（GUI 服务应用页「展开命令明细」展示）
    "list_module_commands": ["module"],
    # 插件中心（统一内置模块 + 第三方插件）：功能列表展示 + 手动刷新 + 导入/导出
    "list_plugins": [],
    "reload_plugins": [],
    "export_plugins": ["plugin_ids", "output_dir"],
    "import_plugin_zip": ["zip_path"],
    # Markdown 消息（控制面板服务应用页：设置/发送/编辑 Markdown 消息）
    # scope: "c2c" 单聊(openid) | "group" 群(group_openid)
    # keyboard: 可选，{content:{rows:[{buttons:[{...}]}]}} 结构；与 markdown 一起下发
    "md_send": ["scope", "target_id", "content", "keyboard"],
    "md_edit": ["scope", "target_id", "msg_id", "content", "keyboard"],
    "md_broadcast": ["content", "keyboard"],
    "list_md_sent": [],
    "list_send_targets": [],
    # Markdown 口令回复模板（控制面板：保存/加载模板，覆盖默认菜单/帮助）
    "md_template_list": [],
    "md_template_known_slots": [],
    "md_template_get": ["slot"],
    "md_template_get_default": ["slot"],
    "md_template_save": ["slot", "content"],
    "md_template_delete": ["slot"],
    # 群成员进出事件（控制面板服务应用页「群友进出通知」实时展示）
    "list_group_events": [],
    # v32 退群信息管理（控制面板群管页「📜 退群记录」：列表 / 查询 / 编辑 / 软删除）
    "list_leave_records": [],
    "get_leave_record": ["event_id"],
    "update_leave_record": ["event_id", "fields"],
    "delete_leave_record": ["event_id"],
    # v33 进群欢迎词「群级配置」（控制面板群管页「🎉 进群欢迎词」：列表 / 查询 / 编辑 / 删除）
    "list_welcome_configs": [],
    "get_welcome_config": ["group_openid"],
    "update_welcome_config": ["group_openid", "fields"],
    "delete_welcome_config": ["group_openid"],
    # v41 欢迎词按钮预览/测试发送（与菜单/养护同 schema 的判断逻辑给主人看）
    "preview_welcome_keyboard": ["config"],
    "test_send_welcome": ["group_openid", "config"],
    # v35 群注册表（控制面板群管页「🎉 进群欢迎词」主数据源：已加入群列表 + 配置状态）
    "list_known_groups": [],
    "get_known_group": ["group_openid"],
    # v42 退群提示词「群级配置」（控制面板群管页「👋 退群提示词」主数据源）
    "list_known_groups_leave": [],
    "get_leave_config": ["group_openid"],
    "update_leave_config": ["group_openid", "fields"],
    "delete_leave_config": ["group_openid"],
    "preview_leave_keyboard": ["config"],
    "test_send_leave": ["group_openid", "config"],
}


# ── 单聊（C2C）收件箱 / 已发记录（内存 + 持久化，GUI 轮询拉取）────
# 收件箱 record: {ts, openid, msg_id, msg_type, content, author}
# 已发记录 record: {ts, openid, msg_id, msg_type, content, ok, recalled}
_C2C_INBOX_FILE = os.path.join(str(data_dir()), "c2c_inbox.json")
_C2C_SENT_FILE = os.path.join(str(data_dir()), "c2c_sent.json")
_C2C_MAX_INBOX = 300
_C2C_MAX_SENT = 200

# 流式发送 msg_seq：平台按 msg_seq 去重（40054005），主动发送必须每次生成唯一序号。
# 同一批分片共享同一个 msg_seq（bot_api 内逐片透传），不同批次必须不同。
_C2C_SEQ_COUNTER = [0]
_C2C_SEQ_LOCK = threading.Lock()


def _next_c2c_msg_seq() -> int:
    """生成全局递增 + 毫秒时间戳低位的唯一 msg_seq（8 位数字，安全范围）。"""
    with _C2C_SEQ_LOCK:
        _C2C_SEQ_COUNTER[0] += 1
    return (int(time.time() * 1000) % 100000) * 100 + (_C2C_SEQ_COUNTER[0] % 100)


def _load_c2c_json(path: str) -> list:
    try:
        if os.path.exists(path):
            with open(path, "r", encoding="utf-8") as f:
                data = json.load(f)
                if isinstance(data, list):
                    return data
    except Exception:
        pass
    return []


def _save_c2c_json(path: str, data: list) -> None:
    try:
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        os.replace(tmp, path)
    except Exception:
        pass


_C2C_INBOX = _load_c2c_json(_C2C_INBOX_FILE)
_C2C_INBOX_LOCK = threading.Lock()
_C2C_SENT = _load_c2c_json(_C2C_SENT_FILE)
_C2C_SENT_LOCK = threading.Lock()

# ── Markdown 消息：最近发送记录（供控制面板「编辑」时拿 msg_id）──
# 记录逻辑已抽到独立模块 md_history（bot_api / gui_bridge 共用，避免循环依赖）
from src.modules.md_history import (
    record_md_sent as _record_md_sent,
    get_md_last_msg_id,
    list_md_sent as _list_md_sent,
)
from src.modules import md_template as _md_template
# 兼容别名（内部 md_send/md_edit/md_broadcast 仍用 _record_md_sent）
_md_sent_lock = threading.Lock()  # 保留占位，避免其它代码引用报错


def push_c2c_event(record: dict) -> None:
    """bot 收到单聊消息时调用（message_handler），入队供 GUI 轮询。

    任何异常都不外抛，避免影响主事件流。
    """
    try:
        if not isinstance(record, dict) or not record.get("openid"):
            return
        with _C2C_INBOX_LOCK:
            _C2C_INBOX.insert(0, record)
            del _C2C_INBOX[_C2C_MAX_INBOX:]
            _save_c2c_json(_C2C_INBOX_FILE, _C2C_INBOX)
    except Exception as e:
        logger.exception(f"[c2c] push_c2c_event 失败: {e}")


def record_c2c_sent(record: dict) -> None:
    """bot 发出单聊消息后记录，供 GUI「最近发送」列表展示/撤回。"""
    try:
        if not isinstance(record, dict) or not record.get("openid"):
            return
        with _C2C_SENT_LOCK:
            _C2C_SENT.insert(0, record)
            del _C2C_SENT[_C2C_MAX_SENT:]
            _save_c2c_json(_C2C_SENT_FILE, _C2C_SENT)
    except Exception as e:
        logger.exception(f"[c2c] record_c2c_sent 失败: {e}")


def _segments_preview(segments) -> str:
    """把流式消息分段简化成可读预览。"""
    parts = []
    for s in (segments if isinstance(segments, list) else []):
        if isinstance(s, dict):
            parts.append(str(s.get("text") or s.get("content") or s.get("type") or ""))
        else:
            parts.append(str(s))
    return " | ".join(x for x in parts if x)[:120]


# ── 子频道类型 → 显示名（仅取与论坛/搜索相关的核心类型）──
_CHANNEL_TYPE_LABEL = {
    0: "文字", 1: "语音", 2: "直播",
    100: "论坛", 200: "帖子",
    1 << 16: "分组",
}


def _channel_type_name(t) -> str:
    try:
        return _CHANNEL_TYPE_LABEL.get(int(t), f"类型{t}")
    except Exception:
        return "未知类型"


def _api_error_text(r) -> str:
    """从接口返回体提取可读错误信息；无错误返回 ''。

    QQ OpenAPI 成功响应一般不含 code/err_code（或仅业务字段）；
    非 2xx 时 _request 会原样返回错误体，形如
    {'code':..., 'message':...} / {'err_code':..., 'errmsg':...} / {'errcode':...}。
    """
    if not isinstance(r, dict):
        return ""
    code = r.get("code")
    if code is None:
        code = r.get("err_code")
    if code is None:
        code = r.get("errcode")
    if code in (None, 0, "0"):
        return ""
    msg = (r.get("message") or r.get("errmsg") or r.get("msg") or "").strip()
    parts = [msg] if msg else []
    parts.append(f"code={code}")
    if r.get("err_code"):
        parts.append(f"err_code={r.get('err_code')}")
    if r.get("trace_id"):
        parts.append(f"trace={r.get('trace_id')}")
    return "，".join(parts)


def _forum_perm_hint(err: str) -> str:
    """论坛接口常见的「频道/权限不存在」类报错的排查提示。"""
    e = err or ""
    if any(k in e for k in ("频道不存在", "不存在", "11253", "40022001",
                            "无接口访问权限", "无权限")):
        return ("\n\n排查：论坛接口仅【私域机器人】可用；若已在开放平台开通"
                "「论坛管理」，需先把机器人从频道移除、再重新添加才会生效；"
                "且子频道必须是论坛类型（话题/论坛，type=100/200）。")
    return ""


def _ok_or_err(r) -> dict:
    """把 bot_api 返回体统一成 {ok, result} / {ok:False, error}。"""
    err = _api_error_text(r)
    if err:
        return {"ok": False, "error": err + _forum_perm_hint(err)}
    return {"ok": True, "result": r}


def _md_validate_keyboard(raw):
    """校验 GUI 上送 keyboard JSON：None/空 → 不下发；非法 → 返回带 __error 的 dict。

    QQ 官方 keyboard 字段结构（与 markdown 一起下发）：
      {"content": {"rows": [{"buttons": [...]}, ...]}}

    返回：
      - None：不上送（用户没填 / 主动清空）
      - dict（无 __error）：合法 keyboard，透传给 bot_api
      - dict（含 __error）：非法结构，调用方应直接返回错误
    """
    if raw is None:
        return None
    if isinstance(raw, str):
        s = raw.strip()
        if not s:
            return None
        try:
            raw = json.loads(s)
        except Exception as e:
            return {"__error": f"keyboard JSON 解析失败：{e}"}
    if not isinstance(raw, dict):
        return {"__error": "keyboard 必须是对象 {content:{rows:[...]}}"}
    content = raw.get("content") if isinstance(raw.get("content"), dict) else None
    if not content:
        return {"__error": "keyboard 缺少 content 字段"}
    rows = content.get("rows")
    if not isinstance(rows, list) or not rows:
        return {"__error": "keyboard.content.rows 必须是非空数组"}
    total_btns = 0
    for ri, row in enumerate(rows):
        if not isinstance(row, dict):
            return {"__error": f"rows[{ri}] 必须是对象"}
        btns = row.get("buttons")
        if not isinstance(btns, list) or not btns:
            return {"__error": f"rows[{ri}].buttons 必须是非空数组（每行至少 1 个按钮）"}
        for bi, btn in enumerate(btns):
            if not isinstance(btn, dict):
                return {"__error": f"rows[{ri}].buttons[{bi}] 必须是对象"}
            label = (btn.get("render_data") or {}).get("label") if isinstance(btn.get("render_data"), dict) else None
            if not label or not isinstance(label, str):
                return {"__error": f"rows[{ri}].buttons[{bi}].render_data.label 必填"}
            if len(label) > 10:
                return {"__error": f"rows[{ri}].buttons[{bi}].label 超过 10 字符限制（当前 {len(label)}）"}
            action = btn.get("action")
            if not isinstance(action, dict) or action.get("type") not in (0, 1, 2):
                return {"__error": f"rows[{ri}].buttons[{bi}].action.type 必须是 0/1/2"}
            total_btns += 1
    if total_btns > 25:
        return {"__error": f"按钮总数 {total_btns} 超过 25 个上限"}
    return raw


async def _list_forum_threads_impl(channel_id: str, size: int = 20) -> dict:
    """列出指定论坛子频道下的帖子（用 bot_api.get_channel_timeline_feeds）。

    返回结构：
      {
        "ok": True,
        "result": {
            "threads": [
                {"thread_id":"...", "title":"...", "author":"...",
                 "posted_at":1234567890, "summary":"..."},
                ...
            ],
            "total": <int>,
            "channel_id": <str>,
        }
      }
    """
    try:
        resp = await bot_api.get_channel_timeline_feeds(channel_id)
    except Exception as e:
        return {"ok": False, "error": f"获取帖子列表失败: {e}"}

    # 非 2xx 时 _request 返回的是错误体（含 code/message），必须识别，
    # 否则会误把空列表当成功 → GUI 显示「已加载 0 个帖子」。
    err = _api_error_text(resp)
    if err:
        return {"ok": False, "error": err + _forum_perm_hint(err)}

    # v2 列表接口通常返回 {threads:[...]} 或 {items:[...]}，兼容直接数组
    if isinstance(resp, dict):
        items = (resp.get("threads") or resp.get("items")
                 or resp.get("data") or resp.get("feeds") or [])
        if not items and "thread_id" in resp:
            items = [resp]
    elif isinstance(resp, list):
        items = resp
    else:
        items = []

    threads_out = []
    for t in items:
        if not isinstance(t, dict):
            continue
        tid = (t.get("thread_id") or t.get("id")
               or t.get("tid") or "")
        info = t.get("thread_info") or t.get("info") or {}
        if not tid and info.get("thread_id"):
            tid = info.get("thread_id")
        title = (t.get("title") or info.get("title")
                 or (t.get("content") or {}).get("title")
                 or t.get("parsed_title") or "(无标题)")
        # author 可能是 str / dict ({username:.., id:..}) / openid
        raw_author = t.get("author")
        author_name = ""
        if isinstance(raw_author, dict):
            author_name = (raw_author.get("username")
                           or raw_author.get("name")
                           or raw_author.get("nickname")
                           or raw_author.get("id") or "")
        elif isinstance(raw_author, str):
            author_name = raw_author
        author = author_name or t.get("author_id") or info.get("author_id") or ""
        ts = (t.get("posted_at") or t.get("timestamp")
              or t.get("ctime") or t.get("create_time")
              or info.get("ctime"))
        summary = (t.get("summary") or info.get("summary")
                   or (t.get("content") or {}).get("summary") or "")
        threads_out.append({
            "thread_id": str(tid) if tid else "",
            "title": str(title).strip().replace("\n", " ")[:60],
            "author": str(author) or "",
            "posted_at": ts,
            "summary": str(summary).strip().replace("\n", " ")[:80] if summary else "",
        })
    threads_out = [x for x in threads_out if x["thread_id"]]
    return {
        "ok": True,
        "result": {
            "threads": threads_out,
            "total": len(threads_out),
            "channel_id": channel_id,
        },
    }


async def _list_forum_channels_impl() -> dict:
    """遍历 bot 已加入的所有 guild，聚合其下子频道。

    返回结构：
      {
        "guilds":  [{"id": "...", "name": "..."}],
        "channels": [
            {"id":"...", "name":"...", "type":100, "type_name":"论坛",
             "guild_id":"...", "guild_name":"..."},
            ...
        ]
      }
    """
    # 1) 拉 bot 已加入的所有 guild
    try:
        guilds_resp = await bot_api.get_my_join_guild_info()
    except Exception as e:
        return {"ok": False, "error": f"获取频道列表失败: {e}"}
    # 非 2xx 时 get_my_join_guild_info 返回错误体而非抛异常，需识别
    gerr = _api_error_text(guilds_resp)
    if gerr:
        return {"ok": False, "error": f"获取频道列表失败: {gerr}"}
    guilds = []
    if isinstance(guilds_resp, dict):
        # v2 接口通常返回 {guilds:[...]}，也兼容直接数组
        guild_list = guilds_resp.get("guilds") or guilds_resp.get("items") \
                     or guilds_resp.get("data") or []
        if not guild_list and "id" in guilds_resp:
            guild_list = [guilds_resp]
    elif isinstance(guilds_resp, list):
        guild_list = guilds_resp
    else:
        guild_list = []

    channels_out: list = []
    seen_gid: set = set()
    for g in guild_list:
        if not isinstance(g, dict):
            continue
        gid = g.get("id") or g.get("guild_id") or g.get("openid")
        gname = g.get("name") or g.get("guild_name") or "未命名频道"
        if not gid or gid in seen_gid:
            continue
        seen_gid.add(gid)
        guilds.append({"id": gid, "name": gname})

        # 2) 拉该 guild 下的所有 channel
        try:
            ch_resp = await bot_api.get_channels(gid)
        except Exception:
            continue
        ch_list = []
        if isinstance(ch_resp, dict):
            ch_list = ch_resp.get("channels") or ch_resp.get("items") \
                      or ch_resp.get("data") or []
            if not ch_list and "id" in ch_resp:
                ch_list = [ch_resp]
        elif isinstance(ch_resp, list):
            ch_list = ch_resp
        for c in ch_list:
            if not isinstance(c, dict):
                continue
            cid = c.get("id") or c.get("channel_id") or c.get("openid")
            if not cid:
                continue
            cname = c.get("name") or "未命名子频道"
            ctype = c.get("type")
            channels_out.append({
                "id": cid,
                "name": cname,
                "type": ctype,
                "type_name": _channel_type_name(ctype),
                "guild_id": gid,
                "guild_name": gname,
            })

    # 论坛子频道优先置前（type=100/200），方便用户挑选
    channels_out.sort(
        key=lambda x: (0 if x.get("type") in (100, 200) else 1, x.get("guild_name", ""), x.get("name", ""))
    )
    return {
        "ok": True,
        "result": {
            "guilds": guilds,
            "channels": channels_out,
            "total_channels": len(channels_out),
            "total_guilds": len(guilds),
        },
    }


async def _dispatch(op: str, params: dict) -> dict:
    """把论坛操作派发到 bot_api（在 bot 主循环里异步执行）"""
    p = params or {}
    try:
        if op == "list_forum_channels":
            return await _list_forum_channels_impl()
        if op == "list_forum_threads":
            return await _list_forum_threads_impl(p["channel_id"])
        if op == "publish_feed":
            r = await bot_api.publish_feed(
                p["channel_id"], p["title"], p["content"])
            return _ok_or_err(r)
        if op == "essence":
            r = await bot_api.batch_essence(
                p["channel_id"], [p["thread_id"]], is_essence=True)
            return _ok_or_err(r)
        if op == "unessence":
            r = await bot_api.batch_essence(
                p["channel_id"], [p["thread_id"]], is_essence=False)
            return _ok_or_err(r)
        if op == "top":
            r = await bot_api.top_feed_action(
                p["channel_id"], p["thread_id"], is_top=True)
            return _ok_or_err(r)
        if op == "untop":
            r = await bot_api.top_feed_action(
                p["channel_id"], p["thread_id"], is_top=False)
            return _ok_or_err(r)
        if op == "comment":
            r = await bot_api.do_comment(
                p["channel_id"], p["thread_id"], p["content"])
            return _ok_or_err(r)
        if op == "feed_detail":
            r = await bot_api.get_feed_detail(
                p["channel_id"], p["thread_id"])
            return _ok_or_err(r)
        # ── 成员管理 ──────────────────────────────────────
        if op == "list_my_guilds":
            r = await bot_api.get_my_join_guild_info()
            guilds = []
            arr = r.get("guilds") if isinstance(r, dict) else None
            if arr is None and isinstance(r, list):
                arr = r
            if arr is None and isinstance(r, dict):
                arr = r.get("data") or r.get("items") or []
            for g in (arr or []):
                gid = g.get("id") or g.get("guild_id")
                name = g.get("name") or g.get("profile", {}).get("name", "")
                if gid:
                    guilds.append({"guild_id": gid, "name": name})
            return {"ok": True, "result": {"guilds": guilds,
                                           "total": len(guilds)}}
        if op == "list_guild_members":
            r = await bot_api.get_guild_member_list(
                p["guild_id"],
                limit=int(p.get("limit", 100)),
                role_id=p.get("role_id", ""))
            members = (r.get("members") if isinstance(r, dict) else None) \
                or (r.get("data") if isinstance(r, dict) else None) \
                or (r if isinstance(r, list) else [])
            out = []
            for m in members:
                if not isinstance(m, dict):
                    continue
                user = m.get("user") or {}
                nick = (m.get("nick") or m.get("nickname")
                        or user.get("username") or user.get("nick")
                        or user.get("nickname") or "")
                uid = (m.get("user_id") or user.get("id")
                       or user.get("user_id") or user.get("openid") or "")
                roles = m.get("roles") or m.get("role_ids") or []
                out.append({
                    "user_id": str(uid),
                    "nick": str(nick) or "(匿名)",
                    "roles": [str(r) for r in roles],
                })
            return {"ok": True, "result": {
                "members": out,
                "total": len(out),
                "raw": r,
            }}
        if op == "list_guild_roles":
            r = await bot_api.get_guild_role_groups(p["guild_id"])
            roles = (r.get("roles") if isinstance(r, dict) else None) \
                or (r.get("role_groups") if isinstance(r, dict) else None) \
                or (r.get("items") if isinstance(r, dict) else None) \
                or (r if isinstance(r, list) else [])
            out = []
            for role in roles:
                if not isinstance(role, dict):
                    continue
                rid = role.get("id") or role.get("role_id")
                out.append({
                    "role_id": str(rid) if rid else "",
                    "name": role.get("name", ""),
                    "color": role.get("color", 0),
                    "hoist": role.get("hoist", 0),
                    "member_count": role.get("member_count", 0),
                })
            out = [x for x in out if x["role_id"]]
            return {"ok": True, "result": {
                "roles": out, "total": len(out), "raw": r,
            }}
        if op == "kick_member":
            r = await bot_api.kick_guild_member(
                p["guild_id"], p["user_id"])
            return {"ok": True, "result": r}
        if op == "shut_up":
            r = await bot_api.modify_member_shut_up(
                p["guild_id"], p["user_id"],
                int(p.get("duration_seconds", 0)))
            return {"ok": True, "result": r}
        if op == "create_role":
            r = await bot_api.create_guild_role_group(
                p["guild_id"], p["name"],
                color=int(p.get("color", 0)),
                hoist=int(p.get("hoist", 0)))
            return {"ok": True, "result": r}
        if op == "modify_role":
            kw = {}
            if "name" in p and p["name"]:
                kw["name"] = p["name"]
            if "color" in p and p["color"] != "":
                kw["color"] = int(str(p["color"]), 0)
            if "hoist" in p and p["hoist"] != "":
                kw["hoist"] = int(p["hoist"])
            r = await bot_api.modify_guild_role_group(
                p["guild_id"], p["role_id"], **kw)
            return {"ok": True, "result": r}
        if op == "delete_role":
            r = await bot_api.delete_guild_role_group(
                p["guild_id"], p["role_id"])
            return {"ok": True, "result": r}
        if op == "change_role_member":
            r = await bot_api.change_role_member(
                p["guild_id"], p["role_id"],
                p["user_id"], action=p.get("action", "add"))
            return {"ok": True, "result": r}
        if op == "get_user_info":
            r = await bot_api.get_user_info(
                p["guild_id"], p["user_id"])
            return {"ok": True, "result": r}
        # ─── 群聊管理（v2 groups 维度） ───
        if op == "set_group_member_mute":
            r = await bot_api.set_group_member_mute(
                p["group_openid"], p["member_openid"],
                p.get("duration_seconds", "0"))
            return {"ok": True, "result": r}
        if op == "approve_join_request":
            r = await bot_api.approve_join_request(
                p["group_openid"], p["member_openid"],
                op=p.get("approve_op", "approve"),
                join_request_id=p.get("join_request_id", ""),
                reject_reason=p.get("reject_reason", ""),
                add_to_blacklist=p.get("add_to_blacklist", False))
            return {"ok": True, "result": r}
        if op == "list_join_approval_strategies":
            r = await bot_api.list_join_approval_strategies(
                cursor=p.get("cursor", ""),
                limit=int(p.get("limit", 20)))
            return {"ok": True, "result": r}
        if op == "create_join_approval_strategy":
            group_openids = p.get("group_openids") or None
            group_ids = p.get("group_ids") or None
            # 字符串→列表拆分（支持逗号/空白分隔）
            def _split_ids(s):
                if not s or not isinstance(s, str):
                    return None
                items = [x.strip() for x in s.replace(",", " ").split() if x.strip()]
                return items or None
            go = _split_ids(group_openids)
            gi = _split_ids(group_ids)
            if not go and not gi:
                raise ValueError("group_openids 与 group_ids 至少填一个")
            r = await bot_api.create_join_approval_strategy(
                group_openids=go, group_ids=gi,
                is_enable=p.get("is_enable", "on"),
                expire_at=p.get("expire_at", ""),
                remark=p.get("remark", ""))
            return {"ok": True, "result": r}
        if op == "update_join_approval_strategy":
            ga = None
            if p.get("group_action_op") and p.get("group_action_op") in ("add", "del"):
                ga = {"op": p["group_action_op"]}
                ids_str = p.get("group_action_ids", "")
                ids = [x.strip() for x in ids_str.replace(",", " ").split() if x.strip()]
                if ids:
                    if p.get("group_action_type") == "group_ids":
                        ga["group_ids"] = ids
                    else:
                        ga["group_openids"] = ids
            r = await bot_api.update_join_approval_strategy(
                p["strategy_id"],
                is_enable=p.get("is_enable", ""),
                expire_at=p.get("expire_at", ""),
                group_action=ga,
                remark=p.get("remark", ""))
            return {"ok": True, "result": r}
        if op == "delete_join_approval_strategy":
            r = await bot_api.delete_join_approval_strategy(p["strategy_id"])
            return {"ok": True, "result": r}
        if op == "update_join_approval_whitelist":
            users_str = p.get("whitelist_users", "")
            users = [x.strip() for x in users_str.replace(",", " ").split() if x.strip()]
            if not users:
                raise ValueError("whitelist_users 不能为空")
            r = await bot_api.update_join_approval_whitelist(
                p["strategy_id"],
                op=p.get("whitelist_op", "add"),
                whitelist_users=users)
            return {"ok": True, "result": r}
        if op == "get_group_info":
            r = await bot_api.get_group_info(p["group_openid"])
            return {"ok": True, "result": r}
        if op == "get_bot_group_status":
            r = await bot_api.get_bot_group_status(p["group_openid"])
            return {"ok": True, "result": r}
        if op == "list_group_join_requests":
            r = await bot_api.list_group_join_requests(p["group_openid"])
            return {"ok": True, "result": r}
        if op == "get_group_mute_status":
            r = await bot_api.get_group_mute_status(p["group_openid"])
            return {"ok": True, "result": r}
        # ─── 控制面板下拉专用：群/成员 OpenID 自动填充 ───
        if op == "list_cached_groups":
            groups = _group_features.list_cached_groups()
            # 同时带上每个群的可见名（可能为空，仅供 UI 显示）
            items = []
            for g in groups:
                name = ""
                row = _group_features._group_cache.get(g)  # type: ignore[attr-defined]
                if row and row.get("name"):
                    name = row.get("name")
                items.append({"group_openid": g, "name": name})
            return {"ok": True, "result": {"groups": items, "total": len(items)}}
        if op == "list_cached_members":
            members = _group_features.list_cached_members(p["group_openid"])
            return {"ok": True, "result": {
                "group_openid": p["group_openid"],
                "members": members,
                "total": len(members),
            }}
        # ─── 指令面板管理（口令与自定义菜单一致）───────────
        if op == "list_panels":
            r = await bot_api.list_panels(p["scope"])
            return {"ok": True, "result": r}
        if op == "create_panel":
            r = await bot_api.create_panel(p["scope"], p["panel"])
            return {"ok": True, "result": r}
        if op == "update_panel":
            r = await bot_api.update_panel(p["panel_id"], p["panel"])
            return {"ok": True, "result": r}
        if op == "delete_panel":
            r = await bot_api.delete_panel(p["panel_id"])
            return {"ok": True, "result": r}
        if op == "get_panel":
            r = await bot_api.get_panel(p["panel_id"])
            return {"ok": True, "result": r}
        if op == "update_panel_target":
            r = await bot_api.update_panel_target(
                p["panel_id"],
                user_openids=p.get("user_openids"),
                group_openids=p.get("group_openids"),
            )
            return {"ok": True, "result": r}
        # ─── 自定义菜单（v2 /v2/menu）────────────────
        if op == "get_custom_menu":
            r = await bot_api.get_custom_menu()
            return {"ok": True, "result": r}
        if op == "set_custom_menu":
            items = p["items"]
            if isinstance(items, str):
                # GUI 传过来的可能是 JSON 字符串
                import json as _json
                items = _json.loads(items)
            r = await bot_api.set_custom_menu(items)
            return {"ok": True, "result": r}
        if op == "clear_custom_menu":
            r = await bot_api.clear_custom_menu()
            return {"ok": True, "result": r}
        # ─── 分享链接（v2_generate_url_link）─────────────
        if op == "generate_url_link":
            r = await bot_api.generate_url_link(
                callback_data=p.get("callback_data", ""),
                url_link=p.get("url_link", ""))
            return {"ok": True, "result": r}
        # ─── 富媒体文件上传 ─────────────────────────────
        if op == "upload_user_file":
            r = await bot_api.upload_file(
                openid=p["openid"],
                file_type=int(p["file_type"]),
                url=p.get("url"),
                srv_send_msg=p.get("srv_send_msg", False),
                file_name=p.get("file_name"),
                upload_id=p.get("upload_id"),
            )
            return {"ok": True, "result": r}
        if op == "upload_group_file":
            r = await bot_api.upload_group_file(
                group_openid=p["group_openid"],
                file_type=int(p["file_type"]),
                url=p.get("url"),
                srv_send_msg=p.get("srv_send_msg", False),
                file_name=p.get("file_name"),
                upload_id=p.get("upload_id"),
            )
            return {"ok": True, "result": r}
        if op == "upload_prepare":
            scope = p.get("scope", "user")
            r = await bot_api.upload_prepare(
                target_id=p["target_id"],
                file_type=int(p["file_type"]),
                file_size=int(p["file_size"]),
                file_name=p["file_name"],
                md5=p["md5"], sha1=p["sha1"], md5_10m=p["md5_10m"],
                scope=scope,
            )
            return {"ok": True, "result": r}
        if op == "upload_part_finish":
            scope = p.get("scope", "user")
            r = await bot_api.upload_part_finish(
                target_id=p["target_id"],
                upload_id=p["upload_id"],
                part_index=int(p["part_index"]),
                block_size=int(p["block_size"]),
                md5=p["md5"], scope=scope,
            )
            return {"ok": True, "result": r}
        if op == "send_media_message":
            scope = p["scope"]
            target_id = p["target_id"]
            file_info = p["file_info"]
            if scope == "group":
                r = await bot_api.send_group_message(
                    group_openid=target_id, msg_type=7,
                    media={"file_info": file_info})
            else:
                r = await bot_api.send_c2c_message(
                    openid=target_id, msg_type=7,
                    media={"file_info": file_info})
            return {"ok": True, "result": r}
        if op == "chunked_upload":
            scope = p.get("scope", "user")
            target_id = p["target_id"]
            file_path = p["file_path"]
            file_type = int(p["file_type"])
            srv_send_msg = p.get("srv_send_msg", False)
            r = await bot_api.chunked_upload(
                target_id=target_id, file_path=file_path,
                file_type=file_type, scope=scope,
                srv_send_msg=srv_send_msg,
            )
            return {"ok": True, "result": r}
        # ─── 单聊（C2C）控制面板 ────────────────────────
        if op == "c2c_send":
            msg_type = int(p["msg_type"]) if str(p.get("msg_type", "")).isdigit() and p.get("msg_type") else None
            markdown = None
            if p.get("markdown"):
                if isinstance(p["markdown"], str):
                    try:
                        markdown = json.loads(p["markdown"])
                    except Exception:
                        return {"ok": False, "error": "markdown 参数不是合法 JSON"}
                else:
                    markdown = p["markdown"]
            r = await bot_api.send_c2c_message(
                openid=p["openid"],
                content=p.get("content", ""),
                msg_id=p.get("reply_msg_id") or p.get("msg_id") or None,
                msg_type=msg_type,
                markdown=markdown,
                client_msg_id=p.get("client_msg_id") or None,
            )
            out = _ok_or_err(r)
            if out.get("ok"):
                sent_id = ""
                if isinstance(r, dict):
                    sent_id = str(r.get("id") or r.get("msg_id") or "")
                record_c2c_sent({
                    "ts": time.time(),
                    "openid": p["openid"],
                    "msg_id": sent_id,
                    "msg_type": msg_type or (2 if markdown else 0),
                    "content": p.get("content", "")[:200],
                    "ok": True,
                })
            return out
        if op == "c2c_recall":
            r = await bot_api.recall_c2c_message(p["openid"], p["msg_id"])
            out = _ok_or_err(r)
            if out.get("ok"):
                with _C2C_SENT_LOCK:
                    for rec in _C2C_SENT:
                        if rec.get("msg_id") == p["msg_id"]:
                            rec["recalled"] = True
                            break
            return out

        # ─── Markdown 消息（控制面板服务应用页）──────────────
        # QQ Bot v2 没有「编辑消息」接口，官方仅支持发送 + 撤回。
        # 「编辑」用「撤回原消息 + 重发新内容」实现等价效果（2 分钟内可撤回）。
        if op == "list_md_sent":
            # md_history.list_md_sent 已返回深拷贝并补 scope 默认值
            records = _list_md_sent()
            return {"ok": True, "result": {"records": records, "total": len(records)}}

        if op == "list_send_targets":
            # 供 Markdown 消息面板「刷新显示」：汇总可发送目标
            import src.modules.group_features as _gf
            sent_c2c: set[str] = set()
            sent_group: set[str] = set()
            for r in _list_md_sent():
                tid = (r.get("target_id") or "").strip()
                if not tid:
                    continue
                if (r.get("scope") or "c2c") == "group":
                    sent_group.add(tid)
                else:
                    sent_c2c.add(tid)
            # 已启用群发群
            try:
                from src.modules.community_features import _load_broadcast_groups
                bg = _load_broadcast_groups() or {}
            except Exception:
                bg = {}
            broadcast_enabled = sorted(
                g for g, info in bg.items()
                if isinstance(info, dict) and info.get("enabled", True)
            )
            # 所有已知群：广播注册表 + group_features 缓存
            all_groups = set(bg.keys())
            try:
                all_groups.update(_gf.list_cached_groups())
            except Exception:
                pass
            # 关注/交互过的用户：收件箱 + 已发记录
            followed: set[str] = set()
            with _C2C_INBOX_LOCK:
                for rec in _C2C_INBOX:
                    oid = (rec.get("openid") or "").strip()
                    if oid:
                        followed.add(oid)
            with _C2C_SENT_LOCK:
                for rec in _C2C_SENT:
                    oid = (rec.get("openid") or "").strip()
                    if oid:
                        followed.add(oid)
            return {
                "ok": True,
                "result": {
                    "sent_c2c": sorted(sent_c2c),
                    "sent_group": sorted(sent_group),
                    "broadcast_enabled": broadcast_enabled,
                    "all_groups": sorted(all_groups),
                    "followed_users": sorted(followed),
                },
            }

        # ─── Markdown 口令回复模板（控制面板「口令回复编辑器」）───
        if op == "md_template_list":
            try:
                return {"ok": True, "result": _md_template.list_templates()}
            except Exception as e:
                return {"ok": False, "error": f"读取模板失败：{e}"}

        if op == "md_template_known_slots":
            try:
                return {"ok": True, "result": _md_template.known_slots()}
            except Exception as e:
                return {"ok": False, "error": f"读取 slot 列表失败：{e}"}

        if op == "md_template_get":
            slot = p.get("slot", "").strip()
            if not slot:
                return {"ok": False, "error": "slot 不能为空"}
            try:
                tpl = _md_template.get_template(slot)
                return {"ok": True, "result": tpl or None}
            except Exception as e:
                return {"ok": False, "error": f"读取模板失败：{e}"}

        if op == "md_template_get_default":
            slot = p.get("slot", "").strip()
            if not slot:
                return {"ok": False, "error": "slot 不能为空"}
            try:
                tpl = _md_template.get_default_template(slot)
                return {"ok": True, "result": tpl or None}
            except Exception as e:
                return {"ok": False, "error": f"读取默认模板失败：{e}"}

        if op == "md_template_save":
            slot = p.get("slot", "").strip()
            content = p.get("content", "")
            keyboard = p.get("keyboard")
            if not slot:
                return {"ok": False, "error": "slot 不能为空"}
            try:
                _md_template.save_template(slot, content, keyboard)
                return {"ok": True, "result": {"slot": slot}}
            except Exception as e:
                return {"ok": False, "error": f"保存模板失败：{e}"}

        if op == "md_template_delete":
            slot = p.get("slot", "").strip()
            if not slot:
                return {"ok": False, "error": "slot 不能为空"}
            try:
                ok = _md_template.delete_template(slot)
                return {"ok": ok, "result": {"deleted": ok}}
            except Exception as e:
                return {"ok": False, "error": f"删除模板失败：{e}"}

        # ─── 群成员进出事件（控制面板服务应用页「群友进出通知」）───
        if op == "list_group_events":
            try:
                records = _group_events.list_group_events(limit=100)
                return {"ok": True, "result": {"records": records, "total": len(records)}}
            except Exception as e:
                return {"ok": False, "error": f"读取群事件失败：{e}"}

        # ─── v32 退群信息管理（群管页「📜 退群记录」列表/编辑/删除）───
        if op == "list_leave_records":
            try:
                from src.modules.group_leave import LeaveStore
                group_openid = p.get("group_openid") or None
                try:
                    limit = int(p.get("limit", 200))
                except (TypeError, ValueError):
                    limit = 200
                records = LeaveStore.list(group_openid=group_openid, limit=limit)
                return {"ok": True, "result": {"records": records, "total": len(records)}}
            except Exception as e:
                return {"ok": False, "error": f"读取退群记录失败：{e}"}

        if op == "get_leave_record":
            try:
                from src.modules.group_leave import LeaveStore
                event_id = p.get("event_id", "")
                rec = LeaveStore.get(event_id)
                if rec is None:
                    return {"ok": False, "error": f"未找到 event_id={event_id}"}
                return {"ok": True, "result": rec}
            except Exception as e:
                return {"ok": False, "error": f"查询退群记录失败：{e}"}

        if op == "update_leave_record":
            try:
                from src.modules.group_leave import LeaveStore
                event_id = p.get("event_id", "")
                fields = p.get("fields") or {}
                if not isinstance(fields, dict):
                    return {"ok": False, "error": "fields 必须是 dict"}
                result = LeaveStore.update(event_id, fields)
                if not result.get("ok"):
                    return result
                return {"ok": True, "result": result.get("event")}
            except Exception as e:
                return {"ok": False, "error": f"更新退群记录失败：{e}"}

        if op == "delete_leave_record":
            try:
                from src.modules.group_leave import LeaveStore
                event_id = p.get("event_id", "")
                return LeaveStore.delete(event_id)
            except Exception as e:
                return {"ok": False, "error": f"删除退群记录失败：{e}"}

        # ─── v33 进群欢迎词「群级配置」（群管页「🎉 进群欢迎词」列表/编辑/删除）───
        if op == "list_welcome_configs":
            try:
                from src.modules.group_welcome import WelcomeStore
                try:
                    limit = int(p.get("limit", 200))
                except (TypeError, ValueError):
                    limit = 200
                records = WelcomeStore.list(limit=limit)
                return {"ok": True, "result": {"records": records, "total": len(records)}}
            except Exception as e:
                return {"ok": False, "error": f"读取欢迎词配置失败：{e}"}

        if op == "get_welcome_config":
            try:
                from src.modules.group_welcome import WelcomeStore
                group_openid = p.get("group_openid", "")
                rec = WelcomeStore.get(group_openid)
                if rec is None:
                    return {"ok": False, "error": f"未找到 group_openid={group_openid}"}
                return {"ok": True, "result": rec}
            except Exception as e:
                return {"ok": False, "error": f"查询欢迎词配置失败：{e}"}

        if op == "update_welcome_config":
            try:
                from src.modules.group_welcome import WelcomeStore
                group_openid = p.get("group_openid", "")
                fields = p.get("fields") or {}
                if not isinstance(fields, dict):
                    return {"ok": False, "error": "fields 必须是 dict"}
                result = WelcomeStore.update(group_openid, fields)
                if not result.get("ok"):
                    return result
                return {"ok": True, "result": result.get("config")}
            except Exception as e:
                return {"ok": False, "error": f"更新欢迎词配置失败：{e}"}

        if op == "delete_welcome_config":
            try:
                from src.modules.group_welcome import WelcomeStore
                group_openid = p.get("group_openid", "")
                return WelcomeStore.delete(group_openid)
            except Exception as e:
                return {"ok": False, "error": f"删除欢迎词配置失败：{e}"}

        # v41: 预览欢迎词 keyboard 拼装（不真正发送，纯决策展示）
        # 与菜单/养护/口令同 schema 输出；让 GUI 表单「🔬 预览拼装」按钮能看见
        if op == "preview_welcome_keyboard":
            try:
                cfg = p.get("config")
                if cfg is not None and not isinstance(cfg, dict):
                    return {"__error": "config 必须是 dict 或 None"}
                # 调与 bot 端同一份决策函数（避免两端代码漂移）
                # 注意：_group_features 已在文件顶部 import 过
                # 但 _resolve_welcome_keyboard 是下划线前缀 → 显式 import 以保兼容
                from src.modules.group_features import _resolve_welcome_keyboard
                resolution = _resolve_welcome_keyboard(cfg)
                return resolution
            except Exception as e:
                return {"__error": f"预览拼装失败：{e}"}

        # v41: 测试发送欢迎词（用传入 config 渲染模板，真实 send 到 group_openid）
        # 用 _resolve_welcome_keyboard 决策 → 拿到 keyboard，构造 markdown + send
        if op == "test_send_welcome":
            try:
                from src.modules.group_features import (
                    _resolve_welcome_keyboard,
                    _render_welcome_template,
                )
                from src.modules.group_welcome import DEFAULT_TEMPLATE
                group_openid = p.get("group_openid", "")
                cfg = p.get("config")
                if not group_openid:
                    return {"ok": False, "error": "group_openid 不能为空"}
                if cfg is not None and not isinstance(cfg, dict):
                    return {"ok": False, "error": "config 必须是 dict 或 None"}

                enabled = bool(cfg.get("enabled", True)) if cfg else True
                if not enabled:
                    return {"ok": False, "error": "config.enabled=False，跳过"}

                tpl = (cfg.get("message_template") if cfg else None) or DEFAULT_TEMPLATE
                rendered = _render_welcome_template(tpl, {
                    "nickname": "主人（测试）",
                    "group_name": "测试群",
                    "join_time": "",
                    "operator": "",
                    "event_time": "",
                    "member_count": "",
                })
                keyboard = _resolve_welcome_keyboard(cfg)["keyboard"]

                result = await bot_api.send_group_message(
                    group_openid,
                    content="",
                    markdown={"content": rendered},
                    keyboard=keyboard,
                    client_msg_id=str(uuid.uuid4()),
                )
                err = _api_error_text(result)
                if err:
                    return {"ok": False, "error": err}
                return {"ok": True, "result": result}
            except Exception as e:
                return {"ok": False, "error": f"测试发送失败：{e}"}

        # ─── v35 群注册表（群管页「🎉 进群欢迎词」主数据源）───
        if op == "list_known_groups":
            try:
                from src.modules.group_registry import GroupRegistry
                try:
                    limit = int(p.get("limit", 500))
                except (TypeError, ValueError):
                    limit = 500
                order_by = p.get("order_by", "last_active")
                # 返回每群都叠加 WelcomeStore 的配置状态（enabled=True/False/None）
                from src.modules.group_welcome import WelcomeStore
                rows = GroupRegistry.list_all(limit=limit, order_by=order_by)
                for r in rows:
                    gid = r.get("group_openid", "")
                    cfg = WelcomeStore.get(gid)
                    if cfg is None:
                        r["config_state"] = "missing"  # 未配置
                    else:
                        r["config_state"] = "enabled" if cfg.get("enabled", True) else "disabled"
                        # 顺手把模板前 30 字带出来，列表展示用
                        tpl = (cfg.get("message_template") or "").strip()
                        r["config_template_preview"] = (
                            tpl[:30] + "…" if len(tpl) > 30 else tpl
                        )
                    r["has_custom_buttons"] = bool(cfg and cfg.get("welcome_buttons"))
                return {"ok": True, "result": {"records": rows, "total": len(rows)}}
            except Exception as e:
                return {"ok": False, "error": f"读取群注册表失败：{e}"}

        if op == "get_known_group":
            try:
                from src.modules.group_registry import GroupRegistry
                group_openid = p.get("group_openid", "")
                rec = GroupRegistry.get(group_openid)
                if rec is None:
                    return {"ok": False, "error": f"未找到 group_openid={group_openid}"}
                return {"ok": True, "result": rec}
            except Exception as e:
                return {"ok": False, "error": f"查询群注册表失败：{e}"}

        # ─── v42 退群提示词「群级配置」（群管页「👋 退群提示词」主数据源）───
        if op == "list_known_groups_leave":
            try:
                from src.modules.group_registry import GroupRegistry
                try:
                    limit = int(p.get("limit", 500))
                except (TypeError, ValueError):
                    limit = 500
                order_by = p.get("order_by", "last_active")
                # 返回每群都叠加 LeaveConfigStore 的配置状态（enabled=True/False/None）
                from src.modules.group_leave_config import LeaveConfigStore
                rows = GroupRegistry.list_all(limit=limit, order_by=order_by)
                for r in rows:
                    gid = r.get("group_openid", "")
                    cfg = LeaveConfigStore.get(gid)
                    if cfg is None:
                        r["config_state"] = "missing"  # 未配置
                    else:
                        r["config_state"] = "enabled" if cfg.get("enabled", True) else "disabled"
                        # 顺手把模板前 30 字带出来，列表展示用
                        tpl = (cfg.get("message_template") or "").strip()
                        r["config_template_preview"] = (
                            tpl[:30] + "…" if len(tpl) > 30 else tpl
                        )
                    r["has_custom_buttons"] = bool(cfg and cfg.get("leave_buttons"))
                return {"ok": True, "result": {"records": rows, "total": len(rows)}}
            except Exception as e:
                return {"ok": False, "error": f"读取退群提示词配置列表失败：{e}"}

        if op == "get_leave_config":
            try:
                from src.modules.group_leave_config import LeaveConfigStore
                group_openid = p.get("group_openid", "")
                rec = LeaveConfigStore.get(group_openid)
                if rec is None:
                    return {"ok": False, "error": f"未找到 group_openid={group_openid}"}
                return {"ok": True, "result": rec}
            except Exception as e:
                return {"ok": False, "error": f"查询退群提示词配置失败：{e}"}

        if op == "update_leave_config":
            try:
                from src.modules.group_leave_config import LeaveConfigStore
                group_openid = p.get("group_openid", "")
                fields = p.get("fields") or {}
                if not isinstance(fields, dict):
                    return {"ok": False, "error": "fields 必须是 dict"}
                result = LeaveConfigStore.update(group_openid, fields)
                if not result.get("ok"):
                    return result
                return {"ok": True, "result": result.get("config")}
            except Exception as e:
                return {"ok": False, "error": f"更新退群提示词配置失败：{e}"}

        if op == "delete_leave_config":
            try:
                from src.modules.group_leave_config import LeaveConfigStore
                group_openid = p.get("group_openid", "")
                return LeaveConfigStore.delete(group_openid)
            except Exception as e:
                return {"ok": False, "error": f"删除退群提示词配置失败：{e}"}

        # v42: 预览退群提示词 keyboard 拼装（不真正发送，纯决策展示）
        if op == "preview_leave_keyboard":
            try:
                cfg = p.get("config")
                if cfg is not None and not isinstance(cfg, dict):
                    return {"__error": "config 必须是 dict 或 None"}
                from src.modules.group_features import _resolve_leave_keyboard
                resolution = _resolve_leave_keyboard(cfg)
                return resolution
            except Exception as e:
                return {"__error": f"预览拼装失败：{e}"}

        # v42: 测试发送退群提示词（用传入 config 渲染模板，真实 send 到 group_openid）
        if op == "test_send_leave":
            try:
                from src.modules.group_features import (
                    _resolve_leave_keyboard,
                    _render_leave_template,
                )
                from src.modules.group_leave_config import DEFAULT_TEMPLATE
                group_openid = p.get("group_openid", "")
                cfg = p.get("config")
                if not group_openid:
                    return {"ok": False, "error": "group_openid 不能为空"}
                if cfg is not None and not isinstance(cfg, dict):
                    return {"ok": False, "error": "config 必须是 dict 或 None"}
                # 决策
                kb_res = _resolve_leave_keyboard(cfg)
                # 渲染模板（用 bot 端同一份渲染函数，保证占位符一致）
                tpl = (cfg or {}).get("message_template") or DEFAULT_TEMPLATE
                tpl_vars = {
                    "member": "测试成员",
                    "nickname": "测试成员",
                    "group": "测试群",
                    "group_name": "测试群",
                    "leave_kind": "主动退群",
                    "operator": "",
                    "leave_time": "刚才",
                    "event_time": "刚才",
                    "member_count": "99 人",
                }
                rendered = _render_leave_template(tpl, tpl_vars)
                # 真发
                result = await bot_api.send_group_message(
                    group_openid,
                    content="",
                    markdown={"content": rendered},
                    keyboard=kb_res["keyboard"],
                    client_msg_id=str(uuid.uuid4()),
                )
                ok = _is_send_success(result)
                return {
                    "ok": ok,
                    "result": {
                        "source": kb_res["source"],
                        "reason": kb_res["reason"],
                        "buttons_count": kb_res["buttons_count"],
                        "rendered": rendered,
                        "send_result": result,
                    },
                    "error": (None if ok else (result.get("msg") or result.get("message") or "send failed")),
                }
            except Exception as e:
                return {"ok": False, "error": f"测试发送退群提示失败：{e}"}

        if op == "md_send":
            scope = p.get("scope", "c2c")
            target_id = p.get("target_id", "").strip()
            content = p.get("content", "")
            keyboard = _md_validate_keyboard(p.get("keyboard"))
            if isinstance(keyboard, dict) and keyboard.get("__error"):
                return {"ok": False, "error": keyboard["__error"]}
            markdown = {"content": content}
            if not target_id:
                return {"ok": False, "error": "target_id 不能为空（单聊填 openid / 群填 group_openid）"}
            if scope == "group":
                r = await bot_api.send_group_message(
                    group_openid=target_id, markdown=markdown,
                    keyboard=keyboard or None)
                # 群消息也记录已发，便于 GUI 侧「编辑」时拿到 msg_id
                out = _ok_or_err(r)
                if out.get("ok") and isinstance(r, dict):
                    _record_md_sent("group", target_id, str(r.get("id") or r.get("msg_id") or ""), content)
                return out
            # 默认单聊
            r = await bot_api.send_c2c_message(
                openid=target_id, content="", markdown=markdown,
                keyboard=keyboard or None)
            out = _ok_or_err(r)
            if out.get("ok") and isinstance(r, dict):
                sent_id = str(r.get("id") or r.get("msg_id") or "")
                record_c2c_sent({
                    "ts": time.time(),
                    "openid": target_id,
                    "msg_id": sent_id,
                    "msg_type": 2,
                    "content": content[:200],
                    "ok": True,
                })
                _record_md_sent("c2c", target_id, sent_id, content)
            return out

        if op == "md_edit":
            # 编辑 = 撤回旧消息 + 重发新内容（QQ v2 无 PATCH 编辑接口）
            scope = p.get("scope", "c2c")
            target_id = p.get("target_id", "").strip()
            msg_id = p.get("msg_id", "").strip()
            content = p.get("content", "")
            keyboard = _md_validate_keyboard(p.get("keyboard"))
            if isinstance(keyboard, dict) and keyboard.get("__error"):
                return {"ok": False, "error": keyboard["__error"]}
            if not target_id or not msg_id:
                return {"ok": False, "error": "编辑需提供 target_id 与 msg_id（先发送一条再编辑）"}
            # 1) 撤回原消息
            if scope == "group":
                r_recall = await bot_api.recall_group_message(target_id, msg_id)
            else:
                r_recall = await bot_api.recall_c2c_message(target_id, msg_id)
            recall_out = _ok_or_err(r_recall)
            if not recall_out.get("ok"):
                return {"ok": False,
                        "error": f"撤回原消息失败（可能已超 2 分钟）：{recall_out.get('error','')}"}
            # 2) 重发新内容
            markdown = {"content": content}
            if scope == "group":
                r = await bot_api.send_group_message(
                    group_openid=target_id, markdown=markdown,
                    keyboard=keyboard or None)
            else:
                r = await bot_api.send_c2c_message(
                    openid=target_id, content="", markdown=markdown,
                    keyboard=keyboard or None)
            out = _ok_or_err(r)
            if out.get("ok") and isinstance(r, dict):
                new_id = str(r.get("id") or r.get("msg_id") or "")
                if scope == "group":
                    _record_md_sent("group", target_id, new_id, content)
                else:
                    record_c2c_sent({
                        "ts": time.time(),
                        "openid": target_id,
                        "msg_id": new_id,
                        "msg_type": 2,
                        "content": content[:200],
                        "ok": True,
                    })
                    _record_md_sent("c2c", target_id, new_id, content)
                out["new_msg_id"] = new_id
            return out

        if op == "md_broadcast":
            # 遍历已注册群发群组（data/community/broadcast_groups.json）群发 Markdown
            content = p.get("content", "")
            keyboard = _md_validate_keyboard(p.get("keyboard"))
            if isinstance(keyboard, dict) and keyboard.get("__error"):
                return {"ok": False, "error": keyboard["__error"]}
            if not content.strip():
                return {"ok": False, "error": "群发内容不能为空"}
            markdown = {"content": content}
            try:
                from src.modules.community_features import _load_broadcast_groups
                groups = _load_broadcast_groups() or {}
            except Exception as e:
                return {"ok": False, "error": f"读取群发群组失败：{e}"}
            enabled = [g for g in groups.values()
                       if isinstance(g, dict) and g.get("enabled", True)]
            if not enabled:
                return {"ok": False, "error": "没有已启用群发的群组（先用 /群发 在群里开启）"}
            sent, failed = [], []
            for g in enabled:
                gid = g.get("group_openid") or g.get("group_id") or ""
                if not gid:
                    continue
                try:
                    r = await bot_api.send_group_message(
                        group_openid=gid, markdown=markdown,
                        keyboard=keyboard or None)
                    if _ok_or_err(r).get("ok"):
                        sent.append(gid)
                        _record_md_sent("group", gid, str((r or {}).get("id") or (r or {}).get("msg_id") or ""), content)
                    else:
                        failed.append(gid)
                except Exception as e:
                    failed.append(f"{gid}:{e}")
            return {"ok": True,
                    "result": {"sent": sent, "failed": failed, "total": len(enabled)}}
        if op == "c2c_stream":
            content_type = p.get("content_type") or "text"
            segments = p.get("segments") or p.get("content") or ""
            if isinstance(segments, str):
                # bot_api 内部按字符串列表逐片 append；按行拆分获得自然分片
                segs = [x.strip() for x in segments.splitlines() if x.strip()]
                segments = segs or [segments]
            msg_id = p.get("msg_id") or ""
            event_id = p.get("event_id") or ""
            if not msg_id and not event_id:
                # 流式接口为被动回复语义（msg_id/event_id 二选一），主动调用不带会
                # 触发平台 50015001「系统繁忙」：自动带该用户最近收到消息的 msg_id
                with _C2C_INBOX_LOCK:
                    for rec in _C2C_INBOX:
                        if rec.get("openid") == p["openid"] and rec.get("msg_id"):
                            msg_id = rec["msg_id"]
                            break
            if not msg_id and not event_id:
                return {"ok": False, "error": "流式发送需被动回复上下文：请先从收件箱选中该用户消息，或等收到对方消息后再试"}
            r = await bot_api.send_c2c_stream_message(
                openid=p["openid"],
                content_type=content_type,
                segments=segments,
                msg_id=msg_id or None,
                event_id=event_id or None,
                # 平台按 msg_seq 去重：缺省时自动生成唯一序号（固定 1 会二次发送撞 40054005）
                msg_seq=int(p.get("msg_seq") or 0) or _next_c2c_msg_seq(),
                is_wakeup=bool(p.get("is_wakeup")),
            )
            out = _ok_or_err(r)
            if out.get("ok"):
                sent_id = ""
                if isinstance(r, dict):
                    sent_id = str(r.get("stream_msg_id") or r.get("id") or r.get("msg_id") or "")
                record_c2c_sent({
                    "ts": time.time(),
                    "openid": p["openid"],
                    "msg_id": sent_id,
                    "msg_type": -1,
                    "content": f"[流式 {content_type}] {_segments_preview(segments)}",
                    "ok": True,
                })
            return out
        if op == "c2c_inbox_poll":
            with _C2C_INBOX_LOCK:
                items = list(_C2C_INBOX)
            return {"ok": True, "result": {"items": items, "total": len(items)}}
        if op == "c2c_sent_list":
            with _C2C_SENT_LOCK:
                items = list(_C2C_SENT)
            return {"ok": True, "result": {"items": items, "total": len(items)}}
        if op == "c2c_clear_inbox":
            with _C2C_INBOX_LOCK:
                _C2C_INBOX.clear()
                _save_c2c_json(_C2C_INBOX_FILE, _C2C_INBOX)
            return {"ok": True, "result": {"cleared": True}}
    except Exception as e:
        return {"ok": False, "error": f"{type(e).__name__}: {e}"}
    # ─── 模块开关（服务应用页控制面板）───
    if op == "get_modules_status":
        return {"ok": True, "result": config.modules_status()}
    if op == "reload_modules":
        # 重新加载配置（含 modules_override.yaml 覆盖层）→ 按开关重建命令表
        config.load()
        router.apply_module_gates()
        return {"ok": True, "result": config.modules_status()}
    if op == "set_module":
        mod = (params or {}).get("module")
        en = (params or {}).get("enabled")
        if not mod or mod not in MODULE_ORDER:
            return {"ok": False, "error": f"未知模块: {mod}"}
        if mod == "core":
            return {"ok": False, "error": "core 模块始终启用，不可关闭"}
        config.set_module_enabled(mod, bool(en))
        config.load()  # 重读覆盖层，保证 _config 与文件一致
        router.apply_module_gates()
        return {"ok": True, "result": config.modules_status(),
                "message": f"模块 {mod} 已{'启用' if en else '停用'}"}
    if op == "reset_modules":
        config.reset_module_overrides()
        config.load()
        router.apply_module_gates()
        return {"ok": True, "result": config.modules_status(),
                "message": "已恢复默认（全部模块启用）"}
    if op == "list_module_commands":
        mod = p["module"]
        if mod not in MODULE_ORDER:
            return {"ok": False, "error": f"未知模块: {mod}"}
        items = router.list_module_commands(mod)
        return {"ok": True,
                "result": {"module": mod, "commands": items, "total": len(items)}}
    # ─── 插件中心（统一内置模块 + 第三方插件）───
    if op == "list_plugins":
        return {"ok": True, "result": _collect_plugins()}
    if op == "reload_plugins":
        # 重新扫描 plugins/ 并热加载（含大模型自动解析元信息），再通知 GUI 刷新
        try:
            from src.modules.third_party_loader import load_third_party_plugins
            load_third_party_plugins()
            notify_gui_reload_plugins()
        except Exception as e:
            logger.warning(f"[插件] 手动刷新失败：{e}")
        return {"ok": True, "result": _collect_plugins()}
    if op == "export_plugins":
        try:
            plugin_ids = params.get("plugin_ids", [])
            output_dir = params.get("output_dir")
            if not plugin_ids or not output_dir:
                return {"ok": False, "error": "plugin_ids 和 output_dir 不能为空"}
            from src.modules.third_party_loader import export_plugins_package
            zip_path = export_plugins_package(plugin_ids, output_dir)
            return {"ok": True, "result": {"zip_path": str(zip_path)}}
        except Exception as e:
            return {"ok": False, "error": f"导出失败：{e}"}
    if op == "import_plugin_zip":
        try:
            zip_path = params.get("zip_path")
            if not zip_path:
                return {"ok": False, "error": "zip_path 不能为空"}
            from src.modules.third_party_loader import import_plugin_from_zip
            res = import_plugin_from_zip(zip_path)
            notify_gui_reload_plugins()
            return {"ok": res["ok"], "result": res}
        except Exception as e:
            return {"ok": False, "error": f"导入失败：{e}"}
    return {"ok": False, "error": f"未知操作: {op}"}


def _collect_plugins() -> dict:
    """汇总所有插件（内置模块 + 第三方插件）的状态与 manifest 元信息。"""
    try:
        from src.modules.plugin_registry import plugin_summary
        return {"plugins": plugin_summary(), "total": 0, "error": ""}
    except Exception as e:
        return {"plugins": [], "total": 0, "error": str(e)}


def _safe_str(e) -> str:
    return str(e)[:300]


class _Handler(BaseHTTPRequestHandler):
    def _send(self, code: int, obj: dict):
        data = json.dumps(obj, ensure_ascii=False, default=str).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        # 1) 仅允许本机
        if self.client_address[0] != "127.0.0.1":
            self._send(403, {"ok": False, "error": "仅允许本机访问（127.0.0.1）"})
            return
        # 2) 路径校验
        if self.path.split("?")[0].rstrip("/") != "/api/gui/command":
            self._send(404, {"ok": False, "error": "not found"})
            return
        # 3) token 校验
        if self.headers.get("X-Gui-Token", "") != _token:
            self._send(401, {"ok": False, "error": "token 校验失败"})
            return
        # 4) 解析请求体
        try:
            length = int(self.headers.get("Content-Length", 0) or 0)
            raw = self.rfile.read(length) if length else b"{}"
            body = json.loads(raw or b"{}")
        except Exception as e:
            self._send(400, {"ok": False, "error": f"请求体解析失败: {e}"})
            return
        op = body.get("op")
        params = body.get("params", {})
        if op not in _OPS:
            self._send(400, {"ok": False, "error": f"不支持的操作: {op}"})
            return
        missing = [k for k in _OPS[op] if k not in (params or {})]
        if missing:
            self._send(400, {"ok": False, "error": f"缺少参数: {missing}"})
            return
        # 5) 派发到 bot 主循环执行
        try:
            fut = asyncio.run_coroutine_threadsafe(
                _dispatch(op, params), _loop)
            res = fut.result(timeout=25)
            self._send(200, res)
        except Exception as e:
            self._send(500, {"ok": False, "error": f"执行异常: {_safe_str(e)}"})

    def log_message(self, *args):
        # 静默访问日志，避免刷屏
        pass


def start_gui_bridge(loop) -> ThreadingHTTPServer:
    """在指定事件循环上启动本地管理端点（后台线程）。

    :param loop: bot 的 asyncio 事件循环（用于 run_coroutine_threadsafe）
    """
    global _loop, _token
    _loop = loop
    _token = uuid.uuid4().hex
    os.makedirs(os.path.dirname(_TOKEN_FILE), exist_ok=True)
    with open(_TOKEN_FILE, "w", encoding="utf-8") as f:
        f.write(_token)

    server = ThreadingHTTPServer(("127.0.0.1", GUI_BRIDGE_PORT), _Handler)
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    logger.info(
        f"[GUI桥] 本地管理端点已启动 http://127.0.0.1:{GUI_BRIDGE_PORT}"
        f"/api/gui/command（token 已写入 {_TOKEN_FILE}）"
    )
    return server
