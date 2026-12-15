// daily_report2/*：每日早报（配置 / 生成 / 发送 / 日志）
//
// 与小程序契约对齐：入参/出参字段名逐字一致（groupId / periodKey / config.periods / modules / template / city）。
// 数据归属：botAppId 单键（QQ 端与桌面端写的是同一份配置）。
//
// 🚨 发送一律三级判定（ok + configured + message_id），MOCK 模式**判失败**，绝不写「发送成功」。
const { guard, ok, fail, newId } = require('./_common')
const daily = require('../daily')
const botCred = require('../botCredential')
const serviceKeys = require('../serviceKeys')

const COL_CFG = 'daily_report_cfg'
const COL_LOG = 'daily_report_logs'
const MODULE_MAX = 32
// 早报到点判定与定时任务同口径：计划时刻起 30 分钟内都算「该发」，
// 只认「当前分钟 === 时段分钟」会在后端重启 / 电脑休眠 / tick 被占用时整天静默漏发。
const DAILY_GRACE_MS = 30 * 60 * 1000
const PERIOD_PRESETS = {
  morning: { name: '早安版', icon: '🌅', time: '08:00', template: 'cute', modules: ['date', 'weather', 'quote', 'news', 'lucky', 'countdown', 'greeting'] },
  noon: { name: '午间版', icon: '☀️', time: '12:00', template: 'simple', modules: ['date', 'news', 'joke', 'recipe', 'english', 'riddle'] },
  evening: { name: '晚安版', icon: '🌙', time: '22:00', template: 'literary', modules: ['date', 'poem', 'movie', 'horoscope', 'quote', 'countdown', 'tips'] },
  custom: { name: '自定义时段', icon: '⚙️', time: '09:00', template: 'simple', modules: ['date', 'weather', 'quote'] },
}

function cfgWhere(user, groupId) {
  const appId = String((user && user.botAppId) || '').trim()
  return { botAppId: appId || '__NO_BOT__', groupId: String(groupId || '') }
}
function validTime(t) {
  const m = String(t || '').match(/^(\d{1,2}):(\d{2})$/)
  if (!m) return ''
  const h = Number(m[1]), mi = Number(m[2])
  if (h < 0 || h > 23 || mi < 0 || mi > 59) return ''
  return String(h).padStart(2, '0') + ':' + String(mi).padStart(2, '0')
}
function validModules(arr) {
  const out = []
  for (const k of (Array.isArray(arr) ? arr : [])) {
    const s = String(k || '').trim()
    if (daily.MODULE_META[s] && out.indexOf(s) < 0) out.push(s)
    if (out.length >= MODULE_MAX) break
  }
  return out
}
function validTemplate(t) {
  const s = String(t || '').trim()
  return daily.TEMPLATES.filter(function (x) { return x.key === s })[0] ? s : 'simple'
}
// 清洗单个时段：补齐缺省，过滤非法值（非法模块**静默丢弃**是旧行为，这里改为保留但记录）
function validatePeriod(p, idx) {
  const o = p || {}
  const preset = PERIOD_PRESETS[o.key] || null
  const mods = validModules(o.modules && o.modules.length ? o.modules : (preset ? preset.modules : ['date', 'weather']))
  return {
    key: String(o.key || ('p' + idx)),
    name: String(o.name || (preset ? preset.name : ('时段' + (idx + 1)))).slice(0, 12),
    icon: String(o.icon || (preset ? preset.icon : '⏰')).slice(0, 4),
    time: validTime(o.time) || (preset ? preset.time : '08:00'),
    enabled: o.enabled !== false,
    modules: mods,
    template: validTemplate(o.template || (preset ? preset.template : 'simple')),
    city: String(o.city || '北京').slice(0, 12),
    customText: String(o.customText || '').slice(0, 300),
  }
}
function asMap(v) { return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {} }
function defaultCfg(user, groupId, groupName) {
  return {
    _id: '', botAppId: user.botAppId || '', groupId: String(groupId || ''), groupName: String(groupName || ''),
    enabled: true,
    periods: [validatePeriod({ key: 'morning' }, 0)],
    lastSent: {},
    lastSentPlan: {},
    lastTryAt: {},
  }
}
function normalizeCfg(raw, user, groupId, groupName) {
  if (!raw) return defaultCfg(user, groupId, groupName)
  const periods = Array.isArray(raw.periods) && raw.periods.length
    ? raw.periods.map(validatePeriod)
    : [validatePeriod({ key: 'morning' }, 0)]
  return {
    _id: raw._id || '',
    botAppId: raw.botAppId || '',
    groupId: String(raw.groupId || groupId || ''),
    groupName: String(raw.groupName || groupName || ''),
    enabled: raw.enabled !== false,
    periods: periods,
    // lastSent 保留「按日」语义（手动发送写它）；lastSentPlan 是定时侧的「计划日期+时刻」去重键。
    // 两者分开，才不会出现「凌晨手动发过 ⇒ 当天 23:58 的定时时段被误判已发」。
    lastSent: asMap(raw.lastSent),
    lastSentPlan: asMap(raw.lastSentPlan),
    lastTryAt: asMap(raw.lastTryAt),
  }
}
function pickPeriod(cfg, key) {
  const arr = cfg.periods || []
  if (key) {
    const hit = arr.filter(function (p) { return p.key === key })[0]
    if (hit) return hit
  }
  return arr.filter(function (p) { return p.enabled !== false })[0] || arr[0] || validatePeriod({ key: 'morning' }, 0)
}
function periodLabel(p) { return (p.icon || '') + ' ' + (p.name || '') }

