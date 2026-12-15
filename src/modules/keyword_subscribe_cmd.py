"""
关键词订阅 · 群成员自助订阅命令（多用户版）

群成员在 QQ 群内发送：
  · 订阅 关键词1 关键词2   → 自助订阅（同一群同一成员只保留一条，重复则更新）
  · 取消订阅 / 退订         → 取消本人在当前群的关键词订阅
  · 我的订阅               → 查看本人在当前群订阅了哪些关键词

数据经 miniprogram_api 桥写入 CloudBase 的 keyword_subs 集合（与订阅中心同源），
隔离按 botAppId 单键 + ownerUserId 审计（服务端反查，绝不信任调用方传入的归属）。
"""
import re

from src.modules.command_router import router
from src.utils.config import config
from src.utils.logger import logger
from src.modules.miniprogram_api import mp_api

_KW_SEP = re.compile(r"[\s,，、]+")


def _split_kw(text: str):
    return [s for s in _KW_SEP.split((text or "").strip()) if s][:20]


async def _call(action: str, payload: dict) -> dict:
    """统一调云函数 keyword_subscribe/*，返回 res（失败也返回含 ok 的字典）。"""
    try:
        return await mp_api._post(action, payload)
    except Exception as e:  # 网络/云函数异常：降级成失败结构，命令处理器自行措辞
        logger.exception(f"[关键词订阅] 云函数调用失败 action={action}: {e}")
        return {"ok": False, "message": f"服务暂不可用，请稍后重试（{e}）"}


@router.command("订阅", aliases=["关键词订阅", "订阅词", "sub"], module="subscribe",
               description="群内自助订阅关键词，每天推送相关新动态")
async def cmd_kw_subscribe(ctx):
    """订阅 关键词1 关键词2 ..."""
    group_openid = ctx.group_openid or ""
    if not group_openid:
        await ctx.reply_text(
            "🔑 关键词订阅请在【群聊】里 @我 后发送，例如：\n"
            "订阅 天气 通知\n（暂不支持私聊订阅，需指定群）"
        )
        return

    kw_text = ctx.full_args.strip() if hasattr(ctx, "full_args") else ""
    if not kw_text:
        # 兜底：从原始内容里去掉命令词
        raw = (ctx.raw_content or "").strip()
        kw_text = _KW_SEP.sub(" ", raw).split(" ", 1)[-1] if " " in raw else ""
    keywords = _split_kw(kw_text)
    if not keywords:
        await ctx.reply_text(
            "🔑 用法：在群里 @我 发送「订阅 关键词1 关键词2」\n"
            "例如：订阅 天气 通知\n最多 20 个关键词，用空格或逗号分隔。"
        )
        return

    # ⚠️ 不传 pushTo / sources：这两项是**订阅中心「全局配置」里的默认值**，
    #    由云函数 keyword_subscribe/bot_add 读配置回退（回退逻辑在云端，唯一口径）。
    #    以前这里硬编码 sources，会让小程序里「抓取来源」的设置对自助订阅完全无效。
    res = await _call("keyword_subscribe/bot_add", {
        "botAppId": config.app_id,
        "groupId": group_openid,
        "userOpenid": ctx.sender_id,
        "userName": ctx.sender_name,
        "keywords": keywords,
    })
    if res.get("ok"):
        msg = res.get("message") or "已订阅"
        item = (res.get("data") or {}).get("item") or {}
        push_to = item.get("pushTo") or "group"
        # 如实说明推送到哪里：全局默认推送方式可能是「推到频道 / 私聊」，
        # 写死「推送到本群」会在用户改过默认值后变成撒谎。
        if push_to == "channel":
            dest = "本机器人绑定的 QQ 频道（可在小程序「关键词订阅」页查看具体频道）"
            tail = "每天将把相关新动态推送到该频道。发送「取消订阅」可退订。"
        elif push_to == "c2c":
            dest = "你的私聊"
            tail = "每天将把相关新动态私聊发给你。发送「取消订阅」可退订。"
        else:
            dest = "本群（@你）"
            tail = "每天将把相关新动态推送到本群并 @你。发送「取消订阅」可退订。"
        await ctx.reply_text(
            f"✅ {msg}\n"
            f"🔔 你在本群已订阅关键词：{', '.join(keywords)}\n"
            f"📮 推送目标：{dest}\n"
            f"{tail}"
        )
    else:
        await ctx.reply_text(f"⚠️ 订阅失败：{res.get('message') or '未知错误'}")


@router.command("取消订阅", aliases=["退订", "unsub", "取消关键词订阅"], module="subscribe",
               description="取消本人在当前群的关键词订阅")
async def cmd_kw_unsubscribe(ctx):
    """取消订阅 / 退订"""
    group_openid = ctx.group_openid or ""
    if not group_openid:
        await ctx.reply_text("🔑 请在【群聊】里发送「取消订阅」以退订当前群的关键词。")
        return
    res = await _call("keyword_subscribe/bot_remove", {
        "botAppId": config.app_id,
        "groupId": group_openid,
        "userOpenid": ctx.sender_id,
    })
    if res.get("ok"):
        await ctx.reply_text(f"🚫 {res.get('message') or '已取消你在当前群的关键词订阅'}")
    else:
        await ctx.reply_text(f"⚠️ 退订失败：{res.get('message') or '未知错误'}")


@router.command("我的订阅", aliases=["订阅列表", "keyword_list"], module="subscribe",
               description="查看本人在当前群订阅的关键词")
async def cmd_kw_my(ctx):
    """我的订阅"""
    group_openid = ctx.group_openid or ""
    if not group_openid:
        await ctx.reply_text("🔑 请在【群聊】里发送「我的订阅」查看当前群的关键词。")
        return
    res = await _call("keyword_subscribe/bot_list", {
        "botAppId": config.app_id,
        "groupId": group_openid,
        "userOpenid": ctx.sender_id,
    })
    if not res.get("ok"):
        await ctx.reply_text(f"⚠️ 查询失败：{res.get('message') or '未知错误'}")
        return
    subs = (res.get("data") or {}).get("list") or []
    if not subs:
        await ctx.reply_text("📭 你在本群还没有关键词订阅。发送「订阅 关键词」即可订阅。")
        return
    lines = ["📋 你在本群订阅的关键词："]
    for s in subs:
        kws = "、".join(s.get("keywords") or [])
        lines.append(f"• {kws}")
    lines.append("\n发送「取消订阅」可退订。")
    await ctx.reply_text("\n".join(lines))

