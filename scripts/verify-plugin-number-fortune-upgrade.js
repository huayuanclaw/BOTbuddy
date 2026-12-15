#!/usr/bin/env node
'use strict'
// 守卫：号码吉凶 ShowAPI 1617 五接入点升级 + 一级菜单下的二级菜单（任务 #359 验收脚本）。
//
// 铁律：真跑 > 正则；async 必 await；剔注释用 TS 扫描器且区间去重；
//       变异锚点逐字唯一且必须真跑到坏行为才翻红；缺凭据不联网、不编造；
//       官方 expList 未识别行一律原样保留、contentList 按对象数组结构化；
//       姓名打分超长按 1800 上限截取并如实标注，结构化数据保留完整上游内容。
//
// 分层：
//   A 源码契约（官方五接入点 / 三处真实缺陷修复 / 15 钮 + 二级菜单 / 文档凭据同步 / 旧守卫锚点）
//   B pluginHttp 本机真实 HTTP server 往返（五个路径都真发 + 未声明路径被拒且零请求）
//   C pluginCredentials 双键隔离 / 掩码 / 留空 / clear / 十五者共用同一份 AppKey
//   D number-fortune-showapi 入口五类输入真跑（车牌 / 公司名 / 姓名打分 / 错误码 / claim / 类型）
//   E 二级菜单真链路（replyCatalog / keyboard / interactionEngine / pluginMessage）
//   G 10 组变异：逐字替换源码，真跑到坏行为才翻红
//
// 跑法：cd E:/Desktop/BOTbuddy && node scripts/verify-plugin-number-fortune-upgrade.js
const fs = require('fs')
const path = require('path')
const http = require('http')
const ROOT = path.resolve(__dirname, '..')
const ts = require(path.join(ROOT, 'desktop', 'node_modules', 'typescript'))

