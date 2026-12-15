"""
热点新闻模块 - 聚合多平台热搜榜
支持：微博、知乎、百度、36氪
"""
import asyncio
import httpx
from src.utils.logger import logger


class NewsFetcher:
    """热点新闻获取器"""

    # 微博热搜
    WEIBO_HOT = "https://weibo.com/ajax/side/hotSearch"

    # 知乎热榜（旧版API，备用）
    ZHIHU_HOT_API2 = "https://www.zhihu.com/api/v3/feed/topstory/hot-lists/total?limit=10"
    # 知乎热榜（网页版）
    ZHIHU_HOT_WEB = "https://www.zhihu.com/hot"

    @staticmethod
    async def fetch_weibo() -> list:
        """获取微博热搜"""
        try:
            async with httpx.AsyncClient(timeout=10, follow_redirects=True) as client:
                resp = await client.get(
                    NewsFetcher.WEIBO_HOT,
                    headers={
                        "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15",
                        "Referer": "https://weibo.com",
                        "Accept": "application/json, text/plain, */*",
                    },
                )
                data = resp.json()
                cards = data.get("data", {}).get("realtime", [])
                result = []
                for i, card in enumerate(cards[:10], 1):
                    word = card.get("word", "")
                    label = card.get("label", "")  # 爆/热/新 等标签
                    if word:
                        if label in ("爆", "热", "新"):
                            result.append(f"{i}. {word} [{label}]")
                        else:
                            result.append(f"{i}. {word}")
                return result if result else None
        except Exception as e:
            logger.warning(f"微博热搜获取失败: {e}")
            return None

    @staticmethod
    async def fetch_zhihu() -> list:
        """获取知乎热榜"""
        # 尝试新版 API
        for url in [NewsFetcher.ZHIHU_HOT_API2]:
            try:
                async with httpx.AsyncClient(timeout=10, follow_redirects=True) as client:
                    resp = await client.get(
                        url,
                        headers={
                            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
                            "Accept": "application/json",
                            "Referer": "https://www.zhihu.com/",
                        },
                    )
                    if resp.status_code != 200:
                        continue
                    text = resp.text
                    if not text or text.startswith("<"):
                        continue
                    data = resp.json()
                    items = data.get("data", [])
                    result = []
                    for i, item in enumerate(items[:8], 1):
                        title = (
                            item.get("target", {}).get("title", "")
                            or item.get("title", "")
                        )
                        if title:
                            result.append(f"{i}. {title}")
                    if result:
                        return result
            except Exception:
                pass
        return None

    @staticmethod
    async def fetch_all() -> str:
        """获取所有平台热搜，合并返回格式化文本"""
        zhihu, weibo = await asyncio.gather(
            NewsFetcher.fetch_zhihu(),
            NewsFetcher.fetch_weibo(),
        )

        parts = []
        if weibo:
            parts.append("🔥 **微博热搜**\n" + "\n".join(weibo[:10]))
        if zhihu:
            parts.append("💬 **知乎热榜**\n" + "\n".join(zhihu[:8]))

        if not parts:
            return "📰 **今日热点**\n\n⚠️ 暂时无法获取新闻数据，请稍后再试。"

        lines = ["📰 **今日热点**\n"]
        for i, part in enumerate(parts, 1):
            lines.append(part)
            if i < len(parts):
                lines.append("")
        lines.extend(["", "💡 数据来源：微博 / 知乎"])
        return "\n".join(lines)


# 全局实例
news_fetcher = NewsFetcher()
