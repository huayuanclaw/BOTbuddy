'use strict'
// 定点守卫：仪表盘「今日消息」卡片与明细弹窗必须同源同值（2026-11-09）。
//
// 报障：卡片显示 19 条，点开弹窗 0 条。真实库诊断结论：
//   overview 数的是 bot_logs 近 24h 运行日志（19 条全是 services/toggle 等 API 操作）；
//   messages 只读 c2c_messages / group_messages 的真实 QQ 消息（近 24h 为 0）。
//   两个 action 各算各的 ⇒ 数字与明细天然对不上，弹窗必然空白。
//
// 本守卫用 TypeScript 编译器真剔注释（避免注释自命中的假绿），
// 用 vm 真跑 server/src/actions/dashboard.js 的两个 handler（假库），
// 用 TSX 真编译 + React.createElement 渲染树验证前端如实标注来源，
// 最后用变异测试证明每条判据都能翻红。
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ROOT = path.join(__dirname, '..')
const ts = require(path.join(ROOT, 'desktop', 'node_modules', 'typescript'))

const P = {
  dash: 'server/src/actions/dashboard.js',
  common: 'server/src/actions/_common.js',
  page: 'desktop/src/pages/dashboard/Dashboard.page.tsx',
  css: 'desktop/src/global.css'
}
const R = k => fs.readFileSync(path.join(ROOT, P[k]), 'utf8')
const SRC = { dash: R('dash'), page: R('page'), css: R('css') }

let failures = 0, passed = 0
function ok(label, cond, extra) {
  if (cond) { passed++; console.log('  OK   ' + label); return true }
  failures++
  console.log('  FAIL ' + label + (extra === undefined ? '' : '  ' + JSON.stringify(extra)))
  return false
}

// 用 TS 解析器收集真实注释区间后剔除：既不改源码原文（引号、单行 if、中文都保留），
// 也不会把注释里的旧写法当成命中。区间必须去重：多个节点的 pos 会指向同一段注释。
function stripComments(src, fileName) {
  const sf = ts.createSourceFile(fileName, src, ts.ScriptTarget.Latest, true,
    fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.JS)
  const seen = new Set(), ranges = []
  const collect = pos => {
    for (const r of ts.getLeadingCommentRanges(sf.text, pos) || []) {
      const k = r.pos + '|' + r.end
      if (!seen.has(k)) { seen.add(k); ranges.push([r.pos, r.end]) }
    }
  }
  const walk = n => { collect(n.pos); ts.forEachChild(n, walk) }
  walk(sf); collect(sf.end)
  let out = src
  for (const [a, b] of ranges.sort((x, y) => y[0] - x[0])) out = out.slice(0, a) + out.slice(b)
  return out
}
// 第二条独立通道：编译器 removeComments，用于 A0 交叉自证（它输出会转义中文，
// 因此不能拿来做中文契约断言，只用来证明「注释确实被删、关键 token 确实还在」）。
function tsClean(src, fileName) {
  return ts.transpileModule(src, {
    fileName,
    compilerOptions: {
      target: ts.ScriptTarget.ES2019, module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.React, allowJs: true, removeComments: true
    }
  }).outputText
}
const CODE = {
  dash: stripComments(SRC.dash, 'dashboard.js'),
  page: stripComments(SRC.page, 'Dashboard.page.tsx')
}

/* ═════════════ A. 源码契约 ═════════════ */
console.log('\n=== A. 源码契约（TS 解析器剔注释，编译器通道交叉自证） ===')
const tsDash = tsClean(SRC.dash, 'dashboard.js')
const tsPage = tsClean(SRC.page, 'Dashboard.page.tsx')
ok('A0 剔注释双通道交叉自证：注释文字被真删、关键 token 仍在',
  CODE.dash.indexOf('报障：仪表盘卡片显示') < 0 &&
  tsDash.indexOf('报障：仪表盘卡片显示') < 0 &&
  tsPage.indexOf('旧版 messagesModal') < 0 &&
  CODE.dash.indexOf('collectTodayEntries') >= 0 &&
  tsDash.indexOf('collectTodayEntries') >= 0 &&
  CODE.dash.indexOf("reg('dashboard/messages'") >= 0 &&
  CODE.page.indexOf('运行与入站事件') >= 0)

