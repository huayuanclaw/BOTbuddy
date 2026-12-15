/**
 * 守卫：定时触发器的「到点判定」必须与触发频率解耦（2026-10-23）
 * ─────────────────────────────────────────────────────────────
 * 背景（线上风险，非假想）：
 *   qq-bot-scheduler 的 `runScheduledTasks`（用户自定义定时群发）原来写的是
 *       if (Number(tHour) !== now.getHours() || Number(tMin) !== now.getMinutes()) { skipped.push(...); continue }
 *   这是**精确分钟匹配**，只在「触发器恰好每分钟一次」时成立。
 *   2026-10-23 为了让个人版额度（20 万次/月）撑住 `-501003 exceed request limit`，
 *   把触发器从 `0 * /1 * * * * *` 降到 `0 * /5 * * * * *`。
 *   若不改判定，所有「分钟数不是 5 的倍数」的任务（如 08:03）将**永久静默漏发**，
 *   且 skipped 里只有 _id —— 现场根本看不出「是没到点还是被丢了」，用户只会觉得「定时没用」。
 *
 * 锁死：
 *   A 源码层：到点判定必须走纯函数 `_taskDueOf`；不得退回精确分钟匹配；去重键必须是计划时刻；
 *            星期判定必须取计划时刻那天的星期；missed 明细必须进返回。
 *   B 行为层：把 `_taskDueOf` 从源码里抠出来 `vm.runInNewContext` **真跑**，
 *            用真实时间样本跑满一天，断言「5 分钟触发器与 1 分钟触发器的发射次数完全一致」。
 *            （正则断言锁不住这种东西，必须真跑源码喂真实样本 —— 见 MEMORY.md ①）
 *
 * 运行：node scripts/verify-scheduler-due-match.js   （退出码 0 = 全通过）
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const SRC_FILE = path.join(ROOT, 'cloudfunctions', 'qq-bot-scheduler', 'index.js')
const raw = fs.readFileSync(SRC_FILE, 'utf8')
if (!raw.trim()) throw new Error('空文件：' + SRC_FILE)

let pass = 0, fail = 0
function check(label, cond, detail) {
  if (cond) { pass++; console.log('  ✅ ' + label) }
  else { fail++; console.log('  ❌ ' + label + (detail ? '  → ' + detail : '')) }
}
function section(t) { console.log('\n' + t) }

// ── 剔注释：逐行状态机 ──────────────────────────────────────────
// 🚨 不能用 `/\/\*[\s\S]*?\*\//` 一把梭：源码里只要有一个**未配对**的 `/*`（字符串/正则字面量里常见），
//    它会从那里一路吃到文件末尾，把中间要检查的代码全删掉 ⇒ 负向锁恒真（假绿）。
//    本文件恰好「注释里写了旧写法」，所以负向锁**必须先剔注释**，否则会被自己的警示注释骗过。
function stripComments(src) {
  let out = ''
  let i = 0
  let inBlock = false
  let inLine = false
  let quote = null
  while (i < src.length) {
    const c = src[i]
    const n = src[i + 1]
    if (inBlock) {
      if (c === '*' && n === '/') { inBlock = false; i += 2; continue }
      if (c === '\n') out += '\n'   // 保留行号结构
      i++
      continue
    }
    if (inLine) {
      if (c === '\n') { inLine = false; out += '\n' }
      i++
      continue
    }
    if (quote) {
      out += c
      if (c === '\\') { out += (n || ''); i += 2; continue }
      if (c === quote) quote = null
      i++
      continue
    }
    if (c === '/' && n === '/') { inLine = true; i += 2; continue }
    if (c === '/' && n === '*') { inBlock = true; i += 2; continue }
    if (c === '"' || c === "'" || c === '`') { quote = c; out += c; i++; continue }
    out += c
    i++
  }
  return out
}
const code = stripComments(raw)
// 自证：剔后必须仍占原文大部分（防剔太狠把代码删光），且确实剔掉了足量注释（防根本没剔）
const keptRatio = code.length / raw.length
check('A0 剔注释自证：剔后 ≥ 原文 60% 且剔除 > 5000（' + code.length + '/' + raw.length +
  ' = ' + (keptRatio * 100).toFixed(1) + '% ，剔掉 ' + (raw.length - code.length) + '）',
  keptRatio >= 0.6 && (raw.length - code.length) > 5000)
check('A0b 负向锁不会被自身注释骗过：原文含旧写法片段，剔注释后不含',
  /now\.getMinutes\(\)/.test(raw) && !/!==\s*now\.getMinutes\(\)/.test(code))

// ── 提取整段 function（按列 0 的 } 收尾，正确处理字符串/模板里的括号）──
// 🚨 必须从「函数体开括号」起算：签名带默认对象时参数里的 } 会立刻把 depth 归零。
function extractFn(src, name) {
  const re = new RegExp('function\\s+' + name + '\\s*\\([^)]*\\)\\s*\\{')
  const m = re.exec(src)
  if (!m) return ''
  let i = m.index + m[0].length - 1, depth = 0, inStr = null, esc = false
  for (; i < src.length; i++) {
    const c = src[i]
    if (inStr) {
      if (esc) { esc = false; continue }
      if (c === '\\') { esc = true; continue }
      if (c === inStr) inStr = null
      continue
    }
    if (c === '"' || c === "'" || c === '`') { inStr = c; continue }
    if (c === '{') depth++
    else if (c === '}') { depth--; if (depth === 0) return src.slice(m.index, i + 1) }
  }
  return ''
}
// 提取 const NAME = <数值>
function extractConstNum(src, name) {
  const m = new RegExp('const\\s+' + name + '\\s*=\\s*(-?\\d+(?:\\.\\d+)?)').exec(src)
  return m ? Number(m[1]) : NaN
}

section('A 源码层：到点判定与触发频率解耦')

const graceMin = extractConstNum(code, 'TASK_GRACE_MIN')
check('A1 TASK_GRACE_MIN 存在且 ≥ 5（必须 ≥ 触发器间隔，否则 5 分钟一格仍然会漏）',
  Number.isFinite(graceMin) && graceMin >= 5, 'grace=' + graceMin)

const dueFn = extractFn(code, '_taskDueOf')
check('A2 纯函数 _taskDueOf 存在且非空（' + dueFn.length + ' 字符）', dueFn.length > 300)

const ymdFn = extractFn(code, '_ymdOf')
check('A3 辅助纯函数 _ymdOf 存在', ymdFn.length > 0)

// 纯函数必须被主循环真调用，而不是「定义了但没人用」。
// 🚨 只在 runScheduledTasks 函数体内数，不能在全文数：函数定义 `function _taskDueOf(t, now) {`
//    本身就命中 `_taskDueOf(t, now)`，全文计数会白送一次 ⇒ 断言恒 ≥1（本轮踩到）。
const runFn = extractFn(code, 'runScheduledTasks')
check('A4 runScheduledTasks 存在且非空（' + runFn.length + ' 字符）', runFn.length > 3000)
const callTimes = (runFn.match(/_taskDueOf\(t,\s*now\)/g) || []).length
check('A4b runScheduledTasks 真调用 _taskDueOf(t, now) 且只调 1 次',
  callTimes === 1, '次数=' + callTimes)

// 负向锁：不得退回精确分钟匹配（剔注释后扫）
check('A5 负向锁：源码（剔注释后）不得出现「精确等于当前分钟」',
  !/Number\(\s*tMin\s*\)\s*!==\s*now\.getMinutes\(\)/.test(code) &&
  !/Number\(\s*tHour\s*\)\s*!==\s*now\.getHours\(\)/.test(code))
check('A5b 负向锁：不得出现 t.hour/t.minute 与 getHours()/getMinutes() 的等值比较',
  !/(t\.hour|tHour)\s*===?\s*now\.getHours\(\)/.test(code) &&
  !/(t\.minute|tMin)\s*===?\s*now\.getMinutes\(\)/.test(code))

// 正向往：必须用「已过容差」而不是「等于」
check('A6 容差判定存在：lateToday >= 0 && lateToday <= TASK_GRACE_MIN',
  /lateToday\s*>=\s*0\s*&&\s*lateToday\s*<=\s*TASK_GRACE_MIN/.test(dueFn))
check('A7 跨零点补发存在：duePrev 由 dueToday - 86400000 得出',
  /duePrev\s*=\s*new Date\(dueToday\.getTime\(\)\s*-\s*86400000\)/.test(dueFn))

// 去重键必须是「计划日期 + 计划时刻」，绝不能是当前分钟
check('A8 去重键由计划时刻拼出（_ymdOf(dueAt) + tHour + tMin）',
  /_ymdOf\(dueAt\)\s*\+\s*' '\s*\+\s*tHour\s*\+\s*':' \+ \s*tMin|_ymdOf\(dueAt\)[\s\S]{0,40}tHour[\s\S]{0,20}tMin/.test(dueFn))
check('A9 写库用的是 runKey（不是当前分钟键 hmKey）',
  /lastRunKey:\s*runKey\b/.test(code) && !/lastRunKey:\s*hmKey\b/.test(code))

// 星期判定必须取计划时刻那天的星期（跨零点时昨天才是对的）
check('A10 星期判定取 dueAt.getDay()',
  /wds\.indexOf\(dueAt\.getDay\(\)\s*\|\|\s*7\)/.test(code))

// 漏发必须留痕：missed 进返回，不能只剩一个数字
check('A11 missed 明细进返回（不能只回 skipped 计数）',
  /return\s*\{\s*fired,\s*skipped:\s*skipped\.length,\s*missed\s*\}/.test(code))
check('A12 超容差时写入 missed（含 plan / lateMin）',
  /missed\.push\(\{\s*id:\s*t\._id,\s*plan:[\s\S]{0,60}lateMin:\s*dsc\.lateMin/.test(code))

section('B 行为层：vm 真跑 _taskDueOf，喂真实时间样本')

// 组装一个只含纯函数的最小上下文（补齐它引用的模块级常量），真跑源码而不是复述逻辑
const sandbox = { TASK_GRACE_MIN: graceMin }
vm.createContext(sandbox)
vm.runInContext(ymdFn + '\n' + dueFn + '\nthis.__due = _taskDueOf;', sandbox)
const due = sandbox.__due
check('B0 纯函数从源码加载成功', typeof due === 'function')

const p2 = n => String(n).padStart(2, '0')
const fmt = d => d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()) +
  ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes())

// 模拟真实运行：固定频率的触发器，任务自带去重键（lastRunKey），统计实际发射次数
function simulate(dayStart, spanMin, stepMin, task) {
  const fires = []
  let lastRunKey = ''
  for (let i = 0; i <= spanMin; i += stepMin) {
    const now = new Date(dayStart.getTime() + i * 60000)
    const d = due(task, now)
    if (!d || d.status !== 'due') continue
    if (lastRunKey === d.runKey) continue      // 等价于 t.lastRunKey === runKey 的跳过
    lastRunKey = d.runKey
    fires.push({ at: fmt(now), runKey: d.runKey, lateMin: d.lateMin })
  }
  return fires
}

// 取一个不含夏令时的基准日（中国无 DST，这里只是让期望值可读）
const DAY = new Date(2026, 9, 23, 0, 0, 0, 0)   // 2026-10-23 00:00 本地

// B1 核心用例：分钟数不是 5 的倍数（08:03）。5 分钟触发器一整天必须恰好发 1 次
const t0803 = { hour: 8, minute: 3, weekdays: [] }
const f5 = simulate(DAY, 24 * 60, 5, t0803)
check('B1 5 分钟触发器：08:03 任务一天恰好发 1 次（旧写法＝0 次）',
  f5.length === 1, JSON.stringify(f5))
check('B2 发射时刻＝08:05（迟到 2 分钟，仍在容差内）',
  f5.length === 1 && f5[0].at === '2026-10-23 08:05' && f5[0].lateMin === 2, JSON.stringify(f5[0]))
check('B3 去重键用的是计划时刻 08:03（不是当前 08:05）',
  f5.length === 1 && f5[0].runKey === '2026-10-23 08:03', f5[0] && f5[0].runKey)

// B4 频率无关性：1 分钟触发器同样恰好 1 次，且时刻精确
const f1 = simulate(DAY, 24 * 60, 1, t0803)
check('B4 1 分钟触发器：同一任务同样恰好 1 次（判定与频率完全解耦）',
  f1.length === 1 && f1[0].at === '2026-10-23 08:03' && f1[0].lateMin === 0, JSON.stringify(f1))

// B5 5 分钟的倍数也要只发一次（不能「已过就发」变成每格重发）
const f5b = simulate(DAY, 24 * 60, 5, { hour: 8, minute: 0, weekdays: [] })
check('B5 整点任务（08:00）5 分钟触发器仍只发 1 次（防「已过即发」退化成每格重发）',
  f5b.length === 1 && f5b[0].at === '2026-10-23 08:00', JSON.stringify(f5b))

// B6 跨零点补发：23:58 的任务不可能被「5 的倍数」整除命中，只能靠次日 00:00 那一格补
//    （5 分钟网格 …23:55 → 00:00，迟到 2 分钟）
const night = new Date(2026, 9, 23, 23, 45, 0, 0)
const f6 = simulate(night, 40, 5, { hour: 23, minute: 58, weekdays: [] })
check('B6 跨零点补发：23:58 任务在次日 00:00 命中 1 次',
  f6.length === 1 && f6[0].at === '2026-10-24 00:00' && f6[0].lateMin === 2, JSON.stringify(f6))
check('B7 跨零点的去重键落在「昨天 23:58」（当天不重发的前提）',
  f6.length === 1 && f6[0].runKey === '2026-10-23 23:58', f6[0] && f6[0].runKey)

// B8 容差上界：迟到 30 分钟可以发，31 分钟必须记 missed（不能补发几小时前的早安）
const t0800 = { hour: 8, minute: 0, weekdays: [] }
const at0830 = due(t0800, new Date(2026, 9, 23, 8, 30, 0, 0))
const at0831 = due(t0800, new Date(2026, 9, 23, 8, 31, 0, 0))
check('B8 迟到 30 分钟＝due（容差上界含等号）', at0830.status === 'due' && at0830.lateMin === 30, JSON.stringify(at0830 && { s: at0830.status, l: at0830.lateMin }))
check('B9 迟到 31 分钟＝missed（必须留痕，不补发陈旧问候）', at0831.status === 'missed' && at0831.lateMin === 31, JSON.stringify({ s: at0831.status, l: at0831.lateMin }))

// B10 未到点＝waiting（最常见分支，必须静默）
const at0755 = due(t0800, new Date(2026, 9, 23, 7, 55, 0, 0))
check('B10 未到点＝waiting（不能被误判成 missed 刷日志）', at0755.status === 'waiting', at0755.status)

// B11 停摆 2 小时后恢复：一天仍只发 1 次，且不会在恢复瞬间补发
const gap = simulate(new Date(2026, 9, 23, 10, 0, 0, 0), 60, 5, t0800)
check('B11 停摆两小时后恢复：不补发 08:00（0 次发射，全部 missed）', gap.length === 0, JSON.stringify(gap))
const gapD = due(t0800, new Date(2026, 9, 23, 10, 0, 0, 0))
check('B12 停摆恢复时状态为 missed 且 lateMin=120（落进 missed 明细）',
  gapD.status === 'missed' && gapD.lateMin === 120, JSON.stringify({ s: gapD.status, l: gapD.lateMin }))

// B13 星期判定用的是计划时刻那天（周五 23:58 的任务，次日周六 00:05 补发时星期应为周五=5）
const fri = due({ hour: 23, minute: 58, weekdays: [] }, new Date(2026, 9, 24, 0, 5, 0, 0))
check('B13 跨零点 dueAt 指向昨天（周五 2026-10-23），星期取的是 10-23',
  !!fri && fri.status === 'due' && fri.dueAt.getDate() === 23 && (fri.dueAt.getDay() || 7) === 5,
  fri && (fmt(fri.dueAt) + ' dow=' + fri.dueAt.getDay()))

// B14 有牙齿的自证：把「精确分钟匹配」塞回去，同一批样本必须变成 0 次发射
//     （防止将来有人「简化」回旧写法而守卫还绿着）
function legacyDue(t, now) {
  const tHour = String(t.hour).padStart(2, '0')
  const tMin = String(t.minute).padStart(2, '0')
  if (Number(tHour) !== now.getHours() || Number(tMin) !== now.getMinutes()) return null
  return { t: now }
}
let legacyFires = 0
for (let i = 0; i <= 24 * 60; i += 5) {
  const now = new Date(DAY.getTime() + i * 60000)
  if (legacyDue(t0803, now)) legacyFires++
}
check('B14 自证有牙齿：旧写法在 5 分钟触发器下发射 0 次（正是本次要修的漏发）', legacyFires === 0, '旧写法发射=' + legacyFires)

console.log('\n' + (fail === 0
  ? '全部通过：' + pass + ' / ' + pass
  : '失败 ' + fail + ' 条，通过 ' + pass + ' 条'))
process.exit(fail === 0 ? 0 : 1)
