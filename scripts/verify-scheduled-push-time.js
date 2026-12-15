/**
 * 守卫：桌面端「定时推送必须按设置的时间真的发出去」（2026-11-07）
 * ─────────────────────────────────────────────────────────────
 * 用户截图（定时任务 · 执行日志）：
 *   每日早报 / 定时触发 / 成功 0 失败 1 / 2026/11/7 08:00:05 · 388ms
 *   群 花园小助手测试群 · 未发送（MOCK 模式：返回演示数据，未真正调用 QQ 接口）
 *   而 10:13:01 手动触发「成功 1 / 已发送」。
 *
 * 取证（Mongo 真值，非推测）：
 *   scheduled_tasks: task_mw4ogor32f9w / 1903408736 / hour=8 minute=0 / enabled=true
 *                    / source.type=dailyReport / lastRunKey='missed:2026-11-07 08:00'
 *   user_bots: 1903408736 有 appSecret（configured=true）
 *   ⇒ 到点那一刻**确实判到了**，但定时侧脱离 /api，AsyncLocalStorage 为空，
 *     qqClient 回退 .env（本机为空）⇒ isMock() 恒 true ⇒ 永远 MOCK。
 *   订阅域 subscribe.js::recCredential 已修过一次，tasks / daily / keyword 三条链没跟上。
 *
 * 本守卫不只做正则：用「假 QQ 客户端（带真实 AsyncLocalStorage 语义的绑定替换）+ 假库 +
 * 假内容构建器」真跑 server/src/actions/{tasks,daily,keyword}.js 的 scanDue / executeTask /
 * task/create|update，断言：
 *   A 源码层：凭据绑定 / 时刻严格校验 / 星期 0→7 / 失败重试 / 早报迟到补发
 *   B botCredential：查库隔离 + fail-closed + 只在未绑定时重绑
 *   C tasks.scanDue：到点发、去重、缺凭据不发、迟到补发、超时 missed、失败有限重试、周日归一
 *   D daily.scanDue：精确分钟 → 30 分钟容差、跨零点补发、失败节流、手动发送不回归
 *   E keyword.scanDue：定时关键词同样按订阅自己的凭据发送
 *   F 自证有牙齿：把绑定模块换成「永远直接放行」的退化实现，同一批样本必须变回 MOCK 失败
 *
 * 运行：node scripts/verify-scheduled-push-time.js   （退出码 0 = 全通过）
 */
const fs = require('fs')
const path = require('path')
const Module = require('module')

const ROOT = path.resolve(__dirname, '..')
const P = {
  botCred: path.join(ROOT, 'server', 'src', 'botCredential.js'),
  qq: path.join(ROOT, 'server', 'src', 'qqClient.js'),
  dailyCore: path.join(ROOT, 'server', 'src', 'daily.js'),
  feeds: path.join(ROOT, 'server', 'src', 'feeds.js'),
  tasks: path.join(ROOT, 'server', 'src', 'actions', 'tasks.js'),
  daily: path.join(ROOT, 'server', 'src', 'actions', 'daily.js'),
  keyword: path.join(ROOT, 'server', 'src', 'actions', 'keyword.js'),
  tasksPage: path.join(ROOT, 'desktop', 'src', 'pages', 'tasks', 'Tasks.page.tsx'),
  pushPage: path.join(ROOT, 'desktop', 'src', 'pages', 'subscribe', 'SubscribePush.page.tsx'),
}
// 关键词兜底标注已收口到 feeds.kwFetchNotice：假 feeds 直接复用真实实现，
// 免得守卫里再抄一份判定，出现「守卫绿了、生产文案漂了」。
const REAL_FEEDS = require(P.feeds)
const read = (p) => { const s = fs.readFileSync(p, 'utf8'); if (!s.trim()) throw new Error('空文件：' + p); return s }

let pass = 0, fail = 0
function ok(label, cond, detail) {
  if (cond) { pass++; console.log('  ✅ ' + label) }
  else { fail++; console.log('  ❌ ' + label + (detail ? '  → ' + detail : '')) }
}
function section(t) { console.log('\n' + t) }

