"""
进群欢迎词「群级配置」存储模块（v33 新增，v34 扩展按钮编辑器）

职责：
- 每个群一条欢迎词配置（group_openid 为主键，唯一），字段：
    - enabled         : 是否启用（False = 该群完全不发欢迎词）
    - message_template: 欢迎语模板，支持占位符 {nickname}/{group_name}/{join_time}/{operator}/{event_time}/{member_count}
    - send_mode       : "immediate"（立即发送）/ "delayed"（延迟发送）
    - send_delay      : 延迟秒数（仅 send_mode=="delayed" 生效）
    - include_rules   : 包含规则列表，如 ["all"] / ["new_member","from_invite"]，决定哪些进群成员发欢迎
    - include_buttons : 是否附加欢迎键盘（兼容 v33 布尔开关；v34 优先用 welcome_buttons）
    - welcome_buttons : v34 自定义按钮键盘（二维列表，每行 N 个按钮；每按钮字段 text/data/action_type/permission）
                        若存在 → bot 端按此渲染；不存在 → 回退到 include_buttons=True 时使用默认键盘
    - updated_at      : 最后更新时间戳

设计取舍：
- 独立 group_welcome.json（与退群记录 group_events.json 解耦：一个是配置，一个是流水）
- thread-safe：自带 _LOCK，独立文件写不会和 group_events 抢锁
- 无配置（get 返回 None）→ 调用方走「原硬编码默认欢迎」兜底（向后兼容）
- 配置存在但 enabled=False → 调用方不发任何欢迎（管理员显式关闭该群）
- include_rules 入参既接受 list 也接受逗号/空格分隔字符串，统一归一为 list
- include_buttons / enabled 既接受 bool 也接受 "true"/"false"/0/1，统一归一为 bool
- welcome_buttons 入参接受 list/tuple/None，统一归一为 List[List[Dict]]，非法元素丢弃

公开 API：
    WelcomeStore.list(limit=200)                     # 全部群欢迎配置
    WelcomeStore.get(group_openid)                   # 单群配置（None = 未配置）
    WelcomeStore.ensure(group_openid)                # 取配置，无则返回默认模板（不落盘）
    WelcomeStore.update(group_openid, fields)         # 部分/全量 upsert（group_openid 为主键）
    WelcomeStore.delete(group_openid)                 # 删除该群配置（真删，配置非流水）
"""

import os
import json
import time
import threading
from typing import Optional, List, Dict, Any

# ── 数据文件路径（与 group_events.json 同目录 data/）──
_DATA_DIR = os.path.join(
    os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
    "data",
)
_WELCOME_FILE = os.path.join(_DATA_DIR, "group_welcome.json")
_LOCK = threading.Lock()

# ── 可编辑字段白名单（防止 GUI 误传脏字段）──
_EDITABLE_FIELDS = (
    "enabled",
    "message_template",
    "send_mode",
    "send_delay",
    "include_rules",
    "include_buttons",
    "welcome_buttons",  # v34 新增：自定义按钮键盘（二维列表）
)

# ── 默认值 ──
DEFAULT_TEMPLATE = (
    "🎉 欢迎 {nickname} 加入「{group_name}」！\n"
    "\n"
    "📌 群规速览\n"
    "> • 请勿发送广告、政治、色情违规内容\n"
    "> • 交流请保持友善，互相尊重\n"
    "> • 如有问题，请 @群主/管理员\n"
    "> • 祝您在本群玩的开心~\n"
    "\n"
    "🌱 我是 BOTbuddy，直接 @ 我可以问养花问题噢~\n"
)
DEFAULT_RULES = ["all"]
DEFAULT_SEND_MODE = "immediate"
DEFAULT_SEND_DELAY = 5


class WelcomeStore:
    """进群欢迎词「群级配置」存储。"""

    # ─────────── 底层读写 ───────────
    @staticmethod
    def _load() -> List[dict]:
        if not os.path.exists(_WELCOME_FILE):
            return []
        try:
            with open(_WELCOME_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
                return data if isinstance(data, list) else []
        except Exception:
            return []

    @staticmethod
    def _save(records: List[dict]) -> None:
        os.makedirs(_DATA_DIR, exist_ok=True)
        tmp = _WELCOME_FILE + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(records, f, ensure_ascii=False, indent=2)
        os.replace(tmp, _WELCOME_FILE)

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
            elif k == "welcome_buttons":  # v34: List[List[Dict]]
                clean[k] = _as_buttons(v)
            else:
                clean[k] = v
        return clean

    # ─────────── 列表 ───────────
    @staticmethod
    def list(limit: int = 200) -> List[dict]:
        """返回全部群欢迎配置（按 group_openid 升序）。"""
        with _LOCK:
            records = WelcomeStore._load()
        return sorted(records, key=lambda r: r.get("group_openid", ""))[:limit]

    # ─────────── 单群查询 ───────────
    @staticmethod
    def get(group_openid: str) -> Optional[dict]:
        """按 group_openid 查询单群配置。未配置返回 None。"""
        if not group_openid:
            return None
        with _LOCK:
            records = WelcomeStore._load()
        for r in records:
            if r.get("group_openid") == group_openid:
                return r
        return None

    # ─────────── 取配置（无则默认，不落盘）───────────
    @staticmethod
    def ensure(group_openid: str) -> dict:
        """取配置；若无则返回带默认模板的 dict（不会写入文件）。"""
        existing = WelcomeStore.get(group_openid)
        if existing:
            return existing
        return {
            "group_openid": group_openid,
            "enabled": True,
            "message_template": DEFAULT_TEMPLATE,
            "send_mode": DEFAULT_SEND_MODE,
            "send_delay": DEFAULT_SEND_DELAY,
            "include_rules": list(DEFAULT_RULES),
            "include_buttons": True,
            "welcome_buttons": [],   # v41: 补默认，避免 None 导致 bot 端 .get("welcome_buttons") 不一致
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
        clean = WelcomeStore._normalize_fields(fields)
        if not clean:
            return {"ok": False,
                    "error": f"无可更新字段（仅支持 {', '.join(_EDITABLE_FIELDS)}）"}
        with _LOCK:
            records = WelcomeStore._load()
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
            WelcomeStore._save(records)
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
            records = WelcomeStore._load()
            new_records = [r for r in records if r.get("group_openid") != group_openid]
            if len(new_records) == len(records):
                return {"ok": False, "error": f"未找到 group_openid={group_openid}"}
            WelcomeStore._save(new_records)
        return {"ok": True}


# ── 类型归一辅助 ──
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
    """v34: 归一按钮键盘为 List[List[Dict]]，非法元素丢弃。"""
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
                continue  # 没显示文本的按钮直接丢弃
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
