"""
菜单管理模块 - QQ机器人自定义菜单系统
支持：Markdown消息 + 消息按钮(Keyboard)
基于 QQ Bot API v2 的 markdown + keyboard 能力

能力说明（2026/04/23 更新）：
  - 单聊/群聊场景自定义 Markdown 和按钮能力已开放到所有机器人
  - 无需单独申请模板，直接用 content 字段发送自定义 Markdown
  - 按钮最多5行，每行最多5个
"""
from typing import List, Dict, Optional
from src.utils.logger import logger


# ─────────────────────────────────────────────
# 小程序入口（全局共享）
# ─────────────────────────────────────────────
# 🚨 花园功能已并入 BOTbuddy 小程序本体：旧「开心花园」scheme 短链
#    （旧「开心花园」小程序 scheme）由其平台生成，机器人侧无法自造，已整体废弃。
#    按钮 data 改为站内指令「小程序」，由 cmd_miniprogram 返回文字指引。
MINI_PROGRAM_LINK = "小程序"
MINI_PROGRAM_TIP = "微信搜索小程序「BOTbuddy」→ 底部「花园」"


# ─────────────────────────────────────────────
# 菜单定义
# ─────────────────────────────────────────────

# 一级菜单：6个分类，每个分类有图标、标题、按钮data、简短描述
MENU_CATEGORIES = [
    {
        "icon": "🔐",
        "title": "账号绑定",
        "desc": "绑定小程序，数据互通",
        "cmd": "绑定",
        "sub_commands": [
            {"label": "查看绑定", "cmd": "绑定"},
        ]
    },
    {
        "icon": "🌻",
        "title": "花园游戏",
        "desc": "种花浇水收获，开心农场",
        "cmd": "花园游戏",
        "sub_commands": [
            {"label": "花园状态", "cmd": "花园游戏"},
            {"label": "我的信息", "cmd": "我的信息"},
            {"label": "每日签到", "cmd": "签到"},
            {"label": "种子商城", "cmd": "种子商城"},
            {"label": "一键收获", "cmd": "全收"},
            {"label": "🏆 等级榜", "cmd": "等级榜"},
            {"label": "🌱 种植", "cmd": "菜单 种植"},
            {"label": "💧 养护", "cmd": "菜单 养护"},
        ]
    },
    {
        "icon": "🌿",
        "title": "我的花园",
        "desc": "同步小程序花园植物",
        "cmd": "我的花园",
        "sub_commands": [
            {"label": "我的花园", "cmd": "我的花园"},
            {"label": "今日花事", "cmd": "今日花事"},
            {"label": "养护指南", "cmd": "养护指南"},
            {"label": "🛠️ 养护工具", "cmd": "养护工具"},
        ]
    },
    {
        "icon": "🎯",
        "title": "趣味测试",
        "desc": "花语人格、幸运花、运势",
        "cmd": "人格",
        "sub_commands": [
            {"label": "花语人格", "cmd": "人格"},
            {"label": "今日幸运花", "cmd": "幸运花"},
            {"label": "花语百科", "cmd": "花语"},
            {"label": "今日运势", "cmd": "占卜"},
        ]
    },
    {
        "icon": "🌸",
        "title": "花卉知识",
        "desc": "养护问答、识花、诊断",
        "cmd": "花卉",
        "sub_commands": [
            {"label": "花卉问答", "cmd": "花卉 ", "enter": False},
            {"label": "拍照识花", "cmd": "识花"},
            {"label": "病害诊断", "cmd": "诊断"},
            {"label": "养护日历", "cmd": "/养护 月 城市", "enter": False},
        ]
    },
    {
        "icon": "🌤",
        "title": "天气资讯",
        "desc": "天气预报、新闻热点",
        "cmd": "天气",
        "sub_commands": [
            {"label": "天气预报", "cmd": "天气"},
            {"label": "天气提醒", "cmd": "天气提醒"},
            {"label": "今日热点", "cmd": "新闻"},
            {"label": "历史上的今天", "cmd": "历史"},
        ]
    },
]


# ─────────────────────────────────────────────
# Markdown 内容构建
# ─────────────────────────────────────────────

def build_main_menu_markdown(user_name: str = "", garden_summary: str = "") -> str:
    """
    构建一级菜单的 Markdown 内容（带动态参数）
    
    :param user_name: 用户昵称（动态参数）
    :param garden_summary: 花园状态摘要（动态参数，如"3块地种植中，1朵绽放"）
    :return: Markdown 字符串
    """
    greeting = f"👋 {user_name}，你好！" if user_name else "👋 你好！"
    
    lines = [
        "# 🌸 BOTbuddy",
        "",
        greeting,
        "",
    ]
    
    if garden_summary:
        lines.append(f"> {garden_summary}")
        lines.append("")
    
    lines.append("请点击下方按钮选择功能：")
    lines.append("")
    lines.append("---")
    lines.append("")
    
    # 列出6个一级菜单
    for i, cat in enumerate(MENU_CATEGORIES, 1):
        lines.append(f"{i}. {cat['icon']} **{cat['title']}** — {cat['desc']}")
    
    lines.append("")
    lines.append("---")
    lines.append("")
    lines.append("💡 也可直接发送指令，如 `花园游戏`、`天气` 等")
    
    return "\n".join(lines)


