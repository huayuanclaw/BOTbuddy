'use strict'
/**
 * 命令库「双区模板库 + 任意层级拖拽（一级拖到一级下成二级）」守卫（真跑 + 变异翻红）
 * ─────────────────────────────────────────────────────────────────────────
 * 需求（用户最新）：
 *   1. 隐藏→删除（代码层面已改，本守卫复核源码契约）。
 *   2. 末尾「增加按钮」入口（已有，复核存在）。
 *   3. 文件夹式拖拽任意层级：一级模块拖到另一一级模块下成为二级子按钮
 *      （修复此前 module→module 只重排、不嵌套的问题）。
 *   4. 双区模板库：命令库页面最下方「一级模板库」；任意功能可存为一级模板，
 *      拖到上方九宫格即成为一级按钮；上方一级按钮拖进模板库即完成「替换」，
 *      旧按钮以模板形式留在库里可随时换回。
 *
 * 校验：
 *   A. 后端真跑（mock coll）：command/move kind:module 写 moduleParents + children.moduleChild；
 *      command/list 投射 module.parent 并返回 tree.moduleParents；
 *      save_as_module_template / list_module_templates / template_activate / template_bank / template_delete 全链路。
 *   B. 前端 buildMenuView 真跑：嵌套模块从根级移入父模块 children，pathKey 前缀化。
 *   C. 源码契约：操作条无「隐藏」文案；dropTile 一级↔一级走 command/move kind:module（不再 reorder_modules）；
 *      模板库区 .template-bank / .bank-tile、bankDragStart / dropOnActive / dropOnBank 存在；操作条有「存为一级模板」。
 *   D. 变异翻红：readTreeState 不返回 moduleParents、command/move kind:module 不写 moduleParents，均导致嵌套失效。
 *
 * 运行：node scripts/verify-command-template-bank.js
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ts = require(path.join(__dirname, '..', 'desktop', 'node_modules', 'typescript'))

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
function has(s, t) { return String(s).indexOf(t) >= 0 }

// ───────────────────────── 后端：mock coll ─────────────────────────
function matchDoc(d, q) {
  if (!q || typeof q !== 'object') return true
  for (const k in q) {
    if (Object.prototype.hasOwnProperty.call(q, k)) {
      if (String(d[k]) !== String(q[k])) return false
    }
  }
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
      find(q) { const r = arr.filter(d => matchDoc(d, q)); return { toArray: () => r.map(x => x) } },
      updateOne(q, upd, opts) {
        const idx = arr.findIndex(d => matchDoc(d, q))
        if (idx < 0) { if (opts && opts.upsert) { arr.push(Object.assign({}, q, (upd && upd.$set) || {})); return { matchedCount: 0, modifiedCount: 0 } } return { matchedCount: 0, modifiedCount: 0 } }
        if (upd && upd.$set) Object.assign(arr[idx], upd.$set)
        return { matchedCount: 1, modifiedCount: 1 }
      },
      updateMany(q, upd) { let n = 0; for (const d of arr) if (matchDoc(d, q)) { if (upd && upd.$set) Object.assign(d, upd.$set); n++ } return { matchedCount: n, modifiedCount: n } },
      deleteOne(q) { const i = arr.findIndex(d => matchDoc(d, q)); if (i >= 0) { arr.splice(i, 1); return { deletedCount: 1 } } return { deletedCount: 0 } },
      deleteMany(q) { const b = arr.length; for (let i = arr.length - 1; i >= 0; i--) if (matchDoc(arr[i], q)) arr.splice(i, 1); return { deletedCount: b - arr.length } }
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
  return { handlers, mod: mod.exports }
}
function replaceOnce(src, from, to, label) {
  const i = src.indexOf(from)
  if (i < 0) throw new Error('变异锚点未找到: ' + label)
  if (src.indexOf(from, i + 1) >= 0) throw new Error('变异锚点不唯一: ' + label)
  return src.slice(0, i) + to + src.slice(i + from.length)
}

// ───────────────────────── A. 后端真跑 ─────────────────────────
// 注意：BOTbuddy 的真实内置模块 id 形如 menu_<slug>（如 menu_garden / menu_community），
// 不存在裸 'garden' / 'weather' 这类 id，测试必须用真实 id 才命中真源逻辑。
async function runA() {
  section('A. 后端真跑（mock coll）')
  const store = makeStore()
  const { handlers } = loadCmds(CMDS_JS)
  const user = { uid: 'u1', botAppId: 'bot1' }
  const coll = store.col
  const call = async (action, payload) => handlers[action]({ payload, user, coll })

  // 选两个真实内置模块做嵌套：把 menu_garden 挂到 menu_community 下
  const mv = await call('command/move', { kind: 'module', module: 'menu_garden', parentModule: 'menu_community' })
  ok('command/move kind:module 返回成功', mv && mv.ok, mv)
  const treeRow = store.data['bot_config'].find(d => d.type === 'command_tree_override')
  ok('moduleParents[menu_garden]=menu_community 已落库', !!(treeRow && treeRow.moduleParents && treeRow.moduleParents['menu_garden'] === 'menu_community'), treeRow && treeRow.moduleParents)
  ok('children 含 moduleChild 条目（供 QQ 父模块键盘注入）',
    !!(treeRow && Array.isArray(treeRow.children) && treeRow.children.some(c => c.moduleChild === true && c.childModule === 'menu_garden' && c.parentKey === 'menu_community')),
    treeRow && treeRow.children)

  // command/list 投射 module.parent 并返回 tree.moduleParents
  const list = await call('command/list', {})
  ok('command/list 成功', list && list.ok, list)
  const gardenMod = (list.data.modules || []).find(m => m.id === 'menu_garden')
  ok('command/list 把 menu_garden 的 parent 投射为 menu_community', !!(gardenMod && gardenMod.parent === 'menu_community'), gardenMod)
  ok('command/list 返回 tree.moduleParents', !!(list.data.tree && list.data.tree.moduleParents && list.data.tree.moduleParents['menu_garden'] === 'menu_community'), list.data.tree)

  // 父模块本身停用 → 嵌套退回根级（不投 parent）
  await call('command/module_toggle', { module: 'menu_community', enabled: false })
  const list2 = await call('command/list', {})
  const gardenMod2 = (list2.data.modules || []).find(m => m.id === 'menu_garden')
  ok('父模块停用后嵌套退回根级（不投 parent）', !!(gardenMod2 && !gardenMod2.parent), gardenMod2)
  await call('command/module_toggle', { module: 'menu_community', enabled: true }) // 复位

  // 移出嵌套
  const un = await call('command/move', { kind: 'module', module: 'menu_garden', parentModule: '' })
  ok('command/move kind:module 移出嵌套成功', un && un.ok, un)
  const treeRow2 = store.data['bot_config'].find(d => d.type === 'command_tree_override')
  ok('移出后 moduleParents[menu_garden] 清除', !(treeRow2 && treeRow2.moduleParents && treeRow2.moduleParents['menu_garden']), treeRow2 && treeRow2.moduleParents)

  // 存为一级模板：内置模块
  const st1 = await call('command/save_as_module_template', { sourceType: 'builtin', sourceId: 'menu_garden' })
  ok('save_as_module_template(builtin) 成功', st1 && st1.ok, st1)
  // 自定义命令
  coll('custom_commands').insertOne({ ownerUserId: 'u1', botAppId: 'bot1', name: '我的命令', reply: 'hi', module: 'custom' })
  const st2 = await call('command/save_as_module_template', { sourceType: 'custom-command', sourceId: '我的命令', module: 'custom' })
  ok('save_as_module_template(custom-command) 成功', st2 && st2.ok, st2)
  // 用户模块
  coll('bot_modules').insertOne({ ownerUserId: 'u1', botAppId: 'bot1', id: 'mytpl', name: '我的模块', icon: '📦', enabled: true })
  coll('custom_commands').insertOne({ ownerUserId: 'u1', botAppId: 'bot1', name: 'c1', reply: 'x', module: 'mytpl' })
  const st3 = await call('command/save_as_module_template', { sourceType: 'user-module', sourceId: 'mytpl' })
  ok('save_as_module_template(user-module) 成功', st3 && st3.ok, st3)

  // list_module_templates：含已停用的内置 + 刚存的 user 模板（用真实模块 menu_lunar 造停用）
  await call('command/module_toggle', { module: 'menu_lunar', enabled: false }) // 造一个已停用内置
  const lt = await call('command/list_module_templates', {})
  ok('list_module_templates 成功', lt && lt.ok, lt)
  const bd = (lt.data.builtinDisabled || []).map(t => t.id)
  const ut = (lt.data.userTemplates || []).map(t => t.id)
  ok('已停用内置模块进入 builtinDisabled', bd.indexOf('menu_lunar') >= 0, bd)
  ok('用户模板进入 userTemplates', ut.length >= 2, ut)

  // template_activate（内置）：启用 menu_lunar
  const act1 = await call('command/template_activate', { id: 'menu_lunar' })
  ok('template_activate(builtin) 成功', act1 && act1.ok, act1)
  const lt2 = await call('command/list_module_templates', {})
  ok('激活后内置从模板库移除', (lt2.data.builtinDisabled || []).every(t => t.id !== 'menu_lunar'), lt2.data.builtinDisabled)
  await call('command/module_toggle', { module: 'menu_lunar', enabled: false }) // 复位回停用

  // template_activate（用户）：取一个用户模板 id 激活
  const utId = (await call('command/list_module_templates', {})).data.userTemplates[0].id
  const act2 = await call('command/template_activate', { id: utId })
  ok('template_activate(user) 成功', act2 && act2.ok, act2)
  ok('激活后从 bot_module_templates 删除', !store.data['bot_module_templates'].some(t => t.id === utId), store.data['bot_module_templates'])
  ok('激活后在 bot_modules 出现对应模块', store.data['bot_modules'].some(m => m.id === (act2.data && act2.data.id)), store.data['bot_modules'])
  ok('激活后其命令进入 custom_commands', store.data['custom_commands'].some(c => c.module === (act2.data && act2.data.id)), store.data['custom_commands'])

  // template_bank（内置）：menu_lunar 移入模板库
  const bk1 = await call('command/template_bank', { id: 'menu_lunar' })
  ok('template_bank(builtin) 成功', bk1 && bk1.ok, bk1)
  const lt3 = await call('command/list_module_templates', {})
  ok('bank 后内置重新进入模板库', (lt3.data.builtinDisabled || []).some(t => t.id === 'menu_lunar'), lt3.data.builtinDisabled)

  // template_bank（用户）：把 mytpl 移入模板库
  const bk2 = await call('command/template_bank', { id: 'mytpl' })
  ok('template_bank(user) 成功', bk2 && bk2.ok, bk2)
  ok('bank 后 bot_modules 删除该模块', !store.data['bot_modules'].some(m => m.id === 'mytpl'), store.data['bot_modules'])
  ok('bank 后 bot_module_templates 含该模块', store.data['bot_module_templates'].some(t => t.sourceId === 'mytpl'), store.data['bot_module_templates'])

  // template_delete
  const delId = store.data['bot_module_templates'][0].id
  const del = await call('command/template_delete', { id: delId })
  ok('template_delete 成功', del && del.ok, del)
  ok('template_delete 后库里移除', !store.data['bot_module_templates'].some(t => t.id === delId), store.data['bot_module_templates'])
}

// ───────────────────────── B. 前端 buildMenuView 真跑 ─────────────────────────
function runB() {
  section('B. 前端 buildMenuView 真跑（嵌套模块）')
  const pureSrc = TSX.slice(TSX.indexOf('function kbStat'), TSX.indexOf('export const CommandsPage'))
  const pureJs = ts.transpileModule(pureSrc + '\nmodule.exports={buildMenuView,findMenuNodeByPathKey,drillNodes,ensureCmdIds};', {
    compilerOptions: { target: ts.ScriptTarget.ES2019, module: ts.ModuleKind.CommonJS }
  }).outputText
  const pm = { exports: {} }
  vm.runInNewContext(pureJs, { module: pm, exports: pm.exports, console, Map, Set, Date, JSON })
  const P = pm.exports
  const mods = [
    { id: 'A', name: '一级甲', enabled: true, commands: [
      { id: 'a1', name: '按钮1', label: '按钮1', level: 2, enabled: true },
      { id: 'a2', name: '按钮2', label: '按钮2', level: 2, enabled: true }
    ] },
    { id: 'B', name: '一级乙', enabled: true, parent: 'A', commands: [
      { id: 'b1', name: '子按钮1', label: '子按钮1', level: 2, enabled: true }
    ] }
  ]
  const v = P.buildMenuView(P.ensureCmdIds(JSON.parse(JSON.stringify(mods))), '', {})
  const roots = v.nodes
  ok('嵌套模块 B 从根级移除', !roots.some(n => n.moduleId === 'B'), roots.map(n => n.moduleId))
  const aNode = roots.find(n => n.moduleId === 'A')
  ok('父模块 A 仍存在且根级可见', !!aNode, roots.map(n => n.moduleId))
  const bNode = aNode && aNode.children && aNode.children.find(n => n.moduleId === 'B')
  ok('嵌套模块 B 出现在父模块 A 的 children 中', !!bNode, aNode && aNode.children && aNode.children.map(n => n.moduleId))
  ok('嵌套模块 B 的 pathKey 前缀化（A > B）', bNode && bNode.pathKey === 'A > B', bNode && bNode.pathKey)
  ok('嵌套后父模块 A 重新标记有子项', !!(aNode && aNode.hasChildren === true), aNode && aNode.hasChildren)
  const dr = P.drillNodes(v.nodes, ['A'])
  ok('下钻进入 A 后 levelNodes 含 B', dr.levelNodes.some(n => n.moduleId === 'B'), dr.levelNodes.map(n => n.moduleId))
}

// ───────────────────────── C. 源码契约 ─────────────────────────
function runC() {
  section('C. 源码契约')
  ok('操作条已无「隐藏」文案（统一为删除）', !has(TSX, '>隐藏<') && !has(TSX, "'隐藏'") && !has(TSX, '"隐藏"'), '应已替换为删除')
  ok('操作条有「存为一级模板」按钮', has(TSX, '存为一级模板'), null)
  ok('dropTile 一级↔一级走 command/move kind:module（不再 reorder_modules）',
    has(TSX, "kind: 'module'") && has(TSX, 'command/move') && !has(TSX.slice(TSX.indexOf('async dropTile')), 'command/reorder_modules'), null)
  ok('模板库区 class .template-bank 存在', has(TSX, 'template-bank'), null)
  ok('模板库卡片 class .bank-tile 存在', has(TSX, 'bank-tile'), null)
  ok('bankDragStart 已实现', has(TSX, 'bankDragStart'), null)
  ok('容器级 dropOnActive 已实现', has(TSX, 'dropOnActive'), null)
  ok('容器级 dropOnBank 已实现', has(TSX, 'dropOnBank'), null)
  ok('末尾增加按钮入口存在（＋ 增加按钮）', has(TSX, '增加按钮'), null)
  ok('saveAsTemplate / bankModule / activateTemplate / unNestModule 均存在',
    has(TSX, 'saveAsTemplate') && has(TSX, 'bankModule') && has(TSX, 'activateTemplate') && has(TSX, 'unNestModule'), null)
  ok('command/move 支持 kind:module（后端）', has(CMDS_JS, "payload.kind === 'module'"), null)
  ok('command/save_as_module_template 已注册（后端）', has(CMDS_JS, "reg('command/save_as_module_template'"), null)
  ok('command/template_activate / template_bank / template_delete 已注册（后端）',
    has(CMDS_JS, "reg('command/template_activate'") && has(CMDS_JS, "reg('command/template_bank'") && has(CMDS_JS, "reg('command/template_delete'"), null)
  ok('readTreeState 返回 moduleParents（后端）', has(CMDS_JS, 'moduleParents'), null)
}

// ───────────────────────── D. 变异翻红 ─────────────────────────
// 语义：未变异时 A 段断言「menu_garden.parent === menu_community」为 TRUE；
//       变异后该特性被破坏，断言应为 FALSE（即守卫翻红）。D 段即验证这一点。
async function runD() {
  section('D. 变异翻红')
  // M1: readTreeState 主返回丢弃 moduleParents ⇒ list 永远读不到嵌套登记 ⇒ 不投射父模块
  let src1 = replaceOnce(CMDS_JS,
    "moduleParents: (row && row.moduleParents && typeof row.moduleParents === 'object') ? row.moduleParents : {}",
    "moduleParents: {}", 'M1 readTreeState 返回')
  {
    const store = makeStore()
    const { handlers } = loadCmds(src1)
    const user = { uid: 'u1', botAppId: 'bot1' }
    await handlers['command/move']({ payload: { kind: 'module', module: 'menu_garden', parentModule: 'menu_community' }, user, coll: store.col })
    const list = await handlers['command/list']({ user, coll: store.col })
    const g = (list.data.modules || []).find(m => m.id === 'menu_garden')
    ok('M1 变异：readTreeState 丢弃 moduleParents ⇒ list 不投射父模块（翻红）',
      !(g && g.parent === 'menu_community'), g)
  }
  // M2: command/move kind:module 不写 moduleParents ⇒ 嵌套不落库 ⇒ list 不投射父模块
  let src2 = replaceOnce(CMDS_JS, "tree.moduleParents[module] = parentModule", "/* mutated */", 'M2 move 写 moduleParents')
  {
    const store = makeStore()
    const { handlers } = loadCmds(src2)
    const user = { uid: 'u1', botAppId: 'bot1' }
    await handlers['command/move']({ payload: { kind: 'module', module: 'menu_garden', parentModule: 'menu_community' }, user, coll: store.col })
    const list = await handlers['command/list']({ user, coll: store.col })
    const g = (list.data.modules || []).find(m => m.id === 'menu_garden')
    ok('M2 变异：move 不写 moduleParents ⇒ list 不投射父模块（翻红）', !(g && g.parent === 'menu_community'), g)
  }
  mutations += 2
}

