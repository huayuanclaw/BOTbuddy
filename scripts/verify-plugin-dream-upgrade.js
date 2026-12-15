#!/usr/bin/env node
'use strict'
// 守卫：周公解梦 ShowAPI 1601-2 二级菜单升级（任务 #360 验收脚本）。
//
// 铁律：真跑 > 正则；async 必 await；剔注释用 TS 扫描器且区间去重；
//       变异锚点逐字唯一且必须真跑到坏行为才翻红；缺凭据不联网、不编造；
//       关键词提取三处缺陷必须真跑到修复后的值；页码来自用户、总页数来自上游。
//
// 分层：
//   A 源码契约（单接入点 / 三处关键词缺陷 / 真分页 + 1800 截取 / 15 钮 + 二级菜单 / 文档凭据同步 / 旧守卫锚点）
//   B pluginHttp 本机真实 HTTP server 往返（appKey / keyWords / page 真进请求 + 未声明路径被拒且零请求）
//   C pluginCredentials 双键隔离 / 掩码 / 留空 / clear / 十五者共用同一份 AppKey
//   D dream-showapi 入口真跑（三前缀 / 自然语言 / 真分页 / 三处缺陷 / 超长截取 / 错误码 / claim）
//   E 二级菜单真链路（replyCatalog / keyboard / interactionEngine / pluginMessage）
//   G 10 组变异：逐字替换源码，真跑到坏行为才翻红
//
// 跑法：cd E:/Desktop/BOTbuddy && node scripts/verify-plugin-dream-upgrade.js
const fs = require('fs')
const path = require('path')
const http = require('http')
const ROOT = path.resolve(__dirname, '..')
const ts = require(path.join(ROOT, 'desktop', 'node_modules', 'typescript'))

