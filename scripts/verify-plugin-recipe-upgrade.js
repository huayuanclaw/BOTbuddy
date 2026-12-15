#!/usr/bin/env node
'use strict'
// 守卫：菜谱大全 1164 三接入点升级 + 一级菜单下的二级菜单（任务 #344-#348 的验收脚本）。
//
// 铁律：真跑 > 正则；async 必 await；剔注释用 TS 扫描器且区间去重；
//       变异锚点逐字唯一且必须真跑到坏行为才翻红；缺凭据不联网、不编造；
//       分类 / 菜谱 / 候选 / 分页数字全部来自上游真实返回，插件不内置任何词表。
//
// 分层：
//   A 源码契约（官方三接入点 / 不编造 / 菜单 15 钮 + 二级菜单 / 文档与凭据同步）
//   B pluginHttp 本机真实 HTTP server 往返（三个路径都真发，不是 mock fetch）
//   C pluginCredentials 双键隔离 / 掩码 / 留空 / clear / 十五者共用同一份 AppKey
//   D recipe-showapi/index.js 入口三模式真跑（检索 + 分页 / 分类树 / 详情 + 错误码）
//   E 二级菜单真链路（replyCatalog / keyboard / interactionEngine / pluginMessage）
//   G 9 组变异：逐字替换源码，真跑到坏行为才翻红
//
// 跑法：cd E:/Desktop/BOTbuddy && node scripts/verify-plugin-recipe-upgrade.js
const fs = require('fs')
const path = require('path')
const http = require('http')
const ROOT = path.resolve(__dirname, '..')
const ts = require(path.join(ROOT, 'desktop', 'node_modules', 'typescript'))

