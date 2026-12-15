"""
QQ 机器人主入口
启动顺序：
  1. 加载配置（自动加载 .env）
  2. 初始化日志
  3. 获取首个 Token
  4. 启动定时调度器
  5. 注册事件处理器
  6. 启动 WebSocket 网关
"""
import asyncio
import sys
import os
import logging
import psutil

# 确保项目根目录在 Python 路径中（打包态用 sys.executable 目录，更稳）
if getattr(sys, "frozen", False):
    PROJECT_ROOT = os.path.dirname(os.path.abspath(sys.executable))
else:
    PROJECT_ROOT = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, PROJECT_ROOT)

from src.utils.config import config
from src.utils.logger import setup_logger

# 在导入命令处理器之前先加载配置：装饰器执行时即按 config.modules 开关
# 做「注册期剔除」，保证关闭的模块命令不会进入分发表。
config.load()

# 模块级 logger（供顶层函数使用）
logger = logging.getLogger("qq_bot")
from src.modules.token_manager import token_manager
from src.modules.gateway import gateway
from src.modules.scheduler import scheduler
from src.modules.reminder import init_reminder
from src.modules.bot_api import bot_api
from src.handlers.message_handler import (
    on_at_message_create,
    on_group_at_message_create,
    on_c2c_message_create,
    on_direct_message_create
)
from src.modules.group_features import (
    on_group_member_increase,
    on_group_member_decrease,
    on_group_add_robot,
    on_group_del_robot,
    on_group_msg_receive,
    on_group_msg_reject,
    on_group_join_request,
    on_subscribe_message_status,
)
import src.modules.keyword_subscribe_cmd  # 关键词订阅自助命令（@router.command 注册，import 即生效）
from src.modules.channel_features import (
    # 频道结构
    on_guild_create, on_guild_update, on_guild_delete,
    on_channel_create, on_channel_update, on_channel_delete,
    # 频道成员
    on_guild_member_add, on_guild_member_remove, on_guild_member_update,
    # 消息（频道全部 / 撤回）
    on_message_create, on_message_delete,
    on_public_message_delete, on_direct_message_delete,
    # 表态
    on_message_reaction_add, on_message_reaction_remove,
    # 审核
    on_message_audit_pass, on_message_audit_reject,
    # 论坛（频道内）
    on_forum_thread_create, on_forum_thread_update, on_forum_thread_delete,
    on_forum_post_create, on_forum_post_delete,
    on_forum_reply_create, on_forum_reply_delete,
    # 公域论坛
    on_open_forum_thread_create, on_open_forum_thread_update, on_open_forum_thread_delete,
    on_open_forum_post_create, on_open_forum_post_delete,
    on_open_forum_reply_create, on_open_forum_reply_delete,
    # 音频
    on_audio_start, on_audio_finish,
    on_audio_on_mic, on_audio_off_mic,
    # 互动
    on_interaction_create,
)

# 加载插件命令（各 src/modules/<name> 包入口自注册，按 config.modules 门禁）
from src.modules.plugin_loader import load_plugins
load_plugins()


