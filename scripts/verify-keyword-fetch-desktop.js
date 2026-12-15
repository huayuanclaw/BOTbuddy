/**
 * 守卫：桌面端「关键词订阅 · 抓取 → 推送」链路（2026-11-07 推送失败修复）
 * ─────────────────────────────────────────────────────────────
 * 用户截图：一键推送 → 「抓取未返回内容（关键词：热点新闻；已尝试来源：新浪新闻、百度新闻）。
 *   原因：sina_news: 已取回新浪滚动新闻 50 条，其中标题/关键词不含「热点新闻」；
 *         baidu_news: 页面已取回但未解析到新闻条目（百度结果页结构变动）」
 *
 * 根因（两条都不是「平台没新闻」，是桌面端代码坏）：
 *   ① server/src/feeds.js::_kwSinaRoll 抓**固定滚动 50 条**再对标题做整串精确包含匹配；
 *      滚动 JSON 的 keywords 实测恒空串，「热点新闻」这类主题词永不出现在标题里 ⇒ 恒 0 条。
 *      云端 qq-bot-api 早在 2026-10-08 已改「按关键词检索」，桌面端没跟上（两端漂移）。
 *   ② _kwBaiduNews 是**从未写解析的占位函数**：无论响应是什么都 return {items:[]}，
 *      再编一句「结果页结构变动」当理由 —— 实抓 news.baidu.com/ns 301 → 200 / 约 400KB / h3 结果条目。
 *
 * 本守卫用 monkeypatch 假 fetch + 假库 + 假 QQ 客户端**真跑真实模块**（不是正则自嗨）：
 *   · 真跑 kwFetchItems / KW_FETCHERS / test_push / run_scheduled
 *   · 断言搜索 URL、字段映射、死链丢弃、去重、https 封面、matchMode
 *   · 断言百度 h3 DOM 真解析、反爬页如实失败
 *   · 断言「真的搜不到结果」绝不拿滚动新闻冒充命中；只有接口异常才兜底且显式标注
 *   · 断言 MOCK 一律判失败、不假绿
 *
 * 运行：node scripts/verify-keyword-fetch-desktop.js   （退出码 0 = 全通过）
 */
const fs = require('fs')
const path = require('path')
const Module = require('module')

const ROOT = path.resolve(__dirname, '..')
const FEEDS_P = path.join(ROOT, 'server', 'src', 'feeds.js')
const KW_P = path.join(ROOT, 'server', 'src', 'actions', 'keyword.js')
const QQ_P = path.join(ROOT, 'server', 'src', 'qqClient.js')
const read = (p) => { const s = fs.readFileSync(p, 'utf8'); if (!s.trim()) throw new Error('空文件：' + p); return s }

let pass = 0, fail = 0
function ok(label, cond, detail) {
  if (cond) { pass++; console.log('  ✅ ' + label) }
  else { fail++; console.log('  ❌ ' + label + (detail ? '  → ' + detail : '')) }
}
function section(t) { console.log('\n' + t) }

// 剔注释：按行删 // + 字符串状态机删 /* */；自证保留 ≥60%，否则提取不可信
function stripComments(src) {
  let out = '', i = 0
  while (i < src.length) {
    const c = src[i], d = src[i + 1]
    if (c === '\\' && d) { out += c + d; i += 2; continue }
    if (c === '"' || c === "'" || c === '`') {
      const q = c; out += c; i++
      while (i < src.length) {
        const x = src[i]
        if (x === '\\') { out += x + (src[i + 1] || ''); i += 2; continue }
        out += x; i++
        if (x === q) break
      }
      continue
    }
    if (c === '/' && d === '/') { while (i < src.length && src[i] !== '\n') i++; continue }
    if (c === '/' && d === '*') { i += 2; while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++; i += 2; continue }
    out += c; i++
  }
  return out
}

