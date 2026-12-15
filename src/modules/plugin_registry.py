# -*- coding: utf-8 -*-
"""
统一插件注册中心（Plugin Registry）

把「内置功能模块（src/modules/<name>/）」与「第三方扩展插件（plugins/<name>/）」
抽象为同一套 Plugin 对象，提供：
  - 扫描发现（内置 / 第三方）
  - manifest 解析与校验
  - 依赖检查、冲突检测、循环依赖检测
  - 标准化加载 / 卸载 / 重载
  - 导出插件包（zip）

设计原则：
  - 不破坏现有 @command 自注册机制；
  - 内置模块继续走 plugin_loader，但先由本注册中心构建 manifest；
  - 第三方插件继续走 third_party_loader，但加载前由本中心校验依赖/冲突。
"""
from __future__ import annotations

import importlib
import os
import sys
import time
import zipfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Dict, List, Optional, Set, Tuple

from src.modules.command_router import router
from src.modules.module_map import MODULE_META, MODULE_ORDER
from src.utils.config import config
from src.utils.logger import logger


# ─── 路径常量 ───────────────────────────────────────────────
_PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent
BUILTIN_MODULES_DIR = _PROJECT_ROOT / "src" / "modules"
THIRD_PARTY_PLUGINS_DIR = _PROJECT_ROOT / "plugins"


# ─── 数据模型 ───────────────────────────────────────────────
@dataclass
class PluginDependency:
    """插件依赖声明。"""
    plugin_id: str
    version_spec: Optional[str] = None  # 暂支持 "*" 或具体版本，后续扩展 semver

    def __str__(self) -> str:
        if self.version_spec and self.version_spec != "*":
            return f"{self.plugin_id} ({self.version_spec})"
        return self.plugin_id


@dataclass
class PluginManifest:
    """标准插件 manifest 对象。"""
    id: str
    name: str
    version: str
    author: str
    category: str
    description: str
    builtin: bool = False
    module: Optional[str] = None
    entry: str = "plugin.py"
    dependencies: List[PluginDependency] = field(default_factory=list)
    conflicts: List[str] = field(default_factory=list)
    provides: List[str] = field(default_factory=list)
    config: dict = field(default_factory=dict)
    auto_generated: bool = False
    raw: dict = field(default_factory=dict, repr=False)

    @property
    def display_name(self) -> str:
        return self.name or self.id

    def to_dict(self) -> dict:
        """序列化为标准 manifest.yaml 字典。"""
        return {
            "id": self.id,
            "name": self.name,
            "version": self.version,
            "author": self.author,
            "category": self.category,
            "description": self.description,
            "builtin": self.builtin,
            "module": self.module,
            "entry": self.entry,
            "dependencies": [
                {"plugin": d.plugin_id, "version": d.version_spec or "*"}
                for d in self.dependencies
            ],
            "conflicts": list(self.conflicts),
            "provides": list(self.provides),
            "config": dict(self.config),
            "auto_generated": self.auto_generated,
        }


@dataclass
class Plugin:
    """插件实例（运行时）。"""
    manifest: PluginManifest
    path: Path                      # 插件目录绝对路径
    loaded: bool = False
    error: str = ""
    module_obj: Optional[Any] = None  # 导入后的 Python 模块对象（第三方）
    command_count: int = 0


# 类型占位，避免 typing 循环引用
from typing import Any


# ─── 全局注册表 ─────────────────────────────────────────────
_plugin_registry: Dict[str, Plugin] = {}
_registry_lock = False  # 简单自旋锁标志（GIL 下 dict 操作原子，足够）


def _lock():
    global _registry_lock
    # 极小概率竞态，用 busy-wait 即可
    while _registry_lock:
        time.sleep(0.001)
    _registry_lock = True


def _unlock():
    global _registry_lock
    _registry_lock = False


# ─── manifest 解析 ──────────────────────────────────────────
def _parse_dependency(raw: Any) -> PluginDependency:
    if isinstance(raw, str):
        return PluginDependency(plugin_id=raw.strip(), version_spec="*")
    if isinstance(raw, dict):
        return PluginDependency(
            plugin_id=str(raw.get("plugin", raw.get("id", ""))).strip(),
            version_spec=str(raw.get("version", "*")).strip() or "*",
        )
    return PluginDependency(plugin_id=str(raw), version_spec="*")


