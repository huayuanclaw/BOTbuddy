'use strict'
// 在线新闻插件（文件夹插件标准入口，ShowAPI 新闻API 109，四接入点）。
//
// 与 recipe-showapi 等在线插件共用同一份 showapiAppKey 凭据：ShowAPI 的鉴权对 109 与 1164
// 完全一致——都是 query 参数 appKey，无需 appSecret / 签名。因此「第三方 API Keys /
// 在线数据源」里填一次 AppKey，菜谱与新闻都能用。
//
// 官方口径：「多频道新闻接口，提供新闻频道查询、关键词检索、发布时间检索和热搜榜单四大核心能力。
//   数据约每5-10分钟刷新一次。仅供内部数据分析、统计及机器学习使用，不得用于终端展示。」
//
// 接入点（四个，逐字核对官方 OpenAPI）：
//   /109-34  新闻频道查询（无参数）            → showapi_res_body{ totalNum, ret_code, channelList:[{channelId,name}] }
//   /109-35  新闻查询接口（title 等）           → showapi_res_body{ ret_code, pagebean{ allNum, allPages, currentPage, maxResult, contentlist:[{channelId,channelName,desc,id,link,pubDate,source,title}] } }
//   /109-36  用发布时间检索新闻                → 同 /109-35 的 pagebean.contentlist，另有 beginTime/endTime/title/channelId/channelName/page/maxResult
//   /109-37  热搜新闻（无参数）                → showapi_res_body{ ret_code, top:[{link,top}], hot:[{desc,hot_research,link}] }
//
// 模式分派（claim 只认显式「新闻 / 头条 / 热搜 / 热点 / 资讯」意图，绝不认领闲聊）：
//   channels  含「频道 / 栏目」                 → /109-34
//   hot       含「热搜 / 热点 / 头条 / 榜」      → /109-37
//   time      「新闻时间 / 按时间查新闻」或日期  → /109-36（beginTime/endTime 逐字来自用户输入）
//   query     其余                               → /109-35（title=关键词）；关键词为空则降级到 hot 头条
//
// 109-36 与 109-35 的官方差异（如实处理，不编造）：
//   · 109-35 channelName「可模糊匹配」；109-36 channelName「必须精确匹配」——故时间模式
//     默认只传 title / channelId / beginTime / endTime，只有显式对象入参才带 channelName；
//   · beginTime / endTime 格式 yyyy-MM-dd HH:mm:ss；不传时上游默认「当日 0 点 ~ 当前时间」，
//     本插件不编造时间，未指定就不传，并在 timeRange.note 与 replyText 里如实标注；
//   · 上游只能查询最近 15 天的新闻（文档如实写明，不伪造可查范围）。
//
// 契约：
//   run(input, ctx) → { ok:true, data:<news/v1> } 或 { ok:false, error, data:{decline} }
//   claim(input, ctx) → boolean（QQ 入站消息认领，见 pluginRuntime.claimPlugin）
//   ctx.requestJson 由主程序按 manifest.network 注入，唯一可见的外部能力；
//   AppKey 主程序注入请求，插件永远拿不到明文。
//
// 不编造原则（上游字段逐字映射）：
//   · 上游字段缺失 → 逐项标「上游未提供」；
//   · 0 命中 / 缺凭据 / 上游错误 → 原样逐字回，不编演示新闻；
//   · 合规边界：上游 OpenAPI 明确「仅供内部数据分析、统计及机器学习使用，不得用于终端展示」，
//     本插件如实标注（compliance 字段 + replyText 末尾），不伪造合规能力，对外展示前由使用者自行评估。
//
// QQ 图文卡片（2026-11-12）：
//   · 正文**绝不出现裸 URL**：标题统一写成 `[标题](原文链接)`，QQ Markdown 渲染成蓝色可点文字，
//     点击直接跳原文（用户要求「不需要显示链接」）；链接非法/缺失时退回纯文字，绝不留死链；
//   · 卡片封面由主程序 pluginMessage 按 manifest.output.cardCover 解析原文 og:image 后插在正文最前，
//     插件不自行联网、不编造图源；上游若真给了图片字段则逐字映射到 items[].image 供主程序优先使用；
//   · 官方 109 返回字段无图片、109-37 也无来源/时间 ⇒ 缺的如实不显示，绝不补占位值。
//
// decline：新闻是显式意图（QQ 里只有 claim 认领的消息才会进 run，而 claim 只认新闻关键词），
//   因此失败时 decline=false，如实把原因回给用户；绝不静默放行把闲聊变成「插件查询失败」。

