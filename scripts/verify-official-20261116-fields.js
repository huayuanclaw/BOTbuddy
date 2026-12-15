'use strict'
/**
 * 守卫：QQ 官方 2026-11-16 新增能力升级
 *   ① GET /v2/users/{user_openid}/info（用户基本信息 4 字段，40184001 无好友关系）
 *   ② C2C_MESSAGE_CREATE.author 新增 username / avatar
 *   ③ 群消息 author 新增 member_nickname（群内昵称）+ avatar
 *   ④ 群资料与群事件新增 union_group_openid（跨应用关联群）
 *
 * 覆盖：
 *   A. 源码契约：字段真源 / 端点 / action 注册与鉴权 / 事件字段落库 / UI 与 CSS
 *   B. qqClient 桩 HTTP 真跑：用户资料 4 字段、40184001、空响应、MOCK fail-closed；群资料 7 字段
 *   C. officialInfo action 真跑：c2c/official_info 真值 / 缺参 / 未登录 / 上游失败，不进 PUBLIC
 *   D. 事件字段纯函数真跑：头像白名单、群内昵称优先、union_group_openid、群事件归一化
 *   E. C2C TSX 真编译 + 渲染：官方用户资料区、头像、fail-closed 原因
 *   F. 变异翻红：删群内昵称优先 / 删 union_group_openid / 改错用户接口路径
 *
 * 运行：node scripts/verify-official-20261116-fields.js
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const P = {
  fields: 'server/src/data/officialApiFields.js',
  qq: 'server/src/qqClient.js',
  eventFields: 'server/src/eventFields.js',
  groupEvents: 'server/src/groupEvents.js',
  gateway: 'server/src/qqGateway.js',
  official: 'server/src/actions/officialInfo.js',
  actionsIndex: 'server/src/actions/index.js',
  c2cPage: 'desktop/src/pages/c2c/C2c.page.tsx',
  groupPage: 'desktop/src/pages/group/Group.page.tsx',
  groupCss: 'desktop/src/pages/group/group.css',
  globalCss: 'desktop/src/global.css',
}
const SRC = {}
for (const k of Object.keys(P)) SRC[k] = fs.readFileSync(path.join(ROOT, P[k]), 'utf8')
const F = require(path.join(ROOT, P.fields))
const ts = require(path.join(ROOT, 'desktop/node_modules/typescript'))

let pass = 0, fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (detail !== undefined ? ' | ' + String(JSON.stringify(detail)).slice(0, 260) : '')) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

// ── 桩 HTTP（零公网），按 URL 分派 ──
function compileQq(src, opts) {
  const o = opts || {}
  const calls = []
  const fetchStub = async (url, init) => {
    calls.push({ url: String(url), init })
    let body
    if (String(url).indexOf('getAppAccessToken') >= 0) body = { access_token: 'stub_token_for_guard', expires_in: '7200' }
    else if (o.userError) body = { code: 40184001, message: 'no friend relationship' }
    else if (/\/v2\/users\/[^/]+\/info/.test(String(url))) body = (o.userBody !== undefined ? o.userBody : {
      username: '笑😊心❤️', allow_proactive_msg: true, avatar: 'https://thirdqq.qlogo.cn/bqqthird?key=abc&s=640'
    })
    else if (/\/v2\/groups\/[^/]+\/info/.test(String(url))) body = (o.groupBody !== undefined ? o.groupBody : {
      group_openid: 'G1', group_name: '读书分享会', group_member_num: 256, union_group_openid: 'UNION_G1'
    })
    else body = { code: 610009, message: 'no such api' }
    return { status: o.httpStatus || 200, ok: !(o.httpStatus >= 400), json: async () => body }
  }
  const m = { exports: {} }
  const fakeProcess = { env: o.env === undefined
    ? { QQ_BOT_APP_ID: '1903408736', QQ_BOT_SECRET: 'stub_secret_for_guard' }
    : o.env }
  new Function('require', 'module', 'exports', 'fetch', 'process', src)(
    (id) => (id.charAt(0) === '.') ? require(path.resolve(path.join(ROOT, 'server/src'), id)) : require(id),
    m, m.exports, fetchStub, fakeProcess)
  return { qq: m.exports, calls }
}
function compileActions(qqStub) {
  const base = path.join(ROOT, 'server/src/actions')
  const m = { exports: {} }
  new Function('require', 'module', 'exports', '__filename', '__dirname', SRC.official)(
    (id) => {
      if (id === '../qqClient') return qqStub
      return (id.charAt(0) === '.') ? require(path.resolve(base, id)) : require(id)
    }, m, m.exports, path.join(base, 'officialInfo.js'), base)
  const H = {}
  m.exports.regAll((name, fn) => { H[name] = fn })
  return { H, mod: m.exports }
}
function runModule(src, file) {
  const m = { exports: {} }
  new Function('require', 'module', 'exports', src)(
    (id) => (id.charAt(0) === '.') ? require(path.resolve(path.join(ROOT, 'server/src'), id)) : require(id),
    m, m.exports)
  return m.exports
}

;(async () => {

console.log('=========== 官方 2026-11-16 新增能力守卫 ===========')

section('A. 源码契约')
ok('A1 用户基本信息端点 + 4 字段逐字对齐',
  F.USER_INFO_API === 'GET /v2/users/{user_openid}/info' &&
  JSON.stringify(F.USER_INFO_FIELDS.map(x => x.key)) === JSON.stringify(['union_openid', 'username', 'avatar', 'allow_proactive_msg']))
ok('A2 群资料 7 字段（末位 union_group_openid）',
  F.GROUP_INFO_FIELDS.length === 7 &&
  F.GROUP_INFO_FIELDS[6].key === 'union_group_openid')
ok('A3 C2C / 群事件作者字段真源含新增字段',
  ['user_openid', 'username', 'avatar', 'union_openid'].every(k => F.C2C_USER_FIELDS.some(x => x.key === k)) &&
  ['member_nickname', 'avatar', 'union_openid', 'member_openid'].every(k => F.GROUP_USER_FIELDS.some(x => x.key === k)))
ok('A4 qqClient 真实拼 GET /v2/users/{openid}/info，且 openid 不 urlencode',
  /apiGet\('\/v2\/users\/' \+ userOpenid \+ '\/info'\)/.test(SRC.qq) &&
  !/encodeURIComponent\(userOpenid\)/.test(SRC.qq))
ok('A5 c2c/official_info 已注册、登录态门控，且不在 PUBLIC',
  /reg\('c2c\/official_info'/.test(SRC.official) && /guard\(user\)/.test(SRC.official) &&
  (() => {
    const pub = SRC.actionsIndex.slice(SRC.actionsIndex.indexOf('const PUBLIC = ['))
    return pub.indexOf('c2c/official_info') < 0
  })())
ok('A6 网关落库新增字段（头像 / 群内昵称 / 统一标识 / 跨应用群）',
  /eventFields\.authorProfileFrom\(d\)/.test(SRC.gateway) &&
  /memberNickname: profile\.memberNickname/.test(SRC.gateway) &&
  /avatar: profile\.avatar/.test(SRC.gateway) &&
  /unionGroupOpenid: profile\.unionGroupOpenid/.test(SRC.gateway) &&
  /avatar: eventFields\.safeAvatarUrl\(rec\.avatar\)/.test(SRC.gateway))
ok('A7 群事件归一化认 member_nickname / union_group_openid，仍零 require',
  /d\.member_nickname \|\| author\.member_nickname/.test(SRC.groupEvents) &&
  /d\.union_group_openid \|\| x\.unionGroupOpenid/.test(SRC.groupEvents) &&
  !/require\(/.test(SRC.groupEvents))
ok('A8 桌面端展示新字段（C2C 用户资料区 / 事件头像 / 群内昵称标签 / 样式）',
  /fetchOfficialUserInfo/.test(SRC.c2cPage) && /c2c-user-info/.test(SRC.c2cPage) &&
  /GET \/v2\/users\//.test(SRC.c2cPage) &&
  /gec-avatar/.test(SRC.groupPage) && /群内昵称/.test(SRC.groupPage) &&
  /\.gec-avatar\s*\{/.test(SRC.groupCss) && /\.page-c2c \.c2c-user-info\s*\{/.test(SRC.globalCss))

section('B. qqClient 桩 HTTP 真跑')
{
  const { qq, calls } = compileQq(SRC.qq)
  const r = await qq.getUserInfo('CADF012424CB537DDBC9950A90732538')
  ok('B1 用户基本信息真跑成功，4 字段逐字映射',
    r.ok === true && r.configured === true &&
    JSON.stringify(Object.keys(r.data).sort()) === JSON.stringify(['allow_proactive_msg', 'avatar', 'union_openid', 'username'].sort()) &&
    r.data.username === '笑😊心❤️' && r.data.allow_proactive_msg === true &&
    /^https:\/\//.test(r.data.avatar), r)
  ok('B2 文档示例未给 union_openid → 留空，不编造', r.data.union_openid === '')
  ok('B3 请求真实命中官方 /v2/users/{openid}/info（先换 token + QQBot 头）',
    calls.some(c => c.url.indexOf('getAppAccessToken') >= 0) &&
    calls.some(c => c.url === 'https://api.bot.qq.com/v2/users/CADF012424CB537DDBC9950A90732538/info') &&
    calls.some(c => String((c.init && c.init.headers || {}).Authorization || '').indexOf('QQBot ') === 0))
  const denied = await compileQq(SRC.qq, { userError: true }).qq.getUserInfo('CADF012424CB537DDBC9950A90732538')
  ok('B4 官方 40184001 无好友关系 → fail-closed，不回假资料',
    denied.ok === false && /40184001|好友/.test(String(denied.error)), denied)
  const empty = await compileQq(SRC.qq, { userBody: {} }).qq.getUserInfo('CADF012424CB537DDBC9950A90732538')
  ok('B5 空响应 0 字段 → fail-closed', empty.ok === false && /空响应/.test(String(empty.error)), empty)
  const mock = await compileQq(SRC.qq, { env: {} }).qq.getUserInfo('CADF012424CB537DDBC9950A90732538')
  ok('B6 无凭据 / MOCK → configured:false，绝不用演示资料冒充', mock.ok === false && mock.configured === false, mock)
  const g = await qq.getGroupInfo('G1')
  ok('B7 群信息新增 union_group_openid 真跑映射', g.ok === true && g.data.union_group_openid === 'UNION_G1' && Object.keys(g.data).length === 7, g)
}

section('C. officialInfo action 真跑')
{
  const user = { uid: 'u1', botAppId: '1903408736' }
  const qqOk = {
    getUserInfo: async (oid) => ({ ok: true, configured: true, data: {
      union_openid: 'U1', username: '笑😊心❤️', avatar: 'https://example.com/a.png', allow_proactive_msg: false
    } }),
  }
  const { H, mod } = compileActions(qqOk)
  const call = (p, u) => H['c2c/official_info']({ user: u === undefined ? user : u, payload: p, coll: () => ({}) })
  const good = await call({ userOpenid: 'CADF012424CB537DDBC9950A90732538' })
  ok('C1 真值成功态：4 字段 + source 官方 + 提示如实',
    good.ok === true && good.data.state === 'available' && good.data.source === 'qq-official-openapi' &&
    good.data.fields.length === 4 &&
    good.data.fields.find(x => x.key === 'allow_proactive_msg').value === false, good.data)
  ok('C2 目标 id 逐字透传（不 urlencode / 不替换成演示用户）', good.data.target === 'CADF012424CB537DDBC9950A90732538')
  ok('C3 兼容 openid / targetOpenid 入参别名',
    (await call({ openid: 'A1' })).data.target === 'A1' &&
    (await call({ targetOpenid: 'B2' })).data.target === 'B2')
  const badId = await call({ userOpenid: '../etc/passwd' })
  const noId = await call({})
  const noLogin = await call({ userOpenid: 'A1' }, null)
  ok('C4 路径穿越/缺参 400；未登录 401（入口鉴权 + handler 双门控）',
    badId.ok === false && badId.code === 400 && noId.ok === false && noId.code === 400 &&
    noLogin.ok === false && noLogin.code === 401)
  const failed = await compileActions({ getUserInfo: async () => ({ ok: false, configured: true, error: 'QQ API → 40184001 无好友关系' }) })
  const fr = await failed.H['c2c/official_info']({ user, payload: { userOpenid: 'A1' }, coll: () => ({}) })
  ok('C5 上游失败 → state=unavailable + 真实原因，fields 全 null（fail-closed）',
    fr.ok === true && fr.data.state === 'unavailable' && /40184001/.test(fr.data.reason) &&
    fr.data.fields.every(x => x.value === null), fr.data)
  ok('C6 field 真源仍只含 key/label，无业务值',
    mod.safeId('../x') === '' && mod.safeId('A1') === 'A1' &&
    F.USER_INFO_FIELDS.every(x => Object.keys(x).sort().join(',') === 'key,label'))
}

section('D. 事件字段纯函数真跑')
{
  const ef = runModule(SRC.eventFields, 'eventFields.js')
  ok('D1 头像 URL 只接受 http(s)，拒绝 javascript:/超长/空',
    ef.safeAvatarUrl('https://qlogo.cn/a.png') === 'https://qlogo.cn/a.png' &&
    ef.safeAvatarUrl('javascript:alert(1)') === '' &&
    ef.safeAvatarUrl('x'.repeat(2000)) === '' && ef.safeAvatarUrl(null) === '')
  const c2c = ef.authorProfileFrom({ author: { user_openid: 'U1', username: '笑😊心❤️', avatar: 'https://qlogo.cn/a.png', union_openid: 'UU' } })
  ok('D2 C2C 作者：昵称/头像/统一标识逐字提取',
    c2c.nickname === '笑😊心❤️' && c2c.username === '笑😊心❤️' &&
    c2c.avatar === 'https://qlogo.cn/a.png' && c2c.unionOpenid === 'UU', c2c)
  const grp = ef.authorProfileFrom({
    union_group_openid: 'UG1',
    author: { member_openid: 'M1', member_nickname: '群内小名', username: 'QQ昵称', avatar: 'http://qlogo.cn/b.png', union_openid: 'UU2' }
  })
  ok('D3 群作者：群内昵称优先，跨应用群标识来自事件 d',
    grp.nickname === '群内小名' && grp.memberNickname === '群内小名' &&
    grp.username === 'QQ昵称' && grp.unionGroupOpenid === 'UG1', grp)
  ok('D4 昵称/头像缺失一律留空，绝不拿 openid 编造',
    (() => {
      const p = ef.authorProfileFrom({ author: { member_openid: 'M1', avatar: 'data:text/html,x' } })
      return p.nickname === '' && p.avatar === '' && p.memberNickname === ''
    })())
  const ge = runModule(SRC.groupEvents, 'groupEvents.js')
  const ev = ge.normalizeEvent({
    botAppId: 'b1', type: 'GROUP_AT_MESSAGE_CREATE', group_openid: 'G1',
    d: {
      id: 'msg1', group_openid: 'G1', union_group_openid: 'UG1', content: '帮助', timestamp: 1784276757,
      author: { member_openid: 'M1', member_nickname: '群内小名', username: 'QQ昵称', avatar: 'https://qlogo.cn/c.png', member_role: 'admin' }
    }
  }, {})
  ok('D5 群事件归一化：_mname 用群内昵称、头像与跨应用标记可见',
    ev.nickname === '群内小名' && ev._mname === '群内小名' &&
    ev.memberNickname === '群内小名' && ev.avatar === 'https://qlogo.cn/c.png' &&
    ev.unionGroupOpenid === 'UG1' && ev._unionGroup === true && ev._roleTag === '管理员', ev)
  const old = ge.normalizeEvent({ botAppId: 'b1', type: 'GROUP_MEMBER_ADD', d: { group_openid: 'G1', member_openid: 'M1', timestamp: 1784276757 } }, {})
  ok('D6 老事件没有新字段 → 空值与 false，不编造头像/跨应用标记',
    old.avatar === '' && old.memberNickname === '' && old.unionGroupOpenid === '' && old._unionGroup === false, old)
}

section('E. C2C TSX 真编译 + 渲染')
{
  const compileTS = s => ts.transpileModule(s, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React }
  }).outputText
  const h = (type, props, ...children) => ({ type: type == null ? 'fragment' : type, props: props || {}, children })
  const calls = []
  const stubs = {
    react: { createElement: h, Fragment: 'fragment', default: { createElement: h, Fragment: 'fragment' } },
    '@/wx/page-runtime': { Page: s => s },
    '@/wx': { wx: { showToast: () => {}, setClipboardData: () => {} } },
    '@/lib/api': { call: async (a, d) => { calls.push({ a, d }); return { ok: true, data: {} } }, callWithLoading: async () => ({ ok: true, data: [] }), callAuto: async () => ({ ok: true, data: {} }) },
    '@/wx/bridge': { getRouter: () => ({ navigate: () => {} }) },
'@/components/Icon': { Ico: 'ico', Icon: 'ico' },
    '@/components/BriefNote': { __esModule: true, default: 'BriefNote' },
  }
  function loadC2c(src) {
    const m = { exports: {} }
    new Function('require', 'module', 'exports', compileTS(src))(
      n => { if (Object.prototype.hasOwnProperty.call(stubs, n)) return stubs[n]; if (n.endsWith('.css')) return {}; throw new Error('未打桩: ' + n) },
      m, m.exports)
    return m.exports.C2cPage
  }
  const spec = loadC2c(SRC.c2cPage)
  function renderWith(patch) {
    const inst = Object.assign({}, spec, { data: Object.assign({}, spec.data, patch), setData() {} })
    return spec.render(inst)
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
  ok('E1 TSX 真编译出 spec + 初始 state 齐全',
    !!spec && typeof spec.render === 'function' && spec.data.userInfo === null && spec.data.userInfoLoading === false)
  const emptyText = allText(renderWith({ form: Object.assign({}, spec.data.form, { targetOpenid: 'A1' }) }))
  ok('E2 官方用户资料入口可见（含官方路径与 QPS 标注）',
    /按官方文档获取/.test(emptyText) && /GET \/v2\/users\//.test(emptyText) && /10 QPS/.test(emptyText))
  const info = {
    api: F.USER_INFO_API, target: 'A1', state: 'available', configured: true, denied: false, reason: '', hint: '',
    fields: F.buildRows(F.USER_INFO_FIELDS, { union_openid: 'U1', username: '笑😊心❤️', avatar: 'https://qlogo.cn/a.png', allow_proactive_msg: false }, true, ''),
    fetched_at: '', source: 'qq-official-openapi'
  }
  const goodTree = renderWith({ userInfo: info, form: Object.assign({}, spec.data.form, { targetOpenid: 'A1' }) })
  const goodText = allText(goodTree)
  ok('E3 真值渲染：昵称 / 跨应用标识 / 头像 / 主动推送状态可见',
    /笑😊心❤️/.test(goodText) && /U1/.test(goodText) && /否/.test(goodText) &&
    nodes(goodTree).some(n => n.type === 'img' && /c2c-user-avatar/.test(String((n.props || {}).className || ''))))
  const badTree = renderWith({ userInfo: { ...info, state: 'unavailable', reason: 'QQ API → 40184001 无好友关系', hint: F.GROUP_11253_HINT, fields: F.buildRows(F.USER_INFO_FIELDS, null, false, '40184001') }, userInfoError: '' })
  const badText = allText(badTree)
  ok('E4 失败态如实显示原因，不出现演示昵称',
    /40184001/.test(badText) && /真实原因/.test(badText) && badText.indexOf('笑😊心❤️') < 0)
}

section('F. 变异翻红')
{
  const mutantEvent = SRC.eventFields.replace('nickname: memberNickname || username', 'nickname: username')
  ok('F0 变异注入成功（抹掉群内昵称优先）', mutantEvent !== SRC.eventFields)
  const mef = runModule(mutantEvent, 'mutant-eventFields.js')
  const p = mef.authorProfileFrom({ union_group_openid: 'UG1', author: { member_nickname: '群内小名', username: 'QQ昵称' } })
  ok('F1 变异体丢失群内昵称 → 守卫判据翻红', p.nickname === 'QQ昵称' && p.nickname !== '群内小名')
  const mutantFields = SRC.fields.replace("  { key: 'union_group_openid', label: '跨应用关联群标识' }\n", '')
  ok('F2 变异注入成功（删群资料跨应用字段）', mutantFields !== SRC.fields)
  const mf = { exports: {} }
  new Function('module', 'exports', mutantFields)(mf, mf.exports)
  ok('F3 变异体群资料字段退回 6 → 守卫判据翻红', mf.exports.GROUP_INFO_FIELDS.length === 6)
  const mutantQq = SRC.qq.replace("/v2/users/' + userOpenid + '/info", "/v2/users/' + encodeURIComponent(userOpenid) + '/info")
  ok('F4 变异注入成功（用户接口 openid 被 urlencode）', mutantQq !== SRC.qq)
  const mq = compileQq(mutantQq)
  await mq.qq.getUserInfo('A/1')
  ok('F5 变异体请求路径被改写 → 守卫判据翻红',
    mq.calls.some(c => c.url.indexOf('A%2F1/info') >= 0) &&
    mq.calls.some(c => c.url.indexOf('/v2/users/A/1/info') < 0))
}

console.log('\n=========== 结果：' + pass + ' PASS / ' + fail + ' FAIL ===========')
process.exit(fail ? 1 : 0)

})().catch(e => { console.error(e); process.exit(1) })
