/**
 * verify-navto-stack.js
 * ─────────────────────────────────────────────────────────────
 * 守卫目标：app.js 注入的 this.navTo（顶部导航栏统一跳转方法）
 *
 * 回归红线（对应走查报告 G2）：
 *   旧实现用 wx.redirectTo 清栈 → 每点一次导航就丢弃上一页，
 *   导致返回键直接退出小程序、用户「迷路」。
 *   现实现必须是：
 *     ① 常规用 wx.navigateTo 压栈（保留返回上下文）；
 *     ② 目标已在页面栈内 → wx.navigateBack 回退到它（避免无限堆叠）；
 *     ③ navigateTo 失败（极端栈溢出）→ 兜底 wx.redirectTo，不卡死。
 *
 * 验证方式：
 *   A. 静态：提取 navTo 函数体，断言含 wx.navigateTo / wx.navigateBack，
 *      且 wx.redirectTo 仅出现在 fail 兜底回调内（非主路径）。
 *   B. 行为（vm 真跑）：用 mock 的 wx / getCurrentPages 跑 4 个场景，
 *      核对实际调用的 API 与参数，杜绝「字面有 navigateTo 但分支永远走不到」。
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const APP_JS = path.resolve(__dirname, '../miniprogram/app.js')
let failures = 0
function assert(cond, msg) {
  if (cond) { console.log('  ✓ ' + msg) }
  else { console.error('  ✗ ' + msg); failures++ }
}

// ── 大括号配平提取：从 anchor 之后的首个 { 开始，配对到对应 } ──
function extractBraceBlock(src, anchor) {
  const start = src.indexOf(anchor)
  if (start < 0) return null
  let i = src.indexOf('{', start)
  if (i < 0) return null
  let depth = 0
  for (; i < src.length; i++) {
    const c = src[i]
    if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) return src.slice(start, i + 1)
    }
  }
  return null
}

const src = fs.readFileSync(APP_JS, 'utf8')

// 提取 this.navTo = function (e) { ... }
const navToBlock = extractBraceBlock(src, 'this.navTo = function (e) {')
assert(!!navToBlock, '能从 app.js 提取出 navTo 函数体')
if (!navToBlock) { console.error('[FAIL] navTo 未找到，守卫中止'); process.exit(1) }

console.log('A. 静态断言')
assert(/wx\.navigateTo\s*\(/.test(navToBlock), 'navTo 主路径调用 wx.navigateTo（压栈）')
assert(/wx\.navigateBack\s*\(/.test(navToBlock), 'navTo 含 wx.navigateBack（栈内目标回退）')
// redirectTo 必须只在 fail 兜底里出现：检查其前是否有 fail: 上下文
const redIdx = navToBlock.indexOf('wx.redirectTo(')
assert(redIdx >= 0, 'navTo 保留 wx.redirectTo 兜底分支')
if (redIdx >= 0) {
  const before = navToBlock.slice(0, redIdx)
  const inFail = /fail\s*:/.test(before) || /fail\s*\(/.test(before)
  assert(inFail, 'wx.redirectTo 仅作为 navigateTo 失败兜底（位于 fail 回调内），非主路径清栈')
}
// 旧行为红线：不应再有「无条件 redirectTo 作为第一选择」——即 redirectTo 前不得先出现独立 redirectTo 主调用
assert(!/wx\.redirectTo\(\s*\{\s*[\s\S]*?wx\.navigateTo/.test(navToBlock), '不存在「先 redirectTo 再 navigateTo」的旧清栈结构')

// ── B. 行为真跑 ──
console.log('B. 行为真跑（vm）')
// 取出纯函数体：function (e) { ... }（去掉前面的 "this.navTo = "）
const fnBody = navToBlock.replace(/^\s*this\.navTo\s*=\s*/, '')
let navToFn
try {
  // eslint-disable-next-line no-new-func
  navToFn = new Function('return (' + fnBody + ')')()
} catch (e) {
  assert(false, 'navTo 函数体可解析为可执行函数：' + e.message)
  console.error('[FAIL] 中止'); process.exit(1)
}
assert(typeof navToFn === 'function', 'navTo 解析为函数')

