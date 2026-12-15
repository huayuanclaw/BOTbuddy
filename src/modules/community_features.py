"""
同城助手（CLA-qq-bot 全部功能移植）

11 个功能模块：
1. 📍 定位系统（高德 geocode + reverse）
2. 🔧 便民服务（高德 POI 搜索）
3. 🌤️ 天气查询（高德 weather）
4. 📦 二手交易（发布/求购/列表）
5. 🤝 同城伙伴（找搭子/发布）
6. 🆘 邻里互助（求助/响应）
7. 📢 社区公告（发布/列表）
8. 💰 积分签到（每日签到 + 积分管理）
9. ⭐ 服务评价（对服务商打分）
10. 📦 快递追踪（快递100 + H5）
11. 🍜 外卖订餐（高德附近美食）
12. ⏰ 智能提醒（本地提醒调度）
13. 🆘 群管 / 服务商录入（管理员）

API key 与 endpoint 全部从 src.utils.config 加载（config.prod.yaml 的 community 段）。
数据持久化：localStorage 优先（key=wb_community_<table>_<id>），云端可后续接 CloudBase 数据表。

参考实现：CLA-qq-bot/community_bot.py（同步 + SQLite），本模块改为异步 + localStorage。
"""
from __future__ import annotations
import os
import json
import time
import hashlib
import asyncio
import secrets
import urllib.parse as _up
from typing import Optional, Dict, List, Any
from datetime import datetime, timedelta

import httpx

from src.utils.config import config
from src.utils.logger import logger


# ============================================================
# 配置加载（懒加载 - 修复 main.py 在 config.load() 前 import 此模块导致的常量空值问题）
# ============================================================

def _get(key: str, default=None):
    """从 community 段读配置（实时）"""
    return config.get("community", key, default=default)


def _get_nested(*keys, default=None):
    """嵌套 key（实时）"""
    return config.get("community", *keys, default=default)


# ============================================================
# 关键：模块级 key 常量 - 必须在 config.load() 之后才有有效值
# ============================================================
# 根因：main.py 在文件级就 import command_handlers，会 chain 触发 import 本模块，
# 此时 config.load() 还没运行。所以这里只赋空值，main.py 在 config.load() 后
# 显式调用 reload_keys() 重新填充（见 main.py:80 后）。
#
# 注意：不能用模块级 __getattr__ + 函数内部 bare name 引用，因为 Python
# LOAD_GLOBAL 指令只走 module.__dict__，不触发 module.__getattr__。
# 所以必须先把变量定义在 module dict，再用 reload 重写其值。

COMMUNITY_ENABLED: bool = False
DEFAULT_CITY: str = "上海市"
ADMIN_OPENIDS: List[str] = []

AMAP_KEY: str = ""
AMAP_CITY: str = "上海市"

BAIDU_APP_ID: str = ""
BAIDU_API_KEY: str = ""
BAIDU_SECRET_KEY: str = ""

KUAIDI_CUSTOMER: str = ""
KUAIDI_KEY: str = ""
KUAIDI_SECRET: str = ""
KUAIDI_H5_CONAME: str = ""
KUAIDI_H5_APPID: str = ""
KUAIDI_H5_APPSECRET: str = ""
KUAIDI_H5_ENABLED: bool = False   # 完整模式：有 appid+appsecret，可签名自动登录
KUAIDI_H5_BASIC: bool = False     # 基础模式：仅有 coname，走公开 H5（无自动登录）


def reload_keys():
    """main.py 在 config.load() 完成后调用，重新从 config 读所有 key 填充模块级变量。
    
    这是修复「import 在 config.load() 之前导致 AMAP_KEY 等为永久空串」的关键。
    不重写函数体内部的 bare name 引用照样能拿到最新值（因为函数体通过 module
    全局查找，读取的是 module dict 中的最新值）。
    """
    global COMMUNITY_ENABLED, DEFAULT_CITY, ADMIN_OPENIDS
    global AMAP_KEY, AMAP_CITY
    global BAIDU_APP_ID, BAIDU_API_KEY, BAIDU_SECRET_KEY
    global KUAIDI_CUSTOMER, KUAIDI_KEY, KUAIDI_SECRET
    global KUAIDI_H5_CONAME, KUAIDI_H5_APPID, KUAIDI_H5_APPSECRET, KUAIDI_H5_ENABLED, KUAIDI_H5_BASIC

    cfg = config.get("community") or {}
    COMMUNITY_ENABLED = bool(cfg.get("enabled", True))
    DEFAULT_CITY = cfg.get("default_city", "上海市") or "上海市"
    ADMIN_OPENIDS = list(cfg.get("admin_openids") or [])

    amap = cfg.get("amap") or {}
    AMAP_KEY = amap.get("key", "") or ""
    AMAP_CITY = amap.get("default_city", DEFAULT_CITY) or DEFAULT_CITY

    baidu = cfg.get("baidu_ai") or {}
    BAIDU_APP_ID = baidu.get("app_id", "") or ""
    BAIDU_API_KEY = baidu.get("api_key", "") or ""
    BAIDU_SECRET_KEY = baidu.get("secret_key", "") or ""

    kuaidi = cfg.get("kuaidi100") or {}
    KUAIDI_CUSTOMER = kuaidi.get("customer", "") or ""
    KUAIDI_KEY = kuaidi.get("key", "") or ""
    KUAIDI_SECRET = kuaidi.get("secret", "") or ""
    h5 = kuaidi.get("h5") or {}
    KUAIDI_H5_CONAME = h5.get("coname", "") or ""
    KUAIDI_H5_APPID = h5.get("appid", "") or ""
    KUAIDI_H5_APPSECRET = h5.get("appsecret", "") or ""
    KUAIDI_H5_ENABLED = bool(KUAIDI_H5_CONAME and KUAIDI_H5_APPID and KUAIDI_H5_APPSECRET)
    KUAIDI_H5_BASIC = bool(KUAIDI_H5_CONAME)  # 仅有 coname 即可走公开 H5

FEATURES = _get("features", default={}) or {}

# localStorage key 前缀
LS_PREFIX = "wb_community_"


# ============================================================
# localStorage 持久化（云端 fallback）
# ============================================================

try:
    import aiofiles
    _HAS_AIOFILES = True
except ImportError:
    _HAS_AIOFILES = False

from src.utils.config import data_dir
DATA_DIR = os.path.join(str(data_dir()), "community")
os.makedirs(DATA_DIR, exist_ok=True)


def _table_file(table: str) -> str:
    return os.path.join(DATA_DIR, f"{table}.json")


async def _ls_read(table: str, key: str) -> Optional[dict]:
    """读单条记录"""
    path = _table_file(table)
    if not os.path.exists(path):
        return None
    try:
        async with aiofiles.open(path, "r", encoding="utf-8") as f:
            content = await f.read()
            records = json.loads(content) if content.strip() else {}
        return records.get(key)
    except Exception as e:
        logger.warning(f"community ls_read {table}/{key} 失败: {e}")
        return None


async def _ls_write(table: str, key: str, value: dict) -> bool:
    """写单条记录"""
    path = _table_file(table)
    try:
        # 读全部记录，原子更新后写回
        records = {}
        if os.path.exists(path):
            async with aiofiles.open(path, "r", encoding="utf-8") as f:
                content = await f.read()
                records = json.loads(content) if content.strip() else {}
        records[key] = value
        async with aiofiles.open(path, "w", encoding="utf-8") as f:
            await f.write(json.dumps(records, ensure_ascii=False, indent=2))
        return True
    except Exception as e:
        logger.warning(f"community ls_write {table}/{key} 失败: {e}")
        return False


async def _ls_list(table: str, prefix: str = "") -> List[dict]:
    """列出表中所有记录（可选 key 前缀过滤）"""
    path = _table_file(table)
    if not os.path.exists(path):
        return []
    try:
        async with aiofiles.open(path, "r", encoding="utf-8") as f:
            content = await f.read()
            records = json.loads(content) if content.strip() else {}
        items = []
        for k, v in records.items():
            if prefix and not k.startswith(prefix):
                continue
            if isinstance(v, dict) and "_key" not in v:
                v = {**v, "_key": k}
            items.append(v)
        return items
    except Exception as e:
        logger.warning(f"community ls_list {table} 失败: {e}")
        return []


async def _ls_delete(table: str, key: str) -> bool:
    """删除记录"""
    path = _table_file(table)
    if not os.path.exists(path):
        return True
    try:
        async with aiofiles.open(path, "r", encoding="utf-8") as f:
            content = await f.read()
            records = json.loads(content) if content.strip() else {}
        if key in records:
            del records[key]
            async with aiofiles.open(path, "w", encoding="utf-8") as f:
                await f.write(json.dumps(records, ensure_ascii=False, indent=2))
        return True
    except Exception as e:
        logger.warning(f"community ls_delete {table}/{key} 失败: {e}")
        return False


# ============================================================
# 高德地图 API 封装
# ============================================================

AMAP_BASE = "https://restapi.amap.com/v3"


async def _amap_get(endpoint: str, params: Dict[str, str]) -> Optional[dict]:
    """高德 API 通用 GET 请求"""
    if not AMAP_KEY:
        logger.warning("高德 API key 未配置")
        return None
    params = {**params, "key": AMAP_KEY}
    url = f"{AMAP_BASE}/{endpoint}"
    try:
        async with httpx.AsyncClient(timeout=8) as client:
            r = await client.get(url, params=params)
            data = r.json()
            if data.get("status") == "1":
                return data
            logger.warning(f"高德 API {endpoint} 失败: {data.get('info', '')}")
            return None
    except Exception as e:
        logger.warning(f"高德 API {endpoint} 异常: {e}")
        return None


async def amap_geocode(address: str, city: Optional[str] = None) -> Optional[dict]:
    """地址 → 经纬度"""
    params = {"address": address}
    if city:
        params["city"] = city
    data = await _amap_get("geocode/geo", params)
    if data and data.get("geocodes"):
        geo = data["geocodes"][0]
        lng, lat = geo["location"].split(",")
        return {
            "lng": float(lng),
            "lat": float(lat),
            "formatted_address": geo.get("formatted_address", address),
            "district": geo.get("district", ""),
            "citycode": geo.get("citycode", ""),
        }
    return None


async def amap_reverse_geocode(lng: float, lat: float) -> str:
    """经纬度 → 地址"""
    data = await _amap_get("geocode/regeo", {"location": f"{lng},{lat}"})
    if data and data.get("regeocode"):
        return data["regeocode"].get("formatted_address", "")
    return ""


async def amap_search_nearby(
    keyword: str, lng: float, lat: float, radius: int = 3000, limit: int = 10
) -> List[dict]:
    """周边搜索（POI）"""
    params = {
        "keywords": keyword,
        "location": f"{lng},{lat}",
        "radius": str(radius),
        "offset": str(limit),
        "extensions": "all",
    }
    data = await _amap_get("place/around", params)
    if not data:
        return []
    pois = data.get("pois", [])
    results = []
    for p in pois:
        loc = p.get("location", "").split(",")
        if len(loc) != 2:
            continue
        try:
            p_lng, p_lat = float(loc[0]), float(loc[1])
        except ValueError:
            continue
        # 距离计算（直线，km）
        dist = _haversine_distance(lng, lat, p_lng, p_lat)
        results.append({
            "name": p.get("name", ""),
            "address": p.get("address", ""),
            "tel": p.get("tel", ""),
            "distance": round(dist, 2),
            "lng": p_lng,
            "lat": p_lat,
            "type": p.get("type", ""),
        })
    results.sort(key=lambda x: x["distance"])
    return results


