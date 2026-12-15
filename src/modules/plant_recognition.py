"""
百度植物识别模块 - 拍照识花/识植物
基于百度 AI 开放平台植物识别 API
官网：https://ai.baidu.com/tech/imagerecognition/plant

使用方法：
  1. 去 https://ai.baidu.com 注册账号
  2. 创建「图像识别」应用，获取 API Key 和 Secret Key
  3. 填入 config.yaml 的 baidu.api_key 和 baidu.secret_key
  4. 重启机器人即可使用 /identify 命令

免费额度：每日有基础调用次数，足够个人用户使用
"""
import json
import time
import logging
import httpx
from pathlib import Path
from src.utils.config import config
from src.utils.logger import logger

logger = logging.getLogger(__name__)

# ─────────────────────────────────────────────────────────────────
# Access Token 管理（自动刷新）
# ─────────────────────────────────────────────────────────────────

def _get_baidu_cfg() -> dict:
    cfg = config.get("baidu") or {}
    return {
        "api_key": cfg.get("api_key", ""),
        "secret_key": cfg.get("secret_key", ""),
        "token_cache_file": cfg.get("token_cache_file", "data/baidu_token.json"),
    }


def _load_token_cache(path: str) -> dict:
    """加载缓存的 access_token"""
    try:
        p = Path(path)
        if p.exists():
            with open(p, "r", encoding="utf-8") as f:
                data = json.load(f)
                # 检查是否过期（提前5分钟视为过期）
                if data.get("expires_at", 0) > time.time() + 300:
                    return data
    except Exception:
        pass
    return {}


def _save_token_cache(path: str, token: str, expires_in: int):
    """保存 access_token 到缓存"""
    try:
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            json.dump({
                "access_token": token,
                "expires_at": time.time() + expires_in
            }, f)
    except Exception as e:
        logger.warning(f"保存百度 token 缓存失败: {e}")


async def get_access_token() -> str:
    """
    获取百度 AI access_token，自动缓存，过期自动刷新
    :return: access_token 字符串
    :raises: ValueError 如果未配置 API Key
    """
    cfg = _get_baidu_cfg()
    api_key = cfg["api_key"]
    secret_key = cfg["secret_key"]

    if not api_key or not secret_key:
        raise ValueError("百度 AI API Key 未配置，请先在 config.yaml 中填写 baidu.api_key 和 baidu.secret_key")

    # 先尝试加载缓存
    cached = _load_token_cache(cfg["token_cache_file"])
    if cached.get("access_token"):
        logger.debug("使用缓存的百度 access_token")
        return cached["access_token"]

    # 向百度获取新 token
    url = "https://aip.baidubce.com/oauth/2.0/token"
    params = {
        "grant_type": "client_credentials",
        "client_id": api_key,
        "client_secret": secret_key,
    }

    logger.info("正在获取百度 AI access_token...")
    async with httpx.AsyncClient(timeout=15) as client:
        resp = await client.post(url, params=params)
        data = resp.json()

    if "access_token" not in data:
        err = data.get("error_description", str(data))
        logger.error(f"获取百度 token 失败: {err}")
        raise RuntimeError(f"获取百度 access_token 失败: {err}")

    token = data["access_token"]
    expires_in = data.get("expires_in", 2592000)  # 默认30天
    _save_token_cache(cfg["token_cache_file"], token, expires_in)
    logger.info(f"百度 access_token 获取成功，有效期 {expires_in} 秒")
    return token


# ─────────────────────────────────────────────────────────────────
# 植物识别
# ─────────────────────────────────────────────────────────────────

