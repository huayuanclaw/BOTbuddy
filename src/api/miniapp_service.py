"""
小程序业务 API 服务层
=====================

为什么需要这一层
--------------
现状：养护知识、天气分析、病害诊断这些真正有价值的业务逻辑，全部被写死在
「QQ 命令处理器」里 —— 函数签名长成 `async def cmd_xxx(ctx: CommandContext)`，
返回值是拼给 QQ 的 Markdown 文本，还夹着 QQ 特有的按钮协议和 msg_type。
小程序完全无法复用：它既没有 CommandContext，也不需要 QQ Markdown。

本层把业务内核重新暴露成「平台中立」的 action 接口：
    输入：纯 dict（JSON 可序列化）
    输出：纯 dict（JSON 可序列化），统一 {code, msg, data} 信封

这样同一份养护知识可以同时服务 QQ 机器人和微信小程序，不必写两遍。

响应约定（与既有云函数 qq-bot-api 保持一致，前端只需一套解析逻辑）
------------------------------------------------------------
    成功 { "code": 0, "msg": "ok", "data": {...} }
    失败 { "code": <非0>, "msg": "错误描述", "data": null }

错误码：
    0     成功
    400   参数错误（缺参 / 参数非法）
    404   action 不存在
    500   业务内部异常
    502   外部依赖失败（天气 API / AI 服务不可达）
"""

from __future__ import annotations

import inspect
import time
from typing import Any, Awaitable, Callable, Dict, List, Optional

# ─────────────────────────────────────────────────────────────
# 响应信封
# ─────────────────────────────────────────────────────────────

def ok(data: Any = None, msg: str = "ok") -> Dict[str, Any]:
    return {"code": 0, "msg": msg, "data": data}


def fail(msg: str, code: int = 500, data: Any = None) -> Dict[str, Any]:
    return {"code": code, "msg": msg, "data": data}


def _need(payload: Dict[str, Any], key: str) -> str:
    """取必填字符串参数，缺失时抛 ValueError（由 dispatch 统一转 400）。"""
    val = payload.get(key)
    if val is None or str(val).strip() == "":
        raise ValueError(f"缺少必填参数: {key}")
    return str(val).strip()


# ─────────────────────────────────────────────────────────────
# action 注册表
# ─────────────────────────────────────────────────────────────

Handler = Callable[[Dict[str, Any]], Any]
_ACTIONS: Dict[str, Dict[str, Any]] = {}


def action(name: str, desc: str = "", params: Optional[List[str]] = None):
    """注册 action。同步/异步函数都支持，dispatch 会自动 await。"""
    def deco(fn: Handler):
        _ACTIONS[name] = {
            "fn": fn,
            "desc": desc or (fn.__doc__ or "").strip().split("\n")[0],
            "params": params or [],
            "is_async": inspect.iscoroutinefunction(fn),
        }
        return fn
    return deco


def list_actions() -> List[Dict[str, Any]]:
    """列出全部 action（自描述，便于前端联调和生成文档）。"""
    return [
        {"action": k, "desc": v["desc"], "params": v["params"]}
        for k, v in sorted(_ACTIONS.items())
    ]


async def dispatch(action_name: str, payload: Optional[Dict[str, Any]] = None
                   ) -> Dict[str, Any]:
    """
    统一分发入口。

    :param action_name: action 名，如 "care/water_info"
    :param payload:     业务参数
    :return:            {code, msg, data} 信封
    """
    payload = payload or {}
    entry = _ACTIONS.get(action_name)
    if not entry:
        return fail(f"未知 action: {action_name}", code=404)

    try:
        result = entry["fn"](payload)
        if inspect.isawaitable(result):
            result = await result
        # handler 可以直接返回信封（自行控制 code），也可以只返回 data
        if isinstance(result, dict) and "code" in result and "msg" in result:
            return result
        return ok(result)
    except ValueError as e:
        return fail(str(e), code=400)
    except Exception as e:
        try:
            from src.utils.logger import logger
            logger.error(f"[api] {action_name} 异常: {e}", exc_info=True)
        except Exception:
            pass
        return fail(f"内部错误: {e}", code=500)


# ═════════════════════════════════════════════════════════════
# 元信息
# ═════════════════════════════════════════════════════════════

@action("meta/actions", "列出全部可用 action")
def _meta_actions(_: Dict[str, Any]):
    return {"actions": list_actions(), "count": len(_ACTIONS)}


@action("meta/health", "健康检查（含存储后端信息）")
def _meta_health(_: Dict[str, Any]):
    info: Dict[str, Any] = {"status": "ok", "ts": int(time.time())}
    try:
        from src.adapters import get_store
        info["storage"] = get_store().backend
    except Exception as e:
        info["storage"] = f"unavailable: {e}"
    return info


# ═════════════════════════════════════════════════════════════
# 养护知识（纯函数，零外部依赖 —— 小程序侧响应最快的一批接口）
# ═════════════════════════════════════════════════════════════

@action("care/water_info", "查询植物浇水档案", ["plant"])
def _care_water_info(p: Dict[str, Any]):
    from src.modules.water_knowledge import get_plant_water_info
    plant = _need(p, "plant")
    info = get_plant_water_info(plant)
    if not info:
        return fail(f"知识库中暂无「{plant}」的浇水数据", code=404)
    return {"plant": plant, "info": info}


@action("care/interval", "计算浇水间隔天数", ["plant", "season?"])
def _care_interval(p: Dict[str, Any]):
    from src.modules.water_knowledge import get_watering_interval, get_season
    plant = _need(p, "plant")
    season = p.get("season") or get_season()
    return {
        "plant": plant,
        "season": season,
        "interval_days": get_watering_interval(plant, season),
    }


