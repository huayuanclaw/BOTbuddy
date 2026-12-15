// group/* actions：群管理核心切片（群列表 / 群信息 / 机器人状态 / 禁言 / 欢迎词 / 入群审批 / 发消息）
// 数据归属：known_groups（群列表）、group_welcomes（欢迎词）走 MongoDB；
// QQ 实时接口（info / bot_state / mute / join_requests / send_message）走 qqClient（无凭据时降级）。
const qq = require('../qqClient')
const F = require('../data/officialApiFields')
const { scope, guard, ok, fail } = require('./_common')
const groupRegistry = require('../groupRegistry')
const groupEvents = require('../groupEvents')

// 官方 id 只允许安全字符（与 officialInfo.safeId 同口径），防路径穿越 / SSRF。
function idSafe(v, max) {
  const s = String(v == null ? '' : v).trim()
  if (!s || s.length > (max || 128)) return ''
  return /^[A-Za-z0-9_-]+$/.test(s) ? s : ''
}

// 官方 read 响应 → 前端逐行展示（list 态）。0 结果 / 失败一律 rows=[]（绝不填演示行）。
function toListView(api, target, r, spec, extraHint) {
  const okShape = !!(r && r.ok && r.configured !== false)
  const list = okShape && Array.isArray(r.data) ? r.data : []
  const reason = okShape
    ? (list.length ? '' : '官方接口返回空列表（0 条），按 fail-closed 处理，不编造任何数据。')
    : String((r && r.error) || '官方接口未返回数据（fail-closed，不编造）')
  const denied = F.isPermissionDenied(reason)
  const built = F.buildListRows(spec, list, okShape, reason)
  return {
    api, target, state: built.state, configured: !!(r && r.configured), denied, reason: built.reason,
    hint: extraHint ? String(extraHint) : (denied ? F.GROUP_11253_HINT : undefined),
    columns: built.columns, rows: built.rows, count: built.count, fetched_at: new Date().toISOString()
  }
}

// qqClient.safe() 在 MOCK / 无凭据时返回 {ok:true, configured:false, data:演示数据}，
// 旧 action 直接透传 ⇒ 前端会弹「已发送 / 设置成功」，实际上什么都没下发（典型假绿）。
// 群管理域统一改判：没真实凭据就是失败，平台错误如实透出，绝不把演示数据当成功。
function platformResult(r, label) {
  if (!r) return { ok: false, code: 502, message: label + '：后端未返回结果' }
  if (r.ok && r.configured === false) {
    return {
      ok: false, code: 503,
      message: label + ' 未真正执行：当前没有真实 QQ 凭据，MOCK 演示数据不作为成功。请先在「我的机器人」补全 App Secret 并校验通过。'
    }
  }
  if (!r.ok) return { ok: false, code: r.configured === false ? 503 : 500, message: r.error || (label + ' 失败') }
  return { ok: true, code: 0, data: r.data }
}

// ── 机器人已退群的本地纠偏（2026-11-20）──
// QQ 官方没有「机器人所在群」查询接口（bot_state/info 都是 11253 白名单），
// 退群事件在进程离线期间会丢失 ⇒ known_groups.alive 卡在 true ⇒ 群仍显示、点开必报「非群成员」。
// 唯一可靠信号 = 官方接口实际返回的「机器人非群成员 / 不在该群」错误文案；收到即把该群 alive 置 false。
// 🚨 铁律：11253/11254（应用级权限未开放）与退群无关，绝不能误伤；归属只按 {ownerUserId,botAppId,groupOpenid} 三键。
const NOT_IN_GROUP_RE = /非群成员|不在(该|本|此)群|不是该群成员|未加入该群|用户\/群已注销|群已注销|bot[^。]{0,16}not[^。]{0,16}(group|member)/i
function isBotNotInGroupError(err) {
  const s = String((err && (err.message || err.error)) || err || '')
  if (!s) return false
  // 应用级权限未开放 = 没开通接口，不代表退群（这条正是用户当前 11253 报错，必须排除）
  if (/11253|11254|610009|未向本应用开放|无接口访问权限|应用级/.test(s)) return false
  // 「资源不存在」是官方对「群已注销 / 机器人不在该群」的通用 400 文案（实测 getGroupInfo：
  // `HTTP 400 请求的资源不存在(用户/群已注销)`）。但『资源不存在』也可能是路径写错等其它原因，
  // 只在该文案确实带「用户/群已注销」括注时判退群，避免误伤其它 404。
  if (/请求的资源不存在/.test(s)) return /用户\s*\/\s*群已注销|群已注销|用户已注销/.test(s)
  return NOT_IN_GROUP_RE.test(s)
}

// 任一官方群接口返回「非群成员」时调用：精确置 alive=false（不删数据，可逆：重新入群事件会复活）。
// fail-closed：无 user / 无 botAppId / gid 非法 / 查无该群记录 ⇒ 一律不动库，绝不跨归属写。
async function markLeftIfNotMember(coll, user, gid, result) {
  if (!isBotNotInGroupError(result)) return result
  const safeGid = idSafe(gid, 128)
  const s = scope(user)
  if (!safeGid || !s.botAppId || !s.ownerUserId) return result
  try {
    const where = { ...s, groupOpenid: safeGid }
    const doc = await coll('known_groups').findOne(where)
    if (!doc) return result
    await coll('known_groups').updateOne(where, {
      $set: { alive: false, lastActive: false, leftReason: 'bot-not-in-group', leftAt: new Date() }
    })
    // 非枚举标记：调用方据此精确统计「本次真实纠偏了几条」。引用不变（守卫 ret===result 仍成立），
    // 不进 JSON 序列化，不影响错误对象原有字段。
    try { Object.defineProperty(result, '__leftMarked', { value: true, enumerable: false, configurable: true }) } catch (e) {}
  } catch (e) { /* 纠偏失败不影响原错误透出，绝不吞掉官方报错 */ }
  return result
}

// 进退记录的数据来源：只读本地两条落库链，零平台调用。
// 「全部」也不跨账号：先从 user_bots 取本 ownerUserId 名下所有 appId 作为白名单，
// 再由 groupEvents.filterRows 做双键精筛（绝不信任入站传来的 appId）。
async function loadEventRows(coll, user, showAll) {
  const s = scope(user)
  // 归属先查库：入站只带身份原料，绝不因为「传了个 appId」就能读别人的事件。
  // user_bots 里没有该用户的记录时，只允许当前激活机器人，不回退 env / 演示机器人。
  const owned = new Set()
  let hasOwnershipRows = false
  try {
    const bots = await coll('user_bots').find({ ownerUserId: s.ownerUserId }).toArray()
    hasOwnershipRows = bots.length > 0
    for (const b of bots) if (b && b.appId) owned.add(String(b.appId))
  } catch (e) { /* 查库失败按下面的 fail-closed 口径处理 */ }
  const allowed = new Set()
  if (showAll) {
    for (const id of owned) allowed.add(id)
    if (!hasOwnershipRows) allowed.add(s.botAppId)
  } else if (owned.has(s.botAppId) || !hasOwnershipRows) {
    allowed.add(s.botAppId)
  }
  const ids = Array.from(allowed)
  const rows = []
  for (const name of ['webhook_events', 'group_messages']) {
    let list = []
    try {
      list = await coll(name).find({ $or: [{ botAppId: { $in: ids } }, { appId: { $in: ids } }] }).toArray()
    } catch (e) {
      // 内存库 / 旧驱动可能不支持 $in：退化成全表，精筛交给 filterRows 双键兜底
      try { list = await coll(name).find({}).toArray() } catch (e2) { list = [] }
    }
    for (const r of list) if (r) rows.push({ ...r, _src: name })
  }
  return { rows, allowed }
}

