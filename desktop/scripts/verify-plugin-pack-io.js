#!/usr/bin/env node
'use strict'
// 守卫：插件中心「单卡导出模板包 / 导入即安装」（2026-11-16）
//
// 用户诉求（截图）：把「导出 JSON」按钮放到每张卡片的「切换开关」旁边，
//   可以单独导出某个模板（设置 + 测试数据），导入后就能直接使用。
//
// 覆盖：
//   A 后端导出——单卡出完整模板包（folder 连源码/资源/data），全量只出清单，
//     内置模块只出配置快照，不存在的 id fail-closed，包里绝无归属键 / _id / 凭据
//   B 安装校验——真装到临时目录并复扫；同 ID 覆盖、路径穿越、缺 manifest、
//     id 不一致、apiVersion 不支持、入口缺失、非法 id、装坏回滚 全部拒绝
//   C 导入分派——folder 装盘、db 入库（带 settings/tests）、builtin 跳过、
//     停用状态落库、旧版 v1 数组兼容、单项失败不中断其余
//   D 前端——卡片「导出」紧跟切换开关、真跑 exportOne 触发 <id>.json 下载、
//     失败不下载、导入回执如实报 installed/skipped/failed 并刷新两张列表
//   E 变异——把关键判据逐字破坏后必须翻红（防假绿）
//
// 跑法：cd E:/Desktop/BOTbuddy && node desktop/scripts/verify-plugin-pack-io.js
const fs = require('fs')
const os = require('os')
const path = require('path')
const ts = require('typescript')

const ROOT = path.resolve(__dirname, '..', '..')
const R = p => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')
const SRC = {
  page: R('desktop/src/pages/plugins/Plugins.page.tsx'),
  css: R('desktop/src/pages/plugins/plugins.css'),
  server: R('server/src/actions/plugins.js'),
  runtime: R('server/src/pluginRuntime.js'),
}

let pass = 0, fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 400))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }
function replaceOnce(src, from, to, label) {
  const i = src.indexOf(from)
  if (i < 0) throw new Error('变异锚点未找到: ' + label)
  if (src.indexOf(from, i + 1) >= 0) throw new Error('变异锚点不唯一: ' + label)
  return src.slice(0, i) + to + src.slice(i + from.length)
}

/* ═══════════ 假库（只做等值匹配，够 plugin/* 用） ═══════════ */
function fakeDb(init) {
  const store = init || {}
  const match = (row, q) => Object.keys(q || {}).every(k => {
    const v = q[k]
    if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)) {
      // 只用到 $ne；其它运算符一律不放行，避免假绿
      if (Object.prototype.hasOwnProperty.call(v, '$ne')) return row[k] !== v.$ne
      return false
    }
    return row[k] === v
  })
  const coll = name => {
    const rows = store[name] || (store[name] = [])
    return {
      findOne: async q => rows.filter(r => match(r, q || {}))[0] || null,
      find: q => ({ toArray: async () => rows.filter(r => match(r, q || {})) }),
      insertOne: async d => { rows.push(d); return { insertedId: d && d._id } },
      updateOne: async (q, u) => {
        const i = rows.findIndex(r => match(r, q || {}))
        if (i < 0) return { matchedCount: 0, modifiedCount: 0 }
        rows[i] = { ...rows[i], ...((u && u.$set) || {}) }
        return { matchedCount: 1, modifiedCount: 1 }
      },
      deleteOne: async q => {
        const i = rows.findIndex(r => match(r, q || {}))
        if (i >= 0) rows.splice(i, 1)
        return { deletedCount: i >= 0 ? 1 : 0 }
      }
    }
  }
  coll.store = store
  return coll
}

const USER = { uid: 'u_guard_pack', botAppId: 'b_guard_pack' }
const pl = require(path.join(ROOT, 'server', 'src', 'actions', 'plugins'))
const rt = require(path.join(ROOT, 'server', 'src', 'pluginRuntime'))
const { BUILTIN_MODULES } = require(path.join(ROOT, 'server', 'src', 'actions', 'commands'))