// ── 假 HTTP：httpGet 内部用的是全局 fetch，替换后真跑真实模块 ──
const realFetch = global.fetch
let fetchCalls = []
function resp(spec) {
  const s = spec || { status: 200, body: '' }
  return { status: s.status, text: async () => String(s.body || ''), headers: { get: () => '' } }
}
function installFetch(map) {
  fetchCalls = []
  global.fetch = async function (url) {
    const u = String(url)
    fetchCalls.push(u)
    if (u.indexOf('interface.sina.cn/homepage/search.d.json') >= 0) return resp(map.sina)
    if (u.indexOf('feed.mix.sina.com.cn/api/roll/get') >= 0) return resp(map.roll)
    if (u.indexOf('news.baidu.com/ns') >= 0 || u.indexOf('www.baidu.com/s?') >= 0) return resp(map.baidu)
    if (u.indexOf('s.weibo.com') >= 0) return resp(map.weibo || { status: 200, body: '<html>登录后才能查看</html>' })
    if (u.indexOf('zhihu.com') >= 0) return resp(map.zhihu || { status: 401, body: '{"error":{"code":401}}' })
    return resp({ status: 404, body: '' })
  }
}
function restoreFetch() { global.fetch = realFetch }

// ── fixture ──
const SINA_OK = {
  status: 200,
  body: JSON.stringify({
    result: {
      count: 1772,
      list: [
        { id: 'n1', title: '每日甘肃网11月5日甘肃<em>热点新闻</em>回顾', url: 'https://finance.sina.com.cn/a.shtml', imgurl: 'http://n.sinaimg.cn/a.jpg', intro: '摘要一', datetime: '2026-11-05 22:20:43', media: '每日甘肃网' },
        { id: 'n2', title: '11月5日十大热点新闻，十五五新建铁路1.5万公里', url: 'https://k.sina.com.cn/b.html', imgurl: '//n.sinaimg.cn/b.jpg', intro: '摘要二', datetime: '2026-11-05 08:13:07', media: '星辰失控者' },
        { id: 'n3', title: '热点新闻事件：中期选举刺刀见红', url: 'https://k.sina.com.cn/c.html', imgurl: '', intro: '', datetime: '2026-11-04 10:00:00', media: '' },
        { id: 'n4', title: '热点', url: 'https://k.sina.com.cn/short.html', imgurl: '', intro: '', datetime: '', media: '' },
        { id: 'n5', title: '这条没有可点链接，必须丢弃', url: 'javascript:void(0)', imgurl: '', intro: '', datetime: '', media: '' },
        { id: 'n6', title: '重复链接第二条，必须去重', url: 'https://finance.sina.com.cn/a.shtml', imgurl: '', intro: '', datetime: '', media: '' },
        { id: 'n7', title: '国际热点新闻速览第六篇', url: 'https://k.sina.com.cn/d.html', imgurl: '', intro: '', datetime: '', media: '' },
        { id: 'n8', title: '国内热点新闻速览第七篇', url: 'https://k.sina.com.cn/e.html', imgurl: '', intro: '', datetime: '', media: '' },
      ],
    },
  }),
}
const SINA_EMPTY = { status: 200, body: JSON.stringify({ result: { count: 0, list: [] } }) }
const ROLL_OK = {
  status: 200,
  body: JSON.stringify({
    result: {
      status: { code: 0 },
      data: [
        { docid: 'r1', title: '最新滚动新闻甲（与关键词无关）', url: 'https://news.sina.com.cn/r1', img: '//n.sinaimg.cn/r1.jpg', intime: 1794000000, intro: '滚动摘要', media_name: '新浪新闻' },
        { docid: 'r2', title: '最新滚动新闻乙（与关键词无关）', url: 'https://news.sina.com.cn/r2', img: '', intime: 1793990000, intro: '', media_name: '' },
      ],
    },
  }),
}
// 真实结构片段（2026-11-07 实抓取证），末尾 padding 到 >5000 字节以越过「降级页」长度判据
const BAIDU_ITEM = function (n, title, href, img) {
  return '<h3 class="news-title_1YtI1 "><a href="' + href + '" target="_blank" class="news-title-font_1xS-F" aria-label="标题：' + title + '">' + title + '</a></h3>' +
    '<div class="c-row"><div class="c-span3"><img src="' + img + '" alt=""></div>' +
    '<div class="c-span9"><span aria-label="发布于：昨天13:36">昨天13:36</span>' +
    '<span aria-label="摘要 ' + title + ' 的详细摘要文本内容 摘要结束，点击查看详情"></span></div></div>'
}
const BAIDU_OK = {
  status: 200,
  body: '<!--STATUS OK-->' + BAIDU_ITEM(1, '11月5日新闻早知道昨夜今晨热点不容错过', 'https://baijiahao.baidu.com/s?id=1&amp;wfr=spider&amp;for=pc', 'http://t7.baidu.com/it/u=1') +
    BAIDU_ITEM(2, '来了网罗11月3日热点新闻', 'https://www.cnhubei.com/content/2026-11/03/content_1.html', 'https://t8.baidu.com/it/u=2') +
    BAIDU_ITEM(3, '每日甘肃网10月29日甘肃热点新闻回顾', 'https://example.com/news/3.html', 'https://t9.baidu.com/it/u=3') +
    '<!-- ' + 'x'.repeat(6000) + ' -->',
}
const BAIDU_BLOCKED = { status: 200, body: '<html>百度安全验证 请输入验证码 timeout-feedback</html>' }
const ALL_DOWN = { sina: { status: 403, body: '' }, roll: { status: 403, body: '' }, baidu: BAIDU_BLOCKED }
const DEFAULT_MAP = { sina: SINA_OK, roll: ROLL_OK, baidu: BAIDU_OK }

