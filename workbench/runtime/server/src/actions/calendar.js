// 群日历 calendar/*（对齐小程序 pages/admin/calendar 与云端 group_services.calendar*）
//
// 集合：groupEvents（沿用云端 COL.EVENTS，不新建集合）
// 类型：game / meeting / study / entertainment / sports / other
// 报名三态：going(参加) / maybe(待定) / not_going(请假)；老数据无 status ⇒ 视为 going
//
// 归属：写入时打 botAppId 标记；读取按 groupId（平台唯一，天然不会把 A 群的日程给 B 群），
// 并额外剔除「标记了别的 bot」的记录 —— 兼容历史无标记数据，也不让新数据串号。
const { guard, ok, fail } = require('./_common')

const COL_EVENTS = 'groupEvents'

const TYPES = {
  game: { name: '游戏', icon: '🎮', color: '#6c5ce7' },
  meeting: { name: '会议', icon: '📋', color: '#0984e3' },
  study: { name: '学习', icon: '📚', color: '#00b894' },
  entertainment: { name: '娱乐', icon: '🎬', color: '#e17055' },
  sports: { name: '运动', icon: '⚽', color: '#fdcb6e' },
  other: { name: '其他', icon: '📌', color: '#b2bec3' },
}
const REPEAT_LABEL = { none: '不重复', daily: '每日', weekly: '每周', monthly: '每月' }
const STATUS_LABEL = { pending: '待开始', ongoing: '进行中', ended: '已结束', cancelled: '已取消' }

function typeInfo(t) { return TYPES[t] || TYPES.other }
function pStatus(p) { return (p && p.status) || 'going' }
function fmtTime(ts) {
  const d = new Date(Number(ts) || 0)
  const p = function (n) { return String(n).padStart(2, '0') }
  // 北京时间展示
  const b = new Date(d.getTime() + 8 * 3600 * 1000)
  return (b.getUTCMonth() + 1) + '月' + b.getUTCDate() + '日 ' + p(b.getUTCHours()) + ':' + p(b.getUTCMinutes())
}
// 归属过滤：有标记且不是本 bot ⇒ 剔除（无标记的历史数据保留）
function ownedBy(rec, appId) {
  if (!rec) return false
  if (!rec.botAppId) return true
  return String(rec.botAppId) === String(appId || '')
}

// 派生字段统一出口（列表 / 详情共用，避免两处算出不同的人数）
function decorate(ev, actionUserId) {
  const ps = Array.isArray(ev.participants) ? ev.participants : []
  const going = ps.filter(function (p) { return pStatus(p) === 'going' })
  const maybe = ps.filter(function (p) { return pStatus(p) === 'maybe' })
  const notGoing = ps.filter(function (p) { return pStatus(p) === 'not_going' })
  let myStatus = null
  if (actionUserId) {
    const me = ps.filter(function (p) { return p.userId === actionUserId })[0]
    if (me) myStatus = pStatus(me)
  }
  return Object.assign({}, ev, {
    id: ev._id,
    typeInfo: ev.typeInfo || typeInfo(ev.type),
    repeatLabel: REPEAT_LABEL[ev.repeatType || 'none'] || '不重复',
    startTimeStr: fmtTime(ev.startTime),
    goingCount: going.length,
    maybeCount: maybe.length,
    notGoingCount: notGoing.length,
    participantCount: ps.length,
    myStatus: myStatus,
    statusLabel: STATUS_LABEL[ev.status] || '待开始',
  })
}

// 循环日程展开（最多 60 期，且不超过 30 天后的视野）
function expandRepeat(ev, nowMs) {
  const out = []
  let ns = Number(ev.startTime) || 0
  let ne = Number(ev.endTime) || ns + 3600000
  const repeatEnd = ev.repeatEnd ? Number(ev.repeatEnd) : nowMs + 30 * 24 * 3600 * 1000
  for (let i = 0; i < 60; i++) {
    if (ev.repeatType === 'daily') { ns += 86400000; ne += 86400000 }
    else if (ev.repeatType === 'weekly') { ns += 7 * 86400000; ne += 7 * 86400000 }
    else if (ev.repeatType === 'monthly') {
      const d1 = new Date(ns); d1.setMonth(d1.getMonth() + 1); ns = d1.getTime()
      const d2 = new Date(ne); d2.setMonth(d2.getMonth() + 1); ne = d2.getTime()
    } else break
    if (ns > repeatEnd) break
    if (ns > nowMs + 30 * 24 * 3600 * 1000) break
    out.push(Object.assign({}, ev, { _id: ev._id + '_' + i, id: ev._id + '_' + i, startTime: ns, endTime: ne, isRepeat: true }))
  }
  return out
}

