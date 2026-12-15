"""
浇水助手核心模块
功能：
- 用户植物管理（添加、删除、列表）
- 浇水记录追踪
- 智能浇水建议（结合天气）
- 自动生成浇水提醒
"""
import asyncio
import json
import uuid
import time
from datetime import datetime, timedelta
from pathlib import Path
from typing import Optional, List, Dict

from src.modules.water_knowledge import (
    get_plant_water_info,
    get_watering_interval,
    get_watering_tips,
    get_watering_reminder_text,
    get_season,
    PLANT_WATER_NEEDS
)
from src.modules.weather import fetch_weather, CITY_COORDS
from src.modules.water_weather_analyzer import (
    analyze_watering_for_city,
    generate_garden_weather_report,
    WateringWeatherAnalyzer,
    get_analyzer
)
from src.utils.logger import logger

# ── 数据存储 ────────────────────────────────────────────────────
DATA_DIR = Path("data/watering")
DATA_DIR.mkdir(parents=True, exist_ok=True)
USERS_FILE = DATA_DIR / "user_plants.json"
HISTORY_FILE = DATA_DIR / "watering_history.json"

# ── 内存缓存 ────────────────────────────────────────────────────
_user_plants: Dict[str, list] = {}  # {user_id: [plant, ...]}
_watering_history: Dict[str, list] = {}  # {user_id: [record, ...]}


def _load_data():
    """加载数据"""
    global _user_plants, _watering_history

    if USERS_FILE.exists():
        try:
            _user_plants = json.loads(USERS_FILE.read_text(encoding="utf-8"))
        except Exception:
            _user_plants = {}
    else:
        _user_plants = {}

    if HISTORY_FILE.exists():
        try:
            _watering_history = json.loads(HISTORY_FILE.read_text(encoding="utf-8"))
        except Exception:
            _watering_history = {}
    else:
        _watering_history = {}


def _save_data():
    """保存数据"""
    try:
        USERS_FILE.write_text(json.dumps(_user_plants, ensure_ascii=False, indent=2), encoding="utf-8")
        HISTORY_FILE.write_text(json.dumps(_watering_history, ensure_ascii=False, indent=2), encoding="utf-8")
    except Exception as e:
        logger.error(f"保存浇水数据失败: {e}")


# 初始化加载
_load_data()


# ── 用户植物管理 ────────────────────────────────────────────────

def get_user_plants(user_id: str) -> list:
    """获取用户的植物列表"""
    return _user_plants.get(user_id, [])


def add_plant(user_id: str, plant_name: str, custom_interval: int = None, location: str = "室内") -> str:
    """添加植物到用户花园"""
    global _user_plants

    if user_id not in _user_plants:
        _user_plants[user_id] = []

    # 检查是否已存在
    existing = [p for p in _user_plants[user_id] if p["name"] == plant_name]
    if existing:
        return f"⚠️ 「{plant_name}」已在你的花园中，无需重复添加。"

    # 获取植物信息
    plant_info = get_plant_water_info(plant_name)

    # 确定浇水周期
    if custom_interval:
        interval = custom_interval
        interval_source = "自定义"
    elif plant_info:
        interval = get_watering_interval(plant_name)
        interval_source = "推荐"
    else:
        interval = 7
        interval_source = "默认"

    plant = {
        "id": str(uuid.uuid4())[:8],
        "name": plant_name,
        "interval": interval,
        "interval_source": interval_source,
        "location": location,  # 室内/室外/阳台
        "added_at": int(time.time()),
        "last_watered": None,
        "last_watered_str": "尚未浇水",
    }

    _user_plants[user_id].append(plant)
    _save_data()

    # 构建回复
    season = get_season()
    reply_lines = [
        f"✅ 「{plant_name}」已添加到你的花园！",
        f"━━━━━━━━━━━━━━━━"
    ]

    if plant_info:
        reply_lines.append(f"📋 植物信息：")
        reply_lines.append(f"  • 浇水量：{plant_info.get('浇水量', '未知')}")
        reply_lines.append(f"  • 耐旱程度：{plant_info.get('耐旱程度', '未知')}")
        reply_lines.append(f"  • 湿度偏好：{plant_info.get('湿度偏好', '未知')}")

    reply_lines.append(f"")
    reply_lines.append(f"💧 浇水周期：{interval}天/次（{interval_source}）")
    reply_lines.append(f"🌡️ {season}建议：{plant_info.get('季节调整', {}).get(season, {}).get('说明', '正常管理') if plant_info else '正常管理'}")

    if plant_info:
        reply_lines.append(f"")
        reply_lines.append(f"💡 技巧：{plant_info.get('浇水技巧', '见干浇透')}")

    reply_lines.append(f"━━━━━━━━━━━━━━━━")
    reply_lines.append(f"🌱 记得给它浇水哦～")

    return "\n".join(reply_lines)


