// 单聊消息「接收开启 / 接收关闭」——用户级主动消息意愿的唯一真源。
//
// 官方文档（2026-12-10 核对）：
//   https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/c2c_msg_receive.html
//   https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/c2c_msg_reject.html
// 两页原文锁定以下事实，改动前必须重读，不许凭印象改：
//   · 事件名 C2C_MSG_RECEIVE（用户在机器人资料卡手动开启「主动消息」推送开关）
//   · 事件名 C2C_MSG_REJECT （用户手动关闭，关闭后机器人无法向该用户发送主动消息）
//   · 两者共用 Intent GROUP_AND_C2C_EVENT (1 << 25)
//   · 事件体只有两个字段：timestamp（Unix 秒）、openid（用户 OpenID）；**没有 content / msg_id**
//
// 🚨 边界（不许越线）：
//   ① 这个开关是**用户在 QQ 机器人资料卡**操作的，机器人侧没有「替用户开启」的接口。
//      本模块只如实记录平台推来的状态；软件里的开关只控制「本软件发不发主动消息」，
//      绝不能对外宣称改了官方设置。
//   ② 只影响**主动消息**。带 msg_id 的被动回复是官方允许的，用户关了主动消息也照常可回
//      （见 QQ 单聊发送文档），拦被动回复等于把用户正常对话打断。
//   ③ 归属严格按 botAppId：同一 openid 对 A 机器人开启、对 B 机器人关闭互不干扰。
//   ④ 没收到过事件 ≠ 用户关闭：未知状态放行，由官方裁决，绝不拿「未知」编造成拒绝或允许。
//   ⑤ 事件按官方 timestamp 判新旧，平台重推 / 乱序到达的旧事件不能覆盖较新的状态。
//
// 两条事件链路（webhook / WS 网关）都必须调 handleC2cMsgPref，保证状态唯一、不漂移。
// 入参 coll 统一是 `name => collection` 函数：action 层直接传上下文里的 coll，
// 事件层传 `n => db.collection(n)`。

const RECEIVE = 'C2C_MSG_RECEIVE'
const REJECT = 'C2C_MSG_REJECT'
const C2C_PREF_EVENTS = [RECEIVE, REJECT]
const GROUP_AND_C2C_INTENT_BIT = 1 << 25
const COLLECTION = 'c2c_msg_prefs'
const EVENT_LOG = 'c2c_msg_pref_events'

function isC2cPrefEvent(t) {
  return t === RECEIVE || t === REJECT
}

// 事件名 → 用户意愿。非本模块事件返回 null（不许把 C2C_MESSAGE_CREATE 误判成开关）。
function enabledOfEvent(t) {
  if (t === RECEIVE) return true
  if (t === REJECT) return false
  return null
}

function docIdOf(botAppId, openid) {
  return 'cmp_' + String(botAppId || '') + '_' + String(openid || '')
}

// 官方 timestamp 是 Unix 秒；兼容平台偶尔下发毫秒 / ISO 字符串。
// 无有效时间戳时绝不自造一个「官方时间」：用本机收包时间当排序键并标 tsSource=received。
function eventTimeOf(d, nowMs) {
  const raw = d && (d.timestamp !== undefined ? d.timestamp : d.event_ts)
  const n = Number(raw)
  const base = Number.isFinite(nowMs) ? nowMs : Date.now()
  if (Number.isFinite(n) && n > 0) {
    if (n > 1e12) return { ms: n, raw: n, valid: true, tsSource: 'official_ms' }
    if (n > 1e9) return { ms: n * 1000, raw: n, valid: true, tsSource: 'official_s' }
  }
  const iso = typeof raw === 'string' ? Date.parse(raw) : NaN
  if (Number.isFinite(iso) && iso > 0) return { ms: iso, raw: raw, valid: true, tsSource: 'official_iso' }
  return { ms: base, raw: raw === undefined ? '' : raw, valid: false, tsSource: 'received' }
}

function toMs(v) {
  if (!v) return 0
  const t = new Date(v).getTime()
  return Number.isFinite(t) ? t : 0
}

