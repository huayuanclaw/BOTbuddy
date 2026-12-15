"""
天气联动养护提醒模块
分析未来天气，生成针对性花卉养护建议
"""
import httpx
from datetime import datetime
from src.utils.logger import logger

# ── 常用城市坐标 ─────────────────────────────────────────────
CITY_COORDS = {
    "北京": (39.9042, 116.4074),
    "上海": (31.2304, 121.4737),
    "广州": (23.1291, 113.2644),
    "深圳": (22.5431, 114.0579),
    "成都": (30.5728, 104.0668),
    "杭州": (30.2741, 120.1551),
    "武汉": (30.5928, 114.3055),
    "西安": (34.3416, 108.9398),
    "重庆": (29.5630, 106.5516),
    "天津": (39.3434, 117.3616),
    "南京": (32.0603, 118.7969),
    "苏州": (31.2989, 120.5853),
    "长沙": (28.2282, 112.9388),
    "郑州": (34.7466, 113.6253),
    "青岛": (36.0671, 120.3826),
    "沈阳": (41.8057, 123.4328),
    "大连": (38.9140, 121.6147),
    "哈尔滨": (45.8038, 126.5340),
    "昆明": (25.0389, 102.7183),
    "南宁": (22.8170, 108.3665),
    "济南": (36.6512, 117.1201),
    "合肥": (31.8206, 117.2272),
    "福州": (26.0745, 119.2965),
    "厦门": (24.4798, 118.0894),
    "贵阳": (26.6470, 106.6302),
    "兰州": (36.0611, 103.8343),
    "海口": (20.0444, 110.1999),
    "乌鲁木齐": (43.8256, 87.6168),
    "香港": (22.3193, 114.1694),
    "台北": (25.0330, 121.5654),
}

# ── 天气代码中文 ─────────────────────────────────────────────
WMO_TEXT = {
    0: "晴", 1: "晴间多云", 2: "多云", 3: "阴",
    45: "雾", 48: "雾凇",
    51: "小毛毛雨", 53: "中毛毛雨", 55: "大毛毛雨",
    61: "小雨", 63: "中雨", 65: "大雨",
    71: "小雪", 73: "中雪", 75: "大雪",
    77: "雪粒",
    80: "阵雨", 81: "中阵雨", 82: "强阵雨",
    85: "阵雪", 86: "强阵雪",
    95: "雷暴", 96: "雷暴+冰雹", 99: "雷暴+大冰雹",
}

WMO_EMOJI = {
    0: "☀️", 1: "🌤️", 2: "⛅", 3: "☁️",
    45: "🌫️", 48: "🌫️",
    51: "🌦️", 53: "🌦️", 55: "🌧️",
    61: "🌧️", 63: "🌧️", 65: "🌧️",
    71: "🌨️", 73: "❄️", 75: "❄️",
    77: "🌨️",
    80: "🌦️", 81: "🌧️", 82: "⛈️",
    85: "🌨️", 86: "❄️",
    95: "⛈️", 96: "⛈️", 99: "⛈️",
}


def wmo_desc(code: int) -> str:
    return WMO_TEXT.get(code, f"未知({code})")


def wmo_emoji(code: int) -> str:
    return WMO_EMOJI.get(code, "🌡️")


# ── 养护建议规则 ─────────────────────────────────────────────

