// 定时任务域：task/* 全家桶（对齐小程序 pages/tasks/tasks.js 与云端 handleTask* 契约）。
// 数据契约（scheduled_tasks）：
//   { id, ownerUserId, botAppId, name, hour, minute, weekdays[], content, source{type,content,...},
//     targetGroups[], targetC2C[], targetChannels[], channelLabels{}, retryCount, enabled,
//     runCount, successCount, failCount, lastRunKey, lastRunAt }
// 执行日志（task_logs）：
//   { id, ownerUserId, botAppId, taskId, taskName, trigger('manual'|'cron'), targetGroups[], targetC2C[],
//     results[{type:'group'|'c2c', id, ok, reason}], successCount, failCount, durationMs, _createTime }
//
// 铁律：
// ① 归属只用服务端查出的 botAppId（缺 appId ⇒ 空集，绝不回退 bot_demo_1）。
// ② 「到点判定」与「立即执行」是两件事：本模块只负责手动执行，定时由 scheduler 负责；
//    scheduler 未接入时 task/run 必须如实回报「未真实发送」，不能回「已发送」。
// ③ 写操作一律先按双键 findOne 命中才允许改（禁只按 id 改，防跨 bot 串改）。
const qq = require('../qqClient')
const feeds = require('../feeds')
const subCard = require('../subCard')
const daily = require('../daily')
const botCred = require('../botCredential')
const serviceKeys = require('../serviceKeys')
const showapiDaily = require('../showapiDaily')
const { scope, guard, noBot, ok, fail, newId } = require('./_common')
// 「全部群聊 / 全部私聊」展开真源（与 subscribe.js / keyword.js 共用同一套口径）
const allTargets = require('../allTargets')

const MAX_TARGETS_PER_RUN = 5 // 手动执行单次上限，避免请求超时（铁律：对外发送必 await + 总预算）
const MAX_ALL_TARGETS = 30    // 「全部」展开后的目标上限：兼顾一键群发诉求与总预算（超时不重复发）

/**
 * 定时早报里的「在线插件」模块：复用插件中心同一个执行入口，不写第二套 ShowAPI 客户端。
 * AppKey 由 plugin/runtime/query 内部从 plugin_credentials 取，这里连明文都拿不到。
 * 无凭据 / 上游失败 ⇒ 返回 ok:false，由 daily 渲染成失败行，绝不用本地词库冒充在线内容。
 */
let _pluginQueryHandler = null
async function showapiPluginQuery(coll, who, req) {
  if (!_pluginQueryHandler) {
    const hs = {}
    require('./pluginRuntime').regAll((n, f) => { hs[n] = f })
    _pluginQueryHandler = hs['plugin/runtime/query']
  }
  if (typeof _pluginQueryHandler !== 'function') return { ok: false, error: '插件中心查询通道不可用' }
  const u = who || {}
  // extra 来自 showapiDaily 的模块元数据（如菜谱的 { mode:'random', compact:true, category:'家常菜' }）：
  // 只做「入参补全」，不让调用方直接覆盖 param 指定的那个查询词字段。
  const extra = (req.extra && typeof req.extra === 'object') ? Object.assign({}, req.extra) : {}
  const input = Object.assign(extra, { [String(req.param || 'query')]: String(req.query || '') })
  const r = await _pluginQueryHandler({
    payload: {
      id: String(req.pluginId || ''),
      input: input
    },
    user: {
      uid: String(u.ownerUserId || u.uid || ''),
      botAppId: String(u.botAppId || '')
    },
    coll
  })
  if (r && r.ok) return { ok: true, result: ((r.data || {}).result) }
  const err = (r && r.data && r.data.error) || {}
  const why = String((r && r.message) || err.message || '在线插件查询失败')
  return { ok: false, error: err.code ? (String(err.code) + '：' + why) : why }
}

function pad2(n) { return String(n).padStart(2, '0') }

// ── 结构化预览真值（task/build 回传给桌面端渲染「预览推送内容」卡片）──
// 铁律：字段只取自本次构建实际拿到的内容（真实搜索结果 / 真实正文 / 真实链接），
//       拿不到就留空。绝不填「〈标题〉」「演示」占位，也不把「示意态」的形态说明当真实内容。
//       执行器用同一份真值组装 Markdown 图文卡片（封面 / 粗体正文 / 时间行 / 按钮），
//       链接收进键盘按钮；卡片发不出去时逐层退到无封面卡、纯文本，媒体行按实际形态如实写。
function _httpsUrl(u) {
  const s = String(u == null ? '' : u).trim()
  if (/^https:\/\//i.test(s)) return s
  if (/^http:\/\//i.test(s)) return 'https://' + s.slice(7)
  return ''
}
function _mdPlain(s) {
  return String(s == null ? '' : s)
    .replace(/!\[[^\]]*\]\(([^)]*)\)/g, '')
    .replace(/\[([^\]]*)\]\(([^)]*)\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s*/gm, '')
    // 反引号改用十六进制转义：字面反引号会被「剔注释状态机」误判成模板字符串开头，
    // 导致一批守卫从这里起不再剔注释、否定断言拿注释自命中（假绿）。语义完全等价。
    .replace(/\*\*|__|\x60/g, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
function _durText(x) {
  const o = x || {}
  if (o.durationText) return String(o.durationText)
  const d = o.duration
  if (typeof d === 'string' && d.indexOf(':') >= 0) return d
  const s = Number(d) || 0
  if (!s) return ''
  return Math.floor(s / 60) + ':' + pad2(s % 60)
}
function mkPreview(kind, o) {
  const x = o || {}
  const body = _mdPlain(x.body || '')
  const thumbs = (Array.isArray(x.thumbs) ? x.thumbs : []).map(_httpsUrl).filter(Boolean).slice(0, 3)
  return {
    kind: String(kind || ''),
    title: String(x.title || '').trim() || ((body.split('\n').filter(Boolean)[0] || '').slice(0, 60)),
    badge: String(x.badge || ''), sub: String(x.sub || ''),
    dur: String(x.dur || ''), overlay: String(x.overlay || ''),
    mode: thumbs.length > 1 ? 'grid' : (thumbs.length ? 'cover' : ''),
    thumbs: thumbs,
    list: (Array.isArray(x.list) ? x.list : []).map(String).filter(Boolean).slice(0, 10),
    body: body,
    media: String(x.media || ''),
    note: String(x.note || '')
  }
}

// ── 与预览同源的「实际下发表单」：把构建真值组装成 Markdown 图文卡片 ──
// 铁律：head / 标题 / 封面 / 链接一律取自本次构建的真实结果，绝不编造作者名或封面；
//       没有可点链接就不挂按钮（避免死按钮），没有封面就只出无图卡。
const CARD_BUTTON = {
  image: '▶ 查看图片', video: '▶ 打开视频', audio: '▶ 播放音乐',
  music: '▶ 播放音乐', link: '▶ 打开链接', article: '▶ 查看全文',
}
function _firstUrl(text) {
  // 字符类里的双引号同样写成 \x22：避免守卫的剔注释状态机把正则内容当字符串起点。
  const m = String(text || '').match(/https?:\/\/[^\s)\]}>\x22]+/)
  return m ? m[0] : ''
}
function _headlineOf(s) {
  return String(s || '').split('\n').map(function (x) { return x.trim() }).filter(Boolean)[0] || ''
}
function mkTaskCard(built) {
  const p = built.preview || {}
  const media = built.media || {}
  const rawKind = String(media.kind || '').toLowerCase()
  const kindLabel = built.type === 'dailyReport' ? '早报'
    : (rawKind === 'image' ? '图片'
      : (rawKind === 'video' ? '视频'
        : (rawKind === 'audio' || rawKind === 'music' ? '音乐'
          : (built.type === 'news' || rawKind === 'article' ? '新闻' : '内容'))))
  const buttonLabel = CARD_BUTTON[rawKind] || (built.type === 'wechatMp' ? '▶ 查看全文' : '▶ 查看内容')
  // 封面必须 https 且带显式尺寸，否则手机端会渲染成 0 尺寸；链接保持原样，不擅自改协议。
  const cover = (Array.isArray(p.thumbs) ? p.thumbs : []).map(_httpsUrl).filter(Boolean)[0] || ''
  const size = built.type === 'dailyReport' ? [640, 400]
    : (rawKind === 'audio' || rawKind === 'music') ? [300, 300]
      : (rawKind === 'image' ? [640, 400] : [480, 300])
  const coverMd = cover ? subCard.imgMd(cover, '封面', size[0], size[1]) : ''
  const rawUrl = String(media.url || '').trim() || _firstUrl(built.text)
  const url = /^https?:\/\/[^\s]+$/i.test(rawUrl) ? rawUrl : ''
  // 🚨 关键词检索接口异常时会退「最新滚动新闻」：这类兜底标注原本只写进 built.text，
  //    但群/单聊实际下发的是 card.markdown，群里只看到「新闻速递 · 祝桥」+ 一串不相关标题，
  //    等于静默把兜底当命中发出去。head 是四种下发形态共用的头行，必须在这里补上。
  const warn = /未按关键词筛选/.test(String(p.badge || '')) || /未按关键词筛选/.test(String(p.media || ''))
  const head = (warn ? '⚠️ 未按关键词筛选 · ' : '') + (String(p.title || '').trim() || '定时推送内容')
  const list = (Array.isArray(p.list) ? p.list : []).map(String).filter(Boolean)
  // 新闻速递一次推多条：粗体行显示概览，逐条标题必须进卡片正文，否则 5 条配置只发 1 条。
  const isListCard = built.type === 'news' && list.length > 1
  const title = isListCard ? (String(p.sub || '').trim().slice(0, 80) || head)
    : (list[0] || _headlineOf(p.body) || head)
  const meta = '推送 ' + subCard.timeText(Date.now()) + ' · ' + kindLabel
  // 🚨 早报的详细内容原本只在 built.text 里，卡片只取了第一行当 title ⇒
  //    QQ 里只剩「☀️ 早安，今日早报」+ 时间行，8 个模块白算（用户截图）。
  //    这里把正文除去已当标题的第一行后整份塞进 detail，预览与下发共用同一个 card。
  const detailText = built.type === 'dailyReport' ? String(p.body || '') : ''
  const detailLines = detailText.split(/\r?\n/).map(function (s) { return s.trim() }).filter(Boolean)
  if (detailLines.length && detailLines[0] === title) detailLines.shift()
  const card = subCard.cardGeneric({
    head: head, title: title, meta: meta, url: url,
    buttonLabel: buttonLabel, coverMd: coverMd,
    bullets: isListCard ? list : [],
    detail: detailLines.join('\n'),
  })
  // 回给前端预览的摘要：不含 keyboard 官方结构，也不把整份 payload 塞进预览回包。
  card.summary = {
    head: card.head, title: card.title, meta: card.meta,
    cover: subCard.imgMdOk(coverMd) ? cover : '',
    buttonLabel: card.buttonLabel, url: card.url,
    bullets: card.bullets, hasCover: card.hasCover, mode: 'markdown',
    // 与真正下发的 detail 同源，前端「QQ 里实际显示」区照这个渲染，不另写一套
    detail: card.detail || '', detailLines: card.detailLines || 0,
  }
  return card
}
function attachCard(built) {
  if (!built || !built.ok || !built.text) return built
  try { built.card = mkTaskCard(built) } catch (e) { built.card = null }
  return built
}

