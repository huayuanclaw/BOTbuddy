/**
 * 命令库列数真链路守卫（真跑 + 静态锚点）
 * ─────────────────────────────────────────────────────────
 * 真链路定义：命令库某模块页设几列 → 落库 bot_config.type='command_cols'.colsByPath[moduleId]
 * → QQ 子菜单 builder 按 moduleId 读取覆盖并重排内联键盘。
 *
 * 本软件（桌面端 + 自托管 server）的实时链路落在 server/src：
 *   - 内置菜单分类子菜单：qqGateway.js 分类分支 → replyCatalog.categoryKeyboardForBot(db, catalogCtx, cat)
 *   - 用户自建模块子菜单：qqGateway.js → replyCatalog.userModuleMenuForBot(db, ctx, text)
 *   - 落库读写：actions/commands.js 的 command/cols/get|set（写 MongoDB bot_config）
 * 注意：cloudfunctions/ 是旧部署残留，未被 server/src 或 desktop/src 引用，不属本软件运行时。
 *
 * 本守卫分层固化，防止「两端默认对齐」假绿：
 *   A. 真跑 categoryKeyboardForBot（实时链路实际调用的函数）经假 db 验证「读 command_cols → 重排」；
 *   B. 真跑 userModuleMenuForBot 覆盖 + 用 server 端 reflowKeyboardToCols/resolveSubmenuCols 跑 8 例
 *      （含 5 行 × 3 列硬上限钳制），并断言总列数一致；
 *   C. 静态锚点：commands.js 注册 command/cols/get|set 与落库 type、replyCatalog 导出
 *      categoryKeyboardForBot + userModuleMenuForBot 读 command_cols、qqGateway 分类分支调用
 *      categoryKeyboardForBot(db, catalogCtx, cat)、前端 menuPageKey 对齐 + 持久化调用；
 *   D. 前端 menuPageKey 逻辑复刻真跑（模块顶级页返回 moduleId，与 builder 对齐）。
 *
 * 运行：node server/scripts/verify-command-cols-linkage.js
 */

const fs = require('fs')
const path = require('path')
const reply = require('../src/replyCatalog')
const menu = require('../src/data/menuCatalog')

let pass = 0
let fail = 0
function ok(cond, label) {
  if (cond) { pass++ } else { fail++; console.error('  ✗ ' + label) }
}
function eq(a, b, label) {
  ok(a === b, label + '（期望 ' + JSON.stringify(b) + '，实得 ' + JSON.stringify(a) + '）')
}

// ── 假 db（内存模式兼容 findOne，按等值匹配） ──────────────
function makeDb(docs) {
  function match(doc, q) {
    for (const k of Object.keys(q)) if (doc[k] !== q[k]) return false
    return true
  }
  return {
    collection(name) {
      const rows = docs[name] || []
      return {
        findOne: async (q) => rows.find(r => match(r, q)) || null,
        find: (q) => ({ toArray: async () => rows.filter(r => match(r, q)) }),
        countDocuments: async (q) => rows.filter(r => match(r, q)).length
      }
    }
  }
}

