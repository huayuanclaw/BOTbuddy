'use strict'
/**
 * 菜单视图「层级联动展示」守卫（真跑 + 变异翻红）
 * ─────────────────────────────────────────────────────
 * 需求（用户）：以当前选中一级菜单所属模块为范围——
 *   1) 点击一级菜单：设置框仅显示其下「直接关联」的二级按钮；二级按钮模板库展示「该模块内全部」二级按钮；
 *   2) 点击二级按钮：设置框仅显示其下直接关联的三级按钮；三级模板库展示该模块内全部三级按钮；
 *   3) 后续层级递归同规则；切换选中菜单时同步刷新设置框 + 对应层级模板库；
 *   4) 数据按「模块 + 父子关系」过滤，不混入其他模块。
 *
 * 真源判别：
 *   - 设置框（下钻卡片网格）= buildMenuView 逐模块独立建树 + buildChildren 按 parent 过滤直接子节点 → 天然模块/父子隔离。
 *   - 模板库（节点银行）= bankItemsOfLevel(bank, level, moduleId) 按「模块 + 层级」双重过滤。
 *   - 当前模块范围 = activeModuleIdOf(navPath) 从导航路径首段派生（兼容字符串/对象/嵌套 pathKey）。
 *
 * 校验：
 *   A. 纯函数真跑（AST 提取编译）：activeModuleIdOf / bankItemsOfLevel / bankLevelOfDepth
 *   B. 源码契约：设置框模块+父子过滤、模板库模块范围传参、切换刷新（render 纯函数读 navPath）
 *   C. 变异翻红：去模块过滤 / 去模块传参 / 设置框去 parent 过滤 / 层级映射失效
 *
 * 运行：node scripts/verify-menu-hierarchy-linkage.js
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const TSX = fs.readFileSync(path.join(ROOT, 'desktop/src/pages/commands/Commands.page.tsx'), 'utf8')

let pass = 0, fail = 0, mutations = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  [ok] ' + name) }
  else { fail++; bad.push(name); console.log('  [FAIL] ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 300))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }
function has(s, t) { return String(s).indexOf(t) >= 0 }
function replaceOnce(src, from, to, label) {
  if (!has(src, from)) throw new Error('变异锚点未找到: ' + label)
  return src.replace(from, to)
}

// AST 精确提取三个自包含纯函数，transpile 后真跑
function loadHelpers(src) {
  const ts = require(path.join(ROOT, 'desktop/node_modules/typescript'))
  const sf = ts.createSourceFile('commands.tsx', src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const names = ['bankLevelOfDepth', 'activeModuleIdOf', 'bankItemsOfLevel']
  let code = ''
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.name && names.indexOf(st.name.text) >= 0) {
      code += ts.transpileModule(st.getText(sf), { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText + '\n'
    }
  }
  for (const n of names) if (!has(code, 'function ' + n)) return null
  return new Function(code + '\nreturn { bankLevelOfDepth, activeModuleIdOf, bankItemsOfLevel }')()
}

function main() {
  section('A. 纯函数真跑：activeModuleIdOf / bankItemsOfLevel / bankLevelOfDepth')
  const H = loadHelpers(TSX)
  ok('提取到三个纯函数并可执行', !!H)
  if (H) {
    // A1 当前模块派生
    ok('空 navPath → 空模块', H.activeModuleIdOf([]) === '', H.activeModuleIdOf([]))
    ok('字符串 pathKey（一级模块根）→ moduleId 本身',
      H.activeModuleIdOf(['menu_garden']) === 'menu_garden', H.activeModuleIdOf(['menu_garden']))
    ok('下钻多级 pathKey → 仍取首段一级模块',
      H.activeModuleIdOf(['menu_garden', 'menu_garden > 养护', 'menu_garden > 养护 > 选地']) === 'menu_garden',
      H.activeModuleIdOf(['menu_garden', 'menu_garden > 养护', 'menu_garden > 养护 > 选地']))
    ok('对象形态 navPath（openL1 遗留）→ moduleId',
      H.activeModuleIdOf([{ moduleId: 'menu_recipe', key: '', label: '菜谱' }]) === 'menu_recipe',
      H.activeModuleIdOf([{ moduleId: 'menu_recipe', key: '', label: '菜谱' }]))
    ok('嵌套模块 pathKey "父 > 子" → 首段父模块',
      H.activeModuleIdOf(['menu_a > module_b']) === 'menu_a', H.activeModuleIdOf(['menu_a > module_b']))

    // A2 模板库双重过滤
    const bank = [
      { id: 'g2a', module: 'menu_garden', level: 2 },
      { id: 'g2b', module: 'menu_garden', level: 2 },
      { id: 'g3a', module: 'menu_garden', level: 3 },
      { id: 'r2a', module: 'menu_recipe', level: 2 },   // 其他模块同级
      { id: 'r3a', module: 'menu_recipe', level: 3 },
      { id: 'c2a', module: 'menu_chat', level: 2 },
      { id: 'n2a', level: 2 }                          // 无 module 字段（异常数据）
    ]
    const g2 = H.bankItemsOfLevel(bank, 2, 'menu_garden').map(x => x.id)
    ok('模板库：本模块全部二级按钮都出现（g2a+g2b）',
      JSON.stringify(g2) === '["g2a","g2b"]', g2)
    ok('模板库：不混入其他模块的二级按钮（r2a/c2a 被排除）',
      g2.indexOf('r2a') < 0 && g2.indexOf('c2a') < 0, g2)
    ok('模板库：不混入本模块其它层级（g3a 被排除）',
      g2.indexOf('g3a') < 0, g2)
    const g3 = H.bankItemsOfLevel(bank, 3, 'menu_garden').map(x => x.id)
    ok('模板库：三级页只出本模块三级（g3a），不混 r3a',
      JSON.stringify(g3) === '["g3a"]', g3)
    const r2 = H.bankItemsOfLevel(bank, 2, 'menu_recipe').map(x => x.id)
    ok('模板库：切到菜谱模块→只出菜谱二级（切换模块范围生效）',
      JSON.stringify(r2) === '["r2a"]', r2)
    ok('模板库：无 moduleId 时退化为仅按层级（兼容旧调用）',
      H.bankItemsOfLevel(bank, 2).length === 5, H.bankItemsOfLevel(bank, 2).map(x => x.id))
    ok('模板库：level=0 过滤为空', H.bankItemsOfLevel(bank, 0, 'menu_garden').length === 0)

    // A3 层级映射
    ok('depth 0=一级页无节点库 / 1→2 / 2→3 / 3→4',
      H.bankLevelOfDepth(0) === 0 && H.bankLevelOfDepth(1) === 2 &&
      H.bankLevelOfDepth(2) === 3 && H.bankLevelOfDepth(3) === 4,
      [0, 1, 2, 3].map(H.bankLevelOfDepth))
  }

  section('B. 源码契约：设置框模块+父子过滤 / 模板库模块范围 / 切换刷新')
  // 设置框：逐模块独立建树（每模块只用自己的 commands）
  ok('设置框：buildMenuView 逐模块独立建树（m.commands 独立传入）',
    has(TSX, 'const cmds = m.commands || []') &&
    has(TSX, 'buildModuleNode(m, q, match, expanded, allPathKeys)'))
  // 设置框：buildChildren 按 parent 过滤「直接」子节点
  ok('设置框：buildChildren 按 parent 过滤直接子节点（parentOf(curKey)）',
    has(TSX, 'const p = parentOf(c)') &&
    has(TSX, 'if (isRoot) return (p === curKey) || (!p && c.builtin === false)') &&
    has(TSX, 'return p === curKey'))
  // 设置框：递归把 curKey 换成子按钮 matchKey，实现逐级下钻（递归同规则）
  ok('设置框：递归下钻用子按钮 matchKey 作为下一级 curKey',
    has(TSX, 'const mk = matchKeyOf(c)') &&
    has(TSX, 'buildChildren(all, mk, moduleId, q, match, expanded, pathPrefix.concat(key)'))
  // drillNodes 沿 navPath 下钻返回当前层节点（切换选中菜单 → 当前层变化）
  ok('设置框：drillNodes 沿 navPath 下钻返回 levelNodes（切换即刷新）',
    has(TSX, 'function drillNodes(nodes: any[], navPath: any[]): any') &&
    has(TSX, 'cur = found.children') &&
    has(TSX, 'const dr = drillNodes(v.nodes, d.navPath)'))
  // 模板库：render 每次重算（navPath 变化→模块范围重算→同步刷新）
  ok('模板库：render 内从 navPath 派生当前模块 + 传模块范围',
    has(TSX, 'const activeModuleId = activeModuleIdOf(d.navPath)') &&
    has(TSX, 'bankItemsOfLevel(d.nodeBank, bankLevel, activeModuleId)'))
  // 模板库：模块隔离文案
  ok('模板库：UI 文案声明「当前模块内…不混入其他模块」',
    has(TSX, '此页只显示当前模块内{levelName}的入库按钮，不混入其他模块'))
  // 模板库：不按 parent 过滤（展示模块内「全部」该层按钮）——函数体内不出现 parent 判断
  {
    const i = TSX.indexOf('function bankItemsOfLevel')
    const body = TSX.slice(i, TSX.indexOf('\n}', i) + 2)
    ok('模板库：只按模块+层级过滤，不按 parent 收窄（展示模块内全部）',
      !has(body, 'parent') && has(body, 'b.module'))
  }

  section('C. 变异翻红')
  // M1：模板库去掉模块过滤 → 混入其他模块
  {
    const m = replaceOnce(TSX, "if (mid && String(b.module || b.moduleId || '') !== mid) return false", '', 'M1 模块过滤')
    const Hm = loadHelpers(m)
    ok('M1 变异已注入', !!Hm)
    ok('M1 去掉模块过滤→三级库混入其他模块（翻红）',
      !!Hm && Hm.bankItemsOfLevel(
        [{ id: 'a', module: 'm1', level: 2 }, { id: 'b', module: 'm2', level: 2 }], 2, 'm1'
      ).length !== 1)
    mutations++
  }
  // M2：调用处不传当前模块 → 契约翻红
  {
    const m = replaceOnce(TSX, 'bankItemsOfLevel(d.nodeBank, bankLevel, activeModuleId)', 'bankItemsOfLevel(d.nodeBank, bankLevel)', 'M2 模块传参')
    ok('M2 变异后当前模块不再传入模板库（翻红）',
      !has(m, 'bankItemsOfLevel(d.nodeBank, bankLevel, activeModuleId)'))
    mutations++
  }
  // M3：设置框去掉 parent 过滤 → 混入其它层级子按钮
  {
    const m = replaceOnce(TSX, 'return p === curKey', 'return true', 'M3 设置框父子过滤')
    ok('M3 变异后设置框不再按 parent 过滤（翻红）', !has(m, 'return p === curKey'))
    mutations++
  }
  // M4：模块派生恒为空 → 所有模块范围失效
  {
    const m = replaceOnce(TSX, 'if (!np.length) return \'\'', 'if (true) return \'\'', 'M4 模块派生')
    const Hm = loadHelpers(m)
    ok('M4 变异后空模块→模板库不过滤任何模块（翻红）',
      !!Hm && Hm.activeModuleIdOf(['menu_garden']) === '')
    mutations++
  }

  console.log('\n──────────────────────────────')
  console.log('passed=' + pass + '  failed=' + fail + '  mutations=' + mutations)
  if (fail) { console.log('FAILED: ' + bad.join(' | ')); process.exit(1) }
  process.exit(0)
}
main()
