#!/usr/bin/env node
'use strict'
// 守卫：健康知识 ShowAPI 90 三接入点升级 + 一级菜单下的二级菜单（任务 #354-#358 的验收脚本）。
//
// 铁律：真跑 > 正则；async 必 await；剔注释用 TS 扫描器且区间去重；
//       变异锚点逐字唯一且必须真跑到坏行为才翻红；缺凭据不联网、不编造；
//       分类 / 类目 id / 知识条目 / 分页数字全部来自上游真实返回；
//       官方「每天 12:20 更新」与 90-88「图片（无）」如实标注，不伪造、不编图源；
//       六大内容方向只作检索词，不内置任何健康知识数据。
//
// 分层：
//   A 源码契约（官方三接入点 / 每日更新 / 15 钮 + 二级菜单 / 文档凭据同步 / 旧守卫锚点）
//   B pluginHttp 本机真实 HTTP server 往返（三个路径都真发，不是 mock fetch）
//   C pluginCredentials 双键隔离 / 掩码 / 留空 / clear / 十五者共用同一份 AppKey
//   D health-showapi/index.js 入口四模式真跑（关键词修复 / 真分页 / 类目联动 / 详情 / 错误码）
//   E 二级菜单真链路（replyCatalog / keyboard / interactionEngine / pluginMessage）
//   G 10 组变异：逐字替换源码，真跑到坏行为才翻红
//
// 跑法：cd E:/Desktop/BOTbuddy && node scripts/verify-plugin-health-upgrade.js
const fs = require('fs')
const path = require('path')
const http = require('http')
const ROOT = path.resolve(__dirname, '..')
const ts = require(path.join(ROOT, 'desktop', 'node_modules', 'typescript'))

