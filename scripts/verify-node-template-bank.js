'use strict'
/**
 * 二~四级按钮模板库（节点银行）守卫（真跑 + 变异翻红）
 * ─────────────────────────────────────────────────────
 * 需求（用户）：按一级模板库模式为二级按钮生成模板库，逐级向下覆盖三级、四级；
 * 模板库按层级页面归位、入库按钮不得留在上方目录；按钮排布同步到 QQ 机器人键盘。
 * 单向拖曳（本轮）：二~四级只允许「菜单按钮 → 模板库」，禁止「模板库卡片 → 菜单」，
 * 且该反向操作必须零生效（前端源头/drop 双拦截 + 后端 action fail-closed）。
 *
 * 校验：
 *   A. 后端真跑（mock coll）：node_bank（custom / builtin / moduleChild 三类）
 *      → 行打标 / 墓碑 / children 摘除；command/list 级联隐藏后代并返回 nodeBank；
 *      node_activate 点击恢复成功、带 replaceOf 的反向替换被拒且零副作用；node_delete 删条目。
 *   B. QQ 键盘联动真跑：banked 行（enabled:false）从 communitySubmenu.project 键盘移除；
 *      恢复后 childSubmenu.project 子键盘重新出现该按钮。
 *   C. 源码契约：后端 bankNodeCore/cmdLevel/三 action + 反向拒绝；前端单向策略 / 四入口 / 范围隔离。
 *   E. 前端目录真跑：入库按钮被种子补回后由 pruneBanked 剔除（含父链级联）。
 *   F. 单向拖曳真跑：策略纯函数 + Page() 里四个拖拽方法绑定 this 桩执行。
 *   D. 变异翻红：M1~M9 既有；M10 策略拦截 / M11 dropTile 接线 / M12 库卡片可拖出 /
 *      M13 后端双防线（拒绝行 + 核心传参）同时失效 → 反向替换重新生效。
 *
 * 运行：node scripts/verify-node-template-bank.js
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const CMDS_JS = fs.readFileSync(path.join(ROOT, 'server/src/actions/commands.js'), 'utf8')
const TSX = fs.readFileSync(path.join(ROOT, 'desktop/src/pages/commands/Commands.page.tsx'), 'utf8')
const submenu = require(path.join(ROOT, 'server/src/communitySubmenu'))
const childSub = require(path.join(ROOT, 'server/src/childSubmenu'))

let pass = 0, fail = 0, mutations = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  [ok] ' + name) }
  else { fail++; bad.push(name); console.log('  [FAIL] ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 300))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }
function has(s, t) { return String(s).indexOf(t) >= 0 }
// 从 TSX 里用 AST 精确取出两个纯函数，transpile 后真跑（不是静态锚点计数）
function loadBankHelpers(src) {
  const ts = require(path.join(ROOT, 'desktop/node_modules/typescript'))
  const sf = ts.createSourceFile('commands.tsx', src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const names = ['bankLevelOfDepth', 'bankItemsOfLevel']
  let code = ''
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.name && names.indexOf(st.name.text) >= 0) {
      code += ts.transpileModule(st.getText(sf), { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText + '\n'
    }
  }
  if (!has(code, 'function bankLevelOfDepth') || !has(code, 'function bankItemsOfLevel')) return null
  return new Function(code + '\nreturn { bankLevelOfDepth, bankItemsOfLevel }')()
}
// 渲染位置唯一契约：节点银行只在逐级下钻后的页面渲染，且不再把 2/3/4 级混列
function childPageWiring(src) {
  return has(src, '{!atRoot && (() => {') && has(src, 'bankLevelOfDepth(dr.depth)') && !has(src, '[2, 3, 4].map')
}
// 前端目录链路真跑：把 TSX 里的纯函数用 AST 取出来编译执行，注入内置种子 JSON
// 依赖闭包：mergeCatalog 需要 keyboardButtonsOf（键盘覆盖判定）/ labelOf；pruneBanked 需要 labelOf。
function loadFrontFns(src) {
  const ts = require(path.join(ROOT, 'desktop/node_modules/typescript'))
  const sf = ts.createSourceFile('commands.tsx', src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const names = ['cloneSeed', 'indexBackend', 'mergeCatalog', 'pruneBanked',
    'labelOf', 'kbStat', 'keyboardRowsOf', 'keyboardButtonsOf', 'isNavKeyboardButton']
  let code = ''
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.name && names.indexOf(st.name.text) >= 0) {
      code += ts.transpileModule(st.getText(sf), { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText + '\n'
    }
  }
  if (names.some(n => !has(code, 'function ' + n))) return null
  const seed = JSON.parse(fs.readFileSync(path.join(ROOT, 'desktop/src/data/builtinCommands.json'), 'utf8'))
  return new Function('BUILTIN_MODULES', code + '\nreturn { cloneSeed, mergeCatalog, pruneBanked }')(seed)
}
// 单向拖曳策略真跑：AST 取出顶层 nodeBankDropPolicy，编译后可执行
function loadDropPolicy(src) {
  const ts = require(path.join(ROOT, 'desktop/node_modules/typescript'))
  const sf = ts.createSourceFile('commands.tsx', src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let code = ''
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.name && st.name.text === 'nodeBankDropPolicy') {
      code += ts.transpileModule(st.getText(sf), { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText + '\n'
    }
  }
  if (!has(code, 'function nodeBankDropPolicy')) return null
  return new Function(code + '\nreturn nodeBankDropPolicy')()
}
// 从 Page({...}) 的对象方法里取出指定方法体，编译成可绑定 this 桩真跑的 async 函数
function loadCtxMethod(src, name, extra) {
  const ts = require(path.join(ROOT, 'desktop/node_modules/typescript'))
  const sf = ts.createSourceFile('commands.tsx', src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let found = null
  const walk = (n) => {
    if (!found && ts.isMethodDeclaration(n) && n.name && n.name.getText(sf) === name) { found = n; return }
    ts.forEachChild(n, walk)
  }
  walk(sf)
  if (!found || !found.body) return null
  const out = ts.transpileModule('async function __method(e) ' + found.body.getText(sf),
    { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText
  const extraNames = Object.keys(extra || {})
  return new Function('nodeBankDropPolicy', ...extraNames,
    out + '\nreturn __method')(loadDropPolicy(src), ...extraNames.map(k => extra[k]))
}
// 单向拖曳接线契约：四入口统一走策略 + 源头不产生反向态 + 前端零 replaceOf + 范围隔离
function oneWayWiring(src) {
  return has(src, "nodeBankDropPolicy(String(this.data.dragKind || '')) === 'block'") &&
    has(src, "if (nodeBankDropPolicy(kind) === 'block')") &&
    has(src, 'const policy = nodeBankDropPolicy(kind)') &&
    has(src, 'nodeBankDragStart(e: any)') && has(src, "e.dataTransfer.effectAllowed = 'none'") &&
    has(src, 'className="l1-tile bank-tile" draggable={false}') &&
    has(src, 'className="l1-tile bank-tile" draggable={true}') &&
    !has(src, "dragKind: 'node-bank'") && !has(src, 'replaceOf')
}
function flatDatas(kb) {
  const flat = submenu.flatten(kb) || []
  return flat.map(b => submenu.dataOf(b)).filter(Boolean)
}

// ───────────────────────── mock coll（与 verify-command-template-bank 同源） ─────────────────────────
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
function btn(label, data) { return { label, data: data || label } }
const M = 'menu_community' // 真实内置模块 id（MODULE_KEYS 命中，QQ 键盘真跑可达）
const SCOPE = { ownerUserId: 'u1', botAppId: 'bot1' }

// ───────────────────────── A. 后端真跑 ─────────────────────────
async function runA(store, handlers, user, coll, call) {
  section('A. 后端真跑（mock coll）')
  // 种子：menu_community 下三级链 A→B→C（2/3/4 级）+ 平级替换目标
  for (const c of [
    { name: '浇水提醒', parent: '', data: '浇水提醒' },
    { name: '提醒设置', parent: '浇水提醒', data: '提醒设置' },
    { name: '免打扰', parent: '提醒设置', data: '免打扰' },
    { name: '签到打卡', parent: '', data: '签到打卡' }
  ]) {
    await coll('custom_commands').insertOne(Object.assign({}, SCOPE, {
      id: 'c_' + c.name, module: M, name: c.name, label: c.name, data: c.data,
      parent: c.parent, enabled: true, banked: false
    }))
  }
  const list0 = await call('command/list', {})
  ok('command/list 成功', list0 && list0.ok, list0)
  const com0 = (list0.data.modules || []).find(m => m.id === M)
  const names0 = (com0.commands || []).map(c => c.name)
  ok('初始目录含 A/B/C 三级链', has(names0.join('|'), '浇水提醒') && has(names0.join('|'), '提醒设置') && has(names0.join('|'), '免打扰'), names0)
  ok('初始 nodeBank 为空', (list0.data.nodeBank || []).length === 0, list0.data.nodeBank)

  // ① 收入 C（4 级）→ B（3 级）→ A（2 级）：先收深层，父链尚在，层级判定准确
  const bkC = await call('command/node_bank', { module: M, name: '免打扰' })
  ok('node_bank C 成功', bkC && bkC.ok, bkC)
  ok('C 判定为 4 级', bkC && bkC.data && bkC.data.level === 4, bkC && bkC.data)
  const bkB = await call('command/node_bank', { module: M, name: '提醒设置' })
  ok('B 判定为 3 级', bkB && bkB.data && bkB.data.level === 3, bkB && bkB.data)
  const bkA = await call('command/node_bank', { module: M, name: '浇水提醒' })
  ok('A 判定为 2 级', bkA && bkA.data && bkA.data.level === 2, bkA && bkA.data)

  const rowA = store.data['custom_commands'].find(c => c.name === '浇水提醒')
  ok('A 行打 banked+停用（行保留，恢复零重建）', !!(rowA && rowA.banked === true && rowA.enabled === false), rowA)
  const treeRow = store.data['bot_config'].find(d => d.type === 'command_tree_override')
  ok('层级登记已摘除（QQ 投射不再出现）',
    !!(treeRow && !treeRow.parents['menu_community::浇水提醒'] &&
      !(treeRow.children || []).some(x => x.name === '浇水提醒')),
    treeRow && treeRow.parents)

  const list1 = await call('command/list', {})
  const com1 = (list1.data.modules || []).find(m => m.id === M)
  const names1 = (com1.commands || []).map(c => c.name)
  ok('已入库按钮不再进模块目录', !has(names1.join('|'), '浇水提醒'), names1)
  ok('nodeBank 三条（level 2/3/4）', (list1.data.nodeBank || []).length === 3 &&
    [2, 3, 4].every(lv => list1.data.nodeBank.some(b => b.level === lv)), list1.data.nodeBank)

  // ② builtin 命令收入 → 墓碑行（QQ「同名停用=移出键盘」既有通道）。
  //    选 menu_community 的内置命令：communitySubmenu 只认本模块，QQ 键盘真跑才可达。
  const bMod = (list1.data.builtinModules || []).find(m => m.id === M && (m.commands || []).length > 0)
  const bCmd = bMod.commands[0]
  const bkBi = await call('command/node_bank', { module: bMod.id, name: bCmd.name })
  ok('内置命令收入成功', bkBi && bkBi.ok, bkBi)
  const tomb = store.data['custom_commands'].find(c => c.name === bCmd.name && c.module === bMod.id)
  ok('内置命令造停用墓碑行（builtinTombstone）', !!(tomb && tomb.enabled === false && tomb.builtinTombstone === true && tomb.banked === true), tomb)

  // ③ 单向拖曳：带 replaceOf 的「库中卡片 → 菜单替换」必须在后端被拒绝且零副作用
  const act = await call('command/node_activate', { bankId: bkA.data.entry.bankId, replaceOf: { module: M, name: '签到打卡' } })
  ok('node_activate(replaceOf) 被拒绝（反向拖曳零生效）', !!(act && !act.ok), act)
  const rowA2 = store.data['custom_commands'].find(c => c.name === '浇水提醒')
  const rowR = store.data['custom_commands'].find(c => c.name === '签到打卡')
  ok('被拒后 A 仍留在模板库（未恢复）', !!(rowA2 && rowA2.banked === true && rowA2.enabled === false), rowA2)
  ok('被拒后目标「签到打卡」未被收入银行', !!(rowR && rowR.banked !== true && rowR.enabled !== false), rowR)
  const trMid = store.data['bot_config'].find(d => d.type === 'command_tree_override')
  ok('被拒后银行未凭空多出「签到打卡」条目', !(trMid.bank || []).some(b => b.name === '签到打卡'), trMid.bank)

  // ④ 点击恢复 C（4 级，不带 replaceOf）→ 层级登记回写 → QQ 子键盘重新出现
  const actC = await call('command/node_activate', { bankId: bkC.data.entry.bankId })
  ok('node_activate 点击恢复 C 成功（其它交互不变）', actC && actC.ok, actC)
  const treeRow2 = store.data['bot_config'].find(d => d.type === 'command_tree_override')
  const cEntry = (treeRow2.children || []).find(x => x.name === '免打扰')
  ok('C 层级登记回写（parents + children 条目）',
    !!(treeRow2.parents['menu_community::免打扰'] === '提醒设置' && cEntry && cEntry.parentKey === '提醒设置'),
    treeRow2)

  // ⑤ node_delete：删 A（浇水提醒）的真实银行条目 + 行；「签到打卡」从未入库
  const trDel = store.data['bot_config'].find(d => d.type === 'command_tree_override')
  const aEntry = (trDel.bank || []).find(b => b.name === '浇水提醒')
  ok('删除前 A 仍在银行', !!aEntry, trDel.bank)
  const del = await call('command/node_delete', { bankId: aEntry.bankId })
  ok('node_delete 成功', del && del.ok, del)
  ok('被删条目的行已从库中移除', !store.data['custom_commands'].some(c => c.name === '浇水提醒'), store.data['custom_commands'].map(c => c.name))

  return { bkB, bMod, bCmd, list1 }
}

// ───────────────────────── A2. moduleChild（一级模块嵌套为二级）收入/恢复 ─────────────────────────
async function runA2(store, handlers, user, coll, call) {
  section('A2. moduleChild（模块子按钮）收入 / 恢复')
  await coll('bot_modules').insertOne(Object.assign({}, SCOPE, { id: 'um_test1', name: '测试模块', icon: '📁', enabled: true, desc: '' }))
  // 直接种层级真源（守卫 mock 的 findOne 无 .catch，command/move 真跑会踩到 moduleTriggerForDb）
  // A 段已写过 command_tree_override，必须就地改那份，否则 findOne 命中旧文档导致种层级无效。
  {
    let tree0 = store.data['bot_config'].find(d => d.type === 'command_tree_override')
    if (!tree0) {
      tree0 = Object.assign({}, SCOPE, { type: 'command_tree_override', parents: {}, children: [], moduleParents: {}, bank: [] })
      store.data['bot_config'].push(tree0)
    }
    tree0.children.push({ moduleChild: true, childModule: 'um_test1', parentKey: 'menu_garden', parentCmd: 'menu_garden', label: '测试模块', data: '测试模块' })
    tree0.moduleParents.um_test1 = 'menu_garden'
  }
  ok('模块嵌套准备完成（层级真源已种）',
    !!(store.data['bot_config'] || []).some(d => d.type === 'command_tree_override' && d.moduleParents.um_test1 === 'menu_garden'))
  const bk = await call('command/node_bank', { module: 'um_test1' })
  ok('模块子按钮收入成功（level 2）', bk && bk.ok && bk.data.level === 2, bk)
  const um = store.data['bot_modules'].find(m => m.id === 'um_test1')
  ok('自建模块随收入停用', !!(um && um.enabled === false), um)
  const tr1 = store.data['bot_config'].find(d => d.type === 'command_tree_override')
  ok('children / moduleParents 已摘除',
    !((tr1.children || []).some(x => x.moduleChild === true && x.childModule === 'um_test1')) &&
    !tr1.moduleParents['um_test1'], tr1)
  const act = await call('command/node_activate', { bankId: bk.data.entry.bankId })
  ok('模块子按钮恢复成功', act && act.ok, act)
  const tr2 = store.data['bot_config'].find(d => d.type === 'command_tree_override')
  const um2 = store.data['bot_modules'].find(m => m.id === 'um_test1')
  ok('恢复后 children 条目 + moduleParents + 启用全回来',
    !!(tr2.children.some(x => x.moduleChild === true && x.childModule === 'um_test1') &&
      tr2.moduleParents['um_test1'] === 'menu_garden' && um2.enabled === true),
    { children: tr2.children, mp: tr2.moduleParents, en: um2.enabled })
}

// ───────────────────────── A3. 图标保真真跑（内置模块子按钮 / 普通按钮）─────────────────────────
async function runA3(store, handlers, user, coll, call) {
  section('A3. 收入模板库后图标不丢（真跑）')
  // ① 内置模块子按钮：拖入时前端带来 icon/label → 银行条目落库 → list 回传同一图标
  {
    const tree0 = store.data['bot_config'].find(d => d.type === 'command_tree_override')
    tree0.children.push({ moduleChild: true, childModule: 'menu_dream', parentKey: 'menu_garden', parentCmd: 'menu_garden', label: '🔮 周公解梦', data: '周公解梦' })
    tree0.moduleParents.menu_dream = 'menu_garden'
  }
  const bk = await call('command/node_bank', { module: 'menu_dream', icon: '🔮', label: '🔮 周公解梦' })
  ok('内置模块子按钮收入成功', bk && bk.ok, bk)
  ok('银行条目保存拖入时的图标与显示名',
    bk && bk.data && bk.data.entry && bk.data.entry.icon === '🔮' && bk.data.entry.displayLabel === '🔮 周公解梦',
    bk && bk.data && bk.data.entry)
  const list = await call('command/list', {})
  const bi = (list.data.nodeBank || []).find(b => b.kind === 'moduleChild' && b.module === 'menu_dream')
  ok('command/list 回传图标给库卡片（不再写死 🧩）', !!bi && bi.icon === '🔮', bi)

  // ② 旧条目（没有 icon 字段）：内置模块仍按显示名 emoji / 菜单目录兜底还原
  const tree = store.data['bot_config'].find(d => d.type === 'command_tree_override')
  const legacy = (tree.bank || []).find(b => b.bankId === bi.bankId)
  if (legacy) delete legacy.icon
  const list2 = await call('command/list', {})
  const bi2 = (list2.data.nodeBank || []).find(b => b.kind === 'moduleChild' && b.module === 'menu_dream')
  ok('旧条目无 icon 也按真源还原 emoji', !!bi2 && bi2.icon === '🔮', bi2)

  // ③ 普通命令按钮：前端带来的 icon 原样入库并回传
  await coll('custom_commands').insertOne(Object.assign({}, SCOPE, {
    id: 'c_icon', module: M, name: '图标测试按钮', label: '🔐 图标测试', data: '图标测试按钮',
    parent: '', enabled: true, banked: false
  }))
  const bk2 = await call('command/node_bank', { module: M, name: '图标测试按钮', icon: '🔐', label: '🔐 图标测试' })
  ok('普通按钮收入成功', bk2 && bk2.ok, bk2)
  ok('普通按钮图标原样保存', bk2 && bk2.data.entry.icon === '🔐', bk2 && bk2.data.entry)
  const list3 = await call('command/list', {})
  const bi3 = (list3.data.nodeBank || []).find(b => b.name === '图标测试按钮')
  ok('普通按钮图标回传库卡片（不再写死 🔘）', !!bi3 && bi3.icon === '🔐', bi3)
}

// ───────────────────────── A4. 纯键盘钮（kind='btn'）收入 / 恢复 / 删除 ─────────────────────────
// 三/四级「拖曳不动」根因修复：没有独立命令行、只挂在持有命令键盘 JSON 上的按钮
// 此前 node_bank 404；现在登记零数据条目，恢复（点击）即回归。
// 两条持有者通道各测一条：custom_commands 行键盘（A4①）/ COMMAND_DEFS 内置键盘（A4②）。
async function runA4(store, handlers, user, coll, call) {
  section('A4. 纯键盘钮（kind=btn）收入 / 恢复 / 删除（三级拖曳不动修复）')
  // ① 持有者 = custom_commands 行：row「自制卡」键盘上挂「自定义钮」（data 带尾随空格）
  const rowsBefore = store.data['custom_commands'].length
  await coll('custom_commands').insertOne(Object.assign({}, SCOPE, {
    id: 'c_holder', module: 'menu_group_tools', name: '自制卡', label: '自制卡',
    level: 2, parent: '', enabled: true, banked: false,
    keyboard: { content: { rows: [{ buttons: [
      { id: 'hb0', render_data: { label: '🎨 自定义钮' }, action: { type: 2, data: '自定义钮 ' } },
      { id: 'hb1', render_data: { label: '🏠 返回' }, action: { type: 2, data: '自制卡' } }
    ] }] } }
  }))
  const bk = await call('command/node_bank', { module: 'menu_group_tools', name: '自定义钮', icon: '🎨', label: '自定义钮' })
  ok('纯键盘钮收入成功（不再 404）', !!(bk && bk.ok), bk)
  ok('条目 kind=btn、level=持有命令+1=3、parentCmd=自制卡',
    !!(bk && bk.data.entry.kind === 'btn' && bk.data.entry.level === 3 && bk.data.entry.parentCmd === '自制卡'),
    bk && bk.data.entry)
  ok('尾随空格 data / 去 emoji label 都能命中持有者', !!(bk && bk.ok))
  const dup = await call('command/node_bank', { module: 'menu_group_tools', name: '自定义钮' })
  ok('同名重复收入被拒（已在银行）', !!(dup && !dup.ok), dup)
  ok('零数据改动：持有行未被停用 / 打标',
    !!(store.data['custom_commands'].find(c => c.name === '自制卡' && c.enabled === true && c.banked !== true)),
    store.data['custom_commands'].find(c => c.name === '自制卡'))
  const list = await call('command/list', {})
  const bi = (list.data.nodeBank || []).find(b => b.kind === 'btn' && b.name === '自定义钮')
  ok('nodeBank 回传 btn 条目（icon 保真）', !!bi && bi.icon === '🎨', bi)
  // 恢复：移出银行即回归，行 / 层级登记零改动
  const act = await call('command/node_activate', { bankId: bk.data.entry.bankId })
  ok('btn 点击恢复成功（零数据恢复）', !!(act && act.ok), act)
  const tr = store.data['bot_config'].find(d => d.type === 'command_tree_override')
  ok('恢复不写层级登记（不造幽灵 parents/children）',
    !tr.parents['menu_group_tools::自定义钮'] && !(tr.children || []).some(x => x.name === '自定义钮'), tr)
  // 删除：btn 条目删除绝不碰命令行
  const bk2 = await call('command/node_bank', { module: 'menu_group_tools', name: '自定义钮' })
  const rowsMid = store.data['custom_commands'].length
  const del = await call('command/node_delete', { bankId: bk2.data.entry.bankId })
  ok('btn 条目删除成功且不删任何命令行',
    !!(del && del.ok) && store.data['custom_commands'].length === rowsMid &&
    !((store.data['bot_config'].find(d => d.type === 'command_tree_override').bank || []).some(b => b.name === '自定义钮')),
    del)
  // ② 持有者 = COMMAND_DEFS 内置键盘：养护工具 def 的「🦟 病虫害记录」data=/病虫害历史
  //    （不是任何命令名 → 走内置键盘通道；DEF_MODULE_TO_MENU: plant_care → menu_garden）
  const bk3 = await call('command/node_bank', { module: 'menu_garden', name: '/病虫害历史', label: '病虫害记录' })
  ok('内置键盘持有者通道收入成功', !!(bk3 && bk3.ok && bk3.data.entry.kind === 'btn'), bk3 && bk3.data.entry)
  await call('command/node_delete', { bankId: bk3.data.entry.bankId })
}


// ───────────────────────── B. QQ 键盘联动真跑 ─────────────────────────
async function runB(store, user) {
  section('B. QQ 键盘联动（communitySubmenu / childSubmenu 真跑）')
  const customs = store.data['custom_commands'].slice()
  // 此刻仍在银行里的 menu_community 行：提醒设置（B）。A（浇水提醒）已在 A 段被
  // node_delete 连行删除；「签到打卡」从未入库（反向替换被拒），均不影响本段断言。
  const baseKb = submenu.toOfficial([btn('提醒设置'), btn('绑定')])
  const out1 = submenu.project(baseKb, null, customs, { children: [] })
  const ds1 = flatDatas(out1)
  ok('banked 行（enabled:false）从 QQ 主键盘移除', ds1.indexOf('提醒设置') < 0, ds1)
  ok('未受影响按钮保留', ds1.indexOf('绑定') >= 0, ds1)

  // 恢复后的 4 级按钮回到父卡片子键盘
  const tr = store.data['bot_config'].find(d => d.type === 'command_tree_override')
  const baseKb2 = submenu.toOfficial([btn('提醒设置')])
  const out2 = childSub.project(baseKb2, tr.children || [], '提醒设置')
  const ds2 = flatDatas(out2)
  ok('恢复的 C 回到父卡片子键盘（点击触发串=免打扰）', ds2.indexOf('免打扰') >= 0, ds2)

  // builtin 墓碑行：同名命令从键盘移除（data 按 NAME_TO_DATA 映射，与真实静态键盘一致）
  const { bCmd } = store._bi
  const biData = submenu.NAME_TO_DATA[bCmd.name] || bCmd.name
  const baseKb3 = submenu.toOfficial([btn(bCmd.name, biData), btn('绑定')])
  const out3 = submenu.project(baseKb3, null, customs, { children: [] })
  const ds3 = flatDatas(out3)
  ok('内置命令墓碑行从 QQ 键盘移除', ds3.indexOf(biData) < 0, ds3)
  ok('墓碑只影响该命令本身', ds3.indexOf('绑定') >= 0, ds3)
}

// ───────────────────────── C. 源码契约 ─────────────────────────
function runC() {
  section('C. 源码契约')
  ok('后端节点银行核心（bankNodeCore / cmdLevel / restoreNodeCore）',
    has(CMDS_JS, 'function bankNodeCore') && has(CMDS_JS, 'function cmdLevel') && has(CMDS_JS, 'function restoreNodeCore'))
  ok('三个 action 注册（node_bank / node_activate / node_delete）',
    has(CMDS_JS, "reg('command/node_bank'") && has(CMDS_JS, "reg('command/node_activate'") && has(CMDS_JS, "reg('command/node_delete'"))
  ok('内置墓碑行通道（builtinTombstone）', has(CMDS_JS, 'builtinTombstone'))
  ok('纯键盘钮通道（findKeyboardButtonOwner / kind=btn）',
    has(CMDS_JS, 'function findKeyboardButtonOwner') && has(CMDS_JS, "kind = 'btn'"))
  ok('btn 恢复 / 删除零数据（不碰命令行）',
    has(CMDS_JS, "} else if (entry.kind === 'btn') {") &&
    has(CMDS_JS, '纯键盘钮零数据入库：删除条目即可'))
  ok('list 级联隐藏已入库按钮的后代', has(CMDS_JS, 'bankedNames') && has(CMDS_JS, '级联隐藏'))
  ok('reset_builtin 清空节点银行', has(CMDS_JS, 'bank: []'))
  ok('前端拖入收入（dropOnNodeBank / bankActiveNode）', has(TSX, 'dropOnNodeBank') && has(TSX, 'bankActiveNode'))
  ok('后端 node_activate 拒绝 replaceOf（反向操作零生效）',
    has(CMDS_JS, "if (payload.replaceOf) return fail(") &&
    has(CMDS_JS, 'restoreNodeCore(coll, user, tree, entry, null)'))
  ok('前端单向策略唯一真源（nodeBankDropPolicy）', has(TSX, 'function nodeBankDropPolicy'))
  ok('前端库卡片不可拖出（draggable=false + dragstart fail-closed）',
    has(TSX, 'className="l1-tile bank-tile" draggable={false}') &&
    has(TSX, 'onDragStart={ctx.nodeBankDragStart}') && has(TSX, "e.dataTransfer.effectAllowed = 'none'"))
  ok('前端已下线反向替换通道（零 replaceOf / 零拖拽态注入）',
    !has(TSX, 'replaceOf') && !has(TSX, "dragKind: 'node-bank'"))
  ok('一级模板库仍可双向拖曳（限制范围外）',
    has(TSX, 'className="l1-tile bank-tile" draggable={true}') &&
    has(TSX, 'bankDragStart') && has(TSX, 'activateTemplate') && has(TSX, 'dropOnBank'))
  ok('点击恢复仍在（其它交互不变）', has(TSX, 'onClick={(e: any) => ctx.activateNode(b.bankId)}'))
  ok('四入口统一接线', oneWayWiring(TSX))
  // 图标保真：拖入时随条目入库 + 库卡片按条目图标渲染（不再写死 🧩/🔘）
  ok('后端 bankNodeCore 接收前端 icon/label 元信息',
    has(CMDS_JS, 'async function bankNodeCore(coll, user, tree, module, name, meta)') &&
    has(CMDS_JS, "icon: String(payload.icon || '').trim()"))
  ok('后端有内置模块图标真源（显示名 emoji → 菜单目录 icon）',
    has(CMDS_JS, 'function moduleIconOf(moduleId)') && has(CMDS_JS, 'function iconOfName(s)'))
  ok('银行条目持久化 icon/displayLabel',
    has(CMDS_JS, 'label, displayLabel: label, data, icon, parentKey, parentCmd'))
  ok('command/list 按条目 icon 兜底还原（旧条目也能恢复）',
    has(CMDS_JS, 'out.icon = String(b.icon || out.moduleIcon)') &&
    has(CMDS_JS, "out.icon = String(b.icon || iconOfName(out.displayLabel) || '🔘')"))
  ok('前端拖起时带 data-icon / data-label',
    has(TSX, 'data-icon={String(n.icon || \'\')}') && has(TSX, 'dragIcon: String(ds.icon || \'\')'))
  ok('拖入模板库时把图标/显示名一并提交',
    has(TSX, 'async bankActiveNode(moduleId: string, cmdName: string, icon?: string, label?: string)') &&
    has(TSX, 'if (icon) payload.icon = icon'))
  ok('库卡片图标按条目 icon 渲染',
    has(TSX, "{b.icon || (b.kind === 'moduleChild' ? (b.moduleIcon || '🧩') : '🔘')}"))
  // 层级页面归位：两个纯函数真跑 + 渲染位置契约（替换旧的「一级页面混放全层级」断言）
  const H = loadBankHelpers(TSX)
  ok('提取到层级映射 / 过滤纯函数并可执行', !!H)
  if (H) {
    ok('一级页面(depth=0)不显示节点模板库', H.bankLevelOfDepth(0) === 0, H.bankLevelOfDepth(0))
    ok('二级页→2 / 三级页→3 / 四级页→4',
      H.bankLevelOfDepth(1) === 2 && H.bankLevelOfDepth(2) === 3 && H.bankLevelOfDepth(3) === 4,
      [1, 2, 3].map(H.bankLevelOfDepth))
    ok('更深层级封顶 4（后端 cmdLevel 上限）', H.bankLevelOfDepth(9) === 4, H.bankLevelOfDepth(9))
    const bank = [{ level: 2, id: 'a' }, { level: 3, id: 'b' }, { level: 4, id: 'c' }]
    ok('每页只显示本层级的入库条目',
      JSON.stringify(H.bankItemsOfLevel(bank, 3).map(x => x.id)) === '["b"]', H.bankItemsOfLevel(bank, 3))
    ok('level=0（一级页）过滤为空', H.bankItemsOfLevel(bank, 0).length === 0)
  }
  ok('节点模板库只在逐级下钻后的页面渲染', childPageWiring(TSX))
  ok('渲染按当前模块+层级双重过滤（不混入其他模块）',
    has(TSX, 'bankItemsOfLevel(d.nodeBank, bankLevel, activeModuleId)') &&
    has(TSX, 'const activeModuleId = activeModuleIdOf(d.navPath)'))
  ok('标题按当前层级动态生成', has(TSX, '{levelName}按钮模板库'))
  ok('旧「一级页面混放 2/3/4 级」已下线',
    !has(TSX, '按钮模板库（二级 / 三级 / 四级）') && !has(TSX, '[2, 3, 4].map'))
}

// ───────────────────────── E. 前端目录真跑（入库后上方不再显示）─────────────────────────
function runE() {
  section('E. 前端目录真跑（拖进模板库后上方不再显示）')
  const F = loadFrontFns(TSX)
  ok('提取前端合并 / 剔除纯函数并可执行', !!F)
  if (!F) return
  const seed = F.cloneSeed()
  const m = seed.find(x => (x.commands || []).length > 3)
  const cmd = m.commands[0]
  // 模拟后端 command/list 已把 banked 按钮从 modules 剔除
  const backend = seed.map(x => ({ ...x, commands: x.commands.filter(c => !(x.id === m.id && c.name === cmd.name)) }))
  const merged = F.mergeCatalog(seed, backend)
  ok('缺陷前提：后端剔除后 mergeCatalog 仍用种子补回',
    merged.find(x => x.id === m.id).commands.some(c => c.name === cmd.name))
  const pruned = F.pruneBanked(merged, [{ module: m.id, name: cmd.name, level: 2, kind: 'builtin' }], {})
  const pm = pruned.mods.find(x => x.id === m.id)
  ok('二级：入库按钮从目录移除', !pm.commands.some(c => c.name === cmd.name))
  ok('二级：同模块其它按钮不受影响', pm.commands.length === m.commands.length - 1,
    { after: pm.commands.length, seed: m.commands.length })

  const chain = [{ id: 'mod', commands: [
    { name: 'A', parent: '' }, { name: 'B', parent: 'A' }, { name: 'C', parent: 'B' }, { name: 'D', parent: '' }
  ] }]
  const names = x => (x[0].commands || []).map(c => c.name).join(',')
  ok('三级：行 parent 链上级联隐藏 A/B/C',
    names(F.pruneBanked(chain, [{ module: 'mod', name: 'A', level: 2, kind: 'custom' }], {}).mods) === 'D')
  const chain2 = [{ id: 'mod', commands: [{ name: 'A' }, { name: 'B' }, { name: 'C' }, { name: 'D' }] }]
  ok('三级：tree.parents 链上级联隐藏 A/B/C',
    names(F.pruneBanked(chain2, [{ module: 'mod', name: 'A', level: 2, kind: 'custom' }],
      { 'mod::B': 'A', 'mod::C': 'B' }).mods) === 'D')
  ok('恢复：库清空后全部按钮回归', names(F.pruneBanked(chain, [], {}).mods) === 'A,B,C,D')
  const mc = F.pruneBanked(chain, [{ module: 'mod', name: '', level: 2, kind: 'moduleChild' }], {}).mods
  ok('moduleChild：整模块停用且命令清空', mc[0].enabled === false && mc[0].commands.length === 0)

  // bankedKeys：键盘投影剔除键（2026-11-18「拖进库里、上面还在」修复）
  const withAlias = [{ id: 'mod', commands: [
    { name: '群日程', label: '📅 群日程', aliases: ['群日历'] }, { name: 'B' }
  ] }]
  const pr = F.pruneBanked(withAlias, [{ module: 'mod', name: '群日程', data: '群日程', label: '群日程', level: 2, kind: 'builtin' }], {})
  const K = pr.bankedKeys || {}
  ok('bankedKeys 收录命令名 / data / label（去 emoji）',
    !!K['mod::群日程'] && !!K['mod::📅 群日程'], K)
  ok('bankedKeys 收录别名（按钮 data=别名 也能命中剔除）', !!K['mod::群日历'], K)
  ok('bankedKeys 收录纯键盘钮条目（kind=btn 无命令行）',
    !!F.pruneBanked(chain, [{ module: 'mod', name: '查看日程', label: '查看日程', kind: 'btn' }], {}).bankedKeys['mod::查看日程'])
  ok('bankedKeys 与命令剔除同源（被剔命令才有键）',
    !F.pruneBanked(withAlias, [], {}).bankedKeys['mod::群日程'])
  ok('loadCatalog 在进入视图前调用 pruneBanked 并把 bankedKeys 存入 data',
    has(TSX, 'const pruned = pruneBanked(mods, nodeBank, treeParents)') &&
    has(TSX, 'mods = pruned.mods') && has(TSX, 'bankedKeys') &&
    has(TSX, 'total = countCmds(mods)'))
  ok('buildMenuView 四参接线（键盘投影拿到 bankedKeys）',
    has(TSX, 'function buildMenuView(mods: any[], search: string, expanded: any, bankedKeys?: any)') &&
    (TSX.match(/buildMenuView\((this\.data\.modules|d\.modules)[^)]*bankedKeys/g) || []).length >= 4)
}

// ───────────────────────── F. 单向拖曳真跑 ─────────────────────────
async function runF() {
  section('F. 单向拖曳真跑（策略 + 四入口 + 范围隔离）')
  const P = loadDropPolicy(TSX)
  ok('提取单向策略纯函数并可执行', !!P)
  if (P) {
    ok('库内卡片 → 菜单：block', P('node-bank') === 'block', P('node-bank'))
    ok('菜单按钮 → 模板库：allow（tree / active-mod）',
      P('tree') === 'allow' && P('active-mod') === 'allow', [P('tree'), P('active-mod')])
    ok('一级模板库 / 其它拖拽：unrelated（范围外零干预）',
      P('bank') === 'unrelated' && P('') === 'unrelated' && P('module') === 'unrelated',
      [P('bank'), P(''), P('module')])
  }
  ok('四入口统一走策略且前端零反向通道', oneWayWiring(TSX))

  // 真跑 ①：节点模板库卡片的 dragstart 被阻止，不产生 node-bank 拖拽态
  {
    const m = loadCtxMethod(TSX, 'nodeBankDragStart')
    ok('提取 nodeBankDragStart 并可执行', !!m)
    if (m) {
      let prevented = false
      const dt = {}
      const st = { data: { dragKind: 'bank' }, setData(o) { Object.assign(this.data, o) } }
      await m.call(st, { preventDefault() { prevented = true }, dataTransfer: dt })
      ok('dragstart：preventDefault 生效且 effectAllowed=none', prevented && dt.effectAllowed === 'none', dt)
      ok('dragstart：不写入 node-bank 拖拽态（反向从源头不成立）', st.data.dragKind !== 'node-bank', st.data)
    }
  }
  // 真跑 ②：反向 drop 落到菜单卡片上被拦截，不激活、不发 action、零数据改动
  {
    const m = loadCtxMethod(TSX, 'dropTile')
    ok('提取 dropTile 并可执行', !!m)
    if (m) {
      const st = {
        data: { dragKind: 'node-bank', dragBankId: 'b1', dragPathKey: '', dragId: '' },
        setData(o) { Object.assign(this.data, o) },
        resetDrag() { this._reset = true; this.data.dragKind = '' },
        showResult(t, ty, lines) { this._msg = { t, ty, lines } },
        activateNode() { this._activated = true }
      }
      await m.call(st, { preventDefault() {}, currentTarget: { dataset: { pathkey: 'x' } } })
      ok('反向 drop：未调用 activateNode（零恢复 / 零替换）', !st._activated)
      ok('反向 drop：清理拖拽态并给出明确提示',
        !!st._reset && st.data.dragKind === '' && !!st._msg && st._msg.ty === 'error', st._msg)
    }
  }
  // 真跑 ③：库内卡片落回模板库容器无动作
  {
    const m = loadCtxMethod(TSX, 'dropOnNodeBank')
    ok('提取 dropOnNodeBank 并可执行', !!m)
    if (m) {
      const st = {
        data: { dragKind: 'node-bank' }, resetDrag() { this._reset = true },
        bankActiveNode() { this._banked = true }
      }
      await m.call(st, { preventDefault() {} })
      ok('库内卡片拖回库容器：无收入动作、仅清理状态', !!st._reset && !st._banked)
    }
  }
  // 真跑 ④：一级模板库拖回一级网格仍激活（限制未外溢到一级模板库）
  {
    const m = loadCtxMethod(TSX, 'dropOnActive')
    ok('提取 dropOnActive 并可执行', !!m)
    if (m) {
      const st = {
        data: { dragKind: 'bank', dragBankId: 'tpl_1' },
        resetDrag() { this._reset = true }, activateTemplate(id) { this._act = id }
      }
      await m.call(st, { preventDefault() {} })
      ok('一级模板库拖回网格仍激活（范围外零影响）', st._act === 'tpl_1', st._act)
    }
  }
  // 真跑 ⑤：菜单按钮 → 模板库仍被判 allow（正向未被误拦）
  {
    const P2 = loadDropPolicy(TSX)
    ok('正向拖入（tree / active-mod）仍判 allow', !!P2 && P2('tree') === 'allow' && P2('active-mod') === 'allow')
  }
  // 真跑 ⑥：菜单按钮拖入库 → 图标/显示名随 payload 一起提交（2026-11-18 图标丢失）
  {
    const node = { pathKey: 'p1', moduleId: 'menu_garden', kind: 'button', icon: '🔐', label: '🔐 账号绑定', tile: { name: '绑定' } }
    const extra = {
      buildMenuView: () => ({ nodes: [node] }),
      findMenuNodeByPathKey: (arr, pk) => (pk === 'p1' ? node : null),
      findMenuNode: () => null,
      labelOf: (s) => String(s || '').replace(/^[^\u4e00-\u9fa5A-Za-z0-9]+/, '').trim(),
      groupNameOf: () => ''
    }
    const m = loadCtxMethod(TSX, 'dropOnNodeBank', extra)
    ok('提取带图标接线的 dropOnNodeBank 并可执行', !!m)
    if (m) {
      const calls = []
      const st = {
        data: { dragKind: 'tree', dragPathKey: 'p1', dragId: '' },
        setData(o) { Object.assign(this.data, o) },
        resetDrag() { this.data.dragKind = '' },
        bankActiveNode(...args) { calls.push(args) }
      }
      await m.call(st, { preventDefault() {} })
      ok('拖入模板库携带图标与显示名（图标不丢）',
        calls.length === 1 && calls[0][2] === '🔐' && calls[0][3] === '账号绑定', calls)
    }
  }
}

// ───────────────────────── D. 变异翻红 ─────────────────────────
async function runD(user) {
  section('D. 变异翻红')
  // M1：收入不写行打标（banked/enabled 不落行）→ 行仍启用 → QQ 键盘不移除（同步断链）
  {
    const mutated = replaceOnce(CMDS_JS,
      "{ $set: { banked: true, enabled: false, _updateTime: new Date() } }",
      "{ $set: { banked: false, enabled: true, _updateTime: new Date() } }",
      'M1 收入不写行打标')
    const store = makeStore()
    const { handlers } = loadCmds(mutated)
    const coll = store.col
    const call = async (action, payload) => handlers[action]({ payload, user, coll })
    await coll('custom_commands').insertOne(Object.assign({}, SCOPE, {
      id: 'c_leak', module: M, name: '浇水提醒', label: '浇水提醒', data: '浇水提醒', parent: '', enabled: true, banked: false
    }))
    const bk = await call('command/node_bank', { module: M, name: '浇水提醒' })
    const row = store.data['custom_commands'].find(c => c.name === '浇水提醒')
    const kb = submenu.project(submenu.toOfficial([btn('浇水提醒')]), null, store.data['custom_commands'], { children: [] })
    const stillOnKb = bk && bk.ok && row && row.enabled !== false && flatDatas(kb).indexOf('浇水提醒') >= 0
    ok('M1 变异后 banked 行仍留在 QQ 键盘（翻红）', stillOnKb, row && { en: row.enabled, kb: flatDatas(kb) })
    mutations++
  }
  // M2：恢复不写 parents 映射 → 层级丢失（QQ 子键盘不再出现）
  {
    const mutated = replaceOnce(CMDS_JS,
      "tree.parents[mod + '::' + nm] = entry.parentKey",
      "/* mutated: skip parents */",
      'M2 恢复不写 parents')
    const store = makeStore()
    const { handlers } = loadCmds(mutated)
    const coll = store.col
    const call = async (action, payload) => handlers[action]({ payload, user, coll })
    await coll('custom_commands').insertOne(Object.assign({}, SCOPE, {
      id: 'c_p1', module: M, name: '浇水提醒', label: '浇水提醒', data: '浇水提醒', parent: '', enabled: true, banked: false
    }))
    await coll('custom_commands').insertOne(Object.assign({}, SCOPE, {
      id: 'c_p2', module: M, name: '提醒设置', label: '提醒设置', data: '提醒设置', parent: '浇水提醒', enabled: true, banked: false
    }))
    const bk = await call('command/node_bank', { module: M, name: '提醒设置' })
    await call('command/node_activate', { bankId: bk.data.entry.bankId })
    const tr = store.data['bot_config'].find(d => d.type === 'command_tree_override')
    const broken = !(tr && tr.parents['menu_community::提醒设置'] === '浇水提醒')
    ok('M2 变异后恢复不回写层级映射（翻红）', broken, tr && tr.parents)
    mutations++
  }
  // ── 本轮新增：层级页面归位的 4 个源码变异（真跑翻红）──
  // M3：一级页面门控失效 → depth=0 本应返回 0（不显示），变异后返回 1
  {
    const mutated = replaceOnce(TSX, 'if (d < 1) return 0', 'if (d < 0) return 0', 'M3 一级页面门控')
    const H = loadBankHelpers(mutated)
    ok('M3 变异后一级页面也拿到节点模板库（翻红）', !!H && H.bankLevelOfDepth(0) !== 0, H && H.bankLevelOfDepth(0))
    mutations++
  }
  // M4：层级映射退化成常量 → 三级页面本应拿 3 级库，变异后拿 2 级
  {
    const mutated = replaceOnce(TSX, 'return Math.min(d + 1, 4)', 'return 2', 'M4 层级映射')
    const H = loadBankHelpers(mutated)
    ok('M4 变异后三级页面映射到 2 级（翻红）', !!H && H.bankLevelOfDepth(2) !== 3, H && H.bankLevelOfDepth(2))
    mutations++
  }
  // M5：过滤失效 → 三级页面混入 2/4 级卡片
  {
    const mutated = replaceOnce(TSX, 'if (Number(b.level) !== level) return false', 'if (false) return false', 'M5 层级过滤')
    const H = loadBankHelpers(mutated)
    const bank = [{ level: 2, id: 'a' }, { level: 3, id: 'b' }, { level: 4, id: 'c' }]
    ok('M5 变异后三级页面混入其它层级（翻红）',
      !!H && H.bankItemsOfLevel(bank, 3).length !== 1, H && H.bankItemsOfLevel(bank, 3).length)
    mutations++
  }
  // M6：渲染条件改回一级页面 → 结构契约翻红
  {
    const mutated = replaceOnce(TSX, '{!atRoot && (() => {', '{atRoot && (() => {', 'M6 渲染位置')
    ok('M6 变异后节点模板库回到一级页面（翻红）', !childPageWiring(mutated))
    mutations++
  }
  // M7：loadCatalog 不再调用 pruneBanked → 入库按钮被种子补回后无人剔除（真跑翻红）
  {
    const mutated = replaceOnce(TSX, 'const pruned = pruneBanked(mods, nodeBank, treeParents)', 'const pruned = { mods, bankedKeys: {} }', 'M7 前端剔除调用')
    ok('M7 变异后 loadCatalog 不再剔除（翻红）', !has(mutated, 'pruneBanked(mods, nodeBank, treeParents)'))
    const F = loadFrontFns(mutated)
    const seed = F.cloneSeed()
    const m = seed.find(x => (x.commands || []).length > 3)
    const cmd = m.commands[0]
    const backend = seed.map(x => ({ ...x, commands: x.commands.filter(c => !(x.id === m.id && c.name === cmd.name)) }))
    ok('M7 变异后入库按钮仍在目录（真跑翻红）',
      !!F && F.mergeCatalog(seed, backend).find(x => x.id === m.id).commands.some(c => c.name === cmd.name))
    mutations++
  }
  // M8：命中已入库名时不剔除 → 二级按钮留在上方
  {
    const mutated = replaceOnce(TSX, 'if (names[cur]) return true', 'if (names[cur]) return false', 'M8 入库命中判定')
    const F = loadFrontFns(mutated)
    const mods = [{ id: 'mod', commands: [{ name: 'A' }, { name: 'B' }] }]
    const out = F ? F.pruneBanked(mods, [{ module: 'mod', name: 'A', level: 2, kind: 'custom' }], {}) : null
    ok('M8 变异后入库按钮仍在目录（翻红）', !!out && out.mods[0].commands.some(c => c.name === 'A'))
    mutations++
  }
  // M9：父链不回溯 → 三级 / 四级后代漏网（用户报的第二个问题）
  {
    const mutated = replaceOnce(TSX, "cur = String(parents[mod + '::' + cur] || parentByName[cur] || '')", "cur = ''", 'M9 父链回溯')
    const F = loadFrontFns(mutated)
    const chain = [{ id: 'mod', commands: [{ name: 'A', parent: '' }, { name: 'B', parent: 'A' }, { name: 'C', parent: 'B' }] }]
    const out = F ? F.pruneBanked(chain, [{ module: 'mod', name: 'A', level: 2, kind: 'custom' }], {}) : null
    ok('M9 变异后三级后代漏网（翻红）', !!out && out.mods[0].commands.some(c => c.name === 'B'))
    mutations++
  }
  // M9b：bankedKeys 不收录别名 → 按钮 data=别名的入库命令仍在键盘投影里
  {
    const mutated = replaceOnce(TSX, "for (const a of (c.aliases || [])) addKey(mod, a)", '/* mutated: no alias keys */', 'M9b 别名键收录')
    const F = loadFrontFns(mutated)
    const mods = [{ id: 'mod', commands: [{ name: '群日程', aliases: ['群日历'] }] }]
    const out = F ? F.pruneBanked(mods, [{ module: 'mod', name: '群日程', kind: 'builtin' }], {}) : null
    ok('M9b 变异后别名键缺失（翻红）', !!out && !out.bankedKeys['mod::群日历'], out && out.bankedKeys)
    mutations++
  }
  // ── 本轮新增：单向拖曳 4 个变异 ──
  // M10：策略不再拦截 node-bank → 库内卡片可拖回菜单（策略真跑翻红）
  {
    const mutated = replaceOnce(TSX, "if (k === 'node-bank') return 'block'",
      "if (k === 'node-bank') return 'unrelated'", 'M10 策略拦截')
    const P = loadDropPolicy(mutated)
    ok('M10 变异后库内卡片可拖回菜单（真跑翻红）', !!P && P('node-bank') !== 'block', P && P('node-bank'))
    mutations++
  }
  // M11：dropTile 的拦截分支被摘掉 → 四入口接线契约翻红
  {
    const mutated = replaceOnce(TSX, "if (nodeBankDropPolicy(String(this.data.dragKind || '')) === 'block') {",
      'if (false) {', 'M11 dropTile 拦截')
    ok('M11 变异后反向 drop 不再走策略（翻红）', !oneWayWiring(mutated))
    mutations++
  }
  // M12：节点模板库卡片重新可拖出 → 接线契约翻红
  {
    const mutated = replaceOnce(TSX, 'className="l1-tile bank-tile" draggable={false}',
      'className="l1-tile bank-tile" draggable={true}', 'M12 库卡片可拖出')
    ok('M12 变异后库卡片又可拖出（翻红）', !oneWayWiring(mutated))
    mutations++
  }
  // M13：后端双防线（拒绝行 + 核心传 null）同时失效 → 反向替换重新生效（真跑翻红）
  {
    let mutated = replaceOnce(CMDS_JS,
      "if (payload.replaceOf) return fail('模板库按钮不支持拖回菜单替换；如需恢复请点击模板库卡片')",
      '/* mutated: reverse replace allowed */', 'M13a 后端拒绝行')
    mutated = replaceOnce(mutated, 'restoreNodeCore(coll, user, tree, entry, null)',
      'restoreNodeCore(coll, user, tree, entry, payload.replaceOf)', 'M13b 核心传参')
    const store2 = makeStore()
    const h2 = loadCmds(mutated).handlers
    const coll2 = store2.col
    const call2 = async (action, payload) => h2[action]({ payload, user, coll: coll2 })
    for (const nm of ['浇水提醒', '签到打卡']) {
      await coll2('custom_commands').insertOne(Object.assign({}, SCOPE, {
        id: 'c_m13_' + nm, module: M, name: nm, label: nm, data: nm, parent: '', enabled: true, banked: false
      }))
    }
    const bk = await call2('command/node_bank', { module: M, name: '浇水提醒' })
    const act = await call2('command/node_activate', { bankId: bk.data.entry.bankId, replaceOf: { module: M, name: '签到打卡' } })
    const rowR = store2.data['custom_commands'].find(c => c.name === '签到打卡')
    ok('M13 变异后反向替换又生效（真跑翻红）',
      !!(bk && bk.ok && act && act.ok && rowR && rowR.banked === true && rowR.enabled === false),
      { bk, act, rowR })
    mutations++
  }
  // M14：收入时不保存图标 → 库卡片图标丢失（真跑翻红）
  {
    const mutated = replaceOnce(CMDS_JS,
      "label = String(info.label || row.label || row.name || nm)\n      icon = String(info.icon || iconOfName(label) || '🔘')",
      "label = String(info.label || row.label || row.name || nm)\n      icon = ''", 'M14 图标入库')
    const store2 = makeStore()
    const h2 = loadCmds(mutated).handlers
    const coll2 = store2.col
    const call2 = async (action, payload) => h2[action]({ payload, user, coll: coll2 })
    await coll2('custom_commands').insertOne(Object.assign({}, SCOPE, {
      id: 'c_m14', module: M, name: '图标变异', label: '图标变异', data: '图标变异',
      parent: '', enabled: true, banked: false
    }))
    const bk = await call2('command/node_bank', { module: M, name: '图标变异', icon: '🔐' })
    ok('M14 变异后图标未入库（翻红）', !!(bk && bk.ok && bk.data.entry.icon !== '🔐'), bk && bk.data.entry)
    mutations++
  }
  // M15：前端库卡片仍写死图标 → 契约翻红
  {
    const mutated = replaceOnce(TSX,
      "{b.icon || (b.kind === 'moduleChild' ? (b.moduleIcon || '🧩') : '🔘')}",
      "{b.kind === 'moduleChild' ? (b.moduleIcon || '🧩') : '🔘'}", 'M15 库卡片图标渲染')
    ok('M15 变异后库卡片不按条目图标渲染（翻红）',
      !has(mutated, "{b.icon || (b.kind === 'moduleChild' ? (b.moduleIcon || '🧩') : '🔘')}"))
    mutations++
  }
  // M16：纯键盘钮通道被摘掉 → 三级按钮「拖曳不动」回归（真跑翻红）
  {
    const mutated = replaceOnce(CMDS_JS,
      "const btnHit = await findKeyboardButtonOwner(coll, s, mod, nm, info.label)\n        if (!btnHit) return null",
      "return null", 'M16 纯键盘钮通道')
    const store2 = makeStore()
    const h2 = loadCmds(mutated).handlers
    const call2 = async (action, payload) => h2[action]({ payload, user: { uid: 'u1', botAppId: 'bot1' }, coll: store2.col })
    await store2.col('custom_commands').insertOne(Object.assign({}, SCOPE, {
      id: 'c_m16h', module: 'menu_group_tools', name: '自制卡', label: '自制卡',
      level: 2, parent: '', enabled: true, banked: false,
      keyboard: { content: { rows: [{ buttons: [{ render_data: { label: '🎨 自定义钮' }, action: { type: 2, data: '自定义钮' } }] }] } }
    }))
    const bk = await call2('command/node_bank', { module: 'menu_group_tools', name: '自定义钮' })
    ok('M16 变异后三级纯键盘钮拖曳不动（404，翻红）', !!(bk && !bk.ok), bk)
    mutations++
  }
  // M17：内置键盘真源（COMMAND_DEFS）搜索被摘掉 → 只有 custom 行可命中，内置持有者漏网（真跑翻红）
  {
    const mutated = replaceOnce(CMDS_JS,
      'for (const d of COMMAND_DEFS) {',
      'for (const d of []) {', 'M17 内置键盘搜索')
    const store2 = makeStore()
    const h2 = loadCmds(mutated).handlers
    const call2 = async (action, payload) => h2[action]({ payload, user: { uid: 'u1', botAppId: 'bot1' }, coll: store2.col })
    const bk = await call2('command/node_bank', { module: 'menu_garden', name: '/病虫害历史' })
    ok('M17 变异后内置键盘持有者漏网（翻红）', !!(bk && !bk.ok), bk)
    mutations++
  }
}

// ───────────────────────── main ─────────────────────────
;(async () => {
  const store = makeStore()
  const { handlers } = loadCmds(CMDS_JS)
  const user = { uid: 'u1', botAppId: 'bot1' }
  const coll = store.col
  const call = async (action, payload) => handlers[action]({ payload, user, coll })
  const ctx = await runA(store, handlers, user, coll, call)
  store._bi = { bMod: ctx.bMod, bCmd: ctx.bCmd }
  await runA2(store, handlers, user, coll, call)
  await runA3(store, handlers, user, coll, call)
  await runA4(store, handlers, user, coll, call)
  await runB(store, user)
  runC()
  runE()
  await runF()
  await runD(user)
  console.log('\n──────────────────────────────')
  console.log('passed=' + pass + '  failed=' + fail + '  mutations=' + mutations)
  if (fail > 0) { console.log('FAILED: ' + bad.join(' | ')); process.exit(1) }
  process.exit(0)
})().catch(e => { console.error('GUARD CRASH:', e && e.message); console.error(e && e.stack); process.exit(1) })
