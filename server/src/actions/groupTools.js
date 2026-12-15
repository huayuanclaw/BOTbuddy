// 群工具中心 · 后端实现（桌面端新增域）。
//
// 数据集合：
//   group_tool_configs   工具配置，键 {ownerUserId, botAppId, toolId}
//   group_tool_states    各工具状态（宠物 / 摇一摇 / 变声 / 沉默 / 祈福 / 保底计数…）
//   group_tool_logs      交互流水（grouptool/logs 与 state 的统计源）
//   lottery_records      抽卡流水
//   fortune_logs         运势日志（一人一天一条，保证幂等）
//   truth_dare_questions 题库 / truth_dare_history 抽题历史
//   song_queue           播放队列 / song_catalog 曲库
//   welcome_logs         入群 / 告别流水
//   antispam_msgs        防刷屏采样消息
//   broadcast_groups     接收群开关 / broadcast_history 群发记录
//   word_filters         已有违禁词规则（wordfilter/* 写入，本模块只读）
//   word_filter_logs     已有命中日志（本模块 wordfilter_check 亦写入，同源）
//   points_accounts/points_ledger 统一积分钱包（pointsHub，跨群一份）
//   checkinRecords       签到流水（只读统计）
//   group_messages       群消息（只读统计）
//
// 铁律：双键隔离 scope(user)={ownerUserId,botAppId}；缺 botAppId 一律 fail-closed；
//       每个 action 真读写库或真计算，做不到即 handled:false + note，绝不假装成功。
// 合规：积分只做只读查询与签到同源统计，不提供任何资金往来入口。
const { scope, guard, ok, fail, newId } = require('./_common')
const S = require('../data/groupToolSpecs')

const SPECS = S.SPECS
const CATEGORIES = S.CATEGORIES
const byId = S.byId
const byCmd = S.byCmd
const allCmds = S.allCmds
const stats = S.stats
const DEFAULT_POOL = S.DEFAULT_POOL
const LOTTERY_TEMPLATES = S.LOTTERY_TEMPLATES
const WF_ACTIONS = S.WF_ACTIONS
const WF_MATCH_TYPES = S.WF_MATCH_TYPES
const ANTISPAM_DEFAULT = S.ANTISPAM_DEFAULT

const COL_CFG = 'group_tool_configs'
const COL_STATE = 'group_tool_states'
const COL_LOGS = 'group_tool_logs'

// ── 通用小工具 ──────────────────────────────────────────────
function num(v, d) { const n = Number(v); return isFinite(n) ? n : (d || 0) }
function clampNum(v, lo, hi, dft) {
  const n = Number(v)
  const base = isFinite(n) ? n : (isFinite(Number(dft)) ? Number(dft) : lo)
  return Math.min(Math.max(base, lo), hi)
}
function pad(n) { return String(n).padStart(2, '0') }
function bjDateKey(ts) {
  const t = (ts instanceof Date) ? ts.getTime() : Number(ts || Date.now())
  const d = new Date(t + 8 * 3600 * 1000)
  return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate())
}
function shiftDate(key, delta) {
  const p = String(key || '').split('-').map(Number)
  const ms = Date.UTC(p[0], (p[1] || 1) - 1, p[2] || 1) + (delta || 0) * 86400000
  return bjDateKey(ms)
}
function validDate(v) { return /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '' }
function hashSeed(str) {
  let h = 2166136261 >>> 0
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0 }
  return h >>> 0
}
function mulberry32(a) {
  return function () {
    a |= 0; a = a + 0x6D2B79F5 | 0
    let t = Math.imul(a ^ a >>> 15, 1 | a)
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t
    return ((t ^ t >>> 14) >>> 0) / 4294967296
  }
}
function docTime(d) {
  if (d == null) return 0
  if (typeof d === 'number') return d
  if (d instanceof Date) return d.getTime()
  const keys = ['ts', 'time', 'timestamp', 'createdAt', '_createTime', 'date', 'at']
  for (const k of keys) {
    const v = d[k]
    if (v === undefined || v === null || v === '') continue
    if (typeof v === 'number') return v
    if (v instanceof Date) return v.getTime()
    const t = new Date(v).getTime()
    if (!isNaN(t)) return t
  }
  return 0
}
function byTimeDesc(a, b) { return docTime(b) - docTime(a) }
function fmt(d) {
  const t = docTime(d)
  if (!t) return ''
  const x = new Date(t)
  return (x.getMonth() + 1) + '-' + pad(x.getDate()) + ' ' + pad(x.getHours()) + ':' + pad(x.getMinutes())
}
function stripCmd(text, cmd) {
  const t = String(text || '').trim()
  const c = String(cmd || '').trim()
  if (c && t.indexOf(c) >= 0) return t.slice(t.indexOf(c) + c.length).trim()
  const sp = t.search(/\s/)
  return sp >= 0 ? t.slice(sp + 1).trim() : ''
}
function getPath(o, p) {
  const parts = String(p).split('.')
  let cur = o
  for (const k of parts) { if (cur == null) return undefined; cur = cur[k] }
  return cur
}
function setPath(o, p, v) {
  const parts = String(p).split('.')
  let cur = o
  for (let i = 0; i < parts.length - 1; i++) {
    const k = parts[i]
    if (!cur[k] || typeof cur[k] !== 'object' || Array.isArray(cur[k])) cur[k] = {}
    cur = cur[k]
  }
  cur[parts[parts.length - 1]] = v
  return o
}
function deepMerge(base, patch) {
  const out = Array.isArray(base) ? base.slice() : Object.assign({}, base)
  if (!patch || typeof patch !== 'object') return out
  for (const k of Object.keys(patch)) {
    const v = patch[k]
    if (v && typeof v === 'object' && !Array.isArray(v) &&
        out[k] && typeof out[k] === 'object' && !Array.isArray(out[k])) {
      out[k] = deepMerge(out[k], v)
    } else out[k] = v
  }
  return out
}
function bigrams(s) {
  const a = []
  for (let i = 0; i < s.length - 1; i++) a.push(s.slice(i, i + 2))
  return a.length ? a : [s]
}
function maskText(t) {
  const s = String(t || '')
  return s.length <= 4 ? s.slice(0, 1) + '***' : s.slice(0, 2) + '***' + s.slice(-2)
}

// fail-closed：无登录态 401，无 botAppId 400，绝不回退演示数据
function requireBot(user) {
  const g = guard(user); if (g) return g
  if (!user.botAppId) return fail('未绑定激活机器人，操作被拒绝（fail-closed）', 400)
  return null
}

// ── 配置读写（按 spec 的 min/max/options 校验与 clamp）────────
function coerceField(fld, raw) {
  if (raw === undefined) return { skip: true }
  if (fld.type === 'boolean') {
    if (typeof raw === 'boolean') return { value: raw }
    if (raw === 'true' || raw === 1 || raw === '1') return { value: true }
    if (raw === 'false' || raw === 0 || raw === '0') return { value: false }
    return { error: fld.key + ' 需要布尔值' }
  }
  if (fld.type === 'number') {
    const n = Number(raw)
    if (!isFinite(n)) return { error: fld.key + ' 需要数字，收到 ' + String(raw) }
    const lo = fld.min !== undefined ? fld.min : -Infinity
    const hi = fld.max !== undefined ? fld.max : Infinity
    let v = n
    const clamped = []
    if (v < lo) { v = lo; clamped.push('min') }
    if (v > hi) { v = hi; clamped.push('max') }
    return { value: v, clamped: clamped }
  }
  if (fld.type === 'enum') {
    let v = raw
    if (!fld.options || fld.options.indexOf(v) < 0) {
      const nn = Number(raw)
      const hit = (fld.options || []).filter(function (o) { return o === nn })
      if (hit.length) v = hit[0]
      else return { error: fld.key + ' 必须是 ' + (fld.options || []).join('/') + ' 之一' }
    }
    return { value: v }
  }
  if (fld.type === 'string') {
    const s = String(raw)
    const mx = fld.max || 2000
    if (s.length > mx) return { error: fld.key + ' 超过 ' + mx + ' 字' }
    return { value: s }
  }
  if (fld.type === 'json') {
    if (raw === null || typeof raw !== 'object') return { error: fld.key + ' 需要对象或数组' }
    return { value: raw }
  }
  return { value: raw }
}
function validateConfig(spec, patch) {
  const clean = {}, errors = [], clamped = []
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return { clean: clean, errors: ['缺少配置内容（应为对象）'], clamped: clamped }
  }
  for (const fld of spec.configFields) {
    let raw = fld.key.indexOf('.') >= 0 ? getPath(patch, fld.key) : patch[fld.key]
    if (raw === undefined) {
      const top = fld.key.split('.')[0]
      if (patch[top] && typeof patch[top] === 'object') raw = getPath(patch, fld.key)
    }
    if (raw === undefined) continue
    const r = coerceField(fld, raw)
    if (r.error) { errors.push(r.error); continue }
    if (r.skip) continue
    if (r.clamped && r.clamped.length) clamped.push({ key: fld.key, from: raw, to: r.value })
    setPath(clean, fld.key, r.value)
  }
  // 抽卡：权重和必须 > 0，否则永远抽不出东西（假绿）
  if (spec.id === 'lottery' && clean.pool !== undefined) {
    if (!Array.isArray(clean.pool) || !clean.pool.length) errors.push('卡池 pool 必须是非空数组')
    else {
      const sum = clean.pool.reduce(function (s, p) { return s + num(p && p.weight, 0) }, 0)
      if (!(sum > 0)) errors.push('卡池总权重必须 > 0（当前 ' + sum + '）')
    }
  }
  return { clean: clean, errors: errors, clamped: clamped }
}
// 读路径同样夹紧：历史脏数据不能经由读路径生效
function normalizeConfig(spec, stored) {
  const cfg = deepMerge(spec.defaults || {}, stored || {})
  for (const fld of spec.configFields) {
    const cur = getPath(cfg, fld.key)
    if (fld.type === 'number') {
      let n = Number(cur)
      if (!isFinite(n)) n = Number(fld.default) || 0
      const lo = fld.min !== undefined ? fld.min : -Infinity
      const hi = fld.max !== undefined ? fld.max : Infinity
      setPath(cfg, fld.key, Math.min(Math.max(n, lo), hi))
    } else if (fld.options && cur !== undefined && fld.options.indexOf(cur) < 0) {
      setPath(cfg, fld.key, fld.default)
    }
  }
  return cfg
}
function cfgId(user, toolId) {
  return 'gtc_' + String(user.uid || '') + '_' + String(user.botAppId || '') + '_' + toolId
}
async function coreConfigGet(ctx, toolId) {
  const spec = byId(toolId)
  if (!spec) return {}
  const rec = await ctx.coll(COL_CFG).findOne(Object.assign({}, scope(ctx.user), { toolId: toolId }))
  return normalizeConfig(spec, (rec && rec.config) || {})
}
async function coreConfigSet(ctx, toolId, patch) {
  const spec = byId(toolId)
  if (!spec) return fail('未知工具 toolId=' + toolId, 404)
  const cur = await coreConfigGet(ctx, toolId)
  const v = validateConfig(spec, patch)
  if (v.errors.length) return fail('配置校验失败：' + v.errors.join('；'), 400)
  const merged = normalizeConfig(spec, deepMerge(cur, v.clean))
  const q = Object.assign({}, scope(ctx.user), { toolId: toolId })
  const exist = await ctx.coll(COL_CFG).findOne(q)
  const now = new Date()
  if (exist) {
    await ctx.coll(COL_CFG).updateOne(q, { $set: { config: merged, updatedAt: now } })
  } else {
    await ctx.coll(COL_CFG).insertOne(Object.assign(
      { _id: cfgId(ctx.user, toolId) }, scope(ctx.user),
      { toolId: toolId, config: merged, createdAt: now, updatedAt: now }))
  }
  const back = await ctx.coll(COL_CFG).findOne(q)
  return ok({ toolId: toolId, config: merged, clamped: v.clamped, saved: !!back },
    v.clamped.length ? '配置已保存（部分取值已夹紧）' : '配置已保存')
}
async function coreConfigGetAction(ctx, toolId) {
  const spec = byId(toolId)
  if (!spec) return fail('未知工具 toolId=' + toolId, 404)
  const cfg = await coreConfigGet(ctx, toolId)
  const rec = await ctx.coll(COL_CFG).findOne(Object.assign({}, scope(ctx.user), { toolId: toolId }))
  return ok({ toolId: toolId, name: spec.name, config: cfg, configured: !!rec,
    defaults: spec.defaults, fields: spec.configFields })
}

