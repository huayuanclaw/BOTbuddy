'use strict'
/**
 * 四链路跨端不同步修复守卫（B/C/D/E，真跑 + 变异翻红）
 * ─────────────────────────────────────────────────────────────────────────
 * B. module_update（一级口令编辑器改启用态）必须像 module_toggle 一样同步
 *    command_order_override.disabledModules，否则「软件停了、QQ 还在」。
 * C. QQ 主菜单读 moduleParents 做嵌套剔除时，父模块被停用/删除 ⇒ 子模块回退根级可见，
 *    与 command/list:550-551 的 activeModIds 校验同口径（否则子模块 QQ 端彻底消失）。
 * D. 树文档读取必须按 order 行的 ownerUserId 收窄（readTreeRowForBot），
 *    避免同一 bot 多管理员时 findOne 命中别人的树。
 * E. command/update 改 parent 必须同步写 tree.parents，否则被 command/list:546
 *    用拖拽留下的旧 tree.parents 覆盖 ⇒「改了不生效」。
 *
 * 运行：node scripts/verify-cross-end-sync.js
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const CMDS_JS = fs.readFileSync(path.join(ROOT, 'server/src/actions/commands.js'), 'utf8')
const REPLY_JS = fs.readFileSync(path.join(ROOT, 'server/src/replyCatalog.js'), 'utf8')

let pass = 0, fail = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  [ok] ' + name) }
  else { fail++; bad.push(name); console.log('  [FAIL] ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 300))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

function matchDoc(d, q) {
  if (!q || typeof q !== 'object') return true
  for (const k in q) if (Object.prototype.hasOwnProperty.call(q, k) && String(d[k]) !== String(q[k])) return false
  return true
}
function makeStore() {
  const data = {}
  const col = (name) => {
    if (!data[name]) data[name] = []
    const arr = data[name]
    return {
      insertOne(doc) { const d = Object.assign({ _id: 'id' + Math.random().toString(36).slice(2) }, doc); arr.push(d); return { insertedId: d._id } },
      findOne(q) { return arr.find(d => matchDoc(d, q)) || null },
      find(q) { return { toArray: () => arr.filter(d => matchDoc(d, q)).map(x => x) } },
      updateOne(q, upd, opts) {
        const i = arr.findIndex(d => matchDoc(d, q))
        if (i < 0) { if (opts && opts.upsert) arr.push(Object.assign({}, q, (upd && upd.$set) || {})); return { matchedCount: 0 } }
        if (upd && upd.$set) Object.assign(arr[i], upd.$set)
        return { matchedCount: 1 }
      },
      updateMany(q, upd) { let n = 0; for (const d of arr) if (matchDoc(d, q)) { if (upd && upd.$set) Object.assign(d, upd.$set); n++ } return { matchedCount: n } },
      deleteOne(q) { const i = arr.findIndex(d => matchDoc(d, q)); if (i >= 0) { arr.splice(i, 1); return { deletedCount: 1 } } return { deletedCount: 0 } },
      deleteMany(q) { const b = arr.length; for (let i = arr.length - 1; i >= 0; i--) if (matchDoc(arr[i], q)) arr.splice(i, 1); return { deletedCount: b - arr.length } }
    }
  }
  return { col, data }
}
// replyCatalog 用 Mongo db 风格 db.collection(name)；commands.js 用 coll(name) 函数风格。
// 守卫 mock 提供 coll，这里适配成 db 对象。
const asDb = (col) => ({ collection: col })
function loadCmds(src) {
  const handlers = {}
  const baseDir = path.join(ROOT, 'server/src/actions')
  const req = (id) => (id.charAt(0) === '.') ? require(path.resolve(baseDir, id)) : require(id)
  const mod = { exports: {} }
  new Function('require', 'module', 'exports', '__filename', '__dirname', src)(
    req, mod, mod.exports, path.join(baseDir, 'commands.js'), baseDir)
  mod.exports.regAll((name, fn) => { handlers[name] = fn })
  return handlers
}
// replyCatalog 真跑：暴露内部 helper（readTreeRowForBot / readNestedModules）
function loadReply(src) {
  const baseDir = path.join(ROOT, 'server/src')
  const req = (id) => (id.charAt(0) === '.') ? require(path.resolve(baseDir, id)) : require(id)
  const mod = { exports: {} }
  const wrapped = src + '\n;module.exports.__test = { readTreeRowForBot, readNestedModules, mainMenuKeyboardForBot };'
  new Function('require', 'module', 'exports', '__filename', '__dirname', wrapped)(
    req, mod, mod.exports, path.join(baseDir, 'replyCatalog.js'), baseDir)
  return { api: mod.exports, test: mod.exports.__test }
}
function replaceOnce(src, from, to, label) {
  const i = src.indexOf(from)
  if (i < 0) throw new Error('变异锚点未找到: ' + label)
  if (src.indexOf(from, i + 1) >= 0) throw new Error('变异锚点不唯一: ' + label)
  return src.slice(0, i) + to + src.slice(i + from.length)
}
const orderRow = (store, bot) => store.data['bot_config'].find(d => d.type === 'command_order_override' && d.botAppId === bot)
function disabledOf(store, bot) { const r = orderRow(store, bot); return (r && r.disabledModules) || [] }

// ─────────────────────── B: module_update 启用态同步 ───────────────────────
async function runB(src) {
  section('B. module_update 内置模块启用态 → disabledModules')
  const store = makeStore()
  const H = loadCmds(src)
  const user = { uid: 'u1', botAppId: 'bot1' }
  const call = (a, p) => H[a]({ payload: p, user, coll: store.col })
  // 先通过 module_toggle 启用，确保 baseline 干净
  await call('command/module_toggle', { module: 'menu_garden', enabled: true })
  ok('B1 基线：menu_garden 不在 disabledModules', disabledOf(store, 'bot1').indexOf('menu_garden') < 0, disabledOf(store, 'bot1'))
  // 用「一级口令编辑器」入口 module_update 停用（前端 saveMod 总带 enabled）
  const r = await call('command/module_update', { id: 'menu_garden', name: '花园助手', enabled: false })
  ok('B2 module_update 停用返回成功', r && r.ok, r)
  ok('B3 停用后 menu_garden 进入 disabledModules（QQ 主菜单据此剔除）',
    disabledOf(store, 'bot1').indexOf('menu_garden') >= 0, disabledOf(store, 'bot1'))
  // 再启用
  await call('command/module_update', { id: 'menu_garden', enabled: true })
  ok('B4 重新启用后从 disabledModules 移除', disabledOf(store, 'bot1').indexOf('menu_garden') < 0, disabledOf(store, 'bot1'))
  // 自建模块不应写 disabledModules（只内置走这条）
  await call('command/module_add', { name: '自建A', id: 'custom_a', enabled: true })
  await call('command/module_update', { id: 'custom_a', enabled: false })
  ok('B5 自建模块停用不写 disabledModules（口径隔离）', disabledOf(store, 'bot1').indexOf('custom_a') < 0, disabledOf(store, 'bot1'))
}

// ─────────────────────── E: command/update parent 同步 ───────────────────────
async function runE(src) {
  section('E. command/update 改 parent 同步 tree.parents')
  const store = makeStore()
  const H = loadCmds(src)
  const user = { uid: 'u1', botAppId: 'bot1' }
  const call = (a, p) => H[a]({ payload: p, user, coll: store.col })
  // 造一条被拖拽过的命令：tree.parents 有旧值
  await call('command/move', { module: 'custom', name: '测试命令', parentKey: '旧父' })
  store.col('custom_commands').insertOne({ ownerUserId: 'u1', botAppId: 'bot1', id: 'c1', name: '测试命令', module: 'custom', reply: 'x', parent: '旧父' })
  // 编辑器改 parent 为新父
  const r = await call('command/update', { id: 'c1', parent: '新父' })
  ok('E1 command/update 改 parent 成功', r && r.ok, r)
  const tree1 = store.data['bot_config'].find(d => d.type === 'command_tree_override')
  ok('E2 tree.parents 已同步为新父（不再被旧值覆盖）', !!(tree1 && tree1.parents['custom::测试命令'] === '新父'), tree1 && tree1.parents)
  const list1 = await call('command/list', {})
  let cmd1 = null
  for (const m of (list1.data.modules || [])) for (const c of (m.commands || [])) if (c.name === '测试命令') cmd1 = c
  ok('E3 command/list 投射的 parent 为新父', !!(cmd1 && cmd1.parent === '新父'), cmd1)
  // 改 parent 为空 → 清 tree.parents，回根级
  await call('command/update', { id: 'c1', parent: '' })
  const tree2 = store.data['bot_config'].find(d => d.type === 'command_tree_override')
  ok('E4 parent 清空后 tree.parents 键被移除（回根级）', !(tree2 && Object.prototype.hasOwnProperty.call(tree2.parents, 'custom::测试命令')), tree2 && tree2.parents)
}

// ─────────────────────── D: 树读取 owner 收窄 ───────────────────────
async function runD(src) {
  section('D. 树文档按 order 行 ownerUserId 收窄')
  const store = makeStore()
  const { test } = loadReply(src)
  // 造同一 bot 两份树：owner=u2 先插入（旧 findOne 会命中它），owner=u1 后插入（order 行归属 u1）
  store.col('bot_config').insertOne({ botAppId: 'bot1', ownerUserId: 'u2', type: 'command_tree_override',
    parents: {}, moduleParents: { mod_wrong: 'p_wrong' }, children: [] })
  store.col('bot_config').insertOne({ botAppId: 'bot1', ownerUserId: 'u1', type: 'command_order_override', moduleOrder: [], disabledModules: [] })
  store.col('bot_config').insertOne({ botAppId: 'bot1', ownerUserId: 'u1', type: 'command_tree_override',
    parents: {}, moduleParents: { mod_right: 'p_right' }, children: [] })
  const nested = await test.readNestedModules(asDb(store.col), 'bot1')
  ok('D1 readNestedModules 命中 order 行 owner 的树（不是先插入的别人树）',
    nested.indexOf('mod_right') >= 0 && nested.indexOf('mod_wrong') < 0, nested)
  const row = await test.readTreeRowForBot(asDb(store.col), 'bot1')
  ok('D2 readTreeRowForBot 返回 owner=u1 的树文档', !!(row && row.ownerUserId === 'u1'), row && row.ownerUserId)
}

// ─────────────────────── C: 父停用 → 子回退根级 ───────────────────────
async function runC(src) {
  section('C. 父模块停用 → 嵌套剔除不生效（子回退根级）')
  const store = makeStore()
  const { test } = loadReply(src)
  store.col('bot_config').insertOne({ botAppId: 'bot1', ownerUserId: 'u1', type: 'command_order_override', moduleOrder: [], disabledModules: [] })
  store.col('bot_config').insertOne({ botAppId: 'bot1', ownerUserId: 'u1', type: 'command_tree_override',
    parents: {}, moduleParents: { mod_child: 'mod_parent' }, children: [] })
  // 激活集含父子 → 应剔除 mod_child
  const activeBoth = new Set(['mod_child', 'mod_parent'])
  const n1 = await test.readNestedModules(asDb(store.col), 'bot1', activeBoth)
  ok('C1 父子都激活时 mod_child 纳入嵌套剔除', n1.indexOf('mod_child') >= 0, n1)
  // 父停用（不在激活集）→ 不剔除，子回退根级可见
  const activeNoParent = new Set(['mod_child'])
  const n2 = await test.readNestedModules(asDb(store.col), 'bot1', activeNoParent)
  ok('C2 父被停用后 mod_child 不再剔除（回退根级可见）', n2.indexOf('mod_child') < 0, n2)
  // 子自身停用 → 也不剔除
  const activeNoChild = new Set(['mod_parent'])
  const n3 = await test.readNestedModules(asDb(store.col), 'bot1', activeNoChild)
  ok('C3 子模块自身停用后不纳入剔除', n3.indexOf('mod_child') < 0, n3)
  // 不传 activeIds → 旧行为（仅按 moduleParents 有值）
  const n4 = await test.readNestedModules(asDb(store.col), 'bot1')
  ok('C4 不传 activeIds 时退回旧行为（老调用方零变化）', n4.indexOf('mod_child') >= 0, n4)
}

// ─────────────────────── 源码契约 ───────────────────────
function runContract() {
  section('S. 源码契约')
  ok('S1 commands.js 有公共 helper syncBuiltinModuleEnabledToOrder',
    /async function syncBuiltinModuleEnabledToOrder\s*\(/.test(CMDS_JS))
  ok('S2 module_update 内置分支调用 syncBuiltinModuleEnabledToOrder',
    /syncBuiltinModuleEnabledToOrder\(coll, user, id, !!payload\.enabled\)/.test(CMDS_JS))
  ok('S3 command/update 改 parent 同步写 tree.parents',
    /if \(payload\.parent !== undefined\)[\s\S]{0,600}?tree\.parents\[newKey\] = parentVal/.test(CMDS_JS))
  ok('S4 replyCatalog 有 readTreeRowForBot（owner 收窄）',
    /async function readTreeRowForBot\s*\(/.test(REPLY_JS))
  ok('S5 mainMenuKeyboardForBot 传 activeIds 给 readNestedModules',
    /readNestedModules\(db, botAppId, activeIds\)/.test(REPLY_JS))
  ok('S6 childKeyboardForBot 用 readTreeRowForBot 读树',
    /childKeyboardForBot[\s\S]{0,900}?const row = await readTreeRowForBot\(db, botAppId\)/.test(REPLY_JS))
}

// ─────────────────────── 变异翻红 ───────────────────────
async function runMutations() {
  section('M. 变异翻红')
  // M-B: 去掉 module_update 的 disabledModules 同步调用
  const mutB = replaceOnce(CMDS_JS,
    '      await syncBuiltinModuleEnabledToOrder(coll, user, id, !!payload.enabled)',
    '      /* MUT: 去掉同步 */', 'MB')
  const storeMB = makeStore()
  const HMB = loadCmds(mutB)
  const uMB = { uid: 'u1', botAppId: 'bot1' }
  const callMB = (a, p) => HMB[a]({ payload: p, user: uMB, coll: storeMB.col })
  await callMB('command/module_update', { id: 'menu_garden', enabled: false })
  ok('MB 去掉同步后 disabledModules 不含 menu_garden（B3 翻红）',
    disabledOf(storeMB, 'bot1').indexOf('menu_garden') < 0, disabledOf(storeMB, 'bot1'))
  // M-D: readTreeRowForBot 去掉 owner 收窄
  const mutD = replaceOnce(REPLY_JS,
    '    if (orow && orow.ownerUserId) q.ownerUserId = String(orow.ownerUserId)',
    '    /* MUT: 去掉 owner 收窄 */', 'MD')
  const storeMD = makeStore()
  const { test: testMD } = loadReply(mutD)
  storeMD.col('bot_config').insertOne({ botAppId: 'bot1', ownerUserId: 'u2', type: 'command_tree_override', parents: {}, moduleParents: { mod_wrong: 'p' }, children: [] })
  storeMD.col('bot_config').insertOne({ botAppId: 'bot1', ownerUserId: 'u1', type: 'command_order_override', moduleOrder: [], disabledModules: [] })
  storeMD.col('bot_config').insertOne({ botAppId: 'bot1', ownerUserId: 'u1', type: 'command_tree_override', parents: {}, moduleParents: { mod_right: 'p' }, children: [] })
  const nMD = await testMD.readNestedModules(asDb(storeMD.col), 'bot1')
  ok('MD 去掉 owner 收窄后命中别人树（D1 翻红）', nMD.indexOf('mod_wrong') >= 0, nMD)
  // M-C: readNestedModules 去掉 activeIds 过滤（保留 owner 收窄）
  const mutC = replaceOnce(REPLY_JS,
    "    if (!activeIds || !(activeIds instanceof Set) || activeIds.size === 0) return keys\n    // 子模块自身与父模块都必须激活；父 id 不在激活集（停用/删除/legacy 消失）⇒ 子回退根级，不再剔除。\n    return keys.filter(k => activeIds.has(String(k)) && activeIds.has(String(mp[k])))",
    '    return keys', 'MC')
  const storeMC = makeStore()
  const { test: testMC } = loadReply(mutC)
  storeMC.col('bot_config').insertOne({ botAppId: 'bot1', ownerUserId: 'u1', type: 'command_order_override', moduleOrder: [], disabledModules: [] })
  storeMC.col('bot_config').insertOne({ botAppId: 'bot1', ownerUserId: 'u1', type: 'command_tree_override', parents: {}, moduleParents: { mod_child: 'mod_parent' }, children: [] })
  const nMC = await testMC.readNestedModules(asDb(storeMC.col), 'bot1', new Set(['mod_child']))
  ok('MC 去掉 active 校验后父停用仍剔除（C2 翻红）', nMC.indexOf('mod_child') >= 0, nMC)
  // M-E: command/update 去掉 tree.parents 同步
  const mutE = replaceOnce(CMDS_JS,
    "    if (payload.parent !== undefined) {\n      try {\n        const tree = await readTreeState(coll, user)",
    "    if (false && payload.parent !== undefined) {\n      try {\n        const tree = await readTreeState(coll, user)", 'ME')
  const storeME = makeStore()
  const HME = loadCmds(mutE)
  const uME = { uid: 'u1', botAppId: 'bot1' }
  const callME = (a, p) => HME[a]({ payload: p, user: uME, coll: storeME.col })
  await callME('command/move', { module: 'custom', name: '测试命令', parentKey: '旧父' })
  storeME.col('custom_commands').insertOne({ ownerUserId: 'u1', botAppId: 'bot1', id: 'c1', name: '测试命令', module: 'custom', reply: 'x', parent: '旧父' })
  await callME('command/update', { id: 'c1', parent: '新父' })
  const treeME = storeME.data['bot_config'].find(d => d.type === 'command_tree_override')
  ok('ME 去掉 tree.parents 同步后仍是旧父（E2 翻红）', !!(treeME && treeME.parents['custom::测试命令'] === '旧父'), treeME && treeME.parents)
}

async function main() {
  await runB(CMDS_JS)
  await runE(CMDS_JS)
  await runD(REPLY_JS)
  await runC(REPLY_JS)
  runContract()
  await runMutations()
  console.log('\n================ 结果 ================')
  console.log('PASS=' + pass + '  FAIL=' + fail)
  if (bad.length) { console.log('失败项:\n - ' + bad.join('\n - ')); process.exitCode = 1 }
}
main().catch(e => { console.error('守卫异常:', e); process.exitCode = 1 })