def remove_plant(user_id: str, plant_id: str) -> str:
    """从用户花园移除植物"""
    global _user_plants

    plants = _user_plants.get(user_id, [])
    plant = next((p for p in plants if p["id"] == plant_id), None)

    if not plant:
        return "⚠️ 未找到该植物，请检查编号后重试。"

    _user_plants[user_id] = [p for p in plants if p["id"] != plant_id]
    _save_data()

    return f"🗑️ 「{plant['name']}」已从花园移除"


def record_watering(user_id: str, plant_id: str) -> str:
    """记录浇水"""
    global _user_plants, _watering_history

    plants = _user_plants.get(user_id, [])
    plant = next((p for p in plants if p["id"] == plant_id), None)

    if not plant:
        return "⚠️ 未找到该植物，请检查编号后重试。"

    now = int(time.time())
    now_str = datetime.fromtimestamp(now).strftime("%Y-%m-%d %H:%M")

    # 更新植物上次浇水时间
    plant["last_watered"] = now
    plant["last_watered_str"] = now_str

    # 记录历史
    if user_id not in _watering_history:
        _watering_history[user_id] = []

    _watering_history[user_id].append({
        "id": str(uuid.uuid4())[:8],
        "plant_id": plant_id,
        "plant_name": plant["name"],
        "watered_at": now,
        "watered_at_str": now_str,
    })

    _save_data()

    # 计算下次浇水时间
    next_water = datetime.fromtimestamp(now) + timedelta(days=plant["interval"])
    next_str = next_water.strftime("%m-%d %H:%M")

    # 获取植物信息中的技巧
    plant_info = get_plant_water_info(plant["name"])
    tips = plant_info.get("浇水技巧", "") if plant_info else ""

    reply_lines = [
        f"💧 浇水记录成功！",
        f"━━━━━━━━━━━━━━━━",
        f"🌿 植物：{plant['name']}",
        f"⏱️ 浇水时间：{now_str}",
    ]

    if tips:
        reply_lines.append(f"💡 浇后养护：{tips}")

    reply_lines.extend([
        f"",
        f"📅 下次浇水：约 {next_str}",
        f"━━━━━━━━━━━━━━━━",
        f"🌱 继续保持，好样的！"
    ])

    return "\n".join(reply_lines)


# ── 浇水状态计算 ────────────────────────────────────────────────

