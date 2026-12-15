"""
平台适配层（adapters）

职责：把「与运行环境绑定的能力」从业务代码里剥离出来，让同一份业务内核
既能跑在 Windows 桌面（本地文件 + tkinter 控制面板），也能跑在
CloudBase 云托管容器（无状态、只读文件系统、数据落云数据库）里。

当前提供：
    storage —— KV/文档存储抽象（本地 JSON 文件 <-> CloudBase 云数据库）

设计原则：
1. 旧代码零改动仍可运行。适配层是「可选增量」，不是「破坏性重构」。
2. 后端通过环境变量 STORAGE_BACKEND 切换，业务代码不感知。
3. 所有适配器同步接口，避免把 asyncio 传染到纯业务函数里。
"""

from src.adapters.storage import (
    KVStore,
    LocalJSONStore,
    CloudDBStore,
    get_store,
    reset_store,
)

__all__ = [
    "KVStore",
    "LocalJSONStore",
    "CloudDBStore",
    "get_store",
    "reset_store",
]
