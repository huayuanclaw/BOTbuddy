'use strict'
// 命令库菜单视图「进入下一级后选中卡片操作」端到端守卫。
//
// 背景：旧版进入二级后，↑↓ 静默无后端调用、编辑/删除指向错误层级的卡片。
// 本守卫真实加载 CommandsPage spec（TypeScript → CommonJS + vm + React stub），
// 模拟「点击一级卡片下钻 → 在二级页选中卡片 → 点操作条按钮」，断言：
//   · 逐级跳转 / 层级关系不受影响；
//   · 选中身份用 pathKey 精确定位到当前层节点；
//   · ↑↓ 真的发起 command/reorder，且只交换两个相邻兄弟的槽位；
//   · 编辑 / 删除·隐藏 / ＋子按钮 都命中当前选中的那张卡片；
//   · 选中控件冒泡到卡片时不会误跳下一级。
//
// 用法：node desktop/scripts/verify-command-menu-ops.js
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ts = require(path.join(__dirname, '..', 'node_modules', 'typescript'))

const ROOT = path.join(__dirname, '..', '..')
const TSX_PATH = path.join(ROOT, 'desktop/src/pages/commands/Commands.page.tsx')
const SEED_PATH = path.join(ROOT, 'desktop/src/data/builtinCommands.json')
const TSX = fs.readFileSync(TSX_PATH, 'utf8')
const RAW = JSON.parse(fs.readFileSync(SEED_PATH, 'utf8'))

let pass = 0, fail = 0
function ok(cond, name, detail) {
  if (cond) { pass++; console.log('  [ok] ' + name) }
  else { fail++; console.log('  [FAIL] ' + name + (detail ? ' → ' + detail : '')) }
}
function has(s, t) { return String(s).indexOf(t) >= 0 }

const ReactStub = {
  createElement(type, props, ...children) {
    return { type, props: props || {}, children: children.flat(4).filter(x => x !== null && x !== undefined && x !== false && x !== true) }
  },
  Fragment: 'Fragment'
}
ReactStub.default = ReactStub

const calls = []
let captured = null
let loaded = 0

const js = ts.transpileModule(TSX, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2019,
    module: ts.ModuleKind.CommonJS,
    jsx: ts.JsxEmit.React,
    esModuleInterop: false
  }
}).outputText

const sandbox = {
  module: { exports: {} }, exports: {},
  console, Date, JSON, Math, Set, Map, Promise, RegExp,
  setTimeout: (fn) => { try { fn() } catch (_) {} },
  window: { confirm: () => true },
  require(id) {
    if (id === 'react') return ReactStub
    if (id === '@/wx/page-runtime') return { Page: (spec) => { captured = spec; return spec } }
    if (id === '@/lib/api') return {
      call: async () => ({ ok: true, data: {} }),
      callAuto: async (action, payload) => { calls.push({ action, payload }); return { ok: true, data: {} } }
    }
    if (id === '@/data/builtinCommands.json') return { default: RAW }
    if (id === './commands.css') return {}
    return {}
  }
}
sandbox.exports = sandbox.module.exports
try { vm.runInNewContext(js, sandbox, { filename: 'Commands.page.tsx' }) }
catch (e) { ok(false, '真实加载 CommandsPage spec（vm 真跑）', e.message) }

const spec = captured
ok(!!spec && typeof spec.render === 'function', '真实加载 CommandsPage spec（vm 真跑，非正则匹配）')
if (!spec || typeof spec.render !== 'function') {
  console.log('\n[verify-command-menu-ops] ' + pass + ' passed, ' + fail + ' failed')
  process.exit(1)
}

// 页面纯函数（ensureCmdIds / buildMenuView / findMenuNodeByPathKey）用于核对选中节点真值
const pureSrc = TSX.slice(TSX.indexOf('function kbStat'), TSX.indexOf('export const CommandsPage'))
const pureJs = ts.transpileModule(pureSrc + '\nmodule.exports={ensureCmdIds,buildMenuView,findMenuNodeByPathKey,drillNodes};', {
  compilerOptions: { target: ts.ScriptTarget.ES2019, module: ts.ModuleKind.CommonJS }
}).outputText
const pm = { exports: {} }
vm.runInNewContext(pureJs, { module: pm, exports: pm.exports, console, Map, Set, Date, JSON })
const P = pm.exports

// 构造页面实例：setData 同步可见（项目运行时契约）
function clone(v) { return JSON.parse(JSON.stringify(v)) }
const inst = Object.create(null)
for (const k in spec) if (typeof spec[k] === 'function') inst[k] = spec[k].bind(inst)
inst.data = clone(spec.data)
inst.data.modules = P.ensureCmdIds(clone(RAW))
inst.setData = function (patch) { for (const k in patch) inst.data[k] = patch[k] }
inst.loadCatalog = () => { loaded++ }
inst.showResult = () => {}
inst.parseKeyboard = () => []
inst.initDefaultKeyboard = () => []