def _normalize_manifest(data: dict, plugin_id: str, path: Path,
                        builtin: bool = False) -> PluginManifest:
    """把任意 manifest 字典规范化为 PluginManifest。"""
    # 名称兜底
    name = data.get("name") or data.get("id") or plugin_id
    category = data.get("category", "custom")
    if category not in ["core", "news", "plant_care", "garden_game",
                        "community", "channel", "group", "menu_panel", "custom"]:
        category = "custom"

    # 依赖解析
    deps_raw = data.get("dependencies") or []
    if not isinstance(deps_raw, list):
        deps_raw = []
    deps = [_parse_dependency(d) for d in deps_raw]

    # 冲突解析
    conflicts_raw = data.get("conflicts") or []
    if not isinstance(conflicts_raw, list):
        conflicts_raw = []
    conflicts = [str(c).strip() for c in conflicts_raw if str(c).strip()]

    # provides：模块提供的命令/能力
    provides_raw = data.get("provides") or []
    if not isinstance(provides_raw, list):
        provides_raw = []
    provides = [str(p).strip() for p in provides_raw if str(p).strip()]

    # config
    cfg = data.get("config") or {}
    if not isinstance(cfg, dict):
        cfg = {}

    return PluginManifest(
        id=data.get("id") or plugin_id,
        name=name,
        version=str(data.get("version", "1.0.0")),
        author=str(data.get("author", "unknown")),
        category=category,
        description=str(data.get("description", "")),
        builtin=builtin,
        module=data.get("module") if not builtin else (data.get("module") or plugin_id),
        entry=str(data.get("entry", "plugin.py")),
        dependencies=deps,
        conflicts=conflicts,
        provides=provides,
        config=cfg,
        auto_generated=bool(data.get("auto_generated", False)),
        raw=dict(data),
    )


def _load_manifest(plugin_id: str, path: Path, builtin: bool = False) -> Optional[PluginManifest]:
    """读取插件目录下的 manifest.yaml；缺失时自动生成一个最小 manifest。"""
    manifest_path = path / "manifest.yaml"
    if manifest_path.exists():
        try:
            import yaml
            data = yaml.safe_load(manifest_path.read_text(encoding="utf-8")) or {}
            data["id"] = data.get("id", plugin_id)
            return _normalize_manifest(data, plugin_id, path, builtin=builtin)
        except Exception as e:
            logger.warning(f"[插件注册] manifest 解析失败 {plugin_id}: {e}")
            # 继续自动生成

    # 自动生成 manifest（内置模块用 MODULE_META，第三方用 id 兜底）
    auto = _auto_manifest(plugin_id, path, builtin=builtin)
    try:
        import yaml
        manifest_path.write_text(
            yaml.safe_dump(auto.to_dict(), allow_unicode=True,
                           default_flow_style=False, sort_keys=False),
            encoding="utf-8",
        )
    except Exception as e:
        logger.debug(f"[插件注册] 自动生成 manifest 写入失败 {plugin_id}: {e}")
    return auto


def _auto_manifest(plugin_id: str, path: Path, builtin: bool = False) -> PluginManifest:
    """为没有 manifest 的插件生成最小 manifest。"""
    meta = MODULE_META.get(plugin_id, {})
    name = meta.get("name") or plugin_id
    desc = meta.get("desc", "")
    category = plugin_id if plugin_id in MODULE_ORDER else "custom"

    # 静态提取命令（如果目录里有 plugin.py / commands.py）
    provides: List[str] = []
    entry = "plugin.py"
    for candidate in ["plugin.py", "commands.py"]:
        src = path / candidate
        if src.exists():
            entry = candidate
            try:
                from src.modules.llm_plugin_descriptor import _extract_commands_static
                cmds = _extract_commands_static(src.read_text(encoding="utf-8"))
                provides = [c["name"] for c in cmds]
            except Exception:
                pass
            break

    return PluginManifest(
        id=plugin_id,
        name=name,
        version="1.0.0",
        author="builtin" if builtin else "unknown",
        category=category,
        description=desc,
        builtin=builtin,
        module=plugin_id if builtin else None,
        entry=entry,
        dependencies=[],
        conflicts=[],
        provides=provides,
        config={"enabled": True},
        auto_generated=True,
    )


