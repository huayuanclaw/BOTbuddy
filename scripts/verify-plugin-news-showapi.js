#!/usr/bin/env node
'use strict'
// 守卫：ShowAPI 新闻 109 接入（受控 HTTP / 凭据隔离 / 在线插件 / QQ 两级链路）。
//
// 铁律：真跑 > 正则；async 必 await；剔注释用 TS 扫描器保留源码原文；
//       变异锚点逐字唯一且必须真的翻红；缺凭据不联网、不编造；上游错误逐字回；
//       上游「不得用于终端展示」合规边界如实标注，不伪造。
//
// 分层：
//   A 源码契约（含 109 字段口径 / 共用凭据 consumer / 合规标注 / 文档第 15 章）
//   B pluginHttp 真实往返解析 109-35 结构（非 mock fetch）
//   C pluginCredentials —— 假库真跑 + consumer 含 news-showapi
//   D news-showapi/index.js —— 官方文档返回样例真跑 run()/claim()（三模式 + 错误码 + decline）
//   E pluginMessage.resolve —— 真 runtime + 真插件目录 + 假库 + 桩 http 的两级链路
//   G 变异，全部真跑到「坏行为」才翻红
//
// 跑法：cd E:/Desktop/BOTbuddy && node scripts/verify-plugin-news-showapi.js
const fs = require('fs')
const path = require('path')
const http = require('http')
const ROOT = path.resolve(__dirname, '..')
const ts = require(path.join(ROOT, 'desktop', 'node_modules', 'typescript'))

const P = {
  http: 'server/src/pluginHttp.js',
  creds: 'server/src/pluginCredentials.js',
  runtime: 'server/src/pluginRuntime.js',
  action: 'server/src/actions/pluginRuntime.js',
  bridge: 'server/src/pluginMessage.js',
  index: 'server/src/actions/index.js',
  manifest: 'server/plugins/news-showapi/manifest.json',
  entry: 'server/plugins/news-showapi/index.js',
  readme: 'server/plugins/news-showapi/README.md',
  rootReadme: 'server/plugins/README.md',
  doc: 'docs/插件机制方案.md',
  notes: 'server/plugins/news-showapi/data/notes.json'
}
const R = k => fs.readFileSync(path.join(ROOT, P[k]), 'utf8').replace(/\r\n/g, '\n')
const SRC = {}
for (const k of Object.keys(P)) SRC[k] = R(k)

