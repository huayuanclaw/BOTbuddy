# 「QQ机器人控制台」多模块优化接入方案（BOTbuddy 原生架构）

> 目标：把用户贴的「从零设计的 QQ机器人控制台」（首页/活跃度/定时任务/谁是卧底/竞猜/订阅/发图/匿名提问箱/每日早报/群设置）**优化后接入 BOTbuddy 现有架构**，而非照搬模板另起炉灶。
> 日期：2026-09-09　范围：双云函数 + 小程序前端　状态：**待用户审阅确认后再分步实现**

---

## 0. 盘点结论（关键前提）

### 0.1 BOTbuddy 现有生态（复用点）
- **前端**：`miniprogram/pages/` 已有 19 组管理页（group/channel/commands/community/control/services/plugins/logs/dashboard/c2c/media/menu/ai/settings/profile/admin/wordfilter…）。**无全局 `components/`、无 `tabBar` 首页**——现有是「功能卡片入口 + 切片开关」（`utils/slices.js`）而非 tab 制。
- **后端**：
  - `qq-bot-webhook`（入站，QQ 群/单聊事件 → 按口令分发）。命令路由三层：`_KNOWN_CMD_SLOTS`(923) → `runCommand`(955) → `dispatchModuleCommand`(3652)；社区子菜单 `_COMMUNITY_SUBS`(1795)。
  - `qq-bot-api`（出站，小程序管理 → BotAPI 执行 + DB 读写），`exports.main` switch + `_botMatchWhere` 严格单条件隔离 + `ok()/fail()` 包装。
  - `qq-bot-scheduler`（定时触发器）：已含 daily_morning / weekly_summary / weather_daily / seasonal_weekly。
  - 集合：`community_points`（签到/积分/积分榜，双通道）、`lottery_pools`/`lottery_history`（抽卡，Step1-3 已建）、`word_filters`（违禁词，Step2-3 已建）、`channels`/`guild_members`、`known_groups`、`md_templates`/`command_overrides`/`custom_commands`（命令库双层覆盖）等。

### 0.2 用户贴的方案 vs 现状对照
| 贴的模块 | BOTbuddy 现状 | 判定 |
|---|---|---|
| 违禁词管理 | **已实现**（`word_filters` + 拦截 + `wordfilter/*` action + `pages/wordfilter`） | ✅ 完成，不重复做 |
| 抽卡系统 | **已实现**（复用 `community_points` + `lottery_*` + 群口令） | ✅ 完成，不重复做 |
| 活跃度雷达 | 空白（webhook 无统计，仅有 messageLogs 雏形待核） | 🆕 新建 |
| 定时任务 | 有 `qq-bot-scheduler` 但**无可视化配置页/集合**，触发器写死 | 🆕 前端页 + 任务集合 + webhook 读任务 |
| 谁是卧底 / 竞猜下注 | 空白 | 🆕 新建（纯群内小游戏） |
| 订阅中心（B站/微博/知乎） | 空白 | 🆕 新建（拉取动态有外部 HTTP，需注意 QQ 私聊/群推送） |
| 发图（bridge） | 部分：webhook 已有「发图即识别」入站处理 | ⚠️ 方案是「小程序→发图到群」反向，需新 action |
| 匿名提问箱 | 空白 | 🆕 新建（可复用 C2C + DB 集合） |
| 每日早报定制 | 有 scheduler 定时框架，无配置页 | 🆕 新增配置集合 + 读配置生成 |
| 首页概览 + 群选择器 | 无 tab 首页；现有 group 页已能选机器人/群 | ⚠️ 复用 `slices.js` 入口，不推翻现有导航 |
| 全局 components/empty-state/loading/chart | 无（现有页面各自写空态） | 🆕 抽通用组件（可选，低优先） |

---

## 1. 架构决策（不照搬模板的原因）

1. **保留 BOTbuddy 三云函数 + `_botMatchWhere` 单条件隔离铁律**，模板的「单一 qqBot 云函数 + Prisma/SQLite」不可用。所有新集合一律带 `botAppId` 维度。
2. **不引入 tabBar**：现有小程序是「切片开关 + 首页卡片」导航，直接叠加 tab 会破坏 `slices.js` 启停机制。新功能入口统一进 `slices.js`（如 `活跃度/小游戏/订阅/发图/提问箱` 各一条 `nav:true`）。
3. **双通道联动**（小程序管理 ↔ QQ 群口令）沿用违禁词/抽卡范式：webhook 加群口令执行 + qq-bot-api 加 `module/action` 供小程序管理，共用集合。
4. **动作类复用**：`recallGroupMessage`/`setGroupMemberMute` 已有（违禁词已用）；群消息发送、C2C 发送、@用户 均有现成 `ctx.client.*`。
5. **前端契约铁律**：所有新页 `api.call` 业务失败仍 resolve → 必须判 `res.ok`；`callWithLoading` 2 参；路由 `.replace(/^pages\//,'')`；分页三分态；`onShow` 检测 `activeBotInfo.appId` 变化 → `_resetForBotSwitch()`。

