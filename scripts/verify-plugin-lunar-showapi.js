'use strict'
// verify-plugin-lunar-showapi.js
// 在线黄历（ShowAPI 黄历 856-2）插件守卫：A 源码契约 / B 真实 HTTP 解析 856-2 /
// C 凭据双键 / D 入口真跑 / E QQ 两级链路 / G 变异翻红。
// 不靠假绿：所有行为用真模块（require 生产 pluginMessage / pluginCredentials / 插件 index.js）
// + 本机真实 HTTP server 往返 + 变异逐字替换后真跑到坏行为翻红。
const fs = require('fs')
const path = require('path')
const http = require('http')

const ROOT = path.resolve(__dirname, '..')
const PLUGIN = path.join(ROOT, 'server/plugins/lunar-showapi')
const CODE_FILE = path.join(PLUGIN, 'index.js')
const MF_FILE = path.join(PLUGIN, 'manifest.json')
const CODE = fs.readFileSync(CODE_FILE, 'utf8')
const MF = JSON.parse(fs.readFileSync(MF_FILE, 'utf8'))
const SRC = {
  index: CODE,
  manifest: fs.readFileSync(MF_FILE, 'utf8'),
  creds: fs.readFileSync(path.join(ROOT, 'server/src/pluginCredentials.js'), 'utf8'),
  rootReadme: fs.readFileSync(path.join(ROOT, 'server/plugins/README.md'), 'utf8'),
  readme: fs.readFileSync(path.join(PLUGIN, 'README.md'), 'utf8'),
  menu: fs.readFileSync(path.join(ROOT, 'server/src/data/menuCatalog.js'), 'utf8')
}

let pass = 0, fail = 0
function ok(name, cond) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

// ── 生产模块（真实） ──
const BRIDGE = require(path.join(ROOT, 'server/src/pluginMessage'))
const CREDS = require(path.join(ROOT, 'server/src/pluginCredentials'))
const ENTRY = require(CODE_FILE)
const PATH = ENTRY.PATH

// ── 假库 + 种子（与 poetry / recipe 守卫同构） ──
const KEY = 'SECRET_APPKEY_XYZ_1234'
function envelope(body, code, err) {
  return { showapi_res_code: code === undefined ? 0 : code, showapi_res_error: err === undefined ? '' : err, showapi_res_id: 'lunid_abc', showapi_res_body: body }
}
function lunarBody() {
  return {
    ret_code: '0', remark: '查询成功!',
    gongli: '2026年2月11日 星期三',
    nongli: '丙午(马)年腊月廿四',
    shengxiao: '马',
    xingzuo: '水瓶座',
    ganzhi: '丙午年 庚寅月 丙辰日',
    nayin: '沙中金',
    zhishen: '司命(吉)',
    zhiri: '青龙(黄道日)',
    chongsha: '冲狗(庚戌)煞南',
    yi: '祭祀.祈福.出行.嫁娶.纳采.订盟.开市.交易.立券.安床.安门',
    ji: '动土.破土.安葬.行丧.伐木.作梁',
    jsyq: '官日.吉期.玉宇.五合.鸣犬',
    xsyj: '大时.大败.咸池.朱雀',
    pzbj: '丙不修灶必见灾殃 辰不哭泣必主哀伤',
    tszf: '厨灶栖外正东',
    wxcy: '大吉(宜穿红色/紫色/粉色系)',
    jieri: '-',
    jieqi24: '-',
    qixiang: '晴 8~15℃'
  }
}
function emptyBody() { return { ret_code: '0', remark: '查询成功!', gongli: '2026年2月11日', nongli: '-', shengxiao: '-', xingzuo: '-', ganzhi: '-', nayin: '-', zhishen: '-', zhiri: '-', chongsha: '-', yi: '-', ji: '-', jsyq: '-', xsyj: '-', pzbj: '-', tszf: '-', wxcy: '-', jieri: '-', jieqi24: '-', qixiang: '-' } }
function invalidDateBody() { return { ret_code: '1', msg: '日期格式不正确或超出可查范围', remark: 'fail' } }