# ─── 扫描发现 ───────────────────────────────────────────────
def _builtin_plugin_ids() -> List[str]:
    """返回内置模块目录中符合插件包的子目录名（按 MODULE_ORDER）。"""
    return [name for name in MODULE_ORDER
            if (BUILTIN_MODULES_DIR / name / "__init__.py").exists()
            or (BUILTIN_MODULES_DIR / name / "commands.py").exists()]


def _third_party_plugin_ids() -> List[str]:
    """返回 plugins/ 下看起来像插件的目录名。"""
    if not THIRD_PARTY_PLUGINS_DIR.exists():
        return []
    names = []
    for p in THIRD_PARTY_PLUGINS_DIR.iterdir():
        if p.is_dir() and not p.name.startswith("_") and not p.name.startswith("."):
            if (p / "plugin.py").exists() or (p / "commands.py").exists():
                names.append(p.name)
    return sorted(names)


def discover_plugins(include_builtin: bool = True,
                     include_third_party: bool = True) -> Dict[str, Plugin]:
    """扫描并返回所有发现但不一定加载的插件对象（key = plugin_id）。"""
    discovered: Dict[str, Plugin] = {}

    if include_builtin:
        for pid in _builtin_plugin_ids():
            path = BUILTIN_MODULES_DIR / pid
            manifest = _load_manifest(pid, path, builtin=True)
            discovered[pid] = Plugin(manifest=manifest, path=path)

    if include_third_party:
        for pid in _third_party_plugin_ids():
            path = THIRD_PARTY_PLUGINS_DIR / pid
            manifest = _load_manifest(pid, path, builtin=False)
            # 若与内置模块同名，第三方优先？这里加个 _third 后缀避免覆盖
            real_id = pid
            if real_id in discovered:
                real_id = f"{pid}_plugin"
                manifest.id = real_id
            discovered[real_id] = Plugin(manifest=manifest, path=path)

    return discovered


# ─── 依赖/冲突校验 ──────────────────────────────────────────
def _detect_circular_deps(plugins: Dict[str, Plugin],
                          selected: Optional[Set[str]] = None) -> List[List[str]]:
    """检测循环依赖，返回所有环。"""
    graph = {pid: [d.plugin_id for d in p.manifest.dependencies]
             for pid, p in plugins.items()
             if selected is None or pid in selected}
    cycles: List[List[str]] = []
    visited: Set[str] = set()
    rec_stack: List[str] = []
    rec_set: Set[str] = set()

    def dfs(node: str):
        visited.add(node)
        rec_stack.append(node)
        rec_set.add(node)
        for dep in graph.get(node, []):
            if dep not in visited:
                dfs(dep)
            elif dep in rec_set:
                idx = rec_stack.index(dep)
                cycles.append(rec_stack[idx:] + [dep])
        rec_stack.pop()
        rec_set.remove(node)

    for node in graph:
        if node not in visited:
            dfs(node)
    return cycles


class PluginValidationError(Exception):
    """插件校验失败异常。"""
    pass


def validate_plugin(plugin: Plugin,
                    loaded_ids: Optional[Set[str]] = None,
                    all_plugins: Optional[Dict[str, Plugin]] = None) -> Tuple[bool, str]:
    """校验单个插件：依赖存在、无冲突、命令不重复等。返回 (ok, message)。"""
    loaded_ids = loaded_ids or set()
    all_plugins = all_plugins or _plugin_registry

    manifest = plugin.manifest

    # 1. 冲突检测
    for cid in manifest.conflicts:
        if cid in loaded_ids:
            return False, f"冲突检测失败：与已加载插件 '{cid}' 冲突"
        # 若冲突项是自己，也拒绝
        if cid == manifest.id:
            return False, "冲突列表不能包含自身"

    # 2. 依赖存在性检测（软依赖：若未加载则警告但不阻断；硬依赖则阻断）
    missing = []
    for dep in manifest.dependencies:
        if dep.plugin_id not in all_plugins and dep.plugin_id not in loaded_ids:
            missing.append(str(dep))
    if missing:
        return False, f"缺少依赖插件：{', '.join(missing)}"

    # 3. manifest 字段校验
    if not manifest.id:
        return False, "manifest 缺少 id"
    if not manifest.name:
        return False, "manifest 缺少 name"

    return True, ""


