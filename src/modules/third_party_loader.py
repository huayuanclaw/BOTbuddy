# -*- coding: utf-8 -*-
"""
第三方插件加载器（用户侧可扩展层）

现在复用 plugin_registry 的统一 Plugin 抽象：
  - 扫描 plugins/ 目录生成标准 manifest；
  - 加载前进行依赖检查、冲突检测；
  - 支持标准化导出插件包；
  - 保留「复制即生效」的热插拔体验。

与内置模块共享同一套命令路由与模块门禁，行为一致。
"""
import importlib
import os
import shutil
import sys
import tempfile
import time
import zipfile
from pathlib import Path
from typing import List, Optional

from src.modules.command_router import router
from src.modules.plugin_api import command as _command_decorator  # noqa: F401 供插件 import
from src.modules.plugin_registry import (
    THIRD_PARTY_PLUGINS_DIR,
    Plugin,
    PluginValidationError,
    discover_plugins,
    export_plugin,
    get_plugin,
    init_registry,
    load_third_party_plugin,
    list_plugins,
    unload_plugin,
    validate_all,
    _plugin_registry,
)
from src.utils.logger import logger


# 已加载插件的 mtime 快照： {plugin_name: mtime}
_loaded_snapshot: dict = {}

# 加载结果缓存： {plugin_name: {"ok": bool, "error": str, "commands": int}}
_plugin_status: dict = {}


def _plugin_names() -> list:
    """列出 plugins/ 下所有（看起来像插件的）子目录名。"""
    if not THIRD_PARTY_PLUGINS_DIR.exists():
        return []
    names = []
    for p in THIRD_PARTY_PLUGINS_DIR.iterdir():
        if p.is_dir() and not p.name.startswith("_") and not p.name.startswith("."):
            if (p / "plugin.py").exists() or (p / "commands.py").exists():
                names.append(p.name)
    return sorted(names)


def load_third_party_plugins() -> dict:
    """启动期加载全部第三方插件（在 load_plugins 之后调用）。

    返回 {plugin_name: {"ok": bool, "error": str, "commands": int}}。
    """
    # 先刷新注册表（新增/删除插件可能已发生）
    discover_plugins(include_builtin=False, include_third_party=True)

    results = {}
    # 拓扑顺序加载
    for plugin in list_plugins(include_builtin=False):
        pid = plugin.manifest.id
        res = load_third_party_plugin(pid)
        results[pid] = res
        _plugin_status[pid] = res
        if res["ok"]:
            logger.info(f"[插件] 热加载成功：{pid}（{res.get('commands', 0)} 条命令注册）")
        else:
            logger.error(f"[插件] 加载失败：{pid}: {res.get('error', '')}")

    if results:
        logger.info(f"[插件] 第三方插件加载完成：{sum(v['ok'] for v in results.values())}"
                    f"/{len(results)} 成功")
    return results


def hot_load_plugin(name: str, silent: bool = True) -> dict:
    """热加载（或重载）单个第三方插件，无需重启。

    现在复用 plugin_registry：先校验依赖/冲突，再 import/reload。
    """
    # 确保该插件在注册表中
    plugin = get_plugin(name)
    if not plugin:
        discover_plugins(include_builtin=False, include_third_party=True)
        plugin = get_plugin(name)
    if not plugin:
        msg = f"插件 {name} 未在注册表中发现"
        logger.error(f"[插件] {msg}")
        _plugin_status[name] = {"ok": False, "error": msg, "commands": 0}
        return {"ok": False, "error": msg, "commands": 0}

    res = load_third_party_plugin(name)
    _plugin_status[name] = res

    # 更新 mtime 快照
    mod_path = THIRD_PARTY_PLUGINS_DIR / name
    entry = plugin.manifest.entry
    entry_path = mod_path / entry
    if not entry_path.exists():
        entry_path = mod_path / "plugin.py" if (mod_path / "plugin.py").exists() else mod_path / "commands.py"
    try:
        _loaded_snapshot[name] = entry_path.stat().st_mtime
    except Exception:
        _loaded_snapshot[name] = time.time()

    if not silent:
        logger.info(f"[插件] 热加载结果：{name} ok={res['ok']} cmds={res.get('commands', 0)}")
    return res


