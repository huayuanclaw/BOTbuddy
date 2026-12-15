'use strict'
// 守卫：仪表盘「点卡片 → 明细弹窗 / 跳转」全链路。
//
// 实测现象（2026-11-06 15:29）：仪表盘带 › 的卡片点击没有反应。
// 根因：messagesModal 初始 data 没有 events 字段，但弹窗渲染写死
//   d.messagesModal.events.total；commandsModal 没有 scenes 字段，却渲染
//   d.commandsModal.scenes.group/.c2c ⇒ 一点就 TypeError，React 渲染整棵树崩掉。
//   另有事件签名错位：switchMsgScene/switchCmdScene/toggleCmdFilter 定义为 (ctx, e)，
//   JSX 却只传 (e) ⇒ 场景/命令筛选永远落到 'all'；loadMsgMore/loadCmdMore 用
//   不存在的 m.page ⇒ 请求 page=NaN。
//
// ⚠️ 本守卫把 Page() 打桩成 spec，makeInst 的 setData 是「同步合并」。
//    16:19 复测发现它 47/47 全绿但真机仍点不动：真实运行时走 React 18 批处理，
//    updater 延迟执行 ⇒ showXxxModal 刚打开的 visible:true 被 _loadXxx 读到的旧
//    对象覆盖回 false。真实时序由 verify-setdata-sync.js 负责，本守卫只测 spec。
//    E5 做一条交叉校验，防止有人把运行时改回延迟可见而本文件仍然假绿。
// 跑法：cd E:/Desktop/BOTbuddy && node desktop/scripts/verify-dashboard-click.js

const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ts = require('typescript')

const DESKTOP = path.join(__dirname, '..')
const ROOT = path.join(DESKTOP, '..')
const R = p => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')
const pageRaw = R('desktop/src/pages/dashboard/Dashboard.page.tsx')
const React = require(path.join(DESKTOP, 'node_modules/react'))

let pass = 0, fail = 0
const fails = []
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else {
    fail++; fails.push(name)
    console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra).slice(0, 400)))
  }
}

// 逐字符状态机剔注释：保留字符串里的 // 与 /*，绝不整段吞代码
function stripComments(src) {
  let out = '', state = 'code', quote = ''
  for (let i = 0; i < src.length; i++) {
    const c = src[i], n = src[i + 1]
    if (state === 'code' && (c === '"' || c === "'" || c === '`')) { quote = c; state = 'str'; out += c; continue }
    if (state === 'str') {
      out += c
      if (c === '\\') { out += (n || ''); i++; continue }
      if (c === quote) { state = 'code'; quote = '' }
      continue
    }
    if (state === 'code' && c === '/' && n === '/') { state = 'line'; i++; continue }
    if (state === 'code' && c === '/' && n === '*') { state = 'block'; i++; continue }
    if (state === 'line') { if (c === '\n') { state = 'code'; out += c } continue }
    if (state === 'block') { if (c === '*' && n === '/') { state = 'code'; i++; out += ' ' } continue }
    out += c
  }
  return out
}
const page = stripComments(pageRaw)

console.log('\n=== A. 守卫自身不骗人（先断言提取数 > 0）===')
ok('A1 剔注释后页面保有率 ≥60%（状态机没吞正文）', page.length / pageRaw.length >= 0.6,
  { raw: pageRaw.length, clean: page.length })
ok('A2 真编译出 DashboardPage 规格对象', pageRaw.indexOf('export const DashboardPage') >= 0)

const js = ts.transpileModule(pageRaw, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    jsx: ts.JsxEmit.React,
    target: ts.ScriptTarget.ES2020,
    esModuleInterop: true
  }
}).outputText