function makeMock(stackRoutes) {
  const calls = { navigateTo: [], navigateBack: [], redirectTo: [], toast: [] }
  const wx = {
    navigateTo: (o) => { calls.navigateTo.push(o); if (o && typeof o.fail === 'function') o.fail(new Error('overflow')) },
    redirectTo: (o) => { calls.redirectTo.push(o) },
    navigateBack: (o) => { calls.navigateBack.push(o) },
    showToast: (o) => { calls.toast.push(o) }
  }
  const getCurrentPages = () => stackRoutes.map(r => ({ route: r }))
  return { calls, wx, getCurrentPages }
}

// 小程序运行时 wx / getCurrentPages 均为全局，mock 需挂到 globalThis 供 navTo 直接引用
function bindGlobals(wx, getCurrentPages) {
  globalThis.wx = wx
  globalThis.getCurrentPages = getCurrentPages
}

// 场景 1：目标不在栈内、栈浅 → 应 navigateTo
{
  const { calls, wx, getCurrentPages } = makeMock(['pages/dashboard/dashboard'])
  bindGlobals(wx, getCurrentPages)
  navToFn({ currentTarget: { dataset: { path: '/pages/group/group' } } })
  assert(calls.navigateTo.length === 1 && calls.navigateTo[0].url === '/pages/group/group', '场景1：新目标且栈浅 → wx.navigateTo 压栈')
  assert(calls.navigateBack.length === 0, '场景1：未误触发 navigateBack')
}
// 场景 2：目标已在栈内 → 应 navigateBack 回退（delta = 栈深差）
{
  const { calls, wx, getCurrentPages } = makeMock(['pages/dashboard/dashboard', 'pages/group/group', 'pages/media/media'])
  bindGlobals(wx, getCurrentPages)
  navToFn({ currentTarget: { dataset: { path: '/pages/group/group' } } })
  assert(calls.navigateBack.length === 1 && calls.navigateBack[0].delta === 1, '场景2：目标已在栈内(第2层) → wx.navigateBack({delta:1}) 回退，不压栈')
  assert(calls.navigateTo.length === 0, '场景2：未误触发 navigateTo')
}
// 场景 3：目标是当前页 → 不跳转
{
  const { calls, wx, getCurrentPages } = makeMock(['pages/dashboard/dashboard'])
  bindGlobals(wx, getCurrentPages)
  navToFn({ currentTarget: { dataset: { path: '/pages/dashboard/dashboard' } } })
  assert(calls.navigateTo.length === 0 && calls.navigateBack.length === 0 && calls.redirectTo.length === 0, '场景3：目标即当前页 → 无任何跳转（防自跳报错）')
}
// 场景 4：navigateTo 失败（栈溢出）→ 兜底 redirectTo
{
  const { calls, wx, getCurrentPages } = makeMock(['pages/dashboard/dashboard'])
  // 让 navigateTo 触发 fail
  wx.navigateTo = (o) => { calls.navigateTo.push(o); if (typeof o.fail === 'function') o.fail(new Error('stack overflow')) }
  bindGlobals(wx, getCurrentPages)
  navToFn({ currentTarget: { dataset: { path: '/pages/group/group' } } })
  assert(calls.redirectTo.length === 1 && calls.redirectTo[0].url === '/pages/group/group', '场景4：navigateTo 失败 → 兜底 wx.redirectTo 不卡死')
}

console.log('')
if (failures === 0) { console.log('✅ verify-navto-stack: ALL PASS'); process.exit(0) }
else { console.error('❌ verify-navto-stack: ' + failures + ' 项失败'); process.exit(1) }
