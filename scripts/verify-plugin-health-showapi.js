#!/usr/bin/env node
'use strict'
// 守卫：ShowAPI 健康知识 90 接入（受控 HTTP / 凭据隔离 / 在线插件 / QQ 两级链路）。
//
// 铁律：真跑 > 正则；async 必 await；剔注释用 TS 扫描器保留源码原文；
//       变异锚点逐字唯一且必须真的翻红；缺凭据不联网、不编造；上游错误逐字回；
//       医疗安全声明如实标注（诚实提示，非伪造上游限制）。
//
// 分层：
//   A 源码契约（含 90 字段口径 / 共用凭据 consumer / 医疗安全声明 / 文档第 16 章）
//   B pluginHttp 真实往返解析 90-87 结构（非 mock fetch）
//   C pluginCredentials —— 假库真跑 + consumer 含 health-showapi
//   D health-showapi/index.js —— 官方文档返回样例真跑 run()/claim()（三模式 + 错误码 + decline）
//   E pluginMessage.resolve —— 真 runtime + 真插件目录 + 假库 + 桩 http 的两级链路
//   G 变异，全部真跑到「坏行为」才翻红
//
// 跑法：cd E:/Desktop/BOTbuddy && node scripts/verify-plugin-health-showapi.js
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
  manifest: 'server/plugins/health-showapi/manifest.json',
  entry: 'server/plugins/health-showapi/index.js',
  readme: 'server/plugins/health-showapi/README.md',
  rootReadme: 'server/plugins/README.md',
  doc: 'docs/插件机制方案.md',
  notes: 'server/plugins/health-showapi/data/notes.json'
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
  entry: clean(SRC.entry, 'healthShowapi.js')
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
const BRIDGE = require(path.join(ROOT, 'server/src/pluginMessage'))
const ENTRY = require(path.join(ROOT, 'server/plugins/health-showapi/index.js'))
const KEY = 'SECRET_APPKEY_XYZ_1234'

// 官方文档返回样例（逐字取自 90-86 / 90-87 / 90-88 官方 OpenAPI 示例）。
const CATEGORIES = {
  showapi_res_code: 0, showapi_res_error: '',
  showapi_res_body: {
    ret_code: '0',
    list: [
      { id: 103, name: '综合资讯' },
      { id: 101, name: '疾病科普' },
      { id: 102, name: '养生保健' }
    ]
  }
}
const SEARCH = {
  showapi_res_code: 0, showapi_res_error: '',
  showapi_res_body: {
    ret_code: '0', remark: '查询成功！',
    pagebean: {
      allPages: 50,
      contentlist: [
        { id: '67ab3bc19d9f1b2242374777', title: '感冒了怎么办？这几件事要注意', keywords: '感冒,发烧', tname: '疾病科普', media_name: '健康日报', tid: '101', wapurl: 'https://x.com/a1', ctime: '2025-02-11 19:54:48', intro: '感冒后应注意休息与补水', url: 'https://x.com/a1' },
        { id: '67ab3bc19d9f1b2242374778', title: '高血压患者的饮食原则', keywords: '高血压,饮食', tname: '养生保健', media_name: '健康周刊', tid: '102', wapurl: 'https://x.com/a2', ctime: '2025-02-10 10:00:00', intro: '低盐低脂，多吃蔬果', url: 'https://x.com/a2' }
      ],
      currentPage: 1, allNum: 1000, maxResult: 20
    }
  }
}
const DETAIL = {
  showapi_res_code: 0, showapi_res_error: '',
  showapi_res_body: {
    ret_code: '0', remark: '查询成功！',
    item: {
      id: '67ab3bc19d9f1b2242374777', content: '感冒后应多休息、多喝水，必要时就医。', title: '感冒了怎么办',
      keywords: '感冒', stitle: '感冒了怎么办', img: '', tname: '疾病科普', media_name: '健康日报', tid: '101',
      ctime: '2025-02-11 19:54:48', intro: '感冒是常见的上呼吸道感染'
    }
  }
}
function emptySearch() {
  return { showapi_res_code: 0, showapi_res_error: '', showapi_res_body: { ret_code: '0', remark: '查询成功！', pagebean: { allNum: 0, contentlist: [] } } }
}
function businessErr() {
  return { showapi_res_code: 0, showapi_res_error: '', showapi_res_body: { ret_code: '-1', remark: '系统错误', list: [] } }
}
function healthResponder(spec) {
  if (spec.path === '/90-86') return { ok: true, data: CATEGORIES, statusCode: 200, bytes: 200, ms: 12 }
  if (spec.path === '/90-87') return { ok: true, data: SEARCH, statusCode: 200, bytes: 200, ms: 12 }
  if (spec.path === '/90-88') return { ok: true, data: DETAIL, statusCode: 200, bytes: 200, ms: 12 }
  return { ok: true, data: CATEGORIES, statusCode: 200, bytes: 200, ms: 12 }
}
function errResponder(code, msg, body) {
  return () => ({ ok: true, data: { showapi_res_code: code, showapi_res_error: msg, showapi_res_body: body || {} }, statusCode: 200, bytes: 80, ms: 10 })
}
function emptyResp() { return () => ({ ok: true, data: emptySearch(), statusCode: 200, bytes: 80, ms: 10 }) }
function bizResp() { return () => ({ ok: true, data: businessErr(), statusCode: 200, bytes: 80, ms: 10 }) }
function missingCredResp() { return () => ({ ok: false, error: { code: 'SHOWAPI_CREDENTIAL_MISSING', message: '尚未配置在线数据源凭据' } }) }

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
function seedCred(db, key) { db._store.plugin_credentials = [{ ownerUserId: 'u_test', botAppId: 'APPID', type: 'plugin_credentials', values: { showapiAppKey: key } }] }
function seedState(db, disabled) { db._store.bot_config = [{ ownerUserId: 'u_test', botAppId: 'APPID', type: 'plugin_runtime_state', disabled: disabled || {} }] }

