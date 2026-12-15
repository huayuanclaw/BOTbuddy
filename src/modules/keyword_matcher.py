"""
关键词匹配引擎 - 支持精确匹配和正则表达式
"""
import re
from typing import Optional
from src.utils.config import config
from src.utils.logger import logger


class KeywordMatcher:
    """关键词匹配器"""

    def __init__(self):
        self._rules = []
        self._loaded = False

    def reload(self):
        """重新加载关键词规则（应在 config.load() 后调用）"""
        self._rules = []
        self._load_rules()
        self._loaded = True

    def _load_rules(self):
        """从配置加载关键词规则"""
        keywords = config.keywords
        if not keywords:
            logger.info("已加载 0 条关键词规则（配置中未定义或 config.load() 尚未调用）")
            return
        for rule in keywords:
            pattern = rule.get("pattern", "")
            reply = rule.get("reply", "")
            is_regex = rule.get("is_regex", False)
            if pattern and reply:
                if is_regex:
                    try:
                        compiled = re.compile(pattern, re.IGNORECASE)
                        self._rules.append({"compiled": compiled, "reply": reply, "is_regex": True})
                    except re.error as e:
                        logger.warning(f"正则表达式编译失败 '{pattern}': {e}")
                else:
                    self._rules.append({"pattern": pattern.lower(), "reply": reply, "is_regex": False})
        logger.info(f"已加载 {len(self._rules)} 条关键词规则")

    def match(self, content: str) -> Optional[str]:
        """
        尝试匹配内容，返回回复文本或 None
        """
        # 移除 @机器人 标记后匹配
        clean = re.sub(r"<@!\d+>\s*", "", content).strip()
        for rule in self._rules:
            if rule["is_regex"]:
                if rule["compiled"].search(clean):
                    return rule["reply"]
            else:
                if rule["pattern"] in clean.lower():
                    return rule["reply"]
        return None

    def add_rule(self, pattern: str, reply: str, is_regex: bool = False):
        """动态添加规则"""
        if is_regex:
            compiled = re.compile(pattern, re.IGNORECASE)
            self._rules.append({"compiled": compiled, "reply": reply, "is_regex": True})
        else:
            self._rules.append({"pattern": pattern.lower(), "reply": reply, "is_regex": False})


# 全局关键词匹配器（实例化时不加载规则，等 config.load() 后手动 reload）
keyword_matcher = KeywordMatcher()
