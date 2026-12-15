"""
退群提示词「群级配置」存储模块（v42 新增，参照 WelcomeStore 1:1 镜像）

职责：
- 每个群一条退群提示词配置（group_openid 为主键，唯一），字段：
    - enabled         : 是否启用（False = 该群完全不发退群提示）
    - message_template: 提示语模板，支持占位符：
                        {member}/{nickname}=退群者称呼
                        {group}/{group_name}=群名
                        {leave_kind}=退群方式（"主动退群"/"被踢出"）
                        {operator}=操作人称呼（踢人者；主动退群时为空字符串）
                        {leave_time}/{event_time}=事件时间（已格式化字符串）
                        {member_count}=剩余群成员数
    - send_mode       : "immediate"（立即发送）/ "delayed"（延迟发送）
    - send_delay      : 延迟秒数（仅 send_mode=="delayed" 生效）
    - include_rules   : 包含规则列表，如 ["all"] / ["kicked","left"]，决定哪些退群事件发提示
    - include_buttons : 是否附加退群提示键盘（兼容 v33 布尔开关；v42 优先用 leave_buttons）
    - leave_buttons   : v42 自定义按钮键盘（二维列表，每行 N 个按钮；每按钮字段 text/data/action_type/permission）
                        若存在 → bot 端按此渲染；不存在 → 回退到 include_buttons=True 时使用默认键盘
    - updated_at      : 最后更新时间戳

设计取舍：
- 独立 data/group_leave_prompts.json（与退群记录 data/group_events.json 解耦：一个是配置，一个是流水）
- 独立命名空间 LeaveConfigStore（避免与退群记录 LeaveStore 混淆；退群记录是流水、配置是配置）
- thread-safe：自带 _LOCK，独立文件写不会和 group_events / group_welcome 抢锁
- 无配置（get 返回 None）→ 调用方走「config.yaml 全局 group.leave_message + group.leave_enabled」兜底（向后兼容）
- 配置存在但 enabled=False → 调用方不发任何退群提示（管理员显式关闭该群）
- include_rules 入参既接受 list 也接受逗号/空格分隔字符串，统一归一为 list
- include_buttons / enabled 既接受 bool 也接受 "true"/"false"/0/1，统一归一为 bool
- leave_buttons 入参接受 list/tuple/None，统一归一为 List[List[Dict]]，非法元素丢弃

公开 API：
    LeaveConfigStore.list(limit=200)                       # 全部群退群提示配置
    LeaveConfigStore.get(group_openid)                     # 单群配置（None = 未配置）
    LeaveConfigStore.ensure(group_openid)                  # 取配置，无则返回默认模板（不落盘）
    LeaveConfigStore.update(group_openid, fields)          # 部分/全量 upsert（group_openid 为主键）
    LeaveConfigStore.delete(group_openid)                   # 删除该群配置（真删，配置非流水）
"""

import os
import json
import time
import threading
from typing import Optional, List, Dict, Any

# ── 数据文件路径（与 group_welcome.json / group_events.json 同目录 data/）──
_DATA_DIR = os.path.join(
    os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
    "data",
)
_LEAVE_PROMPTS_FILE = os.path.join(_DATA_DIR, "group_leave_prompts.json")
_LOCK = threading.Lock()

# ── 可编辑字段白名单（防止 GUI 误传脏字段）──
_EDITABLE_FIELDS = (
    "enabled",
    "message_template",
    "send_mode",
    "send_delay",
    "include_rules",
    "include_buttons",
    "leave_buttons",  # v42 新增：自定义按钮键盘（二维列表）
)

# ── 默认值 ──
# v42+: 参照 WelcomeStore.DEFAULT_TEMPLATE 同款 3 段式（emoji 标题 + 空行 +
# 引用块 `> •` + 落款 emoji），方便主人在 GUI 编辑器里对照改写。
DEFAULT_TEMPLATE = (
    "👋 {member} 离开了「{group}」\n"
    "\n"
    "📌 退群记录\n"
    "> • 退群方式：{leave_kind}\n"
    "> • 时间：{leave_time}\n"
    "> • 剩余群成员：{member_count} 人\n"
    "\n"
    "🌱 我是 BOTbuddy，有缘再会～欢迎随时回来\n"
)
DEFAULT_RULES = ["all"]  # all=全部退群事件；left=主动退；kicked=被踢
DEFAULT_SEND_MODE = "immediate"
DEFAULT_SEND_DELAY = 3


