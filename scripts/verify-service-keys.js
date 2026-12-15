#!/usr/bin/env node
/**
 * verify-service-keys.js
 * 「第三方 API Keys（高德地图 / 百度 API / 快递100）」端到端守卫。
 *
 * 背景：桌面端 /ai 原先只有大模型 Provider 卡片，缺小程序 pages/ai 的
 * SERVICE_CARDS 里这三张第三方服务卡；而 commandDefs「同城状态」模板里
 * 「高德地图 key：✅ / 百度 AI：✅ / 快递 100：✅」是写死的假状态。
 *
 * 锁死的点：
 *   A 源码契约 + 与小程序 ai.js 的字段逐字一致（真求值 SERVICE_CARDS）
 *   B serviceKeys 数据层 vm 真跑：掩码 / fail-closed / 白名单 / 留空不改 / 显式清空
 *   C ai/api-keys/* 三个 action 真跑：门控 / 保存 / 自检 / 不回明文
 *   D 真实消费：高德地理编码 + 天气优先、失败自动降级 open-meteo、
 *     「同城状态」命令由渲染层换成真值（commandDefs.js 一字不改）
 *   E 前端渲染树 vm 真跑：三张卡 / 字段行 / 密码框 / 行内明文 / 单卡保存 / 折叠
 *   F 8 组变异测试，判据必须翻红
 *
 * 用法：node scripts/verify-service-keys.js
 */
'use strict'
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const Module = require('module')
const ROOT = path.resolve(__dirname, '..')
const ts = require(path.join(ROOT, 'desktop', 'node_modules', 'typescript'))
const MP_AI = path.join(path.dirname(ROOT), 'BOTbuddy 小程序', 'miniprogram', 'pages', 'ai', 'ai.js')

const P = {
  serviceKeys: path.join(ROOT, 'server/src/serviceKeys.js'),
  apiKeys: path.join(ROOT, 'server/src/actions/apiKeys.js'),
  index: path.join(ROOT, 'server/src/actions/index.js'),
  daily: path.join(ROOT, 'server/src/daily.js'),
  dailyAction: path.join(ROOT, 'server/src/actions/daily.js'),
  tasks: path.join(ROOT, 'server/src/actions/tasks.js'),
  localRuntime: path.join(ROOT, 'server/src/localRuntime.js'),
  commandDefs: path.join(ROOT, 'server/src/data/commandDefs.js'),
  aiPage: path.join(ROOT, 'desktop/src/pages/ai/Ai.page.tsx'),
  globalCss: path.join(ROOT, 'desktop/src/global.css'),
  icon: path.join(ROOT, 'desktop/src/components/Icon.tsx')
}
const R = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n')
const raw = {}
for (const k of Object.keys(P)) raw[k] = R(P[k])
const mpRaw = fs.existsSync(MP_AI) ? R(MP_AI) : ''

