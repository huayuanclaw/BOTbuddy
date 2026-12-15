#!/usr/bin/env node
'use strict'
// 守卫：ShowAPI 菜谱大全接入（受控 HTTP / 凭据隔离 / 在线插件 / QQ 两级链路）。
//
// 铁律：真跑 > 正则；async 必 await；剔注释用 TS 扫描器保留源码原文；
//       变异锚点逐字唯一且必须真的翻红；缺凭据不联网、不编造；上游错误逐字回。
//
// 分层：
//   A 源码契约（含上游 OpenAPI 字段口径与不编造清单）
//   B pluginHttp —— 本机真实 HTTP server 往返（不是 mock fetch）
//   C pluginCredentials —— 假库真跑（双键 / 掩码 / 留空 / clear / 内存降级）
//   D recipe-showapi/index.js —— 官方文档返回样例真跑 run()/claim()
//   E pluginMessage.resolve —— 真 runtime + 真插件目录 + 假库 + 桩 http 的两级链路
//   F credential/* 三个 action —— 登录态 / 只回掩码 / 自检逐字回 / 无 key 不发请求
//   G 12 组变异，全部真跑到「坏行为」才翻红
//
// 跑法：cd E:/Desktop/BOTbuddy && node scripts/verify-plugin-showapi.js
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
  manifest: 'server/plugins/recipe-showapi/manifest.json',
  entry: 'server/plugins/recipe-showapi/index.js',
  readme: 'server/plugins/recipe-showapi/README.md',
  rootReadme: 'server/plugins/README.md',
  doc: 'docs/插件机制方案.md'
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
  entry: clean(SRC.entry, 'recipeShowapi.js')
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

// new Function 真加载模块：相对依赖默认按真实路径解析，extra 可逐项打桩。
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
const ENTRY = require(path.join(ROOT, 'server/plugins/recipe-showapi/index.js'))
const ACTION_FILE = path.join(ROOT, 'server/src/actions/pluginRuntime.js')

// 官方文档返回样例（逐字取自 1164-1「黄金鸡蛋盅」与 1164-4「爆浆鸡蛋」）。
const GOLDEN_EGG = {
  showapi_res_code: 0, showapi_res_error: '', showapi_res_id: '6aa3af7dfb638c3269fc01e5', showapi_fee_num: 1,
  showapi_res_body: {
    allNum: 1, remark: '查询成功！', page: 1,
    datas: [{
      id: '5c3dfddfe9b6cc65afc9427e', largeImg: '', cpName: '黄金鸡蛋盅',
      tip: '1、不要担心南瓜蒸不熟2、一定要选贝贝南瓜',
      yl: [{ ylName: '鸡蛋', ylUnit: '2个' }, { ylName: '贝贝南瓜', ylUnit: '1' },
        { ylName: '虾仁', ylUnit: '适量' }, { ylName: '日本蘸料', ylUnit: '一小勺' }],
      type_v1: '蛋奶豆制品', des: '这道菜味道清淡，色彩艳丽，非常适合家有宝宝的朋友',
      ct: '2019-01-15 23:35:59.867', smallImg: '', type_v3: '鸡蛋',
      steps: [
        { content: '鲜虾去虾线，选个头适量的贝贝南瓜', orderNum: 1, imgUrl: '' },
        { content: '把南瓜去盖，去瓤', orderNum: 2, imgUrl: '' },
        { orderNum: 3, imgUrl: '', content: '先把南瓜放电饭锅蒸5分钟' },
        { content: '十分钟后把虾仁和鸡蛋的调和液倒入南瓜盅', orderNum: 4, imgUrl: '' },
        { imgUrl: '', orderNum: 5, content: '因为我选的贝贝南瓜个头小了点' }
      ],
      type_v2: '蛋类', type: '蛋奶豆制品 蛋类 鸡蛋'
    }],
    allPage: 1, msg: '查询成功！', flag: true, maxResult: 20, ret_code: '0'
  }
}
const BURST_EGG = {
  showapi_res_code: 0, showapi_res_error: '', showapi_res_body: {
    datas: [{
      des: '只需要一个鸡蛋和一张海苔就能做出惊喜',
      smallImg: '', steps: [{ content: '准备好一张海苔', imgUrl: '', orderNum: 1 },
        { content: '在海苔的四周抹上温水', imgUrl: '', orderNum: 2 },
        { content: '打入一个鸡蛋', imgUrl: '', orderNum: 3 }],
      tip: '海苔四周抹水是因为放入鸡蛋后可以把海苔包拢', id: '5819e55df2954c15f83d3bbd',
      cpName: '爆浆鸡蛋', yl: [{ ylName: '鸡蛋', ylUnit: '' }, { ylName: '海苔', ylUnit: '' }], largeImg: ''
    }],
    ret_code: '0', flag: true, remark: '查询成功!', page: 1, allNum: 1, msg: '查询成功!', allPage: 1
  }
}
function envelope(body, code, err) {
  return { showapi_res_code: code === undefined ? 0 : code,
    showapi_res_error: err === undefined ? '' : err,
    showapi_res_body: body }
}
function emptyBody() {
  return { datas: [], ret_code: '0', flag: true, allNum: 0, msg: '查询成功!', remark: '查询成功!' }
}
const KEY = 'SECRET_APPKEY_XYZ_1234'