function regAll(reg) {
  // ── 创建 ──
  reg('calendar/create', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    const title = String(payload.title || '').slice(0, 80)
    if (!groupId || !title) return fail('缺少 groupId 或 title', 400)
    const now = Date.now()
    const t = String(payload.type || 'other')
    const start = Number(payload.startTime) || now
    const creatorId = String(payload.creatorId || '').slice(0, 64)
    const doc = {
      _id: 'ev_' + now.toString(36) + Math.random().toString(36).slice(2, 6),
      botAppId: String(user.botAppId || ''),
      groupId: groupId,
      title: title,
      desc: String(payload.desc || '').slice(0, 2000),
      type: TYPES[t] ? t : 'other',
      typeInfo: typeInfo(t),
      startTime: start,
      endTime: Number(payload.endTime) || start + 3600000,
      location: String(payload.location || '').slice(0, 120),
      link: String(payload.link || '').slice(0, 300),
      repeatType: REPEAT_LABEL[payload.repeatType] ? payload.repeatType : 'none',
      repeatEnd: payload.repeatEnd ? Number(payload.repeatEnd) : null,
      maxParticipants: Number(payload.maxParticipants) || 0,
      remindMinutes: Number(payload.remindMinutes) || 30,
      creatorId: creatorId,
      creatorName: String(payload.creatorName || creatorId || '').slice(0, 40),
      participants: creatorId ? [{ userId: creatorId, nickname: String(payload.creatorName || creatorId).slice(0, 40), status: 'going', joinedAt: now }] : [],
      status: 'pending',
      reminded: false,
      cancelled: false,
      createdAt: new Date(now),
    }
    await coll(COL_EVENTS).insertOne(doc)
    // 回读自证：写入没生效就别说成功
    const back = await coll(COL_EVENTS).findOne({ _id: doc._id })
    if (!back) return fail('日程写入未生效，请重试', 500)
    return ok({ _id: doc._id, id: doc._id, event: decorate(back, creatorId) })
  })

  // ── 列表（含循环展开）──
  reg('calendar/list', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    if (!groupId) return fail('缺少 groupId', 400)
    const q = { groupId: groupId }
    const type = String(payload.type || '')
    const status = String(payload.status || '')
    const rows = (await coll(COL_EVENTS).find(q).toArray()).filter(function (r) { return ownedBy(r, user.botAppId) })
    const startDate = Number(payload.startDate) || 0
    const endDate = Number(payload.endDate) || 0
    const nowMs = Date.now()
    const all = []
    for (const ev of rows) {
      if (type && type !== 'all' && ev.type !== type) continue
      if (status && status !== 'all' && ev.status !== status) continue
      if (startDate && endDate && (Number(ev.startTime) < startDate || Number(ev.startTime) > endDate)) continue
      all.push(ev)
      if (ev.repeatType && ev.repeatType !== 'none') all.push.apply(all, expandRepeat(ev, nowMs))
    }
    all.sort(function (a, b) { return Number(a.startTime) - Number(b.startTime) })
    return ok(all.map(function (e) { return decorate(e, payload.actionUserId || '') }))
  })

  // ── 报名 / 请假 / 待定（无 status 时兼容 v1 二元切换）──
  reg('calendar/toggleParticipate', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const eventId = String(payload.eventId || payload.id || '')
    const userId = String(payload.userId || '').slice(0, 64)
    if (!eventId || !userId) return fail('缺少参数', 400)
    const ev = await coll(COL_EVENTS).findOne({ _id: eventId })
    if (!ev) return fail('日程不存在', 404)
    if (!ownedBy(ev, user.botAppId)) return fail('无权操作该日程', 403)
    if (ev.status === 'ended' || ev.cancelled) return fail('活动已结束或取消', 400)

    let ps = Array.isArray(ev.participants) ? ev.participants.slice() : []
    const existing = ps.filter(function (p) { return p.userId === userId })[0]
    const want = String(payload.status || '')
    let newStatus = null
    if (['going', 'maybe', 'not_going'].indexOf(want) >= 0) {
      if (want === 'going' && Number(ev.maxParticipants) > 0) {
        const goingCount = ps.filter(function (p) { return pStatus(p) === 'going' }).length
        const already = existing && pStatus(existing) === 'going'
        if (!already && goingCount >= Number(ev.maxParticipants)) return fail('报名人数已满', 400)
      }
      if (existing) {
        ps = ps.map(function (p) { return p.userId === userId ? Object.assign({}, p, { status: want, updatedAt: Date.now() }) : p })
      } else {
        ps.push({ userId: userId, nickname: String(payload.nickname || '').slice(0, 40), status: want, joinedAt: Date.now() })
      }
      newStatus = want
    } else if (existing) {
      ps = ps.filter(function (p) { return p.userId !== userId })
      newStatus = null
    } else {
      ps.push({ userId: userId, nickname: String(payload.nickname || '').slice(0, 40), status: 'going', joinedAt: Date.now() })
      newStatus = 'going'
    }
    await coll(COL_EVENTS).updateOne({ _id: eventId }, { $set: { participants: ps, updateTime: new Date() } })
    return ok({
      participants: ps, myStatus: newStatus,
      isParticipating: newStatus === 'going',
      goingCount: ps.filter(function (p) { return pStatus(p) === 'going' }).length,
      maybeCount: ps.filter(function (p) { return pStatus(p) === 'maybe' }).length,
    }, newStatus ? ('已设为' + ({ going: '参加', maybe: '待定', not_going: '请假' }[newStatus])) : '已取消报名')
  })

  // ── 详情 ──
  reg('calendar/detail', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const eventId = String(payload.eventId || payload.id || '')
    if (!eventId) return fail('缺少 eventId', 400)
    const ev = await coll(COL_EVENTS).findOne({ _id: eventId })
    if (!ev) return fail('日程不存在', 404)
    if (!ownedBy(ev, user.botAppId)) return fail('无权查看该日程', 403)
    const ps = Array.isArray(ev.participants) ? ev.participants : []
    const only = function (st) {
      return ps.filter(function (p) { return pStatus(p) === st }).map(function (p) { return { nickname: p.nickname || '匿名', userId: p.userId } })
    }
    return ok(Object.assign({}, decorate(ev, payload.userId || ''), {
      goingList: only('going'), maybeList: only('maybe'), notGoingList: only('not_going'),
      endTimeStr: fmtTime(ev.endTime),
      creatorName: ev.creatorName || '',
    }))
  })

  // ── 编辑（仅创建者）──
  reg('calendar/update', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const eventId = String(payload.eventId || payload.id || '')
    const up = payload.updates || {}
    if (!eventId) return fail('缺少 eventId', 400)
    const ev = await coll(COL_EVENTS).findOne({ _id: eventId })
    if (!ev) return fail('日程不存在', 404)
    if (!ownedBy(ev, user.botAppId)) return fail('无权修改该日程', 403)
    const uid = String(payload.userId || '')
    if (ev.creatorId && uid && ev.creatorId !== uid) return fail('只有创建者可以修改', 403)

    const patch = {}
    for (const f of ['title', 'desc', 'type', 'location', 'link', 'startTime', 'endTime', 'repeatType', 'repeatEnd', 'maxParticipants', 'remindMinutes']) {
      if (up[f] !== undefined && up[f] !== null) patch[f] = up[f]
    }
    if (up.type) patch.typeInfo = typeInfo(up.type)
    // 改了开始时间 ⇒ 提醒标志重置（否则「已提醒」会被错误地带到新时间上）
    if (up.startTime && Number(up.startTime) !== Number(ev.startTime)) patch.reminded = false
    patch.updateTime = new Date()
    await coll(COL_EVENTS).updateOne({ _id: eventId }, { $set: patch })
    const back = await coll(COL_EVENTS).findOne({ _id: eventId })
    return ok({ _id: eventId, event: decorate(back, uid) }, '已保存')
  })

  // ── 删除 ──
  reg('calendar/delete', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const eventId = String(payload.eventId || payload.id || '')
    if (!eventId) return fail('缺少 eventId', 400)
    const ev = await coll(COL_EVENTS).findOne({ _id: eventId })
    if (!ev) return fail('日程不存在或已删除', 404)
    if (!ownedBy(ev, user.botAppId)) return fail('无权删除该日程', 403)
    const r = await coll(COL_EVENTS).deleteOne({ _id: eventId })
    if (!r || !r.deletedCount) return fail('删除未生效，请重试', 500)
    return ok({ deleted: 1 }, '已删除')
  })

  // ── 统计 ──
  reg('calendar/stats', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    if (!groupId) return fail('缺少 groupId', 400)
    const days = Math.max(1, Math.min(365, Number(payload.days) || 30))
    const since = Date.now() - days * 86400000
    const rows = (await coll(COL_EVENTS).find({ groupId: groupId }).toArray())
      .filter(function (r) { return ownedBy(r, user.botAppId) && new Date(r.createdAt || 0).getTime() >= since })

    const byType = {}
    const attend = {}
    for (const e of rows) {
      const t = e.type || 'other'
      byType[t] = (byType[t] || 0) + 1
      for (const p of (e.participants || [])) {
        if (pStatus(p) !== 'going') continue
        if (!attend[p.userId]) attend[p.userId] = { nickname: p.nickname || '匿名', count: 0 }
        attend[p.userId].count++
      }
    }
    const ended = rows.filter(function (e) { return e.status === 'ended' || e.cancelled })
    const endedWithGoing = ended.filter(function (e) { return (e.participants || []).some(function (p) { return pStatus(p) === 'going' }) }).length
    return ok({
      totalEvents: rows.length,
      endedEvents: ended.length,
      upcomingEvents: rows.filter(function (e) { return e.status === 'pending' && !e.cancelled }).length,
      ongoingEvents: rows.filter(function (e) { return e.status === 'ongoing' && !e.cancelled }).length,
      attendanceRate: ended.length ? Math.round(endedWithGoing / ended.length * 100) : 0,
      typeStats: Object.keys(byType).map(function (t) {
        return { type: t, name: typeInfo(t).name, icon: typeInfo(t).icon, count: byType[t] }
      }).sort(function (a, b) { return b.count - a.count }),
      topAttendees: Object.keys(attend).map(function (u) {
        return { userId: u, nickname: attend[u].nickname, count: attend[u].count }
      }).sort(function (a, b) { return b.count - a.count }).slice(0, 10),
      days: days,
    })
  })

  // ── 历史（已结束）──
  reg('calendar/history', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    if (!groupId) return fail('缺少 groupId', 400)
    const limit = Math.max(1, Math.min(100, Number(payload.limit) || 20))
    const rows = (await coll(COL_EVENTS).find({ groupId: groupId, status: 'ended' }).toArray())
      .filter(function (r) { return ownedBy(r, user.botAppId) })
      .sort(function (a, b) { return Number(b.endTime || 0) - Number(a.endTime || 0) })
      .slice(0, limit)
    return ok(rows.map(function (e) {
      return {
        _id: e._id, id: e._id, title: e.title, type: e.type,
        typeInfo: e.typeInfo || typeInfo(e.type),
        endTime: e.endTime, endTimeStr: fmtTime(e.endTime),
        goingCount: (e.participants || []).filter(function (p) { return pStatus(p) === 'going' }).length,
      }
    }))
  })

  // ── 模板（静态，不落库）──
  reg('calendar/templates', async ({ user }) => {
    const g = guard(user); if (g) return g
    const list = [
      { key: 'daily_signin', title: '每日签到', type: 'other', desc: '群成员每日签到打卡', defaultOffsetMin: 60 },
      { key: 'weekly_meeting', title: '周会', type: 'meeting', desc: '每周固定例会同步进度', defaultOffsetMin: 60 },
      { key: 'game_night', title: '游戏夜', type: 'game', desc: '一起开黑玩游戏', defaultOffsetMin: 120 },
      { key: 'study_session', title: '学习打卡', type: 'study', desc: '一起学习互相监督', defaultOffsetMin: 90 },
      { key: 'movie_night', title: '观影会', type: 'entertainment', desc: '线上一起看电影', defaultOffsetMin: 120 },
      { key: 'sports', title: '运动约起', type: 'sports', desc: '约一波运动健身', defaultOffsetMin: 90 },
    ].map(function (t) { return Object.assign({}, t, { typeInfo: typeInfo(t.type) }) })
    return ok({ templates: list, types: Object.keys(TYPES).map(function (k) { return Object.assign({ key: k }, TYPES[k]) }), repeatLabels: REPEAT_LABEL })
  })

  // ── 提醒扫描：只标记「已提醒」并返回到期活动（真正发送由调用方决定）──
  reg('calendar/checkReminders', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    const now = Date.now()
    const rows = (await coll(COL_EVENTS).find({ status: 'pending' }).toArray())
      .filter(function (r) { return ownedBy(r, user.botAppId) })
      .filter(function (e) { return e.reminded !== true && Number(e.startTime) >= now && Number(e.startTime) <= now + 30 * 60000 })
    for (const ev of rows) await coll(COL_EVENTS).updateOne({ _id: ev._id }, { $set: { reminded: true } })
    return ok({ count: rows.length, list: rows.map(function (e) { return decorate(e, '') }) })
  })
}

module.exports = { regAll, TYPES, REPEAT_LABEL, STATUS_LABEL, COL_EVENTS }
