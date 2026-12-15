/**
 * verify-services-entry.js
 * ─────────────────────────────────────────────────────────────
 * 守卫目标：pages/services 开放入口（2026-10-20，走查报告遗留项）。
 *
 * 背景：services 页面功能完整（services/list + services/toggle 启停），但 app.js
 * 导航项带 hidden:true 且注释「页面未开发」已过时 ⇒ 实际状态是「app.json 注册了、
 * 用户却只能从 设置→插片中心→找卡→进入 四级深进入」——找不到，且审核遍历已注册
 * 页面有残留风险。本次开放入口：① app.js 摘 hidden 恢复插片清单设计的导航位；
 * ② 仪表盘加常驻卡片（goServices）做首页直达。
 *
 * 验证方式：
 *   A. 静态：BASE_NAV_PAGES 含 services 项（路径正确）且全表无任何 hidden 项
 *      （否定断言配自证：提取非空 + 正对照证明 hidden 探测器有效）；
 *      并锁 app.js 的 BASE→filter(!hidden)→sliceNavPages→navPages 链条真实存在。
 *   B. 行为：真跑 utils/slices.js —— 默认启用集合下 sliceNavPages 保留 services
 *      （导航看得见）；显式关闭 services 插片后移除（门控是活的，防恒绿）；
 *      清单条目 nav:true/defaultOn:true（设计意图）。
 *   C. 控制页（2026-10-22 自仪表盘整块迁来）：services-entry 卡片（bindtap=goServices，
 *      锚在元素自身标签）+ goServices 方法 vm 真跑（成功跳转 URL 正确 / fail 时 toast 兜底）
 *      + wxml 每个类必真在 wxss 定义；**反向锁**钉死仪表盘已搬空
 *      （wxml 无卡片 / js 无方法 / wxss 无死样式，防只搬一半 ⇒ 双入口）。
 *   D. 页面本体：app.json 仍注册 + services.js 仍调 services/list 与 services/toggle
 *      （开放入口不能把页面功能改坏）。
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '../miniprogram')
const APP_JS = path.join(ROOT, 'app.js')
const APP_JSON = path.join(ROOT, 'app.json')
const DASH_WXML = path.join(ROOT, 'pages/dashboard/dashboard.wxml')
const DASH_JS = path.join(ROOT, 'pages/dashboard/dashboard.js')
const DASH_WXSS = path.join(ROOT, 'pages/dashboard/dashboard.wxss')
const CTL_WXML = path.join(ROOT, 'pages/control/control.wxml')
const CTL_JS = path.join(ROOT, 'pages/control/control.js')
const CTL_WXSS = path.join(ROOT, 'pages/control/control.wxss')
const SERVICES_JS = path.join(ROOT, 'pages/services/services.js')

let failures = 0
function assert(cond, msg) {
  if (cond) console.log('  ✓ ' + msg)
  else { console.error('  [FAIL] ' + msg); failures++ }
}

// ── 剔注释后扫描（项目铁律：注释里「引用」了 X，整份源码扫会假红）──
// 2026-10-22 实战：搬迁注释里写了「守卫 scripts/verify-services-entry.js 反向锁死」，
// 结果反向正则 /services-entry/ 被注释命中 ⇒ 明明已搬空却报红。
function stripComments(src) {
  return src
    .replace(/<!--[\s\S]*?-->/g, '')   // wxml 注释
    .replace(/\/\*[\s\S]*?\*\//g, '')  // 块注释
    .replace(/^\s*\/\/.*$/gm, '')      // 行注释
}

// 大括号/方括号配平提取：BASE_NAV_PAGES = [ ... ]
function extractBrace(src, anchor) {
  const start = src.indexOf(anchor)
  if (start < 0) return null
  let i = src.indexOf('[', start)
  if (i < 0) return null
  let depth = 0
  for (; i < src.length; i++) {
    const c = src[i]
    if (c === '[') depth++
    else if (c === ']') { depth--; if (depth === 0) return src.slice(start, i + 1) }
  }
  return null
}

// 提取函数体（大括号配平，前置否定 [^\w.$] 防误匹配 originalOnLoad 之类）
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

const appSrc = fs.readFileSync(APP_JS, 'utf8')

// ═══════════════════════════════════════════════════════════════
console.log('A. 静态：services 导航项摘除 hidden + app.js 链条完整')
const navBlock = extractBrace(appSrc, 'const BASE_NAV_PAGES = [')
assert(!!navBlock, '能从 app.js 提取 BASE_NAV_PAGES')
if (!navBlock) { console.error('[FAIL] 中止'); process.exit(1) }

let baseNav
try {
  baseNav = vm.runInNewContext('(' + navBlock.slice(navBlock.indexOf('[')) + ')')
} catch (e) {
  assert(false, 'BASE_NAV_PAGES 可解析为数组：' + e.message); console.error('[FAIL] 中止'); process.exit(1)
}
assert(Array.isArray(baseNav) && baseNav.length >= 13, 'BASE_NAV_PAGES 解析为数组（原有 7 + G1 增 4 + huahua + services ≥ 13，实际 ' + (baseNav || []).length + '）')

const svcEntry = (baseNav || []).find(p => p.key === 'services')
assert(!!svcEntry, 'BASE_NAV_PAGES 含 services 导航项（提取自证：数组含 ' + (baseNav || []).length + ' 项）')
assert(!!svcEntry && svcEntry.path === '/pages/services/services', 'services 导航项路径正确 → /pages/services/services')

// 否定断言配自证：svcEntry 不得带 hidden
const HIDDEN_DETECTOR = /hidden:\s*true/
assert(HIDDEN_DETECTOR.test("{ key: 'x', hidden: true }"), '自证：hidden 探测器对 hidden:true 有效（正对照，防否定断言恒绿）')
const svcRaw = navBlock.match(/\{\s*key:\s*'services'[\s\S]*?\}/)
assert(!!svcRaw && svcRaw[0].indexOf("key: 'services'") >= 0, '自证：services 条目原文可提取（非空，否定断言有据）')
assert(!!svcEntry && !svcEntry.hidden, 'services 导航项未带 hidden（否则 VISIBLE_NAV_PAGES 过滤后不显示）')

// 更强不变量：全表无任何 hidden 项（services 曾是最后一个 hidden 临时项）
const hiddenEntries = (baseNav || []).filter(p => p.hidden)
assert(hiddenEntries.length === 0, 'BASE_NAV_PAGES 全表无 hidden 项（临时隐藏机制已清空，实际 hidden 数 ' + hiddenEntries.length + '）')

// app.js 链条：BASE → filter(!hidden) → sliceNavPages → globalData.navPages
assert(/const VISIBLE_NAV_PAGES = BASE_NAV_PAGES\.filter\(p => !p\.hidden\)/.test(appSrc),
  'app.js 存在 BASE_NAV_PAGES.filter(!hidden) → VISIBLE_NAV_PAGES（摘 hidden 才能进可见集）')
assert(/globalData\.navPages = slices\.sliceNavPages\(VISIBLE_NAV_PAGES/.test(appSrc),
  'app.js _applySliceNav 用 sliceNavPages(VISIBLE_NAV_PAGES, enabledSlices) 写 globalData.navPages（链条末端）')

// ═══════════════════════════════════════════════════════════════
console.log('B. 行为：sliceNavPages 真跑——默认看得见、显式关闭才隐藏')
const slices = require(path.join(ROOT, 'utils/slices.js'))

const enabledDefault = slices.resolveEnabled({})
assert(enabledDefault.services === true, 'resolveEnabled({}).services === true（defaultOn:true，未被 locked/hidden 干扰）')

const filteredDefault = slices.sliceNavPages(baseNav, enabledDefault).map(p => p.path)
assert(filteredDefault.indexOf('/pages/services/services') >= 0,
  'sliceNavPages(默认启用) 保留 services 导航项 ⇒ 顶部导航栏看得见')

const enabledOff = slices.resolveEnabled({ services: false })
const filteredOff = slices.sliceNavPages(baseNav, enabledOff).map(p => p.path)
assert(filteredOff.indexOf('/pages/services/services') < 0,
  'sliceNavPages(显式关闭 services) 移除该导航项 ⇒ 门控是活的（防上面「保留」断言恒绿）')

const svcSlice = slices.SLICES.find(s => s.id === 'services')
assert(!!svcSlice, 'slices-manifest 含 services 插片条目（自证：清单共 ' + slices.SLICES.length + ' 项）')
assert(!!svcSlice && svcSlice.nav === true, 'services 插片 nav:true（设计意图即占导航位，本次只是纠正 hidden hack）')
assert(!!svcSlice && svcSlice.entry === '/pages/services/services', 'services 插片 entry 与导航项路径一致')

// ═══════════════════════════════════════════════════════════════
console.log('C. 控制页：services-entry 卡片（2026-10-22 自仪表盘迁来）+ goServices vm 真跑 + wxss 类定义')
const ctlWxml = fs.readFileSync(CTL_WXML, 'utf8')
assert(/<view class="card services-entry" bindtap="goServices">/.test(ctlWxml),
  'control.wxml 含 services-entry 卡片且 bindtap=goServices（断言锚在元素自身标签）')
assert(/services-entry-title/.test(ctlWxml) && /服务应用/.test(ctlWxml),
  'services-entry 卡片含标题「服务应用」（用户可识别）')

const ctlJs = fs.readFileSync(CTL_JS, 'utf8')
const goSvcBody = extractFnBody(ctlJs, 'goServices')
assert(!!goSvcBody, 'control.js 含 goServices() 方法（大括号配平提取）')
if (goSvcBody) {
  // 场景 1：跳转成功 → navigateTo 带正确 URL，不误弹 toast
  const calls1 = { navigateTo: [], showToast: [] }
  const wxOk = {
    navigateTo(o) { calls1.navigateTo.push(o) },
    showToast(o) { calls1.showToast.push(o) }
  }
  const fn1 = vm.runInNewContext('(function () ' + goSvcBody + ')', { wx: wxOk })
  fn1.call({})
  assert(calls1.navigateTo.length === 1 && calls1.navigateTo[0].url === '/pages/services/services',
    'vm 真跑：goServices 成功路径 wx.navigateTo → /pages/services/services')
  assert(calls1.showToast.length === 0, 'vm 真跑：成功路径不弹 toast（无噪音反馈）')

  // 场景 2：跳转失败 → fail 兜底 toast（不许静默）
  const calls2 = { navigateTo: [], showToast: [] }
  const wxFail = {
    navigateTo(o) { calls2.navigateTo.push(o); if (typeof o.fail === 'function') o.fail(new Error('mock')) },
    showToast(o) { calls2.showToast.push(o) }
  }
  const fn2 = vm.runInNewContext('(function () ' + goSvcBody + ')', { wx: wxFail })
  fn2.call({})
  assert(calls2.showToast.length === 1 && /暂不可用/.test(calls2.showToast[0].title || ''),
    'vm 真跑：goServices 失败路径弹「暂不可用」toast 兜底（不静默）')
}

// wxml 类必真在 wxss 定义（项目铁律）
const ctlWxss = fs.readFileSync(CTL_WXSS, 'utf8')
;['services-entry', 'services-entry-left', 'services-entry-title', 'services-entry-desc', 'services-entry-go'].forEach(cls => {
  assert(new RegExp('\\.' + cls + '\\s*\\{').test(ctlWxss), 'control.wxss 定义 .' + cls + '（wxml 类必真在 wxss 定义）')
})

// 反向锁：仪表盘必须已搬空（防只搬一半 ⇒ 双入口 + 死代码/死样式）
// ⚠️ 剔注释后扫描：搬迁注释里必然提到本守卫名与类名，不剔就是恒红
const dashWxmlRaw = fs.readFileSync(DASH_WXML, 'utf8')
const dashJsRaw = fs.readFileSync(DASH_JS, 'utf8')
const dashWxssRaw = fs.readFileSync(DASH_WXSS, 'utf8')
const dashWxml = stripComments(dashWxmlRaw)
const dashJs = stripComments(dashJsRaw)
const dashWxss = stripComments(dashWxssRaw)
assert(dashWxmlRaw.length - dashWxml.length > 50 && dashWxml.length > 1000,
  '自证：stripComments 确实剔除了 wxml 注释（原文 ' + dashWxmlRaw.length + ' → 剔后 ' + dashWxml.length + '，防「剔太狠恒真」）')
assert(!/services-entry/.test(dashWxml), 'dashboard.wxml 已无 services-entry 卡片（入口唯一，防双入口）')
assert(!/goServices\s*\(/.test(dashJs), 'dashboard.js 已无 goServices 方法定义（不留死代码）')
assert(!/\.services-entry/.test(dashWxss), 'dashboard.wxss 已无任何 .services-entry-* 死样式（样式不双份）')
assert(/services-entry/.test(ctlWxml) && /goServices\s*\(/.test(ctlJs) && /\.services-entry\s*\{/.test(ctlWxss),
  '自证：反向正则对 control 侧返回 true（证明上面的 !test 不是恒真）')

// ═══════════════════════════════════════════════════════════════
console.log('D. 页面本体：注册仍在 + 功能 API 完好')
const appJson = fs.readFileSync(APP_JSON, 'utf8')
assert(/"pages\/services\/services"/.test(appJson), 'app.json 仍注册 pages/services/services（页面可达的前提）')
const svcJs = fs.readFileSync(SERVICES_JS, 'utf8')
assert(/services\/list\b/.test(svcJs), 'services.js 仍调用 services/list（列表功能未坏）')
assert(/services\/toggle\b/.test(svcJs), 'services.js 仍调用 services/toggle（启停功能未坏；\\b 词边界防 services/toggleX 之类子串误过）')

console.log('')
if (failures === 0) { console.log('✅ verify-services-entry: ALL PASS'); process.exit(0) }
else { console.error('❌ verify-services-entry: ' + failures + ' 项失败'); process.exit(1) }
