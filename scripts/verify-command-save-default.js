'use strict'
/**
 * 命令库「设置默认 / 恢复默认优先还原快照」守卫（真跑 + 变异翻红）
 * ─────────────────────────────────────────────────────────────────────────
 * 需求（用户选「存为我的默认」）：工具栏加「设置默认」按钮，把当前整套命令库配置
 * 存为快照；之后点「恢复默认」优先整体还原该快照；从没设过时仍走原出厂重置。
 *
 * 配置数据面 = bot_config 5 类文档（modules_override / module_override /
 * command_order_override / command_tree_override / command_cols）+ 3 集合
 * （custom_commands / bot_modules / bot_module_templates）。整存整取避免漏项。
 *
 * 校验：
 *   A. save_default 真跑：快照落库含全部 5 类配置文档 + 3 集合全量；scope 隔离。
 *   B. reset_builtin 有快照：整体还原（开关/改名/顺序/层级/列数/自建模块/自定义命令/模板），
 *      message 标记 restoredFrom='snapshot'。
 *   C. reset_builtin 无快照：走原出厂逻辑（disabledModules 清空、内置模板副本清除），
 *      restoredFrom 非 snapshot。
 *   D. 前端源码契约：工具栏有「设置默认」按钮 + saveDefault 方法调 command/save_default。
 *   E. 变异翻红：M1 快照不存 command_cols → 列数漏还原；M2 reset 不读快照 → 走出厂丢用户配置；
 *      M3 前端无「设置默认」按钮。
 *
 * 运行：node scripts/verify-command-save-default.js
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const CMDS_JS = fs.readFileSync(path.join(ROOT, 'server/src/actions/commands.js'), 'utf8')
const TSX = fs.readFileSync(path.join(ROOT, 'desktop/src/pages/commands/Commands.page.tsx'), 'utf8')

let pass = 0, fail = 0, mutations = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  [ok] ' + name) }
  else { fail++; bad.push(name); console.log('  [FAIL] ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 300))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

function md(d, q) {
  if (!q) return true
  for (const k in q) if (Object.prototype.hasOwnProperty.call(q, k) && String(d[k]) !== String(q[k])) return false
  return true
}
function makeStore(seed) {
  const data = seed || {}
  const col = (name) => {
    if (!data[name]) data[name] = []
    const arr = data[name]
    const cp = (x) => JSON.parse(JSON.stringify(x))
    return {
      insertOne(doc) { arr.push(cp(doc)); return { insertedId: 1 } },
      findOne(q) { const r = arr.find(d => md(d, q)); return r ? cp(r) : null },
      find(q) { return { toArray: async () => arr.filter(d => md(d, q)).map(cp) } },
      updateOne(q, upd) { const i = arr.findIndex(d => md(d, q)); if (i >= 0 && upd && upd.$set) Object.assign(arr[i], upd.$set); return { matchedCount: i >= 0 ? 1 : 0 } },
      updateMany(q, upd) { let n = 0; for (const d of arr) if (md(d, q)) { if (upd && upd.$set) Object.assign(d, upd.$set); n++ } return { matchedCount: n } },
      deleteOne(q) { const i = arr.findIndex(d => md(d, q)); if (i >= 0) { arr.splice(i, 1); return { deletedCount: 1 } } return { deletedCount: 0 } },
      deleteMany(q) { const b = arr.length; for (let i = arr.length - 1; i >= 0; i--) if (md(arr[i], q)) arr.splice(i, 1); return { deletedCount: b - arr.length } }
    }
  }
  return { col, data }
}
function loadCmds(src) {
  const handlers = {}
  const baseDir = path.join(ROOT, 'server/src/actions')
  const req = (id) => (id.charAt(0) === '.') ? require(path.resolve(baseDir, id)) : require(id)
  const mod = { exports: {} }
  new Function('require', 'module', 'exports', '__filename', '__dirname', src)(
    req, mod, mod.exports, path.join(baseDir, 'commands.js'), baseDir)
  mod.exports.regAll((name, fn) => { handlers[name] = fn })
  return { handlers }
}
function replaceOnce(src, from, to, label) {
  const i = src.indexOf(from)
  if (i < 0) throw new Error('变异锚点未找到: ' + label)
  if (src.indexOf(from, i + 1) >= 0) throw new Error('变异锚点不唯一: ' + label)
  return src.slice(0, i) + to + src.slice(i + from.length)
}

const USER = { uid: 'u1', botAppId: 'bot1' }
const S = { ownerUserId: 'u1', botAppId: 'bot1' }
function fullSeed() {
  return {
    bot_config: [
      { ...S, type: 'modules_override', moduleEnabled: { menu_garden: false } },
      { ...S, type: 'module_override', overrides: { menu_garden: { name: '我的花园' } } },
      { ...S, type: 'command_order_override', moduleOrder: ['menu_garden', 'menu_recipe'], order: {}, disabledModules: ['menu_garden'] },
      { ...S, type: 'command_tree_override', parents: { 'menu_garden::x': 'y' }, children: [], moduleParents: {}, bank: [] },
      { ...S, type: 'command_cols', colsByPath: { menu_garden: 2 } }
    ],
    custom_commands: [{ ...S, id: 'cc1', name: '我的命令', reply: 'hi' }],
    bot_modules: [{ ...S, id: 'my_mod', name: '自建模块', enabled: true }],
    bot_module_templates: [{ ...S, id: 'tpl1', name: '模板1', sourceType: 'standby' }]
  }
}
const call = (h, a, p) => h[a]({ payload: p || {}, user: USER, coll: a.__store ? a.__store.col : undefined })
// 便捷：从 handlers 生成带 coll 的调用器
function mkCall(handlers, store) {
  return (action, payload) => handlers[action]({ payload: payload || {}, user: USER, coll: store.col })
}

async function runA() {
  section('A. save_default 采集全量快照')
  const store = makeStore(fullSeed())
  const { handlers } = loadCmds(CMDS_JS)
  const call = mkCall(handlers, store)
  const res = await call('command/save_default')
  ok('save_default 成功', res && res.ok, res)
  const snap = store.data.bot_config.find(d => d.type === 'command_default_snapshot')
  ok('快照文档落库', !!snap)
  ok('快照 scope 隔离', snap && snap.ownerUserId === 'u1' && snap.botAppId === 'bot1', snap && { o: snap.ownerUserId, b: snap.botAppId })
  ok('快照含 5 类 bot_config 文档', snap && snap.configDocs && snap.configDocs.length === 5, snap && snap.configDocs && snap.configDocs.map(x => x.type))
  ok('快照含 command_cols（列数不漏）', snap && snap.configDocs.some(x => x.type === 'command_cols'), snap && snap.configDocs.map(x => x.type))
  ok('快照含 3 个集合全量', snap && snap.collections && ['custom_commands', 'bot_modules', 'bot_module_templates'].every(k => (snap.collections[k] || []).length === 1), snap && snap.collections)
  return { store, handlers, call, snap }
}

async function runB() {
  section('B. 有快照 → 整体还原')
  const store = makeStore(fullSeed())
  const { handlers } = loadCmds(CMDS_JS)
  const call = mkCall(handlers, store)
  await call('command/save_default')
  // 篡改当前配置为「另一套」
  const setCfg = (type, patch) => Object.assign(store.data.bot_config.find(d => d.type === type), patch)
  setCfg('modules_override', { moduleEnabled: { menu_garden: true } })
  setCfg('module_override', { overrides: {} })
  setCfg('command_order_override', { moduleOrder: ['menu_recipe'], disabledModules: [] })
  setCfg('command_tree_override', { parents: {}, bank: [] })
  setCfg('command_cols', { colsByPath: {} })
  store.data.custom_commands.length = 0
  store.data.bot_modules.length = 0
  store.data.bot_module_templates.length = 0
  const reset = await call('command/reset_builtin')
  ok('reset 成功且标记来自快照', reset.ok && reset.data.restoredFrom === 'snapshot', reset)
  ok('message 提示「你设置的默认」', /你设置的默认/.test(reset.message), reset.message)
  const get = (type) => store.data.bot_config.find(d => d.type === type)
  ok('开关还原（garden 仍停用）', get('modules_override').moduleEnabled.menu_garden === false)
  ok('改名还原', get('module_override').overrides.menu_garden.name === '我的花园')
  ok('顺序还原', JSON.stringify(get('command_order_override').moduleOrder) === JSON.stringify(['menu_garden', 'menu_recipe']))
  ok('禁用集合还原', JSON.stringify(get('command_order_override').disabledModules) === JSON.stringify(['menu_garden']))
  ok('层级还原', !!get('command_tree_override').parents['menu_garden::x'])
  ok('列数还原', get('command_cols').colsByPath.menu_garden === 2)
  ok('自建模块还原', store.data.bot_modules.length === 1 && store.data.bot_modules[0].id === 'my_mod')
  ok('自定义命令还原', store.data.custom_commands.length === 1 && store.data.custom_commands[0].id === 'cc1')
  ok('模板库还原', store.data.bot_module_templates.length === 1 && store.data.bot_module_templates[0].id === 'tpl1')
  // 快照本身不被还原流程删掉（下次还能恢复）
  ok('快照保留（可反复恢复）', store.data.bot_config.some(d => d.type === 'command_default_snapshot'))
}

async function runC() {
  section('C. 无快照 → 原出厂兜底')
  const seed = fullSeed()
  seed.bot_config = seed.bot_config.filter(d => d.type === 'command_order_override') // 只有禁用，无快照
  seed.bot_module_templates = [{ ...S, id: 'tplb', sourceType: 'builtin' }]
  const store = makeStore(seed)
  const { handlers } = loadCmds(CMDS_JS)
  const call = mkCall(handlers, store)
  const reset = await call('command/reset_builtin')
  ok('reset 成功', reset.ok, reset)
  ok('未标记快照还原', reset.data.restoredFrom !== 'snapshot', reset.data)
  ok('disabledModules 清空', JSON.stringify(store.data.bot_config.find(d => d.type === 'command_order_override').disabledModules) === '[]')
  ok('内置模板副本清除', store.data.bot_module_templates.length === 0)
}

function runD() {
  section('D. 前端源码契约')
  ok('工具栏有「设置默认」按钮', />设置默认</.test(TSX))
  const i = TSX.indexOf('async saveDefault()')
  ok('找到 saveDefault 方法', i >= 0)
  const body = i >= 0 ? TSX.slice(i, TSX.indexOf('\n  }', i) + 4) : ''
  ok('saveDefault 调 command/save_default', /command\/save_default/.test(body), body)
  ok('按钮绑定 ctx.saveDefault', /onClick=\{ctx\.saveDefault\}/.test(TSX))
}

async function runE() {
  section('E. 变异翻红')
  // M1: 快照不采 command_cols → 列数漏还原
  const m1src = replaceOnce(CMDS_JS,
    "const SNAPSHOT_CONFIG_TYPES = ['modules_override', 'module_override', 'command_order_override', 'command_tree_override', 'command_cols']",
    "const SNAPSHOT_CONFIG_TYPES = ['modules_override', 'module_override', 'command_order_override', 'command_tree_override']", 'M1')
  const s1 = makeStore(fullSeed())
  const h1 = loadCmds(m1src).handlers
  const c1 = mkCall(h1, s1)
  await c1('command/save_default')
  const snap1 = s1.data.bot_config.find(d => d.type === 'command_default_snapshot')
  ok('M1 快照缺 command_cols → 翻红', !snap1.configDocs.some(x => x.type === 'command_cols'))
  mutations++

  // M2: reset 不读快照 → 走出厂丢用户配置
  const m2src = replaceOnce(CMDS_JS,
    '    const snap = await readConfigSnapshot(user, coll)\n    if (snap) {',
    '    const snap = null\n    if (snap) {', 'M2')
  const s2 = makeStore(fullSeed())
  const h2 = loadCmds(m2src).handlers
  const c2 = mkCall(h2, s2)
  await c2('command/save_default')
  const reset2 = await c2('command/reset_builtin')
  ok('M2 reset 不走快照 → 翻红', reset2.data.restoredFrom !== 'snapshot')
  mutations++

  // M3: 前端去掉「设置默认」按钮
  const m3src = replaceOnce(TSX, '>设置默认</button>', '>默认</button>', 'M3')
  ok('M3 前端无「设置默认」按钮 → 翻红', !/>设置默认</.test(m3src))
  mutations++
}

;(async () => {
  await runA()
  await runB()
  await runC()
  runD()
  await runE()
  console.log('\n════════════════════════════════════')
  console.log(`  通过 ${pass} / 失败 ${fail} / 变异 ${mutations}`)
  console.log('════════════════════════════════════')
  if (fail) { console.log('失败项: ' + bad.join(' | ')); process.exit(1) }
  console.log('ALL GREEN')
})().catch(e => { console.error(e); process.exit(1) })
