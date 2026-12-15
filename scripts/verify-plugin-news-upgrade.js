#!/usr/bin/env node
'use strict'
// 守卫：在线新闻 109 四接入点升级 + 一级菜单下的二级菜单（任务 #349-#353 的验收脚本）。
//
// 铁律：真跑 > 正则；async 必 await；剔注释用 TS 扫描器且区间去重；
//       变异锚点逐字唯一且必须真跑到坏行为才翻红；缺凭据不联网、不编造；
//       新闻 / 频道 / 热搜 / 时间范围 / 分页数字全部来自上游真实返回或用户显式输入；
//       上游「不得用于终端展示」合规边界如实标注，不伪造；
//       QQ 指令必须避开 commandDefs 静态「新闻」命令（matchCommand 退化首词会截胡）。
//
// 分层：
//   A 源码契约（官方四接入点 / 不编造时间 / 15 钮 + 二级菜单 / 文档凭据同步 / 旧守卫锚点）
//   B pluginHttp 本机真实 HTTP server 往返（四个路径都真发，不是 mock fetch）
//   C pluginCredentials 双键隔离 / 掩码 / 留空 / clear / 十五者共用同一份 AppKey
//   D news-showapi/index.js 入口四模式真跑（时间范围 / 真分页 / 非法格式 / 0 命中 / 错误码）
//   E 二级菜单真链路（replyCatalog / keyboard / interactionEngine / pluginMessage）
//   G 10 组变异：逐字替换源码，真跑到坏行为才翻红
//
// 跑法：cd E:/Desktop/BOTbuddy && node scripts/verify-plugin-news-upgrade.js
const fs = require('fs')
const path = require('path')
const http = require('http')
const ROOT = path.resolve(__dirname, '..')
const ts = require(path.join(ROOT, 'desktop', 'node_modules', 'typescript'))

const P = {
  entry: 'server/plugins/news-showapi/index.js',
  manifest: 'server/plugins/news-showapi/manifest.json',
  notes: 'server/plugins/news-showapi/data/notes.json',
  readme: 'server/plugins/news-showapi/README.md',
  rootReadme: 'server/plugins/README.md',
  doc: 'docs/插件机制方案.md',
  menu: 'server/src/data/menuCatalog.js',
  commandDefs: 'server/src/data/commandDefs.js',
  reply: 'server/src/replyCatalog.js',
  keyboard: 'server/src/keyboard.js',
  interaction: 'server/src/interactionEngine.js',
  bridge: 'server/src/pluginMessage.js',
  runtime: 'server/src/pluginRuntime.js',
  http: 'server/src/pluginHttp.js',
  creds: 'server/src/pluginCredentials.js',
  hotsearch: 'server/plugins/hotsearch-showapi/index.js'
}
const R = k => fs.readFileSync(path.join(ROOT, P[k]), 'utf8').replace(/\r\n/g, '\n')
const SRC = {}
for (const k of Object.keys(P)) SRC[k] = R(k)

// 剔注释：TS 扫描器收 getLeadingCommentRanges 区间，去重后倒序删除，保留源码原文。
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
  entry: clean(SRC.entry, 'newsShowapi.js'),
  menu: clean(SRC.menu, 'menuCatalog.js'),
  commandDefs: clean(SRC.commandDefs, 'commandDefs.js'),
  reply: clean(SRC.reply, 'replyCatalog.js'),
  keyboard: clean(SRC.keyboard, 'keyboard.js'),
  interaction: clean(SRC.interaction, 'interactionEngine.js'),
  bridge: clean(SRC.bridge, 'pluginMessage.js'),
  creds: clean(SRC.creds, 'pluginCredentials.js')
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
// new Function 真加载模块：相对依赖按真实路径解析，extra 可逐项打桩。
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

const ENTRY = require(path.join(ROOT, P.entry))
const MENU = require(path.join(ROOT, P.menu))
const REPLY = require(path.join(ROOT, P.reply))
const KB = require(path.join(ROOT, P.keyboard))
const HTTP = require(path.join(ROOT, P.http))
const CREDS = require(path.join(ROOT, P.creds))
const BRIDGE = require(path.join(ROOT, P.bridge))
const INTERACTION = require(path.join(ROOT, P.interaction))
const HOTSEARCH = require(path.join(ROOT, P.hotsearch))

const KEY = 'SECRET_APPKEY_XYZ_1234'

// 官方 109 四个接入点返回样例（字段逐字取自官方 OpenAPI 文档 / 返回示例）。
const CHANNELS = { totalNum: 3, ret_code: 0, channelList: [
  { channelId: '5572a108b3cdc86cf39001cd', name: '国内焦点' },
  { channelId: '5572a109b3cdc86cf39001f4', name: '科技最新' },
  { channelId: '5572a108b3cdc86cf39001da', name: '国际焦点' }
] }
const ARTICLE = { channelId: '5572a109b3cdc86cf39001f4', channelName: '科技最新',
  desc: '上游摘要', id: 'abc1', link: 'https://example.com/1',
  pubDate: '2026-11-10 09:00:00', source: '科技日报', title: '国产芯片取得突破' }
const QUERY_BODY = { ret_code: 0, pagebean: { allNum: 37, allPages: 8, currentPage: 2, maxResult: 30, contentlist: [ARTICLE] } }
const TIME_BODY = { ret_code: 0, remark: '', pagebean: { allNum: 12, allPages: 2, currentPage: 1, maxResult: 30, contentlist: [ARTICLE] } }
const HOT = { ret_code: 0, top: [{ link: 'https://example.com/t1', top: '置顶标题一' }],
  hot: [{ desc: '综合摘要', hot_research: '热搜词A', link: 'https://example.com/h1' }] }
function envelope(body, code, err) {
  return { showapi_res_code: code === undefined ? 0 : code,
    showapi_res_error: err === undefined ? '' : err, showapi_res_body: body }
}
function emptyPagebean() { return { ret_code: 0, pagebean: { allNum: 0, allPages: 0, contentlist: [] } } }
function newsResponder(spec) {
  if (spec.path === '/109-34') return { ok: true, data: envelope(CHANNELS), statusCode: 200, bytes: 200, ms: 12 }
  if (spec.path === '/109-36') return { ok: true, data: envelope(TIME_BODY), statusCode: 200, bytes: 200, ms: 12 }
  if (spec.path === '/109-37') return { ok: true, data: envelope(HOT), statusCode: 200, bytes: 200, ms: 12 }
  return { ok: true, data: envelope(QUERY_BODY), statusCode: 200, bytes: 200, ms: 12 }
}
const okResponder = data => () => ({ ok: true, data })
function ctxOf(responder) {
  const calls = []
  return { calls, log: () => {}, requestJson: async spec => { calls.push(spec); return responder(spec) } }
}

