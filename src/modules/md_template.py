"""
Markdown / 键盘模板（口令回复模板）

用途：
- 控制面板「Markdown 消息」编辑器保存的内容可作为「口令回复模板」。
- 模板按 slot 持久化到 data/md_templates.json。
- slot 既可以是命令口令（如 "帮助" / "菜单 绑定"），也可以是按钮 custom_id（如 "menu_1"）。
- 当用户触发对应命令或点击对应按钮时，bot 优先使用模板覆盖默认回复内容。

约束：
- 仅覆盖 Markdown 内容，可选覆盖键盘；不覆盖业务逻辑。
- 模板为空/不存在时回退到原有默认菜单/帮助。
"""
import json
import os
import threading
import time
from typing import Optional, Dict, Any

from src.utils.config import data_dir
from src.utils.logger import logger

_MD_TEMPLATE_FILE = os.path.join(str(data_dir()), "md_templates.json")
_md_template_lock = threading.Lock()
_MD_TEMPLATES: Dict[str, Dict[str, Any]] = {}


def _load_templates() -> dict:
    try:
        if os.path.exists(_MD_TEMPLATE_FILE):
            with open(_MD_TEMPLATE_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, dict):
                return data
    except Exception as e:
        logger.warning(f"[md_template] 加载模板文件失败: {e}")
    return {}


def _save_templates(data: dict) -> None:
    """原子写保存模板文件；失败时抛出异常，避免调用方误以为保存成功。"""
    os.makedirs(os.path.dirname(_MD_TEMPLATE_FILE), exist_ok=True)
    tmp = _MD_TEMPLATE_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    os.replace(tmp, _MD_TEMPLATE_FILE)


# 启动时加载
_MD_TEMPLATES = _load_templates()


_SLOT_ALIASES = {
    "帮助": "帮助",
    "help": "帮助",
    "h": "帮助",
    "菜单": "菜单",
    "menu": "菜单",
    "功能": "菜单",
    "功能菜单": "菜单",
}


def _normalize_slot(slot: str) -> str:
    """把命令别名 / 多余空格归一化成标准 slot 键。"""
    if not slot:
        return ""
    s = slot.strip()
    # 去掉可能的前缀 "/"
    if s.startswith("/"):
        s = s[1:].strip()
    # 尝试别名映射
    return _SLOT_ALIASES.get(s, s)


def list_templates() -> dict:
    """返回所有模板（深拷贝）。"""
    with _md_template_lock:
        return {k: dict(v) for k, v in _MD_TEMPLATES.items()}


def get_template(slot: str) -> Optional[Dict[str, Any]]:
    """读取指定 slot 模板；支持别名。"""
    key = _normalize_slot(slot)
    if not key:
        return None
    with _md_template_lock:
        tpl = _MD_TEMPLATES.get(key)
        if tpl:
            return dict(tpl)
    return None


def save_template(slot: str, content: str, keyboard: Optional[dict] = None) -> None:
    """保存/覆盖模板。

    :param slot: 标准 slot 键（如 "帮助" / "菜单 绑定" / "menu_1"）
    :param content: Markdown 内容
    :param keyboard: 可选键盘 JSON
    """
    key = _normalize_slot(slot)
    if not key:
        raise ValueError("slot 不能为空")
    with _md_template_lock:
        _MD_TEMPLATES[key] = {
            "content": content or "",
            "keyboard": keyboard if isinstance(keyboard, dict) else None,
            "updated_at": time.time(),
        }
        _save_templates(_MD_TEMPLATES)


def delete_template(slot: str) -> bool:
    key = _normalize_slot(slot)
    with _md_template_lock:
        if key in _MD_TEMPLATES:
            _MD_TEMPLATES.pop(key, None)
            _save_templates(_MD_TEMPLATES)
            return True
    return False


_BUTTON_SLOT_MAP = {
    "menu_1": "绑定",
    "menu_2": "花园游戏",
    "menu_3": "我的花园",
    "menu_4": "人格",
    "menu_5": "花卉",
    "menu_6": "天气",
}


def get_default_template(slot: str) -> Optional[Dict[str, Any]]:
    """获取指定 slot 的默认 Markdown / 键盘内容，供编辑器作为起点加载。

    支持：帮助、菜单、菜单 <子分类/模块/命令>、menu_1~menu_6、任意命令主键 等。
    """
    key = _normalize_slot(slot)
    if not key:
        return None

    def _make(content: str, keyboard: Optional[dict] = None) -> Dict[str, Any]:
        return {"content": content, "keyboard": keyboard}

    # 1. 帮助 / 一级菜单
    if key in ("帮助", "菜单"):
        try:
            from src.modules.menu_manager import build_main_menu_message
            msg = build_main_menu_message("", "")
            return _make(msg["markdown"]["content"], msg.get("keyboard"))
        except Exception:
            return None

    # 2. 二级菜单 / 模块菜单 / 按钮
    sub_cmd = ""
    if key.startswith("菜单 "):
        sub_cmd = key[3:].strip()
    elif key in _BUTTON_SLOT_MAP:
        sub_cmd = _BUTTON_SLOT_MAP[key]

    if sub_cmd:
        try:
            from src.modules.menu_manager import SUB_MENU_COMMANDS, build_sub_menu_message
            idx = SUB_MENU_COMMANDS.get(sub_cmd, -1)
            if idx >= 0:
                msg = build_sub_menu_message(idx, "")
                return _make(msg["markdown"]["content"], msg.get("keyboard"))
        except Exception:
            pass

        # 模块级菜单（按模块 id 或显示名匹配）
        try:
            from src.modules.module_map import MODULE_ORDER, MODULE_META
            if sub_cmd in MODULE_ORDER:
                return _make(_build_module_menu_markdown(sub_cmd), None)
            for mod, meta in MODULE_META.items():
                if meta.get("name") == sub_cmd:
                    return _make(_build_module_menu_markdown(mod), None)
        except Exception:
            pass

        # 单命令入口：菜单 <命令>
        try:
            from src.modules.module_map import MODULE_MAP
            if sub_cmd in MODULE_MAP:
                return _make(_build_command_default_markdown(sub_cmd), None)
        except Exception:
            pass

    # 3. 模块 id 直接作为 slot
    try:
        from src.modules.module_map import MODULE_ORDER
        if key in MODULE_ORDER:
            return _make(_build_module_menu_markdown(key), None)
    except Exception:
        pass

    # 4. 任意命令主键
    try:
        from src.modules.module_map import MODULE_MAP
        if key in MODULE_MAP:
            return _make(_build_command_default_markdown(key), None)
    except Exception:
        pass

    return None