// 🚨 时刻必须**严格校验**，不能 clamp 回默认值：旧版 clampInt(NaN, ..., 8) 会把
//    用户输入「空 / 全角数字 / 10:30 粘进小时框」静默存成 08:00 —— 用户明明设了 10:30，
//    界面回「已保存」，到点却在 08:00 推（截图里 08:00:05 定时触发即此类）。
function normClock(v, max, label) {
  const s = String(v == null ? '' : v).trim()
  if (!/^\d{1,2}$/.test(s)) {
    return { ok: false, err: label + ' 必须是 0~' + max + ' 的整数（收到「' + (s || '空') + '」）' }
  }
  const n = Number(s)
  if (n < 0 || n > max) return { ok: false, err: label + ' 超出范围（0~' + max + '，收到 ' + n + '）' }
  return { ok: true, value: n }
}

// 周重复统一 1~7（周一~周日）：订阅中心把周日写成 0，旧版 create/update 直接把 0 过滤掉
// ⇒ 只选「周日」变成空数组 ⇒ 后端按「每天」推，属于「不按设置的重复日推送」。
function normWeekdays(arr) {
  const out = []
  for (const x of (Array.isArray(arr) ? arr : [])) {
    let n = Number(x)
    if (!isFinite(n)) continue
    n = Math.trunc(n)
    if (n === 0) n = 7
    if (n >= 1 && n <= 7 && out.indexOf(n) < 0) out.push(n)
  }
  return out
}

// 周重复文案：空数组=每天；1-7=周一~周日
function weekdaysText(wd) {
  const arr = Array.isArray(wd) ? wd.map(Number).filter(n => n >= 1 && n <= 7) : []
  if (!arr.length) return '每天'
  if (arr.length === 7) return '每天'
  const names = ['一', '二', '三', '四', '五', '六', '日']
  return '周' + arr.sort((a, b) => a - b).map(n => names[n - 1]).join('、')
}

function clampInt(v, min, max, dft) {
  const n = parseInt(v, 10)
  if (isNaN(n)) return dft
  return Math.max(min, Math.min(max, n))
}

function normalizeTargets(payload) {
  const groups = Array.isArray(payload.targetGroups) ? payload.targetGroups.map(String).filter(Boolean) : []
  const c2c = Array.isArray(payload.targetC2C) ? payload.targetC2C.map(String).filter(Boolean) : []
  const channels = Array.isArray(payload.targetChannels) ? payload.targetChannels.map(String).filter(Boolean) : []
  const labels = payload.channelLabels && typeof payload.channelLabels === 'object' ? payload.channelLabels : {}
  return { groups, c2c, channels, labels }
}

// 与小程序 decorateTaskSource 同口径：文本显示正文，其它源显示类型标签 + 摘要
const SOURCE_LABEL = {
  text: '📝 文本',
  dailyReport: '📰 每日报告',
  song: '🎵 音乐',
  news: '📰 新闻速递',
  wechatMp: '📢 公众号推送',
  webSearch: '🔍 网上搜索',
  direct: '📎 指定媒体'
}

/**
 * 「song」只是**源类型**（按关键词找一首歌），不是内容名。
 * 旧版把类型标签和卡片头写死成「早餐音乐」⇒ 21:00 的「晚安」任务
 * （keyword=晚安）在任务列表和 QQ 卡片里都显示成早餐音乐（用户截图）。
 * 现在统一按本次真实配置取名：关键词优先，其次任务名，最后才用通用「音乐」。
 */
function songLabel(src, task) {
  const kw = String((src && src.keyword) || '').trim()
  const base = kw || String((task && task.name) || '').trim() || '音乐'
  return /音乐|歌曲|歌$/i.test(base) ? base : base + '音乐'
}

function describeSource(t) {
  const src = (t.source && typeof t.source === 'object') ? t.source : { type: 'text', content: t.content || '' }
  const type = src.type || 'text'
  const label = type === 'song' ? ('🎵 ' + songLabel(src, t)) : (SOURCE_LABEL[type] || ('⏰ ' + type))
  let summary = ''
  if (type === 'text') summary = String(src.content || t.content || '')
  else if (type === 'dailyReport') summary = (src.label || '每日报告') + ' · ' + ((src.modules || []).length) + ' 个模块'
  else summary = JSON.stringify(src).slice(0, 80)
  return { sourceType: type, sourceText: label, summary: summary.length > 60 ? summary.slice(0, 59) + '…' : summary }
}

function decorate(t) {
  const d = describeSource(t)
  return {
    id: t.id,
    name: t.name || '',
    hour: t.hour, minute: t.minute,
    timeText: pad2(t.hour) + ':' + pad2(t.minute),
    weekdays: Array.isArray(t.weekdays) ? t.weekdays : [],
    repeatText: weekdaysText(t.weekdays),
    content: t.content || '',
    source: t.source || { type: 'text', content: t.content || '' },
    sourceType: d.sourceType,
    sourceText: d.sourceText,
    summary: d.summary,
    targetGroups: Array.isArray(t.targetGroups) ? t.targetGroups : [],
    targetC2C: Array.isArray(t.targetC2C) ? t.targetC2C : [],
    targetChannels: Array.isArray(t.targetChannels) ? t.targetChannels : [],
    channelLabels: t.channelLabels || {},
    retryCount: Number(t.retryCount) || 0,
    enabled: t.enabled !== false,
    runCount: Number(t.runCount) || 0,
    successCount: Number(t.successCount) || 0,
    failCount: Number(t.failCount) || 0,
    lastRunAt: t.lastRunAt || null,
    lastRunKey: t.lastRunKey || ''
  }
}