def _build_alerts(today_max: float, today_min: float,
                  tmr_max: float, tmr_min: float,
                  today_rain: float, tmr_rain: float,
                  today_wcodes: list[int],
                  tmr_wcodes: list[int]) -> list[dict]:
    """
    根据天气数据生成养护警报列表
    每条警报格式：{level, icon, title, body}
    level: info | warn | danger
    """
    alerts = []
    month = datetime.now().month

    # ── 高温警报 ───────────────────────────────────────────
    if today_max >= 38 or tmr_max >= 38:
        level = "danger"
        icon = "🔴"
        title = "⚠️ 高温警报"
        body_lines = ["极端高温，花卉面临热害风险！"]
        if today_max >= 38:
            body_lines.append(f"  今天最高 {today_max}°C，务必采取防护措施")
        if tmr_max >= 38:
            body_lines.append(f"  明天最高 {tmr_max}°C，提前做好准备")
        body_lines += [
            "  🌵 多肉/仙人掌：遮阳 50%+，停止浇水，防止湿热烂根",
            "  🌹 月季：清晨或傍晚浇透水，午时绝不浇水",
            "  🌿 室内绿植：移到阴凉处，叶面喷水增加湿度",
            "  🚫 禁止施肥，高温施肥会烧根",
        ]
        alerts.append({"level": level, "icon": icon, "title": title,
                        "body": "\n".join(body_lines)})

    elif today_max >= 35 or tmr_max >= 35:
        level = "warn"
        icon = "🟠"
        title = "🌡️ 高温提醒"
        body_lines = []
        if today_max >= 35:
            body_lines.append(f"  今天 {today_max}°C，注意防暑降温")
        if tmr_max >= 35:
            body_lines.append(f"  明天 {tmr_max}°C，提前做好准备")
        body_lines += [
            "  🌵 多肉：适度遮阴，减少浇水频率",
            "  🌹 月季/绣球：每天清晨/傍晚浇透一次",
            "  🌿 茉莉：保持水分充足，正午遮阴",
            "  💧 浇水原则：土干即浇，浇透；午时绝不浇冷水",
        ]
        alerts.append({"level": level, "icon": icon, "title": title,
                        "body": "\n".join(body_lines)})

    # ── 低温警报（春季尤其重要：倒春寒） ──────────────────────
    # 春季（3-5月）低于8°C视为低温害风险
    is_spring = month in (3, 4, 5)
    cold_thresh = 8 if is_spring else 5

    if today_min <= 2 or tmr_min <= 2:
        level = "danger"
        icon = "🔴"
        title = "❄️ 霜冻警报"
        body_lines = ["低温接近冰点，霜冻风险极高！"]
        if today_min <= 2:
            body_lines.append(f"  今天最低 {today_min}°C")
        if tmr_min <= 2:
            body_lines.append(f"  明天最低 {tmr_min}°C")
        body_lines += [
            "  🌿 所有露养花卉立即入室保暖",
            "  🌹 月季/绣球等耐寒植物可用薄膜+稻草临时覆盖",
            "  🌸 茉莉/三角梅：必须入室，保持 8°C 以上",
            "  💧 浇水改为晴天中午少量温水，禁施氮肥",
        ]
        alerts.append({"level": level, "icon": icon, "title": title,
                        "body": "\n".join(body_lines)})

    elif today_min <= cold_thresh or tmr_min <= cold_thresh:
        level = "warn"
        icon = "🟡"
        title = "🌱 倒春寒提醒" if is_spring else "❄️ 低温提醒"
        body_lines = []
        if today_min <= cold_thresh:
            body_lines.append(f"  今天最低 {today_min}°C，低于安全线")
        if tmr_min <= cold_thresh:
            body_lines.append(f"  明天最低 {tmr_min}°C，注意保暖")
        if is_spring:
            body_lines.append("  ⚠️ 春季低温最易伤新芽，倒春寒不可大意！")
        body_lines += [
            "  🌿 露养花卉暂缓出室，等气温稳定后再移出",
            "  🌹 月季新芽/绣球花苞：覆盖薄膜保温",
            "  🌸 茉莉/三角梅：低于 10°C 入室",
            "  💧 减少浇水，土偏干有利于抗寒",
        ]
        alerts.append({"level": level, "icon": icon, "title": title,
                        "body": "\n".join(body_lines)})

    # ── 暴雨/持续降雨 ───────────────────────────────────────
    has_rain_today = any(c in (63, 65, 81, 82) for c in today_wcodes)
    has_rain_tmr = any(c in (63, 65, 81, 82) for c in tmr_wcodes)
    heavy_rain_today = today_rain >= 20
    heavy_rain_tmr = tmr_rain >= 20

    if heavy_rain_today or heavy_rain_tmr:
        level = "warn"
        icon = "🌧️"
        title = "🌧️ 暴雨提醒"
        body_lines = ["注意盆土排水，防止积水烂根！"]
        if heavy_rain_today:
            body_lines.append(f"  今天预计降水 {today_rain}mm")
        if heavy_rain_tmr:
            body_lines.append(f"  明天预计降水 {tmr_rain}mm")
        body_lines += [
            "  🌿 检查盆底排水孔，确保畅通无阻",
            "  🌵 多肉/仙人掌：避雨，暂停浇水",
            "  🌹 月季：雨后喷多菌灵防黑斑病",
            "  🌸 绣球：避雨可防止花头垂头和花瓣腐烂",
            "  🚫 暴雨期间严禁施肥",
        ]
        alerts.append({"level": level, "icon": icon, "title": title,
                        "body": "\n".join(body_lines)})

    elif has_rain_today or has_rain_tmr:
        level = "info"
        icon = "💧"
        title = "💧 雨天养护"
        body_lines = ["今天/明天有雨，合理安排浇水"]
        body_lines += [
            "  🌿 露养花卉不需额外浇水",
            "  🪴 室内花卉：等土面干燥再浇",
            "  🌹 月季：雨后施磷钾肥促花",
            "  🌿 雨后及时松土，防土壤板结",
        ]
        alerts.append({"level": level, "icon": icon, "title": title,
                        "body": "\n".join(body_lines)})

    # ── 雷暴 ────────────────────────────────────────────────
    has_thunder = any(c in (95, 96, 99) for c in (today_wcodes + tmr_wcodes))
    if has_thunder:
        alerts.append({
            "level": "warn", "icon": "⛈️", "title": "⛈️ 雷暴提醒",
            "body": "室外花卉做好防雷暴保护，盆花移入避雨处，金属花架勿触摸"
        })

    return alerts