function walk(node, out) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) { for (const n of node) walk(n, out); return }
  if (node.type !== undefined && node.props !== undefined) {
    out.push(node)
    if (node.children) for (const c of node.children) walk(c, out)
  }
}
function renderNodes() { const out = []; walk(spec.render(inst), out); return out }
// 末尾「＋ 增加按钮」占位卡复用 .l1-tile 样式，但不是真实按钮卡片，计数时必须排除。
function isCard(n) {
  const c = typeof n.props.className === 'string' ? n.props.className : ''
  return has(c, 'l1-tile') && !has(c, 'tile-add')
}
function isToolbar(n) { return typeof n.props.className === 'string' && has(n.props.className, 'menu-toolbar') }
function cards(nodes) { return nodes.filter(isCard) }
function toolbarButtons(nodes) {
  const tb = nodes.find(isToolbar)
  if (!tb) return []
  const out = []
  walk(tb, out)
  return out.filter(n => n.type === 'button')
}
function dsOf(n) {
  const p = n.props || {}
  const get = (k) => p[k] != null ? String(p[k]) : undefined
  return {
    id: get('data-id'), pathkey: get('data-pathkey'), haschildren: get('data-haschildren'),
    dir: get('data-dir'), parent: get('data-parent'), module: get('data-module'),
    name: get('data-name'), len: get('data-len'),
    groupkey: get('data-groupkey'), grouproot: get('data-grouproot'),
    mode: get('data-mode')
  }
}
function ev(ds, targetClass) {
  return {
    currentTarget: { dataset: ds },
    target: targetClass ? { className: targetClass } : undefined,
    stopPropagation() {}
  }
}
function findBtn(btns, text) { return btns.find(n => has(JSON.stringify(n.children || []), text)) }
function orderOf(moduleId) {
  const m = (inst.data.modules || []).find(x => String(x.id) === String(moduleId))
  return m ? (m.commands || []).map(c => String(c.id)) : []
}

