"""
将 BOTbuddy 本地配置「播种」进 CloudBase 云数据库，作为小程序与管理后端的初始同步点。

用途：
- 桌面控制面板当前使用 config.yaml / data/*.json。
- 运行本脚本后，云函数 qq-bot-api 管理的集合（bot_config / auto_reply_rules / schedules / group_settings）
  将包含与本地一致的初始数据，小程序打开即可看到与控制面板相同的内容。
- 此后两端都经云函数读写，保持同步。

用法：
  python scripts/seed_cloud_config.py
  python scripts/seed_cloud_config.py --config config.prod.yaml   # 生产配置

依赖：MINIPROGRAM_API_URL 指向已部署的 qq-bot-api 云函数 HTTP 网关（见 .env）。
"""
import argparse
import asyncio
import os
import sys

import yaml

# 允许以脚本方式直接运行（不依赖 installed package）
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from src.modules.miniprogram_api import MiniProgramAPI  # noqa: E402


def load_config(path: str) -> dict:
    with open(path, "r", encoding="utf-8") as f:
        return yaml.safe_load(f)


async def seed(api: MiniProgramAPI, cfg: dict):
    print("→ 播种 bot/info ...")
    bot = cfg.get("bot", {})
    ai = cfg.get("ai", {})
    group = cfg.get("group", {})
    channel = cfg.get("channel", {})
    await api._post("bot/update", {
        "botName": "BOTbuddy",
        "environment": bot.get("environment", "sandbox"),
        "aiProvider": ai.get("provider", "hunyuan"),
        "rateLimit": cfg.get("rate_limit", {}),
        "logging": {"level": cfg.get("logging", {}).get("level", "INFO")},
        "intents": cfg.get("intents", {}),
        "groupDefaults": {
            "welcomeEnabled": group.get("welcome_enabled", True),
            "groupName": group.get("group_name", ""),
            "welcomeMessage": group.get("welcome_message", ""),
            "leaveEnabled": group.get("leave_enabled", True),
            "leaveMessage": group.get("leave_message", ""),
        },
        "channelAdmin": {
            "enabled": channel.get("admin", {}).get("enabled", True),
            "allowedUserIds": channel.get("admin", {}).get("allowed_user_ids", []),
            "defaultMuteSeconds": channel.get("admin", {}).get("default_mute_seconds", 600),
        },
    })

    print("→ 播种 自动回复规则 (keywords) ...")
    for kw in cfg.get("keywords", []) or []:
        await api._post("autoreply/create", {
            "pattern": kw.get("pattern", ""),
            "reply": kw.get("reply", ""),
            "isRegex": bool(kw.get("is_regex", False)),
        })

    print("→ 播种 定时推送任务 (schedules) ...")
    for s in cfg.get("schedules", []) or []:
        await api._post("schedules/upsert", {
            "id": s.get("id", ""),
            "cron": s.get("cron", ""),
            "enabled": bool(s.get("enabled", False)),
            "targetType": s.get("target_type", "group"),
            "targetId": s.get("target_id", ""),
            "message": s.get("message", ""),
            "city": s.get("city", ""),
        })

    print("→ 播种 群默认设置 ...")
    await api._post("group/defaults", {
        "welcomeEnabled": group.get("welcome_enabled", True),
        "groupName": group.get("group_name", ""),
        "welcomeMessage": group.get("welcome_message", ""),
        "leaveEnabled": group.get("leave_enabled", True),
        "leaveMessage": group.get("leave_message", ""),
    })

    print("✅ 播种完成。小程序现在应能看到与控制面板一致的初始配置。")


def main():
    parser = argparse.ArgumentParser()
    default_cfg = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "config.yaml")
    parser.add_argument("--config", default=default_cfg, help="要播种的配置文件路径")
    args = parser.parse_args()

    if not os.path.exists(args.config):
        print(f"❌ 找不到配置文件: {args.config}")
        sys.exit(1)

    cfg = load_config(args.config)
    api = MiniProgramAPI()
    print(f"目标云函数: {api.api_url}")
    asyncio.run(seed(api, cfg))


if __name__ == "__main__":
    main()
