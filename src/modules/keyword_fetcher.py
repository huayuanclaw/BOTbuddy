"""
关键词快讯模块 - 类 Google Alerts 的轻量实现
按配置的关键词，从微博 / 百度新闻 / 知乎等源抓取新内容，
生成 Markdown 快报，由 scheduler 定时推送到群 / 频道 / C2C。
"""
import asyncio
import hashlib
import json
import re
import time
from datetime import datetime
from pathlib import Path

import httpx

from src.utils.config import config, data_dir
from src.utils.logger import logger


# 来源显示名（与云端 KW_SOURCE_LABELS、小程序 ALL_SOURCES 三处保持一致）
SOURCE_LABELS = {
    "sina_news": "新浪新闻",
    "weibo": "微博",
    "baidu_news": "百度新闻",
    "zhihu": "知乎",
}

# 推送样式（与云端 KW_STYLE_LIST / KW_STYLE_CARD、小程序「推送样式」单选三处一致）
#   list  文字列表：`1. [标题](url)`（清爽、条数多）
#   card  图片卡片：`![封面 #Wpx #Hpx](图)` + `1. [标题](url)` + `🏷 媒体 · 时间`
# 注意：必须用 markdown（msg_type=2）发，纯文本消息没有超链接能力（旧款裸贴 URL 的病根）。
# 追加（2026-10-09）用户要求「绝不露网址」：标题里夹带的 URL 一律净化（_clean_title），
#   且纯文本降级也不再裸贴 URL（只给标题；代价是降级消息不可点 —— 故 markdown 必须一次发成功）。
KW_STYLE_LIST = "list"
KW_STYLE_CARD = "card"
KW_CARD_MAX_ITEMS = 3          # 图片卡片模式最多 3 条（每条一张图，再多会很长且加载慢）
KW_MD_MAX_CHARS = 3600         # markdown 正文长度上限（宁可少发两条，也不截断语法导致整条失败）


