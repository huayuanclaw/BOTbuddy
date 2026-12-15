/**
 * 守卫：云调用失败必须「如实报错」，禁止一律翻译成「请检查网络」（2026-10-23）
 * ─────────────────────────────────────────────────────────────────────────────
 * 背景（真实线上事故，2026-10-23 09:24 真机截图）：
 *   微信一键登录失败，界面显示「微信登录失败，请检查网络」，
 *   实际原因是环境被 `-501003 exceed request limit` 整体拒绝。
 *
 *   链路：`request.js` 的 `fail(err)` 只 `console.error` 一句，然后 reject 一个写死的
 *   `网络请求失败（请检查云环境是否部署）` ⇒ **真实 errCode 全部丢失**；
 *   `login.js` 的 catch 又硬编码「请检查网络」⇒ 用户按提示换网络、换设备、反复重试，
 *   永远不可能成功，而排查方向被彻底带偏（只有开发者翻 console 才看得到真相）。
 *
 * 本守卫锁三件事：
 *   A `utils/request.js`：fail 分支必须经 `_parseCloudFail` 分类，并把 errCode/quota 带出去；
 *     禁止再出现写死的旧文案。
 *   B 行为层：把 `_parseCloudFail` 抠出来 `vm` **真跑真实 errMsg 样本**，
 *     断言 -501003 / InsufficientBalance 都被判成 quota 且文案里**不含「检查网络」**，
 *     同时断言「真的断网（无 errCode）」时仍然说检查网络 —— 不许把两种彻底不同的情况混为一谈。
 *     含「自证有牙齿」：旧文案里不含 -501003，若有人改回去，B2 必然变红。
 *   C `pages/login/login.js`：所有 catch 必须透传 `e.message`（`_failMsg`），
 *     禁止硬编码「网络错误 / 请检查网络」——负向锁**先剔注释**再扫。
 *
 * 运行：node scripts/verify-cloud-fail-message.js   （退出码 0 = 全通过）
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const REQ_FILE = path.join(ROOT, 'miniprogram', 'utils', 'request.js')
const LOGIN_FILE = path.join(ROOT, 'miniprogram', 'pages', 'login', 'login.js')
const ADMIN_FILE = path.join(ROOT, 'miniprogram', 'pages', 'admin', 'admin.js')

let pass = 0, fail = 0
function check(label, cond, detail) {
  if (cond) { pass++; console.log('  ✅ ' + label) }
  else { fail++; console.log('  ❌ ' + label + (detail ? '  → ' + detail : '')) }
}
function section(t) { console.log('\n' + t) }

// ── 剔注释：逐行/逐字符状态机（正确处理 `/* */` 配对与字符串字面量）──
// 🚨 不能用 `/\/\*[\s\S]*?\*\//` 一把梭：源码里只要有一个**未配对**的 `/*`
//    （字符串/正则字面量里很常见），它会一路吃到文件末尾，把中间的代码全删掉
//    ⇒ 负向锁恒真（假绿）。本文件注释里恰好就写着旧文案，必须先剔注释再扫。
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

// 从 `{` 起按大括号配对切片（从**函数体开括号**起算，避免参数默认值里的 `}` 提前归零）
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
// 对象/页面方法简写（`fail(err) {` / `async doWechatLogin() {`）
function extractMethod(src, name) {
  const m = new RegExp('(?:async\\s+)?' + name + '\\s*\\([^)]*\\)\\s*\\{').exec(src)
  return m ? sliceBlock(src, m) : ''
}

const LEGACY_MSG = '网络请求失败（请检查云环境是否部署）'
const NET_HINT = '检查网络'

// 真机原始样本（2026-10-23 09:24:13，一字未改）
const SAMPLE_QUOTA = 'cloud.callFunction:fail Error: errCode: -501003 exceed request limit | errMsg: Request exceeded the limit 更多错误信息请访问：https://docs.cloudbase.net/error-code/basic/EXCEED_REQUEST_LIMIT (callId: 1792718653812-0.8038103133152298) (trace: 9:24:13 start->9:24:14 system error (Error: errCode: -501003 exceed request limit | errMsg: Request exceeded the limit 更多错误信息请访问：https://docs.cloudbase.net/error-code/basic/EXCEED_REQUEST_LIMIT), abort)'

// ═══════════════════════════════════════════════════════════════════════════
const rawReq = fs.readFileSync(REQ_FILE, 'utf8')
if (!rawReq.trim()) throw new Error('空文件：' + REQ_FILE)
const reqCode = stripComments(rawReq)

section('A utils/request.js：fail 分支必须透传真实错误码')