---

## 2. 数据模型（新增集合，均 per-bot）

### A. 活跃度雷达
```
group_activity        botAppId / groupId / openid / nickname / date(YYYY-MM-DD) / msgCount / cmdCount / _createTime
activity_digest       可选：按天预聚合，省查询
```
- 采集：webhook `handleMessage` 里对每条第文本消息 `_activityInc`（幂等去重：复用 `msg_dedup`，只在首个去重键写入前计数；用 `_.inc`）。仅群 scene。
- 查询：`activity/stats`（api 出站）按 `botAppId+groupId+date in [N天]` 聚合，返回 topN + 潜水员（count 低于阈值）+ inactiveDetails。
- 提醒：`activity/poke` 出站 → 群内 @ 潜水员（走 BotAPI @ 富文本）。

### B. 定时任务可视化
```
scheduled_tasks        botAppId / groupId / name / cron / jobType('text'|'song'|'report'|'summary') / content / enabled / lastRunAt / runCount
```
- webhook 读集合执行；scheduler 触发器仍负责「触发时刻广播」→ 由 webhook 或 scheduler 查该群启用的任务按 cron 匹配发送。**与现有 daily_morning/weekly_summary 并存**：优先做「文字+日报」两类可视化，不推倒现有触发器。

### C. 谁是卧底（群内回合制）
```
undercover_games      botAppId / groupId / status(ready|playing|voting|end) / words{undercover,common} / players[] / round / votes{}
undercover_players    可并入 games.players
```
- 口令：`谁是卧底 开/加入/开始/发言/投票 @xx/结束`。纯文本+DB，不涉外部 HTTP。

### D. 竞猜下注（复用积分）
```
bet_games             botAppId / groupId / question / options[] / deadline / creator / status
bet_records           botAppId / groupId / gameId / openid / option / points
```
- **押注用 `community_points`**（扣分下注 `_.inc`、结算回加），同抽卡防刷分原则，不另建积分源。

### E. 订阅中心
```
subscriptions         botAppId / groupId(或C2C)/ type('bilibili'|'weibo'|'zhihu') / targetId / targetName / enabled / lastPushedAt / pushTarget(groupId|c2cOpenid)
```
- 拉取：**新独立云函数 `subscription-poller`**（定时触发器，每 ~10min）+ `qq-bot-webhook` 收到 `_pushSub` 主动发。B站/微博动态拉取走公网 HTTP（B 站 RSSHub/官方、微博 feed）——受云函数出口与时延限制，先做 B 站动态+开播。

### F. 发图（bridge：小程序→群）
- 复用现成发图通道（qq-bot-api 发送类 handler 已能 `msg_type=7` 发图）。新增 action `bridge/send_image`：小程序选图 → 传 fileID/url → BotAPI 推送目标群。**QQ 图片 url 是授权临时链**：若 BotAPI 不能直拉微信 fileID，需先转存到 QQ 可访问的公网/CDN（flag）。

### G. 匿名提问箱
```
question_boxes        botAppId / boxOwner(openid) / question / anonymousAs / answer / status / _createTime
```
- 双端：webhook 群/C2C 口令 `提问箱`（投/答/查）+ api `questionbox/*` 供小程序页。匿名=提问人 openid 不落库明文展示。

### H. 每日早报定制
```
daily_report_config   botAppId / groupId / modules{weather,news,joke,calendar,poem}/ enabled / time
daily_report_cache    可选：生成缓存
```
- 复用 scheduler 定时触发 + webhook/新 handler 拼装（天气接高德/墨迹，新闻可留占位或接插件）。先做「文字版日报」，不改现有 daily_morning。

### I. 通用组件（可选）
```
components/empty-state  loading  chart(饼图)
```
- 若做活跃度「发言占比饼图」才需要 chart；empty-state/loading 低优先（现有页各自有空态，抽组件属重构，可后置）。

---

## 3. 改动面（文件级，全部带锚点）

### 3.1 webhook（`qq-bot-webhook/index.js`）
1. **新增集合常量** + 加入 `ensureEventsCollection` 自建列表。
2. `handleMessage`：在**违禁词拦截之后**加 `_activityInc`（活跃度计数，仅群 scene，复用 msg_dedup 幂等）。注意不能拦截机器人自身/命令本身。
3. **群口令**加入 `dispatchModuleCommand`（或 `runCommand` 直派，规避 `_KNOWN_CMD_SLOTS` 模板拦截铁律）：
   - 小游戏：`谁是卧底`（开/加入/开始/发言/投票/结束）、`竞猜`（发起/下注/结算/进行中）。
   - 订阅：`订阅`（添加/列表/删除/开关）、`取关`。
   - 提问箱：`提问箱`（投问题/答/我的箱）。
   - 日报：`早报配置`（可并入命令库，不必每个都做口令，优先小程序页）。
