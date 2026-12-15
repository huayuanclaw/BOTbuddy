# 点歌功能 · 实现审查报告

> 审查日期：2026-09-24 ｜ 审查方式：**四层代码全量通读 + 线上库/云函数实况核验**
> 结论先行：**链路整体可用，但存在 5 项 P0（含 2 项安全、1 项已线上发生的错误结果），以及 10 项 P1、15 项 P2。**
> 本轮**未改动任何代码**，仅产出分析与建议。

---

## 一、审查范围与证据来源

### 1.1 通读的代码（四层）

| 层 | 文件 | 规模 | 本次读取 |
|---|---|---|---|
| 入站指令 | `cloudfunctions/qq-bot-webhook/group_tools.js` | 3775 行 | 点歌段 2860–3149 全读 |
| 入站入口 | `cloudfunctions/qq-bot-webhook/index.js` | 6717 行 | `_pokeSongConsume` / `callApi` 注入 / `_KNOWN_CMD_SLOTS` |
| 服务端路由 | `cloudfunctions/qq-bot-api/index.js` | 15877 行 | 点歌段 **12071–12708 全读** |
| 定时消费 | `cloudfunctions/qq-bot-scheduler/index.js` | 555 行 | **全文通读** |
| 小程序前端 | `pages/music/index/index.{js,wxml}` | 355 + 122 行 | **全文通读** |
| API 封装 | `miniprogram/utils/api.js` | 333 行 | `song.*` / `music.*` 段 |

### 1.2 线上实况核验（非推测）

| 数据源 | 关键结果 |
|---|---|
| `song_orders`（全量 14 条） | status：done 11 / cancelled 3 / **pending 0 / playing 0 / failed 0**；`audioExt` 恒 `mp3`；`audioSize` 2.3–4.5MB（未触 18MB 语音软限） |
| `groups`（6 条） | `groupId` 与 `group_openid` **值完全相同**（均为 32 位 hex） |
| `song_search_cache` | **0 条**（未堆积） |
| `queryFunctions.listFunctions` | 四个云函数 `Runtime` 均为 **Nodejs16.13**、`Timeout: 15`、`MemorySize: 256`、`Status: Active` |
| `ModTime` | `qq-bot-api` 2026-09-24 13:45:07、`qq-bot-webhook` 13:42:00、`qq-bot-scheduler` 13:42:06 → 本轮部署已生效 |

---

## 二、完整逻辑与交互流程（现状还原）

### 2.1 两条独立入口

```
【入口 A：QQ 群/私聊指令】
  用户发「点歌 晴天」
    → group_tools.songRequest(ctx, '晴天')
       ├─ 调 api `music/search` 搜候选（Top5）
       │    ├─ 成功且有结果 → 落库 song_search_cache(TTL 5min) → 回候选卡片(序号按钮)
       │    │      → 用户点「选歌 2」/ 发「2」
       │    │        → _songPick → songEnqueue(带 songId) ★精确路径
       │    └─ 搜索异常(!searchOk) → ⚠️ 直通入队 songEnqueue(无 songId、无 singer)
       └─ 入队成功回执：queueAhead / eta 分钟

  队列控制指令：队列 / 取消点歌 N / 清空队列 / 切歌
    （webhook 先算 isAdmin = author.member_role ∈ {owner,admin}，随请求下发）

【入口 B：小程序 pages/music】
  选群 → 搜索(api `music/search`) → pickSong 填表单 → submit
    → api `song/add`（payload 仅 songName/singer/message/coverUrl/url —— ⚠️ 无 songId/source）
    → 入队 + 刷新队列/榜单/历史
  队列卡：取消 / ⏭️切歌 / 🧹清空队列 ｜ 另有点歌榜 + 最近点歌
```

### 2.2 服务端状态机与消费