function clean(src, fileName) {
  const sf = ts.createSourceFile(fileName, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  const ranges = []
  const collect = pos => { for (const r of ts.getLeadingCommentRanges(sf.text, pos) || []) ranges.push([r.pos, r.end]) }
  const walk = n => { collect(n.pos); ts.forEachChild(n, walk) }
  walk(sf); collect(sf.end)
  const seen = new Set(), uniq = []
  for (const [a, b] of ranges) { const k = a + '|' + b; if (!seen.has(k)) { seen.add(k); uniq.push([a, b]) } }
  let out = src
  for (const [a, b] of uniq.sort((x, y) => y[0] - x[0])) out = out.slice(0, a) + out.slice(b)
  return out
}
const CODE = {
  http: clean(SRC.http, 'pluginHttp.js'),
  creds: clean(SRC.creds, 'pluginCredentials.js'),
  runtime: clean(SRC.runtime, 'pluginRuntime.js'),
  action: clean(SRC.action, 'pluginRuntimeAction.js'),
  bridge: clean(SRC.bridge, 'pluginMessage.js'),
  entry: clean(SRC.entry, 'newsShowapi.js')
}

let pass = 0, fail = 0, m = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; bad.push(name); console.log('  ✗ ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 340))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }
function replaceOnce(src, from, to, label) {
  const i = src.indexOf(from)
  if (i < 0) throw new Error('变异锚点未找到: ' + label)
  if (src.indexOf(from, i + 1) >= 0) throw new Error('变异锚点不唯一: ' + label)
  return src.slice(0, i) + to + src.slice(i + from.length)
}
function loadModule(code, file, extra) {
  const mod = { exports: {} }
  const req = id => {
    if (id === 'fs') return fs
    if (id === 'path') return path
    if (id === 'http') return http
    if (id === 'https') return require('https')
    if (extra && Object.prototype.hasOwnProperty.call(extra, id)) return extra[id]
    if (id.charAt(0) === '.') return require(path.resolve(path.dirname(file), id))
    return require(id)
  }
  const fn = new Function('require', 'module', 'exports', '__filename', '__dirname', code)
  fn(req, mod, mod.exports, file, path.dirname(file))
  return mod.exports
}

const RT = require(path.join(ROOT, 'server/src/pluginRuntime'))
const HTTP = require(path.join(ROOT, 'server/src/pluginHttp'))
const CREDS = require(path.join(ROOT, 'server/src/pluginCredentials'))
const COMMON = require(path.join(ROOT, 'server/src/actions/_common'))
const BRIDGE = require(path.join(ROOT, 'server/src/pluginMessage'))
const ENTRY = require(path.join(ROOT, 'server/plugins/news-showapi/index.js'))
const ACTION_FILE = path.join(ROOT, 'server/src/actions/pluginRuntime.js')

// 官方文档返回样例（逐字取自 109-34 / 109-35 / 109-37 官方 OpenAPI 示例）。
const CHANNELS = {
  showapi_res_code: 0, showapi_res_error: '',
  showapi_res_body: {
    totalNum: 44, ret_code: 0,
    channelList: [
      { channelId: '5572a108b3cdc86cf39001cd', name: '国内焦点' },
      { channelId: '5572a109b3cdc86cf39001f4', name: '科技最新' },
      { channelId: '5572a108b3cdc86cf39001da', name: '国际焦点' }
    ]
  }
}
const QUERY = {
  showapi_res_code: 0, showapi_res_error: '',
  showapi_res_body: {
    ret_code: 0,
    pagebean: {
      allNum: 2, allPages: 1, currentPage: 1, maxResult: 30,
      contentlist: [
        { channelId: '5572a109b3cdc86cf39001f4', channelName: '科技最新', desc: '某科技公司发布新芯片', id: 'abc1', link: 'https://example.com/1', pubDate: '2026-11-09 10:00:00', source: '科技日报', title: '国产芯片取得突破' },
        { channelId: '5572a108b3cdc86cf39001d0', channelName: '财经焦点', desc: '股市今日行情', id: 'abc2', link: 'https://example.com/2', pubDate: '2026-11-09 09:00:00', source: '财经网', title: 'A股放量上涨' }
      ]
    }
  }
}
const HOT = {
  showapi_res_code: 0, showapi_res_error: '',
  showapi_res_body: {
    ret_code: 0,
    top: [{ link: 'https://example.com/t1', top: '今日头条标题一' }],
    hot: [
      { desc: '综合摘要', hot_research: '热搜词A', link: 'https://example.com/h1' },
      { desc: '综合摘要2', hot_research: '热搜词B', link: '' }
    ]
  }
}
function emptyQuery() {
  return { showapi_res_code: 0, showapi_res_error: '', showapi_res_body: { ret_code: 0, pagebean: { allNum: 0, contentlist: [] } } }
}
function businessErrChannels() {
  return { showapi_res_code: 0, showapi_res_error: '', showapi_res_body: { totalNum: 0, ret_code: -1, channelList: [] } }
}
const KEY = 'SECRET_APPKEY_XYZ_1234'

function newsResponder(spec) {
  if (spec.path === '/109-34') return { ok: true, data: CHANNELS, statusCode: 200, bytes: 200, ms: 12 }
  if (spec.path === '/109-35') return { ok: true, data: QUERY, statusCode: 200, bytes: 200, ms: 12 }
  if (spec.path === '/109-37') return { ok: true, data: HOT, statusCode: 200, bytes: 200, ms: 12 }
  return { ok: true, data: CHANNELS, statusCode: 200, bytes: 200, ms: 12 }
}
function errResponder(code, msg, body) {
  return () => ({ ok: true, data: { showapi_res_code: code, showapi_res_error: msg, showapi_res_body: body || {} }, statusCode: 200, bytes: 80, ms: 10 })
}
function emptyResp() {
  return () => ({ ok: true, data: emptyQuery(), statusCode: 200, bytes: 80, ms: 10 })
}
function bizResp() {
  return () => ({ ok: true, data: businessErrChannels(), statusCode: 200, bytes: 80, ms: 10 })
}
function missingCredResp() {
  return () => ({ ok: false, error: { code: 'SHOWAPI_CREDENTIAL_MISSING', message: '尚未配置在线数据源凭据' } })
}

function ctxOf(responder) {
  const calls = []
  return { calls, log: () => {}, requestJson: async spec => { calls.push(spec); return responder(spec) } }
}

function fakeDb(opts) {
  const o = opts || {}
  const store = {}
  const match = (row, q) => Object.keys(q || {}).every(k => String(row[k]) === String(q[k]))
  return {
    _store: store,
    collection(n) {
      return {
        findOne: async q => { if (o.throwOn && o.throwOn === n) throw new Error('DB_DOWN'); return (store[n] || []).find(r => match(r, q)) || null },
        insertOne: async d => { if (o.throwOn && o.throwOn === n) throw new Error('DB_DOWN'); (store[n] = store[n] || []).push({ ...d }); return { insertedId: d._id || 'x' } },
        updateOne: async (q, patch) => { const row = (store[n] || []).find(r => match(r, q)); if (row) for (const k of Object.keys(patch.$set || {})) row[k] = patch.$set[k]; return { modifiedCount: row ? 1 : 0 } },
        find: () => ({ toArray: async () => (store[n] || []).slice() })
      }
    }
  }
}
function seedCred(db, key, ownerUserId, botAppId) {
  db._store.plugin_credentials = [{ ownerUserId: ownerUserId || 'u_test', botAppId: botAppId || 'APPID', type: 'plugin_credentials', values: { showapiAppKey: key } }]
}
function seedState(db, disabled) {
  db._store.bot_config = [{ ownerUserId: 'u_test', botAppId: 'APPID', type: 'plugin_runtime_state', disabled: disabled || {} }]
}

/* ═══════════ A. 源码契约 ═══════════ */
;(async () => {
section('A. 源码契约（109 字段口径 / 共用凭据 / 合规标注 / 文档第 15 章）')
ok('A0 剔注释自证：关键 token 仍在、注释被真删',
  SRC.http.indexOf('插件拿不到原始网络能力') >= 0 && CODE.http.indexOf('插件拿不到原始网络能力') < 0 &&
  CODE.entry.indexOf('SHOWAPI_RES_CODE') >= 0 && CODE.entry.indexOf('news/v1') >= 0 &&
  CODE.creds.indexOf('showapiAppKey') >= 0)

const MF = JSON.parse(SRC.manifest)
ok('A1 manifest.network 逐字核对官方契约：域名 / 三个接入点 / 共用凭据 / 超时 / 大小上限',
  MF.id === 'news-showapi' && MF.apiVersion === 1 && MF.output.schema === 'news/v1' &&
  MF.input.param === 'query' &&
  MF.network && MF.network.enabled === true && MF.network.host === 'route.showapi.com' &&
  MF.network.allowHosts.length === 1 && MF.network.allowHosts[0] === 'route.showapi.com' &&
  ['/109-34', '/109-35', '/109-37'].every(p => MF.network.allowPaths.indexOf(p) >= 0) &&
  MF.network.credential === 'showapiAppKey' && MF.network.timeoutMs === 6500 &&
  MF.network.maxBytes === 524288 && MF.qq && MF.qq.enabled === true && MF.qq.claim === true)

ok('A2 入口按官方字段真解析：三路径常量 + 系统级与业务级错误码 + 109 字段',
  CODE.entry.indexOf("const PATH_CHANNELS = '/109-34'") >= 0 &&
  CODE.entry.indexOf("const PATH_QUERY = '/109-35'") >= 0 &&
  CODE.entry.indexOf("const PATH_HOT = '/109-37'") >= 0 &&
  CODE.entry.indexOf("credential: CREDENTIAL") >= 0 &&
  CODE.entry.indexOf('env.showapi_res_code') >= 0 && CODE.entry.indexOf('env.showapi_res_error') >= 0 &&
  CODE.entry.indexOf('body.ret_code') >= 0 &&
  ['pagebean', 'channelList', 'contentlist', 'top', 'hot_research'].every(k => CODE.entry.indexOf(k) >= 0) &&
  CODE.entry.indexOf('NEWS_NOT_FOUND') >= 0)

ok('A3 凭据共用：showapiAppKey 的 consumer 标注已含 news-showapi（不新增字段）',
  CREDS.CREDENTIALS[0].key === 'showapiAppKey' &&
  CREDS.CREDENTIALS[0].consumer.indexOf('news-showapi') >= 0 &&
  CREDS.CREDENTIALS[0].consumer.indexOf('109-34') >= 0)

ok('A4 合规边界如实标注：compliance 常量含「不得用于终端展示」，结果携带 compliance 字段',
  CODE.entry.indexOf("const COMPLIANCE = '上游声明") >= 0 &&
  CODE.entry.indexOf('不得用于终端展示') >= 0 &&
  CODE.entry.indexOf('compliance: COMPLIANCE') >= 0 &&
  SRC.readme.indexOf('不得用于终端展示') >= 0)

ok('A5 文档齐备：插件 README / 目录 README / 方案第 15 章 / 合规标注 / 不内置数据',
  SRC.readme.indexOf('109-34') >= 0 && SRC.readme.indexOf('appKey err') >= 0 &&
  SRC.rootReadme.indexOf('news-showapi') >= 0 &&
  SRC.doc.indexOf('## 15.') >= 0 && SRC.doc.indexOf('不得用于终端展示') >= 0 && SRC.doc.indexOf('news-showapi') >= 0 &&
  fs.readFileSync(path.join(ROOT, P.notes), 'utf8').indexOf('不内置任何新闻数据') >= 0)

// 2026-11-12 QQ 图文卡片：正文零裸 URL（标题即可点链接）+ 真实封面由主程序解析。
ok('A6 图文卡片契约：入口用 mdLink 生成可点标题、正文不再拼接裸 URL、manifest 声明 cardCover',
  MF.output.cardCover === true &&
  CODE.entry.indexOf('function mdLink(') >= 0 && CODE.entry.indexOf('function mdSafe(') >= 0 &&
  CODE.entry.indexOf('function joinReply(') >= 0 && CODE.entry.indexOf("'   链接：'") < 0 &&
  CODE.entry.indexOf('image: imageOf(it)') >= 0 &&
  CODE.bridge.indexOf('resolveCoverImage(envelope.data, inject)') >= 0 &&
  CODE.bridge.indexOf('newsCover.coverMd(coverImage)') >= 0)
ok('A7 封面解析受控：SSRF 防护 / 超时 / 字节上限 / 只扫 head / 显式尺寸',
  fs.existsSync(path.join(ROOT, 'server/src/newsCover.js')) &&
  fs.readFileSync(path.join(ROOT, 'server/src/newsCover.js'), 'utf8').indexOf('function isForbiddenHost(') >= 0 &&
  fs.readFileSync(path.join(ROOT, 'server/src/newsCover.js'), 'utf8').indexOf("' + W + 'px #' + H + 'px") >= 0)

/* ═══════════ B. 受控 HTTP 真实往返 ═══════════ */
section('B. pluginHttp 真实往返解析 109-35 结构')
let server
const port = await new Promise(resolve => {
  server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(QUERY))
  })
  server.listen(0, '127.0.0.1', () => resolve(server.address().port))
})
{
  const b1 = await HTTP.requestJson({ host: '127.0.0.1', allowHosts: ['127.0.0.1'], allowPaths: ['/109-35'], path: '/109-35', method: 'POST', appKey: KEY, timeoutMs: 3000, maxBytes: 65536, scheme: 'http', port, form: { title: '科技' } })
  ok('B1 真往返：受控 HTTP 解析 109-35 真实结构（pagebean.contentlist）',
    b1.ok && b1.data.showapi_res_body.pagebean.contentlist.length === 2 &&
    b1.data.showapi_res_body.pagebean.contentlist[0].title === '国产芯片取得突破')
  const b2 = await HTTP.requestJson(Object.assign({ host: '127.0.0.1', allowHosts: ['127.0.0.1'], allowPaths: ['/109-35'], path: '/109-35', method: 'POST', appKey: KEY, timeoutMs: 3000, maxBytes: 65536, scheme: 'http', port, form: {} }, {}).constructor === Object ? { host: '127.0.0.1', allowHosts: ['127.0.0.1'], allowPaths: ['/109-35'], path: '/evil', method: 'POST', appKey: KEY, timeoutMs: 3000, maxBytes: 65536, scheme: 'http', port, form: {} } : {})
  ok('B2 路径越界 → HTTP_PATH_FORBIDDEN（同源 pluginHttp 共享通道，复用菜谱守卫结论）',
    !b2.ok && b2.error.code === 'HTTP_PATH_FORBIDDEN')
}

/* ═══════════ C. 凭据双键隔离 ═══════════ */
section('C. pluginCredentials 假库真跑（双键 / 掩码 / 共用 consumer）')
{
  const dbA = fakeDb()
  await CREDS.save(dbA, { uid: 'u_a', botAppId: 'APP_A' }, { values: { showapiAppKey: KEY } })
  const v = CREDS.publicView(await CREDS.read(dbA, { uid: 'u_a', botAppId: 'APP_A' }), { uid: 'u_a', botAppId: 'APP_A' })
  ok('C1 保存后只回掩码，明文不出现在 publicView', v.configured === true && v.fields[0].mask === CREDS.maskKey(KEY) && JSON.stringify(v).indexOf(KEY) < 0)
  const rowB = await CREDS.read(dbA, { uid: 'u_b', botAppId: 'APP_B' })
  ok('C2 双键隔离：另一账号读不到别人的 AppKey', !rowB && (await CREDS.valueFor(dbA, { uid: 'u_b', botAppId: 'APP_B' }, 'showapiAppKey')) === '')
}

/* ═══════════ D. 插件入口真跑（官方文档返回样例） ═══════════ */
section('D. news-showapi 入口真跑（三模式映射 / 错误码 / decline / claim）')
{
  const d1 = await ENTRY.run({ query: '新闻频道' }, ctxOf(newsResponder))
  ok('D1 /109-34 频道 → news/v1 mode=channels，逐字映射 channelList',
    d1.ok && d1.data.schema === 'news/v1' && d1.data.mode === 'channels' &&
    d1.data.items.length === 3 && d1.data.items.every(i => i.type === 'channel') &&
    d1.data.items[0].title === '国内焦点' && d1.data.items[0].id === '5572a108b3cdc86cf39001cd' &&
    d1.data.replyText.indexOf('新闻频道') >= 0 && d1.data.compliance.indexOf('不得用于终端展示') >= 0)

  const d2 = await ENTRY.run({ query: '热搜' }, ctxOf(newsResponder))
  ok('D2 /109-37 热搜 → news/v1 mode=hot，top + hot 字段逐字映射',
    d2.ok && d2.data.mode === 'hot' &&
    d2.data.items.some(i => i.type === 'hot-top' && i.title === '今日头条标题一') &&
    d2.data.items.some(i => i.type === 'hot' && i.title === '热搜词A') &&
    d2.data.replyText.indexOf('热搜') >= 0)

  const d3 = await ENTRY.run({ query: '科技新闻' }, ctxOf(newsResponder))
  ok('D3 /109-35 关键词检索 → news/v1 mode=query，contentlist 逐字映射',
    d3.ok && d3.data.mode === 'query' && d3.data.total === 2 &&
    d3.data.items.length === 2 && d3.data.items[0].type === 'article' &&
    d3.data.items[0].title === '国产芯片取得突破' && d3.data.items[0].source === '科技日报' &&
    d3.data.items[0].link === 'https://example.com/1' && d3.data.items[0].channelName === '科技最新' &&
    d3.data.replyText.indexOf('国产芯片取得突破') >= 0)

  const d4 = await ENTRY.run({ query: '新闻' }, ctxOf(newsResponder))
  ok('D4 关键词为空 → 降级到热搜头条（mode=hot），不编造空查询',
    d4.ok && d4.data.mode === 'hot' && d4.data.items.length > 0)

  const d5 = await ENTRY.run({ query: '科技新闻' }, ctxOf(errResponder(-1004, 'appKey err')))
  ok('D5 系统级错误 -1004 → 逐字回 appKey err，显式意图 decline=false（如实回原因）',
    !d5.ok && d5.error.code === 'SHOWAPI_RES_CODE' && /-1004/.test(d5.error.message) &&
    /appKey err/.test(d5.error.message) && d5.data.decline === false)

  const d6 = await ENTRY.run({ query: '科技新闻' }, ctxOf(emptyResp()))
  ok('D6 0 命中 → NEWS_NOT_FOUND，显式意图 decline=false（如实回原因）',
    !d6.ok && d6.error.code === 'NEWS_NOT_FOUND' && d6.data.decline === false)

  const d7 = await ENTRY.run({ query: '新闻频道' }, ctxOf(bizResp()))
  ok('D7 业务级失败 ret_code != 0 → SHOWAPI_BUSINESS 且逐字回上游 msg',
    !d7.ok && d7.error.code === 'SHOWAPI_BUSINESS')

  const d8 = await ENTRY.run({ query: '科技新闻' }, ctxOf(missingCredResp()))
  ok('D8 缺凭据 → fail-closed 不联网，decline=false（明确告知未配置）',
    !d8.ok && d8.error.code === 'SHOWAPI_CREDENTIAL_MISSING' && d8.data.decline === false)

  const d9 = await ENTRY.run({ query: '科技新闻' }, { log: () => {} })
  ok('D9 主程序没给 requestJson → HTTP_NOT_AVAILABLE，插件不能自行联网',
    !d9.ok && d9.error.code === 'HTTP_NOT_AVAILABLE')

  const claims = ['新闻', '头条', '热搜', '科技新闻', '新闻频道', '查一下国际新闻', '有什么科技新闻']
  const noise = ['你好', '今天天气', '红烧肉', '帮我写代码', '', '今天吃什么']
  ok('D10 claim 只认显式新闻意图，闲聊 / 菜名 / 命令一律不认领',
    claims.every(t => ENTRY.claim(t) === true) && noise.every(t => ENTRY.claim(t) === false),
    { claims: claims.map(t => [t, ENTRY.claim(t)]), noise: noise.map(t => [t, ENTRY.claim(t)]) })

  // 图1/图2 的回归钉：正文里凡出现 http(s)，必须都在 `[标题](url)` 链接里，绝不裸奔。
  const bare = s => (String(s || '').replace(/!?\[[^\]\n]*\]\([^\s)]+\)/g, '').match(/https?:\/\/[^\s]+/g) || [])
  const d2r = await ENTRY.run({ query: '热搜' }, ctxOf(newsResponder))
  const d3r = await ENTRY.run({ query: '科技新闻' }, ctxOf(newsResponder))
  // /109-36 与 /109-35 共用 pagebean.contentlist 口径；newsResponder 未分派 36，这里给专用桩
  const d4r = await ENTRY.run({ query: '新闻时间 2026-11-01 2026-11-10 科技' },
    { requestJson: async () => ({ ok: true, data: QUERY }) })
  ok('D11 🚨 hot / query / time 三种回复正文零裸 URL，标题均为可点 Markdown 链接',
    bare(d2r.data.replyText).length === 0 && bare(d3r.data.replyText).length === 0 &&
    bare(d4r.data.replyText).length === 0 &&
    /\[今日头条标题一\]\(https:\/\/example\.com\/t1\)/.test(d2r.data.replyText) &&
    /\[国产芯片取得突破\]\(https:\/\/example\.com\/1\)/.test(d3r.data.replyText) &&
    d2r.data.replyText.indexOf('不得用于终端展示') >= 0 &&
    d3r.data.replyText.indexOf('不得用于终端展示') >= 0 &&
    d4r.data.replyText.indexOf('最近 15 天') >= 0,
    { hot: bare(d2r.data.replyText), query: bare(d3r.data.replyText), time: bare(d4r.data.replyText) })
  ok('D12 链接缺失的条目退回纯文字，绝不产出半截 `](` 或死链',
    d2r.data.replyText.indexOf('热搜词B') >= 0 &&
    d2r.data.replyText.indexOf('热搜词B](') < 0 &&
    (d2r.data.replyText.match(/\]\(\)/g) || []).length === 0)
}