function regAll(reg) {
  // ── 列表：按发送时刻升序（与小程序一致）──
  reg('task/list', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    const empty = noBot(user); if (empty) return ok([], empty.message)
    const rows = await coll('scheduled_tasks').find(scope(user)).toArray()
    return ok(rows
      .sort((a, b) => (a.hour * 60 + a.minute) - (b.hour * 60 + b.minute))
      .map(decorate))
  })

  // ── 统计：总数 / 启用 / 暂停 / 成功率 ──
  reg('task/stats', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    const empty = noBot(user)
    if (empty) return ok({ total: 0, active: 0, paused: 0, successRate: 0, runs: 0 }, empty.message)
    const rows = await coll('scheduled_tasks').find(scope(user)).toArray()
    const total = rows.length
    const active = rows.filter(t => t.enabled !== false).length
    const runs = rows.reduce((n, t) => n + (Number(t.runCount) || 0), 0)
    const succ = rows.reduce((n, t) => n + (Number(t.successCount) || 0), 0)
    return ok({
      total, active, paused: total - active, runs,
      successRate: runs ? Math.round(succ / runs * 100) : 0
    })
  })

  // ── 新建 ──
  reg('task/create', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return fail('未绑定激活机器人，无法创建任务', 400)
    const name = String(payload.name || '').trim()
    if (!name) return fail('任务名称不能为空')
    if (name.length > 40) return fail('任务名称最多 40 字')

    const src = (payload.source && typeof payload.source === 'object') ? payload.source : { type: 'text', content: String(payload.content || '') }
    if ((src.type || 'text') === 'text' && !String(src.content || payload.content || '').trim()) {
      return fail('文本内容不能为空')
    }

    const tg = normalizeTargets(payload)
    if (!tg.groups.length && !tg.c2c.length && !tg.channels.length) {
      return fail('请至少选择一个目标（群 / 私聊用户 / 子频道）')
    }

    // 时刻：非法一律 400，绝不静默退回 08:00（见 normClock 注释）
    const h = normClock(payload.hour, 23, '小时')
    if (!h.ok) return fail(h.err, 400)
    const mi = normClock(payload.minute, 59, '分钟')
    if (!mi.ok) return fail(mi.err, 400)

    const doc = {
      id: newId('task'),
      ...scope(user),
      name,
      hour: h.value,
      minute: mi.value,
      weekdays: normWeekdays(payload.weekdays),
      content: String(src.content || payload.content || ''),
      source: src,
      targetGroups: tg.groups,
      targetC2C: tg.c2c,
      targetChannels: tg.channels,
      channelLabels: tg.labels,
      retryCount: clampInt(payload.retryCount, 0, 3, 0),
      enabled: payload.enabled !== false,
      runCount: 0, successCount: 0, failCount: 0, lastRunKey: '', lastRunAt: null,
      createdAt: new Date()
    }
    await coll('scheduled_tasks').insertOne(doc)
    const back = await coll('scheduled_tasks').findOne({ id: doc.id, ...scope(user) })
    if (!back) return fail('创建失败，请重试', 500)
    return ok(decorate(back), '任务已创建')
  })

  // ── 更新（字段白名单：绝不因为编辑内容覆盖目标群）──
  reg('task/update', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    if (!payload.id) return fail('缺少任务 id')
    const row = await coll('scheduled_tasks').findOne({ id: payload.id, ...scope(user) })
    if (!row) return fail('任务不存在', 404)

    const set = {}
    let timeChanged = false
    if (payload.name !== undefined) set.name = String(payload.name).trim().slice(0, 40)
    if (payload.hour !== undefined) {
      const h = normClock(payload.hour, 23, '小时')
      if (!h.ok) return fail(h.err, 400)
      set.hour = h.value
      if (h.value !== Number(row.hour)) timeChanged = true
    }
    if (payload.minute !== undefined) {
      const mi = normClock(payload.minute, 59, '分钟')
      if (!mi.ok) return fail(mi.err, 400)
      set.minute = mi.value
      if (mi.value !== Number(row.minute)) timeChanged = true
    }
    // 只有**时刻真的变了**才作废旧计划键/重试计数；
    // 否则「只改内容但表单照样提交 hour/minute」会把当天已成功推送的键清掉 ⇒ 宽限期内重复发一条。
    if (timeChanged) {
      set.lastRunKey = ''
      set.cronTryKey = ''
      set.cronTries = 0
      set.lastTryAt = new Date(0)
    }
    if (payload.weekdays !== undefined) set.weekdays = normWeekdays(payload.weekdays)
    if (payload.content !== undefined) set.content = String(payload.content)
    if (payload.source !== undefined && payload.source && typeof payload.source === 'object') {
      set.source = payload.source
      if (payload.content === undefined && payload.source.content !== undefined) set.content = String(payload.source.content)
    }
    if (payload.retryCount !== undefined) set.retryCount = clampInt(payload.retryCount, 0, 3, row.retryCount)
    if (payload.enabled !== undefined) set.enabled = payload.enabled !== false
    // 目标只允许在「任务页」整体显式提交时更新；订阅中心编辑内容只传 {id, source}
    if (payload.targetGroups !== undefined || payload.targetC2C !== undefined || payload.targetChannels !== undefined) {
      const tg = normalizeTargets({ ...row, ...payload })
      if (!tg.groups.length && !tg.c2c.length && !tg.channels.length) return fail('请至少保留一个目标')
      set.targetGroups = tg.groups
      set.targetC2C = tg.c2c
      set.targetChannels = tg.channels
      set.channelLabels = { ...(row.channelLabels || {}), ...tg.labels }
    }
    if (!Object.keys(set).length) return fail('没有可更新的字段')

    await coll('scheduled_tasks').updateOne({ id: payload.id, ...scope(user) }, { $set: set })
    const back = await coll('scheduled_tasks').findOne({ id: payload.id, ...scope(user) })
    if (!back) return fail('更新失败，请重试', 500)
    return ok(decorate(back), '任务已更新')
  })

  reg('task/toggle', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const row = await coll('scheduled_tasks').findOne({ id: payload.id, ...scope(user) })
    if (!row) return fail('任务不存在', 404)
    const next = row.enabled === false
    await coll('scheduled_tasks').updateOne({ id: payload.id, ...scope(user) }, { $set: { enabled: next } })
    return ok({ id: payload.id, enabled: next })
  })

  reg('task/delete', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const r = await coll('scheduled_tasks').deleteOne({ id: payload.id, ...scope(user) })
    if (!r.deletedCount) return fail('任务不存在', 404)
    return ok({ deleted: r.deletedCount }, '任务已删除')
  })

  // ── 立即执行（真实发送；未配置 QQ 凭据时如实回报失败，绝不假装成功）──
  reg('task/run', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const row = await coll('scheduled_tasks').findOne({ id: payload.id, ...scope(user) })
    if (!row) return fail('任务不存在', 404)
    // 与定时到点走**同一个执行器**（内容构建 + 三目标发送 + 三级判定 + 日志）
    const r = await executeTask(coll, row, { trigger: 'manual' })
    const pack = { ran: !!r.ran, sent: r.sent, successCount: r.successCount, failCount: r.failCount, durationMs: r.durationMs, results: r.results }
    if (!r.ok) return ok(pack, r.reason)   // 如实回报，绝不把「没发出去」写成「已发送」
    return ok(pack, '已执行：成功 ' + r.successCount + ' / 失败 ' + r.failCount)
  })

  // ── 执行日志（分页 + 窗口过滤；时间比较在 JS 里做，避免 Date 序列化进查询）──
  reg('task/logs', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const limit = Math.min(Math.max(Number(payload.limit) || 30, 1), 100)
    const skip = Math.max(Number(payload.skip) || 0, 0)
    const startTs = Number(payload.startTime) || 0

    const rows = await coll('task_logs').find(scope(user)).toArray()
    const filtered = rows
      .filter(r => {
        const ts = new Date(r._createTime || 0).getTime()
        return !startTs || ts >= startTs
      })
      .sort((a, b) => new Date(b._createTime || 0) - new Date(a._createTime || 0))

    const page = filtered.slice(skip, skip + limit)
    const runs = filtered.length
    const succ = filtered.reduce((n, r) => n + (Number(r.successCount) || 0), 0)
    const faild = filtered.reduce((n, r) => n + (Number(r.failCount) || 0), 0)
    const totalDur = filtered.reduce((n, r) => n + (Number(r.durationMs) || 0), 0)

    return ok({
      list: page.map(r => ({
        id: r.id, taskId: r.taskId, taskName: r.taskName, trigger: r.trigger,
        targetGroups: r.targetGroups || [], targetC2C: r.targetC2C || [],
        results: r.results || [], successCount: Number(r.successCount) || 0,
        failCount: Number(r.failCount) || 0, durationMs: Number(r.durationMs) || 0,
        _createTime: r._createTime
      })),
      stats: { runs, success: succ, fail: faild, avgDuration: runs ? Math.round(totalDur / runs) : 0 },
      hasMore: skip + page.length < filtered.length
    })
  })

  // ── 日志容量统计（保留策略说明用）──
  reg('task/logStats', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    const rows = await coll('task_logs').find(scope(user)).toArray()
    const runs = rows.length
    const succ = rows.reduce((n, r) => n + (Number(r.successCount) || 0), 0)
    const fail = rows.reduce((n, r) => n + (Number(r.failCount) || 0), 0)
    const dur = rows.reduce((n, r) => n + (Number(r.durationMs) || 0), 0)
    return ok({
      runs, success: succ, fail,
      avgDuration: runs ? Math.round(dur / runs) : 0,
      retention: { days: 30, perTask: 200 },
      total: rows.length
    })
  })

  reg('task/logClear', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    if (!payload || payload.all !== true) return fail('需要显式确认 all=true 才能清空日志')
    const rows = await coll('task_logs').find(scope(user)).toArray()
    let n = 0
    for (const r of rows) {
      const d = await coll('task_logs').deleteOne({ id: r.id, ...scope(user) })
      n += d.deletedCount || 0
    }
    return ok({ cleared: n }, '已清理 ' + n + ' 条执行日志')
  })

  // ── 私聊目标候选（从单聊历史反查昵称；不返回完整 openid 以外的敏感信息）──
  reg('task/c2c_targets', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    const empty = noBot(user); if (empty) return ok([], empty.message)
    const rows = await coll('c2c_history').find(scope(user)).toArray()
    const map = {}
    for (const r of rows) {
      // 🚨 2026-11-18：网关 mirrorC2cHistory 真写的字段是 fromOpenid / targetOpenid /
      //    nickname；旧实现只认 fromUserId / fromNickname，导致私聊候选恒为空
      //    （软件端「QQ私聊」下拉永远没选项）。新字段优先，老字段兜底读存量。
      const inbound = r.direction !== 'out'
      const id = String((inbound
        ? (r.fromOpenid || r.fromUserId)
        : (r.targetOpenid || r.toUserId)) || '').trim()
      if (!id) continue
      const nick = String(r.nickname || r.fromNickname || r.toNickname || '').trim()
      map[id] = map[id] || { id: id, name: nick }
      if (nick) map[id].name = nick
    }
    const list = Object.keys(map).map(k => ({
      id: k,
      name: map[k].name || ('QQ用户·' + String(k).slice(-4).toUpperCase())
    }))
    return ok(list)
  })

  // ── 预览构建：只构建正文，**不发送**（与到点执行共用同一个构建器，杜绝「预览好看、到点两回事」）──
  // 入参：{ id?, source?, groupIds?, c2cIds?, channelIds? }
  // 出参：{ text, sourceType, items:[{ targetId, kind, ok, text, media, error }] }
  reg('task/build', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    let source = payload.source
    let row = null
    if (payload.id) {
      row = await coll('scheduled_tasks').findOne({ id: payload.id, ...scope(user) })
      if (!row) return fail('任务不存在', 404)
      if (!source) source = row.source || { type: 'text', content: row.content || '' }
    }
    if (!source || typeof source !== 'object') return fail('缺少内容源（source）', 400)
    const built = await buildTaskContent(coll, source, { botAppId: user.botAppId, ownerUserId: user.uid })
    const groups = Array.isArray(payload.groupIds) ? payload.groupIds.map(String).filter(Boolean) : (row ? (row.targetGroups || []) : [])
    const c2cIds = Array.isArray(payload.c2cIds) ? payload.c2cIds.map(String).filter(Boolean) : (row ? (row.targetC2C || []) : [])
    const channels = Array.isArray(payload.channelIds) ? payload.channelIds.map(String).filter(Boolean) : (row ? (row.targetChannels || []) : [])
    const items = []
    for (const id of groups) items.push({ targetId: id, kind: 'group', ok: built.ok, text: built.text || '', error: built.error || '' })
    for (const id of c2cIds) items.push({ targetId: id, kind: 'c2c', ok: built.ok, text: built.text || '', error: built.error || '' })
    for (const id of channels) items.push({ targetId: id, kind: 'channel', ok: built.ok, text: built.text || '', error: built.error || '' })
    return ok({
      text: built.text || '', sourceType: built.type, media: built.media || null,
      error: built.error || '', items: items,
      // 结构化预览真值：桌面端「预览推送内容」卡片直接渲染它，不自己猜封面 / 时长 / 标题。
      // 构建失败时 preview 为 null ⇒ 前端保留「示意」并如实显示 error，绝不拿旧内容冒充。
      preview: built.ok ? (built.preview || null) : null,
      // 实际下发的 Markdown 图文卡摘要：预览面板照它画「QQ 里会显示成什么样」，
      // 与 executeTask 发出去的是同一份 head / 封面 / 正文 / 时间行 / 按钮。
      card: built.ok && built.card ? (built.card.summary || null) : null,
      targets: { groups: groups.length, c2c: c2cIds.length, channels: channels.length },
    }, built.ok ? ('已构建正文（' + String(built.text || '').length + ' 字）') : ('构建失败：' + built.error))
  })

  // ═══════════════════════════════════════════════════════════
  //  QQ 端专属 task/bot_* action（2026-11-18）
  //  webhook 没有小程序登录态，guard(user) 会因缺 uid 把 QQ 全部挡在 401。
  //  与 subscribe/bot_* 同一口径：服务端查 user_bots 按 botAppId 反推 owner（仅审计），
  //  判权只有 botAppId 一个键，绝不接收调用方传的 ownerUserId。
  //  与桌面端读写同一个 scheduled_tasks ⇒ QQ 建的任务天然出现在软件端，无需同步层。
  //  🚨 到点执行仍走 scheduler.scanDue → executeTask → buildTaskContent 同一条链。
  async function botScope(coll, payload) {
    const appId = String((payload && payload.botAppId) || '').trim()
    if (!appId) return null
    let row = null
    try {
      row = await coll('user_bots').findOne({ appId: appId }) ||
        await coll('user_bots').findOne({ botAppId: appId })
    } catch (e) { return null }
    if (!row) return null
    return { uid: String(row.ownerUserId || ''), botAppId: String(row.botAppId || row.appId || appId) }
  }
  function botTargets(payload) {
    const p = payload || {}
    return {
      groups: (Array.isArray(p.targetGroups) ? p.targetGroups : []).map(String).filter(Boolean),
      c2c: (Array.isArray(p.targetC2C) ? p.targetC2C : []).map(String).filter(Boolean)
    }
  }
  function inScope(row, tg) {
    if (!tg.groups.length && !tg.c2c.length) return false
    const gs = Array.isArray(row.targetGroups) ? row.targetGroups.map(String) : []
    const cs = Array.isArray(row.targetC2C) ? row.targetC2C.map(String) : []
    return tg.groups.some(function (g) { return gs.indexOf(g) >= 0 }) ||
      tg.c2c.some(function (c) { return cs.indexOf(c) >= 0 })
  }

  // 元数据（29 模块 / 模板 / 城市 / 4 内容源）。不含用户数据，QQ 选模块要先拿到它。
  reg('task/bot_meta', async function () {
    const modules = Object.keys(daily.MODULE_META).map(function (k) {
      const m = daily.MODULE_META[k]
      return { key: k, icon: m.icon, label: m.label, category: m.category, def: !!m.def }
    })
    return ok({
      modules: modules,
      categories: ['基础', '人文', '资讯', '娱乐', '工具', '生活', '花卉'],
      templates: daily.TEMPLATES,
      cities: daily.CITIES,
      sources: [
        { key: 'dailyReport', icon: '📰', label: '每日早报' },
        { key: 'webSearch', icon: '🎬', label: '多媒体推送' },
        { key: 'news', icon: '📰', label: '新闻速递' },
        { key: 'text', icon: '✏️', label: '自定义文本' }
      ],
      // 内容源可配参数（QQ 向导据此渲染配置卡与校验）。真源对齐 actions/keyword.js
      // 的 KW_SOURCES / 桌面 daily-modules.ts 的 mediaTypes；执行链 buildTaskContentRaw 已消费这些字段。
      paramMeta: {
        newsSources: [
          { key: 'sina_news', label: '新浪新闻' },
          { key: 'baidu_news', label: '百度新闻' },
          { key: 'weibo', label: '微博' },
          { key: 'zhihu', label: '知乎' }
        ],
        newsDefaultSources: ['sina_news', 'baidu_news'],
        mediaTypes: [
          { key: 'image', label: '图片', maxCount: 3 },
          { key: 'video', label: '视频', maxCount: 1 },
          { key: 'audio', label: '音频', maxCount: 1 }
        ],
        newsCount: { min: 1, max: 10, default: 5 },
        webSearchCount: { min: 1, max: 3, default: 3 }
      }
    })
  })

  reg('task/bot_list', async function ({ payload, coll }) {
    const u = await botScope(coll, payload)
    if (!u) return fail('机器人未绑定（botAppId 无效）', 400)
    const tg = botTargets(payload)
    if (!tg.groups.length && !tg.c2c.length) return ok({ list: [], total: 0 })
    const rows = await coll('scheduled_tasks').find({ botAppId: u.botAppId }).toArray()
    const list = rows.filter(function (r) { return inScope(r, tg) })
      .sort(function (a, b) { return (a.hour * 60 + a.minute) - (b.hour * 60 + b.minute) })
      .map(decorate)
    return ok({ list: list, total: list.length })
  })

  reg('task/bot_create', async function ({ payload, coll }) {
    const u = await botScope(coll, payload)
    if (!u) return fail('机器人未绑定（botAppId 无效）', 400)
    const name = String(payload.name || '').trim()
    if (!name) return fail('任务名称不能为空')
    if (name.length > 40) return fail('任务名称最多 40 字')
    const src = (payload.source && typeof payload.source === 'object')
      ? payload.source : { type: 'text', content: String(payload.content || '') }
    if ((src.type || 'text') === 'text' && !String(src.content || '').trim()) return fail('文本内容不能为空')
    const tg = normalizeTargets(payload)
    if (!tg.groups.length && !tg.c2c.length && !tg.channels.length) {
      return fail('请至少选择一个目标（本群 / 私聊自己）')
    }
    const h = normClock(payload.hour, 23, '小时')
    if (!h.ok) return fail(h.err, 400)
    const mi = normClock(payload.minute, 59, '分钟')
    if (!mi.ok) return fail(mi.err, 400)
    const doc = {
      id: newId('task'),
      ownerUserId: u.uid, botAppId: u.botAppId,
      name: name, hour: h.value, minute: mi.value,
      weekdays: normWeekdays(payload.weekdays),
      content: String(src.content || ''), source: src,
      targetGroups: tg.groups, targetC2C: tg.c2c, targetChannels: [], channelLabels: {},
      retryCount: 0, enabled: true,
      runCount: 0, successCount: 0, failCount: 0, lastRunKey: '', lastRunAt: null,
      createdAt: new Date()
    }
    await coll('scheduled_tasks').insertOne(doc)
    const back = await coll('scheduled_tasks').findOne({ id: doc.id, botAppId: u.botAppId })
    if (!back) return fail('创建失败，请重试', 500)
    return ok(decorate(back), '任务已创建，到点自动推送')
  })

  async function botOwned(coll, u, payload) {
    const id = String((payload && (payload.id || payload._id)) || '').trim()
    if (!id) return { error: fail('缺少任务 id', 400) }
    const row = await coll('scheduled_tasks').findOne({ id: id, botAppId: u.botAppId })
    if (!row) return { error: fail('任务不存在或不属于当前机器人', 404) }
    const tg = botTargets(payload)
    if ((tg.groups.length || tg.c2c.length) && !inScope(row, tg)) {
      return { error: fail('该任务不属于当前会话目标', 403) }
    }
    return { row: row }
  }

  reg('task/bot_toggle', async function ({ payload, coll }) {
    const u = await botScope(coll, payload)
    if (!u) return fail('机器人未绑定（botAppId 无效）', 400)
    const o = await botOwned(coll, u, payload)
    if (o.error) return o.error
    const next = o.row.enabled === false
    await coll('scheduled_tasks').updateOne({ id: o.row.id, botAppId: u.botAppId }, { $set: { enabled: next } })
    const back = await coll('scheduled_tasks').findOne({ id: o.row.id, botAppId: u.botAppId })
    if (!back || back.enabled !== next) return fail('状态更新未生效，请重试', 500)
    return ok({ id: o.row.id, enabled: next }, next ? '任务已启用' : '任务已暂停')
  })

  reg('task/bot_delete', async function ({ payload, coll }) {
    const u = await botScope(coll, payload)
    if (!u) return fail('机器人未绑定（botAppId 无效）', 400)
    const o = await botOwned(coll, u, payload)
    if (o.error) return o.error
    await coll('scheduled_tasks').deleteOne({ id: o.row.id, botAppId: u.botAppId })
    const back = await coll('scheduled_tasks').findOne({ id: o.row.id, botAppId: u.botAppId })
    if (back) return fail('删除未生效，请重试', 500)
    return ok({ id: o.row.id }, '任务已删除')
  })

  // QQ 向导草稿：按 botAppId + draftKey（群=groupId / 私聊=openid）隔离，仅 QQ 端消费。
  reg('task/bot_draft', async function ({ payload, coll }) {
    const u = await botScope(coll, payload)
    if (!u) return fail('机器人未绑定（botAppId 无效）', 400)
    const key = String((payload && payload.draftKey) || '').trim()
    if (!key) return fail('缺少草稿标识', 400)
    const filter = { botAppId: u.botAppId, draftKey: key }
    const op = String((payload && payload.op) || 'get')
    if (op === 'clear') {
      await coll('task_drafts').deleteMany(filter)
      return ok({}, '草稿已清除')
    }
    if (op === 'set') {
      const draft = (payload.draft && typeof payload.draft === 'object') ? payload.draft : {}
      await coll('task_drafts').updateOne(filter,
        { $set: { draft: draft, updatedAt: new Date() } }, { upsert: true })
      return ok({ draft: draft }, '草稿已保存')
    }
    const row = await coll('task_drafts').findOne(filter)
    return ok({ draft: (row && row.draft) || null })
  })

  // ── 定时向导按钮的软件端覆盖（2026-11-18）─────────────────────────────
  // 主人的诉求：「生成的菜单按钮没有在软件里面生成，需要在软件中生成菜单视图和
  // 完整列表，便于编辑」+「软件里改文案/排序/启停，QQ 端按钮跟着变」。
  // 命令库侧的真源是 data/taskWizardSpec.js（已被 commandLibrary 收录，软件可编辑）；
  // 这里把「软件里改过的结果」按 botAppId 口径回吐给 QQ 端：
  //   · 文案：命令库编辑内置按钮 = custom_commands 同名覆盖行，keyboard 里带新 label；
  //   · 停用：同名覆盖行 enabled=false ⇒ 该按钮从 QQ 键盘消失；
  //   · 排序：bot_config.command_order_override.order[module] 是命令 id 数组，
  //           与桌面端 ensureCmdIds 的「seed_<module>_<name>」规则一致，这里反算 id 比对。
  // 读不到 / 无覆盖一律回退 taskWizardSpec 默认值，绝不返回空键盘把向导弄瘫。
  reg('task/bot_wizard', async function ({ payload, coll }) {
    const u = await botScope(coll, payload)
    if (!u) return fail('机器人未绑定（botAppId 无效）', 400)
    let wiz = null
    try { wiz = require('../data/taskWizardSpec') } catch (e) { wiz = null }
    if (!wiz) return fail('定时向导按钮真源缺失', 500)
    const MOD = 'menu_group_tools'
    const s = { ownerUserId: u.uid, botAppId: u.botAppId }
    let rows = []
    let osRow = null
    try {
      rows = await coll('custom_commands').find({ ...s, module: MOD }).toArray()
    } catch (e) { rows = [] }
    try {
      osRow = await coll('bot_config').findOne({ ...s, type: 'command_order_override' })
    } catch (e) { osRow = null }
    const byName = {}
    for (const r of rows) {
      const n = String(r.name || '')
      // 同名多条时后写的覆盖先写的（与 command/list 合并口径一致）
      if (n) byName[n] = r
    }
    const order = (osRow && osRow.order && Array.isArray(osRow.order[MOD])) ? osRow.order[MOD] : []
    // 与桌面端 ensureCmdIds 完全同一规则：seed_<module>_<name 去符号>
    const seedIdOf = function (name) {
      return 'seed_' + MOD + '_' + String(name || '').replace(/[^a-zA-Z0-9\u4e00-\u9fa5]/g, '_')
    }
    const rankOf = function (name) {
      const i = order.indexOf(seedIdOf(name))
      return i < 0 ? Number.MAX_SAFE_INTEGER : i
    }
    const isOff = function (name) {
      const r = byName[String(name || '')]
      return !!(r && r.enabled === false)
    }
    const buttonsOf = function (nodeName, fallbackRows) {
      const ov = byName[nodeName]
      const ovKb = (ov && ov.keyboard) || null
      const src = ((ovKb && ((ovKb.content && ovKb.content.rows) || ovKb.rows)) ? ovKb : fallbackRows)
      let list = wiz.flatRows(src)
      list = list.filter(function (b) { return !isOff(b.data) })
      if (order.length) {
        list = list.map(function (b, i) { return { b: b, i: i } })
          .sort(function (x, y) {
            const d = rankOf(x.b.data) - rankOf(y.b.data)
            return d !== 0 ? d : x.i - y.i
          })
          .map(function (x) { return x.b })
      }
      return list.map(function (b) { return { label: b.label, data: b.data } })
    }
    const steps = {
      root: buttonsOf(wiz.ROOT_NAME, wiz.keyboardOf(wiz.ROOT_NAME)),
      modules: buttonsOf(wiz.stepOfKey('modules').name, wiz.keyboardOf(wiz.stepOfKey('modules').name))
    }
    for (const st of wiz.STEPS) {
      steps[st.key] = buttonsOf(st.name, wiz.keyboardOf(st.name))
    }
    return ok({ module: MOD, steps: steps, hasOrder: order.length > 0 })
  })
}