// ── 状态 / 流水 / 积分 ──────────────────────────────────────
function stateId(user, groupId, toolId, userId) {
  return 'gts_' + String(user.botAppId || '') + '_' + String(groupId || '') + '_' + toolId + '_' + String(userId || '')
}
async function readState(coll, user, groupId, toolId, userId) {
  return (await coll(COL_STATE).findOne({ _id: stateId(user, groupId, toolId, userId) })) || {}
}
async function writeState(coll, user, groupId, toolId, userId, patch) {
  const id = stateId(user, groupId, toolId, userId)
  const cur = (await coll(COL_STATE).findOne({ _id: id })) || {}
  const body = Object.assign({}, cur, patch || {}, scope(user),
    { groupId: groupId, toolId: toolId, userId: userId, updatedAt: new Date() })
  delete body._id
  if (cur._id) await coll(COL_STATE).updateOne({ _id: id }, { $set: body })
  else await coll(COL_STATE).insertOne(Object.assign({ _id: id }, body))
  return Object.assign({ _id: id }, body)
}
async function writeLog(coll, user, toolId, data) {
  const id = newId('gtl')
  const doc = Object.assign({ _id: id, id: id }, scope(user),
    { toolId: toolId, _createTime: new Date(), createdAt: new Date() }, data || {})
  await coll(COL_LOGS).insertOne(doc)
  return doc
}
function logView(l) {
  return { id: l.id || l._id, toolId: l.toolId, cmd: l.cmd || '', text: l.text || '',
    groupId: l.groupId || '', openid: l.openid || '', nick: l.nick || '',
    handled: l.handled !== false, createdAt: l.createdAt || null }
}
// ── 统一积分钱包（2026-11-19）：运势奖励 / 抽卡消耗 / 宠物消耗全走 pointsHub ──
// 老的按群 userPoints 集合退役，余额跨群一份（botAppId+userId）；fail-closed 拒绝赊账。
const hub = require('../pointsHub')
async function getPoints(coll, user, groupId, userId) {
  return hub.balance(coll, user.botAppId, userId)
}
// 与 checkin/* 同一钱包；返回值为余额数字（调用方不再取 .points）
async function addPoints(coll, user, groupId, userId, nick, delta) {
  const d = hub.num(delta, 0)
  if (d >= 0) {
    return hub.earn(coll, user.botAppId, userId, nick, d, '群工具奖励', { src: 'grouptool', groupId: groupId })
  }
  const r = await hub.spend(coll, user.botAppId, userId, nick, -d, '群工具消耗', { src: 'grouptool', groupId: groupId })
  return r.balance
}

// ── 违禁词命中判定 ──────────────────────────────────────────
function matchRule(rule, t) {
  const w = String(rule.word || '')
  if (!w) return false
  const mt = rule.matchType || 'exact'
  if (mt === 'exact') return t === w
  if (mt === 'fuzzy') return t.indexOf(w) >= 0
  if (mt === 'regex') { try { return new RegExp(w).test(t) } catch (e) { return false } }
  return false // pinyin / combo 不支持，如实标注
}
function ruleView(r) {
  return { id: r.id || r._id, word: r.word, matchType: r.matchType || 'exact',
    action: r.action || 'recall', priority: num(r.priority, 0),
    enabled: r.enabled !== false, groupId: r.groupId || '' }
}
async function coreWordfilterCheck(ctx, text, groupId, openid) {
  const rules = await ctx.coll('word_filters').find(scope(ctx.user)).toArray()
  const wfCfg = await coreConfigGet(ctx, 'wordfilter')
  const whitelist = Array.isArray(wfCfg.whitelist) ? wfCfg.whitelist : []
  const t = String(text || '')
  const active = rules.filter(function (r) {
    return r.enabled !== false && (!r.groupId || String(r.groupId) === groupId)
  }).sort(function (a, b) { return num(b.priority, 0) - num(a.priority, 0) })
  const unsupported = []
  let matched = null
  for (const r of active) {
    const mt = r.matchType || 'exact'
    if (mt === 'pinyin' || mt === 'combo') {
      if (unsupported.indexOf(mt) < 0) unsupported.push(mt)
      continue
    }
    if (matchRule(r, t)) { matched = r; break }
  }
  const inWhite = !!openid && (whitelist.indexOf(openid) >= 0 || whitelist.indexOf(String(openid)) >= 0)
  const action = matched ? (matched.action || wfCfg.defaultAction || 'recall') : null
  const hit = !!matched && !inWhite
  if (matched) {
    await writeLog(ctx.coll, ctx.user, 'wordfilter',
      { cmd: 'wordfilter_check', text: maskText(t), groupId: groupId, openid: openid, matched: true, action: action, rule: matched.word, handled: true })
    await ctx.coll('word_filter_logs').insertOne({
      _id: 'wfl_' + newId('w'), ownerUserId: ctx.user.uid || '', botAppId: ctx.user.botAppId || '',
      word: matched.word, action: action, groupId: groupId, userId: openid || '', nickname: '',
      maskText: maskText(t), _createTime: new Date(), createdAt: new Date(),
    })
  }
  return ok({
    matched: hit,
    action: hit ? action : null,
    rule: matched ? ruleView(matched) : null,
    defaultAction: wfCfg.defaultAction,
    defaultMuteMin: num(wfCfg.defaultMuteMin, 10),
    unsupported: unsupported,
    whitelisted: inWhite,
    ruleCount: active.length,
  })
}

// ══ 交互处理器（全部真读写库 / 真计算）══════════════════════

// 运势：appId+groupId+userId+date 确定性 seed，一人一天一次、隔天刷新
async function handleFortune(c) {
  const action = c.action || ''
  if (action === '祈福' || /祈福/.test(c.text || '')) return handlePray(c)
  const date = c.date, groupId = c.groupId, uid = c.openid || 'anon', nick = c.nick || uid
  const seed = hashSeed(c.user.botAppId + '|' + groupId + '|' + uid + '|' + date)
  const rnd = mulberry32(seed)
  const COL = 'fortune_logs'
  const q = Object.assign({}, scope(c.user), { groupId: groupId, userId: uid, date: date })
  const exist = await c.coll(COL).findOne(q)
  if (exist && exist.data) {
    return { content: exist.content, handled: true, data: Object.assign({}, exist.data, { cached: true }) }
  }
  const dimNames = ['事业', '财运', '感情', '健康', '社交']
  const dims = {}
  for (const d of dimNames) dims[d] = 40 + Math.floor(rnd() * 60)
  const vals = dimNames.map(function (d) { return dims[d] })
  const overall = Math.round(vals.reduce(function (a, b) { return a + b }, 0) / vals.length)
  const level = overall >= 85 ? '大吉' : overall >= 70 ? '吉' : overall >= 55 ? '平' : overall >= 40 ? '小凶' : '凶'
  const yiPool = ['摸鱼', '表白', '抽卡', '早睡', '复盘', '散步']
  const jiPool = ['熬夜', '冲动消费', '抬杠', '拖延', '暴食']
  const colors = ['红', '金', '蓝', '绿', '紫']
  const yi = yiPool[Math.floor(rnd() * yiPool.length)]
  const ji = jiPool[Math.floor(rnd() * jiPool.length)]
  const color = colors[Math.floor(rnd() * colors.length)]
  const luckyNum = 1 + Math.floor(rnd() * 9)

  let reward = 0, points
  if (c.cfg.rewardEnabled !== false) {
    reward = Math.max(0, Math.round(overall / 10 * clampNum(c.cfg.rewardScale, 0, 5, 1)))
    points = await addPoints(c.coll, c.user, groupId, uid, nick, reward)
  } else {
    points = await getPoints(c.coll, c.user, groupId, uid)
  }
  const lines = ['🔮 ' + nick + ' 的 ' + date + ' 运势【' + level + '】', '综合指数：' + overall + '/100']
  if (c.cfg.dimensionsEnabled !== false) lines.push('维度：' + dimNames.map(function (d) { return d + ' ' + dims[d] }).join(' · '))
  lines.push('宜：' + yi + '　忌：' + ji)
  if (c.cfg.luckyEnabled !== false) lines.push('幸运色：' + color + '　幸运数字：' + luckyNum)
  if (reward > 0) lines.push('🎁 运势奖励：+' + reward + ' 积分（当前 ' + points + '）')
  lines.push('（一人一天一次，隔天刷新）')
  const content = lines.join('\n')
  const data = { date: date, seed: seed, level: level, overall: overall, dimensions: dims,
    yi: yi, ji: ji, luckyColor: color, luckyNum: luckyNum, reward: reward, points: points, cached: false }
  await c.coll(COL).insertOne(Object.assign(
    { _id: 'ft_' + c.user.botAppId + '_' + groupId + '_' + uid + '_' + date }, scope(c.user),
    { groupId: groupId, userId: uid, date: date, seed: seed, content: content, data: data, createdAt: new Date() }))
  return { content: content, handled: true, data: data }
}

