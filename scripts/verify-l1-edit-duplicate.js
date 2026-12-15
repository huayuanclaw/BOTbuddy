'use strict'
/**
 * 一级命令编辑后菜单视图多出按钮（2026-11-19 用户截图事故）回归守卫
 * ─────────────────────────────────────────────────────────────────────
 * 场景：新增一级口令「趋吉避凶」→ 把 5 个一级模块拖到它下面 → 编辑该一级
 * 命令（从菜单生成键盘并保存）→ 菜单视图里多出一颗同名按钮 / 子模块按钮双份。
 *
 * 根因：① command/add、command/update 都不写 level，自建入口命令缺省 level=2，
 *       旧 kbEntry 判据 Number(level||2)<=1 认不出它 ⇒ 入口命令被当普通二级按钮渲染；
 *       ② 入口键盘里已有拖进来的子模块钮，moduleParents 嵌套又挂一份 ⇒ 视图双份。
 *
 * 校验：A 源码契约 / B 纯函数真跑 + 变异翻红 / C 真库隔离端到端（拖拽→编辑→列表→视图）
 * 运行：node scripts/verify-l1-edit-duplicate.js
 */
const fs = require('fs')
const path = require('path')
const ROOT = path.join(__dirname, '..')
const TSX = fs.readFileSync(path.join(ROOT, 'desktop/src/pages/commands/Commands.page.tsx'), 'utf8').replace(/\r\n/g, '\n')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')
const esbuild = require(path.join(ROOT, 'desktop/node_modules/esbuild'))