// 真发：MOCK 判失败
// 🚨 定时侧（scanDue）没有 /api 的 AsyncLocalStorage 上下文，必须按配置记录自己的
//    botAppId 重绑凭据；否则库里有 AppSecret 也会走 MOCK，到点那条日志永远「失败」。
//    手动路径若已绑定同一台机器人，则直接复用，不重复查库。
async function sendToGroup(coll, appId, groupId, text) {
  let qq = null
  try { qq = require('../qqClient') } catch (e) { qq = null }
  if (!qq || typeof qq.sendGroupMessage !== 'function') return { ok: false, err: '未加载 QQ 客户端' }
  const gate = await botCred.resolve(coll, appId)
  if (!gate.ok) return { ok: false, err: gate.err }
  const wrapped = await botCred.run(gate, async function () {
    return await qq.sendGroupMessage(groupId, text)
  })
  if (!wrapped.ok) return { ok: false, err: wrapped.err }
  const r = wrapped.value
  if (!r || !r.ok) return { ok: false, err: String((r && (r.error || r.message)) || '发送未成功') }
  if (r.configured === false) return { ok: false, err: 'QQ 未配置凭据（MOCK 模式），消息并未真正下发' }
  if (!(r.data && r.data.message_id)) return { ok: false, err: 'QQ 接口未返回 message_id，发送结果不确定' }
  // 🚨 早报真发成功必须留档到 group_messages：桌面「消息」页只读本地库，
  //    官方无群历史拉取接口。只发不写 ⇒ QQ 群里有早报、桌面会话一条没有。
  try {
    const pr = require('../pushRecord')
    await pr.recordPushOut({
      coll, botAppId: appId, ownerUserId: '',
      targetType: 'group', targetId: groupId,
      body: String(text || ''), mode: 'text',
      msgId: String(r.data.message_id || ''),
    })
  } catch (e) { /* 留档失败不影响已真发出去的事实 */ }
  return { ok: true }
}

