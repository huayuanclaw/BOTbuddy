'use strict'
// 守卫：群列表「群名 / 人数」与「/v2/groups/{openid} 不支持的调用」同源修复。
//
// 实测现象（2026-11-06）：群列表只显示「群 · 2178BF」、人数 0；点「查看详情」弹
//   「QQ API /v2/groups/0D1B51... → 不支持的调用」。
// 根因：
//   ① QQ 群事件里**没有**群名与群总人数，known_groups 只能存占位名 + 0；
//   ② group/info 打 GET /v2/groups/{group_openid} —— 官方**根本没有这个端点**，
//      真凭据下必然回「不支持的调用」；/info 又是白名单机器人能力（11253）。
//   ③ 点「查看详情」只刷新数据、不切 Tab ⇒ 用户以为点了没反应。
// 修复口径（不许假绿）：
//   · 群资料只读本地 = 手动命名/人数 > 平台群资料 > 事件自带 > 事件去重「已知成员数」；
//   · 已知成员数只是**下界**，界面写「已知 N 人」，绝不写「共 N 人」；
//   · group/info / group/bot_state 零平台调用；手动资料按 {ownerUserId, botAppId, groupOpenid} 隔离；
//   · 顺手把 qqClient 里其它自造 v2 路径对齐官方（/info、/bot_state、/restrict_chat_setting…）。
// 跑法：cd E:/Desktop/BOTbuddy && node desktop/scripts/verify-group-profile.js

const fs = require('fs')
const path = require('path')
const vm = require('vm')

const DESKTOP = path.join(__dirname, '..')
const ROOT = path.join(DESKTOP, '..')
const R = p => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')
const SERVER = p => R('server/src/' + p)
const CLIENT = p => R('desktop/src/' + p)

let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra).slice(0, 300))) }
}
function check(name, fn) {
  try { ok(name, !!fn()) }
  catch (e) { fail++; console.log('  ✗ ' + name + '  → 抛错 ' + e.message) }
}

// 逐字符状态机剔注释：保留字符串里的 // 与 /*（旧正则会把 task/* 后面的代码整段吞掉）
function stripComments(src) {
  let out = '', state = 'code', quote = ''
  for (let i = 0; i < src.length; i++) {
    const c = src[i], n = src[i + 1]
    if (state === 'code' && (c === '"' || c === "'" || c === '`')) { quote = c; state = 'str'; out += c; continue }
    if (state === 'str') {
      out += c
      if (c === '\\') { out += (n || ''); i++; continue }
      if (c === quote) { state = 'code'; quote = '' }
      continue
    }
    if (state === 'code' && c === '/' && n === '/') { state = 'line'; i++; continue }
    if (state === 'code' && c === '/' && n === '*') { state = 'block'; i++; continue }
    if (state === 'line') { if (c === '\n') { state = 'code'; out += c } continue }
    if (state === 'block') { if (c === '*' && n === '/') { state = 'code'; i++; out += ' ' } continue }
    out += c
  }
  return out
}

const regRaw = SERVER('groupRegistry.js')
const groupsRaw = SERVER('actions/groups.js')
const qqRaw = SERVER('qqClient.js')
const sysRaw = SERVER('actions/system.js')
const pageRaw = CLIENT('pages/group/Group.page.tsx')
const oldGuardRaw = R('desktop/scripts/verify-group-reply.js')

const reg = stripComments(regRaw)
const groups = stripComments(groupsRaw)
const qq = stripComments(qqRaw)
const sys = stripComments(sysRaw)
const page = stripComments(pageRaw)

console.log('=== 0. 提取器自证（防「恒真断言」）===')
const probe = 'const a = "http://x/*y*/"; // 注释里写 group/profile_set 与 /v2/groups/\nlet b = 1 /* 块注释 */\nfunction f(){ return b }'
const stripped = stripComments(probe)
ok('0.1 注释剔除器自证：正文保留、注释里的探针被吃掉',
  stripped.indexOf('let b = 1') >= 0 && stripped.indexOf('function f()') >= 0 &&
  stripped.indexOf('注释里写 group/profile_set') < 0 && stripped.indexOf('http://x/*y*/') >= 0)
ok('0.2 五份源码全部读到且剔注释后保有率 ≥ 60%',
  [regRaw, groupsRaw, qqRaw, sysRaw, pageRaw].every(raw => {
    const s = stripComments(raw)
    return raw.length > 200 && s.length / raw.length >= 0.60
  }))
