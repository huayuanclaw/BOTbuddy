'use strict'
/**
 * 守卫：定时推送「新闻速递」按关键词真检索（2026-11-07 第十七轮收口）
 * ─────────────────────────────────────────────────────────────
 * 故障：用户截图「成功 0 · 失败 1」，Mongo 真值日志
 *   error: "已取回 5 条要闻，但其中没有包含关键词「祝桥」的条目"，results: []（根本没走到发送）。
 * 根因：tasks.js 的 news 分支用 daily.newsOf(n) 抓新浪**滚动热榜**（全国财经/科技），
 *   再按标题精确包含关键词过滤 ⇒ 本地词「祝桥」恒 0 命中 ⇒ 100% 构建失败。
 *   而 feeds.kwFetchItems(['祝桥']) 真检索能稳定拿到 5 条相关条目。
 * 修法：填关键词 → 走 feeds.kwFetchItems 真检索；命中 0 条如实失败，绝不拿滚动新闻凑数；
 *   检索接口异常退 latest 兜底时用 feeds.kwFetchNotice 统一标注「未按关键词筛选」，
 *   且标注必须同时出现在**实际下发的卡片头行**（card.markdown），不只写在 built.text；
 *   留空关键词 → 保持 daily.newsOf 热点要闻，行为零回归。
 *   一次推多条时卡片正文要带逐条 bullets，否则「配 5 条只发 1 条」。
 *
 * 本守卫全部 vm / Module._compile 真跑（不是正则猜）：
 *   A 源码契约（状态机剔注释 + 保留率自证 + 否定断言不靠注释自命中）
 *   B task/build 真跑：命中 / 兜底 / 0 命中 / 抛异常 / 无关键词 / 源过滤 / 附言
 *   C executeTask 真跑：假 QQ 真发（不发任何真实消息）、卡片 payload、fail-closed
 *   D feeds.kwFetchNotice 真跑 + keyword.js 委托
 *   E 变异测试：恢复旧滚动筛标题 / 撤兜底标注 / 0 命中拿滚动凑数 / 丢列表 /
 *              撤卡片头行警示 / 前端文案回退 / 关键词链私自改写标注 ⇒ 判据必须翻红
 *
 * 运行：node scripts/verify-news-push.js   （退出码 0 = 全通过）
 */
const fs = require('fs')
const path = require('path')
const Module = require('module')

const ROOT = path.resolve(__dirname, '..')
const R = p => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')
const tasksRaw = R('server/src/actions/tasks.js')
const feedsRaw = R('server/src/feeds.js')
const keywordRaw = R('server/src/actions/keyword.js')
const cardRaw = R('server/src/subCard.js')
const pageRaw = R('desktop/src/pages/subscribe/SubscribePush.page.tsx')
const P = {
  qq: path.join(ROOT, 'server', 'src', 'qqClient.js'),
  daily: path.join(ROOT, 'server', 'src', 'daily.js'),
  feeds: path.join(ROOT, 'server', 'src', 'feeds.js'),
  tasks: path.join(ROOT, 'server', 'src', 'actions', 'tasks.js'),
  keyword: path.join(ROOT, 'server', 'src', 'actions', 'keyword.js'),
  botCred: path.join(ROOT, 'server', 'src', 'botCredential.js'),
  media: path.join(ROOT, 'server', 'src', 'actions', 'media.js'),
}

let pass = 0, fail = 0
const fails = []
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; fails.push(name); console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra).slice(0, 300))) }
}

