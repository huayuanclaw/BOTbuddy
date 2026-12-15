// 群事件登记 + 群消息清洗 + 入站事件诊断（单一真源）。
//
// 为什么必须单独有它（2026-11-06 实测三个现象同源）：
//   ① 私聊能回、群里 @ 不回、群列表空 —— 不是凭据问题（网关 online、intents 含 1<<25），
//      而是「群这条链路从来没被接上」：
//      · 桌面端只认 GROUP_AT_MESSAGE_CREATE，QQ 实际也下发 GROUP_MESSAGE_CREATE
//        （项目 main.py:133 已注释并双注册、小程序 message_parse.js 同样兼容）→ 群事件被静默丢弃；
//      · 群消息 content 带 <@!openid> / @机器人名 前缀，桌面端命令匹配没清洗 → 即使收到也匹配不到；
//      · known_groups 全服务端零写入路径（只有 db.js 里 3 条 bot_demo_1 演示种子，
//        被 {ownerUserId,botAppId} 双键过滤成 0），而前端提示的「去群工具同步群列表」
//        对应的 group/sync 根本不存在。
//   ② QQ 官方**没有**「列出机器人所在群」的 API（/v2/groups 返回 610009/11253），
//      所以群列表只能像小程序端 recordKnownGroup 一样，从**已收到的群事件**里登记。
//
// 铁律：
//   · 归属只按服务端查库得到的 {ownerUserId, botAppId}，缺任一不写（fail-closed）；
//     绝不回退 env / bot_demo_1 / 演示群。
//   · 群真值只存 group_openid，绝不编造群名（无群名时用带尾号的占位并标 nameSource）。
//   · 诊断记录只留事件类型与脱敏尾号，不落 content / token / openid 全文。

'use strict'

// 官方群 @ 消息事件有两个名字：公域/私域版本差异，QQ 实测两者都会下发。
// 参考：main.py「QQ 实际下发的群 @ 消息事件名也可能是 GROUP_MESSAGE_CREATE」、
//       cloudfunctions/qq-bot-webhook/message_parse.js 头部事件清单。
const GROUP_MESSAGE_EVENTS = ['GROUP_AT_MESSAGE_CREATE', 'GROUP_MESSAGE_CREATE']

// 带 group_openid 的群生命周期事件：即使没有正文，也足以证明机器人在该群。
const GROUP_LIFECYCLE_EVENTS = [
  'GROUP_ADD_ROBOT', 'GROUP_DEL_ROBOT',
  'GROUP_MEMBER_ADD', 'GROUP_MEMBER_REMOVE'
]

// 其它也带 group_openid 的群事件（收到即登记，但不进入回复链）
const GROUP_OTHER_EVENTS = ['GROUP_MSG_REJECT', 'GROUP_MSG_RECEIVE']

function isGroupMessageEvent(t) {
  return GROUP_MESSAGE_EVENTS.indexOf(String(t || '')) >= 0
}
function isGroupLifecycleEvent(t) {
  return GROUP_LIFECYCLE_EVENTS.indexOf(String(t || '')) >= 0
}
function isGroupRelatedEvent(t) {
  const s = String(t || '')
  return isGroupMessageEvent(s) || isGroupLifecycleEvent(s) || GROUP_OTHER_EVENTS.indexOf(s) >= 0
}

// QQ 群 @ 消息的 content 形态（三种都实测出现过）：
//   "<@!9688C30E...> 帮助" / "[@花卉小助手] 帮助" / "@花卉小助手 帮助"
// replyEngine.normalize 只剔 <@!\d+>（纯数字），碰到十六进制 openid 完全剔不掉 ⇒
// 「帮助」匹配不上 → 群里已读不回。这里在进入回复链之前统一清洗。
// 只删「开头/任意位置的 @ 提及标签」，不碰正文里的 @，也不误删纯 "@xxx" 一条消息。
function cleanGroupContent(raw) {
  let t = String(raw == null ? '' : raw)
  t = t.replace(/<@!?[^>]+>\s*/g, ' ')
  t = t.replace(/\[@[^\]]+\]\s*/g, ' ')
  t = t.replace(/[\u200b-\u200d\ufeff]/g, '')
  t = t.replace(/\s+/g, ' ').trim()
  // 开头纯文本 @昵称：必须后面还有正文才删（"@机器人" 单独一条不误删成空串）
  const m = /^[@＠]\S+\s+(.+)$/.exec(t)
  if (m) t = m[1]
  return t.trim()
}