def build_sub_menu_markdown(category_index: int, user_name: str = "") -> str:
    """
    构建二级菜单的 Markdown 内容
    根据分类索引显示不同的详细操作指南
    
    :param category_index: 菜单分类索引（0-5）
    :param user_name: 用户昵称
    :return: Markdown 字符串
    """
    if category_index < 0 or category_index >= len(MENU_CATEGORIES):
        return "菜单不存在"
    
    cat = MENU_CATEGORIES[category_index]
    
    # 根据不同分类生成详细的操作指南
    if category_index == 1:  # 🌻 花园游戏
        return _build_happy_garden_guide(user_name)
    elif category_index == 2:  # 🌿 我的花园
        return _build_my_garden_guide(user_name)
    elif category_index == 3:  # 🎯 趣味测试
        return _build_fun_test_guide(user_name)
    elif category_index == 4:  # 🌸 花卉知识
        return _build_flower_knowledge_guide(user_name)
    elif category_index == 5:  # 🌤 天气资讯
        return _build_weather_guide(user_name)
    elif category_index == 0:  # 🔐 账号绑定
        return _build_bind_guide(user_name)
    else:
        # 默认：简单列表
        greeting = f"👋 {user_name}" if user_name else "👋"
        lines = [
            f"# {cat['icon']} {cat['title']}",
            "",
            f"{greeting}，请选择操作：",
            "",
            "---",
            "",
        ]
        for sub in cat["sub_commands"]:
            lines.append(f"- **{sub['label']}** — 发送 `{sub['cmd']}`")
        lines.append("")
        lines.append("💡 点击下方按钮快速操作")
        return "\n".join(lines)


def _build_happy_garden_guide(user_name: str = "") -> str:
    """构建花园游戏详细操作指南"""
    greeting = f"👋 {user_name}" if user_name else "👋"
    return "\n".join([
        "# 🌻 花园游戏 — 操作指南",
        "",
        f"{greeting}，欢迎来到花园游戏！",
        "",
        "🌸 **花卉生长阶段**：种子 → 发芽 → 生长 → 含苞 → 绽放",
        "",
        "✨ 绽放后可收获，收获奖励金币和经验",
        "",
        "⏰ 健康度低于50%请及时打药，降至0则枯萎",
        "",
        "💡 花园状态出现「绽放」字样即可 `/全收`",
        "",
        "---",
        "",
        "👇 点击下方按钮快速操作",
    ])


def _build_my_garden_guide(user_name: str = "") -> str:
    """构建我的花园详细操作指南"""
    greeting = f"👋 {user_name}" if user_name else "👋"
    return "\n".join([
        "# 🌿 我的花园 — 操作指南",
        "",
        f"{greeting}，这是你在小程序里种植的花园！",
        "",
        "---",
        "",
        "## 🌱 花园管理",
        "- `/我的花园` — 同步小程序花园植物列表",
        "- `/今日花事 [城市]` — 天气+季节性养护建议",
        "- `/养护指南 [类别]` — 浇水/施肥/修剪等指南",
        "- `/养护工具` — 浇水/换盆/施肥/病虫害等 8 大工具",
        "",
        "## 📝 说明",
        "我的花园与小程序数据同步，",
        "在小程序里种植的花卉会在这里显示。",
        "",
        "💡 花园状态：",
        "- 🌱 种子期 — 刚刚种植",
        "- 🌿 生长期 — 需要浇水施肥",
        "- 🌺 含苞期 — 即将绽放",
        "- 🌸 绽放期 — 可以收获了！",
        "",
        "👇 点击下方按钮快速操作",
    ])


def _build_fun_test_guide(user_name: str = "") -> str:
    """构建趣味测试详细操作指南"""
    greeting = f"👋 {user_name}" if user_name else "👋"
    return "\n".join([
        "# 🎯 趣味测试 — 操作指南",
        "",
        f"{greeting}，来玩点有趣的吧！",
        "",
        "---",
        "",
        "## 🎲 趣味测试",
        "- `/人格` — 今日花语人格侧写",
        "- `/幸运花` — 今日幸运花 & 花语",
        "- `/花语 [花名]` — 花语百科查询",
        "- `/占卜` — 今日运势占卜",
        "",
        "## 💡 说明",
        "所有测试均由AI生成，仅供娱乐～",
        "",
        "👇 点击下方按钮快速操作",
    ])


def _build_flower_knowledge_guide(user_name: str = "") -> str:
    """构建花卉知识详细操作指南"""
    greeting = f"👋 {user_name}" if user_name else "👋"
    return "\n".join([
        "# 🌸 花卉知识 — 操作指南",
        "",
        f"{greeting}，不懂就问，我来帮你！",
        "",
        "---",
        "",
        "## 📚 知识查询",
        "- `/花卉 <问题>` — 花卉养护问答",
        "- `/识花` — 拍照识花（发送图片）",
        "- `/诊断` — 拍照诊断病虫害（发送图片）",
        "- `/养护 [月] [城市]` — 当月养护日历",
        "",
        "## 💡 示例",
        "- `/花卉 玫瑰怎么浇水`",
        "- `/养护 6 上海` — 查看6月上海养护日历",
        "",
        "👇 点击下方按钮快速操作",
    ])


def _build_weather_guide(user_name: str = "") -> str:
    """构建天气资讯详细操作指南"""
    greeting = f"👋 {user_name}" if user_name else "👋"
    return "\n".join([
        "# 🌤 天气资讯 — 操作指南",
        "",
        f"{greeting}，关注天气，关爱花卉！",
        "",
        "---",
        "",
        "## 🌦 天气服务",
        "- `/天气 <城市>` — 天气预报",
        "- `/天气提醒 <城市>` — 天气联动养护提醒",
        "- `/新闻` — 今日热点新闻",
        "- `/历史` — 历史上的今天",
        "",
        "## 💡 示例",
        "- `/天气 上海`",
        "- `/天气提醒 北京`",
        "",
        "👇 点击下方按钮快速操作",
    ])