```
song/add
  ├─ 队列检查（1 次 limit(200) 全量拉取 → 内存过滤）
  │    ① live = pending|playing ；≥20 → 429 队列已满
  │    ② 同曲去重（歌名归一，双方都有歌手才比歌手）→ 409 带位次
  │    ③ 频率限制：同 userId 近 1 分钟 ≥3 → 429
  ├─ add() 写 doc（status: pending, audioExt: _mediaExt(空)）
  ├─ ⚠️ 同步阻塞：_enrichSongMedia（搜索+取流+上传云存储）最多 12s
  └─ ⚠️ 立即推「已进入播放队列」提示（群/C2C）

qq-bot-scheduler#jobSongConsume（cron 每分钟，song-consume-timer）
  ├─ 查 pending + 查 playing(>5min 视为 stale 回收) → 合并按 createdAt 升序
  ├─ 按目标分组（grp:groupId / c2c:targetId），**每组只取最早 1 条**
  │    群单：groupSet.has(order.groupId) 才处理（未在群 → 静默跳过）
  ├─ _claimOrder：条件更新(pending→playing)，只有真改到行才算抢到
  ├─ 取媒体：cloud.getTempFileURL(fileID) → 兜底 order.url
  ├─ file_type = songFileType(order)：audioExt ∈ {silk,mp3,wav,ogg} 且 ≤18MB → 3(语音条，内嵌播放)
  │    失败链：3 → 4 → 纯文本
  └─ 成功 → status: done, playedAt, playedBy=bot.appId
     失败 → attempts+1；<3 回退 pending（下轮重试）；≥3 → failed
```

### 2.3 权限模型（现状，**是本次最大风险点**）

| 动作 | QQ 侧判定 | API 侧判定 |
|---|---|---|
| 取消自己点的歌 | 传入 `userId`(openid) 与订单比对 | 同左（**但 userId 为空即放行，见 P0-3**） |
| 切歌 | 传 `isAdmin`（QQ 群角色） | `!!isAdmin \|\| _songOwnerAdmin()` |
| 清空队列 | 先判 QQ 角色，**然后硬编码 `isAdmin: true`** | `!!isAdmin \|\| _songOwnerAdmin()` → **恒真** |
| 小程序切歌/清空 | — | `_songOwnerAdmin()`（token→user_bots 归属 / SUPER_ADMIN_IDS） |

---

## 三、问题清单

### 🔴 P0-1｜「无 songId 时取搜索结果第一首」导致歌曲张冠李戴 —— **已线上发生**

**代码位置**：`cloudfunctions/qq-bot-api/index.js:12273`

```javascript
song = (doc.songId && songs.filter(function (s) { return String(s.id) === String(doc.songId) })[0]) || songs[0]
//                                                            ↑ 无 songId 时静默落到 songs[0]
```

**线上证据**（`song_orders` 真实记录）：

| songName（用户点的） | 实际拿到的 singer/音频 | 说明 |
|---|---|---|
| `画` | `リーガルリリー` | 日本乐队版本，非用户预期的中文歌 |
| `赵雷，画` | `PenG` | 拿到翻唱版本，非赵雷 |

**根因链**：
1. `songId` **只在「序号选歌」路径存在**（`group_tools.js:2940`）；
2. **直通 fallback 路径不带 songId**（`group_tools.js:3027`，搜索异常时直接入队）；
3. **小程序路径根本不传 songId**（见 P1-1）；
4. 因此 `_enrichSongMedia` 与 `handleMusicGetUrl` 都退化为「按歌名搜第一首」，且 `song/skip`/历史里看到的歌名仍是用户输入的那个 → **用户无从察觉**。

**影响**：功能「可用」但结果错误，属静默错误（比报错更糟）。

**修复建议**：
- **止血**：`songs[0]` 兜底改为**显式标记**——`doc.mediaMatch = 'fuzzy'`，并在入队回执输出「未精确匹配，可能不是原唱」；
- **根治**：① 直通路径改为「先搜一次拿 songId，失败则拒绝入队并提示」；② 小程序透传 songId（P1-1）；③ 无 songId 且搜到多首同名时，**不自动选**，回候选卡片让用户挑。

