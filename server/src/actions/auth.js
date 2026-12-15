// 账号体系 action：注册 / 账号密码登录 / 找回密码 / 手机验证码（已下线入口）。
// 说明：
// - 生产以 MongoDB 为权威源；未接 MongoDB 时 db.js 走内存集合（演示用），本模块不做任何降级判断。
// - 密码与密保答案一律 bcrypt 哈希入库，任何分支都不写入明文 password 字段。
// - 2026-11-09：桌面版下线手机号登录入口（本机没有短信通道，devCode 只是演示验证码）。
//   下方 send_code / qq_verify_login / reset_password 三个 action 保留代码但前端不再暴露，
//   沿用「不可用能力只隐藏入口、不删代码」，避免破坏升级前老账号的数据契约。
// - 找回密码改走「注册时设置的密保问题」：auth/security_question 只回问题不回答案，
//   auth/reset_by_security 校验答案哈希后才写新密码；升级前的老账号没有密保，
//   由 auth/reset_local 在「显式 confirm + 前端二次确认」下做本机重置，并逐字记录风险。
const bcrypt = require('bcryptjs')
const crypto = require('crypto')
const { sign, revokeToken } = require('../auth')

const CODE_TTL_MS = 5 * 60 * 1000
const CODE_RESEND_MS = 60 * 1000
const CODE_MAX_ATTEMPTS = 5
const SMS_CONFIGURED = !!process.env.SMS_PROVIDER

// 找回密码是免登录接口：没有限流就等于允许无限次猜密保答案。
// 按账号计数，窗口内连续答错达上限即临时拒绝；答对或成功重置后清零。
const SEC_FAIL_MAX = 5
const SEC_FAIL_WINDOW_MS = 10 * 60 * 1000
const _secFails = new Map()
function _secGate(username, now) {
  const rec = _secFails.get(username)
  if (!rec || now - rec.firstAt > SEC_FAIL_WINDOW_MS) return null
  if (rec.count < SEC_FAIL_MAX) return null
  const wait = Math.max(1, Math.ceil((SEC_FAIL_WINDOW_MS - (now - rec.firstAt)) / 60000))
  return '密保答案连续错误次数过多，请 ' + wait + ' 分钟后再试'
}
function _secNoteFail(username, now) {
  const rec = _secFails.get(username)
  if (!rec || now - rec.firstAt > SEC_FAIL_WINDOW_MS) _secFails.set(username, { count: 1, firstAt: now })
  else rec.count++
}
function _secClear(username) { _secFails.delete(username) }

// phone -> { code, exp, sentAt, attempts }
// 进程内即可：验证码本就是短时效、可丢数据（与设计文档「Redis 只存验证码」一致）
const _codes = new Map()

function _ok(data) { return { ok: true, code: 0, data } }
function _fail(code, message) { return { ok: false, code, message } }

function _norm(s) { return String(s == null ? '' : s).trim() }
// 密保答案归一化：去首尾空格 + 大小写不敏感（中文不受影响），避免「只差个大小写」找不回账号
function _normAnswer(s) { return _norm(s).toLowerCase() }
function _validUsername(u) { return /^\S{3,32}$/.test(u) }
function _validPassword(p) { return typeof p === 'string' && p.length >= 6 && p.length <= 64 }
function _validPhone(p) { return /^1\d{10}$/.test(p || '') }

function _newUserId() { return 'u_' + crypto.randomBytes(8).toString('hex') }

// 注意：注册**不**为新账号伪造机器人。
// QQ 开放平台的 AppID 必须是 8~12 位纯数字（见 settings.js 的 VALID_APPID），
// 造一个假数字 ID 会让「设置」页显示成已绑定，而所有 QQ 调用必然失败 —— 典型假绿。
// 正确做法：新账号机器人列表为空，由用户到「设置」填入真实 AppID / Secret。

