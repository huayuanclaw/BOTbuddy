# 每日早报订阅功能 · 优化方案

> 生成时间：2026-09-24 14:31（北京时间）
> 审查范围：`miniprogram/pages/subscribe/daily/`（页面）+ `miniprogram/pages/subscribe/utils/constants.js`（常量）+ `qq-bot-api` 早报模块（生成/发送/调度）+ `qq-bot-webhook` 指令层 + `qq-bot-scheduler` 触发层
> 方法：四层代码通读 + 线上库/日志取证（**未修改任何线上代码**）

---

## 0. 结论速览

| # | 事项 | 结论 | 优先级 |
|---|---|---|---|
| 1 | 用户诉求「菜单选功能项 + 设时间 + 定时自动发送」 | **功能主体已实现**，无需从零开发 | — |
| 2 | 截图报错「请求的资源不存在(用户/群已注销)」 | **私聊场景误用群接口**导致，已定位到行，属 P0 真实故障 | **P0** |
| 3 | 为何代码里已写的「私聊拦截」没生效 | 指令在拦截点**之前**就 `return` 了 | **P0** |
| 4 | `daily_report2` 忽略调用方传入的 `botAppId` | 多机器人下串号隐患（点歌模块已修同类问题，此处漏了） | **P0** |
| 5 | 模块勾选/改时间「每点一次存一次」 | 高频打云函数，需防抖 | P1 |
| 6 | 调度器串行生成早报 | 配置规模上去后必然超时（15s 上限） | P1 |
| 7 | 配置集合有 3 条测试残留、日志集合无清理 | 数据卫生 | P2 |

**一句话根因**：`qq-bot-webhook/index.js:1331` 处理「每日早报」指令时，**没有判断当前是群聊还是私聊**，把私聊场景下代表「用户 openid」的 `ctx.targetId` 当成群号，调用群消息接口 `/v2/groups/{openid}/messages` → QQ 侧找不到该群 → 回「请求的资源不存在(用户/群已注销)」。

---

## 1. 现状还原：这个功能已经做到了什么

### 1.1 能力矩阵（均已落地）

| 能力 | 现状 | 入口 | 代码位置 |
|---|---|---|---|
| 选内容模块 | ✅ 28 个模块磁贴，按分类筛选（全部/基础/资讯/人文/娱乐/工具/生活/花卉） | 小程序 | `daily/index.wxml:60-83`、`constants.js:4-33` |
| 选发送时间 | ✅ 每时段独立 `picker mode="time"` | 小程序 | `daily/index.wxml:102-111` |
| 多时段订阅 | ✅ 时段 chip 增删 + 单个启停；预置「早安版/午间版/晚安版/自定义」 | 小程序 | `daily/index.wxml:25-58`、`constants.js:51-60` |
| 模板风格 | ✅ 7 种（简约/卡片/文艺/科技/商务/可爱/极简） | 小程序 | `constants.js:36-44` |
| 天气城市 | ✅ 14 城 | 小程序 | `constants.js:47` |
| 实时预览 | ✅ 调 `daily_report2/generate` 真生成 | 小程序 | `daily/index.js:687-720` |
| 手动发送 | ✅ 「🚀 立即发送」 | 小程序 | `daily/index.js:765-799` |
| 群内触发 | ⚠️ 指令「每日早报」存在，但**私聊会崩**（见 §2） | QQ 群 | `webhook/index.js:1330-1346` |
| 自动发送 | ✅ 三通道（云端调度器 / 页面轮询 / 手动） | — | 见 §6 |
| 发送记录 | ✅ 最近 10 条，标「自动/手动」 | 小程序 | `daily/index.js:506-522` |
| 倒计时 | ✅ 到下次推送的秒级倒计时 | 小程序 | `daily/index.js:314-349` |

> **重要**：用户提出的三项诉求（菜单选功能项、设置时间、到时自动发送）**在现有代码中已经全部实现**。真正的问题不是「没做」，而是**私聊入口崩了**（截图）+ **交互细节待优化**。

### 1.2 四层链路

