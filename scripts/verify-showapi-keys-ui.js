#!/usr/bin/env node
'use strict'
// 守卫：把 ShowAPI AppKey 的设置并入 AI 助手「第三方 API Keys」页（1.3 轮）。
//
// 铁律：真编译 TSX → 渲染树遍历 → 控制器真跑（call 打桩）→ 后端 action 真跑 → 变异全翻红。
//       setData 同步可见；Icon 桩给字符串标签；className 按分词匹配；
//       提取数先断言 > 0；变异锚点逐字唯一；明文凭据绝不写进源码 / 守卫 / 渲染树。
//
// 分层：
//   A 源码契约（字段全声明 / 独立 class / 三个登录态 action / 零 emoji / 零 32 位 hex）
//   B 渲染树 vm 真跑（三张旧卡计数不变 + 新卡独立 + 掩码 + 门控 + 折叠 + 明文切换）
//   C 控制器真跑（加载 / 输入 / 清空 / 留空不发请求 / 保存后清明文 / 自检成功失败）
//   D 后端 credential/* 三个 action 真跑（401 / 双键隔离 / 掩码 / 无 key 不联网 / 上游错误逐字回）
//   E 12 组变异，每组都真跑到「坏行为」才翻红
//
// 跑法：cd E:/Desktop/BOTbuddy && node scripts/verify-showapi-keys-ui.js
const fs = require('fs')
const path = require('path')
const ROOT = path.resolve(__dirname, '..')
const ts = require(path.join(ROOT, 'desktop', 'node_modules', 'typescript'))
const R = p => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')

const P = {
  page: 'desktop/src/pages/ai/Ai.page.tsx',
  css: 'desktop/src/global.css',
  creds: 'server/src/pluginCredentials.js',
  action: 'server/src/actions/pluginRuntime.js',
  svc: 'server/src/serviceKeys.js',
  index: 'server/src/actions/index.js'
}
const SRC = {}
for (const k of Object.keys(P)) SRC[k] = R(P[k])

// TS 扫描器剔注释并保留源码原文；区间必须去重，否则重叠切片会吞代码。
function clean(src, fileName) {
  const sf = ts.createSourceFile(fileName, src, ts.ScriptTarget.Latest, true,
    fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.JS)
  const ranges = []
  const collect = pos => { for (const r of ts.getLeadingCommentRanges(sf.text, pos) || []) ranges.push([r.pos, r.end]) }
  const walk = n => { collect(n.pos); ts.forEachChild(n, walk) }
  walk(sf); collect(sf.end)
  const seen = new Set(), uniq = []
  for (const [a, b] of ranges) { const k = a + '|' + b; if (!seen.has(k)) { seen.add(k); uniq.push([a, b]) } }
  let out = src
  for (const [a, b] of uniq.sort((x, y) => y[0] - x[0])) out = out.slice(0, a) + out.slice(b)
  out = out.replace(/\{\/\*[\s\S]*?\*\/\}/g, '') // JSX 内嵌注释不是 AST leading comment
  return out
}
const CODE = { page: clean(SRC.page, 'Ai.page.tsx'), css: clean(SRC.css, 'global.css') }
const CREDS = require(path.join(ROOT, 'server/src/pluginCredentials'))
const COMMON = require(path.join(ROOT, 'server/src/actions/_common'))
const SVC = require(path.join(ROOT, 'server/src/serviceKeys'))
const ACTION_FILE = path.join(ROOT, 'server/src/actions/pluginRuntime.js')
const EMOJI_RE = /[\u{1F000}-\u{1FAFF}\u2600-\u27BF]/u

