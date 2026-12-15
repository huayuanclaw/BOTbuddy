#!/usr/bin/env node
'use strict'
// 守卫：黄历查询 ShowAPI 856 三接入点 + 二级菜单升级（任务 #363 验收脚本）。
//
// 铁律：真跑 > 正则；async 必 await；剔注释用 TS 扫描器且区间去重；
//       变异锚点逐字唯一且必须真跑到坏行为才翻红；缺凭据不联网、不编造；
//       ymd 必须按官方 in:query 真进 URL；三接入点必须真分派且一日全览真串发三条路径；
//       未识别上游字段必须原样保留；1800 截取不得切掉民俗免责声明（含桥接层 label 预留）。
//
// 分层：
//   A 源码契约（官方字段 / 15 钮 + 二级菜单 / 四处缺陷 / 文档凭据同步 / 旧守卫锚点）
//   B 本机真实 HTTP server 对 856-2/3/4 三路径真往返 + 生产 makeRequestJson 受控通道
//   C pluginCredentials 双键隔离 / 掩码 / 留空 / clear / 十五者共用同一份 AppKey
//   D lunar-showapi 入口真跑（四模式 / 任意日期 / 三路径顺序 / 未识别字段 / 截取 / 错误码 / claim）
//   E 二级菜单真链路（replyCatalog / keyboard / interactionEngine / pluginMessage 真 scanPlugins）
//   G 10 组变异：逐字替换源码，真跑到坏行为才翻红
//
// 跑法：cd E:/Desktop/BOTbuddy && node scripts/verify-plugin-lunar-upgrade.js
const fs = require('fs')
const path = require('path')
const http = require('http')
const ROOT = path.resolve(__dirname, '..')
const ts = require(path.join(ROOT, 'desktop', 'node_modules', 'typescript'))

const P = {
  entry: 'server/plugins/lunar-showapi/index.js',
  manifest: 'server/plugins/lunar-showapi/manifest.json',
  notes: 'server/plugins/lunar-showapi/data/notes.json',
  readme: 'server/plugins/lunar-showapi/README.md',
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
  oldGuard: 'scripts/verify-plugin-lunar-showapi.js'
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
  entry: clean(SRC.entry, 'lunarShowapi.js'),
  menu: clean(SRC.menu, 'menuCatalog.js'),
  reply: clean(SRC.reply, 'replyCatalog.js'),
  creds: clean(SRC.creds, 'pluginCredentials.js')
}

let pass = 0, fail = 0, m = 0
const bad = []
function ok(name, cond, detail) {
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
const RUNTIME = require(path.join(ROOT, P.runtime))
const CREDS = require(path.join(ROOT, P.creds))
const BRIDGE = require(path.join(ROOT, P.bridge))
const INTERACTION = require(path.join(ROOT, P.interaction))
const MF = JSON.parse(SRC.manifest)

const KEY = 'SECRET_APPKEY_XYZ_1234'
const PATHS = ['/856-2', '/856-3', '/856-4']
const P_LUNAR = PATHS[0], P_JISHI = PATHS[1], P_SHENSHA = PATHS[2]
const PREFIXES = ['查黄历 ', '查吉时 ', '吉神凶煞 ']
const L2 = MENU.MENU_CATEGORIES.find(c => c.cmd === '黄历查询')
const catKb = L2 ? L2.keyboard : []

// 官方 856 三个接入点返回结构（字段逐字取自 market/856.yaml）。
const LUNAR_BODY = {
  ret_code: '0', remark: '查询成功!',
  gongli: '2026年2月11日 星期三', nongli: '丙午(马)年腊月廿四',
  shengxiao: '马', xingzuo: '水瓶座', ganzhi: '丙午年 庚寅月 丙辰日', nayin: '沙中金',
  zhishen: '司命(吉)', zhiri: '青龙(黄道日)', chongsha: '冲狗(庚戌)煞南',
  yi: '祭祀.祈福.出行.嫁娶', ji: '动土.破土.安葬',
  jsyq: '官日.吉期.玉宇', xsyj: '大时.大败.咸池',
  pzbj: '丙不修灶必见灾殃', tszf: '厨灶栖外正东', wxcy: '大吉(宜穿红色)',
  jieri: '-', jieqi24: '-', qixiang: '晴 8~15℃',
  rulueli: '2461080.5', dizhi: '辰',
  extraLunarFromUpstream: '上游未预期历法字段'
}
// 官方只展开 zi 的六字段；其余时辰按上游对象自身键原样展示，hai 带一个未知键。
const HOURS_BODY = {
  ret_code: '0',
  zi: { jixiong: '吉', jishen: '天德', shijian: '23-01', xiongshen: '无', shichong: '冲马', shizhu: '甲子' },
  chou: { jixiong: '凶', jishen: '-', shijian: '01-03' },
  hai: { jixiong: '吉', extraUnknown: '上游额外时辰字段' }
}
for (const k of ['yin', 'mao', 'chen', 'si', 'wu', 'wei', 'shen', 'you', 'xu']) {
  HOURS_BODY[k] = { jixiong: '平', shijian: '--' }
}
const SHENSHA_BODY = {
  ret_code: '0', yuezhi: '寅', caishen: '正东', tjjs: '子时',
  taisuiwei: '东北', yueqisha: '甲', extraFromUpstream: '上游未预期字段A'
}
const LONG_SHENSHA = Object.assign({}, SHENSHA_BODY, { extraHuge: '上游超长字段'.repeat(500) })
const INVALID_DATE_BODY = { ret_code: '1', msg: '日期格式不正确或超出可查范围', remark: 'fail' }

function envelope(body, code, err) {
  return {
    showapi_res_code: code === undefined ? 0 : code,
    showapi_res_error: err === undefined ? '' : err,
    showapi_res_id: 'lunar_stub_res_id', showapi_res_body: body
  }
}
function pathResponder(spec, overrides) {
  const o = overrides || {}
  let body
  if (spec.path === P_LUNAR) body = o[P_LUNAR] || LUNAR_BODY
  else if (spec.path === P_JISHI) body = o[P_JISHI] || HOURS_BODY
  else body = o[P_SHENSHA] || SHENSHA_BODY
  return { ok: true, data: envelope(body), statusCode: 200, bytes: 120, ms: 10 }
}
const okResponder = o => spec => pathResponder(spec, o)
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
  SRC.entry.indexOf('2026-11-10 升级（三接入点 + 二级菜单') >= 0 &&
  CODE.entry.indexOf('2026-11-10 升级（三接入点 + 二级菜单') < 0 &&
  CODE.entry.indexOf("const PATH_JISHI = '/856-3'") >= 0 &&
  CODE.entry.indexOf('function clipReply(text)') >= 0)

