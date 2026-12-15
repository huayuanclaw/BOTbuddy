"""
限流模块 - 防止用户高频调用命令
支持按用户 ID 限流，可配置时间窗口和最大调用次数
"""
import time
from functools import wraps
from collections import defaultdict
from typing import Callable, Optional
import asyncio


class RateLimiter:
    """滑动窗口限流器"""
    
    def __init__(self, calls: int = 10, period: int = 60):
        """
        Args:
            calls: 时间窗口内最大调用次数
            period: 时间窗口（秒）
        """
        self.calls = calls
        self.period = period
        # user_id -> [timestamp1, timestamp2, ...]
        self._history: dict[str, list[float]] = defaultdict(list)
        self._lock = asyncio.Lock()
    
    async def is_allowed(self, user_id: str) -> tuple[bool, int]:
        """
        检查用户是否被允许调用
        
        Returns:
            (is_allowed, retry_after) - 是否允许，需要等待的秒数
        """
        async with self._lock:
            now = time.time()
            history = self._history[user_id]
            
            # 清理过期的记录
            cutoff = now - self.period
            while history and history[0] < cutoff:
                history.pop(0)
            
            if len(history) >= self.calls:
                # 计算需要等待的时间
                retry_after = int(history[0] + self.period - now) + 1
                return False, retry_after
            
            # 记录本次调用
            history.append(now)
            return True, 0
    
    def clear(self, user_id: str = None):
        """清除指定用户或所有用户的限流记录"""
        if user_id:
            self._history.pop(user_id, None)
        else:
            self._history.clear()


# 全局限流器实例（由配置初始化）
_limiter: Optional[RateLimiter] = None


def get_limiter() -> RateLimiter:
    """获取全局限流器实例"""
    global _limiter
    if _limiter is None:
        from src.utils.config import config
        rate_cfg = config.rate_limit_config
        _limiter = RateLimiter(
            calls=rate_cfg.get("calls", 10),
            period=rate_cfg.get("period", 60)
        )
    return _limiter


def rate_limit(calls: int = None, period: int = None):
    """
    命令限流装饰器
    
    用法:
        @rate_limit(calls=5, period=60)  # 每分钟最多5次
        async def cmd_xxx(ctx):
            ...
    
    如果不传参数，使用配置文件中的默认值
    """
    def decorator(func: Callable):
        @wraps(func)
        async def wrapper(ctx, *args, **kwargs):
            # 获取用户 ID
            user_id = getattr(ctx, 'sender_id', 'unknown')
            
            # 获取限流器
            limiter = get_limiter()
            if calls is not None or period is not None:
                # 使用自定义参数创建临时限流器
                custom_limiter = RateLimiter(
                    calls=calls or limiter.calls,
                    period=period or limiter.period
                )
                allowed, retry_after = await custom_limiter.is_allowed(user_id)
            else:
                allowed, retry_after = await limiter.is_allowed(user_id)
            
            if not allowed:
                # 返回限流提示
                from src.handlers.message_handler import _reply
                await _reply(ctx, f"⚠️ 操作太频繁，请 {retry_after} 秒后再试～")
                return None
            
            # 执行原函数
            return await func(ctx, *args, **kwargs)
        
        return wrapper
    return decorator


def check_rate_limit(user_id: str) -> tuple[bool, int]:
    """
    同步检查限流状态（用于非异步场景）
    
    Returns:
        (is_allowed, retry_after)
    """
    limiter = get_limiter()
    # 简化版：直接检查，不加锁
    now = time.time()
    history = limiter._history[user_id]
    
    cutoff = now - limiter.period
    while history and history[0] < cutoff:
        history.pop(0)
    
    if len(history) >= limiter.calls:
        retry_after = int(history[0] + limiter.period - now) + 1
        return False, retry_after
    
    history.append(now)
    return True, 0