// 祈福：独立状态 + 流水
async function handlePray(c) {
  const date = c.date
  const st = await readState(c.coll, c.user, c.groupId, 'pray', c.openid || 'group')
  const total = num(st.total, 0) + 1
  const streak = st.lastDate === shiftDate(date, -1) ? num(st.streak, 0) + 1 : 1
  const todayCount = st.date === date ? num(st.todayCount, 0) + 1 : 1
  const state = await writeState(c.coll, c.user, c.groupId, 'pray', c.openid || 'group',
    { total: total, streak: streak, date: date, todayCount: todayCount, lastDate: date, lastAt: Date.now() })
  const content = '🙏 ' + (c.nick || c.openid || '群友') + ' 完成祈福：累计 ' + total +
    ' 次，连续 ' + streak + ' 天，今日第 ' + todayCount + ' 次。愿好运常伴～'
  return { content: content, handled: true, data: { total: total, streak: streak, todayCount: todayCount, state: state } }
}

// 抽卡：权重随机 / 扣积分 / dailyLimit / 保底 / 十连
async function handleLottery(c) {
  const action = c.action || ''
  const groupId = c.groupId, uid = c.openid || 'anon', nick = c.nick || uid, date = c.date
  const COL = 'lottery_records'
  if (/记录|history/.test(action)) {
    const rows = await c.coll(COL).find(Object.assign({}, scope(c.user), { groupId: groupId, userId: uid })).toArray()
    const sorted = rows.sort(byTimeDesc).slice(0, 50)
    const lines = sorted.map(function (r) {
      const res = r.result || {}
      return ' · ' + fmt(r.createdAt) + ' 【' + (res.rarity || '?') + '】' + (res.score >= 0 ? '+' : '') + num(res.score, 0)
    }).join('\n')
    return { content: '🎴 抽卡记录（' + rows.length + '）\n' + (lines || '暂无抽卡记录'),
      handled: true, data: { total: rows.length, list: sorted.map(function (r) { return { rarity: (r.result || {}).rarity, score: num((r.result || {}).score, 0), createdAt: r.createdAt } }) } }
  }
  if (/统计|stats/.test(action)) {
    const rows = await c.coll(COL).find(Object.assign({}, scope(c.user), { groupId: groupId })).toArray()
    const byUser = {}
    for (const r of rows) { const k = r.nickname || r.userId || '匿名'; byUser[k] = (byUser[k] || 0) + 1 }
    const list = Object.keys(byUser).map(function (k) { return { name: k, count: byUser[k] } }).sort(function (a, b) { return b.count - a.count })
    return { content: '🎴 抽卡统计：共 ' + rows.length + ' 次\n' + (list.map(function (x) { return ' · ' + x.name + ' ×' + x.count }).join('\n') || '（空）'),
      handled: true, data: { total: rows.length, byUser: list } }
  }
  if (/卡池|pool|模板|templates/.test(action)) {
    const pool = Array.isArray(c.cfg.pool) ? c.cfg.pool : DEFAULT_POOL.pool
    const sum = pool.reduce(function (s, p) { return s + num(p && p.weight, 0) }, 0)
    const lines = pool.map(function (p) {
      return '  ' + p.rarity + '：积分 ' + num(p.score, 0) + '，权重 ' + num(p.weight, 0) + '（' + (sum ? Math.round(num(p.weight, 0) / sum * 100) : 0) + '%）'
    }).join('\n')
    return { content: '🎴 当前卡池（总权重 ' + sum + '）\n' + lines +
      '\n单次消耗 ' + num(c.cfg.costPoints, 10) + '，每日 ' + num(c.cfg.dailyLimit, 3) + ' 次' +
      '\n可选模板：' + LOTTERY_TEMPLATES.map(function (t) { return t.key }).join('/'),
      handled: true, data: { pool: pool, totalWeight: sum, templates: LOTTERY_TEMPLATES } }
  }

  const pool = Array.isArray(c.cfg.pool) && c.cfg.pool.length ? c.cfg.pool : DEFAULT_POOL.pool
  const totalWeight = pool.reduce(function (s, p) { return s + num(p && p.weight, 0) }, 0)
  if (!(totalWeight > 0)) {
    return { content: '卡池总权重必须 > 0，请先在「卡池」配置权重', handled: false, note: '卡池权重和为 0，无法抽卡' }
  }
  const isTen = /十连/.test(action) || (c.payload && c.payload.ten === true)
  const limit = Math.max(1, num(c.cfg.dailyLimit, 3))
  const usedRows = await c.coll(COL).find(Object.assign({}, scope(c.user), { groupId: groupId, userId: uid, date: date })).toArray()
  const used = usedRows.length
  if (used >= limit) {
    return { content: '今日抽卡已达上限 ' + limit + ' 次，明天再来～', handled: true,
      data: { limited: true, used: used, limit: limit } }
  }
  const cost = isTen ? num(c.cfg.tenDrawCost, 90) : num(c.cfg.costPoints, 10)
  const bal = await getPoints(c.coll, c.user, groupId, uid)
  if (bal < cost) {
    return { content: '积分不足：需要 ' + cost + '，当前 ' + bal, handled: true,
      data: { insufficient: true, cost: cost, balance: bal } }
  }
  const pityState = await readState(c.coll, c.user, groupId, 'lottery_pity', uid)
  let sinceRare = num(pityState.sinceRare, 0)
  const pityOn = c.cfg.pityEnabled === true
  const pityCount = Math.max(1, num(c.cfg.pityCount, 50))
  const draws = isTen ? 10 : 1
  const results = []
  let netScore = 0
  for (let i = 0; i < draws; i++) {
    let chosen, forced = false
    if (pityOn && sinceRare + 1 >= pityCount) {
      forced = true
      const target = String(c.cfg.pityRarity || 'SSR')
      chosen = pool.filter(function (p) { return p.rarity === target })[0] || pool[0]
    } else {
      let r = Math.random() * totalWeight
      chosen = pool[pool.length - 1]
      for (const p of pool) { r -= num(p.weight, 0); if (r <= 0) { chosen = p; break } }
    }
    if (isTen && i === draws - 1) {
      const order = ['SSR', 'SR', 'R', 'N']
      const g = String(c.cfg.tenDrawGuarantee || 'SR')
      if (order.indexOf(chosen.rarity) > order.indexOf(g)) {
        chosen = pool.filter(function (p) { return p.rarity === g })[0] || chosen
      }
    }
    sinceRare = chosen.rarity === 'SSR' ? 0 : sinceRare + 1
    netScore += num(chosen.score, 0)
    results.push({ rarity: chosen.rarity, score: num(chosen.score, 0), weight: num(chosen.weight, 0), pity: forced })
  }
  await writeState(c.coll, c.user, groupId, 'lottery_pity', uid, { sinceRare: sinceRare, lastAt: Date.now() })
  const delta = -cost + netScore
  const balance = await addPoints(c.coll, c.user, groupId, uid, nick, delta)
  for (let i = 0; i < results.length; i++) {
    await c.coll(COL).insertOne(Object.assign(
      { _id: 'lty_' + c.user.botAppId + '_' + groupId + '_' + uid + '_' + date + '_' + used + '_' + i + '_' + newId('r').slice(-4) },
      scope(c.user),
      { groupId: groupId, userId: uid, nickname: nick, date: date, isTen: isTen, cost: cost,
        result: results[i], createdAt: new Date() }))
  }
  const content = '🎴 ' + nick + (isTen ? ' 十连' : ' 抽卡') + '结果：\n' +
    results.map(function (r, i) {
      return (i + 1) + '. 【' + r.rarity + '】积分 ' + (r.score >= 0 ? '+' : '') + r.score + (r.pity ? '（保底）' : '')
    }).join('\n') +
    '\n消耗 ' + cost + ' · 卡面积分 ' + (netScore >= 0 ? '+' : '') + netScore +
    ' · 当前积分 ' + balance + ' · 今日 ' + (used + 1) + '/' + limit
  return { content: content, handled: true,
    data: { results: results, isTen: isTen, cost: cost, netScore: netScore, balance: balance,
      used: used + 1, limit: limit, totalWeight: totalWeight } }
}