// 剔注释自证（两个方向都要证）：
//   ① 防「没剔」：必须真的剔掉足量字符，否则负向锁被自己注释里的旧文案骗成假绿；
//   ② 防「剔太狠」：关键代码标记必须存活，否则后续断言在空切片上恒真。
// 🚨 别用固定比例当唯一判据：本文件有 43% 是注释（5,337/12,319），保留率天然只有 58%。
//    曾把阈值写成 70% ⇒ A0 假红（实测 58.3%），而真正的判据是「代码还在不在」。
const KEEP_MARKERS = ['wx.cloud.callFunction', 'function call(', 'module.exports', 'CLOUD_FN']
const lostMarkers = KEEP_MARKERS.filter(m => reqCode.indexOf(m) < 0)
check('A0 剔注释自证：剔后 ≥ 原文 40% 且确实剔掉 > 1000，且关键代码标记全部存活（' +
  reqCode.length + '/' + rawReq.length + ' = ' + (reqCode.length / rawReq.length * 100).toFixed(1) +
  '%，剔掉 ' + (rawReq.length - reqCode.length) + '）',
  reqCode.length / rawReq.length >= 0.4 && (rawReq.length - reqCode.length) > 1000 && lostMarkers.length === 0,
  '丢失标记=' + lostMarkers.join(','))

const parseFn = extractFn(reqCode, '_parseCloudFail')
const shortFn = extractFn(reqCode, '_shortCallErr')
check('A1 分类函数 _parseCloudFail 存在且非空（' + parseFn.length + ' 字符）', parseFn.length > 300)
check('A2 辅助函数 _shortCallErr 存在且非空（' + shortFn.length + ' 字符）', shortFn.length > 100)

// 纯函数：不碰 wx/db/cloud/await ⇒ 守卫才能 vm 真跑，也不会在错误处理路径上再抛一次
const impure = (parseFn + shortFn).match(/\bwx\.|\bdb\.|\bcloud\.|collection|\bawait\b/g) || []
check('A3 分类函数是纯函数（体内无 wx./db./cloud./await）', parseFn.length > 0 && impure.length === 0,
  '命中=' + impure.join(','))

const failBody = extractMethod(reqCode, 'fail')
check('A4 fail(err) 处理器存在且非空（' + failBody.length + ' 字符）', failBody.length > 100)
check('A5 fail 分支必须经 _parseCloudFail 分类（不许再直接 stringify err）',
  failBody.indexOf('_parseCloudFail(err)') >= 0)

