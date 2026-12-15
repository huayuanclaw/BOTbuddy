'use strict'
// 守卫：Page() 的 setData 必须「同步可见」（小程序语义），否则点击类交互会集体失效。
//
// 实测现象（2026-11-06 16:19）：仪表盘带 › 的卡片点击没有反应，且上一轮
// verify-dashboard-click.js 47/47 全绿 ⇒ 典型的「守卫假绿」。
//
// 根因：page-runtime.tsx 旧版
//   setData(patch) { setDataState(prev => { ...; inst.data = next; return next }) }
// React 18 自动批处理 ⇒ updater 在事件处理函数返回后才执行，inst.data 此刻仍是旧值。
// 仪表盘 showMessagesModal() 立刻调 _loadMessages(1)，后者
//   const m = this.data.messagesModal        // ← 旧值 visible:false
//   this.setData({ messagesModal: {...m, ...} })  // ← 把刚打开的弹窗覆盖回 false
// 两次 setData 顺序执行后，最终 state 是「visible:false」⇒ 弹窗永远不出现。
// 这不是仪表盘一页的问题：任何「setData 后立刻读 this.data 再 setData」的写法都会中招。
//
// 本守卫用 ts.transpileModule → vm 真跑【真实的 page-runtime.tsx】+【真实的
// Dashboard.page.tsx】，React hooks 用「延迟 updater」精确复刻批处理时序。
// 跑法：cd E:/Desktop/BOTbuddy && node desktop/scripts/verify-setdata-sync.js

const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ts = require('typescript')

const DESKTOP = path.join(__dirname, '..')
const ROOT = path.join(DESKTOP, '..')
const R = p => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')
const React = require(path.join(DESKTOP, 'node_modules/react'))

let pass = 0, fail = 0
const fails = []
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else {
    fail++; fails.push(name)
    console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra).slice(0, 420)))
  }
}

// 逐字符状态机剔注释（守卫自身先自证没吞代码）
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

function loadModule(file, stubs) {
  const raw = R(file)
  const js = ts.transpileModule(raw, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React,
      target: ts.ScriptTarget.ES2020, esModuleInterop: true
    }
  }).outputText
  const G = {
    console, Date, Math, JSON, Promise, Symbol, Object, Array, String, Number, Boolean,
    RegExp, Error, WeakMap, Map, Set, isNaN, parseInt, parseFloat,
    setTimeout, clearTimeout, setInterval, clearInterval, setImmediate
  }
  const sandbox = Object.assign({}, G, {
    exports: {},
    require(id) {
      if (Object.prototype.hasOwnProperty.call(stubs, id)) return stubs[id]
      throw new Error('未打桩的依赖: ' + id + ' @ ' + file)
    }
  })
  sandbox.module = { exports: sandbox.exports }
  vm.runInNewContext(js, sandbox, { filename: file })
  return sandbox.exports
}

// ── React 18 批处理时序复刻：setState 的 updater 推迟到「渲染」才执行 ──
function createReactShim() {
  let state
  let pending = []
  const refSlot = { current: null }
  const effects = []
  const shim = {
    __esModule: true,
    default: null,
    createElement: React.createElement,
    Fragment: React.Fragment,
    useState(init) {
      if (state === undefined) state = typeof init === 'function' ? init() : init
      return [state, u => { pending.push(u) }]
    },
    useRef(init) {
      if (refSlot.current === null) refSlot.current = { current: init === undefined ? null : init }
      return refSlot.current
    },
    useEffect(fn) { effects.push(fn) }
  }
  shim.default = shim
  return {
    shim,
    get state() { return state },
    get pendingCount() { return pending.length },
    get inst() { return refSlot.current && refSlot.current.current },
    render(PageView, props) {
      const q = pending; pending = []
      for (const u of q) state = typeof u === 'function' ? u(state) : u
      return PageView(props)   // 每次渲染都会触发 useState / inst.data = data
    }
  }
}

const runtimeRaw = R('desktop/src/wx/page-runtime.tsx')
const runtimeClean = stripComments(runtimeRaw)
const dashboardRaw = R('desktop/src/pages/dashboard/Dashboard.page.tsx')

console.log('\n=== A. 守卫自身不骗人（先断言提取数 > 0）===')
ok('A1 剔注释后运行时保有率 ≥60%', runtimeClean.length / runtimeRaw.length >= 0.6,
  { raw: runtimeRaw.length, clean: runtimeClean.length })