ok('0.3 关键代码确实被提取（不是只剔出注释）',
  reg.indexOf('function displayGroupProfile') >= 0 && groups.indexOf("reg('group/profile_set'") >= 0 &&
  qq.indexOf('async function getGroupInfo') >= 0 && page.indexOf("callAuto('group/profile_set'") >= 0)

/* ── A. 纯函数真跑（vm 加载真实 CommonJS 模块）── */
console.log('\n=== A. 群资料纯函数真跑 ===')
function loadRegistry() {
  const sandbox = { module: { exports: {} }, exports: {}, require, console, Date, Object, String, Number, Array, Set, Map, RegExp, JSON, Error, Math, isFinite }
  sandbox.exports = sandbox.module.exports
  sandbox.__dirname = path.join(ROOT, 'server', 'src')
  vm.runInNewContext(regRaw, sandbox, { filename: 'groupRegistry.js' })
  return sandbox.module.exports
}
const G = loadRegistry()
const PURE = ['shortGroupId', 'memberOpenidsFromEvents', 'displayGroupProfile', 'normalizeProfileInput',
  'knownGroupDoc', 'learnGroup', 'groupOpenidFrom', 'isRealGroupOpenid']
ok('A0 新增 4 个纯函数 + 原有函数全部可执行（先断言提取数 > 0）',
  PURE.length === 8 && PURE.every(k => typeof G[k] === 'function'))

const GID = '0D1B51B3C9EAA60E0F87275AA82178BF'
const SCOPE = { ownerUserId: 'u_real', botAppId: '1903408736' }
ok('A1 shortGroupId 只留尾号（与界面「群 · 2178BF」一致）',
  G.shortGroupId(GID) === '2178BF' && G.shortGroupId('ABC') === 'ABC')

const doc0 = G.knownGroupDoc({ group_openid: GID }, SCOPE, '1903408736', new Date(0))
ok('A2 事件不带群名/人数 ⇒ 占位名 + 独立槽位（绝不编造）',
  doc0.name === '群 · 2178BF' && doc0.nameSource === 'placeholder' &&
  doc0.memberCount === 0 && doc0.memberCountSource === 'unknown' &&
  doc0.manualMemberCount === 0 && doc0.eventMemberCount === 0)
ok('A3 事件带 group_info.group_name 也能取到真名',
  G.knownGroupDoc({ group_openid: GID, group_info: { group_name: '花园养护交流群' } }, SCOPE, '1903408736', new Date(0)).name === '花园养护交流群')

const events = [
  { botAppId: '1903408736', groupOpenid: GID, openid: 'MEMBER_AAAAAA' },
  { botAppId: '1903408736', groupOpenid: GID, openid: 'MEMBER_BBBBBB' },
  { botAppId: '1903408736', groupOpenid: GID, openid: 'MEMBER_AAAAAA' },
  { botAppId: '1903408736', d: { group_openid: GID, author: { member_openid: 'MEMBER_CCCCCC' } } },
  { botAppId: '1903408736', groupOpenid: GID, openid: 'x' }, // 过短脏值不计
  { botAppId: 'bot_demo_1', groupOpenid: GID, openid: 'DEMO_MEMBER' },
  { botAppId: '1903408736', groupOpenid: 'g_10001', openid: 'FAKE_GROUP_MEMBER' }
]
const byGroup = G.memberOpenidsFromEvents(events)
ok('A4 已知成员按群去重、排除演示机器人/假群/脏 openid',
  byGroup.get(GID).size === 3 && !byGroup.has('g_10001') &&
  byGroup.get(GID).has('MEMBER_CCCCCC') && !byGroup.get(GID).has('DEMO_MEMBER'))

check('A5 displayGroupProfile 五档来源优先级全对', () => {
  const manual = G.displayGroupProfile({ ...doc0, name: '测试群', nameSource: 'manual', manualMemberCount: 128, memberCountSource: 'manual' }, 3)
  const platform = G.displayGroupProfile({ ...doc0, nameSource: 'platform', platformMemberCount: 64, memberCountSource: 'platform' }, 3)
  const ev = G.displayGroupProfile({ ...doc0, memberCount: 50, memberCountSource: 'event' }, 3)
  const known = G.displayGroupProfile(doc0, 3)
  const none = G.displayGroupProfile(doc0, 0)
  return manual.memberLabel === '128 人（手动填写）' && manual.nameLabel === '手动命名' &&
    platform.memberLabel === '64 人（平台群资料）' && ev.memberLabel === '50 人（事件）' &&
    known.memberLabel === '已知 3 人' && known.memberCountSource === 'local-events' &&
    none.memberLabel === '平台未提供' && none.memberCount === 0
})
ok('A6 「已知成员数」只当下界，绝不写成「共 N 人」',
  G.displayGroupProfile(doc0, 7).memberLabel.indexOf('已知') === 0 &&
  G.displayGroupProfile(doc0, 7).memberLabel.indexOf('共') < 0)
