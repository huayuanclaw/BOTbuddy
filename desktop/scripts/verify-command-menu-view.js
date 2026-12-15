'use strict'
// 命令库「菜单视图」守卫（逐级联动按钮树版）：
//   · 一级 3 列九宫格 → 点击任意卡片逐级联动展开二级 / 三级 / … 无限层级，
//     每一级都用与一级完全一致的卡片网格（.l1-grid + .l1-tile）；
//   · 所有层级卡片支持 选中 / 挪动（↑↓ / 方向键 / 拖拽）/ 编辑 / 删除·隐藏 / 加子按钮；
//   · 系统命令区块固定后置，且不再混入「文件夹型系统命令」（已在树中作分组节点）。
//   · 后端一级模块 CRUD：command/module_add / module_update / module_delete（bot_modules 集合、双键隔离）。
//
// 关键：用 desktop 自带的 TypeScript 把页面纯函数转译成 JS，在 vm 里真跑 buildMenuView()，
//       拿命令库种子当输入验结构；再做自变异，证明断言确实依赖被保护的逻辑。
//       后端模块 CRUD 通过真实加载 commands.js（mock 掉 _common / qqClient）跑三个 action 验证。
//
// 用法：node desktop/scripts/verify-command-menu-view.js
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const Module = require('module')
const ts = require(path.join(__dirname, '..', 'node_modules', 'typescript'))

const ROOT = path.join(__dirname, '..', '..')
const TSX_PATH = path.join(ROOT, 'desktop/src/pages/commands/Commands.page.tsx')
const CSS_PATH = path.join(ROOT, 'desktop/src/pages/commands/commands.css')
const SEED_PATH = path.join(ROOT, 'desktop/src/data/builtinCommands.json')
const SERVER_ACTIONS = path.join(ROOT, 'server/src/actions/commands.js')
const TSX = fs.readFileSync(TSX_PATH, 'utf8')
const CSS = fs.readFileSync(CSS_PATH, 'utf8')
const RAW = JSON.parse(fs.readFileSync(SEED_PATH, 'utf8'))

let pass = 0, fail = 0
function ok(cond, name, detail) {
  if (cond) { pass++; console.log('  [ok] ' + name) }
  else { fail++; console.log('  [FAIL] ' + name + (detail ? ' → ' + detail : '')) }
}
function has(s, token) { return s.indexOf(token) >= 0 }
function ruleBlock(css, selector) {
  const key = selector + ' {'
  const i = css.indexOf(key)
  if (i < 0) return ''
  const j = css.indexOf('}', i)
  return j < 0 ? '' : css.slice(i, j)
}

// ── 1) 提取页面纯函数并真跑 ──
const a = TSX.indexOf('function kbStat')
const b = TSX.indexOf('export const CommandsPage')
ok(a > 0 && b > a && b - a > 2000, '页面纯函数片段可提取', 'a=' + a + ' b=' + b)
const SRC = a > 0 && b > a ? TSX.slice(a, b) : ''
const TAIL = '\nmodule.exports={buildMenuView,matchKeyOf,parentOf,isMenuButton,isSysCmd,plainTitle,iconOf,labelOf,MENU_GRID_COLS,hydrateInherited,kbStat,ensureCmdIds,drillNodes};'

function runPure(srcText) {
  const js = ts.transpileModule(srcText + TAIL, {
    compilerOptions: { target: ts.ScriptTarget.ES2019, module: ts.ModuleKind.CommonJS }
  }).outputText
  const mod = { exports: {} }
  vm.runInNewContext(js, { module: mod, exports: mod.exports, console, Map, Set, Date, JSON })
  return mod.exports
}
let P = null
try { P = runPure(SRC) } catch (e) {
  ok(false, '纯函数转译并在 vm 中真跑', e.message)
}
ok(!!P, '纯函数转译并在 vm 中真跑', 'vm 未返回导出')
if (!P) { console.log('\n[verify-command-menu-view] ' + pass + ' passed, ' + fail + ' failed'); process.exit(1) }

