// 统一事件桥：把 Webhook 收到的事件接到与 WebSocket 网关**同一套**业务处理器。
//
// 之前两条链路是断的：webhook.js 的 registerHandler 定义了却无人注册，所有事件只落库
// handled:false；只有 qqGateway 有自动回复。结果是「平台配了回调地址，但发消息没反应」。
// 这里在进程启动时一次性注册，两条链路共用 handleIncoming / handleInteractionEvent，
// 保证文案、按钮、群工具、AI 兜底在 webhook 与 WS 下行为完全一致。
const webhook = require('./webhook')
const gateway = require('./qqGateway')
const engine = require('./interactionEngine')
const groups = require('./groupRegistry')
// 官方「单聊消息接收开启 / 关闭」回调（c2c_msg_receive.html / c2c_msg_reject.html）。
// 这两类事件 d 里没有 content，接进回复链会产生空回复，必须走独立的状态处理器。
const c2cMsgPref = require('./c2cMsgPref')

// 消息类：桥接网关 handleIncoming 真正认识的事件。
// 🚨 群 @ 消息 QQ 有两个事件名（GROUP_AT_MESSAGE_CREATE / GROUP_MESSAGE_CREATE）：
//    只登记前者会让后者整批静默丢弃，表现为「群里 @ 机器人没反应」。
// GROUP_MSG_RECEIVE / C2C_MSG_RECEIVE 是「平台通知用户收/拒消息」的回调，
// 不带 content，接进回复链只会产生空回复或误判。
// 2026-12-10 起 C2C_MSG_RECEIVE / C2C_MSG_REJECT 由 onC2cPref 单独处理（写用户级开关状态），
// 群侧 GROUP_MSG_* 仍只做群登记，保持只落库。
// DIRECT_MESSAGE_CREATE（频道私信）此前只被 WS 网关接住；平台配了 HTTP 回调时这里不注册，
// 事件只落库 handled:false ⇒ 频道私信里说话机器人一声不响。与 WS 共用同一条 handleIncoming。
const MESSAGE_EVENTS = ['C2C_MESSAGE_CREATE', 'GROUP_AT_MESSAGE_CREATE', 'GROUP_MESSAGE_CREATE', 'DIRECT_MESSAGE_CREATE']
const C2C_PREF_EVENTS = c2cMsgPref.C2C_PREF_EVENTS

// 群生命周期事件：不带正文，但足以证明机器人在该群 ⇒ 登记进 known_groups。
// 官方没有「机器人所在群列表」接口，只能靠这些事件 + 群消息把群学出来。
const GROUP_PRESENCE_EVENTS = groups.GROUP_LIFECYCLE_EVENTS.concat(groups.GROUP_OTHER_EVENTS)

let installed = false

// 回调事件是按 appId 定位机器人的（webhook 已验签并落 row.appId）。
// 这里必须查出该机器人自己的 secret，再用 withBotCredential 发被动回复，
// 绝不回退到 env 里的系统机器人 —— 否则多机器人会串台。
async function credFor(db, appId) {
  const id = String(appId || '').trim()
  if (!id) return null
  try {
    const row = await db.collection('user_bots').findOne({ appId: id })
    if (!row || !row.appSecret) return null
    return {
      appId: id, secret: String(row.appSecret),
      environment: row.environment || 'production', source: 'bot'
    }
  } catch (e) { return null }
}

async function onMessage(row, db) {
  const cred = await credFor(db, row.appId || row.botAppId)
  if (!cred) throw new Error('找不到该回调所属机器人的 AppSecret，拒绝以系统凭据代发')
  await gateway.handleIncoming(db, cred, row.t, row.d || {})
}

// 群入群/退群/成员变动：只登记群，不走回复链（没有正文，回什么都不对）。
// scope 用 webhook 已验签后落库的归属，不再二次查库；缺归属交给 resolveScope 兜底。
async function onGroupPresence(row, db) {
  groups.noteEvent(row.t, row.d || {})
  const scope = (row.ownerUserId && row.botAppId)
    ? { ownerUserId: String(row.ownerUserId), botAppId: String(row.botAppId) }
    : null
  const cred = { appId: String(row.appId || row.botAppId || '') }
  await groups.handleGroupPresence(db, cred, row.t, row.d || {}, scope)
}

async function onInteraction(row, db) {
  const cred = await credFor(db, row.appId || row.botAppId)
  if (!cred) throw new Error('找不到该回调所属机器人的 AppSecret，拒绝处理按钮点击')
  await gateway.handleInteractionEvent(db, cred, row.t, row.d || {})
}

// 单聊消息接收开关：webhook 已验签并把归属落在 row 上，这里不再二次查归属。
// 失败必须抛出去 ⇒ webhook 会记 handleNote 且保持 handled:false，绝不假绿。
async function onC2cPref(row, db) {
  const coll = (n) => db.collection(n)
  const r = await c2cMsgPref.handleC2cMsgPref(coll, { appId: row.appId || row.botAppId }, row.t, row.d || {}, {
    scope: { ownerUserId: String(row.ownerUserId || ''), botAppId: String(row.botAppId || row.appId || '') },
    eventId: String(row._id || ''), source: 'webhook'
  })
  if (!r.ok) throw new Error('单聊消息开关事件未落库：' + r.reason)
}

function install(db) {
  const summary = {
    installed: true,
    messageEvents: MESSAGE_EVENTS.length,
    interactionEvents: engine.INTERACTION_EVENTS.length,
    groupPresenceEvents: GROUP_PRESENCE_EVENTS.length,
    c2cPrefEvents: C2C_PREF_EVENTS.length
  }
  if (installed) return summary
  for (const t of MESSAGE_EVENTS) webhook.registerHandler(t, onMessage)
  for (const t of engine.INTERACTION_EVENTS) webhook.registerHandler(t, onInteraction)
  for (const t of GROUP_PRESENCE_EVENTS) webhook.registerHandler(t, onGroupPresence)
  // C2C_MSG_RECEIVE / C2C_MSG_REJECT：官方 1<<25，事件体只有 openid + timestamp。
  // 不注册时这两类事件只落 webhook_events、handled:false，界面永远看不到用户开关状态。
  for (const t of C2C_PREF_EVENTS) webhook.registerHandler(t, onC2cPref)
  installed = true
  console.log('[event-bridge] webhook 业务分发已接通：消息 ' + MESSAGE_EVENTS.length + ' 类 / 交互 ' + engine.INTERACTION_EVENTS.length + ' 类 / 群登记 ' + GROUP_PRESENCE_EVENTS.length + ' 类 / 单聊开关 ' + C2C_PREF_EVENTS.length + ' 类')
  return summary
}

module.exports = { install, MESSAGE_EVENTS, GROUP_PRESENCE_EVENTS, C2C_PREF_EVENTS, onMessage, onInteraction, onGroupPresence, onC2cPref, isInstalled: () => installed }
