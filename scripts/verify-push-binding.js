/**
 * verify-push-binding.js —— 定时内容推送子页「JS ↔ WXML」契约守卫
 *
 * 背景：2026-10-08 把「定时内容推送（定时内容发送设置）」从 subscribe/index
 *      抽离成独立子页 pages/subscribe/push/index。抽离最容易造成的不是报错，
 *      而是**静默失效**：
 *        · data 字段改名/漏拷 ⇒ 模板里 `{{字段名}}` 渲染成空（小程序不报错，只是空白）
 *        · 方法改名/漏拷 ⇒ `bindtap="onXxx"` 点了毫无反应（同样不报错）
 *      两者都只能靠肉眼在真机上发现，所以必须由守卫钉死。
 *
 * 本守卫是 verify-subscribe-binding.js 的镜像，锁死 4 类契约：
 *   A. data 段必须能提取到（提取数 > 0，防「空集合假通过」）
 *   B. WXML 里 {{ }} 的**根字段**必须在 data 里有定义
 *   C. WXML 里 bind 系 / catch 系事件绑定的方法必须在 JS 里有定义（防死按钮）
 *   D. WXML 用到的 class 必须在 WXSS 有定义（漏定义 = 静默无样式）
 *
 * ⚠️ 与 index 页同源：push 页 wxss 是 index.wxss 整份复制，所以 D 类契约
 *    （.container/.header/.title 经 @import styles/group-features.wxss 解析）同样成立。
 */

const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const DIR = path.join(ROOT, 'miniprogram', 'pages', 'subscribe', 'push')
const jsSrc = fs.readFileSync(path.join(DIR, 'index.js'), 'utf8')
const wxml = fs.readFileSync(path.join(DIR, 'index.wxml'), 'utf8')
const wxss = fs.readFileSync(path.join(DIR, 'index.wxss'), 'utf8')
// 全局样式同样生效（t-head / mi / mi-sig / mi-c-cyan / add-btn 等都定义在 app.wxss），只查页面 wxss 会假失败
const appWxss = fs.readFileSync(path.join(ROOT, 'miniprogram', 'app.wxss'), 'utf8')
// ⚠️ 页面 wxss 顶部 @import 了共享 base（styles/group-features.wxss，定义 .container/.header/.title）。
//    WXSS 的 @import 是真生效的，守卫必须跟着解析，否则会把「已定义」误判成「死类」而写进白名单，
//    白名单一旦过期就反过来掩盖真实缺样式（见 D3 反断言）。
function resolveWxss(file, seen) {
  seen = seen || new Set()
  if (seen.has(file) || !fs.existsSync(file)) return ''
  seen.add(file)
  const src = fs.readFileSync(file, 'utf8')
  let out = ''
  const re = /@import\s+['"]([^'"]+)['"]\s*;/g
  let m
  while ((m = re.exec(src))) {
    out += resolveWxss(path.resolve(path.dirname(file), m[1]), seen) + '\n'
  }
  return out + src
}
const styleSrc = resolveWxss(path.join(DIR, 'index.wxss')) + '\n' + appWxss

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('  ✅ ' + name) }
  else { fail++; console.log('  ❌ ' + name + (detail ? ' → ' + detail : '')) }
}

