"""
AI 对话模块 - 接入 DeepSeek / 腾讯混元 / 自定义 OpenAI 兼容大模型
"""
import asyncio
import os
import time
import httpx
from collections import defaultdict, deque
from typing import AsyncIterator, Optional
from openai import AsyncOpenAI
from src.utils.config import config
from src.utils.logger import logger

# ── 速率限制：每用户每 N 秒最多 1 次 AI 调用 ──────────────
_RATE_LIMIT_SECONDS = 3          # 冷却时间（秒）
_user_last_call: dict = {}       # user_id -> 上次调用时间戳

# ── 历史 TTL：超过 N 秒未活跃的用户记录自动清除 ──────────
_HISTORY_TTL_SECONDS = 86400     # 24 小时
_user_last_active: dict = {}     # user_id -> 上次活跃时间戳
_HISTORY_CLEANUP_INTERVAL = 3600  # 每小时清理一次


def _check_rate_limit(user_id: str) -> bool:
    """返回 True 表示允许调用，False 表示触发限流"""
    now = time.time()
    last = _user_last_call.get(user_id, 0)
    if now - last < _RATE_LIMIT_SECONDS:
        return False
    _user_last_call[user_id] = now
    return True


def _sanitize_error(e: Exception) -> str:
    """将异常脱敏，只返回安全的错误类型描述，不泄露 API 内容"""
    msg = str(e)
    # 超时类
    if "timeout" in msg.lower() or "timed out" in msg.lower():
        return "请求超时，请稍后重试"
    # 认证类（含 API key 信息，绝对不能透出）
    if any(k in msg.lower() for k in ("401", "403", "auth", "key", "token", "credential")):
        return "服务认证失败，请联系管理员"
    # 限流类
    if any(k in msg.lower() for k in ("429", "rate limit", "too many")):
        return "AI 服务当前繁忙，请稍后重试"
    # 服务端错误
    if any(k in msg.lower() for k in ("500", "502", "503", "server error")):
        return "AI 服务暂时不可用，请稍后重试"
    # 兜底：只返回异常类型名，不返回消息体
    return f"调用异常（{type(e).__name__}），请稍后重试"


_IDENTITY_FIX_RULES = {
    "hunyuan": (
        "我是「BOTbuddy」，基于腾讯混元大模型构建的 QQ 智能养花助手。",
        [
            "deepseek", "DeepSeek", "深度求索", "openai", "OpenAI",
            "GPT", "gpt", "ChatGPT", "chatgpt",
            "claude", "Claude", "Anthropic",
        ],
    ),
    "deepseek": (
        "我是「BOTbuddy」，基于 DeepSeek 大模型构建的 QQ 智能养花助手。",
        [],
    ),  # deepseek 暂不拦截
}


def _fix_identity_reply(reply: str, provider: str) -> str:
    """
    后处理修正 AI 回复中的错误身份声明。
    当回复包含模型自我介绍的句子时，替换为正确的身份声明。
    """
    rule = _IDENTITY_FIX_RULES.get(provider)
    if not rule or not rule[1]:
        return reply

    correct_stmt, forbidden_keywords = rule
    lower = reply.lower()

    # 检测是否在回答身份问题（含"我是""基于""构建""模型"等关键词）
    identity_triggers = ["我是", "基于.*构建", "由.*开发", "我是.*模型", "什么模型", "大模型"]
    is_identity_reply = any(t in reply for t in identity_triggers[:5]) or any(kw in lower for kw in ["model", "gpt", "deepseek"])

    if not is_identity_reply:
        return reply

    # 如果回复中出现了禁止的关键词，整句替换为正确身份
    has_forbidden = any(kw.lower() in lower for kw in forbidden_keywords)
    if has_forbidden:
        logger.info(f"身份声明已修正: provider={provider}, 原回复含错误关键词")
        return correct_stmt

    return reply


