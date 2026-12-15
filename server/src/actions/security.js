// 密保资料管理（登录态）：设置 / 保存 / 修改密保问题与答案。
//
// 唯一真源：密保字段就是注册时写入的 securityQuestion / securityAnswerHash
// （见 ./auth.js），忘记密码时由 auth/reset_by_security 消费。本模块只负责
// 「已登录用户维护这两项」，不另起一套字段，避免找回流程读到过期数据。
//
// 安全边界：
//   ① 显式 guard(user) 门控，不依赖入口白名单；缺登录态一律 401。
//   ② 任何保存都要重新确认身份（当前登录密码 bcrypt 比对）。失败用 403，
//      绝不用 401 —— 否则前端 api.ts 会误判「会话过期」并清 token 跳登录页。
//   ③ 严格字段白名单：只 $set 密保三字段 + 时间戳，绝不碰
//      passwordHash / role / platformAdmin / username。
//   ④ 答案一律 bcrypt 哈希，绝不写明文；对外只回问题，绝不回答案或哈希。
//   ⑤ 写后必回读校验；DB 异常逐字回原因，不吞异常、不假成功。
const bcrypt = require('bcryptjs')
const { guard, ok, fail } = require('./_common')

const Q_MAX = 80
const A_MIN = 2
const A_MAX = 80

function _norm(s) { return String(s == null ? '' : s).trim() }
function _normAnswer(s) { return _norm(s).toLowerCase() }
function _validQuestion(q) { return q.length >= 1 && q.length <= Q_MAX }
function _validAnswer(a) { return a.length >= A_MIN && a.length <= A_MAX }

// 与前端 desktop/src/lib/security.ts 的 validateSecurityForm 逐条对齐；
// 守卫 verify-account-security.js 会同时真跑两侧，防止校验口径漂移。
function validateSecurityPayload(p) {
  const question = _norm(p.securityQuestion)
  const answer = _normAnswer(p.securityAnswer)
  const answer2 = _normAnswer(p.securityAnswer2)
  const currentPassword = p.currentPassword

  if (!_validQuestion(question)) return { ok: false, message: '请填写密保问题（1-' + Q_MAX + ' 字）' }
  if (!_validAnswer(answer)) return { ok: false, message: '密保答案需为 ' + A_MIN + '-' + A_MAX + ' 个字符' }
  if (answer !== answer2) return { ok: false, message: '两次输入的密保答案不一致' }
  if (answer === question.toLowerCase()) return { ok: false, message: '密保答案不能与问题相同' }
  if (question.toLowerCase().indexOf(answer) >= 0) return { ok: false, message: '密保问题不能包含答案，请换一组' }
  if (typeof currentPassword !== 'string' || !currentPassword) {
    return { ok: false, message: '请输入当前登录密码以确认身份' }
  }
  if (answer === currentPassword.toLowerCase()) return { ok: false, message: '密保答案不能与登录密码相同' }
  return { ok: true, question, answer, currentPassword }
}

function regAll(reg) {
  // 查询自己的密保资料状态：只回问题，不回答案、不回哈希
  reg('auth/security_get', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    try {
      const u = await coll('users').findOne({ _id: user.uid })
      if (!u) return fail('账号不存在，请重新登录', 404)
      const has = !!(u.securityQuestion && u.securityAnswerHash)
      return ok({
        hasSecurity: has,
        question: has ? String(u.securityQuestion) : '',
        hasPassword: !!u.passwordHash,
        updatedAt: u.securityUpdatedAt || null,
        username: String(u.username || '')
      }, 'ok')
    } catch (e) {
      return fail('读取密保资料失败：' + String((e && e.message) || e), 500)
    }
  })

  // 设置 / 修改密保资料（同一入口：有则改、无则设）
  reg('auth/security_set', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const v = validateSecurityPayload(payload || {})
    if (!v.ok) return fail(v.message, 400)

    try {
      const u = await coll('users').findOne({ _id: user.uid })
      if (!u) return fail('账号不存在，请重新登录', 404)
      if (!u.passwordHash) {
        return fail('该账号尚未设置密码，请先在「账号安全」设置密码后再维护密保资料', 403)
      }
      if (!bcrypt.compareSync(v.currentPassword, u.passwordHash)) {
        return fail('当前登录密码不正确，未修改密保资料', 403)
      }

      const hash = bcrypt.hashSync(v.answer, 10)
      await coll('users').updateOne({ _id: u._id }, {
        $set: {
          securityQuestion: v.question,
          securityAnswerHash: hash,
          securityUpdatedAt: new Date(),
          _updateTime: new Date()
        }
      })
      // 写后回读：updateOne 返回成功不等于真的写进去了
      const back = await coll('users').findOne({ _id: u._id })
      if (!back || back.securityQuestion !== v.question || back.securityAnswerHash !== hash) {
        return fail('保存失败，密保资料未写入，请重试', 500)
      }
      return ok({
        hasSecurity: true,
        question: v.question,
        updatedAt: back.securityUpdatedAt || null
      }, '密保资料已保存')
    } catch (e) {
      return fail('保存密保资料失败：' + String((e && e.message) || e), 500)
    }
  })
}

module.exports = { regAll, validateSecurityPayload, _normAnswer }
