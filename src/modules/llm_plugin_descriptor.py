# -*- coding: utf-8 -*-
"""
大模型插件描述器（内置大模型自动解析导入模块）

当用户复制一个未带 manifest.yaml 的插件到 plugins/ 时，本模块调用平台
内置的大模型（混元/本地 LLM，复用项目既有的 LLM 客户端）解析 plugin.py 源码，
自动提取：
  - name：插件显示名（中文优先）
  - category：分类（映射内置 8 大类之一，或 custom）
  - description：一句话功能描述
  - commands：从 @command 装饰器提取的命令主键/别名（结构化，便于功能列表展示）

输出为 dict，由 third_party_loader 写入 manifest.yaml。

设计约束：
- 大模型调用失败/超时必须优雅降级（返回空 dict），绝不阻断插件加载。
- 命令触发词以「源码静态提取」为主（正则），大模型只负责「语义描述与分类」，
  避免幻觉编造不存在的命令。
"""
import re
import json
import asyncio

from src.utils.logger import logger

# 内置 8 大类（与 module_map.MODULE_META 对齐），用于约束大模型分类输出
_KNOWN_CATEGORIES = [
    "core", "news", "plant_care", "garden_game",
    "community", "channel", "group", "menu_panel", "custom",
]


def _extract_commands_static(source: str) -> list:
    """静态正则提取 @command 装饰器的主键与别名（高可信，不依赖大模型）。"""
    cmds = []
    # 匹配 @command("name", aliases=[...]) 或 @command("name")
    pat = re.compile(
        r'@command\(\s*["\']([^"\']+)["\']'
        r'(?:\s*,\s*aliases\s*=\s*\[([^\]]*)\])?',
        re.IGNORECASE,
    )
    for m in pat.finditer(source):
        name = m.group(1)
        alias_raw = m.group(2) or ""
        aliases = re.findall(r'["\']([^"\']+)["\']', alias_raw)
        cmds.append({"name": name, "aliases": aliases})
    return cmds


def _call_platform_llm(prompt: str, timeout: int = 20) -> str:
    """调用平台内置大模型（复用项目既有 LLM 客户端 src.modules.ai_client）。

    项目真实客户端为 src.modules.ai_client.ai_client（AIClient 实例），
    其 chat() 是异步方法。本函数做同步包装：
      - 若当前线程已有运行中的事件循环（主事件循环），则提交任务并等待；
      - 否则（watcher 后台线程 / 导入期）创建一次性事件循环执行。
    任何异常/超时均返回空串，由上层降级为「静态解析」，绝不阻断插件加载。
    """
    try:
        from src.modules.ai_client import ai_client

        async def _run():
            # 用随机 user_id 避免污染真实用户对话历史
            return await asyncio.wait_for(
                ai_client.chat("plugin_descriptor", prompt),
                timeout=timeout,
            )

        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            loop = None

        if loop and loop.is_running():
            # 在 watcher 等已有 loop 的线程中：用 run_coroutine_threadsafe 提交
            import concurrent.futures
            fut = asyncio.run_coroutine_threadsafe(_run(), loop)
            return fut.result(timeout=timeout + 2)
        # 无运行 loop：后台线程 / 同步上下文，临时创建
        return asyncio.run(_run())
    except Exception as e:
        logger.debug(f"[插件描述] 内置 LLM 不可用（降级静态解析）：{type(e).__name__}: {e}")
        return ""


def describe_plugin(name: str, source: str) -> dict:
    """解析插件源码，返回元信息 dict（含大模型生成的描述/分类 + 静态提取的命令）。

    返回结构：
      {
        "name": "插件显示名",
        "category": "custom",
        "description": "一句话描述",
        "commands": [{"name": ..., "aliases": [...]}],
        "auto_generated": true
      }
    """
    commands = _extract_commands_static(source)
    if not commands:
        # 没有任何 @command，可能不是标准插件
        logger.warning(f"[插件描述] {name} 未发现 @command 装饰器")
        return {}

    # 构造给大模型的提示（只让它做语义分类与描述，命令以静态结果为准）
    cmd_list = ", ".join(c["name"] for c in commands)
    prompt = (
        f"你是一个 QQ 机器人插件分析助手。以下是一个用户导入的插件源码片段，"
        f"它定义了这些命令触发词：{cmd_list}。\n\n"
        f"请只输出 JSON，格式：\n"
        f'{{"name": "插件的中文显示名（简洁，≤8字）", '
        f'"category": "从 {_KNOWN_CATEGORIES} 中选最贴切的一个", '
        f'"description": "一句话说明这个插件做什么（≤30字，中文）"}}\n\n'
        f"不要输出任何解释文字，只输出 JSON。源码：\n```python\n{source[:2000]}\n```"
    )

    meta = {
        "name": name,
        "category": "custom",
        "description": "",
        "commands": commands,
        "auto_generated": True,
    }

    try:
        resp = _call_platform_llm(prompt)
        if resp:
            # 提取 JSON（容错：可能带 ```json 围栏）
            m = re.search(r"\{.*\}", resp, re.DOTALL)
            if m:
                parsed = json.loads(m.group(0))
                meta["name"] = parsed.get("name", name)
                cat = parsed.get("category", "custom")
                meta["category"] = cat if cat in _KNOWN_CATEGORIES else "custom"
                meta["description"] = parsed.get("description", "")
                logger.info(f"[插件描述] 大模型解析成功：{name} → {meta['category']}")
    except Exception as e:
        logger.warning(f"[插件描述] 大模型 JSON 解析失败（用默认值）：{type(e).__name__}: {e}")

    return meta
