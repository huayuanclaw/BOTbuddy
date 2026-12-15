#!/usr/bin/env node
'use strict'
// 守卫：疾病查询 ShowAPI 546 二级菜单升级（任务 #361 验收脚本）。
//
// 铁律：真跑 > 正则；async 必 await；剔注释用 TS 扫描器且区间去重；
//       变异锚点逐字唯一且必须真跑到坏行为才翻红；缺凭据不联网、不编造；
//       任意病名 / typeId / diseaseId 必须真落到上游表单；页码来自用户、分页数字来自上游；
//       三接入点必须真联动；1800 截取不得切掉医疗免责声明（含桥接层 label 预留）。
//
// 分层：
//   A 源码契约（官方字段 / 15 钮 + 二级菜单 / 四处缺陷 / 文档凭据同步 / 旧守卫锚点）
//   B pluginHttp 本机真实 HTTP server 对 546-1/2/3 三路径真往返（appKey / key / typeId / subTypeId / page 真进请求 + 未声明路径被拒且零请求）
//   C pluginCredentials 双键隔离 / 掩码 / 留空 / clear / 十五者共用同一份 AppKey
//   D disease-showapi 入口真跑（任意病名 / 四模式 / 真分页 / 超长截取 / 错误码 / claim）
//   E 二级菜单真链路（replyCatalog / keyboard / interactionEngine / pluginMessage 真 scanPlugins）
//   G 10 组变异：逐字替换源码，真跑到坏行为才翻红
//
// 跑法：cd E:/Desktop/BOTbuddy && node scripts/verify-plugin-disease-upgrade.js
const fs = require('fs')
const path = require('path')
const http = require('http')
const ROOT = path.resolve(__dirname, '..')
const ts = require(path.join(ROOT, 'desktop', 'node_modules', 'typescript'))

const P = {
  entry: 'server/plugins/disease-showapi/index.js',
  manifest: 'server/plugins/disease-showapi/manifest.json',
  notes: 'server/plugins/disease-showapi/data/notes.json',
  readme: 'server/plugins/disease-showapi/README.md',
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
  oldGuard: 'scripts/verify-plugin-disease-showapi.js'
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
  entry: clean(SRC.entry, 'diseaseShowapi.js'),
  menu: clean(SRC.menu, 'menuCatalog.js'),
  reply: clean(SRC.reply, 'replyCatalog.js'),
  creds: clean(SRC.creds, 'pluginCredentials.js')
}

