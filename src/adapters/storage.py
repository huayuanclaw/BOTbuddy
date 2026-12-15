"""
存储抽象层 —— 让业务代码摆脱「本地文件系统」这个硬依赖

背景
----
项目现状：src/ 下 23 个文件、107 处直接 open() + json.dump 读写 data/*.json。
这在 Windows 桌面态完全没问题，但在两个目标环境里会立刻失效：

1. CloudBase 云托管容器：文件系统是临时的，容器重启/扩缩容后写入全部丢失，
   多实例之间也不共享（同一份 data/known_groups.json 会各写各的）。
2. 微信小程序：根本没有 Python 运行时，也没有可写文件系统。

因此引入 KVStore 抽象：业务代码只声明「我要读/写名为 X 的文档」，
由适配层决定它落到本地 JSON 文件还是 CloudBase 云数据库。

后端选择（环境变量 STORAGE_BACKEND）
-----------------------------------
    local （默认）—— LocalJSONStore，读写 data/<name>.json，行为与现有代码完全一致
    cloud          —— CloudDBStore，经云函数 HTTP 接口读写 CloudBase 集合

迁移策略（渐进式，不做破坏性重构）
--------------------------------
旧模块保持原样即可运行；新代码与被改造的模块改用 get_store()。
例如 group_registry 的迁移写法：

    from src.adapters import get_store
    store = get_store()
    data = store.read("known_groups", default={})
    store.write("known_groups", data)

本地态下这两行读写的就是原来那个 data/known_groups.json，字节级兼容，
所以可以「先接抽象层、后切后端」，不需要一次性改完 107 处。
"""

from __future__ import annotations

import json
import os
import threading
import time
from abc import ABC, abstractmethod
from typing import Any, Dict, Optional

# ─────────────────────────────────────────────────────────────
# 数据目录定位（复用 config.data_dir，打包态/开发态都正确）
# ─────────────────────────────────────────────────────────────

def _resolve_data_dir() -> str:
    """获取 data 目录绝对路径，失败时回退到项目根 data/。"""
    try:
        from src.utils.config import data_dir
        return str(data_dir())
    except Exception:
        return os.path.join(
            os.path.dirname(os.path.dirname(os.path.dirname(
                os.path.abspath(__file__)))),
            "data",
        )


def _log(msg: str, level: str = "info") -> None:
    """安全日志：logger 不可用时退化为静默，绝不因日志问题拖垮存储。"""
    try:
        from src.utils.logger import logger
        getattr(logger, level, logger.info)(msg)
    except Exception:
        pass


# ─────────────────────────────────────────────────────────────
# 抽象接口
# ─────────────────────────────────────────────────────────────

class KVStore(ABC):
    """文档级 KV 存储。name 是逻辑文档名（不含扩展名、不含路径）。"""

    @abstractmethod
    def read(self, name: str, default: Any = None) -> Any:
        """读取文档。不存在或解析失败时返回 default。"""

    @abstractmethod
    def write(self, name: str, value: Any) -> bool:
        """整体覆盖写入文档。返回是否成功。"""

    @abstractmethod
    def delete(self, name: str) -> bool:
        """删除文档。不存在时也返回 True（幂等）。"""

    @abstractmethod
    def exists(self, name: str) -> bool:
        """文档是否存在。"""

    # ── 通用便捷方法（基于上面四个原语实现，子类无需重写）──

    def update(self, name: str, patch: Dict[str, Any]) -> bool:
        """浅合并更新 dict 型文档。"""
        cur = self.read(name, default={})
        if not isinstance(cur, dict):
            cur = {}
        cur.update(patch)
        return self.write(name, cur)

    def append(self, name: str, item: Any, max_len: int = 0) -> bool:
        """向 list 型文档追加一项，max_len > 0 时保留最后 max_len 条。"""
        cur = self.read(name, default=[])
        if not isinstance(cur, list):
            cur = []
        cur.append(item)
        if max_len > 0 and len(cur) > max_len:
            cur = cur[-max_len:]
        return self.write(name, cur)

    @property
    def backend(self) -> str:
        return self.__class__.__name__


# ─────────────────────────────────────────────────────────────
# 本地文件后端（桌面态默认，与现有 data/*.json 字节级兼容）
# ─────────────────────────────────────────────────────────────

class LocalJSONStore(KVStore):
    """
    读写 <data_dir>/<name>.json。

    与现有代码的兼容性保证：
    - name 允许带子目录，如 "community/points" -> data/community/points.json
    - 写入走「临时文件 + 原子替换」，避免进程被杀时留下半截 JSON
    - 进程内加锁，避免 bot 主线程与 GUI 桥接线程并发写同一文件
    """

    def __init__(self, base_dir: Optional[str] = None):
        self._base = base_dir or _resolve_data_dir()
        self._lock = threading.RLock()
        os.makedirs(self._base, exist_ok=True)

    def _path(self, name: str) -> str:
        safe = str(name).strip().lstrip("/\\")
        if not safe.endswith(".json"):
            safe += ".json"
        return os.path.join(self._base, safe)

    def read(self, name: str, default: Any = None) -> Any:
        path = self._path(name)
        with self._lock:
            try:
                with open(path, "r", encoding="utf-8") as f:
                    return json.load(f)
            except FileNotFoundError:
                return default
            except (json.JSONDecodeError, OSError) as e:
                _log(f"[storage] 读取 {name} 失败: {e}", "warning")
                return default

    def write(self, name: str, value: Any) -> bool:
        path = self._path(name)
        with self._lock:
            try:
                os.makedirs(os.path.dirname(path), exist_ok=True)
                tmp = f"{path}.tmp.{os.getpid()}"
                with open(tmp, "w", encoding="utf-8") as f:
                    json.dump(value, f, ensure_ascii=False, indent=2)
                os.replace(tmp, path)
                return True
            except OSError as e:
                _log(f"[storage] 写入 {name} 失败: {e}", "error")
                return False

    def delete(self, name: str) -> bool:
        with self._lock:
            try:
                os.remove(self._path(name))
                return True
            except FileNotFoundError:
                return True
            except OSError as e:
                _log(f"[storage] 删除 {name} 失败: {e}", "error")
                return False

    def exists(self, name: str) -> bool:
        return os.path.exists(self._path(name))


