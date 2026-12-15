"""
浇水天气分析器
分析天气预报，为植物浇水提供智能调整建议
"""
import httpx
from datetime import datetime, timedelta
from typing import Optional, Dict, List
from src.utils.logger import logger

# ── 常用城市坐标 ─────────────────────────────────────────────
CITY_COORDS = {
    "北京": (39.9042, 116.4074), "上海": (31.2304, 121.4737),
    "广州": (23.1291, 113.2644), "深圳": (22.5431, 114.0579),
    "成都": (30.5728, 104.0668), "杭州": (30.2741, 120.1551),
    "武汉": (30.5928, 114.3055), "西安": (34.3416, 108.9398),
    "重庆": (29.5630, 106.5516), "天津": (39.3434, 117.3616),
    "南京": (32.0603, 118.7969), "苏州": (31.2989, 120.5853),
    "长沙": (28.2282, 112.9388), "郑州": (34.7466, 113.6253),
    "青岛": (36.0671, 120.3826), "沈阳": (41.8057, 123.4328),
    "大连": (38.9140, 121.6147), "哈尔滨": (45.8038, 126.5340),
    "昆明": (25.0389, 102.7183), "南宁": (22.8170, 108.3665),
    "石家庄": (38.0428, 114.5146), "太原": (37.8706, 112.5489),
    "济南": (36.6512, 117.1201), "合肥": (31.8206, 117.2272),
    "兰州": (36.0611, 103.8343), "海口": (20.0444, 110.1999),
    "拉萨": (29.6500, 91.1000), "乌鲁木齐": (43.8256, 87.6168),
    "香港": (22.3193, 114.1694), "澳门": (22.1987, 113.5439),
    "台北": (25.0330, 121.5654), "厦门": (24.4798, 118.0894),
    "南昌": (28.6829, 115.8579), "贵阳": (26.6470, 106.6302),
}

# ── 天气代码映射 ─────────────────────────────────────────────
WMO_TEXT = {
    0: "晴", 1: "晴间多云", 2: "多云", 3: "阴",
    45: "雾", 48: "雾凇",
    51: "小毛毛雨", 53: "中毛毛雨", 55: "大毛毛雨",
    61: "小雨", 63: "中雨", 65: "大雨",
    71: "小雪", 73: "中雪", 75: "大雪",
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
    80: "🌦️", 81: "🌧️", 82: "⛈️",
    85: "🌨️", 86: "❄️",
    95: "⛈️", 96: "⛈️", 99: "⛈️",
}


