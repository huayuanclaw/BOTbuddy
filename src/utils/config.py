"""
配置管理模块 - 加载和访问 config.yaml 中的配置
支持环境变量替换: ${VAR_NAME} 或 ${VAR_NAME:default}
"""
import os
import re
import sys
import yaml
from pathlib import Path
from dotenv import load_dotenv


def _project_root() -> Path:
    """定位项目根目录（同时兼容开发态与 PyInstaller 打包态）。

    - 开发态：config.py 位于 <root>/src/utils/config.py，上溯三级即 root。
    - 打包态（sys.frozen）：可执行文件在 <root>/qqbot.exe，用其所在目录作为 root。
      这样 .env / config.yaml / config.prod.yaml 与 exe 同目录即可被正确加载。
    """
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parent.parent.parent


def data_dir() -> Path:
    """数据目录（同时兼容开发态与 PyInstaller 打包态）。

    打包态（sys.frozen）：<exe 所在目录>/data，与 GUI 侧 BOT_DIR/data 一致，
    保证 bot 写入的 health.json / stats.json / gui_bridge_token.txt /
    broadcast_groups.json 等能被控制面板正确读取。
    """
    return _project_root() / "data"


def _expand_env_vars(value):
    """递归替换配置中的环境变量占位符"""
    if isinstance(value, str):
        # 匹配 ${VAR} 或 ${VAR:default}
        pattern = r'\$\{([^}:]+)(?::([^}]*))?\}'
        
        def replace(match):
            var_name = match.group(1)
            default = match.group(2) if match.group(2) is not None else ""
            return os.environ.get(var_name, default)
        
        return re.sub(pattern, replace, value)
    elif isinstance(value, dict):
        return {k: _expand_env_vars(v) for k, v in value.items()}
    elif isinstance(value, list):
        return [_expand_env_vars(item) for item in value]
    return value


