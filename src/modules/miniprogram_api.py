"""
小程序API调用模块
用于QQ机器人与小程序CloudBase云函数通信
支持花园游戏完整操作
"""

import json
import os
import httpx
from typing import Optional, Dict, Any, List
from dotenv import load_dotenv
from src.utils.logger import logger

# 加载 .env 环境变量
load_dotenv(os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(__file__))), ".env"))

# 小程序云函数HTTP访问路径（从环境变量读取）
MINIPROGRAM_API_URL = os.environ.get(
    "MINIPROGRAM_API_URL",
    "https://cloudbase-d8gcdoa9h7d98e3aa-1425488670.ap-shanghai.app.tcloudbase.com/qq-bot-api"
)


class MiniProgramAPI:
    """小程序API调用类"""

    def __init__(self, api_url: str = None):
        self.api_url = api_url or MINIPROGRAM_API_URL
        self.timeout = 15.0

    async def _post(self, action: str, data: Dict[str, Any], qq_id: str = None) -> Dict[str, Any]:
        """发送POST请求到云函数"""
        url = self.api_url
        headers = {"Content-Type": "application/json"}
        if qq_id:
            headers["X-QQ-ID"] = str(qq_id)
        payload = {"action": action, **data}
        try:
            async with httpx.AsyncClient(timeout=self.timeout) as client:
                response = await client.post(url, json=payload, headers=headers)
                response.raise_for_status()
                return response.json()
        except httpx.HTTPStatusError as e:
            logger.error(f"HTTP错误: {e.response.status_code} - {e.response.text[:200]}")
            raise Exception(f"请求失败: HTTP {e.response.status_code}")
        except httpx.RequestError as e:
            logger.error(f"请求错误: {e}")
            raise Exception(f"网络错误: {str(e)}")
        except json.JSONDecodeError as e:
            logger.error(f"JSON解析错误: {e}")
            raise Exception("响应格式错误")

    # ==================== 绑定相关 ====================

    async def check_bind_status(self, qq_id: str) -> Dict[str, Any]:
        """检查QQ绑定状态 -> {"bound": bool, "user": {...}}"""
        return await self._post("bind/check", {"qq_id": str(qq_id)})

    async def direct_bind(self, qq_id: str, openid: str) -> Dict[str, Any]:
        """直接绑定 -> {"success": bool, "message": str}"""
        return await self._post("bind/direct", {"qq_id": str(qq_id), "openid": openid})

    async def unbind(self, qq_id: str) -> Dict[str, Any]:
        """解绑 -> {"success": bool, "message": str}"""
        return await self._post("bind/unbind", {}, qq_id=qq_id)

    async def update_nickname(self, qq_id: str, nickname: str) -> Dict[str, Any]:
        """更新用户昵称 -> {"success": bool, "message": str}"""
        return await self._post("bind/update_nickname", {"nickname": nickname}, qq_id=qq_id)

    async def check_bind_by_code(self, code: str, qq_openid: str) -> Dict[str, Any]:
        """通过绑定码验证（QQ机器人专用）"""
        return await self._post("bind/check", {"bind_code": code, "qq_openid": str(qq_openid)})

    # ==================== 花园游戏 ====================

    async def happy_garden(self, qq_id: str) -> Dict[str, Any]:
        """查看花园状态 -> {"code": 0, "lands": [...]}"""
        return await self._post("happy/garden", {}, qq_id=qq_id)

    async def happy_water(self, qq_id: str, land_index: int = 1) -> Dict[str, Any]:
        """浇水 -> {"code": 0, "msg": str}"""
        return await self._post("happy/water", {"landIndex": land_index}, qq_id=qq_id)

    async def happy_fertilize(self, qq_id: str, land_index: int = 1) -> Dict[str, Any]:
        """施肥 -> {"code": 0, "msg": str}"""
        return await self._post("happy/fertilize", {"landIndex": land_index}, qq_id=qq_id)

    async def happy_pesticide(self, qq_id: str, land_index: int = 1) -> Dict[str, Any]:
        """打药 -> {"code": 0, "msg": str}"""
        return await self._post("happy/pesticide", {"landIndex": land_index}, qq_id=qq_id)

    async def happy_harvest(self, qq_id: str, land_index: int = 1) -> Dict[str, Any]:
        """收获 -> {"code": 0, "msg": str}"""
        return await self._post("happy/harvest", {"landIndex": land_index}, qq_id=qq_id)

    async def happy_harvest_all(self, qq_id: str) -> Dict[str, Any]:
        """一键收获所有成熟作物"""
        return await self._post("happy/harvest_all", {}, qq_id=qq_id)

    async def happy_plant(self, qq_id: str, seed_id: str, land_index: int = 1) -> Dict[str, Any]:
        """播种 -> {"code": 0, "msg": str}"""
        return await self._post("happy/plant", {"seedId": seed_id, "landIndex": land_index}, qq_id=qq_id)

    async def happy_remove_dead(self, qq_id: str, land_index: int = 1) -> Dict[str, Any]:
        """铲除枯萎作物"""
        return await self._post("happy/remove_dead", {"landIndex": land_index}, qq_id=qq_id)

    async def happy_sign_in(self, qq_id: str) -> Dict[str, Any]:
        """每日签到"""
        return await self._post("happy/sign_in", {}, qq_id=qq_id)

    async def happy_rank(self, limit: int = 10) -> Dict[str, Any]:
        """水滴排行榜"""
        return await self._post("happy/rank", {"limit": limit})

    async def happy_shop(self) -> Dict[str, Any]:
        """种子商城"""
        return await self._post("happy/shop", {"type": "seed"})

    async def happy_user_info(self, qq_id: str) -> Dict[str, Any]:
        """获取用户信息（水滴、等级等）"""
        return await self._post("happy/user_info", {}, qq_id=qq_id)

    # ==================== 我的花园（小程序数据同步）====================

    async def get_my_garden(self, qq_id: str) -> Dict[str, Any]:
        """获取我的花园植物列表（含状态）"""
        return await self._post("garden/getList", {}, qq_id=qq_id)

    # ==================== 兑换 ====================

    async def happy_exchange_gold(self, qq_id: str, gold: int) -> Dict[str, Any]:
        """金币兑换水滴 -> {"code": 0, "msg": str, "data": {...}}"""
        return await self._post("happy/exchange_gold", {"gold": gold}, qq_id=qq_id)

    async def happy_exchange_points(self, qq_id: str, points: int) -> Dict[str, Any]:
        """积分兑换水滴 -> {"code": 0, "msg": str, "data": {...}}"""
        return await self._post("happy/exchange_points", {"points": points}, qq_id=qq_id)

    # ==================== 今日花事（天气+养护建议）====================

    async def get_weather_daily(self, qq_id: str, city: str = "上海") -> Dict[str, Any]:
        """获取今日花事完整数据（天气+植物+AI养护建议）
        
        返回结构（与小程序 weather.js 数据流一致）：
        {
            "success": true,
            "weather": { city, temperature, weather, humidity, wind, icon, source },
            "plants": [{ name, icon, category }, ...],
            "advice": {
                greeting, weatherAdvice, plantAdvice, todayTasks,
                wateringGuide, fertilizerGuide, pruningGuide
            },
            "hasPlants": bool
        }
        """
        return await self._post("weather/daily", {"city": city}, qq_id=qq_id)

    async def get_weather_tips(self, qq_id: str, city: str = "上海") -> Dict[str, Any]:
        """获取天气信息和养护建议（旧版兼容，使用 weather/daily）"""
        return await self.get_weather_daily(qq_id, city)

    # ==================== 养护指南 ====================

    async def get_care_guide(self, qq_id: str, category: str = "watering", season: str = None) -> Dict[str, Any]:
        """获取养护指南（浇水/换盆/修剪/施肥/繁殖/病虫害）—— 调用 aiGardener 生成季节性内容（同步 tipDetail.js）"""
        data = {"category": category}
        if season:
            data["season"] = season
        return await self._post("guide/get", data, qq_id=qq_id)

    async def get_guide_category(self, qq_id: str) -> Dict[str, Any]:
        """获取养护指南六大类别总览（同步 tipDetail 综合模式 seasonGuides 列表）"""
        return await self._post("guide/category", {}, qq_id=qq_id)

    # ==================== 养护工具（同步小程序 pages/tools）====================

    async def get_tools_water(self, qq_id: str) -> Dict[str, Any]:
        """浇水提醒 — waterReminders + my_garden（同步 waterReminder.js）"""
        return await self._post("tools/water", {}, qq_id=qq_id)

    async def mark_water_done(self, qq_id: str, plant_id: str,
                              plant_name: str = None, interval: int = 3) -> Dict[str, Any]:
        """标记浇水完成 — 更新 waterReminders + 写入 waterRecords（同步 waterReminder.js markWatered）"""
        return await self._post("tools/water/mark", {
            "plantId": plant_id, "plantName": plant_name, "interval": interval
        }, qq_id=qq_id)

    async def get_tools_repot(self, qq_id: str) -> Dict[str, Any]:
        """换盆日历 — repotReminders + my_garden（同步 repotCalendar.js）"""
        return await self._post("tools/repot", {}, qq_id=qq_id)

    async def get_tools_prune(self, qq_id: str) -> Dict[str, Any]:
        """修剪提醒 — pruneReminders + my_garden（同步 pruneReminder.js）"""
        return await self._post("tools/prune", {}, qq_id=qq_id)

    async def get_tools_fertilizer(self, qq_id: str) -> Dict[str, Any]:
        """施肥记录 — fertilizerReminders（同步 fertilizerCalc.js）"""
        return await self._post("tools/fertilizer", {}, qq_id=qq_id)

    async def get_tools_pest(self, qq_id: str) -> Dict[str, Any]:
        """病虫害诊断 — 花园植物健康状态 + 热门标签（同步 pestDiagnosis.js）"""
        return await self._post("tools/pest", {}, qq_id=qq_id)

    async def get_tools_propagation(self, qq_id: str) -> Dict[str, Any]:
        """繁殖日历 — propagation_records（同步 propagationCalendar.js）"""
        return await self._post("tools/propagation", {}, qq_id=qq_id)

    async def get_tools_growth(self, qq_id: str) -> Dict[str, Any]:
        """记录生长 — growth_records + 统计（同步 plantGrowthRecord.js）"""
        return await self._post("tools/growth", {}, qq_id=qq_id)

    async def get_tools_pest_history(self, qq_id: str) -> Dict[str, Any]:
        """病虫害历史记录 — pest_records + 统计（同步 pestHistory.js）"""
        return await self._post("tools/pesthistory", {}, qq_id=qq_id)

    async def get_flowers_by_category(self, qq_id: str, category_key: str = "") -> Dict[str, Any]:
        """花卉分类查询 — flowers 集合（同步 category.js）
        
        :param category_key: 分类ID(如 caoben/muben)，为空则返回全部分类+数量
        """
        data = {"categoryKey": category_key} if category_key else {}
        return await self._post("tools/category", data, qq_id=qq_id)

    async def get_product_store(self, qq_id: str) -> Dict[str, Any]:
        """精选好物 — 调用 distributor.getPublicProducts 获取全部商品（同步 productStore.js + distributorCenter）"""
        return await self._post("tools/products", {}, qq_id=qq_id)

    async def add_garden_plant(self, qq_id: str, plant_name: str,
                                category: str = "草本植物", location: str = "",
                                note: str = "", icon: str = "🌿") -> Dict[str, Any]:
        """添加植物到花园 — 写入 my_garden 集合（同步 myGarden.savePlant）"""
        return await self._post(
            "garden/add",
            {"plantName": plant_name, "category": category,
             "location": location, "note": note, "icon": icon},
            qq_id=qq_id
        )

    async def delete_garden_plant(self, qq_id: str, plant_id: str = None,
                                   plant_name: str = None) -> Dict[str, Any]:
        """删除花园植物 — 从 my_garden 集合删除（仅机器人添加的记录）"""
        data = {}
        if plant_id:
            data["plantId"] = plant_id
        if plant_name:
            data["plantName"] = plant_name
        return await self._post("garden/delete", data, qq_id=qq_id)

    # ==================== 旧版兼容（my_garden 集合）====================

    async def get_water_list(self, qq_id: str) -> Dict[str, Any]:
        """获取浇水列表（旧版 my_garden）"""
        return await self._post("water/list", {}, qq_id=qq_id)

    async def get_garden_list(self, qq_id: str) -> Dict[str, Any]:
        """获取花园列表（兼容旧版）"""
        return await self._post("garden/list", {}, qq_id=qq_id)

    async def add_plant(self, qq_id: str, plant_name: str, interval: int = 7,
                        location: str = "室内", note: str = "") -> Dict[str, Any]:
        """添加植物（旧版 my_garden）"""
        return await self._post(
            "water/add",
            {"plant_name": plant_name, "interval": interval, "location": location, "note": note},
            qq_id=qq_id
        )

    async def record_watering(self, qq_id: str, plant_id: str = None,
                              plant_name: str = None) -> Dict[str, Any]:
        """记录浇水（旧版）"""
        data = {}
        if plant_id:
            data["plant_id"] = plant_id
        if plant_name:
            data["plant_name"] = plant_name
        return await self._post("water/done", data, qq_id=qq_id)


# 全局API实例
mp_api = MiniProgramAPI()


def get_api() -> MiniProgramAPI:
    """获取API实例"""
    return mp_api