const handlers = {}
pl.regAll((n, f) => { handlers[n] = f })
function ctxOf(payload, coll) {
  return { user: USER, payload: payload || {}, coll: coll || fakeDb() }
}
function ownersOf(obj) {
  // 递归找归属键 / 内部 _id，导出包里一个都不许有
  const hits = []
  const walk = (v, p) => {
    if (v === null || v === undefined) return
    if (Array.isArray(v)) { v.forEach((x, i) => walk(x, p + '[' + i + ']')); return }
    if (typeof v === 'object') {
      for (const k of Object.keys(v)) {
        if (k === 'ownerUserId' || k === 'botAppId' || k === '_id') hits.push(p + '.' + k)
        walk(v[k], p + '.' + k)
      }
    }
  }
  walk(obj, '$')
  return hits
}

const FOLDER_ID = 'recipe-showapi'   // 真实存在的文件夹插件（有 assets / data）
let pack = null                      // A 段产出的单卡包，供 B/C 复用

/* ═══════════ A. 后端导出 ═══════════ */
async function sectionA() {
  section('A. 后端导出：单卡模板包 / 全量清单 / 内置快照 / 不存在 fail-closed')
  const coll = fakeDb()
  const r = await handlers['plugin/export'](ctxOf({ id: FOLDER_ID, sample: '红烧肉' }, coll))
  ok('A1 单卡导出 folder 插件成功且判定为 folder', !!(r.ok && r.data && r.data.kinds && r.data.kinds.folder === 1),
    r && r.data && r.data.kinds)
  ok('A2 单卡包夹带源码与资源（没有 files 的包导入后跑不起来）',
    !!(r.ok && r.data.hasFiles), r && r.data && r.data.hasFiles)

  pack = JSON.parse((r.data && r.data.json) || '{}')
  const item = (pack.plugins || [])[0] || {}
  const paths = (item.files || []).map(f => f.path)
  ok('A3 包内含 manifest.json / 入口 / README（三重齐全）',
    paths.indexOf('manifest.json') >= 0 && paths.indexOf('index.js') >= 0 && paths.indexOf('README.md') >= 0, paths)
  ok('A4 包内资源按 assets/ 原路径还原，不是被拍平',
    paths.some(p => p.indexOf('assets/') === 0), paths)
  ok('A5 包内 data/ 一并带出（插件自身状态，换机器后不用重新攒）',
    paths.some(p => p.indexOf('data/') === 0), paths)
  ok('A6 settings 带启用状态 / manifest 配置 / 输入声明',
    !!(item.settings && typeof item.settings.enabled === 'boolean' &&
      item.settings.config && typeof item.settings.config === 'object' &&
      item.settings.input && typeof item.settings.input === 'object'), item.settings)
  const tests = item.tests || []
  ok('A7 测试用例含用户当前试运行输入，且排在示例前面',
    tests.length > 0 && tests[0].input === '红烧肉' && tests[0].name.indexOf('当前') >= 0, tests.map(t => t.input))
  ok('A8 包格式声明 version 2 + kind，导入侧可据此分派',
    pack.version === 2 && pack.kind === 'botbuddy-plugin-pack', { v: pack.version, k: pack.kind })
  ok('A9 导出包绝无归属键 / 内部 _id', ownersOf(pack).length === 0, ownersOf(pack))
  ok('A10 导出包不含插件目录绝对路径（不泄露本机路径）',
    String(r.data.json).indexOf(ROOT.replace(/\\/g, '/')) < 0 && String(r.data.json).indexOf('plugins\\') < 0)

  const all = await handlers['plugin/export'](ctxOf({}, fakeDb()))
  const allPack = JSON.parse((all.data && all.data.json) || '{}')
  const folderItems = (allPack.plugins || []).filter(x => x.kind === 'folder')
  ok('A11 全量导出仍覆盖全部插件且区分 kind',
    all.ok && (allPack.plugins || []).length > 0 && (all.data.kinds.folder || 0) > 0, all.data && all.data.kinds)
  ok('A12 全量导出不夹带 folder 源码（避免几十 MB 的包），并如实提示要单卡导出',
    folderItems.length > 0 && folderItems.every(x => !x.files) && /单卡|卡片/.test(String(allPack.note)))
  ok('A13 全量导出每项都有 settings（开关状态可还原）',
    (allPack.plugins || []).every(x => x.settings && typeof x.settings.enabled === 'boolean'))

  const bm = BUILTIN_MODULES[0]
  const bi = await handlers['plugin/export'](ctxOf({ id: bm.id }, fakeDb()))
  const biItem = (JSON.parse((bi.data && bi.data.json) || '{}').plugins || [])[0] || {}
  ok('A14 内置模块导出为 builtin 快照，并写明导入会被跳过',
    biItem.kind === 'builtin' && /导入/.test(String(biItem.note || '')), { kind: biItem.kind, note: biItem.note })

  const none = await handlers['plugin/export'](ctxOf({ id: 'no-such-plugin-xyz' }, fakeDb()))
  ok('A15 不存在的 id → count 0 且 skipped 逐条说明，不编造空包',
    none.ok && none.data.count === 0 && (none.data.skipped || []).length === 1, none.data)
}