let pass = 0, fail = 0, m = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; bad.push(name); console.log('  ✗ ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 340))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }
function replaceOnce(src, from, to, label) {
  const i = src.indexOf(from)
  if (i < 0) throw new Error('变异锚点未找到: ' + label)
  if (src.indexOf(from, i + 1) >= 0) throw new Error('变异锚点不唯一: ' + label)
  return src.slice(0, i) + to + src.slice(i + from.length)
}

/* ═══════════ 前端世界：真编译 TSX + 渲染树 + 控制器 ═══════════ */
function frontWorld(src, opt) {
  opt = opt || {}
  const calls = []
  const h = (type, props, ...children) => ({ type, props: props || {}, children })
  const mod = { exports: {} }
  const stubs = {
    react: { createElement: h, Fragment: 'fragment', default: { createElement: h } },
'@/components/Icon': { Ico: 'ico' },
    '@/components/BriefNote': { __esModule: true, default: 'BriefNote' },
    '@/wx/page-runtime': { Page: spec => spec },
    '@/wx': { wx: { showModal: async () => ({ confirm: false }), showToast: () => {} } },
    '@/wx/bridge': { getRouter: () => ({ navigate: () => {} }) },
    '@/lib/api': {
      call: async (action, data) => {
        calls.push({ action, data })
        return opt.onCall ? opt.onCall(action, data) : defaultCall(action)
      },
      callAuto: async (action, data) => { calls.push({ action, data }); return { ok: true, data: {} } }
    }
  }
  const req = id => {
    if (Object.prototype.hasOwnProperty.call(stubs, id)) return stubs[id]
    throw new Error('未打桩的模块: ' + id)
  }
  const js = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React }
  }).outputText
  new Function('require', 'module', 'exports', js)(req, mod, mod.exports)
  return { spec: mod.exports.AiPage, calls }
}
function tree(root, out) {
  out = out || []
  if (root === null || root === undefined || typeof root !== 'object') return out
  if (Array.isArray(root)) { for (const n of root) tree(n, out); return out }
  out.push(root)
  for (const c of (root.children || [])) tree(c, out)
  return out
}
function classOf(n) { return String((n.props && n.props.className) || '').split(/\s+/).filter(Boolean) }
function withClass(nodes, c) { return nodes.filter(n => classOf(n).indexOf(c) >= 0) }
function nodeText(n) {
  if (n === null || n === undefined || typeof n === 'boolean') return ''
  if (typeof n === 'string' || typeof n === 'number') return String(n)
  if (Array.isArray(n)) return n.map(nodeText).join('')
  if (typeof n === 'object') return nodeText(n.children) + nodeText(n.props && n.props.children)
  return ''
}
function allText(nodes) { return nodes.map(n => nodeText(n)).join(' ') }
function renderOf(spec, data) {
  const ctx = { data: { ...spec.data, ...data } }
  ctx.setData = patch => { ctx.data = { ...ctx.data, ...patch } }
  for (const k of Object.keys(spec)) if (k !== 'render' && k !== 'data' && typeof spec[k] === 'function') ctx[k] = spec[k].bind(ctx)
  const nodes = tree(spec.render(ctx))
  return { nodes, text: allText(nodes) }
}
function controllerOf(spec, calls) {
  const inst = { data: { ...spec.data }, calls }
  inst.setData = patch => { inst.data = { ...inst.data, ...patch } }
  for (const k of Object.keys(spec)) if (k !== 'render' && k !== 'data' && typeof spec[k] === 'function') inst[k] = spec[k].bind(inst)
  return inst
}

const PLAIN = 'test_app_key_2026_ABCDEFGH' // 守卫里的假 Key，绝不使用用户截图中的真实凭据
const CRED_VIEW = CREDS.publicView({ values: { showapiAppKey: PLAIN } }, { uid: 'u1', botAppId: 'APP1' })
const KEY_CARDS = SVC.publicView(null, { uid: 'u1', botAppId: 'APP1' }).cards
const RESP = {
  'ai/config/get': { ok: true, data: {} },
  'ai/api-keys/get': { ok: true, data: { cards: KEY_CARDS, needBot: false, status: {}, city: '上海' } },
  'plugin/runtime/credential/get': { ok: true, data: CRED_VIEW, message: '已读取在线数据源凭据（仅掩码）' },
  'plugin/runtime/credential/set': { ok: true, data: { changed: ['showapiAppKey'], cleared: [], persisted: true }, message: '已更新 showapiAppKey' },
  'plugin/runtime/credential/test': { ok: true, data: { checked: true, categoryCount: 12, ms: 31 }, message: 'ShowAPI AppKey 可用 · 分类接口返回 12 个一级分类 · 31ms' }
}
function defaultCall(action) { return RESP[action] || { ok: true, data: {} } }
const BASE = { tab: 'keys', keyCards: KEY_CARDS, keyValues: {}, keyRevealed: {}, keyHidden: {}, keyClear: {}, keyStatus: {}, keyCity: '上海', plgCred: CRED_VIEW }
const EMPTY_BASE = { ...BASE, plgCred: null }

