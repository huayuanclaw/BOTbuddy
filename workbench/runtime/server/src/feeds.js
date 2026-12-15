// 内容抓取引擎（订阅中心 / 关键词订阅 / 定时推送共用）
//
// 🚨 本项目铁律：**抓不到就如实讲，绝不伪造「没有新内容」**。
//   本文件每个抓取函数都必须返回 { items, diag, source, reason }：
//   - items 为空时 reason 必须说明「卡在哪一跳、返回什么」；
//   - diag 记录每一跳的 { tag, url, status, code, err }，供排障与前端如实展示；
//   - 绝不返回编造的示例条目（宁可空 + 明确原因）。
//
// 已实测的源形态（2026-11-04 本机实测）：
//   · B站 card            https://api.bilibili.com/x/web-interface/card?mid=  → 200 / code=0（真数据）
//   · B站 投稿            search/type 必须带 Origin 头 → 200 / code=0；不带 Origin 返回 412 反爬
//   · 微博 匿名端点        432 风控 / Forbidden ⇒ 只能走 https 聚合源(RSS)
//   · 公众号             微信无公开接口 ⇒ 自建服务(fakeid) 或 RSS 地址
//   · 新浪滚动新闻        feed.mix.sina.com.cn/api/roll/get → 200 / JSON（真数据，按关键词过滤）
//   · 百度新闻            news.baidu.com 返回「百度安全验证」页 ⇒ 如实报被拦
//   · 知乎搜索            401 AuthenticationError ⇒ 如实报需登录
const UA_PC = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'
const UA_M = 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1'

// ── B站短窗口风控闸门（2026-11-07 本机实测）──
// 同一投稿接口连续请求两次，第二次立刻 412「request was banned」。旧版一轮扫描把
// 5 条 B站订阅挨个连着打，必然互相触发风控 ⇒ 列表一半显示「本轮抓取失败：源平台限流」。
// 这里做进程内全局串行 + 最小间隔；命中 412 后进入短冷却，冷却期内在队列里等待
// （不是跳过、更不是伪造「没有新内容」），下一条订阅才有机会抓到真数据。
const BILI_MIN_GAP_MS = 1100
const BILI_COOLDOWN_MS = 8000
const _biliGate = { chain: Promise.resolve(), last: 0, cooldownUntil: 0 }
function biliCooldownLeft() { return Math.max(0, _biliGate.cooldownUntil - Date.now()) }
function resetBiliGate() {
  _biliGate.chain = Promise.resolve()
  _biliGate.last = 0
  _biliGate.cooldownUntil = 0
}
function biliGateStats() {
  return { last: _biliGate.last, cooldownLeft: biliCooldownLeft(), minGapMs: BILI_MIN_GAP_MS, cooldownMs: BILI_COOLDOWN_MS }
}
// doGet 只供守卫脚本注入假响应；生产路径一律走 httpGet。
async function biliGet(url, headers, timeoutMs, doGet) {
  const getter = typeof doGet === 'function' ? doGet : httpGet
  const task = _biliGate.chain.then(async function () {
    let wait = BILI_MIN_GAP_MS - (Date.now() - _biliGate.last)
    const cool = biliCooldownLeft()
    if (cool > wait) wait = cool
    if (wait > 0) await new Promise(function (res) { setTimeout(res, wait) })
    _biliGate.last = Date.now()
    const r = await getter(url, headers, timeoutMs)
    _biliGate.last = Date.now()
    if (r && (r.status === 412 || /"code"\s*:\s*-412/.test(String(r.body || '')))) {
      _biliGate.cooldownUntil = Date.now() + BILI_COOLDOWN_MS
    }
    return r
  })
  _biliGate.chain = task.catch(function () { return null })
  return task
}

// 单次抓取预算：调度器/接口都是 25s 上限，单跳绝不允许顶穿（调用方还会再收紧）
const FETCH_TIMEOUT_MS = 6000
const FEED_BUDGET_MS = 9000

function _err(e) { return String((e && e.message) || e || '').slice(0, 160) }

// 统一 HTTP GET：永不抛错（错误转成 status=0 + err），保证上层能如实报原因
async function httpGet(url, headers, timeoutMs) {
  const ctl = new AbortController()
  const ms = Math.max(800, Math.min(FETCH_TIMEOUT_MS * 2, Number(timeoutMs) || FETCH_TIMEOUT_MS))
  const to = setTimeout(() => ctl.abort(), ms)
  try {
    const r = await fetch(url, {
      signal: ctl.signal,
      redirect: 'follow',
      headers: Object.assign({ 'User-Agent': UA_PC }, headers || {}),
    })
    const body = await r.text()
    return { status: r.status, body: body || '' }
  } catch (e) {
    return { status: 0, body: '', err: _err(e) }
  } finally {
    clearTimeout(to)
  }
}

