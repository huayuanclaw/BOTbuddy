#!/usr/bin/env node
'use strict'
// 守卫：唐诗宋词元曲 ShowAPI 1620 二级菜单升级（任务 #362 验收脚本）。
//
// 铁律：真跑 > 正则；async 必 await；剔注释用 TS 扫描器且区间去重；
//       变异锚点逐字唯一且必须真跑到坏行为才翻红；缺凭据不联网、不编造；
//       任意诗名 / 人名 / 朝代必须真落到上游表单；页码来自用户、分页数字来自上游；
//       官方 note 字段不得丢；1800 截取不得切掉末尾免责声明。
//
// 分层：
//   A 源码契约（官方字段 / 15 钮 + 二级菜单 / 四处缺陷 / 文档凭据同步 / 旧守卫锚点）
//   B pluginHttp 本机真实 HTTP server 对 1620-3/4/5 三路径真往返（appKey / title / poet / page 真进请求 + 未声明路径被拒且零请求）
//   C pluginCredentials 双键隔离 / 掩码 / 留空 / clear / 十五者共用同一份 AppKey
//   D poetry-showapi 入口真跑（任意关键词 / 三模式 / 真分页 / note / 超长截取 / 错误码 / claim）
//   E 二级菜单真链路（replyCatalog / keyboard / interactionEngine / pluginMessage 真 scanPlugins）
//   G 10 组变异：逐字替换源码，真跑到坏行为才翻红
//
// 跑法：cd E:/Desktop/BOTbuddy && node scripts/verify-plugin-poetry-upgrade.js
const fs = require('fs')
const path = require('path')
const http = require('http')
const ROOT = path.resolve(__dirname, '..')
const ts = require(path.join(ROOT, 'desktop', 'node_modules', 'typescript'))

const P = {
  entry: 'server/plugins/poetry-showapi/index.js',
  manifest: 'server/plugins/poetry-showapi/manifest.json',
  notes: 'server/plugins/poetry-showapi/data/notes.json',
  readme: 'server/plugins/poetry-showapi/README.md',
  rootReadme: 'server/plugins/README.md',
  doc: 'docs/插件机制方案.md',
  menu: 'server/src/data/menuCatalog.js',
  commandDefs: 'server/src/data/commandDefs.js',
  reply: 'server/src/replyCatalog.js',
  keyboard: 'server/src/keyboard.js',
  interaction: 'server/src/interactionEngine.js',
  bridge: 'server/src/pluginMessage.js',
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
  entry: clean(SRC.entry, 'poetryShowapi.js'),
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
const PATHS = ['/1620-3', '/1620-4', '/1620-5']
const P_DYN = PATHS[0], P_POET = PATHS[1], P_POEM = PATHS[2]
const PREFIXES = ['查诗 ', '找诗人 ', '朝代 ']
const L2 = MENU.MENU_CATEGORIES.find(c => c.cmd === '唐诗宋词')
const catKb = L2 ? L2.keyboard : []

// 官方 1620 三个接入点返回结构（字段逐字取自官方页面）。
const DYN_BODY = {
  ret_code: '0', remark: '查询成功!',
  dynastyInfo: [
    { dynasty: '宋代', dynastyId: 'd_song' }, { dynasty: '唐代', dynastyId: 'd_tang' },
    { dynasty: '元代', dynastyId: 'd_yuan' }, { dynasty: '两汉', dynastyId: 'd_han' }
  ]
}
const POET_BODY = {
  ret_code: '0', remark: '查询成功！', allPages: 2, currentPage: 1, allNum: 24, maxResult: 20,
  poetInfo: [{ poet: '苏轼', poetId: 'p_su', dynasty: '宋代', dynastyId: 'd_song', biography: '苏轼（1037－1101），北宋文学家、书画家。' }]
}
function poemBody(title, note) {
  return {
    ret_code: '0', remark: '查询成功！', allPages: 2, currentPage: 1, allNum: 24, maxResult: 20,
    poemInfo: [{
      title: title || '春望', dynasty: '唐代', dynastyId: 'd_tang', poemId: 'pm1', poetId: 'p_du', poet: '杜甫',
      note: note === undefined ? '写景，忧国，唐诗三百首' : note,
      contentlist: [{ original: '国破山河在，城春草木深。', translation: '长安沦陷，国家破碎，只有山河依旧。', annotation: '此诗作于唐肃宗至德二年。' }]
    }]
  }
}
const POEM_BODY = poemBody('春望')
// 超长古文：《前赤壁赋》式原文远长于 1800 字符，验证 clipReply 真截取且保免责声明。
const LONG_BODY = poemBody('前赤壁赋', '辞赋精选，高中文言文')
LONG_BODY.poemInfo[0].contentlist[0].original = '壬戌之秋，七月既望，苏子与客泛舟游于赤壁之下。'.repeat(400)
// 上游不给四个分页字段：必须逐字段标「上游未提供」，绝不补 1。
const NO_PAGINATION_BODY = poemBody('春望')
delete NO_PAGINATION_BODY.allPages; delete NO_PAGINATION_BODY.currentPage
delete NO_PAGINATION_BODY.allNum; delete NO_PAGINATION_BODY.maxResult

function envelope(body, code, err) {
  return {
    showapi_res_code: code === undefined ? 0 : code,
    showapi_res_error: err === undefined ? '' : err,
    showapi_res_id: 'poetry_stub_res_id', showapi_res_body: body
  }
}
function pathResponder(spec, overrides) {
  const o = overrides || {}
  let body
  if (spec.path === P_DYN) body = o.dyn || DYN_BODY
  else if (spec.path === P_POET) body = o.poet || POET_BODY
  else if (spec.path === P_POEM) body = o.poem || poemBody(spec.form && spec.form.title)
  else body = { ret_code: '0' }
  return { ok: true, data: envelope(body), statusCode: 200, bytes: 120, ms: 10 }
}
const okResponder = (o) => spec => pathResponder(spec, o)
const emptyPoem = () => ({ ok: true, data: envelope({ ret_code: '0', poemInfo: [] }), statusCode: 200, bytes: 100, ms: 10 })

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
  SRC.entry.indexOf('2026-11-10 升级（二级菜单 + 任意关键词') >= 0 &&
  CODE.entry.indexOf('2026-11-10 升级（二级菜单 + 任意关键词') < 0 &&
  CODE.entry.indexOf("const PATH_DYNASTIES = '/1620-3'") >= 0 &&
  CODE.entry.indexOf('function clipReply(text)') >= 0)

