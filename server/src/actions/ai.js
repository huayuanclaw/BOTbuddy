// AI 助手设置页（桌面端 /ai）的后端动作。
// 契约名对齐小程序：ai/config/get、ai/config/set、ai/chat；另补 ai/toggle、ai/test、ai/logs。
//
// 与「服务开关」页的关系：AI 总开关以 `ai_config.aiEnabled` 为**唯一事实源**，
// system.js 的 services/list 与 services/toggle 对 id='ai' 读写同一处，
// 不允许出现「服务开关显示已开启、AI 页显示未配置」这种两套状态打架。
const ai = require('../aiService')
const { scope, guard, ok, fail } = require('./_common')

// ── 链路自检：只读诊断，不触发任何平台调用 / 大模型调用 ──────────
// 现象：「AI 设置页显示已开启、对话测试也成功，群里却只回固定菜单」。
// 这类问题可能出在配置、网关连接、事件是否到达、命令模板提前命中、上游返回空内容
// 等任意一层。以前全部静默，只能猜；这里把每一层的真实状态一次列清。
function preview(s, n) {
  const v = String(s == null ? '' : s).replace(/[\r\n]+/g, ' ')
  return v.length > n ? v.slice(0, n) + '…' : v
}
function timeDesc(t) {
  if (!t) return '无'
  const d = new Date(t)
  return isNaN(d.getTime()) ? '无' : d.toLocaleString('zh-CN', { hour12: false })
}
// 惰性 require：qqGateway → actions → ./ai 是循环依赖，
// 只有 handler 真正执行到这里时模块才已加载完成。
function gatewayStatusOf(botAppId) {
  try {
    const g = require('../qqGateway')
    if (!g || typeof g.statusAll !== 'function') return []
    return g.statusAll().filter(s => String(s && s.appId) === String(botAppId))
  } catch (e) { return [] }
}

// 纯函数：把「只读快照」翻译成可执行结论，守卫可 vm 真跑，不依赖后端进程。
function buildDiagnosis(s) {
  const findings = []
  let verdict = 'ok'
  const cfg = s.config || {}
  const gw = Array.isArray(s.gateway) ? s.gateway[0] : null

  if (!cfg.configured) {
    findings.push('AI 未就绪：' + (cfg.reason || '未配置') + '。此时群里只会回命令菜单，不会调用大模型。')
    verdict = 'error'
  } else {
    findings.push('AI 配置可用：' + (cfg.provider || '-') + ' / ' + (cfg.model || '-') +
      '，触发方式 ' + (cfg.trigger || 'always') + '，上下文 ' + (cfg.historyTurns || 0) + ' 轮。')
  }

  if (!gw) {
    findings.push('本机器人没有 WS 网关连接记录。桌面端靠出站 WebSocket 收 QQ 事件，没有连接就收不到群消息；请确认机器人已激活、AppSecret 已校验、网络可达。')
    verdict = 'error'
  } else {
    const state = String(gw.state || '')
    findings.push('网关状态：' + state + (gw.lastError ? ('（最近错误：' + preview(gw.lastError, 120) + '）') : ''))
    if (!/connected|online|ready|open/i.test(state)) {
      findings.push('网关尚未处于已连接状态，事件可能根本进不来。')
      if (verdict === 'ok') verdict = 'warn'
    }
  }

  const inbound = s.lastInbound
  if (!inbound) {
    findings.push('本后端近期没有收到该机器人的任何消息事件（群 / 单聊都没有）。')
    findings.push('排查：① 群里 @ 的是不是当前机器人 ' + (s.botAppId || '-') +
      '；② 开放平台是否已发布上线并开通「群聊@消息」Intents；③ 有没有另一套后端（例如 Python 版 qq_bot）用同一 AppID 同时连接抢事件。')
    verdict = 'error'
  } else {
    findings.push('最近入站：' + timeDesc(inbound.time) + ' · ' +
      (inbound.scene === 'group' ? '群' : '单聊') + ' · ' + preview(inbound.content, 30))
  }

  const ob = s.lastOutbound
  if (!ob) {
    findings.push('本后端近期没有发出任何回复。')
  } else {
    findings.push('最近回复来源：' + (ob.replySource || '未标注（旧记录）') + ' · ' + timeDesc(ob.time))
    if (ob.aiError) {
      findings.push('AI 未生效原因：' + preview(ob.aiError, 160))
      verdict = 'error'
    }
    if (ob.replySource === 'fallback_menu') {
      findings.push('最近这条回的是固定兜底菜单，不是 AI 答案：命令模板没命中、AI 也没返回内容。')
      if (verdict === 'ok') verdict = 'error'
    }
  }

  const calls = s.autoCalls || {}
  if (!calls.total) {
    findings.push('没有任何自动回复（group / c2c）的 AI 调用记录：消息可能被命令模板提前命中，或事件根本没进回复链。')
  } else {
    findings.push('自动回复调用：' + calls.total + ' 次，成功 ' + calls.ok + ' 次，失败 ' + calls.failed + ' 次。')
    if (calls.lastError) findings.push('最近失败原因：' + preview(calls.lastError, 160))
  }

  if (verdict === 'ok' && ob && /^ai/.test(String(ob.replySource || ''))) {
    findings.push('结论：最近一条回复已由 AI 生成，链路正常。')
  }
  return { verdict, findings }
}

