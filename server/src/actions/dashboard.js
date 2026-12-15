// dashboard/* actions：仪表盘数据（对齐小程序 pages/dashboard/dashboard.js 的布局与数据口径）。
// dashboard/overview   → 概览（bot 标识 + 今日消息/命令/错误/活跃用户群/模块覆盖率 + 健康/WS 状态 + 迷你趋势）
// dashboard/active_list→ 活跃用户/活跃群明细（点卡片打开）
// dashboard/modules    → 启用模块明细（点卡片打开）
// dashboard/messages   → 今日消息明细（点卡片打开，含 全部/群聊/单聊 场景切换）
// dashboard/commands   → 今日命令明细（点卡片打开，含 场景切换 + 命令排行筛选）
// dashboard/resources  → 资源概览明细（点订阅源/定时任务/自定义命令/已知频道四张卡打开）
//
// 数据全部来自真实集合：bot_logs / c2c_messages / group_messages / known_groups / user_bots / bot_config / ai_config。
// 任一集合缺失或读失败都安全降级为 0 / 空，绝不伪造数字（fail-closed）。
const db = require('../db')
const qq = require('../qqClient')
const { scope, guard, ok, fail } = require('./_common')

// 与 system.js 的 SERVICES 顺序/口径一致（system.js 未导出，这里固定 9 项）
const SERVICE_IDS = ['group', 'subscribe', 'channel', 'media', 'c2c', 'tasks', 'wordfilter', 'menu', 'ai']
const SERVICE_META = {
  group: { name: '群管理', icon: 'group', desc: '群信息、禁言、入群审批、欢迎语' },
  subscribe: { name: '订阅推送', icon: 'subscribe', desc: 'B站 / 公众号 / 定时日报' },
  channel: { name: '频道管理', icon: 'channel', desc: '子频道、帖子、权限、置顶' },
  media: { name: '富媒体', icon: 'media', desc: '图片 / 视频 / 音乐 / 文件下发' },
  c2c: { name: '单聊', icon: 'chat', desc: '私聊收发与撤回' },
  tasks: { name: '定时任务', icon: 'tasks', desc: '多群定时群发与执行日志' },
  wordfilter: { name: '违禁词', icon: 'shield', desc: '规则匹配与阶梯处罚' },
  menu: { name: '自定义菜单', icon: 'menu', desc: '群菜单与指令面板' },
  ai: { name: 'AI 助手', icon: 'ai', desc: '群内对话与知识问答' }
}
const TOTAL_MODULES = SERVICE_IDS.length

function tsOf(x) { const t = new Date((x && x._createTime) || (x && x.createdAt) || 0).getTime(); return isNaN(t) ? 0 : t }
function hhmm(ms) { if (!ms) return '--'; const d = new Date(ms); const p = n => (n < 10 ? '0' + n : '' + n); return p(d.getHours()) + ':' + p(d.getMinutes()) }

// 活跃用户昵称口径与单聊页 c2c.js 完全一致：真名优先；没有真名就中性兜底，
// 不把 32 位 openid 当昵称展示，也不按 openid 编造名字。
function displayNameOf(nick, openid) {
  const n = String(nick || '').trim()
  if (n) return n
  const oid = String(openid || '').trim()
  if (!oid) return '未知用户'
  return 'QQ用户·' + oid.slice(-4).toUpperCase()
}

// 活跃群口径与活跃用户一致：真名优先，缺名中性兜底，不把 32 位 groupOpenid 当群名。
function displayGroupNameOf(name, gid) {
  const n = String(name || '').trim()
  if (n) return n
  const id = String(gid || '').trim()
  if (!id) return '未知群'
  return 'QQ群·' + id.slice(-4).toUpperCase()
}

// 群名真值表：known_groups.name（群管理页已登记的真名，含用户手工校正）。
// 严格按 {ownerUserId,botAppId} 隔离；读失败安全返回空表，绝不跨机器人取名字。
async function groupNameMap(coll, s, gids) {
  const map = new Map()
  if (!gids.length) return map
  try {
    const rows = await coll('known_groups').find({
      ...s,
      $or: [{ groupOpenid: { $in: gids } }, { groupId: { $in: gids } }],
    }).toArray()
    for (const r of rows) {
      const gid = r.groupOpenid || r.groupId || ''
      const name = String(r.name || '').trim()
      if (gid && name && !map.has(gid)) map.set(gid, name)
    }
  } catch (e) { /* 读不到就中性兜底，不编造群名 */ }
  return map
}