async function knownGroupNames(coll, user) {
  const out = Object.create(null)
  try {
    const rows = await coll('known_groups').find(scope(user)).toArray()
    for (const g of rows) {
      const id = String((g && (g.groupOpenid || g.groupId)) || '')
      const nm = String((g && g.name) || '').trim()
      // 占位名「群 · 尾号」不是真名：与小程序 _isFakeGroupName 同口径
      if (id && nm && !groupEvents.isFakeGroupName(nm, id)) out[id] = nm
    }
  } catch (e) { /* 反查失败只影响展示，不影响事件本身 */ }
  return out
}

// QQ 官方 v2 没有「列出机器人所在群」的 API，群资料 /info 也只对白名单机器人开放（11253）。
// 桌面端唯一可验证的真值 = 本地已收到的群事件 + 用户手动填写的群资料，绝不假装能拉平台数据。
function gidOf(payload) {
  const p = payload || {}
  return String(p.groupOpenid || p.groupId || '').trim()
}

// QQ 群头像公共 CDN：键是「群号」（纯数字），不是 group_openid。
// 官方机器人 OpenAPI **不返回群头像**（实测 GET /v2/groups/{openid}/info 只有 7 个字段：
// group_openid/group_name/group_finger_memo/group_class_text/group_tags/group_member_num/union_group_openid），
// 所以群头像只能由用户填一次群号后拼 CDN —— 这里只做格式校验与落库，绝不猜群号。
function groupAvatarCdn(groupNumber) {
  const n = String(groupNumber == null ? '' : groupNumber).replace(/[^0-9]/g, '')
  return n ? 'https://p.qlogo.cn/gh/' + n + '/' + n + '/100' : ''
}

function groupWhere(user, gid) {
  return { ...scope(user), groupOpenid: gid }
}

// 一次查出本机器人的全部群事件 → 按群去重统计「已知成员」+ 提取「入群事件真值」。
// 字段粗筛（$or）+ 归一化精筛（双键）双保险：真库与假库口径一致，绝不把别人的成员算进来。
// 返回 { memberStats, joinInfo }：memberStats=Map 口径 gid->{count}，joinInfo=gid->{joinedAt,invitedByShort,source}。
async function loadGroupEventFacts(coll, user) {
  const s = scope(user)
  const memberStats = Object.create(null)
  const joinInfo = Object.create(null)
  if (!s.botAppId) return { memberStats, joinInfo }
  const rows = []
  for (const name of ['group_messages', 'webhook_events']) {
    let list = []
    try {
      list = await coll(name).find({ $or: [{ botAppId: s.botAppId }, { appId: s.botAppId }] }).toArray()
    } catch (e) { list = [] }
    for (const r of list) {
      if (!r) continue
      const b = String(r.botAppId || ''), a = String(r.appId || '')
      if (b !== s.botAppId && a !== s.botAppId) continue
      if (r.ownerUserId && String(r.ownerUserId) !== s.ownerUserId) continue
      if (String(r.botAppId || r.appId || '') === 'bot_demo_1') continue
      // 「已知成员」只数真实用户说话的事件，出站消息不带作者 openid，别把机器人自己算进去
      if (r.direction && r.direction !== 'in') continue
      rows.push(r)
    }
  }
  const byGroup = groupRegistry.memberOpenidsFromEvents(rows)
  for (const [gid, set] of byGroup) memberStats[gid] = { count: set.size }
  // 入群事件真值：从同一批归属已校验的事件里提取（GROUP_ADD_ROBOT 的官方 timestamp / 拉群人尾号）
  const joins = groupRegistry.groupJoinInfoFromEvents(rows, s.botAppId)
  for (const [gid, v] of joins) joinInfo[gid] = v
  return { memberStats, joinInfo }
}

// 兼容旧调用名：仅取成员统计（守卫 verify-group-admin 等仍在用 loadMemberStats 口径）
async function loadMemberStats(coll, user) {
  const { memberStats } = await loadGroupEventFacts(coll, user)
  return memberStats
}

async function findGroupDoc(coll, user, gid) {
  try { return await coll('known_groups').findOne(groupWhere(user, gid)) }
  catch (e) { return null }
}

// 参考小程序 group.wxml 的「群信息 / 机器人状态」卡：官方 v2 /info、/bot_state
// 属应用级白名单（11253），平台未向本应用开放。桌面端**绝不编造这些值**，
// 只把字段清单连同状态如实下发给前端逐项渲染；真值一律来自本进程收到的群事件。
const GROUP_INFO_PLATFORM_FIELDS = [
  { key: 'group_finger_memo', label: '群简介', state: 'not-available' },
  { key: 'group_class_text', label: '分类', state: 'not-available' },
  { key: 'group_member_num', label: '成员（官方总数）', state: 'not-available' },
  { key: 'group_tags', label: '标签', state: 'not-available' }
]
const GROUP_BOT_PLATFORM_FIELDS = [
  { key: 'member_role', label: '角色', state: 'not-available' },
  { key: 'allow_proactive_msg', label: '主动推送', state: 'not-available' },
  { key: 'recv_msg_setting', label: '接收消息', state: 'not-available' },
  { key: 'joined_at', label: '入群时间（官方）', state: 'not-available' }
]
const PLATFORM_FIELD_REASON = '平台未向本应用开放群资料 / 机器人状态接口（11253 白名单）'

// 单个群的本地事件真值统计：零平台调用、双键精筛、按群 OpenID 精筛。
// 复用 loadMemberStats 的归属口径（绝不把别的机器人 / 别的账号的事件算进来）。
async function localEventStats(coll, user, gid) {
  const s = scope(user)
  const out = {
    total: 0, msg_send: 0, member_add: 0, member_remove: 0,
    bot_add: 0, bot_del: 0, first_at: '', last_at: '', bot_add_at: '',
    source: 'local-events'
  }
  if (!s.botAppId || !gid) return out
  const rows = []
  for (const name of ['group_messages', 'webhook_events']) {
    let list = []
    // 字段粗筛交给下面的双键精筛，兼容内存库 / 旧驱动不支持 $or 的情况
    try { list = await coll(name).find({}).toArray() } catch (e) { list = [] }
    for (const r of list) if (r) rows.push({ ...r, _src: name })
  }
  let minMs = 0, maxMs = 0, botAddMs = 0
  for (const r of rows) {
    const b = String(r.botAppId || ''), a = String(r.appId || '')
    if (b !== s.botAppId && a !== s.botAppId) continue
    if (r.ownerUserId && String(r.ownerUserId) !== s.ownerUserId) continue
    if (String(r.botAppId || r.appId || '') === 'bot_demo_1') continue
    if (groupEvents.groupIdOf(r) !== gid) continue
    const type = groupEvents.eventTypeOf(r)
    if (!type) continue
    const ms = groupEvents.tsMsOf(r)
    out.total++
    if (type === 'MSG_SEND') out.msg_send++
    else if (type === 'ADD') out.member_add++
    else if (type === 'REMOVE') out.member_remove++
    else if (type === 'BOT_ADD') { out.bot_add++; if (ms && (!botAddMs || ms < botAddMs)) botAddMs = ms }
    else if (type === 'BOT_DEL') out.bot_del++
    if (ms) { if (!minMs || ms < minMs) minMs = ms; if (!maxMs || ms > maxMs) maxMs = ms }
  }
  if (minMs) out.first_at = groupEvents.fmtBeijing(minMs)
  if (maxMs) out.last_at = groupEvents.fmtBeijing(maxMs)
  // bot_add_at 是「本进程收到机器人入群事件」的本地时间，不是官方 joined_at
  if (botAddMs) out.bot_add_at = groupEvents.fmtBeijing(botAddMs)
  return out
}

