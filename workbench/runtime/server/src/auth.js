// 鉴权：平移小程序 session_token 体系。
// 原 wx-server-sdk 的云函数拿 OPENID/自定义登录 → 这里改为服务端签发 JWT，
// 前端 api.call 仍自动带 token，后端统一校验（与小程序 handler 的 event.token 约定一致）。
const jwt = require('jsonwebtoken')
const crypto = require('crypto')
const { collection } = require('./db')

const SECRET = process.env.JWT_SECRET || 'CHANGE_ME_IN_PROD'
const EXPIRE = '7d'

// ── 吊销（登出）──
// 🚨 JWT 本身是无状态的：只把 localStorage 里的 token 删掉，只是「本机不再用它」，
//    那个字符串在 7 天内仍然能调通所有需要登录的接口（抓包/日志泄露就等于永久会话）。
//    所以登出必须在服务端留下「此 token 已作废」的记录，authUser 每次校验都要查。
//    吊销表用 token 自身的 jti 作 _id，天然幂等（重复登出不会越写越多）。
const REVOKED = new Set() // 进程内已吊销集合：避免每次请求都打一次库
const REVOKED_MAX = 5000 // 上限，防止长期运行无限增长

// 供前端/冒烟自证用的稳定 id：新 token 用 jti；加 jti 之前签发的旧 token
// 用「token 摘要」充当，这样老 token 也能被精确吊销（否则只能等它自然过期）。
function jtiOf(token, decoded) {
  if (decoded && decoded.jti) return String(decoded.jti)
  return 'h_' + crypto.createHash('sha256').update(String(token)).digest('hex').slice(0, 32)
}

function sign(user) {
  return jwt.sign({ uid: user._id, username: user.username }, SECRET, {
    expiresIn: EXPIRE,
    jwtid: crypto.randomBytes(8).toString('hex')
  })
}
function verify(token) {
  try { return jwt.verify(token, SECRET) } catch { return null }
}

// 该 token 是否已被作废（登出后仍拿旧 token 调接口必须判否）
async function isRevoked(token, decoded) {
  const jti = jtiOf(token, decoded)
  if (REVOKED.has(jti)) return true
  try {
    const row = await collection('token_revocations').findOne({ _id: jti })
    if (!row) return false
    if (REVOKED.size < REVOKED_MAX) REVOKED.add(jti)
    return true
  } catch (e) {
    // 查库失败时按「未吊销」放行：吊销表不可用不应把所有人挡在门外。
    // 但必须留痕 —— 否则「登出后旧 token 还能用」会无声发生、事后无法追溯。
    console.warn('[auth] 吊销表不可用，本轮按未吊销处理：' + (e && e.message || e))
    return false
  }
}

// 作废一个 token。返回 { ok, jti, exp, already } ；token 无法解析时 ok:false（已过期/篡改）。
async function revokeToken(token, reason) {
  const decoded = verify(token)
  if (!decoded) return { ok: false, code: 401, message: '凭证无法解析（可能已过期或非本服务签发）' }

  const jti = jtiOf(token, decoded)
  if (REVOKED.has(jti)) return { ok: true, jti, already: true }
  const exp = decoded.exp ? new Date(decoded.exp * 1000) : new Date(Date.now() + 7 * 86400000)

  await collection('token_revocations').insertOne({
    _id: jti,
    uid: decoded.uid,
    exp,
    revokedAt: new Date(),
    reason: reason || 'logout'
  })

  // 回读：insertOne 成功 ≠ 真写进去了（内存库 insertOne 是 Map.set，重复 _id 不报错）
  const back = await collection('token_revocations').findOne({ _id: jti })
  if (!back) return { ok: false, code: 500, message: '吊销记录未写入，请重试' }

  if (REVOKED.size < REVOKED_MAX) REVOKED.add(jti)
  return { ok: true, jti, exp }
}

// 从请求体取 token（等价 event.token）
// ⚠️ 必须是 async：collection().findOne() 返回 Promise，漏 await 时 bot 是 Promise 对象，
//    bot.botAppId 恒为 undefined ⇒ 静默回退到硬编码系统机器人 ⇒ 用户切换机器人后数据串号。
//    铁律：归属只认服务端查库得到的 botAppId；无激活机器人时返回空串（绝不回退系统机器人/环境变量），
//    由各 handler 自行 fail-closed（缺 appId ⇒ 空数据集，不查全表）。
async function authUser(payload) {
  const token = payload && payload.token
  if (!token) return null
  const decoded = verify(token)
  if (!decoded) return null
  // 已登出的 token 一律判否（否则「退出登录」只是前端的错觉）
  if (await isRevoked(token, decoded)) return null
  let botAppId = ''
  try {
    const bot = await collection('user_bots').findOne({ ownerUserId: decoded.uid, isActive: true })
    if (bot && (bot.botAppId || bot.appId)) botAppId = bot.botAppId || bot.appId
  } catch (e) { /* 查库失败同样保持空，不回退 */ }
  return { uid: decoded.uid, username: decoded.username, botAppId }
}

module.exports = { sign, verify, authUser, revokeToken, jtiOf, SECRET }
