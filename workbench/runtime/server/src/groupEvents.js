// 群进退事件记录（桌面端）：把「本地已收到的群事件」归一化成小程序 group.js 的 7 类视图。
//
// 为什么需要它：桌面端此前的群管理页只有 6 个 Tab，禁言 / 入群审批 / 发消息 / 群成员管理
// 全部依赖 QQ 官方 11253 白名单接口（平台未向本应用开放），而唯一真正能用的
// 「📜 群进退事件记录」在小程序 group.js 里有、桌面端却被漏掉了。
//
// 单一真源：只读 webhook_events（HTTP 回调落库）与 group_messages（WS 网关落库），
// 零平台接口调用；绝不回退演示数据，绝不把 32 位 openid 当群名/昵称展示。
// 归属：只按服务端 {ownerUserId, botAppId} 精筛；「全部」也只在同一个 ownerUserId
// 名下放宽 botAppId（先查 user_bots 得到允许的 appId 集合），绝不跨账号。
//
// 本文件刻意不 require 任何依赖：守卫可以用 vm 直接真跑每个纯函数。
'use strict'

// 官方事件名 → 小程序 group.js 的 eventFilter 值
const TYPE_MAP = {
  GROUP_MEMBER_ADD: 'ADD',
  GROUP_MEMBER_REMOVE: 'REMOVE',
  GROUP_ADD_ROBOT: 'BOT_ADD',
  GROUP_DEL_ROBOT: 'BOT_DEL',
  GROUP_MSG_RECEIVE: 'MSG_ON',
  GROUP_MSG_REJECT: 'MSG_OFF',
  GROUP_AT_MESSAGE_CREATE: 'MSG_SEND',
  GROUP_MESSAGE_CREATE: 'MSG_SEND',
  // webhook.js 的 kind 分类（小写）与云端已归一化过的历史行
  GROUP_ADD: 'BOT_ADD', GROUP_DEL: 'BOT_DEL',
  GROUP_MEMBER_ADD_KIND: 'ADD', GROUP_MEMBER_REMOVE_KIND: 'REMOVE',
  GROUP_MSG_RECEIVE_KIND: 'MSG_ON', GROUP_MSG_REJECT_KIND: 'MSG_OFF'
}

// 白名单：噪音事件（C2C / 论坛 / 频道 / 自检 / 心跳）一律不进进退记录
const FILTER_TYPES = ['all', 'ADD', 'REMOVE', 'BOT_ADD', 'BOT_DEL', 'MSG_ON', 'MSG_OFF', 'MSG_SEND']

const TYPE_LABELS = {
  ADD: '成员加入', REMOVE: '成员退出',
  BOT_ADD: '机器人入群', BOT_DEL: '机器人退群',
  MSG_ON: '消息接收开启', MSG_OFF: '消息接收关闭',
  MSG_SEND: '群发言'
}

const KIND_TYPES = {
  group_add: 'BOT_ADD', group_del: 'BOT_DEL',
  group_member_add: 'ADD', group_member_remove: 'REMOVE',
  group_msg_receive: 'MSG_ON', group_msg_reject: 'MSG_OFF',
  message: 'MSG_SEND', group_message: 'MSG_SEND'
}

function eventTypeOf(row) {
  const x = row || {}
  const raw = String(x.t || x.type || x.rawType || x.eventType || '').trim().toUpperCase()
  if (TYPE_MAP[raw]) return TYPE_MAP[raw]
  if (FILTER_TYPES.indexOf(raw) >= 0 && raw !== 'all') return raw
  const kind = String(x.kind || '').trim().toLowerCase()
  if (KIND_TYPES[kind]) return KIND_TYPES[kind]
  return ''
}

// 群真值只认官方 group_openid 字段；缺就不算群事件（C2C / 频道事件被挡在这里）
function groupIdOf(row) {
  const x = row || {}
  const d = x.d || {}
  return String(x.groupOpenid || x.groupId || x.gid || x.group_openid ||
    d.group_openid || d.groupOpenid || d.group_id || d.groupId || '').trim()
}

function shortOpenid(id) {
  const s = String(id == null ? '' : id).trim()
  if (!s) return ''
  return s.length <= 12 ? s : (s.slice(0, 8) + '…' + s.slice(-4))
}