// 真心话 / 大冒险：双题库随机抽题，支持 加题 / 题库 / 历史
async function handleTruthDare(c) {
  const action = c.action || ''
  const COL = 'truth_dare_questions'
  const groupId = c.groupId
  const q = Object.assign({}, scope(c.user), { groupId: groupId })
  let bank = await c.coll(COL).find(q).toArray()
  if (!bank.length) {
    const seeds = [
      { type: 'truth', text: '你最近一次撒谎是什么时候？' },
      { type: 'truth', text: '说出在场一位群友的一个优点' },
      { type: 'dare', text: '用三种语气说一句自我介绍' },
      { type: 'dare', text: '给列表里第 3 个人发一句夸奖' },
    ]
    for (let i = 0; i < seeds.length; i++) {
      await c.coll(COL).insertOne(Object.assign(
        { _id: 'td_' + c.user.botAppId + '_' + groupId + '_seed_' + i, id: 'td_seed_' + i }, scope(c.user),
        { groupId: groupId, type: seeds[i].type, text: seeds[i].text, builtin: true, createdAt: new Date() }))
    }
    bank = await c.coll(COL).find(q).toArray()
  }
  if (/加题|add/.test(action)) {
    let raw = String((c.payload && c.payload.question) || '').trim()
    if (!raw) raw = stripCmd(c.text, action)
    if (!raw) raw = stripCmd(String((c.payload && c.payload.text) || ''), action)
    raw = String(raw || '').trim()
    if (!raw) return { content: '加题格式：真心话加题 <题目内容>', handled: false, note: '缺少题目内容' }
    const text = raw.slice(0, num(c.cfg.maxQuestionLen, 120))
    const type = /dare|大冒险/i.test(String((c.payload && c.payload.type) || action)) ? 'dare' : 'truth'
    const id = 'td_' + newId('q')
    await c.coll(COL).insertOne(Object.assign(
      { _id: id, id: id }, scope(c.user),
      { groupId: groupId, type: type, text: text, builtin: false, createdBy: c.openid || '', createdAt: new Date() }))
    return { content: '✅ 已加入' + (type === 'dare' ? '大冒险' : '真心话') + '题库：' + text,
      handled: true, data: { id: id, type: type, text: text, poolSize: bank.length + 1 } }
  }
  if (/题库|questions|list/.test(action)) {
    const truths = bank.filter(function (x) { return x.type !== 'dare' })
    const dares = bank.filter(function (x) { return x.type === 'dare' })
    return { content: '📚 题库（共 ' + bank.length + ' 题）\n真心话 ' + truths.length + '：\n' +
      (truths.map(function (x) { return ' · ' + x.text }).join('\n') || '（空）') +
      '\n大冒险 ' + dares.length + '：\n' + (dares.map(function (x) { return ' · ' + x.text }).join('\n') || '（空）'),
      handled: true, data: { list: bank.map(function (x) { return { id: x.id || x._id, type: x.type, text: x.text } }),
        truthCount: truths.length, dareCount: dares.length, poolSize: bank.length } }
  }
  if (/历史|history/.test(action)) {
    const rows = await c.coll('truth_dare_history').find(q).toArray()
    const sorted = rows.sort(byTimeDesc).slice(0, num(c.cfg.historyLimit, 50))
    return { content: '🕘 抽题历史（' + sorted.length + '）\n' +
      // 正文只展示题目与昵称；nick 缺失时绝不回退 userId（32 位 openid 是技术字段，禁止进用户可见正文）。
      (sorted.map(function (h) { return ' · [' + (h.type === 'dare' ? '大冒险' : '真心话') + '] ' + h.text + (h.nick ? ' — ' + h.nick : '') }).join('\n') || '（空）'),
      handled: true, data: { list: sorted, total: rows.length } }
  }
  const dare = /大冒险|dare/.test(action)
  const candidates = bank.filter(function (x) { return dare ? x.type === 'dare' : x.type !== 'dare' })
  const drawPool = candidates.length ? candidates : bank
  if (!drawPool.length) {
    return { content: '题库为空，请先发送「真心话加题 <内容>」', handled: true, data: { poolSize: 0, empty: true } }
  }
  const picked = drawPool[Math.floor(Math.random() * drawPool.length)]
  await c.coll('truth_dare_history').insertOne(Object.assign(
    { _id: 'tdh_' + newId('h') }, scope(c.user),
    { groupId: groupId, type: picked.type, text: picked.text, userId: c.openid || '', nick: c.nick || '', createdAt: new Date() }))
  return { content: '🎯 ' + (c.nick || '群友') + ' 抽中【' + (dare ? '大冒险' : '真心话') + '】\n' + picked.text,
    handled: true, data: { type: picked.type, text: picked.text, picked: picked.text,
      pool: drawPool.map(function (x) { return x.text }), poolSize: drawPool.length } }
}

// 点歌：队列增删查有序 / 选歌 / 切歌 / 翻页 / 搜歌 / 点歌榜
async function handleSong(c) {
  const action = c.action || ''
  const COL = 'song_queue'
  const groupId = c.groupId
  const q = Object.assign({}, scope(c.user), { groupId: groupId })
  const readQueue = async function () {
    const rows = await c.coll(COL).find(q).toArray()
    return rows.filter(function (r) { return r.status !== 'done' })
      .sort(function (a, b) { return num(a.pos, 0) - num(b.pos, 0) || docTime(a.createdAt) - docTime(b.createdAt) })
  }
  if (/搜歌|search/.test(action)) {
    const CAT = 'song_catalog'
    let cat = await c.coll(CAT).find(scope(c.user)).toArray()
    if (!cat.length) {
      const seeds = [
        { title: '晴天', artist: '周杰伦' }, { title: '起风了', artist: '买辣椒也用券' },
        { title: '海阔天空', artist: 'Beyond' }, { title: '平凡之路', artist: '朴树' },
        { title: '夜空中最亮的星', artist: '逃跑计划' }, { title: '稻香', artist: '周杰伦' },
        { title: '孤勇者', artist: '陈奕迅' }, { title: '春日漫游', artist: '轻音乐' },
      ]
      for (let i = 0; i < seeds.length; i++) {
        await c.coll(CAT).insertOne(Object.assign(
          { _id: 'sc_' + c.user.botAppId + '_' + i }, scope(c.user),
          { title: seeds[i].title, artist: seeds[i].artist, createdAt: new Date() }))
      }
      cat = await c.coll(CAT).find(scope(c.user)).toArray()
    }
    const kw = String((c.payload && (c.payload.keyword || c.payload.q || c.payload.song)) || stripCmd(c.text, action) || '').trim()
    const list = kw ? cat.filter(function (s) { return String(s.title).indexOf(kw) >= 0 || String(s.artist).indexOf(kw) >= 0 })
                    : cat.slice(0, num(c.cfg.pageSize, 5))
    return { content: '🔎 搜歌「' + (kw || '全部') + '」：\n' +
      (list.map(function (s, i) { return (i + 1) + '. ' + s.title + ' - ' + s.artist }).join('\n') || '未找到相关歌曲'),
      handled: true, data: { list: list, keyword: kw } }
  }
  if (/清空|clear/.test(action)) {
    const rows = await c.coll(COL).find(q).toArray()
    for (const r of rows) await c.coll(COL).deleteOne({ _id: r._id })
    return { content: '🧹 播放队列已清空（' + rows.length + ' 首）', handled: true, data: { cleared: rows.length } }
  }
  if (/队列|list|翻页/.test(action)) {
    const queue = await readQueue()
    const pageSize = Math.max(1, num(c.cfg.pageSize, 5))
    const page = Math.max(1, num(c.payload && c.payload.page, 1))
    const slice = queue.slice((page - 1) * pageSize, page * pageSize)
    return { content: '🎵 播放队列（' + queue.length + ' 首，第 ' + page + ' 页）\n' +
      (slice.map(function (s, i) { return ((page - 1) * pageSize + i + 1) + '. ' + s.title + (s.nick ? ' — ' + s.nick : '') }).join('\n') || '（队列为空）'),
      handled: true, data: { queue: queue.map(function (s) { return { id: s.id || s._id, title: s.title, by: s.by, nick: s.nick, pos: s.pos } }),
        page: page, pageSize: pageSize, total: queue.length, titles: queue.map(function (s) { return s.title }) } }
  }
  if (/点歌榜/.test(action)) {
    const rows = await c.coll(COL).find(q).toArray()
    const by = {}
    for (const r of rows) { const k = r.nick || r.by || '匿名'; by[k] = (by[k] || 0) + 1 }
    const list = Object.keys(by).map(function (k) { return { name: k, count: by[k] } }).sort(function (a, b) { return b.count - a.count })
    return { content: '🏆 点歌榜\n' + (list.map(function (x, i) { return (i + 1) + '. ' + x.name + ' ×' + x.count }).join('\n') || '（空）'),
      handled: true, data: { list: list } }
  }
  if (/切歌|next/.test(action)) {
    const queue = await readQueue()
    const head = queue[0]
    if (head) await c.coll(COL).updateOne({ _id: head._id }, { $set: { status: 'done', playedAt: new Date() } })
    const rest = queue.slice(1)
    return { content: head
      ? ('⏭️ 已切过《' + head.title + '》，下一首：' + (rest[0] ? '《' + rest[0].title + '》' : '（队列空）'))
      : '队列为空，无可切歌曲',
      handled: true, data: { played: head ? { title: head.title } : null,
        next: rest[0] ? { title: rest[0].title } : null, remaining: rest.length } }
  }
  if (/选歌/.test(action)) {
    const idx = num(c.payload && (c.payload.index || c.payload.no), stripCmd(c.text, action))
    const queue = await readQueue()
    const pick = queue[Math.max(0, idx - 1)]
    if (!pick) return { content: '选歌序号超出队列范围', handled: false, note: '序号无效' }
    await c.coll(COL).updateOne({ _id: pick._id }, { $set: { status: 'playing', pickedAt: new Date() } })
    return { content: '✅ 已选《' + pick.title + '》为当前播放', handled: true, data: { picked: { title: pick.title } } }
  }
  const title = String((c.payload && (c.payload.song || c.payload.title)) || stripCmd(c.text, action) || '').trim()
  if (!title) return { content: '点歌格式：点歌 <歌名>', handled: false, note: '缺少歌名' }
  const queue = await readQueue()
  const qlimit = num(c.cfg.queueLimit, 20)
  if (queue.length >= qlimit) {
    return { content: '队列已满（上限 ' + qlimit + '），请先切歌或清空', handled: true, data: { full: true } }
  }
  const maxPos = queue.reduce(function (m, r) { return Math.max(m, num(r.pos, 0)) }, 0)
  const id = 'sq_' + newId('s')
  await c.coll(COL).insertOne(Object.assign(
    { _id: id, id: id }, scope(c.user),
    { groupId: groupId, title: title, by: c.openid || '', nick: c.nick || '', pos: maxPos + 1, status: 'queued', createdAt: new Date() }))
  const after = await readQueue()
  return { content: '🎵 已加入队列《' + title + '》（第 ' + after.length + ' 位）',
    handled: true, data: { id: id, title: title, pos: maxPos + 1, queueSize: after.length,
      queue: after.map(function (s) { return s.title }) } }
}

