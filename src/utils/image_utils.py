"""
图片发送工具模块 - 统一处理图片上传和发送
消除 command_handlers 和 message_handler 中的重复代码
"""
import base64
import uuid
from typing import Optional, Tuple
import httpx

from src.modules.bot_api import bot_api
from src.utils.logger import logger
from src.utils.url_safety import is_safe_image_url


async def upload_and_send_image(
    openid: str,
    image_data: bytes,
    content: str = "",
    scene: str = "c2c",
    extra_params: dict = None
) -> Tuple[bool, str]:
    """
    上传图片并发送消息
    
    Args:
        openid: 用户 openid
        image_data: 图片二进制数据
        content: 附加文字内容
        scene: 场景 (c2c, channel, group, direct)
        extra_params: 额外参数 (如 channel_id, group_openid 等)
    
    Returns:
        (success, message) - 是否成功，消息
    """
    try:
        # 转为 base64
        image_base64 = base64.b64encode(image_data).decode("utf-8")
        
        # 上传图片
        file_info = await bot_api.upload_file(
            openid=openid,
            file_type=1,  # 1=图片
            file_data=image_base64
        )
        
        media = {"file_info": file_info.get("file_info", "")}
        client_msg_id = str(uuid.uuid4())
        
        # 根据场景发送
        if scene == "c2c":
            await bot_api.send_c2c_message(
                openid, content=content, media=media,
                client_msg_id=client_msg_id
            )
        elif scene == "channel":
            channel_id = extra_params.get("channel_id", "") if extra_params else ""
            await bot_api.send_channel_message(
                channel_id, content, media=media
            )
        elif scene == "group":
            group_openid = extra_params.get("group_openid", "") if extra_params else ""
            await bot_api.send_group_message(
                group_openid, content=content, media=media
            )
        else:
            return False, f"不支持的场景: {scene}"
        
        return True, "发送成功"
        
    except Exception as e:
        logger.error(f"上传并发送图片失败: {e}")
        return False, str(e)


async def send_local_image(
    openid: str,
    image_path: str,
    content: str = "",
    scene: str = "c2c",
    extra_params: dict = None
) -> Tuple[bool, str]:
    """
    发送本地图片文件
    
    Args:
        openid: 用户 openid
        image_path: 本地图片路径
        content: 附加文字内容
        scene: 场景
        extra_params: 额外参数
    
    Returns:
        (success, message)
    """
    try:
        with open(image_path, "rb") as f:
            image_data = f.read()
        
        return await upload_and_send_image(
            openid, image_data, content, scene, extra_params
        )
        
    except FileNotFoundError:
        logger.error(f"图片文件不存在: {image_path}")
        return False, "图片文件不存在"
    except Exception as e:
        logger.error(f"发送本地图片失败: {e}")
        return False, str(e)


async def send_url_image(
    openid: str,
    image_url: str,
    content: str = "",
    scene: str = "c2c",
    extra_params: dict = None,
    timeout: int = 15
) -> Tuple[bool, str]:
    """
    发送网络图片（下载后上传）
    
    Args:
        openid: 用户 openid
        image_url: 图片 URL
        content: 附加文字内容
        scene: 场景
        extra_params: 额外参数
        timeout: 下载超时（秒）
    
    Returns:
        (success, message)
    """
    try:
        # SSRF 防护
        if not is_safe_image_url(image_url):
            logger.warning(f"拒绝不安全的图片 URL: {image_url[:80]}")
            return False, "不安全的图片 URL"
        
        # 下载图片
        async with httpx.AsyncClient(timeout=timeout) as client:
            resp = await client.get(image_url)
            if resp.status_code != 200:
                return False, f"下载失败: HTTP {resp.status_code}"
            
            image_data = resp.content
        
        return await upload_and_send_image(
            openid, image_data, content, scene, extra_params
        )
        
    except httpx.TimeoutException:
        logger.error(f"下载图片超时: {image_url[:50]}")
        return False, "下载超时"
    except Exception as e:
        logger.error(f"发送网络图片失败: {e}")
        return False, str(e)


async def send_multiple_images(
    openid: str,
    image_urls: list[str],
    content_prefix: str = "📷 图片",
    scene: str = "c2c",
    extra_params: dict = None,
    max_images: int = 3
) -> int:
    """
    批量发送网络图片
    
    Args:
        openid: 用户 openid
        image_urls: 图片 URL 列表
        content_prefix: 内容前缀
        scene: 场景
        extra_params: 额外参数
        max_images: 最大发送数量
    
    Returns:
        成功发送的图片数量
    """
    success_count = 0
    
    for i, url in enumerate(image_urls[:max_images]):
        success, _ = await send_url_image(
            openid, url,
            content=f"{content_prefix} {i+1}",
            scene=scene,
            extra_params=extra_params
        )
        if success:
            success_count += 1
    
    return success_count