/* ── 提取 data 顶层字段 ── */
function dataKeys(src) {
  const m = /data:\s*\{/.exec(src)
  if (!m) return []
  let i = m.index + m[0].length - 1
  let depth = 0
  let end = -1
  for (let k = i; k < src.length; k++) {
    if (src[k] === '{') depth++
    else if (src[k] === '}') { depth--; if (!depth) { end = k; break } }
  }
  if (end < 0) return []
  const out = []
  src.slice(i, end + 1).split('\n').forEach((line) => {
    const mm = /^\s{4}([A-Za-z_$][A-Za-z0-9_$]*)\s*:/.exec(line)
    if (mm) out.push(mm[1])
  })
  return out
}

/* ── 提取 Page 方法名（含 async）── */
function methodNames(src) {
  const out = []
  src.split('\n').forEach((line) => {
    const mm = /^\s{2}(?:async\s+)?([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/.exec(line)
    if (mm) out.push(mm[1])
  })
  return out
}

const keys = dataKeys(jsSrc)
const methods = methodNames(jsSrc)

check('A1 data 段可提取且字段数 > 0（前置断言，防空集合假通过）',
  keys.length > 0, '实际 ' + keys.length + ' 个')
check('A2 Page 方法可提取且数量 > 0（前置断言）',
  methods.length > 0, '实际 ' + methods.length + ' 个')

/* ── B. {{ }} 根字段必须在 data 里 ── */
const NOISE = new Set([
  'true', 'false', 'null', 'undefined', 'item', 'index',
  'length', 'toString', 'String', 'Number', 'Boolean', 'Array', 'Object', 'JSON', 'Math',
])

// 去掉注释与 wx:for 的局部声明，避免把 `wx:for="{{list}}" wx:for-item="x"` 这类也当字段
const wxmlClean = wxml.replace(/<!--[\s\S]*?-->/g, '')
// wx:for-item / wx:for-index 自定义的循环变量名也要排除
const forVars = new Set()
const forItemRe = /wx:for-(?:item|index)="([A-Za-z_$][A-Za-z0-9_$]*)"/g
let fm
while ((fm = forItemRe.exec(wxmlClean))) forVars.add(fm[1])

const mustaches = wxmlClean.match(/\{\{[\s\S]*?\}\}/g) || []
const roots = new Set()
mustaches.forEach((m) => {
  const body = m.slice(2, -2)
  // 逐字符扫描，跳过：字符串字面量、`.` 后的属性名、`|` 管道后的内容
  let s = body
  s = s.replace(/'[^']*'/g, "''").replace(/"[^"]*"/g, '""')
  const idRe = /(\.)?\b([A-Za-z_$][A-Za-z0-9_$]*)\b/g
  let r
  while ((r = idRe.exec(s))) {
    if (r[1]) continue                       // 前面有点 ⇒ 是属性访问，不是根字段
    const id = r[2]
    if (NOISE.has(id) || forVars.has(id)) continue
    roots.add(id)
  }
})

const keySet = new Set(keys)
const methodSet = new Set(methods)

// ⚠️ app.js 包装了全局 Page()，在每个页面的 onLoad 里统一注入：
//      · data.app        ← getApp().globalData（顶部导航 {{app.navPages}} 的数据源）
//      · data.navActive  ← 当前路由（导航高亮）
//      · this.navTo      ← 导航跳转方法
//    页面自身**不定义**它们。白名单不能盲写：必须同时断言「app.js 真的注入了」，
//    否则 app.js 一旦改掉注入点，本守卫会静默放行真正未定义的字段/死按钮。
const appJs = fs.readFileSync(path.join(ROOT, 'miniprogram', 'app.js'), 'utf8')
const APP_INJECTED_FIELDS = ['app', 'navActive']
const APP_INJECTED_METHODS = ['navTo']
const injectOk = APP_INJECTED_FIELDS.every(f => appJs.indexOf(f + ':') >= 0 || appJs.indexOf('{ ' + f) >= 0)
  && APP_INJECTED_METHODS.every(m => new RegExp('this\\.' + m + '\\s*=\\s*function').test(appJs))
check('A3 app.js 仍全局注入导航三件套（app / navActive / navTo），白名单未失效', injectOk)

const missField = [...roots].filter((k) => !keySet.has(k) && !methodSet.has(k) && APP_INJECTED_FIELDS.indexOf(k) < 0)

check('B1 WXML 模板根字段提取数 > 0（前置断言，防正则失效假通过）',
  roots.size > 20, '实际 ' + roots.size + ' 个')
check('B2 WXML 引用的根字段全部在 data / 方法有定义（改名即静默渲染空）',
  missField.length === 0, '未定义：' + missField.join(', '))

/* ── C. bind 系 / catch 系事件绑定的方法必须存在（防死按钮）── */
const handlers = new Set()
const bindRe = /(?:bind|catch):?[a-zA-Z]+="([A-Za-z_$][A-Za-z0-9_$]*)"/g
let bm
while ((bm = bindRe.exec(wxmlClean))) handlers.add(bm[1])
const missHandler = [...handlers].filter((h) => !methodSet.has(h) && APP_INJECTED_METHODS.indexOf(h) < 0)

check('C1 WXML 事件绑定提取数 > 0（前置断言）',
  handlers.size > 5, '实际 ' + handlers.size + ' 个')
check('C2 所有事件绑定的方法都已定义（漏一个 = 点了没反应且不报错）',
  missHandler.length === 0, '未定义：' + missHandler.join(', '))

/* ── D. 用到的 class 必须在 wxss 有定义 ── */
const classAttrs = wxmlClean.match(/class="[^"]*"/g) || []
const usedCls = new Set()
classAttrs.forEach((a) => {
  a.slice(7, -1)
    .replace(/\{\{[\s\S]*?\}\}/g, ' ')   // 动态 class 无法静态判定，跳过
    .split(/\s+/)
    .forEach((c) => { if (c) usedCls.add(c) })
})
const uniqCls = [...usedCls]
// 历史遗留的「死类」：在 HEAD 里就存在、页面与全局 wxss 均无定义 ⇒ 加了也不生效。
//   不在本次重构范围内（删了视觉零变化，但属于无关改动）⇒ 显式白名单 + 说明，绝不静默放行。
// ⚠️ container / header / title 已随「@import 解析」修复而真实有定义（styles/group-features.wxss），
//    必须移出白名单，否则 D3 反断言会一直报「白名单过期」。
const DEAD_CLASS = ['subscribe-list']
const missCls = uniqCls.filter((c) => styleSrc.indexOf('.' + c) < 0 && DEAD_CLASS.indexOf(c) < 0)
// 反断言：白名单里的类必须**真的**没被定义，否则白名单就成了掩盖真实缺样式的遮羞布
const staleAllow = DEAD_CLASS.filter((c) => styleSrc.indexOf('.' + c) >= 0)

check('D1 静态 class 提取数 > 0（前置断言）', uniqCls.length > 10, '实际 ' + uniqCls.length + ' 个')
check('D2 WXML 用到的静态 class 都在 WXSS 有定义（漏定义 = 静默无样式）',
  missCls.length === 0, '缺：' + missCls.join(', '))
check('D3 死类白名单未过期（白名单里的类仍然确实无定义）',
  staleAllow.length === 0, '已补样式、应从白名单移除：' + staleAllow.join(', '))

console.log('\n──────────────────────────────────────')
console.log('共 ' + (pass + fail) + ' 条断言，失败 ' + fail + ' 条')
if (fail) process.exit(1)
console.log('✅ 全部 ' + pass + ' 项通过（定时内容推送子页 · JS↔WXML 契约）')