function regAll(reg) {
  // ── 注册 ──
  reg('auth/register', async ({ payload, coll }) => {
    const username = _norm(payload.username)
    const password = payload.password
    const question = _norm(payload.securityQuestion)
    const answer = _normAnswer(payload.securityAnswer)

    if (!_validUsername(username)) return _fail(400, '账号需为 3-32 位且不含空格')
    if (!_validPassword(password)) return _fail(400, '密码需为 6-64 位')
    // 密保是桌面版唯一的自助找回凭据：缺一项就等于「找回密码」是假功能，注册时强制填齐
    if (!question || question.length > 80) return _fail(400, '请填写密保问题（1-80 字）')
    if (answer.length < 2) return _fail(400, '密保答案至少 2 个字符')
    // 与 security.js 的 validateSecurityPayload 同口径：注册时就不允许弱密保，
    // 否则用户后续在「密保资料」里改答案时才被拒，流程会显得前后不一致。
    if (answer.length > 80) return _fail(400, '密保答案最长 80 个字符')
    if (answer === question.toLowerCase()) return _fail(400, '密保答案不能与问题相同')
    if (question.toLowerCase().indexOf(answer) >= 0) return _fail(400, '密保问题不能包含答案，请换一组')
    if (answer === String(password).toLowerCase()) return _fail(400, '密保答案不能与登录密码相同')

    if (await coll('users').findOne({ username })) return _fail(409, '该账号已被注册')

    const uid = _newUserId()
    const doc = {
      _id: uid,
      username,
      phone: '',
      passwordHash: bcrypt.hashSync(password, 10),
      securityQuestion: question,
      securityAnswerHash: bcrypt.hashSync(answer, 10),
      createdAt: new Date(),
      registeredFrom: 'desktop'
    }
    await coll('users').insertOne(doc)

    // 回读校验：insertOne 成功不等于写进去了（沿用「必回读」铁律）
    const written = await coll('users').findOne({ _id: uid })
    if (!written || !written.passwordHash || !written.securityAnswerHash) return _fail(500, '注册失败，请重试')

    return _ok({ token: sign(written), user: { username: written.username, hasSecurity: true } })
  })

  // ── 账号密码登录 ──
  reg('auth/login', async ({ payload, coll }) => {
    const username = _norm(payload.username)
    const password = payload.password
    if (!username || !password) return _fail(400, '请输入账号和密码')

    const user = await coll('users').findOne({ username })
    if (!user) return _fail(401, '用户不存在')
    if (!user.passwordHash) return _fail(401, '该账号未设置密码，请在登录页点「忘记密码？」重置')
    if (!bcrypt.compareSync(password, user.passwordHash)) return _fail(401, '密码错误')

    return _ok({
      token: sign(user),
      user: { username: user.username, hasSecurity: !!(user.securityQuestion && user.securityAnswerHash) }
    })
  })

  // ── 退出登录 ──
  // 前端**先**调这里再清本地 token（顺序反了就再也拿不到 token 去注销）。
  // 必须真的在服务端作废：只清 localStorage 的话，那个字符串 7 天内仍能调通所有接口。
  reg('auth/logout', async ({ payload }) => {
    const token = payload && payload.token
    if (!token) return _fail(400, '缺少登录凭证（本地已无 token，无需注销）')

    const r = await revokeToken(token, payload.reason || 'logout')
    if (!r.ok) {
      // 已过期/被篡改的 token：目标（它不能再用）本来就成立，如实说明而不是报错吓人
      if (r.code === 401) return _ok({ revoked: false, reason: '凭证已过期或无效，本来就不能再用' })
      return _fail(r.code || 500, r.message)
    }
    return _ok({ revoked: true, already: !!r.already, jti: r.jti, exp: r.exp })
  })

  // ── 发送验证码 ──
  reg('auth/send_code', async ({ payload }) => {
    const phone = _norm(payload.phone)
    if (!_validPhone(phone)) return _fail(400, '手机号格式错误')

    const prev = _codes.get(phone)
    if (prev && Date.now() - prev.sentAt < CODE_RESEND_MS) {
      const wait = Math.ceil((CODE_RESEND_MS - (Date.now() - prev.sentAt)) / 1000)
      return _fail(429, '请 ' + wait + ' 秒后再获取验证码')
    }

    const code = String(crypto.randomInt(100000, 1000000))
    _codes.set(phone, { code, exp: Date.now() + CODE_TTL_MS, sentAt: Date.now(), attempts: 0 })

    if (SMS_CONFIGURED) {
      // TODO: 接短信网关（腾讯云 SMS 等），失败须删除 _codes 记录并返回错误
      return _ok({ sent: true, ttl: CODE_TTL_MS / 1000 })
    }
    // 未配置短信通道：显式标注演示，验证码回传前端，避免「点了获取但永远收不到」
    console.log('[auth] 演示验证码 phone=' + phone.slice(0, 3) + '****' + phone.slice(7) + ' code=' + code)
    return _ok({ sent: true, ttl: CODE_TTL_MS / 1000, demo: true, devCode: code })
  })

  // ── 手机验证码登录（手机号未注册则自动创建）──
  const verifyCode = (phone, code) => {
    const rec = _codes.get(phone)
    if (!rec) return { ok: false, message: '请先获取验证码' }
    if (rec.exp < Date.now()) { _codes.delete(phone); return { ok: false, message: '验证码已过期，请重新获取' } }
    if (rec.attempts >= CODE_MAX_ATTEMPTS) { _codes.delete(phone); return { ok: false, message: '验证码错误次数过多，请重新获取' } }
    if (String(code) !== rec.code) { rec.attempts++; return { ok: false, message: '验证码错误' } }
    _codes.delete(phone) // 一次性使用
    return { ok: true }
  }

  reg('auth/qq_verify_login', async ({ payload, coll }) => {
    const phone = _norm(payload.phone)
    const code = _norm(payload.code)
    if (!_validPhone(phone)) return _fail(400, '手机号格式错误')
    if (!/^\d{6}$/.test(code)) return _fail(400, '请输入 6 位验证码')

    const v = verifyCode(phone, code)
    if (!v.ok) return _fail(401, v.message)

    let user = await coll('users').findOne({ phone })
    if (!user) {
      const uid = _newUserId()
      await coll('users').insertOne({ _id: uid, username: phone, phone, createdAt: new Date(), registeredFrom: 'code_login' })
      user = await coll('users').findOne({ _id: uid })
      if (!user) return _fail(500, '登录失败，请重试')
    }
    return _ok({ token: sign(user), user: { username: user.username, phone: user.phone } })
  })

  // ── 用验证码重置密码（找回账号）──
  reg('auth/reset_password', async ({ payload, coll }) => {
    const phone = _norm(payload.phone)
    const code = _norm(payload.code)
    const password = payload.password
    if (!_validPhone(phone)) return _fail(400, '手机号格式错误')
    if (!_validPassword(password)) return _fail(400, '密码需为 6-64 位')

    const v = verifyCode(phone, code)
    if (!v.ok) return _fail(401, v.message)

    const user = await coll('users').findOne({ phone })
    if (!user) return _fail(404, '该手机号未注册')

    await coll('users').updateOne({ _id: user._id }, { $set: { passwordHash: bcrypt.hashSync(password, 10), updatedAt: new Date() } })
    const back = await coll('users').findOne({ _id: user._id })
    if (!back || !back.passwordHash) return _fail(500, '重置失败，请重试')
    return _ok({ reset: true })
  })

  // ── 找回密码 ①：只回密保问题，绝不回答案 / 答案哈希 ──
  reg('auth/security_question', async ({ payload, coll }) => {
    const p = payload || {}
    const username = _norm(p.username)
    if (!username) return _fail(400, '请输入账号')
    if (!_validUsername(username)) return _fail(400, '账号需为 3-32 位且不含空格')
    const user = await coll('users').findOne({ username })
    if (!user) return _fail(404, '账号不存在')
    const has = !!(user.securityQuestion && user.securityAnswerHash)
    return _ok({ hasSecurity: has, question: has ? user.securityQuestion : '' })
  })

  // ── 找回密码 ②：校验密保答案后才允许改密码 ──
  reg('auth/reset_by_security', async ({ payload, coll }) => {
    const p = payload || {}
    const username = _norm(p.username)
    const answer = _normAnswer(p.securityAnswer)
    const password = p.password
    if (!username || !answer) return _fail(400, '请输入账号和密保答案')
    if (!_validUsername(username)) return _fail(400, '账号需为 3-32 位且不含空格')
    if (answer.length > 80) return _fail(400, '密保答案最长 80 个字符')
    if (!_validPassword(password)) return _fail(400, '密码需为 6-64 位')

    // 免登录接口的暴力猜解闸门：先判限流再查库，答错累计、答对清零
    const gate = _secGate(username, Date.now())
    if (gate) return _fail(429, gate)

    const user = await coll('users').findOne({ username })
    if (!user || !user.securityAnswerHash) return _fail(404, '该账号未设置密保，无法自助找回')
    if (!bcrypt.compareSync(answer, user.securityAnswerHash)) {
      _secNoteFail(username, Date.now())
      return _fail(401, '密保答案不正确')
    }
    _secClear(username)

    const hash = bcrypt.hashSync(password, 10)
    await coll('users').updateOne({ _id: user._id }, {
      $set: { passwordHash: hash, passwordResetAt: new Date(), passwordResetBy: 'security' }
    })
    const back = await coll('users').findOne({ _id: user._id })
    if (!back || back.passwordHash !== hash) return _fail(500, '重置失败，请重试')
    return _ok({ reset: true, username, mode: 'security' })
  })

  // ── 找回密码 ③：升级前老账号的本机重置（无云端身份验证，必须显式确认）──
  // 🚨 桌面版账号只存在本机，任何「本机重置」都不可能验证身份。这里要求
  //    payload.confirm === true（前端已做二次确认弹窗），并落一条日志说明未验证身份；
  //    绝不把它包装成「已验证身份的安全找回」。
  reg('auth/reset_local', async ({ payload, coll }) => {
    payload = payload || {}
    if (payload.confirm !== true) return _fail(400, '本机重置需要显式确认')
    const username = _norm(payload.username)
    const password = payload.password
    if (!username) return _fail(400, '请输入账号')
    if (!_validUsername(username)) return _fail(400, '账号需为 3-32 位且不含空格')
    if (!_validPassword(password)) return _fail(400, '密码需为 6-64 位')

    const user = await coll('users').findOne({ username })
    if (!user) return _fail(404, '账号不存在')

    const hash = bcrypt.hashSync(password, 10)
    await coll('users').updateOne({ _id: user._id }, {
      $set: { passwordHash: hash, passwordResetAt: new Date(), passwordResetBy: 'local' }
    })
    const back = await coll('users').findOne({ _id: user._id })
    if (!back || back.passwordHash !== hash) return _fail(500, '重置失败，请重试')
    console.log('[auth] 本机重置密码 username=' + username + '（未做云端身份验证）')
    return _ok({ reset: true, username, mode: 'local' })
  })
}

module.exports = { regAll }