function _diagPush(diag, tag, url, r, extra) {
  const row = { tag: tag, url: String(url || '').slice(0, 200), status: (r && r.status) || 0 }
  if (r && r.err) row.err = String(r.err).slice(0, 120)
  if (extra && typeof extra === 'object') {
    if (extra.code !== undefined) row.code = extra.code
    if (extra.msg) row.msg = String(extra.msg).slice(0, 120)
  }
  if (Array.isArray(diag)) diag.push(row)
  return row
}

function _decodeEntities(s) {
  return String(s || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, function (_m, h) { return String.fromCharCode(parseInt(h, 16)) })
    .replace(/&#(\d+);/g, function (_m, d) { return String.fromCharCode(parseInt(d, 10)) })
    .replace(/&amp;/gi, '&')
}

// HTML → 纯文本（先去掉 script/style，避免把脚本内容当标题）
function stripTags(s) {
  return _decodeEntities(
    String(s || '')
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<[^>]+>/g, '')
  ).replace(/\s+/g, ' ').trim()
}

// 补全协议相对地址（B站封面常是 //i0.hdslb.com/...）
function absUrl(u, base) {
  const s = String(u || '').trim()
  if (!s) return ''
  if (s.indexOf('//') === 0) return 'https:' + s
  if (s.indexOf('http://') === 0 || s.indexOf('https://') === 0) return s
  if (base && s.charAt(0) === '/') return String(base).replace(/\/+$/, '') + s
  return s
}

function isHttpUrl(s) {
  const v = String(s == null ? '' : s).trim()
  return v.indexOf('http://') === 0 || v.indexOf('https://') === 0
}

// http → https：B站封面常给 http://，桌面端/QQ 端加载 http 图会被拦成裂图
// （hdslb / sinaimg / qq 等图床都支持 https，故统一升级；升级失败也只是裂图，不影响数据正确性）
function httpsify(u) {
  const s = String(u || '').trim()
  if (s.indexOf('http://') !== 0) return s
  return 'https://' + s.slice(7)
}

// ── RSS / Atom 解析（零依赖正则；与云端 _rssParseItems 同口径，避免两处漂移）──
function parseRss(xml) {
  const s = String(xml || '')
  let blocks = s.match(/<item[\s\S]*?<\/item>/gi) || []
  if (!blocks.length) blocks = s.match(/<entry[\s\S]*?<\/entry>/gi) || []
  const raw = function (b, tag) {
    const m = b.match(new RegExp('<' + tag + '[^>]*>([\\s\\S]*?)</' + tag + '>', 'i'))
    if (!m) return ''
    return String(m[1] || '').replace(/^\s*<!\[CDATA\[/, '').replace(/\]\]>\s*$/, '')
  }
  const out = []
  for (const b of blocks) {
    const titleRaw = raw(b, 'title')
    let link = stripTags(raw(b, 'link'))
    if (!link) {
      const lm = b.match(/<link[^>]*href=["']([^"']+)["']/i)
      if (lm) link = String(lm[1] || '')
    }
    const guid = stripTags(raw(b, 'guid') || raw(b, 'id'))
    const pub = stripTags(raw(b, 'pubDate') || raw(b, 'published') || raw(b, 'updated') || raw(b, 'dc:date'))
    const descRaw = raw(b, 'description') || raw(b, 'summary') || raw(b, 'content:encoded') || raw(b, 'content')
    let cover = ''
    const em = b.match(/<enclosure[^>]*url=["']([^"']+)["']/i)
    if (em) cover = String(em[1] || '')
    if (!cover) {
      const mc = b.match(/<media:content[^>]*url=["']([^"']+)["']/i)
      if (mc) cover = String(mc[1] || '')
    }
    if (!cover) {
      const im = String(descRaw || '').match(/<img[^>]+src=["']([^"']+)["']/i)
      if (im) cover = String(im[1] || '')
    }
    const id = String(guid || link || titleRaw || '').trim().slice(0, 200)
    if (!id) continue
    const ts = pub ? (new Date(pub).getTime() || 0) : 0
    out.push({
      id: id,
      title: stripTags(titleRaw).slice(0, 120),
      url: String(link || '').trim(),
      cover: absUrl(cover),
      ts: (ts && !isNaN(ts)) ? ts : 0,
      kind: '文章',
      digest: stripTags(descRaw).slice(0, 120),
    })
  }
  return out
}