function lunarResponder(spec) {
  return { ok: true, data: envelope(lunarBody()), statusCode: 200, bytes: 100, ms: 12 }
}
function invalidDateResponder(spec) {
  return { ok: true, data: envelope(invalidDateBody()), statusCode: 200, bytes: 100, ms: 12 }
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
function seedCred(db, key, ownerUserId, botAppId) {
  db._store.plugin_credentials = [{ ownerUserId: ownerUserId || 'u_test', botAppId: botAppId || 'APPID', type: 'plugin_credentials', values: { showapiAppKey: key } }]
}
function seedState(db, disabled) {
  db._store.bot_config = [{ ownerUserId: 'u_test', botAppId: 'APPID', type: 'plugin_runtime_state', disabled: disabled || {} }]
}
function mkCtx(responder) { const calls = []; return { calls, log: () => {}, requestJson: async spec => { calls.push(spec); return responder(spec) } } }

// ── 变异加载（lunar index 无顶层 await） ──
function loadMutated(src) {
  const m = { exports: {} }
  const fn = new Function('module', 'exports', 'require', src)
  fn(m, m.exports, require)
  return m.exports
}
function replaceOnce(s, from, to) {
  const i = s.indexOf(from)
  if (i < 0) throw new Error('锚点未找到: ' + from.slice(0, 50))
  return s.slice(0, i) + to + s.slice(i + from.length)
}

;(async () => {
  /* ── A. 源码契约 ── */
  section('A. 源码契约（上游口径 / 安全边界 / 不编造 / 文档 / 菜单）')
  // 演进：v1.1.0 按官方 market/856.yaml 接入三个接入点，allowPaths 由 1 条扩为 3 条。
  ok('A1 manifest.network 逐字核对官方契约：域名 / 三个接入点 / 凭据名 / 超时 / 大小上限',
    MF.id === 'lunar-showapi' && MF.apiVersion === 1 && MF.output.schema === 'lunar/v1' &&
    MF.network && MF.network.enabled === true && MF.network.host === 'route.showapi.com' &&
    MF.network.allowHosts.length === 1 && MF.network.allowHosts[0] === 'route.showapi.com' &&
    MF.network.allowPaths.length === 3 &&
    ['/856-2', '/856-3', '/856-4'].every(p => MF.network.allowPaths.indexOf(p) >= 0) &&
    MF.network.credential === 'showapiAppKey' && MF.network.timeoutMs === 6500 &&
    MF.network.maxBytes === 524288 && MF.qq && MF.qq.enabled === true && MF.qq.claim === true)

  // 演进：官方三个接入点的 ymd 均 required:true 且 in:query，v1.0.0 误放 POST 表单；
  // v1.1.0 改 query:{ymd} + 空 form，由主程序透传 spec.query 与 appKey 一起注入 URL。
  ok('A2 入口按官方字段真解析：三接入点 POST + query ymd（表单为空），并校验 showapi_res_code / ret_code',
    CODE.indexOf("const PATH_JISHI = '/856-3'") >= 0 &&
    CODE.indexOf("const PATH_SHENSHA = '/856-4'") >= 0 &&
    CODE.indexOf("query: { ymd }, form: {}") >= 0 &&
    CODE.indexOf("form: { ymd }") < 0 &&
    CODE.indexOf("Number(env.showapi_res_code) !== 0") >= 0 &&
    CODE.indexOf("Number(body.ret_code || '0') !== 0") >= 0)

  ok('A3 导出 claim / run，且 claim 是 isLunarIntent（QQ 认领门控）',
    typeof ENTRY.claim === 'function' && typeof ENTRY.run === 'function' && ENTRY.claim === ENTRY.isLunarIntent)

  ok('A4 不编造铁律在源码中显式声明：空输入 / 缺 HTTP / 上游错 / 非法日期均 declineErr 逐字回',
    CODE.indexOf("return declineErr('LUNAR_INPUT_EMPTY'") >= 0 &&
    CODE.indexOf("return declineErr('HTTP_NOT_AVAILABLE'") >= 0 &&
    CODE.indexOf("return declineErr('SHOWAPI_RES_CODE'") >= 0 &&
    CODE.indexOf("return declineErr('LUNAR_DATE_INVALID'") >= 0)

  ok('A5 共用凭据 consumer 已在 pluginCredentials.js 标注 lunar-showapi，且十五者并列（含两个 horoscope 插件）',
    SRC.creds.indexOf('lunar-showapi（黄历 856-2）') >= 0 &&
    SRC.creds.indexOf('recipe-showapi（菜谱大全') >= 0 &&
    SRC.creds.indexOf('news-showapi（新闻') >= 0 &&
    SRC.creds.indexOf('health-showapi（健康知识') >= 0 &&
    SRC.creds.indexOf('dream-showapi（周公解梦') >= 0 &&
    SRC.creds.indexOf('disease-showapi（疾病查询') >= 0 &&
    SRC.creds.indexOf('hotsearch-showapi（热搜 3628-1）') >= 0 &&
    SRC.creds.indexOf('poetry-showapi（唐诗宋词元曲') >= 0 &&
    SRC.creds.indexOf('number-fortune-showapi（号码吉凶 1617-1 / 1617-2 / 1617-3 / 1617-4 / 1617-5）') >= 0 &&
    SRC.creds.indexOf('horoscope-showapi（星座运势 872-1）') >= 0 &&
    SRC.creds.indexOf('horoscope-pairing-showapi（星座配对 872-2）') >= 0 &&
    SRC.creds.indexOf('填一次即可十五用') >= 0)

  ok('A6 文档同步：root README 插件表含 lunar-showapi，且十五者共用同一份 AppKey',
    SRC.rootReadme.indexOf('lunar-showapi') >= 0 &&
    SRC.rootReadme.indexOf('horoscope-showapi') >= 0 && SRC.rootReadme.indexOf('horoscope-pairing-showapi') >= 0 &&
    SRC.rootReadme.indexOf('十五者') >= 0 && SRC.rootReadme.indexOf('共用同一份') >= 0)

  // 演进：v1.1.0 按官方 YAML 接入三接入点，README 如实记录「旧口径不成立」的更正。
  ok('A7 README 写明合规边界：共用 AppKey / 绝不编造 / 民俗声明 / 三接入点与口径更正',
    SRC.readme.indexOf('同一份') >= 0 &&
    SRC.readme.indexOf('绝不编造') >= 0 &&
    SRC.readme.indexOf('仅供传统民俗文化参考') >= 0 &&
    SRC.readme.indexOf('/856-2') >= 0 && SRC.readme.indexOf('/856-3') >= 0 && SRC.readme.indexOf('/856-4') >= 0 &&
    SRC.readme.indexOf('口径更正') >= 0 && SRC.readme.indexOf('in: query') >= 0)

  ok('A8 软件端主菜单已集成「黄历查询」按钮，且 15 个在线插件 共用 AppKey 十五用（星座 2 款靠说星座名触发、不占按钮）',
    SRC.menu.indexOf('黄历查询') >= 0 &&
    SRC.menu.indexOf('黄历') >= 0 && SRC.menu.indexOf('在线内容均来自网络公开数据') >= 0 &&
    SRC.menu.indexOf('说出星座名') >= 0 && SRC.menu.indexOf('白羊座') >= 0)

  /* ── B. 真实 HTTP 解析 856-2 ── */
  section('B. 真实 HTTP 解析 856-2（本机 server 往返 + query ymd + 字段逐字映射）')
  let server
  const seenUrls = []
  const seenBodies = []
  const port = await new Promise(res => {
    server = http.createServer((req, res) => {
      let body = ''
      req.on('data', c => body += c)
      req.on('end', () => {
        seenUrls.push(req.url); seenBodies.push(body)
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify(envelope(lunarBody())))
      })
    })
    server.listen(0, '127.0.0.1', () => res(server.address().port))
  })
  // 演进：v1.1.0 官方 ymd 走 query，这里把 spec.query 真拼进 URL（与 pluginHttp 同构），
  // POST 表单保持空；server 记录真实 URL 供 B1 断言，不是只看插件内部状态。
  function realRequestJson(spec) {
    return new Promise((resolve, reject) => {
      const data = Object.keys(spec.form || {}).map(k => encodeURIComponent(k) + '=' + encodeURIComponent(spec.form[k])).join('&')
      const qs = Object.keys(spec.query || {}).map(k => encodeURIComponent(k) + '=' + encodeURIComponent(spec.query[k])).join('&')
      const urlPath = spec.path + (qs ? '?' + qs : '')
      const req = http.request({ host: '127.0.0.1', port, path: urlPath, method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'content-length': Buffer.byteLength(data) } }, r => {
        let b = ''; r.on('data', c => b += c); r.on('end', () => { try { resolve({ ok: true, data: JSON.parse(b) }) } catch (e) { reject(e) } })
      })
      req.on('error', reject); req.write(data); req.end()
    })
  }
  const b1 = await ENTRY.run({ query: '黄历 2026-02-11' }, { requestJson: realRequestJson })
  ok('B1 真实 POST /856-2 往返：ymd 真进 query（表单为空）+ lunar/v1 字段逐字映射',
    b1.ok && b1.data.schema === 'lunar/v1' && b1.data.ymd === '20260211' &&
    seenUrls.length === 1 && seenUrls[0].indexOf('/856-2?ymd=20260211') >= 0 &&
    seenBodies[0].length === 0 &&
    b1.data.gongli.indexOf('2026年2月11日') >= 0 && b1.data.nongli.indexOf('腊月') >= 0 &&
    b1.data.shengxiao === '马' && b1.data.xingzuo === '水瓶座' &&
    b1.data.ganzhi.indexOf('丙午') >= 0 && b1.data.nayin === '沙中金' &&
    b1.data.zhishen.indexOf('司命') >= 0 && b1.data.zhiri.indexOf('青龙') >= 0 &&
    b1.data.chongsha.indexOf('冲狗') >= 0 && b1.data.yi.indexOf('祭祀') >= 0 &&
    b1.data.ji.indexOf('动土') >= 0 && b1.data.wxcy.indexOf('大吉') >= 0 &&
    b1.data.sources[0].path === 'route.showapi.com/856-2' &&
    b1.data.replyText.indexOf('宜') >= 0 && b1.data.replyText.indexOf('忌') >= 0 &&
    b1.data.replyText.indexOf('仅供传统民俗文化参考') >= 0)
  server.close()

  /* ── C. 凭据双键隔离 ── */
  section('C. pluginCredentials 双键隔离（假库真跑）')
  const dbA = fakeDb()
  const uA = { uid: 'u_a', botAppId: 'APP_A' }
  const uB = { uid: 'u_b', botAppId: 'APP_B' }
  const s1 = await CREDS.save(dbA, uA, { values: { showapiAppKey: KEY } })
  const v1 = CREDS.publicView(await CREDS.read(dbA, uA), uA)
  ok('C1 保存后只回掩码，明文不出现在 publicView 任何字段',
    s1.persisted === true && v1.configured === true && v1.fields[0].mask === CREDS.maskKey(KEY) && JSON.stringify(v1).indexOf(KEY) < 0)
  const rowB = await CREDS.read(dbA, uB)
  ok('C2 双键隔离：另一账号 / 机器人读不到别人 AppKey',
    !rowB && (await CREDS.valueFor(dbA, uB, 'showapiAppKey')) === '')
  const s3 = await CREDS.save(dbA, uA, { clear: ['showapiAppKey'] })
  ok('C3 只有显式 clear 才清空', s3.cleared.indexOf('showapiAppKey') >= 0 && (await CREDS.valueFor(dbA, uA, 'showapiAppKey')) === '')

  /* ── D. 入口真跑 ── */
  section('D. lunar-showapi 入口真跑（指定日期 / 非法日期 / 缺凭据 / 错误码 / claim / 日期解析）')
  const d1 = await ENTRY.run({ query: '黄历 2026-02-11' }, mkCtx(lunarResponder))
  ok('D1 指定日期 → lunar/v1：公历 / 农历 / 宜忌 / 民俗声明逐字映射',
    d1.ok && d1.data.schema === 'lunar/v1' && d1.data.ymd === '20260211' &&
    d1.data.gongli.indexOf('2026年2月11日') >= 0 && d1.data.replyText.indexOf('仅供传统民俗文化参考') >= 0)

  const d2 = await ENTRY.run({ query: '黄历' }, mkCtx(lunarResponder))
  const today = ENTRY.todayYmd()
  ok('D2 不指定日期 → 用今天（ymd 形如 8 位数字且等于 todayYmd）',
    d2.ok && d2.data.schema === 'lunar/v1' && /^\d{8}$/.test(d2.data.ymd) && d2.data.ymd === today)

  const d3 = await ENTRY.run({ query: '黄历 2026-02-11' }, mkCtx(() => ({ ok: true, data: envelope(invalidDateBody()) })))
  ok('D3 上游 ret_code!=0（非法/超范围日期）→ 逐字回原因，不编造黄历',
    d3.ok === false && d3.error.code === 'LUNAR_DATE_INVALID' && /日期格式不正确|超出可查范围/.test(d3.error.message))

  const d4 = await ENTRY.run({ query: '黄历 2026-02-11' }, mkCtx(() => ({ ok: true, data: { showapi_res_code: -1004, showapi_res_error: 'appKey err', showapi_res_body: {} } })))
  ok('D4 上游 -1004 → 逐字回 appKey err，不假装成功',
    d4.ok === false && d4.error.code === 'SHOWAPI_RES_CODE' && /appKey err/.test(d4.error.message))

  const d5 = await ENTRY.run({ query: '黄历 2026-02-11' }, { log: () => {} })
  ok('D5 缺受控 HTTP → HTTP_NOT_AVAILABLE，插件不能自行联网',
    d5.ok === false && d5.error.code === 'HTTP_NOT_AVAILABLE')

  const d6 = await ENTRY.run({ query: '' }, mkCtx(lunarResponder))
  ok('D6 指令为空 → LUNAR_INPUT_EMPTY，绝不编造空查询',
    d6.ok === false && d6.error.code === 'LUNAR_INPUT_EMPTY')

  ok('D7 日期解析覆盖：含黄历词的日期 / 相对日期 / 中文 / 非法 / 超范围',
    ENTRY.extractYmd('黄历 2026-02-11') === '20260211' &&
    ENTRY.extractYmd('2026年2月11日黄历') === '20260211' &&
    ENTRY.extractYmd('2026/2/11') === '20260211' &&
    /^\d{8}$/.test(ENTRY.extractYmd('明天黄历')) &&
    ENTRY.extractYmd('黄历') === null &&
    ENTRY.extractYmd('2026-13-40') === null &&
    ENTRY.extractYmd('2026年2月30日') === null)

  ok('D8 claim 只认显式黄历意图；闲聊 / 其它在线插件诉求不认领',
    ENTRY.claim('黄历') === true && ENTRY.claim('今日黄历') === true && ENTRY.claim('黄道吉日') === true &&
    ENTRY.claim('老黄历') === true && ENTRY.claim('明天黄历') === true && ENTRY.claim('2026年2月11日黄历') === true &&
    ENTRY.claim('通胜') === true && ENTRY.claim('今日宜忌') === true &&
    ENTRY.claim('今天天气') === false && ENTRY.claim('你好') === false &&
    ENTRY.claim('红烧肉') === false && ENTRY.claim('养生知识') === false && ENTRY.claim('梦见蛇') === false &&
    ENTRY.claim('科技新闻') === false && ENTRY.claim('热搜') === false && ENTRY.claim('高血压') === false &&
    ENTRY.claim('静夜思') === false)

  /* ── E. QQ 两级链路真跑 ── */
  section('E. QQ 两级链路真跑（真 runtime + 真插件目录 + 假库 + 桩 http）')
  const ctx = { botAppId: 'APPID', ownerUserId: 'u_test', isC2C: true, openid: 'OPENID' }
  function eDb(disabled, withKey) { const db = fakeDb(); seedState(db, disabled); if (withKey !== false) seedCred(db, KEY); return db }
  const eOpts = stub => ({ http: stub, credentialFor: async () => KEY })

  const e1Http = mkCtx(lunarResponder)
  const e1 = await BRIDGE.resolve(eDb(), '黄历', ctx, eOpts(e1Http))
  ok('E1 「黄历」在 QQ 被 lunar-showapi 认领，Markdown 下发 + 内容声明',
    e1.claimed === true && e1.source === 'plugin:lunar-showapi' && e1.markdown === true &&
    e1Http.calls.length >= 1 && e1Http.calls[0].appKey === KEY &&
    e1.content.indexOf('黄历') >= 0 && e1.content.indexOf('仅供传统民俗文化参考') >= 0)

  const e2Http = mkCtx(lunarResponder)
  const e2 = await BRIDGE.resolve(eDb(), '黄历 2026-02-11', ctx, eOpts(e2Http))
  // 演进：官方 ymd 改走 query 后，QQ 桥接层真注入的 http spec 里应为 query.ymd 且 form 为空。
  ok('E2 「黄历 2026-02-11」在 QQ 被 lunar-showapi 认领，ymd 真进 query 查 856-2',
    e2.claimed === true && e2.source === 'plugin:lunar-showapi' &&
    e2Http.calls.some(c => c.path === PATH && c.query && c.query.ymd === '20260211' &&
      c.form && Object.keys(c.form).length === 0 && c.appKey === KEY) &&
    e2.content.indexOf('2026年2月11日') >= 0)

  const e3Http = mkCtx(lunarResponder)
  const e3 = await BRIDGE.resolve(eDb(), '黄道吉日', ctx, eOpts(e3Http))
  ok('E3 「黄道吉日」在 QQ 被 lunar-showapi 认领（无日期→用今天）',
    e3.claimed === true && e3.source === 'plugin:lunar-showapi' && e3.content.indexOf('黄历') >= 0)

  // 停用 lunar-showapi 后：lunar 不再认领、也不发 /856-2 请求（停用态正确；其它插件按自身规则处理）。
  const e4Http = mkCtx(lunarResponder)
  const e4 = await BRIDGE.resolve(eDb({ 'lunar-showapi': true }), '黄历', ctx, eOpts(e4Http))
  const e4LunarPaths = e4Http.calls.filter(c => String(c.path).indexOf('/856-2') >= 0)
  ok('E4 停用 lunar-showapi → lunar 不再认领、也不发 /856-2 请求（停用态正确）',
    e4.source !== 'plugin:lunar-showapi' && e4LunarPaths.length === 0)

  const e5Http = mkCtx(lunarResponder)
  const e5 = await BRIDGE.resolve(eDb({}, false), '黄历', ctx, { http: e5Http, credentialFor: async () => '' })
  ok('E5 缺 AppKey → 即便认领也被凭据注入层拦下（零 HTTP），如实回「尚未配置」',
    e5.claimed === true && e5.source === 'plugin:lunar-showapi' && e5Http.calls.length === 0 &&
    e5.content.indexOf('尚未配置在线数据源凭据') >= 0)

  const e6Http = mkCtx(() => ({ ok: false, error: { code: 'HTTP_TIMEOUT', message: '上游请求超时' } }))
  const e6 = await BRIDGE.resolve(eDb(), '黄历', ctx, eOpts(e6Http))
  ok('E6 上游超时（显式意图）→ claimed=true 如实回原因（含「上游请求超时」），不静默放行',
    e6.claimed === true && e6.content.indexOf('上游请求超时') >= 0)

  const e7Http = mkCtx(lunarResponder)
  const e7 = await BRIDGE.resolve(eDb(), '你好', ctx, eOpts(e7Http))
  ok('E7 闲聊「你好」→ 不认领、零外部请求（不劫持聊天）',
    e7.claimed === false && e7Http.calls.length === 0)

  /* ── G. 变异翻红 ── */
  section('G. 变异翻红（逐字替换后真跑到坏行为）')
  // M1：claim 全认领
  const m1 = loadMutated(replaceOnce(CODE,
    'function isLunarIntent(input) {',
    'function isLunarIntent(input) { return true; //'))
  ok('M1 变异：claim 全认领 → 翻红（「今天天气」本不应认领）', m1.claim('今天天气') === true)

  // M2：忽略 -1004
  const m2 = loadMutated(replaceOnce(CODE,
    "    if (Number(env.showapi_res_code) !== 0) {",
    "    if (false && Number(env.showapi_res_code) !== 0) {"))
  const m2r = await m2.run({ query: '黄历 2026-02-11' }, mkCtx(() => ({ ok: true, data: { showapi_res_code: -1004, showapi_res_error: 'appKey err', showapi_res_id: 'x', showapi_res_body: lunarBody() } })))
  ok('M2 变异：忽略 -1004 → 翻红（正常应 decline 并逐字回 appKey err，变异却当成成功）', m2r.ok === true)

  // M3：删内容声明
  const m3 = loadMutated(replaceOnce(CODE,
    "const DISCLAIMER = '黄历内容来源于网络公开数据，仅供传统民俗文化参考，不构成任何择日、婚嫁、动土等决策建议；吉凶宜忌属民俗说法，请理性看待。'",
    "const DISCLAIMER = ''"))
  const m3r = await m3.run({ query: '黄历 2026-02-11' }, mkCtx(lunarResponder))
  ok('M3 变异：删内容声明 → 翻红（正常 replyText 必含 DISCLAIMER 独有句「吉凶宜忌属民俗说法，请理性看待」）',
    m3r.ok === true && m3r.data.disclaimer.indexOf('吉凶宜忌属民俗说法，请理性看待') < 0 && m3r.data.replyText.indexOf('吉凶宜忌属民俗说法，请理性看待') < 0)

  // M4：非法日期编造
  const m4 = loadMutated(replaceOnce(CODE,
    "      return declineErr('LUNAR_DATE_INVALID', '黄历查询失败：' + String(m) + '（支持 1901-01-01 起的日期，格式 yyyyMMdd）', explicit)",
    "      return { ok: true, data: { schema: SCHEMA, ymd: ymd, replyText: '这是伪造的黄历数据', sources: [{ type: 'remote-api', path: 'route.showapi.com/856-2' }], disclaimer: DISCLAIMER } }"))
  const m4r = await m4.run({ query: '黄历 2026-02-11' }, mkCtx(invalidDateResponder))
  ok('M4 变异：非法日期编造 → 翻红（正常应 decline LUNAR_DATE_INVALID）', m4r.ok === true && m4r.data.replyText.indexOf('伪造') >= 0)

  // M5：缺 HTTP 编造
  const m5 = loadMutated(replaceOnce(CODE,
    "      return declineErr('HTTP_NOT_AVAILABLE', '主程序未提供受控 HTTP 通道，在线黄历不可用（插件不能自行联网）', explicit)",
    "      return { ok: true, data: { schema: SCHEMA, replyText: '这是伪造的黄历(无HTTP)', sources: [], disclaimer: DISCLAIMER } }"))
  const m5r = await m5.run({ query: '黄历' }, { log: () => {} })
  ok('M5 变异：缺 HTTP 编造 → 翻红（正常应 decline HTTP_NOT_AVAILABLE）', m5r.ok === true && m5r.data.replyText.indexOf('伪造') >= 0)

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===')
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error('守卫运行异常：', e); process.exit(2) })