def _build_bind_guide(user_name: str = "") -> str:
    """构建账号绑定详细操作指南"""
    greeting = f"👋 {user_name}" if user_name else "👋"
    return "\n".join([
        "# 🔐 账号绑定 — 操作指南",
        "",
        f"{greeting}，绑定小程序账号后，数据才能互通哦！",
        "",
        "---",
        "",
        "## 📝 绑定步骤",
        "1. 打开微信小程序「BOTbuddy」",
        "2. 进入「我的」→「QQ绑定」。",
        "3. 获取绑定码，并复制。",
        "4. 点击下方「🔗 绑定」按钮",
        "5. 在输入框补上绑定码后发送",
        "",
        "💡 绑定后，小程序里的花园数据会同步到QQ机器人",
        "",
        "👇 点击「🔗 绑定」按钮，再输入验证码",
    ])


# ─────────────────────────────────────────────
# Keyboard 按钮构建
# ─────────────────────────────────────────────

def _make_button(btn_id: str, label: str, data: str, style: int = 1,
                 enter: bool = False, btn_type: int = 2) -> dict:
    """
    构建单个按钮
    
    :param btn_id: 按钮唯一ID
    :param label: 按钮显示文字
    :param data: 点击后发送的指令数据（type=2）或跳转链接（type=0）
    :param style: 0=灰色线框, 1=蓝色线框
    :param enter: 是否自动发送（仅C2C单聊有效，type=2时有效）
    :param btn_type: 按钮类型 0=跳转链接, 2=指令按钮
    :return: button JSON 对象
    """
    action = {
        "type": btn_type,
        "permission": {"type": 2},  # 所有人可操作
        "unsupport_tips": "请更新QQ版本以使用此功能"
    }
    if btn_type == 0:
        # 跳转链接按钮：data 是 URL
        action["data"] = data
    else:
        # 指令按钮：data 是指令文本，enter 控制是否自动发送
        action["data"] = data
        action["enter"] = enter

    return {
        "id": btn_id,
        "render_data": {
            "label": label,
            "visited_label": label,
            "style": style
        },
        "action": action
    }


def build_main_menu_keyboard() -> dict:
    """
    构建一级菜单的按钮键盘
    布局：5行（QQ API 限制最多5行）
    
    Row 1-3: 6 个分类菜单（每行2个）
    Row 4: 花卉分类 + 同城助手
    Row 5: 打开 BOTbuddy + 帮助 + 加群
    
    :return: keyboard JSON 对象
    """
    rows = []
    # 每2个分类一行
    for i in range(0, len(MENU_CATEGORIES), 2):
        buttons = []
        for j in range(2):
            if i + j < len(MENU_CATEGORIES):
                cat = MENU_CATEGORIES[i + j]
                btn_id = f"menu_{i + j + 1}"
                label = f"{cat['icon']} {cat['title']}"
                # 一级按钮：data = "菜单 <分类名>" → 触发 cmd_menu 并显示二级子菜单
                # C2C场景 enter=true 自动发送；群聊需手动发送（API限制）
                buttons.append(_make_button(btn_id, label, f"菜单 {cat['cmd']}", enter=True))
        if buttons:
            rows.append({"buttons": buttons})
    
    # 花卉分类 + 同城助手（CLA-qq-bot 同城助手入口）
    rows.append({
        "buttons": [
            _make_button(
                "flower_category", "🌺 花卉分类",
                "/花卉分类", enter=True
            ),
            _make_button(
                "community_entry", "🏘️ 同城助手",
                "/同城助手", enter=True
            ),
        ]
    })
    # 小程序入口 + 帮助 + 加群（合并到1行避免超5行限制）
    rows.append({
        "buttons": [
            _make_button(
                "miniprogram_entry", "📱 小程序入口",
                MINI_PROGRAM_LINK, style=0, enter=True
            ),
            _make_button(
                "help_text", "💡 帮助",
                "帮助", style=0, enter=True
            ),
            _make_button(
                "join_group", "👥 加群",
                "https://qm.qq.com/q/oYRngBsXmg", style=0, btn_type=0
            ),
        ]
    })
    
    return {
        "content": {
            "rows": rows
        }
    }


def build_bind_menu_keyboard() -> dict:
    """
    构建账号绑定菜单的自定义按钮键盘
    
    布局：
      行1: [🔗 绑定] [🔍 查看状态]
      行2: [🌱 打开小程序]
      行3: [⬅️ 返回主菜单]
    
    「绑定」按钮 enter=False → 点击后"绑定 "出现在输入框，不自动发送
    用户可在后面补充验证码/OpenID后手动发送
    """
    rows = [
        # 第一行：绑定 + 查看状态
        {"buttons": [
            _make_button("bind_action", "🔗 绑定", "绑定 ", style=1, enter=False),
            _make_button("bind_status", "🔍 查看状态", "绑定 状态", style=1, enter=True),
        ]},
        # 第二行：小程序入口
        {"buttons": [
            _make_button("bind_miniprogram", "📱 小程序入口", MINI_PROGRAM_LINK, style=0, enter=True),
        ]},
        # 第三行：返回主菜单
        {"buttons": [
            _make_button("bind_back", "⬅️ 返回主菜单", "帮助", style=0, enter=True),
        ]},
    ]
    return {"content": {"rows": rows}}


