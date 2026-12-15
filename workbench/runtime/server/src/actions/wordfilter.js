// 违禁词域：wordfilter/* 全家桶（对齐小程序 pages/wordfilter + pages/wordfilter/stats）。
// 规则（word_filters）：{ id, ownerUserId, botAppId, word, matchType, action, priority,
//   muteDuration(秒), combo[], groupId(''=全局), enabled, hits, createdAt }
// 命中日志（word_filter_logs）：{ id, ownerUserId, botAppId, word, action, groupId, userId,
//   nickname, maskText, _createTime }  ← 由 webhook 侧写入；桌面端只读统计。
//
// 铁律同其它域：双键隔离；写操作先按双键 findOne 命中才改；缺 botAppId 一律空集。
const { scope, guard, noBot, ok, fail, newId } = require('./_common')

const MATCH_TYPES = ['exact', 'fuzzy', 'regex', 'pinyin', 'combo']
const ACTIONS = ['warn', 'recall', 'mute', 'kick', 'block']
const MAX_BATCH = 500

function normType(v) { return MATCH_TYPES.indexOf(v) >= 0 ? v : 'exact' }
function normAction(v) { return ACTIONS.indexOf(v) >= 0 ? v : 'recall' }

function view(r) {
  return {
    id: r.id,
    word: r.word,
    matchType: r.matchType || 'exact',
    action: r.action || 'recall',
    priority: Number(r.priority) || 0,
    muteDuration: Number(r.muteDuration) || 0,
    combo: Array.isArray(r.combo) ? r.combo : [],
    groupId: r.groupId || '',
    scopeText: r.groupId ? '本群' : '全局',
    enabled: r.enabled !== false,
    hits: Number(r.hits) || 0,
    createdAt: r.createdAt || null
  }
}

// 组合词必须至少 2 段；正则必须能编译；否则规则存进去也永远不会命中（假绿）
function validateRule(rule) {
  if (!rule.word || !String(rule.word).trim()) return '违禁词不能为空'
  if (String(rule.word).length > 64) return '违禁词最长 64 字'
  if (rule.matchType === 'regex') {
    try { new RegExp(rule.word) } catch (e) { return '正则表达式无效：' + (e && e.message) }
  }
  if (rule.matchType === 'combo' && (!Array.isArray(rule.combo) || rule.combo.length < 2)) {
    return '组合词至少需要 2 个片段'
  }
  return ''
}

function buildRule(payload) {
  return {
    word: String(payload.word || '').trim(),
    matchType: normType(payload.matchType),
    action: normAction(payload.ruleAction || payload.action),
    priority: Math.max(-99, Math.min(99, parseInt(payload.priority, 10) || 0)),
    muteDuration: Math.max(0, Math.min(86400, parseInt(payload.muteDuration, 10) || ((Number(payload.muteMin) || 10) * 60))),
    combo: Array.isArray(payload.combo) ? payload.combo.map(s => String(s).trim()).filter(Boolean) : [],
    groupId: String(payload.groupId || '')
  }
}

