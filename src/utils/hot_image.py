"""
热搜图片渲染模块
使用 Pillow 将热搜列表渲染成好看的图片，风格接近微博热搜截图
"""
import io
import textwrap
from datetime import datetime
from typing import Optional

from PIL import Image, ImageDraw, ImageFont

# ─── 字体配置 ────────────────────────────────────────────────────────────────
# 优先使用微软雅黑，回退 SimHei
_FONT_PATHS = [
    "C:/Windows/Fonts/msyh.ttc",
    "C:/Windows/Fonts/msyhbd.ttc",
    "C:/Windows/Fonts/simhei.ttf",
    "C:/Windows/Fonts/simsun.ttc",
]


def _get_font(size: int, bold: bool = False) -> ImageFont.FreeTypeFont:
    """加载字体，自动回退"""
    candidates = [
        "C:/Windows/Fonts/msyhbd.ttc" if bold else "C:/Windows/Fonts/msyh.ttc",
    ] + _FONT_PATHS
    for path in candidates:
        try:
            return ImageFont.truetype(path, size)
        except (IOError, OSError):
            continue
    return ImageFont.load_default()


# ─── 颜色配置 ────────────────────────────────────────────────────────────────
BG_COLOR       = (255, 255, 255)      # 白色背景
HEADER_BG      = (250, 120, 32)       # 微博橙
HEADER_TEXT    = (255, 255, 255)
TITLE_TEXT     = (30, 30, 30)         # 正文黑
RANK_COLORS    = {
    1: (255, 60,  60),                # 🔴 第1
    2: (255, 140, 0),                 # 🟠 第2
    3: (255, 200, 0),                 # 🟡 第3
}
RANK_DEFAULT   = (180, 180, 180)      # 其余灰色
TAG_COLORS = {
    "爆": (255, 50,  50),
    "热": (255, 140, 0),
    "新": (82,  162, 255),
}
DIVIDER_COLOR  = (230, 230, 230)
FOOTER_TEXT    = (160, 160, 160)
ROW_BG_ALT     = (248, 248, 248)      # 隔行背景


def _draw_rounded_rect(draw: ImageDraw.ImageDraw, xy, radius: int, fill):
    """绘制圆角矩形"""
    x0, y0, x1, y1 = xy
    draw.rectangle([x0 + radius, y0, x1 - radius, y1], fill=fill)
    draw.rectangle([x0, y0 + radius, x1, y1 - radius], fill=fill)
    draw.ellipse([x0, y0, x0 + radius * 2, y0 + radius * 2], fill=fill)
    draw.ellipse([x1 - radius * 2, y0, x1, y0 + radius * 2], fill=fill)
    draw.ellipse([x0, y1 - radius * 2, x0 + radius * 2, y1], fill=fill)
    draw.ellipse([x1 - radius * 2, y1 - radius * 2, x1, y1], fill=fill)


