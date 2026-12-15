"""
历史上的今天模块
利用 DeepSeek AI 获取当天历史事件（无需外部 API）
"""
from datetime import datetime
from src.modules.ai_client import ai_client
from src.utils.logger import logger


async def fetch_today_in_history() -> str:
    """
    获取今天（阳历）发生的重要历史事件
    格式：YYYY年 - 事件简述
    """
    today = datetime.now()
    mm = today.month
    dd = today.day

    prompt = (
        f"请列出{mm}月{dd}日（阳历）发生的重要历史事件，至少10条，"
        "涵盖政治、军事、科技、文化等各领域。\n"
        "格式：YYYY年 - 事件简述\n"
        "只列出历史事件，不要其他说明文字。"
    )

    logger.info(f"历史上的今天 [{mm}月{dd}日] 请求 AI...")
    try:
        result = await ai_client.chat(
            user_id="history_today",
            content=prompt
        )
        # 清理格式
        lines = [l.strip() for l in result.strip().split("\n") if l.strip()]
        if not lines:
            raise ValueError("AI 返回为空")

        header = f"📅 **历史上的今天**（{mm}月{dd}日）\n\n"
        body = "\n".join(lines[:10])
        footer = "\n\n💡 历史长河，每个今天都曾改变世界"
        return header + body + footer

    except Exception as e:
        logger.error(f"历史上的今天获取失败: {e}")
        return (
            f"📅 **历史上的今天**（{mm}月{dd}日）\n\n"
            "⚠️ 获取失败，请稍后再试。"
        )


# 全局实例（可选）
history_fetcher = None  # 本模块直接调用 fetch_today_in_history()
