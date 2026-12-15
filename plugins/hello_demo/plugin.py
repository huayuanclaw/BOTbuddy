# -*- coding: utf-8 -*-
"""
示例第三方插件：hello_demo

演示「复制文件夹即生效」：
1. 将此文件夹（plugins/hello_demo/）整体复制到 ./plugins/ 下，
2. 平台文件监视器（plugin_watcher）会在数秒内自动检测并热加载，
3. 无需重启 bot，直接对机器人发 /你好 /helloworld 即可触发。

编写规范：
- 使用 from src.modules.plugin_api import command 装饰器定义命令
- 命令函数签名为 async def xxx(ctx) 或 def xxx(ctx)（ctx 为 CommandContext）
- 装饰器自动按所在子包（plugins.hello_demo）推导模块名 = hello_demo
- 可选 manifest.yaml 声明 name/category/description；缺失则由内置大模型自动生成
"""
from src.modules.plugin_api import command


@command("你好", aliases=["hi", "hello", "helloworld"], description="示例插件：打招呼")
async def cmd_hello(ctx):
    """向用户问好（示例插件）。"""
    await ctx.reply_text("👋 你好呀！我是第三方插件 hello_demo，复制即生效～")


@command("今日名言", aliases=["名言", "quote"], description="示例插件：随机名言")
async def cmd_quote(ctx):
    """返回一句随机名言（示例插件）。"""
    import random
    quotes = [
        "代码写得好，bug 自然少。",
        "复制即生效，扩展无负担。",
        "插件化，让机器人持续生长。",
    ]
    await ctx.reply_text("💡 " + random.choice(quotes))