class LeaveConfigStore:
    """退群提示词「群级配置」存储。"""

    # ─────────── 底层读写 ───────────
    @staticmethod
    def _load() -> List[dict]:
        if not os.path.exists(_LEAVE_PROMPTS_FILE):
            return []
        try:
            with open(_LEAVE_PROMPTS_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
                return data if isinstance(data, list) else []
        except Exception:
            return []

    @staticmethod
    def _save(records: List[dict]) -> None:
        os.makedirs(_DATA_DIR, exist_ok=True)
        tmp = _LEAVE_PROMPTS_FILE + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(records, f, ensure_ascii=False, indent=2)
        os.replace(tmp, _LEAVE_PROMPTS_FILE)

    # ─────────── 归一化 ───────────
    @staticmethod
    def _normalize_fields(fields: dict) -> dict:
        """白名单过滤 + 类型归一。返回待写入的干净 dict。"""
        clean: Dict[str, Any] = {}
        for k in _EDITABLE_FIELDS:
            if k not in fields:
                continue
            v = fields[k]
            if k == "enabled":
                clean[k] = _as_bool(v)
            elif k == "include_buttons":
                clean[k] = _as_bool(v)
            elif k == "send_mode":
                clean[k] = "delayed" if str(v).strip().lower() == "delayed" else "immediate"
            elif k == "send_delay":
                try:
                    clean[k] = max(0, int(float(v)))
                except (TypeError, ValueError):
                    clean[k] = DEFAULT_SEND_DELAY
            elif k == "include_rules":
                clean[k] = _as_rules(v)
            elif k == "message_template":
                clean[k] = str(v) if v is not None else ""
            elif k == "leave_buttons":  # v42: List[List[Dict]]
                clean[k] = _as_buttons(v)
            else:
                clean[k] = v
        return clean

    # ─────────── 列表 ───────────
    @staticmethod
    def list(limit: int = 200) -> List[dict]:
        """返回全部群退群提示配置（按 group_openid 升序）。"""
        with _LOCK:
            records = LeaveConfigStore._load()
        return sorted(records, key=lambda r: r.get("group_openid", ""))[:limit]

    # ─────────── 单群查询 ───────────
    @staticmethod
    def get(group_openid: str) -> Optional[dict]:
        """按 group_openid 查询单群配置。未配置返回 None。"""
        if not group_openid:
            return None
        with _LOCK:
            records = LeaveConfigStore._load()
        for r in records:
            if r.get("group_openid") == group_openid:
                return r
        return None

    # ─────────── 取配置（无则默认，不落盘）───────────
    @staticmethod
    def ensure(group_openid: str) -> dict:
        """取配置；若无则返回带默认模板的 dict（不会写入文件）。

        注意：默认配置 enabled=True（与 WelcomeStore 默认一致——主人期望开箱即用）。
        若主人想禁用该群退群提示，需 GUI 显式保存 enabled=False。
        """
        existing = LeaveConfigStore.get(group_openid)
        if existing:
            return existing
        return {
            "group_openid": group_openid,
            "enabled": True,
            "message_template": DEFAULT_TEMPLATE,
            "send_mode": DEFAULT_SEND_MODE,
            "send_delay": DEFAULT_SEND_DELAY,
            "include_rules": list(DEFAULT_RULES),
            "include_buttons": False,    # 退群提示默认不附加按钮（避免打扰）
            "leave_buttons": [],         # v42: 默认空，留给 GUI 编辑
            "updated_at": None,
        }

    # ─────────── upsert ───────────
    @staticmethod
    def update(group_openid: str, fields: dict) -> dict:
        """upsert 单群配置（group_openid 为主键）。

        :return: {"ok": True, "config": {...}}  或  {"ok": False, "error": "..."}
        """
        if not group_openid:
            return {"ok": False, "error": "group_openid 不能为空"}
        if not isinstance(fields, dict):
            return {"ok": False, "error": "fields 必须是 dict"}
        clean = LeaveConfigStore._normalize_fields(fields)
        if not clean:
            return {"ok": False,
                    "error": f"无可更新字段（仅支持 {', '.join(_EDITABLE_FIELDS)}）"}
        with _LOCK:
            records = LeaveConfigStore._load()
            target = None
            for r in records:
                if r.get("group_openid") == group_openid:
                    target = r
                    break
            if target is None:
                target = {"group_openid": group_openid}
                records.append(target)
            for k, v in clean.items():
                target[k] = v
            target["updated_at"] = time.time()
            LeaveConfigStore._save(records)
        return {"ok": True, "config": target}

    # ─────────── 删除 ───────────
    @staticmethod
    def delete(group_openid: str) -> dict:
        """删除该群配置（真删，配置非流水）。

        :return: {"ok": True}  或  {"ok": False, "error": "..."}
        """
        if not group_openid:
            return {"ok": False, "error": "group_openid 不能为空"}
        with _LOCK:
            records = LeaveConfigStore._load()
            new_records = [r for r in records if r.get("group_openid") != group_openid]
            if len(new_records) == len(records):
                return {"ok": False, "error": f"未找到 group_openid={group_openid}"}
            LeaveConfigStore._save(new_records)
        return {"ok": True}


# ── 类型归一辅助（与 WelcomeStore 同款，复用 import 时只需一处）──
def _as_bool(v: Any) -> bool:
    if isinstance(v, bool):
        return v
    if isinstance(v, (int, float)):
        return v != 0
    s = str(v).strip().lower()
    return s in ("true", "1", "yes", "y", "on", "启用", "开启")


def _as_rules(v: Any) -> List[str]:
    if isinstance(v, (list, tuple)):
        items = [str(x).strip() for x in v]
    else:
        items = str(v or "").replace("，", ",").split(",")
    out = []
    for it in items:
        it = it.strip()
        if it:
            out.append(it)
    return out or list(DEFAULT_RULES)


def _as_buttons(v: Any) -> List[List[Dict[str, Any]]]:
    """v42: 归一按钮键盘为 List[List[Dict]]，非法元素丢弃。与 WelcomeStore._as_buttons 同款。"""
    if not v:
        return []
    if not isinstance(v, (list, tuple)):
        return []
    out: List[List[Dict[str, Any]]] = []
    for row in v:
        if not isinstance(row, (list, tuple)):
            continue
        normalized_row: List[Dict[str, Any]] = []
        for btn in row:
            if not isinstance(btn, dict):
                continue
            text = str(btn.get("text") or btn.get("label") or "").strip()
            if not text:
                continue
            data = str(btn.get("data") or "").strip()
            try:
                action_type = int(btn.get("action_type") or 2)
            except (TypeError, ValueError):
                action_type = 2
            if action_type not in (1, 2, 3):
                action_type = 2
            try:
                permission = int(btn.get("permission") or 2)
            except (TypeError, ValueError):
                permission = 2
            if permission not in (2, 3):
                permission = 2
            normalized_row.append({
                "text": text,
                "data": data,
                "action_type": action_type,
                "permission": permission,
            })
        if normalized_row:
            out.append(normalized_row)
    return out