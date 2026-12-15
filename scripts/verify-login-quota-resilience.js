/**
 * 守卫：「环境限流不许把小程序登录挡死」（2026-10-23）
 * ─────────────────────────────────────────────────────────────────────────────
 * 真实故障链（不是假想）：
 *   1. CloudBase 个人版网关额度被打爆（`SecureCallsInvocation` 533,840 / 上限 20 万）
 *      ⇒ 整个环境对 `wx.cloud.callFunction` 返回 `-501003 exceed request limit`。
 *   2. `pages/login/login.js` 的 `onLoad` **只要发现有 token 就无条件打一次**
 *      `auth/session_check`；该调用失败 ⇒ `catch` 分支什么都不做 ⇒ **用户被扣在登录页**。
 *   3. 于是「环境限流」直接等价于「小程序登不进去」——这就是要修的东西。
 *
 * 判定原则（本守卫锁死）：
 *   「云不可达」≠「凭证无效」。
 *   - 本地会话仍在有效期（7 天，与服务端 `_createSession` 同口径）⇒ **直接放行，0 次云调用**；
 *   - 必须问云时，只有服务端**明确**回答「未登录/已失效」才清凭证；
 *     抛异常（额度超限/超时/未部署）一律放行 —— 真失效了，进页后第一个带 token 的请求
 *     会拿到 401，由 utils/request.js 统一清 token 踢回登录页（那条链路另有 G 组守卫锁着）。
 *   - 登录按钮失败且是 quota 类错误时，允许用**本机上次登录态**降级进入，
 *     但必须①只对 quota 生效 ②弹窗让用户确认 ③校验本地凭证新鲜
 *     —— **绝不许静默顶替身份**（本机上次的账号未必是此刻想登的那个）。
 *
 * 运行：node scripts/verify-login-quota-resilience.js   （退出码 0 = 全通过）
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const LOGIN_FILE = path.join(ROOT, 'miniprogram', 'pages', 'login', 'login.js')

let pass = 0, fail = 0
function check(label, cond, detail) {
  if (cond) { pass++; console.log('  ✅ ' + label) }
  else { fail++; console.log('  ❌ ' + label + (detail ? '  → ' + detail : '')) }
}
function section(t) { console.log('\n' + t) }

// ── 剔注释：逐字符状态机（正确处理 /* */ 配对与字符串/正则字面量）──
// 本文件注释里就写着「用户被扣在登录页」这类旧行为，负向锁必须先剔注释。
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