/* ═══════════ 后端世界：假库 + 桩 HTTP + 真 action ═══════════ */
function loadModule(code, file, extra) {
  const mod = { exports: {} }
  const req = id => {
    if (extra && Object.prototype.hasOwnProperty.call(extra, id)) return extra[id]
    if (id.charAt(0) === '.') return require(path.resolve(path.dirname(file), id))
    return require(id)
  }
  new Function('require', 'module', 'exports', '__filename', '__dirname', code)(
    req, mod, mod.exports, file, path.dirname(file))
  return mod.exports
}
function makeDb() {
  const store = {}, ops = []
  const match = (r, q) => Object.keys(q || {}).every(k => String(r[k]) === String(q[k]))
  const coll = name => ({
    findOne: async q => { ops.push({ op: 'findOne', name }); return (store[name] || []).find(r => match(r, q)) || null },
    insertOne: async d => { ops.push({ op: 'insertOne', name }); (store[name] = store[name] || []).push(JSON.parse(JSON.stringify(d))); return {} },
    updateOne: async (q, p) => {
      ops.push({ op: 'updateOne', name })
      const r = (store[name] || []).find(x => match(x, q))
      if (r && p && p.$set) Object.assign(r, p.$set)
      return { matchedCount: r ? 1 : 0 }
    }
  })
  return { coll, store, ops }
}
function actionWorld(httpResult) {
  const httpCalls = []
  const mod = loadModule(SRC.action, ACTION_FILE, {
    '../pluginRuntime': { scanPlugins: () => ({ plugins: [], count: 0, errorCount: 0, errors: [], root: '', rootError: '', scannedAt: '' }), inspectPlugin: () => ({ state: 'ready' }), runPlugin: async () => ({ ok: true, data: {} }) },
    '../pluginHttp': { requestJson: async p => { httpCalls.push(p); return httpResult } },
    '../pluginCredentials': CREDS,
    './_common': COMMON
  })
  const H = {}
  mod.regAll((name, fn) => { H[name] = fn })
  return { H, httpCalls }
}

/* ═══════════ A. 源码契约 ═══════════ */
section('A. 源码契约')
ok('A0 剔注释自证：注释探针被删、关键 token 仍在、提取数 > 0',
  SRC.page.indexOf('与「模块与插件 → 在线数据源」共用') >= 0 &&
  CODE.page.indexOf('与「模块与插件 → 在线数据源」共用') < 0 &&
  CODE.page.indexOf('{/*') < 0 && CODE.page.length > 3000 &&
  CODE.page.indexOf('render(ctx: any)') >= 0 && CODE.css.length > 3000)
const dataBlock = SRC.page.slice(SRC.page.indexOf('  data: {'), SRC.page.indexOf('  onLoad()'))
const needData = ['plgCredLoading', 'plgCred', 'plgCredInput', 'plgCredReveal', 'plgCredClear', 'plgCredFold', 'plgCredBusy', 'plgCredError']
ok('A1 渲染期 8 个新字段全在初始 data 声明（setData 同步真源）',
  needData.length === 8 && needData.every(k => dataBlock.indexOf(k + ':') >= 0),
  needData.filter(k => dataBlock.indexOf(k + ':') < 0))
ok('A2 onLoad 真加载，三个 action 全为登录态插件凭据入口，字段名与后端 CREDENTIALS 逐字一致',
  /onLoad\(\) \{[^}]*this\.loadPlgCred\(\)/.test(CODE.page) &&
  ['get', 'set', 'test'].every(a => CODE.page.indexOf("plugin/runtime/credential/" + a) >= 0) &&
  CODE.page.indexOf('showapiAppKey') >= 0 &&
  CREDS.CREDENTIALS.length === 1 && CREDS.CREDENTIALS[0].key === 'showapiAppKey' &&
  SRC.index.indexOf("require('./pluginRuntime').regAll(reg)") >= 0)
ok('A3 新卡用独立 ak-plg-* 结构，不复用三张服务卡的 ai-keys-* 计数契约',
  ['card', 'top', 'actions', 'body', 'row', 'input-wrap', 'secret', 'eye', 'usage', 'err']
    .every(k => CODE.page.indexOf('ak-plg-' + k) >= 0) &&
  CODE.css.indexOf('.page-ai .ak-plg-card') >= 0 &&
  CODE.css.indexOf('.page-ai .ak-plg-row {') >= 0 &&
  CODE.page.indexOf("className={'card ak-plg-card'") >= 0)
ok('A4 新增 CSS 全用纸语变量且有窄屏退化，AI 页零 emoji、零 32 位十六进制明文 Key',
  (SRC.css.split('/* ── AI 助手 · 第三方 API Keys')[1] || '').split('/* ──')[0].indexOf('#') < 0 &&
  /\.page-ai \.ak-plg-row \{[^}]*92px minmax\(0, 1fr\)/s.test(CODE.css) &&
  CODE.css.indexOf('.page-ai .ak-plg-row { grid-template-columns: 78px') >= 0 &&
  !EMOJI_RE.test(CODE.page) &&
  !/[a-fA-F0-9]{32}/.test(CODE.page))
ok('A5 保存语义：留空不发请求、显式 clear、保存后清明文、门控、占位只用后端掩码',
  CODE.page.indexOf('if (!val && !clear.length)') >= 0 &&
  CODE.page.indexOf("const clear = this.data.plgCredClear ? ['showapiAppKey'] : []") >= 0 &&
  CODE.page.indexOf("this.setData({ plgCredBusy: '', plgCredInput: '', plgCredClear: false })") >= 0 &&
  CODE.page.indexOf('disabled={plgNeedBot || !!d.plgCredBusy}') >= 0 &&
  CODE.page.indexOf('plgField.mask') >= 0 &&
  CODE.page.indexOf("'保存凭据'") >= 0)
