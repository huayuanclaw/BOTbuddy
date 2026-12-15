"""
插件自注册 API（真·插件架构入口）

每个插件子包（src/modules/<name>/commands.py）使用本模块的 @command 装饰器
定义命令。装饰器从函数的 __module__ 自动推导归属插件包（src.modules.<name>
→ <name>），并在「注册期」调用 router.register(...) 完成自注册——导入即生效，
无需集中登记。

这样命令定义天然归属其所在子包，新增/移除模块只需增删 src/modules/<name>/ 目录，
插件加载器（plugin_loader.load_plugins）按 module_map.MODULE_ORDER 动态 import 即可。
"""
from src.modules.command_router import router
from src.modules.module_map import MODULE_MAP, DEFAULT_MODULE


def _plugin_of(func, name: str) -> str:
    """从函数所属模块推导插件名。

    支持两种命名空间：
      - 内置模块：src.modules.<plugin>.commands → <plugin>
      - 第三方插件：plugins.<plugin>.plugin / plugins.<plugin>.commands → <plugin>
        （与内置模块命名空间隔离，见 third_party_loader）

    兜底：若 __module__ 不符合约定（例如测试里直接定义在 __main__），
    则按命令主键查 MODULE_MAP，仍未命中归 DEFAULT_MODULE（core，始终启用）。
    """
    mod = func.__module__ or ""
    parts = mod.split(".")
    if len(parts) >= 3 and parts[0] == "src" and parts[1] == "modules":
        return parts[2]
    if len(parts) >= 2 and parts[0] == "plugins":
        # plugins.<plugin>.plugin / plugins.<plugin>.commands / plugins.<plugin>.xxx
        return parts[1]
    return MODULE_MAP.get(name.lower(), DEFAULT_MODULE)


def command(name: str, aliases: list = None, description: str = None):
    """命令自注册装饰器（替代旧的 @router.command）。

    模块归属由命令函数所在子包自动决定，无需手动指定 module= 参数。
    注册期按 config.is_module_enabled(module) 决定是否进入分发表（模块门禁）。

    description 为该命令的简短说明（GUI 服务应用页「展开命令明细」展示）。
    调用方可显式传入；缺省时自动取函数首个 docstring 行（去前后空白）；
    都没有则为空串（GUI 兜底显示「(暂无说明)」）。
    """
    def decorator(func):
        plugin = _plugin_of(func, name)
        # 显式 > docstring > 空
        desc = (description if description is not None
                else (func.__doc__ or "").strip().split("\n", 1)[0].strip())
        # 复用 router.register：记录全量注册 + 按开关决定入表
        router.register(name, func, aliases, plugin, desc)
        return func
    return decorator
