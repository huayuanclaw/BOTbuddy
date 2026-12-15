# 内容发布与订阅（图文 / 音乐内嵌 / 音视频推送 / 定时发送）

> 落地日期：2026-09-29 · 入口页面：`miniprogram/pages/publish/index`（分包 `pages/publish`）
> 关联云函数：`qq-bot-api`（内容本体 + 卡片构建 + 立即执行）、`qq-bot-scheduler`（到点中继）、`qq-bot-webhook`（群内「阅读全文」回流）
> 硬约束：**不新建推送集合、不改既有业务逻辑、不降级既有能力、改动隔离可回滚、通过全部既有守卫（26/26）**

---

## 一、一句话概括

新增一个**内容发布台**：运营者在后台编辑一条图文（封面 / 标题 / 摘要 / 正文 / 一个音视频附件），然后：

1. **发布到群** → 机器人发一张 **Markdown 摘要卡片**（可带封面、可挂内联键盘），群成员点卡片上的 **📖 阅读全文** 按钮，机器人**补发全文**（超长自动分段，回复"全文 XXXXXXXX 2"看下一段）；
2. **内嵌播放** → 音乐/音频以 `msg_type=7` 富媒体 `file_type=3` 发出，QQ 内**直接可播放**；视频仅 mp4 可内嵌（`file_type=2`）；
3. **推送范围** → 群 **+** 私聊用户（复用 `scheduled_tasks.targetGroups[]` + `targetC2C[]`）；
4. **定时发送** → 复用平台既有 `scheduled_tasks` 的「何时推 / 推到哪 / 重复规则 / 重试 / 日志 / 开关」，**只扩充内容源取值域**。

**核心判断**（与 `feature-content-push-20260929.md` 同一条）：**「何时推 / 推到哪」是平台能力，不是新功能**。「推什么」新增一种来源 ⇒ **只扩 `source` 取值域**（第三→第四次扩充：`text/dailyReport` → `+song/news/wechatMp` → **`+post`**），任何"再造一张定时表"的做法都会让"谁在什么时间发给谁"出现两套口径。

---

## 二、三个已确认的设计前提

| # | 决策点 | 选定方案 | 理由 |
|---|---|---|---|
| 1 | **谁能发布** | 运营者后台发布 | 群主/管理员在小程序「内容发布台」编辑并发布；权限走超管 + `botAppId` 归属（`_assertOwned`）。避免群成员自由投稿带来的审核与滥用面 |
| 2 | **阅读全文怎么实现** | 群内键盘按钮补发全文 | 纯 QQ 内闭环，**无需公网页面/H5**；点按钮 → `data='全文 <shortId>'` 作为消息回流 → webhook 补发。不引入域名备案、静态托管、外链管控等新面 |
| 3 | **推给谁** | 群 + 私聊用户 | 复用 `scheduled_tasks` 的 `targetGroups[]` + `targetC2C[]` **两个独立字段**（禁止塞进同一数组再猜类型） |

---

## 三、数据模型

### 3.1 新集合 `content_posts`（`COL_POSTS`）

> 归属键：**`botAppId` 单键**（双键会让同一订阅/内容分裂成两份）；`ownerUserId` **仅审计**，绝不进归属条件。

| 字段 | 类型 | 说明 |
|---|---|---|
| `_id` | string | 云数据库自增 ID |
| `botAppId` | string | **归属键**（当前机器人） |
| `ownerUserId` | string | 创建者（审计用） |
| `shortId` | string | **8 位 base36 大写**，群内「全文 XXXXXXXX」定位用（同一 `botAppId` 内查重，最多试 5 次） |
| `title` | string | ≤ `POST_TITLE_MAX`(60) |
| `summary` | string | ≤ `POST_SUMMARY_MAX`(120)；**缺省时自动从正文首段生成** |
| `body` | string | ≤ `POST_BODY_MAX`(6000)，即「全文」 |
| `cover` | string | `cloud://...` 或 `https://...`（二选一） |
| `coverW` / `coverH` | number | **真读落库**（用于 markdown 显式尺寸，缺尺寸 ⇒ 手机端封面 0 尺寸消失） |
| `media` | object\|null | `{ type:'image'\|'video'\|'audio', fileId? , url? , name, size, seconds }` |
| `status` | string | `published` \| `draft` |
| `readCount` / `lastReadAt` | number / date | 阅读计数（由 webhook 自增，只读场景失败仅 warn） |
| `createdAt` / `updatedAt` | date | — |

**媒体归一化** `_normPostMedia(raw)`：`type` 必须在 `POST_MEDIA_TYPES=['image','video','audio']` 内；`fileId` 必须 `^cloud://`、`url` 必须 `^https://`，**二者至少其一**，否则丢弃。