check('A7 normalizeProfileInput 校验：合法 / 清空 / 非法一律分得清', () => {
  const a = G.normalizeProfileInput({ name: '  测试群  ', memberCount: '128' })
  const b = G.normalizeProfileInput({ name: '', memberCount: '' })
  const c = G.normalizeProfileInput({ memberCount: '12abc' })
  const d = G.normalizeProfileInput({ memberCount: '-1' })
  const e = G.normalizeProfileInput({ memberCount: '999999999' })
  const f = G.normalizeProfileInput({ name: '<script>alert(1)</script>' })
  return a.name === '测试群' && a.memberCount === 128 && !a.error &&
    b.name === '' && b.clearMemberCount === true &&
    !!c.error && !!d.error && !!e.error && f.name.indexOf('<') < 0
})

/* ── B. 端到端真跑：假库 + qqClient stub（任何平台调用都会记下来并抛错）── */
console.log('\n=== B. 端到端真跑（group/list / info / bot_state / profile_set）===')
function loadHandlers() {
  const calls = []
  const qqStub = new Proxy({}, {
    get: (_t, k) => async () => { calls.push(String(k)); throw new Error('不该调用平台接口：' + String(k)) }
  })
  const map = {
    '../qqClient': qqStub,
    './_common': require(path.join(ROOT, 'server', 'src', 'actions', '_common')),
    '../groupRegistry': require(path.join(ROOT, 'server', 'src', 'groupRegistry')),
    '../groupEvents': require(path.join(ROOT, 'server', 'src', 'groupEvents')),
    // groups.js 还会引用官方字段真源（群资料 12 字段），漏了这条守卫会直接抛
    // `unexpected require`，把真正的断言失败埋掉。
    '../data/officialApiFields': require(path.join(ROOT, 'server', 'src', 'data', 'officialApiFields')),
    '../qqGateway': { statusAll: () => [] }
  }
  const sandbox = {
    module: { exports: {} }, exports: {},
    require: n => { if (!(n in map)) throw new Error('unexpected require: ' + n); return map[n] },
    console, Date, Object, String, Number, Array, Set, Map, RegExp, JSON, Error, Math, isFinite, Promise
  }
  sandbox.exports = sandbox.module.exports
  vm.runInNewContext(groupsRaw, sandbox, { filename: 'groups.js' })
  const H = {}
  sandbox.module.exports.regAll((name, fn) => { H[name] = fn })
  return { H, calls }
}

function fakeDb() {
  const store = {
    known_groups: [Object.assign({}, G.knownGroupDoc({ group_openid: GID }, SCOPE, '1903408736', new Date(0)))],
    group_messages: [
      { botAppId: '1903408736', appId: '1903408736', groupOpenid: GID, direction: 'in', openid: 'MEMBER_AAAAAA', content: '帮助' },
      { botAppId: '1903408736', appId: '1903408736', groupOpenid: GID, direction: 'in', openid: 'MEMBER_BBBBBB', content: '帮助' },
      { botAppId: '1903408736', appId: '1903408736', groupOpenid: GID, direction: 'in', openid: 'MEMBER_AAAAAA', content: '再来一条' },
      { botAppId: '1903408736', appId: '1903408736', groupOpenid: GID, direction: 'out', openid: 'BOT_OUT_OPENID', content: '回复' },
      { botAppId: '9999999999', appId: '9999999999', groupOpenid: GID, direction: 'in', openid: 'OTHER_BOT_MEMBER', content: '别人的' }
    ],
    webhook_events: [
      { _id: 'e1', botAppId: '1903408736', appId: '1903408736', t: 'GROUP_MEMBER_ADD',
        d: { group_openid: GID, author: { member_openid: 'MEMBER_CCCCCC' } } }
    ],
    user_bots: [{ appId: '1903408736', botAppId: '1903408736', ownerUserId: 'u_real' }],
    group_welcomes: []
  }
  const rows = n => (store[n] = store[n] || [])
  const match = (d, q) => Object.keys(q || {}).every(k => {
    const w = q[k]
    if (w && typeof w === 'object' && '$ne' in w) return d[k] !== w.$ne
    if (w && typeof w === 'object') return true
    return String(d[k]) === String(w)
  })
  return {
    _store: store,
    collection(n) {
      return {
        findOne: async q => rows(n).find(d => match(d, q)) || null,
        find: q => ({ toArray: async () => rows(n).filter(d => match(d, q || {})) }),
        countDocuments: async q => rows(n).filter(d => match(d, q || {})).length,
        insertOne: async d => { rows(n).push(Object.assign({}, d)); return { ok: 1 } },
        updateOne: async (q, u) => {
          const d = rows(n).find(x => match(x, q))
          if (d && u && u.$set) Object.assign(d, u.$set)
          return { modifiedCount: d ? 1 : 0 }
        }
      }
    }
  }
}