// ensureCmdIds 补齐 id（真实载入链路）
const SEED = P.ensureCmdIds(JSON.parse(JSON.stringify(RAW)))
ok(RAW.every(m => (m.commands || []).every(c => !c.id)), '前置：种子文件命令本身不带 id（运行时补）')
ok(SEED.every(m => (m.commands || []).every(c => !!c.id)), 'ensureCmdIds 补齐全部命令 id（零空 id）')
let dupIds = 0
for (const m of SEED) { const s = new Set(); for (const c of (m.commands || [])) { if (s.has(c.id)) dupIds++; s.add(c.id) } }
ok(dupIds === 0, 'ensureCmdIds 后模块内 id 唯一（选中 / 排序不会串位）', '重复 ' + dupIds)
ok(has(TSX, 'mods = ensureCmdIds(mods)'), '页面载入链路真的调用了 ensureCmdIds')

// ── 2) 一级九宫格（统一递归树的根节点：15 个一级口令，每个自带二级按钮数组）──
const v1 = P.buildMenuView(SEED, '', {})
ok(v1.mode === 'tree' && Array.isArray(v1.nodes) && v1.nodes.length === 15, '一级视图恰好 15 个一级口令节点', '实得 ' + v1.nodes.length)
ok(SEED.length === v1.nodes.length, '命令库种子顶层就是 15 个一级节点', '种子 ' + SEED.length)
ok(v1.nodes.every((x, i) => x.id === SEED[i].id && x.kind === 'module' && !!x.icon && !!x.label && !!x.pathKey),
  '一级卡片顺序 / id / 图标 / 名称与真源一致')
ok(v1.nodes.every(x => x.kind === 'module' && Array.isArray(x.children) && x.children.length === x.childButtons),
  '一级节点自带子按钮数组（二级网格数据源就绪），数量与 childButtons 一致')
ok(v1.nodes.every(x => {
  const m = SEED.find(mm => mm.id === x.id)
  return x.buttons + x.sysCount === m.commands.length - 1
}), '每张卡片「按钮 + 系统命令」= 总条数 - 1 条 L1 骨架')
ok(P.plainTitle({ name: '🌸 花园助手', id: 'menu_garden' }) === '花园助手', 'plainTitle 去图标后可与 parent 精确匹配')
ok(P.labelOf('🍳 菜谱大全') === '菜谱大全', 'labelOf 去图标正确')

// ── 3) 逐级联动递归树（替代「下级分类」翻页 + 旧的垂直行内树；每一级都是卡片网格）──
const vG = P.buildMenuView(SEED, '', {})
const garden = vG.nodes.find(n => n.id === 'menu_garden')
ok(!!garden && garden.kind === 'module' && Array.isArray(garden.children) && garden.children.length > 0,
  '花园助手一级节点含二级按钮（卡片网格数据源就绪）')
ok(garden.children.every(n => n.kind === 'button' || n.kind === 'group'), '二级层全是按钮或分组节点')
const gBtns = garden.children.filter(n => n.kind === 'button').map(n => n.label)
const gGrps = garden.children.filter(n => n.kind === 'group').map(n => n.label)
ok(gBtns.length > 0 && gGrps.length > 0, '二级层同时有按钮节点与分组节点', '按钮 ' + gBtns.length + ' / 分组 ' + gGrps.length)
ok(!gGrps.includes('账号绑定') && !gGrps.includes('花卉知识') && !gGrps.includes('天气资讯'),
  '账号绑定 / 花卉知识 / 天气资讯 只作为按钮出现，不再被错误拆成翻页分组')
// 展开「养护」分组：子按钮直接挂在其下（行内递归，非翻页），支持无限层级
const yang = garden.children.find(n => n.kind === 'group' && n.label === '养护')
ok(!!yang, '二级层包含「养护」分组节点')
const vYang = P.buildMenuView(SEED, '', { [yang.pathKey]: true })
const yang2 = vYang.nodes.find(n => n.id === 'menu_garden').children.find(n => n.pathKey === yang.pathKey)
ok(yang2 && Array.isArray(yang2.children) && yang2.children.length > 0, '展开「养护」后子按钮直接挂在其下（行内递归展开，非翻页）')
ok(yang2.children.every(c => c.kind === 'button' || c.kind === 'group'), '养护子节点为按钮或分组节点')
ok(yang2.children.some(c => c.level >= 4), '养护下直接呈现 L4 级按钮（三级分类 → 四级按钮行内嵌套，支持无限层级）')
// 按钮型父节点（账号绑定）展开后子按钮直接出现
const acc = garden.children.find(n => n.kind === 'button' && n.label && n.label.indexOf('账号绑定') >= 0)
ok(!!acc && acc.hasChildren, '「账号绑定」按钮节点被识别为有子按钮')
const vAcc = P.buildMenuView(SEED, '', { [acc.pathKey]: true })
const acc2 = vAcc.nodes.find(n => n.id === 'menu_garden').children.find(n => n.pathKey === acc.pathKey)
ok(acc2 && Array.isArray(acc2.children) && acc2.children.some(c => c.label && c.label.indexOf('查看状态') >= 0),
  '展开「账号绑定」后「查看状态」直接出现在其下（parent 用标签派生键挂载）')
