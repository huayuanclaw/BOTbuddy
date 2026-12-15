/**
 * verify-appjson-pages-exist.js
 * ─────────────────────────────────────────────────────────────
 * 守卫目标：app.json 注册表与文件系统的一致性（按「分包 root + 页面」**解析级**校验）。
 *
 * 背景（2026-10-20 教训）：清理死目录时用「pages/fortune」前缀 pattern 扫引用，
 * 没匹配上 app.json 的无前缀注册格式——子包 root 为 pages/interact 时，
 * 注册项 "fortune/index/index" 实际解析到 pages/interact/fortune/index/index（**活页**）。
 * 差点误删活页注册。本守卫把「注册页必须真实存在」固化为解析级校验，
 * 并反向锁死 5 个已删死目录不得以任何形式回潮注册表。
 *
 * 验证方式：
 *   A. 主包 pages 数组每一项 → <ROOT>/<项>.js 必须存在；
 *   B. 每个 subPackage 按 root + '/' + page 解析 → .js 必须存在（自证：总数 ≥150 防空扫）；
 *   C. preloadRule.packages 引用的分包名必须真实存在；
 *   D. 反向（解析级，禁裸 basename）：5 个已删死目录不得回注册表；
 *      自证：活页 pages/interact/fortune/index/index 必须在册
 *      （证明校验能区分「活的 interact/fortune」与「死的 pages/fortune」）。
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '../miniprogram')
const APP_JSON = path.join(ROOT, 'app.json')

let failures = 0
function assert(cond, msg) {
  if (cond) console.log('  ✓ ' + msg)
  else { console.error('  [FAIL] ' + msg); failures++ }
}

let app
try {
  app = JSON.parse(fs.readFileSync(APP_JSON, 'utf8'))
} catch (e) {
  console.error('  [FAIL] app.json 可解析：' + e.message)
  console.error('[FAIL] 中止'); process.exit(1)
}
assert(!!app, 'app.json 可解析为 JSON')

// 收集全部注册页的「解析级」相对路径（miniprogram/ 下）
const resolved = []
;(app.pages || []).forEach(p => resolved.push({ root: '', page: p, full: p }))
;(app.subPackages || []).forEach(sp => {
  ;(sp.pages || []).forEach(p => resolved.push({ root: sp.root, page: p, full: sp.root + '/' + p }))
})

console.log('A. 主包 pages 全部存在')
const mainPages = resolved.filter(r => !r.root)
assert(mainPages.length >= 15, '主包注册页数量合理（≥15，实际 ' + mainPages.length + '）')
mainPages.forEach(r => {
  assert(fs.existsSync(path.join(ROOT, r.page + '.js')), '主包页存在：' + r.page)
})

console.log('B. 分包页按 root 解析全部存在')
const subPages = resolved.filter(r => r.root)
assert(subPages.length >= 150, '分包注册页总数 ≥150（实际 ' + subPages.length + '，防真空扫）')
const missing = subPages.filter(r => !fs.existsSync(path.join(ROOT, r.full + '.js')))
assert(missing.length === 0, '分包页零断头注册' + (missing.length ? '，缺失：' + missing.map(m => m.full).join(', ') : ''))

console.log('C. preloadRule 引用的分包名存在')
const subNames = (app.subPackages || []).map(s => s.name)
const preload = app.preloadRule || {}
let preloadBad = []
Object.keys(preload).forEach(k => {
  ;(preload[k].packages || []).forEach(n => { if (subNames.indexOf(n) < 0) preloadBad.push(k + ' → ' + n) })
})
assert(preloadBad.length === 0, 'preloadRule 分包引用全部有效' + (preloadBad.length ? '，无效：' + preloadBad.join(', ') : ''))

console.log('D. 反向：已删死目录不得回潮注册表（解析级）')
// 已删死目录（2026-10-20 G5，删前全仓引用扫描 + 归档 .workbuddy/_cleanup_archive/2026-10-20/）
const DEAD = [
  'pages/draw',
  'pages/fortune',          // 主包死目录；注意 pages/interact/fortune/index/index 是活页，不得误伤
  'pages/silence',
  'subpackages/garden/tasks',
  'subpackages/huahua/pages/tools/weatherReminder' // 与活页 waterReminder（水提醒）只差一个字母
]
const deadHits = []
resolved.forEach(r => {
  DEAD.forEach(d => {
    if (r.full === d || r.full.indexOf(d + '/') === 0) deadHits.push(r.full + ' ⊆ ' + d)
  })
})
assert(deadHits.length === 0, '注册表无已删死目录回潮' + (deadHits.length ? '，命中：' + deadHits.join(', ') : ''))
// 自证：活 fortune 页必须在册——证明上面「pages/fortune 不得注册」不是把活页一起杀了
assert(resolved.some(r => r.full === 'pages/interact/fortune/index/index'),
  '自证：活页 pages/interact/fortune/index/index（言灵占卜）仍在注册表（区分死活 fortune）')
// 自证：活 waterReminder 页必须在册（与死 weatherReminder 差一字母，防误伤证明）
assert(resolved.some(r => r.full.indexOf('subpackages/huahua/pages/tools/waterReminder') === 0),
  '自证：活页 waterReminder（浇水提醒）系列仍在注册表（区分死活 Reminder）')

console.log('')
if (failures === 0) { console.log('✅ verify-appjson-pages-exist: ALL PASS'); process.exit(0) }
else { console.error('❌ verify-appjson-pages-exist: ' + failures + ' 项失败'); process.exit(1) }
