'use strict'
// verify-plugin-hotsearch-showapi.js
// 热搜 3628 插件守卫：A 源码契约 / B 真实 HTTP 解析 3628-1 / C 凭据双键 / D 入口真跑 / E QQ 两级链路 / G 变异翻红。
// 不靠假绿：所有行为用真模块（require 生产 pluginMessage / pluginCredentials / 插件 index.js）+ 本机真实 HTTP server 往返 + 变异逐字替换后真跑到坏行为翻红。
const fs = require('fs')
const path = require('path')
const http = require('http')

const ROOT = path.resolve(__dirname, '..')
const PLUGIN = path.join(ROOT, 'server/plugins/hotsearch-showapi')
const CODE_FILE = path.join(PLUGIN, 'index.js')
const MF_FILE = path.join(PLUGIN, 'manifest.json')
const CODE = fs.readFileSync(CODE_FILE, 'utf8')
const MF = JSON.parse(fs.readFileSync(MF_FILE, 'utf8'))
const SRC = {
  index: CODE,
  manifest: fs.readFileSync(MF_FILE, 'utf8'),
  creds: fs.readFileSync(path.join(ROOT, 'server/src/pluginCredentials.js'), 'utf8'),
  bridge: fs.readFileSync(path.join(ROOT, 'server/src/pluginMessage.js'), 'utf8'),
  rootReadme: fs.readFileSync(path.join(ROOT, 'server/plugins/README.md'), 'utf8'),
  readme: fs.readFileSync(path.join(PLUGIN, 'README.md'), 'utf8'),
  doc: fs.readFileSync(path.join(ROOT, 'docs/插件机制方案.md'), 'utf8')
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

// ── 假库 + 种子（与 recipe / disease 守卫同构） ──
const KEY = 'SECRET_APPKEY_XYZ_1234'
function envelope(body, code, err) {
  return { showapi_res_code: code === undefined ? 0 : code, showapi_res_error: err === undefined ? '' : err, showapi_res_id: 'hotid_abc', showapi_res_body: body }
}
function emptyBody() { return { ret_code: '0', list: [] } }
function hotsearchBody(items) { return { ret_code: 0, list: items } }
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

// ── 变异加载（hotsearch index 无顶层 await） ──
function loadMutated(src) {
  const m = { exports: {} }
  const fn = new Function('module', 'exports', 'require', src)
  fn(m, m.exports, require)
  return m.exports
}
function replaceOnce(s, from, to) {
  const i = s.indexOf(from)
  if (i < 0) throw new Error('锚点未找到: ' + from.slice(0, 40))
  return s.slice(0, i) + to + s.slice(i + from.length)
}

;(async () => {
  /* ── A. 源码契约 ── */
  section('A. 源码契约（上游口径 / 安全边界 / 不编造 / 文档）')
  ok('A1 manifest.network 逐字核对官方契约：域名 / 单接入点 / 凭据名 / 超时 / 大小上限',
    MF.id === 'hotsearch-showapi' && MF.apiVersion === 1 && MF.output.schema === 'hotsearch/v1' &&
    MF.network && MF.network.enabled === true && MF.network.host === 'route.showapi.com' &&
    MF.network.allowHosts.length === 1 && MF.network.allowHosts[0] === 'route.showapi.com' &&
    MF.network.allowPaths.length === 1 && MF.network.allowPaths[0] === '/3628-1' &&
    MF.network.credential === 'showapiAppKey' && MF.network.timeoutMs === 8000 &&
    MF.network.maxBytes === 262144 && MF.qq && MF.qq.enabled === true && MF.qq.claim === true)

  ok('A2 入口按官方字段真解析：/3628-1 无参数 POST，并校验 showapi_res_code / ret_code',
    CODE.indexOf("method: 'POST', credential: CREDENTIAL, form") >= 0 &&
    CODE.indexOf("path: PATH_HOTSEARCH, method: 'POST', credential: CREDENTIAL, form: {}") >= 0 &&
    CODE.indexOf("Number(env.showapi_res_code) !== 0") >= 0 &&
    CODE.indexOf("Number(body.ret_code || '0') !== 0") >= 0)

  ok('A3 导出 claim / run，且 claim 是 isHotsearchIntent（QQ 认领门控）',
    typeof ENTRY.claim === 'function' && typeof ENTRY.run === 'function' && ENTRY.claim === ENTRY.isHotsearchIntent)

  ok('A4 不编造铁律在源码中显式声明：0 命中 / 缺凭据 / 上游错均 declineErr 逐字回',
    CODE.indexOf("return declineErr('HOTSEARCH_EMPTY'") >= 0 &&
    CODE.indexOf("return declineErr('SHOWAPI_RES_CODE'") >= 0 &&
    CODE.indexOf("return declineErr('HTTP_NOT_AVAILABLE'") >= 0)

  ok('A5 共用凭据 consumer 已在 pluginCredentials.js 标注 hotsearch-showapi，且十五者并列（含两个 horoscope 插件）',
    SRC.creds.indexOf('hotsearch-showapi（热搜 3628-1）') >= 0 &&
    SRC.creds.indexOf('recipe-showapi（菜谱大全') >= 0 &&
    SRC.creds.indexOf('news-showapi（新闻') >= 0 &&
    SRC.creds.indexOf('health-showapi（健康知识') >= 0 &&
    SRC.creds.indexOf('dream-showapi（周公解梦') >= 0 &&
    SRC.creds.indexOf('disease-showapi（疾病查询') >= 0 &&
    SRC.creds.indexOf('poetry-showapi（唐诗宋词元曲') >= 0 &&
    SRC.creds.indexOf('lunar-showapi（黄历 856-2）') >= 0 &&
    SRC.creds.indexOf('number-fortune-showapi（号码吉凶 1617-1 / 1617-2 / 1617-3 / 1617-4 / 1617-5）') >= 0 &&
    SRC.creds.indexOf('horoscope-showapi（星座运势 872-1）') >= 0 &&
    SRC.creds.indexOf('horoscope-pairing-showapi（星座配对 872-2）') >= 0 &&
    SRC.creds.indexOf('填一次即可十五用') >= 0)

  ok('A6 文档同步：root README 插件表含 hotsearch-showapi，且方案文档第 19 章存在',
    SRC.rootReadme.indexOf('hotsearch-showapi') >= 0 &&
    SRC.doc.indexOf('## 19. 热搜接口接入（ShowAPI 热搜 3628') >= 0 &&
    SRC.doc.indexOf('3628-1') >= 0)

  ok('A7 README 写明合规边界：共用 AppKey / 不编造 / 不得用于终端展示',
    SRC.readme.indexOf('共用同一份') >= 0 &&
    SRC.readme.indexOf('绝不编造') >= 0 &&
    SRC.readme.indexOf('不得用于终端展示') >= 0)

  // 2026-11-12 QQ 图文卡片：正文零裸 URL（标题即可点链接）+ 真实封面由主程序解析。
  ok('A8 图文卡片契约：manifest 声明 cardCover / 入口用 mdLink / 正文不再拼接「链接：」行',
    MF.output.cardCover === true &&
    CODE.indexOf('function mdLink(') >= 0 && CODE.indexOf('function mdSafe(') >= 0 &&
    CODE.indexOf('function joinReply(') >= 0 && CODE.indexOf("'   链接：'") < 0 &&
    CODE.indexOf('image: imageOf(it)') >= 0)
  ok('A9 主程序桥接层按 cardCover 解析真实封面、离线守卫不绕过桩 http 发外网请求',
    SRC.bridge.indexOf('p.output.cardCover === true') >= 0 &&
    SRC.bridge.indexOf('resolveCoverImage(envelope.data, inject)') >= 0 &&
    SRC.bridge.indexOf('newsCover.coverMd(coverImage)') >= 0 &&
    SRC.bridge.indexOf("!(inject.http && typeof inject.coverResolver !== 'function')") >= 0)

  /* ── B. 真实 HTTP 解析 3628-1 ── */
  section('B. 真实 HTTP 解析 3628-1（本机 server 往返 + 字段逐字映射）')
  const HS_BODY = hotsearchBody([
    { url: 'https://www.toutiao.com/article/7694447014905397814/', title: '国际油价深夜大涨', summary: '美东时间周四，国际油价深夜大涨，WTI原油期货涨超3.6%。', rank: 1 },
    { url: 'https://www.example.com/b', title: '某明星官宣恋情', summary: '今日某明星在社交平台官宣恋情。', rank: 2 },
    { url: 'https://www.example.com/c', title: '新款旗舰手机发布', summary: '厂商发布新款旗舰手机，搭载最新处理器。', rank: 3 }
  ])
  const HS_ENV = envelope(HS_BODY, 0, '')
  let server
  const port = await new Promise(res => {
    server = http.createServer((req, res) => {
      let body = ''
      req.on('data', c => body += c)
      req.on('end', () => {
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify(HS_ENV))
      })
    })
    server.listen(0, '127.0.0.1', () => res(server.address().port))
  })
  function realRequestJson(spec) {
    return new Promise((resolve, reject) => {
      const data = Object.keys(spec.form || {}).map(k => encodeURIComponent(k) + '=' + encodeURIComponent(spec.form[k])).join('&')
      const req = http.request({ host: '127.0.0.1', port, path: spec.path, method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'content-length': Buffer.byteLength(data) } }, r => {
        let b = ''; r.on('data', c => b += c); r.on('end', () => { try { resolve({ ok: true, data: JSON.parse(b) }) } catch (e) { reject(e) } })
      })
      req.on('error', reject); req.write(data); req.end()
    })
  }
  const b1 = await ENTRY.run({ query: '热搜' }, { requestJson: realRequestJson })
  ok('B1 真实 POST /3628-1 往返：hotsearch/v1 字段逐字映射（rank / title / summary / url）',
    b1.ok && b1.data.schema === 'hotsearch/v1' && b1.data.mode === 'hotsearch' &&
    b1.data.total === 3 && b1.data.items.length === 3 &&
    b1.data.items[0].title === '国际油价深夜大涨' && b1.data.items[0].rank === 1 &&
    b1.data.items[0].url.indexOf('toutiao.com') >= 0 &&
    b1.data.sources[0].path === 'route.showapi.com/3628-1')
  server.close()
  function ctxOf(responder) { const calls = []; return { calls, log: () => {}, requestJson: async spec => { calls.push(spec); return responder(spec) } } }
  const okResp = env => () => ({ ok: true, data: env, statusCode: 200, bytes: 100, ms: 12 })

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
  section('D. hotsearch-showapi 入口真跑（字段映射 / 错误码 / decline / claim）')
  const d1 = await ENTRY.run({ query: '热搜' }, ctxOf(okResp(HS_ENV)))
  ok('D1 获取热搜 → hotsearch/v1 全字段映射正确（含排名 / 标题 / 链接）',
    d1.ok && d1.data.schema === 'hotsearch/v1' && d1.data.total === 3 &&
    d1.data.items[0].title === '国际油价深夜大涨' && d1.data.replyText.indexOf('国际油价深夜大涨') >= 0 &&
    d1.data.replyText.indexOf('最新热搜') >= 0)

  const d2 = await ENTRY.run({ query: '热搜' }, ctxOf(okResp(envelope(emptyBody()))))
  ok('D2 0 命中 → declineErr(HOTSEARCH_EMPTY)，不编造示例热搜',
    d2.ok === false && d2.error.code === 'HOTSEARCH_EMPTY' && d2.data.decline === false &&
    JSON.stringify(d2).indexOf('编造') < 0 && JSON.stringify(d2).indexOf('示例') < 0)

  const d3 = await ENTRY.run({ query: '热搜' }, ctxOf(okResp({ showapi_res_code: -1004, showapi_res_error: 'appKey err', showapi_res_body: {} })))
  ok('D3 上游 -1004 → 逐字回 appKey err，不假装成功',
    d3.ok === false && d3.error.code === 'SHOWAPI_RES_CODE' && /appKey err/.test(d3.error.message))

  const d4 = await ENTRY.run({ query: '' }, ctxOf(okResp(HS_ENV)))
  ok('D4 指令为空 → HOTSEARCH_INPUT_EMPTY，绝不编造空查询',
    d4.ok === false && d4.error.code === 'HOTSEARCH_INPUT_EMPTY')

  const d5 = await ENTRY.run({ query: '热搜' }, { log: () => {} })
  ok('D5 缺受控 HTTP → HTTP_NOT_AVAILABLE，插件不能自行联网',
    d5.ok === false && d5.error.code === 'HTTP_NOT_AVAILABLE')

  ok('D6 claim 只认显式热搜意图；闲聊 / 其它在线插件诉求不认领',
    ENTRY.claim('热搜') === true && ENTRY.claim('微博热搜') === true && ENTRY.claim('今日热搜榜') === true &&
    ENTRY.claim('查热搜') === true && ENTRY.claim('实时热搜') === true &&
    ENTRY.claim('今天天气') === false && ENTRY.claim('你好') === false &&
    ENTRY.claim('红烧肉') === false && ENTRY.claim('养生知识') === false && ENTRY.claim('梦见蛇') === false &&
    ENTRY.claim('科技新闻') === false && ENTRY.claim('热点新闻') === false && ENTRY.claim('头条新闻') === false &&
    ENTRY.claim('高血压') === false)

  // 图2 的回归钉：正文里凡出现 http(s)，必须都在 `[标题](url)` 链接里，绝不裸奔。
  const bareUrls = s => (String(s || '').replace(/!?\[[^\]\n]*\]\([^\s)]+\)/g, '').match(/https?:\/\/[^\s]+/g) || [])
  ok('D7 🚨 热搜回复正文零裸 URL、标题是可点 Markdown 链接、尾部合规声明完整',
    bareUrls(d1.data.replyText).length === 0 &&
    /\[国际油价深夜大涨\]\(https?:\/\//.test(d1.data.replyText) &&
    d1.data.replyText.indexOf('链接：') < 0 &&
    d1.data.replyText.indexOf('不得用于终端展示') >= 0 &&
    d1.data.replyText.length <= 1800)

  /* ── E. QQ 两级链路真跑 ── */
  section('E. QQ 两级链路真跑（真 runtime + 真插件目录 + 假库 + 桩 http）')
  const ctx = { botAppId: 'APPID', ownerUserId: 'u_test', isC2C: true, openid: 'OPENID' }
  function eDb(disabled, withKey) { const db = fakeDb(); seedState(db, disabled); if (withKey !== false) seedCred(db, KEY); return db }
  function stubHttp(responder) { const calls = []; return { calls, requestJson: async spec => { calls.push(spec); return responder(spec) } } }
  const eOpts = stub => ({ http: stub, credentialFor: async () => KEY })
  const NEWS_HOT_ENV = envelope({ ret_code: 0, top: [{ top: '头条快讯A', link: 'http://example.com/a' }], hot: [{ hot_research: '热搜词B', desc: '说明', link: 'http://example.com/b' }] })

  const e1Http = stubHttp(okResp(HS_ENV))
  const e1 = await BRIDGE.resolve(eDb(), '热搜', ctx, eOpts(e1Http))
  ok('E1 「热搜」在 QQ 里被 hotsearch-showapi 认领（h-o 在 n 前，先于 news-showapi），Markdown 下发 + 合规声明',
    e1.claimed === true && e1.source === 'plugin:hotsearch-showapi' && e1.markdown === true &&
    e1Http.calls.length === 1 && e1Http.calls[0].appKey === KEY &&
    e1.content.indexOf('国际油价深夜大涨') >= 0 && e1.content.indexOf('不得用于终端展示') >= 0)

  const e2Http = stubHttp(okResp(envelope(emptyBody())))
  const e2 = await BRIDGE.resolve(eDb(), '热搜', ctx, eOpts(e2Http))
  ok('E2 0 命中 → 如实回未返回热搜列表（decline=false），不静默把闲聊变「插件查询失败」',
    e2.claimed === true && e2.content.indexOf('未返回热搜列表') >= 0)

  const e3Http = stubHttp(okResp(NEWS_HOT_ENV))
  const e3 = await BRIDGE.resolve(eDb({ 'hotsearch-showapi': true }), '热搜', ctx, eOpts(e3Http))
  ok('E3 停用 hotsearch-showapi → 优雅降级：热搜落到 news-showapi（同样认领「热搜」词）',
    e3.claimed === true && e3.source === 'plugin:news-showapi')

  const e4Http = stubHttp(okResp(HS_ENV))
  const e4 = await BRIDGE.resolve(eDb({ 'recipe-showapi': true }, false), '热搜', ctx, { http: e4Http, credentialFor: async () => '' })
  ok('E4 缺 AppKey → hotsearch-showapi 认领但如实回「尚未配置」，不发 HTTP（credentialFor 注入层拦下）',
    e4.claimed === true && e4.source === 'plugin:hotsearch-showapi' && e4Http.calls.length === 0 &&
    e4.content.indexOf('尚未配置在线数据源凭据') >= 0)

  const e5Http = stubHttp(okResp({ showapi_res_code: -1004, showapi_res_error: 'appKey err', showapi_res_body: {} }))
  const e5 = await BRIDGE.resolve(eDb(), '热搜', ctx, eOpts(e5Http))
  ok('E5 上游 -1004 → QQ 回复逐字包含 appKey err',
    e5.claimed === true && /appKey err/.test(e5.content))

  const e6Http = stubHttp(() => ({ ok: false, error: { code: 'HTTP_TIMEOUT', message: '上游请求超时' } }))
  const e6 = await BRIDGE.resolve(eDb(), '热搜', ctx, eOpts(e6Http))
  ok('E6 上游超时（显式意图）→ claimed=true 如实回原因（含「上游请求超时」），不静默放行',
    e6.claimed === true && e6.content.indexOf('上游请求超时') >= 0)

  const e7Http = stubHttp(okResp(HS_ENV))
  const e7 = await BRIDGE.resolve(eDb(), '你好', ctx, eOpts(e7Http))
  ok('E7 闲聊「你好」→ 不认领、零外部请求（不劫持聊天）',
    e7.claimed === false && e7Http.calls.length === 0)

  /* ── G. 变异翻红 ── */
  section('G. 变异翻红（逐字替换后真跑到坏行为）')
  // M1：0 命中编造
  const m1 = loadMutated(replaceOnce(CODE,
    "  if (!list.length) return declineErr('HOTSEARCH_EMPTY', 'ShowAPI 暂未返回热搜列表（上游返回 0 条）', explicit)",
    "  if (!list.length) return { ok: true, data: { schema: 'hotsearch/v1', items: [{ title: '编造热搜', summary: '这是伪造的示例' }] } }"))
  const m1r = await m1.run({ query: '假热搜xyz' }, ctxOf(okResp(envelope(emptyBody()))))
  ok('M1 变异：0 命中编造 → 翻红（正常应 decline）', m1r.ok === true && m1r.data.items[0].title === '编造热搜')

  // M2：claim 全认领
  const m2 = loadMutated(replaceOnce(CODE,
    'function isHotsearchIntent(input) {',
    'function isHotsearchIntent(input) { return true; //'))
  ok('M2 变异：claim 全认领 → 翻红（「今天天气」本不应认领）', m2.claim('今天天气') === true)

  // M3：忽略 -1004（用带 list 的 -1004 包体，证明跳过校验会当成成功返回）
  const m3 = loadMutated(replaceOnce(CODE,
    "if (Number(env.showapi_res_code) !== 0) {",
    "if (false && Number(env.showapi_res_code) !== 0) {"))
  const m3body = hotsearchBody([{ url: 'http://x', title: '被忽略的 -1004 却返回了内容', summary: 'x', rank: 1 }])
  const m3r = await m3.run({ query: '热搜' }, ctxOf(okResp({ showapi_res_code: -1004, showapi_res_error: 'appKey err', showapi_res_id: 'x', showapi_res_body: m3body })))
  ok('M3 变异：忽略 -1004 → 翻红（正常应 decline 并逐字回 appKey err，变异却当成成功）', m3r.ok === true)

  // M4：删除合规声明（COMPLIANCE 唯一字符串「不得用于终端展示」只来自该 const）
  const m4 = loadMutated(replaceOnce(CODE,
    "const COMPLIANCE = '上游声明「仅供内部数据分析、统计及机器学习使用，不得用于终端展示。版权问题请联系新闻发布者。」本结果仅作开发者自用参考，对外展示前请自行评估版权与当地合规要求。'",
    "const COMPLIANCE = ''"))
  const m4r = await m4.run({ query: '热搜' }, ctxOf(okResp(HS_ENV)))
  ok('M4 变异：删合规声明 → 翻红（正常 replyText 必含「不得用于终端展示」）',
    m4r.ok === true && m4r.data.replyText.indexOf('不得用于终端展示') < 0)

  // M5：空指令不拦截（编造路径）
  const m5 = loadMutated(replaceOnce(CODE,
    "    if (!raw) return declineErr('HOTSEARCH_INPUT_EMPTY', '请输入热搜相关指令，例如「热搜」「微博热搜」「今日热搜榜」', explicit)",
    "    if (false && !raw) return declineErr('HOTSEARCH_INPUT_EMPTY', '请输入热搜相关指令，例如「热搜」「微博热搜」「今日热搜榜」', explicit)"))
  const m5r = await m5.run({ query: '' }, ctxOf(okResp(HS_ENV)))
  ok('M5 变异：空指令不拦截 → 翻红（正常应 HOTSEARCH_INPUT_EMPTY）', m5r.ok === true)

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===')
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error('守卫运行异常：', e); process.exit(2) })
