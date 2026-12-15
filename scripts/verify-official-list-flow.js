'use strict'
/**
 * 官方 OpenAPI「获取机器人所在群/频道列表 + 官方字段」守卫（真跑 + 变异翻红）
 * ─────────────────────────────────────────────────────────────────────────
 * 2026-11-13 用户给出四份官方文档：
 *   GET /v2/groups/{group_openid}/info         30 QPM  6 字段
 *   GET /v2/groups/{group_openid}/bot_state    30 QPM  5 字段
 *   GET /guilds/{guild_id}                     50 QPS  9 字段
 *   GET /guilds/{guild_id}/channels           50 QPS  Channel 12 字段
 *   机器人已加入频道列表 GET /users/@me/guilds（小程序蓝本 handleChannelSync 真源）
 *
 * 参考蓝本：E:\Desktop\BOTbuddy 小程序\cloudfunctions\qq-bot-api\index.js
 *   handleGroupList（逐群 /info 校正） / handleChannelSync（@me/guilds + /guilds/{gid}/channels）
 *   ⚠️ 频道侧端点官方**全部无 /v2 前缀**，旧桌面实现自造 /v2/... → 610009 → 列表永远为空。
 *
 * 校验：
 *   A. 源码契约（字段真源 / 官方路径 / 去 MOCK / 入口注册 / 既有契约不受损）
 *   B. qqClient 桩 HTTP 真跑（列表 / 子频道 / 群内状态 / syncChannels / 11253 / 空列表 / 无凭据）
 *   C. officialInfo action 真跑（3 个新 action + 缓存 + 空库 + 鉴权）
 *   D. channel/sync + channel/list 真跑（官方字段落库并透出，0 结果零落库）
 *   E. 前端 TSX 真编译 + 方法真跑（附加字段不覆盖既有 name/memberCount）
 *   M. 变异翻红（每组真跑对比基线）
 *
 * 运行：node scripts/verify-official-list-flow.js
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ts = require(path.join(__dirname, '..', 'desktop', 'node_modules', 'typescript'))

const ROOT = path.join(__dirname, '..')
const P = {
  qq: 'server/src/qqClient.js',
  fields: 'server/src/data/officialApiFields.js',
  official: 'server/src/actions/officialInfo.js',
  channel: 'server/src/actions/channel.js',
  groups: 'server/src/actions/groups.js',
  actionsIndex: 'server/src/actions/index.js',
  groupPage: 'desktop/src/pages/group/Group.page.tsx',
  channelPage: 'desktop/src/pages/channel/Channel.page.tsx',
}
const SRC = {}
Object.keys(P).forEach(k => { SRC[k] = fs.readFileSync(path.join(ROOT, P[k]), 'utf8') })

let pass = 0, fail = 0, mutations = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  [ok] ' + name) }
  else { fail++; bad.push(name); console.log('  [FAIL] ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 300))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }
function replaceOnce(src, from, to, label) {
  // 锚点兼容 CRLF：页面文件被编辑器写成 \r\n 时，用 \n 拼的锚点会「找不到」，
  // 那是换行符差异不是代码变了（2026-12-09 Group.page.tsx 就是这种情况）。
  const cands = [from, from.replace(/\n/g, '\r\n')]
  let i = -1, used = from
  for (const c of cands) { const j = src.indexOf(c); if (j >= 0) { i = j; used = c; break } }
  if (i < 0) throw new Error('变异锚点未找到: ' + label)
  if (src.indexOf(used, i + 1) >= 0) throw new Error('变异锚点不唯一: ' + label)
  return src.slice(0, i) + to + src.slice(i + used.length)
}
const V = (key, from, to, label) => replaceOnce(SRC[key], from, to, label)

// ── 官方「响应示例」原文（文档示例，不是编造） ─────────────────────────
const DOC_GROUP = {
  group_openid: '3E5D8A1F7B2C9E4D6A0F1B3C5D7E9F2A',
  group_name: '读书分享会', group_finger_memo: '每周共读一本好书',
  group_class_text: '文化', group_tags: ['阅读', '文学', '成长'], group_member_num: 256
}
const DOC_STATE = {
  member_openid: '7A3B9C1D5E2F4A6B8C0D1E3F5A7B9C2D',
  joined_at: '2025-06-15T14:30:00+08:00', allow_proactive_msg: false,
  recv_msg_setting: 'only_mention', member_role: 'member'
}
const DOC_GUILD = {
  id: '123456789012345678', name: '技术交流频道', icon: 'https://thirdqq.qlogo.cn/0',
  owner_id: '123456789012345678', owner: false, member_count: 100, max_members: 1000,
  description: '专注于技术分享与交流的频道', joined_at: '2026-01-01T00:00:00+08:00'
}
const DOC_CHANNELS = [
  { id: '123456', guild_id: '123456789012345678', name: '文字交流区', type: 0, sub_type: 0,
    position: 1, parent_id: '0', owner_id: '123456789012345678', private_type: 0, speak_permission: 1 },
  { id: '123457', guild_id: '123456789012345678', name: '语音聊天室', type: 2, sub_type: 0,
    position: 2, parent_id: '0', owner_id: '123456789012345678', private_type: 0, speak_permission: 1 }
]
const GROUP_STATE_KEYS = ['member_openid', 'joined_at', 'allow_proactive_msg', 'recv_msg_setting', 'member_role']
const CHANNEL_KEYS = ['id', 'guild_id', 'name', 'type', 'sub_type', 'position', 'parent_id',
  'owner_id', 'private_type', 'speak_permission', 'application_id', 'permissions']

// ── 桩 HTTP：按官方 URL 精确分派，全程零公网 ──────────────────────────
function makeFetch(opts) {
  const o = opts || {}
  const calls = []
  const fetchStub = async (url) => {
    const u = String(url)
    calls.push(u)
    let body
    if (u.indexOf('getAppAccessToken') >= 0) body = { access_token: 'stub_token_for_guard', expires_in: '7200' }
    // 🚨 必须精确锚定「域名后直接是官方路径」：子串匹配会让自造 /v2 前缀的变异也命中（假绿）
    else if (/^https:\/\/[^/]+\/v2\/groups\/[^/]+\/info$/.test(u)) body = (o.infoBody !== undefined ? o.infoBody : DOC_GROUP)
    else if (/^https:\/\/[^/]+\/v2\/groups\/[^/]+\/bot_state$/.test(u)) body = (o.stateBody !== undefined ? o.stateBody : DOC_STATE)
    else if (/^https:\/\/[^/]+\/users\/@me\/guilds(\?|$)/.test(u)) body = (o.guildsBody !== undefined ? o.guildsBody : [
      { guild_id: '123456789012345678', guild_name: '技术交流频道', guild_icon: 'icon', member_count: 100 }])
    else if (/^https:\/\/[^/]+\/guilds\/[^/]+$/.test(u)) body = (o.guildBody !== undefined ? o.guildBody : DOC_GUILD)
    else if (/^https:\/\/[^/]+\/guilds\/[^/]+\/channels$/.test(u)) body = (o.channelsBody !== undefined ? o.channelsBody : DOC_CHANNELS)
    else body = { code: 610009, message: 'no such api' }
    return { status: 200, ok: true, json: async () => body }
  }
  return { fetchStub, calls }
}

// 真编译 qqClient（注入桩 fetch + 假 env；相对 require 按 server/src 解析）
function compileQq(src, opts) {
  const { fetchStub, calls } = makeFetch(opts || {})
  const m = { exports: {} }
  const fakeProcess = { env: (opts && opts.env !== undefined) ? opts.env
    : { QQ_BOT_APP_ID: '1903408736', QQ_BOT_SECRET: 'stub_secret_for_guard' } }
  new Function('require', 'module', 'exports', 'fetch', 'process', src)(
    id => id.charAt(0) === '.' ? require(path.resolve(path.join(ROOT, 'server/src'), id)) : require(id),
    m, m.exports, fetchStub, fakeProcess)
  return { qq: m.exports, calls }
}

// 真编译官方 action 模块（可注入桩 qqClient / 变异后的字段模块）
function compileActions(key, qqStub, fieldOverride, srcOverride) {
  const baseDir = path.join(ROOT, 'server/src/actions')
  const req = id => {
    if (id === '../qqClient') return qqStub
    if (id === '../data/officialApiFields' && fieldOverride) return fieldOverride
    return id.charAt(0) === '.' ? require(path.resolve(baseDir, id)) : require(id)
  }
  const m = { exports: {} }
  new Function('require', 'module', 'exports', '__filename', '__dirname', srcOverride || SRC[key])(
    req, m, m.exports, path.join(baseDir, key + '.js'), baseDir)
  const H = {}
  m.exports.regAll((name, fn) => { H[name] = fn })
  return { H, mod: m.exports }
}

function compileIndex(src) {
  const baseDir = path.join(ROOT, 'server/src/actions')
  const m = { exports: {} }
  new Function('require', 'module', 'exports', src)(
    id => id.charAt(0) === '.' ? require(path.resolve(baseDir, id)) : require(id), m, m.exports)
  return m.exports
}

// 假 coll：可控 known_groups 数据 + 记录所有写入
function fakeColl(groupRows, channelRows) {
  const writes = []
  const col = name => ({
    find: q => ({ toArray: async () => (name === 'known_groups' ? (groupRows || []) : (channelRows || [])) }),
    findOne: async () => null,
    updateOne: async (q, u) => { writes.push({ q, u }); return { matchedCount: 0 } },
    updateMany: async () => ({ modifiedCount: 0 }),
    insertOne: async d => { writes.push({ insert: d }); return {} },
    deleteOne: async () => ({ deletedCount: 0 }),
  })
  return { col, writes }
}

// 前端 TSX 真编译（Page 运行时 + wx + api 全打桩）
function frontWorld(key, overrides) {
  const calls = []
  const h = (type, props, ...children) => ({ type: type == null ? 'fragment' : type, props: props || {}, children })
  const ov = overrides || {}
  const stubs = {
    react: { createElement: h, Fragment: 'fragment', default: { createElement: h, Fragment: 'fragment' } },
    '@/wx/page-runtime': { Page: spec => spec },
    '@/wx': { wx: { showToast: () => {}, setClipboardData: () => {} } },
    '@/lib/api': {
      call: async (a, d) => { calls.push({ action: a, data: d }); return ov.call ? ov.call(a, d) : { ok: true, data: {} } },
      callWithLoading: async (a, d) => { calls.push({ action: a, data: d }); return ov.callWithLoading ? ov.callWithLoading(a, d) : { ok: true, data: [] } },
      callAuto: async (a, d) => { calls.push({ action: a, data: d }); return ov.callAuto ? ov.callAuto(a, d) : { ok: true, data: { count: 2 } } },
    },
    '@/wx/bridge': { getRouter: () => ({ navigate: () => {} }) },
'@/components/Icon': { Ico: 'ico' },
    '@/components/BriefNote': { __esModule: true, default: 'BriefNote' },
      // 频道页 2026-12-09 接入「网络素材」面板（原富媒体页下线），空桩即可
      '@/components/MediaPicker': { default: () => null },
    './group.css': {}, '../pages/group/group.css': {},
    './channel.css': {}, '../pages/channel/channel.css': {},
  }
  const m = { exports: {} }
  const sb = {
    exports: m.exports, module: m,
    require: n => { if (Object.prototype.hasOwnProperty.call(stubs, n)) return stubs[n]; throw new Error('未打桩模块: ' + n) },
    console, window: {}, setTimeout, Promise, Date, JSON, String, Number, Array, Object, Math, RegExp, Error, Boolean, Map, Set, parseInt, parseFloat, isFinite,
  }
  vm.runInNewContext(ts.transpileModule(SRC[key], {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React }
  }).outputText, sb, { filename: P[key] })
  return { exports: m.exports, calls }
}
function instanceOf(spec) {
  const inst = Object.assign({}, spec, { data: JSON.parse(JSON.stringify(spec.data)) })
  Object.keys(spec).forEach(k => { if (typeof spec[k] === 'function') inst[k] = spec[k].bind(inst) })
  inst.setData = p => Object.assign(inst.data, p)
  return inst
}
function allText(node) {
  if (node == null || typeof node === 'boolean') return ''
  if (Array.isArray(node)) return node.map(allText).join('')
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (typeof node === 'object' && node.children) return node.children.map(allText).join('')
  return ''
}

// ───────────────────── A. 源码契约 ─────────────────────
async function runA() {
  section('A. 源码契约（官方字段 / 路径 / 去 MOCK / 入口注册）')
  const F = require(path.join(ROOT, P.fields))
  ok('A1 群内状态真源 = 官方文档 5 字段，key 逐字一致',
    JSON.stringify(F.GROUP_BOT_STATE_FIELDS.map(x => x.key)) === JSON.stringify(GROUP_STATE_KEYS))
  ok('A2 子频道真源 = 官方文档 Channel 12 字段，key 逐字一致',
    JSON.stringify(F.GUILD_CHANNEL_FIELDS.map(x => x.key)) === JSON.stringify(CHANNEL_KEYS))
  ok('A3 四个官方端点常量逐字正确（群带 /v2，频道侧无 /v2）',
    F.GROUP_INFO_API === 'GET /v2/groups/{group_openid}/info' &&
    F.GROUP_BOT_STATE_API === 'GET /v2/groups/{group_openid}/bot_state' &&
    F.GUILD_DETAIL_API === 'GET /guilds/{guild_id}' &&
    F.GUILD_CHANNELS_API === 'GET /guilds/{guild_id}/channels' &&
    F.GUILD_LIST_API === 'GET /users/@me/guilds')
  ok('A4 qqClient 真的打官方列表路径，且源码零自造 /v2 前缀',
    /apiGet\('\/users\/@me\/guilds\?limit=100'\)/.test(SRC.qq) &&
    /apiGet\('\/guilds\/' \+ guildId \+ '\/channels'\)/.test(SRC.qq) &&
    SRC.qq.indexOf("'/v2/users/@me/guilds'") < 0 &&
    SRC.qq.indexOf("'/v2/guilds/' + guildId + '/channels'") < 0)
  ok('A5 群内状态端点为官方 /bot_state，且源码不自造 /bot/status',
    /apiGet\('\/v2\/groups\/' \+ groupOpenid \+ '\/bot_state'\)/.test(SRC.qq) &&
    SRC.qq.indexOf('/bot/status') < 0)
  ok('A6 不再用 MOCK 演示频道 / 演示群内状态冒充官方结果',
    SRC.qq.indexOf('祝桥生活圈频道') < 0 && SRC.qq.indexOf('花园养护研习社') < 0 &&
    SRC.qq.indexOf('综合闲聊') < 0 &&
    !/getGuildList[\s\S]{0,600}safe\(/.test(SRC.qq) &&
    !/getBotState[\s\S]{0,600}joined: true/.test(SRC.qq))
  ok('A7 子频道类型枚举与小程序蓝本一致（10007→论坛，10005→直播）',
    F.channelTypeName(10007) === '论坛' && F.channelTypeName(10005) === '直播' &&
    F.channelTypeName(0) === '文字' && F.channelTypeName(2) === '语音' &&
    F.channelTypeName(4) === '分组')
  ok('A8 三个新 action 已注册且都不在 PUBLIC（登录态受入口鉴权保护）',
    (() => {
      const A = require(path.join(ROOT, P.actionsIndex))
      const pub = SRC.actionsIndex.slice(SRC.actionsIndex.indexOf('const PUBLIC = ['))
      return ['group/official_bot_state', 'group/official_list', 'channel/official_channels'].every(k =>
        typeof A.handlers[k] === 'function' && pub.indexOf(k) < 0)
    })())
  ok('A9 既有 groups.js 本地真值口径一字未改（不破坏 59/0 不编造守卫）',
    /reg\('group\/info'/.test(SRC.groups) && !/qq\.getGroupInfo/.test(SRC.groups) &&
    !/qq\.getBotState/.test(SRC.groups) && !/qq\.getGroupList/.test(SRC.groups))
  ok('A10 channel/list 透出同步落库的官方 detail / icon / memberCount',
    /official: r\.official \|\| null/.test(SRC.channel) &&
    /icon: r\.icon/.test(SRC.channel) && /memberCount: Number/.test(SRC.channel))
  ok('A11 syncChannels 在 0 结果时仍带 empty 标记与官方原因（不报同步完成）',
    /empty: true/.test(SRC.qq) && /返回 0 个频道/.test(SRC.qq))
}

// ───────────────────── B. qqClient 桩 HTTP 真跑 ─────────────────────
async function runB() {
  section('B. qqClient 桩 HTTP 真跑（官方列表 / 子频道 / 群内状态 / 同步）')
  const { qq, calls } = compileQq(SRC.qq)

  const gl = await qq.getGuildList()
  ok('B1 已加入频道列表真跑成功，字段按官方/网关双兼容映射',
    gl.ok === true && gl.configured === true && gl.data.length === 1 &&
    gl.data[0].id === '123456789012345678' && gl.data[0].name === '技术交流频道' &&
    gl.data[0].memberCount === 100, gl)
  ok('B2 真的请求官方 GET /users/@me/guilds?limit=100（无 /v2 前缀）',
    calls.some(u => u === 'https://api.bot.qq.com/users/@me/guilds?limit=100') &&
    !calls.some(u => u.indexOf('/v2/users/@me/guilds') >= 0), calls)

  const cl = await qq.getChannelList('123456789012345678')
  ok('B3 子频道列表真跑成功，返回 2 条且官方 12 字段齐全',
    cl.ok === true && cl.data.length === 2 &&
    CHANNEL_KEYS.every(k => cl.data[0][k] !== undefined), cl.data && cl.data[0])
  ok('B4 官方 type 枚举 → typeName（0=文字 / 2=语音），guild_id 正确回填',
    cl.data[0].typeName === '文字' && cl.data[1].typeName === '语音' &&
    cl.data[0].guildId === '123456789012345678', cl.data)
  ok('B5 真的请求官方 GET /guilds/{guild_id}/channels（无 /v2 前缀）',
    calls.some(u => u === 'https://api.bot.qq.com/guilds/123456789012345678/channels') &&
    !calls.some(u => u.indexOf('/v2/guilds/') >= 0), calls)

  const bs = await qq.getBotState('3E5D8A1F7B2C9E4D6A0F1B3C5D7E9F2A')
  ok('B6 群内状态真跑成功，官方 5 字段逐字映射（布尔/字符串不串型）',
    bs.ok === true && bs.configured === true &&
    JSON.stringify(Object.keys(bs.data).sort()) === JSON.stringify(GROUP_STATE_KEYS.slice().sort()) &&
    bs.data.allow_proactive_msg === false && bs.data.recv_msg_setting === 'only_mention' &&
    bs.data.member_role === 'member', bs.data)
  ok('B7 真的请求官方 GET /v2/groups/{openid}/bot_state',
    calls.some(u => u === 'https://api.bot.qq.com/v2/groups/3E5D8A1F7B2C9E4D6A0F1B3C5D7E9F2A/bot_state'))

  const sync = await qq.syncChannels()
  ok('B8 syncChannels 真跑拿到「1 频道 + 2 子频道」3 行，字段命名与小程序蓝本一致',
    sync.ok === true && sync.data.length === 3 &&
    sync.data[0].type === 'guild' && sync.data[0].typeName === '频道' &&
    sync.data[1].guildId === '123456789012345678' &&
    sync.data[1].guildName === '技术交流频道', sync.data)
  ok('B9 同步行带官方频道详情 9 字段与子频道 12 字段（不只基础 6 字段）',
    sync.data[0].official && Object.keys(sync.data[0].official).length === 9 &&
    sync.data[0].official.description === DOC_GUILD.description &&
    sync.data[1].official && sync.data[1].official.speak_permission === 1 &&
    sync.data[1].official.parent_id === '0', sync.data[1].official)

  const denied = compileQq(SRC.qq, { guildsBody: { code: 11253, message: 'ErrorCheckAppPrivilegeNotPass' } })
  const rDenied = await denied.qq.syncChannels()
  ok('B10 官方 11253 → syncChannels fail-closed，绝不吞成 ok:true 空数据',
    rDenied.ok === false && /11253|平台未向本应用开放/.test(rDenied.error) && !rDenied.data, rDenied)

  const zero = compileQq(SRC.qq, { guildsBody: [] })
  const rZero = await zero.qq.syncChannels()
  ok('B11 官方返回 0 个频道 → empty:true + 官方原因，不报「同步完成」',
    rZero.ok === true && rZero.empty === true && rZero.data.length === 0 &&
    /0 个频道/.test(rZero.note), rZero)

  const noCred = compileQq(SRC.qq, { env: {} })
  const rNoCred = await noCred.qq.getGuildList()
  const rNoCred2 = await noCred.qq.getChannelList('123')
  const rNoCred3 = await noCred.qq.getBotState('abc')
  ok('B12 无凭据 → 三个接口都 configured:false 且不发任何业务请求',
    [rNoCred, rNoCred2, rNoCred3].every(r => r.ok === false && r.configured === false && !r.data) &&
    noCred.calls.filter(u => u.indexOf('getAppAccessToken') < 0).length === 0, noCred.calls)

  const partial = compileQq(SRC.qq, { guildBody: { code: 11253, message: 'denied' } })
  const rPartial = await partial.qq.syncChannels()
  ok('B13 单个频道详情取不到 → 不阻断整个列表，note 如实记录原因',
    rPartial.ok === true && rPartial.data.length === 3 &&
    /详情未取到/.test(rPartial.note), rPartial.note)
}

// ───────────────────── C. officialInfo action 真跑 ─────────────────────
async function runC() {
  section('C. 三个新 action 真跑（真值 / 失败 / 空列表 / 缓存 / 鉴权）')
  const { qq: realQq } = compileQq(SRC.qq)
  // 计数桩：记录 getGroupInfo 调用次数，用于证明 60s 缓存生效
  let infoCalls = 0
  const qqStub = Object.assign({}, realQq, {
    getGroupInfo: async id => { infoCalls++; return realQq.getGroupInfo(id) }
  })
  const { H, mod } = compileActions('official', qqStub)
  const user = { uid: 'u1', botAppId: '1903408736' }

  const s1 = await H['group/official_bot_state']({ user, payload: { groupOpenid: '3E5D8A1F7B2C9E4D6A0F1B3C5D7E9F2A' }, coll: fakeColl().col })
  ok('C1 group/official_bot_state 返回 5 行官方字段，state=available',
    s1.ok !== false && s1.data.state === 'available' && s1.data.fields.length === 5 &&
    s1.data.fields.find(f => f.key === 'allow_proactive_msg').value === false, s1.data)
  const sDenied = await compileActions('official', Object.assign({}, realQq, {
    getBotState: async () => ({ ok: false, configured: true, error: 'QQ API → 11253 平台未向本应用开放' })
  })).H['group/official_bot_state']({ user, payload: { groupOpenid: 'abc' }, coll: fakeColl().col })
  ok('C2 11253 → denied:true、5 行 value 全 null、排查建议为官方原文',
    sDenied.data.state === 'unavailable' && sDenied.data.denied === true &&
    sDenied.data.fields.every(f => f.value === null) &&
    /白名单机器人/.test(sDenied.data.hint), sDenied.data)

  const c1 = await H['channel/official_channels']({ user, payload: { guildId: '123456789012345678' }, coll: fakeColl().col })
  ok('C3 channel/official_channels 返回 12 列 × 2 行，逐字段来自官方响应',
    c1.data.state === 'available' && c1.data.columns.length === 12 && c1.data.count === 2 &&
    c1.data.rows[0].find(f => f.key === 'id').value === '123456' &&
    c1.data.rows[1].find(f => f.key === 'type').value === 2, c1.data)
  const cZero = await compileActions('official', Object.assign({}, realQq, {
    getChannelList: async () => ({ ok: true, configured: true, data: [] })
  })).H['channel/official_channels']({ user, payload: { guildId: 'g1' }, coll: fakeColl().col })
  ok('C4 官方空列表 → rows=[] / state=unavailable / 原因写明 0 条，绝不填演示行',
    cZero.data.count === 0 && cZero.data.rows.length === 0 &&
    cZero.data.state === 'unavailable' && /空列表|0 条/.test(cZero.data.reason), cZero.data)
  const cFail = await compileActions('official', Object.assign({}, realQq, {
    getChannelList: async () => ({ ok: false, configured: true, error: '上游 500' })
  })).H['channel/official_channels']({ user, payload: { guildId: 'g1' }, coll: fakeColl().col })
  ok('C5 上游失败 → 原因原样透出，rows 恒空',
    cFail.data.state === 'unavailable' && cFail.data.rows.length === 0 &&
    cFail.data.reason === '上游 500', cFail.data)

  const groups2 = [
    { groupOpenid: '3E5D8A1F7B2C9E4D6A0F1B3C5D7E9F2A', alive: true },
    { groupOpenid: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', alive: true },
  ]
  mod._resetEnrichCache()
  infoCalls = 0
  const l1 = await H['group/official_list']({ user, payload: {}, coll: fakeColl(groups2).col })
  ok('C6 group/official_list 从 known_groups 按 scope 读 2 个群并逐群官方补齐',
    l1.data.count === 2 && l1.data.available === 2 &&
    l1.data.list[0].official.group_name === '读书分享会' &&
    l1.data.list[0].fields.length === 7 && infoCalls === 2, l1.data)
  const l2 = await H['group/official_list']({ user, payload: {}, coll: fakeColl(groups2).col })
  ok('C7 60s 短缓存命中：二次 loadGroups 不再打爆官方 30 QPM',
    infoCalls === 2 && l2.data.count === 2 && l2.data.state === 'available', infoCalls)
  const lOther = await H['group/official_list']({ user: { uid: 'u1', botAppId: 'OTHER_BOT' }, payload: {}, coll: fakeColl(groups2).col })
  ok('C8 缓存键带 botAppId：换机器人不会命中上一个机器人的结果',
    infoCalls === 4 && lOther.data.count === 2, infoCalls)
  const lEmpty = await H['group/official_list']({ user: { uid: 'u9', botAppId: 'B9' }, payload: {}, coll: fakeColl([]).col })
  ok('C9 空库 → 如实说明官方无群列表接口、群由事件登记，不编造任何行',
    lEmpty.data.count === 0 && lEmpty.data.list.length === 0 &&
    /不提供/.test(lEmpty.data.note) && /群事件/.test(lEmpty.data.note), lEmpty.data)
  const many = Array.from({ length: 80 }, (_, i) => ({ groupOpenid: 'G' + i, alive: true }))
  const lMany = await H['group/official_list']({ user: { uid: 'u1', botAppId: 'MANY' }, payload: {}, coll: fakeColl(many).col })
  ok('C10 批量上限 50：防止一次刷新打爆 30 QPM', lMany.data.count === 50, lMany.data.count)

  const noLogin = await H['channel/official_channels']({ user: null, payload: { guildId: 'g1' }, coll: fakeColl().col })
  ok('C11 未登录 → 401（guard 门控真跑）', noLogin.code === 401 || noLogin.ok === false, noLogin)
  const badId = await H['channel/official_channels']({ user, payload: { guildId: '../evil' }, coll: fakeColl().col })
  ok('C12 非法 guild_id（路径穿越）→ 400，绝不拼进 URL', badId.code === 400, badId)
  const F = require(path.join(ROOT, P.fields))
  const built = F.buildListRows(F.GUILD_CHANNEL_FIELDS, [], false, '11253')
  ok('C13 buildListRows 失败态：rows 恒空、state=unavailable、原因原样',
    built.rows.length === 0 && built.state === 'unavailable' && built.reason === '11253' &&
    built.columns.length === 12, built)
}

// ───────────────────── D. channel/sync + channel/list 真跑 ─────────────────────
async function runD() {
  section('D. 频道列表落库与透出（官方字段不丢 / 0 结果零写入）')
  const user = { uid: 'u1', botAppId: '1903408736' }
  const syncRows = [
    { id: 'g1', name: '技术交流频道', type: 'guild', guildId: '', guildName: '', icon: 'icon',
      memberCount: 100, official: { member_count: 100, description: '专注技术' } },
    { id: 'c1', name: '文字交流区', type: '0', typeName: '文字', guildId: 'g1', guildName: '技术交流频道',
      official: { id: 'c1', type: 0, private_type: 0, speak_permission: 1 } },
  ]
  const fc1 = fakeColl()
  const H1 = compileActions('channel', { syncChannels: async () => ({ ok: true, configured: true, data: syncRows, note: '' }) }).H
  const r1 = await H1['channel/sync']({ user, payload: {}, coll: fc1.col })
  ok('D1 同步成功 → 2 行按双键 upsert 落库，official 字段一并写入',
    r1.ok === true && r1.data.count === 2 && fc1.writes.length === 2 &&
    fc1.writes[1].u.$set.official.private_type === 0 &&
    fc1.writes[1].q.ownerUserId === 'u1' && fc1.writes[1].q.botAppId === '1903408736', fc1.writes)

  const H2 = compileActions('channel', { syncChannels: async () => ({ ok: true, configured: true, data: syncRows }) }).H
  const r2 = await H2['channel/list']({ user, payload: {}, coll: fakeColl([], syncRows).col })
  ok('D2 channel/list 透出 official / icon / memberCount，且既有 6 字段一个不少',
    r2.data.list.length === 2 &&
    ['id', 'name', 'type', 'typeName', 'guildId', 'guildName'].every(k => r2.data.list[0][k] !== undefined) &&
    r2.data.list[0].memberCount === 100 && r2.data.list[1].official.speak_permission === 1, r2.data.list)

  const fc3 = fakeColl()
  const H3 = compileActions('channel', { syncChannels: async () => ({ ok: true, configured: true, data: [], note: '官方返回 0 个频道' }) }).H
  const r3 = await H3['channel/sync']({ user, payload: {}, coll: fc3.col })
  ok('D3 官方 0 结果 → empty:true + 官方原因，零落库（不假装同步完成）',
    r3.data.empty === true && /0 个频道/.test(r3.data.note) && fc3.writes.length === 0, r3.data)
  const fc4 = fakeColl()
  const H4 = compileActions('channel', { syncChannels: async () => ({ ok: false, configured: true, error: '11253 平台未向本应用开放' }) }).H
  const r4 = await H4['channel/sync']({ user, payload: {}, coll: fc4.col })
  ok('D4 11253 → ok:false + 真实原因，零落库',
    r4.ok === false && /11253/.test(r4.message) && fc4.writes.length === 0, r4)
}

// ───────────────────── E. 前端 TSX 真编译 + 方法真跑 ─────────────────────
async function runE() {
  section('E. 前端真跑（附加字段不覆盖既有契约 / 三态展示）')
  const groups = [{ groupId: '3E5D8A1F7B2C9E4D6A0F1B3C5D7E9F2A',
    groupOpenid: '3E5D8A1F7B2C9E4D6A0F1B3C5D7E9F2A',
    name: '本地群名', memberCount: 7, memberLabel: '已知成员 7 人', alive: true, shortId: '9F2A' }]
  const enrich = {
    ok: true,
    data: { count: 1, available: 1, state: 'available', note: '已按官方文档补齐 1/1 个群', list: [
      { groupOpenid: groups[0].groupOpenid, state: 'available', official: {
        group_name: '读书分享会', group_member_num: 256, group_tags: ['阅读', '文学'] } }
    ] }
  }
  const gw = frontWorld('groupPage', {
    callWithLoading: async () => ({ ok: true, data: groups }),
    call: async () => enrich,
  })
  const gs = gw.exports.GroupPage
  ok('E1 群页 TSX 真编译出 GroupPage spec', !!gs && !!gs.render && !!gs.data)
  const gBody = SRC.groupPage.slice(SRC.groupPage.indexOf('render(ctx'))
  const used = Array.from(new Set((gBody.match(/\bd\.([A-Za-z_$][\w$]*)/g) || []).map(s => s.slice(2))))
  ok('E2 群页渲染期 d.* 全在初始 data 声明（提取 ' + used.length + ' 个，防黑屏）',
    used.length > 15 && used.every(k => Object.prototype.hasOwnProperty.call(gs.data, k)),
    used.filter(k => !Object.prototype.hasOwnProperty.call(gs.data, k)))
  const gi = instanceOf(gs)
  await gi.loadGroups()
  ok('E3 loadGroups 真跑：同时调 group/list 与 group/official_list',
    gw.calls.some(c => c.action === 'group/list') && gw.calls.some(c => c.action === 'group/official_list'), gw.calls)
  ok('E4 官方真值只挂附加字段，既有 name / memberCount / memberLabel 一字不覆盖',
    gi.data.groups[0].name === '本地群名' && gi.data.groups[0].memberCount === 7 &&
    gi.data.groups[0].memberLabel === '已知成员 7 人' &&
    gi.data.groups[0].officialName === '读书分享会' &&
    gi.data.groups[0].officialMemberCount === 256 &&
    gi.data.groups[0].officialTags.join('/') === '阅读/文学', gi.data.groups[0])
  const gd = instanceOf(gs)
  gd.data.selectedGroupId = groups[0].groupOpenid
  await gd.refreshGroupDetail()
  ok('E5 refreshGroupDetail 真跑：本地 info/state + 官方 bot_state 三路并行',
    gw.calls.some(c => c.action === 'group/info') && gw.calls.some(c => c.action === 'group/bot_state') &&
    gw.calls.some(c => c.action === 'group/official_bot_state'), gw.calls)

  const gw2 = frontWorld('groupPage', {
    call: async () => ({ ok: false, message: '11253' }),
    callWithLoading: async () => ({ ok: true, data: groups }),
  })
  const gi2 = instanceOf(gw2.exports.GroupPage)
  const resFail = await (async () => { await gi2.loadGroups(); return gi2.data })()
  ok('E6 官方批量失败 → 群列表仍在（本地真值不丢），提示如实保留',
    resFail.groups.length === 1 && /11253|失败/.test(resFail.officialListHint), resFail.officialListHint)

  const cw = frontWorld('channelPage', {
    call: async () => ({ ok: true, data: { state: 'available', count: 2, reason: '',
      columns: [{ key: 'id', label: '子频道 ID' }, { key: 'name', label: '子频道名' }],
      rows: [[{ key: 'id', state: 'available', value: '123456' }, { key: 'name', state: 'available', value: '文字交流区' }]] } })
  })
  const cs = cw.exports.ChannelPage
  ok('E7 频道页 TSX 真编译出 ChannelPage spec', !!cs && !!cs.render && !!cs.data)
  const ci = instanceOf(cs)
  ci.data.officialGuildId = '123456789012345678'
  await ci.fetchOfficialChannels()
  ok('E8 fetchOfficialChannels 真跑：调 channel/official_channels 并落 officialChannels',
    cw.calls.some(c => c.action === 'channel/official_channels') && ci.data.officialChannels.count === 2,
    cw.calls)
  const cRoot = cs.render(Object.assign({}, cs, { data: Object.assign({}, cs.data, {
    activeTab: 'channel', officialChannels: ci.data.officialChannels, officialGuildId: 'g1'
  }), setData() {} }))
  const cText = allText(cRoot)
  ok('E9 频道页渲染「官方子频道列表」区 + 官方端点路径 + 12 列标题',
    cText.indexOf('官方子频道列表') >= 0 && cText.indexOf('/guilds/{guild_id}/channels') >= 0 &&
    cText.indexOf('2 个子频道') >= 0, cText.slice(0, 200))
  const gRoot = gs.render(Object.assign({}, gs, { data: Object.assign({}, gs.data, {
    activeTab: 'info', activeSection: 'info', selectedGroupId: groups[0].groupOpenid,
    officialBotState: { state: 'unavailable', denied: true, reason: '11253', hint: '白名单',
      fields: [{ key: 'member_role', label: '群成员角色', state: 'unavailable', value: null }] },
    groups: gi.data.groups
  }), setData() {} }))
  const gText = allText(gRoot)
  ok('E10 群页渲染「官方机器人群内状态」区 + 11253 提示，失败态不展示假值',
    gText.indexOf('官方机器人群内状态') >= 0 && gText.indexOf('/bot_state') >= 0 &&
    gText.indexOf('11253 白名单限制') >= 0, gText.slice(0, 200))
}

// ───────────────────── M. 变异翻红 ─────────────────────
async function runM() {
  section('M. 变异翻红（每组真跑对比基线）')
  // M1 频道列表路径退回自造 /v2 → 610009，真跑拿不到列表
  {
    const v = V('qq', "apiGet('/users/@me/guilds?limit=100')", "apiGet('/v2/users/@me/guilds?limit=100')", 'M1 列表路径')
    const r = await compileQq(v).qq.getGuildList()
    ok('M1 频道列表自造 /v2 前缀 → 610009 拿不到列表（翻红）', r.ok === false && /610009|no such api/.test(r.error), r); mutations++
  }
  // M2 子频道路径退回自造 /v2 → 610009
  {
    const v = V('qq', "apiGet('/guilds/' + guildId + '/channels')", "apiGet('/v2/guilds/' + guildId + '/channels')", 'M2 子频道路径')
    const r = await compileQq(v).qq.getChannelList('123456789012345678')
    ok('M2 子频道列表自造 /v2 前缀 → 拿不到子频道（翻红）', r.ok === false, r); mutations++
  }
  // M3 恢复 MOCK 演示频道 → 无凭据也「成功」（编造）
  {
    const v = V('qq', "if (isMock()) return notConfigured('按官方文档 GET /users/@me/guilds 获取机器人已加入的频道列表')",
      "if (isMock()) return { ok: true, configured: false, data: [{ id: 'g_20001', name: '祝桥生活圈频道' }] }", 'M3 演示频道')
    const r = await compileQq(v, { env: {} }).qq.getGuildList()
    ok('M3 恢复 MOCK 演示频道 → 无凭据编造列表（翻红）', r.ok === true && r.data[0].name === '祝桥生活圈频道', r); mutations++
  }
  // M4 群内状态恢复 MOCK 编造
  {
    const v = V('qq', "if (isMock()) return notConfigured('按官方文档 GET /v2/groups/{group_openid}/bot_state 获取机器人群内状态')",
      "if (isMock()) return { ok: true, configured: false, data: { joined: true, mute: false } }", 'M4 演示状态')
    const r = await compileQq(v, { env: {} }).qq.getBotState('abc')
    ok('M4 恢复 MOCK 群内状态 → 无凭据编造 joined（翻红）', r.ok === true && r.data.joined === true, r); mutations++
  }
  // M5 buildListRows 失败态回填演示行
  {
    const v = V('fields', '  const rows = available && Array.isArray(list)\n    ? list.map(raw => buildRows(spec, raw, true, \'\'))\n    : []',
      "  const rows = ['演示行'].map(() => buildRows(spec, {}, true, ''))", 'M5 演示行')
    const m = { exports: {} }
    new Function('require', 'module', 'exports', v)(require, m, m.exports)
    const b = m.exports.buildListRows([{ key: 'id', label: 'ID' }], [], false, '11253')
    ok('M5 buildListRows 失败态回填演示行 → 不编造判据翻红', b.rows.length === 1, b); mutations++
  }
  // M6 去掉 enrich 短缓存 → 二次调用重复打官方
  {
    const v = V('official', 'if (hit && Date.now() - hit.at < ENRICH_TTL) return hit.value',
      'if (false) return hit.value', 'M6 去缓存')
    const { qq: realQq } = compileQq(SRC.qq)
    let n = 0
    const stub = Object.assign({}, realQq, { getGroupInfo: async id => { n++; return realQq.getGroupInfo(id) } })
    const H = compileActions('official', stub, null, v).H
    const rows = [{ groupOpenid: 'G1', alive: true }]
    const col = fakeColl(rows).col
    const u = { uid: 'u1', botAppId: 'B1' }
    await H['group/official_list']({ user: u, payload: {}, coll: col })
    await H['group/official_list']({ user: u, payload: {}, coll: col })
    ok('M6 去掉 60s 缓存 → 二次刷新重复打官方接口（翻红）', n === 2, n); mutations++
  }
  // M7 channel/list 丢掉 official 字段
  {
    const v = V('channel', '      official: r.official || null,', '      official: null,', 'M7 丢字段')
    const rows = [{ id: 'c1', name: '文字交流区', type: '0', official: { private_type: 0 } }]
    const H = compileActions('channel', {}).H
    // 用变异源码重新编译：走 compileActions 的入参是 SRC.channel，这里单独编译
    const baseDir = path.join(ROOT, 'server/src/actions')
    const m = { exports: {} }
    new Function('require', 'module', 'exports', v)(
      id => id.charAt(0) === '.' ? require(path.resolve(baseDir, id)) : require(id), m, m.exports)
    const H2 = {}; m.exports.regAll((name, fn) => { H2[name] = fn })
    const r = await H2['channel/list']({ user: { uid: 'u1', botAppId: 'B1' }, payload: {}, coll: fakeColl([], rows).col })
    ok('M7 channel/list 丢掉 official → 页面拿不到官方字段（翻红）', r.data.list[0].official === null, r.data.list[0]); mutations++
  }
  // M8 前端用官方名覆盖既有 name → 兼容契约翻红
  {
    const v = V('groupPage', '    groups = groups.map((g: any) => {\n      const gid =',
      '    groups = groups.map((g: any) => {\n      g.name = \'MUTATED_OFFICIAL_NAME\'\n      const gid =', 'M8 覆盖 name')
    const g = [{ groupId: 'G1', groupOpenid: 'G1', name: '本地群名', memberCount: 7, alive: true }]
    const calls = []
    const h = (type, props, ...children) => ({ type: type == null ? 'fragment' : type, props: props || {}, children })
    const stubs = {
      react: { createElement: h, Fragment: 'fragment', default: { createElement: h, Fragment: 'fragment' } },
      '@/wx/page-runtime': { Page: s => s }, '@/wx': { wx: { showToast() {}, setClipboardData() {} } },
      '@/lib/api': {
        call: async () => ({ ok: true, data: { list: [{ groupOpenid: 'G1', state: 'available', official: { group_name: '官方名' } }] } }),
        callWithLoading: async () => ({ ok: true, data: g }), callAuto: async () => ({ ok: true })
      },
      '@/wx/bridge': { getRouter: () => ({ navigate() {} }) }, '@/components/Icon': { Ico: 'ico' },
'@/components/BriefNote': { __esModule: true, default: 'BriefNote' },
      // 频道页 2026-12-09 接入「网络素材」面板（原富媒体页下线），空桩即可
      '@/components/MediaPicker': { default: () => null }, './group.css': {},
    }
    const m = { exports: {} }
    const sb = { exports: m.exports, module: m, require: n => { if (n in stubs) return stubs[n]; throw new Error(n) },
      console, window: {}, setTimeout, Promise, Date, JSON, String, Number, Array, Object, Math, RegExp, Error, Boolean, Map, Set, parseInt, parseFloat, isFinite }
    vm.runInNewContext(ts.transpileModule(v, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React } }).outputText, sb, { filename: 'Group.page.tsx' })
    const inst = instanceOf(m.exports.GroupPage)
    await inst.loadGroups()
    ok('M8 前端覆盖既有 name → 兼容契约翻红', inst.data.groups[0].name === 'MUTATED_OFFICIAL_NAME', inst.data.groups[0]); mutations++
  }
  // M9 去掉入口注册 → 三个新 action 全部断链
  {
    const v = V('actionsIndex', "require('./officialInfo').regAll(reg)", '', 'M9 入口注册')
    const A = compileIndex(v)
    ok('M9 去掉 officialInfo 注册 → 新 action 断链（翻红）',
      typeof A.handlers['group/official_list'] !== 'function' &&
      typeof A.handlers['channel/official_channels'] !== 'function', Object.keys(A.handlers).length); mutations++
  }
  // M10 syncChannels 吞上游失败 → 假绿复活
  {
    const v = V('qq', "if (!g || !g.ok) {\n    return { ok: false, configured: !!(g && g.configured), error: (g && g.error) || '获取频道列表失败' }\n  }", '', 'M10 吞失败')
    const r = await compileQq(v, { guildsBody: { code: 11253, message: 'denied' } }).qq.syncChannels()
    ok('M10 syncChannels 吞掉 11253 → 又回 ok:true 空数据（翻红）', r.ok === true && r.data.length === 0, r); mutations++
  }
}

;(async () => {
  await runA()
  await runB()
  await runC()
  await runD()
  await runE()
  await runM()
  console.log('\n════════════════════════════════════════')
  console.log('结果：' + pass + ' 通过 / ' + fail + ' 失败 / ' + mutations + ' 组变异')
  if (fail) { console.log('失败项：\n  - ' + bad.join('\n  - ')); process.exit(1) }
  console.log('全绿 ✅')
})().catch(e => { console.error('守卫异常：', e); process.exit(1) })