**🔑 临时链接绝不落库**：`cloud.getTempFileURL` 有有效期 ⇒ 库里**只存 `fileId`**；推送构建时用 `_postResolveUrl()` **现取** https 链接（与点歌 `_enrichSongMedia` 同款）。

### 3.2 推送源：`scheduled_tasks.source` 扩为**六值**

```js
const TASK_SRC_TYPES = ['text', 'dailyReport', 'song', 'news', 'wechatMp', 'post']
```

**三处同口径**（漏一处 ⇒ 线上静默出错）：

| 层 | 位置 | 作用 |
|---|---|---|
| 写白名单 | `TASK_SRC_TYPES` | 拒绝未登记来源 |
| 写归一 | `_normTaskSource()` | post 分支：`postId` 必填、`title` 为**显示快照**、`legacyContent:'📝 '+title` |
| 读归一 | `_taskSourceOf()` | 读回旧数据时同样识别 `post`（**否则落回 `text` 分支会拿到空 content ⇒ 任务静默发空消息**） |

新源写入形态：

```json
{ "type": "post", "postId": "<content_posts._id>", "title": "标题快照" }
```

---

## 四、三层链路

```
① 小程序「内容发布台」(pages/publish/index)
     │  post/save、post/list、post/detail、post/delete   ← 内容本体 CRUD
     │  task/create（source={type:'post',postId,title}） ← 推送载体
     ▼
② qq-bot-api
     │  _taskBuildPost(appId, postId) → { text, media, card, error }
     │  _taskBuildContent() 的 post 分支：对 group 与 c2c 目标各 add(...) 一次（内容与目标无关 ⇒ 只构建一次）
     ▼
③ qq-bot-scheduler（中继，不解释内容）
     │  cloud.callFunction({name:'qq-bot-api', data:{action:'task/build', ...}})
     │  取回 items[]（含 card）→ 到点调用 _taskDeliver(sendText, sendMedia, it, sendCard)
     ▼
④ qq-bot-webhook（入站回流）
       群内点「📖 阅读全文」→ data='全文 <shortId> [页码]'
       → dispatchModuleCommand() 最前 0.00 分支 → _postReadFull() → 补发全文（分段）
```

### 4.1 小程序接口封装（`miniprogram/utils/api.js`）

```js
// 📝 内容发布（内容本体 CRUD；推送复用 task/*，source = { type:'post', postId, title }）
const post = {
  list:   (p) => req.call('post/list', p),
  detail: (p) => req.call('post/detail', p),
  save:   (p) => req.call('post/save', p),
  remove: (p) => req.call('post/delete', p)
}
module.exports = { /* ... */ task, post }
```

### 4.2 页面交互（三态：`list` / `edit` / `push`）

```
列表态(list)     loadPosts() ─ 卡片：标题/摘要/状态/阅读数/时间 │ ➕新建 │ ✏️编辑 │ 🗑删除 │ 🚀推送
编辑态(edit)     onFormInput / onMediaTypeChange / chooseCover / chooseMedia / savePost
                   · 封面：_pickImage → _imageInfo 真读宽高 → _upload → form.cover/coverW/coverH
                   · 附件：_chooseMedia(type) → 按类型取时长(_audioSeconds)/体积(_fileSize) → _upload
推送态(push)     openPush → 模式(立即/定时) / 时间 / 重复 / 周几 / 群多选+全选 / 私聊 openid 列表
                 → _pushMissing() 前置校验 → _targets()/_c2cList() → submitPush()
```

**「立即推送」的实现＝一次性载体任务**：`task/create` 时传 `enabled:false`（不建重复触发），随后立刻 `task/run` 执行一次。这样「立即执行」与「到点执行」**走同一条出口**（`handleTaskRun` → `_taskDeliver`），不存在两条路径行为不一致。

关键提交片段：

```js
enabled: !isNow,
source: { type: 'post', postId: post._id, title: post.title || '' }
```

`PUSH_CAP = 10`（目标数上限）；重复选项 `REPEAT_OPTS/REPEAT_VALS`、周几 `WEEKDAY_OPTS` 与订阅页定时推送区块同源口径。

---

## 五、消息形态（这是本功能最容易踩坑的地方）

### 5.1 摘要卡片（`_taskBuildPost` → `card`）