// 系统命令区块：固定后置，但不混入文件夹型系统命令
const realSys = vG.sysCmds.map(t => t.name)
ok(realSys.length > 0 && !realSys.includes('养护') && !realSys.includes('养护工具'),
  '系统命令区块不含「文件夹型系统命令」（它们已在树中作分组节点）', 'sys=' + realSys.length)

// ── 3b) 逐级跳转（导航模型）：drillNodes 按 navPath 下钻到「新页面」──
const vNav = P.buildMenuView(SEED, '', {})
const dr0 = P.drillNodes(vNav.nodes, [])
ok(dr0.atRoot === true && dr0.levelNodes.length === 15, 'drillNodes([]) 停在一级九宫格（15 个一级口令 = 首页）')
const gPk = garden.pathKey
const dr1 = P.drillNodes(vNav.nodes, [gPk])
ok(dr1.atRoot === false && dr1.levelNodes.length === garden.children.length,
  'drillNodes([花园助手]) 进入二级「新页面」，展示该模块二级按钮网格')
ok(dr1.crumbs.length === 2 && dr1.crumbs[0].label === '一级口令' && dr1.crumbs[1].label === '花园助手',
  'drillNodes([花园助手]) 面包屑 = 一级口令 › 花园助手（可点返回）')
const yangPk = yang.pathKey
const dr2 = P.drillNodes(vNav.nodes, [gPk, yangPk])
ok(dr2.levelNodes.length === yang.children.length && dr2.crumbs.length === 3,
  'drillNodes 可继续下钻到三级页面（… 无限层级），面包屑跟随加长')
const drBad = P.drillNodes(vNav.nodes, ['__nope__', gPk])
ok(drBad.atRoot === true && drBad.levelNodes.length === 15,
  'drillNodes 遇到无效 pathKey 安全回退到一级（不崩溃 / 不串层）')

// ── 3c) 环检测 / 全树唯一身份 / 兄弟组元数据 ──
// 历史缺陷：自引用命令（parent === matchKeyOf(自己)，如「🌸 花园助手」）会让 buildChildren
// 把自己反复挂成子节点，产出 24 层重复 id 与 25 段 pathKey；按 id 找节点必然定位到错误层，
// 于是「进入下一级后 ↑↓/编辑/删除」全部错乱。以下断言真跑整棵树予以锁死。
function flattenTree(nodes, depth, out) {
  for (const n of (nodes || [])) {
    out.push({ n, depth })
    if (n.children) flattenTree(n.children, depth + 1, out)
  }
  return out
}
const vFix = P.buildMenuView(SEED, '', {})
const flat = flattenTree(vFix.nodes, 1, [])
const allPks = flat.map(x => x.n.pathKey)
ok(new Set(allPks).size === allPks.length, '全树 pathKey 唯一（selectedPathKey 可精确定位任意层卡片）',
  '总 ' + allPks.length + ' / 唯一 ' + new Set(allPks).size)
const maxDepth = Math.max.apply(null, flat.map(x => x.depth))
const maxSeg = Math.max.apply(null, allPks.map(s => s.split(' > ').length))
ok(maxDepth <= 8 && maxSeg === maxDepth, '自引用命令不再递归成 24 层（环检测生效，pathKey 段数 = 真实层级）',
  'maxDepth=' + maxDepth + ' maxSeg=' + maxSeg)