4. `_COMMUNITY_SUBS`：可把「小游戏 / 订阅 / 工具」挂成子菜单（业务行 <5 自动追加 ⬅️ 返回，勿手加返回行）。
5. **新函数文件建议拆分**：webhook 已 3900+ 行，游戏/订阅逻辑量大。**建议新建 `game_modules.js`/`subscribe_modules.js` 并 `require`**（webhook index.js 顶部已能 require 同目录文件，如 `qq_api.js`），避免单文件爆炸。

### 3.2 api（`qq-bot-api/index.js`）
- `exports.main` switch 新增 action（约 18 个，全部 `_activeBotAppId` + `_botMatchWhere` + `_assertOwned` + `ok()/fail()`）：
  - `activity/stats`、`activity/poke`
  - `task/list|create|toggle|delete`
  - `game/undercover_*`（多为群内口令直跑，出站 action 少）
  - `bet/create|place|settle|active|history`
  - `subscribe/list|add|remove|toggle`
  - `questionbox/list|answer|config`
  - `dailyreport/get_config|set_config`
  - `bridge/send_image`
- meta 目录加对应条目。

### 3.3 新云函数 `subscription-poller`（订阅拉取）
- 独立，定时触发器，避免污染 webhook 对公网拉取的超时。B站动态/开播优先。

### 3.4 小程序前端
- 新增页（每组 js/wxml/wxss/json，约 8 组 × 4 = 32 文件，可分批）：
  - `pages/activity/`（活跃度雷达 + 饼图）
  - `pages/tasks/`（定时任务可视化，复用现有 scheduler 数据）
  - `pages/games/undercover/`、`pages/games/bet/`（小游戏管理与说明；抽卡已有）
  - `pages/subscribe/`（订阅管理）
  - `pages/questionbox/`（提问箱）
  - `pages/bridge/`（发图）
  - `pages/dailyreport/`（日报配置）
- `app.json` 注册 + `utils/slices.js` 每条 `nav:true` + `requiresBot:true` 切片。
- **不设 tabBar**、**不新建顶层 `components/`（除非做饼图）**、**不引入 `ES module export default`**（现有 `request.js`/`slices.js` 是 CJS `module.exports`；贴的 `api.js` 用 `export default` 会与现有 CommonJS 混用出问题 → 改写成 CJS 并入 `utils/request.js` 的 `api` 对象）。
- 所有新 action 经 `utils/request.js` 统一 `api.call('module/action', data)`（**不改名云函数**，继续 `api` 转发，前端白名单/401 逻辑复用）。

### 3.5 与现有「违禁词/抽卡」关系
- 违禁词、抽卡**已完成**，此方案不重复；但可把它们的入口一起纳入新首页/切片的统一 UI（若做统一大厅）。

---

## 4. 铁律与风险（务必遵守）
1. **`_KNOWN_CMD_SLOTS` 拦截坑**：任何挂进 `_COMMUNITY_SUBS` 子菜单的口令不得留在 `_KNOWN_CMD_SLOTS`，否则被命令库模板永久拦截（已踩两次）。
2. **隔离铁律**：所有集合查询 `_botMatchWhere(appId)` 严格单条件；`update`/`delete` 禁篡改 `botAppId`；孤儿数据认领用 `exists(false)`。
3. **`ok()/fail()`**：handler 返回必须包装，漏包→前端 `res.data` undefined 静默空。
4. **前端业务失败**：`api.call` 对 `ok:false` 不 reject → 全部 `if(!res||!res.ok)`。
5. **外部 HTTP**：B站/微博拉取仅放独立 poller（云函数超时/出票限制）；QQ 图片授权临时链，微信 fileID 需先转公网 URL 才能发。
6. **不推翻现有**：scheduler 现有 daily_morning/weekly_summary/weather_daily 保留；新定时/日报为「新增配置层」，不删旧触发器。
7. **代码量控制**：webhook 已 3900 行，游戏/订阅拆 `require` 子文件，避免单文件爆炸与误改主链。
8. **每步可独立上线**：按模块分批，先做无外部依赖的（活跃度→定时任务→小游戏→提问箱），再做依赖外网的（订阅 poller→发图）。

---

## 5. 实施步骤（每步含验收）
- **Step 1 活跃度雷达**：webhook `_activityInc` + 集合 + `activity/stats|poke` action + `pages/activity`。验收：群内发消息后 stats 有数、潜水员可 @。
- **Step 2 定时任务可视化**：`scheduled_tasks` 集合 + task action + `pages/tasks`，读现有 scheduler 触发。验收：小程序建任务、到点群发。
- **Step 3 谁是卧底 + 竞猜**：群口令 + DB；竞猜押注接 `community_points`。验收：群内开一局卧底、发起/结算竞猜扣分加分。
- **Step 4 提问箱 + 发图**：questionbox 集合/口令/action/页；bridge/send_image。验收：匿名提问/作答、小程序发图到群。
- **Step 5 订阅 + 每日早报**：新 `subscription-poller` + subscribe/日报 action + 页；scheduler 复用。验收：订阅 B 站动态到点推送、日报配置生效。

> **建议先审数据模型（第 2 节）+ 落点（第 3 节），确认后再从 Step 1 开工。** 每步独立，可随时停。