// 北京时间（UTC+8），不依赖 toLocaleString 的 00:xx→24:xx 脏值
function fmtBeijing(input) {
  let ms
  if (input instanceof Date) ms = input.getTime()
  else if (typeof input === 'number') ms = input
  else {
    const s = String(input == null ? '' : input).trim()
    if (!s) return ''
    ms = /^\d+$/.test(s) ? Number(s) : Date.parse(s)
  }
  if (!ms || !isFinite(ms)) return ''
  if (ms < 1e12) ms = ms * 1000 // 官方 timestamp 是秒
  const bj = new Date(ms + 8 * 3600000)
  if (isNaN(bj.getTime())) return ''
  const p = n => String(n).padStart(2, '0')
  return bj.getUTCFullYear() + '-' + p(bj.getUTCMonth() + 1) + '-' + p(bj.getUTCDate()) +
    ' ' + p(bj.getUTCHours()) + ':' + p(bj.getUTCMinutes()) + ':' + p(bj.getUTCSeconds())
}

function tsMsOf(row) {
  const x = row || {}
  const d = x.d || {}
  const v = x.createdAt || x.receivedAt || x._createTime || x.timestamp || d.timestamp || 0
  let ms
  if (v instanceof Date) ms = v.getTime()
  else if (typeof v === 'number') ms = v
  else {
    const s = String(v || '').trim()
    ms = /^\d+$/.test(s) ? Number(s) : Date.parse(s)
  }
  if (!ms || !isFinite(ms)) return 0
  return ms < 1e12 ? ms * 1000 : ms
}

// 群名绝不回退 openid：只认事件自带真名或 known_groups 反查（小程序 _isFakeGroupName 同口径）
function isFakeGroupName(name, gid) {
  const s = String(name || '').trim()
  if (!s) return true
  if (gid && s === gid) return true
  if (/^[0-9a-fA-F]{16,}$/.test(s)) return true
  return /^群\s*[·:：-]?\s*[0-9a-fA-F]{4,}$/.test(s)
}