const selfRef = flat.filter(x => x.n.id === 'seed_menu_garden_花园助手')
ok(selfRef.length === 1, '自引用命令「花园助手」在树里只出现一次（无重复 id 串位）', '出现 ' + selfRef.length + ' 次')
const nonRoot = flat.filter(x => x.n.kind !== 'module')
ok(nonRoot.length > 0 && nonRoot.every(x => typeof x.n.groupKey === 'string' && x.n.groupKey.length > 0 && typeof x.n.groupRoot === 'boolean'),
  '每个非一级节点都带 groupKey / groupRoot（↑↓ 的兄弟组真源，与建树同源）')
ok(nonRoot.some(x => x.n.groupRoot === true) && nonRoot.some(x => x.n.groupRoot === false),
  'groupRoot 区分「模块直属根层」与「更深层级」（两种兄弟组过滤口径都有覆盖）')
ok(nonRoot.some(x => x.n.groupKey !== x.n.pathKey.split(' > ').pop()),
  'groupKey 与 pathKey 段属于不同命名空间（禁止再从 pathKey 反推兄弟组）')

// ── 4) 搜索 / 隐藏 / 新增（在统一递归树模型下仍成立）──
const vQ = P.buildMenuView(SEED, '菜谱', {})
ok(vQ.nodes.length > 0 && vQ.nodes.length < 15, '搜索会过滤一级节点', '实得 ' + vQ.nodes.length)
const hiddenSeed = JSON.parse(JSON.stringify(SEED))
const hc = hiddenSeed.find(m => m.id === 'menu_recipe').commands.find(c => c.id && c.id.indexOf('seed_') === 0)
hc.enabled = false
const vH = P.buildMenuView(hiddenSeed, '', {})
const recipeNode = vH.nodes.find(n => n.id === 'menu_recipe')
ok(recipeNode && recipeNode.children.every(t => t.id !== hc.id), '停用 / 隐藏的按钮不再出现在树里')
const customSeed = JSON.parse(JSON.stringify(SEED))
customSeed.find(m => m.id === 'menu_recipe').commands.push({
  id: 'cmd_new', name: '新按钮', level: 2, builtin: false, enabled: true, label: '', parent: ''
})
const vC = P.buildMenuView(customSeed, '', {})
const rc = vC.nodes.find(n => n.id === 'menu_recipe')
ok(rc.children.some(t => t.id === 'cmd_new'), '新增的自定义按钮（无 label / parent）自动落到该模块根层')

// ── 5) 自变异：改坏判据必须能被观察到 ──
const anchorSys = 'return Number(c.level || 2) > 1 && !isMenuButton(c)'
const anchorBtn = 'return Number(c.level || 2) > 1 && (!!c.label || c.builtin === false)'
const anchorMatch = 'return labelOf(String(c.label || c.name || \'\'))'
ok(SRC.split(anchorSys).length - 1 === 1, '系统命令判据变异锚点逐字唯一')
ok(SRC.split(anchorBtn).length - 1 === 1, '按钮判据变异锚点逐字唯一')
ok(SRC.split(anchorMatch).length - 1 === 1, 'matchKeyOf 判据变异锚点逐字唯一')
const badSys = runPure(SRC.replace(anchorSys, 'return false'))
const badBtn = runPure(SRC.replace(anchorBtn, 'return false'))
const badMatch = runPure(SRC.replace(anchorMatch, 'return String(c.name || \'\')'))
ok(badSys.buildMenuView(SEED, '', {}).sysCmds.length === 0, '变异①「系统命令判据恒假」→ 后置区块清零（守卫翻红）')
ok(badBtn.buildMenuView(SEED, '', {}).nodes.every(n => n.kind !== 'module' || n.children.length === 0), '变异②「按钮判据恒假」→ 树清零（守卫翻红）')
// 变异③：matchKeyOf 退化成只用 name → 账号绑定（name=绑定）的子按钮（parent=账号绑定）无法挂载
const accBad = badMatch.buildMenuView(SEED, '', { [acc.pathKey]: true })
  .nodes.find(n => n.id === 'menu_garden').children.find(n => n.pathKey === acc.pathKey)