ok('A2 真读到 setData 定义与 4 个弹窗字段工厂',
  /setData\s*\(/.test(runtimeClean) && /emptyMessagesModal/.test(dashboardRaw) && /emptyCommandsModal/.test(dashboardRaw))
ok('A3 守卫用的 React shim 确实是「延迟 updater」', (() => {
  const s = createReactShim()
  let v = null
  const [, set] = s.shim.useState({ n: 0 })
  set(p => ({ n: p.n + 1 }))
  v = s.state
  return v.n === 0 && s.pendingCount === 1
})())

// ── 加载真实运行时 ──
const rt = createReactShim()
const runtime = loadModule('desktop/src/wx/page-runtime.tsx', {
  react: rt.shim,
  './bridge': { getRouter: () => ({ currentRoute: () => '/dashboard' }) }
})
ok('A4 vm 真跑 page-runtime.tsx 拿到 Page 函数', typeof runtime.Page === 'function')

// ── 加载真实仪表盘规格（Page 打桩只用来捕获 spec，运行时用上面那个真的）──
let capturedSpec = null
const apiCalls = []
const navCalls = []
const call = (action, payload) => {
  apiCalls.push({ action, payload: payload || {} })
  const p = payload || {}
  const empty = { list: [], total: 0, allTotal: 0, page: p.page || 1, hasMore: false,
    scenes: { group: 0, c2c: 0, channel: 0, other: 0 }, commands: [],
    events: { total: 0, byType: [] }, scene: p.scene || 'all', cmd: p.cmd || '' }
  if (action === 'dashboard/modules') return Promise.resolve({ ok: true, data: { list: [], enabledCount: 9, total: 9 } })
  if (action === 'dashboard/active_list') return Promise.resolve({ ok: true, data: empty })
  return Promise.resolve({ ok: true, data: empty })
}
const dash = loadModule('desktop/src/pages/dashboard/Dashboard.page.tsx', {
  react: React,
  '@/wx/page-runtime': { Page: s => { capturedSpec = s; return s } },
  '@/wx': { wx: { navigateTo: o => navCalls.push(o.url) } },
  '@/lib/api': { call },
  '@/components/Icon': { Icon: () => null }
})
ok('A5 vm 真跑 Dashboard.page.tsx 捕获到 spec', !!capturedSpec && typeof capturedSpec.render === 'function',
  Object.keys(capturedSpec || {}).length)
ok('A6 模块导出仍是页面（没被守卫改动）', !!dash.DashboardPage)

const PageView = runtime.Page(capturedSpec)
ok('A7 真实 Page(spec) 返回组件函数', typeof PageView === 'function')

const props = { route: 'dashboard', query: {} }
const renderOnce = () => rt.render(PageView, props)
const tick = () => new Promise(r => setImmediate(r))

// React element 树遍历：只记录 className / onClick / data-*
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
function cardsOf(tree) {
  const out = []
  walk(tree, n => {
    if (cls(n).split(/\s+/).indexOf('stat-tappable') >= 0) out.push(n)
  })
  return out
}
function hasMask(tree) {
  let found = false
  walk(tree, n => { if (cls(n).split(/\s+/).indexOf('active-modal-mask') >= 0) found = true })
  return found
}

console.log('\n=== B. setData 同步语义（旧版在这里必挂）===')
let tree = renderOnce()
const inst = rt.inst
ok('B1 首次挂载拿到实例', !!inst && typeof inst.setData === 'function')

// 关键判据：调用完 setData、还没 flush 之前，inst.data 必须已是新值
inst.setData({ __probe: 42 })
ok('B2 setData 同步可见：不等 React 渲染就能读到新值（小程序语义）',
  inst.data.__probe === 42 && rt.pendingCount > 0,
  { data: inst.data.__probe, pending: rt.pendingCount })
renderOnce()

// 同一 tick 连续两次 setData 不能互相覆盖
inst.setData({ __a: 1 })
inst.setData({ __b: 2 })
renderOnce()
ok('B3 同一 tick 两次 setData 累加不丢失', rt.state.__a === 1 && rt.state.__b === 2,
  { a: rt.state.__a, b: rt.state.__b })

// 路径 setData 不能污染 spec.data（浅拷贝 + 直接改嵌套对象是常见坑）
const before = capturedSpec.data.messagesModal.visible
inst.setData({ 'messagesModal.visible': true })
renderOnce()
ok('B4 路径式 setData 不污染共享的 spec.data（跨页面实例隔离）',
  capturedSpec.data.messagesModal.visible === before,
  { specVisible: capturedSpec.data.messagesModal.visible, before })
inst.setData({ messagesModal: { ...inst.data.messagesModal, visible: false } })
renderOnce()

// Settings / Commands 大量使用 {'a.x': v, 'a.y': w}：同一容器多键必须累加而非互相覆盖
inst.setData({ 'messagesModal.visible': true, 'messagesModal.scene': 'group' })
renderOnce()
ok('B5 同一容器多个路径键累加不丢（Settings/Commands 的 qqp.* / form.* 依赖）',
  inst.data.messagesModal.visible === true && inst.data.messagesModal.scene === 'group',
  { visible: inst.data.messagesModal.visible, scene: inst.data.messagesModal.scene })
inst.setData({ 'messagesModal.cmd': '' })
renderOnce()
ok('B6 路径赋值不影响同对象其它字段',
  inst.data.messagesModal.visible === true && inst.data.messagesModal.scene === 'group')
inst.setData({ messagesModal: { ...inst.data.messagesModal, visible: false, scene: 'all' } })
renderOnce()

console.log('\n=== C. 静态契约：运行时不许再退回「延迟可见」===')
ok('C1 setData 在 setDataState 之前就写 inst.data（顺序判据）',
  (() => {
    const iAssign = runtimeClean.search(/inst\.data\s*=\s*next/)
    const iCall = runtimeClean.search(/setDataState\s*\(/)
    return iAssign >= 0 && iCall >= 0 && iAssign < iCall
  })(), { iAssign: runtimeClean.search(/inst\.data\s*=\s*next/), iCall: runtimeClean.search(/setDataState\s*\(/) })
ok('C2 渲染期不再用 inst.data = data 回滚同步值',
  !/\binst\.data\s*=\s*data\b/.test(runtimeClean))
ok('C3 setData 用「值 / 取唯一真源」形式，不靠 updater 闭包合并',
  !/setDataState\s*\(\s*\(\s*prev\s*\)/.test(runtimeClean))

console.log('\n=== D. 真跑：按真实批处理时序点击 8 张卡 ===')
// 种入统计值，让卡片区渲染出来
inst.setData({
  loading: false, bot: null,
  stats: { todayMessages: 5, todayCommands: 0, errors1h: 0, modulesEnabled: '9/9',
    activeUsers: 1, activeGroups: 1, broadcastGroups: 1, pendingEvents: 0,
    _updateTime: Date.now(), mode: 'websocket', tokenAge: '有效' },
  health: { cls: 'mi-c-ok', text: '运行正常' },
  wsChip: { cls: '', text: 'WebSocket 在线' },
  viz: { msgH: [{ h: 20, hot: false }], cmdH: [{ h: 30, hot: true }], errPct: 3, modulePct: 100 }
})
tree = renderOnce()
const cards = cardsOf(tree)
ok('D1 卡片提取数 = 8（守卫没空跑）', cards.length === 8, cards.length)
ok('D2 每张卡都绑了 onClick', cards.length > 0 && cards.every(n => typeof n.props.onClick === 'function'))

const expect = [
  { label: '今日消息', key: 'messagesModal' },
  { label: '今日命令', key: 'commandsModal' },
  { label: '近 1h 错误', nav: '/logs' },
  { label: '启用模块', key: 'modulesModal' },
  { label: '今日活跃用户', key: 'activeModal' },
  { label: '今日活跃群', key: 'activeModal' },
  { label: '群发群数', nav: '/subscribe' },
  { label: '待处理', nav: '/tasks' }
]

;(async () => {
  for (let i = 0; i < cards.length; i++) {
    // 每次点击都在同一实例上重新渲染取最新 onClick（避免闭包指向旧树）
    const live = cardsOf(renderOnce())[i]
    const label = String(live.props['data-label'] || ('卡片#' + (i + 1)))
    const want = expect[i] || {}
    const navBefore = navCalls.length
    // 先把所有弹窗关干净，避免上一张卡的状态干扰
    inst.setData({
      activeModal: { ...inst.data.activeModal, visible: false },
      modulesModal: { ...inst.data.modulesModal, visible: false },
      messagesModal: { ...inst.data.messagesModal, visible: false },
      commandsModal: { ...inst.data.commandsModal, visible: false }
    })
    renderOnce()
    live.props.onClick({ currentTarget: { dataset: datasetOf(live) }, stopPropagation() {} })
    await tick(); await tick(); await tick()
    const after = renderOnce()
    if (want.key) {
      ok('D3.' + (i + 1) + ' 点击「' + label + '」弹窗真的打开（visible + 遮罩入树）',
        inst.data[want.key].visible === true && hasMask(after),
        { visible: inst.data[want.key].visible, mask: hasMask(after) })
    } else {
      ok('D3.' + (i + 1) + ' 点击「' + label + '」真的跳到 ' + want.nav,
        navCalls.slice(navBefore).indexOf(want.nav) >= 0, navCalls.slice(navBefore))
    }
  }

  console.log('\n=== E. 真跑：弹窗内二次交互不被旧响应覆盖 ===')
  const t = cardsOf(renderOnce())[0]
  t.props.onClick({ currentTarget: { dataset: datasetOf(t) }, stopPropagation() {} })
  await tick(); await tick(); await tick()
  renderOnce()
  ok('E1 消息弹窗在真实批处理时序下可见', inst.data.messagesModal.visible === true)
  const tab = { currentTarget: { dataset: { scene: 'group' } } }
  inst.switchMsgScene(tab)
  await tick(); await tick(); await tick()
  renderOnce()
  ok('E2 弹窗内切「群聊」后 scene 仍是 group（旧响应不会打回 all）',
    inst.data.messagesModal.scene === 'group' && inst.data.messagesModal.visible === true,
    { scene: inst.data.messagesModal.scene, visible: inst.data.messagesModal.visible })
  inst.hideMessagesModal()
  renderOnce()
  ok('E3 关闭后遮罩消失', inst.data.messagesModal.visible === false && !hasMask(renderOnce()))

  console.log('\n=== 结果 ===')
  console.log('通过 ' + pass + ' / ' + (pass + fail) + '，失败 ' + fail)
  if (fail) { console.log('失败项：\n - ' + fails.join('\n - ')); process.exitCode = 1 }
})()
