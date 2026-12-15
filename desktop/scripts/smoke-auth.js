// 账号链路冒烟：打真实 HTTP，不打桩。
// 用法：先 `cd server && npm start`（或 npm run server），再 `node desktop/scripts/smoke-auth.js`
const BASE = process.env.API_BASE || 'http://127.0.0.1:3000/api'

async function api(action, data) {
  const r = await fetch(BASE, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, ...(data || {}) })
  })
  return r.json()
}

let pass = 0, fail = 0
const fails = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; fails.push(name + (detail ? ' — ' + detail : '')); console.log('  ✗ ' + name + (detail ? ' — ' + detail : '')) }
}

;(async () => {
  const uname = 'smoke_' + Date.now().toString(36)
  const pw = 'smoke-pass-2026'
  const phone = '139' + String(Date.now()).slice(-8)

  console.log('\n[1] 注册')
  const reg = await api('auth/register', { username: uname, password: pw, phone })
  ok('注册成功并签发 token', reg.ok && reg.data && reg.data.token, JSON.stringify(reg).slice(0, 120))
  ok('注册回传用户名', reg.data && reg.data.user && reg.data.user.username === uname)
  const botCheck = await api('mybot/check', { token: reg.data.token })
  ok('新账号机器人列表为空（不伪造 AppID）', botCheck.ok && botCheck.data && botCheck.data.hasBot === false, JSON.stringify(botCheck).slice(0, 120))

  const dup = await api('auth/register', { username: uname, password: pw })
  ok('重复账号被拒（409）', dup.code === 409, JSON.stringify(dup).slice(0, 100))

  const weak = await api('auth/register', { username: 'smoke_weak_' + Date.now().toString(36), password: '123' })
  ok('弱密码被拒（400）', weak.code === 400, JSON.stringify(weak).slice(0, 100))

  console.log('\n[2] 账号密码登录')
  const lg = await api('auth/login', { username: uname, password: pw })
  ok('登录成功', lg.ok && lg.data && lg.data.token)
  const bad = await api('auth/login', { username: uname, password: 'wrong-pass-xxx' })
  ok('错误密码被拒（401）', bad.code === 401, JSON.stringify(bad).slice(0, 100))
  const ghost = await api('auth/login', { username: 'no_such_user_' + Date.now(), password: pw })
  ok('不存在账号被拒（401 用户不存在）', ghost.code === 401 && /不存在/.test(ghost.message || ''), JSON.stringify(ghost).slice(0, 100))
  const empty = await api('auth/login', { username: '', password: '' })
  ok('空参被拒（400）', empty.code === 400)

  console.log('\n[3] 手机验证码登录')
  const sc = await api('auth/send_code', { phone })
  ok('发送验证码成功', sc.ok, JSON.stringify(sc).slice(0, 120))
  ok('未接短信通道时回传演示验证码', sc.data && sc.data.demo === true && /^\d{6}$/.test(String(sc.data.devCode || '')), JSON.stringify(sc).slice(0, 120))

  const badCode = await api('auth/qq_verify_login', { phone, code: '000000' === sc.data.devCode ? '111111' : '000000' })
  ok('错误验证码被拒（401）', badCode.code === 401, JSON.stringify(badCode).slice(0, 100))

  const code = String(sc.data.devCode)
  const cl = await api('auth/qq_verify_login', { phone, code })
  ok('正确验证码登录成功', cl.ok && cl.data && cl.data.token, JSON.stringify(cl).slice(0, 120))
  ok('验证码登录用户按手机号建档', cl.data && cl.data.user && cl.data.user.phone === phone)

  const reuse = await api('auth/qq_verify_login', { phone, code })
  ok('同一验证码不可复用（401）', reuse.code === 401, JSON.stringify(reuse).slice(0, 100))

  // 限流要独立手机号：验证成功后记录被消费，立刻重发是允许的（不影响用户体验），
  // 真正要锁死的是「没消费就连发」。
  const phone2 = '138' + String(Date.now()).slice(-8)
  await api('auth/send_code', { phone: phone2 })
  const again = await api('auth/send_code', { phone: phone2 })
  ok('60s 内连发被限流（429）', again.code === 429, JSON.stringify(again).slice(0, 100))

  console.log('\n[4] 登录态可用性')
  const authed = await api('mybot/list', { token: cl.data.token })
  ok('token 可访问业务 action', authed.ok, JSON.stringify(authed).slice(0, 120))
  const noToken = await api('mybot/list', {})
  ok('无 token 访问业务 action 被拒（401）', noToken.code === 401)

  console.log('\n' + (fail === 0 ? '[PASS] ' : '[FAIL] ') + pass + '/' + (pass + fail) + (fail ? '\n失败项:\n - ' + fails.join('\n - ') : ''))
  process.exit(fail === 0 ? 0 : 1)
})().catch(e => { console.error('冒烟异常:', e); process.exit(1) })
