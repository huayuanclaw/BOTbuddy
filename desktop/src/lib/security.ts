// 密保资料校验唯一真源：注册页 / 个人中心密保资料卡 / 后端 security.js 共用同一套判据。
// 用纯 JS 语法书写（守卫可直接编译后 vm 真跑），避免引入运行时依赖。
// ⚠️ 改这里必须同步 server/src/actions/security.js 的 validateSecurityPayload，
//    并由 scripts/verify-account-security.js 的「前后端同口径」交叉断言钉死。

export const SECURITY_RULES = { questionMax: 80, answerMin: 2, answerMax: 80 }

export const SECURITY_QUESTIONS = [
  '我养的第一盆植物是什么？',
  '我最常去的城市是哪里？',
  '我给花园起的名字是什么？',
  '我的第一所学校叫什么？'
]

export function normalizeAnswer(s: any) {
  return String(s == null ? '' : s).trim().toLowerCase()
}

export interface SecurityForm {
  question: string
  answer: string
  answer2: string
  currentPassword: string
}

export function emptySecurityForm(): SecurityForm {
  return { question: '', answer: '', answer2: '', currentPassword: '' }
}

// requirePassword=false 用于注册页（此时还没有「当前密码」概念）。
// 其余判据与后端逐条一致：问题非空且限长、答案限长、两次一致、
// 答案不得等于/包含在问题里、答案不得等于登录密码。
export function validateSecurityForm(f: SecurityForm, opts?: { requirePassword?: boolean }) {
  const requirePassword = !opts || opts.requirePassword !== false
  const question = String((f && f.question) || '').trim()
  const answer = normalizeAnswer(f && f.answer)
  const answer2 = normalizeAnswer(f && f.answer2)
  const currentPassword = String((f && f.currentPassword) || '')

  if (!question || question.length > SECURITY_RULES.questionMax) {
    return { ok: false, message: '请填写密保问题（1-' + SECURITY_RULES.questionMax + ' 字）' }
  }
  if (answer.length < SECURITY_RULES.answerMin || answer.length > SECURITY_RULES.answerMax) {
    return { ok: false, message: '密保答案需为 ' + SECURITY_RULES.answerMin + '-' + SECURITY_RULES.answerMax + ' 个字符' }
  }
  if (answer !== answer2) return { ok: false, message: '两次输入的密保答案不一致' }
  if (answer === question.toLowerCase()) return { ok: false, message: '密保答案不能与问题相同' }
  if (question.toLowerCase().indexOf(answer) >= 0) return { ok: false, message: '密保问题不能包含答案，请换一组' }
  if (requirePassword) {
    if (!currentPassword) return { ok: false, message: '请输入当前登录密码以确认身份' }
    if (answer === currentPassword.toLowerCase()) return { ok: false, message: '密保答案不能与登录密码相同' }
  }
  return { ok: true, message: '' }
}

// 按后端 code 分层解释错误，避免所有失败都弹一句「请稍后再试」。
export function securityErrorMessage(r: any, fallback: string) {
  const code = r && r.code
  const raw = String((r && r.message) || '').trim()
  if (code === 429) return raw || '尝试次数过多，请稍后再试'
  if (code === 403) return raw || '当前登录密码不正确，未修改密保资料'
  if (code === 404) return raw || '账号不存在，请重新登录'
  if (code === 401) return raw || '登录已过期，请重新登录'
  if (code === 500) return raw || '服务暂时不可用，请稍后重试'
  if (code === -1) return raw || '网络请求失败，请检查后端服务后重试'
  return raw || fallback || '操作失败，请稍后重试'
}