// reject 出去的必须是可用的诊断信息，而不是一句与事实无关的套话
check('A6 reject 携带 errCode', /errCode\s*:\s*f\.errCode/.test(failBody))
check('A7 reject 携带 quota 标志（页面据此给「联系管理员」而非「换网络」）', /quota\s*:\s*f\.quota/.test(failBody))
check('A8 message 取自分类结果（f.message），不是写死字符串', /message\s*:\s*f\.message/.test(failBody))
check('A9 console.error 仍打 errCode（真机排障要能一眼看到）',
  /console\.error\([\s\S]{0,120}?errCode/.test(failBody))

// 负向锁（已剔注释）：旧文案不许在任何代码位置复活
check('A10 负向锁：剔注释后不得出现旧文案「' + LEGACY_MSG + '」',
  reqCode.indexOf(LEGACY_MSG) < 0)
check('A11 负向锁：fail 分支内不得出现「检查网络」',
  failBody.indexOf(NET_HINT) < 0, failBody ? '命中位置=' + failBody.indexOf(NET_HINT) : 'no body')

check('A12 导出 _parseCloudFail（守卫可 vm 直跑，也防止被误删）',
  /module\.exports[\s\S]*?_parseCloudFail/.test(reqCode))

// ═══════════════════════════════════════════════════════════════════════════
section('B 行为层：vm 真跑真实 errMsg 样本')

function runParse(raw) {
  if (!parseFn || !shortFn) return null
  const ctx = vm.createContext({})
  try {
    vm.runInContext(shortFn, ctx)
    vm.runInContext(parseFn, ctx)
    return vm.runInContext('_parseCloudFail(' + JSON.stringify(String(raw)) + ')', ctx)
  } catch (e) {
    return { __err: (e && e.message) || String(e) }
  }
}

const r1 = runParse(SAMPLE_QUOTA)
check('B0 vm 能真跑 _parseCloudFail 并返回对象', !!r1 && !r1.__err && typeof r1 === 'object',
  r1 && r1.__err ? '异常=' + r1.__err : String(r1))
check('B1 真机 -501003 样本 ⇒ quota=true', !!r1 && r1.quota === true, JSON.stringify(r1))
check('B2 真机 -501003 样本 ⇒ errCode 归一为 -501003', !!r1 && r1.errCode === -501003, r1 && String(r1.errCode))
check('B3 文案必须含错误码 -501003（让用户/客服一眼定位）',
  !!r1 && String(r1.message || '').indexOf('-501003') >= 0, r1 && r1.message)
check('B4 🚨 文案绝不能再说「检查网络」（本次事故的核心）',
  !!r1 && String(r1.message || '').indexOf(NET_HINT) < 0, r1 && r1.message)

// 额度耗尽的另一种表现：SCF 直接回 InsufficientBalance
const r2 = runParse('cloud.callFunction:fail Error: Function is Unavailable, AvailableStatus = InsufficientBalance.')
check('B5 InsufficientBalance 文案 ⇒ quota=true（errCode 可能为 0，靠文案兜）',
  !!r2 && r2.quota === true, JSON.stringify(r2))
check('B6 InsufficientBalance ⇒ 也不说「检查网络」',
  !!r2 && String(r2.message || '').indexOf(NET_HINT) < 0, r2 && r2.message)

// 真正的断网：无错误码 ⇒ 这时「检查网络」才是对的，不许被上面的规则吃掉
const r3 = runParse('')
check('B7 真的没错误码（断网/超时）⇒ quota=false', !!r3 && r3.quota === false, JSON.stringify(r3))
check('B8 真的断网时仍然提示检查网络（不误伤正常场景）',
  !!r3 && String(r3.message || '').indexOf(NET_HINT) >= 0, r3 && r3.message)

// 其它错误码：不解读、但必须原样带出
const r4 = runParse('cloud.callFunction:fail Error: errCode: -501001 resource system error | errMsg: environment not found')
check('B9 其它错误码 -501001 ⇒ 原样带出且 quota=false',
  !!r4 && r4.errCode === -501001 && r4.quota === false, JSON.stringify(r4))
check('B10 其它错误码的文案里也要有码',
  !!r4 && String(r4.message || '').indexOf('-501001') >= 0, r4 && r4.message)

// trace / callId 尾巴必须清掉，否则一大坨塞进弹窗。
// 🚨 样本必须**真的带 trace**：早先 B11 拿一个不含 trace/callId 的样本去断言
//    「文案里没有 trace:」⇒ 恒真（变异 M9「删掉 trace 剔除逻辑」没被捕获）。
//    而且 trace 要出现在 60 字符截断窗口**之内**，否则被截掉了也看不出剔除逻辑失效。
const rTrace = runParse('cloud.callFunction:fail errCode: -404011 (trace: 1:1 start->1:2 abort)')
check('B11 文案已剔除 trace 尾巴（样本真的带 trace 且落在截断窗口内）',
  !!rTrace && String(rTrace.message || '').indexOf('trace:') < 0, rTrace && rTrace.message)
const rCallId = runParse('cloud.callFunction:fail errCode: -404011 (callId: abc-1) (trace: 1:1 start->1:2 abort)')
check('B12 trace 前面的 callId 一并被清掉',
  !!rCallId && String(rCallId.message || '').indexOf('callId') < 0, rCallId && rCallId.message)

// 超长 errMsg 必须截断，不能把 1KB 塞进 toast（微信会硬折成黑框）
const r5 = runParse('cloud.callFunction:fail Error: errCode: -404011 | errMsg: ' + 'x'.repeat(400))
check('B13 超长 errMsg 被截断（≤ 100 字符）',
  !!r5 && String(r5.message || '').length <= 100, r5 && ('len=' + String(r5.message || '').length))

// 自证有牙齿：旧文案里没有 -501003 ⇒ 若有人把实现改回去，B3 必红
check('B14 自证有牙齿：旧文案不含 -501003（改回去 B3 必红）',
  LEGACY_MSG.indexOf('-501003') < 0)
check('B15 自证有牙齿：旧文案确实含「检查云环境」⇒ A10 不是恒真断言',
  LEGACY_MSG.indexOf('请检查云环境') >= 0)

// ═══════════════════════════════════════════════════════════════════════════
section('C pages/login/login.js：catch 不许硬编码「网络」')

const rawLogin = fs.readFileSync(LOGIN_FILE, 'utf8')
if (!rawLogin.trim()) throw new Error('空文件：' + LOGIN_FILE)
const loginCode = stripComments(rawLogin)

check('C0 剔注释自证：剔后 ≥ 原文 70%（' + loginCode.length + '/' + rawLogin.length +
  ' = ' + (loginCode.length / rawLogin.length * 100).toFixed(1) + '%）',
  loginCode.length / rawLogin.length >= 0.7)

const failMsgFn = extractFn(loginCode, '_failMsg')
check('C1 透传函数 _failMsg 存在且非空（' + failMsgFn.length + ' 字符）', failMsgFn.length > 60)
check('C2 _failMsg 必须取 e.message（这是唯一能拿到真实原因的来源）',
  /e\s*&&\s*e\.message|\(\s*e\s*\|\|\s*\{\}\)\.message|e\.message/.test(failMsgFn), failMsgFn)

check('C3 负向锁：剔注释后不得出现「微信登录失败，请检查网络」',
  loginCode.indexOf('微信登录失败，请检查网络') < 0)
check('C4 负向锁：剔注释后不得出现「网络错误，请重试」',
  loginCode.indexOf('网络错误，请重试') < 0)
check('C5 负向锁：剔注释后不得出现裸「网络错误」',
  loginCode.indexOf("'网络错误'") < 0)

// 逐个 catch 断言（不只数合计：两处互相掩护会假绿）
const wechatFn = extractMethod(loginCode, 'doWechatLogin')
check('C6 doWechatLogin 存在且非空（' + wechatFn.length + ' 字符）', wechatFn.length > 300)
check('C7 微信登录 catch 必须走 _failMsg（本次事故的直接落点）',
  wechatFn.indexOf('_failMsg(e') >= 0, wechatFn ? 'catch 片段=' + wechatFn.slice(wechatFn.indexOf('catch')) : 'no fn')
check('C8 微信登录 catch 不得出现「检查网络」', wechatFn.indexOf(NET_HINT) < 0)

const loginFn = extractMethod(loginCode, 'doLogin')
check('C9 账号密码登录 catch 走 _failMsg', loginFn.indexOf('_failMsg(e') >= 0)
const regFn = extractMethod(loginCode, 'doRegister')
check('C10 注册 catch 走 _failMsg', regFn.indexOf('_failMsg(e') >= 0)
const qqFn = extractMethod(loginCode, 'doQqVerifyLogin')
check('C11 QQ 验证码登录 catch 走 _failMsg', qqFn.indexOf('_failMsg(e') >= 0)

// 所有 setData 里的错误文案都必须来自 _failMsg（防止新增 catch 又写死）
const setErrCalls = loginCode.match(/setData\(\{\s*(?:errMsg|wxErrMsg|bindErrMsg)\s*:/g) || []
const viaFailMsg = loginCode.match(/setData\(\{\s*(?:errMsg|wxErrMsg|bindErrMsg)\s*:\s*_failMsg\(/g) || []
check('C12 setData 错误文案共 ' + setErrCalls.length + ' 处，其中 ' + viaFailMsg.length + ' 处走 _failMsg',
  viaFailMsg.length >= 5, 'viaFailMsg=' + viaFailMsg.length)

// ═══════════════════════════════════════════════════════════════════════════
section('D pages/admin/admin.js：权限校验失败也不许甩「网络」')

const rawAdmin = fs.readFileSync(ADMIN_FILE, 'utf8')
if (!rawAdmin.trim()) throw new Error('空文件：' + ADMIN_FILE)
const adminCode = stripComments(rawAdmin)
const ADMIN_MARKERS = ['checkPermission', 'Page(', 'require(']
const adminLost = ADMIN_MARKERS.filter(m => adminCode.indexOf(m) < 0)
check('D0 剔注释自证：剔后 ≥ 原文 40% 且关键标记存活（' + adminCode.length + '/' + rawAdmin.length +
  ' = ' + (adminCode.length / rawAdmin.length * 100).toFixed(1) + '%）',
  adminCode.length / rawAdmin.length >= 0.4 && adminLost.length === 0, '丢失标记=' + adminLost.join(','))

const permFn = extractMethod(adminCode, 'checkPermission')
check('D1 checkPermission 存在且非空（' + permFn.length + ' 字符）', permFn.length > 300)
check('D2 权限校验 catch 必须透传 e.message（否则用户只会看到「检查网络」）',
  permFn.indexOf('e && e.message') >= 0 || permFn.indexOf('e.message') >= 0)
check('D3 负向锁：checkPermission 内不得出现「检查网络」', permFn.indexOf(NET_HINT) < 0,
  permFn ? '命中位置=' + permFn.indexOf(NET_HINT) : 'no fn')
check('D4 负向锁：不得出现旧文案「无法连接服务器，请检查网络后重试」',
  adminCode.indexOf('无法连接服务器，请检查网络后重试') < 0)

// ═══════════════════════════════════════════════════════════════════════════
console.log('\n' + '─'.repeat(70))
console.log('结果：' + pass + ' 通过 / ' + fail + ' 失败' + (fail === 0 ? '  ✅ 全绿' : '  ❌ 有失败'))
process.exit(fail === 0 ? 0 : 1)