// 状态机剔注释（三层防护，缺一层就会假绿）：
//  ① 跳过字符串字面量：'https://…' 里的 // 不是注释，否则吃掉整行 return 造成假绿；
//  ② 识别**正则字面量**：tasks.js 第 42 行 /\*\*|__|`/g 里的反引号会骗过只认字符串的状态机，
//     从第 42 行起卡进 string 态，后面注释全没剔 ⇒ 否定断言拿注释自命中（本守卫实测踩到）；
//  ③ 正则里还要跳过 \[…\] 字符类与 \/ 转义，否则 /^https?:\/\// 会提前关闭正则态。
// 正则起始用「上一个有效字符」判定，避免把除法 a / b 误当正则。
function stripJsComments(src) {
  let out = '', i = 0, state = 'code', quote = '', inClass = false
  const likelyRegex = function () {
    let j = out.length - 1
    while (j >= 0 && /\s/.test(out[j])) j--
    const p = j >= 0 ? out[j] : ''
    if (p === '') return true
    if ('=([{,:;!?&|+-*%~^<>'.indexOf(p) >= 0) return true
    return /(?:return|typeof|case|delete|void|throw|in|of|new)\s$/.test(out.slice(Math.max(0, out.length - 14)))
  }
  while (i < src.length) {
    const c = src[i], n = src[i + 1]
    if (state === 'code') {
      if (c === '/' && n === '/') { state = 'line'; i += 2; continue }
      if (c === '/' && n === '*') { state = 'block'; i += 2; continue }
      if (c === "'" || c === '"' || c === '`') { state = 'string'; quote = c; out += c; i++; continue }
      if (c === '/' && likelyRegex()) { state = 'regex'; inClass = false; out += c; i++; continue }
      out += c; i++; continue
    }
    if (state === 'string') {
      out += c
      if (c === '\\') { out += (n || ''); i += 2; continue }
      if (c === quote) { state = 'code'; quote = '' }
      i++; continue
    }
    if (state === 'regex') {
      out += c
      if (c === '\\') { out += (n || ''); i += 2; continue }
      if (c === '[') { inClass = true; i++; continue }
      if (c === ']') { inClass = false; i++; continue }
      if (c === '/' && !inClass) {
        let k = i + 1
        while (k < src.length && /[a-z]/i.test(src[k])) { out += src[k]; k++ }
        state = 'code'; i = k; continue
      }
      i++; continue
    }
    if (state === 'line' && c === '\n') { state = 'code'; out += '\n'; i++; continue }
    if (state === 'block' && c === '*' && n === '/') { state = 'code'; i += 2; continue }
    i++
  }
  return out
}
const tasksCode = stripJsComments(tasksRaw)
const feedsCode = stripJsComments(feedsRaw)
const keywordCode = stripJsComments(keywordRaw)
const cardCode = stripJsComments(cardRaw)
const iNews = tasksCode.indexOf("if (type === 'news') {")
const iMp = tasksCode.indexOf("if (type === 'wechatMp') {", iNews)
const newsCode = iNews > 0 && iMp > iNews ? tasksCode.slice(iNews, iMp) : ''

// ════════════════════ A. 源码契约 ════════════════════
console.log('\n=== A. 源码契约（先断言提取数 > 0，剔注释自证）===')
ok('A0 五份源码都读到、剔注释保留率 ≥60%、news 分支切片非空',
  tasksRaw.length > 30000 && feedsRaw.length > 15000 && keywordRaw.length > 10000 &&
  cardRaw.length > 8000 && pageRaw.length > 20000 &&
  tasksCode.length / tasksRaw.length >= 0.6 && newsCode.length > 1500,
  { tasks: tasksCode.length / tasksRaw.length, news: newsCode.length })
ok('A0b 剔注释确实生效（保留率 <95%），且没把代码当注释吃掉',
  tasksCode.length / tasksRaw.length < 0.95 && newsCode.indexOf('if (kws.length) {') > 0 &&
  tasksCode.indexOf('function mkTaskCard') > 0, { ratio: tasksCode.length / tasksRaw.length })
ok('A0c 状态机自测：正则里的反引号不误开模板串、字符串里的 // 不误判注释',
  (() => {
    const s = "const a = /\\*\\*|__|`/g  // 这行是注释\nconst b = 'https://x' // 也是注释\nreturn a.test(b)\n"
    const c = stripJsComments(s)
    return c.indexOf('这行是注释') < 0 && c.indexOf('也是注释') < 0 &&
      c.indexOf('https://x') >= 0 && c.indexOf('return a.test(b)') >= 0 &&
      c.indexOf('`') >= 0
  })())
ok('A0d 旧式「只跳字符串」状态机复核：tasks.js 不再有正则字面量里的裸引号把它卡死',
  (() => {
    const BT = String.fromCharCode(96)
    let st = 'code', q = '', k = 0, out = 0
    while (k < tasksRaw.length) {
      const c = tasksRaw[k], n = tasksRaw[k + 1]
      if (st === 'code' && (c === "'" || c === '"' || c === BT)) { st = 'string'; q = c; out++; k++; continue }
      if (st === 'string') { out++; if (c === '\\') { k += 2; continue } if (c === q) { st = 'code'; q = '' } k++; continue }
      if (st === 'code' && c === '/' && n === '/') { st = 'line'; k += 2; continue }
      if (st === 'code' && c === '/' && n === '*') { st = 'block'; k += 2; continue }
      if (st === 'line' && c === '\n') { st = 'code'; k++; continue }
      if (st === 'block' && c === '*' && n === '/') { st = 'code'; k += 2; continue }
      if (st === 'code') out++
      k++
    }
    return st === 'code' && out / tasksRaw.length < 0.95 &&
      tasksRaw.indexOf('\\x60') >= 0 && tasksRaw.indexOf('\\x22') >= 0 &&
      tasksRaw.indexOf(BT) < 0
  })())