```
┌─ 小程序（配置面）─────────────────────────────────────────────┐
│  daily/index.js  ── API.dailyReport.{getConfig,saveConfig,    │
│                     generate,send,logs,autoCheck}  ─┐          │
└─────────────────────────────────────────────────────┼──────────┘
                                                      │ ①带 token
┌─ QQ 群（指令面）───────────────────────────────────┐ │
│  用户发「每日早报」                                 │ │
│  webhook/index.js:1331 _dispatchCommand           │ │
│    └─ _callBotApi('daily_report2/send',{…}) ──────┼─┘ ②带 botAppId
└───────────────────────────────────────────────────┼───────────┘
                                                    ▼
┌─ qq-bot-api（业务面）──────────────────────────────────────────┐
│  路由 index.js:13216-13222                                    │
│  handleDailyReportGetConfig / SaveConfig / Generate / Send /  │
│  Logs / RunScheduled / AutoCheck                              │
│  _dailyBuild() → _dailyModules() → _dailyRender()             │
│  _dailyBotClient(appId) → client.sendGroupMessage(groupId)    │
└───────────────────────────────────────────────────────────────┘
                                                    ▲
┌─ qq-bot-scheduler（触发面）────────────────────────┼───────────┐
│  scheduler/index.js:546-553  periodicDriver 时     │           │
│  → cloud.callFunction('qq-bot-api',               │           │
│      {action:'daily_report2/run_scheduled'}) ─────┘           │
└───────────────────────────────────────────────────────────────┘
```

### 1.3 数据结构现状（线上实测）

**集合 `dailyReportConfigs2`**（共 6 条）

| 关键字段 | 含义 | 示例（测试群） |
|---|---|---|
| `botAppId` | 归属机器人 | `1903406947` |
| `groupId` | 目标群 openid | `B39894C15EA4E4267C105A20DDA42F29` |
| `groupName` | 群名（展示用） | `QQ机器人测试群` |
| `enabled` | 总开关 | `true` |
| `periods[]` | **多时段配置**（真值来源） | 3 个：morning 09:00 ✅ / noon 12:00 ✅ / evening 22:00 ✖ |
| `periods[].modules[]` | 该时段选中的模块 key | `["date","greeting","weather",…]` |
| `periods[].template` | 模板风格 | `cute` |
| `periods[].city` / `customText` | 城市 / 自定义文案 | `上海` / `早安各位` |
| `lastSent` | **按时段去重标记** | `{morning:"2026-09-24", noon:"2026-09-24"}` |
| `lastSentAt` | 最近发送时间 | Date |

**集合 `dailyReportLogs2`**：`{botAppId, groupId, groupName, text, modules, template, periodKey, periodName, trigger('manual'|'schedule'), source, sentAt, _createTime}`

**常量**（`miniprogram/pages/subscribe/utils/constants.js`，与云端 `DAILY_PERIOD_PRESETS` 手工保持一致）
- `DAILY_MODULES` 28 项 · `DAILY_TEMPLATES` 7 项 · `DAILY_CITIES` 14 项 · `DAILY_PERIOD_PRESETS` 4 个

> ⚠️ **双份常量漂移风险**：前端 `constants.js:51-60` 与后端 `qq-bot-api/index.js:14647-14656` 各存一份时段预设，靠注释「保持一致」维系人力同步。改一处忘另一处会导致「预览与实发不一致」。

---

## 2. 截图故障：根因与证据

### 2.1 现象

用户在 QQ 里点「⏰ 定时订阅」菜单 → 点「每日早报」按钮，机器人回复：

```
⚠️ 自动生成早报失败：发送失败：请求的资源不存在(用户/群已注销)
可进入小程序「每日早报」页手动发送或检查配置。
```

### 2.2 证据链（5 条，全部来自线上）

| # | 证据 | 来源 | 说明 |
|---|---|---|---|
| 1 | 该文案唯一写入点 | `webhook/index.js:1341` | 说明是**群/私聊指令路径**，不是调度器 |
| 2 | 今天 14:00:49 与 14:00:57 两条 `type=C2C_MESSAGE_CREATE content="每日早报"`，`botAppId=1903406947` | `bot_logs` | **触发现场是私聊（C2C），不是群** |
| 3 | `ctx.targetId` 在 c2c 场景 = `d.user_openid` | `webhook/index.js:4974` | 即私聊时 `targetId` 是**用户 openid** |
| 4 | 目标群 `B39894C15EA4E4267C105A20DDA42F29` 在 `groups` 里 `alive: true` | `groups` 集合 | **群根本没注销**，报错文案具有误导性 |
| 5 | 该群配置 `dailyReportConfigs2` 存在且 `enabled:true`、`botAppId=1903406947` | `dailyReportConfigs2` | 配置本身完全正常 |

### 2.3 根因（缺陷 A）：私聊场景误用群接口

`cloudfunctions/qq-bot-webhook/index.js:1330-1346`

```javascript
  // ── 每日早报：走 qq-bot-api daily_report2 自动生成并发送，不再返回静态模板 ──
  if (cmd === '早报' || cmd === '每日早报') {
    try {
      const r = await _callBotApi('daily_report2/send', {
        botAppId: ctx.botAppId || '',
        groupId: ctx.targetId || '',        // ← 🚨 私聊时这里是「用户 openid」
        groupName: ctx.groupName || ''
      })
```