// 入群欢迎：模板 {nick} 占位替换，真落库
async function handleWelcome(c) {
  const action = c.action || ''
  const isGoodbye = /告别/.test(action)
  const tpl = String(isGoodbye ? (c.cfg.goodbyeText || '{nick} 离开了本群') : (c.cfg.welcomeText || '欢迎 {nick} 加入本群～'))
  const nick = c.nick || '新成员'
  const rendered = tpl.replace(/\{nick\}/g, nick).replace(/\{昵称\}/g, nick)
  const id = 'wc_' + newId('w')
  await c.coll('welcome_logs').insertOne(Object.assign(
    { _id: id, id: id }, scope(c.user),
    { groupId: c.groupId, type: isGoodbye ? 'goodbye' : 'welcome', userId: c.openid || '', nick: nick,
      template: tpl, content: rendered, createdAt: new Date() }))
  return { content: rendered, handled: true,
    data: { type: isGoodbye ? 'goodbye' : 'welcome', template: tpl, nick: nick, rendered: rendered, id: id } }
}

// 防刷屏：rateLimit / repeatLimit / similarityLimit / lengthLimit 真判命中 + 处罚级别
function similarityScan(hist, text, th, now, win) {
  if (!text || text.length < 2) return false
  const g1 = bigrams(text)
  for (const m of hist) {
    if (now - num(m.ts, 0) > win * 1000) continue
    const t = String(m.text || '')
    if (t.length < 2) continue
    const g2 = bigrams(t)
    const inter = g1.filter(function (x) { return g2.indexOf(x) >= 0 }).length
    const union = Array.from(new Set(g1.concat(g2))).length
    if (union && inter / union >= th) return true
  }
  return false
}
async function handleAntispam(c) {
  const action = c.action || ''
  const groupId = c.groupId, uid = c.openid || 'anon', now = num(c.payload && c.payload.now, Date.now())
  const COL = 'antispam_msgs'
  if (/统计|stats/.test(action)) {
    const rows = await c.coll(COL).find(Object.assign({}, scope(c.user), { groupId: groupId })).toArray()
    const hits = rows.filter(function (r) { return r.matched })
    return { content: '🔇 防刷屏统计：采样 ' + rows.length + ' 条，命中 ' + hits.length + ' 条',
      handled: true, data: { total: rows.length, hits: hits.length, list: hits.slice(-20) } }
  }
  const text = String(c.text || (c.payload && c.payload.text) || (c.payload && c.payload.content) || '').trim()
  const rateWin = num(getPath(c.cfg, 'rateLimit.timeWindow'), 10)
  const rateMax = num(getPath(c.cfg, 'rateLimit.maxMessages'), 5)
  const repMax = num(getPath(c.cfg, 'repeatLimit.maxRepeat'), 3)
  const repWin = num(getPath(c.cfg, 'repeatLimit.timeWindow'), 60)
  const simTh = num(getPath(c.cfg, 'similarityLimit.threshold'), 0.8)
  const maxLen = num(getPath(c.cfg, 'lengthLimit.maxLength'), 500)
  const hist = await c.coll(COL).find(Object.assign({}, scope(c.user), { groupId: groupId, userId: uid })).toArray()
  const cur = Object.assign({ _id: 'as_' + newId('m') }, scope(c.user),
    { groupId: groupId, userId: uid, text: text, ts: now, matched: false, createdAt: new Date(now) })
  await c.coll(COL).insertOne(cur)
  const rateRecent = hist.filter(function (m) { return now - num(m.ts, 0) <= rateWin * 1000 }).concat([cur])
  const repRecent = hist.filter(function (m) {
    return now - num(m.ts, 0) <= repWin * 1000 && String(m.text || '') === text
  }).concat([{ text: text, ts: now }])
  const reasons = []
  const rateHit = rateRecent.length > rateMax
  if (rateHit) reasons.push('频率超阈值（' + rateRecent.length + '/' + rateMax + ' @' + rateWin + 's）')
  const repeatHit = repRecent.length >= repMax
  if (repeatHit) reasons.push('重复内容（' + repRecent.length + '/' + repMax + '）')
  const simHit = similarityScan(hist, text, simTh, now, repWin)
  if (simHit) reasons.push('相似内容（阈值 ' + simTh + '）')
  const lenHit = text.length > maxLen
  if (lenHit) reasons.push('单条超长（' + text.length + '/' + maxLen + '）')
  const matched = rateHit || repeatHit || simHit || lenHit
  let penalty = null
  if (matched) {
    const levels = (Array.isArray(c.cfg.penaltyLevels) && c.cfg.penaltyLevels.length) ? c.cfg.penaltyLevels : ANTISPAM_DEFAULT.penaltyLevels
    const score = (rateHit ? 1 : 0) + (repeatHit ? 1 : 0) + (simHit ? 1 : 0) + (lenHit ? 1 : 0)
    penalty = levels[Math.min(levels.length - 1, Math.max(0, score - 1))] || levels[levels.length - 1]
    await c.coll(COL).updateOne({ _id: cur._id }, { $set: { matched: true, reasons: reasons, penalty: penalty } })
  }
  const content = matched
    ? '🔇 防刷屏命中【' + (penalty ? penalty.name : '处罚') + '】\n' +
      (penalty ? ('级别 L' + penalty.level + ' · 动作 ' + penalty.action + (penalty.muteMin ? ' · 禁言 ' + penalty.muteMin + ' 分钟' : '') + '\n') : '') +
      '原因：' + reasons.join('；')
    : '✅ 未命中防刷屏规则（窗口内 ' + rateRecent.length + '/' + rateMax + ' 条）'
  return { content: content, handled: true,
    data: { matched: matched, reasons: reasons, penalty: penalty, rateCount: rateRecent.length, rateMax: rateMax, repeatCount: repRecent.length } }
}

// 广播台：群列表 + 接收开关 + 群发记录
async function handleBroadcast(c) {
  const action = c.action || ''
  const groupId = c.groupId
  const GRP = 'broadcast_groups', HIS = 'broadcast_history'
  if (/群发记录|history|记录/.test(action)) {
    const rows = await c.coll(HIS).find(scope(c.user)).toArray()
    const sorted = rows.sort(byTimeDesc).slice(0, num(c.cfg.historyLimit, 100))
    return { content: '📻 群发记录（' + sorted.length + '）\n' +
      (sorted.map(function (r) { return ' · [' + fmt(r.createdAt) + '] ' + (r.content || '') + ' → ' + num(r.groupCount, 0) + ' 群' }).join('\n') || '（空）'),
      handled: true, data: { list: sorted, total: rows.length } }
  }
  if (/群发|send/.test(action)) {
    const content = String((c.payload && (c.payload.content || c.payload.text)) || '').trim()
    if (!content) return { content: '群发格式：广播 群发 <内容>', handled: false, note: '缺少群发内容' }
    const groups = await c.coll(GRP).find(scope(c.user)).toArray()
    const on = groups.filter(function (g) { return g.enabled !== false })
    const id = 'bc_' + newId('b')
    await c.coll(HIS).insertOne(Object.assign(
      { _id: id, id: id }, scope(c.user),
      { groupId: groupId, content: content, groupCount: on.length,
        groupIds: on.map(function (g) { return g.groupId }), createdAt: new Date() }))
    return { content: '📻 已向 ' + on.length + ' 个接收群推送：' + content,
      handled: true, data: { id: id, content: content, groupCount: on.length, groupIds: on.map(function (g) { return g.groupId }) } }
  }
  const toggle = !!(c.payload && (c.payload.action === 'toggle' || c.payload.toggle === true))
  let rows = await c.coll(GRP).find(scope(c.user)).toArray()
  if (!rows.some(function (g) { return g.groupId === groupId })) {
    await c.coll(GRP).insertOne(Object.assign(
      { _id: 'bg_' + c.user.botAppId + '_' + groupId }, scope(c.user),
      { groupId: groupId, enabled: c.cfg.defaultOn !== false, createdAt: new Date() }))
    rows = await c.coll(GRP).find(scope(c.user)).toArray()
  }
  if (toggle) {
    const g = rows.filter(function (x) { return x.groupId === groupId })[0]
    const next = !(g && g.enabled !== false)
    await c.coll(GRP).updateOne({ _id: g._id }, { $set: { enabled: next, updatedAt: new Date() } })
    rows = await c.coll(GRP).find(scope(c.user)).toArray()
  }
  const list = rows.map(function (g) { return { groupId: g.groupId, enabled: g.enabled !== false } })
  const onCount = list.filter(function (g) { return g.enabled }).length
  return { content: '📻 多群广播台｜接收群 ' + list.length + ' 个（开启 ' + onCount + '）\n' +
    list.map(function (g) { return ' · ' + g.groupId + ' ' + (g.enabled ? '✅' : '⏸️') }).join('\n'),
    handled: true, data: { groups: list, total: list.length, enabled: onCount } }
}

// 活跃度：读 group_messages 真统计 1 / 7 / 30 天
async function handleActivity(c) {
  const action = c.action || ''
  if (/戳一戳|poke/.test(action)) {
    const st = await readState(c.coll, c.user, c.groupId, 'poke', c.openid || 'group')
    const total = num(st.total, 0) + 1
    await writeState(c.coll, c.user, c.groupId, 'poke', c.openid || 'group', { total: total, lastAt: Date.now() })
    return { content: '👆 ' + (c.nick || '群友') + ' 戳了戳机器人（累计 ' + total + ' 次）', handled: true, data: { total: total } }
  }
  const rows = await c.coll('group_messages').find({ groupId: c.groupId }).toArray()
  const scoped = rows.filter(function (r) { return !r.botAppId || r.botAppId === c.user.botAppId })
  const now = num(c.payload && c.payload.now, Date.now())
  const windows = (Array.isArray(c.cfg.windows) && c.cfg.windows.length) ? c.cfg.windows : [1, 7, 30]
  const topN = num(c.cfg.topN, 10)
  const out = windows.map(function (days) {
    const from = now - days * 86400000
    const inW = scoped.filter(function (r) { const t = docTime(r); return t >= from && t <= now + 86400000 })
    const by = {}
    for (const m of inW) { const k = m.userId || m.openid || m.nick || '匿名'; by[k] = (by[k] || 0) + 1 }
    const top = Object.keys(by).map(function (k) { return { userId: k, count: by[k] } })
      .sort(function (a, b) { return b.count - a.count }).slice(0, topN)
    return { days: days, count: inW.length, activeUsers: Object.keys(by).length, top: top }
  })
  const content = '📊 活跃度雷达（' + c.groupId + '）\n' + out.map(function (w) {
    return ' · ' + w.days + ' 天：' + w.count + ' 条 / ' + w.activeUsers + ' 人' +
      (w.top.length ? ('，TOP1 ' + (w.top[0].userId || '') + ' ' + w.top[0].count + ' 条') : '')
  }).join('\n')
  return { content: content, handled: true, data: { windows: out, groupId: c.groupId, sampled: scoped.length } }
}

