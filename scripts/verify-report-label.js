/**
 * 守卫：日报「报告名称」契约（2026-09-30）
 * ─────────────────────────────────────────────────────────────
 * 背景（用户反馈「推送内容，每日午报也显示每日早报，修复错误」）：
 *
 *  🚨 改造前：报告标题是**硬编码**的 —— 云端 `_dailyRender()` 的 `headMap.simple`
 *     写着 `['📰 每日早报', ...]`，任务卡片摘要也写死 `'📰 每日早报 · N 个模块 · ...'`。
 *     整条链路**没有「报告时段 / 名称」的概念** ⇒ 12:00 的午报也顶着「每日早报」。
 *
 *  🚨 改造后：标题由「报告名称」决定 ——
 *     ① 任务 / 时段**显式填了**就用它（任务表单新增「报告名称」输入框）；
 *     ② **留空**则按**发送时刻**自动命名（5–10 早报 / 11–14 午报 / 15–21 晚报 / 其余夜报）。
 *
 *  本守卫锁死的 6 类回归：
 *    A. 空串**不得在写入侧被固化成「每日早报」**（否则午报又被写死成早报 = 原 bug 复活）
 *    B. 标题**必须真的由 label 生成**（vm 真跑 `_dailyRender`，比对首行/方框/极简模板）
 *    C. 云端 `_autoReportLabel` 与前端 `autoReportLabel` 是**两副本** ⇒ 同一张用例表 vm 真跑逐条一致
 *    D. **每一个** `await _dailyBuild(` 调用点都必须带 label（漏一个就有一条路径顶着旧标题）
 *    E. 「每日早报定制」页的**时段名必须接通正文**（morning/noon/evening 映射 + 自定义用其名）
 *    F. 前端三段表单（新建 / 编辑 / 套模板）都要回填 label，且列表标签用 `src.label || autoReportLabel(hour)`
 *
 * 运行：node scripts/verify-report-label.js   （退出码 0 = 全通过）
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const P = (...a) => path.join(ROOT, ...a)
const read = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '')

const apiSrc = read(P('cloudfunctions', 'qq-bot-api', 'index.js'))
const feSrc = read(P('miniprogram', 'pages', 'tasks', 'tasks.js'))
const feWxml = read(P('miniprogram', 'pages', 'tasks', 'tasks.wxml'))
// 🚨 2026-10-05：前端 `autoReportLabel` 已从 tasks.js **上移到主包单一真源**
//    data/daily-modules.js —— 因为订阅中心（pages/subscribe/index）也需要它，
//    而它原先只是 tasks.js 里的一份副本 ⇒ 订阅中心的列表把午报/晚报全显示成「每日早报」。
//    本守卫改为从真源取函数，并**额外断言前端只存在这一份**（tasks.js 不得再有定义）。
const modSrc = read(P('miniprogram', 'data', 'daily-modules.js'))
const subSrc = read(P('miniprogram', 'pages', 'subscribe', 'push', 'index.js')) // 2026-10-08：_taskRow 已随「定时内容推送」整段抽离到 push 子页

const checks = []
const check = (name, cond, detail) => checks.push({ name, ok: !!cond, detail: detail || '' })

/* ── 提取：顶层 function（花括号配平；提取不到即判失败，防「对着空串静默为真」）── */
function fnBody(src, name) {
  const re = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(')
  const m = re.exec(src)
  if (!m) return ''
  const i = src.indexOf('{', m.index)
  if (i < 0) return ''
  let depth = 0
  for (let j = i; j < src.length; j++) {
    const c = src[j]
    if (c === '{') depth++
    else if (c === '}') { depth--; if (depth === 0) return src.slice(m.index, j + 1) }
  }
  return ''
}

// Page() 里的方法（2 空格缩进 + `},` 收尾）用另一套提取
function methodBody(src, name) {
  const m = src.match(new RegExp('\\n  (?:async )?' + name + '\\s*\\([\\s\\S]*?\\n  \\},'))
  return m ? m[0] : ''
}

const autoLabel = fnBody(apiSrc, '_autoReportLabel')
const labelOf = fnBody(apiSrc, '_reportLabelOf')
const wideChar = fnBody(apiSrc, '_wideChar')
const dispW = fnBody(apiSrc, '_displayWidth')
const cardHead = fnBody(apiSrc, '_dailyCardHead')
const renderFn = fnBody(apiSrc, '_dailyRender')
const periodLabel = fnBody(apiSrc, '_periodReportLabel')
const feAutoLabel = fnBody(modSrc, 'autoReportLabel')
const decorate = fnBody(feSrc, 'decorateTaskSource')
const onReportLabel = methodBody(feSrc, 'onReportLabel')

const REPORT_SRC = [autoLabel, labelOf, wideChar, dispW, cardHead, renderFn].join('\n')

check(
  'A0 关键函数均可从源码提取（提取数>0，防假绿）',
  autoLabel.length > 100 && labelOf.length > 40 && wideChar.length > 40 &&
    cardHead.length > 100 && renderFn.length > 500 && periodLabel.length > 40 &&
    feAutoLabel.length > 100 && decorate.length > 200 && onReportLabel.length > 20,
  '缺失：' + [
    ['_autoReportLabel', autoLabel], ['_reportLabelOf', labelOf], ['_wideChar', wideChar],
    ['_displayWidth', dispW], ['_dailyCardHead', cardHead], ['_dailyRender', renderFn],
    ['_periodReportLabel', periodLabel],
    ['tasks.autoReportLabel', feAutoLabel], ['tasks.decorateTaskSource', decorate], ['tasks.onReportLabel', onReportLabel]
  ].filter(p => !p[1]).map(p => p[0]).join(', ') + '（改名/搬家后必须同步改守卫）'
)

/* ── vm 真跑：同一份源码在沙箱里执行（`_bjNow` 固定 12:00，便于断言「按时刻推断」）── */
function sandboxRun(setupSrc, expr) {
  const sb = {
    Math, Number, String, Date, isFinite, Array, Object, JSON,
    _bjNow: () => new Date(2026, 8, 30, 12, 0, 0)
  }
  vm.createContext(sb)
  vm.runInContext(setupSrc + '\n;__r = (' + expr + ');', sb)
  return sb.__r
}

/* ── B. 标题真的由 label 生成 ── */
const render = (tpl, label) =>
  sandboxRun(REPORT_SRC, 'String(_dailyRender(' + JSON.stringify(tpl) + ', [{label:"x",lines:["y"]}], "", ' + JSON.stringify(label) + '))')

const rSimple = render('simple', '每日午报')
check(
  'B1 simple 模板首行 = 「📰 <报告名称>」（不再是写死的每日早报）',
  rSimple.split('\n')[0] === '📰 每日午报',
  '实际首行：' + JSON.stringify(rSimple.split('\n')[0])
)
check(
  'B2 留空 label ⇒ 按发送时刻推断（沙箱 _bjNow=12:00 → 每日午报）',
  render('simple', '').split('\n')[0] === '📰 每日午报',
  '实际首行：' + JSON.stringify(render('simple', '').split('\n')[0])
)
check(
  'B3 自定义名称原样生效',
  render('simple', '晨间速递').split('\n')[0] === '📰 晨间速递',
  '实际首行：' + JSON.stringify(render('simple', '晨间速递').split('\n')[0])
)
check(
  'B4 minimal 模板用「去每日前缀」的短名（早报/午报），不是写死的「早报」',
  render('minimal', '每日午报').split('\n')[0] === '午报',
  '实际首行：' + JSON.stringify(render('minimal', '每日午报').split('\n')[0])
)
check(
  'B5 card 模板方框内嵌报告名，且上下框线与内文**显示宽度**一致（名称再长也不歪、不截断）',
  (() => {
    const w = (s) => Number(sandboxRun(REPORT_SRC, '_displayWidth(' + JSON.stringify(s) + ')'))
    const okBox = (label) => {
      const L = render('card', label).split('\n')
      if (L.length < 3) return false
      if (L[1].indexOf(label) < 0) return false
      const inner = w(L[0]) - 2
      return L[0][0] === '╔' && L[1][0] === '║' && L[1].slice(-1) === '║' &&
        w(L[1].slice(1, -1)) === inner && w(L[2].slice(1, -1)) === inner &&
        w(L[2]) === w(L[0]) && inner >= 20
    }
    const long = '这是一个特别特别长的报告名称'
    return okBox('每日午报') && okBox(long) && w(render('card', long).split('\n')[0]) - 2 >= w(long)
  })(),
  '① 制表符不能被算成双宽（否则框线错位）；② 长名称必须把方框一起加宽而非截断'
)
check(
  'B6 `_dailyRender` 体内不再有写死的「📰 每日早报」字面量',
  renderFn.length > 0 && !/'📰 每日早报'/.test(renderFn),
  '写死标题 = 本次 bug 的根因'
)
check(
  'B7 谷底常量扫描：api 全库不再有 `badge: \'📅 每日早报\'` 之类固定徽标',
  !/badge: '📅 每日早报'/.test(apiSrc) && !/title: '📅 每日早报'/.test(apiSrc),
  'rich 标题/徽标必须走 reportName'
)

/* ── C. 两副本逐时刻一致（云端 vs 小程序）── */
const HOURS = [0, 1, 4, 5, 9, 10, 11, 12, 14, 15, 18, 21, 22, 23]
const cloudOut = HOURS.map((h) => sandboxRun(REPORT_SRC, 'String(_autoReportLabel(' + h + '))'))
const feOut = HOURS.map((h) => sandboxRun(feAutoLabel, 'String(autoReportLabel(' + h + '))'))
check(
  'C1 云端 _autoReportLabel 与小程序 autoReportLabel **逐时刻输出一致**（同表 vm 真跑）',
  cloudOut.join('|') === feOut.join('|'),
  '云端：' + cloudOut.join(',') + ' / 前端：' + feOut.join(',')
)
const WANT = { 0: '每日夜报', 1: '每日夜报', 4: '每日夜报', 5: '每日早报', 9: '每日早报', 10: '每日早报', 11: '每日午报', 12: '每日午报', 14: '每日午报', 15: '每日晚报', 18: '每日晚报', 21: '每日晚报', 22: '每日夜报', 23: '每日夜报' }
const badH = HOURS.filter((h) => cloudOut[HOURS.indexOf(h)] !== WANT[h])
check(
  'C2 时段边界口径正确（5–10 早报 / 11–14 午报 / 15–21 晚报 / 其余夜报）',
  badH.length === 0,
  '不符的时点：' + badH.map((h) => h + '点=' + cloudOut[HOURS.indexOf(h)]).join(', ')
)
check(
  'C3 归一化函数 `_reportLabelOf` 会 trim，且空串不被固化',
  sandboxRun(REPORT_SRC, 'String(_reportLabelOf("  今日晚报  "))') === '今日晚报' &&
    sandboxRun(REPORT_SRC, 'String(_reportLabelOf(""))') === '每日午报',
  'trim 与「空 ⇒ 按时刻」都必须成立'
)

/* ── D. 每一个 _dailyBuild 调用点都带 label ── */
const buildCalls = (() => {
  const re = /await _dailyBuild\(/g
  let m
  let total = 0
  let withLabel = 0
  const miss = []
  while ((m = re.exec(apiSrc))) {
    total++
    const seg = apiSrc.slice(m.index, m.index + 420)
    if (/label:/.test(seg)) withLabel++
    else miss.push(apiSrc.slice(0, m.index).split('\n').length)
  }
  return { total, withLabel, miss }
})()
check(
  'D1 `_dailyBuild` 声明默认 label 字段，并把 cfg.label 传给 `_dailyRender`',
  /Object\.assign\(\{ template: 'simple', city: '北京', customText: '', label: '' \}, opts\)/.test(apiSrc) &&
    /_dailyRender\(cfg\.template, sections, cfg\.customText, cfg\.label\)/.test(apiSrc),
  '默认值缺 label 会让 opts 缺省时崩；不传 cfg.label 则名称白填'
)
check(
  'D2 全部 `await _dailyBuild(` 调用点都带 label（无遗漏路径）',
  buildCalls.total >= 7 && buildCalls.withLabel === buildCalls.total,
  '共 ' + buildCalls.total + ' 处，带 label ' + buildCalls.withLabel + ' 处；漏在第 ' + buildCalls.miss.join('/') + ' 行'
)

/* ── E. 任务源 label 贯通 + 时段名接通正文 ── */
check(
  'E1 写入侧 `_normTaskSource` 落库 label，且摘要用 `(label || \'每日早报\')`（**不把空串固化**）',
  /const label = String\(\(raw && raw\.label\) \|\| ''\)\.trim\(\)\.slice\(0, 20\)/.test(apiSrc) &&
    /\{ type: 'dailyReport', modules, template, city, customText, label \}/.test(apiSrc) &&
    /'📰 ' \+ \(label \|\| '每日早报'\) \+ ' · ' \+ modules\.length/.test(apiSrc),
  '🚨 写死默认名 = 午报又被写死成早报（原 bug 复活）'
)
check(
  'E2 读取侧 `_taskSourceOf` 携带 label（否则 build 拿不到名称）',
  /customText: String\(src\.customText \|\| ''\),\s*\n\s*label: String\(src\.label \|\| ''\)\.trim\(\)\.slice\(0, 20\)/.test(apiSrc),
  '读侧不归一 ⇒ 前端填的名称到点就丢'
)
check(
  'E3 `_taskBuildContent` 早报分支用 `_reportLabelOf(src.label)` 生成 rich 标题/徽标',
  /const reportName = _reportLabelOf\(src\.label\)/.test(apiSrc) &&
    /title: '📅 ' \+ reportName/.test(apiSrc) &&
    /badge: '📅 ' \+ reportName/.test(apiSrc),
  '预览卡片（订阅中心）与任务卡片都读这里'
)
check(
  'E4 「无群上下文版」（私聊 / 频道）同样传 label 并用它命名',
  (() => {
    const b = fnBody(apiSrc, '_taskBuildDailyNoGroup')
    return b.length > 200 && /label: src\.label/.test(b) && /'📅 ' \+ reportName/.test(b) &&
      /（无群上下文版）/.test(b)
  })(),
  '漏了 ⇒ 私聊/频道目标的标题仍顶着旧名'
)
check(
  'E5 时段名接通正文：`_periodReportLabel` 标准时段用统一命名 + 自定义时段用其 name',
  /const PERIOD_REPORT_LABEL = \{ morning: '每日早报', noon: '每日午报', evening: '每日晚报' \}/.test(apiSrc) &&
    periodLabel.length > 0 &&
    /PERIOD_REPORT_LABEL\[period\.key\] \|\| String\(period\.name \|\| ''\)\.trim\(\)/.test(periodLabel) &&
    sandboxRun('const PERIOD_REPORT_LABEL=' + JSON.stringify({ morning: '每日早报', noon: '每日午报', evening: '每日晚报' }) + '\n' + periodLabel,
      'String(_periodReportLabel({key:"noon",name:"午间版"}) + "|" + _periodReportLabel({key:"custom",name:"下午茶"}) + "|" + _periodReportLabel(null))') === '每日午报|下午茶|',
  '「每日早报定制」页的时段名必须能左右正文标题'
)
check(
  'E6 生成/发送/到点扫描三条路径都把时段名传进 `_dailyBuild`',
  /label: _periodReportLabel\(period\)/.test(apiSrc) &&
    (apiSrc.match(/label: _periodReportLabel\(period\)/g) || []).length >= 4,
  'generate / send / run_scheduled(全量) / autoCheck 四处'
)

/* ── F. 前端 ── */
check(
  'F1 任务表单新增「报告名称」输入框（value 绑 form.reportLabel + bindinput）',
  /报告名称/.test(feWxml) && /value="\{\{form\.reportLabel\}\}"/.test(feWxml) &&
    /bindinput="onReportLabel"/.test(feWxml) && /maxlength="20"/.test(feWxml),
  '没有输入框 = 用户无处填名字'
)
check(
  'F2 输入框提示语实时显示「当前发送时间对应的默认名」',
  /\{\{reportLabelAuto\}\}/.test(feWxml) && /reportLabelAuto: autoReportLabel\(/.test(feSrc),
  '否则「留空会变成什么」对用户不可见'
)
check(
  'F3 三段表单（新建 / 编辑 / 套模板）都回填 reportLabel',
  /form: \{[\s\S]{0,120}reportLabel: ''/.test(feSrc) &&
    // 编辑态：拦截旧 text 任务后，走到这里 isDaily 恒真 ⇒ 必然回填既有名称
    /reportLabel: isDaily \? String\(src\.label \|\| ''\) : ''/.test(feSrc) &&
    // 套模板：模板源固定 dailyReport ⇒ 直接回填模板预设名
    /reportLabel: String\(src\.label \|\| ''\)/.test(feSrc),
  '新建置空 / 编辑回填既有名称 / 套模板回填模板预设名 ⇒ 任一缺失都会让用户保存后丢名字'
)
check(
  'F4 `onHour` 同步刷新 reportLabelAuto（提示语跟着时间走）',
  /onHour\(e\) \{[\s\S]{0,200}reportLabelAuto: autoReportLabel\(idx\)/.test(feSrc),
  '时间改了提示语还是旧的，用户会被误导'
)
check(
  'F5 提交侧 `confirmCreate` 把 label（trim 后，空串原样）写进 source',
  /type: 'dailyReport', modules, template: f\.source\.template \|\| 'simple', city: f\.source\.city \|\| '北京',[\s\S]{0,160}label: String\(f\.reportLabel \|\| ''\)\.trim\(\)/.test(feSrc),
  '🚨 这里若固化成「每日早报」，前端的名称就永远生效不了'
)
check(
  'F6 预览把 label 一起带给云端（预览 ≡ 到点推送，同一条代码路径）',
  /daily_report2\/generate'[\s\S]{0,340}label: String\(f\.reportLabel \|\| ''\)\.trim\(\)/.test(feSrc),
  '预览不带 label ⇒ 预览一套、实发一套'
)
check(
  'F7 列表标签用 `src.label || autoReportLabel(t.hour)`（任务没填名也按该任务的时间显示）',
  decorate.length > 0 && /String\(src\.label \|\| ''\)\.trim\(\) \|\| autoReportLabel\(t && t\.hour\)/.test(decorate) &&
    /'📰 ' \+ rn/.test(decorate),
  '列表还写死「每日早报」= 用户截图里看到的那个 bug'
)
check(
  'F8 前端不再写死 `📰 每日早报 · N 个模块` 摘要',
  !/'📰 每日早报 · ' \+/.test(feSrc),
  '摘要必须从 rn 拼'
)

/* ── 输出 ── */
let failed = 0
/* ── G. 前端「报告名」单一真源 + 订阅中心同样按时刻命名（2026-10-05）──
   事故：定时任务页早已按时刻显示早/午/晚报，但**订阅中心**的定时推送列表仍写死
   `def.label`（恒为「每日早报」）⇒ 用户看到 12:00/17:00 的任务也叫「每日早报」。
   根因是 `autoReportLabel` 只存在于 tasks.js 一份副本，订阅中心够不着。 */
check('G1 autoReportLabel 的**唯一前端定义**在 data/daily-modules.js（单一真源）',
  fnBody(modSrc, 'autoReportLabel') !== '' && fnBody(feSrc, 'autoReportLabel') === '',
  'tasks.js 仍留有本地副本定义 ⇒ 又变成两份，改一处漏一处')
check('G2 daily-modules.js 已导出 autoReportLabel',
  /module\.exports\s*=\s*\{[\s\S]{0,600}autoReportLabel/.test(modSrc))
check('G3 tasks 页从 daily-modules 引入 autoReportLabel（不再本地定义）',
  /autoReportLabel/.test(feSrc) && /require\([^)]*daily-modules/.test(feSrc),
  'tasks.js 未从 daily-modules 引入 autoReportLabel')
check('G4 订阅中心 _taskRow 按时刻命名（不再直接用 def.label 当报告名）',
  (function () {
    const m = methodBody(subSrc, '_taskRow')
    return !!m && /autoReportLabel\(/.test(m) && /src\.label/.test(m)
  })(), '订阅中心 _taskRow 仍用 def.label ⇒ 午报/晚报显示成早报')
check('G5 订阅中心只对 dailyReport 走时刻命名（其它源仍用 def.label）',
  (function () {
    const m = methodBody(subSrc, '_taskRow')
    return !!m && /src\.type === 'dailyReport'/.test(m)
  })(), '非早报源也被按时刻改名，会把「网上搜索」显示成「每日午报」')
check('G6 显式填写的报告名优先于时刻推断（src.label || autoReportLabel）',
  (function () {
    const m = methodBody(subSrc, '_taskRow')
    return !!m && /String\(src\.label \|\| ''\)\.trim\(\) \|\| autoReportLabel\(/.test(m)
  })(), '显式命名未优先')

console.log('══════ 守卫：日报「报告名称」（午报不再显示早报）══════')
for (const c of checks) {
  console.log('  ' + (c.ok ? '✅' : '❌') + ' ' + c.name + (c.ok ? '' : '\n       ↳ ' + c.detail))
  if (!c.ok) failed++
}
console.log('')
if (failed) {
  console.log('❌ ' + failed + ' 项未通过（标题写死 / 名称丢失 / 两副本漂移 / 有路径漏传 label）')
  process.exit(1)
}
console.log('✅ 全部 ' + checks.length + ' 项通过')
process.exit(0)