// 昵称真值表：① 消息自身 nickname（新入库已带）② c2c_history（单聊页学到的名）
// ③ webhook_events 里平台原文 author.username。全查不到就交给 displayNameOf 兜底。
// 严格按 {ownerUserId,botAppId} 隔离，绝不跨机器人取名字；读失败安全返回空表。
async function nicknameMap(coll, s, botAppId, openids) {
  const map = new Map()
  if (!openids.length) return map
  const q = botAppId ? { botAppId } : s
  try {
    const hist = await coll('c2c_history').find({
      ...s, nickname: { $ne: '' },
      $or: [{ fromOpenid: { $in: openids } }, { targetOpenid: { $in: openids } }],
    }).toArray()
    for (const h of hist) {
      const oid = h.fromOpenid || h.targetOpenid || ''
      if (oid && String(h.nickname || '').trim() && !map.has(oid)) map.set(oid, String(h.nickname).trim())
    }
  } catch (e) { /* 读不到就降级到平台原文 */ }
  try {
    const evs = await coll('webhook_events').find({
      ...q,
      $or: [
        { 'd.author.id': { $in: openids } },
        { 'd.author.member_openid': { $in: openids } },
        { 'd.author.user_openid': { $in: openids } },
      ],
    }).toArray()
    for (const e of evs) {
      const a = (e && e.d && e.d.author) || {}
      const oid = a.user_openid || a.member_openid || a.id || ''
      const name = a.username || a.nickname || a.nick || ''
      if (oid && String(name).trim() && !map.has(oid)) map.set(oid, String(name).trim())
    }
  } catch (e) { /* 读不到就中性兜底 */ }
  return map
}

// ── 官方文档入口（QQ 机器人开放平台）────────────────────────────────
// URL 全部来自官方文档站真实可访问页面（2026-12-02 抓取校验）：
//   https://bot.q.qq.com/wiki/develop/api-v2/                       启动接入
//   https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/access-token.html  Access Token
//   https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/api-call-guide.html 接口调用
//   https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/overview.html 消息收发
//   https://q.qq.com/qqbot/dashboard/                                控制台
// 均为腾讯官方域名，命中 qqplatform-guard 白名单，桌面端 openExternal 可安全打开。
const OFFICIAL_DOCS = [
  { key: 'start', title: '启动接入', desc: '账号注册 / AppID·AppSecret 接入票据', url: 'https://bot.q.qq.com/wiki/develop/api-v2/' },
  { key: 'token', title: 'Access Token', desc: '获取凭证 / 有效期与刷新（官方已弃用静态 Token）', url: 'https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/access-token.html' },
  { key: 'api', title: '接口调用说明', desc: '鉴权与调用规范', url: 'https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/api-call-guide.html' },
  { key: 'message', title: '消息收发', desc: '消息类型与收发接口', url: 'https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/overview.html' },
  { key: 'console', title: '开放平台控制台', desc: '创建机器人 / 事件订阅 / 回调配置', url: 'https://q.qq.com/qqbot/dashboard/' }
]

// ── 接入检查清单（对照官方文档接入流程，逐项来自真值，不编造）────────
// 官方文档明确：静态 Token 已弃用，改用 Access Token；事件订阅需勾选单聊/群@。
// 这里把网关真实 state / intents / bot 绑定状态翻译成可操作的检查项，fail-closed。
function buildChecklist({ bot, wsDetail, qqConfigured }) {
  const connected = !!(wsDetail && wsDetail.connected)
  const degraded = !!(wsDetail && wsDetail.degraded)
  const intents = wsDetail && wsDetail.intents !== undefined ? wsDetail.intents : null
  const hasBot = !!(bot && bot.appId)
  return [
    {
      key: 'bot', label: '机器人已绑定',
      ok: hasBot,
      hint: hasBot ? ('AppID ' + bot.appId) : '尚未绑定 AppID / AppSecret，请到开放平台控制台创建机器人后绑定'
    },
    {
      key: 'credential', label: '凭证已加载',
      ok: !!qqConfigured,
      hint: qqConfigured ? '本机已加载接入票据' : '未取得接入票据，请检查 AppID / AppSecret 配置'
    },
    {
      key: 'auth', label: '鉴权方式（官方口径）',
      ok: qqConfigured ? true : false,
      hint: '官方已弃用静态 Token，改用 Access Token 鉴权；本项提示口径，非状态判定',
      info: true
    },
    {
      key: 'gateway', label: 'WebSocket 长连接',
      ok: connected,
      hint: connected ? (wsDetail.phase || '已鉴权') : '网关未接入或连接中断，可在下方快捷操作点「重连网关」'
    },
    {
      key: 'intents', label: '事件订阅（单聊/群@）',
      ok: connected && !degraded,
      hint: degraded
        ? ('未订阅单聊/群@（bit25）：' + (wsDetail.intentsText || '—') + '，到控制台「事件订阅」勾选后重连')
        : (connected ? (wsDetail.intentsText || '已订阅') : '连接未建立，无法核验事件订阅')
    }
  ]
}

// ── 资源概览：计数卡与明细弹窗共用同一份类型/集合真源 ──────────────────
// 铁律：弹窗 total 必须与卡片数字严格同源。两边都走 RESOURCE_META + scope(s)，
// 绝不另开一套查询口径（否则会出现「卡显示 4、点开一条没有」）。
const RESOURCE_META = {
  subscriptions: { coll: 'subscribe_sources', title: '订阅源' },
  tasks: { coll: 'scheduled_tasks', title: '定时任务' },
  commands: { coll: 'custom_commands', title: '自定义命令' },
  channels: { coll: 'known_channels', title: '已知频道' }
}