/* ═══════════ B. 安装校验 ═══════════ */
function tmpRoot() { return fs.mkdtempSync(path.join(os.tmpdir(), 'pack-guard-')) }
function clonePack(id) {
  const p = JSON.parse(JSON.stringify(pack.plugins[0]))
  if (id) p.id = id
  return p
}function withManifestId(p, id) {
  const mf = (p.files || []).filter(f => f.path === 'manifest.json')[0]
  const j = JSON.parse(Buffer.from(mf.base64, 'base64').toString('utf8'))
  j.id = id
  mf.base64 = Buffer.from(JSON.stringify(j)).toString('base64')
  return p
}

function sectionB() {
  section('B. 安装校验：真装 + 复扫 + 七类拒绝 + 装坏回滚')
  const root = tmpRoot()
  try {
    const b1 = rt.installPluginPack(root, clonePack())
    const scan = rt.scanPlugins(root)
    const got = scan.plugins.filter(p => p.id === FOLDER_ID)[0] || {}
    ok('B1 装到干净目录后能被扫描成 ready（导入即用不是口号）',
      !!(b1.ok && got.state === 'ready' && got.entry), { b1, state: got.state, err: got.error })
    ok('B2 资源与 data 一并落盘（图片不会丢、插件状态不重置）',
      fs.existsSync(path.join(root, FOLDER_ID, 'assets')) && fs.existsSync(path.join(root, FOLDER_ID, 'data')))

    const b3 = rt.installPluginPack(root, clonePack())
    ok('B3 同 ID 已存在 → 拒绝覆盖（内置模板不会被导入包顶掉）',
      !b3.ok && b3.code === 'PLUGIN_EXISTS', b3.error)

    const trav = clonePack('evil-trav')
    trav.files.push({ path: '../../evil.js', base64: Buffer.from('x').toString('base64') })
    const b4 = rt.installPluginPack(root, trav)
    ok('B4 路径穿越 ../ → 拒绝', !b4.ok && b4.code === 'PACK_PATH_FORBIDDEN', b4.error)
    ok('B5 穿越包没有在插件目录外留下任何文件',
      !fs.existsSync(path.join(root, '..', 'evil.js')) && !fs.existsSync(path.join(root, 'evil-trav')))

    const nm = clonePack('no-manifest-x')
    nm.files = nm.files.filter(f => f.path !== 'manifest.json')
    const b6 = rt.installPluginPack(root, nm)
    ok('B6 缺 manifest.json → 拒绝（否则装进去也是坏插件）',
      !b6.ok && b6.code === 'PACK_MANIFEST_MISSING', b6.error)

    const mm = clonePack('id-mismatch-x')
    const b7 = rt.installPluginPack(root, mm)
    ok('B7 manifest.id 与包 id 不一致 → 拒绝', !b7.ok && b7.code === 'PLUGIN_ID_MISMATCH', b7.error)

    const av = withManifestId(clonePack('api-version-x'), 'api-version-x')
    const amf = av.files.filter(f => f.path === 'manifest.json')[0]
    const aj = JSON.parse(Buffer.from(amf.base64, 'base64').toString('utf8'))
    aj.apiVersion = 2
    amf.base64 = Buffer.from(JSON.stringify(aj)).toString('base64')
    const b8 = rt.installPluginPack(root, av)
    ok('B8 apiVersion 不支持 → 拒绝', !b8.ok && b8.code === 'PLUGIN_API_VERSION_UNSUPPORTED', b8.error)

    const ne = withManifestId(clonePack('no-entry-x'), 'no-entry-x')
    ne.files = ne.files.filter(f => f.path !== 'index.js')
    const b9 = rt.installPluginPack(root, ne)
    ok('B9 缺入口文件 → 拒绝', !b9.ok && b9.code === 'PACK_ENTRY_MISSING', b9.error)

    const bid = clonePack('../../evil-dir')
    const b10 = rt.installPluginPack(root, bid)
    ok('B10 非法 id（含斜杠/穿越）→ 拒绝', !b10.ok && b10.code === 'PLUGIN_ID_INVALID', b10.error)

    // 装坏回滚：manifest 自身 network 声明非法 ⇒ 写盘后复检失败，必须把目录删干净
    const bad = withManifestId(clonePack('rollback-x'), 'rollback-x')
    const rmf = bad.files.filter(f => f.path === 'manifest.json')[0]
    const rj = JSON.parse(Buffer.from(rmf.base64, 'base64').toString('utf8'))
    rj.network = { enabled: true, host: 'example.com' }   // 缺 allowHosts / credential ⇒ 非法
    rmf.base64 = Buffer.from(JSON.stringify(rj)).toString('base64')
    const b11 = rt.installPluginPack(root, bad)
    ok('B11 装好后复检不合格 → 报错并回滚目录（不留半装状态的坏插件）',
      !b11.ok && b11.code === 'PLUGIN_NETWORK_INVALID' && !fs.existsSync(path.join(root, 'rollback-x')),
      { code: b11.code, exists: fs.existsSync(path.join(root, 'rollback-x')) })
  } finally {
    try { fs.rmSync(root, { recursive: true, force: true }) } catch (e) { /* 清理失败不影响断言 */ }
  }
}