// 归属：webhook 已验签并落库，直接信 row；WS 网关只带 appId，按 appId 查 user_bots 补 ownerUserId。
// 缺 botAppId 一律不落库（fail-closed），绝不回退到 env 里的系统机器人。
async function resolveScope(coll, cred, given) {
  const botAppId = String((given && given.botAppId) || (cred && cred.appId) || '').trim()
  if (!botAppId) return null
  let ownerUserId = String((given && given.ownerUserId) || '').trim()
  if (!ownerUserId) {
    try {
      const row = await coll('user_bots').findOne({ appId: botAppId })
      ownerUserId = String((row && row.ownerUserId) || '').trim()
    } catch (e) { /* 查不到归属仍可落库，只是少一个审计字段 */ }
  }
  return { botAppId, ownerUserId }
}

// 落一条业务流水：界面「谁在什么时候开启/关闭了单聊消息」的唯一来源。
// _id 带前缀 + 事件 id 去重：webhook 去重是 webhook_events 层，WS resume 会补发，这里再挡一次。
async function writeEventLog(coll, scope, t, d, eventId, time, applied, reason, source) {
  const rawId = String(eventId || '').trim()
  const id = 'cpe_' + scope.botAppId + '_' + (rawId || (t + ':' + time.ms + ':' + String((d && d.openid) || '')))
  try {
    const c = coll(EVENT_LOG)
    const dup = await c.findOne({ _id: id })
    if (dup) return { written: false, reason: 'DUP' }
    await c.insertOne({
      _id: id,
      botAppId: scope.botAppId, ownerUserId: scope.ownerUserId,
      openid: String((d && d.openid) || ''),
      t, enabled: enabledOfEvent(t),
      eventTs: time.raw, eventTsMs: time.ms, tsSource: time.tsSource,
      applied, applyNote: reason || '',
      source: source || '', receivedAt: new Date()
    })
    return { written: true, _id: id }
  } catch (e) {
    return { written: false, reason: 'DB_ERROR:' + String((e && e.message) || e).slice(0, 120) }
  }
}

// WS 链路没有 webhook_events 原始行 ⇒ 补一条 handled:true 的诊断脚印，
// 否则「平台到底推没推开关事件」无从自证（与 groupRegistry.recordGatewayEvent 同口径）。
async function writeGatewayFootprint(coll, scope, t, d, eventId) {
  const id = 'gw:c2cpref:' + scope.botAppId + ':' + String(eventId || (t + ':' + String((d && d.timestamp) || '')))
  try {
    const c = coll('webhook_events')
    const dup = await c.findOne({ _id: id })
    if (dup) return { written: false, reason: 'DUP' }
    await c.insertOne({
      _id: id, t, kind: t === RECEIVE ? 'c2c_receive' : 'c2c_reject',
      appId: scope.botAppId, botAppId: scope.botAppId, ownerUserId: scope.ownerUserId,
      d: Object.assign({}, d), receivedAt: new Date(),
      source: 'gateway', handled: true,
      handleNote: 'WS 网关：单聊消息接收开关事件已写入 c2c_msg_prefs'
    })
    return { written: true }
  } catch (e) {
    return { written: false, reason: 'DB_ERROR:' + String((e && e.message) || e).slice(0, 120) }
  }
}

/**
 * 处理一个官方开关事件。
 * @returns {Promise<{ok:boolean, reason:string, action:string, enabled:boolean|null, docId:string}>}
 *   action: applied（状态已更新） / stale（乱序旧事件，状态不动） / skipped（校验不通过）
 */