// 群真值：只认事件体里的官方字段，缺就返回 ''（fail-closed，绝不猜）
function groupOpenidFrom(d) {
  const x = d || {}
  return String(x.group_openid || x.groupOpenid || x.group_id || x.groupId || '').trim()
}

// 群 openid 太长且属于用户隐私：界面只展示尾号（日志同口径，绝不落整串）
function shortGroupId(gid) {
  const s = String(gid || '').trim()
  return s.length > 8 ? s.slice(-6) : s
}

// 粗筛：排除 db.js 演示种子那种 g_10001 假 id，避免把演示群回填进真实机器人。
// 不硬编码演示机器人名，只按 id 形态判断（QQ 真实 group_openid 是长十六进制串）。
function isRealGroupOpenid(gid) {
  const s = String(gid || '').trim()
  return s.length >= 10 && !/^(g|group|demo)[_-]?\d{1,8}$/i.test(s)
}

// 构造 known_groups 文档。字段名对齐 actions/groups.js 的 group/list 读取口径：
//   groupId / groupOpenid / name / memberCount / alive / lastActive
function knownGroupDoc(d, scope, appId, now) {
  const gid = groupOpenidFrom(d)
  if (!gid || !scope || !scope.ownerUserId || !scope.botAppId) return null
  // QQ 群事件绝大多数不带群名；少数入群/机器人事件可能塞在 group_info / group 里，尽力取，
  // 取不到绝不编造（用带尾号的占位 + nameSource 标注，前端提示可手动命名）。
  const realName = String((d && (d.group_name || d.groupName || d.name ||
    (d.group_info && d.group_info.group_name) || (d.group && d.group.name))) || '').trim()
  const short = shortGroupId(gid)
  const eventCount = Number((d && (d.member_count || d.memberCount)) || 0) || 0
  return {
    ownerUserId: String(scope.ownerUserId),
    botAppId: String(scope.botAppId),
    appId: String(appId || scope.botAppId || ''),
    groupOpenid: gid,
    groupId: gid,
    // 绝不编造群名：拿不到就用带尾号的占位并如实标注来源，前端可提示改名
    name: realName || ('群 · ' + short),
    nameSource: realName ? 'event' : 'placeholder',
    memberCount: eventCount,
    memberCountSource: eventCount ? 'event' : 'unknown',
    // 独立槽位：手动填写 / 平台群资料 / 事件自带互不污染，清空手动值能精确回退
    eventMemberCount: eventCount,
    manualMemberCount: 0,
    platformMemberCount: 0,
    alive: true,
    lastActive: true,
    lastSeen: now || new Date(),
    registeredAt: now || new Date(),
    createdAt: now || new Date(),
    source: 'group-event'
  }
}

// 从历史事件行里提取真实群 id（纯函数，供 group/sync 回填，守卫可 vm 真跑）。
// 行来源：group_messages（网关落库，groupOpenid 字段）、webhook_events（d.group_openid）。
function collectGroupIdsFromEvents(rows) {
  const out = []
  const seen = Object.create(null)
  const list = Array.isArray(rows) ? rows : []
  for (const r of list) {
    if (!r) continue
    const gid = groupOpenidFrom(r) || groupOpenidFrom(r.d)
    if (!isRealGroupOpenid(gid) || seen[gid]) continue
    // 演示数据归属直接排除：绝不把 bot_demo 的群回填给真实机器人
    if (String(r.botAppId || '') === 'bot_demo_1') continue
    seen[gid] = true
    out.push({
      groupOpenid: gid,
      name: String((r.d && (r.d.group_name || r.d.groupName)) || r.group_name || r.name || '').trim(),
      memberCount: Number((r.d && r.d.member_count) || r.memberCount || 0) || 0,
      seenAt: r.createdAt || r.receivedAt || r._createTime || null
    })
  }
  return out
}