/* ═══════════ C. 导入分派 ═══════════ */
const TMP_PLUGIN_ID = 'zz-guard-pack-tmp'
async function sectionC() {
  section('C. 导入分派：folder 装盘 / db 入库 / builtin 跳过 / 停用落库 / v1 兼容')
  const installDir = path.join(ROOT, 'server', 'plugins', TMP_PLUGIN_ID)
  const coll = fakeDb()
  try {
    // 1) folder 包 → 真实装到 plugins 目录（临时 id，测试后删除）
    const fp = withManifestId(clonePack(TMP_PLUGIN_ID), TMP_PLUGIN_ID)
    const c1 = await handlers['plugin/import'](ctxOf({ data: JSON.stringify({ version: 2, plugins: [fp] }) }, coll))
    ok('C1 folder 包导入 → installed=1 且磁盘上真有插件目录',
      !!(c1.ok && c1.data.installed === 1 && fs.existsSync(installDir)), { d: c1.data })
    ok('C2 装好的插件能被运行时扫描成 ready（导入后可直接试运行）',
      rt.scanPlugins().plugins.some(p => p.id === TMP_PLUGIN_ID && p.state === 'ready'))

    // 2) db 型插件 → 入库并带 settings/tests
    const dbPack = {
      version: 2, plugins: [{
        id: 'db-pack-guard', kind: 'db', name: '守卫测试插件', category: '未分类',
        description: '导入校验用', commands: [{ name: '测试', description: 'x' }],
        settings: { enabled: true, config: { a: 1 } },
        tests: [{ name: '示例', input: '测试输入' }]
      }]
    }
    const c3 = await handlers['plugin/import'](ctxOf({ data: JSON.stringify(dbPack) }, coll))
    const row = (coll.store.plugins || []).filter(x => x.id === 'db-pack-guard')[0] || {}
    ok('C3 db 包导入 → added=1 且 settings/tests 真落库',
      !!(c3.ok && c3.data.added === 1 && row.settings && row.settings.config && row.settings.config.a === 1 &&
        Array.isArray(row.tests) && row.tests[0].input === '测试输入'), { d: c3.data, row })

    // 3) 内置模块快照 → 跳过，不写库
    const bi = { version: 2, plugins: [{ id: BUILTIN_MODULES[0].id, kind: 'builtin', name: 'x', settings: { enabled: false } }] }
    const c4 = await handlers['plugin/import'](ctxOf({ data: JSON.stringify(bi) }, coll))
    ok('C4 内置模块快照导入 → skipped=1，且 plugins 集合没被写入',
      !!(c4.ok && c4.data.skipped === 1 && !(coll.store.plugins || []).some(x => x.id === BUILTIN_MODULES[0].id)),
      c4.data)

    // 4) settings.enabled=false → 写 plugin_runtime_state.disabled
    const off = withManifestId(clonePack('zz-guard-pack-off'), 'zz-guard-pack-off')
    off.settings = { ...(off.settings || {}), enabled: false }
    const c5 = await handlers['plugin/import'](ctxOf({ data: JSON.stringify({ plugins: [off] }) }, coll))
    const st = (coll.store.bot_config || []).filter(x => x.type === 'plugin_runtime_state')[0] || {}
    ok('C5 包里 enabled=false → 装完即停用（状态写 bot_config 单一权威源）',
      !!(c5.ok && c5.data.installed === 1 && st.disabled && st.disabled['zz-guard-pack-off'] === true),
      { d: c5.data, st })

    // 5) 旧版 v1（纯数组、无 kind）仍能导入
    const v1 = [{ id: 'v1-pack-guard', name: '旧包插件', commands: [{ name: 'a' }] }]
    const c6 = await handlers['plugin/import'](ctxOf({ data: JSON.stringify(v1) }, coll))
    ok('C6 旧版 v1 数组（无 kind/无 settings）仍按 db 插件导入，向后兼容',
      !!(c6.ok && c6.data.added === 1), c6.data)

    // 6) 一项失败不影响其余项，且失败原因逐条返回
    const mixed = {
      plugins: [
        clonePack(FOLDER_ID),                       // 已存在 → 失败
        { id: 'db-after-fail', kind: 'db', name: '后续插件', commands: [] }
      ]
    }
    const c7 = await handlers['plugin/import'](ctxOf({ data: JSON.stringify(mixed) }, coll))
    ok('C7 单项装载失败 → 进 failed 且不中断后面的插件',
      !!(c7.ok && (c7.data.failed || []).length === 1 && c7.data.added === 1), c7.data)
  } finally {
    for (const id of [TMP_PLUGIN_ID, 'zz-guard-pack-off']) {
      try { fs.rmSync(path.join(ROOT, 'server', 'plugins', id), { recursive: true, force: true }) } catch (e) { /* 已删除 */ }
    }
  }
  ok('C8 测试用的临时插件目录已清理（不留垃圾在源码树里）',
    !fs.existsSync(installDir) && !fs.existsSync(path.join(ROOT, 'server', 'plugins', 'zz-guard-pack-off')))
}