---

### 🔴 P0-2｜`song/clear` 的授权可被调用方伪造（服务端授权形同虚设）

**代码位置 1**：`group_tools.js:3108-3112`（QQ 指令侧）

```javascript
async function songClearCmd(ctx) {
  if (!_songIsAdmin(ctx)) return '🔒 「清空队列」仅群主/管理员可用。'
  const res = await callApi('song/clear', Object.assign(_songTargetArgs(ctx), { isAdmin: true }))
  //                                                                       ↑ 硬编码 true
```

**代码位置 2**：`index.js:12643`（服务端侧）

```javascript
const admin = !!(isAdmin) || await _songOwnerAdmin(event, appId)
//            ↑ 先信调用方传入的值 —— 而调用方恒定传 true → _songOwnerAdmin 永不执行
```

**问题**：服务端「必须服务端推导授权」的注释（`:12633`）与实际行为**相反**。QQ 路径上 `_songOwnerAdmin` 是死代码。

**叠加放大风险**：`qq-bot-webhook` 的 Ed25519 验签为 **fail-open**（`if (sigHex && sigTs)` 才校验，缺失只 warn 继续）→ 伪造入站事件即可让 `ctx.memberRole='owner'` → 清空**任意群**队列。

**修复建议**：
- API 侧**彻底删掉** `!!isAdmin` 分支，`handleSongClear` 只认 `_songOwnerAdmin`；
- QQ 群主/管理员判定改由 API 自己完成（webhook 只传 `botAppId` + `groupId` + 调用者 `openid`，由 API 查 `known_groups`/成员角色），**不让权限判断跨信任边界传递**；
- 同时评估 webhook 验签改为 **fail-close**（至少对写操作 fail-close）。

**同一模式的其它位置**：`songCancelCmd:3100`、`songSkipCmd:3129` 均传 `isAdmin`；`handleSongSkip:12617`、`handleSongCancel:12500` 均先信传入值。

---

### 🔴 P0-3｜`handleSongCancel` 鉴权短路 + 缺 bot 隔离

**代码位置**：`index.js:12492-12507`

```javascript
const order = await db.collection(COL_SONG_ORDERS).doc(orderId).get()   // ← 未做 _songScope
if (!isAdmin && userId && order.data.userId !== userId) {
//              ↑ userId 为空 → 整个条件为 false → 直接放行
  return fail('无权取消他人的点歌', 403)
}
```

**问题**：
1. `userId` 为空时**越权放行**（fail-open 式鉴权）；
2. 不校验 `order.data.botAppId`，可跨机器人取消订单；
3. `isAdmin` 同样来自调用方（可伪造）。

**修复建议**：

```javascript
const appId = await _songScope(event)
if (!order.data || (appId && order.data.botAppId !== appId)) return fail('点歌记录不存在', 404)
const admin = await _songOwnerAdmin(event, appId)   // 不再信 event.isAdmin
if (!admin && (!userId || order.data.userId !== userId)) return fail('无权取消他人的点歌', 403)
```

---

### 🔴 P0-4｜入队检查的 `limit(200)` 为非确定性查询 → 三项约束同时失真

**代码位置**：`index.js:12342-12348`

```javascript
const q = await db.collection(COL_SONG_ORDERS)
  .where(Object.assign({ botAppId: appId }, scope))
  .limit(200).get()          // ← 无 orderBy → 返回哪 200 条不确定
siblings = (q && q.data) || []
```

**影响**：同一目标累计订单 > 200 后，
- `live.length >= 20`（队列上限）→ 可能读到 0 条 → **上限失效**；
- `dupIdx + 1`（重复位次）→ **位次错误**；
- `recent`（频率限制）→ 近 1 分钟订单可能不在这 200 条内 → **限流失效**；
- `queueAhead`（回执 ETA）→ **数字失真**。

**现状**：全库仅 14 条，**尚未暴露**；但这是随数据增长必然触发的定时炸弹。

