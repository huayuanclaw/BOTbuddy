/**
 * QQ 端「定时推送」自助配置向导（2026-11-18）
 *
 * 背景：主人要求「定时任务也能在 QQ 端设置，私聊 / QQ 群都能配，能自主选模块、
 * 设置推送时间、选内容源，订阅方式参考订阅中心」。桌面截图是「定时内容推送」
 * 配置页（内容源 4 种 + 29 模块 + 版式/城市 + 时间 + 目标 + 预览）。
 *
 * 本模块把那套配置搬成 QQ 的**分步向导卡片**：
 *   `定时推送` → 主面板（本会话任务列表 + 新建）
 *   `定时新建` → 选内容源（每日早报 / 多媒体推送 / 新闻速递 / 自定义文本）
 *   `定时源 <key>` → 写草稿.source；早报进入选模块，其它源进入设时间
 *   `定时模块 <key>` / `定时全选` / `定时清空` → 勾选 29 模块（按分类分页）
 *   `定时模块页 <n>` → 模块分页；`定时城市 <名>` / `定时版式 <key>` / `定时内容 <文本>`
 *   `定时关键词 <文本>` → news / webSearch 的检索词（草稿 source.keyword）
 *   `定时条数 <n>` → source.count（news 1-10，webSearch 图片 1-3）
 *   `定时类型 <图片|视频|音频>` → source.mediaType（webSearch）
 *   `定时来源 <sina_news,baidu_news|新浪,百度>` → source.sources（news 抓取渠道）
 *   `定时下一步` → 参数配好后进设时间卡
 *   `定时时间 HH:MM` → 写 hour/minute；`定时每天` / `定时周 1,3,5` → 重复日
 *   `定时保存` → 调 task/bot_create 落库（写 scheduled_tasks，与软件端同源）
 *   `定时管理` / `定时启停 N` / `定时删除 N` → 管理本会话任务
 *
 * 关键设计（与 qqSubscribe 完全同口径）：
 *   - 不直接读写数据库，一律走 actions.dispatch('task/bot_*')（bot_* 用 botAppId
 *     反推 owner 绕开 guard，判权只有 botAppId 一个键，拒绝调用方自报 ownerUserId）；
 *   - 目标从事件现场推导：群里=本群 groupId，私聊=发起会话的 openid，绝不跨目标；
 *   - 草稿存 task_drafts（botAppId + draftKey 隔离），QQ 向导有状态、软件端不感知；
 *   - 到点执行由 scheduler.scanDue 统一捡起，走与软件端完全相同的 buildTaskContent。
 *
 * 铁律：口令整串匹配绝不误伤自然语言；读不到 / 写失败如实报错，绝不编造任务或内容。
 */

const PAGE_MODULES = 6   // 每页 6 个模块（2 行×3）= 加上翻页/操作刚好 ≤5 行
const TASK_PER_PAGE = 3  // 管理列表每页 3 条

// 向导按钮真源（2026-11-18）：QQ 端这套按钮已全部进命令库（data/taskWizardSpec.js），
// 软件「菜单视图 / 完整列表」可编辑文案 / 排序 / 启停；运行时优先读 `task/bot_wizard`
// 回吐的覆盖值，读不到才回退本模块内的默认值 ⇒ 真正的双端同源。
const WIZ = require('./data/taskWizardSpec')

const SRC_LABEL = {
  dailyReport: '📰 每日早报', webSearch: '🎬 多媒体推送',
  news: '📰 新闻速递', text: '✏️ 自定义文本'
}

// 内容源可配参数（真源对齐 actions/tasks.js#bot_meta.paramMeta 与 actions/keyword.js）
const NEWS_SOURCES = [
  { key: 'sina_news', label: '新浪新闻' },
  { key: 'baidu_news', label: '百度新闻' },
  { key: 'weibo', label: '微博' },
  { key: 'zhihu', label: '知乎' }
]
const NEWS_DEFAULT_SOURCES = ['sina_news', 'baidu_news']
const MEDIA_TYPES = [
  { key: 'image', label: '图片', maxCount: 3 },
  { key: 'video', label: '视频', maxCount: 1 },
  { key: 'audio', label: '音频', maxCount: 1 }
]

// 来源别名归一：中文 / key 都收，整串锚定，不认未知渠道（fail-closed）
function normSourceKey(v) {
  const s = String(v || '').trim().toLowerCase()
  if (s === '新浪' || s === '新浪新闻' || s === 'sina_news') return 'sina_news'
  if (s === '百度' || s === '百度新闻' || s === 'baidu_news') return 'baidu_news'
  if (s === '微博' || s === 'weibo') return 'weibo'
  if (s === '知乎' || s === 'zhihu') return 'zhihu'
  return ''
}
// 媒体类型归一：中文 / key
function normMediaType(v) {
  const s = String(v || '').trim().toLowerCase()
  if (s === '图片' || s === 'image') return 'image'
  if (s === '视频' || s === 'video') return 'video'
  if (s === '音频' || s === 'audio') return 'audio'
  return ''
}

function whereOf(c) { return c && c.scene === 'c2c' ? '私聊' : '本群' }