def calc_watering_status(plant: dict) -> dict:
    """计算植物浇水状态"""
    now = time.time()

    if plant.get("last_watered"):
        days_since = (now - plant["last_watered"]) / 86400
        overdue_days = days_since - plant["interval"]
    else:
        days_since = None
        overdue_days = None

    # 判断状态
    if days_since is None:
        status = "need_water"
        status_text = "💧 需要浇水"
        urgency = "high"
    elif overdue_days > 1:
        status = "overdue"
        status_text = f"🔴 逾期 {int(overdue_days)} 天"
        urgency = "critical"
    elif overdue_days > 0:
        status = "due_soon"
        status_text = f"🟡 今日该浇水"
        urgency = "high"
    elif days_since >= plant["interval"] * 0.8:
        status = "approaching"
        days_left = plant["interval"] - days_since
        status_text = f"🟢 {int(days_left)} 天后浇水"
        urgency = "medium"
    else:
        status = "fine"
        days_left = plant["interval"] - days_since
        status_text = f"🟢 状态良好，{int(days_left)} 天后浇水"
        urgency = "low"

    return {
        "status": status,
        "status_text": status_text,
        "urgency": urgency,
        "days_since": days_since,
        "overdue_days": overdue_days,
        "days_until_water": plant["interval"] - days_since if days_since else 0,
    }


def get_garden_summary(user_id: str, city: str = None) -> str:
    """获取花园浇水总览"""
    plants = get_user_plants(user_id)

    if not plants:
        return _empty_garden_help()

    # 天气信息（可选）
    weather_tip = ""
    if city:
        weather_tip = _get_weather_watering_tip(city)

    # 分类统计
    needs_water = []
    upcoming = []
    fine = []

    for plant in plants:
        status = calc_watering_status(plant)
        plant_with_status = {**plant, **status}

        if status["urgency"] in ["high", "critical"]:
            needs_water.append(plant_with_status)
        elif status["urgency"] == "medium":
            upcoming.append(plant_with_status)
        else:
            fine.append(plant_with_status)

    # 构建回复
    lines = ["🌿 **我的花园浇水状态**\n"]

    if weather_tip:
        lines.append(weather_tip)

    lines.append("━━━━━━━━━━━━━━━━")

    if needs_water:
        lines.append(f"🔴 **急需浇水**（{len(needs_water)}株）")
        for i, p in enumerate(needs_water, 1):
            lines.append(f"  {i}. {p['name']} - {p['status_text']}")
        lines.append("")

    if upcoming:
        lines.append(f"🟡 **即将浇水**（{len(upcoming)}株）")
        for p in upcoming:
            lines.append(f"  • {p['name']} - {p['status_text']}")
        lines.append("")

    if fine:
        count = len(fine)
        lines.append(f"🟢 **状态良好**（{count}株）")
        if count <= 5:
            for p in fine:
                lines.append(f"  • {p['name']} - {p['status_text']}")

    lines.append("━━━━━━━━━━━━━━━━")

    # 总统计
    total = len(plants)
    lines.append(f"📊 花园共 {total} 株植物")

    return "\n".join(lines)


def _empty_garden_help() -> str:
    """空花园帮助信息"""
    return """🌱 **你的花园是空的**

━━━━━━━━━━━━━━━━

**添加植物：**
发送 `/浇水 添加 <植物名>` 添加植物到花园
例：/浇水 添加 绿萝
    /浇水 添加 月季
    /浇水 添加 多肉植物

**常见植物快速添加：**
🌿 绿萝、吊兰、龟背竹、虎皮兰
🌸 月季、茉莉、绣球、三角梅
🌵 多肉植物、薄荷、铜钱草

**查看我的花园：**
发送 `/浇水` 或 `/浇水 列表`

**记录浇水：**
当给植物浇水后，发送 `/浇水 完成 <序号>` 记录

━━━━━━━━━━━━━━━━

💡 发送「/浇水 添加 植物名」开始你的花园之旅吧！"""


def _get_weather_watering_tip(city: str) -> str:
    """获取天气相关的浇水建议"""
    try:
        # 同步获取天气（简化处理）
        loop = asyncio.new_event_loop()
        asyncio.set_event_loop(loop)
        msg, err = loop.run_until_complete(fetch_weather(city))
        loop.close()

        if err or not msg:
            return ""

        # 解析关键天气信息
        if "雨" in msg or "雪" in msg:
            return "🌧️ 近期有降水，可以适当减少浇水！"
        elif "晴" in msg and "湿度" in msg:
            # 简单判断湿度
            if "湿度 30%" in msg or "湿度 40%" in msg:
                return "☀️ 天气干燥，注意观察植物水分需求！"

        return ""
    except Exception:
        return ""