ok('A1 官方逐字契约：三接入点 / 产品说明 / ymd in:query / 12 时辰键 / 31 吉神凶煞字段',
  CODE.entry.indexOf("const PATH = '/856-2'") >= 0 &&
  CODE.entry.indexOf("const PATH_JISHI = '/856-3'") >= 0 &&
  CODE.entry.indexOf("const PATH_SHENSHA = '/856-4'") >= 0 &&
  SRC.manifest.indexOf('提供黄历信息，辅助您规划日常生活和重要事宜，例如选择吉日、避免冲煞') >= 0 &&
  SRC.notes.indexOf('1901年1月1日') >= 0 && SRC.notes.indexOf('AppKeyAuth') >= 0 &&
  SRC.notes.indexOf('in: query') >= 0 && SRC.notes.indexOf('properties:{}') >= 0 &&
  CODE.entry.indexOf("['zi', '子时']") >= 0 && CODE.entry.indexOf("['hai', '亥时']") >= 0 &&
  CODE.entry.indexOf("['yuezhi', '月支']") >= 0 && CODE.entry.indexOf("['taisuiwei', '太岁位']") >= 0 &&
  SRC.manifest.indexOf('"allowPaths": ["/856-2", "/856-3", "/856-4"]') >= 0)

ok('A2 一级菜单仍是 15 钮 / 5×3，黄历按钮进二级菜单且主键盘不再发固定查询「黄历」',
  MENU.MAIN_MENU_L1.length === 15 && MENU.mainMenuKeyboard().length === 5 &&
  MENU.mainMenuKeyboard().every(r => r.length === 3) &&
  MENU.mainMenuKeyboard()[4][1].data === '黄历查询' &&
  MENU.MAIN_MENU_L1.find(x => x.cmd === '黄历查询').data === '黄历查询' &&
  MENU.MAIN_MENU_L1.find(x => x.cmd === '黄历查询').desc.indexOf('二级菜单') >= 0 &&
  MENU.mainMenuKeyboard().every(r => r.every(b => b.data !== '黄历')) &&
  MENU.MENU_CATEGORIES.length >= 16 && MENU.MENU_CATEGORIES.some(c => c && c.cmd === '黄历查询'))

ok('A3 黄历二级菜单 3 行 9 钮（3+3+2），3 个 enter:false 前缀 + 固定入口 + 返回',
  !!L2 && catKb.length === 3 && catKb.map(r => r.length).join(',') === '3,3,3' &&
  catKb[0][0].data === PREFIXES[0] && catKb[0][0].enter === false &&
  catKb[0][1].data === PREFIXES[1] && catKb[0][1].enter === false &&
  catKb[0][2].data === PREFIXES[2] && catKb[0][2].enter === false &&
  catKb[1][0].data === '查黄历' && catKb[1][1].data === '一日全览' &&
  catKb[1][2].data === '查黄历 明天' && catKb[2][0].data === '黄道吉日' &&
  catKb[2][2].data === '帮助' &&
  L2.md.indexOf('不再直接发一个固定查询「黄历」') >= 0 &&
  L2.md.indexOf('提供黄历信息，辅助您规划日常生活和重要事宜') >= 0 &&
  L2.md.indexOf('`ymd` 均 `required: true` 且 `in: query`') >= 0)

ok('A4 四处真实缺陷的修复代码都在（三接入点 / ymd 走 query / 未识别字段 / 截取保免责）',
  CODE.entry.indexOf('function parseExplicit(input, raw)') >= 0 &&
  CODE.entry.indexOf('if (parseExplicit(input, t)) return true') >= 0 &&
  CODE.entry.indexOf('function pathsOf(mode)') >= 0 &&
  CODE.entry.indexOf('const LUNAR_KNOWN_KEYS = [') >= 0 &&
  CODE.entry.indexOf('function lunarExtraLines(body)') >= 0 &&
  CODE.entry.indexOf('result.lunarExtraLines = extra') >= 0 &&
  CODE.entry.indexOf('return { fields, lines, missing, extraLines }') >= 0 &&
  CODE.entry.indexOf('result.shenshaExtraLines = s.extraLines') >= 0 &&
  CODE.entry.indexOf('result.hourExtraKeys = j.extraKeys') >= 0 &&
  CODE.entry.indexOf('query: { ymd }, form: {}') >= 0 &&
  CODE.entry.indexOf('form: { ymd }') < 0 &&
  CODE.entry.indexOf('const FORMAT_LABEL_RESERVE = 64') >= 0 &&
  CODE.entry.indexOf("const tail = lines.slice(-3).join('\\n')") >= 0 &&
  CODE.entry.indexOf('const clipped = clipReply(out.data.replyText)') >= 0 &&
  CODE.entry.indexOf("if (lines.length) lines.push('')") >= 0 &&
  SRC.notes.indexOf('口径更正') >= 0 && SRC.readme.indexOf('口径更正') >= 0)

ok('A5 长前缀排在短前缀之前，四种模式分派正确（真跑 parseExplicit / pathsOf）',
  CODE.entry.indexOf('^(一日全览|黄历全览|吉神凶煞|查吉神|查吉时|查黄历|吉时|吉神|黄历)') >= 0 &&
  ENTRY.parseExplicit(null, '一日全览').mode === 'all' &&
  ENTRY.parseExplicit(null, '黄历全览 2026-02-11').mode === 'all' &&
  ENTRY.parseExplicit(null, '黄历全览 2026-02-11').ymd === '20260211' &&
  ENTRY.parseExplicit(null, '查黄历 2026-02-11').mode === 'lunar' &&
  ENTRY.parseExplicit(null, '查吉时 明天').mode === 'jishi' &&
  ENTRY.parseExplicit(null, '吉神凶煞 20260211').mode === 'shensha' &&
  ENTRY.parseExplicit(null, '查吉神 明天').mode === 'shensha' &&
  ENTRY.parseExplicit(null, '吉时 2026-02-11').mode === 'jishi' &&
  ENTRY.pathsOf('lunar').join(',') === P_LUNAR &&
  ENTRY.pathsOf('jishi').join(',') === P_JISHI &&
  ENTRY.pathsOf('shensha').join(',') === P_SHENSHA &&
  ENTRY.pathsOf('all').join(',') === PATHS.join(',') &&
  ENTRY.parseIntent(null, '黄道吉日').mode === 'lunar')

ok('A6 官方 ymd 走 query：插件 + 主程序 makeRequestJson 透传 + pluginHttp 拼 URL 三处对齐',
  CODE.entry.indexOf('query: { ymd }, form: {}') >= 0 &&
  SRC.runtime.indexOf('query: isPlainObject(s.query) ? s.query : {},') >= 0 &&
  SRC.http.indexOf('if (opt.appKey) query.appKey = String(opt.appKey)') >= 0 &&
  SRC.http.indexOf("const fullPath = pathName + (qs ? '?' + qs : '')") >= 0 &&
  SRC.manifest.indexOf('in: query') >= 0 &&
  SRC.notes.indexOf('v1.0.0 误把 ymd 放进 POST 表单') >= 0)

