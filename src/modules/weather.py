"""
天气查询模块 - 基于 Open-Meteo API（免费无需 key）
"""
import httpx
import asyncio
import logging

logger = logging.getLogger(__name__)

# ── WMO 天气代码 → 中文描述 ─────────────────────────────────
WMO_TEXT = {
    0: "晴",
    1: "晴间多云", 2: "多云", 3: "阴",
    45: "雾", 48: "雾凇",
    51: "小毛毛雨", 53: "中毛毛雨", 55: "大毛毛雨",
    56: "冻毛毛雨", 57: "重冻毛毛雨",
    61: "小雨", 63: "中雨", 65: "大雨",
    66: "冻雨", 67: "重冻雨",
    71: "小雪", 73: "中雪", 75: "大雪",
    77: "雪粒",
    80: "阵雨", 81: "中阵雨", 82: "强阵雨",
    85: "阵雪", 86: "强阵雪",
    95: "雷暴", 96: "雷暴+冰雹", 99: "雷暴+大冰雹",
}

# ── 常用城市坐标（避免 geocoding 不准） ──────────────────────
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
    "长春": (43.8171, 125.3235),
    "福州": (26.0745, 119.2965),
    "厦门": (24.4798, 118.0894),
    "南昌": (28.6829, 115.8579),
    "贵阳": (26.6470, 106.6302),
    "昆明": (25.0389, 102.7183),
    "南宁": (22.8170, 108.3665),
    "石家庄": (38.0428, 114.5146),
    "太原": (37.8706, 112.5489),
    "济南": (36.6512, 117.1201),
    "合肥": (31.8206, 117.2272),
    "兰州": (36.0611, 103.8343),
    "海口": (20.0444, 110.1999),
    "拉萨": (29.6500, 91.1000),
    "乌鲁木齐": (43.8256, 87.6168),
    "香港": (22.3193, 114.1694),
    "澳门": (22.1987, 113.5439),
    "台北": (25.0330, 121.5654),
    "雄安": (38.7437, 115.9076),
}

SUPPORTED_CITIES = "北京、上海、广州、深圳、成都、杭州、武汉、西安、重庆、天津、南京、苏州、长沙、郑州、青岛、沈阳、大连、哈尔滨、长春、福州、厦门、南昌、贵阳、昆明、南宁、石家庄、太原、济南、合肥、兰州、海口、拉萨、乌鲁木齐、香港、澳门、台北"


def wmo_desc(code: int) -> str:
    return WMO_TEXT.get(code, f"未知({code})")


def wind_dir(deg: float) -> str:
    dirs = ["北", "东北", "东", "东南", "南", "西南", "西", "西北"]
    return dirs[int((deg + 22.5) / 45) % 8]


async def fetch_weather(city: str) -> tuple[str | None, str | None]:
    """
    返回 (消息文本, 错误信息)
    """
    city = city.strip()
    coords = CITY_COORDS.get(city)

    if not coords:
        # 尝试 geocoding
        try:
            async with httpx.AsyncClient(timeout=8) as client:
                r = await client.get(
                    "https://geocoding-api.open-meteo.com/v1/search",
                    params={"name": city, "count": 1, "language": "en", "format": "json"},
                )
                data = r.json()
                if not data.get("results"):
                    return None, f"未找到城市「{city}」\n\n支持的热门城市：\n{SUPPORTED_CITIES}"
                result = data["results"][0]
                coords = (result["latitude"], result["longitude"])
        except Exception as e:
            logger.warning(f"geocoding 失败: {e}")
            return None, f"城市搜索失败，请检查「{city}」的拼写"

    lat, lon = coords

    try:
        async with httpx.AsyncClient(timeout=12) as client:
            r = await client.get(
                "https://api.open-meteo.com/v1/forecast",
                params={
                    "latitude": lat,
                    "longitude": lon,
                    "current_weather": True,
                    "hourly": "relativehumidity_2m,windspeed_10m",
                    "daily": "temperature_2m_max,temperature_2m_min,weathercode,precipitation_sum",
                    "timezone": "Asia/Shanghai",
                    "forecast_days": 3,
                },
            )
            data = r.json()
    except Exception as e:
        logger.error(f"天气 API 失败: {e}")
        return None, "天气服务暂时不可用，请稍后再试。"

    cw = data["current_weather"]
    hourly = data["hourly"]
    daily = data["daily"]

    hour_now = int(cw["time"][11:13])

    temp = cw["temperature"]
    wcode = cw["weathercode"]
    ws = cw["windspeed"]
    wd = wind_dir(cw["winddirection"])
    is_day = cw["is_day"]

    humidity = hourly["relativehumidity_2m"][hour_now]
    ws_now = hourly["windspeed_10m"][hour_now]

    # 今日
    today_max = daily["temperature_2m_max"][0]
    today_min = daily["temperature_2m_min"][0]
    today_code = daily["weathercode"][0]
    rain = daily["precipitation_sum"][0]

    # 明日
    tmr_max = daily["temperature_2m_max"][1]
    tmr_min = daily["temperature_2m_min"][1]
    tmr_code = daily["weathercode"][1]

    sun_icon = "☀️" if is_day else "🌙"
    rain_icon = "🌧️" if rain > 0 else ""

    msg = (
        f"{sun_icon} **{city}** 实时天气\n"
        f"━━━━━━━━━━━━━━━━\n"
        f"🌡️ {wmo_desc(wcode)}  {temp}°C\n"
        f"💧 湿度 {humidity}%  |  💨 {wd}风 {ws_now}km/h\n"
        f"━━━━━━━━━━━━━━━━\n"
        f"📊 今日 {today_min}° ↗ {today_max}° {rain_icon}\n"
        f"📆 明日 {tmr_min}° ↗ {tmr_max}°"
    )
    return msg, None