// 假库：支持 findOne / insertOne / updateOne / find().toArray()。
function fakeDb() {
  const store = {}
  const match = (row, q) => Object.keys(q || {}).every(k => String(row[k]) === String(q[k]))
  return {
    _store: store,
    collection(n) {
      return {
        findOne: async q => (store[n] || []).find(r => match(r, q)) || null,
        insertOne: async d => { (store[n] = store[n] || []).push({ ...d }); return { insertedId: 'x' } },
        updateOne: async (q, patch) => {
          const row = (store[n] || []).find(r => match(r, q))
          if (row) for (const k of Object.keys(patch.$set || {})) row[k] = patch.$set[k]
          return { modifiedCount: row ? 1 : 0 }
        },
        find: () => ({ toArray: async () => (store[n] || []).slice() })
      }
    }
  }
}
function seedCred(db, key) {
  db._store.plugin_credentials = [{ ownerUserId: 'u_test', botAppId: 'APPID',
    type: 'plugin_credentials', values: { showapiAppKey: key === undefined ? KEY : key } }]
}
function seedState(db, disabled) {
  db._store.bot_config = [{ ownerUserId: 'u_test', botAppId: 'APPID',
    type: 'plugin_runtime_state', disabled: disabled || {} }]
}
function bridgeDb() { const db = fakeDb(); seedState(db); seedCred(db); return db }
function stubHttp(responder) {
  const calls = []
  return { calls, requestJson: async spec => { calls.push(spec); return responder(spec) } }
}
const bridgeOpts = stub => ({ http: stub, credentialFor: async () => KEY })

/* ═══════════ A. 源码契约 ═══════════ */
section('A. 源码契约（官方四接入点 / 不编造时间 / 15 钮 + 二级菜单 / 文档凭据同步 / 旧锚点）')
ok('A0 剔注释自证：注释探针被真删，关键 token 仍在',
  SRC.entry.indexOf('不编造原则') >= 0 && CODE.entry.indexOf('不编造原则') < 0 &&
  CODE.entry.indexOf('async run(input, ctx)') >= 0 && CODE.entry.indexOf('parseTimeSpec') >= 0)

const MF = JSON.parse(SRC.manifest)
const NOTES = JSON.parse(SRC.notes)
ok('A1 manifest 逐字声明官方四接入点 + 四大能力 / 指令 / 示例 / network 白名单',
  MF.id === 'news-showapi' && MF.output.schema === 'news/v1' && MF.input.param === 'query' &&
  ['/109-34', '/109-35', '/109-36', '/109-37'].every(p =>
    MF.config.apiPaths.indexOf(p) >= 0 && MF.network.allowPaths.indexOf(p) >= 0) &&
  MF.network.credential === 'showapiAppKey' && MF.network.allowHosts.length === 1 &&
  MF.network.host === 'route.showapi.com' && MF.network.timeoutMs === 6500 &&
  MF.network.maxBytes === 524288 &&
  ['channel-query', 'keyword-search', 'publish-time-search', 'hot-search', 'pagination']
    .every(c => MF.capabilities.indexOf(c) >= 0) &&
  MF.commands.map(c => c.name).join('|') === '新闻|新闻频道|新闻时间|新闻榜' &&
  MF.input.examples.some(x => x.indexOf('新闻时间') >= 0) &&
  MF.input.examples.some(x => x.indexOf('第2页') >= 0) &&
  MF.output.fields.indexOf('timeRange') >= 0 &&
  MF.qq.enabled === true && MF.qq.claim === true && MF.qq.description.indexOf('二级菜单') >= 0)

ok('A2 notes.json 逐字保存官方口径、四接入点契约、channelName 差异与不编造声明',
  NOTES.official.indexOf('新闻频道查询、关键词检索、发布时间检索和热搜榜单四大核心能力') >= 0 &&
  NOTES.official.indexOf('不得用于终端展示') >= 0 &&
  ['109-34', '109-35', '109-36', '109-37'].every(k => NOTES.endpoints[k] &&
    NOTES.endpoints[k].url.indexOf('/' + k) >= 0) &&
  NOTES.endpoints['109-36'].params.beginTime.indexOf('yyyy-MM-dd HH:mm:ss') >= 0 &&
  NOTES.endpoints['109-36'].params.channelName.indexOf('必须精确匹配') >= 0 &&
  NOTES.endpoints['109-35'].params.channelName.indexOf('可模糊匹配') >= 0 &&
  NOTES.endpoints['109-37'].body.indexOf('hot_research') >= 0 &&
  NOTES.auth.indexOf('无 secret / 无签名') >= 0 &&
  NOTES.localFallback.indexOf('不编造新闻或时间范围') >= 0 &&
  NOTES.noFabrication.time.indexOf('不推算用户未给出的时间') >= 0 &&
  NOTES.note.indexOf('不内置任何新闻数据') >= 0)

ok('A3 入口真分派：四个路径常量 + 时间解析 / 时间范围 / 分页 / 四个 build + reply 函数',
  ["const PATH_CHANNELS = '/109-34'", "const PATH_QUERY = '/109-35'",
    "const PATH_TIME = '/109-36'", "const PATH_HOT = '/109-37'"]
    .every(t => CODE.entry.indexOf(t) >= 0) &&
  ['function isTimeIntent(', 'function normTime(', 'function parseTimeSpec(', 'function pageOf(',
    'function timeRangeNote(', 'function buildTime(', 'function replyTime(', 'function buildChannels(',
    'function buildQuery(', 'function buildHot('].every(t => CODE.entry.indexOf(t) >= 0) &&
  CODE.entry.indexOf('path = PATH_TIME') >= 0 &&
  CODE.entry.indexOf('form.beginTime') >= 0 && CODE.entry.indexOf('form.endTime') >= 0 &&
  CODE.entry.indexOf('page: String(page)') >= 0 &&
  CODE.entry.indexOf('mode === \'time\'') >= 0 &&
  CODE.entry.indexOf('credential: CREDENTIAL') >= 0)

