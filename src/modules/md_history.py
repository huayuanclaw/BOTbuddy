"""
Markdown 消息发送历史（控制面板「历史 Markdown 消息」列表数据源）。

- 记录所有通过 bot 发出的 Markdown 消息（控制面板发送 + bot 命令发送的菜单/帮助等），
  便于控制面板展示历史、选择并编辑（撤回重发）。
- 独立模块，避免 bot_api <-> gui_bridge 循环依赖。
"""
import json
import os
import threading
import time

from src.utils.config import data_dir

_MD_SENT_FILE = os.path.join(str(data_dir()), "md_sent.json")
_md_sent_lock = threading.Lock()
_MD_SENT = []


def _load_md_json(path: str) -> list:
    try:
        if os.path.exists(path):
            with open(path, "r", encoding="utf-8") as f:
                data = json.load(f)
                if isinstance(data, list):
                    return data
    except Exception:
        pass
    return []


def _save_md_json(path: str, data: list) -> None:
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        os.replace(tmp, path)
    except Exception:
        pass


# 启动时加载已有记录
_MD_SENT = _load_md_json(_MD_SENT_FILE)


def record_md_sent(scope: str, target_id: str, msg_id: str, content: str) -> None:
    """记录一条 Markdown 发送记录。

    :param scope: "c2c" 单聊 / "group" 群
    :param target_id: 目标 openid 或 group_openid（为空则跳过，避免脏数据）
    :param msg_id: QQ 返回的消息 id（可能为空，允许记录）
    :param content: Markdown 原文
    """
    if not target_id:
        return
    with _md_sent_lock:
        _MD_SENT.insert(0, {
            "ts": time.time(),
            "scope": scope or "c2c",
            "target_id": target_id,
            "msg_id": msg_id or "",
            "content": content or "",
        })
        # 保留最近 100 条，避免文件无限增长
        del _MD_SENT[100:]
        _save_md_json(_MD_SENT_FILE, _MD_SENT)


def list_md_sent() -> list:
    """返回历史记录深拷贝（供 gui_bridge.list_md_sent op 使用）。"""
    with _md_sent_lock:
        records = []
        for r in _MD_SENT:
            rec = dict(r)
            rec.setdefault("scope", "c2c")
            records.append(rec)
        return records


def get_md_last_msg_id(target_id: str) -> str:
    """读取某 target 最近一次 Markdown 消息的 msg_id（供控制面板编辑用）。"""
    with _md_sent_lock:
        for r in _MD_SENT:
            if r.get("target_id") == target_id and r.get("msg_id"):
                return r["msg_id"]
    return ""