// 当前会话的推送目标：群里=本群，私聊=发起会话的人自己。与 qqSubscribe.targetOf 同源。
function targetOf(ctx) {
  const c = ctx || {}
  const openid = String(c.openid || '').trim()
  if (c.scene === 'c2c') {
    return { targetGroups: [], targetC2C: openid ? [openid] : [], label: openid }
  }
  const gid = String(c.groupId || '').trim()
  if (!gid) return null
  return { targetGroups: [gid], targetC2C: [], label: gid }
}

// 草稿 key：群=group:<gid>，私聊=c2c:<openid>，保证不同目标互不串味
function draftKeyOf(ctx) {
  const c = ctx || {}
  if (c.scene === 'c2c') return 'c2c:' + String(c.openid || '').trim()
  return 'group:' + String(c.groupId || '').trim()
}

function blankDraft() {
  return {
    source: {
      type: 'dailyReport', modules: ['date', 'greeting', 'weather', 'quote'],
      template: 'simple', city: '北京',
      keyword: '', sources: [], count: 5, mediaType: 'image'
    },
    hour: 8, minute: 0, weekdays: [], name: '', content: '', step: 'source', modPage: 1
  }
}

/**
 * 整串口令。带参的排在通用词前；所有口令整串锚定，绝不前缀劫持自然语言。
 */
function intentOf(text) {
  const raw = String(text == null ? '' : text).trim()
  if (!raw) return null
  const t = raw.replace(/^\//, '').replace(/\s+/g, ' ').trim()

  if (/^(定时推送|定时任务|定时列表|定时)$/.test(t)) return { kind: 'menu' }
  if (/^(定时新建|新建定时|定时创建)$/.test(t)) return { kind: 'new' }
  if (/^(定时取消|取消定时|定时清空|清空定时)$/.test(t)) return { kind: 'cancel' }
  if (/^(定时管理|管理定时)(?:\s+(\d{1,3}))?$/.test(t)) {
    const m = t.match(/(\d{1,3})/)
    return { kind: 'manage', page: m ? parseInt(m[1], 10) : 1 }
  }
  const tg = t.match(/^定时启停\s+(\d{1,3})$/)
  if (tg) return { kind: 'toggle', no: parseInt(tg[1], 10) }
  const td = t.match(/^(?:定时删除|删除定时)\s+(\d{1,3})$/)
  if (td) return { kind: 'delete', no: parseInt(td[1], 10) }
  // 命令库里的 5 个步骤入口（软件「菜单视图」里点开的就是这几张卡）。
  // 它们既是软件里的可编辑按钮，也是 QQ 侧可直接发的口令，两条链同一个名字。
  if (/^定时选内容源$/.test(t)) return { kind: 'step', step: 'source' }
  if (/^定时选模块$/.test(t)) return { kind: 'step', step: 'modules' }
  if (/^定时配参数$/.test(t)) return { kind: 'step', step: 'params' }
  if (/^定时设时间$/.test(t)) return { kind: 'step', step: 'time' }
  if (/^定时任务管理$/.test(t)) return { kind: 'manage', page: 1 }
  if (/^定时保存$/.test(t)) return { kind: 'save' }
  if (/^定时全选$/.test(t)) return { kind: 'allModules', on: true }
  if (/^定时清空模块$/.test(t)) return { kind: 'allModules', on: false }

  const src = t.match(/^定时源\s+(dailyReport|webSearch|news|text|每日早报|多媒体|新闻速递|自定义文本)$/i)
  if (src) return { kind: 'source', value: normSource(src[1]) }
  const mod = t.match(/^定时模块\s+([\w]+)$/)
  if (mod) return { kind: 'module', value: mod[1] }
  const mp = t.match(/^定时模块页\s+(\d{1,3})$/)
  if (mp) return { kind: 'modPage', page: parseInt(mp[1], 10) }
  const city = t.match(/^定时城市\s+(\S{1,10})$/)
  if (city) return { kind: 'city', value: city[1] }
  const tpl = t.match(/^定时版式\s+(\S{1,20})$/)
  if (tpl) return { kind: 'template', value: tpl[1] }
  // 关键词：news/webSearch 共用（逗号/顿号/空格分隔多词），整串锚定
  const kw = t.match(/^定时关键词\s+([\s\S]{1,120})$/)
  if (kw) return { kind: 'keyword', value: String(kw[1]).trim() }
  // 条数：1-10；超范围给明确报错，不静默塞进草稿
  const cnt = t.match(/^定时条数\s+(\d{1,3})$/)
  if (cnt) {
    const n = parseInt(cnt[1], 10)
    if (n >= 1 && n <= 10) return { kind: 'count', value: n }
    return { kind: 'countInvalid' }
  }
  // 媒体类型（webSearch）：中文 / key
  const mt = t.match(/^定时类型\s+(图片|视频|音频|image|video|audio)$/i)
  if (mt) return { kind: 'mediaType', value: normMediaType(mt[1]) }
  // 新闻来源渠道（news）：逗号/顿号/空格分隔，至少一个已知渠道
  const sc = t.match(/^定时来源\s+([\s\S]{1,120})$/)
  if (sc) {
    const keys = sc[1].split(/[,，\s、]+/).map(normSourceKey).filter(Boolean)
    if (keys.length) return { kind: 'sources', value: Array.from(new Set(keys)) }
    return { kind: 'sourcesInvalid' }
  }
  if (/^定时来源默认$/.test(t)) return { kind: 'sources', value: NEWS_DEFAULT_SOURCES.slice() }
  if (/^定时下一步$/.test(t)) return { kind: 'next' }
  const content = t.match(/^定时内容\s+([\s\S]+)$/)
  if (content) return { kind: 'content', value: String(content[1]).trim() }
  // 时刻在识别阶段就卡住范围（0-23 / 0-59），非法格式整串不识别，
  // 绝不把 25:99 这种塞进草稿再在 create 层才报错——那会让向导显示一个注定保存不了的假配置。
  const time = t.match(/^定时时间\s+(\d{1,2})[:：](\d{1,2})$/)
  if (time) {
    const hh = parseInt(time[1], 10), mm = parseInt(time[2], 10)
    if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) return { kind: 'time', hour: hh, minute: mm }
    return { kind: 'timeInvalid' }
  }
  if (/^定时每天$/.test(t)) return { kind: 'weekdays', value: [] }
  const wd = t.match(/^定时周\s+([1-7,，]+)$/)
  if (wd) return { kind: 'weekdays', value: wd[1].split(/[,，]/).map(Number).filter(n => n >= 1 && n <= 7) }
  const nm = t.match(/^定时名称\s+(.{1,40})$/)
  if (nm) return { kind: 'name', value: String(nm[1]).trim() }
  return null
}