ok('A4 不编造：无内置新闻 / 频道词表、无公网图源、时间只做格式补全、109-36 不拼模糊频道名',
  CODE.entry.indexOf('国内焦点') < 0 && CODE.entry.indexOf('科技最新') < 0 &&
  CODE.entry.indexOf('国产芯片') < 0 &&
  !/https?:\/\//.test(CODE.entry) &&
  CODE.entry.indexOf("if (/^\\d{4}-\\d{2}-\\d{2}$/.test(s)) return s + (endOfDay ? ' 23:59:59' : ' 00:00:00')") >= 0 &&
  CODE.entry.indexOf("if (!s) return ''") >= 0 &&
  CODE.entry.indexOf('未指定时间范围：上游按默认') >= 0 &&
  CODE.entry.indexOf('本插件不编造时间') >= 0 &&
  // 「必须精确匹配」写在该行上方的注释里，剔注释后不进 CODE.entry；改判源码原文 + 官方契约数据文件。
  SRC.entry.indexOf('必须精确匹配') >= 0 &&
  NOTES.endpoints['109-36'].params.channelName.indexOf('必须精确匹配') >= 0 &&
  CODE.entry.indexOf('NEWS_TIME_INVALID') >= 0 &&
  CODE.entry.indexOf('NEWS_TIME_NOT_FOUND') >= 0 &&
  CODE.entry.indexOf('最近 15 天') >= 0)

const mainKb = MENU.mainMenuKeyboard()
const flatMain = JSON.stringify(mainKb)
ok('A5 一级菜单仍是 15 钮 / 5×3，新闻按钮进入二级菜单且不再发固定示例新闻',
  MENU.MAIN_MENU_L1.length === 15 && mainKb.length === 5 &&
  mainKb.every(row => row.length === 3) &&
  mainKb[2][1].data === '新闻头条' &&
  flatMain.indexOf('今日科技新闻') < 0 &&
  MENU.MAIN_MENU_L1.find(c => c.title === '新闻头条').desc.indexOf('二级菜单') >= 0 &&
  ['新闻头条', '新闻频道', '新闻时间', '新闻榜'].every(s => MENU.KNOWN_CMD_SLOTS.indexOf(s) >= 0))

const cat = MENU.MENU_CATEGORIES.find(c => c.cmd === '新闻头条')
const catKb = cat && cat.keyboard
const flatCat = JSON.stringify(catKb || [])
ok('A6 新闻二级菜单：4 行 11 钮（3+3+3+1）/ 两个 enter:false 前缀 / 四大能力入口 / 官方口径',
  !!cat && catKb.length === 4 && catKb.reduce((n, r) => n + r.length, 0) === 11 &&
  catKb[0][0].data === '查新闻 ' && catKb[0][0].enter === false &&
  catKb[0][1].data === '新闻频道' && catKb[0][1].enter !== false &&
  catKb[0][2].data === '新闻时间 ' && catKb[0][2].enter === false &&
  catKb[1][0].data === '新闻榜' && catKb[3][1].data === '帮助' &&
  cat.md.indexOf('四大核心能力') >= 0 &&
  cat.md.indexOf('新闻频道查询') >= 0 && cat.md.indexOf('关键词检索') >= 0 &&
  cat.md.indexOf('发布时间检索') >= 0 && cat.md.indexOf('热搜榜单') >= 0 &&
  cat.md.indexOf('109-34') >= 0 && cat.md.indexOf('109-35') >= 0 &&
  cat.md.indexOf('109-36') >= 0 && cat.md.indexOf('109-37') >= 0 &&
  cat.md.indexOf('不再是固定一条示例新闻') >= 0 &&
  flatCat.indexOf('今日科技新闻') < 0 &&
  // 按钮标签可以叫「热搜榜单」，但 data 不能含热搜词，否则会被 hotsearch-showapi 抢认领。
  catKb.flat().every(b => String(b.data).indexOf('热搜') < 0))