传到 `qq-bot-api/index.js:14827`：

```javascript
      await client.sendGroupMessage(groupId, { content: built.text })
      //   ↑ 无条件走「群消息接口」/v2/groups/{oid}/messages
```

**私聊时把一个用户 openid 当群号发给群消息接口** → QQ 侧查无此群 → 返回「请求的资源不存在(用户/群已注销)」。文案里的「用户/群已注销」是 QQ 的原始错误串，**不代表群真的没了**（证据 4 已证伪）。

### 2.4 为什么代码里「已经写好的拦截」没生效

`group_tools.js:65-80` 定义了私聊拦截名单，**里面已经包含 `'早报'` 和 `'每日早报'`**：

```javascript
  // 只能在群里用的指令（C2C 私聊触发时给提示，避免用 openid 当 groupId 写脏数据）
  const GROUP_ONLY = new Set([
    …
    '标签', '成员标签', '群日程', '群日历', '添加日程', '群任务', '定时任务', '早报', '每日早报',
```

拦截执行点在 `group_tools.js:2045`：

```javascript
    if (ctx && ctx.scene && ctx.scene !== 'group' && GROUP_ONLY.has(cmd)) {
```

**但它永远轮不到执行**——因为调度顺序是：

```
_dispatchCommand（webhook/index.js）
   ├─ 1331  if (cmd === '早报' || cmd === '每日早报') { … return }   ← ✅ 在这里就 return 了
   ├─ 1351  _KNOWN_CMD_SLOTS 模板查找
   └─ …
        └─ dispatchModuleCommand（group_tools.js）            ← ❌ 永远走不到
             └─ 2045  GROUP_ONLY 拦截
```

> **这个模式值得记住**：`GROUP_ONLY` 这种「集中在 dispatch 层做场景守卫」的设计，**只要有任何一条指令在更靠前的分支里提前 `return`，它就会静默失效**——不会报错、不会告警，只在被私聊触发时暴露。

### 2.5 附带缺陷 B：`daily_report2` 忽略调用方传入的 `botAppId`

`qq-bot-api/index.js:7349`

```javascript
async function _activeBotAppId(event) {
  const scope = await _resolveActiveBot(event)     // → _mybotUser(event)
  if (scope.bot && scope.bot.appId) return scope.bot.appId
  return (process.env.QQ_APP_ID || '').trim()      // ← 回退系统机器人
}
```

而 `_mybotUser`（`index.js:7277`）第一行就是：

```javascript
async function _mybotUser(event) {
  const token = event.token || ''
  if (!token) return null            // ← 群指令路径没有 token，必然 null
  …
}
```

**后果**：群指令路径（event 无 token）下，`_activeBotAppId` 恒定回退到「系统机器人」，**完全忽略 webhook 已经传进来的 `event.botAppId`**。

| 路径 | 是否传 botAppId | `_activeBotAppId` 结果 | 是否正确 |
|---|---|---|---|
| 小程序 | ❌ 不传（但带 token） | 按 token 解析用户活跃 bot | ✅ |
| QQ 群指令 | ✅ 传了 | **被忽略**，回退系统机器人 | ❌ |
| 调度器 | ❌ 不传 | 不调用该函数（自己遍历 `cfg.botAppId`） | ✅ |

**本次为什么没爆串号**：`user_bots` 显示系统机器人恰好就是 `1903406947`，与测试群归属一致，**碰巧正确**。一旦用户切换活跃机器人、或系统机器人与目标群归属不同（`user_bots` 里另有 `1905499045`、`1903407841` 等多台），就会**用 A 机器人的凭证发 B 机器人的群** → 同样报「群已注销」。

> 与点歌模块完全同源的问题。上一轮已为点歌加了 `_songScope`（`index.js:12310`）修掉，**但 `daily_report2` 整个模块没跟着改** —— 说明当时的修复是「按功能点补丁」，没有做**同类问题全模块扫**。这是本轮最重要的方法论教训（见 §9）。

---

## 3. 需要修改的逻辑（含可直接落地的代码）

### 3.1 【P0-1】私聊场景守卫（修截图故障）

**文件**：`cloudfunctions/qq-bot-webhook/index.js`，第 1330-1346 行