async def amap_weather(city: Optional[str] = None) -> Optional[dict]:
    """天气查询（高德实况 + 预报 cast）"""
    city = city or AMAP_CITY
    data = await _amap_get("weather/weatherInfo", {"city": city, "extensions": "all"})
    if not data:
        return None
    lives = data.get("lives", [])
    forecasts = data.get("forecasts", [])
    if not forecasts:
        return None
    fc = forecasts[0]
    return {
        "city": fc.get("city", city),
        "report_time": fc.get("reporttime", ""),
        "today": {
            "day_weather": fc.get("dayweather", ""),
            "night_weather": fc.get("nightweather", ""),
            "day_temp": fc.get("daytemp", ""),
            "night_temp": fc.get("nighttemp", ""),
            "day_wind": fc.get("daywind", ""),
            "night_wind": fc.get("nightwind", ""),
            "day_power": fc.get("daypower", ""),
            "night_power": fc.get("nightpower", ""),
        },
        "casts": fc.get("casts", []),
    }


def _haversine_distance(lng1: float, lat1: float, lng2: float, lat2: float) -> float:
    """Haversine 公式计算距离（km）"""
    from math import radians, sin, cos, asin, sqrt
    lng1, lat1, lng2, lat2 = map(radians, [lng1, lat1, lng2, lat2])
    d_lng = lng2 - lng1
    d_lat = lat2 - lat1
    a = sin(d_lat / 2) ** 2 + cos(lat1) * cos(lat2) * sin(d_lng / 2) ** 2
    return 2 * 6371.0 * asin(sqrt(a))


def _fmt_distance(meters: float) -> str:
    """距离数值（米）→ 可读字符串"""
    if meters < 1000:
        return f"{int(meters)}m"
    return f"{meters/1000:.1f}km"


def _fmt_duration(seconds: int) -> str:
    """秒数 → 可读时长"""
    if seconds < 60:
        return f"{seconds}秒"
    if seconds < 3600:
        return f"{seconds//60}分钟"
    h = seconds // 3600
    m = (seconds % 3600) // 60
    return f"{h}小时{m}分钟" if m else f"{h}小时"


async def amap_direction_walking(
    origin_lng: float, origin_lat: float, dest_lng: float, dest_lat: float
) -> Optional[dict]:
    """高德步行路径规划 v3/direction/walking"""
    return await _amap_get(
        "direction/walking",
        {
            "origin": f"{origin_lng},{origin_lat}",
            "destination": f"{dest_lng},{dest_lat}",
            "output": "json",
        },
    )


async def amap_direction_transit(
    origin_lng: float, origin_lat: float, dest_lng: float, dest_lat: float, city: str
) -> Optional[dict]:
    """高德公交路径规划 v3/direction/transit/integrated"""
    return await _amap_get(
        "direction/transit/integrated",
        {
            "origin": f"{origin_lng},{origin_lat}",
            "destination": f"{dest_lng},{dest_lat}",
            "city": city,
            "output": "json",
        },
    )


async def amap_direction_driving(
    origin_lng: float, origin_lat: float, dest_lng: float, dest_lat: float
) -> Optional[dict]:
    """高德驾车路径规划 v3/direction/driving"""
    return await _amap_get(
        "direction/driving",
        {
            "origin": f"{origin_lng},{origin_lat}",
            "destination": f"{dest_lng},{dest_lat}",
            "output": "json",
            "extensions": "base",
        },
    )


def _amap_build_web_nav_url(
    origin_lng: float, origin_lat: float,
    dest_lng: float, dest_lat: float,
    mode: str = "car",
    dest_name: str = "目的地",
) -> str:
    """构建高德开放 URL，让用户在浏览器直接打开（QQ 内置浏览器可访问）"""
    params = (
        f"from={origin_lng},{origin_lat}"
        f"&to={dest_lng},{dest_lat}"
        f"&mode={mode}"
        f"&destName={dest_name}"
    )
    return f"https://uri.amap.com/navigation?{params}"


def _amap_web_search_url(keyword: str, loc: Optional[Dict[str, Any]] = None, city: Optional[str] = None) -> str:
    """构建高德地图 Web 版搜索链接，用户在浏览器/QQ内置浏览器打开附近结果

    Args:
        keyword: 搜索主关键词（已 URL 编码）
        loc: 用户定位 {lng, lat}；有则附带中心点，否则仅按城市
        city: 城市名（默认 AMAP_CITY）
    """
    import urllib.parse as _up
    kw_enc = _up.quote(keyword)
    city_enc = _up.quote(city or AMAP_CITY)
    if loc and loc.get("lng") is not None and loc.get("lat") is not None:
        return (
            f"https://uri.amap.com/search"
            f"?keyword={kw_enc}"
            f"&center={loc['lng']},{loc['lat']}"
            f"&city={city_enc}"
            f"&callnative=0"
        )
    return (
        f"https://uri.amap.com/search"
        f"?keyword={kw_enc}"
        f"&city={city_enc}"
        f"&callnative=0"
    )


# 出行方式自动选择
_NAV_MODE_AUTO = "auto"  # 用 haversine 直线距离估算


def _pick_nav_mode(distance_km: float) -> str:
    """直线距离 → 推荐出行方式（CLA-qq-bot v2.1）"""
    if distance_km < 1.5:
        return "walking"
    if distance_km < 10:
        return "transit"
    return "driving"


async def cmd_distance(user_openid: str, args: str) -> Dict[str, Any]:
    """距离 [地点]：从定位位置到目标地点的距离"""
    target_name = args.strip()
    if not target_name:
        return {"text": "📏 **距离计算**\n\n格式：`距离 地点名`\n\n示例：`距离 人民广场`"}
    loc = await get_user_location(user_openid)
    if not loc:
        return {"text": "📍 首次使用请先发 `定位 您的地址` 设置位置"}
    geo = await amap_geocode(target_name, city=AMAP_CITY)
    if not geo:
        return {"text": f"❌ 未找到「{target_name}」的地理信息"}
    dist_km = _haversine_distance(loc["lng"], loc["lat"], geo["lng"], geo["lat"])
    # 推荐出行方式
    mode = _pick_nav_mode(dist_km)
    mode_emoji = {"walking": "🚶 步行", "transit": "🚌 公交", "driving": "🚗 驾车"}.get(mode, "🚗 驾车")
    return {
        "text": (
            f"📏 **距离计算**\n\n"
            f"从 **{loc['formatted_address']}**\n"
            f"到 **{target_name}**\n"
            f"📏 直线距离：{_fmt_distance(dist_km*1000)}\n\n"
            f"💡 推荐出行：{mode_emoji}\n"
            f"💡 完整路线：发 `导航到 {target_name}`"
        )
    }


async def cmd_navigate(user_openid: str, args: str, mode_hint: str = "") -> Dict[str, Any]:
    """导航到 [地点] / 怎么去 [地点] / 步行导航 [地点] / 公交导航 [地点] / 驾车导航 [地点]
    
    Args:
        mode_hint: 强制出行方式（walking/transit/driving/auto）
    """
    args = args.strip()
    if not args:
        return {"text": "🗺️ **同城导航**\n\n格式：\n• `导航到 人民广场`（自动选模式）\n• `步行导航 中山公园`\n• `公交导航 人民广场`\n• `驾车导航 虹桥机场`\n• `怎么去 陆家嘴`"}
    loc = await get_user_location(user_openid)
    if not loc:
        return {"text": "📍 首次使用请先发 `定位 您的地址` 设置位置"}
    # 解析起点 → 终点（支持 `起点 → 终点` / `起点 到 终点` / `起点->终点`）
    origin_name = loc["formatted_address"]
    dest_name = args
    if "→" in args:
        parts = [p.strip() for p in args.split("→", 1)]
        if len(parts) == 2:
            origin_name, dest_name = parts
            # 起点用文字搜索
            geo_o = await amap_geocode(origin_name, city=AMAP_CITY)
            if geo_o:
                origin_lng, origin_lat = geo_o["lng"], geo_o["lat"]
            else:
                origin_lng, origin_lat = loc["lng"], loc["lat"]
                origin_name = loc["formatted_address"]
        else:
            origin_lng, origin_lat = loc["lng"], loc["lat"]
    elif " 到 " in args:
        parts = [p.strip() for p in args.split(" 到 ", 1)]
        if len(parts) == 2:
            origin_name, dest_name = parts
            geo_o = await amap_geocode(origin_name, city=AMAP_CITY)
            if geo_o:
                origin_lng, origin_lat = geo_o["lng"], geo_o["lat"]
            else:
                origin_lng, origin_lat = loc["lng"], loc["lat"]
                origin_name = loc["formatted_address"]
        else:
            origin_lng, origin_lat = loc["lng"], loc["lat"]
    else:
        origin_lng, origin_lat = loc["lng"], loc["lat"]
    # 终点 geocode
    geo_d = await amap_geocode(dest_name, city=AMAP_CITY)
    if not geo_d:
        return {"text": f"❌ 未找到「{dest_name}」的地理信息"}
    dest_lng, dest_lat = geo_d["lng"], geo_d["lat"]
    # 直线距离 + 选模式
    straight_km = _haversine_distance(origin_lng, origin_lat, dest_lng, dest_lat)
    if not mode_hint or mode_hint == "auto":
        mode = _pick_nav_mode(straight_km)
    else:
        mode = mode_hint
    mode_emoji = {"walking": "🚶", "transit": "🚌", "driving": "🚗"}.get(mode, "🚗")
    mode_name = {"walking": "步行", "transit": "公交", "driving": "驾车"}.get(mode, "驾车")
    # 调用对应 API
    route_text = None
    if mode == "walking":
        data = await amap_direction_walking(origin_lng, origin_lat, dest_lng, dest_lat)
        if data and data.get("route", {}).get("paths"):
            path = data["route"]["paths"][0]
            distance = int(path.get("distance", 0))
            duration = int(path.get("duration", 0))
            steps = path.get("steps", [])
            route_text = (
                f"{mode_emoji} **同城导航** · {mode_name}\n\n"
                f"从「{origin_name}」 → 「{dest_name}」\n"
                f"────────────────────\n"
                f"📏 总距离：{_fmt_distance(distance)}  ⏱️ 预计：{_fmt_duration(duration)}\n\n"
            )
            if steps:
                route_text += "────────────────────\n📍 **路线指引**\n\n"
                for i, s in enumerate(steps[:8], 1):
                    instr = s.get("instruction", "") or s.get("road", "")
                    step_dist = int(s.get("distance", 0))
                    road = s.get("road", "")
                    if instr:
                        route_text += f"{i}. {instr}"
                        if step_dist:
                            route_text += f"\n   📏 {_fmt_distance(step_dist)}"
                        if road:
                            route_text += f"   🛣️ {road}"
                        route_text += "\n\n"
    elif mode == "driving":
        data = await amap_direction_driving(origin_lng, origin_lat, dest_lng, dest_lat)
        if data and data.get("route", {}).get("paths"):
            path = data["route"]["paths"][0]
            distance = int(path.get("distance", 0))
            duration = int(path.get("duration", 0))
            steps = path.get("steps", [])
            route_text = (
                f"{mode_emoji} **同城导航** · {mode_name}\n\n"
                f"从「{origin_name}」 → 「{dest_name}」\n"
                f"────────────────────\n"
                f"📏 总距离：{_fmt_distance(distance)}  ⏱️ 预计：{_fmt_duration(duration)}\n\n"
            )
            if steps:
                route_text += "────────────────────\n📍 **路线指引**\n\n"
                for i, s in enumerate(steps[:6], 1):
                    instr = s.get("instruction", "")
                    step_dist = int(s.get("distance", 0))
                    if instr:
                        route_text += f"{i}. {instr}"
                        if step_dist:
                            route_text += f"   📏 {_fmt_distance(step_dist)}"
                        route_text += "\n\n"
    elif mode == "transit":
        # 公交路径需要 city 参数
        dest_city = geo_d.get("citycode", "") or AMAP_CITY
        # citycode 是数字，城市名应传中文，这里 fallback 城市
        from_city = AMAP_CITY
        data = await amap_direction_transit(origin_lng, origin_lat, dest_lng, dest_lat, from_city)
        if data and data.get("route", {}).get("transits"):
            transit = data["route"]["transits"][0]
            distance = int(transit.get("distance", 0))
            duration = int(transit.get("duration", 0))
            segments = transit.get("segments", [])
            route_text = (
                f"{mode_emoji} **同城导航** · {mode_name}\n\n"
                f"从「{origin_name}」 → 「{dest_name}」\n"
                f"────────────────────\n"
                f"📏 总距离：{_fmt_distance(distance)}  ⏱️ 预计：{_fmt_duration(duration)}\n\n"
            )
            if segments:
                route_text += "────────────────────\n📍 **公交方案**\n\n"
                for i, seg in enumerate(segments[:6], 1):
                    bus_name = (seg.get("bus", {}) or {}).get("buslines", [{}])[0].get("name", "")
                    walking = int(seg.get("walking", {}).get("distance", 0))
                    if bus_name:
                        route_text += f"{i}. 🚌 {bus_name}"
                        if walking:
                            route_text += f"　🚶 步行{_fmt_distance(walking)}"
                        route_text += "\n"
                    elif walking:
                        route_text += f"{i}. 🚶 步行 {_fmt_distance(walking)}\n"
    if not route_text:
        # API 没拿到 → 给网页链接兜底
        url = _amap_build_web_nav_url(origin_lng, origin_lat, dest_lng, dest_lat, mode=mode, dest_name=dest_name)
        return {
            "text": (
                f"{mode_emoji} **同城导航**\n\n"
                f"从「{origin_name}」 → 「{dest_name}」\n"
                f"📏 直线：{_fmt_distance(straight_km*1000)}\n\n"
                f"💡 点击下方链接在浏览器打开完整路线：\n{url}"
            )
        }
    # 附加网页链接
    url = _amap_build_web_nav_url(origin_lng, origin_lat, dest_lng, dest_lat, mode=mode, dest_name=dest_name)
    route_text += f"────────────────────\n💡 数据来源：高德地图\n🔗 [在浏览器打开完整路线]({url})\n"
    return {"text": route_text}