const STATIC_TRAPS = ['新闻', '热搜', '热点', 'news']
const allBtnData = (catKb || []).flat().map(b => b.data)
ok('A7 静态层避让：commandDefs 确有「新闻」命令，二级菜单所有 data 首词都不落在截胡词上',
  CODE.commandDefs.indexOf('n: "新闻"') >= 0 &&
  allBtnData.every(d => STATIC_TRAPS.indexOf(String(d).trim().split(/\s+/)[0]) < 0) &&
  flatCat.indexOf("'新闻 '") < 0 &&
  /function matchCommand\(/.test(CODE.reply) &&
  CODE.reply.indexOf('const head = norm.split(/\\s+/)[0]') >= 0)

ok('A8 enter:false 全链路支持：replyCatalog / keyboard / interactionEngine 三处都有硬约束',
  CODE.reply.indexOf('enter: b.enter !== false') >= 0 &&
  CODE.keyboard.indexOf('enter: b ? b.enter !== false : true') >= 0 &&
  CODE.interaction.indexOf('hit.enter === false') >= 0 &&
  CODE.interaction.indexOf('已为你填好指令前缀，请补上参数后发送：') >= 0 &&
  CODE.bridge.indexOf('MAX_REPLY_CHARS = 1800') >= 0)

ok('A9 根 README / 插件 README / 方案第 15 章 / 凭据说明四处同步四接入点与二级菜单，十五者口径未丢',
  SRC.rootReadme.indexOf('109-36') >= 0 && SRC.rootReadme.indexOf('四大核心能力') >= 0 &&
  SRC.rootReadme.indexOf('新闻 109-34 / 109-35 / 109-36 / 109-37') >= 0 &&
  SRC.rootReadme.indexOf('一级菜单 → 二级菜单') >= 0 &&
  SRC.rootReadme.indexOf('十五者') >= 0 && SRC.rootReadme.indexOf('共用同一份') >= 0 &&
  SRC.rootReadme.indexOf('第三方 API Keys') >= 0 &&
  SRC.rootReadme.indexOf('必须精确匹配') >= 0 &&
  SRC.readme.indexOf('一级菜单 → 二级菜单') >= 0 &&
  SRC.readme.indexOf('109-36') >= 0 && SRC.readme.indexOf('appKey err') >= 0 &&
  SRC.readme.indexOf('应用 id') >= 0 && SRC.readme.indexOf('不得用于终端展示') >= 0 &&
  SRC.doc.indexOf('## 15.') >= 0 && SRC.doc.indexOf('四个接入点') >= 0 &&
  SRC.doc.indexOf('news-showapi') >= 0 && SRC.doc.indexOf('不得用于终端展示') >= 0 &&
  CODE.creds.indexOf('109 四接入点') >= 0 && CODE.creds.indexOf('109-36') >= 0 &&
  SRC.creds.indexOf('十五者注册后默认可调用') >= 0 &&
  SRC.creds.indexOf('news-showapi（新闻') >= 0 &&
  SRC.creds.indexOf('recipe-showapi（菜谱大全 1164-1 / 1164-2 / 1164-4）') >= 0)

ok('A10 旧新闻守卫的逐字锚点全部保留（升级不破坏既有契约）',
  CODE.entry.indexOf('claim: isNewsIntent,') >= 0 &&
  CODE.entry.indexOf('if (Number(env.showapi_res_code) !== 0) {') >= 0 &&
  CODE.entry.indexOf("data: { decline: !explicit, available: [] }") >= 0 &&
  CODE.entry.indexOf("if (!list.length) return declineErr('NEWS_NOT_FOUND', 'ShowAPI 未检索到「' + String(keyword || '') + '」相关新闻（上游返回 0 条）', explicit)") >= 0 &&
  CODE.entry.indexOf("const COMPLIANCE = '上游声明") >= 0 &&
  CODE.entry.indexOf('compliance: COMPLIANCE') >= 0 &&
  ['pagebean', 'channelList', 'contentlist', 'top', 'hot_research'].every(k => CODE.entry.indexOf(k) >= 0) &&
  NOTES.note.indexOf('不内置任何新闻数据') >= 0 &&
  SRC.readme.indexOf('109-34') >= 0 && SRC.rootReadme.indexOf('news-showapi') >= 0)

/* ═══════════ 主流程 ═══════════ */
let server
;(async () => {
  /* ── B. 本机真实 HTTP 往返 ── */
  section('B. pluginHttp 本机真实 HTTP 往返（四个接入点都真发）')
  const seen = []
  const port = await new Promise(resolve => {
    server = http.createServer((req, res) => {
      let body = ''
      req.on('data', c => { body += c })
      req.on('end', () => {
        seen.push({ url: req.url, method: req.method, body })
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify(envelope(QUERY_BODY)))
      })
    })
    server.listen(0, '127.0.0.1', () => resolve(server.address().port))
  })
  const baseHttp = (p, form) => ({
    host: '127.0.0.1', allowHosts: ['127.0.0.1'],
    allowPaths: ['/109-34', '/109-35', '/109-36', '/109-37'],
    path: p, method: 'POST', appKey: KEY, timeoutMs: 2500, maxBytes: 65536,
    scheme: 'http', port, form: form || {}
  })

  const b1 = await HTTP.requestJson(baseHttp('/109-35', { title: '科技', maxResult: '30', page: '2' }))
  const r1 = seen[seen.length - 1]
  ok('B1 /109-35 真往返：appKey 进 query，title / maxResult / page 真进表单',
    b1.ok && b1.data.showapi_res_body.pagebean.contentlist[0].title === '国产芯片取得突破' &&
    r1.method === 'POST' && /appKey=/.test(r1.url) &&
    /title=/.test(r1.body) && /maxResult=30/.test(r1.body) && /page=2/.test(r1.body) &&
    seen.length === 1, { url: r1.url, body: r1.body })

  const b2 = await HTTP.requestJson(baseHttp('/109-36',
    { title: '科技', beginTime: '2026-11-01 00:00:00', endTime: '2026-11-10 23:59:59', page: '2' }))
  const r2 = seen[seen.length - 1]
  ok('B2 /109-36 真往返：beginTime / endTime / title / page 真进表单，appKey 进 query',
    b2.ok && r2.url.indexOf('/109-36') >= 0 && /appKey=/.test(r2.url) &&
    /beginTime=/.test(r2.body) && /endTime=/.test(r2.body) &&
    /title=/.test(r2.body) && /page=2/.test(r2.body) && seen.length === 2,
    { url: r2.url, body: r2.body })

  const b3 = await HTTP.requestJson(baseHttp('/109-34', {}))
  const r3 = seen[seen.length - 1]
  ok('B3 /109-34 真往返：无业务参数、路径与白名单一致',
    b3.ok && r3.url.indexOf('/109-34') >= 0 && /appKey=/.test(r3.url) &&
    !/title=/.test(r3.body) && seen.length === 3)

  const b4 = await HTTP.requestJson(baseHttp('/109-37', {}))
  const r4 = seen[seen.length - 1]
  ok('B4 /109-37 真往返：无业务参数、appKey 进 query',
    b4.ok && r4.url.indexOf('/109-37') >= 0 && /appKey=/.test(r4.url) && seen.length === 4)

  const before5 = seen.length
  const b5 = await HTTP.requestJson(baseHttp('/109-99', {}))
  ok('B5 未声明路径 /109-99 被拒，服务端零新增请求',
    !b5.ok && b5.error.code === 'HTTP_PATH_FORBIDDEN' && seen.length === before5)

  ok('B6 明文 AppKey 只出现在真请求的 query，失败响应不带密钥',
    /appKey=SECRET_APPKEY_XYZ_1234/.test(r1.url) &&
    JSON.stringify(b5).indexOf(KEY) < 0 && JSON.stringify(b1.error || {}).indexOf(KEY) < 0)

  /* ── C. 凭据：十五者共用同一份 AppKey ── */
  section('C. pluginCredentials 双键隔离 / 掩码 / 留空 / clear / 四接入点标注')
  ok('C1 仍然只有一个凭据字段，hint 与 consumer 都写明 109 四接入点，十五者口径保留',
    CREDS.CREDENTIALS.length === 1 && CREDS.CREDENTIALS[0].key === 'showapiAppKey' &&
    CREDS.CREDENTIALS[0].hint.indexOf('109 四接入点') >= 0 &&
    CREDS.CREDENTIALS[0].hint.indexOf('109-36 发布时间') >= 0 &&
    CREDS.CREDENTIALS[0].consumer.indexOf('109-34 / 109-35 / 109-36 / 109-37') >= 0 &&
    SRC.creds.indexOf('十五者注册后默认可调用') >= 0)

  const cDb = fakeDb()
  const uA = { uid: 'u_a', botAppId: 'APP_A' }
  const uB = { uid: 'u_b', botAppId: 'APP_B' }
  const c1 = await CREDS.save(cDb, uA, { values: { showapiAppKey: KEY } })
  const c2 = CREDS.publicView(await CREDS.read(cDb, uA), uA)
  ok('C2 保存后只回掩码，明文不出现在对外视图',
    c1.persisted === true && c2.configured === true &&
    c2.fields[0].mask === CREDS.maskKey(KEY) && JSON.stringify(c2).indexOf(KEY) < 0)

  ok('C3 双键隔离：另一个账号 / 机器人读不到别人的 AppKey',
    (await CREDS.valueFor(cDb, uB, 'showapiAppKey')) === '')

  const c4 = await CREDS.save(cDb, uA, { values: { showapiAppKey: '' } })
  const c5 = await CREDS.save(cDb, uA, { clear: ['showapiAppKey'] })
  ok('C4 留空不修改 / 显式 clear 才清空',
    c4.changed.length === 0 && c5.cleared.indexOf('showapiAppKey') >= 0 &&
    (await CREDS.valueFor(cDb, uA, 'showapiAppKey')) === '')

  /* ── D. 入口四模式真跑 ── */
  section('D. news-showapi 入口四模式真跑（时间范围 / 真分页 / 非法格式 / 0 命中 / 错误码）')
  ok('D1 parseIntent 四分派 + pageOf 真翻页 + normTime 只做格式补全',
    ENTRY.parseIntent('新闻频道').mode === 'channels' &&
    ENTRY.parseIntent('新闻榜').mode === 'hot' &&
    ENTRY.parseIntent('科技新闻').mode === 'query' &&
    ENTRY.parseIntent('新闻时间 2026-11-01 科技').mode === 'time' &&
    ENTRY.parseIntent('按时间查新闻').mode === 'time' &&
    ENTRY.parseIntent('新闻', 'time').mode === 'time' &&
    ENTRY.pageOf({}, '查新闻 科技 第3页') === 3 &&
    ENTRY.pageOf({}, '新闻时间 科技 page=2') === 2 &&
    ENTRY.pageOf({ page: 4 }, '') === 4 &&
    ENTRY.pageOf({}, '查新闻 科技 第9999页') === 1 &&
    ENTRY.normTime('2026-11-01', false) === '2026-11-01 00:00:00' &&
    ENTRY.normTime('2026-11-01', true) === '2026-11-01 23:59:59' &&
    ENTRY.normTime('', false) === '' && ENTRY.normTime('2026/11/01', false) === '')

  const d2ctx = ctxOf(newsResponder)
  const d2 = await ENTRY.run('新闻频道', d2ctx)
  ok('D2 ① 频道查询 → /109-34 无参数，news/v1 mode=channels，逐字映射 channelList',
    d2.ok && d2.data.schema === 'news/v1' && d2.data.mode === 'channels' &&
    d2ctx.calls.length === 1 && d2ctx.calls[0].path === '/109-34' &&
    d2ctx.calls[0].credential === 'showapiAppKey' &&
    Object.keys(d2ctx.calls[0].form).length === 0 &&
    d2.data.items[0].title === '国内焦点' && d2.data.total === 3 &&
    d2.data.compliance.indexOf('不得用于终端展示') >= 0)

  const d3ctx = ctxOf(newsResponder)
  const d3 = await ENTRY.run('查新闻 科技 第2页', d3ctx)
  ok('D3 ② 关键词检索 → /109-35 真带 title 与 page=2，逐字映射 contentlist',
    d3.ok && d3.data.mode === 'query' && d3.data.total === 37 &&
    d3ctx.calls.length === 1 && d3ctx.calls[0].path === '/109-35' &&
    d3ctx.calls[0].form.title === '科技' && d3ctx.calls[0].form.page === '2' &&
    d3.data.items[0].title === '国产芯片取得突破' &&
    d3.data.items[0].link === 'https://example.com/1' &&
    d3.data.replyText.indexOf('国产芯片取得突破') >= 0)

  const d4ctx = ctxOf(newsResponder)
  const d4 = await ENTRY.run('新闻榜', d4ctx)
  ok('D3b ④ 热搜榜单 → /109-37 无参数，top + hot 逐字映射',
    d4.ok && d4.data.mode === 'hot' && d4ctx.calls[0].path === '/109-37' &&
    Object.keys(d4ctx.calls[0].form).length === 0 &&
    d4.data.items.some(i => i.type === 'hot-top' && i.title === '置顶标题一') &&
    d4.data.items.some(i => i.type === 'hot' && i.title === '热搜词A'))

  const d5ctx = ctxOf(newsResponder)
  const d5 = await ENTRY.run('新闻时间 2026-11-01 2026-11-10 科技', d5ctx)
  ok('D4 ③ 发布时间检索（双日期）→ /109-36 真带 beginTime / endTime / title，返回 timeRange + pagination',
    d5.ok && d5.data.schema === 'news/v1' && d5.data.mode === 'time' &&
    d5ctx.calls.length === 1 && d5ctx.calls[0].path === '/109-36' &&
    d5ctx.calls[0].credential === 'showapiAppKey' &&
    d5ctx.calls[0].form.beginTime === '2026-11-01 00:00:00' &&
    d5ctx.calls[0].form.endTime === '2026-11-10 23:59:59' &&
    d5ctx.calls[0].form.title === '科技' &&
    d5.data.timeRange.beginTime === '2026-11-01 00:00:00' &&
    d5.data.timeRange.note.indexOf('本次请求时间范围') >= 0 &&
    d5.data.pagination.page === 1 && d5.data.pagination.allPages === 2 &&
    d5.data.pagination.allNum === 12 &&
    d5.data.sources[0].path.indexOf('/109-36') >= 0 &&
    d5.data.replyText.indexOf('109-36') >= 0 &&
    d5.data.replyText.indexOf('最近 15 天') >= 0 &&
    d5.data.replyText.length < 1800,
    { ok: d5.ok, form: d5ctx.calls[0] && d5ctx.calls[0].form, len: d5.data && d5.data.replyText && d5.data.replyText.length })

  const d6ctx = ctxOf(newsResponder)
  const d6 = await ENTRY.run('新闻时间 2026-11-01 科技', d6ctx)
  ok('D5 单日期 → 当天 00:00:00 ~ 23:59:59，时间范围逐字可核',
    d6.ok && d6ctx.calls[0].path === '/109-36' &&
    d6ctx.calls[0].form.beginTime === '2026-11-01 00:00:00' &&
    d6ctx.calls[0].form.endTime === '2026-11-01 23:59:59')

  const d7ctx = ctxOf(newsResponder)
  const d7 = await ENTRY.run('新闻时间 科技', d7ctx)
  ok('D6 不指定日期 → 一个时间参数都不传（不编造时间），note 与回复头行如实标注上游默认',
    d7.ok && d7ctx.calls[0].path === '/109-36' &&
    d7ctx.calls[0].form.beginTime === undefined && d7ctx.calls[0].form.endTime === undefined &&
    d7ctx.calls[0].form.title === '科技' &&
    d7.data.timeRange.beginTime === '' && d7.data.timeRange.endTime === '' &&
    d7.data.timeRange.note.indexOf('未指定时间范围') >= 0 &&
    d7.data.replyText.indexOf('上游按默认') >= 0)

  const d8ctx = ctxOf(newsResponder)
  const d8 = await ENTRY.run('新闻时间 科技 第2页', d8ctx)
  ok('D7 时间模式真分页：第 2 页指令真发 page=2，pagination 来自上游',
    d8.ok && d8ctx.calls[0].form.page === '2' && d8.data.pagination.page === 2 &&
    d8.data.pagination.allPages === 2 && d8.data.pagination.allNum === 12)

  const d9ctx = ctxOf(newsResponder)
  const d9 = await ENTRY.run('新闻时间 2026/11/01', d9ctx)
  ok('D8 无法识别的日期格式 → NEWS_TIME_INVALID，零外部请求，显式意图 decline=false',
    !d9.ok && d9.error.code === 'NEWS_TIME_INVALID' &&
    d9ctx.calls.length === 0 && d9.data.decline === false)

  const d10 = await ENTRY.run('新闻时间 科技', ctxOf(okResponder(envelope(emptyPagebean()))))
  ok('D9 该时间段 0 命中 → NEWS_TIME_NOT_FOUND，如实回原因不包装成成功',
    !d10.ok && d10.error.code === 'NEWS_TIME_NOT_FOUND' && d10.data.decline === false)

  const d11ctx = ctxOf(newsResponder)
  const d11 = await ENTRY.run({ mode: 'time', beginTime: '2026-11-01 08:00:00',
    endTime: '2026-11-02 08:00:00', title: '科技', channelId: 'c1',
    channelName: '科技最新', page: 2 }, d11ctx)
  ok('D10 对象入参：完整时间戳逐字透传，channelName 只在显式给出时才带，page 真生效',
    d11.ok && d11ctx.calls[0].path === '/109-36' &&
    d11ctx.calls[0].form.beginTime === '2026-11-01 08:00:00' &&
    d11ctx.calls[0].form.endTime === '2026-11-02 08:00:00' &&
    d11ctx.calls[0].form.channelId === 'c1' &&
    d11ctx.calls[0].form.channelName === '科技最新' &&
    d11ctx.calls[0].form.page === '2' &&
    d7ctx.calls[0].form.channelName === undefined)

  const d12 = await ENTRY.run('新闻时间 科技',
    ctxOf(okResponder({ showapi_res_code: -1004, showapi_res_error: 'appKey err', showapi_res_body: {} })))
  const d13 = await ENTRY.run('新闻时间 科技',
    ctxOf(okResponder(envelope({ ret_code: 1, remark: '上游维护中' }))))
  const d14 = await ENTRY.run('查新闻 科技', { log: () => {} })
  const d15 = await ENTRY.run('查新闻 科技',
    ctxOf(() => ({ ok: false, error: { code: 'SHOWAPI_CREDENTIAL_MISSING', message: '尚未配置在线数据源凭据' } })))
  ok('D11 系统 / 业务错误逐字回；缺 HTTP 通道与缺凭据都 fail-closed，不编造',
    !d12.ok && d12.error.code === 'SHOWAPI_RES_CODE' && /appKey err/.test(d12.error.message) &&
    d12.data.decline === false &&
    !d13.ok && d13.error.code === 'SHOWAPI_BUSINESS' && /上游维护中/.test(d13.error.message) &&
    !d14.ok && d14.error.code === 'HTTP_NOT_AVAILABLE' &&
    !d15.ok && d15.error.code === 'SHOWAPI_CREDENTIAL_MISSING' && d15.data.decline === false)

  ok('D12 claim 认领二级菜单全部指令，闲聊 / 命令一律不认领，旧「热搜」契约保留',
    ['查新闻 科技', '科技新闻', '新闻频道', '新闻时间 2026-11-01 科技', '新闻榜', '新闻头条']
      .every(t => ENTRY.claim(t) === true) &&
    ENTRY.claim('热搜') === true &&
    ['你好', '帮我写代码', '今天吃什么', '红烧肉', ''].every(t => ENTRY.claim(t) === false))

  /* ── E. 二级菜单真链路 + QQ 桥接 ── */
  section('E. 二级菜单真链路（replyCatalog / keyboard / interactionEngine / pluginMessage）')
  const eDb0 = fakeDb()
  const e1 = await REPLY.resolve('新闻头条', eDb0, { botAppId: 'APPID' })
  ok('E1 一级按钮「新闻头条」真解析成 menu_category 二级菜单，不是一条固定新闻回复',
    !!e1 && e1._source === 'menu_category' && e1.matched === '新闻头条' &&
    e1.content.indexOf('四大核心能力') >= 0 &&
    Array.isArray(e1.keyboard) && e1.keyboard.length === 4)

  const e2 = await Promise.all(
    ['查新闻 科技', '科技新闻', '新闻频道', '新闻时间 2026-11-01 科技', '新闻榜', '查新闻 科技 第2页']
      .map(t => REPLY.resolve(t, eDb0, { botAppId: 'APPID' })))
  ok('E2 六条带参数新闻指令不被静态层截胡，全部返回 null 落到插件链',
    e2.every(r => r === null), e2.map(r => r && (r._source + ':' + r.matched)))

  const official = REPLY.toOfficialKeyboard(catKb)
  const btn = official.content.rows[0].buttons
  ok('E3 简写键盘转 QQ 官方键盘：4 行 10 钮，两个前缀按钮 enter=false，频道按钮 enter=true',
    official.content.rows.length === 4 &&
    // 2026-11-11：各二级菜单末行新增「📖 使用说明」入口，按钮总数 +1
    official.content.rows.reduce((n, r) => n + r.buttons.length, 0) === 11 &&
    btn[0].action.enter === false && btn[0].action.data === '查新闻 ' &&
    btn[1].action.enter === true && btn[1].action.data === '新闻频道' &&
    btn[2].action.enter === false && btn[2].action.data === '新闻时间 ')

  const hitFalse = KB.buttonDataOf({ button_data: '查新闻 ', enter: false, button_id: 'kb_1_1' })
  const hitTrue = KB.buttonDataOf({ button_data: '新闻频道', button_id: 'kb_1_2' })
  ok('E4 buttonDataOf 真解析 enter:false / true，前缀与频道指令逐字保留',
    hitFalse && hitFalse.data === '查新闻 ' && hitFalse.enter === false &&
    hitTrue && hitTrue.data === '新闻频道' && hitTrue.enter === true)

  const iDb = fakeDb()
  const i1 = await INTERACTION.handleInteraction({
    db: iDb, cred: { botAppId: 'APPID' },
    event: { button_data: '查新闻 ', enter: false, button_id: 'kb_1_1' },
    ctx: { ownerUserId: 'u_test' }
  })
  const iLog = (iDb._store.interaction_logs || [])[0]
  ok('E5 点「输入关键词」只给前缀提示、不执行命令、不带键盘，且点击真落库标 enter_false',
    i1.handled === true && i1.msgType === 0 && i1.keyboard === null &&
    i1.content.indexOf('已为你填好指令前缀，请补上参数后发送：查新闻 ') >= 0 &&
    !!iLog && iLog.replySource === 'enter_false' && iLog.botAppId === 'APPID')

  const eCtx = { botAppId: 'APPID', ownerUserId: 'u_test', isC2C: true, openid: 'OPENID' }
  const e6stub = stubHttp(newsResponder)
  const e6 = await BRIDGE.resolve(bridgeDb(), '查新闻 科技 第2页', eCtx, bridgeOpts(e6stub))
  ok('E6 QQ 里输入任意关键词 + 翻页 → news-showapi 真接管，/109-35 收到真实第 2 页表单',
    e6.claimed === true && e6.source === 'plugin:news-showapi' &&
    e6stub.calls.length === 1 && e6stub.calls[0].path === '/109-35' &&
    e6stub.calls[0].form.title === '科技' && e6stub.calls[0].form.page === '2' &&
    e6stub.calls[0].appKey === KEY &&
    e6.content.indexOf('国产芯片取得突破') >= 0 && e6.content.length <= 1830,
    { source: e6.source, reason: e6.reason, calls: e6stub.calls.length })

  const e7stub = stubHttp(newsResponder)
  const e7 = await BRIDGE.resolve(bridgeDb(), '新闻频道', eCtx, bridgeOpts(e7stub))
  ok('E7 QQ 里点「新闻频道」→ /109-34 真返回上游频道列表，不内置频道词',
    e7.claimed === true && e7.source === 'plugin:news-showapi' &&
    e7stub.calls.length === 1 && e7stub.calls[0].path === '/109-34' &&
    e7.content.indexOf('国内焦点') >= 0 && e7.content.length <= 1830,
    { source: e7.source, calls: e7stub.calls.map(c => c.path) })

  const e8stub = stubHttp(newsResponder)
  const e8 = await BRIDGE.resolve(bridgeDb(), '新闻时间 2026-11-01 科技', eCtx, bridgeOpts(e8stub))
  ok('E8 QQ 里按时间检索 → /109-36 真收到 beginTime / endTime，Markdown 回复含真实新闻',
    e8.claimed === true && e8.source === 'plugin:news-showapi' &&
    e8stub.calls.length === 1 && e8stub.calls[0].path === '/109-36' &&
    e8stub.calls[0].form.beginTime === '2026-11-01 00:00:00' &&
    e8stub.calls[0].form.endTime === '2026-11-01 23:59:59' &&
    e8.content.indexOf('国产芯片取得突破') >= 0 && e8.content.length <= 1830,
    { source: e8.source, calls: e8stub.calls.map(c => c.path) })

  const e9stub = stubHttp(newsResponder)
  const e9 = await BRIDGE.resolve(bridgeDb(), '新闻榜', eCtx, bridgeOpts(e9stub))
  ok('E9 QQ 里点「热搜榜单」→ /109-37 真返回置顶与热搜词，且 hotsearch-showapi 不抢认领',
    HOTSEARCH.claim('新闻榜') === false &&
    e9.claimed === true && e9.source === 'plugin:news-showapi' &&
    e9stub.calls.length === 1 && e9stub.calls[0].path === '/109-37' &&
    e9.content.indexOf('置顶标题一') >= 0,
    { source: e9.source, calls: e9stub.calls.map(c => c.path) })

  const e10stub = stubHttp(newsResponder)
  const e10 = await BRIDGE.resolve(bridgeDb(), '查新闻 科技', eCtx,
    { http: e10stub, credentialFor: async () => '' })
  ok('E10 缺 AppKey：零外部请求，显式指令如实回凭据缺失原因（不静默、不编造）',
    e10stub.calls.length === 0 && e10.claimed === true &&
    e10.content.indexOf('尚未配置在线数据源凭据') >= 0,
    { calls: e10stub.calls.length, content: (e10.content || '').slice(0, 120) })

  const e11stub = stubHttp(newsResponder)
  const e11db = bridgeDb()
  seedState(e11db, { 'news-showapi': true })
  const e11 = await BRIDGE.resolve(e11db, '查新闻 科技', eCtx, bridgeOpts(e11stub))
  ok('E11 停用 news-showapi 后二级菜单指令不再接管，零外部请求',
    e11.claimed === false && e11stub.calls.length === 0)

  /* ── G. 变异翻红 ── */
  section('G. 变异翻红（逐字替换源码后真跑到坏行为）')
  // M1 一级按钮回到固定示例新闻
  {
    const v = loadModule(replaceOnce(SRC.menu,
      "{ label: '📰 新闻头条', data: '新闻头条' }",
      "{ label: '📰 新闻头条', data: '今日科技新闻' }", 'M1 固定示例新闻'),
      path.join(ROOT, P.menu), {})
    ok('M1 一级按钮改回发「今日科技新闻」→ 主菜单键盘真出现固定示例（翻红）',
      JSON.stringify(v.mainMenuKeyboard()).indexOf('今日科技新闻') >= 0); m++
  }
  // M2 二级菜单丢掉 enter:false
  {
    const v = loadModule(replaceOnce(SRC.menu,
      "data: '查新闻 ', enter: false", "data: '查新闻 ', enter: true", 'M2 丢掉 enter:false'),
      path.join(ROOT, P.menu), {})
    const k = v.MENU_CATEGORIES.find(c => c.cmd === '新闻头条').keyboard
    const o = REPLY.toOfficialKeyboard(k)
    ok('M2 输入关键词按钮变成自动发送 → QQ 官方键盘 enter 真变 true（翻红）',
      o.content.rows[0].buttons[0].action.enter === true); m++
  }
  // M3 时间分派被毁
  {
    const v = loadModule(replaceOnce(SRC.entry,
      "  return /^新闻时间/.test(t) || (TIME_HINT.test(t) && /(新闻|资讯|头条)/.test(t))",
      '  return false', 'M3 时间分派'), path.join(ROOT, P.entry), {})
    const c = ctxOf(newsResponder)
    const r = await v.run('新闻时间 2026-11-01 科技', c)
    ok('M3 时间指令不再进 /109-36（翻红）',
      !(c.calls.length === 1 && c.calls[0].path === '/109-36') &&
      !(r.ok && r.data.mode === 'time'), { calls: c.calls.map(x => x.path), ok: r.ok }); m++
  }
  // M4 编造时间：空输入返回硬编码日期
  {
    const v = loadModule(replaceOnce(SRC.entry,
      "function normTime(v, endOfDay) {\n  const s = String(v || '').trim()\n  if (!s) return ''",
      "function normTime(v, endOfDay) {\n  const s = String(v || '').trim()\n  if (!s) return '2026-01-01 00:00:00'",
      'M4 编造时间'), path.join(ROOT, P.entry), {})
    const c = ctxOf(newsResponder)
    await v.run('新闻时间 科技', c)
    ok('M4 用户没给日期却凭空发出 beginTime=2026-01-01（翻红）',
      c.calls.length === 1 && c.calls[0].form.beginTime === '2026-01-01 00:00:00',
      { form: c.calls[0] && c.calls[0].form }); m++
  }
  // M5 时间模式走错接口
  {
    const v = loadModule(replaceOnce(SRC.entry,
      '      path = PATH_TIME\n      form = { maxResult: String(PAGE_SIZE), page: String(page) }',
      '      path = PATH_QUERY\n      form = { maxResult: String(PAGE_SIZE), page: String(page) }',
      'M5 走错接口'), path.join(ROOT, P.entry), {})
    const c = ctxOf(newsResponder)
    await v.run('新闻时间 科技', c)
    ok('M5 时间检索请求真的打到 /109-35（翻红）',
      c.calls.length === 1 && c.calls[0].path === '/109-35'); m++
  }
  // M6 该时间段 0 命中被包装成成功
  {
    const v = loadModule(replaceOnce(SRC.entry,
      "  if (!list.length) return declineErr('NEWS_TIME_NOT_FOUND', 'ShowAPI 未检索到该时间段的任何新闻（上游返回 0 条）', explicit)",
      "  if (!list.length) return { ok: true, data: { schema: SCHEMA, mode: 'time', items: [{ type: 'article', title: '编造的新闻' }], replyText: '编造' } }",
      'M6 0 命中编造'), path.join(ROOT, P.entry), {})
    const r = await v.run('新闻时间 科技', ctxOf(okResponder(envelope(emptyPagebean()))))
    ok('M6 0 命中被包装成成功并编出一条新闻（翻红）',
      r.ok === true && r.data.items[0].title === '编造的新闻'); m++
  }
  // M7 合规标注被删（时间模式也必须带）
  {
    const v = loadModule(replaceOnce(SRC.entry,
      "const COMPLIANCE = '上游声明「仅供内部数据分析、统计及机器学习使用，不得用于终端展示」；本结果仅作开发者自用参考，对外展示前请自行评估版权与当地合规要求。'",
      "const COMPLIANCE = '（已移除合规标注）'", 'M7 删合规'), path.join(ROOT, P.entry), {})
    const r = await v.run('新闻时间 科技', ctxOf(newsResponder))
    ok('M7 时间检索回复不再带「不得用于终端展示」（翻红）',
      r.ok && r.data.replyText.indexOf('不得用于终端展示') < 0); m++
  }
  // M8 热搜按钮改发「热搜」→ 被 3628 抢认领
  {
    const v = loadModule(replaceOnce(SRC.menu,
      "{ label: '🔥 热搜榜单', data: '新闻榜' }",
      "{ label: '🔥 热搜榜单', data: '热搜' }", 'M8 热搜被抢'),
      path.join(ROOT, P.menu), {})
    const badBtn = v.MENU_CATEGORIES.find(c => c.cmd === '新闻头条').keyboard[1][0].data
    const hsStub = stubHttp(newsResponder)
    const hs = await BRIDGE.resolve(bridgeDb(), badBtn, eCtx, bridgeOpts(hsStub))
    ok('M8 按钮改发「热搜」→ 真桥接层不再由 news-showapi 接管（翻红）',
      badBtn === '热搜' && HOTSEARCH.claim(badBtn) === true &&
      hs.source !== 'plugin:news-showapi', { source: hs.source, badBtn }); m++
  }
  // M9 输入前缀改回「新闻 」→ 静态层真截胡
  {
    const v = loadModule(replaceOnce(SRC.menu,
      "data: '查新闻 ', enter: false", "data: '新闻 ', enter: false", 'M9 静态截胡'),
      path.join(ROOT, P.menu), {})
    const badBtn = v.MENU_CATEGORIES.find(c => c.cmd === '新闻头条').keyboard[0][0].data
    const hit = await REPLY.resolve(badBtn + '科技', fakeDb(), { botAppId: 'APPID' })
    ok('M9 前缀改回「新闻 」→ 静态命令库真的截胡（翻红）',
      !!hit && hit._source === 'command_defs' && hit.matched === '新闻',
      { badBtn, source: hit && hit._source }); m++
  }
  // M10 时间分页写死第 1 页
  {
    const v = loadModule(replaceOnce(SRC.entry,
      '      form = { maxResult: String(PAGE_SIZE), page: String(page) }',
      "      form = { maxResult: String(PAGE_SIZE), page: '1' }", 'M10 分页写死'),
      path.join(ROOT, P.entry), {})
    const c = ctxOf(newsResponder)
    await v.run('新闻时间 科技 第2页', c)
    ok('M10 第 2 页指令仍只发 page=1（翻红）',
      c.calls.length === 1 && c.calls[0].form.page === '1'); m++
  }

  if (server.closeAllConnections) server.closeAllConnections()
  server.close()
  console.log('\n=== 结果 ===')
  console.log('通过 ' + pass + ' / 失败 ' + fail + ' / 变异 ' + m)
  if (fail) { console.log('失败项：' + bad.join('；')); process.exitCode = 1 }
})().catch(e => {
  console.error('\n守卫执行异常：' + (e && e.stack ? e.stack : e))
  try { if (server) { if (server.closeAllConnections) server.closeAllConnections(); server.close() } } catch (_) {}
  process.exitCode = 1
})
