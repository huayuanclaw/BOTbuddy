#!/usr/bin/env node
'use strict'
// 守卫：通用文件夹插件运行时 + recipe-showapi（在线菜谱，2026 重构后）。
//
// 注：原守卫测试的是已被取代的本地菜谱插件 server/plugins/recipe（本地 recipes.json /
// 本地图 / 本地 matchRecipe）。当前仓库只剩在线插件 recipe-showapi（仅 network、无本地
// 数据、图恒 none、错误码 SHOWAPI_*、需 ctx.requestJson 联网）。本脚本已迁移为：
//   · 夹具指向 recipe-showapi；
//   · 通用安全断言（readAsset 路径穿越 / toggle 双键 / envelope / 坏插件隔离 / 扫描隔离）
//     全部保留；
//   · 本地菜谱专属断言（本地三态图、matchRecipe、recipes.json）已删除——该维度由
//     verify-plugin-showapi.js 64 项综合守卫覆盖，避免重复。
//
// 铁律：vm 真跑 > 正则；async 必 await；剔注释用 TS 扫描器保留源码原文（不转义中文）；
//       变异锚点逐字一致且上下文唯一；坏插件只隔离不假绿；图片三态必须真的跑出来。
//
// 跑法：cd E:/Desktop/BOTbuddy && node scripts/verify-plugin-runtime.js
const fs = require('fs')
const os = require('os')
const path = require('path')
const ROOT = path.resolve(__dirname, '..')
const ts = require(path.join(ROOT, 'desktop', 'node_modules', 'typescript'))

const PLUGIN_ID = 'recipe-showapi'
const P = {
  runtime: 'server/src/pluginRuntime.js',
  action: 'server/src/actions/pluginRuntime.js',
  index: 'server/src/actions/index.js',
  common: 'server/src/actions/_common.js',
  manifest: 'server/plugins/recipe-showapi/manifest.json',
  entry: 'server/plugins/recipe-showapi/index.js',
  data: 'server/plugins/recipe-showapi/data/notes.json',
  readme: 'server/plugins/recipe-showapi/README.md',
  rootReadme: 'server/plugins/README.md',
  doc: 'docs/插件机制方案.md'
}
const R = k => fs.readFileSync(path.join(ROOT, P[k]), 'utf8').replace(/\r\n/g, '\n')
const SRC = {}
for (const k of Object.keys(P)) SRC[k] = R(k)

// 只删注释、保留源码原文（transpileModule 会把中文变成 \uXXXX，中文断言会假失败）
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
  return out
}
const CODE = { runtime: clean(SRC.runtime, 'pluginRuntime.js'), action: clean(SRC.action, 'action.js'), entry: clean(SRC.entry, 'entry.js') }

let pass = 0, fail = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; bad.push(name); console.log('  ✗ ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 320))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }
function replaceOnce(src, from, to, label) {
  const i = src.indexOf(from)
  if (i < 0) throw new Error('变异锚点未找到: ' + label)
  if (src.indexOf(from, i + 1) >= 0) throw new Error('变异锚点不唯一: ' + label)
  return src.slice(0, i) + to + src.slice(i + from.length)
}

const RT = require(path.join(ROOT, 'server/src/pluginRuntime'))
const COMMON = require(path.join(ROOT, 'server/src/actions/_common'))
const HTTP = require(path.join(ROOT, 'server/src/pluginHttp'))
const CREDS = require(path.join(ROOT, 'server/src/pluginCredentials'))
const PLUGIN_DIR = path.join(ROOT, 'server', 'plugins', PLUGIN_ID)

// 受控 HTTP 桩：返回 ShowAPI 1164-4 格式数据；佛跳墙返回 0 条以覆盖「未收录」分支。
// 覆盖在缓存模块实例上，pluginRuntime / pluginMessage 经同一实例拿到桩。
function showapiStub(spec) {
  const dish = (spec && spec.form && spec.form.cpName) || ''
  if (dish === '佛跳墙') {
    return Promise.resolve({ ok: true, data: { showapi_res_code: 0, showapi_res_body: { ret_code: '0', flag: true, datas: [] } } })
  }
  return Promise.resolve({ ok: true, data: { showapi_res_code: 0, showapi_res_body: {
    ret_code: '0', flag: true,
    datas: [{ cpName: dish, des: '经典家常菜', tip: '小火慢炖',
      yl: [{ ylName: '五花肉', ylUnit: '500克' }],
      steps: [{ orderNum: 1, content: '切块' }, { orderNum: 2, content: '焯水' }] }]
  } } })
}
HTTP.requestJson = showapiStub
CREDS.valueFor = async () => 'fake-app-key'

// 临时插件目录：复制真实插件文件夹后做变异，跑完统一清理（只清自己创建的 os.tmpdir 目录）
const TMP = []
function tmpRoot(tag) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'botbuddy-plugin-' + tag + '-'))
  TMP.push(d)
  return d
}
function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true })
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const s = path.join(from, e.name), t = path.join(to, e.name)
    if (e.isDirectory()) copyDir(s, t)
    else fs.copyFileSync(s, t)
  }
}
function pluginRoot(tag) {
  const root = tmpRoot(tag)
  copyDir(PLUGIN_DIR, path.join(root, PLUGIN_ID))
  return root
}
function writeIn(root, rel, text) {
  fs.writeFileSync(path.join(root, PLUGIN_ID, rel), text, 'utf8')
}
process.on('exit', () => { for (const d of TMP) { try { fs.rmSync(d, { recursive: true, force: true }) } catch (e) {} } })