function normSource(v) {
  const s = String(v || '').toLowerCase()
  if (s === '每日早报' || s === 'dailyreport') return 'dailyReport'
  if (s === '多媒体' || s === 'websearch') return 'webSearch'
  if (s === '新闻速递' || s === 'news') return 'news'
  if (s === '自定义文本' || s === 'text') return 'text'
  return ''
}

// 简写按钮 → keyboard.toOfficial 统一补 id / permission / enter（QQ 客户端硬要求）
function navKeyboard() {
  return [
    [{ label: '🔄 重试', data: '定时推送' }],
    [{ label: '⬅️ 返回群聊助手', data: '菜单 群工具' }, { label: '🏠 主菜单', data: '帮助' }]
  ]
}

function timeText(d) {
  const p = function (n) { return String(n == null ? 0 : n).padStart(2, '0') }
  const wd = (d.weekdays || [])
  const names = ['一', '二', '三', '四', '五', '六', '日']
  const rep = (!wd.length || wd.length === 7) ? '每天'
    : '周' + wd.slice().sort(function (a, b) { return a - b }).map(function (n) { return names[n - 1] }).join('、')
  return rep + ' ' + p(d.hour) + ':' + p(d.minute)
}

function srcOf(d) { return String((d && d.source && d.source.type) || 'dailyReport') }

function countRangeOf(type, mediaType) {
  if (type === 'news') return { min: 1, max: 10, def: 5 }
  if (type === 'webSearch') {
    const mt = MEDIA_TYPES.filter(function (m) { return m.key === mediaType })[0] || MEDIA_TYPES[0]
    return { min: 1, max: mt.maxCount, def: mt.maxCount }
  }
  return null
}

function kwTextOf(src) {
  const k = String((src && src.keyword) || '').trim()
  return k || ''
}

function draftSummary(d) {
  const type = srcOf(d)
  const src = d.source || {}
  let line = '📰 内容源：' + (SRC_LABEL[type] || type)
  if (type === 'dailyReport') {
    const mods = src.modules || []
    line += '\n🧩 模块：已选 ' + mods.length + '/29 · ' + (mods.slice(0, 6).join('、') || '未选')
    line += '\n🎨 版式：' + (src.template || 'simple') + '　🌤 城市：' + (src.city || '北京')
  } else if (type === 'text') {
    line += '\n✏️ 正文：' + (String(d.content || '').slice(0, 40) || '（还没填，发「定时内容 <文本>」）')
  } else if (type === 'news') {
    line += '\n🔍 关键词：' + (kwTextOf(src).slice(0, 40) || '留空=今日要闻')
    const srcs = (src.sources || []).map(function (k) {
      const hit = NEWS_SOURCES.filter(function (s) { return s.key === k })[0]
      return hit ? hit.label : k
    })
    line += '\n🌐 来源：' + (srcs.join('、') || '默认（新浪/百度）')
    line += '\n🔢 条数：' + (Number(src.count) || 5)
  } else if (type === 'webSearch') {
    line += '\n🔍 关键词：' + (kwTextOf(src).slice(0, 40) || '（还没填，发「定时关键词 <词>」）')
    const mt = MEDIA_TYPES.filter(function (m) { return m.key === src.mediaType })[0] || MEDIA_TYPES[0]
    line += '\n🎬 类型：' + mt.label + '　🔢 条数：' + (Number(src.count) || mt.maxCount)
  }
  line += '\n⏰ 推送：' + timeText(d)
  line += '\n🏷 名称：' + (String(d.name || '').slice(0, 30) || '（未命名，发「定时名称 <名字>」）')
  return line
}

/**
 * 主入口。命中返回 { content, keyboard, source }，否则 null。
 * ctx: { botAppId, groupId, openid, scene:'group'|'c2c'|'channel', nick }
 */