```js
card = {
  markdown: { content: (coverMd ? coverMd + '\n' : '') + lines.join('\n') },
  keyboard: shortId ? { content: { rows: [{ buttons: [{
    id: 'post_read',
    render_data: { label: '📖 阅读全文', visited_label: '📖 阅读全文', style: 1 },
    action: { type: 2, permission: { type: 2 }, data: '全文 ' + shortId,
              enter: true, click_limit: 10, reply: true,
              at_bot_show_channel_list: false, unsupport_tips: '请升级QQ客户端' }
  }] }] } } : null
}
```

**🚨 键盘只能挂 Markdown（`msg_type=2`）** ⇒ 卡片必须整体走 markdown 发送路径，不能发成 `msg_type=0` 纯文本。

**🚨 卡片里的图片必须带显式尺寸**：

```js
coverMd = '![' + title.slice(0,20) + ' #' + cw + 'px #' + ch + 'px](' + coverUrl + ')'
// 只有 coverUrl && cw>0 && ch>0 三者齐备才渲染 —— 缺尺寸 ⇒ 手机端 0 尺寸、封面消失（PC 自适应看不出来）
```

### 5.2 媒体（`file_type` 语义与**诚实降级**）

| 内容类型 | 判定 | 结果 |
|---|---|---|
| `image` | — | `file_type=1` |
| `video` | 仅 `\.mp4(\|#\|$)` | `2`；非 mp4 → **0**（不在卡片假称可播，改给 `▶️ 点这里看：<url>`） |
| `audio` | 扩展名在 `QQ_VOICE_EXTS` 内，且 `size ≤ QQ_VOICE_SOFT_LIMIT`、`seconds ≤ QQ_VOICE_MAX_SEC` | `3`（可内嵌播放）；否则 → **0** |

**🚨🚨 铁律：内容推送链路禁用 `fileType: 4` 兜底。** `file_type=4` 会被 QQ 渲染成**下载卡**，与「内嵌播放」正好相反。取不到内嵌能力时**返回 0、不发富媒体**，改在卡片里给播放入口 —— 与 `_taskBuildSong` 的诚实降级同款（守卫 `verify-content-push.js` C3 断言此铁律）。

**🚨 语音硬上限**：`file_type=3` 上限 **300s / 18MB**，**绝不可回退 `file_type=4`**（违反 §5.2 铁律）。

### 5.3 纯文本兜底

除卡片外同时给出 `text`（`📝 标题\n摘要\n\n回复「全文 XXXXXXXX」查看完整内容`）—— 卡片发送失败时降级为文本，**保证有卡片也没卡片都能送达**。

---

## 六、双副本 `_taskDeliver` 同步（最高危改动点）

`qq-bot-api` 与 `qq-bot-scheduler` **不互相 require** ⇒ `_taskDeliver` 存在**两份独立副本**，改一份必须同步另一份。

**签名扩展**：`_taskDeliver(sendText, sendMedia, it, sendCard)`

```js
const card = (it && it.card) || null
if (card && card.markdown && sendCard) {
  try { await sendCard(card) } catch (e) {
    const em = (e && e.message) || String(e)
    if (!text) return { ok: false, err: 'card: ' + em }
    try { await sendText(text); return { ok: true, err: '' } }
    catch (e2) { return { ok: false, err: 'card: ' + em + ' / text: ' + ((e2 && e2.message) || String(e2)) } }
  }
  // 卡片已送达 ⇒ 本次投递即成功；媒体失败只记告警，绝不改写为失败
  if (media && media.url) {
    try { await sendMedia(media.url, media.fileType || 1, '') }
    catch (e) { return { ok: true, err: 'media: ' + ((e && e.message) || String(e)) } }
  }
  return { ok: true, err: '' }
}
```

**关键设计**：

1. **`sendCard` 缺省 ⇒ 整段跳过**，行为与改造前**逐字等价**（部署顺序无关）。
2. **卡片成功 + 媒体失败 = 投递成功**（只降级为告警）—— 内容主体已送达，不因附件失败而把整条记为失败（否则会触发重试 ⇒ 群内重复刷卡片）。
3. **卡片失败 → 文本兜底**；两者都失败才算失败。

**scheduler 侧中继**：`cards{}` 按 targetId 收集后合入 `item`：

```js
if (it.card && it.card.markdown) cards[tid] = it.card
const item = { text: texts[gid] || '', media: medias[gid] || null, card: cards[gid] || null }
```

两处 `_taskDeliver` 调用点各追加第 4 参：`(card) => groupSender(gid, { markdown: card.markdown, keyboard: card.keyboard || null })`。

**🔑 契约锁定**：用**同一张用例表**在 vm 里对两份副本真跑比对（`scripts/verify-content-push.js` C2），而不是靠注释提醒。

---

## 七、群内「阅读全文」回流

### 7.1 按钮 → 命令

