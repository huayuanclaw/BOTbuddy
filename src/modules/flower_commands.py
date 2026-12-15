"""
花卉命令模块 - 拍照识花 / 识植物
调用百度植物识别 API
"""
import os
import logging
from pathlib import Path
from .plant_recognition import identify_plant, format_plant_result

logger = logging.getLogger(__name__)

# 小程序二维码图片路径
MINIPROGRAM_QR_PATH = os.path.join(
    os.path.dirname(os.path.dirname(os.path.dirname(__file__))),
    "assets",
    "miniprogram_qr.jpg"
)


async def cmd_identify(image_url: str = ""):
    """
    拍照识花 / 识植物（调用百度植物识别 API）
    返回: (文本, 二维码图片路径, 百科图片URL列表)
    """
    if not image_url:
        return (
            "📷 **拍照识花 / 识植物**\n"
            "━━━━━━━━━━━━━━━━\n"
            "请发送一张植物照片，我会识别花卉或植物名称！\n\n"
            "**使用方式：**\n"
            "• 直接发送图片（自动识别）\n"
            "• 或发送图片 + `/identify`\n\n"
            "💡 识别后可继续用 `/flower <问题>` 咨询养护方法\n"
            "💡 识别后可继续用 `/remind` 设置浇水提醒",
            None,
            []
        )

    try:
        result = await identify_plant(image_url=image_url)
    except Exception as e:
        return f"⚠️ 识别失败：{str(e)[:100]}", None, []

    if not result.get("success"):
        error = result.get("error", "未知错误")
        if "未配置" in error or "Key" in error or "key" in error:
            return (
                "⚠️ 百度 API Key 未配置\n\n"
                "请联系管理员完成配置后重试。"
            ), None, []
        return f"⚠️ 识别失败：{error}", None, []

    results = result.get("results", [])

    # 检查二维码图片是否存在
    qr_image = MINIPROGRAM_QR_PATH if os.path.exists(MINIPROGRAM_QR_PATH) else None
    if not qr_image:
        logger.warning(f"小程序码文件不存在: {MINIPROGRAM_QR_PATH}")

    text, baike_images = format_plant_result(results)
    logger.info(f"植物识别返回: baike_images={len(baike_images)}张, qr_image={'存在' if qr_image else '不存在'}")
    return text, qr_image, baike_images