def build_sub_menu_keyboard(category_index: int) -> dict:
    """
    构建二级菜单的按钮键盘
    点击二级菜单按钮 → 直接执行对应命令
    
    :param category_index: 菜单分类索引（0-5）
    :return: keyboard JSON 对象
    """
    if category_index < 0 or category_index >= len(MENU_CATEGORIES):
        return {"content": {"rows": []}}
    
    # 账号绑定使用自定义键盘
    if category_index == 0:
        return build_bind_menu_keyboard()
    
    cat = MENU_CATEGORIES[category_index]
    rows = []
    
    # 子命令按钮，每行最多3个
    # C2C场景 enter=true 自动发送；群聊需手动发送（API限制）
    subs = cat["sub_commands"]
    for i in range(0, len(subs), 3):
        buttons = []
        for j in range(3):
            if i + j < len(subs):
                sub = subs[i + j]
                btn_id = f"sub_{category_index}_{i + j + 1}"
                buttons.append(_make_button(btn_id, sub["label"], sub["cmd"],
                                             enter=sub.get("enter", True)))
        if buttons:
            rows.append({"buttons": buttons})
    
    # 最后一行加"返回主菜单"按钮
    rows.append({
        "buttons": [
            _make_button("back_main", "⬅️ 返回主菜单", "帮助", style=0, enter=True)
        ]
    })
    
    return {
        "content": {
            "rows": rows
        }
    }


# ─────────────────────────────────────────────
# 消息构建（Markdown + Keyboard 组合）
# ─────────────────────────────────────────────

def build_main_menu_message(user_name: str = "", garden_summary: str = "") -> dict:
    """
    构建一级菜单完整消息（Markdown + Keyboard）
    
    :param user_name: 用户昵称（动态参数）
    :param garden_summary: 花园摘要（动态参数）
    :return: {"markdown": {...}, "keyboard": {...}}
    """
    return {
        "markdown": {
            "content": build_main_menu_markdown(user_name, garden_summary)
        },
        "keyboard": build_main_menu_keyboard()
    }


def build_sub_menu_message(category_index: int, user_name: str = "") -> dict:
    """
    构建二级菜单完整消息（Markdown + Keyboard）
    
    :param category_index: 菜单分类索引（0-5）
    :param user_name: 用户昵称
    :return: {"markdown": {...}, "keyboard": {...}}
    """
    return {
        "markdown": {
            "content": build_sub_menu_markdown(category_index, user_name)
        },
        "keyboard": build_sub_menu_keyboard(category_index)
    }


def get_category_index_by_cmd(cmd: str) -> int:
    """
    根据命令名查找所属的分类索引
    
    :param cmd: 命令名
    :return: 分类索引，找不到返回 -1
    """
    cmd_lower = cmd.lower().strip()
    for i, cat in enumerate(MENU_CATEGORIES):
        if cat["cmd"].lower() == cmd_lower:
            return i
        for sub in cat["sub_commands"]:
            if sub["cmd"].lower() == cmd_lower:
                return i
    return -1


# ─────────────────────────────────────────────
# 菜单导航命令映射
# ─────────────────────────────────────────────

# 特殊命令：点击主菜单按钮后，展示对应的二级子菜单
SUB_MENU_COMMANDS = {
    "绑定": 0,      # 🔐 账号绑定
    "花园游戏": 1,   # 🌻 花园游戏
    "我的花园": 2,   # 🌿 我的花园
    "人格": 3,       # 🎯 趣味测试
    "花卉": 4,       # 🌸 花卉知识
    "天气": 5,       # 🌤 天气资讯
}


# ─────────────────────────────────────────────
# 多级菜单 — 种植 & 养护（三级/四级交互）
# ─────────────────────────────────────────────
# 新流程：种植 → 选地块 → 选花卉 → 执行种植

def build_plant_land_select_markdown() -> str:
    """构建种植入口：地块选择的 Markdown"""
    return "\n".join([
        "# 🌱 种植 — 选择地块",
        "",
        "📌 **操作步骤**：选择地块 → 选择花卉 → 自动种植",
        "",
        "💰 不同种子消耗不同货币（💧水滴 / 💰金币）",
        "",
        "⏳ 种植后需等待生长周期，及时浇水和施肥可加速成长",
        "",
        "---",
        "",
        "👇 请选择要种植的地块",
    ])


def build_plant_land_select_keyboard() -> dict:
    """构建种植入口：地块选择按钮键盘"""
    rows = []
    # 第一行：地块 1-3
    rows.append({"buttons": [
        _make_button(f"plant_land_{i}", f"第{i}块地", f"选花 {i}", enter=True)
        for i in range(1, 4)
    ]})
    # 第二行：地块 4-6
    rows.append({"buttons": [
        _make_button(f"plant_land_{i}", f"第{i}块地", f"选花 {i}", enter=True)
        for i in range(4, 7)
    ]})
    # 返回按钮
    rows.append({
        "buttons": [
            _make_button("plant_back", "⬅️ 返回主菜单", "帮助", style=0, enter=True)
        ]
    })
    return {"content": {"rows": rows}}


def build_plant_land_select_message() -> dict:
    """构建种植入口完整消息：地块选择"""
    return {
        "markdown": {"content": build_plant_land_select_markdown()},
        "keyboard": build_plant_land_select_keyboard()
    }