// ── 假 QQ 客户端 + 假库：真跑 keyword.js 的 handler ──
let qqCalls = []
let qqResult = { ok: true, configured: true, data: { message_id: 'MSG-1' } }
const fakeQQ = {
  sendGroupMessage: async (id, body) => { qqCalls.push({ kind: 'group', id, body }); return qqResult },
  sendChannelMessage: async (id, body) => { qqCalls.push({ kind: 'channel', id, body }); return qqResult },
  sendC2cMessage: async (id, body) => { qqCalls.push({ kind: 'c2c', id, body }); return qqResult },
}
function installQQ() {
  const m = new Module(QQ_P, module)
  m.filename = QQ_P
  m.loaded = true
  m.exports = fakeQQ
  require.cache[QQ_P] = m
}
const REC = {
  _id: 'S1', botAppId: 'APP1', keywords: ['热点新闻'],
  sources: ['sina_news', 'baidu_news'], pushTo: 'group', groupOpenid: 'G1',
  userOpenid: '', channelId: '', c2cAll: false, style: 'card', enabled: true, cron: '',
}
function makeColl(rec, cfg) {
  return function (name) {
    return {
      findOne: async () => (name === 'keyword_subs' ? rec : null),
      // getCfg / run_scheduled 直接链 .toArray()，find 本身必须同步返回游标对象
      find: () => ({ toArray: async () => (name === 'keyword_subs' ? [rec] : [cfg || {}]) }),
      updateOne: async () => ({}), deleteOne: async () => ({}), insertOne: async () => ({}),
    }
  }
}
const USER = { uid: 'U1', botAppId: 'APP1' }

