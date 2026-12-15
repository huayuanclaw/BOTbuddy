# 订阅中心 · 定时内容推送（早餐音乐 / 新闻速递 / 公众号图文）

> 落地日期：2026-09-29 · 入口页面：`miniprogram/pages/subscribe/index`
> 关联云函数：`qq-bot-api`（内容构建 + 立即执行）、`qq-bot-scheduler`（到点执行）
> 硬约束：**不新建集合、不改业务逻辑、不降级既有能力、改动隔离可回滚、通过全部既有守卫**

---

## 一、一句话概括

在「订阅中心」页新增一个 **⏰ 定时内容推送** 区块，复用平台上**已有的** `scheduled_tasks`（何时推 / 推到哪 / 重复规则 / 重试 / 日志 / 开关）机制，只把**「推什么」**从原来的两种内容源（自定义文本、每日早报）扩展为**五种**：

| 内容源 | key | 说明 | 归属 |
|---|---|---|---|
| 自定义文本 | `text` | 手写内容，支持 `{date}` 等变量 | 既有 |
| 每日早报 | `dailyReport` | 云端按模块实时生成，**每群各自取值** | 既有 |
| 🎵 早餐音乐 | `song` | 到点自动给目标发一首可**内嵌播放**的歌 | **新增** |
| 📰 新闻速递 | `news` | 真实联网抓取热点新闻（微博热搜 → 知乎热榜 → 本地兜底池） | **新增** |
| 📢 公众号图文 | `wechatMp` | 关键词订阅热榜图文 + 可选自建 RSS/Atom 聚合源 | **新增** |

**关键判断**：「何时推 / 推到哪」是**平台能力**（`scheduled_tasks` 已完整具备），不是新功能。新增内容源只需**扩展 `source` 的取值域**，任何"再造一套定时表"的做法都会导致「谁在什么时间发给谁」出现两套口径 —— 这正是本方案刻意避免的。

---

## 二、页面入口与交互流程

### 2.1 入口位置

```
订阅中心（pages/subscribe/index）
├── 顶部        目标群选择（订阅源按群独立维护）
├── ⚡ 快捷订阅  填 UID / 主页链接，一步订阅到本群
├── 订阅类型切换 番剧 / 视频 / 动态 …
├── 每日早报入口
├── ⏰ 定时内容推送  ← 本功能（新增区块，默认折叠）
│   ├── 卡片：内容源 / 时间 / 重复 / 目标 / 内容参数 / 附言 / 提交
│   └── 列表：已创建的定时推送（开关 · ▶立即执行 · ✕删除）
├── 订阅列表
└── 空状态 / 加载状态
```

**为什么放在订阅中心而不是「定时任务」页**：这三类源都是**面向群活跃度的内容运营**（早安音乐、热点资讯、图文速递），与「订阅」的心智一致；且它们各有**专属配置项**（选歌池、关键词、聚合源地址），塞进定时任务页的通用表单只会让那页更乱。故在数据层给它们打 `advanced: true`，由订阅中心用**专属面板**承载。

### 2.2 交互流程（创建一条推送）

```
① 展开 ⏰ 定时内容推送          → togglePushPanel()
② 选内容源（三选一）            → onPushSource()   面板按源重渲染，套用该源 defaultTime / defaultName
③ 设发送时间（time picker）      → onPushTime()
④ 设重复（每天 / 工作日 / 周末 / 每周 / 自定义周几）→ onPushRepeat() → togglePushWeekday()
⑤ 选目标：本群 / 全部群 / 私聊   → onPushAllGroups() / onPushC2C() / onPushC2CInput()
⑥ 填内容参数（按源不同）         → onPushPool / onPushKeyword / onPushFeedUrl / onPushCount / 歌单
⑦ 填附言（可选，≤60 字）         → onPushIntro()
⑧ 提交                          → submitPush() → _pushFirstMissing() 前置校验 → api.task.create
⑨ 列表刷新（开关/立即执行/删除）  → loadPushTasks() / togglePushTask() / runPushTask() / deletePushTask()
```

**表单是「声明式」的**：第 ⑥ 步的字段**完全由第 ② 步的选择决定**（`wx:if` 按 `pushSource` 切换），所以不存在"填了不该填的字段"或"漏填"的中间态；`_buildPushSource()` 只提交该源**白名单内的字段**。