ok('A6 三张旧服务卡契约不被覆盖：serviceKeys 仍是 3 卡 8 字段，旧 action 仍在页面上',
  SVC.SERVICE_CARDS.length === 3 && SVC.ALL_KEYS.length === 8 &&
  CODE.page.indexOf('ai/api-keys/get') >= 0 && CODE.page.indexOf('ai/api-keys/set') >= 0 &&
  CODE.page.indexOf('saveKeyCard') >= 0 &&
  CODE.page.indexOf("ai/api-keys/set', { card: id") >= 0)

/* ═══════════ B. 渲染树 vm 真跑 ═══════════ */
section('B. 渲染树 vm 真跑')
const W = frontWorld(SRC.page)
const spec = W.spec
ok('B0 真编译拿到 AiPage spec，渲染函数与 8 个新方法都在（提取数 > 0）',
  !!spec && typeof spec.render === 'function' &&
  ['loadPlgCred', 'onPlgCredField', 'togglePlgCredReveal', 'togglePlgCredClear',
    'togglePlgCredFold', 'savePlgCred', 'testPlgCred'].every(k => typeof spec[k] === 'function'))
function counts(r) {
  const btn = r.nodes.filter(n => n.type === 'button')
  return {
    oldCards: withClass(r.nodes, 'ai-keys-card').length,
    newCards: withClass(r.nodes, 'ak-plg-card').length,
    oldPwd: r.nodes.filter(n => n.type === 'input' && n.props.type === 'password' &&
      classOf(n).indexOf('ai-keys-secret') >= 0).length,
    newPwd: withClass(r.nodes, 'ak-plg-secret').length,
    eyes: withClass(r.nodes, 'ak-plg-eye').length,
    oldSaves: btn.filter(n => nodeText(n).indexOf('保存本卡片') >= 0).length,
    plgSaves: btn.filter(n => nodeText(n).indexOf('保存凭据') >= 0).length,
    tests: btn.filter(n => nodeText(n).indexOf('检查连通') >= 0).length
  }
}
const rEmpty = renderOf(spec, EMPTY_BASE)
const cEmpty = counts(rEmpty)
ok('B1 未配置态：三张旧卡结构一字不变 + 一张独立新卡 + 独立密码框/眼睛/按钮',
  cEmpty.oldCards === 3 && cEmpty.newCards === 1 && cEmpty.oldPwd === 6 &&
  cEmpty.newPwd === 1 && cEmpty.eyes === 1 &&
  cEmpty.oldSaves === 3 && cEmpty.plgSaves === 1 && cEmpty.tests === 2,
  cEmpty)
ok('B2 未配置态文案如实：徽标「未配置」、占位是获取提示、不出现掩码、没有清空按钮',
  rEmpty.text.indexOf('ShowAPI · 15 个在线插件共用一把 AppKey') >= 0 &&
  rEmpty.text.indexOf('未配置') >= 0 &&
  rEmpty.nodes.some(n => n.type === 'input' && classOf(n).indexOf('ak-plg-secret') >= 0 &&
    String(n.props.placeholder).indexOf('www.showapi.com') >= 0) &&
  rEmpty.text.indexOf('撤销清空') < 0 && rEmpty.text.indexOf('已保存 ') < 0)
const rSet = renderOf(spec, BASE)
ok('B3 已配置态只显示后端掩码，整串明文 Key 一次都不进渲染树',
  rSet.text.indexOf('已配置') >= 0 &&
  rSet.nodes.some(n => n.type === 'input' && classOf(n).indexOf('ak-plg-secret') >= 0 &&
    String(n.props.placeholder).indexOf(CRED_VIEW.fields[0].mask) >= 0) &&
  rSet.text.indexOf('清空') >= 0 &&
  rSet.text.indexOf(PLAIN) < 0 && JSON.stringify(rSet.nodes).indexOf(PLAIN) < 0)
const rReveal = renderOf(spec, { ...BASE, plgCredReveal: true })
ok('B4 行内明文切换：输入框变 text、图标切 eyeOff（只影响用户已输入的内容）',
  rReveal.nodes.some(n => n.type === 'input' && classOf(n).indexOf('ak-plg-secret') >= 0 && n.props.type === 'text') &&
  rReveal.nodes.some(n => n.type === 'ico' && n.props.icon === 'eyeOff'))