```javascript
  // ── 每日早报：走 qq-bot-api daily_report2 自动生成并发送，不再返回静态模板 ──
  if (cmd === '早报' || cmd === '每日早报') {
    // 🚨 场景守卫（必须写在这里，不能只依赖 group_tools 的 GROUP_ONLY）：
    // 「每日早报」是「本群」维度功能——配置按 groupId 存、发送走群消息接口。
    // C2C 私聊时 ctx.targetId 是「用户 openid」，直接透传会被当群号调用
    // /v2/groups/{openid}/messages → QQ 回「请求的资源不存在(用户/群已注销)」。
    // 注：group_tools.js:65 的 GROUP_ONLY 虽已含 '早报'/'每日早报'，但本分支在
    // 它之前 return，那个拦截永远执行不到，因此必须就地判断 ctx.scene。
    if (ctx.scene !== 'group') {
      return { content: '⚠️ **「每日早报」是群内功能**\n\n' +
        '• 想立刻发一次：在本群内发送「每日早报」\n' +
        '• 想设定自动推送：进入小程序「每日早报」页，可选多个时段与内容模块' }
    }
    try {
      const r = await _callBotApi('daily_report2/send', {
        botAppId: ctx.botAppId || '',
        groupId: ctx.targetId || '',
        groupName: ctx.groupName || ''
      })
      if (r && r.ok) {
        return { content: (r.data && r.data.text) || '✅ 每日早报已生成并发送' }
      }
      return '⚠️ 自动生成早报失败：' + (r && r.message || '服务暂时不可用') + '\n\n可进入小程序「每日早报」页手动发送或检查配置。'
    } catch (e) {
      _log('error', '每日早报生成失败: ' + (e && e.message || e))
      return '⚠️ 自动生成早报失败，请稍后重试。'
    }
  }
```

**同时建议**：给 `daily_report2/send` 加一道**服务端兜底校验**（不依赖调用方是否守规矩）——

**文件**：`cloudfunctions/qq-bot-api/index.js`，`handleDailyReportSend`（14811）

```javascript
async function handleDailyReportSend(event) {
  try {
    const appId = await _dailyScope(event)
    const groupId = event.groupId || ''
    if (!groupId) return fail('缺少 groupId', 400)
    // 🚨 服务端兜底：groupId 必须是「该机器人名下、alive 的群」，否则拒绝。
    // 防止把 C2C 用户 openid 误当群号调用群发送接口（QQ 会回「用户/群已注销」）。
    const grp = await db.collection('groups')
      .where({ botAppId: appId, group_openid: groupId }).limit(1).get().catch(() => ({ data: [] }))
    const g = (grp.data && grp.data[0]) || null
    if (!g) return fail('该群不在本机器人名下，无法发送（请确认已在群内添加机器人）', 404)
    if (g.alive === false) return fail('机器人已不在该群，无法发送', 410)
    …
```

> 这条是**防御性**的：即使将来又有新的调用方忘了判场景，服务端也不会把 openid 当群号发出去。

### 3.2 【P0-2】`daily_report2` 全模块改用「显式 botAppId 优先」

**文件**：`cloudfunctions/qq-bot-api/index.js`，紧邻 `_songScope`（12310）新增：

```javascript
// 早报模块的机器人归属解析（与 _songScope 同款口径）：
//  - 群指令路径：webhook 已在 event 显式传入 botAppId → 必须优先采用。
//    该路径无 token，若走 _activeBotAppId 会因 _mybotUser 返回 null 而回退「系统机器人」，
//    导致用错机器人凭证去发别的 bot 的群 → QQ 报「请求的资源不存在(用户/群已注销)」。
//  - 小程序路径：前端不传 botAppId → 回退 _activeBotAppId（有 token，按用户当前活跃 bot 解析）。
async function _dailyScope(event) {
  const explicit = String((event && event.botAppId) || '').trim()
  if (explicit) return explicit
  return await _activeBotAppId(event)
}
```

**替换 5 处** `const appId = await _activeBotAppId(event)` → `const appId = await _dailyScope(event)`：

| 函数 | 行号 | 路径 |
|---|---|---|
| `handleDailyReportGetConfig` | 14732 | 小程序读配置 |
| `handleDailyReportSaveConfig` | 14751 | 小程序存配置 |
| `handleDailyReportGenerate` | 14790 | 预览 |
| `handleDailyReportSend` | 14813 | **群指令 + 手动发送（本次故障点）** |
| `handleDailyReportAutoCheck` | 14917 | 页面轮询 |
| `handleDailyReportLogs` | 14846 | 发送记录（建议一并改） |

**不动的**：`handleDailyReportRunScheduled`（14858）—— 它自己不解析 appId，而是遍历 DB 里每条配置的 `cfg.botAppId`，**现状正确**。

### 3.3 【P1-1】菜单按钮化：加「订阅套餐」一键按钮