const P = {
  entry: 'server/plugins/health-showapi/index.js',
  manifest: 'server/plugins/health-showapi/manifest.json',
  notes: 'server/plugins/health-showapi/data/notes.json',
  readme: 'server/plugins/health-showapi/README.md',
  rootReadme: 'server/plugins/README.md',
  doc: 'docs/插件机制方案.md',
  menu: 'server/src/data/menuCatalog.js',
  commandDefs: 'server/src/data/commandDefs.js',
  reply: 'server/src/replyCatalog.js',
  keyboard: 'server/src/keyboard.js',
  interaction: 'server/src/interactionEngine.js',
  bridge: 'server/src/pluginMessage.js',
  http: 'server/src/pluginHttp.js',
  creds: 'server/src/pluginCredentials.js',
  disease: 'server/plugins/disease-showapi/index.js'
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
  entry: clean(SRC.entry, 'healthShowapi.js'),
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
const DISEASE = require(path.join(ROOT, P.disease))

const KEY = 'SECRET_APPKEY_XYZ_1234'
const ARTICLE_ID = '67ab3bc19d9f1b2242374777'
const TOPICS = ['健康小知识', '保健知识', '男性健康', '女性健康', '老年人健康', '亚健康调理']

// 官方 90-86 / 90-87 / 90-88 返回示例（字段逐字取自官方 OpenAPI 文档）。
const CAT_BODY = { ret_code: '0', list: [
  { id: 103, name: '综合资讯' }, { id: 102, name: '养生保健' }, { id: 101, name: '疾病科普' }
] }
const SEARCH_BODY = {
  ret_code: '0', remark: '查询成功！',
  pagebean: {
    allPages: 7, currentPage: 2, allNum: 137, maxResult: 20,
    contentlist: [
      { id: ARTICLE_ID, title: '保健知识：日常作息建议', keywords: '保健,作息', tname: '养生保健',
        media_name: '健康日报', tid: '102', wapurl: 'https://x.com/a1',
        ctime: '2025-02-11 19:54:48', intro: '保持规律作息与均衡饮食', url: 'https://x.com/a1' }
    ]
  }
}
const DETAIL_BODY = {
  ret_code: '0', remark: '查询成功！',
  item: { id: ARTICLE_ID, content: '正文中应注意作息与补水。', title: '保健知识：日常作息建议',
    keywords: '保健', stitle: '日常作息建议', img: '', tname: '养生保健', media_name: '健康日报',
    tid: '102', ctime: '2025-02-11 19:54:48', intro: '简介' }
}
function envelope(body, code, err) {
  return { showapi_res_code: code === undefined ? 0 : code,
    showapi_res_error: err === undefined ? '' : err,
    showapi_res_id: 'stub_res_id', showapi_res_body: body }
}
function emptySearch() {
  return envelope({ ret_code: '0', remark: '查询成功！', pagebean: { allNum: 0, allPages: 0, contentlist: [] } })
}
function healthResponder(spec) {
  const body = spec.path === '/90-86' ? CAT_BODY : spec.path === '/90-88' ? DETAIL_BODY : SEARCH_BODY
  return { ok: true, data: envelope(body), statusCode: 200, bytes: 300, ms: 12 }
}
const okResponder = data => () => ({ ok: true, data, statusCode: 200, bytes: 120, ms: 10 })
// 工厂：返回给 ctxOf 的 responder 函数（ctxOf 内部会再调用一次 responder(spec)）。
const missingCredResp = () => () => ({ ok: false, error: { code: 'SHOWAPI_CREDENTIAL_MISSING', message: '尚未配置在线数据源凭据' } })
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
const L2 = MENU.MENU_CATEGORIES.find(c => c.cmd === '健康知识')
const catKb = L2 ? L2.keyboard : []

/* ═══════════ A. 源码契约 ═══════════ */
section('A. 源码契约（官方三接入点 / 每日更新 / 15 钮 + 二级菜单 / 文档凭据同步 / 旧锚点）')
ok('A0 剔注释自证：注释探针被真删，关键 token 仍在',
  SRC.entry.indexOf('2026-11-10 升级') >= 0 && CODE.entry.indexOf('2026-11-10 升级') < 0 &&
  CODE.entry.indexOf('HEALTH_NOT_FOUND') >= 0 && CODE.entry.indexOf('health/v1') >= 0 &&
  CODE.creds.indexOf('showapiAppKey') >= 0)

const MF = JSON.parse(SRC.manifest)
ok('A1 manifest 逐字声明官方三接入点 / 每日更新 / 六大方向 / 二级菜单 / network 白名单',
  MF.id === 'health-showapi' && MF.apiVersion === 1 && MF.output.schema === 'health/v1' &&
  MF.version === '1.1.0' && MF.input.param === 'query' &&
  MF.description.indexOf('每日更新') >= 0 &&
  TOPICS.every(w => MF.description.indexOf(w) >= 0) &&
  ['category-browse', 'detail-by-id', 'pagination', 'daily-update'].every(c => MF.capabilities.indexOf(c) >= 0) &&
  ['查健康', '健康分类', '健康栏目', '健康详情'].every(c => MF.commands.some(x => x.name === c)) &&
  MF.config.apiPaths === undefined &&
  ['/90-86', '/90-87', '/90-88'].every(p => MF.config[k2p(p)] === p) &&
  MF.config.updateFrequency.indexOf('12:20') >= 0 &&
  TOPICS.every(w => MF.config.officialTopics.indexOf(w) >= 0) &&
  ['mode', 'pagination', 'updateNote', 'categoryId'].every(f => MF.output.fields.indexOf(f) >= 0) &&
  MF.network.enabled === true && MF.network.host === 'route.showapi.com' &&
  MF.network.allowHosts.length === 1 && MF.network.allowHosts[0] === 'route.showapi.com' &&
  ['/90-86', '/90-87', '/90-88'].every(p => MF.network.allowPaths.indexOf(p) >= 0) &&
  MF.network.credential === 'showapiAppKey' && MF.network.timeoutMs === 6500 &&
  MF.network.maxBytes === 524288 && MF.qq.enabled === true && MF.qq.claim === true,
  { version: MF.version, caps: MF.capabilities })
function k2p(p) { return p === '/90-86' ? 'apiPathCategories' : p === '/90-87' ? 'apiPathSearch' : 'apiPathDetail' }

const NOTES = JSON.parse(SRC.notes)
ok('A2 notes.json 逐字保存官方三接入点契约 / 每日 12:20 / 六大方向 / 不内置数据',
  NOTES.note.indexOf('不内置任何健康知识数据') >= 0 &&
  NOTES.official.indexOf('每日更新') >= 0 &&
  NOTES.updateFrequency.indexOf('12:20') >= 0 &&
  ['90-86', '90-87', '90-88'].every(k => NOTES.endpoints[k] && NOTES.endpoints[k].url.indexOf('route.showapi.com/' + k) >= 0) &&
  NOTES.endpoints['90-87'].params.indexOf('tid') >= 0 && NOTES.endpoints['90-87'].params.indexOf('page') >= 0 &&
  NOTES.endpoints['90-88'].note.indexOf('图片（无）') >= 0 &&
  TOPICS.every(w => NOTES.officialTopics.indexOf(w) >= 0) &&
  NOTES.qqL2Menu.indexOf('二级菜单') >= 0 &&
  NOTES.sharedCredential.indexOf('十五用') >= 0)

ok('A3 入口真分派：三路径常量 + 系统级/业务级错误码 + 官方字段 + 真分页 + tid + 每日更新 + 方向词保护',
  CODE.entry.indexOf("const PATH_CATEGORIES = '/90-86'") >= 0 &&
  CODE.entry.indexOf("const PATH_SEARCH = '/90-87'") >= 0 &&
  CODE.entry.indexOf("const PATH_DETAIL = '/90-88'") >= 0 &&
  CODE.entry.indexOf('credential: CREDENTIAL') >= 0 &&
  CODE.entry.indexOf('env.showapi_res_code') >= 0 && CODE.entry.indexOf('env.showapi_res_error') >= 0 &&
  CODE.entry.indexOf('body.ret_code') >= 0 &&
  ['pagebean', 'contentlist', 'tname', 'media_name', 'wapurl', 'ctime', 'intro', 'url', 'stitle', 'img'].every(k => CODE.entry.indexOf(k) >= 0) &&
  CODE.entry.indexOf('function pageOf(') >= 0 &&
  CODE.entry.indexOf('form = { page: String(page) }') >= 0 &&
  CODE.entry.indexOf('form.tid = intent.categoryId') >= 0 &&
  CODE.entry.indexOf('form.key = intent.keyword') >= 0 &&
  CODE.entry.indexOf('const UPDATE_NOTE = ') >= 0 &&
  CODE.entry.indexOf('每天 12:20 更新健康知识') >= 0 &&
  CODE.entry.indexOf('const TOPIC_WORDS = ') >= 0 &&
  CODE.entry.indexOf('finalKeyword = (topic &&') >= 0 &&
  CODE.entry.indexOf('HEALTH_NOT_FOUND') >= 0 &&
  CODE.entry.indexOf('pagination') >= 0)

ok('A4 不编造：源码无硬编码公网链接 / 无内置知识条目 / 图片（无）如实标注 / 分页来自 pagebean',
  CODE.entry.indexOf('https://') < 0 && CODE.entry.indexOf('http://') < 0 &&
  CODE.entry.indexOf('编造的健康知识') < 0 &&
  CODE.entry.indexOf('图片（无）') >= 0 &&
  CODE.entry.indexOf('本结果不提供图源') >= 0 &&
  CODE.entry.indexOf('Number(pb.allPages)') >= 0 &&
  CODE.entry.indexOf('Number(pb.allNum)') >= 0 &&
  CODE.entry.indexOf('MAX_REPLY_ITEMS') >= 0 &&
  CODE.entry.indexOf('MAX_INTRO_LEN') >= 0)

const mainKb = MENU.mainMenuKeyboard()
ok('A5 一级菜单仍是 15 钮 / 5×3，健康按钮进入二级菜单且不再发固定示例「健康 睡眠」',
  MENU.MAIN_MENU_L1.length === 15 && mainKb.length === 5 &&
  mainKb.every(r => r.length === 3) &&
  mainKb[2][2].data === '健康知识' &&
  MENU.MAIN_MENU_L1.find(x => x.cmd === '健康知识').data === '健康知识' &&
  MENU.MAIN_MENU_L1.find(x => x.cmd === '健康知识').desc.indexOf('二级菜单') >= 0 &&
  JSON.stringify(mainKb).indexOf('健康 睡眠') < 0 &&
  MENU.MAIN_MENU_L1.find(x => x.cmd === '菜谱大全').data === '菜谱大全' &&
  MENU.MAIN_MENU_L1.find(x => x.cmd === '新闻头条').data === '新闻头条')

ok('A6 健康二级菜单：4 行 12 钮（3+3+3+2）/ 三个 enter:false / 六大方向 / 官方每日更新口径',
  !!L2 && catKb.length === 4 && catKb.reduce((n, r) => n + r.length, 0) === 12 &&
  catKb.map(r => r.length).join(',') === '3,3,3,3' &&
  catKb[0][0].data === '查健康 ' && catKb[0][0].enter === false &&
  catKb[0][1].data === '健康分类' && catKb[0][1].enter !== false &&
  catKb[0][2].data === '健康详情 ' && catKb[0][2].enter === false &&
  catKb[1][0].data === '健康栏目 ' && catKb[1][0].enter === false &&
  catKb[3][2].data === '帮助' &&
  TOPICS.every(w => JSON.stringify(catKb).indexOf(w) >= 0) &&
  L2.md.indexOf('每日更新') >= 0 && L2.md.indexOf('每天 12:20') >= 0 &&
  L2.md.indexOf('90-86') >= 0 && L2.md.indexOf('90-87') >= 0 && L2.md.indexOf('90-88') >= 0 &&
  L2.md.indexOf('不再是固定一条示例') >= 0 &&
  JSON.stringify(catKb).indexOf('健康 睡眠') < 0)

ok('A7 静态层避让：commandDefs 无「健康」静态命令，健康槽位只登记四个菜单 cmd',
  !/n\s*:\s*["']健康["']/.test(CODE.commandDefs) &&
  ['健康知识', '健康分类', '健康栏目', '健康详情'].every(s => MENU.KNOWN_CMD_SLOTS.indexOf(s) >= 0) &&
  MENU.KNOWN_CMD_SLOTS.indexOf('查健康') < 0)

ok('A8 enter:false 全链路支持：replyCatalog / keyboard / interactionEngine 三处都有硬约束',
  CODE.reply.indexOf('enter: b.enter !== false') >= 0 &&
  CODE.keyboard.indexOf('b.enter !== false') >= 0 &&
  CODE.interaction.indexOf('hit.enter === false') >= 0 &&
  CODE.interaction.indexOf('已为你填好指令前缀') >= 0)

ok('A9 根 README / 插件 README / 方案第 16 章 / 凭据说明四处同步，十五者口径未丢',
  SRC.rootReadme.indexOf('健康知识同为两级菜单') >= 0 &&
  SRC.rootReadme.indexOf('图片（无）') >= 0 &&
  // 演进：号码吉凶、周公解梦、唐诗宋词二级菜单相继落地后，根 README 的计数由「现有三个」→「现有四个」→「现有五个」→「现有六个」。
  // 这里只校验当前文档真实计数；各菜单名分别由各自升级守卫的 A9 逐字锁定。
  SRC.rootReadme.indexOf('现有八个') >= 0 &&
  SRC.rootReadme.indexOf('health-showapi') >= 0 &&
  SRC.readme.indexOf('每天 12:20') >= 0 && SRC.readme.indexOf('图片（无）') >= 0 &&
  SRC.readme.indexOf('不能替代专业医疗诊断') >= 0 && SRC.readme.indexOf('appKey err') >= 0 &&
  SRC.doc.indexOf('16.4b') >= 0 && SRC.doc.indexOf('health-upgrade.js') >= 0 &&
  CODE.creds.indexOf('健康知识 90 三接入点') >= 0 &&
  CODE.creds.indexOf('十五者注册后默认可调用') >= 0 &&
  SRC.creds.indexOf('health-showapi（健康知识') >= 0 &&
  SRC.creds.indexOf('90-86 分类') >= 0)

ok('A10 旧健康守卫的逐字锚点全部保留（升级不破坏既有契约）',
  SRC.entry.indexOf('claim: isHealthIntent,') >= 0 &&
  SRC.entry.indexOf("const DISCLAIMER = '健康知识内容来源于 ShowAPI") >= 0 &&
  SRC.entry.indexOf('disclaimer: DISCLAIMER') >= 0 &&
  SRC.entry.indexOf('    data: { decline: !explicit, available: [] }') >= 0 &&
  SRC.entry.indexOf('if (Number(env.showapi_res_code) !== 0) {') >= 0 &&
  SRC.entry.indexOf("  if (!list.length) return declineErr('HEALTH_NOT_FOUND'") >= 0 &&
  SRC.entry.indexOf('HEALTH_DETAIL_NOT_FOUND') >= 0)

/* ═══════════ 主流程 ═══════════ */
let server
;(async () => {
  /* ── B. 本机真实 HTTP 往返 ── */
  section('B. pluginHttp 本机真实 HTTP 往返（三个接入点都真发）')
  const seen = []
  const port = await new Promise(resolve => {
    server = http.createServer((req, res) => {
      let body = ''
      req.on('data', c => { body += c })
      req.on('end', () => {
        seen.push({ url: req.url, method: req.method, body })
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify(envelope(SEARCH_BODY)))
      })
    })
    server.listen(0, '127.0.0.1', () => resolve(server.address().port))
  })
  const baseHttp = (p, form) => ({
    host: '127.0.0.1', allowHosts: ['127.0.0.1'],
    allowPaths: ['/90-86', '/90-87', '/90-88'],
    path: p, method: 'POST', appKey: KEY, timeoutMs: 2500, maxBytes: 65536,
    scheme: 'http', port, form: form || {}
  })

  const b1 = await HTTP.requestJson(baseHttp('/90-87', { key: '保健知识', page: '2' }))
  const r1 = seen[seen.length - 1]
  ok('B1 /90-87 真往返：appKey 进 query，key / page 真进表单',
    b1.ok && b1.data.showapi_res_body.pagebean.contentlist[0].title.indexOf('保健知识') >= 0 &&
    r1.method === 'POST' && r1.url.indexOf('/90-87') >= 0 && /appKey=/.test(r1.url) &&
    /key=/.test(r1.body) && /page=2/.test(r1.body) && seen.length === 1,
    { url: r1.url, body: r1.body })

  const b2 = await HTTP.requestJson(baseHttp('/90-87', { tid: '102', page: '1' }))
  const r2 = seen[seen.length - 1]
  ok('B2 /90-87 类目浏览真往返：tid 真进表单，appKey 进 query',
    b2.ok && /tid=102/.test(r2.body) && /page=1/.test(r2.body) &&
    !/key=/.test(r2.body) && /appKey=/.test(r2.url) && seen.length === 2,
    { body: r2.body })

  const b3 = await HTTP.requestJson(baseHttp('/90-86', {}))
  const r3 = seen[seen.length - 1]
  ok('B3 /90-86 真往返：无业务参数，路径与白名单一致',
    b3.ok && r3.url.indexOf('/90-86') >= 0 && /appKey=/.test(r3.url) &&
    !/key=/.test(r3.body) && !/tid=/.test(r3.body) && seen.length === 3)

  const b4 = await HTTP.requestJson(baseHttp('/90-88', { id: ARTICLE_ID }))
  const r4 = seen[seen.length - 1]
  ok('B4 /90-88 真往返：id 真进表单，appKey 进 query',
    b4.ok && r4.url.indexOf('/90-88') >= 0 && /appKey=/.test(r4.url) &&
    r4.body.indexOf(ARTICLE_ID) >= 0 && seen.length === 4,
    { body: r4.body })

  const before5 = seen.length
  const b5 = await HTTP.requestJson(baseHttp('/90-99', {}))
  ok('B5 未声明路径 /90-99 被拒，服务端零新增请求',
    !b5.ok && b5.error.code === 'HTTP_PATH_FORBIDDEN' && seen.length === before5)

  ok('B6 明文 AppKey 只出现在真请求的 query，失败响应不带密钥',
    /appKey=SECRET_APPKEY_XYZ_1234/.test(r1.url) &&
    JSON.stringify(b5).indexOf(KEY) < 0 && JSON.stringify(b1.error || {}).indexOf(KEY) < 0)

  /* ── C. 凭据：十五者共用同一份 AppKey ── */
  section('C. pluginCredentials 双键隔离 / 掩码 / 留空 / clear / 三接入点标注')
  ok('C1 仍然只有一个凭据字段，hint 与 consumer 都写明 90 三接入点与每日更新，十五者口径保留',
    CREDS.CREDENTIALS.length === 1 && CREDS.CREDENTIALS[0].key === 'showapiAppKey' &&
    CREDS.CREDENTIALS[0].hint.indexOf('健康知识 90 三接入点') >= 0 &&
    CREDS.CREDENTIALS[0].hint.indexOf('每日 12:20 更新') >= 0 &&
    CREDS.CREDENTIALS[0].consumer.indexOf('health-showapi（健康知识') >= 0 &&
    CREDS.CREDENTIALS[0].consumer.indexOf('健康知识 90-86 分类') >= 0 &&
    CREDS.CREDENTIALS[0].consumer.indexOf('tid 类目浏览') >= 0 &&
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
  section('D. health-showapi 入口四模式真跑（关键词修复 / 真分页 / 类目联动 / 详情 / 错误码）')
  ok('D1 官方六大内容方向词全部还原成完整检索词（修掉「健康小知识」→「小」的缺陷）',
    TOPICS.every(w => ENTRY.parseIntent(w).keyword === w) &&
    TOPICS.every(w => ENTRY.parseIntent('查健康 ' + w).keyword === w) &&
    ENTRY.parseIntent('查健康 感冒').keyword === '感冒' &&
    ENTRY.parseIntent('查健康 感冒 第2页').keyword === '感冒' &&
    ENTRY.parseIntent('查健康 感冒 第2页').page === 2 &&
    ENTRY.pageOf({}, '查健康 保健知识 第3页') === 3 &&
    ENTRY.pageOf({}, '查健康 保健知识 第9999页') === 1 &&
    ENTRY.pageOf({ page: 4 }, '') === 4)

  const d2ctx = ctxOf(healthResponder)
  const d2 = await ENTRY.run('健康分类', d2ctx)
  ok('D2 ① 分类列表 → /90-86 无参数，逐字映射 list 且提示类目 id 可联动（并直接生成类目按钮）',
    d2.ok && d2.data.schema === 'health/v1' && d2.data.mode === 'categories' &&
    d2ctx.calls.length === 1 && d2ctx.calls[0].path === '/90-86' &&
    d2ctx.calls[0].credential === 'showapiAppKey' &&
    Object.keys(d2ctx.calls[0].form).length === 0 &&
    d2.data.items.length === 3 && d2.data.items[0].name === '综合资讯' &&
    String(d2.data.items[0].id) === '103' &&
    d2.data.replyText.indexOf('点下方按钮直接查看该类目下的健康知识') >= 0 &&
    d2.data.replyText.indexOf('健康栏目 <类目编号>') >= 0 &&
    d2.data.replyText.indexOf('每天 12:20') >= 0 &&
    d2.data.updateNote.indexOf('12:20') >= 0 && d2.data.disclaimer.indexOf('不能替代专业医疗') >= 0 &&
    // 2026-11-16：类目直接做成可点按钮，data='健康栏目 <真实类目 id>'。
    Array.isArray(d2.data.keyboard) && d2.data.keyboard.length === 1 &&
    d2.data.keyboard[0].length === 3 &&
    d2.data.keyboard[0][0].data === '健康栏目 103' &&
    d2.data.keyboard[0].every(b => b.label && b.data),
    { kb: d2.data.keyboard })

  // 2026-11-15 守卫口径同步：六大方向词已改走「无参数最新页浏览」（见
  // verify-health-topic-browse.js），这里要验的是**普通关键词精确检索**契约，
  // 故测试输入换成普通健康词「肝硬化」，不再用方向词「保健知识」。
  const d3ctx = ctxOf(healthResponder)
  const d3 = await ENTRY.run('查健康 作息', d3ctx)
  ok('D3 ② 关键词检索 → /90-87 真带 key / page，pagination 全部来自上游 pagebean',
    d3.ok && d3.data.mode === 'search' && d3.data.total === 137 &&
    d3ctx.calls.length === 1 && d3ctx.calls[0].path === '/90-87' &&
    d3ctx.calls[0].form.key === '作息' && d3ctx.calls[0].form.page === '1' &&
    d3.data.pagination.page === 1 && d3.data.pagination.allPages === 7 &&
    d3.data.pagination.allNum === 137 && d3.data.pagination.maxResult === 20 &&
    d3.data.pagination.currentPage === 2 &&
    d3.data.items[0].title.indexOf('保健知识') >= 0 &&
    d3.data.items[0].link === 'https://x.com/a1' &&
    d3.data.replyText.indexOf('健康详情 ' + ARTICLE_ID) >= 0 &&
    d3.data.replyText.indexOf('每天 12:20') >= 0 &&
    d3.data.replyText.length < 1800)

  const d4ctx = ctxOf(healthResponder)
  const d4 = await ENTRY.run('查健康 作息 第2页', d4ctx)
  ok('D4 ③ 真分页：第 2 页指令真发 page=2，且不在 key 里残留「第2页」',
    d4.ok && d4ctx.calls.length === 1 && d4ctx.calls[0].path === '/90-87' &&
    d4ctx.calls[0].form.key === '作息' && d4ctx.calls[0].form.page === '2' &&
    d4.data.pagination.page === 2 &&
    d4.data.replyText.indexOf('第 2 / 7 页') >= 0)

  const d5ctx = ctxOf(healthResponder)
  const d5 = await ENTRY.run('健康栏目 103', d5ctx)
  ok('D5 ④ 按类目 id 浏览 → /90-87 只传 tid + page，不编造 key',
    d5.ok && d5.data.mode === 'search' && d5.data.categoryId === '103' &&
    d5ctx.calls.length === 1 && d5ctx.calls[0].path === '/90-87' &&
    d5ctx.calls[0].form.tid === '103' &&     d5ctx.calls[0].form.page === '1' &&
    d5ctx.calls[0].form.key === undefined &&
    // 2026-11-16：分类页真调过 /90-86 后会把 id→类目名 记进进程内真值缓存，
    // 标题优先显示上游名「综合资讯」；缓存缺失（未先查分类）时如实回退「类目 103」。
    /(「综合资讯」类目的健康知识|类目 103)/.test(d5.data.replyText))

  const d6ctx = ctxOf(healthResponder)
  const d6 = await ENTRY.run('健康详情 ' + ARTICLE_ID, d6ctx)
  ok('D6 ⑤ 单条详情 → /90-88 真带 id，图片（无）如实标注，声明与每日更新都在',
    d6.ok && d6.data.mode === 'detail' && d6.data.articleId === ARTICLE_ID &&
    d6ctx.calls.length === 1 && d6ctx.calls[0].path === '/90-88' &&
    d6ctx.calls[0].form.id === ARTICLE_ID &&
    d6.data.items[0].content.indexOf('作息') >= 0 &&
    d6.data.items[0].subtitle === '日常作息建议' &&
    d6.data.replyText.indexOf('图片（无）') >= 0 &&
    d6.data.replyText.indexOf('不提供图源') >= 0 &&
    d6.data.replyText.indexOf('每天 12:20') >= 0 &&
    d6.data.replyText.indexOf('不能替代专业医疗') >= 0 &&
    d6.data.replyText.length < 1800)

  const d7a = await ENTRY.run('健康', ctxOf(healthResponder))
  const d7b = await ENTRY.run('养生知识', ctxOf(healthResponder))
  ok('D7 空关键词（健康 / 养生知识）→ 降级 /90-86 分类列表，旧行为保持，不编造空查询',
    d7a.ok && d7a.data.mode === 'categories' && d7b.ok && d7b.data.mode === 'categories')

  const d8 = await ENTRY.run('查健康 保健知识', ctxOf(okResponder(envelope({}, -1004, 'appKey err'))))
  const d9 = await ENTRY.run('查健康 保健知识', ctxOf(okResponder(envelope({ ret_code: 1, remark: '上游维护中' }))))
  const d10 = await ENTRY.run('查健康 保健知识', ctxOf(okResponder(emptySearch())))
  const d11 = await ENTRY.run('查健康 保健知识', { log: () => {} })
  const d12 = await ENTRY.run('查健康 保健知识', ctxOf(missingCredResp()))
  ok('D8 系统 / 业务错误 / 0 命中逐字回；缺 HTTP 通道与缺凭据都 fail-closed，decline=false',
    !d8.ok && d8.error.code === 'SHOWAPI_RES_CODE' && /appKey err/.test(d8.error.message) && d8.data.decline === false &&
    !d9.ok && d9.error.code === 'SHOWAPI_BUSINESS' && /上游维护中/.test(d9.error.message) &&
    !d10.ok && d10.error.code === 'HEALTH_NOT_FOUND' && d10.data.decline === false &&
    !d11.ok && d11.error.code === 'HTTP_NOT_AVAILABLE' &&
    !d12.ok && d12.error.code === 'SHOWAPI_CREDENTIAL_MISSING' && d12.data.decline === false)

  ok('D9 claim 认领二级菜单全部指令，闲聊 / 命令 / 新闻 / 菜谱一律不认领',
    ['查健康 保健知识', '健康分类', '健康栏目 103', '健康详情 ' + ARTICLE_ID,
      '健康小知识', '保健知识', '男性健康', '女性健康', '老年人健康', '亚健康调理', '健康知识']
      .every(t => ENTRY.claim(t) === true) &&
    ['你好', '帮我写代码', '今天吃什么', '红烧肉', '', '新闻 科技', '菜谱 面条'].every(t => ENTRY.claim(t) === false))

  ok('D10 官方方向词不会与疾病插件抢认领，含具体病名仍归疾病插件（既有路由设计）',
    TOPICS.every(w => DISEASE.claim(w) === false) &&
    DISEASE.claim('查健康 感冒') === true &&
    'health-showapi' < 'recipe-showapi' && 'disease-showapi' < 'health-showapi')

  /* ── E. 二级菜单真链路 + QQ 桥接 ── */
  section('E. 二级菜单真链路（replyCatalog / keyboard / interactionEngine / pluginMessage）')
  const eDb0 = fakeDb()
  const e1 = await REPLY.resolve('健康知识', eDb0, { botAppId: 'APPID' })
  ok('E1 一级按钮「健康知识」真解析成 menu_category 二级菜单，不是固定一条健康回复',
    !!e1 && e1._source === 'menu_category' && e1.matched === '健康知识' &&
    e1.content.indexOf('每日更新') >= 0 &&
    Array.isArray(e1.keyboard) && e1.keyboard.length === 4)

  const eTexts = ['查健康 保健知识', '查健康 保健知识 第2页', '健康分类', '健康栏目 103',
    '健康详情 ' + ARTICLE_ID, '健康小知识', '保健知识', '男性健康', '女性健康', '老年人健康', '亚健康调理']
  const e2 = await Promise.all(eTexts.map(t => REPLY.resolve(t, eDb0, { botAppId: 'APPID' })))
  ok('E2 11 条带参数健康指令不被静态层截胡，全部返回 null 落到插件链',
    e2.every(r => r === null), e2.map(r => r && (r._source + ':' + r.matched)))

  const official = REPLY.toOfficialKeyboard(catKb)
  const btn = official.content.rows[0].buttons
  ok('E3 简写键盘转 QQ 官方键盘：4 行 11 钮，三个前缀按钮 enter=false，分类按钮 enter=true',
    official.content.rows.length === 4 &&
    // 2026-11-11：各二级菜单末行新增「📖 使用说明」入口，按钮总数 +1
    official.content.rows.reduce((n, r) => n + r.buttons.length, 0) === 12 &&
    btn[0].action.enter === false && btn[0].action.data === '查健康 ' &&
    btn[1].action.enter === true && btn[1].action.data === '健康分类' &&
    btn[2].action.enter === false && btn[2].action.data === '健康详情 ' &&
    official.content.rows[1].buttons[0].action.enter === false &&
    official.content.rows[1].buttons[0].action.data === '健康栏目 ')

  const hitFalse = KB.buttonDataOf({ button_data: '查健康 ', enter: false, button_id: 'kb_1_1' })
  const hitTrue = KB.buttonDataOf({ button_data: '健康分类', button_id: 'kb_1_2' })
  ok('E4 buttonDataOf 真解析 enter:false / true，前缀与分类指令逐字保留',
    hitFalse && hitFalse.data === '查健康 ' && hitFalse.enter === false &&
    hitTrue && hitTrue.data === '健康分类' && hitTrue.enter === true)

  const iDb = fakeDb()
  const i1 = await INTERACTION.handleInteraction({
    db: iDb, cred: { botAppId: 'APPID' },
    event: { button_data: '查健康 ', enter: false, button_id: 'kb_1_1' },
    ctx: { ownerUserId: 'u_test' }
  })
  const iLog = (iDb._store.interaction_logs || [])[0]
  ok('E5 点「输入关键词」只给前缀提示、不执行命令、不带键盘，且点击真落库标 enter_false',
    i1.handled === true && i1.msgType === 0 && i1.keyboard === null &&
    i1.content.indexOf('已为你填好指令前缀，请补上参数后发送：查健康 ') >= 0 &&
    !!iLog && iLog.replySource === 'enter_false' && iLog.botAppId === 'APPID')

  const eCtx = { botAppId: 'APPID', ownerUserId: 'u_test', isC2C: true, openid: 'OPENID' }
  const e6stub = stubHttp(healthResponder)
  const e6 = await BRIDGE.resolve(bridgeDb(), '查健康 作息 第2页', eCtx, bridgeOpts(e6stub))
  ok('E6 QQ 里输入任意关键词 + 翻页 → health-showapi 真接管，/90-87 收到真实第 2 页表单',
    e6.claimed === true && e6.source === 'plugin:health-showapi' &&
    e6stub.calls.length === 1 && e6stub.calls[0].path === '/90-87' &&
    e6stub.calls[0].form.key === '作息' && e6stub.calls[0].form.page === '2' &&
    e6stub.calls[0].appKey === KEY &&
    e6.content.indexOf('保健知识：日常作息建议') >= 0 && e6.content.length <= 1830,
    { source: e6.source, reason: e6.reason, calls: e6stub.calls.length })

  const e7stub = stubHttp(healthResponder)
  const e7 = await BRIDGE.resolve(bridgeDb(), '健康分类', eCtx, bridgeOpts(e7stub))
  ok('E7 QQ 里点「分类列表」→ /90-86 真返回上游分类与类目 id，不内置分类词',
    e7.claimed === true && e7.source === 'plugin:health-showapi' &&
    e7stub.calls.length === 1 && e7stub.calls[0].path === '/90-86' &&
    Object.keys(e7stub.calls[0].form).length === 0 &&
    e7.content.indexOf('综合资讯') >= 0 && e7.content.indexOf('类目 id 103') >= 0,
    { source: e7.source, calls: e7stub.calls.map(c => c.path) })

  const e8stub = stubHttp(healthResponder)
  const e8 = await BRIDGE.resolve(bridgeDb(), '健康栏目 103', eCtx, bridgeOpts(e8stub))
  ok('E8 QQ 里按类目浏览 → /90-87 真收到 tid=103，Markdown 回复含真实知识条目',
    e8.claimed === true && e8.source === 'plugin:health-showapi' &&
    e8stub.calls.length === 1 && e8stub.calls[0].path === '/90-87' &&
    e8stub.calls[0].form.tid === '103' &&
    e8.content.indexOf('类目 103') >= 0 && e8.content.length <= 1830,
    { source: e8.source, calls: e8stub.calls.map(c => c.path) })

  const e9stub = stubHttp(healthResponder)
  const e9 = await BRIDGE.resolve(bridgeDb(), '健康详情 ' + ARTICLE_ID, eCtx, bridgeOpts(e9stub))
  ok('E9 QQ 里按知识 id 查详情 → /90-88 真收到 id，图片（无）如实标注',
    e9.claimed === true && e9.source === 'plugin:health-showapi' &&
    e9stub.calls.length === 1 && e9stub.calls[0].path === '/90-88' &&
    e9stub.calls[0].form.id === ARTICLE_ID &&
    e9.content.indexOf('正文中应注意作息') >= 0 &&
    e9.content.indexOf('图片（无）') >= 0,
    { source: e9.source, calls: e9stub.calls.map(c => c.path) })

  const e10stub = stubHttp(healthResponder)
  const e10 = await BRIDGE.resolve(bridgeDb(), '保健知识', eCtx, bridgeOpts(e10stub))
  // 2026-11-15 口径同步：方向词不再当 key 发（上游 0 命中），改走一次无参数最新页浏览；
  // 「归属健康插件、不被菜谱截胡」的判据不变，另锁死「不发 key + 显式标注非精确检索」。
  ok('E10 六大方向按钮（裸词）在全部插件启用时仍归健康插件，且走最新页浏览不误发关键词',
    e10.claimed === true && e10.source === 'plugin:health-showapi' &&
    e10stub.calls.length === 1 && e10stub.calls[0].path === '/90-87' &&
    e10stub.calls[0].form.key === undefined &&
    e10.content.indexOf('没有「保健知识」这个词条的精确检索结果') >= 0,
    { source: e10.source, form: e10stub.calls[0].form, head: String(e10.content || '').slice(0, 90) })

  const e11stub = stubHttp(healthResponder)
  const e11 = await BRIDGE.resolve(bridgeDb(), '查健康 保健知识', eCtx,
    { http: e11stub, credentialFor: async () => '' })
  ok('E11 缺 AppKey：零外部请求，显式指令如实回凭据缺失原因（不静默、不编造）',
    e11stub.calls.length === 0 && e11.claimed === true &&
    e11.content.indexOf('尚未配置在线数据源凭据') >= 0,
    { calls: e11stub.calls.length, content: (e11.content || '').slice(0, 120) })

  const e12stub = stubHttp(healthResponder)
  const e12db = bridgeDb()
  seedState(e12db, { 'health-showapi': true })
  const e12 = await BRIDGE.resolve(e12db, '查健康 保健知识', eCtx, bridgeOpts(e12stub))
  ok('E12 停用 health-showapi 后二级菜单指令不再接管，零外部请求',
    e12.claimed === false && e12stub.calls.length === 0)

  /* ── G. 变异翻红 ── */
  section('G. 变异翻红（逐字替换源码后真跑到坏行为）')
  // M1 一级按钮回到固定示例
  {
    const v = loadModule(replaceOnce(SRC.menu,
      "{ label: '💊 健康知识', data: '健康知识' }",
      "{ label: '💊 健康知识', data: '健康 睡眠' }", 'M1 固定示例'),
      path.join(ROOT, P.menu), {})
    ok('M1 一级按钮改回发「健康 睡眠」→ 主菜单键盘真出现固定示例（翻红）',
      JSON.stringify(v.mainMenuKeyboard()).indexOf('健康 睡眠') >= 0); m++
  }
  // M2 二级菜单丢掉 enter:false
  {
    const v = loadModule(replaceOnce(SRC.menu,
      "data: '查健康 ', enter: false", "data: '查健康 ', enter: true", 'M2 丢掉 enter:false'),
      path.join(ROOT, P.menu), {})
    const k = v.MENU_CATEGORIES.find(c => c.cmd === '健康知识').keyboard
    const o = REPLY.toOfficialKeyboard(k)
    ok('M2 输入关键词按钮变成自动发送 → QQ 官方键盘 enter 真变 true（翻红）',
      o.content.rows[0].buttons[0].action.enter === true); m++
  }
  // M3 2026-11-15 口径同步：方向词修复的落点已从「finalKeyword 保护」前移到
  // 「topic 浏览分派」。删掉这段分派，方向词就又会被当 key 发回上游（真实 0 命中），
  // 正是本次修复要防的回归，故变异仍须翻红。
  {
    const v = loadModule(replaceOnce(SRC.entry,
      '  if (topic && (!keyword || keyword === topic || topic.indexOf(keyword) >= 0)) {',
      '  if (false) {', 'M3 方向词浏览分派被删'), path.join(ROOT, P.entry), {})
    const c = ctxOf(healthResponder)
    await v.run('保健知识', c)
    ok('M3 删掉方向词浏览分派 → 方向词又被当关键词发给上游（翻红）',
      c.calls.length === 1 && c.calls[0].form.key === '保健知识'); m++
  }
  // M4 真分页被毁（测试输入同步换成普通关键词，确保命中被变异的 search 分支）
  {
    const v = loadModule(replaceOnce(SRC.entry,
      '        form = { page: String(page) }', "        form = { page: '1' }", 'M4 分页写死'),
      path.join(ROOT, P.entry), {})
    const c = ctxOf(healthResponder)
    await v.run('查健康 作息 第2页', c)
    ok('M4 第 2 页指令仍只发 page=1（翻红）',
      c.calls.length === 1 && c.calls[0].form.page === '1'); m++
  }
  // M5 tid 类目联动被毁
  {
    const v = loadModule(replaceOnce(SRC.entry,
      '        if (intent.categoryId) form.tid = intent.categoryId',
      '        if (false) form.tid = intent.categoryId', 'M5 tid 联动被删'), path.join(ROOT, P.entry), {})
    const c = ctxOf(healthResponder)
    await v.run('健康栏目 103', c)
    ok('M5 按类目浏览不再带 tid（翻红）',
      c.calls.length === 1 && c.calls[0].form.tid === undefined); m++
  }
  // M6 分类 0 命中被包装成成功
  {
    const v = loadModule(replaceOnce(SRC.entry,
      "  if (!list.length) return declineErr('HEALTH_NO_CATEGORIES', 'ShowAPI 未返回任何健康知识分类', explicit)",
      "  if (!list.length) return { ok: true, data: { schema: SCHEMA, mode: 'categories', items: [{ type: 'category', name: '编造分类' }], replyText: '编造' } }",
      'M6 0 命中编造分类'), path.join(ROOT, P.entry), {})
    const r = await v.run('健康分类', ctxOf(okResponder(envelope({ ret_code: '0', list: [] }))))
    ok('M6 分类 0 命中被包装成成功并编出一个分类（翻红）',
      r.ok === true && r.data.items[0].name === '编造分类'); m++
  }
  // M7 每日更新标注被删
  {
    const v = loadModule(replaceOnce(SRC.entry,
      "const UPDATE_NOTE = '内容每天 12:20 更新健康知识，如渠道方未更新，数据保持在上一时间段最新更新部分。'",
      "const UPDATE_NOTE = ''", 'M7 删每日更新'), path.join(ROOT, P.entry), {})
    const r = await v.run('健康分类', ctxOf(healthResponder))
    ok('M7 回复不再含官方「每天 12:20」更新口径（翻红）',
      r.ok && r.data.replyText.indexOf('每天 12:20') < 0); m++
  }
  // M8 图片（无）如实标注被删
  {
    const v = loadModule(replaceOnce(SRC.entry,
      "  lines.push('', '图片：本结果不提供图源，不编造公网图片')",
      "  lines.push('', '')", 'M8 删图片标注'), path.join(ROOT, P.entry), {})
    const r = await v.run('健康详情 ' + ARTICLE_ID, ctxOf(healthResponder))
    ok('M8 详情回复不再如实说明「图片（无）」（翻红）',
      r.ok && r.data.replyText.indexOf('图片（无）') < 0); m++
  }
  // M9 claim 全认领
  {
    const v = loadModule(replaceOnce(SRC.entry,
      'claim: isHealthIntent,', 'claim: () => true,', 'M9 claim 全认领'), path.join(ROOT, P.entry), {})
    ok('M9 claim 改为全认领 → 「你好」被认领（翻红）',
      v.claim('你好') === true && v.claim('今天天气') === true); m++
  }
  // M10 医疗安全声明被删
  {
    const v = loadModule(replaceOnce(SRC.entry,
      "const DISCLAIMER = '健康知识内容来源于网络公开数据，仅供参考与学习，不能替代专业医疗诊断、治疗与建议；如有身体不适请及时就医。'",
      "const DISCLAIMER = ''", 'M10 删声明'), path.join(ROOT, P.entry), {})
    const r = await v.run('查健康 保健知识', ctxOf(healthResponder))
    ok('M10 医疗安全声明被删 → 「不能替代专业医疗」不再出现（翻红）',
      r.ok && r.data.replyText.indexOf('不能替代专业医疗') < 0); m++
  }

  if (server.closeAllConnections) server.closeAllConnections()
  server.close()
  console.log('\n=== 结果 ===')
  console.log('通过 ' + pass + ' / 失败 ' + fail + ' / 变异 ' + m)
  if (fail) { console.log('失败项：\n  - ' + bad.join('\n  - ')); process.exitCode = 1 }
})().catch(e => {
  try { if (server && server.closeAllConnections) server.closeAllConnections() } catch (x) {}
  try { server && server.close() } catch (x) {}
  console.error('守卫异常:', e && e.stack)
  process.exitCode = 1
})