def validate_all(plugins: Dict[str, Plugin]) -> Tuple[bool, List[str]]:
    """批量校验并检测循环依赖。"""
    errors: List[str] = []
    ids = set(plugins.keys())

    for pid, p in plugins.items():
        ok, msg = validate_plugin(p, loaded_ids=set(), all_plugins=plugins)
        if not ok:
            errors.append(f"[{pid}] {msg}")

    cycles = _detect_circular_deps(plugins)
    for c in cycles:
        errors.append(f"[循环依赖] {' -> '.join(c)}")

    return len(errors) == 0, errors


# ─── 加载 / 卸载 / 重载 ─────────────────────────────────────
def load_builtin_plugin(plugin_id: str) -> dict:
    """加载单个内置模块插件（走 importlib + @command 自注册）。"""
    plugin = _plugin_registry.get(plugin_id)
    if not plugin:
        return {"ok": False, "error": f"未在注册表中找到插件 {plugin_id}"}
    if plugin.manifest.builtin is False:
        return {"ok": False, "error": f"{plugin_id} 不是内置模块插件"}

    try:
        importlib.import_module(f"src.modules.{plugin_id}")
        plugin.loaded = True
        plugin.error = ""
        # 统计该模块命令数
        plugin.command_count = sum(
            1 for r in router._registrations if r["module"] == plugin_id
        )
        return {"ok": True, "commands": plugin.command_count}
    except Exception as e:
        plugin.error = f"{type(e).__name__}: {e}"
        logger.error(f"[插件注册] 内置模块加载失败 {plugin_id}: {plugin.error}")
        return {"ok": False, "error": plugin.error}


def load_third_party_plugin(plugin_id: str) -> dict:
    """加载单个第三方插件（复用 third_party_loader 逻辑，但先校验）。"""
    plugin = _plugin_registry.get(plugin_id)
    if not plugin:
        return {"ok": False, "error": f"未在注册表中找到插件 {plugin_id}"}
    if plugin.manifest.builtin is True:
        return {"ok": False, "error": f"{plugin_id} 是内置模块插件"}

    # 依赖/冲突校验（基于当前已加载集合）
    loaded_ids = {p.manifest.id for p in _plugin_registry.values() if p.loaded}
    ok, msg = validate_plugin(plugin, loaded_ids=loaded_ids)
    if not ok:
        plugin.error = msg
        return {"ok": False, "error": msg}

    entry = plugin.manifest.entry
    if not (plugin.path / entry).exists():
        # 兼容 plugin.py / commands.py
        if (plugin.path / "plugin.py").exists():
            entry = "plugin.py"
        elif (plugin.path / "commands.py").exists():
            entry = "commands.py"
        else:
            return {"ok": False, "error": "插件入口文件缺失"}

    module_dotted = f"plugins.{plugin_id}.{entry.replace('.py', '')}"
    try:
        if module_dotted in sys.modules:
            importlib.reload(sys.modules[module_dotted])
        else:
            importlib.import_module(module_dotted)
        router.apply_module_gates()
        plugin.loaded = True
        plugin.error = ""
        plugin.command_count = sum(
            1 for r in router._registrations if r["module"] == plugin_id
        )
        return {"ok": True, "commands": plugin.command_count}
    except Exception as e:
        plugin.error = f"{type(e).__name__}: {e}"
        return {"ok": False, "error": plugin.error}