**文件**：`miniprogram/pages/subscribe/utils/constants.js` 新增：

```javascript
// 订阅套餐：一键勾选常用模块组合（用户不必逐个点 28 个磁贴）
// key 与 DAILY_MODULES 一一对应；仅在本地做勾选动作，不引入新的后端字段。
const DAILY_BUNDLES = [
  { key: 'essential', icon: '⭐', label: '精华',  modules: ['date', 'greeting', 'weather', 'quote'] },
  { key: 'news',      icon: '📰', label: '资讯',  modules: ['date', 'news', 'history', 'trivia'] },
  { key: 'life',      icon: '🏡', label: '生活',  modules: ['date', 'weather', 'recipe', 'tips', 'health', 'festival'] },
  { key: 'flower',    icon: '🌸', label: '花卉',  modules: ['date', 'flower', 'plantcare', 'quote'] },
  { key: 'fun',       icon: '🎲', label: '轻松',  modules: ['date', 'joke', 'riddle', 'lucky', 'movie'] }
]
const CONSTANTS = { DAILY_MODULES, DAILY_TEMPLATES, DAILY_CITIES, DAILY_PERIOD_PRESETS, DAILY_BUNDLES }
```

**文件**：`miniprogram/pages/subscribe/daily/index.js`

```javascript
  // data 增加
  //   bundles: CONSTANTS.DAILY_BUNDLES || [],

  // 一键套用套餐（替换当前时段的模块勾选；不叠加，避免越点越多）
  applyBundle(e) {
    const key = e.currentTarget.dataset.key
    const bundle = (CONSTANTS.DAILY_BUNDLES || []).find(b => b.key === key)
    if (!bundle) return
    const set = bundle.modules
    const modules = this.data.modules.map(m => ({ ...m, checked: set.indexOf(m.key) >= 0 }))
    const idx = this.data.periodIndex
    const periods = this.data.periods.slice()
    if (periods[idx]) periods[idx] = Object.assign({}, periods[idx], { modules: set.slice() })
    this.setData({ modules, periods })
    this._syncGroups()
    this.refreshPreview(true)
    this._scheduleSave()                    // 见 §3.4 防抖
    wx.showToast({ title: '已套用「' + bundle.label + '」', icon: 'none' })
  },
```

**文件**：`index.wxml`，插在「内容模块」卡片 `section-header` 之后：

```xml
    <!-- 订阅套餐：一键勾选常用组合 -->
    <view class="bundle-row">
      <text class="bundle-title">快捷套餐</text>
      <view class="bundle-chips">
        <text class="bundle-chip" wx:for="{{bundles}}" wx:key="key" wx:for-item="b"
              data-key="{{b.key}}" bindtap="applyBundle">{{b.icon}} {{b.label}}</text>
      </view>
    </view>
```

### 3.4 【P1-2】保存防抖（消除「每点一次打一次云函数」）

**现状**：`toggleModule`（641）与 `onTimeChange`（660）都是**立即** `this.saveConfig(true)`。连点 20 个模块 = 20 次云函数调用；time picker 每次变化也打一次。

**修复**（`daily/index.js`）：

```javascript
  onLoad() { …
    this._saveTimer = null                     // 新增
  },

  // 高频操作（勾选模块、改时间）用防抖保存：800ms 内的连续操作只落库一次
  _scheduleSave() {
    if (this._saveTimer) clearTimeout(this._saveTimer)
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null
      this.saveConfig(true)
    }, 800)
  },

  // 页面隐藏/卸载时立即冲刷未落库的改动，避免丢配置
  _flushSave() {
    if (this._saveTimer) {
      clearTimeout(this._saveTimer)
      this._saveTimer = null
      this.saveConfig(true)
    }
  },

  onHide()  { this._stopAuto(); this._stopCountdown(); this._flushSave() },
  onUnload(){ this._stopAuto(); this._stopCountdown(); this._flushSave() },
```

然后把 `toggleModule` / `onTimeChange` / `togglePeriodEnabled` / `addPeriod` / `deletePeriod` / `applyPreset` 里的 `this.saveConfig(true)` 换成 `this._scheduleSave()`。

> `toggleEnabled`（总开关）保留立即保存 —— 它是低频、且用户对「关掉」有即时预期。

### 3.5 【P1-3】调度器串行生成 → 超时风险

**现状**（`qq-bot-api/index.js:14858-14908`）：`run_scheduled` 用 `limit(300)` 拉全部启用配置，**双层 for 循环串行**，每个到期时段都调 `_dailyBuild()`。而 `_dailyBuild` → `_dailyModules` 会发起**天气 + 新闻的实时 HTTP 请求**。