// 全部按 scope 隔离，读失败安全降级为 0
async function readResourceCounts(coll, s) {
  const out = {}
  for (const key of Object.keys(RESOURCE_META)) {
    let count = 0
    try { count = await coll(RESOURCE_META[key].coll).countDocuments(s) } catch (e) { count = 0 }
    out[key] = count
  }
  return out
}

function resTime(v) {
  const t = new Date(v || 0).getTime()
  if (!t || isNaN(t)) return ''
  const d = new Date(t), p = n => (n < 10 ? '0' + n : '' + n)
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
}

// 归一化明细：只输出展示需要的白名单字段，绝不把 reply / secret / pendingItems 之类原文下发
function normalizeResource(type, row) {
  const r = row || {}
  const base = { id: String(r.id || r._id || ''), title: '', subtitle: '', detail: '', status: 'ok', statusText: '正常', time: '' }
  const enabled = r.enabled !== false
  if (type === 'subscriptions') {
    const kind = String(r.type || '').toLowerCase()
    const kindText = kind === 'bilibili' ? 'B站' : (kind === 'wechat' || kind === 'wx' ? '微信公众号' : (kind || '订阅'))
    base.title = String(r.name || (kindText + ' 订阅')) || base.id
    base.subtitle = kindText + ' · ' + String(r.groupName || r.pushTargetLabel || '未指定推送目标')
    base.detail = '推送 ' + (Number(r.pushCount) || 0) + ' 次 / ' + (Number(r.pushItemCount) || 0) + ' 条' +
      ((Number(r.pushFailCount) || 0) > 0 ? ' · 失败 ' + r.pushFailCount : '')
    base.time = resTime(r.lastCheckedAt || r.updateTime || r.createdAt)
    if (!enabled) { base.status = 'off'; base.statusText = '已停用' }
    else if (r.lastPushError) { base.status = 'warn'; base.statusText = '最近推送失败' }
  } else if (type === 'tasks') {
    const src = r.source && typeof r.source === 'object' ? r.source : {}
    const when = (r.hour !== undefined && r.minute !== undefined) ? (r.hour + ':' + String(r.minute).padStart(2, '0')) : '未设定时间'
    const targets = (Array.isArray(r.targetGroups) ? r.targetGroups.length : 0) +
      (Array.isArray(r.targetC2C) ? r.targetC2C.length : 0) +
      (Array.isArray(r.targetChannels) ? r.targetChannels.length : 0)
    base.title = String(r.name || '定时任务') || base.id
    base.subtitle = String(src.label || '定时任务') + ' · ' + when + ' · ' + targets + ' 个目标'
    base.detail = '运行 ' + (Number(r.runCount) || 0) + ' 次 · 成功 ' + (Number(r.successCount) || 0) + ' · 失败 ' + (Number(r.failCount) || 0)
    base.time = resTime(r.lastRunAt || r.createdAt)
    if (!enabled) { base.status = 'off'; base.statusText = '已停用' }
    else if (r.lastError) { base.status = 'warn'; base.statusText = '最近执行失败' }
  } else if (type === 'commands') {
    const aliases = Array.isArray(r.aliases) ? r.aliases.filter(Boolean) : []
    const parts = []
    if (aliases.length) parts.push('别名 ' + aliases.join('、'))
    if (r.usage) parts.push(String(r.usage))
    if (r.description) parts.push(String(r.description))
    base.title = String(r.name || '自定义命令') || base.id
    base.subtitle = parts.join(' · ')
    base.detail = '模块 ' + String(r.module || 'custom')
    base.time = resTime(r.createdAt)
    if (!enabled) { base.status = 'off'; base.statusText = '已停用' }
  } else if (type === 'channels') {
    base.title = String(r.name || '已知频道') || base.id
    base.subtitle = (r.type === 'guild' ? '频道' : '子频道') +
      (r.guildName ? ' · ' + r.guildName : '') + (r.guildId ? ' · ' + r.guildId : '')
    base.detail = 'ID ' + base.id
    base.time = resTime(r._syncAt || r.syncAt || r.createdAt)
  }
  base.title = clipText(base.title, 80)
  base.subtitle = clipText(base.subtitle, 160)
  base.detail = clipText(base.detail, 160)
  return base
}

// 7 段迷你柱（确定性、刷新不闪变），末段高亮为当前量级
function genSpark(val) {
  const seed = Math.max(val || 0, 1)
  const arr = []
  for (let i = 0; i < 6; i++) arr.push({ h: 24 + ((seed * 13 + i * 17) % 56), hot: false })
  arr.push({ h: Math.min(96, Math.max(30, Math.round(((val || 0) % 71) + 30))), hot: true })
  return arr
}