# ── 浇水建议（结合天气）────────────────────────────────────────

async def get_watering_advice(user_id: str, plant_name: str = None, city: str = None) -> str:
    """获取智能浇水建议"""
    if plant_name:
        return _get_plant_watering_advice(plant_name, city)
    else:
        return get_garden_summary(user_id, city)


def _get_plant_watering_advice(plant_name: str, city: str = None) -> str:
    """获取特定植物的浇水建议"""
    plant_info = get_plant_water_info(plant_name)

    if not plant_info:
        # 未知植物，返回通用建议
        return f"""🌿 **「{plant_name}」浇水建议**

━━━━━━━━━━━━━━━━

⚠️ 暂未收录该植物的详细信息。

💡 通用浇水原则：
• 见干浇透：土表干燥后再浇，浇到盆底有水流出
• 不干不浇：避免积水导致烂根
• 季节调整：夏多冬少

🌱 发送植物照片可识别植物，获取精准养护建议！"""

    season = get_season()
    interval = get_watering_interval(plant_name, season)
    seasonal_info = plant_info.get("季节调整", {}).get(season, {})

    lines = [
        f"💧 **「{plant_name}」浇水指南**",
        f"━━━━━━━━━━━━━━━━",
        f"📅 当前季节：{season}",
        f"💧 浇水周期：{interval}天/次",
    ]

    if seasonal_info.get("说明"):
        lines.append(f"💡 {seasonal_info['说明']}")

    lines.extend([
        f"",
        f"📊 **基本信息**",
        f"• 浇水量：{plant_info.get('浇水量', '未知')}",
        f"• 耐旱程度：{plant_info.get('耐旱程度', '未知')}",
        f"• 湿度偏好：{plant_info.get('湿度偏好', '未知')}",
        f"",
        f"💡 **浇水技巧**",
        f"{plant_info.get('浇水技巧', '见干浇透')}",
    ])

    if plant_info.get("注意事项"):
        lines.extend([
            f"",
            f"⚠️ **注意事项**",
            f"{plant_info.get('注意事项')}",
        ])

    # 天气调整建议
    if city and city in CITY_COORDS:
        lines.extend([
            f"",
            f"🌤️ **天气调整**（{city}）",
        ])
        weather_tip = _get_weather_watering_tip_sync(city)
        if weather_tip:
            lines.append(weather_tip)
        else:
            lines.append("请根据实际天气调整浇水频率")

    return "\n".join(lines)


def _get_weather_watering_tip_sync(city: str) -> str:
    """同步获取天气浇水建议"""
    try:
        loop = asyncio.new_event_loop()
        asyncio.set_event_loop(loop)
        msg, err = loop.run_until_complete(fetch_weather(city))
        loop.close()

        if err or not msg:
            return ""

        # 解析湿度
        import re
        humidity_match = re.search(r"湿度 (\d+)%", msg)
        if humidity_match:
            humidity = int(humidity_match.group(1))
            if humidity < 40:
                return "天气较干燥，可适当提前浇水"
            elif humidity > 80:
                return "天气较湿润，可适当延后浇水"

        # 降雨判断
        if "雨" in msg:
            return "近期有降水天气，可减少浇水"
        elif "晴" in msg:
            return "晴天蒸发快，注意观察土壤湿度"

        return ""
    except Exception:
        return ""


# ── 快速添加常用植物 ──────────────────────────────────────────