const P = {
  entry: 'server/plugins/recipe-showapi/index.js',
  manifest: 'server/plugins/recipe-showapi/manifest.json',
  notes: 'server/plugins/recipe-showapi/data/notes.json',
  readme: 'server/plugins/recipe-showapi/README.md',
  rootReadme: 'server/plugins/README.md',
  menu: 'server/src/data/menuCatalog.js',
  reply: 'server/src/replyCatalog.js',
  keyboard: 'server/src/keyboard.js',
  interaction: 'server/src/interactionEngine.js',
  bridge: 'server/src/pluginMessage.js',
  runtime: 'server/src/pluginRuntime.js',
  http: 'server/src/pluginHttp.js',
  creds: 'server/src/pluginCredentials.js'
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
  entry: clean(SRC.entry, 'recipeShowapi.js'),
  menu: clean(SRC.menu, 'menuCatalog.js'),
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

const KEY = 'SECRET_APPKEY_XYZ_1234'

// 官方 1164-1 / 1164-4 的 datas[] 字段口径（逐字取自官方文档返回样例）。
const GOLDEN_EGG = {
  id: '5c3dfddfe9b6cc65afc9427e', largeImg: '', cpName: '黄金鸡蛋盅',
  tip: '不要担心南瓜蒸不熟', yl: [
    { ylName: '鸡蛋', ylUnit: '2个' }, { ylName: '贝贝南瓜', ylUnit: '1' },
    { ylName: '虾仁', ylUnit: '' }
  ],
  type_v1: '蛋奶豆制品', des: '这道菜味道清淡，色彩艳丽', ct: '2019-01-15 23:35:59.867',
  smallImg: '', type_v3: '鸡蛋',
  steps: [
    { content: '鲜虾去虾线', orderNum: 1, imgUrl: '' },
    { content: '把南瓜去盖，去瓤', orderNum: 2, imgUrl: '' },
    { content: '放电饭锅蒸5分钟', orderNum: 3, imgUrl: '' }
  ],
  type_v2: '蛋类', type: '蛋奶豆制品 蛋类 鸡蛋'
}
function dishOf(name, id, type) {
  return {
    id: id, cpName: name, des: '上游简介', type: type || '主食 面食',
    yl: [{ ylName: '面粉', ylUnit: '200g' }, { ylName: '水', ylUnit: '' }],
    steps: [{ orderNum: 1, content: '备料' }, { orderNum: 2, content: '下锅' }],
    tip: '', largeImg: '', smallImg: ''
  }
}
// 关键词检索：真实上游多结果 + 真分页字段。
const SEARCH_BODY = {
  datas: [dishOf('面条', 'id_1'), dishOf('阳春面', 'id_2'), dishOf('牛肉面', 'id_3')],
  ret_code: '0', flag: true, remark: '查询成功!', page: 2,
  allNum: 37, msg: '查询成功!', allPage: 8
}
// 分类树：故意放一个「自定义上游分类X」，证明插件不内置分类词表。
const CATEGORY_BODY = {
  '蛋奶豆制品': { '蛋类': ['鸡蛋', '鸭蛋'], '豆制品': ['豆腐'] },
  '自定义上游分类X': { '子类Y': ['三级词Z'] },
  remark: '查询成功', ret_code: '0'
}
function envelope(body, code, err) {
  return {
    showapi_res_code: code === undefined ? 0 : code,
    showapi_res_error: err === undefined ? '' : err,
    showapi_res_body: body
  }
}
function emptyBody() {
  return { datas: [], ret_code: '0', flag: true, allNum: 0, allPage: 1, page: 1, msg: '查询成功!' }
}
function ctxOf(responder) {
  const calls = []
  return {
    calls,
    requestJson: async spec => { calls.push(spec); return responder(spec) },
    log: () => {}
  }
}
const okResponder = data => () => ({ ok: true, data })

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
section('A. 源码契约（三接入点 / 不编造 / 15 钮一级菜单 / 二级菜单 / 文档同步）')
ok('A0 剔注释自证：注释探针被真删，关键 token 仍在',
  SRC.entry.indexOf('不编造原则') >= 0 && CODE.entry.indexOf('不编造原则') < 0 &&
  CODE.entry.indexOf('async run(input, ctx)') >= 0 && CODE.entry.indexOf('categoryGroups') >= 0)

const MF = JSON.parse(SRC.manifest)
const NOTES = JSON.parse(SRC.notes)
ok('A1 manifest 声明官方三接入点 + 能力 / 指令 / 示例 / network 白名单',
  MF.id === 'recipe-showapi' && MF.output.schema === 'recipe/v1' &&
  ['/1164-1', '/1164-2', '/1164-4'].every(p => MF.config.apiPaths.indexOf(p) >= 0 && MF.network.allowPaths.indexOf(p) >= 0) &&
  MF.network.credential === 'showapiAppKey' &&
  ['keyword-search', 'category-browse', 'detail-by-id', 'pagination'].every(c => MF.capabilities.indexOf(c) >= 0) &&
  MF.commands.map(c => c.name).join('|') === '菜谱|菜谱分类|菜谱详情' &&
  MF.input.examples.some(x => x.indexOf('菜谱分类') >= 0) &&
  MF.input.examples.some(x => x.indexOf('第2页') >= 0) &&
  MF.qq.enabled === true && MF.qq.claim === true && MF.qq.description.indexOf('二级菜单') >= 0)

ok('A2 notes.json 逐字保存官方口径、三接入点契约与不编造声明',
  NOTES.official.indexOf('十万多条菜谱数据') >= 0 &&
  NOTES.official.indexOf('按分类或关键词检索') >= 0 &&
  NOTES.official.indexOf('原料/配方及制作流程') >= 0 &&
  ['1164-1', '1164-2', '1164-4'].every(k => NOTES.endpoints[k] && NOTES.endpoints[k].url.indexOf('/' + k) >= 0) &&
  NOTES.endpoints['1164-2'].body.indexOf('动态 key') >= 0 &&
  NOTES.endpoints['1164-2'].body.indexOf('三级') >= 0 &&
  NOTES.endpoints['1164-4'].params.cpName.indexOf('分类关键词') >= 0 &&
  NOTES.endpoints['1164-1'].params.id.indexOf('菜谱标识') >= 0 &&
  NOTES.auth.indexOf('无 secret / 无签名') >= 0 &&
  NOTES.localFallback.indexOf('不编造菜谱或分类') >= 0 &&
  NOTES.imageFields.indexOf('image.source 恒为 none') >= 0 &&
  NOTES.note.indexOf('不内置任何菜谱数据') >= 0)

ok('A3 入口真分派：modeOf / pageOf / categoryGroups / runCategories / runDetail 五个新函数齐全',
  ['function modeOf(', 'function pageOf(', 'function categoryGroups(', 'function categoryReplyText(',
    'async function runCategories(', 'async function runDetail('].every(t => CODE.entry.indexOf(t) >= 0) &&
  ["const API_PATH = '/1164-4'", "const API_PATH_CATEGORY = '/1164-2'",
    "const API_PATH_DETAIL = '/1164-1'", "const SCHEMA_CATEGORIES = 'recipe-categories/v1'"]
    .every(t => CODE.entry.indexOf(t) >= 0) &&
  CODE.entry.indexOf("path: API_PATH_CATEGORY, method: 'POST', credential: CREDENTIAL, form: {}") >= 0 &&
  CODE.entry.indexOf('path: API_PATH_DETAIL') >= 0 &&
  CODE.entry.indexOf('cpName: dish, maxResults: String(PAGE_SIZE), page: String(page)') >= 0)

ok('A4 不编造：分类树只读上游 key、无内置分类词表、无公网图源、无演示菜谱数据',
  CODE.entry.indexOf('Object.keys(body || {})') >= 0 &&
  CODE.entry.indexOf('Object.keys(v)') >= 0 &&
  CODE.entry.indexOf("source: 'none'") >= 0 &&
  !/https?:\/\//.test(CODE.entry) &&
  ['家常菜', '素菜', '粥', '蛋奶豆制品', '热门专题'].every(w => CODE.entry.indexOf(w) < 0) &&
  CODE.entry.indexOf('上游未标注用量') >= 0 &&
  CODE.entry.indexOf('上游未提供三级词') >= 0 &&
  CODE.entry.indexOf("'（上游未提供）'") < 0)

const mainKb = MENU.mainMenuKeyboard()
const flatMain = JSON.stringify(mainKb)
ok('A5 一级菜单仍是 15 钮 / 5×3，菜谱按钮进入二级菜单且不再发固定示例菜名',
  MENU.MAIN_MENU_L1.length === 15 && mainKb.length === 5 &&
  mainKb.every(row => row.length === 3) &&
  mainKb[2][0].data === '菜谱大全' &&
  flatMain.indexOf('红烧肉') < 0 &&
  MENU.MAIN_MENU_L1.find(c => c.title === '菜谱大全').desc.indexOf('二级菜单') >= 0 &&
  ['菜谱大全', '菜谱分类', '菜谱详情'].every(s => MENU.KNOWN_CMD_SLOTS.indexOf(s) >= 0))

const cat = MENU.MENU_CATEGORIES.find(c => c.cmd === '菜谱大全')
const catKb = cat && cat.keyboard
const flatCat = JSON.stringify(catKb || [])
ok('A6 菜谱二级菜单：4 行 11 钮（3+3+3+1）/ 两个 enter:false 前缀 / 分类与详情入口 / 官方十万多条口径',
  !!cat && catKb.length === 4 && catKb.reduce((n, r) => n + r.length, 0) === 11 &&
  catKb[0][0].data === '菜谱 ' && catKb[0][0].enter === false &&
  catKb[0][1].data === '菜谱分类' && catKb[0][1].enter !== false &&
  catKb[0][2].data === '菜谱详情 ' && catKb[0][2].enter === false &&
  catKb[3][1].data === '帮助' &&
  cat.md.indexOf('十万多条菜谱数据') >= 0 &&
  cat.md.indexOf('输入任意菜名关键词') >= 0 &&
  cat.md.indexOf('不再是固定几道示例菜') >= 0 &&
  cat.md.indexOf('1164-2') >= 0 && cat.md.indexOf('1164-4') >= 0 && cat.md.indexOf('1164-1') >= 0 &&
  flatCat.indexOf('红烧肉') < 0)

ok('A7 enter:false 全链路支持：replyCatalog / keyboard / interactionEngine 三处都有硬约束',
  CODE.reply.indexOf('enter: b.enter !== false') >= 0 &&
  CODE.keyboard.indexOf('enter: b ? b.enter !== false : true') >= 0 &&
  CODE.interaction.indexOf('hit.enter === false') >= 0 &&
  CODE.interaction.indexOf('已为你填好指令前缀，请补上参数后发送：') >= 0 &&
  CODE.bridge.indexOf('MAX_REPLY_CHARS = 1800') >= 0)

ok('A7b 分类键盘单一真源：分页/剥页码/键盘函数齐全且键盘与正文挂进同一份 data',
  ['function categoryPageOf(', 'function stripCategoryPage(', 'function categoryPager(',
    'function categoryKeyboard(', 'const CATEGORY_PAGE_SIZE ='].every(t => CODE.entry.indexOf(t) >= 0) &&
  CODE.entry.indexOf('keyboard: categoryKeyboard(groups, focus, page)') >= 0 &&
  CODE.entry.indexOf('replyText: categoryReplyText(groups, focus, page)') >= 0 &&
  CODE.entry.indexOf("data: focus ? '菜谱 ' + name : '菜谱分类 ' + name") >= 0)

ok('A8 根 README / 插件 README / 凭据说明三处同步三接入点与二级菜单，且十五者口径未丢',
  SRC.rootReadme.indexOf('1164-1 / 1164-2 / 1164-4') >= 0 &&
  SRC.rootReadme.indexOf('一级菜单 → 二级菜单') >= 0 &&
  SRC.rootReadme.indexOf('任意关键词') >= 0 &&
  SRC.rootReadme.indexOf('十万多条菜谱数据') >= 0 &&
  SRC.rootReadme.indexOf('十五者') >= 0 && SRC.rootReadme.indexOf('共用同一份') >= 0 &&
  SRC.rootReadme.indexOf('第三方 API Keys') >= 0 &&
  SRC.readme.indexOf('一级菜单 → 二级菜单') >= 0 &&
  SRC.readme.indexOf('1164-2') >= 0 && SRC.readme.indexOf('1164-1') >= 0 &&
  SRC.readme.indexOf('应用 id') >= 0 &&
  CODE.creds.indexOf('1164 三接入点') >= 0 &&
  SRC.creds.indexOf('十五者注册后默认可调用') >= 0 &&
  SRC.creds.indexOf('recipe-showapi（菜谱大全 1164-1 / 1164-2 / 1164-4）') >= 0)

/* ═══════════ 主流程 ═══════════ */
;(async () => {
  /* ── B. 本机真实 HTTP 往返 ── */
  section('B. pluginHttp 本机真实 HTTP 往返（三个接入点都真发）')
  const seen = []
  let server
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
    allowPaths: ['/1164-1', '/1164-2', '/1164-4'],
    path: p, method: 'POST', appKey: KEY, timeoutMs: 2500, maxBytes: 65536,
    scheme: 'http', port, form: form || {}
  })

  const b1 = await HTTP.requestJson(baseHttp('/1164-4', { cpName: '面条', maxResults: '5', page: '2' }))
  const r1 = seen[seen.length - 1]
  ok('B1 /1164-4 真往返：appKey 进 query，cpName / maxResults / page 真进表单',
    b1.ok && b1.data.showapi_res_body.datas[0].cpName === '面条' &&
    r1.method === 'POST' && /appKey=/.test(r1.url) &&
    /cpName=/.test(r1.body) && /maxResults=5/.test(r1.body) && /page=2/.test(r1.body) &&
    seen.length === 1, { url: r1.url, body: r1.body })

  const b2 = await HTTP.requestJson(baseHttp('/1164-2', {}))
  const r2 = seen[seen.length - 1]
  ok('B2 /1164-2 真往返：无业务参数、appKey 进 query、路径与白名单一致',
    b2.ok && r2.url.indexOf('/1164-2') >= 0 && /appKey=/.test(r2.url) &&
    !/cpName=/.test(r2.body) && seen.length === 2)

  const b3 = await HTTP.requestJson(baseHttp('/1164-1', { id: '5c3dfddfe9b6cc65afc9427e', maxResults: '5', page: '1' }))
  const r3 = seen[seen.length - 1]
  ok('B3 /1164-1 真往返：id 真进表单、appKey 进 query',
    b3.ok && r3.url.indexOf('/1164-1') >= 0 && /id=5c3dfddfe9b6cc65afc9427e/.test(r3.body) &&
    /appKey=/.test(r3.url) && seen.length === 3)

  const before4 = seen.length
  const b4 = await HTTP.requestJson(baseHttp('/1164-3', {}))
  ok('B4 未声明路径 /1164-3 被拒，服务端零新增请求',
    !b4.ok && b4.error.code === 'HTTP_PATH_FORBIDDEN' && seen.length === before4)

  ok('B5 明文 AppKey 只出现在真请求的 query，失败响应与日志聚合不回带密钥',
    /appKey=SECRET_APPKEY_XYZ_1234/.test(r1.url) &&
    JSON.stringify(b4).indexOf(KEY) < 0 &&
    JSON.stringify(b1.error || {}).indexOf(KEY) < 0)

  /* ── C. 凭据：十五者共用同一份 AppKey ── */
  section('C. pluginCredentials 双键隔离 / 掩码 / 留空 / clear')
  ok('C1 仍然只有一个凭据字段，consumer 与 hint 都写明三接入点，十五者口径保留',
    CREDS.CREDENTIALS.length === 1 && CREDS.CREDENTIALS[0].key === 'showapiAppKey' &&
    CREDS.CREDENTIALS[0].consumer.indexOf('1164-1 / 1164-2 / 1164-4') >= 0 &&
    CREDS.CREDENTIALS[0].hint.indexOf('1164 三接入点') >= 0 &&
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

  /* ── D. 入口三模式真跑 ── */
  section('D. recipe-showapi 入口真跑（关键词检索 + 分页 / 分类树 / 详情 / 错误码）')
  ok('D1 modeOf 三分派 + pageOf 真翻页（文本与对象两种入口，越界回落第 1 页）',
    ENTRY.modeOf('菜谱 面条').mode === 'dish' &&
    ENTRY.modeOf('菜谱分类').mode === 'categories' &&
    ENTRY.modeOf('菜谱大类').mode === 'categories' &&
    ENTRY.modeOf({ mode: 'categories' }).mode === 'categories' &&
    ENTRY.modeOf('菜谱详情 5c3dfddfe9b6cc65afc9427e').mode === 'detail' &&
    ENTRY.modeOf({ mode: 'detail' }).mode === 'detail' &&
    ENTRY.pageOf({}, '菜谱 面条 第2页') === 2 &&
    ENTRY.pageOf({}, '菜谱 面条 page=3') === 3 &&
    ENTRY.pageOf({ page: 4 }, '') === 4 &&
    ENTRY.pageOf({}, '菜谱 面条 第101页') === 1 &&
    ENTRY.normalizeDish('菜谱 面条 第2页') === '面条')

  const d2ctx = ctxOf(okResponder(envelope(SEARCH_BODY)))
  const d2 = await ENTRY.run({ dish: '菜谱 面条 第2页' }, d2ctx)
  ok('D2 默认关键词模式真调 /1164-4，form 真带 cpName / maxResults / page，返回 recipe/v1 + 候选与分页',
    d2.ok && d2.data.schema === 'recipe/v1' && d2.data.dish === '面条' &&
    d2ctx.calls.length === 1 && d2ctx.calls[0].path === '/1164-4' &&
    d2ctx.calls[0].credential === 'showapiAppKey' &&
    d2ctx.calls[0].form.cpName === '面条' && d2ctx.calls[0].form.maxResults === '5' &&
    d2ctx.calls[0].form.page === '2' &&
    d2.data.mode === 'dish' && d2.data.query === '面条' && d2.data.matchedBy === 'exact' &&
    d2.data.pagination.page === 2 && d2.data.pagination.allPages === 8 &&
    d2.data.pagination.allNum === 37 && d2.data.pagination.maxResults === 5,
    { ok: d2.ok, form: d2ctx.calls[0] && d2ctx.calls[0].form })

  ok('D3 候选列表来自真实 datas[]，短回复列候选 + 翻页提示，且不超 QQ 1800 字符',
    d2.data.matches.length === 3 &&
    d2.data.matches.map(x => x.name).join('|') === '面条|阳春面|牛肉面' &&
    d2.data.matches[0].id === 'id_1' && d2.data.matches[0].ingredientCount === 2 &&
    d2.data.matches[0].stepCount === 2 &&
    d2.data.replyText.indexOf('本次还检索到') >= 0 &&
    d2.data.replyText.indexOf('发「菜谱详情 编号」') >= 0 &&
    d2.data.replyText.indexOf('本次共 37 条，第 2/8 页') >= 0 &&
    d2.data.replyText.length < 1800)

  // 2026-11-16 用户要求：检索到的菜品直接在正文下方出按钮；上游有下一页就出翻页按钮。
  const d2kb = Array.isArray(d2.data.keyboard) ? d2.data.keyboard : []
  const d2flat = d2kb.reduce((a, r) => a.concat(r), [])
  ok('D3b 检索到的其它菜品生成内联按钮，data=「菜谱详情 <真实id>」点击直达详情',
    d2kb.length > 0 && d2kb.length <= 3 &&
    d2flat.some(b => b.data === '菜谱详情 id_2' && b.label.indexOf('阳春面') >= 0) &&
    d2flat.some(b => b.data === '菜谱详情 id_3' && b.label.indexOf('牛肉面') >= 0) &&
    d2flat.every(b => b.label && b.data),
    { kb: d2kb })

  ok('D3c 上游有上一页/下一页时补「上页菜品/下页菜品」按钮，data 带回原查询与目标页码',
    d2flat.some(b => b.data === '菜谱 面条 第1页' && b.label.indexOf('上页菜品') >= 0) &&
    d2flat.some(b => b.data === '菜谱 面条 第3页' && b.label.indexOf('下页菜品') >= 0) &&
    d2.data.replyText.indexOf('点「下页菜品」按钮翻页') >= 0,
    { flat: d2flat.map(b => b.label + '→' + b.data) })

  ok('D3d 键盘硬上限：≤3 行且每行 1~3 钮（分屏时加 2 行导航正好 5 行，翻页钮不被挤掉）',
    d2kb.length <= 3 && d2kb.every(r => Array.isArray(r) && r.length >= 1 && r.length <= 3))

  const d3e = await ENTRY.run({ dish: '菜谱 面条' }, ctxOf(okResponder(envelope({
    datas: [dishOf('面条', 'id_1')], ret_code: '0', flag: true, page: 1,
    allNum: 1, allPage: 1, msg: '查询成功!'
  }))))
  const d3ekb = Array.isArray(d3e.data.keyboard) ? d3e.data.keyboard : []
  ok('D3e 只有 1 条且仅 1 页时不生成按钮（绝不产生空 label / 空 data 的死按钮）',
    d3e.ok && d3ekb.length === 0, { kb: d3ekb })

  // 2026-11-16：候选做成按钮后，正文不再暴露 24 位上游 id（技术字段），但按钮 data 仍带完整 id。
  ok('D3f 有按钮时正文只列菜名、不暴露上游 id；按钮 data 仍保留完整 id（可点性不缩水）',
    d2.data.replyText.indexOf('（编号') < 0 &&
    d2.data.replyText.indexOf('编号 id_2') < 0 &&
    d2.data.replyText.indexOf('点下方按钮直接查看其它菜谱') >= 0 &&
    d2flat.some(b => b.data === '菜谱详情 id_2') && d2flat.some(b => b.data === '菜谱详情 id_3'),
    { text: d2.data.replyText.split('\n').filter(l => l.indexOf('- ') === 0) })

  const d4ctx = ctxOf(okResponder(envelope(CATEGORY_BODY)))
  const d4 = await ENTRY.run({ mode: 'categories' }, d4ctx)
  ok('D4 分类模式真调 /1164-2 且无业务参数，返回 recipe-categories/v1 + 上游真实分类树',
    d4.ok && d4.data.schema === 'recipe-categories/v1' && d4.data.mode === 'categories' &&
    d4ctx.calls.length === 1 && d4ctx.calls[0].path === '/1164-2' &&
    Object.keys(d4ctx.calls[0].form).length === 0 &&
    d4.data.groupCount === 2 &&
    d4.data.groups.map(g => g.name).join('|') === '蛋奶豆制品|自定义上游分类X' &&
    d4.data.groups[1].subs[0].items[0] === '三级词Z' &&
    d4.data.replyText.indexOf('ShowAPI 1164-2 真实分类树') >= 0 &&
    d4.data.sources[0].path.indexOf('/1164-2') >= 0)

  const d5ctx = ctxOf(okResponder(envelope(CATEGORY_BODY)))
  const d5 = await ENTRY.run({ mode: 'categories', category: '自定义上游分类X' }, d5ctx)
  ok('D5 指定一级分类只展开上游真实存在的分类；不存在的分类如实报错且 decline=false',
    d5.ok && d5.data.focus === '自定义上游分类X' &&
    d5.data.replyText.indexOf('以下展开「自定义上游分类X」') >= 0 &&
    d5.data.replyText.indexOf('蛋奶豆制品') < 0)

  const flat = kb => (Array.isArray(kb) ? kb : []).reduce((a, r) => a.concat(r), [])
  ok('D5b 分类首页生成一级分类按钮：data=「菜谱分类 <一级>」，导航压底且不超 5 行',
    d4.data.keyboard.length === 2 &&
    flat(d4.data.keyboard).some(b => b.data === '菜谱分类 蛋奶豆制品' && b.label === '蛋奶豆制品') &&
    flat(d4.data.keyboard).some(b => b.data === '菜谱分类 自定义上游分类X') &&
    flat(d4.data.keyboard).some(b => b.data === '帮助') &&
    d4.data.keyboard.every(r => r.length >= 1 && r.length <= 3),
    { kb: d4.data.keyboard })

  ok('D5c 点一级分类后的二级页：按钮 data=「菜谱 <二级>」并带「🔙 返回分类」，层级不串',
    d5.data.keyboard.length === 2 &&
    flat(d5.data.keyboard).some(b => b.data === '菜谱 子类Y' && b.label === '子类Y') &&
    flat(d5.data.keyboard).some(b => b.data === '菜谱分类' && b.label.indexOf('返回分类') >= 0) &&
    !flat(d5.data.keyboard).some(b => b.data === '菜谱分类 子类Y'),
    { kb: d5.data.keyboard })

  // 真调 1164-2 实测规模：9 个一级分类，单一级最多 15 个二级分类（肉类）。
  const bigBody = { remark: '查询成功', ret_code: '0' }
  for (let i = 1; i <= 12; i++) bigBody['一级' + i] = {}
  for (let j = 1; j <= 15; j++) bigBody['一级1']['二级' + j] = ['三级词' + j]
  const d5p1 = await ENTRY.run({ mode: 'categories' }, ctxOf(okResponder(envelope(bigBody))))
  const d5p2 = await ENTRY.run('菜谱分类 第2页', ctxOf(okResponder(envelope(bigBody))))
  ok('D5d 一级分类 > 9 自动分页：每页 9 颗 + 上/下页 + 主菜单，页码不超 QQ 5 行',
    d5p1.data.page === 1 && d5p1.data.pageCount === 2 &&
    d5p1.data.keyboard.length === 4 && d5p1.data.keyboard[0].length === 3 &&
    flat(d5p1.data.keyboard).filter(b => b.data.indexOf('菜谱分类 一级') === 0).length === 9 &&
    flat(d5p1.data.keyboard).some(b => b.data === '菜谱分类 第2页') &&
    d5p2.data.page === 2 && d5p2.data.focus === '' &&
    flat(d5p2.data.keyboard).filter(b => b.data.indexOf('菜谱分类 一级') === 0).length === 3 &&
    flat(d5p2.data.keyboard).some(b => b.data === '菜谱分类 第1页'),
    { p1: d5p1.data.keyboard.length, p2: flat(d5p2.data.keyboard).map(b => b.data) })

  const d5s1 = await ENTRY.run({ mode: 'categories', category: '一级1' }, ctxOf(okResponder(envelope(bigBody))))
  const d5s2 = await ENTRY.run('菜谱分类 一级1 第2页', ctxOf(okResponder(envelope(bigBody))))
  ok('D5e 15 个二级分 2 页：页码从口令里剥掉不当分类名，翻页 data 带一级分类上下文',
    d5s1.data.pageCount === 2 &&
    flat(d5s1.data.keyboard).filter(b => b.data.indexOf('菜谱 二级') === 0).length === 9 &&
    d5s2.ok && d5s2.data.focus === '一级1' && d5s2.data.page === 2 &&
    flat(d5s2.data.keyboard).filter(b => b.data.indexOf('菜谱 二级') === 0).length === 6 &&
    flat(d5s2.data.keyboard).some(b => b.data === '菜谱分类 一级1 第1页') &&
    flat(d5s2.data.keyboard).some(b => b.data === '菜谱分类'),
    { focus: d5s2.data.focus, kb: flat(d5s2.data.keyboard).map(b => b.data) })

  ok('D5f 正文与键盘同源：第 2 页正文写「第 2/2 页」且只列当页二级，不出现整批 15 项',
    d5s1.data.replyText.indexOf('第 1/2 页') >= 0 &&
    d5s2.data.replyText.indexOf('第 2/2 页') >= 0 &&
    d5s2.data.replyText.indexOf('共 15 个二级分类') >= 0 &&
    (d5s2.data.replyText.match(/^- 二级/gm) || []).length === 6 &&
    d5s2.data.replyText.indexOf('- 二级1：') < 0,
    { p2lines: d5s2.data.replyText.split('\n').filter(l => l.indexOf('- ') === 0).length })

  const d6 = await ENTRY.run({ mode: 'categories', category: '不存在的一级分类' },
    ctxOf(okResponder(envelope(CATEGORY_BODY))))
  ok('D6 上游分类树里没有该一级分类 → SHOWAPI_CATEGORY_NOT_FOUND，显式操作不静默',
    !d6.ok && d6.error.code === 'SHOWAPI_CATEGORY_NOT_FOUND' &&
    d6.error.message.indexOf('上游分类树中没有') >= 0 && d6.data.decline === false)

  const d7 = await ENTRY.run({ mode: 'categories' }, ctxOf(okResponder(envelope({ ret_code: '0', flag: true }))))
  ok('D7 上游返回 0 个一级分类 → SHOWAPI_CATEGORY_EMPTY，不编造分类',
    !d7.ok && d7.error.code === 'SHOWAPI_CATEGORY_EMPTY' && d7.data.decline === false)

  const d8body = { datas: [GOLDEN_EGG], ret_code: '0', flag: true, allNum: 1, allPage: 1, page: 1 }
  const d8ctx = ctxOf(okResponder(envelope(d8body)))
  const d8 = await ENTRY.run({ mode: 'detail', id: '5c3dfddfe9b6cc65afc9427e' }, d8ctx)
  ok('D8 详情模式真调 /1164-1（id 真进表单），来源标注 1164-1，原料与步骤逐字映射',
    d8.ok && d8.data.schema === 'recipe/v1' && d8.data.mode === 'detail' &&
    d8ctx.calls.length === 1 && d8ctx.calls[0].path === '/1164-1' &&
    d8ctx.calls[0].form.id === '5c3dfddfe9b6cc65afc9427e' &&
    d8.data.dish === '黄金鸡蛋盅' && d8.data.ingredients.length === 3 &&
    // 2026-11-15 展示净化：上游没给用量 / 分类时结构化留空，QQ 正文不再挂占位括号。
    d8.data.ingredients[2].amount === '' &&
    d8.data.ingredients.every(x => x.category === '') &&
    d8.data.steps.length === 3 && d8.data.image.source === 'none' &&
    d8.data.sources[0].path.indexOf('/1164-1') >= 0 &&
    d8.data.replyText.indexOf('（上游未分类）') < 0 &&
    d8.data.replyText.indexOf('上游未标注用量') < 0 &&
    d8.data.replyText.indexOf('黄金鸡蛋盅') >= 0)

  const d8kb = Array.isArray(d8.data.keyboard) ? d8.data.keyboard : []
  ok('D8b 详情页带「返回列表」按钮，data=「菜谱 <菜名>」点它回到候选列表（闭环，不用手打口令）',
    d8kb.length === 1 && Array.isArray(d8kb[0]) && d8kb[0].length === 1 &&
    d8kb[0][0].label.indexOf('返回列表') >= 0 &&
    d8kb[0][0].data === '菜谱 黄金鸡蛋盅',
    { kb: d8kb })

  const d9ctx = ctxOf(okResponder(envelope(d8body)))
  const d9 = await ENTRY.run({ mode: 'detail', dishName: '黄金鸡蛋盅' }, d9ctx)
  ok('D9 详情也支持按菜名查；空输入 / 0 命中 / 缺字段逐项如实回错',
    d9.ok && d9ctx.calls[0].path === '/1164-1' && d9ctx.calls[0].form.cpName === '黄金鸡蛋盅' &&
    (await ENTRY.run({ mode: 'detail' }, ctxOf(okResponder(envelope(d8body))))).error.code === 'SHOWAPI_INPUT_EMPTY' &&
    (await ENTRY.run({ mode: 'detail', id: 'no_such_id' }, ctxOf(okResponder(envelope(emptyBody()))))).error.code === 'SHOWAPI_DETAIL_NOT_FOUND' &&
    (await ENTRY.run({ mode: 'detail', id: 'x' }, ctxOf(okResponder(envelope({ datas: [{ des: '无菜名' }], ret_code: '0', flag: true }))))).error.code === 'SHOWAPI_DATA_INVALID')

  const d10 = await ENTRY.run({ mode: 'categories' },
    ctxOf(okResponder({ showapi_res_code: -1004, showapi_res_error: 'appKey err', showapi_res_body: {} })))
  const d11 = await ENTRY.run({ mode: 'detail', id: 'abc' },
    ctxOf(okResponder(envelope({ ret_code: '1', flag: false, msg: '上游维护中' }))))
  const d12 = await ENTRY.run({ dish: '佛跳墙' }, { log: () => {} })
  const d13 = await ENTRY.run({ dish: '佛跳墙' }, ctxOf(okResponder(envelope(emptyBody()))))
  ok('D10 上游系统 / 业务错误逐字回；缺 HTTP 通道不编造；裸菜名 0 命中仍静默放行',
    !d10.ok && d10.error.code === 'SHOWAPI_RES_CODE' && /appKey err/.test(d10.error.message) &&
    d10.data.decline === false &&
    !d11.ok && d11.error.code === 'SHOWAPI_BUSINESS' && /上游维护中/.test(d11.error.message) &&
    d11.data.decline === false &&
    !d12.ok && d12.error.code === 'HTTP_NOT_AVAILABLE' &&
    !d13.ok && d13.error.code === 'SHOWAPI_NOT_FOUND' && d13.data.decline === true)

  ok('D11 claim 认领三种新指令，闲聊 / 命令一律不认领',
    ENTRY.claim('菜谱 面条') === true && ENTRY.claim('菜谱分类') === true &&
    ENTRY.claim('菜谱详情 5c3dfddfe9b6cc65afc9427e') === true &&
    ENTRY.claim('佛跳墙') === true &&
    ['你好', '帮我写代码', '今天吃什么', ''].every(t => ENTRY.claim(t) === false))

  /* ── E. 二级菜单真链路 + QQ 桥接 ── */
  section('E. 二级菜单真链路（replyCatalog / keyboard / interactionEngine / pluginMessage）')
  const eDb0 = fakeDb()
  const e1 = await REPLY.resolve('菜谱大全', eDb0, { botAppId: 'APPID' })
  ok('E1 一级按钮「菜谱大全」真解析成 menu_category 二级菜单，不是一条菜谱回复',
    !!e1 && e1._source === 'menu_category' && e1.matched === '菜谱大全' &&
    e1.content.indexOf('十万多条菜谱数据') >= 0 &&
    Array.isArray(e1.keyboard) && e1.keyboard.length === 4)

  const e2 = await Promise.all(
    ['菜谱 面条', '菜谱分类', '菜谱详情 5c3dfddfe9b6cc65afc9427e', '菜谱 面条 第2页']
      .map(t => REPLY.resolve(t, eDb0, { botAppId: 'APPID' })))
  ok('E2 带参数的菜谱指令不被静态层截胡，全部返回 null 落到插件链',
    e2.every(r => r === null), e2.map(r => r && (r._source + ':' + r.matched)))

  const official = REPLY.toOfficialKeyboard(catKb)
  const btn = official.content.rows[0].buttons
  ok('E3 简写键盘转 QQ 官方键盘：两个前缀按钮 enter=false，分类按钮 enter=true 且 data 为菜谱分类',
    official.content.rows.length === 4 &&
    // 2026-11-11：各二级菜单末行新增「📖 使用说明」入口，按钮总数 +1
    official.content.rows.reduce((n, r) => n + r.buttons.length, 0) === 11 &&
    btn[0].action.enter === false && btn[0].action.data === '菜谱 ' &&
    btn[1].action.enter === true && btn[1].action.data === '菜谱分类' &&
    btn[2].action.enter === false && btn[2].action.data === '菜谱详情 ')

  const hitFalse = KB.buttonDataOf({ button_data: '菜谱 ', enter: false, button_id: 'kb_1_1' })
  const hitTrue = KB.buttonDataOf({ button_data: '菜谱分类', button_id: 'kb_1_2' })
  ok('E4 buttonDataOf 真解析 enter:false / true，前缀与分类指令逐字保留',
    hitFalse && hitFalse.data === '菜谱 ' && hitFalse.enter === false &&
    hitTrue && hitTrue.data === '菜谱分类' && hitTrue.enter === true)

  const iDb = fakeDb()
  const i1 = await INTERACTION.handleInteraction({
    db: iDb, cred: { botAppId: 'APPID' },
    event: { button_data: '菜谱 ', enter: false, button_id: 'kb_1_1' },
    ctx: { ownerUserId: 'u_test' }
  })
  const iLog = (iDb._store.interaction_logs || [])[0]
  ok('E5 点「输入菜名」只给前缀提示、不执行命令、不带键盘，且点击真落库标 enter_false',
    i1.handled === true && i1.msgType === 0 && i1.keyboard === null &&
    i1.content.indexOf('已为你填好指令前缀，请补上参数后发送：菜谱 ') >= 0 &&
    !!iLog && iLog.replySource === 'enter_false' && iLog.botAppId === 'APPID')

  const eCtx = { botAppId: 'APPID', ownerUserId: 'u_test', isC2C: true, openid: 'OPENID' }
  const e6stub = stubHttp(okResponder(envelope(SEARCH_BODY)))
  const e6 = await BRIDGE.resolve(bridgeDb(), '菜谱 面条 第2页', eCtx, bridgeOpts(e6stub))
  ok('E6 QQ 里输入任意关键词 + 翻页 → recipe-showapi 真接管，/1164-4 收到真实第 2 页表单',
    e6.claimed === true && e6.source === 'plugin:recipe-showapi' &&
    e6stub.calls.length === 1 && e6stub.calls[0].path === '/1164-4' &&
    e6stub.calls[0].form.cpName === '面条' && e6stub.calls[0].form.page === '2' &&
    e6stub.calls[0].appKey === KEY &&
    e6.content.indexOf('本次共 37 条') >= 0 && e6.content.length <= 1830,
    { source: e6.source, reason: e6.reason, calls: e6stub.calls.length })

  // 端到端：插件生成的按钮必须真的经过桥接层带出去，并能转成 QQ 官方结构（否则用户看不到按钮）。
  const e6kb = Array.isArray(e6.keyboard) ? e6.keyboard : []
  const e6official = KB.toOfficial(e6kb)
  const e6valid = KB.validate(e6official)
  ok('E6b 候选/翻页按钮经桥接层原样带出，转 QQ 官方键盘后结构合法、按钮数一个不少',
    e6kb.length >= 2 && !!e6official && e6valid.ok &&
    JSON.stringify(e6official).indexOf('菜谱详情 id_2') >= 0 &&
    JSON.stringify(e6official).indexOf('菜谱 面条 第3页') >= 0 &&
    e6valid.rows <= 5 &&
    e6valid.buttons === e6kb.reduce((n, r) => n + r.length, 0),
    { kbRows: e6kb.length, valid: e6valid })

  const e7stub = stubHttp(okResponder(envelope(CATEGORY_BODY)))
  const e7 = await BRIDGE.resolve(bridgeDb(), '菜谱分类', eCtx, bridgeOpts(e7stub))
  ok('E7 QQ 里点「浏览分类」→ /1164-2 真返回上游分类树，不内置分类词',
    e7.claimed === true && e7.source === 'plugin:recipe-showapi' &&
    e7stub.calls.length === 1 && e7stub.calls[0].path === '/1164-2' &&
    e7.content.indexOf('真实分类树') >= 0 &&
    e7.content.indexOf('自定义上游分类X') >= 0 && e7.content.length <= 1830,
    { source: e7.source, reason: e7.reason, calls: e7stub.calls.length })

  const e7kb = Array.isArray(e7.keyboard) ? e7.keyboard : []
  const e7official = KB.toOfficial(e7kb)
  const e7valid = KB.validate(e7official)
  ok('E7b 分类键盘经桥接层原样带出，转 QQ 官方键盘后逐级 data 完整、结构合法',
    e7kb.length >= 2 && !!e7official && e7valid.ok &&
    JSON.stringify(e7official).indexOf('菜谱分类 蛋奶豆制品') >= 0 &&
    JSON.stringify(e7official).indexOf('菜谱分类 自定义上游分类X') >= 0 &&
    e7valid.rows <= 5 &&
    e7valid.buttons === e7kb.reduce((n, r) => n + r.length, 0),
    { kbRows: e7kb.length, valid: e7valid })

  const e8stub = stubHttp(okResponder(envelope(d8body)))
  const e8 = await BRIDGE.resolve(bridgeDb(), '菜谱详情 5c3dfddfe9b6cc65afc9427e', eCtx, bridgeOpts(e8stub))
  ok('E8 QQ 里按 id 查详情 → /1164-1 真返回完整做法，Markdown 回复',
    e8.claimed === true && e8.source === 'plugin:recipe-showapi' &&
    e8stub.calls.length === 1 && e8stub.calls[0].path === '/1164-1' &&
    e8.content.indexOf('黄金鸡蛋盅') >= 0 && e8.content.indexOf('**食材**') >= 0,
    { source: e8.source, reason: e8.reason, calls: e8stub.calls.length })

  const e9stub = stubHttp(okResponder(envelope(SEARCH_BODY)))
  const e9 = await BRIDGE.resolve(bridgeDb(), '菜谱 面条', eCtx,
    { http: e9stub, credentialFor: async () => '' })
  ok('E9 缺 AppKey：零外部请求，显式指令如实回凭据缺失原因（不静默、不编造）',
    e9stub.calls.length === 0 && e9.claimed === true &&
    e9.content.indexOf('尚未配置在线数据源凭据') >= 0,
    { calls: e9stub.calls.length, content: (e9.content || '').slice(0, 120) })

  const e10stub = stubHttp(okResponder(envelope(CATEGORY_BODY)))
  const e10db = bridgeDb()
  seedState(e10db, { 'recipe-showapi': true })
  const e10 = await BRIDGE.resolve(e10db, '菜谱 面条', eCtx, bridgeOpts(e10stub))
  ok('E10 停用插件后二级菜单指令不再接管，零外部请求',
    e10.claimed === false && e10stub.calls.length === 0)

  /* ── G. 变异翻红 ── */
  section('G. 变异翻红（逐字替换源码后真跑到坏行为）')
  // M1 一级按钮回到固定示例菜名
  {
    const v = loadModule(replaceOnce(SRC.menu,
      "{ label: '🍳 菜谱大全', data: '菜谱大全' }",
      "{ label: '🍳 菜谱大全', data: '红烧肉' }", 'M1 固定示例菜名'),
      path.join(ROOT, P.menu), {})
    const kb = v.mainMenuKeyboard()
    ok('M1 一级按钮改回发「红烧肉」→ 主菜单键盘真出现固定示例菜名（翻红）',
      JSON.stringify(kb).indexOf('红烧肉') >= 0); m++
  }
  // M2 二级菜单丢掉 enter:false
  {
    const v = loadModule(replaceOnce(SRC.menu,
      "data: '菜谱 ', enter: false", "data: '菜谱 ', enter: true", 'M2 丢掉 enter:false'),
      path.join(ROOT, P.menu), {})
    const k = v.MENU_CATEGORIES.find(c => c.cmd === '菜谱大全').keyboard
    const o = REPLY.toOfficialKeyboard(k)
    ok('M2 输入菜名按钮变成自动发送 → QQ 官方键盘 enter 真变 true（翻红）',
      o.content.rows[0].buttons[0].action.enter === true); m++
  }
  // M3 分类模式分派被毁
  {
    const v = loadModule(replaceOnce(SRC.entry,
      "if (m.mode === 'categories' || /^菜谱\\s*分类|^菜谱大类|^分类浏览/.test(raw)) {",
      'if (false) {', 'M3 分类分派'),
      path.join(ROOT, P.entry), {})
    const c = ctxOf(okResponder(envelope(CATEGORY_BODY)))
    const r = await v.run('菜谱分类', c)
    ok('M3 分类指令不再进 /1164-2（翻红）',
      !(c.calls.length === 1 && c.calls[0].path === '/1164-2') &&
      !(r.ok && r.data.schema === 'recipe-categories/v1'),
      { calls: c.calls.map(x => x.path), ok: r.ok }); m++
  }
  // M4 内置分类词表（不编造被毁）
  {
    const v = loadModule(replaceOnce(SRC.entry,
      'const groups = []', "const groups = [{ name: '家常菜', subs: [] }]", 'M4 内置分类'),
      path.join(ROOT, P.entry), {})
    const r = await v.run({ mode: 'categories' },
      ctxOf(okResponder(envelope({ ret_code: '0', flag: true }))))
    ok('M4 上游 0 分类时仍编出「家常菜」（翻红）',
      r.ok && r.data.groups[0].name === '家常菜'); m++
  }
  // M5 详情模式改回关键词接口
  {
    const v = loadModule(replaceOnce(SRC.entry,
      "path: API_PATH_DETAIL, method: 'POST', credential: CREDENTIAL, form",
      "path: API_PATH, method: 'POST', credential: CREDENTIAL, form", 'M5 详情走错接口'),
      path.join(ROOT, P.entry), {})
    const c = ctxOf(okResponder(envelope(d8body)))
    await v.run({ mode: 'detail', id: '5c3dfddfe9b6cc65afc9427e' }, c)
    ok('M5 详情请求真的打到 /1164-4（翻红）',
      c.calls.length === 1 && c.calls[0].path === '/1164-4'); m++
  }
  // M6 分页写死第 1 页
  {
    const v = loadModule(replaceOnce(SRC.entry,
      'page: String(page) }', "page: '1' }", 'M6 分页写死'),
      path.join(ROOT, P.entry), {})
    const c = ctxOf(okResponder(envelope(SEARCH_BODY)))
    await v.run({ dish: '菜谱 面条 第2页' }, c)
    ok('M6 第 2 页指令仍只发 page=1（翻红）',
      c.calls.length === 1 && c.calls[0].form.page === '1'); m++
  }
  // M7 显式分类失败的 decline 语义被改成静默
  {
    const v = loadModule(replaceOnce(SRC.entry,
      "'上游分类树中没有「' + focus + '」这个一级分类；发「菜谱分类」查看真实分类列表', true)",
      "'上游分类树中没有「' + focus + '」这个一级分类；发「菜谱分类」查看真实分类列表', false)",
      'M7 分类失败静默'),
      path.join(ROOT, P.entry), {})
    const r = await v.run({ mode: 'categories', category: '不存在的一级分类' },
      ctxOf(okResponder(envelope(CATEGORY_BODY))))
    ok('M7 分类不存在被静默放行给 AI（翻红）',
      !r.ok && r.data.decline === true); m++
  }
  // M8 编造三级分类词
  {
    const v = loadModule(replaceOnce(SRC.entry,
      "const sample = s.items.slice(0, 5).join(' / ') || '（上游未提供三级词）'",
      "const sample = '鸡蛋 / 面条'", 'M8 编造三级词'),
      path.join(ROOT, P.entry), {})
    const r = await v.run({ mode: 'categories', category: '蛋奶豆制品' }, ctxOf(okResponder(envelope(CATEGORY_BODY))))
    ok('M8 上游没给三级词时凭空出现「鸡蛋 / 面条」（翻红）',
      r.ok && r.data.replyText.indexOf('鸡蛋 / 面条') >= 0); m++
  }
  // M9 候选列表不再出现在回复里
  {
    const v = loadModule(replaceOnce(SRC.entry,
      'if (r.matches && r.matches.length > 1) {', 'if (false) {', 'M9 候选不展示'),
      path.join(ROOT, P.entry), {})
    const r = await v.run({ dish: '面条' }, ctxOf(okResponder(envelope(SEARCH_BODY))))
    ok('M9 多个检索结果不再如实提示候选与详情查法（翻红）',
      r.ok && r.data.matches.length === 3 && r.data.replyText.indexOf('本次还检索到') < 0); m++
  }

  // M10 检索结果不再生成内联按钮（回退到只有文字列表）
  {
    const v = loadModule(replaceOnce(SRC.entry,
      'result.keyboard = searchKeyboard(result)',
      'result.keyboard = []', 'M10 不出按钮'),
      path.join(ROOT, P.entry), {})
    const r = await v.run({ dish: '面条' }, ctxOf(okResponder(envelope(SEARCH_BODY))))
    ok('M10 检索到菜品却不出「菜谱详情」按钮（翻红）',
      r.ok && (!Array.isArray(r.data.keyboard) || r.data.keyboard.length === 0)); m++
  }
  // M11 翻页按钮页码写死第 2 页（第 2 页时「下一页」仍指回第 2 页）
  {
    const v = loadModule(replaceOnce(SRC.entry,
      "data: '菜谱 ' + query + ' 第' + (page + 1) + '页'",
      "data: '菜谱 ' + query + ' 第2页'", 'M11 翻页页码写死'),
      path.join(ROOT, P.entry), {})
    const r = await v.run({ dish: '菜谱 面条 第2页' }, ctxOf(okResponder(envelope(SEARCH_BODY))))
    const flat = (Array.isArray(r.data.keyboard) ? r.data.keyboard : []).reduce((a, x) => a.concat(x), [])
    ok('M11 第 2 页时「下页菜品」仍指向第 2 页（翻红）',
      r.ok && flat.some(b => b.label.indexOf('下页菜品') >= 0 && b.data === '菜谱 面条 第2页')); m++
  }
  // M12 正文回退成「菜名 +（编号 <24位id>）」，把技术字段重新塞回用户视野
  {
    const v = loadModule(replaceOnce(SRC.entry,
      "      for (const m of clickable) lines.push('- ' + m.name)",
      "      for (const m of clickable) lines.push('- ' + m.name + (m.id ? '（编号 ' + m.id + '）' : ''))",
      'M12 正文回退带编号'),
      path.join(ROOT, P.entry), {})
    const r = await v.run({ dish: '面条' }, ctxOf(okResponder(envelope(SEARCH_BODY))))
    ok('M12 有按钮却仍把上游 id 印在正文里（翻红）',
      r.ok && r.data.replyText.indexOf('（编号 id_2）') >= 0); m++
  }
  // M13 分类页丢掉键盘 → 一级分类按钮全没了，又回到纯文字节选
  {
    const v = loadModule(replaceOnce(SRC.entry,
      'keyboard: categoryKeyboard(groups, focus, page),', '', 'M13 去分类键盘'),
      path.join(ROOT, P.entry), {})
    const r = await v.run({ mode: 'categories' }, ctxOf(okResponder(envelope(CATEGORY_BODY))))
    ok('M13 去掉分类键盘 → 一级分类按钮消失（翻红）',
      r.ok && (!Array.isArray(r.data.keyboard) || r.data.keyboard.length === 0)); m++
  }
  // M14 二级按钮错发一级指令 → 点击后又回到同一页，层级联动断掉
  {
    const v = loadModule(replaceOnce(SRC.entry,
      "data: focus ? '菜谱 ' + name : '菜谱分类 ' + name",
      "data: '菜谱分类 ' + name", 'M14 二级按钮错层级'),
      path.join(ROOT, P.entry), {})
    const r = await v.run({ mode: 'categories', category: '蛋奶豆制品' }, ctxOf(okResponder(envelope(CATEGORY_BODY))))
    const kbFlat = (r.data.keyboard || []).reduce((a, row) => a.concat(row), [])
    ok('M14 二级按钮错发一级指令 → 点击回同一页（翻红）',
      r.ok && kbFlat.some(b => b.data === '菜谱分类 蛋类')); m++
  }
  // M15 页码不剥 → 「菜谱分类 一级1 第2页」被当成不存在的一级分类
  {
    const v = loadModule(replaceOnce(SRC.entry,
      "stripCategoryPage(raw.replace(/^菜谱\\s*分类|^菜谱大类|^分类浏览/, ''))",
      "raw.replace(/^菜谱\\s*分类|^菜谱大类|^分类浏览/, '').trim()", 'M15 不剥页码'),
      path.join(ROOT, P.entry), {})
    const r = await v.run('菜谱分类 一级1 第2页', ctxOf(okResponder(envelope(bigBody))))
    ok('M15 页码不剥 → 一级分类找不到、翻页假失败（翻红）',
      !r.ok && r.error.code === 'SHOWAPI_CATEGORY_NOT_FOUND'); m++
  }

  server.close()
  console.log('\n=== 结果 ===')
  console.log('通过 ' + pass + ' / 失败 ' + fail + ' / 变异 ' + m)
  if (fail) { console.log('失败项：' + bad.join('；')); process.exitCode = 1 }
})().catch(e => {
  console.error('\n守卫执行异常：' + (e && e.stack ? e.stack : e))
  try { if (typeof server !== 'undefined' && server) server.close() } catch (_) {}
  process.exitCode = 1
})
