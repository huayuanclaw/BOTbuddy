#!/usr/bin/env node
'use strict'
/**
 * 守卫：新闻 / 热搜 QQ「图文卡片」（2026-11-12，用户三张截图）
 * ────────────────────────────────────────────────────────────────────────
 * 现象（用户原话）：
 *   「出现的文章内容，我需要出现卡片图片，直接点击文章内容就能跳转原始文章。
 *     不需要显示链接」
 *   ① 图1：`**热搜 / 头条**` → `1. 亚太潮涌 同舟扬帆 https://news.sina.com.cn/...`
 *      —— 标题后面拖一长串**裸 URL**，QQ 客户端把它染成蓝色长链，极难看且要点中链接才能跳；
 *   ② 图2：单独一条 `https://www.bjnews.com.cn/detail/...` 裸链接；
 *   ③ 图3：期望形态 = **顶部封面图 + 蓝色可点编号标题 + 来源·时间**，无链接文本。
 *
 * 修复契约（本守卫锁死，逐条防回归）：
 *   A. 插件正文**零裸 URL**：标题统一 `[标题](原文链接)`（QQ `msg_type=2` Markdown
 *      渲染成可点蓝色文字）；链接非法/缺失时退回纯文字，绝不留死链；
 *   B. 卡片封面来自**真实图源**：上游给了 items[].image 就逐字用；否则由
 *      `server/src/newsCover.js` 从原文页解析 og:image；抓不到就**如实无图降级**，
 *      绝不编造公网图源、绝不用本地 dataUrl（QQ Markdown 不接受内联）；
 *   C. 封面片段必须**带显式尺寸** `![封面 #Wpx #Hpx](https://...)`，否则手机端 0 尺寸；
 *   D. 封面解析必须**严格 SSRF 防护**：回环 / 私有段 / 链路本地 / 云元数据 /
 *      userinfo / 非标准端口 / 非 http(s) / 数字 IP / 重定向到内网一律拒；
 *   E. 只有 `manifest.output.cardCover === true` 的插件才解析封面；
 *      正文按**整行**截断（按字符硬切会留下半截 `](` ⇒ 整条 Markdown 发送失败）；
 *   F. 尾部来源与合规声明一字不丢，`MAX_REPLY_CHARS=1800` 既有契约不动。
 *
 * 真跑：插件 run() 用桩 HTTP；封面解析用**本机 http server 真往返**；
 *       桥接层用真 pluginMessage + 假库 + 注入 coverResolver；变异全部真跑到坏行为才翻红。
 *
 * 运行：node scripts/verify-news-card-link.js   （退出码 0 = 全通过）
 */
const fs = require('fs')
const path = require('path')
const http = require('http')

const ROOT = path.resolve(__dirname, '..')
const P = (...a) => path.join(ROOT, ...a)
const read = p => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n')

const SRC = {
  news: read(P('server/plugins/news-showapi/index.js')),
  hot: read(P('server/plugins/hotsearch-showapi/index.js')),
  health: read(P('server/plugins/health-showapi/index.js')),
  bridge: read(P('server/src/pluginMessage.js')),
  cover: read(P('server/src/newsCover.js')),
  newsMf: read(P('server/plugins/news-showapi/manifest.json')),
  hotMf: read(P('server/plugins/hotsearch-showapi/manifest.json')),
  healthMf: read(P('server/plugins/health-showapi/manifest.json')),
}

const ENTRY = {
  news: require(P('server/plugins/news-showapi/index.js')),
  hot: require(P('server/plugins/hotsearch-showapi/index.js')),
  health: require(P('server/plugins/health-showapi/index.js')),
}
const BRIDGE = require(P('server/src/pluginMessage.js'))
const NC = require(P('server/src/newsCover.js'))