function cleanText(raw, max) {
  const s = String(raw == null ? '' : raw)
    .replace(/<@!?[^>]+>\s*/g, ' ')
    .replace(/\[@[^\]]+\]\s*/g, ' ')
    .replace(/[\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const n = Number(max) || 160
  return s.length > n ? (s.slice(0, n) + '…') : s
}

function roleLabel(role) {
  const r = String(role || '').toLowerCase()
  return r === 'owner' ? '群主' : r === 'admin' ? '管理员' : ''
}

// 官方 11-16 群消息事件 author.avatar：只接受 http(s) 绝对地址，避免把任意串塞进 <img src>。
// 刻意与 server/src/eventFields.js 同口径；本文件保持零 require（守卫 vm 真跑的契约）。
function safeAvatarUrl(v) {
  const s = String(v == null ? '' : v).trim()
  if (!s || s.length > 1024) return ''
  return /^https?:\/\//i.test(s) ? s : ''
}

function normalizeEvent(row, groupNames) {
  const x = row || {}
  const d = x.d || {}
  const author = d.author || x.author || {}
  const type = eventTypeOf(x)
  const gid = groupIdOf(x)
  const rawName = String(d.group_name || d.groupName || x.groupName || x.group_name || '').trim()
  const fromKnown = !isFakeGroupName(rawName, gid) ? rawName : String((groupNames && groupNames[gid]) || '')
  const groupName = isFakeGroupName(fromKnown, gid) ? '' : fromKnown
  const memberId = String(x.openid || x.memberOpenid || d.member_openid || d.memberOpenid ||
    author.member_openid || author.user_openid || author.id || d.op_member_openid || '').trim()
  const groupNick = String(d.member_nickname || author.member_nickname || x.memberNickname || '')
  const nick = cleanText(x.nickname || groupNick || d.nickname || author.username || author.nickname || author.nick || d.user_name || '', 40)
  const memberShort = shortOpenid(memberId)
  const content = type === 'MSG_SEND'
    ? cleanText(x.cleanContent || x.content || d.content || '', 160)
    : ''
  const msgId = String(x.msgId || d.msg_id || d.id || x.replyTo || '').trim()
  const atts = Array.isArray(d.attachments) ? d.attachments.length : (Number(x.attachmentsCount) || 0)
  const memberCount = Number(d.member_count || d.memberCount || x.memberCount || 0) || 0
  const role = roleLabel(d.member_role || d.role || author.member_role || author.role)
  const detailBits = []
  if (memberCount > 0) detailBits.push(memberCount + '人')
  if (type === 'MSG_SEND' && atts > 0) detailBits.push(atts + '个附件')
  if (type === 'MSG_SEND' && Number(d.msg_type || x.msgType || 0) === 2) detailBits.push('Markdown')
  if (type === 'REMOVE' && d.leave_kind === 'kicked') detailBits.push('被移出')
  if (type === 'REMOVE' && d.leave_kind === 'self') detailBits.push('主动退出')
  const tsMs = tsMsOf(x)
  const unionGroupOpenid = String(d.union_group_openid || x.unionGroupOpenid || '')
  const ets = Number(d.timestamp || x.eventTimestamp || 0) || 0
  const dedupeKey = msgId ? ('m:' + msgId)
    : (ets ? (type + '|' + gid + '|' + memberId + '|' + ets) : '')
  return {
    _id: String(x._id || x.id || (type + '-' + gid + '-' + tsMs)),
    type, _typeLabel: TYPE_LABELS[type] || type,
    groupId: gid,
    groupName,
    _gname: groupName || (shortOpenid(gid) ? '群 ' + shortOpenid(gid) : '未命名群'),
    _groupShort: shortOpenid(gid),
    memberId, nickname: nick,
    // 官方 11-16 新增：群内昵称 / 头像 / 跨应用关联群标识（缺失一律空，不编造）
    memberNickname: groupNick,
    avatar: safeAvatarUrl(author.avatar || d.avatar || x.avatar),
    unionGroupOpenid,
    _unionGroup: !!unionGroupOpenid,
    _mname: nick || (memberShort ? '成员 ' + memberShort : ''),
    _memberShort: memberShort,
    _roleTag: role,
    content, _detail: detailBits.join(' · '),
    attachmentsCount: atts,
    msgId, timestamp: tsMs,
    time: fmtBeijing(tsMs) || '--',
    source: String(x._src || 'webhook_events'),
    _dedupeKey: dedupeKey,
    _score: (groupName ? 4 : 0) + (nick ? 2 : 0) + (content ? 2 : 0) + (x._src === 'webhook_events' ? 1 : 0)
  }
}

// 同一事件可能被 webhook 与网关各写一条，或平台重推：按 msg_id / 官方时间戳精确折叠，
// 保留信息更完整的那条（对齐云端 handleGroupEvents 的 score 口径）。
function dedupeEvents(list) {
  const best = new Map()
  const out = []
  for (const ev of (Array.isArray(list) ? list : [])) {
    if (!ev) continue
    const key = ev._dedupeKey
    if (!key) { out.push(ev); continue }
    const hit = best.get(key)
    if (hit === undefined) { best.set(key, out.length); out.push(ev); continue }
    if (Number(ev._score) > Number(out[hit]._score)) out[hit] = ev
  }
  return out
}

// 双键精筛 + 类型筛选（下推到服务端，避免本地只看当前页时「成员加」永远为空）
function filterRows(rows, opts) {
  const o = opts || {}
  const list = Array.isArray(rows) ? rows : []
  const allowed = o.allowedAppIds instanceof Set ? o.allowedAppIds : new Set(o.allowedAppIds || [])
  const owner = String(o.ownerUserId || '').trim()
  const filter = FILTER_TYPES.indexOf(o.filter) >= 0 ? o.filter : 'all'
  const out = []
  for (const r of list) {
    if (!r) continue
    const app = String(r.botAppId || r.appId || '')
    if (!allowed.has(app)) continue
    if (r.ownerUserId && owner && String(r.ownerUserId) !== owner) continue
    if (String(r.botAppId || r.appId || '') === 'bot_demo_1') continue
    const t = eventTypeOf(r)
    if (!t) continue
    if (!groupIdOf(r)) continue
    if (filter !== 'all' && t !== filter) continue
    out.push(r)
  }
  return { rows: out, rawTotal: list.length }
}

function buildEventResult(rows, opts) {
  const o = opts || {}
  const filtered = filterRows(rows, o)
  const norm = filtered.rows.map(r => normalizeEvent(r, o.groupNames || {}))
  const all = dedupeEvents(norm).sort((a, b) => (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0))
  const size = Math.max(1, Math.min(500, Number(o.size) || 100))
  const page = all.slice(0, size)
  const hint = (!o.showAll && filtered.rawTotal > 0 && all.length === 0)
    ? ('本进程共收到 ' + filtered.rawTotal + ' 条事件，但当前机器人过滤后为 0 条。可能由其它机器人写入，点「全部」查看。')
    : (o.showAll ? '已显示该账号名下全部机器人的群事件（仍不跨账号）。' : '')
  return {
    list: page,
    total: all.length,
    current: page.length,
    _rawTotal: filtered.rawTotal,
    _filteredTotal: all.length,
    _typeFilter: o.filter || 'all',
    _botAppId: String(o.botAppId || ''),
    _showAll: !!o.showAll,
    _fallbackCount: 0,
    _hint: hint
  }
}

module.exports = {
  TYPE_MAP, FILTER_TYPES, TYPE_LABELS,
  eventTypeOf, groupIdOf, shortOpenid, fmtBeijing, tsMsOf,
  isFakeGroupName, cleanText, roleLabel, safeAvatarUrl,
  normalizeEvent, dedupeEvents, filterRows, buildEventResult
}