**风险测算**：云函数超时 **15s**（实测配置）。20 个群 × 3 时段 = 60 次「HTTP + 渲染」串行 → **必然超时**，且超时后本批次的 `lastSent` 未写入 → 下一分钟**重跑再超时**，形成死循环。

**当前未暴露**：线上只有 6 条配置、其中 3 条 `enabled:false`。

**建议改法**（按性价比排序）：

1. **加总时长预算**：进入循环前记录 `t0`，每轮检查 `Date.now() - t0 > 10000` 则 `break` 并返回 `{partial:true}`，已发的正常记账、剩余留待下一分钟。**最小改动、最高收益。**
2. **天气/新闻结果在单次执行内缓存**（同一 `city` 只取一次），避免 N 个群重复请求同一城市。
3. 中期：把「生成」与「发送」拆开，生成结果暂存后再批量发送。

### 3.6 【P2】数据与体验细节

| 项 | 现状 | 建议 |
|---|---|---|
| `handleDailyReportSend` 的默认配置兜底 | 14417：查不到配置就用 `_dailyDefaultCfg` **静默发送** | 改为 `fail('该群尚未配置早报，请先在小程序保存', 404)` —— 群指令路径不该凭空用默认配置发一条进群 |
| `_dailyBotClient` 回退链 | 末尾无条件回退系统机器人 | 机器人不存在时应返回 `null` 并 fail，而非静默用系统 bot |
| 测试残留配置 | `SMOKE_DAILY_21314`、`REAL_USER_GROUP_XYZ`、`__probe__` 三条 | 清理（前两条 `enabled:false`，`__probe__` 有 `disabledReason` 说明） |
| `dailyReportLogs2` 无清理 | 每次发送写入，无 TTL | 参考 `song_search_cache` 思路加定期清理（如保留 90 天） |
| 前后端常量双份 | `constants.js` 与 `index.js:14647` 手工同步 | 中期由云端提供 `daily_report2/meta` 返回模块/模板清单，前端不再硬编码 |

---

## 4. 交互设计

### 4.1 小程序端（现状 + 目标）

```
每日早报定制                                    [总开关 ●]
─────────────────────────────────────────────────────
目标群          [QQ机器人测试群 (12人)          ▼]
─────────────────────────────────────────────────────
推送时段（多时段）                        3 个时段
[🌅 早安版 ● 09:00 ✕] [☀️ 午间版 ● 12:00 ✕] [🌙 晚安版 ✕]
＋ 添加时段
↺ 套用「早安版」预设内容
当前编辑：🌅 早安版 · 09:00 · 已开启
─────────────────────────────────────────────────────
内容模块                              已选 23 个
快捷套餐  [⭐ 精华] [📰 资讯] [🏡 生活] [🌸 花卉] [🎲 轻松]   ← 🆕 P1-1
分类：[全部] [基础] [资讯] [人文] [娱乐] [工具] [生活] [花卉]
  📅 日期农历 ✓   🌞 早安问候 ✓   🌤️ 天气 ✓   💬 每日一言 ✓ …
─────────────────────────────────────────────────────
模板风格 / 推送时间 / 自动发送状态 / 天气城市 / 自定义内容
早报预览（早安版）                            🔄 刷新
[👁️ 预览]  [💾 保存配置]
手动发送 → [🚀 立即发送]
发送记录：（自动/手动 · 时段 · 时间）
```

**关键交互原则**：
- 「快捷套餐」是**替换式**（不是叠加），避免用户越点越多；点击后磁贴即时反映，且可继续手动微调。
- 勾选/改时间走**防抖保存**（800ms），页面退出时冲刷，用户不会感知到「保存中」。
- 每个时段是独立的配置单元：切 chip 即切换编辑目标（`_loadPeriodIntoEditor`），顶部「当前编辑」行明确提示正在改哪个。

### 4.2 QQ 群端（建议新增）

现状：群菜单只有「定时任务」（只读查看）。

建议把「定时订阅」从**只读**升级为**可配置**：

```
用户：菜单 定时订阅
机器人：⏰ 定时订阅 — 自动化推送
        • 定时任务 — 查看本群已配置的定时群发任务
        • 每日早报 — 立即发一次 / 查看与配置订阅
        • 订阅中心 / 群日历
        [📋 查看当前订阅] [🚀 立即发一次] [🕗 改时间] [🧩 选内容] [💾 保存]
```

