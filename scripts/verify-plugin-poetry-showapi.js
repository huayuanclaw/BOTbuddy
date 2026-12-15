'use strict'
// verify-plugin-poetry-showapi.js
// 唐诗宋词元曲 1620 插件守卫：A 源码契约 / B 真实 HTTP 解析 1620-3/4/5 / C 凭据双键 / D 入口真跑 / E QQ 两级链路 / G 变异翻红。
// 不靠假绿：所有行为用真模块（require 生产 pluginMessage / pluginCredentials / 插件 index.js）+ 本机真实 HTTP server 往返 + 变异逐字替换后真跑到坏行为翻红。
const fs = require('fs')
const path = require('path')
const http = require('http')

const ROOT = path.resolve(__dirname, '..')
const PLUGIN = path.join(ROOT, 'server/plugins/poetry-showapi')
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
const P_DYN = ENTRY.PATH_DYNASTIES, P_POET = ENTRY.PATH_POETS, P_POEM = ENTRY.PATH_POEMS

// ── 假库 + 种子（与 recipe / disease / hotsearch 守卫同构） ──
const KEY = 'SECRET_APPKEY_XYZ_1234'
function envelope(body, code, err) {
  return { showapi_res_code: code === undefined ? 0 : code, showapi_res_error: err === undefined ? '' : err, showapi_res_id: 'poeid_abc', showapi_res_body: body }
}
function dynastyBody() {
  return { ret_code: '0', remark: '查询成功!', dynastyInfo: [
    { dynastyId: '5b1de349cbf6a77b365977e8', dynasty: '唐代' },
    { dynastyId: '5b1de348cbf6a77b365977e5', dynasty: '宋代' },
    { dynastyId: '5b1dee9ccbf697031f6e0e8f', dynasty: '元代' }
  ] }
}
function poetBody() {
  return { ret_code: '0', remark: '查询成功!', allPages: 1, currentPage: 1, allNum: 2, maxResult: 2, poetInfo: [
    { poet: '李白', poetId: 'poet_libai', dynasty: '唐代', dynastyId: '5b1de349cbf6a77b365977e8', biography: '李白（701—762），字太白，号青莲居士，唐代伟大的浪漫主义诗人。' },
    { poet: '杜甫', poetId: 'poet_dufu', dynasty: '唐代', dynastyId: '5b1de349cbf6a77b365977e8', biography: '杜甫（712—770），字子美，唐代现实主义诗人。' }
  ] }
}
function poemBody(title) {
  return { ret_code: '0', remark: '查询成功!', poemInfo: [
    { title: title || '静夜思', dynasty: '唐代', dynastyId: '5b1de349cbf6a77b365977e8', poemId: 'poem_jys', poetId: 'poet_libai', poet: '李白', contentlist: [
      { original: '床前明月光，疑是地上霜。举头望明月，低头思故乡。', translation: '明亮的月光洒在床前，好像地上泛起了一层霜。', annotation: '此诗写客居他乡者望月思乡之情。' }
    ] }
  ] }
}
function emptyPoemBody() { return { ret_code: '0', remark: '查询成功!', poemInfo: [] } }
// 诗词名查询返回 0 条（用于测试 0 命中 decline，不编造）
function emptyPoemResponder(spec) {
  if (spec.path === P_DYN) return { ok: true, data: envelope(dynastyBody()), statusCode: 200, bytes: 100, ms: 12 }
  if (spec.path === P_POET) return { ok: true, data: envelope(poetBody()), statusCode: 200, bytes: 100, ms: 12 }
  if (spec.path === P_POEM) return { ok: true, data: envelope(emptyPoemBody()), statusCode: 200, bytes: 100, ms: 12 }
  return { ok: true, data: envelope({ ret_code: '0' }), statusCode: 200, bytes: 100, ms: 12 }
}