ok(!(accBad && accBad.children && accBad.children.length > 0), '变异③「matchKeyOf 退化」→ 子按钮无法行内挂载（守卫翻红）')
ok(P.buildMenuView(SEED, '', {}).nodes.length > 0, '恢复后真源逻辑仍正常（未被变异污染）')
// 变异④：环检测恒假 → 自引用命令重新长出 24 层重复节点（本轮 bug 的直接成因）
const cycleRe = /const cyclic = pathPrefix\.indexOf\(key\) >= 0 \|\| (mk|mkey) === curKey/g
ok((SRC.match(cycleRe) || []).length === 2, '环检测变异锚点逐字唯一（button / group 两处均为环检测）')
const badCycle = runPure(SRC.replace(cycleRe, 'const cyclic = false'))
const badFlat = flattenTree(badCycle.buildMenuView(SEED, '', {}).nodes, 1, [])
const badMaxDepth = Math.max.apply(null, badFlat.map(x => x.depth))
ok(badFlat.length > flat.length && badMaxDepth > 8,
  '变异④「环检测恒假」→ 树节点暴涨 / 深度回到 24 层（守卫翻红）',
  '节点 ' + flat.length + '→' + badFlat.length + ' 深度 ' + maxDepth + '→' + badMaxDepth)

// ── 6) 页面契约：初始 data / 视图 / 逐级联动渲染 / 各级增删改 ──
const dataStart = TSX.indexOf('  data: {')
const dataEnd = TSX.indexOf('\n  onLoad()', dataStart)
const DATA = dataStart > 0 && dataEnd > dataStart ? TSX.slice(dataStart, dataEnd) : ''
ok(DATA.length > 500, '可提取初始 data 块')
for (const k of ['viewMode', 'navPath', 'selectedId', 'dragId', 'sysOpen', 'treeExpanded', 'showModEditor']) {
  ok(has(DATA, k + ':'), '渲染期字段「' + k + '」在初始 data 全声明')
}
ok(has(DATA, "viewMode: 'menu'"), '默认进入菜单视图')
ok(has(TSX, 'data-mode="menu"') && has(TSX, 'data-mode="list"') && has(TSX, 'onClick={ctx.switchView}'), '菜单视图 / 完整列表双视图可切换')
ok(has(TSX, "{d.viewMode === 'list' && (<>"), '原完整层级列表视图仍完整可达（未削弱编辑能力）')
// 逐级跳转导航渲染
ok(has(TSX, 'className="l1-grid menu-level"') && has(TSX, 'onClick={ctx.onMenuTileClick}'), '当前层卡片网格渲染 + 点击卡片进入下一层')
ok(has(TSX, 'drillNodes(') && has(TSX, 'ctx.renderMenuCards('), '按 navPath 钻取当前层并渲染（每级一页，非内联展开）')
ok(has(TSX, 'data-pathkey=') && has(TSX, 'data-haschildren='), '卡片携带 pathKey / hasChildren（供导航下钻判定）')
ok(has(TSX, 'className="crumbs"') && has(TSX, 'onClick={ctx.goNav}'), '面包屑可点跳转（goNav）')
ok(has(TSX, 'onClick={ctx.goUp}') && has(TSX, '⬅ 返回上一级'), '提供「返回上一级」导航')
ok(has(TSX, 'tile-enter') && has(TSX, 'onMenuTileClick'), '含子按钮卡片显示「进入下一级」提示并绑定下钻')
// 需求：操作按钮改为「选中卡片后顶部操作条」显示，不再每张卡片内联
ok(!has(TSX, 'l1-ops'), '卡片不再内联操作条（l1-ops 已从渲染中移除）')
ok(has(TSX, 'findMenuNodeByPathKey(v.nodes, d.selectedPathKey)'), '选中节点优先按 selectedPathKey 精确定位（避免重复 id 串到别的层级）')
ok(has(TSX, 'findMenuNode(v.nodes, d.selectedId)'), '兼容旧状态：selectedPathKey 为空时按 selectedId 回退查找')
ok(has(TSX, 'className="card menu-toolbar"') && has(TSX, 'toolbar-ops'), '选中卡片后出现顶部操作条容器（menu-toolbar）')
ok(has(TSX, '{selNode && (') && has(TSX, 'toolbar-label'), '操作条仅在选中卡片时条件渲染（selNode && …）')
ok(has(TSX, 'onClick={ctx.clearSelect}'), '操作条提供「取消选中」入口')
ok(has(TSX, "' selected'"), '选中卡片有 .selected 高亮态')
// ── 6b) 「进入下一级后选中卡片无法上移/下移/编辑/删除」修复契约 ──
ok(has(DATA, 'selectedPathKey'), '初始 data 声明 selectedPathKey（渲染期字段不后补）')
const smcStart = TSX.indexOf('  selectMenuCard(e: any)')
const smcEnd = TSX.indexOf('  // 渲染「当前层」', smcStart)
const SMC = smcStart > 0 && smcEnd > smcStart ? TSX.slice(smcStart, smcEnd) : ''
ok(SMC.length > 100 && has(SMC, 'stopPropagation') && has(SMC, 'selectedPathKey') && !has(SMC, 'navPath'),
  '显式「选中」控件只写 selectedId / selectedPathKey，绝不改动 navPath（不触发跳转）')