| 按钮 | 回包指令 | 行为 |
|---|---|---|
| 📋 查看当前订阅 | `订阅` | 读 `dailyReportConfigs2`，回「本群订阅：早安版 09:00（23 个模块）；午间版 12:00（8 个）」 |
| 🚀 立即发一次 | `每日早报` | 走现有 `daily_report2/send`（**修好场景守卫后**） |
| 🕗 改时间 | `订阅 时间 09:00` | 改当前选中时段的时间 |
| 🧩 选内容 | `订阅 内容` | 回模块多选卡片（按分类分页） |
| 💾 保存 | `订阅 保存` | 落库 |

> ⚠️ **待你确认**：这条链路会新增 4~5 个群指令与对应键盘，属于**新增功能**（当前群内只能查看、不能配置）。若你希望「配置只在小程序做」，则本项不做，只需修 §3.1 + §3.2。

---

## 5. 数据结构（变更清单）

### 5.1 不新增集合

复用 `dailyReportConfigs2`，符合「配置类集合用固定维度单文档」的既有约定。

### 5.2 无破坏性字段变更

本轮所有改动**不改变现有字段语义**，线上已有 6 条配置无需迁移。可选新增：

| 集合 | 新增字段 | 用途 | 兼容性 |
|---|---|---|---|
| `dailyReportConfigs2` | `periods[].bundleKey`（可选） | 记录该时段套用过哪个套餐，用于 UI 回显 | 可空，`_validatePeriod` 会忽略未知字段 |
| `dailyReportLogs2` | `expireAt`（可选） | 便于将来做 TTL 清理 | 新写入才有，旧记录为 undefined |

### 5.3 新命令库登记（若做 §4.2）

需**三处同步**（项目约定，漏一处即「改了但线上不生效」）：
1. `cloudfunctions/qq-bot-api/command_defs.js`
2. `cloudfunctions/qq-bot-api/command_catalog.js`
3. `cloudfunctions/qq-bot-api/admin.js` 的 `cmdModulesLocal`

并在 `webhook/index.js` 的 `_KNOWN_CMD_SLOTS` 登记触发词：`订阅`、`订阅 时间`、`订阅 内容`、`订阅 保存`、`我的订阅`。

---

## 6. 自动发送的触发方式（用户核心问题）

**当前是三通道，云端调度器是唯一可靠通道。**

| 通道 | 触发者 | 频率 | 代码位置 | 幂等键 | 可靠性 |
|---|---|---|---|---|---|
| **① 云端调度器** | `song-consume-timer` cron（`0 */1 * * * * *`）→ `qq-bot-scheduler` → `periodicDriver` 为真时调 `daily_report2/run_scheduled` | 每 1 分钟 | `scheduler/index.js:546-553` → `api/index.js:14858` | `lastSent[periodKey] === 今日(BJ)` | ✅ **不依赖用户设备** |
| **② 页面轮询** | 小程序页面 `setInterval` | 每 60 s（**仅页面在前台**） | `daily/index.js:136` → `api/index.js:14915` | claim-first 写 `lastSent` 再发送 | ⚠️ 辅助，用户不开页面即失效 |
| **③ 手动** | 小程序「🚀 立即发送」/ 群指令「每日早报」 | 即时 | `api/index.js:14811` | 无（用户主动） | ✅ |

### 触发判定逻辑（通道①）

```
每分钟：
  拉取 dailyReportConfigs2 中 enabled === true 的全部配置（limit 300）
  for 每条配置：
    for 每个 enabled 的 period：
      ① 若 lastSent[period.key] === 今天(BJ)  → 跳过（今日已发）
      ② 若 period.time > 当前 HH:MM(BJ)      → 跳过（未到点）
      ③ 否则：_dailyBuild() 生成 → _dailyBotClient(appId) 取凭证
              → client.sendGroupMessage(cfg.groupId, …)
              → 写 dailyReportLogs2
              → 更新 lastSent[period.key] = 今天     ← 去重标记
```

**三个必须知道的设计点**：
1. **「到点或已过即发」**（第 ② 条用 `>` 而非 `==`）：避免调度器恰好没命中那一分钟导致永久不发送。代价是「补发」，即用户 22:00 才打开也没关系——只要时段已过且当日未发，下一次调度就会补上。
2. **去重靠 `lastSent` 按 `periodKey` 分别记账**，所以「早安版 09:00 + 午间版 12:00」互不干扰。
3. **`periodicDriver = !(event && event.job)`**：定时器触发（无 `job` 字段）才跑；若有人手工用 `{job:'song_consume'}` 调用调度器，早报**不会**被顺带执行。这是防止「手工补发误触发全量推送」的守卫。

> **对用户的直接回答**：只要小程序里**保存过配置**且**总开关打开**，之后**不需要打开小程序**，云端调度器每分钟扫描，到点自动发群。页面上的倒计时和「自动发送」开关只影响通道②（前台体验），**不影响通道①的真实推送**。