// ── 剔注释：逐字符状态机（字符串/模板/正则里的注释符号不能误剔）──
// 负向锁必须先剔注释，否则本文件自己写的「旧写法」注释会把断言骗绿。
function stripComments(src) {
  let out = '', i = 0
  while (i < src.length) {
    const c = src[i], d = src[i + 1]
    if (c === '"' || c === "'" || c === '`') {
      const q = c; out += c; i++
      while (i < src.length) {
        const x = src[i]
        if (x === '\\') { out += x + (src[i + 1] || ''); i += 2; continue }
        out += x; i++
        if (x === q) break
      }
      continue
    }
    if (c === '/' && d === '/') { while (i < src.length && src[i] !== '\n') i++; continue }
    if (c === '/' && d === '*') { i += 2; while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++; i += 2; continue }
    out += c; i++
  }
  return out
}
const raw = {}, code = {}
for (const k of Object.keys(P)) {
  raw[k] = read(P[k])
  code[k] = stripComments(raw[k])
}

section('A. 源码层：根因修复点逐项钉死（剔注释后）')
ok('A0 剔注释自证：7 个源文件剔后均 ≥60% 且确实删掉注释',
  Object.keys(P).every(k => code[k].length / raw[k].length >= 0.6) &&
  Object.keys(P).reduce((n, k) => n + (raw[k].length - code[k].length), 0) > 3000,
  String(Object.keys(P).reduce((n, k) => n + (raw[k].length - code[k].length), 0)))
ok('A1 共享凭据模块按 botAppId 查 user_bots、且用 withBotCredential 重绑',
  /user_bots/.test(code.botCred) && /withBotCredential/.test(code.botCred) &&
  /findOne\(\{\s*appId:\s*id\s*\}\)/.test(code.botCred))