ok('A1 news 分支填关键词走 feeds.kwFetchItems 真检索，daily.newsOf 只留在无关键词兜底',
  /feeds\.kwFetchItems\(kws, sources, n, diag\)/.test(newsCode) &&
  /if \(kws\.length\) \{/.test(newsCode) &&
  newsCode.indexOf('daily.newsOf') > newsCode.indexOf('feeds.kwFetchNotice(fetched)'))
ok('A2 旧的「已取回 N 条要闻，但其中没有包含关键词」滚动筛标题写法已彻底移除',
  !/没有包含关键词/.test(newsCode) && !/标题都不含关键词/.test(newsCode) &&
  !/indexOf\(k\) >= 0/.test(newsCode))
ok('A3 命中 0 条如实失败，且明确不拿滚动新闻冒充关键词命中',
  /if \(!items\.length\) \{/.test(newsCode) &&
  /ok: false, type: type,/.test(newsCode) &&
  /未拿滚动新闻冒充关键词命中/.test(tasksRaw) &&
  /检索未返回条目/.test(newsCode))
ok('A4 检索异常兜底标注由 feeds.kwFetchNotice 统一给出，并写进正文与 badge',
  /const notice = feeds\.kwFetchNotice\(fetched\)/.test(newsCode) &&
  /\(notice \? notice \+ '\\n\\n' : ''\)/.test(newsCode) &&
  /notice \? '未按关键词筛选' : '关键词检索'/.test(newsCode))
ok('A5 feeds.js 导出 kwFetchNotice，keyword.js 委托同一份（两处不漂移）',
  /kwFetchNotice, KW_FETCHERS/.test(feedsCode) &&
  /return feeds\.kwFetchNotice\(fetched\)/.test(keywordCode) &&
  !/const KW_LATEST_NOTE/.test(keywordCode))
ok('A6 kwFetchNotice 两种兜底信号都认（notes 与 matchMode=latest）',
  /notes\.length/.test(feedsCode) && /matchMode === 'latest'/.test(feedsCode) &&
  /return '⚠️ ' \+ \(notes\[0\] \|\| KW_LATEST_NOTE/.test(feedsCode))
ok('A7 subCard.cardGeneric 支持 bullets，四种下发形态共用同一份列表',
  /const bullets = \(Array\.isArray\(x\.bullets\)/.test(cardCode) &&
  /const listMd = bullets\.length > 1/.test(cardCode) &&
  /c2cMarkdown: main \+ linkMd/.test(cardCode) &&
  /plain: head \+ '\\n' \+ title \+ listMd/.test(cardCode))
ok('A8 mkTaskCard 认新闻列表卡，且把逐条 bullets 回给前端预览',
  /const isListCard = built\.type === 'news' && list\.length > 1/.test(tasksCode) &&
  /bullets: isListCard \? list : \[\]/.test(tasksCode) &&
  /bullets: card\.bullets/.test(tasksCode))
ok('A9 task/build 同时回传结构化 preview 与 card.summary（构建失败为 null）',
  /preview: built\.ok \? \(built\.preview \|\| null\) : null/.test(tasksCode) &&
  /card: built\.ok && built\.card \? \(built\.card\.summary \|\| null\) : null/.test(tasksCode))
ok('A10 新闻正文标题用 markdown 超链接，不给 QQ 客户端留裸 URL',
  /'\[' \+ t \+ '\]\(' \+ u \+ '\)'/.test(newsCode) &&
  /media: \{ kind: 'article', url: firstUrl \}/.test(newsCode))
ok('A11 兜底警示进入实际下发卡片头行（card.markdown），不只写在 built.text',
  /const warn = \/未按关键词筛选\/\.test\(String\(p\.badge \|\| ''\)\)/.test(tasksCode) &&
  /const head = \(warn \? '⚠️ 未按关键词筛选 · ' : ''\)/.test(tasksCode) &&
  /head: card\.head/.test(tasksCode))
ok('A12 前端 news 配置说明与示意卡同步真检索口径（不再写「只筛标题」）',
  pageRaw.indexOf('按关键词真检索新闻') >= 0 &&
  pageRaw.indexOf('不再从滚动热榜里筛标题') >= 0 &&
  pageRaw.indexOf('命中 0 条会如实失败') >= 0 &&
  pageRaw.indexOf('明确标注「未按关键词筛选」') >= 0 &&
  pageRaw.indexOf('关键词只筛标题') < 0)
ok('A13 前端 QQ 形态预览渲染逐条 bullets（配 5 条能看见 5 条）',
  /pvCard\.card\.bullets \|\| \[\]\)\.length > 1/.test(pageRaw) &&
  /pvCard\.card\.bullets \|\| \[\]\)\.map/.test(pageRaw) &&
  /bullets: \(\(Array\.isArray\(c\.bullets\)/.test(pageRaw))

// ════════════════════ 假依赖 / 真跑 ════════════════════
const REAL_FEEDS = require(P.feeds)
const Q = { sends: [], reset() { this.sends = [] } }
const fakeQQ = {
  currentCred: () => ({ appId: 'APP1', secret: 'SEC1' }),
  getMusicUrl: async () => ({ ok: false, configured: false, data: {}, note: 'MOCK' }),
  async sendGroupMessage(id, body) { return this._rec('group', id, body) },
  async sendC2cMessage(id, body, msgType) { return this._rec('c2c', id, body, msgType) },
  async sendChannelMessage(id, body) { return this._rec('channel', id, body) },
  _rec(kind, id, body, msgType) {
    Q.sends.push({ kind, id, body, msgType })
    return { ok: true, configured: true, data: { message_id: 'MSG-' + Q.sends.length } }
  },
}
const p2 = n => String(n).padStart(2, '0')
const NEWS_CALLS = []
let NEWS_OF_FAIL = false
const fakeDaily = {
  bjNow: () => new Date(Date.now() + 8 * 3600 * 1000),
  bjDateStr: d => d.getUTCFullYear() + '-' + p2(d.getUTCMonth() + 1) + '-' + p2(d.getUTCDate()),
  lunarStr: () => '十月初一',
  newsOf: async (n) => {
    NEWS_CALLS.push(n)
    if (NEWS_OF_FAIL) return { ok: false, err: '新浪滚动源 403' }
    return { ok: true, items: ['要闻甲', '要闻乙'] }
  },
  buildDaily: async () => ({ text: '早安正文', modules: [], sections: [] }),
}
const KW_ITEMS = [1, 2, 3, 4, 5].map(i => ({
  id: 'kw' + i, title: '祝桥本地快讯第 ' + i + ' 条',
  url: 'https://news.example.com/a/' + i,
  cover: i === 1 ? 'http://img.example.com/cover.jpg' : '',
  source: 'sina_news',
}))
const FEED_CALLS = []
let FEED_MODE = 'hit'   // hit | latest | empty | throw
const fakeFeeds = {
  kwFetchItems: async (kws, sources, max, diag) => {
    FEED_CALLS.push({ kws: (kws || []).slice(), sources: (sources || []).slice(), max })
    if (FEED_MODE === 'throw') throw new Error('检索接口 502')
    if (FEED_MODE === 'empty') return { items: [], used: [], reasons: ['sina_news：搜索接口返回 0 条'], notes: [] }
    if (FEED_MODE === 'latest') {
      return {
        items: KW_ITEMS.slice(0, max).map(x => Object.assign({}, x, { matchMode: 'latest' })),
        used: ['sina_news'], reasons: [], notes: [REAL_FEEDS.KW_LATEST_NOTE],
      }
    }
    return { items: KW_ITEMS.slice(0, max).map(x => Object.assign({}, x)), used: ['sina_news'], reasons: [], notes: [] }
  },
  kwFetchNotice: REAL_FEEDS.kwFetchNotice,
  KW_LATEST_NOTE: REAL_FEEDS.KW_LATEST_NOTE,
  KW_RELIABLE_FALLBACK: REAL_FEEDS.KW_RELIABLE_FALLBACK,
  rssFeedItems: async () => ({ items: [], reason: '' }),
}
const fakeMedia = { searchExternal: async () => ({ mock: true, list: [] }), resolveQQMusicUrl: async () => '' }
let NO_CRED = false
const fakeBotCred = {
  resolve: async () => NO_CRED ? { ok: false, err: '没有凭据' } : ({ ok: true, bound: true, cred: { appId: 'APP1', secret: 'SEC1' } }),
  run: async (gate, fn) => gate.ok ? ({ ok: true, value: await fn() }) : ({ ok: false, err: gate.err }),
}
function inject(p, obj) {
  const m = new Module(p, module)
  m.filename = p; m.loaded = true; m.exports = obj
  require.cache[p] = m
}
function fresh(p) { try { delete require.cache[require.resolve(p)] } catch (_) {} }
function compile(src, file) {
  const m = new Module(file, module)
  m.filename = file
  m.paths = Module._nodeModulePaths(path.dirname(file))
  m._compile(src, file)
  return m.exports
}
function installFakes() {
  for (const k of Object.keys(P)) fresh(P[k])
  inject(P.qq, fakeQQ); inject(P.daily, fakeDaily); inject(P.feeds, fakeFeeds)
  inject(P.botCred, fakeBotCred); inject(P.media, fakeMedia)
}
function makeDb() {
  const logs = []
  const coll = name => ({
    insertOne: async d => { logs.push({ name, d }); return {} },
    updateOne: async () => ({ matchedCount: 1 }),
    findOne: async () => null,
    find: () => ({ toArray: async () => [] }),
  })
  return { coll, logs }
}
const USER = { uid: 'u1', botAppId: 'APP1' }
const NEWS_ROW = {
  id: 'task_news', ownerUserId: 'u1', botAppId: 'APP1', name: '新闻速递',
  source: { type: 'news', count: 5, keywords: ['祝桥'], sources: ['sina_news', 'baidu_news'] },
  content: '', targetGroups: ['G1'], targetC2C: [], targetChannels: [],
  runCount: 0, successCount: 0, failCount: 0, channelLabels: {},
}
function modOf(src) {
  installFakes()
  return src === tasksRaw ? (fresh(P.tasks), require(P.tasks)) : compile(src, P.tasks)
}
async function runBuild(src, source) {
  const mod = modOf(src)
  const hs = new Map()
  mod.regAll((name, fn) => hs.set(name, fn))
  return await hs.get('task/build')({ user: USER, payload: { source, groupIds: ['G1'], channelIds: [] }, coll: makeDb().coll })
}
async function runExecute(src, row) {
  Q.reset()
  const mod = modOf(src)
  return { out: await mod.executeTask(makeDb().coll, JSON.parse(JSON.stringify(row)), { trigger: 'manual' }), sends: Q.sends.slice() }
}
function noFake(o) {
  const s = JSON.stringify(o || '')
  return s.indexOf('〈') < 0 && s.indexOf('演示') < 0 && s.indexOf('example.invalid') < 0
}
function nakedUrl(text) {
  return String(text || '').replace(/\[[^\]]*\]\([^)]*\)/g, '').replace(/!\[[^\]]*\]\([^)]*\)/g, '').indexOf('http') >= 0
}
const BASE = { type: 'news', count: 5, keywords: ['祝桥'], sources: ['sina_news', 'baidu_news'] }