class Config:
    _instance = None
    _config: dict = {}

    def __new__(cls):
        if cls._instance is None:
            cls._instance = super().__new__(cls)
        return cls._instance

    def load(self, config_path: str = None):
        root = _project_root()

        # 1. 加载 .env 文件（如果存在）
        env_path = root / ".env"
        if env_path.exists():
            load_dotenv(env_path)

        # 2. 确定配置文件路径
        if config_path is None:
            env = os.environ.get("BOT_ENV", "")
            if env == "production":
                config_path = root / "config.prod.yaml"
            else:
                config_path = root / "config.yaml"
        
        # 3. 加载 YAML 配置
        with open(config_path, "r", encoding="utf-8") as f:
            raw_config = yaml.safe_load(f)

        # 4. 展开环境变量
        self._config = _expand_env_vars(raw_config)

        # 5. 合并模块开关覆盖层（GUI/控制面板持久化的用户切换，
        #    优先级高于主配置 modules 段；覆盖层只存 data/modules_override.yaml，
        #    绝不回写主配置，避免污染 config.yaml / config.prod.yaml）。
        ov = self._load_modules_override()
        if ov:
            merged = dict(self._config.get("modules") or {})
            merged.update(ov)
            self._config["modules"] = merged

        return self

    def get(self, *keys, default=None):
        """通过链式键名获取配置值，如 config.get('bot', 'app_id')"""
        val = self._config
        for k in keys:
            if isinstance(val, dict):
                val = val.get(k)
            else:
                return default
            if val is None:
                return default
        return val

    @property
    def app_id(self) -> str:
        return self.get("bot", "app_id", default="")

    @property
    def app_secret(self) -> str:
        return self.get("bot", "app_secret", default="")

    @property
    def environment(self) -> str:
        return self.get("bot", "environment", default="sandbox")

    @property
    def api_base(self) -> str:
        if self.environment == "production":
            return self.get("api", "production_base")
        return self.get("api", "sandbox_base")

    @property
    def token_url(self) -> str:
        return self.get("api", "token_url")

    @property
    def intents(self) -> int:
        """根据配置计算 intents 位掩码

        频道事件位（来自 QQ Bot 官方文档）：
          GUILDS                  (1 << 0)   频道/子频道增删改
          GUILD_MEMBERS           (1 << 1)   频道成员变动
          GUILD_MESSAGES          (1 << 9)   频道全部消息（仅私域机器人）
          GUILD_MESSAGE_REACTIONS (1 << 10)  频道消息表态
          DIRECT_MESSAGE          (1 << 12)  频道私信
          INTERACTION             (1 << 26)  互动事件
          MESSAGE_AUDIT           (1 << 27)  消息审核结果
          FORUMS_EVENT            (1 << 28)  论坛事件（仅私域）
          AUDIO_ACTION            (1 << 29)  音频/麦克风
          PUBLIC_GUILD_MESSAGES   (1 << 30)  频道 @机器人（公域）

        群聊事件位：
          GROUP_MEMBER_CHANGE     (1 << 24)
          GROUP_AND_C2C_EVENT     (1 << 25)
        """
        intents_cfg = self.get("intents") or {}
        value = 0
        if intents_cfg.get("guilds"):
            value |= (1 << 0)
        if intents_cfg.get("guild_members"):
            value |= (1 << 1)
        if intents_cfg.get("guild_messages"):
            value |= (1 << 9)
        if intents_cfg.get("guild_message_reactions"):
            value |= (1 << 10)
        if intents_cfg.get("direct_message"):
            value |= (1 << 12)
        if intents_cfg.get("group_member"):
            value |= (1 << 24)
        if intents_cfg.get("group_and_c2c"):
            value |= (1 << 25)
        if intents_cfg.get("interaction"):
            value |= (1 << 26)
        if intents_cfg.get("message_audit"):
            value |= (1 << 27)
        if intents_cfg.get("forums_event"):
            value |= (1 << 28)
        if intents_cfg.get("audio_action"):
            value |= (1 << 29)
        if intents_cfg.get("at_messages"):
            value |= (1 << 30)
        return value

    @property
    def ai_config(self) -> dict:
        return self.get("ai") or {}

    @property
    def keywords(self) -> list:
        return self.get("keywords") or []

    @property
    def command_prefix(self) -> str:
        return self.get("command_prefix", default="/")

    @property
    def schedules(self) -> list:
        return self.get("schedules") or []

    @property
    def log_level(self) -> str:
        return self.get("logging", "level", default="INFO")

    @property
    def log_file(self) -> str:
        return self.get("logging", "file", default="data/bot.log")

    @property
    def rate_limit_config(self) -> dict:
        return self.get("rate_limit") or {"enabled": False}

    # ─── 模块开关（插件化/模块化第一阶段）───
    def is_module_enabled(self, module: str) -> bool:
        """判断某功能模块是否启用。

        模块开关配置规范格式（dict 形式，可扩展每模块专属子配置）：
            modules:
              community: { enabled: true }

        兼容旧式布尔简写：community: true（解析为启用）。

        - core 模块（或未指定）始终启用，不可通过配置关闭。
        - 未配置 modules 段（老配置）→ 全部启用，向后兼容。
        - modules 段存在但缺某模块 → 默认启用（true 语义）。
        """
        if not module or module == "core":
            return True
        modules = self.get("modules") or {}
        if not modules:
            return True
        entry = modules.get(module)
        if entry is None:
            return True
        if isinstance(entry, dict):
            return entry.get("enabled", True)
        return bool(entry)

    def modules_status(self) -> dict:
        """返回各模块启用状态（用于 /reload 输出与调试）"""
        from src.modules.module_map import MODULE_ORDER, MODULE_META
        result = {}
        for mod in MODULE_ORDER:
            result[mod] = {
                "enabled": self.is_module_enabled(mod),
                "name": MODULE_META.get(mod, {}).get("name", mod),
                "default": MODULE_META.get(mod, {}).get("default", True),
            }
        return result

    # ─── 模块开关覆盖层（持久化用户切换，不污染主配置文件）───
    def modules_override_path(self) -> "Path":
        """模块开关覆盖文件位置（运行时由控制面板写入，优先级高于主配置）。"""
        return data_dir() / "modules_override.yaml"

    def _load_modules_override(self) -> dict:
        """读取覆盖文件中的 modules 段（不存在/解析失败返回 {}）。"""
        try:
            p = self.modules_override_path()
            if p.exists():
                with open(p, "r", encoding="utf-8") as f:
                    d = yaml.safe_load(f) or {}
                return d.get("modules") or {}
        except Exception:
            pass
        return {}

    def set_module_enabled(self, module: str, enabled: bool) -> bool:
        """持久化某模块开关到覆盖文件，并立即更新内存配置。

        - core 模块不可关闭，返回 False。
        - 仅写入 data/modules_override.yaml（小文件、易重建），
          绝不重写主配置文件，避免污染 config.yaml / config.prod.yaml。
        """
        if not module or module == "core":
            return False
        ov_path = self.modules_override_path()
        ov = self._load_modules_override()
        ov[module] = {"enabled": bool(enabled)}
        tmp = str(ov_path) + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            yaml.safe_dump({"modules": ov}, f,
                           allow_unicode=True, default_flow_style=False,
                           sort_keys=False)
        os.replace(tmp, ov_path)
        # 立即更新内存，避免下次 load 才生效
        modules = dict(self._config.get("modules") or {})
        modules[module] = {"enabled": bool(enabled)}
        self._config["modules"] = modules
        return True

    def reset_module_overrides(self) -> bool:
        """删除覆盖文件，恢复主配置默认（全部按主配置 modules 段/默认启用）。

        删除失败时（如沙箱环境无回收站）改写为空覆盖层，等效恢复默认。
        """
        try:
            p = self.modules_override_path()
            try:
                if p.exists():
                    p.unlink()
            except Exception:
                # 删除失败则改写为空覆盖层（merged 后等同无覆盖 → 主配置默认）
                with open(p, "w", encoding="utf-8") as f:
                    yaml.safe_dump({"modules": {}}, f, allow_unicode=True,
                                   default_flow_style=False, sort_keys=False)
            # 重新加载以清掉内存里的覆盖
            self.load()
            return True
        except Exception:
            return False


# 全局单例
config = Config()