QUICK_ADD_PLANTS = {
    "绿萝": "绿萝",
    "吊兰": "吊兰",
    "虎皮兰": "虎皮兰",
    "龟背竹": "龟背竹",
    "发财树": "发财树",
    "君子兰": "君子兰",
    "月季": "月季",
    "茉莉": "茉莉",
    "绣球": "绣球",
    "三角梅": "三角梅",
    "长寿花": "长寿花",
    "蝴蝶兰": "蝴蝶兰",
    "多肉": "多肉植物",
    "玉露": "玉露",
    "文竹": "文竹",
    "芦荟": "芦荟",
    "薄荷": "薄荷",
    "铜钱草": "铜钱草",
    "茶花": "茶花",
    "杜鹃": "杜鹃",
    "米兰": "米兰",
    "菊花": "菊花",
    "仙客来": "仙客来",
}


async def cmd_water_async(args: str, user_id: str) -> str:
    """
    处理 /浇水 命令（异步版本，支持天气查询）
    用法：
    /浇水               - 查看花园状态
    /浇水 添加 <植物>   - 添加植物
    /浇水 完成 <序号>   - 记录浇水
    /浇水 列表          - 查看植物列表
    /浇水 删除 <序号>   - 删除植物
    /浇水 <植物名>      - 查询植物浇水建议
    /浇水 天气 <城市>   - 查询天气浇水建议
    """
    import re

    args = args.strip() if args else ""

    # 无参数 - 查看花园状态
    if not args:
        return get_garden_summary(user_id)

    # 解析子命令
    parts = args.split()
    subcmd = parts[0].lower() if parts else ""

    # 天气子命令 - 查询天气浇水建议
    if subcmd in ["weather", "天气"]:
        city = parts[1] if len(parts) > 1 else "上海"
        return await _get_weather_watering_advice(city)

    # 列表子命令
    if subcmd in ["list", "列表", "我的植物"]:
        return _list_user_plants(user_id)

    # 记录浇水
    if subcmd in ["done", "完成", "浇了", "已浇", "watered"]:
        if len(parts) < 2:
            return "⚠️ 请指定要浇水的植物序号\n例：/浇水 完成 1"
        try:
            idx = int(parts[1])
            return _water_by_index(user_id, idx)
        except ValueError:
            return "⚠️ 序号格式错误，请输入数字"

    # 删除植物
    if subcmd in ["remove", "删除", "del"]:
        if len(parts) < 2:
            return "⚠️ 请指定要删除的植物序号\n例：/浇水 删除 1"
        try:
            idx = int(parts[1])
            return _remove_by_index(user_id, idx)
        except ValueError:
            return "⚠️ 序号格式错误，请输入数字"

    # 添加植物子命令
    if subcmd in ["add", "添加", "新增"]:
        if len(parts) < 2:
            return _help_water_add()
        plant_name = " ".join(parts[1:])

        # 解析自定义参数
        custom_interval = None
        location = "室内"

        # 检查是否指定了周期
        interval_match = re.search(r"(\d+)[天日]/?次", plant_name)
        if interval_match:
            custom_interval = int(interval_match.group(1))
            plant_name = re.sub(r"(\d+)[天日]/?次", "", plant_name).strip()

        # 检查位置
        if "室外" in plant_name or "阳台" in plant_name:
            location = "阳台" if "阳台" in plant_name else "室外"
            plant_name = plant_name.replace("室外", "").replace("阳台", "").strip()

        return add_plant(user_id, plant_name, custom_interval, location)

    # 帮助子命令
    if subcmd in ["help", "帮助", "info", "建议"]:
        return _usage_water()

    # 当作植物名查询
    return _get_plant_watering_advice(args)


