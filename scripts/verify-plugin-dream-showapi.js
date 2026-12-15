'use strict'
// verify-plugin-dream-showapi.js
// 周公解梦 1601 插件守卫：A 源码契约 / B 真实 HTTP 解析 1601-2 / C 凭据双键 / D 入口三模式 / E QQ 两级链路 / G 变异翻红。
// 不靠假绿：所有行为用真模块（require 生产 pluginMessage / pluginCredentials / 插件 index.js）+ 本机真实 HTTP server 往返 + 变异逐字替换后真跑到坏行为翻红。
const fs = require('fs')
const path = require('path')
const http = require('http')

const ROOT = path.resolve(__dirname, '..')
const PLUGIN = path.join(ROOT, 'server/plugins/dream-showapi')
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

// ── 假库 + 种子（与 recipe 守卫同构） ──
const KEY = 'SECRET_APPKEY_XYZ_1234'
function envelope(body, code, err) {
  return { showapi_res_code: code === undefined ? 0 : code, showapi_res_error: err === undefined ? '' : err, showapi_res_body: body }
}
function emptyBody() { return { ret_code: '0', contentlist: [], maxResult: 10, allNum: 0, allPages: 1, currentPage: 1 } }
function dreamBody(items) {
  return { ret_code: 0, contentlist: items, maxResult: 10, allNum: items.length, allPages: 1, currentPage: 1 }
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

// ── 变异加载（去掉顶层 await 风险：dream index 无顶层 await） ──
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
    MF.id === 'dream-showapi' && MF.apiVersion === 1 && MF.output.schema === 'dream/v1' &&
    MF.network && MF.network.enabled === true && MF.network.host === 'route.showapi.com' &&
    MF.network.allowHosts.length === 1 && MF.network.allowHosts[0] === 'route.showapi.com' &&
    MF.network.allowPaths.length === 1 && MF.network.allowPaths[0] === '/1601-2' &&
    MF.network.credential === 'showapiAppKey' && MF.network.timeoutMs === 6500 &&
    MF.network.maxBytes === 524288 && MF.qq && MF.qq.enabled === true && MF.qq.claim === true)

  ok('A2 入口按官方字段真解析：keyWords 表单 + 系统级与业务级双重错误码逐字处理',
    CODE.indexOf("path: PATH, method: 'POST', credential: CREDENTIAL") >= 0 &&
    // 演进：v1.1.0 接上官方 page 真分页，页码由 pageOf(input, raw) 解析（未指定回 1），
    // 不再写死 '1'；默认页与第 N 页由新增的升级守卫 D 段真跑验证。
    CODE.indexOf("form: { keyWords: keyword, page }") >= 0 &&
    CODE.indexOf("Number(env.showapi_res_code) !== 0") >= 0 &&
    CODE.indexOf("Number(body.ret_code || '0') !== 0") >= 0)

  ok('A3 导出 claim / run，且 claim 是 isDreamIntent（QQ 认领门控）',
    typeof ENTRY.claim === 'function' && typeof ENTRY.run === 'function' && ENTRY.claim === ENTRY.isDreamIntent)

  ok('A4 不编造铁律在源码中显式声明：0 命中 / 缺凭据 / 上游错均 declineErr 逐字回',
    CODE.indexOf("return declineErr('DREAM_NOT_FOUND'") >= 0 &&
    CODE.indexOf("return declineErr('SHOWAPI_RES_CODE'") >= 0 &&
    CODE.indexOf("return declineErr('HTTP_NOT_AVAILABLE'") >= 0)

  ok('A5 共用凭据 consumer 已在 pluginCredentials.js 标注 dream-showapi，且四者并列',
    SRC.creds.indexOf('dream-showapi（周公解梦 1601-2）') >= 0 &&
    SRC.creds.indexOf('recipe-showapi（菜谱大全') >= 0 &&
    SRC.creds.indexOf('news-showapi（新闻') >= 0 &&
    SRC.creds.indexOf('health-showapi（健康知识') >= 0)

  ok('A6 文档同步：root README 插件表含 dream-showapi，且方案文档第 17 章存在',
    SRC.rootReadme.indexOf('dream-showapi') >= 0 &&
    SRC.doc.indexOf('## 17. 周公解梦接口接入（ShowAPI 周公解梦 1601') >= 0 &&
    SRC.doc.indexOf('1601-2') >= 0)

  ok('A7 README 写明合规边界：不内置数据 / 共用 AppKey / 不编造 / 免责声明',
    SRC.readme.indexOf('不内置任何解梦数据') >= 0 &&
    SRC.readme.indexOf('共用同一份') >= 0 &&
    SRC.readme.indexOf('绝不编造') >= 0 &&
    SRC.readme.indexOf('仅供娱乐与参考') >= 0)

  /* ── B. 真实 HTTP 解析 1601-2 ── */
  section('B. 真实 HTTP 解析 1601-2（本机 server 往返 + 字段逐字映射）')
  const SAMPLE = dreamBody([
    { name: '蛇', detailList: ['梦见蛇通常预示着潜在的变化与智慧。', '也有说法认为蛇代表财富与机遇。'] },
    { name: '蛇缠身', detailList: ['梦见蛇缠身，多见于压力较大的时期。'] }
  ])
  const SAMPLE_ENV = envelope(SAMPLE, 0, '', 'dreamid_abc')
  let server
  const port = await new Promise(res => {
    server = http.createServer((req, res) => {
      let body = ''
      req.on('data', c => body += c)
      req.on('end', () => {
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify(SAMPLE_ENV))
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
  const b1 = await ENTRY.run({ query: '梦见蛇' }, { requestJson: realRequestJson })
  ok('B1 真实 POST /1601-2 往返：dream/v1 字段逐字映射（name / detailList / total）',
    b1.ok && b1.data.schema === 'dream/v1' && b1.data.mode === 'search' &&
    b1.data.keyword === '蛇' && b1.data.total === 2 &&
    b1.data.items.length === 2 && b1.data.items[0].name === '蛇' &&
    b1.data.items[0].detailList.length === 2 && b1.data.items[0].detailList[0].indexOf('梦见蛇通常') >= 0 &&
    b1.data.sources[0].path === 'route.showapi.com/1601-2')

  const EMPTY_ENV = envelope(emptyBody())
  server.removeAllListeners('request')
  server.close()
  // 用桩 http 验证 0 命中分支（真实 server 已关）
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

  /* ── D. 入口三模式真跑 ── */
  section('D. dream-showapi 入口真跑（字段映射 / 错误码 / decline / claim）')
  const d1 = await ENTRY.run({ query: '梦见蛇' }, ctxOf(okResp(SAMPLE_ENV)))
  ok('D1 关键词解梦 → dream/v1 全字段映射正确',
    d1.ok && d1.data.schema === 'dream/v1' && d1.data.keyword === '蛇' && d1.data.total === 2 &&
    d1.data.items[0].name === '蛇' && d1.data.items[0].detailList[0].indexOf('梦见蛇通常') >= 0 &&
    d1.data.summary.indexOf('蛇') >= 0 && d1.data.replyText.indexOf('梦境解读') >= 0)

  const d2 = await ENTRY.run({ query: '梦见不存在的东西xyz' }, ctxOf(okResp(envelope(emptyBody()))))
  ok('D2 0 命中 → declineErr(DREAM_NOT_FOUND)，不编造示例梦境',
    d2.ok === false && d2.error.code === 'DREAM_NOT_FOUND' && d2.data.decline === false &&
    JSON.stringify(d2).indexOf('编造') < 0 && JSON.stringify(d2).indexOf('示例') < 0)

  const d3 = await ENTRY.run({ query: '梦见蛇' }, ctxOf(okResp({ showapi_res_code: -1004, showapi_res_error: 'appKey err', showapi_res_body: {} })))
  ok('D3 上游 -1004 → 逐字回 appKey err，不假装成功',
    d3.ok === false && d3.error.code === 'SHOWAPI_RES_CODE' && /appKey err/.test(d3.error.message))

  const d4 = await ENTRY.run({ query: '解梦' }, ctxOf(okResp(SAMPLE_ENV)))
  ok('D4 只说「解梦」无关键词 → DREAM_KEYWORD_EMPTY，绝不编造空查询',
    d4.ok === false && d4.error.code === 'DREAM_KEYWORD_EMPTY')

  const d5 = await ENTRY.run({ query: '梦见蛇' }, { log: () => {} })
  ok('D5 缺受控 HTTP → HTTP_NOT_AVAILABLE，插件不能自行联网',
    d5.ok === false && d5.error.code === 'HTTP_NOT_AVAILABLE')

  ok('D6 claim 只认显式解梦意图；闲聊 / 其它在线插件诉求不认领',
    ENTRY.claim('梦见蛇') === true && ENTRY.claim('周公解梦 考试') === true && ENTRY.claim('解梦 牙掉了') === true &&
    ENTRY.claim('今天天气') === false && ENTRY.claim('你好') === false && ENTRY.claim('红烧肉') === false &&
    ENTRY.claim('健康 感冒') === false && ENTRY.claim('科技新闻') === false)

  /* ── E. QQ 两级链路真跑 ── */
  section('E. QQ 两级链路真跑（真 runtime + 真插件目录 + 假库 + 桩 http）')
  const ctx = { botAppId: 'APPID', ownerUserId: 'u_test', isC2C: true, openid: 'OPENID' }
  function eDb(disabled, withKey) { const db = fakeDb(); seedState(db, disabled); if (withKey !== false) seedCred(db, KEY); return db }
  function stubHttp(responder) { const calls = []; return { calls, requestJson: async spec => { calls.push(spec); return responder(spec) } } }
  const eOpts = stub => ({ http: stub, credentialFor: async () => KEY })

  const e1Http = stubHttp(okResp(SAMPLE_ENV))
  const e1 = await BRIDGE.resolve(eDb(), '梦见蛇', ctx, eOpts(e1Http))
  ok('E1 「梦见蛇」在 QQ 里被 dream-showapi 认领，来源 plugin:dream-showapi，Markdown 下发',
    e1.claimed === true && e1.source === 'plugin:dream-showapi' && e1.markdown === true &&
    e1Http.calls.length === 1 && e1Http.calls[0].appKey === KEY &&
    e1.content.indexOf('蛇') >= 0 && e1.content.indexOf('仅供娱乐') >= 0)

  const e2Http = stubHttp(okResp(envelope(emptyBody())))
  const e2 = await BRIDGE.resolve(eDb(), '梦见不存在xyz', ctx, eOpts(e2Http))
  ok('E2 0 命中 → 如实回未检索到原因（decline=false），不静默把闲聊变「插件查询失败」',
    e2.claimed === true && e2.content.indexOf('未检索到') >= 0)

  const e3Http = stubHttp(okResp(SAMPLE_ENV))
  const e3 = await BRIDGE.resolve(eDb({ 'dream-showapi': true }), '梦见蛇', ctx, eOpts(e3Http))
  ok('E3 停用 dream-showapi → 它不认领（来源不是 dream-showapi，claimed=false）',
    e3.claimed === false && e3.source !== 'plugin:dream-showapi')

  const e4Http = stubHttp(okResp(SAMPLE_ENV))
  const e4 = await BRIDGE.resolve(eDb({ 'recipe-showapi': true }), '梦见蛇', ctx, { http: e4Http, credentialFor: async () => '' })
  ok('E4 缺 AppKey → dream-showapi 认领但如实回「尚未配置」，不发 HTTP（credentialFor 注入层拦下）',
    e4.claimed === true && e4.source === 'plugin:dream-showapi' && e4Http.calls.length === 0 &&
    e4.content.indexOf('尚未配置在线数据源凭据') >= 0)

  const e5Http = stubHttp(okResp({ showapi_res_code: -1004, showapi_res_error: 'appKey err', showapi_res_body: {} }))
  const e5 = await BRIDGE.resolve(eDb(), '梦见蛇', ctx, eOpts(e5Http))
  ok('E5 上游 -1004 → QQ 回复逐字包含 appKey err',
    e5.claimed === true && /appKey err/.test(e5.content))

  const e6Http = stubHttp(() => ({ ok: false, error: { code: 'HTTP_TIMEOUT', message: '上游请求超时' } }))
  const e6 = await BRIDGE.resolve(eDb(), '梦见蛇', ctx, eOpts(e6Http))
  ok('E6 上游超时（显式意图）→ claimed=true 如实回原因（含「上游请求超时」），不静默放行',
    e6.claimed === true && e6.content.indexOf('上游请求超时') >= 0)

  const e7Http = stubHttp(okResp(SAMPLE_ENV))
  const e7 = await BRIDGE.resolve(eDb(), '你好', ctx, eOpts(e7Http))
  ok('E7 闲聊「你好」→ 不认领、零外部请求（不劫持聊天）',
    e7.claimed === false && e7Http.calls.length === 0)

  /* ── G. 变异翻红 ── */
  section('G. 变异翻红（逐字替换后真跑到坏行为）')
  // M1：0 命中编造
  const m1 = loadMutated(replaceOnce(CODE,
    "  if (!list.length) return declineErr('DREAM_NOT_FOUND', 'ShowAPI 未检索到「' + String(keyword || '') + '」相关的梦境解读（上游返回 0 条）', explicit)",
    "  if (!list.length) return { ok: true, data: { schema: 'dream/v1', items: [{ name: '编造梦境', detailList: ['这是伪造的示例'] }] } }"))
  const m1r = await m1.run({ query: '梦见xyz' }, ctxOf(okResp(envelope(emptyBody()))))
  ok('M1 变异：0 命中编造 → 翻红（正常应 decline）', m1r.ok === true && m1r.data.items[0].name === '编造梦境')

  // M2：claim 全认领
  const m2 = loadMutated(replaceOnce(CODE,
    'function isDreamIntent(input) {',
    'function isDreamIntent(input) { return true; //'))
  ok('M2 变异：claim 全认领 → 翻红（「今天天气」本不应认领）', m2.claim('今天天气') === true)

  // M3：忽略 -1004（用带 contentlist 的 -1004 包体，证明跳过校验会当成成功返回）
  const m3 = loadMutated(replaceOnce(CODE,
    "if (Number(env.showapi_res_code) !== 0) {",
    "if (false && Number(env.showapi_res_code) !== 0) {"))
  const m3body = { ret_code: 0, contentlist: [{ name: '蛇', detailList: ['被忽略的 -1004 却返回了内容'] }], maxResult: 10, allNum: 1, allPages: 1, currentPage: 1 }
  const m3r = await m3.run({ query: '梦见蛇' }, ctxOf(okResp({ showapi_res_code: -1004, showapi_res_error: 'appKey err', showapi_res_id: 'x', showapi_res_body: m3body })))
  ok('M3 变异：忽略 -1004 → 翻红（正常应 decline 并逐字回 appKey err，变异却当成成功）', m3r.ok === true)

  // M4：删除免责声明（disclaimer 唯一字符串「请勿迷信」不出现在来源署名行，只来自 DISCLAIMER）
  const m4 = loadMutated(replaceOnce(CODE,
    "const DISCLAIMER = '梦境解读来源于网络公开资料（参考《周公解梦全书》等民俗文化内容），仅供娱乐与参考，请勿迷信、不作为现实决策依据。'",
    "const DISCLAIMER = ''"))
  const m4r = await m4.run({ query: '梦见蛇' }, ctxOf(okResp(SAMPLE_ENV)))
  ok('M4 变异：删免责声明 → 翻红（正常 replyText 必含「请勿迷信」）',
    m4r.ok === true && m4r.data.replyText.indexOf('请勿迷信') < 0)

  // M5：空关键词不拦截（编造路径）
  const m5 = loadMutated(replaceOnce(CODE,
    "    if (!keyword) {\n      return declineErr('DREAM_KEYWORD_EMPTY', '没听懂你想解哪个梦，请补充梦境关键词，例如「梦见蛇」「梦见飞翔」', explicit)\n    }",
    "    if (false && !keyword) {\n      return declineErr('DREAM_KEYWORD_EMPTY', '没听懂你想解哪个梦，请补充梦境关键词，例如「梦见蛇」「梦见飞翔」', explicit)\n    }"))
  const m5r = await m5.run({ query: '解梦' }, ctxOf(okResp(SAMPLE_ENV)))
  ok('M5 变异：空关键词不拦截 → 翻红（正常应 DREAM_KEYWORD_EMPTY）',
    m5r.ok === false ? m5r.error.code !== 'DREAM_KEYWORD_EMPTY' : true)

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===')
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error('守卫运行异常：', e); process.exit(2) })