function sliceBlock(src, m) {
  const open = m.index + m[0].length - 1
  if (src[open] !== '{') return ''
  let depth = 0, inStr = null, esc = false
  for (let i = open; i < src.length; i++) {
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
function extractFn(src, name) {
  const m = new RegExp('function\\s+' + name + '\\s*\\([^)]*\\)\\s*\\{').exec(src)
  return m ? sliceBlock(src, m) : ''
}
function extractMethod(src, name) {
  const m = new RegExp('(?:async\\s+)?' + name + '\\s*\\([^)]*\\)\\s*\\{').exec(src)
  return m ? sliceBlock(src, m) : ''
}
// 抠出方法内第一段 catch 的块体（用于「catch 里到底做了什么」这类断言）
function extractCatch(fnBody) {
  const m = /catch\s*\([^)]*\)\s*\{/.exec(fnBody)
  if (!m) return ''
  const mAbs = { index: fnBody.indexOf(m[0]), 0: m[0] }
  return sliceBlock(fnBody, mAbs)
}

const raw = fs.readFileSync(LOGIN_FILE, 'utf8')
if (!raw.trim()) throw new Error('空文件：' + LOGIN_FILE)
const code = stripComments(raw)

// ═══════════════════════════════════════════════════════════════════════════
section('A 剔注释自证 + 关键结构存在')

// 别用固定比例当唯一判据（该文件注释量大），真正的判据是「关键代码还在不在」
const KEEP_MARKERS = ['wx.reLaunch', 'Page({', 'wx.getStorageSync', '_fixRedirect']
const lost = KEEP_MARKERS.filter(m => code.indexOf(m) < 0)
check('A0 剔注释自证：剔后 ≥ 原文 40% 且确实剔掉 > 500，且关键标记全部存活（' +
  code.length + '/' + raw.length + ' = ' + (code.length / raw.length * 100).toFixed(1) + '%）',
  code.length / raw.length >= 0.4 && (raw.length - code.length) > 500 && lost.length === 0,
  '丢失标记=' + lost.join(','))

const freshFn = extractFn(code, '_sessionFresh')
check('A1 本地会话判定 _sessionFresh 存在且非空（' + freshFn.length + ' 字符）', freshFn.length > 80)
const impure = freshFn.match(/\bwx\.|\bdb\.|\bcloud\.|await\s/g) || []
check('A2 _sessionFresh 是纯函数（体内无 wx./db./cloud./await）', freshFn.length > 0 && impure.length === 0,
  '命中=' + impure.join(','))

// TTL 必须与服务端 _createSession 的 7 天一致（不一致会出现「本地说过期、服务端说有效」的互踢）
const ttlM = code.match(/const\s+SESSION_TTL_MS\s*=\s*([^\n]+)/)
let ttl = 0
try { ttl = ttlM ? vm.runInNewContext('(' + ttlM[1] + ')') : 0 } catch (e) { ttl = 0 }
check('A3 SESSION_TTL_MS = 7 天（与服务端 _createSession 同口径，实测 ' + ttl + ' ms）',
  ttl === 7 * 86400000, ttlM ? ttlM[1] : 'not found')

// ═══════════════════════════════════════════════════════════════════════════
section('B 行为层：vm 真跑 _sessionFresh（边界必须精确）')

function runFresh(loginAt, nowMs) {
  const ctx = vm.createContext({ SESSION_TTL_MS: ttl })
  try {
    vm.runInContext(freshFn, ctx)
    ctx.__a = loginAt
    ctx.__n = nowMs
    return vm.runInContext('_sessionFresh(__a, __n)', ctx)
  } catch (e) {
    return '__ERR__:' + ((e && e.message) || e)
  }
}

const NOW = 1761200000000 // 固定基准时间，避免测试随系统时钟漂移
check('B0 vm 能真跑 _sessionFresh', runFresh(NOW, NOW) === true, String(runFresh(NOW, NOW)))
check('B1 刚登录（同一毫秒）⇒ 放行', runFresh(NOW, NOW) === true)
check('B2 6 天前登录 ⇒ 放行', runFresh(NOW - 6 * 86400000, NOW) === true, String(runFresh(NOW - 6 * 86400000, NOW)))
check('B3 边界：7 天减 1ms ⇒ 仍放行', runFresh(NOW - (7 * 86400000 - 1), NOW) === true,
  String(runFresh(NOW - (7 * 86400000 - 1), NOW)))
check('B4 边界：正好 7 天 ⇒ 过期（不新鲜）', runFresh(NOW - 7 * 86400000, NOW) === false,
  String(runFresh(NOW - 7 * 86400000, NOW)))
check('B5 8 天前登录 ⇒ 过期', runFresh(NOW - 8 * 86400000, NOW) === false)
check('B6 时间戳缺失（0）⇒ 不新鲜（宁可多问一次云）', runFresh(0, NOW) === false, String(runFresh(0, NOW)))
check('B7 时间戳 undefined ⇒ 不新鲜', runFresh(undefined, NOW) === false, String(runFresh(undefined, NOW)))
check('B8 now 缺失 ⇒ 不新鲜（不许把「不知道现在几点」当成有效）', runFresh(NOW, 0) === false,
  String(runFresh(NOW, 0)))
check('B9 登录时刻在「未来」（时钟回拨/脏数据）⇒ 不新鲜', runFresh(NOW + 86400000, NOW) === false,
  String(runFresh(NOW + 86400000, NOW)))
check('B10 非数字字符串 ⇒ 不新鲜', runFresh('abc', NOW) === false, String(runFresh('abc', NOW)))
// 自证有牙齿：把 TTL 改成 0 必须让 B1~B3 全红（说明这几个断言真的依赖 TTL 判定，不是恒真）
const ctxTtl0 = vm.createContext({ SESSION_TTL_MS: 0 })
vm.runInContext(freshFn, ctxTtl0)
ctxTtl0.__a = NOW
ctxTtl0.__n = NOW
check('B11 自证有牙齿：TTL=0 时连「刚登录」都判不新鲜（B1~B3 非恒真）',
  vm.runInContext('_sessionFresh(__a, __n)', ctxTtl0) === false)

// ═══════════════════════════════════════════════════════════════════════════
section('C onLoad / _checkSession：不许再被「云不可达」卡死')

const onLoadFn = extractMethod(code, 'onLoad')
check('C1 onLoad 存在且非空（' + onLoadFn.length + ' 字符）', onLoadFn.length > 100)
check('C2 onLoad 必须先做本地判定 _sessionFresh（这是 0 云调用的放行路径）',
  onLoadFn.indexOf('_sessionFresh') >= 0)
const pFresh = onLoadFn.indexOf('_sessionFresh')
const pCloud = onLoadFn.indexOf('_checkSession')
check('C3 本地判定必须排在云校验之前（本地有效时根本不该碰云）',
  pFresh >= 0 && pCloud > pFresh, 'pFresh=' + pFresh + ' pCloud=' + pCloud)
// 🚨 只断言「出现了 _sessionFresh」会被 `if (false && _sessionFresh(...))` 骗过
//    ⇒ 必须锁「它是 if 的**直接条件**」，且不许被常量短路。
check('C4 本地判定必须是 if 的直接条件（不许 false && / 1 || 之类把放行路径短路掉）',
  /if\s*\(\s*_sessionFresh\(/.test(onLoadFn) && onLoadFn.indexOf('if (false') < 0 &&
  onLoadFn.indexOf('false &&') < 0, onLoadFn)
check('C4b 本地有效分支必须真的放行并 return（不许判完继续往下打云）',
  /_enterApp\(/.test(onLoadFn.slice(pFresh, pCloud > pFresh ? pCloud : undefined)) &&
  /return/.test(onLoadFn.slice(pFresh, pCloud > pFresh ? pCloud : undefined)),
  onLoadFn.slice(pFresh, pCloud > pFresh ? pCloud : undefined))

const checkSessionFn = extractMethod(code, '_checkSession')
check('C5 _checkSession 存在且非空（' + checkSessionFn.length + ' 字符）', checkSessionFn.length > 200)
const sessionCatch = extractCatch(checkSessionFn)
check('C6 _checkSession 有 catch 分支（' + sessionCatch.length + ' 字符）', sessionCatch.length > 0)
check('C7 🚨 云校验抛异常时必须放行（_enterApp），不许把用户扣在登录页',
  sessionCatch.indexOf('_enterApp(') >= 0, sessionCatch || 'no catch')
check('C8 负向锁：catch 分支内不许清凭证（「云不可达」≠「凭证失效」）',
  sessionCatch.indexOf('removeStorageSync') < 0, sessionCatch || 'no catch')
check('C9 负向锁：catch 分支不许只剩一句注释/空实现',
  sessionCatch.replace(/[{}]/g, '').trim().length > 20, sessionCatch || 'no catch')
// 清凭证只能发生在「服务端明确说未登录」的分支
const afterCatch = checkSessionFn.slice(checkSessionFn.indexOf(sessionCatch) + sessionCatch.length)
check('C10 清凭证必须挂在「res.ok 但未登录」分支，而不是异常分支',
  afterCatch.indexOf("removeStorageSync('session_token')") >= 0, afterCatch.slice(0, 200))

section('D 登录入口：限流时可降级，但绝不静默顶替身份')

const fbFn = extractMethod(code, '_fallbackToLocalSession')
check('D1 _fallbackToLocalSession 存在且非空（' + fbFn.length + ' 字符）', fbFn.length > 200)
check('D2 只对 quota 类错误生效（普通业务失败不许走降级）', fbFn.indexOf('e.quota') >= 0, fbFn.slice(0, 160))
check('D3 必须校验本地凭证新鲜（过期凭证放进去也会被 401 踢回）', fbFn.indexOf('_sessionFresh') >= 0)
check('D4 🚨 必须弹窗让用户确认，不许静默顶替身份', fbFn.indexOf('showModal') >= 0)
// 光有 showModal 不够：进入动作必须挂在「用户点了确认」的回调里，
// 否则写了弹窗却在弹窗之前就跳走，等于没确认。
check('D4b 进入动作必须挂在 r && r.confirm 之后（弹窗只是摆设不算数）',
  /if\s*\(\s*r\s*&&\s*r\.confirm\s*\)/.test(fbFn), fbFn.slice(fbFn.indexOf('showModal')))
check('D5 负向锁：降级路径不许伪造登录数据（不得调用 _loginSuccess）', fbFn.indexOf('_loginSuccess') < 0)
check('D6 没有本地 token 时不许降级（无凭证就没得降）',
  fbFn.indexOf("getStorageSync('session_token')") >= 0)

const entryFns = ['doLogin', 'doWechatLogin', 'doQqVerifyLogin']
entryFns.forEach((name, i) => {
  const fn = extractMethod(code, name)
  check('D' + (7 + i) + ' ' + name + ' 的失败分支接入了降级 _fallbackToLocalSession(e)',
    fn.length > 0 && fn.indexOf('_fallbackToLocalSession(e)') >= 0,
    fn ? 'ok=' + (fn.indexOf('_fallbackToLocalSession(e)') >= 0) : 'not found')
})

const enterAppFn = extractMethod(code, '_enterApp')
check('D10 _enterApp 存在且非空（' + enterAppFn.length + ' 字符）', enterAppFn.length > 150)
check('D11 _enterApp 必须过 _fixRedirect（storage 里可能残留旧版归一化路由，直接用会 reLaunch 失败）',
  enterAppFn.indexOf('_fixRedirect(') >= 0)

// ═══════════════════════════════════════════════════════════════════════════
section('E 行为层：把 login.js 真跑起来，模拟「限流」下的三条路径')

// 把整个 login.js 丢进 vm（wx / getApp / require / Page 全打桩），
// 直接驱动 onLoad / _checkSession / _fallbackToLocalSession —— 这是唯一能证明
// 「限流时用户不会被卡在登录页」的方法，纯文本断言证明不了这件事。
function loadLogin(storage, cloudBehavior) {
  const store = Object.assign({}, storage)
  const calls = { cloud: 0, actions: [], relaunch: [], toast: [], modal: 0, modalContent: '' }
  const wx = {
    getStorageSync: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : ''),
    setStorageSync: (k, v) => { store[k] = v },
    removeStorageSync: (k) => { delete store[k] },
    reLaunch: (o) => { calls.relaunch.push(o.url); if (o.success) o.success() },
    navigateTo: (o) => { calls.relaunch.push('NAV:' + o.url) },
    switchTab: (o) => { calls.relaunch.push('SWITCH:' + o.url) },
    showToast: (o) => { calls.toast.push(o.title) },
    // 默认「用户点了确认」，这样 _fallbackToLocalSession 的确认分支能被驱动到
    showModal: (o) => { calls.modal++; calls.modalContent = o.content || ''; if (o.success) o.success({ confirm: true }) },
    showLoading: () => {}, hideLoading: () => {},
    setNavigationBarTitle: () => {}, navigateBack: () => {}, stopPullDownRefresh: () => {},
    getSystemInfoSync: () => ({ platform: 'devtools' }),
    getStorageInfoSync: () => ({ keys: Object.keys(store) })
  }
  const apiStub = {
    call: async (action) => {
      calls.cloud++; calls.actions.push(action)
      if (cloudBehavior && cloudBehavior.throw) throw cloudBehavior.throw
      return (cloudBehavior && cloudBehavior.res) || { ok: false, message: 'stub' }
    },
    callWithLoading: async (action) => {
      calls.cloud++; calls.actions.push(action)
      if (cloudBehavior && cloudBehavior.throw) throw cloudBehavior.throw
      return (cloudBehavior && cloudBehavior.res) || { ok: false, message: 'stub' }
    }
  }
  const ctx = vm.createContext({
    wx,
    getApp: () => ({ globalData: {} }),
    require: () => apiStub,
    Page: (o) => { ctx.__page = o },
    console: { log: () => {}, warn: () => {}, error: () => {}, info: () => {} },
    setInterval, clearInterval, setTimeout, clearTimeout,
    Date, JSON, Math, Number, String, Boolean, Object, Array, parseInt, parseFloat, isNaN, RegExp, Error
  })
  vm.runInContext(raw, ctx) // 用原文跑（注释无副作用，但字符串/正则必须原样）
  const page = ctx.__page
  if (!page) return null
  const inst = Object.assign({}, page)
  inst.data = JSON.parse(JSON.stringify(page.data || {}))
  inst.setData = function (patch) {
    Object.keys(patch || {}).forEach((k) => {
      const dot = k.indexOf('.')
      if (dot > 0) {
        const a = k.slice(0, dot), b = k.slice(dot + 1)
        this.data[a] = Object.assign({}, this.data[a] || {})
        this.data[a][b] = patch[k]
      } else {
        this.data[k] = patch[k]
      }
    })
  }
  return { inst, calls, store }
}

const QUOTA_ERR = { code: -1, ok: false, quota: true, errCode: -501003, message: '云开发请求超限（-501003），额度已用尽或触发限流，请联系管理员' }
const NOW2 = Date.now()

// ⚠️ onLoad 是**同步函数**，内部的 this._checkSession(token) 是 fire-and-forget，
//    断言必须等一个宏任务，否则测到的是「还没跑完」的中间态（会假红）。
const tick = () => new Promise((r) => setTimeout(r, 10))

;(async () => {
// E1 本地会话新鲜 ⇒ 0 次云调用直接放行（限流期间老用户的常态路径）
const s1 = loadLogin({ session_token: 'tk-A', _loginAt: NOW2 - 3600000, user_info: { nickname: '主人' } }, { throw: QUOTA_ERR })
if (!s1) {
  check('E0 能把 login.js 完整跑进 vm（Page 打桩成功）', false, 'Page() 未被调用')
} else {
  check('E0 能把 login.js 完整跑进 vm（Page 打桩成功）', true)
  s1.inst.onLoad()
  await tick()
  check('E1 本地会话未过期 ⇒ 一个云请求都不发（' + s1.calls.cloud + ' 次）', s1.calls.cloud === 0,
    'actions=' + s1.calls.actions.join(','))
  check('E2 本地会话未过期 ⇒ 真的跳进主界面（' + s1.calls.relaunch.join(',') + '）',
    s1.calls.relaunch.length === 1 && s1.calls.relaunch[0] === '/pages/dashboard/dashboard',
    s1.calls.relaunch.join(','))

  // E3 本地过期 + 云端被限流（throw） ⇒ 必须放行，且不许清 token
  const s2 = loadLogin({ session_token: 'tk-B', _loginAt: NOW2 - 8 * 86400000 }, { throw: QUOTA_ERR })
  s2.inst.onLoad()
  await tick()
  check('E3 本地过期但云端限流 ⇒ 仍然放行（不再卡在登录页）', s2.calls.relaunch.length === 1,
    'relaunch=' + JSON.stringify(s2.calls.relaunch) + ' cloud=' + s2.calls.cloud)
  check('E4 云端限流时绝不清掉 token（「不可达」≠「失效」）', s2.store.session_token === 'tk-B',
    'token=' + String(s2.store.session_token))

  // E5 云端明确回答「未登录」 ⇒ 清凭证并留在登录页
  const s3 = loadLogin({ session_token: 'tk-C', _loginAt: NOW2 - 8 * 86400000 }, { res: { ok: true, data: { logged: false } } })
  s3.inst.onLoad()
  await tick()
  check('E5 云端明确说未登录 ⇒ 留在登录页（0 次跳转）', s3.calls.relaunch.length === 0,
    'relaunch=' + JSON.stringify(s3.calls.relaunch))
  check('E6 云端明确说未登录 ⇒ 清掉本地凭证', !s3.store.session_token, 'token=' + String(s3.store.session_token))

  // E7 完全没有 token ⇒ 不打云、不跳转
  const s4 = loadLogin({}, { throw: QUOTA_ERR })
  s4.inst.onLoad()
  await tick()
  check('E7 没有 token ⇒ 既不打云也不跳转', s4.calls.cloud === 0 && s4.calls.relaunch.length === 0,
    'cloud=' + s4.calls.cloud + ' relaunch=' + s4.calls.relaunch.length)

  // E8 微信一键登录遇限流 + 本地有新鲜会话 ⇒ 弹窗确认后放行（截图那条链路）
  const s5 = loadLogin({ session_token: 'tk-D', _loginAt: NOW2 - 3600000, user_info: { nickname: '主人' } }, { throw: QUOTA_ERR })
  await s5.inst.doWechatLogin()
  check('E8 限流时微信登录失败 ⇒ 弹窗询问是否用本机登录态（不静默、不甩错文案）',
    s5.calls.modal === 1 && s5.calls.modalContent.indexOf('上次的登录状态') >= 0,
    'modal=' + s5.calls.modal + ' content=' + s5.calls.modalContent)
  check('E9 确认后真的放行（限流下微信登录不再是死路）', s5.calls.relaunch.length === 1,
    'relaunch=' + JSON.stringify(s5.calls.relaunch))
  check('E10 降级放行后不再显示「登录失败」类红字（错误已被接管）',
    !s5.inst.data.wxErrMsg, 'wxErrMsg=' + String(s5.inst.data.wxErrMsg))

  // E11 普通业务失败（非 quota）不许走降级 —— 否则密码输错会顶替上次身份进系统
  const s6 = loadLogin({ session_token: 'tk-E', _loginAt: NOW2 - 3600000 }, { throw: { code: -1, ok: false, message: '密码错误' } })
  await s6.inst.doWechatLogin()
  check('E11 非 quota 失败 ⇒ 不降级、不跳转，如实显示原因',
    s6.calls.modal === 0 && s6.calls.relaunch.length === 0 && s6.inst.data.wxErrMsg === '密码错误',
    'modal=' + s6.calls.modal + ' relaunch=' + s6.calls.relaunch.length + ' msg=' + s6.inst.data.wxErrMsg)
}

// ═══════════════════════════════════════════════════════════════════════════
console.log('\n' + '─'.repeat(70))
console.log('结果：' + pass + ' 通过 / ' + fail + ' 失败' + (fail === 0 ? '  ✅ 全绿' : '  ❌ 有失败'))
process.exit(fail === 0 ? 0 : 1)
})()