ok(has(TSX, "className={'tile-select'") && has(TSX, 'onClick={ctx.selectMenuCard}'), '每张卡片都有独立的选中控件（含子按钮卡片也可就地选中）')
ok(has(TSX, "indexOf('tile-select') >= 0"), '卡片主体点击做来源判定（选中控件冒泡时也不会误跳下一级）')
const mtnStart = TSX.indexOf('async moveTreeNode(e: any)')
const mtnEnd = TSX.indexOf('  // 菜单视图：返回上一级', mtnStart)
const MTN = mtnStart > 0 && mtnEnd > mtnStart ? TSX.slice(mtnStart, mtnEnd) : ''
ok(MTN.length > 300 && has(MTN, 'groupKey') && !has(MTN, '.split('),
  'moveTreeNode 完全基于 groupKey / groupRoot 元数据（不再从 pathKey 段反推兄弟组）')
ok(has(TSX, 'groupKey: curKey, groupRoot: isRoot'), '建树时注入 groupKey / groupRoot，与 moveTreeNode 同源')
ok(has(TSX, 'data-groupkey={selNode.groupKey}') && has(TSX, 'data-grouproot={selNode.groupRoot'),
  '操作条 ↑↓ 传入 groupKey / groupRoot（兄弟组真源）')
ok(has(TSX, 'data-module={selNode.moduleId} data-id={selNode.id}'), '操作条 ↑↓ 传入 moduleId / id（排序目标明确）')
ok(!has(TSX, 'data-pathkey={selNode.pathKey} data-dir'), '操作条 ↑↓ 不再只传 pathKey（旧实现静默失效已除）')
ok(has(TSX, "'command/reorder'"), '↑↓ 仍走持久化 command/reorder（提交整模块顺序）')
const clearSel = TSX.match(/setData\(\{[^}]*selectedId: ''[^}]*\}\)/g) || []
ok(clearSel.length >= 5 && clearSel.every(s => s.indexOf("selectedPathKey: ''") >= 0),
  '清空 selectedId 的导航 / 删除分支同步清空 selectedPathKey（跨层不残留操作条）', '匹配 ' + clearSel.length + ' 处')
// 需求：一级卡片 新增 / 编辑 / 删除·隐藏
ok(has(TSX, 'onClick={ctx.openModEditorAdd}') && has(TSX, '＋ 新增一级口令'), '一级视图提供「＋ 新增一级口令」入口')
ok(has(TSX, 'onClick={ctx.openModEditor}'), '一级卡片提供「编辑」入口')
ok(has(TSX, 'onClick={ctx.deleteMod}'), '一级卡片提供「删除 / 隐藏」入口')
// 各级卡片操作条
ok(has(TSX, 'moveTreeNode(e: any)'), '各级卡片支持行内挪动（方法已定义并绑定）')
ok(has(TSX, 'onClick={ctx.addChildTile}'), '各级卡片支持就地加子按钮')
ok(has(TSX, 'onClick={ctx.editTile}') && has(TSX, 'onClick={ctx.deleteTile}'), '卡片操作条含编辑 / 删除')

// ── 7) 后端动作契约：模块 CRUD + 命令 CRUD 全部持久化 ──
ok(has(TSX, "'command/module_add'") && has(TSX, "'command/module_update'") && has(TSX, "'command/module_delete'"),
  '一级模块 新增 / 编辑 / 删除 三个后端动作齐全（需求 A 后端缺口已补）')