const rFold = renderOf(spec, { ...BASE, plgCredFold: true })
ok('B5 收起只隐藏新卡正文，三张旧卡正文仍在',
  withClass(rFold.nodes, 'ak-plg-fold').length === 1 &&
  withClass(rFold.nodes, 'ak-plg-body').length === 0 &&
  withClass(rFold.nodes, 'ai-keys-body').length === 3)
const rGate = renderOf(spec, { ...BASE, keyNeedBot: true })
const gateBtns = rGate.nodes.filter(n => n.type === 'button' && nodeText(n).indexOf('保存凭据') >= 0)
const gateInput = rGate.nodes.filter(n => n.type === 'input' && classOf(n).indexOf('ak-plg-secret') >= 0)
ok('B6 未绑定机器人时保存 / 自检按钮与输入框全被禁用（fail-closed）',
  gateBtns.length === 1 && gateBtns[0].props.disabled === true &&
  gateInput.length === 1 && gateInput[0].props.disabled === true &&
  rGate.text.indexOf('菜谱大全（ShowAPI） 已配置') >= 0)
const rErr = renderOf(spec, { ...BASE, plgCredError: '凭据读取失败：DB DOWN' })
ok('B7 加载失败原因逐字展示，不藏在后台通知里',
  withClass(rErr.nodes, 'ak-plg-err').length === 1 && rErr.text.indexOf('DB DOWN') >= 0)
ok('B8 说明如实：只需 appKey、应用 id 不用填、未保存 Key 不发请求、与插件中心同一份凭据',
  ['只需 appKey，应用 id 不用填', '不会发起请求', '同一份凭据', '真查菜谱大全']
    .every(s => rSet.text.indexOf(s) >= 0))

/* ═══════════ C. 控制器真跑（call 打桩） ═══════════ */
async function withWorld(opt, fn) {
  const w = frontWorld(SRC.page, opt)
  const i = controllerOf(w.spec, w.calls)
  await fn(i, w.calls)
  return { i, calls: w.calls }
}
async function C() {
  section('C. 控制器真跑')
  let r = await withWorld({}, async i => { await i.loadPlgCred() })
  ok('C1 loadPlgCred 真调 credential/get，回包写入 data 且明文输入框保持为空',
    r.calls.some(c => c.action === 'plugin/runtime/credential/get') &&
    r.i.data.plgCred.fields[0].key === 'showapiAppKey' &&
    r.i.data.plgCredInput === '' && r.i.data.plgCredError === '')

  r = await withWorld({ onCall: a => a === 'plugin/runtime/credential/get' ? { ok: false, message: 'SESSION_EXPIRED' } : defaultCall(a) },
    async i => { await i.loadPlgCred() })
  ok('C2 加载失败逐字记原因，不假装已配置',
    r.i.data.plgCredError === 'SESSION_EXPIRED' && r.i.data.plgCred === null)

  r = await withWorld({}, async i => {
    i.onPlgCredField({ target: { value: PLAIN } })
    await Promise.resolve()
  })
  ok('C3 输入明文只进 plgCredInput，并自动撤销待清空标记',
    r.i.data.plgCredInput === PLAIN && r.i.data.plgCredClear === false)

  r = await withWorld({}, async i => {
    i.setData({ plgCredInput: PLAIN })
    i.togglePlgCredClear()
  })
  ok('C4 点「清空」立刻把明文从内存里抹掉；再点撤销只恢复标记',
    r.i.data.plgCredClear === true && r.i.data.plgCredInput === '' &&
    (() => { r.i.togglePlgCredClear(); return r.i.data.plgCredClear === false && r.i.data.plgCredInput === '' })())

  r = await withWorld({}, async i => { i.togglePlgCredReveal(); i.togglePlgCredFold() })
  ok('C5 明文切换与折叠都是从当前 data 翻转',
    r.i.data.plgCredReveal === true && r.i.data.plgCredFold === true)

  r = await withWorld({}, async i => { await i.savePlgCred() })
  ok('C6 留空且未点清空：不发 set 请求，如实提示「没有需要保存的改动」',
    !r.calls.some(c => c.action === 'plugin/runtime/credential/set') &&
    r.i.data.result.title === '没有需要保存的改动' && r.i.data.result.type === 'info')

  r = await withWorld({}, async i => {
    i.setData({ plgCredInput: PLAIN })
    await i.savePlgCred()
  })
  const setCall = r.calls.filter(c => c.action === 'plugin/runtime/credential/set')[0]
  ok('C7 有值时 set 逐字带 showapiAppKey，保存后明文清零并重新加载（只回掩码）',
    !!setCall && setCall.data.values.showapiAppKey === PLAIN && setCall.data.clear.length === 0 &&
    r.i.data.plgCredInput === '' && r.i.data.plgCredClear === false &&
    r.calls.filter(c => c.action === 'plugin/runtime/credential/get').length === 1 &&
    r.i.data.result.type === 'success')

  r = await withWorld({}, async i => { i.togglePlgCredClear(); await i.savePlgCred() })
  const clearCall = r.calls.filter(c => c.action === 'plugin/runtime/credential/set')[0]
  ok('C8 显式清空才带 clear 数组，且不会顺手写入空值',
    !!clearCall && clearCall.data.clear.indexOf('showapiAppKey') >= 0 &&
    Object.keys(clearCall.data.values).length === 0)

  r = await withWorld({ onCall: a => a === 'plugin/runtime/credential/set' ? { ok: false, message: '未绑定激活机器人' } : defaultCall(a) },
    async i => { i.setData({ plgCredInput: PLAIN }); await i.savePlgCred() })
  ok('C9 set 失败：结果面板 error 逐字回、明文仍被清掉、不 reload 伪装成功',
    r.i.data.result.type === 'error' &&
    r.i.data.result.lines.join(' ').indexOf('未绑定激活机器人') >= 0 &&
    r.i.data.plgCredInput === '' &&
    !r.calls.some(c => c.action === 'plugin/runtime/credential/get'))

  r = await withWorld({ onCall: a => a === 'plugin/runtime/credential/set'
    ? { ok: true, data: { persisted: false }, message: '仅暂存于内存' } : defaultCall(a) },
    async i => { i.setData({ plgCredInput: PLAIN }); await i.savePlgCred() })
  ok('C10 persisted=false 不假绿，标题如实标未持久化',
    r.i.data.result.type === 'warn' && r.i.data.result.title.indexOf('未持久化') >= 0)

  r = await withWorld({}, async i => { await i.testPlgCred() })
  ok('C11 自检成功真调 credential/test，结果面板展示真实分类数与耗时',
    r.calls.some(c => c.action === 'plugin/runtime/credential/test') &&
    r.i.data.result.type === 'success' && r.i.data.result.lines.join(' ').indexOf('12 个') >= 0)

  r = await withWorld({ onCall: a => a === 'plugin/runtime/credential/test'
    ? { ok: false, message: 'ShowAPI 返回错误 -1004：appKey err' } : defaultCall(a) },
    async i => { await i.testPlgCred() })
  ok('C12 自检失败把上游原因逐字回，不降级成「连通正常」',
    r.i.data.result.type === 'error' && r.i.data.result.lines.join(' ').indexOf('appKey err') >= 0)
}