function regAll(reg) {
  // ── 读配置 ──
  reg('daily_report2/get', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    const rows = await coll(COL_CFG).find(cfgWhere(user, groupId)).toArray()
    const cfg = normalizeCfg(rows[0], user, groupId, payload.groupName)
    return ok(Object.assign({}, cfg, {
      modulesMeta: Object.keys(daily.MODULE_META).map(function (k) {
        return { key: k, icon: daily.MODULE_META[k].icon, label: daily.MODULE_META[k].label, category: daily.MODULE_META[k].category, def: daily.MODULE_META[k].def, note: daily.MODULE_META[k].note || '' }
      }),
      templatesMeta: daily.TEMPLATES,
      cities: daily.CITIES,
      presets: Object.keys(PERIOD_PRESETS).map(function (k) { return Object.assign({ key: k }, PERIOD_PRESETS[k]) }),
    }))
  })

  // ── 存配置 ──
  reg('daily_report2/save', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    if (!groupId) return fail('缺少 groupId', 400)
    if (!user.botAppId) return fail('未绑定激活机器人，无法保存', 400)
    const cfgIn = payload.config || {}
    let periods = null
    if (Array.isArray(cfgIn.periods) && cfgIn.periods.length) {
      periods = cfgIn.periods.map(validatePeriod)
    } else if (Array.isArray(cfgIn.modules) && cfgIn.modules.length) {
      // 兼容旧前端：扁平字段退化为单个 morning 时段
      periods = [validatePeriod({
        key: 'morning', name: '早安版', icon: '🌅', time: cfgIn.time, enabled: cfgIn.enabled,
        modules: cfgIn.modules, template: cfgIn.template, city: cfgIn.city, customText: cfgIn.customText,
      }, 0)]
    }
    const masterEnabled = cfgIn.enabled !== undefined ? !!cfgIn.enabled : true
    const patch = { enabled: masterEnabled, updateTime: new Date() }
    if (periods) patch.periods = periods
    const rows = await coll(COL_CFG).find(cfgWhere(user, groupId)).toArray()
    if (rows[0]) {
      // 保留既有 lastSent / lastSentPlan / lastTryAt（去重与失败节流记录，丢了会重复推送）
      patch.lastSent = asMap(rows[0].lastSent)
      patch.lastSentPlan = asMap(rows[0].lastSentPlan)
      patch.lastTryAt = asMap(rows[0].lastTryAt)
      await coll(COL_CFG).updateOne({ _id: rows[0]._id }, { $set: patch })
    } else {
      await coll(COL_CFG).insertOne(Object.assign({
        _id: newId('dcfg'), ownerUserId: user.uid || '', botAppId: user.botAppId, groupId: groupId,
        groupName: String(payload.groupName || ''), lastSent: {}, lastSentPlan: {}, lastTryAt: {}, createdAt: new Date(),
      }, patch))
    }
    const back = (await coll(COL_CFG).find(cfgWhere(user, groupId)).toArray())[0]
    if (!back) return fail('配置写入未生效，请重试', 500)
    if (periods && JSON.stringify((back.periods || []).map(function (p) { return p.key + '|' + p.time + '|' + (p.enabled !== false) })) !==
      JSON.stringify(periods.map(function (p) { return p.key + '|' + p.time + '|' + (p.enabled !== false) }))) {
      return fail('配置写入后回读不一致，请重试', 500)
    }
    return ok({ config: normalizeCfg(back, user, groupId, payload.groupName) }, '配置已保存')
  })

  // ── 生成正文（预览 / 立即发送共用同一构建器）──
  reg('daily_report2/generate', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    // 直接传模块优先（实时预览，无需落库）
    if (Array.isArray(payload.modules) && payload.modules.length) {
      const built = await daily.buildDaily({
        modules: payload.modules, template: payload.template || 'simple',
        city: payload.city || '北京', customText: payload.customText || '', label: payload.label || '',
        amapKey: await serviceKeys.amapKeyFor(coll, user),
      })
      return ok(built)
    }
    const rows = await coll(COL_CFG).find(cfgWhere(user, groupId)).toArray()
    const cfg = normalizeCfg(rows[0], user, groupId, payload.groupName)
    const period = pickPeriod(cfg, payload.periodKey)
    const built = await daily.buildDaily({
      modules: period.modules, template: period.template, city: period.city,
      customText: period.customText, label: periodLabel(period),
      amapKey: await serviceKeys.amapKeyFor(coll, user),
    })
    return ok(Object.assign({ periodKey: period.key, periodName: period.name }, built))
  })

  // ── 发送 ──
  reg('daily_report2/send', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    if (!groupId) return fail('缺少 groupId', 400)
    const rows = await coll(COL_CFG).find(cfgWhere(user, groupId)).toArray()
    const cfg = normalizeCfg(rows[0], user, groupId, payload.groupName)
    if (cfg.enabled === false) return fail('早报总开关已关闭，请先在配置中开启', 400)
    const period = pickPeriod(cfg, payload.periodKey)
    if (period.enabled === false) return fail('该推送时段已关闭，请先在时段设置中开启', 400)
    const built = await daily.buildDaily({
      modules: period.modules, template: period.template, city: period.city,
      customText: period.customText, label: periodLabel(period),
      amapKey: await serviceKeys.amapKeyFor(coll, user),
    })
    const sr = await sendToGroup(coll, user.botAppId, groupId, built.text)
    const now = new Date()
    const logDoc = {
      _id: newId('dlog'), botAppId: user.botAppId || '', ownerUserId: user.uid || '',
      groupId: groupId, groupName: String(cfg.groupName || payload.groupName || ''),
      text: sr.ok ? built.text : '', modules: built.modules, template: built.template,
      periodKey: period.key, periodName: period.name,
      trigger: 'manual', status: sr.ok ? 'ok' : 'fail',
      error: sr.ok ? '' : String(sr.err || '').slice(0, 200),
      sentAt: now, createTime: now,
    }
    await coll(COL_LOG).insertOne(logDoc)
    if (!sr.ok) return fail('发送失败: ' + sr.err + '（正文已生成，见下方预览；请检查机器人凭据与群号）', 502)
    // 记 lastSent（按日去重，避免定时侧当天再发一次）
    const dayKey = daily.bjDateStr(daily.bjNow())
    const lastSent = Object.assign({}, cfg.lastSent || {})
    lastSent[period.key] = dayKey
    if (rows[0]) await coll(COL_CFG).updateOne({ _id: rows[0]._id }, { $set: { lastSent: lastSent, updateTime: now } })
    return ok({ text: built.text, periodKey: period.key, periodName: period.name, sections: built.sections }, '发送成功')
  })

  // ── 日志 ──
  reg('daily_report2/logs', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const limit = Math.min(Number(payload.limit) || 20, 100)
    const groupId = String(payload.groupId || '')
    const q = { botAppId: String(user.botAppId || '__NO_BOT__') }
    if (groupId) q.groupId = groupId
    const rows = await coll(COL_LOG).find(q).toArray()
    const list = rows.sort(function (a, b) { return new Date(b.sentAt || b.createTime || 0) - new Date(a.sentAt || a.createTime || 0) }).slice(0, limit)
    return ok(list.map(function (r) {
      return {
        id: r._id, groupId: r.groupId, groupName: r.groupName,
        periodKey: r.periodKey, periodName: r.periodName, trigger: r.trigger,
        status: r.status, error: r.error || '',
        modules: r.modules || [], template: r.template || '',
        textLen: String(r.text || '').length,
        sentAt: r.sentAt ? new Date(r.sentAt).toISOString() : '',
      }
    }))
  })
}

