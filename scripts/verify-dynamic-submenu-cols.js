'use strict'
// 守卫：动态投影子菜单列数必须跟随命令库 command_cols 配置（2026-11-19）
// 根因：garden/community/gardenGame 三个子菜单投影模块写死 COLS=3，命令库设两列时
//       QQ 仍回三列。修复：三个 ForBot 出口按 bot_config.command_cols 重排官方键盘。
// 真链路：readCommandCols → colOverrideFor → reflowOfficialToCols（出口重排）
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const RC_PATH = path.join(ROOT, 'server/src/replyCatalog.js')
const SRC = fs.readFileSync(RC_PATH, 'utf8')

let pass = 0, fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (detail !== undefined ? '  → ' + JSON.stringify(detail) : '')) }
}

// ── 纯函数真跑：reflowOfficialToCols ────────────────────────────────────
function loadFn(src, name) {
  const i = src.indexOf('function ' + name + '(')
  if (i < 0) throw new Error('找不到 function ' + name)
  let depth = 0, started = false, end = -1
  for (let j = i; j < src.length; j++) {
    const ch = src[j]
    if (ch === '{') { depth++; started = true }
    else if (ch === '}') { depth--; if (started && depth === 0) { end = j + 1; break } }
  }
  const sandbox = {}
  vm.createContext(sandbox)
  vm.runInContext(src.slice(i, end) + ';this.__fn=' + name, sandbox)
  return sandbox.__fn
}

function official(labels) {
  return {
    content: {
      rows: labels.map((row, r) => ({
        buttons: row.map((l, c) => ({
          id: 'btn_' + r + '_' + c,
          render_data: { label: l },
          action: { data: l === '返回' ? '帮助' : l, type: 2 }
        }))
      }))
    }
  }
}
function colsOf(kb) { return (kb.content.rows || []).map(r => r.buttons.length) }
function labelsOf(kb) { return (kb.content.rows || []).map(r => r.buttons.map(b => b.render_data.label)) }