// 对外只回掩码，绝不回明文 Key（小程序把 Key 明文回传 input，这里按桌面端安全边界收紧）
function publicProvider(p) {
  const v = p || {}
  const key = String(v.apiKey || '')
  return {
    apiKey: '',                 // 前端留空 = 不修改
    hasKey: !!key,
    apiKeyMask: ai.maskKey(key),
    apiKeyLength: key.length,
    baseUrl: String(v.baseUrl || ''),
    model: String(v.model || '')
  }
}

function publicConfig(cfg, user) {
  const base = Object.assign({}, ai.DEFAULTS, cfg || {})
  const providers = {}
  for (const k of Object.keys(ai.PRESETS)) providers[k] = publicProvider((base.providers || {})[k])
  const customModels = (base.customModels || []).map((m) => ({
    name: m.name, provider: m.provider, model: m.model, baseUrl: m.baseUrl || '',
    apiKey: '', hasKey: !!String(m.apiKey || ''),
    apiKeyMask: ai.maskKey(m.apiKey), apiKeyLength: String(m.apiKey || '').length
  }))
  const st = ai.statusOf(cfg || null)
  return {
    botAppId: String((user && user.botAppId) || ''),
    needBot: false,
    aiEnabled: !!(cfg && cfg.aiEnabled === true),
    activeProvider: String(base.activeProvider || 'off'),
    options: ai.providerOptions(base),
    providers, customModels,
    systemPrompt: String(base.systemPrompt || ai.DEFAULT_SYSTEM),
    temperature: typeof base.temperature === 'number' ? base.temperature : 0.7,
    maxTokens: Number(base.maxTokens) || 500,
    trigger: base.trigger || 'always',
    prefix: base.prefix || '/ai',
    historyTurns: Number(base.historyTurns) || 0,
    configured: st.configured,
    statusReason: st.reason,
    presets: ai.PRESETS,
    triggers: ai.TRIGGERS,
    defaultSystem: ai.DEFAULT_SYSTEM
  }
}

