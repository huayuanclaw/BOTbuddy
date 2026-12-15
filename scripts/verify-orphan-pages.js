#!/usr/bin/env node
/**
 * verify-orphan-pages.js —— 「页面可达性 + 分包摘除」契约守卫（P1④ · 2026-09-28）
 *
 * 为什么需要它（两条真会咬人的坑）：
 *  1) **孤儿页**：页面（js/wxml/wxss/json）写得完完整整，却没有任何入口能走到它。
 *     编译不报错、体检不报错、用户永远看不到 —— 只有「入口 ↔ 方法 ↔ 注册路由」三方对齐才能发现。
 *  2) **摘分包 ≠ 文件消失**：从 app.json#subPackages 摘掉一个分包后，它的文件不再属于
 *     任何分包 root ⇒ **整体落回主包**（2MB 上限立刻吃紧，且体检不报错，只是主包变大）。
 *     真正让它「不上传」的唯一手段是 project.config.json#packOptions.ignore。
 *     ⇒ 「摘分包」与「加 ignore」必须成对出现，本守卫把这对关系锁死。
 *
 * 断言：
 *  A. 主包孤儿页（pages/profile/{security,lists,notifications}）
 *     A1 四件套齐全，且在 app.json#pages 中注册
 *     A2 profile.wxml 有 bindtap 入口、profile.js 有同名方法、方法 navigateTo 到正确路由
 *  B. 已摘分包（pages/{draw,silence,fortune}）
 *     B1 不在 app.json#subPackages 中
 *     B2 被 packOptions.ignore 以 folder 覆盖（否则文件会掉进主包）
 *     B3 miniprogram 内（除自身目录外）无任何引用/导航指向这三页
 *  C. preloadRule 引用的分包名必须仍然注册
 *
 * 退出码：0 全通过 / 1 有失败
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const MP = path.join(ROOT, 'miniprogram')

let pass = 0
const fails = []
function ok(name, cond) {
  if (cond) { pass++; console.log('  ✅ ' + name) }
  else { fails.push(name); console.log('  ❌ ' + name) }
}
function read(p) { try { return fs.readFileSync(p, 'utf8') } catch (e) { return '' } }

console.log('\n=========== 页面可达性 / 分包摘除 契约自检 ===========\n')

const appJson = JSON.parse(read(path.join(MP, 'app.json')) || '{}')
const projConf = JSON.parse(read(path.join(ROOT, 'project.config.json')) || '{}')
const mainPages = appJson.pages || []
const subs = appJson.subPackages || appJson.subpackages || []
const subNames = subs.map((s) => s.name)
const ignoreRules = (projConf.packOptions && projConf.packOptions.ignore) || []

/* ─────────── A. 主包孤儿页接入口 ─────────── */
console.log('── A. 主包孤儿页（security / lists / notifications）')
const ORPHANS = [
  { route: 'pages/profile/security', tap: 'goSecurity', label: '账户安全' },
  { route: 'pages/profile/lists', tap: 'goLists', label: '我的数据' },
  { route: 'pages/profile/notifications', tap: 'goNotifications', label: '消息通知' },
]
const wxml = read(path.join(MP, 'pages/profile/profile.wxml'))
const pjs = read(path.join(MP, 'pages/profile/profile.js'))