const SCHEMA = 'news/v1'
const PATH_CHANNELS = '/109-34'
const PATH_QUERY = '/109-35'
const PATH_TIME = '/109-36'
const PATH_HOT = '/109-37'
const CREDENTIAL = 'showapiAppKey'
const MAX_LEN = 64
const PAGE_SIZE = 30
const COMPLIANCE = '上游声明「仅供内部数据分析、统计及机器学习使用，不得用于终端展示」；本结果仅作开发者自用参考，对外展示前请自行评估版权与当地合规要求。'
// 插件正文预算：桥接层 MAX_REPLY_CHARS=1800，还要给封面片段 / 尾部声明留余量。
// 按「整行」累加，超限就停止列条目 —— 尾部合规声明必须完整保留，绝不按字符硬切。
const REPLY_BUDGET = 1450

function textOf(input) {
  if (typeof input === 'string') return input
  if (!input || typeof input !== 'object') return ''
  for (const k of ['query', 'text', 'keyword', 'name', 'dish', 'input', 'q']) {
    if (typeof input[k] === 'string' && input[k].trim()) return input[k]
  }
  return ''
}

// 显式新闻意图：保守，绝不认领无新闻词的闲聊（如「你好」「今天天气」「红烧肉」）。
// 直接命中菜名的消息由 recipe-showapi 认领，本插件不参与。
const NEWS_WORDS = ['新闻', '头条', '热搜', '热点', '资讯']
const STOP_NEWS_PHRASE = ['新闻联播', '新闻直播间', '新闻30分', '新闻周刊', '报纸', '直播间', '新闻早班车']
function isNewsIntent(input) {
  const t = textOf(input).trim()
  if (!t) return false
  if (STOP_NEWS_PHRASE.some(p => t.indexOf(p) >= 0)) return false
  if (/^(新闻|头条|热搜|热点|资讯|看新闻|查新闻|搜新闻|新闻查询|新闻频道|新闻栏目|新闻列表|新闻资讯|新闻头条|头条新闻|热搜新闻|热点新闻|最新消息|最新新闻|今日新闻|今天新闻|有哪些新闻|新闻有哪些)/.test(t)) return true
  if (/(新闻频道|新闻栏目|新闻列表|有哪些新闻|新闻有哪些|头条新闻|热搜榜|热搜新闻|热点新闻|新闻资讯|新闻头条|查新闻|看新闻|搜新闻|的新闻|新闻吗|新闻|头条|热搜|热点|资讯)$/.test(t)) return true
  // 含新闻词且伴有查询 / 列举动词
  if (NEWS_WORDS.some(w => t.indexOf(w) >= 0) &&
    /(查|看|搜|给我|来|有哪些|列表|频道|栏目|推荐|说(一)?下|讲(一)?下|告诉我|有什么|说一下|讲一下)/.test(t)) return true
  return false
}

const FILLER = ['有什么', '有啥', '什么', '怎么', '为什么', '推荐', '查', '看', '搜', '列表', '哪些', '帮我', '给我', '来点', '最新', '今日', '今天', '说下', '讲下', '告诉我', '说一下', '讲一下']
function isFiller(k) {
  if (!k) return true
  return FILLER.some(f => k.indexOf(f) >= 0)
}

