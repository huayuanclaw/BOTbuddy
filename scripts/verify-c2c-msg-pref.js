/**
 * 守卫：单聊消息「接收开启 / 接收关闭」（2026-12-10）
 * ------------------------------------------------------------------
 * 官方真源：
 *   https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/c2c_msg_receive.html
 *   https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/c2c_msg_reject.html
 *   · C2C_MSG_RECEIVE：用户在机器人资料卡开启「主动消息」推送开关
 *   · C2C_MSG_REJECT ：用户关闭；关闭后机器人无法向该用户发送主动消息
 *   · 共用 Intent GROUP_AND_C2C_EVENT (1<<25)
 *   · 事件体只有 timestamp（Unix 秒）+ openid，没有 content / msg_id
 *
 * 本守卫锁定：
 *   ① 两个事件在 **Webhook 与 WS 网关两条链路**都落到同一份用户级状态；
 *   ② 归属按 botAppId 隔离，官方 timestamp 乱序到达不得覆盖较新状态；
 *   ③ 主动消息发送前本地预检拦截，**被动回复绝不拦**；
 *   ④ 本软件开关只写 localEnabled，绝不伪造官方 enabled；未知状态放行不编造；
 *   ⑤ 桌面端有可见的开启/关闭入口与如实说明；
 *   ⑥ 7 处变异必须翻红。
 *
 * 手法：vm 真跑 c2cMsgPref.js / c2c.js / eventBridge.js + fake coll；
 *       全程不联网、不发 QQ、不碰真实用户库。
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const R = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const PREF = R('server/src/c2cMsgPref.js')
const C2C = R('server/src/actions/c2c.js')
const BRIDGE = R('server/src/eventBridge.js')
const GATEWAY = R('server/src/qqGateway.js')
const WEBHOOK = R('server/src/webhook.js')
const SETTINGS = R('server/src/actions/settings.js')
const ACTIONS = R('server/src/actions/index.js')
const CHAT = R('desktop/src/pages/c2c/Chat.page.tsx')
const CSS = R('desktop/src/pages/c2c/chat.css')
const QQCLIENT = R('server/src/qqClient.js')
const INDEX = R('server/src/index.js')

let pass = 0, fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ❌ ' + name + (detail ? '\n       ↳ ' + detail : '')) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

// ── vm 装载（c2cMsgPref 无外部依赖；c2c.js / eventBridge 按需 stub）──
const GLOBALS = () => ({
  console: { log() {}, warn() {} }, Date, Math, JSON, Number, String, Array,
  Object, Map, Set, Promise, RegExp, Boolean, Error, isNaN, parseInt, parseFloat, setTimeout
})
function loadPref(code) {
  const s = Object.assign(GLOBALS(), { module: { exports: {} }, exports: {} })
  s.exports = s.module.exports
  try { vm.runInNewContext(code, s, { timeout: 5000, filename: 'c2cMsgPref.js' }) } catch (e) { return null }
  return s.module.exports
}
function loadC2c(code, prefMod) {
  const calls = []
  const stubQq = {
    sendC2cMessage: async (...a) => { calls.push(['send'].concat(a)); return { ok: true, configured: true, data: { messageId: 'm1' } } },
    sendC2cInput: async () => ({ ok: true, configured: true, data: {} }),
    uploadC2cFile: async () => ({ ok: true, configured: true, data: { fileInfo: 'fi' } }),
    sendC2cRichMedia: async () => ({ ok: true, configured: true, data: {} }),
    sendC2cStream: async () => ({ ok: true, configured: true, data: {} })
  }
  const req = (id) => {
    if (id === '../qqClient') return stubQq
    if (id === '../mediaPreview') return { mediaPreviewOf: () => null }
    if (id === '../c2cMsgPref') return prefMod
    return {}
  }
  const s = Object.assign(GLOBALS(), { module: { exports: {} }, exports: {}, require: req })
  s.exports = s.module.exports
  try { vm.runInNewContext(code, s, { timeout: 5000, filename: 'c2c.js' }) } catch (e) { return null }
  const regAll = s.module.exports && s.module.exports.regAll
  if (typeof regAll !== 'function') return null
  const handlers = {}
  regAll((n, fn) => { handlers[n] = fn })
  handlers.__calls = calls
  return handlers
}
function loadBridge(code, prefMod) {
  const registered = {}
  const wh = { registerHandler: (t, fn) => { registered[t] = fn } }
  const req = (id) => {
    if (id === './webhook') return wh
    if (id === './qqGateway') return { handleIncoming: async () => {}, handleInteractionEvent: async () => {} }
    if (id === './interactionEngine') return { INTERACTION_EVENTS: ['INTERACTION_CREATE'] }
    if (id === './groupRegistry') return { GROUP_LIFECYCLE_EVENTS: [], GROUP_OTHER_EVENTS: [], noteEvent() {}, handleGroupPresence: async () => {} }
    if (id === './c2cMsgPref') return prefMod
    return {}
  }
  const s = Object.assign(GLOBALS(), { module: { exports: {} }, exports: {}, require: req })
  s.exports = s.module.exports
  try { vm.runInNewContext(code, s, { timeout: 5000, filename: 'eventBridge.js' }) } catch (e) { return null }
  const mod = s.module.exports
  if (!mod || typeof mod.install !== 'function') return null
  try { mod.install({}) } catch (e) { return null }
  return { registered, mod }
}

// ── fake coll：按集合分桶，支持 find/findOne/insertOne/updateOne ──
const eq = (d, q) => Object.keys(q || {}).every(k => String(d[k]) === String(q[k]))
function makeDb(seed) {
  const store = {}
  for (const k of Object.keys(seed || {})) store[k] = (seed[k] || []).slice()
  const coll = (name) => {
    const arr = store[name] || (store[name] = [])
    return {
      find: (q) => ({ toArray: async () => arr.filter(d => eq(d, q)).slice() }),
      findOne: async (q) => arr.find(d => eq(d, q)) || null,
      countDocuments: async (q) => arr.filter(d => eq(d, q)).length,
      insertOne: async (d) => { arr.push(Object.assign({}, d)); return { insertedId: d._id } },
      updateOne: async (w, u) => {
        const d = arr.find(x => eq(x, w))
        if (d) { Object.assign(d, (u && u.$set) || {}); return { modifiedCount: 1 } }
        return { modifiedCount: 0 }
      }
    }
  }
  return { coll, store }
}

const BOT = '1903406947'
const BOT2 = '1903406948'
const OWNER = 'u_test'
const OID = 'OID_A_000000000000000000000001'
const CRED = { appId: BOT }
const D = (ts, openid) => ({ timestamp: ts, openid: openid || OID })

// 从 qqClient.js 只切 sendC2cMessage 出来真跑：这一层是所有主动单聊发送的唯一出口，
// 必须验证「拦 / 不拦」的行为本身，而不是只读源码字符串。
function loadSend(code, gateFn, calls) {
  const start = code.indexOf('async function sendC2cMessage(')
  const end = code.indexOf('\n// ── 官方单聊扩展能力', start)
  if (start < 0 || end < 0) return null
  const src = code.slice(start, end)
  const sandbox = {
    safe: async (fn) => ({ ok: true, configured: true, data: await fn() }),
    currentCred: () => ({ appId: BOT }),
    postMessageJson: async (apiPath, body) => { calls.push({ apiPath, body }); return { message_id: 'm1' } },
    bumpMsgSeq: () => 1,
    proactiveGate: gateFn,
    Error, String, Number, Math, Date, Object, console
  }
  try { vm.runInNewContext(src + '\nthis.__send = sendC2cMessage', sandbox, { timeout: 3000 }) }
  catch (e) { return null }
  return { send: sandbox.__send, calls }
}

function mutate(code, from, to, label) {
  if (code.indexOf(from) < 0) throw new Error('变异锚点不存在：' + label)
  return code.replace(from, to)
}

async function main() {
  const M = loadPref(PREF)
  section('A. 官方文档契约（静态）')
  ok('A0 vm 真跑 c2cMsgPref.js 成功', !!M && typeof M.handleC2cMsgPref === 'function')
  ok('A1 两个官方事件名一字不差', !!M && JSON.stringify(M.C2C_PREF_EVENTS) === JSON.stringify(['C2C_MSG_RECEIVE', 'C2C_MSG_REJECT']))
  ok('A2 Intent 位 = GROUP_AND_C2C_EVENT (1<<25)', !!M && M.GROUP_AND_C2C_INTENT_BIT === (1 << 25))
  ok('A3 源码写明官方两篇文档地址', /c2c_msg_receive\.html/.test(PREF) && /c2c_msg_reject\.html/.test(PREF))
  ok('A4 事件体只按官方字段取 openid + timestamp（不读 content / msg_id）',
    /d\.openid \|\| d\.user_openid/.test(PREF) && /d\.timestamp/.test(PREF) && !/content \|\| d\.msg_id/.test(PREF))
  ok('A5 webhook 事件分类表含 c2c_receive / c2c_reject',
    /C2C_MSG_RECEIVE:\s*'c2c_receive'/.test(WEBHOOK) && /C2C_MSG_REJECT:\s*'c2c_reject'/.test(WEBHOOK))
  ok('A6 eventBridge 用常量数组注册两个事件的业务 handler',
    /for \(const t of C2C_PREF_EVENTS\) webhook\.registerHandler\(t, onC2cPref\)/.test(BRIDGE))
  ok('A7 WS 网关在消息判定之前分流开关事件',
    GATEWAY.indexOf('if (c2cMsgPref.isC2cPrefEvent(t))') >= 0 &&
    GATEWAY.indexOf('if (c2cMsgPref.isC2cPrefEvent(t))') < GATEWAY.indexOf('if (!isC2C && !isGroup && !isChannel && !isChannelDm)'))
  ok('A8 网关订阅位含 1<<25', /GROUP_AND_C2C_EVENT:\s*1 << 25/.test(GATEWAY))
  ok('A9 c2c/send 只在 !passive 时做预检', /if \(!passive\) \{\s*\n\s*const gate = await c2cMsgPref\.loadDecisionOf/.test(C2C))
  ok('A10 四个新 action 已注册（get/list/set/events）',
    /reg\('c2c\/msg_pref_get'/.test(C2C) && /reg\('c2c\/msg_pref_list'/.test(C2C) &&
    /reg\('c2c\/msg_pref_set'/.test(C2C) && /reg\('c2c\/msg_pref_events'/.test(C2C))
  ok('A11 四个 action 都不进 PUBLIC 白名单（入口鉴权生效）',
    !/c2c\/msg_pref/.test(ACTIONS.slice(ACTIONS.indexOf('const PUBLIC ='))))
  ok('A12 设置页说明 1<<25 同时承载开关事件',
    /C2C_MSG_RECEIVE \/ REJECT/.test(SETTINGS))
  ok('A13 模块明确「官方开关用户操作、机器人无代改接口」',
    /机器人.*没有.*替用户开启/.test(PREF) || /本软件只如实记录平台推来的状态/.test(PREF))
  ok('A14 统一预检挂在 qqClient 唯一单聊出口（覆盖定时推送/订阅/素材/点歌）',
    /if \(!msgId && proactiveGate\)/.test(QQCLIENT) && /setProactiveGate/.test(QQCLIENT))
  ok('A15 服务启动时注入真库判定（不是空钩子）',
    /qqClient\.setProactiveGate/.test(INDEX) && /c2cMsgPref\.loadDecisionOf/.test(INDEX))

  section('B. vm 真跑事件处理：落库 / 乱序 / 隔离 / fail-closed')
  const db = makeDb({ user_bots: [{ appId: BOT, ownerUserId: OWNER }] })
  const r1 = await M.handleC2cMsgPref(db.coll, CRED, 'C2C_MSG_REJECT', D(1784570599), { eventId: 'e1', source: 'gateway' })
  ok('B1 REJECT 落库且 enabled=false', r1.ok && r1.action === 'applied' && r1.enabled === false, JSON.stringify(r1))
  const doc1 = db.store[M.COLLECTION][0]
  ok('B2 官方 Unix 秒正确换算成毫秒并标 tsSource',
    doc1.eventTsMs === 1784570599000 && doc1.tsSource === 'official_s', JSON.stringify(doc1 && doc1.tsSource))
  ok('B3 归属按 botAppId 落库（含 ownerUserId 审计）',
    doc1._id === M.docIdOf(BOT, OID) && doc1.botAppId === BOT && doc1.ownerUserId === OWNER)
  ok('B4 WS 链路补一条 handled:true 的诊断脚印',
    (db.store.webhook_events || []).length === 1 && db.store.webhook_events[0].handled === true)
  const r2 = await M.handleC2cMsgPref(db.coll, CRED, 'C2C_MSG_RECEIVE', D(1784570500), { eventId: 'e2', source: 'gateway' })
  ok('B5 乱序到达的旧事件不覆盖新状态（判 stale）', r2.action === 'stale' && db.store[M.COLLECTION][0].enabled === false, JSON.stringify(r2))
  ok('B6 旧事件仍留流水且标 STALE_EVENT（不假装没收到）',
    (db.store[M.EVENT_LOG] || []).some(x => x.applied === false && x.applyNote === 'STALE_EVENT'))
  const r3 = await M.handleC2cMsgPref(db.coll, CRED, 'C2C_MSG_RECEIVE', D(1784570617), {
    eventId: 'e3', source: 'webhook', scope: { botAppId: BOT, ownerUserId: OWNER }
  })
  ok('B7 较新的 RECEIVE 正常覆盖为 enabled=true', r3.ok && r3.action === 'applied' && db.store[M.COLLECTION][0].enabled === true)
  const r4 = await M.handleC2cMsgPref(db.coll, CRED, 'C2C_MSG_RECEIVE', D(1784570617), { eventId: 'e3', source: 'webhook' })
  ok('B8 同一事件补发幂等：判 duplicate，状态不动、流水不新增',
    r4.action === 'duplicate' && db.store[M.COLLECTION][0].enabled === true &&
    (db.store[M.EVENT_LOG] || []).filter(x => x._id.indexOf('e3') >= 0).length === 1, JSON.stringify(r4))
  const r5 = await M.handleC2cMsgPref(db.coll, { appId: BOT2 }, 'C2C_MSG_REJECT', D(1784570700), { eventId: 'e4', source: 'gateway' })
  ok('B9 换一台机器人是另一份状态，不串台',
    r5.ok && db.store[M.COLLECTION].length === 2 && db.store[M.COLLECTION][0].enabled === true, JSON.stringify(r5))
  const before = db.store[M.COLLECTION].length
  const bad1 = await M.handleC2cMsgPref(db.coll, CRED, 'C2C_MSG_REJECT', { timestamp: 1 }, {})
  const bad2 = await M.handleC2cMsgPref(db.coll, CRED, 'C2C_MESSAGE_CREATE', D(1), {})
  const bad3 = await M.handleC2cMsgPref(db.coll, {}, 'C2C_MSG_REJECT', D(1), {})
  ok('B10 缺 openid / 非本类事件 / 缺 botAppId 一律不落库（fail-closed）',
    !bad1.ok && bad1.reason === 'NO_OPENID' && !bad2.ok && bad2.reason === 'NOT_PREF_EVENT' &&
    !bad3.ok && bad3.reason === 'NO_SCOPE' && db.store[M.COLLECTION].length === before,
    JSON.stringify([bad1.reason, bad2.reason, bad3.reason]))
  ok('B11 eventTimeOf 兼容毫秒 / 秒 / 缺时间戳（缺时不自造官方时间）',
    M.eventTimeOf({ timestamp: 1784570617000 }).tsSource === 'official_ms' &&
    M.eventTimeOf({ timestamp: 1784570617 }).tsSource === 'official_s' &&
    M.eventTimeOf({}, 123).ms === 123 && M.eventTimeOf({}, 123).tsSource === 'received')

  section('C. 主动消息判定：官方关闭 / 本地关闭 / 旧快照 / 未知')
  const db2 = makeDb({})
  await M.handleC2cMsgPref(db2.coll, CRED, 'C2C_MSG_REJECT', D(1784570599), { scope: { botAppId: BOT, ownerUserId: OWNER } })
  const rejPref = db2.store[M.COLLECTION][0]
  const decReject = M.proactiveDecision(rejPref, { allowProactiveMsg: true, fetchedAt: new Date(1784570599000) })
  ok('C1 官方 REJECT 后拦主动消息，reason=OFFICIAL_REJECT',
    decReject.allowed === false && decReject.reason === 'OFFICIAL_REJECT')
  const setRes = await M.setLocalEnabled(db2.coll, { botAppId: BOT, ownerUserId: OWNER }, OID, false)
  // 本地开关要单独测：官方 REJECT 的优先级更高，拿同一条样本会先命中 OFFICIAL_REJECT。
  const localDb = makeDb({})
  await M.setLocalEnabled(localDb.coll, { botAppId: BOT, ownerUserId: OWNER }, OID, false)
  const decLocal = M.proactiveDecision(localDb.store[M.COLLECTION][0], null)
  ok('C2 本软件本地开关关闭后拦，reason=LOCAL_OFF',
    setRes.ok && decLocal.allowed === false && decLocal.reason === 'LOCAL_OFF', JSON.stringify(decLocal))
  ok('C3 本地开关不篡改官方 enabled', db2.store[M.COLLECTION][0].enabled === false)
  const snap = { allowProactiveMsg: false, fetchedAt: new Date(1784570000000) }
  const decSnap = M.proactiveDecision(null, snap)
  ok('C4 官方资料快照 allow_proactive_msg=false 也拦', decSnap.allowed === false && decSnap.reason === 'PROFILE_FALSE')
  const accDb = makeDb({})
  await M.handleC2cMsgPref(accDb.coll, CRED, 'C2C_MSG_RECEIVE', D(1784570617), { scope: { botAppId: BOT, ownerUserId: OWNER } })
  const decNew = M.proactiveDecision(accDb.store[M.COLLECTION][0], { allowProactiveMsg: false, fetchedAt: new Date(1784570500000) })
  ok('C5 用户重新开启后，较新的事件压过旧快照 false（不再误拦）', decNew.allowed === true, JSON.stringify(decNew))
  const decUnknown = M.proactiveDecision(null, null)
  ok('C6 未收到过事件 = 未知 ⇒ 放行由官方裁决，不编造成「已开启」',
    decUnknown.allowed === true && decUnknown.reason === 'UNKNOWN' && /未收到|尚未收到/.test(decUnknown.message))
  const localOnly = makeDb({})
  const s2 = await M.setLocalEnabled(localOnly.coll, { botAppId: BOT, ownerUserId: OWNER }, 'OID_NEW', true)
  ok('C7 没有官方记录时也能建本地开关，且 enabled 保持 null（不伪造平台状态）',
    s2.ok && localOnly.store[M.COLLECTION][0].enabled === null && localOnly.store[M.COLLECTION][0].localEnabled === true)
  ok('C8 loadDecisionOf 读库失败不冒充已知状态',
    (await M.loadDecisionOf(() => ({ findOne: async () => { throw new Error('db down') } }), BOT, OID)).readErrors.length === 2)

  section('D. vm 真跑 c2c.js：peers 透出 / 发送预检 / 开关 actions')
  const prefMod = M
  const H = loadC2c(C2C, prefMod)
  ok('D0 c2c.js vm 真跑成功', !!H && typeof H['c2c/send'] === 'function')
  const now = Date.now()
  const seed = {
    user_bots: [{ appId: BOT, ownerUserId: OWNER }],
    c2c_history: [{
      _id: 'h1', ownerUserId: OWNER, botAppId: BOT, direction: 'in',
      fromOpenid: OID, nickname: 'Helen', content: '你好', msgType: 'text',
      receiveTime: new Date(now).toISOString(), _createTime: new Date(now), srcMsgId: 'MSG_1'
    }],
    user_profiles: [{ botAppId: BOT, openid: OID, username: '官方名', allowProactiveMsg: true, fetchedAt: new Date(now - 999999) }],
    [M.COLLECTION]: [{
      _id: M.docIdOf(BOT, OID), botAppId: BOT, ownerUserId: OWNER, openid: OID,
      enabled: false, localEnabled: null, eventTsMs: now - 1000, lastEventType: 'C2C_MSG_REJECT',
      lastEventAt: new Date(now - 1000), tsSource: 'official_s'
    }]
  }
  const d1 = makeDb(seed)
  const user = { uid: OWNER, botAppId: BOT }
  const peersRes = await H['c2c/peers']({ user, payload: {}, coll: d1.coll })
  const peer = (peersRes.data && peersRes.data.list && peersRes.data.list[0]) || {}
  ok('D1 c2c/peers 真的透出 msgPref / canProactive',
    peer.msgPref && peer.msgPref.enabled === false && peer.canProactive === false && peer.proactiveReason === 'OFFICIAL_REJECT',
    JSON.stringify(peer.msgPref))
  const beforeCalls = H.__calls.length
  const sendActive = await H['c2c/send']({ user, payload: { targetOpenid: OID, content: '主动消息' }, coll: d1.coll })
  ok('D2 主动消息在发送前被本地预检拦下（403 + 官方原因）',
    sendActive.ok === false && sendActive.code === 403 && sendActive.data.reason === 'OFFICIAL_REJECT' &&
    /QQ 机器人资料卡/.test(sendActive.message), JSON.stringify(sendActive))
  ok('D3 被拦时真没调 QQ 发送接口', H.__calls.length === beforeCalls)
  const sendPassive = await H['c2c/send']({
    user, payload: { targetOpenid: OID, content: '被动回复', replyToMsgId: 'MSG_1' }, coll: d1.coll
  })
  ok('D4 带有效 msg_id 的被动回复不被拦（官方允许）',
    sendPassive.ok === true && H.__calls.length === beforeCalls + 1, JSON.stringify(sendPassive).slice(0, 200))
  const setRes2 = await H['c2c/msg_pref_set']({ user, payload: { openid: OID, enabled: false }, coll: d1.coll })
  ok('D5 c2c/msg_pref_set 真保存本软件开关', setRes2.ok === true && setRes2.data.view.localEnabled === false)
  const getRes = await H['c2c/msg_pref_get']({ user, payload: { openid: OID }, coll: d1.coll })
  ok('D6 c2c/msg_pref_get 同时回官方状态与本软件开关，且如实说明边界',
    getRes.ok && getRes.data.official === false && getRes.data.localEnabled === false &&
    /本软件无法代改/.test(getRes.data.tip), JSON.stringify(getRes.data && getRes.data.tip))
  ok('D7 本地开关没有把官方 enabled 冲掉', d1.store[M.COLLECTION][0].enabled === false)
  const listRes = await H['c2c/msg_pref_list']({ user, payload: {}, coll: d1.coll })
  ok('D8 c2c/msg_pref_list 统计口径正确',
    listRes.ok && listRes.data.stats.total === 1 && listRes.data.stats.officialOff === 1 && listRes.data.stats.localOff === 1,
    JSON.stringify(listRes.data && listRes.data.stats))
  const evRes = await H['c2c/msg_pref_events']({ user, payload: { openid: OID }, coll: d1.coll })
  ok('D9 c2c/msg_pref_events 返回真流水或空数组（不编造）', evRes.ok && Array.isArray(evRes.data.list))
  const badSet = await H['c2c/msg_pref_set']({ user, payload: { openid: OID, enabled: 'false' }, coll: d1.coll })
  ok('D10 enabled 非布尔一律拒绝', badSet.ok === false && badSet.code === 400)
  const noUser = await H['c2c/msg_pref_get']({ user: {}, payload: { openid: OID }, coll: d1.coll })
  ok('D11 未登录被挡（新 action 自带 guard）', noUser.ok === false && noUser.code === 401)

  section('E. 前端：可见入口与诚实文案')
  ok('E1 会话信息抽屉有「单聊消息（主动推送）」区块', /单聊消息（主动推送）/.test(CHAT))
  ok('E2 官方开关三态显示（已开启 / 已关闭 / 尚未收到事件）',
    /已开启' : msgOfficial === false \? '已关闭' : '尚未收到事件'/.test(CHAT))
  ok('E3 有开启/关闭按钮并真绑 onToggleMsgPref',
    /onClick=\{ctx\.onToggleMsgPref\}/.test(CHAT) && /开启单聊消息' : '关闭单聊消息'/.test(CHAT))
  ok('E4 按钮调 c2c/msg_pref_set 且保存后回读 msg_pref_get',
    /callAuto\('c2c\/msg_pref_set'/.test(CHAT) && /call\('c2c\/msg_pref_get'/.test(CHAT))
  ok('E5 官方已关闭时明确写「本软件无法代开」',
    /本软件无法代开/.test(CHAT))
  ok('E6 说明被动回复不受影响', /被动回复不受影响/.test(CHAT))
  ok('E7 会话头部在不可发时如实标「主动消息不可发」', /主动消息不可发/.test(CHAT))
  ok('E8 抽屉打开时真拉事件流水', /call\('c2c\/msg_pref_events'/.test(CHAT))
  ok('E9 CSS 显式写前景色（暗色主题不出现白底白字）', /\.qq-info \.qq-info-tip \{[\s\S]*?color: var\(--text-2\)/.test(CSS))

  section('F. 变异翻红（改动必须被守卫抓住）')
  // F1 乱序判断反向
  const m1 = mutate(PREF, 'existingMs > 0 && time.ms > 0 && existingMs > time.ms',
    'existingMs > 0 && time.ms > 0 && existingMs < time.ms', 'F1 乱序判断反向')
  const M1 = loadPref(m1)
  const dbF1 = makeDb({})
  await M1.handleC2cMsgPref(dbF1.coll, CRED, 'C2C_MSG_REJECT', D(2000000000), { scope: { botAppId: BOT, ownerUserId: OWNER } })
  await M1.handleC2cMsgPref(dbF1.coll, CRED, 'C2C_MSG_RECEIVE', D(1000000000), { scope: { botAppId: BOT, ownerUserId: OWNER } })
  const dbF1ok = makeDb({})
  await M.handleC2cMsgPref(dbF1ok.coll, CRED, 'C2C_MSG_REJECT', D(2000000000), { scope: { botAppId: BOT, ownerUserId: OWNER } })
  await M.handleC2cMsgPref(dbF1ok.coll, CRED, 'C2C_MSG_RECEIVE', D(1000000000), { scope: { botAppId: BOT, ownerUserId: OWNER } })
  ok('F1 乱序保护被删 ⇒ 旧事件错误覆盖新状态（B5 翻红）',
    dbF1ok.store[M.COLLECTION][0].enabled === false && dbF1.store[M1.COLLECTION][0].enabled === true)

  // F2 官方关闭不再拦
  const m2 = mutate(PREF, 'if (p.enabled === false) {', 'if (p.enabled === true) {', 'F2 官方关闭不拦')
  const M2 = loadPref(m2)
  // 用干净样本：rejPref 在 C 段被 setLocalEnabled 改过，会先命中 LOCAL_OFF 而掩盖变异。
  const f2pref = { enabled: false, localEnabled: null, eventTsMs: 0 }
  ok('F2 官方 REJECT 判定被反转 ⇒ C1 翻红',
    M.proactiveDecision(f2pref, null).allowed === false && M2.proactiveDecision(f2pref, null).allowed === true)

  // F3 本地开关伪造官方状态
  const m3 = mutate(PREF, "enabled: null, eventTs: '', eventTsMs: 0", "enabled: !!enabled, eventTs: '', eventTsMs: 0", 'F3 伪造官方状态')
  const M3 = loadPref(m3)
  const dbF3 = makeDb({})
  await M3.setLocalEnabled(dbF3.coll, { botAppId: BOT, ownerUserId: OWNER }, 'OID_X', true)
  const dbF3ok = makeDb({})
  await M.setLocalEnabled(dbF3ok.coll, { botAppId: BOT, ownerUserId: OWNER }, 'OID_X', true)
  ok('F3 本地开关写进官方 enabled ⇒ C7 翻红',
    dbF3ok.store[M.COLLECTION][0].enabled === null && dbF3.store[M3.COLLECTION][0].enabled === true)

  // F4 发送预检被摘掉
  const m4 = mutate(C2C, 'if (!passive) {\n      const gate', 'if (false) {\n      const gate', 'F4 摘掉发送预检')
  const H4 = loadC2c(m4, M)
  const d4 = makeDb(seed)
  const send4 = await H4['c2c/send']({ user, payload: { targetOpenid: OID, content: '主动消息' }, coll: d4.coll })
  ok('F4 发送前预检被删 ⇒ D2 翻红（明知被拒还照发）', send4.ok === true)

  // F5 eventBridge 不注册
  const m5 = mutate(BRIDGE, 'for (const t of C2C_PREF_EVENTS) webhook.registerHandler(t, onC2cPref)',
    '/* 变异：未注册单聊开关事件 */', 'F5 摘掉 webhook 注册')
  const B5 = loadBridge(m5, M)
  const Bok = loadBridge(BRIDGE, M)
  ok('F5 webhook 侧注册被删 ⇒ 两个事件没有 handler（A6/B 链路翻红）',
    !!Bok && !!Bok.registered['C2C_MSG_RECEIVE'] && !!Bok.registered['C2C_MSG_REJECT'] &&
    !!B5 && !B5.registered['C2C_MSG_RECEIVE'] && !B5.registered['C2C_MSG_REJECT'])
  ok('F5b install 汇总如实给出 2 类单聊开关事件', !!Bok && Bok.mod.install({}).c2cPrefEvents === 2)

  // F6 网关前置分支被删
  const m6 = mutate(GATEWAY, "if (c2cMsgPref.isC2cPrefEvent(t)) {", "if (false && c2cMsgPref.isC2cPrefEvent(t)) {", 'F6 摘掉 WS 分支')
  ok('F6 WS 侧分流被摘 ⇒ A7 静态判据翻红',
    GATEWAY.indexOf('if (c2cMsgPref.isC2cPrefEvent(t))') >= 0 && m6.indexOf('if (c2cMsgPref.isC2cPrefEvent(t))') < 0)

  // F7 前端按钮被删
  const m7 = mutate(CHAT, 'onClick={ctx.onToggleMsgPref}', 'onClick={ctx.toggleInfo}', 'F7 摘掉界面开关')
  ok('F7 界面开关按钮被摘 ⇒ E3 翻红',
    /onClick=\{ctx\.onToggleMsgPref\}/.test(CHAT) && !/onClick=\{ctx\.onToggleMsgPref\}/.test(m7))

  section('G. qqClient 唯一出口真跑：主动拦 / 被动不拦 / 读库失败放行')
  const gCalls = []
  const gateBlock = async (arg) => { gCalls.push(arg); return { allowed: false, reason: 'OFFICIAL_REJECT', message: '该用户已关闭主动消息' } }
  const callsA = []
  const SA = loadSend(QQCLIENT, gateBlock, callsA)
  let threw = ''
  try { await SA.send(OID, '主动消息', 'text', null, undefined) } catch (e) { threw = String(e && e.message) }
  ok('G0 sendC2cMessage 切片 vm 真跑成功', !!SA && typeof SA.send === 'function')
  ok('G1 无 msg_id 的主动消息在出口被拦，且真没发 HTTP',
    /已关闭主动消息/.test(threw) && callsA.length === 0, threw)
  ok('G2 gate 拿到的 botAppId 来自凭据上下文（归属隔离前提）',
    gCalls.length === 1 && gCalls[0].botAppId === BOT && gCalls[0].openid === OID, JSON.stringify(gCalls))
  const callsB = []
  const SB = loadSend(QQCLIENT, gateBlock, callsB)
  const passiveRes = await SB.send(OID, '被动回复', 'text', null, 'MSG_1')
  ok('G3 带 msg_id 的被动回复完全不拦（gate 不调用，真发送）',
    passiveRes.ok === true && callsB.length === 1 && gCalls.length === 1, JSON.stringify(passiveRes))
  const callsC = []
  const SC = loadSend(QQCLIENT, async () => { throw new Error('db down') }, callsC)
  const failOpen = await SC.send(OID, '主动消息', 'text', null, undefined)
  ok('G4 读状态失败一律放行交给官方裁决（不冒充已知状态、不卡死功能）',
    failOpen.ok === true && callsC.length === 1)
  const callsD = []
  const SD = loadSend(QQCLIENT, async () => ({ allowed: true, reason: 'UNKNOWN' }), callsD)
  ok('G5 未知状态放行', (await SD.send(OID, 'x', 'text', null, undefined)).ok === true && callsD.length === 1)

  // F8 / F9：统一出口这层也必须被变异抓住
  const m8 = mutate(QQCLIENT, 'if (!msgId && proactiveGate) {',
    'if (false && !msgId && proactiveGate) {', 'F8 摘掉统一预检')
  const callsF8 = []
  const SF8 = loadSend(m8, gateBlock, callsF8)
  await SF8.send(OID, '主动消息', 'text', null, undefined)
  ok('F8 统一出口预检被摘 ⇒ G1 翻红（明知被拒还发 HTTP）', callsF8.length === 1)
  const m9 = mutate(INDEX, 'c2cMsgPref.loadDecisionOf((n) => db.collection(n), botAppId, openid)',
    'c2cMsgPref.proactiveDecision(null, null)', 'F9 启动注入不再读真库')
  ok('F9 启动注入被换成不读真库的空判定 ⇒ A15 静态判据翻红',
    /c2cMsgPref\.loadDecisionOf/.test(INDEX) && !/c2cMsgPref\.loadDecisionOf/.test(m9))

  console.log('\n================ 结果：' + pass + ' 通过 / ' + fail + ' 失败 ================')
  if (fail) process.exit(1)
}

main().catch(e => { console.error('守卫异常：' + (e && e.stack || e)); process.exit(1) })