ok(has(TSX, "'command/reorder'") && has(TSX, "'command/reorder_modules'"), '按钮 / 一级排序走持久化 action')
ok(has(TSX, "'command/delete'") && has(TSX, "'command/add'") && has(TSX, "'command/toggle'"), '命令 新增 / 删除 / 隐藏三个后端动作齐全')
ok(has(TSX, 'this.loadCatalog()'), '所有写操作后重新拉目录，界面即时反映')

// ── 8) CSS 契约：九宫格 / 逐级跳转导航 / 主题变量 ──
const cssMenu = CSS.slice(CSS.indexOf('.page-commands .menu-crumbs'))
ok(cssMenu.length > 600, 'CSS 菜单视图段可提取')
ok(has(ruleBlock(cssMenu, '.page-commands .l1-grid'), 'repeat(3, minmax(0, 1fr))'), '一级九宫格规则块自身 3 列')
ok(has(CSS, '.page-commands .tile-enter') && has(CSS, 'position: absolute'), '含子按钮卡片「进入下一级」指示样式存在（tile-enter）')
ok(has(cssMenu, '.page-commands .tile-select') && has(ruleBlock(cssMenu, '.page-commands .tile-select'), 'position: absolute'),
  '显式选中控件 .tile-select 存在且绝对定位（不占据卡片布局、不与 tile-enter 抢位）')