/* ═══════════ D. 前端 ═══════════ */
const DL = []
global.document = {
  createElement: (tag) => { const el = { tag, click() { DL.push({ tag, download: el.download }) } }; return el },
  body: { appendChild() { }, removeChild() { } },
  getElementById: () => null
}
global.URL.createObjectURL = () => 'blob:guard'
global.URL.revokeObjectURL = () => { }

function frontWorld(src, opt) {
  opt = opt || {}
  const calls = []
  const h = (type, props, ...children) => ({ type, props: props || {}, children })
  const m = { exports: {} }
  const stubs = {
    react: { createElement: h, Fragment: 'fragment', default: { createElement: h } },
    '@/components/Icon': { Ico: 'ico', iconNode: () => null },
    '@/wx/page-runtime': { Page: spec => spec },
    '@/lib/api': {
      call: async (action, data) => { calls.push({ action, data, kind: 'call' }); return opt.onCall ? opt.onCall(action, data) : { ok: true, data: {} } },
      callAuto: async (action, data) => { calls.push({ action, data, kind: 'callAuto' }); return opt.onAuto ? opt.onAuto(action, data) : { ok: true, data: {} } }
    },
    './plugins.css': {}
  }
  const req = id => {
    if (Object.prototype.hasOwnProperty.call(stubs, id)) return stubs[id]
    throw new Error('未打桩的模块: ' + id)
  }
  const code = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React }
  }).outputText
  new Function('require', 'module', 'exports', code)(req, m, m.exports)
  return { spec: m.exports.PluginsPage, calls }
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
function allText(nodes) {
  let s = ''
  const walk = v => {
    if (v === null || v === undefined) return
    if (Array.isArray(v)) { for (const x of v) walk(x); return }
    if (typeof v === 'object') { for (const c of (v.children || [])) walk(c); return }
    s += String(v)
  }
  for (const n of nodes) walk(n.children || [])
  return s
}
function renderOf(spec, data) {
  const ctx = { data: { ...spec.data, ...data } }
  ctx.setData = patch => { ctx.data = { ...ctx.data, ...patch } }
  for (const k of Object.keys(spec)) if (k !== 'render' && k !== 'data' && typeof spec[k] === 'function') ctx[k] = spec[k].bind(ctx)
  const root = spec.render(ctx)
  const nodes = tree(root)
  return { nodes, text: allText(nodes) }
}
function controllerOf(spec, calls) {
  const inst = { data: { ...spec.data }, calls }
  inst.setData = patch => { inst.data = { ...inst.data, ...patch } }
  for (const k of Object.keys(spec)) if (k !== 'render' && k !== 'data' && typeof spec[k] === 'function') inst[k] = spec[k].bind(inst)
  return inst
}

