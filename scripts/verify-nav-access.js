/**
 * verify-nav-access.js
 * ─────────────────────────────────────────────────────────────
 * 守卫目标：走查报告 G1 / G3 / G7 三项导航与入口可达性修复。
 *
 * G1：把「个人中心/设置/后台管理/命令库」提进顶部导航常驻
 *   （原来只在折叠设置区，用户找不到）。导航项集中在 app.js 的 BASE_NAV_PAGES，
 *   各页 wx:for app.navPages 渲染。
 * G3：未绑机器人引导从整屏大卡（bot-guide-mask）改为顶部内联横幅（bot-guide-banner），不挡内容。
 * G7：huahua 养花应用（≈95 页）加双入口——顶部导航项「花园」+ 仪表盘「🌸 花园助手」卡片。
 *
 * 验证方式：
 *   A. 静态：app.js 含 5 个新导航项（profile/settings/admin/commands/huahua）且未 hidden；
 *      bot-guide 模板/wxss 已从 mask 大卡切到 banner 横幅（否定断言防回退）。
 *   B. 行为：用 utils/slices.js 的 sliceNavPages 对 BASE_NAV_PAGES 过滤，
 *      确认这 5 项路径在过滤后仍保留（证明 nav:false 插片条目不会把它们藏掉）。
 *   C. 仪表盘：dashboard.wxml 含 goHuahua 卡片绑定；dashboard.js 含 goHuahua 方法。
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '../miniprogram')
const APP_JS = path.join(ROOT, 'app.js')
const BOT_WXML = path.join(ROOT, 'templates/bot-guide.wxml')
const BOT_WXSS = path.join(ROOT, 'templates/bot-guide.wxss')
const DASH_WXML = path.join(ROOT, 'pages/dashboard/dashboard.wxml')
const DASH_JS = path.join(ROOT, 'pages/dashboard/dashboard.js')
const CTL_WXML = path.join(ROOT, 'pages/control/control.wxml')
const CTL_JS = path.join(ROOT, 'pages/control/control.js')

let failures = 0
function assert(cond, msg) {
  if (cond) console.log('  ✓ ' + msg)
  else { console.error('  ✗ ' + msg); failures++ }
}

// 大括号配平提取
function extractBrace(src, anchor, closeChar) {
  const start = src.indexOf(anchor)
  if (start < 0) return null
  let i = src.indexOf('[', start) // BASE_NAV_PAGES = [ ... ]
  if (i < 0) return null
  let depth = 0
  for (; i < src.length; i++) {
    const c = src[i]
    if (c === '[') depth++
    else if (c === ']') { depth--; if (depth === 0) return src.slice(start, i + 1) }
  }
  return null
}

const appSrc = fs.readFileSync(APP_JS, 'utf8')

console.log('A. 静态断言')
const navBlock = extractBrace(appSrc, 'const BASE_NAV_PAGES = [', ']')
assert(!!navBlock, '能从 app.js 提取 BASE_NAV_PAGES')
if (!navBlock) { console.error('[FAIL] 中止'); process.exit(1) }

const expectNav = [
  { key: 'profile', path: '/pages/profile/profile' },
  { key: 'settings', path: '/pages/settings/settings' },
  { key: 'admin', path: '/pages/admin/admin' },
  { key: 'commands', path: '/pages/commands/commands' },
  { key: 'huahua', path: '/subpackages/huahua/pages/index/index' }
]
expectNav.forEach(e => {
  const re = new RegExp("key:\\s*'" + e.key + "'[\\s\\S]*?path:\\s*'" + e.path.replace(/\//g, '\\/') + "'")
  assert(re.test(navBlock), `BASE_NAV_PAGES 含导航项 ${e.key} → ${e.path}`)
  // 必须未 hidden
  const entryRe = new RegExp("key:\\s*'" + e.key + "'[\\s\\S]*?\\}")
  const entry = navBlock.match(entryRe)
  assert(entry && !/hidden:\s*true/.test(entry[0]), `导航项 ${e.key} 未被 hidden（否则不显示）`)
})

// G3 模板：已从 mask 大卡切到 banner 横幅
const botWxml = fs.readFileSync(BOT_WXML, 'utf8')
assert(/class="bot-guide-banner"/.test(botWxml), 'bot-guide 模板根节点为 bot-guide-banner（内联横幅）')
assert(!/bot-guide-mask/.test(botWxml), 'bot-guide 模板不再使用 bot-guide-mask（否定断言：防回退成整屏遮罩）')
assert(!/bot-guide-card/.test(botWxml), 'bot-guide 模板不再使用 bot-guide-card 大卡结构')
assert(!/bot-guide-steps/.test(botWxml), 'bot-guide 模板去除多步引导大卡（改为紧凑横幅）')
assert(/bindtap="goToSettings"/.test(botWxml), 'bot-guide 横幅仍保留「去绑定」按钮入口')

const botWxss = fs.readFileSync(BOT_WXSS, 'utf8')
assert(/\.bot-guide-banner\s*\{/.test(botWxss), 'bot-guide.wxss 定义 .bot-guide-banner 横幅样式')
assert(!/\.bot-guide-mask/.test(botWxss), 'bot-guide.wxss 已删除 .bot-guide-mask 旧遮罩样式（否定断言）')
assert(!/position:\s*fixed/.test(botWxss), 'bot-guide 横幅不使用 position:fixed（不遮挡下方内容）')

console.log('B. 行为：sliceNavPages 过滤后新导航项仍保留')
// 取出 BASE_NAV_PAGES 字面量并求值
let baseNav
try {
  const arrLiteral = navBlock.slice(navBlock.indexOf('['))
  baseNav = vm.runInNewContext('(' + arrLiteral + ')')
} catch (e) {
  assert(false, 'BASE_NAV_PAGES 可解析为数组：' + e.message); console.error('[FAIL] 中止'); process.exit(1)
}
assert(Array.isArray(baseNav) && baseNav.length >= 9, 'BASE_NAV_PAGES 解析为数组（含原有 7 + 新增 ≥5）')

const slices = require(path.join(ROOT, 'utils/slices.js'))
// enabledSet：默认全开（与 resolveEnabled 默认值一致）
const enabledSet = slices.resolveEnabled({})
const filtered = slices.sliceNavPages(baseNav, enabledSet)
const filteredPaths = filtered.map(p => p.path)
expectNav.forEach(e => {
  assert(filteredPaths.indexOf(e.path) >= 0, `sliceNavPages 过滤后仍保留 ${e.key}（${e.path}）`)
})

console.log('C. 控制页 huahua 直达卡片（2026-10-22 自仪表盘整块迁来）+ 仪表盘反向清空')
const ctlWxml = fs.readFileSync(CTL_WXML, 'utf8')
assert(/<view class="card huahua-entry" bindtap="goHuahua">/.test(ctlWxml),
  'control.wxml 含 huahua-entry 卡片且 bindtap=goHuahua（断言锚在元素自身标签）')
assert(/huahua-entry-title/.test(ctlWxml) && /花园助手/.test(ctlWxml),
  'huahua-entry 卡片含标题「花园助手」（用户可识别）')
const ctlJs = fs.readFileSync(CTL_JS, 'utf8')
assert(/goHuahua\s*\(/.test(ctlJs), 'control.js 含 goHuahua() 方法')
assert(/\/subpackages\/huahua\/pages\/index\/index/.test(ctlJs), 'goHuahua 跳转到 huahua 首页')
// 反向锁：仪表盘必须已搬空（防只搬一半 ⇒ 双入口 + 死代码）
// ⚠️ 剔注释后扫描：搬迁注释里必然提到 goHuahua / 守卫名，不剔会被注释骗红
const dashWxmlRaw = fs.readFileSync(DASH_WXML, 'utf8')
const dashJsRaw = fs.readFileSync(DASH_JS, 'utf8')
const dashWxml = dashWxmlRaw.replace(/<!--[\s\S]*?-->/g, '')
const dashJs = dashJsRaw.replace(/^\s*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')
assert(dashWxmlRaw.length - dashWxml.length > 50 && dashWxml.length > 1000,
  '自证：剔注释确实生效（wxml 原文 ' + dashWxmlRaw.length + ' → 剔后 ' + dashWxml.length + '，防「剔太狠恒真」）')
assert(!/huahua-entry/.test(dashWxml), 'dashboard.wxml 已无 huahua-entry 卡片（入口唯一，防双入口）')
assert(!/goHuahua\s*\(/.test(dashJs), 'dashboard.js 已无 goHuahua 方法定义（不留死代码）')
assert(/huahua-entry/.test(ctlWxml) && /goHuahua\s*\(/.test(ctlJs),
  '自证：反向正则对 control 侧返回 true（证明上面的 !test 不是恒真）')

console.log('')
if (failures === 0) { console.log('✅ verify-nav-access: ALL PASS'); process.exit(0) }
else { console.error('❌ verify-nav-access: ' + failures + ' 项失败'); process.exit(1) }