// 去掉问候 / 动词前缀与新闻词后缀，得到纯检索关键词。
function extractKeyword(s) {
  let t = String(s || '').trim().replace(/\s+/g, ' ').trim()
  t = t.replace(/^(帮我|请(帮我)?|我想|我要|看|查|搜(索)?|搜一下|给我|来(一)?(点|些)|提供|推荐|最新的?|今日|今天|现在|当前|附近|说(一)?下|讲(一)?下)\s*/, '')
  t = t.replace(/^(新闻|头条|热搜|热点|资讯|看新闻|查新闻|搜新闻|新闻查询|新闻频道|新闻栏目|新闻列表|新闻资讯|新闻头条|头条新闻|热搜新闻|热点新闻|搜索新闻|查一下新闻)\s*/, '')
  t = t.replace(/(吗|呢|吧|啊|呀|哦|嗯|咧|咩|。|？|\?|！|!)\s*$/, '')
  t = t.replace(/(的新闻|新闻|头条|热搜|热点|资讯|频道|栏目|列表|有哪些|有哪些新闻|新闻有哪些|资讯吗|吗|呢|吧)\s*$/, '')
  // 翻页后缀只用于 pageOf，不能混进上游 title（否则「查新闻 科技 第2页」会把「第2页」当关键词检索）。
  t = t.replace(/(第\s*\d+\s*页|page\s*[=:]\s*\d+)/gi, ' ').replace(/\s+/g, ' ').trim()
  return t.trim()
}

// 发布时间检索（109-36）：只认「新闻时间 / 按时间 / 发布时间 / 时间检索」或显式日期，
// 且必须带新闻词；普通「科技新闻」「新闻频道」不受影响。
const TIME_HINT = /(新闻时间|按时间|发布时间|时间检索|时间范围|时间段|某时段|\d{4}-\d{2}-\d{2})/
function isTimeIntent(t) {
  return /^新闻时间/.test(t) || (TIME_HINT.test(t) && /(新闻|资讯|头条)/.test(t))
}

const DATE_TOKEN_RE = /\d{4}-\d{2}-\d{2}(?: \d{2}:\d{2}:\d{2})?/g
// 只做格式补全（日期 → 当天 00:00:00 / 23:59:59），不推算任何用户没给的时间。
function normTime(v, endOfDay) {
  const s = String(v || '').trim()
  if (!s) return ''
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s + (endOfDay ? ' 23:59:59' : ' 00:00:00')
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)) return s
  return ''
}

function pageOf(input, raw) {
  const m = input && typeof input === 'object' ? input : {}
  const fromObj = Number(m.page)
  if (Number.isFinite(fromObj) && fromObj >= 1 && fromObj <= 1000) return Math.floor(fromObj)
  const mm = String(raw || '').match(/第\s*(\d+)\s*页|page\s*[=:]\s*(\d+)/i)
  const n = mm ? Number(mm[1] || mm[2]) : 1
  return Number.isFinite(n) && n >= 1 && n <= 1000 ? Math.floor(n) : 1
}

// 未指定时间就如实写上游客默认口径，绝不编造一个「查询时间」。
function timeRangeNote(spec) {
  if (spec.beginTime || spec.endTime) {
    return '本次请求时间范围：' + (spec.beginTime || '上游默认当日 0 点') + ' ~ ' + (spec.endTime || '上游默认当前时间')
  }
  return '未指定时间范围：上游按默认「当日 0 点 ~ 当前时间」检索（本插件不编造时间）'
}

