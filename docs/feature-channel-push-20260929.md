# QQ 频道「订阅与定时发送」功能说明（2026-09-29）

> 目标：让 **QQ 频道（子频道）** 也成为一个正式的「推送目标」，与群聊、私聊并列；
> 并让音频 / 视频 / 图片 / 文章 / 新闻等富媒体在频道里**以平台允许的最好形态**展示出来。
>
> 涉及文件（用户点名的三处入口 + 后端）：
> - `miniprogram/pages/channel/channel.js`（＋`channel-data.js` / `.wxml` / `.wxss`）
> - `miniprogram/pages/subscribe/index/index.js`（＋`.wxml` / `.wxss`）
> - `miniprogram/pages/tasks/tasks.js`（＋`.wxml` / `.wxss`）
> - `cloudfunctions/qq-bot-api/index.js`、`cloudfunctions/qq-bot-scheduler/index.js`
> - `cloudfunctions/*/qq_api.js`（三份）

---

## 1. 先说平台事实（决定了整个方案）

QQ 官方机器人 API 里，**频道消息接口与群/单聊不是一套**：

| | 群聊 / 单聊 | 频道（子频道） |
|---|---|---|
| 接口 | `POST /v2/{groups\|users}/{openid}/messages` | `POST /channels/{channel_id}/messages` |
| 字段 | `msg_type`（0 文本 / 2 Markdown / 7 富媒体）+ `media.file_info` | `content` / `markdown` / `ark` / **`embed`** / **`image`（图片 URL，平台转存）** / `keyboard` / `message_reference` |
| 富媒体 | 图片 / 视频 / 语音 / 文件全套 | **只有图片是原生的**；视频 / 音频 / 文件**没有官方通道** |
| 键盘 | Markdown 消息可挂 | `markdown` 可挂（本项目频道不挂键盘） |

主动消息还有三条硬限制：

1. **每个子频道每天 ≤20 条**主动消息；
2. **每个频道（guild）每天最多推 2 个子频道**；
3. 主动消息**先进 QQ 安全审核**：返回 HTTP 200 + body 里 `code=304023` + `data.message_audit.audit_id`，
   **没有 `message_id`**。

> 🚨 `304023` 不是失败。底层 `_http` 只在**非 2xx** 时 reject，304023 是「HTTP 200 + body 带 code」，
> 所以**不会抛异常**。把它记成失败 ⇒ 重试会把同一条消息**重复提交审核**。

### 因此：频道富媒体 = 封面卡 + 链接

按用户确认的方案（三选一中的「封面卡+链接」）：

| 内容类型 | 频道里的形态 |
|---|---|
| 图片 | `image` 字段直传 URL ⇒ **原生展示** |
| 视频 / 音频 / 文件 | `embed`（`title` + `prompt` + `thumbnail.url` 封面缩略图）+ 正文里附**可点击链接** |
| 无媒体的纯文本 | 只发 `content`（不加 `embed`，避免无意义的空卡片） |

实现在 `qq-bot-api/index.js#_chanForm`：先试 `primary`（带富媒体），被拒则退 `fallback`（只带 `content`），
最后才退纯文本。**不会因为富媒体失败而整条丢失。**

---

## 2. 数据模型：`scheduled_tasks` 增加第三个目标维度

```
targetGroups[]    群 openid            （既有）
targetC2C[]       用户 openid          （既有）
targetChannels[]  子频道 channel_id    （本次新增）
channelLabels{}   id → 「频道名 / 子频道名」显示快照（本次新增）
```

设计要点：

- **三个独立字段，不做「同数组猜类型」** —— 猜类型 = 一旦 id 格式巧合就越权发错地方。
- `channelLabels` 是**写入时的显示快照**，读侧零额外查库（DB 往返＝第一成本）。
- **频道本体（`type === 'guild'`）不是推送目标**，它只是子频道容器 ⇒ 前端列表根本不出现它，
  云端 `_resolveTaskChannels` 也会拒。
- 归属校验**服务端查库**（`_verifyChannelAccess` 同款范式），绝不信任前端传来的身份。
- 非文本源的目标上限按「**群 + 私聊 + 频道**」总数计（song 3 / 其它 10），写入侧与构建侧同口径。

---

## 3. 后端改动

### 3.1 `qq-bot-api/index.js`

| 函数 | 改动 |
|---|---|
| `_normTargetChannels` / `_resolveTaskChannels` | 形状归一 + **服务端查库校验归属** + 拒 guild 本体 + 每 guild ≤2 |
| `handleTaskCreate` / `handleTaskUpdate` | 接收 `targetChannels`；三目标合并处理（未传时不额外查库，沿用库内值）；总数上限扩为三类 |
| `handleTaskList` | 回传 `targetChannels` + `channelLabels` |
| `handleTaskBuild` | 接收 `channelIds`；**带频道目标时即使 text 源也走 `task/build`**（否则 scheduler 要造第二份 `_chanForm`） |
| `handleTaskRun` | 新增「③ 频道目标」循环；`sendChan` 包一层识别 `304023` ⇒ 记成功 + 备注「已提交安全审核」 |
| `_chanForm` / `_chanHeadline` / `_channelAuditId` | 频道内容形态构建（本次新增） |
| `_taskDeliver` | 新增第 5 参 `sendChan` 与频道分支（**先于 card / media 分支**） |

### 3.2 `qq-bot-scheduler/index.js`

`_taskDeliver` 与频道循环**与 api 逐字同款**（两个云函数互不 require ⇒ 双副本），
并用 `scripts/verify-content-push.js` 的 C2 段**同一张用例表真跑比对**锁死（26 例）。
主循环新增：`_taskChannelTargets(t)`、`_channelAuditId(sent)`、带频道目标时强制跨函数调 `task/build`。