ok('A1 唯一真源：overview 与 messages 都调 collectTodayEntries',
  (CODE.dash.match(/await collectTodayEntries\(/g) || []).length === 2 &&
  /async function collectTodayEntries\(/.test(CODE.dash),
  { calls: (CODE.dash.match(/await collectTodayEntries\(/g) || []).length })

ok('A2 卡片数字只取同源条目数，不再数 bot_logs 日志条数',
  CODE.dash.indexOf('const todayMessages = todayEntries.length') >= 0 &&
  CODE.dash.indexOf('const todayMessages = todayLogs.length') < 0 &&
  CODE.dash.indexOf("todaySrc: 'entries'") >= 0)

const msgBlock = CODE.dash.slice(CODE.dash.indexOf("reg('dashboard/messages'"),
  CODE.dash.indexOf("reg('dashboard/commands'"))
ok('A3 弹窗明细只读同源条目，不再另起一套 c2c/group 查询',
  msgBlock.indexOf('const all = await collectTodayEntries(coll, user, since24h)') >= 0 &&
  msgBlock.indexOf('const allTotal = all.length') >= 0 &&
  msgBlock.indexOf("coll('c2c_messages')") < 0 &&
  msgBlock.indexOf("coll('group_messages')") < 0)

ok('A4 归属 fail-closed：运行日志按双键，消息按 ownedAppIds 精筛，时间窗口统一',
  CODE.dash.indexOf("readRows(coll, 'bot_logs', s)") >= 0 &&
  CODE.dash.indexOf('async function ownedAppIds') >= 0 &&
  CODE.dash.indexOf("coll('user_bots').findOne(q)") >= 0 &&
  CODE.dash.indexOf('if (!Number.isFinite(t) || t < since) return') >= 0 &&
  CODE.dash.indexOf('const since24h = Date.now() - 86400000') >= 0)

ok('A5 运行事件标真实来源，绝不伪装成 QQ 消息',
  CODE.dash.indexOf("push('bot_logs', 'runtime', '运行事件'") >= 0 &&
  CODE.dash.indexOf("{ type: 'runtime', label: '运行事件'") >= 0 &&
  CODE.dash.indexOf("kind: m.kind") >= 0)

ok('A6 前端如实标注四项统计、来源口径与四类标签',
  CODE.page.indexOf('运行与入站事件') >= 0 &&
  CODE.page.indexOf('与卡片数字同源') >= 0 &&
  CODE.page.indexOf('不是 QQ 聊天消息') >= 0 &&
  CODE.page.indexOf('近 24 小时暂无消息与事件') >= 0 &&
  CODE.page.indexOf("m.scene === 'runtime' ? '运行' : '事件'") >= 0)

ok('A7 运行 / 入站两类标签有纸语样式，不新增彩色 emoji',
  SRC.css.indexOf('.msg-tag-event') >= 0 &&
  SRC.css.indexOf('.msg-tag-runtime') >= 0 &&
  SRC.css.indexOf('.msg-scope-note') >= 0 &&
  /var\(--accent-soft\)/.test(SRC.css))

/* ═════════════ 假库与 vm 真跑夹具 ═════════════ */
const OWN = 'u_today_test', BOT = '1903408736', OTHER = 'u_other', OTHER_BOT = '1903409999'
const NOW = Date.now()
const at = mins => new Date(NOW - mins * 60000).toISOString()

function matchRows(rows, q) {
  return (rows || []).filter(r => Object.keys(q || {}).every(k => {
    const c = q[k], v = r[k]
    if (c && typeof c === 'object' && !Array.isArray(c) && !(c instanceof Date)) {
      return Object.keys(c).every(op => {
        if (op === '$in') return c[op].indexOf(v) >= 0
        if (op === '$ne') return v !== c[op]
        if (op === '$gte') return v >= c[op]
        if (op === '$gt') return v > c[op]
        if (op === '$lte') return v <= c[op]
        return false
      })
    }
    return v === c
  }))
}
function fakeDb(store) {
  return name => ({
    find(q) { return { toArray: async () => matchRows(store[name], q) } },
    findOne: async q => matchRows(store[name], q)[0] || null
  })
}
function baseStore() {
  return {
    bot_logs: [
      { _id: 'L1', ownerUserId: OWN, botAppId: BOT, level: 'INFO', action: 'api:services/toggle', message: '执行操作 services/toggle：已开启：menu', _createTime: at(10) },
      { _id: 'L2', ownerUserId: OWN, botAppId: BOT, level: 'INFO', action: 'api:mybot/verify', message: '凭证校验通过', _createTime: at(20) },
      { _id: 'L3', ownerUserId: OWN, botAppId: BOT, level: 'INFO', action: 'command', message: '执行命令 精选好物', _createTime: at(30) },
      { _id: 'LX_OTHER', ownerUserId: OTHER, botAppId: BOT, action: 'api:x', message: '他人日志', _createTime: at(5) },
      { _id: 'LX_BOT', ownerUserId: OWN, botAppId: OTHER_BOT, action: 'api:x', message: '别的机器人', _createTime: at(5) },
      { _id: 'LX_OLD', ownerUserId: OWN, botAppId: BOT, action: 'api:x', message: '过期日志', _createTime: at(2000) },
      { _id: 'LX_DEMO', ownerUserId: 'admin', botAppId: 'bot_demo_1', action: 'api:x', message: '演示机器人', _createTime: at(5) }
    ],
    webhook_events: [
      { _id: 'W1', ownerUserId: OWN, botAppId: BOT, t: 'GROUP_MSG', receivedAt: at(40), handled: true },
      { _id: 'W2', ownerUserId: OWN, botAppId: OTHER_BOT, t: 'GROUP_MSG', receivedAt: at(41), handled: true },
      { _id: 'W3', ownerUserId: OWN, botAppId: BOT, t: 'OLD', receivedAt: at(3000), handled: true }
    ],
    group_messages: [
      { _id: 'G1', botAppId: BOT, appId: BOT, direction: 'in', cleanContent: '花园浇水', createdAt: at(50) },
      { _id: 'G2', botAppId: BOT, appId: BOT, direction: 'out', cleanContent: '已回复内容', createdAt: at(51) },
      { _id: 'G3', botAppId: OTHER_BOT, appId: OTHER_BOT, cleanContent: '别的机器人', createdAt: at(52) },
      { _id: 'G4', botAppId: BOT, cleanContent: '过期消息', createdAt: at(4000) }
    ],
    c2c_messages: [
      { _id: 'C1', botAppId: BOT, appId: BOT, cleanContent: '私聊内容', createdAt: at(60) },
      { _id: 'C2', appId: BOT, cleanContent: '只写 appId 的历史行', createdAt: at(61) }
    ],
    user_bots: [{ ownerUserId: OWN, appId: BOT, botAppId: BOT, isActive: true, nickname: '花园小助手' }],
    known_groups: [], bot_config: [], ai_config: [], scheduled_tasks: []
  }
}

function loadHandlers(dashSrc) {
  const handlers = {}
  const common = require(path.join(ROOT, P.common))
  const sandbox = {
    module: { exports: {} }, exports: {},
    require: id => {
      if (id === '../db') return {}
      if (id === '../qqClient') return { configured: false }
      if (id === './_common') return common
      throw new Error('未打桩的模块: ' + id)
    },
    console, Date, Math, Set, Map, JSON, Promise, Object, Array, String, Number, RegExp, Error,
    isNaN, parseInt, parseFloat
  }
  vm.createContext(sandbox)
  vm.runInContext(dashSrc, sandbox, { filename: 'dashboard.js' })
  sandbox.module.exports.regAll((name, fn) => { handlers[name] = fn })
  return handlers
}
const USER = { uid: OWN, botAppId: BOT }
function ctxOf(store, payload) {
  return { payload: payload || {}, user: USER, coll: fakeDb(store) }
}

async function probe(dashSrc, store) {
  const h = loadHandlers(dashSrc)
  const s = store || baseStore()
  const ov = await h['dashboard/overview'](ctxOf(s))
  const ms = await h['dashboard/messages'](ctxOf(s, { page: 1, size: 50, scene: 'all' }))
  return {
    ov, ms,
    card: ov.data.stats.todayMessages,
    total: ms.data.allTotal,
    list: ms.data.list.length,
    scenes: ms.data.scenes,
    events: ms.data.events,
    kinds: ms.data.list.map(x => x.kind),
    same: ov.data.stats.todayMessages === ms.data.allTotal && ms.data.allTotal === ms.data.list.length
  }
}
const SIG = p => [p.card, p.total, p.list, p.scenes.group, p.scenes.c2c, p.scenes.event, p.scenes.runtime].join('|')

/* ═════════════ 前端 TSX 真编译夹具 ═════════════ */
let callImpl = async () => ({ ok: true, data: {} })
function frontWorld(pageSrc) {
  let captured = null
  const React = {
    createElement(type, props) {
      const children = Array.prototype.slice.call(arguments, 2)
      return { type, props: props || {}, children: children.reduce((a, c) => a.concat(c), []).filter(c => c !== null && c !== undefined && c !== false && c !== true) }
    },
    Fragment: 'fragment'
  }
  const out = ts.transpileModule(pageSrc, {
    fileName: 'Dashboard.page.tsx',
    compilerOptions: {
      target: ts.ScriptTarget.ES2019, module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.React, esModuleInterop: true
    }
  }).outputText
  const exp = {}
  const sandbox = {
    module: { exports: exp }, exports: exp, React,
    require: id => {
      if (id === 'react') return React
      if (id === '@/wx/page-runtime') return { Page: spec => { captured = spec; return spec } }
      if (id === '@/wx') return { wx: { navigateTo() {}, showToast() {} } }
      if (id === '@/lib/api') return { call: (...a) => callImpl(...a) }
      if (id === '@/components/Icon') return { Icon: 'icon' }
      throw new Error('未打桩的模块: ' + id)
    },
    console, Date, Math, Set, Map, JSON, Promise, Object, Array, String, Number, RegExp, Error,
    isNaN, parseInt, parseFloat, setTimeout, clearTimeout
  }
  vm.createContext(sandbox)
  vm.runInContext(out, sandbox, { filename: 'Dashboard.page.js' })
  if (!captured || typeof captured.render !== 'function') throw new Error('未捕获到 DashboardPage 的 render')
  return { spec: captured, exp }
}
function allText(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(allText).join(' ')
  if (typeof node === 'object') return allText(node.children || [])
  return ''
}
function nodesOf(node, out) {
  out = out || []
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) { for (const n of node) nodesOf(n, out); return out }
  if (node.children) { out.push(node); for (const c of node.children) nodesOf(c, out) }
  return out
}
function fullData(spec, patch) {
  return Object.assign({}, spec.data, {
    loading: false, bot: null,
    stats: {
      todayMessages: 8, todayCommands: 1, errors1h: 0, activeUsers: 1, activeGroups: 1,
      broadcastGroups: 0, pendingEvents: 0, modulesEnabled: '9/9', mode: 'websocket',
      tokenAge: '--', _updateTime: new Date(NOW)
    },
    viz: { msgH: [], cmdH: [], errPct: 3, modulePct: 0, groupPct: 0, pending: 0 },
    health: { cls: '', text: '运行正常' }, wsChip: { cls: '', text: 'WebSocket 在线' },
    activeModal: { visible: false, list: [], total: 0 },
    modulesModal: { visible: false, list: [], total: 0 },
    commandsModal: Object.assign({}, spec.data.commandsModal, { visible: false })
  }, patch || {})
}
function renderOf(spec, data) {
  return spec.render(Object.assign({}, spec, { data }))
}

/* ═════════════ V. 变异锚点（逐字且唯一） ═════════════ */
function V(src, from, to, label) {
  const n = src.split(from).length - 1
  if (n !== 1) throw new Error('变异锚点不唯一或不存在: ' + label + ' count=' + n)
  return src.replace(from, to)
}

async function main() {
  /* ── B. 后端真跑 ── */
  console.log('\n=== B. 后端两个 action 假库真跑 ===')
  const base = await probe(SRC.dash)
  ok('B1 卡片数字与弹窗 allTotal、列表条数严格相等', base.same,
    { card: base.card, allTotal: base.total, list: base.list })
  ok('B2 8 条真值全部进弹窗：3 运行 + 1 入站 + 2 群 + 2 单聊',
    base.total === 8 && base.list === 8 && base.card === 8 &&
    base.scenes.runtime === 3 && base.scenes.event === 1 &&
    base.scenes.group === 2 && base.scenes.c2c === 2, base.scenes)
  ok('B3 只写 appId 的历史消息也能捞到，同时写两个字段的不重复计数',
    base.ms.data.list.some(x => x.text.indexOf('只写 appId') >= 0) &&
    base.ms.data.list.filter(x => x.text.indexOf('花园浇水') >= 0).length === 1)
  ok('B4 他人日志 / 别的机器人 / 演示机器人 / 过期数据一律不入账',
    !base.ms.data.list.some(x => /他人日志|别的机器人|演示机器人|过期/.test(x.text)))
  ok('B5 运行事件带真实来源与文案，不冒充 QQ 消息正文',
    base.kinds.filter(k => k === '运行事件').length === 3 &&
    base.ms.data.list.some(x => x.scene === 'runtime' && x.source === 'bot_logs' && x.text.indexOf('services/toggle') >= 0))
  ok('B6 第四项统计是入站与运行事件之和，且分项可核对',
    base.events.total === 4 && base.events.inbound === 1 && base.events.runtime === 3,
    base.events)

  const hBase = loadHandlers(SRC.dash)
  const s0 = baseStore()
  const grp = await hBase['dashboard/messages'](ctxOf(s0, { page: 1, size: 50, scene: 'group' }))
  const c2c = await hBase['dashboard/messages'](ctxOf(s0, { page: 1, size: 50, scene: 'c2c' }))
  ok('B7 场景筛选只过滤列表，allTotal 仍是同源总数',
    grp.data.list.length === 2 && c2c.data.list.length === 2 &&
    grp.data.allTotal === 8 && c2c.data.allTotal === 8)
  // size 下限为 10，所以真要测分页必须造超过 10 条的真实数据
  const pagedStore = baseStore()
  for (let i = 0; i < 12; i++) {
    pagedStore.bot_logs.push({ _id: 'P' + i, ownerUserId: OWN, botAppId: BOT,
      action: 'api:x', message: '补页日志 ' + i, _createTime: at(70 + i) })
  }
  const paged = await hBase['dashboard/messages'](ctxOf(pagedStore, { page: 1, size: 10, scene: 'all' }))
  ok('B8 分页不丢数：20 条时第一页 10 条、hasMore 为真、allTotal 仍 20',
    paged.data.list.length === 10 && paged.data.hasMore === true && paged.data.allTotal === 20,
    { list: paged.data.list.length, hasMore: paged.data.hasMore, allTotal: paged.data.allTotal })
  const noBot = await hBase['dashboard/messages']({ payload: {}, user: { uid: OWN, botAppId: '' }, coll: fakeDb(s0) })
  const noBotOv = await hBase['dashboard/overview']({ payload: {}, user: { uid: OWN, botAppId: '' }, coll: fakeDb(s0) })
  ok('B9 缺 botAppId 时 fail-closed，且卡片与弹窗仍一致',
    noBot.data.allTotal === 0 && noBot.data.list.length === 0 &&
    noBotOv.data.stats.todayMessages === 0)
  const anon = await hBase['dashboard/messages']({ payload: {}, user: null, coll: fakeDb(s0) })
  ok('B10 未登录被 guard 挡住', anon.ok === false && anon.code === 401)
  const noRobot = baseStore(); noRobot.user_bots = []
  const nr = await probe(SRC.dash, noRobot)
  // 缺 user_bots 时仍按登录态里的 user.botAppId 精筛（不是回退 env 或演示机器人），
  // 所以本 bot 的消息照常入账，运行日志更不该凭空消失。
  ok('B11 user_bots 缺记录时不丢运行日志、不串他人数据，卡片与弹窗仍一致',
    nr.card === 8 && nr.total === 8 && nr.same && nr.scenes.runtime === 3 &&
    nr.scenes.group === 2 && nr.scenes.c2c === 2 &&
    !nr.ms.data.list.some(x => /他人日志|别的机器人|演示机器人|过期/.test(x.text)),
    { card: nr.card, total: nr.total })

  /* ── C. 前端渲染树 ── */
  console.log('\n=== C. TSX 真编译渲染树 ===')
  const { spec } = frontWorld(SRC.page)
  const list4 = [
    { timeText: '12:24', scene: 'runtime', source: 'bot_logs', kind: '运行事件', text: '执行操作 services/toggle：已开启：menu' },
    { timeText: '12:20', scene: 'event', source: 'webhook_events', kind: '入站事件', text: '平台事件 GROUP_MSG' },
    { timeText: '12:18', scene: 'group', source: 'group_messages', kind: '群消息', text: '花园浇水' },
    { timeText: '12:16', scene: 'c2c', source: 'c2c_messages', kind: '单聊消息', text: '私聊内容' }
  ]
  const mm = Object.assign({}, spec.data.messagesModal, {
    visible: true, loading: false, error: '', list: list4, total: 4, allTotal: 19,
    scenes: { group: 1, c2c: 1, channel: 0, other: 0, event: 1, runtime: 1 },
    events: { total: 19, byType: [] }, scene: 'all', page: 1, hasMore: false
  })
  const tree = renderOf(spec, fullData(spec, { stats: Object.assign({}, fullData(spec).stats, { todayMessages: 19 }), messagesModal: mm }))
  const text = allText(tree)
  const nodeList = nodesOf(tree)
  ok('C1 弹窗真渲染：卡片 19 与弹窗 allTotal 19 同时可见',
    text.indexOf('19') >= 0 && nodeList.some(n => String((n.props && n.props.className) || '') === 'msg-summary'))
  ok('C2 第四项统计按真实口径标注「运行与入站事件」', text.indexOf('运行与入站事件') >= 0 && text.indexOf('消息') >= 0)
  ok('C3 口径说明明确写出「不是 QQ 聊天消息」',
    text.indexOf('与卡片数字同源') >= 0 && text.indexOf('不是 QQ 聊天消息') >= 0 &&
    nodeList.some(n => String((n.props && n.props.className) || '') === 'msg-scope-note'))
  ok('C4 四类来源标签都在渲染树里，运行事件不显示为「其他」',
    text.indexOf('运行') >= 0 && text.indexOf('事件') >= 0 &&
    nodeList.some(n => String((n.props && n.props.className) || '') === 'msg-tag msg-tag-runtime') &&
    nodeList.some(n => String((n.props && n.props.className) || '') === 'msg-tag msg-tag-event'))
  const emptyTree = renderOf(spec, fullData(spec, {
    messagesModal: Object.assign({}, mm, { list: [], total: 0, allTotal: 0 })
  }))
  ok('C5 空态文案改成近 24 小时口径，不再说「今日暂无可展示的消息」',
    allText(emptyTree).indexOf('近 24 小时暂无消息与事件') >= 0 &&
    allText(emptyTree).indexOf('今日暂无可展示的消息') < 0)

  /* ── D. 控制器闭环：后端真响应 → _loadMessages → 渲染树 ── */
  console.log('\n=== D. 后端真响应喂给前端控制器 ===')
  const be = await hBase['dashboard/messages'](ctxOf(baseStore(), { page: 1, size: 50, scene: 'all' }))
  const ov = await hBase['dashboard/overview'](ctxOf(baseStore()))
  callImpl = async () => ({ ok: true, data: be.data })
  const inst = Object.assign({}, spec, {
    data: fullData(spec, {
      stats: Object.assign({}, fullData(spec).stats, { todayMessages: ov.data.stats.todayMessages }),
      messagesModal: Object.assign({}, spec.data.messagesModal, { visible: true, loading: true })
    })
  })
  inst.setData = function (patch) {
    this.data = Object.assign({}, this.data, patch)
  }
  await inst._loadMessages(1)
  const closed = renderOf(spec, inst.data)
  const closedText = allText(closed)
  ok('D1 点开弹窗后列表真渲染出 8 条，loading 落地',
    inst.data.messagesModal.list.length === 8 &&
    inst.data.messagesModal.loading === false &&
    inst.data.messagesModal.allTotal === 8)
  ok('D2 卡片数字、allTotal、渲染出的条目数三者一致',
    inst.data.stats.todayMessages === 8 && closedText.indexOf('已加载全部') >= 0,
    { card: inst.data.stats.todayMessages, allTotal: inst.data.messagesModal.allTotal })
  ok('D3 运行事件条目在弹窗里带「运行」标签，不是空白',
    closedText.indexOf('services/toggle') >= 0 &&
    nodesOf(closed).some(n => String((n.props && n.props.className) || '') === 'msg-tag msg-tag-runtime'))

  /* ── E. 变异翻红 ── */
  console.log('\n=== E. 变异测试（每组必须翻红） ===')
  const baseSig = SIG(base)
  const mutations = [
    ['M1 卡片回旧口径只数 bot_logs', SRC.dash,
      'const todayMessages = todayEntries.length', 'const todayMessages = todayLogs.length'],
    ['M2 弹窗改回空数组', SRC.dash,
      'const all = await collectTodayEntries(coll, user, since24h)', 'const all = []'],
    ['M3 丢掉运行事件来源', SRC.dash,
      "for (const r of await readRows(coll, 'bot_logs', s)) {", 'for (const r of []) {'],
    ['M4 去掉 24 小时窗口', SRC.dash,
      'if (!Number.isFinite(t) || t < since) return', 'if (!Number.isFinite(t)) return'],
    ['M5 运行日志伪装成 QQ 群消息', SRC.dash,
      "push('bot_logs', 'runtime', '运行事件',", "push('bot_logs', 'group', '群消息',"],
    ['M6 运行日志跨账号查全表', SRC.dash,
      "readRows(coll, 'bot_logs', s)", "readRows(coll, 'bot_logs', {})"],
    ['M7 allTotal 写成 0', SRC.dash,
      'const allTotal = all.length', 'const allTotal = 0'],
    ['M8 入站事件不统计', SRC.dash,
      'total: scenes.event + scenes.runtime,', 'total: 0,']
  ]
  for (const [label, src, from, to] of mutations) {
    const v = V(src, from, to, label)
    const p = await probe(v)
    ok(label + ' → 数字或分类探针翻红', SIG(p) !== baseSig || p.events.total !== base.events.total,
      { base: baseSig, mutated: SIG(p), events: p.events.total })
  }
  // 前端变异：两类标签与统计口径被改回去，渲染树判据必须翻红
  {
    const v = V(SRC.page, "m.scene === 'runtime' ? '运行' : '事件'",
      "m.scene === 'runtime' ? '其他' : '其他'", 'M9 前端隐藏来源标签')
    const w = frontWorld(v)
    const t = renderOf(w.spec, fullData(w.spec, { messagesModal: mm }))
    // 说明行与第四项统计也含「运行」，必须只看真正的 tag 节点文本
    const tagTexts = nodesOf(t)
      .filter(n => String((n.props && n.props.className) || '') === 'msg-tag msg-tag-runtime')
      .map(n => allText(n))
    ok('M9 运行 / 事件标签改回「其他」→ 来源标注判据翻红',
      allText(t).indexOf('不是 QQ 聊天消息') >= 0 &&
      tagTexts.length > 0 && tagTexts.every(x => x.indexOf('运行') < 0) &&
      tagTexts.indexOf('其他') >= 0, tagTexts)
  }
  {
    const v = V(SRC.page, '运行与入站事件', '入站事件', 'M10 第四项统计口径改回旧文案')
    const w = frontWorld(v)
    const t = allText(renderOf(w.spec, fullData(w.spec, { messagesModal: mm })))
    ok('M10 第四项统计改回「入站事件」→ 口径判据翻红',
      t.indexOf('运行与入站事件') < 0 && t.indexOf('入站事件') >= 0)
  }
  {
    const v = V(SRC.page, '与卡片数字同源', '与卡片数字无关', 'M11 去掉同源声明')
    const w = frontWorld(v)
    const t = allText(renderOf(w.spec, fullData(w.spec, { messagesModal: mm })))
    ok('M11 同源声明被改掉 → 口径判据翻红',
      t.indexOf('与卡片数字同源') < 0 && t.indexOf('与卡片数字无关') >= 0)
  }

  console.log('\n' + (failures === 0
    ? '✅ 全部通过 —— ' + passed + ' 通过 / 0 失败'
    : '❌ ' + passed + ' 通过 / ' + failures + ' 失败'))
  process.exit(failures ? 1 : 0)
}

main().catch(e => { console.error('守卫异常:', e && e.stack || e); process.exit(1) })