function parseTimeSpec(input, raw) {
  const m = input && typeof input === 'object' ? input : {}
  const text = String(raw || '')
    .replace(/^(新闻时间|按时间查新闻|按时间检索新闻|新闻\s*时间|查新闻时间)\s*/, '')
    .replace(/第\s*\d+\s*页|page\s*[=:]\s*\d+/gi, ' ')
    .trim()
  const stamps = text.match(DATE_TOKEN_RE) || []
  const badDate = /\d{4}[\/.]\d{1,2}[\/.]\d{1,2}|\d{4}-\d{1,2}-\d{1,2}(?![\d-])/.test(text)
  if (badDate && !stamps.length) {
    return {
      error: 'NEWS_TIME_INVALID',
      message: '时间格式无法识别：请用 yyyy-MM-dd 或 yyyy-MM-dd HH:mm:ss（不指定时间时上游按当日 0 点至当前时间检索）'
    }
  }
  let beginTime = normTime(m.beginTime, false)
  let endTime = normTime(m.endTime, true)
  if (!beginTime && stamps[0]) beginTime = normTime(stamps[0], false)
  if (!endTime) endTime = stamps.length >= 2 ? normTime(stamps[1], true) : (stamps.length === 1 ? normTime(stamps[0], true) : '')
  let rest = text
  for (const s of stamps) rest = rest.replace(s, ' ')
  rest = rest.replace(/\s+/g, ' ').trim()
  return {
    beginTime, endTime,
    title: String(m.title || m.keyword || '').trim() || rest,
    channelId: String(m.channelId || '').trim(),
    channelName: String(m.channelName || '').trim(),
    page: pageOf(input, raw)
  }
}

function parseIntent(raw, forced) {
  const t = String(raw || '').trim()
  let mode = 'query'
  if (forced === 'channels' || forced === 'hot' || forced === 'time' || forced === 'query') mode = forced
  else if (/(热搜|热点|头条|榜)/.test(t) && !/(频道|栏目)/.test(t)) mode = 'hot'
  else if (/(新闻频道|新闻栏目|有哪些频道|频道列表|全部频道|新闻有哪些|新闻列表|有哪些新闻|新闻都有哪些|所有频道)/.test(t)) mode = 'channels'
  else if (isTimeIntent(t)) mode = 'time'
  else mode = 'query'
  const keyword = extractKeyword(t)
  return { mode, keyword }
}

function declineErr(code, message, explicit) {
  return {
    ok: false,
    error: { code, message },
    data: { decline: !explicit, available: [] }
  }
}