ok('A2 三条定时发送链都走凭据门控（tasks / daily / keyword）',
  /botCred\.resolve\(/.test(code.tasks) && /botCred\.run\(/.test(code.tasks) &&
  /botCred\.resolve\(/.test(code.daily) && /botCred\.run\(/.test(code.daily) &&
  /botCred\.resolve\(/.test(code.keyword) && /botCred\.run\(/.test(code.keyword))
ok('A3 时刻不再 clampInt 兜默认 08:00：create/update 都走 normClock',
  !/clampInt\(payload\.hour/.test(code.tasks) && !/clampInt\(payload\.minute/.test(code.tasks) &&
  // 基线放宽为 ≥2：create / update / 向导保存三处入口都要走同一套校验，
  // 断言本意是「没有一处退回 clampInt」，不是限定入口个数。
  (code.tasks.match(/normClock\(payload\.hour/g) || []).length >= 2 &&
  (code.tasks.match(/normClock\(payload\.minute/g) || []).length >= 2)
ok('A4 星期归一：0 → 7（周日），且 scanDue 也用归一函数',
  /if \(n === 0\) n = 7/.test(code.tasks) &&
  /const wd = normWeekdays\(row\.weekdays\)/.test(code.tasks))
ok('A5 失败不再无条件占住计划键：存在重试上限 / 间隔与「成功才写 planKey」',
  /CRON_RETRY_MAX/.test(code.tasks) && /CRON_RETRY_GAP_MS/.test(code.tasks) &&
  /if \(r\.ok\) \{[\s\S]{0,300}patch\.lastRunKey = planKey/.test(code.tasks) &&
  !/无论成败都写|lastRunKey: \(trigger === 'cron'/.test(code.tasks))
ok('A6 早报不再「必须等于当前分钟」：有 30 分钟容差与计划时刻换算',
  !/period\.time === hhmm/.test(code.daily) &&
  /DAILY_GRACE_MS/.test(code.daily) && /planMsOf/.test(code.daily) &&
  /lastSentPlan/.test(code.daily))
ok('A7 两个前端表单都在保存前校验时刻（不让非法值静默变 08:00）',
  code.tasksPage.indexOf('/^\\d{1,2}$/.test(hh)') >= 0 && /Number\(hh\) > 23/.test(code.tasksPage) &&
  code.tasksPage.indexOf('/^\\d{1,2}$/.test(mm)') >= 0 && /Number\(mm\) > 59/.test(code.tasksPage) &&
  code.pushPage.indexOf('/^\\d{1,2}$/.test(hh)') >= 0 && /Number\(hh\) > 23/.test(code.pushPage) &&
  code.pushPage.indexOf('/^\\d{1,2}$/.test(mm)') >= 0 && /Number\(mm\) > 59/.test(code.pushPage))
ok('A8 订阅中心的周日按钮改成 7（旧版 0 会被后端过滤 ⇒ 变成每天推）',
  /\[1, 2, 3, 4, 5, 6, 7\]\.map/.test(code.pushPage) &&
  !/\[1, 2, 3, 4, 5, 6, 0\]\.map/.test(code.pushPage) &&
  /WEEK_FULL\[n\] \|\| '日'/.test(code.pushPage))

// ── 假 QQ 客户端：真模拟 AsyncLocalStorage 的「绑定 / 调用 / 还原」──
const Q = {
  ctx: null, binds: [], sends: [], forceResult: null,
  reset() { this.ctx = null; this.binds = []; this.sends = []; this.forceResult = null },
}
const fakeQQ = {
  currentCred() { return Q.ctx ? Object.assign({}, Q.ctx) : { appId: '', secret: '', source: 'none' } },
  withBotCredential(cred, fn) {
    const prev = Q.ctx
    Q.ctx = Object.assign({}, cred)
    Q.binds.push(Object.assign({}, cred))
    return Promise.resolve().then(fn).finally(() => { Q.ctx = prev })
  },
  _result(call) {
    if (Q.forceResult) return Object.assign({}, Q.forceResult)
    return call.cred && call.cred.secret
      ? { ok: true, configured: true, data: { message_id: 'MSG-' + Q.sends.length } }
      : { ok: true, configured: false, data: { message_id: 'MOCK' }, note: 'MOCK 模式：返回演示数据，未真正调用 QQ 接口' }
  },
  async sendGroupMessage(id, body) {
    const call = { kind: 'group', id, body, cred: Q.ctx ? Object.assign({}, Q.ctx) : null }
    Q.sends.push(call)
    return this._result(call)
  },
  async sendC2cMessage(id, body) {
    const call = { kind: 'c2c', id, body, cred: Q.ctx ? Object.assign({}, Q.ctx) : null }
    Q.sends.push(call)
    return this._result(call)
  },
  async sendChannelMessage(id, body) {
    const call = { kind: 'channel', id, body, cred: Q.ctx ? Object.assign({}, Q.ctx) : null }
    Q.sends.push(call)
    return this._result(call)
  },
}

// ── 假内容构建器 / 假抓取源 ──
const p2 = n => String(n).padStart(2, '0')
const fakeDaily = {
  MODULE_META: { date: { icon: '📅', label: '日期', category: '基础', def: true }, weather: { icon: '☀️', label: '天气', category: '基础', def: true } },
  TEMPLATES: [{ key: 'simple', label: '简约' }, { key: 'cute', label: '可爱' }, { key: 'literary', label: '文艺' }],
  CITIES: ['北京', '上海'],
  bjNow: () => new Date(Date.now() + 8 * 3600 * 1000),
  bjDateStr: (d) => d.getUTCFullYear() + '-' + p2(d.getUTCMonth() + 1) + '-' + p2(d.getUTCDate()),
  lunarStr: () => '十月初一',
  newsOf: async () => ({ ok: true, items: ['要闻一', '要闻二'] }),
  buildDaily: async () => ({ text: '🌅 早安正文', modules: ['date'], template: 'simple', sections: [] }),
}
const fakeFeeds = {
  KW_LATEST_NOTE: '部分内容未按关键词筛选',
  KW_RELIABLE_FALLBACK: ['sina_news'],
  kwFetchNotice: REAL_FEEDS.kwFetchNotice,
  kwFetchItems: async () => ({
    items: [{ title: '关键词命中新闻', url: 'https://example.com/a' }],
    used: ['sina_news'], reasons: [], notes: [],
  }),
  rssFeedItems: async () => ({ items: [], reason: '' }),
  httpGet: async () => ({ status: 200, body: '' }),
}

function inject(p, exportsObj) {
  const m = new Module(p, module)
  m.filename = p; m.loaded = true; m.exports = exportsObj
  require.cache[p] = m
}
function fresh(p) { delete require.cache[require.resolve(p)] }

/** 装好替身并重新加载三个 action 模块；degrade=true 时把凭据模块换成「永远放行」的退化版 */
function loadActions(degrade) {
  Q.reset()
  for (const k of ['botCred', 'qq', 'dailyCore', 'feeds', 'tasks', 'daily', 'keyword']) fresh(P[k])
  inject(P.qq, fakeQQ)
  inject(P.dailyCore, fakeDaily)
  inject(P.feeds, fakeFeeds)
  if (degrade) {
    inject(P.botCred, {
      findCredential: async () => null,
      resolve: async () => ({ ok: true, bound: true, cred: null, err: '' }),
      run: async (gate, fn) => ({ ok: true, err: '', value: await fn() }),
      hasCredentialApi: () => false,
    })
  }
  return {
    tasks: require(P.tasks),
    daily: require(P.daily),
    keyword: require(P.keyword),
    botCred: require(P.botCred),
  }
}

// ── 假库（Mongo 子集，find 返回克隆，写操作真改库）──
function clone(d) { return JSON.parse(JSON.stringify(d, (k, v) => v === undefined ? null : v)) }
function match(doc, q) {
  if (!q || typeof q !== 'object') return true
  for (const k in q) {
    const cond = q[k], val = doc[k]
    if (cond && typeof cond === 'object' && !Array.isArray(cond) && !(cond instanceof Date)) {
      for (const op in cond) {
        const cv = cond[op]
        if (op === '$ne') { if (val === cv) return false }
        else if (op === '$in') { if ((cv || []).indexOf(val) < 0) return false }
        else if (op === '$gte') { if (!(val >= cv)) return false }
        else if (op === '$lte') { if (!(val <= cv)) return false }
        else if (op === '$gt') { if (!(val > cv)) return false }
        else if (op === '$exists') { if ((val !== undefined && val !== null) !== !!cv) return false }
        else return false
      }
    } else if (val !== cond) return false
  }
  return true
}
class FakeColl {
  constructor(name, docs) { this.name = name; this.docs = (docs || []).map(clone) }
  find(q) { const self = this; return { toArray: async () => self.docs.filter(d => match(d, q)).map(clone) } }
  async findOne(q) { const d = this.docs.filter(d => match(d, q))[0]; return d ? clone(d) : null }
  async insertOne(d) { this.docs.push(clone(d)); return { insertedId: d._id || d.id } }
  async updateOne(q, upd) {
    const d = this.docs.filter(x => match(x, q))[0]
    if (!d) return { matchedCount: 0 }
    if (upd && upd.$set) Object.assign(d, clone(upd.$set))
    if (upd && upd.$inc) for (const k in upd.$inc) d[k] = (Number(d[k]) || 0) + upd.$inc[k]
    if (upd && upd.$unset) for (const k in upd.$unset) delete d[k]
    return { matchedCount: 1 }
  }
  async deleteOne(q) {
    const i = this.docs.findIndex(d => match(d, q))
    if (i < 0) return { deletedCount: 0 }
    this.docs.splice(i, 1)
    return { deletedCount: 1 }
  }
}
function makeDb(map) {
  const cols = {}
  for (const k in (map || {})) cols[k] = new FakeColl(k, map[k])
  return function coll(name) { return cols[name] || (cols[name] = new FakeColl(name, [])) }
}

// 北京时间墙上时刻 → epoch（与 cron-match.bjPartsOf 的 +8h 约定一致）
const bj = (y, m, d, hh, mm) => Date.UTC(y, m - 1, d, hh, mm) - 8 * 3600 * 1000
const BOT = { _id: 'bot1', appId: 'APP1', botAppId: 'APP1', appSecret: 'SEC1', environment: 'production' }
const USER = { uid: 'u1', botAppId: 'APP1' }
function taskRow(over) {
  return Object.assign({
    _id: 't1', id: 'task_1', ownerUserId: 'u1', botAppId: 'APP1', name: '每日早报',
    hour: 8, minute: 0, weekdays: [], enabled: true,
    source: { type: 'text', content: '早安正文' }, content: '早安正文',
    targetGroups: ['G1'], targetC2C: [], targetChannels: [], channelLabels: {},
    runCount: 0, successCount: 0, failCount: 0, lastRunKey: '', lastRunAt: null,
  }, over || {})
}
function taskDb(over, withBot = true) {
  return makeDb({
    scheduled_tasks: [taskRow(over)],
    user_bots: withBot ? [BOT] : [],
    task_logs: [],
  })
}
function dailyRow(over) {
  return Object.assign({
    _id: 'cfg1', botAppId: 'APP1', groupId: 'G1', groupName: '测试群', enabled: true,
    periods: [{ key: 'morning', name: '早安版', icon: '🌅', time: '08:00', enabled: true, modules: ['date'], template: 'simple', city: '北京', customText: '' }],
    lastSent: {}, lastSentPlan: {}, lastTryAt: {},
  }, over || {})
}
function dailyDb(over, withBot = true) {
  return makeDb({
    daily_report_cfg: [dailyRow(over)],
    user_bots: withBot ? [BOT] : [],
    daily_report_logs: [],
  })
}

;(async function main() {
  let M = loadActions(false)

  section('B. botCredential：只按记录自身 appId 取凭据，缺则 fail-closed')
  {
    const db = makeDb({ user_bots: [BOT], keyword_subs: [] })
    const g0 = await M.botCred.resolve(db, '')
    ok('B1 缺 botAppId ⇒ fail-closed，不回退 env', g0.ok === false && /botAppId/.test(g0.err))
    const g1 = await M.botCred.resolve(db, 'APP1')
    ok('B2 查到本机器人 secret ⇒ 返回待重绑凭据（appId/secret 逐字来自库）',
      g1.ok === true && g1.bound === false && g1.cred.appId === 'APP1' && g1.cred.secret === 'SEC1')
    const g2 = await M.botCred.resolve(makeDb({ user_bots: [] }), 'APP1')
    ok('B3 库里没有这台机器人 ⇒ fail-closed 且原因具体', g2.ok === false && /没有可用 QQ 凭据/.test(g2.err))
    const before = Q.binds.length
    const r = await M.botCred.run(g1, async () => fakeQQ.currentCred())
    ok('B4 run() 真重绑：调用链内 currentCred 就是 APP1',
      r.ok === true && r.value.appId === 'APP1' && r.value.secret === 'SEC1' && Q.binds.length === before + 1)
    await fakeQQ.withBotCredential({ appId: 'APP1', secret: 'SEC1' }, async () => {
      const gb = await M.botCred.resolve(makeDb({ user_bots: [] }), 'APP1')
      ok('B5 已绑定同一台机器人 ⇒ 复用上下文、不重复查库', gb.ok === true && gb.bound === true)
    })
    let called = 0
    const bad = await M.botCred.run({ ok: false, err: '没有凭据' }, async () => { called++; return 1 })
    ok('B6 门控不通过 ⇒ 发送函数一次都不执行', bad.ok === false && called === 0)
  }

  section('C. tasks.scanDue：到点真发（修复前 08:00 必 MOCK），并守住去重/补发/重试')
  {
    const t = bj(2026, 11, 7, 8, 0) + 5000
    const db = taskDb()
    Q.reset()
    let out = await M.tasks.scanDue(db, { now: t })
    ok('C1 08:00:05 到点：due=1 sent=1 failed=0（定时侧不再 MOCK）',
      out.due === 1 && out.sent === 1 && out.failed === 0, JSON.stringify(out))
    ok('C2 发送时绑定的是任务自己的 APP1 凭据，返回真实 message_id',
      Q.sends.length === 1 && Q.sends[0].id === 'G1' && Q.sends[0].cred && Q.sends[0].cred.appId === 'APP1' &&
      Q.binds.length === 1, JSON.stringify(Q.sends[0]))
    const row1 = await db('scheduled_tasks').findOne({ id: 'task_1' })
    ok('C3 成功才占住计划键 cron:2026-11-07 08:00', row1.lastRunKey === 'cron:2026-11-07 08:00')
    Q.reset()
    out = await M.tasks.scanDue(db, { now: t })
    ok('C4 同一计划时刻再 tick ⇒ 不重复发', out.due === 0 && Q.sends.length === 0)
  }
  {
    const db = taskDb({}, false)
    Q.reset()
    const out = await M.tasks.scanDue(db, { now: bj(2026, 11, 7, 8, 0) })
    const log = (await db('task_logs').find({}).toArray())[0]
    ok('C5 本机没有该机器人凭据 ⇒ 一条 QQ 都不发，日志如实记失败原因',
      out.failed === 1 && Q.sends.length === 0 && log && /没有可用 QQ 凭据/.test(String((log.results[0] || {}).reason || '')),
      JSON.stringify(log && log.results))
  }
  {
    const db = taskDb()
    Q.reset()
    const out = await M.tasks.scanDue(db, { now: bj(2026, 11, 7, 8, 12) })
    ok('C6 tick 错过整分钟（08:12 才跑）仍在 30 分钟容差内补发一次',
      out.due === 1 && out.sent === 1 && Q.sends.length === 1, JSON.stringify(out))
    const db2 = taskDb()
    Q.reset()
    const out2 = await M.tasks.scanDue(db2, { now: bj(2026, 11, 7, 8, 31) })
    ok('C7 迟到 31 分钟 ⇒ 记 missed，不补发陈旧问候', out2.missed === 1 && out2.due === 0 && Q.sends.length === 0)
  }
  {
    // 失败有限重试：08:00 失败 → 08:02 节流跳过 → 08:06 重试 → 08:11 第三次后占键
    const db = taskDb()
    Q.reset()
    Q.forceResult = { ok: true, configured: false, data: { message_id: 'MOCK' }, note: 'MOCK 模式：返回演示数据' }
    let out = await M.tasks.scanDue(db, { now: bj(2026, 11, 7, 8, 0) })
    const r0 = await db('scheduled_tasks').findOne({ id: 'task_1' })
    ok('C8 首次失败：failed=1，且**不**占住计划键（旧版当天就废了）',
      out.failed === 1 && Q.sends.length === 1 && r0.lastRunKey === '' && Number(r0.cronTries) === 1)
    out = await M.tasks.scanDue(db, { now: bj(2026, 11, 7, 8, 2) })
    ok('C9 5 分钟间隔内不重试（不每分钟打接口）', out.due === 0 && Q.sends.length === 1)
    out = await M.tasks.scanDue(db, { now: bj(2026, 11, 7, 8, 6) })
    ok('C10 08:06 重试一次（凭据修好后即可在宽限期内补发）', out.due === 1 && Q.sends.length === 2)
    out = await M.tasks.scanDue(db, { now: bj(2026, 11, 7, 8, 11) })
    const r3 = await db('scheduled_tasks').findOne({ id: 'task_1' })
    ok('C11 第三次仍失败 ⇒ 占住计划键放弃，不会无限外呼',
      Q.sends.length === 3 && Number(r3.cronTries) === 3 && r3.lastRunKey === 'cron:2026-11-07 08:00')
    out = await M.tasks.scanDue(db, { now: bj(2026, 11, 7, 8, 16) })
    ok('C12 放弃后本计划时刻不再发', out.due === 0 && Q.sends.length === 3)
    Q.forceResult = null
  }
  {
    // 星期：历史记录把周日写成 0 ⇒ 归一成 7；周日发、周一不发
    const sunday = taskDb({ weekdays: [0] })
    Q.reset()
    const o1 = await M.tasks.scanDue(sunday, { now: bj(2026, 11, 8, 8, 0) })  // 2026-11-08 周日
    ok('C13 weekdays=[0] 归一后周日到点真发（旧版被过滤成「每天」或永不命中）',
      o1.due === 1 && o1.sent === 1, JSON.stringify(o1))
    const monday = taskDb({ weekdays: [7] })
    Q.reset()
    const o2 = await M.tasks.scanDue(monday, { now: bj(2026, 11, 9, 8, 0) })
    ok('C14 只选周日的任务在周一不推', o2.due === 0 && Q.sends.length === 0)
  }
  {
    const handlers = new Map()
    M.tasks.regAll((name, fn) => handlers.set(name, fn))
    const create = handlers.get('task/create'), update = handlers.get('task/update')
    ok('C15 handler 表真注册 task/create / task/update', typeof create === 'function' && typeof update === 'function')
    const badDb = taskDb()
    const bad = await create({ user: USER, payload: {
      name: '坏的', hour: '', minute: '30', weekdays: [],
      content: 'x', source: { type: 'text', content: 'x' }, targetGroups: ['G1'],
    }, coll: badDb })
    ok('C16 非法小时 ⇒ 400，不再静默存成 08:00',
      bad.ok === false && bad.code === 400 && /小时/.test(bad.message), JSON.stringify(bad))
    const goodDb = taskDb()
    const good = await create({ user: USER, payload: {
      name: '十点半', hour: 10, minute: 30, weekdays: [0, 1, 1, 9],
      content: 'x', source: { type: 'text', content: 'x' }, targetGroups: ['G1'],
    }, coll: goodDb })
    const made = (await goodDb('scheduled_tasks').find({}).toArray()).filter(x => x.name === '十点半')[0]
    ok('C17 10:30 原样落库；星期 0→7、去重、滤掉 9',
      good.ok === true && made && made.hour === 10 && made.minute === 30 &&
      JSON.stringify(made.weekdays) === JSON.stringify([7, 1]), JSON.stringify(made && made.weekdays))
    const badUp = await update({ user: USER, payload: { id: 'task_1', minute: '99' }, coll: taskDb() })
    ok('C18 编辑时非法分钟 ⇒ 400（不静默夹回 59）', badUp.ok === false && badUp.code === 400)
    const upDb = taskDb({ lastRunKey: 'cron:2026-11-07 08:00', cronTryKey: 'cron:2026-11-07 08:00', cronTries: 2 })
    const up = await update({ user: USER, payload: { id: 'task_1', hour: 11, minute: 5 }, coll: upDb })
    const after = await upDb('scheduled_tasks').findOne({ id: 'task_1' })
    ok('C19 改时刻后旧计划键/重试计数作废（否则新时刻当天被误判已发）',
      up.ok === true && after.hour === 11 && after.minute === 5 && after.lastRunKey === '' && after.cronTries === 0)
    const sameDb = taskDb({ lastRunKey: 'cron:2026-11-07 08:00', cronTryKey: '', cronTries: 0 })
    const same = await update({ user: USER, payload: { id: 'task_1', hour: 8, minute: 0, source: { type: 'text', content: '改文案' } }, coll: sameDb })
    const sameRow = await sameDb('scheduled_tasks').findOne({ id: 'task_1' })
    ok('C20 只改文案（表单仍提交原时刻）不清计划键，避免当天重复推送',
      same.ok === true && sameRow.lastRunKey === 'cron:2026-11-07 08:00' && sameRow.content === '改文案')
  }

  section('D. daily.scanDue：早报不再要求「恰好那一分钟」')
  {
    const db = dailyDb()
    Q.reset()
    let out = await M.daily.scanDue(db, { now: bj(2026, 11, 7, 8, 0) })
    ok('D1 计划 08:00 到点：due=1 sent=1，且绑定 APP1 凭据',
      out.due === 1 && out.sent === 1 && Q.sends.length === 1 && Q.sends[0].cred.appId === 'APP1', JSON.stringify(out))
    const cfg = await db('daily_report_cfg').findOne({ _id: 'cfg1' })
    ok('D2 成功写「计划日期+时刻」去重键与按日 lastSent',
      cfg.lastSentPlan.morning === '2026-11-07 08:00' && cfg.lastSent.morning === '2026-11-07')
    Q.reset()
    out = await M.daily.scanDue(db, { now: bj(2026, 11, 7, 8, 4) })
    ok('D3 同一计划时刻再 tick ⇒ 不发第二条', out.due === 0 && Q.sends.length === 0)
  }
  {
    const db = dailyDb()
    Q.reset()
    const out = await M.daily.scanDue(db, { now: bj(2026, 11, 7, 8, 12) })
    ok('D4 08:12 才恢复（错过 08:00 整分钟）仍补发一次 —— 旧写法这里 0 次',
      out.due === 1 && out.sent === 1 && Q.sends.length === 1, JSON.stringify(out))
    const db2 = dailyDb()
    Q.reset()
    const out2 = await M.daily.scanDue(db2, { now: bj(2026, 11, 7, 9, 0) })
    ok('D5 迟到一小时不补发（不把过时早安轰出去）', out2.due === 0 && Q.sends.length === 0)
  }
  {
    const db = dailyDb({ periods: [{ key: 'morning', name: '夜报', time: '23:58', enabled: true, modules: ['date'] }] })
    Q.reset()
    const out = await M.daily.scanDue(db, { now: bj(2026, 11, 8, 0, 2) })
    const cfg = await db('daily_report_cfg').findOne({ _id: 'cfg1' })
    ok('D6 23:58 的任务在次日 00:02 跨零点补发，计划日落在前一天',
      out.due === 1 && out.sent === 1 && cfg.lastSentPlan.morning === '2026-11-07 23:58',
      JSON.stringify({ out, plan: cfg.lastSentPlan }))
  }
  {
    const db = dailyDb()
    Q.reset()
    Q.forceResult = { ok: true, configured: false, data: { message_id: 'MOCK' }, note: 'MOCK 模式' }
    let out = await M.daily.scanDue(db, { now: bj(2026, 11, 7, 8, 0) })
    let cfg = await db('daily_report_cfg').findOne({ _id: 'cfg1' })
    ok('D7 发送失败不写成功键，只写 try 标记',
      out.failed === 1 && String(cfg.lastSentPlan.morning).indexOf('try:2026-11-07 08:00:') === 0)
    out = await M.daily.scanDue(db, { now: bj(2026, 11, 7, 8, 2) })
    ok('D8 5 分钟内节流，不每分钟重试', out.due === 0 && Q.sends.length === 1)
    cfg = await db('daily_report_cfg').findOne({ _id: 'cfg1' })
    Q.forceResult = null
    out = await M.daily.scanDue(db, { now: bj(2026, 11, 7, 8, 6) })
    ok('D9 凭据恢复后 08:06 重试成功，且成功键覆盖 try 标记',
      out.due === 1 && out.sent === 1 && Q.sends.length === 2, JSON.stringify(out))
    cfg = await db('daily_report_cfg').findOne({ _id: 'cfg1' })
    ok('D10 成功键落库，之后不再重复', cfg.lastSentPlan.morning === '2026-11-07 08:00')
  }
  {
    const db = dailyDb()
    const handlers = new Map()
    M.daily.regAll((name, fn) => handlers.set(name, fn))
    const send = handlers.get('daily_report2/send')
    // 模拟 /api 已绑定同一台机器人：不重复查库也能发
    await fakeQQ.withBotCredential({ appId: 'APP1', secret: 'SEC1', source: 'bot' }, async () => {
      Q.reset(); Q.ctx = { appId: 'APP1', secret: 'SEC1', source: 'bot' }
      const res = await send({ user: USER, payload: { groupId: 'G1' }, coll: db })
      ok('D11 手动发送不回归（复用 /api 上下文，真发成功）', res && res.ok === true, JSON.stringify(res))
      Q.ctx = null
    })
    Q.reset()
  }

  section('E. keyword.scanDue：关键词定时推送同样按订阅自己的凭据发送')
  {
    const db = makeDb({
      keyword_subs: [{ _id: 'S1', botAppId: 'APP1', keywords: ['热点'], sources: ['sina_news'], pushTo: 'group', groupOpenid: 'G1', enabled: true, cron: '' }],
      user_bots: [BOT],
      bot_config: [{ appId: 'APP1', type: 'keyword_subscribe', enabled: true, maxItems: 5 }],
    })
    Q.reset()
    const out = await M.keyword.scanDue(db, { now: bj(2026, 11, 7, 8, 0), force: true })
    ok('E1 定时关键词真发成功（pushed=1），绑定 APP1 凭据',
      out.pushed === 1 && Q.sends.length === 1 && Q.sends[0].cred.appId === 'APP1', JSON.stringify(out))
    const db2 = makeDb({
      keyword_subs: [{ _id: 'S1', botAppId: 'APP1', keywords: ['热点'], sources: ['sina_news'], pushTo: 'group', groupOpenid: 'G1', enabled: true, cron: '' }],
      user_bots: [],
    })
    Q.reset()
    const out2 = await M.keyword.scanDue(db2, { now: bj(2026, 11, 7, 8, 0), force: true })
    ok('E2 缺凭据 ⇒ 判失败且一条 QQ 都不发', out2.failed === 1 && Q.sends.length === 0, JSON.stringify(out2))
  }

  section('F. 自证有牙齿：把凭据绑定换成「永远放行」，同一批样本必须变回 MOCK 失败')
  {
    M = loadActions(true)
    const db = taskDb()
    Q.reset()
    const out = await M.tasks.scanDue(db, { now: bj(2026, 11, 7, 8, 0) })
    const log = (await db('task_logs').find({}).toArray())[0]
    ok('F1 去掉绑定后 08:00 又变成「未发送 / MOCK」（正是用户截图里的故障）',
      out.failed === 1 && Q.sends.length === 1 && Q.sends[0].cred === null &&
      log && /MOCK/.test(String((log.results[0] || {}).reason || '')), JSON.stringify(out))
    ok('F2 没有绑定动作发生（证明 C1 的绿不是假 QQ 自己发的）', Q.binds.length === 0)
  }

  console.log('\n' + (fail === 0
    ? '全部通过：' + pass + ' / ' + pass
    : '失败 ' + fail + ' 条，通过 ' + pass + ' 条'))
  process.exit(fail === 0 ? 0 : 1)
})().catch(e => {
  console.error('守卫异常：', e && e.stack || e)
  process.exit(1)
})