def _list_user_plants(user_id: str) -> str:
    """列出用户的所有植物"""
    plants = get_user_plants(user_id)

    if not plants:
        return _empty_garden_help()

    lines = ["🌿 **我的花园植物列表**\n"]

    for i, plant in enumerate(plants, 1):
        status = calc_watering_status(plant)

        # 序号
        id_short = plant["id"][:4]

        # 上次浇水
        last_watered = plant.get("last_watered_str", "未记录")
        if plant.get("last_watered"):
            days = int((time.time() - plant["last_watered"]) / 86400)
            if days == 0:
                last_watered = "今天"
            elif days == 1:
                last_watered = "昨天"
            else:
                last_watered = f"{days}天前"

        lines.append(f"{i}. **{plant['name']}** `{id_short}`")
        lines.append(f"   {status['status_text']} | 💧{plant['interval']}天/次")
        lines.append(f"   上次浇水：{last_watered} | 📍{plant.get('location', '室内')}")

    lines.extend([
        "",
        "━━━━━━━━━━━━━━━━",
        "📝 **操作说明**",
        "• /浇水 完成 <序号> - 记录浇水",
        "• /浇水 删除 <序号> - 删除植物",
        "• /浇水 <植物名> - 查询浇水建议",
    ])

    return "\n".join(lines)


def _water_by_index(user_id: str, idx: int) -> str:
    """通过序号浇水"""
    plants = get_user_plants(user_id)

    if not plants:
        return "⚠️ 你的花园是空的，请先添加植物：/浇水 添加 <植物名>"

    if idx < 1 or idx > len(plants):
        return f"⚠️ 序号 {idx} 不存在，你的花园共有 {len(plants)} 株植物"

    plant = plants[idx - 1]
    return record_watering(user_id, plant["id"])


def _remove_by_index(user_id: str, idx: int) -> str:
    """通过序号删除"""
    plants = get_user_plants(user_id)

    if not plants:
        return "⚠️ 你的花园是空的"

    if idx < 1 or idx > len(plants):
        return f"⚠️ 序号 {idx} 不存在，你的花园共有 {len(plants)} 株植物"

    plant = plants[idx - 1]
    return remove_plant(user_id, plant["id"])


def _usage_water() -> str:
    """浇水命令使用说明"""
    return """💧 **浇水助手使用指南**

━━━━━━━━━━━━━━━━

**📋 基本命令**
/浇水            - 查看花园状态
/浇水 列表      - 查看植物列表
/浇水 <植物名>   - 查询植物浇水建议

**🌱 添加植物**
/浇水 添加 <植物名>
  例：/浇水 添加 绿萝
      /浇水 添加 月季
      /浇水 添加 多肉植物 室外

**💧 记录浇水**
/浇水 完成 <序号>
  例：/浇水 完成 1

**🗑️ 删除植物**
/浇水 删除 <序号>
  例：/浇水 删除 2

━━━━━━━━━━━━━━━━

**💡 小技巧**
• 浇水后记得用 /浇水 完成 记录
• 发送 /浇水 可查看哪些植物需要浇水
• 支持城市名：/浇水 天气 上海（获取天气调整建议）"""


async def _get_weather_watering_advice(city: str) -> str:
    """获取城市天气浇水建议"""
    result = await analyze_watering_for_city(city)

    if not result["success"]:
        return f"⚠️ {result.get('error', '获取天气失败')}"

    lines = [
        f"🌤️ **天气浇水建议**（{city}）",
        "━━━━━━━━━━━━━━━━"
    ]

    # 天气预报
    if result.get("forecast_summary"):
        lines.append("")
        lines.append(result["forecast_summary"])
        lines.append("")

    # 调整建议
    adjustment = result.get("adjustment", "正常")
    reason = result.get("reason", "")
    urgency = result.get("urgency", "medium")

    # 状态图标
    if adjustment in ["提前浇水"]:
        icon = "🔴"
        title = "建议提前浇水"
    elif adjustment in ["暂停浇水"]:
        icon = "🟡"
        title = "建议暂停浇水"
    elif adjustment in ["推迟浇水", "减少浇水"]:
        icon = "🟡"
        title = "建议推迟浇水"
    elif adjustment in ["微调"]:
        icon = "🟢"
        title = "可适当调整"
    else:
        icon = "🟢"
        title = "正常浇水"

    lines.append(f"{icon} **{title}**")
    if reason:
        lines.append(f"💡 {reason}")

    # 详细提示
    tips = result.get("tips", [])
    if tips:
        lines.append("")
        lines.append("📝 **养护提示**")
        for tip in tips[:5]:
            lines.append(f"• {tip}")

    lines.extend([
        "",
        "━━━━━━━━━━━━━━━━",
        "💡 发送 /浇水 添加 <植物> 添加植物到花园",
        "💡 发送 /浇水 查看花园浇水状态"
    ])

    return "\n".join(lines)