# ─────────────────────────────────────────────────────────────
# CloudBase 云数据库后端（云托管 / 多实例态）
# ─────────────────────────────────────────────────────────────

class CloudDBStore(KVStore):
    """
    经云函数 HTTP 接口读写 CloudBase 集合，实现多实例共享 + 重启不丢。

    数据模型：集合 bot_kv，一条文档一个逻辑文件
        { _id: "<name>", name: "<name>", value: <任意 JSON>, updated_at: <ts> }

    需要云函数侧支持三个 action（已在 qq-bot-api 中补齐）：
        kv/get     { name }            -> { code, data: { value } }
        kv/set     { name, value }     -> { code }
        kv/delete  { name }            -> { code }

    容错设计：云端不可达时降级到 LocalJSONStore（容器内临时盘），
    保证「网络抖动不会让业务直接崩」，同时打 warning 便于排查。
    """

    def __init__(self, api_url: Optional[str] = None, timeout: float = 10.0,
                 fallback: Optional[KVStore] = None):
        self.api_url = api_url or os.environ.get("MINIPROGRAM_API_URL", "")
        self.timeout = timeout
        self._fallback = fallback or LocalJSONStore()
        self._cache: Dict[str, Any] = {}
        self._cache_ts: Dict[str, float] = {}
        self._cache_ttl = float(os.environ.get("STORAGE_CACHE_TTL", "5"))
        self._lock = threading.RLock()
        if not self.api_url:
            _log("[storage] CloudDBStore 未配置 MINIPROGRAM_API_URL，"
                 "将始终使用本地回退", "warning")

    def _post(self, action: str, payload: Dict[str, Any]) -> Optional[Dict]:
        """同步 HTTP 调用云函数。故意用同步 httpx，避免污染纯业务函数。"""
        if not self.api_url:
            return None
        try:
            import httpx
            with httpx.Client(timeout=self.timeout) as client:
                resp = client.post(
                    self.api_url,
                    json={"action": action, **payload},
                    headers={"Content-Type": "application/json"},
                )
                resp.raise_for_status()
                return resp.json()
        except Exception as e:
            _log(f"[storage] 云端 {action} 失败，降级本地: {e}", "warning")
            return None

    def read(self, name: str, default: Any = None) -> Any:
        with self._lock:
            ts = self._cache_ts.get(name, 0)
            if ts and (time.time() - ts) < self._cache_ttl:
                return self._cache.get(name, default)

        res = self._post("kv/get", {"name": name})
        if res and res.get("code") == 0:
            value = (res.get("data") or {}).get("value", default)
            with self._lock:
                self._cache[name] = value
                self._cache_ts[name] = time.time()
            return value
        return self._fallback.read(name, default=default)

    def write(self, name: str, value: Any) -> bool:
        res = self._post("kv/set", {"name": name, "value": value})
        ok = bool(res and res.get("code") == 0)
        # 无论云端成功与否都写一份本地，作为离线快照 / 读降级数据源
        self._fallback.write(name, value)
        with self._lock:
            self._cache[name] = value
            self._cache_ts[name] = time.time()
        return ok

    def delete(self, name: str) -> bool:
        res = self._post("kv/delete", {"name": name})
        self._fallback.delete(name)
        with self._lock:
            self._cache.pop(name, None)
            self._cache_ts.pop(name, None)
        return bool(res and res.get("code") == 0)

    def exists(self, name: str) -> bool:
        return self.read(name, default=None) is not None


# ─────────────────────────────────────────────────────────────
# 工厂
# ─────────────────────────────────────────────────────────────

_store_singleton: Optional[KVStore] = None
_factory_lock = threading.Lock()


def get_store() -> KVStore:
    """
    获取全局存储实例（单例）。

    后端由环境变量 STORAGE_BACKEND 决定：
        local（默认）/ cloud
    """
    global _store_singleton
    if _store_singleton is not None:
        return _store_singleton

    with _factory_lock:
        if _store_singleton is not None:
            return _store_singleton

        backend = os.environ.get("STORAGE_BACKEND", "local").strip().lower()
        if backend in ("cloud", "clouddb", "cloudbase"):
            _store_singleton = CloudDBStore()
            _log("[storage] 后端 = CloudDBStore（云数据库 + 本地降级）")
        else:
            _store_singleton = LocalJSONStore()
            _log("[storage] 后端 = LocalJSONStore（本地 data/*.json）")
        return _store_singleton


def reset_store() -> None:
    """重置单例（仅供测试或运行期切后端使用）。"""
    global _store_singleton
    with _factory_lock:
        _store_singleton = None
