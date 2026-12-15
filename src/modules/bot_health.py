"""
bot_health.py — 机器人健康监控 + 运行统计

提供：
- HealthTracker:  采集 WS 状态、Token 剩余、错误率、运行时长 → data/health.json
- StatsTracker:   采集消息数/用户数/群数/命令调用 → data/stats.json
- start_trackers():  在 main.py 启动后调用，每 30s/60s 写入一次
- record_message(scene, user_id, group_id):  在 3 个 message handler 入口埋点
- record_command(cmd_name):  记录命令名（用于热门命令排行）
- record_error():  记录异常（用于错误率统计）
- get_health_snapshot():  供 /reload 和 GUI 一次性读取
"""
import asyncio
import json
import os
import time
from collections import deque
from datetime import datetime, date
from typing import Any, Dict, Optional

# ─── 路径 ───────────────────────────────────────────────────────
from src.utils.config import data_dir
DATA_DIR = str(data_dir())
HEALTH_FILE = os.path.join(DATA_DIR, "health.json")
STATS_FILE = os.path.join(DATA_DIR, "stats.json")

os.makedirs(DATA_DIR, exist_ok=True)


# ─── 错误环形缓冲（最近 1 小时） ──────────────────────────────────
class _RollingErrors:
    def __init__(self, window_sec: int = 3600):
        self.window = window_sec
        self._buf: deque = deque()  # [(ts, kind, msg)]

    def record(self, kind: str, msg: str):
        self._buf.append((time.time(), kind, msg[:200]))
        self._evict()

    def _evict(self):
        cutoff = time.time() - self.window
        while self._buf and self._buf[0][0] < cutoff:
            self._buf.popleft()

    def count(self) -> int:
        self._evict()
        return len(self._buf)

    def recent(self, n: int = 10) -> list:
        self._evict()
        return list(self._buf)[-n:]


_errors = _RollingErrors()


def record_error(kind: str, msg: str):
    """统一错误采集入口（handler 抛错时调用）"""
    _errors.record(kind, msg)


# ─── 启动时间 ─────────────────────────────────────────────────
START_TS = time.time()


# ─── 运行统计 ─────────────────────────────────────────────────
class StatsTracker:
    """持久化当日 + 累计统计，跨重启保留"""

    def __init__(self):
        self._lock = asyncio.Lock()
        self._today: str = ""
        self._data: Dict[str, Any] = {}
        self._load()

    # ── 持久化 ──
    def _load(self):
        try:
            if os.path.exists(STATS_FILE):
                with open(STATS_FILE, "r", encoding="utf-8") as f:
                    self._data = json.load(f)
        except Exception:
            self._data = {}
        self._ensure_today()

    def _save(self):
        try:
            with open(STATS_FILE, "w", encoding="utf-8") as f:
                json.dump(self._data, f, ensure_ascii=False, indent=2)
        except Exception:
            pass

    def _ensure_today(self):
        today = date.today().isoformat()
        if self._data.get("today_date") != today:
            # 滚动到新一天
            self._data["today_date"] = today
            self._data["today"] = {
                "messages": 0,
                "users": [],      # set-like list
                "groups": [],
                "commands": {},   # name -> count
            }
        self._today = today

    # ── 计数器 ──
    def record_message(self, user_id: str, group_id: str = ""):
        self._ensure_today()
        td = self._data["today"]
        td["messages"] = td.get("messages", 0) + 1
        # users（去重）
        users = td.setdefault("users", [])
        if user_id and user_id not in users:
            users.append(user_id)
            # 限 2000 防膨胀
            if len(users) > 2000:
                td["users"] = users[-2000:]
        # groups
        if group_id:
            groups = td.setdefault("groups", [])
            if group_id not in groups:
                groups.append(group_id)
                if len(groups) > 500:
                    td["groups"] = groups[-500:]

    def record_command(self, cmd_name: str):
        self._ensure_today()
        commands = self._data["today"].setdefault("commands", {})
        commands[cmd_name] = commands.get(cmd_name, 0) + 1

    # ── 快照 ──
    def snapshot(self) -> Dict[str, Any]:
        self._ensure_today()
        td = self._data["today"]
        # 热门命令前 5
        top_cmds = sorted(td.get("commands", {}).items(), key=lambda x: x[1], reverse=True)[:5]
        return {
            "today_date": self._today,
            "messages": td.get("messages", 0),
            "unique_users": len(td.get("users", [])),
            "unique_groups": len(td.get("groups", [])),
            "top_commands": [{"name": n, "count": c} for n, c in top_cmds],
            "updated_at": time.time(),
        }

    async def flush(self):
        """60s 一次把内存数据写盘"""
        async with self._lock:
            self._save()