// 路径感知 responder（顺序调用的每个接入点返回对应信封）
function poetryResponder(spec) {
  if (spec.path === P_DYN) return { ok: true, data: envelope(dynastyBody()), statusCode: 200, bytes: 100, ms: 12 }
  if (spec.path === P_POET) return { ok: true, data: envelope(poetBody()), statusCode: 200, bytes: 100, ms: 12 }
  if (spec.path === P_POEM) return { ok: true, data: envelope(poemBody(spec.form && spec.form.title)), statusCode: 200, bytes: 100, ms: 12 }
  return { ok: true, data: envelope({ ret_code: '0' }), statusCode: 200, bytes: 100, ms: 12 }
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

// ── 变异加载（poetry index 无顶层 await） ──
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
  ok('A1 manifest.network 逐字核对官方契约：域名 / 三接入点 / 凭据名 / 超时 / 大小上限',
    MF.id === 'poetry-showapi' && MF.apiVersion === 1 && MF.output.schema === 'poetry/v1' &&
    MF.network && MF.network.enabled === true && MF.network.host === 'route.showapi.com' &&
    MF.network.allowHosts.length === 1 && MF.network.allowHosts[0] === 'route.showapi.com' &&
    MF.network.allowPaths.length === 3 && MF.network.allowPaths.indexOf('/1620-3') >= 0 &&
    MF.network.allowPaths.indexOf('/1620-4') >= 0 && MF.network.allowPaths.indexOf('/1620-5') >= 0 &&
    MF.network.credential === 'showapiAppKey' && MF.network.timeoutMs === 8000 &&
    MF.network.maxBytes === 262144 && MF.qq && MF.qq.enabled === true && MF.qq.claim === true)

  ok('A2 入口按官方字段真解析：三接入点 POST + 表单，并校验 showapi_res_code / ret_code',
    CODE.indexOf("method: 'POST', credential: CREDENTIAL, form") >= 0 &&
    CODE.indexOf('callShowApi(ctx, PATH_DYNASTIES, {}, explicit)') >= 0 &&
    CODE.indexOf('callShowApi(ctx, PATH_POETS,') >= 0 &&
    CODE.indexOf('callShowApi(ctx, PATH_POEMS,') >= 0 &&
    CODE.indexOf("Number(env.showapi_res_code) !== 0") >= 0 &&
    CODE.indexOf("Number(body.ret_code || '0') !== 0") >= 0)

  ok('A3 导出 claim / run，且 claim 是 isPoetryIntent（QQ 认领门控）',
    typeof ENTRY.claim === 'function' && typeof ENTRY.run === 'function' && ENTRY.claim === ENTRY.isPoetryIntent)

  ok('A4 不编造铁律在源码中显式声明：0 命中 / 缺凭据 / 上游错均 declineErr 逐字回',
    CODE.indexOf("return declineErr('POEM_NOT_FOUND'") >= 0 &&
    CODE.indexOf("return declineErr('SHOWAPI_RES_CODE'") >= 0 &&
    CODE.indexOf("return declineErr('HTTP_NOT_AVAILABLE'") >= 0)

  ok('A5 共用凭据 consumer 已在 pluginCredentials.js 标注 poetry-showapi，且十五者并列（含两个 horoscope 插件）',
    SRC.creds.indexOf('poetry-showapi（唐诗宋词元曲 1620-3 / 1620-4 / 1620-5）') >= 0 &&
    SRC.creds.indexOf('recipe-showapi（菜谱大全') >= 0 &&
    SRC.creds.indexOf('news-showapi（新闻') >= 0 &&
    SRC.creds.indexOf('health-showapi（健康知识') >= 0 &&
    SRC.creds.indexOf('dream-showapi（周公解梦') >= 0 &&
    SRC.creds.indexOf('disease-showapi（疾病查询') >= 0 &&
    SRC.creds.indexOf('hotsearch-showapi（热搜 3628-1）') >= 0 &&
    SRC.creds.indexOf('lunar-showapi（黄历 856-2）') >= 0 &&
    SRC.creds.indexOf('number-fortune-showapi（号码吉凶 1617-1 / 1617-2 / 1617-3 / 1617-4 / 1617-5）') >= 0 &&
    SRC.creds.indexOf('horoscope-showapi（星座运势 872-1）') >= 0 &&
    SRC.creds.indexOf('horoscope-pairing-showapi（星座配对 872-2）') >= 0 &&
    SRC.creds.indexOf('填一次即可十五用') >= 0)

  ok('A6 文档同步：root README 插件表含 poetry-showapi，且方案文档第 20 章存在',
    SRC.rootReadme.indexOf('poetry-showapi') >= 0 &&
    SRC.doc.indexOf('## 20. 唐诗宋词元曲接口接入（ShowAPI 1620') >= 0 &&
    SRC.doc.indexOf('1620-3') >= 0 && SRC.doc.indexOf('1620-4') >= 0 && SRC.doc.indexOf('1620-5') >= 0)

  ok('A7 README 写明合规边界：共用 AppKey / 绝不编造 / 内容声明',
    SRC.readme.indexOf('共用同一份') >= 0 &&
    SRC.readme.indexOf('绝不编造') >= 0 &&
    SRC.readme.indexOf('仅供学习赏析') >= 0)

  /* ── B. 真实 HTTP 解析 1620-3 / 1620-4 / 1620-5 ── */
  section('B. 真实 HTTP 解析 1620-3 / 1620-4 / 1620-5（本机 server 往返 + 字段逐字映射）')
  let server
  const port = await new Promise(res => {
    server = http.createServer((req, res) => {
      let body = ''
      req.on('data', c => body += c)
      req.on('end', () => {
        let env
        if (req.url.indexOf('/1620-3') >= 0) env = envelope(dynastyBody())
        else if (req.url.indexOf('/1620-4') >= 0) env = envelope(poetBody())
        else env = envelope(poemBody('静夜思'))
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify(env))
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
  const b1 = await ENTRY.run({ query: '静夜思' }, { requestJson: realRequestJson })
  ok('B1 真实 POST /1620-5 往返：poetry/v1 字段逐字映射（title / poet / original / translation / annotation）',
    b1.ok && b1.data.schema === 'poetry/v1' && b1.data.mode === 'poem' &&
    b1.data.poems.length === 1 && b1.data.poems[0].title === '静夜思' && b1.data.poems[0].poet === '李白' &&
    b1.data.poems[0].contentlist[0].original.indexOf('床前明月光') >= 0 &&
    b1.data.sources[0].path === 'route.showapi.com/1620-5')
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
  section('D. poetry-showapi 入口真跑（poem / poet / dynasty / overview / 错误码 / decline / claim）')
  const d1 = await ENTRY.run({ query: '静夜思' }, mkCtx(poetryResponder))
  ok('D1 诗词名 → poem 模式：原文 / 译文 / 注释逐字映射',
    d1.ok && d1.data.schema === 'poetry/v1' && d1.data.mode === 'poem' &&
    d1.data.poems[0].title === '静夜思' && d1.data.poems[0].contentlist[0].original.indexOf('床前明月光') >= 0 &&
    d1.data.replyText.indexOf('床前明月光') >= 0 && d1.data.replyText.indexOf('仅供学习、鉴赏') >= 0)

  const d2 = await ENTRY.run({ query: '李白' }, mkCtx(poetryResponder))
  ok('D2 诗人名 → poet 模式：生平 + 自动补全其代表诗词（两次调用 1620-4 / 1620-5）',
    d2.ok && d2.data.schema === 'poetry/v1' && d2.data.mode === 'poet' &&
    d2.data.poets[0].poet === '李白' && d2.data.poets[0].biography.indexOf('唐代') >= 0 &&
    d2.data.poems.length === 1 && d2.data.poems[0].title === '静夜思')

  const d3 = await ENTRY.run({ query: '唐诗' }, mkCtx(poetryResponder))
  ok('D3 朝代词 → dynasty 模式：先 1620-3 取 dynastyId 再 1620-4 列诗人',
    d3.ok && d3.data.schema === 'poetry/v1' && d3.data.mode === 'dynasty' &&
    d3.data.dynasty.name === '唐代' && d3.data.poets.length === 2 && d3.data.poets[0].poet === '李白')

  const d4 = await ENTRY.run({ query: '古诗' }, mkCtx(poetryResponder))
  ok('D4 泛词 → overview 模式：列出可查朝代作引导',
    d4.ok && d4.data.schema === 'poetry/v1' && d4.data.mode === 'overview' && d4.data.dynasties.length === 3)

  const d5 = await ENTRY.run({ query: '将进酒' }, mkCtx(emptyPoemResponder))
  ok('D5 0 命中 → declineErr(POEM_NOT_FOUND)，不编造示例诗词',
    d5.ok === false && d5.error.code === 'POEM_NOT_FOUND' && d5.data.decline === false &&
    JSON.stringify(d5).indexOf('虚构') < 0 && JSON.stringify(d5).indexOf('示例') < 0)

  const d6 = await ENTRY.run({ query: '唐诗' }, mkCtx(() => ({ ok: true, data: { showapi_res_code: -1004, showapi_res_error: 'appKey err', showapi_res_body: {} } })))
  ok('D6 上游 -1004 → 逐字回 appKey err，不假装成功',
    d6.ok === false && d6.error.code === 'SHOWAPI_RES_CODE' && /appKey err/.test(d6.error.message))

  const d7 = await ENTRY.run({ query: '' }, mkCtx(poetryResponder))
  ok('D7 指令为空 → POETRY_INPUT_EMPTY，绝不编造空查询',
    d7.ok === false && d7.error.code === 'POETRY_INPUT_EMPTY')

  const d8 = await ENTRY.run({ query: '静夜思' }, { log: () => {} })
  ok('D8 缺受控 HTTP → HTTP_NOT_AVAILABLE，插件不能自行联网',
    d8.ok === false && d8.error.code === 'HTTP_NOT_AVAILABLE')

  ok('D9 claim 只认显式诗词意图；闲聊 / 其它在线插件诉求不认领',
    ENTRY.claim('唐诗') === true && ENTRY.claim('唐代') === true && ENTRY.claim('宋代') === true && ENTRY.claim('李白') === true &&
    ENTRY.claim('静夜思') === true && ENTRY.claim('古诗') === true && ENTRY.claim('来一首诗') === true &&
    ENTRY.claim('今天天气') === false && ENTRY.claim('你好') === false &&
    ENTRY.claim('红烧肉') === false && ENTRY.claim('养生知识') === false && ENTRY.claim('梦见蛇') === false &&
    ENTRY.claim('科技新闻') === false && ENTRY.claim('热搜') === false && ENTRY.claim('高血压') === false)

  /* ── E. QQ 两级链路真跑 ── */
  section('E. QQ 两级链路真跑（真 runtime + 真插件目录 + 假库 + 桩 http）')
  const ctx = { botAppId: 'APPID', ownerUserId: 'u_test', isC2C: true, openid: 'OPENID' }
  function eDb(disabled, withKey) { const db = fakeDb(); seedState(db, disabled); if (withKey !== false) seedCred(db, KEY); return db }
  const eOpts = stub => ({ http: stub, credentialFor: async () => KEY })

  const e1Http = mkCtx(poetryResponder)
  const e1 = await BRIDGE.resolve(eDb(), '静夜思', ctx, eOpts(e1Http))
  ok('E1 「静夜思」在 QQ 被 poetry-showapi 认领（poem 模式），Markdown 下发 + 内容声明',
    e1.claimed === true && e1.source === 'plugin:poetry-showapi' && e1.markdown === true &&
    e1Http.calls.length >= 1 && e1Http.calls[0].appKey === KEY &&
    e1.content.indexOf('静夜思') >= 0 && e1.content.indexOf('床前明月光') >= 0 && e1.content.indexOf('仅供学习、鉴赏') >= 0)

  const e2Http = mkCtx(poetryResponder)
  const e2 = await BRIDGE.resolve(eDb(), '李白', ctx, eOpts(e2Http))
  ok('E2 「李白」在 QQ 被 poetry-showapi 认领（poet 模式，自动补全作品）',
    e2.claimed === true && e2.source === 'plugin:poetry-showapi' && e2.content.indexOf('李白') >= 0 &&
    e2.content.indexOf('床前明月光') >= 0 && e2Http.calls.some(c => c.path === P_POET) && e2Http.calls.some(c => c.path === P_POEM))

  const e3Http = mkCtx(poetryResponder)
  const e3 = await BRIDGE.resolve(eDb(), '唐诗', ctx, eOpts(e3Http))
  ok('E3 「唐诗」在 QQ 被 poetry-showapi 认领（dynasty 模式，先 1620-3 再 1620-4）',
    e3.claimed === true && e3.source === 'plugin:poetry-showapi' && e3.content.indexOf('唐代') >= 0 &&
    e3Http.calls.some(c => c.path === P_DYN) && e3Http.calls.some(c => c.path === P_POET))

  // 注意：停用 poetry 后，路由顺序让位于 recipe 等其它在线插件各自按自身规则认领。
  // recipe-showapi 的 looksLikeDish 是宽松启发式（任意 2–20 字中文且无停用词即认领），
  // 因此「静夜思」仍可能被 recipe 认领并发 /1164-4（查不到菜名后 decline 落到 AI）。
  // 这是 recipe 既有的宽松认领行为，非 poetry 缺陷；本断言只校验 poetry 自身被正确停用：
  //   ① poetry 不再是认领方；② poetry 自己的 /1620-* 路径零请求。
  const e4Http = mkCtx(poetryResponder)
  const e4 = await BRIDGE.resolve(eDb({ 'poetry-showapi': true }), '静夜思', ctx, eOpts(e4Http))
  const e4PoetryPaths = e4Http.calls.filter(c => String(c.path).indexOf('/1620') >= 0)
  ok('E4 停用 poetry-showapi → poetry 不再认领、也不发 /1620 请求（停用态正确；其它插件按自身规则处理）',
    e4.source !== 'plugin:poetry-showapi' && e4PoetryPaths.length === 0)

  const e5Http = mkCtx(poetryResponder)
  const e5 = await BRIDGE.resolve(eDb({}, false), '静夜思', ctx, { http: e5Http, credentialFor: async () => '' })
  ok('E5 缺 AppKey → 即便认领也被 credentialFor 注入层拦下（零 HTTP），如实回「尚未配置」',
    e5.claimed === true && e5.source === 'plugin:poetry-showapi' && e5Http.calls.length === 0 &&
    e5.content.indexOf('尚未配置在线数据源凭据') >= 0)

  const e6Http = mkCtx(() => ({ ok: false, error: { code: 'HTTP_TIMEOUT', message: '上游请求超时' } }))
  const e6 = await BRIDGE.resolve(eDb(), '静夜思', ctx, eOpts(e6Http))
  ok('E6 上游超时（显式意图）→ claimed=true 如实回原因（含「上游请求超时」），不静默放行',
    e6.claimed === true && e6.content.indexOf('上游请求超时') >= 0)

  const e7Http = mkCtx(poetryResponder)
  const e7 = await BRIDGE.resolve(eDb(), '你好', ctx, eOpts(e7Http))
  ok('E7 闲聊「你好」→ 不认领、零外部请求（不劫持聊天）',
    e7.claimed === false && e7Http.calls.length === 0)

  /* ── G. 变异翻红 ── */
  section('G. 变异翻红（逐字替换后真跑到坏行为）')
  // M1：0 命中编造（poem 模式）
  const m1 = loadMutated(replaceOnce(CODE,
    "  if (!poems.length) return declineErr('POEM_NOT_FOUND', 'ShowAPI 未收录诗词「' + title + '」', explicit)",
    "  if (!poems.length) return { ok: true, data: { schema: 'poetry/v1', poems: [{ title: '虚构诗', contentlist: [{ original: '这是伪造的诗词' }] }] } }"))
  const m1r = await m1.run({ query: '将进酒' }, mkCtx(emptyPoemResponder))
  ok('M1 变异：0 命中编造 → 翻红（正常应 decline POEM_NOT_FOUND）', m1r.ok === true && m1r.data.poems[0].title === '虚构诗')

  // M2：claim 全认领
  const m2 = loadMutated(replaceOnce(CODE,
    'function isPoetryIntent(input) {',
    'function isPoetryIntent(input) { return true; //'))
  ok('M2 变异：claim 全认领 → 翻红（「今天天气」本不应认领）', m2.claim('今天天气') === true)

  // M3：忽略 -1004
  const m3 = loadMutated(replaceOnce(CODE,
    "if (Number(env.showapi_res_code) !== 0) {",
    "if (false && Number(env.showapi_res_code) !== 0) {"))
  const m3body = poemBody('静夜思')
  const m3r = await m3.run({ query: '静夜思' }, mkCtx(() => ({ ok: true, data: { showapi_res_code: -1004, showapi_res_error: 'appKey err', showapi_res_id: 'x', showapi_res_body: m3body } })))
  ok('M3 变异：忽略 -1004 → 翻红（正常应 decline 并逐字回 appKey err，变异却当成成功）', m3r.ok === true)

  // M4：删除内容声明（DISCLAIMER 唯一字符串来自该 const）
  const m4 = loadMutated(replaceOnce(CODE,
    "const DISCLAIMER = '诗词内容来源于网络公开资料（唐诗宋词元曲），仅供学习、鉴赏与传统文化交流使用；如有引用或商用需求请自行核实版权与出处。'",
    "const DISCLAIMER = ''"))
  const m4r = await m4.run({ query: '静夜思' }, mkCtx(poetryResponder))
  ok('M4 变异：删内容声明 → 翻红（正常 replyText 必含「仅供学习、鉴赏」）',
    m4r.ok === true && m4r.data.replyText.indexOf('仅供学习、鉴赏') < 0)

  // M5：无意图编造（把 POETRY_NO_INTENT 的 decline 改成伪造成功）
  const m5 = loadMutated(replaceOnce(CODE,
    "    return declineErr('POETRY_NO_INTENT', '未识别到朝代 / 诗人 / 诗词名，请尝试「唐诗」「李白」「静夜思」等', explicit)",
    "    return { ok: true, data: { schema: 'poetry/v1', poems: [{ title: '伪造意图诗', contentlist: [{ original: '这是伪造的' }] }] } }"))
  const m5r = await m5.run({ query: '乱七八糟xyz' }, mkCtx(poetryResponder))
  ok('M5 变异：无意图编造 → 翻红（正常应 decline POETRY_NO_INTENT）', m5r.ok === true && m5r.data.poems[0].title === '伪造意图诗')

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===')
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error('守卫运行异常：', e); process.exit(2) })