async function main() {
  const ctx = { nick: '小明', botAppId: 'bot-1' }

  // ── A. 真跑 categoryKeyboardForBot（实时链路实际调用）──────
  const dreamCmd = '周公解梦'
  const dreamMid = menu.MAIN_L1_MODULE_ID[dreamCmd] || dreamCmd
  eq(dreamMid, 'menu_dream', 'A0 周公解梦 moduleId === menu_dream')

  const cat = reply.categoryByCmd(dreamCmd)
  ok(cat && Array.isArray(cat.keyboard), 'A1 分类键盘存在')
  const origShape = cat && cat.keyboard.map(r => r.length).join(',')

  // 无覆盖：原键盘原样返回（真链路语义：命令库没设列数就不干预）
  const rNo = await reply.categoryKeyboardForBot(makeDb({}), ctx, cat)
  ok(rNo && rNo.keyboard, 'A2 无覆盖返回原键盘')
  eq(rNo.keyboard.map(r => r.length).join(','), origShape, 'A2 无覆盖 → 原键盘保持（不重排）')

  // 覆盖 2 列：4 内容钮按 2 列重排 → [2,2] + 返回行[1] = [2,2,1]
  const db2 = makeDb({ bot_config: [{ botAppId: 'bot-1', type: 'command_cols', colsByPath: { menu_dream: 2 } }] })
  const r2 = await reply.categoryKeyboardForBot(db2, ctx, cat)
  if (r2 && Array.isArray(r2.keyboard)) {
    eq(r2.keyboard.map(r => r.length).join(','), '2,2,1', 'A3 覆盖 2 列 → [2,2,1]')
  } else { fail++; console.error('  ✗ A3 keyboard 缺失') }

  // 覆盖 3 列：4 内容钮按 3 列重排 → [3,1] + 返回行[1] = [3,1,1]
  const db3 = makeDb({ bot_config: [{ botAppId: 'bot-1', type: 'command_cols', colsByPath: { menu_dream: 3 } }] })
  const r3 = await reply.categoryKeyboardForBot(db3, ctx, cat)
  if (r3 && Array.isArray(r3.keyboard)) {
    eq(r3.keyboard.map(r => r.length).join(','), '3,1,1', 'A4 覆盖 3 列 → [3,1,1]')
  } else { fail++; console.error('  ✗ A4 keyboard 缺失') }

  // botAppId 隔离：覆盖写在 bot-2，bot-1 读取必须不命中（退回原键盘，不串号）
  const dbIso = makeDb({ bot_config: [{ botAppId: 'bot-2', type: 'command_cols', colsByPath: { menu_dream: 3 } }] })
  const rIso = await reply.categoryKeyboardForBot(dbIso, ctx, cat)
  if (rIso && Array.isArray(rIso.keyboard)) {
    eq(rIso.keyboard.map(r => r.length).join(','), origShape, 'A5 botAppId 隔离：bot-1 读不到 bot-2 的 3 列覆盖')
  } else { fail++; console.error('  ✗ A5 keyboard 缺失') }

  // 异常回退：db 缺失 / botAppId 空 → 返回原键盘，绝不打空
  const rSafe = await reply.categoryKeyboardForBot(null, ctx, cat)
  eq(rSafe.keyboard.map(r => r.length).join(','), origShape, 'A6 db 缺失安全回退原键盘')
  const rSafe2 = await reply.categoryKeyboardForBot(makeDb({}), { nick: '' }, cat)
  eq(rSafe2.keyboard.map(r => r.length).join(','), origShape, 'A7 botAppId 空安全回退原键盘')

  // ── B. server 端算法真跑 8 例（含 5 行 × 3 列钳制）───────
  function shortRows(n) {
    const rows = []
    for (let i = 0; i < n; i += 3) {
      rows.push(Array.from({ length: Math.min(3, n - i) }, (_, k) => ({ label: 'c' + (i + k), data: 'd' })))
    }
    rows.push([{ label: '⬅️ 返回主菜单', data: '帮助' }])
    return rows
  }
  function sOut(n, override) { return reply.reflowKeyboardToCols(shortRows(n), override).map(r => r.length) }

  const cases = [
    { n: 3, override: 2, exp: '2,1,1' },
    { n: 3, override: 3, exp: '3,1' },
    { n: 9, override: 2, exp: '3,3,3,1' },   // 9 钮选 2 列 → 钳制 3 列（否则 6 行超 5）
    { n: 5, override: 1, exp: '2,2,1,1' },   // 5 钮选 1 列 → 钳制 2 列
    { n: 4, override: 1, exp: '1,1,1,1,1' }, // 4 钮选 1 列 → 保持 1 列（恰 5 行）
    { n: 4, override: 0, exp: '2,2,1' },     // 无覆盖（0）→ 默认 2 列
    { n: 12, override: 0, exp: '3,3,3,3,1' },// 无覆盖 12 钮 → 默认 3 列
    { n: 3, override: 2, exp: '2,1,1' }      // 与 A2 同源交叉验证
  ]
  for (let i = 0; i < cases.length; i++) {
    const c = cases[i]
    eq(sOut(c.n, c.override).join(','), c.exp, 'B' + (i + 1) + ' 算法 n=' + c.n + ' override=' + c.override)
  }
  let maxRows = 0
  for (const c of cases) maxRows = Math.max(maxRows, sOut(c.n, c.override).length)
  ok(maxRows <= 5, 'B9 重排后总行数 <= 5（实际 ' + maxRows + '）')

  // userModuleMenuForBot 同样读 command_cols（实时链路另一支）
  const dbU = makeDb({
    bot_config: [{ botAppId: 'bot-1', type: 'command_cols', colsByPath: { menu_star: 1 } }],
    bot_modules: [{ id: 'menu_star', name: '星座助手', enabled: true, botAppId: 'bot-1' }],
    custom_commands: [
      { module: 'menu_star', label: 'a', data: 'a', enabled: true, botAppId: 'bot-1' },
      { module: 'menu_star', label: 'b', data: 'b', enabled: true, botAppId: 'bot-1' },
      { module: 'menu_star', label: 'c', data: 'c', enabled: true, botAppId: 'bot-1' },
      { module: 'menu_star', label: 'd', data: 'd', enabled: true, botAppId: 'bot-1' }
    ]
  })
  const um = await reply.userModuleMenuForBot(dbU, ctx, '星座助手')
  ok(um && um.keyboard && um.keyboard.content && Array.isArray(um.keyboard.content.rows),
    'A8 userModuleMenuForBot 返回官方键盘结构')
  if (um && um.keyboard && um.keyboard.content) {
    const shapes = um.keyboard.content.rows.map(r => r.buttons.length).join(',')
    // userModuleMenuForBot 自己拼行、不追加返回行；设 1 列 → 4 钮各占一行 = [1,1,1,1]
    // （默认应为 2 列 [2,2]），证明 command_cols 覆盖已读取并生效。
    eq(shapes, '1,1,1,1', 'A8 自建模块 menu_star 设 1 列 → 4 钮单列 [1,1,1,1]（验证 command_cols 生效）')
  } else { fail++; console.error('  ✗ A8 keyboard 缺失') }

  // ── C. 静态锚点：落库 / 调用点（仅 server/src + desktop/src 实时链路）──
  const cmdSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'actions', 'commands.js'), 'utf8')
  eq((cmdSrc.match(/reg\('command\/cols\/get'/g) || []).length, 1, 'C1 command/cols/get 注册 1 处')
  eq((cmdSrc.match(/reg\('command\/cols\/set'/g) || []).length, 1, 'C2 command/cols/set 注册 1 处')
  ok(cmdSrc.indexOf("type: 'command_cols'") >= 0, 'C3 commands 落库 type=command_cols')
  ok(cmdSrc.indexOf('payload.colsByPath') >= 0 && cmdSrc.indexOf('payload.pageKey') >= 0, 'C4 cols/set 支持整体 colsByPath 与单条 pageKey+cols')

  const rcSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'replyCatalog.js'), 'utf8')
  ok(rcSrc.indexOf('async function categoryKeyboardForBot') >= 0, 'C5 replyCatalog 含 categoryKeyboardForBot')
  ok(rcSrc.indexOf('categoryKeyboardForBot,') >= 0, 'C6 replyCatalog 导出 categoryKeyboardForBot')
  ok(rcSrc.indexOf('readCommandCols(db, botAppId)') >= 0, 'C7 userModuleMenuForBot 读 command_cols（实时链路）')

  const gwSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'qqGateway.js'), 'utf8')
  ok(gwSrc.indexOf('await replyCatalog.categoryKeyboardForBot(db, catalogCtx, cat)') >= 0,
    'C8 qqGateway 分类分支调用 categoryKeyboardForBot（实时链路接驳）')

  const feSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'desktop', 'src', 'pages', 'commands', 'Commands.page.tsx'), 'utf8')
  ok(feSrc.indexOf("if (last && last.moduleId && !last.key) return String(last.moduleId)") >= 0,
    'C9 前端 menuPageKey 模块顶级页返回 moduleId（与 builder 对齐）')
  ok(feSrc.indexOf("call('command/cols/get'") >= 0, 'C10 前端 loadCatalog 拉取 colsByPath')
  ok(feSrc.indexOf("call('command/cols/set'") >= 0, 'C11 前端 switchCols 持久化列数')

  // ── D. 前端 menuPageKey 逻辑复刻真跑 ─────────────────────
  function menuPageKey(navPath) {
    const np = navPath || []
    if (!np.length) return '__root__'
    const last = np[np.length - 1]
    if (typeof last === 'string') return last
    if (last && last.moduleId && !last.key) return String(last.moduleId)
    return String(last.moduleId || '') + '::' + String(last.key || last.label || '')
  }
  eq(menuPageKey([{ moduleId: 'menu_dream', key: '', label: '周公解梦' }]), 'menu_dream', 'D1 模块顶级页 → moduleId（对齐 bot_config key）')
  eq(menuPageKey([{ moduleId: 'menu_dream', key: 'k1', label: '子项' }]), 'menu_dream::k1', 'D2 子页 → 复合 key')
  eq(menuPageKey([]), '__root__', 'D3 空路径 → __root__')
  eq(menuPageKey(['字符串路径']), '字符串路径', 'D4 字符串路径原样返回')

  console.log('=== ' + pass + ' 通过 / ' + fail + ' 失败 ===')
  if (fail > 0) process.exit(1)
}

main().catch((e) => {
  fail++
  console.error('  ✗ 守卫脚本异常：' + (e && e.stack || e))
  console.log('=== ' + pass + ' 通过 / ' + fail + ' 失败 ===')
  process.exit(1)
})