def build_flower_list_markdown(flowers: list, land_index: int = 0, page: int = 1) -> str:
    """
    构建花卉选择列表的 Markdown 内容（三级菜单，支持分页）

    :param flowers: 花卉列表，每项含 name, icon, price, levelRequired 等
    :param land_index: 已选地块号（0表示未选）
    :param page: 当前页码（从1开始）
    :return: Markdown 字符串
    """
    PER_PAGE = 8
    total = len(flowers)
    total_pages = (total + PER_PAGE - 1) // PER_PAGE if total > 0 else 1
    page = max(1, min(page, total_pages))

    land_hint = f"（第**{land_index}**块地）" if land_index > 0 else ""
    page_hint = f" 第**{page}/**{total_pages}页" if total_pages > 1 else ""
    lines = [
        f"# 🌸 选择花卉{land_hint}{page_hint}",
        "",
    ]

    start = (page - 1) * PER_PAGE
    end = min(start + PER_PAGE, total)
    display = flowers[start:end]

    for i, f in enumerate(display):
        global_idx = start + i + 1
        icon = f.get("icon", "🌸")
        name = f.get("name", "未知")
        price = f.get("price", 0)
        lvl = f.get("levelRequired", 1)
        currency = f.get("currency", "💧")
        lines.append(f"{global_idx}. {icon} **{name}** — {currency}{price} Lv.{lvl}")

    return "\n".join(lines)


def build_flower_list_keyboard(flowers: list, land_index: int = 0, page: int = 1) -> dict:
    """
    构建花卉列表按钮键盘（三级菜单，支持分页）
    每行4个花卉按钮 + 翻页行 + 返回/商城行

    QQ Bot 内联键盘限制：总行数不超过约10行
    本函数每页显示 PER_PAGE 个花卉按钮（2行×4=8个）+ 翻页行 + 操作行 ≈ 4行

    :param flowers: 花卉列表
    :param land_index: 已选地块号（0表示未选，按钮只发花名）
    :param page: 当前页码（从1开始）
    :return: keyboard JSON
    """
    PER_PAGE = 8   # 每页显示花卉数（2行×4列）
    COLS = 4       # 每行按钮数

    total = len(flowers)
    total_pages = (total + PER_PAGE - 1) // PER_PAGE if total > 0 else 1
    page = max(1, min(page, total_pages))

    rows = []

    start = (page - 1) * PER_PAGE
    end = min(start + PER_PAGE, total)
    display = flowers[start:end]

    # 每行 COLS 个花卉按钮
    for i in range(0, len(display), COLS):
        buttons = []
        for j in range(COLS):
            if i + j < len(display):
                f = display[i + j]
                icon = f.get("icon", "🌸")
                name = f.get("name", "未知")
                btn_id = f"flower_{start + i + j}"
                # 如果已有地块号 → 直接执行种植命令「种 <花名> <地块号>」
                if land_index > 0:
                    action_data = f"种 {name} {land_index}"
                    label = f"{icon}{name}"
                else:
                    action_data = f"选地 {name}"
                    label = f"{icon}{name}"
                buttons.append(_make_button(btn_id, label, action_data, enter=True))
        if buttons:
            rows.append({"buttons": buttons})

    # 翻页行：◀️上一页 | 第X/Y页 | 下一页▶️
    if total_pages > 1:
        page_buttons = []
        if page > 1:
            page_buttons.append(_make_button("page_prev", "◀️上一页",
                f"选花 {land_index} {page - 1}", enter=True))
        else:
            page_buttons.append(_make_button("page_prev", "  ", "noop_prev", style=2, enter=False))

        page_buttons.append(_make_button("page_info", f"{page}/{total_pages}", "noop_info", style=2, enter=False))

        if page < total_pages:
            page_buttons.append(_make_button("page_next", "下一页▶️",
                f"选花 {land_index} {page + 1}", enter=True))
        else:
            page_buttons.append(_make_button("page_next", "  ", "noop_next", style=2, enter=False))

        rows.append({"buttons": page_buttons})

    # 底部操作行：返回 + 商城
    back_cmd = "菜单 种植" if land_index > 0 else "菜单 花园游戏"
    back_label = "⬅️ 返回"
    rows.append({
        "buttons": [
            _make_button("flower_back", back_label, back_cmd, style=0, enter=True),
            _make_button("flower_shop", "🛒 商城", "种子商城", style=0, enter=True),
        ]
    })

    # 返回主菜单行
    rows.append({
        "buttons": [
            _make_button("flower_main_menu", "⬅️ 返回主菜单", "帮助", style=0, enter=True),
        ]
    })

    return {"content": {"rows": rows}}


def build_flower_list_message(flowers: list, land_index: int = 0, page: int = 1) -> dict:
    """构建花卉选择完整消息（Markdown + Keyboard，支持分页）"""
    return {
        "markdown": {"content": build_flower_list_markdown(flowers, land_index, page)},
        "keyboard": build_flower_list_keyboard(flowers, land_index, page)
    }


def build_land_select_markdown(target_name: str, action_label: str = "种植") -> str:
    """
    构建土地选择 Markdown（四级菜单）

    :param target_name: 目标名称（如花名 或 操作类型如"浇水"）
    :param action_label: 操作标签（"种植"/"浇水"/"施肥"/"打药"/"铲除"）
    :return: Markdown 字符串
    """
    emoji_map = {"种植": "🌱", "浇水": "💧", "施肥": "🧪", "打药": "💊", "铲除": "🔨"}
    icon = emoji_map.get(action_label, "📌")

    if action_label == "种植":
        lines = [
            f"# {icon} 选择地块",
            "",
        ]
    else:
        lines = [
            f"# {icon} 选择{action_label}地块",
            "",
        ]

    return "\n".join(lines)