/* ── 群「已知成员数」：从已收到的事件里去重统计，绝不冒充群总人数 ──
 * QQ 官方 v2 没有给普通机器人用的「群总人数」接口（/members 是 11253 白名单能力）。
 * 但每条群消息事件的 author.member_openid、成员增减事件的 member_openid 都是真实的，
 * 按群去重后得到一个可验证的下界；界面明确写「已知 N 人」，不写「共 N 人」。
 * 返回 Map<groupOpenid, Set<openid>>，纯函数，守卫可 vm 真跑。 */
function memberOpenidsFromEvents(rows) {
  const byGroup = new Map()
  const list = Array.isArray(rows) ? rows : []
  for (const r of list) {
    if (!r) continue
    if (String(r.botAppId || '') === 'bot_demo_1') continue
    const d = r.d || {}
    const gid = groupOpenidFrom(r) || groupOpenidFrom(d)
    if (!isRealGroupOpenid(gid)) continue
    const author = d.author || r.author || {}
    const candidates = [
      r.memberOpenid, r.openid, d.member_openid, d.memberOpenid,
      author.member_openid, author.user_openid, author.id,
      d.user_openid, d.op_member_openid
    ]
    let set = byGroup.get(gid)
    if (!set) { set = new Set(); byGroup.set(gid, set) }
    for (const c of candidates) {
      const id = String(c || '').trim()
      // 机器人自己 / 群 id / 过短的脏值不算成员
      if (id.length < 6 || id === gid) continue
      set.add(id)
    }
  }
  return byGroup
}

/* ── 入群事件真值（官方 GROUP_ADD_ROBOT 事件）──
 * 官方文档 group_add_robot：事件体 d 含 timestamp（Unix 秒）、op_member_openid（谁拉机器人进群）、
 * union_group_openid。这些字段本地已整包落在 webhook_events.d，但群列表此前完全没用。
 * 这里从事件行提取：joinedAt（北京时间，官方秒级 timestamp 优先，退化用本地接收时间）、
 * invitedByShort（拉群人脱敏尾号，绝不落 openid 全文）、source。
 * 纯函数，守卫可 vm 真跑；botAppId 传入时函数内部也做归属过滤（判权不跨函数），
 * 与调用方 loadGroupEventFacts 的双键精筛双保险。 */
function groupJoinInfoFromEvents(rows, botAppId) {
  const byGroup = new Map()
  const list = Array.isArray(rows) ? rows : []
  const wantBot = String(botAppId || '').trim()
  for (const r of list) {
    if (!r) continue
    if (String(r.botAppId || '') === 'bot_demo_1') continue
    // 归属兜底：传入 botAppId 时 botAppId/appId 都不匹配就跳过，绝不跨机器人取事件
    const b = String(r.botAppId || ''), a = String(r.appId || '')
    if (wantBot && b !== wantBot && a !== wantBot) continue
    const d = r.d || {}
    const gid = groupOpenidFrom(r) || groupOpenidFrom(d)
    if (!isRealGroupOpenid(gid)) continue
    // 只认机器人入群事件（GROUP_ADD_ROBOT 官方名 / group_add kind / 已归一 BOT_ADD）
    const t = String(r.t || r.type || '').toUpperCase()
    const kind = String(r.kind || '').toLowerCase()
    const isBotAdd = t === 'GROUP_ADD_ROBOT' || t === 'BOT_ADD' || t === 'GROUP_ADD' || kind === 'group_add'
    if (!isBotAdd) continue
    // 官方秒级 timestamp 优先；无则退化用本地接收时间（receivedAt/createdAt）
    let ms = 0
    const ts = d.timestamp
    if (ts != null && ts !== '') {
      const n = Number(ts)
      if (isFinite(n) && n > 0) ms = n < 1e12 ? n * 1000 : n
      else { const pd = Date.parse(String(ts)); if (isFinite(pd)) ms = pd }
    }
    if (!ms) {
      const local = r.receivedAt || r.createdAt || r._createTime
      const pd = local instanceof Date ? local.getTime() : Date.parse(String(local || ''))
      if (isFinite(pd) && pd > 0) ms = pd
    }
    // op_member_openid 只留尾号脱敏，绝不落全文（项目铁律：正文/日志禁 openid）
    const op = String(d.op_member_openid || '').trim()
    const invitedShort = op.length >= 6 ? ('尾号 ' + op.slice(-4).toUpperCase()) : ''
    const prev = byGroup.get(gid)
    // 同一群取最早一次入群（首次），时间越早越优先；已有更早的则保留
    if (prev && prev._ms && ms && ms >= prev._ms) continue
    const joinedAt = ms ? fmtBj(ms) : ''
    byGroup.set(gid, {
      joinedAt: joinedAt || (prev && prev.joinedAt) || '',
      invitedByShort: invitedShort || (prev && prev.invitedByShort) || '',
      source: ms ? 'group-add-event' : 'group-add-event-no-time',
      _ms: ms || (prev && prev._ms) || 0
    })
  }
  // 剥掉内部排序字段，对外只暴露可展示字段
  const out = new Map()
  for (const [gid, v] of byGroup) out.set(gid, { joinedAt: v.joinedAt, invitedByShort: v.invitedByShort, source: v.source })
  return out
}

