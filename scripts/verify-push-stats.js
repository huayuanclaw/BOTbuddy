/**
 * verify-push-stats.js
 * ─────────────────────────────────────────────────────────────
 * 守卫目标：P2 推送效果统计（2026-10-20，走查报告 P2 首项）。
 *
 * 背景：早报发送日志（dailyReportLogs2）旧代码**只在发送成功后落库**，
 * 失败只进内存 results 数组 ⇒ 函数返回即丢 ⇒ 前端「发送记录」永远只有
 * 成功侧，失败率/失败原因/时段分布无从算起，「推送效果」等于盲猜。
 * 本次：① 云函数三条写库路径（手动发送 / 定时扫描 / 页面自动检查）全部
 * 补齐失败落库（status:'fail' + error），成功侧统一 status:'ok'；
 * ② daily 页 loadLogs 拉足 100 条并保留 status/error/periodKey；
 * ③ 新增纯函数 _derivePushStats 聚合（成功/失败/自动/手动/失败原因/时段分布），
 * 与明细列表同一次 setData 同源同口径（项目铁律：统计数字与明细列表同口径同过滤）。
 *
 * 验证方式：
 *   A. 云函数：三个 handler 的成功 add 带 status:'ok'、失败 add 带
 *      status:'fail' + error（定义锚定提取，防路由表 handleXxx(event) 抢匹配）。
 *   B. 前端 loadLogs：limit 100 + 经 _mapLogRow 保留 status/error/periodKey
 *      + setData 同源带出 pushStats。
 *   C. vm 真跑：_mapLogRow 三场景（ok/失败占位/旧数据无 status 按 ok）；
 *      _derivePushStats 聚合正确性（混合样本/旧数据兼容/空数组/非数组）。
 *   D. wxml/wxss：统计卡类定义双向锁（wxml 真引用 + wxss 真定义，
 *      配 .stats-nonexistent-xyz 自证防恒绿）+ 网格纪律 + 失败徽标。
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '../miniprogram')
const CF_JS = path.resolve(__dirname, '../cloudfunctions/qq-bot-api/index.js')
const DAILY_JS = path.join(ROOT, 'pages/subscribe/daily/index.js')
const DAILY_WXML = path.join(ROOT, 'pages/subscribe/daily/index.wxml')
const DAILY_WXSS = path.join(ROOT, 'pages/subscribe/daily/index.wxss')

let failures = 0
function assert(cond, msg) {
  if (cond) console.log('  ✓ ' + msg)
  else { console.error('  [FAIL] ' + msg); failures++ }
}

// 提取函数体（大括号配平，前置否定 [^\w.$] 防误匹配 xxxLoadLogs 之类）
function extractFnBody(src, name) {
  const re = new RegExp('[^\\w.$]' + name + '\\s*\\(')
  const m = re.exec(src)
  if (!m) return null
  let i = m.index + m[0].length - 1
  let depth = 0, end = -1
  for (; i < src.length; i++) {
    if (src[i] === '(') depth++
    else if (src[i] === ')') { depth--; if (depth === 0) { end = i; break } }
  }
  if (end < 0) return null
  let j = end + 1
  while (j < src.length && src[j] !== '{') j++
  let k = j, d = 0, bodyEnd = -1
  for (; k < src.length; k++) {
    if (src[k] === '{') d++
    else if (src[k] === '}') { d--; if (d === 0) { bodyEnd = k; break } }
  }
  if (bodyEnd < 0) return null
  return src.slice(j, bodyEnd + 1)
}

// 定义锚定版提取器：只匹配 `async function NAME(` / `function NAME(`。
// 🚨 必须锚定定义：云函数路由表里写着 `case 'daily_report2/send': return await
//    handleDailyReportSend(event)` —— 普通提取器会抢到这行调用，括号配平后
//    抓到后面毫不相关的一大段 ⇒ 断言全部恒绿/恒红。这是本守卫专用坑。
function extractFnBodyDef(src, name) {
  const re = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(')
  const m = re.exec(src)
  if (!m) return null
  let i = m.index + m[0].length - 1
  let depth = 0, end = -1
  for (; i < src.length; i++) {
    if (src[i] === '(') depth++
    else if (src[i] === ')') { depth--; if (depth === 0) { end = i; break } }
  }
  if (end < 0) return null
  let j = end + 1
  while (j < src.length && src[j] !== '{') j++
  let k = j, d = 0, bodyEnd = -1
  for (; k < src.length; k++) {
    if (src[k] === '{') d++
    else if (src[k] === '}') { d--; if (d === 0) { bodyEnd = k; break } }
  }
  if (bodyEnd < 0) return null
  return src.slice(j, bodyEnd + 1)
}

const cfSrc = fs.readFileSync(CF_JS, 'utf8')
const js = fs.readFileSync(DAILY_JS, 'utf8')
const wxml = fs.readFileSync(DAILY_WXML, 'utf8')
const wxss = fs.readFileSync(DAILY_WXSS, 'utf8')

// ═══════════════════════════════════════════════════════════════
console.log('A. 云函数：三条写库路径成败双侧落库')
// 自证0：定义锚定提取器对「路由表抢匹配」免疫（正对照）
const defProbe = extractFnBodyDef(cfSrc, 'handleDailyReportSend')
assert(!!defProbe && /_ensureCol\(COL_DAILY_LOG2\)/.test(defProbe),
  '自证0：定义锚定提取器抓到的是函数定义本体（含 _ensureCol(COL_DAILY_LOG2)，' + (defProbe ? defProbe.length : 0) + ' 字符），非路由表调用行')

const cfCases = [
  { name: 'handleDailyReportSend', label: '手动发送', okTag: "trigger: 'manual', status: 'ok'", failTag: "trigger: 'manual', status: 'fail'" },
  { name: 'handleDailyReportRunScheduled', label: '定时扫描', okTag: "trigger: 'schedule', status: 'ok'", failTag: "trigger: 'schedule', status: 'fail'" },
  { name: 'handleDailyReportAutoCheck', label: '页面自动检查', okTag: "source: 'client', status: 'ok'", failTag: "source: 'client', status: 'fail'" }
]
for (const c of cfCases) {
  const body = extractFnBodyDef(cfSrc, c.name)
  assert(!!body, c.name + '() 定义可提取（' + c.label + '）')
  if (!body) continue
  assert(body.indexOf(c.okTag) >= 0,
    c.label + '：成功 add 带 ' + c.okTag + '（成功侧有明确状态）')
  assert(body.indexOf(c.failTag) >= 0,
    c.label + '：失败 add 带 ' + c.failTag + '（失败侧落库，不再只进内存数组）')
  // 失败 add 必须带 error 字段（失败原因聚合的唯一来源）；允许跨行（add 里换行书写）
  assert(/status: 'fail',\s+error:/.test(body),
    c.label + '：失败 add 带 error 字段（status/fail 与 error 邻接，非文案提及）')
}
// 自证：okTag 探测器能区分「新写法（带 status）」与「旧写法（无 status）」——
// 若探测器本身恒真，A 组三条 okTag 断言就是恒绿（正对照）
const OLD_STYLE_ADD = "db.add({ data: { trigger: 'manual', sentAt: new Date() } })"
const NEW_STYLE_ADD = "db.add({ data: { trigger: 'manual', status: 'ok', sentAt: new Date() } })"
assert(OLD_STYLE_ADD.indexOf("trigger: 'manual', status: 'ok'") < 0,
  '自证：旧写法（无 status）不命中 okTag 探测器（正对照，防 A 组恒绿）')
assert(NEW_STYLE_ADD.indexOf("trigger: 'manual', status: 'ok'") >= 0,
  '自证：新写法命中 okTag 探测器（正对照，探测器确实有效）')

// ═══════════════════════════════════════════════════════════════
console.log('B. 前端 loadLogs：拉足样本 + 保留统计字段 + 同源 setData')
const loadBody = extractFnBody(js, 'loadLogs')
assert(!!loadBody, 'daily/index.js 含 loadLogs()')
if (loadBody) {
  assert(/limit:\s*100\b/.test(loadBody),
    'loadLogs 请求 limit 100（云端 handleDailyReportLogs 上限即 100；旧值 10 样本不足）')
  assert(/_mapLogRow\(/.test(loadBody),
    'loadLogs 经 _mapLogRow 映射（字段保留逻辑单点可测，不内联散落）')
  assert(/setData\(\{\s*logs,\s*pushStats:\s*this\._derivePushStats\(logs\)\s*\}\)/.test(loadBody),
    'loadLogs 一次 setData 同源带出 logs + pushStats（统计与明细同口径同过滤，项目铁律）')
}
const mapBody = extractFnBody(js, '_mapLogRow')
assert(!!mapBody, '_mapLogRow() 可提取')
if (mapBody) {
  // status/error 在返回对象里是简写（`status,` / `error,`），periodKey 是显式赋值 —— 按实际形状分别断言
  assert(/\bstatus\b/.test(mapBody), '_mapLogRow 保留 status 字段（统计/失败展示的来源）')
  assert(/\berror\b/.test(mapBody), '_mapLogRow 保留 error 字段（失败原因聚合的唯一来源）')
  assert(/periodKey:/.test(mapBody), '_mapLogRow 保留 periodKey 字段（时段分布兜底键）')
  assert(/l\.status \|\| 'ok'/.test(mapBody),
    "_mapLogRow 旧数据兼容：status 缺省按 'ok'（2026-10-20 前旧日志只存成功侧，无 status 字段）")
  assert(/发送失败，未生成正文/.test(mapBody),
    '_mapLogRow 失败侧无正文时给占位文案（失败日志 text 为空，避免渲染空白行）')
}
const deriveBody = extractFnBody(js, '_derivePushStats')
assert(!!deriveBody, '_derivePushStats() 可提取（纯函数聚合入口）')

// ═══════════════════════════════════════════════════════════════
console.log('C. vm 真跑：_mapLogRow 三场景')

// ── C1: _mapLogRow ──
if (mapBody) {
  // _fmtTime 是纯函数（不引用 this），直接挂真实实现进 ctx（不写手打桩，防假绿）
  const fmtBody = extractFnBody(js, '_fmtTime')
  assert(!!fmtBody, '自证：_fmtTime 可提取（' + (fmtBody ? fmtBody.length : 0) + ' 字符，供 ctx 挂真实实现）')
  const ctx = { _fmtTime: fmtBody ? vm.runInNewContext('(function (ts) ' + fmtBody + ')', {}) : null }
  const fn = vm.runInNewContext('(function (l) ' + mapBody + ')', {})
  // 场景 1：成功日志 → 字段全保留，无 error
  const okRow = fn.call(ctx, { _id: 'L1', text: '今日早报正文', trigger: 'schedule', periodName: '早报', periodKey: 'morning', status: 'ok', sentAt: new Date(2026, 9, 20, 8, 0, 0) })
  assert(okRow.status === 'ok' && okRow.error === '' && okRow.periodKey === 'morning' && okRow.periodName === '早报',
    'vm 真跑：成功日志 → status/periodKey/periodName 保留，error 为空')
  assert(okRow.timeText === '08:00:00', 'vm 真跑：timeText 走真实 _fmtTime（' + okRow.timeText + '）')
  // 场景 2：失败日志 → error 截断保留 + 占位文案
  const failRow = fn.call(ctx, { _id: 'L2', text: '', trigger: 'manual', periodName: '午间', periodKey: 'noon', status: 'fail', error: '发送失败: HTTP 502 Bad Gateway 上游暂时不可用请稍后重试', sentAt: new Date(2026, 9, 20, 12, 0, 0) })
  assert(failRow.status === 'fail' && failRow.error.length > 0 && failRow.error.length <= 60,
    'vm 真跑：失败日志 → error 截断到 ≤60 字保留（' + failRow.error.length + ' 字）')
  assert(/发送失败，未生成正文/.test(failRow.text),
    'vm 真跑：失败日志 text 为空 → 占位文案（不渲染空白行）')
  // 场景 3：旧数据（无 status）→ 按 ok 计（升级后历史记录不被误判为失败）
  const legacyRow = fn.call(ctx, { _id: 'L3', text: '旧日志', trigger: 'schedule', periodName: '晚间', sentAt: new Date(2026, 9, 19, 20, 0, 0) })
  assert(legacyRow.status === 'ok' && legacyRow.error === '',
    'vm 真跑：旧数据无 status → 归一为 ok（历史成功率不被莫名拉低）')
}

// ═══════════════════════════════════════════════════════════════
console.log('D. vm 真跑：_derivePushStats 聚合正确性')
if (deriveBody) {
  const fn = vm.runInNewContext('(function (logs) ' + deriveBody + ')', {})
  // 混合样本：6 成功（4 自动 2 手动）+ 2 失败（同类错误 ×2）+ 1 旧数据无 status + 1 无 periodName 回退 periodKey
  const mk = (o) => Object.assign({ _id: 'x', text: 't', trigger: 'manual', periodName: '', periodKey: '', status: 'ok', error: '' }, o)
  const logs = [
    mk({ _id: '1', trigger: 'schedule', periodName: '早报', status: 'ok' }),
    mk({ _id: '2', trigger: 'schedule', periodName: '早报', status: 'ok' }),
    mk({ _id: '3', trigger: 'schedule', periodName: '早报', status: 'ok' }),
    mk({ _id: '4', trigger: 'schedule', periodName: '晚间', status: 'ok' }),
    mk({ _id: '5', trigger: 'manual', periodName: '午间', status: 'ok' }),
    mk({ _id: '6', trigger: 'manual', periodName: '午间', status: 'ok' }),
    mk({ _id: '7', trigger: 'schedule', periodName: '早报', status: 'fail', error: '发送失败: timeout' }),
    mk({ _id: '8', trigger: 'manual', periodName: '午间', status: 'fail', error: '发送失败: timeout' }),
    mk({ _id: '9', trigger: 'schedule', periodName: '晚间', status: undefined }), // 旧数据：delete 更真实
    mk({ _id: '10', trigger: 'manual', periodName: '', periodKey: 'period4', status: 'ok' })
  ]
  delete logs[8].status
  const s = fn(logs)
  assert(s.total === 10, 'vm 真跑：total = 10（' + s.total + '）')
  assert(s.okCount === 8 && s.failCount === 2, 'vm 真跑：成功 8 / 失败 2（含 1 条旧数据无 status 按 ok：' + s.okCount + '/' + s.failCount + '）')
  assert(s.autoCount === 6 && s.manualCount === 4, 'vm 真跑：自动 6（schedule）/ 手动 4（' + s.autoCount + '/' + s.manualCount + '）')
  assert(s.successRate === 80, 'vm 真跑：成功率 80%（' + s.successRate + '）')
  assert(s.failReasons.length === 1 && s.failReasons[0].count === 2 && /timeout/.test(s.failReasons[0].reason),
    'vm 真跑：同类失败原因聚合为 1 行 ×2 次（按错误文案聚合，不按条数拆行）')
  assert(s.periodDist.length === 4 && s.periodDist[0].periodName === '早报' && s.periodDist[0].count === 4,
    'vm 真跑：时段分布 4 类，早报居首 ×4（' + s.periodDist.map(p => p.periodName + '×' + p.count).join(' ') + '）')
  assert(s.periodDist.some(p => p.periodName === 'period4'),
    'vm 真跑：periodName 缺失回退 periodKey（period4 入分布，不丢样本）')
  // 边界：空数组 / 非数组 → 零值形状不炸
  const s0 = fn([])
  assert(s0.total === 0 && s0.okCount === 0 && s0.failReasons.length === 0 && s0.periodDist.length === 0,
    'vm 真跑：空数组 → 零值形状（wxml {{pushStats.total > 0}} 判显隐不炸）')
  const sNull = fn(null)
  assert(sNull.total === 0, 'vm 真跑：非数组入参 → 零值形状（Array.isArray 防护）')
}

// ═══════════════════════════════════════════════════════════════
console.log('E. wxml/wxss：统计卡双向锁 + 网格纪律 + 失败徽标')
assert(/wx:if="\{\{pushStats\.total > 0\}\}"/.test(wxml),
  'wxml 统计卡按 pushStats.total > 0 判显隐（无记录时不空壳）')
assert(wxml.indexOf('stats-card') >= 0 && wxml.indexOf('stats-card') < wxml.indexOf('logs-card'),
  '统计卡排在「发送记录」上方（先看汇总再看明细；indexOf 定位防顺序退化）')
// 网格纪律：统计格 4 个，4 列（按钮数 % 列数 === 0，禁半行孤钮）
const cellCount = (wxml.match(/class="stat-cell[^"]*"/g) || []).length
assert(cellCount === 4, '统计格 4 个（4 列网格，4 % 4 === 0；实际 ' + cellCount + '）')
// ⚠️ 网格纪律必须锚定 .stats-grid 自身规则块：本 wxss 里另有 repeat(4, 1fr) 的网格，
//    对整份文件做宽松正则会被别处同样写法掩护（M12 变异教训：全局正则可假绿）。
const gridBlockMatch = wxss.match(/\.stats-grid\s*\{[^}]*\}/)
assert(!!gridBlockMatch, 'wxss 含 .stats-grid 规则块（锚点存在，' + (gridBlockMatch ? gridBlockMatch[0].length : 0) + ' 字符）')
if (gridBlockMatch) {
  assert(/grid-template-columns:\s*repeat\(4,\s*1fr\)/.test(gridBlockMatch[0]),
    '.stats-grid 块内为 4 列（锚定本块断言，别处 repeat(4,1fr) 掩护不了）')
}
assert(/style="width: \{\{pushStats\.successRate\}\}%"/.test(wxml),
  '成功率进度条宽度绑 pushStats.successRate（非写死宽度）')
assert(/wx:for="\{\{pushStats\.failReasons\}\}"/.test(wxml) && /wx:for="\{\{pushStats\.periodDist\}\}"/.test(wxml),
  '失败原因 + 时段分布均 wx:for 渲染（聚合结果真上屏）')
// 失败徽标：日志行展示失败态与错误文案
assert(/log-tag-fail/.test(wxml) && /wx:if="\{\{item\.status === 'fail'\}\}"/.test(wxml),
  '日志行失败态：log-tag-fail 徽标 + status===fail 条件渲染')
assert(/class="log-error"/.test(wxml), '日志行失败时展示 error 文案（失败原因可见，不只计数）')

// 双向锁：wxml 统计卡引用的每个类都真在 wxss 定义（防改了一边另一边假绿）。
// ⚠️ 类定义可能散落在整条 @import 链上，只查页面 wxss 会把全局类误报缺失：
//    daily 页面链 = index.wxss → styles/group-features.wxss（.section-title 在这）
//    全局链      = app.wxss（.card/.t-head/.mi-*）→ styles/design-system.wxss
//    ⇒ 程序化解析 @import 链后合并校验（页面样式 + app.wxss 对所有页面都生效）。
function resolveWxssChain(entryFile) {
  const seen = new Set()
  const out = []
  const files = []
  function walk(file) {
    if (seen.has(file)) return
    seen.add(file)
    let src = ''
    try { src = fs.readFileSync(file, 'utf8') } catch (e) { return }
    out.push(src)
    files.push(file)
    // ⚠️ 单双引号都要认：daily 页面 wxss 用单引号 @import，app.wxss 用双引号
    const importRe = /@import\s+["']([^"']+)["']/g
    let m
    while ((m = importRe.exec(src)) !== null) {
      const spec = m[1]
      const abs = spec.charAt(0) === '/'
        ? path.join(ROOT, spec.replace(/^\//, ''))
        : path.resolve(path.dirname(file), spec)
      walk(abs)
    }
  }
  walk(entryFile)
  walk(APP_WXSS)
  return { text: out.join('\n'), files }
}
const APP_WXSS = path.join(ROOT, 'app.wxss')
const chain = resolveWxssChain(DAILY_WXSS)
const allWxss = chain.text
assert(chain.files.some(f => f.indexOf('group-features.wxss') >= 0),
  '自证：@import 链解析到 styles/group-features.wxss（单引号导入也被识别，链上共 ' + chain.files.length + ' 个文件）')
assert(/\.section-title\s*\{/.test(allWxss),
  '自证：链上存在 .section-title 的**定义**（带 {，非注释提及；app.wxss 注释里也有 .section-title/ 字样，弱自证会被掩护）')
const statsBlock = wxml.slice(wxml.indexOf('stats-card') - 200, wxml.indexOf('logs-card'))
const usedClasses = new Set()
const classRe = /class="([^"]+)"/g
let cm
while ((cm = classRe.exec(statsBlock)) !== null) {
  cm[1].split(/\s+/).filter(Boolean).forEach(c => {
    // 剔除非样式类：wxss 不定义的条件类/动画类由 wxml 表达式产生，逐个验证定义侧
    if (!/^\{|\?/.test(c)) usedClasses.add(c)
  })
}
// 条件类/失败徽标类在 logs-card 区块（切片之外）或 wxml 表达式里，单独验
usedClasses.add('log-tag-fail')
usedClasses.add('log-error')
assert(usedClasses.size >= 10, '自证：统计卡区块提取到 ' + usedClasses.size + ' 个待验类（防下面逐类校验恒绿）')
const missing = []
usedClasses.forEach(c => {
  if (!new RegExp('\\.' + c + '[\\s,{:.]').test(allWxss)) missing.push(c)
})
assert(missing.length === 0, '双向锁：统计卡/失败徽标所有类均在 wxss 链（页面+import+全局）定义' + (missing.length ? '（缺失：' + missing.join(', ') + '）' : ''))
// 自证：探测器对不存在的类报缺失（正对照，防双向锁恒绿）
assert(!new RegExp('\\.stats-nonexistent-xyz[\\s,{:.]').test(allWxss),
  '自证：.stats-nonexistent-xyz 不在 wxss 链（探测器对未定义类有效，防双向锁恒绿）')

console.log('')
if (failures === 0) { console.log('✅ verify-push-stats: ALL PASS'); process.exit(0) }
else { console.error('❌ verify-push-stats: ' + failures + ' 项失败'); process.exit(1) }