def build_land_select_keyboard(target_name: str, action_label: str = "种植") -> dict:
    """
    构建土地选择按钮键盘（四级菜单）
    6个地块按钮 + 返回按钮

    :param target_name: 目标名称（花名或操作类型）
    :param action_label: 操作标签
    :return: keyboard JSON
    """
    rows = []
    # 第一行：地块 1-3
    rows.append({"buttons": [
        _make_button(f"land_{i}", f"第{i}块地 🌱", _build_action_data(action_label, target_name, i), enter=True)
        for i in range(1, 4)
    ]})
    # 第二行：地块 4-6
    rows.append({"buttons": [
        _make_button(f"land_{i}", f"第{i}块地 🌱", _build_action_data(action_label, target_name, i), enter=True)
        for i in range(4, 7)
    ]})

    # 返回按钮
    back_cmd = "菜单 种植" if action_label == "种植" else "菜单 养护"
    back_label = "⬅️ 返回种植" if action_label == "种植" else "⬅️ 返回养护"
    rows.append({
        "buttons": [
            _make_button("land_back", back_label, back_cmd, style=0, enter=True)
        ]
    })

    return {"content": {"rows": rows}}


def _build_action_data(action_label: str, target_name: str, land_index: int) -> str:
    """构建最终操作的指令数据"""
    if action_label == "种植":
        return f"种 {target_name} {land_index}"
    elif action_label == "铲除":
        return f"铲除 {land_index}"
    else:
        return f"{action_label} {land_index}"


def build_land_select_message(target_name: str, action_label: str = "种植") -> dict:
    """构建土地选择完整消息"""
    return {
        "markdown": {"content": build_land_select_markdown(target_name, action_label)},
        "keyboard": build_land_select_keyboard(target_name, action_label)
    }


def build_care_menu_markdown() -> str:
    """构建养护操作选择的 Markdown（三级菜单）"""
    return "\n".join([
        "# 🛠 养护操作",
        "",
        "📌 **养护指南**：",
        "- 💧 **浇水** — 消耗1滴💧，促进生长（每天可多次）",
        "- 🧪 **施肥** — 消耗2滴💧，大幅加速成长",
        "- 💊 **打药** — 治疗病虫害，恢复健康度（健康<50%时务必使用）",
        "- 🔨 **铲除** — 清除枯萎作物，释放地块",
        "",
        "⚠️ 作物绽放后无法浇水/施肥/打药，请直接收获",
        "",
        "---",
        "",
        "👇 选择要执行的养护操作",
    ])


def build_care_menu_keyboard() -> dict:
    """构建养护操作按钮键盘（三级菜单）"""
    rows = [
        {"buttons": [
            _make_button("care_water", "💧 浇水", "选地 浇水", enter=True),
            _make_button("care_fertilize", "🧪 施肥", "选地 施肥", enter=True),
        ]},
        {"buttons": [
            _make_button("care_pesticide", "💊 打药", "选地 打药", enter=True),
            _make_button("care_remove", "🔨 铲除", "选地 铲除", enter=True),
        ]},
        {"buttons": [
            _make_button("care_back", "⬅️ 返回花园游戏", "菜单 花园游戏", style=0, enter=True),
            _make_button("care_harvest", "✂️ 一键收获", "全收", style=0, enter=True),
        ]},
    ]
    return {"content": {"rows": rows}}


def build_care_menu_message() -> dict:
    """构建养护操作完整消息"""
    return {
        "markdown": {"content": build_care_menu_markdown()},
        "keyboard": build_care_menu_keyboard()
    }


# ─────────────────────────────────────────────
# 花园状态视图 — 带按钮的 /花园游戏 输出
# ─────────────────────────────────────────────

def build_happy_garden_status_keyboard() -> dict:
    """
    构建花园状态视图的操作按钮键盘
    用于 /花园游戏 命令输出底部，替代原来的纯文本提示
    布局：3行操作按钮 + 1行返回按钮
    """
    rows = [
        # 第一行：种植 + 浇水
        {"buttons": [
            _make_button("garden_plant", "🌱 种植", "菜单 种植", enter=True),
            _make_button("garden_water", "💧 浇水", "选地 浇水", enter=True),
        ]},
        # 第二行：施肥 + 一键收获
        {"buttons": [
            _make_button("garden_fertilize", "🧪 施肥", "选地 施肥", enter=True),
            _make_button("garden_harvest_all", "✂️ 一键收获", "全收", enter=True),
        ]},
        # 第三行：签到 + 打药
        {"buttons": [
            _make_button("garden_sign", "📋 签到", "签到", enter=True),
            _make_button("garden_pesticide", "💊 打药", "选地 打药", enter=True),
        ]},
        # 第四行：返回花园游戏菜单 + 种子商城 + 兑换
        {"buttons": [
            _make_button("garden_back", "⬅️ 返回花园游戏", "菜单 花园游戏", style=0, enter=True),
            _make_button("garden_shop", "🛒 种子商城", "种子商城", style=0, enter=True),
            _make_button("garden_exchange", "💱 兑换", "兑换", enter=True),
        ]},
    ]
    return {"content": {"rows": rows}}


def build_seed_shop_keyboard() -> dict:
    """
    构建种子商城的操作按钮键盘
    用于 /种子商城 命令输出底部，替代原来的纯文本提示
    布局：3行操作按钮 + 1行返回按钮（与花园游戏状态页保持一致风格）
    """
    rows = [
        # 第一行：种植 + 浇水
        {"buttons": [
            _make_button("shop_plant", "🌱 种植", "菜单 种植", enter=True),
            _make_button("shop_water", "💧 浇水", "选地 浇水", enter=True),
        ]},
        # 第二行：施肥 + 一键收获
        {"buttons": [
            _make_button("shop_fertilize", "🧪 施肥", "选地 施肥", enter=True),
            _make_button("shop_harvest_all", "✂️ 一键收获", "全收", enter=True),
        ]},
        # 第三行：签到 + 打药
        {"buttons": [
            _make_button("shop_sign", "📋 签到", "签到", enter=True),
            _make_button("shop_pesticide", "💊 打药", "选地 打药", enter=True),
        ]},
        # 第四行：返回花园游戏菜单
        {"buttons": [
            _make_button("shop_back", "⬅️ 返回花园游戏", "菜单 花园游戏", style=0, enter=True),
        ]},
    ]
    return {"content": {"rows": rows}}