@action("care/tips", "获取浇水要点", ["plant"])
def _care_tips(p: Dict[str, Any]):
    from src.modules.water_knowledge import get_watering_tips
    plant = _need(p, "plant")
    return {"plant": plant, "tips": get_watering_tips(plant)}


@action("care/reminder", "生成浇水提醒文案", ["plant", "city?"])
def _care_reminder(p: Dict[str, Any]):
    from src.modules.water_knowledge import get_watering_reminder_text
    plant = _need(p, "plant")
    city = p.get("city") or None
    return {"plant": plant, "city": city,
            "text": get_watering_reminder_text(plant, city)}


@action("care/season", "获取当前季节", ["month?"])
def _care_season(p: Dict[str, Any]):
    from src.modules.water_knowledge import get_season
    month = p.get("month")
    return {"season": get_season(int(month) if month else None)}


@action("care/seasonal", "获取季节养护日历", ["month?"])
def _care_seasonal(p: Dict[str, Any]):
    from src.modules.seasonal_care import get_seasonal_care, get_month
    month = int(p["month"]) if p.get("month") else get_month()
    return {"month": month, "content": get_seasonal_care(month)}


@action("care/plants", "列出知识库覆盖的植物名单")
def _care_plants(_: Dict[str, Any]):
    from src.modules.water_knowledge import PLANT_WATER_NEEDS
    names = sorted(PLANT_WATER_NEEDS.keys())
    return {"plants": names, "count": len(names)}


# ═════════════════════════════════════════════════════════════
# 病害诊断
# ═════════════════════════════════════════════════════════════

@action("diagnose/symptoms", "按症状描述匹配病害", ["text"])
def _diagnose_symptoms(p: Dict[str, Any]):
    from src.modules.disease_knowledge import match_symptoms
    text = _need(p, "text")
    matches = match_symptoms(text)
    return {"query": text, "matches": matches, "count": len(matches)}


@action("diagnose/plant", "查询指定植物的常见病害", ["plant"])
def _diagnose_plant(p: Dict[str, Any]):
    from src.modules.disease_knowledge import get_plant_problems
    plant = _need(p, "plant")
    problems = get_plant_problems(plant)
    if not problems:
        return fail(f"暂无「{plant}」的病害数据", code=404)
    return {"plant": plant, "problems": problems}


# ═════════════════════════════════════════════════════════════
# 天气（依赖外部 HTTP，失败返回 502 让前端能区分「没数据」和「服务挂了」）
# ═════════════════════════════════════════════════════════════

@action("weather/now", "查询城市天气", ["city"])
async def _weather_now(p: Dict[str, Any]):
    from src.modules.weather import fetch_weather
    city = p.get("city") or "上海"
    text, err = await fetch_weather(city)
    if err:
        return fail(f"天气服务不可用: {err}", code=502)
    return {"city": city, "text": text}


@action("weather/watering", "结合天气给出浇水调整建议",
        ["city", "location?", "plant?"])
async def _weather_watering(p: Dict[str, Any]):
    from src.modules.water_weather_analyzer import WateringWeatherAnalyzer
    city = p.get("city") or "上海"
    location = p.get("location") or "室内"

    analyzer = WateringWeatherAnalyzer()
    try:
        weather_data = await analyzer.get_weather_data(city)
        if not weather_data:
            return fail("天气数据获取失败", code=502)

        analysis = analyzer.analyze_watering_conditions(weather_data, location)

        plant = p.get("plant")
        if plant:
            from src.modules.water_knowledge import get_plant_water_info
            info = get_plant_water_info(plant)
            if info:
                analysis["plant_adjustment"] = analyzer.get_plant_adjustment(
                    info, analysis)
                analysis["plant"] = plant
        return {"city": city, "location": location, "analysis": analysis}
    finally:
        try:
            await analyzer.close()
        except Exception:
            pass


# ═════════════════════════════════════════════════════════════
# AI 问答
# ═════════════════════════════════════════════════════════════

@action("ai/ask", "AI 养花问答（按 user_id 维持多轮上下文）",
        ["question", "user_id?"])
async def _ai_ask(p: Dict[str, Any]):
    from src.modules.ai_client import ai_client
    question = _need(p, "question")
    # 小程序侧传 openid 作为 user_id，即可与 QQ 侧上下文隔离
    user_id = str(p.get("user_id") or "miniapp_anonymous")
    try:
        answer = await ai_client.chat(user_id, question)
    except Exception as e:
        return fail(f"AI 服务不可用: {e}", code=502)
    return {"question": question, "answer": answer, "user_id": user_id}


@action("ai/clear", "清空指定用户的 AI 上下文", ["user_id"])
def _ai_clear(p: Dict[str, Any]):
    from src.modules.ai_client import ai_client
    user_id = _need(p, "user_id")
    ai_client.clear_history(user_id)
    return {"user_id": user_id, "cleared": True}


# ═════════════════════════════════════════════════════════════
# 存储代理（让小程序也能读写 bot 侧的 KV 数据，便于两端同步配置）
# ═════════════════════════════════════════════════════════════

@action("kv/get", "读取 KV 文档", ["name"])
def _kv_get(p: Dict[str, Any]):
    from src.adapters import get_store
    name = _need(p, "name")
    return {"name": name, "value": get_store().read(name, default=None)}


@action("kv/set", "写入 KV 文档", ["name", "value"])
def _kv_set(p: Dict[str, Any]):
    from src.adapters import get_store
    name = _need(p, "name")
    if "value" not in p:
        raise ValueError("缺少必填参数: value")
    okk = get_store().write(name, p["value"])
    return {"name": name, "written": okk}
