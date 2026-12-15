// 定点断言：看板 HUD「Webhook 状态」芯片（dashboard.js wsChip）—— 回归守卫。
//
// 用法：node scripts/verify-dashboard-hud-status.js
//
// 为什么必须自动化（2026-10-08 线上实战）：
//   症状是「机器人明明每分钟都在收 QQ 事件，看板却恒定显示『Webhook 待接入』」，
//   而同一张卡片上「活跃群 16 / 活跃用户 5」一切正常 —— 典型的**静默假状态**，肉眼极难归因。
//   根因是前端两处叠加的真 bug：
//     · `Number(lastTs)`：云端 Date 经 callFunction 序列化后是 ISO 字符串（"2026-10-08T07:39:08.051Z"），
//       Number() 恒为 NaN ⇒ ageMs 恒 -1 ⇒「在线 / 静默」两个分支永不成立 ⇒ 恒定落到「待接入」；
//     · 取 `d._updateTime`：它每次打开看板都被 handleDashboardOverview 第 6 步回写刷成 now
//       （api/index.js:586）⇒ 就算解析成功也会恒显示「在线」——反向的假状态。
//   真心跳只有 `ts`（webhook 的 markOnline 写入），且必须只认「本机器人自己的快照」（多 bot 隔离铁律）。
//
//   这类 bug 的共同点是**两侧单独看都是"对的"**：云端确实返回了时间、前端确实做了判断；
//   跨函数序列化（Date → ISO 串）+ 单例回写（_updateTime 被刷新）两个隐式契约，任何一侧单测都发现不了。
//   故本脚本用 vm **真跑 fetchStats**（喂 6 种真实序列化形态），把「最终显示什么」钉死。
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.join(__dirname, '..')
const MP_JS = path.join(ROOT, 'miniprogram', 'pages', 'dashboard', 'dashboard.js')
const API_IDX = path.join(ROOT, 'cloudfunctions', 'qq-bot-api', 'index.js')

let pass = 0
let fail = 0
function check(label, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + label); return true }
  fail++; console.log('  ❌ ' + label + (extra !== undefined ? '  → ' + extra : ''))
  return false
}
const read = (p) => fs.readFileSync(p, 'utf8')
// 防漂移断言只针对**代码**：本模块注释里大量引用了「旧写法/为什么不能用」，
// 不剥注释会把解释性文字当成违规命中。
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '')