// ── B站：按 UID 取昵称 ──
async function biliUserInfo(mid, opts) {
  const id = String(mid || '').trim()
  if (!/^\d+$/.test(id)) throw new Error('B站 UID 应为纯数字（主页 space.bilibili.com/<数字>）')
  const timeoutMs = (opts && opts.timeoutMs) || 4000
  const url = 'https://api.bilibili.com/x/web-interface/card?mid=' + id
  const r = await httpGet(url, { Referer: 'https://space.bilibili.com/' + id }, timeoutMs)
  if (!r || r.status !== 200) throw new Error('B站接口返回 HTTP ' + ((r && r.status) || 0) + (r && r.err ? '（' + r.err + '）' : ''))
  let j = null
  try { j = JSON.parse(r.body) } catch (e) { throw new Error('B站接口返回非 JSON（可能被反爬拦截）') }
  if (j.code !== 0) throw new Error('B站接口 code=' + j.code + '（' + String(j.message || j.msg || '') + '）')
  const card = (j.data && j.data.card) || {}
  const name = String(card.name || '').trim()
  if (!name) throw new Error('B站接口未返回昵称（该 UID 可能不存在）')
  return { mid: id, name: name, face: absUrl(card.face), sign: String(card.sign || '').slice(0, 120) }
}

// ── B站：取投稿列表 ──
// 🚨 两条路，**先后顺序即稳定性顺位**（2026-11-04 本机实测）：
//   ① `x/series/recArchivesByKeywords`：无需签名、无需 Cookie，连续请求稳定 200 / code=0 ← 首选
//   ② `search/type`：**严格限流**（首次 200，紧接着同参数就 412「request was banned」），
//      且必须带 `Origin`、**绝不能带 Accept**（带了立刻 412）、带 Referer 会被拦成 HTML。
//      ⇒ 只作兜底，且按返回项 `mid` 精确过滤（同名 UP主极多，不过滤会把别人的投稿推进群）。
async function biliFeedItems(mid, name, max) {
  const t0 = Date.now()
  const diag = []
  const id = String(mid || '').trim()
  const want = Math.max(1, Math.min(20, Number(max) || 5))
  if (!/^\d+$/.test(id)) {
    return { items: [], diag: diag, source: '', reason: 'B站 UID 应为纯数字（主页 space.bilibili.com/<数字>）' }
  }
  const left = function () { return Math.max(1500, Math.min(6000, FEED_BUDGET_MS - (Date.now() - t0))) }

  // ① 首选：UP主投稿归档（稳定）。B站对本机 IP 是**短窗口限流**：同一接口常在几秒后被放行，
  //    故失败（412 / 0 / 非 JSON）时**退避重试一次**，能显著提高实际成功率（实测有效）。
  const u1 = 'https://api.bilibili.com/x/series/recArchivesByKeywords?mid=' + id + '&keywords=&ps=' + want
  const parseArchives = function (r, j) {
    if (!r || r.status !== 200 || !j || j.code !== 0) return []
    const arr = (j.data && (j.data.archives || j.data.list)) || []
    return arr.slice(0, want).map(function (x) {
      const bvid = String(x.bvid || '').trim()
      const aid = String(x.aid || '')
      return {
        id: bvid || aid,
        title: stripTags(x.title).slice(0, 120),
        url: bvid ? ('https://www.bilibili.com/video/' + bvid) : ('https://www.bilibili.com/video/av' + aid),
        cover: httpsify(absUrl(x.pic)),
        ts: (Number(x.pubdate || x.ctime || 0) || 0) * 1000,
        kind: '视频',
        digest: stripTags(x.desc || '').slice(0, 120),
      }
    }).filter(function (x) { return !!x.id && !!x.title })
  }
  let r1 = await biliGet(u1, { Referer: 'https://space.bilibili.com/' + id + '/video' }, left())
  let j1 = null
  try { j1 = JSON.parse(r1.body) } catch (e) { j1 = null }
  _diagPush(diag, 'bili:archives', u1, r1, j1 ? { code: j1.code, msg: j1.message || j1.msg } : null)
  let items1 = parseArchives(r1, j1)
  if (!items1.length) {
    // 退避一次（限流窗口通常很短）；这段时间不计入「失败」，只有第二次也失败才记第二条 diag
    await new Promise(function (res) { setTimeout(res, 1200) })
    const r1b = await biliGet(u1, { Referer: 'https://space.bilibili.com/' + id + '/video' }, left())
    let j1b = null
    try { j1b = JSON.parse(r1b.body) } catch (e) { j1b = null }
    _diagPush(diag, 'bili:archives:retry', u1, r1b, j1b ? { code: j1b.code, msg: j1b.message || j1b.msg } : null)
    items1 = parseArchives(r1b, j1b)
    if (items1.length) return { items: items1, diag: diag, source: 'bilibili' }
    if (r1b && r1b.status === 200 && j1b && j1b.code === 0) {
      diag.push({ tag: 'bili:archives:empty', status: 200, msg: '归档接口返回 0 条' })
    }
  } else {
    return { items: items1, diag: diag, source: 'bilibili' }
  }

  // ② 兜底：关键字搜索 + mid 精确过滤
  let upName = String(name || '').trim()
  if (!upName) {
    try { upName = (await biliUserInfo(id, { timeoutMs: 4000 })).name } catch (e) {
      return { items: [], diag: diag, source: '', reason: '取 UP主昵称失败：' + _err(e) }
    }
  }
  const u2 = 'https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=' +
    encodeURIComponent(upName) + '&page=1'
  const r2 = await biliGet(u2, { Origin: 'https://search.bilibili.com' }, left())
  let j2 = null
  try { j2 = JSON.parse(r2.body) } catch (e) { j2 = null }
  _diagPush(diag, 'bili:search', u2, r2, j2 ? { code: j2.code, msg: j2.message || j2.msg } : null)
  if (!r2 || r2.status !== 200) {
    return { items: [], diag: diag, source: '', reason: 'B站投稿接口均未成功：归档接口 ' + ((r1 && r1.status) || 0) + '、搜索接口 ' + ((r2 && r2.status) || 0) + '（搜索接口限流较严，稍后自动重试）' }
  }
  if (!j2) return { items: [], diag: diag, source: '', reason: 'B站搜索接口返回非 JSON（被反爬拦截成 HTML）' }
  if (j2.code !== 0) return { items: [], diag: diag, source: '', reason: 'B站搜索接口 code=' + j2.code + '（' + String(j2.message || j2.msg || '') + '）' }
  const rows = (j2.data && j2.data.result) || []
  const mine = rows.filter(function (x) { return String((x && x.mid) || '') === id })
  const items2 = mine.slice(0, want).map(function (x) {
    const bvid = String(x.bvid || '').trim()
    const arcurl = String(x.arcurl || '').trim()
    return {
      id: bvid || arcurl || String(x.aid || ''),
      title: stripTags(x.title).slice(0, 120),
      url: bvid ? ('https://www.bilibili.com/video/' + bvid) : arcurl,
      cover: httpsify(absUrl(x.pic)),
      ts: (Number(x.pubdate || 0) || 0) * 1000,
      kind: '视频',
      digest: stripTags(x.description || '').slice(0, 120),
    }
  }).filter(function (x) { return !!x.id && !!x.title })
  if (!items2.length) {
    return {
      items: [], diag: diag, source: '',
      reason: 'B站搜索返回 ' + rows.length + ' 条，但其中没有属于该 UP主（mid=' + id + '）的投稿（可能该 UP主近期无投稿）',
    }
  }
  return { items: items2, diag: diag, source: 'bilibili' }
}

