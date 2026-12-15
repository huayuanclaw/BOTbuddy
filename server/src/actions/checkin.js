// 签到 / 任务系统 checkin/*（对齐小程序 pages/admin/checkin 与云端 group_services.checkin*）
//
// 集合（沿用云端，不新建）：
//   checkinRecords（签到流水） / checkinConfigs（群配置） / checkinProfiles（用户档案）
//   checkinChests（宝箱） / checkinTaskProgress / checkinTaskClaims（积分已统一进 pointsHub，见底部）
//   checkinAchievements / checkinTaskCompletions / groupTasks
//
// 🚨 时区：日期键一律用**北京时间**（+8h 取 UTC 字段）。云端靠「进程时区修正」，
//    自托管后端不能依赖宿主机 TZ —— 服务器一旦是 UTC，凌晨 0~8 点签到会记到前一天，
//    连签直接错位（这种错很难在本地复现，上线后才会集中爆）。
//
// 🚨 抢锁：领取任务奖励 / 完成任务靠「唯一 _id 插入」做原子锁。
//    Mongo 会抛重复键；**进程内内存库是 Map.set 直接覆盖、不报错** ——
//    所以这里先查一次再插（并在 catch 里兜底），否则内存模式下能无限重复领奖。
const { guard, ok, fail } = require('./_common')

const COL_REC = 'checkinRecords'
const COL_CFG = 'checkinConfigs'
const COL_PROFILE = 'checkinProfiles'
const COL_CHEST = 'checkinChests'
const COL_PROGRESS = 'checkinTaskProgress'
const COL_CLAIMS = 'checkinTaskClaims'
const COL_ACHV = 'checkinAchievements'
const COL_DONE = 'checkinTaskCompletions'
const COL_TASKS = 'groupTasks'

const MAX_TASK_REWARD = 500

const ACHIEVEMENTS = [
  { key: 'first_checkin', name: '首次签到', icon: '🌱', desc: '完成第一次签到', metric: 'totalDays', value: 1 },
  { key: 'streak_3', name: '三日坚持', icon: '🔥', desc: '连续签到 3 天', metric: 'curStreak', value: 3 },
  { key: 'streak_7', name: '一周不辍', icon: '⭐', desc: '连续签到 7 天', metric: 'curStreak', value: 7 },
  { key: 'streak_30', name: '月度全勤', icon: '🏆', desc: '连续签到 30 天', metric: 'curStreak', value: 30 },
  { key: 'total_30', name: '满月签到', icon: '📅', desc: '累计签到 30 天', metric: 'totalDays', value: 30 },
  { key: 'total_100', name: '百次签到', icon: '💯', desc: '累计签到 100 天', metric: 'totalDays', value: 100 },
  { key: 'chest_10', name: '宝箱猎人', icon: '🎁', desc: '开启 10 次签到宝箱', metric: 'chests', value: 10 },
]
const TASK_TEMPLATES = [
  { key: 'checkin', name: '每日签到', icon: '📅', target: 1, points: 10 },
  { key: 'chat_10', name: '群内发言 10 条', icon: '💬', target: 10, points: 20 },
  { key: 'lottery_1', name: '参与抽卡 1 次', icon: '🎰', target: 1, points: 15 },
  { key: 'share_1', name: '分享小程序 1 次', icon: '📤', target: 1, points: 10 },
]
const DEFAULT_CFG = {
  enabled: true, baseReward: 10, streakBonus: 2, maxStreakBonus: 7,
  chestCycle: 7, chestReward: 50,
  makeupEnabled: true, makeupCost: 20, makeupMaxBack: 7,
  remindEnabled: false, remindTime: '20:00',
  tasks: TASK_TEMPLATES,
}
const CFG_LIMITS = {
  baseReward: [0, 1000], streakBonus: [0, 100], maxStreakBonus: [1, 90],
  chestCycle: [1, 90], chestReward: [0, 5000], makeupCost: [0, 1000], makeupMaxBack: [1, 30],
}

function num(v, d) { const n = Number(v); return isFinite(n) ? n : d }
function clamp(v, lim, dft) { return Math.min(Math.max(num(v, dft), lim[0]), lim[1]) }

// ── 北京时间日期工具 ──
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
// 兼容 v1 写入的 toDateString 英文格式
function normDate(v) {
  if (!v) return ''
  const s = String(v)
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s
  const d = new Date(s)
  if (isNaN(d.getTime())) return ''
  // 英文日期的日期部分是「美国本地」语义，按 UTC+8 还原会差一天，只做原样归一
  return dateKey(d.getTime())
}
function fmtDate(ts) {
  const t = Number(ts) || 0
  if (!t) return ''
  const d = new Date(t + 8 * 3600 * 1000)
  const p = function (n) { return String(n).padStart(2, '0') }
  return (d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) + ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes())
}