// 北京时间格式化（与 groupEvents.fmtBeijing 同口径；此处内联保持零依赖）
function fmtBj(ms) {
  if (!ms || !isFinite(ms)) return ''
  const bj = new Date(ms + 8 * 3600000)
  if (isNaN(bj.getTime())) return ''
  const p = n => String(n).padStart(2, '0')
  return bj.getUTCFullYear() + '-' + p(bj.getUTCMonth() + 1) + '-' + p(bj.getUTCDate()) +
    ' ' + p(bj.getUTCHours()) + ':' + p(bj.getUTCMinutes())
}

/* ── 群资料展示口径（单一真源）──
 * 优先级：手动填写 > 平台群资料 > 事件自带 > 已知成员数 > 「平台未提供」。
 * 每层都带来源标签，前端照抄显示，绝不把「已知 3 人」伪装成「共 3 人」。 */
function displayGroupProfile(doc, knownMemberCount) {
  const g = doc || {}
  const gid = String(g.groupOpenid || g.groupId || '')
  const short = shortGroupId(gid)
  const name = String(g.name || '').trim() || ('群 · ' + short)
  const nameSource = String(g.nameSource || 'placeholder')
  const manual = Number(g.manualMemberCount) || 0
  const platform = Number(g.platformMemberCount) || 0
  const event = Number(g.memberCount) || 0
  const known = Number(knownMemberCount) || 0
  const source = String(g.memberCountSource || 'unknown')
  let memberCount = 0, memberCountSource = 'none', memberLabel = '平台未提供'
  if (source === 'manual' && manual > 0) {
    memberCount = manual; memberCountSource = 'manual'; memberLabel = manual + ' 人（手动填写）'
  } else if (source === 'platform' && platform > 0) {
    memberCount = platform; memberCountSource = 'platform'; memberLabel = platform + ' 人（平台群资料）'
  } else if (source === 'event' && event > 0) {
    memberCount = event; memberCountSource = 'event'; memberLabel = event + ' 人（事件）'
  } else if (known > 0) {
    // 只是下界：明确写「已知」，并把真实统计值放进独立字段
    memberCount = known; memberCountSource = 'local-events'; memberLabel = '已知 ' + known + ' 人'
  }
  return {
    name, nameSource, shortId: short,
    memberCount, memberCountSource, memberLabel,
    knownMemberCount: known,
    nameLabel: nameSource === 'manual' ? '手动命名'
      : nameSource === 'event' ? '事件群名'
        : nameSource === 'platform' ? '平台群名' : '待命名'
  }
}

/* ── 手动群资料输入校验（前后端同一口径）──
 * name 传空字符串 = 恢复自动占位名；memberCount 传空字符串 = 清除手动人数，回到已知成员数。
 * 非法输入一律拒绝，绝不往库里写 NaN / 负数 / 超长 HTML。 */