**修复建议**：改为两条等值查询（各带 `orderBy('createdAt','asc')` + `limit(200)`）合并取 `pending`/`playing`；频率限制单独按 `{botAppId, scope, userId}` 查询近 1 分钟。

---

### 🔴 P0-5｜调度器「置 done」失败 → 5 分钟后同一首歌重复推送

**代码位置**：`qq-bot-scheduler/index.js:289-291`

```javascript
if (ok) {
  await db.collection(COL_SONG_ORDERS).doc(order._id).update({
    data: { status: 'done', playedAt: new Date(), playedBy: bot.appId, updatedAt: new Date() }
  }).catch(() => null)     // ← 写失败被静默吞掉
  sent++
}
```

**故障链**：推送成功但 `update` 失败 → 订单停在 `playing` → 5 分钟后被 stale 回收（`:208-220`）→ **同一首歌再推一遍到群里**。

**修复建议**：写失败时 `console.error`（进 CLS）+ 计入重试（`attempts`），或直接置 `failed` 避免重复播放。**绝不能静默。**

---

### 🟠 P1 级问题（10 项）

#### P1-1｜小程序选了候选却丢掉 songId / source（与 QQ 侧行为不一致）

- **位置**：`pages/music/index/index.wxml:39` 仅传 `data-name/data-singer/data-cover`；`index.js:159-169` 未接 songId；payload（`index.js:210-232`）无 songId。
- **对比**：QQ 侧 `group_tools.js:2940` 已带 songId。
- **后果**：小程序点歌**永远走模糊匹配**，P0-1 的错版风险 100% 命中。
- **修复**：wxml 补 `data-songid="{{item.songId}}" data-source="{{item.source}}"`；`pickSong` 存 `songId/source`；payload 带上。

#### P1-2｜「队列」卡片尾部的「还有 N 首」用错数据源

- **位置**：`group_tools.js:3045` 查询用 `limit: 11`；`:3067` 提示用 `list.length - shown.length`。
- **后果**：队列 20 首时提示「…还有 **1** 首」。
- **修复**：改用 `(counts.total || 0) - shown.length`。

#### P1-3｜入队同步做 12s 媒体补全（用户等待 + 逼近 15s 超时）

- **位置**：`index.js:12407-12421` `await withTimeout(_enrichSongMedia(doc), 12000, null)`
- **已核验事实**：云函数 `Timeout: 15`（`queryFunctions`）。
- **后果**：QQ 侧点歌回执最长等 **12 秒**；小程序 `showLoading('点歌中...')` 卡 12 秒；叠加 DB/通知（`_songNotifyGroup` 3s）有触顶风险。
- **修复（架构级）**：入队**立即返回**（仅存 songId/歌名/source）；**媒体取流移到调度器推送前按需补**——后台路径无人等待，且 `_claimOrder` 已天然串行化。可让 `song/add` 的 `hasAudio` 语义变为「预计可播放」。

#### P1-4｜可给任意群 / 任意 openid 下单（无归属校验）

- **位置**：`index.js:12330-12335` 仅校验非空。
- **线上证据**：`song_orders` 存在 `groupId: "test_group_smoke"` 与 `"F91608CA8BCB77654C6609A8322D1825"` 两条记录，**均不在 `groups` 集合**中 → 调度器 `groupSet.has()` 过滤后**永不消费**，永久挂死的垃圾单。
- **附风险**：c2c 目标可为任意 openid → 可向任意用户发私聊（骚扰面）。
- **修复**：入队时校验群在 `groups`（`botAppId` 匹配 + `alive !== false`）；c2c 校验 `^[0-9A-F]{32}$` 且与机器人存在交互记录。

#### P1-5｜`counts` / `rank` 未按 `targetType` 隔离