// 一次性拉该用户全部签到记录并归一化为 { 'YYYY-MM-DD': rec }
async function loadUser(coll, groupId, userId) {
  const rows = await coll(COL_REC).find({ groupId: groupId, userId: userId }).toArray()
  const byDate = {}
  let chests = 0
  for (const r of rows) {
    const k = normDate(r.date)
    if (!k) continue
    if (num(r.chest, 0) > 0) chests++
    const prev = byDate[k]
    // 同日多条（补签 / 历史脏数据）时保留非补签那条
    if (!prev || (prev.isMakeup && !r.isMakeup)) byDate[k] = Object.assign({}, r, { dateKey: k })
  }
  return { byDate: byDate, chests: chests, raw: rows }
}
function calcStreak(byDate, refKey) {
  let n = 0
  let k = refKey
  while (byDate[k] && n < 4000) { n++; k = shift(k, -1) }
  return n
}
function curStreak(byDate) {
  const t = today()
  if (byDate[t]) return calcStreak(byDate, t)
  return calcStreak(byDate, shift(t, -1))
}
function metricsOf(byDate, chests) {
  const keys = Object.keys(byDate)
  const t = today()
  let maxStreak = 0
  for (const k of keys) {
    if (byDate[shift(k, -1)]) continue // 只从连续段起点起数，O(n)
    let n = 0, c = k
    while (byDate[c] && n < 4000) { n++; c = shift(c, 1) }
    if (n > maxStreak) maxStreak = n
  }
  keys.sort()
  return {
    totalDays: keys.length,
    curStreak: curStreak(byDate),
    maxStreak: maxStreak,
    chests: chests || 0,
    lastDate: keys.length ? keys[keys.length - 1] : '',
    todayChecked: !!byDate[t],
  }
}
async function saveProfile(coll, groupId, userId, nickname, m) {
  const id = 'ckprofile_' + groupId + '_' + userId
  const doc = {
    groupId: groupId, userId: userId, nickname: nickname || userId,
    totalDays: num(m.totalDays, 0), curStreak: num(m.curStreak, 0),
    maxStreak: num(m.maxStreak, 0), chests: num(m.chests, 0),
    lastDate: m.lastDate || '', updatedAt: new Date(),
  }
  const exist = await coll(COL_PROFILE).findOne({ _id: id })
  if (exist) await coll(COL_PROFILE).updateOne({ _id: id }, { $set: doc })
  else await coll(COL_PROFILE).insertOne(Object.assign({ _id: id }, doc))
}
// ── 统一积分钱包（2026-11-19）：签到积分全部落 pointsHub（botAppId+userId 跨群一份）──
// 老的按群 userPoints 集合退役：签到收益 / 补签消耗 / 任务奖励统一走 hub，余额全模块共享。
const hub = require('../pointsHub')
function botOf(user) { return String((user && user.botAppId) || '') }
async function getPoints(botAppId, coll, userId) {
  return hub.balance(coll, botAppId, userId)
}
// delta>0 发放、delta<0 扣减（fail-closed：余额不足时 spend 拒绝并原样返回当前余额）
async function addPoints(botAppId, coll, groupId, userId, nickname, delta) {
  const d = hub.num(delta, 0)
  if (d >= 0) {
    return hub.earn(coll, botAppId, userId, nickname, d, '每日签到', { src: 'checkin', groupId: groupId })
  }
  const r = await hub.spend(coll, botAppId, userId, nickname, -d, '签到补签消耗', { src: 'checkin', groupId: groupId })
  return r.balance
}