function normalizeProfileInput(payload) {
  const p = payload || {}
  const hasName = Object.prototype.hasOwnProperty.call(p, 'name')
  const hasCount = Object.prototype.hasOwnProperty.call(p, 'memberCount')
  let name = String(p.name == null ? '' : p.name).replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, 40)
  let memberCount = 0
  let clearMemberCount = false
  let error = ''
  if (hasCount) {
    const s = String(p.memberCount == null ? '' : p.memberCount).trim()
    if (s === '') clearMemberCount = true
    else if (!/^\d{1,6}$/.test(s)) error = '群人数必须是 0～999999 的整数'
    else {
      memberCount = parseInt(s, 10)
      if (memberCount > 100000) error = '群人数不能超过 100000'
    }
  }
  if (hasName && !name) name = '' // 允许清空 → 恢复占位名
  return { hasName, hasCount, name, memberCount, clearMemberCount, error }
}

/* ── 归属解析（服务端查库，绝不信任入站传参）──
 * 🚨 这里**故意不做缓存**：群登记是低频写操作，而缓存会掩盖「机器人被删除 / 换主」，
 *    一旦归属失效仍按旧值写 known_groups，就会落一条串号记录（守卫 B7 抓到过）。
 *    铁律：判权不跨函数，每次都现查库。 */
async function resolveScope(db, appId) {
  const key = String(appId || '')
  if (!key) return null
  let row = null
  try { row = await db.collection('user_bots').findOne({ appId: key }) } catch (e) { row = null }
  if (!row) return null
  const s = {
    ownerUserId: String(row.ownerUserId || ''),
    botAppId: String(row.botAppId || row.appId || key)
  }
  // 缺归属 ⇒ 不写一条无主记录（否则全站可见，违反双键隔离）
  if (!s.ownerUserId || !s.botAppId) return null
  return s
}

/* ── 入站事件诊断：区分「平台没推」还是「代码丢了」──
 * 不落 content / openid 全文，只留事件类型计数与群 id 尾号。 */
const MAX_PROBE = 60
const _probe = { total: 0, byType: Object.create(null), groupEvents: 0, lastGroupAt: null, lastEventAt: null, recent: [] }

function noteEvent(t, d) {
  const type = String(t || 'unknown')
  const gid = groupOpenidFrom(d)
  const now = new Date()
  _probe.total++
  _probe.byType[type] = (_probe.byType[type] || 0) + 1
  _probe.lastEventAt = now.toISOString()
  if (isGroupRelatedEvent(type)) {
    _probe.groupEvents++
    _probe.lastGroupAt = now.toISOString()
  }
  _probe.recent.unshift({
    t: type,
    at: now.toISOString(),
    group: gid ? gid.slice(-6) : '',
    isGroup: isGroupRelatedEvent(type)
  })
  if (_probe.recent.length > MAX_PROBE) _probe.recent.length = MAX_PROBE
}

function eventDiagnostics() {
  return {
    total: _probe.total,
    byType: Object.assign({}, _probe.byType),
    groupEvents: _probe.groupEvents,
    lastGroupAt: _probe.lastGroupAt,
    lastEventAt: _probe.lastEventAt,
    recent: _probe.recent.slice(0, 20),
    // 结论要如实：收到 0 条群事件时，问题在平台侧而不是本程序
    hint: _probe.groupEvents === 0
      ? '本进程尚未收到任何群事件：请确认机器人已发布上线、该群在沙箱白名单内、且开放平台已开通「群聊@消息」权限；平台不推事件时程序无法凭空列出群。'
      : '已收到群事件，群列表由这些事件自动登记；若群里仍不回复，请检查事件类型是否在兼容清单内。'
  }
}

function resetEventProbe() {
  _probe.total = 0
  _probe.byType = Object.create(null)
  _probe.groupEvents = 0
  _probe.lastGroupAt = null
  _probe.lastEventAt = null
  _probe.recent = []
}

/* ── 幂等登记：按 {ownerUserId, botAppId, groupOpenid} 自然键 upsert ──
 * 不用 _id 更新（小程序端踩过：32 位 _id 更新可能静默不生效）。*/