// ── 通用 RSS 抓取 ──
async function rssFeedItems(feedUrl, max) {
  const diag = []
  const url = String(feedUrl || '').trim()
  const want = Math.max(1, Math.min(20, Number(max) || 10))
  if (!isHttpUrl(url)) return { items: [], diag: diag, source: '', reason: 'Feed 地址必须是 http(s) 链接' }
  const r = await httpGet(url, { Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*' }, 6000)
  _diagPush(diag, 'rss', url, r, null)
  if (!r || r.status !== 200) {
    return { items: [], diag: diag, source: '', reason: 'RSS 源返回 HTTP ' + ((r && r.status) || 0) + (r && r.err ? '（' + r.err + '）' : '') }
  }
  const items = parseRss(r.body)
  if (!items.length) return { items: [], diag: diag, source: '', reason: 'RSS 源已取回但没解析到条目（检查 Feed 地址是否为该内容的专属订阅地址）' }
  return { items: items.slice(0, want), diag: diag, source: 'rss' }
}

// ── 微博：只有 https 聚合源(RSS) 这条路真实可用 ──
// 实测 m.weibo.cn 返回 432 风控、PC ajax 返回 Forbidden，且微博无「取任意博主微博」的免授权接口。
// ⇒ 无 feedUrl 时**真发一次**请求把真实失败码记进 diag，再明确指路（不能只说「稍后重试」）。
async function weiboFeedItems(uid, feedUrl, max) {
  const diag = []
  const feed = String(feedUrl || '').trim()
  if (isHttpUrl(feed)) {
    const r = await rssFeedItems(feed, max)
    return { items: r.items, diag: r.diag, source: r.source, reason: r.reason }
  }
  const id = String(uid || '').trim()
  const url = 'https://m.weibo.cn/api/container/getIndex?containerid=107603' + encodeURIComponent(id)
  const r = await httpGet(url, { 'User-Agent': UA_M, Referer: 'https://m.weibo.cn/' }, 5000)
  let j = null
  try { j = JSON.parse(r.body) } catch (e) { j = null }
  _diagPush(diag, 'weibo:m', url, r, j ? { code: (j.ok === undefined ? undefined : j.ok) } : null)
  return {
    items: [], diag: diag, source: '',
    reason: '微博接口需登录态（HTTP ' + ((r && r.status) || 0) + '），平台限制无法匿名抓取：请在订阅里填写 https 聚合源(RSS)地址',
  }
}

// ── 公众号：uid 是 http ⇒ RSS；否则用自建服务(fakeid) ──
async function wechatMpFeedItems(uid, name, cfg, max) {
  const diag = []
  const id = String(uid || '').trim()
  const want = Math.max(1, Math.min(20, Number(max) || 10))
  if (!id) return { items: [], diag: diag, source: '', reason: '公众号标识为空（需 fakeid 或 RSS 地址）' }

  if (isHttpUrl(id)) {
    const r = await rssFeedItems(id, want)
    return { items: r.items, diag: r.diag, source: r.source, reason: r.reason }
  }

  const base = String((cfg && cfg.enabled !== false && cfg.baseUrl) || '').trim().replace(/\/+$/, '')
  if (!isHttpUrl(base)) {
    return {
      items: [], diag: diag, source: '',
      reason: '未配置公众号文章服务（自建服务未填或已停用）：请到「文章源设置」填地址，或改用 RSS 地址订阅',
    }
  }
  const url = base + '/api/public/articles?fakeid=' + encodeURIComponent(id) + '&begin=0&count=' + want
  const hdr = { Accept: 'application/json, text/plain, */*', Referer: base + '/' }
  const tk = String((cfg && cfg.token) || '').trim()
  if (tk) hdr.Authorization = 'Bearer ' + tk // 令牌只走 Header，绝不拼进 URL（防落访问日志）
  const r = await httpGet(url, hdr, 6000)
  let j = null
  try { j = JSON.parse(r.body) } catch (e) { j = null }
  _diagPush(diag, 'mp:api', url, r, j ? { msg: j.message || j.msg } : null)
  if (!r || r.status !== 200) {
    return { items: [], diag: diag, source: '', reason: '文章服务返回 HTTP ' + ((r && r.status) || 0) + '（4xx 多为登录态过期，需重新扫码）' + (r && r.err ? '（' + r.err + '）' : '') }
  }
  const raw = (j && j.data && (j.data.articles || j.data.list)) || (j && (j.articles || j.list)) ||
    (Array.isArray(j && j.data) ? j.data : (Array.isArray(j) ? j : []))
  const items = (Array.isArray(raw) ? raw : []).map(function (x) {
    const aid = String((x && (x.aid || x.id || x.article_id)) || '').trim()
    const link = String((x && (x.link || x.url)) || '').trim()
    const title = stripTags((x && (x.title || x.article_title)) || '').slice(0, 120)
    const t = Number((x && (x.update_time || x.publish_time || x.create_time)) || 0)
    return {
      id: aid || link || title,
      title: title,
      url: link,
      cover: absUrl((x && (x.cover || x.pic_url || x.thumb_url)) || ''),
      ts: t ? (t > 1e12 ? t : t * 1000) : 0,
      kind: '文章',
      digest: stripTags((x && (x.digest || x.summary || x.desc)) || '').slice(0, 120),
    }
  }).filter(function (x) { return !!x.id && !!x.title })
  if (!items.length) {
    const msg = String((j && (j.message || j.msg)) || '')
    return { items: [], diag: diag, source: '', reason: msg ? ('文章服务未返回条目（' + msg.slice(0, 80) + '）') : '文章服务未返回条目（多为登录态过期，需重新扫码）' }
  }
  return { items: items.slice(0, want), diag: diag, source: 'wechat-api' }
}

// ════════════════════════════════════════════════════════════
//  关键词订阅的「内容源」
// ════════════════════════════════════════════════════════════
// 🚨 2026-11-07 修复「一键推送 → 抓取未返回内容 → 推送失败」（截图实证）：
//   旧 sina_news 抓「新浪滚动新闻固定 50 条」，再对 title+keywords+intro 做**整串精确包含**匹配。
//   实测滚动 JSON 的 keywords 恒为空串，而「热点新闻」这类主题/类目词不会出现在任何新闻标题里
//   ⇒ 恒出 0 条；旧 baidu_news 更是**从未写解析的占位函数**，无论响应是什么都 return []。
//   两个源一起恒空，聚合层拿不到条目 ⇒ test_push 直接 502。
//   云端 qq-bot-api 早在 2026-10-08 就改成「按关键词检索」，桌面端没跟上（两端漂移）。
// 现在（2026-11-07 本机实抓取证）：
//   · sina_news  interface.sina.cn/homepage/search.d.json?type=all&q= → 200 / JSON / count 上千 / 标题真相关
//   · baidu_news news.baidu.com/ns 301 → www.baidu.com/s?tn=news → 200 / 约 400KB / h3 结果条目，真解析
//   · 只有「检索接口本身异常」才退最新滚动，且显式标 matchMode=latest + note，绝不静默冒充关键词命中
//   · weibo / zhihu 仍是平台登录态限制，如实报原因，不伪造条目
const KW_SINA_SEARCH = 'https://interface.sina.cn/homepage/search.d.json?type=all&page=1&q='
const KW_SINA_ROLL = 'https://feed.mix.sina.com.cn/api/roll/get?pageid=153&lid=2509&num=50&page=1'
const KW_BAIDU_NS = 'https://news.baidu.com/ns?word='
const KW_RELIABLE_FALLBACK = ['sina_news']
const KW_LATEST_NOTE = '关键词检索暂不可用，以下为最新滚动新闻（未按关键词筛选）'

// 新浪 datetime 形如「2026-11-05 22:20:43」；统一斜杠写法避免被当成 UTC 而错 8 小时
function _kwTimeMs(v) {
  const s = String(v || '').trim()
  if (!s) return 0
  const t = Date.parse(s.replace(/-/g, '/'))
  return Number.isFinite(t) ? t : 0
}
function _kwAttr(attrs, name) {
  const m = String(attrs || '').match(new RegExp(name + '="([^"]*)"', 'i'))
  return m ? _decodeEntities(m[1]).trim() : ''
}

// 新浪「按关键词检索」—— 与云端 _kwFetchSinaNews2 同口径（type=all，type=news 实测 403）
async function _kwSinaSearch(keyword, max, diag) {
  const url = KW_SINA_SEARCH + encodeURIComponent(String(keyword || '').trim())
  const r = await httpGet(url, {
    Accept: 'application/json, text/plain, */*',
    Referer: 'https://interface.sina.cn/',
  }, 6000)
  let j = null
  try { j = JSON.parse(r.body) } catch (e) { j = null }
  _diagPush(diag, 'kw:sina:search', url, r, j && j.result ? { code: j.result.count } : null)
  if (!r || r.status !== 200) return { items: [], why: '新浪检索 HTTP ' + ((r && r.status) || 0) + (r && r.err ? '（' + r.err + '）' : '') }
  if (!j) return { items: [], why: '新浪检索返回非 JSON（可能被限流成 HTML / 空响应）' }
  const rows = (j.result && j.result.list) || []
  if (!Array.isArray(rows) || !rows.length) return { items: [], why: '新浪检索无「' + keyword + '」相关结果' }
  const seen = {}
  const items = []
  for (const x of rows) {
    const title = stripTags((x && (x.title || x.origin_title)) || '').slice(0, 120)
    const link = String((x && x.url) || '').trim()
    // 没有可点链接或标题过短的条目一律丢弃：绝不推出「点不开」的死条
    if (!title || title.length < 4 || !isHttpUrl(link) || seen[link]) continue
    seen[link] = 1
    items.push({
      id: String((x && x.id) || link),
      title: title,
      url: link,
      cover: httpsify(absUrl((x && x.imgurl) || '')),
      ts: _kwTimeMs(x && x.datetime),
      kind: '新闻',
      digest: stripTags((x && x.intro) || '').slice(0, 120),
      media: stripTags((x && x.media) || '').slice(0, 40),
      matchMode: 'search',
    })
    if (items.length >= max) break
  }
  return { items: items, why: items.length ? '' : ('新浪检索返回 ' + rows.length + ' 条，但都缺可点链接或有效标题') }
}

// 检索接口异常时的兜底：真滚动新闻，但**不做关键词过滤**并显式标注，绝不冒充命中
async function _kwSinaRollLatest(keyword, max, diag) {
  const r = await httpGet(KW_SINA_ROLL, { Accept: 'application/json, */*' }, 6000)
  let j = null
  try { j = JSON.parse(r.body) } catch (e) { j = null }
  _diagPush(diag, 'kw:sina:latest', KW_SINA_ROLL, r, j && j.result && j.result.status ? { code: j.result.status.code } : null)
  if (!r || r.status !== 200 || !j) return { items: [], why: '新浪滚动新闻也不可用（HTTP ' + ((r && r.status) || 0) + '）' }
  const rows = (j.result && j.result.data) || []
  const items = []
  for (const x of rows) {
    const title = stripTags((x && x.title) || '').slice(0, 120)
    const link = String((x && x.url) || '').trim()
    if (!title || title.length < 4 || !isHttpUrl(link)) continue
    items.push({
      id: String((x && (x.docid || x.url)) || ''),
      title: title,
      url: link,
      cover: httpsify(absUrl((x && (x.img || x.pic)) || '')),
      ts: (Number((x && (x.intime || x.ctime)) || 0) || 0) * 1000,
      kind: '新闻',
      digest: stripTags((x && (x.intro || x.summary)) || '').slice(0, 120),
      media: stripTags((x && x.media_name) || '').slice(0, 40),
      matchMode: 'latest',
    })
    if (items.length >= max) break
  }
  return { items: items, why: items.length ? '' : '新浪滚动新闻无可用条目', note: items.length ? KW_LATEST_NOTE : '' }
}

async function _kwSinaNews(keyword, max, diag) {
  const r = await _kwSinaSearch(keyword, max, diag)
  if (r.items.length) return r
  // 「真的搜不到结果」必须如实失败，不能拿不相关的滚动新闻充数；只有接口异常才启用兜底。
  const unavailable = /HTTP |非 JSON|限流/.test(r.why || '')
  if (!unavailable) return r
  const fb = await _kwSinaRollLatest(keyword, max, diag)
  if (!fb.items.length) return { items: [], why: r.why + '；' + fb.why, note: '' }
  return { items: fb.items, why: '', note: fb.note }
}

// 百度资讯：news.baidu.com/ns 会 301 到 www.baidu.com/s?tn=news，httpGet 已跟随重定向。
// 实测结果条目是 <h3><a href="原文" aria-label="标题：...">，摘要在 aria-label="摘要…摘要结束"，
// 封面在同结果块 <img src="https://t7.baidu.com/...">；类名带哈希后缀，只按语义标签取，不认死类名。
async function _kwBaiduNews(keyword, max, diag) {
  const url = KW_BAIDU_NS + encodeURIComponent(String(keyword || '').trim()) + '&tn=news&from=news&cl=2&rn=20&ct=1'
  const r = await httpGet(url, {
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9',
    Referer: 'https://news.baidu.com/',
  }, 6000)
  const html = String((r && r.body) || '')
  const blocked = /百度安全验证|请输入验证码/.test(html) || html.length < 5000
  _diagPush(diag, 'kw:baidu', url, r, blocked ? { msg: '返回验证/降级页' } : null)
  if (!r || r.status !== 200) return { items: [], why: '百度资讯 HTTP ' + ((r && r.status) || 0) + (r && r.err ? '（' + r.err + '）' : '') }
  if (blocked) return { items: [], why: '百度返回安全验证/降级页（' + html.length + ' 字节），需人工验证，代码侧无解' }
  const re = /<h3[^>]*>\s*<a\b([^>]*)>([\s\S]*?)<\/a>\s*<\/h3>/g
  const marks = []
  let m
  while ((m = re.exec(html)) !== null && marks.length < 40) marks.push({ attrs: m[1], inner: m[2], at: m.index, end: re.lastIndex })
  const items = []
  const seen = {}
  for (let i = 0; i < marks.length && items.length < max; i++) {
    const mk = marks[i]
    const link = _kwAttr(mk.attrs, 'href')
    const aria = _kwAttr(mk.attrs, 'aria-label')
    const title = stripTags(/^标题[：:]/.test(aria) ? aria.replace(/^标题[：:]\s*/, '') : mk.inner).slice(0, 120)
    if (!isHttpUrl(link) || title.length < 4 || seen[link]) continue
    seen[link] = 1
    const block = html.slice(mk.at, Math.min(html.length, marks[i + 1] ? marks[i + 1].at : mk.at + 4000))
    const sm = block.match(/aria-label="摘要([\s\S]*?)摘要结束/i)
    const im = block.match(/<img[^>]+src="(https?:\/\/[^"]+)"/i)
    items.push({
      id: link,
      title: title,
      url: link,
      cover: httpsify(_decodeEntities(im ? im[1] : '')),
      ts: 0,
      kind: '新闻',
      digest: stripTags(sm ? sm[1] : '').slice(0, 120),
      media: '',
      matchMode: 'search',
    })
  }
  return { items: items, why: items.length ? '' : ('百度资讯结果页已取回 ' + html.length + ' 字节，但未解析到 h3 新闻条目（结构可能变动）') }
}

async function _kwWeibo(keyword, max, diag) {
  const url = 'https://s.weibo.com/weibo?q=' + encodeURIComponent(keyword)
  const r = await httpGet(url, { 'User-Agent': UA_PC, Referer: 'https://s.weibo.com/' }, 6000)
  const needLogin = /登录|登录后才能|passport|visitor/i.test(String(r.body || '').slice(0, 2000))
  _diagPush(diag, 'kw:weibo', url, r, needLogin ? { msg: '需登录态' } : null)
  if (!r || r.status !== 200) return { items: [], why: 'HTTP ' + ((r && r.status) || 0) + '（微博搜索需登录态）' }
  return { items: [], why: '微博搜索需登录态（匿名访问被重定向到登录页），平台限制' }
}

async function _kwZhihu(keyword, max, diag) {
  const url = 'https://www.zhihu.com/api/v4/search_v3?t=general&q=' + encodeURIComponent(keyword) + '&correction=1&offset=0&limit=20'
  const r = await httpGet(url, { Accept: 'application/json, */*' }, 6000)
  let j = null
  try { j = JSON.parse(r.body) } catch (e) { j = null }
  _diagPush(diag, 'kw:zhihu', url, r, j && j.error ? { code: (j.error.code || j.error.name) } : null)
  if (!r || r.status !== 200) return { items: [], why: 'HTTP ' + ((r && r.status) || 0) + '（知乎接口需身份验证）' }
  if (!j) return { items: [], why: '返回非 JSON' }
  if (j.error) return { items: [], why: '知乎接口报错 ' + String(j.error.name || j.error.code || '') + '（需登录态）' }
  const rows = (j.data || []).map(function (x) { return (x && (x.object || x.highlight)) || null }).filter(Boolean)
  const items = rows.slice(0, max).map(function (o) {
    const id = String(o.id || o.token || '')
    return {
      id: id,
      title: stripTags(o.title || o.question && o.question.name || '').slice(0, 120),
      url: id ? ('https://www.zhihu.com/question/' + id) : '',
      cover: '',
      ts: (Number(o.created_time || o.updated_time || 0) || 0) * 1000,
      kind: '问答',
      digest: stripTags(o.excerpt || '').slice(0, 120),
    }
  }).filter(function (x) { return !!x.id && !!x.title })
  return { items: items, why: items.length ? '' : '已取回但无可解析条目' }
}

const KW_FETCHERS = { sina_news: _kwSinaNews, baidu_news: _kwBaiduNews, weibo: _kwWeibo, zhihu: _kwZhihu }

// 多源聚合：逐源尝试、按 id 去重、凑够 max 即停；used 记录**真实出数**的源（不谎报配置值）。
// 云端 _kwFetchItems2 同款兜底：配置的源全部为空时，再用可靠源 sina_news 抓一轮；
// used / notes 一律如实回吐，供推送文案标注「实际用的源」和「是否走了未按关键词筛选的兜底」。
async function kwFetchItems(keywords, sources, max, diag) {
  const kws = (Array.isArray(keywords) ? keywords : [keywords]).map(function (s) { return String(s || '').trim() }).filter(Boolean)
  const primary = (Array.isArray(sources) && sources.length ? sources : KW_RELIABLE_FALLBACK.slice())
    .filter(function (s) { return !!KW_FETCHERS[s] })
  const want = Math.max(1, Math.min(20, Number(max) || 5))
  const out = []
  const used = []
  const seen = {}
  const reasons = []
  const notes = []
  const t0 = Date.now()
  const run = async function (srcs) {
    for (const src of srcs) {
      if (out.length >= want) break
      if (Date.now() - t0 > FEED_BUDGET_MS) { reasons.push('抓取预算耗尽（已用时 ' + Math.round((Date.now() - t0) / 1000) + 's）'); break }
      for (const kw of kws.slice(0, 3)) {
        if (out.length >= want) break
        let r
        try { r = await KW_FETCHERS[src](kw, want - out.length, diag) } catch (e) { r = { items: [], why: '异常：' + _err(e) } }
        const got = (r && r.items) || []
        if (got.length && used.indexOf(src) < 0) used.push(src)
        if (!got.length && r && r.why) reasons.push(src + '：' + r.why)
        if (r && r.note && notes.indexOf(r.note) < 0) notes.push(r.note)
        for (const it of got) {
          if (out.length >= want) break
          if (seen[it.id]) continue
          seen[it.id] = 1
          out.push(it)
        }
      }
    }
  }
  await run(primary)
  if (!out.length && primary.indexOf(KW_RELIABLE_FALLBACK[0]) < 0) await run(KW_RELIABLE_FALLBACK)
  return { items: out, used: used, reasons: reasons, notes: notes }
}

// 兜底标注唯一口径：检索接口异常时抓回来的是「最新滚动新闻」，不是关键词命中结果。
// 关键词订阅（actions/keyword.js）与新闻速递（actions/tasks.js）共用这一份，
// 避免两处文案漂移后出现「一处标了 ⚠️、另一处静默把不相关新闻当命中发出去」。
function kwFetchNotice(fetched) {
  const f = fetched || {}
  const notes = Array.isArray(f.notes) ? f.notes : []
  const hasLatest = (f.items || []).some(function (x) { return x && x.matchMode === 'latest' })
  if (!hasLatest && !notes.length) return ''
  return '⚠️ ' + (notes[0] || KW_LATEST_NOTE || '部分内容未按关键词筛选')
}

// 按时间倒序（ts=0 视为未知，排在后面但保持源内顺序）
function sortByTsDesc(items) {
  return (Array.isArray(items) ? items.slice() : []).sort(function (a, b) {
    const ta = Number(a && a.ts) || 0
    const tb = Number(b && b.ts) || 0
    if (!ta && !tb) return 0
    if (!ta) return 1
    if (!tb) return -1
    return tb - ta
  })
}

module.exports = {
  UA_PC, UA_M, FETCH_TIMEOUT_MS,
  httpGet, biliGet, biliCooldownLeft, biliGateStats, resetBiliGate,
  stripTags, absUrl, isHttpUrl, httpsify, parseRss, sortByTsDesc,
  biliUserInfo, biliFeedItems, rssFeedItems, weiboFeedItems, wechatMpFeedItems,
  kwFetchItems, kwFetchNotice, KW_FETCHERS, KW_RELIABLE_FALLBACK, KW_LATEST_NOTE,
}