async function getConfig(coll, groupId) {
  const id = 'checkincfg_' + groupId
  let rec = await coll(COL_CFG).findOne({ _id: id })
  if (!rec) {
    // 兼容 v1 无固定 _id 的历史配置
    rec = (await coll(COL_CFG).find({ groupId: groupId }).toArray())[0] || null
  }
  const merged = Object.assign({}, DEFAULT_CFG, rec || {}, { groupId: groupId })
  if (rec && rec.dailyReward && !rec.baseReward) merged.baseReward = rec.dailyReward
  if (rec && rec.maxStreak && !rec.maxStreakBonus) merged.maxStreakBonus = rec.maxStreak
  if (!Array.isArray(merged.tasks) || !merged.tasks.length) merged.tasks = TASK_TEMPLATES
  // 读路径同样夹紧：历史脏数据（被改爆的宝箱奖励）不能经由读路径生效
  for (const k of Object.keys(CFG_LIMITS)) merged[k] = clamp(merged[k], CFG_LIMITS[k], DEFAULT_CFG[k])
  merged._id = id
  return merged
}
async function saveConfig(coll, groupId, patch) {
  const id = 'checkincfg_' + groupId
  const cur = await getConfig(coll, groupId)
  const data = Object.assign({}, cur, patch || {}, { groupId: groupId, updatedAt: new Date() })
  delete data._id
  const exist = await coll(COL_CFG).findOne({ _id: id })
  if (exist) await coll(COL_CFG).updateOne({ _id: id }, { $set: data })
  else await coll(COL_CFG).insertOne(Object.assign({ _id: id }, data))
  return Object.assign({ _id: id }, data)
}
function buildCalendar(byDate, monthStr) {
  const m = /^\d{4}-\d{2}$/.test(String(monthStr || '')) ? String(monthStr) : today().slice(0, 7)
  const y = Number(m.slice(0, 4))
  const mm = Number(m.slice(5, 7))
  const pad = new Date(Date.UTC(y, mm - 1, 1)).getUTCDay()
  const daysInMonth = new Date(Date.UTC(y, mm, 0)).getUTCDate()
  const todayKey = today()
  const cells = []
  for (let i = 0; i < pad; i++) cells.push({ day: '', date: '', checked: false, isMakeup: false, isToday: false, isFuture: false, empty: true })
  let checked = 0
  const monthDays = []
  for (let d = 1; d <= daysInMonth; d++) {
    const key = m + '-' + String(d).padStart(2, '0')
    const rec = byDate[key]
    if (rec) { checked++; monthDays.push(d) }
    cells.push({
      day: d, date: key, checked: !!rec, isMakeup: !!(rec && rec.isMakeup),
      isToday: key === todayKey, isFuture: key > todayKey, empty: false,
    })
  }
  const isCur = todayKey.slice(0, 7) === m
  const elapsed = isCur ? Math.max(1, Number(todayKey.slice(8, 10))) : daysInMonth
  return {
    month: m, label: y + ' 年 ' + mm + ' 月', daysInMonth: daysInMonth, firstWeekday: pad,
    days: checked, monthDays: monthDays, rate: Math.round(checked / elapsed * 100), cells: cells,
  }
}

async function loadProgress(coll, groupId, userId, key) {
  const rows = await coll(COL_PROGRESS).find({ groupId: groupId, userId: userId, date: key }).toArray()
  const map = {}
  for (const x of rows) map[x.taskKey] = num(x.progress, 0)
  return map
}
async function addProgress(coll, groupId, userId, taskKey, inc) {
  const date = today()
  const id = ['ckp', groupId, userId, date, taskKey].join('_')
  const cur = await coll(COL_PROGRESS).findOne({ _id: id })
  const step = num(inc, 1)
  if (cur) await coll(COL_PROGRESS).updateOne({ _id: id }, { $set: { progress: num(cur.progress, 0) + step, updatedAt: new Date() } })
  else await coll(COL_PROGRESS).insertOne({ _id: id, groupId: groupId, userId: userId, taskKey: taskKey, date: date, progress: step, createdAt: new Date() })
}
async function loadClaims(coll, groupId, userId, key) {
  const rows = await coll(COL_CLAIMS).find({ groupId: groupId, userId: userId, date: key }).toArray()
  const map = {}
  for (const x of rows) map[x.taskKey] = true
  return map
}
async function checkAchievements(coll, groupId, userId, nickname, m) {
  const out = []
  const got = await coll(COL_ACHV).find({ groupId: groupId, userId: userId }).toArray()
  const has = {}
  for (const x of got) has[x.key] = true
  for (const a of ACHIEVEMENTS) {
    if (has[a.key]) continue
    if (num(m[a.metric], 0) < a.value) continue
    const id = ['cka', groupId, userId, a.key].join('_')
    const exist = await coll(COL_ACHV).findOne({ _id: id })
    if (exist) continue
    await coll(COL_ACHV).insertOne({ _id: id, groupId: groupId, userId: userId, nickname: nickname || userId, key: a.key, name: a.name, icon: a.icon, unlockedAt: new Date() })
    out.push({ key: a.key, name: a.name, icon: a.icon, desc: a.desc })
  }
  return out
}

