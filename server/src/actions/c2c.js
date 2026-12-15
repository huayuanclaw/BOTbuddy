// c2c/* actions：单聊页核心切片（P2）
// 契约对齐 cloudfunctions/qq-bot-api/index.js handleC2c* 系列：
//   c2c/history → data:[...]（direction: all|out|in，严格 {ownerUserId,botAppId} 双键隔离）
//   c2c/inbox   → data:[...]（仅 direction:'in'）
//   c2c/send    → data:{ messageId, refIdx } + 落库一条 out 记录
//   c2c/recall  → 校验归属 + 2 分钟窗口
// ⚠️ 昵称反查：不裸露 openid。真名缺失时用「QQ用户·尾4位」中性兜底（与小程序同口径）。
// ⚠️ 收件箱是入站记录，对方是 fromOpenid；出站是 targetOpenid —— 取「对方」必须走 peerOpenid。
const qq = require('../qqClient')
const { mediaPreviewOf } = require('../mediaPreview')
// 官方「单聊消息接收开启 / 关闭」事件（c2c_msg_receive.html / c2c_msg_reject.html）：
// 用户级主动消息意愿真源 + 发送前预检。只在主动消息路径拦截，被动回复不受影响。
const c2cMsgPref = require('../c2cMsgPref')

function displayName(nick, openid) {
  const n = String(nick || '').trim()
  if (n) return n
  const oid = String(openid || '').trim()
  if (!oid) return '未知用户'
  return 'QQ用户·' + oid.slice(-4).toUpperCase()
}
// 兜底名不算真名：出站记录（我们自己发的）不带对方昵称，若只看「最新一条」取名，
// 最近一次是我们发的就会把真名盖成「QQ用户·尾4位」（用户实测：列表全是兜底名，
// 而气泡里其实是 Helen）。真名判据要排除兜底形态，否则回填等于没回填。
const FALLBACK_NAME_RE = /^QQ用户·[0-9a-f]{4}$/i
function isRealName(nick) {
  const s = String(nick || '').trim()
  return !!s && !FALLBACK_NAME_RE.test(s)
}
function peerOpenid(item) {
  return String(item.targetOpenid || item.fromOpenid || item.userOpenid || '').trim()
}
// 按 peer 汇总「最近的真名 / 头像」：单聊场景一个 peer 只有一个真名，
// 所以在同 peer 全部记录里取时间最新的非兜底昵称，回填到每一行的展示字段
// （_name / avatar）。nickname 原值一律不动，那是消息作者的原始记录。
function knownPeerNames(rows) {
  const out = new Map()
  const sorted = rows.slice().sort((a, b) => new Date(peerTime(a) || 0) - new Date(peerTime(b) || 0))
  for (const r of sorted) {
    const oid = peerOpenid(r)
    if (!oid) continue
    const cur = out.get(oid) || { name: '', avatar: '' }
    if (isRealName(r.nickname)) cur.name = String(r.nickname).trim()
    const av = String(r.avatar || '').trim()
    if (av) cur.avatar = av
    out.set(oid, cur)
  }
  return out
}
function withKnownNames(list, known) {
  for (const r of list) {
    const k = known.get(r._peerOpenid)
    if (!k) continue
    if (k.name) r._name = k.name
    if (k.avatar && !String(r.avatar || '').trim()) r.avatar = k.avatar
  }
  return list
}
// 最近一次互动时间：出站取 sendTime，入站取 receiveTime
function peerTime(item) {
  return item.sendTime || item.receiveTime || item._createTime || ''
}
function norm(row) {
  const oid = peerOpenid(row)
  return {
    ...row,
    id: row.id || row._id,
    nickname: row.nickname || '',
    _name: displayName(row.nickname, oid),
    _peerOpenid: oid,
    _time: peerTime(row),
    _canRecall: row.status === 'sent' && row.recallableUntil && new Date(row.recallableUntil) > new Date()
  }
}
function byTimeDesc(a, b) { return new Date(peerTime(b) || 0) - new Date(peerTime(a) || 0) }
function tsOf(v) {
  if (v === null || v === undefined || v === '') return 0
  if (typeof v === 'number') return v > 1e12 ? v : v * 1000
  const t = new Date(v).getTime()
  return Number.isFinite(t) ? t : 0
}
// 头像只放行 http(s)：官方用户头像是 https（thirdqq.qlogo.cn/bqqthird），
// 历史事件里可能存明文 http，这里统一升到 https（桌面端 CSP 只放 https 与本机后端）。
function safeAvatar(v) {
  const s = String(v || '').trim()
  if (!s) return ''
  if (/^https:\/\//i.test(s)) return s
  if (/^http:\/\//i.test(s)) return 'https://' + s.slice(7)
  return ''
}
// 会话预览：富媒体/卡片给中文占位，不裸露 msgType 数字（与前端 previewOf 同口径）
function peerPreview(row) {
  const r = row || {}
  const t = String(r.msgType || '')
  const text = String(r.content || '').replace(/\s+/g, ' ').trim()
  if (r.imageUrl) return '[图片]' + (text ? ' ' + text : '')
  if (t === 'media' || /^\[富媒体\]/.test(text)) return text || '[富媒体]'
  if (t === 'card') return '[图文卡片]' + (text ? ' ' + text : '')
  if (t === 'input') return '[输入中]'
  if (t === 'stream') return text || '[流式消息]'
  return text
}
// 好友列表上限：只防极端数据量（几万 peer）拖垮渲染，正常账号远达不到。
// 🚨 绝不能再用「最近 N 条消息」当好友来源 —— 活跃用户会把老用户挤出窗口（实测 13 个只剩 6 个）。
const PEER_LIST_MAX = 500
// 官方资料缓存有效期：24h 内不重复打官方接口（10 QPS，且同一用户资料变动极少）
const PROFILE_TTL_MS = 24 * 60 * 60 * 1000


// ── 卡片预校验（对齐小程序 qq-msg.validate 的官方硬约束）──
function validateSend(payload) {
  const msgType = payload.msgType || 'text'
  const content = String(payload.content || '')
  const errors = []
  if (msgType === 'card') {
    const card = payload.card || {}
    const c = card.content || card
    const title = String(c.title || '').trim()
    const desc = String(c.description || '').trim()
    if (!title || title.length > 50) errors.push('图文卡片标题须 1~50 字')
    if (!desc || desc.length > 200) errors.push('图文卡片描述须 1~200 字')
    const url = String(c.url || '')
    const pic = String(c.picUrl || c.pic_url || '')
    if (!/^https:\/\//.test(url)) errors.push('卡片链接必须是 https')
    if (pic && !/^https:\/\//.test(pic)) errors.push('卡片配图必须是 https')
    // msg_type=8 图文卡片一条出图+文 ⇒ 必须清空 imageUrl，否则退回「图一条+文一条」双发
  } else if (msgType === 'input') {
    // 官方 msg_type=6：input_notify {input_type:1, input_second:≤60}，无正文
    const sec = Number(payload.inputSecond) || 5
    if (sec < 1 || sec > 60) errors.push('输入中状态持续时长须 1~60 秒')
  } else if (msgType === 'media') {
    // 官方 msg_type=7：必须已有 file_info，或提供 file_data / 公网 URL 先上传
    const hasFile = !!String(payload.fileInfo || '').trim()
    const hasUpload = !!String(payload.fileData || '').replace(/^data:[^;]+;base64,/, '') || !!String(payload.mediaUrl || '').trim()
    if (!hasFile && !hasUpload) errors.push('富媒体需要 file_info，或提供本地文件 / 媒体 URL 先上传')
  } else if (msgType === 'stream') {
    // 官方 stream_messages：content_raw 为分片正文（replace=全量前缀 / append=增量）
    if (!content.trim()) errors.push('流式消息内容不能为空')
    const size = Number(payload.chunkSize) || 120
    if (size < 1 || size > 1000) errors.push('流式分片大小须 1~1000 字')
    const itv = Number(payload.chunkInterval) || 0
    if (itv < 0 || itv > 5000) errors.push('流式分片间隔须 0~5000 毫秒')
  } else if (!content.trim()) {
    errors.push('消息内容不能为空')
  }
  return { ok: errors.length === 0, errors }
}

// 落库内容摘要：不同 msgType 的内容字段不同，统一成一行可读文本
function contentSummary(payload) {
  const t = payload.msgType || 'text'
  if (t === 'input') return '输入中状态 ' + (Number(payload.inputSecond) || 5) + 's'
  if (t === 'media') return '[富媒体] ' + (String(payload.fileName || '').slice(0, 40) || String(payload.mediaUrl || '').slice(0, 60) || 'file_info')
  if (t === 'stream') return '[流式] ' + String(payload.content || '').slice(0, 40)
  if (t === 'card') return String((payload.card && (payload.card.content || payload.card).title) || '')
  return String(payload.content || '')
}

// 按官方 msgType 分发到不同发送通道；passiveMsgId 对所有类型都适用（各端点都支持 msg_id）
async function dispatchSend(targetOpenid, payload, passiveMsgId) {
  const t = payload.msgType || 'text'
  if (t === 'input') return qq.sendC2cInput(targetOpenid, payload.inputSecond, passiveMsgId)
  if (t === 'media') {
    let fileInfo = String(payload.fileInfo || '').trim()
    let uploaded = null
    if (!fileInfo) {
      const up = await qq.uploadC2cFile(targetOpenid, {
        fileType: payload.fileType, url: payload.mediaUrl,
        fileData: payload.fileData, fileName: payload.fileName
      })
      if (!up.ok) return up
      fileInfo = up.data.fileInfo
      uploaded = up.data
    }
    const r = await qq.sendC2cMedia(targetOpenid, fileInfo, passiveMsgId)
    if (!r.ok) return r
    return { ...r, data: { ...r.data, fileInfo, fileUuid: (uploaded && uploaded.fileUuid) || '', ttl: (uploaded && uploaded.ttl) || 0 } }
  }
  if (t === 'stream') {
    const text = String(payload.content || '')
    const size = Math.max(1, Math.min(1000, Number(payload.chunkSize) || 120))
    const interval = Math.max(0, Math.min(5000, Number(payload.chunkInterval) || 0))
    const mode = payload.inputMode === 'append' ? 'append' : 'replace'
    const contentType = payload.contentType === 'text' ? 'text' : 'markdown'
    let streamMsgId = ''
    let fixedSeq = 0
    let chunks = 0
    let last = null
    // replace 模式每片 content_raw 为「从开头到当前片」的全量前缀，官方要求已下发前缀不可修改；
    // append 模式每片只发增量，内容由平台在 Pending 里拼接。
    for (let i = 0, pos = 0; pos < text.length; i++, pos += size) {
      const raw = mode === 'replace' ? text.slice(0, Math.min(text.length, pos + size)) : text.slice(pos, pos + size)
      const isLast = pos + size >= text.length
      last = await qq.sendC2cStreamChunk(targetOpenid, {
        inputMode: mode, inputState: isLast ? 10 : 1, index: i,
        contentType, contentRaw: raw, streamMsgId,
        msgId: passiveMsgId || '', msgSeq: fixedSeq || 0
      })
      if (!last.ok) return last
      streamMsgId = last.data.streamMsgId || streamMsgId
      fixedSeq = last.data.msgSeq || fixedSeq   // 同一流式消息用固定 msg_seq（与官方示例一致）
      chunks = i + 1
      if (interval && !isLast) await new Promise(res => setTimeout(res, interval))
    }
    if (!last) return { ok: false, configured: true, error: '流式消息内容为空' }
    return { ...last, data: { ...last.data, streamMsgId, chunks, inputMode: mode, contentType, contentRawLength: text.length } }
  }
  return qq.sendC2cMessage(targetOpenid, String(payload.content || ''), t, payload.card, passiveMsgId)
}

function regAll(reg) {
  // ── 单聊历史（all / out / in）──
  reg('c2c/history', async ({ user, payload, coll }) => {
    const q = { ownerUserId: user.uid, botAppId: user.botAppId || '' }
    const direction = payload.direction || 'all'
    if (direction === 'out' || direction === 'in') q.direction = direction
    const rows = await coll('c2c_history').find(q).toArray()
    // 会话级筛选（桌面「消息」页：点某个好友只看该好友的往来）。
    // 🚨 不用 $or：内存集合不支持 $or，统一在 JS 里按 peerOpenid 精筛（入站 fromOpenid / 出站 targetOpenid）。
    const peer = String(payload.peerOpenid || '').trim()
    const scoped = peer ? rows.filter(r => peerOpenid(r) === peer) : rows
    // 真名回填要在**切片之前**算：真名可能落在 100 条窗口之外（同一个人早先的入站消息），
    // 先切再算就会漏掉，列表又退回兜底名。
    const known = knownPeerNames(scoped)
    const limit = Math.min(Number(payload.limit) || 30, 100)
    const list = withKnownNames(scoped.sort(byTimeDesc).slice(0, limit).map(norm), known)
    return { ok: true, code: 0, data: list }
  })

  // ── 收件箱（仅入站）──
  reg('c2c/inbox', async ({ user, payload, coll }) => {
    const rows = await coll('c2c_history').find({ ownerUserId: user.uid, botAppId: user.botAppId || '', direction: 'in' }).toArray()
    const known = knownPeerNames(rows)
    const limit = Math.min(Number(payload.limit) || 5, 100)
    const list = withKnownNames(rows.sort(byTimeDesc).slice(0, limit).map(norm), known)
    return { ok: true, code: 0, data: list }
  })

  // ── 好友（会话）列表：全部用户 ──
  // 旧做法是前端拿 c2c/history(limit 100) 自己反推好友，结果是「最近 100 条消息里出现过的人」，
  // 活跃用户一多，老好友就被挤出窗口（真实库：13 个 peer 只显示 6 个，用户截图正好是 6）。
  // 这里改为服务端按 peerOpenid 聚合**全部**历史，好友数只受 PEER_LIST_MAX 上限约束。
  reg('c2c/peers', async ({ user, payload, coll }) => {
    const scope = { ownerUserId: user.uid, botAppId: user.botAppId || '' }
    const rows = await coll('c2c_history').find(scope).toArray()
    const groups = new Map()
    for (const r of rows) {
      const oid = peerOpenid(r)
      if (!oid) continue
      const arr = groups.get(oid)
      if (arr) arr.push(r)
      else groups.set(oid, [r])
    }
    // 官方资料缓存（c2c/refresh_profiles 写入）。读失败/没有缓存都不影响好友数量，
    // 只是这几个人暂时用历史昵称或兜底名。
    const profs = new Map()
    try {
      const ps = await coll('user_profiles').find({ botAppId: user.botAppId || '' }).toArray()
      for (const p of ps) profs.set(String((p && p.openid) || ''), p)
    } catch (e) { /* 缓存读失败不影响列表 */ }
    // 官方开关事件状态（C2C_MSG_RECEIVE / C2C_MSG_REJECT）：读失败一律当「未知」，
    // 绝不影响好友数量，也绝不把未知猜成「已开启 / 已关闭」。
    const prefs = await c2cMsgPref.readPrefMap(coll, user.botAppId || '')

    const list = []
    for (const [oid, arr] of groups) {
      const sorted = arr.slice().sort((a, b) => tsOf(peerTime(b)) - tsOf(peerTime(a)))
      const last = sorted[0] || {}
      // 真名/头像取「整段往来里最近的非兜底值」：出站记录不带对方昵称，
      // 只看最新一条会把真名盖成兜底名（历史踩坑，勿回退）。
      let name = ''
      let avatar = ''
      for (const r of sorted) {
        if (!name && isRealName(r.nickname)) name = String(r.nickname).trim()
        if (!avatar) avatar = String(r.avatar || '').trim()
        if (name && avatar) break
      }
      // 未读：最后一次我方发出之后的入站条数（与前端 unreadOf 同口径）
      let unread = 0
      for (const r of sorted) {
        if (r.direction === 'out') break
        if (r.direction === 'in') unread++
      }
      // 被动回复窗口：最近一条入站是否在 60 分钟内
      const newestIn = sorted.find(r => r.direction === 'in')
      const inT = newestIn ? tsOf(peerTime(newestIn)) : 0
      const prof = profs.get(oid) || null
      const offName = prof ? String(prof.username || '').trim() : ''
      const offAvatar = prof ? safeAvatar(prof.avatar) : ''
      list.push({
        openid: oid,
        // 官方昵称/头像优先（GET /v2/users/{openid}/info），其次历史真名，最后前端兜底名
        name: offName || name,
        avatar: offAvatar || safeAvatar(avatar),
        lastTime: peerTime(last) || '',
        preview: peerPreview(last),
        unread,
        passive: !!inT && (Date.now() - inT) <= 60 * 60 * 1000,
        msgCount: sorted.length,
        // 只有真拿到官方值才给布尔；没拉到一律 null，绝不猜「能/不能收主动消息」
        allowProactiveMsg: prof && typeof prof.allowProactiveMsg === 'boolean' ? prof.allowProactiveMsg : null,
        profileAt: (prof && prof.fetchedAt) || null,
        profileError: prof ? String(prof.error || '') : '',
        // 单聊消息接收开关：official 为 null 表示「尚未收到官方事件」，不是关闭。
        // canProactive 综合官方事件 + 本软件开关 + 官方资料快照，供界面提前提示。
        msgPref: c2cMsgPref.prefViewOf(prefs.get(oid)),
        canProactive: c2cMsgPref.proactiveDecision(prefs.get(oid), prof).allowed,
        proactiveReason: c2cMsgPref.proactiveDecision(prefs.get(oid), prof).reason
      })
    }
    list.sort((a, b) => tsOf(b.lastTime) - tsOf(a.lastTime))
    const limited = list.slice(0, PEER_LIST_MAX)
    // needProfile = 还没有官方资料的人数，前端据此决定要不要后台补一次
    const needProfile = limited.filter(p => !p.profileAt).length
    return { ok: true, code: 0, data: { list: limited, total: list.length, needProfile } }
  })

  // ── 同步官方用户资料：GET /v2/users/{user_openid}/info（10 QPS，4 字段）──
  // 用户明确要求按官方接口优化：昵称用官方 username、头像用官方 avatar 原图，
  // 并顺带拿到 allow_proactive_msg（false 时官方会拒发主动消息，界面要能提前提示）。
  // 🚨 fail-closed：官方 40184001「无好友关系」等失败一律如实记录原因，绝不拿本地昵称冒充官方值。
  reg('c2c/refresh_profiles', async ({ user, payload, coll }) => {
    const appId = user.botAppId || ''
    const p = payload || {}
    const scope = { ownerUserId: user.uid, botAppId: appId }
    const rows = await coll('c2c_history').find(scope).toArray()
    const peers = []
    const seen = new Set()
    for (const r of rows) {
      const oid = peerOpenid(r)
      if (oid && !seen.has(oid)) { seen.add(oid); peers.push(oid) }
    }
    const profs = new Map()
    try {
      const ps = await coll('user_profiles').find({ botAppId: appId }).toArray()
      for (const q of ps) profs.set(String((q && q.openid) || ''), q)
    } catch (e) { /* 缓存读失败就当作全都没拉过 */ }

    const now = Date.now()
    let targets
    if (Array.isArray(p.openids) && p.openids.length) {
      // 只认「确实是本机器人的好友」，防止把任意 openid 当探测目标
      targets = p.openids.map(x => String(x || '').trim()).filter(x => x && seen.has(x))
    } else {
      targets = peers.filter(oid => {
        const q = profs.get(oid)
        if (!q) return true
        if (p.force) return true
        // 过期，或上次失败（error 非空）才重试；成功且在 24h 内直接跳过，省官方配额
        return !!q.error || (now - tsOf(q.fetchedAt)) > PROFILE_TTL_MS
      })
    }
    targets = targets.slice(0, Math.max(1, Math.min(Number(p.limit) || 30, 50)))

    const done = []
    for (let i = 0; i < targets.length; i++) {
      const oid = targets[i]
      // 官方 10 QPS：串行 + 120ms 间隔，宁可慢一点也不要把出口打进限频
      if (i) await new Promise(res => setTimeout(res, 120))
      let r
      try { r = await qq.getUserInfo(oid) }
      catch (e) { r = { ok: false, configured: true, error: String((e && e.message) || e) } }
      const d = (r && r.ok && r.data) ? r.data : null
      const gotName = !!(d && String(d.username || '').trim())
      const gotAvatar = !!(d && String(d.avatar || '').trim())
      const set = { botAppId: appId, openid: oid, fetchedAt: new Date() }
      // 只写「这次真拿到的字段」：失败时保留上一次的好值，只更新错误原因，
      // 否则一次网络抖动就会把已经补好的昵称/头像抹成空。
      if (gotName) set.username = String(d.username).trim()
      if (gotAvatar) set.avatar = safeAvatar(d.avatar)
      if (d && d.union_openid) set.unionOpenid = String(d.union_openid)
      if (d && typeof d.allow_proactive_msg === 'boolean') set.allowProactiveMsg = d.allow_proactive_msg
      set.error = (gotName || gotAvatar) ? '' : String((r && r.error) || '官方未返回用户资料')
      try { await coll('user_profiles').updateOne({ botAppId: appId, openid: oid }, { $set: set }, { upsert: true }) }
      catch (e) { /* 缓存写失败不影响本次结果 */ }
      done.push({ openid: oid, ok: gotName || gotAvatar, name: gotName ? set.username : '', error: set.error })
    }
    const okCount = done.filter(x => x.ok).length
    const failed = done.length - okCount
    const remaining = peers.filter(oid => {
      const q = profs.get(oid)
      return !q || !q.username || !!q.error
    }).length
    return {
      ok: true, code: 0,
      data: { total: done.length, ok: okCount, failed, remaining, list: done }
    }
  })

  // ── 发送单聊消息 ──
  reg('c2c/send', async ({ user, payload, coll }) => {
    const targetOpenid = String(payload.targetOpenid || '').trim()
    if (!targetOpenid) return { ok: false, code: 400, message: '请选择或输入目标 OpenID' }
    const v = validateSend(payload)
    if (!v.ok) return { ok: false, code: 400, message: v.errors.join('；') }

    // 被动回复（官方文档）：msg_id 必须来自 C2C_MESSAGE_CREATE 的 d.id（本库入站记录的
    // srcMsgId），且 60 分钟内有效、每条最多 4 次。前端已按时效筛过，这里按同一口径复核，
    // 超时/缺 id 一律降级为主动消息（不谎称被动回复），fail-closed。
    const PASSIVE_WINDOW_MS = 60 * 60 * 1000
    let passiveMsgId = String(payload.replyToMsgId || '').trim()
    let passive = false
    let passiveNote = ''
    if (passiveMsgId) {
      const src = await coll('c2c_history').findOne({
        ownerUserId: user.uid, botAppId: user.botAppId || '',
        srcMsgId: passiveMsgId, direction: 'in'
      })
      const ageMs = src && src.receiveTime ? (Date.now() - new Date(src.receiveTime).getTime()) : -1
      const sameTarget = src && String(src.fromOpenid || '') === targetOpenid
      if (src && sameTarget && ageMs >= 0 && ageMs <= PASSIVE_WINDOW_MS) {
        passive = true
      } else {
        passiveMsgId = ''
        passiveNote = '被动回复 msg_id 无效或超时，已按主动消息发送'
      }
    }

    // 官方 c2c_msg_reject.html：用户关闭「主动消息」后，机器人无法向该用户发送主动消息。
    // 这里做本地预检，避免白白发一次还浪费官方额度；**被动回复绝不拦**（带有效 msg_id 的
    // 回复是官方明确允许的，用户关了主动推送也照样能回对话）。
    // 状态未知 / 读库失败时放行，最终由官方裁决并如实回显结果，绝不冒充「已知允许」。
    if (!passive) {
      const gate = await c2cMsgPref.loadDecisionOf(coll, user.botAppId || '', targetOpenid)
      if (!gate.decision.allowed) {
        return {
          ok: false, code: 403, message: gate.decision.message,
          data: { reason: gate.decision.reason, passive: false, targetOpenid }
        }
      }
    }

    // 按 msgType 分发：text/markdown/card 走原发送；input/media/stream 走官方新增能力。
    // passiveMsgId 对所有类型都适用（各端点都支持 msg_id 被动回复）。
    const r = await dispatchSend(targetOpenid, payload, passiveMsgId || undefined)
    if (!r.ok) return { ok: false, code: r.configured ? 500 : 503, message: r.error }

    const now = new Date()
    const id = 'h_' + now.getTime().toString(36)
    // 昵称沿用同一 openid 已学到的真名，避免落库后显示成裸 openid。
    // 内存集合不支持 $or ⇒ 入站(fromOpenid)/出站(targetOpenid) 各查一次（与云端 _attachC2cNicknames 同义）。
    const scope = { ownerUserId: user.uid, botAppId: user.botAppId || '' }
    const knownIn = await coll('c2c_history').findOne({ ...scope, fromOpenid: targetOpenid })
    const knownOut = await coll('c2c_history').findOne({ ...scope, targetOpenid: targetOpenid })
    const nickname = (knownIn && knownIn.nickname) || (knownOut && knownOut.nickname) || payload.nickname || ''
    // 富媒体不能只写 `[富媒体] 文件名`：QQ 端有原件能看图/听声音，桌面端读的是这份库，
    // 没有可展示副本就永远只有一行绿字（2026-12-10 用户截图）。把已下载的那份字节随记录留档。
    const pv = payload.msgType === 'media' ? mediaPreviewOf(payload) : null
    await coll('c2c_history').insertOne({
      _id: id, id,
      ownerUserId: user.uid, botAppId: user.botAppId || '',
      direction: 'out', targetOpenid, nickname,
      msgType: payload.msgType || 'text',
      content: contentSummary(payload),
      mediaPreview: pv,
      imageUrl: (pv && pv.imageUrl) || '',
      sendTime: now.toISOString(), _createTime: now,
      status: 'sent', messageId: r.data.messageId || '', refIdx: r.data.refIdx || '',
      recallableUntil: new Date(now.getTime() + 120000),
      // 被动回复留痕：msg_id + 模式 + 递增序号，便于核对官方 60 分钟/4 次规则
      passive, replyToMsgId: passiveMsgId || '', msgSeq: passive ? (r.data.msgSeq || 0) : 0
    })
    const note = [passiveNote, r.configured ? '' : 'QQ 未配置，已记录到本地历史但未真正下发'].filter(Boolean).join('；')
    return {
      ok: true, code: 0,
      data: {
        messageId: r.data.messageId, refIdx: r.data.refIdx, configured: r.configured,
        passive, msgSeq: r.data.msgSeq || 0,
        // 新增能力回执：流式 stream_msg_id / 分片数，富媒体 file_info / ttl，输入中时长
        streamMsgId: r.data.streamMsgId || '', chunks: r.data.chunks || 0,
        fileInfo: r.data.fileInfo || '', fileUuid: r.data.fileUuid || '', ttl: r.data.ttl || 0,
        inputSecond: r.data.inputSecond || 0, note
      }
    }
  })

  // ── 撤回（归属 + 2 分钟窗口）──
  reg('c2c/recall', async ({ user, payload, coll }) => {
    const id = payload.id
    if (!id) return { ok: false, code: 400, message: '缺少消息 ID' }
    const doc = await coll('c2c_history').findOne({ id, ownerUserId: user.uid, botAppId: user.botAppId || '' })
    if (!doc) return { ok: false, code: 404, message: '消息不存在或无权撤回' }
    if (doc.direction !== 'out') return { ok: false, code: 400, message: '入站消息不可撤回' }
    if (!doc.recallableUntil || new Date() > new Date(doc.recallableUntil)) return { ok: false, code: 400, message: '已超过 2 分钟撤回时限' }
    const r = await qq.recallC2cMessage(doc.targetOpenid, doc.messageId)
    if (!r.ok) return { ok: false, code: r.configured ? 500 : 503, message: r.error }
    // P3 系统性整改：写回条件与前置校验同为双键，避免仅凭 id 跨 bot 改状态
    await coll('c2c_history').updateOne(
      { id, ownerUserId: user.uid, botAppId: user.botAppId || '' }, { $set: { status: 'recalled' } }
    )
    return { ok: true, code: 0, data: { recalled: true, configured: r.configured } }
  })

  // ── 单聊消息接收开启 / 关闭（官方 C2C_MSG_RECEIVE / C2C_MSG_REJECT，Intent 1<<25）──
  // 🚨 诚实边界：官方开关是**用户在 QQ 机器人资料卡**操作的，机器人没有「替用户开启」的接口。
  //    c2c/msg_pref_set 只改本软件自己的发送开关（localEnabled），与官方 enabled 严格分字段，
  //    绝不对外宣称改了 QQ 设置；被动回复不受这个开关影响。
  const prefGuard = (u) => {
    if (!u || !u.uid) return { ok: false, code: 401, message: '请先登录后再操作' }
    if (!u.botAppId) return { ok: false, code: 400, message: '请先选择一个机器人' }
    return null
  }
  const PREF_TIP = '官方开关由用户在 QQ 机器人资料卡操作，本软件无法代改；这里只控制本软件是否向该用户发送主动消息（被动回复不受影响）。'

  reg('c2c/msg_pref_get', async ({ user, payload, coll }) => {
    const g = prefGuard(user); if (g) return g
    const openid = String((payload && payload.openid) || '').trim()
    if (!openid) return { ok: false, code: 400, message: '缺少 openid' }
    const gate = await c2cMsgPref.loadDecisionOf(coll, user.botAppId, openid)
    const prof = gate.profile
    return {
      ok: true, code: 0,
      data: {
        openid,
        official: gate.view.enabled,             // null = 尚未收到官方事件
        known: gate.view.known,
        localEnabled: gate.view.localEnabled,    // null = 本软件未单独设置（默认允许）
        lastEventAt: gate.view.lastEventAt,
        lastEventType: gate.view.lastEventType,
        tsSource: gate.view.tsSource,
        canProactive: gate.decision.allowed,
        reason: gate.decision.reason,
        message: gate.decision.message,
        profileAllow: prof && typeof prof.allowProactiveMsg === 'boolean' ? prof.allowProactiveMsg : null,
        profileAt: (prof && prof.fetchedAt) || null,
        readErrors: gate.readErrors,
        events: await c2cMsgPref.listEvents(coll, user.botAppId, openid, 10),
        tip: PREF_TIP
      }
    }
  })

  reg('c2c/msg_pref_list', async ({ user, payload, coll }) => {
    const g = prefGuard(user); if (g) return g
    let rows = []
    try { rows = await coll(c2cMsgPref.COLLECTION).find({ botAppId: user.botAppId }).toArray() }
    catch (e) { return { ok: false, code: 500, message: '读取单聊消息开关状态失败：' + String((e && e.message) || e) } }
    const list = rows.map(r => Object.assign({ openid: String(r.openid || '') }, c2cMsgPref.prefViewOf(r)))
      .sort((a, b) => Number(b.eventTsMs || 0) - Number(a.eventTsMs || 0))
    const stats = {
      total: list.length,
      officialOn: list.filter(x => x.enabled === true).length,
      officialOff: list.filter(x => x.enabled === false).length,
      unknown: list.filter(x => x.enabled === null).length,
      localOff: list.filter(x => x.localEnabled === false).length
    }
    return {
      ok: true, code: 0,
      data: { list, stats, events: await c2cMsgPref.listEvents(coll, user.botAppId, '', 20), tip: PREF_TIP }
    }
  })

  reg('c2c/msg_pref_set', async ({ user, payload, coll }) => {
    const g = prefGuard(user); if (g) return g
    const openid = String((payload && payload.openid) || '').trim()
    if (!openid) return { ok: false, code: 400, message: '缺少 openid' }
    if (typeof payload.enabled !== 'boolean') return { ok: false, code: 400, message: 'enabled 必须是布尔值' }
    const r = await c2cMsgPref.setLocalEnabled(coll, { ownerUserId: user.uid, botAppId: user.botAppId }, openid, payload.enabled)
    if (!r.ok) return { ok: false, code: 500, message: '保存失败：' + r.reason }
    return {
      ok: true, code: 0,
      data: { openid, view: r.view, tip: PREF_TIP },
      message: payload.enabled ? '已开启本软件对该用户的单聊主动消息' : '已关闭本软件对该用户的单聊主动消息（被动回复不受影响）'
    }
  })

  reg('c2c/msg_pref_events', async ({ user, payload, coll }) => {
    const g = prefGuard(user); if (g) return g
    const openid = String((payload && payload.openid) || '').trim()
    return { ok: true, code: 0, data: { list: await c2cMsgPref.listEvents(coll, user.botAppId, openid, (payload && payload.limit) || 50) } }
  })
}

module.exports = { regAll }