// ══════════════════════════════════════════════════════════════════════════
// 定时侧执行器（供 scheduler.js 调用）
//
// 🚨 旧版判据是「period.time === 当前北京时间 HH:mm」——要求 tick 恰好落在那一分钟。
//    桌面端后端会因关窗 / 休眠 / 上一轮 feeds 抓取占满一分钟而错过整分钟，
//    于是「当天早报永久漏发」，用户看到的就是「不按设置的时间推送」。
//    现改为与定时任务同口径：计划时刻已过且迟到 ≤30 分钟都算该发（含跨零点），
//    去重键 =「计划日期 + 计划时刻」，成功才落键；失败按 ≥5 分钟间隔最多重试 3 次。
// 早报时段没有「周几」维度（与小程序 validatePeriod 的字段集一致），即每天发。
// ══════════════════════════════════════════════════════════════════════════
const DAILY_RETRY_MAX = 3
const DAILY_RETRY_GAP_MS = 5 * 60 * 1000

async function scanDue(coll, opts) {
  const o = opts || {}
  const nowMs = Number(o.now) || Date.now()
  const now = new Date(nowMs)
  const cronP = require('../cron-match')
  const bj = cronP.bjPartsOf(nowMs)
  const bjY = cronP.bjPartsOf(nowMs - 86400000) // 跨零点补发时用昨天的计划日
  const p2 = function (n) { return String(n).padStart(2, '0') }
  const dayKeyOf = function (p) { return p.year + '-' + p2(p.month) + '-' + p2(p.dom) }
  const today = dayKeyOf(bj)
  const yesterday = dayKeyOf(bjY)
  const planMsOf = function (p, hh, mm) { return Date.UTC(p.year, p.month - 1, p.dom, hh, mm) - 8 * 3600 * 1000 }
  const forceKey = String(o.forcePeriod || '').trim() // 指定时段强制跑一次（调试/补发）
  const dryRun = !!o.dryRun

  const w = {}
  if (o.botAppId) w.botAppId = String(o.botAppId)
  const rows = await coll(COL_CFG).find(w).toArray()
  const out = { scanned: rows.length, due: 0, sent: 0, failed: 0, skipped: 0, details: [] }

  for (const raw of rows) {
    const cfg = normalizeCfg(raw, { botAppId: raw.botAppId || '' }, raw.groupId, raw.groupName)
    if (!cfg.groupId) { out.skipped++; continue }
    if (cfg.enabled === false) { out.skipped++; continue }
    const lastSent = asMap(raw.lastSent)
    const lastSentPlan = asMap(raw.lastSentPlan)
    const lastTryAt = asMap(raw.lastTryAt)

    for (const period of (cfg.periods || [])) {
      if (period.enabled === false) continue
      const tm = /^(\d{1,2}):(\d{2})$/.exec(String(period.time || ''))
      if (!tm) { out.skipped++; continue }
      const ph = Number(tm[1]), pm = Number(tm[2])
      if (ph > 23 || pm > 59) { out.skipped++; continue }

      // 今天的计划时刻 + 昨天的计划时刻（23:58 的任务在 00:02 才 tick 时仍能补发）
      let plan = null
      const candidates = [
        { day: today, ms: planMsOf(bj, ph, pm) },
        { day: yesterday, ms: planMsOf(bjY, ph, pm) },
      ]
      for (const c of candidates) {
        const delay = nowMs - c.ms
        if (delay >= 0 && delay <= DAILY_GRACE_MS) { plan = c; break }
      }
      const hit = forceKey ? (period.key === forceKey) : !!plan
      if (!hit) continue
      const planDay = plan ? plan.day : today
      const dedupKey = planDay + ' ' + p2(ph) + ':' + p2(pm)

      // 失败重试节流：成功键等于 dedupKey；失败键为 'try:<dedupKey>:<次数>'
      if (!forceKey) {
        const mark = String(lastSentPlan[period.key] || '')
        if (mark === dedupKey) { out.skipped++; continue }
        const prefix = 'try:' + dedupKey + ':'
        if (mark.indexOf(prefix) === 0) {
          const n = Number(mark.slice(prefix.length)) || 0
          if (n >= DAILY_RETRY_MAX) { out.skipped++; continue }
          if (nowMs - (Number(lastTryAt[period.key]) || 0) < DAILY_RETRY_GAP_MS) { out.skipped++; continue }
        }
      }

      const markFailure = async function () {
        const prefix = 'try:' + dedupKey + ':'
        const prev = String(lastSentPlan[period.key] || '')
        const n = (prev.indexOf(prefix) === 0 ? (Number(prev.slice(prefix.length)) || 0) : 0) + 1
        const nextPlan = Object.assign({}, lastSentPlan)
        nextPlan[period.key] = prefix + n
        const nextTryAt = Object.assign({}, lastTryAt)
        nextTryAt[period.key] = nowMs
        lastSentPlan[period.key] = nextPlan[period.key]
        lastTryAt[period.key] = nowMs
        if (!dryRun && !forceKey) {
          await coll(COL_CFG).updateOne({ _id: raw._id }, {
            $set: { lastSentPlan: nextPlan, lastTryAt: nextTryAt, updateTime: now },
          })
        }
      }

      out.due++
      if (dryRun) { out.details.push({ groupId: cfg.groupId, periodKey: period.key, dry: true }); continue }

      let built = null
      try {
        built = await daily.buildDaily({
          modules: period.modules, template: period.template, city: period.city,
          customText: period.customText, label: periodLabel(period),
          // 定时侧脱离 HTTP，按记录自身 botAppId 读同一份服务密钥（与凭据重绑同口径）。
          amapKey: await serviceKeys.amapKeyFor(coll, { botAppId: cfg.botAppId || raw.botAppId, ownerUserId: raw.ownerUserId }),
        })
      } catch (e) {
        out.failed++
        const err = String((e && e.message) || e)
        await coll(COL_LOG).insertOne({
          _id: newId('dlog'), botAppId: cfg.botAppId || '', ownerUserId: '',
          groupId: cfg.groupId, groupName: cfg.groupName || '',
          text: '', modules: period.modules, template: period.template,
          periodKey: period.key, periodName: period.name,
          trigger: 'cron', status: 'fail', error: ('生成失败: ' + err).slice(0, 200),
          sentAt: now, createTime: now,
        })
        await markFailure()
        out.details.push({ groupId: cfg.groupId, periodKey: period.key, ok: false, reason: '生成失败: ' + err })
        continue
      }

      const sr = await sendToGroup(coll, raw.botAppId || cfg.botAppId, cfg.groupId, built.text)
      await coll(COL_LOG).insertOne({
        _id: newId('dlog'), botAppId: cfg.botAppId || '', ownerUserId: '',
        groupId: cfg.groupId, groupName: cfg.groupName || '',
        text: sr.ok ? built.text : '', modules: built.modules, template: built.template,
        periodKey: period.key, periodName: period.name,
        trigger: 'cron', status: sr.ok ? 'ok' : 'fail',
        error: sr.ok ? '' : String(sr.err || '').slice(0, 200),
        sentAt: now, createTime: now,
      })

      if (!sr.ok) {
        out.failed++
        await markFailure()
        out.details.push({ groupId: cfg.groupId, periodKey: period.key, ok: false, reason: String(sr.err || '发送失败') })
        continue
      }
      // 只有真发成功才写「成功键」；同时保留按日 lastSent，兼容手动发送的去重语义
      const nextLast = Object.assign({}, lastSent)
      nextLast[period.key] = planDay
      const nextPlan = Object.assign({}, lastSentPlan)
      nextPlan[period.key] = dedupKey
      const nextTryAt = Object.assign({}, lastTryAt)
      delete nextTryAt[period.key]
      await coll(COL_CFG).updateOne({ _id: raw._id }, {
        $set: { lastSent: nextLast, lastSentPlan: nextPlan, lastTryAt: nextTryAt, updateTime: now },
      })
      out.sent++
      out.details.push({ groupId: cfg.groupId, periodKey: period.key, ok: true, modules: built.modules.length })
    }
  }
  return out
}

module.exports = { regAll, PERIOD_PRESETS, scanDue }