按钮 `action.type=2`（指令按钮），点击即把 `data` 作为用户消息发回机器人 ⇒ 消息文本 `全文 <shortId> [页码]`。

**必须登记进 `_KNOWN_CMD_SLOTS`**（已加 `'全文'`）—— 否则被判为**死按钮**（按钮存在但 `data` 未命中任何已登记命令 ⇒ 点了毫无反应且不报错）。

### 7.2 路由位置：`dispatchModuleCommand()` **最前**

```js
{ // ── 0.00 📝 内容发布「阅读全文」──
  const pr = t.split(/\s+/)
  if (pr[0] === '全文' || pr[0] === 'read') {
    const r = await _postReadFull(pr[1], pr[2], ctx)
    if (r) return r
  }
}
```

**为什么必须最前**：它是最短的「纯数据」指令，若排在菜单/模块分支之后，会被关键词/近似命令匹配误命中。

### 7.3 分段与幂等

```js
POST_READ_CHUNK = 900   // 单条正文切片长度
_postChunks(body, size) // 优先按段落聚合；单段本身超长再硬切
```

- 页码 `min(max(1, page), chunks.length)` clamped；
- 页脚：`第 N/M 段`，非末段提示 `回复「全文 XXXXXXXX N+1」看下一段`，末段标 `（已读完）`；
- `readCount` 自增 + `lastReadAt`，**失败仅 warn 不阻断阅读**；
- 查重按 **`botAppId + shortId` 双条件 + `orderBy('createdAt','desc') + limit(1)`**（`limit` 不带 `orderBy` ＝非确定性）；
- **找不到时如实说明**：`🔍 没找到这条内容\n\n可能已被删除，或链接来自其他机器人。`（绝不猜、绝不伪造）。

---

## 八、守卫与回归

| 守卫 | 结果 |
|---|---|
| `node --check` × 3 云函数 | ✅ 全过 |
| `scripts/verify-content-push.js` | ✅ **51 条断言 / 失败 0**（新增 8 个卡片场景用例 + D6d/D6e） |
| 全量 `verify-*.js` | ✅ **PASS 26 / FAIL 0** |
| `verify-slices-split`（分包 23 个） | ✅ |
| `verify-orphan-pages` | ✅ 新页非孤儿（订阅页入口 → `goPublish()` → 注册路由 三方对齐） |
| `require-path-check` / `wxml-check` / `wxss-check` / `appwxss-orphans` | ✅ |
| `prepublish-check` | ✅ 无阻塞项（主包 **1.176 MB / 2 MB = 58.8%**，总计 3.161 MB / 20 MB） |
| 行尾 | ✅ 改动的 9 个文件 CR 计数全为 0（miniprogram 全 LF） |

### 8.1 `verify-content-push.js` 新增用例（卡片路径）

| 场景 | 期望 |
|---|---|
| 卡片成功 + 无媒体 | ok |
| 卡片成功 + 媒体成功 | ok |
| **卡片成功 + 媒体失败** | **ok**（仅告警） |
| 卡片失败 → 文本成功 | ok |
| 卡片失败 → 文本也失败 | fail |
| 有 card 但 markdown 缺失 | 不进卡片分支（走原文本/媒体路径） |
| **有 card 但调用点未传 sendCard** | 行为与改造前等价 |

---

## 九、工程约定与坑位清单

| # | 坑 | 对策 |
|---|---|---|
| 1 | 双副本 `_taskDeliver` 不同步 | 同一用例表 vm 真跑比对（C2）；注释标注「改动必须同步」 |
| 2 | `_taskSourceOf` 漏加 `post` 读归一 | 会落回 `text` 分支拿到空 content ⇒ 静默发空消息。**写/读三层必须同口径** |
| 3 | `file_type=4` 兜底 | **禁用**。取不到内嵌能力就返回 0 + 卡片给链接 |
| 4 | markdown 图片缺尺寸 | `_postResolveUrl` + `coverW/coverH` 真读，三者齐备才渲染 |
| 5 | 临时链接落库 | 库里只存 `fileId`，构建时现取（`_postResolveUrl`） |
| 6 | 按钮 `data` 未登记 | `_KNOWN_CMD_SLOTS` 加 `'全文'` ⇒ 否则死按钮 |
| 7 | 「全文」路由排在菜单后 | 放 `dispatchModuleCommand` **最前** 0.00 分支 |
| 8 | `limit(N)` 无 `orderBy` | 全部查询带 `orderBy` |
| 9 | `where({x}).update()` 命中 0 条不报错 | `handlePostSave` 更新后**回读确认** |
| 10 | 新建 `shortId` 撞号 | 生成后查重，最多试 5 次 |
| 11 | 卡片成功但媒体失败被记为失败 | 会触发重试 ⇒ 群内重复刷卡片。**记为成功 + warn** |
| 12 | scheduler 未重传 | `_taskBuildContent` 的 `add()` 同时给 `groupId` 与 `targetId` ⇒ 新旧 scheduler 都能取到正文（部署顺序防御） |

