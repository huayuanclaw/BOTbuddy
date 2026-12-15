"""
WebSocket 事件网关 - 处理与 QQ 服务器的长连接
功能：
- 自动鉴权 (Identify)
- 心跳维持 (Heartbeat)
- 断线重连 (Resume)
- 事件分发到各 Handler
"""
import asyncio
import json
import time
import aiohttp
from src.modules.token_manager import token_manager
from src.modules.bot_api import bot_api
from src.utils.config import config
from src.utils.logger import logger

# WebSocket Opcode 常量
OP_DISPATCH = 0         # 服务端推送事件
OP_HEARTBEAT = 1        # 发送心跳
OP_IDENTIFY = 2         # 鉴权连接
OP_RESUME = 6           # 恢复连接
OP_RECONNECT = 7        # 服务端要求重连
OP_INVALID_SESSION = 9  # 无效 Session
OP_HELLO = 10           # 服务端发送初始化信息
OP_HEARTBEAT_ACK = 11   # 心跳 ACK


class QQBotGateway:
    def __init__(self, event_handlers: dict = None):
        """
        :param event_handlers: 事件类型 → 处理函数的映射，如
            {"AT_MESSAGE_CREATE": handler_func, ...}
        """
        self._handlers = event_handlers or {}
        self._session_id: str = ""
        self._seq: int = None
        self._heartbeat_interval: int = 45000  # ms
        self._ws = None
        self._connected = False
        self._heartbeat_task = None

    def on(self, event_type: str):
        """装饰器：注册事件处理函数"""
        def decorator(func):
            self._handlers[event_type] = func
            return func
        return decorator

    def register(self, event_type: str, handler):
        """直接注册事件处理函数"""
        self._handlers[event_type] = handler
        logger.debug(f"注册事件处理器: {event_type}")

    # ─────────────────────────────────────────────
    # 主连接循环
    # ─────────────────────────────────────────────

    async def start(self):
        """启动网关，自动处理重连"""
        retry_delay = 10
        max_retry = 30  # 增加重试次数
        attempt = 0

        while attempt < max_retry:
            try:
                gateway_url = await bot_api.get_gateway()
                logger.info(f"WebSocket 网关地址: {gateway_url}")
                await self._connect(gateway_url)
                attempt = 0  # 连接成功后重置重试计数
                retry_delay = 10
            except asyncio.CancelledError:
                logger.info("Gateway 任务已取消")
                break
            except Exception as e:
                attempt += 1
                logger.error(f"连接异常（第 {attempt}/{max_retry} 次）: {e}，{retry_delay}s 后重试")
                await asyncio.sleep(retry_delay)
                retry_delay = min(retry_delay * 1.5, 300)  # 指数退避，最大 5 分钟

        logger.error("重试次数超限，Gateway 停止")

    async def _connect(self, url: str):
        """建立 WebSocket 连接并处理消息"""
        async with aiohttp.ClientSession() as session:
            async with session.ws_connect(
                url,
                heartbeat=None,  # 手动控制心跳
                receive_timeout=120
            ) as ws:
                self._ws = ws
                self._connected = True
                logger.info("WebSocket 已连接")
                try:
                    async for msg in ws:
                        if msg.type == aiohttp.WSMsgType.TEXT:
                            payload = json.loads(msg.data)
                            await self._handle_payload(ws, payload)
                        elif msg.type == aiohttp.WSMsgType.CLOSED:
                            logger.warning(f"WebSocket 已关闭: {ws.close_code}")
                            break
                        elif msg.type == aiohttp.WSMsgType.ERROR:
                            logger.error(f"WebSocket 错误: {ws.exception()}")
                            break
                finally:
                    self._connected = False
                    if self._heartbeat_task:
                        self._heartbeat_task.cancel()
                        self._heartbeat_task = None

    # ─────────────────────────────────────────────
    # Payload 处理
    # ─────────────────────────────────────────────

    async def _handle_payload(self, ws, payload: dict):
        op = payload.get("op")
        data = payload.get("d", {})
        event_type = payload.get("t")
        seq = payload.get("s")

        if seq is not None:
            self._seq = seq  # 更新最新序列号

        if op == OP_HELLO:
            # 收到 Hello，启动心跳并鉴权
            self._heartbeat_interval = data.get("heartbeat_interval", 45000)
            self._heartbeat_task = asyncio.create_task(
                self._heartbeat_loop(ws)
            )
            if self._session_id:
                # 有 session_id，执行 Resume
                await self._send_resume(ws)
            else:
                # 首次连接，执行 Identify
                await self._send_identify(ws)

        elif op == OP_DISPATCH:
            # 收到事件，分发给对应 Handler
            await self._dispatch(event_type, data)

        elif op == OP_RECONNECT:
            logger.warning("服务端要求重连 (op=7)")
            await ws.close()

        elif op == OP_INVALID_SESSION:
            logger.warning("无效 Session (op=9)，重新 Identify")
            self._session_id = ""
            self._seq = None
            await asyncio.sleep(3)
            await self._send_identify(ws)

        elif op == OP_HEARTBEAT_ACK:
            logger.debug("收到心跳 ACK")
            self._last_heartbeat_ack = time.time()

    # ─────────────────────────────────────────────
    # 公开访问器（供健康监控 / GUI 仪表盘使用）
    # ─────────────────────────────────────────────

    @property
    def is_connected(self) -> bool:
        return self._connected

    @property
    def last_heartbeat_ack(self) -> float:
        """最近一次收到心跳 ACK 的时间戳（0 = 从未收到）"""
        return getattr(self, "_last_heartbeat_ack", 0.0)

    # ─────────────────────────────────────────────
    # 鉴权与 Resume
    # ─────────────────────────────────────────────

    async def _send_identify(self, ws):
        token = await token_manager.get_token()
        payload = {
            "op": OP_IDENTIFY,
            "d": {
                "token": f"QQBot {token}",
                "intents": config.intents,
                "shard": [0, 1],
                "properties": {}
            }
        }
        await ws.send_json(payload)
        logger.info(f"已发送 Identify，intents={config.intents}")

    async def _send_resume(self, ws):
        token = await token_manager.get_token()
        payload = {
            "op": OP_RESUME,
            "d": {
                "token": f"QQBot {token}",
                "session_id": self._session_id,
                "seq": self._seq
            }
        }
        await ws.send_json(payload)
        logger.info(f"已发送 Resume，session_id={self._session_id}, seq={self._seq}")

    # ─────────────────────────────────────────────
    # 心跳
    # ─────────────────────────────────────────────

    async def _heartbeat_loop(self, ws):
        """定时发送心跳，维持连接"""
        interval_s = self._heartbeat_interval / 1000
        while True:
            try:
                await asyncio.sleep(interval_s)
                await ws.send_json({"op": OP_HEARTBEAT, "d": self._seq})
                logger.debug(f"发送心跳，seq={self._seq}")
            except asyncio.CancelledError:
                break
            except Exception as e:
                logger.warning(f"心跳发送失败: {e}")
                break

    # ─────────────────────────────────────────────
    # 事件分发
    # ─────────────────────────────────────────────

    async def _dispatch(self, event_type: str, data: dict):
        # 保存 session_id（Ready 事件）
        if event_type == "READY":
            self._session_id = data.get("session_id", "")
            bot_user = data.get("user", {})
            logger.info(f"机器人已就绪: {bot_user.get('username')} (id={bot_user.get('id')})")
            logger.info(f"Session ID: {self._session_id}")

        elif event_type == "RESUMED":
            logger.info("Session 已恢复")

        # 诊断：打印所有到达的事件名（排除 READY/RESUMED）
        # 群成员事件没反应时，看这里就能确认：事件来没来、名字叫什么
        if event_type not in ("READY", "RESUMED"):
            logger.info(f"[事件] {event_type}")

        # 调用对应的事件处理器
        handler = self._handlers.get(event_type)
        if handler:
            try:
                if event_type.startswith("GROUP"):
                    logger.info(f"[收到事件] {event_type}: {str(data)[:200]}")
                await handler(data)
            except Exception as e:
                logger.error(f"事件处理器 {event_type} 异常: {e}", exc_info=True)
        else:
            # READY/RESUMED 已在上方内联处理（不注册 handler），不视为未注册
            # 其余未注册事件以 INFO 级别记录，便于排查群消息问题
            if event_type not in ("READY", "RESUMED"):
                logger.info(f"[未注册事件] {event_type}: {str(data)[:200]}")


# 全局 Gateway 实例
gateway = QQBotGateway()