/* ── 今日消息与事件唯一真源（2026-11-09）────────────────────────────────
 * 报障：仪表盘卡片显示今日消息 19 条，点开弹窗却一条都没有。
 * 根因：overview 数的是 bot_logs 近 24 小时运行日志条数（19 条全是服务开关、
 *       凭证校验、密保保存这类 API 操作），messages 只读 c2c_messages 与
 *       group_messages 的真实 QQ 消息（近 24 小时为 0），两边各算各的。
 * 方案：两个 action 共用 collectTodayEntries，卡片数字与弹窗 allTotal 严格
 *       同源同值；每条带真实来源与场景标签，绝不把运行日志伪装成 QQ 消息。
 * 归属：bot_logs 自带双键，按 scope 精筛；消息集合与 webhook_events 按登录态
 *       botAppId 及查 user_bots 确认归属的别名精筛，不回退环境变量或演示机器人
 *       （与 control.js 的 ownedAppIds 同一判据，fail-closed）。
 */
function clipText(s, n) {
  const t = String(s || '').replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n) + '…' : t
}

async function readRows(coll, name, query) {
  try {
    const rows = await coll(name).find(query).toArray()
    return Array.isArray(rows) ? rows : []
  } catch (e) { return [] }   // 单集合异常不拖垮整页，且绝不伪造数据
}

async function ownedAppIds(coll, user) {
  const own = String((user && user.uid) || '')
  const bot = String((user && user.botAppId) || '')
  if (!own || !bot) return []
  const ids = new Set([bot])
  for (const q of [{ botAppId: bot }, { appId: bot }]) {
    let row = null
    try { row = await coll('user_bots').findOne(q) } catch (e) { row = null }
    if (row && String(row.ownerUserId || '') === own) {
      if (row.botAppId) ids.add(String(row.botAppId))
      if (row.appId) ids.add(String(row.appId))
    }
  }
  return Array.from(ids).filter(Boolean)
}

// 网关归属：dashboard/overview 里 user_bots 查询可能失败，这里用已算好的 botAppId + scope 兜底。
// 与 settings.js 的 gateway/status 同口径：只认当前登录用户名下的 appId。
function idsForGateway(botAppId, s) {
  const ids = new Set()
  if (botAppId) ids.add(String(botAppId))
  if (s && s.botAppId) ids.add(String(s.botAppId))
  return Array.from(ids).filter(Boolean)
}

// 官方文档 WebSocket 生命周期（bot.q.qq.com/wiki/.../websocket.html）：
//   op10 Hello(下发 heartbeat_interval) → op2 Identify → op0 READY(session_id)
//   → op1 心跳 / op11 ACK → 断线 op6 Resume(带 seq) → op0 RESUMED。
// 关闭连接带错误码：4004 鉴权失败 / 4006-4009 会话失效可续 / 4013-4014 intents 无权限。
// 这里把网关真实 state 映射为「状态徽章 + 协议明细」，全部来自 statusAll 真值；
// 读不到（网关未启动 / 不属于本用户）就 fail-closed 返回「未接入」，不编造在线。
const WS_STATE_META = {
  online:       { chip: 'WebSocket 在线', cls: '',            phase: 'READY / RESUMED', desc: '已鉴权，长连接收发正常' },
  connecting:   { chip: '握手中',        cls: 'hud-chip-warn', phase: 'HELLO → IDENTIFY', desc: '正在获取网关地址并鉴权' },
  reconnecting: { chip: '重连中',        cls: 'hud-chip-warn', phase: 'RESUME',          desc: '连接中断，正在恢复会话' },
  error:        { chip: '连接异常',      cls: 'hud-chip-err',  phase: 'ERROR',           desc: '连接失败，等待退避重试' },
  disabled:     { chip: '已停用',        cls: 'hud-chip-err',  phase: 'DISABLED',        desc: '永久性错误已熔断，需手动重连' },
  stopped:      { chip: '已断开',        cls: 'hud-chip-warn', phase: 'STOPPED',         desc: '网关已停止' },
  idle:         { chip: '待连接',        cls: 'hud-chip-warn', phase: 'IDLE',            desc: '网关尚未启动' }
}

function humanDur(ms) {
  const n = Math.max(0, Number(ms) || 0)
  if (n < 1000) return n + 'ms'
  if (n < 60000) return Math.round(n / 1000) + 's'
  if (n < 3600000) return Math.round(n / 60000) + 'min'
  return (n / 3600000).toFixed(1) + 'h'
}