// ── QQ Markdown 图文卡辅助（与 server/src/subCard.js 同一套安全化口径）──
// 标题里的 * _ ` [ ] ( ) 会破坏 markdown 语法（实测整条消息发送失败）。
// 上游 109-35 偶发把整段 HTML 塞进 title / desc（实测某条 title 就是
// `<img src="https://static.…/head/css/ima…">`）：只转义 Markdown 元字符不够，
// HTML 里的 URL 会被 QQ 染成裸链接、再被 slice 切成半截 `<img src="…/ima`。
// 与 feeds.stripTags 同口径且更严：先解实体再去标签，杜绝 `&lt;img&gt;` 绕过。
function plainText(s) {
  return String(s == null ? '' : s)
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"').replace(/&#39;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, function (_m, h) { return String.fromCharCode(parseInt(h, 16)) })
    .replace(/&#(\d+);/g, function (_m, d) { return String.fromCharCode(parseInt(d, 10)) })
    .replace(/&amp;/gi, '&')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ').trim()
}
function mdSafe(s) {
  return plainText(s).replace(/[*_`\[\]()]/g, ' ').replace(/\s+/g, ' ').trim()
}
function isHttpUrl(s) {
  // 不排除 ')'：新闻 URL 里带括号很常见，排除会把可点链接误判成纯文字；
  // 闭合问题在 mdLink 里用 %29 转义解决，不用「整条判非法」这种粗暴做法。
  return /^https?:\/\/[^\s]+$/i.test(String(s == null ? '' : s).trim())
}
// 可点标题：URL 合法 → [标题](链接)，正文不显示裸 URL；无链接 / 非法 → 纯文字（绝不留死链）。
// URL 里的 ')' / '[' / ']' 必须转义，否则会提前闭合或破坏 markdown 链接语法。
function mdLink(title, url, maxTitle) {
  const t = mdSafe(title).slice(0, maxTitle || 48) || '（上游未提供标题）'
  const u = String(url == null ? '' : url).trim()
  if (!isHttpUrl(u)) return t
  const safe = u.replace(/\)/g, '%29').replace(/\[/g, '%5B').replace(/\]/g, '%5D')
  return '[' + t + '](' + safe + ')'
}
// 官方 109 字段无图片；这里只做「上游真给了才用」的逐字映射，绝不编造图源。
const IMAGE_KEYS = ['image', 'imageUrl', 'imageurl', 'imageUrls', 'pic', 'picUrl', 'img', 'imgUrl', 'thumb', 'thumbnail', 'cover', 'coverUrl']
function imageOf(raw) {
  const it = (raw && typeof raw === 'object') ? raw : {}
  for (const k of IMAGE_KEYS) {
    const v = it[k]
    if (typeof v === 'string' && isHttpUrl(v)) return v.trim()
  }
  // 历史形态：imageurls:[{ url: 'https://...' }]
  if (Array.isArray(it.imageurls) && it.imageurls.length) {
    const v = it.imageurls[0] && it.imageurls[0].url
    if (typeof v === 'string' && isHttpUrl(v)) return v.trim()
  }
  return ''
}
// 先算好头 + 尾，再按整行累加正文；超限停止列条目，尾部来源与合规声明一字不丢。
function joinReply(head, body, extraTail) {
  const tail = ['', '—— 内容来源于网络，版权归原作者，仅供参考' + (extraTail ? '；' + extraTail : ''), COMPLIANCE]
  const lines = head.slice()
  let n = lines.join('\n').length + tail.join('\n').length + 1
  for (const line of body) {
    if (n + line.length + 1 > REPLY_BUDGET) break
    lines.push(line)
    n += line.length + 1
  }
  return lines.concat(tail).join('\n')
}

function makeSources(path, note, env, count) {
  return [
    {
      type: 'remote-api',
      path: 'route.showapi.com' + path,
      note: '本次真实调用：' + note + '，返回 ' + count + ' 条；showapi_res_id=' + String(env && env.showapi_res_id || '（上游未提供）')
    },
    {
      type: 'remote-doc',
      path: 'www.showapi.com/apis/news-channels-109',
      note: '接口字段口径来自官方 OpenAPI 文档；新闻内容来源于网络，版权归原作者，仅供参考'
    }
  ]
}

function buildChannels(body, explicit, env) {
  const list = Array.isArray(body.channelList) ? body.channelList : []
  if (!list.length) return declineErr('NEWS_NO_CHANNELS', 'ShowAPI 未返回任何新闻频道', explicit)
  const items = list.map(ch => ({
    type: 'channel',
    id: String(ch.channelId || ''),
    title: String(ch.name || ''),
    name: String(ch.name || '')
  }))
  const total = Number(body.totalNum) || list.length
  const result = {
    schema: SCHEMA,
    mode: 'channels',
    query: '', keyword: '',
    total,
    summary: '新闻频道共 ' + total + ' 个',
    items,
    sources: makeSources(PATH_CHANNELS, '无参数', env, items.length),
    compliance: COMPLIANCE,
    replyText: replyChannels(items, total)
  }
  return { ok: true, data: result }
}

function buildHot(body, explicit, env) {
  const top = Array.isArray(body.top) ? body.top : []
  const hot = Array.isArray(body.hot) ? body.hot : []
  if (!top.length && !hot.length) return declineErr('NEWS_NO_HOT', 'ShowAPI 热搜榜暂未返回内容', explicit)
  const items = []
  top.forEach((t, i) => items.push({ type: 'hot-top', rank: i + 1, title: String(t.top || ''), link: String(t.link || ''), image: imageOf(t) }))
  hot.forEach(h => items.push({ type: 'hot', title: String(h.hot_research || ''), desc: String(h.desc || ''), link: String(h.link || ''), image: imageOf(h) }))
  const result = {
    schema: SCHEMA,
    mode: 'hot',
    query: '', keyword: '',
    total: items.length,
    summary: '热搜 / 头条共 ' + items.length + ' 条',
    items,
    sources: makeSources(PATH_HOT, '无参数', env, items.length),
    compliance: COMPLIANCE,
    replyText: replyHot(items)
  }
  return { ok: true, data: result }
}

function buildQuery(body, keyword, explicit, env) {
  const pb = (body.pagebean && typeof body.pagebean === 'object') ? body.pagebean : {}
  const list = Array.isArray(pb.contentlist) ? pb.contentlist : []
  if (!list.length) return declineErr('NEWS_NOT_FOUND', 'ShowAPI 未检索到「' + String(keyword || '') + '」相关新闻（上游返回 0 条）', explicit)
  const items = list.map(it => ({
    type: 'article',
    id: String(it.id || ''),
    title: plainText(it.title),
    source: plainText(it.source) || '上游未提供',
    pubDate: String(it.pubDate || ''),
    link: String(it.link || ''),
    desc: plainText(it.desc),
    channelId: String(it.channelId || ''),
    channelName: plainText(it.channelName),
    image: imageOf(it)
  }))
  const total = Number(pb.allNum) || list.length
  const result = {
    schema: SCHEMA,
    mode: 'query',
    query: String(keyword || ''), keyword: String(keyword || ''),
    total,
    summary: '「' + String(keyword || '') + '」相关新闻共 ' + total + ' 条（展示前 ' + items.length + ' 条）',
    items,
    sources: makeSources(PATH_QUERY, 'title=' + String(keyword || ''), env, items.length),
    compliance: COMPLIANCE,
    replyText: replyQuery(items, keyword, total)
  }
  return { ok: true, data: result }
}

// 109-36 与 109-35 共用 pagebean.contentlist 字段口径，独立成函数以免改动既有 buildQuery 的任何一行。
function buildTime(body, spec, explicit, env, page) {
  const pb = (body.pagebean && typeof body.pagebean === 'object') ? body.pagebean : {}
  const list = Array.isArray(pb.contentlist) ? pb.contentlist : []
  if (!list.length) return declineErr('NEWS_TIME_NOT_FOUND', 'ShowAPI 未检索到该时间段的任何新闻（上游返回 0 条）', explicit)
  const items = list.map(it => ({
    type: 'article',
    id: String(it.id || ''),
    title: plainText(it.title),
    source: plainText(it.source) || '上游未提供',
    pubDate: String(it.pubDate || ''),
    link: String(it.link || ''),
    desc: plainText(it.desc),
    channelId: String(it.channelId || ''),
    channelName: plainText(it.channelName),
    image: imageOf(it)
  }))
  const total = Number(pb.allNum) || list.length
  const allPages = Number(pb.allPages) || 0
  const note = timeRangeNote(spec)
  const result = {
    schema: SCHEMA,
    mode: 'time',
    query: String(spec.title || ''), keyword: String(spec.title || ''),
    timeRange: { beginTime: spec.beginTime, endTime: spec.endTime, note },
    pagination: { page, allPages, allNum: total, maxResult: Number(pb.maxResult) || 0, currentPage: Number(pb.currentPage) || page },
    total,
    summary: '该时间段相关新闻共 ' + total + ' 条（展示前 ' + items.length + ' 条）',
    items,
    sources: makeSources(PATH_TIME, '发布时间检索 title=' + String(spec.title || '（未指定关键词）'), env, items.length),
    compliance: COMPLIANCE,
    replyText: replyTime(items, spec, note, total, page, allPages)
  }
  return { ok: true, data: result }
}

function replyChannels(items, total) {
  const lines = ['**新闻频道（共 ' + total + ' 个）**', '']
  items.slice(0, 50).forEach((c, i) => lines.push((i + 1) + '. ' + (mdSafe(c.title) || '（上游未提供频道名）')))
  lines.push('', '—— 内容来源于网络，版权归原作者，仅供参考')
  lines.push(COMPLIANCE)
  return lines.join('\n')
}

function replyHot(items) {
  const head = ['**热搜 / 头条**', '']
  const body = []
  const top = items.filter(x => x.type === 'hot-top')
  const hot = items.filter(x => x.type === 'hot')
  if (top.length) {
    body.push('**置顶**')
    // 109-37 的 top 官方只有 {link, top}，没有来源/时间 ⇒ 如实不显示，绝不补占位值
    top.slice(0, 10).forEach(t => body.push(t.rank + '. ' + mdLink(t.title, t.link)))
    body.push('')
  }
  if (hot.length) {
    body.push('**热搜词**')
    hot.slice(0, 20).forEach(h => {
      body.push('- ' + mdLink(h.title, h.link))
      if (h.desc) body.push('   ' + mdSafe(h.desc).slice(0, 46))
    })
    body.push('')
  }
  return joinReply(head, body)
}

function replyQuery(items, keyword, total) {
  const head = ['**「' + mdSafe(keyword).slice(0, 24) + '」相关新闻（共 ' + total + ' 条）**', '']
  const body = []
  items.slice(0, 15).forEach((it, i) => {
    body.push((i + 1) + '. ' + mdLink(it.title, it.link))
    const meta = [it.source, it.pubDate, it.channelName].filter(Boolean).map(x => mdSafe(x)).join(' · ')
    if (meta) body.push('   ' + meta.slice(0, 60))
    if (it.desc) body.push('   ' + mdSafe(it.desc).slice(0, 46))
  })
  return joinReply(head, body)
}

function replyTime(items, spec, note, total, page, allPages) {
  const head = ['**按发布时间检索新闻（共 ' + total + ' 条）**', '', '> ' + mdSafe(note), '']
  const body = []
  items.slice(0, 10).forEach((it, i) => {
    body.push((i + 1) + '. ' + mdLink(it.title, it.link))
    const meta = [it.pubDate, it.source, it.channelName].filter(Boolean).map(x => mdSafe(x)).join(' · ')
    if (meta) body.push('   ' + meta.slice(0, 60))
  })
  body.push('')
  if (allPages > 1) body.push('本次第 ' + page + '/' + allPages + ' 页；发「新闻时间 ' + mdSafe(spec.title || '') + ' 第' + (page + 1) + '页」翻页')
  return joinReply(head, body, '目前只能查询最近 15 天的新闻')
}

module.exports = {
  claim: isNewsIntent,
  isNewsIntent, parseIntent, extractKeyword, isFiller,
  isTimeIntent, normTime, parseTimeSpec, pageOf, timeRangeNote, buildTime, replyTime,
  plainText, mdSafe, mdLink, imageOf, isHttpUrl, joinReply, replyHot, replyQuery, REPLY_BUDGET,
  SCHEMA, PATH_CHANNELS, PATH_QUERY, PATH_TIME, PATH_HOT, CREDENTIAL, MAX_LEN, PAGE_SIZE, COMPLIANCE,
  async run(input, ctx) {
    const m = input && typeof input === 'object' ? input : {}
    const forced = (m.mode === 'channels' || m.mode === 'hot' || m.mode === 'time' || m.mode === 'query') ? m.mode : ''
    const explicit = isNewsIntent(input) || forced === 'time'
    const raw = textOf(input)
    if (!raw && !forced) return declineErr('NEWS_INPUT_EMPTY', '请输入新闻关键词，例如「科技新闻」「热搜」「新闻频道」', explicit)
    if (raw.length > MAX_LEN) {
      return declineErr('NEWS_INPUT_TOO_LONG', '新闻关键词不能超过 ' + MAX_LEN + ' 个字符', explicit)
    }
    const c = ctx || {}
    if (typeof c.requestJson !== 'function') {
      return declineErr('HTTP_NOT_AVAILABLE', '主程序未提供受控 HTTP 通道，在线新闻不可用（插件不能自行联网）', explicit)
    }

    const intent = parseIntent(raw, forced)
    const page = pageOf(input, raw)
    let path = PATH_QUERY
    let form = {}
    let timeSpec = null
    if (intent.mode === 'channels') {
      path = PATH_CHANNELS
      form = {}
    } else if (intent.mode === 'hot') {
      path = PATH_HOT
      form = {}
    } else if (intent.mode === 'time') {
      timeSpec = parseTimeSpec(input, raw)
      if (timeSpec.error) return declineErr(timeSpec.error, timeSpec.message, explicit)
      path = PATH_TIME
      form = { maxResult: String(PAGE_SIZE), page: String(page) }
      if (timeSpec.title) form.title = timeSpec.title
      if (timeSpec.channelId) form.channelId = timeSpec.channelId
      // 109-36 的 channelName 官方要求「必须精确匹配」，只接受显式对象入参，不用模糊文本拼。
      if (timeSpec.channelName) form.channelName = timeSpec.channelName
      if (timeSpec.beginTime) form.beginTime = timeSpec.beginTime
      if (timeSpec.endTime) form.endTime = timeSpec.endTime
    } else {
      // query：关键词为空（如「新闻」「有什么新闻」）→ 降级到热搜头条
      if (isFiller(intent.keyword)) {
        path = PATH_HOT
        form = {}
      } else {
        path = PATH_QUERY
        form = { title: intent.keyword, maxResult: String(PAGE_SIZE), page: String(page) }
      }
    }
    const mode = path === PATH_CHANNELS ? 'channels' : path === PATH_HOT ? 'hot' : path === PATH_TIME ? 'time' : 'query'

    let r = null
    try {
      r = await c.requestJson({ path, method: 'POST', credential: CREDENTIAL, form })
    } catch (e) {
      return declineErr('NEWS_REQUEST_ERROR', '在线新闻查询异常：' + String((e && e.message) || e), explicit)
    }
    if (!r || !r.ok) {
      const code = r && r.error ? String(r.error.code || 'NEWS_HTTP_ERROR') : 'NEWS_HTTP_ERROR'
      const msg = r && r.error ? String(r.error.message || '') : '外部请求未返回内容'
      return declineErr(code, msg, explicit)
    }

    const env = (r.data && typeof r.data === 'object') ? r.data : {}
    if (Number(env.showapi_res_code) !== 0) {
      return declineErr('SHOWAPI_RES_CODE', 'ShowAPI 返回错误 ' + String(env.showapi_res_code) + '：' +
        String(env.showapi_res_error || '（上游未给出原因）'), explicit)
    }
    const body = (env.showapi_res_body && typeof env.showapi_res_body === 'object') ? env.showapi_res_body : {}
    if (Number(body.ret_code || '0') !== 0) {
      const m2 = body.msg || body.remark || '（上游未给出原因）'
      return declineErr('SHOWAPI_BUSINESS', 'ShowAPI 业务未成功：' + String(m2), explicit)
    }

    try {
      if (mode === 'channels') return buildChannels(body, explicit, env)
      if (mode === 'hot') return buildHot(body, explicit, env)
      if (mode === 'time') return buildTime(body, timeSpec, explicit, env, page)
      return buildQuery(body, intent.keyword, explicit, env)
    } catch (e) {
      return declineErr('NEWS_DATA_INVALID', '上游返回数据结构异常：' + String((e && e.message) || e), explicit)
    }
  }
}