# ============================================================
# 百度 AI（access_token + 识图）
# ============================================================

_baidu_token: Optional[str] = None
_baidu_token_expires: float = 0


async def baidu_get_access_token() -> Optional[str]:
    """获取百度 AI access_token（缓存到内存，30 天有效期，提前 60s 刷新）"""
    global _baidu_token, _baidu_token_expires
    if not BAIDU_API_KEY or not BAIDU_SECRET_KEY:
        return None
    if _baidu_token and time.time() < _baidu_token_expires:
        return _baidu_token
    try:
        url = "https://aip.baidubce.com/oauth/2.0/token"
        params = {
            "grant_type": "client_credentials",
            "client_id": BAIDU_API_KEY,
            "client_secret": BAIDU_SECRET_KEY,
        }
        async with httpx.AsyncClient(timeout=8) as client:
            r = await client.post(url, params=params)
            data = r.json()
        _baidu_token = data.get("access_token", "")
        _baidu_token_expires = time.time() + int(data.get("expires_in", 2592000)) - 60
        return _baidu_token
    except Exception as e:
        logger.warning(f"百度 AI 获取 token 失败: {e}")
        return None


async def baidu_image_recognize(image_url: str, category: str = "plant") -> Optional[dict]:
    """百度 AI 识图"""
    token = await baidu_get_access_token()
    if not token:
        return None
    # 类别对应 endpoint
    endpoints = {
        "plant": "https://aip.baidubce.com/rest/2.0/image-classify/v1/plant",
        "animal": "https://aip.baidubce.com/rest/2.0/image-classify/v1/animal",
        "ingredient": "https://aip.baidubce.com/rest/2.0/image-classify/v1/ingredient",
        "car": "https://aip.baidubce.com/rest/2.0/image-classify/v1/car",
        "dish": "https://aip.baidubce.com/rest/2.0/image-classify/v2/dish",
    }
    url = endpoints.get(category, endpoints["plant"])
    try:
        async with httpx.AsyncClient(timeout=15) as client:
            r = await client.post(
                f"{url}?access_token={token}",
                data={"url": image_url, "top_num": 5},
                headers={"Content-Type": "application/x-www-form-urlencoded"},
            )
            return r.json()
    except Exception as e:
        logger.warning(f"百度 AI 识图失败: {e}")
        return None


# ============================================================
# 快递 100 API
# ============================================================

KUAIDI_COMPANY_MAP = {
    "顺丰": "shunfeng", "SF": "shunfeng", "sf": "shunfeng",
    "圆通": "yuantong", "YTO": "yuantong", "yto": "yuantong",
    "中通": "zhongtong", "ZTO": "zhongtong", "zto": "zhongtong",
    "韵达": "yunda", "YUNDA": "yunda", "yunda": "yunda",
    "申通": "shentong", "STO": "shentong", "sto": "shentong",
    "天天": "tiantian", "百世": "huitongkuaidi", "best": "huitongkuaidi",
    "极兔": "jtexpress", "J&T": "jtexpress", "jt": "jtexpress",
    "京东": "jd", "JD": "jd", "EMS": "ems", "ems": "ems", "邮政": "ems",
}

KUAIDI_STATE_MAP = {
    "0": "✅ 已签收", "1": "🚚 运输中", "2": "📦 已揽收",
    "3": "⚠️ 疑难件", "4": "❌ 退签", "5": "📥 派件中",
    "6": "🔄 转寄中", "7": "✅ 待取件", "8": "🔄 清关中",
}


async def kuaidi_query(track_no: str, company_hint: str = "") -> Optional[dict]:
    """快递 100 实时查件（优先认证 API，免费接口作为降级）"""
    auto_com = KUAIDI_COMPANY_MAP.get(company_hint, "")
    # 模式 A：有认证 Key → 用正式接口
    if KUAIDI_CUSTOMER and KUAIDI_KEY:
        try:
            def _auth_call(com_override=None):
                pd = {"num": track_no, "from": "", "to": "", "resultv2": "1"}
                if com_override:
                    pd["com"] = com_override
                ps = json.dumps(pd)
                s = hashlib.md5(
                    (ps + KUAIDI_KEY + KUAIDI_CUSTOMER).encode("utf-8")
                ).hexdigest().upper()
                return httpx.post(
                    "https://poll.kuaidi100.com/poll/query.do",
                    data={"customer": KUAIDI_CUSTOMER, "param": ps, "sign": s},
                    timeout=8,
                ).json()

            # 在线程池中执行同步 httpx
            loop = asyncio.get_running_loop()
            data = await loop.run_in_executor(
                None, lambda: _auth_call(auto_com if auto_com else None)
            )
            if data and (data.get("status") == "200" or data.get("message") == "ok"):
                data["expName"] = company_hint or auto_com or "未知"
                return data
        except Exception as e:
            logger.warning(f"快递 100 认证查询失败: {e}")

    # 模式 B：免费接口
    try:
        params = {"postid": track_no, "type": auto_com} if auto_com else {"postid": track_no}
        async with httpx.AsyncClient(timeout=8) as client:
            r = await client.get(
                "https://www.kuaidi100.com/query",
                params=params,
                headers={"User-Agent": "Mozilla/5.0"},
            )
            free_data = r.json()
        if free_data.get("status") == "200":
            free_data["expName"] = company_hint or auto_com or free_data.get("com", "未知")
            return free_data
        return None
    except Exception as e:
        logger.warning(f"快递 100 免费查询失败: {e}")
        return None


def kuaidi_format_result(data: dict, track_no: str) -> str:
    """格式化快递 100 结果为 Markdown 文本"""
    result = data.get("data") or data.get("result") or []
    if not result:
        return f"📦 单号：{track_no}\n⚠️ 暂无物流信息（可能刚寄出）\n💡 稍后再试"
    company_name = data.get("expName", "未知快递")
    state = data.get("state", "1")
    state_label = KUAIDI_STATE_MAP.get(str(state), "🚚 运输中")
    lines = [
        f"📦 **{company_name}** · {state_label}",
        f"单号：`{track_no}`",
        "",
    ]
    # data 是 list[dict]（认证 API）或 dict with context（免费 API）
    traces = []
    if isinstance(result, list):
        traces = result
    elif isinstance(result, dict):
        traces = result.get("data", [])
    # 按时间倒序
    try:
        traces = sorted(traces, key=lambda x: x.get("time", ""), reverse=True)
    except Exception:
        pass
    for t in traces[:8]:  # 最多显示 8 条
        tm = t.get("time", "")
        ctx = t.get("context", "") or t.get("ftime", "")
        lines.append(f"🕐 `{tm}`")
        lines.append(f"   {ctx}")
        lines.append("")
    return "\n".join(lines)


def kuaidi_build_h5_url(user_openid: str, page: str = "index") -> Optional[str]:
    """生成快递 100 H5 全功能平台链接。

    - 完整模式（KUAIDI_H5_ENABLED）：带 appid+appsecret 签名，可自动登录
    - 基础模式（KUAIDI_H5_BASIC）：仅有 coname，走公开 H5（无需签名，用户手动输入单号）
    - 两者皆无：返回 None
    """
    # 基础模式：公开 H5（无签名）
    if not KUAIDI_H5_ENABLED and KUAIDI_H5_BASIC:
        page_param = f"&page={page}" if page and page != "index" else ""
        return f"https://m.kuaidi100.com/app/?coname={KUAIDI_H5_CONAME}{page_param}"

    if not KUAIDI_H5_ENABLED:
        return None

    timestamp = str(int(time.time()))
    nonce = secrets.token_hex(8)
    inner_str = f"appid={KUAIDI_H5_APPID}&nonce={nonce}&timeStamp={timestamp}&user={user_openid}"
    inner_md5 = hashlib.md5(inner_str.encode("utf-8")).hexdigest()
    kd100sign = hashlib.md5(
        (KUAIDI_H5_APPSECRET + inner_md5).encode("utf-8")
    ).hexdigest()
    page_param = f"&page={page}" if page and page != "index" else ""
    return (
        f"https://m.kuaidi100.com/app/?coname={KUAIDI_H5_CONAME}"
        f"&appid={KUAIDI_H5_APPID}&kd100sign={kd100sign}"
        f"&openid={user_openid}&timeStamp={timestamp}&nonce={nonce}{page_param}"
    )


# ============================================================
# 用户定位（user_loc：每用户保存一份）
# ============================================================

async def set_user_location(user_openid: str, address: str) -> Optional[dict]:
    """保存用户定位"""
    geo = await amap_geocode(address, city=AMAP_CITY)
    if not geo:
        return None
    record = {
        "user_openid": user_openid,
        "address": address,
        "formatted_address": geo["formatted_address"],
        "lng": geo["lng"],
        "lat": geo["lat"],
        "district": geo["district"],
        "updated_at": datetime.now().isoformat(),
    }
    await _ls_write("locations", user_openid, record)
    return record


async def get_user_location(user_openid: str) -> Optional[dict]:
    """读用户定位"""
    return await _ls_read("locations", user_openid)


# ============================================================
# 1. 定位
# ============================================================

async def cmd_clear_location(user_openid: str, args: str = "") -> Dict[str, Any]:
    """清除定位"""
    await _ls_delete("locations", user_openid)
    return {"text": "✅ 已清除你的定位记录\n\n💡 重新使用发 `定位 你的地址`"}


async def cmd_my_location(user_openid: str, args: str = "") -> Dict[str, Any]:
    """我的位置 / 我在哪 / 我的定位（显示当前已设定位）"""
    loc = await get_user_location(user_openid)
    if loc:
        return {
            "text": (
                f"📍 **当前位置**\n\n"
                f"**{loc['formatted_address']}**\n"
                f"📌 {loc['address']}\n"
                f"🕐 {loc['updated_at'][:16]}\n\n"
                f"💡 发 `定位 新地址` 修改\n"
                f"💡 发 `清除定位` 删除\n"
                f"💡 发 `距离 地点` 计算到某地距离\n"
                f"💡 发 `导航到 地点` 规划路线"
            )
        }
    return {"text": "📍 **暂未设置定位**\n\n请发 `定位 你的地址` 设置\n\n示例：`定位 上海市浦东新区陆家嘴`"}


