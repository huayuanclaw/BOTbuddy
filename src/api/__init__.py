"""
对外 API 层

把业务内核（养护知识 / 天气分析 / 病害诊断 / AI 编排）从「QQ 命令处理器」
里解耦出来，暴露为与聊天平台无关的 action 接口，供以下调用方复用：

    - 微信小程序（wx.request / wx.cloud.callContainer）
    - CloudBase 云函数（HTTP 转发）
    - 现有 QQ 机器人命令处理器（可逐步改为调用本层，消除逻辑重复）

模块：
    miniapp_service —— action 注册表与统一分发器
"""

from src.api.miniapp_service import (
    dispatch,
    list_actions,
    ok,
    fail,
)

__all__ = ["dispatch", "list_actions", "ok", "fail"]