// 积分 / 榜单：读 points_accounts（统一钱包）+ checkinRecords 真统计 TOP N（只读）
async function handleRank(c) {
  const groupId = c.groupId
  const topN = num(c.cfg.topN, 10)
  // 积分口径改读统一钱包 points_accounts（跨群）；签到次数仍读本群 checkinRecords
  const ptsAll = await c.coll(hub.COL_ACC).find({ botAppId: String(c.user.botAppId || '') }).toArray()
  const ck = await c.coll('checkinRecords').find({ groupId: groupId }).toArray()
  const map = {}
  for (const p of ptsAll) {
    const uid = String(p.userId || '')
    if (!uid) continue
    if (!map[uid]) map[uid] = { userId: uid, nickname: p.nickname || uid, points: 0, checkins: 0 }
    map[uid].points = num(p.points, 0)
    if (p.nickname) map[uid].nickname = p.nickname
  }
  for (const r of ck) {
    if (r.botAppId && r.botAppId !== c.user.botAppId) continue
    const uid = String(r.userId || '')
    if (!uid) continue
    if (!map[uid]) map[uid] = { userId: uid, nickname: r.nickname || uid, points: 0, checkins: 0 }
    map[uid].checkins++
  }
  const src = String((c.payload && c.payload.rankType) || c.cfg.rankSource || 'points')
  const field = (src === 'checkin' || src === 'active') ? 'checkins' : 'points'
  const list = Object.keys(map).map(function (k) { return map[k] })
    .sort(function (a, b) { return (num(b[field], 0) - num(a[field], 0)) || (num(b.points, 0) - num(a.points, 0)) })
  const top = list.slice(0, topN)
  const label = src === 'checkin' ? '签到榜' : src === 'active' ? '活跃榜' : '积分榜'
  return { content: '🏆 ' + label + ' TOP ' + top.length + '\n' +
    (top.map(function (x, i) { return (i + 1) + '. ' + (x.nickname || x.userId) + '　' + num(x[field], 0) + (field === 'points' ? ' 积分' : ' 次') }).join('\n') || '（暂无数据）'),
    handled: true, data: { list: list, top: top, field: field, source: src, totalUsers: list.length, groupId: groupId } }
}
async function dashboardStats(c) {
  const rows = await c.coll('group_messages').find({ groupId: c.groupId }).toArray()
  const scoped = rows.filter(function (r) { return !r.botAppId || r.botAppId === c.user.botAppId })
  const now = num(c.payload && c.payload.now, Date.now())
  const today = bjDateKey(now)
  const todayMsgs = scoped.filter(function (r) { return bjDateKey(docTime(r)) === today })
  const users = {}
  for (const m of todayMsgs) users[m.userId || m.openid || m.nick || '匿名'] = true
  const trendDays = num(c.cfg.trendDays, 30)
  const trend = []
  for (let i = trendDays - 1; i >= 0; i--) {
    const k = shiftDate(today, -i)
    trend.push({ date: k, count: scoped.filter(function (r) { return bjDateKey(docTime(r)) === k }).length })
  }
  return { content: '📈 群数据看板 ' + today + '\n今日消息 ' + todayMsgs.length + ' 条，活跃 ' + Object.keys(users).length + ' 人\n近 ' + trendDays + ' 天共 ' + scoped.length + ' 条消息',
    handled: true, data: { date: today, todayMessages: todayMsgs.length, activeUsers: Object.keys(users).length, trend: trend, total: scoped.length } }
}
async function dashboardRealtime(c) {
  const rows = await c.coll('group_messages').find({ groupId: c.groupId }).toArray()
  const scoped = rows.filter(function (r) { return !r.botAppId || r.botAppId === c.user.botAppId })
  const now = num(c.payload && c.payload.now, Date.now())
  const today = bjDateKey(now)
  const todayMsgs = scoped.filter(function (r) { return bjDateKey(docTime(r)) === today })
  const by = {}
  for (const m of todayMsgs) { const k = m.userId || m.openid || m.nick || '匿名'; by[k] = (by[k] || 0) + 1 }
  const top = Object.keys(by).map(function (k) { return { userId: k, count: by[k] } })
    .sort(function (a, b) { return b.count - a.count }).slice(0, num(c.cfg.topN, 10))
  return { content: '📈 实时 ' + today + '｜消息 ' + todayMsgs.length + ' 条 · 活跃 ' + Object.keys(by).length + ' 人' +
    (top.length ? ('\nTOP1 ' + (top[0].userId || '') + ' ' + top[0].count + ' 条') : ''),
    handled: true, data: { date: today, todayMessages: todayMsgs.length, activeUsers: Object.keys(by).length, top: top } }
}
async function dashboardCompare(c) {
  const rows = await c.coll('group_messages').find({ groupId: c.groupId }).toArray()
  const scoped = rows.filter(function (r) { return !r.botAppId || r.botAppId === c.user.botAppId })
  const now = num(c.payload && c.payload.now, Date.now())
  const today = bjDateKey(now), yest = shiftDate(today, -1)
  const t = scoped.filter(function (r) { return bjDateKey(docTime(r)) === today }).length
  const y = scoped.filter(function (r) { return bjDateKey(docTime(r)) === yest }).length
  const diff = t - y
  const pct = y ? Math.round(diff / y * 100) : (t ? 100 : 0)
  return { content: '📈 日对比｜今日 ' + t + ' 条 vs 昨日 ' + y + ' 条（' + (diff >= 0 ? '+' : '') + diff + '，' + (pct >= 0 ? '+' : '') + pct + '%）',
    handled: true, data: { today: today, yesterday: yest, todayCount: t, yesterdayCount: y, diff: diff, percent: pct } }
}
async function handleDashboard(c) {
  const action = c.action || ''
  if (/积分|榜单|签到榜|积分榜|活跃榜|rank/.test(action)) return handleRank(c)
  if (/实时|realtime/.test(action)) return dashboardRealtime(c)
  if (/对比|compare/.test(action)) return dashboardCompare(c)
  return dashboardStats(c)
}

// 群消息过滤看板 / 违禁词配置
async function handleWordfilterStats(c) {
  const cfg = await coreConfigGet(c, 'wordfilter')
  const rules = await c.coll('word_filters').find(scope(c.user)).toArray()
  const logs = await c.coll('word_filter_logs').find(scope(c.user)).toArray()
  const todayHits = logs.filter(function (l) { return bjDateKey(docTime(l)) === c.date }).length
  const byAction = {}
  for (const l of logs) { const a = l.action || 'unknown'; byAction[a] = (byAction[a] || 0) + 1 }
  return { content: '🧹 群消息过滤看板\n总开关：' + (cfg.enabled !== false ? '开启' : '关闭') +
    '\n默认动作：' + cfg.defaultAction + '（禁言 ' + num(cfg.defaultMuteMin, 10) + ' 分钟）' +
    '\n规则 ' + rules.length + ' 条（启用 ' + rules.filter(function (r) { return r.enabled !== false }).length + '）' +
    '\n今日命中 ' + todayHits + ' 次，累计 ' + logs.length + ' 次',
    handled: true, data: { config: cfg, ruleCount: rules.length, todayHits: todayHits, totalHits: logs.length, byAction: byAction } }
}
async function wordfilterExport(c) {
  const rules = await c.coll('word_filters').find(scope(c.user)).toArray()
  const list = rules.map(function (r) { return ruleView(r) })
  return { content: '📤 已导出 ' + list.length + ' 条违禁词规则', handled: true, data: { list: list, total: list.length } }
}
async function wordfilterPriority(c) {
  const id = String((c.payload && (c.payload.id || c.payload.ruleId)) || '')
  const p = Math.max(-99, Math.min(99, num(c.payload && c.payload.priority, 0)))
  let row = await c.coll('word_filters').findOne(Object.assign({}, scope(c.user), { id: id }))
  if (!row) row = await c.coll('word_filters').findOne(Object.assign({}, scope(c.user), { _id: id }))
  if (!row) return { content: '规则不存在：' + id, handled: false, note: '未找到规则' }
  await c.coll('word_filters').updateOne({ _id: row._id }, { $set: { priority: p } })
  return { content: '✅ 规则 ' + id + ' 优先级已设为 ' + p, handled: true, data: { id: id, priority: p } }
}
async function handleWordfilter(c) {
  const action = c.action || ''
  if (/导出|export/.test(action)) return wordfilterExport(c)
  if (/优先级|priority/.test(action)) return wordfilterPriority(c)
  const cfg = await coreConfigGet(c, 'wordfilter')
  const rules = await c.coll('word_filters').find(scope(c.user)).toArray()
  return { content: '🚫 违禁词管理｜规则 ' + rules.length + ' 条\n总开关 ' + (cfg.enabled !== false ? '开启' : '关闭') +
    ' · 默认动作 ' + cfg.defaultAction + '\n发送 grouptool/wordfilter_check 可做命中判定',
    handled: true, data: { config: cfg, ruleCount: rules.length, matchTypes: WF_MATCH_TYPES, actions: WF_ACTIONS } }
}