async function learnGroup(db, d, scope, appId, opts) {
  const o = opts || {}
  const doc = knownGroupDoc(d, scope, appId, o.now)
  if (!doc) return { registered: false, reason: 'NO_SCOPE_OR_GROUP_OPENID' }
  const where = {
    ownerUserId: doc.ownerUserId,
    botAppId: doc.botAppId,
    groupOpenid: doc.groupOpenid
  }
  try {
    const coll = db.collection('known_groups')
    const existing = await coll.findOne(where)
    if (existing) {
      const patch = {
        lastSeen: doc.lastSeen,
        // lastActive 必须与 alive 同口径：退群事件（GROUP_DEL_ROBOT）到达时 alive=false，
        // 旧实现写死 true ⇒ 库里出现 alive:false 但 lastActive:true 的脏数据（真库已有 2 条），
        // 前端状态列读 lastActive ⇒ 退群群仍显示「活跃」。统一按本次事件的存活判定。
        lastActive: o.alive !== false,
        alive: o.alive !== false,
        // 事件里带了真名才覆盖占位名；手动命名 / 平台群名优先级最高，不被事件占位名覆盖
        appId: doc.appId
      }
      if (doc.nameSource === 'event' && existing.nameSource !== 'manual' && existing.nameSource !== 'platform') {
        patch.name = doc.name
        patch.nameSource = 'event'
      }
      if (doc.memberCount && existing.memberCountSource !== 'manual' && existing.memberCountSource !== 'platform') {
        patch.memberCount = doc.memberCount
        patch.memberCountSource = 'event'
      }
      if (doc.memberCount) patch.eventMemberCount = doc.memberCount
      await coll.updateOne(where, { $set: patch })
      return { registered: false, updated: true, groupOpenid: doc.groupOpenid, reason: 'EXISTS' }
    }
    if (o.alive === false) doc.alive = false
    await coll.insertOne(doc)
    return { registered: true, updated: false, groupOpenid: doc.groupOpenid, reason: 'INSERTED' }
  } catch (e) {
    return { registered: false, reason: 'DB_ERROR:' + String((e && e.message) || e).slice(0, 120) }
  }
}

// 网关 / webhook 共用的入口：任何群相关事件到达即登记（含入群、退群、成员变动）。
// 不涉及回复，放在 handleIncoming 最前面、任何 return 之前。
async function handleGroupPresence(db, cred, t, d, scopeOverride) {
  const type = String(t || '')
  if (!isGroupRelatedEvent(type)) return null
  const gid = groupOpenidFrom(d)
  if (!gid || !isRealGroupOpenid(gid)) return { registered: false, reason: 'NO_REAL_GROUP_OPENID' }
  const scope = scopeOverride || await resolveScope(db, cred && cred.appId)
  if (!scope) return { registered: false, reason: 'NO_SCOPE' }
  const alive = type !== 'GROUP_DEL_ROBOT'
  return learnGroup(db, Object.assign({}, d, { group_openid: gid }), scope, cred && cred.appId, { alive })
}

/* ── WS 网关事件明细落库（「进退事件记录」的真实数据源）──
 * 网关此前只 noteEvent + 登记 known_groups，非消息类群事件（成员加/退、机器人进退、
 * 消息开关）从不落库 ⇒ 桌面端若走 WS 网关而非 HTTP 回调，进退记录里只剩「群发言」，
 * 8 个筛选按钮有 6 个永远是空的。这里把它们写进 webhook_events，与回调路径同口径：
 *   · 归属只按 resolveScope 查库，缺 ownerUserId/botAppId 不写（fail-closed）；
 *   · _id 用平台事件 id / 官方 timestamp 做幂等，断线重放不会刷屏；
 *   · 不落整串 token，也不回退 env / 演示机器人。
 */
const GATEWAY_KINDS = {
  GROUP_ADD_ROBOT: 'group_add', GROUP_DEL_ROBOT: 'group_del',
  GROUP_MEMBER_ADD: 'group_member_add', GROUP_MEMBER_REMOVE: 'group_member_remove',
  GROUP_MSG_RECEIVE: 'group_msg_receive', GROUP_MSG_REJECT: 'group_msg_reject',
  GROUP_AT_MESSAGE_CREATE: 'message', GROUP_MESSAGE_CREATE: 'message'
}
function gatewayEventKind(t) {
  return GATEWAY_KINDS[String(t || '')] || 'unknown'
}

