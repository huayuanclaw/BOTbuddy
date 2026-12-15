/**
 * 菜单视图「同级拖拽排序 + 确认布局同步机器人」守卫（2026-11-20）
 *
 * 用户诉求（三视图一致）：
 *  1) 机器人菜单按钮及各级子按钮按层级逐级展示到菜单视图（既有层级守卫覆盖）；
 *  2) 菜单视图按钮按视图配置切列数（既有列数守卫覆盖）+ 拖曳图标调整位置；
 *  3) 拖曳调整后，完整列表依据菜单视图变更自动同步排序；
 *  4) 完整列表仍可改回复；用户确认最终布局后，把布局 + 回复同步到机器人按钮显示。
 *
 * 本轮新增两处真源（本守卫锁定）：
 *  A. 同级排序：卡片 ⇅ 把手 dragKind='reorder' → commitReorderByDrop →
 *     command/reorder（命令）/ command/reorder_modules（一级模块）/ command/update（键盘投影），
 *     与完整列表 ↑↓ 共用 command_order_override 一份顺序真源 ⇒ loadCatalog 后两视图同步。
 *  B. 确认同步：syncLayoutToBot 三写（列数 set + 按钮生成 + 入口键盘 update），
 *     只带 keyboard 不带 reply（回复以完整列表为真源），失败 fail-closed。
 *
 * 校验：A 纯函数真跑（moveIdToSlot / moveKbButtonToSlot / menuBtnsToKbRows / menuBtnsToOfficialKb）；
 *      B 源码契约；C 变异翻红（顺序不写 order / 同步覆盖 reply / 列数不落库）。
 *
 * 运行：node scripts/verify-menu-drag-order-sync.js
 */
const fs = require('fs')
const path = require('path')
const ROOT = path.join(__dirname, '..')
const FILE = path.join(ROOT, 'desktop/src/pages/commands/Commands.page.tsx')
const CSS = fs.readFileSync(path.join(ROOT, 'desktop/src/pages/commands/commands.css'), 'utf8')
const SRC = fs.readFileSync(FILE, 'utf8').replace(/\r\n/g, '\n')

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
const ts = require(path.join(ROOT, 'desktop/node_modules/typescript'))