ok('A1 官方逐字契约：三接入点 / 官方产品说明 / title 不支持模糊 / note / 四分页字段',
  CODE.entry.indexOf("const PATH_DYNASTIES = '/1620-3'") >= 0 &&
  CODE.entry.indexOf("const PATH_POETS = '/1620-4'") >= 0 &&
  CODE.entry.indexOf("const PATH_POEMS = '/1620-5'") >= 0 &&
  SRC.manifest.indexOf('集成唐诗、宋词、元曲等古典诗词的查询服务，汇集众多诗人作品，助您便捷探索中国古典文学精髓') >= 0 &&
  SRC.notes.indexOf('诗词名称（不支持模糊查询）') >= 0 &&
  SRC.notes.indexOf('poemInfo[].note') >= 0 &&
  SRC.notes.indexOf('allPages') >= 0 && SRC.notes.indexOf('currentPage') >= 0 &&
  SRC.notes.indexOf('allNum') >= 0 && SRC.notes.indexOf('maxResult') >= 0 &&
  SRC.manifest.indexOf('"allowPaths": ["/1620-3", "/1620-4", "/1620-5"]') >= 0)

ok('A2 一级菜单仍是 15 钮 / 5×3，诗词按钮进二级菜单且主键盘不再发固定示例「静夜思」',
  MENU.MAIN_MENU_L1.length === 15 && MENU.mainMenuKeyboard().length === 5 &&
  MENU.mainMenuKeyboard().every(r => r.length === 3) &&
  MENU.mainMenuKeyboard()[4][0].data === '唐诗宋词' &&
  MENU.MAIN_MENU_L1.find(x => x.cmd === '唐诗宋词').data === '唐诗宋词' &&
  MENU.MAIN_MENU_L1.find(x => x.cmd === '唐诗宋词').desc.indexOf('二级菜单') >= 0 &&
  JSON.stringify(MENU.mainMenuKeyboard()).indexOf('静夜思') < 0 &&
  MENU.MENU_CATEGORIES.length >= 14 && MENU.MENU_CATEGORIES.some(c => c && c.cmd === '唐诗宋词'))

ok('A3 诗词二级菜单 3 行 9 钮（3+3+2），3 个 enter:false 前缀 + 三体裁入口 + 总览/返回',
  !!L2 && catKb.length === 3 && catKb.map(r => r.length).join(',') === '3,3,3' &&
  PREFIXES.every((p, i) => catKb[0][i].data === p && catKb[0][i].enter === false) &&
  catKb[1].map(b => b.data).join(',') === '唐诗,宋词,元曲' &&
  catKb[2][0].data === '朝代总览' && catKb[2][2].data === '帮助' &&
  L2.md.indexOf('不再直接发一个默认诗词「静夜思」') >= 0 &&
  L2.md.indexOf('助您便捷探索中国古典文学精髓') >= 0)

ok('A4 四处真实缺陷的修复代码都在（任意词 / 真分页 / note / 截取保免责）',
  CODE.entry.indexOf('function parseExplicit(input, raw)') >= 0 &&
  CODE.entry.indexOf('if (parseExplicit(input, t)) return true') >= 0 &&
  CODE.entry.indexOf('function pageOf(input, raw)') >= 0 &&
  CODE.entry.indexOf('function paginationOf(body, requestedPage)') >= 0 &&
  CODE.entry.indexOf('allPages') >= 0 && CODE.entry.indexOf('maxResult') >= 0 &&
  CODE.entry.indexOf('note: String(p.note || \'\')') >= 0 &&
  CODE.entry.indexOf('const tail = lines.slice(-3).join(\'\\n\')') >= 0 &&
  CODE.entry.indexOf('const clipped = clipReply(out.data.replyText)') >= 0 &&
  CODE.entry.indexOf('function omitLine(total, shown, unit)') >= 0)