;(async () => {
  // ① 一级页面
  let nodes = renderNodes()
  const c1 = cards(nodes)
  ok(c1.length === 15, '一级页渲染 15 张卡片（末尾增加卡不计入）', '实得 ' + c1.length)
  ok(!nodes.some(isToolbar), '未选中任何卡片时不显示操作条')
  const addRoot = nodes.find(n => typeof n.props.className === 'string' && has(n.props.className, 'tile-add'))
  ok(!!addRoot && has(JSON.stringify(addRoot.children || []), '新增一级口令'),
    '一级页排列末尾有「＋ 新增一级口令」入口')
  ok(c1.every(n => n.props.draggable === true && !!n.props.onDragStart && !!n.props.onDrop),
    '一级卡片可拖曳（文件夹式拖拽已接入）')
  // 环检测运行时核对：花园助手含自引用命令（parent === matchKeyOf(自己)），
  // 若环检测失效会递归出 24 层重复 id，正是本轮 bug 的复现场景。
  const tree0 = P.buildMenuView(inst.data.modules, '', {})
  function maxTreeDepth(ns, d) {
    let m = d
    for (const n of (ns || [])) if (n.children) m = Math.max(m, maxTreeDepth(n.children, d + 1))
    return m
  }
  ok(maxTreeDepth(tree0.nodes, 1) <= 8, '递归树无自引用爆炸（环检测生效，深度 ≤ 8）',
    'max=' + maxTreeDepth(tree0.nodes, 1))
  // 明确下钻「花园助手」：这是用户截图 / 诊断里出问题的模块，也含自引用命令。
  const drill = c1.find(n => dsOf(n).id === 'menu_garden') || c1.find(n => dsOf(n).haschildren === '1')
  ok(!!drill && dsOf(drill).id === 'menu_garden', '一级页包含「花园助手」模块（历史 bug 复现场景）')

  // ② 逐级跳转（原有行为不受影响）
  const drillDs = dsOf(drill)
  inst.onMenuTileClick(ev(drillDs))
  ok(inst.data.navPath.length === 1 && inst.data.navPath[0] === drillDs.pathkey,
    '点击含子按钮的一级卡片进入下一级「新页面」', JSON.stringify(inst.data.navPath))
  ok(inst.data.selectedId === '' && inst.data.selectedPathKey === '', '跳转时清空选中态（操作条不残留父级卡片）')
  nodes = renderNodes()
  const c2 = cards(nodes)
  ok(c2.length > 0, '二级页展示该模块的二级卡片网格', '卡片 ' + c2.length)
  ok(c2.length > 0 && c2.every(n => has(String(dsOf(n).pathkey || ''), drillDs.pathkey + ' > ')),
    '二级卡片的 pathKey 全部以一级 pathKey 为前缀（确实是下一层，不是同一层重绘）')
  ok(!nodes.some(isToolbar), '跳转后操作条不显示（未误选成父级卡片）')
  const addLevel = nodes.find(n => typeof n.props.className === 'string' && has(n.props.className, 'tile-add'))
  ok(!!addLevel && has(JSON.stringify(addLevel.children || []), '增加按钮') &&
    !!dsOf(addLevel).module && !!dsOf(addLevel).parent,
    '下钻页排列末尾有「＋ 增加按钮」并继承当前层级 module / parent')
  ok(!has(TSX, "{selNode.builtin ? '隐藏' : '删除'}") && !has(TSX, "{t.builtin ? '隐藏' : '删除'}"),
    '操作条「隐藏」已统一改为「删除」')

  // ③ 在二级页选中一张卡片。c2 的渲染顺序 == 同级兄弟组顺序，跳过组内首位，
  //    保证 ↑↓ 都有可交换对象（组内首位上移 / 末位下移按设计是合法 no-op）。
  const moduleId = String(inst.data.navPath[0]).split(' > ')[0]
  const baseOrder = orderOf(moduleId)
  const target = c2.slice(1).find(n => {
    const d = dsOf(n)
    return !!d.id && baseOrder.indexOf(d.id) >= 1 && !!d.pathkey
  }) || c2[0]
  const tds = dsOf(target)
  const inner = []
  walk(target, inner)
  const selBtn = inner.find(n => n.type === 'button' && has(n.props.className, 'tile-select'))
  ok(!!selBtn, '每张二级卡片都有独立的「选中」控件（tile-select）')
  const navLen = inst.data.navPath.length
  inst.selectMenuCard(ev(dsOf(selBtn)))
  ok(inst.data.selectedPathKey === tds.pathkey && inst.data.selectedId === tds.id,
    '选中写入 selectedPathKey / selectedId（当前层卡片唯一身份）')
  ok(inst.data.navPath.length === navLen, '选中操作不改变 navPath（只选中、不跳转）')
  nodes = renderNodes()
  ok(nodes.some(isToolbar), '选中二级卡片后顶部操作条出现')
  const exact = P.findMenuNodeByPathKey(P.buildMenuView(inst.data.modules, '', {}).nodes, tds.pathkey)
  ok(!!exact && String(exact.id) === tds.id, 'selectedPathKey 在全树中精确定位到当前层节点（不串层）')

  // ④ 冒泡防护：选中控件点击若冒泡到卡片主体，不得跳转
  inst.onMenuTileClick(ev(tds, 'tile-select'))
  ok(inst.data.navPath.length === navLen, '选中控件冒泡到卡片时不会误跳下一级')

  // ⑤ ↑↑ / ↓↓ 真跑：必须真的发起 command/reorder，且只交换两个相邻兄弟槽位
  let btns = toolbarButtons(nodes)
  const up = findBtn(btns, '上移')
  ok(!!up && !!dsOf(up).module && !!dsOf(up).id && !!dsOf(up).groupkey,
    '↑ 上移按钮携带 module / id / groupKey（分组元数据，非 pathKey 反推）', up ? JSON.stringify(dsOf(up)) : '按钮缺失')
  const upDs = up ? dsOf(up) : {}
  const ord0 = orderOf(upDs.module)
  const c0 = calls.length
  if (up && up.props.onClick) await up.props.onClick(ev(upDs))
  const upCalls = calls.slice(c0).filter(c => c.action === 'command/reorder')
  ok(upCalls.length === 1, '↑ 上移真的发起 command/reorder（旧实现 0 次静默失效）', '实得 ' + upCalls.length)
  if (upCalls.length === 1) {
    const ord1 = upCalls[0].payload.order
    ok(Array.isArray(ord1) && ord1.length === ord0.length, '提交的 order 是整模块全量顺序（长度不变）')
    const diff = ord0.map((x, i) => x === ord1[i] ? null : i).filter(i => i !== null)
    ok(diff.length === 2, '↑ 上移只交换两个相邻兄弟的槽位，其余命令相对位置不变', '差异位 ' + JSON.stringify(diff))
    ok(ord1.indexOf(tds.id) < ord0.indexOf(tds.id), '↑ 上移后目标按钮在全量顺序中前移',
      ord0.indexOf(tds.id) + ' → ' + ord1.indexOf(tds.id))
  }
  nodes = renderNodes()
  btns = toolbarButtons(nodes)
  const down = findBtn(btns, '下移')
  const c1n = calls.length
  if (down && down.props.onClick) await down.props.onClick(ev(dsOf(down)))
  const downCalls = calls.slice(c1n).filter(c => c.action === 'command/reorder')
  ok(downCalls.length === 1, '↓ 下移同样真的发起 command/reorder', '实得 ' + downCalls.length)
  if (downCalls.length === 1) {
    const ord2 = downCalls[0].payload.order
    ok(ord2.indexOf(tds.id) > ord0.indexOf(tds.id), '↓ 下移后目标按钮在全量顺序中后移',
      ord0.indexOf(tds.id) + ' → ' + ord2.indexOf(tds.id))
  }
  ok(loaded >= 2, '排序成功后触发 loadCatalog 重新拉目录（界面即时反映）', '次数 ' + loaded)

  // ⑥ 编辑：必须命中当前层选中的那张卡片
  nodes = renderNodes()
  btns = toolbarButtons(nodes)
  const edit = findBtn(btns, '编辑')
  ok(!!edit && !!dsOf(edit).id, '操作条「编辑」按钮携带选中卡片 id')
  if (edit && edit.props.onClick) await edit.props.onClick(ev(dsOf(edit)))
  ok(inst.data.showEditor === true, '编辑打开命令编辑器')
  ok(String(inst.data.editingId) === tds.id, '编辑器 editingId 命中当前层选中卡片（不是父级 / 别的层）',
    '期望 ' + tds.id + ' 实得 ' + inst.data.editingId)

  // ⑦ ＋子按钮：继承选中节点的 parent（层级关系不受影响）
  nodes = renderNodes()
  btns = toolbarButtons(nodes)
  const add = findBtn(btns, '＋ 子按钮')
  ok(!!add && !!dsOf(add).module, '操作条「＋ 子按钮」按钮存在并带 module')
  if (add && add.props.onClick) await add.props.onClick(ev(dsOf(add)))
  ok(inst.data.showEditor === true && !!inst.data.form.parent, '＋子按钮 打开新增编辑器并继承父级键')
  ok(!!exact && inst.data.form.parent === exact.parent, '新增子按钮的 parent 与选中节点真值一致（层级不被打乱）',
    '期望 ' + (exact && exact.parent) + ' 实得 ' + inst.data.form.parent)

  // ⑧ 删除 / 隐藏：真的发起后端动作，并清空选中态
  nodes = renderNodes()
  btns = toolbarButtons(nodes)
  const del = findBtn(btns, '删除') || findBtn(btns, '隐藏')
  ok(!!del && !!dsOf(del).id, '操作条「删除 / 隐藏」按钮携带选中卡片 id')
  const c2n = calls.length
  if (del && del.props.onClick) await del.props.onClick(ev(dsOf(del)))
  const delActs = calls.slice(c2n).map(c => c.action)
  ok(delActs.some(a => a === 'command/add' || a === 'command/delete' || a === 'command/toggle'),
    '删除 / 隐藏真的发起后端动作', JSON.stringify(delActs))
  ok(inst.data.selectedId === '' && inst.data.selectedPathKey === '',
    '删除成功后 selectedId 与 selectedPathKey 一起清空（操作条不残留）')
  nodes = renderNodes()
  ok(!nodes.some(isToolbar), '删除成功后操作条消失')

  // ⑨ 取消选中 / 继续下钻到三级（原有导航不被破坏）
  inst.selectMenuCard(ev(dsOf(selBtn)))
  nodes = renderNodes()
  ok(nodes.some(isToolbar), '重新选中后操作条恢复')
  const cancel = findBtn(toolbarButtons(nodes), '取消选中')
  ok(!!cancel, '操作条提供「取消选中」')
  if (cancel && cancel.props.onClick) await cancel.props.onClick(ev(dsOf(cancel)))
  ok(!renderNodes().some(isToolbar), '取消选中后操作条消失')
  const deep = c2.find(n => dsOf(n).haschildren === '1')
  if (deep) {
    inst.onMenuTileClick(ev(dsOf(deep)))
    ok(inst.data.navPath.length === 2, '二级页点含子按钮卡片可继续进入三级「新页面」（无限层级不受影响）',
      JSON.stringify(inst.data.navPath))
  } else {
    ok(true, '本模块二级页无更深层级卡片（三级下钻断言跳过）')
  }

  console.log('\n[verify-command-menu-ops] ' + pass + ' passed, ' + fail + ' failed')
  process.exit(fail ? 1 : 0)
})().catch(e => {
  ok(false, '端到端运行时操作未抛异常', e && e.stack ? e.stack.split('\n')[0] : String(e))
  console.log('\n[verify-command-menu-ops] ' + pass + ' passed, ' + fail + ' failed')
  process.exit(1)
})