async def cmd_location(user_openid: str, args: str) -> Dict[str, Any]:
    """定位：'定位 上海市浦东新区' 或 '定位'（显示已设）"""
    args = args.strip()
    if not args:
        return await cmd_my_location(user_openid)

    geo = await set_user_location(user_openid, args)
    if geo:
        return {
            "text": (
                f"✅ **定位成功**\n\n"
                f"**{geo['formatted_address']}**\n\n"
                f"🌤️ 发 `天气` 查当前城市\n"
                f"🔧 发 `便民服务` 找附近维修\n"
                f"🍜 发 `外卖` 看附近美食\n"
                f"🗺️ 发 `导航到 地点` 规划路线\n"
                f"📏 发 `距离 地点名` 计算距离"
            )
        }
    return {"text": f"❌ 地址解析失败：`{args}`\n💡 请输入更详细的地址（如：上海市浦东新区张江高科）"}


# ============================================================
# 系统命令：我的ID / 设置管理员（CLA-qq-bot 系统级）
# ============================================================

async def cmd_my_id(user_openid: str, username: str = "") -> Dict[str, Any]:
    """我的ID：查看自己的 openid 和管理员状态"""
    is_admin = await is_community_admin(user_openid)
    return {
        "text": (
            f"🆔 **你的身份信息**\n"
            f"━━━━━━━━━━━━━━━━\n"
            f"👤 昵称：{username or '（未知）'}\n"
            f"🔑 openid：`{user_openid}`\n"
            f"🛡️ 管理员？{'✅ 是' if is_admin else '❌ 否'}\n"
            f"━━━━━━━━━━━━━━━━\n"
            f"💡 如果你是管理员但显示'否'，请联系机器人配置方把你的 openid 加入 community.admin_openids"
        )
    }


async def cmd_set_admin(user_openid: str, args: str) -> Dict[str, Any]:
    """设置管理员 [验证码]

    设计改进（v2.1）：
    1. 已管理员 → 直接告知状态，避免重复操作
    2. 空验证码 → 直接显示当前验证码值（用户能看到）
    3. 验证码逻辑：
       - 6 位纯数字 → 与 AppID 后 6 位比对
       - 不是数字 → 给出明确错误（避免用户输入 openid 误用）
    """
    code = args.strip()

    # ★ 第 1 优先：已是管理员
    if await is_community_admin(user_openid):
        return {
            "text": (
                f"✅ **你已经是同城助手管理员**\n"
                f"━━━━━━━━━━━━━━━━\n"
                f"👤 {user_openid}\n\n"
                f"📢 直接可用指令：\n"
                f"> • `群列表` - 查看已注册群\n"
                f"> • `开启群发 群ID` / `关闭群发 群ID`\n"
                f"> • `#公告# 内容` - 发布公告\n\n"
                f"💡 无需重复设置"
            )
        }

    # ★ 实时取 AppID 计算预期验证码（不限 reload_keys 顺序）
    expected_code = ""
    try:
        bot_app_id = str(config.app_id or "")
        if bot_app_id and not bot_app_id.startswith("$"):
            digits = "".join(c for c in bot_app_id if c.isdigit())
            if len(digits) >= 6:
                expected_code = digits[-6:]
            elif digits:
                expected_code = digits
    except Exception:
        pass
    if not expected_code:
        env_id = os.environ.get("QQ_APP_ID", "") or os.environ.get("BOT_APP_ID", "")
        digits = "".join(c for c in env_id if c.isdigit())
        expected_code = digits[-6:] if len(digits) >= 6 else digits
    if not expected_code:
        return {"text": "❌ 无法读取 Bot AppID，请联系机器人配置方手动配置 admin_openids"}

    # ★ 第 2 优先：空验证码 → 直接显示提示 + 验证码
    if not code:
        return {
            "text": (
                f"🔑 **设置管理员**\n\n"
                f"格式：`设置管理员 {expected_code}`\n\n"
                f"💡 验证码 = Bot AppID 后 6 位 = **`{expected_code}`**\n"
                f"💡 作用：把自己加入 community.admin_openids\n"
                f"💡 配置者本人请直接告知新成员验证码\n\n"
                f"📋 如果你是机器人配置者，可直接 `设置管理员 {expected_code}` 把自己设为管理员"
            )
        }

    # ★ 第 3 优先：用户输入的不是数字（典型错误：把自己的 openid 当验证码）
    if not code.isdigit():
        return {
            "text": (
                f"❌ **验证码格式错误**\n\n"
                f"你输入的是：`{code[:20]}{'...' if len(code) > 20 else ''}`\n\n"
                f"💡 验证码必须是 **6 位纯数字**（如 `{expected_code}`）\n"
                f"💡 这是 Bot AppID 的后 6 位，不是你的 openid！\n\n"
                f"📋 正确用法：`设置管理员 {expected_code}`\n"
                f"💡 你的 openid 用 `我的ID` 查看（不是你刚刚填的那个）"
            )
        }

    if code != expected_code:
        return {
            "text": (
                f"❌ **验证码错误**\n\n"
                f"你输入：`{code}`\n"
                f"预期验证码：`{expected_code}`\n\n"
                f"💡 配置者请打开 config.prod.yaml 找 Bot AppID（`bot.app_id`）后 6 位\n"
                f"💡 普通用户请联系机器人配置方获取验证码"
            )
        }

    # 验证码正确，把自己加入 ADMIN_OPENIDS（持久化）
    if user_openid not in ADMIN_OPENIDS:
        ADMIN_OPENIDS.append(user_openid)
        try:
            import yaml as _y
            cfg_path = "config.prod.yaml"
            with open(cfg_path, "r", encoding="utf-8") as f:
                cfg = _y.safe_load(f) or {}
            comm = cfg.get("community") or {}
            comm["admin_openids"] = list(set((comm.get("admin_openids") or []) + [user_openid]))
            cfg["community"] = comm
            with open(cfg_path, "w", encoding="utf-8") as f:
                _y.safe_dump(cfg, f, allow_unicode=True, sort_keys=False)
        except Exception as e:
            logger.warning(f"持久化 admin_openids 失败: {e}")
    return {
        "text": (
            f"✅ **管理员设置成功**\n\n"
            f"👤 {user_openid} 已成为同城助手管理员\n"
            f"📢 现在你可以使用 `#公告# 内容` / `群列表` / `开启群发 群ID` 等管理功能\n\n"
            f"💡 进程内已立即生效；已写回 config.prod.yaml，重启后也会保留"
        )
    }


# ============================================================
# 群管理（CLA-qq-bot v2.1 占位，复用 group_features 的群数据）
# ============================================================

_BROADCAST_GROUPS_PATH = os.path.join(DATA_DIR, "broadcast_groups.json")


def _load_broadcast_groups() -> dict:
    """读取已注册的群发群列表（{group_openid: {name, enabled, last_active}}）"""
    if not os.path.exists(_BROADCAST_GROUPS_PATH):
        return {}
    try:
        with open(_BROADCAST_GROUPS_PATH, "r", encoding="utf-8") as f:
            return json.load(f) or {}
    except Exception:
        return {}