def build_bound_status_keyboard() -> dict:
    """
    构建已绑定状态查询页的按钮键盘

    布局：
      行1: [🌱 我的花园] [🎮 花园游戏]
      行2: [📋 返回主菜单]
    """
    rows = [
        {"buttons": [
            _make_button("bound_garden", "🌱 我的花园", "我的花园", enter=True),
            _make_button("bound_game", "🎮 花园游戏", "花园游戏", enter=True),
        ]},
        {"buttons": [
            _make_button("bound_menu", "📋 返回主菜单", "帮助", style=0, enter=True),
        ]},
    ]
    return {"content": {"rows": rows}}


def build_bind_success_keyboard() -> dict:
    """
    构建绑定成功后回复的按钮键盘
    
    布局：
      行1: [🏠 花园游戏] [📱 小程序入口] [💱 兑换]
      行2: [📋 主菜单]
    """
    rows = [
        {"buttons": [
            _make_button("bind_ok_garden", "🏠 花园游戏", "花园游戏", enter=True),
            _make_button("bind_ok_miniprogram", "📱 小程序入口", MINI_PROGRAM_LINK, style=0, enter=True),
            _make_button("bind_ok_exchange", "💱 兑换", "兑换", enter=True),
        ]},
        {"buttons": [
            _make_button("bind_ok_menu", "📋 主菜单", "菜单", style=0, enter=True),
        ]},
    ]
    return {"content": {"rows": rows}}


def build_exchange_keyboard() -> dict:
    """
    构建兑换页面按钮键盘
    
    布局：
      行1: [💰 金币兑换水滴(5:1)] [⭐ 积分兑换水滴(10:1)]
      行2: [📋 主菜单]
    """
    rows = [
        {"buttons": [
            _make_button("exchange_gold", "💰 金币兑换水滴", "兑换 金币", enter=True),
            _make_button("exchange_points", "⭐ 积分兑换水滴", "兑换 积分", enter=True),
        ]},
        {"buttons": [
            _make_button("exchange_menu", "📋 主菜单", "菜单", enter=True),
        ]},
    ]
    return {"content": {"rows": rows}}


def build_exchange_amount_keyboard(exchange_type: str, balance: int) -> dict:
    """
    构建兑换数量选择键盘
    
    Args:
        exchange_type: "金币" 或 "积分"
        balance: 当前余额
    
    布局：
      行1: [50金币→10滴] [100金币→20滴]
      行2: [500金币→100滴] [1000金币→200滴]
      行3: [全部(余额)] [⬅️ 返回兑换]
    """
    emoji = "💰" if exchange_type == "金币" else "⭐"
    rate = 5 if exchange_type == "金币" else 10
    
    # 生成预设数量按钮
    presets = _generate_exchange_presets(balance, rate)
    
    rows = []
    # 每行两个按钮
    for i in range(0, len(presets), 2):
        row_buttons = []
        for j in range(i, min(i + 2, len(presets))):
            amt, drops = presets[j]
            label = f"{amt}{exchange_type}→{drops}滴"
            row_buttons.append(
                _make_button(f"exchange_{exchange_type}_{amt}", label, f"兑换 {exchange_type} {amt}", enter=True)
            )
        rows.append({"buttons": row_buttons})
    
    # 末行：全部 + 返回
    preset_count = len(presets)
    last_row = []
    if preset_count > 0 and preset_count != balance:  # 避免"全部"和最大预设重复
        all_drops = balance // rate
        last_row.append(
            _make_button(f"exchange_{exchange_type}_all", f"全部({balance})→{all_drops}滴",
                        f"兑换 {exchange_type} {balance}", enter=True)
        )
    last_row.append(
        _make_button("exchange_back", "⬅️ 返回", "兑换", enter=True)
    )
    rows.append({"buttons": last_row})
    
    return {"content": {"rows": rows}}


