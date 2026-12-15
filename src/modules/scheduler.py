"""
定时消息推送调度器 - 基于 APScheduler
支持 Cron 表达式，可向频道/群/C2C 定时推送消息
"""
import asyncio
import json
from datetime import datetime

from apscheduler.schedulers.asyncio import AsyncIOScheduler
from apscheduler.triggers.cron import CronTrigger
from src.modules.bot_api import bot_api
from src.utils.config import config, data_dir
from src.utils.logger import logger


class Scheduler:
    def __init__(self):
        self._scheduler = AsyncIOScheduler(timezone="Asia/Shanghai")
        # 动态内容推送回调函数：job_id -> callable returning str
        self._dynamic_funcs: dict = {}
        # 关键词订阅扫描任务「当前已应用的 cron」（用于 cron 同步时判断是否真的需要改期）
        self._kw_cron_applied: str | None = None

    def register_dynamic(self, job_id: str, callback):
        """
        注册动态内容推送任务
        :param job_id: 任务 ID（需与 cron 任务对应）
        :param callback: 异步函数，返回推送文本
        """
        self._dynamic_funcs[job_id] = callback
        logger.info(f"已注册动态任务: {job_id}")

    def _load_from_config(self):
        """从配置文件加载定时任务"""
        for task in config.schedules:
            if not task.get("enabled", False):
                continue
            self.add_job(
                job_id=task["id"],
                cron=task["cron"],
                target_type=task["target_type"],
                target_id=task["target_id"],
                message=task["message"]
            )

    def add_job(self, job_id: str, cron: str, target_type: str = None,
                target_id: str = None, message: str = "", targets: list = None,
                is_dynamic: bool = False):
        """
        添加定时任务
        :param job_id: 任务唯一 ID
        :param cron: Cron 表达式，如 "0 8 * * *"
        :param target_type: 目标类型 channel | group | c2c
        :param target_id: 目标 ID（channel_id / group_openid / user_openid）
        :param message: 推送内容
        """
        try:
            parts = cron.split()
            if len(parts) != 5:
                raise ValueError(f"无效的 Cron 表达式: {cron}（需要5段）")
            minute, hour, day, month, day_of_week = parts
            trigger = CronTrigger(
                minute=minute, hour=hour, day=day,
                month=month, day_of_week=day_of_week,
                timezone="Asia/Shanghai"
            )
            self._scheduler.add_job(
                func=self._send_scheduled_message,
                trigger=trigger,
                args=[target_type, target_id, message, job_id, targets],
                id=job_id,
                replace_existing=True,
                name=f"定时推送:{job_id}"
            )
            logger.info(f"已添加定时任务 [{job_id}] cron={cron} target={target_type}:{target_id}")
        except Exception as e:
            logger.error(f"添加定时任务失败 [{job_id}]: {e}")

    def remove_job(self, job_id: str):
        """移除定时任务"""
        try:
            self._scheduler.remove_job(job_id)
            logger.info(f"已移除定时任务: {job_id}")
        except Exception as e:
            logger.warning(f"移除任务 {job_id} 失败: {e}")

    def list_jobs(self) -> list:
        """列出所有已添加的定时任务"""
        jobs = []
        for job in self._scheduler.get_jobs():
            jobs.append({
                "id": job.id,
                "name": job.name,
                "next_run": str(job.next_run_time)
            })
        return jobs

    def _c2c_monthly_guard(self, openid: str) -> bool:
        """C2C 主动推送月度频控守卫。

        QQ 平台对 C2C 主动消息限制极严（约 4 条/月/用户），每日快讯会迅速耗尽配额。
        这里做月度计数保护：超过阈值（默认 3）即拦截并告警，避免大量失败刷屏。
        """
        try:
            now = datetime.now()
            bucket = f"{now.year}-{now.month:02d}"
            path = data_dir() / "keyword_alert_c2c.json"
            data = {}
            if path.exists():
                data = json.loads(path.read_text(encoding="utf-8"))
            counts = data.setdefault(bucket, {})
            sent = counts.get(openid, 0)
            limit = 3
            if sent >= limit:
                logger.warning(f"C2C 月度频控已达上限({limit}/月)，跳过 {openid} 的关键词快讯")
                return False
            counts[openid] = sent + 1
            path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
            return True
        except Exception as e:
            logger.warning(f"C2C 频控检查异常，放行: {e}")
            return True

    async def _deliver_one(self, target_type: str, target_id: str, message: str, job_id: str):
        """向单个目标发送消息（真正调用 bot_api，不再跳过群/C2C）"""
        try:
            if target_type == "channel":
                await bot_api.send_channel_message(target_id, content=message[:4000])
            elif target_type == "group":
                await bot_api.send_group_message(group_openid=target_id, content=message[:4000])
            elif target_type == "c2c":
                if not self._c2c_monthly_guard(target_id):
                    return
                await bot_api.send_c2c_message(openid=target_id, content=message[:4000])
            else:
                logger.warning(f"未知目标类型 {target_type}，跳过")
                return
            logger.info(f"定时消息已推送 → {target_type}:{target_id}: {message[:50]}")
        except Exception as e:
            logger.error(f"定时推送失败 {target_type}:{target_id}: {e}")

    async def _send_scheduled_message(self, target_type: str = None,
                                       target_id: str = None, message: str = "",
                                       job_id: str | None = None, targets: list = None):
        """执行定时推送（支持静态消息或动态回调，支持单目标与多目标）"""
        try:
            # 动态内容：调用注册的回调函数生成内容
            if job_id and job_id in self._dynamic_funcs:
                try:
                    message = await self._dynamic_funcs[job_id]()
                except Exception as cb_e:
                    logger.error(f"动态内容生成失败 [{job_id}]: {cb_e}")
                    return

            if not message or not message.strip():
                logger.info(f"任务 {job_id} 内容为空，跳过推送")
                return

            # 优先多目标（keyword_alert 等场景），否则单目标
            if targets:
                for t in targets:
                    t_type = t.get("type")
                    t_id = t.get("id")
                    if t_type and t_id:
                        await self._deliver_one(t_type, t_id, message, job_id or "")
            elif target_type:
                await self._deliver_one(target_type, target_id, message, job_id or "")
            else:
                logger.warning(f"任务 {job_id} 未配置任何推送目标，跳过")
        except Exception as e:
            logger.error(f"定时推送异常 {job_id}: {e}")

    def _load_keyword_subscribe(self):
        """注册「关键词订阅扫描」动态任务（多用户版，读库按订阅者推送）。

        真正的推送开关 / 来源 / 单条上限在订阅中心小程序内的全局配置（存 bot_config）；
        此处只负责按时触发扫描。
        cron 的**真实来源**改为「小程序全局配置里的 config.cron」——页面上设的「推送时间」会
        经由 keyword_subscribe_cron_sync 任务定期回读并实时改期（见 _sync_keyword_cron）。
        config.yaml 的 keyword_subscribe.cron 仅作兜底默认值（云端没配置时的初始值）。
        """
        cfg = config.get("keyword_subscribe") or {}
        if not cfg.get("enabled", True):
            logger.info("keyword_subscribe 未启用，跳过扫描任务注册")
            return
        cron = cfg.get("cron") or "0 8 * * *"   # config.yaml 兜底默认值
        self.add_job(
            job_id="keyword_subscribe_scan",
            cron=cron,
            message="",
            is_dynamic=True,
        )
        # 定时配置同步：每 5 分钟从小程序全局配置回读 cron，若与当前扫描任务不同则实时改期。
        # 这样「页面上设的推送时间」才能端到端真正生效（否则 config.yaml 才是唯一真相源）。
        self.add_job(
            job_id="keyword_subscribe_cron_sync",
            cron="*/5 * * * *",
            message="",
            is_dynamic=True,
        )
        self.register_dynamic("keyword_subscribe_cron_sync", self._sync_keyword_cron)
        logger.info(f"已加载关键词订阅扫描任务：兜底 cron={cron}（将同步小程序内设置的定时）")

    async def _sync_keyword_cron(self) -> str:
        """定时配置同步：从小程序全局配置读取 cron，若与当前扫描任务不同则实时改期。

        这样「订阅中心小程序 → 关键词订阅 → 推送时间」设置的定时，才能真正驱动本地调度器。
        返回空串（不产出任何推送消息，纯调度控制）。
        """
        import re
        try:
            from src.modules.miniprogram_api import mp_api
        except Exception as e:
            logger.warning(f"关键词订阅 cron 同步：依赖加载失败 {e}")
            return ""
        try:
            res = await mp_api._post("keyword_subscribe/config_get", {"botAppId": config.app_id})
        except Exception as e:
            logger.warning(f"关键词订阅 cron 同步：调用失败 {e}")
            return ""
        if not isinstance(res, dict) or not res.get("ok"):
            return ""
        cfg = (res.get("data") or {}).get("config") or {}
        cron = (cfg.get("cron") or "").strip()
        if not cron:
            return ""
        # 基础合法性：5 段，每段只含数字与 * ? , - /
        parts = cron.split()
        if len(parts) != 5 or not all(re.fullmatch(r"[\d*?,\/-]+", p) for p in parts):
            logger.warning(f"关键词订阅 cron 同步：云端返回非法 cron {cron}，跳过")
            return ""
        if self._kw_cron_applied == cron:
            return ""   # 没变，避免每 5 分钟重复改期刷日志
        try:
            trig = CronTrigger.from_crontab(cron, timezone="Asia/Shanghai")
            self._scheduler.reschedule_job("keyword_subscribe_scan", trigger=trig)
        except Exception as e:
            logger.warning(f"关键词订阅 cron 同步：改期失败 {cron}: {e}")
            return ""
        self._kw_cron_applied = cron
        if cron != "0 8 * * *":
            logger.info(f"关键词订阅扫描任务已按小程序设置改期：cron={cron}")
        return ""

    async def run_keyword_subscribe_scan(self) -> str:
        """动态任务回调：扫描启用中的关键词订阅，按订阅者独立抓取并推送。

        返回空字符串（实际推送在循环内完成，不交给 _send_scheduled_message 再推一次）。
        """
        try:
            from src.modules.miniprogram_api import mp_api
            from src.modules.keyword_fetcher import keyword_fetcher
        except Exception as e:  # 依赖缺失：记录后跳过，避免整点崩溃
            logger.error(f"关键词订阅：依赖加载失败 {e}")
            return ""
        try:
            res = await mp_api._post("keyword_subscribe/scan", {"botAppId": config.app_id})
        except Exception as e:
            logger.warning(f"关键词订阅扫描调用失败: {e}")
            return ""
        if not isinstance(res, dict) or not res.get("ok"):
            logger.warning(f"关键词订阅扫描返回失败: {(res or {}).get('message')}")
            return ""
        data = res.get("data") or {}
        cfg = data.get("config") or {}
        if not cfg.get("enabled"):
            logger.info("关键词订阅全局开关关闭，本次扫描跳过")
            return ""
        subs = data.get("subs") or []
        if not subs:
            logger.info("关键词订阅：当前没有启用中的订阅，跳过")
            return ""
        max_items = int(cfg.get("maxItems") or 5)
        cache: dict = {}
        hist = keyword_fetcher._load_sub_history()
        sent = 0
        for sub in subs:
            try:
                if await self._deliver_one_sub(keyword_fetcher, sub, max_items, cache, hist):
                    sent += 1
            except Exception as e:
                logger.exception(f"关键词订阅单条推送异常 sub={sub.get('id')}: {e}")
        keyword_fetcher._save_sub_history(hist)
        logger.info(f"关键词订阅扫描完成：共 {len(subs)} 条订阅，成功推送 {sent} 条")
        return ""

    async def _deliver_one_sub(self, kf, sub: dict, max_items: int, cache: dict, hist: dict) -> bool:
        """为单条订阅抓取关键词、去重、构造快报并推送。

        推送目标按订阅者自身 pushTo 决定：
          · group（有成员 openid）→ 推到其所在群并 @该成员
          · group（无成员 openid）→ 群广播（直接发到群，不 @ 任何人）
          · channel              → 推到指定 QQ 频道子频道
          · c2c                  → 私聊成员（受 C2C 月度频控守卫）

        格式：与云端 _kwBuildKwMsg 同款 markdown（标题即链接、点文字跳网页；图片卡片模式同源）。
          markdown(msg_type=2) 优先 → 纯文本降级（绝不因样式升级把消息发丢）。
        """
        sub_id = sub.get("id") or f"{sub.get('groupOpenid')}:{sub.get('userOpenid')}:{sub.get('channelId')}"
        keywords = sub.get("keywords") or []
        # 默认来源与云端 KW_DEFAULT_SOURCES / 本地 KeywordFetcher.DEFAULT_SOURCES 三处一致
        sources = sub.get("sources") or ["sina_news", "baidu_news"]
        # 推送样式（文字列表 / 图片卡片）：云端 scan 已随订阅下发，漏了会出现「设了卡片、到点却是列表」的漂移
        style = sub.get("style") or "list"
        if not keywords:
            return False
        items = await kf.fetch_items(keywords, sources, max_items, cache=cache)
        if not items:
            return False
        sub_hist = hist.setdefault(sub_id, {})
        fresh = []
        for it in items:
            kw, title, url = it[0], it[1], it[2]
            if kf._is_new_sub(sub_hist, kw, title, url):
                fresh.append(it)
                kf._mark_sub(sub_hist, kw, title, url)
        if not fresh:
            return False
        max_total = max_items * max(1, len(keywords))
        fresh = fresh[:max_total]
        # 如实标注**实际出数**的来源（可能是兜底源），不谎报订阅里配置的值
        try:
            from src.modules.keyword_fetcher import SOURCE_LABELS
        except Exception:
            SOURCE_LABELS = {}
        used = getattr(kf, "last_used", None) or sources
        used_labels = [SOURCE_LABELS.get(s, s) for s in used]
        # 群内 @ 成员时，把 @ 语句话术放进 mention（markdown 与纯文本降级都带）
        push_to = sub.get("pushTo")
        mention = ""
        if push_to in (None, "group") and sub.get("userOpenid"):
            name = sub.get("userName") or "订阅者"
            mention = f"@{name} 你订阅的关键词有新动态："
        # 与云端同款 markdown 构造（标题可点击 + 图片卡片模式）
        msg = await kf.build_kw_message(
            fresh,
            style=style,
            used_labels=used_labels,
            multi_kw=len(keywords) > 1,
            head="📡 **关键词快讯**",
            mention=mention,
        )

        # ── 发送 ──
        #   ⚠️ 频道目标**不走**「markdown → 纯文本」这条群/私聊降级链：QQ 频道有两套互不相通的接口，
        #      必须按子频道类型分派（详见 _send_kw_channel）——照搬群那套只会拿到 50056「不允许发送原生 markdown」。
        if push_to == "channel":
            cid = sub.get("channelId")
            if not cid:
                logger.warning(f"关键词订阅 skip：pushTo=channel 但缺少 channelId sub={sub.get('id')}")
                return False
            return await self._send_kw_channel(cid, msg)
        sent = False
        try:
            if push_to == "c2c":
                openid = sub.get("userOpenid")
                if not openid:
                    return False
                if not self._c2c_monthly_guard(openid):
                    return False
                await bot_api.send_c2c_message(openid=openid, markdown={"content": msg["markdown"]})
            else:
                gid = sub.get("groupOpenid")
                if not gid:
                    logger.warning(f"关键词订阅 skip：pushTo=group 但缺少 groupOpenid sub={sub.get('id')}")
                    return False
                await bot_api.send_group_message(group_openid=gid, markdown={"content": msg["markdown"]})
            sent = True
        except Exception as e:
            logger.warning(f"关键词订阅 markdown 发送失败，降级纯文本: {e}")
            try:
                if push_to == "c2c":
                    openid = sub.get("userOpenid")
                    if not openid:
                        return False
                    await bot_api.send_c2c_message(openid=openid, content=msg["text"])
                else:
                    gid = sub.get("groupOpenid")
                    if not gid:
                        return False
                    await bot_api.send_group_message(group_openid=gid, content=msg["text"])
                sent = True
            except Exception as e2:
                logger.error(f"关键词订阅降级纯文本也失败: {e2}")
        return sent

    async def _send_kw_channel(self, cid: str, msg: dict) -> bool:
        """把关键词快讯发到 QQ 子频道（**按子频道类型分派**，与云端 _kwSendKwMsg 频道分支同款口径）。

        🚨 为什么不能像群/私聊那样「先发原生 markdown、失败再降纯文本」（2026-10-09 用户实报
          code=50056「不允许发送原生 markdown」）：QQ 频道有两套互不相通的接口 ——
            · 论坛子频道(type=10007)：PUT /channels/{cid}/threads ——
                正文 format=3 走 markdown ⇒ `[标题](url)` 行内链接**可点**且不露长 URL（首选）
            · 文字子频道(type=0)    ：POST /channels/{cid}/messages ——
                原生 markdown 不被接受，只能 content（且禁 URL）
        本地调度器拿不到子频道 type（无 DB 直连），故用**类型无关**的「先试发帖、再退消息」策略：
            ① publish_feed(fmt=3) markdown 发帖（论坛；行内链接可点）
            ② publish_feed(fmt=1) 纯文本发帖（markdown 需「内邀开通」被拒时的兜底）
            ③ send_channel_message(content) 文字子频道消息（非论坛子频道才走得到这里）
        任一步拿到平台回执即算成功；三步皆失败才返回 False（失败原因全程落日志，绝不被吞）。
        """
        def _task_id(r) -> str:
            if not isinstance(r, dict):
                return ""
            d = r.get("data") if isinstance(r.get("data"), dict) else {}
            return str(r.get("task_id") or d.get("task_id") or "")

        def _msg_id(r) -> str:
            if not isinstance(r, dict):
                return ""
            d = r.get("data") if isinstance(r.get("data"), dict) else {}
            return str(r.get("id") or r.get("message_id") or r.get("msg_id")
                       or d.get("id") or d.get("message_id") or "")

        def _short(r) -> str:
            try:
                return json.dumps(r, ensure_ascii=False)[:240]
            except Exception:
                return str(r)[:240]

        # 标题用 build_kw_message 显式给出的 title（不再硬编码/不再靠首行猜 —— 纯文本正文以
        #   「1. <第一条新闻标题>」开头，猜会把第一条新闻当成帖子标题）。
        title = str(msg.get("title") or "📡 关键词快讯")
        # ① 论坛发帖 · RichText（format=4，URLElem 不被平台归一化吃掉，真实文章 URL 可点）
        #    🚨 2026-10-09 实证：同一条新浪 URL，markdown(fmt=3) 发过去归一化后链接整条丢失、标题不可点；
        #       RichText 的 URLElem{url,desc} 把 URL 当原始字符串存，链接 100% 保住可点。
        #       msg["rich_text"] 由 keyword_fetcher.build_kw_message 同源构造（与云端 _kwRichTextFromItems 同口径）。
        try:
            rt = msg.get("rich_text") or ""
            if rt:
                r = await bot_api.publish_feed(cid, title, rt, fmt=4)
                if _task_id(r):
                    return True
                raise RuntimeError(f"publish_feed(fmt=4 RichText) 未受理: {_short(r)}")
        except Exception as e:
            logger.warning(f"关键词订阅 频道发帖(RichText)失败，改试 markdown 发帖: {e}")
        # ② 论坛发帖 · markdown（行内链接可点、不露长 URL；真实长 URL 可能被平台丢，但标题可见）
        try:
            r = await bot_api.publish_feed(cid, title, msg["markdown"], fmt=3)
            if _task_id(r):
                return True
            raise RuntimeError(f"publish_feed(fmt=3) 未受理: {_short(r)}")
        except Exception as e:
            logger.warning(f"关键词订阅 频道发帖(markdown)失败，改试纯文本发帖: {e}")
        # ③ 论坛发帖 · 纯文本（markdown 未内邀开通 / 链接被丢时的兜底；正文无 URL，但保证送达）
        try:
            r = await bot_api.publish_feed(cid, title, msg["text"], fmt=1)
            if _task_id(r):
                return True
            raise RuntimeError(f"publish_feed(fmt=1) 未受理: {_short(r)}")
        except Exception as e2:
            logger.warning(f"关键词订阅 频道发帖(纯文本)失败，退回文字消息接口: {e2}")
        # ④ 文字子频道消息（最后兜底；content 已无 URL，仅保证送达）
        try:
            r = await bot_api.send_channel_message(cid, content=msg["text"][:4000])
            if _msg_id(r):
                return True
            logger.warning(f"关键词订阅 频道文字消息未返回 message_id: {_short(r)}")
            return False
        except Exception as e3:
            logger.error(f"关键词订阅 频道消息发送失败: {e3}")
            return False

    def start(self):
        """启动调度器"""
        self._load_from_config()
        self._load_keyword_subscribe()
        self._scheduler.start()
        jobs = self.list_jobs()
        logger.info(f"调度器已启动，共 {len(jobs)} 个任务")
        for job in jobs:
            logger.info(f"  - [{job['id']}] 下次执行: {job['next_run']}")

    def stop(self):
        """停止调度器"""
        self._scheduler.shutdown(wait=False)
        logger.info("调度器已停止")


# 全局调度器
scheduler = Scheduler()