const P = {
  entry: 'server/plugins/dream-showapi/index.js',
  manifest: 'server/plugins/dream-showapi/manifest.json',
  notes: 'server/plugins/dream-showapi/data/notes.json',
  readme: 'server/plugins/dream-showapi/README.md',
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
  entry: clean(SRC.entry, 'dreamShowapi.js'),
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
// new Function 真加载模块：相对依赖按真实路径解析。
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
const PATH = '/1601-2'
const PREFIXES = ['解梦 ', '梦见 ', '梦到 ']
const INPUTS = ['解梦 蛇', '梦见 牙掉了', '梦到 飞翔', '我昨晚梦见蛇', '解梦 蛇 第2页']
const KEYWORDS = ['蛇', '牙掉了', '飞翔', '蛇', '蛇']
const PAGES = ['1', '1', '1', '1', '2']

// 官方 1601-2 返回结构（字段逐字取自官方页面）。
const DREAM_BODY = {
  ret_code: '0', maxResult: '20', allNum: '2', allPages: '1', currentPage: '1',
  contentlist: [
    { name: '蛇', detailList: ['梦见蛇通常预示着潜在的变化与智慧。', '也有说法认为蛇代表财富与机遇。'] },
    { name: '蛇缠身', detailList: ['梦见蛇缠身，多见于压力较大的时期。'] }
  ]
}
// 上游不给 allPages：必须如实标注「上游未提供总页数」，绝不补 1。
const NO_PAGES_BODY = Object.assign({}, DREAM_BODY, { allPages: undefined, currentPage: undefined })
// 超长解读：验证 clipReply 真截取且如实标注（上游单组 3200+ 字）。
const LONG_BODY = {
  ret_code: '0', maxResult: '20', allNum: '1', allPages: '1', currentPage: '1',
  contentlist: [{ name: '超长梦境', detailList: ['总论：' + '得顺调成功发展。'.repeat(400)] }]
}
function envelope(body, code, err) {
  return {
    showapi_res_code: code === undefined ? 0 : code,
    showapi_res_error: err === undefined ? '' : err,
    showapi_res_id: 'stub_res_id', showapi_res_body: body
  }
}
function ctxOf(responder) {
  const calls = []
  return { calls, log: () => {}, requestJson: async spec => { calls.push(spec); return responder(spec) } }
}
const okResponder = data => () => ({ ok: true, data, statusCode: 200, bytes: 120, ms: 10 })
const missingCredResp = () => () => ({ ok: false, error: { code: 'SHOWAPI_CREDENTIAL_MISSING', message: '尚未配置在线数据源凭据' } })
const fortuneResponder = () => okResponder(envelope(DREAM_BODY))()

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
const L2 = MENU.MENU_CATEGORIES.find(c => c.cmd === '周公解梦')
const catKb = L2 ? L2.keyboard : []

/* ═══════════ A. 源码契约 ═══════════ */
section('A. 源码契约（单接入点 / 三处缺陷 / 真分页 / 15 钮 + 二级菜单 / 文档凭据同步 / 旧锚点）')
ok('A0 剔注释自证：注释探针被真删，关键 token 仍在（避免假绿）',
  SRC.entry.indexOf('v1.1.0（一级菜单 → 二级菜单）') >= 0 &&
  CODE.entry.indexOf('v1.1.0（一级菜单 → 二级菜单）') < 0 &&
  CODE.entry.indexOf('dream/v1') >= 0 && CODE.entry.indexOf('DREAM_KEYWORD_EMPTY') >= 0 &&
  CODE.creds.indexOf('showapiAppKey') >= 0)

const MF = JSON.parse(SRC.manifest)
const NOTES = JSON.parse(SRC.notes)
ok('A1 manifest 逐字声明唯一接入点 / 二级菜单 / v1.1.0 / network 白名单 / 共享凭据',
  MF.id === 'dream-showapi' && MF.apiVersion === 1 && MF.version === '1.1.0' &&
  MF.output.schema === 'dream/v1' && MF.input.param === 'query' &&
  MF.description.indexOf('一级菜单下设二级菜单可输入任意梦境内容') >= 0 &&
  MF.network.allowPaths.length === 1 && MF.network.allowPaths[0] === PATH &&
  MF.network.host === 'route.showapi.com' && MF.network.allowHosts.length === 1 &&
  MF.network.credential === 'showapiAppKey' && MF.network.enabled === true &&
  MF.network.timeoutMs === 6500 && MF.network.maxBytes === 524288 &&
  MF.qq.enabled === true && MF.qq.claim === true &&
  MF.qq.description.indexOf('enter:false') >= 0 &&
  ['pagination', 'truncated'].every(f => MF.output.fields.indexOf(f) >= 0) &&
  MF.config.apiPath === PATH && MF.config.qqL2Menu.indexOf('enter:false') >= 0 &&
  MF.config.prefixAvoidFirstWord.indexOf('退化首词') >= 0 &&
  MF.config.maxReplyChars === '1800' &&
  MF.commands.length >= 5 && MF.commands.some(c => c.example === '解梦 蛇 第2页'))

ok('A2 notes.json 逐字记录官方契约 / 二级菜单 / 首词避让 / 三处关键词缺陷 / 分页与截取口径',
  NOTES.accessPoints === undefined &&
  NOTES.accessPoint[PATH].required.indexOf('keyWords') >= 0 &&
  NOTES.accessPoint[PATH].optional.indexOf('page') >= 0 &&
  NOTES.accessPoint[PATH].response.indexOf('allPages') >= 0 &&
  NOTES.qqL2Menu.indexOf('menu_category') >= 0 &&
  NOTES.prefixAvoidFirstWord.indexOf('_categoryCmd') >= 0 &&
  NOTES.keywordFix.indexOf('牙掉了') >= 0 &&
  NOTES.keywordFix.indexOf('梦见看牙') >= 0 &&
  NOTES.pagination.indexOf('绝不猜') >= 0 &&
  NOTES.replyClip.indexOf('1800') >= 0 &&
  NOTES.localFallback.indexOf('绝不编造') >= 0 &&
  NOTES.image.indexOf('无图片字段') >= 0 &&
  NOTES.sharedCredential.indexOf('填一次即可十五用') >= 0)

ok('A3 缺陷①修复：「了」不再被当语气词删掉；口语 / 时间前缀分层清理，解梦动词只清一次',
  CODE.entry.indexOf('const LEAD_A = /^(?:请问|') >= 0 &&
  CODE.entry.indexOf('const LEAD_B = /^(?:周公解梦|') >= 0 &&
  CODE.entry.indexOf('const TAIL_RE = /(?:这个梦|') >= 0 &&
  CODE.entry.indexOf('const PAGE_RE = /(') >= 0 &&
  CODE.entry.indexOf('function stripLead(t, re)') >= 0 &&
  CODE.entry.indexOf('t = stripLead(t, LEAD_A)') >= 0 &&
  CODE.entry.indexOf("t = t.replace(LEAD_B, '').trim()") >= 0 &&
  CODE.entry.indexOf("t = t.replace(TAIL_RE, '').trim()") >= 0 &&
  CODE.entry.indexOf('t = t.replace(PAGE_RE, \'\').trim()') >= 0 &&
  // 后缀清理绝不含独立的「了」（旧缺陷就是把「牙掉了」削成「牙掉」）
  CODE.entry.indexOf('|了|') < 0 &&
  CODE.entry.indexOf('分析|吗|呢|吧|啊|呀|哦|。') >= 0)

ok('A4 缺陷②③修复 + 真分页 + 统一分屏：page 由 pageOf 解析，总页数取自上游，长内容不再截断',
  CODE.entry.indexOf('function pageOf(input, raw)') >= 0 &&
  CODE.entry.indexOf('if (!Number.isFinite(n) || n < 1 || n > 999) n = 1') >= 0 &&
  CODE.entry.indexOf('const page = pageOf(input, raw)') >= 0 &&
  CODE.entry.indexOf('form: { keyWords: keyword, page }') >= 0 &&
  CODE.entry.indexOf('const allPages = Number(body.allPages) || 0') >= 0 &&
  CODE.entry.indexOf('const currentPage = Number(body.currentPage) || Number(page) || 1') >= 0 &&
  CODE.entry.indexOf('const pagination = { page: String(page), currentPage, allPages, allNum: total, maxResult }') >= 0 &&
  CODE.entry.indexOf('上游未提供总页数') >= 0 &&
  CODE.entry.indexOf('const MAX_REPLY_CHARS = 1800') >= 0 &&
  CODE.entry.indexOf('function clipReply(text)') >= 0 &&
  // 2026-11-15：长内容改由主程序 replyPaging 按屏承载，插件产出双视图、绝不截断。
  CODE.entry.indexOf('fullText: built.fullText') >= 0 &&
  CODE.entry.indexOf('const build = limitItems =>') >= 0 &&
  CODE.entry.indexOf('已按 QQ 单条消息上限截取') < 0 &&
  CODE.entry.indexOf('完整内容可在插件中心') < 0)

const mainKb = MENU.mainMenuKeyboard()
ok('A5 一级菜单仍是 15 钮 / 5×3，周公解梦按钮进二级菜单且不再发固定示例「梦见蛇」',
  MENU.MAIN_MENU_L1.length === 15 && mainKb.length === 5 &&
  mainKb.every(r => r.length === 3) &&
  mainKb[3][0].data === '周公解梦' &&
  MENU.MAIN_MENU_L1.find(x => x.cmd === '周公解梦').data === '周公解梦' &&
  MENU.MAIN_MENU_L1.find(x => x.cmd === '周公解梦').desc.indexOf('二级菜单') >= 0 &&
  JSON.stringify(mainKb).indexOf('梦见蛇') < 0 &&
  // 演进：唐诗宋词二级菜单落地后分类数由 13 → 14。改用「下限 + 存在性」判据，
  // 后续继续新增二级菜单不再需要反复改这个硬编码数字，同时仍锁住解梦菜单确已落地。
  MENU.MENU_CATEGORIES.length >= 13 &&
  MENU.MENU_CATEGORIES.some(c => c && c.cmd === '周公解梦') &&
  MENU.MAIN_MENU_L1.find(x => x.cmd === '号码吉凶').data === '号码吉凶' &&
  MENU.MAIN_MENU_L1.find(x => x.cmd === '健康知识').data === '健康知识')

ok('A6 周公解梦二级菜单：2 行 5 钮（3+1）/ 3 个 enter:false 前缀 / 刻意不撞分类首词',
  !!L2 && catKb.length === 2 && catKb.reduce((n, r) => n + r.length, 0) === 5 &&
  catKb.map(r => r.length).join(',') === '3,2' &&
  PREFIXES.every((p, i) => catKb[0][i].data === p && catKb[0][i].enter === false) &&
  catKb[1][1].data === '帮助' &&
  JSON.stringify(catKb).indexOf('周公解梦 ') < 0 &&
  L2.md.indexOf('不再直接发一个默认解梦内容') >= 0 &&
  L2.md.indexOf('退化首词') >= 0 &&
  L2.md.indexOf('牙掉了') >= 0 && L2.md.indexOf('第2页') >= 0 &&
  MENU.KNOWN_CMD_SLOTS.indexOf('周公解梦') >= 0)

ok('A7 静态层无「解梦」命令 + enter:false 全链路支持：四处有硬约束',
  !/n\s*:\s*["'](解梦|周公解梦|梦见)["']/.test(CODE.commandDefs) &&
  CODE.reply.indexOf('enter: b.enter !== false') >= 0 &&
  CODE.keyboard.indexOf('b.enter !== false') >= 0 &&
  CODE.interaction.indexOf('hit.enter === false') >= 0 &&
  CODE.interaction.indexOf('已为你填好指令前缀') >= 0 &&
  CODE.bridge.indexOf('MAX_REPLY_CHARS') >= 0)

ok('A8 根 README / 插件 README / 方案第 22 章 / 凭据四处同步，十五者口径未丢',
  SRC.rootReadme.indexOf('周公解梦同为两级菜单') >= 0 &&
  SRC.rootReadme.indexOf('解梦前缀必须避开分类首词') >= 0 &&
  // 演进：唐诗宋词二级菜单落地后，根 README 的计数由「现有五个」同步为「现有六个」。
  SRC.rootReadme.indexOf('现有八个') >= 0 &&
  SRC.rootReadme.indexOf('dream-showapi') >= 0 &&
  SRC.rootReadme.indexOf('十五者') >= 0 && SRC.rootReadme.indexOf('共用同一份') >= 0 &&
  SRC.readme.indexOf('周公解梦 蛇') >= 0 &&
  SRC.readme.indexOf('牙掉了') >= 0 &&
  SRC.readme.indexOf('不内置任何解梦数据') >= 0 &&
  SRC.readme.indexOf('请勿迷信') >= 0 &&
  SRC.doc.indexOf('## 22. 周公解梦二级菜单升级') >= 0 &&
  SRC.doc.indexOf('verify-plugin-dream-upgrade.js') >= 0 &&
  CODE.creds.indexOf('周公解梦 1601-2（一级菜单下设二级菜单') >= 0 &&
  SRC.creds.indexOf('dream-showapi（周公解梦 1601-2）') >= 0 &&
  SRC.creds.indexOf('填一次即可十五用') >= 0)

ok('A9 旧解梦守卫的逐字锚点全部保留（升级不破坏既有契约）',
  SRC.entry.indexOf('claim: isDreamIntent,') >= 0 &&
  SRC.entry.indexOf("const DISCLAIMER = '梦境解读来源于网络公开资料") >= 0 &&
  SRC.entry.indexOf('disclaimer: DISCLAIMER') >= 0 &&
  SRC.entry.indexOf('data: { decline: !explicit, available: [] }') >= 0 &&
  SRC.entry.indexOf('if (Number(env.showapi_res_code) !== 0) {') >= 0 &&
  SRC.entry.indexOf("Number(body.ret_code || '0') !== 0") >= 0 &&
  SRC.entry.indexOf("return declineErr('DREAM_NOT_FOUND'") >= 0 &&
  SRC.entry.indexOf("return declineErr('HTTP_NOT_AVAILABLE'") >= 0 &&
  SRC.entry.indexOf("return declineErr('SHOWAPI_RES_CODE'") >= 0 &&
  SRC.entry.indexOf("return declineErr('DREAM_KEYWORD_EMPTY'") >= 0 &&
  SRC.entry.indexOf("path: PATH, method: 'POST', credential: CREDENTIAL") >= 0)

/* ═══════════ 主流程 ═══════════ */
let server
;(async () => {
  /* ── B. 本机真实 HTTP 往返 ── */
  section('B. pluginHttp 本机真实 HTTP 往返（appKey / keyWords / page 真进请求）')
  const seen = []
  const port = await new Promise(resolve => {
    server = http.createServer((req, res) => {
      let body = ''
      req.on('data', c => { body += c })
      req.on('end', () => {
        seen.push({ url: req.url, method: req.method, body })
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify(envelope(DREAM_BODY)))
      })
    })
    server.listen(0, '127.0.0.1', () => resolve(server.address().port))
  })
  const baseHttp = (p, form) => ({
    host: '127.0.0.1', allowHosts: ['127.0.0.1'], allowPaths: [PATH],
    path: p, method: 'POST', appKey: KEY, timeoutMs: 2500, maxBytes: 65536,
    scheme: 'http', port, form: form || {}
  })
  const b1 = await HTTP.requestJson(baseHttp(PATH, { keyWords: '蛇', page: '1' }))
  const r1 = seen[seen.length - 1]
  ok('B1 /1601-2 真往返：appKey 进 query，keyWords=蛇 与 page=1 真进表单',
    b1.ok && r1.method === 'POST' && r1.url.indexOf(PATH) >= 0 && /appKey=/.test(r1.url) &&
    /keyWords=/.test(r1.body) && /page=1/.test(r1.body) && seen.length === 1,
    { url: r1.url, body: decodeURIComponent(r1.body).slice(0, 120) })
  const b2 = await HTTP.requestJson(baseHttp(PATH, { keyWords: '牙掉了', page: '2' }))
  const r2 = seen[seen.length - 1]
  ok('B2 第二页真往返：keyWords=牙掉了 与 page=2 真进表单（中文与页码都不丢）',
    b2.ok && /keyWords=/.test(r2.body) && /page=2/.test(r2.body) &&
    decodeURIComponent(r2.body).indexOf('牙掉了') >= 0 && seen.length === 2,
    { body: decodeURIComponent(r2.body).slice(0, 120) })
  const before3 = seen.length
  const b3 = await HTTP.requestJson(baseHttp('/1601-99', {}))
  ok('B3 未声明路径 /1601-99 被拒，服务端零新增请求',
    !b3.ok && b3.error.code === 'HTTP_PATH_FORBIDDEN' && seen.length === before3)
  ok('B4 明文 AppKey 只出现在真请求的 query，失败响应不带密钥',
    /appKey=SECRET_APPKEY_XYZ_1234/.test(seen[0].url) && JSON.stringify(b3).indexOf(KEY) < 0)

  /* ── C. 凭据：十五者共用同一份 AppKey ── */
  section('C. pluginCredentials 双键隔离 / 掩码 / 留空 / clear / 解梦升级标注')
  ok('C1 仍然只有一个凭据字段，hint 写明解梦二级菜单与真分页，十五者口径保留',
    CREDS.CREDENTIALS.length === 1 && CREDS.CREDENTIALS[0].key === 'showapiAppKey' &&
    CREDS.CREDENTIALS[0].hint.indexOf('周公解梦 1601-2（一级菜单下设二级菜单') >= 0 &&
    CREDS.CREDENTIALS[0].hint.indexOf('page 真分页') >= 0 &&
    CREDS.CREDENTIALS[0].consumer.indexOf('dream-showapi（周公解梦 1601-2）') >= 0 &&
    CREDS.CREDENTIALS[0].consumer.indexOf('三个 enter:false 前缀') >= 0 &&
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

  /* ── D. 入口五类输入与三处缺陷修复真跑 ── */
  section('D. dream-showapi 入口真跑（三前缀 / 自然语言 / 真分页 / 三处缺陷 / 截取 / 错误码）')
  for (let i = 0; i < INPUTS.length; i++) {
    const c = ctxOf(fortuneResponder)
    const r = await ENTRY.run(INPUTS[i], c)
    const form = c.calls[0] && c.calls[0].form
    ok('D' + (i + 1) + ' ' + JSON.stringify(INPUTS[i]) + ' → keyWords=' + KEYWORDS[i] + ' / page=' + PAGES[i] + '，声明与来源都在',
      r.ok && r.data.schema === 'dream/v1' && r.data.mode === 'search' &&
      r.data.keyword === KEYWORDS[i] && c.calls.length === 1 && c.calls[0].path === PATH &&
      c.calls[0].credential === 'showapiAppKey' &&
      !!form && form.keyWords === KEYWORDS[i] && form.page === PAGES[i] &&
      r.data.pagination.page === PAGES[i] && r.data.pagination.allPages === 1 &&
      r.data.disclaimer.indexOf('请勿迷信') >= 0 &&
      r.data.replyText.indexOf('请勿迷信') >= 0 && r.data.replyText.length <= 1800,
      { keyword: r.data && r.data.keyword, form })
  }

  ok('D6 缺陷①：「梦见牙掉了」保留「了」，官方示例词不再被改坏；疑问后缀仍正常清理',
    ENTRY.extractKeyword('梦见牙掉了') === '牙掉了' &&
    ENTRY.extractKeyword('解梦 牙掉了') === '牙掉了' &&
    ENTRY.extractKeyword('梦见蛇是什么意思') === '蛇' &&
    ENTRY.extractKeyword('梦见看牙') === '看牙')

  ok('D7 缺陷②：口语 / 时间前缀不再混进 keyWords（我梦见蛇 / 昨晚梦到水 / 我昨晚梦见蛇）',
    ENTRY.extractKeyword('我梦见蛇') === '蛇' &&
    ENTRY.extractKeyword('我梦到水') === '水' &&
    ENTRY.extractKeyword('昨晚梦见蛇') === '蛇' &&
    ENTRY.extractKeyword('我昨晚梦见蛇') === '蛇' &&
    ENTRY.extractKeyword('帮我解梦 蛇') === '蛇')

  ok('D8 缺陷③ + pageOf：翻页后缀不再混进关键词，页码越界如实回 1',
    ENTRY.extractKeyword('解梦 蛇 第2页') === '蛇' &&
    ENTRY.extractKeyword('解梦 蛇 page=3') === '蛇' &&
    ENTRY.pageOf('解梦 蛇 第2页', '解梦 蛇 第2页') === '2' &&
    ENTRY.pageOf('解梦 蛇 page=3', '解梦 蛇 page=3') === '3' &&
    ENTRY.pageOf('解梦 蛇 第9999页', '解梦 蛇 第9999页') === '1' &&
    ENTRY.pageOf('解梦 蛇', '解梦 蛇') === '1' &&
    ENTRY.pageOf({ query: '解梦 蛇', page: 4 }, '解梦 蛇') === '4')

  const dNoPages = await ENTRY.run('解梦 蛇', ctxOf(okResponder(envelope(NO_PAGES_BODY))))
  ok('D9 上游不给 allPages：如实标「上游未提供总页数」，不猜、不补 1',
    dNoPages.ok && dNoPages.data.pagination.allPages === 0 &&
    dNoPages.data.replyText.indexOf('上游未提供总页数') >= 0)

  const dLongCtx = ctxOf(okResponder(envelope(LONG_BODY)))
  const dLong = await ENTRY.run('解梦 蛇', dLongCtx)
  ok('D10 超长上游内容不再截断：完整原文与免责声明都在正文里，分屏交给桥接层',
    dLong.ok && dLong.data.truncated === false && dLong.data.replyText.length > 1800 &&
    dLong.data.replyText.indexOf('已按 QQ 单条消息上限截取') < 0 &&
    dLong.data.replyText.indexOf('完整内容可在插件中心') < 0 &&
    dLong.data.items[0].detailList[0].length > 1000 &&
    dLong.data.replyText.indexOf(dLong.data.items[0].detailList[0]) >= 0 &&
    dLong.data.replyText.indexOf('请勿迷信') >= 0 &&
    dLong.data.fullText === dLong.data.replyText)

  const dErrs = [
    await ENTRY.run('解梦 蛇', ctxOf(okResponder(envelope(DREAM_BODY, -1004, 'appKey err')))),
    await ENTRY.run('解梦 蛇', ctxOf(okResponder(envelope({ ret_code: '1', remark: '未查询到结果', msg: '未找到' })))),
    await ENTRY.run('解梦 蛇', ctxOf(okResponder(envelope({ ret_code: '0', contentlist: [] })))),
    await ENTRY.run('解梦 蛇', { log: () => {} }),
    await ENTRY.run('解梦 蛇', ctxOf(missingCredResp())),
    await ENTRY.run('解梦', ctxOf(fortuneResponder)),
    await ENTRY.run('', ctxOf(fortuneResponder))
  ]
  ok('D11 系统 / 业务错误 / 0 命中 / 缺 HTTP / 缺凭据 / 空关键词 / 空输入逐字回，decline 与显式意图一致',
    !dErrs[0].ok && dErrs[0].error.code === 'SHOWAPI_RES_CODE' && /appKey err/.test(dErrs[0].error.message) && dErrs[0].data.decline === false &&
    !dErrs[1].ok && dErrs[1].error.code === 'SHOWAPI_BUSINESS' && /未查询到结果|未找到/.test(dErrs[1].error.message) &&
    !dErrs[2].ok && dErrs[2].error.code === 'DREAM_NOT_FOUND' &&
    !dErrs[3].ok && dErrs[3].error.code === 'HTTP_NOT_AVAILABLE' &&
    !dErrs[4].ok && dErrs[4].error.code === 'SHOWAPI_CREDENTIAL_MISSING' &&
    !dErrs[5].ok && dErrs[5].error.code === 'DREAM_KEYWORD_EMPTY' &&
    !dErrs[6].ok && dErrs[6].error.code === 'DREAM_INPUT_EMPTY')

  ok('D12 claim 认领二级菜单全部前缀 / 自然语言，闲聊与其它在线插件诉求一律不认领',
    INPUTS.concat(['周公解梦', '梦见蛇', '解梦 牙掉了', '梦到 水']).every(t => ENTRY.claim(t) === true) &&
    ['你好', '帮我写代码', '今天吃什么', '红烧肉', '', '新闻 科技', '菜谱 面条', '养生知识', '高血压', '静夜思', '黄历']
      .every(t => ENTRY.claim(t) === false))

  /* ── E. 二级菜单真链路 + QQ 桥接 ── */
  section('E. 二级菜单真链路（replyCatalog / keyboard / interactionEngine / pluginMessage）')
  const eDb0 = fakeDb()
  const e1 = await REPLY.resolve('周公解梦', eDb0, { botAppId: 'APPID' })
  ok('E1 一级按钮「周公解梦」真解析成 menu_category 二级菜单，不是固定一条解梦回复',
    !!e1 && e1._source === 'menu_category' && e1.matched === '周公解梦' &&
    e1.content.indexOf('不再直接发一个默认解梦内容') >= 0 &&
    Array.isArray(e1.keyboard) && e1.keyboard.length === 2)

  const e2texts = INPUTS.concat(['解梦 蛇 page=2', '梦到 水'])
  const e2 = await Promise.all(e2texts.map(t => REPLY.resolve(t, eDb0, { botAppId: 'APPID' })))
  ok('E2 7 条带参数解梦指令不被静态层 / 分类层截胡，全部返回 null 落到插件链',
    e2.every(r => r === null), e2.map(r => r && (r._source + ':' + r.matched)))

  const eTrap = await REPLY.resolve('周公解梦 蛇', eDb0, { botAppId: 'APPID' })
  ok('E3 真跑证明分类首词截胡确实存在：带参「周公解梦 蛇」只会再次打开二级菜单（故前缀必须避开）',
    !!eTrap && eTrap._source === 'menu_category' && eTrap.matched === '周公解梦')

  const official = REPLY.toOfficialKeyboard(catKb)
  ok('E4 简写键盘转 QQ 官方键盘：2 行 4 钮，3 个前缀按钮 enter=false，返回按钮 enter=true',
    official.content.rows.length === 2 &&
    // 2026-11-11：各二级菜单末行新增「📖 使用说明」入口，按钮总数 +1
    official.content.rows.reduce((n, r) => n + r.buttons.length, 0) === 5 &&
    official.content.rows[0].buttons.every(b => b.action.enter === false) &&
    official.content.rows[0].buttons[0].action.data === '解梦 ' &&
    official.content.rows[1].buttons[0].action.enter === true &&
    official.content.rows[1].buttons[0].action.data === '帮助')

  const hitFalse = KB.buttonDataOf({ button_data: '解梦 ', enter: false, button_id: 'kb_1_1' })
  ok('E5 buttonDataOf 真解析 enter:false，前缀逐字保留',
    hitFalse && hitFalse.data === '解梦 ' && hitFalse.enter === false)

  const iDb = fakeDb()
  const i1 = await INTERACTION.handleInteraction({
    db: iDb, cred: { botAppId: 'APPID' },
    event: { button_data: '解梦 ', enter: false, button_id: 'kb_1_1' },
    ctx: { ownerUserId: 'u_test' }
  })
  const iLog = (iDb._store.interaction_logs || [])[0]
  ok('E6 点「输入梦境」只给前缀提示、不执行命令、不带键盘，点击真落库标 enter_false',
    i1.handled === true && i1.msgType === 0 && i1.keyboard === null &&
    i1.content.indexOf('已为你填好指令前缀，请补上参数后发送：解梦 ') >= 0 &&
    !!iLog && iLog.replySource === 'enter_false' && iLog.botAppId === 'APPID')

  const eCtx = { botAppId: 'APPID', ownerUserId: 'u_test', isC2C: true, openid: 'OPENID' }
  for (let i = 0; i < INPUTS.length; i++) {
    const stub = stubHttp(fortuneResponder)
    const r = await BRIDGE.resolve(bridgeDb(), INPUTS[i], eCtx, bridgeOpts(stub))
    ok('E' + (7 + i) + ' QQ 里 ' + JSON.stringify(INPUTS[i]) + ' 真接管，表单收到 keyWords=' + KEYWORDS[i] + ' / page=' + PAGES[i],
      r.claimed === true && r.source === 'plugin:dream-showapi' &&
      stub.calls.length === 1 && stub.calls[0].path === PATH &&
      stub.calls[0].appKey === KEY &&
      stub.calls[0].form.keyWords === KEYWORDS[i] && stub.calls[0].form.page === PAGES[i] &&
      r.content.indexOf('请勿迷信') >= 0 && r.content.length <= 1830,
      { source: r.source, path: stub.calls[0] && stub.calls[0].path, form: stub.calls[0] && stub.calls[0].form })
  }

  const e12stub = stubHttp(fortuneResponder)
  const e12 = await BRIDGE.resolve(bridgeDb(), '解梦 蛇', eCtx,
    { http: e12stub, credentialFor: async () => '' })
  ok('E12 缺 AppKey：零外部请求，显式指令如实回凭据缺失原因（不静默、不编造）',
    e12stub.calls.length === 0 && e12.claimed === true &&
    e12.content.indexOf('尚未配置在线数据源凭据') >= 0,
    { calls: e12stub.calls.length, content: (e12.content || '').slice(0, 120) })

  const e13stub = stubHttp(fortuneResponder)
  const e13db = bridgeDb()
  seedState(e13db, { 'dream-showapi': true })
  const e13 = await BRIDGE.resolve(e13db, '解梦 蛇', eCtx, bridgeOpts(e13stub))
  ok('E13 停用 dream-showapi 后二级菜单指令不再接管，零外部请求',
    e13.claimed === false && e13stub.calls.length === 0)

  const e14stub = stubHttp(fortuneResponder)
  const e14 = await BRIDGE.resolve(bridgeDb(), '你好', eCtx, bridgeOpts(e14stub))
  ok('E14 闲聊「你好」→ 不认领、零外部请求（不劫持聊天）',
    e14.claimed === false && e14stub.calls.length === 0)

  /* ── G. 变异翻红 ── */
  section('G. 变异翻红（逐字替换源码后真跑到坏行为）')
  // M1 一级按钮回到固定示例
  {
    const v = loadModule(replaceOnce(SRC.menu,
      "{ label: '🔮 周公解梦', data: '周公解梦' }",
      "{ label: '🔮 周公解梦', data: '梦见蛇' }", 'M1 固定示例'),
      path.join(ROOT, P.menu), {})
    ok('M1 一级按钮改回发固定示例「梦见蛇」→ 主菜单键盘真出现它（翻红）',
      JSON.stringify(v.mainMenuKeyboard()).indexOf('梦见蛇') >= 0); m++
  }
  // M2 二级菜单丢掉 enter:false
  {
    const v = loadModule(replaceOnce(SRC.menu,
      "data: '解梦 ', enter: false", "data: '解梦 ', enter: true", 'M2 丢掉 enter:false'),
      path.join(ROOT, P.menu), {})
    const k = v.MENU_CATEGORIES.find(c => c.cmd === '周公解梦').keyboard
    const o = REPLY.toOfficialKeyboard(k)
    ok('M2 输入梦境按钮变成自动发送 → QQ 官方键盘 enter 真变 true（翻红）',
      o.content.rows[0].buttons[0].action.enter === true); m++
  }
  // M3 恢复「了」误删
  {
    const v = loadModule(replaceOnce(SRC.entry,
      '分析|吗|呢|吧|啊|呀|哦|。', '分析|吗|呢|吧|啊|呀|哦|了|。', 'M3 恢复删「了」'),
      path.join(ROOT, P.entry), {})
    ok('M3 把「了」加回后缀清理 → 「梦见牙掉了」又被削成「牙掉」（翻红）',
      v.extractKeyword('梦见牙掉了') === '牙掉' && v.extractKeyword('解梦 牙掉了') === '牙掉'); m++
  }
  // M4 口语前缀不再清理
  {
    const v = loadModule(replaceOnce(SRC.entry,
      '  t = stripLead(t, LEAD_A)', '  // t = stripLead(t, LEAD_A)', 'M4 口语前缀未清'),
      path.join(ROOT, P.entry), {})
    ok('M4 去掉口语 / 时间前缀清理 → 「我梦见蛇」又把前缀混进 keyWords（翻红）',
      v.extractKeyword('我梦见蛇') === '我梦见蛇' && v.extractKeyword('昨晚梦到水').indexOf('昨晚') >= 0); m++
  }
  // M5 分页写死
  {
    const v = loadModule(replaceOnce(SRC.entry,
      'form: { keyWords: keyword, page }', "form: { keyWords: keyword, page: '1' }", 'M5 分页写死'),
      path.join(ROOT, P.entry), {})
    const c = ctxOf(fortuneResponder)
    const r = await v.run('解梦 蛇 第2页', c)
    ok('M5 表单页码写死 1 → 用户要第 2 页却仍发 page=1（翻红）',
      r.ok && c.calls[0].form.page === '1' && r.data.pagination.page === '2'); m++
  }
  // M6 0 命中被包装成成功
  {
    const v = loadModule(replaceOnce(SRC.entry,
      "  if (!list.length) return declineErr('DREAM_NOT_FOUND',",
      "  if (false) return declineErr('DREAM_NOT_FOUND',", 'M6 0 命中编造'),
      path.join(ROOT, P.entry), {})
    const r = await v.run('解梦 蛇', ctxOf(okResponder(envelope({ ret_code: '0', contentlist: [] }))))
    ok('M6 0 命中不再拦截 → 空列表被包装成成功（翻红）',
      r.ok === true && r.data.items.length === 0); m++
  }
  // M7 删免责声明
  {
    const v = loadModule(replaceOnce(SRC.entry,
      "const DISCLAIMER = '梦境解读来源于网络公开资料（参考《周公解梦全书》等民俗文化内容），仅供娱乐与参考，请勿迷信、不作为现实决策依据。'",
      "const DISCLAIMER = ''", 'M7 删免责声明'), path.join(ROOT, P.entry), {})
    const r = await v.run('解梦 蛇', ctxOf(fortuneResponder))
    ok('M7 删娱乐声明 → 回复不再含「请勿迷信」（翻红）',
      r.ok && r.data.replyText.indexOf('请勿迷信') < 0); m++
  }
  // M8 claim 全认领
  {
    const v = loadModule(replaceOnce(SRC.entry,
      '  claim: isDreamIntent,', '  claim: () => true,', 'M8 claim 全认领'),
      path.join(ROOT, P.entry), {})
    ok('M8 claim 改为全认领 → 「你好」被认领（翻红）',
      v.claim('你好') === true && v.claim('今天天气') === true); m++
  }
  // M9 空关键词不拦截
  {
    const v = loadModule(replaceOnce(SRC.entry,
      '    if (!keyword) {', '    if (false && !keyword) {', 'M9 空关键词编造'),
      path.join(ROOT, P.entry), {})
    const c = ctxOf(fortuneResponder)
    const r = await v.run('解梦', c)
    ok('M9 空关键词不再拦截 → 空 keyWords 被真发到上游（翻红）',
      r.ok === true && c.calls.length === 1 && c.calls[0].form.keyWords === ''); m++
  }
  // M10 忽略 -1004
  {
    const v = loadModule(replaceOnce(SRC.entry,
      '    if (Number(env.showapi_res_code) !== 0) {',
      '    if (false && Number(env.showapi_res_code) !== 0) {', 'M10 忽略 -1004'),
      path.join(ROOT, P.entry), {})
    const r = await v.run('解梦 蛇', ctxOf(okResponder(envelope(DREAM_BODY, -1004, 'appKey err'))))
    ok('M10 忽略 -1004 → 无效 AppKey 被当成成功（翻红）', r.ok === true); m++
  }

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 / 变异 ' + m + ' 组 ===')
  if (bad.length) console.log('失败项：\n - ' + bad.join('\n - '))
  if (server) server.close()
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error('守卫运行异常：', e); if (server) server.close(); process.exit(2) })