class WateringWeatherAnalyzer:
    """浇水天气分析器"""

    def __init__(self):
        self.client = httpx.AsyncClient(timeout=15)

    async def close(self):
        await self.client.aclose()

    def _is_rainy(self, weather_code: int) -> bool:
        """判断是否为雨天"""
        return weather_code in (51, 53, 55, 61, 63, 65, 80, 81, 82)

    def _is_heavy_rain(self, weather_code: int, precipitation: float) -> bool:
        """判断是否为暴雨"""
        return weather_code in (63, 65, 81, 82) or precipitation >= 15

    def _is_hot(self, temp: float) -> bool:
        """判断是否为高温"""
        return temp >= 32

    def _is_cold(self, temp: float, month: int) -> bool:
        """判断是否为低温"""
        cold_thresh = 8 if month in (3, 4, 5) else 5
        return temp <= cold_thresh

    async def get_weather_data(self, city: str) -> Optional[Dict]:
        """获取天气预报数据"""
        coords = CITY_COORDS.get(city)

        if not coords:
            try:
                r = await self.client.get(
                    "https://geocoding-api.open-meteo.com/v1/search",
                    params={"name": city, "count": 1, "language": "zh", "format": "json"},
                )
                data = r.json()
                if not data.get("results"):
                    return None
                coords = (data["results"][0]["latitude"], data["results"][0]["longitude"])
            except Exception as e:
                logger.warning(f"geocoding 失败: {e}")
                return None

        lat, lon = coords

        try:
            r = await self.client.get(
                "https://api.open-meteo.com/v1/forecast",
                params={
                    "latitude": lat,
                    "longitude": lon,
                    "daily": (
                        "temperature_2m_max,temperature_2m_min,"
                        "weathercode,precipitation_sum,"
                        "relativehumidity_2m_mean,windspeed_10m_max"
                    ),
                    "hourly": "temperature_2m,precipitation",
                    "timezone": "Asia/Shanghai",
                    "forecast_days": 3,
                },
            )
            return r.json()
        except Exception as e:
            logger.error(f"天气 API 失败: {e}")
            return None

    def analyze_watering_conditions(self, weather_data: Dict, plant_location: str = "室内") -> Dict:
        """
        分析浇水条件
        返回：{
            "should_water": bool,      # 是否应该浇水
            "adjustment": str,         # 调整建议：提前/正常/推迟/暂停
            "reason": str,             # 原因
            "urgency": str,            # 紧急程度：high/medium/low
            "tips": List[str],        # 详细提示
            "forecast_summary": str,  # 天气预报摘要
        }
        """
        if not weather_data or "daily" not in weather_data:
            return {
                "should_water": True,
                "adjustment": "正常",
                "reason": "天气数据获取失败，按常规周期浇水",
                "urgency": "medium",
                "tips": ["无法获取天气，建议观察土壤湿度决定浇水"],
                "forecast_summary": ""
            }

        daily = weather_data["daily"]
        hourly = weather_data.get("hourly", {})

        # 当前数据
        today_max = daily["temperature_2m_max"][0]
        today_min = daily["temperature_2m_min"][0]
        today_rain = daily["precipitation_sum"][0]
        today_wcode = daily["weathercode"][0]

        # 未来两天数据
        tmr_max = daily["temperature_2m_max"][1]
        tmr_min = daily["temperature_2m_min"][1]
        tmr_rain = daily["precipitation_sum"][1]
        tmr_wcode = daily["weathercode"][1]

        day3_max = daily["temperature_2m_max"][2]
        day3_min = daily["temperature_2m_min"][2]
        day3_rain = daily["precipitation_sum"][2]
        day3_wcode = daily["weathercode"][2]

        # 获取湿度
        humidity = daily.get("relativehumidity_2m_mean", [None, None, None])
        humidity_today = humidity[0] if humidity else None

        month = datetime.now().month

        # 构建天气预报摘要
        forecast_parts = [
            f"{WMO_EMOJI.get(today_wcode, '🌡️')} 今日 {today_min}°~{today_max}° {WMO_TEXT.get(today_wcode, '')}",
            f"{WMO_EMOJI.get(tmr_wcode, '🌡️')} 明日 {tmr_min}°~{tmr_max}° {WMO_TEXT.get(tmr_wcode, '')}",
            f"{WMO_EMOJI.get(day3_wcode, '🌡️')} 后日 {day3_min}°~{day3_max}° {WMO_TEXT.get(day3_wcode, '')}",
        ]
        forecast_summary = "\n".join(forecast_parts)

        # 分析决策
        tips = []
        reasons = []

        # ── 暴雨天气 ──────────────────────────────────────────
        if self._is_heavy_rain(today_wcode, today_rain) or self._is_heavy_rain(tmr_wcode, tmr_rain):
            if plant_location in ["室外", "阳台"]:
                return {
                    "should_water": False,
                    "adjustment": "暂停浇水",
                    "reason": "暴雨天气，室外植物不需浇水",
                    "urgency": "low",
                    "tips": [
                        "检查盆底排水孔，确保畅通",
                        "多肉/仙人掌务必避雨",
                        "雨后注意防病，月季可喷多菌灵",
                        "室内植物仍可按需浇水"
                    ],
                    "forecast_summary": forecast_summary
                }
            else:
                tips.append("室外暴雨，室内植物可减少浇水")

        # ── 连续雨天 ─────────────────────────────────────────
        rain_days = sum(1 for w in [today_wcode, tmr_wcode, day3_wcode] if self._is_rainy(w))
        if rain_days >= 2:
            if plant_location in ["室外", "阳台"]:
                return {
                    "should_water": False,
                    "adjustment": "推迟浇水",
                    "reason": f"未来{rain_days}天有雨，自然降水足够",
                    "urgency": "low",
                    "tips": [
                        "露养植物靠雨水即可满足需求",
                        "注意排水，防止积水",
                        "雨后及时松土防板结"
                    ],
                    "forecast_summary": forecast_summary
                }
            else:
                tips.append("多雨天气，室内浇水间隔可延长1-2天")

        # ── 今日有雨 ─────────────────────────────────────────
        if self._is_rainy(today_wcode):
            if plant_location in ["室外", "阳台"]:
                reasons.append("今日有雨，室外可暂停浇水")
            else:
                reasons.append("今日有雨，可适当减少浇水")

        # ── 高温天气 ─────────────────────────────────────────
        hot_days = sum(1 for t in [today_max, tmr_max, day3_max] if self._is_hot(t))
        if hot_days >= 2:
            if plant_location in ["室外", "阳台"]:
                return {
                    "should_water": True,
                    "adjustment": "提前浇水",
                    "reason": f"连续高温{hot_days}天，蒸发量大需及时补水",
                    "urgency": "high",
                    "tips": [
                        "清晨或傍晚浇水，午时禁止浇水",
                        "浇则浇透，避免只浇表层",
                        "可叶面喷雾增加湿度",
                        "多肉高温天减少浇水，防湿热烂根"
                    ],
                    "forecast_summary": forecast_summary
                }
            else:
                tips.append("高温天室内植物注意观察土壤湿度，可适当提前")

        if self._is_hot(today_max):
            reasons.append(f"今日高温({today_max}°C)，蒸发快需关注水分")

        # ── 干燥天气（低湿度） ────────────────────────────────
        if humidity_today and humidity_today < 40:
            reasons.append(f"空气干燥(湿度{humidity_today}%)")
            if plant_location in ["室外", "阳台"]:
                tips.append("空气干燥，可叶面喷雾增加湿度")

        # ── 低温天气 ─────────────────────────────────────────
        if self._is_cold(today_min, month) or self._is_cold(tmr_min, month):
            return {
                "should_water": False,
                "adjustment": "减少浇水",
                "reason": "低温天气，植物蒸腾弱需控水",
                "urgency": "medium",
                "tips": [
                    "低温期减少浇水频率",
                    "土偏干有利于抗寒",
                    "浇水选晴天中午，用温水",
                    "避免叶面喷水，以防冻伤"
                ],
                "forecast_summary": forecast_summary
            }

        # ── 综合判断 ─────────────────────────────────────────
        if tips:
            adjustment = "微调"
            reason = "；".join(reasons) if reasons else "天气有变化，注意调整"
            urgency = "medium"
        else:
            adjustment = "正常"
            reason = "天气平稳，按常规周期浇水"
            urgency = "low"

        return {
            "should_water": True,
            "adjustment": adjustment,
            "reason": reason,
            "urgency": urgency,
            "tips": tips if tips else ["天气正常，按植物习性浇水即可"],
            "forecast_summary": forecast_summary
        }

    def get_plant_adjustment(self, plant_info: Dict, weather_analysis: Dict) -> Dict:
        """
        根据植物特性和天气分析，生成个性化调整建议
        """
        drought_tolerance = plant_info.get("耐旱程度", "中等")
        water_amount = plant_info.get("浇水量", "中等")
        location = plant_info.get("location", "室内")

        # 获取基础天气建议
        base_adjustment = weather_analysis.get("adjustment", "正常")
        base_tips = weather_analysis.get("tips", [])

        # 根据植物特性调整
        specific_tips = []

        # 多肉/耐旱植物
        if drought_tolerance == "很强":
            if base_adjustment in ["提前浇水", "正常"]:
                specific_tips.append("多肉植物：宁干勿湿，可延后1-2天再浇")
            if "暴雨" in str(weather_analysis.get("forecast_summary", "")):
                specific_tips.append("多肉务必避雨，防止烂根")

        # 喜水植物
        if water_amount == "大量":
            if base_adjustment in ["推迟浇水", "暂停浇水"]:
                if location == "室内":
                    specific_tips.append("喜水植物：室内仍需按需浇水，不能完全延后")
                else:
                    specific_tips.append("喜水植物若叶片萎蔫，雨后仍需补水")

        # 高湿偏好植物
        if plant_info.get("湿度偏好") == "高":
            if weather_analysis.get("adjustment") == "正常":
                specific_tips.append("喜高湿植物可叶面喷雾增加湿度")

        # 室外/阳台植物特殊处理
        if location in ["室外", "阳台"]:
            if "暴雨" in str(base_tips) or "雷暴" in str(base_tips):
                specific_tips.append("室外花卉：务必做好防雨防雷措施")

        # 合并提示
        all_tips = base_tips + specific_tips

        return {
            "adjustment": base_adjustment,
            "reason": weather_analysis.get("reason", ""),
            "urgency": weather_analysis.get("urgency", "medium"),
            "tips": list(dict.fromkeys(all_tips)),  # 去重保持顺序
            "forecast_summary": weather_analysis.get("forecast_summary", "")
        }