let pass = 0, fail = 0, mutations = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; bad.push(name); console.log('  ✗ ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 300))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }
function replaceOnce(src, from, to, label) {
  const i = src.indexOf(from)
  if (i < 0) throw new Error('变异锚点未找到: ' + label)
  if (src.indexOf(from, i + 1) >= 0) throw new Error('变异锚点不唯一: ' + label)
  return src.slice(0, i) + to + src.slice(i + from.length)
}
function load(code, file) {
  const mod = { exports: {} }
  const req = id => {
    if (id === 'http') return http
    if (id === 'https') return require('https')
    if (id === 'url') return require('url')
    if (id.charAt(0) === '.') return require(path.resolve(path.dirname(file), id))
    return require(id)
  }
  new Function('require', 'module', 'exports', '__filename', '__dirname', code)(
    req, mod, mod.exports, file, path.dirname(file))
  return mod.exports
}
// 剥掉所有 markdown 链接（含封面 `![...](...)`）后，剩下的 http(s) 才是「裸 URL」
function bareUrls(s) {
  const stripped = String(s || '').replace(/!?\[[^\]\n]*\]\([^\s)]+\)/g, '')
  return stripped.match(/https?:\/\/[^\s]+/g) || []
}
const isMdLink = line => /\[[^\]\n]+\]\(https?:\/\/[^\s)]+\)/.test(line)

/* ── 桩数据：逐字取用户截图里的两条真实形态 ── */
const HOT = {
  showapi_res_code: 0, showapi_res_error: '',
  showapi_res_body: {
    ret_code: 0,
    top: [{ link: 'https://news.sina.com.cn/c/xl/2026-11-11/doc-iniyiiah2130053.shtml?from=pcsearch', top: '亚太潮涌 同舟扬帆' }],
    hot: [
      { desc: '美国药管局警告称可能导致视力永久丧失', hot_research: '减肥神药司美格鲁肽副作用冲上热搜第一', link: 'https://www.bjnews.com.cn/detail/1794380034129012.html' },
      { desc: '综合摘要2', hot_research: '热搜词B', link: '' },
    ],
  },
}
const QUERY = {
  showapi_res_code: 0, showapi_res_error: '',
  showapi_res_body: {
    ret_code: 0,
    pagebean: {
      allNum: 2, allPages: 1, currentPage: 1, maxResult: 30,
      contentlist: [
        { channelId: 'c1', channelName: '科技最新', desc: '某科技公司发布新芯片', id: 'a1', link: 'https://example.com/1', pubDate: '2026-11-09 10:00:00', source: '科技日报', title: '国产芯片(取得)突破' },
        { channelId: 'c2', channelName: '财经焦点', desc: '股市今日行情', id: 'a2', link: '', pubDate: '2026-11-09 09:00:00', source: '财经网', title: 'A股放量上涨' },
      ],
    },
  },
}
const TIME = {
  showapi_res_code: 0, showapi_res_error: '',
  showapi_res_body: {
    ret_code: 0,
    pagebean: {
      allNum: 1, allPages: 1, currentPage: 1, maxResult: 30,
      contentlist: [{ channelId: 'c1', channelName: '国内焦点', desc: '', id: 't1', link: 'https://example.com/t1', pubDate: '2026-11-10 08:00:00', source: '新华社', title: '按时间检索的新闻' }],
    },
  },
}
const HOTSEARCH = {
  showapi_res_code: 0, showapi_res_error: '',
  showapi_res_body: {
    ret_code: 0,
    list: [
      { url: 'https://www.bjnews.com.cn/detail/1794380034129012.html', title: '网上为什么会出现任意球破门的热搜?', summary: '体育先锋眼 · 11-12 06:23', rank: 1 },
      { url: '', title: '无链接词条', summary: '', rank: 2 },
    ],
  },
}
const HEALTH_SEARCH = {
  showapi_res_code: 0, showapi_res_error: '',
  showapi_res_body: {
    ret_code: 0,
    pagebean: { allNum: 1, allPages: 1, currentPage: 1, maxResult: 20, contentlist: [{ id: 'h1', title: '日常作息建议', url: 'https://example.com/h1', intro: '正文中应注意作息', ctime: '2026-11-01', media_name: '健康报', tname: '综合资讯' }] },
  },
}
const ctxOf = data => ({ requestJson: async () => ({ ok: true, data }) })
const KEY = 'SECRET_APPKEY_XYZ_1234'