// ════════════════════ B. task/build 真跑 ════════════════════
;(async () => {
  console.log('\n=== B. task/build 真跑：新闻速递四种状态 ===')
  FEED_MODE = 'hit'; NEWS_OF_FAIL = false; FEED_CALLS.length = 0; NEWS_CALLS.length = 0
  const r1 = await runBuild(tasksRaw, Object.assign({}, BASE))
  // task/build 外层 ok 是 HTTP 响应恒真；构建成败要看 data.preview / data.card / data.error
  ok('B1 关键词「祝桥」真检索命中 ⇒ 构建成功（旧版在这里 100% 失败）',
    r1.data.preview !== null && r1.data.card !== null && r1.data.error === '', r1.data)
  ok('B2 预览真值是本次检索结果：5 条真标题 / 关键词 / 条数，无占位演示值',
    r1.data.preview.list.length === 5 && r1.data.preview.list[0] === '祝桥本地快讯第 1 条' &&
    r1.data.preview.badge === '关键词检索' && r1.data.preview.sub.indexOf('祝桥') >= 0 &&
    r1.data.preview.sub.indexOf('5 条') >= 0 && noFake(r1.data.preview))
  ok('B3 卡片摘要带 5 条 bullets、真实第一条链接与「查看全文」按钮',
    r1.data.card.bullets.length === 5 && r1.data.card.bullets[4] === '祝桥本地快讯第 5 条' &&
    r1.data.card.buttonLabel === '▶ 查看全文' && r1.data.card.url === KW_ITEMS[0].url &&
    r1.data.card.mode === 'markdown' && r1.data.card.hasCover === true)
  ok('B4 正文是编号 markdown 超链接，去掉链接后无裸 URL',
    r1.data.text.indexOf('📰 **新闻速递** · 祝桥') >= 0 &&
    r1.data.text.indexOf('[祝桥本地快讯第 1 条](https://news.example.com/a/1)') >= 0 &&
    !nakedUrl(r1.data.text))
  ok('B5 真去调 kwFetchItems（关键词 / 源 / 条数都对），完全没碰滚动热榜',
    FEED_CALLS.length === 1 && FEED_CALLS[0].kws[0] === '祝桥' &&
    FEED_CALLS[0].sources.join(',') === 'sina_news,baidu_news' && FEED_CALLS[0].max === 5 &&
    NEWS_CALLS.length === 0, { feed: FEED_CALLS, news: NEWS_CALLS })
  ok('B6 封面 http→https 后才进预览缩略图，note 如实写实际出数来源',
    r1.data.preview.thumbs[0] === 'https://img.example.com/cover.jpg' &&
    r1.data.preview.note.indexOf('sina_news') >= 0)

  FEED_CALLS.length = 0
  const r2 = await runBuild(tasksRaw, Object.assign({}, BASE, { intro: '早上好' }))
  ok('B7 随推送附言保留，且不因此多出裸链',
    r2.data.text.indexOf('早上好') >= 0 && !nakedUrl(r2.data.text))

  FEED_CALLS.length = 0
  const r3 = await runBuild(tasksRaw, Object.assign({}, BASE, { keywords: '祝桥, 花卉' }))
  ok('B8 字符串关键词按逗号切分，多个词都进检索',
    FEED_CALLS[0].kws.join(',') === '祝桥,花卉' &&
    r3.data.preview.sub.indexOf('祝桥、花卉') >= 0)

  FEED_CALLS.length = 0
  const r4 = await runBuild(tasksRaw, Object.assign({}, BASE, { count: 99 }))
  ok('B9 条数上限收敛到 10，不会向检索源索取无限条',
    FEED_CALLS[0].max === 10 && r4.data.preview.list.length === 5)

  FEED_CALLS.length = 0
  const r5 = await runBuild(tasksRaw, Object.assign({}, BASE, { sources: ['evil_source', 'sina_news'] }))
  ok('B10 未知源被过滤，只把白名单源交给检索（不信任前端传值）',
    FEED_CALLS[0].sources.join(',') === 'sina_news' && r5.data.error === '')

  FEED_MODE = 'latest'
  const r6 = await runBuild(tasksRaw, Object.assign({}, BASE))
  ok('B11 检索异常退滚动新闻 ⇒ 正文带 ⚠️、badge 标「未按关键词筛选」',
    r6.data.text.indexOf('⚠️') >= 0 &&
    r6.data.text.indexOf('未按关键词筛选') >= 0 &&
    r6.data.preview.badge === '未按关键词筛选' &&
    r6.data.preview.media.indexOf('未按关键词筛选') >= 0)
  ok('B11b 兜底警示同样进入**实际下发卡片头行**（不只写在纯文本里）',
    r6.data.card.head.indexOf('⚠️ 未按关键词筛选') >= 0 &&
    r6.data.card.bullets.length === 5, r6.data.card)

  FEED_MODE = 'empty'
  const r7 = await runBuild(tasksRaw, Object.assign({}, BASE))
  ok('B12 检索成功但 0 命中 ⇒ 如实失败，明确拒绝拿滚动新闻凑数',
    r7.data.preview === null && r7.data.card === null &&
    r7.data.error.indexOf('检索未返回条目') >= 0 &&
    r7.data.error.indexOf('未拿滚动新闻冒充') >= 0, r7.data)

  FEED_MODE = 'throw'
  const r8 = await runBuild(tasksRaw, Object.assign({}, BASE))
  ok('B13 检索模块抛异常 ⇒ 不冒泡崩溃，逐字回异常原因',
    r8.data.preview === null && r8.data.error.indexOf('检索异常') >= 0 &&
    r8.data.error.indexOf('502') >= 0, r8.data)

  FEED_MODE = 'hit'; NEWS_CALLS.length = 0; FEED_CALLS.length = 0
  const r9 = await runBuild(tasksRaw, { type: 'news', count: 2, keywords: [] })
  ok('B14 不填关键词 ⇒ 保持原「今日要闻」能力，零回归',
    r9.data.preview !== null && r9.data.preview.list.join(',') === '要闻甲,要闻乙' &&
    NEWS_CALLS.length === 1 && FEED_CALLS.length === 0 && r9.data.error === '')

  NEWS_OF_FAIL = true
  const r10 = await runBuild(tasksRaw, { type: 'news', count: 2, keywords: [] })
  ok('B15 热点要闻源挂了 ⇒ 如实失败，不编造标题',
    r10.data.preview === null && r10.data.error.indexOf('新闻获取失败') >= 0)
  NEWS_OF_FAIL = false

  // ════════════════════ C. executeTask 真发 ════════════════════
  console.log('\n=== C. executeTask 真跑（假 QQ，不发任何真实消息）===')
  FEED_MODE = 'hit'; NO_CRED = false
  const c1 = await runExecute(tasksRaw, NEWS_ROW)
  ok('C1 关键词新闻真的发出去了（旧版 built.ok=false ⇒ sent=0）',
    c1.out.ok === true && c1.out.sent === 1 && c1.sends.length === 1 &&
    c1.out.results[0].mode === 'card', { ok: c1.out.ok, sent: c1.out.sent })
  ok('C2 实际 payload 是 msg_type=2 Markdown 卡：5 条 bullets 全在，链接只走按钮',
    (() => {
      const b = c1.sends[0].body
      return typeof b === 'object' && b.content === '' &&
        b.markdown.indexOf('**「祝桥」共 5 条**') >= 0 &&
        b.markdown.indexOf('5. 祝桥本地快讯第 5 条') >= 0 &&
        b.keyboard && b.keyboard.content.rows[0].buttons[0].action.data === KW_ITEMS[0].url &&
        !nakedUrl(b.markdown)
    })(), c1.sends[0].body)

  FEED_MODE = 'empty'
  const c2 = await runExecute(tasksRaw, NEWS_ROW)
  ok('C3 0 命中时一条都不发、不假报成功（不拿滚动新闻冒充）',
    c2.out.ok === false && c2.sends.length === 0 && c2.out.sent === 0 &&
    String(c2.out.reason).indexOf('检索未返回条目') >= 0, { reason: c2.out.reason })

  FEED_MODE = 'latest'
  const c3 = await runExecute(tasksRaw, NEWS_ROW)
  ok('C4 兜底态仍可发送，但卡片头行必须带 ⚠️ 警示（群里一眼可辨）',
    c3.out.ok === true && c3.sends.length === 1 &&
    String(c3.sends[0].body.markdown).indexOf('⚠️ 未按关键词筛选') >= 0, c3.sends[0].body)

  FEED_MODE = 'hit'; NO_CRED = true
  const c4 = await runExecute(tasksRaw, NEWS_ROW)
  ok('C5 缺凭据 fail-closed：一条都不发、不假绿', c4.out.ok === false && c4.sends.length === 0)
  NO_CRED = false

  const c5 = await runExecute(tasksRaw, Object.assign({}, NEWS_ROW, { targetGroups: [], targetC2C: ['U1'] }))
  ok('C6 单聊目标走 markdown 超链接（c2c 不支持 keyboard），逐条列表不丢',
    c5.out.ok === true && c5.sends.length === 1 && c5.sends[0].kind === 'c2c' &&
    c5.sends[0].msgType === 'markdown' &&
    String(c5.sends[0].body).indexOf('[▶ 查看全文](' + KW_ITEMS[0].url + ')') >= 0 &&
    String(c5.sends[0].body).indexOf('5. 祝桥本地快讯第 5 条') >= 0)

  // ════════════════════ D. 共享兜底标注真跑 ════════════════════
  console.log('\n=== D. feeds.kwFetchNotice 真跑（关键词订阅 / 新闻速递共用）===')
  const N = REAL_FEEDS.kwFetchNotice
  ok('D1 真命中且无兜底信号 ⇒ 不加警示', N({ items: KW_ITEMS, notes: [], used: ['sina_news'] }) === '')
  ok('D2 notes 给出兜底原因 ⇒ 逐字带回 ⚠️', N({ items: KW_ITEMS, notes: ['检索接口限流'] }) === '⚠️ 检索接口限流')
  ok('D3 条目 matchMode=latest ⇒ 用 KW_LATEST_NOTE 标注', N({ items: [{ matchMode: 'latest' }], notes: [] }) === '⚠️ ' + REAL_FEEDS.KW_LATEST_NOTE)
  ok('D4 notes 为空但条目 latest ⇒ 仍标注（双信号任一命中即可）',
    N({ items: [{ matchMode: 'latest' }], notes: [] }).indexOf('未按关键词筛选') >= 0)
  ok('D5 空/异常入参不崩溃，且不会误报', N(null) === '' && N({}) === '' && N({ items: null, notes: null }) === '')
  ok('D6 keyword.js 两条推送路径都调用共享标注函数',
    (keywordCode.match(/const notice = kwFetchNotice\(fetched\)/g) || []).length >= 2 &&
    /判定与文案收口在 feeds\.kwFetchNotice/.test(keywordRaw))

  // ════════════════════ E. 变异测试 ════════════════════
  console.log('\n=== E. 变异测试：改坏实现，判据必须翻红 ===')
  const badOld = tasksRaw.replace(
    "    if (kws.length) {\n      const sources =",
    "    if (kws.length) {\n      const nw0 = await daily.newsOf(n)\n      const picked0 = (nw0.items || []).filter(t => kws.some(k => String(t).indexOf(k) >= 0))\n      if (!picked0.length) return { ok: false, type: type, error: '已取回 ' + (nw0.items || []).length + ' 条要闻，但其中没有包含关键词「' + kws.join('、') + '」的条目' }\n      const sources =")
  ok('E0 旧滚动筛标题变异源真的替换成功', badOld !== tasksRaw && badOld.indexOf('没有包含关键词') >= 0)
  FEED_MODE = 'hit'
  const e1 = await runBuild(badOld, Object.assign({}, BASE))
  ok('E1 恢复旧「滚动热榜按标题精确筛」⇒ B1 判据翻红（正是用户截图故障）',
    !(e1.data.preview !== null && e1.data.card !== null && e1.data.error === '') &&
    e1.data.error.indexOf('没有包含关键词') >= 0, { error: e1.data.error })

  const badNotice = tasksRaw.replace("(notice ? notice + '\\n\\n' : '')", "''")
  ok('E1b 撤兜底标注变异源替换成功', badNotice !== tasksRaw)
  FEED_MODE = 'latest'
  const e2 = await runBuild(badNotice, Object.assign({}, BASE))
  ok('E2 正文不带 ⚠️ 就发出 ⇒ B11 判据翻红',
    !(e2.data.text.indexOf('⚠️') >= 0 && e2.data.text.indexOf('未按关键词筛选') >= 0), e2.data.text)

  const badFallback = tasksRaw.replace(
    "    if (!items.length) {\n        const why =",
    "    if (!items.length) {\n        const rr = await daily.newsOf(n)\n        if (rr.ok) return { ok: true, type: type, text: rr.items.join('\\n'), preview: mkPreview('news', { title: '今日要闻', body: rr.items.join('\\n') }) }\n        const why =")
  ok('E2b 0 命中拿滚动凑数变异源替换成功', badFallback !== tasksRaw)
  FEED_MODE = 'empty'
  const e3 = await runBuild(badFallback, Object.assign({}, BASE))
  ok('E3 0 命中改用滚动新闻冒充命中 ⇒ B12 判据翻红',
    !(e3.data.preview === null && e3.data.card === null && e3.data.error.indexOf('检索未返回条目') >= 0),
    { preview: e3.data.preview, error: e3.data.error })

  const badBullets = tasksRaw.replace('bullets: isListCard ? list : []', 'bullets: []')
  ok('E3b 丢列表变异源替换成功', badBullets !== tasksRaw)
  FEED_MODE = 'hit'
  const e4 = await runBuild(badBullets, Object.assign({}, BASE))
  ok('E4 卡片只发第一条 ⇒ B3/C2 判据翻红（配 5 条只出 1 条）',
    !(e4.data.card.bullets.length === 5 && e4.data.card.bullets[4] === '祝桥本地快讯第 5 条'), e4.data.card)

  const badHead = tasksRaw.replace("const head = (warn ? '⚠️ 未按关键词筛选 · ' : '') +", "const head = '' +")
  ok('E4b 撤卡片头行警示变异源替换成功', badHead !== tasksRaw)
  FEED_MODE = 'latest'
  const e5 = await runBuild(badHead, Object.assign({}, BASE))
  const e5c = await runExecute(badHead, NEWS_ROW)
  ok('E5 兜底警示只写在纯文本、卡片头行没有 ⇒ B11b/C4 判据都翻红',
    !(e5.data.card.head.indexOf('⚠️ 未按关键词筛选') >= 0) &&
    !(c3.out.ok === true && String(e5c.sends[0] && e5c.sends[0].body && e5c.sends[0].body.markdown || '').indexOf('⚠️ 未按关键词筛选') >= 0),
    { head: e5.data.card.head })

  const badUi = pageRaw.replace('不再从滚动热榜里筛标题', '只按标题筛关键词')
  ok('E6 前端文案回退 ⇒ A12 判据翻红',
    badUi !== pageRaw && !(badUi.indexOf('不再从滚动热榜里筛标题') >= 0 && badUi.indexOf('关键词只筛标题') < 0))

  const badKw = keywordRaw.replace('return feeds.kwFetchNotice(fetched)', "return ''")
  ok('E7 关键词链私自改写兜底标注 ⇒ A5 判据翻红（两处必然漂移）',
    badKw !== keywordRaw && !/return feeds\.kwFetchNotice\(fetched\)/.test(stripJsComments(badKw)))

  console.log('\n===============================================')
  if (fail) {
    console.log('[FAIL] 失败 ' + fail + ' 条 / 共 ' + (pass + fail) + ' 条')
    fails.forEach(f => console.log('   - ' + f))
    process.exit(1)
  }
  console.log('[PASS] 全部通过：' + pass + ' 条断言')
})().catch(e => { console.error('GUARD_CRASH ' + (e && e.stack || e)); process.exit(1) })
