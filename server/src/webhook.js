// QQ 机器人 Webhook 处理：验签 → 回调地址验证应答 → 事件去重落库 → 分发。
//
// 为什么单独一个文件、而不是塞在 index.js 里：
//   验签这种「错了就静默出错」的逻辑必须能被脚本直接调用来测（见 desktop/scripts/smoke-webhook.js），
//   挂在 express 路由里就只能起服务打 HTTP，测试成本高、也测不到分支。
//
// 🚨 三条不许妥协的：
//   1. 没配 QQ_BOT_SECRET 时**不许**放行。宁可 503 让平台报错，也不能「反正没配就跳过验签」——
//      那等于把回调接口变成任何人都能往里灌事件的公开入口。
//   2. 验签用原始字节（req.rawBody），不是 JSON.stringify(req.body)。
//   3. 事件按 id 去重：平台会重推。内存库 insertOne 是 Map.set，重复 _id 不报错，
//      所以必须「先查再插」，否则同一个事件会被重复处理。
const qqSign = require('./qqSign')

// 事件类型 → 归一化后的分类。
// P8 起由 eventBridge.install() 在进程启动时注册业务 handler（消息 → 统一回复链、
// 交互 → 按钮点击引擎）；没注册到的事件仍只分类落库，handled:false 如实标出，
// 绝不能写成「已处理」——这是本项目一贯的反假绿要求。
const EVENT_KINDS = {
  GROUP_AT_MESSAGE_CREATE: 'group_at',
  // QQ 实际也会以这个名字下发群 @ 消息（main.py / 小程序 message_parse.js 均已兼容）。
  // 不登记 ⇒ kind=unknown、业务 handler 不注册 ⇒ 群里 @ 机器人整批「已读不回」。
  GROUP_MESSAGE_CREATE: 'group_at',
  GROUP_ADD_ROBOT: 'group_add',
  GROUP_DEL_ROBOT: 'group_del',
  GROUP_MEMBER_ADD: 'group_member_add',
  GROUP_MEMBER_REMOVE: 'group_member_remove',
  GROUP_MSG_REJECT: 'group_reject',
  GROUP_MSG_RECEIVE: 'group_receive',
  C2C_MESSAGE_CREATE: 'c2c_at',
  // 🚨 频道私信（DIRECT_MESSAGE_CREATE，intents 1<<12）此前不在表里 ⇒ 平台走 HTTP 回调时
  //    只落 webhook_events、handled:false，AI 自动回复链（eventBridge.onMessage）永远接不到。
  //    与 WS 网关同口径接进 handleIncoming，由它按 /dms/{guild_id}/messages 发被动回复。
  DIRECT_MESSAGE_CREATE: 'dm',
  FRIEND_ADD: 'friend_add',
  FRIEND_DEL: 'friend_del',
  C2C_MSG_REJECT: 'c2c_reject',
  C2C_MSG_RECEIVE: 'c2c_receive',
  // P8：QQ 内联键盘 / 按钮点击事件（官方 INTERACTION_CREATE + 容错别名）。
  // 之前这几类不在表里 ⇒ kind 为空、也没有业务 handler ⇒ 点按钮「没反应」。
  INTERACTION_CREATE: 'interaction',
  C2C_INTERACTION_CREATE: 'interaction',
  GROUP_INTERACTION_CREATE: 'interaction',
  BUTTON_CLICK: 'interaction',
  MESSAGE_BUTTON_CLICK: 'interaction'
}

// 预留：业务侧可注册处理器（比如把群@消息接到关键词引擎）
const handlers = {}
function registerHandler(t, fn) { handlers[t] = fn }

function result(status, body, extra) {
  return { status: status, body: body, extra: extra || {} }
}

/**
 * @param {object} db    db 模块（用 db.collection(name)）
 * @param {object} req   { headers, rawBody, body }
 * @returns {{status:number, body:object, extra:object}}
 */