async def identify_plant(image_url: str = None, image_base64: str = None) -> dict:
    """
    调用百度植物识别 API

    参数（二选一）：
      image_url    - 图片完整 URL（推荐，从 QQ 消息获取）
      image_base64 - 图片 base64 编码字符串

    返回：
      成功：{"success": True, "results": [...]}
      失败：{"success": False, "error": "错误信息"}
    """
    if not image_url and not image_base64:
        return {"success": False, "error": "未提供图片 URL 或 base64 数据"}

    try:
        token = await get_access_token()
    except Exception as e:
        return {"success": False, "error": str(e)}

    request_url = f"https://aip.baidubce.com/rest/2.0/image-classify/v1/plant?access_token={token}"

    headers = {"Content-Type": "application/x-www-form-urlencoded"}

    payload = {}
    if image_url:
        payload["url"] = image_url
    else:
        payload["image"] = image_base64

    logger.info(f"正在识别植物，图片来源: {'URL' if image_url else 'base64'}...")

    try:
        async with httpx.AsyncClient(timeout=30, follow_redirects=True) as client:
            resp = await client.post(request_url, data=payload, headers=headers)
            data = resp.json()
    except Exception as e:
        logger.error(f"百度植物识别请求失败: {e}")
        return {"success": False, "error": f"网络请求失败: {str(e)}"}

    # 检查错误码
    if "log_id" not in data:
        error_msg = data.get("error_msg", data.get("error", "未知错误"))
        logger.warning(f"百度植物识别返回错误: {error_msg}")
        return {"success": False, "error": error_msg}

    results = data.get("result", [])
    if not results:
        return {"success": True, "results": [], "raw": data}

    logger.info(f"植物识别成功，找到 {len(results)} 个候选结果")
    return {"success": True, "results": results, "raw": data}


# ─────────────────────────────────────────────────────────────────
# 结果格式化
# ─────────────────────────────────────────────────────────────────

def format_plant_result(results: list, top_n: int = 3) -> tuple:
    """
    将识别结果格式化为友好文本

    :param results: 百度 API 返回的 result 数组
    :param top_n: 显示前 N 个结果（默认3）
    :return: (文本, 百科图片URL列表)
    """
    if not results:
        return (
            "🤔 未能在图片中识别到植物，请尝试：\n1. 确保图片中有清晰的植物\n2. 拍摄时光线充足\n3. 尽量拍摄植物整体而非局部特写",
            []
        )

    lines = ["🌿 **拍照识花 / 植物识别结果**\n"]
    baike_images = []  # 收集百科图片URL

    for i, item in enumerate(results[:top_n]):
        name = item.get("name", "未知")
        score = item.get("score", 0)
        # 转换为百分比
        pct = f"{score * 100:.1f}%" if score else "未知"
        baike = item.get("baike_info", {})

        lines.append(f"**{i+1}. {name}**（置信度：{pct}）")

        # 百科信息
        if baike:
            # 百科描述
            desc = baike.get("description", "")
            if desc:
                # 截取前150字，更完整
                desc_short = desc[:150] + "..." if len(desc) > 150 else desc
                lines.append(f"\n📖 {desc_short}")

            # 百科链接
            baike_url = baike.get("baike_url", "")
            if baike_url:
                lines.append(f"🔗 百度百科：{baike_url}")

            # 百科图片 - 收集起来用于发送
            img_url = baike.get("image_url", "")
            if img_url:
                baike_images.append(img_url)
                lines.append(f"🖼️ 百科图片已发送")

            # 其他信息
            from_who = baike.get("from_who", "")
            if from_who:
                lines.append(f"📚 来源：{from_who}")

        if i < top_n - 1:
            lines.append("\n" + "─" * 20 + "\n")  # 分隔线

    # 提示
    if len(results) > top_n:
        lines.append(f"\n💡 还有 {len(results) - top_n} 个候选植物，可上传更清晰图片重新识别")

    # 小程序入口提示（图片可能发送失败，加上文字入口）
    lines.append("\n" + "─" * 20)
    lines.append("🌸 **想看更多花卉百科？**\n")
    lines.append("在微信搜索 **「BOTbuddy」** 小程序\n")
    lines.append("输入花名即可查询详细养护指南！")

    return "\n".join(lines), baike_images
