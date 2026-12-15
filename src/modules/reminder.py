"""
通用定时提醒模块
- 解析中文时间表达式
- 后台调度，到点发 QQ 消息
- 数据持久化到 data/reminders/
"""
import asyncio
from typing import Callable, Optional
import json
import re
import time
import uuid
from datetime import datetime, timedelta
from pathlib import Path

from apscheduler.schedulers.asyncio import AsyncIOScheduler
from apscheduler.triggers.cron import CronTrigger

# ── 存储 ────────────────────────────────────────────────────
DATA_DIR = Path("data/reminders")
DATA_DIR.mkdir(exist_ok=True)
REMINDERS_FILE = DATA_DIR / "reminders.json"

_reminders: list = []                     # 内存缓存
_scheduler: Optional[AsyncIOScheduler] = None
_bot_send: Optional[Callable] = None     # 注入: bot.send_c2c_message

MAX_REMINDERS_PER_USER = 20              # 单用户最多可设置的提醒数量


# ── 存储读写 ────────────────────────────────────────────────
def _load():
    global _reminders
    if REMINDERS_FILE.exists():
        try:
            _reminders = json.loads(REMINDERS_FILE.read_text(encoding="utf-8"))
        except Exception:
            _reminders = []
    else:
        _reminders = []


def _save():
    try:
        REMINDERS_FILE.write_text(json.dumps(_reminders, ensure_ascii=False, indent=2), encoding="utf-8")
    except Exception:
        pass


# ── 初始化（由 main.py 启动时调用）──────────────────────────
def init_reminder(send_fn: callable):
    """
    注入发送函数（sync wrapper）。
    send_fn(openid, msg) 可以是普通函数或返回 coroutine 的函数。
    """
    global _scheduler, _bot_send
    _bot_send = send_fn
    _load()

    _scheduler = AsyncIOScheduler(timezone="Asia/Shanghai")
    _scheduler.add_job(_check_reminders, CronTrigger(second=0), id="reminder_tick")
    _scheduler.start()


# ── 时间解析 ────────────────────────────────────────────────
def _parse_time(text: str) -> Optional[datetime]:
    """
    解析中文时间表达式，返回 datetime（无日期则默认为今天/明天）。
    支持：
      今天 9点 / 今天 9:30 / 今天14:00
      明天 10点 / 明天上午9点 / 明天 09:30
      下午3点 / 15:00 / 3点30分
      2024-05-01 9点 / 05-01 9点
    """
    now = datetime.now()
    target_date = now
    future_only = True  # 今天时间已过则推到明天

    text = text.strip()
    text = text.replace("上午", " ").replace("下午", " ").replace("早上", " ").replace("晚上", " ")
    text = text.replace("点", " ").replace("时", " ").replace("：", ":")

    # 提取"今天"/"明天"
    if re.search(r"明[天晨]", text):
        target_date = now + timedelta(days=1)
        future_only = False
        text = re.sub(r"明[天晨]\s*", "", text)
    elif re.search(r"今[天日当]", text):
        text = re.sub(r"今[天日当]\s*", "", text)

    # 提取具体日期
    date_match = re.search(r"(\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2})", text)
    if date_match:
        try:
            date_str = date_match.group(1).replace("/", "-")
            if date_str.count("-") == 1:
                date_str = f"{now.year}-{date_str}"
            parsed = datetime.strptime(date_str, "%Y-%m-%d")
            target_date = parsed
            text = text[:date_match.start()] + text[date_match.end():]
        except Exception:
            pass

    # 提取时间
    hour, minute = None, None
    m = re.search(r"(\d{1,2}):(\d{2})", text)
    if m:
        hour, minute = int(m.group(1)), int(m.group(2))
    else:
        m = re.search(r"(\d{1,2})\s*[时点]\s*(\d{1,2})?\s*[分]?", text)
        if m:
            groups = m.groups()
            hour = int(groups[0])
            minute = int(groups[1]) if groups[1] else 0
        else:
            m = re.search(r"(\d{1,2})\s*[时点]?\s*$", text)
            if m:
                hour, minute = int(m.group(1)), 0

    if hour is None:
        return None

    hour = max(0, min(23, hour))
    minute = max(0, min(59, minute))

    result = target_date.replace(hour=hour, minute=minute, second=0, microsecond=0)

    if future_only and result <= now:
        result += timedelta(days=1)

    return result


# ── 核心调度 ───────────────────────────────────────────────
async def _check_reminders():
    """每分钟检查一次，到点的提醒发消息"""
    global _reminders
    if _bot_send is None:
        return

    now = datetime.now()
    due: list[dict] = []
    still: list[dict] = []

    for r in _reminders:
        try:
            rt = datetime.fromtimestamp(r["remind_at"])
        except Exception:
            still.append(r)
            continue

        if rt <= now:
            due.append(r)
        else:
            still.append(r)

    if due:
        _reminders = still
        _save()

        for r in due:
            try:
                user_id = r["user_id"]
                content = r["content"]
                time_str = datetime.fromtimestamp(r["created_at"]).strftime("%m-%d %H:%M")
                msg = (
                    f"⏰ **提醒**\n"
                    f"━━━━━━━━━━━━━━━━\n"
                    f"{content}\n"
                    f"━━━━━━━━━━━━━━━━\n"
                    f"⏱️ 设置于 {time_str}"
                )
                result = _bot_send(user_id, msg)
                if asyncio.iscoroutine(result):
                    await result
            except Exception:
                pass


