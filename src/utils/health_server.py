"""
云托管（CloudBase Run）健康探测服务。

CloudBase Run 的「高可用 / 常驻」模式要求容器在 PORT 环境变量指定的端口
上监听 HTTP，平台会定期对其做健康检查（探测路径可配置，默认用 /healthz）。
本模块提供一个极简 aiohttp 服务，仅用于通过平台健康检查，不参与任何业务。

- 云托管模式下由 main.py 通过 asyncio.create_task(run_health_server()) 拉起；
- 本地开发（未设 CLOUDRUN=1）不会启动，不影响桌面运行。
"""
import os
import asyncio
import logging

from aiohttp import web

logger = logging.getLogger("qq_bot.health")


async def health_handler(request):
    """健康检查端点：始终返回 200，附带极简状态。"""
    return web.json_response({"status": "ok", "service": "qq-bot"})


async def run_health_server():
    port = int(os.environ.get("PORT", "8080"))
    app = web.Application()
    app.router.add_get("/healthz", health_handler)
    app.router.add_get("/", health_handler)
    runner = web.AppRunner(app)
    await runner.setup()
    site = web.TCPSite(runner, "0.0.0.0", port)
    await site.start()
    logger.info(f"[Health] 健康探测服务已启动: 0.0.0.0:{port}/healthz")
    # 保持运行，直到事件循环关闭
    try:
        while True:
            await asyncio.sleep(3600)
    except asyncio.CancelledError:
        pass
    finally:
        await runner.cleanup()