console.log('\n[A] reflowOfficialToCols 纯函数真跑')
{
  const reflow = loadFn(SRC, 'reflowOfficialToCols')
  // 三列 8 钮 + 返回 → 按 2 列重排，保留顺序，返回独占末行
  const kb3 = official([['a', 'b', 'c'], ['d', 'e', 'f'], ['g', 'h', '返回']])
  const k2 = reflow(kb3, 2)
  ok('A1 三列→两列：每行 ≤2', colsOf(k2).every(n => n <= 2), colsOf(k2))
  ok('A2 顺序保持 a..h + 返回末位',
    JSON.stringify(labelsOf(k2).flat()) === JSON.stringify(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', '返回']),
    labelsOf(k2))
  ok('A3 返回钮为最后一颗', labelsOf(k2).flat().slice(-1)[0] === '返回')
  // 无覆盖原样返回
  ok('A4 无合法覆盖（null）原样返回', reflow(kb3, null) === kb3)
  ok('A5 非法覆盖（5）原样返回', reflow(kb3, 5) === kb3)
  // 单列 3 钮 + 返回
  const k1 = reflow(official([['a', 'b', 'c', '返回']]), 1)
  ok('A6 单列：每行 1 钮', colsOf(k1).every(n => n === 1), colsOf(k1))
  // 官结构坏 → 原样返回
  const bad = { content: { rows: 'bad' } }
  ok('A7 rows 非数组原样返回', reflow(bad, 2) === bad)
}

console.log('\n[B] 5 行硬上限钳制（返回钮在末行不满时并入末行，不独占行）')
{
  const reflow = loadFn(SRC, 'reflowOfficialToCols')
  // 14 功能钮 + 返回：2 列 → 15 钮 / 2 = 8 行 > 5，应提到 3 列（15/3=5 正好）
  const fourteen = []
  for (let i = 0; i < 14; i++) fourteen.push('n' + i)
  const rows14 = []
  for (let i = 0; i < fourteen.length; i += 3) rows14.push(fourteen.slice(i, i + 3))
  rows14.push(['返回'])
  const k = reflow(official(rows14), 2)
  const cs = colsOf(k)
  ok('B1 14 钮选两列 → 自动提升防超 5 行', k.content.rows.length <= 5, { rows: k.content.rows.length, cs })
  ok('B2 全部 15 颗钮不丢失', labelsOf(k).flat().length === 15, labelsOf(k))
  // 🚨 9 功能钮 + 返回（2026-11-19 花园游戏真实场景）：2 列时返回并入末行
  // 共 (9+1)=10 钮 / 2 = 5 行，完全合法。旧判据 ceil(9/2)+1=6 误判超限提到 3 列。
  const nine = []
  for (let i = 0; i < 9; i++) nine.push('f' + i)
  const rows9 = []
  for (let i = 0; i < nine.length; i += 3) rows9.push(nine.slice(i, i + 3))
  rows9.push(['返回'])
  const k9 = reflow(official(rows9), 2)
  const cs9 = colsOf(k9)
  ok('B3 9 钮选两列 → 保持两列（返回并入末行共 5 行）',
    cs9.every(n => n <= 2) && k9.content.rows.length === 5,
    { rows: k9.content.rows.length, cs: cs9 })
  ok('B4 9 钮重排后返回仍在末位', labelsOf(k9).flat().slice(-1)[0] === '返回', labelsOf(k9))
  ok('B5 9 钮全部不丢失', labelsOf(k9).flat().length === 10, labelsOf(k9))
  // 无返回钮时不需要 +1：10 功能钮按 2 列 = 5 行，不该被提到 3 列
  const ten = []
  for (let i = 0; i < 10; i++) ten.push('t' + i)
  const rows10 = []
  for (let i = 0; i < ten.length; i += 3) rows10.push(ten.slice(i, i + 3))
  const k10 = reflow(official(rows10), 2)
  ok('B6 10 钮无返回选两列 → 保持两列', colsOf(k10).every(n => n <= 2) && k10.content.rows.length === 5,
    { rows: k10.content.rows.length, cs: colsOf(k10) })
}

console.log('\n[C] export + 源码结构')
{
  ok('C1 reflowOfficialToCols 已导出', /reflowOfficialToCols,/.test(SRC))
  ok('C2 colOverrideFor 已导出', /colOverrideFor,/.test(SRC))
  ok('C3 garden 出口接了重排', /gardenSubmenu\.project[\s\S]{0,160}reflowOfficialToCols/.test(SRC))
  ok('C4 community 出口接了重排', /communitySubmenu\.project[\s\S]{0,160}reflowOfficialToCols/.test(SRC))
  ok('C5 gardenGame 出口接了重排', /gardenGameSubmenu\.project[\s\S]{0,160}reflowOfficialToCols/.test(SRC))
}

console.log('\n[D] 变异翻红')
{
  const srcD1 = SRC.replace('gardenSubmenu.project(baseKeyboard, st.override, st.customs, st.tree)',
    'gardenSubmenu.project(baseKeyboard, st.override, st.customs, st.tree) /* MUT */')
    .replace('reflowOfficialToCols(kb, await colOverrideFor(db, botAppId, \'menu_garden\'))',
      'kb /* MUT: 去掉 garden 出口重排 */')
  ok('D1 去 garden 出口重排 → C3 断言翻红',
    !/gardenSubmenu\.project[\s\S]{0,160}reflowOfficialToCols/.test(srcD1))
  const srcD2 = SRC.replace('function reflowOfficialToCols(kb, override) {\n  if (!kb || !kb.content',
    'function reflowOfficialToCols(kb, override) {\n  return kb\n  if (!kb || !kb.content')
  const reflow2 = loadFn(srcD2, 'reflowOfficialToCols')
  const kd = reflow2(official([['a', 'b', 'c'], ['d', 'e', 'f'], ['g', 'h', '返回']]), 2)
  ok('D2 reflow 早退 → 仍是三列（翻红）', colsOf(kd).some(n => n === 3), colsOf(kd))
  // 🚨 变异：把新判据改回旧式「返回独占行」判据 → 9 钮被误提到 3 列，B3 翻红
  const srcD3 = SRC.replace('while (cols < 3 && Math.ceil(totalWithBack / cols) > 5 && guard < 4)',
    'while (cols < 3 && Math.ceil(buttons.length / cols) + 1 > 5 && guard < 4)')
  const reflow3 = loadFn(srcD3, 'reflowOfficialToCols')
  const nine3 = []
  for (let i = 0; i < 9; i++) nine3.push('f' + i)
  const rows9b = []
  for (let i = 0; i < nine3.length; i += 3) rows9b.push(nine3.slice(i, i + 3))
  rows9b.push(['返回'])
  const k3 = reflow3(official(rows9b), 2)
  ok('D3 回退旧判据 → 9 钮被误提三列（翻红）', colsOf(k3).some(n => n === 3), colsOf(k3))
}

console.log('\n[E] 真库隔离：garden 出口按 menu_garden=2 重排')
{
  let db
  try {
    db = require(path.join(ROOT, 'server/src/db.js'))
    const rc = require(RC_PATH)
    const run = async () => {
      await db.connect()
      const ctx = { botAppId: '1903406947' }
      const col = await rc.colOverrideFor(db, ctx.botAppId, 'menu_garden')
      ok('E1 真库 menu_garden 配置读到 2', col === 2, col)
      const cmd = rc.matchCommand('菜单 花园助手')
      const kb = await rc.gardenKeyboardForBot(db, ctx, cmd && cmd.keyboard)
      const cs = colsOf(kb)
      ok('E2 真库 garden 出口每行 ≤2', cs.length > 0 && cs.every(n => n <= 2), cs)
      ok('E3 真库返回钮仍在末位', labelsOf(kb).flat().slice(-1)[0].indexOf('返回主菜单') >= 0, labelsOf(kb))
      // 🚨 花园游戏 9 钮真库出口必须保持两列（软件设两列、QQ 不能三列）
      const gg = rc.matchCommand('花园游戏')
      const kbgg = await rc.gardenGameKeyboardForBot(db, ctx, gg && gg.keyboard)
      const csgg = colsOf(kbgg)
      ok('E4 真库 gardenGame 出口保持两列（9 钮+返回=5 行）',
        csgg.length > 0 && csgg.every(n => n <= 2), csgg)
      process.exit(fail ? 1 : 0)
    }
    run().catch(e => { ok('E-真库', false, e.message); process.exit(1) })
  } catch (e) {
    ok('E-加载', false, e.message)
    process.exit(1)
  }
}
