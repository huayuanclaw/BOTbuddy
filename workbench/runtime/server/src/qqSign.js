// QQ 机器人 Webhook 的 Ed25519 签名 / 验签。
//
// 官方规则（别自己发挥，见 wiki/develop/api-v2/dev-prepare/interface-framework/sign.html）：
//   · 私钥种子由 AppSecret **字符串翻倍**派生：seed = secret；
//     while (len < 32) seed = seed + seed（翻倍，不是 sha256！）；取前 32 字节作为 Ed25519 seed。
//     官方 Go demo：strings.Repeat(seed, 2) 循环，直到 len ≥ 32 再截断。
//     （曾错误实现成「循环 sha256」——sign/verify 自洽所以冒烟全绿，
//       但和平台派生的公钥根本不是一对，op=13 回调地址验证必然失败。）
//   · 校验回调：签名内容 = `X-Signature-Timestamp` + 原始请求体字节，签名值在 `X-Signature-Ed25519`（hex）。
//   · 回调地址验证（op=13）：应答里的 signature = sign(`d.event_ts` + `d.plain_token`)。
//
// 🚨 必须用**原始请求体字节**验签。express.json() 解析后用 JSON.stringify 重新序列化，
//    键顺序/空格/数字格式都可能变，签名必然对不上——而且看起来像「签名错了」，极难定位。
//    所以 index.js 里 express.json 的 verify 钩子要把 Buffer 存到 req.rawBody。
const crypto = require('crypto')

// Ed25519 私钥的 PKCS#8 DER 头（RFC 8410），后接 32 字节 seed
const PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex')

function configured() {
  return !!String(process.env.QQ_BOT_SECRET || '').trim()
}

function secret() {
  return String(process.env.QQ_BOT_SECRET || '').trim()
}

// secret → 32 字节 seed（官方算法：不足 32 字节就**字符串翻倍**，再截前 32 字节；
// 不是 sha256——那会和平台侧派生的密钥对不上，验签/回调验证全部失败）
function seedFrom(secretStr) {
  if (!secretStr) throw new Error('QQ_BOT_SECRET 为空，无法派生签名密钥')
  let buf = Buffer.from(String(secretStr), 'utf8')
  while (buf.length < 32) buf = Buffer.concat([buf, buf])
  return buf.subarray(0, 32)
}

function privateKeyFrom(secretStr) {
  const der = Buffer.concat([PKCS8_PREFIX, seedFrom(secretStr)])
  return crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' })
}

function publicKeyFrom(secretStr) {
  return crypto.createPublicKey(privateKeyFrom(secretStr))
}

/** 对任意字符串签名，返回 hex（用于 op=13 回调地址验证的应答） */
function sign(msg, secretStr) {
  const key = privateKeyFrom(secretStr || secret())
  return crypto.sign(null, Buffer.from(String(msg), 'utf8'), key).toString('hex')
}

/**
 * 校验回调签名。
 * @param {string} timestamp  X-Signature-Timestamp 原样字符串
 * @param {Buffer|string} rawBody 原始请求体
 * @param {string} sigHex      X-Signature-Ed25519
 * @returns {{ok:boolean, reason?:string}}
 *   一律返回结果对象而不是抛错：调用方要能把「签名错 / 缺头 / 时钟漂移」区分开记日志。
 */
function verify(timestamp, rawBody, sigHex, secretStr) {
  if (!sigHex) return { ok: false, reason: '缺少 X-Signature-Ed25519 头' }
  if (!timestamp) return { ok: false, reason: '缺少 X-Signature-Timestamp 头' }
  if (!rawBody || (rawBody.length === 0)) return { ok: false, reason: '请求体为空，无法验签' }

  // hex 长度必须是 128（64 字节）；格式不对直接判否，别让 crypto 抛出去
  if (!/^[0-9a-fA-F]{128}$/.test(String(sigHex).trim())) {
    return { ok: false, reason: '签名格式非法（应为 128 位 hex）' }
  }

  const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), 'utf8')
  const message = Buffer.concat([Buffer.from(String(timestamp), 'utf8'), body])

  try {
    const pub = publicKeyFrom(secretStr || secret())
    const ok = crypto.verify(null, message, pub, Buffer.from(String(sigHex).trim(), 'hex'))
    return ok ? { ok: true } : { ok: false, reason: '签名不匹配（secret 不对，或 body 不是原始字节）' }
  } catch (e) {
    return { ok: false, reason: '验签异常：' + ((e && e.message) || e) }
  }
}

/** 防重放：时间戳与当前时间差超过 maxSkewSec 视为过期（默认 5 分钟） */
function skewOk(timestamp, maxSkewSec) {
  const ts = Number(timestamp)
  if (!isFinite(ts) || ts <= 0) return { ok: false, reason: '时间戳无法解析' }
  // 平台给的是秒；万一是毫秒则归一
  const sec = ts > 1e12 ? Math.floor(ts / 1000) : ts
  const diff = Math.abs(Math.floor(Date.now() / 1000) - sec)
  const limit = maxSkewSec || 300
  if (diff > limit) return { ok: false, reason: '时间戳偏移 ' + diff + 's，超过 ' + limit + 's（疑似重放或服务器时钟不准）' }
  return { ok: true }
}

module.exports = { configured, secret, seedFrom, privateKeyFrom, publicKeyFrom, sign, verify, skewOk }