// 事件行的群 OpenID 一律走 groupEvents.groupIdOf（唯一真源），不另造口径。

function profilePayload(doc, known) {
  const p = groupRegistry.displayGroupProfile(doc, known)
  return {
    group_openid: String(doc.groupOpenid || doc.groupId || ''),
    group_name: p.name, name_source: p.nameSource, name_label: p.nameLabel,
    member_count: p.memberCount, member_label: p.memberLabel,
    member_count_source: p.memberCountSource,
    known_member_count: p.knownMemberCount,
    max_member_count: Number(doc.max_member_count || 0) || 0,
    short_id: p.shortId,
    // 群头像与群号：官方接口不返回，来自「群内绑定群号」落库值；空串 = 前端用首字兜底（不编造）
    avatar: String(doc.avatar || ''),
    group_number: String(doc.groupNumber || ''),
    last_seen: doc.lastSeen || null,
    source: 'local-events',
    platform: 'not-available',
    // ㉔ 铁律：应用级未开放必须写「平台未向本应用开放」，不能写成「未获授权」
    platform_hint: '平台未向本应用开放群资料接口（11253），群名与人数来自本地群事件或手动设置。'
  }
}

function regAll(reg) {
  // ── 群列表（等价 group/list）：{ list:[...] }，页面按 alive 过滤去重 ──
  // ⚠️ P3 系统性整改：原实现是 `find({alive:{$ne:false}})` 全表查询，
  //    多用户 / 切换机器人后会把别人的群一并返回（违反双键隔离铁律）。
  reg('group/list', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    const rows = await coll('known_groups').find({ ...scope(user), alive: { $ne: false } }).toArray()
    const { memberStats, joinInfo } = await loadGroupEventFacts(coll, user)
    const list = rows.map(x => {
      const gid = String(x.groupOpenid || x.groupId || x._id || '')
      const known = (memberStats[gid] && memberStats[gid].count) || 0
      const p = groupRegistry.displayGroupProfile(x, known)
      const jf = joinInfo[gid] || {}
      return {
        groupId: x.groupId || x.groupOpenid || x._id,
        groupOpenid: x.groupOpenid || x.groupId || x._id,
        // 群名/人数都带来源标签：占位名标「待命名」，已知成员数绝不冒充群总人数
        name: p.name, nameSource: p.nameSource, nameLabel: p.nameLabel,
        memberCount: p.memberCount, memberCountSource: p.memberCountSource,
        memberLabel: p.memberLabel, knownMemberCount: p.knownMemberCount,
        shortId: p.shortId,
        // 群头像：官方接口不提供，用户填了群号后按公共 CDN 落库；空串=前端用首字占位（不编造）
        avatar: String(x.avatar || ''), groupNumber: String(x.groupNumber || ''),
        // 官方文档 GROUP_ADD_ROBOT 事件真值（本地已落库），脱敏尾号，缺则空串（fail-closed）
        joinedAt: jf.joinedAt || '', invitedByShort: jf.invitedByShort || '', joinInfoSource: jf.source || '',
        alive: x.alive !== false,
        lastActive: x.lastActive !== undefined ? x.lastActive : (x.alive !== false),
        lastSeen: x.lastSeen || null
      }
    })
    return ok(list)
  })

  // ── 群列表同步：从「已收到的群事件」回填 ──
  // 🚨 QQ 官方**没有**「列出机器人所在群」的接口（qqClient.getGroupList 打 /v2/groups 会 610009/11253），
  //    所以这里绝不假装调平台接口：只读本进程已落库的 group_messages / webhook_events，
  //    按 {ownerUserId, botAppId} 双键精筛后登记进 known_groups。
  //    群消息 / 入群事件到达时网关已自动登记，这个 action 主要负责把**历史上已收到**的事件补回来。
  reg('group/sync', async ({ user, coll, payload }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return ok({ added: 0, updated: 0, total: 0, sources: {} },
      '未绑定激活机器人，未同步任何群（fail-closed）')
    const db = { collection: coll }
    const r = await groupRegistry.backfillFromEvents(db, user, String((payload && payload.appId) || user.botAppId))
    const note = r.total === 0
      ? '没有可用的群事件记录。QQ 官方不提供群列表接口：请先在群里 @ 机器人发一条消息（或触发入群事件），平台推送事件后群会自动出现在这里。'
      : ('已从历史事件回填 ' + r.total + ' 个群（新增 ' + r.added + '，更新 ' + r.updated + '）')
    return ok({ added: r.added, updated: r.updated, total: r.total, sources: r.sources,
      note, source: 'local-events' }, note)
  })

  // ── 手动添加群（按群 OpenID 登记）──
  // QQ 官方没有「机器人所在群」列表接口，群只能从事件登记；但已加入却从未向本程序
  // 推送过事件的群（例如机器人被加进群后本程序才上线、或该群始终没触发可捕获事件）
  // 永远不会自动出现。这里提供「粘贴群 OpenID 直接登记」的口子，让用户能把已知的群补进来。
  // 铁律：路径参数走 idSafe 白名单；绝不容忍任意输入拼库；归属只按 {ownerUserId,botAppId}。
  reg('group/add', async ({ user, coll, payload }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return fail('未绑定激活机器人，不能添加群', 403)
    const gid = idSafe(payload && (payload.groupOpenid || payload.groupId), 128)
    if (!gid) return fail('缺少合法的群 OpenID（只允许字母、数字、下划线与连字符）', 400)
    if (!groupRegistry.isRealGroupOpenid(gid)) return fail('群 OpenID 格式不合法（应为长度≥10 的十六进制串）', 400)
    const name = String((payload && payload.name) || '').trim().replace(/[ -<>]/g, ' ').slice(0, 40)
    const doc = groupRegistry.knownGroupDoc(
      { group_openid: gid, group_name: name },
      { ownerUserId: user.uid, botAppId: user.botAppId }, user.botAppId, new Date())
    if (!doc) return fail('无法构造群记录（缺少归属）', 400)
    // 标注来源为手动登记，与事件登记（group-event）区分，便于排查
    doc.source = 'manual'
    doc.nameSource = name ? 'manual' : 'placeholder'
    const where = { ownerUserId: doc.ownerUserId, botAppId: doc.botAppId, groupOpenid: doc.groupOpenid }
    const existing = await coll('known_groups').findOne(where)
    if (existing) {
      // 已登记：本次带了真名且原记录不是手动/平台命名，则补名字；无论如何复活为 alive
      if (name && existing.nameSource !== 'manual' && existing.nameSource !== 'platform') {
        await coll('known_groups').updateOne(where, { $set: { name, nameSource: 'manual', alive: true, lastActive: true, lastSeen: new Date() } })
      } else {
        await coll('known_groups').updateOne(where, { $set: { alive: true, lastActive: true, lastSeen: new Date() } })
      }
      return ok({ groupOpenid: gid, existed: true, name: existing.name || doc.name }, '该群已登记（已刷新为活跃）')
    }
    await coll('known_groups').insertOne(doc)
    return ok({ groupOpenid: gid, existed: false, name: doc.name }, '已添加群：' + doc.name)
  })

  // ── 手动隐藏群（机器人在群里但用户不想看 / 官方探活失败兜底）──
  // 只置 alive=false，不删数据、可逆（重新收到该群事件会自动复活，见 groupRegistry.learnGroup）。
  // 归属三键精筛：只隐藏本机器人登记过的群，绝不跨账号 / 跨机器人写。
  reg('group/hide', async ({ user, coll, payload }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return fail('未绑定激活机器人，不能隐藏群', 403)
    const gid = idSafe(payload.groupOpenid, 128)
    if (!gid) return fail('缺少合法的 group_openid', 400)
    const where = groupWhere(user, gid)
    const doc = await coll('known_groups').findOne(where)
    if (!doc) return { ok: false, code: 404, message: '未找到该群记录（只能隐藏本机器人已登记的群）' }
    await coll('known_groups').updateOne(where, {
      $set: { alive: false, lastActive: false, leftReason: 'hidden-manually', hiddenAt: new Date() }
    })
    return ok({ groupOpenid: gid, hidden: true }, '已隐藏该群（数据保留，收到该群事件会自动恢复显示）')
  })

  // ── 群链路诊断：把「平台没推事件」和「推了但代码丢了」分开 ──
  // 只读，不触发任何发送；前端空态据此给出可执行的下一步，而不是一句空泛的「请同步」。
  reg('group/diagnose', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return ok({ event: groupRegistry.eventDiagnostics(), knownGroups: 0, gateway: null },
      '未绑定激活机器人')
    const diag = groupRegistry.eventDiagnostics()
    let knownGroups = 0
    try {
      knownGroups = await coll('known_groups').countDocuments({ ...scope(user), alive: { $ne: false } })
    } catch (e) { knownGroups = 0 }
    let gateway = null
    try {
      gateway = require('../qqGateway').statusAll().find(s => s.appId === String(user.botAppId)) || null
    } catch (e) { gateway = null }
    return ok({ event: diag, knownGroups, gateway,
      groupMessageEvents: groupRegistry.GROUP_MESSAGE_EVENTS.slice(),
      hint: diag.hint }, diag.hint)
  })

  // ── 群进退事件记录（对齐小程序 group.js 的 events Tab）──
  // 桌面端此前完全漏掉这一块：它不依赖任何 11253 白名单接口，是群管理里唯一
  // 用本地真值就能工作的功能。筛选下推到服务端，避免只看当前页时「成员加」永远为空。
  reg('group/events', async ({ user, coll, payload }) => {
    const g = guard(user); if (g) return g
    const s = scope(user)
    if (!s.botAppId) {
      return ok({ list: [], total: 0, current: 0, _rawTotal: 0, _filteredTotal: 0,
        _botAppId: '', _hint: '未绑定激活机器人，未读取任何事件（fail-closed）' },
      '未绑定激活机器人，未读取任何事件（fail-closed）')
    }
    const p = payload || {}
    const showAll = !!p.showAll
    const { rows, allowed } = await loadEventRows(coll, user, showAll)
    const names = await knownGroupNames(coll, user)
    const r = groupEvents.buildEventResult(rows, {
      allowedAppIds: allowed,
      ownerUserId: s.ownerUserId,
      botAppId: s.botAppId,
      filter: String(p.filter || 'all'),
      size: Number(p.size) || 100,
      showAll,
      groupNames: names
    })
    return ok(r, r._hint || '')
  })

  // ── 群信息：只读本地群资料（群名 / 人数 / 已知成员数 / 来源）──
  // 🚨 旧实现调 GET /v2/groups/{group_openid}：这个端点官方**不存在**，真凭据下必然回
  //    「QQ API /v2/groups/xxx → 不支持的调用」，群详情页会弹错误 toast。
  //    官方 /info 属于白名单机器人能力（11253），普通机器人拿不到群名/人数；
  //    因此这里不假装调平台，返回本地真值 + 如实说明，前端也不再弹失败提示。
  reg('group/info', async ({ user, coll, payload }) => {
    const g = guard(user); if (g) return g
    const gid = gidOf(payload)
    if (!gid) return fail('缺少群 OpenID', 400)
    const doc = await findGroupDoc(coll, user, gid)
    if (!doc) return { ok: false, code: 404, message: '未找到该群记录，请先在群里 @ 机器人发一条消息' }
    const stats = await loadMemberStats(coll, user)
    const events = await localEventStats(coll, user, gid)
    return ok({
      ...profilePayload(doc, (stats[gid] && stats[gid].count) || 0),
      // 「群信息」卡的本地真值：事件首末时间 / 各类事件计数，绝不冒充官方群资料
      event_stats: events,
      platform_fields: GROUP_INFO_PLATFORM_FIELDS.map(f => ({ ...f, reason: PLATFORM_FIELD_REASON }))
    })
  })

  // ── 手动设置群资料（群名 / 人数）：让用户能真正看到群名与人数 ──
  // 归属判权不跨函数：where 固定带 {ownerUserId, botAppId, groupOpenid}，且必须先命中已登记记录。
  // 只允许改本机器人自己登记过的群，绝不按 groupOpenid 全表 update（否则会串改别人的备注）。
  reg('group/profile_set', async ({ user, coll, payload }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return fail('未绑定激活机器人，不能修改群资料', 403)
    const gid = gidOf(payload)
    if (!gid) return fail('缺少群 OpenID', 400)
    const n = groupRegistry.normalizeProfileInput(payload)
    if (n.error) return fail(n.error, 400)
    const doc = await findGroupDoc(coll, user, gid)
    if (!doc) return { ok: false, code: 404, message: '未找到该群记录（只能修改本机器人已登记的群）' }
    const patch = { updatedAt: new Date() }
    if (n.hasName) {
      if (n.name) { patch.name = n.name; patch.nameSource = 'manual' }
      else { patch.name = '群 · ' + groupRegistry.shortGroupId(gid); patch.nameSource = 'placeholder' }
    }
    if (n.hasCount) {
      const platform = Number(doc.platformMemberCount) || 0
      // memberCount 可能被手动值污染：回退时用独立的事件槽位（兼容旧记录）
      const event = String(doc.memberCountSource) === 'manual'
        ? (Number(doc.eventMemberCount) || 0)
        : (Number(doc.memberCount) || 0)
      if (n.clearMemberCount || n.memberCount === 0) {
        // 清空 = 回到自动口径，绝不写「0 人（手动填写）」这种假数据
        patch.manualMemberCount = 0
        patch.platformMemberCount = platform
        patch.memberCount = platform || event
        patch.memberCountSource = platform ? 'platform' : (event ? 'event' : 'unknown')
      } else {
        patch.manualMemberCount = n.memberCount
        patch.memberCount = n.memberCount
        patch.memberCountSource = 'manual'
      }
    }
    await coll('known_groups').updateOne(groupWhere(user, gid), { $set: patch })
    const updated = Object.assign({}, doc, patch)
    const stats = await loadMemberStats(coll, user)
    const p = groupRegistry.displayGroupProfile(updated, (stats[gid] && stats[gid].count) || 0)
    return ok({ groupOpenid: gid, ...p }, '群资料已保存')
  })

  // ── 群头像：官方不提供，只能按「群号」拼公共 CDN（或直接贴图片地址）──
  // 三键归属（ownerUserId + botAppId + groupOpenid），只能改本机器人已登记的群；
  // 无群号/无 URL 一律 fail-closed 报错，绝不写占位图或猜测值。
  reg('group/avatar_set', async ({ user, coll, payload }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return fail('未绑定激活机器人，不能设置群头像', 403)
    const gid = gidOf(payload)
    if (!gid) return fail('缺少群 OpenID', 400)
    const doc = await findGroupDoc(coll, user, gid)
    if (!doc) return { ok: false, code: 404, message: '未找到该群记录（只能设置本机器人已登记的群）' }
    const p = payload || {}
    if (p.clear === true || String(p.clear || '') === '1') {
      await coll('known_groups').updateOne(groupWhere(user, gid),
        { $set: { updatedAt: new Date() }, $unset: { avatar: '', groupNumber: '' } })
      return ok({ groupOpenid: gid, avatar: '', groupNumber: '' }, '群头像已清除，回到首字占位')
    }
    const num = String(p.groupNumber == null ? '' : p.groupNumber).replace(/[^0-9]/g, '')
    const url = String(p.url || '').trim()
    const patch = { updatedAt: new Date() }
    if (num) {
      if (!/^[0-9]{5,12}$/.test(num)) return fail('群号应为 5~12 位数字（QQ 群号，不是 OpenID）', 400)
      patch.avatar = groupAvatarCdn(num)
      patch.groupNumber = num
    } else if (url) {
      if (!/^https?:\/\//i.test(url)) return fail('图片地址必须以 http(s):// 开头', 400)
      patch.avatar = url
      patch.groupNumber = ''
    } else {
      return fail('请填写 QQ 群号，或贴一个 http(s) 图片地址', 400)
    }
    await coll('known_groups').updateOne(groupWhere(user, gid), { $set: patch })
    return ok({ groupOpenid: gid, avatar: patch.avatar, groupNumber: patch.groupNumber || '' }, '群头像已保存')
  })

  // ── 机器人在群内状态：本地判定（收到过该群事件 ⇒ 机器人在群里）──
  // 旧实现打 /v2/groups/{openid}/bot/status，同样是自造路径；官方叫 /bot_state 且属白名单能力。
  reg('group/bot_state', async ({ user, coll, payload }) => {
    const g = guard(user); if (g) return g
    const gid = gidOf(payload)
    const doc = gid ? await findGroupDoc(coll, user, gid) : null
    const events = gid ? await localEventStats(coll, user, gid) : null
    return ok({
      joined: !!(doc && doc.alive !== false),
      mute: false, mute_known: false,
      source: 'local-events',
      last_seen: doc ? (doc.lastSeen || null) : null,
      // 「机器人在本群状态」卡的本地真值：依据 + 事件统计 + 机器人入群事件时间
      joined_basis: doc ? '本进程收到过该群事件' : '本进程未收到过该群事件',
      event_stats: events,
      bot_add_at: events ? events.bot_add_at : '',
      platform_fields: GROUP_BOT_PLATFORM_FIELDS.map(f => ({ ...f, reason: PLATFORM_FIELD_REASON })),
      note: '「已加入」依据：本进程收到过该群事件；禁言状态与角色/主动推送/接收消息/官方入群时间需平台接口，平台未向本应用开放（11253）。'
    })
  })

  // ── 禁言设置读取（官方 /restrict_chat_setting 属 11253 白名单能力）──
  reg('group/mute_get', async ({ user, coll, payload }) => {
    const r = await qq.getMuteSetting(payload.groupOpenid)
    const v = await markLeftIfNotMember(coll, user, payload.groupOpenid, platformResult(r, '读取禁言设置'))
    if (!v.ok) return v
    const setting = v.data || {}
    const ruleMode = setting.mode || 'none'
    return {
      ok: true, code: 0, data: {
        mode: ruleMode,
        memberCount: (setting.members || []).length,
        // 官方文档 global_rule 的定时/周期规则 + members 明细逐字透出（前端可展示，不丢弃）
        schedule_rules: setting.schedule_rules || [],
        recurring_rules: setting.recurring_rules || [],
        members: (setting.members || []).map(m => ({
          memberOpenid: m.member_openid, username: m.username || '未知',
          muteExpireAt: m.mute_expire_at || '', unionOpenid: m.union_openid || ''
        }))
      }
    }
  })

  // ── 全员禁言：官方没有 global_rule 写入接口，按官方 members[] 批量禁言普通成员实现 ──
  // 记录本软件下发过的成员名单（按 owner + botAppId + groupOpenid 隔离），
  // 解除时只处理这份名单，绝不把别人单独设置的禁言一并解除。
  reg('group/mute_global', async ({ user, coll, payload }) => {
    const g = guard(user); if (g) return g
    const gid = idSafe(payload.groupOpenid, 128)
    if (!gid) return fail('群 OpenID 不合法')
    const mode = payload.mode === 'none' ? 'none' : (payload.mode === 'always' ? 'always' : '')
    if (!mode) return fail('官方未提供定时/周期规则写入接口（GET 只能读取 global_rule），不能创建规则')
    const s = scope(user)
    if (!s.botAppId) return fail('未绑定激活机器人，无法设置群禁言')
    const recId = 'gmb_' + s.ownerUserId + '_' + s.botAppId + '_' + gid
    const recCol = coll('group_mute_batches')
    let prev = null
    try { prev = await recCol.findOne({ _id: recId, ...s }) }
    catch (e) { return fail('读取全员禁言记录失败：' + String((e && e.message) || e)) }

    if (mode === 'always') {
      // 真机实测：到期时间不足 5 分钟会被官方判 mute_expire_at 无效。
      const duration = Math.min(30 * 24 * 3600, Math.max(300, parseInt(payload.duration) || 3600))
      const extra = (prev && Array.isArray(prev.memberOpenids)) ? prev.memberOpenids : []
      // 官方 GET /members 属 11253 白名单，很多机器人拿不到；用本地已发言成员作为候选名单，
      // qqClient 逐个下发并跳过群主/管理员/机器人。调用方也可显式传 memberOpenids 覆盖。
      let candidates = Array.isArray(payload.memberOpenids)
        ? [...new Set(payload.memberOpenids.map(String).filter(Boolean))].slice(0, 200) : []
      if (!candidates.length) {
        try {
          const rows = await coll('group_messages').aggregate([
            { $match: { botAppId: s.botAppId, groupOpenid: gid, direction: 'in' } },
            { $group: { _id: '$openid' } }
          ]).toArray()
          candidates = rows.map(r => String(r._id || '')).filter(Boolean).slice(0, 200)
        } catch (e) { return fail('读取本地已发言成员失败：' + String((e && e.message) || e)) }
      }
      // 先落 pending：即使逐个下发中途失败，解除入口仍能清理已生效的部分。
      try {
        await recCol.updateOne({ _id: recId, ...s }, {
          $set: { ...s, groupOpenid: gid, status: 'pending', duration, updatedAt: new Date() },
          $setOnInsert: { createdAt: new Date() }
        }, { upsert: true })
      } catch (e) { return fail('保存全员禁言记录失败：' + String((e && e.message) || e)) }
      const r = await qq.setGlobalMute(gid, 'always', { duration, memberOpenids: candidates, extraMemberOpenids: extra })
      const result = await markLeftIfNotMember(coll, user, gid, platformResult(r, '设置全员禁言'))
      if (!result.ok) return result
      try {
        await recCol.updateOne({ _id: recId, ...s }, {
          $set: {
            memberOpenids: ((r.data && r.data.memberOpenids) || []),
            expireAt: (r.data && r.data.expireAt) || '',
            status: 'success', updatedAt: new Date()
          }
        })
      } catch (e) { return fail('禁言已下发但保存记录失败，请刷新后核对；错误：' + String((e && e.message) || e)) }
      return result
    }

    const ids = (prev && Array.isArray(prev.memberOpenids)) ? prev.memberOpenids : []
    if (!ids.length) return fail('没有本软件设置的全员禁言记录，未解除任何禁言（避免误解除单独禁言）')
    const r = await qq.setGlobalMute(gid, 'none', { memberOpenids: ids })
    const result = await markLeftIfNotMember(coll, user, gid, platformResult(r, '解除全员禁言'))
    if (!result.ok) return result
    try { await recCol.deleteOne({ _id: recId, ...s }) }
    catch (e) { return fail('禁言已解除但清理记录失败，请刷新后核对；错误：' + String((e && e.message) || e)) }
    return result
  })

  // ── 单成员禁言（官方 members[] op=add|update|del，0=del；最长 30 天，≤20）──
  reg('group/mute', async ({ user, coll, payload }) => {
    const r = await qq.muteMember(payload.groupOpenid, payload.memberOpenid, {
      op: payload.op, duration: parseInt(payload.duration) || 0,
      muteExpireAt: payload.muteExpireAt
    })
    return await markLeftIfNotMember(coll, user, payload.groupOpenid, platformResult(r, '发送禁言指令'))
  })

  // ── 欢迎词列表（数据归属 group_welcomes，本地真实数据）──
  reg('group/welcome_list', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    const rows = await coll('group_welcomes').find(scope(user)).toArray()
    return { ok: true, code: 0, data: { list: rows, unclaimedCount: 0 } }
  })

  // ── 欢迎词保存（本地真实写入，双键隔离；不调任何平台接口）──
  // 小程序 group.js 支持欢迎词配置，桌面端此前只有 welcome_list 只读列表。
  // 只允许给自己已登记的群写，绝不按 groupId 全表 upsert。
  reg('group/welcome_save', async ({ user, coll, payload }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return fail('未绑定激活机器人，不能保存欢迎词', 403)
    const gid = gidOf(payload)
    if (!gid) return fail('缺少群 OpenID', 400)
    const text = String((payload && payload.welcomeText) == null ? '' : payload.welcomeText).trim().slice(0, 1000)
    if (!text) return fail('欢迎词不能为空', 400)
    const doc = await findGroupDoc(coll, user, gid)
    if (!doc) return { ok: false, code: 404, message: '未找到该群记录（只能给本机器人已登记的群设置欢迎词）' }
    const where = { ...scope(user), groupOpenid: gid }
    let existing = null
    try { existing = await coll('group_welcomes').findOne(where) } catch (e) { existing = null }
    const patch = { welcomeText: text, enabled: payload.enabled !== false, updatedAt: new Date() }
    if (existing && existing._id) {
      await coll('group_welcomes').updateOne({ ...where, _id: existing._id }, { $set: patch })
      return ok({ ...patch, groupOpenid: gid, created: false }, '欢迎词已更新')
    }
    const row = { ...where, groupId: gid, ...patch, createdAt: new Date() }
    await coll('group_welcomes').insertOne(row)
    return ok({ ...row, created: true }, '欢迎词已保存')
  })

  reg('group/welcome_delete', async ({ user, coll, payload }) => {
    const g = guard(user); if (g) return g
    const gid = gidOf(payload)
    if (!gid) return fail('缺少群 OpenID', 400)
    const where = { ...scope(user), groupOpenid: gid }
    let n = null
    try { n = await coll('group_welcomes').deleteMany(where) } catch (e) { n = null }
    return ok({ deleted: n ? (n.deletedCount || 0) : 0, groupOpenid: gid }, '欢迎词已删除')
  })

  // ── 入群审批列表（官方 /join_request_list 属 11253 白名单能力）──
  reg('group/join_requests', async ({ user, coll, payload }) => {
    // 官方支持 cursor + limit（默认 20 / 最大 50）；此前不传 ⇒ 超过 20 条永远看不到后续申请。
    const cursor = payload && payload.cursor ? String(payload.cursor).trim() : ''
    const limit = payload && payload.limit ? Math.min(50, Math.max(1, parseInt(payload.limit, 10) || 20)) : 20
    const r = await qq.getJoinRequests(payload.groupOpenid, cursor, limit)
    return await markLeftIfNotMember(coll, user, payload.groupOpenid, platformResult(r, '读取入群申请'))
  })

  // ── 入群审批（通过/拒绝）：绝不对无凭据/失败返回 applied:true 的假成功 ──
  // 官方 POST /v2/groups/{gid}/approval_join_request/{mid}（60 QPM，需群管理员身份）。
  reg('group/approve_join', async ({ user, coll, payload }) => {
    const gid = idSafe(payload.groupOpenid, 128)
    const mid = idSafe(payload.memberOpenid, 128)
    if (!gid || !mid) return fail('缺少合法的 group_openid / member_openid', 400)
    //  Fail-closed：非法 op 绝不能静默变成 approve（误放行陌生人入群）。
    if (payload.op !== 'approve' && payload.op !== 'decline') return fail('审批 op 只能是 approve / decline', 400)
    const r = await qq.approveJoinRequest(gid, mid, {
      op: payload.op,
      joinRequestId: payload.joinRequestId,
      rejectReason: payload.rejectReason,
      addToBlacklist: payload.addToBlacklist === true
    })
    return await markLeftIfNotMember(coll, user, gid, platformResult(r, '入群审批'))
  })

  // ── 群成员列表（官方 /members 属内邀能力，11253）──
  reg('group/members', async ({ user, coll, payload }) => {
    const gid = idSafe(payload.groupOpenid, 128)
    if (!gid) return fail('缺少合法的 group_openid', 400)
    const r = await qq.getMemberList(gid, payload.cursor, payload.limit)
    const v = await markLeftIfNotMember(coll, user, gid, platformResult(r, '读取群成员列表'))
    if (!v.ok) return { ok: false, code: v.code, message: v.message }
    const view = toListView('GET /v2/groups/{gid}/members', gid, { ok: true, configured: true, data: v.data.members }, F.MEMBER_FIELDS)
    return { ok: true, code: 0, data: Object.assign({}, view, { next_cursor: v.data.next_cursor || '' }) }
  })

  // ── 群成员详情（官方 /members/{mid}）──
  reg('group/member_detail', async ({ user, coll, payload }) => {
    const gid = idSafe(payload.groupOpenid, 128)
    const mid = idSafe(payload.memberOpenid, 128)
    if (!gid || !mid) return fail('缺少合法的 group_openid / member_openid', 400)
    const r = await qq.getMemberDetail(gid, mid)
    const v = await markLeftIfNotMember(coll, user, gid, platformResult(r, '读取成员详情'))
    if (!v.ok) return { ok: false, code: v.code, message: v.message }
    const denied = F.isPermissionDenied('')
    const fields = F.buildRows(F.MEMBER_FIELDS, v.data || null, true, '')
    return { ok: true, code: 0, data: { memberOpenid: mid, fields, source: 'qq-official-openapi' } }
  })

  // ── 批量移除成员（官方 /batch_remove_members 属内邀能力，11253，30 QPM，≤20）──
  // 文档铁律：官方请求体只有 member_openids，响应 remove_members_result=success 才算真成功；
  // 「同时加入黑名单」不再塞进官方不认的 add_to_member_blacklist，而是移除成功后另调 POST /member_blacklist op=add。
  reg('group/batch_remove', async ({ user, coll, payload }) => {
    const gid = idSafe(payload.groupOpenid, 128)
    if (!gid) return fail('缺少合法的 group_openid', 400)
    const ids = Array.isArray(payload.memberOpenids) ? payload.memberOpenids.map(x => idSafe(x, 128)).filter(Boolean) : []
    if (!ids.length) return fail('请至少提供一个成员 OpenID', 400)
    if (ids.length > 20) return fail('单次最多移除 20 个成员', 400)
    const r = await qq.batchRemoveMembers(gid, ids)
    const v = await markLeftIfNotMember(coll, user, gid, platformResult(r, '批量移除成员'))
    if (!v.ok) return { ok: false, code: v.code, message: v.message }
    // 脱敏：正文/日志禁 openid 全文，只留尾号 4 位
    const tail = (x) => String(x).slice(-4)
    let blacklist = null
    if (payload.addToBlacklist === true) {
      const br = await qq.operateBlacklist(gid, 'add', ids)
      const bv = platformResult(br, '加入黑名单')
      blacklist = bv.ok
        ? { ok: true, fail_openids: ((bv.data && bv.data.fail_openids) || []).map(tail) }
        : { ok: false, message: bv.message }
    }
    return { ok: true, code: 0, data: { remove_members_result: 'success', requested: ids.length, removed_tails: ids.map(tail), blacklist } }
  })

  // ── 群黑名单查询（官方 /member_blacklist 属内邀能力，11253）──
  reg('group/blacklist', async ({ user, coll, payload }) => {
    const gid = idSafe(payload.groupOpenid, 128)
    if (!gid) return fail('缺少合法的 group_openid', 400)
    const r = await qq.getBlacklist(gid, payload.cursor, payload.limit)
    const v = await markLeftIfNotMember(coll, user, gid, platformResult(r, '读取群黑名单'))
    if (!v.ok) return { ok: false, code: v.code, message: v.message }
    const view = toListView('GET /v2/groups/{gid}/member_blacklist', gid, { ok: true, configured: true, data: v.data.users }, F.BLACKLIST_FIELDS)
    return { ok: true, code: 0, data: Object.assign({}, view, { next_cursor: v.data.next_cursor || '' }) }
  })

  // ── 群黑名单操作（加黑 / 移出）：官方 POST /member_blacklist，op=add|del ──
  reg('group/blacklist_op', async ({ user, coll, payload }) => {
    const gid = idSafe(payload.groupOpenid, 128)
    if (!gid) return fail('缺少合法的 group_openid', 400)
    const ids = Array.isArray(payload.memberOpenids) ? payload.memberOpenids.map(x => idSafe(x, 128)).filter(Boolean) : []
    if (!ids.length) return fail('请至少提供一个成员 OpenID', 400)
    if (ids.length > 20) return fail('单次最多操作 20 个成员', 400)
    const op = payload.op === 'del' ? 'del' : 'add'
    const r = await qq.operateBlacklist(gid, op, ids)
    const v = await markLeftIfNotMember(coll, user, gid, platformResult(r, op === 'del' ? '移出黑名单' : '加入黑名单'))
    if (!v.ok) return { ok: false, code: v.code, message: v.message }
    const tail = (x) => String(x).slice(-4)
    const fails = (v.data && v.data.fail_openids) || []
    // 部分失败必须带出，绝不报「全部成功」；文档铁律：成员仍在群中时无法拉黑，失败清单提示先移除再拉黑。
    return { ok: true, code: 0, data: {
      op, requested: ids.length, ok_count: (v.data && v.data.ok_count) || 0,
      fail_openids: fails.map(tail),
      hint: fails.length ? '有 ' + fails.length + ' 个成员操作失败（尾号 ' + fails.map(tail).join('、') + '）：目标成员仍在群中时无法加入黑名单，请先移出群再试' : ''
    } }
  })

  // ── 入群自动审批策略列表（官方 /join_approval_strategy，按创建时间倒序）──
  reg('group/join_strategies', async ({ payload }) => {
    // 查询参数也走白名单门禁，防注入 / 路径穿越（与路径参数同口径）。
    const cursor = idSafe(payload && payload.cursor, 256)
    const limit = idSafe(payload && payload.limit, 16)
    const r = await qq.listJoinApprovalStrategies(cursor || undefined, limit || undefined)
    const v = platformResult(r, '读取审批策略')
    if (!v.ok) return { ok: false, code: v.code, message: v.message }
    const view = toListView('GET /v2/groups/join_approval_strategy', '全局', { ok: true, configured: true, data: v.data.strategies }, F.JOIN_APPROVAL_STRATEGY_FIELDS)
    return { ok: true, code: 0, data: Object.assign({}, view, { next_cursor: v.data.next_cursor || '' }) }
  })

  // ── 创建入群自动审批策略（官方 POST /join_approval_strategy）──
  reg('group/join_strategy_create', async ({ payload }) => {
    const body = {
      groupOpenids: Array.isArray(payload.groupOpenids) ? payload.groupOpenids.map(x => idSafe(x, 128)).filter(Boolean) : [],
      groupIds: Array.isArray(payload.groupIds) ? payload.groupIds.map(String) : [],
      isEnable: payload.isEnable, expireAt: payload.expireAt, remark: payload.remark
    }
    if (!body.groupOpenids.length && !body.groupIds.length) return fail('groupOpenids 与 groupIds 至少填一个', 400)
    if (body.groupOpenids.length && body.groupIds.length) return fail('groupOpenids 与 groupIds 互斥，不能同时填写（官方会直接报错）', 400)
    if (body.groupOpenids.length > 100 || body.groupIds.length > 100) return fail('官方限制单策略最多关联 100 个群', 400)
    const r = await qq.createJoinApprovalStrategy(body)
    return platformResult(r, '创建审批策略')
  })

  // ── 修改入群自动审批策略（官方 PATCH /join_approval_strategy/{id}）──
  reg('group/join_strategy_update', async ({ payload }) => {
    const sid = idSafe(payload.strategyId, 128)
    if (!sid) return fail('缺少合法的 strategy_id', 400)
    const ga = payload.groupAction || {}
    const groupAction = {
      op: ga.op,
      groupOpenids: Array.isArray(ga.groupOpenids) ? ga.groupOpenids.map(x => idSafe(x, 128)).filter(Boolean) : [],
      groupIds: Array.isArray(ga.groupIds) ? ga.groupIds.map(String) : []
    }
    const r = await qq.updateJoinApprovalStrategy(sid, { isEnable: payload.isEnable, expireAt: payload.expireAt, remark: payload.remark, groupAction })
    return platformResult(r, '修改审批策略')
  })

  // ── 删除入群自动审批策略（官方 DELETE /join_approval_strategy/{id}）──
  reg('group/join_strategy_delete', async ({ payload }) => {
    const sid = idSafe(payload.strategyId, 128)
    if (!sid) return fail('缺少合法的 strategy_id', 400)
    const r = await qq.deleteJoinApprovalStrategy(sid)
    return platformResult(r, '删除审批策略')
  })

  // ── 手动执行入群自动审批策略（官方 POST /join_approval_strategy/{id}/execute）──
  reg('group/join_strategy_execute', async ({ payload }) => {
    const sid = idSafe(payload.strategyId, 128)
    if (!sid) return fail('缺少合法的 strategy_id', 400)
    const r = await qq.executeJoinApprovalStrategy(sid)
    return platformResult(r, '执行审批策略')
  })

  // ── 修改策略白名单号码（官方 POST /join_approval_strategy/{id}/whitelist_users）──
  reg('group/join_strategy_whitelist', async ({ payload }) => {
    const sid = idSafe(payload.strategyId, 128)
    if (!sid) return fail('缺少合法的 strategy_id', 400)
    const ids = Array.isArray(payload.whitelistUsers) ? payload.whitelistUsers.map(String) : []
    if (!ids.length) return fail('请至少提供一个 QQ 号码', 400)
    if (ids.length > 10000) return fail('单次最多 10000 个号码', 400)
    const r = await qq.setStrategyWhitelist(sid, payload.op === 'del' ? 'del' : 'add', ids)
    return platformResult(r, '修改策略白名单')
  })

  // ── 撤回群消息（官方 DELETE /v2/groups/{gid}/messages/{mid}，10 QPS）──
  // 官方文档铁律：
  //   · 发送超过 2 分钟的消息不可撤回（上层不预判发送时间，如实交给官方 40064004 判定，不编造本地窗口）；
  //   · 群管理员可撤自己+普通成员消息（成员消息 ID 取群事件 GROUP_AT_MESSAGE_CREATE/GROUP_MESSAGE_CREATE 的 d.id）；
  //   · 普通成员只能撤自己发的消息（ID 取发送接口响应）。权限不足官方回 40062003。
  //   · message_id / group_openid 必须过 idSafe 白名单，防路径穿越；官方 4 码由 hintOf 翻人话。
  reg('group/recall', async ({ user, coll, payload }) => {
    const gid = idSafe(payload.groupOpenid, 128)
    const mid = idSafe(payload.messageId, 128)
    if (!gid || !mid) return fail('缺少合法的 group_openid / message_id', 400)
    const r = await qq.recallGroupMessage(gid, mid)
    return await markLeftIfNotMember(coll, user, gid, platformResult(r, '撤回群消息'))
  })

  // ── 群聊消息（本地真值：网关入站落库的 group_messages）──
  // 桌面「消息」页的群聊会话用它渲染聊天记录。QQ 官方没有「拉取群历史消息」的开放接口，
  // 所以这里只回本进程真实收到过的消息（direction=in），绝不编造、绝不拿演示数据填充。
  // 归属只按 {botAppId, groupOpenid}：group_messages 由网关写入时只带 botAppId/appId，
  // 没有 ownerUserId，因此不能按 ownerUserId 过滤（否则永远空），但仍必须命中当前激活机器人。
  reg('group/messages', async ({ user, coll, payload }) => {
    const g = guard(user); if (g) return g
    const gid = gidOf(payload)
    if (!gid) return fail('缺少群 OpenID', 400)
    const botAppId = String((user && user.botAppId) || '')
    if (!botAppId) {
      return ok({ list: [], total: 0, _hint: '未绑定激活机器人，未读取任何群消息（fail-closed）' },
        '未绑定激活机器人，未读取任何群消息（fail-closed）')
    }
    let rows = []
    try { rows = await coll('group_messages').find({ botAppId }).toArray() } catch (e) { rows = [] }
    const scoped = rows.filter(r => String(r.groupOpenid || '') === gid)
    const timeOf = r => {
      const t = r && (r.createdAt || r._createTime || r.time || r.sendTime)
      const n = t ? new Date(t).getTime() : 0
      return Number.isFinite(n) ? n : 0
    }
    scoped.sort((a, b) => timeOf(a) - timeOf(b))
    const limit = Math.min(Math.max(Number((payload || {}).limit) || 60, 1), 200)
    const list = scoped.slice(-limit).map(r => ({
      id: String(r.msgId || r._id || r.id || ''),
      // 撤回真源：官方 message_id 在落库时存为 msgId（发送回执 / 群事件 d.id 都是它）。
      // 单列一个 messageId 给桌面气泡用，避免从本地 id 猜哪个是官方 ID；
      // 入站消息没有 msgId 时留空 ⇒ 前端不显示撤回按钮，fail-closed。
      messageId: String(r.msgId || ''),
      // 官方文档：发送超过 2 分钟不可撤回（group/recall 仍交由官方 40064004 终判）。
      // 这里只做「按钮是否可点」的本地预判，绝不冒充官方判定结果。
      _canRecall: r.direction === 'out' && !!r.msgId && (Date.now() - timeOf(r)) <= 120000,
      direction: r.direction === 'out' ? 'out' : 'in',
      openid: String(r.openid || r.userId || ''),
      name: String(r.nickname || r.memberNickname || ''),
      avatar: String(r.avatar || ''),
      content: String(r.cleanContent || r.content || ''),
      rawType: String(r.rawType || ''),
      imageUrl: String(r.imageUrl || ''),
      // 真富媒体（msg_type=7）的本地可展示副本：QQ 端有原件，桌面端只能靠这份留档
      // 才能把图片/语音/视频显示出来（官方没有拉取历史消息接口）。老记录 ⇒ null。
      mediaPreview: r.mediaPreview || null,
      // 这条群回复的内联键盘与正文形态：桌面群消息页按它渲染按钮，和 QQ 端保持同一条消息同一种样子。
      // 老记录没有该字段 ⇒ null，前端按「没有按钮」处理。
      keyboard: r.keyboard || null,
      msgType: String(r.msgType || ''),
      time: timeOf(r) ? new Date(timeOf(r)).toISOString() : ''
    }))
    return ok({
      list, total: scoped.length,
      _hint: scoped.length ? '' : '本地暂无该群消息：QQ 官方不提供群历史消息接口，机器人收到群消息后才会落库'
    })
  })

  // ── 发送群消息 ──
  // msg_id 必须来自收到的群消息事件：带上才是被动回复，不带会算主动消息（每日限额）。
  // msgType='markdown' 走官方 msg_type=2：content 必须留空、正文放 markdown.content（否则 22006）。
  reg('group/send_message', async ({ user, coll, payload }) => {
    const t = String((payload && payload.msgType) || 'text')
    const r = t === 'markdown'
      ? await qq.sendGroupMessage(payload.groupOpenid, { markdown: String(payload.content || ''), msgId: payload.msgId })
      : await qq.sendGroupMessage(payload.groupOpenid, payload.content, t, payload.msgId)
    return await markLeftIfNotMember(coll, user, payload.groupOpenid, platformResult(r, '发送群消息'))
  })
}

module.exports = { regAll, isBotNotInGroupError, markLeftIfNotMember }