### 2.3 列表项的即时操作

| 操作 | 方法 | 后端 action |
|---|---|---|
| 启用 / 停用 | `togglePushTask` | `task/toggle` |
| ▶ 立即执行（不等时间） | `runPushTask` | `task/run` |
| ✕ 删除 | `deletePushTask` | `task/delete` |
| 刷新 | `loadPushTasks` | `task/list` |

---

## 三、可配置项一览

### 3.1 通用（所有源）

| 项 | 字段 | 取值 | 说明 |
|---|---|---|---|
| 内容源 | `source.type` | `song` / `news` / `wechatMp` | 决定后续参数与渲染 |
| 发送时间 | `hour` / `minute` | 00:00–23:59 | 由 `onPushTime` 一次性给出 |
| 重复 | `weekdays[]` | `[]` = 每天；`[1..5]` = 工作日；`[0,6]` = 周末；自定义任意组合 | 空数组即「每天」 |
| 目标群 | `targetGroups[]` | 多选，可「全部群」一键全选 | 平台既有字段 |
| 私聊 | `targetC2C[]` | QQ 用户 openid，逗号分隔 | 平台既有字段 |
| 附言 | `source.intro` | ≤60 字 | 会拼在正文末尾 |

### 3.2 按内容源

| 源 | 参数 | 字段 | 取值 |
|---|---|---|---|
| 🎵 早餐音乐 | 选歌池 | `source.pool` | `hot` 群内点歌榜热门 / `search` 按关键词选歌 / `manual` 指定歌单 |
| | 关键词 | `source.keyword` | `pool==='search'` 时**必填**（如 轻音乐 / 钢琴 / 周杰伦） |
| | 歌单 | `source.songs[]` | `pool==='manual'` 时**必填**，最多 20 首（歌名 + 歌手） |
| 📰 新闻速递 | 条数 | `source.count` | 1–10，缺省 5 |
| | 关键词 | `source.keywords[]` | 最多 5 个，命中标题才推；**全都未命中则如实标注后推全部** |
| 📢 公众号图文 | 条数 | `source.count` | 1–10，缺省 5 |
| | 关键词 | `source.keywords[]` | 同上 |
| | 聚合源 | `source.feedUrl` | **可空**；填则必须 `https://`，走自建 RSS/Atom 解析 |

### 3.3 目标数量上限（按「群 + 私聊」**总数**）

| 内容源 | 单次上限 | 理由 |
|---|---|---|
| `song` | **3** | 每个目标都要独立上传音频流（重操作），按目标逐个解析会拖垮 15s 云函数上限 |
| `news` / `wechatMp` / `dailyReport` | 10 | 正文只构建一次（早报按群构建但成本低） |
| `text` | 不限 | 纯文本，成本可忽略 |

> ⚠️ 这个上限在**写入侧（api `handleTaskCreate/Update`）、构建侧（`handleTaskBuild` 的 `cap`）、前端（`_pushFirstMissing`）三处同口径**，均由守卫 `verify-content-push.js#B6c/B6d/B6e` 锁死。**「只数群、不数私聊」是早期 bug** —— 私聊同样要单独上传音频，不能被绕过。

---

## 四、与现有订阅逻辑的衔接

| 维度 | 衔接方式 |
|---|---|
| **存储** | 复用 `scheduled_tasks` 集合，**零新建集合**。`source` 字段由 `'text' \| 'dailyReport'` 扩为 5 值。 |
| **何时推 / 推到哪** | 完全沿用 `botAppId / targetGroups[] / targetC2C[] / hour / minute / weekdays[] / enabled / retryCount / lastRunKey / runCount / successCount / failCount`。 |
| **调度** | 由既有的「每分钟」定时触发驱动，`qq-bot-scheduler` 的 `runScheduledTasks` 统一分发。**无需前端任何额外动作** —— 用户在页面上设好时间即可。 |
| **执行路径一致性** | 「▶ 立即执行」走 api `task/run`，「到点执行」走 scheduler → api `task/build`，**两者共用同一构建实现 `_taskBuildContent`** ⇒ 杜绝"手动发"与"定时发"结果不一致。 |
| **内容构建归属** | **统一由 `qq-bot-api` 构建**（scheduler 只负责在正确时间调用）。原因：内容源涉及联网抓取、音频上传、媒体 URL 转 https，这些能力 api 侧已完备。 |
| **订阅（本页主体功能）** | 三者互不干扰：本页上方的「订阅类型（番剧/视频/动态）」是**被动推送**（有新内容才推，游标在订阅记录上）；本区块是**主动定时推送**。共用同一个「目标群」选择器，但存储与调度链路完全独立。 |
| **命令库 / QQ 侧** | 未新增 QQ 指令。这批内容是**小程序端配置、QQ 群侧接收**，与既有命令库无耦合。 |