async def main():
    # ─── 1. 配置加载 ──────────────────────────────────────────
    # 注意：config.load() 已在模块导入期（文件顶部）执行，命令装饰器的
    # 「注册期剔除」依赖此时已加载的 config.modules。此处仅重新加载
    # 依赖 config 的模块级常量与规则。

    # 1.4 重新加载 community 模块的 key 常量（修复 import 顺序问题：
    #     community_features 在上面 import 时 config 还是空，需 load 后手动 reload）
    from src.modules.community_features import reload_keys
    reload_keys()

    # 1.5 重新加载关键词规则（config 加载后才能读取）
    from src.modules.keyword_matcher import keyword_matcher
    keyword_matcher.reload()

    # ─── 2. 初始化日志 ────────────────────────────────────────
    log_cfg = config.get("logging", default={})
    logger = setup_logger(
        name="qq_bot",
        level=config.log_level,
        log_file=config.log_file,
        max_size_mb=log_cfg.get("max_size_mb", 10),
        backup_count=log_cfg.get("backup_count", 3)
    )
    logger.info("=" * 60)
    logger.info("  QQ Bot 启动中...")
    logger.info(f"  环境: {config.environment}")
    logger.info(f"  API Base: {config.api_base}")
    logger.info(f"  Intents: {config.intents} (0b{config.intents:032b})")
    logger.info("=" * 60)

    # ─── 3. 预先获取 Token ────────────────────────────────────
    logger.info("正在获取 access_token...")
    await token_manager.get_token()
    logger.info("Token 获取成功")

    # ─── 4. 注册事件处理器 ────────────────────────────────────
    # ── 频道消息事件 ──
    gateway.register("AT_MESSAGE_CREATE", on_at_message_create)
    gateway.register("MESSAGE_CREATE", on_message_create)        # 频道内全部消息（仅日志）
    gateway.register("MESSAGE_DELETE", on_message_delete)        # 频道消息撤回
    gateway.register("PUBLIC_MESSAGE_DELETE", on_public_message_delete)   # 公域消息撤回

    # ── 群聊消息事件 ──
    gateway.register("GROUP_AT_MESSAGE_CREATE", on_group_at_message_create)
    # QQ 实际下发的群 @ 消息事件名也可能是 GROUP_MESSAGE_CREATE（部分接口/版本以该名下发），
    # 两者都注册到群 @ handler，避免事件名不匹配导致群 @ 被丢进「未注册事件」分支。
    gateway.register("GROUP_MESSAGE_CREATE", on_group_at_message_create)

    # ── 私聊消息事件 ──
    gateway.register("C2C_MESSAGE_CREATE", on_c2c_message_create)
    gateway.register("DIRECT_MESSAGE_CREATE", on_direct_message_create)
    gateway.register("DIRECT_MESSAGE_DELETE", on_direct_message_delete)   # 频道私信撤回

    # ── 频道结构事件 ──
    gateway.register("GUILD_CREATE", on_guild_create)
    gateway.register("GUILD_UPDATE", on_guild_update)
    gateway.register("GUILD_DELETE", on_guild_delete)
    gateway.register("CHANNEL_CREATE", on_channel_create)
    gateway.register("CHANNEL_UPDATE", on_channel_update)
    gateway.register("CHANNEL_DELETE", on_channel_delete)

    # ── 频道成员事件（含欢迎 / 离开） ──
    gateway.register("GUILD_MEMBER_ADD", on_guild_member_add)
    gateway.register("GUILD_MEMBER_REMOVE", on_guild_member_remove)
    gateway.register("GUILD_MEMBER_UPDATE", on_guild_member_update)

    # ── 频道消息表态（表情反应） ──
    gateway.register("MESSAGE_REACTION_ADD", on_message_reaction_add)
    gateway.register("MESSAGE_REACTION_REMOVE", on_message_reaction_remove)

    # ── 频道消息审核 ──
    gateway.register("MESSAGE_AUDIT_PASS", on_message_audit_pass)
    gateway.register("MESSAGE_AUDIT_REJECT", on_message_audit_reject)

    # ── 论坛（频道内） ──
    gateway.register("FORUM_THREAD_CREATE", on_forum_thread_create)
    gateway.register("FORUM_THREAD_UPDATE", on_forum_thread_update)
    gateway.register("FORUM_THREAD_DELETE", on_forum_thread_delete)
    gateway.register("FORUM_POST_CREATE", on_forum_post_create)
    gateway.register("FORUM_POST_DELETE", on_forum_post_delete)
    gateway.register("FORUM_REPLY_CREATE", on_forum_reply_create)
    gateway.register("FORUM_REPLY_DELETE", on_forum_reply_delete)

    # ── 公域论坛 ──
    gateway.register("OPEN_FORUM_THREAD_CREATE", on_open_forum_thread_create)
    gateway.register("OPEN_FORUM_THREAD_UPDATE", on_open_forum_thread_update)
    gateway.register("OPEN_FORUM_THREAD_DELETE", on_open_forum_thread_delete)
    gateway.register("OPEN_FORUM_POST_CREATE", on_open_forum_post_create)
    gateway.register("OPEN_FORUM_POST_DELETE", on_open_forum_post_delete)
    gateway.register("OPEN_FORUM_REPLY_CREATE", on_open_forum_reply_create)
    gateway.register("OPEN_FORUM_REPLY_DELETE", on_open_forum_reply_delete)

    # ── 音频（语音频道） ──
    gateway.register("AUDIO_START", on_audio_start)
    gateway.register("AUDIO_FINISH", on_audio_finish)
    gateway.register("AUDIO_ON_MIC", on_audio_on_mic)
    gateway.register("AUDIO_OFF_MIC", on_audio_off_mic)

    # ── 互动事件 ──
    gateway.register("INTERACTION_CREATE", on_interaction_create)

    # ── 群成员事件（进群欢迎 / 退群提示） ──
    gateway.register("GROUP_MEMBER_INCREASE", on_group_member_increase)
    gateway.register("GROUP_MEMBER_ADD", on_group_member_increase)
    gateway.register("GROUP_MEMBER_DECREASE", on_group_member_decrease)
    gateway.register("GROUP_MEMBER_REMOVE", on_group_member_decrease)

    # ── 机器人进出群事件 ──
    gateway.register("GROUP_ADD_ROBOT", on_group_add_robot)
    gateway.register("GROUP_DEL_ROBOT", on_group_del_robot)

    # ── 群消息推送开关 ──
    gateway.register("GROUP_MSG_RECEIVE", on_group_msg_receive)
    gateway.register("GROUP_MSG_REJECT", on_group_msg_reject)

    # ── 入群申请 ──
    gateway.register("GROUP_JOIN_REQUEST", on_group_join_request)

    # ── 订阅授权状态 ──
    gateway.register(
        "SUBSCRIBE_MESSAGE_STATUS", on_subscribe_message_status
    )
    logger.info("事件处理器注册完成（频道 30+ 事件 + 群功能 + 私聊）")

    # 群功能配置自检（重启后看这一行确认配置是否真加载）
    _g = config.get("group", default={}) or {}
    logger.info(
        f"[群功能自检] welcome_enabled={_g.get('welcome_enabled')} "
        f"leave_enabled={_g.get('leave_enabled')} "
        f"group_name={_g.get('group_name')} "
        f"environment={config.environment}"
    )

    # ─── 5. 启动通用定时提醒调度 ───────────────────────────────
    init_reminder(lambda uid, msg: bot_api.send_c2c_message(uid, msg))
    logger.info("通用提醒调度已启动")

    # ─── 6. 启动定时调度器 ────────────────────────────────────
    # 注册每周养护日历动态推送
    async def _seasonal_push():
        from src.modules.seasonal_care import get_seasonal_care
        return get_seasonal_care()

    scheduler.register_dynamic("seasonal_weekly", _seasonal_push)

    # 注册每日天气养护提醒动态推送
    async def _weather_alert_push():
        from src.modules.weather_alert import get_weather_alert
        # 找到启用的天气推送任务，取其城市配置
        city = "上海"  # 默认城市
        for task in config.schedules:
            if task.get("id") == "weather_daily" and task.get("enabled"):
                city = task.get("city", "上海")
                break
        msg, err = await get_weather_alert(city)
        return msg if msg else ""  # 无特殊天气时返回空字符串，跳过推送

    scheduler.register_dynamic("weather_daily", _weather_alert_push)

    # 关键词订阅（群成员自助订阅，多用户版，读库按订阅者推送）
    scheduler.register_dynamic("keyword_subscribe_scan", scheduler.run_keyword_subscribe_scan)

    scheduler.start()

    # ─── 7. 启动后台 Token 刷新 ───────────────────────────────
    token_refresh_task = asyncio.create_task(
        token_manager.start_auto_refresh(),
        name="token_refresh"
    )

    # ─── 8. 启动 WebSocket 网关（主循环）─────────────────────
    logger.info("正在连接 WebSocket 网关...")
    try:
        # ─── 7.5 启动健康监控 + 运行统计 ──────────────────
        from src.modules.bot_health import start_trackers
        await start_trackers()
        logger.info("健康监控 + 运行统计已启动（health.json/30s, stats.json/60s）")

        # ─── 7.5.1 启动 CloudBase 命令消费者（小程序控制面板→桌面端）──
        try:
            from src.modules.cloudbase_command_consumer import start_cloudbase_consumer
            start_cloudbase_consumer()
        except Exception as e:
            logger.warning(f"[CloudBase] 命令消费者启动失败（非致命，本地控制仍可用）: {e}")

        # ─── 7.6 启动本地管理桥 / 云托管健康探测 ──────────────
        if os.environ.get("CLOUDRUN") == "1":
            # 云托管模式：无桌面 GUI，改为启动平台健康探测服务（PORT 由平台注入）
            try:
                from src.utils.health_server import run_health_server
                asyncio.create_task(run_health_server())
                logger.info("云托管模式：已启动健康探测服务（替代本地 GUI 桥）")
            except Exception as e:
                logger.warning(f"[CloudBase] 健康探测服务启动失败（非致命）: {e}")
        else:
            # 本地模式：启动 GUI 管理桥（127.0.0.1 论坛操作通道）
            from src.modules.gui_bridge import start_gui_bridge
            start_gui_bridge(asyncio.get_event_loop())
            logger.info("控制面板管理桥已启动（launch_gui 可通过它触发论坛操作）")

        # ─── 7.7 加载第三方插件 + 启动文件监视器（热插拔）──
        # 第三方插件（plugins/<name>/）在 load_plugins 之后加载，与内置模块解耦。
        # 监视器后台线程轮询 plugins/ 与 src/modules/ 变更，自动热加载/卸载，
        # 并经 gui_bridge 通知 GUI 刷新功能列表，实现「复制即生效、无需重启」。
        from src.modules.third_party_loader import load_third_party_plugins
        from src.modules.plugin_watcher import start_watcher, stop_watcher
        _plugin_results = load_third_party_plugins()
        if _plugin_results:
            logger.info(f"[插件] 第三方插件已加载：{sum(v['ok'] for v in _plugin_results.values())}"
                        f"/{len(_plugin_results)} 成功")
        # 通知回调：插件变更后让 GUI 刷新功能列表（经 gui_bridge）
        def _on_plugin_change():
            try:
                from src.modules.gui_bridge import notify_gui_reload_plugins
                notify_gui_reload_plugins()
            except Exception:
                pass
        start_watcher(on_change_callback=_on_plugin_change)
        logger.info("插件文件监视器已启动（复制/修改/删除 plugins/ 下的插件将自动生效）")

        await gateway.start()
    except KeyboardInterrupt:
        logger.info("收到退出信号")
    finally:
        token_refresh_task.cancel()
        scheduler.stop()
        try:
            from src.modules.plugin_watcher import stop_watcher
            stop_watcher()
        except Exception:
            pass
        logger.info("QQ Bot 已停止")


