"""
AI 画图模块 - 基于 pollinations.ai（免费 Stable Diffusion）
支持：文生图、风格选择、尺寸选择
"""
import hashlib
import base64
import httpx
from pathlib import Path
from src.utils.logger import logger


class ImageGenerator:
    """AI 画图客户端"""

    # pollinations.ai 的公共图片 URL 格式
    BASE_URL = "https://image.pollinations.ai/prompt"

    @staticmethod
    def _make_url(prompt: str, width: int = 1024, height: int = 1024,
                  seed: int = None, model: str = "flux") -> str:
        """构建图片生成 URL"""
        import urllib.parse
        encoded = urllib.parse.quote(prompt.strip())
        params = f"?width={width}&height={height}&model={model}&nologo=true"
        if seed is not None:
            params += f"&seed={seed}"
        return f"{ImageGenerator.BASE_URL}/{encoded}{params}"

    @staticmethod
    async def generate_and_upload(openid: str, prompt: str,
                                   width: int = 1024, height: int = 1024) -> dict:
        """
        生成图片并上传到 QQ，返回 {"file_info": "...", "url": "..."}
        :return: 失败返回 {"error": "..."}
        """
        from src.modules.bot_api import bot_api

        try:
            # 1. 生成图片
            img_url = ImageGenerator._make_url(prompt, width=width, height=height)
            logger.info(f"生成图片: {prompt[:50]} -> {img_url[:80]}")

            async with httpx.AsyncClient(timeout=60, follow_redirects=True) as client:
                resp = await client.get(img_url)
                if resp.status_code != 200:
                    return {"error": f"图片生成失败，状态码: {resp.status_code}"}

                image_bytes = resp.content
                if len(image_bytes) < 1000:
                    return {"error": "生成的图片数据异常"}

            # 2. base64 编码
            b64_data = base64.b64encode(image_bytes).decode("ascii")

            # 3. 上传到 QQ 获取 file_info
            upload_result = await bot_api.upload_file(
                openid=openid,
                file_type=1,       # 1 = 图片
                file_data=b64_data
            )
            logger.info(f"图片上传结果: {upload_result}")

            if upload_result.get("code") != 0 and not upload_result.get("file_info"):
                return {"error": f"上传失败: {upload_result.get('message', '未知错误')}"}

            return {
                "file_info": upload_result.get("file_info", ""),
                "prompt": prompt,
                "size": f"{width}x{height}"
            }

        except Exception as e:
            logger.error(f"AI 画图异常: {e}")
            return {"error": str(e)[:100]}

    @staticmethod
    def make_prompt(raw: str) -> str:
        """
        解析用户的画图指令，提取出纯 prompt
        格式：/draw <提示词> [--16:9] [--竖] [--方]
        """
        raw = raw.strip()
        # 去掉命令前缀
        for prefix in ["/draw", "/画", "/画图", "画"]:
            if raw.startswith(prefix):
                raw = raw[len(prefix):].strip()

        # 解析尺寸参数
        width, height = 1024, 1024
        if "--16:9" in raw or "--横" in raw:
            width, height = 1280, 720
            raw = raw.replace("--16:9", "").replace("--横", "")
        elif "--竖" in raw:
            width, height = 768, 1344
            raw = raw.replace("--竖", "")
        elif "--方" in raw:
            width, height = 1024, 1024
            raw = raw.replace("--方", "")

        prompt = raw.strip().strip(",，、;；")
        return prompt, width, height


# 全局实例
image_generator = ImageGenerator()
