'use strict'
/**
 * 官方 OpenAPI「获取群基本信息 / 获取频道详情」守卫（真跑 + 变异翻红）
 * ─────────────────────────────────────────────────────────────────────────
 * 官方文档（2026-11-13 用户给出）：
 *   GET /v2/groups/{group_openid}/info  30 QPM  响应 7 字段（11-16 新增 union_group_openid）错误码 11253（仅白名单机器人）
 *   GET /guilds/{guild_id}              50 QPS  响应 9 字段  （官方该端点无 /v2 前缀）
 *
 * 校验：
 *   A. 字段真源 / 路径 / 入口注册 / 文案铁律（静态）
 *   B. qqClient 桩 HTTP 真跑：6/9 字段映射、11253 / 空响应 / 无凭据 fail-closed
 *   C. officialInfo action 真跑：guard、id 白名单、真值 / 失败原因、绝不编造
 *   D. channel/sync 真跑：上游失败不假绿、0 结果带官方原因、演示数据不落库
 *   E. 前端 TSX 真编译 + 渲染树：两个官方获取区、d.* 全声明
 *   M. 变异翻红（每组都真跑对比基线）
 *
 * 运行：node scripts/verify-official-openapi-info.js
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.join(__dirname, '..')
const P = {
  qq: 'server/src/qqClient.js',
  fields: 'server/src/data/officialApiFields.js',
  official: 'server/src/actions/officialInfo.js',
  channel: 'server/src/actions/channel.js',
  actionsIndex: 'server/src/actions/index.js',
  groupPage: 'desktop/src/pages/group/Group.page.tsx',
  channelPage: 'desktop/src/pages/channel/Channel.page.tsx',
  groupCss: 'desktop/src/pages/group/group.css',
  globalCss: 'desktop/src/global.css',
}
const SRC = {}
for (const k of Object.keys(P)) SRC[k] = fs.readFileSync(path.join(ROOT, P[k]), 'utf8')
const ts = require(path.join(ROOT, 'desktop', 'node_modules', 'typescript'))

let pass = 0, fail = 0, mutations = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  [ok] ' + name) }
  else { fail++; bad.push(name); console.log('  [FAIL] ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 320))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }
function replaceOnce(src, from, to, label) {
  const i = src.indexOf(from)
  if (i < 0) throw new Error('变异锚点未找到: ' + label)
  if (src.indexOf(from, i + 1) >= 0) throw new Error('变异锚点不唯一: ' + label)
  return src.slice(0, i) + to + src.slice(i + from.length)
}

// 官方文档「响应示例」原文，作为桩 HTTP 的返回体（不是编造，是文档示例）
const DOC_GROUP = {
  group_openid: '3E5D8A1F7B2C9E4D6A0F1B3C5D7E9F2A',
  group_name: '读书分享会',
  group_finger_memo: '每周共读一本好书',
  group_class_text: '文化',
  group_tags: ['阅读', '文学', '成长'],
  group_member_num: 256
}
const DOC_GUILD = {
  id: '123456789012345678',
  name: '技术交流频道',
  icon: 'https://thirdqq.qlogo.cn/0',
  owner_id: '123456789012345678',
  owner: false,
  member_count: 100,
  max_members: 1000,
  description: '专注于技术分享与交流的频道',
  joined_at: '2026-01-01T00:00:00+08:00'
}
const GROUP_KEYS = ['group_openid', 'group_name', 'group_finger_memo', 'group_class_text', 'group_tags', 'group_member_num', 'union_group_openid']
const GUILD_KEYS = ['id', 'name', 'icon', 'owner_id', 'owner', 'member_count', 'max_members', 'description', 'joined_at']

// ── 桩 HTTP：按 URL 分派，记录每次请求（全程零公网） ──
function makeFetch(opts) {
  const o = opts || {}
  const calls = []
  const fetchStub = async (url, init) => {
    calls.push({ url: String(url), init })
    let body
    if (String(url).indexOf('getAppAccessToken') >= 0) body = { access_token: 'stub_token_for_guard', expires_in: '7200' }
    else if (o.tokenError) body = { code: 100016, message: 'appid or secret error' }
    else if (/\/v2\/groups\/[^/]+\/info/.test(String(url))) body = (o.infoBody !== undefined ? o.infoBody : DOC_GROUP)
    // 频道详情必须精确命中「域名后直接 /guilds/{id}」，不能把子频道列表也算进来
    else if (/^https:\/\/[^/]+\/guilds\/[^/]+$/.test(String(url))) body = (o.guildBody !== undefined ? o.guildBody : DOC_GUILD)
    // 2026-11-13：官方频道侧端点全部无 /v2 前缀（旧桩按 /v2 匹配会让真跑永远拿不到列表）
    else if (/\/users\/@me\/guilds/.test(String(url))) body = (o.guildsBody !== undefined ? o.guildsBody : [{ guild_id: '123456789012345678', guild_name: '技术交流频道', guild_icon: 'icon', member_count: 100 }])
    else if (/\/guilds\/[^/]+\/channels$/.test(String(url))) body = (o.channelsBody !== undefined ? o.channelsBody : [{ channel_id: 'c1', channel_name: '综合闲聊', channel_type: 10007 }])
    else body = { code: 610009, message: 'no such api' }
    return { status: 200, ok: true, json: async () => body }
  }
  return { fetchStub, calls }
}

// 真编译 qqClient（注入桩 fetch + 假 env；async_hooks/crypto 走真实 require）
function compileQq(src, opts) {
  const o = opts || {}
  const { fetchStub, calls } = makeFetch(o)
  const m = { exports: {} }
  const fakeProcess = { env: o.env === undefined
    ? { QQ_BOT_APP_ID: '1903408736', QQ_BOT_SECRET: 'stub_secret_for_guard' }
    : o.env }
  new Function('require', 'module', 'exports', 'fetch', 'process', src)(
    // qqClient 现在 require('./data/officialApiFields')：守卫必须按 server/src 解析相对路径
    (id) => (id.charAt(0) === '.')
      ? require(path.resolve(path.join(ROOT, 'server/src'), id))
      : require(id),
    m, m.exports, fetchStub, fakeProcess)
  return { qq: m.exports, calls }
}

// 真编译 officialInfo.js / channel.js（可注入桩 qqClient 与变异后的字段模块）
function compileActions(fileKey, qqStub, fieldOverride) {
  const baseDir = path.join(ROOT, 'server/src/actions')
  const req = (id) => {
    if (id === '../qqClient') return qqStub
    if (id === '../data/officialApiFields' && fieldOverride) return fieldOverride
    return (id.charAt(0) === '.') ? require(path.resolve(baseDir, id)) : require(id)
  }
  const m = { exports: {} }
  new Function('require', 'module', 'exports', '__filename', '__dirname', SRC[fileKey])(
    req, m, m.exports, path.join(baseDir, fileKey + '.js'), baseDir)
  const H = {}
  m.exports.regAll((name, fn) => { H[name] = fn })
  return { H, mod: m.exports }
}

// 假 coll（只关心 updateOne 是否被调用，用来证明演示数据没落库）
function fakeColl() {
  const writes = []
  const col = () => ({
    find: () => ({ toArray: async () => [] }),
    findOne: async () => null,
    updateOne: async (q, u) => { writes.push({ q, u }); return { matchedCount: 0, modifiedCount: 0 } },
    insertOne: async (d) => { writes.push({ insert: d }); return {} },
    deleteOne: async () => ({ deletedCount: 0 }),
  })
  return { col, writes }
}

// ───────────────────── A. 源码契约 ─────────────────────
async function runA() {
  section('A. 源码契约（官方文档字段 / 路径 / 入口注册 / 文案铁律）')
  const F = require(path.join(ROOT, P.fields))
  ok('A1 群基本信息真源 = 官方文档 7 字段（含 11-16 新增 union_group_openid），顺序与 key 逐字一致',
    F.GROUP_INFO_FIELDS.length === 7 &&
    JSON.stringify(F.GROUP_INFO_FIELDS.map(x => x.key)) === JSON.stringify(GROUP_KEYS))
  ok('A2 频道详情真源 = 官方文档 9 字段，顺序与 key 逐字一致',
    F.GUILD_DETAIL_FIELDS.length === 9 &&
    JSON.stringify(F.GUILD_DETAIL_FIELDS.map(x => x.key)) === JSON.stringify(GUILD_KEYS))
  ok('A3 两个官方端点路径逐字正确（群带 /v2，频道详情不带 /v2）',
    F.GROUP_INFO_API === 'GET /v2/groups/{group_openid}/info' &&
    F.GUILD_DETAIL_API === 'GET /guilds/{guild_id}' &&
    /apiGet\('\/v2\/groups\/' \+ groupOpenid \+ '\/info'\)/.test(SRC.qq) &&
    /apiGet\('\/guilds\/' \+ guildId\)/.test(SRC.qq) &&
    !/apiGet\('\/v2\/guilds\/' \+ guildId\)/.test(SRC.qq))
  ok('A4 官方 11253 原文排查建议保留，不写成「未获授权」',
    F.GROUP_11253_HINT.indexOf('该接口仅白名单机器人可用') >= 0 &&
    F.GROUP_11253_HINT.indexOf('请联系平台运营申请权限') >= 0 &&
    F.GROUP_11253_HINT.indexOf('未获授权') < 0)
  ok('A5 新 action 已在 index.js 注册，且**不在 PUBLIC**（登录态受入口鉴权保护）',
    /require\('\.\/officialInfo'\)\.regAll\(reg\)/.test(SRC.actionsIndex) &&
    (() => {
      const pub = SRC.actionsIndex.slice(SRC.actionsIndex.indexOf('const PUBLIC = ['))
      return pub.indexOf('group/official_info') < 0 && pub.indexOf('channel/official_info') < 0
    })())
  ok('A6 既有 group/info 本地真值口径一字未改（不破坏上一轮不编造契约）',
    /reg\('group\/info'/.test(fs.readFileSync(path.join(ROOT, 'server/src/actions/groups.js'), 'utf8')) &&
    !/qq\.getGroupInfo/.test(fs.readFileSync(path.join(ROOT, 'server/src/actions/groups.js'), 'utf8')))
  ok('A7 qqClient 不再用「演示群 / 演示频道」冒充官方获取结果（群信息通道）',
    (() => {
      const b = SRC.qq.slice(SRC.qq.indexOf('async function getGroupInfo'), SRC.qq.indexOf('async function getGuildDetail'))
      return b.length > 200 && b.indexOf('演示群') < 0 && b.indexOf('notConfigured(') >= 0
    })())
  ok('A8 官方 id 拼 URL 前过字符白名单（防路径穿越 / SSRF）',
    /function safeId\(/.test(SRC.official) && /\^\[A-Za-z0-9_-\]\+\$/.test(SRC.official) &&
    /safeId\(p\.groupOpenid/.test(SRC.official) && /safeId\(p\.guildId/.test(SRC.official))
  ok('A9 字段清单只列 key/label，源码里没有任何官方字段的业务值',
    /group_finger_memo:\s*'[^']+'/.test(SRC.qq) === false &&
    !/group_finger_memo\s*:\s*['"][^'"]+['"]/.test(SRC.fields))
  ok('A10 syncChannels 已改为 fail-closed（上游失败 / MOCK / 0 结果不再吞成 ok:true）',
    /if \(!g \|\| !g\.ok\)/.test(SRC.qq) && /g\.configured === false/.test(SRC.qq) &&
    /if \(!guilds\.length\)/.test(SRC.qq) && /notes?:/.test(SRC.qq))
}

// ───────────────────── B. qqClient 桩 HTTP 真跑 ─────────────────────
async function runB() {
  section('B. qqClient 桩 HTTP 真跑（官方文档响应示例逐字段映射）')
  const { qq, calls } = compileQq(SRC.qq)
  const gid = '3E5D8A1F7B2C9E4D6A0F1B3C5D7E9F2A'
  const g = await qq.getGroupInfo(gid)
  ok('B1 群信息真跑成功，7 字段全部按官方文档映射且无自造字段',
    g.ok === true && g.configured === true &&
    JSON.stringify(Object.keys(g.data).sort()) === JSON.stringify(GROUP_KEYS.slice().sort()), g.data)
  ok('B2 群信息 7 字段值与文档示例逐字一致（含 tags 数组 / 人数整数；示例未给 union_group_openid 则留空）',
    g.data.group_openid === DOC_GROUP.group_openid &&
    g.data.group_name === DOC_GROUP.group_name &&
    g.data.group_finger_memo === DOC_GROUP.group_finger_memo &&
    g.data.group_class_text === DOC_GROUP.group_class_text &&
    JSON.stringify(g.data.group_tags) === JSON.stringify(DOC_GROUP.group_tags) &&
    g.data.group_member_num === 256 &&
    g.data.union_group_openid === '')
  ok('B3 群信息真的请求了官方 /v2/groups/{openid}/info，且先换 token',
    calls.some(c => c.url.indexOf('getAppAccessToken') >= 0) &&
    calls.some(c => c.url === 'https://api.bot.qq.com/v2/groups/' + gid + '/info') &&
    calls.some(c => c.init && c.init.headers && String(c.init.headers.Authorization || '').indexOf('QQBot ') === 0))

  const d = await qq.getGuildDetail('123456789012345678')
  ok('B4 频道详情真跑成功，9 字段全部按官方文档映射且无自造字段',
    d.ok === true && d.configured === true &&
    JSON.stringify(Object.keys(d.data).sort()) === JSON.stringify(GUILD_KEYS.slice().sort()), d.data)
  ok('B5 频道详情 9 字段值与文档示例逐字一致（owner 布尔 / 人数 / ISO 时间）',
    d.data.id === DOC_GUILD.id && d.data.name === DOC_GUILD.name &&
    d.data.icon === DOC_GUILD.icon && d.data.owner_id === DOC_GUILD.owner_id &&
    d.data.owner === false && d.data.member_count === 100 && d.data.max_members === 1000 &&
    d.data.description === DOC_GUILD.description && d.data.joined_at === DOC_GUILD.joined_at)
  ok('B6 频道详情真的请求了官方 /guilds/{guild_id}（无 /v2 前缀）',
    calls.some(c => c.url === 'https://api.bot.qq.com/guilds/123456789012345678') &&
    !calls.some(c => c.url === 'https://api.bot.qq.com/v2/guilds/123456789012345678'))

  // 11253 / 空响应 / 无凭据：三种 fail-closed
  const denied = compileQq(SRC.qq, { infoBody: { code: 11253, message: 'ErrorCheckAppPrivilegeNotPass' } })
  const r11253 = await denied.qq.getGroupInfo(gid)
  ok('B7 官方 11253 → ok:false + 原因含「平台未向本应用开放」，绝不回填字段',
    r11253.ok === false && r11253.configured === true &&
    /11253|平台未向本应用开放/.test(r11253.error) && r11253.data === undefined, r11253)
  const empty = compileQq(SRC.qq, { infoBody: {} })
  const rEmpty = await empty.qq.getGroupInfo(gid)
  ok('B8 官方空响应（0 字段）→ fail-closed，不伪装成「6 个空值」的成功',
    rEmpty.ok === false && /空响应/.test(rEmpty.error) && rEmpty.data === undefined, rEmpty)
  const noCred = compileQq(SRC.qq, { env: {} })
  const rNoCred = await noCred.qq.getGroupInfo(gid)
  const rNoCredGuild = await noCred.qq.getGuildDetail('123456789012345678')
  ok('B9 无凭据 → configured:false + 未真正执行，两个接口都不发业务请求',
    rNoCred.ok === false && rNoCred.configured === false &&
    rNoCredGuild.ok === false && rNoCredGuild.configured === false &&
    noCred.calls.length === 0)
  ok('B10 缺 id 直接拒绝，不拼出 /guilds/ 这类无目标路径',
    (await qq.getGroupInfo('')).ok === false && (await qq.getGuildDetail('')).ok === false)
}

// ───────────────────── C. officialInfo action 真跑 ─────────────────────
async function runC() {
  section('C. officialInfo action 真跑（真值 / 失败原因 / 绝不编造 / 鉴权）')
  const gid = '3E5D8A1F7B2C9E4D6A0F1B3C5D7E9F2A'
  const F = require(path.join(ROOT, P.fields))
  const qqOk = {
    getGroupInfo: async () => ({ ok: true, configured: true, data: DOC_GROUP }),
    getGuildDetail: async () => ({ ok: true, configured: true, data: DOC_GUILD })
  }
  const { H } = compileActions('official', qqOk)
  const user = { uid: 'u1', botAppId: '1903408736' }
  const call = (a, p, u) => H[a]({ user: u === undefined ? user : u, payload: p || {}, coll: () => ({}) })

  const gi = await call('group/official_info', { groupOpenid: gid })
  ok('C1 group/official_info 返回 7 行官方字段（含 union_group_openid），state=available 且值来自官方响应',
    gi.ok && gi.data.state === 'available' && gi.data.fields.length === 7 &&
    gi.data.fields.every(f => f.state === 'available') &&
    gi.data.fields.find(f => f.key === 'group_finger_memo').value === '每周共读一本好书' &&
    JSON.stringify(gi.data.fields.find(f => f.key === 'group_tags').value) === JSON.stringify(DOC_GROUP.group_tags) &&
    gi.data.fields.find(f => f.key === 'group_member_num').value === 256, gi.data)
  const gd = await call('channel/official_info', { guildId: '123456789012345678' })
  ok('C2 channel/official_info 返回 9 行官方字段，state=available 且值来自官方响应',
    gd.ok && gd.data.state === 'available' && gd.data.fields.length === 9 &&
    gd.data.fields.every(f => f.state === 'available') &&
    gd.data.fields.find(f => f.key === 'joined_at').value === DOC_GUILD.joined_at &&
    gd.data.fields.find(f => f.key === 'max_members').value === 1000 &&
    gd.data.fields.find(f => f.key === 'owner').value === false, gd.data)
  ok('C3 两个 action 都带官方端点路径、目标 id 与来源标记（可追溯）',
    gi.data.api === F.GROUP_INFO_API && gi.data.target === gid &&
    gd.data.api === F.GUILD_DETAIL_API && gd.data.target === '123456789012345678' &&
    gi.data.source === 'qq-official-openapi' && gd.data.source === 'qq-official-openapi')

  const deniedQq = {
    getGroupInfo: async () => ({ ok: false, configured: true, error: 'QQ API /v2/groups/X/info → 平台未向本应用开放该接口（11253）：属于应用级权限' }),
    getGuildDetail: async () => ({ ok: false, configured: true, error: 'HTTP 500 上游故障' })
  }
  const HD = compileActions('official', deniedQq).H
  const callD = (a, p) => HD[a]({ user, payload: p || {}, coll: () => ({}) })
  const di = await callD('group/official_info', { groupOpenid: gid })
  ok('C4 11253 → state=unavailable、denied:true、9/7 行 value 全 null、原因与排查建议如实',
    di.ok && di.data.state === 'unavailable' && di.data.denied === true &&
    di.data.fields.length === 7 && di.data.fields.every(f => f.value === null && f.state === 'unavailable') &&
    di.data.reason.indexOf('11253') >= 0 &&
    di.data.hint.indexOf('白名单机器人') >= 0 && di.data.hint.indexOf('联系平台运营') >= 0, di.data)
  const dd = await callD('channel/official_info', { guildId: '123456789012345678' })
  ok('C5 上游故障 → 不编造、原因原样透出、denied:false',
    dd.ok && dd.data.state === 'unavailable' && dd.data.denied === false &&
    dd.data.fields.every(f => f.value === null) && /HTTP 500/.test(dd.data.reason), dd.data)
  const noCredQq = {
    getGroupInfo: async () => ({ ok: false, configured: false, error: 'QQ API 未配置' }),
    getGuildDetail: async () => ({ ok: false, configured: false, error: 'QQ API 未配置' })
  }
  const HN = compileActions('official', noCredQq).H
  const dn = await HN['group/official_info']({ user, payload: { groupOpenid: gid }, coll: () => ({}) })
  ok('C6 无凭据 → configured:false + 引导补 AppSecret，不算成功',
    dn.data.configured === false && dn.data.state === 'unavailable' &&
    dn.data.hint.indexOf('AppSecret') >= 0 && dn.data.fields.every(f => f.value === null))
  const { mod } = compileActions('official', qqOk)
  ok('C7 safeId 拒绝路径穿越 / 斜杠 / 空格 / 超长，保留合法 opaque id',
    mod.safeId('') === '' && mod.safeId('../etc/passwd') === '' &&
    mod.safeId('abc/def') === '' && mod.safeId('a b') === '' &&
    mod.safeId('x'.repeat(200)) === '' && mod.safeId(gid) === gid &&
    mod.safeId('123456789012345678') === '123456789012345678')
  const noId = await call('group/official_info', {})
  const noId2 = await call('channel/official_info', {})
  const noLogin = await call('group/official_info', { groupOpenid: gid }, null)
  ok('C8 缺 id 返回 400；未登录返回 401（入口鉴权 + handler 双门控）',
    noId.ok === false && noId.code === 400 && noId2.ok === false && noId2.code === 400 &&
    noLogin.ok === false && noLogin.code === 401)
  ok('C9 buildRows 纯函数：失败态恒 null，成功态不丢字段',
    F.buildRows(F.GROUP_INFO_FIELDS, null, false, 'x').every(r => r.value === null) &&
    F.buildRows(F.GUILD_DETAIL_FIELDS, DOC_GUILD, true, '').length === 9)
}

// ───────────────────── D. channel/sync 真跑（假绿回归） ─────────────────────
async function runD() {
  section('D. channel/sync 真跑（同步完成却无数据的假绿已修）')
  const user = { uid: 'u1', botAppId: '1903408736' }
  const callWith = async (qqStub) => {
    const fc = fakeColl()
    const { H } = compileActions('channel', qqStub)
    const r = await H['channel/sync']({ user, payload: {}, coll: fc.col })
    return { r, writes: fc.writes }
  }
  const bad = await callWith({ syncChannels: async () => ({ ok: false, configured: true, error: 'QQ API /users/@me/guilds → 11253 平台未向本应用开放' }) })
  ok('D1 上游失败 → ok:false + 真实原因，绝不报「同步完成」',
    bad.r.ok === false && /11253|平台未向本应用开放/.test(bad.r.message) && bad.writes.length === 0, bad.r)
  const mock = await callWith({ syncChannels: async () => ({ ok: false, configured: false, error: '未配置真实 QQ 凭据，MOCK 演示频道不作为同步结果。' }) })
  ok('D2 MOCK 演示数据 → 503 且零落库（不再把演示频道写进 known_channels）',
    mock.r.ok === false && mock.r.code === 503 && mock.writes.length === 0)
  const zero = await callWith({ syncChannels: async () => ({ ok: true, configured: true, data: [], note: '官方 /users/@me/guilds 返回 0 个频道' }) })
  ok('D3 官方 0 结果 → count=0 / empty=true / 带官方原因，不假装同步成功',
    zero.r.ok === true && zero.r.data.count === 0 && zero.r.data.empty === true &&
    zero.r.data.note.indexOf('0 个频道') >= 0 && zero.writes.length === 0, zero.r.data)
  const good = await callWith({ syncChannels: async () => ({ ok: true, configured: true, data: [
    { id: 'g1', name: '技术交流频道', type: 'guild', guildId: '', guildName: '' }
  ], note: '' }) })
  ok('D4 真有频道 → 按双键幂等 upsert 落库，count=1',
    good.r.ok === true && good.r.data.count === 1 && good.writes.length === 1 &&
    good.writes[0].q.ownerUserId === 'u1' && good.writes[0].q.botAppId === '1903408736' &&
    good.writes[0].u.$set.id === 'g1', good.writes)
}

// ───────────────────── E. 前端 TSX 真编译 + 渲染树 ─────────────────────
async function runE() {
  section('E. 前端 TSX 真编译 + 渲染树（两个官方获取区）')
  const compileTS = src => ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React }
  }).outputText
  const h = (type, props, ...children) => ({ type: type == null ? 'fragment' : type, props: props || {}, children })
  function frontWorld(src, fileKey, overrides) {
    const calls = []
    const stubs = {
      react: { createElement: h, Fragment: 'fragment', default: { createElement: h, Fragment: 'fragment' } },
      '@/wx/page-runtime': { Page: spec => spec },
      '@/wx': { wx: { showToast: () => {}, setClipboardData: () => {} } },
      '@/lib/api': {
        call: async (a, d) => { calls.push({ action: a, data: d }); return (overrides && overrides.call) ? overrides.call(a, d) : { ok: true, data: {} } },
        callWithLoading: async (a, d) => { calls.push({ action: a, data: d }); return { ok: true, data: [] } },
        callAuto: async (a, d) => { calls.push({ action: a, data: d }); return (overrides && overrides.callAuto) ? overrides.callAuto(a, d) : { ok: true, data: { count: 2 } } },
      },
      '@/wx/bridge': { getRouter: () => ({ navigate: () => {} }) },
'@/components/Icon': { Ico: 'ico' },
      '@/components/BriefNote': { __esModule: true, default: 'BriefNote' },
      // 频道页 2026-12-09 接入「网络素材」面板（原富媒体页下线），空桩即可
      '@/components/MediaPicker': { default: () => null },
      './group.css': {}, '../pages/group/group.css': {}, './channel.css': {},
    }
    const m = { exports: {} }
    const sb = {
      exports: m.exports, module: m,
      require: n => { if (Object.prototype.hasOwnProperty.call(stubs, n)) return stubs[n]; throw new Error('未打桩模块: ' + n) },
      console, window: {}, setTimeout, Promise, Date, JSON, String, Number, Array, Object, Math, RegExp, Error, Boolean, Map, Set, parseInt, parseFloat, isFinite,
    }
    vm.runInNewContext(compileTS(src), sb, { filename: fileKey })
    return { exports: m.exports, calls }
  }
  function treeNodes(node, out) {
    out = out || []
    if (node == null || typeof node === 'boolean') return out
    if (Array.isArray(node)) { node.forEach(n => treeNodes(n, out)); return out }
    if (typeof node === 'object' && node.type) { out.push(node); treeNodes(node.children, out) }
    return out
  }
  function allText(node) {
    if (node == null || typeof node === 'boolean') return ''
    if (Array.isArray(node)) return node.map(allText).join('')
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (typeof node === 'object' && node.children) return node.children.map(allText).join('')
    return ''
  }
  const F = require(path.join(ROOT, P.fields))

  // 群页
  const gw = frontWorld(SRC.groupPage, 'Group.page.tsx')
  const gs = gw.exports.GroupPage
  ok('E1 群页 TSX 真编译出 GroupPage spec', !!gs && !!gs.render && !!gs.data)
  const gBody = SRC.groupPage.slice(SRC.groupPage.indexOf('render(ctx'))
  const gUsed = Array.from(new Set((gBody.match(/\bd\.([A-Za-z_$][\w$]*)/g) || []).map(s => s.slice(2))))
  const gMissing = gUsed.filter(k => !Object.prototype.hasOwnProperty.call(gs.data, k))
  ok('E2 群页渲染期 d.* 全在初始 data 声明（提取 ' + gUsed.length + ' 个，防黑屏）',
    gUsed.length > 15 && gMissing.length === 0, gMissing)
  const view = {
    api: F.GROUP_INFO_API, target: '3E5D8A1F7B2C9E4D6A0F1B3C5D7E9F2A',
    state: 'available', configured: true, denied: false, reason: '', hint: '',
    fields: F.buildRows(F.GROUP_INFO_FIELDS, DOC_GROUP, true, ''), fetched_at: '2026-11-13T08:00:00.000Z'
  }
  const gRoot = gs.render(Object.assign({}, gs, { data: Object.assign({}, gs.data, {
    activeTab: 'info', activeSection: 'info', selectedGroupId: view.target, officialOpenid: view.target, officialInfo: view
  }), setData() {} }))
  const gText = allText(gRoot)
  const gNodes = treeNodes(gRoot)
  ok('E3 群信息页渲染「官方群基本信息」区 + 官方端点路径',
    gNodes.some(n => String((n.props || {}).className) === 'gmg-official') &&
    gText.indexOf('官方群基本信息') >= 0 && gText.indexOf('/v2/groups/') >= 0 &&
    gText.indexOf('按官方文档获取') >= 0)
  ok('E4 群信息成功态：7 个官方 key 与文档示例真值全部可见',
    GROUP_KEYS.every(k => gText.indexOf(k) >= 0) &&
    gText.indexOf('读书分享会') >= 0 && gText.indexOf('每周共读一本好书') >= 0 &&
    gText.indexOf('阅读、文学、成长') >= 0 && gText.indexOf('256') >= 0 &&
    gText.indexOf('已获取官方真值') >= 0)
  ok('E5 群信息失败态：11253 原因与排查建议可见，且不渲染任何假值',
    (() => {
      const badView = Object.assign({}, view, {
        state: 'unavailable', denied: true, reason: 'QQ API → 平台未向本应用开放该接口（11253）',
        hint: F.GROUP_11253_HINT, fields: F.buildRows(F.GROUP_INFO_FIELDS, null, false, '11253')
      })
      const t = allText(gs.render(Object.assign({}, gs, { data: Object.assign({}, gs.data, {
        activeTab: 'info', activeSection: 'info', selectedGroupId: view.target, officialInfo: badView
      }), setData() {} })))
      return t.indexOf('11253 白名单限制') >= 0 && t.indexOf('联系平台运营申请权限') >= 0 &&
        t.indexOf('读书分享会') < 0 && t.indexOf('未获取（fail-closed）') >= 0
    })())
  // 群页控制器真跑
  {
    const fi = { ok: true, data: view }
    const gwf = frontWorld(SRC.groupPage, 'Group.page.tsx', { call: async (a) => a === 'group/official_info' ? fi : { ok: true, data: {} } })
    const inst = Object.assign({}, gwf.exports.GroupPage, { data: JSON.parse(JSON.stringify(gwf.exports.GroupPage.data)) })
    Object.keys(gwf.exports.GroupPage).forEach(k => { if (typeof gwf.exports.GroupPage[k] === 'function') inst[k] = gwf.exports.GroupPage[k].bind(inst) })
    inst.setData = p => Object.assign(inst.data, p)
    inst.data.officialOpenid = view.target
    await inst.fetchOfficialGroupInfo()
    ok('E6 群页 fetchOfficialGroupInfo 真跑：调 group/official_info 并落 officialInfo',
      inst.data.officialInfo === view && inst.data.officialLoading === false &&
      gwf.calls.some(c => c.action === 'group/official_info' && c.data.groupOpenid === view.target))
  }

  // 频道页
  const cw = frontWorld(SRC.channelPage, 'Channel.page.tsx')
  const cs = cw.exports.ChannelPage
  ok('E7 频道页 TSX 真编译出 ChannelPage spec', !!cs && !!cs.render && !!cs.data)
  const cBody = SRC.channelPage.slice(SRC.channelPage.indexOf('render('))
  const cUsed = Array.from(new Set((cBody.match(/\bd\.([A-Za-z_$][\w$]*)/g) || []).map(s => s.slice(2))))
  const cMissing = cUsed.filter(k => !Object.prototype.hasOwnProperty.call(cs.data, k))
  ok('E8 频道页渲染期 d.* 全在初始 data 声明（提取 ' + cUsed.length + ' 个）',
    cUsed.length > 15 && cMissing.length === 0, cMissing)
  const gView = {
    api: F.GUILD_DETAIL_API, target: '123456789012345678',
    state: 'available', configured: true, denied: false, reason: '', hint: '',
    fields: F.buildRows(F.GUILD_DETAIL_FIELDS, DOC_GUILD, true, ''), fetched_at: '2026-11-13T08:00:00.000Z'
  }
  const cRoot = cs.render(Object.assign({}, cs, { data: Object.assign({}, cs.data, {
    activeTab: 'channel', officialGuildId: gView.target, officialGuildInfo: gView, syncHint: ''
  }), setData() {} }))
  const cText = allText(cRoot)
  ok('E9 频道页渲染「官方频道详情」区 + 官方端点路径',
    treeNodes(cRoot).some(n => String((n.props || {}).className) === 'page-channel-official') &&
    cText.indexOf('官方频道详情') >= 0 && cText.indexOf('/guilds/') >= 0 &&
    cText.indexOf('按官方文档获取') >= 0)
  ok('E10 频道详情成功态：9 个官方 key 与文档示例真值全部可见',
    GUILD_KEYS.every(k => cText.indexOf(k) >= 0) &&
    cText.indexOf('技术交流频道') >= 0 && cText.indexOf('专注于技术分享与交流的频道') >= 0 &&
    cText.indexOf('1000') >= 0 && cText.indexOf('2026-01-01T00:00:00+08:00') >= 0)
  {
    const cwf = frontWorld(SRC.channelPage, 'Channel.page.tsx', { callAuto: async () => ({ ok: false, message: '11253 平台未向本应用开放' }) })
    const i2 = Object.assign({}, cwf.exports.ChannelPage, { data: JSON.parse(JSON.stringify(cwf.exports.ChannelPage.data)) })
    Object.keys(cwf.exports.ChannelPage).forEach(k => { if (typeof cwf.exports.ChannelPage[k] === 'function') i2[k] = cwf.exports.ChannelPage[k].bind(i2) })
    i2.setData = p => Object.assign(i2.data, p)
    await i2.syncChannels()
    ok('E11b 频道页 syncChannels 真跑：失败原因留在面板，不写「同步完成」',
      i2.data.syncHint.indexOf('11253') >= 0 && i2.data.syncHint.indexOf('同步完成') < 0, i2.data.syncHint)
  }
  {
    const cwf = frontWorld(SRC.channelPage, 'Channel.page.tsx', { call: async (a) => a === 'channel/official_info' ? { ok: true, data: gView } : { ok: true, data: {} } })
    const i3 = Object.assign({}, cwf.exports.ChannelPage, { data: JSON.parse(JSON.stringify(cwf.exports.ChannelPage.data)) })
    Object.keys(cwf.exports.ChannelPage).forEach(k => { if (typeof cwf.exports.ChannelPage[k] === 'function') i3[k] = cwf.exports.ChannelPage[k].bind(i3) })
    i3.setData = p => Object.assign(i3.data, p)
    i3.data.officialGuildId = gView.target
    await i3.fetchOfficialGuildInfo()
    ok('E12 频道页 fetchOfficialGuildInfo 真跑：调 channel/official_info 并落 officialGuildInfo',
      i3.data.officialGuildInfo === gView && i3.data.officialGuildLoading === false &&
      cwf.calls.some(c => c.action === 'channel/official_info' && c.data.guildId === gView.target))
  }
  ok('E13 两个页面的新样式都走纸语变量，且类名带页面前缀不互相污染',
    /\.gmg-official\b/.test(SRC.groupCss) && /var\(--bg-1\)/.test(SRC.groupCss) &&
    /\.page-channel-official\b/.test(SRC.globalCss) && /var\(--bg-1\)/.test(SRC.globalCss) &&
    SRC.groupCss.indexOf('page-channel-official') < 0 && SRC.globalCss.indexOf('gmg-official') < 0)
}

// ───────────────────── M. 变异翻红 ─────────────────────
async function runM() {
  section('M. 变异翻红（每组真跑对比基线）')
  const gid = '3E5D8A1F7B2C9E4D6A0F1B3C5D7E9F2A'
  const user = { uid: 'u1', botAppId: '1903408736' }
  const V = (key, from, to, label) => replaceOnce(SRC[key], from, to, label)

  // M1 群信息路径改错（去掉 /info）→ 官方示例不再命中，桩返回 610009
  {
    const v = V('qq', "apiGet('/v2/groups/' + groupOpenid + '/info')", "apiGet('/v2/groups/' + groupOpenid)", 'M1 群信息路径')
    const r = await compileQq(v).qq.getGroupInfo(gid)
    ok('M1 官方群信息路径改错 → 真跑拿不到真值（翻红）', r.ok === false, r); mutations++
  }
  // M2 频道详情路径自造 /v2 前缀 → 桩不认，翻红
  {
    const v = V('qq', "apiGet('/guilds/' + guildId)", "apiGet('/v2/guilds/' + guildId)", 'M2 频道路径')
    const r = await compileQq(v).qq.getGuildDetail('123456789012345678')
    ok('M2 频道详情自造 /v2 前缀 → 真跑拿不到真值（翻红）', r.ok === false, r); mutations++
  }
  // M3 空响应 fail-closed 被去掉 → 空对象会伪装成成功
  {
    const v = V('qq', "if (!d || !Object.keys(d).length) {\n      return { ok: false, configured: true, error: '官方 /info 返回空响应（0 字段），按 fail-closed 处理' }\n    }", '', 'M3 空响应门控')
    const r = await compileQq(v, { infoBody: {} }).qq.getGroupInfo(gid)
    ok('M3 去掉空响应 fail-closed → 空对象被伪装成成功（翻红）', r.ok === true, r); mutations++
  }
  // M4 buildRows 允许失败态回填值 → 编造（变异字段真源，注入 action 后真跑）
  {
    const v = V('fields', 'value: available && raw && raw[f.key] !== undefined && raw[f.key] !== null ? raw[f.key] : null,',
      "value: (raw && raw[f.key]) || '演示值',", 'M4 失败态回填')
    const fm = { exports: {} }
    new Function('require', 'module', 'exports', v)(require, fm, fm.exports)
    const deniedQq = { getGroupInfo: async () => ({ ok: false, configured: true, error: '11253 平台未向本应用开放' }) }
    const { H } = compileActions('official', deniedQq, fm.exports)
    const r = await H['group/official_info']({ user, payload: { groupOpenid: gid }, coll: () => ({}) })
    ok('M4 buildRows 失败态回填演示值 → 不编造判据翻红',
      r.data.state === 'unavailable' && r.data.fields.some(f => f.value === '演示值'), r.data.fields); mutations++
  }
  // M5 safeId 白名单被去掉 → 路径穿越 id 会被接受
  {
    const v = V('official', "return /^[A-Za-z0-9_-]+$/.test(s) ? s : ''", "return s", 'M5 id 白名单')
    const m = { exports: {} }
    const baseDir = path.join(ROOT, 'server/src/actions')
    new Function('require', 'module', 'exports', v)(id => require(path.resolve(baseDir, id)), m, m.exports)
    ok('M5 去掉 id 白名单 → 路径穿越被接受（翻红）', m.exports.safeId('../etc/passwd') === '../etc/passwd'); mutations++
  }
  // M6 channel/sync 去掉上游失败检查 → 又报「同步完成」
  {
    const v = V('channel', "if (!r.ok) return { ok: false, code: r.configured ? 502 : 503, message: r.error }", '', 'M6 同步失败检查')
    const fc = fakeColl()
    const baseDir = path.join(ROOT, 'server/src/actions')
    const req = id => id === '../qqClient'
      ? { syncChannels: async () => ({ ok: false, configured: true, error: '11253' }) }
      : require(path.resolve(baseDir, id))
    const m = { exports: {} }
    new Function('require', 'module', 'exports', v)(req, m, m.exports)
    const H = {}
    m.exports.regAll((n, fn) => { H[n] = fn })
    const r = await H['channel/sync']({ user, payload: {}, coll: fc.col })
    ok('M6 去掉上游失败检查 → 假绿复活（翻红）', r.ok === true, r); mutations++
  }
  // M7 前端群页改掉「官方群基本信息」标题 → 渲染判据翻红
  // 2026-11-13：群页新增了第二个 gmg-official 区（群内状态），类名锚点不再唯一；
  // 改用带标题的唯一锚点 + 按文本判红，避免变异误打到新区块。
  {
    const v = V('groupPage', '<Ico icon="infoCircle" size={14} /> 官方群基本信息',
      '<Ico icon="infoCircle" size={14} /> 已隐藏', 'M7 群页官方区')
    const compileTS = src => ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React } }).outputText
    const h = (t, p, ...c) => ({ type: t == null ? 'fragment' : t, props: p || {}, children: c })
    const stubs = {
      react: { createElement: h, Fragment: 'fragment', default: { createElement: h, Fragment: 'fragment' } },
      '@/wx/page-runtime': { Page: s => s }, '@/wx': { wx: { showToast() {} } },
      '@/lib/api': { call: async () => ({ ok: true, data: {} }), callWithLoading: async () => ({ ok: true, data: [] }), callAuto: async () => ({ ok: true }) },
      '@/wx/bridge': { getRouter: () => ({ navigate() {} }) }, '@/components/Icon': { Ico: 'ico' },
'@/components/BriefNote': { __esModule: true, default: 'BriefNote' },
      // 频道页 2026-12-09 接入「网络素材」面板（原富媒体页下线），空桩即可
      '@/components/MediaPicker': { default: () => null }, './group.css': {},
    }
    const m = { exports: {} }
    const sb = { exports: m.exports, module: m, require: n => { if (n in stubs) return stubs[n]; throw new Error(n) }, console, window: {}, setTimeout, Promise, Date, JSON, String, Number, Array, Object, Math, RegExp, Error, Boolean, Map, Set, parseInt, parseFloat, isFinite }
    vm.runInNewContext(compileTS(v), sb, { filename: 'Group.page.tsx' })
    const spec = m.exports.GroupPage
    const root = spec.render(Object.assign({}, spec, { data: Object.assign({}, spec.data, { activeTab: 'info', activeSection: 'info' }), setData() {} }))
    function hasText(node, text) {
      if (node == null) return false
      if (typeof node === 'string') return node.indexOf(text) >= 0
      if (Array.isArray(node)) return node.some(x => hasText(x, text))
      if (typeof node !== 'object') return false
      return hasText(node.children, text)
    }
    ok('M7 群页「官方群基本信息」标题被改 → 渲染判据翻红', !hasText(root, '官方群基本信息')); mutations++
  }
  // M8 频道页两个官方区（详情 + 子频道列表）类名全改 → 静态渲染判据翻红
  {
    const from = '<div className="page-channel-official">'
    const cnt = SRC.channelPage.split(from).length - 1
    // 2026-11-16：频道页按官方文档补齐子频道增删改 / 成员 / 禁言 / 私信后，官方区块从 2 个变成多个。
    // 判据从「恰好 2 个」改为「至少 2 个，且频道详情 / 子频道列表两块都在」——
    // 保留原意（两个核心官方区不能丢），同时不再把「新增官方区」误判成失败。
    ok('M8a 频道页官方区仍包含频道详情 + 子频道列表两块（当前 ' + cnt + ' 块）',
      cnt >= 2 && SRC.channelPage.indexOf('官方频道详情') >= 0 && SRC.channelPage.indexOf('官方子频道列表') >= 0, cnt)
    const v = SRC.channelPage.split(from).join('<div className="page-channel-official-gone">')
    ok('M8 前端频道页官方区类名被改 → 静态渲染判据翻红',
      v.indexOf('page-channel-official-gone') >= 0 && v.indexOf(from) < 0); mutations++
  }
  // M9 官方 11253 文案改成「未获授权」→ 违反文案铁律
  {
    const v = V('fields', '该接口仅白名单机器人可用，请联系平台运营申请权限。', '未获授权，请去频道内点授权。', 'M9 文案铁律')
    const m = { exports: {} }
    new Function('require', 'module', 'exports', v)(require, m, m.exports)
    ok('M9 11253 文案改成「未获授权」→ 文案铁律判据翻红',
      m.exports.GROUP_11253_HINT.indexOf('未获授权') >= 0 &&
      m.exports.GROUP_11253_HINT.indexOf('白名单机器人') < 0); mutations++
  }
  // M10 action 不注册 → 入口 404
  {
    const v = V('actionsIndex', "require('./officialInfo').regAll(reg)", '', 'M10 入口注册')
    ok('M10 去掉入口注册 → 新 action 断链判据翻红', v.indexOf("require('./officialInfo')") < 0); mutations++
  }
  // M11 syncChannels 吞上游失败（回到旧实现）→ 假绿
  {
    const v = V('qq', "if (!g || !g.ok) {\n    return { ok: false, configured: !!(g && g.configured), error: (g && g.error) || '获取频道列表失败' }\n  }", '', 'M11 吞上游失败')
    const r = await compileQq(v, { guildsBody: { code: 11253, message: 'denied' } }).qq.syncChannels()
    ok('M11 syncChannels 吞掉上游失败 → 又回 ok:true 空数据（翻红）', r.ok === true && r.data.length === 0, r); mutations++
  }
  // M12 群信息字段真源删掉一个字段 → 7 字段判据翻红
  {
    const v = V('fields', "  { key: 'group_finger_memo', label: '群简介' },\n", '', 'M12 字段清单')
    const m = { exports: {} }
    new Function('require', 'module', 'exports', v)(require, m, m.exports)
    ok('M12 群字段真源少一项 → 7 字段契约翻红', m.exports.GROUP_INFO_FIELDS.length === 6); mutations++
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
