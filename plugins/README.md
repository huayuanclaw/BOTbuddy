# 插件目录（第三方可扩展层）

把你的功能插件**整个文件夹**复制到此 `plugins/` 目录下，机器人会在数秒内**自动检测并热加载**，**无需重启、无需手动注册**。

## 快速开始

1. 新建文件夹 `plugins/<你的插件名>/`
2. 在其中创建 `plugin.py`，用装饰器定义命令：

```python
from src.modules.plugin_api import command

@command("你好", aliases=["hi", "hello"], description="打招呼")
async def cmd_hello(ctx):
    await ctx.reply_text("👋 你好！我是插件命令")
```

3. 保存 → 平台自动加载 → 对机器人发 `/你好` 即可触发。

## 命令函数规范

- 函数名任意，参数签名为 `async def xxx(ctx)` 或 `def xxx(ctx)`
- `ctx` 为 `CommandContext`，调用 `ctx.reply_text("文本")` 回复（同步/异步自适配）
- 装饰器 `@command(主键, aliases=[别名...], description="说明")`：
  - `主键`：QQ 内触发词，如 `/你好`
  - `aliases`：额外触发词列表
  - `description`：功能说明（功能列表/服务应用页展示）

## 元信息（可选）

插件可自带 `manifest.yaml` 声明展示信息：

```yaml
name: 我的插件
category: custom
description: 一句话描述
```

**缺失时平台用内置大模型自动解析 `plugin.py` 源码生成**，无需手写。

## 热重载

- 修改 `plugin.py` 并保存 → 自动重载（旧命令剔除、新命令注册）
- 删除插件文件夹 → 自动卸载
- 全部变更写入 `data/plugin_watch.log` 审计

## 与内置模块的区别

- 内置模块在 `src/modules/<name>/`（由 `module_map.MODULE_ORDER` 管理，系统级）
- 第三方插件在 `plugins/<name>/`（用户级，命名空间隔离，复制即生效）
- 两者共用同一套命令路由与模块门禁，行为一致

## 状态确认（2026-08-24 已激活）

本插件机制现已在 `main.py` 主流程中正式装配：

- ✅ 启动期自动 `load_third_party_plugins()` 加载 `plugins/` 下全部插件
- ✅ 后台监视器 `start_watcher()` 持续轮询，复制/修改/删除即生效（无需重启）
- ✅ 缺 `manifest.yaml` 时内置大模型（混元）自动解析名称/分类/描述
- ✅ 控制面板「服务应用页 → 🧩 插件中心」实时展示插件列表并支持一键刷新
- 变更信号经 `data/plugin_reload_signal.json` 通知 GUI 自动刷新功能列表

示例插件 `hello_demo` 已验证：自动加载 2 条命令 + 大模型生成 manifest，无需任何手动操作。
