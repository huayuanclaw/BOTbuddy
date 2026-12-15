'use strict'
/**
 * QQ 主菜单键盘「跟随命令库菜单视图根级列数」守卫（真跑 + 变异翻红，2026-11-18）
 * ────────────────────────────────────────────────────────────────────────
 * 背景 bug：命令库菜单视图把主菜单（根级）设成 2 列并「从菜单生成」保存后，QQ 端
 *   主菜单仍是 3 列。根因：lookupTemplate.finalize 对主菜单 slot 无条件用
 *   mainMenuKeyboardForBot 动态键盘覆盖用户保存的键盘；而该动态键盘的生成器
 *   menuCatalog._mainMenuKeyboardFromNodes 写死 i += 3，从不读命令库根级列数
 *   （bot_config.command_cols.colsByPath['__root__']）——子菜单有 reflowKeyboardToCols
 *   跟随列数，主菜单这条链漏了。
 *
 * 本守卫锁死：
 *   A. 源码契约：menuCatalog 有 resolveMainMenuCols 且 _mainMenuKeyboardFromNodes 用它；
 *      replyCatalog.mainMenuKeyboardForBot 读 __root__ 并透传第 6 参。
 *   B. menuCatalog.mainMenuKeyboardForOrder 真跑：10 钮传 2 → 每行 2；传 1 → 每行 1；
 *      传 3 → 3,3,3,1；不传 / 非法 → 默认 3；15 钮 + cols=2 超 5 行 → 提升到 3 列。
 *   C. replyCatalog.mainMenuKeyboardForBot 真跑（mock db）：__root__=2 → 每行 2 钮；
 *      无配置 / 读库异常 → 回退 3 列，绝不打空。
 *   D. 变异翻红：M1 replyCatalog 不读 __root__；M2 menuCatalog 写死 3；M3 去掉 5 行提升。
 *
 * 运行：node scripts/verify-mainmenu-root-cols.js
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const MENU_SRC = fs.readFileSync(path.join(ROOT, 'server/src/data/menuCatalog.js'), 'utf8')
const REPLY_SRC = fs.readFileSync(path.join(ROOT, 'server/src/replyCatalog.js'), 'utf8')

let pass = 0, fail = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  [ok] ' + name) }
  else { fail++; bad.push(name); console.log('  [FAIL] ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 300))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }
function replaceOnce(src, from, to, label) {
  const i = src.indexOf(from)
  if (i < 0) throw new Error('变异锚点未找到: ' + label)
  if (src.indexOf(from, i + 1) >= 0) throw new Error('变异锚点不唯一: ' + label)
  return src.slice(0, i) + to + src.slice(i + from.length)
}
function evalModule(src) {
  const mod = { exports: {} }
  new Function('require', 'module', 'exports', '__filename', '__dirname', src)(
    id => require(require.resolve(id, { paths: [path.join(ROOT, 'server/src')] })),
    mod, mod.exports, __filename, ROOT)
  return mod.exports
}
function colsOf(kb) {
  const rows = (kb && kb.content && Array.isArray(kb.content.rows)) ? kb.content.rows : []
  return rows.map(r => (r.buttons || []).length)
}
function labelsOf(kb) {
  return ((kb && kb.content && kb.content.rows) || []).flatMap(r => (r.buttons || []).map(b => (b.render_data && b.render_data.label) || ''))
}

// 真库形态：15 内置禁用 5 个（join/local_garden/hotsearch/lunar/number）→ 10 钮，
// moduleOrder 挑出这 10 个并按软件菜单视图顺序排列（与截图一致）。
const TEN_ORDER = ['menu_news', 'menu_poetry', 'menu_health', 'menu_recipe', 'menu_dream',
  'menu_garden', 'menu_community', 'menu_group_tools', 'menu_disease', 'menu_help']
const TEN_DISABLE = ['menu_join', 'menu_local_garden', 'menu_hotsearch', 'menu_lunar', 'menu_number']
function tenNodeKb(menu, cols) {
  return menu.mainMenuKeyboardForOrder(TEN_ORDER, TEN_DISABLE, [], {}, [], cols)
}

function runA() {
  section('A. 源码契约')
  ok('A1 menuCatalog 定义 resolveMainMenuCols 且按 5 行上限提升',
    /function resolveMainMenuCols\(n, override\)/.test(MENU_SRC) &&
    /Math\.ceil\(n \/ cols\) > 5/.test(MENU_SRC))
  ok('A2 _mainMenuKeyboardFromNodes 接收列数并用它排版（非写死 3）',
    /function _mainMenuKeyboardFromNodes\(nodes, colsOverride\)/.test(MENU_SRC) &&
    /resolveMainMenuCols\(nodes\.length, colsOverride\)/.test(MENU_SRC) &&
    /i \+= cols/.test(MENU_SRC))
  ok('A3 mainMenuKeyboardForOrder 接收并透传 colsOverride',
    /function mainMenuKeyboardForOrder\([^)]*colsOverride\)/.test(MENU_SRC) &&
    /_mainMenuKeyboardFromNodes\(nodes, colsOverride\)/.test(MENU_SRC))
  ok('A4 replyCatalog.mainMenuKeyboardForBot 读 __root__ 并透传第 6 参',
    /readCommandCols\(db, botAppId\)\)\['__root__'\]/.test(REPLY_SRC) &&
    /mainMenuKeyboardForOrder\(moduleOrder, disabled, userMods, cmdNameById, nested, rootCols\)/.test(REPLY_SRC))
}

function runB() {
  section('B. menuCatalog.mainMenuKeyboardForOrder 列数真跑')
  const menu = evalModule(MENU_SRC)
  const kbC2 = tenNodeKb(menu, 2)
  ok('B1 10 钮 + cols=2 → 5 行每行 2 钮', colsOf(kbC2).join(',') === '2,2,2,2,2', colsOf(kbC2))
  const kbC1 = tenNodeKb(menu, 1)
  ok('B2 10 钮 + cols=1 超 5 行 → 提升到 2 列', colsOf(kbC1).join(',') === '2,2,2,2,2', colsOf(kbC1))
  const kbC3 = tenNodeKb(menu, 3)
  ok('B3 10 钮 + cols=3 → 4 行（末行 1 钮）', colsOf(kbC3).join(',') === '3,3,3,1', colsOf(kbC3))
  const kbDef = menu.mainMenuKeyboardForOrder([], [], [], {}, [])
  ok('B4 不传列数 → 默认 3 列 15 钮（零回归）', colsOf(kbDef).join(',') === '3,3,3,3,3', colsOf(kbDef))
  const kbBad = tenNodeKb(menu, 9)
  ok('B5 非法列数 → 回退 3 列', colsOf(kbBad).join(',') === '3,3,3,1', colsOf(kbBad))
  const kbOver = menu.mainMenuKeyboardForOrder([], [], [], {}, [], 2)
  ok('B6 15 钮 + cols=2 超 5 行 → 自动提升到 3 列（QQ 硬上限）',
    colsOf(kbOver).join(',') === '3,3,3,3,3', colsOf(kbOver))
  const lb = labelsOf(kbC2)
  ok('B7 改列数不改变按钮顺序（首新闻/尾使用说明）',
    lb.length === 10 && lb[0].indexOf('新闻头条') >= 0 && lb[9].indexOf('使用说明') >= 0, lb)
}

async function runC() {
  section('C. replyCatalog.mainMenuKeyboardForBot 读列数真跑')
  const rc = evalModule(REPLY_SRC)
  const orderRow = { botAppId: 'bot1', type: 'command_order_override', moduleOrder: TEN_ORDER, disabledModules: TEN_DISABLE }
  const colsRow = { botAppId: 'bot1', type: 'command_cols', colsByPath: { __root__: 2 } }
  const db = { collection: () => ({ findOne: async (q) => {
    if (q.type === 'command_order_override') return orderRow
    if (q.type === 'command_cols') return colsRow
    return null
  }, find: () => ({ toArray: async () => [] }) }) }
  const kb = await rc.mainMenuKeyboardForBot(db, { botAppId: 'bot1' })
  ok('C1 __root__=2 → QQ 主菜单每行 2 钮', colsOf(kb).join(',') === '2,2,2,2,2', colsOf(kb))
  const dbNoCols = { collection: () => ({ findOne: async (q) => q.type === 'command_order_override' ? orderRow : null, find: () => ({ toArray: async () => [] }) }) }
  const kbNo = await rc.mainMenuKeyboardForBot(dbNoCols, { botAppId: 'bot1' })
  ok('C2 无 command_cols 配置 → 回退 3 列', colsOf(kbNo).join(',') === '3,3,3,1', colsOf(kbNo))
  const dbBad = { collection: () => { throw new Error('db down') } }
  const kbBadDb = await rc.mainMenuKeyboardForBot(dbBad, { botAppId: 'bot1' })
  ok('C3 读库异常 → 回退默认 15 钮 3 列不空', colsOf(kbBadDb).join(',') === '3,3,3,3,3', colsOf(kbBadDb))
}

async function runD() {
  section('D. 变异翻红')
  const orderRow = { botAppId: 'bot1', type: 'command_order_override', moduleOrder: TEN_ORDER, disabledModules: TEN_DISABLE }
  const colsRow = { botAppId: 'bot1', type: 'command_cols', colsByPath: { __root__: 2 } }
  const db = { collection: () => ({ findOne: async (q) => q.type === 'command_cols' ? colsRow : (q.type === 'command_order_override' ? orderRow : null), find: () => ({ toArray: async () => [] }) }) }

  const m1src = replaceOnce(REPLY_SRC,
    "try { rootCols = (await readCommandCols(db, botAppId))['__root__'] } catch (e) { /* 退回默认 3 列 */ }",
    "rootCols = 0", 'reply rootCols')
  ok('M1 变异已注入', m1src !== REPLY_SRC)
  const rcM1 = evalModule(m1src)
  ok('M1 不读 __root__ → 回 3 列（翻红）', colsOf(await rcM1.mainMenuKeyboardForBot(db, { botAppId: 'bot1' })).join(',') === '3,3,3,1')

  const m2src = replaceOnce(MENU_SRC,
    'const cols = resolveMainMenuCols(nodes.length, colsOverride)', 'const cols = 3', 'menu cols')
  ok('M2 变异已注入', m2src !== MENU_SRC)
  const kb2 = evalModule(m2src).mainMenuKeyboardForOrder(TEN_ORDER, TEN_DISABLE, [], {}, [], 2)
  ok('M2 写死 3 列 → cols=2 失效回 3 列（翻红）', colsOf(kb2).join(',') === '3,3,3,1', colsOf(kb2))

  const m3src = replaceOnce(MENU_SRC,
    'while (cols < 3 && Math.ceil(n / cols) > 5 && guard < 4) { cols++; guard++ }',
    '// 提升逻辑被移除', '5-row bump')
  ok('M3 变异已注入', m3src !== MENU_SRC)
  const kb3 = evalModule(m3src).mainMenuKeyboardForOrder([], [], [], {}, [], 2)
  ok('M3 去掉提升 → 15 钮 2 列撑 8 行（翻红）', colsOf(kb3).length === 8, colsOf(kb3))
}

;(async () => {
  runA(); runB(); await runC(); await runD()
  console.log('\n──────────────────────────────')
  console.log('pass=' + pass + '  fail=' + fail)
  if (bad.length) console.log('FAILED: ' + bad.join(' | '))
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error('GUARD ERROR:', e && e.stack || e); process.exit(2) })
