// 桌面主人维度的「机器人等级签到」botCheckin/*
// ------------------------------------------------------------------
// 与群维度的 checkin/*（group_openid + QQ 成员 openid）刻意分开：
//   本接口服务桌面端「我」的机甲勋章入口，归属只按 botAppId + 主人 uid，
//   一份档案跨天累计；等级由累计经验推导（不单独存等级字段，避免等级与经验漂移）。
// 登录态专属：不进 PUBLIC（入口 /api 会自动用 authUser 挡掉未登录请求）。
// fail-closed：无登录 / 无主人 uid 直接拒绝；重复签到如实拒绝，不编造奖励。
const { guard, ok, fail } = require('./_common')

const COL = 'botCheckinProfiles'

// 九级机甲军衔（变形金刚风格），累计经验阈值。等级 = 满足 exp >= min 的最大档。
const LEVELS = [
  { level: 1, name: '侦察兵', min: 0 },
  { level: 2, name: '战士', min: 60 },
  { level: 3, name: '精英', min: 150 },
  { level: 4, name: '突击兵', min: 280 },
  { level: 5, name: '守卫', min: 450 },
  { level: 6, name: '指挥官', min: 660 },
  { level: 7, name: '统帅', min: 920 },
  { level: 8, name: '领袖', min: 1240 },
  { level: 9, name: '至尊', min: 1620 },
]

function num(v, d) { const n = Number(v); return isFinite(n) ? n : d }

// 北京时间日期键（与 checkin.js 同一口径，避免跨零点归属错天）
function dateKey(ts) {
  const t = (ts instanceof Date) ? ts.getTime() : Number(ts || Date.now())
  const d = new Date(t + 8 * 3600 * 1000)
  const p = function (n) { return String(n).padStart(2, '0') }
  return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate())
}
function today() { return dateKey(Date.now()) }
function shift(key, delta) {
  const parts = String(key || '').split('-').map(Number)
  const ms = Date.UTC(parts[0], (parts[1] || 1) - 1, parts[2] || 1) + (delta || 0) * 86400000
  return dateKey(ms)
}

/** 由累计经验推导等级 + 到下一级的进度，前端只展示不计算 */
function levelOf(exp) {
  const e = Math.max(0, num(exp, 0))
  let cur = LEVELS[0]
  for (const L of LEVELS) if (e >= L.min) cur = L
  const idx = LEVELS.indexOf(cur)
  const next = LEVELS[idx + 1] || null
  const span = next ? (next.min - cur.min) : 0
  return {
    level: cur.level,
    name: cur.name,
    exp: e,
    curMin: cur.min,
    nextMin: next ? next.min : cur.min,
    toNext: next ? next.min - e : 0,
    progress: next ? Math.min(100, Math.max(0, Math.round((e - cur.min) / span * 100))) : 100,
    max: !next,
  }
}

/** 统一视图：state 与 do 都返回同一结构，保证勋章角标与弹窗状态一致 */
function view(doc, t) {
  const d = doc || {}
  const day = t || today()
  const exp = num(d.exp, 0)
  return {
    level: levelOf(exp),
    exp: exp,
    points: num(d.points, 0),
    totalDays: num(d.totalDays, 0),
    streak: num(d.curStreak, 0),
    maxStreak: num(d.maxStreak, 0),
    lastDate: d.lastDate || '',
    todayChecked: !!(d.byDate && d.byDate[day]),
    date: day,
  }
}

function keyOf(user) {
  const bot = String((user && user.botAppId) || '__NO_BOT__')
  const uid = String((user && user.uid) || '')
  return { bot: bot, uid: uid, id: bot + ':' + uid }
}

function regAll(reg) {
  // 读当前签到/等级状态（进入账户区时拉一次，签到后重拉）
  reg('botCheckin/state', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    const k = keyOf(user)
    if (!k.uid) return fail('缺少主人身份', 400)
    const t = today()
    const doc = await coll(COL).findOne({ _id: k.id })
    return ok(view(doc, t))
  })

  // 执行签到：连续天数 = 昨日签过则 +1，否则重新从 1 起；经验 = 20 + 连续加成（封顶 7 天）
  reg('botCheckin/do', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    const k = keyOf(user)
    if (!k.uid) return fail('缺少主人身份', 400)
    const t = today()
    const doc = await coll(COL).findOne({ _id: k.id })
    const byDate = (doc && doc.byDate) || {}
    if (byDate[t]) return fail('今日已签到', 400)
    const prevExp = num(doc && doc.exp, 0)
    const before = levelOf(prevExp)
    const curStreak = (doc && doc.lastDate === shift(t, -1)) ? num(doc.curStreak, 0) + 1 : 1
    const maxStreak = Math.max(num(doc && doc.maxStreak, 0), curStreak)
    const gain = 20 + Math.min(curStreak - 1, 7) * 5
    const exp = prevExp + gain
    const after = levelOf(exp)
    byDate[t] = { exp: gain, streak: curStreak }
    const next = {
      _id: k.id, botAppId: k.bot, ownerUid: k.uid,
      exp: exp, points: num(doc && doc.points, 0) + gain,
      totalDays: num(doc && doc.totalDays, 0) + 1,
      curStreak: curStreak, maxStreak: maxStreak, lastDate: t, byDate: byDate,
      createdAt: (doc && doc.createdAt) || new Date(), updatedAt: new Date(),
    }
    await coll(COL).updateOne({ _id: k.id }, { $set: next }, { upsert: true })
    const v = view(next, t)
    v.gain = gain
    v.levelUp = after.level > before.level ? after : null
    return ok(v, '签到成功 +' + gain + ' 经验')
  })
}

module.exports = { regAll, LEVELS, levelOf }