def unload_plugin(name: str) -> bool:
    """卸载插件：复用 plugin_registry 的卸载逻辑。"""
    res = unload_plugin(name)
    _plugin_status.pop(name, None)
    _loaded_snapshot.pop(name, None)
    return res.get("ok", False)


def plugin_status() -> dict:
    """返回所有第三方插件的加载状态（供 GUI /reload / 功能列表展示）。"""
    # 与注册表同步
    discover_plugins(include_builtin=False, include_third_party=True)
    out = {}
    for plugin in list_plugins(include_builtin=False):
        pid = plugin.manifest.id
        st = _plugin_status.get(pid, {"ok": plugin.loaded, "error": plugin.error,
                                      "commands": plugin.command_count})
        out[pid] = st
    return out


def snapshot_now() -> dict:
    """返回当前 plugins/ 下各插件入口文件的 mtime（供 watcher 比对）。"""
    snap = {}
    for plugin in list_plugins(include_builtin=False):
        name = plugin.manifest.id
        p = plugin.path / plugin.manifest.entry
        if not p.exists():
            p = plugin.path / "plugin.py" if (plugin.path / "plugin.py").exists() else plugin.path / "commands.py"
        try:
            snap[name] = p.stat().st_mtime
        except Exception:
            snap[name] = 0
    return snap


def diff_snapshot(prev: dict) -> dict:
    """比对前后快照，返回 {added, changed, removed} 三类插件名列表。"""
    now = snapshot_now()
    added = [n for n in now if n not in prev]
    changed = [n for n in now if n in prev and now[n] != prev[n]]
    removed = [n for n in prev if n not in now]
    return {"added": added, "changed": changed, "removed": removed}


# ─── 标准化导入 ─────────────────────────────────────────────
def import_plugin_from_zip(zip_path: Path,
                           target_dir: Optional[Path] = None,
                           auto_rename: bool = True) -> dict:
    """从 zip 包导入第三方插件：校验 → 解压 → 落库 → 可选热加载。

    返回 {"ok": bool, "plugin_id": str, "error": str, "path": Path}。
    """
    import tempfile
    target_dir = target_dir or THIRD_PARTY_PLUGINS_DIR
    target_dir.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory(prefix="qqbot_plugin_") as tmp:
        tmp_path = Path(tmp)
        with zipfile.ZipFile(zip_path, "r") as zf:
            zf.extractall(tmp_path)

        # 定位插件根目录（优先找含 manifest.yaml / plugin.py / commands.py 的最深层）
        candidates = []
        for root, dirs, files in os.walk(tmp_path):
            if "manifest.yaml" in files or "plugin.py" in files or "commands.py" in files:
                candidates.append(Path(root))
        if not candidates:
            return {"ok": False, "error": "压缩包内未找到 manifest.yaml / plugin.py / commands.py",
                    "plugin_id": "", "path": None}

        candidates.sort(key=lambda p: (-len(p.parts), len(str(p))))
        src = candidates[0]
        manifest_path = src / "manifest.yaml"

        # 读取 manifest 获取 id
        plugin_id = src.name
        if manifest_path.exists():
            try:
                import yaml
                m = yaml.safe_load(manifest_path.read_text(encoding="utf-8")) or {}
                plugin_id = m.get("id") or m.get("name") or src.name
            except Exception:
                pass

        plugin_id = _sanitize_plugin_id(plugin_id)
        dest = target_dir / plugin_id
        if auto_rename and dest.exists():
            dest = _unique_plugin_path(plugin_id, target_dir)
            plugin_id = dest.name

        shutil.copytree(src, dest)

        # 重新扫描并校验
        discover_plugins(include_builtin=False, include_third_party=True)
        ok, errors = validate_all({k: v for k, v in _plugin_registry.items() if not v.manifest.builtin})
        if not ok:
            # 校验失败，删除已复制目录
            shutil.rmtree(dest, ignore_errors=True)
            return {"ok": False, "error": "；".join(errors), "plugin_id": plugin_id, "path": None}

        # 热加载
        res = load_third_party_plugin(plugin_id)
        return {
            "ok": res.get("ok", False),
            "plugin_id": plugin_id,
            "error": res.get("error", ""),
            "path": dest,
        }


