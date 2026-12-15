// 定时 / 自动推送的「本地留档」统一入口（2026-12-11）
//
// 🚨 真实故障（用户截图对照）：QQ 端能看到定时推送的卡片（音乐 / 早报 / 订阅），
//    但桌面版 BOTbuddy 单聊和群聊里一条都没有。根因不是发送失败，而是
//    「只发不写」—— 桌面「消息」页唯一数据源就是本地 group_messages / c2c_history，
//    官方没有「拉取历史消息」接口，QQ 里收到的消息不会自动出现在桌面库里。
//
// 手动发送路径（c2c/send、media/send_card）早就在发送成功后 recordCardOut 落库，
// 所以手动发的都看得到；而定时侧各域（tasks / songPush / daily / keyword / subscribe）
// 只调 qq.send* 就结束了，从没写过本地库 —— 这就是「QQ 有、桌面没有」的根因。
//
// 本模块把落库口径收口成一处，与 media.js 的 recordCardOut / recordRichOut 完全同构：
//   · 群   → group_messages：botAppId + groupOpenid + direction:'out'
//   · 单聊 → c2c_history：ownerUserId + botAppId + targetOpenid（双键必须与桌面查询一致）
//   · 正文用「真正下发的那一份」（群 markdown 原文 / 单聊 c2cMarkdown），keyboard 原样留档，
//     桌面端据此用同一套 QqMarkdown 渲染出与 QQ 里同一条、同一种样子的气泡 + 按钮。
//
// 铁律：
//   ① 调用方**必须**先确认发送成功（ok3 / good 判定）再调用；MOCK / 缺凭据 / 失败一律不写，
//      否则桌面会出现一条「发出去了其实没发」的假消息。
//   ② 归属：优先用调用方给的 ownerUserId（记录自带）；QQ 自助订阅没有 ownerUserId 时，
//      按 botAppId 反查 user_bots 得到 owner。查不到就留空 —— 不编造归属。
//   ③ 落库失败不影响「已经真发出去」这个事实（吞异常，绝不回滚发送结果）。

function str(v) { return String(v == null ? '' : v).trim() }

/**
 * 反查机器人归属（仅当调用方没有显式 ownerUserId 时用）。
 * user_bots 里一行同时有 appId / botAppId / ownerUserId（见 botCredential.findCredential）。
 */
async function ownerOf(coll, botAppId) {
  const id = str(botAppId)
  if (!id || typeof coll !== 'function') return ''
  try {
    const row = (await coll('user_bots').findOne({ appId: id })) ||
      (await coll('user_bots').findOne({ botAppId: id }))
    return str(row && row.ownerUserId)
  } catch (e) { return '' }
}

/**
 * 一条定时推送成功后留档。
 * o: {
 *   coll, botAppId, ownerUserId?,      // ownerUserId 缺省时按 botAppId 反查
 *   targetType:'group'|'c2c', targetId,
 *   body,                              // 真正下发的正文（群 markdown / 单聊 c2cMarkdown / 纯文本）
 *   keyboard?, msgId?, url?,           // 官方键盘结构、message_id、卡片主链接
 *   mode?:'card'|'no-cover'|'text',
 *   mediaPreview?, imageUrl?,          // 真富媒体留档（可选）
 *   msgType?:'markdown'|'text'|'media' // 默认按 mode 推：text→text，其余→markdown
 * }
 */
async function recordPushOut(o) {
  const x = o || {}
  const coll = x.coll
  if (typeof coll !== 'function') return { ok: false, err: '无 coll' }
  const botAppId = str(x.botAppId)
  const targetType = str(x.targetType) === 'c2c' ? 'c2c' : 'group'
  const targetId = str(x.targetId)
  if (!botAppId || !targetId) return { ok: false, err: '缺 botAppId / targetId' }
  const now = new Date()
  const mode = str(x.mode) || 'card'
  const msgType = str(x.msgType) || (mode === 'text' ? 'text' : 'markdown')
  const body = String(x.body == null ? '' : x.body)
  const msgId = str(x.msgId)
  const keyboard = x.keyboard || null
  const isCard = mode !== 'text' && msgType === 'markdown'
  try {
    if (targetType === 'group') {
      const doc = {
        botAppId, appId: botAppId,
        direction: 'out', msgId: msgId, replyTo: '',
        groupOpenid: targetId,
        content: body, cleanContent: body,
        ok: true, error: '',
        keyboard, msgType,
        createdAt: now,
      }
      if (isCard) { doc.card = true; doc.cardUrl = str(x.url) }
      if (x.mediaPreview) { doc.mediaPreview = x.mediaPreview; doc.rich = true }
      await coll('group_messages').insertOne(doc)
      return { ok: true }
    }
    // 单聊：归属双键与 c2c/history 查询 { ownerUserId: user.uid, botAppId } 严格一致
    let owner = str(x.ownerUserId)
    if (!owner) owner = await ownerOf(coll, botAppId)
    const id = 'h_' + now.getTime().toString(36) + '_' + Math.random().toString(36).slice(2, 5)
    const doc = {
      _id: id, id,
      ownerUserId: owner, botAppId,
      direction: 'out', targetOpenid: targetId, nickname: '',
      msgType, content: body, keyboard,
      sendTime: now.toISOString(), _createTime: now,
      status: 'sent', messageId: msgId,
      recallableUntil: new Date(now.getTime() + 120000),
    }
    if (isCard) { doc.card = true; doc.cardUrl = str(x.url) }
    if (x.mediaPreview) {
      doc.mediaPreview = x.mediaPreview
      doc.imageUrl = str(x.imageUrl) || str(x.mediaPreview.imageUrl)
      doc.rich = true
    }
    await coll('c2c_history').insertOne(doc)
    return { ok: true }
  } catch (e) {
    // 已真发出去的事实不因留档失败而回滚
    return { ok: false, err: String((e && e.message) || e) }
  }
}

module.exports = { recordPushOut, ownerOf }
