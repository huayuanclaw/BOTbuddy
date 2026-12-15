/**
 * 守卫：调度器「每轮固定查询预算」（2026-10-23）
 * ─────────────────────────────────────────────────────────────────────────────
 * 背景（真实线上故障，不是假想）：
 *   CloudBase 个人版 `InvokeNum` 只有 20 万次/月，10 月被推到 **533,840**（2.67 倍）
 *   ⇒ 整环境拒绝服务，`auth/wechat_login` 都返回 `-501003 exceed request limit`。
 *
 *   网关 accesslog 聚合（`logType:accesslog AND source:",scf"`）把元凶钉死了：
 *   **这 53 万次全部是云函数内部的数据库调用**（`accessSource:"http_openapi"` +
 *   `action:"QueryDocument"` + `resourceName:<集合名>`），与前端轮询无关。
 *   其中 `qq-bot-scheduler` **每跑一轮固定打 ≈21 次**，与「有没有任务要发」完全无关：
 *     song_orders 5（2 个 bot × pending/playing）· scheduler_state 4.4（4 个 period job 各认领一次）
 *     · groups 2.2 · bot_schedules 2 · scheduled_tasks 2 · InvokeFunction 1.4
 *     · subscribe_sources 1.3 · user_bots 1 · dailyReportConfigs2 1 · 其余 0.6
 *   ⇒ **触发器频率就是乘数**：每分钟一轮 ×21 ＝ 3 万次/天 ＝ 90 万/月。
 *   触发器已降到 `0 * /5 * * * * *`（288 轮/天），本轮再把每轮 21 次压到 ≈15 次。
 *
 * 本守卫锁死「压下去的部分不许反弹」，以及「压的方式不许破坏语义」：
 *   A 源码层：
 *     · 慢速扫描（playing 自愈 / 僵尸订单全表扫）必须走 `_dueForSlowScan` 闸门，
 *       且闸门必须是**纯函数**（不碰 db/cloud，守卫才能 vm 真跑）；
 *     · 周期认领必须「一轮一次批量读」，且**批量读失败要退回逐个认领**（return null 兜底）；
 *     · 认领必须保持「谁 due 谁单独写」，禁止合并成「批量写一次」——
 *       否则写标记后函数超时会让 4 个 job 全被标记已跑却一个都没发（整周期静默漏发）。
 *   B 行为层：把 `_dueForSlowScan` 抠出来 `vm` 真跑一整天 288 次触发，
 *     断言放行次数与间隔精确（3 ⇒ 15 分钟 / 96 次，6 ⇒ 30 分钟 / 48 次）。
 *     并含「自证有牙齿」：把闸门改坏后放行次数必须为 0。
 *
 * 运行：node scripts/verify-scheduler-query-budget.js   （退出码 0 = 全通过）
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

// ── 剔注释：逐行状态机（与 verify-scheduler-due-match.js 同款）──
// 🚨 不能用 `/\/\*[\s\S]*?\*\//` 一把梭：源码里只要有一个**未配对**的 `/*`，
//    它会一路吃到文件末尾，把中间要检查的代码全删掉 ⇒ 负向锁恒真（假绿）。
//    本文件的注释里恰好写着「原来每轮查一次」这类旧写法，负向锁必须先剔注释。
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
      if (c === '\n') out += '\n'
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
const pos = (hay, needle) => hay.indexOf(needle)
const cnt = (hay, needle) => hay.split(needle).length - 1

section('A 源码层：每轮固定查询预算不许反弹')

// A0 剔注释自证：防止「剔太狠」把代码删光后所有断言在空切片上恒真
const keptRatio = code.length / raw.length
check('A0 剔注释自证：剔后 ≥ 原文 60% 且剔除 > 5000（' + code.length + '/' + raw.length +
  ' = ' + (keptRatio * 100).toFixed(1) + '% ，剔掉 ' + (raw.length - code.length) + '）',
  keptRatio >= 0.6 && (raw.length - code.length) > 5000)

// ── 闸门本身 ──
const gateFn = extractFn(code, '_dueForSlowScan')
check('A1 慢速扫描闸门 _dueForSlowScan 存在且非空（' + gateFn.length + ' 字符）', gateFn.length > 200)

// 必须是纯函数：不碰 db / cloud / 集合，否则守卫没法 vm 真跑，而且闸门本身又会变成一次库调用
check('A2 闸门是纯函数：函数体内不出现 db./cloud./collection/await',
  gateFn.length > 0 && !/\bdb\.|\bcloud\.|collection|\bawait\b/.test(gateFn),
  gateFn ? '命中=' + (gateFn.match(/\bdb\.|\bcloud\.|collection|\bawait\b/g) || []).join(',') : 'no fn')

// 可测性：允许注入 now（否则守卫只能靠 mock 全局 Date，脆）
check('A3 闸门支持注入时间（now instanceof Date），守卫才能 vm 真跑',
  gateFn.indexOf('instanceof Date') >= 0)

// ── 两处慢速扫描必须真的走闸门 ──
const songFn = extractFn(code, 'jobSongConsume')
check('A4 jobSongConsume 存在且非空（' + songFn.length + ' 字符）', songFn.length > 2000)
const playGate = pos(songFn, '_dueForSlowScan(3)')
const playQuery = pos(songFn, "status: 'playing'")
check('A5 playing 自愈查询被闸门挡住（_dueForSlowScan(3) 在查询之前）',
  playGate >= 0 && playQuery > playGate, 'gate=' + playGate + ' query=' + playQuery)

// 主流程（exports.main 是文件最后一段，直接切到尾部）
const mainIdx = pos(code, 'exports.main')
const mainBody = mainIdx >= 0 ? code.slice(mainIdx) : ''
check('A6 主流程切片非空（' + mainBody.length + ' 字符）', mainBody.length > 3000)

const sweepGate = pos(mainBody, '_dueForSlowScan(6)')
const sweepCall = pos(mainBody, 'sweepOrphanOrders(bots, groupSnapshot)')
check('A7 僵尸订单全表扫被闸门挡住（_dueForSlowScan(6) 与 sweepOrphanOrders 同一表达式）',
  sweepGate >= 0 && sweepCall > sweepGate && (sweepCall - sweepGate) < 400,
  'gate=' + sweepGate + ' call=' + sweepCall)

// ── 周期认领：一轮一次批量读 + 失败退回 ──
const loadFn = extractFn(code, '_loadJobRunKeys')
check('A8 _loadJobRunKeys 存在且非空（' + loadFn.length + ' 字符）', loadFn.length > 400)

const loadCalls = cnt(mainBody, '_loadJobRunKeys(')
check('A9 主流程每 bot 只批量读一次（不得在 job 循环里反复读）', loadCalls === 1, '次数=' + loadCalls)

const hasIdx = pos(mainBody, 'runKeys && runKeys.has(name)')
const claimIdx = pos(mainBody, "_claimJobRun(bot.appId, name, pkey)")
check('A10 批量结果被真消费（runKeys.has(name) 出现在逐 job 认领之前）',
  hasIdx >= 0 && claimIdx > hasIdx, 'has=' + hasIdx + ' claim=' + claimIdx)

// 负向锁：逐个认领必须落在 else 兜底分支里，不能变成无条件（否则批量读白做了）
const between = (hasIdx >= 0 && claimIdx > hasIdx) ? mainBody.slice(hasIdx, claimIdx) : ''
check('A11 逐个 _claimJobRun 只在 else 兜底分支里（不得无条件调用）',
  /\belse\s*\{/.test(between), between ? '片段长度=' + between.length : 'no span')

// 兜底必须真的写出来：批量读返回 null 的每条路径都要有
const nullReturns = cnt(loadFn, 'return null')
check('A12 _loadJobRunKeys 失败/空结果必须 return null（≥3 条路径：无 job / 查询异常 / 空结果）',
  nullReturns >= 3, 'return null 次数=' + nullReturns)

// 认领写标记必须「谁 due 谁单独写」——禁止合并成批量写一次
const markFn = extractFn(code, '_markJobRun')
check('A13 _markJobRun 存在（单 job 只写）', markFn.length > 200)
const claimFn = extractFn(code, '_claimJobRun')
check('A14 _claimJobRun 复用 _markJobRun（读写不再两处各写一份）',
  claimFn.indexOf('_markJobRun(') >= 0)
check('A15 写标记只接受单个 job（签名不得是数组/批量）',
  /function\s+_markJobRun\s*\(\s*botAppId\s*,\s*job\s*,\s*key\s*\)/.test(code))

// 建表只做一次（原来每次认领都 createCollection）
const ensureOnce = extractFn(code, '_ensureStateCol')
check('A16 _ensureStateCol 用模块级标记只建表一次（读标记 → 提前 return → 置位 三段齐全）',
  ensureOnce.indexOf('if (_stateColEnsured) return') >= 0 &&
  ensureOnce.indexOf('_stateColEnsured = true') >= 0 &&
  /let\s+_stateColEnsured\s*=\s*false/.test(code),
  'fn=' + ensureOnce.length)
check('A17 _claimJobRun 不再直接调 _ensureCol（必须走一次性包装）',
  claimFn.length > 0 && claimFn.indexOf('_ensureCol(') < 0 && claimFn.indexOf('_ensureStateCol(') >= 0)

// 反向自证：旧写法（每轮每 job 都 get）在源码里不应再出现于主流程
check('A18 主流程不得再出现「每 job 一次 doc(id).get()」的认领写法',
  !/for\s*\([^)]*\)\s*\{[\s\S]{0,2000}?doc\(_stateDocId\(/.test(mainBody.replace(/\n/g, ' ')),
  '命中')

// ── 批量读（2026-11-03 资源优化）：群/配置/状态去重键必须「一轮各只查一次」──
const allGroupsCalls = cnt(mainBody, 'loadAllGroups(')
check('A19 主流程「群」批量读只调一次（loadAllGroups 在 bot 循环外）', allGroupsCalls === 1, '次数=' + allGroupsCalls)

const allCfgCalls = cnt(mainBody, 'loadAllScheduleCfgs(')
check('A20 主流程「配置」批量读只调一次（loadAllScheduleCfgs 在 bot 循环外）', allCfgCalls === 1, '次数=' + allCfgCalls)

// 反向锁：逐 bot 单查只允许作为「批量结果缺失时的回退」，不得成为主路径
const hasGroupFallback = /allGroups\s*\[\s*bot\.appId\s*\]\s*\|\|\s*await\s+getTargetGroups/.test(mainBody)
const hasCfgFallback = /allCfgs\s*\[\s*bot\.appId\s*\]\s*\|\|\s*await\s+loadScheduleCfg/.test(mainBody)
check('A21 逐 bot 单查仅作失败回退（必须跟在 loadAll* 批量结果之后，不得是主路径）',
  hasGroupFallback && hasCfgFallback,
  'groupFallback=' + hasGroupFallback + ' cfgFallback=' + hasCfgFallback)

section('B 行为层：vm 真跑闸门，数一天到底放行几次')

function runGate(gateSrc, everyRounds, now) {
  // 🚨 必须把**宿主 Date 注入沙箱**：vm 是独立 realm，宿主创建的 Date 实例
  //    `instanceof` 沙箱自己的 Date 为 false ⇒ 闸门会走 `new Date()` 分支，
  //    喂进去的样本时间被无视 ⇒ 断言恒等于「每轮都放行」（本轮真实踩到，B1/B2 假红）。
  const ctx = vm.createContext({ Date: Date })
  const fn = vm.runInContext('(' + gateSrc + ')', ctx)
  return fn(everyRounds, now)
}

// 触发器是 `0 */5 * * * * *` ⇒ 一天 288 次，分钟数 0,5,10,...,55
function simulateDay(everyRounds, gateSrc) {
  const hits = []
  const base = new Date(2026, 9, 23, 0, 0, 0, 0).getTime()
  for (let k = 0; k < 288; k++) {
    const t = new Date(base + k * 5 * 60 * 1000)
    if (runGate(gateSrc || gateFn, everyRounds, t)) hits.push(t)
  }
  return hits
}

const h3 = simulateDay(3)
check('B1 everyRounds=3 ⇒ 一天放行 96 次（每 15 分钟）', h3.length === 96, '实际=' + h3.length)

const h6 = simulateDay(6)
check('B2 everyRounds=6 ⇒ 一天放行 48 次（每 30 分钟）', h6.length === 48, '实际=' + h6.length)

const h1 = simulateDay(1)
check('B3 everyRounds=1 ⇒ 每轮都放行（288 次，用于「不能误伤」回归）', h1.length === 288, '实际=' + h1.length)

// 间隔必须精确，不能出现「连着放行两次 / 隔 40 分钟还不放」这种抖动
function maxGap(hits) {
  let m = 0
  for (let i = 1; i < hits.length; i++) m = Math.max(m, (hits[i] - hits[i - 1]) / 60000)
  return m
}
check('B4 everyRounds=3 的最大间隔恰好 15 分钟（不得抖动到 20/45）', maxGap(h3) === 15, 'maxGap=' + maxGap(h3))
check('B5 everyRounds=6 的最大间隔恰好 30 分钟', maxGap(h6) === 30, 'maxGap=' + maxGap(h6))

// 放行时刻必须落在可预测的分钟上（便于人肉核对日志）
const mins3 = Array.from(new Set(h3.map(d => d.getMinutes()))).sort((a, b) => a - b)
check('B6 everyRounds=3 只落在 :00/:15/:30/:45', JSON.stringify(mins3) === '[0,15,30,45]', JSON.stringify(mins3))

// 人工触发（分钟数不是 5 的倍数）也必须能命中，不能恒 false
const oddTime = new Date(2026, 9, 23, 8, 3, 0, 0)
check('B7 人工触发 08:03（非 5 倍数）仍可能放行（取整后落 slot 0）',
  runGate(gateFn, 3, oddTime) === true)

// 自证有牙齿：把闸门改坏 ⇒ 放行次数必须为 0，说明 B1~B6 不是恒真
const broken = gateFn.replace('slot % n === 0', 'slot % n === 99')
check('B8 自证有牙齿：闸门改坏后放行 0 次（证明 B1~B6 真的在算）',
  broken !== gateFn && simulateDay(3, broken).length === 0,
  '变异生效=' + (broken !== gateFn))

console.log('\n' + (fail === 0 ? '全部通过：' : '存在失败：') + pass + ' / ' + (pass + fail))
process.exit(fail === 0 ? 0 : 1)