/* ═════════ A. 源码契约 ═════════ */
;(async () => {
  section('A. 源码契约（零裸链 / 可点标题 / 封面声明 / 桥接分工）')

  for (const [k, label] of [['news', 'news-showapi'], ['hot', 'hotsearch-showapi'], ['health', 'health-showapi']]) {
    const s = SRC[k]
    ok(label + ' 不再拼接裸 URL（无「链接：」行、无 `+ link` 明文拼接）',
      s.indexOf("'   链接：'") < 0 && s.indexOf("'链接：'") < 0 &&
      s.indexOf("+ '  ' + t.link") < 0 && s.indexOf("+ '  ' + h.link") < 0 &&
      s.indexOf('mdLink(') >= 0 && s.indexOf('mdSafe(') >= 0)
    ok(label + ' 有链接安全化（URL 里的 ) 转义、非法链接退回纯文字）',
      s.indexOf("replace(/\\)/g, '%29')") >= 0 && s.indexOf('if (!isHttpUrl(u)) return t') >= 0)
  }
  ok('news / hotsearch 按整行预算列条目，尾部合规声明不按字符硬切',
    SRC.news.indexOf('function joinReply(') >= 0 && SRC.news.indexOf('REPLY_BUDGET') >= 0 &&
    SRC.hot.indexOf('function joinReply(') >= 0)
  ok('只有 news / hotsearch 声明 output.cardCover，health 明确不声明（上游 90 图片为无）',
    JSON.parse(SRC.newsMf).output.cardCover === true &&
    JSON.parse(SRC.hotMf).output.cardCover === true &&
    JSON.parse(SRC.healthMf).output.cardCover !== true)
  ok('上游图片字段逐字映射（有才用、缺则空串），不编造公网图源',
    SRC.news.indexOf("const IMAGE_KEYS = [") >= 0 && SRC.news.indexOf('image: imageOf(it)') >= 0 &&
    SRC.hot.indexOf('image: imageOf(it)') >= 0 && SRC.news.indexOf("return ''") >= 0)
  ok('桥接层：只在 cardCover 时解析封面 / 优先上游 image / 失败静默无图降级',
    SRC.bridge.indexOf('p.output.cardCover === true') >= 0 &&
    SRC.bridge.indexOf('resolveCoverImage(envelope.data, inject)') >= 0 &&
    SRC.bridge.indexOf('newsCover.safeUrl(it.image)') >= 0 &&
    SRC.bridge.indexOf("!(inject.http && typeof inject.coverResolver !== 'function')") >= 0 &&
    // 多候选（前 3 条真实原文链接）后失败仍必须如实返回空图，绝不编造图源
    SRC.bridge.indexOf('MAX_COVER_CANDIDATES = 3') >= 0 &&
    SRC.bridge.indexOf("reason: 'NO_ITEMS'") >= 0 &&
    SRC.bridge.indexOf("reason: 'NO_SAFE_LINK'") >= 0 &&
    SRC.bridge.indexOf('return hit ||') >= 0)
  ok('桥接层按整行截断（不切断 markdown 链接），MAX_REPLY_CHARS=1800 既有契约不动',
    SRC.bridge.indexOf('function clipAtLine(') >= 0 &&
    SRC.bridge.indexOf("split('\\n')") >= 0 &&
    SRC.bridge.indexOf('MAX_REPLY_CHARS = 1800') >= 0 &&
    SRC.bridge.indexOf("（内容较长已截断") >= 0)
  ok('newsCover 受控边界齐备（SSRF / 超时 / 字节上限 / 只扫 head / 显式尺寸）',
    SRC.cover.indexOf('function isForbiddenHost(') >= 0 &&
    SRC.cover.indexOf('TIMEOUT_MS = 2500') >= 0 && SRC.cover.indexOf('MAX_BYTES = 128 * 1024') >= 0 &&
    SRC.cover.indexOf('function metaImage(') >= 0 && SRC.cover.indexOf('HEAD_SCAN') >= 0 &&
    SRC.cover.indexOf("' + W + 'px #' + H + 'px") >= 0 && SRC.cover.indexOf('MAX_REDIRECTS') >= 0)

  /* ═════════ B. 插件真跑 ═════════ */
  section('B. 插件真跑（热榜 / 检索 / 时间 / 热搜 / 健康：零裸链 + 可点标题）')
  const cases = []
  {
    const r = await ENTRY.news.run({ query: '新闻榜' }, ctxOf(HOT))
    cases.push(['news/hot', r, 'https://news.sina.com.cn/', '内容来源于网络'])
    ok('news/hot 成功且标题是 Markdown 链接、含热搜词分组',
      r.ok && r.data.mode === 'hot' && r.data.replyText.indexOf('[亚太潮涌 同舟扬帆](') >= 0 &&
      r.data.replyText.indexOf('**热搜词**') >= 0)

    const q = await ENTRY.news.run({ query: '科技新闻' }, ctxOf(QUERY))
    cases.push(['news/query', q, 'https://example.com/1', '内容来源于网络'])
    ok('news/query 标题里的 ( ) 被收口、来源·时间行在图3 口径下展示',
      q.ok && q.data.replyText.indexOf('国产芯片 取得 突破') >= 0 &&
      q.data.replyText.indexOf('科技日报 · 2026-11-09 10:00:00') >= 0 &&
      q.data.replyText.indexOf('[国产芯片 取得 突破](https://example.com/1)') >= 0)

    const t = await ENTRY.news.run({ query: '新闻时间 2026-11-01 2026-11-10 科技' }, ctxOf(TIME))
    cases.push(['news/time', t, 'https://example.com/t1', '最近 15 天'])
    ok('news/time 也改为可点标题且保留「最近 15 天」如实说明',
      t.ok && t.data.replyText.indexOf('[按时间检索的新闻](https://example.com/t1)') >= 0 &&
      t.data.replyText.indexOf('最近 15 天') >= 0)

    const h = await ENTRY.hot.run({ query: '热搜' }, ctxOf(HOTSEARCH))
    cases.push(['hotsearch', h, 'https://www.bjnews.com.cn/', '内容来源于网络'])
    ok('hotsearch 标题可点、summary 保留、无「链接：」行',
      h.ok && h.data.replyText.indexOf('[网上为什么会出现任意球破门的热搜?](') >= 0 &&
      h.data.replyText.indexOf('体育先锋眼') >= 0 && h.data.replyText.indexOf('链接：') < 0)

    const hs = await ENTRY.health.run({ query: '查健康 保健知识' }, ctxOf(HEALTH_SEARCH))
    cases.push(['health', hs, 'https://example.com/h1', '不能替代专业医疗'])
    ok('health 同类裸链也清掉，医疗免责声明仍在',
      hs.ok && hs.data.replyText.indexOf('[日常作息建议](https://example.com/h1)') >= 0 &&
      hs.data.replyText.indexOf('不能替代专业医疗') >= 0)
  }
  const leaks = cases.filter(([n, r]) => bareUrls(r.data && r.data.replyText).length > 0)
    .map(([n, r]) => n + ':' + bareUrls(r.data.replyText).slice(0, 2).join('|'))
  ok('🚨 五个回复正文全部零裸 URL（图1/图2 的核心痛点）', leaks.length === 0, leaks)
  const noTail = cases.filter(([n, r, , tail]) => r.ok && r.data.replyText.indexOf(tail) < 0)
  ok('尾部来源 / 合规 / 能力边界声明一字不丢', noTail.length === 0, noTail.map(x => x[0]))
  const tooLong = cases.filter(([n, r]) => r.ok && r.data.replyText.length > 1800)
  ok('插件正文均未超桥接层 1800 上限（不会被二次截断）', tooLong.length === 0, tooLong.map(x => x[0]))

  ok('链接非法/缺失的条目退回纯文字，绝不产生 `](` 半截链接或裸 URL',
    QUERY.showapi_res_body.pagebean.contentlist[1].link === '' &&
    cases.find(x => x[0] === 'news/query')[1].data.replyText.indexOf('A股放量上涨') >= 0 &&
    cases.find(x => x[0] === 'news/query')[1].data.replyText.indexOf('A股放量上涨](') < 0)
  ok('结构化 items 保留真实 link 供封面解析、image 缺则空串（逐字映射不编造）',
    cases.find(x => x[0] === 'news/hot')[1].data.items[0].link === HOT.showapi_res_body.top[0].link &&
    cases.find(x => x[0] === 'news/hot')[1].data.items[0].image === '' &&
    cases.find(x => x[0] === 'news/query')[1].data.items[0].image === '')
  {
    const withImg = JSON.parse(JSON.stringify(QUERY))
    withImg.showapi_res_body.pagebean.contentlist[0].imageurls = [{ url: 'https://cdn.example.com/p.jpg' }]
    const r = await ENTRY.news.run({ query: '科技新闻' }, ctxOf(withImg))
    ok('上游真给了 imageurls[].url → 逐字映射到 items[].image（免外网抓封面）',
      r.ok && r.data.items[0].image === 'https://cdn.example.com/p.jpg' &&
      r.data.replyText.indexOf('cdn.example.com') < 0)
  }
  ok('mdLink 对含 ) 的 URL 做 %29 转义（带括号新闻链接仍可点，不会提前闭合 markdown）',
    ENTRY.news.isHttpUrl('https://example.com/a(b)') === true &&
    ENTRY.news.mdLink('标题', 'https://example.com/a(b)') === '[标题](https://example.com/a(b%29)' &&
    ENTRY.hot.mdLink('标题', 'https://example.com/a(b)').indexOf('%29') >= 0)
  ok('coverMd 对含 ) 的图片 URL 同样 %29 转义（不产出残缺图片语法）',
    NC.coverMd('https://cdn.example.com/a(b).jpg').indexOf('%29') >= 0 &&
    NC.coverMd('https://cdn.example.com/a(b).jpg').indexOf('a(b).jpg') < 0)

  /* ═════════ C. newsCover 真跑（本机 http server 真往返） ═════════ */
  section('C. newsCover 真跑（本机 http server 真往返 + SSRF 矩阵 + 无图降级）')
  let html = '<html><head><meta property="og:image" content="https://cdn.example.com/cover.jpg"><title>新闻</title></head><body>正文 og:image 假串</body></html>'
  const server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(html) })
  // unref：守卫异常时 server 不关闭也不会挂住进程（避免「跑完了却不退出」的假超时）。
  server.unref()
  const port = await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))
  // 桩走本机真实 server，URL 参数仍是公网域名字符串（safeUrl 校验的是真实入参）
  const fetchImpl = () => new Promise(resolve => {
    http.get('http://127.0.0.1:' + port + '/', r => {
      let b = ''
      r.on('data', c => { b += c })
      r.on('end', () => resolve(b))
    }).on('error', () => resolve(null))
  })
  const GOOD_URL = 'https://news.example.com/article/1'
  {
    const r = await NC.resolveCover(GOOD_URL, { fetchImpl })
    ok('真往返：从 <head> 解析 og:image → 真实 https 图片 URL',
      r.image === 'https://cdn.example.com/cover.jpg' && r.source === 'og:image' && r.reason === '')
    html = '<html><head><meta name="twitter:image" content="//img.example.com/t.jpg"></head><body></body></html>'
    const r2 = await NC.resolveCover(GOOD_URL, { fetchImpl })
    ok('twitter:image + 协议相对地址 → 补齐 https 绝对地址',
      r2.image === 'https://img.example.com/t.jpg' && r2.source === 'og:image')
    html = '<html><head><meta property="og:image" content="http://img.example.com/p.jpg"></head></html>'
    const r3 = await NC.resolveCover(GOOD_URL, { fetchImpl })
    ok('http 图片地址升 https（QQ 不接受明文 http 图源）', r3.image === 'https://img.example.com/p.jpg')
    html = '<html><head><title>无图新闻</title></head><body><script>var s="og:image"</script></body></html>'
    const r4 = await NC.resolveCover(GOOD_URL, { fetchImpl })
    ok('无 og:image / 正文 JS 里的假 og:image 不被误命中 → 如实无图降级',
      r4.image === '' && r4.reason === 'NO_OG_IMAGE')
    html = '<html><head><meta property="og:image" content="http://127.0.0.1/secret.jpg"></head></html>'
    const r5 = await NC.resolveCover(GOOD_URL, { fetchImpl })
    ok('og:image 指向内网 → 拒绝，绝不把内网图源塞进消息', r5.image === '' && r5.reason === 'NO_OG_IMAGE')
    html = '<html><head><meta property="og:image" content="https://cdn.example.com/cover.jpg"></head></html>'
  }
  const forbidden = [
    'http://127.0.0.1/x', 'http://localhost/x', 'http://192.168.1.1/x', 'http://10.0.0.5/x',
    'http://172.16.0.1/x', 'http://169.254.169.254/latest/meta-data', 'http://0.0.0.0/x',
    'http://2130706433/x', 'http://[::1]/x', 'https://user:pass@news.example.com/x',
    'https://news.example.com:8080/x', 'ftp://news.example.com/x', 'https://metadata.google.internal/x',
  ]
  const ssrf = []
  for (const u of forbidden) {
    const r = await NC.resolveCover(u, { fetchImpl })
    if (r.image !== '' || r.reason !== 'URL_FORBIDDEN') ssrf.push(u + '→' + JSON.stringify(r))
  }
  ok('🚨 SSRF 矩阵（' + forbidden.length + ' 例）全部 URL_FORBIDDEN', ssrf.length === 0, ssrf)
  {
    const r = await NC.resolveCover('https://news.example.com/go', { fetchImpl: async () => ({ redirect: 'http://127.0.0.1/admin' }) })
    ok('重定向到内网 → REDIRECT_FORBIDDEN（不跟随）', r.image === '' && r.reason === 'REDIRECT_FORBIDDEN')
    const r2 = await NC.resolveCover('https://news.example.com/go', { fetchImpl: async () => ({ redirect: 'https://news.example.com/go2' }) })
    ok('重定向逐跳受限（最多 2 跳）→ TOO_MANY_REDIRECTS', r2.image === '' && r2.reason === 'TOO_MANY_REDIRECTS')
    const r3 = await NC.resolveCover(GOOD_URL, { fetchImpl: async () => null })
    ok('抓取失败 → FETCH_FAILED 且 image 空（无图降级，不抛异常）', r3.image === '' && r3.reason === 'FETCH_FAILED')
  }
  ok('coverMd 必带显式尺寸且只收公网 https（手机端 0 尺寸 / 内网图源都挡住）',
    NC.coverMd('https://cdn.example.com/cover.jpg') === '![封面 #480px #300px](https://cdn.example.com/cover.jpg)' &&
    NC.coverMd('http://127.0.0.1/x.jpg') === '' && NC.coverMd('') === '' &&
    NC.coverMd('https://cdn.example.com/p.jpg', '头图', 600, 400) === '![头图 #600px #400px](https://cdn.example.com/p.jpg)')

  /* ═════════ D. 桥接层真跑 ═════════ */
  section('D. 桥接层真跑（封面在最前 / 无图降级 / 按行截断 / 端到端 QQ 消息）')
  const env = { ok: true, data: { replyText: cases[0][1].data.replyText } }
  const plugin = { id: 'news-showapi', name: '在线新闻', output: { schema: 'news/v1', cardCover: true } }
  {
    const withCover = BRIDGE.format(plugin, env, 'https://cdn.example.com/cover.jpg')
    ok('format 把真实封面放在正文最前，且带显式尺寸',
      withCover.indexOf('![封面 #480px #300px](https://cdn.example.com/cover.jpg)\n**热搜 / 头条**') === 0)
    ok('format 输出零裸 URL、标题仍可点',
      bareUrls(withCover).length === 0 && withCover.indexOf('[亚太潮涌 同舟扬帆](') >= 0)
    const noCover = BRIDGE.format(plugin, env, '')
    ok('无图降级：不产出残缺 `![` 语法，文字一字不丢',
      noCover.indexOf('![') < 0 && noCover === env.data.replyText)
    const illegal = BRIDGE.format(plugin, env, 'http://127.0.0.1/x.jpg')
    ok('非法 / 内网图源被 coverMd 丢弃（绝不编造、绝不塞内网地址）', illegal.indexOf('![') < 0)
  }
  {
    // 超长正文：每条都是完整 `[标题](url)`，按字符硬切会留下半截 `](`
    const many = Array.from({ length: 40 }, (_, i) => i + '. [第' + i + '条新闻标题](https://news.example.com/very/long/path/' + i + '?from=qq)').join('\n')
    const clipped = BRIDGE.format(plugin, { ok: true, data: { replyText: many } }, '')
    const half = clipped.split('\n').filter(l => l.indexOf('[') >= 0 && l.indexOf('](') < 0)
    ok('🚨 按整行截断：不产生半截 markdown 链接（整条消息语法不坏）',
      half.length === 0 && clipped.indexOf('内容较长已截断') >= 0 && clipped.length <= 1800,
      { half: half.slice(0, 2), len: clipped.length })
  }
  function fakeDb() {
    const store = {
      bot_config: [{ ownerUserId: 'u_test', botAppId: 'APPID', type: 'plugin_runtime_state', disabled: {} }],
      plugin_credentials: [{ ownerUserId: 'u_test', botAppId: 'APPID', type: 'plugin_credentials', values: { showapiAppKey: KEY } }],
    }
    const match = (row, q) => Object.keys(q || {}).every(k => String(row[k]) === String(q[k]))
    return {
      collection(n) {
        return {
          findOne: async q => (store[n] || []).find(r => match(r, q)) || null,
          insertOne: async d => { (store[n] = store[n] || []).push({ ...d }); return { insertedId: 'x' } },
          updateOne: async () => ({ modifiedCount: 1 }),
          find: () => ({ toArray: async () => (store[n] || []).slice() }),
        }
      },
    }
  }
  {
    const ctx = { botAppId: 'APPID', ownerUserId: 'u_test', isC2C: true, openid: 'OPENID' }
    let coverCalls = 0
    const opts = {
      http: { requestJson: async () => ({ ok: true, data: HOT }) },
      credentialFor: async () => KEY,
      coverResolver: async () => { coverCalls++; return { image: 'https://cdn.example.com/cover.jpg', source: 'og:image' } },
    }
    const r = await BRIDGE.resolve(fakeDb(), '新闻榜', ctx, opts)
    ok('端到端：QQ「新闻榜」→ 认领 news-showapi，封面按前 3 条候选解析（1~3 次）',
      r.claimed === true && r.source === 'plugin:news-showapi' && r.markdown === true &&
      coverCalls >= 1 && coverCalls <= 3)
    ok('端到端：最终 content = 图在最上 + 可点标题 + 零裸 URL（对齐图3）',
      r.content.indexOf('![封面 #480px #300px](https://cdn.example.com/cover.jpg)\n') === 0 &&
      r.content.indexOf('[亚太潮涌 同舟扬帆](') >= 0 && bareUrls(r.content).length === 0 &&
      r.content.indexOf('链接：') < 0)
    const noResolver = await BRIDGE.resolve(fakeDb(), '新闻榜', ctx, {
      http: opts.http, credentialFor: opts.credentialFor,
      coverResolver: async () => ({ image: '', source: 'none', reason: 'FETCH_FAILED' }),
    })
    ok('端到端：封面抓取失败 → 消息照发、纯文字卡片、无 `![`',
      noResolver.claimed === true && noResolver.content.indexOf('![') < 0 &&
      noResolver.content.indexOf('[亚太潮涌 同舟扬帆](') >= 0)
    // 既有守卫普遍注入桩 http；此时绝不绕过该通道发真实外网封面请求
    const offline = await BRIDGE.resolve(fakeDb(), '新闻榜', ctx, { http: opts.http, credentialFor: opts.credentialFor })
    ok('离线守卫（桩 http 且无 coverResolver）→ 零真实外网封面请求、消息照发',
      offline.claimed === true && offline.content.indexOf('![') < 0 &&
      offline.content.indexOf('[亚太潮涌 同舟扬帆](') >= 0)
  }

  /* ═════════ E. 变异翻红 ═════════ */
  section('E. 变异（逐字替换后真跑，必须翻红）')
  {
    const bad1 = load(replaceOnce(SRC.news,
      "return '[' + t + '](' + safe + ')'",
      "return t + '  ' + u", 'M1 退回裸链接'), P('server/plugins/news-showapi/index.js'))
    const r1 = await bad1.run({ query: '新闻榜' }, ctxOf(HOT))
    ok('M1 mdLink 退回裸链接 → 正文出现裸 URL（翻红）', bareUrls(r1.data.replyText).length > 0)
    mutations++

    const bad2 = load(replaceOnce(SRC.cover,
      'if (isForbiddenHost(u.hostname)) return null', 'if (false) return null',
      'M2 拆掉 SSRF 防护'), P('server/src/newsCover.js'))
    const r2 = await bad2.resolveCover('http://127.0.0.1/admin', {
      fetchImpl: async () => '<html><head><meta property="og:image" content="https://cdn.example.com/x.jpg"></head></html>'
    })
    ok('M2 去掉内网拦截 → 回环地址被解析出封面（翻红）', r2.image !== '' || r2.reason !== 'URL_FORBIDDEN')
    mutations++

    const bad3 = load(replaceOnce(SRC.bridge,
      "for (const line of String(s).split('\\n')) {", "for (const line of [String(s).slice(0, max)]) {",
      'M3 退回按字符硬切'), P('server/src/pluginMessage.js'))
    const many = Array.from({ length: 40 }, (_, i) => i + '. [第' + i + '条新闻标题](https://news.example.com/p/' + i + ')').join('\n')
    const c3 = bad3.format(plugin, { ok: true, data: { replyText: many } }, '')
    ok('M3 按字符硬切 → 出现半截 `](` 链接（翻红）',
      (c3.match(/\]\([^)]*$/m) || []).length > 0 || c3.indexOf('](') >= c3.length - 100)
    mutations++

    const bad4 = load(replaceOnce(SRC.cover,
      "return '![' + String(alt || '封面') + ' #' + W + 'px #' + H + 'px](' + target + ')'",
      "return '![' + String(alt || '封面') + '](' + target + ')'", 'M4 去掉显式尺寸'),
      P('server/src/newsCover.js'))
    ok('M4 封面去掉显式尺寸 → 手机端 0 尺寸（翻红）',
      bad4.coverMd('https://cdn.example.com/cover.jpg').indexOf('#480px') < 0)
    mutations++

    const bad5 = load(replaceOnce(SRC.news,
      "if (n + line.length + 1 > REPLY_BUDGET) break", 'if (false) break',
      'M5 取消整行预算'), P('server/plugins/news-showapi/index.js'))
    const big = JSON.parse(JSON.stringify(HOT))
    for (let i = 0; i < 60; i++) big.showapi_res_body.hot.push({ desc: '摘要'.repeat(20), hot_research: '热搜词' + i, link: 'https://news.example.com/very/long/path/' + i })
    const r5 = await bad5.run({ query: '新闻榜' }, ctxOf(big))
    ok('M5 取消整行预算 → replyText 超 1800 被桥接二次截断（翻红）', r5.data.replyText.length > 1800)
    mutations++
  }

  if (server.closeAllConnections) server.closeAllConnections()
  server.close()
  console.log('\n=== 变异组：' + mutations + ' ===')
  console.log('\n' + (fail === 0 ? '✅ 全部通过 —— ' : '❌ 存在失败 —— ') + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) { console.log('失败项：\n  - ' + bad.join('\n  - ')); process.exitCode = 1 }
})().catch(e => {
  console.error('守卫异常:', e && e.stack)
  process.exitCode = 1
})