- **位置**：`index.js:12477`（counts 用 `base`）、`:12686`（rank）
- **问题**：group 分支的 `base` 只有 `{groupId, botAppId}`，**不含 `targetType`**；而 c2c 订单的 `groupId` 兜底为 `String(groupId||'').trim() || null`（`:12384`）→ 若调用方带 groupId，**私聊点歌会混进群榜单/群计数**。
- **修复**：group 分支 base 显式加 `targetType: 'group'`。

#### P1-6｜`counts` 每次刷新都拉 1000 条文档

- **位置**：`index.js:12477` `col.where(base).limit(1000).get()`
- **后果**：小程序每次 `refresh()` 读 1000 文档算 6 个计数；>1000 条时 `total` 静默失真。
- **修复**：`pending`/`playing` 用两条查询的 `count()`；`done/cancelled/failed` 按需或改累计字段。

#### P1-7｜前端每行都显示「取消」，但取消他人的歌必然 403

- **位置**：`index.wxml:84`（无条件渲染）+ `index.js:341-354`
- **后果**：用户点一下就报「无权取消他人的点歌」——按钮存在却不可用。
- **修复**：`song/list` 返回 `mine: boolean`（服务端用请求方 userId 比较后计算），前端按 `mine` 决定渲染「取消」或灰化。

#### P1-8｜`refresh()` 的 `Promise.all` 只有 history 有独立 catch

- **位置**：`index.js:176-182`
- **后果**：`song/list` 或 `song/rank` 任一抛错 → 三个数据全不更新，仅 console 报错（页面静默保持旧值）。
- **修复**：三个请求各自 `.catch(() => null)`，分别降级。

#### P1-9｜`onShow` 重置群选择 / 切回群聊不刷新

- **位置**：`index.js:69-71` → `_applyGroups:109-115`（无条件 `selectedGroupId = groups[0].groupId`）；`onTargetTypeChange:74-78`（清空数据但无重载）
- **后果**：① 用户切到第 3 个群，离开页面再回来 → **跳回第 1 个群**；② 「私聊 → 群聊」切回后队列显示「暂无排队歌曲」（**假空态**）。
- **修复**：① 保留原 `selectedGroupId`（仍在列表时才沿用）；② 切回 group 时调 `refresh()`。

#### P1-10｜`playedBy` 存的是机器人 appId（数据模型误导）

- **位置**：`scheduler:290` `playedBy: bot.appId`；`index.js:12400` 初始 `playedBy: null`
- **线上证据**：`song_orders.playedBy = "1903406947"`（＝ botAppId）
- **修复**：改名 `playedByBot`；若将来要记录「谁触发的播放」另加字段。

---

### 🟡 P2 级问题（15 项，摘要）