class AIClient:
    """AI 大模型对话客户端"""

    def __init__(self):
        self._client: Optional[AsyncOpenAI] = None
        self._provider = "deepseek"
        self._model = "deepseek-chat"
        self._max_tokens = 1024
        self._temperature = 0.7
        self._system_prompt = "你是一个智能助手。"
        self._max_history = 10
        self._histories: dict = defaultdict(lambda: deque(maxlen=20))
        self._last_cleanup: float = time.time()

    def _cleanup_inactive_histories(self):
        """清理超过 TTL 未活跃的用户历史，防止内存无限增长"""
        now = time.time()
        if now - self._last_cleanup < _HISTORY_CLEANUP_INTERVAL:
            return
        self._last_cleanup = now
        expired = [uid for uid, t in _user_last_active.items()
                   if now - t > _HISTORY_TTL_SECONDS]
        for uid in expired:
            self._histories.pop(uid, None)
            _user_last_active.pop(uid, None)
            _user_last_call.pop(uid, None)
        if expired:
            logger.info(f"已清理 {len(expired)} 个不活跃用户的对话历史")

    def _ensure_init(self):
        """懒加载配置（支持内置 provider + 自定义 OpenAI 兼容模型）。"""
        if self._client is not None:
            return
        config.load()
        ai_cfg = config.ai_config

        self._provider = ai_cfg.get("provider", "deepseek")
        self._max_tokens = ai_cfg.get("max_tokens", 1024)
        self._temperature = ai_cfg.get("temperature", 0.7)
        self._system_prompt = ai_cfg.get("system_prompt", "你是一个智能助手。")
        self._max_history = ai_cfg.get("max_history", 10)

        if self._provider == "hunyuan":
            self._client = AsyncOpenAI(
                api_key=ai_cfg.get("hunyuan_api_key", ""),
                base_url=ai_cfg.get("hunyuan_base_url", "https://api.hunyuan.cloud.tencent.com/v1"),
                timeout=httpx.Timeout(60.0, connect=10.0)
            )
            self._model = ai_cfg.get("hunyuan_model", "hunyuan-turbos-latest")
            logger.info(f"AI 客户端: provider=hunyuan, model={self._model}")
        elif self._provider == "deepseek":
            self._client = AsyncOpenAI(
                api_key=ai_cfg.get("deepseek_api_key", ""),
                base_url=ai_cfg.get("deepseek_base_url", "https://api.deepseek.com/v1"),
                timeout=httpx.Timeout(30.0, connect=10.0)
            )
            self._model = ai_cfg.get("deepseek_model", "deepseek-chat")
            logger.info(f"AI 客户端: provider=deepseek, model={self._model}")
        else:
            # 自定义 OpenAI 兼容模型
            custom = self._resolve_custom_model(self._provider, ai_cfg)
            if custom:
                api_key = os.environ.get(custom["api_key_env"], "") if custom.get("api_key_env") else ""
                base_url = custom.get("base_url", "https://api.openai.com/v1")
                self._client = AsyncOpenAI(
                    api_key=api_key,
                    base_url=base_url,
                    timeout=httpx.Timeout(60.0, connect=10.0)
                )
                self._model = custom.get("model", "gpt-3.5-turbo")
                logger.info(f"AI 客户端: provider=custom({self._provider}), model={self._model}, base={base_url}")
            else:
                # 兜底：按 deepseek 处理
                self._client = AsyncOpenAI(
                    api_key=ai_cfg.get("deepseek_api_key", ""),
                    base_url=ai_cfg.get("deepseek_base_url", "https://api.deepseek.com/v1"),
                    timeout=httpx.Timeout(30.0, connect=10.0)
                )
                self._model = ai_cfg.get("deepseek_model", "deepseek-chat")
                logger.info(f"AI 客户端: 未知 provider={self._provider}，兜底 deepseek, model={self._model}")

    def _resolve_custom_model(self, provider: str, ai_cfg: dict) -> dict | None:
        """根据 provider 名称在 custom_models 列表中查找模型配置。"""
        for m in ai_cfg.get("custom_models", []):
            if m.get("name") == provider:
                return m
        return None

    def _build_messages(self, user_id: str, user_input: str) -> list:
        """构建消息列表"""
        messages = [{"role": "system", "content": self._system_prompt}]
        messages.extend(list(self._histories[user_id]))
        messages.append({"role": "user", "content": user_input})
        return messages

    async def chat(self, user_id: str, content: str) -> str:
        """发送消息并获取回复"""
        self._ensure_init()

        # 速率限制检查
        if not _check_rate_limit(user_id):
            return f"⚠️ 发送太快了，请 {_RATE_LIMIT_SECONDS} 秒后再试～"

        # 定期清理不活跃用户历史
        self._cleanup_inactive_histories()
        _user_last_active[user_id] = time.time()

        messages = self._build_messages(user_id, content)

        try:
            response = await self._client.chat.completions.create(
                model=self._model,
                messages=messages,
                max_tokens=self._max_tokens,
                temperature=self._temperature
            )
            reply = response.choices[0].message.content.strip()

            # ── 身份声明修正：覆盖模型训练偏见中的错误身份 ──
            reply = _fix_identity_reply(reply, self._provider)

            # 保存历史
            self._histories[user_id].append({"role": "user", "content": content})
            self._histories[user_id].append({"role": "assistant", "content": reply})

            logger.debug(f"AI 回复 [{user_id[:8]}]: {reply[:100]}")
            return reply

        except Exception as e:
            logger.error(f"AI 接口调用失败 [{user_id[:8]}]: {e}")
            return f"⚠️ AI 服务暂时不可用，{_sanitize_error(e)}。"

    async def chat_stream(self, user_id: str, content: str) -> AsyncIterator[str]:
        """流式对话"""
        self._ensure_init()

        # 速率限制检查
        if not _check_rate_limit(user_id):
            yield f"⚠️ 发送太快了，请 {_RATE_LIMIT_SECONDS} 秒后再试～"
            return

        _user_last_active[user_id] = time.time()
        messages = self._build_messages(user_id, content)

        try:
            stream = await self._client.chat.completions.create(
                model=self._model,
                messages=messages,
                max_tokens=self._max_tokens,
                temperature=self._temperature,
                stream=True
            )
            full_reply = []
            async for chunk in stream:
                delta = chunk.choices[0].delta.content
                if delta:
                    full_reply.append(delta)
                    yield delta

            # 保存历史
            self._histories[user_id].append({"role": "user", "content": content})
            self._histories[user_id].append({"role": "assistant", "content": "".join(full_reply)})

        except Exception as e:
            logger.error(f"AI 流式调用失败 [{user_id[:8]}]: {e}")
            yield f"⚠️ AI 服务异常，{_sanitize_error(e)}。"

    def clear_history(self, user_id: str):
        """清空对话历史"""
        if user_id in self._histories:
            self._histories[user_id].clear()
            logger.info(f"已清空用户 {user_id[:8]} 的对话历史")

    def get_history_count(self, user_id: str) -> int:
        return len(self._histories[user_id]) // 2


ai_client = AIClient()