// 变异体 vm 真跑（module.exports 真导出，require 只放必要内置模块）
function loadModule(code, file, extra) {
  const m = { exports: {} }
  const req = id => {
    if (id === 'fs') return fs
    if (id === 'path') return path
    if (extra && Object.prototype.hasOwnProperty.call(extra, id)) return extra[id]
    return require(id)
  }
  const fn = new Function('require', 'module', 'exports', '__filename', '__dirname', code)
  fn(req, m, m.exports, file, path.dirname(file))
  return m.exports
}

/* ═══════════ A. 源码契约 ═══════════ */
section('A. 源码契约（剔注释自证 / 唯一真源 / 接口边界 / 目录齐备）')
ok('A0 剔注释自证：注释探针被真删，关键 token 仍在',
  SRC.runtime.indexOf('不是沙箱') >= 0 && CODE.runtime.indexOf('不是沙箱') < 0 &&
  CODE.runtime.indexOf('scanPlugins') >= 0 && CODE.runtime.indexOf('runPlugin') >= 0 &&
  CODE.runtime.indexOf('safeJoin') >= 0 && CODE.runtime.indexOf('readAsset') >= 0)

ok('A1 入口与资源白名单：id 正则 / 扩展名 / 超时 / 结果上限都有硬约束',
  /const PLUGIN_ID_RE = \/\^\[a-z0-9\]/.test(CODE.runtime) &&
  CODE.runtime.indexOf("ALLOW_ASSET_EXT = ['.svg', '.png', '.jpg', '.jpeg', '.webp', '.gif']") >= 0 &&
  /const RUN_TIMEOUT_MS = 3000/.test(CODE.runtime) &&
  /const MAX_RESULT_CHARS = 200000/.test(CODE.runtime) &&
  CODE.runtime.indexOf("parts.some(p => !p || p === '.' || p === '..')") >= 0)

// manifest 元数据里合法存在 `qq:`（QQ 触发声明），所以「不给 qq 能力」必须
// 只针对真正构造 ctx 的 makeContext 函数体；MC.length 自证防止切片为空造成假绿。
const mcStart = CODE.runtime.indexOf('function makeContext(')
const mcEnd = CODE.runtime.indexOf('\nfunction loadEntry(', mcStart)
const MC = mcStart >= 0 ? CODE.runtime.slice(mcStart, mcEnd > mcStart ? mcEnd : mcStart + 800) : ''
ok('A2 ctx 能力白名单：只给 readAsset/readData/config/log，不给 coll/qq/user/token',
  MC.length > 100 &&
  MC.indexOf('readAsset: name => readAsset') >= 0 &&
  MC.indexOf('readData: name => readData') >= 0 &&
  MC.indexOf('Object.freeze({ ...(manifest.config || {}) })') >= 0 &&
  !/\bcoll\s*:/.test(CODE.runtime) && !/token\s*:/.test(CODE.runtime) &&
  !/\bqq\s*:/.test(MC) && !/\buser\s*:/.test(MC))