| # | 问题 | 位置 | 修复方向 |
|---|---|---|---|
| P2-1 | **Runtime 声明与实况不符**：部署声明 `Nodejs18.15`，实况**四个函数全是 `Nodejs16.13`** | `queryFunctions.listFunctions` | 统一声明与实况；`_getMusicApi` 的 `globalThis.fetch`（Node18+ 内置）分支在此 runtime 下必然走 `require('node-fetch')` 兜底 |
| P2-2 | `_getMusicApi` 失败被**静默降级**为直通入队（`group_tools.js:3026-3027`）→ 无 songId 单，直接触发 P0-1 | `group_tools.js:3025-3027` | 降级时在回执里显式提示 `searchDegraded`，并在 `bot_logs` 记一条 |
| P2-3 | `audioExt` 缺省为空 → `songFileType` 无兜底 → **退成「文件卡片（下载）」** | `index.js:12396` + `scheduler:160-166` | `songFileType` 兜底 `'mp3'`；把 `m4a/flac/aac` 纳入策略（转码或白名单） |
| P2-4 | 队列消费固定「每目标每分钟 1 首」→ 20 首＝20 分钟；前端文案未给分钟数 | `scheduler:227-239`；`index.js:241-245` | 前端补「约 N 分钟」；谨慎评估批量推送（QQ 频率限制） |
| P2-5 | 入队提示 + 播放推送是**两条近似重复**的群消息 | `index.js:12422-12426` + `scheduler:247-249` | 入队提示极简化，或仅首次点歌时提示 |
| P2-6 | `@昵称` 是纯文本假 @，无提醒效果 | `scheduler:245` | 改用 QQ 支持的 `<@openid>` 或移除 |
| P2-7 | `song/next`、`song/complete` 遗留接口可破坏状态机（`song/next` 把 pending 置 playing 但不推送 → 卡 5 分钟） | `index.js:12510-12541` | 下线路由或加内部调用标记 |
| P2-8 | `song_search_cache` 只做「读时判过期」，**过期文档永不删除** | `group_tools.js:2894-2923` | 加定期清理任务（当前实测 0 条，未堆积） |
| P2-9 | `allowDuplicate` 后门无鉴权，可绕过去重 | `index.js:12360` | 仅内部调用可传 |
| P2-10 | 候选/取消按钮传**序号**而非 songId/orderId → 列表变化即错位 | `group_tools.js:2977`、`:3074` | 按钮 data 直接带 `songId` / `orderId` |
| P2-11 | `_songPick` 在入队**之前**清缓存 → 入队失败（队列满/重复）后需重新搜索 | `group_tools.js:2994` | 入队成功后再清 |
| P2-12 | `_songTargetArgs` 的 `botAppId` 为空串时静默 fallback 到 `_botScope` → 可能落到错误 bot 作用域 | `group_tools.js:2878` + `index.js:12310-12314` | 空串时显式报错 |
| P2-13 | `handleSongHistory` 可传任意 `userId` 查他人历史；不受 `_songScope` 之外校验 | `index.js:12663-12676` | 小程序路径强制用登录态 userId |
| P2-14 | 前端 `_uid()` 用 `nickName` 兜底 → 昵称可改可重复，`'anonymous'` 则取消恒 403 | `index.js:29-33` | 只认稳定 ID，缺失时引导登录 |
| P2-15 | `wx:key="songId"` 在 songId 为空串时重复 | `index.wxml:39` | 改 `wx:key="index"` 或 `songId \|\| songName` |

---

## 四、边界情况清单

1. **无群时页面空白**：`selectedGroupId=''` → `refresh()` 直接 return，无任何空态提示（`index.js:171-173`）。
2. **`playing` 状态几乎不出现**：调度器「抢单→推送→置 done」同轮完成，线上 14 条订单 **playing 数为 0**。→ 前端「正在播放」徽章与 `counts.playing` 基本恒空；「切歌」只能靠 `source:'recent_done'`（最近 10 分钟 done）回退。**这属设计层面的语义错配：`playing` 实际语义是「正在发送」而非「正在播放」。**
3. **队列超 200 条后**：上限/去重/限流/ETA **四项同时失真**（P0-4）。
4. **单目标队列满载（20）**：`song/add` 返回 429，而频率限制**同为 429** —— 调用方只能靠文案区分。
5. **同名不同歌手**：去重逻辑「双方都有歌手才比歌手」，**一方为空即判重** → 可能误杀（「晴天」vs「晴天 - 周杰伦」）。
6. **`failed` 订单**：不计入 `live`（正确），但前端历史仅显示「播放失败」，**无重试入口**。
7. **搜索无结果 vs 未配置**：前端 `res.data.configured` 恒为 true（`handleMusicSearch:12171`），但无结果时仍提示「未配置音乐搜索，可手工填写」→ **文案与事实不符**（`index.js:147-149`）。
8. **并发**：两人同时点「取消 2」→ 无原子性（低风险）；切歌与每分钟定时器并发 → **有 `_claimOrder` 原子占位保护 ✓**。
9. **单曲 > 18MB** → 主动退 `file_type=4`（设计如此，非缺陷）。
10. **c2c 订单 `groupId: null`** → 「最近点歌」在群视图下**永远看不到私聊点的歌**（UI 已标注，属取舍）。
11. **QQ 群主/管理员在私聊场景**：`_songIsAdmin` 依赖 `ctx.memberRole`，私聊无群角色 → 「清空队列」在 C2C 恒拒绝（但按钮只在群卡片，实际不可达）。

