'use strict'
/**
 * 守卫：QQ 官方「生成分享链接」POST /v2/generate_url_link
 *   请求体 callback_data（可选，文档写 ≤32 字符，线上按 UTF-8 字节强制校验）
 *   响应体 data.url（实测顶层可能带 retcode/code/err_code）
 *
 * 覆盖：
 *   A. 源码契约：路径 / 字段真源 / 字节校验 / HTTP+业务码双检 / action 注册与鉴权 / UI 与 CSS
 *   B. qqClient 桩 HTTP 真跑：成功 / 空 body / HTTP 失败 / 官方错误码 / 频限重试 / MOCK / 超长 / 非法 URL
 *   C. officialInfo action 真跑：成功真值 / 未登录 / 上游失败 fail-closed / callback_data 原样透传
 *   D. C2C TSX 真编译 + 渲染：入口 / 成功链接 / 复制 / 失败态不裸露假链接
 *   E. 变异翻红：改错端点 / 改错响应字段 / 去掉 HTTP 双检 / action 硬编码成功 / 前端去掉 fail-closed
 *
 * 运行：node scripts/verify-generate-url-link.js
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const P = {
  fields: 'server/src/data/officialApiFields.js',
  qq: 'server/src/qqClient.js',
  official: 'server/src/actions/officialInfo.js',
  actionsIndex: 'server/src/actions/index.js',
  c2cPage: 'desktop/src/pages/c2c/C2c.page.tsx',
  globalCss: 'desktop/src/global.css',
}
const SRC = {}
for (const k of Object.keys(P)) SRC[k] = fs.readFileSync(path.join(ROOT, P[k]), 'utf8')
const F = require(path.join(ROOT, P.fields))
const ts = require(path.join(ROOT, 'desktop/node_modules/typescript'))

let pass = 0, fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (detail !== undefined ? ' | ' + String(JSON.stringify(detail)).slice(0, 300) : '')) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

const OK_URL = 'https://qun.qq.com/qunpro/robot/qunshare?robot_appid=1234567890&robot_uin=12345678&data=custom_data_123'

// ── 编译 qqClient：桩 fetch（零公网），可注入逐次响应模拟频限 ──
function compileQq(src, opts) {
  const o = opts || {}
  const calls = []
  let linkAttempt = 0
  const fetchStub = async (url, init) => {
    const u = String(url)
    calls.push({ url: u, init })
    let body
    if (u.indexOf('getAppAccessToken') >= 0) body = { access_token: 'stub_token_for_guard', expires_in: '7200' }
    else if (u.indexOf('/v2/generate_url_link') >= 0) {
      if (o.linkHttpStatus) return { status: o.linkHttpStatus, ok: false, json: async () => (o.linkBody || {}) }
      if (Array.isArray(o.linkBodies)) body = o.linkBodies[Math.min(linkAttempt++, o.linkBodies.length - 1)]
      else body = (o.linkBody !== undefined ? o.linkBody : { data: { url: OK_URL } })
    } else body = { code: 610009, message: 'no such api' }
    return { status: 200, ok: true, json: async () => body }
  }
  const m = { exports: {} }
  const fakeProcess = { env: o.env === undefined
    ? { QQ_BOT_APP_ID: '1903408736', QQ_BOT_SECRET: 'stub_secret_for_guard' }
    : o.env }
  // 频限退避 1500ms 在守卫里立即执行，其余 setTimeout 保持原样
  const fastTimeout = (fn, ms) => { if (ms === 1500) { fn(); return 0 } return setTimeout(fn, ms) }
  new Function('require', 'module', 'exports', 'fetch', 'process', 'setTimeout', src)(
    (id) => (id.charAt(0) === '.') ? require(path.resolve(path.join(ROOT, 'server/src'), id)) : require(id),
    m, m.exports, fetchStub, fakeProcess, fastTimeout)
  return { qq: m.exports, calls, fetchStub }
}

// ── 编译 officialInfo action，注入 qqClient 桩 ──
function compileActions(qqStub, src) {
  const base = path.join(ROOT, 'server/src/actions')
  const m = { exports: {} }
  new Function('require', 'module', 'exports', '__filename', '__dirname', (src || SRC.official))(
    (id) => {
      if (id === '../qqClient') return qqStub
      return (id.charAt(0) === '.') ? require(path.resolve(base, id)) : require(id)
    }, m, m.exports, path.join(base, 'officialInfo.js'), base)
  const H = {}
  m.exports.regAll((name, fn) => { H[name] = fn })
  return { H, mod: m.exports }
}

// ── C2C TSX 渲染桩 ──
function compileTS(s) {
  return ts.transpileModule(s, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React }
  }).outputText
}
const h = (type, props, ...children) => ({ type: type == null ? 'fragment' : type, props: props || {}, children })
function loadC2c(src, apiStub) {
  const stubs = {
    react: { createElement: h, Fragment: 'fragment', default: { createElement: h, Fragment: 'fragment' } },
    '@/wx/page-runtime': { Page: s => s },
    '@/wx': { wx: { showToast: () => {}, setClipboardData: () => {} } },
    '@/lib/api': Object.assign({ call: async () => ({ ok: true, data: {} }), callWithLoading: async () => ({ ok: true, data: [] }), callAuto: async () => ({ ok: true, data: {} }) }, apiStub || {}),
    '@/wx/bridge': { getRouter: () => ({ navigate: () => {} }) },
'@/components/Icon': { Ico: 'ico', Icon: 'ico' },
    '@/components/BriefNote': { __esModule: true, default: 'BriefNote' },
  }
  const m = { exports: {} }
  new Function('require', 'module', 'exports', compileTS(src))(
    n => { if (Object.prototype.hasOwnProperty.call(stubs, n)) return stubs[n]; if (n.endsWith('.css')) return {}; throw new Error('未打桩: ' + n) },
    m, m.exports)
  return m.exports.C2cPage
}
function allText(n) {
  if (n == null || typeof n === 'boolean') return ''
  if (Array.isArray(n)) return n.map(allText).join(' ')
  if (typeof n === 'string' || typeof n === 'number') return String(n)
  if (typeof n === 'object' && n.children) return n.children.map(allText).join(' ')
  return ''
}
function nodes(n, out) {
  out = out || []
  if (!n || typeof n !== 'object') return out
  if (Array.isArray(n)) { n.forEach(x => nodes(x, out)); return out }
  if (n.type) { out.push(n); nodes(n.children, out) }
  return out
}
function renderWith(spec, patch) {
  const inst = Object.assign({}, spec, { data: Object.assign({}, spec.data, patch), setData() {} })
  return spec.render(inst)
}

;(async () => {

console.log('=========== 官方生成分享链接守卫 ===========')

section('A. 源码契约')
ok('A1 官方文档端点与字段真源逐字对齐',
  F.GENERATE_URL_LINK_API === 'POST /v2/generate_url_link' &&
  JSON.stringify(F.SHARE_LINK_FIELDS) === JSON.stringify([{ key: 'url', label: '分享链接' }]) &&
  F.SHARE_LINK_FIELDS.every(x => Object.keys(x).sort().join(',') === 'key,label'))
ok('A2 端点已导出，qqClient 真拼 POST /v2/generate_url_link（未自造 /generate/url_link）',
  /GENERATE_URL_LINK_API,/.test(SRC.fields) &&
  /apiFetch\('\/v2\/generate_url_link'/.test(SRC.qq) &&
  !/apiFetch\('\/v2\/generate\/url_link'/.test(SRC.qq))
ok('A3 callback_data 按 UTF-8 字节校验且不静默截断；响应只认 data.url',
  /Buffer\.byteLength\(raw, 'utf8'\)/.test(SRC.qq) &&
  /bytes > 32/.test(SRC.qq) &&
  !/callback_data[^\n]*\.slice\(/.test(SRC.qq) &&
  /String\(\(j\.data && j\.data\.url\) \|\| ''\)/.test(SRC.qq))
ok('A4 HTTP + 业务码双检，频限码退避重试，错误码人话映射齐全',
  /!r\.ok \|\| \(code != null/.test(SRC.qq) &&
  /SHARE_LINK_LIMIT_CODES = new Set\(\['100017', '40023001'\]\)/.test(SRC.qq) &&
  /setTimeout\(res, 1500\)/.test(SRC.qq) &&
  ['10001', '10002', '10003', '10044', '11004'].every(c => SRC.qq.indexOf(c + ':') >= 0))
ok('A5 c2c/official_share_link 已注册、登录态门控，且不在 PUBLIC',
  /reg\('c2c\/official_share_link'/.test(SRC.official) && /guard\(user\)/.test(SRC.official) &&
  (() => {
    const pub = SRC.actionsIndex.slice(SRC.actionsIndex.indexOf('const PUBLIC = ['))
    return pub.indexOf('c2c/official_share_link') < 0
  })())
ok('A6 桌面端有生成入口与 fail-closed 渲染，路径/字节提示可见',
  /c2c\/official_share_link/.test(SRC.c2cPage) &&
  /shareCallbackData/.test(SRC.c2cPage) && /copyShareLink/.test(SRC.c2cPage) &&
  /POST \/v2\/generate_url_link/.test(SRC.c2cPage) && /≤32 字节/.test(SRC.c2cPage) &&
  /d\.shareLink\.state === 'available'/.test(SRC.c2cPage) &&
  /c2c-share-result/.test(SRC.globalCss))

section('B. qqClient 桩 HTTP 真跑')
{
  const base = compileQq(SRC.qq, { linkBody: { data: { url: OK_URL } } })
  const r = await base.qq.generateUrlLink('custom_data_123')
  const call = base.calls.find(x => x.url.indexOf('generate_url_link') >= 0)
  ok('B1 成功：POST 正确路径、body 带 callback_data、data.url 为真值',
    r.ok === true && r.configured === true && r.data.url === OK_URL &&
    !!call && call.init.method === 'POST' && /\/v2\/generate_url_link$/.test(call.url) &&
    call.init.body === JSON.stringify({ callback_data: 'custom_data_123' }), { r, call })

  const empty = compileQq(SRC.qq, { linkBody: { data: { url: OK_URL } } })
  const r2 = await empty.qq.generateUrlLink('')
  const c2 = empty.calls.find(x => x.url.indexOf('generate_url_link') >= 0)
  ok('B2 callback_data 为空 → 请求体不带该字段（官方标为可选）',
    r2.ok === true && !!c2 && c2.init.body === '{}', { r: r2, body: c2 && c2.init.body })

  const long = compileQq(SRC.qq)
  const tooLong = '心'.repeat(11) + 'x'   // 33 字节
  const r3 = await long.qq.generateUrlLink(tooLong)
  ok('B3 超 32 字节 → fail-closed 且零请求，不静默截断',
    r3.ok === false && /32 字节/.test(r3.error) && long.calls.length === 0, { r: r3, calls: long.calls.length })

  const blank = compileQq(SRC.qq, { linkBody: {} })
  const r4 = await blank.qq.generateUrlLink('a')
  ok('B4 空响应 → fail-closed，不编造链接',
    r4.ok === false && /data\.url/.test(r4.error), r4)

  const httpFail = compileQq(SRC.qq, { linkHttpStatus: 500, linkBody: { data: { url: OK_URL } } })
  const r5 = await httpFail.qq.generateUrlLink('a')
  ok('B5 HTTP 500 即使带 url 也判失败（HTTP 层双检）',
    r5.ok === false && /HTTP 500/.test(r5.error), r5)

  const bizFail = compileQq(SRC.qq, { linkBody: { code: 11004, message: 'ark failed' } })
  const r6 = await bizFail.qq.generateUrlLink('a')
  ok('B6 官方 11004 → 失败 + 人话提示',
    r6.ok === false && /生成分享 ARK 失败/.test(r6.error), r6)

  const retFail = compileQq(SRC.qq, { linkBody: { retcode: 10001, msg: 'bad' } })
  const r6b = await retFail.qq.generateUrlLink('a')
  ok('B6b 实测 retcode 也被双检（文档与线上结构差异已覆盖）',
    r6b.ok === false && /10001/.test(r6b.error), r6b)

  const retry = compileQq(SRC.qq, { linkBodies: [{ retcode: 100017, message: 'rate limit' }, { data: { url: OK_URL } }] })
  const r7 = await retry.qq.generateUrlLink('a')
  ok('B7 频限 100017 退避重试后成功',
    r7.ok === true && r7.data.url === OK_URL &&
    retry.calls.filter(x => x.url.indexOf('generate_url_link') >= 0).length === 2, r7)

  const allFail = compileQq(SRC.qq, { linkBodies: [{ code: 40023001, message: 'rate limit' }] })
  const r8 = await allFail.qq.generateUrlLink('a')
  ok('B8 三次频限后如实失败，不伪装成功',
    r8.ok === false && /40023001/.test(r8.error) &&
    allFail.calls.filter(x => x.url.indexOf('generate_url_link') >= 0).length === 3, r8)

  const mock = compileQq(SRC.qq, { env: {} })
  const r9 = await mock.qq.generateUrlLink('a')
  ok('B9 无凭据 → configured:false + ok:false（MOCK 不算成功）',
    r9.ok === false && r9.configured === false && mock.calls.length === 0, r9)

  const badUrl = compileQq(SRC.qq, { linkBody: { data: { url: 'javascript:alert(1)' } } })
  const r10 = await badUrl.qq.generateUrlLink('a')
  ok('B10 非 http(s) 链接判失败（fail-closed）',
    r10.ok === false && /data\.url/.test(r10.error), r10)
}

section('C. officialInfo action 真跑')
{
  let seen = null
  const goodStub = { generateUrlLink: async cb => { seen = cb; return { ok: true, configured: true, data: { url: OK_URL }, callback_data: cb } } }
  const good = compileActions(goodStub)
  const user = { uid: 'u_test', botAppId: '1903406947' }
  const r1 = await good.H['c2c/official_share_link']({ user, payload: { callbackData: 'abc😊' } })
  ok('C1 成功态：state=available、url 与字段真值来自官方响应',
    r1.ok === true && r1.data.state === 'available' && r1.data.url === OK_URL &&
    r1.data.api === F.GENERATE_URL_LINK_API &&
    r1.data.fields.length === 1 && r1.data.fields[0].value === OK_URL, r1.data)
  ok('C2 callback_data 原样透传，不在 action 层截断',
    seen === 'abc😊' && r1.data.callback_data === 'abc😊', { seen })

  const r2 = await good.H['c2c/official_share_link']({ user: null, payload: {} })
  ok('C3 未登录 → guard 拦下（不进 PUBLIC）',
    r2.ok === false && r2.code === 401, r2)

  const badStub = { generateUrlLink: async () => ({ ok: false, configured: true, error: '生成分享 ARK 失败（11004）' }) }
  const bad = compileActions(badStub)
  const r3 = await bad.H['c2c/official_share_link']({ user, payload: { callbackData: 'abc' } })
  ok('C4 上游失败 → state=unavailable、url 空、fields 全 null、原因如实',
    r3.ok === true && r3.data.state === 'unavailable' && r3.data.url === '' &&
    /11004/.test(r3.data.reason) && r3.data.fields.every(x => x.value === null), r3.data)
}

section('D. C2C TSX 真编译 + 渲染')
{
  const spec = loadC2c(SRC.c2cPage)
  ok('D1 TSX 真编译出 spec，初始 state 含分享链接字段',
    !!spec && typeof spec.render === 'function' &&
    spec.data.shareCallbackData === '' && spec.data.shareLink === null &&
    spec.data.shareLinkLoading === false)

  const tree0 = renderWith(spec, {})
  const t0 = allText(tree0)
  const ns0 = nodes(tree0, [])
  ok('D2 入口可见：官方路径 / QPS / 32 字节提示 / 生成按钮',
    /生成分享链接/.test(t0) && /POST \/v2\/generate_url_link/.test(t0) &&
    /50 QPS/.test(t0) && /按官方文档生成/.test(t0) &&
    ns0.some(x => x.type === 'input' && /≤32 字节/.test(String(x.props.placeholder || ''))))

  const okData = {
    state: 'available', url: OK_URL, reason: '', hint: '', callback_data: 'abc',
    fields: [{ key: 'url', label: '分享链接', state: 'available', value: OK_URL, reason: '' }]
  }
  const tree1 = renderWith(spec, { shareLink: okData })
  const t1 = allText(tree1)
  const ns1 = nodes(tree1, [])
  ok('D3 成功态：链接可见，复制链接与打开链接按钮出现',
    t1.indexOf(OK_URL) >= 0 && /复制链接/.test(t1) && /打开链接/.test(t1) &&
    ns1.some(x => x.type === 'a' && x.props.href === OK_URL), t1.slice(0, 240))

  const failData = {
    state: 'unavailable', url: '', reason: '生成分享 ARK 失败（11004）', hint: '请稍后重试',
    fields: [{ key: 'url', label: '分享链接', state: 'unavailable', value: null, reason: '生成分享 ARK 失败（11004）' }]
  }
  const tree2 = renderWith(spec, { shareLink: failData, shareLinkError: '生成分享 ARK 失败（11004）' })
  const t2 = allText(tree2)
  const ns2 = nodes(tree2, [])
  ok('D4 失败态：显示真实原因、链接为 —，且不出现复制/打开按钮（fail-closed）',
    /生成分享 ARK 失败/.test(t2) && /请稍后重试/.test(t2) &&
    !/复制链接/.test(t2) && !/打开链接/.test(t2) &&
    !ns2.some(x => x.type === 'a' && x.props.href === OK_URL), t2.slice(0, 240))
}

section('E. 变异翻红（确认判据不是假绿）')
{
  // E1 改错端点 → B1 应翻红
  {
    const mutant = SRC.qq.replace("apiFetch('/v2/generate_url_link'", "apiFetch('/v2/generate/url_link'")
    const c = compileQq(mutant, { linkBody: { data: { url: OK_URL } } })
    const r = await c.qq.generateUrlLink('a')
    ok('E1 端点改成 /generate/url_link → 守卫判据翻红',
      r.ok === false && c.calls.every(x => x.url.indexOf('/v2/generate_url_link') < 0), r)
  }
  // E2 改错响应字段 → 成功态应翻红
  {
    const mutant = SRC.qq.replace("String((j.data && j.data.url) || '')", "String(j.url_link || '')")
    const c = compileQq(mutant, { linkBody: { data: { url: OK_URL } } })
    const r = await c.qq.generateUrlLink('a')
    ok('E2 响应改读不存在的 j.url_link → 守卫判据翻红', r.ok === false, r)
  }
  // E3 去掉 HTTP 双检 → B5 应翻红
  {
    const mutant = SRC.qq.replace('!r.ok || (code != null', 'false || (code != null')
    const c = compileQq(mutant, { linkHttpStatus: 500, linkBody: { data: { url: OK_URL } } })
    const r = await c.qq.generateUrlLink('a')
    ok('E3 去掉 HTTP 层双检 → 500 被误判成功，守卫判据翻红', r.ok === true, r)
  }
  // E4 action 硬编码成功态 → C4 应翻红
  {
    const mutant = SRC.official.replace("state: hasUrl ? 'available' : 'unavailable'", "state: 'available'")
    const stub = { generateUrlLink: async () => ({ ok: false, configured: true, error: '11004' }) }
    const { H } = compileActions(stub, mutant)
    const r = await H['c2c/official_share_link']({ user: { uid: 'u', botAppId: 'b' }, payload: {} })
    ok('E4 action 硬编码 state=available → 上游失败被粉饰，守卫判据翻红',
      r.data.state === 'available', r.data)
  }
  // E5 前端去掉成功态判断 → D4 应翻红
  {
    const mutant = SRC.c2cPage.replace(
      "const okLink = !!(res && res.ok && data && data.state === 'available' && /^https?:\\/\\//.test(String(data.url || '')))",
      'const okLink = !!(res && res.ok)')
    const spec = loadC2c(mutant)
    let captured = {}
    const inst = Object.assign({}, spec, {
      data: Object.assign({}, spec.data, { shareCallbackData: 'x' }),
      setData(patch) { Object.assign(captured, patch) }
    })
    await spec.generateShareLink.call(inst)
    ok('E5 前端去掉 state 判断 → 上游失败被当成成功，守卫判据翻红',
      captured.shareLinkError === '', captured)
  }
}

console.log('\n=========== 结果：' + pass + ' PASS / ' + fail + ' FAIL ===========')
process.exit(fail ? 1 : 0)

})().catch(e => { console.error(e); process.exit(1) })
