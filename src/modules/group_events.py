"""
群成员进出事件记录模块

集中保存「群友加入 / 退出」事件，供控制面板（服务应用页）实时拉取展示。
- record_group_event(...)：在事件 handler 中调用，落库 data/group_events.json
- list_group_events(limit)：返回最近 N 条（按时间倒序），供 GUI 拉取

独立模块的原因：避免与 bot_api / gui_bridge 形成循环依赖。
"""

import os
import json
import time
import threading
from datetime import datetime

# ── 数据文件位置 ──
try:
    from src.utils.config import data_dir
    _DATA_DIR = data_dir()
except Exception:
    _DATA_DIR = os.path.join(os.path.dirname(os.path.dirname(
        os.path.dirname(os.path.abspath(__file__)))), "data")

_GROUP_EVENTS_FILE = os.path.join(str(_DATA_DIR), "group_events.json")
_LOCK = threading.Lock()
_MAX_RECORDS = 200  # 最多保留条数，避免文件无限增长


def _load() -> list:
    if not os.path.exists(_GROUP_EVENTS_FILE):
        return []
    try:
        with open(_GROUP_EVENTS_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
            return data if isinstance(data, list) else []
    except Exception:
        return []


def _save(records: list) -> None:
    os.makedirs(os.path.dirname(_GROUP_EVENTS_FILE), exist_ok=True)
    tmp = _GROUP_EVENTS_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(records, f, ensure_ascii=False, indent=2)
    os.replace(tmp, _GROUP_EVENTS_FILE)


def record_group_event(
    event_type: str,
    group_openid: str,
    member_openid: str = "",
    member_name: str = "",
    operator_openid: str = "",
    operator_name: str = "",
    timestamp: float = None,
    extra: dict = None,
) -> None:
    """记录一条群成员进出事件。

    :param event_type: "join" 加入 / "leave" 退出
    :param group_openid: 群 OpenID
    :param member_openid: 进出成员的 OpenID
    :param member_name: 成员昵称（解析不到时为空）
    :param operator_openid: 操作者 OpenID（邀请人 / 踢人者）
    :param operator_name: 操作者昵称
    :param timestamp: 事件时间戳（Unix 秒），None 则用当前时间
    :param extra: 附加信息（如 leave_kind、join_time、member_count 等）
    """
    if not group_openid:
        return
    ts = float(timestamp) if timestamp else time.time()
    rec = {
        "event_type": event_type,
        "group_openid": group_openid,
        "member_openid": member_openid or "",
        "member_name": member_name or "",
        "operator_openid": operator_openid or "",
        "operator_name": operator_name or "",
        "ts": ts,
        "extra": extra or {},
    }
    with _LOCK:
        records = _load()
        records.insert(0, rec)
        if len(records) > _MAX_RECORDS:
            records = records[:_MAX_RECORDS]
        _save(records)


def list_group_events(limit: int = 50, filter_type: str = "all") -> list:
    """返回最近事件（按时间倒序）。

    :param limit: 最多返回条数
    :param filter_type: "all" / "join" / "leave"
    """
    with _LOCK:
        records = _load()
    if filter_type in ("join", "leave"):
        records = [r for r in records if r.get("event_type") == filter_type]
    return records[:limit]


def clear_group_events() -> int:
    """清空记录，返回被清除的条数。"""
    with _LOCK:
        records = _load()
        n = len(records)
        _save([])
    return n


def _format_ts(ts: float) -> str:
    try:
        return datetime.fromtimestamp(float(ts)).strftime("%Y-%m-%d %H:%M:%S")
    except Exception:
        return str(ts)