---

## 五、优化改进建议（按交付批次）

### 批次 1 · 正确性与安全止血（建议优先）

| 项 | 动作 | 验收标准 |
|---|---|---|
| P0-2 | `handleSongClear/Skip/Cancel` **只信服务端授权**，删除 `!!isAdmin` 分支 | 传 `isAdmin:true` 但非本人 bot → **403** |
| P0-3 | `handleSongCancel` 补 `botAppId` 隔离 + 修 fail-open 短路 | 不传 `userId` → **403**；跨 bot orderId → 404 |
| P0-1 | 模糊匹配改为**显式标记 + 回执提示**；直通路径先搜再入队 | 抽验「画」「晴天」等 5 首，不再出现无关歌手 |
| P0-4 | 入队检查改两次等值查询（带 `orderBy`） | 造 210 条订单后，上限/去重位次/限流仍准确 |
| P0-5 | 调度器置 done 失败**不静默**（记日志 + 计重试） | 人为中断写库 → 群里**不重复**播放 |

### 批次 2 · 体验修复

- P1-1 小程序透传 `songId/source`（消除小程序侧 100% 错版率）
- P1-2 队列提示改用 `counts.total`
- P1-7 `song/list` 返回 `mine`，前端按权限渲染「取消」
- P1-8 三个请求独立降级
- P1-9 保留群选择 + 切回群自动刷新
- 前端文案：「前面还有 N 首」→「前面还有 **N** 首（约 **N** 分钟）」

### 批次 3 · 架构健壮性

- **P1-3 把媒体补全从「入队同步」移到「调度器推送前」** —— 消除 12s 用户等待与超时风险，是本轮**收益最高的单项改动**
- P2-1 统一 runtime 声明与实况（16.13 vs 18.15），并明确 `node-fetch` 依赖版本约束
- P2-2 搜索降级时显式提示（不再静默）
- P2-3 `songFileType` 兜底 `mp3` + 评估 m4a
- P1-3/P1-6 减少无谓读放大（1000 条 counts → count 查询）

### 批次 4 · 清理与长效

- P2-7 下线 `song/next`、`song/complete`
- P2-8 加 `song_search_cache` 过期清理定时任务
- P2-9~P2-15 逐项收敛
- **建议把「点歌权限矩阵」写入 `REFERENCE.md`**，并补一条铁律：**权限判定不得跨云函数信任边界传递**（与既有「webhook fail-open」铁律并列）

---

## 六、总体评价

**做得好的部分（应保留）**：
- 状态机 + `_claimOrder` 原子占位，解决了「定时器与即时消费并发重复推送」，设计正确；
- 搜索结果落库（而非进程内 Map）契合云函数无状态特性，注释里已写明「NapCat 常驻进程的写法直接搬会坏」——**踩坑经验沉淀到位**；
- 富媒体 `msg_type=7` + `file_type=3` 语音条方案，是「内嵌播放而非下载」的正确解法，且失败链（3→4→纯文本）分层合理；
- 多机器人隔离（`botAppId` 全链路）贯彻一致；
- 周期去重 + 触发器名兼容，避免了「每分钟刷屏」复发。

**主要短板**：
1. **权限信任边界**：把可伪造的 `isAdmin` 从入站层直接透传到服务端，导致精心写的 `_songOwnerAdmin` 在 QQ 路径上是死代码；
2. **「精确匹配」只做了一半**：songId 只在一条路径上存在，其余路径静默退化为模糊匹配，**已造成线上错误数据**；
3. **媒体补全放在用户等待路径**：12s 同步阻塞，既有体验问题也有超时风险；
4. **查询约束的非确定性**：`limit(200)`/`limit(1000)` 无 `orderBy`，是随数据增长必然触发的隐患。
