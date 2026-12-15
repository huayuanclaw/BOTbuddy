"""
成员退群信息存储与编辑模块（v32 新增）

职责：
- 在群成员退群事件（event_type=="leave"）上叠加「管理员可编辑」字段
- 不另开独立 json，直接复用 data/group_events.json，加 4 个字段：
    - _id            : 12 字符事件 ID（md5(group+member+ts)[:12]），作为编辑/删除主键
    - note           : 管理员备注（默认空串 ""）
    - reason_override: 管理员覆盖原因（默认 None = 用 extra.leave_kind）
    - updated_at     : 最后编辑时间戳（默认 None）

设计取舍：
- 不另起 leave_records.json：避免和 group_events 双重数据源同步问题
- event_id 提前在 record_group_event 之后立刻补齐（兼容历史老数据 load 时 lazy 补）
- thread-safe：复用 group_events._LOCK，避免写冲突
- 兼容老数据：list/get 时若无 _id 自动补；不破坏旧版写入的记录

公开 API：
    LeaveStore.list(group_openid=None, limit=200)   # 全部退群记录（按时间倒序）
    LeaveStore.get(event_id)                        # 单条
    LeaveStore.update(event_id, fields)             # 部分字段更新（note/reason_override/leave_kind）
    LeaveStore.delete(event_id)                     # 软删除（标记 _deleted=True，保留流水）
    LeaveStore.ensure_id(event_dict)                # 内部：补 _id 字段（幂等）
    LeaveStore.event_id_of(group, member, ts)       # 静态：计算 event_id
"""

import os
import json
import time
import hashlib
import threading
from typing import Optional, List, Dict, Any

# ── 复用 group_events 的 _LOCK / _load / _save 保持写入一致性 ──
try:
    from src.modules.group_events import _LOCK, _load, _save