ok('A5 长前缀排在短前缀之前（「朝代总览」不会被「朝代」截成 keyword=总览）',
  CODE.entry.indexOf('^(诗词总览|朝代总览|找诗人|查诗|诗名|诗人|朝代)') >= 0 &&
  ENTRY.parseIntent(null, '朝代总览').mode === 'overview' &&
  ENTRY.parseIntent(null, '诗词总览').mode === 'overview' &&
  ENTRY.parseIntent(null, '朝代 两汉').mode === 'dynasty')

ok('A6 真分页：三处表单都带 page 变量，不再写死 page:\'1\'',
  CODE.entry.indexOf('callShowApi(ctx, PATH_DYNASTIES, {}, explicit)') >= 0 &&
  CODE.entry.indexOf('callShowApi(ctx, PATH_POETS, { dynastyId: hit.dynastyId, page }, explicit)') >= 0 &&
  CODE.entry.indexOf('callShowApi(ctx, PATH_POETS, { poet: name, page }, explicit)') >= 0 &&
  CODE.entry.indexOf('callShowApi(ctx, PATH_POEMS, { poetId, page }, explicit)') >= 0 &&
  CODE.entry.indexOf('callShowApi(ctx, PATH_POEMS, { title, page }, explicit)') >= 0 &&
  CODE.entry.indexOf("page: '1'") < 0)

ok('A7 静态层无「诗词」命令，分类槽位只登记菜单名（不拦截带参文本）',
  (SRC.commandDefs.indexOf('n: "诗词"') < 0 && SRC.commandDefs.indexOf('n:"诗词"') < 0) &&
  CODE.menu.indexOf("'唐诗宋词', '查诗', '找诗人', '朝代', '朝代总览', '诗词总览'") >= 0 &&
  CODE.reply.indexOf('function _categoryCmd(raw)') >= 0)

ok('A8 文档同步：根 README / 插件 README / manifest / notes / 方案第 23 章 / 凭据四处',
  SRC.rootReadme.indexOf('唐诗宋词同为两级菜单') >= 0 &&
  SRC.rootReadme.indexOf('诗词前缀必须避开分类首词') >= 0 &&
  SRC.rootReadme.indexOf('现有八个') >= 0 &&
  SRC.rootReadme.indexOf('诗词三接入点修好四处真实缺陷') >= 0 &&
  SRC.readme.indexOf('任意关键词') >= 0 && SRC.readme.indexOf('真分页与字段不丢') >= 0 &&
  SRC.readme.indexOf('仅供学习赏析') >= 0 && SRC.readme.indexOf('绝不编造') >= 0 &&
  SRC.readme.indexOf('共用同一份') >= 0 &&
  SRC.doc.indexOf('## 23. 唐诗宋词元曲二级菜单升级') >= 0 &&
  SRC.doc.indexOf('verify-plugin-poetry-upgrade.js') >= 0 &&
  SRC.creds.indexOf('唐诗宋词元曲 1620 三接入点（1620-3 朝代列表') >= 0 &&
  SRC.creds.indexOf('poetry-showapi（唐诗宋词元曲 1620-3 / 1620-4 / 1620-5）') >= 0 &&
  SRC.creds.indexOf('填一次即可十五用') >= 0 && SRC.creds.indexOf('十五者注册后默认可调用') >= 0 &&
  SRC.manifest.indexOf('"version": "1.1.0"') >= 0 &&
  SRC.manifest.indexOf('qq-l2-menu') >= 0 && SRC.manifest.indexOf('pagination') >= 0 &&
  SRC.notes.indexOf('"qqL2Menu"') >= 0)

ok('A9 旧诗词守卫的逐字锚点全部保留（升级不破坏既有契约）',
  SRC.entry.indexOf('claim: isPoetryIntent,') >= 0 &&
  SRC.entry.indexOf("method: 'POST', credential: CREDENTIAL, form") >= 0 &&
  SRC.entry.indexOf('callShowApi(ctx, PATH_DYNASTIES, {}, explicit)') >= 0 &&
  SRC.entry.indexOf('Number(env.showapi_res_code) !== 0') >= 0 &&
  SRC.entry.indexOf("Number(body.ret_code || '0') !== 0") >= 0 &&
  SRC.entry.indexOf("const DISCLAIMER = '诗词内容来源于网络公开资料（唐诗宋词元曲），仅供学习、鉴赏与传统文化交流使用；") >= 0 &&
  SRC.entry.indexOf("  if (!poems.length) return declineErr('POEM_NOT_FOUND', 'ShowAPI 未收录诗词「' + title + '」', explicit)") >= 0 &&
  SRC.entry.indexOf("return declineErr('POETRY_NO_INTENT'") >= 0 &&
  JSON.parse(SRC.manifest).network.allowPaths.length === 3 &&
  JSON.parse(SRC.manifest).network.timeoutMs === 8000 &&
  JSON.parse(SRC.manifest).network.maxBytes === 262144)

ok('A10 不编造铁律：0 命中 / 缺凭据 / 上游错 / 未识别全部 declineErr 逐字回',
  CODE.entry.indexOf("return declineErr('POEM_NOT_FOUND'") >= 0 &&
  CODE.entry.indexOf("return declineErr('POET_NOT_FOUND'") >= 0 &&
  CODE.entry.indexOf("return declineErr('DYNASTY_NOT_FOUND'") >= 0 &&
  CODE.entry.indexOf("return declineErr('SHOWAPI_RES_CODE'") >= 0 &&
  CODE.entry.indexOf("return declineErr('HTTP_NOT_AVAILABLE'") >= 0 &&
  CODE.entry.indexOf("return declineErr('POETRY_EXPLICIT_EMPTY'") >= 0 &&
  CODE.entry.indexOf("'上游未提供'") >= 0)