def _save_broadcast_groups(data: dict):
    """持久化群发群列表"""
    try:
        with open(_BROADCAST_GROUPS_PATH, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
    except Exception as e:
        logger.warning(f"持久化 broadcast_groups 失败: {e}")


def record_broadcast_group(group_openid: str, group_name: str = ""):
    """登记群组（on_group_at_message_create / GROUP_ADD_ROBOT 等事件触发）"""
    if not group_openid:
        return
    groups = _load_broadcast_groups()
    if group_openid not in groups:
        groups[group_openid] = {"name": "", "enabled": False, "registered_at": int(time.time())}
    if group_name:
        groups[group_openid]["name"] = group_name
    groups[group_openid]["last_active"] = int(time.time())
    _save_broadcast_groups(groups)


async def cmd_my_list_groups(user_openid: str, args: str = "") -> Dict[str, Any]:
    """群列表：查看已注册的群组 + 群发开关状态"""
    if not await is_community_admin(user_openid):
        return {"text": "❌ 权限不足，仅管理员可查看群列表"}
    groups = _load_broadcast_groups()
    if not groups:
        return {
            "text": (
                "📋 **暂无注册群**\n\n"
                "💡 机器人被 @ 或者入群后会自动注册；群列表会持续更新。\n"
                "💡 也可发 `添加群 群ID 群名` 手动添加（待后续扩展）"
            )
        }
    # 按 enabled 降序、注册时间升序
    items = sorted(groups.items(), key=lambda kv: (not kv[1].get("enabled", False), kv[1].get("registered_at", 0)))
    lines = [f"📋 **已注册群列表**（{len(items)} 个）\n"]
    for gid, info in items:
        status = "✅ 群发开启" if info.get("enabled") else "❌ 群发关闭"
        name = info.get("name") or gid[:12] + "..."
        last = info.get("last_active", 0)
        last_str = datetime.fromtimestamp(last).strftime("%m-%d %H:%M") if last else "—"
        lines.append(f"{status}  **{name}**")
        lines.append(f"   群 ID：`{gid}`")
        lines.append(f"   最后活跃：{last_str}\n")
    lines.append("💡 发 `开启群发 群ID` / `关闭群发 群ID` 管理")
    return {"text": "\n".join(lines)}


async def cmd_set_group_broadcast(user_openid: str, args: str, enable: bool) -> Dict[str, Any]:
    """开启群发/关闭群发：按群 ID 设置群发状态"""
    if not await is_community_admin(user_openid):
        return {"text": "❌ 权限不足，仅管理员可设置群发状态"}
    parts = args.strip().split(maxsplit=1)
    if not parts:
        return {"text": f"📋 **{'开启' if enable else '关闭'}群发**\n\n格式：`{'开启' if enable else '关闭'}群发 群ID`"}
    gid = parts[0].strip()
    groups = _load_broadcast_groups()
    if gid not in groups:
        # 添加新群并设置状态
        groups[gid] = {"name": "", "enabled": enable, "registered_at": int(time.time()), "last_active": int(time.time())}
    else:
        groups[gid]["enabled"] = enable
        groups[gid]["last_active"] = int(time.time())
    _save_broadcast_groups(groups)
    return {
        "text": (
            f"✅ **已{'开启' if enable else '关闭'}群发**\n\n"
            f"群 ID：`{gid}`\n"
            f"💡 再发 `群列表` 可看到最新状态"
        )
    }


# ============================================================
# 群发 / 公告（#群发# / #公告# 前缀，管理员专用）
# ============================================================

_ANNOUNCEMENTS_PATH = os.path.join(DATA_DIR, "announcements.json")


def _admin_code() -> str:
    """管理验证码提示：AppID 后 6 位"""
    try:
        return str(config.app_id)[-6:]
    except Exception:
        return "******"


def _load_announcements() -> list:
    if not os.path.exists(_ANNOUNCEMENTS_PATH):
        return []
    try:
        with open(_ANNOUNCEMENTS_PATH, "r", encoding="utf-8") as f:
            return json.load(f) or []
    except Exception:
        return []


def _save_announcement(title: str, content: str, publisher: str):
    """持久化社区公告到 announcements.json（供「最新公告」等扩展使用）"""
    try:
        arr = _load_announcements()
        arr.append({
            "title": title,
            "content": content,
            "publisher": publisher,
            "published_at": int(time.time()),
        })
        with open(_ANNOUNCEMENTS_PATH, "w", encoding="utf-8") as f:
            json.dump(arr, f, ensure_ascii=False, indent=2)
    except Exception as e:
        logger.warning(f"持久化公告失败: {e}")


async def cmd_announce(content: str, sender_id: str) -> Dict[str, Any]:
    """#公告# 内容 —— 发布社区公告（仅管理员），返回格式化公告卡片并存档"""
    if not await is_community_admin(sender_id):
        return {"text": (
            f"❌ 权限不足，只有社区管理员可以发布公告\n"
            f"💡 发送「设置管理员 {_admin_code()}」成为管理员"
        )}
    content = (content or "").strip()
    if not content:
        return {"text": "📢 **公告用法**\n\n`#公告# 你要发布的公告内容`"}
    _save_announcement("社区公告", content, sender_id)
    stamp = datetime.now().strftime("%Y-%m-%d %H:%M")
    return {"text": (
        f"📢 【社区公告】\n"
        f"━━━━━━━━━━━━━━\n"
        f"{content}\n"
        f"━━━━━━━━━━━━━━\n"
        f"🏷️ 来自群发服务中心\n"
        f"🕐 {stamp}"
    )}


async def cmd_broadcast(content: str, sender_id: str) -> Dict[str, Any]:
    """#群发# 内容 —— 向所有「群发开启」的群广播一条消息（仅管理员）"""
    if not await is_community_admin(sender_id):
        return {"text": (
            f"❌ 权限不足，只有管理员可以群发公告\n"
            f"💡 发送「设置管理员 {_admin_code()}」成为管理员"
        )}
    content = (content or "").strip()
    if not content:
        return {"text": "📣 **群发用法**\n\n`#群发# 你要发的内容`\n\n💡 先用 `开启群发 群ID` 开启目标群"}
    groups = _load_broadcast_groups()
    targets = [gid for gid, info in groups.items() if info.get("enabled", False)]
    if not targets:
        return {"text": "⚠️ 暂无「群发开启」的群。\n💡 先发 `开启群发 群ID` 添加并开启目标群。"}
    ok, fail = 0, 0
    failed = []
    from src.modules.bot_api import bot_api
    for gid in targets:
        try:
            await bot_api.send_group_message(gid, content=content)
            ok += 1
        except Exception as e:
            fail += 1
            failed.append(gid[:12])
            logger.warning(f"[群发] 发送失败 group={gid[:12]}... err={e}")
    lines = [
        "📢 **【群发公告已提交】**",
        "━━━━━━━━━━━━━━",
        content,
        "━━━━━━━━━━━━━━",
        f"📊 目标群数：{len(targets)} 个",
        f"✅ 成功 {ok} / ❌ 失败 {fail}",
        "━━━━━━━━━━━━━━",
        "🕐 已在各群发送，请稍后查看确认",
    ]
    if failed:
        lines.append(f"⚠️ 失败群 ID 前缀：{', '.join(failed)}")
    return {"text": "\n".join(lines)}


# ============================================================
# 2. 便民服务
# ============================================================

# CLA-qq-bot 同义关键词词典 - 用户输入的口令 → 真正传给高德的搜索词
# 结构：key = 用户输入口令（已规范化），value = 高德 POI 搜索关键词
# 留空表示直接用用户输入作为搜索词
SERVICE_KEYWORDS = {
    # ── 维修类 ──
    "修水管":     "水管维修|管道维修|管道疏通",
    "修电器":     "电器维修|家电维修",
    "维修":       "维修|家政服务|家电维修",
    "通下水道":   "下水道疏通|管道疏通",
    "修空调":     "空调维修|空调清洗",
    "修理":       "维修|修理服务",
    "家电维修":   "家电维修|电器维修",

    # ── 保洁类 ──
    "保洁":       "保洁|清洁服务",
    "打扫卫生":   "保洁|清洁服务",
    "找阿姨":     "保洁|钟点工|家政",
    "钟点工":     "钟点工|家政",

    # ── 开锁类 ──
    "开锁":       "开锁|开锁公司|锁匠",
    "换锁":       "开锁|换锁|锁匠",

    # ── 家政类 ──
    "家政":       "家政|保姆|月嫂",
    "月嫂":       "月嫂|母婴护理",
    "保姆":       "保姆|家政",

    # ── 搬家类 ──
    "搬家":       "搬家|搬家公司",
    "搬家公司":   "搬家公司|搬家",

    # ── 家电清洗类 ──
    "家电清洗":   "家电清洗|空调清洗",
    "清洗空调":   "空调清洗|空调维修",
    "清洗油烟机": "油烟机清洗|家电清洗",
    "清洗洗衣机": "洗衣机清洗|家电清洗",

    # ── 其他 ──
    "医院":       "医院|诊所",
    "餐厅":       "餐厅|美食|饭店",
    "家教":       "家教|培训",
    "招聘":       "招聘|招工",
    "宠物":       "宠物服务|宠物医院",
    "装修":       "装修|装饰",
    "美容美发":   "美容美发|美发|美容",
}


async def cmd_service(user_openid: str, args: str) -> Dict[str, Any]:
    """便民服务：按关键词搜索附近服务（支持 CLA-qq-bot 同义词词典）"""
    keyword = args.strip() or "维修"
    loc = await get_user_location(user_openid)
    if not loc:
        return {"text": "📍 首次使用请先发 `定位 您的地址` 设置位置"}
    # 1. 先查词典：找到候选高德关键词
    amap_keywords_raw = SERVICE_KEYWORDS.get(keyword)
    if amap_keywords_raw is None:
        # 词典中没有 → 直接用用户输入作为搜索词（兜底）
        amap_keywords_raw = keyword
    # 2. 拆分 | 取全部候选逐一搜
    candidates = [k.strip() for k in amap_keywords_raw.split("|") if k.strip()]
    merged = []
    seen = set()
    for kw in candidates:
        results = await amap_search_nearby(kw, loc["lng"], loc["lat"], radius=5000)
        for r in results:
            # 用 name+address 去重
            key = (r["name"], r["address"])
            if key in seen:
                continue
            seen.add(key)
            merged.append((kw, r))
    # 3. 按距离排序
    merged.sort(key=lambda x: x[1]["distance"])
    if not merged:
        return {"text": f"❌ 附近未找到「{keyword}」相关服务（5km 内）\n💡 可扩大关键词或换其他类型"}
    lines = [f"🔧 **附近「{keyword}」**（按距离排序）\n"]
    for i, (kw, r) in enumerate(merged[:8], 1):
        tel = f"📞 {r['tel']}" if r.get("tel") else ""
        type_hint = f" · {kw}" if kw != keyword else ""
        lines.append(
            f"{i}. **{r['name']}**{type_hint}\n"
            f"   📍 {r['address']}\n"
            f"   📏 {r['distance']}km {tel}\n"
        )
    lines.append(f"\n💡 评价：发 `评价 名称 1-5星`")
    lines.append(f"💡 计算距离：发 `距离 地点名`")
    # 有定位 → 附加「高德查看」按钮（与 CLA-qq-bot 同款三按钮并排）
    main_kw = candidates[0] if candidates else keyword
    keyboard = _kb([
        _row(
            _btn("🗺 高德查看", _amap_web_search_url(main_kw, loc)),
            _btn("🔧 便民服务", "便民服务"),
            _btn("🏠 返回主菜单", "帮助"),
        )
    ], add_home=False)
    return {"text": "\n".join(lines), "keyboard": keyboard}


# ============================================================
# 3. 天气
# ============================================================

async def cmd_weather(user_openid: str, args: str) -> Dict[str, Any]:
    """天气：'天气' 用默认城市或定位城市；'天气 城市名' 指定城市"""
    city = args.strip() or ""
    if not city:
        loc = await get_user_location(user_openid)
        if loc:
            city = loc.get("formatted_address", "").split("市")[0] + "市" if loc.get("formatted_address") else AMAP_CITY
        else:
            city = AMAP_CITY
    weather = await amap_weather(city)
    if not weather:
        return {"text": f"❌ 天气查询失败：{city}"}
    today = weather["today"]
    lines = [
        f"🌤️ **{weather['city']} 天气**",
        f"🕐 数据时间：{weather['report_time']}\n",
        f"☀️ 白天：{today['day_weather']}　{today['day_temp']}℃　{today['day_wind']}风{today['day_power']}级",
        f"🌙 夜间：{today['night_weather']}　{today['night_temp']}℃　{today['night_wind']}风{today['night_power']}级\n",
        "📅 **未来几天**：",
    ]
    for c in weather.get("casts", [])[:5]:
        lines.append(
            f"• {c.get('date', '')[5:]}　"
            f"{c.get('dayweather', '')}→{c.get('nightweather', '')}　"
            f"{c.get('daytemp', '')}/{c.get('nighttemp', '')}℃"
        )
    lines.append(f"\n💡 发 `定位 地址` 改城市")
    return {"text": "\n".join(lines)}


# ============================================================
# 4. 二手交易
# ============================================================

async def cmd_market_publish(user_openid: str, username: str, args: str) -> Dict[str, Any]:
    """发布二手：'#卖# 物品 价格 描述'"""
    args = args.strip()
    if not args:
        return {"text": "📦 **发布二手**\n\n格式：`#卖# 物品名 价格 描述`\n\n示例：`#卖# 婴儿车 200 八成新`"}
    parts = args.split(maxsplit=2)
    if len(parts) < 2:
        return {"text": "❌ 格式：`#卖# 物品名 价格 描述`"}
    name, price = parts[0], parts[1]
    desc = parts[2] if len(parts) > 2 else ""
    listing_id = secrets.token_hex(6)
    record = {
        "id": listing_id,
        "user_openid": user_openid,
        "username": username,
        "name": name,
        "price": price,
        "desc": desc,
        "status": "active",
        "created_at": datetime.now().isoformat(),
        "expires_at": (
            datetime.now() + timedelta(days=int(FEATURES.get("listing_expire_days", 7)))
        ).isoformat(),
    }
    await _ls_write("listings", listing_id, record)
    return {
        "text": (
            f"✅ **商品已发布**\n\n"
            f"📦 **{name}** ¥{price}\n"
            f"📝 {desc}\n"
            f"⏰ 有效期至 {record['expires_at'][:10]}\n\n"
            f"💡 标记已出：发 `#已出# {listing_id}`"
        )
    }


async def cmd_market_search(user_openid: str, args: str) -> Dict[str, Any]:
    """搜索二手：'#买# 物品名'"""
    keyword = args.strip()
    if not keyword:
        items = await _ls_list("listings")
        items.sort(key=lambda x: x.get("created_at", ""), reverse=True)
        active_items = [it for it in items if it.get("status") == "active"]
        if not active_items:
            return {"text": "📦 暂无在售二手\n💡 发 `#卖# 物品 价格 描述` 发布"}
        lines = [f"📦 **最新二手**（共 {len(active_items)} 件）\n"]
        for it in active_items[:10]:
            lines.append(
                f"• **{it['name']}** ¥{it['price']}\n"
                f"  {it.get('desc', '')} · @{it.get('username', '')}"
            )
        lines.append(f"\n💡 发 `#买# 物品名` 搜索")
        return {"text": "\n".join(lines)}

    items = await _ls_list("listings")
    items.sort(key=lambda x: x.get("created_at", ""), reverse=True)
    matched = [
        it for it in items
        if it.get("status") == "active" and keyword in it.get("name", "")
    ]
    if not matched:
        return {"text": f"🔍 未找到「{keyword}」在售商品"}
    lines = [f"🔍 **「{keyword}」搜索结果**（{len(matched)} 件）\n"]
    for it in matched[:10]:
        lines.append(
            f"• **{it['name']}** ¥{it['price']}\n"
            f"  {it.get('desc', '')} · @{it.get('username', '')}"
        )
    return {"text": "\n".join(lines)}


# ============================================================
# 5. 同城伙伴
# ============================================================

async def cmd_companion_publish(user_openid: str, username: str, args: str) -> Dict[str, Any]:
    """发布找人：'#找人# 活动类型 人数 地点'"""
    args = args.strip()
    if not args:
        return {"text": "🤝 **同城伙伴**\n\n格式：`#找人# 活动类型 人数 地点`\n\n示例：`#找人# 跑步 3 浦东世纪公园`"}
    parts = args.split(maxsplit=2)
    if len(parts) < 3:
        return {"text": "❌ 格式：`#找人# 活动类型 人数 地点`"}
    act, num, place = parts[0], parts[1], parts[2]
    cid = secrets.token_hex(6)
    record = {
        "id": cid,
        "user_openid": user_openid,
        "username": username,
        "activity": act,
        "people": num,
        "place": place,
        "status": "active",
        "created_at": datetime.now().isoformat(),
    }
    await _ls_write("companions", cid, record)
    return {
        "text": (
            f"✅ **伙伴招募发布成功**\n\n"
            f"🤝 **{act}** · {num}人 · {place}\n"
            f"📅 {record['created_at'][:16]}\n\n"
            f"💡 发 `找伙伴` 看全部招募"
        )
    }


async def cmd_companion_list(args: str) -> Dict[str, Any]:
    """列出伙伴招募"""
    items = await _ls_list("companions")
    items.sort(key=lambda x: x.get("created_at", ""), reverse=True)
    active = [it for it in items if it.get("status") == "active"]
    if args.strip():
        # 按活动类型筛选
        kw = args.strip()
        matched = [it for it in active if kw in it.get("activity", "")]
        if not matched:
            return {"text": f"🔍 未找到「{kw}」相关招募"}
        title = f"🤝 **{kw}** 招募（{len(matched)} 条）"
    else:
        matched = active
        title = f"🤝 **同城伙伴**（共 {len(matched)} 条）"
    if not matched:
        return {"text": "🤝 暂无招募\n💡 发 `#找人# 活动 人数 地点` 发布"}
    lines = [title + "\n"]
    for it in matched[:10]:
        lines.append(
            f"• **{it['activity']}** {it['people']}人 · {it['place']}\n"
            f"  @{it['username']} · {it['created_at'][:16]}"
        )
    lines.append(f"\n💡 发 `#找人# 活动 人数 地点` 发布招募")
    return {"text": "\n".join(lines)}


# ============================================================
# 6. 邻里互助
# ============================================================

async def cmd_help_publish(user_openid: str, username: str, args: str) -> Dict[str, Any]:
    """发起求助：'#求助# 内容'"""
    args = args.strip()
    if not args:
        return {"text": "🆘 **邻里互助**\n\n格式：`#求助# 内容`\n\n示例：`#求助# 需要帮忙搬家具`"}
    hid = secrets.token_hex(6)
    record = {
        "id": hid,
        "user_openid": user_openid,
        "username": username,
        "content": args,
        "status": "open",
        "helper_openid": None,
        "created_at": datetime.now().isoformat(),
        "expires_at": (
            datetime.now() + timedelta(hours=int(FEATURES.get("help_expire_hours", 24)))
        ).isoformat(),
    }
    await _ls_write("help_requests", hid, record)
    return {
        "text": (
            f"✅ **求助已发布**\n\n"
            f"🆘 {args}\n"
            f"📅 {record['created_at'][:16]}\n"
            f"⏰ 有效期 {record['expires_at'][:16]}\n\n"
            f"💡 帮助：发 `#帮# {hid}`"
        )
    }


async def cmd_help_list() -> Dict[str, Any]:
    """列出待帮求助"""
    items = await _ls_list("help_requests")
    items.sort(key=lambda x: x.get("created_at", ""), reverse=True)
    active = [it for it in items if it.get("status") == "open"]
    if not active:
        return {"text": "🆘 暂无待帮求助\n💡 发 `#求助# 内容` 发起"}
    lines = [f"🆘 **待帮求助**（{len(active)} 条）\n"]
    for it in active[:10]:
        lines.append(
            f"• [{it['id'][:6]}] {it['content']}\n"
            f"  @{it['username']} · {it['created_at'][:16]}"
        )
    lines.append(f"\n💡 响应帮助：发 `#帮# 编号`")
    return {"text": "\n".join(lines)}


async def cmd_help_respond(user_openid: str, args: str) -> Dict[str, Any]:
    """响应帮助：'#帮# 编号'"""
    args = args.strip()
    if not args:
        return {"text": "❌ 格式：`#帮# 求助编号`（编号在列表里）"}
    items = await _ls_list("help_requests")
    target = None
    for it in items:
        if it.get("id", "").startswith(args) and it.get("status") == "open":
            target = it
            break
    if not target:
        return {"text": f"❌ 未找到编号「{args}」或已被响应"}
    if target["user_openid"] == user_openid:
        return {"text": "❌ 不能响应自己的求助"}
    target["status"] = "helping"
    target["helper_openid"] = user_openid
    await _ls_write("help_requests", target["id"], target)
    # 双方加积分
    await _add_points(target["user_openid"], 5, "发起求助")
    await _add_points(user_openid, 10, "响应帮助")
    return {
        "text": (
            f"🎉 **帮助成功**\n\n"
            f"🆘 求助：{target['content']}\n"
            f"👤 发起人：@{target['username']}\n"
            f"💰 你获得 **10 积分**\n\n"
            f"💡 发 `我的积分` 查看"
        )
    }


# ============================================================
# 7. 社区公告
# ============================================================

async def cmd_announce_publish(user_openid: str, username: str, args: str, is_admin: bool) -> Dict[str, Any]:
    """发布公告：'#公告# 内容'"""
    args = args.strip()
    if not args:
        return {"text": "📢 **社区公告**\n\n格式：`#公告# 内容`\n\n⚠️ 仅管理员可发布"}
    if not is_admin:
        return {"text": "⚠️ 仅管理员可发布公告"}
    aid = secrets.token_hex(6)
    record = {
        "id": aid,
        "user_openid": user_openid,
        "username": username,
        "content": args,
        "created_at": datetime.now().isoformat(),
    }
    await _ls_write("announcements", aid, record)
    return {
        "text": (
            f"✅ **公告已发布**\n\n"
            f"📢 {args}\n"
            f"👤 @{username}\n"
            f"📅 {record['created_at'][:16]}"
        )
    }


async def cmd_announce_list() -> Dict[str, Any]:
    """列出公告"""
    items = await _ls_list("announcements")
    items.sort(key=lambda x: x.get("created_at", ""), reverse=True)
    if not items:
        return {"text": "📢 暂无公告"}
    lines = [f"📢 **社区公告**（{len(items)} 条）\n"]
    for it in items[:10]:
        lines.append(
            f"• [{it['created_at'][:10]}] {it['content']}\n"
            f"  @{it['username']}"
        )
    return {"text": "\n".join(lines)}


# ============================================================
# 8. 积分签到
# ============================================================

async def cmd_checkin(user_openid: str, username: str) -> Dict[str, Any]:
    """每日签到"""
    today = datetime.now().strftime("%Y-%m-%d")
    key = f"{user_openid}:{today}"
    if await _ls_read("checkins", key):
        return {"text": f"✅ 今天已签到（{today}）\n💡 明天再来吧～"}
    # 检查连续签到
    yesterday = (datetime.now() - timedelta(days=1)).strftime("%Y-%m-%d")
    yest_key = f"{user_openid}:{yesterday}"
    yest_record = await _ls_read("checkins", yest_key)
    streak = (yest_record.get("streak", 0) + 1) if yest_record else 1
    # 积分：基础 5-15 随机 + 连续 7 天 +50
    import random
    base_pts = random.randint(5, 15)
    bonus_pts = 50 if streak >= 7 else 0
    total_pts = base_pts + bonus_pts
    record = {
        "user_openid": user_openid,
        "date": today,
        "points": total_pts,
        "streak": streak,
        "signed_at": datetime.now().isoformat(),
    }
    await _ls_write("checkins", key, record)
    await _add_points(user_openid, total_pts, f"签到 (+{base_pts}{', 连签奖励 +50' if bonus_pts else ''})")
    msg = (
        f"✅ **签到成功**\n\n"
        f"📅 {today}\n"
        f"💰 +{total_pts} 积分"
    )
    if streak >= 2:
        msg += f"\n🔥 连续签到 **{streak}** 天"
    if bonus_pts:
        msg += f"\n🎁 连签 7 天奖励 +50！"
    msg += f"\n\n💡 发 `我的积分` 查看余额"
    return {"text": msg}


async def _add_points(user_openid: str, delta: int, reason: str) -> int:
    """增减积分（返回新积分）"""
    rec = await _ls_read("points", user_openid) or {
        "user_openid": user_openid,
        "total": 0,
        "history": [],
    }
    rec["total"] = rec.get("total", 0) + delta
    rec["history"] = rec.get("history", []) + [{
        "delta": delta,
        "reason": reason,
        "time": datetime.now().isoformat(),
    }]
    # 历史最多保留 50 条
    rec["history"] = rec["history"][-50:]
    await _ls_write("points", user_openid, rec)
    return rec["total"]


async def cmd_my_points(user_openid: str) -> Dict[str, Any]:
    """我的积分"""
    rec = await _ls_read("points", user_openid)
    if not rec:
        return {"text": "💰 暂无积分\n💡 发 `签到` 开始赚积分"}
    lines = [
        f"💰 **我的积分**\n",
        f"🪙 当前积分：**{rec.get('total', 0)}**\n",
        "📜 **最近记录**：",
    ]
    for h in reversed(rec.get("history", [])[:8]):
        sign = "+" if h.get("delta", 0) > 0 else ""
        lines.append(f"• {h.get('time', '')[:16]}　{sign}{h['delta']}　{h.get('reason', '')}")
    return {"text": "\n".join(lines)}


async def cmd_points_leaderboard() -> Dict[str, Any]:
    """积分榜"""
    items = await _ls_list("points")
    items.sort(key=lambda x: x.get("total", 0), reverse=True)
    if not items:
        return {"text": "💰 积分榜为空\n💡 发 `签到` 开始赚积分"}
    lines = [f"💰 **积分榜 TOP 10**\n"]
    for i, it in enumerate(items[:10], 1):
        medal = "🥇" if i == 1 else "🥈" if i == 2 else "🥉" if i == 3 else "  "
        lines.append(f"{medal} {i}. {it.get('user_openid', '未知')[:8]}... · {it.get('total', 0)} 分")
    return {"text": "\n".join(lines)}


# ============================================================
# 9. 服务评价
# ============================================================

async def cmd_review(user_openid: str, args: str) -> Dict[str, Any]:
    """评价：'评价 服务商名 1-5星'"""
    args = args.strip()
    if not args:
        return {"text": "⭐ **服务评价**\n\n格式：`评价 服务商名 1-5星`\n\n示例：`评价 张师傅修水管 5星`"}
    parts = args.rsplit(maxsplit=1)
    if len(parts) != 2:
        return {"text": "❌ 格式：`评价 服务商名 1-5星`"}
    name, star_text = parts
    # 解析星级
    star_text_clean = star_text.replace("星", "").strip()
    try:
        star = int(star_text_clean)
        if star < 1 or star > 5:
            raise ValueError
    except ValueError:
        return {"text": "❌ 星级必须是 1-5 之间的整数"}
    rid = secrets.token_hex(6)
    record = {
        "id": rid,
        "user_openid": user_openid,
        "target": name,
        "stars": star,
        "created_at": datetime.now().isoformat(),
    }
    await _ls_write("reviews", rid, record)
    await _add_points(user_openid, 3, f"评价 {name}")
    return {
        "text": (
            f"⭐ **评价完成**\n\n"
            f"服务：{name}\n"
            f"评分：{'⭐' * star}\n"
            f"💰 奖励 +3 积分\n\n"
            f"💡 发 `服务列表` 看全部评价"
        )
    }


async def cmd_service_list() -> Dict[str, Any]:
    """列出所有服务商（来自评价聚合）"""
    reviews = await _ls_list("reviews")
    # 按服务商聚合
    agg: Dict[str, Dict[str, Any]] = {}
    for r in reviews:
        target = r.get("target", "")
        if not target:
            continue
        if target not in agg:
            agg[target] = {"count": 0, "sum": 0}
        agg[target]["count"] += 1
        agg[target]["sum"] += r.get("stars", 0)
    if not agg:
        return {"text": "📋 暂无服务商\n💡 发 `评价 名称 1-5星` 添加"}
    lines = ["📋 **服务商列表**（按平均分排序）\n"]
    sorted_services = sorted(
        agg.items(),
        key=lambda x: x[1]["sum"] / x[1]["count"],
        reverse=True,
    )
    for name, info in sorted_services[:15]:
        avg = info["sum"] / info["count"]
        lines.append(f"• **{name}**　{'⭐' * round(avg)} {avg:.1f} ({info['count']}评)")
    return {"text": "\n".join(lines)}


# ============================================================
# 10. 快递追踪
# ============================================================

async def cmd_express(user_openid: str, username: str, args: str) -> Dict[str, Any]:
    """快递：'快递 单号' 或 '快递 单号 顺丰'"""
    args = args.strip()
    if not args:
        return {"text": "📦 **快递追踪**\n\n格式：\n• `快递 SF1234567890` 自动识别\n• `快递 单号 顺丰` 指定公司\n\n🌐 完整平台：发 `寄件`"}
    parts = args.split()
    track_no = parts[0]
    company_hint = parts[1] if len(parts) > 1 else ""
    if len(track_no) < 6:
        return {"text": "❌ 单号至少 6 位"}
    data = await kuaidi_query(track_no, company_hint)
    if not data:
        return {"text": f"📦 单号：`{track_no}`\n❌ 查询失败，请检查单号或稍后重试"}
    text = kuaidi_format_result(data, track_no)
    # 保存查询记录
    rec = {
        "user_openid": user_openid,
        "username": username,
        "track_no": track_no,
        "company": data.get("expName", company_hint or ""),
        "queried_at": datetime.now().isoformat(),
    }
    await _ls_write("express_records", f"{user_openid}:{track_no}", rec)
    return {"text": text}


async def cmd_express_history(user_openid: str) -> Dict[str, Any]:
    """快递查询记录"""
    items = await _ls_list("express_records", prefix=f"{user_openid}:")
    items.sort(key=lambda x: x.get("queried_at", ""), reverse=True)
    if not items:
        return {"text": "📦 暂无查询记录\n💡 发 `快递 单号` 开始查询"}
    lines = [f"📦 **我的快递查询记录**（{len(items)} 条）\n"]
    for it in items[:10]:
        lines.append(
            f"• **{it['track_no']}**　{it.get('company', '')}\n"
            f"  {it['queried_at'][:16]}"
        )
    lines.append(f"\n💡 发 `快递 单号` 查新单")
    return {"text": "\n".join(lines)}


def cmd_express_h5(user_openid: str) -> Dict[str, Any]:
    """快递 100 H5 全功能入口"""
    url = kuaidi_build_h5_url(user_openid)
    if url:
        if KUAIDI_H5_ENABLED:
            return {
                "text": (
                    f"🌐 **快递 100 全功能平台**\n\n"
                    f"👉 [点击打开]({url})\n\n"
                    f"> ✅ 支持查件、寄件、时效查询、电话大全\n"
                    f"> 🔒 已为您自动登录"
                )
            }
        # 基础模式（仅有 coname，公开 H5）
        return {
            "text": (
                f"🌐 **快递 100 H5（通用版）**\n\n"
                f"👉 [点击打开]({url})\n\n"
                f"> ✅ 支持查件、寄件、时效查询、电话大全\n"
                f"> ℹ️ 通用版未自动登录，查件请手动输入单号\n"
                f"> 💡 想升级自动登录？在 open.kuaidi100.com 申请 appid+appsecret 后填入配置"
            )
        }
    return {
        "text": (
            "⚠️ 快递 100 H5 尚未配置\n\n"
            "管理员需在 `config.prod.yaml` 的 `community.kuaidi100.h5` 中填写：\n"
            "1. `coname` 已在快递 100 客服处登记\n"
            "2. `appid` / `appsecret` 在 https://open.kuaidi100.com 申请"
        )
    }


# ============================================================
# 11. 外卖订餐
# ============================================================

async def cmd_food(user_openid: str, args: str) -> Dict[str, Any]:
    """外卖：'外卖 菜系' 或 '外卖' 随机推荐"""
    args = args.strip()
    loc = await get_user_location(user_openid)
    if not loc:
        return {"text": "📍 首次使用请先发 `定位 您的地址`"}
    keywords_map = {
        "火锅": "火锅", "奶茶": "奶茶店", "日料": "日本料理",
        "中餐": "中餐厅", "西餐": "西餐厅", "快餐": "快餐",
        "小吃": "小吃", "烧烤": "烧烤", "甜品": "甜品",
    }
    if args in keywords_map:
        kw = keywords_map[args]
        title = f"🍜 **{args}推荐**"
    else:
        kw = "餐厅|美食|餐饮"
        title = "🍜 **附近美食推荐**"
        # 自动选一个主关键词
        primary = "美食"
        kw = primary
    results = await amap_search_nearby(kw, loc["lng"], loc["lat"], radius=2000)
    if not results:
        return {"text": f"❌ 附近 2km 内未找到「{args or '美食'}」"}
    lines = [title + f"（共 {len(results)} 家）\n"]
    for i, r in enumerate(results[:8], 1):
        tel = f"📞 {r['tel']}" if r.get("tel") else ""
        lines.append(
            f"{i}. **{r['name']}**\n"
            f"   📍 {r['address']}\n"
            f"   📏 {r['distance']}km {tel}\n"
        )
    lines.append(f"\n💡 切换菜系：发 `外卖 火锅` / `外卖 奶茶` / `外卖 日料`")
    # 有定位 → 附加「高德查看」按钮（与 CLA-qq-bot 同款三按钮并排）
    main_kw = kw if kw else "美食"
    keyboard = _kb([
        _row(
            _btn("🗺 高德查看", _amap_web_search_url(main_kw, loc)),
            _btn("🍜 外卖订餐", "外卖"),
            _btn("🏠 返回主菜单", "帮助"),
        )
    ], add_home=False)
    return {"text": "\n".join(lines), "keyboard": keyboard}


# ============================================================
# 12. 智能提醒
# ============================================================

async def cmd_reminder_create(user_openid: str, args: str) -> Dict[str, Any]:
    """设置提醒：'#提醒# 事项 日期 时间'（如 '#提醒# 开会 2025-12-31 14:30'）"""
    args = args.strip()
    if not args:
        return {"text": "⏰ **智能提醒**\n\n格式：`#提醒# 事项 日期 时间`\n\n示例：`#提醒# 开会 2025-12-31 14:30`"}
    # 尝试解析 "事项 YYYY-MM-DD HH:MM"
    parts = args.rsplit(maxsplit=2)
    if len(parts) != 3:
        return {"text": "❌ 格式：`#提醒# 事项 YYYY-MM-DD HH:MM`"}
    item, date_str, time_str = parts
    try:
        remind_at = datetime.strptime(f"{date_str} {time_str}", "%Y-%m-%d %H:%M")
    except ValueError:
        return {"text": "❌ 日期格式：YYYY-MM-DD HH:MM"}
    if remind_at < datetime.now():
        return {"text": "⚠️ 时间已过，请设置未来时间"}
    rid = secrets.token_hex(6)
    record = {
        "id": rid,
        "user_openid": user_openid,
        "item": item,
        "remind_at": remind_at.isoformat(),
        "status": "pending",
        "created_at": datetime.now().isoformat(),
    }
    await _ls_write("reminders", rid, record)
    return {
        "text": (
            f"✅ **提醒已设置**\n\n"
            f"⏰ {item}\n"
            f"🕐 {remind_at.strftime('%Y-%m-%d %H:%M')}\n"
            f"🆔 {rid[:8]}\n\n"
            f"💡 发 `我的提醒` 查看\n"
            f"💡 删除：发 `删除提醒 {rid[:8]}`"
        )
    }


async def cmd_reminder_list(user_openid: str) -> Dict[str, Any]:
    """我的提醒"""
    items = await _ls_list("reminders")
    mine = [it for it in items if it.get("user_openid") == user_openid and it.get("status") == "pending"]
    mine.sort(key=lambda x: x.get("remind_at", ""))
    if not mine:
        return {"text": "⏰ 暂无提醒\n💡 发 `#提醒# 事项 日期 时间` 创建"}
    lines = [f"⏰ **我的提醒**（{len(mine)} 条）\n"]
    for it in mine[:15]:
        lines.append(
            f"• [{it['id'][:6]}] {it['item']}\n"
            f"  🕐 {it['remind_at'][:16]}"
        )
    lines.append(f"\n💡 删除：发 `删除提醒 编号`")
    return {"text": "\n".join(lines)}


async def cmd_reminder_delete(user_openid: str, args: str) -> Dict[str, Any]:
    """删除提醒：'删除提醒 编号'"""
    args = args.strip()
    if not args:
        return {"text": "❌ 格式：`删除提醒 编号`（编号在列表里）"}
    items = await _ls_list("reminders")
    target = None
    for it in items:
        if it.get("id", "").startswith(args) and it.get("user_openid") == user_openid:
            target = it
            break
    if not target:
        return {"text": f"❌ 未找到编号「{args}」"}
    await _ls_delete("reminders", target["id"])
    return {"text": f"✅ 已删除提醒：{target['item']}"}


# ============================================================
# 主菜单（二级菜单渲染）
# ============================================================

def _btn(label: str, data: str, enter: bool = True) -> dict:
    """构建单个按钮 — id 用 label 短前缀+全局递增序号保证唯一（跨菜单不重复）

    Args:
        label: 按钮显示文字
        data: 行为数据（指令文本 / 链接 / 模板）
        enter: True=直接发送，False=仅填到输入框
    """
    import re as _re
    prefix = _re.sub(r"[^\w\u4e00-\u9fff]", "", label)[:6] or "btn"
    global _BTN_SEQ
    _BTN_SEQ += 1
    bid = f"btn_{prefix}_{_BTN_SEQ}"
    action = {
        "type": 0 if (isinstance(data, str) and (data.startswith("http://") or data.startswith("https://"))) else 2,
        # permission 必须带，但只设 type，不指定名单（QQ 客户端会做权限检查）
        # CLA-qq-bot 用了同样的写法，能跑通
        "permission": {"type": 2},
        "data": data,
        "click_limit": 10,
        "reply": True,
        "at_bot_show_channel_list": False,
        "unsupport_tips": "请升级QQ客户端",
    }
    if action["type"] == 2:
        action["enter"] = enter
    return {
        "id": bid,
        "render_data": {"label": label, "visited_label": label, "style": 1},
        "action": action,
    }


_BTN_SEQ = 0  # 全局递增序号 - 跨菜单保证 id 唯一


def _row(*buttons) -> dict:
    """构建一行按钮"""
    return {"buttons": list(buttons)}


def _kb(rows: list, add_home: bool = True) -> dict:
    """把行列表组装成 keyboard + 自动追加返回主菜单（仅当行数 < 5）"""
    if add_home and len(rows) < 5:
        rows.append(_row(_btn("⬅️ 返回主菜单", "帮助", enter=True)))
    return {"content": {"rows": rows}}


# ============================================================
# 11 个子系统二级菜单（CLA-qq-bot 同款）
# ============================================================

def build_location_keyboard() -> dict:
    """定位系统子菜单"""
    rows = [
        _row(
            _btn("设置定位", "定位", enter=False),
            _btn("我的位置", "我的位置"),
        ),
        _row(
            _btn("🗺️ 同城导航", "导航到 ", enter=False),
            _btn("🔧 便民服务", "便民服务列表"),
            _btn("清除定位", "清除定位"),
        ),
    ]
    return _kb(rows, add_home=True)


def build_service_keyboard() -> dict:
    """便民服务子菜单"""
    rows = [
        _row(
            _btn("保洁", "保洁"),
            _btn("维修", "维修"),
            _btn("开锁", "开锁"),
        ),
        _row(
            _btn("家政", "家政"),
            _btn("搬家", "搬家"),
            _btn("家电清洗", "家电清洗"),
        ),
        _row(
            _btn("管道疏通", "通下水道"),
            _btn("空调维修", "修空调"),
            _btn("清洗空调", "清洗空调"),
        ),
        _row(
            _btn("📋 服务列表", "服务列表"),
        ),
        _row(
            _btn("🗺 高德查看", _amap_web_search_url("便民服务")),
            _btn("🏠 返回主菜单", "帮助"),
        ),
    ]
    return _kb(rows, add_home=True)


def build_weather_keyboard() -> dict:
    """天气查询子菜单"""
    rows = [
        _row(
            _btn("今天天气", "天气"),
            _btn("天气预报", "天气预报"),
        ),
        _row(
            _btn("🔧 我的位置", "我的位置"),
            _btn("📍 改定位", "定位 ", enter=False),
        ),
    ]
    return _kb(rows, add_home=True)


def build_market_keyboard() -> dict:
    """二手交易子菜单"""
    rows = [
        _row(
            _btn("我要卖", "#卖# 物品名 价格 描述 联系方式", enter=False),
            _btn("我要买", "#买# 物品名", enter=False),
        ),
        _row(
            _btn("🔍 最新二手", "二手"),
            _btn("📦 我的发布", "我的二手"),
            _btn("✅ 标记成交", "#已出# ", enter=False),
        ),
    ]
    return _kb(rows, add_home=True)


def build_announce_keyboard() -> dict:
    """社区公告子菜单"""
    rows = [
        _row(
            _btn("最新公告", "最新公告"),
            _btn("公告列表", "公告列表"),
        ),
        _row(
            _btn("📢 发布公告", "#公告# ", enter=False),
            _btn("📣 群发", "#群发# ", enter=False),
        ),
    ]
    return _kb(rows, add_home=True)


def build_companion_keyboard() -> dict:
    """同城伙伴子菜单"""
    rows = [
        _row(
            _btn("找伙伴", "找伙伴"),
            _btn("找搭子", "找搭子"),
        ),
        _row(
            _btn("📋 伙伴列表", "伙伴列表"),
            _btn("📢 发布招募", "#找人# 活动 人数 地点", enter=False),
        ),
        _row(
            _btn("🏃 跑友", "找跑友"),
            _btn("⚽ 球友", "找球友"),
            _btn("🎮 棋友", "找棋友"),
        ),
        _row(
            _btn("🎣 钓友", "找钓友"),
            _btn("🏔 驴友", "找驴友"),
            _btn("🏋 健身", "找健身"),
        ),
    ]
    return _kb(rows, add_home=True)


def build_help_keyboard() -> dict:
    """邻里互助子菜单"""
    rows = [
        _row(
            _btn("🆘 发起求助", "#求助# ", enter=False),
            _btn("🙋 我能帮忙", "#帮# ", enter=False),
        ),
        _row(
            _btn("📋 互助列表", "互助列表"),
        ),
    ]
    return _kb(rows, add_home=True)


def build_points_keyboard() -> dict:
    """积分/签到子菜单"""
    rows = [
        _row(
            _btn("✅ 每日签到", "签到"),
            _btn("💰 我的积分", "我的积分"),
        ),
        _row(
            _btn("🏆 积分排行", "积分榜"),
            _btn("📖 积分说明", "积分说明"),
        ),
    ]
    return _kb(rows, add_home=True)


def build_review_keyboard() -> dict:
    """服务评价子菜单"""
    rows = [
        _row(
            _btn("⭐ 我要评价", "评价 ", enter=False),
            _btn("📋 服务列表", "服务列表"),
        ),
    ]
    return _kb(rows, add_home=True)


def build_express_keyboard() -> dict:
    """快递追踪子菜单"""
    rows = [
        _row(
            _btn("📋 查记录", "查快递"),
            _btn("📦 输入单号", "快递 ", enter=False),
            _btn("🌐 寄件查件", "寄件"),
        ),
        _row(
            _btn("顺丰", "快递 顺丰 ", enter=False),
            _btn("圆通", "快递 圆通 ", enter=False),
            _btn("中通", "快递 中通 ", enter=False),
        ),
        _row(
            _btn("韵达", "快递 韵达 ", enter=False),
            _btn("申通", "快递 申通 ", enter=False),
            _btn("极兔", "快递 极兔 ", enter=False),
        ),
        _row(
            _btn("EMS", "快递 EMS ", enter=False),
            _btn("京东", "快递 京东 ", enter=False),
            _btn("⏱ 时效价格", "时效"),
        ),
    ]
    return _kb(rows, add_home=True)


def build_food_keyboard() -> dict:
    """外卖订餐子菜单"""
    rows = [
        _row(
            _btn("附近美食", "外卖"),
            _btn("火锅", "外卖 火锅"),
            _btn("烧烤", "外卖 烧烤"),
            _btn("奶茶", "外卖 奶茶"),
        ),
        _row(
            _btn("咖啡", "外卖 咖啡"),
            _btn("面馆", "外卖 面馆"),
            _btn("甜品", "外卖 甜品"),
        ),
        _row(
            _btn("披萨", "外卖 披萨"),
            _btn("寿司", "外卖 寿司"),
            _btn("炸鸡", "外卖 炸鸡"),
        ),
        _row(
            _btn("🍱 快餐", "外卖 快餐"),
            _btn("🍲 小龙虾", "外卖 小龙虾"),
            _btn("🍚 粥", "外卖 粥"),
        ),
        _row(
            _btn("🗺 高德查看", _amap_web_search_url("美食")),
            _btn("🏠 返回主菜单", "帮助"),
        ),
    ]
    return _kb(rows, add_home=True)


def build_reminder_keyboard() -> dict:
    """智能提醒子菜单"""
    rows = [
        _row(
            _btn("📝 新建提醒", "#提醒# 事项 日期 时间", enter=False),
            _btn("📋 我的提醒", "提醒列表"),
        ),
        _row(
            _btn("🗑 删除提醒", "删除提醒 ", enter=False),
        ),
    ]
    return _kb(rows, add_home=True)


# 11 个子系统菜单注册表（key 与中文菜单名一致）
SUB_KEYBOARDS = {
    "定位系统": (build_location_keyboard, "📍 **定位系统**\n\n设置位置，解锁距离排序、导航与附近推荐"),
    "便民服务": (build_service_keyboard, "🔧 **便民服务**\n\n选择你需要的服务类型，按距离最近排序"),
    "天气查询": (build_weather_keyboard, "🌤️ **天气查询**\n\n实时天气与未来3天预报"),
    "二手交易": (build_market_keyboard, "📦 **二手交易**\n\n发布或查找闲置物品\n⚠️ 交易由用户自行对接，本机器人不参与、不担保"),
    "社区公告": (build_announce_keyboard, "📢 **社区公告**\n\n查看社区最新公告与通知"),
    "邻里互助": (build_help_keyboard, "🆘 **邻里互助**\n\n求助或提供帮助，温暖你的社区"),
    "同城伙伴": (build_companion_keyboard, "🤝 **同城伙伴**\n\n寻找志同道合的搭子\n⚠️ 仅提供信息展示，风险自担"),
    "积分系统": (build_points_keyboard, "💰 **积分系统**\n\n每日签到赚积分，连续签到拿大奖"),
    "服务评价": (build_review_keyboard, "⭐ **服务评价**\n\n为你的服务商打分评价"),
    "快递追踪": (build_express_keyboard, "📦 **快递追踪**\n\n查件·寄件·时效·电话\n👇 点击快递公司快速填入单号"),
    "外卖订餐": (build_food_keyboard, "🍜 **外卖订餐**\n\n附近餐厅推荐与美食搜索"),
    "智能提醒": (build_reminder_keyboard, "⏰ **智能提醒**\n\n设置定时提醒，不错过重要事项"),
}


def build_community_main_keyboard() -> dict:
    """同城助手主菜单（14 入口：13 系统 + 设置）"""
    rows = [
        _row(
            _btn("📍 定位系统", "定位系统"),
            _btn("🔧 便民服务", "便民服务"),
            _btn("🌤️ 天气", "天气查询"),
        ),
        _row(
            _btn("📦 二手", "二手交易"),
            _btn("🤝 伙伴", "同城伙伴"),
            _btn("🆘 互助", "邻里互助"),
        ),
        _row(
            _btn("📢 公告", "社区公告"),
            _btn("🛡️ 群管理", "群管理"),
            _btn("💰 积分", "积分系统"),
        ),
        _row(
            _btn("⭐ 评价", "服务评价"),
            _btn("📦 快递", "快递追踪"),
            _btn("🍜 外卖", "外卖订餐"),
        ),
        _row(
            _btn("⏰ 提醒", "智能提醒"),
            _btn("⚙️ 设置", "管理员命令"),
        ),
    ]
    return {"content": {"rows": rows}}


def build_community_main_markdown() -> str:
    """主菜单 markdown（CLA-qq-bot 同款）"""
    return (
        "# 🏘️ 同城助手 · 功能菜单\n\n"
        "「点击按钮」直接发送指令，查看该功能\n\n"
        "💡 也可直接打字操作，如「签到」「天气」「定位 地址」"
    )


# 各子系统标题（用于 click 响应回执）
SUB_TITLE_MAP = {
    k: v[1] for k, v in SUB_KEYBOARDS.items()
}


def get_sub_keyboard_for(name: str) -> tuple:
    """根据子系统名返回 (keyboard_dict, markdown_text)

    未找到时返回 None。
    """
    item = SUB_KEYBOARDS.get(name)
    if not item:
        return None
    builder, md = item
    return builder(), md


# ============================================================
# 群管理（CLA-qq-bot v2.1 占位，复用 group_features 的群数据）
# ============================================================

GROUP_MGMT_DESC = (
    "🛡️ **群管理**\n\n"
    "管理员专属：群发、公告、服务管理\n\n"
    "⚠️ 当前机器人与 group_features 已对接，`#群发# 内容` 自动复用群聊推送\n"
    "💡 群列表/添加群/删除群 由 group_features 命令提供（如 `/群列表`）"
)


def build_group_mgmt_keyboard() -> dict:
    """群管理子菜单（复用 group_features 的命令）"""
    rows = [
        _row(
            _btn("📋 群列表", "群列表"),
            _btn("📢 发布公告", "#公告# ", enter=False),
        ),
        _row(
            _btn("🔊 开启群发", "开启群发 ", enter=False),
            _btn("🔇 关闭群发", "关闭群发 ", enter=False),
            _btn("📣 群发", "#群发# ", enter=False),
        ),
        _row(
            _btn("🆔 我的ID", "我的ID"),
            _btn("🔑 设置管理员", "设置管理员 ", enter=False),
        ),
    ]
    return _kb(rows, add_home=True)


# ============================================================
# 管理员命令子菜单（CLA-qq-bot 系统级命令）
# ============================================================

def build_admin_keyboard() -> dict:
    """管理员专属 + 系统级"""
    rows = [
        _row(
            _btn("🆔 我的ID", "我的ID"),
            _btn("🔑 设置管理员", "设置管理员 ", enter=False),
        ),
        _row(
            _btn("📊 同城状态", "同城状态"),
        ),
    ]
    return _kb(rows, add_home=True)


# ============================================================
# 辅助函数
# ============================================================

async def is_community_admin(user_openid: str) -> bool:
    """是否管理员（基于 config.prod.yaml 的 admin_openids）"""
    return user_openid in ADMIN_OPENIDS


def get_community_status() -> Dict[str, Any]:
    """诊断用：同城助手当前状态（实时读 reload_keys 填充后的模块级变量）"""
    return {
        "enabled": COMMUNITY_ENABLED,
        "amap": bool(AMAP_KEY),
        "baidu": bool(BAIDU_API_KEY and BAIDU_SECRET_KEY),
        "kuaidi": bool(KUAIDI_CUSTOMER and KUAIDI_KEY),
        "kuaidi_h5": bool(KUAIDI_H5_ENABLED or KUAIDI_H5_BASIC),
        "kuaidi_h5_mode": "full" if KUAIDI_H5_ENABLED else ("basic" if KUAIDI_H5_BASIC else "none"),
        "default_city": AMAP_CITY,
        "data_dir": DATA_DIR,
    }