// 宠物 / 摇一摇 / 变声 / 沉默：各自状态与流水真落库
// 🚨 投喂/安抚/玩耍要扣统一积分（2026-11-19）：扣费在数值生效**之前**，不足如实拒绝绝不赊账；
//    无法识别用户（无 openid / group / anon）时不扣费也不拒绝 —— 群级演示路径，钱包必须落到具体人。
async function handlePet(c) {
  const action = c.action || ''
  const st = await readState(c.coll, c.user, c.groupId, 'pet', 'group')
  let hunger = num(st.hunger, 50), mood = num(st.mood, 50)
  let feed = num(st.feed, 0), pat = num(st.pat, 0), play = num(st.play, 0), label = '查看状态'
  let costKey = ''
  if (/投喂/.test(action)) { hunger = Math.min(num(c.cfg.maxHunger, 100), hunger + num(c.cfg.feedGain, 10)); feed++; label = '投喂'; costKey = 'pet_feed' }
  else if (/摸摸头|安抚/.test(action)) { mood = Math.min(100, mood + num(c.cfg.moodGain, 5)); pat++; label = '摸摸头'; costKey = 'pet_soothe' }
  else if (/玩耍/.test(action)) { mood = Math.min(100, mood + 2); play++; label = '玩耍'; costKey = 'pet_play' }
  let costNote = ''
  if (costKey) {
    const uid = String(c.openid || '')
    const chargeable = uid && uid !== 'group' && uid !== 'anon'
    const cost = await hub.getCost(c.coll, c.user.botAppId, costKey)
    if (cost > 0 && chargeable) {
      const r = await hub.spend(c.coll, c.user.botAppId, uid, c.nick, cost, '宠物' + label,
        { src: 'pet', groupId: c.groupId })
      if (!r.ok) {
        return { content: '⚠️ ' + r.message + '\n\n💡 发「签到」赚积分：每日签到 / 群签到 / 官方广告都行', handled: true,
          data: { insufficient: true, cost: cost, balance: r.balance, action: label } }
      }
      costNote = '\n本次消耗 ' + cost + ' 积分（余额 ' + r.balance + '）'
    }
  }
  const state = await writeState(c.coll, c.user, c.groupId, 'pet', 'group',
    { hunger: hunger, mood: mood, feed: feed, pat: pat, play: play, lastAction: label, lastAt: Date.now() })
  return { content: '🤖 群宠状态｜饱食度 ' + hunger + '/' + num(c.cfg.maxHunger, 100) + '　心情 ' + mood + '/100\n' +
    (label === '查看状态' ? '' : '本次操作：' + label + '\n') + '累计 投喂 ' + feed + ' · 摸摸头 ' + pat + ' · 玩耍 ' + play + costNote,
    handled: true, data: { hunger: hunger, mood: mood, feed: feed, pat: pat, play: play, action: label, state: state } }
}
async function handleShake(c) {
  const power = Math.max(1, Math.min(num(c.payload && c.payload.power, 1 + Math.floor(Math.random() * 10)), num(c.cfg.maxPower, 10)))
  const spells = ['✨ 火花一闪', '🌈 天降彩虹', '🐸 变成青蛙 3 秒', '🎁 捡到一颗糖', '🌪️ 卷起一阵风', '🦄 独角兽路过', '💤 全体犯困', '🍀 好运 +1']
  const spell = spells[Math.floor((Math.random() * 7 + power)) % spells.length]
  const st = await readState(c.coll, c.user, c.groupId, 'shake', c.openid || 'group')
  const total = num(st.total, 0) + 1
  await writeState(c.coll, c.user, c.groupId, 'shake', c.openid || 'group',
    { total: total, lastPower: power, lastSpell: spell, lastAt: Date.now() })
  return { content: '🎲 ' + (c.nick || '群友') + ' 摇一摇（力度 ' + power + '）→ ' + spell + '\n累计施法 ' + total + ' 次',
    handled: true, data: { power: power, spell: spell, total: total } }
}
async function handleSilence(c) {
  const st = await readState(c.coll, c.user, c.groupId, 'silence', c.openid || 'group')
  const total = num(st.total, 0) + 1
  const until = Date.now() + num(c.payload && c.payload.minutes, 10) * 60000
  const state = await writeState(c.coll, c.user, c.groupId, 'silence', c.openid || 'group',
    { total: total, active: true, until: until, lastAt: Date.now() })
  return { content: '🤫 沉默生效：' + (c.nick || '群友') + ' 进入静默（累计 ' + total + ' 次）',
    handled: true, data: { total: total, active: true, until: until, state: state } }
}
async function handleVoice(c) {
  const action = c.action || ''
  if (/沉默/.test(action) || /沉默/.test(c.text || '')) return handleSilence(c)
  const presets = (Array.isArray(c.cfg.presets) && c.cfg.presets.length) ? c.cfg.presets : ['默认']
  const wanted = String((c.payload && (c.payload.preset || c.payload.voice)) || '')
  const preset = presets.indexOf(wanted) >= 0 ? wanted : presets[Math.floor(Math.random() * presets.length)]
  const st = await readState(c.coll, c.user, c.groupId, 'voice', c.openid || 'group')
  const total = num(st.total, 0) + 1
  await writeState(c.coll, c.user, c.groupId, 'voice', c.openid || 'group',
    { total: total, lastPreset: preset, lastAt: Date.now() })
  return { content: '🔊 变声完成：音色「' + preset + '」\n可选音色：' + presets.join(' / ') + '\n累计变声 ' + total + ' 次',
    handled: true, data: { preset: preset, presets: presets, total: total } }
}

// ── 处理器表 / 未实现说明 ────────────────────────────────────
const HANDLERS = {
  'lottery': handleLottery,
  'fortune': handleFortune,
  'truth-dare': handleTruthDare,
  'pet': handlePet,
  'shake': handleShake,
  'voice': handleVoice,
  'music': handleSong,
  'welcome': handleWelcome,
  'antispam': handleAntispam,
  'broadcast': handleBroadcast,
  'activity': handleActivity,
  'dashboard': handleDashboard,
  'wordfilter-stats': handleWordfilterStats,
  'wordfilter': handleWordfilter,
}
const DISPATCH_STATUS = {
  'undercover': '该工具需要小程序侧「私聊派词 / 发言顺序 / 投票 / 结算」完整流程，桌面端暂未提供',
  'announcement': '该工具桌面端已有实现，请调用 announcement/* 对应 action',
  'tags': '该工具桌面端已有实现，请调用 tags/* 对应 action',
  'linkparser': '该工具桌面端已有实现，请调用 linkparser/* 对应 action',
  'checkin': '该工具桌面端已有实现，请调用 checkin/* 对应 action',
  'tasks': '该工具桌面端已有实现，请调用 task/* 对应 action',
  'daily': '该工具桌面端已有实现，请调用 daily_report2/* 对应 action',
  'subscribe': '该工具桌面端已有实现，请调用 subscribe/* 对应 action',
  'calendar': '该工具桌面端已有实现，请调用 calendar/* 对应 action',
}
const CMD_SET = {}
for (const cc of allCmds()) CMD_SET[cc] = true

function resolveCmd(cmd, text, toolIdOverride) {
  if (toolIdOverride) {
    const s = byId(toolIdOverride)
    if (s) return { spec: s, action: String(cmd || '默认').trim() || '默认' }
  }
  const raw = String(cmd || '').trim()
  if (CMD_SET[raw]) return { spec: byCmd(raw), action: raw }
  const head = raw.split(/\s+/)[0]
  if (CMD_SET[head]) return { spec: byCmd(head), action: head }
  const t = String(text || '').trim()
  let best = null
  for (const cc of allCmds()) {
    if (t === cc || t.indexOf(cc) === 0) {
      if (!best || cc.length > best.length) best = cc
    }
  }
  if (best) return { spec: byCmd(best), action: best }
  return null
}

// 统一交互入口：dispatch 与所有别名共用，绝不复制逻辑
async function runInteraction(ctx, toolId, action, extra) {
  const spec = byId(toolId)
  if (!spec) return ok({ content: '', toolId: toolId, handled: false, note: '未知工具 ' + toolId })
  if (!spec.dispatchable) {
    return ok({ content: '', toolId: toolId, handled: false,
      note: DISPATCH_STATUS[toolId] || spec.note || '该工具需要对应的完整实现' })
  }
  const payload = Object.assign({}, ctx.payload || {}, extra || {})
  const cfg = await coreConfigGet(ctx, toolId)
  if (cfg.enabled === false) {
    return ok({ content: '该工具已关闭（enabled=false）', toolId: toolId, handled: false, note: '工具配置已关闭' })
  }
  const c = {
    user: ctx.user, coll: ctx.coll, db: ctx.db, payload: payload,
    spec: spec, cfg: cfg, cmd: action, action: action,
    text: String(payload.text || payload.content || ''),
    groupId: String(payload.groupId || ''),
    openid: String(payload.openid || payload.userId || ''),
    nick: String(payload.nick || payload.nickname || ''),
    date: validDate(payload.date) || bjDateKey(Date.now()),
  }
  const handler = HANDLERS[toolId]
  if (!handler) return ok({ content: '', toolId: toolId, handled: false, note: '该工具需要交互处理器' })
  let out
  try { out = await handler(c) }
  catch (e) { return ok({ content: '', toolId: toolId, handled: false, note: '执行异常：' + ((e && e.message) || e) }) }
  await writeLog(ctx.coll, ctx.user, toolId,
    { cmd: action, text: String(c.text || '').slice(0, 200), groupId: c.groupId, openid: c.openid,
      nick: c.nick, handled: out.handled !== false })
  const body = { content: out.content || '', toolId: toolId, handled: out.handled !== false }
  if (out.keyboard) body.keyboard = out.keyboard
  if (out.data !== undefined) body.data = out.data
  if (out.note) body.note = out.note
  return ok(body)
}

