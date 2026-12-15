"""
错误处理模块 - 统一异常处理，避免泄露内部信息
"""
import functools
import traceback
from typing import Callable, Optional
from src.utils.logger import logger


class BotError(Exception):
    """机器人业务错误基类"""
    
    def __init__(self, message: str, show_to_user: bool = True):
        self.message = message
        self.show_to_user = show_to_user
        super().__init__(message)


class ExternalAPIError(BotError):
    """外部 API 调用错误"""
    
    def __init__(self, service: str, message: str = ""):
        self.service = service
        super().__init__(
            f"{service} 服务暂时不可用，请稍后重试" if not message else message
        )


class RateLimitError(BotError):
    """限流错误"""
    
    def __init__(self, retry_after: int):
        self.retry_after = retry_after
        super().__init__(f"操作太频繁，请 {retry_after} 秒后再试")


class ConfigError(BotError):
    """配置错误"""
    
    def __init__(self, message: str):
        super().__init__(message, show_to_user=False)


def sanitize_error(e: Exception) -> str:
    """
    清理错误信息，移除敏感内容
    
    Args:
        e: 原始异常
    
    Returns:
        用户友好的错误消息
    """
    # 已知的业务错误，直接返回消息
    if isinstance(e, BotError):
        if e.show_to_user:
            return f"⚠️ {e.message}"
        return "⚠️ 操作失败，请稍后重试"
    
    # 网络相关错误
    error_str = str(e).lower()
    
    if "timeout" in error_str or "timed out" in error_str:
        return "⚠️ 网络超时，请稍后重试"
    
    if "connection" in error_str or "network" in error_str:
        return "⚠️ 网络连接失败，请检查网络"
    
    if "api key" in error_str or "unauthorized" in error_str:
        return "⚠️ 服务认证失败，请联系管理员"
    
    if "rate limit" in error_str or "too many" in error_str:
        return "⚠️ 请求过于频繁，请稍后重试"
    
    # 其他错误，不暴露细节
    return "⚠️ 操作失败，请稍后重试"


def safe_command(func: Callable) -> Callable:
    """
    命令安全装饰器 - 自动捕获异常并返回友好消息
    
    用法:
        @safe_command
        async def cmd_xxx(ctx):
            ...
    """
    @functools.wraps(func)
    async def wrapper(ctx, *args, **kwargs):
        try:
            return await func(ctx, *args, **kwargs)
        except Exception as e:
            # 记录完整错误日志
            logger.error(
                f"命令执行失败 [{func.__name__}]: {type(e).__name__}: {e}\n"
                f"Traceback:\n{traceback.format_exc()}"
            )
            
            # 返回清理后的错误消息
            from src.handlers.message_handler import _reply
            await _reply(ctx, sanitize_error(e))
            return None
    
    return wrapper


def safe_call(func: Callable, *args, default=None, **kwargs):
    """
    安全调用同步函数
    
    Args:
        func: 要调用的函数
        default: 失败时的默认返回值
    
    Returns:
        函数返回值或默认值
    """
    try:
        return func(*args, **kwargs)
    except Exception as e:
        logger.warning(f"安全调用失败 [{func.__name__}]: {e}")
        return default


async def safe_call_async(func: Callable, *args, default=None, **kwargs):
    """
    安全调用异步函数
    
    Args:
        func: 要调用的异步函数
        default: 失败时的默认返回值
    
    Returns:
        函数返回值或默认值
    """
    try:
        return await func(*args, **kwargs)
    except Exception as e:
        logger.warning(f"安全调用失败 [{func.__name__}]: {e}")
        return default


class ErrorContext:
    """
    错误上下文管理器
    
    用法:
        async with ErrorContext("获取天气"):
            result = await fetch_weather(city)
    """
    
    def __init__(self, operation: str, raise_on_error: bool = False):
        self.operation = operation
        self.raise_on_error = raise_on_error
        self.error: Optional[Exception] = None
    
    async def __aenter__(self):
        return self
    
    async def __aexit__(self, exc_type, exc_val, exc_tb):
        if exc_val is not None:
            self.error = exc_val
            logger.error(f"{self.operation}失败: {exc_val}")
            if not self.raise_on_error:
                return True  # 抑制异常
        return False