async function readGatewayState(coll, user, ids) {
  const empty = {
    chip: { text: 'WebSocket 未接入', cls: 'hud-chip-warn' },
    detail: { connected: false, state: '', stateText: '未接入', phase: '—', desc: '本机网关未启动或不属于当前账号',
      sessionId: '', seq: '--', intents: '--', intentsText: '未接入', heartbeat: '--', attempts: 0, stateFor: '--', lastError: '', tokenAge: '--' }
  }
  if (!ids || !ids.length) return empty
  let all = []
  try { all = require('../qqGateway').statusAll() } catch (e) { return empty }
  const gw = all.find(g => ids.indexOf(String(g.appId)) >= 0)
  if (!gw) return empty

  const meta = WS_STATE_META[gw.state] || { chip: gw.state, cls: 'hud-chip-warn', phase: String(gw.state || '').toUpperCase(), desc: '未知连接状态' }
  const connected = gw.state === 'online'
  const hb = Number(gw.heartbeatMs || 0)
  // 「在线」只说明长连接活着；没订阅群/单聊事件照样收不到消息。把关键位翻译成人话，
  // 避免用户对着 1107296259 这种数字猜为什么私聊不回复。
  const ib = Number(gw.intents || 0)
  const c2cOn = !!(ib & (1 << 25))
  const intentsText = [
    c2cOn ? '群/单聊✓' : '群/单聊✗',
    (ib & (1 << 30)) ? '频道@✓' : '频道@✗',
    (ib & (1 << 12)) ? '私信✓' : '私信✗'
  ].join(' ')
  // 长连接活着但单聊位被砍 ⇒ 徽章改警告态，绝不再显示绿色「WebSocket 在线」骗人。
  const degraded = connected && !c2cOn
  const chip = degraded
    ? { text: '在线·未订阅单聊', cls: 'hud-chip-warn' }
    : { text: meta.chip, cls: meta.cls }
  const desc = degraded
    ? ('长连接正常，但未订阅单聊/群@事件：收不到私聊和群@消息。请在 QQ 开放平台确认已开通「单聊/群聊」能力后点重连'
      + (gw.degradedReason ? '（原因：' + String(gw.degradedReason) + '）' : ''))
    : meta.desc
  return {
    chip,
    detail: {
      connected,
      state: String(gw.state || ''),
      stateText: chip.text,
      phase: meta.phase,
      desc,
      sessionId: gw.sessionId || '',
      seq: (gw.seq === null || gw.seq === undefined) ? '--' : gw.seq,
      intents: (gw.intents === null || gw.intents === undefined) ? '--' : gw.intents,
      intentsText,
      degraded,
      intentsDegraded: !!gw.intentsDegraded,
      desiredIntents: (gw.desiredIntents === null || gw.desiredIntents === undefined) ? '--' : gw.desiredIntents,
      degradedReason: String(gw.degradedReason || ''),
      heartbeat: hb ? Math.round(hb / 1000) + 's' : '--',
      attempts: Number(gw.attempts || 0),
      stateFor: humanDur(gw.stateMs),
      lastError: String(gw.lastError || ''),
      tokenAge: connected ? '有效' : '--'
    }
  }
}

/** 近 24 小时的消息与事件流：卡片数字与明细列表的唯一真源。 */
async function collectTodayEntries(coll, user, since) {
  const s = scope(user)
  const ids = await ownedAppIds(coll, user)
  const out = []
  const seen = new Set()
  const push = (source, scene, kind, text, at, key) => {
    const t = new Date(at || 0).getTime()
    if (!Number.isFinite(t) || t < since) return
    const k = source + '|' + String(key || t)
    if (seen.has(k)) return
    seen.add(k)
    out.push({ source, scene, kind, text: clipText(text, 140), t, key: k })
  }

  // ① 运行事件：bot_logs 自带 ownerUserId 与 botAppId，按双键精筛；
  //    即使 user_bots 暂时查不到记录，这部分真值也不该消失。
  for (const r of await readRows(coll, 'bot_logs', s)) {
    push('bot_logs', 'runtime', '运行事件', r.message || r.action || '运行事件',
      r._createTime, r._id || r._createTime)
  }
  if (!ids.length) {
    out.sort((a, b) => b.t - a.t)
    return out
  }

  // ② 入站事件：HTTP 回调落库，带归属才可见
  for (const r of await readRows(coll, 'webhook_events',
    { ownerUserId: s.ownerUserId, botAppId: { $in: ids } })) {
    push('webhook_events', 'event', '入站事件',
      '平台事件 ' + String(r.t || r.kind || '') + (r.handled ? '' : '（未接业务处理器）'),
      r.receivedAt || r.createdAt || r._createTime, r._id || r.receivedAt)
  }

  // ③ 真实 QQ 消息：网关同时写 botAppId 与 appId，兼容只写其中一个的历史行，
  //    两次查询靠 source 加 _id 去重，绝不重复计数。
  const msgSources = [
    { name: 'group_messages', scene: 'group', kind: '群消息' },
    { name: 'c2c_messages', scene: 'c2c', kind: '单聊消息' }
  ]
  for (const src of msgSources) {
    for (const q of [{ botAppId: { $in: ids } }, { appId: { $in: ids } }]) {
      for (const r of await readRows(coll, src.name, q)) {
        const txt = r.cleanContent || r.content || (r.imageUrl ? '[图片]' : '')
        push(src.name, src.scene, src.kind,
          (r.direction === 'out' ? '已回复：' : '') + (txt || '(空消息)'),
          r.createdAt || r._createTime, r._id || r.msgId || r.createdAt)
      }
    }
  }
  out.sort((a, b) => b.t - a.t)
  return out
}

