# -*- coding: utf-8 -*-
"""
插件文件监视器（运行时自动检测 + 热重载）

不依赖第三方 watchdog 库（避免打包体积膨胀与跨平台依赖），用轻量轮询：
- 后台线程每 N 秒比对 plugins/ 与 src/modules/ 各插件入口文件的 mtime 快照
- 发现 added / changed / removed 三类变更即触发对应动作：
    added   → third_party_loader.hot_load_plugin
    changed → hot_load_plugin（重载）
    removed → unload_plugin（自动清理注册表）
- 动作后写 data/plugin_watch.log（变更审计）+ 通知 GUI 刷新功能列表（经 gui_bridge）

线程安全：所有 router 操作在主线程事件循环外进行，但 router 本身是进程内
单例数据结构；项目已采用 asyncio，建议在事件循环里调度热重载以避免竞态。
这里用简单锁 + 直接调用（GIL 下 dict 操作安全），并在 main.py 启动时挂到 loop。
"""
import threading
import time
from pathlib import Path

from src.utils.logger import logger
from src.modules.third_party_loader import (
    snapshot_now, diff_snapshot, hot_load_plugin, unload_plugin,
)

# 监视间隔（秒）
WATCH_INTERVAL = 3.0

_watcher_thread = None
_running = False
_prev_snapshot: dict = {}        # 第三方插件快照（plugins/ 下）
_prev_builtin: dict = {}         # 内置模块快照（src/modules/<name>/commands.py）
_lock = threading.Lock()
_on_change_callback = None


def _audit_log(plugin: str, action: str, detail: str = ""):
    """写变更审计到 data/plugin_watch.log（不依赖 bot.log，独立可追溯）。"""
    try:
        from src.utils.config import data_dir
        log_path = data_dir() / "plugin_watch.log"
        ts = time.strftime("%Y-%m-%d %H:%M:%S")
        line = f"{ts} | {action} | {plugin} | {detail}\n"
        with open(log_path, "a", encoding="utf-8") as f:
            f.write(line)
    except Exception:
        pass


def _notify_gui():
    """通知 GUI 刷新功能列表（经 gui_bridge 的 reload_modules 或专用 op）。"""
    try:
        if _on_change_callback is not None:
            _on_change_callback()
    except Exception as e:
        logger.debug(f"[监视器] GUI 通知失败：{e}")


def _handle_diff(diff: dict):
    """处理一次第三方插件快照 diff：加载新增/变更，卸载移除。"""
    for name in diff.get("added", []):
        st = hot_load_plugin(name, silent=False)
        _audit_log(name, "ADDED", f"ok={st['ok']} cmd={st['commands']} err={st['error']}")
        logger.info(f"[监视器] 检测到新插件：{name}，已热加载")
    for name in diff.get("changed", []):
        st = hot_load_plugin(name, silent=False)
        _audit_log(name, "CHANGED", f"ok={st['ok']} cmd={st['commands']} err={st['error']}")
        logger.info(f"[监视器] 插件变更重载：{name}")
    for name in diff.get("removed", []):
        unload_plugin(name)
        _audit_log(name, "REMOVED", "自动卸载")
        logger.info(f"[监视器] 插件已移除：{name}")
    if any([diff.get("added"), diff.get("changed"), diff.get("removed")]):
        _notify_gui()


def _handle_builtin_diff(prev: dict, now: dict):
    """处理内置模块 commands.py 的 mtime 变更（仅真实 changed 才重载，不处理 removed）。

    内置模块由 MODULE_ORDER 驱动，不属于「用户复制即生效」的第三方插件体系，
    不应被 naive 的 removed 逻辑反复卸载；这里只关注开发期的改文件热重载。
    """
    changed = [n for n in now if n in prev and now[n] != prev[n]]
    if not changed:
        return
    # 内置模块变更：记录审计 + 重建门禁（命令在 import 期已注册，门禁按启用态重建即可）
    try:
        from src.modules.command_router import router
        for name in changed:
            _audit_log(name, "BUILTIN_CHANGED", f"mtime={now[name]:.3f}")
            logger.info(f"[监视器] 内置模块变更：{name}，重建门禁")
        router.apply_module_gates()
        _notify_gui()
    except Exception as e:
        logger.error(f"[监视器] 内置模块热重载异常：{e}")


def _watch_loop():
    """轮询主循环（后台线程）。"""
    global _prev_snapshot, _prev_builtin, _running
    logger.info(f"[监视器] 启动，间隔 {WATCH_INTERVAL}s，监控 plugins/ 与 src/modules/")
    while _running:
        try:
            with _lock:
                # 第三方插件快照（plugins/ 下，独立）
                now = snapshot_now()
                # 内置模块快照（src/modules/<name>/commands.py，独立）
                now_builtin = _snapshot_builtin()
                diff = diff_snapshot(_prev_snapshot)
                if diff["added"] or diff["changed"] or diff["removed"]:
                    _prev_snapshot = now
                # 内置快照始终按当前值更新，避免 removed 误判
                _prev_builtin = now_builtin
            if diff["added"] or diff["changed"] or diff["removed"]:
                _handle_diff(diff)
            _handle_builtin_diff(_prev_builtin, now_builtin)
        except Exception as e:
            logger.error(f"[监视器] 轮询异常：{e}")
        time.sleep(WATCH_INTERVAL)
    logger.info("[监视器] 已停止")


def _snapshot_builtin() -> dict:
    """监控内置模块 commands.py 的 mtime（用于开发期热改）。"""
    snap = {}
    try:
        from src.modules.module_map import MODULE_ORDER
        base = Path(__file__).resolve().parent
        for name in MODULE_ORDER:
            p = base / name / "commands.py"
            try:
                snap[f"_builtin_{name}"] = p.stat().st_mtime
            except Exception:
                snap[f"_builtin_{name}"] = 0
    except Exception:
        pass
    return snap


def start_watcher(on_change_callback=None):
    """启动监视器后台线程（幂等）。on_change_callback 用于通知 GUI 刷新。"""
    global _watcher_thread, _running, _prev_snapshot, _on_change_callback
    if _running:
        return
    _on_change_callback = on_change_callback
    _prev_snapshot = snapshot_now()          # 仅第三方插件
    _prev_builtin = _snapshot_builtin()      # 仅内置模块，独立快照
    _running = True
    _watcher_thread = threading.Thread(target=_watch_loop, name="plugin-watcher",
                                       daemon=True)
    _watcher_thread.start()


def stop_watcher():
    """停止监视器。"""
    global _running
    _running = False


def is_running() -> bool:
    return _running