# ─────────────────────────────────────────────────────────────
# 模块入口（旧版占位 handler 已迁移到 src/modules/channel_features.py）
# ─────────────────────────────────────────────────────────────


def check_single_instance() -> bool:
    """
    检查是否已有实例运行（跨平台兼容）
    
    Returns:
        True 表示可以启动，False 表示已有实例
    """
    pid_file = os.path.join(PROJECT_ROOT, "data", "bot.pid")
    os.makedirs(os.path.dirname(pid_file), exist_ok=True)
    
    # 检查旧 PID 文件
    try:
        with open(pid_file, "r") as f:
            old_pid = int(f.read().strip())
        
        # 使用 psutil 检查进程是否存在
        if psutil.pid_exists(old_pid):
            try:
                proc = psutil.Process(old_pid)
                # 检查是否是本机器人的进程（开发态 pythonw/python，打包态 qqbot.exe）
                pname = proc.name().lower()
                if "python" in pname or "qqbot" in pname:
                    print(f"⚠️ 机器人已在运行 (PID={old_pid})，请先停止后再启动")
                    return False
            except (psutil.NoSuchProcess, psutil.AccessDenied):
                pass  # 进程已不存在或无权限访问
        
    except (FileNotFoundError, ValueError):
        pass
    
    # 写入当前 PID
    with open(pid_file, "w") as f:
        f.write(str(os.getpid()))
    
    return True