// ───────────────────────── E. QQ 父模块键盘注入嵌套子模块 ─────────────────────────
// 端到端：command/move 落库的 moduleChild 条目，被 childSubmenu.project 在父模块
// 键盘里注入一个「打开子模块」的按钮（data=规范触发串）。
async function runE() {
  section('E. QQ 父模块键盘注入嵌套子模块')
  const childSubmenu = require(path.join(ROOT, 'server/src/childSubmenu.js'))
  const store = makeStore()
  const { handlers } = loadCmds(CMDS_JS)
  const user = { uid: 'u1', botAppId: 'bot1' }
  const coll = store.col
  await handlers['command/move']({ payload: { kind: 'module', module: 'menu_garden', parentModule: 'menu_community' }, user, coll })
  const trow = store.data['bot_config'].find(d => d.type === 'command_tree_override')
  const mc = (trow.children || []).find(c => c.moduleChild === true && c.childModule === 'menu_garden')
  ok('moduleChild 条目的 data = 打开子模块规范触发串', mc && mc.data === '菜单 花园助手', mc)
  ok('moduleChild 条目的 parentCmd = 父模块显示名（供 matches 命中）', mc && mc.parentCmd === '🏘️ 同城助手', mc)
  ok('moduleChild 条目的 label = 子模块显示名', mc && mc.label === '🌸 花园助手', mc)
  // 父模块键盘（同城助手）投射：base 给一张含 1 个按钮的键盘
  const baseKb = { content: { rows: [ { buttons: [ { render_data: { label: '测试', visited_label: '测试', style: 1 }, action: { type: 2, data: 'xxx', enter: true } } ] } ] } }
  const proj = childSubmenu.project(baseKb, trow.children, '同城助手')
  const flat = JSON.stringify(proj)
  ok('父模块键盘投射后出现子模块按钮（data=菜单 花园助手）', flat.indexOf('菜单 花园助手') >= 0, flat.slice(0, 500))
  ok('子模块按钮 label 含花园助手', /花园助手/.test(flat), flat.slice(0, 500))
}

// ───────────────────────── main ─────────────────────────
;(async () => {
  try {
    runB()            // 同步
    runC()            // 同步
    await runA()      // 异步真跑
    await runD()      // 异步变异
    await runE()      // QQ 父模块键盘注入
  } catch (e) {
    ok('守卫主流程未抛异常', false, e && e.message)
  }
  console.log('\n[verify-command-template-bank] ' + pass + ' passed, ' + fail + ' failed, ' + mutations + ' mutations')
  if (fail > 0) { console.log('失败项: ' + bad.join(' | ')); process.exit(1) }
  process.exit(0)
})()