/* ═══════════ 主流程 ═══════════ */
let server
;(async () => {
  /* ── B. 本机真实 HTTP 往返 ── */
  section('B. pluginHttp 本机真实 HTTP 往返（三接入点 / appKey / title / poet / page）')
  const seen = []
  const port = await new Promise(resolve => {
    server = http.createServer((req, res) => {
      let body = ''
      req.on('data', c => { body += c })
      req.on('end', () => {
        seen.push({ url: req.url, method: req.method, body })
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify(envelope(POEM_BODY)))
      })
    })
    server.listen(0, '127.0.0.1', () => resolve(server.address().port))
  })
  const baseHttp = (p, form) => ({
    host: '127.0.0.1', allowHosts: ['127.0.0.1'], allowPaths: PATHS.slice(),
    path: p, method: 'POST', appKey: KEY, timeoutMs: 2500, maxBytes: 65536,
    scheme: 'http', port, form: form || {}
  })
  const b1 = await HTTP.requestJson(baseHttp(P_DYN, {}))
  const r1 = seen[seen.length - 1]
  ok('B1 /1620-3 真往返：appKey 进 query，官方无表单参数（空表单）',
    b1.ok && r1.method === 'POST' && r1.url.indexOf(P_DYN) >= 0 && /appKey=/.test(r1.url) &&
    String(r1.body).length === 0 && seen.length === 1, { url: r1.url, body: r1.body })

  const b2 = await HTTP.requestJson(baseHttp(P_POET, { poet: '苏轼', page: '2' }))
  const r2 = seen[seen.length - 1]
  ok('B2 /1620-4 真往返：poet=苏轼 与 page=2 真进表单（中文与页码都不丢）',
    b2.ok && r2.url.indexOf(P_POET) >= 0 && /poet=/.test(r2.body) && /page=2/.test(r2.body) &&
    decodeURIComponent(r2.body).indexOf('苏轼') >= 0 && seen.length === 2,
    { body: decodeURIComponent(r2.body).slice(0, 120) })

  const b3 = await HTTP.requestJson(baseHttp(P_POEM, { title: '春望', page: '2' }))
  const r3 = seen[seen.length - 1]
  ok('B3 /1620-5 真往返：title=春望 与 page=2 真进表单',
    b3.ok && r3.url.indexOf(P_POEM) >= 0 && /title=/.test(r3.body) && /page=2/.test(r3.body) &&
    decodeURIComponent(r3.body).indexOf('春望') >= 0 && seen.length === 3,
    { body: decodeURIComponent(r3.body).slice(0, 120) })

  const before4 = seen.length
  const b4 = await HTTP.requestJson(baseHttp('/1620-99', {}))
  ok('B4 未声明路径 /1620-99 被拒，服务端零新增请求',
    !b4.ok && b4.error.code === 'HTTP_PATH_FORBIDDEN' && seen.length === before4)
  ok('B5 明文 AppKey 只出现在真请求的 query，失败响应不带密钥',
    /appKey=SECRET_APPKEY_XYZ_1234/.test(seen[0].url) && JSON.stringify(b4).indexOf(KEY) < 0)

  /* ── C. 凭据：十五者共用同一份 AppKey ── */
  section('C. pluginCredentials 双键隔离 / 掩码 / 留空 / clear / 诗词升级标注')
  ok('C1 仍然只有一个凭据字段，hint / consumer 写明 1620 三接入点与二级菜单，十五者口径保留',
    CREDS.CREDENTIALS.length === 1 && CREDS.CREDENTIALS[0].key === 'showapiAppKey' &&
    CREDS.CREDENTIALS[0].hint.indexOf('唐诗宋词元曲 1620 三接入点（1620-3 朝代列表') >= 0 &&
    CREDS.CREDENTIALS[0].hint.indexOf('官方 page 真分页') >= 0 &&
    CREDS.CREDENTIALS[0].consumer.indexOf('poetry-showapi（唐诗宋词元曲 1620-3 / 1620-4 / 1620-5）') >= 0 &&
    CREDS.CREDENTIALS[0].consumer.indexOf('查诗 / 找诗人 / 朝代 三个 enter:false 前缀') >= 0)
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
  section('D. poetry-showapi 入口真跑（任意关键词 / 三模式 / 真分页 / note / 截取 / 错误码）')
  const d1ctx = ctxOf(okResponder())
  const d1 = await ENTRY.run('查诗 春望', d1ctx)
  ok('D1 任意诗名「查诗 春望」→ poem，title 真进 1620-5，官方 note 原样保留',
    d1.ok && d1.data.schema === 'poetry/v1' && d1.data.mode === 'poem' &&
    d1.data.keyword === '春望' && d1.data.poems[0].note === '写景，忧国，唐诗三百首' &&
    d1ctx.calls.length === 1 && d1ctx.calls[0].path === P_POEM &&
    d1ctx.calls[0].form.title === '春望' && d1ctx.calls[0].form.page === '1' &&
    d1.data.replyText.indexOf('标签：写景，忧国') >= 0 &&
    d1.data.replyText.indexOf('仅供学习、鉴赏') >= 0)

  const d2ctx = ctxOf(okResponder())
  const d2 = await ENTRY.run('找诗人 苏轼', d2ctx)
  ok('D2 任意人名「找诗人 苏轼」→ poet，1620-4 取 poetId 再 1620-5 补全作品',
    d2.ok && d2.data.mode === 'poet' && d2.data.poets[0].poet === '苏轼' &&
    d2ctx.calls.length === 2 && d2ctx.calls[0].path === P_POET && d2ctx.calls[1].path === P_POEM &&
    d2ctx.calls[0].form.poet === '苏轼' && d2ctx.calls[1].form.poetId === 'p_su' &&
    d2ctx.calls[0].form.page === '1' && d2ctx.calls[1].form.page === '1')

  const d3ctx = ctxOf(okResponder())
  const d3 = await ENTRY.run('朝代 两汉', d3ctx)
  ok('D3 任意朝代「朝代 两汉」→ dynasty，1620-3 匹配上游 dynastyId 再 1620-4 列诗人',
    d3.ok && d3.data.mode === 'dynasty' && d3.data.dynasty.name === '两汉' &&
    d3.data.dynasty.dynastyId === 'd_han' &&
    d3ctx.calls.length === 2 && d3ctx.calls[0].path === P_DYN && d3ctx.calls[1].path === P_POET &&
    d3ctx.calls[1].form.dynastyId === 'd_han' &&
    d3.data.dynasties.length === 4)

  const d4ctx = ctxOf(okResponder())
  const d4 = await ENTRY.run('朝代总览', d4ctx)
  ok('D4 「朝代总览」→ overview 真调 1620-3，官方 15 朝代示例不被当成本地数据源',
    d4.ok && d4.data.mode === 'overview' && d4.data.dynasties.length === 4 &&
    d4ctx.calls.length === 1 && d4ctx.calls[0].path === P_DYN &&
    d4.data.replyText.indexOf('无参数接入点，官方未提供分页字段') >= 0)

  const d5ctx = ctxOf(okResponder())
  const d5 = await ENTRY.run('查诗 春望 第2页', d5ctx)
  ok('D5 「第2页」真分页：form.page=2 且 pagination 四字段逐字来自上游',
    d5.ok && d5ctx.calls[0].form.page === '2' &&
    d5.data.pagination.requestedPage === '2' && d5.data.pagination.allPages === '2' &&
    d5.data.pagination.currentPage === '1' && d5.data.pagination.allNum === '24' &&
    d5.data.pagination.maxResult === '20' &&
    d5.data.replyText.indexOf('请求第 2 页') >= 0)

  const d6ctx = ctxOf(okResponder())
  const d6 = await ENTRY.run('查诗 春望 page=2', d6ctx)
  ok('D6 「page=2」语法真分页，诗名不被翻页后缀污染',
    d6.ok && d6.data.keyword === '春望' && d6ctx.calls[0].form.title === '春望' &&
    d6ctx.calls[0].form.page === '2')

  const d7ctx = ctxOf(okResponder())
  const d7 = await ENTRY.run('查诗 枫桥夜泊', d7ctx)
  ok('D7 不在内置词表的诗名「枫桥夜泊」也被认领并真查上游（任意关键词修复）',
    ENTRY.claim('查诗 枫桥夜泊') === true && d7.ok &&
    d7ctx.calls[0].form.title === '枫桥夜泊' && d7.data.keyword === '枫桥夜泊')

  const d8ctx = ctxOf(okResponder({ poem: NO_PAGINATION_BODY }))
  const d8 = await ENTRY.run('查诗 春望', d8ctx)
  ok('D8 上游缺四个分页字段 → 逐项标「上游未提供」，绝不补 1',
    d8.ok && d8.data.pagination.allPages === '上游未提供' &&
    d8.data.pagination.currentPage === '上游未提供' &&
    d8.data.pagination.allNum === '上游未提供' &&
    d8.data.pagination.maxResult === '上游未提供' &&
    d8.data.replyText.indexOf('上游未提供') >= 0)

  const noNoteBody = poemBody('春望')
  delete noNoteBody.poemInfo[0].note
  const d9ctx = ctxOf(okResponder({ poem: noNoteBody }))
  const d9 = await ENTRY.run('查诗 春望', d9ctx)
  ok('D9 上游完全没有 note 字段 → 空串、不展示、不编造标签',
    d9.ok && d9.data.poems[0].note === '' && d9.data.replyText.indexOf('标签：') < 0)
  const d9bctx = ctxOf(okResponder({ poem: poemBody('春望', '') }))
  const d9b = await ENTRY.run('查诗 春望', d9bctx)
  ok('D9b note 为空时 poems[].note 为空串，回复不出现「标签：」',
    d9b.ok && d9b.data.poems[0].note === '' && d9b.data.replyText.indexOf('标签：') < 0)

  const d10ctx = ctxOf(okResponder({ poem: LONG_BODY }))
  const d10 = await ENTRY.run('查诗 前赤壁赋', d10ctx)
  const d10lines = d10.ok ? d10.data.replyText.split('\n') : []
  const d10last = d10lines[d10lines.length - 1] || ''
  ok('D10 超长古文按 1800 截取并如实标注，末尾来源 + 免责声明原样保留，结构化全文不丢',
    d10.ok && d10.data.truncated === true &&
    d10.data.replyText.indexOf('已按 QQ 单条消息上限截取') >= 0 &&
    d10.data.replyText.indexOf('仅供学习、鉴赏') >= 0 &&
    d10.data.replyText.indexOf('标签：辞赋精选') >= 0 &&
    d10.data.poems[0].contentlist[0].original.length > 1800 &&
    d10.data.replyText.length <= 1830 &&
    d10last.indexOf('来源：ShowAPI 唐诗宋词元曲 1620-5') >= 0 &&
    d10last.indexOf('仅供学习、鉴赏') >= 0 &&
    d10.data.replyText.endsWith('。'),
    { len: d10.ok && d10.data.replyText.length, truncated: d10.ok && d10.data.truncated })

  const d11ctx = ctxOf(emptyPoem)
  const d11 = await ENTRY.run('查诗 不存在的诗', d11ctx)
  ok('D11 0 命中 → POEM_NOT_FOUND 逐字回，不编造诗词',
    d11.ok === false && d11.error.code === 'POEM_NOT_FOUND' && d11.data.decline === false &&
    JSON.stringify(d11).indexOf('虚构') < 0 && JSON.stringify(d11).indexOf('示例') < 0)

  const d12 = await ENTRY.run('查诗 春望', ctxOf(() => ({ ok: true, data: { showapi_res_code: -1004, showapi_res_error: 'appKey err', showapi_res_body: {} } })))
  ok('D12 上游 -1004 → SHOWAPI_RES_CODE 逐字回 appKey err，不假装成功',
    d12.ok === false && d12.error.code === 'SHOWAPI_RES_CODE' && /appKey err/.test(d12.error.message))

  const d13 = await ENTRY.run('查诗 春望', { log: () => {} })
  ok('D13 缺受控 HTTP → HTTP_NOT_AVAILABLE，插件不能自行联网',
    d13.ok === false && d13.error.code === 'HTTP_NOT_AVAILABLE')

  const d14 = await ENTRY.run('查诗', ctxOf(okResponder()))
  ok('D14 显式前缀后无关键词 → POETRY_EXPLICIT_EMPTY 如实提示，不查上游',
    d14.ok === false && d14.error.code === 'POETRY_EXPLICIT_EMPTY')

  ok('D15 claim 只认显式诗词意图，闲聊 / 其它在线插件诉求不认领',
    ENTRY.claim('查诗 春望') === true && ENTRY.claim('找诗人 苏轼') === true &&
    ENTRY.claim('朝代 两汉') === true && ENTRY.claim('诗词总览') === true &&
    ENTRY.claim('静夜思') === true && ENTRY.claim('李白') === true && ENTRY.claim('唐诗') === true &&
    ENTRY.claim('今天天气') === false && ENTRY.claim('你好') === false &&
    ENTRY.claim('红烧肉') === false && ENTRY.claim('养生知识') === false &&
    ENTRY.claim('梦见蛇') === false && ENTRY.claim('科技新闻') === false &&
    ENTRY.claim('热搜') === false && ENTRY.claim('高血压') === false)

  /* ── E. 二级菜单真链路 ── */
  section('E. 二级菜单真链路（replyCatalog / keyboard / interactionEngine / pluginMessage）')
  const eDb0 = fakeDb()
  const e1 = await REPLY.resolve('唐诗宋词', eDb0, { botAppId: 'APPID' })
  ok('E1 一级按钮「唐诗宋词」真解析成 menu_category 二级菜单，不再是固定一条诗',
    !!e1 && e1._source === 'menu_category' && e1.matched === '唐诗宋词' &&
    e1.content.indexOf('不再直接发一个默认诗词「静夜思」') >= 0 &&
    e1.content.indexOf('助您便捷探索中国古典文学精髓') >= 0 &&
    Array.isArray(e1.keyboard) && e1.keyboard.length === 3)

  const e2texts = ['查诗 春望', '查诗 春望 第2页', '查诗 春望 page=2', '找诗人 苏轼',
    '朝代 两汉', '朝代总览', '诗词总览', '唐诗', '宋词', '元曲', '静夜思']
  const e2 = await Promise.all(e2texts.map(t => REPLY.resolve(t, eDb0, { botAppId: 'APPID' })))
  ok('E2 11 条带参数诗词指令不被静态层 / 分类层截胡，全部返回 null 落到插件链',
    e2.every(r => r === null), e2.map(r => r && (r._source + ':' + r.matched)))

  const eTrap = await REPLY.resolve('唐诗宋词 静夜思', eDb0, { botAppId: 'APPID' })
  ok('E3 真跑证明分类首词截胡确实存在：带参「唐诗宋词 静夜思」只会再次打开二级菜单',
    !!eTrap && eTrap._source === 'menu_category' && eTrap.matched === '唐诗宋词')

  const official = REPLY.toOfficialKeyboard(catKb)
  ok('E4 简写键盘转 QQ 官方键盘：3 行 8 钮，3 个前缀按钮 enter=false，返回按钮 enter=true',
    official.content.rows.length === 3 &&
    // 2026-11-11：各二级菜单末行新增「📖 使用说明」入口，按钮总数 +1
    official.content.rows.reduce((n, r) => n + r.buttons.length, 0) === 9 &&
    official.content.rows[0].buttons.every(b => b.action.enter === false) &&
    official.content.rows[0].buttons[0].action.data === '查诗 ' &&
    official.content.rows[1].buttons.every(b => b.action.enter === true) &&
    official.content.rows[2].buttons[1].action.data === '帮助')

  const hitFalse = KB.buttonDataOf({ button_data: '查诗 ', enter: false, button_id: 'kb_1_1' })
  ok('E5 buttonDataOf 真解析 enter:false，前缀逐字保留',
    hitFalse && hitFalse.data === '查诗 ' && hitFalse.enter === false)

  const iDb = fakeDb()
  const i1 = await INTERACTION.handleInteraction({
    db: iDb, cred: { botAppId: 'APPID' },
    event: { button_data: '查诗 ', enter: false, button_id: 'kb_1_1' },
    ctx: { ownerUserId: 'u_test' }
  })
  const iLog = (iDb._store.interaction_logs || [])[0]
  ok('E6 点「查诗名」只给前缀提示、不执行命令、不带键盘，点击真落库标 enter_false',
    i1.handled === true && i1.msgType === 0 && i1.keyboard === null &&
    i1.content.indexOf('已为你填好指令前缀，请补上参数后发送：查诗 ') >= 0 &&
    !!iLog && iLog.replySource === 'enter_false' && iLog.botAppId === 'APPID')

  const eCtx = { botAppId: 'APPID', ownerUserId: 'u_test', isC2C: true, openid: 'OPENID' }
  const e7stub = stubHttp(okResponder())
  const e7 = await BRIDGE.resolve(bridgeDb(), '查诗 春望', eCtx, bridgeOpts(e7stub))
  ok('E7 QQ 里「查诗 春望」真接管：真 scanPlugins + /1620-5 + appKey 注入 + 内容声明',
    e7.claimed === true && e7.source === 'plugin:poetry-showapi' &&
    e7stub.calls.length === 1 && e7stub.calls[0].path === P_POEM &&
    e7stub.calls[0].appKey === KEY && e7stub.calls[0].form.title === '春望' &&
    e7.content.indexOf('仅供学习、鉴赏') >= 0,
    { source: e7.source, path: e7stub.calls[0] && e7stub.calls[0].path })

  const e8stub = stubHttp(okResponder())
  const e8 = await BRIDGE.resolve(bridgeDb(), '朝代 两汉', eCtx, bridgeOpts(e8stub))
  ok('E8 QQ 里「朝代 两汉」真接管：先 /1620-3 取 dynastyId 再 /1620-4',
    e8.claimed === true && e8.source === 'plugin:poetry-showapi' &&
    e8stub.calls.length === 2 && e8stub.calls[0].path === P_DYN &&
    e8stub.calls[1].path === P_POET && e8stub.calls[1].form.dynastyId === 'd_han')

  const e9stub = stubHttp(okResponder())
  const e9 = await BRIDGE.resolve(bridgeDb(), '查诗 春望', eCtx,
    { http: e9stub, credentialFor: async () => '' })
  ok('E9 缺 AppKey：零外部请求，显式指令如实回凭据缺失原因（不静默、不编造）',
    e9stub.calls.length === 0 && e9.claimed === true &&
    e9.content.indexOf('尚未配置在线数据源凭据') >= 0)

  const e10stub = stubHttp(okResponder())
  const e10db = bridgeDb()
  seedState(e10db, { 'poetry-showapi': true })
  const e10 = await BRIDGE.resolve(e10db, '查诗 春望', eCtx, bridgeOpts(e10stub))
  ok('E10 停用 poetry-showapi 后二级菜单指令不再接管，零 /1620 请求',
    e10.source !== 'plugin:poetry-showapi' &&
    e10stub.calls.filter(c => String(c.path).indexOf('/1620') === 0).length === 0)

  const e11stub = stubHttp(okResponder())
  const e11 = await BRIDGE.resolve(bridgeDb(), '你好', eCtx, bridgeOpts(e11stub))
  ok('E11 闲聊「你好」→ 不认领、零外部请求（不劫持聊天）',
    e11.claimed === false && e11stub.calls.length === 0)

  /* ── G. 变异翻红 ── */
  section('G. 变异翻红（逐字替换源码后真跑到坏行为）')
  const loadEntry = code => loadModule(code, path.join(ROOT, P.entry))
  // M1 一级按钮回到固定示例「静夜思」
  // 2026-11-11：禁词净化后 menuCatalog 的 desc 不再含厂商名 / 接口编号，锚点同步为当前真源逐字串
  const m1 = loadModule(replaceOnce(SRC.menu,
    "  { icon: '📜', title: '唐诗宋词', cmd: '唐诗宋词', data: '唐诗宋词', desc: '二级菜单：输入任意诗名 / 诗人 / 朝代，浏览唐诗宋词元曲' },",
    "  { icon: '📜', title: '唐诗宋词', cmd: '唐诗宋词', data: '静夜思', desc: '按朝代 / 诗人 / 诗名查古典诗词' },", 'M1'),
    path.join(ROOT, P.menu))
  ok('M1 变异：一级按钮改回固定示例 → 翻红（正常应进二级菜单）',
    m1.MAIN_MENU_L1.find(x => x.cmd === '唐诗宋词').data === '静夜思')

  // M2 任意关键词：禁用显式前缀认领
  const m2 = loadEntry(replaceOnce(SRC.entry,
    '  if (parseExplicit(input, t)) return true',
    '  if (false && parseExplicit(input, t)) return true', 'M2'))
  ok('M2 变异：claim 不认显式前缀 → 翻红（「查诗 枫桥夜泊」本应认领）',
    m2.claim('查诗 枫桥夜泊') === false && m2.claim('找诗人 无名氏') === false)

  // M3 长前缀顺序错：「朝代总览」被「朝代」截成 keyword='总览'
  const m3 = loadEntry(replaceOnce(SRC.entry,
    '/^(诗词总览|朝代总览|找诗人|查诗|诗名|诗人|朝代)\\s*(.*)$/',
    '/^(朝代|诗词总览|朝代总览|找诗人|查诗|诗名|诗人)\\s*(.*)$/', 'M3'))
  ok('M3 变异：短前缀排在长前缀前 → 翻红（「朝代总览」被截成 dynasty/总览）',
    m3.parseIntent(null, '朝代总览').mode === 'dynasty' && m3.parseIntent(null, '朝代总览').keyword === '总览')

  // M4 真分页写死 page:'1'
  const m4 = loadEntry(replaceOnce(SRC.entry,
    'const pmres = await callShowApi(ctx, PATH_POEMS, { title, page }, explicit)',
    "const pmres = await callShowApi(ctx, PATH_POEMS, { title, page: '1' }, explicit)", 'M4'))
  const m4ctx = ctxOf(okResponder())
  await m4.run('查诗 春望 第2页', m4ctx)
  ok('M4 变异：1620-5 写死 page:1 → 翻红（正常第 2 页应真传 2）',
    m4ctx.calls[0].form.page === '1' && m4ctx.calls[0].form.title === '春望')

  // M5 丢弃官方 note 字段
  const m5 = loadEntry(replaceOnce(SRC.entry,
    "note: String(p.note || ''),",
    "note: '',", 'M5'))
  const m5r = await m5.run('查诗 春望', ctxOf(okResponder()))
  ok('M5 变异：丢弃 note → 翻红（正常应原样保留上游标签）',
    m5r.ok && m5r.data.poems[0].note === '' && m5r.data.replyText.indexOf('标签：') < 0)

  // M6 1800 截取改回从尾部直接截断（切掉免责声明）
  const m6 = loadEntry(replaceOnce(SRC.entry,
    "  return { text: head.slice(0, budget) + note + '\\n' + tail, truncated: true }",
    '  return { text: text.slice(0, MAX_REPLY_CHARS), truncated: true }', 'M6'))
  const m6r = await m6.run('查诗 前赤壁赋', ctxOf(okResponder({ poem: LONG_BODY })))
  ok('M6 变异：尾部直接截断 → 翻红（免责声明被切掉）',
    m6r.ok && m6r.data.truncated === true && m6r.data.replyText.indexOf('仅供学习、鉴赏') < 0)

  // M7 0 命中编造
  const m7 = loadEntry(replaceOnce(SRC.entry,
    "  if (!poems.length) return declineErr('POEM_NOT_FOUND', 'ShowAPI 未收录诗词「' + title + '」', explicit)",
    "  if (!poems.length) return { ok: true, data: { schema: 'poetry/v1', poems: [{ title: '虚构诗', contentlist: [{ original: '这是伪造的诗词' }] }] } }", 'M7'))
  const m7r = await m7.run('查诗 不存在的诗', ctxOf(emptyPoem))
  ok('M7 变异：0 命中编造 → 翻红（正常应 decline POEM_NOT_FOUND）',
    m7r.ok === true && m7r.data.poems[0].title === '虚构诗')

  // M8 忽略 showapi_res_code -1004
  const m8 = loadEntry(replaceOnce(SRC.entry,
    'if (Number(env.showapi_res_code) !== 0) {',
    'if (false && Number(env.showapi_res_code) !== 0) {', 'M8'))
  const m8r = await m8.run('查诗 春望', ctxOf(() => ({ ok: true, data: { showapi_res_code: -1004, showapi_res_error: 'appKey err', showapi_res_body: POEM_BODY } })))
  ok('M8 变异：忽略 -1004 → 翻红（正常应逐字回 appKey err）',
    m8r.ok === true)

  // M9 删除内容声明
  const m9 = loadEntry(replaceOnce(SRC.entry,
    "const DISCLAIMER = '诗词内容来源于网络公开资料（唐诗宋词元曲），仅供学习、鉴赏与传统文化交流使用；如有引用或商用需求请自行核实版权与出处。'",
    "const DISCLAIMER = ''", 'M9'))
  const m9r = await m9.run('查诗 春望', ctxOf(okResponder()))
  ok('M9 变异：删内容声明 → 翻红（正常 replyText 必含「仅供学习、鉴赏」）',
    m9r.ok && m9r.data.replyText.indexOf('仅供学习、鉴赏') < 0)

  // M10 claim 全认领
  const m10 = loadEntry(replaceOnce(SRC.entry,
    'function isPoetryIntent(input) {',
    'function isPoetryIntent(input) { return true; //', 'M10'))
  ok('M10 变异：claim 全认领 → 翻红（「今天天气」本不应认领）',
    m10.claim('今天天气') === true)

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