ok('A7 静态层无「黄历」命令，分类槽位只登记菜单名（不拦截带参文本）',
  (SRC.commandDefs.indexOf('n: "黄历"') < 0 && SRC.commandDefs.indexOf('n:"黄历"') < 0) &&
  CODE.menu.indexOf("'黄历查询', '查黄历', '查吉时', '吉神凶煞', '一日全览', '黄历全览'") >= 0 &&
  CODE.reply.indexOf('function _categoryCmd(raw)') >= 0)

ok('A8 文档同步：根 README / 插件 README / manifest / notes / 方案第 25 章 / 凭据四处',
  SRC.rootReadme.indexOf('黄历查询同为两级菜单') >= 0 &&
  SRC.rootReadme.indexOf('黄历前缀同样必须避开分类首词') >= 0 &&
  SRC.rootReadme.indexOf('黄历三接入点修好四处真实缺陷并如实更正口径') >= 0 &&
  SRC.rootReadme.indexOf('现有八个') >= 0 &&
  SRC.rootReadme.indexOf('黄历侧**同样有分类首词截胡、必须绕开**') >= 0 &&
  SRC.readme.indexOf('任意日期') >= 0 && SRC.readme.indexOf('口径更正') >= 0 &&
  SRC.readme.indexOf('同一份') >= 0 && SRC.readme.indexOf('绝不编造') >= 0 &&
  SRC.readme.indexOf('仅供传统民俗文化参考') >= 0 &&
  SRC.doc.indexOf('## 25. 黄历查询二级菜单升级') >= 0 &&
  SRC.doc.indexOf('verify-plugin-lunar-upgrade.js') >= 0 &&
  SRC.creds.indexOf('黄历 856 三接入点（856-2 黄历') >= 0 &&
  SRC.creds.indexOf('lunar-showapi 已升级为一级菜单下二级菜单') >= 0 &&
  SRC.creds.indexOf('填一次即可十五用') >= 0 && SRC.creds.indexOf('十五者注册后默认可调用') >= 0 &&
  MF.version === '1.1.0' && MF.capabilities.indexOf('three-endpoints') >= 0 &&
  MF.capabilities.indexOf('qq-l2-menu') >= 0 &&
  SRC.notes.indexOf('"qqL2Menu"') >= 0 &&
  MF.config.enterFalsePrefixes.join(',') === PREFIXES.join(','))

ok('A9 旧黄历守卫的逐字锚点全部保留（升级不破坏既有契约）',
  SRC.entry.indexOf('claim: isLunarIntent,') >= 0 &&
  SRC.entry.indexOf('function isLunarIntent(input) {') >= 0 &&
  SRC.entry.indexOf("const DISCLAIMER = '黄历内容来源于网络公开数据，仅供传统民俗文化参考，不构成任何择日、婚嫁、动土等决策建议；吉凶宜忌属民俗说法，请理性看待。'") >= 0 &&
  SRC.entry.indexOf("return declineErr('LUNAR_DATE_INVALID'") >= 0 &&
  SRC.entry.indexOf("return declineErr('SHOWAPI_RES_CODE'") >= 0 &&
  SRC.entry.indexOf("return declineErr('HTTP_NOT_AVAILABLE'") >= 0 &&
  SRC.entry.indexOf("return declineErr('LUNAR_INPUT_EMPTY'") >= 0 &&
  SRC.entry.indexOf('data: { decline: !explicit, available: [] }') >= 0 &&
  SRC.entry.indexOf('Number(env.showapi_res_code) !== 0') >= 0 &&
  SRC.entry.indexOf("Number(body.ret_code || '0') !== 0") >= 0 &&
  SRC.oldGuard.indexOf('MF.network.allowPaths.length === 3') >= 0 &&
  SRC.oldGuard.indexOf('query: { ymd }, form: {}') >= 0 &&
  MF.network.allowPaths.length === 3 &&
  MF.network.timeoutMs === 6500 && MF.network.maxBytes === 524288)

ok('A10 不编造铁律：空输入 / 超长 / 缺 HTTP / 上游错 / 非法日期 / 请求异常全部 declineErr 逐字回',
  CODE.entry.indexOf("return declineErr('LUNAR_INPUT_EMPTY'") >= 0 &&
  CODE.entry.indexOf("return declineErr('LUNAR_INPUT_TOO_LONG'") >= 0 &&
  CODE.entry.indexOf("return declineErr('HTTP_NOT_AVAILABLE'") >= 0 &&
  CODE.entry.indexOf("return declineErr('LUNAR_REQUEST_ERROR'") >= 0 &&
  CODE.entry.indexOf("return declineErr('LUNAR_DATA_INVALID'") >= 0 &&
  CODE.entry.indexOf("return declineErr('LUNAR_DATE_INVALID'") >= 0 &&
  CODE.entry.indexOf("return declineErr('SHOWAPI_RES_CODE'") >= 0 &&
  CODE.entry.indexOf("'上游未提供'") >= 0 &&
  CODE.entry.indexOf('const DISCLAIMER =') >= 0)

