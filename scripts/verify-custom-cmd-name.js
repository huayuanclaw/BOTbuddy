'use strict'
/**
 * 一级口令「自定义命令名（点击后发送口令）」守卫（真跑 + 变异翻红）
 * ─────────────────────────────────────────────────────────────────────────
 * 用户截图反馈：一级口令编辑器只有「名称/图标/描述/启用」，没有「命令名」字段，
 * 导致点击一级按钮只能按主菜单写死的默认口令（如群聊助手='菜单 群工具'）触发。
 *
 * 修复：
 *   · 前端编辑器 modForm 增 cmdName 字段，saveMod 提交；command/list 回传。
 *   · 后端 module_add/module_update 存 cmdName：
 *       内置模块 → bot_config.module_override[id].cmdName
 *       自建模块 → bot_modules[].cmdName
 *   · QQ 主菜单 mainMenuKeyboardForOrder 第 4 参 cmdNameById 覆盖内置按钮 data；
 *     自建节点 data 用 u.cmdName 优先。
 *   · 网关 resolveCustomCmd：把自定义口令归一化回原始 data（内置=MAIN_MENU_L1.data，
 *     自建=模块名），确保点击命中原功能，不落 AI 兜底。
 *
 * 校验：
 *   A. 存储真跑：module_add/update 写 cmdName；command/list 回传（内置+自建）。
 *   B. 主菜单按钮 data 用 cmdName 覆盖；未设置保持默认；禁用/排序不受影响。
 *   C. resolveCustomCmd 真跑：自定义→原始、未命中原样、空/异常原样、自建→模块名。
 *   D. 前端源码契约：字段接线完整。
 *   E. 变异翻红：去 data 覆盖 / 去归一化 / 去存储 都失败。
 *
 * 运行：node scripts/verify-custom-cmd-name.js
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const CMDS_PATH = path.join(ROOT, 'server/src/actions/commands.js')
const CATALOG_PATH = path.join(ROOT, 'server/src/replyCatalog.js')
const MENU_PATH = path.join(ROOT, 'server/src/data/menuCatalog.js')
const TSX_PATH = path.join(ROOT, 'desktop/src/pages/commands/Commands.page.tsx')
const GW_PATH = path.join(ROOT, 'server/src/qqGateway.js')

const cmdsSrc = fs.readFileSync(CMDS_PATH, 'utf8')
const catalogSrc = fs.readFileSync(CATALOG_PATH, 'utf8')
const menuSrc = fs.readFileSync(MENU_PATH, 'utf8')
const tsxSrc = fs.readFileSync(TSX_PATH, 'utf8')
const gwSrc = fs.readFileSync(GW_PATH, 'utf8')

let pass = 0, fail = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  [ok] ' + name) }
  else { fail++; bad.push(name); console.log('  [FAIL] ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 300))) }
}
function eq(a, b, name) { ok(name, a === b, { got: a, expect: b }) }
function section(t) { console.log('\n=== ' + t + ' ===') }

function loadModuleFile(file, src) {
  const baseDir = path.dirname(file)
  const req = (id) => (id.charAt(0) === '.') ? require(path.resolve(baseDir, id)) : require(id)
  const mod = { exports: {} }
  new Function('require', 'module', 'exports', '__filename', '__dirname', src)(
    req, mod, mod.exports, file, baseDir)
  return mod.exports
}
function replaceOnce(src, from, to, label) {
  const i = src.indexOf(from)
  if (i < 0) throw new Error('变异锚点未找到: ' + label)
  if (src.indexOf(from, i + 1) >= 0) throw new Error('变异锚点不唯一: ' + label)
  return src.slice(0, i) + to + src.slice(i + from.length)
}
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
  return handlers
}
// 用假 db 真跑 replyCatalog 模块（findOne / find().toArray）
function loadCatalogWithDb(src, db) {
  const baseDir = path.join(ROOT, 'server/src')
  const req = (id) => {
    if (id.charAt(0) === '.') {
      const m = require(path.resolve(baseDir, id))
      return m
    }
    return require(id)
  }
  const mod = { exports: {} }
  new Function('require', 'module', 'exports', '__filename', '__dirname', src)(
    req, mod, mod.exports, path.join(baseDir, 'replyCatalog.js'), baseDir)
  return mod.exports
}

const USER = { uid: 'u1', ownerUserId: 'u1', botAppId: 'bot1' }
const S = { ownerUserId: 'u1', botAppId: 'bot1' }

// ════════════════════════════════════════════════════════════════════════
section('A. 存储真跑：module_add/update 写 cmdName，command/list 回传')
async function runA() {
  const handlers = loadCmds(cmdsSrc)
  const add = handlers['command/module_add']
  const upd = handlers['command/module_update']
  const list = handlers['command/list']
  ok('command/module_add 已注册', typeof add === 'function')
  ok('command/module_update 已注册', typeof upd === 'function')

  // A1 自建模块新增带 cmdName
  const st = makeStore({ bot_modules: [], bot_config: [], custom_commands: [] })
  let r = await add({ payload: { id: 'my_mod', name: '我的工具', icon: '🛠', desc: 'd', cmdName: '我的口令' }, user: USER, coll: st.col })
  ok('A1 自建模块新增成功', r.ok === true, r)
  eq(st.data.bot_modules[0] && st.data.bot_modules[0].cmdName, '我的口令', 'A1 自建模块 cmdName 已入库')

  // A2 自建模块改 cmdName
  r = await upd({ payload: { id: 'my_mod', name: '我的工具', cmdName: '新口令', enabled: true }, user: USER, coll: st.col })
  ok('A2 自建模块更新成功', r.ok === true, r)
  eq(st.data.bot_modules[0] && st.data.bot_modules[0].cmdName, '新口令', 'A2 自建模块 cmdName 已更新')

  // A3 cmdName 去空白
  r = await upd({ payload: { id: 'my_mod', name: '我的工具', cmdName: '  带空格  ', enabled: true }, user: USER, coll: st.col })
  eq(st.data.bot_modules[0] && st.data.bot_modules[0].cmdName, '带空格', 'A3 自建模块 cmdName 已 trim')

  // A4 内置模块改 cmdName → module_override
  const st2 = makeStore({ bot_config: [], bot_modules: [], custom_commands: [] })
  r = await upd({ payload: { id: 'menu_group_tools', name: '群聊助手', icon: '🧰', desc: 'x', cmdName: '我的群', enabled: true }, user: USER, coll: st2.col })
  ok('A4 内置模块更新成功', r.ok === true, r)
  const ovRow = st2.data.bot_config.find(d => d.type === 'module_override')
  eq(ovRow && ovRow.overrides && ovRow.overrides.menu_group_tools && ovRow.overrides.menu_group_tools.cmdName, '我的群', 'A4 内置模块 cmdName 存入 module_override')

  // A5 command/list 回传：内置 cmdName（需 localStorage/global 环境？command/list 依赖 coll + 多个自愈 action）
  //    command/list 会调 constellation.ensureChildren 等；这些用 try 包裹，异常不阻断。用假库真跑。
  const st3 = makeStore({
    bot_config: [{ ...S, type: 'module_override', overrides: { menu_group_tools: { name: '群聊助手', icon: '🧰', desc: 'x', cmdName: '我的群' } } }],
    bot_modules: [{ ...S, id: 'my_mod', name: '我的工具', icon: '🛠', desc: 'd', cmdName: '自建口令', enabled: true }],
    custom_commands: []
  })
  const lr = await list({ user: USER, coll: st3.col })
  ok('A5 command/list 成功', lr.ok === true, lr && lr.message)
  const gtMod = lr.data.modules.find(m => m.id === 'menu_group_tools')
  eq(gtMod && gtMod.cmdName, '我的群', 'A5 内置模块 cmdName 回传')
  const umMod = lr.data.modules.find(m => m.id === 'my_mod')
  eq(umMod && umMod.cmdName, '自建口令', 'A5 自建模块 cmdName 回传')
}

// ════════════════════════════════════════════════════════════════════════
section('B. 主菜单按钮 data 用 cmdName 覆盖')
function runB(menuSrcLocal) {
  const menu = loadModuleFile(MENU_PATH, menuSrcLocal)
  const kbd = menu.mainMenuKeyboardForOrder([], [], [], { menu_group_tools: '我的群' })
  const flat = kbd.content.rows.flatMap(r => r.buttons)
  const gt = flat.find(b => String(b.render_data.label).indexOf('群聊助手') >= 0)
  ok('B1 群聊助手按钮存在', !!gt)
  eq(gt && gt.action.data, '我的群', 'B1 内置按钮 data 被 cmdName 覆盖')

  const kbd2 = menu.mainMenuKeyboardForOrder([], [], [{ id: 'm1', name: '星座助手', icon: '🔮', cmdName: '自定义星座' }], {})
  const flat2 = kbd2.content.rows.flatMap(r => r.buttons)
  const um = flat2.find(b => String(b.render_data.label).indexOf('星座助手') >= 0)
  eq(um && um.action.data, '自定义星座', 'B2 自建按钮 data 用 cmdName')

  const kbd3 = menu.mainMenuKeyboardForOrder([], [], [], {})
  const flat3 = kbd3.content.rows.flatMap(r => r.buttons)
  const gt3 = flat3.find(b => String(b.render_data.label).indexOf('群聊助手') >= 0)
  eq(gt3 && gt3.action.data, '菜单 群工具', 'B3 未设置 cmdName 保持默认口令（零回归）')

  const kbd4 = menu.mainMenuKeyboardForOrder(['menu_garden'], [], [], { menu_group_tools: '我的群' })
  const flat4 = kbd4.content.rows.flatMap(r => r.buttons)
  eq(flat4[0] && flat4[0].action.data, '菜单 花园助手', 'B4 排序覆盖不受 cmdName 影响')
}

// ════════════════════════════════════════════════════════════════════════
section('C. resolveCustomCmd 真跑：自定义口令→原始口令')
const makeDb = (doc) => ({
  collection(name) {
    if (name === 'bot_config') return {
      findOne: async (q) => (q.type === doc.type ? doc : null)
    }
    if (name === 'bot_modules') return {
      find: (q) => ({ toArray: async () => (doc.mods || []) })
    }
    return { findOne: async () => null, find: () => ({ toArray: async () => [] }) }
  }
})
async function runC(catalogSrcLocal) {
  const ctx = { botAppId: 'bot1' }

  // C1 内置模块：自定义口令 → MAIN_MENU_L1 原始 data
  const db1 = makeDb({ type: 'module_override', overrides: { menu_group_tools: { cmdName: '我的群' } }, mods: [] })
  const cat1 = loadCatalogWithDb(catalogSrcLocal, db1)
  eq(await cat1.resolveCustomCmd(db1, ctx, '我的群'), '菜单 群工具', 'C1 内置自定义口令→原始 data')

  // C2 未命中原样返回
  eq(await cat1.resolveCustomCmd(db1, ctx, '随便聊聊'), '随便聊聊', 'C2 未命中原样返回')

  // C3 空串原样
  eq(await cat1.resolveCustomCmd(db1, ctx, ''), '', 'C3 空串原样')

  // C4 自建模块：cmdName → 模块名
  const db2 = makeDb({ type: 'module_override', overrides: {}, mods: [{ id: 'm1', name: '星座助手', cmdName: '自定义星座', enabled: true }], needOrder: true })
  // 补 command_order_override 查询
  db2.collection = (name) => {
    if (name === 'bot_config') return { findOne: async (q) => {
      if (q.type === 'module_override') return { type: 'module_override', overrides: {} }
      if (q.type === 'command_order_override') return { type: 'command_order_override', ownerUserId: 'u1' }
      return null
    } }
    if (name === 'bot_modules') return { find: (q) => ({ toArray: async () => q.ownerUserId === 'u1' ? [{ id: 'm1', name: '星座助手', cmdName: '自定义星座', enabled: true }] : [] }) }
    return { findOne: async () => null, find: () => ({ toArray: async () => [] }) }
  }
  const cat2 = loadCatalogWithDb(catalogSrcLocal, db2)
  eq(await cat2.resolveCustomCmd(db2, ctx, '自定义星座'), '星座助手', 'C4 自建自定义口令→模块名')

  // C5 读库异常原样返回
  const dbBad = { collection() { throw new Error('db down') } }
  const cat3 = loadCatalogWithDb(catalogSrcLocal, dbBad)
  eq(await cat3.resolveCustomCmd(dbBad, ctx, '我的群'), '我的群', 'C5 读库异常原样返回')

  // C6 停用自建模块不映射
  const db4 = makeDb({ type: 'module_override', overrides: {}, mods: [] })
  db4.collection = (name) => {
    if (name === 'bot_config') return { findOne: async (q) => q.type === 'module_override' ? { overrides: {} } : (q.type === 'command_order_override' ? { ownerUserId: 'u1' } : null) }
    if (name === 'bot_modules') return { find: () => ({ toArray: async () => [{ id: 'm1', name: '星座助手', cmdName: '停用口令', enabled: false }] }) }
    return { findOne: async () => null, find: () => ({ toArray: async () => [] }) }
  }
  const cat4 = loadCatalogWithDb(catalogSrcLocal, db4)
  eq(await cat4.resolveCustomCmd(db4, ctx, '停用口令'), '停用口令', 'C6 停用自建模块不映射')

  // C7 用户同名命令优先（真 bug 回归）：cmdName='群工具' 且 custom_commands 有 name='群工具'
  //       → 不归一化，原样返回，避免命中用户的自定义命令被劫持成主菜单。
  const db7 = makeDb({ type: 'module_override', overrides: { menu_group_tools: { cmdName: '群工具' } }, mods: [] })
  db7.collection = (name) => {
    if (name === 'bot_config') return { findOne: async (q) => q.type === 'module_override' ? { type: 'module_override', overrides: { menu_group_tools: { cmdName: '群工具' } } } : null }
    if (name === 'custom_commands') return { findOne: async (q) => (q.name === '群工具' && q.botAppId === 'bot1') ? { name: '群工具', reply: '用户自己的命令', keyboard: null, enabled: true } : null }
    return { findOne: async () => null, find: () => ({ toArray: async () => [] }) }
  }
  const ctx7 = { botAppId: 'bot1', nick: '' }
  const cat7 = loadCatalogWithDb(catalogSrcLocal, db7)
  eq(await cat7.resolveCustomCmd(db7, ctx7, '群工具'), '群工具', 'C7 同名自定义命令优先→不归一化')

  // C8 内置默认槽位（如 cmdName='菜单'）不算用户命令 → 仍归一化回原始 data
  const db8 = makeDb({ type: 'module_override', overrides: { menu_group_tools: { cmdName: '菜单' } }, mods: [] })
  const cat8 = loadCatalogWithDb(catalogSrcLocal, db8)
  eq(await cat8.resolveCustomCmd(db8, ctx, '菜单'), '菜单 群工具', 'C8 内置默认槽位仍归一化')
}

// ════════════════════════════════════════════════════════════════════════
section('D. 前端 + 网关源码契约')
function runD() {
  ok('D1 modForm 初始含 cmdName', /modForm:\s*\{[^}]*cmdName/.test(tsxSrc))
  ok('D2 openModEditor 从 mod 读 cmdName', /cmdName:\s*mod\.cmdName\s*\|\|\s*''/.test(tsxSrc))
  ok('D3 saveMod 提交 cmdName', /cmdName:\s*String\(f\.cmdName \|\| ''\)\.trim\(\)/.test(tsxSrc))
  ok('D4 编辑器有命令名输入框', /data-field="cmdName"/.test(tsxSrc))
  ok('D5 网关文本链调用 resolveCustomCmd', /replyCatalog\.resolveCustomCmd\(db, catalogCtx, content\)/.test(gwSrc))
  ok('D6 网关归一化不改落库原文（文本链调用在 catalogCtx 之后）', gwSrc.indexOf('replyCatalog.resolveCustomCmd(db, catalogCtx, content)') > gwSrc.indexOf('const catalogCtx'))
  ok('D5b 网关按钮回调链也归一化', /resolveCustomCmd\(ddb, cctx, text\)/.test(gwSrc))
  ok('D7 replyCatalog 导出 resolveCustomCmd', /resolveCustomCmd,/.test(catalogSrc))
  ok('D8 后端存内置 cmdName 到 module_override', /cmdName:\s*String\(payload\.cmdName != null \? payload\.cmdName : ''\)\.trim\(\)/.test(cmdsSrc))
  // D9：mergeCatalog 内置模块合并必须透传后端 cmdName —— 否则改了保存后重新打开永远显示空，
  // 且再次点保存会用空值把后端已存的 cmdName 覆盖清空（本轮真 bug）。
  ok('D9 mergeCatalog 内置模块透传 cmdName（否则保存后回显空、二次保存清空）', /cmdName:\s*\(bMod && bMod\.cmdName\)\s*\|\|\s*m\.cmdName\s*\|\|\s*''/.test(tsxSrc))
}

// ════════════════════════════════════════════════════════════════════════
section('E. 变异翻红')
async function runE() {
  // E1 去掉主菜单按钮 data 覆盖 → 群聊助手仍是默认口令
  const m1 = replaceOnce(menuSrc, "return custom ? { ...n, data: String(custom) } : n", "return n", 'menu data 覆盖')
  let kbd
  try {
    const menu = loadModuleFile(MENU_PATH, m1)
    kbd = menu.mainMenuKeyboardForOrder([], [], [], { menu_group_tools: '我的群' })
    const flat = kbd.content.rows.flatMap(r => r.buttons)
    const gt = flat.find(b => String(b.render_data.label).indexOf('群聊助手') >= 0)
    eq(gt && gt.action.data, '菜单 群工具', 'E1 去 data 覆盖后回到默认（变异成功=覆盖确实起作用）')
  } catch (e) { ok('E1 变异可加载', false, e.message) }

  // E2 去掉 resolveCustomCmd 的内置映射循环 → 自定义口令不再映射
  const c2 = replaceOnce(catalogSrc, 'if (!cn || cn !== key) continue', 'continue', '内置映射命中')
  const cat2 = loadCatalogWithDb(c2, makeDb({ type: 'module_override', overrides: { menu_group_tools: { cmdName: '我的群' } }, mods: [] }))
  eq(await cat2.resolveCustomCmd(makeDb({ type: 'module_override', overrides: { menu_group_tools: { cmdName: '我的群' } }, mods: [] }), { botAppId: 'bot1' }, '我的群'), '我的群', 'E2 去映射后自定义口令原样（变异成功）')

  // E3 去掉后端内置 cmdName 存储 → module_override 无 cmdName
  const c3 = replaceOnce(cmdsSrc, "cmdName: String(payload.cmdName != null ? payload.cmdName : '').trim()", "cmdName: ''", '后端内置 cmdName 存储')
  const h3 = loadCmds(c3)
  const st3 = makeStore({ bot_config: [], bot_modules: [], custom_commands: [] })
  await h3['command/module_update']({ payload: { id: 'menu_group_tools', name: '群聊助手', cmdName: '我的群', enabled: true }, user: USER, coll: st3.col })
  const ov3 = st3.data.bot_config.find(d => d.type === 'module_override')
  eq(ov3 && ov3.overrides && ov3.overrides.menu_group_tools && ov3.overrides.menu_group_tools.cmdName, '', 'E3 去存储后 cmdName 为空（变异成功）')

  // E4 去掉 mergeCatalog 的 cmdName 透传 → D9 契约翻红（本轮真 bug 的守卫有效性）
  const d9 = /cmdName:\s*\(bMod && bMod\.cmdName\)\s*\|\|\s*m\.cmdName\s*\|\|\s*''/
  const t4 = replaceOnce(tsxSrc, "cmdName: (bMod && bMod.cmdName) || m.cmdName || '',", '', 'mergeCatalog cmdName 透传')
  ok('E4 去 mergeCatalog cmdName 透传后 D9 翻红（变异成功）', d9.test(tsxSrc) && !d9.test(t4))

  // E5 去掉「用户命令优先」探测 → 同名命令被劫持归一化（C7 翻红，变异成功）
  const probe = "const userHit = await lookupTemplate(db, raw, ctx)"
  const c5 = replaceOnce(catalogSrc, probe, "const userHit = null", '用户命令优先探测')
  const cat5 = loadCatalogWithDb(c5, db7ForE5())
  eq(await cat5.resolveCustomCmd(db7ForE5(), { botAppId: 'bot1', nick: '' }, '群工具'), '菜单 群工具', 'E5 去用户命令优先后同名命令被归一化（变异成功）')
}
function db7ForE5() {
  const db = makeDb({ type: 'module_override', overrides: { menu_group_tools: { cmdName: '群工具' } }, mods: [] })
  db.collection = (name) => {
    if (name === 'bot_config') return { findOne: async (q) => q.type === 'module_override' ? { type: 'module_override', overrides: { menu_group_tools: { cmdName: '群工具' } } } : null }
    if (name === 'custom_commands') return { findOne: async (q) => (q.name === '群工具' && q.botAppId === 'bot1') ? { name: '群工具', reply: '用户自己的命令', keyboard: null, enabled: true } : null }
    return { findOne: async () => null, find: () => ({ toArray: async () => [] }) }
  }
  return db
}

async function main() {
  await runA()
  runB(menuSrc)
  await runC(catalogSrc)
  runD()
  await runE()
  console.log('\n────────────────────────────────────────')
  console.log(`守卫结果：PASS=${pass}  FAIL=${fail}`)
  if (bad.length) { console.log('失败项：\n - ' + bad.join('\n - ')); process.exit(1) }
  console.log('✅ 一级口令自定义命令名链路全通；变异全部翻红。')
}
main().catch(e => { console.error('FATAL', e); process.exit(2) })
