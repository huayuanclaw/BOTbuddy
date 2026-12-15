"""
URL 安全校验工具 - 防止 SSRF 攻击
"""
import ipaddress
import re
from urllib.parse import urlparse

# 可信的外部图片来源域名白名单
_TRUSTED_IMAGE_DOMAINS = {
    # 百度系
    "baike.baidu.com",
    "bkimg.cdn.bcebos.com",
    "baikebcs.bdimg.com",
    "img0.baidu.com",
    "img1.baidu.com",
    "img2.baidu.com",
    "img3.baidu.com",
    # QQ / 腾讯
    "gchat.qpic.cn",
    "multimedia.nt.qq.com.cn",
    "p.qpic.cn",
    # 常见 CDN
    "cdn.jsdelivr.net",
}

# 私有 / 保留 IP 段（SSRF 主要利用这些）
_PRIVATE_NETWORKS = [
    ipaddress.ip_network("10.0.0.0/8"),
    ipaddress.ip_network("172.16.0.0/12"),
    ipaddress.ip_network("192.168.0.0/16"),
    ipaddress.ip_network("127.0.0.0/8"),
    ipaddress.ip_network("169.254.0.0/16"),  # 链路本地 / 云元数据
    ipaddress.ip_network("::1/128"),
    ipaddress.ip_network("fc00::/7"),
    ipaddress.ip_network("fe80::/10"),
]


def is_safe_image_url(url: str) -> bool:
    """
    校验图片 URL 是否安全，防止 SSRF 攻击。
    规则：
      1. 必须是 http/https 协议
      2. 域名必须在白名单中，或者不是 IP 地址（非白名单域名允许，但 IP 直连不允许）
      3. 如果 host 是 IP 地址，必须不在私有网段
    """
    if not url or not isinstance(url, str):
        return False

    url = url.strip()

    # 必须以 http:// 或 https:// 开头
    if not url.startswith(("http://", "https://")):
        return False

    try:
        parsed = urlparse(url)
        host = parsed.hostname or ""
    except Exception:
        return False

    if not host:
        return False

    # 去掉端口号后检查是否为 IP 地址
    try:
        ip = ipaddress.ip_address(host)
        # 是 IP 地址 → 检查是否在私有/保留网段（含云元数据地址）
        for network in _PRIVATE_NETWORKS:
            if ip in network:
                return False
        # 公网 IP 允许（但记个日志，实际场景中可以进一步收紧）
        return True
    except ValueError:
        # 不是 IP，是域名 → 放行（域名解析结果无法在此处校验，依赖网络层防护）
        return True


def is_trusted_image_domain(url: str) -> bool:
    """严格模式：只允许白名单域名（用于百科图片等已知来源）"""
    if not url:
        return False
    try:
        parsed = urlparse(url)
        host = parsed.hostname or ""
        # 检查域名本身或其父域名是否在白名单
        for trusted in _TRUSTED_IMAGE_DOMAINS:
            if host == trusted or host.endswith("." + trusted):
                return True
        return False
    except Exception:
        return False