def unload_plugin(plugin_id: str) -> dict:
    """卸载插件（内置模块不真正卸载，只重建门禁；第三方可卸载）。"""
    plugin = _plugin_registry.get(plugin_id)
    if not plugin:
        return {"ok": False, "error": f"未找到插件 {plugin_id}"}

    if plugin.manifest.builtin:
        # 内置模块：从注册表中移除该模块的所有命令注册记录
        router._registrations = [r for r in router._registrations
                                  if r["module"] != plugin_id]
        router.apply_module_gates()
        plugin.loaded = False
        return {"ok": True, "commands": 0}

    # 第三方插件
    router._registrations = [r for r in router._registrations
                              if r["module"] != plugin_id]
    router.apply_module_gates()
    module_dotted = f"plugins.{plugin_id}.plugin"
    if module_dotted in sys.modules:
        del sys.modules[module_dotted]
    plugin.loaded = False
    plugin.error = ""
    return {"ok": True, "commands": 0}


# ─── 注册表初始化与全量加载 ─────────────────────────────────
def init_registry() -> Dict[str, Plugin]:
    """扫描并初始化注册表（不加载模块，只建立 manifest）。"""
    _lock()
    try:
        _plugin_registry.clear()
        discovered = discover_plugins()
        _plugin_registry.update(discovered)
        return dict(_plugin_registry)
    finally:
        _unlock()


def load_all_plugins() -> Dict[str, dict]:
    """按依赖拓扑顺序加载全部插件。返回 {plugin_id: result}。"""
    _lock()
    try:
        results = {}
        # 先初始化注册表
        if not _plugin_registry:
            init_registry()

        # 拓扑排序：依赖先加载
        order = _topo_sort(list(_plugin_registry.values()))

        # 先加载内置，再加载第三方（order 里已混合）
        for plugin in order:
            pid = plugin.manifest.id
            if plugin.manifest.builtin:
                results[pid] = load_builtin_plugin(pid)
            else:
                results[pid] = load_third_party_plugin(pid)
        return results
    finally:
        _unlock()


def _topo_sort(plugins: List[Plugin]) -> List[Plugin]:
    """按依赖关系拓扑排序（内置优先，同层按 id 稳定）。"""
    pid_to_plugin = {p.manifest.id: p for p in plugins}
    in_degree = {p.manifest.id: 0 for p in plugins}
    adj: Dict[str, List[str]] = {p.manifest.id: [] for p in plugins}

    for p in plugins:
        for dep in p.manifest.dependencies:
            if dep.plugin_id in pid_to_plugin:
                adj[dep.plugin_id].append(p.manifest.id)
                in_degree[p.manifest.id] += 1

    # 内置优先入队；同层按 id 字母序
    queue = sorted([pid for pid, d in in_degree.items() if d == 0],
                   key=lambda x: (0 if pid_to_plugin[x].manifest.builtin else 1, x))
    result: List[Plugin] = []
    while queue:
        pid = queue.pop(0)
        result.append(pid_to_plugin[pid])
        for nxt in sorted(adj[pid], key=lambda x: (0 if pid_to_plugin[x].manifest.builtin else 1, x)):
            in_degree[nxt] -= 1
            if in_degree[nxt] == 0:
                queue.append(nxt)
                queue.sort(key=lambda x: (0 if pid_to_plugin[x].manifest.builtin else 1, x))

    # 若有环，把剩余插件按稳定顺序追加
    if len(result) < len(plugins):
        remaining = [p for p in plugins if p not in result]
        remaining.sort(key=lambda p: (0 if p.manifest.builtin else 1, p.manifest.id))
        result.extend(remaining)
    return result