/* ═══════════ D. 后端三个 action 真跑 ═══════════ */
async function D() {
  section('D. 后端 credential/* 真跑')
  const U = { uid: 'u1', botAppId: 'APP1' }
  const okHttp = { ok: true, data: { showapi_res_code: 0, showapi_res_id: 'rid1', showapi_res_body: { ret_code: 0, '家常菜': { a: 1 }, '烘焙': { b: 2 } } }, bytes: 128, ms: 31 }
  let w = actionWorld(okHttp)
  const db = makeDb()
  const anon = await w.H['plugin/runtime/credential/get']({ user: { uid: '' }, coll: db.coll })
  ok('D1 未登录 401 门控挡在最前', anon.ok === false && anon.code === 401)

  const noBot = await w.H['plugin/runtime/credential/get']({ user: { uid: 'u1', botAppId: '' }, coll: db.coll })
  ok('D2 缺 botAppId 返回 needBot 空视图，不回退系统共享 Key',
    noBot.ok === true && noBot.data.needBot === true &&
    noBot.data.fields.every(f => !f.hasValue && f.mask === ''))

  const saved = await w.H['plugin/runtime/credential/set']({ user: U, coll: db.coll,
    payload: { values: { showapiAppKey: PLAIN }, clear: [] } })
  const view = await w.H['plugin/runtime/credential/get']({ user: U, coll: db.coll })
  ok('D3 保存后 get 只回掩码，整串明文一次都不出现在响应里',
    saved.ok === true && saved.data.persisted === true &&
    view.data.fields[0].mask === CREDS.maskKey(PLAIN) &&
    JSON.stringify(view).indexOf(PLAIN) < 0)

  const badField = await w.H['plugin/runtime/credential/set']({ user: U, coll: db.coll,
    payload: { values: { HACK_KEY: 'x' }, clear: [] } })
  ok('D4 严格白名单拒绝未知字段（不静默吞）',
    badField.ok === false && badField.message.indexOf('未知凭据字段') >= 0)

  const other = await w.H['plugin/runtime/credential/get']({ user: { uid: 'u1', botAppId: 'APP2' }, coll: db.coll })
  const other2 = await w.H['plugin/runtime/credential/get']({ user: { uid: 'u2', botAppId: 'APP1' }, coll: db.coll })
  ok('D5 按 {ownerUserId, botAppId} 双键隔离：换 bot / 换账号都读不到别人的 AppKey',
    other.data.fields[0].hasValue === false && other2.data.fields[0].hasValue === false &&
    (await CREDS.valueFor(db.coll, { uid: 'u1', botAppId: 'APP2' }, 'showapiAppKey')) === '')

  const emptyDb = makeDb()
  const wEmpty = actionWorld(okHttp)
  const noKey = await wEmpty.H['plugin/runtime/credential/test']({ user: U, coll: emptyDb.coll })
  ok('D6 没保存 AppKey 时自检不联网、如实失败（不伪造连通成功）',
    noKey.ok === false && noKey.code === 400 && wEmpty.httpCalls.length === 0)

  const wBad = actionWorld({ ok: true, data: { showapi_res_code: -1004, showapi_res_error: 'appKey err' } })
  const bad = await wBad.H['plugin/runtime/credential/test']({ user: U, coll: db.coll })
  ok('D7 上游 -1004 逐字回，502 且不包装成成功；请求里带的是真 Key 但响应不带',
    bad.ok === false && bad.code === 502 && bad.message.indexOf('appKey err') >= 0 &&
    wBad.httpCalls.length === 1 && wBad.httpCalls[0].appKey === PLAIN &&
    JSON.stringify(bad).indexOf(PLAIN) < 0)

  const good = await w.H['plugin/runtime/credential/test']({ user: U, coll: db.coll })
  ok('D8 自检成功真发一次分类请求，分类数来自返回体且响应不含整串 Key',
    good.ok === true && good.data.checked === true && good.data.categoryCount === 2 &&
    w.httpCalls.length === 1 && w.httpCalls[0].path === '/1164-2' &&
    JSON.stringify(good).indexOf(PLAIN) < 0)

  const cleared = await w.H['plugin/runtime/credential/set']({ user: U, coll: db.coll,
    payload: { values: {}, clear: ['showapiAppKey'] } })
  ok('D9 显式清空后 configured 回到 false，后续自检不会再发请求',
    cleared.ok === true && cleared.data.configured === false &&
    (await CREDS.valueFor(db.coll, U, 'showapiAppKey')) === '')
}