def render_weibo_hot(items: list, platform: str = "微博热搜") -> bytes:
    """
    将热搜列表渲染为 PNG 图片字节

    Args:
        items: 热搜条目列表，格式 "1. 标题" 或 "1. 标题 [爆]"
        platform: 平台名称，显示在标题栏

    Returns:
        PNG 图片的 bytes
    """
    # ── 尺寸 ─────────────────────────────────────────────────────────────────
    W = 560               # 图片宽度
    PAD_X = 24            # 左右内边距
    HEADER_H = 64         # 标题栏高度
    ROW_H = 54            # 每行高度
    FOOTER_H = 36         # 底部高度
    n = len(items)
    H = HEADER_H + ROW_H * n + FOOTER_H + 8

    img = Image.new("RGB", (W, H), BG_COLOR)
    draw = ImageDraw.Draw(img)

    # ── 字体 ─────────────────────────────────────────────────────────────────
    font_title  = _get_font(20, bold=True)
    font_header = _get_font(18, bold=True)
    font_item   = _get_font(17)
    font_rank   = _get_font(16, bold=True)
    font_tag    = _get_font(12, bold=True)
    font_footer = _get_font(13)

    # ── 标题栏 ────────────────────────────────────────────────────────────────
    draw.rectangle([0, 0, W, HEADER_H], fill=HEADER_BG)
    # 火焰图标 + 标题
    now_str = datetime.now().strftime("%m/%d %H:%M")
    header_text = f"🔥 {platform} · {now_str}"
    draw.text((PAD_X, 20), header_text, font=font_header, fill=HEADER_TEXT)

    # ── 分割线 ────────────────────────────────────────────────────────────────
    draw.line([0, HEADER_H, W, HEADER_H], fill=DIVIDER_COLOR, width=2)

    # ── 条目行 ────────────────────────────────────────────────────────────────
    for i, item in enumerate(items):
        y = HEADER_H + i * ROW_H

        # 隔行背景
        if i % 2 == 1:
            draw.rectangle([0, y, W, y + ROW_H], fill=ROW_BG_ALT)

        # 解析序号 + 内容
        parts = item.split(". ", 1)
        try:
            rank = int(parts[0].strip())
            text = parts[1].strip() if len(parts) > 1 else item
        except ValueError:
            rank = i + 1
            text = item

        # 排名气泡
        rank_color = RANK_COLORS.get(rank, RANK_DEFAULT)
        bubble_x = PAD_X
        bubble_y = y + (ROW_H - 28) // 2
        _draw_rounded_rect(draw, [bubble_x, bubble_y, bubble_x + 28, bubble_y + 28], 5, rank_color)
        rank_str = str(rank)
        bbox = draw.textbbox((0, 0), rank_str, font=font_rank)
        rw, rh = bbox[2] - bbox[0], bbox[3] - bbox[1]
        draw.text(
            (bubble_x + (28 - rw) // 2, bubble_y + (28 - rh) // 2 - 1),
            rank_str, font=font_rank, fill=(255, 255, 255)
        )

        # 分离末尾标签（如 [爆] [热] [新]）
        tag = ""
        display_text = text
        for kw in ("爆", "热", "新"):
            if text.endswith(f"[{kw}]") or text.endswith(f" [{kw}]"):
                display_text = text.rstrip(f" [{kw}]").rstrip(f"[{kw}]").rstrip()
                tag = kw
                break

        # 文字截断（避免超宽）
        max_text_w = W - PAD_X * 2 - 38 - 10  # 留给序号泡 + 标签
        # 用 textlength 估算，中文字符约 17px
        max_chars = max_text_w // 17
        if len(display_text) > max_chars:
            display_text = display_text[:max_chars - 1] + "…"

        text_x = bubble_x + 38
        text_y = y + (ROW_H - 20) // 2
        draw.text((text_x, text_y), display_text, font=font_item, fill=TITLE_TEXT)

        # 末尾标签小徽章
        if tag:
            tag_color = TAG_COLORS.get(tag, (200, 200, 200))
            # 估算标签位置
            try:
                txt_w = draw.textlength(display_text, font=font_item)
            except Exception:
                txt_w = len(display_text) * 17
            tag_x = text_x + int(txt_w) + 6
            tag_y = text_y + 3
            _draw_rounded_rect(draw, [tag_x, tag_y, tag_x + 22, tag_y + 17], 4, tag_color)
            draw.text((tag_x + 3, tag_y + 1), tag, font=font_tag, fill=(255, 255, 255))

        # 行底分割线
        draw.line([PAD_X, y + ROW_H - 1, W - PAD_X, y + ROW_H - 1],
                  fill=DIVIDER_COLOR, width=1)

    # ── 底部页脚 ──────────────────────────────────────────────────────────────
    footer_y = HEADER_H + n * ROW_H + 10
    footer_text = "数据来源：新浪微博  ·  BOTbuddy QQ 机器人"
    draw.text((PAD_X, footer_y), footer_text, font=font_footer, fill=FOOTER_TEXT)

    # ── 导出 PNG bytes ─────────────────────────────────────────────────────────
    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


def render_zhihu_hot(items: list) -> bytes:
    """知乎热榜图片（蓝色主题）"""
    return _render_generic_hot(
        items,
        platform="知乎热榜",
        header_bg=(30, 115, 193),
        footer_text="数据来源：知乎  ·  BOTbuddy QQ 机器人"
    )


def _render_generic_hot(
    items: list,
    platform: str,
    header_bg=(30, 115, 193),
    footer_text: str = ""
) -> bytes:
    """通用热榜渲染（可复用于知乎等）"""
    W = 560
    PAD_X = 24
    HEADER_H = 64
    ROW_H = 54
    FOOTER_H = 36
    n = len(items)
    H = HEADER_H + ROW_H * n + FOOTER_H + 8

    img = Image.new("RGB", (W, H), BG_COLOR)
    draw = ImageDraw.Draw(img)

    font_header = _get_font(18, bold=True)
    font_item   = _get_font(17)
    font_rank   = _get_font(16, bold=True)
    font_footer = _get_font(13)

    now_str = datetime.now().strftime("%m/%d %H:%M")
    draw.rectangle([0, 0, W, HEADER_H], fill=header_bg)
    draw.text((PAD_X, 20), f"🔥 {platform} · {now_str}", font=font_header, fill=HEADER_TEXT)
    draw.line([0, HEADER_H, W, HEADER_H], fill=DIVIDER_COLOR, width=2)

    for i, item in enumerate(items):
        y = HEADER_H + i * ROW_H
        if i % 2 == 1:
            draw.rectangle([0, y, W, y + ROW_H], fill=ROW_BG_ALT)

        parts = item.split(". ", 1)
        try:
            rank = int(parts[0].strip())
            text = parts[1].strip() if len(parts) > 1 else item
        except ValueError:
            rank = i + 1
            text = item

        rank_color = RANK_COLORS.get(rank, RANK_DEFAULT)
        bx, by = PAD_X, y + (ROW_H - 28) // 2
        _draw_rounded_rect(draw, [bx, by, bx + 28, by + 28], 5, rank_color)
        rs = str(rank)
        bbox = draw.textbbox((0, 0), rs, font=font_rank)
        rw, rh = bbox[2] - bbox[0], bbox[3] - bbox[1]
        draw.text((bx + (28 - rw) // 2, by + (28 - rh) // 2 - 1), rs, font=font_rank, fill=(255, 255, 255))

        max_chars = (W - PAD_X * 2 - 38 - 10) // 17
        if len(text) > max_chars:
            text = text[:max_chars - 1] + "…"
        draw.text((bx + 38, y + (ROW_H - 20) // 2), text, font=font_item, fill=TITLE_TEXT)
        draw.line([PAD_X, y + ROW_H - 1, W - PAD_X, y + ROW_H - 1], fill=DIVIDER_COLOR, width=1)

    footer_y = HEADER_H + n * ROW_H + 10
    draw.text((PAD_X, footer_y), footer_text or f"BOTbuddy QQ 机器人", font=font_footer, fill=FOOTER_TEXT)

    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    return buf.getvalue()
