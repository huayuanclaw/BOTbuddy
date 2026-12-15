"""
CloudBase 命令消费者 —— 打通小程序控制面板 → 桌面机器人的命令链路

架构：
  小程序点「启动/停止/重启」
    → wx.cloud.callFunction({ action: 'control/command', data: { command: 'start' } })
    → 云函数写入 bot_kv { key: 'control_command', value: 'start', consumed: false }
    → 本模块后台线程轮询 bot_kv，发现未消费命令
    → 执行对应操作（启动子进程 / 发信号 / 重载配置等）
    → 标记命令已消费 + 写回状态到 dashboard_stats

轮询间隔：5 秒（可由 CLOUDBASE_POLL_INTERVAL 环境变量调整）
"""

import os
import json
import time
import threading
import subprocess
import logging
from typing import Optional, Dict, Any
from datetime import datetime

import httpx

logger = logging.getLogger("qq_bot")

# 服务端共享密钥（与云函数 KV_SHARED_TOKEN 保持一致，可在 .env 覆盖）
KV_SHARED_TOKEN = os.environ.get("KV_SHARED_TOKEN", "Bb@2026cb#kv$tok_8f3a")


class CloudBaseCommandConsumer:
    """
    后台线程，持续轮询 CloudBase bot_kv 集合中的控制指令。
    
    支持的命令（与小程序 control 页按钮一一对应）：
      start / stop / restart / reload / clear_cache / test_connection 
      report / switch_ai
    
    同时负责将本地健康数据同步到 CloudBase dashboard_stats 集合，
    使小程序仪表盘能显示实时状态。
    """

    def __init__(self, api_url: str = None, poll_interval: float = 5.0):
        self.api_url = api_url or os.environ.get(
            "MINIPROGRAM_API_URL",
            ""
        )
        self.poll_interval = float(os.environ.get(
            "CLOUDBASE_POLL_INTERVAL", str(poll_interval)
        ))
        self._running = False
        self._thread: Optional[threading.Thread] = None
        self._last_command_id: Optional[str] = None  # 幂等：不重复执行同一条命令
        self._last_log_size: int = 0  # 日志文件偏移，避免重复上传
        self._last_event_count: int = 0  # 事件文件条数，避免重复上传
        self._last_group_hash: str = ""  # 群列表内容哈希，避免无变化时重复上传
        self._last_welcome_hash: str = ""  # 欢迎词内容哈希
        self._last_guild_sync_time: float = 0  # 上次频道同步时间戳（频道 API 降频，5分钟一次）

        # 项目根目录（用于启动/停止机器人子进程）
        self._bot_dir = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
        if getattr(__import__("sys"), "frozen", False):
            self._bot_dir = os.path.dirname(os.path.abspath(__import__("sys").executable))

        if not self.api_url:
            logger.warning("[CB-Consumer] MINIPROGRAM_API_URL 未配置，命令消费者将不会启动")

    # ── 公共接口 ──

    def start(self) -> None:
        """启动后台消费线程（应在 main() 中调用）"""
        if not self.api_url:
            logger.warning("[CB-Consumer] 跳过启动：未配置 API URL")
            return
        if self._running:
            return
        self._running = True
        self._thread = threading.Thread(target=self._loop, daemon=True, name="cb-cmd-consumer")
        self._thread.start()
        logger.info(f"[CB-Consumer] 已启动（URL={self.api_url}，间隔={self.poll_interval}s）")

    def stop(self) -> None:
        """停止消费线程"""
        self._running = False
        if self._thread and self._thread.is_alive():
            self._thread.join(timeout=10)

    @property
    def is_running(self) -> bool:
        return self._running and self._thread and self._thread.is_alive()

    # ── 主循环 ──

    def _loop(self) -> None:
        """后台轮询主循环"""
        consecutive_errors = 0
        while self._running:
            try:
                self._poll_once()
                consecutive_errors = 0
            except Exception as e:
                consecutive_errors += 1
                if consecutive_errors <= 3:
                    logger.warning(f"[CB-Consumer] 轮询异常 ({consecutive_errors}/3): {e}")
                else:
                    # 4 次及以上：打印真实异常 + 降低频率
                    logger.error(f"[CB-Consumer] 连续 {consecutive_errors} 次失败，降低频率。末次异常: {type(e).__name__}: {e}")
                # 连续出错时退避（上限 10s，避免长期失联后恢复太慢）
                time.sleep(min(self.poll_interval * (1 + consecutive_errors * 0.5), 10))
            time.sleep(self.poll_interval)

    # ── 单次轮询 ──

    def _poll_once(self) -> None:
        """执行一次：查待消费命令 + 同步健康数据"""
        # 1) 查询未消费的控制命令
        cmd = self._fetch_pending_command()
        if cmd:
            self._execute_command(cmd)

        # 2) 同步本地健康数据到 CloudBase（每次轮询都做，保持仪表盘实时）
        self._sync_health_to_cloud()

    # ── 命令获取 ──

    def _fetch_pending_command(self) -> Optional[Dict[str, Any]]:
        """
        从 bot_kv 查询 key='control_command' 且未被当前实例消费的最新记录。
        
        云函数侧写入格式：{ key: 'control_command', value: 'start', source: 'miniprogram', ... }
        """
        try:
            with httpx.Client(timeout=10.0) as client:
                resp = client.post(
                    self.api_url,
                    json={
                        "action": "kv/poll",
                        "key": "control_command",
                        "last_id": self._last_command_id,
                        "_token": KV_SHARED_TOKEN,
                    },
                    )
                resp.raise_for_status()
                result = resp.json()
                if result.get("code") == 0 and result.get("data"):
                    return result["data"]
                return None
        except Exception as e:
            raise RuntimeError(f"查询命令失败: {e}")

    # ── 命令执行 ──

    def _execute_command(self, cmd: Dict[str, Any]) -> None:
        """分发并执行控制命令"""
        command = cmd.get("value", "")
        doc_id = cmd.get("_id") or cmd.get("id")
        self._last_command_id = doc_id

        logger.info(f"[CB-Consumer] 收到命令: {command} (id={doc_id})")

        handlers = {
            "start": self._cmd_start,
            "stop": self._cmd_stop,
            "restart": self._cmd_restart,
            "reload": self._cmd_reload,
            "clear_cache": self._cmd_clear_cache,
            "test_connection": self._cmd_test_connection,
            "switch_ai": self._cmd_switch_ai,
        }

        handler = handlers.get(command)
        if not handler:
            logger.warning(f"[CB-Consumer] 未知命令: {command}")
            self._mark_consumed(doc_id, f"未知命令: {command}", success=False)
            return

        try:
            result_msg = handler()
            self._mark_consumed(doc_id, result_msg, success=True)
            logger.info(f"[CB-Consumer] 命令 {command} 执行完成: {result_msg}")
        except Exception as e:
            err_msg = f"执行失败: {e}"
            logger.error(f"[CB-Consumer] 命令 {command} {err_msg}")
            self._mark_consumed(doc_id, err_msg, success=False)

    # ── 具体命令实现 ──

    def _cmd_start(self) -> str:
        """启动机器人子进程"""
        pid_file = os.path.join(self._bot_dir, "data", "bot.pid")
        if os.path.exists(pid_file):
            existing = pid_file.read_text(encoding="utf-8").strip() if hasattr(pid_file, 'read_text') else open(pid_file, encoding="utf-8").read().strip()
            # 检查进程是否还活着
            try:
                import psutil
                if psutil.pid_exists(int(existing)):
                    return f"机器人已在运行中 (PID={existing})"
            except (ValueError, ImportError):
                pass

        python_exe = __import__("sys").executable
        main_py = os.path.join(self._bot_dir, "main.py")
        if not os.path.exists(main_py):
            return f"找不到 main.py: {main_py}"

        env = os.environ.copy()
        env["PYTHONPATH"] = self._bot_dir + os.pathsep + env.get("PYTHONPATH", "")
        env["BOT_DATA_DIR"] = self._bot_dir

        proc = subprocess.Popen(
            [python_exe, main_py],
            cwd=self._bot_dir,
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        return f"已发送启动命令 (PID={proc.pid})"

    def _cmd_stop(self) -> str:
        """停止机器人进程"""
        pid_file = os.path.join(self._bot_dir, "data", "bot.pid")
        if not os.path.exists(pid_file):
            return "未找到 PID 文件，机器人可能未运行"
        try:
            pid_str = open(pid_file, encoding="utf-8").read().strip()
            pid = int(pid_str)
            import psutil
            proc = psutil.Process(pid)
            proc.terminate()
            return f"已发送终止信号 (PID={pid})"
        except (ValueError, FileNotFoundError):
            return "PID 文件无效或进程不存在"
        except psutil.NoSuchProcess:
            return f"进程 (PID={pid}) 已不存在"
        except Exception as e:
            return f"停止失败: {e}"

    def _cmd_restart(self) -> str:
        """重启 = 先停再启"""
        stop_result = self._cmd_stop()
        time.sleep(1)  # 等待进程退出、端口释放
        start_result = self._cmd_start()
        return f"重启: [{stop_result}] → [{start_result}]"

    def _cmd_reload(self) -> str:
        """重载配置（通过 GUI 桥接发信号）"""
        try:
            import urllib.request
            token_path = os.path.join(self._bot_dir, "data", "gui_bridge_token.txt")
            token = open(token_path, encoding="utf-8").read().strip() if os.path.exists(token_path) else ""
            url = f"http://127.0.0.1:18790/api/gui/command"
            req = urllib.request.Request(
                url,
                data=json.dumps({"action": "reload_config"}).encode(),
                headers={"Content-Type": "application/json", "X-Gui-Token": token},
            )
            with urllib.request.urlopen(req, timeout=5) as resp:
                return f"重载配置: {resp.read().decode()}"
        except Exception as e:
            return f"重载配置失败（GUI桥可能未运行）: {e}"

    def _cmd_clear_cache(self) -> str:
        """清缓存重启"""
        cache_dir = os.path.join(self._bot_dir, "data", "__pycache__")
        count = 0
        if os.path.exists(cache_dir):
            import shutil
            shutil.rmtree(cache_dir, ignore_errors=True)
            count += 1
        # 清理 pyc
        for root, dirs, files in os.walk(os.path.join(self._bot_dir, "src")):
            for f in files:
                if f.endswith(".pyc"):
                    try:
                        os.remove(os.path.join(root, f))
                        count += 1
                    except OSError:
                        pass
        return f"已清理 {count} 个缓存文件"

    def _cmd_test_connection(self) -> str:
        """测试连接（检查 WebSocket 状态）"""
        health_file = os.path.join(self._bot_dir, "data", "health.json")
        if os.path.exists(health_file):
            try:
                health = json.load(open(health_file, encoding="utf-8"))
                ws = health.get("ws_connected", False)
                return f"WS连接: {'已连接' if ws else '未连'}"
            except (json.JSONDecodeError, OSError):
                pass
        return "无法读取健康状态"

    def _cmd_switch_ai(self) -> str:
        """切换 AI Provider"""
        config_file = os.path.join(self._bot_dir, "config.prod.yaml")
        if not os.path.exists(config_file):
            config_file = os.path.join(self._bot_dir, "config.yaml")
        # 读取当前 AI 配置并切换
        try:
            import yaml
            cfg = yaml.safe_load(open(config_file, encoding="utf-8")) or {}
            ai = cfg.get("ai", {})
            current = ai.get("provider", "deepseek")
            providers = ["deepseek", "hunyuan", "openai"]
            idx = (providers.index(current) + 1) % len(providers) if current in providers else 0
            new_provider = providers[idx]
            ai["provider"] = new_provider
            cfg.setdefault({}, {})["ai"] = ai
            # 写回
            with open(config_file, "w", encoding="utf-8") as f:
                yaml.dump(cfg, f, allow_unicode=True, default_flow_style=False)
            return f"AI 切换: {current} → {new_provider}"
        except ImportError:
            return "缺少 PyYAML 库"
        except Exception as e:
            return f"切换 AI 失败: {e}"

    # ── 命令标记已消费 ──

    def _mark_consumed(self, doc_id: str, result: str, success: bool = True) -> None:
        """通知云函数标记命令已消费"""
        try:
            with httpx.Client(timeout=10.0) as client:
                client.post(
                    self.api_url,
                    json={
                        "action": "kv/consume",
                        "doc_id": doc_id,
                        "result": result,
                        "success": success,
                        "consumed_at": datetime.now().isoformat(),
                        "_token": KV_SHARED_TOKEN,
                    },
                )
        except Exception as e:
            logger.warning(f"[CB-Consumer] 标记消费失败: {e}")

    # ── 健康数据同步 ──

    def _sync_health_to_cloud(self) -> None:
        """将本地 health.json 和 stats.json 同步到 CloudBase dashboard_stats 集合
        
        这是小程序仪表盘的数据来源。每次轮询都同步一次，
        保证仪表盘数据延迟不超过 poll_interval 秒。
        """
        health_data = {}
        stats_data = {}

        # 读本地文件
        health_file = os.path.join(self._bot_dir, "data", "health.json")
        stats_file = os.path.join(self._bot_dir, "data", "stats.json")

        if os.path.exists(health_file):
            try:
                health_data = json.load(open(health_file, encoding="utf-8"))
            except (json.JSONDecodeError, OSError):
                pass
        if os.path.exists(stats_file):
            try:
                stats_data = json.load(open(stats_file, encoding="utf-8"))
            except (json.JSONDecodeError, OSError):
                pass

        # 进程级信息（consumer 运行在 bot 进程内，可直接取，不依赖 health.json）
        pid = os.getpid()
        memory_mb = 0
        uptime_sec = 0
        try:
            import psutil
            _proc = psutil.Process(pid)
            memory_mb = round(_proc.memory_info().rss / 1024 / 1024, 1)
            uptime_sec = int(time.time() - _proc.create_time())
        except Exception:
            pass

        # 若 health.json 尚未生成（启动后前 30s 窗口），用进程级实时数据兜底，
        # 保证仪表盘不会短暂显示"离线 / 0 运行时长"
        if not health_data:
            health_data = {
                "status": "online",
                "ws_connected": True,
                "uptime_sec": uptime_sec,
                "token_remaining_sec": None,
                "errors_last_hour": 0,
                "last_errors": [],
            }

        # 第三方插件数（plugins/ 下的插件包目录）
        plugin_count = 0
        plugins_dir = os.path.join(self._bot_dir, "plugins")
        if os.path.isdir(plugins_dir):
            for _n in os.listdir(plugins_dir):
                if _n == "__pycache__":
                    continue
                if os.path.isdir(os.path.join(plugins_dir, _n)):
                    plugin_count += 1

        # 内置模块总数（默认全部启用）
        modules_total = 0
        try:
            from src.modules.module_map import MODULE_ORDER
            modules_total = len(MODULE_ORDER)
        except Exception:
            pass

        # 组装仪表盘快照（字段名严格对齐云函数 handleDashboardOverview）
        today = (stats_data.get("today") or {})
        _errs = health_data.get("last_errors") or []
        last_error = _errs[0].get("msg") if _errs and isinstance(_errs[0], dict) else None
        token_remain = health_data.get("token_remaining_sec")
        snapshot = {
            "status": health_data.get("status", "online"),
            "pid": pid,
            "uptime": health_data.get("uptime_sec", uptime_sec),
            "wsConnected": health_data.get("ws_connected", True),
            "tokenAge": (f"{int(token_remain)}s" if isinstance(token_remain, (int, float)) else "--"),
            "memoryMB": memory_mb,
            "todayMessages": today.get("messages", 0),
            "activeUsers": len(today.get("users", [])),
            "activeGroups": len(today.get("groups", [])),
            "errors1h": health_data.get("errors_last_hour", 0),
            "hotGroups": [],
            "lastError": last_error,
            "todayCommands": len(today.get("commands", {})),
            "pluginCount": plugin_count,
            "modulesEnabled": f"{modules_total}/{modules_total}" if modules_total else "0/0",
            "broadcastGroups": 0,
            "templateCount": 0,
            "pendingEvents": 0,
            "_syncAt": datetime.now().isoformat(),
            "_source": "desktop_bot",
        }

        try:
            with httpx.Client(timeout=10.0) as client:
                client.post(
                    self.api_url,
                    json={
                        "action": "dashboard/sync",
                        "snapshot": snapshot,
                        "_token": KV_SHARED_TOKEN,
                    },
                )
        except Exception as e:
            # 健康同步失败不打断主循环，只记录 warning
            logger.debug(f"[CB-Consumer] 健康同步跳过: {e}")

        # 3) 同步本地日志到 CloudBase（仅文件有新增时上传）
        self._sync_logs_to_cloud()

        # 4) 同步群进退事件到 CloudBase（仅文件有新增时上传）
        self._sync_events_to_cloud()

        # 5) 同步已知群列表到 CloudBase（内容变化时上传）
        self._sync_groups_to_cloud()

        # 6) 同步欢迎词配置到 CloudBase（内容变化时上传）
        self._sync_welcome_to_cloud()

        # 7) 同步频道列表到 CloudBase（降频：5分钟一次，调 QQ API）
        self._sync_guilds_to_cloud()

        # 8) 同步设置数据到 CloudBase（Intents / SMTP / Token 状态）
        self._sync_settings_to_cloud()

        # 9) 消费富媒体发送指令队列
        self._consume_media_commands()

        # 10) 消费群管理指令队列（成员拉取/禁言等）
        self._consume_group_commands()

        # 11) 消费频道论坛/成员管理指令队列（发帖/置顶/精华/评论/成员列表等）
        self._consume_channel_commands()

        # 12) 消费设置/邮件指令队列（SMTP测试/重载/验证码邮件等）
        self._consume_settings_commands()
        # 13) 消费云端生成的日报并投递到 QQ（内容由云函数生成，本机仅发送）
        self._consume_report_commands()

    # ── 日志同步 ──

    def _sync_logs_to_cloud(self, max_lines: int = 50) -> None:
        """读取 data/bot.log 新增行并上传到云端 bot_logs 集合。"""
        log_path = os.path.join(self._bot_dir, "data", "bot.log")
        if not os.path.exists(log_path):
            return

        try:
            fsize = os.path.getsize(log_path)
            if fsize <= self._last_log_size:
                return  # 文件无变化，跳过

            with open(log_path, "r", encoding="utf-8", errors="replace") as f:
                # 首次同步或文件被轮转（变小了）→ 从末尾读
                if self._last_log_size == 0 or fsize < self._last_log_size:
                    f.seek(0, 2)  # EOF
                    lines_total = f.tell()
                    # 每行约 100 字节，估算起始位置
                    start = max(0, lines_total - max_lines * 120)
                    f.seek(start)
                    # 跳过可能截断的首行
                    f.readline()
                    new_lines = f.readlines()
                else:
                    f.seek(self._last_log_size)
                    new_lines = f.readlines()

            if not new_lines:
                self._last_log_size = fsize
                return

            entries = []
            for raw in new_lines[-max_lines:]:
                line = raw.strip()
                if not line:
                    continue
                # 解析格式: "2026-08-28 12:11:10 | INFO     | qq_bot | [事件] C2C_MESSAGE_CREATE"
                parts = line.split(" | ", 3)
                if len(parts) >= 4:
                    entries.append({
                        "time": parts[0].strip(),
                        "level": parts[1].strip(),
                        "source": parts[2].strip(),
                        "message": parts[3].strip(),
                    })
                else:
                    # 无法解析的行，整行塞 message
                    entries.append({
                        "time": "",
                        "level": "INFO",
                        "source": "bot",
                        "message": line,
                    })

            if not entries:
                self._last_log_size = fsize
                return

            import httpx
            with httpx.Client(timeout=10.0) as client:
                client.post(
                    self.api_url,
                    json={
                        "action": "log/sync",
                        "entries": entries,
                        "_token": KV_SHARED_TOKEN,
                    },
                )

            self._last_log_size = fsize
            logger.debug(f"[CB-Consumer] 日志已同步 {len(entries)} 条")

        except Exception as e:
            logger.debug(f"[CB-Consumer] 日志同步跳过: {e}")

    # ── 事件同步 ──

    def _sync_events_to_cloud(self, max_events: int = 100) -> None:
        """读取 data/group_events.json 新增事件并上传到云端 group_events 集合。"""
        events_path = os.path.join(self._bot_dir, "data", "group_events.json")
        if not os.path.exists(events_path):
            return

        try:
            with open(events_path, "r", encoding="utf-8") as f:
                all_events = json.load(f)
            if not isinstance(all_events, list):
                return

            total = len(all_events)
            if total <= self._last_event_count:
                return  # 无新事件

            # 首次同步：只传最近 max_events 条；增量：传新增部分
            if self._last_event_count == 0:
                new_events = all_events[-max_events:]
            else:
                new_events = all_events[self._last_event_count:]

            if not new_events:
                self._last_event_count = total
                return

            import httpx
            with httpx.Client(timeout=10.0) as client:
                client.post(
                    self.api_url,
                    json={
                        "action": "event/sync",
                        "events": new_events,
                        "_token": KV_SHARED_TOKEN,
                    },
                )

            self._last_event_count = total
            logger.debug(f"[CB-Consumer] 事件已同步 {len(new_events)} 条（总计 {total}）")

        except Exception as e:
            logger.debug(f"[CB-Consumer] 事件同步跳过: {e}")

    # ── 群列表同步 ──

    def _sync_groups_to_cloud(self) -> None:
        """读取 data/known_groups.json 并同步到云端 groups 集合。"""
        groups_path = os.path.join(self._bot_dir, "data", "known_groups.json")
        if not os.path.exists(groups_path):
            return

        try:
            with open(groups_path, "r", encoding="utf-8") as f:
                raw = f.read()

            # 内容哈希比对，无变化则跳过
            import hashlib
            content_hash = hashlib.md5(raw.encode("utf-8")).hexdigest()
            if content_hash == self._last_group_hash:
                return

            data = json.loads(raw)
            # known_groups.json 是 { group_openid: { ... } } 格式
            if isinstance(data, dict):
                groups_list = list(data.values())
            elif isinstance(data, list):
                groups_list = data
            else:
                return

            if not groups_list:
                self._last_group_hash = content_hash
                return

            import httpx
            with httpx.Client(timeout=10.0) as client:
                client.post(
                    self.api_url,
                    json={
                        "action": "group/sync",
                        "groups": groups_list,
                        "_token": KV_SHARED_TOKEN,
                    },
                )

            self._last_group_hash = content_hash
            logger.debug(f"[CB-Consumer] 群列表已同步 {len(groups_list)} 个群")

        except Exception as e:
            logger.debug(f"[CB-Consumer] 群列表同步跳过: {e}")

    # ── 欢迎词同步 ──

    def _sync_welcome_to_cloud(self) -> None:
        """读取 data/group_welcome.json 并同步到云端 group_welcome 集合。"""
        welcome_path = os.path.join(self._bot_dir, "data", "group_welcome.json")
        if not os.path.exists(welcome_path):
            return

        try:
            with open(welcome_path, "r", encoding="utf-8") as f:
                raw = f.read()

            import hashlib
            content_hash = hashlib.md5(raw.encode("utf-8")).hexdigest()
            if content_hash == self._last_welcome_hash:
                return

            welcomes = json.loads(raw)
            if not isinstance(welcomes, list) or not welcomes:
                self._last_welcome_hash = content_hash
                return

            import httpx
            with httpx.Client(timeout=10.0) as client:
                client.post(
                    self.api_url,
                    json={
                        "action": "group/welcome_sync",
                        "welcomes": welcomes,
                        "_token": KV_SHARED_TOKEN,
                    },
                )

            self._last_welcome_hash = content_hash
            logger.debug(f"[CB-Consumer] 欢迎词已同步 {len(welcomes)} 条")

        except Exception as e:
            logger.debug(f"[CB-Consumer] 欢迎词同步跳过: {e}")

    # ── 频道/子频道同步（调 QQ 开放平台 API，降频 5 分钟）──

    def _sync_guilds_to_cloud(self, interval: int = 300) -> None:
        """调用 QQ API 获取机器人已加入的频道+子频道列表，同步到云端 channels 集合。

        降频策略：每 interval 秒（默认 300=5分钟）最多一次，避免频繁调 API。
        数据来源：bot_api.get_my_join_guild_info() + bot_api.get_channels(guild_id)
        """
        import time as _time
        now = _time.time()
        if now - self._last_guild_sync_time < interval:
            return  # 未到间隔，跳过

        try:
            import asyncio

            # 获取 bot_api 单例（main.py 已 from src.modules.bot_api import bot_api）
            bot_api_instance = None
            try:
                from src.modules.bot_api import bot_api as _bot_api
                bot_api_instance = _bot_api
            except ImportError:
                pass

            if bot_api_instance is None:
                # fallback：直接用 BotAPI 类创建实例（需 AppID + token）
                from src.modules.bot_api import BotAPI
                config_file = os.path.join(self._bot_dir, "config.prod.yaml")
                if not os.path.exists(config_file):
                    config_file = os.path.join(self._bot_dir, "config.yaml")
                try:
                    import yaml
                    cfg = yaml.safe_load(open(config_file, encoding="utf-8")) or {}
                    qq = cfg.get("qq", {})
                    bot_api_instance = BotAPI()
                    # BotAPI 通过 token_manager 懒取 token，无需手动传 app_id/token
                except Exception as e2:
                    logger.debug(f"[CB-Consumer] 频道同步跳过: 无法创建 bot_api ({e2})")
                    self._last_guild_sync_time = now  # 避免反复重试
                    return

            async def _fetch():
                # 1) 拉取已加入频道列表
                guilds_resp = await bot_api_instance.get_my_join_guild_info()
                guild_list = []
                if isinstance(guilds_resp, dict):
                    guild_list = guilds_resp.get("guilds") or guilds_resp.get("items") \
                                or guilds_resp.get("data") or []
                    if not guild_list and "id" in guilds_resp:
                        guild_list = [guilds_resp]
                elif isinstance(guilds_resp, list):
                    guild_list = guilds_resp

                guilds_out = []
                channels_out = []
                seen_gid = set()

                for g in guild_list:
                    if not isinstance(g, dict):
                        continue
                    gid = g.get("id") or g.get("guild_id") or g.get("openid", "")
                    gname = g.get("name") or g.get("guild_name", "未命名频道")
                    if not gid or gid in seen_gid:
                        continue
                    seen_gid.add(gid)
                    guilds_out.append({"id": gid, "name": gname})

                    # 2) 拉取该频道下的子频道
                    try:
                        ch_resp = await bot_api_instance.get_channels(gid)
                    except Exception:
                        continue
                    ch_list = []
                    if isinstance(ch_resp, dict):
                        ch_list = ch_resp.get("channels") or ch_resp.get("items") \
                                 or ch_resp.get("data") or []
                        if not ch_list and "id" in ch_resp:
                            ch_list = [ch_resp]
                    elif isinstance(ch_resp, list):
                        ch_list = ch_resp

                    for c in ch_list:
                        if not isinstance(c, dict):
                            continue
                        cid = c.get("id") or c.get("channel_id") or c.get("openid", "")
                        if not cid:
                            continue
                        cname = c.get("name", "未命名子频道")
                        ctype = c.get("type", 0)
                        # 类型映射
                        type_names = {1: "文字", 2: "语音", 3: "生活", 4: "子频道",
                                      100: "论坛", 200: "论坛帖子", 10000: "直播", 10001: "游戏"}
                        channels_out.append({
                            "id": cid,
                            "name": cname,
                            "type": ctype,
                            "type_name": type_names.get(ctype, f"类型{ctype}"),
                            "guild_id": gid,
                            "guild_name": gname,
                        })

                return {"guilds": guilds_out, "channels": channels_out}

            result = asyncio.run(_fetch())

            if not result["guilds"] and not result["channels"]:
                self._last_guild_sync_time = now
                logger.warning("[CB-Consumer] 频道同步: API 返回空列表（机器人可能未加入任何频道或 token 无权限）")
                return

            # 上传到云端
            import httpx
            with httpx.Client(timeout=15.0) as client:
                sync_resp = client.post(
                    self.api_url,
                    json={
                        "action": "channel/sync",
                        "guilds": result["guilds"],
                        "channels": result["channels"],
                        "_token": KV_SHARED_TOKEN,
                    },
                )
                sync_resp.raise_for_status()

            self._last_guild_sync_time = now
            logger.info(
                f"[CB-Consumer] 频道已同步: {len(result['guilds'])} 个频道, "
                f"{len(result['channels'])} 个子频道"
            )

        except Exception as e:
            logger.warning(f"[CB-Consumer] 频道同步异常: {e}")
            # 出错时也更新时间，避免下次轮询立即重试
            import time as _time
            self._last_guild_sync_time = _time.time()

    # ── 设置数据同步（Intents / SMTP / Token） ──

    def _sync_settings_to_cloud(self) -> None:
        """将 config.yaml 的 Intents、smtp_config.json、token 状态同步到云端 bot_config 集合。
        变化检测：intents 用内容哈希，SMTP 用文件 mtime，token 每次都刷新（轻量字段）。
        """
        import yaml, hashlib, json

        # ── 1) Intents 配置（从 config.yaml 读取）──
        try:
            cfg_path = os.path.join(self._bot_dir, "config.yaml")
            if os.path.exists(cfg_path):
                cfg_raw = open(cfg_path, encoding="utf-8").read()
                cfg_hash = hashlib.md5(cfg_raw.encode()).hexdigest()
                if cfg_hash != getattr(self, "_last_intents_hash", ""):
                    cfg = yaml.safe_load(cfg_raw) or {}
                    intents_section = cfg.get("intents") or {}
                    intents_flat = {k: bool(v) for k, v in intents_section.items()}
                    with httpx.Client(timeout=10.0) as client:
                        client.post(self.api_url, json={
                            "action": "settings/intents_set",
                            "intents": intents_flat,
                            "_token": KV_SHARED_TOKEN,
                        })
                    self._last_intents_hash = cfg_hash
        except Exception as e:
            logger.debug(f"[CB-Consumer] Intents 同步跳过: {e}")

        # ── 2) SMTP 配置（从 data/smtp_config.json 读取）──
        try:
            smtp_path = os.path.join(self._bot_dir, "data", "smtp_config.json")
            if os.path.exists(smtp_path):
                smtp_mtime = os.path.getsize(smtp_path)
                if smtp_mtime != getattr(self, "_last_smtp_size", 0):
                    smtp_cfg = json.load(open(smtp_path, encoding="utf-8"))
                    # 脱敏密码不上传完整值
                    upload_cfg = {**smtp_cfg}
                    if upload_cfg.get("password"):
                        upload_cfg["password"] = "********"
                    with httpx.Client(timeout=10.0) as client:
                        client.post(self.api_url, json={
                            "action": "settings/smtp_set",
                            **upload_cfg,
                            "_token": KV_SHARED_TOKEN,
                        })
                    self._last_smtp_size = smtp_mtime
        except Exception as e:
            logger.debug(f"[CB-Consumer] SMTP 同步跳过: {e}")

    # ── 富媒体指令消费 ──

    def _consume_media_commands(self) -> None:
        """查询并消费云端排队的富媒体发送指令（media_* key）。"""
        try:
            with httpx.Client(timeout=10.0) as client:
                resp = client.post(
                    self.api_url,
                    json={
                        "action": "kv/poll_media",
                        "_token": KV_SHARED_TOKEN,
                    },
                )
                resp.raise_for_status()
                result = resp.json()
                if result.get("code") != 0 or not result.get("data"):
                    return

                cmds = result["data"] if isinstance(result["data"], list) else [result["data"]]
                for cmd in cmds:
                    self._execute_media_command(cmd)

        except Exception as e:
            logger.debug(f"[CB-Consumer] 媒体指令消费跳过: {e}")

    def _execute_media_command(self, cmd: Dict[str, Any]) -> None:
        """分发单条媒体指令到对应处理方法。"""
        key = cmd.get("key", "")
        doc_id = cmd.get("_id") or cmd.get("id")
        value_str = cmd.get("value", "")

        logger.info(f"[CB-Consumer] 收到媒体指令: {key} (id={doc_id})")

        try:
            params = json.loads(value_str) if isinstance(value_str, str) else value_str
        except (json.JSONDecodeError, TypeError):
            self._mark_consumed(doc_id, f"JSON 解析失败: {value_str[:80]}", success=False)
            return

        handlers = {
            "media_upload_cloud": self._handle_media_upload_cloud,
            "media_send_fileinfo": self._handle_media_send_fileinfo,
            "media_send_url": self._handle_media_send_url,
        }

        handler = handlers.get(key)
        if not handler:
            logger.warning(f"[CB-Consumer] 未知媒体指令: {key}")
            self._mark_consumed(doc_id, f"未知媒体指令: {key}", success=False)
            return

        try:
            msg = handler(params)
            self._mark_consumed(doc_id, msg, success=True)
            logger.info(f"[CB-Consumer] 媒体指令完成: {key} → {msg}")
        except Exception as e:
            err_msg = f"执行失败({key}): {e}"
            logger.error(f"[CB-Consumer] {err_msg}")
            self._mark_consumed(doc_id, err_msg, success=False)

    def _handle_media_upload_cloud(self, p: Dict[str, Any]) -> str:
        """处理云存储文件上传后发送：通过临时 URL 让 bot API 发送。"""
        from src.modules.bot_api import BotAPI
        bot_api = BotAPI()

        url = p.get("url", "")
        file_id = p.get("fileId", "")
        file_name = p.get("fileName", "unknown")
        file_type = int(p.get("fileType", 1))
        target = p.get("targetOpenid", "")
        target_type = p.get("targetType", "group")
        srv_send = p.get("srvSendMsg", False)

        if not target:
            return f"缺少目标参数(targetOpenid)"

        # 优先用 HTTP URL（云存储临时下载链接），fallback 到 fileID
        send_url = url if url and url.startswith("http") else None

        if not send_url:
            return f"缺少可用的文件URL(url={bool(url)}, fileId={file_id})"

        try:
            if target_type == "group":
                r = bot_api.upload_group_file(
                    group_openid=target,
                    file_type=file_type,
                    url=send_url,
                    srv_send_msg=srv_send,
                    file_name=file_name,
                )
            else:
                r = bot_api.upload_file(
                    openid=target,
                    file_type=file_type,
                    url=send_url,
                    srv_send_msg=srv_send,
                    file_name=file_name,
                )
            return f"群{target_type}文件发送完成: {file_name}"

        except Exception as e:
            raise RuntimeError(f"云文件发送失败: {e}")

    def _handle_media_send_fileinfo(self, p: Dict[str, Any]) -> str:
        """处理发送已上传的 file_info JSON。"""
        from src.modules.bot_api import BotAPI
        bot_api = BotAPI()

        file_info = p.get("fileInfo", "")
        target = p.get("targetOpenid", "")
        target_type = p.get("targetType", "group")

        if not file_info or not target:
            return f"缺少必要参数"

        # 解析 file_info（可能是字符串或字典）
        fi = json.loads(file_info) if isinstance(file_info, str) else file_info

        try:
            if target_type == "group":
                r = bot_api.send_group_message(
                    group_openid=target, msg_type=7,
                    media={"file_info": fi},
                )
            else:
                r = bot_api.send_c2c_message(
                    openid=target, msg_type=7,
                    media={"file_info": fi},
                )
            return f"file_info 发送成功(目标={target_type})"
        except Exception as e:
            raise RuntimeError(f"file_info 发送失败: {e}")

    def _handle_media_send_url(self, p: Dict[str, Any]) -> str:
        """处理 URL 发送媒体。"""
        from src.modules.bot_api import BotAPI
        bot_api = BotAPI()

        url = p.get("url", "")
        file_type = int(p.get("type", 1))
        target = p.get("targetOpenid", "")
        target_type = p.get("targetType", "group")
        srv_send = p.get("srvSendMsg", False)

        if not url or not target:
            return f"缺少必要参数(url={bool(url)}, target={bool(target)})"

        type_map = {"image": 1, "video": 2, "audio": 3, "file": 4}
        ft = type_map.get(str(file_type), file_type) if isinstance(file_type, str) else file_type

        try:
            if target_type == "group":
                r = bot_api.upload_group_file(
                    group_openid=target,
                    file_type=ft,
                    url=url,
                    srv_send_msg=srv_send,
                )
            else:
                r = bot_api.upload_file(
                    openid=target,
                    file_type=ft,
                    url=url,
                    srv_send_msg=srv_send,
                )
            return f"URL媒体发送成功: {url[:60]}"
        except Exception as e:
            raise RuntimeError(f"URL媒体发送失败: {e}")

    # ── 群管理指令消费 ──

    def _consume_group_commands(self) -> None:
        """查询并消费云端排队的群管理指令（group_fetch_members / group_mute）。"""
        try:
            with httpx.Client(timeout=10.0) as client:
                resp = client.post(
                    self.api_url,
                    json={
                        "action": "kv/poll_group",
                        "last_id": getattr(self, "_last_group_cmd_id", ""),
                        "_token": KV_SHARED_TOKEN,
                    },
                )
                resp.raise_for_status()
                result = resp.json()
                if result.get("code") != 0 or not result.get("data"):
                    return

                cmds = result["data"] if isinstance(result["data"], list) else [result["data"]]
                for cmd in cmds:
                    self._execute_group_command(cmd)

        except Exception as e:
            logger.debug(f"[CB-Consumer] 群管理指令消费跳过: {e}")

    def _execute_group_command(self, cmd: Dict[str, Any]) -> None:
        """分发单条群管理指令。"""
        key = cmd.get("key", "")
        doc_id = cmd.get("_id") or cmd.get("id")
        value_str = cmd.get("value", "")

        logger.info(f"[CB-Consumer] 收到群管理指令: {key} (id={doc_id})")

        try:
            params = json.loads(value_str) if isinstance(value_str, str) else value_str
        except (json.JSONDecodeError, TypeError):
            self._mark_consumed(doc_id, f"JSON 解析失败: {value_str[:80]}", success=False)
            return

        handlers = {
            "group_fetch_members": self._handle_group_fetch_members,
            "group_mute": self._handle_group_mute_kv,
        }
        handler = handlers.get(key)
        if not handler:
            self._mark_consumed(doc_id, f"未知群指令: {key}", success=False)
            return

        try:
            result_msg = handler(params)
            self._mark_consumed(doc_id, result_msg, success=True)
            logger.info(f"[CB-Consumer] 群指令 {key} 完成: {result_msg}")
        except Exception as e:
            err_msg = f"执行失败: {e}"
            logger.error(f"[CB-Consumer] 群指令 {key} {err_msg}")
            self._mark_consumed(doc_id, err_msg, success=False)

    def _get_bot_api(self):
        """获取已认证的 bot_api 实例（优先复用主进程 bot.api，否则新建）。"""
        # 优先复用主进程已持有有效 token 的实例
        try:
            import src.main as _main_module
            if hasattr(_main_module, 'bot'):
                inst = getattr(_main_module.bot, 'api', None)
                if inst is not None:
                    return inst
        except Exception:
            pass
        # fallback：新建实例（复用全局 token_manager）
        from src.modules.bot_api import BotAPI
        return BotAPI()

    def _handle_group_fetch_members(self, p: Dict[str, Any]) -> str:
        """调 QQ API 拉取群成员列表，回写到云端 group/member_sync。"""
        group_openid = p.get("group_openid", "")
        if not group_openid:
            return "缺少 group_openid"

        import asyncio
        try:
            bot_api = self._get_bot_api()
            # 在事件循环中运行异步方法
            loop = asyncio.new_event_loop()
            try:
                result = loop.run_until_complete(
                    bot_api.list_group_members(group_openid, limit=200)
                )
            finally:
                loop.close()

            members = result.get("members", [])
            logger.info(f"[CB-Consumer] 拉取群成员: {group_openid[:12]}... 共 {len(members)} 人")

            # 回写到云端
            with httpx.Client(timeout=15.0) as client:
                client.post(self.api_url, json={
                    "action": "group/member_sync",
                    "group_openid": group_openid,
                    "members": members,
                    "_token": KV_SHARED_TOKEN,
                })

            return f"已拉取 {len(members)} 个成员"
        except Exception as e:
            raise RuntimeError(f"拉取群成员失败: {e}")

    def _handle_group_mute_kv(self, p: Dict[str, Any]) -> str:
        """消费禁言 KV 指令，调用 bot API 执行禁言。"""
        group_openid = p.get("groupOpenid", p.get("group_openid", ""))
        member_openid = p.get("memberOpenid", p.get("member_openid", ""))
        duration = int(p.get("duration", 0))

        if not (group_openid and member_openid):
            return "缺少群或成员 OpenID"

        import asyncio
        try:
            bot_api = self._get_bot_api()

            loop = asyncio.new_event_loop()
            try:
                result = loop.run_until_complete(
                    bot_api.set_group_member_mute(group_openid, member_openid, duration)
                )
            finally:
                loop.close()

            return f"禁言结果: {result}"
        except Exception as e:
            raise RuntimeError(f"禁言操作失败: {e}")

    # ════════════════════════════════════════
    # ── 频道论坛/成员管理指令消费器 ──
    # ════════════════════════════════════════

    def _consume_channel_commands(self) -> None:
        """查询并消费云端排队的频道指令（channel_* / channel_member_*）。"""
        try:
            with httpx.Client(timeout=10.0) as client:
                resp = client.post(
                    self.api_url,
                    json={
                        "action": "kv/poll_channel",
                        "last_id": getattr(self, "_last_channel_cmd_id", ""),
                        "_token": KV_SHARED_TOKEN,
                    },
                )
                resp.raise_for_status()
                result = resp.json()
                if result.get("code") != 0 or not result.get("data"):
                    return

                cmds = result["data"] if isinstance(result["data"], list) else [result["data"]]
                for cmd in cmds:
                    self._execute_channel_command(cmd)

        except Exception as e:
            logger.debug(f"[CB-Consumer] 频道指令消费跳过: {e}")

    def _execute_channel_command(self, cmd: Dict[str, Any]) -> None:
        """分发单条频道指令。"""
        key = cmd.get("key", "")
        doc_id = cmd.get("_id") or cmd.get("id")
        value_str = cmd.get("value", "")

        logger.info(f"[CB-Consumer] 收到频道指令: {key} (id={doc_id})")

        try:
            params = json.loads(value_str) if isinstance(value_str, str) else value_str
        except (json.JSONDecodeError, TypeError):
            self._mark_consumed(doc_id, f"JSON 解析失败: {value_str[:80]}", success=False)
            return

        # 帖子操作
        post_handlers = {
            "channel_create": self._ch_handle_post_create,
            "channel_essence": self._ch_handle_essence,
            "channel_unessence": self._ch_handle_unessence,
            "channel_pin": self._ch_handle_pin,
            "channel_unpin": self._ch_handle_unpin,
            "channel_comment": self._ch_handle_comment,
            "channel_get": self._ch_handle_get_thread,
        }
        # 成员操作
        member_handlers = {
            "channel_member_list": self._ch_handle_member_list,
            "channel_member_info": self._ch_handle_member_info,
            "channel_member_kick": self._ch_handle_member_kick,
            "channel_member_mute": self._ch_handle_member_mute,
            "channel_member_role_list": self._ch_handle_role_list,
            "channel_member_role_create": self._ch_handle_role_create,
            "channel_member_role_update": self._ch_handle_role_update,
            "channel_member_role_delete": self._ch_handle_role_delete,
            "channel_member_role_assign": self._ch_handle_role_assign,
        }

        handler = post_handlers.get(key) or member_handlers.get(key)
        if not handler:
            self._mark_consumed(doc_id, f"未知频道指令: {key}", success=False)
            return

        try:
            result_msg = handler(params)
            self._mark_consumed(doc_id, result_msg, success=True)
            logger.info(f"[CB-Consumer] 频道指令 {key} 完成: {result_msg}")
        except Exception as e:
            err_msg = f"执行失败: {e}"
            logger.error(f"[CB-Consumer] 频道指令 {key} {err_msg}")
            self._mark_consumed(doc_id, err_msg, success=False)

    # ── 帖子操作 handler ──

    def _ch_handle_post_create(self, p: Dict[str, Any]) -> str:
        """在论坛子频道发表帖子。"""
        channel_id = p.get("channelId", "")
        title = p.get("title", "")
        content = p.get("content", "")
        if not (channel_id and title):
            return "缺少 channelId 或 title"

        import asyncio
        bot_api = self._get_bot_api()
        loop = asyncio.new_event_loop()
        try:
            result = loop.run_until_complete(
                bot_api.publish_feed(channel_id, title, content)
            )
            return f"发帖成功: {result}"
        finally:
            loop.close()

    def _ch_handle_essence(self, p: Dict[str, Any]) -> str:
        """设精华。"""
        return self._ch_essence_op(p, is_essence=True)

    def _ch_handle_unessence(self, p: Dict[str, Any]) -> str:
        """取消精华。"""
        return self._ch_essence_op(p, is_essence=False)

    def _ch_essence_op(self, p: Dict[str, Any], is_essence: bool) -> str:
        channel_id = p.get("channelId", "")
        thread_id = p.get("postId", p.get("threadId", ""))
        if not (channel_id and thread_id):
            return "缺少 channelId 或 postId/threadId"

        import asyncio
        bot_api = self._get_bot_api()
        loop = asyncio.new_event_loop()
        try:
            result = loop.run_until_complete(
                bot_api.batch_essence(channel_id, [thread_id], is_essence=is_essence)
            )
            label = "设精华" if is_essence else "取消精华"
            return f"{label}成功: {result}"
        finally:
            loop.close()

    def _ch_handle_pin(self, p: Dict[str, Any]) -> str:
        """置顶。"""
        return self._ch_pin_op(p, is_top=True)

    def _ch_handle_unpin(self, p: Dict[str, Any]) -> str:
        """取消置顶。"""
        return self._ch_pin_op(p, is_top=False)

    def _ch_pin_op(self, p: Dict[str, Any], is_top: bool) -> str:
        channel_id = p.get("channelId", "")
        thread_id = p.get("postId", p.get("threadId", ""))
        if not (channel_id and thread_id):
            return "缺少 channelId 或 postId/threadId"

        import asyncio
        bot_api = self._get_bot_api()
        loop = asyncio.new_event_loop()
        try:
            result = loop.run_until_complete(
                bot_api.top_feed_action(channel_id, thread_id, is_top=is_top)
            )
            label = "置顶" if is_top else "取消置顶"
            return f"{label}成功: {result}"
        finally:
            loop.close()

    def _ch_handle_comment(self, p: Dict[str, Any]) -> str:
        """评论帖子（在帖子下创建评论）。"""
        channel_id = p.get("channelId", "")
        thread_id = p.get("postId", p.get("threadId", ""))
        content = p.get("content", "")
        if not (channel_id and thread_id and content):
            return "缺少 channelId、postId 或 content"

        import asyncio
        bot_api = self._get_bot_api()
        loop = asyncio.new_event_loop()
        try:
            result = loop.run_until_complete(
                bot_api._request("POST", f"/channels/{channel_id}/threads/{thread_id}/comments",
                                 json={"content": content})
            )
            return f"评论成功: {result}"
        finally:
            loop.close()

    def _ch_handle_get_thread(self, p: Dict[str, Any]) -> str:
        """查询帖子详情。"""
        channel_id = p.get("channelId", "")
        thread_id = p.get("postId", p.get("threadId", ""))
        if not (channel_id and thread_id):
            return "缺少 channelId 或 postId/threadId"

        import asyncio
        bot_api = self._get_bot_api()
        loop = asyncio.new_event_loop()
        try:
            result = loop.run_until_complete(
                bot_api.get_feed_detail(channel_id, thread_id)
            )
            return f"帖子详情: {result}"
        finally:
            loop.close()

    # ── 成员操作 handler ──

    def _ch_handle_member_list(self, p: Dict[str, Any]) -> str:
        """获取频道成员列表。"""
        guild_id = p.get("channelId", p.get("guildId", ""))  # 小程序传的 channelId 实际可能是 guild_id
        if not guild_id:
            return "缺少 guildId/channelId"

        import asyncio
        bot_api = self._get_bot_api()
        loop = asyncio.new_event_loop()
        try:
            result = loop.run_until_complete(
                bot_api.get_guild_member_list(guild_id, limit=int(p.get("limit", 100)))
            )
            return f"成员列表: {result}"
        finally:
            loop.close()

    def _ch_handle_member_info(self, p: Dict[str, Any]) -> str:
        """获取单个成员信息。"""
        guild_id = p.get("channelId", p.get("guildId", ""))
        user_id = p.get("memberId", p.get("userId", ""))
        if not (guild_id and user_id):
            return "缺少 guildId 或 memberId"

        import asyncio
        bot_api = self._get_bot_api()
        loop = asyncio.new_event_loop()
        try:
            result = loop.run_until_complete(
                bot_api.get_guild_member(guild_id, user_id)
            )
            return f"成员信息: {result}"
        finally:
            loop.close()

    def _ch_handle_member_kick(self, p: Dict[str, Any]) -> str:
        """踢出频道成员（DELETE /guilds/{guild_id}/members/{user_id}）。"""
        guild_id = p.get("channelId", p.get("guildId", ""))
        user_id = p.get("memberId", p.get("userId", ""))
        if not (guild_id and user_id):
            return "缺少 guildId 或 memberId"

        import asyncio
        bot_api = self._get_bot_api()
        loop = asyncio.new_event_loop()
        try:
            result = loop.run_until_complete(
                bot_api._request("DELETE", f"/guilds/{guild_id}/members/{user_id}")
            )
            return f"踢出成功: {result}"
        finally:
            loop.close()

    def _ch_handle_member_mute(self, p: Dict[str, Any]) -> str:
        """禁言频道成员。"""
        guild_id = p.get("channelId", p.get("guildId", ""))
        user_id = p.get("memberId", p.get("userId", ""))
        duration = int(p.get("duration", 0))
        if not (guild_id and user_id):
            return "缺少 guildId 或 memberId"

        import asyncio
        bot_api = self._get_bot_api()
        loop = asyncio.new_event_loop()
        try:
            # 频道禁言 API：PATCH /guilds/{guild_id}/members/{user_id}/mute
            result = loop.run_until_complete(
                bot_api._request("PATCH", f"/guilds/{guild_id}/members/{user_id}/mute",
                                 json={"mute_seconds": str(duration)})
            )
            return f"禁言结果: {result}"
        finally:
            loop.close()

    def _ch_handle_role_list(self, p: Dict[str, Any]) -> str:
        """获取身份组列表。"""
        guild_id = p.get("channelId", p.get("guildId", ""))
        if not guild_id:
            return "缺少 guildId"

        import asyncio
        bot_api = self._get_bot_api()
        loop = asyncio.new_event_loop()
        try:
            result = loop.run_until_complete(
                bot_api._request("GET", f"/guilds/{guild_id}/roles")
            )
            return f"身份组列表: {result}"
        finally:
            loop.close()

    def _ch_handle_role_create(self, p: Dict[str, Any]) -> str:
        """创建身份组。"""
        guild_id = p.get("channelId", p.get("guildId", ""))
        name = p.get("name", "")
        color = int(p.get("color", 0))
        if not (guild_id and name):
            return "缺少 guildId 或 name"

        import asyncio
        bot_api = self._get_bot_api()
        loop = asyncio.new_event_loop()
        try:
            result = loop.run_until_complete(
                bot_api._request("POST", f"/guilds/{guild_id}/roles",
                                 json={"name": name, "color": color})
            )
            return f"创建身份组成功: {result}"
        finally:
            loop.close()

    def _ch_handle_role_update(self, p: Dict[str, Any]) -> str:
        """修改身份组。"""
        guild_id = p.get("channelId", p.get("guildId", ""))
        role_id = p.get("roleId", "")
        if not (guild_id and role_id):
            return "缺少 guildId 或 roleId"

        import asyncio
        bot_api = self._get_bot_api()
        loop = asyncio.new_event_loop()
        try:
            payload = {k: v for k, v in p.items()
                       if k in ("name", "color") and v is not None}
            result = loop.run_until_complete(
                bot_api._request("PATCH", f"/guilds/{guild_id}/roles/{role_id}", json=payload)
            )
            return f"修改身份组成功: {result}"
        finally:
            loop.close()

    def _ch_handle_role_delete(self, p: Dict[str, Any]) -> str:
        """删除身份组。"""
        guild_id = p.get("channelId", p.get("guildId", ""))
        role_id = p.get("roleId", "")
        if not (guild_id and role_id):
            return "缺少 guildId 或 roleId"

        import asyncio
        bot_api = self._get_bot_api()
        loop = asyncio.new_event_loop()
        try:
            result = loop.run_until_complete(
                bot_api._request("DELETE", f"/guilds/{guild_id}/roles/{role_id}")
            )
            return f"删除身份组成功: {result}"
        finally:
            loop.close()

    def _ch_handle_role_assign(self, p: Dict[str, Any]) -> str:
        """修改成员身份组。"""
        guild_id = p.get("channelId", p.get("guildId", ""))
        user_id = p.get("memberId", p.get("userId", ""))
        role_ids = p.get("roleIds", p.get("roleId", ""))
        if not (guild_id and user_id):
            return "缺少 guildId 或 memberId"

        import asyncio
        bot_api = self._get_bot_api()
        loop = asyncio.new_event_loop()
        try:
            # role_ids 可以是逗号分隔字符串或列表
            if isinstance(role_ids, str):
                role_ids = [r.strip() for r in role_ids.split(",") if r.strip()]
            result = loop.run_until_complete(
                bot_api._request("PUT", f"/guilds/{guild_id}/members/{user_id}/roles/{role_ids[0] if len(role_ids) == 1 else ''}",
                                 json={"role_ids": role_ids})
            )
            return f"修改成员身份组成功: {result}"
        finally:
            loop.close()

    # ════════════════════════════════════════
    # ── 设置/邮件指令消费器（SMTP测试/重载/验证码邮件）──
    # ════════════════════════════════════════

    def _consume_settings_commands(self) -> None:
        """查询并消费云端排队的设置/邮件指令。"""
        try:
            with httpx.Client(timeout=10.0) as client:
                resp = client.post(
                    self.api_url,
                    json={
                        "action": "kv/poll_settings",
                        "last_id": getattr(self, "_last_settings_cmd_id", ""),
                        "_token": KV_SHARED_TOKEN,
                    },
                )
                resp.raise_for_status()
                result = resp.json()
                if result.get("code") != 0 or not result.get("data"):
                    return

                cmds = result["data"] if isinstance(result["data"], list) else [result["data"]]
                for cmd in cmds:
                    self._execute_settings_command(cmd)

        except Exception as e:
            logger.debug(f"[CB-Consumer] 设置/邮件指令消费跳过: {e}")

    def _execute_settings_command(self, cmd: Dict[str, Any]) -> None:
        """分发单条设置/邮件指令。"""
        key = cmd.get("key", "")
        doc_id = cmd.get("_id") or cmd.get("id")
        value_str = cmd.get("value", "")

        logger.info(f"[CB-Consumer] 收到设置/邮件指令: {key} (id={doc_id})")

        try:
            params = json.loads(value_str) if isinstance(value_str, str) else value_str
        except (json.JSONDecodeError, TypeError):
            self._mark_consumed(doc_id, f"JSON 解析失败: {value_str[:80]}", success=False)
            return

        handlers = {
            "settings_smtp_test": self._handle_smtp_test_kv,
            "settings_smtp_reload": self._handle_smtp_reload_kv,
            "auth_send_code": self._handle_auth_send_code_kv,
            # Markdown 发送/编辑/群发（小程序→桌面bot中继）
            "md_send": self._handle_md_send_kv,
            "md_edit": self._handle_md_edit_kv,
            "md_broadcast": self._handle_md_broadcast_kv,
        }
        handler = handlers.get(key)
        if not handler:
            self._mark_consumed(doc_id, f"未知设置指令: {key}", success=False)
            return

        try:
            result_msg = handler(params)
            self._mark_consumed(doc_id, result_msg, success=True)
            logger.info(f"[CB-Consumer] 设置指令 {key} 完成: {result_msg}")
        except Exception as e:
            err_msg = f"执行失败: {e}"
            logger.error(f"[CB-Consumer] 设置指令 {key} {err_msg}")
            self._mark_consumed(doc_id, err_msg, success=False)

    def _handle_smtp_test_kv(self, p: Dict[str, Any]) -> str:
        """执行 SMTP 测试邮件发送。"""
        recipient = (p.get("recipient") or "").strip()
        if not recipient or "@" not in recipient:
            return "缺少收件人邮箱"

        import _auth as auth_mod
        cfg = auth_mod._load_smtp_config()
        if not cfg.get("server"):
            return "SMTP 未配置，请先在桌面端设置页配置 SMTP"

        subject = "BOTbuddy SMTP 测试邮件"
        body = (
            "这是一封来自 BOTbuddy 的 SMTP 配置测试邮件。\n"
            "如果您收到此邮件，说明 SMTP 发件配置正确。\n\n"
            f"发送时间: {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}\n"
            f"收件人: {recipient}\n"
        )
        ok, msg = auth_mod._send_smtp_email(recipient, subject, body, cfg)
        return msg if ok else f"发送失败: {msg}"

    def _handle_smtp_reload_kv(self, p: Dict[str, Any]) -> str:
        """SMTP 配置重载（桌面端下次发邮件时自动读最新配置，此处仅记录）。"""
        source = p.get("source", "unknown")
        logger.info(f"[CB-Consumer] 收到 SMTP 重载请求 (source={source})，无需额外操作")
        return "SMTP 重载确认（已记录）"

    def _handle_auth_send_code_kv(self, p: Dict[str, Any]) -> str:
        """使用云端生成的验证码直接发送邮件（不重新生成 code）。"""
        email_addr = (p.get("email") or "").strip()
        code = (p.get("code") or "").strip()
        purpose = p.get("purpose", "注册")
        if not email_addr or not code:
            return f"参数缺失: email={bool(email_addr)}, code={bool(code)}"

        import _auth as auth_mod
        cfg = auth_mod._load_smtp_config()
        if not cfg.get("server"):
            return "SMTP 未配置"

        subject = f"BOTbuddy {purpose}验证码"
        body = f"您的{purpose}验证码是：{code}\n验证码 10 分钟内有效，请勿泄露给他人。"
        ok, msg = auth_mod._send_smtp_email(email_addr, subject, body, cfg)
        return msg if ok else f"验证码邮件发送失败: {msg}"

    # ── Markdown 发送/编辑/群发 handler ──

    def _handle_md_send_kv(self, p: Dict[str, Any]) -> str:
        """执行 Markdown 消息发送（经 bot_api 发送到 QQ）。"""
        scope = (p.get("scope") or "").strip()
        target_id = (p.get("target_id") or "").strip()
        content = (p.get("content") or "").strip()
        keyboard = p.get("keyboard")
        if not all([scope, target_id, content]):
            return f"参数缺失: scope={bool(scope)}, target={bool(target_id)}, content={bool(content)}"

        try:
            bot_api = self._get_bot_api()
            import asyncio
            loop = asyncio.new_event_loop()
            try:
                kb_json = json.dumps(keyboard) if keyboard else None
                if scope == "group":
                    result = loop.run_until_complete(
                        bot_api.send_group_message(target_id, content, msg_type=2, keyboard=kb_json)
                    )
                elif scope == "c2c":
                    result = loop.run_until_complete(
                        bot_api.send_c2c_message(target_id, content, msg_type=2, keyboard=kb_json)
                    )
                else:
                    return f"不支持的目标类型: {scope}"
                return f"发送成功: {result}"
            finally:
                loop.close()
        except Exception as e:
            return f"MD发送失败: {e}"

    def _handle_md_edit_kv(self, p: Dict[str,Any]) -> str:
        """编辑 = 撤回原消息 + 重新发送（QQ v2 无编辑接口，2分钟内有效）。"""
        scope = (p.get("scope") or "").strip()
        target_id = (p.get("target_id") or "").strip()
        msg_id = (p.get("msg_id") or "").strip()
        content = (p.get("content") or "").strip()
        keyboard = p.get("keyboard")
        if not all([scope, target_id, msg_id, content]):
            return "参数缺失"

        try:
            bot_api = self._get_bot_api()
            import asyncio
            loop = asyncio.new_event_loop()
            try:
                # 1. 撤回原消息
                if scope == "group":
                    loop.run_until_complete(bot_api.delete_group_message(target_id, msg_id))
                else:
                    loop.run_until_complete(bot_api.delete_c2c_message(target_id, msg_id))
                # 2. 重发新内容
                kb_json = json.dumps(keyboard) if keyboard else None
                if scope == "group":
                    result = loop.run_until_complete(
                        bot_api.send_group_message(target_id, content, msg_type=2, keyboard=kb_json)
                    )
                else:
                    result = loop.run_until_complete(
                        bot_api.send_c2c_message(target_id, content, msg_type=2, keyboard=kb_json)
                    )
                return f"编辑成功(撤回+重发): {result}"
            finally:
                loop.close()
        except Exception as e:
            return f"MD编辑失败: {e}"

    def _handle_md_broadcast_kv(self, p: Dict[str, Any]) -> str:
        """群发：遍历已启用群列表逐个发送。"""
        content = (p.get("content") or "").strip()
        keyboard = p.get("keyboard")
        if not content:
            return "内容不能为空"

        try:
            # 读取群发配置
            bc_path = os.path.join(self._bot_dir, "data", "broadcast_groups.json")
            groups = []
            if os.path.exists(bc_path):
                with open(bc_path, encoding="utf-8") as f:
                    bc_data = json.load(f)
                groups = [g for g in bc_data if g.get("enabled", True)]

            if not groups:
                return "无已启用的群发目标"

            bot_api = self._get_bot_api()
            import asyncio
            loop = asyncio.new_event_loop()
            try:
                kb_json = json.dumps(keyboard) if keyboard else None
                success = 0
                fail = 0
                for g in groups:
                    gid = g.get("group_openid") or g.get("id") or ""
                    if not gid:
                        fail += 1; continue
                    try:
                        loop.run_until_complete(
                            bot_api.send_group_message(gid, content, msg_type=2, keyboard=kb_json)
                        )
                        success += 1
                    except Exception:
                        fail += 1
                return f"群发完成: {success}成功, {fail}失败"
            finally:
                loop.close()
        except Exception as e:
            return f"群发失败: {e}"

    # ── 日报投递 handler（内容已由云端生成，本机仅负责发送）──

    def _consume_report_commands(self) -> None:
        """查询并消费云端排队的日报发送指令。"""
        try:
            with httpx.Client(timeout=10.0) as client:
                resp = client.post(
                    self.api_url,
                    json={"action": "kv/poll_report", "_token": KV_SHARED_TOKEN},
                )
                resp.raise_for_status()
                result = resp.json()
                if result.get("code") != 0 or not result.get("data"):
                    return
                cmds = result["data"] if isinstance(result["data"], list) else [result["data"]]
                for cmd in cmds:
                    self._execute_report_command(cmd)
        except Exception as e:
            logger.debug(f"[CB-Consumer] 日报指令消费跳过: {e}")

    def _execute_report_command(self, cmd: Dict[str, Any]) -> None:
        """投递云端生成的日报到 QQ（group/c2c），本机不做任何数据生成。"""
        doc_id = cmd.get("_id") or cmd.get("id")
        value_str = cmd.get("value", "")
        try:
            params = json.loads(value_str) if isinstance(value_str, str) else value_str
        except (json.JSONDecodeError, TypeError):
            self._mark_consumed(doc_id, f"JSON 解析失败: {value_str[:80]}", success=False)
            return

        content = (params.get("content") or "").strip()
        scope = (params.get("targetScope") or "").strip()
        target_id = (params.get("targetId") or "").strip()
        if not all([content, scope, target_id]):
            self._mark_consumed(doc_id, "参数缺失: content/scope/target", success=False)
            return

        try:
            bot_api = self._get_bot_api()
            import asyncio
            loop = asyncio.new_event_loop()
            try:
                if scope == "group":
                    r = loop.run_until_complete(
                        bot_api.send_group_message(target_id, content, msg_type=0)
                    )
                elif scope == "c2c":
                    r = loop.run_until_complete(
                        bot_api.send_c2c_message(target_id, content, msg_type=0)
                    )
                else:
                    self._mark_consumed(doc_id, f"不支持的目标类型: {scope}", success=False)
                    return
                self._mark_consumed(doc_id, f"日报已发送: {r}", success=True)
            finally:
                loop.close()
        except Exception as e:
            self._mark_consumed(doc_id, f"日报发送失败: {e}", success=False)


# ── 全局单例 ──
_consumer_instance: Optional[CloudBaseCommandConsumer] = None


def get_consumer() -> Optional[CloudBaseCommandConsumer]:
    global _consumer_instance
    return _consumer_instance


def start_cloudbase_consumer() -> Optional[CloudBaseCommandConsumer]:
    """启动 CloudBase 命令消费者（main.py 调用入口）"""
    global _consumer_instance
    if _consumer_instance is None:
        _consumer_instance = CloudBaseCommandConsumer()
    _consumer_instance.start()
    return _consumer_instance


def stop_cloudbase_consumer() -> None:
    """停止消费者"""
    global _consumer_instance
    if _consumer_instance:
        _consumer_instance.stop()