def cleanup_pid_file():
    """清理 PID 文件"""
    pid_file = os.path.join(PROJECT_ROOT, "data", "bot.pid")
    try:
        os.remove(pid_file)
    except:
        pass


if __name__ == "__main__":
    # 确保运行时必需的 data 子目录存在（打包态不内置 data/，首次运行自创）
    _base = PROJECT_ROOT
    for _sub in ("community", "flowers", "reminders", "watering"):
        try:
            os.makedirs(os.path.join(_base, "data", _sub), exist_ok=True)
        except Exception:
            pass

    # ─── 一键测试：关键词 → 频道推送链路（mock 集成测试，不联网）───
    # 用法：python main.py --test-channel-push
    # 仅验证「调度器 → 频道推送」逻辑（mock 掉云函数/抓取/发送），
    # 不启动 WebSocket 网关、不连真实网络。真实联调请用
    # tests/test_channel_push_real.py。
    if "--test-channel-push" in sys.argv:
        sys.argv.remove("--test-channel-push")
        # 模拟生产环境：config.yaml 中 bot.app_id 是 ${QQ_APP_ID} 占位符，
        # 测试环境需注入，否则 config.app_id 为空 → scan 带空 botAppId 失配。
        os.environ.setdefault("QQ_APP_ID", "test_bot_app_id_0001")
        os.environ.setdefault("QQ_APP_SECRET", "test_secret")
        from tests.test_keyword_channel_push import run_tests
        try:
            ok = asyncio.run(run_tests())
        except Exception as e:
            print(f"❌ 测试运行异常: {e}")
            ok = False
        sys.exit(0 if ok else 1)

    # 防止多实例运行
    if not check_single_instance():
        sys.exit(1)

    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        print("\n已退出")
    finally:
        cleanup_pid_file()