const P = {
  entry: 'server/plugins/number-fortune-showapi/index.js',
  manifest: 'server/plugins/number-fortune-showapi/manifest.json',
  notes: 'server/plugins/number-fortune-showapi/data/notes.json',
  readme: 'server/plugins/number-fortune-showapi/README.md',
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
  recipe: 'server/plugins/recipe-showapi/index.js'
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
  entry: clean(SRC.entry, 'numberFortuneShowapi.js'),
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
const PATHS = ['/1617-1', '/1617-2', '/1617-3', '/1617-4', '/1617-5']
const PREFIXES = ['测吉凶 手机 ', '测吉凶 车牌 ', '测吉凶 QQ ', '测吉凶 公司 ', '测吉凶 姓名 ']
const TYPES = ['mobile', 'carNo', 'qq', 'company', 'name']
const FORMS = ['mobile', 'carNo', 'qq', 'companyName', 'surname']
const INPUTS = [
  '测吉凶 手机 13778888777', '测吉凶 车牌 沪A12345', '测吉凶 QQ 123456',
  '测吉凶 公司 腾讯科技', '测吉凶 姓名 张三'
]
const VALS = ['13778888777', '沪A12345', '123456', '腾讯科技', '张三']

// 官方 1617 返回示例（字段逐字取自官方页面）。
const MOBILE_BODY = {
  ret_code: '0', remark: '查询成功！', title: '手机号码吉凶',
  expList: ['号码：13778888777', '数理：第57数', '签语：努力经营，时来运转，旷野枯草，春来花开',
    '吉凶：吉', '详解：主人的性格类型：[热情/善变梦想家型]']
}
const CAR_BODY = {
  ret_code: '0', remark: '查询成功！', title: '',
  expList: ['您测试的车牌号：闽C XXXXX 泉州 (归属地)', '命理：谦恭做事，外得人和，大事成就，一门兴隆。',
    '数理：[福寿]福寿共照的立身家数。[大吉] 签语：福寿圆满，富贵荣誉。',
    '可能给车主带来的性格暗示及运势诱导：与母亲无缘，自尊心强，好管闲事。']
}
const COMPANY_BODY = {
  ret_code: '0', remark: '查询成功！', title: '您测试的公司名：昆明秀派科技有限公司',
  expList: ['易理：如走夜路，前途无光，希望不大，劳而无功。',
    '『数理』：[云头望月] 挽回乏力的身疲力尽数。[凶] 『签语』：云头望月，身疲力尽。']
}
// 官方 1617-5 真实结构：contentList 是对象数组，共 8 组（此处取 3 组 + 5 组占位用于省略验证）。
function nameGroups(n) {
  const all = [
    { title: '【张三】的姓名测试打分结果如下', expList: ['【张三】的姓名综合评分：80（满分为100分，60分及格）'] },
    { title: '姓名五格测试', expList: ['天格：12 人格：14 地格：4 外格：2 总格：14'] },
    { title: '姓名三才配置测吉凶', expList: ['三才配置：【木火火】', '吉凶分析：【半吉】'] },
    { title: '天格 12 的解析', expList: ['意志薄弱的家庭寂寞数。【凶】'] },
    { title: '人格 14 的解析', expList: ['沦落天崖失意烦闷的数。【凶】'] },
    { title: '地格 4 的解析', expList: ['破败凶变的万事休止数。【凶】'] },
    { title: '外格 2 的解析', expList: ['混沌末定，分离破败数。【大凶】'] },
    { title: '总格 14 的解析', expList: ['沦落天崖失意烦闷的数。【凶】'] }
  ]
  return all.slice(0, n)
}
const NAME_BODY = { ret_code: '0', remark: '查询成功！', contentList: nameGroups(8) }
// 超长分组：验证 clipReply 真截取且如实标注（上游单组 3200+ 字，确保稳过 1800 上限）。
const LONG_BODY = {
  ret_code: '0', remark: '查询成功！',
  contentList: [{ title: '超长三才配置', expList: ['总论：' + '得顺调成功发展。'.repeat(400)] }]
}
function envelope(body, code, err) {
  return { showapi_res_code: code === undefined ? 0 : code,
    showapi_res_error: err === undefined ? '' : err,
    showapi_res_id: 'stub_res_id', showapi_res_body: body }
}
function bodyFor(spec) {
  if (spec.path === '/1617-1') return MOBILE_BODY
  if (spec.path === '/1617-2') return CAR_BODY
  if (spec.path === '/1617-4') return COMPANY_BODY
  if (spec.path === '/1617-5') return NAME_BODY
  return MOBILE_BODY // /1617-3 QQ号 与 /1617-1 同结构
}
function fortuneResponder(spec) {
  return { ok: true, data: envelope(bodyFor(spec)), statusCode: 200, bytes: 300, ms: 12 }
}
const okResponder = data => () => ({ ok: true, data, statusCode: 200, bytes: 120, ms: 10 })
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
const L2 = MENU.MENU_CATEGORIES.find(c => c.cmd === '号码吉凶')
const catKb = L2 ? L2.keyboard : []

/* ═══════════ A. 源码契约 ═══════════ */
section('A. 源码契约（官方五接入点 / 三处缺陷修复 / 15 钮 + 二级菜单 / 文档凭据同步 / 旧锚点）')
ok('A0 剔注释自证：注释探针被真删，关键 token 仍在（避免假绿）',
  SRC.entry.indexOf('1617-5   返回') >= 0 && CODE.entry.indexOf('1617-5   返回') < 0 &&
  CODE.entry.indexOf('number-fortune/v1') >= 0 && CODE.entry.indexOf('NF_NO_TARGET') >= 0 &&
  CODE.creds.indexOf('showapiAppKey') >= 0)

const MF = JSON.parse(SRC.manifest)
const NOTES = JSON.parse(SRC.notes)
ok('A1 manifest 逐字声明官方五接入点 / 二级菜单 / v1.1.0 / network 白名单 / 共享凭据',
  MF.id === 'number-fortune-showapi' && MF.apiVersion === 1 && MF.version === '1.1.0' &&
  MF.output.schema === 'number-fortune/v1' && MF.input.param === 'query' &&
  MF.description.indexOf('基于周易数理') >= 0 && MF.description.indexOf('吉凶预测及建议') >= 0 &&
  PATHS.every(p => MF.config.apiPaths.indexOf(p) >= 0) &&
  PATHS.every(p => MF.network.allowPaths.indexOf(p) >= 0) &&
  MF.network.allowPaths.length === 5 && MF.network.host === 'route.showapi.com' &&
  MF.network.allowHosts.length === 1 && MF.network.allowHosts[0] === 'route.showapi.com' &&
  MF.network.credential === 'showapiAppKey' && MF.network.enabled === true &&
  MF.network.timeoutMs === 6500 && MF.network.maxBytes === 524288 &&
  MF.qq.enabled === true && MF.qq.claim === true &&
  MF.qq.description.indexOf('enter:false') >= 0 &&
  ['extraLines', 'sections', 'groupCount', 'omittedGroups', 'truncated', 'apiPath']
    .every(f => MF.output.fields.indexOf(f) >= 0) &&
  MF.config.maxReplyChars === '1800' && MF.config.maxSectionGroups === '6')

ok('A2 notes.json 逐字记录官方五接入点参数与两类真实返回结构（contentList 不再是 String）',
  NOTES.official.indexOf('基于周易数理') >= 0 &&
  PATHS.every(p => NOTES.accessPoints[p] && NOTES.accessPoints[p].param) &&
  NOTES.accessPoints['/1617-5'].param.indexOf('surname') >= 0 &&
  NOTES.accessPoints['/1617-5'].param.indexOf('name') >= 0 &&
  NOTES.responseFields_1617_5.showapi_res_body.contentList.indexOf('Object[]') >= 0 &&
  NOTES.responseFields_1617_5.showapi_res_body.contentList.indexOf('旧版文档误记为 String') >= 0 &&
  NOTES.responseFields_1617_1_4.showapi_res_body.expList.indexOf('车牌号用') >= 0 &&
  NOTES.localFallback.indexOf('绝不编造') >= 0 && NOTES.image.indexOf('无图片字段') >= 0)

ok('A3 缺陷①修复：expList 未识别行收进 extraLines 并原样展示，兼容『数理』/『签语』变体',
  CODE.entry.indexOf('const out = { number: \'\', shuli: \'\', qianyu: \'\', jixiong: \'\', xiangjie: \'\', extraLines: [] }') >= 0 &&
  CODE.entry.indexOf("key === '『数理』'") >= 0 &&
  CODE.entry.indexOf("key === '『签语』'") >= 0 &&
  CODE.entry.indexOf('else out.extraLines.push(line.trim())') >= 0 &&
  CODE.entry.indexOf('for (const line of (f.extraLines || [])) lines.push') >= 0 &&
  CODE.entry.indexOf('if (f.title && f.title !==') >= 0)

ok('A4 缺陷②修复：contentList 按官方对象数组结构化成 sections，绝不编造分组标题，兼容字符串兜底',
  CODE.entry.indexOf('function parseContentList(') >= 0 &&
  CODE.entry.indexOf("typeof contentList === 'string'") >= 0 &&
  CODE.entry.indexOf('Array.isArray(item.expList)') >= 0 &&
  CODE.entry.indexOf('sections.push({ title: String(item.title || \'\').trim(), lines })') >= 0 &&
  CODE.entry.indexOf('contentList.join') < 0 &&
  CODE.entry.indexOf('content = p.text') >= 0 &&
  CODE.entry.indexOf('sections, groupCount') >= 0)

ok('A5 缺陷③修复 + 双视图：remark 空不再恒追加空括号；默认视图限量、完整视图不省略',
  // 2026-11-15：长内容改由主程序 replyPaging 分屏承载，插件产出
  // displayText（未截断默认正文）与 fullText（无省略全部分组）两个视图。
  CODE.entry.indexOf('clipReply(brief.text)') >= 0 &&
  CODE.entry.indexOf('displayText: built.display') >= 0 &&
  CODE.entry.indexOf('fullText: built.full') >= 0 &&
  CODE.entry.indexOf('点「显示全部内容」查看全部') >= 0 &&
  // 旧 replyText 的截断 note 仍保留供插件中心 / 旧守卫使用，但 QQ 走 displayText，
  // 用户不会再看到「插件中心试运行」；净化判据放在真跑的 D 段验证。
  CODE.entry.indexOf('const build = limitGroups =>') >= 0 &&
  CODE.entry.indexOf('const MAX_REPLY_CHARS = 1800') >= 0 &&
  CODE.entry.indexOf('const MAX_SECTION_GROUPS = 6') >= 0 &&
  CODE.entry.indexOf('if (text.length <= MAX_REPLY_CHARS) return { text, truncated: false }') >= 0 &&
  CODE.entry.indexOf('已按 QQ 单条消息上限截取') >= 0 &&
  CODE.entry.indexOf('此处展示前') >= 0 &&
  // 修好的写法：if 带花括号，把两行 push 一起包住
  CODE.entry.indexOf("  if (f.remark && f.remark !== '-' && f.remark !== '（上游未提供）') {") >= 0 &&
  CODE.entry.indexOf("lines.push('（' + f.remark + '）')") >= 0 &&
  // 旧缺陷写法必须消失（分号后恒执行）
  CODE.entry.indexOf(") lines.push(''); lines.push('（' + f.remark + '）')") < 0)

const mainKb = MENU.mainMenuKeyboard()
ok('A6 一级菜单仍是 15 钮 / 5×3，号码吉凶按钮进入二级菜单且不再发固定示例号码',
  MENU.MAIN_MENU_L1.length === 15 && mainKb.length === 5 &&
  mainKb.every(r => r.length === 3) &&
  mainKb[4][2].data === '号码吉凶' &&
  MENU.MAIN_MENU_L1.find(x => x.cmd === '号码吉凶').data === '号码吉凶' &&
  MENU.MAIN_MENU_L1.find(x => x.cmd === '号码吉凶').desc.indexOf('二级菜单') >= 0 &&
  JSON.stringify(mainKb).indexOf('测吉凶 13778888777') < 0 &&
  MENU.MAIN_MENU_L1.find(x => x.cmd === '菜谱大全').data === '菜谱大全' &&
  MENU.MAIN_MENU_L1.find(x => x.cmd === '新闻头条').data === '新闻头条' &&
  MENU.MAIN_MENU_L1.find(x => x.cmd === '健康知识').data === '健康知识')

ok('A7 号码吉凶二级菜单：3 行 8 钮（3+3+1）/ 5 个 enter:false 类型前缀 / 官方五接入点口径',
  !!L2 && catKb.length === 3 && catKb.reduce((n, r) => n + r.length, 0) === 8 &&
  catKb.map(r => r.length).join(',') === '3,3,2' &&
  PREFIXES.every((p, i) => {
    const b = catKb[Math.floor(i / 3)][i % 3]
    return b.data === p && b.enter === false
  }) &&
  catKb[1][2].data === '测吉凶 ' && catKb[1][2].enter === false &&
  catKb[2][1].data === '帮助' &&
  PATHS.every(p => L2.md.indexOf(p) >= 0) &&
  L2.md.indexOf('周易数理') >= 0 && L2.md.indexOf('趋吉避凶') >= 0 &&
  L2.md.indexOf('不再只回一个固定示例号码') >= 0 &&
  JSON.stringify(catKb).indexOf('13778888777') < 0)

ok('A8 静态层避让 + enter:false 全链路支持：commandDefs 无「吉凶」静态命令，四处有硬约束',
  !/n\s*:\s*["'](吉凶|测吉凶|号码吉凶)["']/.test(CODE.commandDefs) &&
  MENU.KNOWN_CMD_SLOTS.indexOf('号码吉凶') >= 0 &&
  MENU.KNOWN_CMD_SLOTS.indexOf('测吉凶') < 0 &&
  CODE.reply.indexOf('enter: b.enter !== false') >= 0 &&
  CODE.keyboard.indexOf('b.enter !== false') >= 0 &&
  CODE.interaction.indexOf('hit.enter === false') >= 0 &&
  CODE.interaction.indexOf('已为你填好指令前缀') >= 0 &&
  CODE.bridge.indexOf('MAX_REPLY_CHARS') >= 0)

ok('A9 根 README / 插件 README / 方案第 21 章 / 凭据四处同步，十五者口径未丢',
  SRC.rootReadme.indexOf('号码吉凶同为两级菜单') >= 0 &&
  SRC.rootReadme.indexOf('修好两处真实结构缺陷') >= 0 &&
  // 演进：周公解梦、唐诗宋词二级菜单落地后，根 README 的计数由「现有四个」→「现有五个」→「现有六个」。
  SRC.rootReadme.indexOf('现有八个') >= 0 &&
  SRC.rootReadme.indexOf('number-fortune-showapi') >= 0 &&
  SRC.rootReadme.indexOf('十五者') >= 0 && SRC.rootReadme.indexOf('共用同一份') >= 0 &&
  SRC.readme.indexOf('`contentList` 官方真实结构是对象数组') >= 0 &&
  SRC.readme.indexOf('[object Object]') >= 0 &&
  SRC.readme.indexOf('不构成任何决策、婚恋、投资或商业建议') >= 0 &&
  SRC.doc.indexOf('## 21. 号码吉凶五接入点升级') >= 0 &&
  SRC.doc.indexOf('verify-plugin-number-fortune-upgrade.js') >= 0 &&
  CODE.creds.indexOf('号码吉凶 1617 五接入点') >= 0 &&
  SRC.creds.indexOf('number-fortune-showapi（号码吉凶 1617-1 / 1617-2 / 1617-3 / 1617-4 / 1617-5）') >= 0 &&
  SRC.creds.indexOf('填一次即可十五用') >= 0)

ok('A10 旧号码吉凶守卫的逐字锚点全部保留（升级不破坏既有契约）',
  SRC.entry.indexOf('claim: isNumberFortuneIntent,') >= 0 &&
  SRC.entry.indexOf("const DISCLAIMER = '号码吉凶内容来源于网络公开数据") >= 0 &&
  SRC.entry.indexOf('disclaimer: DISCLAIMER') >= 0 &&
  SRC.entry.indexOf('data: { decline: !explicit, available: [] }') >= 0 &&
  SRC.entry.indexOf('if (Number(env.showapi_res_code) !== 0) {') >= 0 &&
  SRC.entry.indexOf("Number(body.ret_code || '0') !== 0") >= 0 &&
  SRC.entry.indexOf("case 'mobile': return { mobile: val.value }") >= 0 &&
  SRC.entry.indexOf("case 'carNo': return { carNo: val.value }") >= 0 &&
  SRC.entry.indexOf("case 'qq': return { qq: val.value }") >= 0 &&
  SRC.entry.indexOf("case 'company': return { companyName: val.value }") >= 0 &&
  SRC.entry.indexOf("case 'name': return { surname: val.surname || '', name: val.name || '' }") >= 0 &&
  SRC.entry.indexOf("return declineErr('NF_NO_TARGET'") >= 0 &&
  SRC.entry.indexOf("return declineErr('HTTP_NOT_AVAILABLE'") >= 0 &&
  SRC.entry.indexOf("return declineErr('SHOWAPI_RES_CODE'") >= 0)

/* ═══════════ 主流程 ═══════════ */
let server
;(async () => {
  /* ── B. 本机真实 HTTP 往返 ── */
  section('B. pluginHttp 本机真实 HTTP 往返（五个接入点都真发）')
  const seen = []
  const port = await new Promise(resolve => {
    server = http.createServer((req, res) => {
      let body = ''
      req.on('data', c => { body += c })
      req.on('end', () => {
        seen.push({ url: req.url, method: req.method, body })
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify(envelope(MOBILE_BODY)))
      })
    })
    server.listen(0, '127.0.0.1', () => resolve(server.address().port))
  })
  const baseHttp = (p, form) => ({
    host: '127.0.0.1', allowHosts: ['127.0.0.1'], allowPaths: PATHS.slice(),
    path: p, method: 'POST', appKey: KEY, timeoutMs: 2500, maxBytes: 65536,
    scheme: 'http', port, form: form || {}
  })

  const formCases = [
    ['/1617-1', { mobile: '13778888777' }, /mobile=13778888777/],
    ['/1617-2', { carNo: '沪A12345' }, /carNo=/],
    ['/1617-3', { qq: '123456' }, /qq=123456/],
    ['/1617-4', { companyName: '腾讯科技' }, /companyName=/],
    ['/1617-5', { surname: '张', name: '三' }, /surname=.*name=/]
  ]
  for (let i = 0; i < formCases.length; i++) {
    const [p, form, rx] = formCases[i]
    const b = await HTTP.requestJson(baseHttp(p, form))
    const r = seen[seen.length - 1]
    ok('B' + (i + 1) + ' ' + p + ' 真往返：appKey 进 query，' + FORMS[i] + ' 真进表单',
      b.ok && r.method === 'POST' && r.url.indexOf(p) >= 0 && /appKey=/.test(r.url) &&
      rx.test(r.body) && seen.length === i + 1, { url: r.url, body: decodeURIComponent(r.body).slice(0, 120) })
  }
  const before6 = seen.length
  const b6 = await HTTP.requestJson(baseHttp('/1617-99', {}))
  ok('B6 未声明路径 /1617-99 被拒，服务端零新增请求',
    !b6.ok && b6.error.code === 'HTTP_PATH_FORBIDDEN' && seen.length === before6)
  ok('B7 明文 AppKey 只出现在真请求的 query，失败响应不带密钥',
    /appKey=SECRET_APPKEY_XYZ_1234/.test(seen[0].url) &&
    JSON.stringify(b6).indexOf(KEY) < 0)

  /* ── C. 凭据：十五者共用同一份 AppKey ── */
  section('C. pluginCredentials 双键隔离 / 掩码 / 留空 / clear / 五接入点标注')
  ok('C1 仍然只有一个凭据字段，hint 写明 1617 五接入点与二级菜单，十五者口径保留',
    CREDS.CREDENTIALS.length === 1 && CREDS.CREDENTIALS[0].key === 'showapiAppKey' &&
    CREDS.CREDENTIALS[0].hint.indexOf('号码吉凶 1617 五接入点') >= 0 &&
    CREDS.CREDENTIALS[0].hint.indexOf('1617-5 姓名打分') >= 0 &&
    CREDS.CREDENTIALS[0].hint.indexOf('二级菜单') >= 0 &&
    CREDS.CREDENTIALS[0].consumer.indexOf('number-fortune-showapi（号码吉凶') >= 0 &&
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
  section('D. number-fortune-showapi 入口真跑（五接入点 / 三处缺陷 / 错误码 / claim / 类型）')
  for (let i = 0; i < INPUTS.length; i++) {
    const c = ctxOf(fortuneResponder)
    const r = await ENTRY.run(INPUTS[i], c)
    const form = c.calls[0] && c.calls[0].form
    ok('D' + (i + 1) + ' ' + TYPES[i] + ' → ' + PATHS[i] + ' 真带 ' + FORMS[i] + '，声明与图源口径都在',
      r.ok && r.data.schema === 'number-fortune/v1' && r.data.type === TYPES[i] &&
      r.data.apiPath === PATHS[i] && c.calls.length === 1 && c.calls[0].path === PATHS[i] &&
      c.calls[0].credential === 'showapiAppKey' &&
      !!form && String(form[FORMS[i]]).length > 0 &&
      (TYPES[i] !== 'name' || (form.surname === '张' && form.name === '三')) &&
      r.data.disclaimer.indexOf('仅供娱乐参考') >= 0 &&
      r.data.replyText.indexOf('不构成任何决策') >= 0 &&
      r.data.replyText.length <= 1800,
      { path: c.calls[0] && c.calls[0].path, form })
  }

  const dCar = await ENTRY.run('测吉凶 车牌 闽C12345', ctxOf(fortuneResponder))
  ok('D6 缺陷①：车牌「您测试的车牌号 / 命理 / 性格暗示」上游真实行不再丢失，逐条原样展示',
    dCar.ok && dCar.data.extraLines.length === 3 &&
    dCar.data.extraLines.some(l => l.indexOf('您测试的车牌号') >= 0) &&
    dCar.data.extraLines.some(l => l.indexOf('命理') >= 0) &&
    dCar.data.extraLines.some(l => l.indexOf('可能给车主带来的性格暗示') >= 0) &&
    dCar.data.replyText.indexOf('命理：谦恭做事') >= 0 &&
    dCar.data.replyText.indexOf('可能给车主带来的性格暗示及运势诱导') >= 0)

  const dCom = await ENTRY.run('测吉凶 公司 腾讯科技', ctxOf(fortuneResponder))
  ok('D7 缺陷①：公司名「易理 / 『数理』」不再空白，title 与易理都如实展示',
    dCom.ok && dCom.data.replyText.indexOf('易理：如走夜路') >= 0 &&
    dCom.data.replyText.indexOf('『数理』') < 0 &&
    dCom.data.shuli.indexOf('云头望月') >= 0 &&
    dCom.data.replyText.indexOf('您测试的公司名：昆明秀派科技有限公司') >= 0 &&
    dCom.data.extraLines.length === 1)

  const dName = await ENTRY.run('测吉凶 姓名 张三', ctxOf(fortuneResponder))
  ok('D8 缺陷②：姓名打分按官方对象数组分组结构化，无 [object Object]，8 组如实标注省略 2 组',
    dName.ok && dName.data.sections.length === 8 && dName.data.groupCount === 8 &&
    dName.data.omittedGroups === 2 &&
    dName.data.sections[0].title.indexOf('姓名测试打分结果如下') >= 0 &&
    dName.data.replyText.indexOf('[object Object]') < 0 &&
    dName.data.replyText.indexOf('上游共 8 组结果，此处展示前 6 组') >= 0 &&
    dName.data.replyText.indexOf('姓名五格测试') >= 0 &&
    dName.data.replyText.length <= 1800)

  const dLegacy = await ENTRY.run('姓名 张三 打分', ctxOf(okResponder(envelope({
    ret_code: '0', remark: '查询成功！', contentList: '姓名打分：95 分\n签语：大吉之命'
  }))))
  ok('D9 兼容旧字符串 contentList 兜底（旧守卫桩仍绿），且 remark 空不再追加空括号',
    dLegacy.ok && dLegacy.data.content.indexOf('95') >= 0 &&
    dLegacy.data.sections.length === 0 &&
    dLegacy.data.replyText.indexOf('姓名打分：95 分') >= 0 &&
    dLegacy.data.replyText.indexOf('（）') < 0)

  const dLongCtx = ctxOf(okResponder(envelope(LONG_BODY)))
  const dLong = await ENTRY.run('测吉凶 姓名 张三', dLongCtx)
  ok('D10 超长上游内容真按 1800 上限截取并如实标注，结构化 sections 仍保留完整原文',
    dLong.ok && dLong.data.truncated === true && dLong.data.replyText.length <= 1800 &&
    dLong.data.replyText.indexOf('已按 QQ 单条消息上限截取') >= 0 &&
    dLong.data.replyText.indexOf('完整内容可在插件中心') >= 0 &&
    dLong.data.sections[0].lines[0].length > 1000)

  const dErrs = [
    await ENTRY.run('测吉凶 手机 13778888777', ctxOf(okResponder(envelope(MOBILE_BODY, -1004, 'appKey err')))),
    await ENTRY.run('测吉凶 手机 13778888777', ctxOf(okResponder(envelope({ ret_code: '1', remark: '未查询到结果', msg: '未找到' })))),
    await ENTRY.run('测吉凶 手机 13778888777', { log: () => {} }),
    await ENTRY.run('测吉凶 手机 13778888777', ctxOf(missingCredResp())),
    await ENTRY.run('测吉凶', ctxOf(fortuneResponder)),
    await ENTRY.run('', ctxOf(fortuneResponder))
  ]
  ok('D11 系统 / 业务错误 / 缺 HTTP / 缺凭据 / 无对象 / 空输入逐字回，decline 与显式意图一致',
    !dErrs[0].ok && dErrs[0].error.code === 'SHOWAPI_RES_CODE' && /appKey err/.test(dErrs[0].error.message) && dErrs[0].data.decline === false &&
    !dErrs[1].ok && dErrs[1].error.code === 'NF_FAIL' && /未查询到结果|未找到/.test(dErrs[1].error.message) &&
    !dErrs[2].ok && dErrs[2].error.code === 'HTTP_NOT_AVAILABLE' &&
    !dErrs[3].ok && dErrs[3].error.code === 'SHOWAPI_CREDENTIAL_MISSING' &&
    !dErrs[4].ok && dErrs[4].error.code === 'NF_NO_TARGET' &&
    !dErrs[5].ok && dErrs[5].error.code === 'NF_INPUT_EMPTY')

  ok('D12 claim 认领二级菜单全部前缀指令，闲聊 / 其它在线插件诉求一律不认领',
    INPUTS.concat(['号码吉凶', '测吉凶 13778888777', '周易数理', '趋吉避凶'])
      .every(t => ENTRY.claim(t) === true) &&
    ['你好', '帮我写代码', '今天吃什么', '红烧肉', '', '新闻 科技', '菜谱 面条', '养生知识', '梦见蛇', '高血压', '静夜思', '黄历']
      .every(t => ENTRY.claim(t) === false))

  ok('D13 类型识别与取值：五类前缀精准分派，不靠猜，值与类型逐字对应',
    TYPES.every((ty, i) => ENTRY.detectType(INPUTS[i]) === ty) &&
    ENTRY.extractValue(INPUTS[0], 'mobile').value === VALS[0] &&
    ENTRY.extractValue(INPUTS[1], 'carNo').value === VALS[1] &&
    ENTRY.extractValue(INPUTS[2], 'qq').value === VALS[2] &&
    ENTRY.extractValue(INPUTS[3], 'company').value === VALS[3] &&
    ENTRY.extractValue(INPUTS[4], 'name').surname === '张' &&
    ENTRY.extractValue(INPUTS[4], 'name').name === '三')

  /* ── E. 二级菜单真链路 + QQ 桥接 ── */
  section('E. 二级菜单真链路（replyCatalog / keyboard / interactionEngine / pluginMessage）')
  const eDb0 = fakeDb()
  const e1 = await REPLY.resolve('号码吉凶', eDb0, { botAppId: 'APPID' })
  ok('E1 一级按钮「号码吉凶」真解析成 menu_category 二级菜单，不是固定一条测算回复',
    !!e1 && e1._source === 'menu_category' && e1.matched === '号码吉凶' &&
    e1.content.indexOf('周易数理') >= 0 &&
    Array.isArray(e1.keyboard) && e1.keyboard.length === 3)

  const e2 = await Promise.all(INPUTS.concat(['测吉凶 13778888777']).map(t => REPLY.resolve(t, eDb0, { botAppId: 'APPID' })))
  ok('E2 6 条带参数测算指令不被静态层截胡，全部返回 null 落到插件链',
    e2.every(r => r === null), e2.map(r => r && (r._source + ':' + r.matched)))

  const official = REPLY.toOfficialKeyboard(catKb)
  ok('E3 简写键盘转 QQ 官方键盘：3 行 7 钮，6 个前缀按钮 enter=false，返回按钮 enter=true',
    official.content.rows.length === 3 &&
    // 2026-11-11：各二级菜单末行新增「📖 使用说明」入口，按钮总数 +1
    official.content.rows.reduce((n, r) => n + r.buttons.length, 0) === 8 &&
    official.content.rows[0].buttons.every(b => b.action.enter === false) &&
    official.content.rows[1].buttons.every(b => b.action.enter === false) &&
    official.content.rows[0].buttons[0].action.data === '测吉凶 手机 ' &&
    official.content.rows[2].buttons[0].action.enter === true &&
    official.content.rows[2].buttons[0].action.data === '帮助')

  const hitFalse = KB.buttonDataOf({ button_data: '测吉凶 手机 ', enter: false, button_id: 'kb_1_1' })
  ok('E4 buttonDataOf 真解析 enter:false，前缀逐字保留',
    hitFalse && hitFalse.data === '测吉凶 手机 ' && hitFalse.enter === false)

  const iDb = fakeDb()
  const i1 = await INTERACTION.handleInteraction({
    db: iDb, cred: { botAppId: 'APPID' },
    event: { button_data: '测吉凶 手机 ', enter: false, button_id: 'kb_1_1' },
    ctx: { ownerUserId: 'u_test' }
  })
  const iLog = (iDb._store.interaction_logs || [])[0]
  ok('E5 点「手机号」只给前缀提示、不执行命令、不带键盘，点击真落库标 enter_false',
    i1.handled === true && i1.msgType === 0 && i1.keyboard === null &&
    i1.content.indexOf('已为你填好指令前缀，请补上参数后发送：测吉凶 手机 ') >= 0 &&
    !!iLog && iLog.replySource === 'enter_false' && iLog.botAppId === 'APPID')

  const eCtx = { botAppId: 'APPID', ownerUserId: 'u_test', isC2C: true, openid: 'OPENID' }
  for (let i = 0; i < INPUTS.length; i++) {
    const stub = stubHttp(fortuneResponder)
    const r = await BRIDGE.resolve(bridgeDb(), INPUTS[i], eCtx, bridgeOpts(stub))
    ok('E' + (6 + i) + ' QQ 里 ' + TYPES[i] + ' → ' + PATHS[i] + ' 真接管，表单收到真实 ' + FORMS[i],
      r.claimed === true && r.source === 'plugin:number-fortune-showapi' &&
      stub.calls.length === 1 && stub.calls[0].path === PATHS[i] &&
      stub.calls[0].appKey === KEY &&
      String(stub.calls[0].form[FORMS[i]]).length > 0 &&
      r.content.indexOf('仅供娱乐参考') >= 0 && r.content.length <= 1830,
      { source: r.source, path: stub.calls[0] && stub.calls[0].path, form: stub.calls[0] && stub.calls[0].form })
  }

  const e11stub = stubHttp(fortuneResponder)
  const e11 = await BRIDGE.resolve(bridgeDb(), '测吉凶 手机 13778888777', eCtx,
    { http: e11stub, credentialFor: async () => '' })
  ok('E11 缺 AppKey：零外部请求，显式指令如实回凭据缺失原因（不静默、不编造）',
    e11stub.calls.length === 0 && e11.claimed === true &&
    e11.content.indexOf('尚未配置在线数据源凭据') >= 0,
    { calls: e11stub.calls.length, content: (e11.content || '').slice(0, 120) })

  const e12stub = stubHttp(fortuneResponder)
  const e12db = bridgeDb()
  seedState(e12db, { 'number-fortune-showapi': true })
  const e12 = await BRIDGE.resolve(e12db, '测吉凶 手机 13778888777', eCtx, bridgeOpts(e12stub))
  ok('E12 停用 number-fortune-showapi 后二级菜单指令不再接管，零外部请求',
    e12.claimed === false && e12stub.calls.length === 0)

  const e13stub = stubHttp(fortuneResponder)
  const e13 = await BRIDGE.resolve(bridgeDb(), '你好', eCtx, bridgeOpts(e13stub))
  ok('E13 闲聊「你好」→ 不认领、零外部请求（不劫持聊天）',
    e13.claimed === false && e13stub.calls.length === 0)

  /* ── G. 变异翻红 ── */
  section('G. 变异翻红（逐字替换源码后真跑到坏行为）')
  // M1 一级按钮回到固定示例
  {
    const v = loadModule(replaceOnce(SRC.menu,
      "{ label: '🔢 号码吉凶', data: '号码吉凶' }",
      "{ label: '🔢 号码吉凶', data: '测吉凶 13778888777' }", 'M1 固定示例'),
      path.join(ROOT, P.menu), {})
    ok('M1 一级按钮改回发固定示例号码 → 主菜单键盘真出现它（翻红）',
      JSON.stringify(v.mainMenuKeyboard()).indexOf('测吉凶 13778888777') >= 0); m++
  }
  // M2 二级菜单丢掉 enter:false
  {
    const v = loadModule(replaceOnce(SRC.menu,
      "data: '测吉凶 手机 ', enter: false", "data: '测吉凶 手机 ', enter: true", 'M2 丢掉 enter:false'),
      path.join(ROOT, P.menu), {})
    const k = v.MENU_CATEGORIES.find(c => c.cmd === '号码吉凶').keyboard
    const o = REPLY.toOfficialKeyboard(k)
    ok('M2 输入手机号按钮变成自动发送 → QQ 官方键盘 enter 真变 true（翻红）',
      o.content.rows[0].buttons[0].action.enter === true); m++
  }
  // M3 expList 未识别行被丢弃（回到 v1.0.0 缺陷）
  {
    const v = loadModule(replaceOnce(SRC.entry,
      '    else out.extraLines.push(line.trim())', '    else {}', 'M3 丢弃未识别行'),
      path.join(ROOT, P.entry), {})
    const r = await v.run('测吉凶 车牌 闽C12345', ctxOf(fortuneResponder))
    ok('M3 丢弃 expList 未识别行 → 车牌「命理」等上游内容再次消失（翻红）',
      r.ok && r.data.extraLines.length === 0 && r.data.replyText.indexOf('命理：谦恭做事') < 0); m++
  }
  // M4 contentList 对象数组按字符串 join（回到 v1.0.0 缺陷）
  {
    const v = loadModule(replaceOnce(SRC.entry,
      '    const p = parseContentList(body.contentList)',
      "    const p = { sections: [], text: Array.isArray(body.contentList) ? body.contentList.join('\\n') : String(body.contentList), groupCount: 0 }",
      'M4 contentList join'), path.join(ROOT, P.entry), {})
    const r = await v.run('测吉凶 姓名 张三', ctxOf(fortuneResponder))
    ok('M4 contentList 直接 join → 姓名打分又出现 [object Object]（翻红）',
      r.ok && r.data.replyText.indexOf('[object Object]') >= 0 && r.data.sections.length === 0); m++
  }
  // M5 1800 截取被删
  {
    const v = loadModule(replaceOnce(SRC.entry,
      '  if (text.length <= MAX_REPLY_CHARS) return { text, truncated: false }',
      '  return { text, truncated: false }', 'M5 删 1800 截取'), path.join(ROOT, P.entry), {})
    const r = await v.run('测吉凶 姓名 张三', ctxOf(okResponder(envelope(LONG_BODY))))
    ok('M5 删掉 1800 截取 → 超长回复既不截断也不标注（翻红）',
      r.ok && r.data.truncated === false && r.data.replyText.length > 1800 &&
      r.data.replyText.indexOf('已按 QQ 单条消息上限截取') < 0); m++
  }
  // M6 分组省略如实标注被删
  {
    const v = loadModule(replaceOnce(SRC.entry,
      '    if (omittedGroups > 0) {', '    if (false) {', 'M6 删分组省略标注'),
      path.join(ROOT, P.entry), {})
    const r = await v.run('测吉凶 姓名 张三', ctxOf(fortuneResponder))
    ok('M6 删掉分组省略标注 → 8 组只展示 6 组却不再说明（翻红）',
      r.ok && r.data.omittedGroups === 2 && r.data.replyText.indexOf('此处展示前') < 0); m++
  }
  // M7 claim 全认领
  {
    const v = loadModule(replaceOnce(SRC.entry,
      '  claim: isNumberFortuneIntent,', '  claim: () => true,', 'M7 claim 全认领'),
      path.join(ROOT, P.entry), {})
    ok('M7 claim 改为全认领 → 「你好」被认领（翻红）',
      v.claim('你好') === true && v.claim('今天天气') === true); m++
  }
  // M8 娱乐声明被删
  {
    const v = loadModule(replaceOnce(SRC.entry,
      "const DISCLAIMER = '号码吉凶内容来源于网络公开数据，基于周易数理的数字测算属民俗娱乐说法，仅供娱乐参考，请理性看待，不构成任何决策、婚恋、投资或商业建议。'",
      "const DISCLAIMER = ''", 'M8 删娱乐声明'), path.join(ROOT, P.entry), {})
    const r = await v.run('测吉凶 手机 13778888777', ctxOf(fortuneResponder))
    ok('M8 删娱乐声明 → 回复不再含「不构成任何决策…」（翻红）',
      r.ok && r.data.replyText.indexOf('不构成任何决策、婚恋、投资或商业建议') < 0); m++
  }
  // M9 未识别对象编造
  {
    const v = loadModule(replaceOnce(SRC.entry,
      "      return declineErr('NF_NO_TARGET', '没认出要测算的对象，请明确说出手机号 / 车牌号 / QQ号 / 公司名 或 姓名，例如「测吉凶 13778888777」', explicit)",
      "      return { ok: true, data: { schema: SCHEMA, type: 'mobile', query: '测吉凶', replyText: '这是伪造的吉凶数据', sources: [], disclaimer: DISCLAIMER } }",
      'M9 未识别对象编造'), path.join(ROOT, P.entry), {})
    const r = await v.run('测吉凶', ctxOf(fortuneResponder))
    ok('M9 未识别对象被包装成成功并编造结果（翻红）',
      r.ok === true && r.data.replyText.indexOf('伪造') >= 0); m++
  }
  // M10 忽略 -1004
  {
    const v = loadModule(replaceOnce(SRC.entry,
      '    if (Number(env.showapi_res_code) !== 0) {',
      '    if (false && Number(env.showapi_res_code) !== 0) {', 'M10 忽略 -1004'),
      path.join(ROOT, P.entry), {})
    const r = await v.run('测吉凶 手机 13778888777', ctxOf(okResponder(envelope(MOBILE_BODY, -1004, 'appKey err'))))
    ok('M10 忽略 -1004 → 无效 AppKey 被当成成功（翻红）', r.ok === true); m++
  }

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 / 变异 ' + m + ' 组 ===')
  if (bad.length) console.log('失败项：\n - ' + bad.join('\n - '))
  if (server) server.close()
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error('守卫运行异常：', e); if (server) server.close(); process.exit(2) })