def _generate_exchange_presets(balance: int, rate: int) -> list:
    """
    根据余额生成预设兑换数量
    
    Args:
        balance: 当前余额
        rate: 兑换比率
    
    Returns:
        [(amount, drops), ...] 列表
    """
    if balance < rate:
        return []
    
    presets = []
    if rate == 5:  # 金币
        for amt in [50, 100, 500, 1000, 2000, 5000]:
            if amt <= balance and amt % rate == 0:
                presets.append((amt, amt // rate))
    else:  # 积分
        for amt in [50, 100, 200, 500, 1000, 2000]:
            if amt <= balance and amt % rate == 0:
                presets.append((amt, amt // rate))
    
    # 避免太多按钮（最多 8 个预设）
    return presets[:8]


def build_myinfo_keyboard() -> dict:
    """
    构建「我的信息」页面底部按钮键盘
    
    布局：
      行1: [📋 签到] [🌻 花园游戏]
      行2: [💱 兑换] [📋 主菜单]
    """
    rows = [
        {"buttons": [
            _make_button("myinfo_sign", "📋 签到", "签到", enter=True),
            _make_button("myinfo_garden", "🌻 花园游戏", "花园游戏", enter=True),
        ]},
        {"buttons": [
            _make_button("myinfo_exchange", "💱 兑换", "兑换", enter=True),
            _make_button("myinfo_menu", "📋 主菜单", "菜单", enter=True),
        ]},
    ]
    return {"content": {"rows": rows}}


def build_daily_flower_keyboard() -> dict:
    """
    构建「今日花事」结果页底部按钮键盘

    布局：
      行1: [🌻 花园游戏] [🌿 我的花园]
      行2: [📋 主菜单]
    """
    rows = [
        {"buttons": [
            _make_button("df_garden", "🌻 花园游戏", "花园游戏", enter=True),
            _make_button("df_mygarden", "🌿 我的花园", "我的花园", enter=True),
        ]},
        {"buttons": [
            _make_button("df_menu", "📋 主菜单", "菜单", enter=True),
        ]},
    ]
    return {"content": {"rows": rows}}


def build_guide_keyboard() -> dict:
    """
    构建「养护指南」底部按钮键盘（同步 tipDetail seasonGuides 顺序和图标）

    布局：
      行1: [💧 浇水] [🪴 换盆] [✂️ 修剪]
      行2: [🧪 施肥] [🌱 繁殖] [🐛 病虫害]
      行3: [🏠 我的花园] [📋 主菜单]
    """
    rows = [
        {"buttons": [
            _make_button("guide_water", "💧 浇水", "养护指南 浇水", enter=True),
            _make_button("guide_repot", "🪴 换盆", "养护指南 换盆", enter=True),
            _make_button("guide_prune", "✂️ 修剪", "养护指南 修剪", enter=True),
        ]},
        {"buttons": [
            _make_button("guide_fert", "🧪 施肥", "养护指南 施肥", enter=True),
            _make_button("guide_prop", "🌱 繁殖", "养护指南 繁殖", enter=True),
            _make_button("guide_pest", "🐛 病虫害", "养护指南 病虫害", enter=True),
        ]},
        {"buttons": [
            _make_button("guide_garden", "🏠 我的花园", "我的花园", enter=True),
            _make_button("guide_menu", "📋 主菜单", "菜单", enter=True),
        ]},
    ]
    return {"content": {"rows": rows}}


def build_garden_keyboard() -> dict:
    """
    构建「我的花园」底部按钮键盘

    布局：
      行1: [🛠️ 养护工具] [🌦️ 今日花事] [📖 养护指南]
      行2: [🗑️ 删除花卉] [🌿 添加花卉] [📋 主菜单]
    """
    rows = [
        {"buttons": [
            _make_button("garden_tools", "🛠️ 养护工具", "养护工具", enter=True),
            _make_button("garden_weather", "🌦️ 今日花事", "今日花事", enter=True),
            _make_button("garden_guide", "📖 养护指南", "养护指南", enter=True),
        ]},
        {"buttons": [
            _make_button("garden_delete_plant", "🗑️ 删除花卉", "/删除花卉 植物名称", enter=False),
            _make_button("garden_add_plant", "🌿 添加花卉", "/添加花卉 植物名称 分类 位置", enter=False),
            _make_button("garden_menu", "📋 主菜单", "菜单", enter=True),
        ]},
    ]
    return {"content": {"rows": rows}}


# ──────────────────── 养护工具面板键盘 ────────────────────
# 同步小程序 pages/tools/tools.js 的 13 个工具 + 快速操作 + 智能诊断

def build_tools_keyboard() -> dict:
    """
    构建「养护工具」完整面板底部按钮键盘

    布局（同步小程序 tools 页面）：
      行1: [💧 浇水提醒] [🪴 换盆日历] [✂️ 修剪提醒]
      行2: [🧪 施肥记录] [📊 养护统计] [🦟 病虫害记录]
      行3: [📋 园艺日记] [🌱 繁殖日历] [☀️ 光照监测]
      行4: [🌡️ 温湿度]   [🔬 土壤pH]  [🧹 清洁记录]
      行5: [⚡ 快速操作区]           [返回]
    """
    rows = [
        # ── 常用工具库 · 第1行 ──
        {"buttons": [
            _make_button("tool_water", "💧 浇水提醒", "浇水提醒", enter=True),
            _make_button("tool_repot", "🪴 换盆日历", "换盆日历", enter=True),
            _make_button("tool_prune", "✂️ 修剪提醒", "修剪提醒", enter=True),
        ]},
        # ── 常用工具库 · 第2行 ──
        {"buttons": [
            _make_button("tool_fert", "🧪 施肥记录", "施肥记录", enter=True),
            _make_button("tool_stats", "📊 养护统计", "养护统计", enter=True),
            _make_button("tool_pest", "🦟 病虫害记录", "/病虫害历史", enter=True),
        ]},
        # ── 常用工具库 · 第3行 ──
        {"buttons": [
            _make_button("tool_diary", "📋 园艺日记", "园艺日记", enter=True),
            _make_button("tool_prop", "🌱 繁殖日历", "繁殖日历", enter=True),
            _make_button("tool_light", "☀️ 光照监测", "光照监测", enter=True),
        ]},
        # ── 常用工具库 · 第4行（NEW/开发中） ──
        {"buttons": [
            _make_button("tool_temp", "🌡️ 温湿度", "温湿度记录", enter=True),
            _make_button("tool_ph", "🔬 土壤pH", "土壤检测", enter=True),
            _make_button("tool_clean", "🧹 清洁记录", "清洁记录", enter=True),
        ]},
        # ── 快速操作 + 返回 ──
        {"buttons": [
            _make_button("tool_diagnose", "📸 拍照识病", "拍照识病", enter=True),
            _make_button("tool_growth", "📝 记录生长", "记录生长", enter=True),
            _make_button("tool_back", "📋 主菜单", "菜单", enter=True),
        ]},
    ]
    return {"content": {"rows": rows}}