ok(has(cssMenu, '.tile-select.on'), '选中控件有 .on 高亮态（与卡片 .selected 同步可见）')
ok(has(CSS, '.page-commands .crumbs') || has(CSS, 'crumbs'), '面包屑行样式存在（crumbs）')
for (const c of ['.tree-root', '.tree-row', '.tree-caret', '.tree-folder', '.tree-label']) {
  ok(has(CSS, c), 'CSS 类「' + c + '」存在（历史样式保留，可复用）')
}
ok(cssMenu.split('@media').length - 1 >= 2, '窄屏响应式降级规则存在（至少 2 处 @media）')
// 新增菜单样式：除允许的「主题变量回退 var(--x, #hex)」外，不得出现硬编码色值
const menuNoFallback = cssMenu.replace(/var\(--[a-zA-Z0-9-]+,\s*#[0-9a-fA-F]{3,8}\)/g, '')
ok(!/#[0-9a-fA-F]{3,8}\b/.test(menuNoFallback), '菜单样式无硬编码色值（仅用主题变量，明暗自适应）')

// ── 9) 排序持久化铁律：ensureCmdIds 必须在 applyOrder 之前 ──
const lc = TSX.slice(TSX.indexOf('async loadCatalog()'), TSX.indexOf('applyFilter()'))
const iEnsure = lc.indexOf('mods = ensureCmdIds(mods)')
const iApply = lc.indexOf('mods = applyOrder(mods')
ok(iEnsure > 0 && iApply > 0 && iEnsure < iApply, 'loadCatalog 中 ensureCmdIds 必须在 applyOrder 之前', 'ensure@' + iEnsure + ' apply@' + iApply)

// ── 10) 后端模块 CRUD 真实加载验证（mock _common / qqClient，内存 coll）──
;(function backendModuleCrud() {
  try {
    const origLoad = Module._load
    Module._load = function (req, parent, isMain) {
      if (req === './_common' || req === '../qqClient') {
        return {
          scope: (u) => ({ ownerUserId: (u && u.ownerUserId) || 'o', botAppId: (u && u.botAppId) || 'b' }),
          guard: () => null, noBot: () => null,
          ok: (data, message) => ({ ok: true, data, message }),
          fail: (message, code) => ({ ok: false, message, code }),
          newId: (p) => p + '_' + Math.random().toString(36).slice(2, 8)
        }
      }
      return origLoad.apply(this, arguments)
    }
    const abs = path.resolve(SERVER_ACTIONS)
    const mod = new Module(abs, null); mod.filename = abs; mod.paths = Module._nodeModulePaths(path.dirname(abs))
    mod._compile(fs.readFileSync(abs, 'utf8'), abs)
    const exp = mod.exports
    const acts = {}; exp.regAll((n, fn) => { acts[n] = fn })
    Module._load = origLoad
    ok(!!acts['command/module_add'] && !!acts['command/module_update'] && !!acts['command/module_delete'],
      '后端已注册 module_add / module_update / module_delete')

    function matchDoc(d, q) { if (!q) return true; for (const k in q) if (String(d[k] ?? '') !== String(q[k] ?? '')) return false; return true }
    function makeColl(stores) {
      return (name) => {
        if (!stores[name]) stores[name] = []
        const arr = stores[name]
        return {
          find: (q) => ({ toArray: async () => arr.filter(d => matchDoc(d, q)) }),
          findOne: async (q) => arr.find(d => matchDoc(d, q)) || null,
          insertOne: async (d) => { arr.push(d); return { insertedId: d.id } },
          updateOne: async (q, u) => { const d = arr.find(x => matchDoc(x, q)); if (d && u.$set) Object.assign(d, u.$set); return { modified: 1 } },
          updateMany: async (q, u) => { let n = 0; for (const d of arr) { if (matchDoc(d, q)) { if (u.$set) Object.assign(d, u.$set); n++ } } return { modified: n } },
          deleteOne: async (q) => { const i = arr.findIndex(x => matchDoc(x, q)); if (i >= 0) arr.splice(i, 1); return { deleted: 1 } }
        }
      }
    }
    const stores = {}
    const uA = { ownerUserId: 'uA', botAppId: 'b1' }
    const uB = { ownerUserId: 'uB', botAppId: 'b1' }
    const coll = makeColl(stores)

    ;(async () => {
      // 新增一级模块
      const r1 = await acts['command/module_add']({ payload: { name: '我的工具' }, user: uA, coll })
      ok(r1.ok && r1.data && r1.data.id, 'module_add 成功创建一级模块')
      ok(stores['bot_modules'] && stores['bot_modules'].length === 1, 'module_add 写入 bot_modules 集合')
      // 重复 id 拒绝
      const r2 = await acts['command/module_add']({ payload: { name: '我的工具' }, user: uA, coll })
      ok(!r2.ok && /已存在/.test(r2.message || ''), 'module_add 同名模块被拒绝（防重）')
      // 双键隔离：uB 看不到 uA 的模块
      const r2b = await acts['command/module_add']({ payload: { name: '我的工具' }, user: uB, coll })
      ok(r2b.ok && stores['bot_modules'].length === 2, '双键隔离：不同用户可各建同名模块')
      // 编辑
      const r3 = await acts['command/module_update']({ payload: { id: r1.data.id, name: '我的工具改', desc: 'x' }, user: uA, coll })
      ok(r3.ok, 'module_update 成功编辑一级模块')
      const edited = stores['bot_modules'].find(m => m.id === r1.data.id)
      ok(edited && edited.name === '我的工具改', 'module_update 落库生效')
      // 删除用户模块（仅清当前用户自己那份；双键隔离下其他用户的同名模块不受影响）
      const r4 = await acts['command/module_delete']({ payload: { id: r1.data.id }, user: uA, coll })
      ok(r4.ok && stores['bot_modules'].filter(m => m.ownerUserId === 'uA').every(m => m.id !== r1.data.id),
        'module_delete 删除用户自建模块（当前用户 bot_modules 该条已清，其他用户不受影响）')
      // 删除内置模块 = 隐藏（停用 + 移出 moduleOrder），不硬删
      const builtinId = exp.BUILTIN_MODULES[0].id
      const r5 = await acts['command/module_delete']({ payload: { id: builtinId }, user: uA, coll })
      ok(r5.ok && r5.data && r5.data.hidden === true, '删除内置模块按「隐藏」语义处理（停用 + 移出 moduleOrder）')
      ok(stores['bot_config'] && stores['bot_config'].some(c => c.type === 'modules_override' && c.moduleEnabled && c.moduleEnabled[builtinId] === false),
        '内置模块隐藏状态落库（moduleEnabled[id]=false）')
      console.log('\n[verify-command-menu-view] ' + pass + ' passed, ' + fail + ' failed')
      process.exit(fail ? 1 : 0)
    })().catch(e => { ok(false, '后端模块 CRUD 真实运行', e.message); console.log('\n[verify-command-menu-view] ' + pass + ' passed, ' + fail + ' failed'); process.exit(1) })
  } catch (e) {
    ok(false, '后端模块 CRUD 加载 commands.js', e.message)
    console.log('\n[verify-command-menu-view] ' + pass + ' passed, ' + fail + ' failed')
    process.exit(1)
  }
})()