/* ═══════════ E. 变异：改坏实现，判据必须翻红 ═══════════ */
async function E() {
  section('E. 变异测试（每组都真跑到坏行为）')
  function world(src, opt) {
    const w = frontWorld(src, opt)
    return { w, i: controllerOf(w.spec, w.calls), r: renderOf(w.spec, BASE) }
  }
  {
    const v = replaceOnce(SRC.page, 'this.load(); this.loadKeys(); this.loadPlgCred()',
      'this.load(); this.loadKeys()', 'M1 onLoad 不加载')
    const x = world(v)
    x.i.onLoad()
    await new Promise(r => setTimeout(r, 20))
    ok('M1 onLoad 去掉 loadPlgCred → 进页面不发凭据读取请求（翻红）',
      !x.w.calls.some(c => c.action === 'plugin/runtime/credential/get')); m++
  }
  {
    const v = replaceOnce(SRC.page, 'values: val ? { showapiAppKey: val } : {}, clear',
      'values: {}, clear', 'M2 不提交字段')
    const x = world(v)
    x.i.setData({ plgCredInput: PLAIN })
    await x.i.savePlgCred()
    const c = x.w.calls.filter(z => z.action === 'plugin/runtime/credential/set')[0]
    ok('M2 set 不带 showapiAppKey → 保存等于没保存（翻红）',
      !!c && !c.data.values.showapiAppKey); m++
  }
  {
    const v = replaceOnce(SRC.page, "const clear = this.data.plgCredClear ? ['showapiAppKey'] : []",
      'const clear = []', 'M3 清空不生效')
    const x = world(v)
    x.i.togglePlgCredClear()
    await x.i.savePlgCred()
    // 坏行为更严重：clear 被抹掉后连「留空不发请求」的早退分支一起命中，
    // 点清空连一次 set 都发不出去，已存的 Key 根本删不掉。
    ok('M3 显式清空被抹掉 → 连 set 请求都发不出，Key 永远删不掉（翻红）',
      !x.w.calls.some(z => z.action === 'plugin/runtime/credential/set')); m++
  }
  {
    const v = replaceOnce(SRC.page, "this.setData({ plgCredBusy: '', plgCredInput: '', plgCredClear: false })",
      "this.setData({ plgCredBusy: '', plgCredClear: false })", 'M4 明文残留')
    // 让 set 失败，避开成功分支的 reload，才能单独看见「保存后立刻清明文」这一处保护。
    const x = world(v, { onCall: a => a === 'plugin/runtime/credential/set'
      ? { ok: false, message: 'DB DOWN' } : defaultCall(a) })
    x.i.setData({ plgCredInput: PLAIN })
    await x.i.savePlgCred()
    ok('M4 保存失败时不清明文 → 明文一直留在页面内存（翻红）',
      x.i.data.plgCredInput === PLAIN); m++
  }
  {
    const v = replaceOnce(SRC.page, 'if (!val && !clear.length) {', 'if (false) {', 'M5 留空也发请求')
    const x = world(v)
    await x.i.savePlgCred()
    const c = x.w.calls.filter(z => z.action === 'plugin/runtime/credential/set')[0]
    ok('M5 空输入也发 set →「留空不修改」语义被破坏（翻红）',
      !!c && Object.keys(c.data.values).length === 0); m++
  }
  {
    const v = replaceOnce(SRC.page,
      'onClick={ctx.savePlgCred}\n                    disabled={plgNeedBot || !!d.plgCredBusy}>',
      'onClick={ctx.savePlgCred}\n                    disabled={false}>', 'M6 去掉门控')
    const x = world(v, {})
    const g = renderOf(x.w.spec, { ...BASE, keyNeedBot: true })
    const b = g.nodes.filter(n => n.type === 'button' && nodeText(n).indexOf('保存凭据') >= 0)
    ok('M6 去掉 needBot 门控 → 未绑定机器人仍可保存（翻红）',
      b.length === 1 && b[0].props.disabled === false); m++
  }
  {
    const v = replaceOnce(SRC.page, "call('plugin/runtime/credential/get', {})", "call('ai/api-keys/get', {})", 'M7 换错 action')
    ok('M7 凭据读取改走旧服务卡 action → 三个登录态入口判据翻红',
      !['get', 'set', 'test'].every(a => clean(v, 'Ai.page.tsx').indexOf('plugin/runtime/credential/' + a) >= 0)); m++
  }
  {
    const v = replaceOnce(SRC.page, "plgField.mask || '****'", "'SHOWN_IN_SOURCE'", 'M8 掩码变固定串')
    const x = world(v)
    const inp = x.r.nodes.filter(n => n.type === 'input' && classOf(n).indexOf('ak-plg-secret') >= 0)[0]
    ok('M8 占位不用后端掩码 → 已配置态显示假串（翻红）',
      String(inp.props.placeholder).indexOf(CRED_VIEW.fields[0].mask) < 0); m++
  }
  {
    const v = replaceOnce(SRC.page, "type={d.plgCredReveal ? 'text' : 'password'}", "type='text'", 'M9 恒明文')
    const x = world(v)
    const inp = x.r.nodes.filter(n => n.type === 'input' && classOf(n).indexOf('ak-plg-secret') >= 0)[0]
    ok('M9 输入框恒为 text → AppKey 默认不再遮掩（翻红）',
      inp.props.type === 'text'); m++
  }
  {
    const v = replaceOnce(SRC.page, "className={'card ak-plg-card'", "className={'card ai-keys-card'", 'M10 复用旧卡类')
    const x = world(v)
    ok('M10 新卡复用 ai-keys-card → 旧三卡计数契约被污染（翻红）',
      withClass(x.r.nodes, 'ai-keys-card').length === 4); m++
  }
  {
    const v = replaceOnce(SRC.page, 'd.plgCredError && <div className="meta ak-plg-err">',
      'false && <div className="meta ak-plg-err">', 'M11 隐藏错误')
    const x = world(v, {})
    const e = renderOf(x.w.spec, { ...BASE, plgCredError: 'DB DOWN' })
    ok('M11 加载失败原因被藏掉 → 用户看不到真实错误（翻红）',
      withClass(e.nodes, 'ak-plg-err').length === 0); m++
  }
  {
    const v = replaceOnce(SRC.page, "'保存中…' : '保存凭据'", "'保存中…' : '保存本卡片'", 'M12 按钮文案串台')
    const x = world(v)
    const b = x.r.nodes.filter(n => n.type === 'button' && nodeText(n).indexOf('保存本卡片') >= 0)
    ok('M12 新卡按钮改成「保存本卡片」→ 旧卡单卡保存计数被污染（翻红）',
      b.length === 4); m++
  }
}

;(async () => {
  await C()
  await D()
  await E()
  console.log('\n==============================================')
  console.log('变异组：' + m)
  if (fail) {
    console.log('[FAIL] 失败 ' + fail + ' 条 / 共 ' + (pass + fail) + ' 条')
    bad.forEach(x => console.log('   - ' + x))
    process.exit(1)
  }
  console.log('[PASS] 全部通过：' + pass + ' 条断言 / ' + m + ' 组变异全翻红')
})().catch(e => { console.error('守卫异常:', e && e.stack); process.exitCode = 1 })