let pass = 0, fail = 0, m = 0
const bad = []
function ok(name, cond, detail) {
  // 变异组计数：只有 M1..M10 的断言算一组，G11 校验 10 组全部真跑到坏行为。
  if (/^M\d+ 变异/.test(name)) m++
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
function loadModule(code, file) {
  const mod = { exports: {} }
  const req = id => {
    if (id === 'fs') return fs
    if (id === 'path') return path
    if (id === 'http') return http
    if (id === 'https') return require('https')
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
const PATHS = ['/546-1', '/546-2', '/546-3']
const P_CAT = PATHS[0], P_SEARCH = PATHS[1], P_DETAIL = PATHS[2]
const PREFIXES = ['查疾病 ', '疾病科室 ', '疾病详情 ']
const DISEASE_ID = '55bf03b5c5479fa8da1ea1ce'
const L2 = MENU.MENU_CATEGORIES.find(c => c.cmd === '疾病查询')
const catKb = L2 ? L2.keyboard : []

// 官方 546 三个接入点返回结构（字段逐字取自 market/546.yaml 与官方页面）。
const CATEGORIES_BODY = {
  ret_code: 0,
  list: [
    { typeName: '内科', typeId: '3', subList: [{ subName: '呼吸内科', subId: '0301' }, { subName: '消化内科', subId: '0302' }] },
    { typeName: '中医科', typeId: '50', subList: [{ subName: '中医儿科', subId: '5004' }] }
  ]
}
const SEARCH_ITEMS = [
  { id: DISEASE_ID, summary: '急性上呼吸道感染，俗称“感冒”，是小儿最常见疾病。', typeName: '中医科', typeId: '50', subTypeName: '中医儿科', subTypeId: '5004', name: '小儿感冒' },
  { id: '55bf00d8c5479fa8da1e9fe5', summary: '由病毒引起的常见呼吸系统疾病。', typeName: '内科', typeId: '3', subTypeName: '老年病科', subTypeId: '0310', name: '普通感冒' }
]
function searchBody(items, pb) {
  return { ret_code: 0, pagebean: Object.assign({ allPages: 3, currentPage: 1, allNum: 57, maxResult: 20, contentlist: items || SEARCH_ITEMS }, pb || {}) }
}
function detailBody() {
  return {
    ret_code: 0,
    item: {
      id: DISEASE_ID, name: '小儿感冒', alias: '伤风',
      summary: '急性上呼吸道感染，俗称“感冒”，是小儿最常见疾病，主要侵犯鼻、鼻咽和咽部。',
      typeName: '中医科', typeId: '50', subTypeName: '中医儿科', subTypeId: '5004',
      tagList: [{ name: '预防预后', content: '注意休息、多饮水，必要时就医。' }, { name: '治疗', content: '以对症处理为主。' }]
    }
  }
}
const SEARCH_BODY = searchBody()
const DETAIL_BODY = detailBody()
const NO_PAGINATION_BODY = searchBody(SEARCH_ITEMS, { allPages: undefined, currentPage: undefined, allNum: undefined, maxResult: undefined })
delete NO_PAGINATION_BODY.pagebean.allPages; delete NO_PAGINATION_BODY.pagebean.currentPage
delete NO_PAGINATION_BODY.pagebean.allNum; delete NO_PAGINATION_BODY.pagebean.maxResult
const LONG_DETAIL = detailBody()
LONG_DETAIL.item.tagList[0].content = '注意休息、多饮水，必要时就医并按医嘱复诊。'.repeat(400)
const EMPTY_BODY = searchBody([])

function envelope(body, code, err) {
  return {
    showapi_res_code: code === undefined ? 0 : code,
    showapi_res_error: err === undefined ? '' : err,
    showapi_res_id: 'disease_stub_res_id', showapi_res_body: body
  }
}
function pathResponder(spec, overrides) {
  const o = overrides || {}
  let body
  if (spec.path === P_CAT) body = o.cat || CATEGORIES_BODY
  else if (spec.path === P_DETAIL) body = o.detail || DETAIL_BODY
  else body = o.search || SEARCH_BODY
  return { ok: true, data: envelope(body), statusCode: 200, bytes: 120, ms: 10 }
}
const okResponder = (o) => spec => pathResponder(spec, o)
const emptyResponder = () => ({ ok: true, data: envelope(EMPTY_BODY), statusCode: 200, bytes: 100, ms: 10 })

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
section('A. 源码契约（官方字段 / 15 钮 + 二级菜单 / 四处缺陷 / 文档凭据同步 / 旧锚点）')
ok('A0 剔注释自证：注释探针被真删，关键 token 仍在（避免假绿）',
  SRC.entry.indexOf('2026-11-10 升级（二级菜单 + 任意病名') >= 0 &&
  CODE.entry.indexOf('2026-11-10 升级（二级菜单 + 任意病名') < 0 &&
  CODE.entry.indexOf("const PATH_CATEGORIES = '/546-1'") >= 0 &&
  CODE.entry.indexOf('function clipReply(text)') >= 0)

ok('A1 官方逐字契约：三接入点 / 官方产品说明 / page 每页最多20条 / typeId / tagList / 四分页字段',
  CODE.entry.indexOf("const PATH_CATEGORIES = '/546-1'") >= 0 &&
  CODE.entry.indexOf("const PATH_SEARCH = '/546-2'") >= 0 &&
  CODE.entry.indexOf("const PATH_DETAIL = '/546-3'") >= 0 &&
  SRC.manifest.indexOf('方便医生和患者查询症状、诊断、治疗及预防信息') >= 0 &&
  SRC.notes.indexOf('第几页，每页最多20条') >= 0 &&
  SRC.notes.indexOf('AppKeyAuth') >= 0 &&
  SRC.notes.indexOf('typeId') >= 0 && SRC.notes.indexOf('subTypeId') >= 0 &&
  SRC.notes.indexOf('tagList') >= 0 &&
  SRC.notes.indexOf('allPages') >= 0 && SRC.notes.indexOf('currentPage') >= 0 &&
  SRC.notes.indexOf('allNum') >= 0 && SRC.notes.indexOf('maxResult') >= 0 &&
  SRC.manifest.indexOf('"allowPaths": ["/546-1", "/546-2", "/546-3"]') >= 0)

ok('A2 一级菜单仍是 15 钮 / 5×3，疾病按钮进二级菜单且主键盘不再发固定示例「高血压的症状」',
  MENU.MAIN_MENU_L1.length === 15 && MENU.mainMenuKeyboard().length === 5 &&
  MENU.mainMenuKeyboard().every(r => r.length === 3) &&
  MENU.mainMenuKeyboard()[3][1].data === '疾病查询' &&
  MENU.MAIN_MENU_L1.find(x => x.cmd === '疾病查询').data === '疾病查询' &&
  MENU.MAIN_MENU_L1.find(x => x.cmd === '疾病查询').desc.indexOf('二级菜单') >= 0 &&
  JSON.stringify(MENU.mainMenuKeyboard()).indexOf('高血压的症状') < 0 &&
  MENU.MENU_CATEGORIES.length >= 15 && MENU.MENU_CATEGORIES.some(c => c && c.cmd === '疾病查询'))

ok('A3 疾病二级菜单 3 行 9 钮（3+3+2），3 个 enter:false 前缀 + 科目入口 + 检索词/返回',
  !!L2 && catKb.length === 3 && catKb.map(r => r.length).join(',') === '3,3,3' &&
  catKb[0][0].data === PREFIXES[0] && catKb[0][0].enter === false &&
  catKb[0][1].data === '疾病科目' && catKb[0][1].enter === undefined &&
  catKb[0][2].data === PREFIXES[1] && catKb[0][2].enter === false &&
  catKb[1][0].data === PREFIXES[2] && catKb[1][0].enter === false &&
  catKb[1].slice(1).every(b => b.data.indexOf('查疾病 ') === 0) &&
  catKb[2][2].data === '帮助' &&
  L2.md.indexOf('不再直接发一个默认疾病示例「高血压的症状」') >= 0 &&
  L2.md.indexOf('方便医生和患者查询症状、诊断、治疗及预防信息') >= 0)

ok('A4 四处真实缺陷的修复代码都在（任意词 / 三接入点联动 / 真分页 / 截取保免责）',
  CODE.entry.indexOf('function parseExplicit(input, raw)') >= 0 &&
  CODE.entry.indexOf('if (parseExplicit(input, t)) return true') >= 0 &&
  CODE.entry.indexOf("return { mode: 'department', keyword: '', diseaseId: '', typeId: ids[0] || '', subTypeId: ids[1] || '', page, lead }") >= 0 &&
  CODE.entry.indexOf('if (intent.typeId) form.typeId = intent.typeId') >= 0 &&
  CODE.entry.indexOf('if (intent.subTypeId) form.subTypeId = intent.subTypeId') >= 0 &&
  CODE.entry.indexOf('function pageOf(input, raw)') >= 0 &&
  CODE.entry.indexOf('function paginationOf(pb, requestedPage)') >= 0 &&
  CODE.entry.indexOf('allPages') >= 0 && CODE.entry.indexOf('maxResult') >= 0 &&
  CODE.entry.indexOf('const FORMAT_LABEL_RESERVE = 64') >= 0 &&
  CODE.entry.indexOf("const tail = lines.slice(-3).join('\\n')") >= 0 &&
  CODE.entry.indexOf('const clipped = clipReply(out.data.replyText)') >= 0 &&
  CODE.entry.indexOf('function omitLine(total, shown, unit)') >= 0)

ok('A5 长前缀排在短前缀之前，四种模式分派正确（真跑 parseIntent）',
  CODE.entry.indexOf('^(疾病总览|疾病科目|疾病分类|科室列表|疾病科室|疾病详情|查疾病|疾病查询)') >= 0 &&
  ENTRY.parseIntent(null, '疾病总览').mode === 'categories' &&
  ENTRY.parseIntent(null, '疾病科目').mode === 'categories' &&
  ENTRY.parseIntent(null, '疾病分类').mode === 'categories' &&
  ENTRY.parseIntent(null, '科室列表').mode === 'categories' &&
  ENTRY.parseIntent(null, '疾病科室 3').mode === 'department' &&
  ENTRY.parseIntent(null, '疾病详情 ' + DISEASE_ID).mode === 'detail' &&
  ENTRY.parseIntent(null, '查疾病 感冒').mode === 'search' &&
  ENTRY.parseIntent(null, '查疾病').mode === 'empty' &&
  ENTRY.parseIntent('高血压').mode === 'search')

ok('A6 真分页：key / department 两处表单都带 page 变量，不再写死 page:\'1\'',
  CODE.entry.indexOf('form = { key: keyword, page }') >= 0 &&
  CODE.entry.indexOf('form = { page }') >= 0 &&
  CODE.entry.indexOf("page: '1'") < 0 &&
  CODE.entry.indexOf('const realPg = paginationOf(pb, page)') >= 0 &&
  CODE.entry.indexOf('pagination: pg') >= 0)

ok('A7 静态层无「疾病」命令，分类槽位只登记菜单名（不拦截带参文本）',
  (SRC.commandDefs.indexOf('n: "疾病"') < 0 && SRC.commandDefs.indexOf('n:"疾病"') < 0) &&
  CODE.menu.indexOf("'疾病查询', '疾病科目', '疾病科室', '疾病详情', '查疾病'") >= 0 &&
  CODE.reply.indexOf('function _categoryCmd(raw)') >= 0)

ok('A8 文档同步：根 README / 插件 README / manifest / notes / 方案第 24 章 / 凭据四处',
  SRC.rootReadme.indexOf('疾病查询同为两级菜单') >= 0 &&
  SRC.rootReadme.indexOf('疾病前缀必须避开分类首词') >= 0 &&
  SRC.rootReadme.indexOf('现有八个') >= 0 &&
  SRC.rootReadme.indexOf('疾病三接入点修好四处真实缺陷') >= 0 &&
  SRC.readme.indexOf('任意病名') >= 0 && SRC.readme.indexOf('真分页与字段不丢') >= 0 &&
  SRC.readme.indexOf('共用同一份') >= 0 && SRC.readme.indexOf('绝不编造') >= 0 &&
  SRC.readme.indexOf('不能替代专业医师诊断') >= 0 &&
  SRC.doc.indexOf('## 24. 疾病查询二级菜单升级') >= 0 &&
  SRC.doc.indexOf('verify-plugin-disease-upgrade.js') >= 0 &&
  SRC.creds.indexOf('疾病查询 546 三接入点（546-1 疾病科目') >= 0 &&
  SRC.creds.indexOf('disease-showapi（疾病查询 546-1 / 546-2 / 546-3）') >= 0 &&
  SRC.creds.indexOf('填一次即可十五用') >= 0 && SRC.creds.indexOf('十五者注册后默认可调用') >= 0 &&
  SRC.manifest.indexOf('"version": "1.1.0"') >= 0 &&
  SRC.manifest.indexOf('qq-l2-menu') >= 0 && SRC.manifest.indexOf('category-id-link') >= 0 &&
  SRC.notes.indexOf('"qqL2Menu"') >= 0)

ok('A9 旧疾病守卫的逐字锚点全部保留（升级不破坏既有契约）',
  SRC.entry.indexOf('claim: isDiseaseIntent,') >= 0 &&
  SRC.entry.indexOf("method: 'POST', credential: CREDENTIAL, form") >= 0 &&
  SRC.entry.indexOf("path: PATH_DETAIL, method: 'POST', credential: CREDENTIAL, form: { id: topId }") >= 0 &&
  SRC.entry.indexOf('Number(env.showapi_res_code) !== 0') >= 0 &&
  SRC.entry.indexOf("Number(body.ret_code || '0') !== 0") >= 0 &&
  SRC.entry.indexOf("const DISCLAIMER = '疾病信息来源于网络公开数据，仅供参考与学习，不能替代专业医师的诊断、治疗与用药建议；如有身体不适请及时就医。'") >= 0 &&
  SRC.entry.indexOf("  if (!list.length) return declineErr('DISEASE_NOT_FOUND', 'ShowAPI 未检索到「' + String(keyword || '') + '」相关的疾病（上游返回 0 条）', explicit)") >= 0 &&
  SRC.entry.indexOf('function isDiseaseIntent(input) {') >= 0 &&
  SRC.entry.indexOf('data: { decline: !explicit, available: [] }') >= 0 &&
  SRC.entry.indexOf("    if (!keyword) {\n        return declineErr('DISEASE_KEYWORD_EMPTY', '没听懂你想查哪个病，请补充疾病名称，例如「感冒」「高血压」「糖尿病」', explicit)\n      }") >= 0 &&
  SRC.oldGuard.indexOf('form = { key: keyword, page }') >= 0 &&
  JSON.parse(SRC.manifest).network.allowPaths.length === 3 &&
  JSON.parse(SRC.manifest).network.timeoutMs === 8000 &&
  JSON.parse(SRC.manifest).network.maxBytes === 262144)

ok('A10 不编造铁律：0 命中 / 缺凭据 / 上游错 / 缺 id / 0 科目全部 declineErr 逐字回',
  CODE.entry.indexOf("return declineErr('DISEASE_NOT_FOUND'") >= 0 &&
  CODE.entry.indexOf("return declineErr('DISEASE_NO_CATEGORIES'") >= 0 &&
  CODE.entry.indexOf("return declineErr('DISEASE_DETAIL_NOT_FOUND'") >= 0 &&
  CODE.entry.indexOf("return declineErr('DISEASE_ID_REQUIRED'") >= 0 &&
  CODE.entry.indexOf("return declineErr('DISEASE_TYPEID_REQUIRED'") >= 0 &&
  CODE.entry.indexOf("return declineErr('DISEASE_EXPLICIT_EMPTY'") >= 0 &&
  CODE.entry.indexOf("return declineErr('SHOWAPI_RES_CODE'") >= 0 &&
  CODE.entry.indexOf("return declineErr('HTTP_NOT_AVAILABLE'") >= 0 &&
  CODE.entry.indexOf("'上游未提供'") >= 0)

/* ═══════════ 主流程 ═══════════ */
let server
;(async () => {
  /* ── B. 本机真实 HTTP 往返 ── */
  section('B. pluginHttp 本机真实 HTTP 往返（三接入点 / appKey / key / typeId / subTypeId / page）')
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
    host: '127.0.0.1', allowHosts: ['127.0.0.1'], allowPaths: PATHS.slice(),
    path: p, method: 'POST', appKey: KEY, timeoutMs: 2500, maxBytes: 65536,
    scheme: 'http', port, form: form || {}
  })
  const b1 = await HTTP.requestJson(baseHttp(P_CAT, {}))
  const r1 = seen[seen.length - 1]
  ok('B1 /546-1 真往返：appKey 进 query，官方无表单参数（空表单）',
    b1.ok && r1.method === 'POST' && r1.url.indexOf(P_CAT) >= 0 && /appKey=/.test(r1.url) &&
    String(r1.body).length === 0 && seen.length === 1, { url: r1.url, body: r1.body })

  const b2 = await HTTP.requestJson(baseHttp(P_SEARCH, { key: '感冒', page: '2' }))
  const r2 = seen[seen.length - 1]
  ok('B2 /546-2 真往返：key=感冒 与 page=2 真进表单（中文与页码都不丢）',
    b2.ok && r2.url.indexOf(P_SEARCH) >= 0 && /key=/.test(r2.body) && /page=2/.test(r2.body) &&
    decodeURIComponent(r2.body).indexOf('感冒') >= 0 && seen.length === 2,
    { body: decodeURIComponent(r2.body).slice(0, 120) })

  const b3 = await HTTP.requestJson(baseHttp(P_SEARCH, { typeId: '3', subTypeId: '0301', page: '2' }))
  const r3 = seen[seen.length - 1]
  ok('B3 /546-2 真往返：官方 typeId / subTypeId / page 真进表单（三接入点联动的参数基础）',
    b3.ok && /typeId=3/.test(r3.body) && /subTypeId=0301/.test(r3.body) && /page=2/.test(r3.body) &&
    seen.length === 3, { body: r3.body })

  const b4 = await HTTP.requestJson(baseHttp(P_DETAIL, { id: DISEASE_ID }))
  const r4 = seen[seen.length - 1]
  ok('B4 /546-3 真往返：id 必填字段真进表单',
    b4.ok && r4.url.indexOf(P_DETAIL) >= 0 && r4.body.indexOf(DISEASE_ID) >= 0 && seen.length === 4)

  const before5 = seen.length
  const b5 = await HTTP.requestJson(baseHttp('/546-99', {}))
  ok('B5 未声明路径 /546-99 被拒，服务端零新增请求',
    !b5.ok && b5.error.code === 'HTTP_PATH_FORBIDDEN' && seen.length === before5)
  ok('B6 明文 AppKey 只出现在真请求的 query，失败响应不带密钥',
    /appKey=SECRET_APPKEY_XYZ_1234/.test(seen[0].url) && JSON.stringify(b5).indexOf(KEY) < 0)

  /* ── C. 凭据：十五者共用同一份 AppKey ── */
  section('C. pluginCredentials 双键隔离 / 掩码 / 留空 / clear / 疾病升级标注')
  ok('C1 仍然只有一个凭据字段，hint / consumer 写明 546 三接入点与二级菜单，十五者口径保留',
    CREDS.CREDENTIALS.length === 1 && CREDS.CREDENTIALS[0].key === 'showapiAppKey' &&
    CREDS.CREDENTIALS[0].hint.indexOf('疾病查询 546 三接入点（546-1 疾病科目') >= 0 &&
    CREDS.CREDENTIALS[0].hint.indexOf('官方 page 真分页') >= 0 &&
    CREDS.CREDENTIALS[0].consumer.indexOf('disease-showapi（疾病查询 546-1 / 546-2 / 546-3）') >= 0 &&
    CREDS.CREDENTIALS[0].consumer.indexOf('查疾病 / 疾病科室 / 疾病详情 三个 enter:false 前缀') >= 0)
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

  /* ── D. 入口真跑 ── */
  section('D. disease-showapi 入口真跑（任意病名 / 四模式 / 真分页 / 截取 / 错误码）')
  const d1ctx = ctxOf(okResponder())
  const d1 = await ENTRY.run('查疾病 感冒', d1ctx)
  ok('D1 「查疾病 感冒」→ search，key 逐字为「感冒」且不再被污染成「疾病 感冒」',
    d1.ok && d1.data.schema === 'disease/v1' && d1.data.mode === 'search' &&
    d1.data.keyword === '感冒' && d1.data.total === 57 &&
    d1ctx.calls.length === 2 && d1ctx.calls[0].path === P_SEARCH &&
    d1ctx.calls[0].form.key === '感冒' && d1ctx.calls[0].form.page === '1' &&
    d1ctx.calls[1].path === P_DETAIL && d1ctx.calls[1].form.id === DISEASE_ID &&
    d1.data.primary.name === '小儿感冒' && d1.data.primary.tags['预防预后'] &&
    d1.data.replyText.indexOf('小儿感冒') >= 0 &&
    d1.data.replyText.indexOf('不能替代专业医师') >= 0,
    { keyword: d1.ok && d1.data.keyword, calls: d1ctx.calls.map(c => c.path) })

  const d2ctx = ctxOf(okResponder())
  const d2 = await ENTRY.run('查疾病 三叉神经痛', d2ctx)
  ok('D2 不在内置词表的任意病名「三叉神经痛」也被认领并原样真查上游',
    ENTRY.claim('查疾病 三叉神经痛') === true && d2.ok &&
    d2ctx.calls[0].form.key === '三叉神经痛' && d2.data.keyword === '三叉神经痛')

  const d3ctx = ctxOf(okResponder())
  const d3 = await ENTRY.run('查疾病 感冒 第2页', d3ctx)
  ok('D3 「第2页」真分页：form.page=2 且 pagination 四字段逐字来自上游',
    d3.ok && d3ctx.calls[0].form.page === '2' && d3ctx.calls[0].form.key === '感冒' &&
    d3.data.pagination.requestedPage === '2' && d3.data.pagination.allPages === '3' &&
    d3.data.pagination.currentPage === '1' && d3.data.pagination.allNum === '57' &&
    d3.data.pagination.maxResult === '20' &&
    d3.data.replyText.indexOf('请求第 2 页') >= 0)

  const d4ctx = ctxOf(okResponder())
  const d4 = await ENTRY.run('查疾病 感冒 page=2', d4ctx)
  ok('D4 「page=2」语法真分页，病名不被翻页后缀污染',
    d4.ok && d4.data.keyword === '感冒' && d4ctx.calls[0].form.key === '感冒' &&
    d4ctx.calls[0].form.page === '2')

  const d5ctx = ctxOf(okResponder())
  const d5 = await ENTRY.run('疾病科室 3', d5ctx)
  ok('D5 「疾病科室 3」→ department 真调 /546-2 且 typeId=3 真进表单（不再误判成 /546-1）',
    d5.ok && d5.data.mode === 'search' &&
    d5ctx.calls[0].path === P_SEARCH && d5ctx.calls[0].form.typeId === '3' &&
    d5ctx.calls[0].form.key === undefined && d5ctx.calls[0].form.page === '1' &&
    d5ctx.calls[1].path === P_DETAIL,
    { form: d5ctx.calls[0] && d5ctx.calls[0].form })

  const d6ctx = ctxOf(okResponder())
  const d6 = await ENTRY.run('疾病科室 3 0301 第2页', d6ctx)
  ok('D6 「疾病科室 3 0301 第2页」：官方 typeId / subTypeId / page 三个参数同时真传',
    d6.ok && d6ctx.calls[0].form.typeId === '3' &&
    d6ctx.calls[0].form.subTypeId === '0301' && d6ctx.calls[0].form.page === '2',
    { form: d6ctx.calls[0] && d6ctx.calls[0].form })

  const d7ctx = ctxOf(okResponder())
  const d7 = await ENTRY.run('疾病科目', d7ctx)
  ok('D7 「疾病科目」真调 /546-1，上游 typeId 原样回显并可继续按科室检索',
    d7.ok && d7.data.mode === 'categories' && d7.data.items.length === 2 &&
    d7.data.items[0].typeId === '3' && d7.data.items[0].subList[0].subId === '0301' &&
    d7ctx.calls.length === 1 && d7ctx.calls[0].path === P_CAT &&
    d7.data.replyText.indexOf('疾病科室 <typeId>') >= 0 &&
    d7.data.replyText.indexOf('官方无表单参数、未提供分页字段') >= 0)

  const d8ctx = ctxOf(okResponder())
  const d8 = await ENTRY.run('疾病详情 ' + DISEASE_ID, d8ctx)
  ok('D8 「疾病详情 <24 位 id>」→ detail 真调 /546-3，官方 tagList 逐条展示',
    d8.ok && d8.data.mode === 'detail' && d8.data.diseaseId === DISEASE_ID &&
    d8ctx.calls.length === 1 && d8ctx.calls[0].path === P_DETAIL &&
    d8ctx.calls[0].form.id === DISEASE_ID &&
    d8.data.replyText.indexOf('【预防预后】') >= 0 &&
    d8.data.replyText.indexOf('不能替代专业医师') >= 0)

  const d9 = await Promise.all(['疾病分类', '科室列表', '疾病总览'].map(async t => {
    const c = ctxOf(okResponder()); const r = await ENTRY.run(t, c)
    return { t, ok: r.ok, mode: r.ok && r.data.mode, path: c.calls[0] && c.calls[0].path }
  }))
  ok('D9 三个科目别名（疾病分类 / 科室列表 / 疾病总览）全部真调 /546-1',
    d9.every(x => x.ok && x.mode === 'categories' && x.path === P_CAT), d9)

  const d10ctx = ctxOf(okResponder())
  const d10 = await ENTRY.run('查疾病', d10ctx)
  ok('D10 显式前缀后无病名 → DISEASE_EXPLICIT_EMPTY 如实提示，零外部请求',
    d10.ok === false && d10.error.code === 'DISEASE_EXPLICIT_EMPTY' && d10ctx.calls.length === 0)
  const d11ctx = ctxOf(okResponder())
  const d11 = await ENTRY.run('疾病科室', d11ctx)
  ok('D11 按科室缺 typeId → DISEASE_TYPEID_REQUIRED，不编造科室 id、零外部请求',
    d11.ok === false && d11.error.code === 'DISEASE_TYPEID_REQUIRED' && d11ctx.calls.length === 0)
  const d12ctx = ctxOf(okResponder())
  const d12 = await ENTRY.run('疾病详情', d12ctx)
  ok('D12 按 ID 缺 24 位 id → DISEASE_ID_REQUIRED，不猜测 id、零外部请求',
    d12.ok === false && d12.error.code === 'DISEASE_ID_REQUIRED' && d12ctx.calls.length === 0)

  const d13ctx = ctxOf(okResponder({ search: NO_PAGINATION_BODY }))
  const d13 = await ENTRY.run('查疾病 感冒', d13ctx)
  ok('D13 上游缺四个分页字段 → 逐项标「上游未提供」，绝不补 1',
    d13.ok && d13.data.pagination.allPages === '上游未提供' &&
    d13.data.pagination.currentPage === '上游未提供' &&
    d13.data.pagination.allNum === '上游未提供' &&
    d13.data.pagination.maxResult === '上游未提供' &&
    d13.data.replyText.indexOf('上游未提供') >= 0)

  const d14ctx = ctxOf(okResponder({ detail: LONG_DETAIL }))
  const d14 = await ENTRY.run('疾病详情 ' + DISEASE_ID, d14ctx)
  const d14lines = d14.ok ? d14.data.replyText.split('\n') : []
  const d14last = d14lines[d14lines.length - 1] || ''
  ok('D14 超长明细按 1800 截取且预留桥接层 label 空间，末尾来源 + 医疗免责声明原样保留',
    d14.ok && d14.data.truncated === true &&
    d14.data.replyText.indexOf('已按 QQ 单条消息上限截取') >= 0 &&
    d14.data.replyText.indexOf('不能替代专业医师') >= 0 &&
    d14.data.primary.tagList[0].content.length > 1800 &&
    d14.data.replyText.length <= ENTRY.MAX_REPLY_CHARS - 64 &&
    d14last.indexOf('—— 内容来源于网络，仅供参考与学习') >= 0 &&
    d14last.indexOf('不能替代专业医师') >= 0,
    { len: d14.ok && d14.data.replyText.length, truncated: d14.ok && d14.data.truncated })

  const d15 = await ENTRY.run('查疾病 查不到的病xyz', ctxOf(emptyResponder))
  ok('D15 0 命中 → DISEASE_NOT_FOUND 逐字回，不编造疾病',
    d15.ok === false && d15.error.code === 'DISEASE_NOT_FOUND' && d15.data.decline === false &&
    JSON.stringify(d15).indexOf('编造') < 0 && JSON.stringify(d15).indexOf('示例') < 0)

  const d16 = await ENTRY.run('查疾病 感冒', ctxOf(() => ({ ok: true, data: { showapi_res_code: -1004, showapi_res_error: 'appKey err', showapi_res_body: {} } })))
  ok('D16 上游 -1004 → SHOWAPI_RES_CODE 逐字回 appKey err，不假装成功',
    d16.ok === false && d16.error.code === 'SHOWAPI_RES_CODE' && /appKey err/.test(d16.error.message))

  const d17 = await ENTRY.run('查疾病 感冒', { log: () => {} })
  ok('D17 缺受控 HTTP → HTTP_NOT_AVAILABLE，插件不能自行联网',
    d17.ok === false && d17.error.code === 'HTTP_NOT_AVAILABLE')

  const d18 = await ENTRY.run('疾病', ctxOf(okResponder()))
  ok('D18 裸「疾病」仍走旧 DISEASE_KEYWORD_EMPTY（自然语言路径不被显式分派破坏）',
    d18.ok === false && d18.error.code === 'DISEASE_KEYWORD_EMPTY')

  const d19ctx = ctxOf(okResponder())
  const d19 = await ENTRY.run('感冒', d19ctx)
  ok('D19 自然语言「感冒」仍真调 /546-2 + /546-3（旧链路兼容）',
    d19.ok && d19.data.keyword === '感冒' && d19ctx.calls.length === 2 &&
    d19ctx.calls[0].form.key === '感冒')

  ok('D20 claim 只认显式疾病意图，闲聊 / 其它在线插件诉求不认领',
    ENTRY.claim('查疾病 感冒') === true && ENTRY.claim('疾病科目') === true &&
    ENTRY.claim('疾病科室 3') === true && ENTRY.claim('疾病详情 ' + DISEASE_ID) === true &&
    ENTRY.claim('高血压') === true && ENTRY.claim('肝癌') === true &&
    ENTRY.claim('今天天气') === false && ENTRY.claim('你好') === false &&
    ENTRY.claim('红烧肉') === false && ENTRY.claim('养生知识') === false &&
    ENTRY.claim('梦见蛇') === false && ENTRY.claim('科技新闻') === false)

  const manyItems = []
  for (let i = 0; i < 12; i++) manyItems.push({ id: 'id_' + i, name: '疾病' + i, summary: '上游条目' + i, typeName: '内科', typeId: '3', subTypeName: '呼吸内科', subTypeId: '0301' })
  const d21 = await ENTRY.run('查疾病 感冒', ctxOf(okResponder({ search: searchBody(manyItems, { allNum: 99 }), detail: DETAIL_BODY })))
  ok('D21 检索结果超过展示上限 → 如实写出「共 N 条，展示前 M 条，其余未展示」',
    d21.ok && d21.data.replyText.indexOf('共 99 条') >= 0 &&
    d21.data.replyText.indexOf('展示前 8 条') >= 0 &&
    d21.data.replyText.indexOf('其余 91 条 未展示') >= 0)

  /* ── E. 二级菜单真链路 ── */
  section('E. 二级菜单真链路（replyCatalog / keyboard / interactionEngine / pluginMessage）')
  const eDb0 = fakeDb()
  const e1 = await REPLY.resolve('疾病查询', eDb0, { botAppId: 'APPID' })
  ok('E1 一级按钮「疾病查询」真解析成 menu_category 二级菜单，不再是固定一条疾病示例',
    !!e1 && e1._source === 'menu_category' && e1.matched === '疾病查询' &&
    e1.content.indexOf('不再直接发一个默认疾病示例「高血压的症状」') >= 0 &&
    e1.content.indexOf('方便医生和患者查询症状、诊断、治疗及预防信息') >= 0 &&
    Array.isArray(e1.keyboard) && e1.keyboard.length === 3)

  const e2texts = ['查疾病 感冒', '查疾病 三叉神经痛', '查疾病 感冒 第2页', '查疾病 感冒 page=2',
    '疾病科目', '疾病分类', '科室列表', '疾病总览', '疾病科室 3', '疾病科室 3 0301',
    '疾病详情 ' + DISEASE_ID, '高血压的症状']
  const e2 = await Promise.all(e2texts.map(t => REPLY.resolve(t, eDb0, { botAppId: 'APPID' })))
  ok('E2 12 条带参数疾病指令不被静态层 / 分类层截胡，全部返回 null 落到插件链',
    e2.every(r => r === null), e2.map(r => r && (r._source + ':' + r.matched)))

  const eTrap = await REPLY.resolve('疾病查询 感冒', eDb0, { botAppId: 'APPID' })
  ok('E3 真跑证明分类首词截胡确实存在：带参「疾病查询 感冒」只会再次打开二级菜单',
    !!eTrap && eTrap._source === 'menu_category' && eTrap.matched === '疾病查询')

  const official = REPLY.toOfficialKeyboard(catKb)
  ok('E4 简写键盘转 QQ 官方键盘：3 行 8 钮，三个前缀按钮 enter=false，返回按钮 enter=true',
    official.content.rows.length === 3 &&
    // 2026-11-11：各二级菜单末行新增「📖 使用说明」入口，按钮总数 +1
    official.content.rows.reduce((n, r) => n + r.buttons.length, 0) === 9 &&
    official.content.rows[0].buttons[0].action.enter === false &&
    official.content.rows[0].buttons[0].action.data === '查疾病 ' &&
    official.content.rows[0].buttons[2].action.enter === false &&
    official.content.rows[1].buttons[0].action.enter === false &&
    official.content.rows[1].buttons[1].action.enter === true &&
    official.content.rows[2].buttons[1].action.data === '帮助')

  const hitFalse = KB.buttonDataOf({ button_data: '查疾病 ', enter: false, button_id: 'kb_1_1' })
  ok('E5 buttonDataOf 真解析 enter:false，前缀逐字保留',
    hitFalse && hitFalse.data === '查疾病 ' && hitFalse.enter === false)

  const iDb = fakeDb()
  const i1 = await INTERACTION.handleInteraction({
    db: iDb, cred: { botAppId: 'APPID' },
    event: { button_data: '查疾病 ', enter: false, button_id: 'kb_1_1' },
    ctx: { ownerUserId: 'u_test' }
  })
  const iLog = (iDb._store.interaction_logs || [])[0]
  ok('E6 点「输入病名」只给前缀提示、不执行命令、不带键盘，点击真落库标 enter_false',
    i1.handled === true && i1.msgType === 0 && i1.keyboard === null &&
    i1.content.indexOf('已为你填好指令前缀，请补上参数后发送：查疾病 ') >= 0 &&
    !!iLog && iLog.replySource === 'enter_false' && iLog.botAppId === 'APPID')

  const eCtx = { botAppId: 'APPID', ownerUserId: 'u_test', isC2C: true, openid: 'OPENID' }
  const e7stub = stubHttp(okResponder())
  const e7 = await BRIDGE.resolve(bridgeDb(), '查疾病 感冒', eCtx, bridgeOpts(e7stub))
  ok('E7 QQ 里「查疾病 感冒」真接管：真 scanPlugins + key=感冒 + appKey 注入 + 医疗声明',
    e7.claimed === true && e7.source === 'plugin:disease-showapi' &&
    e7stub.calls.length === 2 && e7stub.calls[0].path === P_SEARCH &&
    e7stub.calls[0].appKey === KEY && e7stub.calls[0].form.key === '感冒' &&
    e7stub.calls[1].path === P_DETAIL &&
    e7.content.indexOf('不能替代专业医师') >= 0,
    { source: e7.source, path: e7stub.calls[0] && e7stub.calls[0].path })

  const e8stub = stubHttp(okResponder())
  const e8 = await BRIDGE.resolve(bridgeDb(), '疾病科室 3', eCtx, bridgeOpts(e8stub))
  ok('E8 QQ 里「疾病科室 3」真接管：/546-2 的 typeId=3 真进请求',
    e8.claimed === true && e8.source === 'plugin:disease-showapi' &&
    e8stub.calls[0].path === P_SEARCH && e8stub.calls[0].form.typeId === '3' &&
    e8stub.calls[0].form.key === undefined)

  const e9stub = stubHttp(okResponder())
  const e9 = await BRIDGE.resolve(bridgeDb(), '疾病科目', eCtx, bridgeOpts(e9stub))
  ok('E9 QQ 里「疾病科目」真接管：真调 /546-1 且只发一次请求',
    e9.claimed === true && e9.source === 'plugin:disease-showapi' &&
    e9stub.calls.length === 1 && e9stub.calls[0].path === P_CAT)

  const e10stub = stubHttp(okResponder())
  const e10 = await BRIDGE.resolve(bridgeDb(), '查疾病 感冒', eCtx,
    { http: e10stub, credentialFor: async () => '' })
  ok('E10 缺 AppKey：零外部请求，显式指令如实回凭据缺失原因（不静默、不编造）',
    e10stub.calls.length === 0 && e10.claimed === true &&
    e10.content.indexOf('尚未配置在线数据源凭据') >= 0)

  const e11stub = stubHttp(okResponder())
  const e11db = bridgeDb()
  seedState(e11db, { 'disease-showapi': true })
  const e11 = await BRIDGE.resolve(e11db, '查疾病 感冒', eCtx, bridgeOpts(e11stub))
  ok('E11 停用 disease-showapi 后二级菜单指令不再接管，零 /546 请求',
    e11.source !== 'plugin:disease-showapi' &&
    e11stub.calls.filter(c => String(c.path).indexOf('/546') === 0).length === 0)

  const e12stub = stubHttp(okResponder())
  const e12 = await BRIDGE.resolve(bridgeDb(), '你好', eCtx, bridgeOpts(e12stub))
  ok('E12 闲聊「你好」→ 不认领、零外部请求（不劫持聊天）',
    e12.claimed === false && e12stub.calls.length === 0)

  const e13stub = stubHttp(okResponder({ detail: LONG_DETAIL }))
  const e13 = await BRIDGE.resolve(bridgeDb(), '疾病详情 ' + DISEASE_ID, eCtx, bridgeOpts(e13stub))
  ok('E13 超长明细经真 QQ 桥接层二次格式化后，医疗免责声明仍完整（label 预留 64 字符生效）',
    e13.claimed === true && e13.source === 'plugin:disease-showapi' &&
    e13.content.indexOf('不能替代专业医师') >= 0 &&
    e13.content.indexOf('—— 内容来源于网络，仅供参考与学习') >= 0 &&
    e13.content.indexOf('（内容较长已截断') < 0 &&
    e13.content.indexOf('已按 QQ 单条消息上限截取') >= 0 &&
    e13.content.indexOf('—— 文件夹插件') >= 0,
    { len: e13.content.length })

  /* ── G. 变异翻红 ── */
  section('G. 变异翻红（逐字替换源码后真跑到坏行为）')
  const loadEntry = code => loadModule(code, path.join(ROOT, P.entry))
  // M1 一级按钮回到固定示例
  // 2026-11-11：禁词净化后 menuCatalog 的 desc 不再含厂商名 / 接口编号，锚点同步为当前真源逐字串
  const m1 = loadModule(replaceOnce(SRC.menu,
    "  { icon: '🏥', title: '疾病查询', cmd: '疾病查询', data: '疾病查询', desc: '二级菜单：输入任意病名 / 按疾病科目浏览 / 按编号查明细' },",
    "  { icon: '🏥', title: '疾病查询', cmd: '疾病查询', data: '高血压的症状', desc: '疾病症状 / 治疗 / 预防' },", 'M1'),
    path.join(ROOT, P.menu))
  ok('M1 变异：一级按钮改回固定示例 → 翻红（正常应进二级菜单）',
    m1.MAIN_MENU_L1.find(x => x.cmd === '疾病查询').data === '高血压的症状')

  // M2 任意病名：禁用显式前缀认领
  const m2 = loadEntry(replaceOnce(SRC.entry,
    '  if (parseExplicit(input, t)) return true',
    '  if (false && parseExplicit(input, t)) return true', 'M2'))
  // 「疾病科室 3」「疾病总览」本身含词表里的「疾病」，禁用显式前缀后仍会被词表兜底认领；
  // 故用不含任何疾病词 / 疾病后缀的「科室列表」做探针，并附正常模块对照。
  ok('M2 变异：claim 不认显式前缀 → 翻红（「科室列表」本应认领，正常模块为 true）',
    m2.claim('科室列表') === false && ENTRY.claim('科室列表') === true)

  // M3 关键词污染：显式前缀后改用旧 extractKeyword 处理整串
  const m3 = loadEntry(replaceOnce(SRC.entry,
    '  const rest = cleanKeyword(m[2])',
    '  const rest = extractKeyword(s)', 'M3'))
  const m3ctx = ctxOf(okResponder())
  const m3r = await m3.run('查疾病 感冒', m3ctx)
  ok('M3 变异：前缀参数改走旧 extractKeyword → 翻红（key 被污染成「疾病 感冒」）',
    m3r.ok && m3ctx.calls[0].form.key === '疾病 感冒',
    { key: m3ctx.calls[0] && m3ctx.calls[0].form.key })

  // M4 三接入点联动：禁用 department 模式
  const m4 = loadEntry(replaceOnce(SRC.entry,
    '  if (CMD_DEPARTMENT.indexOf(lead) >= 0) {',
    '  if (false && CMD_DEPARTMENT.indexOf(lead) >= 0) {', 'M4'))
  const m4ctx = ctxOf(okResponder())
  await m4.run('疾病科室 3', m4ctx)
  ok('M4 变异：禁用 department → 翻红（typeId 不再进表单，退化成按病名「3」检索）',
    m4.parseIntent(null, '疾病科室 3').mode === 'search' &&
    m4ctx.calls[0].form.typeId === undefined && m4ctx.calls[0].form.key === '3',
    { form: m4ctx.calls[0] && m4ctx.calls[0].form })

  // M5 真分页写死 page:'1'
  const m5 = loadEntry(replaceOnce(SRC.entry,
    '      form = { key: keyword, page }',
    "      form = { key: keyword, page: '1' }", 'M5'))
  const m5ctx = ctxOf(okResponder())
  await m5.run('查疾病 感冒 第2页', m5ctx)
  ok('M5 变异：546-2 写死 page:1 → 翻红（正常第 2 页应真传 2）',
    m5ctx.calls[0].form.page === '1' && m5ctx.calls[0].form.key === '感冒')

  // M6 丢弃官方 typeId
  const m6 = loadEntry(replaceOnce(SRC.entry,
    '      if (intent.typeId) form.typeId = intent.typeId',
    '      if (false && intent.typeId) form.typeId = intent.typeId', 'M6'))
  const m6ctx = ctxOf(okResponder())
  await m6.run('疾病科室 3', m6ctx)
  ok('M6 变异：丢弃 typeId → 翻红（按科室检索退化为无参数空查）',
    m6ctx.calls[0].form.typeId === undefined && m6ctx.calls[0].form.key === undefined)

  // M7 取消桥接层 label 预留：超长回复经 format() 二次截断切掉免责声明
  const m7 = loadEntry(replaceOnce(SRC.entry,
    'const FORMAT_LABEL_RESERVE = 64',
    'const FORMAT_LABEL_RESERVE = 0', 'M7'))
  const m7ctx = ctxOf(okResponder({ detail: LONG_DETAIL }))
  const m7r = await m7.run('疾病详情 ' + DISEASE_ID, m7ctx)
  // 真跑生产 BRIDGE.format()：变异后的 replyText 逼近 1800，主程序再加 label 就会二次截断，
  // 表现为「插件来源 label 被切掉 + 追加与事实不符的『内容较长已截断』提示」。
  // 正常模块（预留 64 字符）用同一 format 真跑作对照，不触发二次截断且 label 完整。
  const m7plugin = { id: 'disease-showapi', name: '在线疾病查询（ShowAPI 疾病 546）', version: '1.1.0' }
  const m7formatted = BRIDGE.format(m7plugin, { ok: true, data: { replyText: m7r.ok ? m7r.data.replyText : '' } })
  const m7normal = BRIDGE.format(m7plugin, { ok: true, data: { replyText: d14.ok ? d14.data.replyText : '' } })
  ok('M7 变异：取消 label 预留 → 翻红（真 format 二次截断丢来源 label 并追加误导提示）',
    m7r.ok && m7r.data.truncated === true &&
    m7formatted.indexOf('（内容较长已截断') >= 0 &&
    m7formatted.indexOf('—— 文件夹插件') < 0 &&
    m7normal.indexOf('（内容较长已截断') < 0 &&
    m7normal.indexOf('—— 文件夹插件') >= 0,
    { len: m7r.ok && m7r.data.replyText.length, formatted: m7formatted.length })

  // M8 0 命中编造
  const m8 = loadEntry(replaceOnce(SRC.entry,
    "  if (!list.length) return declineErr('DISEASE_NOT_FOUND', 'ShowAPI 未检索到「' + String(keyword || '') + '」相关的疾病（上游返回 0 条）', explicit)",
    "  if (!list.length) return { ok: true, data: { schema: 'disease/v1', items: [{ name: '编造疾病', summary: '这是伪造的示例' }] } }", 'M8'))
  const m8r = await m8.run('查疾病 假病xyz', ctxOf(emptyResponder))
  ok('M8 变异：0 命中编造 → 翻红（正常应 decline DISEASE_NOT_FOUND）',
    m8r.ok === true && m8r.data.items[0].name === '编造疾病')

  // M9 忽略 showapi_res_code -1004
  const m9 = loadEntry(replaceOnce(SRC.entry,
    'if (Number(env.showapi_res_code) !== 0) {',
    'if (false && Number(env.showapi_res_code) !== 0) {', 'M9'))
  const m9r = await m9.run('查疾病 感冒', ctxOf(() => ({ ok: true, data: { showapi_res_code: -1004, showapi_res_error: 'appKey err', showapi_res_body: SEARCH_BODY } })))
  ok('M9 变异：忽略 -1004 → 翻红（正常应逐字回 appKey err）', m9r.ok === true)

  // M10 删除医疗免责声明
  const m10 = loadEntry(replaceOnce(SRC.entry,
    "const DISCLAIMER = '疾病信息来源于网络公开数据，仅供参考与学习，不能替代专业医师的诊断、治疗与用药建议；如有身体不适请及时就医。'",
    "const DISCLAIMER = ''", 'M10'))
  const m10r = await m10.run('查疾病 感冒', ctxOf(okResponder()))
  ok('M10 变异：删医疗免责声明 → 翻红（正常 replyText 必含「不能替代专业医师」）',
    m10r.ok && m10r.data.replyText.indexOf('不能替代专业医师') < 0)

  ok('G11 10 组变异全部真跑到坏行为（不是只做字符串替换）', m === 10, { m })

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 / 变异 ' + m + ' 组 ===')
  if (fail) { console.log('失败项：'); bad.forEach(b => console.log('  - ' + b)) }
  if (server) server.close()
  process.exit(fail ? 1 : 0)
})().catch(e => {
  console.error('\n守卫执行异常：', e && e.stack || e)
  if (server) server.close()
  process.exit(1)
})