class KeywordFetcher:
    """关键词快讯抓取器"""

    # 运行时缓存：同一次调度周期内（默认 5 分钟）多目标共享同一份报告，
    # 避免 4 个推送目标各自重复抓取、重复去重判定。
    _cache = {"ts": 0.0, "report": None}
    _CACHE_TTL = 300

    # 来源清单与默认值 —— 必须与云端 `cloudfunctions/qq-bot-api` 的 KW_SOURCES / KW_DEFAULT_SOURCES 保持一致，
    # 否则「小程序里测试推送」与「本地到点推送」的结果会漂移（同一份订阅、两种内容）。
    DEFAULT_SOURCES = ["sina_news", "baidu_news"]
    RELIABLE_FALLBACK = ["sina_news"]
    # 供消息尾部「数据来源」显示；与小程序 ALL_SOURCES 的 label 保持一致
    last_used: list = []

    # ─────────────────────────────────────────────
    # 工具
    # ─────────────────────────────────────────────
    @staticmethod
    def _strip_tags(html: str) -> str:
        return re.sub(r"<[^>]+>", "", html or "").strip()

    # ─────────────────────────────────────────────
    # Markdown 构造（与云端 _kwBuildKwMsg 同款口径；三端必须一致，否则同一份订阅两种观感）
    # ─────────────────────────────────────────────
    # 图片封面缓存：同一进程内按 URL 复用（一轮推送里同一封面会被多个群共享，只付一次探测）
    _cover_cache: "dict" = {}
    _cover_cache_n = 0

    @staticmethod
    def _norm_img(img) -> str:
        """归一化封面图地址（与云端 _kwItem 同口径）：去空白、补全协议、非 https 一律丢弃。"""
        u = re.sub(r"\s+", "", str(img or "").strip())
        if u.startswith("//"):
            u = "https:" + u
        elif u.startswith("http://"):
            u = "https://" + u[7:]
        if not re.match(r"^https?://[^\s)]+$", u, re.I):
            return ""
        return u

    @staticmethod
    def _md_safe(s: str) -> str:
        """markdown 安全化：标题里出现 * _ ` [ ] ( ) 会破坏卡片语法（实测会整条发送失败）。"""
        return re.sub(r"\s+", " ", re.sub(r"[*_`\[\]()]", " ", s or "")).strip()

    @staticmethod
    def _clean_title(t: str) -> str:
        """标题净化：删掉新浪/微博标题正文里夹带的「@媒体 http://短链」及一切网址。

        病根（2026-10-09）：标题里的 URL 会作为 `[标题](url)` 的**链接文字**一起渲染 ⇒ 卡片里又露网址。
        用户诉求：关键词推送「标题即链接、绝不露网址」。
        ⚠️ 必须与云端 _newsCleanTitle **逐条同口径**（由 scripts/verify-keyword-nolink.js 锁死），
           否则「小程序测试推送」与「本地到点推送」同一份订阅两种观感。
        若清完为空（原标题本身就是一条链接）退回原样 —— 宁可难看，不可无标题。
        """
        # 第一步必须**先剥零宽字符**（U+200B 等）：新浪「微博原创」条目标题结尾普遍挂一个 U+200B，
        # 而 `\s` 不含它 ⇒ `\s*@媒体\s*$` 永远匹配不到结尾 ⇒ `@新浪新闻` 残留（与云端 _newsCleanTitle 同款）。
        raw = re.sub(r"[\u200b-\u200f\u2060\ufeff]", "", str(t or ""))
        raw = re.sub(r"\s+", " ", raw).strip()
        if not raw:
            return ""
        # 快路径：绝大多数标题既无链接也无 @媒体，直接返回
        if "http" not in raw and "@" not in raw:
            return raw
        s = re.sub(r"\s*https?://\S+", "", raw, flags=re.I)   # ① 删正文里的一切网址
        s = re.sub(r"\s*@[^\s@]{1,24}\s*$", "", s)            # ② 删因此悬在结尾的「@媒体」
        s = re.sub(r"[\s·|、,，;；\-–—]+$", "", s).strip()     # ③ 修剪结尾悬挂的分隔符
        return s or raw

    @staticmethod
    def _md_link(title: str, url: str) -> str:
        """markdown 链接：标题过 _md_safe；URL 非法就退化为纯标题文字，绝不产出残缺链接。"""
        t = KeywordFetcher._md_safe(title)
        if not t:
            return ""
        u = (url or "").strip()
        if not re.match(r"^https?://[^\s)]+$", u, re.I):
            return t
        return f"[{t}]({u})"

    @staticmethod
    def _pick_link(title: str, url: str) -> str:
        """取条目的**链接目标**：优先 url 字段；为空时从标题正文里抽 http(s) 链接。

        为什么必须有（2026-10-09 用户实报「点击文字不跳转」的根因）：
          新浪搜索的「微博原创」条目 **url 字段为空**，真实网址只以 `@媒体 http://t.cn/xxx` 的形式
          夹在标题里 ⇒ 不抽出来，_md_link 就会因 url 非法退化成**纯文字**（标题不可点）。
          http→https 归一化与云端 _kwPickLink 同款（QQ 卡片内链接以 https 最稳）。
        """
        u = str(url or "").strip()
        if not re.match(r"^https?://[^\s)]+$", u, re.I):
            m = re.search(r"https?://[^\s\u200b)\]]+", str(title or ""), re.I)
            u = m.group(0) if m else ""
        if u.startswith("http://"):
            u = "https://" + u[7:]
        return u if re.match(r"^https?://[^\s)]+$", u, re.I) else ""

    @staticmethod
    def _short_time(t) -> str:
        """时间「2026-09-26 06:00:00」→「09-26 06:00」（卡片副标题用；解析不了就原样返回，绝不编造）。"""
        s = (t or "").strip()
        m = re.match(r"^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})", s)
        return f"{m.group(2)}-{m.group(3)} {m.group(4)}:{m.group(5)}" if m else s

    @staticmethod
    def _img_md(url: str, alt: str = "封面", w: int = 0, h: int = 0) -> str:
        """产出带显式尺寸的 markdown 图片片段（QQ 手机端不声明尺寸则 0 尺寸不可见）。"""
        u = KeywordFetcher._norm_img(url)
        if not u:
            return ""
        size = f" #{w}px #{h}px" if (w > 0 and h > 0) else ""
        return f"![{alt}{size}]({u})"

    @staticmethod
    def _img_size_of(buf: bytes):
        """零依赖从图片头解析真实宽高：PNG / GIF / JPEG / WebP；解析不出来返回 None。"""
        if not buf or len(buf) < 16:
            return None
        try:
            import struct
            if buf[0] == 0x89 and buf[1] == 0x50 and buf[2] == 0x4E and buf[3] == 0x47:  # PNG
                return (struct.unpack(">I", buf[16:20])[0], struct.unpack(">I", buf[20:24])[0])
            if buf[0] == 0x47 and buf[1] == 0x49 and buf[2] == 0x46:                      # GIF
                return (struct.unpack("<H", buf[6:8])[0], struct.unpack("<H", buf[8:10])[0])
            if len(buf) >= 30 and buf[0:4] == b"RIFF" and buf[8:12] == b"WEBP":            # WebP
                fmt = buf[12:16]
                if fmt == b"VP8 ":
                    return (struct.unpack("<H", buf[26:28])[0] & 0x3FFF, struct.unpack("<H", buf[28:30])[0] & 0x3FFF)
                if fmt == b"VP8L":
                    b = struct.unpack("<I", buf[21:25])[0]
                    return ((b & 0x3FFF) + 1, ((b >> 14) & 0x3FFF) + 1)
                if fmt == b"VP8X":
                    return (struct.unpack("<I", buf[24:27] + b"\x00")[0] + 1, struct.unpack("<I", buf[27:30] + b"\x00")[0] + 1)
                return None
            if buf[0] == 0xFF and buf[1] == 0xD8:                                        # JPEG
                i = 2
                n = len(buf)
                while i + 9 < n:
                    if buf[i] != 0xFF:
                        i += 1
                        continue
                    m = buf[i + 1]
                    if m == 0xFF:
                        i += 1
                        continue
                    if m in (0x01,) or (0xD0 <= m <= 0xD9):
                        i += 2
                        continue
                    if 0xC0 <= m <= 0xCF and m not in (0xC4, 0xC8, 0xCC):
                        return (buf[i + 7] << 8 | buf[i + 8], buf[i + 5] << 8 | buf[i + 6])
                    seg = (buf[i + 2] << 8 | buf[i + 3])
                    if seg < 2:
                        break
                    i += 2 + seg
                return None
        except Exception:
            return None
        return None

    async def _cover_md(self, url: str, alt: str = "封面", kind: str = "web", budget_ms: int = 1200) -> str:
        """异步：探测封面真实尺寸 → 产出带尺寸的 markdown 片段（复刻云端 _coverMd）。

        与云端一致：预算不足 400ms 时不发请求、直接用默认尺寸；任何失败都退化为默认尺寸，
        绝不阻塞主流程、绝不产出残缺图片语法（会让整条消息发送失败）。
        """
        u = self._norm_img(url)
        if not u:
            return ""
        default = (480, 300)
        wait = min(2500, int(budget_ms or 2500))
        dim = self._cover_cache.get(u)
        if dim is None:
            if wait < 400:
                return self._img_md(u, alt, default[0], default[1])
            try:
                async with httpx.AsyncClient(timeout=min(wait / 1000.0, 3.0), follow_redirects=True) as client:
                    r = await client.get(u, headers={"User-Agent": "Mozilla/5.0", "Range": "bytes=0-65535"})
                buf = r.content[:65536]
                dim = self._img_size_of(buf)
            except Exception:
                dim = None
            if self._cover_cache_n >= 300:
                self._cover_cache.clear()
                self._cover_cache_n = 0
            self._cover_cache[u] = dim
            self._cover_cache_n += 1
        w, h = (dim if dim else default)
        return self._img_md(u, alt, w, h)

    async def build_kw_message(self, items: list, style: str = KW_STYLE_LIST,
                               used_labels: list = None, multi_kw: bool = False,
                               head: str = None, mention: str = "") -> dict:
        """构造关键词快讯消息，返回 { markdown, text, shown, style }。

        - markdown：走 msg_type=2（标题即链接、点文字跳网页；图片卡片含封面图）
        - text：纯文本降级（只给标题，**不裸贴 URL** —— 纯文本无超链接能力，故降级消息不可点，已知取舍）
        与云端 _kwBuildKwMsg 同款口径，三端必须一致。
        """
        style = KW_STYLE_CARD if str(style or "").strip() == KW_STYLE_CARD else KW_STYLE_LIST
        used_labels = used_labels or []
        head = head or "📡 **关键词快讯**"
        items = list(items or [])
        cap = KW_CARD_MAX_ITEMS if style == KW_STYLE_CARD else len(items)
        list_items = items[:min(cap, len(items))]

        # 图片卡片：并行探测封面真实尺寸（串行 3 条要十几秒）
        covers = []
        if style == KW_STYLE_CARD:
            async def _cover_or_empty(img):
                if img:
                    return await self._cover_md(img, "封面", "web", 1200)
                return ""
            covers = await asyncio.gather(*[_cover_or_empty(it[3] if len(it) > 3 else "") for it in list_items])

        md = []
        tx = []
        # RichText 载体（format=4 用）：逐条收集「序号 + 净化标题 + 真实链接」，结尾拼成 URLElem 富文本。
        #   🚨 频道论坛帖必须走 RichText 而非复用 markdown（与云端 _kwRichTextFromItems 同口径，2026-10-09 实证）：
        #     format=3 markdown 的真实文章 URL 会被平台归一化整条丢弃 ⇒ 标题变纯文字不可点；
        #     RichText 的 URLElem{url,desc} 把 URL 当原始字符串存，链接 100% 保住可点。
        rt_items = []
        # 时间行只取一次：markdown / 纯文本 / RichText 三处必须逐字一致（与云端 _kwBuildKwMsg 同款）
        now_line = "⏰ " + datetime.now().strftime("%Y-%m-%d %H:%M")
        # 帖子标题（显式给出，不靠首行猜）：纯文本正文以「1. <第一条新闻标题>」开头，
        #   交给「取首行」会把**第一条新闻**错当成帖子标题（与云端同款修复）
        title = str(head).replace("*", "").strip()
        if mention:
            md.append(mention)
            tx.append(mention)
        md.append(head)
        md.append(now_line)
        md.append("")
        # 纯文本兜底也要带抬头 + 时间：它是降级后用户唯一读得到的东西
        tx.append(title)
        tx.append(now_line)
        tx.append("")

        md_len = 0
        shown = 0
        for i, it in enumerate(list_items):
            kw = str(it[0] if len(it) > 0 else "")
            title = str(it[1] if len(it) > 1 else "")
            url = str(it[2] if len(it) > 2 else "")
            meta = it[4] if len(it) > 4 and isinstance(it[4], dict) else {}
            n = i + 1
            # 标题净化后再渲染：标题里夹带的网址正是「露网址」的唯一漏网口（与云端 _newsCleanTitle 同口径）
            clean_title = self._clean_title(title)
            # 链接目标单独取：url 为空（新浪微博原创条目）时从**原始标题**抽 t.cn 短链 ⇒ 每条都能点
            link_url = self._pick_link(title, url)
            link = self._md_link(clean_title, link_url) or self._md_safe(clean_title) or "(无标题)"
            # RichText 行：序号 +（可点 URLElem 或纯标题）。link_url 空 ⇒ 该条确实无链接可给，退化为纯标题文字。
            rt_items.append({"n": n, "title": clean_title, "url": link_url})
            # 多关键词订阅才加【关键词】前缀：单词订阅带上纯属噪音
            prefix = ("【" + self._md_safe(kw) + "】") if (multi_kw and kw) else ""
            row = f"**{n}.** {prefix}{link}"
            sub = []
            if style == KW_STYLE_CARD:
                cov = covers[i] if i < len(covers) else ""
                if cov:
                    row = cov + "\n" + row
                if meta.get("media"):
                    sub.append(self._md_safe(meta.get("media")))
                if meta.get("time"):
                    sub.append(self._short_time(meta.get("time")))
            block = row + ("\n🏷 " + " · ".join(sub) if sub else "")
            # 长度守卫：超限就停止追加条目（而不是截断字符串 —— 截断会切断 [..](..) 语法，整条发送失败）
            if md_len + len(block) > KW_MD_MAX_CHARS:
                break
            md.append(block)
            if style == KW_STYLE_CARD:
                md.append("")
            md_len += len(block)
            shown += 1
            # 纯文本降级：**不裸贴 URL**（2026-10-09 用户诉求「绝不露网址」）。
            #   代价知情：纯文本没有超链接能力 ⇒ 降级消息的标题不可点。这是明确取舍，不是遗漏。
            tx.append(f"{n}. " + (f"[{kw}] " if (multi_kw and kw) else "") + clean_title)

        md.append("")
        md.append("💡 数据来源：" + (" / ".join(used_labels) if used_labels else "未知"))
        if shown < len(list_items):
            md.append(f"（内容过长，仅展示前 {shown} 条）")
        if not tx:
            tx.append(head.replace("*", ""))
        tx.append("")
        tx.append("💡 数据来源：" + (" / ".join(used_labels) if used_labels else "未知"))
        # RichText（format=4）：把 rt_items 拼成 URLElem 富文本。字段命名与云端同款（url:{url,desc} / text:{text}）。
        rich_text = self._build_rich_text(head, now_line, mention, rt_items, used_labels)
        return {"markdown": "\n".join(md), "text": "\n".join(tx), "rich_text": rich_text,
                "title": title, "shown": shown, "style": style}

    def _build_rich_text(self, head: str, time_line: str, mention: str, rt_items: list, used_labels: list) -> str:
        """把关键词条目拼成论坛帖 RichText（format=4）JSON 字符串（与云端 _kwRichTextFromItems 同口径）。

        🚨 频道「链接可点」的唯一可靠载体（2026-10-09 实测）：
           URLElem{url,desc}（type:4）把 URL 当原始字符串存，平台归一化时不解析 markdown 语法
           ⇒ 真实文章 URL 100% 保住可点；format=3 markdown 对带特殊字符的长 URL 会整条丢弃。
           字段命名经真实发帖回读实证为 url:{url,desc}（非文档偶见的 url_elem）、text:{text}；
           官方枚举 ElemType：1 文本 / 2 图片 / 3 视频 / 4 URL。
           head/mention 里的 ** 加粗符在 RichText 里是字面字符 ⇒ 一律剥掉，对齐「渲染后去粗」观感。

        🚨🚨 **段落形态即正确性**（2026-10-09 两轮用户实报收敛后定稿）：
           ① 旧结构「文本 + URLElem 混在**同一段**」⇒ 频道帖子渲染中断、正文全空（用户实报「打开帖子没有内容」）；
           ② 现行结构「条目纯文本先铺 + URLElem 另起段落」⇒ 渲染完整、URL 可点（用户实报「推送频道成功」）。
           ⇒ 定稿契约：**URLElem 必须独占段落**，绝不与文本元素混排。

        🎯 目标观感（2026-10-09 用户诉求「点击上面的文字跳转，而不是点下面的『打开第N条』」）：
           把**条目文字本身**做成可点 URLElem（desc = 「n. 标题」）⇒ 点标题直接跳转，不再另列芯片；
           无链接的条目退化为纯文本标题段。
        """
        import json as _json
        paras = []
        def T(t):
            paras.append({"props": {}, "elems": [{"type": 1, "text": {"text": str(t if t is not None else "")}}]})
        def U(text, url):
            # URLElem：desc 即**条目文字本身** ⇒ 用户点标题文字直接跳转。必须**独占段落**（绝不与文本混排）。
            paras.append({"props": {}, "elems": [
                {"type": 4, "url": {"url": str(url), "desc": str(text)}}
            ]})
        if mention:
            T(str(mention).replace("*", ""))
        if head:
            T(str(head).replace("*", ""))
        if time_line:
            T(time_line)
        items = rt_items or []
        # 条目正文：有链接 ⇒ 整条做成可点 URLElem（文字即链接）；无链接 ⇒ 退化为纯文本标题段
        for it in items:
            line = str(it.get("n", "")) + ". " + str(it.get("title", ""))
            if it.get("url"):
                U(line, it.get("url"))
            else:
                T(line)
        if used_labels:
            T("💡 数据来源：" + " / ".join(used_labels))
        return _json.dumps({"paragraphs": paras}, ensure_ascii=False)

    # ─────────────────────────────────────────────
    # 数据源：新浪搜索（JSON，2026-10-08 实测唯一稳定可用源）
    # ─────────────────────────────────────────────
    async def fetch_sina_news(self, keyword: str, limit: int = 5) -> list:
        """新浪搜索（interface.sina.cn 结构化 JSON）。

        为什么以它为**主力源**（2026-10-08 实测）：
          微博 m.weibo.cn/api/… → 302 跳访客会话 / 432 反爬；
          百度 news.baidu.com/ns → 301 → www.baidu.com/s → 落「百度安全验证」验证码页；
          知乎 /search           → 403。
        上述三源对机房/常态化请求均被拦截，抓取恒空 ⇒ 关键词快讯长期静默空转。
        本接口实测 http=200 / application/json / result.count 上百，每条含 title+url+datetime+media。

        注意 type 取值陷阱：type=all 可用；**type=news 实测返回 403** ⇒ 固定 all。
        """
        try:
            url = "https://interface.sina.cn/homepage/search.d.json"
            params = {"type": "all", "page": "1", "q": keyword}
            headers = {
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
                "Referer": "https://interface.sina.cn/",
                "Accept": "application/json, text/plain, */*",
            }
            async with httpx.AsyncClient(timeout=10, follow_redirects=True) as client:
                resp = await client.get(url, params=params, headers=headers)
                if resp.status_code != 200:
                    return []
                data = resp.json()
            items = ((data.get("result") or {}).get("list")) or []
            results = []
            seen = set()
            for it in items:
                title = self._strip_tags(it.get("title") or it.get("origin_title") or "")
                if not title or len(title) < 4:
                    continue
                key = hashlib.md5(title.encode()).hexdigest()
                if key in seen:
                    continue
                seen.add(key)
                # 链接兜底：新浪微博原创条目的 url 字段常为空，真实网址只夹在标题里；
                # 抽不到任何可点链接则直接丢弃，避免推出「点不开」的死条（实测 #4 亚运会新闻速递）。
                link = self._pick_link(title, it.get("url") or "")
                if not link:
                    continue
                # 五元组 (kw, title, url, img, meta)；meta={media,time,intro} 取不到就是空，绝不编造。
                # 与云端 _kwItem 同款口径（前三位永不变，新增字段往后加），三端必须一致。
                results.append((
                    keyword,
                    title,
                    link,
                    self._norm_img(it.get("imgurl")),
                    {
                        "media": self._strip_tags(it.get("media") or ""),
                        "time": str(it.get("datetime") or "").strip(),
                        "intro": self._strip_tags(it.get("intro") or ""),
                    },
                ))
                if len(results) >= limit:
                    break
            return results
        except Exception as e:
            logger.warning(f"新浪搜索抓取失败 [{keyword}]: {e}")
            return []

    # ─────────────────────────────────────────────
    # 数据源：微博（结构化 API；实测 302/432，best-effort 回退）
    # ─────────────────────────────────────────────
    async def fetch_weibo(self, keyword: str, limit: int = 5) -> list:
        """微博搜索（m.weibo.cn 结构化 API）"""
        try:
            url = "https://m.weibo.cn/api/container/getIndex"
            params = {"containerid": f"100103type=1&q={keyword}", "page_type": "searchall"}
            headers = {
                "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15",
                "Referer": "https://m.weibo.cn/",
                "Accept": "application/json",
                "X-Requested-With": "XMLHttpRequest",
                "MWeibo-Pwa": "1",
            }
            async with httpx.AsyncClient(timeout=10, follow_redirects=True) as client:
                resp = await client.get(url, params=params, headers=headers)
                if resp.status_code != 200:
                    return []
                data = resp.json()
            cards = (data.get("data") or {}).get("cards") or []
            results = []
            for card in cards:
                mblog = card.get("mblog")
                if not mblog:
                    continue
                text = self._strip_tags(mblog.get("text", ""))
                mid = mblog.get("id") or mblog.get("mid")
                if not text:
                    continue
                link = mblog.get("scheme") or (f"https://m.weibo.cn/detail/{mid}" if mid else "")
                # 五元组（微博无封面图 / 来源 / 时间字段）：img 空、meta 空，与云端 _kwItem 同款口径
                results.append((keyword, text, link, "", {}))
                if len(results) >= limit:
                    break
            return results
        except Exception as e:
            logger.warning(f"微博搜索抓取失败 [{keyword}]: {e}")
            return []

    # ─────────────────────────────────────────────
    # 数据源：百度新闻（HTML best-effort）
    # ─────────────────────────────────────────────
    async def fetch_baidu_news(self, keyword: str, limit: int = 5) -> list:
        """百度新闻搜索（解析 news.baidu.com 结果页，best-effort）"""
        try:
            url = "https://news.baidu.com/ns"
            params = {"word": keyword}
            headers = {
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
                "Accept": "text/html,application/xhtml+xml",
            }
            async with httpx.AsyncClient(timeout=10, follow_redirects=True) as client:
                resp = await client.get(url, params=params, headers=headers)
                if resp.status_code != 200:
                    return []
                html = resp.text
            pairs = re.findall(r'<a[^>]+href="(https?://[^"]+)"[^>]*>([^<]{4,80})</a>', html)
            results = []
            seen = set()
            for link, title in pairs:
                title = self._strip_tags(title)
                if not title or len(title) < 4:
                    continue
                if "baidu.com" in link and "news" not in link:
                    continue
                key = hashlib.md5(title.encode()).hexdigest()
                if key in seen:
                    continue
                seen.add(key)
                # 五元组（百度新闻无封面图 / 来源 / 时间字段）：img 空、meta 空，与云端 _kwItem 同款口径
                results.append((keyword, title, link, "", {}))
                if len(results) >= limit:
                    break
            return results
        except Exception as e:
            logger.warning(f"百度新闻抓取失败 [{keyword}]: {e}")
            return []

    # ─────────────────────────────────────────────
    # 数据源：知乎（HTML best-effort）
    # ─────────────────────────────────────────────
    async def fetch_zhihu(self, keyword: str, limit: int = 5) -> list:
        """知乎搜索（解析搜索结果页，best-effort）"""
        try:
            url = "https://www.zhihu.com/search"
            params = {"type": "content", "q": keyword}
            headers = {
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
                "Accept": "text/html",
                "Referer": "https://www.zhihu.com/",
            }
            async with httpx.AsyncClient(timeout=10, follow_redirects=True) as client:
                resp = await client.get(url, params=params, headers=headers)
                if resp.status_code != 200:
                    return []
                text = resp.text
            items = re.findall(r'"title":"([^"]{4,80})"', text)
            results = []
            seen = set()
            for title in items:
                title = self._strip_tags(title)
                if not title or len(title) < 4:
                    continue
                key = hashlib.md5(title.encode()).hexdigest()
                if key in seen:
                    continue
                seen.add(key)
                # 五元组（知乎无 url / 封面图 / 来源 / 时间字段）：除标题外均空，与云端 _kwItem 同款口径
                results.append((keyword, title, "", "", {}))
                if len(results) >= limit:
                    break
            return results
        except Exception as e:
            logger.warning(f"知乎搜索抓取失败 [{keyword}]: {e}")
            return []

    # ─────────────────────────────────────────────
    # 聚合抓取（多用户版：按订阅者独立抓取，带进程内缓存避免重复外网请求）
    # ─────────────────────────────────────────────
    async def _fetch_one(self, src: str, kw: str, max_items: int, cache: dict = None) -> list:
        """按源名抓单个关键词，带 (kw, src) 缓存（缓存的是**结果**，空结果也缓存避免重复外网请求）。"""
        key = (kw, src)
        if cache is not None and key in cache:
            return cache[key]
        try:
            if src == "sina_news":
                items = await self.fetch_sina_news(kw, max_items)
            elif src == "weibo":
                items = await self.fetch_weibo(kw, max_items)
            elif src == "baidu_news":
                items = await self.fetch_baidu_news(kw, max_items)
            elif src == "zhihu":
                items = await self.fetch_zhihu(kw, max_items)
            else:
                items = []
        except Exception:
            items = []
        if cache is not None:
            cache[key] = items
        return items

    async def fetch_items(self, keywords: list, sources: list = None, max_items: int = 5, cache: dict = None) -> list:
        """抓取指定关键词+来源的条目，返回 [(keyword, title, url), ...]（抓取层，不去重）。

        cache: 跨订阅者复用同 (keyword, source) 的外网结果，避免 N 个订阅者重复抓同一词。

        双段抓取（2026-10-08 加，与云端 `_kwFetchItems2` 同款口径，两端必须一致）：
          ① 先按订阅配置的 sources 顺序抓；
          ② 全部为空 → 再用 RELIABLE_FALLBACK（sina_news）兜底抓一轮。
        理由：微博/百度/知乎对机房与常态化请求均被拦截（432 / 验证码 / 403），
        若严格只认配置源，本功能会**长期静默空转**（scheduler 拿不到内容就跳过，连日志都只有一行 info），
        这正是「关键词快讯从来不推」的根因。兜底只在「所有配置源全军覆没」时触发，不改变正常语义。
        """
        if not keywords:
            return []
        results = []
        seen_keys = set()
        used = []

        async def run(src_list: list) -> None:
            for kw in keywords:
                for src in src_list:
                    got = await self._fetch_one(src, kw, max_items, cache)
                    if got and src not in used:
                        used.append(src)
                    for it in got:
                        k = (it[0], it[1], it[2])
                        if k not in seen_keys:
                            seen_keys.add(k)
                            results.append(it)

        primary = sources or list(self.DEFAULT_SOURCES)
        await run(primary)
        if not results:
            extra = [s for s in self.RELIABLE_FALLBACK if s not in primary]
            if extra:
                logger.info(f"关键词快讯：配置来源 {primary} 均无结果，回退到可靠源 {extra} 再试一轮")
                await run(extra)
        # 留给调用方做「数据来源」如实标注（可能是兜底源）——只标注真正出数的源，不谎报配置值
        self.last_used = used
        return results

    # ─────────────────────────────────────────────
    # 去重 & 历史
    # ─────────────────────────────────────────────
    def _history_path(self) -> Path:
        return data_dir() / "keyword_alert_history.json"

    def _load_history(self) -> dict:
        try:
            p = self._history_path()
            if p.exists():
                return json.loads(p.read_text(encoding="utf-8")) or {}
        except Exception:
            pass
        return {}

    def _save_history(self, hist: dict):
        try:
            p = self._history_path()
            p.write_text(json.dumps(hist, ensure_ascii=False, indent=2), encoding="utf-8")
        except Exception as e:
            logger.warning(f"关键词快讯历史保存失败: {e}")

    def _is_new(self, hist: dict, keyword: str, title: str, url: str) -> bool:
        h = hashlib.md5(f"{keyword}|{title}|{url}".encode()).hexdigest()
        return h not in hist

    def _mark(self, hist: dict, keyword: str, title: str, url: str):
        h = hashlib.md5(f"{keyword}|{title}|{url}".encode()).hexdigest()
        hist[h] = int(time.time())
        # 仅保留最近 500 条，避免无限增长
        if len(hist) > 500:
            kept = sorted(hist.items(), key=lambda kv: kv[1])[:250]
            hist.clear()
            for k, v in kept:
                hist[k] = v

    # ── 多用户版：每个订阅者独立的去重基线（keyed by subId）──
    def _sub_history_path(self) -> Path:
        return data_dir() / "keyword_subs_history.json"

    def _load_sub_history(self) -> dict:
        try:
            p = self._sub_history_path()
            if p.exists():
                return json.loads(p.read_text(encoding="utf-8")) or {}
        except Exception:
            pass
        return {}

    def _save_sub_history(self, hist: dict):
        try:
            p = self._sub_history_path()
            p.write_text(json.dumps(hist, ensure_ascii=False, indent=2), encoding="utf-8")
        except Exception as e:
            logger.warning(f"关键词订阅历史保存失败: {e}")

    def _is_new_sub(self, sub_hist: dict, keyword: str, title: str, url: str) -> bool:
        h = hashlib.md5(f"{keyword}|{title}|{url}".encode()).hexdigest()
        return h not in sub_hist

    def _mark_sub(self, sub_hist: dict, keyword: str, title: str, url: str):
        h = hashlib.md5(f"{keyword}|{title}|{url}".encode()).hexdigest()
        sub_hist[h] = int(time.time())
        if len(sub_hist) > 500:
            kept = sorted(sub_hist.items(), key=lambda kv: kv[1])[:250]
            sub_hist.clear()
            for k, v in kept:
                sub_hist[k] = v

    # ─────────────────────────────────────────────
    # 生成报告（去重 + 跨运行防重复）
    # ─────────────────────────────────────────────
    async def _generate(self) -> str:
        cfg = config.get("keyword_alert") or {}
        keywords = cfg.get("keywords") or []
        sources = cfg.get("sources") or list(self.DEFAULT_SOURCES)
        max_items = int(cfg.get("max_items", 5))
        if not keywords:
            return ""

        hist = self._load_history()
        # 复用 fetch_items：它已内置「配置源全空 → 可靠源兜底」，删掉此处重复的抓取分支，
        # 避免这条legacy 路径与新路径各写一份抓取口径（本项目最忌讳的第二份契约）。
        raw = await self.fetch_items(keywords, sources, max_items)
        fresh = []
        for it in raw:
            kw, title, url = it[0], it[1], it[2]
            if self._is_new(hist, kw, title, url):
                fresh.append(it)
                self._mark(hist, kw, title, url)

        if not fresh:
            logger.info("关键词快讯：本次无新增内容，跳过推送")
            return ""

        # 写入历史（仅本次新增）
        self._save_history(hist)

        fresh = fresh[: max_items * len(keywords)]
        used = getattr(self, "last_used", None) or sources
        used_labels = [SOURCE_LABELS.get(s, s) for s in used]
        # 与到点订阅推送同款 markdown 格式（标题即链接、点文字跳网页；图片卡片模式同源）
        msg = await self.build_kw_message(
            fresh,
            style=KW_STYLE_LIST,
            used_labels=used_labels,
            multi_kw=len(keywords) > 1,
        )
        return msg["markdown"]

    async def build_report(self) -> str:
        """供 scheduler 动态任务调用：带运行时缓存，5 分钟内多目标共享同一份报告。

        返回空字符串表示本次无新内容，调度器会跳过推送。
        """
        now = time.time()
        if self._cache["report"] is not None and now - self._cache["ts"] < self._CACHE_TTL:
            return self._cache["report"]
        report = await self._generate()
        self._cache["ts"] = now
        self._cache["report"] = report
        return report


# 全局实例
keyword_fetcher = KeywordFetcher()
