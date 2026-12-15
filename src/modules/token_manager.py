"""
Token 管理模块 - 自动获取和刷新 QQ Bot access_token
access_token 有效期为 7200 秒，提前 300 秒刷新
"""
import asyncio
import time
import aiohttp
from src.utils.config import config
from src.utils.logger import logger


class TokenManager:
    def __init__(self):
        self._token: str = ""
        self._expires_at: float = 0
        self._lock = asyncio.Lock()
        self._refresh_margin = 300  # 提前 5 分钟刷新

    async def get_token(self) -> str:
        """获取有效的 access_token，自动在过期前刷新"""
        async with self._lock:
            if self._is_expired():
                await self._fetch_token()
        return self._token

    @property
    def expires_at(self) -> float:
        """Token 过期时间戳（0 = 从未获取）"""
        return self._expires_at

    @property
    def seconds_remaining(self) -> float:
        """Token 剩余有效期（秒），已过期返回 0"""
        return max(0.0, self._expires_at - time.time())

    def _is_expired(self) -> bool:
        return time.time() >= (self._expires_at - self._refresh_margin)

    async def _fetch_token(self):
        """从 QQ API 获取新 token"""
        url = config.token_url
        payload = {
            "appId": config.app_id,
            "clientSecret": config.app_secret
        }
        try:
            async with aiohttp.ClientSession() as session:
                async with session.post(url, json=payload, timeout=aiohttp.ClientTimeout(total=10)) as resp:
                    data = await resp.json()
                    if "access_token" not in data:
                        raise ValueError(f"获取 token 失败: {data}")
                    self._token = data["access_token"]
                    expires_in = int(data.get("expires_in", 7200))
                    self._expires_at = time.time() + expires_in
                    logger.info(f"Token 刷新成功，有效期 {expires_in}s")
        except Exception as e:
            logger.error(f"Token 获取异常: {e}")
            raise

    async def start_auto_refresh(self):
        """后台任务：定期自动刷新 token"""
        while True:
            try:
                if self._is_expired():
                    async with self._lock:
                        await self._fetch_token()
                await asyncio.sleep(60)  # 每分钟检查一次
            except asyncio.CancelledError:
                break
            except Exception as e:
                logger.error(f"Token 自动刷新失败: {e}")
                await asyncio.sleep(30)


# 全局 Token 管理器
token_manager = TokenManager()