stats = StatsTracker()


def record_message(scene: str, user_id: str, group_id: str = ""):
    """供 message handler 入口调用"""
    stats.record_message(user_id, group_id)


def record_command(cmd_name: str):
    stats.record_command(cmd_name or "unknown")


# ─── 健康监控 ─────────────────────────────────────────────────
class HealthTracker:
    """每 30s 聚合一次系统状态写盘"""

    def __init__(self):
        self._lock = asyncio.Lock()
        self._alerts: deque = deque(maxlen=20)  # 最近 20 条告警

    def record_alert(self, level: str, msg: str):
        """level: info/warn/error"""
        self._alerts.append({
            "ts": time.time(),
            "level": level,
            "msg": msg[:200],
        })

    def snapshot(self) -> Dict[str, Any]:
        """同步快照（不依赖 gateway/token_manager 之外的状态）"""
        from src.modules.gateway import gateway
        from src.modules.token_manager import token_manager

        ws_connected = bool(getattr(gateway, "is_connected", False))
        last_ack = getattr(gateway, "last_heartbeat_ack", 0.0)
        now = time.time()

        # 心跳延迟（秒）
        if last_ack > 0:
            heartbeat_lag = now - last_ack
        else:
            heartbeat_lag = -1  # 未知

        token_remaining = max(0, int(getattr(token_manager, "seconds_remaining", 0)))
        uptime_sec = int(now - START_TS)

        # 状态判定
        if not ws_connected:
            status = "offline"
        elif token_remaining < 600:
            status = "degraded"   # Token 10 分钟内过期
        elif heartbeat_lag > 60:
            status = "degraded"   # 心跳超时
        else:
            status = "healthy"

        return {
            "status": status,
            "uptime_sec": uptime_sec,
            "started_at": START_TS,
            "ws_connected": ws_connected,
            "heartbeat_lag_sec": round(heartbeat_lag, 1),
            "token_remaining_sec": token_remaining,
            "errors_last_hour": _errors.count(),
            "last_errors": [
                {"ts": ts, "kind": k, "msg": m}
                for ts, k, m in _errors.recent(5)
            ],
            "alerts": list(self._alerts),
            "updated_at": now,
        }

    async def flush(self):
        """30s 一次把健康快照写盘"""
        async with self._lock:
            try:
                with open(HEALTH_FILE, "w", encoding="utf-8") as f:
                    json.dump(self.snapshot(), f, ensure_ascii=False, indent=2)
            except Exception:
                pass


health = HealthTracker()


# ─── 统一启动入口 ─────────────────────────────────────────────
async def start_trackers():
    """在 main.py 的 main() 末尾调用"""
    async def _loop_health():
        while True:
            try:
                await health.flush()
            except Exception:
                pass
            await asyncio.sleep(30)

    async def _loop_stats():
        while True:
            try:
                await stats.flush()
            except Exception:
                pass
            await asyncio.sleep(60)

    asyncio.create_task(_loop_health(), name="health-tracker")
    asyncio.create_task(_loop_stats(), name="stats-tracker")


def get_health_snapshot() -> Dict[str, Any]:
    """GUI 启动时一次性读取（不依赖 asyncio loop）"""
    return health.snapshot()


def get_stats_snapshot() -> Dict[str, Any]:
    return stats.snapshot()


def reload_trackers():
    """配置热重载时调用（保留内存数据，只重置读取）"""
    stats._load()
    health.record_alert("info", "配置热重载")