---

## 7. 实施计划

| 批次 | 内容 | 涉及文件 | 风险 | 验证方式 |
|---|---|---|---|---|
| **1 · 止血** | §3.1 私聊场景守卫 + 服务端群归属校验；§3.2 `_dailyScope` 替换 6 处 | `webhook/index.js`、`api/index.js` | 低 | 私聊发「每日早报」→ 应回引导文案（不再报群已注销）；群内发同名指令 → 正常发送 |
| **2 · 体验** | §3.3 快捷套餐 + §3.4 保存防抖 | `daily/index.{js,wxml,wxss}`、`constants.js` | 低 | 小程序重新编译：点套餐磁贴即时勾选；快速连点 10 个模块后检查 `dailyReportConfigs2.updatedAt` 只变 1~2 次 |
| **3 · 健壮** | §3.5 调度器时间预算；§3.6 默认配置兜底改 fail | `api/index.js` | 中 | 造 20 条配置跑 `run_scheduled`，返回 `partial:true` 且未超时 |
| **4 · 扩展** | §4.2 群内订阅菜单（**待确认**）+ §3.6 数据清理 | `group_tools.js`、`webhook/index.js`、命令库三处 | 中 | 键盘按钮逐一点击，各回包正确 |

**部署注意**（本项目已多次实证）：
- 三云函数改完**必须重传**，且 `updateFunctionCode` 返回 success 后**旧热容器仍可能服务**（实测需复跑 2~3 次）。
- **判据是新文案/新字段是否出现**，不是 `ok:true`。建议用探针：私聊发「每日早报」，看到新引导文案（含「是群内功能」）才算生效。

---

## 8. 验收标准

| # | 场景 | 期望结果 |
|---|---|---|
| AC-1 | 私聊发送「每日早报」 | 回「⚠️ **「每日早报」是群内功能**…」，**不再出现**「请求的资源不存在(用户/群已注销)」 |
| AC-2 | 群内发送「每日早报」 | 正常生成并发送到本群；`dailyReportLogs2` 新增一条 `trigger:'manual'` |
| AC-3 | 用「他人机器人的群 openid」调 `daily_report2/send` | 返回 `404 该群不在本机器人名下`（而非 QQ 侧报错） |
| AC-4 | 小程序保存「早安版 09:00 + 午间版 12:00」后**关闭小程序** | 到点后群里收到对应时段早报；同一天不重复 |
| AC-5 | 点击「⭐ 精华」快捷套餐 | 4 个模块被勾选、其余取消；磁贴即时更新；800ms 后仅一次落库 |
| AC-6 | 快速连点 10 个模块，随即退出页面 | `dailyReportConfigs2.updatedAt` 变化 ≤ 2 次，且最终勾选状态与页面一致（无丢失） |
| AC-7 | 时段已过且当日未发时打开页面 | 按现有设计补发一次；状态卡明确提示 |

---

## 9. 本轮暴露的方法论问题（要改的是流程，不只是代码）

**同一类缺陷（「服务端忽略调用方传入的机器人归属，无 token 时回退系统机器人」）在两轮内出现两次**：

- 上一轮：点歌模块 → 加了 `_songScope` 修掉。
- 本轮：`daily_report2` 模块 → **同样的问题仍在**，因为上一轮的修复只针对点歌，没有做**同类问题全模块扫**。

**改进动作**：把「解析机器人归属一律走 `*Scope(event)`（显式 botAppId 优先），禁止裸用 `_activeBotAppId`」上升为**项目铁律**，并在审查时用一条 grep 全量核验：

```bash
# 找出所有「裸用 _activeBotAppId」的调用点，逐个确认是否属于「群指令路径」可达的 handler
grep -n "_activeBotAppId(" cloudfunctions/qq-bot-api/index.js
```

同理，`GROUP_ONLY` 这类「集中在 dispatch 层做场景守卫」的设计，应改为**在每一条 `return` 分支自检**，或至少在 `_dispatchCommand` 入口处统一过一道场景过滤——否则任何新增的提前 `return` 都会静默绕过它。

---

## 10. 最小行动（下一步）

**推荐先做批次 1（止血）**：两处改动、约 15 行代码，直接修掉截图里的线上故障，且不涉及任何数据结构变更。

需要我确认的只有一件事：**§4.2「QQ 群内菜单配置订阅」要不要做？**
- **要做** → 我按批次 1 → 2 → 3 → 4 顺序推进。
- **不做**（配置只保留在小程序） → 我按批次 1 → 2 → 3 推进，跳过 4。