async function handleWebhook(db, req) {
  const headers = req.headers || {}
  const rawBody = req.rawBody
  const body = req.body || {}

  const sig = headers['x-signature-ed25519']
  const ts = headers['x-signature-timestamp']

  // ── 0. 定位是哪台机器人的回调，取它自己的 App Secret ──
  //    QQ 每台机器人一份 Secret，而 .env 只能存一份。库里（user_bots）才是权威来源。
  //    官方回调请求头带 X-Bot-Appid（见 event-emit.html 的回调示例），定位顺序：
  //    query/参数 appId → X-Bot-Appid 头（官方）→ X-Union-Appid 头（旧）→ body.d.appid
  const appIdHint = String(
    (req && req.appId) || headers['x-bot-appid'] || headers['x-union-appid'] || (body.d && body.d.appid) || ''
  ).trim()

  let botRow = null
  let secretStr = ''
  if (appIdHint) {
    try {
      // 有 appId 就必须命中它自己的记录：命中不了不许拿 .env 的 secret 去凑
      botRow = await db.collection('user_bots').findOne({ appId: appIdHint })
      if (botRow && botRow.appSecret) secretStr = String(botRow.appSecret).trim()
    } catch (e) {
      console.warn('[webhook] 查询机器人凭据失败：' + ((e && e.message) || e))
    }
    if (!botRow) {
      return result(404, {
        ok: false, code: 404,
        message: '回调地址里的 appId=' + appIdHint + ' 没有任何绑定记录，已拒绝'
      }, { reason: 'unknown-appid', detail: appIdHint })
    }
  } else {
    secretStr = String(process.env.QQ_BOT_SECRET || '').trim()
  }

  // ── 1. 凭据缺失：如实拒绝（绝不跳过验签）──
  if (!secretStr) {
    return result(503, {
      ok: false, code: 503,
      message: appIdHint
        ? ('机器人 ' + appIdHint + ' 没有 App Secret，无法验签，已拒绝该回调。请在设置页重新填写该机器人的 App Secret。')
        : '未配置 QQ_BOT_SECRET（也没有 appId 参数定位机器人），无法验签，已拒绝该回调。'
    }, { reason: 'not-configured' })
  }

  // ── 2. 防重放 ──
  const skew = qqSign.skewOk(ts, 300)
  if (!skew.ok) {
    return result(401, { ok: false, code: 401, message: '时间戳校验失败：' + skew.reason },
      { reason: 'skew', detail: skew.reason })
  }

  // ── 3. 验签（原始字节 + 该机器人自己的 secret）──
  const v = qqSign.verify(ts, rawBody, sig, secretStr)
  if (!v.ok) {
    return result(401, { ok: false, code: 401, message: '签名校验失败：' + v.reason },
      { reason: 'bad-signature', detail: v.reason })
  }

  // ── 4. 回调地址验证（op=13）：应答要用 d.event_ts + d.plain_token 签名 ──
  if (Number(body.op) === 13) {
    const d = body.d || {}
    const plain = String(d.plain_token || '')
    const eventTs = String(d.event_ts || '')
    if (!plain) {
      return result(400, { ok: false, code: 400, message: 'op=13 缺少 d.plain_token' }, { reason: 'bad-callback-verify' })
    }
    const signature = qqSign.sign(eventTs + plain, secretStr)
    // 注意：平台要求应答体**只有**这两个字段，多塞字段可能被视为验签失败
    return result(200, { plain_token: plain, signature: signature }, { reason: 'callback-verify-ok', appId: appIdHint })
  }

  // ── 4. 普通事件：去重落库 + 分发 ──
  const t = String(body.t || '')
  const eventId = String(body.id || '') || ('t:' + t + ':' + (body.s || 0) + ':' + (ts || ''))
  const kind = EVENT_KINDS[t] || 'unknown'

  const coll = db.collection('webhook_events')
  const dup = await coll.findOne({ _id: eventId })
  if (dup) {
    // 平台重推：直接回 op=12 ACK，不重复处理
    return result(200, { op: 12 }, { reason: 'dedup' })
  }

  const row = {
    _id: eventId,
    t: t,
    kind: kind,
    op: body.op,
    seq: body.s || 0,
    // 归属按「哪台机器人的回调」落库：多机器人共用一个 URL 时，不写入就会串台
    appId: appIdHint,
    botAppId: appIdHint,
    ownerUserId: botRow ? (botRow.ownerUserId || '') : '',
    d: body.d || null,
    receivedAt: new Date(),
    handled: false,
    handleNote: ''
  }

  // 有注册处理器才叫 handled:true —— 没接就是没接，不许写成已处理
  if (handlers[t]) {
    try {
      await handlers[t](row, db)
      row.handled = true
      row.handleNote = '已由注册处理器处理'
    } catch (e) {
      row.handleNote = '处理器异常：' + ((e && e.message) || e)
    }
  } else {
    row.handleNote = '业务分发未接入：仅收下并分类，未做自动回复/命令执行'
  }

  await coll.insertOne(row) // 上面已查过 _id，这里不会覆盖既有事件

  // 官方 Opcode 表：op=12 HTTP Callback ACK —— webhook 模式收到事件后应回这个包，
  // 代表「机器人收到了平台推送的数据」。（此前回的是自定义 {ok:true}，平台虽未硬性拒绝，
  // 但不符合官方规范。）
  return result(200, { op: 12 }, { reason: 'event-stored', kind: kind, handled: row.handled })
}

module.exports = { handleWebhook, registerHandler, EVENT_KINDS }