// ── 迷你 setData：支持 'a.b.c' 路径（与小程序语义一致，否则弹窗态断言会失真）──
function setByPath(obj, key, val) {
  const parts = String(key).split('.')
  let cur = obj
  for (let i = 0; i < parts.length - 1; i++) {
    if (cur[parts[i]] === undefined || cur[parts[i]] === null || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {}
    cur = cur[parts[i]]
  }
  cur[parts[parts.length - 1]] = val
}

// ── vm 真跑加载 dashboard.js（Page/require/wx 全部桩化）──
function loadDashboard() {
  const src = read(MP_JS)
  const sandbox = {
    console,
    Date, Math, JSON, String, Number, Boolean, Object, Array, RegExp, Error, Promise,
    isNaN, isFinite, parseInt, parseFloat, Intl,
    setInterval: () => 0,
    clearInterval: () => {},
    __apiRes: { ok: true, data: null },
    __apiCalls: [],
    require: (p) => {
      if (/utils\/request$/.test(p)) {
        return { call: (action, params) => { sandbox.__apiCalls.push({ action, params }); return Promise.resolve(sandbox.__apiRes) } }
      }
      if (/utils\/time$/.test(p)) return require(path.join(ROOT, 'miniprogram', 'utils', 'time.js'))
      throw new Error('守卫未预期的 require: ' + p)
    },
    Page: (o) => { sandbox.__def = o },
    wx: { stopPullDownRefresh () {}, navigateTo () {}, reLaunch () {}, showToast () {} },
  }
  vm.createContext(sandbox)
  vm.runInContext(src, sandbox, { filename: 'dashboard.js' })
  if (!sandbox.__def || typeof sandbox.__def.fetchStats !== 'function') {
    throw new Error('未能从 dashboard.js 取到 Page 定义 / fetchStats（改名或结构大改？）')
  }
  return sandbox
}

// 造一个「像真机」的页面实例：方法挂在实例上，data 深拷贝，setData 支持路径
function makePage(sandbox) {
  const def = sandbox.__def
  const p = Object.assign({}, def)
  p.data = JSON.parse(JSON.stringify(def.data || {}))
  p.setData = function (patch) {
    Object.keys(patch || {}).forEach((k) => setByPath(p.data, k, patch[k]))
  }
  return p
}

// 真跑一次 fetchStats，返回 wsChip
async function runChip(sandbox, data) {
  sandbox.__apiRes = { ok: true, data }
  const page = makePage(sandbox)
  await page.fetchStats()
  return page.data.wsChip || {}
}

const ISO = (msAgo) => new Date(Date.now() - msAgo).toISOString()
const MIN = 60000

// 与「用户自建机器人」一致的 payload 基线（perUser=true ⇒ 才可能落到「待接入」分支）
function userBotData(extra) {
  return Object.assign({
    appId: '1903406947',
    perUser: true,
    botName: 'BOTbuddy',
    botStatus: 'online',
    wsConnected: false,
    todayMessages: 0, todayCommands: 0, errors1h: 0,
    activeUsers: 5, activeGroups: 16, pendingEvents: 0,
    modulesEnabled: '7/8',
  }, extra)
}

;(async () => {
  const sandbox = loadDashboard()
  const src = read(MP_JS)
  const code = stripComments(src)
  const apiSrc = read(API_IDX)

  // ════ A. 真跑：6 种真实序列化形态 ⇒ 显示的芯片文案必须正确 ════
  console.log('=== A. 真跑 wsChip（喂真实序列化形态，断最终文案）===')
  {
    // A1 ISO 字符串 + 3 分钟前：这是**修复前恒定失败**的那条（Number(ISO) === NaN）
    const c1 = await runChip(sandbox, userBotData({ _updateTime: ISO(3 * MIN) }))
    check('A1 ISO 串·3分钟前 ⇒ 「Webhook 在线」（修复前此处恒为「待接入」）',
      c1.text === 'Webhook 在线', JSON.stringify(c1))

    // A2 ISO 字符串 + 45 分钟前 ⇒ 静默，且文案是分钟级
    const c2 = await runChip(sandbox, userBotData({ _updateTime: ISO(45 * MIN) }))
    check('A2 ISO 串·45分钟前 ⇒ 「Webhook 静默 · 45分钟前」',
      c2.text === 'Webhook 静默 · 45分钟前' && c2.cls === 'hud-chip-warn', JSON.stringify(c2))

    // A3 ISO 字符串 + 3 天前 ⇒ 文案降级到「天」，不能是「4320分钟前」
    const c3 = await runChip(sandbox, userBotData({ _updateTime: ISO(3 * 24 * 60 * MIN) }))
    check('A3 ISO 串·3天前 ⇒ 「Webhook 静默 · 3天前」（不出现「4320分钟前」）',
      c3.text === 'Webhook 静默 · 3天前', JSON.stringify(c3))

    // A4 毫秒数字 + 10 分钟前（后端 lastActive/heartbeatMs 的真实形态）
    const c4 = await runChip(sandbox, userBotData({ heartbeatMs: Date.now() - 10 * MIN }))
    check('A4 heartbeatMs(毫秒数)·10分钟前 ⇒ 「Webhook 在线」',
      c4.text === 'Webhook 在线', JSON.stringify(c4))

    // A5 CloudBase 扩展 JSON（{$date:{$numberLong}}）：Number() 同样得 NaN 的另一种形态
    const c5 = await runChip(sandbox, userBotData({
      _updateTime: { $date: { $numberLong: String(Date.now() - 40 * MIN) } }
    }))
    check('A5 扩展JSON {$date:{$numberLong}}·40分钟前 ⇒ 「静默 · 40分钟前」',
      c5.text === 'Webhook 静默 · 40分钟前', JSON.stringify(c5))

    // A6 唯一**应该**出现「待接入」的场景：本 bot 从未有过任何心跳且云端也不认可连接
    const c6 = await runChip(sandbox, userBotData({ _updateTime: null, wsConnected: false }))
    check('A6 无任何心跳 + wsConnected=false ⇒ 「Webhook 待接入」（唯一正当场景）',
      c6.text === 'Webhook 待接入', JSON.stringify(c6))

    // A7 系统机器人（perUser=false）：口径恒在线
    const c7 = await runChip(sandbox, userBotData({ perUser: false, _updateTime: null }))
    check('A7 系统机器人(perUser=false) ⇒ 「Webhook 在线」',
      c7.text === 'Webhook 在线', JSON.stringify(c7))

    // A8 心跳优先级：bot.lastActive(45分钟前) 必须压过 _updateTime(刚刚)，
    //    否则「每次打开看板都把 _updateTime 刷成 now」会伪装成「在线」
    const c8 = await runChip(sandbox, userBotData({
      lastActive: Date.now() - 45 * MIN,
      _updateTime: ISO(0),
      wsConnected: false
    }))
    check('A8 lastActive(45分钟前) 压过 _updateTime(刚刚) ⇒ 「静默 · 45分钟前」（不被回写刷新骗成在线）',
      c8.text === 'Webhook 静默 · 45分钟前', JSON.stringify(c8))

    // A9 回退链：lastActive 缺失时用 _updateTime，且解析必须成功
    const c9 = await runChip(sandbox, userBotData({ lastActive: null, _updateTime: ISO(45 * MIN) }))
    check('A9 lastActive 缺失 ⇒ 回退 _updateTime 且解析成功（静默 · 45分钟前）',
      c9.text === 'Webhook 静默 · 45分钟前', JSON.stringify(c9))

    // A10 兜底：时间戳全都解析不出（新字段/异常序列化）但云端说最近有心跳 ⇒ 信云端，不误报待接入
    const c10 = await runChip(sandbox, userBotData({ _updateTime: 'not-a-date', wsConnected: true }))
    check('A10 时间戳不可解析 + wsConnected=true ⇒ 「Webhook 在线」（信云端，不误报待接入）',
      c10.text === 'Webhook 在线', JSON.stringify(c10))
  }

  // ════ B. 反例断言：旧写法不得复辟 ════
  console.log('=== B. 反例（旧写法必须绝迹）===')
  {
    check('B1 🚫 源码不得再出现 `Number(lastTs)`（ISO 串 ⇒ NaN 的元凶）',
      !/Number\(\s*lastTs\s*\)/.test(code))
    check('B2 🚫 不得再用裸 `minutesAgo` 变量拼文案（3 天前会成「4320分钟前」）',
      !/minutesAgo/.test(code))
    check('B3 wsChip 必须走 _toMs 唯一解析入口',
      /const lastMs = this\._toMs\(/.test(code))
    check('B4 在线阈值必须是 30 分钟（与 webhook markOnline 的 GAP_MS 同口径，不得回到 5 分钟）',
      /const ONLINE_MS = 30 \* 60 \* 1000/.test(code))
  }

  // ════ C. _toMs 单元断言（6 种形态 + 非法输入）════
  console.log('=== C. _toMs 容错解析单元断言 ===')
  {
    const page = makePage(sandbox)
    const now = Date.now()
    // 注意：_toMs 内部会 this._toMs(...) 递归，取出方法后必须重新绑定 this
    const t = (v) => page._toMs(v)
    check('C1 Date 实例', Math.abs(t(new Date(now)) - now) < 2, String(t(new Date(now))))
    check('C2 13 位毫秒数', t(now) === now, String(t(now)))
    check('C3 10 位秒级数字串 → 毫秒', t(String(Math.floor(now / 1000))) === Math.floor(now / 1000) * 1000)
    check('C4 ISO 字符串', Math.abs(t(new Date(now).toISOString()) - now) < 1000, String(t(new Date(now).toISOString())))
    check('C5 扩展 JSON {$date:{$numberLong}}',
      t({ $date: { $numberLong: String(now) } }) === now, String(t({ $date: { $numberLong: String(now) } })))
    check('C6 BSON {seconds,nanoseconds}',
      t({ seconds: Math.floor(now / 1000), nanoseconds: 0 }) === Math.floor(now / 1000) * 1000)
    check('C7 非法输入一律得 0（绝不 NaN，否则比较全失真）',
      t(null) === 0 && t(undefined) === 0 && t('') === 0 && t('abc') === 0 && t({}) === 0 && t(0) === 0,
      [t(null), t('abc'), t({})].join(','))
    check('C8 _agoText 分级正确（分钟/小时/天）',
      page._agoText(45 * 60000) === '45分钟前' &&
      page._agoText(3 * 3600000) === '3小时前' &&
      page._agoText(3 * 86400000) === '3天前',
      [page._agoText(45 * 60000), page._agoText(3 * 3600000), page._agoText(3 * 86400000)].join(' | '))
  }

  // ════ D. 其余时间展示也必须走同一入口（防止口径再次分叉）════
  console.log('=== D. 时间展示统一入口 ===')
  {
    check('D1 _fmtLastActive 走 _toMs', /_fmtLastActive\s*\(ts\)\s*\{\s*const ms = this\._toMs\(ts\)/.test(code))
    check('D2 _fmtUpdateTime 走 _toMs 且传毫秒数给 fmtCSTShort', /_fmtUpdateTime\s*\(ts\)\s*\{[\s\S]{0,160}?fmtCSTShort\(ms\)/.test(code))
    const page = makePage(sandbox)
    check('D3 真跑：扩展 JSON 形态也能格式化（旧写法会 Invalid → "--"）',
      page._fmtUpdateTime({ $date: { $numberLong: String(Date.now() - 3600000) } }) !== '--',
      page._fmtUpdateTime({ $date: { $numberLong: String(Date.now() - 3600000) } }))
  }

  // ════ E. 云端口径（心跳 vs 数据时间 + 多 bot 隔离）════
  console.log('=== E. 后端 overview：心跳字段与隔离 ===')
  {
    check('E1 返回 heartbeatMs（真心跳，前端据此判在线）',
      /heartbeatMs: statsIsOwn \? lastHeartbeatMs : 0,/.test(apiSrc))
    check('E2 🚫 _updateTime 不得裸透传（会被回写刷成 now，且 fallback 时是别人的数据时间）',
      !/_updateTime: stats\._updateTime \|\| null,/.test(apiSrc) &&
      /_updateTime: statsIsOwn \? \(stats\._updateTime \|\| null\) : null,/.test(apiSrc))
    check('E3 isRecentHeartbeat 阈值 = 30 分钟（与 markOnline 的 GAP_MS 同口径）',
      /const isRecentHeartbeat = lastHeartbeatMs > 0 && \(Date\.now\(\) - lastHeartbeatMs < 30 \* 60 \* 1000\)/.test(apiSrc))
    check('E4 回写只写本机器人快照（fallback 到他人文档时不得写入）',
      /const snapId = \(statsIsOwn && stats && stats\._id\) \? stats\._id : 'current'/.test(apiSrc))
    check('E5 webhook 侧心跳仍写 ts（heartbeatMs 的数据来源未被改掉）',
      /function markOnline\(appId\)/.test(read(path.join(ROOT, 'cloudfunctions', 'qq-bot-webhook', 'index.js'))))
  }

  // ════ F. HUD 布局：文字块不得被 chips 挤成竖排单字（2026-10-20 真机截图回归）════
  //
  //   故障：app.wxss 的 .hud 是「flex + flex-wrap」单行，.hud-left 只有
  //   flex:1 + min-width:0 ⇒ 三个 chip（~580rpx）把文字块压到 ~90rpx，
  //   中文逐字换行 ⇒「运行正常 / 机器人状态·活跃」竖排成一列。
  //   修法在 dashboard.wxss 做页面级覆盖：.hud 改 column + 子项 width:100%。
  //   ⚠️ .hud-left/.hud-title 在 garden 子包被同名复用，故只许改 dashboard.wxss，
  //   断言也只在 dashboard.wxss 上做（不拿 app.wxss 的 flex:1 当违规）。
  console.log('=== F. HUD 布局修复（文字不得被 chips 挤成竖排）===')
  {
    const wxssPath = path.join(ROOT, 'miniprogram', 'pages', 'dashboard', 'dashboard.wxss')
    const appWxssPath = path.join(ROOT, 'miniprogram', 'app.wxss')
    const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    // 精确取某个选择器自己的规则体（.hud 不会误命中 .hud-left：要求名字后紧跟 {）
    const block = (css, sel) => {
      const m = css.match(new RegExp(reEsc(sel) + '\\s*\\{([^}]*)\\}'))
      return m ? m[1] : ''
    }
    let wxss = ''
    try { wxss = read(wxssPath) } catch (e) {}
    let appWxss = ''
    try { appWxss = read(appWxssPath) } catch (e) {}

    const hud = block(wxss, '.hud')
    const hudLeft = block(wxss, '.hud-left')
    const hudChips = block(wxss, '.hud-chips')

    // F0 自证：确实解析到了三个规则体（正则写错/选择器改名时不能恒绿）
    check('F0 自证：dashboard.wxss 解析到 .hud / .hud-left / .hud-chips 三个规则体',
      hud.length > 0 && hudLeft.length > 0 && hudChips.length > 0,
      JSON.stringify({ hud: hud.length, hudLeft: hudLeft.length, hudChips: hudChips.length }))

    // F1 HUD 必须纵向排布（否则 chips 又会上来抢同一行）
    check('F1 .hud 覆盖为 flex-direction: column（上下两段，chips 不再与文字抢行）',
      /flex-direction\s*:\s*column/.test(hud), hud.trim())

    // F2 左侧文字块必须撑满整行（width:100% + 不再被 flex:1 拉伸/压缩）
    check('F2 .hud-left 覆盖为 width:100% 且 flex:none（文字块独占整行）',
      /width\s*:\s*100%/.test(hudLeft) && /flex\s*:\s*none/.test(hudLeft), hudLeft.trim())

    // F3 chips 也要整行（否则 column 下宽度随内容，仍可能与文字视觉重叠）
    check('F3 .hud-chips 覆盖为 width:100%（chips 独占次行）',
      /width\s*:\s*100%/.test(hudChips), hudChips.trim())

    // F4 长文案兜底：允许断词但不得产生横向溢出
    check('F4 .hud-title/.hud-sub 有断词兜底（word-break 或 overflow-wrap）',
      /word-break\s*:\s*break-word/.test(wxss) || /overflow-wrap\s*:\s*anywhere/.test(wxss))

    // F5 自证 + 反向锁：全局外观仍由 app.wxss 提供（只改布局，不改视觉）
    check('F5 app.wxss 仍保留全局 .hud 与 .hud-chip 外观（本次只做布局覆盖）',
      /\.hud\s*\{/.test(appWxss) && /\.hud-chip\s*\{/.test(appWxss), 'app.wxss 全局定义被删？')

    // F6 🚫 否定：dashboard.wxss 的 .hud 不得再叠加 flex-wrap:wrap 的单行语义
    check('F6 🚫 dashboard.wxss 的 .hud 不得出现 flex-wrap:wrap（防回退成单行挤压）',
      !/flex-wrap\s*:\s*wrap/.test(hud), hud.trim())
  }

  console.log('─'.repeat(52))
  console.log('共 ' + (pass + fail) + ' 条断言，失败 ' + fail + ' 条')
  if (fail) { console.log('❌ 存在失败断言，请修复后重跑'); process.exit(1) }
  console.log('✅ 全部 ' + pass + ' 项通过')
})().catch((e) => {
  console.error('守卫自身异常：', e && e.stack || e)
  process.exit(1)
})