// 假库：支持 findOne / insertOne / updateOne，可注入故障。
function fakeDb(opts) {
  const o = opts || {}
  const store = {}
  const match = (row, q) => Object.keys(q || {}).every(k => String(row[k]) === String(q[k]))
  return {
    _store: store,
    collection(n) {
      return {
        findOne: async q => {
          if (o.throwOn && o.throwOn === n) throw new Error('DB_DOWN')
          return (store[n] || []).find(r => match(r, q)) || null
        },
        insertOne: async d => {
          if (o.throwOn && o.throwOn === n) throw new Error('DB_DOWN')
          ;(store[n] = store[n] || []).push({ ...d })
          return { insertedId: d._id || 'x' }
        },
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
function seedCred(db, key, ownerUserId, botAppId) {
  db._store.plugin_credentials = [{ ownerUserId: ownerUserId || 'u_test', botAppId: botAppId || 'APPID',
    type: 'plugin_credentials', values: { showapiAppKey: key } }]
}
function seedState(db, disabled) {
  db._store.bot_config = [{ ownerUserId: 'u_test', botAppId: 'APPID',
    type: 'plugin_runtime_state', disabled: disabled || {} }]
}

/* ═══════════ A. 源码契约 ═══════════ */
section('A. 源码契约（上游口径 / 安全边界 / 不编造 / 登录态 / 文档）')
ok('A0 剔注释自证：注释探针被真删，关键 token 仍在',
  SRC.http.indexOf('插件拿不到原始网络能力') >= 0 && CODE.http.indexOf('插件拿不到原始网络能力') < 0 &&
  CODE.http.indexOf('requestJson') >= 0 && CODE.creds.indexOf('showapiAppKey') >= 0 &&
  CODE.entry.indexOf('SHOWAPI_RES_CODE') >= 0)

const MF = JSON.parse(SRC.manifest)
ok('A1 manifest.network 逐字核对官方契约：域名 / 三个接入点 / 凭据名 / 超时 / 大小上限',
  MF.id === 'recipe-showapi' && MF.apiVersion === 1 && MF.output.schema === 'recipe/v1' &&
  MF.network && MF.network.enabled === true && MF.network.host === 'route.showapi.com' &&
  MF.network.allowHosts.length === 1 && MF.network.allowHosts[0] === 'route.showapi.com' &&
  ['/1164-1', '/1164-2', '/1164-4'].every(p => MF.network.allowPaths.indexOf(p) >= 0) &&
  MF.network.credential === 'showapiAppKey' && MF.network.timeoutMs === 6500 &&
  MF.network.maxBytes === 524288 && MF.qq && MF.qq.enabled === true && MF.qq.claim === true)

ok('A2 入口按官方字段真解析：cpName/maxResults/page + 真分页 + 三接入点 + 系统级与业务级双重错误码',
  CODE.entry.indexOf("path: API_PATH, method: 'POST', credential: CREDENTIAL") >= 0 &&
  CODE.entry.indexOf('cpName: dish, maxResults: String(PAGE_SIZE), page: String(page)') >= 0 &&
  CODE.entry.indexOf("path: API_PATH_CATEGORY, method: 'POST', credential: CREDENTIAL, form: {}") >= 0 &&
  CODE.entry.indexOf('path: API_PATH_DETAIL') >= 0 &&
  CODE.entry.indexOf('function pageOf(') >= 0 && CODE.entry.indexOf('function modeOf(') >= 0 &&
  CODE.entry.indexOf('function categoryGroups(') >= 0 &&
  CODE.entry.indexOf('env.showapi_res_code') >= 0 && CODE.entry.indexOf('env.showapi_res_error') >= 0 &&
  CODE.entry.indexOf('body.ret_code') >= 0 && CODE.entry.indexOf('body.flag === false') >= 0 &&
  CODE.entry.indexOf('body.datas') >= 0 &&
  ['cpName', 'des', 'ylName', 'ylUnit', 'orderNum', 'content', 'tip'].every(k => CODE.entry.indexOf(k) >= 0))

ok('A3 受控 HTTP：域名 / 路径白名单 + 强制 https + 超时 + 响应上限 + appKey 只进 query',
  CODE.http.indexOf('allowHosts.indexOf(host) < 0') >= 0 &&
  CODE.http.indexOf('allowPaths.indexOf(pathName) < 0') >= 0 &&
  CODE.http.indexOf("scheme === 'http' ? 'http' : 'https'") >= 0 &&
  CODE.http.indexOf('timeout: timeoutMs') >= 0 && CODE.http.indexOf('size > maxBytes') >= 0 &&
  CODE.http.indexOf('if (opt.appKey) query.appKey = String(opt.appKey)') >= 0 &&
  CODE.http.indexOf('headers.accept') >= 0)

ok('A4 运行时边界：只有声明 network 才注入 requestJson，凭据不挂 ctx、插件拿不到明文',
  CODE.runtime.indexOf('if (manifest.network && manifest.network.enabled === true)') >= 0 &&
  CODE.runtime.indexOf('ctx.requestJson = makeRequestJson') >= 0 &&
  CODE.runtime.indexOf("o.http.requestJson") >= 0 &&
  CODE.runtime.indexOf('appKey: key') >= 0 &&
  !/\bcoll\s*:/.test(CODE.runtime) && !/token\s*:/.test(CODE.runtime) &&
  CODE.runtime.indexOf('PLUGIN_NETWORK_INVALID') >= 0 &&
  CODE.runtime.indexOf('NET_HOST_RE.test(host)') >= 0)

ok('A5 凭据层：双键隔离 / 只回掩码 / 显式 clear / 内存降级不假装持久化 / 严格白名单',
  CODE.creds.indexOf("const COLLECTION = 'plugin_credentials'") >= 0 &&
  CODE.creds.indexOf("const q = { botAppId: String(c.botAppId || '') }") >= 0 &&
  CODE.creds.indexOf('q.ownerUserId = String(c.uid || c.ownerUserId') >= 0 &&
  CODE.creds.indexOf('maskKey(raw)') >= 0 && CODE.creds.indexOf('delete next[k]') >= 0 &&
  CODE.creds.indexOf('MEMORY.set(memKey(ctx), row)') >= 0 &&
  CODE.creds.indexOf('persisted = true') >= 0 &&
  CODE.creds.indexOf('未知凭据字段') >= 0)

ok('A6 三个新 action 都登录态门控、已注册、PUBLIC 白名单不含 plugin/runtime/*',
  ['get', 'set', 'test'].every(a => CODE.action.indexOf("reg('plugin/runtime/credential/" + a + "'") >= 0) &&
  (CODE.action.match(/guard\(user\)/g) || []).length >= 7 &&
  SRC.index.indexOf("require('./pluginRuntime').regAll(reg)") >= 0 &&
  require(path.join(ROOT, 'server/src/actions/index')).PUBLIC.every(a => a.indexOf('plugin/runtime/') < 0))

ok('A7 桥接层：decline 静默放行 + 本地/在线共用同一份双键凭据读取器',
  CODE.bridge.indexOf('envelope.data.decline === true') >= 0 &&
  CODE.bridge.indexOf("declinedBy = p.id") >= 0 &&
  CODE.bridge.indexOf("plugin-declined:") >= 0 &&
  CODE.bridge.indexOf('credentialFor: credFor') >= 0 &&
  CODE.bridge.indexOf('http: httpImpl') >= 0)

ok('A8 不编造：上游缺失字段逐项标注、图片恒 none、无 http 图源、无演示菜谱数据',
  CODE.entry.indexOf('上游未提供烹饪时间') >= 0 &&
  CODE.entry.indexOf("difficulty: '上游未提供'") >= 0 &&
  CODE.entry.indexOf("servings: '上游未提供'") >= 0 &&
  CODE.entry.indexOf('上游未标注用量') >= 0 &&
  CODE.entry.indexOf("source: 'none'") >= 0 &&
  CODE.entry.indexOf('上游未提供原料清单') >= 0 &&
  CODE.entry.indexOf('上游未提供制作步骤') >= 0 &&
  !/https?:\/\//.test(CODE.entry) &&
  fs.readFileSync(path.join(ROOT, 'server/plugins/recipe-showapi/data/notes.json'), 'utf8').indexOf('不内置任何菜谱数据') >= 0)

ok('A9 文档齐备：插件 README / 目录 README / 方案第 13 章 / 真实探测 -1004 如实记录',
  SRC.readme.indexOf('1164-4') >= 0 && SRC.readme.indexOf('appKey err') >= 0 &&
  SRC.readme.indexOf('上游未提供') >= 0 &&
  SRC.rootReadme.indexOf('recipe-showapi') >= 0 &&
  SRC.doc.indexOf('## 13. 外部 HTTP 数据源') >= 0 &&
  SRC.doc.indexOf('-1004') >= 0 && SRC.doc.indexOf('没有使用真实 AppKey') >= 0)
// 1.3 增量：配置入口并入「第三方 API Keys」后，文档必须同步写明两处界面同一真源、
// 上游只要 appKey（应用 id 不用填）。这是对 A9 的增强，不是放宽原有边界判据。
ok('A9b 1.3 文档新增第 14 章，逐字写明配置入口 / 同一真源 / 只需 appKey',
  SRC.doc.indexOf('## 14. 凭据配置入口并入') >= 0 &&
  SRC.doc.indexOf('第三方 API Keys') >= 0 &&
  SRC.doc.indexOf('应用 id 不用填') >= 0 &&
  SRC.doc.indexOf('没有再发起任何 ShowAPI 请求') >= 0 &&
  SRC.readme.indexOf('应用 id') >= 0 &&
  SRC.rootReadme.indexOf('第三方 API Keys') >= 0)

/* ═══════════ 主流程 ═══════════ */
;(async () => {
  /* ── B. 本机真实 HTTP 往返 ── */
  section('B. pluginHttp 本机真实 HTTP 往返（非 mock fetch）')
  const seen = []
  let server
  const port = await new Promise(resolve => {
    server = http.createServer((req, res) => {
      let body = ''
      req.on('data', c => { body += c })
      req.on('end', () => {
        seen.push({ url: req.url, method: req.method, body })
        const q = new URLSearchParams(body)
        const mode = q.get('mode') || 'ok'
        if (mode === 'timeout') {
          // 故意不响应触发客户端超时；稍后主动断开，避免 server.close() 等到悬挂连接。
          const t = setTimeout(() => { try { res.destroy() } catch (e) {} }, 1200)
          if (t.unref) t.unref()
          return
        }
        if (mode === 'status') { res.writeHead(503); res.end('upstream down'); return }
        if (mode === 'badjson') { res.writeHead(200); res.end('NOT_JSON'); return }
        if (mode === 'large') { res.writeHead(200); res.end('x'.repeat(9000)); return }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify(GOLDEN_EGG))
      })
    })
    server.listen(0, '127.0.0.1', () => resolve(server.address().port))
  })
  const baseHttp = extra => Object.assign({
    host: '127.0.0.1', allowHosts: ['127.0.0.1'], allowPaths: ['/1164-4'],
    path: '/1164-4', method: 'POST', appKey: KEY,
    timeoutMs: 2500, maxBytes: 4096, scheme: 'http', port,
    form: extra || {}
  }, {})

  const b1 = await HTTP.requestJson(baseHttp({ cpName: '黄金鸡蛋盅', mode: 'ok' }))
  const b1req = seen[seen.length - 1]
  ok('B1 真往返：POST form-urlencoded 到 /1164-4，appKey 真注入 query，响应真解析',
    b1.ok && b1.statusCode === 200 && b1.data.showapi_res_body.datas[0].cpName === '黄金鸡蛋盅' &&
    b1req.method === 'POST' && /appKey=SECRET_APPKEY_XYZ_1234/.test(b1req.url) &&
    /cpName=/.test(b1req.body) && /mode=ok/.test(b1req.body),
    { ok: b1.ok, url: b1req && b1req.url })

  const b2 = await HTTP.requestJson(baseHttp({ mode: 'status' }))
  ok('B2 上游非 200 → HTTP_STATUS 逐字回状态码，不包装成功',
    !b2.ok && b2.error.code === 'HTTP_STATUS' && /HTTP 503/.test(b2.error.message))

  const b3 = await HTTP.requestJson(baseHttp({ mode: 'badjson' }))
  ok('B3 上游非 JSON → HTTP_INVALID_JSON，不吞异常',
    !b3.ok && b3.error.code === 'HTTP_INVALID_JSON')

  const b4 = await HTTP.requestJson(baseHttp({ mode: 'large' }))
  ok('B4 响应超过 maxBytes → HTTP_TOO_LARGE 并中止读取',
    !b4.ok && b4.error.code === 'HTTP_TOO_LARGE')

  const before5 = seen.length
  const b5 = await HTTP.requestJson(Object.assign(baseHttp({}), { host: 'evil.example.com' }))
  ok('B5 域名不在白名单 → HTTP_HOST_FORBIDDEN，且服务端真的没收到请求',
    !b5.ok && b5.error.code === 'HTTP_HOST_FORBIDDEN' && seen.length === before5)

  const before6 = seen.length
  const b6 = await HTTP.requestJson(Object.assign(baseHttp({}), { path: '/1164-4/../../admin' }))
  ok('B6 路径不在白名单（含 ..）→ HTTP_PATH_FORBIDDEN，且服务端没收到请求',
    !b6.ok && b6.error.code === 'HTTP_PATH_FORBIDDEN' && seen.length === before6)

  const b7 = await HTTP.requestJson(Object.assign(baseHttp({ mode: 'timeout' }), { timeoutMs: 600 }))
  ok('B7 上游挂起 → 真超时 HTTP_TIMEOUT（不无限等待）',
    !b7.ok && b7.error.code === 'HTTP_TIMEOUT', b7.error)

  const leaks = [b2, b3, b4, b5, b6, b7]
  ok('B8 所有失败原因与成功结果都不含 AppKey 明文（日志脱敏）',
    leaks.every(r => JSON.stringify(r).indexOf(KEY) < 0) && b1req.url.indexOf('SECRET_APPKEY_XYZ_1234') >= 0)

  /* ── C. 凭据双键隔离 ── */
  section('C. pluginCredentials 假库真跑')
  const dbA = fakeDb()
  const uA = { uid: 'u_a', botAppId: 'APP_A' }
  const uB = { uid: 'u_b', botAppId: 'APP_B' }
  const s1 = await CREDS.save(dbA, uA, { values: { showapiAppKey: KEY } })
  const v1 = CREDS.publicView(await CREDS.read(dbA, uA), uA)
  ok('C1 保存后只回掩码，明文不出现在 publicView 的任何字段里',
    s1.persisted === true && v1.configured === true &&
    v1.fields[0].mask === CREDS.maskKey(KEY) && JSON.stringify(v1).indexOf(KEY) < 0)

  const rowB = await CREDS.read(dbA, uB)
  ok('C2 双键隔离：另一账号 / 另一机器人读不到别人的 AppKey',
    !rowB && (await CREDS.valueFor(dbA, uB, 'showapiAppKey')) === '')

  const s2 = await CREDS.save(dbA, uA, { values: { showapiAppKey: '' } })
  ok('C3 留空不修改：已保存的 Key 不被冲掉',
    s2.changed.length === 0 && (await CREDS.valueFor(dbA, uA, 'showapiAppKey')) === KEY)

  const s3 = await CREDS.save(dbA, uA, { clear: ['showapiAppKey'] })
  ok('C4 只有显式 clear 才清空',
    s3.cleared.indexOf('showapiAppKey') >= 0 && (await CREDS.valueFor(dbA, uA, 'showapiAppKey')) === '')

  const s4 = await CREDS.save(dbA, uA, { values: { UNKNOWN_FIELD: 'x' } })
  ok('C5 未知字段直接报错，不静默丢弃', !!s4.error && /未知凭据字段/.test(s4.error))

  ok('C6 缺 botAppId / 未知凭据名一律 fail-closed 返回空',
    !(await CREDS.read(dbA, { uid: 'u_a' })) &&
    (await CREDS.valueFor(dbA, { uid: 'u_a' }, 'showapiAppKey')) === '' &&
    (await CREDS.valueFor(dbA, uA, 'notDeclared')) === '')

  const isolated = loadModule(SRC.creds, path.join(ROOT, P.creds), {})
  const dbDown = fakeDb({ throwOn: 'plugin_credentials' })
  const s5 = await isolated.save(dbDown, uA, { values: { showapiAppKey: 'MEM_KEY' } })
  ok('C7 DB 故障 → 内存兜底能读但不假装已持久化',
    s5.persisted === false && (await isolated.valueFor(dbDown, uA, 'showapiAppKey')) === 'MEM_KEY' &&
    (await isolated.read(dbDown, uB)) === null)

  /* ── D. 插件入口真跑（官方文档返回样例） ── */
  section('D. recipe-showapi 入口真跑（字段映射 / 错误码 / decline / claim）')
  function ctxOf(responder) {
    const calls = []
    return { calls, log: () => {}, requestJson: async spec => { calls.push(spec); return responder(spec) } }
  }
  const okResponder = data => () => ({ ok: true, data, statusCode: 200, bytes: 100, ms: 12 })

  const d1 = await ENTRY.run({ dish: '黄金鸡蛋盅' }, ctxOf(okResponder(GOLDEN_EGG)))
  const r1 = d1.ok ? d1.data : null
  ok('D1 官方「黄金鸡蛋盅」样例 → recipe/v1 全字段逐字映射正确',
    d1.ok && r1.schema === 'recipe/v1' && r1.dish === '黄金鸡蛋盅' &&
    r1.ingredients.length === 4 && r1.ingredients[0].name === '鸡蛋' && r1.ingredients[0].amount === '2个' &&
    r1.ingredients[0].category === '上游未分类' &&
    r1.steps.length === 5 && r1.steps[0].detail.indexOf('鲜虾去虾线') >= 0 &&
    r1.steps[4].index === 5 && r1.tips[0].indexOf('贝贝南瓜') >= 0 &&
    r1.summary.indexOf('这道菜味道清淡') >= 0 &&
    r1.cookingTime.label === '上游未提供烹饪时间' && r1.difficulty === '上游未提供' &&
    r1.image.source === 'none' && r1.image.dataUrl === '' &&
    r1.replyText.indexOf('**食材**') >= 0 && r1.replyText.indexOf('鲜虾去虾线') >= 0 &&
    r1.replyText.indexOf('ShowAPI 菜谱大全') >= 0 && r1.sources.length === 2,
    d1.ok ? { dish: r1.dish, ing: r1.ingredients.length, steps: r1.steps.length } : d1.error)

  const d2 = await ENTRY.run({ dish: '爆浆鸡蛋' }, ctxOf(okResponder(BURST_EGG)))
  ok('D2 ylUnit 为空 → 「上游未标注用量」，绝不补「适量」；步骤按 orderNum 排序',
    d2.ok && d2.data.ingredients.every(i => i.amount === '上游未标注用量') &&
    d2.data.ingredients.length === 2 && d2.data.steps.length === 3 &&
    d2.data.steps[1].detail.indexOf('抹上温水') >= 0 &&
    d2.data.replyText.indexOf('适量') < 0)

  const d3 = await ENTRY.run({ dish: '佛跳墙' }, ctxOf(okResponder(
    { showapi_res_code: -1004, showapi_res_error: 'appKey err', showapi_res_body: {} })))
  ok('D3 系统级错误 -1004 → 逐字回 appKey err，裸菜名 decline=true（静默放行）',
    !d3.ok && d3.error.code === 'SHOWAPI_RES_CODE' && /-1004/.test(d3.error.message) &&
    /appKey err/.test(d3.error.message) && d3.data.decline === true)

  const d4 = await ENTRY.run({ dish: '佛跳墙' }, ctxOf(okResponder(envelope(emptyBody()))))
  const d4b = await ENTRY.run({ dish: '菜谱 佛跳墙' }, ctxOf(okResponder(envelope(emptyBody()))))
  ok('D4 0 命中裸菜名静默放行；显式「菜谱 X」则如实回未收录原因',
    !d4.ok && d4.error.code === 'SHOWAPI_NOT_FOUND' && d4.data.decline === true &&
    !d4b.ok && d4b.error.code === 'SHOWAPI_NOT_FOUND' && d4b.data.decline === false)

  const d5 = await ENTRY.run({ dish: '红烧肉' }, ctxOf(okResponder(envelope(
    { ret_code: '-1', flag: false, msg: '查询失败，请稍后重试', datas: [] }))))
  ok('D5 业务级失败 ret_code/flag → SHOWAPI_BUSINESS 且逐字回上游 msg',
    !d5.ok && d5.error.code === 'SHOWAPI_BUSINESS' && /查询失败，请稍后重试/.test(d5.error.message))

  const missCtx = ctxOf(() => ({ ok: false, error: { code: 'SHOWAPI_CREDENTIAL_MISSING', message: '尚未配置在线数据源凭据' } }))
  const d6 = await ENTRY.run({ dish: '佛跳墙' }, missCtx)
  ok('D6 缺凭据 → fail-closed 不联网（requestJson 已被拦下），裸菜名静默放行',
    !d6.ok && d6.error.code === 'SHOWAPI_CREDENTIAL_MISSING' && d6.data.decline === true &&
    missCtx.calls.length === 1 && missCtx.calls[0].path === '/1164-4' &&
    missCtx.calls[0].credential === 'showapiAppKey' && missCtx.calls[0].form.cpName === '佛跳墙')

  const d7 = await ENTRY.run({ dish: '红烧肉' }, { log: () => {} })
  ok('D7 主程序没给 requestJson → HTTP_NOT_AVAILABLE，插件不能自行联网',
    !d7.ok && d7.error.code === 'HTTP_NOT_AVAILABLE')

  const d8 = await ENTRY.run({ dish: '菜谱 红烧肉' }, ctxOf(() => (
    { ok: false, error: { code: 'HTTP_TIMEOUT', message: '上游请求超时' } })))
  ok('D8 网络层错误码原样透传，显式提问时如实回原因（decline=false）',
    !d8.ok && d8.error.code === 'HTTP_TIMEOUT' && d8.data.decline === false)

  const claims = ['红烧肉', '佛跳墙', '菜谱 佛跳墙', '番茄炒蛋怎么做', '黄金鸡蛋盅']
  const noise = ['你好', '今天吃什么', '红烧肉好吃', '帮我写一段代码', '几点了', '', '菜谱']
  ok('D9 claim 只认菜名 / 显式菜谱意图，闲聊与命令一律不认领',
    claims.every(t => ENTRY.claim(t) === true) && noise.every(t => ENTRY.claim(t) === false),
    { claims: claims.map(t => [t, ENTRY.claim(t)]), noise: noise.map(t => [t, ENTRY.claim(t)]) })

  const multi = envelope({ datas: [
    { cpName: '别的菜', yl: [], steps: [], des: '' },
    { cpName: '佛跳墙', yl: [], steps: [], des: '' }
  ], ret_code: '0', flag: true })
  const d10a = await ENTRY.run({ dish: '佛跳墙' }, ctxOf(okResponder(multi)))
  const onlyFirst = envelope({ datas: [{ cpName: '相近菜名', yl: [], steps: [], des: '' }], ret_code: '0', flag: true })
  const d10b = await ENTRY.run({ dish: '佛跳墙' }, ctxOf(okResponder(onlyFirst)))
  ok('D10 命中策略：优先精确菜名；否则取第一条并在 sources 如实标注，不假装精确命中',
    d10a.ok && d10a.data.dish === '佛跳墙' && d10a.data.sources[0].note.indexOf('菜名精确匹配') >= 0 &&
    d10b.ok && d10b.data.dish === '相近菜名' && d10b.data.sources[0].note.indexOf('取上游第一条') >= 0 &&
    d10b.data.replyText.indexOf('上游未提供原料清单') >= 0 && d10b.data.replyText.indexOf('上游未提供制作步骤') >= 0)

  /* ── E. 桥接层两级链路 ── */
  section('E. QQ 两级链路真跑（真 runtime + 真插件目录 + 假库 + 桩 http）')
  const ctx = { botAppId: 'APPID', ownerUserId: 'u_test', isC2C: true, openid: 'OPENID' }
  function eDb(disabled, withKey) {
    const db = fakeDb()
    seedState(db, disabled)
    if (withKey !== false) seedCred(db, KEY)
    return db
  }
  function stubHttp(responder) {
    const calls = []
    return { calls, requestJson: async spec => { calls.push(spec); return responder(spec) } }
  }
  const eOpts = stub => ({ http: stub, credentialFor: async () => KEY })

  const e1Http = stubHttp(okResponder(GOLDEN_EGG))
  const e1 = await BRIDGE.resolve(eDb(), '红烧肉', ctx, eOpts(e1Http))
  ok('E1 裸菜名在 QQ 里被在线菜谱插件认领（本地 plugin/recipe 仅供网页插件中心，不进 QQ 桥接层）',
    e1.claimed === true && e1.source === 'plugin:recipe-showapi' && e1Http.calls.length === 1 &&
    e1Http.calls[0].appKey === KEY && e1.content.indexOf('ShowAPI 菜谱大全') >= 0)

  const e2Http = stubHttp(okResponder(envelope(emptyBody())))
  const e2 = await BRIDGE.resolve(eDb(), '佛跳墙', ctx, eOpts(e2Http))
  ok('E2 在线 0 命中 → 静默放行给 AI，不劫持裸菜名试探',
    e2.claimed === false && !e2.content && e2.reason.indexOf('plugin-declined:recipe-showapi') >= 0 &&
    e2Http.calls.length === 1 && e2Http.calls[0].appKey === KEY)

  const e3Http = stubHttp(okResponder(GOLDEN_EGG))
  const e3 = await BRIDGE.resolve(eDb(), '黄金鸡蛋盅', ctx, eOpts(e3Http))
  ok('E3 在线命中 → Markdown 完整菜谱，来源标 plugin:recipe-showapi，字段如实',
    e3.claimed === true && e3.source === 'plugin:recipe-showapi' && e3.markdown === true &&
    e3.content.indexOf('**食材**') >= 0 && e3.content.indexOf('上游未提供烹饪时间') >= 0 &&
    e3.content.indexOf('ShowAPI 菜谱大全') >= 0 && e3Http.calls.length === 1)

  const e4Http = stubHttp(okResponder(GOLDEN_EGG))
  const e4 = await BRIDGE.resolve(eDb({ 'recipe-showapi': true }), '佛跳墙', ctx, eOpts(e4Http))
  ok('E4 停用在线插件 → 不认领、零外部请求（与插件中心共用双键状态）',
    e4.claimed === false && e4Http.calls.length === 0)

  const e5Http = stubHttp(okResponder(GOLDEN_EGG))
  const e5 = await BRIDGE.resolve(eDb({}, false), '佛跳墙', ctx,
    { http: e5Http, credentialFor: async () => '' })
  ok('E5 缺 AppKey → 主程序注入层拦下，不发 HTTP、静默放行',
    e5.claimed === false && e5Http.calls.length === 0 && e5.reason.indexOf('plugin-declined') >= 0)

  const e6Http = stubHttp(okResponder(envelope(emptyBody())))
  const e6 = await BRIDGE.resolve(eDb(), '菜谱 佛跳墙', ctx, eOpts(e6Http))
  ok('E6 显式「菜谱 X」0 命中 → 如实回未收录原因，不静默',
    e6.claimed === true && e6.content.indexOf('未收录') >= 0 && e6.content.indexOf('插件查询失败') >= 0)

  const e7Http = stubHttp(okResponder({ showapi_res_code: -1004, showapi_res_error: 'appKey err', showapi_res_body: {} }))
  // 用本地未收录的菜名：本地 5 道菜优先，用「红烧肉」会先被本地插件正确接走。
  const e7 = await BRIDGE.resolve(eDb(), '菜谱 佛跳墙', ctx, eOpts(e7Http))
  ok('E7 显式提问遇到上游 -1004 → QQ 回复逐字包含 appKey err',
    e7.claimed === true && /appKey err/.test(e7.content))

  const e8Http = stubHttp(() => ({ ok: false, error: { code: 'HTTP_TIMEOUT', message: '上游请求超时' } }))
  const e8 = await BRIDGE.resolve(eDb(), '空气炸鸡翅', ctx, eOpts(e8Http))
  ok('E8 上游超时且是裸菜名 → claimed:false 放行，不给用户塞错误卡',
    e8.claimed === false && !e8.content && e8.reason.indexOf('plugin-declined') >= 0)

  /* ── F. 凭据 action 真跑 ── */
  section('F. credential/* action 真跑（登录态 / 掩码 / 自检逐字回 / 无 key 不发请求）')
  const spy = { calls: [], next: null }
  const stubModule = { requestJson: async o => { spy.calls.push(o); return spy.next } }
  const H = {}
  loadModule(SRC.action, ACTION_FILE, {
    '../pluginRuntime': RT, './_common': COMMON,
    '../pluginHttp': stubModule, '../pluginCredentials': CREDS
  }).regAll((name, fn) => { H[name] = fn })
  const fDb = fakeDb()
  const fCtx = (payload, user) => ({ payload: payload || {}, user: user === undefined ? { uid: 'u_f', botAppId: 'APP_F' } : user, coll: fDb.collection.bind(fDb) })

  const noLogin = await Promise.all(['get', 'set', 'test'].map(a => H['plugin/runtime/credential/' + a](fCtx({}, null))))
  ok('F1 三个新 action 未登录一律 401（入口与 handler 双层门控）',
    noLogin.every(r => r.ok === false && r.code === 401))

  const f1 = await H['plugin/runtime/credential/set'](fCtx({ values: { showapiAppKey: KEY } }))
  const f2 = await H['plugin/runtime/credential/get'](fCtx())
  ok('F2 set 保存 + get 只回掩码，明文不出现在响应里',
    f1.ok && f1.data.persisted === true && f2.ok &&
    f2.data.fields[0].mask === CREDS.maskKey(KEY) && JSON.stringify(f2.data).indexOf(KEY) < 0)

  const f3 = await H['plugin/runtime/credential/set'](fCtx({ values: { showapiAppKey: '' } }))
  const f4 = await H['plugin/runtime/credential/set'](fCtx({ clear: ['showapiAppKey'] }))
  ok('F3 留空不修改 / 显式 clear 才清空，且 message 逐字说明',
    f3.ok && f3.data.changed.length === 0 && f4.ok && f4.data.cleared.indexOf('showapiAppKey') >= 0 &&
    f4.data.configured === false)

  const beforeF = spy.calls.length
  const f5 = await H['plugin/runtime/credential/test'](fCtx())
  ok('F4 没保存 AppKey → 400 且真的没发自检请求（fail-closed）',
    f5.ok === false && f5.code === 400 && /尚未保存/.test(f5.message) && spy.calls.length === beforeF)

  await H['plugin/runtime/credential/set'](fCtx({ values: { showapiAppKey: KEY } }))
  spy.next = { ok: false, error: { code: 'HTTP_TIMEOUT', message: '上游请求超时' } }
  const f6 = await H['plugin/runtime/credential/test'](fCtx())
  ok('F5 自检网络失败 → 502 且逐字回原因，不冒充连通成功',
    f6.ok === false && f6.code === 502 && /上游请求超时/.test(f6.message) && spy.calls.length === beforeF + 1)

  spy.next = { ok: true, data: { showapi_res_code: -1004, showapi_res_error: 'appKey err', showapi_res_body: {} }, bytes: 80, ms: 21 }
  const f7 = await H['plugin/runtime/credential/test'](fCtx())
  ok('F6 自检拿到 -1004 → 502 且逐字回 appKey err',
    f7.ok === false && f7.code === 502 && /-1004/.test(f7.message) && /appKey err/.test(f7.message))

  spy.next = { ok: true, bytes: 1234, ms: 42, data: envelope({ '蛋奶豆制品': { '蛋类': ['鸡蛋'] },
    '肉类': { '猪': ['五花肉'] }, remark: '查询成功!', ret_code: '0' }) }
  const f8 = await H['plugin/runtime/credential/test'](fCtx())
  ok('F7 自检成功 → 真统计一级分类数、真调 /1164-2，且不回明文 Key',
    f8.ok && f8.data.checked === true && f8.data.categoryCount === 2 && f8.data.path === '/1164-2' &&
    spy.calls[spy.calls.length - 1].appKey === KEY && JSON.stringify(f8).indexOf(KEY) < 0,
    f8.data)

  ok('F8 入口鉴权层 PUBLIC 白名单不含任何 plugin/runtime/*（含新增三个）',
    require(path.join(ROOT, 'server/src/actions/index')).PUBLIC.every(a => a.indexOf('plugin/runtime/') < 0))

  /* ── G. 变异翻红 ── */
  section('G. 变异（逐字替换后真跑，必须翻红）')
  // M1 域名白名单被毁
  {
    const v = loadModule(replaceOnce(SRC.http,
      'if (!HOST_RE.test(host) || allowHosts.indexOf(host) < 0) {',
      'if (!HOST_RE.test(host) || false) {', 'M1 域名白名单'), path.join(ROOT, P.http), {})
    const before = seen.length
    const r = await v.requestJson(Object.assign(baseHttp({}), { host: '127.0.0.1', allowHosts: ['example.invalid'] }))
    ok('M1 去掉域名白名单 → 任意 host 真被请求（翻红）', r.ok === true && seen.length === before + 1); m++
  }
  // M2 凭据不再注入
  {
    const v = loadModule(replaceOnce(SRC.http,
      'if (opt.appKey) query.appKey = String(opt.appKey)',
      'if (false) query.appKey = String(opt.appKey)', 'M2 凭据不注入'), path.join(ROOT, P.http), {})
    const before = seen.length
    const r = await v.requestJson(baseHttp({ mode: 'ok' }))
    ok('M2 不注入 appKey → 上游收不到凭据（翻红）',
      r.ok === true && seen.length === before + 1 && !/appKey=/.test(seen[seen.length - 1].url)); m++
  }
  // M3 路径白名单被毁
  {
    const v = loadModule(replaceOnce(SRC.http,
      "if (!PATH_RE.test(pathName) || pathName.indexOf('..') >= 0 || allowPaths.indexOf(pathName) < 0) {",
      'if (false) {', 'M3 路径白名单'), path.join(ROOT, P.http), {})
    const before = seen.length
    const r = await v.requestJson(Object.assign(baseHttp({}), { path: '/admin/secret' }))
    ok('M3 去掉路径白名单 → 越界路径真被请求（翻红）',
      r.ok === true && seen.length === before + 1 && seen[seen.length - 1].url.indexOf('/admin/secret') >= 0); m++
  }
  // M4 系统错误码门控被毁
  {
    const v = loadModule(replaceOnce(SRC.entry,
      'if (Number(env.showapi_res_code) !== 0) {', 'if (false) {', 'M4 忽略系统错误码'),
      path.join(ROOT, P.entry), {})
    const r = await v.run({ dish: '佛跳墙' }, ctxOf(okResponder(
      { showapi_res_code: -1004, showapi_res_error: 'appKey err', showapi_res_body: {} })))
    ok('M4 忽略 -1004 → 不再逐字回 SHOWAPI_RES_CODE（翻红）', r.ok === true || r.error.code !== 'SHOWAPI_RES_CODE'); m++
  }
  // M5 0 命中编造成成功
  {
    const v = loadModule(replaceOnce(SRC.entry,
      "      return declineErr('SHOWAPI_NOT_FOUND', 'ShowAPI 菜谱大全未收录「' + dish + '」（上游返回 0 条）', explicit)",
      "      return { ok: true, data: { schema: SCHEMA, dish: dish, replyText: '编造的菜谱' } }",
      'M5 0 命中编造'), path.join(ROOT, P.entry), {})
    const r = await v.run({ dish: '佛跳墙' }, ctxOf(okResponder(envelope(emptyBody()))))
    ok('M5 0 命中被包装成成功 → 不编造判据翻红', r.ok === true && !!r.data.replyText); m++
  }
  // M6 ylUnit 补「适量」
  {
    const v = loadModule(replaceOnce(SRC.entry,
      "String((x.ylUnit == null ? '' : x.ylUnit)).trim() || '上游未标注用量'",
      "'适量'", 'M6 编造用量'), path.join(ROOT, P.entry), {})
    const r = await v.run({ dish: '爆浆鸡蛋' }, ctxOf(okResponder(BURST_EGG)))
    ok('M6 ylUnit 为空时补「适量」→ 不编造判据翻红',
      r.ok && r.data.ingredients.every(i => i.amount === '适量')); m++
  }
  // M7 编造图片
  {
    const v = loadModule(replaceOnce(SRC.entry,
      "source: 'none', asset: '', mime: '', dataUrl: '', alt: '',",
      "source: 'local-asset', asset: 'placeholder.svg', mime: 'image/svg+xml', dataUrl: 'data:image/svg+xml;base64,FAKE', alt: '',",
      'M7 编造图片'), path.join(ROOT, P.entry), {})
    const r = await v.run({ dish: '黄金鸡蛋盅' }, ctxOf(okResponder(GOLDEN_EGG)))
    ok('M7 编造图片 → 图片恒 none 判据翻红',
      r.ok && r.data.image.source !== 'none' && !!r.data.image.dataUrl); m++
  }
  // M8 decline 标记恒 false
  {
    const v = loadModule(replaceOnce(SRC.entry,
      "data: { decline: !explicit, available: [] }", "data: { decline: false, available: [] }",
      'M8 永不放行'), path.join(ROOT, P.entry), {})
    const r = await v.run({ dish: '佛跳墙' }, ctxOf(okResponder(envelope(emptyBody()))))
    ok('M8 decline 恒 false → 裸菜名 0 命中会劫持聊天（翻红）',
      !r.ok && r.data.decline === false); m++
  }
  // M9 桥接层不认 decline
  {
    const v = loadModule(replaceOnce(SRC.bridge,
      'if (envelope && envelope.ok === false && envelope.data && envelope.data.decline === true) {',
      'if (false) {', 'M9 桥接不放行'), path.join(ROOT, P.bridge), {})
    const stub = stubHttp(okResponder(envelope(emptyBody())))
    const r = await v.resolve(eDb(), '佛跳墙', ctx, eOpts(stub))
    ok('M9 桥接层忽略 decline → 闲聊被插件错误回复劫持（翻红）',
      r.claimed === true && /插件查询失败|未收录/.test(r.content)); m++
  }
  // M10 凭据明文回传
  {
    const v = loadModule(replaceOnce(SRC.creds,
      "mask: f.secret ? maskKey(raw) : ''", "mask: f.secret ? raw : ''", 'M10 明文回传'),
      path.join(ROOT, P.creds), {})
    const view = v.publicView({ values: { showapiAppKey: KEY } }, uA)
    ok('M10 publicView 回传明文 → 只回掩码判据翻红',
      view.fields[0].mask === KEY && JSON.stringify(view).indexOf(KEY) >= 0); m++
  }
  // M11 claim 停用词被毁
  {
    const v = loadModule(replaceOnce(SRC.entry,
      'return !STOP_WORDS.some(w => dish.indexOf(w) >= 0)', 'return true', 'M11 停用词'),
      path.join(ROOT, P.entry), {})
    ok('M11 去掉停用词 → 「你好」被认领（翻红）', v.claim('你好') === true && v.claim('今天吃什么') === true); m++
  }
  // M12 自检无 key 仍发请求
  {
    const spy2 = { calls: [] }
    const stub2 = { requestJson: async o => { spy2.calls.push(o); return { ok: true, data: envelope({ ret_code: '0' }), bytes: 1, ms: 1 } } }
    const H2 = {}
    loadModule(replaceOnce(SRC.action,
      "if (!key) return fail('尚未保存 ShowAPI AppKey：请先在「在线数据源」填入并保存，再检查连通', 400)",
      "if (!key) { /* 变异：跳过 fail-closed */ }", 'M12 无 key 仍发请求'), ACTION_FILE, {
      '../pluginRuntime': RT, './_common': COMMON,
      '../pluginHttp': stub2, '../pluginCredentials': CREDS
    }).regAll((name, fn) => { H2[name] = fn })
    const db2 = fakeDb()
    const r = await H2['plugin/runtime/credential/test']({ payload: {},
      user: { uid: 'u_x', botAppId: 'APP_X' }, coll: db2.collection.bind(db2) })
    ok('M12 无 AppKey 也发自检请求 → fail-closed 判据翻红',
      spy2.calls.length === 1 && spy2.calls[0].appKey === '' && r.ok === true); m++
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