# ── 公开 API ───────────────────────────────────────────────
def cmd_remind(args: str, user_id: str) -> str:
    """
    处理 /remind 命令，返回回复文本。
    """
    global _reminders
    args = " ".join(args).strip() if isinstance(args, list) else args.strip()

    if not args:
        return _usage()

    # 列表
    if args in ("列表", "查看", "list"):
        return _list_reminders(user_id)

    # 删除
    m = re.match(r"删?除?\s*(\d+)", args)
    if m:
        return _delete_reminder(int(m.group(1)), user_id)

    # 添加：从右往左找时间词
    time_pattern = (
        r"明[天晨]|今[天日当]|"
        r"\d{4}[-/]\d{1,2}[-/]\d{1,2}|"
        r"\d{1,2}[-/]\d{1,2}|"
        r"\d{1,2}:\d{2}|"
        r"\d{1,2}\s*[时点：:]\s*\d{0,2}\s*[分]?|"
        r"\d{1,2}\s*[时点]?"
    )
    matches = list(re.finditer(time_pattern, args))
    if not matches:
        return ("⚠️ 未识别到时间，请明确提醒时间，如：\n"
                "/remind 明早9点开会\n"
                "/remind 下午3点喝水\n"
                "/remind 明天10点交报告")

    last_time = matches[-1]
    content = args[:last_time.start()].strip()
    time_str = last_time.group(0) + args[last_time.end():]

    if not content:
        return "⚠️ 提醒内容不能为空，请说明要提醒什么事情。"

    parsed_dt = _parse_time(time_str)
    if parsed_dt is None:
        return "⚠️ 时间解析失败，请用以下格式：\n/remind 明早9点开会\n/remind 下午3点喝水"

    if parsed_dt <= datetime.now():
        return "⚠️ 提醒时间已过，请设置一个未来的时间。"

    # 单用户数量上限检查
    user_reminders = [r for r in _reminders if r["user_id"] == user_id]
    if len(user_reminders) >= MAX_REMINDERS_PER_USER:
        return (f"⚠️ 你已设置了 {MAX_REMINDERS_PER_USER} 条提醒，已达上限。\n"
                f"请先 /remind 删除 <序号> 清理旧提醒后再添加。")

    remind_at = int(parsed_dt.timestamp())
    reminder = {
        "id": str(uuid.uuid4())[:8],
        "user_id": user_id,
        "content": content,
        "remind_at": remind_at,
        "created_at": int(time.time()),
    }
    _reminders.append(reminder)
    _save()

    time_display = parsed_dt.strftime("%m-%d %H:%M")
    diff = parsed_dt - datetime.now()
    total_min = int(diff.total_seconds() / 60)
    if total_min < 60:
        countdown = f"{total_min}分钟后"
    elif total_min < 1440:
        countdown = f"{total_min // 60}小时{total_min % 60}分钟后"
    else:
        days = total_min // 1440
        remaining_hours = (total_min % 1440) // 60
        countdown = f"{days}天{remaining_hours}小时后"

    return (
        f"✅ 提醒已设置！\n"
        f"━━━━━━━━━━━━━━━━\n"
        f"📌 {content}\n"
        f"⏰ {time_display} ({countdown})\n"
        f"━━━━━━━━━━━━━━━━\n"
        f"时间到了我会发消息通知你~"
    )


def _list_reminders(user_id: str) -> str:
    global _reminders
    my = [r for r in _reminders if r["user_id"] == user_id]
    if not my:
        return "📋 你还没有设置任何提醒。\n发送 /remind 明早9点开会 即可添加！"

    now = datetime.now()
    lines = ["📋 **我的提醒列表**\n━━━━━━━━━━━━━━━━"]
    for i, r in enumerate(my, 1):
        try:
            rt = datetime.fromtimestamp(r["remind_at"])
            diff = rt - now
            if diff.total_seconds() < 0:
                status = "⏰ 已到期"
            elif diff.total_seconds() < 3600:
                status = f"⏰ {int(diff.total_seconds()//60)}分钟后"
            elif diff.total_seconds() < 86400:
                status = f"⏰ {int(diff.total_seconds()//3600)}小时后"
            else:
                days = int(diff.total_seconds() // 86400)
                status = f"⏰ {days}天后"
            time_str = rt.strftime("%m-%d %H:%M")
        except Exception:
            time_str = "未知"
            status = "⏰ 已到期"
        content = r["content"][:30] + ("..." if len(r["content"]) > 30 else "")
        lines.append(f"{i}. {content}")
        lines.append(f"   ⏰ {time_str}  {status}")

    lines.append("━━━━━━━━━━━━━━━━")
    lines.append(f"💡 删除：/remind 删除 <序号>")
    return "\n".join(lines)


def _delete_reminder(idx: int, user_id: str) -> str:
    global _reminders
    my = [r for r in _reminders if r["user_id"] == user_id]
    if idx < 1 or idx > len(my):
        return f"⚠️ 序号 {idx} 不存在，请先 /remind 列表 查看。"

    deleted = my[idx - 1]
    _reminders = [r for r in _reminders if r["id"] != deleted["id"]]
    _save()
    content = deleted["content"][:20]
    return f"🗑️ 已删除提醒「{content}」"


def _usage() -> str:
    return (
        "📌 **定时提醒用法**\n"
        "━━━━━━━━━━━━━━━━\n"
        "/remind <内容> <时间>  添加提醒\n"
        "/remind 列表           查看我的提醒\n"
        "/remind 删除 <序号>    删除提醒\n"
        "━━━━━━━━━━━━━━━━\n"
        "📝 时间格式示例：\n"
        "  明早9点 / 今天下午3点\n"
        "  明天10点 / 14:30\n"
        "  2024-05-01 9点 交报告"
    )