---

## 十、部署与验证（「部署成功 ≠ 可服务」）

```bash
# 逐个重传（改完必重传）
tcb fn deploy qq-bot-api       --force
tcb fn deploy qq-bot-scheduler --force
tcb fn deploy qq-bot-webhook   --force

# 判据：下载线上码逐字节 cmp 一致（不是 ok:true）
tcb fn code download qq-bot-api ./_live/qq-bot-api && diff -r ...
```

**注意**：`.gitignore` **管不了「上不上传」** —— 部署包来自磁盘目录遍历，函数目录内**一切文件**都随包上传（含 `.bak*` / `*副本*`）。备份统一放 `cloudfunctions/_deploy_backup/<函数名>-<日期>/`（见 `README.md` §4.1）。

---

## 十一、验收对照（四项原始需求）

| 原始需求 | 实现 | 验证点 |
|---|---|---|
| **发送内容后可点击展开阅读全文** | 摘要卡片 + `📖 阅读全文` 键盘按钮 → `全文 <shortId>` → `_postReadFull()` 补发全文（分段） | 点按钮后在群内看到全文；超长时显示 `第 N/M 段` |
| **支持音乐内嵌播放** | `file_type=3` + `msg_type=7` 富媒体；扩展名/体积/时长三重校验 | 群内音乐条可直接播放，非「下载卡」 |
| **向订阅者推送视频/音频/图片** | `media.type ∈ {image,video,audio}`；图片 `1`、mp4 `2`、语音 `3`，其余诚实降级 | 三类各发一次，图文卡片与附件均到位 |
| **提供定时发送能力** | `source.type='post'` 接入既有 `scheduled_tasks`；立即推送 = `enabled:false` 载体 + `task/run` | 定时到点自动发出，日志/重试/开关复用既有面板 |

---

## 十二、相关文件

| 文件 | 改动 |
|---|---|
| `cloudfunctions/qq-bot-api/index.js` | `COL_POSTS` 集合；`post/*` 四条路由与 handler；`POST_*` 常量；`_normPostMedia` / `_postResolveUrl` / `_postMediaFileType` / `_newPostShortId` / `_fmtPostDur` / `_normPost`；`_taskBuildPost`；`_taskBuildContent` post 分支；`_taskDeliver` card 分支；`TASK_SRC_TYPES` / `_normTaskSource` / `_taskSourceOf` 扩 post；`handleTaskCreate` 支持 `enabled:false` |
| `cloudfunctions/qq-bot-scheduler/index.js` | `_taskDeliver` 第 4 参 `sendCard` + card 分支；`cards{}` 中继；两处调用点补参 |
| `cloudfunctions/qq-bot-webhook/index.js` | `COL_POSTS`；`POST_READ_CHUNK` / `_postChunks` / `_postReadFull`；`_KNOWN_CMD_SLOTS` 加 `'全文'`；`dispatchModuleCommand` 最前 0.00 分支 |
| `miniprogram/pages/publish/index/*`（**新增 4 文件**） | js/wxml/json/wxss 三态页面 |
| `miniprogram/pages/subscribe/index/index.wxml` + `.js` | 内容发布台入口卡片 + `goPublish()` |
| `miniprogram/utils/api.js` | `post` 命名空间（4 条） |
| `miniprogram/utils/slices-manifest.js` | `publish` 插片（`requiresBot:true`） |
| `miniprogram/app.json` | 分包 `pages/publish`（第 23 个）+ `preloadRule` 补 `publish` |
| `scripts/verify-content-push.js` | 用例表 +8、断言 49→51 |

---

## 十三、后续可选项（未做，留作评估）

1. **定时推送列表在发布台内可见**：当前推送载体落在「定时任务/订阅中心」的既有列表，发布台只负责创建；如需在发布台内管理，可读 `task/list` 按 `source.type==='post'` 过滤（**不新增集合**）。
2. **草稿态完整化**：`status='draft'` 已可存，但列表未做草稿/已发布分栏。
3. **正文富文本**：当前正文为纯文本 + Markdown 子集（`_subMdSafe` 转义），未支持内嵌多图。
4. **阅读统计可视化**：`readCount` / `lastReadAt` 已落库，尚未在小程序侧展示。