async def get_weather_alert(city: str = "上海") -> tuple[str | None, str | None]:
    """
    获取城市天气联动养护提醒
    返回 (消息文本, 错误信息)
    若无特殊天气，返回 (None, None)，表示无需推送
    """
    city = city.strip()
    coords = CITY_COORDS.get(city)

    if not coords:
        try:
            async with httpx.AsyncClient(timeout=8) as client:
                r = await client.get(
                    "https://geocoding-api.open-meteo.com/v1/search",
                    params={"name": city, "count": 1, "language": "zh", "format": "json"},
                )
                data = r.json()
                if not data.get("results"):
                    return None, f"未找到城市「{city}」"
                coords = (data["results"][0]["latitude"], data["results"][0]["longitude"])
        except Exception as e:
            logger.warning(f"geocoding 失败: {e}")
            return None, f"城市搜索失败：{str(e)[:50]}"

    lat, lon = coords

    try:
        async with httpx.AsyncClient(timeout=12) as client:
            r = await client.get(
                "https://api.open-meteo.com/v1/forecast",
                params={
                    "latitude": lat,
                    "longitude": lon,
                    "daily": (
                        "temperature_2m_max,temperature_2m_min,"
                        "weathercode,precipitation_sum,"
                        "windspeed_10m_max"
                    ),
                    "timezone": "Asia/Shanghai",
                    "forecast_days": 2,
                },
            )
            data = r.json()
    except Exception as e:
        logger.error(f"天气 API 失败: {e}")
        return None, f"天气服务不可用：{str(e)[:50]}"

    daily = data["daily"]
    today_max = daily["temperature_2m_max"][0]
    today_min = daily["temperature_2m_min"][0]
    today_rain = daily["precipitation_sum"][0]
    today_wcodes = [daily["weathercode"][0]]

    tmr_max = daily["temperature_2m_max"][1]
    tmr_min = daily["temperature_2m_min"][1]
    tmr_rain = daily["precipitation_sum"][1]
    tmr_wcodes = [daily["weathercode"][1]]

    # 解析天气代码
    today_w = daily["weathercode"][0]
    tmr_w = daily["weathercode"][1]

    # 生成警报
    alerts = _build_alerts(
        today_max, today_min,
        tmr_max, tmr_min,
        today_rain, tmr_rain,
        today_wcodes, tmr_wcodes
    )

    if not alerts:
        return None, None  # 无特殊天气，不推送

    # ── 组合消息 ─────────────────────────────────────────────
    week_day = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"][datetime.now().weekday()]

    lines = [
        f"🌿 **{city} 天气·养护提醒**（{week_day}）",
        "━━━━━━━━━━━━━━━━",
        "",
        f"{wmo_emoji(today_w)} 今日 {today_min}° ↗ {today_max}°  {wmo_desc(today_w)}",
        f"{wmo_emoji(tmr_w)} 明日 {tmr_min}° ↗ {tmr_max}°  {wmo_desc(tmr_w)}",
    ]

    for alert in alerts:
        lines.append("")
        lines.append(alert["title"])
        lines.append(alert["body"])

    lines.append("")
    lines.append("💡 发送「/weather」查看详细天气预报，发送「/season」查看当月养护日历")

    return "\n".join(lines), None