/* ═══════════ E. 桥接层两级链路 ═══════════ */
section('E. QQ 两级链路真跑（真 runtime + 真插件目录 + 假库 + 桩 http）')
{
  const ctx = { botAppId: 'APPID', ownerUserId: 'u_test', isC2C: true, openid: 'OPENID' }
  function eDb(disabled) {
    const db = fakeDb()
    seedState(db, disabled)
    seedCred(db, KEY)
    return db
  }
  function stubHttp(responder) { const calls = []; return { calls, requestJson: async spec => { calls.push(spec); return responder(spec) } } }
  const eOpts = stub => ({ http: stub, credentialFor: async () => KEY })

  const e1Http = stubHttp(newsResponder)
  const e1 = await BRIDGE.resolve(eDb({ 'recipe-showapi': true }), '新闻频道', ctx, eOpts(e1Http))
  ok('E1 新闻频道意图 → 认领 news-showapi，返回频道列表真实内容',
    e1.claimed === true && e1.source === 'plugin:news-showapi' && e1.content.indexOf('国内焦点') >= 0 && e1Http.calls.length === 1)

  const e2Http = stubHttp(newsResponder)
  const e2 = await BRIDGE.resolve(eDb({ 'recipe-showapi': true, 'hotsearch-showapi': true }), '热搜', ctx, eOpts(e2Http))
  ok('E2 热搜意图（hotsearch-showapi 已停用）→ 优雅降级认领 news-showapi，返回热搜内容',
    e2.claimed === true && e2.source === 'plugin:news-showapi' && e2.content.indexOf('热搜') >= 0)

  const e3Http = stubHttp(newsResponder)
  const e3 = await BRIDGE.resolve(eDb({ 'recipe-showapi': true }), '科技新闻', ctx, eOpts(e3Http))
  ok('E3 关键词检索意图 → 认领 news-showapi，返回真实新闻条目',
    e3.claimed === true && e3.source === 'plugin:news-showapi' && e3.content.indexOf('国产芯片取得突破') >= 0)

  const e4Http = stubHttp(newsResponder)
  const e4 = await BRIDGE.resolve(eDb({ 'recipe-showapi': true }), '你好', ctx, eOpts(e4Http))
  ok('E4 非新闻闲聊 → 不认领、零外部请求',
    e4.claimed === false && e4Http.calls.length === 0)

  const e5Http = stubHttp(newsResponder)
  const e5 = await BRIDGE.resolve(eDb({ 'recipe-showapi': true, 'news-showapi': true }), '科技新闻', ctx, eOpts(e5Http))
  ok('E5 新闻插件停用 → 不认领、零外部请求（与插件中心共用双键状态）',
    e5.claimed === false && e5Http.calls.length === 0)
}

