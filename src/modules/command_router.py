"""
指令路由系统 - 解析命令并分发到对应处理函数
支持 / 前缀命令，统一处理频道、群聊、C2C 三种场景
"""
import re
from dataclasses import dataclass, field
from typing import Callable, Optional, Dict, List
from src.utils.config import config
from src.utils.logger import logger
from src.modules.module_map import MODULE_MAP, DEFAULT_MODULE


@dataclass
class CommandContext:
    """命令执行上下文"""
    # 消息来源类型: 'channel' | 'group' | 'c2c' | 'direct'
    scene: str
    # 消息 ID（用于被动回复）
    msg_id: str
    # 发送者信息
    sender_id: str
    sender_name: str = ""
    # 频道相关
    guild_id: str = ""
    channel_id: str = ""
    # 群/C2C 相关
    group_openid: str = ""
    user_openid: str = ""
    # 原始消息内容
    raw_content: str = ""
    # 消息中的图片 URL（如果有）
    image_url: str = ""
    # 命令名称
    command: str = ""
    # 命令参数列表
    args: List[str] = field(default_factory=list)
    # 原始数据
    raw_data: dict = field(default_factory=dict)

    @property
    def full_args(self) -> str:
        """所有参数拼接为字符串"""
        return " ".join(self.args)

    async def reply_text(self, text: str):
        """便捷回复方法：插件与内置命令均可 `await ctx.reply_text("...")`。

        内部委托 src.handlers.common._reply（最终走 message_handler 的发送通道，
        统一兼容 channel/group/c2c 三种场景）。
        """
        from src.handlers.common import _reply as _do_reply
        await _do_reply(self, text)