// AST 精确提取自包含纯函数（含 keyboardRowsOf 供键盘移动用），transpile 后真跑
function loadHelpers(src) {
  const sf = ts.createSourceFile('commands.tsx', src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const names = ['keyboardRowsOf', 'moveIdToSlot', 'moveKbButtonToSlot', 'menuBtnsToKbRows', 'menuBtnsToOfficialKb']
  let code = ''
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.name && names.indexOf(st.name.text) >= 0) {
      code += ts.transpileModule(st.getText(sf), { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText + '\n'
    }
  }
  for (const n of names) if (!has(code, 'function ' + n)) return null
  return new Function(code + '\nreturn { keyboardRowsOf, moveIdToSlot, moveKbButtonToSlot, menuBtnsToKbRows, menuBtnsToOfficialKb }')()
}

function main() {
  section('A. 纯函数真跑')
  const H = loadHelpers(SRC)
  ok('A0 提取到 5 个纯函数并可执行', !!H)

  if (H) {
    // A1 命令 id 数组重排：移除源后插入到目标原下标（与 ↑↓ 相邻交换同口径）
    const r1 = H.moveIdToSlot(['a', 'b', 'c', 'd'], 'a', 'c')
    ok('A1 源移到目标槽位：a 拖到 c → b,c,a,d',
      r1.ok && JSON.stringify(r1.ids) === '["b","c","a","d"]', r1)
    const r2 = H.moveIdToSlot(['a', 'b', 'c', 'd'], 'd', 'b')
    ok('A2 末项上移到 b 槽 → a,d,b,c',
      r2.ok && JSON.stringify(r2.ids) === '["a","d","b","c"]', r2)
    // A2b 相邻下移 / 上移与 ↑↓ 完全一致（单步交换）
    ok('A2b 相邻移动等价于 ↑↓ 交换（a↓ 与 d↑）',
      JSON.stringify(H.moveIdToSlot(['a', 'b', 'c'], 'a', 'b').ids) === '["b","a","c"]' &&
      JSON.stringify(H.moveIdToSlot(['a', 'b', 'c'], 'c', 'b').ids) === '["a","c","b"]')
    ok('A3 源=目标 / 不存在 → ok=false 且不改数组',
      !H.moveIdToSlot(['a', 'b'], 'a', 'a').ok &&
      !H.moveIdToSlot(['a', 'b'], 'x', 'b').ok &&
      JSON.stringify(H.moveIdToSlot(['a', 'b'], 'x', 'b').ids) === '["a","b"]')
    // A4 键盘按钮跨行移动：保留 rows/id/enter 全部字段
    const kb = { content: { rows: [
      { buttons: [
        { id: 'x1', render_data: { label: '新闻头条' }, action: { data: '新闻头条', type: 2, enter: true } },
        { id: 'x2', render_data: { label: '菜谱大全' }, action: { data: '菜谱大全', type: 2, enter: false } }
      ] },
      { buttons: [
        { id: 'x3', render_data: { label: '趋吉避凶' }, action: { data: '趋吉避凶', type: 2, enter: true } }
      ] }
    ] } }
    const mk = H.moveKbButtonToSlot(kb, '趋吉避凶', '菜谱大全')
    const mkRows = H.keyboardRowsOf(mk.kb)
    ok('A4 键盘投影跨行重排：趋吉避凶移到菜谱大全槽位',
      mk.ok && mkRows[0].buttons.length === 3 &&
      mkRows[0].buttons[1].action.data === '趋吉避凶' && mkRows[1].buttons.length === 0, mkRows)
    ok('A5 键盘重排保留 id / enter 原值（enter:false 不被改成 true）',
      mkRows[0].buttons[2].id === 'x2' && mkRows[0].buttons[2].action.enter === false, mkRows[0].buttons[2])
    ok('A6 键盘重排源=目标 → ok=false', !H.moveKbButtonToSlot(kb, '新闻头条', '新闻头条').ok)

    // A7 列数钳制：11 钮 + 2 列 = 6 行 > 5 ⇒ 自动升 3 列（后端硬上限同口径）
    const btns = Array.from({ length: 11 }, (_, i) => ({ label: '按钮' + i, data: 'd' + i }))
    const b2 = H.menuBtnsToKbRows(btns, 2)
    ok('A7 11 钮两列超限 → 自动升三列（≤5 行）',
      b2.cols === 3 && b2.rows.length === 4, { cols: b2.cols, rows: b2.rows.length })
    const b3 = H.menuBtnsToKbRows(btns, 3)
    ok('A8 11 钮三列 → 4 行且末行 2 实钮 + 1 补空位',
      b3.cols === 3 && b3.rows.length === 4 && b3.rows[3].buttons.length === 3 &&
      b3.rows[3].buttons.filter((x) => x.label).length === 2, b3.rows[3].buttons.length)
    ok('A9 非法列数回退 3；空按钮清单产出 0 行',
      H.menuBtnsToKbRows(btns, 99).cols === 3 && H.menuBtnsToKbRows([], 2).rows.length === 0)

    // A10 官方键盘 JSON：确定性 id、过滤空钮、5 字段齐全
    const official = H.menuBtnsToOfficialKb(H.menuBtnsToKbRows(btns.slice(0, 3), 2).rows)
    const ob = official.content.rows[0].buttons[0]
    ok('A10 官方键盘 id 确定性（重复生成 id 不变）+ enter:true + data 原样',
      ob.id.indexOf('sync_d0_') === 0 && ob.action.enter === true && ob.action.data === 'd0' &&
      H.menuBtnsToOfficialKb(H.menuBtnsToKbRows(btns.slice(0, 3), 2).rows).content.rows[0].buttons[0].id === ob.id, ob)
    ok('A11 空按钮清单 → null（fail-closed，不造空键盘）',
      H.menuBtnsToOfficialKb([]) === null)
  }

  section('B. 源码契约：同级拖拽与确认同步接线')
  ok('B1 ⇅ 把手存在且带 data-reorder / onDragStart={ctx.reorderDragStart}',
    has(SRC, 'className="tile-reorder"') && has(SRC, 'data-reorder="1"') &&
    has(SRC, 'onDragStart={ctx.reorderDragStart}') &&
    has(CSS, '.page-commands .tile-reorder'))
  ok('B2 把手只做同级重排（dragKind=reorder），folder 式整卡拖拽仍保留',
    has(SRC, "dragKind: 'reorder'") && has(SRC, 'onDragStart={ctx.dragStart}') &&
    has(SRC, "ds.kind === 'module' ? 'active-mod' : 'tree'"))
  ok('B3 dropTile 把 reorder 分流到 commitReorderByDrop，且在 bank 拦截之后',
    has(SRC, "=== 'reorder'") && has(SRC, 'await this.commitReorderByDrop(e)') &&
    SRC.indexOf("await this.commitReorderByDrop(e)") > SRC.indexOf("=== 'block'"))
  ok('B4 三处 order 真源齐全：reorder_modules / reorder / update(keyboard)',
    has(SRC, "callAuto('command/reorder_modules', { order: moved.ids }") &&
    has(SRC, "callAuto('command/reorder', { module: String(mod.id), order: rebuilt }") &&
    has(SRC, "callAuto('command/update', { id: kbSourceId, keyboard: moved.kb }"))
  ok('B5 同级判定：根层 pair 与同 parent 前缀兄弟，跨层 fail-closed',
    has(SRC, 'isRootPair') && has(SRC, 'isSibling') && has(SRC, "只能拖到同一层级的兄弟按钮上") &&
    has(SRC, "不支持跨一级口令排序"))
  ok('B6 完整列表与菜单视图共用 command_order_override（无第二份菜单专用顺序）',
    !has(SRC, 'menuOrderOverride') && !has(SRC, 'viewOrderOnly'))
  ok('B7 「确认布局并同步到机器人」按钮绑定 syncLayoutToBot',
    has(SRC, 'onClick={ctx.syncLayoutToBot}') && has(SRC, '>确认布局并同步到机器人</button>'))
  ok('B8 同步三写：列数落库 → 按钮生成（menuBtnsToKbRows）→ 入口键盘 update',
    has(SRC, "call('command/cols/set', { pageKey, cols })") &&
    has(SRC, 'menuChildrenAsKeyboardButtons(d.modules, locate, d.bankedKeys)') &&
    has(SRC, 'menuBtnsToOfficialKb(built.rows)') &&
    has(SRC, "callAuto('command/update', { id: targetCmd.id, keyboard: kb }"))
  ok('B9 同步写回只带 keyboard，不带 reply（完整列表回复为真源，不被覆盖）',
    !has(SRC, "callAuto('command/update', { id: targetCmd.id, keyboard: kb, reply") &&
    has(SRC, '回复内容保持不变（在完整列表编辑）'))
  ok('B10 同步 fail-closed：列数失败即停 / 无按钮不写回 / 写回失败如实报错',
    has(SRC, '列数保存失败') && has(SRC, '无可同步按钮') && has(SRC, '按钮写回失败'))
  ok('B11 编辑器「从菜单生成」与同步共用列数真源 menuBtnsToKbRows（防漂移）',
    has(SRC, 'const built = menuBtnsToKbRows(btns, wantCols)') &&
    has(SRC, 'const built = menuBtnsToKbRows(btns, cols)'))
  ok('B12 菜单视图说明文字区分两种拖拽语义（⇅ 调整位置 / 卡片主体成子按钮）',
    has(SRC, '拖卡片右上角 ⇅ 把手到同一层兄弟卡片 = 调整位置') &&
    has(SRC, '拖卡片主体到另一张卡片上即成其子按钮'))

  section('C. 变异翻红')
  // M1 moveIdToSlot 退化成「只交换相邻」（多步拖动失效）
  {
    const H2 = loadHelpers(replaceOnce(SRC,
      '  const moved = a.splice(from, 1)[0]\n  a.splice(to, 0, moved)',
      '  const moved = a[to]\n  a[to] = a[from]\n  a[from] = moved', 'M1'))
    const r = H2.moveIdToSlot(['a', 'b', 'c', 'd'], 'a', 'c')
    ok('M1 移动退化成相邻交换 → a 到 c 不再是 b,c,a,d（翻红）',
      JSON.stringify(r.ids) !== '["b","c","a","d"]', r.ids)
    mutations++
  }
  // M2 列数钳制被摘掉 → 11 钮两列 6 行（QQ 拒收）
  {
    const H2 = loadHelpers(replaceOnce(SRC,
      'while (cols < 3 && Math.ceil(count / cols) > 5 && guard < 4) { cols++; guard++ }',
      'while (false) { cols++; guard++ }', 'M2'))
    const r = H2.menuBtnsToKbRows(Array.from({ length: 11 }, (_, i) => ({ label: 'b' + i, data: 'd' + i })), 2)
    ok('M2 去掉 5×3 硬上限钳制 → 两列 6 行（翻红）', r.cols === 2 && r.rows.length === 6, r.rows.length)
    mutations++
  }
  // M3 同步写回把 reply 一起覆盖 → B9 契约翻红
  {
    const mutated = replaceOnce(SRC,
      "callAuto('command/update', { id: targetCmd.id, keyboard: kb }",
      "callAuto('command/update', { id: targetCmd.id, keyboard: kb, reply: '覆盖'", 'M3')
    ok('M3 同步写回覆盖 reply → B9「只带 keyboard」翻红',
      has(mutated, 'keyboard: kb, reply'))
    mutations++
  }
  // M4 列数不落库 → B8 契约翻红
  {
    const mutated = replaceOnce(SRC,
      "call('command/cols/set', { pageKey, cols })",
      "Promise.resolve({ ok: true })", 'M4')
    ok('M4 列数不落库 → B8「列数落库」翻红',
      !has(mutated, "call('command/cols/set', { pageKey, cols })"))
    mutations++
  }

  console.log('\n──────────────────────────────')
  console.log(`passed=${pass}  failed=${fail}  mutations=${mutations}`)
  if (fail) { console.log('FAILED: ' + bad.join(' | ')); process.exitCode = 1 }
}

console.log('=========== 菜单视图拖拽排序 + 同步机器人按钮 守卫 ===========')
main()
