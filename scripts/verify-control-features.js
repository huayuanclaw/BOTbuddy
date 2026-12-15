/**
 * verify-control-features.js
 * ─────────────────────────────────────────────────────────────
 * 守卫目标：控制页「功能中心」8 卡片（2026-10-22 自仪表盘整块迁来）。
 *
 * 前身：verify-dashboard-features.js（2026-10-20 P0 走查报告项）。
 * 迁移原因：仪表盘越堆越长，首页只留状态概览；8 个「未入顶部导航」的管理页
 *   直达入口（自定义菜单/多群广播/日志中心/环境检查/插片中心/违禁词/定时群发/
 *   活跃度雷达）统一收到「控制」页（主导航常驻页），一处管理、一处维护。
 *
 * 验证方式（5 组）：
 *   A. 静态：control.wxml 含 8 个 feature-btn，每个 bindtap=goFeature + data-path；
 *      8 个 data-path 全部按 app.json「主包/分包 root」真实解析到已注册页面
 *      （防写到未注册路径 → 编译期直接失败）。
 *   B. 网格纪律：按钮数 % 列数 === 0（禁半行孤钮，admin quick-grid 同款铁律）
 *      + .feature-btn 固定高度 + .feature-text nowrap + hover-class 反馈类真定义。
 *   C. 行为：control.js 的 goFeature vm 真跑 4 场景——成功 URL 正确不弹 toast /
 *      fail 弹兜底 / 无 path 早退零调用 / 目标即当前页不跳转（防自跳报错）。
 *   D. wxml 每个图标类必真在 app.wxss 定义（配不存在图标自证，防恒绿）。
 *   E. 反向锁：仪表盘必须「已搬空」——dashboard.wxml 无 feature-btn 卡片、
 *      dashboard.js 无 goFeature 定义、dashboard.wxss 无 .feature-grid 死样式。
 *      （防搬迁只做一半：两页各留一份 ⇒ 双入口 + 样式漂移）
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '../miniprogram')
const APP_JSON = path.join(ROOT, 'app.json')
const APP_WXSS = path.join(ROOT, 'app.wxss')
const CTL_WXML = path.join(ROOT, 'pages/control/control.wxml')
const CTL_JS = path.join(ROOT, 'pages/control/control.js')
const CTL_WXSS = path.join(ROOT, 'pages/control/control.wxss')
const DASH_WXML = path.join(ROOT, 'pages/dashboard/dashboard.wxml')
const DASH_JS = path.join(ROOT, 'pages/dashboard/dashboard.js')
const DASH_WXSS = path.join(ROOT, 'pages/dashboard/dashboard.wxss')

let failures = 0
function assert(cond, msg) {
  if (cond) console.log('  ✓ ' + msg)
  else { console.error('  [FAIL] ' + msg); failures++ }
}

// 提取函数体（大括号配平，前置否定 [^\w.$] 防误匹配 xxxGoFeature 之类）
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

const ctlWxml = fs.readFileSync(CTL_WXML, 'utf8')
const ctlJs = fs.readFileSync(CTL_JS, 'utf8')
const ctlWxss = fs.readFileSync(CTL_WXSS, 'utf8')
const dashWxml = fs.readFileSync(DASH_WXML, 'utf8')
const dashJs = fs.readFileSync(DASH_JS, 'utf8')
const dashWxss = fs.readFileSync(DASH_WXSS, 'utf8')
const appJson = JSON.parse(fs.readFileSync(APP_JSON, 'utf8'))
const appWxss = fs.readFileSync(APP_WXSS, 'utf8')

// ═══════════════════════════════════════════════════════════════
console.log('A. 静态：8 个 feature-btn 绑定 goFeature + data-path 全部已注册')

// 逐个匹配元素自身标签（容忍 class 与 bindtap 之间插入 hover-class 等属性，
// 但仍要求「同一标签内」同时具备 class="feature-btn" / bindtap="goFeature" / data-path）
const BTN_RE = /<view\s+class="feature-btn"[^>]*?bindtap="goFeature"[^>]*?data-path="([^"]+)"[^>]*>/g
const btnPaths = []
let m
while ((m = BTN_RE.exec(ctlWxml)) !== null) btnPaths.push(m[1])
assert(btnPaths.length === 8, 'control.wxml 含 8 个 feature-btn 卡片（实际 ' + btnPaths.length + ' 个）')

// 期望的 8 个管理页（未入顶部导航、需控制页直达）
const EXPECTED = [
  '/pages/menu/menu',
  '/pages/broadcast/index/index',
  '/pages/logs/logs',
  '/pages/envcheck/envcheck',
  '/pages/plugins/plugins',
  '/pages/wordfilter/wordfilter',
  '/pages/tasks/tasks',
  '/pages/activity/activity'
]
EXPECTED.forEach(p => {
  assert(btnPaths.indexOf(p) >= 0, '功能中心含直达卡片 → ' + p)
})
assert(btnPaths.length === EXPECTED.length && EXPECTED.every(p => btnPaths.indexOf(p) >= 0),
  '卡片集合与期望 8 项一一对应（无多无少，实际 ' + btnPaths.length + '）')

// 每个 data-path 必须按 app.json 主包/分包 root 真实解析到已注册页面
const registered = new Set()
;(appJson.pages || []).forEach(p => registered.add(p))
;(appJson.subPackages || []).forEach(sp => {
  const root = sp.root.replace(/\/+$/, '')
  ;(sp.pages || []).forEach(p => registered.add(root + '/' + p))
})
assert(registered.size >= 150, '自证：app.json 注册页集合非空（共 ' + registered.size + ' 页，防下面断言恒绿）')
btnPaths.forEach(p => {
  const rel = p.replace(/^\//, '')
  assert(registered.has(rel), 'data-path 按根解析后确已注册：' + p)
})

// handler 必须在 control.js 真存在（wxml 绑定名打错 ⇒ 真机点了静默无反应）
assert(/^\s{2}goFeature\s*\(/m.test(ctlJs), 'control.js 定义 goFeature 方法（wxml 绑定名与实现对齐）')

// ═══════════════════════════════════════════════════════════════
console.log('B. 网格纪律：按钮数 % 列数 === 0 + 固定高度 + 文字 nowrap + 按压反馈')
const colMatch = ctlWxss.match(/\.feature-grid\s*\{[^}]*grid-template-columns:\s*repeat\((\d+),\s*1fr\)/)
assert(!!colMatch, 'control.wxss 定义 .feature-grid 列数 repeat(N, 1fr)')
const cols = colMatch ? parseInt(colMatch[1], 10) : 0
assert(cols > 0, '列数可解析为正整数（实际 ' + cols + '）')
assert(btnPaths.length % cols === 0,
  '按钮数(' + btnPaths.length + ') % 列数(' + cols + ') === 0 ⇒ 无半行孤钮（历史 bug：4 列 5 钮）')
assert(/\.feature-btn\s*\{[^}]*height:\s*148rpx/.test(ctlWxss),
  '.feature-btn 固定高度 148rpx（两行严格等高，文字单行不撑破）')
assert(/\.feature-text\s*\{[^}]*white-space:\s*nowrap/.test(ctlWxss),
  '.feature-text white-space:nowrap（4 列宽度有限，5 字标签必须单行）')
assert(/\.feature-grid\s*\{/.test(ctlWxss) && /\.feature-icon\s*\{/.test(ctlWxss) && /\.feature-center\s*\{/.test(ctlWxss),
  'control.wxss 定义 .feature-grid / .feature-icon / .feature-center（wxml 类必真在 wxss 定义）')
// 真机 view 的 :active 不可靠 ⇒ 必须走 hover-class，且该类必须真在 wxss 定义
assert(ctlWxml.indexOf('hover-class="feature-btn-press"') >= 0,
  'wxml 8 个卡片均带 hover-class="feature-btn-press"（真机 :active 不可靠）')
assert((ctlWxml.match(/hover-class="feature-btn-press"/g) || []).length === 8,
  'hover-class 覆盖全部 8 个卡片（实际 ' + (ctlWxml.match(/hover-class="feature-btn-press"/g) || []).length + ' 个）')
assert(/\.feature-btn-press\s*\{/.test(ctlWxss), 'control.wxss 定义 .feature-btn-press（hover-class 不落空）')

// ═══════════════════════════════════════════════════════════════
console.log('C. 行为：goFeature vm 真跑 4 场景')
const goFeatureBody = extractFnBody(ctlJs, 'goFeature')
assert(!!goFeatureBody, 'control.js 含 goFeature() 方法（大括号配平提取）')
assert(!!goFeatureBody && goFeatureBody.length > 100,
  '自证：提取到的函数体长度 > 100（实际 ' + (goFeatureBody ? goFeatureBody.length : 0) + '，防提取到空壳假绿）')
if (goFeatureBody) {
  // 场景 1：正常 path 且非当前页 → navigateTo 带正确 URL，不弹 toast
  {
    const calls = { navigateTo: [], showToast: [] }
    const wx = {
      navigateTo(o) { calls.navigateTo.push(o) },
      showToast(o) { calls.showToast.push(o) }
    }
    const getCurrentPages = () => [{ route: 'pages/control/control' }]
    const fn = vm.runInNewContext('(function (e) ' + goFeatureBody + ')', { wx, getCurrentPages })
    fn.call({}, { currentTarget: { dataset: { path: '/pages/menu/menu' } } })
    assert(calls.navigateTo.length === 1 && calls.navigateTo[0].url === '/pages/menu/menu',
      'vm 真跑：正常卡片 → wx.navigateTo → /pages/menu/menu（URL 正确）')
    assert(calls.showToast.length === 0, 'vm 真跑：成功路径不弹 toast（无噪音反馈）')
  }
  // 场景 2：navigateTo 失败 → toast 兜底（不许静默）
  {
    const calls = { navigateTo: [], showToast: [] }
    const wx = {
      navigateTo(o) { calls.navigateTo.push(o); if (typeof o.fail === 'function') o.fail(new Error('mock')) },
      showToast(o) { calls.showToast.push(o) }
    }
    const getCurrentPages = () => [{ route: 'pages/control/control' }]
    const fn = vm.runInNewContext('(function (e) ' + goFeatureBody + ')', { wx, getCurrentPages })
    fn.call({}, { currentTarget: { dataset: { path: '/pages/logs/logs' } } })
    assert(calls.showToast.length === 1 && /暂不可用/.test(calls.showToast[0].title || ''),
      'vm 真跑：跳转失败弹「暂不可用」toast 兜底（不静默）')
  }
  // 场景 3：无 path（事件不带 dataset.path）→ 零调用早退
  {
    const calls = { navigateTo: [], showToast: [] }
    const wx = {
      navigateTo(o) { calls.navigateTo.push(o) },
      showToast(o) { calls.showToast.push(o) }
    }
    const getCurrentPages = () => [{ route: 'pages/control/control' }]
    const fn = vm.runInNewContext('(function (e) ' + goFeatureBody + ')', { wx, getCurrentPages })
    fn.call({}, { currentTarget: { dataset: {} } })
    fn.call({}, {})
    assert(calls.navigateTo.length === 0 && calls.showToast.length === 0,
      'vm 真跑：无 path 事件零调用早退（防空 dataset 崩溃）')
  }
  // 场景 4：目标即当前页 → 不跳转（防 navigateTo 自跳报错）
  {
    const calls = { navigateTo: [], showToast: [] }
    const wx = {
      navigateTo(o) { calls.navigateTo.push(o) },
      showToast(o) { calls.showToast.push(o) }
    }
    const getCurrentPages = () => [{ route: 'pages/plugins/plugins' }]
    const fn = vm.runInNewContext('(function (e) ' + goFeatureBody + ')', { wx, getCurrentPages })
    fn.call({}, { currentTarget: { dataset: { path: '/pages/plugins/plugins' } } })
    assert(calls.navigateTo.length === 0 && calls.showToast.length === 0,
      'vm 真跑：目标即当前页 → 无任何跳转（防自跳报错）')
  }
}

// ═══════════════════════════════════════════════════════════════
console.log('D. 图标类：wxml 真引用 + app.wxss 真定义（双向锁，防改名假绿）')
const EXPECTED_ICONS = ['mi-list', 'mi-horn', 'mi-clip', 'mi-sig', 'mi-cube', 'mi-lock', 'mi-clock', 'mi-chart']
const iconRe = /<view class="mi (mi-[a-z-]+) mi-c-cyan feature-icon"><\/view>/g
const wxmlIcons = []
while ((m = iconRe.exec(ctlWxml)) !== null) wxmlIcons.push(m[1])
assert(wxmlIcons.length === 8, 'wxml 8 个 feature-btn 各带一个 mi 图标（实际 ' + wxmlIcons.length + ' 个）')
EXPECTED_ICONS.forEach(ic => {
  assert(wxmlIcons.indexOf(ic) >= 0, 'wxml 真引用 .' + ic + '（防改名后 D 组恒绿）')
})
wxmlIcons.forEach(ic => {
  assert(new RegExp('\\.' + ic + '\\b').test(appWxss), 'app.wxss 定义 .' + ic + '（wxml 引用的图标真实存在）')
})
assert(!/\.mi-nonexistent-xyz\b/.test(appWxss),
  '自证：app.wxss 不含 .mi-nonexistent-xyz（证明图标探测器对假类名返回 false，防恒绿）')

// ═══════════════════════════════════════════════════════════════
console.log('E. 反向锁：仪表盘必须已搬空（防只搬一半 ⇒ 双入口 + 样式漂移）')
// ⚠️ 剔注释后扫描：搬迁注释里必然提到「功能中心 / goFeature / 守卫名」，不剔会被注释骗红
function stripComments(src) {
  return src
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
}
const dwxRaw = dashWxml
const dwx = stripComments(dwxRaw)
const djsRaw = dashJs
const djs = stripComments(djsRaw)
const dwsRaw = dashWxss
const dws = stripComments(dwsRaw)
assert(dwxRaw.length - dwx.length > 50 && dwx.length > 1000,
  '自证：剔注释确实生效（wxml 原文 ' + dwxRaw.length + ' → 剔后 ' + dwx.length + '，防「剔太狠恒真」）')
// 注释里保留了「功能中心」字样说明搬迁原因，故只锁「可执行标记」：卡片元素与方法定义
assert(!/class="feature-btn"/.test(dwx), 'dashboard.wxml 已无 feature-btn 卡片（入口唯一）')
assert(!/\bgoFeature\s*\(\s*e\s*\)\s*\{/.test(djs), 'dashboard.js 已无 goFeature 方法定义（不留死代码）')
assert(!/\.feature-grid\s*\{/.test(dws), 'dashboard.wxss 已无 .feature-grid 死样式（样式不双份）')
assert(!/\.feature-btn\s*\{/.test(dws), 'dashboard.wxss 已无 .feature-btn 死样式')
// 自证反向探测器有效：同一正则对「确实存在」的 control 文件应返回 true
assert(/\.feature-grid\s*\{/.test(ctlWxss) && /class="feature-btn"/.test(ctlWxml),
  '自证：反向正则对 control 侧返回 true（证明上面的 !test 不是恒真）')

console.log('')
if (failures === 0) { console.log('✅ verify-control-features: ALL PASS'); process.exit(0) }
else { console.error('❌ verify-control-features: ' + failures + ' 项失败'); process.exit(1) }