def apply_template(slot: str, default_md: dict, default_kb: Optional[dict] = None
                   ) -> Optional[tuple]:
    """如果有模板，返回 (markdown, keyboard)；否则返回 None 让调用方走默认逻辑。

    :param slot: 命令/按钮 slot
    :param default_md: 默认 markdown dict（会被 content 覆盖）
    :param default_kb: 默认 keyboard dict（模板没指定键盘时回退）
    :return: (markdown, keyboard) 或 None
    """
    tpl = get_template(slot)
    if not tpl:
        return None
    md = dict(default_md) if isinstance(default_md, dict) else {"content": ""}
    content = tpl.get("content")
    if content is not None:
        md["content"] = content
    kb = tpl.get("keyboard")
    if not kb:
        kb = default_kb
    return md, kb


def get_command_slot(command: str, args: Optional[list] = None) -> str:
    """由命令名 + 参数生成 slot 键。

    例如：
      - 命令 "菜单" 无参数 -> "菜单"
      - 命令 "菜单" 参数 ["绑定"] -> "菜单 绑定"
      - 命令 "帮助" -> "帮助"
    """
    cmd = (command or "").strip().lower()
    if args:
        first = " ".join(str(a) for a in args).strip()
        return _normalize_slot(f"{cmd} {first}")
    return _normalize_slot(cmd)


def _build_module_menu_markdown(mod: str) -> str:
    """为指定模块生成默认的「菜单 <模块名>」Markdown 内容。"""
    try:
        from src.modules.module_map import MODULE_META, MODULE_MAP
    except Exception:
        return ""
    meta = MODULE_META.get(mod, {})
    name = meta.get("name", mod)
    desc = meta.get("desc", "")
    lines = [f"# {name}", ""]
    if desc:
        lines.append(f"> {desc}")
        lines.append("")
    lines.extend(["---", "", "## 可用命令"])
    commands = sorted([cmd for cmd, m in MODULE_MAP.items() if m == mod])
    for cmd in commands:
        lines.append(f"- `/{cmd}`")
    if not commands:
        lines.append("- 暂无命令")
    lines.extend(["", "💡 保存此模板后，`/菜单 <模块名>` 将以该 Markdown 回复。"])
    return "\n".join(lines)


def _build_command_default_markdown(cmd: str) -> str:
    """为单个命令生成默认模板 Markdown 占位内容。"""
    try:
        from src.modules.module_map import MODULE_META, MODULE_MAP, DEFAULT_MODULE
    except Exception:
        return ""
    mod = MODULE_MAP.get(cmd, DEFAULT_MODULE)
    meta = MODULE_META.get(mod, {})
    mod_name = meta.get("name", mod)
    mod_desc = meta.get("desc", "")
    lines = [
        f"# /{cmd}",
        "",
        f"> 所属模块：{mod_name}",
    ]
    if mod_desc:
        lines.append(f"> {mod_desc}")
    lines.extend([
        "",
        "---",
        "",
        "📝 默认回复占位。",
        "",
        f"保存此模板后，机器人将以该 Markdown 回复 `/{cmd}`。",
    ])
    return "\n".join(lines)


def known_slots() -> list:
    """返回建议的 slot 列表（供 GUI 下拉选择）。

    包括：
      - 基础口令：帮助、菜单
      - 主菜单二级分类：菜单 <分类>
      - 模块级菜单：菜单 <模块显示名>
      - 所有命令主键（来自 module_map）
      - 主菜单按钮 custom_id：menu_1~menu_6
      - 已保存的自定义模板 slot
    """
    slots_set = set()
    ordered = []

    def add(s: str):
        key = _normalize_slot(s)
        if key and key not in slots_set:
            slots_set.add(key)
            ordered.append(key)

    # 1. 基础
    add("帮助")
    add("菜单")

    # 2. 主菜单二级分类
    try:
        from src.modules.menu_manager import MENU_CATEGORIES
        for cat in MENU_CATEGORIES:
            add(f"菜单 {cat['cmd']}")
    except Exception:
        pass

    # 3. 模块级菜单（按 module_map 顺序）
    try:
        from src.modules.module_map import MODULE_ORDER, MODULE_META
        for mod in MODULE_ORDER:
            meta = MODULE_META.get(mod, {})
            name = meta.get("name")
            if name:
                add(f"菜单 {name}")
    except Exception:
        pass

    # 4. 所有命令主键
    try:
        from src.modules.module_map import MODULE_MAP
        for cmd in sorted(MODULE_MAP.keys()):
            add(cmd)
    except Exception:
        pass

    # 5. 主菜单按钮 custom_id
    for i in range(1, 7):
        add(f"menu_{i}")

    # 6. 已保存的自定义模板
    try:
        with _md_template_lock:
            for key in _MD_TEMPLATES.keys():
                add(key)
    except Exception:
        pass

    return ordered