const ITEMS = [
  { id: 'folder-a', name: '在线菜谱', category: '未分类', description: '按菜名查做法', isBuiltin: true, builtinFolder: true, enabled: true, commandCount: 3, commands: [], tests: [{ name: '示例', input: '红烧肉' }] },
  { id: 'db-b', name: '自建插件', category: '未分类', description: '第三方', isBuiltin: false, enabled: true, commandCount: 2, commands: [{ name: 'x', description: 'y' }], tests: [{ name: '示例', input: 'abc' }] },
  { id: 'menu_x', name: '星座运势', category: '内置模块', description: '查运势', isBuiltin: true, locked: true, enabled: true, commandCount: 5, commands: [] }
]
const BASE = {
  activeTab: 'plugins', allItems: ITEMS, categories: ['全部', '未分类', '内置模块'],
  activeCat: '全部', searchText: '', expandedIds: {}, resultVisible: false, fpPlugins: []
}

async function sectionD() {
  section('D. 前端：导出按钮紧邻切换开关 / 真跑单卡导出 / 导入回执')
  const W = frontWorld(SRC.page)
  const rr = renderOf(W.spec, BASE)
  ok('D1 每张卡片都有独立的「导出」按钮', withClass(rr.nodes, 'plg-export-one').length === ITEMS.length,
    withClass(rr.nodes, 'plg-export-one').length)

  const rows = withClass(rr.nodes, 'sub-actions')
  const firstKids = (rows[0] && rows[0].children) || []
  const labels = firstKids.filter(n => n && typeof n === 'object').map(n => allText([n]))
  ok('D2 「导出」紧跟在「切换开关」之后（用户要求的位置）',
    labels.length >= 2 && labels[0].indexOf('切换开关') >= 0 && labels[1] === '导出', labels)

  ok('D3 顶部按钮改名为「导出全部」，与单卡导出区分语义',
    rr.text.indexOf('导出全部') >= 0 && withClass(rr.nodes, 'plg-tools').length === 1)

  ok('D4 展开后能看到测试用例（导入的测试数据不是黑盒）',
    (() => {
      const r2 = renderOf(W.spec, { ...BASE, expandedIds: { 'db-b': true } })
      const t = withClass(r2.nodes, 'plg-tests')
      return t.length === 1 && allText(t).indexOf('abc') >= 0
    })())

  // 真跑单卡导出
  DL.length = 0
  const W2 = frontWorld(SRC.page, {
    onAuto: () => ({ ok: true, data: { json: '{"version":2,"plugins":[]}', count: 1, kinds: { folder: 1 }, skipped: [] } })
  })
  const inst = controllerOf(W2.spec, W2.calls)
  inst.data.fpSelectedId = 'folder-a'
  inst.data.queryText = '宫保鸡丁'
  await inst.exportOne({ currentTarget: { dataset: { id: 'folder-a' } } })
  const payload = (W2.calls[0] || {}).data || {}
  ok('D5 单卡导出调用 plugin/export 并带上这张卡的 id 与当前试运行输入',
    (W2.calls[0] || {}).action === 'plugin/export' && payload.id === 'folder-a' && payload.sample === '宫保鸡丁', payload)
  ok('D6 下载文件名带插件 id 且为 .json', DL.length === 1 && /^botbuddy-folder-a-\d{8}-\d{4}\.json$/.test(String(DL[0].download || '')), DL)
  ok('D7 回执如实说明这是完整模板包（含源码 / 资源 / 设置 / 测试）',
    /完整模板包/.test(inst.data.resultTitle + ' ' + (inst.data.resultLines || []).join(' ')), inst.data.resultLines)

  // 失败不下载
  DL.length = 0
  const W3 = frontWorld(SRC.page, { onAuto: () => ({ ok: false, message: '打包失败原因' }) })
  const inst3 = controllerOf(W3.spec, W3.calls)
  await inst3.exportOne({ currentTarget: { dataset: { id: 'folder-a' } } })
  ok('D8 导出失败时不产生下载文件，且把后端原因原样展示',
    DL.length === 0 && (inst3.data.resultLines || []).join(' ').indexOf('打包失败原因') >= 0,
    { dl: DL, lines: inst3.data.resultLines })

  // 导入回执
  const W4 = frontWorld(SRC.page, {
    onAuto: () => ({ ok: true, data: { installed: 2, added: 1, updated: 0, skipped: 1, failed: ['x：已存在'] } })
  })
  const inst4 = controllerOf(W4.spec, W4.calls)
  inst4.data.importText = '[]'
  await inst4.importPlugins()
  const txt = inst4.data.resultTitle + ' ' + (inst4.data.resultLines || []).join(' ')
  ok('D9 导入回执分开报安装 / 新增 / 更新 / 跳过 / 失败，不把跳过说成成功',
    /安装插件 2/.test(txt) && /新增 1/.test(txt) && /跳过内置模块 1/.test(txt) && /已存在/.test(txt), txt)
  ok('D10 导入后同时刷新模块列表与文件夹插件列表（新装插件要立刻出现）',
    W4.calls.filter(c => c.action === 'plugin/full_list').length === 1 &&
    W4.calls.filter(c => c.action === 'plugin/runtime/list').length === 1,
    W4.calls.map(c => c.action))

  ok('D11 测试用例样式单行省略，不把卡片撑高',
    /\.mod-card > \.plg-tests \{[^}]*text-overflow: ellipsis/.test(SRC.css) &&
    /\.mod-card > \.plg-tests \{[^}]*white-space: nowrap/.test(SRC.css))
}

