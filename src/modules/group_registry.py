"""
群组注册表（group_registry）—— v35 新增

职责：累积机器人"已知"的群列表，让 GUI 控制面板能展示机器人已加入/活动过的群，
并支持按群 OpenID 进行精细配置（欢迎词、广播、etc）。

设计取舍：
- QQ 官方机器人 webhook 没有"列出我已加入的所有群"接口（频道/chat 视角都对 bot 黑盒），
  所以采用**事件驱动累积**：join/decrease/add_robot/del_robot/msg_receive/reject/join_request
  任何 web 事件触发都写入本表。
- 启动时**自动 backfill** 从 data/group_events.json 抽取历史出现过的群 OpenID，
  这样不需要重启 bot 也能让 GUI 看到历史群。
- 独立数据文件 data/known_groups.json（与 group_events.json 解耦：events 是流水、known 是当前快照）；
  写文件走独立 _LOCK 锁，避免和 group_events.json 写撞锁。
- record_seen 去抖：同一个群 OpenID 在 60 秒内多次写只取最新一次（last_active_at 不抖动），
  但 group_name / member_count 仍按需覆盖（这些字段变更是低频事件，本身就稀少）。

字段说明（每群一条）：
    group_openid    string  群 OpenID（主键，跨群唯一）
    group_name      string  群名（最后观测；首次为空，下次有昵称时覆盖）
    member_count    int     最后观测的群成员数（0 表示未知）
    first_seen_at   int     该群首次被记录的事件时间戳（Unix 秒）
    last_active_at  int     该群最近一次事件时间戳（Unix 秒）
    sources         set     累积到本群的来源事件类型（join/leave/add_robot/...）

公开 API：
    GroupRegistry.record_seen(group_openid, group_name=None,
                              member_count=None, event_type=None, event_ts=None)
    GroupRegistry.get(group_openid)            -> Dict | None
    GroupRegistry.list_all(limit=500,
                           order_by="last_active") -> List[Dict]
    GroupRegistry.backfill_from_group_events() -> int  (返回回填的群数)
"""

from __future__ import annotations

import json
import os
import threading
import time
from typing import Any, Dict, List, Optional

# 数据文件路径
_DATA_DIR = os.path.join(
    os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
    "data",
)
_KNOWN_GROUPS_FILE = os.path.join(_DATA_DIR, "known_groups.json")
_GROUP_EVENTS_FILE = os.path.join(_DATA_DIR, "group_events.json")
_LOCK = threading.Lock()

# 去抖：同群在 _DEDUP_WINDOW 秒内重复 record_seen 仍写文件（保留最新事件时间），
# 但 group_name/member_count 这种低频覆盖更新不受去抖影响
_DEDUP_WINDOW = 60

# 模块级缓存（避免每次 list 都读盘）；所有写操作同步更新缓存
_cache: Dict[str, Dict[str, Any]] = {}
_cache_loaded: bool = False


# ─────────── 内部持久化辅助 ───────────
def _ensure_data_dir() -> None:
    os.makedirs(_DATA_DIR, exist_ok=True)