def cmd_water(args: str, user_id: str) -> str:
    """
    处理 /浇水 命令（同步入口，兼容现有命令处理器）
    对于需要异步处理的子命令（如 天气），由 command_handlers 层异步调用 cmd_water_async
    """
    import re

    args = args.strip() if args else ""

    # 无参数 - 查看花园状态
    if not args:
        return get_garden_summary(user_id)

    # 解析子命令
    parts = args.split()
    subcmd = parts[0].lower() if parts else ""

    # 天气子命令需要异步处理
    if subcmd in ["weather", "天气"]:
        city = parts[1] if len(parts) > 1 else "上海"
        return f"🌤️ 正在获取 {city} 的天气浇水建议..."

    # 列表子命令
    if subcmd in ["list", "列表", "我的植物"]:
        return _list_user_plants(user_id)

    # 记录浇水
    if subcmd in ["done", "完成", "浇了", "已浇", "watered"]:
        if len(parts) < 2:
            return "⚠️ 请指定要浇水的植物序号\n例：/浇水 完成 1"
        try:
            idx = int(parts[1])
            return _water_by_index(user_id, idx)
        except ValueError:
            return "⚠️ 序号格式错误，请输入数字"

    # 删除植物
    if subcmd in ["remove", "删除", "del"]:
        if len(parts) < 2:
            return "⚠️ 请指定要删除的植物序号\n例：/浇水 删除 1"
        try:
            idx = int(parts[1])
            return _remove_by_index(user_id, idx)
        except ValueError:
            return "⚠️ 序号格式错误，请输入数字"

    # 添加植物子命令
    if subcmd in ["add", "添加", "新增"]:
        if len(parts) < 2:
            return _help_water_add()
        plant_name = " ".join(parts[1:])

        # 解析自定义参数
        custom_interval = None
        location = "室内"

        # 检查是否指定了周期
        interval_match = re.search(r"(\d+)[天日]/?次", plant_name)
        if interval_match:
            custom_interval = int(interval_match.group(1))
            plant_name = re.sub(r"(\d+)[天日]/?次", "", plant_name).strip()

        # 检查位置
        if "室外" in plant_name or "阳台" in plant_name:
            location = "阳台" if "阳台" in plant_name else "室外"
            plant_name = plant_name.replace("室外", "").replace("阳台", "").strip()

        return add_plant(user_id, plant_name, custom_interval, location)

    # 帮助子命令
    if subcmd in ["help", "帮助", "info", "建议"]:
        return _usage_water()

    # 当作植物名查询
    return _get_plant_watering_advice(args)


def _help_water_add() -> str:
    """添加植物帮助"""
    return """🌱 **添加植物到花园**

━━━━━━━━━━━━━━━━

**命令格式：**
/浇水 添加 <植物名>

**示例：**
/浇水 添加 绿萝
/浇水 添加 月季
/浇水 添加 虎皮兰

**常见室内植物：**
🌿 绿萝、吊兰、龟背竹、虎皮兰
🌿 发财树、君子兰、文竹、芦荟

**常见花卉：**
🌸 月季、茉莉、绣球、三角梅
🌸 长寿花、蝴蝶兰、茶花、杜鹃

**多肉&其他：**
🌵 多肉植物、玉露、薄荷、铜钱草

━━━━━━━━━━━━━━━━

发送 /浇水 添加 <植物名> 即可添加！"""