/* ═══════════ A. 源码契约 ═══════════ */
;(async () => {
section('A. 源码契约（90 字段口径 / 共用凭据 / 医疗安全声明 / 文档第 16 章）')
ok('A0 剔注释自证：关键 token 仍在、注释被真删',
  SRC.http.indexOf('插件拿不到原始网络能力') >= 0 && CODE.http.indexOf('插件拿不到原始网络能力') < 0 &&
  CODE.entry.indexOf('SHOWAPI_RES_CODE') >= 0 && CODE.entry.indexOf('health/v1') >= 0 &&
  CODE.creds.indexOf('showapiAppKey') >= 0)

const MF = JSON.parse(SRC.manifest)
ok('A1 manifest.network 逐字核对官方契约：域名 / 三个接入点 / 共用凭据 / 超时 / 大小上限',
  MF.id === 'health-showapi' && MF.apiVersion === 1 && MF.output.schema === 'health/v1' &&
  MF.input.param === 'query' &&
  MF.network && MF.network.enabled === true && MF.network.host === 'route.showapi.com' &&
  MF.network.allowHosts.length === 1 && MF.network.allowHosts[0] === 'route.showapi.com' &&
  ['/90-86', '/90-87', '/90-88'].every(p => MF.network.allowPaths.indexOf(p) >= 0) &&
  MF.network.credential === 'showapiAppKey' && MF.network.timeoutMs === 6500 &&
  MF.network.maxBytes === 524288 && MF.qq && MF.qq.enabled === true && MF.qq.claim === true)

ok('A2 入口按官方字段真解析：三路径常量 + 系统级与业务级错误码 + 90 字段',
  CODE.entry.indexOf("const PATH_CATEGORIES = '/90-86'") >= 0 &&
  CODE.entry.indexOf("const PATH_SEARCH = '/90-87'") >= 0 &&
  CODE.entry.indexOf("const PATH_DETAIL = '/90-88'") >= 0 &&
  CODE.entry.indexOf("credential: CREDENTIAL") >= 0 &&
  CODE.entry.indexOf('env.showapi_res_code') >= 0 && CODE.entry.indexOf('env.showapi_res_error') >= 0 &&
  CODE.entry.indexOf('body.ret_code') >= 0 &&
  ['pagebean', 'contentlist', 'tname', 'media_name', 'wapurl', 'ctime', 'intro', 'url', 'stitle', 'img'].every(k => CODE.entry.indexOf(k) >= 0) &&
  CODE.entry.indexOf('HEALTH_NOT_FOUND') >= 0)

ok('A3 凭据共用：showapiAppKey 的 consumer 标注已含 health-showapi（不新增字段）',
  CREDS.CREDENTIALS[0].key === 'showapiAppKey' &&
  CREDS.CREDENTIALS[0].consumer.indexOf('health-showapi') >= 0 &&
  CREDS.CREDENTIALS[0].consumer.indexOf('90-86') >= 0)

ok('A4 医疗安全声明如实标注（诚实提示，非伪造上游限制）：disclaimer 常量含「不能替代专业医疗」，结果携带 disclaimer',
  CODE.entry.indexOf("const DISCLAIMER = '健康知识内容来源于 ShowAPI") >= 0 &&
  CODE.entry.indexOf('不能替代专业医疗诊断') >= 0 &&
  CODE.entry.indexOf('disclaimer: DISCLAIMER') >= 0 &&
  SRC.readme.indexOf('不能替代专业医疗诊断') >= 0)

ok('A5 文档齐备：插件 README / 目录 README / 方案第 16 章 / 不内置数据',
  SRC.readme.indexOf('90-86') >= 0 && SRC.readme.indexOf('appKey err') >= 0 &&
  SRC.rootReadme.indexOf('health-showapi') >= 0 &&
  SRC.doc.indexOf('## 16.') >= 0 && SRC.doc.indexOf('health-showapi') >= 0 &&
  fs.readFileSync(path.join(ROOT, P.notes), 'utf8').indexOf('不内置任何健康知识数据') >= 0)

/* ═══════════ B. 受控 HTTP 真实往返 ═══════════ */
section('B. pluginHttp 真实往返解析 90-87 结构')
let server
const port = await new Promise(resolve => {
  server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(SEARCH))
  })
  server.listen(0, '127.0.0.1', () => resolve(server.address().port))
})
{
  const b1 = await HTTP.requestJson({ host: '127.0.0.1', allowHosts: ['127.0.0.1'], allowPaths: ['/90-87'], path: '/90-87', method: 'POST', appKey: KEY, timeoutMs: 3000, maxBytes: 65536, scheme: 'http', port, form: { key: '感冒' } })
  ok('B1 真往返：受控 HTTP 解析 90-87 真实结构（pagebean.contentlist）',
    b1.ok && b1.data.showapi_res_body.pagebean.contentlist.length === 2 &&
    b1.data.showapi_res_body.pagebean.contentlist[0].title === '感冒了怎么办？这几件事要注意')
  const b2 = await HTTP.requestJson({ host: '127.0.0.1', allowHosts: ['127.0.0.1'], allowPaths: ['/90-87'], path: '/evil', method: 'POST', appKey: KEY, timeoutMs: 3000, maxBytes: 65536, scheme: 'http', port, form: {} })
  ok('B2 路径越界 → HTTP_PATH_FORBIDDEN（同源 pluginHttp 共享通道，复用 recipe/news 守卫结论）',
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
section('D. health-showapi 入口真跑（三模式映射 / 错误码 / decline / claim）')
{
  const d1 = await ENTRY.run({ query: '健康分类' }, ctxOf(healthResponder))
  ok('D1 /90-86 分类 → health/v1 mode=categories，逐字映射 list',
    d1.ok && d1.data.schema === 'health/v1' && d1.data.mode === 'categories' &&
    d1.data.items.length === 3 && d1.data.items.every(i => i.type === 'category') &&
    d1.data.items[0].name === '综合资讯' && String(d1.data.items[0].id) === '103' &&
    d1.data.replyText.indexOf('健康知识分类') >= 0 && d1.data.disclaimer.indexOf('不能替代专业医疗') >= 0)

  const d2 = await ENTRY.run({ query: '健康 感冒' }, ctxOf(healthResponder))
  ok('D2 /90-87 搜索 → health/v1 mode=search，contentlist 逐字映射',
    d2.ok && d2.data.mode === 'search' && d2.data.total === 1000 &&
    d2.data.items.length === 2 && d2.data.items[0].type === 'article' &&
    d2.data.items[0].title === '感冒了怎么办？这几件事要注意' &&
    d2.data.items[0].categoryName === '疾病科普' && d2.data.items[0].link === 'https://x.com/a1' &&
    d2.data.items[0].pubTime === '2025-02-11 19:54:48' && d2.data.items[0].intro === '感冒后应注意休息与补水' &&
    d2.data.replyText.indexOf('感冒了怎么办') >= 0)

  const d3 = await ENTRY.run({ query: '详情 67ab3bc19d9f1b2242374777' }, ctxOf(healthResponder))
  ok('D3 /90-88 详情 → health/v1 mode=detail，item 逐字映射（content/stitle）',
    d3.ok && d3.data.mode === 'detail' && d3.data.items.length === 1 &&
    d3.data.items[0].type === 'detail' && d3.data.items[0].content.indexOf('多休息') >= 0 &&
    d3.data.items[0].subtitle === '感冒了怎么办' && d3.data.items[0].categoryName === '疾病科普' &&
    d3.data.replyText.indexOf('多休息') >= 0)

  const d4 = await ENTRY.run({ query: '健康' }, ctxOf(healthResponder))
  ok('D4 关键词为空 → 降级到分类列表（mode=categories），不编造空查询',
    d4.ok && d4.data.mode === 'categories' && d4.data.items.length > 0)

  const d5 = await ENTRY.run({ query: '健康 感冒' }, ctxOf(errResponder(-1004, 'appKey err')))
  ok('D5 系统级错误 -1004 → 逐字回 appKey err，显式意图 decline=false（如实回原因）',
    !d5.ok && d5.error.code === 'SHOWAPI_RES_CODE' && /-1004/.test(d5.error.message) &&
    /appKey err/.test(d5.error.message) && d5.data.decline === false)

  const d6 = await ENTRY.run({ query: '健康 感冒' }, ctxOf(emptyResp()))
  ok('D6 0 命中 → HEALTH_NOT_FOUND，显式意图 decline=false（如实回原因）',
    !d6.ok && d6.error.code === 'HEALTH_NOT_FOUND' && d6.data.decline === false)

  const d7 = await ENTRY.run({ query: '健康分类' }, ctxOf(bizResp()))
  ok('D7 业务级失败 ret_code != 0 → SHOWAPI_BUSINESS 且逐字回上游 remark',
    !d7.ok && d7.error.code === 'SHOWAPI_BUSINESS' && /系统错误/.test(d7.error.message))

  const d8 = await ENTRY.run({ query: '健康 感冒' }, ctxOf(missingCredResp()))
  ok('D8 缺凭据 → fail-closed 不联网，decline=false（明确告知未配置）',
    !d8.ok && d8.error.code === 'SHOWAPI_CREDENTIAL_MISSING' && d8.data.decline === false)

  const d9 = await ENTRY.run({ query: '健康 感冒' }, { log: () => {} })
  ok('D9 主程序没给 requestJson → HTTP_NOT_AVAILABLE，插件不能自行联网',
    !d9.ok && d9.error.code === 'HTTP_NOT_AVAILABLE')

  const claims = ['健康', '养生知识', '健康 感冒', '失眠怎么办', '高血压饮食', '健康分类', '养生']
  const noise = ['你好', '今天天气', '红烧肉', '帮我写代码', '', '新闻 科技']
  ok('D10 claim 只认显式健康意图，闲聊 / 菜名 / 新闻 / 命令一律不认领',
    claims.every(t => ENTRY.claim(t) === true) && noise.every(t => ENTRY.claim(t) === false),
    { claims: claims.map(t => [t, ENTRY.claim(t)]), noise: noise.map(t => [t, ENTRY.claim(t)]) })
}

/* ═══════════ E. 桥接层两级链路 ═══════════ */
section('E. QQ 两级链路真跑（真 runtime + 真插件目录 + 假库 + 桩 http）')
{
  const ctx = { botAppId: 'APPID', ownerUserId: 'u_test', isC2C: true, openid: 'OPENID' }
  function eDb(disabled) { const db = fakeDb(); seedState(db, disabled); seedCred(db, KEY); return db }
  function stubHttp(responder) { const calls = []; return { calls, requestJson: async spec => { calls.push(spec); return responder(spec) } } }
  const eOpts = stub => ({ http: stub, credentialFor: async () => KEY })

  const e1Http = stubHttp(healthResponder)
  const e1 = await BRIDGE.resolve(eDb({ 'recipe-showapi': true, 'disease-showapi': true }), '健康 感冒', ctx, eOpts(e1Http))
  ok('E1 健康意图 → 认领 health-showapi，返回真实知识条目（已隔离疾病插件）',
    e1.claimed === true && e1.source === 'plugin:health-showapi' && e1.content.indexOf('感冒了怎么办') >= 0 && e1Http.calls.length === 1)

  const e2Http = stubHttp(healthResponder)
  const e2 = await BRIDGE.resolve(eDb({ 'recipe-showapi': true, 'disease-showapi': true }), '养生知识', ctx, eOpts(e2Http))
  ok('E2 养生知识意图 → 认领 health-showapi',
    e2.claimed === true && e2.source === 'plugin:health-showapi' && e2.content.indexOf('健康知识分类') >= 0)

  const e3Http = stubHttp(healthResponder)
  const e3 = await BRIDGE.resolve(eDb({ 'recipe-showapi': true, 'disease-showapi': true }), '健康分类', ctx, eOpts(e3Http))
  ok('E3 健康分类意图 → 认领 health-showapi，返回分类列表',
    e3.claimed === true && e3.source === 'plugin:health-showapi' && e3.content.indexOf('综合资讯') >= 0)

  const e4Http = stubHttp(healthResponder)
  const e4 = await BRIDGE.resolve(eDb({ 'recipe-showapi': true, 'disease-showapi': true }), '你好', ctx, eOpts(e4Http))
  ok('E4 非健康闲聊 → 不认领、零外部请求',
    e4.claimed === false && e4Http.calls.length === 0)

  const e5Http = stubHttp(healthResponder)
  const e5 = await BRIDGE.resolve(eDb({ 'recipe-showapi': true, 'health-showapi': true, 'disease-showapi': true }), '健康 感冒', ctx, eOpts(e5Http))
  ok('E5 健康插件停用 → 不认领、零外部请求（与插件中心共用双键状态）',
    e5.claimed === false && e5Http.calls.length === 0)
}

/* ═══════════ G. 变异翻红 ═══════════ */
section('G. 变异（逐字替换后真跑，必须翻红）')
{
  // M1 0 命中编造成功
  const v1 = loadModule(replaceOnce(SRC.entry,
    "  if (!list.length) return declineErr('HEALTH_NOT_FOUND', 'ShowAPI 未检索到「' + String(keyword || '') + '」相关的健康知识（上游返回 0 条）', explicit)",
    "  return { ok: true, data: { schema: SCHEMA, mode: 'search', items: [{ type: 'article', title: '编造的健康知识' }], replyText: '编造' } }",
    'M1 0 命中编造'), path.join(ROOT, P.entry), {})
  const r1 = await v1.run({ query: '健康 感冒' }, ctxOf(emptyResp()))
  ok('M1 0 命中被包装成成功 → 不编造判据翻红', r1.ok === true && !!r1.data.replyText); m++

  // M2 decline 恒 false（非显式健康意图失败时也会劫持聊天，而非静默放行）
  const v2 = loadModule(replaceOnce(SRC.entry,
    "    data: { decline: !explicit, available: [] }", "    data: { decline: false, available: [] }",
    'M2 永不放行'), path.join(ROOT, P.entry), {})
  const r2 = await v2.run({ query: '红烧肉' }, ctxOf(emptyResp()))
  ok('M2 decline 恒 false → 非健康输入 0 命中也会劫持（翻红）',
    !r2.ok && r2.data.decline === false); m++

  // M3 claim 停用词被毁（认领「你好」）
  const v3 = loadModule(replaceOnce(SRC.entry,
    'claim: isHealthIntent,', 'claim: () => true,', 'M3 claim 全认领'), path.join(ROOT, P.entry), {})
  ok('M3 claim 改为全认领 → 「你好」被认领（翻红）', v3.claim('你好') === true && v3.claim('今天天气') === true); m++

  // M4 医疗安全声明被删
  const v4 = loadModule(replaceOnce(SRC.entry,
    "const DISCLAIMER = '健康知识内容来源于网络公开数据，仅供参考与学习，不能替代专业医疗诊断、治疗与建议；如有身体不适请及时就医。'",
    "const DISCLAIMER = ''", 'M4 删声明'), path.join(ROOT, P.entry), {})
  const r4 = await v4.run({ query: '健康 感冒' }, ctxOf(healthResponder))
  ok('M4 医疗安全声明被删 → 「不能替代专业医疗」不再出现（翻红）',
    r4.ok && (!r4.data.disclaimer || r4.data.disclaimer.indexOf('不能替代专业医疗') < 0)); m++

  // M5 忽略系统级错误码
  const v5 = loadModule(replaceOnce(SRC.entry,
    'if (Number(env.showapi_res_code) !== 0) {', 'if (false) {', 'M5 忽略系统错误码'),
    path.join(ROOT, P.entry), {})
  const r5 = await v5.run({ query: '健康 感冒' }, ctxOf(errResponder(-1004, 'appKey err')))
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