// 校验并挑出可落库字段（严格白名单，防止越权写 ownerUserId / botAppId）
function pickPatch(payload, cfg) {
  const out = {}
  const p = payload || {}
  const str = (v) => String(v == null ? '' : v).trim()

  if (p.aiEnabled !== undefined) out.aiEnabled = p.aiEnabled === true
  if (p.activeProvider !== undefined) out.activeProvider = str(p.activeProvider) || 'off'

  if (p.providers !== undefined && p.providers && typeof p.providers === 'object') {
    const merged = ai.mergeProviders(cfg && cfg.providers, p.providers)
    for (const k of Object.keys(merged)) {
      const v = merged[k]
      if (v.baseUrl && !/^https?:\/\//i.test(v.baseUrl)) return { error: k + ' 的 Base URL 必须以 http(s):// 开头' }
    }
    out.providers = merged
  }
  if (p.customModels !== undefined) {
    const merged = ai.mergeCustomModels(cfg && cfg.customModels, p.customModels)
    for (const m of merged) {
      if (m.baseUrl && !/^https?:\/\//i.test(m.baseUrl)) return { error: '模型「' + m.name + '」的 Base URL 必须以 http(s):// 开头' }
    }
    out.customModels = merged
  }
  if (p.systemPrompt !== undefined) out.systemPrompt = String(p.systemPrompt || '').slice(0, 4000)
  if (p.temperature !== undefined) {
    const t = Number(p.temperature)
    if (!isFinite(t) || t < 0 || t > 2) return { error: 'temperature 必须在 0 ~ 2 之间' }
    out.temperature = t
  }
  if (p.maxTokens !== undefined) {
    const n = Number(p.maxTokens)
    if (!isFinite(n) || n < 32 || n > 4000) return { error: '最大 tokens 必须在 32 ~ 4000 之间' }
    out.maxTokens = Math.round(n)
  }
  if (p.trigger !== undefined) {
    if (ai.TRIGGERS.indexOf(p.trigger) < 0) return { error: '未知触发方式：' + p.trigger }
    out.trigger = p.trigger
  }
  if (p.prefix !== undefined) out.prefix = str(p.prefix).slice(0, 20) || '/ai'
  if (p.historyTurns !== undefined) {
    const n = Number(p.historyTurns)
    out.historyTurns = isFinite(n) ? Math.max(0, Math.min(20, Math.round(n))) : 6
  }
  return { patch: out }
}

function regAll(reg) {
  // ── 读取配置（无激活机器人 → 空配置 + needBot，绝不回落系统共享 key）──
  const getHandler = async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) {
      return ok(Object.assign(publicConfig(null, user), { needBot: true }),
        '未绑定激活机器人，AI 配置按机器人隔离，请先到「设置 → 我的机器人」绑定')
    }
    const cfg = await ai.getConfig(coll, { uid: user.uid, botAppId: user.botAppId })
    return ok(publicConfig(cfg, user), cfg ? '已读取' : '尚未配置大模型')
  }
  reg('ai/config/get', getHandler)
  reg('ai/config', getHandler)   // 兼容上一轮桌面端自定名

  // ── 保存配置 ──
  const setHandler = async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return fail('未绑定激活机器人，无法保存 AI 配置', 400)
    const old = await ai.getConfig(coll, { uid: user.uid, botAppId: user.botAppId })
    const picked = pickPatch(payload, old)
    if (picked.error) return fail(picked.error, 400)
    const patch = picked.patch

    // 状态自洽：开启就必须选一个真实存在的 Provider，关闭就写 off。
    // 小程序允许 aiEnabled=true + activeProvider='off' 同时存在（两套状态打架），这里收紧。
    const nextCfg = Object.assign({}, old || ai.DEFAULTS, patch)
    if (nextCfg.aiEnabled === true) {
      let ap = String(nextCfg.activeProvider || '')
      if (!ap || ap === 'off' || ap === 'disabled') {
        ap = 'deepseek'
        patch.activeProvider = ap
        nextCfg.activeProvider = ap
      }
      const allowed = ai.providerOptions(nextCfg).map((o) => o.value).filter((v) => v !== 'off')
      if (allowed.indexOf(ap) < 0) return fail('所选 Provider「' + ap + '」不在配置清单里，请先在下方新增/保存该模型', 400)
    } else {
      patch.activeProvider = 'off'
    }

    const cfg = await ai.saveConfig(coll, { uid: user.uid, botAppId: user.botAppId, appId: user.appId || user.botAppId }, patch)
    const st = ai.statusOf(cfg)
    return ok(publicConfig(cfg, user), '已保存 · ' + st.reason)
  }
  reg('ai/config/set', setHandler)
  reg('ai/config/save', setHandler)

  // ── 显式明文回显：仅当用户点「显示」时才返回明文 ──
  // 「明文绝不回传」规则的受控例外：默认 get 仍只回掩码；明文只在用户主动点击、
  // 且登录 + 按机器人隔离作用域内一次性返回，前端显示后立即自行清除，
  // 绝不写日志、不经默认读取链路。对应桌面端「服务商配置」卡片的「显示」眼睛按钮。
  reg('ai/config/reveal', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return fail('未绑定激活机器人', 400)
    const id = String((payload && payload.provider) || '')
    if (!ai.PRESETS[id]) return fail('未知 Provider：' + id, 400)
    const cfg = await ai.getConfig(coll, { uid: user.uid, botAppId: user.botAppId })
    const key = String(((cfg && cfg.providers && cfg.providers[id] && cfg.providers[id].apiKey) || ''))
    if (!key) return fail('该 Provider 尚未配置 API Key', 400)
    return ok({ provider: id, apiKey: key }, '已返回明文（仅本次显示，隐藏后立即清除）')
  })

  // ── 总开关（与 services 页同一事实源）──
  reg('ai/toggle', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return fail('未绑定激活机器人，无法开启 AI 助手', 400)
    const on = payload.enabled === true
    const old = await ai.getConfig(coll, { uid: user.uid, botAppId: user.botAppId })
    const patch = { aiEnabled: on }
    if (on) {
      // 开启前必须真的能调通：否则「开了却每条消息静默回落」，用户看不出原因
      let ap = String((old && old.activeProvider) || '')
      if (!ap || ap === 'off' || ap === 'disabled') {
        ap = 'deepseek'; patch.activeProvider = ap
      }
      const candidate = Object.assign({}, old || ai.DEFAULTS, patch)
      const p = ai.resolve(candidate)
      if (!p.ok) return fail('还不能开启：' + p.reason + '。请先在「模型配置」里填好当前 Provider 的 API Key 并「测试连接」', 400)
    } else {
      patch.activeProvider = 'off'
    }

    const cfg = await ai.saveConfig(coll, { uid: user.uid, botAppId: user.botAppId, appId: user.appId || user.botAppId }, patch)
    // 服务开关页那一项跟着走（两页永远同状态）
    try {
      const c = coll('bot_config')
      const s = scope(user)
      const row = await c.findOne(Object.assign({}, s, { type: 'services' }))
      const state = (row && row.enabled) || {}
      state.ai = on
      if (row) await c.updateOne(Object.assign({}, s, { type: 'services' }), { $set: { enabled: state, _updateTime: new Date() } })
      else await c.insertOne(Object.assign({}, s, { type: 'services', enabled: state, _updateTime: new Date() }))
    } catch (e) { /* 同步失败不影响 AI 自身状态 */ }
    return ok(publicConfig(cfg, user), 'AI 助手已' + (on ? '开启' : '关闭'))
  })

  // ── 真实连通性测试（不是「保存成功就算通」）──
  reg('ai/test', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return fail('未绑定激活机器人，无法测试', 400)
    const saved = await ai.getConfig(coll, { uid: user.uid, botAppId: user.botAppId })
    let cfg = saved
    // 允许带前端「刚编辑还没保存」的表单直接测，避免逼用户先保存
    if (payload && payload.draft && typeof payload.draft === 'object') {
      const picked = pickPatch(payload.draft, saved)
      if (picked.error) return fail(picked.error, 400)
      cfg = Object.assign({}, saved || ai.DEFAULTS, picked.patch, { aiEnabled: true })
    }
    const p = ai.resolve(cfg)
    if (!p.ok) return fail('测试失败：' + p.reason, 400)

    try {
      const out = await ai.chat({
        baseUrl: p.baseUrl, apiKey: p.apiKey, model: p.model,
        messages: [
          { role: 'system', content: String(cfg.systemPrompt || ai.DEFAULT_SYSTEM) },
          { role: 'user', content: '连通性测试：请用一句话说明你已就绪，不超过 30 字。' }
        ],
        temperature: 0.3, maxTokens: 120, timeoutMs: 20000
      })
      await ai.logCall(coll, {
        ownerUserId: String(user.uid), botAppId: String(user.botAppId), appId: String(user.botAppId),
        source: 'test', peer: '', provider: p.provider, model: out.model, ms: out.ms, ok: true,
        input: '连通性测试', output: ai.clampText(out.text, 300), error: ''
      })
      return ok({ ms: out.ms, model: out.model, provider: p.provider, reply: out.text, usage: out.usage || null },
        '连接正常 · ' + p.provider + ' / ' + out.model + ' · ' + out.ms + 'ms')
    } catch (e) {
      const why = String((e && e.message) || e)
      await ai.logCall(coll, {
        ownerUserId: String(user.uid), botAppId: String(user.botAppId), appId: String(user.botAppId),
        source: 'test', peer: '', provider: p.provider, model: p.model, ms: 0, ok: false,
        input: '连通性测试', output: '', error: ai.clampText(why, 300)
      })
      return fail('测试失败：' + why, 502)
    }
  })

  // ── 对话测试台 ──
  reg('ai/chat', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return fail('未绑定激活机器人，无法对话', 400)
    const cfg = await ai.getConfig(coll, { uid: user.uid, botAppId: user.botAppId })
    const p = ai.resolve(cfg)
    if (!p.ok) return fail('无法对话：' + p.reason, 400)

    const list = Array.isArray(payload.messages) ? payload.messages : []
    const messages = [{ role: 'system', content: String(cfg.systemPrompt || ai.DEFAULT_SYSTEM) }]
    for (const m of list.slice(-20)) {
      const role = m && m.role === 'assistant' ? 'assistant' : 'user'
      const content = ai.clampText(String((m && m.content) || ''), 1000)
      if (content.trim()) messages.push({ role, content })
    }
    if (messages.length < 2) return fail('请先输入内容', 400)

    try {
      const out = await ai.chat({
        baseUrl: p.baseUrl, apiKey: p.apiKey, model: p.model, messages,
        temperature: Number(cfg.temperature), maxTokens: Number(cfg.maxTokens) || 500, timeoutMs: 30000
      })
      await ai.logCall(coll, {
        ownerUserId: String(user.uid), botAppId: String(user.botAppId), appId: String(user.botAppId),
        source: 'console', peer: '', provider: p.provider, model: out.model, ms: out.ms, ok: true,
        input: ai.clampText(String(messages[messages.length - 1].content), 300),
        output: ai.clampText(out.text, 300), error: ''
      })
      return ok({ reply: out.text, ms: out.ms, model: out.model, provider: p.provider, usage: out.usage || null }, 'ok')
    } catch (e) {
      return fail('对话失败：' + String((e && e.message) || e), 502)
    }
  })

  // ── 调用记录（兼容内存库：不用 sort/limit/deleteMany）──
  reg('ai/logs', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return ok({ logs: [], stats: { total: 0, ok: 0, avgMs: 0 } }, '未绑定激活机器人')
    const limit = Math.max(1, Math.min(100, Number(payload.limit) || 30))
    let rows = []
    try {
      rows = await coll('ai_logs')
        .find({ ownerUserId: String(user.uid), botAppId: String(user.botAppId) }).toArray()
    } catch (e) { rows = [] }
    rows.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0))
    const logs = rows.slice(0, limit).map((r) => ({
      id: r._id, time: r.createdAt, source: r.source, peer: r.peer || '',
      provider: r.provider || '', model: r.model || '',
      input: r.input || '', output: r.output || '', ms: r.ms || 0,
      ok: r.ok !== false, error: r.error || ''
    }))
    const okRows = logs.filter((l) => l.ok)
    const stats = {
      total: logs.length, ok: okRows.length,
      avgMs: okRows.length ? Math.round(okRows.reduce((a, b) => a + (b.ms || 0), 0) / okRows.length) : 0
    }
    return ok({ logs, stats }, logs.length ? ('最近 ' + logs.length + ' 条') : '暂无调用记录')
  })

  reg('ai/logs/clear', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return fail('未绑定激活机器人', 400)
    try {
      const c = coll('ai_logs')
      const rows = await c.find({ ownerUserId: String(user.uid), botAppId: String(user.botAppId) }).toArray()
      for (const r of rows) await c.deleteOne({ _id: r._id })
    } catch (e) { return fail('清空失败：' + ((e && e.message) || e), 500) }
    return ok(null, '调用记录已清空')
  })

  // ── 链路自检（只读）：把「设置成功但群里没生效」拆成可定位的几层 ──
  reg('ai/diagnose', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) {
      const empty = {
        botAppId: '', config: { configured: false, reason: '未绑定激活机器人' },
        gateway: [], lastInbound: null, lastOutbound: null,
        autoCalls: { total: 0, ok: 0, failed: 0, lastError: '' }
      }
      return ok(Object.assign({}, empty, buildDiagnosis(empty)), '未绑定激活机器人')
    }
    const bot = String(user.botAppId)
    const owner = String(user.uid || '')
    const cfg = await ai.getConfig(coll, { uid: owner, botAppId: bot })
    const st = ai.statusOf(cfg || null)
    const config = {
      configured: st.configured, provider: st.provider, model: st.model, reason: st.reason,
      aiEnabled: !!(cfg && cfg.aiEnabled === true),
      trigger: String((cfg && cfg.trigger) || 'always'),
      historyTurns: Number(cfg && cfg.historyTurns) || 0
    }
    const gateway = gatewayStatusOf(bot)
    const readRows = async (name) => {
      let rows = []
      try { rows = await coll(name).find({ botAppId: bot }).toArray() } catch (e) { rows = [] }
      return rows.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0))
    }
    const gm = await readRows('group_messages')
    const cm = await readRows('c2c_messages')
    const ins = []
    for (const r of gm) if (r.direction === 'in') ins.push({ scene: 'group', row: r })
    for (const r of cm) if (r.direction === 'in') ins.push({ scene: 'c2c', row: r })
    ins.sort((a, b) => new Date(b.row.createdAt || 0) - new Date(a.row.createdAt || 0))
    const outs = gm.concat(cm).filter(r => r.direction === 'out')
      .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0))
    const i0 = ins[0]
    const o0 = outs[0]
    const lastInbound = i0 ? {
      time: i0.row.createdAt, scene: i0.scene,
      content: preview(i0.row.cleanContent || i0.row.content, 60)
    } : null
    const lastOutbound = o0 ? {
      time: o0.createdAt, replySource: String(o0.replySource || ''),
      aiError: preview(o0.aiError || '', 240), content: preview(o0.content, 60)
    } : null
    let logs = []
    try {
      logs = await coll('ai_logs').find({ botAppId: bot, ownerUserId: owner }).toArray()
    } catch (e) { logs = [] }
    const auto = logs.filter(l => l.source === 'group' || l.source === 'c2c')
      .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0))
    const failed = auto.find(l => l.ok === false)
    const autoCalls = {
      total: auto.length,
      ok: auto.filter(l => l.ok !== false).length,
      failed: auto.filter(l => l.ok === false).length,
      lastError: preview(failed && failed.error, 240)
    }
    const snapshot = { botAppId: bot, config, gateway, lastInbound, lastOutbound, autoCalls }
    const diag = buildDiagnosis(snapshot)
    return ok(Object.assign({}, snapshot, diag),
      diag.verdict === 'ok' ? '链路正常' : ('发现 ' + diag.findings.length + ' 条线索，请按提示排查'))
  })
}

module.exports = { regAll, buildDiagnosis, preview, timeDesc, gatewayStatusOf }