class CommandRouter:
    """指令路由器"""

    def __init__(self, prefix: str = "/"):
        self._prefix = prefix
        self._commands: Dict[str, Callable] = {}
        self._registrations: List[dict] = []  # 全部注册记录（含 module），供模块门禁热重载
        self._middlewares: List[Callable] = []

    def _resolve_module(self, name: str, module: str = None) -> str:
        """命令主键 → 归属模块（显式 > MODULE_MAP > 缺省 core）"""
        return module or MODULE_MAP.get(name.lower(), DEFAULT_MODULE)

    def _add(self, name: str, aliases: list, handler: Callable):
        """把命令主键与别名加入分发表"""
        self._commands[name.lower()] = handler
        if aliases:
            for alias in aliases:
                self._commands[alias.lower()] = handler

    def command(self, name: str, aliases: list = None, module: str = None,
                description: str = ""):
        """装饰器：注册命令处理器。

        module 可显式指定归属模块；否则按 MODULE_MAP 由命令主键推断（缺省 core）。
        注册时按 config.is_module_enabled(module) 决定是否真正加入分发表
        （注册期剔除：关闭的模块命令不会被加入 self._commands）。

        description 为可读的简短说明（GUI 服务应用页可展开时展示），可空。
        """
        def decorator(func):
            mod = self._resolve_module(name, module)
            self._registrations.append({
                "name": name.lower(),
                "aliases": [a.lower() for a in (aliases or [])],
                "func": func,
                "module": mod,
                "description": (description or "").strip(),
            })
            if config.is_module_enabled(mod):
                self._add(name, aliases, func)
            else:
                logger.info(f"[模块门禁] 模块 {mod} 已关闭，跳过注册命令: {self._prefix}{name}")
            return func
        return decorator

    def register(self, name: str, handler: Callable, aliases: list = None,
                 module: str = None, description: str = ""):
        """直接注册命令处理器。

        description 用途同 command() 装饰器（GUI 命令明细展示）。
        """
        mod = self._resolve_module(name, module)
        self._registrations.append({
            "name": name.lower(),
            "aliases": [a.lower() for a in (aliases or [])],
            "func": handler,
            "module": mod,
            "description": (description or "").strip(),
        })
        if config.is_module_enabled(mod):
            self._add(name, aliases, handler)

    def list_module_commands(self, module: str) -> list:
        """列出指定模块全部已注册的命令明细（不分启用态）。

        返回 dict 列表，每项含 name / aliases / description / enabled：
          - name: 命令主键
          - aliases: 别名列表（已小写）
          - description: 简短说明（可为空字符串）
          - enabled: 当前 config 视角下是否启用
        顺序：先按 name 排序，便于 GUI 稳定渲染。
        """
        out = []
        for reg in self._registrations:
            if reg["module"] != module:
                continue
            out.append({
                "name": reg["name"],
                "aliases": list(reg.get("aliases") or []),
                "description": reg.get("description", ""),
                "enabled": config.is_module_enabled(reg["module"]),
            })
        out.sort(key=lambda r: r["name"])
        return out

    def apply_module_gates(self):
        """按当前 config.modules 开关重建命令分发表（模块热重载）。

        遍历全部注册记录，仅保留启用模块的命令；保留注册顺序以兼容
        同名主键/别名「后注册覆盖先注册」的历史行为。
        """
        self._commands = {}
        for reg in self._registrations:
            if config.is_module_enabled(reg["module"]):
                self._add(reg["name"], reg["aliases"], reg["func"])
        enabled = sorted({r["module"] for r in self._registrations
                          if config.is_module_enabled(r["module"])})
        logger.info(
            f"[模块门禁] 已重建命令表：{len(self._commands)} 个触发词，"
            f"启用模块 {enabled}"
        )

    def use(self, middleware: Callable):
        """注册中间件（按顺序执行）"""
        self._middlewares.append(middleware)

    # 花园命令：参数和命令可无空格，如 浇1、种玫瑰3
    _GARDEN_NUMERIC_ARGS = {"浇", "施肥", "打药", "收获", "铲除"}
    # 种命令：种子名+地块号，如 种玫瑰3
    _GARDEN_SEED_PLOT = {"种", "plant"}

    def _split_cmd_args(self, body: str, cmd: str) -> List[str]:
        """从命令体中提取参数列表，支持命令与参数之间无空格"""
        parts = body.split(None, 1)
        if len(parts) < 2:
            return []

        raw_args = parts[1]

        # 花园命令：地块号可紧跟命令，如 浇1、施肥2
        if cmd in self._GARDEN_NUMERIC_ARGS:
            # 提取末尾连续数字作为地块号
            m = re.search(r'(\d+)\s*$', raw_args)
            if m:
                num = m.group(1)
                prefix = raw_args[:m.start()].strip()
                if prefix:
                    return [prefix, num]
                return [num]
            return [raw_args] if raw_args else []

        # 种命令：种子名+地块号，如 种玫瑰3 或 种 玫瑰 3
        if cmd in self._GARDEN_SEED_PLOT:
            # 尝试从末尾分离地块号(1-6)
            m = re.search(r'\s+(\d)\s*$', raw_args)
            if m:
                return [raw_args[:m.start()].strip(), m.group(1)]
            # 无空格：种玫瑰3 → 种子=玫瑰, 地块=3
            m2 = re.search(r'^(.+?)(\d)\s*$', raw_args)
            if m2:
                seed = m2.group(1).strip()
                plot = m2.group(2)
                if seed:
                    return [seed, plot]
            return [raw_args] if raw_args else []

        # 其他命令：按空格分隔
        return raw_args.split()

    def parse(self, content: str) -> Optional[tuple]:
        """解析命令，返回 (命令名, 参数列表) 或 None
        
        支持可选前缀：有前缀(如 /帮助)和无前缀(如 帮助)均可触发已注册命令
        支持命令与参数无空格：浇1、种玫瑰3
        """
        content = content.strip()
        # 移除 @机器人 前缀（兼容 <@!xxx> 和 <@xxx>，xxx 不限数字）
        content = re.sub(r"<@!?[^>]+>\s*", "", content).strip()
        if not content:
            return None

        # 判断是否带有命令前缀
        if self._prefix and content.startswith(self._prefix):
            # 有前缀：去掉前缀后解析
            body = content[len(self._prefix):]
        else:
            # 无前缀：直接用原始内容，但必须匹配已注册命令，否则不处理
            body = content

        parts = body.split(None, 1)
        if not parts:
            return None

        cmd = parts[0].lower()
        raw_args = parts[1] if len(parts) > 1 else ""

        # 处理命令与参数无空格的情况：如 浇1、种玫瑰3
        # 方法：尝试从 cmd 首部分离出已注册的命令名
        if cmd not in self._commands:
            # 按长度降序遍历已注册命令，优先匹配最长命令名
            registered = sorted(self._commands.keys(), key=len, reverse=True)
            for registered_cmd in registered:
                if cmd.startswith(registered_cmd):
                    # 分离成功：命令名 + 剩余参数
                    suffix = cmd[len(registered_cmd):]
                    cmd = registered_cmd
                    if raw_args:
                        raw_args = suffix + " " + raw_args
                    else:
                        raw_args = suffix
                    body = cmd + " " + raw_args
                    break

        # 无前缀时，只有命令在注册表中才视为命令（避免把普通聊天当成命令）
        if self._prefix and not content.startswith(self._prefix):
            if cmd not in self._commands:
                return None

        # 提取参数（支持无空格写法）
        args = self._split_cmd_args(body, cmd)

        return cmd, args

    async def handle(self, ctx: CommandContext) -> bool:
        """
        处理命令，返回 True 表示已处理，False 表示未匹配到命令
        """
        parsed = self.parse(ctx.raw_content)
        if parsed is None:
            return False

        cmd, args = parsed
        ctx.command = cmd
        ctx.args = args

        handler = self._commands.get(cmd)
        if handler is None:
            logger.debug(f"未知命令: {self._prefix}{cmd}")
            return False

        # 执行中间件
        for middleware in self._middlewares:
            try:
                result = await middleware(ctx)
                if result is False:
                    return True  # 中间件阻断
            except Exception as e:
                logger.error(f"中间件异常: {e}")

        # 执行命令处理器
        try:
            await handler(ctx)
            logger.info(f"[{ctx.scene}] 执行命令: {self._prefix}{cmd} | 用户: {ctx.sender_id}")
        except Exception as e:
            logger.error(f"命令 {cmd} 执行异常: {e}", exc_info=True)

        return True


# 全局路由器
router = CommandRouter(prefix=config.command_prefix)