async function main() {
  // ── S. 源文件与提取自证 ──
  section('S. 源文件与提取自证（守卫自身不许假绿）')
  const feedsRaw = read(FEEDS_P)
  const kwRaw = read(KW_P)
  const feedsClean = stripComments(feedsRaw)
  const kwClean = stripComments(kwRaw)
  ok('S1 两个源文件非空且剔注释后保留 ≥60%',
    feedsRaw.length > 10000 && kwRaw.length > 10000 &&
    feedsClean.length >= feedsRaw.length * 0.6 && kwClean.length >= kwRaw.length * 0.6,
    'feeds=' + feedsRaw.length + '/' + feedsClean.length + ' kw=' + kwRaw.length + '/' + kwClean.length)
  ok('S2 剔注释后仍能取到 kwFetchItems / _kwBaiduNews 函数体（不是固定字符窗）',
    /async function kwFetchItems\([\s\S]{200,}?return \{ items: out/.test(feedsClean) &&
    /async function _kwBaiduNews\([\s\S]{300,}?return \{ items: items/.test(feedsClean))

  // ── A. 源码契约 ──
  section('A. 源码契约：恒空占位与滚动精确匹配必须消失')
  ok('A1 新浪改为真检索接口（type=all，云端同口径）',
    /KW_SINA_SEARCH\s*=\s*'https:\/\/interface\.sina\.cn\/homepage\/search\.d\.json\?type=all&page=1&q='/.test(feedsClean))
  ok('A2 KW_FETCHERS.sina_news 指向检索实现，不再指向滚动过滤函数',
    /KW_FETCHERS\s*=\s*\{\s*sina_news:\s*_kwSinaNews/.test(feedsClean) && !/sina_news:\s*_kwSinaRoll\b/.test(feedsClean))
  ok('A3 🚫 不再对滚动新闻做「整串精确包含」关键词过滤',
    !/const hay\s*=|hay\.indexOf\(kw\)/.test(feedsClean) &&
    !/标题\/关键词不含/.test(feedsClean))
  ok('A4 🚫 百度不再有「结构变动」恒空占位返回',
    !/页面已取回但未解析到新闻条目/.test(feedsClean) &&
    !/return \{ items: \[\], why: '页面已取回/.test(feedsClean))
  ok('A5 百度真写了 h3 结果条目解析 + 摘要/封面提取',
    /<h3\[\^>\]\*>/.test(feedsClean) && /aria-label="摘要/.test(feedsClean) &&
    /<img\[\^>\]\+src=/.test(feedsClean) && /_kwAttr\(mk\.attrs, 'href'\)/.test(feedsClean))
  ok('A6 可靠源兜底恒为 sina_news，且聚合层真的会跑第二轮',
    /KW_RELIABLE_FALLBACK\s*=\s*\['sina_news'\]/.test(feedsClean) &&
    /if \(!out\.length && primary\.indexOf\(KW_RELIABLE_FALLBACK\[0\]\) < 0\) await run\(KW_RELIABLE_FALLBACK\)/.test(feedsClean))
  ok('A7 兜底新闻带 matchMode=latest + 显式 note，不静默冒充命中',
    /matchMode:\s*'latest'/.test(feedsClean) && /KW_LATEST_NOTE/.test(feedsClean) &&
    /if \(!unavailable\) return r/.test(feedsClean))
  // 计数只数**调用点**（const notice = ...），不把函数定义那一处算进去。
  // 判定实现已收口到 feeds.kwFetchNotice：keyword.js 只留薄委托，避免与新闻速递两处漂移。
  ok('A8 keyword.js 两条推送路径都调用 kwFetchNotice，判定与文案收口在 feeds.js',
    (kwClean.match(/const notice = kwFetchNotice\(fetched\)/g) || []).length === 2 &&
    /function kwFetchNotice\(fetched\) \{\s*return feeds\.kwFetchNotice\(fetched\)/.test(kwClean) &&
    /function kwFetchNotice\(fetched\)[\s\S]{0,400}?matchMode === 'latest'/.test(feedsClean) &&
    /kwFetchItems, kwFetchNotice, KW_FETCHERS/.test(feedsClean))
  ok('A9 源清单常量未漂移（守卫 verify-keyword-center-ui 仍成立）',
    /const KW_SOURCES = \['sina_news', 'weibo', 'baidu_news', 'zhihu'\]/.test(kwClean) &&
    /const KW_DEFAULT_SOURCES = \['sina_news', 'baidu_news'\]/.test(kwClean))
  ok('A10 weibo / zhihu 仍如实报平台登录态限制，不伪造条目',
    /微博搜索需登录态/.test(feedsClean) && /知乎接口需身份验证/.test(feedsClean))

  const feeds = require(FEEDS_P)
  ok('A11 模块可加载且导出检索契约常量',
    typeof feeds.kwFetchItems === 'function' &&
    feeds.KW_RELIABLE_FALLBACK[0] === 'sina_news' &&
    typeof feeds.KW_LATEST_NOTE === 'string' && feeds.KW_LATEST_NOTE.indexOf('未按关键词筛选') > 0)

  // ── B. 真跑新浪检索 ──
  section('B. 真跑 kwFetchItems：新浪按关键词检索（假 fetch，真实模块）')
  installFetch(DEFAULT_MAP)
  let diag = []
  let r = await feeds.kwFetchItems(['热点新闻'], ['sina_news', 'baidu_news'], 5, diag)
  ok('B1 请求的是新浪检索接口，q 带真实关键词、未打滚动接口',
    fetchCalls.some(u => u.indexOf('interface.sina.cn/homepage/search.d.json') >= 0 && u.indexOf('q=%E7%83%AD%E7%82%B9%E6%96%B0%E9%97%BB') >= 0) &&
    !fetchCalls.some(u => u.indexOf('feed.mix.sina.com.cn/api/roll/get') >= 0),
    JSON.stringify(fetchCalls.slice(0, 3)))
  ok('B2 拿到 5 条真条目，标题/链接/封面/时间都来自响应',
    r.items.length === 5 && r.items[0].title === '每日甘肃网11月5日甘肃热点新闻回顾' &&
    r.items[0].url === 'https://finance.sina.com.cn/a.shtml' &&
    r.items[0].digest === '摘要一' && r.items[0].media === '每日甘肃网' && r.items[0].ts > 0,
    JSON.stringify(r.items[0]))
  ok('B3 封面 http→https、协议相对地址补全',
    r.items[0].cover === 'https://n.sinaimg.cn/a.jpg' && r.items[1].cover === 'https://n.sinaimg.cn/b.jpg')
  ok('B4 🚫 短标题 / 死链 / 重复链接都被丢弃',
    !r.items.some(x => x.title === '热点' || x.title.indexOf('没有可点链接') >= 0) &&
    r.items.filter(x => x.url === 'https://finance.sina.com.cn/a.shtml').length === 1)
  ok('B5 每条都标 matchMode=search，used 如实只记真出数的源',
    r.items.every(x => x.matchMode === 'search') && r.used.length === 1 && r.used[0] === 'sina_news' &&
    r.notes.length === 0 && r.reasons.length === 0,
    JSON.stringify({ used: r.used, notes: r.notes, reasons: r.reasons }))
  ok('B6 diag 真记了一跳（tag/status/code），失败有据可查',
    diag.length >= 1 && diag[0].tag === 'kw:sina:search' && diag[0].status === 200 && diag[0].code === 1772)

  // ── C. 真跑百度解析 ──
  section('C. 真跑 KW_FETCHERS.baidu_news：h3 DOM 解析')
  installFetch(DEFAULT_MAP)
  diag = []
  r = await feeds.kwFetchItems(['热点新闻'], ['baidu_news'], 3, diag)
  ok('C1 百度真解析出 3 条（不再恒空）',
    r.items.length === 3 && r.used[0] === 'baidu_news' && r.reasons.length === 0,
    JSON.stringify(r.reasons))
  ok('C2 标题取自 aria-label「标题：」，href 解码 &amp;',
    r.items[0].title === '11月5日新闻早知道昨夜今晨热点不容错过' &&
    r.items[0].url.indexOf('https://baijiahao.baidu.com/s?id=1&') === 0 &&
    r.items[0].url.indexOf('&amp;') < 0)
  ok('C3 摘要与封面从同结果块取，封面 http→https',
    r.items[0].digest.indexOf('详细摘要文本内容') >= 0 &&
    r.items[0].cover === 'https://t7.baidu.com/it/u=1' && r.items[1].cover === 'https://t8.baidu.com/it/u=2')
  ok('C4 百度结果条目标 matchMode=search',
    r.items.every(x => x.matchMode === 'search'))

  installFetch({ baidu: BAIDU_BLOCKED })
  diag = []
  const rb = await feeds.KW_FETCHERS.baidu_news('热点新闻', 3, diag)
  ok('C5 反爬/降级页如实失败，原因带字节数、不编条目',
    rb.items.length === 0 && /安全验证/.test(rb.why) && /\d+ 字节/.test(rb.why), rb.why)
  installFetch({ baidu: { status: 200, body: '<html>' + 'y'.repeat(6000) + '</html>' } })
  const rn = await feeds.KW_FETCHERS.baidu_news('热点新闻', 3, [])
  ok('C6 正常页但无 h3 → 如实说「未解析到 h3 新闻条目」',
    rn.items.length === 0 && /未解析到 h3 新闻条目/.test(rn.why), rn.why)
  installFetch({ baidu: { status: 503, body: '' } })
  const rh = await feeds.KW_FETCHERS.baidu_news('热点新闻', 3, [])
  ok('C7 非 200 如实报 HTTP 码', rh.items.length === 0 && /HTTP 503/.test(rh.why), rh.why)

  // ── D. 失败如实，绝不冒充 ──
  section('D. 失败如实：不编条目、不拿不相关新闻冒充命中')
  installFetch(ALL_DOWN)
  diag = []
  r = await feeds.kwFetchItems(['热点新闻'], ['sina_news', 'baidu_news'], 5, diag)
  ok('D1 两源全挂时 items=[] 且 reasons 逐源点名真实原因',
    r.items.length === 0 && r.reasons.length >= 2 &&
    /新浪检索 HTTP 403/.test(r.reasons.join('；')) && /安全验证/.test(r.reasons.join('；')),
    JSON.stringify(r.reasons))
  ok('D2 全挂时 diag 仍记录每一跳（不是空数组）', diag.length >= 2, JSON.stringify(diag))

  installFetch({ sina: SINA_EMPTY, roll: ROLL_OK })
  diag = []
  r = await feeds.kwFetchItems(['不存在的冷僻词'], ['sina_news'], 5, diag)
  ok('D3 🚫 检索成功但 0 结果 → 不触发滚动兜底，绝不拿「最新新闻」冒充关键词命中',
    r.items.length === 0 && /无「不存在的冷僻词」相关结果/.test(r.reasons.join('；')) &&
    !fetchCalls.some(u => u.indexOf('feed.mix.sina.com.cn/api/roll/get') >= 0),
    JSON.stringify(fetchCalls))

  installFetch({ sina: { status: 200, body: '<html>限流</html>' }, roll: { status: 403, body: '' } })
  r = await feeds.kwFetchItems(['热点新闻'], ['sina_news'], 5, [])
  ok('D4 非 JSON + 滚动也挂 → 如实报两段原因，不返回兜底条目',
    r.items.length === 0 && /非 JSON/.test(r.reasons.join('；')) && /滚动新闻也不可用/.test(r.reasons.join('；')),
    JSON.stringify(r.reasons))

  // ── E. 检索接口异常时的诚实兜底 ──
  section('E. 检索接口异常 → 最新滚动兜底，但必须显式标注')
  installFetch({ sina: { status: 403, body: '' }, roll: ROLL_OK })
  diag = []
  r = await feeds.kwFetchItems(['热点新闻'], ['sina_news'], 5, diag)
  ok('E1 兜底真出数、每条 matchMode=latest、notes 带说明',
    r.items.length === 2 && r.items.every(x => x.matchMode === 'latest') &&
    r.notes.length === 1 && r.notes[0] === feeds.KW_LATEST_NOTE,
    JSON.stringify(r.notes))
  ok('E2 兜底时 diag 同时记录检索失败与滚动成功两跳',
    diag.length === 2 && diag[0].status === 403 && diag[1].status === 200, JSON.stringify(diag))
  ok('E3 兜底条目标题是真滚动新闻（不改写、不伪装成关键词命中）',
    r.items[0].title.indexOf('与关键词无关') >= 0 && r.items[0].url === 'https://news.sina.com.cn/r1')

  // ── F. 聚合与可靠源兜底 ──
  section('F. 聚合：去重、上限、可靠源兜底')
  installFetch(DEFAULT_MAP)
  r = await feeds.kwFetchItems(['甲', '乙', '丙'], ['sina_news'], 20, [])
  ok('F1 多关键词各带 q，按 id 去重且不超上限',
    fetchCalls.filter(u => u.indexOf('interface.sina.cn') >= 0).length === 3 &&
    r.items.length <= 20 && new Set(r.items.map(x => x.id)).size === r.items.length)
  installFetch(DEFAULT_MAP)
  r = await feeds.kwFetchItems(['热点新闻'], ['weibo', 'zhihu'], 5, [])
  ok('F2 配置的源全空且未含 sina_news → 用可靠源再跑一轮，used 如实',
    r.items.length > 0 && r.used.length === 1 && r.used[0] === 'sina_news' &&
    fetchCalls.some(u => u.indexOf('interface.sina.cn') >= 0),
    JSON.stringify({ used: r.used, calls: fetchCalls.length }))
  ok('F3 兜底轮仍标 search，不把可靠源误标成 latest',
    r.items.every(x => x.matchMode === 'search'))

  // ── G. test_push 端到端（假库 + 假 QQ 客户端，真跑真实 handler）──
  section('G. 真跑 keyword_subscribe/test_push：抓取 → 组装 → 发送')
  installQQ()
  const kwMod = require(KW_P)
  const handlers = new Map()
  kwMod.regAll((name, fn) => handlers.set(name, fn))
  const testPush = handlers.get('keyword_subscribe/test_push')
  const runScheduled = handlers.get('keyword_subscribe/run_scheduled')
  ok('G0 handler 表真注册了 test_push / run_scheduled',
    typeof testPush === 'function' && typeof runScheduled === 'function')

  qqCalls = []
  qqResult = { ok: true, configured: true, data: { message_id: 'MSG-1' } }
  installFetch(DEFAULT_MAP)
  let res = await testPush({ user: USER, payload: { id: 'S1', maxItems: 5 }, coll: makeColl(REC) })
  ok('G1 「热点新闻」测试推送成功（修复前必失败）',
    res && res.ok === true && res.data && res.data.pushed === true && res.data.count === 5,
    JSON.stringify(res))
  ok('G2 真发到群，正文含 5 条可点标题链接、来源如实',
    qqCalls.length === 1 && qqCalls[0].kind === 'group' && qqCalls[0].id === 'G1' &&
    (qqCalls[0].body.match(/\]\(https?:\/\//g) || []).length === 5 &&
    qqCalls[0].body.indexOf('新浪新闻') >= 0 && qqCalls[0].body.indexOf('百度新闻') < 0,
    String(qqCalls[0] && qqCalls[0].body).slice(0, 200))
  ok('G3 正常检索态不带 ⚠️ 兜底提示（不谎报降级）',
    String(qqCalls[0].body).indexOf('⚠️') < 0)

  qqCalls = []
  qqResult = { ok: true, configured: false, data: { message_id: 'MOCK' } }
  installFetch(DEFAULT_MAP)
  res = await testPush({ user: USER, payload: { id: 'S1', maxItems: 5 }, coll: makeColl(REC) })
  ok('G4 🚫 MOCK 一律判失败、不假绿，且只发一次',
    res.ok === false && res.code === 502 && /MOCK/.test(res.message) && qqCalls.length === 1,
    JSON.stringify(res))

  qqResult = { ok: true, configured: true, data: { message_id: 'MSG-2' } }
  qqCalls = []
  installFetch({ sina: { status: 403, body: '' }, roll: ROLL_OK })
  res = await testPush({ user: USER, payload: { id: 'S1', maxItems: 5 }, coll: makeColl(REC) })
  ok('G5 兜底 latest 时推送文案显式带「未按关键词筛选」说明',
    res.ok === true && String(qqCalls[0].body).indexOf('⚠️') >= 0 &&
    String(qqCalls[0].body).indexOf('未按关键词筛选') >= 0,
    String(qqCalls[0] && qqCalls[0].body).slice(0, 160))

  qqCalls = []
  installFetch(ALL_DOWN)
  res = await testPush({ user: USER, payload: { id: 'S1', maxItems: 5 }, coll: makeColl(REC) })
  ok('G6 抓取全空时 502，原因具体且不再出现「结构变动」假话',
    res.ok === false && res.code === 502 && /抓取未返回内容/.test(res.message) &&
    res.message.indexOf('页面已取回但未解析到新闻条目') < 0 && qqCalls.length === 0,
    res.message)

  qqCalls = []
  installFetch(DEFAULT_MAP)
  res = await testPush({ user: USER, payload: { id: 'S1' }, coll: makeColl(Object.assign({}, REC, { groupOpenid: '' })) })
  ok('G7 缺目标仍前置 400，且一条消息都不发（既有判权不回归）',
    res.ok === false && res.code === 400 && qqCalls.length === 0)

  // ── H. 定时/一键推送共用路径 ──
  section('H. 真跑 keyword_subscribe/run_scheduled（与手动共用 runOneKw）')
  qqCalls = []
  installFetch(DEFAULT_MAP)
  res = await runScheduled({ user: USER, payload: {}, coll: makeColl(REC, { enabled: true, maxItems: 5 }) })
  ok('H1 定时路径也能真抓 + 真发，pushed=1',
    res && res.ok === true && res.data && res.data.pushed === 1 && res.data.failed === 0 &&
    qqCalls.length === 1 && res.data.results[0].count === 5,
    JSON.stringify(res && res.data))
  ok('H2 定时正文同样不带兜底提示', String(qqCalls[0] && qqCalls[0].body).indexOf('⚠️') < 0)

  restoreFetch()
  console.log('\n' + '─'.repeat(56))
  console.log('=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===')
  if (fail) process.exitCode = 1
}

main().catch(function (e) {
  restoreFetch()
  console.error('守卫自身异常：' + (e && e.stack ? e.stack : e))
  process.exitCode = 1
})