ok('A3 单点故障隔离：坏插件进 errors，列表照常返回；入口缓存清理支持重扫',
  CODE.runtime.indexOf("if (info.state === 'error') errors.push") >= 0 &&
  CODE.runtime.indexOf('delete require.cache[require.resolve(file)]') >= 0 &&
  CODE.runtime.indexOf('PLUGIN_ENTRY_INVALID') >= 0 &&
  CODE.runtime.indexOf('PLUGIN_RUNTIME_ERROR') >= 0 && CODE.runtime.indexOf('PLUGIN_TIMEOUT') >= 0)

ok('A4 统一 envelope：插件 ok:false 原样保留，绝不包装成成功',
  /if \(!raw\.ok\) \{/.test(CODE.runtime) &&
  CODE.runtime.indexOf("return errorOf('PLUGIN_RESULT_INVALID'") >= 0 &&
  CODE.runtime.indexOf("ok: false,\n      code:") >= 0 &&
  CODE.runtime.indexOf('error: { code: String(err.code') >= 0)

ok('A5 四个 action 登录态门控，且已挂进 actions/index.js',
  ['list', 'rescan', 'toggle', 'query'].every(a => CODE.action.indexOf("reg('plugin/runtime/" + a + "'") >= 0) &&
  (CODE.action.match(/guard\(user\)/g) || []).length >= 4 &&
  SRC.index.indexOf("require('./pluginRuntime').regAll(reg)") >= 0 &&
  /const PUBLIC = \[/.test(SRC.index) &&
  !/plugin\/runtime\//.test(SRC.index.slice(SRC.index.indexOf('const PUBLIC = ['), SRC.index.indexOf('const PUBLIC = [') + 500)))

ok('A6 recipe-showapi 五部件齐备：配置 / 入口 / 数据 / 资源 / 说明 + 目录级说明',
  fs.existsSync(path.join(PLUGIN_DIR, 'manifest.json')) &&
  fs.existsSync(path.join(PLUGIN_DIR, 'index.js')) &&
  fs.existsSync(path.join(PLUGIN_DIR, 'data', 'notes.json')) &&
  fs.existsSync(path.join(PLUGIN_DIR, 'assets', 'placeholder.svg')) &&
  fs.existsSync(path.join(PLUGIN_DIR, 'README.md')) &&
  fs.existsSync(path.join(ROOT, 'server', 'plugins', 'README.md')))

const mf = JSON.parse(SRC.manifest)
ok('A7 manifest 字段完整且口径写死为在线（不假装本地/联网图源）：声明 network + qq',
  mf.id === 'recipe-showapi' && mf.apiVersion === 1 && mf.entry === 'index.js' &&
  mf.output.schema === 'recipe/v1' && mf.config.imageSource === 'none' &&
  mf.qq && mf.qq.enabled === true && mf.qq.claim === true &&
  mf.network && mf.network.enabled === true && mf.network.host === 'route.showapi.com' &&
  Array.isArray(mf.input.examples) && mf.input.examples.length >= 3 &&
  !/https?:\/\//.test(JSON.stringify(mf)))

ok('A8 入口导出 claim + run，受控 HTTP 注入且图恒 none，绝不自行联网/编造图源',
  CODE.entry.indexOf('function claim(') >= 0 &&
  CODE.entry.indexOf('async run(input, ctx)') >= 0 &&
  CODE.entry.indexOf('HTTP_NOT_AVAILABLE') >= 0 &&
  CODE.entry.indexOf('requestJson') >= 0 &&
  CODE.entry.indexOf("source: 'none'") >= 0 &&
  CODE.entry.indexOf('declineErr') >= 0 &&
  !/fetch\(|https?:\/\//.test(CODE.entry))

/* ═══════════ B. 真实插件目录真跑 ═══════════ */
section('B. 真实插件目录真跑（扫描 / 资源路径穿越 / data 穿越）')
;(async () => {
  const scan = RT.scanPlugins()
  const rs = scan.plugins.find(p => p.id === 'recipe-showapi')
  ok('B1 扫描真实目录：recipe-showapi 在列且 ready，带 network 声明',
    scan.errorCount === 0 && !!rs && rs.state === 'ready' &&
    rs.network && rs.network.enabled === true && rs.network.host === 'route.showapi.com' &&
    rs.hasReadme && rs.placeholderExists,
    { count: scan.count, ids: scan.plugins.map(p => p.id) })

  const info = RT.inspectPlugin(null, 'recipe-showapi')
  const forbidden = [
    RT.readAsset(null, 'recipe-showapi', info, '../index.js'),
    RT.readAsset(null, 'recipe-showapi', info, '../../src/db.js'),
    RT.readAsset(null, 'recipe-showapi', info, '/etc/passwd'),
    RT.readAsset(null, 'recipe-showapi', info, 'placeholder.exe')
  ]
  ok('B2 资源路径穿越 / 绝对路径 / 非法扩展名全部拒绝',
    forbidden.every(r => !r.ok && r.error.code === 'ASSET_PATH_FORBIDDEN'),
    forbidden.map(r => r.error && r.error.code))
  ok('B3 资源不存在如实回 ASSET_NOT_FOUND，不返回空成功',
    (() => { const r = RT.readAsset(null, 'recipe-showapi', info, 'nope.svg'); return !r.ok && r.error.code === 'ASSET_NOT_FOUND' })())
  ok('B4 data/ 路径穿越同样拒绝',
    (() => { const r = RT.readData(null, 'recipe-showapi', '../manifest.json'); return !r.ok && r.error.code === 'DATA_PATH_FORBIDDEN' })())

  /* ═══════════ C. action 真跑（假库 + 双键隔离 + 逐字错误） ═══════════ */
  section('C. action 真跑（假库 / 登录态 / 双键 / 停用 / 错误逐字）')
  function fakeColl(store) {
    const match = (row, q) => Object.keys(q || {}).every(k => String(row[k]) === String(q[k]))
    return name => {
      store[name] = store[name] || []
      return {
        findOne: async q => store[name].find(r => match(r, q)) || null,
        insertOne: async doc => { store[name].push({ ...doc }); return { insertedId: doc._id || 'x' } },
        updateOne: async (q, patch) => {
          const row = store[name].find(r => match(r, q))
          if (row) for (const k of Object.keys(patch.$set || {})) row[k] = patch.$set[k]
          return { modifiedCount: row ? 1 : 0 }
        },
        find: q => ({ toArray: async () => store[name].filter(r => match(r, q)) })
      }
    }
  }
  function handlersOf(actionSrc, store) {
    const handlers = {}
    const mod = loadModule(actionSrc, path.join(ROOT, 'server/src/actions/pluginRuntime.js'), {
      '../pluginRuntime': RT, './_common': COMMON,
      '../pluginHttp': HTTP, '../pluginCredentials': CREDS
    })
    mod.regAll((name, fn) => { handlers[name] = fn })
    return { handlers, coll: fakeColl(store) }
  }
  const store = {}
  const H = handlersOf(SRC.action, store)
  const userA = { uid: 'u_a', botAppId: '1900000001' }
  const userB = { uid: 'u_b', botAppId: '1900000002' }
  const ctxOf = (u, payload) => ({ payload: payload || {}, user: u, coll: H.coll })

  const noLogin = await H.handlers['plugin/runtime/list']({ payload: {}, user: null, coll: H.coll })
  ok('C1 未登录访问列表 → 401（四个 action 都不在 PUBLIC）',
    noLogin.ok === false && noLogin.code === 401)

  const l1 = await H.handlers['plugin/runtime/list'](ctxOf(userA))
  ok('C2 list 返回全部真实插件，recipe-showapi 在列且带 network 摘要',
    l1.ok && l1.data.count >= 1 &&
    l1.data.plugins.some(p => p.id === 'recipe-showapi' && p.network && p.network.enabled) &&
    l1.data.plugins.every(p => p.enabled === true) &&
    l1.data.root.indexOf('server') >= 0 && l1.data.statePersisted === true)

  const off = await H.handlers['plugin/runtime/toggle'](ctxOf(userA, { id: 'recipe-showapi' }))
  ok('C3 toggle 停用写入双键状态', off.ok && off.data.enabled === false &&
    store.bot_config.some(r => r.ownerUserId === 'u_a' && r.botAppId === '1900000001' && r.disabled['recipe-showapi'] === true))

  const qOff = await H.handlers['plugin/runtime/query'](ctxOf(userA, { id: 'recipe-showapi', input: { dish: '红烧肉' } }))
  ok('C4 停用后 query 被拒且错误码可追溯', qOff.ok === false && qOff.data.error.code === 'PLUGIN_DISABLED')

  const lB = await H.handlers['plugin/runtime/list'](ctxOf(userB))
  ok('C5 双键隔离：B 账号不受 A 停用影响', lB.ok && lB.data.plugins.find(p => p.id === 'recipe-showapi').enabled === true)

  await H.handlers['plugin/runtime/toggle'](ctxOf(userA, { id: 'recipe-showapi', enabled: true }))
  const q1 = await H.handlers['plugin/runtime/query'](ctxOf(userA, { id: 'recipe-showapi', input: { dish: '红烧肉' } }))
  ok('C6 query 成功回结构化 result（图恒 none，不写库、不发消息）',
    q1.ok && q1.data.result.schema === 'recipe/v1' && q1.data.meta.pluginId === 'recipe-showapi' &&
    q1.data.result.image.source === 'none' && store.bot_config.length === 1)

  const q2 = await H.handlers['plugin/runtime/query'](ctxOf(userA, { id: 'recipe-showapi', input: { dish: '佛跳墙' } }))
  ok('C7 业务失败逐字回前端（SHOWAPI_NOT_FOUND，不包装成成功）',
    q2.ok === false && q2.data.error.code === 'SHOWAPI_NOT_FOUND')

  const rs2 = await H.handlers['plugin/runtime/rescan'](ctxOf(userA))
  ok('C8 rescan 明确标记重扫并带时间戳', rs2.ok && rs2.data.rescanned === true && !!rs2.data.scannedAt)

  const PublicList = require(path.join(ROOT, 'server/src/actions/index')).PUBLIC
  ok('C9 入口鉴权层：PUBLIC 白名单不含任何 plugin/runtime/*',
    Array.isArray(PublicList) && PublicList.every(a => a.indexOf('plugin/runtime/') < 0))

  /* ═══════════ D. 临时目录变异 / 边界 ═══════════ */
  section('D. 变异与边界（改真实文件后真跑，逐一翻红）')
  let m = 0

  // M4 manifest.apiVersion 改 2 → 加载期拒绝
  {
    const root = pluginRoot('m4')
    writeIn(root, 'manifest.json', fs.readFileSync(path.join(root, PLUGIN_ID, 'manifest.json'), 'utf8').replace('"apiVersion": 1', '"apiVersion": 2'))
    const info = RT.inspectPlugin(root, 'recipe-showapi')
    const r = await RT.runPlugin(root, 'recipe-showapi', { dish: '红烧肉' })
    ok('M4 apiVersion 不支持 → 列表标 error 且执行被拒',
      info.state === 'error' && info.error.code === 'PLUGIN_API_VERSION_UNSUPPORTED' &&
      !r.ok && r.error.code === 'PLUGIN_API_VERSION_UNSUPPORTED'); m++
  }

  // M5 manifest.id 与目录名不一致 → 拒绝
  {
    const root = pluginRoot('m5')
    writeIn(root, 'manifest.json', fs.readFileSync(path.join(root, PLUGIN_ID, 'manifest.json'), 'utf8').replace('"id": "recipe-showapi"', '"id": "other"'))
    const info = RT.inspectPlugin(root, 'recipe-showapi')
    ok('M5 id 与目录名不一致 → PLUGIN_ID_MISMATCH',
      info.state === 'error' && info.error.code === 'PLUGIN_ID_MISMATCH'); m++
  }

  // M6 入口不再导出 run → 拒绝
  {
    const root = pluginRoot('m6')
    writeIn(root, 'index.js', 'module.exports = { onlyData: true }\n')
    const r = await RT.runPlugin(root, 'recipe-showapi', { dish: '红烧肉' })
    ok('M6 入口没有 run → PLUGIN_ENTRY_INVALID', !r.ok && r.error.code === 'PLUGIN_ENTRY_INVALID'); m++
  }

  // M7 坏插件与好插件并存 → 单点故障隔离
  {
    const root = pluginRoot('m7')
    copyDir(path.join(root, PLUGIN_ID), path.join(root, 'broken'))
    fs.writeFileSync(path.join(root, 'broken', 'manifest.json'), '{ not json', 'utf8')
    const scan = RT.scanPlugins(root)
    ok('M7 一个坏插件不拖垮好插件：errors 只记坏的那个，ready 仍在',
      scan.count === 2 && scan.errorCount === 1 && scan.errors[0].id === 'broken' &&
      scan.plugins.some(p => p.id === 'recipe-showapi' && p.state === 'ready')); m++
  }

  // M8 运行时放行 .. 路径 → 资源穿越判据翻红
  {
    const v = loadModule(replaceOnce(SRC.runtime,
      "if (parts.some(p => !p || p === '.' || p === '..')) return null",
      "if (parts.some(p => !p)) return null", 'M8 放行 ..'), path.join(ROOT, 'server/src/pluginRuntime.js'), {})
    const baseInfo = RT.inspectPlugin(null, 'recipe-showapi')
    const before = RT.readAsset(null, 'recipe-showapi', baseInfo, '../assets/placeholder.svg')
    const r = v.readAsset(null, 'recipe-showapi', v.inspectPlugin(null, 'recipe-showapi'), '../assets/placeholder.svg')
    ok('M8 safeJoin 放行 .. → 原版拒绝、变异体真的读到了越界资源（翻红）',
      !before.ok && before.error.code === 'ASSET_PATH_FORBIDDEN' &&
      r.ok === true && !!r.data.dataUrl, { before: before.error && before.error.code, after: r.ok }); m++
  }

  // M9 action query 去掉 disabled 检查 → 停用插件仍执行
  {
    const v = loadModule(replaceOnce(SRC.action,
      "runOpts(user, coll, state.disabled[id] === true)", "runOpts(user, coll, false)", 'M9 忽略停用'),
      path.join(ROOT, 'server/src/actions/pluginRuntime.js'),
      { '../pluginRuntime': RT, './_common': COMMON, '../pluginHttp': HTTP, '../pluginCredentials': CREDS })
    const handlers = {}
    v.regAll((name, fn) => { handlers[name] = fn })
    const store2 = {}
    const coll = fakeColl(store2)
    const u = { uid: 'u_z', botAppId: '1900000009' }
    await handlers['plugin/runtime/toggle']({ payload: { id: 'recipe-showapi', enabled: false }, user: u, coll })
    const r = await handlers['plugin/runtime/query']({ payload: { id: 'recipe-showapi', input: { dish: '红烧肉' } }, user: u, coll })
    ok('M9 忽略停用状态 → 停用插件被偷偷执行（翻红）', r.ok === true); m++
  }

  // M10 运行时把插件失败包装成成功 → envelope 判据翻红
  {
    const v = loadModule(replaceOnce(SRC.runtime,
      "  if (!raw.ok) {", "  if (false) {", 'M10 吞掉业务失败'),
      path.join(ROOT, 'server/src/pluginRuntime.js'), {})
    const r = await v.runPlugin(null, 'recipe-showapi', { dish: '佛跳墙' })
    ok('M10 吞掉插件 ok:false → 统一 envelope 翻红',
      r.ok === true && !!r.data && Array.isArray(r.data.available)); m++
  }

  console.log('\n=== 变异组：' + m + ' ===')
  console.log('\n' + (fail === 0 ? '✅ 全部通过 —— ' : '❌ 存在失败 —— ') + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) { console.log('失败项：\n  - ' + bad.join('\n  - ')); process.exitCode = 1 }
})().catch(e => { console.error('守卫异常:', e && e.stack); process.exitCode = 1 })