let pass = 0, fail = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  [ok] ' + name) }
  else { fail++; bad.push(name); console.log('  [FAIL] ' + name + (detail === undefined ? '' : '  -> ' + String(JSON.stringify(detail)).slice(0, 500))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }
function replaceOnce(src, from, to, label) {
  const i = src.indexOf(from)
  if (i < 0) throw new Error('变异锚点未找到: ' + label)
  if (src.indexOf(from, i + 1) >= 0) throw new Error('变异锚点不唯一: ' + label)
  return src.slice(0, i) + to + src.slice(i + from.length)
}
function grab(src, name) {
  const i = src.indexOf('function ' + name + '(')
  if (i < 0) throw new Error('函数未找到: ' + name)
  let d = 0, st = false, j = i
  for (; j < src.length; j++) {
    if (src[j] === '{') { d++; st = true }
    else if (src[j] === '}') { d--; if (st && d === 0) { j++; break } }
  }
  return src.slice(i, j)
}
const NAMES = [
  'labelOf', 'plainTitle', 'iconOf', 'isMenuButton', 'isSysCmd', 'tileOf', 'parentOf', 'matchKeyOf',
  'buildMenuView', 'buildModuleNode', 'buildChildren', 'keyboardRowsOf', 'keyboardButtonsOf',
  'isNavKeyboardButton', 'isPageNavButton', 'matchesCmdName', 'pageChainButtons',
  'isOverviewKeyboardEntry', 'isModuleEntryCommand', 'resolveCmdHit', 'buildKeyboardChildren',
  'isBankedButton', 'findMenuNode', 'findMenuNodeByPathKey', 'menuChildrenAsKeyboardButtons'
]
function loadFns(src) {
  let code = 'const MENU_MAX_DEPTH = 24; const KB_DEEP_MAX = 2; const MENU_KB_MAX = 15; const MENU_GRID_COLS = 2;\n' +
    'function kbStat(kb:any){if(!kb)return{rows:0,buttons:0};const rows=(kb.content&&kb.content.rows)||kb.rows||(Array.isArray(kb)?kb:[])||[];' +
    'let b=0;for(const r of rows)b+=((r&&r.buttons)||(Array.isArray(r)?r:[])||[]).length;return{rows:rows.length,buttons:b};}\n' +
    NAMES.map(n => grab(src, n)).join('\n') + '\nreturn {' + NAMES.join(',') + '}'
  const js = esbuild.transformSync(code, { loader: 'ts', format: 'cjs' }).code
  return new Function(js)()
}
const F = loadFns(TSX)

function keyboard(rows) {
  return { content: { rows: rows.map(r => ({ buttons: r.map((b, i) => ({
    id: 'btn_' + i, render_data: { label: b[0] }, action: { data: b[1], type: 2, enter: true }
  })) })) } }
}
function fixture() {
  const kids = [
    { id: 'menu_constellation', name: '星座助手', data: '星座助手' },
    { id: 'menu_dream', name: '🔮 周公解梦', data: '周公解梦' },
    { id: 'menu_lunar', name: '📅 黄历查询', data: '黄历查询' },
    { id: 'menu_number', name: '🔢 号码吉凶', data: '号码吉凶' },
    { id: 'menu_zodiac', name: '生肖运馆', data: '生肖运馆' }
  ]
  const mods = [{ id: '趋吉避凶', name: '趋吉避凶', cmdName: '趋吉避凶', icon: '🐲', enabled: true, userModule: true,
    commands: [{ id: 'cmd_l1', name: '趋吉避凶', parent: '', builtin: false, enabled: true, reply: '',
      // 拖拽后再「从菜单生成」保存的键盘：5 颗都是子模块入口
      keyboard: keyboard([kids.slice(0, 3).map(k => [k.name, k.data]), kids.slice(3).map(k => [k.name, k.data])]) }] }]
  for (const k of kids) mods.push({ id: k.id, name: k.name, enabled: true, parent: '趋吉避凶',
    commands: [{ id: 'cmd_' + k.id, name: k.data, label: k.name, level: 1, builtin: false, enabled: true,
      keyboard: keyboard([[['🔮 下级钮', '下级钮']]]) }] })
  return { mods, kids }
}
function labels(nodes) { return (nodes || []).map(n => String(n.label || '')) }

section('A. 源码契约')
ok('A1 模块入口命令判据函数已定义并挂进 kbEntry',
  /function isModuleEntryCommand\(c: any, m: any\): boolean/.test(TSX) &&
  /isModuleEntryCommand\(c, m\) \|\|/.test(TSX))
ok('A2 一级模块嵌套改为按 data/label 去重就地替换（不再裸 concat）',
  /const dup = kids\.findIndex/.test(TSX) && /if \(dup >= 0\) kids\[dup\] = n/.test(TSX) &&
  !/parent\.children = \(parent\.children \|\| \[\]\)\.concat\(n\)/.test(TSX))
ok('A3 从菜单生成时跳过模块入口自己（selfKeys）',
  /const selfKeys = tgtMod/.test(TSX) &&
  /selfKeys\.some\(\(k: string\) => k === nk \|\| k === dk\)/.test(TSX) &&
  /buildBtns\(target\.children \|\| \[\], target\)/.test(TSX))
ok('A4 编辑仍按 id 走 command/update，不另建同名命令',
  /else \{ payload\.id = this\.data\.editingId; action = 'command\/update' \}/.test(TSX))

section('B. 纯函数真跑：拖拽 + 编辑后视图')
{
  const { mods, kids } = fixture()
  const v = F.buildMenuView(mods, '', {}, {})
  const parent = v.nodes.find(n => n.moduleId === '趋吉避凶')
  ok('B1 父模块在根级', !!parent && v.nodes.filter(n => n.moduleId === '趋吉避凶').length === 1)
  const ch = (parent && parent.children) || []
  ok('B2 子模块恰好 5 颗，每颗只出现一次', ch.length === 5 && kids.every(k => ch.filter(n => n.moduleId === k.id).length === 1), labels(ch))
  ok('B3 入口命令自己不再当子按钮（无同名多余按钮）', !ch.some(n => n.kind === 'button' && n.label === '趋吉避凶'), labels(ch))
  ok('B4 子模块保留自身下钻子树（未被键盘投影节点顶替）',
    ch.every(n => n.kind === 'module' && (n.children || []).some(c => c.label === '🔮 下级钮')),
    ch.map(n => ({ label: n.label, kids: labels(n.children) })))
  ok('B5 视图层级与拖拽后的 moduleParents 一致（pathKey 前缀）',
    ch.every(n => n.pathKey === '趋吉避凶 > ' + n.moduleId), ch.map(n => n.pathKey))

  // 从菜单生成：定位到父模块根 → 不应把入口命令自己写进键盘
  const gen = F.menuChildrenAsKeyboardButtons(mods, { pathKey: '趋吉避凶' }) || []
  ok('B6 从菜单生成不含入口命令自己', !gen.some(b => b.data === '趋吉避凶'), gen)
  ok('B7 从菜单生成仍含 5 颗子模块', gen.length === 5 && kids.every(k => gen.some(b => b.data === k.data)), gen)
  // 入口命令无键盘时走 parent 建树分支，模块根下会带一颗同名入口钮；生成时同样要跳过。
  const noKb = fixture().mods
  noKb[0].commands[0].keyboard = null
  const genNoKb = F.menuChildrenAsKeyboardButtons(noKb, { pathKey: '趋吉避凶' }) || []
  ok('B8 无键盘入口的同名钮也不写进生成键盘', !genNoKb.some(b => b.data === '趋吉避凶'), genNoKb)
}
section('B-mut. 变异翻红')
{
  // M1 去模块入口认领 → 同名按钮复发
  const m1 = loadFns(replaceOnce(TSX, 'isModuleEntryCommand(c, m) ||', 'false ||', 'M1'))
  const p1 = m1.buildMenuView(fixture().mods, '', {}, {}).nodes.find(n => n.moduleId === '趋吉避凶')
  ok('M1 去入口认领 → 菜单多出同名按钮（翻红）',
    (p1.children || []).some(n => n.kind === 'button' && n.label === '趋吉避凶'), labels(p1.children))

  // M2 去去重：还原裸 concat → 键盘投影与嵌套各出一份
  const dedupBlock = TSX.slice(TSX.indexOf('    const kids = parent.children || []'), TSX.indexOf('    parent.hasChildren = true'))
  const m2src = replaceOnce(TSX, dedupBlock, '    const kids = parent.children || []\n    kids.push(n)\n', 'M2')
  const m2 = loadFns(m2src)
  const p2 = m2.buildMenuView(fixture().mods, '', {}, {}).nodes.find(n => n.moduleId === '趋吉避凶')
  const dupCount = (p2.children || []).filter(n => F.labelOf(n.label) === '周公解梦').length
  ok('M2 去掉子模块去重 → 同一子模块出现两份（翻红）', dupCount === 2, { dupCount, labels: labels(p2.children) })

  // M3 去 selfKeys 过滤 → 从菜单生成把入口命令写进键盘
  const m3 = loadFns(replaceOnce(TSX, 'selfKeys.some((k: string) => k === nk || k === dk)', 'false', 'M3'))
  const noKb3 = fixture().mods
  noKb3[0].commands[0].keyboard = null
  const gen3 = m3.menuChildrenAsKeyboardButtons(noKb3, { pathKey: '趋吉避凶' }) || []
  ok('M3 去 selfKeys → 生成键盘含同名按钮（翻红）', gen3.some(b => b.data === '趋吉避凶'), gen3)
}

section('C. 真库隔离端到端：拖拽 → 编辑 → 列表 → 视图')
const { connect, collection } = require(path.join(ROOT, 'server/src/db.js'))
const ACTIONS = require(path.join(ROOT, 'server/src/actions'))
const OWNER = '__L1DUP_GUARD__', BOT = '__L1DUP_BOT__'
const user = { uid: OWNER, botAppId: BOT }
const call = (a, p) => ACTIONS.dispatch(a, { user, payload: p || {}, coll: collection })
;(async () => {
  await connect()
  try {
    for (const n of ['bot_modules', 'custom_commands', 'bot_config']) await collection(n).deleteMany({ ownerUserId: OWNER })
    const add = await call('command/module_add', { id: 'l1_parent', name: '🧿 父一级', icon: '🧿' })
    ok('C1 父一级模块创建', add.ok, add.message)
    const kidIds = ['l1_k1', 'l1_k2', 'l1_k3']
    for (const id of kidIds) {
      const r = await call('command/module_add', { id, name: '子一级 ' + id, icon: '📁' })
      ok('C2 子一级创建 ' + id, r.ok, r.message)
    }
    // 拖拽：把三个一级模块挂到父模块下（真写 moduleParents + children）
    for (const id of kidIds) {
      const mv = await call('command/move', { kind: 'module', module: id, parentModule: 'l1_parent', label: '父一级', data: 'l1_parent', parentCmd: 'l1_parent' })
      ok('C3 拖拽 ' + id + ' 到父模块下', mv.ok, mv.message)
    }
    // 编辑一级命令：沿用「从菜单生成」的产物（5 钮中含子模块），先 add 再 update
    const kb = keyboard([[['子一级 l1_k1', 'l1_k1'], ['子一级 l1_k2', 'l1_k2'], ['子一级 l1_k3', 'l1_k3']]])
    const added = await call('command/add', { name: '父一级', module: 'l1_parent', parent: '', reply: '', keyboard: kb, enabled: true })
    ok('C4 一级命令创建（只一条）', added.ok, added.message)
    const listed = await call('command/list', {})
    const row = ((listed.data && listed.data.modules) || []).find(m => m.id === 'l1_parent')
    const entry = row && (row.commands || []).find(c => c.name === '父一级')
    ok('C5 一级命令无 level 字段（自建缺省，复现根因前提）', !!entry && entry.level === undefined, entry && JSON.stringify(entry))
    const edited = await call('command/update', { id: entry && entry.id, name: '父一级', module: 'l1_parent', parent: '', reply: '', keyboard: kb, enabled: true })
    ok('C6 编辑保存（按 id 原地更新）', edited.ok, edited.message)

    const after = await call('command/list', {})
    const mods = (after.data && after.data.modules) || []
    const ccAll = await collection('custom_commands').find({ ownerUserId: OWNER, botAppId: BOT }).toArray()
    ok('C7 编辑只更新目标命令，未新建同名命令', ccAll.filter(c => c.name === '父一级').length === 1,
      ccAll.map(c => c.name))
    const tree = (after.data && after.data.tree) || {}
    ok('C8 拖拽层级未被编辑清掉', kidIds.every(id => tree.moduleParents && tree.moduleParents[id] === 'l1_parent'),
      tree.moduleParents)
    const v = F.buildMenuView(mods, '', {}, {})
    const p = v.nodes.find(n => n.moduleId === 'l1_parent')
    const ch = (p && p.children) || []
    ok('C9 真库视图：3 颗子模块各一次，无同名多余按钮', ch.length === 3 &&
      kidIds.every(id => ch.filter(n => n.moduleId === id).length === 1) &&
      !ch.some(n => n.kind === 'button' && n.label === '父一级'),
      ch.map(n => ({ kind: n.kind, label: n.label, id: n.moduleId })))
  } finally {
    for (const n of ['bot_modules', 'custom_commands', 'bot_config']) await collection(n).deleteMany({ ownerUserId: OWNER })
  }
  console.log('\n======== 结果：' + pass + ' PASS / ' + fail + ' FAIL ========')
  if (bad.length) { console.log('失败项：\n - ' + bad.join('\n - ')); process.exit(1) }
  process.exit(0)
})().catch(e => { console.log('ERR', e && e.stack || e); process.exit(1) })
