# -*- coding: utf-8 -*-
"""
插件加载器（真·插件架构的装配点）

现在统一走 plugin_registry：
  1. 扫描 src/modules/ 下的内置模块包，生成标准 Plugin 与 manifest；
  2. 按依赖拓扑顺序 import 每个内置模块包；
  3. 每个包的 __init__.py 会 `from . import commands`，commands.py 在 import 时
     通过 @command 装饰器完成命令自注册——所以「加载即注册」，零集中登记。

加载失败（某包语法/依赖错误）只记日志、不中断其余插件，保证单点故障不影响全局。
"""
import importlib

from src.modules.command_router import router
from src.modules.plugin_registry import (
    init_registry,
    load_builtin_plugin,
    list_plugins,
)
from src.utils.config import config
from src.utils.logger import logger


def load_plugins() -> dict:
    """加载全部内置模块插件，返回 {模块名: 加载是否成功}。

    调用时机：config.load() 之后（装饰器注册期门禁依赖已加载的开关）。
    """
    # 初始化统一注册表（扫描 + manifest）
    init_registry()

    results = {}
    for plugin in list_plugins(include_third_party=False):
        pid = plugin.manifest.id
        try:
            # 内置模块统一走 importlib 自注册
            importlib.import_module(f"src.modules.{pid}")
            res = load_builtin_plugin(pid)
            results[pid] = res.get("ok", False)
            if results[pid]:
                logger.info(f"[插件] 已加载内置模块包: {pid}（{res.get('commands', 0)} 条命令）")
            else:
                logger.error(f"[插件] 内置模块包加载失败 {pid}: {res.get('error', '')}")
        except Exception as e:  # 单点故障隔离
            results[pid] = False
            logger.error(f"[插件] 加载模块包失败 {pid}: {type(e).__name__}: {e}")

    # 加载完成后统一重建一次命令表（确保注册顺序/门禁一致）
    router.apply_module_gates()
    enabled = sorted({r["module"] for r in router._registrations
                      if config.is_module_enabled(r["module"])})
    logger.info(
        f"[插件] 内置模块加载完成：{sum(results.values())}/{len(results)} 成功，"
        f"命令表 {len(router._commands)} 触发词，启用模块 {enabled}"
    )
    return results


def module_command_counts() -> dict:
    """返回各模块注册的主命令+别名数（用于 services 页统计与 /reload 输出）。"""
    counts = {}
    for reg in router._registrations:
        mod = reg["module"]
        counts[mod] = counts.get(mod, 0) + 1 + len(reg["aliases"])
    return counts