async function main() {
  const { H, calls } = loadHandlers()
  const db = fakeDb()
  const user = { uid: 'u_real', botAppId: '1903408736' }
  const call = (name, payload, u) => {
    if (!H[name]) throw new Error('未注册 action: ' + name)
    return H[name]({ user: u || user, payload: payload || {}, coll: n => db.collection(n) })
  }

  ok('B0 后端确实注册了 5 个群资料相关 action',
    ['group/list', 'group/info', 'group/bot_state', 'group/profile_set', 'group/sync'].every(a => typeof H[a] === 'function'))

  const list0 = await call('group/list')
  const g0 = (list0.data || [])[0] || {}
  ok('B1 未手动设置时：群名如实标占位 +「待命名」，人数列不再是假的「0」',
    list0.ok && list0.data.length === 1 && g0.groupOpenid === GID &&
    g0.name === '群 · 2178BF' && g0.nameLabel === '待命名' &&
    g0.memberLabel !== '0' && g0.memberLabel.indexOf('0 人') < 0)
  const list1 = await call('group/list')
  const g1 = (list1.data || [])[0] || {}
  ok('B2 已知成员数 = 3（两条重复消息去重 + 入群事件，排除出站/别的机器人）',
    g1.knownMemberCount === 3 && g1.memberLabel === '已知 3 人' &&
    g1.memberCountSource === 'local-events' && g1.memberCount === 3)

  const info = await call('group/info', { groupOpenid: GID })
  ok('B3 group/info 只读本地：ok:true、带来源说明、绝不弹「不支持的调用」',
    info.ok && info.data && info.data.group_openid === GID &&
    info.data.group_name === '群 · 2178BF' && info.data.known_member_count === 3 &&
    info.data.platform === 'not-available' &&
    info.data.platform_hint.indexOf('平台未向本应用开放') >= 0)
  const state = await call('group/bot_state', { groupOpenid: GID })
  ok('B4 group/bot_state 本地判定「已加入」，不再打 /bot/status',
    state.ok && state.data.joined === true && state.data.source === 'local-events')

  const saved = await call('group/profile_set', { groupOpenid: GID, name: '花园养护交流群', memberCount: '128' })
  const list2 = await call('group/list')
  const g2 = (list2.data || [])[0] || {}
  ok('B5 手动设置后群列表真的显示群名 + 人数',
    saved.ok && g2.name === '花园养护交流群' && g2.nameLabel === '手动命名' &&
    g2.memberLabel === '128 人（手动填写）' && g2.memberCount === 128)

  // 新事件到达（QQ 偶尔带真群名）绝不能覆盖用户手动填的资料
  await G.learnGroup({ collection: n => db.collection(n) },
    { group_openid: GID, group_name: '事件里的名字' }, SCOPE, '1903408736')
  const list3 = await call('group/list')
  const g3 = (list3.data || [])[0] || {}
  ok('B6 后续群事件不覆盖手动命名 / 手动人数（learnGroup 优先级）',
    g3.name === '花园养护交流群' && g3.memberLabel === '128 人（手动填写）' &&
    db._store.known_groups[0].manualMemberCount === 128)

  const cleared = await call('group/profile_set', { groupOpenid: GID, name: '花园养护交流群', memberCount: '' })
  const list4 = await call('group/list')
  ok('B7 清空手动人数精确回退到事件统计（不残留 128、不写「0 人」）',
    cleared.ok && list4.data[0].memberLabel === '已知 3 人' &&
    db._store.known_groups[0].manualMemberCount === 0)
  const renamed = await call('group/profile_set', { groupOpenid: GID, name: '', memberCount: '' })
  const list5 = await call('group/list')
  ok('B8 清空群名恢复占位名并标「待命名」',
    renamed.ok && list5.data[0].name === '群 · 2178BF' && list5.data[0].nameLabel === '待命名')

  const badCount = await call('group/profile_set', { groupOpenid: GID, memberCount: '12abc' })
  ok('B9 非法人数被拒（不往库里写 NaN）', badCount.ok === false && badCount.code === 400 && !!badCount.message)
  const noLogin = await call('group/profile_set', { groupOpenid: GID, name: 'x' }, {})
  const noBot = await call('group/profile_set', { groupOpenid: GID, name: 'x' }, { uid: 'u_real', botAppId: '' })
  const otherUser = await call('group/profile_set', { groupOpenid: GID, name: '串号' }, { uid: 'someone_else', botAppId: '1903408736' })
  const otherBot = await call('group/profile_set', { groupOpenid: GID, name: '串号' }, { uid: 'u_real', botAppId: '9999999999' })
  ok('B10 未登录 401 / 缺 botAppId 403 / 跨用户与跨机器人 404（双键隔离）',
    noLogin.code === 401 && noBot.code === 403 && otherUser.code === 404 && otherBot.code === 404)
  ok('B11 越权写入没有改动本群资料', db._store.known_groups[0].name === '群 · 2178BF')
  ok('B12 全程 0 次平台接口调用（证明不再打不存在的 /v2/groups/{openid}）',
    calls.length === 0, calls)

  /* ── C. 静态接线契约 ── */
  console.log('\n=== C. 静态接线契约（防以后改回旧路径 / 旧占位）===')
  ok('C1 groups.js 不再调用 qq.getGroupInfo / qq.getBotState / qq.getGroupList',
    groups.indexOf('qq.getGroupInfo') < 0 && groups.indexOf('qq.getBotState') < 0 &&
    groups.indexOf('qq.getGroupList') < 0)
  ok('C2 group/profile_set 的 where 带双键 + groupOpenid（不按 id 全表 update）',
    groups.indexOf('function groupWhere') >= 0 && groups.indexOf('groupWhere(user, gid)') >= 0 &&
    /findOne\(groupWhere\(user, gid\)\)/.test(groups))
  ok('C3 应用级未开放的文案按 ㉔ 铁律写「平台未向本应用开放」',
    groups.indexOf('平台未向本应用开放群资料接口') >= 0 &&
    groups.indexOf('未获授权') < 0)
  const glStart = qqRaw.indexOf('async function getGroupList()')
  const glBlock = qqRaw.slice(glStart, qqRaw.indexOf('async function generateUrlLink'))
  ok('C4 getGroupList 不再打 /v2/groups，也不拿演示群冒充真数据',
    glStart >= 0 && glBlock.indexOf('QQ 官方未提供') >= 0 &&
    glBlock.indexOf('apiGet') < 0 && glBlock.indexOf('祝桥生活圈') < 0)
  ok('C5 qqClient 群接口路径对齐官方 v2',
    qq.indexOf("+ '/info')") >= 0 && qq.indexOf("+ '/bot_state')") >= 0 &&
    qq.indexOf("+ '/restrict_chat_setting'") >= 0 && qq.indexOf("+ '/join_request_list'") >= 0 &&
    qq.indexOf('/bot/status') < 0 && qq.indexOf('/join-request/list') < 0 &&
    qq.indexOf('/members/mute') < 0 && qq.indexOf("'/mute'") < 0)
  ok('C6 11253/610009 错误码翻成人话（不再只丢「不支持的调用」）',
    qqRaw.indexOf('11253:') >= 0 && qqRaw.indexOf('610009:') >= 0 &&
    qq.indexOf('hintOf(j.code') >= 0)
  ok('C7 深度自检改用换取 access_token 测连通性，不再依赖不存在的群列表接口',
    sys.indexOf('verifyCredential') >= 0 && sys.indexOf('getGroupList') < 0)
  ok('C8 前端展示 memberLabel / 来源标签 / 官方资料提示，并提供保存入口',
    page.indexOf('memberLabel') >= 0 && page.indexOf('nameLabel') >= 0 &&
    page.indexOf('officialName') >= 0 && page.indexOf('gmg-hint') >= 0 &&
    page.indexOf('设置群资料') >= 0 &&
    page.indexOf("callAuto('group/profile_set'") >= 0)
  ok('C9 前端不再把 memberCount 直接当人数渲染（旧「0」列）',
    page.indexOf('<td>{g.memberCount}</td>') < 0 && page.indexOf("' (' + (g.memberCount") < 0)
  ok('C10 点「查看详情」真的切到群详情分区（旧实现只刷新不切页）',
    page.indexOf("activeSection: 'info'") >= 0 && page.indexOf('ctx.selectGroupForDetail(g.groupId)') >= 0)
  ok('D1 旧守卫 A0 已随导出演进改为 21 个函数（防假回归）',
    oldGuardRaw.indexOf("PURE.length === 21") >= 0 &&
    oldGuardRaw.indexOf("'displayGroupProfile'") >= 0 &&
    oldGuardRaw.indexOf("'recordGatewayEvent'") >= 0)

  console.log('\n=== E. 官方群资料自动回填（群名 / 人数）真跑 ===')
  // 从真实 TSX 里抠出纯函数，剥掉 TS 注解后 vm 真跑；不复制实现，防止守卫与实现漂移。
  const helperSrc = pageRaw
    .slice(pageRaw.indexOf('export function officialProfileFromView'), pageRaw.indexOf('const EVENT_FILTERS'))
    .replace('export function', 'function')
    .replace(/: any/g, '').replace(/: string/g, '')
  const helperSandbox = { module: { exports: {} }, String, Number, Array, Object }
  helperSandbox.exports = helperSandbox.module.exports
  vm.runInNewContext(helperSrc, helperSandbox, { filename: 'officialProfileFromView.js' })
  const P = helperSandbox.officialProfileFromView
  ok('E0 纯函数已从真实源码抠出并可调用', typeof P === 'function')
  const okView = {
    ok: true,
    data: {
      state: 'available', reason: '',
      fields: [
        { key: 'group_name', state: 'available', value: '机器人🤖' },
        { key: 'group_member_num', state: 'available', value: 22 }
      ]
    }
  }
  const p1 = P(okView)
  ok('E1 官方真值映射：group_name / group_member_num 逐字回填',
    p1.ok === true && p1.name === '机器人🤖' && p1.count === 22 && p1.hasName && p1.hasCount, p1)
  const badView = {
    ok: true,
    data: {
      state: 'unavailable', reason: '11253 应用无接口访问权限',
      fields: [
        { key: 'group_name', state: 'unavailable', value: null },
        { key: 'group_member_num', state: 'unavailable', value: null }
      ]
    }
  }
  const p2 = P(badView)
  ok('E2 官方不可用：绝不回填占位名/已知人数',
    p2.ok === false && p2.name === '' && p2.count === 0 && !p2.hasName && !p2.hasCount &&
    /11253/.test(p2.reason), p2)
  ok('E3 beginEdit 真调 group/official_apply（获取并保存一次完成）',
    page.indexOf("call('group/official_apply', { groupOpenid: gid })") >= 0 &&
    page.indexOf('info.hasName ? info.name') >= 0 &&
    page.indexOf('info.hasCount ? String(info.count)') >= 0 &&
    page.indexOf('profileOfficialApplied') >= 0 &&
    page.indexOf('profileAutoLoading') >= 0)
  ok('E4 用户手改输入即降级为手动保存；未手改再次保存仍走官方同步',
    page.indexOf('profileOfficialApplied: false })') >= 0 &&
    page.indexOf("this.data.profileOfficialApplied\n        ? await callAuto('group/official_apply'") >= 0 &&
    page.indexOf(": await callAuto('group/profile_set'") >= 0)
  const officialRaw = R('server/src/actions/officialInfo.js')
  ok('E5 后端把官方值写平台槽位（非手动槽位），且写前校验群登记归属',
    officialRaw.indexOf("reg('group/official_apply'") >= 0 &&
    officialRaw.indexOf('platformMemberCount: count') >= 0 &&
    officialRaw.indexOf("nameSource: name ? 'platform' : 'placeholder'") >= 0 &&
    officialRaw.indexOf('manualMemberCount: 0') >= 0 &&
    officialRaw.indexOf('未找到该群记录（只能同步本机器人已登记的群）') >= 0)

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===')
  if (fail) process.exitCode = 1
}

main().catch(e => { fail++; console.error('守卫自身抛错：' + (e && e.stack || e)); process.exitCode = 1 })