function regAll(reg) {
  reg('checkin/config', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    if (!groupId) return fail('缺少 groupId', 400)
    const cfg = await getConfig(coll, groupId)
    return ok(Object.assign({}, cfg, {
      limits: CFG_LIMITS,
      achievementsMeta: ACHIEVEMENTS,
      taskTemplates: TASK_TEMPLATES,
    }))
  })

  reg('checkin/updateConfig', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    const cfgIn = payload.config
    if (!groupId || !cfgIn) return fail('缺少参数', 400)
    const clean = {}
    // 数值一律夹在区间内：只挡下限会让宝箱奖励被改成 99999，形成经济漏洞
    for (const k of Object.keys(CFG_LIMITS)) {
      if (cfgIn[k] === undefined) continue
      clean[k] = clamp(cfgIn[k], CFG_LIMITS[k], DEFAULT_CFG[k])
    }
    for (const k of ['enabled', 'makeupEnabled', 'remindEnabled']) {
      if (cfgIn[k] !== undefined) clean[k] = !!cfgIn[k]
    }
    if (typeof cfgIn.remindTime === 'string' && /^\d{1,2}:\d{1,2}$/.test(cfgIn.remindTime.trim())) {
      const p = cfgIn.remindTime.trim().split(':')
      const hh = Math.min(Math.max(num(p[0], 20), 0), 23)
      const mi = Math.min(Math.max(num(p[1], 0), 0), 59)
      clean.remindTime = String(hh).padStart(2, '0') + ':' + String(mi).padStart(2, '0')
    }
    if (Array.isArray(cfgIn.tasks) && cfgIn.tasks.length) {
      const tasks = cfgIn.tasks.slice(0, 12).map(function (t) {
        return {
          key: String(t.key || '').slice(0, 32),
          name: String(t.name || '').slice(0, 24),
          icon: String(t.icon || '📋').slice(0, 4),
          target: Math.max(num(t.target, 1), 1),
          points: Math.min(Math.max(num(t.points, 0), 0), MAX_TASK_REWARD),
        }
      }).filter(function (t) { return t.key && t.name })
      if (tasks.length) clean.tasks = tasks
    }
    const saved = await saveConfig(coll, groupId, clean)
    return ok(saved, '配置已保存')
  })

  // ── 签到主流程 ──
  reg('checkin/do', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    const userId = String(payload.userId || '')
    const nickname = String(payload.nickname || '').slice(0, 40)
    if (!groupId || !userId) return fail('缺少 groupId 或 userId', 400)
    const cfg = await getConfig(coll, groupId)
    if (cfg.enabled === false) return fail('本群签到功能已关闭', 400)

    const t = today()
    const first = await loadUser(coll, groupId, userId)
    if (first.byDate[t]) {
      const m0 = metricsOf(first.byDate, first.chests)
      return fail('今日已签到（已连续 ' + m0.curStreak + ' 天）', 400)
    }

    // 连续天数 = 昨日为止的连续段 + 1
    const streak = calcStreak(first.byDate, shift(t, -1)) + 1
    const base = Math.max(num(cfg.baseReward, 10), 0)
    const step = Math.max(num(cfg.streakBonus, 2), 0)
    const cap = Math.max(num(cfg.maxStreakBonus, 7), 1)
    // 首日不给加成，第 cap 天起封顶（云端 v1 的 off-by-one 修正）
    const bonus = Math.min(Math.max(streak - 1, 0), cap - 1) * step
    const cycle = Math.max(num(cfg.chestCycle, 7), 1)
    const chest = (streak % cycle === 0) ? Math.max(num(cfg.chestReward, 50), 0) : 0
    const reward = base + bonus + chest
    const nick = nickname || userId

    await coll(COL_REC).insertOne({
      _id: 'ck_' + groupId + '_' + userId + '_' + t,
      groupId: groupId, userId: userId, nickname: nick, date: t, dateKey: t,
      streak: streak, base: base, bonus: bonus, chest: chest, reward: reward,
      isMakeup: false, createdAt: new Date(),
    })
    if (chest > 0) {
      await coll(COL_CHEST).insertOne({
        _id: 'chest_' + groupId + '_' + userId + '_' + t,
        groupId: groupId, userId: userId, nickname: nick, streak: streak, reward: chest, date: t, createdAt: new Date(),
      })
    }
    const points = await addPoints(botOf(user), coll, groupId, userId, nick, reward)

    const after = await loadUser(coll, groupId, userId)
    const m = metricsOf(after.byDate, after.chests)
    await saveProfile(coll, groupId, userId, nick, m)
    await addProgress(coll, groupId, userId, 'checkin', 1)
    const newAch = await checkAchievements(coll, groupId, userId, nick, m)

    const lines = [
      '✅ 签到成功！', '',
      '📅 连续签到：' + streak + ' 天（累计 ' + m.totalDays + ' 天）',
      '💰 获得积分：+' + reward + '（基础 ' + base + (bonus ? ' + 连续加成 ' + bonus : '') + (chest ? ' + 宝箱 ' + chest : '') + '）',
      '💎 当前积分：' + points,
    ]
    if (streak % cycle === 0) lines.push('🎁 已开启连续 ' + streak + ' 天宝箱！')
    else lines.push('🎁 再连续 ' + (cycle - (streak % cycle)) + ' 天可开宝箱')
    if (newAch.length) lines.push('', '🏆 解锁成就：' + newAch.map(function (a) { return a.icon + a.name }).join('、'))

    return ok({
      streak: streak, base: base, bonus: bonus, chest: chest, reward: reward, points: points,
      totalDays: m.totalDays, maxStreak: m.maxStreak, todayChecked: true,
      newAchievements: newAch, message: lines.join('\n'),
    }, '签到成功，+' + reward + ' 积分')
  })

  // ── 补签 ──
  reg('checkin/makeup', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    const userId = String(payload.userId || '')
    const date = String(payload.date || '')
    if (!groupId || !userId || !date) return fail('缺少参数', 400)
    const cfg = await getConfig(coll, groupId)
    if (cfg.makeupEnabled === false) return fail('本群未开启补签', 400)

    const key = normDate(date)
    if (!key) return fail('日期格式不正确（应为 YYYY-MM-DD）', 400)
    const t = today()
    if (key >= t) return fail('只能补签今天之前的日期', 400)
    const maxBack = Math.max(num(cfg.makeupMaxBack, 7), 1)
    if (shift(t, -maxBack) > key) return fail('最多只能补签最近 ' + maxBack + ' 天', 400)

    const loaded = await loadUser(coll, groupId, userId)
    if (loaded.byDate[key]) return fail('该日期已签到，无需补签', 400)

    const cost = Math.max(num(cfg.makeupCost, 20), 0)
    const bal = await getPoints(botOf(user), coll, userId)
    if (bal < cost) return fail('积分不足，补签需要 ' + cost + ' 积分（当前 ' + bal + '）', 400)

    await addPoints(botOf(user), coll, groupId, userId, payload.nickname, -cost)
    await coll(COL_REC).insertOne({
      _id: 'ckm_' + groupId + '_' + userId + '_' + key,
      groupId: groupId, userId: userId, nickname: String(payload.nickname || userId).slice(0, 40),
      date: key, dateKey: key, streak: 0, base: 0, bonus: 0, chest: 0, reward: 0,
      isMakeup: true, createdAt: new Date(),
    })
    const after = await loadUser(coll, groupId, userId)
    const m = metricsOf(after.byDate, after.chests)
    await saveProfile(coll, groupId, userId, payload.nickname, m)
    const points = await getPoints(botOf(user), coll, userId)
    return ok({
      date: key, cost: cost, points: points, totalDays: m.totalDays, curStreak: m.curStreak, maxStreak: m.maxStreak,
      message: '✅ 补签成功！\n📅 日期：' + key + '\n💰 消耗：' + cost + ' 积分\n💎 当前积分：' + points,
    }, '补签成功')
  })

  // ── 状态 / 日历 / 趋势 ──
  reg('checkin/stats', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    const userId = String(payload.userId || '')
    if (!groupId || !userId) return fail('缺少参数', 400)
    const loaded = await loadUser(coll, groupId, userId)
    const m = metricsOf(loaded.byDate, loaded.chests)
    const t = today()
    const cal = buildCalendar(loaded.byDate, payload.month)
    const trend = []
    for (let i = 29; i >= 0; i--) {
      const k = shift(t, -i)
      trend.push({ date: k, day: Number(k.slice(8, 10)), checked: !!loaded.byDate[k] })
    }
    const points = await getPoints(botOf(user), coll, userId)
    return ok({
      todayChecked: m.todayChecked,
      streak: m.curStreak,
      streakAlive: m.todayChecked,
      totalDays: m.totalDays,
      maxStreak: m.maxStreak,
      chests: m.chests,
      lastDate: m.lastDate,
      points: points,
      date: t,
      month: cal.month, monthLabel: cal.label, monthDays: cal.monthDays,
      monthChecked: cal.days, monthRate: cal.rate, daysInMonth: cal.daysInMonth, firstWeekday: cal.firstWeekday,
      calendar: cal.cells, trend: trend,
    })
  })

  reg('checkin/calendar', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    const userId = String(payload.userId || '')
    if (!groupId || !userId) return fail('缺少参数', 400)
    const loaded = await loadUser(coll, groupId, userId)
    return ok(buildCalendar(loaded.byDate, payload.month))
  })

  // ── 群维度概览 ──
  reg('checkin/summary', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    if (!groupId) return fail('缺少 groupId', 400)
    const span = Math.min(Math.max(num(payload.days, 30), 1), 90)
    const t = today()
    const from = shift(t, -(span - 1))
    const rows = await coll(COL_REC).find({ groupId: groupId }).toArray()
    const byDate = {}
    const users = {}
    let total = 0
    for (const x of rows) {
      const k = normDate(x.date)
      if (!k || k < from || k > t) continue
      total++
      users[x.userId] = true
      byDate[k] = (byDate[k] || 0) + 1
    }
    const raw = []
    for (let i = span - 1; i >= 0; i--) {
      const k = shift(t, -i)
      raw.push({ date: k, day: Number(k.slice(8, 10)), count: byDate[k] || 0 })
    }
    const maxCount = raw.reduce(function (m, x) { return Math.max(m, x.count) }, 0)
    const daily = raw.map(function (x) { return Object.assign({}, x, { percent: maxCount ? Math.round(x.count / maxCount * 100) : 0 }) })
    const prof = await coll(COL_PROFILE).find({ groupId: groupId }).toArray()
    return ok({
      days: span, totalCheckins: total, activeUsers: Object.keys(users).length, maxCount: maxCount,
      avgPerDay: Math.round(total / span * 10) / 10,
      todayCount: byDate[t] || 0, profileCount: prof.length, daily: daily,
    })
  })

  // ── 成就 ──
  reg('checkin/achievements', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    const userId = String(payload.userId || '')
    if (!groupId || !userId) return fail('缺少参数', 400)
    const loaded = await loadUser(coll, groupId, userId)
    const m = metricsOf(loaded.byDate, loaded.chests)
    const got = await coll(COL_ACHV).find({ groupId: groupId, userId: userId }).toArray()
    const has = {}
    for (const x of got) has[x.key] = true
    const list = ACHIEVEMENTS.map(function (a) {
      const cur = num(m[a.metric], 0)
      return {
        key: a.key, name: a.name, icon: a.icon, desc: a.desc, metric: a.metric, target: a.value,
        current: Math.min(cur, a.value),
        percent: Math.min(100, Math.round(cur / a.value * 100)),
        unlocked: !!has[a.key],
      }
    })
    return ok({ list: list, unlockedCount: list.filter(function (x) { return x.unlocked }).length, total: list.length, metrics: m })
  })

  // ── 排行榜（优先读档案；无档案时回退现算，兼容老数据）──
  reg('checkin/rank', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    if (!groupId) return fail('缺少 groupId', 400)
    const type = String(payload.type || 'total')
    const top = Math.min(Math.max(num(payload.limit, 10), 1), 50)
    const field = type === 'streak' ? 'curStreak' : 'totalDays'

    const profs = await coll(COL_PROFILE).find({ groupId: groupId }).toArray()
    let list = profs.filter(function (x) { return num(x.totalDays, 0) > 0 || num(x.curStreak, 0) > 0 })
      .map(function (x) {
        return {
          _id: x.userId, userId: x.userId, nickname: x.nickname || x.userId,
          totalDays: num(x.totalDays, 0), curStreak: num(x.curStreak, 0),
          maxStreak: num(x.maxStreak, 0), chests: num(x.chests, 0),
        }
      })
    if (!list.length) {
      // 老数据没有档案 ⇒ 现场归并
      const all = await coll(COL_REC).find({ groupId: groupId }).toArray()
      const byUser = {}
      for (const x of all) {
        const k = normDate(x.date)
        if (!k) continue
        if (!byUser[x.userId]) byUser[x.userId] = { nickname: x.nickname || x.userId, byDate: {}, chests: 0 }
        byUser[x.userId].byDate[k] = { dateKey: k, isMakeup: !!x.isMakeup }
        if (num(x.chest, 0) > 0) byUser[x.userId].chests++
      }
      list = Object.keys(byUser).map(function (uid) {
        const m = metricsOf(byUser[uid].byDate, byUser[uid].chests)
        return {
          _id: uid, userId: uid, nickname: byUser[uid].nickname,
          totalDays: m.totalDays, curStreak: m.curStreak, maxStreak: m.maxStreak, chests: m.chests,
        }
      })
    }
    list.sort(function (a, b) {
      return (b[field] || 0) - (a[field] || 0) || (b.totalDays || 0) - (a.totalDays || 0)
    })
    return ok(list.slice(0, top), type === 'streak' ? '连续签到榜' : '累计签到榜')
  })

  // ── 每日任务 ──
  reg('checkin/tasks', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    const userId = String(payload.userId || '')
    if (!groupId || !userId) return fail('缺少参数', 400)
    const cfg = await getConfig(coll, groupId)
    const t = today()
    const tpl = (Array.isArray(cfg.tasks) && cfg.tasks.length) ? cfg.tasks : TASK_TEMPLATES
    const prog = await loadProgress(coll, groupId, userId, t)
    const claims = await loadClaims(coll, groupId, userId, t)
    const tasks = tpl.map(function (x) {
      const target = Math.max(num(x.target, 1), 1)
      const cur = Math.min(num(prog[x.key], 0), target)
      const completed = cur >= target
      const claimed = !!claims[x.key]
      return {
        key: x.key, name: x.name, icon: x.icon || '📋', target: target,
        points: Math.min(Math.max(num(x.points, 0), 0), MAX_TASK_REWARD),
        progress: cur, percent: Math.round(cur / target * 100),
        completed: completed, claimed: claimed, claimable: completed && !claimed,
        statusText: claimed ? '已领取' : (completed ? '可领取' : '进行中'),
      }
    })
    return ok({
      date: t, tasks: tasks, total: tasks.length,
      completedCount: tasks.filter(function (x) { return x.completed }).length,
      claimedCount: tasks.filter(function (x) { return x.claimed }).length,
    })
  })

  // ── 上报任务进度（供其他业务调用）──
  reg('checkin/progress', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    const userId = String(payload.userId || '')
    const taskKey = String(payload.taskKey || '')
    if (!groupId || !userId || !taskKey) return fail('缺少参数', 400)
    const n = Math.min(Math.max(num(payload.inc, 1), 1), 50)
    await addProgress(coll, groupId, userId, taskKey, n)
    return ok({ taskKey: taskKey, inc: n }, '进度已更新')
  })

  // ── 领取任务奖励（唯一 _id 当原子锁）──
  reg('checkin/claimTask', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    const userId = String(payload.userId || '')
    const taskKey = String(payload.taskKey || '')
    if (!groupId || !userId || !taskKey) return fail('缺少参数', 400)
    const t = today()
    const cfg = await getConfig(coll, groupId)
    const tpl = (Array.isArray(cfg.tasks) && cfg.tasks.length) ? cfg.tasks : TASK_TEMPLATES
    const task = tpl.filter(function (x) { return x.key === taskKey })[0]
    if (!task) return fail('任务不存在', 404)

    const target = Math.max(num(task.target, 1), 1)
    const prog = await loadProgress(coll, groupId, userId, t)
    if (num(prog[taskKey], 0) < target) {
      return fail('任务尚未完成（' + num(prog[taskKey], 0) + '/' + target + '）', 400)
    }
    const pts = Math.min(Math.max(num(task.points, 0), 0), MAX_TASK_REWARD)
    const cid = ['ckc', groupId, userId, t, taskKey].join('_')
    // 🚨 内存库 insertOne 是 Map.set，重复 _id 不报错 ⇒ 必须先查一次
    if (await coll(COL_CLAIMS).findOne({ _id: cid })) return fail('今日已领取过该任务奖励', 400)
    try {
      await coll(COL_CLAIMS).insertOne({ _id: cid, groupId: groupId, userId: userId, taskKey: taskKey, date: t, points: pts, claimedAt: new Date() })
    } catch (e) {
      return fail('今日已领取过该任务奖励', 400)
    }
    let points = 0
    try {
      points = await addPoints(botOf(user), coll, groupId, userId, payload.nickname, pts)
    } catch (e) {
      await coll(COL_CLAIMS).deleteOne({ _id: cid }) // 发分失败回滚占位
      return fail('发放奖励失败，请重试', 500)
    }
    return ok({ taskKey: taskKey, points: pts, balance: points, message: '🎁 领取成功！+' + pts + ' 积分（当前 ' + points + '）' }, '领取成功')
  })

  // ── 群任务：创建 / 完成 / 列表 / 关闭 ──
  reg('checkin/createTask', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    const title = String(payload.title || '').trim().slice(0, 60)
    if (!groupId || !title) return fail('缺少 groupId 或 title', 400)
    const reward = Math.min(Math.max(num(payload.reward, 0), 0), MAX_TASK_REWARD)
    const now = Date.now()
    const id = 'gt_' + now.toString(36) + Math.random().toString(36).slice(2, 6)
    await coll(COL_TASKS).insertOne({
      _id: id, botAppId: String(user.botAppId || ''),
      groupId: groupId, title: title,
      desc: String(payload.desc || '').slice(0, 300),
      reward: reward, type: String(payload.type || 'once'),
      deadline: num(payload.deadline, 0) || null,
      participants: [], completed: [], status: 'active',
      creatorId: String(payload.creatorId || ''), createdAt: new Date(now),
    })
    return ok({ _id: id, id: id, reward: reward }, '任务已创建')
  })

  reg('checkin/completeTask', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const taskId = String(payload.taskId || payload.id || '')
    const userId = String(payload.userId || '')
    if (!taskId || !userId) return fail('缺少参数', 400)
    const t = await coll(COL_TASKS).findOne({ _id: taskId })
    if (!t) return fail('任务不存在', 404)
    if (t.status && t.status !== 'active') return fail('该任务已关闭', 400)
    if (t.deadline && Date.now() > num(t.deadline, 0)) return fail('该任务已过期', 400)
    const rw = Math.min(Math.max(num(t.reward, 0), 0), MAX_TASK_REWARD)
    const did = ['ckd', taskId, userId].join('_')
    if (await coll(COL_DONE).findOne({ _id: did })) return fail('你已完成过该任务', 400)
    try {
      await coll(COL_DONE).insertOne({ _id: did, taskId: taskId, groupId: t.groupId, userId: userId, nickname: String(payload.nickname || userId).slice(0, 40), points: rw, createdAt: new Date() })
    } catch (e) {
      return fail('你已完成过该任务', 400)
    }
    let points = 0
    try {
      points = await addPoints(botOf(user), coll, t.groupId, userId, payload.nickname, rw)
    } catch (e) {
      await coll(COL_DONE).deleteOne({ _id: did })
      return fail('发放奖励失败，请重试', 500)
    }
    // completed 只作展示口径，权威去重靠 checkinTaskCompletions
    const list = (t.completed || []).filter(function (x) { return x !== userId }).concat([userId])
    await coll(COL_TASKS).updateOne({ _id: taskId }, { $set: { completed: list } })
    return ok({ reward: rw, points: points, message: '🎉 任务完成！获得 ' + rw + ' 积分（当前 ' + points + '）' }, '任务完成')
  })

  reg('checkin/getTasks', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    if (!groupId) return fail('缺少 groupId', 400)
    const status = String(payload.status || 'active')
    const userId = String(payload.userId || '')
    let rows = (await coll(COL_TASKS).find({ groupId: groupId }).toArray())
    if (status && status !== 'all') rows = rows.filter(function (t) { return (t.status || 'active') === status })
    rows.sort(function (a, b) { return new Date(b.createdAt || 0) - new Date(a.createdAt || 0) })
    rows = rows.slice(0, 50)
    let doneSet = {}
    if (userId) {
      const d = await coll(COL_DONE).find({ groupId: groupId, userId: userId }).toArray()
      for (const x of d) doneSet[x.taskId] = true
    }
    const now = Date.now()
    return ok(rows.map(function (t) {
      const dl = num(t.deadline, 0)
      return {
        _id: t._id, id: t._id, title: t.title, desc: t.desc || '', reward: num(t.reward, 0),
        type: t.type || 'once', status: t.status || 'active',
        deadline: dl || null, deadlineText: dl ? fmtDate(dl) : '',
        expired: !!(dl && now > dl),
        doneCount: (t.completed || []).length,
        isCompleted: !!doneSet[t._id] || (t.completed || []).indexOf(userId) >= 0,
        createdAt: t.createdAt || null,
      }
    }))
  })

  reg('checkin/closeTask', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const taskId = String(payload.taskId || payload.id || '')
    if (!taskId) return fail('缺少 taskId', 400)
    const t = await coll(COL_TASKS).findOne({ _id: taskId })
    if (!t) return fail('任务不存在', 404)
    const status = String(payload.status || 'closed')
    await coll(COL_TASKS).updateOne({ _id: taskId }, { $set: { status: status, updatedAt: new Date() } })
    return ok({ taskId: taskId, status: status }, '已更新')
  })

  // ── 签到提醒到点扫描（供 scheduler 调用）──
  reg('checkin/checkReminders', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    const bj = new Date(Date.now() + 8 * 3600 * 1000)
    const hhmm = String(bj.getUTCHours()).padStart(2, '0') + ':' + String(bj.getUTCMinutes()).padStart(2, '0')
    const cfgs = await coll(COL_CFG).find({}).toArray()
    const out = []
    for (const raw of cfgs) {
      const cfg = Object.assign({}, DEFAULT_CFG, raw)
      if (cfg.remindEnabled !== true) continue
      if (String(cfg.remindTime || '') !== hhmm) continue
      out.push({ groupId: cfg.groupId, text: '⏰ 该签到啦！\n今天还没签到的同学，发送「签到」即可打卡～' })
    }
    return ok({ count: out.length, list: out, at: hhmm })
  })
}

module.exports = {
  regAll, ACHIEVEMENTS, TASK_TEMPLATES, DEFAULT_CFG, CFG_LIMITS,
  dateKey, today, shift, metricsOf,
}