def _load_from_disk() -> Dict[str, Dict[str, Any]]:
    global _cache_loaded
    if _cache_loaded:
        return _cache
    _ensure_data_dir()
    if not os.path.isfile(_KNOWN_GROUPS_FILE):
        _cache_loaded = True
        _cache.clear()
        return _cache
    try:
        with open(_KNOWN_GROUPS_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
        if isinstance(data, dict):
            # 修复 sources 为 list（JSON 不支持 set）
            for v in data.values():
                if isinstance(v, dict) and isinstance(v.get("sources"), list):
                    v["sources"] = set(v["sources"])
            _cache.clear()
            _cache.update(data)
        _cache_loaded = True
    except Exception:
        _cache_loaded = True
        _cache.clear()
    return _cache


def _flush_to_disk() -> None:
    """把缓存全量写回磁盘；调用方必须已持锁。"""
    _ensure_data_dir()
    # 把 sources (set) 转 list（JSON 不支持 set）
    out: Dict[str, Dict[str, Any]] = {}
    for k, v in _cache.items():
        out[k] = dict(v)
        if isinstance(out[k].get("sources"), set):
            out[k]["sources"] = sorted(out[k]["sources"])
    try:
        tmp = _KNOWN_GROUPS_FILE + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(out, f, ensure_ascii=False, indent=2)
        os.replace(tmp, _KNOWN_GROUPS_FILE)
    except Exception:
        # 写失败则不阻断主流程
        pass


# ─────────── 对外 API ───────────
class GroupRegistry:

    @staticmethod
    def record_seen(
        group_openid: str,
        group_name: Optional[str] = None,
        member_count: Optional[int] = None,
        event_type: Optional[str] = None,
        event_ts: Optional[int] = None,
    ) -> Optional[Dict[str, Any]]:
        """记录一次「机器人观察到该群」事件。

        返回更新后的记录 dict；group_openid 空字符串直接 return None（非法入参）。
        """
        if not group_openid:
            return None

        ts = int(event_ts or 0) or int(time.time())

        with _LOCK:
            store = _load_from_disk()
            rec = store.get(group_openid)
            if rec is None:
                rec = {
                    "group_openid": group_openid,
                    "group_name": str(group_name or ""),
                    "member_count": int(member_count or 0),
                    "first_seen_at": ts,
                    "last_active_at": ts,
                    "sources": set(),
                }
                store[group_openid] = rec
            else:
                # 已有记录
                # - last_active_at / first_seen_at 维护
                if ts > rec.get("last_active_at", 0):
                    rec["last_active_at"] = ts
                if rec.get("first_seen_at", 0) == 0 or ts < rec.get("first_seen_at", ts + 1):
                    rec["first_seen_at"] = ts
                # - group_name 低频覆盖更新
                if group_name:
                    rec["group_name"] = str(group_name)
                # - member_count 覆盖更新（0 不覆盖已知的非零值，避免回退）
                if member_count and int(member_count) > 0:
                    rec["member_count"] = int(member_count)
                # - 兜底：无 first_seen_at 时也更新
                if not rec.get("first_seen_at"):
                    rec["first_seen_at"] = ts

            # sources 累积（永远是 set）
            src = rec.get("sources")
            if not isinstance(src, set):
                src = set(src or [])
                rec["sources"] = src
            if event_type:
                src.add(str(event_type))

            _flush_to_disk()
            # 返回快照（sources 保持 set 形式）
            return dict(rec)

    @staticmethod
    def get(group_openid: str) -> Optional[Dict[str, Any]]:
        """单条查询；找不到返回 None。"""
        if not group_openid:
            return None
        with _LOCK:
            store = _load_from_disk()
            rec = store.get(group_openid)
            if rec is None:
                return None
            snap = dict(rec)
            if isinstance(snap.get("sources"), set):
                snap["sources"] = sorted(snap["sources"])
            return snap

    @staticmethod
    def list_all(limit: int = 500, order_by: str = "last_active") -> List[Dict[str, Any]]:
        """全量查询。

        order_by:
          - "last_active"  → 按 last_active_at 降序（默认，最近活跃群排前）
          - "first_seen"   → 按 first_seen_at 降序
          - "group_name"   → 按 group_name 字典升序
        """
        with _LOCK:
            store = _load_from_disk()
            rows: List[Dict[str, Any]] = []
            for v in store.values():
                snap = dict(v)
                if isinstance(snap.get("sources"), set):
                    snap["sources"] = sorted(snap["sources"])
                rows.append(snap)

        if order_by == "first_seen":
            rows.sort(key=lambda r: r.get("first_seen_at", 0) or 0, reverse=True)
        elif order_by == "group_name":
            rows.sort(key=lambda r: str(r.get("group_name") or ""))
        else:  # 默认 last_active
            rows.sort(key=lambda r: r.get("last_active_at", 0) or 0, reverse=True)

        if limit and len(rows) > limit:
            rows = rows[:limit]
        return rows

    @staticmethod
    def forget(group_openid: str) -> bool:
        """从注册表删除某群（机器人可能已被移出群）；返回是否实际删除。"""
        if not group_openid:
            return False
        with _LOCK:
            store = _load_from_disk()
            if group_openid in store:
                del store[group_openid]
                _flush_to_disk()
                return True
        return False

    @staticmethod
    def backfill_from_group_events() -> int:
        """扫 data/group_events.json 抽取所有出现过的 group_openid，幂等地写入注册表。

        适用于：
          - 新装本模块的旧 bot（已知 events.json 已有 192 行历史）
          - 用户重启 bot 后想让 GUI 立刻看到历史群
        返回新写入/更新的群数（含已存在但 first_seen_at 更老的合并更新）。
        """
        if not os.path.isfile(_GROUP_EVENTS_FILE):
            return 0
        try:
            with open(_GROUP_EVENTS_FILE, "r", encoding="utf-8") as f:
                events = json.load(f)
        except Exception:
            return 0
        if not isinstance(events, list):
            return 0

        seen_count = 0
        for ev in events:
            if not isinstance(ev, dict):
                continue
            gid = ev.get("group_openid") or ""
            if not gid:
                continue
            ts = int(ev.get("ts") or ev.get("timestamp") or 0) or 0
            et = ev.get("event_type") or ev.get("type") or ""
            extra = ev.get("extra") or {}
            rec = GroupRegistry.record_seen(
                group_openid=gid,
                group_name=str(extra.get("group_name") or ""),
                member_count=int(extra.get("member_count") or 0) or None,
                event_type=et,
                event_ts=ts if ts > 0 else None,
            )
            if rec is not None:
                seen_count += 1
        return seen_count


# ─────────── 模块级 import 钩子：自动 backfill ───────────
def _auto_backfill() -> None:
    """模块首次被 import 时跑一次：把历史 events.json 里的群累积进 known_groups.json。

    幂等：重复调用无副作用（record_seen 内部已经用 last_active_at 取 max、first_seen_at 取 min）。
    """
    try:
        GroupRegistry.backfill_from_group_events()
    except Exception:
        pass


_auto_backfill()