async function handleC2cMsgPref(coll, cred, t, d, opts) {
  const o = opts || {}
  const enabled = enabledOfEvent(t)
  if (enabled === null) return { ok: false, reason: 'NOT_PREF_EVENT', action: 'skipped', enabled: null, docId: '' }

  // 官方字段只认 d.openid。没有 openid 就不知道是谁的开关，绝不猜测 / 绝不用 content 兜。
  const openid = String((d && (d.openid || d.user_openid)) || '').trim()
  if (!openid) return { ok: false, reason: 'NO_OPENID', action: 'skipped', enabled, docId: '' }

  const scope = await resolveScope(coll, cred, o.scope)
  if (!scope) return { ok: false, reason: 'NO_SCOPE', action: 'skipped', enabled, docId: '' }

  const time = eventTimeOf(d, o.nowMs)
  const docId = docIdOf(scope.botAppId, openid)
  let existing = null
  try { existing = await coll(COLLECTION).findOne({ _id: docId }) } catch (e) { /* 视作无记录 */ }

  // 同一 eventId 的补发（webhook 重推 / WS resume）不再二次改状态。
  // 上游已有按 id 去重，但两条链路共用这个模块，这里再挡一层；只认「同 id 且同事件名」，
  // 同 id 换了事件名属于异常，仍按时间戳正常处理，绝不静默吞掉。
  if (o.eventId) {
    let seenLog = null
    try { seenLog = await coll(EVENT_LOG).findOne({ _id: 'cpe_' + scope.botAppId + '_' + String(o.eventId) }) } catch (e) { /* 无流水 */ }
    if (seenLog && seenLog.applied && seenLog.t === t) {
      return { ok: true, reason: 'DUP_EVENT', action: 'duplicate', enabled: !!(existing && existing.enabled), docId }
    }
  }

  // 平台重推 / WS resume 补发：旧事件不得覆盖新状态（同时间戳允许覆盖，幂等）。
  const existingMs = Number((existing && existing.eventTsMs) || 0)
  if (existingMs > 0 && time.ms > 0 && existingMs > time.ms) {
    await writeEventLog(coll, scope, t, d, o.eventId, time, false, 'STALE_EVENT', o.source)
    if (o.source === 'gateway') await writeGatewayFootprint(coll, scope, t, d, o.eventId)
    return { ok: true, reason: 'STALE_EVENT', action: 'stale', enabled: !!(existing && existing.enabled), docId }
  }

  const patch = {
    botAppId: scope.botAppId, ownerUserId: scope.ownerUserId, openid,
    enabled,
    lastEventType: t,
    eventTs: time.raw, eventTsMs: time.ms, tsSource: time.tsSource,
    lastEventAt: new Date(), updatedAt: new Date(),
    source: 'official_event'
  }
  try {
    const c = coll(COLLECTION)
    if (existing) {
      // 只更新官方状态字段：本地开关（localEnabled）是软件自己的设置，不能被事件冲掉。
      await c.updateOne({ _id: docId }, { $set: patch })
    } else {
      await c.insertOne(Object.assign({ _id: docId, localEnabled: null, localSetAt: null, createdAt: new Date() }, patch))
    }
  } catch (e) {
    return { ok: false, reason: 'DB_ERROR:' + String((e && e.message) || e).slice(0, 120), action: 'skipped', enabled, docId }
  }

  await writeEventLog(coll, scope, t, d, o.eventId, time, true, '', o.source)
  if (o.source === 'gateway') await writeGatewayFootprint(coll, scope, t, d, o.eventId)
  return { ok: true, reason: 'APPLIED', action: 'applied', enabled, docId }
}

function prefViewOf(row) {
  if (!row) return { known: false, enabled: null, localEnabled: null, eventTsMs: 0, lastEventAt: null, lastEventType: '', tsSource: '' }
  return {
    known: typeof row.enabled === 'boolean',
    enabled: typeof row.enabled === 'boolean' ? row.enabled : null,
    localEnabled: typeof row.localEnabled === 'boolean' ? row.localEnabled : null,
    eventTsMs: Number(row.eventTsMs) || 0,
    lastEventAt: row.lastEventAt || null,
    lastEventType: String(row.lastEventType || ''),
    tsSource: String(row.tsSource || '')
  }
}

/**
 * 主动消息能否发（**只在主动消息路径调用**，被动回复别调）。
 * 优先级：官方事件 > 本软件开关 > 官方资料快照。
 * 官方资料快照是 c2c/refresh_profiles 轮询来的旧值；若之后又收到官方事件，
 * 事件比快照新 ⇒ 忽略旧快照，否则用户在 QQ 里重新开启后仍会被旧的 false 一直拦截。
 */