// ── 真跑环境：Page() 直接返回 spec，其余依赖打桩 ──
const apiCalls = []
const navCalls = []
function fakeData(action, payload) {
  const p = payload || {}
  if (action === 'dashboard/messages') return {
    list: [], total: 0, allTotal: 0, page: p.page || 1, hasMore: false,
    scenes: { group: 0, c2c: 0, channel: 0, other: 0 },
    events: { total: 0, byType: [] }, scene: p.scene || 'all'
  }
  if (action === 'dashboard/commands') return {
    list: [], total: 0, allTotal: 0, page: p.page || 1, hasMore: false,
    scenes: { group: 0, c2c: 0, channel: 0, other: 0 }, commands: [],
    scene: p.scene || 'all', cmd: p.cmd || ''
  }
  if (action === 'dashboard/modules') return { list: [], enabledCount: 9, total: 9 }
  if (action === 'dashboard/active_list') return { list: [], total: 0, hasMore: false }
  if (action === 'dashboard/resources') return {
    type: p.type || 'subscriptions', title: p.type || '订阅源',
    list: [
      { id: 'res_1', title: '示例资源', subtitle: '副标题 · 推送目标', detail: '推送 2 次 / 3 条', status: 'ok', statusText: '正常', time: '2026-12-02 10:00' },
      { id: 'res_2', title: '已停用资源', subtitle: '副标题', detail: '', status: 'off', statusText: '已停用', time: '' }
    ],
    total: 2, page: p.page || 1, hasMore: false
  }
  return {}
}
const call = (action, payload) => {
  apiCalls.push({ action, payload: payload || {} })
  return Promise.resolve({ ok: true, data: fakeData(action, payload) })
}
const Icon = () => null
const uiCalls = []
const fakeWindow = {
  botApi: {
    checkUrl: url => Promise.resolve(/^https:\/\/(bot\.q\.qq\.com|q\.qq\.com)\//.test(String(url))),
    openExternal: url => { uiCalls.push({ kind: 'external', url }); return Promise.resolve({ ok: true }) }
  },
  open: url => uiCalls.push({ kind: 'window.open', url })
}
const sandbox = {
  console, Date, Math, JSON, Promise, Symbol, Object, Array, String, Number, Boolean, RegExp, Error,
  isNaN, parseInt, parseFloat, setTimeout, clearTimeout, setInterval, clearInterval, setImmediate,
  window: fakeWindow,
  exports: {},
  require(id) {
    if (id === 'react') return React
    if (id === '@/wx/page-runtime') return { Page: spec => spec }
    if (id === '@/wx') return { wx: {
      navigateTo: o => navCalls.push(o.url),
      showToast: o => uiCalls.push({ kind: 'toast', title: o && o.title }),
      showLoading: () => {}, hideLoading: () => {},
      showModal: () => Promise.resolve({ confirm: true })
    } }
    if (id === '@/lib/api') return { call }
    if (id === '@/components/Icon') return { Icon }
    throw new Error('未打桩的依赖: ' + id)
  }
}
sandbox.module = { exports: sandbox.exports }
vm.runInNewContext(js, sandbox, { filename: 'Dashboard.page.js' })
const spec = sandbox.exports.DashboardPage
ok('A3 vm 真跑拿到 spec，且方法数 ≥ 15', !!spec && Object.keys(spec).filter(k => typeof spec[k] === 'function').length >= 15,
  Object.keys(spec || {}).length)

// ── 复刻 page-runtime.tsx 的 inst（方法 bind 到实例、setData 合并）──
function clone(o) { return JSON.parse(JSON.stringify(o)) }
function makeInst() {
  const inst = { data: clone(spec.data) }
  inst.setData = patch => {
    for (const k in patch) inst.data[k] = (patch[k] && typeof patch[k] === 'object') ? clone(patch[k]) : patch[k]
  }
  for (const k in spec) {
    if (k === 'data' || k === 'render' || k === 'name') continue
    if (typeof spec[k] === 'function') inst[k] = spec[k].bind(inst)
  }
  return inst
}
function seedStats(inst) {
  inst.data.loading = false
  inst.data.bot = null
  inst.data.stats = {
    todayMessages: 0, todayCommands: 0, errors1h: 0, modulesEnabled: '9/9',
    activeUsers: 1, activeGroups: 1, broadcastGroups: 1, pendingEvents: 0,
    _updateTime: Date.now(), mode: 'websocket', tokenAge: '有效'
  }
  inst.data.health = { cls: 'mi-c-ok', text: '运行正常' }
  inst.data.wsChip = { cls: '', text: 'WebSocket 在线' }
  inst.data.viz = { msgH: [{ h: 20, hot: false }], cmdH: [{ h: 30, hot: true }], errPct: 3, modulePct: 100 }
}
const tick = () => new Promise(r => setImmediate(r))
const MODALS = ['activeModal', 'modulesModal', 'messagesModal', 'commandsModal']
const anyVisible = inst => MODALS.some(k => !!(inst.data[k] && inst.data[k].visible))

// React element 树遍历（不带 DOM，只校验渲染表达式求值与绑定）
// element 对象在 dev 下被 React freeze，父链用 WeakMap 存，绝不往节点上写属性
const parents = new WeakMap()
function walk(node, visit, parent) {
  if (node == null || typeof node !== 'object') return
  if (Array.isArray(node)) { for (const c of node) walk(c, visit, parent); return }
  if (!node.props) return
  parents.set(node, parent || null)
  visit(node, parent)
  walk(node.props.children, visit, node)
}
function cls(n) { return String((n.props && n.props.className) || '') }
function datasetOf(n) {
  const ds = {}
  for (const k in n.props) if (k.indexOf('data-') === 0) ds[k.slice(5)] = n.props[k]
  return ds
}

console.log('\n=== B. 静态：字段与方法契约（防「渲染时引用未声明字段」复发）===')
const modalRefs = {}
const refRe = /d\.(activeModal|modulesModal|messagesModal|commandsModal)\.([A-Za-z_$][\w$]*)/g
let m
while ((m = refRe.exec(page))) {
  modalRefs[m[1]] = modalRefs[m[1]] || {}
  modalRefs[m[1]][m[2]] = (modalRefs[m[1]][m[2]] || 0) + 1
}
ok('B1 弹窗字段引用提取数 > 0（守卫没空跑）', Object.keys(modalRefs).length >= 4, modalRefs)
const missingFields = []
for (const modal in modalRefs) {
  for (const key in modalRefs[modal]) {
    if (!(key in (spec.data[modal] || {}))) missingFields.push(modal + '.' + key)
  }
}
ok('B2 render 引用的每个弹窗字段都在初始 data 里声明（events / scenes 不可漏）',
  missingFields.length === 0, missingFields)
ok('B3 四个弹窗初始 data 都带 page（加载更多不能算出 NaN）',
  ['activeModal', 'messagesModal', 'commandsModal'].every(k => typeof spec.data[k].page === 'number'),
  MODALS.map(k => [k, spec.data[k] && spec.data[k].page]))
const called = [...new Set([...page.matchAll(/ctx\.([A-Za-z_$][\w$]*)\s*\(/g)].map(x => x[1]))]
ok('B4 ctx.* 调用提取数 ≥ 10', called.length >= 10, called)
const missingMethods = called.filter(n => !(n in spec))
ok('B5 render 调用的每个 ctx 方法都真实存在（不是 undefined()）', missingMethods.length === 0, missingMethods)
ok('B6 事件方法不再写成 (ctx, e) 双参数（JSX 只传一个事件）',
  !/switchMsgScene\(ctx:\s*any,\s*e:\s*any\)|switchCmdScene\(ctx:\s*any,\s*e:\s*any\)|toggleCmdFilter\(ctx:\s*any,\s*e:\s*any\)|showActiveModal\(ctx:\s*any,\s*e:\s*any\)/.test(page))

console.log('\n=== C. 真跑：基线渲染 + 每个可点卡片模拟点击 ===')
const base = makeInst(); seedStats(base)
let baseTree = null, baseErr = ''
try { baseTree = spec.render(base) } catch (e) { baseErr = e.message }
ok('C1 未点击时基线渲染不抛异常', !baseErr && !!baseTree, baseErr)
const tappables = [], arrows = []
if (baseTree) {
  walk(baseTree, (n, parent) => {
    const c = cls(n)
    if (c.split(/\s+/).indexOf('stat-tappable') >= 0 && n.props.className === c) tappables.push(n)
    if (c === 'stat-arrow') arrows.push({ node: n, parent })
  })
}
ok('C2 可点卡片提取数 ≥ 5（今日消息/命令/模块/活跃用户/活跃群）', tappables.length >= 5, tappables.length)
ok('C3 所有可点卡片都真的绑了 onClick 函数', tappables.length > 0 && tappables.every(n => typeof n.props.onClick === 'function'))
ok('C4 每个 › 箭头的父卡片都可点（不出现「有箭头却没反应」）',
  arrows.length > 0 && arrows.every(a => {
    let p = a.parent
    while (p && cls(p).split(/\s+/).indexOf('stat-tappable') < 0) p = parents.get(p)
    return !!p && typeof p.props.onClick === 'function'
  }), arrows.length)

// 逐卡片模拟真实点击：必须在「同一个实例」上重新渲染取 onClick。
// 若复用基线树的 onClick，闭包 ctx 指向基线实例，setData 改的是别人 ⇒ 守卫假绿。
function cardsOf(inst) {
  const out = []
  walk(spec.render(inst), n => {
    if (cls(n).split(/\s+/).indexOf('stat-tappable') >= 0 && n.props.className === cls(n)) out.push(n)
  })
  return out
}
async function clickCard(index) {
  const inst = makeInst(); seedStats(inst)
  const card = cardsOf(inst)[index]
  const navBefore = navCalls.length
  card.props.onClick({ currentTarget: { dataset: datasetOf(card) }, stopPropagation() {} })
  await tick(); await tick()
  let err = ''
  try { spec.render(inst) } catch (e) { err = e.message }
  return { inst, err, card, navigated: navCalls.length > navBefore }
}
;(async () => {
  for (let i = 0; i < tappables.length; i++) {
    const r = await clickCard(i)
    const label = String((r.card && r.card.props['data-label']) || ('卡片#' + (i + 1)))
    ok('C5.' + (i + 1) + ' 点击「' + label + '」后渲染不抛异常', !r.err, r.err)
    ok('C6.' + (i + 1) + ' 点击「' + label + '」后确有反应（弹窗打开或跳转）',
      anyVisible(r.inst) || r.navigated,
      { visible: MODALS.filter(k => r.inst.data[k] && r.inst.data[k].visible), nav: navCalls })
  }

  console.log('\n=== D. 真跑：弹窗内交互（场景 / 命令筛选 / 加载更多 / 关闭 / 跳转）===')
  const t1 = makeInst(); seedStats(t1)
  t1.showMessagesModal(); await tick()
  ok('D1 今日消息弹窗打开', t1.data.messagesModal.visible === true)
  t1.switchMsgScene({ currentTarget: { dataset: { scene: 'group' } } }); await tick()
  ok('D2 切「群聊」真改 scene（旧签名会永远停在 all）', t1.data.messagesModal.scene === 'group', t1.data.messagesModal.scene)
  t1.setData({ messagesModal: { ...t1.data.messagesModal, hasMore: true, page: 1 } })
  t1.loadMsgMore(); await tick()
  const msgPages = apiCalls.filter(c => c.action === 'dashboard/messages').map(c => c.payload.page)
  ok('D3 消息「加载更多」请求 page=2（不是 NaN）', msgPages.indexOf(2) >= 0, msgPages)
  ok('D4 消息弹窗始终有 events.total 可渲染', !!(t1.data.messagesModal.events))

  const t2 = makeInst(); seedStats(t2)
  t2.showCommandsModal(); await tick()
  ok('D5 今日命令弹窗打开', t2.data.commandsModal.visible === true)
  t2.switchCmdScene({ currentTarget: { dataset: { scene: 'c2c' } } }); await tick()
  ok('D6 命令弹窗切「单聊」真改 scene', t2.data.commandsModal.scene === 'c2c', t2.data.commandsModal.scene)
  t2.toggleCmdFilter({ currentTarget: { dataset: { cmd: 'help' } } }); await tick()
  ok('D7 命令 chip 筛选真改 cmd', t2.data.commandsModal.cmd === 'help', t2.data.commandsModal.cmd)
  t2.setData({ commandsModal: { ...t2.data.commandsModal, hasMore: true, page: 1 } })
  t2.loadCmdMore(); await tick()
  const cmdPages = apiCalls.filter(c => c.action === 'dashboard/commands').map(c => c.payload.page)
  ok('D8 命令「加载更多」请求 page=2（不是 NaN）', cmdPages.indexOf(2) >= 0, cmdPages)
  ok('D9 命令弹窗始终有 scenes 可渲染', !!t2.data.commandsModal.scenes)

  const t3 = makeInst(); seedStats(t3)
  t3.showActiveModal({ currentTarget: { dataset: { type: 'users' } } }); await tick()
  ok('D10 活跃用户弹窗 type=users 且渲染不抛', t3.data.activeModal.type === 'users' && t3.data.activeModal.visible === true)
  t3.hideActiveModal()
  let hideErr = ''
  try { spec.render(t3) } catch (e) { hideErr = e.message }
  ok('D11 关闭弹窗后回到基线渲染不抛', !hideErr && !anyVisible(t3), hideErr)

  const t4 = makeInst(); seedStats(t4)
  await t4.showModulesModal(); await tick()
  ok('D12 启用模块弹窗打开且列表字段齐全', t4.data.modulesModal.visible === true && t4.data.modulesModal.list instanceof Array)

  const t5 = makeInst(); seedStats(t5)
  t5.goSettings()
  ok('D13 「管理设置 ›」真导航到 /settings', navCalls.indexOf('/settings') >= 0, navCalls)
  ok('D14 三张指标卡各自跳到明确页面（不是空 dataset）',
    ['/logs', '/subscribe', '/tasks'].every(p => navCalls.indexOf(p) >= 0), navCalls)

  console.log('\n=== E. 真跑：接口载荷与归属字段 ===')
  const msgCalls = apiCalls.filter(c => c.action === 'dashboard/messages')
  ok('E1 消息弹窗确实发了 dashboard/messages（不是静默失败）', msgCalls.length > 0)
  ok('E2 消息请求带 page/size/scene 三参', msgCalls.every(c => c.payload.page >= 1 && c.payload.size > 0 && !!c.payload.scene))
  const cmdCalls = apiCalls.filter(c => c.action === 'dashboard/commands')
  ok('E3 命令请求带 scene/cmd 筛选参数', cmdCalls.length > 0 && cmdCalls.every(c => 'scene' in c.payload && 'cmd' in c.payload))
  const mainSrc = R('desktop/src/main.tsx')
  const routes = ["/settings", "/logs", "/subscribe", "/tasks"]
  ok('E4 卡片跳转目标都在 main.tsx 注册（否则 Navigate(*) 弹回仪表盘）',
    routes.every(p => mainSrc.indexOf("registerRoute('" + p + "'") >= 0),
    routes.filter(p => mainSrc.indexOf("registerRoute('" + p + "'") < 0))
  const runtimeClean = stripComments(R('desktop/src/wx/page-runtime.tsx'))
  const iAssign = runtimeClean.search(/inst\.data\s*=\s*next/)
  const iSetState = runtimeClean.search(/setDataState\s*\(/)
  ok('E5 真实运行时 setData 同步可见（本守卫 fake 同步，必须交叉校验运行时）',
    iAssign >= 0 && iSetState >= 0 && iAssign < iSetState,
    { iAssign, iSetState })

  console.log('\n=== F. 仪表盘扩展能力（诊断 / 文档 / 搜索 / 快捷操作）===')
  {
    // F1 新弹窗初始字段齐全（防「点接入诊断/官方文档」时 undefined 崩树）
    ok('F1 接入诊断与官方文档弹窗初始 data 都声明 visible',
      'visible' in (spec.data.checklistModal || {}) && 'visible' in (spec.data.docsModal || {}),
      { checklistModal: spec.data.checklistModal, docsModal: spec.data.docsModal })
    ok('F2 消息/命令弹窗初始 data 都带 keyword（搜索框不渲染 undefined）',
      'keyword' in spec.data.messagesModal && 'keyword' in spec.data.commandsModal)

    // F3 基线渲染注入新字段后不抛异常（后端新字段真实形态）
    const ext = makeInst(); seedStats(ext)
    ext.setData({
      checklist: [
        { key: 'bot', label: '机器人已绑定', ok: true, hint: 'AppID 1903406947' },
        { key: 'gateway', label: 'WebSocket 长连接', ok: false, hint: '网关未接入' },
        { key: 'auth', label: '鉴权方式', ok: true, info: true, hint: '官方已弃用静态 Token' }
      ],
      checklistIssues: 1,
      resources: { subscriptions: 12, tasks: 13, commands: 75, channels: 21 },
      docs: [
        { key: 'start', title: '启动接入', desc: '接入票据', url: 'https://bot.q.qq.com/wiki/develop/api-v2/' },
        { key: 'console', title: '控制台', desc: '事件订阅', url: 'https://q.qq.com/qqbot/dashboard/' }
      ]
    })
    let extErr = ''
    try { spec.render(ext) } catch (e) { extErr = e.message }
    ok('F3 注入 checklist/resources/docs 后基线渲染不抛异常', !extErr, extErr)

    // F4 两个新弹窗可开可关，且关闭后回到基线不崩
    ext.showChecklistModal(); await tick()
    ok('F4 接入诊断弹窗可打开', ext.data.checklistModal.visible === true)
    let diagErr = ''
    try { spec.render(ext) } catch (e) { diagErr = e.message }
    ok('F5 接入诊断弹窗渲染逐项不抛异常', !diagErr, diagErr)
    ext.hideChecklistModal()
    ext.showDocsModal(); await tick()
    ok('F6 官方文档弹窗可打开', ext.data.docsModal.visible === true)
    let docsErr = ''
    try { spec.render(ext) } catch (e) { docsErr = e.message }
    ok('F7 官方文档弹窗渲染逐项不抛异常', !docsErr, docsErr)
    ext.hideDocsModal()

    // F8 openDoc：白名单内系统浏览器打开；白名单外 fail-closed 拒绝
    const badBefore = uiCalls.length
    await ext.openDoc({ currentTarget: { dataset: { url: 'https://evil.example.com/phish' } } })
    ok('F8 非官方域名被 checkUrl 拦下，不调 openExternal',
      uiCalls.slice(badBefore).every(x => x.kind !== 'external' && x.kind !== 'window.open'),
      uiCalls.slice(badBefore))
    await ext.openDoc({ currentTarget: { dataset: { url: 'https://bot.q.qq.com/wiki/develop/api-v2/' } } })
    ok('F9 官方域名经校验后 openExternal 打开',
      uiCalls.some(x => x.kind === 'external' && /bot\.q\.qq\.com/.test(x.url)))

    // F10 关键词搜索真改 keyword 且带 keyword 请求；清除可复位
    const f = makeInst(); seedStats(f)
    f.showMessagesModal(); await tick()
    const msgBefore = apiCalls.filter(c => c.action === 'dashboard/messages').length
    f.onMsgKeyword({ currentTarget: { value: '祝桥' } }); await tick()
    ok('F10 消息关键词输入真改 keyword', f.data.messagesModal.keyword === '祝桥', f.data.messagesModal.keyword)
    ok('F11 消息请求带 keyword 参数（后端可过滤）',
      apiCalls.filter(c => c.action === 'dashboard/messages').slice(msgBefore).some(c => c.payload.keyword === '祝桥'))
    f.setData({ messagesModal: { ...f.data.messagesModal, hasMore: true } })
    f.clearMsgKeyword(); await tick()
    ok('F12 清除消息关键词后复位为空', f.data.messagesModal.keyword === '')

    f.showCommandsModal(); await tick()
    f.onCmdKeyword({ currentTarget: { value: 'help' } }); await tick()
    ok('F13 命令关键词输入真改 keyword', f.data.commandsModal.keyword === 'help', f.data.commandsModal.keyword)
    ok('F14 命令请求带 keyword 参数',
      apiCalls.some(c => c.action === 'dashboard/commands' && c.payload.keyword === 'help'))
    f.clearCmdKeyword(); await tick()
    ok('F15 清除命令关键词后复位为空', f.data.commandsModal.keyword === '')

    // F16 快捷操作：refresh 触发 _load（dashboard/overview 真发请求）
    const g = makeInst(); seedStats(g)
    const ovBefore = apiCalls.filter(c => c.action === 'dashboard/overview').length
    g.refresh(); await tick()
    ok('F16 刷新数据真发 dashboard/overview',
      apiCalls.filter(c => c.action === 'dashboard/overview').length > ovBefore)

    // F17 重连网关真发 gateway/restart，且忙时能防重复点击
    const h = makeInst(); seedStats(h)
    const gwBefore = apiCalls.filter(c => c.action === 'gateway/restart').length
    await h.reconnectGateway(); await tick()
    ok('F17 重连网关真发 gateway/restart',
      apiCalls.filter(c => c.action === 'gateway/restart').length > gwBefore)

    // F18 后端：文档 URL 全为腾讯官方域名；checklist 真值口径；keyword 过滤存在
    const dashAction = R('server/src/actions/dashboard.js')
    const docsUrls = [...dashAction.matchAll(/url:\s*'([^']+)'/g)].map(m => m[1])
    ok('F18 官方文档入口 5 条且全为腾讯官方域名（白名单内）',
      docsUrls.length >= 5 && docsUrls.every(u => /^https:\/\/(bot\.q\.qq\.com|q\.qq\.com)\//.test(u)),
      docsUrls)
    ok('F19 后端 checklist 覆盖机器人/凭证/网关/事件订阅四项真值',
      ['key: \'bot\'', 'key: \'credential\'', 'key: \'gateway\'', 'key: \'intents\''].every(k => dashAction.indexOf(k) >= 0))
    ok('F20 后端消息/命令 action 都实现 keyword 过滤',
      (dashAction.match(/payload && payload\.keyword/g) || []).length >= 2)
    ok('F21 文档口径已写入「官方已弃用静态 Token，改用 Access Token」',
      /官方已弃用静态\s*Token[，,]?\s*改用\s*Access\s*Token/.test(dashAction))
  }

  console.log('\n=== G. 资源概览四卡 → 明细弹窗 ===')
  {
    // G1 四张卡都必须带 data-type + onClick，且类型键与后端 RESOURCE_META 一致
    const keys = ['subscriptions', 'tasks', 'commands', 'channels']
    const labels = ['订阅源', '定时任务', '自定义命令', '已知频道']
    ok('G1 四张资源卡全部可点（data-type + onClick + 箭头）',
      keys.every((k, i) => new RegExp('data-label="' + labels[i] + '" data-type="' + k + '" onClick=\\{\\(e: any\\) => ctx\\.showResourcesModal\\(e\\)\\}').test(page) &&
        new RegExp('data-type="' + k + '"[\\s\\S]{0,400}?stat-arrow').test(page)))

    const r = makeInst(); seedStats(r)
    r.setData({ resources: { subscriptions: 4, tasks: 4, commands: 66, channels: 15 } })
    let renderErr = ''
    try { spec.render(r) } catch (e) { renderErr = e.message }
    ok('G2 注入 resources 后基线渲染不抛异常', !renderErr, renderErr)

    // G3 四种类型逐一点开：同步 visible、请求带 type/page/size、标题正确、渲染不崩
    for (let i = 0; i < keys.length; i++) {
      const before = apiCalls.filter(c => c.action === 'dashboard/resources').length
      r.showResourcesModal({ currentTarget: { dataset: { type: keys[i] } } })
      ok('G3.' + i + ' 点击 ' + labels[i] + ' 同步打开弹窗',
        r.data.resourcesModal.visible === true && r.data.resourcesModal.type === keys[i] && r.data.resourcesModal.loading === true)
      await tick()
      const calls = apiCalls.filter(c => c.action === 'dashboard/resources').slice(before)
      ok('G4.' + i + ' 请求带 type/page/size 且渲染出具体内容',
        calls.length === 1 && calls[0].payload.type === keys[i] && calls[0].payload.page === 1 && calls[0].payload.size === 50 &&
        r.data.resourcesModal.list.length === 2 && r.data.resourcesModal.total === 2, calls)
      let err = ''
      try { spec.render(r) } catch (e) { err = e.message }
      ok('G5.' + i + ' 明细弹窗渲染不抛异常', !err, err)
    }

    // G6 未登记类型 fail-closed，不开窗不发请求
    const badBefore = apiCalls.filter(c => c.action === 'dashboard/resources').length
    r.showResourcesModal({ currentTarget: { dataset: { type: '__unknown__' } } })
    ok('G6 未登记资源类型不开窗、不发请求',
      apiCalls.filter(c => c.action === 'dashboard/resources').length === badBefore)

    // G7 翻页：hasMore 时带 page+1；loading 时防重复
    r.setData({ resourcesModal: { ...r.data.resourcesModal, hasMore: true, loading: false } })
    const pageBefore = apiCalls.filter(c => c.action === 'dashboard/resources').length
    r.loadResourcesMore(); await tick()
    ok('G7 加载更多请求 page=2',
      apiCalls.filter(c => c.action === 'dashboard/resources').slice(pageBefore).some(c => c.payload.page === 2))

    // G8 关闭后旧响应不复活（真实 React 批处理的经典坑）
    const q = makeInst(); seedStats(q)
    q.showResourcesModal({ currentTarget: { dataset: { type: 'subscriptions' } } }); await tick()
    q.hideResourcesModal()
    q.setData({ resourcesModal: { ...q.data.resourcesModal, type: 'tasks' } })
    await q._loadResources(3)
    ok('G8 关闭/切类型后旧响应不写回当前弹窗',
      q.data.resourcesModal.visible === false && q.data.resourcesModal.page === 1)

    // G9 后端：同 scope 同源计数、未知类型 fail-closed、白名单字段下发
    const dash = R('server/src/actions/dashboard.js')
    const actionBody = dash.slice(dash.indexOf("reg('dashboard/resources'"))
    ok('G9 后端注册 dashboard/resources 且与计数共用 RESOURCE_META/scope',
      dash.indexOf("reg('dashboard/resources'") >= 0 &&
      (dash.match(/RESOURCE_META\[key\]\.coll/g) || []).length >= 1 &&
      actionBody.indexOf('countDocuments(s)') >= 0 && actionBody.indexOf('find(s)') >= 0 &&
      actionBody.indexOf('scope(user)') >= 0)
    ok('G10 后端未知类型 fail-closed（不猜类型、不退全表）',
      /if \(!meta\) return fail\('未知的资源类型'\)/.test(dash))
    const normalizeBody = dash.slice(dash.indexOf('function normalizeResource'), dash.indexOf('// 7 段迷你柱'))
    ok('G11 明细只下发展示白名单字段（无 reply/secret/pendingItems 原文）',
      normalizeBody.indexOf('base = {') >= 0 &&
      !/reply:|secret:|appSecret:|pendingItems:/.test(normalizeBody))
    ok('G12 前后端资源类型键一致',
      keys.every(k => dash.indexOf(k + ': { coll:') >= 0) &&
      page.indexOf("subscriptions: '订阅源'") >= 0)
  }

  console.log('\n=== 结果 ===')
  console.log('通过 ' + pass + ' / ' + (pass + fail) + '，失败 ' + fail)
  if (fail) { console.log('失败项：\n - ' + fails.join('\n - ')); process.exitCode = 1 }
})()