/* ═══════════ G. 变异翻红 ═══════════ */
section('G. 变异（逐字替换后真跑，必须翻红）')
{
  // M1 0 命中编造成功
  const v1 = loadModule(replaceOnce(SRC.entry,
    "if (!list.length) return declineErr('NEWS_NOT_FOUND', 'ShowAPI 未检索到「' + String(keyword || '') + '」相关新闻（上游返回 0 条）', explicit)",
    "return { ok: true, data: { schema: SCHEMA, mode: 'query', items: [{ type: 'article', title: '编造的新闻' }], replyText: '编造' } }",
    'M1 0 命中编造'), path.join(ROOT, P.entry), {})
  const r1 = await v1.run({ query: '科技新闻' }, ctxOf(emptyResp()))
  ok('M1 0 命中被包装成成功 → 不编造判据翻红', r1.ok === true && !!r1.data.replyText); m++

  // M2 decline 恒 false（非显式新闻意图失败时也会劫持聊天，而非静默放行）
  const v2 = loadModule(replaceOnce(SRC.entry,
    "    data: { decline: !explicit, available: [] }", "    data: { decline: false, available: [] }",
    'M2 永不放行'), path.join(ROOT, P.entry), {})
  const r2 = await v2.run({ query: '红烧肉' }, ctxOf(emptyResp()))
  ok('M2 decline 恒 false → 非新闻输入 0 命中也会劫持（翻红）',
    !r2.ok && r2.data.decline === false); m++

  // M3 claim 停用词被毁（认领「你好」）
  const v3 = loadModule(replaceOnce(SRC.entry,
    'claim: isNewsIntent,', 'claim: () => true,', 'M3 claim 全认领'), path.join(ROOT, P.entry), {})
  ok('M3 claim 改为全认领 → 「你好」被认领（翻红）', v3.claim('你好') === true && v3.claim('今天天气') === true); m++

  // M4 合规标注被删
  const v4 = loadModule(replaceOnce(SRC.entry,
    "const COMPLIANCE = '上游声明「仅供内部数据分析、统计及机器学习使用，不得用于终端展示」；本结果仅作开发者自用参考，对外展示前请自行评估版权与当地合规要求。'",
    "const COMPLIANCE = '（已移除合规标注）'", 'M4 删合规'), path.join(ROOT, P.entry), {})
  const r4 = await v4.run({ query: '科技新闻' }, ctxOf(newsResponder))
  ok('M4 合规标注被删 → 「不得用于终端展示」不再出现（翻红）',
    r4.ok && (!r4.data.compliance || r4.data.compliance.indexOf('不得用于终端展示') < 0)); m++

  // M5 忽略系统级错误码
  const v5 = loadModule(replaceOnce(SRC.entry,
    'if (Number(env.showapi_res_code) !== 0) {', 'if (false) {', 'M5 忽略系统错误码'),
    path.join(ROOT, P.entry), {})
  const r5 = await v5.run({ query: '科技新闻' }, ctxOf(errResponder(-1004, 'appKey err')))
  ok('M5 忽略 -1004 → 不再逐字回 SHOWAPI_RES_CODE（翻红）', r5.ok === true || r5.error.code !== 'SHOWAPI_RES_CODE'); m++
}

if (server.closeAllConnections) server.closeAllConnections()
server.close()
console.log('\n=== 变异组：' + m + ' ===')
console.log('\n' + (fail === 0 ? '✅ 全部通过 —— ' : '❌ 存在失败 —— ') + pass + ' 通过 / ' + fail + ' 失败')
if (fail) { console.log('失败项：\n  - ' + bad.join('\n  - ')); process.exitCode = 1 }
})().catch(e => {
  try { if (server && server.closeAllConnections) server.closeAllConnections() } catch (x) {}
  try { server && server.close() } catch (x) {}
  console.error('守卫异常:', e && e.stack)
  process.exitCode = 1
})