// ── 薄封装工厂（别名转发到上面的真实实现）──────────────────────
function configGetAlias(toolId, transform) {
  return async function (ctx) {
    const rb = requireBot(ctx.user); if (rb) return rb
    const res = await coreConfigGetAction(ctx, toolId)
    if (transform && res.ok) return ok(transform(res.data))
    return res
  }
}
function omitMeta(p) {
  const out = {}
  const skip = ['toolId', 'config', 'action', 'cmd', 'text', 'groupId', 'openid', 'nick', 'date', 'payload', 'limit']
  for (const k of Object.keys(p || {})) if (skip.indexOf(k) < 0) out[k] = p[k]
  return out
}
function configSetAlias(toolId) {
  return async function (ctx) {
    const rb = requireBot(ctx.user); if (rb) return rb
    const p = ctx.payload || {}
    const patch = (p.config && typeof p.config === 'object' && !Array.isArray(p.config)) ? p.config : omitMeta(p)
    return coreConfigSet(ctx, toolId, patch)
  }
}
function interactionAlias(toolId, action, map) {
  return async function (ctx) {
    const rb = requireBot(ctx.user); if (rb) return rb
    const extra = map ? map(ctx.payload || {}) : {}
    return runInteraction(ctx, toolId, action, extra)
  }
}

// ══ regAll ════════════════════════════════════════════════
function regAll(reg) {
  // ── 目录 / 配置 / 状态 / 调度 / 流水 / 命中判定 ──
  reg('grouptool/catalog', async function (ctx) {
    const rb = requireBot(ctx.user); if (rb) return rb
    const cfgs = await ctx.coll(COL_CFG).find(scope(ctx.user)).toArray()
    const configured = {}
    for (const r of cfgs) configured[r.toolId] = true
    const categories = CATEGORIES.map(function (cat) {
      return {
        id: cat.id, name: cat.name, emoji: cat.emoji,
        items: SPECS.filter(function (s) { return s.category === cat.id }).map(function (s) {
          return {
            id: s.id, name: s.name, emoji: s.emoji, category: s.category, cmd: s.cmd.slice(),
            status: s.implemented === 'existing' ? '已有实现' : (configured[s.id] ? '已配置' : '未配置'),
            available: !!s.dispatchable, implemented: s.implemented, configured: !!configured[s.id],
            chatOnly: !!s.chatOnly, note: s.note || '',
            reason: s.dispatchable ? '' : (DISPATCH_STATUS[s.id] || '该工具需要对应的完整实现'),
          }
        }),
      }
    })
    return ok({ categories: categories, total: SPECS.length, stats: stats() })
  })

  reg('grouptool/config_get', async function (ctx) {
    const rb = requireBot(ctx.user); if (rb) return rb
    const toolId = String((ctx.payload || {}).toolId || '')
    return coreConfigGetAction(ctx, toolId)
  })

  reg('grouptool/config_set', async function (ctx) {
    const rb = requireBot(ctx.user); if (rb) return rb
    const p = ctx.payload || {}
    const toolId = String(p.toolId || '')
    const patch = (p.config && typeof p.config === 'object' && !Array.isArray(p.config)) ? p.config : omitMeta(p)
    return coreConfigSet(ctx, toolId, patch)
  })

  reg('grouptool/state', async function (ctx) {
    const rb = requireBot(ctx.user); if (rb) return rb
    const cfgs = await ctx.coll(COL_CFG).find(scope(ctx.user)).toArray()
    const cfgMap = {}
    for (const r of cfgs) cfgMap[r.toolId] = r.config || {}
    const logs = await ctx.coll(COL_LOGS).find(scope(ctx.user)).toArray()
    const today = bjDateKey(Date.now())
    const per = {}
    for (const l of logs) {
      const id = l.toolId || ''
      if (!per[id]) per[id] = { today: 0, total: 0, lastAt: 0 }
      per[id].total++
      const t = docTime(l)
      if (bjDateKey(t) === today) per[id].today++
      if (t > per[id].lastAt) per[id].lastAt = t
    }
    const list = SPECS.map(function (s) {
      const raw = cfgMap[s.id] || {}
      const st = per[s.id] || { today: 0, total: 0, lastAt: 0 }
      const enabled = raw.enabled !== undefined ? raw.enabled !== false : (s.defaults && s.defaults.enabled !== false)
      return { toolId: s.id, name: s.name, enabled: enabled, configured: !!cfgMap[s.id],
        todayHits: st.today, totalHits: st.total, lastTriggerAt: st.lastAt ? new Date(st.lastAt) : null }
    })
    return ok({ date: today, list: list,
      totalToday: list.reduce(function (n, x) { return n + x.todayHits }, 0) })
  })

  reg('grouptool/dispatch', async function (ctx) {
    const rb = requireBot(ctx.user); if (rb) return rb
    const p = ctx.payload || {}
    const resolved = resolveCmd(p.cmd, p.text, p.toolId)
    if (!resolved) {
      return ok({ content: '', toolId: null, handled: false,
        note: '未识别的群工具指令：' + String(p.cmd || p.text || '').slice(0, 40) })
    }
    return runInteraction(ctx, resolved.spec.id, resolved.action, {})
  })

  reg('grouptool/logs', async function (ctx) {
    const rb = requireBot(ctx.user); if (rb) return rb
    const p = ctx.payload || {}
    const limit = Math.min(Math.max(num(p.limit, 30), 1), 200)
    const rows = await ctx.coll(COL_LOGS).find(scope(ctx.user)).toArray()
    let list = rows
    if (p.toolId) list = list.filter(function (r) { return r.toolId === String(p.toolId) })
    list = list.sort(byTimeDesc).slice(0, limit)
    return ok({ list: list.map(logView), total: rows.length, hasMore: rows.length > limit })
  })

  reg('grouptool/logs_clear', async function (ctx) {
    const rb = requireBot(ctx.user); if (rb) return rb
    const p = ctx.payload || {}
    if (p.confirm !== true) return fail('需要显式 confirm=true 才能清空流水')
    const q = p.toolId ? Object.assign({}, scope(ctx.user), { toolId: String(p.toolId) }) : scope(ctx.user)
    const rows = await ctx.coll(COL_LOGS).find(q).toArray()
    let n = 0
    for (const r of rows) {
      const d = await ctx.coll(COL_LOGS).deleteOne({ _id: r._id })
      n += d.deletedCount || 0
    }
    return ok({ cleared: n }, '已清空 ' + n + ' 条流水')
  })

  reg('grouptool/wordfilter_check', async function (ctx) {
    const rb = requireBot(ctx.user); if (rb) return rb
    const p = ctx.payload || {}
    return coreWordfilterCheck(ctx, p.text || p.content || '', String(p.groupId || ''), String(p.openid || p.userId || ''))
  })

  // ── 小程序同名别名（全部转发，不复制逻辑）──
  reg('lottery/pool_get', configGetAlias('lottery', function (d) {
    return { toolId: d.toolId, pool: d.config.pool, config: d.config, templates: LOTTERY_TEMPLATES.map(function (t) { return t.key }) }
  }))
  reg('lottery/pool_set', configSetAlias('lottery'))
  reg('lottery/templates', async function (ctx) {
    const rb = requireBot(ctx.user); if (rb) return rb
    const list = LOTTERY_TEMPLATES.map(function (t) {
      return { key: t.key, name: t.name, costPoints: t.costPoints, dailyLimit: t.dailyLimit,
        pityEnabled: t.pityEnabled, pool: t.pool, totalWeight: t.pool.reduce(function (s, p) { return s + num(p.weight, 0) }, 0) }
    })
    return ok({ list: list, total: list.length })
  })
  reg('lottery/history', interactionAlias('lottery', '抽卡记录'))
  reg('lottery/stats', interactionAlias('lottery', '抽卡统计'))

  reg('fortune3/get', interactionAlias('fortune', '运势'))
  reg('fortune3/getToday', interactionAlias('fortune', '今日运势'))
  reg('fortune3/getConfig', configGetAlias('fortune'))
  reg('fortune3/updateConfig', configSetAlias('fortune'))

  reg('truthDare/getQuestion', interactionAlias('truth-dare', '真心话', function (p) { return { type: p.type } }))
  reg('truthDare/addQuestion', interactionAlias('truth-dare', '加题', function (p) { return { question: p.question || p.text, type: p.type } }))
  reg('truthDare/getQuestions', interactionAlias('truth-dare', '题库'))
  reg('truthDare/getHistory', interactionAlias('truth-dare', '历史'))

  reg('song/search', interactionAlias('music', '搜歌', function (p) { return { keyword: p.keyword || p.q } }))
  reg('song/add', interactionAlias('music', '点歌', function (p) { return { song: p.song || p.title } }))
  reg('song/list', interactionAlias('music', '队列'))
  reg('song/next', interactionAlias('music', '切歌'))
  reg('song/clear', interactionAlias('music', '清空队列'))

  reg('antispam/getConfig', configGetAlias('antispam'))
  reg('antispam/updateConfig', configSetAlias('antispam'))
  reg('antispam/stats', interactionAlias('antispam', '防刷屏统计'))

  reg('welcome/getConfig', configGetAlias('welcome'))
  reg('welcome/updateConfig', configSetAlias('welcome'))
  reg('welcome/logs', async function (ctx) {
    const rb = requireBot(ctx.user); if (rb) return rb
    const rows = await ctx.coll('welcome_logs').find(scope(ctx.user)).toArray()
    const list = rows.sort(byTimeDesc).slice(0, num((ctx.payload || {}).limit, 50))
    return ok({ list: list, total: rows.length })
  })

  reg('activity/stats', interactionAlias('activity', '活跃度'))
  reg('activity/poke', interactionAlias('activity', '戳一戳'))

  reg('broadcast/send', interactionAlias('broadcast', '群发', function (p) { return { content: p.content || p.text } }))
  reg('broadcast/getHistory', interactionAlias('broadcast', '群发记录'))

  reg('dashboard/stats', interactionAlias('dashboard', '群看板'))
  reg('dashboard/realtime', interactionAlias('dashboard', '实时'))
  reg('dashboard/compare', interactionAlias('dashboard', '对比'))

  reg('pet/status', interactionAlias('pet', '宠物状态'))
  reg('pet/feed', interactionAlias('pet', '投喂'))
  reg('shake/cast', interactionAlias('shake', '摇一摇'))
  reg('voice/transform', interactionAlias('voice', '变声'))

  reg('wordfilter/config_get', configGetAlias('wordfilter'))
  reg('wordfilter/config_set', configSetAlias('wordfilter'))
  reg('wordfilter/export', interactionAlias('wordfilter', '导出'))
  reg('wordfilter/priority', interactionAlias('wordfilter', '优先级'))
}

module.exports = { regAll: regAll }
