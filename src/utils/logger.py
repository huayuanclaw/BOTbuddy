"""
日志工具模块 - 统一日志格式，支持文件+控制台双输出
特性：
  - 自动轮转（RotatingFileHandler）
  - 敏感信息脱敏
  - 用户 ID 截断（隐私保护）
"""
import logging
import os
import re
from logging.handlers import RotatingFileHandler
from pathlib import Path
from typing import Optional


# 敏感信息模式（用于脱敏）
SENSITIVE_PATTERNS = [
    # API Key
    (r'(sk-[A-Za-z0-9]{10})[A-Za-z0-9]*', r'\1***'),
    # App Secret
    (r'([A-Za-z0-9]{6})[A-Za-z0-9]{10,}', r'\1***'),
    # Token
    (r'("access_token"\s*:\s*")[^"]+(")', r'\1***\2'),
    (r'(access_token[=:]\s*")[^"]+(")', r'\1***\2'),
    # 手机号
    (r'(\d{3})\d{4}(\d{4})', r'\1****\2'),
    # 邮箱
    (r'([A-Za-z0-9]{2})[A-Za-z0-9._%+-]*(@[A-Za-z0-9.-]+\.[A-Za-z]{2,})', r'\1***\2'),
]


def sanitize_message(message: str) -> str:
    """
    脱敏处理日志消息
    
    Args:
        message: 原始消息
    
    Returns:
        脱敏后的消息
    """
    result = str(message)
    for pattern, replacement in SENSITIVE_PATTERNS:
        result = re.sub(pattern, replacement, result)
    return result


class SanitizingFormatter(logging.Formatter):
    """自动脱敏的日志格式化器"""
    
    def format(self, record: logging.LogRecord) -> str:
        # 脱敏处理消息
        original_msg = record.msg
        record.msg = sanitize_message(record.msg)
        
        # 处理 args
        if record.args:
            if isinstance(record.args, dict):
                record.args = {k: sanitize_message(str(v)) for k, v in record.args.items()}
            else:
                record.args = tuple(sanitize_message(str(arg)) for arg in record.args)
        
        result = super().format(record)
        
        # 恢复原始值（避免影响其他 handler）
        record.msg = original_msg
        
        return result


def truncate_id(user_id: str, length: int = 8) -> str:
    """
    截断用户 ID 用于日志显示（隐私保护）
    
    Args:
        user_id: 完整用户 ID
        length: 保留长度
    
    Returns:
        截断后的 ID
    """
    if not user_id:
        return "unknown"
    return user_id[:length] if len(user_id) > length else user_id


def setup_logger(name: str = "qq_bot", level: str = "INFO",
                 log_file: str = "data/bot.log",
                 max_size_mb: int = 10,
                 backup_count: int = 3) -> logging.Logger:
    """
    设置日志器
    
    Args:
        name: 日志器名称
        level: 日志级别
        log_file: 日志文件路径
        max_size_mb: 单文件最大大小（MB）
        backup_count: 保留文件数量
    
    Returns:
        配置好的日志器
    """
    logger = logging.getLogger(name)
    logger.setLevel(getattr(logging, level.upper(), logging.INFO))

    if logger.handlers:
        return logger  # 避免重复添加

    fmt = SanitizingFormatter(
        fmt="%(asctime)s | %(levelname)-8s | %(name)s | %(message)s",
        datefmt="%Y-%m-%d %H:%M:%S"
    )

    # 控制台 Handler
    console_handler = logging.StreamHandler()
    console_handler.setFormatter(fmt)
    logger.addHandler(console_handler)

    # 文件 Handler（自动轮转）
    if log_file:
        log_path = Path(log_file)
        log_path.parent.mkdir(parents=True, exist_ok=True)
        file_handler = RotatingFileHandler(
            log_path,
            maxBytes=max_size_mb * 1024 * 1024,
            backupCount=backup_count,
            encoding="utf-8"
        )
        file_handler.setFormatter(fmt)
        logger.addHandler(file_handler)

    return logger


def get_logger(name: Optional[str] = None) -> logging.Logger:
    """
    获取日志器
    
    Args:
        name: 日志器名称，默认返回根日志器
    
    Returns:
        日志器实例
    """
    if name:
        return logging.getLogger(name)
    return logging.getLogger("qq_bot")


# 默认日志实例
logger = setup_logger()