let pass = 0, fail = 0
const failed = []
function ok(name, cond, extra) {
  if (cond) { console.log('  ✓ ' + name); pass++ }
  else { console.error('  [FAIL] ' + name + (extra !== undefined ? '  实际=' + JSON.stringify(extra) : '')); fail++; failed.push(name) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

// 状态机剔注释：跳过字符串字面量与正则字面量。项目铁律：'https://…' 里的 //
// 不能当行注释；/\*\*|__|`/ 这类正则里的引号也不能误开字符串态。
function stripJsComments(src) {
  let out = '', i = 0, state = 'code', quote = '', inClass = false
  const likelyRegex = function () {
    let j = out.length - 1
    while (j >= 0 && /\s/.test(out[j])) j--
    const p = j >= 0 ? out[j] : ''
    if (p === '') return true
    if ('=([{,:;!?&|+-*%~^<>'.indexOf(p) >= 0) return true
    return /(?:return|typeof|case|delete|void|throw|in|of|new)\s$/.test(out.slice(Math.max(0, out.length - 14)))
  }
  while (i < src.length) {
    const c = src[i], n = src[i + 1]
    if (state === 'code') {
      if (c === '/' && n === '/') { state = 'line'; i += 2; continue }
      if (c === '/' && n === '*') { state = 'block'; i += 2; continue }
      if (c === "'" || c === '"' || c === '`') { state = 'string'; quote = c; out += c; i++; continue }
      if (c === '/' && likelyRegex()) { state = 'regex'; inClass = false; out += c; i++; continue }
      out += c; i++; continue
    }
    if (state === 'string') {
      out += c
      if (c === '\\') { out += (n || ''); i += 2; continue }
      if (c === quote) { state = 'code'; quote = '' }
      i++; continue
    }
    if (state === 'regex') {
      out += c
      if (c === '\\') { out += (n || ''); i += 2; continue }
      if (c === '[') { inClass = true; i++; continue }
      if (c === ']') { inClass = false; i++; continue }
      if (c === '/' && !inClass) {
        let k = i + 1
        while (k < src.length && /[a-z]/i.test(src[k])) { out += src[k]; k++ }
        state = 'code'; i = k; continue
      }
      i++; continue
    }
    if (state === 'line' && c === '\n') { state = 'code'; out += '\n'; i++; continue }
    if (state === 'block' && c === '*' && n === '/') { state = 'code'; i += 2; continue }
    i++
  }
  return out
}
const code = {}
for (const k of Object.keys(P)) code[k] = stripJsComments(raw[k])

/** 用指定 mocks 真编译一个 CommonJS 模块（不经 require.cache，便于变异重跑）。 */
function compile(src, file, mocks) {
  const realReq = Module.createRequire(file)
  const m = { exports: {} }
  const req = (id) => (mocks && Object.prototype.hasOwnProperty.call(mocks, id))
    ? mocks[id] : realReq(id)
  new Function('require', 'module', 'exports', '__filename', '__dirname', src)(
    req, m, m.exports, file, path.dirname(file))
  return m.exports
}
function makeDb() {
  const store = {}, ops = []
  const match = (r, q) => Object.keys(q || {}).every(k => String(r[k]) === String(q[k]))
  const coll = (name) => ({
    findOne: async (q) => { ops.push({ op: 'findOne', name }); return (store[name] || []).find(r => match(r, q)) || null },
    insertOne: async (d) => { ops.push({ op: 'insertOne', name }); (store[name] = store[name] || []).push(JSON.parse(JSON.stringify(d))); return {} },
    updateOne: async (q, p) => {
      ops.push({ op: 'updateOne', name })
      const r = (store[name] || []).find(x => match(x, q))
      if (r && p && p.$set) Object.assign(r, p.$set)
      return { matchedCount: r ? 1 : 0 }
    },
    find: (q) => ({ toArray: async () => (store[name] || []).filter(r => match(r, q)) })
  })
  return { coll, store, ops }
}
const USER = { uid: 'u1', botAppId: 'APP1' }
const svc = compile(raw.serviceKeys, P.serviceKeys)
const common = Module.createRequire(P.apiKeys)('./_common')

// ── 小程序 SERVICE_CARDS 真求值（不是正则猜字段）──
let MP_CARDS = []
try {
  const a = mpRaw.indexOf('const SERVICE_CARDS = [')
  const b = mpRaw.indexOf('\n]\n', a)
  if (a < 0 || b < a) throw new Error('找不到 SERVICE_CARDS 数组')
  MP_CARDS = new Function('return ' + mpRaw.slice(a + 'const SERVICE_CARDS = '.length, b + 2))()
} catch (e) { MP_CARDS = [] }
const MP_THIRD = MP_CARDS.filter(c => ['amap', 'baidu', 'kuaidi'].indexOf(c.id) >= 0)

section('A. 源码契约与字段逐字对齐')
ok('A0 11 份源码 + 小程序 ai.js 都读到；剔注释保留率按文件给阈值且没吞代码',
  Object.keys(P).length === 11 && MP_CARDS.length === 6 &&
  // index.js 是注册骨架，注释本来就比代码多，单独放宽到 40%；其余必须 ≥60%。
  Object.keys(P).every(k => code[k].length >= raw[k].length * (k === 'index' ? 0.40 : 0.60)) &&
  code.index.indexOf("require('./ai').regAll(reg)") >= 0 &&
  code.aiPage.indexOf('render(ctx: any)') >= 0,
  { mp: MP_CARDS.length, ratios: Object.keys(P).map(k => (code[k].length / raw[k].length).toFixed(2)) })
ok('A0b 剔注释状态机自测：字符串里的 // 与正则里的引号都不吞代码',
  stripJsComments("const a = 'https://x' // c\nconst b = 2\n").indexOf('const b = 2') >= 0 &&
  stripJsComments('const r = /[a-z]\\/\\/\\x22/\nconst c = 3\n').indexOf('const c = 3') >= 0)
ok('A1 三张第三方卡与小程序 id/name/desc 逐字一致',
  MP_THIRD.length === 3 && svc.SERVICE_CARDS.length === 3 &&
  MP_THIRD.every((c, i) => c.id === svc.SERVICE_CARDS[i].id &&
    c.name === svc.SERVICE_CARDS[i].name && c.desc === svc.SERVICE_CARDS[i].desc))
function fieldsOf(cards) {
  return cards.map(c => c.fields.map(f => [f.key, f.label, !!f.secret, f.hint].join('|')).join('#')).join('@')
}
ok('A2 8 个字段的 key / label / secret / hint 逐字一致，无多无少',
  fieldsOf(MP_THIRD) === fieldsOf(svc.SERVICE_CARDS) && svc.ALL_KEYS.length === 8,
  { mp: fieldsOf(MP_THIRD), desktop: fieldsOf(svc.SERVICE_CARDS) })
const jIndex = (src) => /require\('\.\/apiKeys'\)\.regAll\(reg\)/.test(src)
const jDailyAction = (src) => (stripJsComments(src).match(/amapKey:\s*await serviceKeys\.amapKeyFor\(/g) || []).length >= 4
const jTasks = (src) => /async function buildTaskContent\(coll, source, ctx\)/.test(src) &&
  /amapKey:\s*await serviceKeys\.amapKeyFor\(coll, who\)/.test(src) &&
  /buildTaskContent\(coll, source, \{ botAppId: row\.botAppId/.test(src)
const jLocal = (src) => /out = out\.replace\(STATUS_BLOCK_RE, truth\)/.test(src) &&
  /serviceKeys\.statusFor\(db, c\)/.test(src)
const jDaily = (src) => /async function amapGeocode\(key, city\)/.test(src) &&
  /async function amapWeatherOf\(city, key\)/.test(src) &&
  /async function weatherOf\(city, opts\)/.test(src) &&
  /source: 'open-meteo', diag: diag/.test(src)
ok('A3 actions/index.js 注册 apiKeys 三个 action', jIndex(raw.index))
ok('A4 页面有 keys Tab + 三卡渲染 + 行内明文 + 单卡保存',
  /\{ key: 'keys', name: '第三方 API Keys' \}/.test(code.aiPage) &&
  /d\.tab === 'keys'/.test(code.aiPage) &&
  /saveKeyCard/.test(code.aiPage) && /toggleKeyReveal/.test(code.aiPage) &&
  /ai\/api-keys\/get/.test(code.aiPage) && /ai\/api-keys\/set/.test(code.aiPage))
ok('A5 global.css 有 .ai-keys-* 纸语版式（92px 标签列 + 窄屏退化），无硬编码色值',
  /\.page-ai \.ai-keys-row \{[^}]*92px minmax\(0, 1fr\)/s.test(code.globalCss) &&
  /@media \(max-width: 760px\)/.test(code.globalCss) &&
  (raw.globalCss.split('/* ── AI 助手 · 第三方 API Keys')[1] || '').split('/* ──')[0].indexOf('#') < 0)
ok('A6 Icon.tsx 登记 eye / eyeOff 两个线性图标',
  /eye: \[/.test(raw.icon) && /eyeOff: \[/.test(raw.icon))
ok('A7 daily.js 有高德地理编码 + 天气，失败可降级 open-meteo', jDaily(raw.daily))
ok('A8 actions/daily.js 四处 buildDaily 都按机器人透传 amapKey（定时侧按记录自身 botAppId）',
  jDailyAction(raw.dailyAction) &&
  /botAppId: cfg\.botAppId \|\| raw\.botAppId/.test(code.dailyAction))
ok('A9 tasks.js 预览与到点执行共用同一构建路径并透传归属', jTasks(raw.tasks))
ok('A10 localRuntime 用 statusFor 真值替换「同城状态」模板里的假 ✅', jLocal(raw.localRuntime))
const CITY_CMD = (() => {
  try { return (Module.createRequire(P.commandDefs)('../data/commandDefs.js').COMMAND_DEFS || []).find(c => c.n === '同城状态') }
  catch (e) { return null }
})()
ok('A11 commandDefs.js 模板一字未改（假 ✅ 仍在源文件，靠渲染层替换）',
  !!CITY_CMD && CITY_CMD.r.indexOf('• 高德地图 key：✅') >= 0 &&
  CITY_CMD.r.indexOf('• 百度 AI：✅') >= 0 && CITY_CMD.r.indexOf('• 快递 100：✅') >= 0)
ok('A12 前端新增区域剔注释后零彩色 emoji',
  !/[\u{1F000}-\u{1FAFF}\u2600-\u27BF]/u.test(code.aiPage))

section('B. serviceKeys 数据层 vm 真跑')
const jMask = (mod) => {
  const v = mod.publicView({ values: { AMAP_KEY: 'abcd1234efgh5678' } }, USER)
  const f = v.cards[0].fields[0]
  return f.value === '' && f.hasValue === true && f.mask === 'abcd****5678'
}
ok('B1 COLLECTION / 三卡 / 8 字段 / 默认城市都成立',
  svc.COLLECTION === 'service_keys' && svc.SERVICE_CARDS.length === 3 &&
  svc.ALL_KEYS.length === 8 && svc.DEFAULT_CITY === '上海')
ok('B2 publicView 只回掩码，绝不明文回传；非 secret 才回真值',
  jMask(svc) && svc.publicView({ values: { AMAP_CITY: '杭州' } }, USER).cards[0].fields[1].value === '杭州')
ok('B4 statusOf 按 secret 字段是否齐备给真值，未配齐列缺项',
  (() => {
    const a = svc.statusOf(null), b = svc.statusOf({ values: { AMAP_KEY: 'k' } })
    return !a.amap.configured && a.amap.missing.indexOf('API Key') >= 0 && b.amap.configured &&
      !b.baidu.configured && b.city === '上海'
  })())
ok('B5 maskKey 短串只给 ****，长串前 4 + 后 4',
  svc.maskKey('') === '' && svc.maskKey('abc') === '****' && svc.maskKey('1234567890') === '1234****7890')

// 以下 B6~B9 / C / D 都是异步真跑，统一放进主流程
const GEO_CALLS = []
let GEO_OK = true
const fakeDaily = {
  amapGeocode: async (key, city) => {
    GEO_CALLS.push({ key, city })
    return GEO_OK
      ? { ok: true, address: '上海市', location: '121.47,31.23', adcode: '310000', ms: 12 }
      : { ok: false, err: 'INVALID_USER_KEY' }
  }
}
function apiHandlers(src) {
  const mod = compile(src || raw.apiKeys, P.apiKeys, {
    '../serviceKeys': svc, '../daily': fakeDaily, './_common': common
  })
  const hs = new Map()
  mod.regAll((name, fn) => hs.set(name, fn))
  return hs
}
async function action(db, name, payload, user, src) {
  const hs = apiHandlers(src)
  return await hs.get(name)({ user: user || USER, payload: payload || {}, coll: db.coll })
}

function fakeFeeds(mode) {
  return {
    stripTags: (s) => String(s || ''),
    httpGet: async (url) => {
      if (url.indexOf('/v3/geocode/geo') >= 0) {
        return mode === 'amap_fail'
          ? { body: JSON.stringify({ status: '0', info: 'INVALID_USER_KEY', infocode: '10001' }), status: 200 }
          : { body: JSON.stringify({ status: '1', geocodes: [{ formatted_address: '上海市', location: '121.47,31.23', adcode: '310000' }] }), status: 200 }
      }
      if (url.indexOf('/v3/weather/weatherInfo') >= 0) {
        return mode === 'amap_fail'
          ? { body: JSON.stringify({ status: '0', info: 'INVALID_USER_KEY' }), status: 200 }
          : { body: JSON.stringify({ status: '1', lives: [{ weather: '晴', temperature: '26', humidity: '60', winddirection: '东南', windpower: '3' }] }), status: 200 }
      }
      if (url.indexOf('geocoding-api.open-meteo.com') >= 0) {
        return { body: JSON.stringify({ results: [{ latitude: 31.2, longitude: 121.5 }] }), status: 200 }
      }
      if (url.indexOf('api.open-meteo.com') >= 0) {
        return { body: JSON.stringify({ daily: { weather_code: [1], temperature_2m_max: [28], temperature_2m_min: [20], precipitation_probability_max: [10] } }), status: 200 }
      }
      return { body: '{}', status: 404 }
    }
  }
}
function dailyMod(mode, src) {
  return compile(src || raw.daily, P.daily, { './feeds': fakeFeeds(mode) })
}

// ── 前端渲染树：复用项目里的 TSX → CJS → vm 真跑写法 ──
const h = (type, props, ...children) => ({ type, props: props || {}, children })
function compilePage(src) {
  const js = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React }
  }).outputText
  const stubs = {
    react: { createElement: h, Fragment: 'fragment', default: { createElement: h } },
'@/components/Icon': { Ico: (p) => h('ico', p) },
    '@/components/BriefNote': { __esModule: true, default: 'BriefNote' },
    '@/wx/page-runtime': { Page: (spec) => spec },
    '@/wx': { wx: { showModal: async () => ({ confirm: false }), showToast: () => {} } },
    '@/wx/bridge': { getRouter: () => ({ navigate: () => {} }) },
    '@/lib/api': { call: async () => ({ ok: true, data: {} }), callAuto: async () => ({ ok: true }) }
  }
  const sandbox = {
    exports: {}, module: { exports: {} }, console,
    require: (name) => {
      if (Object.prototype.hasOwnProperty.call(stubs, name)) return stubs[name]
      throw new Error('未打桩的模块: ' + name)
    },
    setTimeout, Promise, Date, JSON, String, Number, Array, Object, Math
  }
  vm.runInNewContext(js, sandbox, { filename: 'Ai.page.tsx' })
  return sandbox.module.exports.AiPage || sandbox.exports.AiPage
}
function collect(root) {
  const nodes = [], texts = []
  function walk(n) {
    if (n === null || n === undefined || typeof n === 'boolean') return
    if (Array.isArray(n)) { n.forEach(walk); return }
    if (typeof n === 'string' || typeof n === 'number') { texts.push(String(n)); return }
    if (typeof n === 'object' && (n.props || n.type)) {
      nodes.push(n)
      if (n.children) n.children.forEach(walk)
      if (n.props && n.props.children) walk(n.props.children)
    }
  }
  walk(root)
  return { nodes, texts }
}
function cls(n) { return String((n.props && n.props.className) || '') }
// JSX 编译器把子节点放进 rest 参数（n.children），不是 props.children。
// 守卫必须先证明「按钮提取数 > 0」，否则空数组 .every 会恒真 ⇒ 假绿。
function nodeText(n) {
  if (n === null || n === undefined || typeof n === 'boolean') return ''
  if (typeof n === 'string' || typeof n === 'number') return String(n)
  if (Array.isArray(n)) return n.map(nodeText).join('')
  if (typeof n === 'object') return nodeText(n.children) + nodeText(n.props && n.props.children)
  return ''
}
function saveButtons(t) {
  return t.nodes.filter(n => n.type === 'button' && nodeText(n).indexOf('保存本卡片') >= 0)
}
function tabNames(t) {
  return t.nodes.filter(n => n.type === 'button' && cls(n).split(/\s+/).indexOf('tab') >= 0).map(nodeText)
}
function ofClass(t, c) { return t.nodes.filter(n => cls(n).split(/\s+/).indexOf(c) >= 0) }
function treeOf(spec, over) {
  const data = Object.assign({}, spec.data, over || {})
  const ctx = Object.assign({}, spec, { data, setData() {} })
  return collect(spec.render.call(ctx, ctx))
}
const pageSpec = compilePage(raw.aiPage)
const KEY_VIEW = svc.publicView({ values: { AMAP_KEY: 'abcd1234efgh5678', AMAP_CITY: '上海' } }, USER)
const jPage = (spec) => {
  const t = treeOf(spec, { tab: 'keys', keyCards: KEY_VIEW.cards, keyValues: {}, keyRevealed: {}, keyHidden: {}, keyClear: {}, keyStatus: KEY_VIEW.status, keyCity: '上海' })
  const cards = ofClass(t, 'ai-keys-card')
  const rows = ofClass(t, 'ai-keys-row')
  // 1.2 起「第三方 API Keys」多了一张独立的 ShowAPI 凭据卡（ak-plg-*），它也有密码框。
  // 这里按 class 锁定「只数小程序三张服务卡的密码框」，新卡的密码框由 E9/E10 单独锁死，
  // 两边都是强契约，不是把 6 放宽成 7 的假绿。
  const pwd = t.nodes.filter(n => n.type === 'input' && n.props.type === 'password' &&
    cls(n).split(/\s+/).indexOf('ai-keys-secret') >= 0)
  const saves = saveButtons(t)
  return cards.length === 3 && rows.length === 8 && pwd.length === 6 && saves.length === 3 &&
    t.texts.join(' ').indexOf('高德地图 API 配置') >= 0
}

async function main() {
  section('B3 / B6-B10. 保存语义真跑')
  ok('B3 read 缺 botAppId 一律 null（不回退 env / 系统共享 key）',
    (await svc.read(() => { throw new Error('不该访问数据库') }, {})) === null &&
    (await svc.read(() => { throw new Error('不该访问数据库') }, { uid: 'u1' })) === null &&
    svc.publicView(null, { uid: 'u1' }).needBot === true)
  const db1 = makeDb()
  const s1 = await svc.save(db1.coll, USER, { card: 'amap', values: { AMAP_KEY: 'abcd1234efgh5678', AMAP_CITY: '上海' }, clear: [] })
  ok('B6 首存成功、按双键落 service_keys、返回 changed 明细',
    !s1.error && s1.persisted === true && s1.changed.length === 2 &&
    !!db1.store.service_keys && db1.store.service_keys[0].botAppId === 'APP1')
  const s2 = await svc.save(db1.coll, USER, { card: 'amap', values: { AMAP_KEY: '' }, clear: [] })
  ok('B7 留空不修改已存 Key（前端只回掩码也不会把值冲掉）',
    !s2.error && s2.changed.length === 0 &&
    db1.store.service_keys[0].values.AMAP_KEY === 'abcd1234efgh5678')
  const s3 = await svc.save(db1.coll, USER, { card: 'amap', values: {}, clear: ['AMAP_KEY'] })
  ok('B8 显式 clear 才清空，且不影响同卡其它字段',
    !s3.error && s3.cleared.indexOf('AMAP_KEY') >= 0 &&
    !db1.store.service_keys[0].values.AMAP_KEY &&
    db1.store.service_keys[0].values.AMAP_CITY === '上海')
  const s4 = await svc.save(db1.coll, USER, { card: 'amap', values: { HACK_KEY: 'x' }, clear: [] })
  const s5 = await svc.save(db1.coll, USER, { card: 'ghost', values: {}, clear: [] })
  ok('B9 严格白名单：未知字段 / 未知卡片都拒绝，不静默吞',
    !!s4.error && !!s5.error && !db1.store.service_keys[0].values.HACK_KEY)
  const s6 = await svc.save(() => { throw new Error('DB DOWN') }, { uid: 'u9', botAppId: 'APP9' },
    { card: 'baidu', values: { BAIDU_API_KEY: 'bk12345678' }, clear: [] })
  ok('B10 DB 故障时降级内存且不假绿（persisted=false）',
    !s6.error && s6.persisted === false &&
    (await svc.amapKeyFor(() => { throw new Error('DB DOWN') }, { uid: 'u9', botAppId: 'APP9' })) === '')

  section('C. ai/api-keys/* 三个 action 真跑')
  const db2 = makeDb()
  const c0 = await action(db2, 'ai/api-keys/get', {}, { uid: '' })
  ok('C1 未登录 handler 被 401 门控挡住', c0.ok === false && c0.code === 401)
  const c1 = await action(db2, 'ai/api-keys/get', {}, { uid: 'u1', botAppId: '' })
  ok('C2 缺 botAppId 返回 needBot 空配置，不回退系统 key',
    c1.ok === true && c1.data.needBot === true && c1.data.cards.length === 3 &&
    c1.data.cards.every(c => c.complete === false))
  const c2 = await action(db2, 'ai/api-keys/set', { card: 'amap', values: { AMAP_KEY: 'abcd1234efgh5678' }, clear: [] })
  ok('C3 单卡保存成功并回传 changed / persisted', c2.ok === true && c2.data.persisted === true &&
    c2.data.changed.indexOf('AMAP_KEY') >= 0)
  const c3 = await action(db2, 'ai/api-keys/get', {})
  const amapField = c3.data.cards[0].fields[0]
  ok('C4 get 只回掩码，明文 Key 一次都不出现在响应里',
    amapField.value === '' && amapField.mask === 'abcd****5678' &&
    JSON.stringify(c3.data).indexOf('abcd1234efgh5678') < 0)
  const c4 = await action(db2, 'ai/api-keys/set', { card: 'amap', values: { AMAP_KEY: '' }, clear: [] })
  const c5 = await action(db2, 'ai/api-keys/get', {})
  ok('C5 留空二次保存不修改；消息如实说明「没有需要写入的改动」',
    c4.ok === true && c4.message.indexOf('没有需要写入的改动') >= 0 &&
    c5.data.cards[0].fields[0].hasValue === true)
  const c6 = await action(db2, 'ai/api-keys/set', { card: 'amap', values: {}, clear: ['AMAP_KEY'] })
  ok('C6 显式 clear 清空后 status 回到未配置', c6.ok === true && !c6.data.status.amap.configured)
  const c7 = await action(db2, 'ai/api-keys/set', { card: 'amap', values: { BAD: '1' }, clear: [] })
  const c8 = await action(db2, 'ai/api-keys/set', { card: 'nope', values: {}, clear: [] })
  ok('C7 非法字段 / 卡片返回 400 且不落库', c7.ok === false && c8.ok === false &&
    db2.store.service_keys[0].values.BAD === undefined)
  const c9 = await action(db2, 'ai/api-keys/test', { card: 'amap' })
  ok('C8 没保存 Key 时自检如实失败（不伪造通过）', c9.ok === false && c9.code === 400)
  await action(db2, 'ai/api-keys/set', { card: 'amap', values: { AMAP_KEY: 'abcd1234efgh5678', AMAP_CITY: '上海' }, clear: [] })
  GEO_CALLS.length = 0
  const c10 = await action(db2, 'ai/api-keys/test', { card: 'amap' })
  ok('C9 高德自检真调用地理编码，回传真实地址 / 坐标，且响应不含整串 Key',
    c10.ok === true && c10.data.checked === true && GEO_CALLS.length === 1 &&
    c10.data.address === '上海市' && c10.data.location === '121.47,31.23' &&
    JSON.stringify(c10).indexOf('abcd1234efgh5678') < 0)
  GEO_OK = false
  const c11 = await action(db2, 'ai/api-keys/test', { card: 'amap' })
  GEO_OK = true
  ok('C10 上游报错时逐字透传原因（502），不降级成「成功」',
    c11.ok === false && c11.code === 502 && c11.message.indexOf('INVALID_USER_KEY') >= 0)
  GEO_CALLS.length = 0
  const c12 = await action(db2, 'ai/api-keys/test', { card: 'baidu' })
  const c13 = await action(db2, 'ai/api-keys/test', { card: 'kuaidi' })
  ok('C11 百度不重复自检 / 快递100 如实标「无上游调用入口」，一次外部请求都不发',
    c12.ok === true && c12.data.checked === false && c13.data.checked === false && GEO_CALLS.length === 0)

  section('D. 真实消费：高德天气 / 降级 / 同城状态真值')
  const d1 = dailyMod('amap_ok')
  const w1 = await d1.weatherOf('上海', { amapKey: 'abcd1234efgh5678' })
  ok('D1 有 Key 时天气走高德真实地理编码 + 实况，source=amap',
    w1.ok === true && w1.source === 'amap' && w1.city === '上海市' &&
    w1.text === '晴' && w1.temp === '26°C')
  const g1 = await d1.amapGeocode('abcd1234efgh5678', '上海')
  ok('D2 amapGeocode 真解析 adcode / 坐标；Key 无效时逐字返回上游原因',
    g1.ok === true && g1.adcode === '310000' &&
    (await dailyMod('amap_fail').amapGeocode('abcd1234efgh5678', '上海')).err.indexOf('INVALID_USER_KEY') >= 0)
  ok('D3 scrubKey 把整串 Key 从错误里抹掉（日志禁整串 token）',
    d1.scrubKey('url key=abcd1234efgh5678 failed', 'abcd1234efgh5678').indexOf('abcd1234efgh5678') < 0)
  const w2 = await dailyMod('amap_fail').weatherOf('上海', { amapKey: 'abcd1234efgh5678' })
  ok('D4 高德失败自动回退 open-meteo，diag 逐字写明降级原因',
    w2.ok === true && w2.source === 'open-meteo' &&
    w2.diag.length === 1 && w2.diag[0].indexOf('高德天气不可用') >= 0 &&
    w2.diag[0].indexOf('INVALID_USER_KEY') >= 0)
  const w3 = await dailyMod('amap_ok').weatherOf('上海')
  const w4 = await dailyMod('amap_ok').weatherOf('上海', {})
  ok('D5 无 Key / 空 opts 与旧版行为完全一致（source=open-meteo，diag 空）',
    w3.source === 'open-meteo' && w3.diag.length === 0 &&
    w4.source === 'open-meteo' && w4.diag.length === 0)
  const built = await d1.buildDaily({ modules: ['date', 'weather'], city: '上海', amapKey: 'abcd1234efgh5678' })
  ok('D6 buildDaily 把 amapKey 透传到天气模块（早报 / 定时 / 预览同一路径）',
    built.moduleData.weather.source === 'amap' && built.text.indexOf('26°C') >= 0)

  const local = compile(raw.localRuntime, P.localRuntime, { './serviceKeys': svc })
  const db3 = makeDb()
  const t1 = await local.renderReply(db3.coll, CITY_CMD.r,
    { botAppId: 'APP1', uid: 'u1', matched: '同城状态', source: 'command_defs' })
  ok('D7 「同城状态」未配置时输出未配置真值，模板里的假 ✅ 全被替换',
    t1.text.indexOf('• 高德地图 Key：未配置') >= 0 &&
    t1.text.indexOf('• 百度 AI：未配置') >= 0 &&
    t1.text.indexOf('• 快递100：未配置') >= 0 &&
    t1.text.indexOf('• 默认城市：上海') >= 0 && t1.text.indexOf('✅') < 0)
  await svc.save(db3.coll, { uid: 'u1', botAppId: 'APP1' },
    { card: 'amap', values: { AMAP_KEY: 'abcd1234efgh5678', AMAP_CITY: '杭州' }, clear: [] })
  const t2 = await local.renderReply(db3.coll, CITY_CMD.r,
    { botAppId: 'APP1', uid: 'u1', matched: '同城状态', source: 'command_defs' })
  ok('D8 保存高德 Key / 改默认城市后，命令输出立即变已配置 + 杭州（读的是真库）',
    t2.text.indexOf('• 高德地图 Key：已配置') >= 0 &&
    t2.text.indexOf('• 默认城市：杭州') >= 0 &&
    t2.text.indexOf('• 百度 AI：未配置') >= 0)

  section('E. 前端渲染树 vm 真跑')
  ok('E1 真跑拿到 AiPage spec，且原有 5 个 Tab 一个不少（现在是 6 个）',
    !!pageSpec && typeof pageSpec.render === 'function' &&
    Object.keys(pageSpec).length >= 25 &&
    ['models', 'custom', 'rules', 'chat', 'logs'].every(k => code.aiPage.indexOf("key: '" + k + "'") >= 0) &&
    code.aiPage.indexOf("key: 'keys'") >= 0)
  ok('E1b 渲染树里真有 6 个页签按钮，且「第三方 API Keys」可点（不是只有内容分支）',
    tabNames(treeOf(pageSpec, { tab: 'keys', keyCards: KEY_VIEW.cards })).length === 6 &&
    tabNames(treeOf(pageSpec, { tab: 'keys', keyCards: KEY_VIEW.cards })).indexOf('第三方 API Keys') >= 0)
  ok('E2 keys Tab 真渲染 3 张卡 / 8 个字段行 / 6 个密码框 / 3 个保存按钮', jPage(pageSpec))
  const tKeys = treeOf(pageSpec, {
    tab: 'keys', keyCards: KEY_VIEW.cards, keyValues: {}, keyRevealed: {}, keyHidden: {}, keyClear: {},
    keyStatus: KEY_VIEW.status, keyCity: '上海'
  })
  ok('E3 卡片结构复刻 ai.wxml：标题栏 + 操作区 + 卡片正文 + 字段网格 + 行内眼睛',
    ofClass(tKeys, 'ai-keys-top').length === 3 && ofClass(tKeys, 'ai-keys-actions').length === 3 &&
    ofClass(tKeys, 'ai-keys-body').length === 3 && ofClass(tKeys, 'ai-keys-grid').length === 3 &&
    ofClass(tKeys, 'ai-keys-eye').length === 6)
  ok('E4 secret 字段用 password、非 secret 回显真值（默认城市 = 上海）',
    (() => {
      const isOld = (n) => cls(n).split(/\s+/).indexOf('ak-plg-secret') < 0
      const pwd = tKeys.nodes.filter(n => n.type === 'input' && n.props.type === 'password' &&
        cls(n).split(/\s+/).indexOf('ai-keys-secret') >= 0)
      const text = tKeys.nodes.filter(n => n.type === 'input' && n.props.type === 'text' && isOld(n))
      return pwd.length === 6 && text.length === 2 &&
        text.some(n => n.props.value === '上海' || String(n.props.placeholder).indexOf('默认城市') >= 0)
    })())
  const eyeNodes = tKeys.nodes.filter(n => cls(n) === 'ai-keys-eye')
  const saveNodes = saveButtons(tKeys)
  ok('E5 行内明文切换与单卡保存都走 data-*，事件方法只接 (e)（先自证提取数 > 0）',
    eyeNodes.length === 6 && saveNodes.length === 3 &&
    eyeNodes.every(n => !!n.props['data-field'] && typeof n.props.onClick === 'function') &&
    saveNodes.every(n => !!n.props['data-card'] && typeof n.props.onClick === 'function'),
    { eyes: eyeNodes.length, saves: saveNodes.length })
  const tFold = treeOf(pageSpec, {
    tab: 'keys', keyCards: KEY_VIEW.cards, keyValues: {}, keyRevealed: {},
    keyHidden: { amap: true }, keyClear: {}, keyStatus: KEY_VIEW.status, keyCity: '上海'
  })
  ok('E6 折叠态只收起该卡正文，其余两张仍完整展示',
    ofClass(tFold, 'ai-keys-card').length === 3 && ofClass(tFold, 'ai-keys-body').length === 2 &&
    ofClass(tFold, 'is-fold').length === 1)
  const tModels = treeOf(pageSpec, { tab: 'models', presets: { deepseek: { name: 'DeepSeek' } }, providers: { deepseek: {} } })
  ok('E7 原有「服务商配置」Tab 渲染不受影响（保存全部配置仍在）',
    tModels.texts.join(' ').indexOf('保存全部配置') >= 0)
  ok('E8 折叠 / 明文 / 清空 / 保存 / 检查连通 五个方法都挂在 spec 上',
    ['toggleKeyCard', 'toggleKeyReveal', 'toggleKeyClear', 'saveKeyCard', 'testKeyCard', 'loadKeys']
      .every(k => typeof pageSpec[k] === 'function'))
  ok('E9 新增 ShowAPI 凭据卡独立渲染（ak-plg-*），不污染三张服务卡的结构计数',
    ofClass(tKeys, 'ai-keys-card').length === 3 &&
    ofClass(tKeys, 'ak-plg-card').length === 1 &&
    ofClass(tKeys, 'ak-plg-secret').length === 1 &&
    ofClass(tKeys, 'ak-plg-eye').length === 1 &&
    tKeys.nodes.filter(n => n.type === 'button' && nodeText(n).indexOf('保存凭据') >= 0).length === 1 &&
    tKeys.texts.join(' ').indexOf('菜谱大全 · ShowAPI') >= 0)
  const tGate = treeOf(pageSpec, { tab: 'keys', keyCards: KEY_VIEW.cards, keyNeedBot: true })
  const gateSave = tGate.nodes.filter(n => n.type === 'button' && nodeText(n).indexOf('保存凭据') >= 0)
  const gateInput = tGate.nodes.filter(n => n.type === 'input' &&
    cls(n).split(/\s+/).indexOf('ak-plg-secret') >= 0)
  ok('E10 未绑定机器人时 ShowAPI 卡片的保存按钮与输入框都被门控禁用',
    gateSave.length === 1 && gateSave[0].props.disabled === true &&
    gateInput.length === 1 && gateInput[0].props.disabled === true)
  ok('E11 凭据卡只走三个登录态 action，onLoad 真加载，占位只用后端掩码',
    ['get', 'set', 'test'].every(a => code.aiPage.indexOf("plugin/runtime/credential/" + a) >= 0) &&
    /onLoad\(\) \{[^}]*this\.loadPlgCred\(\)/.test(code.aiPage) &&
    code.aiPage.indexOf('plgField.mask') >= 0 &&
    code.aiPage.indexOf("plgCredInput: ''") >= 0)

  section('F. 变异测试：改坏实现，判据必须翻红')
  function variant(src, from, to) { return src.indexOf(from) >= 0 ? src.split(from).join(to) : src }
  const v1 = variant(raw.serviceKeys, "value: f.secret ? '' : raw", 'value: raw')
  ok('F1 变异源替换成功（publicView 回明文）', v1 !== raw.serviceKeys)
  ok('F1b 回传明文 ⇒ B2 掩码判据翻红', !jMask(compile(v1, P.serviceKeys)))

  const v2 = variant(raw.serviceKeys,
    "if (!allowed[k]) return { error: '字段「' + k + '」不属于卡片 ' + card.id }",
    'if (!allowed[k]) continue')
  ok('F2 变异源替换成功（放开未知字段）', v2 !== raw.serviceKeys)
  const svc2 = compile(v2, P.serviceKeys)
  const v2res = await svc2.save(makeDb().coll, USER, { card: 'amap', values: { HACK: '1' }, clear: [] })
  ok('F2b 放开白名单 ⇒ B9 拒绝判据翻红', v2res.error === undefined)

  const v3 = variant(raw.daily, "diag.push('高德天气不可用：' + a.err + ' → 已回退 open-meteo')", "diag.push('')")
  ok('F3 变异源替换成功（降级不留原因）', v3 !== raw.daily)
  const wv3 = await dailyMod('amap_fail', v3).weatherOf('上海', { amapKey: 'abcd1234efgh5678' })
  ok('F3b 抹掉降级原因 ⇒ D4 判据翻红',
    !(wv3.diag.length === 1 && wv3.diag[0].indexOf('高德天气不可用') >= 0))

  const v4 = variant(raw.localRuntime, 'out = out.replace(STATUS_BLOCK_RE, truth)', '/* removed */')
  ok('F4 变异源替换成功（撤掉状态真值替换）', v4 !== raw.localRuntime && !jLocal(v4))
  const local4 = compile(v4, P.localRuntime, { './serviceKeys': svc })
  const t4 = await local4.renderReply(makeDb().coll, CITY_CMD.r,
    { botAppId: 'APP1', uid: 'u1', matched: '同城状态', source: 'command_defs' })
  ok('F4b 撤掉渲染替换 ⇒ 假 ✅ 又出现，D7 判据翻红', t4.text.indexOf('✅') >= 0)

  const v5 = variant(raw.aiPage, "{ key: 'keys', name: '第三方 API Keys' },", '')
  ok('F5 变异源替换成功（删掉 keys 页签）', v5 !== raw.aiPage)
  const spec5 = compilePage(v5)
  ok('F5b 删掉 keys 页签 ⇒ 页签判据翻红（内容分支还在，但用户已经点不到）',
    tabNames(treeOf(spec5, { tab: 'keys', keyCards: KEY_VIEW.cards })).indexOf('第三方 API Keys') < 0 &&
    jPage(spec5))

  const v6 = variant(raw.dailyAction, 'amapKey: await serviceKeys.amapKeyFor(coll, user),', '')
  ok('F6 变异源替换成功（早报不再按机器人读 Key）',
    v6 !== raw.dailyAction && !jDailyAction(v6))
  const v7 = variant(raw.index, "require('./apiKeys').regAll(reg)", '')
  ok('F7 变异源替换成功（撤掉 action 注册）', v7 !== raw.index && !jIndex(v7))
  const v8 = variant(raw.tasks, 'amapKey: await serviceKeys.amapKeyFor(coll, who),', '')
  ok('F8 变异源替换成功（定时早报预览不读 Key）', v8 !== raw.tasks && !jTasks(v8))

  console.log('\n==============================================')
  if (fail) {
    console.log('[FAIL] 失败 ' + fail + ' 条 / 共 ' + (pass + fail) + ' 条')
    failed.forEach(f => console.log('   - ' + f))
    process.exit(1)
  }
  console.log('[PASS] 全部通过：' + pass + ' 条断言')
}

main().catch(e => {
  console.error('[ERROR] 守卫自身异常：' + (e && e.stack || e))
  process.exit(1)
})