---

## 五、实现思路

### 5.1 核心抽象：「内容源 × 目标」→ 逐目标结果

把「推什么内容」从「发给谁」里解耦。构建层统一产出：

```js
{ targetId, groupId, kind: 'group'|'c2c', ok, text, media, error }
```

- `text`：**纯文本档**（媒体发不出时的兜底，也是每日早报/新闻的唯一形态）
- `media`：**可内嵌媒体档** `{ url, fileType, caption }`（只有早餐音乐的语音条会有）
- `groupId` 与 `targetId` **同时携带** ⇒ 新旧 scheduler 都能取到正文（部署顺序防御）

投递层 `_taskDeliver(sendText, sendMedia, it)` 统一决策：

```
if (it.media && it.media.url)  → 先发媒体（msg_type=7 内嵌）
                                 ├─ 成功 → 补发 caption 文字（媒体路径不重试）
                                 └─ 失败 → 落回 it.text（纯文本 + 诚实说明 + 音乐链接）
else                           → 直接发 it.text
```

### 5.2 🚨 媒体内容的两个实测硬约束

1. **`msg_type=7` 的 `content` 会被 QQ 丢弃**（实测 2026-09-27）⇒ 内嵌成功后**必须补发**一条带歌名的文字，否则用户只看到播放器、不知道是什么歌。
2. **`file_type` 语义**：`3` = 语音条（可内嵌播放）；`4` = 文件卡（与"想听"意图相反，**绝不作兜底**）；`0` = 超时长硬限（必被拒，**跳过徒劳上传**）。
   - 硬上限 `QQ_VOICE_MAX_SEC = 300`（302s 被拒 / 257s 通过）
   - 软限 `QQ_VOICE_SOFT_LIMIT = 18MB`（官方 20MB 留 2MB 余量）
   - 可内嵌扩展名 `['silk','mp3','wav','ogg']`

### 5.3 早餐音乐的数据流

```
选歌（三池统一出口 _taskPickSong）
 ├─ hot    : COL_SONG_ORDERS 取 200 条按 botAppId → 内存按目标群过滤 → 按「歌名|歌手」计数 → Top10 随机一
 ├─ search : netease → kuwo → migu 依次真搜（各 3.5s 超时）→ 前 8 随机一；全失败退回「关键词当歌名」
 └─ manual : 歌单里随机一
        ↓
_enrichSongMedia(doc, 6500)   ← 复用点歌链路（仅新增可选 budgetMs 参数，点歌路径行为逐字节未变）
        ↓
_songInlineFileType(order)    ← 与 scheduler#songFileType 逐行同口径（3/4/0）
        ↓
fileType===3 → cloud.getTempFileURL 取 https → media:{url,fileType:3,caption}
否则         → 纯文本 + 诚实说明 + resolveQQMusicUrl(name,singer,3000) 链接
```

> **一个批次只选一次歌**（全部目标共用）。因为 `_enrichSongMedia` 是重操作（多音源搜索 + 流上传），按目标逐个解析会拖垮 15s 上限。

### 5.4 新闻 / 公众号图文的数据流

```
wechatMp 且填了 feedUrl ?
 ├─ 是 → _taskFetchFeed(url, count)：零依赖 RSS/Atom 极简解析
 │        （正则取 <item|entry> 的 <title>；处理 CDATA / HTML 实体 / 去标签 / 截 120 字）
 │        失败 → 回退热榜并附 note 如实说明
 └─ 否 → _taskBuildFeed()：_dailyFetchNews()（微博热搜 → 知乎热榜 → 本地兜底池）
          按 keywords 筛标题；全都未命中 ⇒ 改推全部并**如实标注**
```

### 5.5 🚨 能力边界：不做「按公众号抓取」

**微信没有公开的公众号文章列表接口。** 因此本功能**不做「订阅某个公众号、有新文就推」** —— 那要么需要第三方付费接口，要么只能伪造「某号发了新文」，后者**绝不可接受**。

