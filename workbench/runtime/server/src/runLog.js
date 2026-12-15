// 运行日志统一写入口（2026-11-06）
// ─────────────────────────────────────────────────────────────────────────────
// 报障：桌面端「运行日志」停在昨天，只剩 command/run 与 report/generate 两条旧记录。
// 根因：全后端只有 commands.js / control.js 两处写 bot_logs，QQ 网关、webhook、
//       调度器、AI、设置/群管理这些真实运行链路一条都不写，页面再怎么刷新也没有新数据。
//
// 这里的职责：给「没有专门业务集合」的事件提供一条统一、安全的写入路径。
//   · 归属双键 {ownerUserId, botAppId} 必须齐全，缺任一不写（fail-closed，绝不落无主记录）；
//   · botAppId 由服务端查 user_bots 得到，绝不回退 env / bot_demo_1；
//   · 写库失败只告警、绝不抛，也绝不递归写一条「写日志失败」；
//   · 消息正文/密钥不进日志，message 统一截断，避免把长文本与凭据带进日志页。
// 消息类事件仍由各自集合（group_messages / c2c_messages / webhook_events / ai_logs）
// 落库，再由 actions/control.js 的 log/recent 聚合成日志行 —— 不重复写两份。
'use strict'

const CACHE_MS = 30000
const _scopeCache = new Map()   // appId|botAppId -> { scope, at }

/** 归一化归属；缺任一返回 null（fail-closed） */
function normalizeScope(s) {
  const ownerUserId = String((s && (s.ownerUserId || s.uid)) || '')
  const botAppId = String((s && s.botAppId) || '')
  if (!ownerUserId || !botAppId) return null
  return { ownerUserId, botAppId }
}

/**
 * 由「哪台机器人」反查归属：先按 appId、再按 botAppId 查 user_bots。
 * 查不到就返回 null，绝不用 process.env.QQ_BOT_APP_ID 或演示机器人兜底。
 */
async function resolveAppScope(db, appId) {
  const key = String(appId || '')
  if (!key || !db) return null
  const hit = _scopeCache.get(key)
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.scope
  let row = null
  try {
    row = await db.collection('user_bots').findOne({ appId: key })
    if (!row) row = await db.collection('user_bots').findOne({ botAppId: key })
  } catch (e) {
    console.warn('[run-log] 反查机器人归属失败：' + ((e && e.message) || e))
    row = null
  }
  const scope = row
    ? normalizeScope({ ownerUserId: row.ownerUserId, botAppId: row.botAppId || row.appId })
    : null
  _scopeCache.set(key, { scope, at: Date.now() })
  return scope
}

/** 写一条运行日志。返回 true/false，永不抛异常 */
async function write(db, scopeLike, level, action, message, extra) {
  const s = normalizeScope(scopeLike)
  if (!s || !db) return false
  // 顺序有讲究：extra 在前，归属/级别/时间在后覆盖，禁止调用方伪造归属或时间
  const row = Object.assign(
    {},
    (extra && typeof extra === 'object') ? extra : {},
    s,
    {
      level: String(level || 'INFO').toUpperCase(),
      action: String(action || 'runtime').slice(0, 40),
      message: String(message || '').slice(0, 500),
      source: 'live',
      _createTime: new Date()
    }
  )
  try {
    await db.collection('bot_logs').insertOne(row)
    return true
  } catch (e) {
    // 只告警，不重试、不递归写日志（否则写库故障时会产生无限日志）
    console.warn('[run-log] 写入失败：' + ((e && e.message) || e))
    return false
  }
}

/** API 层：user 来自 authUser（服务端解析，含 uid / botAppId） */
function writeForUser(db, user, level, action, message, extra) {
  return write(db,
    { ownerUserId: user && user.uid, botAppId: user && user.botAppId },
    level, action, message, extra)
}

/** 网关 / webhook 层：只知道 appId，先查库拿归属 */
async function writeForApp(db, appId, level, action, message, extra) {
  const s = await resolveAppScope(db, appId)
  if (!s) return false
  return write(db, s, level, action, message, extra)
}

function _resetForTest() { _scopeCache.clear() }

module.exports = { write, writeForUser, writeForApp, normalizeScope, resolveAppScope, _resetForTest }