# 全局分析器实例
_analyzer: Optional[WateringWeatherAnalyzer] = None


async def get_analyzer() -> WateringWeatherAnalyzer:
    """获取分析器实例"""
    global _analyzer
    if _analyzer is None:
        _analyzer = WateringWeatherAnalyzer()
    return _analyzer


async def close_analyzer():
    """关闭分析器"""
    global _analyzer
    if _analyzer:
        await _analyzer.close()
        _analyzer = None


async def analyze_watering_for_city(city: str, plant_location: str = "室内") -> Dict:
    """分析指定城市的浇水天气条件"""
    analyzer = await get_analyzer()

    # 获取天气数据
    weather_data = await analyzer.get_weather_data(city)
    if not weather_data:
        return {
            "success": False,
            "error": f"无法获取 {city} 的天气数据"
        }

    # 分析浇水条件
    analysis = analyzer.analyze_watering_conditions(weather_data, plant_location)

    return {
        "success": True,
        "city": city,
        "location": plant_location,
        **analysis
    }


async def generate_garden_weather_report(user_plants: List[Dict], city: str) -> str:
    """为用户的花园生成天气联动浇水报告"""
    if not user_plants:
        return ""

    analyzer = await get_analyzer()
    weather_data = await analyzer.get_weather_data(city)

    if not weather_data:
        return ""

    lines = []

    # 天气预报
    daily = weather_data["daily"]
    forecast_lines = [
        "🌤️ **未来三天天气预报**",
        f"{WMO_EMOJI.get(daily['weathercode'][0], '🌡️')} 今日 {daily['temperature_2m_min'][0]}°~{daily['temperature_2m_max'][0]}° {WMO_TEXT.get(daily['weathercode'][0], '')}",
        f"{WMO_EMOJI.get(daily['weathercode'][1], '🌡️')} 明日 {daily['temperature_2m_min'][1]}°~{daily['temperature_2m_max'][1]}° {WMO_TEXT.get(daily['weathercode'][1], '')}",
        f"{WMO_EMOJI.get(daily['weathercode'][2], '🌡️')} 后日 {daily['temperature_2m_min'][2]}°~{daily['temperature_2m_max'][2]}° {WMO_TEXT.get(daily['weathercode'][2], '')}",
    ]
    lines.extend(forecast_lines)
    lines.append("")

    # 分析整体条件
    indoor_analysis = analyzer.analyze_watering_conditions(weather_data, "室内")
    outdoor_analysis = analyzer.analyze_watering_conditions(weather_data, "室外")

    # 整体建议
    if indoor_analysis["adjustment"] != outdoor_analysis["adjustment"]:
        lines.append("💡 **浇水调整建议**")
        lines.append(f"• 室内植物：{indoor_analysis['adjustment']} - {indoor_analysis['reason']}")
        lines.append(f"• 室外植物：{outdoor_analysis['adjustment']} - {outdoor_analysis['reason']}")
    else:
        lines.append(f"💡 **浇水建议**：{indoor_analysis['adjustment']} - {indoor_analysis['reason']}")

    # 收集所有需要调整的植物
    adjustments_needed = []
    for plant in user_plants:
        from src.modules.water_knowledge import get_plant_water_info
        plant_info = get_plant_water_info(plant["name"])
        if plant_info:
            plant_info_copy = {**plant_info, "location": plant.get("location", "室内")}
            adjustment = analyzer.get_plant_adjustment(plant_info_copy, indoor_analysis)
            if adjustment["adjustment"] in ["提前浇水", "推迟浇水", "暂停浇水"]:
                adjustments_needed.append({
                    "plant": plant,
                    "adjustment": adjustment
                })

    if adjustments_needed:
        lines.append("")
        lines.append("⚠️ **需要调整的植物**")
        for item in adjustments_needed[:5]:  # 最多显示5个
            plant = item["plant"]
            adj = item["adjustment"]
            lines.append(f"• {plant['name']}：{adj['adjustment']}")
            if adj["tips"]:
                lines.append(f"  → {adj['tips'][0]}")

    return "\n".join(lines)