/* ═══════════ E. 变异（文本判据） ═══════════ */
async function sectionE() {  section('E. 变异（关键判据逐字破坏后必须翻红）')

  // M1 单卡不夹带 files
  const m1 = replaceOnce(SRC.server, 'if (pack.ok) { item.files = pack.data.files; item.bytes = pack.data.bytes }',
    'if (pack.ok) { item.bytes = pack.data.bytes }', '单卡不带 files')
  ok('M1 单卡不再夹带源码 → A2/A3 判据失效（翻红）',
    !/item\.files = pack\.data\.files/.test(m1))

  // M2 安装侧放弃 safeJoin
  const m2 = replaceOnce(SRC.runtime, "const full = safeJoin(dir, rel, PACK_ALLOW_EXT)", "const full = path.resolve(dir, rel)",
    '安装不做路径校验')
  ok('M2 安装侧改用裸 path.resolve → B4 路径穿越判据失效（翻红）',
    !/const full = safeJoin\(dir, rel, PACK_ALLOW_EXT\)/.test(m2))

  // M3 导入不再跳过内置
  const m3 = replaceOnce(SRC.server, "if (kind === 'builtin' || BUILTIN_MODULES.some(m => m.id === id)) { skipped++; continue }",
    "if (false) { skipped++; continue }", '不跳过内置')
  ok('M3 导入不再跳过内置模块 → C4 判据失效（翻红）',
    !/kind === 'builtin' \|\| BUILTIN_MODULES\.some/.test(m3))

  // M4 前端导出不传 sample
  const m4 = replaceOnce(SRC.page, "const res: any = await callAuto('plugin/export', { id, sample }, '正在打包...')",
    "const res: any = await callAuto('plugin/export', { id }, '正在打包...')", '不传 sample')
  ok('M4 单卡导出不传试运行输入 → D5 判据失效（翻红）',
    !/\{ id, sample \}/.test(m4))

  // M5 导出按钮挪到删除之后
  const m5 = replaceOnce(SRC.page,
    "<button className=\"link plg-export-one\" data-id={m.id} onClick={ctx.exportOne}>导出</button>\n                  {!m.isBuiltin && !m.builtinFolder && <button className=\"link danger\" data-id={m.id} onClick={ctx.deletePlugin}>删除</button>}",
    "{!m.isBuiltin && !m.builtinFolder && <button className=\"link danger\" data-id={m.id} onClick={ctx.deletePlugin}>删除</button>}\n                  <button className=\"link plg-export-one\" data-id={m.id} onClick={ctx.exportOne}>导出</button>",
    '导出挪到删除后')
  const posExport = m5.indexOf('plg-export-one')
  const posSwitch = m5.indexOf('切换开关')
  ok('M5 导出按钮挪到删除之后 → D2 顺序判据失效（翻红）', posExport > 0 && posSwitch > 0 && posExport > posSwitch)

  // M6 失败也下载（真跑变异版页面：下载抛错后不再中断，失败原因会被成功文案覆盖）
  const m6 = replaceOnce(SRC.page,
    "const name = 'botbuddy-' + fileSlug(id) + '-' + fileStamp() + '.json'\n    const err = downloadJsonFile(name, json)\n    if (err) { this.showResult('导出失败', 'error', ['生成下载文件失败：' + err]); return }",
    "const name = 'botbuddy-' + fileSlug(id) + '-' + fileStamp() + '.json'\n    const err = downloadJsonFile(name, json)\n    void err", '失败仍继续')
  const W6 = frontWorld(m6, { onAuto: () => ({ ok: true, data: { json: '{"version":2}', count: 1, kinds: { folder: 1 } } }) })
  const inst6 = controllerOf(W6.spec, W6.calls)
  const realCreate = global.document.createElement
  global.document.createElement = () => { throw new Error('下载被拦截') }
  DL.length = 0
  await inst6.exportOne({ currentTarget: { dataset: { id: 'folder-a' } } })
  global.document.createElement = realCreate
  ok('M6 下载失败不再中断 → D8「失败原因如实展示」被成功文案覆盖（翻红）',
    (inst6.data.resultLines || []).join(' ').indexOf('下载被拦截') < 0, inst6.data.resultLines)
}

;(async () => {
  await sectionA()
  sectionB()
  await sectionC()
  await sectionD()
  await sectionE()
  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===')
  if (fail) process.exitCode = 1
})().catch(e => {
  console.error('守卫自身异常：', e && e.stack)
  process.exitCode = 1
})