ORPHANS.forEach((o) => {
  const files = ['.js', '.wxml', '.json'].map((e) => fs.existsSync(path.join(MP, o.route + e)))
  ok('A1 ' + o.route + ' 四件套齐全且在 app.json#pages 注册', files.every(Boolean) && mainPages.indexOf(o.route) >= 0)
  ok('A2 ' + o.label + '：wxml 有入口 / js 有方法 / 方法跳对路由',
    new RegExp('bindtap="' + o.tap + '"').test(wxml) &&
    new RegExp(o.tap + '\\s*\\(\\s*\\)\\s*\\{').test(pjs) &&
    new RegExp('navigateTo\\(\\{\\s*url:\\s*\'/' + o.route + '\'').test(pjs))
})
// 反向：wxml 里出现的每个 bindtap 都必须能在 js 里找到同名方法（防「点了没反应」的死入口）。
// ⚠️ 例外：app.js 在 onLaunch 里给**每个页面实例**注入了 navTo（顶部导航跳转），
//    页面自身不定义它。白名单不能盲写 —— 必须同时验证「app.js 真的注入」，否则白名单会变成黑洞。
const APP_INJECTED = ['navTo']
const appSrc = read(path.join(MP, 'app.js'))
ok('A3a 白名单方法 navTo 确实由 app.js 全局注入（不是放水）', /this\.navTo\s*=\s*function/.test(appSrc))
const taps = (wxml.match(/bindtap="([A-Za-z_$][\w$]*)"/g) || []).map((s) => s.replace(/.*"([^"]+)".*/, '$1'))
const missing = taps.filter((t) => APP_INJECTED.indexOf(t) < 0 &&
  !new RegExp('(^|[\\s,{])' + t + '\\s*\\(\\s*\\)\\s*\\{', 'm').test(pjs))
ok('A3 profile.wxml 的 bindtap 全部有同名 js 方法（无死入口）', missing.length === 0)
if (missing.length) console.log('      缺方法：' + missing.join(', '))

/* ─────────── B. 已摘分包 ─────────── */
console.log('\n── B. 已摘分包（draw / silence / fortune）')
const REMOVED = ['draw', 'silence', 'fortune']
REMOVED.forEach((n) => {
  const root = 'pages/' + n
  ok('B1 ' + root + ' 已不在 app.json#subPackages', subNames.indexOf(n) < 0 && !subs.some((s) => s.root === root))
  const ignored = ignoreRules.some((r) => (r.type || 'file') === 'folder' &&
    String(r.value || '').replace(/\/$/, '') === root)
  ok('B2 ' + root + ' 已被 packOptions.ignore(folder) 覆盖（否则文件掉回主包）', ignored)
})

// B3 全仓扫描：除自身目录外，不得有任何引用（导航 / 数据菜单 / 预下载）
function walk(dir, out) {
  let ents = []
  try { ents = fs.readdirSync(dir, { withFileTypes: true }) } catch (e) { return out }
  for (const e of ents) {
    if (e.name === 'node_modules' || e.name === '.git') continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (e.isFile() && /\.(js|json|wxml)$/.test(e.name)) out.push(p)
  }
  return out
}
const rel = (p) => path.relative(MP, p).replace(/\\/g, '/')
const refRe = new RegExp('pages/(' + REMOVED.join('|') + ')/')
const strays = []
for (const f of walk(MP, [])) {
  const r = rel(f)
  if (REMOVED.some((n) => r.indexOf('pages/' + n + '/') === 0)) continue   // 自身目录不算
  if (refRe.test(read(f))) strays.push(r)
}
ok('B3 除自身外无任何引用/导航指向这三页', strays.length === 0)
if (strays.length) strays.forEach((s) => console.log('      残留引用：' + s))

/* ─────────── C. preloadRule 自洽 ─────────── */
console.log('\n── C. preloadRule 自洽')
const pr = appJson.preloadRule || {}
const allRoutes = mainPages.concat(subs.flatMap((sp) => (sp.pages || []).map((p) => sp.root + '/' + p)))
let prOk = true
Object.keys(pr).forEach((k) => {
  if (allRoutes.indexOf(k) < 0) prOk = false
  ;((pr[k] || {}).packages || []).forEach((n) => { if (subNames.indexOf(n) < 0) prOk = false })
})
ok('C1 preloadRule 的触发页与分包名全部仍注册', prOk)

/* ─────────── 汇总 ─────────── */
console.log('\n================ 结果 ================')
console.log('通过 ' + pass + ' / 失败 ' + fails.length)
if (fails.length) {
  console.log('\n失败项：')
  fails.forEach((f) => console.log('  - ' + f))
  process.exit(1)
}
console.log('✅ 页面可达性与分包摘除契约全部通过\n')