function regAll(reg) {
  // ── 列表（groupId 空 = 全局规则；传 groupId = 该群规则，与小程序同口径）──
  reg('wordfilter/list', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const empty = noBot(user); if (empty) return ok([], empty.message)
    const rows = await coll('word_filters').find(scope(user)).toArray()
    const wantGroup = payload && payload.groupId ? String(payload.groupId) : ''
    const list = rows
      .filter(r => (wantGroup ? String(r.groupId || '') === wantGroup : true))
      .sort((a, b) => (Number(b.priority) || 0) - (Number(a.priority) || 0) || String(a.word).localeCompare(String(b.word)))
      .map(view)
    return ok(list)
  })

  // ── 新增单条 ──
  reg('wordfilter/add', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return fail('未绑定激活机器人，无法配置违禁词', 400)
    const rule = buildRule(payload)
    const bad = validateRule(rule); if (bad) return fail(bad)

    const dup = await coll('word_filters').findOne({ ...scope(user), word: rule.word, groupId: rule.groupId })
    if (dup) return fail('该词在此作用域已存在', 409)

    const doc = { id: newId('wf'), ...scope(user), ...rule, enabled: payload.enabled !== false, hits: 0, createdAt: new Date() }
    await coll('word_filters').insertOne(doc)
    const back = await coll('word_filters').findOne({ id: doc.id, ...scope(user) })
    if (!back) return fail('添加失败，请重试', 500)
    return ok(view(back), '已添加')
  })

  // ── 批量导入（换行/逗号/顿号/分号/空格都算分隔符，与小程序 parseWords 同口径）──
  reg('wordfilter/batch_add', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return fail('未绑定激活机器人，无法配置违禁词', 400)
    const raw = Array.isArray(payload.words) ? payload.words : String(payload.text || '').split(/[\s,，、;；]+/)
    const words = []
    let dupInInput = 0
    for (const w of raw) {
      const s = String(w || '').trim()
      if (!s) continue
      if (words.indexOf(s) >= 0) { dupInInput++; continue }
      words.push(s)
    }
    if (!words.length) return fail('请提供至少一个违禁词')
    if (words.length > MAX_BATCH) return fail('单次最多导入 ' + MAX_BATCH + ' 个词，请分批提交')

    const rule = buildRule({ ...payload, word: words[0] })
    const bad = validateRule({ ...rule, word: words[0] }); if (bad) return fail(bad)

    const rows = await coll('word_filters').find(scope(user)).toArray()
    const exist = {}
    for (const r of rows) exist[r.word + '|' + (r.groupId || '')] = true

    let added = 0
    const skipped = []
    for (const w of words) {
      const key = w + '|' + rule.groupId
      if (exist[key]) { skipped.push(w); continue }
      if (w.length > 64) { skipped.push(w); continue }
      await coll('word_filters').insertOne({
        id: newId('wf'), ...scope(user), ...rule, word: w,
        enabled: payload.enabled !== false, hits: 0, createdAt: new Date()
      })
      exist[key] = true
      added++
    }
    return ok({ added, skipped: skipped.length + dupInInput, skippedWords: skipped.slice(0, 20) },
      '新增 ' + added + ' 条' + (skipped.length + dupInInput ? '，跳过 ' + (skipped.length + dupInInput) + ' 条（重复或超长）' : ''))
  })

  // ── 更新（只改规则本体，不动归属）──
  reg('wordfilter/update', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    if (!payload.id) return fail('缺少规则 id')
    const row = await coll('word_filters').findOne({ id: payload.id, ...scope(user) })
    if (!row) return fail('规则不存在', 404)

    const set = {}
    if (payload.word !== undefined) set.word = String(payload.word).trim()
    if (payload.matchType !== undefined) set.matchType = normType(payload.matchType)
    if (payload.ruleAction !== undefined || payload.action !== undefined) set.action = normAction(payload.ruleAction || payload.action)
    if (payload.priority !== undefined) set.priority = Math.max(-99, Math.min(99, parseInt(payload.priority, 10) || 0))
    if (payload.muteDuration !== undefined) set.muteDuration = Math.max(0, Math.min(86400, parseInt(payload.muteDuration, 10) || 0))
    if (payload.muteMin !== undefined) set.muteDuration = Math.max(0, Math.min(86400, (parseInt(payload.muteMin, 10) || 10) * 60))
    if (payload.combo !== undefined) set.combo = Array.isArray(payload.combo) ? payload.combo.map(s => String(s).trim()).filter(Boolean) : []
    if (payload.enabled !== undefined) set.enabled = payload.enabled !== false
    if (!Object.keys(set).length) return fail('没有可更新的字段')

    const merged = { ...row, ...set }
    const bad = validateRule(merged); if (bad) return fail(bad)

    await coll('word_filters').updateOne({ id: payload.id, ...scope(user) }, { $set: set })
    const back = await coll('word_filters').findOne({ id: payload.id, ...scope(user) })
    if (!back) return fail('更新失败，请重试', 500)
    return ok(view(back), '已保存')
  })

  reg('wordfilter/toggle', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const row = await coll('word_filters').findOne({ id: payload.id, ...scope(user) })
    if (!row) return fail('规则不存在', 404)
    const next = row.enabled === false
    await coll('word_filters').updateOne({ id: payload.id, ...scope(user) }, { $set: { enabled: next } })
    return ok({ id: payload.id, enabled: next })
  })

  reg('wordfilter/delete', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const r = await coll('word_filters').deleteOne({ id: payload.id, ...scope(user) })
    if (!r.deletedCount) return fail('规则不存在', 404)
    return ok({ deleted: r.deletedCount }, '已删除')
  })

  // ── 清空（必须显式确认，避免误删全局词库）──
  reg('wordfilter/clear', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    if (!payload || payload.confirm !== true) return fail('需要显式 confirm=true 才能清空')
    const groupId = String(payload.groupId || '')
    const rows = await coll('word_filters').find(scope(user)).toArray()
    let n = 0
    for (const r of rows) {
      if (String(r.groupId || '') !== groupId) continue
      const d = await coll('word_filters').deleteOne({ id: r.id, ...scope(user) })
      n += d.deletedCount || 0
    }
    return ok({ cleared: n }, '已清空 ' + n + ' 条' + (groupId ? '本群规则' : '全局规则'))
  })

  // ── 统计报表（数据源 word_filter_logs；无命中记录时如实返回 0，不编造）──
  reg('wordfilter/stats', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const days = Math.max(1, Math.min(90, Number(payload && payload.days) || 30))
    const cutoff = Date.now() - days * 86400000
    const rows = await coll('word_filter_logs').find(scope(user)).toArray()
    const inWindow = rows.filter(r => new Date(r._createTime || 0).getTime() >= cutoff)

    const todayStart = new Date(); todayStart.setHours(0, 0, 0, 0)
    const todayHits = rows.filter(r => new Date(r._createTime || 0).getTime() >= todayStart.getTime()).length

    const byWord = {}, byAction = {}, byUser = {}, byDay = {}
    for (const r of inWindow) {
      byWord[r.word] = (byWord[r.word] || 0) + 1
      byAction[r.action] = (byAction[r.action] || 0) + 1
      const uk = r.userId || r.nickname || 'unknown'
      byUser[uk] = byUser[uk] || { userId: r.userId || '', nickname: r.nickname || '', count: 0 }
      byUser[uk].count++
      const d = new Date(r._createTime || 0).toISOString().slice(0, 10)
      byDay[d] = (byDay[d] || 0) + 1
    }

    const topWords = Object.keys(byWord).map(w => ({ word: w, count: byWord[w] })).sort((a, b) => b.count - a.count).slice(0, 10)
    const actionStats = Object.keys(byAction).map(a => ({ action: a, count: byAction[a] })).sort((a, b) => b.count - a.count)
    const topUsers = Object.keys(byUser).map(k => byUser[k]).sort((a, b) => b.count - a.count).slice(0, 10)
    const dailyStats = []
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10)
      dailyStats.push({ date: d, count: byDay[d] || 0 })
    }

    return ok({ totalHits: rows.length, todayHits, windowDays: days, topWords, actionStats, topUsers, dailyStats })
  })

  // ── 命中日志（分页）──
  reg('wordfilter/logs', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const limit = Math.min(Math.max(Number(payload && payload.limit) || 30, 1), 100)
    const skip = Math.max(Number(payload && payload.skip) || 0, 0)
    const rows = await coll('word_filter_logs').find(scope(user)).toArray()
    const sorted = rows.sort((a, b) => new Date(b._createTime || 0) - new Date(a._createTime || 0))
    const page = sorted.slice(skip, skip + limit)
    return ok({
      list: page.map(r => ({
        id: r.id, word: r.word, action: r.action, groupId: r.groupId || '',
        userId: r.userId || '', nickname: r.nickname || '', maskText: r.maskText || '',
        _createTime: r._createTime
      })),
      hasMore: skip + page.length < sorted.length,
      total: sorted.length
    })
  })
}

module.exports = { regAll }