def import_plugin_from_dir(src_dir: Path,
                           target_dir: Optional[Path] = None,
                           auto_rename: bool = True) -> dict:
    """从文件夹导入第三方插件。"""
    src_dir = Path(src_dir)
    target_dir = target_dir or THIRD_PARTY_PLUGINS_DIR
    target_dir.mkdir(parents=True, exist_ok=True)

    if not src_dir.is_dir():
        return {"ok": False, "error": "所选路径不是文件夹", "plugin_id": "", "path": None}

    manifest_path = src_dir / "manifest.yaml"
    plugin_id = src_dir.name
    if manifest_path.exists():
        try:
            import yaml
            m = yaml.safe_load(manifest_path.read_text(encoding="utf-8")) or {}
            plugin_id = m.get("id") or m.get("name") or src_dir.name
        except Exception:
            pass

    plugin_id = _sanitize_plugin_id(plugin_id)
    dest = target_dir / plugin_id
    if auto_rename and dest.exists():
        dest = _unique_plugin_path(plugin_id, target_dir)
        plugin_id = dest.name

    shutil.copytree(src_dir, dest)

    discover_plugins(include_builtin=False, include_third_party=True)
    ok, errors = validate_all({k: v for k, v in _plugin_registry.items() if not v.manifest.builtin})
    if not ok:
        shutil.rmtree(dest, ignore_errors=True)
        return {"ok": False, "error": "；".join(errors), "plugin_id": plugin_id, "path": None}

    res = load_third_party_plugin(plugin_id)
    return {
        "ok": res.get("ok", False),
        "plugin_id": plugin_id,
        "error": res.get("error", ""),
        "path": dest,
    }


def _sanitize_plugin_id(name: str) -> str:
    """把任意名称转为合法 Python 包名。"""
    import re
    s = re.sub(r'[^\w\-_]', "_", name).strip("_")
    if not s:
        s = "imported_plugin"
    return s


def _unique_plugin_path(name: str, target_dir: Path) -> Path:
    """若 target_dir 下已存在同名目录，自动加 _1 / _2。"""
    if not (target_dir / name).exists():
        return target_dir / name
    i = 1
    while (target_dir / f"{name}_{i}").exists():
        i += 1
    return target_dir / f"{name}_{i}"


# ─── 标准化导出 ─────────────────────────────────────────────
def export_plugin_package(plugin_id: str, output_dir: Path) -> Path:
    """导出单个插件为标准 zip 包（支持内置模块与第三方插件）。"""
    return export_plugin(plugin_id, output_dir)


def export_plugins_package(plugin_ids: List[str], output_dir: Path) -> Path:
    """批量导出多个插件到一个 zip 包。"""
    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    ts = time.strftime("%Y%m%d-%H%M%S")
    zip_path = output_dir / f"qqbot-plugins-{ts}.zip"

    # 使用系统临时目录存放中间 zip，避免污染 output_dir 的父目录
    tmp_root = Path(tempfile.mkdtemp(prefix="qqbot_export_"))
    try:
        with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zf:
            for pid in plugin_ids:
                plugin = get_plugin(pid)
                if not plugin:
                    continue
                # 重新导出并合并
                tmp_zip = export_plugin(pid, tmp_root / pid)
                with zipfile.ZipFile(tmp_zip, "r") as tmp:
                    for item in tmp.namelist():
                        zf.writestr(item, tmp.read(item))
    finally:
        shutil.rmtree(tmp_root, ignore_errors=True)

    return zip_path