function proactiveDecision(pref, profile) {
  const p = prefViewOf(pref)
  if (p.enabled === false) {
    return {
      allowed: false, reason: 'OFFICIAL_REJECT',
      message: '该用户已在 QQ 机器人资料卡关闭「主动消息」，官方会拒发；只能在其发消息后用 msg_id 被动回复。官方开关需用户本人开启。'
    }
  }
  if (p.localEnabled === false) {
    return {
      allowed: false, reason: 'LOCAL_OFF',
      message: '本软件已关闭对该用户的单聊主动消息。可在「会话信息 → 单聊消息」重新开启；被动回复不受影响。'
    }
  }
  const profFalse = profile && profile.allowProactiveMsg === false
  const profAt = toMs(profile && profile.fetchedAt)
  const eventNewer = p.eventTsMs > 0 && (profAt === 0 || p.eventTsMs >= profAt)
  if (profFalse && !eventNewer) {
    return {
      allowed: false, reason: 'PROFILE_FALSE',
      message: '官方用户资料显示该用户不接受主动推送（allow_proactive_msg=false），官方会拒发主动消息；可用 msg_id 被动回复，或先同步一次官方资料确认。'
    }
  }
  return {
    allowed: true,
    reason: p.enabled === true ? 'OFFICIAL_ACCEPT' : 'UNKNOWN',
    message: p.enabled === true ? '' : '尚未收到该用户的开关事件，按官方规则尝试发送；若被官方拒收会如实报错。'
  }
}

// 一次性读完该用户所需的全部状态（action 层用它做发送前预检）。
async function loadDecisionOf(coll, botAppId, openid) {
  const id = docIdOf(botAppId, openid)
  let pref = null, profile = null
  const readErrors = []
  try { pref = await coll(COLLECTION).findOne({ _id: id }) } catch (e) { readErrors.push('PREF:' + String((e && e.message) || e)) }
  try { profile = await coll('user_profiles').findOne({ botAppId: String(botAppId || ''), openid: String(openid || '') }) } catch (e) { readErrors.push('PROFILE:' + String((e && e.message) || e)) }
  // 读库失败不冒充「已知状态」：放行交给官方裁决，发送结果如实回显，绝不假装成功。
  return { pref, profile, readErrors, decision: proactiveDecision(pref, profile), view: prefViewOf(pref) }
}

async function readPrefMap(coll, botAppId) {
  const map = new Map()
  try {
    const rows = await coll(COLLECTION).find({ botAppId: String(botAppId || '') }).toArray()
    for (const r of rows) map.set(String((r && r.openid) || ''), r)
  } catch (e) { /* 读失败 = 全部未知，界面如实显示，不编造 */ }
  return map
}

// 本软件的本地开关。只写 localEnabled，绝不改官方 enabled —— 改了就等于伪造平台状态。
async function setLocalEnabled(coll, scope, openid, enabled, nowMs) {
  const botAppId = String((scope && scope.botAppId) || '').trim()
  const oid = String(openid || '').trim()
  if (!botAppId || !oid) return { ok: false, reason: 'INVALID_INPUT' }
  const id = docIdOf(botAppId, oid)
  const at = new Date(Number.isFinite(nowMs) ? nowMs : Date.now())
  const patch = { localEnabled: !!enabled, localSetAt: at, updatedAt: at }
  try {
    const c = coll(COLLECTION)
    const existing = await c.findOne({ _id: id })
    if (existing) await c.updateOne({ _id: id }, { $set: patch })
    else {
      await c.insertOne({
        _id: id, botAppId, ownerUserId: String((scope && scope.ownerUserId) || ''), openid: oid,
        enabled: null, eventTs: '', eventTsMs: 0, tsSource: '', lastEventType: '',
        lastEventAt: null, createdAt: at, source: 'local_only',
        localEnabled: !!enabled, localSetAt: at, updatedAt: at
      })
    }
    const row = await c.findOne({ _id: id })
    return { ok: true, reason: 'SAVED', view: prefViewOf(row) }
  } catch (e) {
    return { ok: false, reason: 'DB_ERROR:' + String((e && e.message) || e).slice(0, 120) }
  }
}

async function listEvents(coll, botAppId, openid, limit) {
  const q = { botAppId: String(botAppId || '') }
  if (openid) q.openid = String(openid)
  try {
    const rows = await coll(EVENT_LOG).find(q).toArray()
    rows.sort((a, b) => Number(b.eventTsMs || 0) - Number(a.eventTsMs || 0))
    return rows.slice(0, Math.min(Math.max(Number(limit) || 20, 1), 100))
  } catch (e) { return [] }
}

module.exports = {
  RECEIVE, REJECT, C2C_PREF_EVENTS, GROUP_AND_C2C_INTENT_BIT, COLLECTION, EVENT_LOG,
  isC2cPrefEvent, enabledOfEvent, docIdOf, eventTimeOf, prefViewOf,
  handleC2cMsgPref, proactiveDecision, loadDecisionOf, readPrefMap,
  setLocalEnabled, listEvents, resolveScope
}