async function recordGatewayEvent(db, cred, t, d, eventId) {
  const type = String(t || '')
  if (!isGroupRelatedEvent(type)) return { written: false, reason: 'NOT_GROUP_EVENT' }
  const gid = groupOpenidFrom(d)
  if (!gid || !isRealGroupOpenid(gid)) return { written: false, reason: 'NO_REAL_GROUP_OPENID' }
  const scope = await resolveScope(db, cred && cred.appId)
  if (!scope) return { written: false, reason: 'NO_SCOPE' }
  const stamp = String((d && (d.timestamp || d.event_ts)) || '')
  const rawId = String(eventId || (d && (d.id || d.msg_id)) || '').trim()
  const id = 'gw:' + (rawId || (type + ':' + gid + ':' + stamp))
  try {
    const coll = db.collection('webhook_events')
    const dup = await coll.findOne({ _id: id })
    if (dup) return { written: false, reason: 'DUP', _id: id }
    await coll.insertOne({
      _id: id,
      t: type,
      kind: gatewayEventKind(type),
      botAppId: scope.botAppId,
      appId: String((cred && cred.appId) || scope.botAppId),
      ownerUserId: scope.ownerUserId,
      d: Object.assign({}, d, { group_openid: gid }),
      receivedAt: new Date(),
      source: 'gateway',
      handled: true,
      handleNote: 'WS 网关落库：供群进退事件记录查询'
    })
    return { written: true, _id: id }
  } catch (e) {
    return { written: false, reason: 'DB_ERROR:' + String((e && e.message) || e).slice(0, 120) }
  }
}

// 从历史事件回填（group/sync 用）：只读两个真实事件集合，绝不去调不存在的官方群列表 API。
async function backfillFromEvents(db, user, appId) {
  const scope = { ownerUserId: String((user && user.uid) || ''), botAppId: String((user && user.botAppId) || '') }
  if (!scope.ownerUserId || !scope.botAppId) {
    return { added: 0, updated: 0, total: 0, sources: {}, reason: 'NO_SCOPE' }
  }
  const sources = {}
  const rows = []
  const seenRow = new Set()
  const botId = String(scope.botAppId)
  const appIdHint = String(appId || botId)
  for (const name of ['group_messages', 'webhook_events']) {
    const before = rows.length
    // 字段粗筛：两种归属字段各查一次（group_messages 按 appId 落库、webhook_events 按 appIdHint 落库）
    for (const field of ['botAppId', 'appId']) {
      let list = []
      try {
        list = await db.collection(name).find({ [field]: field === 'appId' ? appIdHint : botId }).toArray()
      } catch (e) { list = [] }
      // 归一化精筛：只保留本机器人的事件，绝不把别人的群回填进来
      for (const r of list) {
        if (!r) continue
        const b = String(r.botAppId || '')
        const a = String(r.appId || '')
        if (b !== botId && a !== botId && a !== appIdHint && b !== appIdHint) continue
        const key = name + '|' + String(r._id || r.msgId || r.id || '') + '|' + groupOpenidFrom(r) + '|' + groupOpenidFrom(r.d)
        if (seenRow.has(key)) continue
        seenRow.add(key)
        rows.push(r)
      }
    }
    sources[name] = rows.length - before
  }
  const groups = collectGroupIdsFromEvents(rows)
  let added = 0, updated = 0
  for (const g of groups) {
    const r = await learnGroup(db, {
      group_openid: g.groupOpenid,
      group_name: g.name,
      member_count: g.memberCount
    }, scope, appId || scope.botAppId)
    if (r.registered) added++
    else if (r.updated) updated++
  }
  return { added, updated, total: groups.length, sources, reason: '' }
}

module.exports = {
  GROUP_MESSAGE_EVENTS, GROUP_LIFECYCLE_EVENTS, GROUP_OTHER_EVENTS,
  isGroupMessageEvent, isGroupLifecycleEvent, isGroupRelatedEvent,
  cleanGroupContent, groupOpenidFrom, isRealGroupOpenid, shortGroupId,
  knownGroupDoc, collectGroupIdsFromEvents, memberOpenidsFromEvents,
  groupJoinInfoFromEvents, displayGroupProfile, normalizeProfileInput,
  resolveScope, learnGroup, handleGroupPresence, backfillFromEvents,
  gatewayEventKind, recordGatewayEvent,
  noteEvent, eventDiagnostics, resetEventProbe
}