# ─── 导出插件包 ─────────────────────────────────────────────
def export_plugin(plugin_id: str, output_dir: Path,
                  include_config: bool = True) -> Path:
    """导出单个插件为标准化 zip 包。返回 zip 路径。"""
    plugin = _plugin_registry.get(plugin_id)
    if not plugin:
        raise PluginValidationError(f"插件 {plugin_id} 未注册")

    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    ts = time.strftime("%Y%m%d-%H%M%S")
    zip_path = output_dir / f"{plugin_id}-{plugin.manifest.version}-{ts}.zip"

    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zf:
        # 写入 manifest.yaml（标准化）
        import yaml
        manifest_bytes = yaml.safe_dump(
            plugin.manifest.to_dict(), allow_unicode=True,
            default_flow_style=False, sort_keys=False
        ).encode("utf-8")
        zf.writestr(f"{plugin_id}/manifest.yaml", manifest_bytes)

        # 写入源码与资源（跳过已写入的标准化 manifest.yaml）
        for root, dirs, files in os.walk(plugin.path):
            dirs[:] = [d for d in dirs if d != "__pycache__" and not d.startswith(".")]
            for f in files:
                if f.endswith((".pyc", ".pyo")):
                    continue
                if f.lower() == "manifest.yaml":
                    continue
                full = Path(root) / f
                rel = full.relative_to(plugin.path)
                arc = f"{plugin_id}/{rel.as_posix()}"
                zf.write(full, arc)

        # 可选：写入配置快照
        if include_config and plugin.manifest.module:
            mod_cfg = config.get("modules", plugin.manifest.module) or {}
            if mod_cfg:
                cfg_bytes = yaml.safe_dump(
                    {"module_config": mod_cfg}, allow_unicode=True,
                    default_flow_style=False, sort_keys=False
                ).encode("utf-8")
                zf.writestr(f"{plugin_id}/module_config.yaml", cfg_bytes)

    return zip_path


def export_plugins(plugin_ids: List[str], output_dir: Path) -> List[Path]:
    """批量导出插件包。"""
    return [export_plugin(pid, output_dir) for pid in plugin_ids]


# ─── 查询 API ───────────────────────────────────────────────
def get_plugin(plugin_id: str) -> Optional[Plugin]:
    return _plugin_registry.get(plugin_id)


def list_plugins(include_builtin: bool = True,
                 include_third_party: bool = True) -> List[Plugin]:
    """列出注册表中所有插件。"""
    items = list(_plugin_registry.values())
    if not include_builtin:
        items = [p for p in items if not p.manifest.builtin]
    if not include_third_party:
        items = [p for p in items if p.manifest.builtin]
    # 内置按 MODULE_ORDER，第三方按 id 字母序
    order_index = {name: i for i, name in enumerate(MODULE_ORDER)}
    items.sort(key=lambda p: (0 if p.manifest.builtin else 1,
                              order_index.get(p.manifest.id, 999),
                              p.manifest.id))
    return items


def plugin_summary() -> List[dict]:
    """供 GUI / API 使用的插件摘要列表。"""
    return [
        {
            "id": p.manifest.id,
            "name": p.manifest.display_name,
            "version": p.manifest.version,
            "author": p.manifest.author,
            "category": p.manifest.category,
            "description": p.manifest.description,
            "builtin": p.manifest.builtin,
            "module": p.manifest.module,
            "loaded": p.loaded,
            "error": p.error,
            "commands": p.command_count,
            "dependencies": [str(d) for d in p.manifest.dependencies],
            "conflicts": list(p.manifest.conflicts),
            "provides": list(p.manifest.provides),
            "auto_generated": p.manifest.auto_generated,
        }
        for p in list_plugins()
    ]


# ─── 模块开关与插件联动 ─────────────────────────────────────
def is_plugin_enabled(plugin_id: str) -> bool:
    """通过 config.modules 判断插件对应模块是否启用（core 始终启用）。"""
    plugin = _plugin_registry.get(plugin_id)
    if not plugin:
        return False
    module = plugin.manifest.module or plugin_id
    return config.is_module_enabled(module)


def set_plugin_enabled(plugin_id: str, enabled: bool) -> bool:
    """切换插件启用状态（对内置模块写覆盖层，对第三方直接 apply_module_gates）。"""
    plugin = _plugin_registry.get(plugin_id)
    if not plugin:
        return False
    module = plugin.manifest.module or plugin_id
    if plugin.manifest.builtin:
        return config.set_module_enabled(module, enabled)
    # 第三方插件：没有覆盖层机制，直接调整注册表？
    # 这里暂时只写覆盖层（若 module 名与内置不冲突）
    return config.set_module_enabled(module, enabled)