// ── 内容源 → 正文（唯一构建口径）──
// 🚨 每类源都如实标注能力边界：做不到就返回 ok:false + 原因，绝不返回一段编造的内容。
//    外层包装统一挂卡片：预览与到点执行都走 buildTaskContent，绝不各写一份排版。
async function buildTaskContent(coll, source, ctx) {
  return attachCard(await buildTaskContentRaw(coll, source, ctx))
}
async function buildTaskContentRaw(coll, source, ctx) {
  const src = source || {}
  const who = ctx || src
  const type = String(src.type || 'text')
  const now = daily.bjNow()
  const vars = {
    date: daily.bjDateStr(now),
    time: String(now.getUTCHours()).padStart(2, '0') + ':' + String(now.getUTCMinutes()).padStart(2, '0'),
    weekday: '星期' + ['日', '一', '二', '三', '四', '五', '六'][now.getUTCDay()],
    lunar: daily.lunarStr(new Date(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())),
  }
  const applyVars = function (s) {
    return String(s || '').replace(/\{(date|time|weekday|lunar|groupName)\}/g, function (_m, k) {
      return k === 'groupName' ? '' : (vars[k] || '')
    })
  }
  const intro = String(src.intro || '').trim()

  if (type === 'text') {
    const content = applyVars(src.content || '').trim()
    if (!content) return { ok: false, type: type, error: '文本内容为空' }
    const text = content + (intro ? ('\n\n' + intro) : '')
    return { ok: true, type: type, text: text, preview: mkPreview('text', { title: '✍️ 自定义推送', body: text, note: '原样发送的文本（变量已替换）' }) }
  }

  if (type === 'dailyReport') {
    const built = await daily.buildDaily({
      modules: src.modules || [], template: src.template || 'simple',
      city: src.city || '北京', customText: src.customText || '', label: src.label || '',
      // 预览与到点执行走同一条构建路径，都按本机器人的高德 Key 决定天气源。
      amapKey: await serviceKeys.amapKeyFor(coll, who),
      // 在线插件模块（sa_*）走插件中心同一条查询通道；没有它时 daily 会如实写失败行。
      pluginQuery: (req) => showapiPluginQuery(coll, who, req),
    })
    const saCount = (src.modules || []).filter(showapiDaily.isShowapiKey).length
    const text = built.text + (intro ? ('\n\n' + intro) : '')
    return {
      ok: !!built.text, type: type, text: text,
      error: built.text ? '' : '早报正文为空（检查模块是否全部无内容）',
      preview: mkPreview('dailyReport', {
        title: src.label || '每日早报', badge: '模块化生成', sub: '每群独立构建', body: text,
        // 封面：必应每日一图真实直链（取不到就留空，出无封面卡，绝不编造）
        thumbs: built.cover ? [built.cover] : [],
        note: '天气 / 新闻等模块为本次构建现抓的真实内容' +
          (saCount ? '；' + saCount + ' 个在线插件走插件中心统一 AppKey（失败会如实标注）' : '') +
          (built.cover ? '；封面取自必应每日一图' : '；本次封面接口不可达，将发无封面卡')
      })
    }
  }

  if (type === 'news') {
    const n = Math.min(10, Math.max(1, Number(src.count) || 5))
    const kws = (Array.isArray(src.keywords) ? src.keywords : String(src.keywords || '').split(/[,，\s、]+/))
      .map(function (k) { return String(k || '').trim() }).filter(Boolean).slice(0, 5)

    // 🚨 旧版把 daily.newsOf 的「新浪滚动新闻」按标题精确包含关键词过滤：
    //    滚动是全国财经/科技热榜，用户填「祝桥」这类本地词恒 0 命中 ⇒ 构建直接判失败，
    //    executeTask 一行都发不出去（截图里「成功 0 · 失败 1」的真因）。
    //    现在与 actions/keyword.js 的关键词订阅同口径：真检索 + 兜底如实标注。
    if (kws.length) {
      const sources = (Array.isArray(src.sources) && src.sources.length ? src.sources : ['sina_news', 'baidu_news'])
        .map(String).filter(function (s) { return ['sina_news', 'baidu_news', 'weibo', 'zhihu'].indexOf(s) >= 0 })
      const diag = []
      let fetched = null
      try { fetched = await feeds.kwFetchItems(kws, sources, n, diag) }
      catch (e) { fetched = { items: [], used: [], reasons: ['检索异常：' + String((e && e.message) || e)] } }
      const items = ((fetched && fetched.items) || [])
        .filter(function (x) { return x && String(x.title || '').trim() }).slice(0, n)
      if (!items.length) {
        const why = ((fetched && fetched.reasons) || []).slice(0, 2).join('；')
        // 检索成功但 0 结果 ⇒ 如实失败；绝不拿滚动新闻冒充关键词命中。
        return {
          ok: false, type: type,
          error: '按关键词「' + kws.join('、') + '」检索未返回条目' + (why ? '（' + why + '）' : '') +
            '；未拿滚动新闻冒充关键词命中，可换关键词或稍后重试',
        }
      }
      const notice = feeds.kwFetchNotice(fetched)
      const lines = items.map(function (x, i) {
        const t = String(x.title || '').trim().slice(0, 80)
        const u = String(x.url || '').trim()
        // 正文用 markdown 超链接（不是裸 URL）；卡片里的链接只走底部按钮。
        return (i + 1) + '. ' + (/^https?:\/\//i.test(u) ? '[' + t + '](' + u + ')' : t)
      })
      const text = '📰 **新闻速递** · ' + kws.join('、') + '\n\n' +
        (notice ? notice + '\n\n' : '') + lines.join('\n') + (intro ? ('\n\n' + intro) : '')
      const firstUrl = items.map(function (x) { return String(x.url || '').trim() })
        .filter(function (u) { return /^https?:\/\/[^\s]+$/i.test(u) })[0] || ''
      const cover = items.map(function (x) { return String(x.cover || '').trim() })
        .filter(function (u) { return /^https?:\/\/[^\s]+$/i.test(u) })[0] || ''
      return {
        ok: true, type: type, text: text, media: { kind: 'article', url: firstUrl },
        preview: mkPreview('news', {
          title: '📰 新闻速递', badge: notice ? '未按关键词筛选' : '关键词检索',
          sub: '「' + kws.join('、') + '」共 ' + items.length + ' 条',
          list: items.map(function (x) { return String(x.title || '').trim() }),
          thumbs: cover ? [cover] : [], body: text,
          media: notice ? (notice + '；链接收进底部「查看全文」按钮') :
            '内容来自本次关键词真检索；链接收进底部「查看全文」按钮，正文不写裸 URL',
          note: '实际出数来源：' + (((fetched && fetched.used) || []).join('、') || sources.join('、')),
        }),
      }
    }

    // 未填关键词：保持原来的「今日热点要闻」能力，行为零回归。
    const nw = await daily.newsOf(n)
    if (!nw.ok) return { ok: false, type: type, error: '新闻获取失败：' + nw.err }
    const picked = nw.items.slice(0, n)
    const text = '📰 **今日要闻**\n\n' + picked.map(function (t, i) { return (i + 1) + '. ' + t }).join('\n') + (intro ? ('\n\n' + intro) : '')
    return {
      ok: true, type: type, text: text,
      preview: mkPreview('news', { title: '📰 今日要闻', badge: '真实要闻', sub: '共 ' + picked.length + ' 条', list: picked.map(String), body: text })
    }
  }

  if (type === 'wechatMp') {
    // 公众号文章源：feedUrl（RSS）可直接抓；否则需要 fakeId + 自建服务（不在此处猜）
    const feedUrl = String(src.feedUrl || '').trim()
    if (!feedUrl) {
      return { ok: false, type: type, error: '公众号内容源需要填写 RSS 地址（微信无公开文章接口，未配置就抓不到）' }
    }
    const r = await feeds.rssFeedItems(feedUrl, Math.min(10, Math.max(1, Number(src.count) || 5)))
    if (!r.items.length) return { ok: false, type: type, error: '抓取失败：' + (r.reason || '源未返回条目') }
    const kws = Array.isArray(src.keywords) ? src.keywords.map(String).filter(Boolean) : []
    let items = r.items
    if (kws.length) {
      items = items.filter(function (x) {
        return kws.some(function (k) { return String(x.title || '').toLowerCase().indexOf(String(k).toLowerCase()) >= 0 })
      })
      if (!items.length) return { ok: false, type: type, error: '已取回 ' + r.items.length + ' 篇文章，但标题都不含关键词「' + kws.join('、') + '」' }
    }
    const picked = items.slice(0, Math.min(10, Number(src.count) || 5))
    const text = '📢 **公众号更新**\n\n' + picked.map(function (x, i) {
      return (i + 1) + '. [' + String(x.title || '').slice(0, 60) + '](' + String(x.url || '') + ')'
    }).join('\n') + (intro ? ('\n\n' + intro) : '')
    return {
      ok: true, type: type, text: text,
      preview: mkPreview('wechatMp', { title: '📢 公众号更新', badge: '聚合源真实条目', sub: '共 ' + picked.length + ' 篇', list: picked.map(function (x) { return String(x.title || '') }), body: text })
    }
  }

  if (type === 'direct') {
    const url = String(src.url || '').trim()
    if (!url) return { ok: false, type: type, error: '缺少链接（指定媒体需要 URL）' }
    const kind = String(src.kind || 'link')
    const title = src.title ? String(src.title).slice(0, 60) : '分享'
    const text = '📎 **' + title + '**\n' + url + (intro ? ('\n\n' + intro) : '')
    return {
      ok: true, type: type, text: text, media: { kind: kind, url: url },
      preview: mkPreview('direct', {
        title: '📎 ' + title, badge: '指定媒体 · ' + kind, body: text,
        thumbs: kind === 'image' ? [url] : [],
        media: '📎 到点按 Markdown 图文卡片发出：标题 + 时间行，链接收进底部按钮；填的是图片直链时会作为封面。卡片发不出去才退成纯文本。',
        note: '缩略图（若为图片直链）来自你填的地址，不另做解析'
      })
    }
  }

  if (type === 'song') {
    // 🎵 音乐推送（按关键词选曲，名字随内容变，绝不是写死的「早餐音乐」）—— 对齐小程序云端 2026-10-21 定稿：不发音频文件，发「封面卡片 + 播放按钮」。
    // 🚨 根因备忘：web-music-api 的 search 只给 name/artist/songId/cover/duration，**不给播放直链**；
    //    旧版把「one.url 非空」当成功判据 ⇒ 只要选了这个源就 100% 构建失败，手动 / 定时都发不出去。
    // 现在的四态：
    //   ① 真曲目 + QQ音乐命中 songmid ⇒ 带「▶ 播放音乐」按钮的封面卡片（点开即播）；
    //   ② 真曲目但没命中 songmid ⇒ 无按钮卡片 + 诚实说明，绝不用搜索页凑死链；
    //   ③ 音源只回演示数据 / 全挂 ⇒ 按「关键词当歌名」发纯文本卡，仍可发送，但不编造曲目 / 歌手 / 封面；
    //   ④ 关键词和 mid 都没填 ⇒ 如实失败（不能凭空造一首歌）。
    const kw = String(src.keyword || '').trim()
    const mediaMod = require('./media')
    let hit = null
    let degraded = ''
    if (kw) {
      let r = null
      try { r = await mediaMod.searchExternal('audio', kw, 1) } catch (_) { r = null }
      if (r && !r.mock && Array.isArray(r.list)) {
        hit = r.list.filter(function (x) {
          return x && String(x.title || '').trim() && !/example\.invalid/i.test(String(x.url || ''))
        })[0] || null
      }
      if (!hit) degraded = (r && r.mock) ? '本次音源只返回演示数据，已拒绝采用' : '本次音源未匹配到曲目'
    }
    let name = hit ? String(hit.title || '').trim() : kw
    let singer = hit ? String(hit.artist || hit.singer || '').trim() : ''
    let playUrl = ''
    const pool = String(src.pool || 'hot')
    const songs = Array.isArray(src.songs) ? src.songs.filter(function (s) { return s && s.mid }) : []

    // 只填 mid 的备用路径：桌面端 mid→直链接口仍未接通，恒空就如实失败，不降级成假消息。
    if (!name && songs.length) {
      const pickOne = songs[0]
      try {
        const r = await qq.getMusicUrl(pickOne.mid)
        playUrl = (r && r.ok && r.configured !== false && r.data && (r.data.url || r.data.playUrl)) || ''
      } catch (_) { playUrl = '' }
      if (!playUrl) {
        return { ok: false, type: type, error: '取不到歌曲直链（桌面端 QQ 音乐接口未接通 / MOCK 不算成功），只填 mid 无法构造音乐推送；请改填歌名关键词' }
      }
      name = String(pickOne.name || pickOne.mid)
      singer = String(pickOne.singer || '')
      degraded = '按手动 mid 解析直链'
    }
    if (!name) {
      return { ok: false, type: type, error: '音乐推送需要填「歌名关键词」或歌曲 mid（' + (pool === 'search' ? '按关键词搜索' : '手动歌单') + '）；当前没有可发送的歌曲' }
    }

    // 播放入口只认 QQ音乐按「歌名 + 歌手」真命中的 songmid；失败 / 超时静默返回空串。
    if (!playUrl) {
      try { playUrl = String(await mediaMod.resolveQQMusicUrl(name, singer, 2500) || '') } catch (_) { playUrl = '' }
    }
    const hasTrack = !!hit || (!!playUrl && !!degraded && degraded.indexOf('手动 mid') >= 0)
    const head = '🎵 ' + songLabel(src, null)
    const songTitle = '《' + name + '》' + (singer ? ' - ' + singer : '')
    const lines = [head + '：' + songTitle]
    if (intro) lines.push('💌 ' + intro)
    if (!playUrl) {
      lines.push(hasTrack ? '（这首没匹配到 QQ音乐版本，可换一首或稍后再试）'
        : '（本次未取到真实曲目，按你填的关键词发出，没有播放按钮）')
    }
    // 🚨 正文刻意不写裸链：裸链在群里只是一行蓝字，链接统一收进卡片按钮。
    const text = lines.join('\n')
    // 🚨 封面最后一道闸（2026-12-13 修「手机端卡片图片一直加载失败」）：
    //    音乐源检索那条链路已做可用性预检，但这里再确认一次 ——
    //    封面必须是 Content-Type 为 image/* 的真图，否则手机端按 URL 下载后判不出类型，
    //    直接显示「加载失败」（实测咪咕封面是 application/octet-stream 且 URL 无扩展名）。
    //    探不通就**出无封面卡**（内容照发），绝不发一张必然加载失败的图。
    //    ⚠️ 必须算在 note 之前 —— note 要把「封面被剔除」的原因如实带出去。
    let coverOk = false
    let coverUrl = hit ? String(hit.cover || hit.thumb || '').trim() : ''
    if (coverUrl) {
      try {
        const probe = await mediaMod._probeImage(coverUrl, 5000)
        coverOk = !!(probe && probe.ok)
        if (coverOk && probe.url) coverUrl = String(probe.url)
      } catch (_) { coverOk = false }
      if (!coverOk) {
        degraded = (degraded ? degraded + '；' : '') + '本次封面在手机端加载不了（Content-Type 不是图片 / 已失效），已改为不出封面的卡片'
        coverUrl = ''
      }
    }
    const badge = playUrl ? '真实曲目 · 可播放' : (hasTrack ? '真实曲目 · 无播放入口' : '未匹配到曲目')
    const note = hasTrack
      ? ('曲目来自本次真实音源检索' + (playUrl ? '；播放按钮来自 QQ音乐按歌名命中的 songmid' : '；未命中 QQ音乐版本，不挂播放按钮（绝不给死链）') + (degraded ? '；' + degraded : ''))
      : ('音源未匹配到曲目，标题按你填的关键词发出；' + degraded + '，不编造歌手 / 封面 / 曲目')
    return {
      ok: true, type: type, text: text, media: { kind: 'music', url: playUrl },
      preview: mkPreview('song', {
        title: head, badge: badge,
        sub: [singer, hit ? (hit.source || '') : ''].filter(Boolean).join(' · '),
        dur: hit ? _durText(hit) : '', overlay: '🎵',
        thumbs: coverOk ? [coverUrl] : [],
        list: [songTitle], body: text,
        media: '📎 到点按 Markdown 图文卡片发出「歌名 · 歌手 + 封面 + 时间行」' +
          (playUrl ? '，播放链接收进底部按钮（QQ音乐点开即播）' : '；本次没有播放入口，卡片不挂按钮') +
          (coverOk ? '' : '；本次封面探不通，出无封面卡（内容照发）') +
          '；不发语音条 / 下载卡片，卡片发不出去才退成纯文本。',
        note: note
      })
    }
  }

  if (type === 'webSearch') {
    // 🔍 网上搜索：旧版写死 image，用户选「视频 / 音频」时构建出来的仍是图片 ⇒
    //    预览与到点发送都会「点视频却发图」。现在按 src.mediaType 真检索对应类型，
    //    并且只认 r.mock=false 的真实结果（演示数据一律拒绝，不拿假结果糊弄）。
    const kw = String(src.keyword || '').trim()
    if (!kw) return { ok: false, type: type, error: '「网上搜索」需要填写关键词' }
    const rawKind = String(src.mediaType || 'image').toLowerCase()
    const kind = ['image', 'video', 'audio'].indexOf(rawKind) >= 0 ? rawKind : 'image'
    const label = kind === 'image' ? '图片' : (kind === 'video' ? '视频' : '音频')
    const ico = kind === 'image' ? '🖼' : (kind === 'video' ? '🎬' : '🎵')
    const n = kind === 'image' ? Math.min(3, Math.max(1, Number(src.count) || 1)) : 1
    let r = null
    try { r = await require('./media').searchExternal(kind, kw, 1) } catch (_) { r = null }
    const picks = (r && !r.mock && Array.isArray(r.list))
      ? r.list.filter(function (x) { return x && (x.url || x.pageUrl) }).slice(0, n) : []
    if (!picks.length) {
      return {
        ok: false, type: type,
        error: '「网上搜索 · ' + label + '」未取到真实结果（无外网 / 外部源不可达 / 该类型暂无结果），为避免把演示数据当真结果发出，已拒绝构建。请改用「指定媒体」填直链。'
      }
    }
    const lines = picks.map(function (x, i) {
      return (kind === 'image' ? (i + 1) + '. ' : '') + String(x.title || kw) + '\n' + String(x.url || x.pageUrl || '')
    })
    const text = '🔍 **网上搜索 · ' + ico + ' ' + label + '「' + kw + '」**\n' + lines.join('\n') + (intro ? ('\n\n' + intro) : '')
    const first = picks[0]
    const sub = [String(first.author || first.artist || first.singer || first.up || ''), (r.sources || []).join('/')].filter(Boolean).join(' · ')
    return {
      ok: true, type: type, text: text, media: { kind: kind, url: String(first.url || first.pageUrl || '') },
      preview: mkPreview('webSearch', {
        title: '🔍 ' + ico + ' ' + label + '「' + kw + '」', badge: '真实搜索 · ' + label + (picks.length > 1 ? ' ×' + picks.length : ''),
        sub: sub, dur: _durText(first), overlay: kind === 'video' ? '▶' : (kind === 'audio' ? '🎵' : ''),
        thumbs: picks.map(function (x) { return x.thumb || x.cover || (kind === 'image' ? x.url : '') }),
        list: picks.map(function (x) { return String(x.title || kw) }),
        body: text,
        media: '📎 到点按 Markdown 图文卡片发出，链接收进底部按钮；缩略图来自搜索结果，不是另发一条富媒体消息。卡片发不出去才退成纯文本。',
        note: '真实结果来自 ' + ((r.sources || []).join('/') || '外部搜索源')
      })
    }
  }

  return { ok: false, type: type, error: '不支持的内容源类型：' + type }
}

// ══════════════════════════════════════════════════════════════════════════
// 执行器（手动 task/run 与到点 scanDue 共用，杜绝「手动能发、到点不发」）
// ══════════════════════════════════════════════════════════════════════════
// 铁律回顾：
//   · 内容必须先经 buildTaskContent 构建（预览与执行同一条路径）；
//     以前 task/run 只发 row.content，导致「内容源=早报/新闻」的任务手动执行时发出去的是一段空文本。
//   · 三级判定（ok + configured + message_id）才算成功；MOCK 一律判失败。
//   · 频道目标以前被完全忽略（配了却不发）——这里补上，并如实记结果。
async function executeTask(coll, row, opts) {
  const o = opts || {}
  const trigger = o.trigger === 'cron' ? 'cron' : 'manual'
  const t0 = Date.now()
  const scopeKey = { id: row.id, botAppId: String(row.botAppId || '') }

  const source = (row.source && typeof row.source === 'object') ? row.source : { type: 'text', content: row.content || '' }
  const built = await buildTaskContent(coll, source, { botAppId: row.botAppId, ownerUserId: row.ownerUserId })
  if (!built.ok) {
    const err = String(built.error || '内容构建失败')
    await coll('task_logs').insertOne({
      id: newId('tlog'), ownerUserId: row.ownerUserId || '', botAppId: row.botAppId || '',
      taskId: row.id, taskName: row.name || '', trigger: trigger,
      targetGroups: [], targetC2C: [], results: [],
      successCount: 0, failCount: 0, durationMs: Date.now() - t0,
      error: err.slice(0, 200), _createTime: new Date(),
    })
    await coll('scheduled_tasks').updateOne(scopeKey, {
      $set: {
        runCount: (Number(row.runCount) || 0) + 1,
        failCount: (Number(row.failCount) || 0) + 1,
        lastRunAt: new Date(),
        // 定时侧的计划键由 scanDue 统一管（成功才占键，失败留重试窗口）；
        // 这里写 'cron:<t0>' 会把「失败后仍可补发」的判据直接抹掉。
        ...(trigger === 'manual' ? { lastRunKey: 'manual:' + t0 } : {}),
        lastError: err.slice(0, 200),
      },
    })
    return { ok: false, reason: err, ran: false, sent: 0, successCount: 0, failCount: 0, durationMs: Date.now() - t0, results: [] }
  }

  const content = String(built.text || '').trim()
  if (!content) {
    return { ok: false, reason: '构建出的正文为空', ran: false, sent: 0, successCount: 0, failCount: 0, durationMs: Date.now() - t0, results: [] }
  }

  // ──「全部群聊 / 全部私聊」：数组里含哨兵 __all__ 时，执行时动态展开真实名单（非快照）──
  // 展开失败或空名单 ⇒ 返回空 targets，由下方「全部目标发送失败」如实报错，不把无目标记成成功。
  const groupsRaw = (row.targetGroups || []).map(String)
  const c2cRaw = (row.targetC2C || []).map(String)
  const groupsAll = groupsRaw.indexOf(allTargets.ALL_KEY) >= 0
  const c2cAll = c2cRaw.indexOf(allTargets.ALL_KEY) >= 0
  let groups = groupsRaw.filter(function (x) { return x && !allTargets.isAll(x) }).slice(0, MAX_TARGETS_PER_RUN)
  let c2c = c2cRaw.filter(function (x) { return x && !allTargets.isAll(x) }).slice(0, MAX_TARGETS_PER_RUN)
  if (groupsAll) {
    try {
      const all = await allTargets.expandTargets(coll, row.botAppId, 'group')
      groups = groups.concat(all.map(function (t) { return t.id })).slice(0, MAX_ALL_TARGETS)
    } catch (e) { /* 展开失败：groups 保持显式部分，缺目标由发送阶段如实报 */ }
  }
  if (c2cAll) {
    try {
      const all = await allTargets.expandTargets(coll, row.botAppId, 'c2c')
      c2c = c2c.concat(all.map(function (t) { return t.id })).slice(0, MAX_ALL_TARGETS)
    } catch (e) { /* 同上 */ }
  }
  const channels = (row.targetChannels || []).slice(0, MAX_TARGETS_PER_RUN)
  const targets = []
  for (const gid of groups) targets.push({ type: 'group', id: gid })
  for (const uid of c2c) targets.push({ type: 'c2c', id: uid })
  for (const cid of channels) targets.push({ type: 'channel', id: cid })

  // 🚨 定时侧没有 /api 的 AsyncLocalStorage 上下文：不重绑就必然走 MOCK（08:00:05 失败根因）。
  //    只按本任务自己的 botAppId 查库，查不到凭据直接判失败，绝不发一条假消息。
  const gate = await botCred.resolve(coll, String(row.botAppId || '').trim())
  const failedRow = function (reason) {
    return targets.map(function (t) {
      return { type: t.type, id: t.id, ok: false, configured: false, reason: String(reason || '发送未执行') }
    })
  }
  let results = []
  if (!gate.ok) {
    results = failedRow(gate.err)
  } else {
    // 卡片优先、三级降级（带封面 → 去封面 → 纯文本）。预览与执行共用 built.card，
    // 绝不另写一套排版；没有可点链接时不挂按钮，卡片为空时自动退回原来的纯文本发送。
    const card = (built.card && built.card.markdown) ? built.card : null
    const tries = []
    if (card) {
      tries.push({
        mode: 'card', payload: { markdown: card.markdown, keyboard: card.keyboard, content: '' },
        c2c: card.c2cMarkdown,
      })
      if (card.fallbackMarkdown) {
        tries.push({
          mode: 'no-cover', payload: { markdown: card.fallbackMarkdown, keyboard: card.keyboard, content: '' },
          c2c: card.c2cFallbackMarkdown,
        })
      }
    }
    tries.push({ mode: 'text', payload: content, c2c: content })
    const sendOnce = async function (t, tr) {
      if (t.type === 'group') return await qq.sendGroupMessage(t.id, tr.payload)
      if (t.type === 'channel') return await qq.sendChannelMessage(t.id, tr.payload)
      // 单聊接口不认 keyboard：链接改走 markdown 超链接；纯文本兜底必须显式传 'text'，
      // 传数字 0 会被 qqClient 当成非文本并把 content 清空。
      return await qq.sendC2cMessage(t.id, tr.c2c, tr.mode === 'text' ? 'text' : 'markdown')
    }
    const wrapped = await botCred.run(gate, async function () {
      const rs = []
      for (const t of targets) {
        let r = null, mode = 'text', winnerTr = null
        const errs = []
        for (const tr of tries) {
          let one = null
          try { one = await sendOnce(t, tr) } catch (e) { one = { ok: false, error: String((e && e.message) || e) } }
          mode = tr.mode
          // MOCK / 缺凭据：当场停，绝不继续降级，更不把演示 message_id 记成已发送。
          if (one && one.configured === false) { r = one; break }
          const emsg = String((one && (one.error || one.message || one.note)) || '')
          // 请求超时时消息可能已被平台收下：不降级重发，否则一次触发会连发 2~3 条。
          if (!ok3(one) && /timeout|超时|aborted|ETIMEDOUT|ECONNRESET/i.test(emsg)) {
            r = one; errs.push('请求超时未确认，未降级重发（防刷屏）'); break
          }
          if (ok3(one)) { r = one; winnerTr = tr; break }
          errs.push(tr.mode + '：' + (emsg || '未返回 message_id'))
          r = one
        }
        // 🚨 发送成功必须同步留档到本地库：桌面「消息」页唯一数据源就是
        //    group_messages / c2c_history（官方无历史拉取接口）。只发不写的结果就是
        //    QQ 群里躺着一张音乐/早报卡片、桌面会话里一条都没有（用户截图根因）。
        //    正文/键盘取「真正下发的那一份」，与 QQ 端同一条同一种样子；channel 另走频道存储。
        //    失败 / MOCK / 超时未确认一律不写，绝不造出一条「发出去了其实没发」的假消息。
        if (ok3(r) && winnerTr && t.type !== 'channel') {
          try {
            const pr = require('../pushRecord')
            const pay = winnerTr.payload
            const body = t.type === 'group'
              ? (typeof pay === 'string' ? pay : String((pay && (pay.markdown || pay.content)) || ''))
              : String(winnerTr.c2c || '')
            const d = (r && r.data) || {}
            await pr.recordPushOut({
              coll, botAppId: row.botAppId, ownerUserId: row.ownerUserId,
              targetType: t.type === 'group' ? 'group' : 'c2c', targetId: t.id,
              body, keyboard: t.type === 'group' ? ((pay && pay.keyboard) || null) : null,
              mode: winnerTr.mode, msgId: String(d.message_id || d.messageId || ''),
              url: String((built.card && built.card.url) || ''),
            })
          } catch (e) { /* 留档失败不影响「已经真发出去」这个事实 */ }
        }
        rs.push({
          type: t.type, id: t.id, ok: ok3(r), configured: !!(r && r.configured), mode: mode,
          reason: ok3(r) ? '' : (errs.length ? errs.join('；') : ((r && (r.error || r.note)) || '发送未成功')),
        })
      }
      return rs
    })
    results = wrapped.ok ? (wrapped.value || []) : failedRow(wrapped.err)
  }

  const successCount = results.filter(function (r) { return r.ok }).length
  const failCount = results.length - successCount
  const configured = results.some(function (r) { return r.configured })
  const firstErr = (results.filter(function (r) { return !r.ok })[0] || {}).reason || ''
  const durationMs = Date.now() - t0

  await coll('task_logs').insertOne({
    id: newId('tlog'), ownerUserId: row.ownerUserId || '', botAppId: row.botAppId || '',
    taskId: row.id, taskName: row.name || '', trigger: trigger,
    targetGroups: groups, targetC2C: c2c, targetChannels: channels,
    results: results, successCount: successCount, failCount: failCount,
    durationMs: durationMs, _createTime: new Date(),
  })

  await coll('scheduled_tasks').updateOne(scopeKey, {
    $set: {
      runCount: (Number(row.runCount) || 0) + 1,
      successCount: (Number(row.successCount) || 0) + successCount,
      failCount: (Number(row.failCount) || 0) + failCount,
      lastRunAt: new Date(),
      // 定时侧的计划键由 scanDue 统一管（成功才占键，失败留重试窗口）
      ...(trigger === 'manual' ? { lastRunKey: 'manual:' + t0 } : {}),
      lastError: successCount ? '' : String(firstErr || 'QQ 未配置凭据（MOCK 模式），未真正下发').slice(0, 200),
    },
  })

  if (!configured) {
    return {
      ok: false, ran: false, sent: 0, successCount: successCount, failCount: failCount,
      durationMs: durationMs, results: results,
      reason: firstErr || '机器人未配置 QQ 凭据，本次未真实发送（已记入执行日志）',
    }
  }
  if (successCount === 0) {
    const first = results[0] || {}
    return {
      ok: false, ran: true, sent: 0, successCount: 0, failCount: failCount,
      durationMs: durationMs, results: results,
      reason: '全部目标发送失败：' + String(first.reason || '未知原因'),
    }
  }
  return {
    ok: true, ran: true, sent: successCount, successCount: successCount, failCount: failCount,
    durationMs: durationMs, results: results,
  }
}

// QQ 发送三级判定（MOCK 不算成功）
function ok3(r) {
  const d = r && r.data
  // 群 / 子频道回 message_id；单聊 qqClient 回 messageId（驼峰），两种都要认，
  // 否则 c2c 目标明明发出去了也会被记成失败。
  // 单聊成功常为 HTTP 204 No Content（官方无 message_id）：noContent=true 即已送达，
  // 绝不因缺 id 判失败（否则三级降级每级都真发一遍，用户一次收到 2~3 条重复推送）。
  const mid = d && (d.message_id || d.messageId)
  const noContent = !!(d && d.noContent)
  return !!(r && r.ok && r.configured !== false && (mid || noContent))
}

// ══════════════════════════════════════════════════════════════════════════
// 定时侧执行器（供 scheduler.js 调用）
//
// 到点判定三件套（沿用工程铁律）：
//   ① 到点即发（计划时刻已过且迟到 ≤ 容差，不是「必须等于当前分钟」）
//   ② 迟到 ≤30 分钟补发（电脑休眠 / 进程重启导致的错过，既不做无脑补发，也不能一错全丢）
//   ③ 超过容差 ⇒ 记 missed，不补发（否则一开机就把昨天的一堆任务全轰出去）
// 去重键 =「计划日期 + 计划时刻」，不是「当前分钟」。
// ④ 失败不立刻占住计划键：同一计划时刻最多 3 次尝试、间隔 ≥5 分钟。
//    旧版失败也照样占键（写 planKey）⇒ 08:00 一次 MOCK 失败后，
//    即便 08:05 凭据已配好也不会再发，用户看到的就是「设置的时间没推送」。
// ══════════════════════════════════════════════════════════════════════════
const LATE_GRACE_MS = 30 * 60 * 1000
const CRON_RETRY_MAX = 3
const CRON_RETRY_GAP_MS = 5 * 60 * 1000

async function scanDue(coll, opts) {
  const o = opts || {}
  const nowMs = Number(o.now) || Date.now()
  const cronP = require('../cron-match')
  const bj = cronP.bjPartsOf(nowMs)
  const p2 = function (n) { return String(n).padStart(2, '0') }
  const todayKey = bj.year + '-' + p2(bj.month) + '-' + p2(bj.dom)
  const dow1to7 = bj.dow === 0 ? 7 : bj.dow // 记录里 1~7 表示周一~周日
  const dryRun = !!o.dryRun

  const w = { enabled: { $ne: false } }
  if (o.botAppId) w.botAppId = String(o.botAppId)
  const rows = await coll('scheduled_tasks').find(w).toArray()
  const out = { scanned: rows.length, due: 0, ran: 0, sent: 0, failed: 0, missed: 0, skipped: 0, details: [] }

  for (const row of rows) {
    const hour = Number(row.hour)
    const minute = Number(row.minute)
    if (!isFinite(hour) || !isFinite(minute)) { out.skipped++; continue }
    // 历史记录里周日写成 0，这里归一成 7（见 normWeekdays），否则「只选周日」永远等不到
    const wd = normWeekdays(row.weekdays)
    if (wd.length && wd.indexOf(dow1to7) < 0) { out.skipped++; continue }

    // 计划时刻（今天）= 北京时间 hour:minute 转成毫秒
    const planMs = Date.UTC(bj.year, bj.month - 1, bj.dom, hour, minute) - 8 * 3600 * 1000
    const delay = nowMs - planMs
    if (delay < 0) { out.skipped++; continue }                 // 还没到
    if (delay > LATE_GRACE_MS) {
      // 超容差：只记一次 missed（同一计划时刻只记一次，否则每分钟都会记）
      const missedKey = 'missed:' + todayKey + ' ' + p2(hour) + ':' + p2(minute)
      if (String(row.lastRunKey || '') !== missedKey) {
        out.missed++
        out.details.push({ id: row.id, missed: true, plan: p2(hour) + ':' + p2(minute) })
        if (!dryRun) {
          await coll('scheduled_tasks').updateOne({ id: row.id, botAppId: String(row.botAppId || '') }, { $set: { lastRunKey: missedKey } })
        }
      } else { out.skipped++ }
      continue
    }

    const planKey = 'cron:' + todayKey + ' ' + p2(hour) + ':' + p2(minute)
    if (String(row.lastRunKey || '') === planKey) { out.skipped++; continue }

    // 失败重试窗口：只在同一个计划时刻内累计次数，换一天/改时刻自动清零
    const sameTry = String(row.cronTryKey || '') === planKey
    const tries = sameTry ? (Number(row.cronTries) || 0) : 0
    if (tries >= CRON_RETRY_MAX) { out.skipped++; continue }
    const lastTryAt = sameTry ? new Date(row.lastTryAt || 0).getTime() : 0
    if (tries > 0 && nowMs - lastTryAt < CRON_RETRY_GAP_MS) { out.skipped++; continue }

    out.due++
    if (dryRun) { out.details.push({ id: row.id, dry: true, plan: p2(hour) + ':' + p2(minute) }); continue }

    const r = await executeTask(coll, row, { trigger: 'cron' })
    const nextTries = tries + 1
    const patch = { lastError: r.ok ? '' : String(r.reason || '执行失败').slice(0, 200) }
    if (r.ok) {
      // 真发成功才占住计划键；同时清掉重试计数
      patch.lastRunKey = planKey
      patch.cronTryKey = ''
      patch.cronTries = 0
      patch.lastTryAt = new Date(0)
    } else if (nextTries >= CRON_RETRY_MAX) {
      // 三次都失败 ⇒ 放弃本计划时刻，避免每分钟外呼打爆接口
      patch.lastRunKey = planKey
      patch.cronTryKey = planKey
      patch.cronTries = nextTries
      patch.lastTryAt = new Date(nowMs)
    } else {
      patch.cronTryKey = planKey
      patch.cronTries = nextTries
      patch.lastTryAt = new Date(nowMs)
    }
    await coll('scheduled_tasks').updateOne({ id: row.id, botAppId: String(row.botAppId || '') }, { $set: patch })
    if (r.ok) { out.ran++; out.sent += r.sent }
    else { out.failed++; out.details.push({ id: row.id, ok: false, reason: r.reason }) }
  }
  return out
}

module.exports = { regAll, executeTask, scanDue, buildTaskContent }