/* ═══════════ 主流程 ═══════════ */
let server
;(async () => {
  /* ── B. 本机真实 HTTP 往返 + 生产受控通道 ── */
  section('B. 本机真实 HTTP 往返（三接入点 / ymd + appKey 进 query / 空表单 / 路径白名单）')
  const seen = []
  const port = await new Promise(resolve => {
    server = http.createServer((req, res) => {
      let body = ''
      req.on('data', c => { body += c })
      req.on('end', () => {
        seen.push({ url: req.url, method: req.method, body })
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify(envelope(LUNAR_BODY)))
      })
    })
    server.listen(0, '127.0.0.1', () => resolve(server.address().port))
  })
  const baseHttp = (p, query, form) => ({
    host: '127.0.0.1', allowHosts: ['127.0.0.1'], allowPaths: PATHS.slice(),
    path: p, method: 'POST', appKey: KEY, timeoutMs: 2500, maxBytes: 65536,
    scheme: 'http', port, query: query || {}, form: form || {}
  })
  const b1 = await HTTP.requestJson(baseHttp(P_LUNAR, { ymd: '20260211' }))
  const r1 = seen[seen.length - 1]
  ok('B1 /856-2 真往返：ymd 与 appKey 都进 query，官方参数不再进 POST 表单',
    b1.ok && r1.method === 'POST' && r1.url.indexOf(P_LUNAR) >= 0 &&
    /ymd=20260211/.test(r1.url) && /appKey=/.test(r1.url) &&
    String(r1.body).length === 0 && seen.length === 1, { url: r1.url, body: r1.body })

  const b2 = await HTTP.requestJson(baseHttp(P_JISHI, { ymd: '20261111' }))
  const r2 = seen[seen.length - 1]
  ok('B2 /856-3 真往返：吉时接入点同样把 ymd 放 query、表单为空',
    b2.ok && r2.url.indexOf(P_JISHI) >= 0 && /ymd=20261111/.test(r2.url) &&
    String(r2.body).length === 0 && seen.length === 2, { url: r2.url })

  const b3 = await HTTP.requestJson(baseHttp(P_SHENSHA, { ymd: '20260211' }))
  const r3 = seen[seen.length - 1]
  ok('B3 /856-4 真往返：吉神凶煞接入点同样把 ymd 放 query、表单为空',
    b3.ok && r3.url.indexOf(P_SHENSHA) >= 0 && /ymd=20260211/.test(r3.url) &&
    String(r3.body).length === 0 && seen.length === 3, { url: r3.url })

  const before4 = seen.length
  const b4 = await HTTP.requestJson(baseHttp('/856-99', { ymd: '20260211' }))
  ok('B4 未声明路径 /856-99 被 pluginHttp 拒绝，服务端零新增请求',
    !b4.ok && b4.error.code === 'HTTP_PATH_FORBIDDEN' && seen.length === before4)
  ok('B5 明文 AppKey 只出现在真请求的 query，失败响应不带密钥',
    /appKey=SECRET_APPKEY_XYZ_1234/.test(seen[0].url) && JSON.stringify(b4).indexOf(KEY) < 0)

  // B6~B8 走真实 pluginRuntime.makeRequestJson：验证 spec.query 透传与凭据注入，不联网。
  const ctlCalls = []
  const ctlLogs = []
  const ctlHttp = { requestJson: async spec => { ctlCalls.push(spec); return { ok: true, data: envelope(LUNAR_BODY) } } }
  const controlled = RUNTIME.makeRequestJson(MF, { http: ctlHttp, credentialFor: async () => KEY }, ctlLogs)
  const b6 = await controlled({ path: P_JISHI, method: 'POST', credential: 'showapiAppKey', query: { ymd: '20260211' }, form: {} })
  const c6 = ctlCalls[0]
  ok('B6 生产 makeRequestJson 真透传 spec.query.ymd，注入 appKey，固定 https:443 且表单为空',
    b6.ok && ctlCalls.length === 1 &&
    c6.query.ymd === '20260211' && c6.appKey === KEY &&
    Object.keys(c6.form).length === 0 && c6.scheme === 'https' && c6.port === 443 &&
    c6.allowPaths.join(',') === PATHS.join(',') &&
    ctlLogs[0].message.indexOf(KEY) < 0, { query: c6.query, scheme: c6.scheme, port: c6.port })

  const before7 = ctlCalls.length
  const b7 = await controlled({ path: '/856-99', method: 'POST', credential: 'showapiAppKey', query: { ymd: '20260211' }, form: {} })
  ok('B7 未声明路径在 makeRequestJson 层被拒，零 HTTP 请求',
    !b7.ok && b7.error.code === 'HTTP_PATH_FORBIDDEN' && ctlCalls.length === before7)
  const b8 = await controlled({ path: P_LUNAR, method: 'POST', credential: 'wrongKey', query: {}, form: {} })
  ok('B8 凭据名与 manifest.network.credential 不符被拒，零 HTTP 请求',
    !b8.ok && b8.error.code === 'HTTP_CREDENTIAL_FORBIDDEN' && ctlCalls.length === before7)

  /* ── C. 凭据：十五者共用同一份 AppKey ── */
  section('C. pluginCredentials 双键隔离 / 掩码 / 留空 / clear / 黄历升级标注')
  ok('C1 仍然只有一个凭据字段，hint / consumer 写明 856 三接入点与二级菜单，十五者口径保留',
    CREDS.CREDENTIALS.length === 1 && CREDS.CREDENTIALS[0].key === 'showapiAppKey' &&
    CREDS.CREDENTIALS[0].hint.indexOf('黄历 856 三接入点（856-2 黄历') >= 0 &&
    CREDS.CREDENTIALS[0].hint.indexOf('官方 ymd 均 in:query') >= 0 &&
    CREDS.CREDENTIALS[0].consumer.indexOf('lunar-showapi（黄历 856-2）') >= 0 &&
    CREDS.CREDENTIALS[0].consumer.indexOf('查黄历 / 查吉时 / 吉神凶煞 三个 enter:false 前缀') >= 0 &&
    CREDS.CREDENTIALS[0].hint.indexOf('十五者注册后默认可调用') >= 0 &&
    CREDS.CREDENTIALS[0].hint.indexOf('填一次即可十五用') >= 0)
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
  section('D. lunar-showapi 入口真跑（四模式 / 任意日期 / 三路径 / 未识别字段 / 截取 / 错误码）')
  const d1ctx = ctxOf(okResponder())
  const d1 = await ENTRY.run('查黄历 2026-02-11', d1ctx)
  ok('D1 「查黄历 2026-02-11」→ lunar：1 次 /856-2，ymd 真进 query、表单空，扁平字段逐字映射',
    d1.ok && d1.data.schema === 'lunar/v1' && d1.data.mode === 'lunar' &&
    d1.data.ymd === '20260211' && d1.data.paths.join(',') === P_LUNAR &&
    d1ctx.calls.length === 1 && d1ctx.calls[0].path === P_LUNAR &&
    d1ctx.calls[0].query.ymd === '20260211' && Object.keys(d1ctx.calls[0].form).length === 0 &&
    d1.data.gongli.indexOf('2026年2月11日') >= 0 && d1.data.nongli.indexOf('腊月') >= 0 &&
    d1.data.yi.indexOf('祭祀') >= 0 && d1.data.ji.indexOf('动土') >= 0 &&
    d1.data.chongsha.indexOf('冲狗') >= 0 && d1.data.wxcy.indexOf('大吉') >= 0 &&
    d1.data.summary.indexOf('黄历 · 2026年2月11日') >= 0 &&
    d1.data.replyText.indexOf('仅供传统民俗文化参考') >= 0,
    { calls: d1ctx.calls.map(c => c.path) })

  const d2ctx = ctxOf(okResponder())
  const d2 = await ENTRY.run('查黄历', d2ctx)
  ok('D2 不指定日期 → 用今天（ymd 为 8 位数字且等于 todayYmd，query 同步）',
    d2.ok && /^\d{8}$/.test(d2.data.ymd) && d2.data.ymd === ENTRY.todayYmd() &&
    d2ctx.calls[0].query.ymd === ENTRY.todayYmd())

  const d3ctx = ctxOf(okResponder())
  const d3 = await ENTRY.run('查吉时 明天', d3ctx)
  ok('D3 「查吉时 明天」→ jishi：只真调 /856-3，12 时辰 + 官方 zi 六字段 + 未知键如实记录',
    d3.ok && d3.data.mode === 'jishi' && d3.data.paths.join(',') === P_JISHI &&
    d3ctx.calls.length === 1 && d3ctx.calls[0].path === P_JISHI &&
    Object.keys(d3.data.hours).length === 12 &&
    d3.data.hours.zi.jixiong === '吉' && d3.data.hours.zi.shizhu === '甲子' &&
    d3.data.hourExtraKeys.indexOf('亥时.extraUnknown') >= 0 &&
    d3.data.replyText.indexOf('十二时辰吉凶（/856-3）') >= 0 &&
    d3.data.replyText.indexOf('上游额外时辰字段') >= 0)

  const d4ctx = ctxOf(okResponder())
  const d4 = await ENTRY.run('吉神凶煞 20260211', d4ctx)
  ok('D4 「吉神凶煞 20260211」→ shensha：只真调 /856-4，31 字段 + 未识别 key 原样保留 + 缺失如实汇总',
    d4.ok && d4.data.mode === 'shensha' && d4.data.paths.join(',') === P_SHENSHA &&
    d4ctx.calls.length === 1 && d4ctx.calls[0].path === P_SHENSHA &&
    d4.data.shensha.yuezhi === '寅' && d4.data.shensha.taisuiwei === '东北' &&
    Array.isArray(d4.data.shenshaExtraLines) && d4.data.shenshaExtraLines.length === 1 &&
    d4.data.shenshaExtraLines[0].indexOf('extraFromUpstream') >= 0 &&
    d4.data.replyText.indexOf('上游未预期字段A') >= 0 &&
    // 桩给了 5 个官方字段（yuezhi / yueqisha / caishen / tjjs / taisuiwei），31 - 5 = 26 项如实列为缺失。
    d4.data.shenshaMissing.length === 26 &&
    d4.data.shenshaMissing.indexOf('月七煞') < 0 &&
    d4.data.shenshaMissing.indexOf('犯太岁') >= 0 &&
    d4.data.replyText.indexOf('（上游未提供：') >= 0,
    { extra: d4.ok && d4.data.shenshaExtraLines, missing: d4.ok && d4.data.shenshaMissing.length })

  const d5ctx = ctxOf(okResponder())
  const d5 = await ENTRY.run('一日全览 2026-02-11', d5ctx)
  ok('D5 「一日全览」→ all：依次真调 /856-2 + /856-3 + /856-4，三段都进回复且三路径都进 sources',
    d5.ok && d5.data.mode === 'all' && d5.data.ymd === '20260211' &&
    d5ctx.calls.length === 3 &&
    d5ctx.calls.map(c => c.path).join(',') === PATHS.join(',') &&
    d5ctx.calls.every(c => c.query.ymd === '20260211' && Object.keys(c.form).length === 0) &&
    d5.data.paths.join(',') === PATHS.join(',') &&
    d5.data.sources.filter(s => s.type === 'remote-api').length === 3 &&
    d5.data.replyText.indexOf('## 📅 黄历') >= 0 &&
    d5.data.replyText.indexOf('## ⏰ 十二时辰吉凶') >= 0 &&
    d5.data.replyText.indexOf('## 🌟 吉神凶煞') >= 0,
    { calls: d5ctx.calls.map(c => c.path) })

  const d6ctx = ctxOf(okResponder())
  const d6 = await ENTRY.run('黄历全览', d6ctx)
  ok('D6 「黄历全览」别名同样真调三路径，未给日期用今天',
    d6.ok && d6.data.mode === 'all' && d6.data.paths.length === 3 &&
    d6.data.ymd === ENTRY.todayYmd() && d6ctx.calls.length === 3)

  const d7ctx = ctxOf(okResponder())
  const d7 = await ENTRY.run('黄道吉日', d7ctx)
  ok('D7 自然语言「黄道吉日」仍走 lunar 兼容路径（旧链路不被破坏）',
    d7.ok && d7.data.mode === 'lunar' && d7.data.ymd === ENTRY.todayYmd() &&
    d7ctx.calls.length === 1 && d7ctx.calls[0].path === P_LUNAR)

  const thisYear = new Date().getFullYear()
  ok('D8 任意日期格式真解析：8 位 / 分隔符 / 中文 / 月日 / 相对日期 / 非法日期不编造',
    ENTRY.extractYmd('查黄历 2026-02-11') === '20260211' &&
    ENTRY.extractYmd('20260211') === '20260211' &&
    ENTRY.extractYmd('2026/2/11') === '20260211' &&
    ENTRY.extractYmd('2026年2月11日') === '20260211' &&
    ENTRY.extractYmd('3月8日') === thisYear + '0308' &&
    /^\d{8}$/.test(ENTRY.extractYmd('明天')) && /^\d{8}$/.test(ENTRY.extractYmd('后天')) &&
    /^\d{8}$/.test(ENTRY.extractYmd('昨天')) && /^\d{8}$/.test(ENTRY.extractYmd('大后天')) &&
    ENTRY.extractYmd('2026-13-40') === null && ENTRY.extractYmd('2026年2月30日') === null)

  ok('D9 未识别上游字段三处都原样保留（lunarExtraLines / hourExtraKeys / shenshaExtraLines）',
    Array.isArray(d5.data.lunarExtraLines) && d5.data.lunarExtraLines.length === 1 &&
    d5.data.lunarExtraLines[0].indexOf('extraLunarFromUpstream') >= 0 &&
    d5.data.replyText.indexOf('上游未预期历法字段') >= 0 &&
    d5.data.hourExtraKeys.indexOf('亥时.extraUnknown') >= 0 &&
    d5.data.shenshaExtraLines.length === 1 &&
    d5.data.replyText.indexOf('上游未预期字段A') >= 0)

  ok('D10 官方 rulueli / dizhi 不再被丢弃，结构化与回复都展示',
    d1.data.rulueli === '2461080.5' && d1.data.dizhi === '辰' &&
    d1.data.lunar.rulueli === '2461080.5' &&
    d1.data.replyText.indexOf('儒略历') >= 0 && d1.data.replyText.indexOf('地支') >= 0)

  const d11ctx = ctxOf(okResponder())
  const d11 = await ENTRY.run('查吉时 2026-02-11', d11ctx)
  const d11tail = d11.ok ? d11.data.replyText.split('\n').slice(-3) : []
  ok('D11 单模式回复末尾三行结构完整（空行 / 来源 / 民俗免责声明），且首行无多余空行',
    d11.ok && d11.data.replyText.split('\n')[0].indexOf('## ') === 0 &&
    d11tail.length === 3 && d11tail[0] === '' &&
    d11tail[1].indexOf('—— 内容来源于网络') >= 0 &&
    d11tail[2] === ENTRY.DISCLAIMER)

  const d12 = await ENTRY.run('查黄历 2026-02-11', ctxOf(okResponder({ [P_LUNAR]: INVALID_DATE_BODY })))
  ok('D12 上游 ret_code!=0（非法/超范围日期）→ LUNAR_DATE_INVALID 逐字回原因，不编造黄历',
    d12.ok === false && d12.error.code === 'LUNAR_DATE_INVALID' &&
    /日期格式不正确|超出可查范围/.test(d12.error.message))

  const d13 = await ENTRY.run('查黄历 2026-02-11', ctxOf(() => ({ ok: true, data: { showapi_res_code: -1004, showapi_res_error: 'appKey err', showapi_res_body: {} } })))
  ok('D13 上游 -1004 → SHOWAPI_RES_CODE 逐字回 appKey err，不假装成功',
    d13.ok === false && d13.error.code === 'SHOWAPI_RES_CODE' && /appKey err/.test(d13.error.message))

  const d14 = await ENTRY.run('查黄历 2026-02-11', { log: () => {} })
  const d15 = await ENTRY.run('查黄历 ' + 'x'.repeat(80), ctxOf(okResponder()))
  const d16 = await ENTRY.run('', ctxOf(okResponder()))
  ok('D14 缺 HTTP / 超长 / 空输入分别如实回 HTTP_NOT_AVAILABLE / TOO_LONG / EMPTY',
    d14.ok === false && d14.error.code === 'HTTP_NOT_AVAILABLE' &&
    d15.ok === false && d15.error.code === 'LUNAR_INPUT_TOO_LONG' &&
    d16.ok === false && d16.error.code === 'LUNAR_INPUT_EMPTY')

  const d17ctx = ctxOf(okResponder({ [P_JISHI]: INVALID_DATE_BODY }))
  const d17 = await ENTRY.run('一日全览 2026-02-11', d17ctx)
  ok('D15 一日全览任一路径失败 → 整条如实回失败原因，不返回半截内容、不把失败编成「上游未提供」',
    d17.ok === false && d17.error.code === 'LUNAR_DATE_INVALID' &&
    d17ctx.calls.length === 2 && JSON.stringify(d17).indexOf('上游未提供') < 0)

  const d18ctx = ctxOf(okResponder({ [P_SHENSHA]: LONG_SHENSHA }))
  const d18 = await ENTRY.run('吉神凶煞 20260211', d18ctx)
  const d18tail = d18.ok ? d18.data.replyText.split('\n').slice(-3) : []
  ok('D16 超长吉神凶煞按 1800 截取且预留桥接层 label 空间，末尾来源 + 民俗免责声明原样保留',
    d18.ok && d18.data.truncated === true &&
    d18.data.replyText.indexOf('已按 QQ 单条消息上限截取') >= 0 &&
    d18.data.replyText.indexOf('吉凶宜忌属民俗说法，请理性看待') >= 0 &&
    d18.data.replyText.length <= ENTRY.MAX_REPLY_CHARS - 64 &&
    d18tail[1].indexOf('—— 内容来源于网络') >= 0 &&
    d18tail[2] === ENTRY.DISCLAIMER,
    { len: d18.ok && d18.data.replyText.length })

  ok('D17 claim 只认显式黄历意图，四种新前缀都认领；闲聊 / 其它在线插件诉求不认领',
    ENTRY.claim('查黄历 2026-02-11') === true && ENTRY.claim('查吉时 明天') === true &&
    ENTRY.claim('吉神凶煞 20260211') === true && ENTRY.claim('一日全览') === true &&
    ENTRY.claim('黄历全览') === true && ENTRY.claim('黄历') === true &&
    ENTRY.claim('今日黄历') === true && ENTRY.claim('黄道吉日') === true &&
    ENTRY.claim('老黄历') === true && ENTRY.claim('通胜') === true &&
    ENTRY.claim('今天天气') === false && ENTRY.claim('你好') === false &&
    ENTRY.claim('红烧肉') === false && ENTRY.claim('养生知识') === false &&
    ENTRY.claim('梦见蛇') === false && ENTRY.claim('科技新闻') === false &&
    ENTRY.claim('热搜') === false && ENTRY.claim('高血压') === false &&
    ENTRY.claim('静夜思') === false && ENTRY.claim('白羊座') === false)

  ok('D18 四模式只会真调官方三条白名单路径，不会拼出未声明路径',
    [d1, d3, d4, d5, d7].every(r => r.ok && r.data.paths.every(p => PATHS.indexOf(p) >= 0)) &&
    CODE.entry.indexOf("const PATH_JISHI = '/856-3'") >= 0 &&
    JSON.stringify(ENTRY.pathsOf('all')) === JSON.stringify(PATHS))

  /* ── E. 二级菜单真链路 ── */
  section('E. 二级菜单真链路（replyCatalog / keyboard / interactionEngine / pluginMessage）')
  const eDb0 = fakeDb()
  const e1 = await REPLY.resolve('黄历查询', eDb0, { botAppId: 'APPID' })
  ok('E1 一级按钮「黄历查询」真解析成 menu_category 二级菜单，不再是固定一条黄历查询',
    !!e1 && e1._source === 'menu_category' && e1.matched === '黄历查询' &&
    e1.content.indexOf('不再直接发一个固定查询「黄历」') >= 0 &&
    e1.content.indexOf('提供黄历信息，辅助您规划日常生活和重要事宜') >= 0 &&
    Array.isArray(e1.keyboard) && e1.keyboard.length === 3)

  const e2texts = ['查黄历', '查黄历 2026-02-11', '查黄历 2026年2月11日', '查黄历 明天',
    '查吉时', '查吉时 2026-02-11', '查吉时 明天', '吉神凶煞', '吉神凶煞 20260211',
    '吉时', '吉神', '查吉神 明天', '一日全览', '一日全览 2026-02-11', '黄历全览',
    '黄道吉日', '黄历 2026-02-11', '查黄历 3月8日']
  const e2 = await Promise.all(e2texts.map(t => REPLY.resolve(t, eDb0, { botAppId: 'APPID' })))
  ok('E2 18 条带参数黄历指令不被静态层 / 分类层截胡，全部返回 null 落到插件链',
    e2.every(r => r === null), e2.map(r => r && (r._source + ':' + r.matched)))

  const eTrap = await REPLY.resolve('黄历查询 2026-02-11', eDb0, { botAppId: 'APPID' })
  ok('E3 真跑证明分类首词截胡确实存在：带参「黄历查询 2026-02-11」只会再次打开二级菜单',
    !!eTrap && eTrap._source === 'menu_category' && eTrap.matched === '黄历查询')

  const official = REPLY.toOfficialKeyboard(catKb)
  ok('E4 简写键盘转 QQ 官方键盘：3 行 8 钮，三个前缀按钮 enter=false，返回按钮 enter=true',
    official.content.rows.length === 3 &&
    // 2026-11-11：各二级菜单末行新增「📖 使用说明」入口，按钮总数 +1
    official.content.rows.reduce((n, r) => n + r.buttons.length, 0) === 9 &&
    official.content.rows[0].buttons[0].action.enter === false &&
    official.content.rows[0].buttons[0].action.data === '查黄历 ' &&
    official.content.rows[0].buttons[1].action.enter === false &&
    official.content.rows[0].buttons[2].action.enter === false &&
    official.content.rows[1].buttons[0].action.enter === true &&
    official.content.rows[2].buttons[1].action.data === '帮助')

  const hitFalse = KB.buttonDataOf({ button_data: '查吉时 ', enter: false, button_id: 'kb_1_2' })
  ok('E5 buttonDataOf 真解析 enter:false，前缀逐字保留',
    hitFalse && hitFalse.data === '查吉时 ' && hitFalse.enter === false)

  const iDb = fakeDb()
  const i1 = await INTERACTION.handleInteraction({
    db: iDb, cred: { botAppId: 'APPID' },
    event: { button_data: '查黄历 ', enter: false, button_id: 'kb_1_1' },
    ctx: { ownerUserId: 'u_test' }
  })
  const iLog = (iDb._store.interaction_logs || [])[0]
  ok('E6 点「输入日期」只给前缀提示、不执行命令、不带键盘，点击真落库标 enter_false',
    i1.handled === true && i1.msgType === 0 && i1.keyboard === null &&
    i1.content.indexOf('已为你填好指令前缀，请补上参数后发送：查黄历 ') >= 0 &&
    !!iLog && iLog.replySource === 'enter_false' && iLog.botAppId === 'APPID')

  const eCtx = { botAppId: 'APPID', ownerUserId: 'u_test', isC2C: true, openid: 'OPENID' }
  const e7stub = stubHttp(okResponder())
  const e7 = await BRIDGE.resolve(bridgeDb(), '查黄历 2026-02-11', eCtx, bridgeOpts(e7stub))
  ok('E7 QQ 里「查黄历 2026-02-11」真接管：真 scanPlugins + ymd 进 query + appKey 注入 + 民俗声明',
    e7.claimed === true && e7.source === 'plugin:lunar-showapi' &&
    e7stub.calls.length === 1 && e7stub.calls[0].path === P_LUNAR &&
    e7stub.calls[0].query.ymd === '20260211' && e7stub.calls[0].appKey === KEY &&
    Object.keys(e7stub.calls[0].form).length === 0 &&
    e7.content.indexOf('2026年2月11日') >= 0 &&
    e7.content.indexOf('仅供传统民俗文化参考') >= 0,
    { source: e7.source, calls: e7stub.calls.length })

  const e8stub = stubHttp(okResponder())
  const e8 = await BRIDGE.resolve(bridgeDb(), '查吉时 明天', eCtx, bridgeOpts(e8stub))
  ok('E8 QQ 里「查吉时 明天」真接管：只发 /856-3，12 时辰进回复',
    e8.claimed === true && e8.source === 'plugin:lunar-showapi' &&
    e8stub.calls.length === 1 && e8stub.calls[0].path === P_JISHI &&
    e8.content.indexOf('十二时辰吉凶（/856-3）') >= 0)

  const e9stub = stubHttp(okResponder())
  const e9 = await BRIDGE.resolve(bridgeDb(), '一日全览 2026-02-11', eCtx, bridgeOpts(e9stub))
  ok('E9 QQ 里「一日全览」真接管：三条路径顺序真发，三段内容都在 Markdown 里',
    e9.claimed === true && e9.source === 'plugin:lunar-showapi' &&
    e9stub.calls.length === 3 && e9stub.calls.map(c => c.path).join(',') === PATHS.join(',') &&
    e9.content.indexOf('## 📅 黄历') >= 0 &&
    e9.content.indexOf('## ⏰ 十二时辰吉凶') >= 0 &&
    e9.content.indexOf('## 🌟 吉神凶煞') >= 0)

  const e10stub = stubHttp(okResponder())
  const e10 = await BRIDGE.resolve(bridgeDb(), '查黄历 2026-02-11', eCtx,
    { http: e10stub, credentialFor: async () => '' })
  ok('E10 缺 AppKey：零外部请求，显式指令如实回凭据缺失原因（不静默、不编造）',
    e10stub.calls.length === 0 && e10.claimed === true &&
    e10.content.indexOf('尚未配置在线数据源凭据') >= 0)

  const e11stub = stubHttp(okResponder())
  const e11db = bridgeDb()
  seedState(e11db, { 'lunar-showapi': true })
  const e11 = await BRIDGE.resolve(e11db, '查黄历 2026-02-11', eCtx, bridgeOpts(e11stub))
  ok('E11 停用 lunar-showapi 后二级菜单指令不再接管，零 /856 请求',
    e11.source !== 'plugin:lunar-showapi' &&
    e11stub.calls.filter(c => String(c.path).indexOf('/856') === 0).length === 0)

  const e12stub = stubHttp(okResponder())
  const e12 = await BRIDGE.resolve(bridgeDb(), '你好', eCtx, bridgeOpts(e12stub))
  ok('E12 闲聊「你好」→ 不认领、零外部请求（不劫持聊天）',
    e12.claimed === false && e12stub.calls.length === 0)

  const e13stub = stubHttp(okResponder({ [P_SHENSHA]: LONG_SHENSHA }))
  const e13 = await BRIDGE.resolve(bridgeDb(), '吉神凶煞 20260211', eCtx, bridgeOpts(e13stub))
  ok('E13 超长内容经真 QQ 桥接层二次格式化后，民俗免责声明与来源 label 仍完整（预留 64 字符生效）',
    e13.claimed === true && e13.source === 'plugin:lunar-showapi' &&
    e13.content.indexOf('吉凶宜忌属民俗说法，请理性看待') >= 0 &&
    e13.content.indexOf('—— 内容来源于网络') >= 0 &&
    e13.content.indexOf('（内容较长已截断') < 0 &&
    e13.content.indexOf('已按 QQ 单条消息上限截取') >= 0 &&
    e13.content.indexOf('—— 文件夹插件') >= 0,
    { len: e13.content.length })

  const claimScan = RUNTIME.scanPlugins()
  const firstClaims = []
  for (const t of ['查黄历 2026-02-11', '查吉时 明天', '吉神凶煞 20260211', '一日全览 2026-02-11']) {
    let first = ''
    for (const p of claimScan.plugins) {
      const c = await RUNTIME.claimPlugin(null, p.id, t, {
        disabled: false,
        http: { requestJson: async () => ({ ok: true, data: envelope(LUNAR_BODY) }) },
        credentialFor: async () => KEY
      })
      if (c && c.claimed) { first = p.id; break }
    }
    firstClaims.push(first)
  }
  ok('E14 全插件 claim 真跑：四条带参黄历指令的第一个认领者都是 lunar-showapi（菜谱排后不截胡）',
    firstClaims.every(x => x === 'lunar-showapi'), firstClaims)

  /* ── G. 变异翻红 ── */
  section('G. 变异翻红（逐字替换源码后真跑到坏行为）')
  const loadEntry = code => loadModule(code, path.join(ROOT, P.entry))
  // M1 一级按钮回到固定查询
  // 2026-11-11：禁词净化后 menuCatalog 的 desc 不再含厂商名 / 接口编号，锚点同步为当前真源逐字串
  const m1 = loadModule(replaceOnce(SRC.menu,
    "  { icon: '📅', title: '黄历查询', cmd: '黄历查询', data: '黄历查询', desc: '二级菜单：输入任意日期查黄历 / 十二时辰吉时 / 吉神凶煞，或一日全览' },",
    "  { icon: '📅', title: '黄历查询', cmd: '黄历查询', data: '黄历', desc: '查今日 / 指定日期黄历宜忌' },", 'M1'),
    path.join(ROOT, P.menu))
  ok('M1 变异：一级按钮改回固定查询 → 翻红（正常应进二级菜单）',
    m1.MAIN_MENU_L1.find(x => x.cmd === '黄历查询').data === '黄历')

  // M2 禁用显式前缀认领：用不含任何黄历词表词的「查吉时 2026-02-11」做探针
  const m2 = loadEntry(replaceOnce(SRC.entry,
    '  if (parseExplicit(input, t)) return true',
    '  if (false && parseExplicit(input, t)) return true', 'M2'))
  ok('M2 变异：claim 不认显式前缀 → 翻红（「查吉时 2026-02-11」本应认领，正常模块为 true）',
    m2.claim('查吉时 2026-02-11') === false && ENTRY.claim('查吉时 2026-02-11') === true)

  // M3 ymd 改回 POST 表单（官方契约回退）
  const m3 = loadEntry(replaceOnce(SRC.entry,
    'query: { ymd }, form: {}',
    'form: { ymd }', 'M3'))
  const m3ctx = ctxOf(okResponder())
  const m3r = await m3.run('查黄历 2026-02-11', m3ctx)
  ok('M3 变异：ymd 改回 POST 表单 → 翻红（正常应在 query，变异回到 form）',
    m3r.ok && (!m3ctx.calls[0].query || m3ctx.calls[0].query.ymd === undefined) &&
    m3ctx.calls[0].form.ymd === '20260211',
    { spec: m3ctx.calls[0] })

  // M4 一日全览退化成单路径
  const m4 = loadEntry(replaceOnce(SRC.entry,
    "  if (mode === 'all') return [PATH, PATH_JISHI, PATH_SHENSHA]",
    "  if (mode === 'all') return [PATH]", 'M4'))
  const m4ctx = ctxOf(okResponder())
  const m4r = await m4.run('一日全览 2026-02-11', m4ctx)
  ok('M4 变异：一日全览只调 /856-2 → 翻红（正常应真调三条路径）',
    m4r.ok && m4ctx.calls.length === 1 && m4r.data.paths.length === 1)

  // M5 shenshaFields 不返回 extraLines（v1.1.0 首版真实缺陷）
  const m5 = loadEntry(replaceOnce(SRC.entry,
    '  return { fields, lines, missing, extraLines }',
    '  return { fields, lines, missing }', 'M5'))
  const m5r = await m5.run('吉神凶煞 20260211', ctxOf(okResponder()))
  ok('M5 变异：shenshaFields 漏返回 extraLines → 翻红（data.shenshaExtraLines 恒为 undefined）',
    m5r.ok && m5r.data.shenshaExtraLines === undefined && ENTRY &&
    d4.ok && Array.isArray(d4.data.shenshaExtraLines) && d4.data.shenshaExtraLines.length === 1)

  // M6 丢弃 /856-2 未识别上游字段
  const m6 = loadEntry(replaceOnce(SRC.entry,
    "    out.push('· ' + k + '：' + val)\n  })\n  return out\n}",
    "    out.push('· ' + k + '：' + val)\n  })\n  return []\n}", 'M6'))
  const m6r = await m6.run('查黄历 2026-02-11', ctxOf(okResponder()))
  ok('M6 变异：lunarExtraLines 返回空 → 翻红（正常应原样保留上游未识别 key）',
    m6r.ok && m6r.data.lunarExtraLines.length === 0 &&
    m6r.data.replyText.indexOf('上游未预期历法字段') < 0)

  // M7 取消桥接层 label 预留
  const m7 = loadEntry(replaceOnce(SRC.entry,
    'const FORMAT_LABEL_RESERVE = 64',
    'const FORMAT_LABEL_RESERVE = 0', 'M7'))
  const m7r = await m7.run('吉神凶煞 20260211', ctxOf(okResponder({ [P_SHENSHA]: LONG_SHENSHA })))
  const m7plugin = { id: 'lunar-showapi', name: '黄历查询（ShowAPI 856 · 三接入点）', version: '1.1.0' }
  const m7formatted = BRIDGE.format(m7plugin, { ok: true, data: { replyText: m7r.ok ? m7r.data.replyText : '' } })
  const m7normal = BRIDGE.format(m7plugin, { ok: true, data: { replyText: d18.ok ? d18.data.replyText : '' } })
  ok('M7 变异：取消 label 预留 → 翻红（真 format 二次截断丢来源 label 并追加误导提示）',
    m7r.ok && m7r.data.truncated === true &&
    m7formatted.indexOf('（内容较长已截断') >= 0 &&
    m7formatted.indexOf('—— 文件夹插件') < 0 &&
    m7normal.indexOf('（内容较长已截断') < 0 &&
    m7normal.indexOf('—— 文件夹插件') >= 0,
    { len: m7r.ok && m7r.data.replyText.length, formatted: m7formatted.length })

  // M8 忽略 -1004
  const m8 = loadEntry(replaceOnce(SRC.entry,
    '      if (Number(env.showapi_res_code) !== 0) {',
    '      if (false && Number(env.showapi_res_code) !== 0) {', 'M8'))
  const m8r = await m8.run('查黄历 2026-02-11', ctxOf(() => ({ ok: true, data: { showapi_res_code: -1004, showapi_res_error: 'appKey err', showapi_res_body: LUNAR_BODY } })))
  ok('M8 变异：忽略 -1004 → 翻红（正常应逐字回 appKey err）', m8r.ok === true)

  // M9 删除民俗免责声明
  const m9 = loadEntry(replaceOnce(SRC.entry,
    "const DISCLAIMER = '黄历内容来源于网络公开数据，仅供传统民俗文化参考，不构成任何择日、婚嫁、动土等决策建议；吉凶宜忌属民俗说法，请理性看待。'",
    "const DISCLAIMER = ''", 'M9'))
  const m9r = await m9.run('查黄历 2026-02-11', ctxOf(okResponder()))
  ok('M9 变异：删民俗免责声明 → 翻红（正常 replyText 必含「吉凶宜忌属民俗说法，请理性看待」）',
    m9r.ok && m9r.data.replyText.indexOf('吉凶宜忌属民俗说法，请理性看待') < 0)

  // M10 非法日期编造
  const m10 = loadEntry(replaceOnce(SRC.entry,
    "        return declineErr('LUNAR_DATE_INVALID', '黄历查询失败：' + String(m) + '（支持 1901-01-01 起的日期，格式 yyyyMMdd）', explicit)",
    "        return { ok: true, data: { schema: SCHEMA, ymd: ymd, replyText: '这是伪造的黄历数据', sources: [], disclaimer: DISCLAIMER } }", 'M10'))
  const m10r = await m10.run('查黄历 2026-02-11', ctxOf(okResponder({ [P_LUNAR]: INVALID_DATE_BODY })))
  ok('M10 变异：非法日期编造 → 翻红（正常应 decline LUNAR_DATE_INVALID）',
    m10r.ok === true && m10r.data.replyText.indexOf('伪造') >= 0)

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