落地形态如实收敛为：

- **关键词订阅**（命中标题才推）
- **热榜筛选**（微博热搜 / 知乎热榜，真实联网）
- **可选自建聚合源**（用户自己提供 RSS/Atom 地址）

这一边界在 **UI（`timeHint` 文案）与推送正文**中都明示，不制造"我盯了某个号"的错觉。

---

## 六、关键改动点

### 6.1 `cloudfunctions/qq-bot-api/index.js`（CRLF，主战场）

| 改动 | 位置 | 说明 |
|---|---|---|
| 常量扩展 | `TASK_SRC_TYPES` 附近 | `↓` |
| 归一化工具 | 新增 `_normTaskKeywords / _normTaskSongs / _normTaskCount` | 去空 / 去重 / 截 24 字 / 上限 |
| source 归一 | `_normTaskSource` / `_taskSourceOf` | 新增 3 分支；读取侧含 `safePool` 防御（manual 无歌单回落 hot） |
| 写入校验 | `handleTaskCreate` / `handleTaskUpdate` | 群专属源禁推私聊；上限按「群+私聊」总数 |
| 内容源构建区 | 插在 `handleDailyReportBuildTask` 前 | 见下表 |
| 统一投递 | 新增 `_taskDeliver` | media 优先 → 补发 caption → 失败落回 text；media 路径不重试 |
| 运行改写 | `handleTaskRun` | 改用 `_taskBuildContent` + `byId` 映射 + 媒体发送器 |
| 路由 | `case 'task/build'` | 在 `task/logClear` 之后 |
| 兼容壳 | `handleDailyReportBuildTask` | 改为 `return await handleTaskBuild(event)` |

```js
const TASK_SRC_TYPES = ['text', 'dailyReport', 'song', 'news', 'wechatMp']
const TASK_SRC_GROUP_ONLY = ['dailyReport']   // 只有早报按群数据生成 ⇒ 不能推私聊
const TASK_SONG_MAX_GROUPS = 3
const TASK_SONG_POOLS = ['hot', 'search', 'manual']
const TASK_SONG_FALLBACK_KEYWORD = '轻音乐'
const TASK_FEED_MAX_ITEMS = 10
const TASK_FEED_MAX_KEYWORDS = 5
```

新增构建函数：`_songInlineFileType` · `_taskHotSong` · `_taskSearchSong` · `_taskPickSong` · `_taskBuildSong` · `_feedClean` · `_taskFetchFeed` · `_taskBuildFeed` · `_taskBuildContent` · `handleTaskBuild`。

### 6.2 `cloudfunctions/qq-bot-scheduler/index.js`（LF）

- 新增 `_taskDeliver`（**与 api 同契约的第二份独立副本**）
- `runScheduledTasks` 分派改写：`const isBuilt = srcType !== 'text'` ⇒ 非 text 统一调 api `task/build`，读 `it.targetId || it.groupId`，填 `texts` 与 `medias`，投递用 `_taskDeliver` + `client.sendGroupMedia/sendC2CMedia`
- **已移除**旧的 `isDaily` 分支与 `texts.__error`

> 🚨 两云函数**不互 require**，故 `_taskDeliver` 与「能否内嵌」判定各有一份。**必须用同一张用例表锁死**（守卫 C 段真跑比对：`C1b` 16 例 / `C2b` 10 例）。

### 6.3 小程序端

| 文件 | 改动 |
|---|---|
| `data/daily-modules.js` | `TASK_SOURCE_TYPES` 扩展 3 条（均 `advanced:true`）+ 新增导出 `contentPushSources()` |
| `utils/api.js` | 新增并导出 `task` 命名空间（list/create/update/toggle/delete/run/c2cTargets） |
| `pages/tasks/tasks.js` | `sourceTypes: TASK_SOURCE_TYPES.filter(t => !t.advanced)` ⇒ **定时任务页行为不变** |
| `pages/subscribe/index/index.js` | +390 行：20+ data 字段、31 个方法（详见 §2.2） |
| `pages/subscribe/index/index.wxml` | 插入 `.push-card` 区块 + `.push-list` 列表 |
| `pages/subscribe/index/index.wxss` | +180 行 `.push-*` 样式（沿用 `#0a0e1a`/`#131c31`/`#8b5cf6`/`#6d28d9` 暗色系） |