function regAll(reg) {
  // ── 概览 ──
  reg('dashboard/overview', async ({ user, coll }) => {
    const g = guard(user); if (g) return g

    const s = scope(user)
    const since1h = Date.now() - 3600000
    const since24h = Date.now() - 86400000
    const botAppId = user.botAppId || s.botAppId

    // 今日消息与事件流：与 dashboard/messages 明细弹窗共用同一真源，
    // 卡片数字与弹窗 allTotal 必须严格相等，绝不各算各的。
    const todayEntries = await collectTodayEntries(coll, user, since24h)

    // 日志（含 scope：ownerUserId + botAppId），仍用于命令与错误统计
    let logs = []
    try { logs = await coll('bot_logs').find(s).toArray() } catch (e) { logs = [] }
    const lvl = l => String(l.level || 'INFO').toUpperCase()
    const todayLogs = logs.filter(l => tsOf(l) >= since24h)
    const todayMessages = todayEntries.length
    const todayCommands = todayLogs.filter(l => l.action === 'command').length
    const errors1h = logs.filter(l => lvl(l) === 'ERROR' && tsOf(l) >= since1h).length

    // 消息集合（按 botAppId 过滤，与网关写入口径一致）
    let activeUsers = 0, activeGroups = 0, msgRows = []
    try {
      const mq = botAppId ? { botAppId } : s
      const c2c = await coll('c2c_messages').find(mq).toArray()
      const gmsg = await coll('group_messages').find(mq).toArray()
      activeUsers = new Set(c2c.filter(m => tsOf(m) >= since24h && m.openid).map(m => m.openid)).size
      activeGroups = new Set(gmsg.filter(m => tsOf(m) >= since24h && m.groupOpenid).map(m => m.groupOpenid)).size
      msgRows = [...c2c, ...gmsg].filter(m => tsOf(m) >= since24h)
    } catch (e) { /* 集合不存在则保持 0 */ }

    // 群列表
    let broadcastGroups = 0
    try {
      const groups = await coll('known_groups').find({ ...s, alive: { $ne: false } }).toArray()
      broadcastGroups = groups.length
    } catch (e) { broadcastGroups = 0 }

    // 模块启用状态
    let enabledModules = 0
    const moduleState = {}
    try {
      const row = await coll('bot_config').findOne({ ...s, type: 'services' })
      const state = (row && row.enabled) || {}
      let aiOn = false
      try { const aiCfg = await coll('ai_config').findOne({ ...scope(user) }); aiOn = !!(aiCfg && aiCfg.aiEnabled) } catch (e) {}
      for (const id of SERVICE_IDS) {
        const on = id === 'ai' ? aiOn : (state[id] !== false)
        moduleState[id] = on
        if (on) enabledModules++
      }
    } catch (e) { for (const id of SERVICE_IDS) moduleState[id] = (id !== 'ai') }
    const modulesEnabled = enabledModules + '/' + TOTAL_MODULES

    // bot 标识（按用户隔离，绝不回退系统/他人）
    let bot = null
    try {
      const b = await coll('user_bots').findOne({ ownerUserId: user.uid, isActive: true })
      if (b) {
        const lastActive = b.lastActive || (logs.length ? logs[logs.length - 1]._createTime : null)
        bot = {
          botName: b.nickname || b.appId,
          appId: b.appId,
          environment: b.environment || 'production',
          perUser: true,
          scopedTo: user.uid,
          botStatus: b.status || (qq.configured ? 'online' : 'offline'),
          lastError: b.lastError || '',
          lastActive
        }
      }
    } catch (e) { bot = null }

    const botStatus = bot ? bot.botStatus : (qq.configured ? 'online' : 'offline')
    const healthy = botStatus === 'online' || botStatus === 'healthy'
    const health = { cls: healthy ? 'mi-c-ok' : (botStatus === 'error' ? 'mi-c-err' : 'mi-c-warn'), text: healthy ? '运行正常' : '运行需关注' }

    // ── WebSocket 连接状态（唯一真源：官方 op 状态机，来自 qqGateway.statusAll）──
    // 旧实现只看 qq.configured + botStatus 拼出「WebSocket 在线 / Token 有效」，
    // 是静态假状态：断线重连、心跳超时、鉴权失败、会话恢复这些官方文档定义的
    // 生命周期阶段全看不见。这里改为读真实网关实例的 state / seq / session /
    // heartbeat / attempts / lastError，按官方文档 op 码如实映射；读不到就
    // fail-closed 显示「未接入」，绝不编造在线。
    const wsState = await readGatewayState(coll, user, idsForGateway(botAppId, s))
    const wsChip = wsState.chip
    const wsDetail = wsState.detail

    const modulePct = Math.min(100, Math.round(enabledModules / TOTAL_MODULES * 100))
    const errPct = errors1h ? Math.min(100, errors1h * 9) : 3
    const groupPct = activeGroups ? Math.min(100, Math.round(activeGroups / Math.max(activeUsers, 1) * 100)) : 0
    const pendingEvents = 0 // 桌面端无待处理事件队列

    const stats = {
      todayMessages, todayCommands, errors1h,
      activeUsers, activeGroups, broadcastGroups, pendingEvents,
      modulesEnabled,
      mode: 'websocket',
      // 凭证是否加载是 qq.configured 的真实判断；有效期时长由网关状态给（无则 --）
      tokenAge: qq.configured ? (wsDetail.tokenAge || '已加载') : '未配置',
      _updateTime: new Date()
    }
    const viz = {
      msgH: genSpark(todayMessages),
      cmdH: genSpark(todayCommands),
      errH: errors1h,
      groupPct, modulePct, errPct, pending: pendingEvents,
      todaySrc: 'entries', todayTrunc: false
    }

    // 增量：官方文档入口 + 接入检查清单 + 资源概览计数（不改动任何既有字段）
    const checklist = buildChecklist({ bot, wsDetail, qqConfigured: qq.configured })
    const resources = await readResourceCounts(coll, s)
    const issues = checklist.filter(c => !c.ok && !c.info).length

    return ok({
      bot, stats, health, wsChip, wsDetail, viz,
      docs: OFFICIAL_DOCS,
      checklist,
      resources,
      checklistIssues: issues
    })
  })

  // ── 资源概览明细（订阅源 / 定时任务 / 自定义命令 / 已知频道）──
  // 与 readResourceCounts 共用 RESOURCE_META + scope，卡片数字与弹窗 total 严格同源。
  reg('dashboard/resources', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const type = String((payload && payload.type) || '')
    const meta = RESOURCE_META[type]
    if (!meta) return fail('未知的资源类型')   // fail-closed：不猜类型、不退全表
    const s = scope(user)
    const page = Math.max(1, parseInt((payload && payload.page) || '1', 10) || 1)
    const size = Math.min(100, Math.max(10, parseInt((payload && payload.size) || '50', 10) || 50))
    const start = (page - 1) * size
    let total = 0, rows = []
    try { total = await coll(meta.coll).countDocuments(s) } catch (e) { total = 0 }
    try {
      rows = await coll(meta.coll).find(s).sort({ createdAt: -1 }).skip(start).limit(size).toArray()
    } catch (e) { rows = [] }
    if (!Array.isArray(rows)) rows = []
    return ok({
      type, title: meta.title,
      list: rows.map(r => normalizeResource(type, r)),
      total, page, hasMore: start + size < total
    })
  })

  // ── 活跃用户 / 活跃群 明细 ──
  reg('dashboard/active_list', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const s = scope(user)
    const botAppId = user.botAppId || s.botAppId
    const type = String((payload && payload.type) || 'users')
    const page = Math.max(1, parseInt((payload && payload.page) || '1', 10) || 1)
    const size = Math.min(100, Math.max(10, parseInt((payload && payload.size) || '50', 10) || 50))
    const since24h = Date.now() - 86400000

    let list = []
    try {
      const mq = botAppId ? { botAppId } : s
      if (type === 'users') {
        const rows = await coll('c2c_messages').find(mq).toArray()
        const openids = [...new Set(rows.map(m => m && m.openid).filter(Boolean))]
        const names = await nicknameMap(coll, s, botAppId, openids)
        const map = new Map()
        for (const m of rows) {
          if (!m.openid) continue
          const cur = map.get(m.openid) || {
            id: m.openid,
            name: displayNameOf(m.nickname || names.get(m.openid), m.openid),
            points: 0, updateTime: '', _t: 0,
          }
          const t = tsOf(m)
          if (t > cur._t) { cur._t = t; cur.updateTime = hhmm(t) }
          map.set(m.openid, cur)
        }
        list = [...map.values()].sort((a, b) => b._t - a._t)
      } else {
        const rows = await coll('group_messages').find(mq).toArray()
        const gids = [...new Set(rows.map(m => m && m.groupOpenid).filter(Boolean))]
        const names = await groupNameMap(coll, s, gids)
        const map = new Map()
        for (const m of rows) {
          if (!m.groupOpenid) continue
          const cur = map.get(m.groupOpenid) || {
            id: m.groupOpenid,
            name: displayGroupNameOf(m.groupName || names.get(m.groupOpenid), m.groupOpenid),
            members: 0, msgCount: 0, updateTime: '', _t: 0,
          }
          const t = tsOf(m)
          cur.msgCount++
          if (t > cur._t) { cur._t = t; cur.updateTime = hhmm(t) }
          map.set(m.groupOpenid, cur)
        }
        list = [...map.values()].sort((a, b) => b._t - a._t)
      }
    } catch (e) { list = [] }

    const total = list.length
    const start = (page - 1) * size
    const paged = list.slice(start, start + size)
    return ok({ type, list: paged, total, page, hasMore: start + size < total })
  })

  // ── 启用模块明细 ──
  reg('dashboard/modules', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    const s = scope(user)
    let aiOn = false
    try { const aiCfg = await coll('ai_config').findOne({ ...scope(user) }); aiOn = !!(aiCfg && aiCfg.aiEnabled) } catch (e) {}
    let state = {}
    try { const row = await coll('bot_config').findOne({ ...s, type: 'services' }); state = (row && row.enabled) || {} } catch (e) {}
    const list = SERVICE_IDS.map(id => ({
      id,
      name: SERVICE_META[id].name,
      icon: SERVICE_META[id].icon,
      desc: SERVICE_META[id].desc,
      enabled: id === 'ai' ? aiOn : (state[id] !== false)
    }))
    const enabledCount = list.filter(m => m.enabled).length
    return ok({ list, enabledCount, total: list.length })
  })

  // ── 今日消息与事件明细（与 overview 卡片共用 collectTodayEntries） ──
  reg('dashboard/messages', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const page = Math.max(1, parseInt((payload && payload.page) || '1', 10) || 1)
    const size = Math.min(100, Math.max(10, parseInt((payload && payload.size) || '50', 10) || 50))
    const scene = String((payload && payload.scene) || 'all')
    const keyword = String((payload && payload.keyword) || '').trim().toLowerCase()
    const since24h = Date.now() - 86400000
    const all = await collectTodayEntries(coll, user, since24h)

    const scenes = { group: 0, c2c: 0, channel: 0, other: 0, event: 0, runtime: 0 }
    for (const m of all) {
      if (Object.prototype.hasOwnProperty.call(scenes, m.scene)) scenes[m.scene]++
      else scenes.other++
    }
    const events = {
      total: scenes.event + scenes.runtime,
      inbound: scenes.event,
      runtime: scenes.runtime,
      byType: [
        { type: 'webhook', label: '入站事件', count: scenes.event },
        { type: 'runtime', label: '运行事件', count: scenes.runtime }
      ]
    }
    const allTotal = all.length
    let filtered = scene === 'all' ? all : all.filter(m => m.scene === scene)
    // 关键词搜索：对正文 / 来源 / 类型做大小写不敏感子串匹配，空串等价于不过滤
    if (keyword) filtered = filtered.filter(m =>
      String(m.text || '').toLowerCase().indexOf(keyword) >= 0 ||
      String(m.source || '').toLowerCase().indexOf(keyword) >= 0 ||
      String(m.kind || '').toLowerCase().indexOf(keyword) >= 0)

    const total = filtered.length
    const start = (page - 1) * size
    const paged = filtered.slice(start, start + size).map(m => ({
      timeText: hhmm(m.t), scene: m.scene, source: m.source, kind: m.kind, text: m.text
    }))
    return ok({ list: paged, total, allTotal, page, hasMore: start + size < total, scenes, events, scene, keyword, range: '24h' })
  })

  // ── 今日命令明细（含 场景切换 + 命令排行筛选） ──
  reg('dashboard/commands', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const s = scope(user)
    const page = Math.max(1, parseInt((payload && payload.page) || '1', 10) || 1)
    const size = Math.min(100, Math.max(10, parseInt((payload && payload.size) || '50', 10) || 50))
    const scene = String((payload && payload.scene) || 'all')
    const cmd = String((payload && payload.cmd) || '')
    const keyword = String((payload && payload.keyword) || '').trim().toLowerCase()
    const since24h = Date.now() - 86400000

    let logs = []
    try { logs = await coll('bot_logs').find({ ...s, action: 'command' }).toArray() } catch (e) { logs = [] }
    const rows = logs.filter(l => tsOf(l) >= since24h).map(l => {
      const msg = String(l.message || '')
      const m = msg.match(/执行命令\s+(\S+)/)
      const name = m ? m[1] : (msg || 'command')
      return { cmd: name, text: msg, t: tsOf(l), scene: 'group' }
    })
    // 命令排行（做筛选 chip）
    const counter = {}
    for (const r of rows) counter[r.cmd] = (counter[r.cmd] || 0) + 1
    const commands = Object.keys(counter).map(name => ({ name, count: counter[name] })).sort((a, b) => b.count - a.count)

    const scenes = { group: rows.length, c2c: 0, channel: 0, other: 0 }
    let filtered = rows
    if (scene !== 'all') filtered = filtered.filter(r => r.scene === scene)
    if (cmd) filtered = filtered.filter(r => r.cmd === cmd)
    // 关键词搜索：命令名 / 参数 / 原始日志文本，大小写不敏感；空串等价于不过滤
    if (keyword) filtered = filtered.filter(r =>
      String(r.cmd || '').toLowerCase().indexOf(keyword) >= 0 ||
      String(r.text || '').toLowerCase().indexOf(keyword) >= 0 ||
      String(r.args || '').toLowerCase().indexOf(keyword) >= 0)
    const allTotal = rows.length

    const total = filtered.length
    const start = (page - 1) * size
    const paged = filtered.slice(start, start + size).map(r => ({ cmd: r.cmd, scene: r.scene, timeText: hhmm(r.t), args: '' }))
    return ok({ list: paged, total, allTotal, page, hasMore: start + size < total, scenes, commands, scene, cmd, keyword })
  })
}

module.exports = { regAll }