async function resolve(db, text, ctx) {
  const it = intentOf(text)
  if (!it) return null
  if (!db || typeof db.collection !== 'function') return null
  const c = ctx || {}
  const botAppId = String(c.botAppId || '').trim()
  if (!botAppId) return null
  const target = targetOf(c)
  if (c.scene === 'channel') {
    return {
      content: '⏰ **定时推送**\n\n⚠️ 子频道定时推送请在软件端配置，QQ 端暂只支持 QQ 群与私聊。',
      keyboard: navKeyboard(), source: 'qq_task_push'
    }
  }
  if (!target) {
    return {
      content: '⏰ **定时推送**\n\n⚠️ 当前会话没有可识别的目标（群里=本群，私聊=你自己）。',
      keyboard: navKeyboard(), source: 'qq_task_push'
    }
  }

  const coll = function (n) { return db.collection(n) }
  const dk = draftKeyOf(c)
  const call = async function (action, payload) {
    try {
      return await require('./actions').dispatch(action, {
        user: { uid: '', botAppId: botAppId },
        payload: Object.assign({ botAppId: botAppId, draftKey: dk }, target, payload || {}),
        coll: coll
      })
    } catch (e) {
      return { ok: false, message: String((e && e.message) || e) }
    }
  }
  const errCard = function (title, r) {
    return {
      content: title + '\n\n⚠️ ' + String((r && r.message) || '操作失败'),
      keyboard: navKeyboard(), source: 'qq_task_push'
    }
  }
  const getDraft = async function () {
    const r = await call('task/bot_draft', { op: 'get' })
    const d = (r && r.ok && r.data && r.data.draft) || null
    return Object.assign(blankDraft(), d || {})
  }
  const setDraft = async function (d) { return await call('task/bot_draft', { op: 'set', draft: d }) }
  const metaGet = async function () {
    const r = await call('task/bot_meta', {})
    return (r && r.ok && r.data) || null
  }

  // ── 向导按钮：读软件端可编辑的那一份（失败静默回退真源默认值）──────────
  // 注意：一次 resolve 只取一次，避免同一条消息里连打 6 次库。
  let _uiPromise = null
  function wizardUi() {
    if (_uiPromise) return _uiPromise
    _uiPromise = (async function () {
      const fallback = WIZ.defaultButtons()
      const r = await call('task/bot_wizard', {})
      const st = (r && r.ok && r.data && r.data.steps) || null
      if (!st) return fallback
      const out = {}
      for (const k of Object.keys(fallback)) {
        out[k] = (Array.isArray(st[k]) && st[k].length) ? st[k] : fallback[k]
      }
      return out
    })()
    return _uiPromise
  }

  // 扁平按钮 → QQ 内联键盘行。分三桶：功能钮按 3 列铺开、动作钮（下一步/保存）
  // 单独一行、导航钮（返回/主菜单/翻页）压到底行；总行数硬性截到 5（QQ 上限）。
  const NAV_RE = /^(?:⬅️|➡️|🏠|◀|▶)/
  const ACT_RE = /^定时(?:下一步|保存)$/
  function isNavBtn(b) {
    const l = String((b && b.label) || '')
    return NAV_RE.test(l) || /返回|主菜单|上一页|下一页/.test(l)
  }
  function layoutKb(list, opt) {
    const o = opt || {}
    const arr = (Array.isArray(list) ? list : []).filter(function (b) { return b && b.data })
    const nav = arr.filter(isNavBtn)
    const act = arr.filter(function (b) { return !isNavBtn(b) && ACT_RE.test(String(b.data || '')) })
    const main = arr.filter(function (b) { return !isNavBtn(b) && !ACT_RE.test(String(b.data || '')) })
    const cols = Math.max(1, Math.min(3, o.cols || 3))
    const rows = []
    for (let i = 0; i < main.length; i += cols) rows.push(main.slice(i, i + cols))
    if (act.length) rows.push(act.slice(0, 3))
    if (nav.length) rows.push(nav.slice(0, 3))
    return rows.slice(0, 5)
  }

  function backKb(extra) {
    const rows = [
      [{ label: '💾 保存任务', data: '定时保存' }, { label: '🔄 重选源', data: '定时新建' }],
      [{ label: '⬅️ 返回任务列表', data: '定时推送' }, { label: '🏠 主菜单', data: '帮助' }]
    ]
    if (extra && extra.length) rows.unshift(extra)
    return rows.slice(0, 5)
  }

  // ── 主面板：列出本会话任务 ──
  async function menu(tip) {
    const r = await call('task/bot_list', {})
    if (!r || !r.ok) return errCard('⏰ **定时推送**', r)
    const list = (r.data && r.data.list) || []
    const on = list.filter(function (x) { return x.enabled }).length
    const lines = []
    if (tip) { lines.push(tip); lines.push('') }
    lines.push('⏰ **定时推送** · ' + whereOf(c))
    lines.push('')
    if (!list.length) {
      lines.push('📭 当前' + whereOf(c) + '还没有定时任务。点「➕ 新建任务」开始配置。')
    } else {
      lines.push('共 **' + list.length + '** 条　✅ 启用 ' + on + ' · ⭕ 暂停 ' + (list.length - on))
      lines.push('')
      lines.push(list.slice(0, 6).map(function (x, i) {
        return (x.enabled ? '✅' : '⭕') + ' ' + (i + 1) + '. ' + x.timeText + ' · ' +
          (SRC_LABEL[x.sourceType] || x.sourceText || '任务') + ' · ' + String(x.name || '未命名').slice(0, 14)
      }).join('\n'))
      if (list.length > 6) lines.push('…… 点「🗂 管理任务」看全部')
    }
    lines.push('')
    lines.push('💡 新建后向导依次选 **内容源 → 模块 → 时间 → 保存**；到点由机器人自动推送到' + whereOf(c) + '。')
    // 键盘 = 命令库里「定时任务」这条命令的 keyboard（软件里改文案 / 排序 / 启停都生效）
    const ui = await wizardUi()
    let rows = layoutKb(ui.root, { cols: 3 })
    if (!rows.length) {
      rows = [[{ label: '➕ 新建任务', data: '定时新建' },
        { label: '⬅️ 返回群聊助手', data: '菜单 群工具' }]]
    }
    return { content: lines.join('\n'), keyboard: rows, source: 'qq_task_push' }
  }

  // ── 选内容源 ──
  async function chooseSource(d) {
    await setDraft(d)
    // 4 个内容源按钮 = 命令库「定时选内容源」的 keyboard（软件里可改文案 / 排序 / 启停）
    const ui = await wizardUi()
    let rows = layoutKb(ui.source, { cols: 2 })
    if (!rows.length) rows = [[{ label: '⬅️ 返回任务列表', data: '定时推送' }]]
    return {
      content: '🆕 **新建定时任务 · 第 1 步 / 选内容源**\n\n' +
        '• 📰 **每日早报**：29 个模块自由勾选（日期/天气/一言/新闻…）\n' +
        '• 🎬 **多媒体推送**：按关键词搜图/视频/音乐\n' +
        '• 📰 **新闻速递**：关键词或今日要闻\n' +
        '• ✏️ **自定义文本**：自己写正文\n\n当前：' + (SRC_LABEL[srcOf(d)] || srcOf(d)),
      keyboard: rows, source: 'qq_task_push'
    }
  }

  // ── 模块选择（按分类分页，每页 6 个）──
  // 按钮清单（顺序 / 文案 / 启停）来自命令库「定时选模块」这条命令的 keyboard：
  // 软件里删掉或停用某个模块，QQ 这边就真的不出现；增回来也立即生效。
  async function modulePage(d, page, tip) {
    const meta = await metaGet()
    const modules = (meta && meta.modules) || []
    const cats = (meta && meta.categories) || ['基础', '人文', '资讯', '娱乐', '工具', '生活', '花卉']
    if (!modules.length) return errCard('⚠️ 模块清单暂不可用', { message: '读取 29 模块失败' })
    const ui = await wizardUi()
    const byKey = {}
    for (const m of modules) byKey[m.key] = m
    const modBtns = []
    for (const b of (ui.modules || [])) {
      const data = String((b && b.data) || '')
      const hit = data.match(/^定时模块\s+(\S+)$/)
      if (!hit) continue
      const m = byKey[hit[1]]
      if (!m) continue                                  // 库里残留的旧 key：不认，避免建出空模块
      modBtns.push({ key: hit[1], label: b.label || ((m.icon || '') + m.label), m: m })
    }
    if (!modBtns.length) {
      return errCard('⚠️ 模块按钮已全部停用', { message: '请到软件「命令库 → 群工具 → 定时任务 → 选模块」里启用' })
    }
    const totalPages = Math.max(1, Math.ceil(modBtns.length / PAGE_MODULES))
    const p = Math.min(Math.max(1, page || 1), totalPages)
    const slice = modBtns.slice((p - 1) * PAGE_MODULES, p * PAGE_MODULES)
    d.step = 'modules'
    d.modPage = p
    await setDraft(d)
    const chosen = ((d.source && d.source.modules) || []).slice()
    const lines = []
    if (tip) { lines.push(tip); lines.push('') }
    lines.push('🧩 **选模块**（第 ' + p + '/' + totalPages + ' 页 · 已选 ' + chosen.length + '/' + modBtns.length + '）')
    lines.push('')
    lines.push(slice.map(function (x) {
      return (chosen.indexOf(x.key) >= 0 ? '✅' : '⭕') + ' ' + x.label + '（`' + x.key + '`）'
    }).join('\n'))
    lines.push('')
    lines.push('点模块钮切换勾选；分类顺序：' + cats.join(' / '))
    const rows = []
    for (let i = 0; i < slice.length; i += 3) {
      rows.push(slice.slice(i, i + 3).map(function (x) {
        return {
          label: (chosen.indexOf(x.key) >= 0 ? '✅ ' : '⭕ ') + String(x.label).slice(0, 10),
          data: '定时模块 ' + x.key
        }
      }))
    }
    rows.push([
      { label: '◀ 上一页', data: '定时模块页 ' + (p > 1 ? p - 1 : totalPages) },
      { label: '下一页 ▶', data: '定时模块页 ' + (p < totalPages ? p + 1 : 1) }
    ])
    // 全选 / 清空 / 保存同样取自库（被停用就不显示）
    const extras = (ui.modules || []).filter(function (b) {
      return /^定时(全选|清空模块|保存)$/.test(String((b && b.data) || ''))
    }).slice(0, 3)
    if (extras.length) rows.push(extras)
    const navs = (ui.modules || []).filter(isNavBtn).slice(0, 2)
    if (navs.length) rows.push(navs)
    return { content: lines.join('\n'), keyboard: rows.slice(0, 5), source: 'qq_task_push' }
  }

  // ── 参数配置卡（news / webSearch 的第 2 步）──
  // 按钮真源 = 命令库「定时配参数」的 keyboard；按内容源只保留相关项：
  //   news     → 关键词 / 条数 / 来源渠道（去掉「媒体类型」）
  //   webSearch→ 关键词 / 条数 / 媒体类型（去掉「来源渠道」）
  async function paramCard(d, tip) {
    const type = srcOf(d)
    const src = d.source || {}
    const lines = []
    if (tip) { lines.push(tip); lines.push('') }
    lines.push('⚙️ **第 2 步 / 配置内容源参数**')
    lines.push('')
    lines.push(draftSummary(d))
    lines.push('')
    if (type === 'news') {
      lines.push('改关键词：`定时关键词 AI,航天`（逗号分隔，留空=今日要闻）')
      lines.push('改条数：`定时条数 5`（1-10）　改来源：`定时来源 新浪,百度` / `定时来源默认`')
    } else if (type === 'webSearch') {
      lines.push('改关键词：`定时关键词 治愈系猫咪`　改条数：`定时条数 3`（图片 1-3）')
      lines.push('媒体类型：`定时类型 图片|视频|音频`（视频/音频固定 1 条）')
    }
    const ui = await wizardUi()
    const deny = type === 'news' ? /^定时类型/ : (type === 'webSearch' ? /^定时来源/ : null)
    let list = (ui.params || []).slice()
    if (deny) list = list.filter(function (b) { return !deny.test(String((b && b.data) || '')) })
    let rows = layoutKb(list, { cols: 3 })
    if (!rows.length) rows = [[{ label: '⏭ 下一步·设时间', data: '定时下一步' }, { label: '💾 保存任务', data: '定时保存' }]]
    return { content: lines.join('\n'), keyboard: rows, source: 'qq_task_push' }
  }

  // ── 设时间 ──
  async function timeCard(d, tip) {
    const lines = []
    if (tip) { lines.push(tip); lines.push('') }
    lines.push('⏰ **第 3 步 / 设置推送时间**')
    lines.push('')
    lines.push(draftSummary(d))
    lines.push('')
    lines.push('发 `定时时间 08:00` 改时刻（24 小时制）；`定时每天` 或 `定时周 1,3,5` 改重复日。')
    const ui = await wizardUi()
    let rows = layoutKb(ui.time, { cols: 3 })
    if (!rows.length) {
      rows = [
        [{ label: '🌤 08:00', data: '定时时间 08:00' }, { label: '📅 每天', data: '定时每天' }],
        [{ label: '💾 保存任务', data: '定时保存' }],
        [{ label: '⬅️ 返回任务列表', data: '定时推送' }]
      ]
    }
    return { content: lines.join('\n'), keyboard: rows, source: 'qq_task_push' }
  }

  // ── 管理（分页启停/删除）──
  async function manage(page, tip) {
    const r = await call('task/bot_list', {})
    if (!r || !r.ok) return errCard('🗂 **管理定时任务**', r)
    const list = (r.data && r.data.list) || []
    if (!list.length) {
      return {
        content: '🗂 **管理定时任务**\n\n📭 当前' + whereOf(c) + '还没有定时任务。',
        keyboard: navKeyboard(), source: 'qq_task_push'
      }
    }
    const totalPages = Math.max(1, Math.ceil(list.length / TASK_PER_PAGE))
    const p = Math.min(Math.max(1, page || 1), totalPages)
    const slice = list.slice((p - 1) * TASK_PER_PAGE, p * TASK_PER_PAGE)
    const lines = []
    if (tip) { lines.push(tip); lines.push('') }
    lines.push('🗂 **管理定时任务**（第 ' + p + '/' + totalPages + ' 页 · 共 ' + list.length + ' 条）')
    lines.push('')
    slice.forEach(function (x, i) {
      const no = (p - 1) * TASK_PER_PAGE + i + 1
      lines.push((x.enabled ? '✅' : '⭕') + ' ' + no + '. ' + x.timeText + ' · ' + String(x.name || '未命名'))
      lines.push('　　' + (SRC_LABEL[x.sourceType] || x.sourceText || '任务') + ' · ' + x.summary)
    })
    lines.push('')
    lines.push('点按钮启停；删除发 `定时删除 <序号>`。')
    const ui = await wizardUi()
    const rows = slice.map(function (x, i) {
      const no = (p - 1) * TASK_PER_PAGE + i + 1
      return [{ label: (x.enabled ? '⏸ 暂停 ' : '▶️ 启用 ') + no, data: '定时启停 ' + no }]
    })
    if (totalPages > 1) {
      rows.push([
        { label: '◀ 上一页', data: '定时管理 ' + (p > 1 ? p - 1 : totalPages) },
        { label: '下一页 ▶', data: '定时管理 ' + (p < totalPages ? p + 1 : 1) }
      ])
    }
    // 末行 = 命令库「定时任务管理」里的快捷钮 + 导航（软件里改文案 / 停用立刻生效）
    const quick = (ui.manage || []).filter(function (b) { return !isNavBtn(b) }).slice(0, 2)
    const navs = (ui.manage || []).filter(isNavBtn).slice(0, 2)
    const last = quick.concat(navs).slice(0, 3)
    rows.push(last.length ? last : [{ label: '➕ 新建任务', data: '定时新建' }, { label: '⬅️ 返回', data: '定时推送' }])
    return { content: lines.join('\n'), keyboard: rows.slice(0, 5), source: 'qq_task_push' }
  }

  // ── 分派 ──
  if (it.kind === 'menu') return await menu('')
  // 命令库里的 5 个步骤入口：直接跳到对应卡片（草稿不重置，保留已填内容）
  if (it.kind === 'step') {
    const d0 = await getDraft()
    if (it.step === 'modules') return await modulePage(d0, d0.modPage || 1, '')
    if (it.step === 'params') return await paramCard(d0, '')
    if (it.step === 'time') return await timeCard(d0, '')
    return await chooseSource(d0)
  }
  if (it.kind === 'manage') return await manage(it.page, '')
  if (it.kind === 'toggle' || it.kind === 'delete') {
    const r = await call('task/bot_list', {})
    if (!r || !r.ok) return errCard('⚠️ 定时任务暂不可用', r)
    const list = (r.data && r.data.list) || []
    const one = list[it.no - 1]
    if (!one) return { content: '⚠️ 没有第 ' + it.no + ' 条定时任务（共 ' + list.length + ' 条）。', keyboard: navKeyboard(), source: 'qq_task_push' }
    const act = it.kind === 'toggle' ? 'task/bot_toggle' : 'task/bot_delete'
    const rr = await call(act, { id: one.id })
    if (!rr || !rr.ok) return errCard('⚠️ 操作失败', rr)
    return await manage(1, (it.kind === 'toggle' ? (rr.message || '已切换') : '🗑 ' + (rr.message || '已删除')) + '：' + String(one.name || one.timeText))
  }

  if (it.kind === 'new') {
    const d = blankDraft()
    return await chooseSource(d)
  }
  if (it.kind === 'cancel') {
    await call('task/bot_draft', { op: 'clear' })
    return await menu('🧹 已放弃当前草稿。')
  }

  // 以下都需要读草稿
  let d = await getDraft()

  if (it.kind === 'timeInvalid') {
    return {
      content: '⚠️ 时间格式不对。请用 24 小时制 `定时时间 08:30`（小时 0-23，分钟 0-59）。',
      keyboard: (await timeCard(d, '')).keyboard, source: 'qq_task_push'
    }
  }

  if (it.kind === 'source') {
    if (!it.value) return await chooseSource(d)
    d.source = Object.assign(d.source || {}, { type: it.value })
    if (it.value === 'dailyReport') {
      return await modulePage(d, 1, '✅ 已选「每日早报」，开始挑模块：')
    }
    if (it.value === 'text') {
      d.step = 'time'
      await setDraft(d)
      return await timeCard(d, '✅ 已选「自定义文本」。')
    }
    // news / webSearch：先进参数卡配置关键词/条数/来源/媒体类型，再设时间
    d.step = 'params'
    await setDraft(d)
    return await paramCard(d, '✅ 已选「' + (SRC_LABEL[it.value] || it.value) + '」。')
  }

  if (it.kind === 'module') {
    const meta = await metaGet()
    const hit = ((meta && meta.modules) || []).filter(function (m) { return m.key === it.value })[0]
    if (!hit) return await modulePage(d, d.modPage || 1, '⚠️ 未知模块「' + it.value + '」。')
    d.source = d.source || {}
    const mods = (d.source.modules || []).slice()
    const idx = mods.indexOf(it.value)
    if (idx >= 0) mods.splice(idx, 1)
    else mods.push(it.value)
    d.source.modules = mods
    await setDraft(d)
    return await modulePage(d, d.modPage || 1, (idx >= 0 ? '⭕ 已取消' : '✅ 已选') + '「' + hit.label + '」。')
  }

  if (it.kind === 'allModules') {
    const meta = await metaGet()
    const keys = ((meta && meta.modules) || []).map(function (m) { return m.key })
    d.source = d.source || {}
    d.source.modules = it.on ? keys : []
    await setDraft(d)
    return await modulePage(d, d.modPage || 1, it.on ? '☑ 已全选 29 个模块。' : '⭕ 已清空模块。')
  }

  if (it.kind === 'modPage') return await modulePage(d, it.page, '')

  if (it.kind === 'city' || it.kind === 'template') {
    const meta = await metaGet()
    d.source = d.source || {}
    if (it.kind === 'city') {
      const cities = (meta && meta.cities) || []
      if (cities.indexOf(it.value) < 0) return await modulePage(d, d.modPage || 1, '⚠️ 城市「' + it.value + '」不在可选列表（如北京/上海/广州）。')
      d.source.city = it.value
    } else {
      const tpls = ((meta && meta.templates) || []).map(function (t) { return t.key })
      if (tpls.indexOf(it.value) < 0) return await modulePage(d, d.modPage || 1, '⚠️ 版式「' + it.value + '」不在可选列表。')
      d.source.template = it.value
    }
    await setDraft(d)
    return await modulePage(d, d.modPage || 1, '✅ 已更新' + (it.kind === 'city' ? '城市' : '版式') + '。')
  }

  // 非法条数：明确报错，回参数卡（不进草稿）
  if (it.kind === 'countInvalid') {
    return await paramCard(d, '⚠️ 条数要填 1-10 的整数，例如 `定时条数 5`。')
  }
  if (it.kind === 'sourcesInvalid') {
    return await paramCard(d, '⚠️ 没认出来源渠道。可选：新浪 / 百度 / 微博 / 知乎，或 `定时来源默认`。')
  }

  // 关键词 / 条数 / 媒体类型 / 来源渠道：写入 source，都被 paramCard / draftSummary 消费
  if (['keyword', 'count', 'mediaType', 'sources'].indexOf(it.kind) >= 0) {
    d.source = d.source || {}
    if (it.kind === 'keyword') d.source.keyword = it.value
    if (it.kind === 'count') d.source.count = it.value
    if (it.kind === 'mediaType') {
      const mt = MEDIA_TYPES.filter(function (m) { return m.key === it.value })[0] || MEDIA_TYPES[0]
      d.source.mediaType = mt.key
      // 切到视频/音频：条数固定 1；切回图片：条数 clamp 到 1-3
      const rg = countRangeOf(srcOf(d), mt.key)
      d.source.count = Math.min(Math.max(Number(d.source.count) || rg.def, rg.min), rg.max)
    }
    if (it.kind === 'sources') d.source.sources = it.value.slice()
    await setDraft(d)
    return await paramCard(d, '✅ 已更新参数：')
  }

  // 参数配好 → 进设时间（仅 news / webSearch 有参数卡）
  if (it.kind === 'next') {
    d.step = 'time'
    await setDraft(d)
    return await timeCard(d, '')
  }

  if (['content', 'time', 'weekdays', 'name'].indexOf(it.kind) >= 0) {
    if (it.kind === 'content') {
      d.content = it.value
      // 兼容旧用法：news/webSearch 发「定时内容 X」也当关键词写，杜绝参数再次丢失
      const t0 = srcOf(d)
      if (t0 === 'news' || t0 === 'webSearch') d.source = Object.assign(d.source || {}, { keyword: it.value })
    }
    if (it.kind === 'time') { d.hour = it.hour; d.minute = it.minute }
    if (it.kind === 'weekdays') d.weekdays = it.value
    if (it.kind === 'name') d.name = it.value
    await setDraft(d)
    return await timeCard(d, '✅ 已更新配置：')
  }

  if (it.kind === 'save') {
    const type = srcOf(d)
    const src = Object.assign({}, d.source || {}, { type: type })
    if (type === 'dailyReport') src.modules = (src.modules || []).filter(Boolean)
    // 🚨 字段映射（真 bug 修复）：执行链读 news.keywords / webSearch.keyword+mediaType+count；
    //    旧版统一写 src.content ⇒ QQ 配的关键词到点全部失效。这里按源类型分流，与桌面端
    //    SubscribePush.page.tsx 的 buildSource() 完全同口径。
    if (type === 'news') {
      const kw = String(src.keyword || d.content || '').trim()
      src.keywords = kw ? kw.split(/[,，\s、]+/).map(function (k) { return k.trim() }).filter(Boolean).slice(0, 5) : []
      const rg = countRangeOf('news', '')
      src.count = Math.min(rg.max, Math.max(rg.min, Number(src.count) || rg.def))
      src.sources = (Array.isArray(src.sources) && src.sources.length)
        ? src.sources.filter(function (k) { return NEWS_SOURCES.some(function (s) { return s.key === k }) }) : []
      delete src.keyword
      delete src.mediaType
    } else if (type === 'webSearch') {
      const kw = String(src.keyword || d.content || '').trim()
      const mt = MEDIA_TYPES.filter(function (m) { return m.key === src.mediaType })[0] || MEDIA_TYPES[0]
      const rg = countRangeOf('webSearch', mt.key)
      src.keyword = kw
      src.mediaType = mt.key
      src.count = Math.min(rg.max, Math.max(rg.min, Number(src.count) || rg.def))
      delete src.keywords
      delete src.sources
    } else if (type === 'text') {
      delete src.keyword; delete src.keywords; delete src.sources; delete src.mediaType; delete src.count
    }
    const payload = {
      name: String(d.name || '').trim() || (SRC_LABEL[type] || '定时') + ' ' + timeText(d),
      hour: d.hour, minute: d.minute, weekdays: d.weekdays || [],
      source: src, content: String(d.content || '')
    }
    const r = await call('task/bot_create', payload)
    if (!r || !r.ok) return errCard('⚠️ 保存任务失败', r)
    await call('task/bot_draft', { op: 'clear' })
    const t = (r.data && r.data.timeText) || timeText(d)
    return await menu('✅ 任务已保存：' + t + ' · ' + (SRC_LABEL[type] || type) + '，到点自动推送到' + whereOf(c) + '。')
  }

  return null
}

module.exports = {
  PAGE_MODULES, TASK_PER_PAGE, SRC_LABEL,
  NEWS_SOURCES, NEWS_DEFAULT_SOURCES, MEDIA_TYPES,
  blankDraft, intentOf, normSource, normSourceKey, normMediaType, countRangeOf,
  targetOf, draftKeyOf, navKeyboard, timeText, resolve
}