**WXML 模板不支持方法调用**（无 `indexOf/map/join`）⇒ 「周几选中态」「目标提示语」一律在 JS 预计算后 `setData`（`_weekOpts` / `_targetHint`）。

### 6.4 守卫

| 守卫 | 断言数 | 覆盖 |
|---|---|---|
| `scripts/verify-content-push.js`（新增） | **49** | A 契约表一致 / B 逐源字段白名单+完整性+上限按总数 / C 双副本真跑比对 / D 前后端绑定闭环 |
| `scripts/verify-subscribe-flow.js`（改） | 151 | `I2d` 改为**按区块**统计输入位；新增 `I2e` |
| `scripts/prepublish-check.js`（改） | — | `GUIDES` 增 `verify-content-push.js` |

**A/B 段总结**：三处契约表（云端常量 / 前端定义 / 页面提交字段）必须一致；`B0` 断言「提取失败即判失败」防止**空集合假通过**；`C` 段用**真跑 vm** 比对两份副本行为。

---

## 七、部署与回滚

### 7.1 部署顺序（**两个云函数都要重传**）

1. `qq-bot-api`（含内容构建 + 新路由）
2. `qq-bot-scheduler`（含新分派 + `_taskDeliver`）

> 顺序无关紧要 —— 因为做了三层部署防御：① `daily_report2/build_task` 保留兼容壳；② item 同时带 `groupId`/`targetId`；③ `text` 源不受新上限约束。

### 7.2 上线验证

- **判据不是 `ok:true`，而是「探针新字段 / 新文案」**（防旧热容器）
- 复跑间隔数秒
- 硬判活：字节级比 SHA256，或结构性探针

### 7.3 回滚

| 层 | 回滚方式 |
|---|---|
| 前端 | 摘掉订阅中心页的 `.push-card` / `.push-list` 两个 wxml 区块 + 对应 js 方法（**上层订阅功能不受影响**） |
| 云函数 | 重传上一版 `index.js`（api CRLF / scheduler LF，注意行尾保持一致） |
| 数据 | 无需迁移 —— 旧版 api/scheduler 会把未知 `source` 当 `text` 处理，任务不会崩 |

---

## 八、阈值与常量速查

| 名称 | 值 | 说明 |
|---|---|---|
| `QQ_VOICE_MAX_SEC` | 300 | 语音时长硬上限（未文档化，实测反推） |
| `QQ_VOICE_SOFT_LIMIT` | 18 MB | 语音体积软限（官方 20MB 留余量） |
| 可内嵌扩展名 | `silk / mp3 / wav / ogg` | 之外一律走文件卡 |
| `TASK_SONG_MAX_GROUPS` | 3 | 音乐推送目标上限（群+私聊总数） |
| `TASK_DAILY_MAX_GROUPS` | 10 | 其它非文本源目标上限（群+私聊总数） |
| `TASK_FEED_MAX_ITEMS` | 10 | 新闻/图文条数上限 |
| `TASK_FEED_MAX_KEYWORDS` | 5 | 关键词个数上限 |
| `TASK_SONG_FALLBACK_KEYWORD` | `轻音乐` | 选歌全失败时的兜底关键词 |
| 选歌搜索超时 | 3500 ms / 源 | netease → kuwo → migu 依次 |
| 早餐音乐媒体预算 | 6500 ms | `_enrichSongMedia(doc, 6500)` |
| 音乐链接解析预算 | 3000 ms | `resolveQQMusicUrl` |
| 附言长度 | 60 字 | 前端 `maxlength` + 云端不额外限制 |

---

## 九、遗留与建议

1. **「早餐音乐按设定时间」依赖 scheduler 每分钟驱动**，前端无需额外动作 —— 但上线说明里应向用户讲清："设了 07:30，实际在 07:30–07:31 之间发出"。
2. **两个云函数都要重传**，只传一个会出现「手动能发、定时不发」或反之。
3. **`miniprogram/` 仓仍有大量文件未提交**（含本轮改动），**当前无回滚能力** ⇒ 建议尽快提交入库。
4. 若未来要真正支持"按公众号抓取"，需引入合规的第三方图文接口，届时只需在 `_taskBuildFeed` 增加一个分支，**前端表单与调度链路无需改动**（这正是本次抽象的价值）。