except Exception:  # 极端 fallback（sandbox 离线 / path 异常）
    _LOCK = threading.Lock()
    _GROUP_EVENTS_FILE = os.path.join(
        os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
        "data", "group_events.json",
    )

    def _load():
        if not os.path.exists(_GROUP_EVENTS_FILE):
            return []
        try:
            with open(_GROUP_EVENTS_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
                return data if isinstance(data, list) else []
        except Exception:
            return []

    def _save(records):
        os.makedirs(os.path.dirname(_GROUP_EVENTS_FILE), exist_ok=True)
        tmp = _GROUP_EVENTS_FILE + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(records, f, ensure_ascii=False, indent=2)
        os.replace(tmp, _GROUP_EVENTS_FILE)


# ── 可编辑字段白名单（防止 GUI 误传脏字段）──
_EDITABLE_FIELDS = ("leave_kind", "note", "reason_override")

# ── 软删除标记：保留流水不真删，避免 list_group_events 给 GUI 实时通知时漏数据 ──
_DELETED_MARKER = "_deleted"


class LeaveStore:
    """成员退群信息存储（基于 group_events.json 复用层）。"""

    # ─────────── ID 计算 ───────────
    @staticmethod
    def event_id_of(group_openid: str, member_openid: str, ts: float) -> str:
        """根据群+成员+时间戳生成稳定 event_id（12 字符 hex）。

        用 md5 取前 12 位（48 bit）足够去重，碰撞概率忽略不计。
        """
        raw = f"{group_openid}|{member_openid}|{float(ts):.3f}"
        return hashlib.md5(raw.encode("utf-8")).hexdigest()[:12]

    @staticmethod
    def ensure_id(event: dict) -> str:
        """补 _id 字段（如果缺失），返回 _id。幂等。"""
        if not isinstance(event, dict):
            return ""
        eid = event.get("_id")
        if eid:
            return eid
        eid = LeaveStore.event_id_of(
            event.get("group_openid", ""),
            event.get("member_openid", ""),
            event.get("ts", 0.0),
        )
        event["_id"] = eid
        return eid

    # ─────────── 列表 ───────────
    @staticmethod
    def list(group_openid: Optional[str] = None, limit: int = 200,
             include_deleted: bool = False) -> List[dict]:
        """返回退群记录列表（按时间倒序）。兼容老数据自动补 _id。

        :param group_openid: 按群过滤（None = 全部群）
        :param limit: 最多返回条数
        :param include_deleted: 是否包含软删除的（默认 False）
        """
        with _LOCK:
            records = _load()
        out: List[dict] = []
        for r in records:
            if r.get("event_type") != "leave":
                continue
            if not include_deleted and r.get(_DELETED_MARKER):
                continue
            if group_openid and r.get("group_openid") != group_openid:
                continue
            LeaveStore.ensure_id(r)  # 兼容老数据
            out.append(r)
        return out[:limit]

    # ─────────── 单条查询 ───────────
    @staticmethod
    def get(event_id: str) -> Optional[dict]:
        """按 _id 查询单条退群记录。"""
        if not event_id:
            return None
        with _LOCK:
            records = _load()
        for r in records:
            if r.get("event_type") != "leave":
                continue
            LeaveStore.ensure_id(r)
            if r.get("_id") == event_id:
                return r
        return None

    # ─────────── 部分更新 ───────────
    @staticmethod
    def update(event_id: str, fields: dict) -> dict:
        """部分字段更新（白名单 _EDITABLE_FIELDS）。

        :return: {"ok": True, "event": {...}}  或  {"ok": False, "error": "..."}
        """
        if not event_id:
            return {"ok": False, "error": "event_id 不能为空"}
        if not isinstance(fields, dict):
            return {"ok": False, "error": "fields 必须是 dict"}
        # 白名单过滤
        clean = {k: v for k, v in fields.items() if k in _EDITABLE_FIELDS}
        if not clean:
            return {"ok": False, "error": f"无可更新字段（仅支持 {', '.join(_EDITABLE_FIELDS)}）"}
        with _LOCK:
            records = _load()
            target = None
            for r in records:
                if r.get("event_type") != "leave":
                    continue
                LeaveStore.ensure_id(r)
                if r.get("_id") == event_id:
                    target = r
                    break
            if target is None:
                return {"ok": False, "error": f"未找到 event_id={event_id}"}
            # 写入：注意 reason_override 走 extra 还是顶级？看设计：放顶级方便 GUI 读取
            for k, v in clean.items():
                if k == "leave_kind":
                    # leave_kind 实际存储在 extra.leave_kind（兼容原 record_group_event 约定）
                    target.setdefault("extra", {})
                    target["extra"]["leave_kind"] = str(v) if v else ""
                else:
                    target[k] = v
            target["updated_at"] = time.time()
            _save(records)
        return {"ok": True, "event": target}

    # ─────────── 软删除 ───────────
    @staticmethod
    def delete(event_id: str) -> dict:
        """软删除（标记 _deleted=True），保留流水供 group_events 实时通知使用。

        :return: {"ok": True}  或  {"ok": False, "error": "..."}
        """
        if not event_id:
            return {"ok": False, "error": "event_id 不能为空"}
        with _LOCK:
            records = _load()
            target = None
            for r in records:
                if r.get("event_type") != "leave":
                    continue
                LeaveStore.ensure_id(r)
                if r.get("_id") == event_id:
                    target = r
                    break
            if target is None:
                return {"ok": False, "error": f"未找到 event_id={event_id}"}
            target[_DELETED_MARKER] = True
            target["updated_at"] = time.time()
            _save(records)
        return {"ok": True}

    # ─────────── 兼容：补老数据 _id（一次性迁移） ───────────
    @staticmethod
    def backfill_all() -> int:
        """为所有没有 _id 的 leave 记录补 ID。返回被补条数。

        用途：升级到 v32 后第一次启动时调用一次。
        """
        with _LOCK:
            records = _load()
            cnt = 0
            for r in records:
                if r.get("event_type") != "leave":
                    continue
                if not r.get("_id"):
                    LeaveStore.ensure_id(r)
                    cnt += 1
            if cnt > 0:
                _save(records)
        return cnt


# ── 进程启动时自动 backfill（避免历史数据无 _id 导致 list/update/delete 失败）──
try:
    _backfilled = LeaveStore.backfill_all()
    if _backfilled:
        import logging
        logging.getLogger("group_leave").info(
            "v32 backfill: 为 %d 条历史 leave 记录补 _id 字段", _backfilled
        )
except Exception:
    pass