### 3.3 三份 `qq_api.js`（顺带修了一个**既存 bug**）

- 补 `embed` 透传；
- 🚨 修 bug：`sendChannelMessage` 在「没有 msgId」时会塞一个**随机 `msg_id`**。
  但 `msg_id` 在频道接口里的语义是「**要回复的那条消息 id**」⇒ 主动推送被当成
  「被动回复一条不存在的消息」⇒ **必被 QQ 拒**。
  受影响最重的是 webhook 的「被动回复失败 → 转主动发送」兜底 —— 该兜底**在频道场景从未生效过**。
- scheduler 侧 `createClient` 补 `sendChannelMessage`（走本 bot 自己的 token ⇒ 多机器人隔离）。

---

## 4. 前端三处入口

用户确认「三处都加」，三处**职责互不重复**：

| 入口 | 职责 | 是否有内容源表单 |
|---|---|---|
| ① 订阅中心（subscribe/index） | 音乐 / 新闻 / 图文三种源的定时推送，**可勾频道目标** | ✅ 有（唯一的三源构建器） |
| ② 频道页新 Tab「订阅推送」 | **以当前子频道为视角**：看它会被哪些定时消息命中、一键加入/移出、立即执行 | ❌ 无（跳去 ①③ 创建） |
| ③ 定时任务页（tasks） | 最通用的任务表单，频道与群/私聊**并列勾选** | ✅ 有（text / 早报） |

> ⚠️ 为什么 ② 不自带表单：内容源构建器（选歌池 / 关键词 / 条数 / 聚合源地址）只应有一份，
> 复制第二份必然漂移（本仓已因双副本踩过多次）。② 只做「绑定 + 查看」。
> 频道页与订阅中心页的 `_repeatText` / `_pad2` 虽然是两份，但都是纯格式化函数，
> 由守卫 E6 用同一张用例表真跑比对锁死。

### 4.1 限频：前端硬拦截 + 说明（用户确认的方案）

拦截点在**选目标那一步**，而不是等云端报错：

- 勾选第 3 个同频道（guild）子频道 ⇒ **当场拒绝 + toast 说明「QQ 限制每个频道每天最多推 2 个子频道」**；
- 提交前再校验一次（防别的状态路径绕过点击拦截）；
- 「移出」到零目标时提示「请用『删除』而不是移出」（云端会拒零目标任务）；
- 列表里**如实标注**：`📣 含 N 个频道目标：受每日额度限制 · 是否出现以 QQ 安全审核为准`；
- 富媒体形态也写在界面上：`图片原生展示；视频 / 音频 / 文件发成「封面卡 + 可点链接」`
  （并注明这是**平台限制，不是本项目的降级 bug**）。

### 4.2 「每日早报」禁止推频道

早报正文按「每个目标群自己的群数据」生成，频道没有群上下文 ⇒ 云端正拒绝，
三处前端都先拦并给精确原因，不给用户留下「选了却不生效」的半吊子入口。

---

## 5. 守卫与验证

`scripts/verify-content-push.js` 从 63 条扩到 **94 条断言，失败 0**：

- **A10–A16e**：频道契约（独立字段 / 服务端查库归属 / 拒 guild 本体 / 每 guild ≤2 / 落库与读侧回传 /
  `_chanForm` 不出现 `msg_type` / 双副本识别 304023 / 三份 `qq_api.js` 都不塞随机 msg_id 且都支持 embed）
- **B6f–B6f5**：订阅中心页的硬拦截与提交契约
- **C2**：`_taskDeliver` 双副本在 26 例用例表上逐条同值（含 9 条频道场景）
- **E0–E7**：频道页 Tab（类闭环 / 事件闭环 / 限制说明 / 跳转入口已注册）
- **E6**：两页 `_repeatText` / `_pad2` 真跑比对（9 例）
- **F1–F5**：定时任务页三态目标 Tab、频道硬拦截、列表展示、回退链不裸露完整 id

另外本轮修复了两处**守卫滞后于实现**的假失败（属正常同批修）：

- `verify-page-split.js`：`channel-data.js` 基线 87 键 → 92 键（新增 Tab 的 5 个字段 + tabList 一项）；
- `verify-subscribe-center.js`：F3 的 `handleTaskRun` 字符窗口 6000 → 12000
  （新增「③ 频道目标」整段把 C2C 落库位置推后了，窗口太小会误报「不支持 C2C」）。

全量 26 个 `verify-*` 守卫 + `require-path-check` / `wxml-check` / `wxss-check` 全绿；
`miniprogram/` 仓 `git ls-files --eol` 比对 `i`==`w` 共 0 处不一致。

---

## 6. 部署

后端三云函数需重传（工程经验：`tcb fn deploy <fn> --force`），
判据**不是 `ok:true`**，而是下载线上码与本地**逐字节 `cmp` 一致**。

---

## 7. 已知限制（如实记录，不伪造能力）

1. 频道**没有富媒体通道** ⇒ 视频 / 音频只能发成「封面卡 + 链接」，无法在频道内嵌播放；
2. 主动消息**要过 QQ 安全审核**，通过后才出现在子频道里（不是「发了就该马上看到」）；
3. 每天每频道最多 2 个子频道、每子频道 ≤20 条 ⇒ 频道不适合做高频广播通道；
4. 微博源**不可自动推送**、公众号**无列表接口** ⇒ 相关能力如实降级，绝不伪造内容。
