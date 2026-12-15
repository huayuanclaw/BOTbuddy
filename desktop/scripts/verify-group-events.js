'use strict'
// 守卫：补齐小程序 group.js 的「群进退事件记录」，并清掉群管理页的假成功。
//
// 实测现象（2026-11-06）：桌面端群管理页的禁言 / 欢迎词 / 入群审批 / 发消息都点不出结果，
//   还有「QQ API /v2/groups/{openid} → 不支持的调用」；小程序 group.js 里唯一不依赖
//   11253 白名单、靠本地事件就能用的「进退事件记录」在桌面端被漏掉了。
// 修复口径：
//   ① 新增 groupEvents.js 纯函数：官方事件名 → 7 类筛选、北京时间、双键精筛、按 msg_id 去重；
//   ② 新增 group/events：只读 webhook_events + group_messages，零平台调用，「全部」也不跨账号；
//   ③ 欢迎词改为本地可写（welcome_save / welcome_delete），发消息补 msg_id；
//   ④ MOCK 演示数据不再算成功，approve_join 不再无条件 applied:true；
//   ⑤ 页面如实标注「平台未向本应用开放（11253）」，不放点了弹成功的占位按钮。
// 跑法：cd E:/Desktop/BOTbuddy && node desktop/scripts/verify-group-events.js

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
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra).slice(0, 320))) }
}
function check(name, fn) {
  try { ok(name, !!fn()) }
  catch (e) { fail++; console.log('  ✗ ' + name + '  → 抛错 ' + e.message) }
}

// 逐字符状态机剔注释：保留字符串里的 // 与 /*，避免正则把后面的代码整段吞掉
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

const evRaw = SERVER('groupEvents.js')
const groupsRaw = SERVER('actions/groups.js')
const pageRaw = CLIENT('pages/group/Group.page.tsx')
const cssRaw = CLIENT('pages/group/group.css')
const qqRaw = SERVER('qqClient.js')
const regRaw = SERVER('groupRegistry.js')
const gwRaw = SERVER('qqGateway.js')

const ev = stripComments(evRaw)
const groups = stripComments(groupsRaw)
const page = stripComments(pageRaw)
const qq = stripComments(qqRaw)
const gw = stripComments(gwRaw)

console.log('=== 0. 提取器自证（防恒真断言）===')
const probe = 'const a = "http://x/*y*/"; // 注释里写 group/events 与 假成功\nlet b = 1 /* 块注释 */\nfunction f(){ return b }'
const stripped = stripComments(probe)
ok('0.1 注释剔除器自证：正文保留、注释里的探针被吃掉',
  stripped.indexOf('let b = 1') >= 0 && stripped.indexOf('function f()') >= 0 &&
  stripped.indexOf('注释里写 group/events') < 0 && stripped.indexOf('http://x/*y*/') >= 0)
ok('0.2 七份源码全部读到，剔注释后保有率 ≥ 60%',
  [evRaw, groupsRaw, pageRaw, cssRaw, qqRaw, regRaw, gwRaw].every(raw => {
    const s = stripComments(raw)
    return raw.length > 200 && s.length / raw.length >= 0.60
  }))
ok('0.3 关键代码确实被提取（不是只剔出注释）',
  ev.indexOf('function buildEventResult') >= 0 && groups.indexOf("reg('group/events'") >= 0 &&
  page.indexOf('EVENT_FILTERS') >= 0 && page.indexOf("call('group/events'") >= 0)

/* ── A. 纯函数 vm 真跑 ── */
console.log('\n=== A. groupEvents 纯函数真跑 ===')
function loadEventsModule() {
  const sandbox = {
    module: { exports: {} }, exports: {}, require,
    console, Date, Object, String, Number, Array, Set, Map, RegExp, JSON, Error, Math, isFinite, Promise
  }
  sandbox.exports = sandbox.module.exports
  vm.runInNewContext(evRaw, sandbox, { filename: 'groupEvents.js' })
  return sandbox.module.exports
}
const E = loadEventsModule()
const PURE = ['eventTypeOf', 'groupIdOf', 'shortOpenid', 'fmtBeijing', 'tsMsOf',
  'isFakeGroupName', 'cleanText', 'roleLabel', 'normalizeEvent', 'dedupeEvents',
  'filterRows', 'buildEventResult']
ok('A0 导出的 12 个纯函数全部可执行（先断言提取数 > 0）',
  PURE.length === 12 && PURE.every(k => typeof E[k] === 'function'))
ok('A0b 模块刻意零 require（守卫可 vm 真跑，不碰平台/数据库）', ev.indexOf('require(') < 0)

const GID = '0D1B51B3C9EAA60E0F87275AA82178BF'
ok('A1 七个官方群事件名映射到小程序筛选值',
  E.eventTypeOf({ t: 'GROUP_MEMBER_ADD' }) === 'ADD' &&
  E.eventTypeOf({ t: 'GROUP_MEMBER_REMOVE' }) === 'REMOVE' &&
  E.eventTypeOf({ t: 'GROUP_ADD_ROBOT' }) === 'BOT_ADD' &&
  E.eventTypeOf({ t: 'GROUP_DEL_ROBOT' }) === 'BOT_DEL' &&
  E.eventTypeOf({ t: 'GROUP_MSG_RECEIVE' }) === 'MSG_ON' &&
  E.eventTypeOf({ t: 'GROUP_MSG_REJECT' }) === 'MSG_OFF' &&
  E.eventTypeOf({ t: 'GROUP_AT_MESSAGE_CREATE' }) === 'MSG_SEND' &&
  E.eventTypeOf({ t: 'GROUP_MESSAGE_CREATE' }) === 'MSG_SEND')
ok('A2 兼容 kind 分类与云端已归一化的历史行',
  E.eventTypeOf({ kind: 'group_member_add' }) === 'ADD' &&
  E.eventTypeOf({ type: 'BOT_DEL' }) === 'BOT_DEL' &&
  E.eventTypeOf({ rawType: 'GROUP_MESSAGE_CREATE' }) === 'MSG_SEND')
ok('A3 C2C / 论坛 / 自检噪音一律不进进退记录',
  ['C2C_MESSAGE_CREATE', 'FORUM_THREAD_CREATE', 'READY', 'RESUMED', ''].every(t => E.eventTypeOf({ t }) === ''))
ok('A4 groupIdOf 只认官方 group_openid 字段，缺就为空（fail-closed）',
  E.groupIdOf({ d: { group_openid: GID } }) === GID &&
  E.groupIdOf({ groupOpenid: GID }) === GID &&
  E.groupIdOf({ d: { author: {} } }) === '')
ok('A5 shortOpenid 缩成「前 8…后 4」，绝不整串 32 位直出',
  E.shortOpenid(GID) === '0D1B51B3…78BF' && E.shortOpenid('ABC') === 'ABC')
ok('A6 fmtBeijing 北京时间 00:xx 不写成 24:xx（且不依赖 toLocaleString）',
  E.fmtBeijing(new Date('2026-11-06T16:05:00Z')) === '2026-11-07 00:05:00' &&
  E.fmtBeijing(1730886300) === E.fmtBeijing(1730886300 * 1000))
ok('A7 isFakeGroupName 识别占位名 / 纯 hex / openid 冒充群名',
  E.isFakeGroupName('群 · 2178BF', GID) && E.isFakeGroupName(GID, GID) &&
  E.isFakeGroupName('', GID) && !E.isFakeGroupName('花园养护交流群', GID))
ok('A8 cleanText 剔除 <@!hex> / [@昵称] 前缀，不吞正文',
  E.cleanText('<@!ABCDEF12> [@机器人]  帮助  浇水', 160) === '帮助 浇水' &&
  E.cleanText('@花园小助手 帮助', 160).indexOf('帮助') >= 0)
ok('A9 roleLabel 只认 owner / admin',
  E.roleLabel('owner') === '群主' && E.roleLabel('admin') === '管理员' && E.roleLabel('member') === '')

const msgRow = {
  _id: 'gm1', _src: 'group_messages', botAppId: '1903408736', groupOpenid: GID,
  direction: 'in', rawType: 'GROUP_AT_MESSAGE_CREATE', msgId: 'MSG_0001',
  openid: 'MEMBER_AAAAAA', cleanContent: '帮助', createdAt: new Date('2026-11-06T04:00:00Z')
}
const n1 = E.normalizeEvent(msgRow, { [GID]: '花园养护交流群' })
ok('A10 normalizeEvent：群名从 known_groups 反查，且绝不回退 openid',
  n1.groupName === '花园养护交流群' && n1._gname === '花园养护交流群' &&
  n1.groupId === GID && n1._groupShort === '0D1B51B3…78BF')
ok('A11 normalizeEvent：群发言带正文 / msg_id / 类型标签 / 时间',
  n1.type === 'MSG_SEND' && n1._typeLabel === '群发言' && n1.content === '帮助' &&
  n1.msgId === 'MSG_0001' && n1.time === '2026-11-06 12:00:00' && n1._dedupeKey === 'm:MSG_0001')
const n2 = E.normalizeEvent(msgRow, { [GID]: '群 · 2178BF' })
ok('A12 占位群名不当真名：宁可显示「群 尾号」也不冒充',
  n2.groupName === '' && n2._gname.indexOf('0D1B51B3') >= 0)
ok('A13 dedupeEvents 按 msg_id 精确折叠，保留信息更全的一条',
  (() => {
    const a = E.normalizeEvent(msgRow, {})
    const b = E.normalizeEvent({ ...msgRow, _id: 'gm2', cleanContent: '' }, {})
    const out = E.dedupeEvents([b, a])
    return out.length === 1 && out[0].content === '帮助'
  })())
ok('A14 dedupeEvents 无去重键的记录不去重（宁多不少）',
  E.dedupeEvents([{ _dedupeKey: '', x: 1 }, { _dedupeKey: '', x: 2 }]).length === 2)

const mk = (t, app, extra) => Object.assign({
  _id: 'e_' + Math.random(), botAppId: app, appId: app, t,
  d: { group_openid: GID, timestamp: 1730886300 }
}, extra || {})
const rowsMixed = [
  mk('GROUP_MEMBER_ADD', '1903408736'),
  mk('GROUP_MEMBER_ADD', '1903408736'),
  mk('GROUP_AT_MESSAGE_CREATE', '1903408736'),
  mk('GROUP_MEMBER_REMOVE', '9999999999'),
  mk('GROUP_MEMBER_ADD', 'bot_demo_1'),
  mk('GROUP_MEMBER_ADD', '1903408736', { ownerUserId: 'someone_else' }),
  { botAppId: '1903408736', t: 'C2C_MESSAGE_CREATE', d: { group_openid: GID } },
  { botAppId: '1903408736', t: 'GROUP_MEMBER_ADD', d: {} } // 缺 group_openid → 不算群事件
]
const OWNER = 'u_real'
const ALLOWED = new Set(['1903408736'])
const fAll = E.filterRows(rowsMixed, { allowedAppIds: ALLOWED, ownerUserId: OWNER, filter: 'all' })
ok('A15 filterRows 双键精筛：别的机器人 / 演示机器人 / 别的账号 / 噪音 / 无群 id 全部排除',
  fAll.rows.length === 3 && fAll.rawTotal === rowsMixed.length)
ok('A16 filterRows 类型筛选下推到服务端（不靠前端只看当前页）',
  E.filterRows(rowsMixed, { allowedAppIds: ALLOWED, ownerUserId: OWNER, filter: 'ADD' }).rows.length === 2 &&
  E.filterRows(rowsMixed, { allowedAppIds: ALLOWED, ownerUserId: OWNER, filter: 'MSG_SEND' }).rows.length === 1 &&
  E.filterRows(rowsMixed, { allowedAppIds: ALLOWED, ownerUserId: OWNER, filter: 'REMOVE' }).rows.length === 0)
ok('A17 allowed 为空（user_bots 查不到归属）时一条都不返回，fail-closed',
  E.filterRows(rowsMixed, { allowedAppIds: new Set(), ownerUserId: OWNER, filter: 'all' }).rows.length === 0)

const built = E.buildEventResult(rowsMixed, {
  allowedAppIds: ALLOWED, ownerUserId: OWNER, filter: 'all', size: 2,
  botAppId: '1903408736', groupNames: {}
})
ok('A18 buildEventResult 给齐小程序要的统计：current / total / _filteredTotal / _rawTotal',
  built.current === 2 && built.total === 2 && built._filteredTotal === 2 &&
  built._rawTotal === rowsMixed.length && built._botAppId === '1903408736')
ok('A19 buildEventResult 按时间倒序且 size 真截断',
  built.list.length === 2 && built.list.every((x, i, a) => i === 0 || a[i - 1].timestamp >= x.timestamp))
ok('A20 当前机器人 0 条但本进程有数据时，hint 提示切「全部」',
  E.buildEventResult(rowsMixed, { allowedAppIds: new Set(['000']), ownerUserId: OWNER, botAppId: '000' })._hint.indexOf('全部') >= 0)

/* ── B. 端到端真跑：假库 + qqClient 打桩（任何平台调用都会记下来并抛错）── */
console.log('\n=== B. 端到端真跑（group/events / 欢迎词 / 去假成功）===')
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
    // groups.js 现在还会引用官方字段真源（群资料 12 字段），漏了这条守卫会直接抛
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
  return { H, calls, qqStub }
}

function matchOne(d, q) {
  return Object.keys(q || {}).every(k => {
    const w = q[k]
    if (w && typeof w === 'object' && '$in' in w) return w.$in.map(String).indexOf(String(d[k])) >= 0
    if (w && typeof w === 'object' && '$ne' in w) return d[k] !== w.$ne
    if (w && typeof w === 'object') return true
    return String(d[k]) === String(w)
  })
}
function matchDoc(d, q) {
  if (q && Array.isArray(q.$or)) return q.$or.some(sub => matchOne(d, sub))
  return matchOne(d, q)
}
function fakeDb() {
  const store = {
    known_groups: [{
      ownerUserId: OWNER, botAppId: '1903408736', appId: '1903408736',
      groupOpenid: GID, groupId: GID, name: '群 · 2178BF', nameSource: 'placeholder',
      memberCount: 0, memberCountSource: 'unknown', alive: true
    }],
    user_bots: [
      { appId: '1903408736', ownerUserId: OWNER },
      { appId: '1903407841', ownerUserId: OWNER },
      { appId: '9999999999', ownerUserId: 'u_other' }
    ],
    webhook_events: [
      { _id: 'e1', t: 'GROUP_MEMBER_ADD', kind: 'group_member_add', botAppId: '1903408736', appId: '1903408736', ownerUserId: OWNER, receivedAt: new Date('2026-11-06T02:00:00Z'), d: { group_openid: GID, member_openid: 'MEMBER_AAAAAA', nickname: '小明', timestamp: 1730880000 } },
      { _id: 'e2', t: 'GROUP_MEMBER_REMOVE', botAppId: '1903408736', appId: '1903408736', ownerUserId: OWNER, receivedAt: new Date('2026-11-06T03:00:00Z'), d: { group_openid: GID, member_openid: 'MEMBER_BBBBBB', leave_kind: 'kicked' } },
      { _id: 'e3', t: 'GROUP_ADD_ROBOT', botAppId: '1903408736', appId: '1903408736', ownerUserId: OWNER, receivedAt: new Date('2026-11-06T01:00:00Z'), d: { group_openid: GID } },
      { _id: 'e4', t: 'GROUP_MSG_RECEIVE', botAppId: '1903408736', appId: '1903408736', ownerUserId: OWNER, receivedAt: new Date('2026-11-06T04:00:00Z'), d: { group_openid: GID } },
      { _id: 'e5', t: 'GROUP_AT_MESSAGE_CREATE', botAppId: '1903408736', appId: '1903408736', ownerUserId: OWNER, receivedAt: new Date('2026-11-06T05:00:00Z'), d: { group_openid: GID, id: 'MSG_0001', content: '<@!ABC> 帮助', author: { member_openid: 'MEMBER_CCCCCC' } } },
      { _id: 'e6', t: 'C2C_MESSAGE_CREATE', botAppId: '1903408736', appId: '1903408736', ownerUserId: OWNER, receivedAt: new Date('2026-11-06T05:01:00Z'), d: {} },
      { _id: 'e7', t: 'GROUP_MEMBER_ADD', botAppId: '1903407841', appId: '1903407841', ownerUserId: OWNER, receivedAt: new Date('2026-11-06T06:00:00Z'), d: { group_openid: GID } },
      { _id: 'e8', t: 'GROUP_MEMBER_ADD', botAppId: '9999999999', appId: '9999999999', ownerUserId: 'u_other', receivedAt: new Date('2026-11-06T07:00:00Z'), d: { group_openid: GID } },
      { _id: 'e9', t: 'GROUP_DEL_ROBOT', botAppId: '1903408736', appId: '1903408736', ownerUserId: 'u_other', receivedAt: new Date('2026-11-06T08:00:00Z'), d: { group_openid: GID } }
    ],
    group_messages: [
      { _id: 'm1', botAppId: '1903408736', appId: '1903408736', groupOpenid: GID, direction: 'in', rawType: 'GROUP_AT_MESSAGE_CREATE', msgId: 'MSG_0001', openid: 'MEMBER_CCCCCC', cleanContent: '帮助', createdAt: new Date('2026-11-06T05:00:00Z') },
      { _id: 'm2', botAppId: '1903408736', appId: '1903408736', groupOpenid: GID, direction: 'in', rawType: 'GROUP_MESSAGE_CREATE', msgId: 'MSG_0002', openid: 'MEMBER_DDDDDD', cleanContent: '浇水', createdAt: new Date('2026-11-06T05:30:00Z') },
      { _id: 'm3', botAppId: '1903408736', appId: '1903408736', groupOpenid: GID, direction: 'out', content: '机器人回复', createdAt: new Date('2026-11-06T05:31:00Z') },
      { _id: 'm4', botAppId: '9999999999', appId: '9999999999', groupOpenid: GID, direction: 'in', rawType: 'GROUP_MESSAGE_CREATE', msgId: 'MSG_0003', openid: 'MEMBER_EEEEEE', cleanContent: '别人的', createdAt: new Date('2026-11-06T05:32:00Z') }
    ],
    group_welcomes: []
  }
  const rows = n => (store[n] = store[n] || [])
  return {
    _store: store,
    collection(n) {
      return {
        findOne: async q => rows(n).find(d => matchDoc(d, q)) || null,
        find: q => ({ toArray: async () => rows(n).filter(d => matchDoc(d, q || {})) }),
        countDocuments: async q => rows(n).filter(d => matchDoc(d, q || {})).length,
        insertOne: async d => { rows(n).push(Object.assign({ _id: 'new_' + rows(n).length }, d)); return { ok: 1 } },
        updateOne: async (q, u) => {
          const d = rows(n).find(x => matchDoc(x, q))
          if (d && u && u.$set) Object.assign(d, u.$set)
          return { modifiedCount: d ? 1 : 0 }
        },
        deleteMany: async q => {
          const before = rows(n).length
          for (let i = rows(n).length - 1; i >= 0; i--) if (matchDoc(rows(n)[i], q)) rows(n).splice(i, 1)
          return { deletedCount: before - rows(n).length }
        }
      }
    }
  }
}

async function main() {
  const { H, calls } = loadHandlers()
  const db = fakeDb()
  const user = { uid: OWNER, botAppId: '1903408736' }
  const call = (name, payload, u) => {
    if (!H[name]) throw new Error('未注册 action: ' + name)
    return H[name]({ user: u || user, payload: payload || {}, coll: n => db.collection(n) })
  }

  ok('B0 后端确实注册了 9 个相关 action（含新增 3 个）',
    ['group/events', 'group/list', 'group/info', 'group/bot_state', 'group/sync',
      'group/profile_set', 'group/welcome_save', 'group/welcome_delete', 'group/approve_join']
      .every(a => typeof H[a] === 'function'))

  const r0 = await call('group/events', { size: 100 })
  const list0 = r0.data.list
  ok('B1 group/events 真返回本地事件（不是空壳 ok:true）',
    r0.ok && list0.length === 6 && r0.data._filteredTotal === 6 && r0.data._rawTotal > 6,
    { len: list0.length, total: r0.data._filteredTotal, raw: r0.data._rawTotal })
  ok('B2 不含 C2C 噪音 / 别的机器人 / 别的账号 / 出站回复',
    list0.every(x => x.type !== '' && x.source !== '') &&
    !list0.some(x => x._mname && x._mname.indexOf('MEMBER_EEEEEE') >= 0) &&
    list0.filter(x => x.type === 'MSG_SEND').length === 2)
  ok('B3 同一 msg_id 被 webhook 与网关各写一条时精确折叠',
    list0.filter(x => x.msgId === 'MSG_0001').length === 1)
  ok('B4 类型标签 / 群名短标识 / 北京时间都已预算好（前端不调方法）',
    list0.every(x => x._typeLabel && x._gname && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(x.time)))
  ok('B5 事件列表按时间倒序（最新在最前）',
    list0.every((x, i, a) => i === 0 || a[i - 1].timestamp >= x.timestamp))
  ok('B6 入群事件带昵称与角色标签，退群事件带「被移出」详情',
    list0.some(x => x.type === 'ADD' && x._mname === '小明') &&
    list0.some(x => x.type === 'REMOVE' && x._detail.indexOf('被移出') >= 0))
  ok('B7 群发言带清洗后的正文，不含 <@!hex> 前缀',
    list0.some(x => x.type === 'MSG_SEND' && x.content === '帮助') &&
    !list0.some(x => x.content && x.content.indexOf('<@!') >= 0))

  const rAdd = await call('group/events', { filter: 'ADD' })
  ok('B8 筛选「成员加」下推服务端：只回 ADD，且总数口径一致',
    rAdd.ok && rAdd.data.list.length === 1 && rAdd.data.list[0].type === 'ADD' &&
    rAdd.data._typeFilter === 'ADD' && rAdd.data._filteredTotal === 1)
  const rSend = await call('group/events', { filter: 'MSG_SEND' })
  ok('B9 筛选「发言」只回群消息，且带可复制的 msg_id',
    rSend.ok && rSend.data.list.length === 2 &&
    rSend.data.list.every(x => x.type === 'MSG_SEND' && x.msgId))

  const rAll = await call('group/events', { showAll: 1 })
  ok('B10 「全部」包含本账号另一台机器人，但绝不跨到别的账号',
    rAll.ok && rAll.data.list.length === 7 && rAll.data._showAll === true &&
    rAll.data.list.some(x => x.type === 'ADD' && x.source === 'webhook_events') &&
    rAll.data.list.filter(x => x.type === 'ADD').length === 2)

  const named = await call('group/profile_set', { groupOpenid: GID, name: '花园养护交流群', memberCount: '128' })
  const rNamed = await call('group/events', {})
  ok('B11 手动命名后，事件列表里的群名反查显示真名（不显示乱码 openid）',
    named.ok && rNamed.data.list.every(x => x.groupName === '花园养护交流群'))

  const noBot = await call('group/events', {}, { uid: OWNER, botAppId: '' })
  ok('B12 缺 botAppId 时 fail-closed：0 条 + 明确提示',
    noBot.ok && noBot.data.list.length === 0 && noBot.data._hint.indexOf('未绑定激活机器人') >= 0)
  const noLogin = await call('group/events', {}, {})
  ok('B13 未登录返回 401', noLogin.code === 401)
  const otherUser = await call('group/events', {}, { uid: 'u_other', botAppId: '1903408736' })
  ok('B14 别的用户即使带同一个 botAppId，user_bots 查库判权后也读不到事件',
    otherUser.ok && otherUser.data.list.length === 0)

  // 欢迎词：本地真实写入 / 删除 / 双键隔离
  const w1 = await call('group/welcome_save', { groupOpenid: GID, welcomeText: '欢迎来到花园' })
  const wl1 = await call('group/welcome_list', {})
  ok('B15 欢迎词真实落库，列表能读回',
    w1.ok && w1.data.created === true && wl1.data.list.length === 1 &&
    wl1.data.list[0].welcomeText === '欢迎来到花园')
  const w2 = await call('group/welcome_save', { groupOpenid: GID, welcomeText: '欢迎词 v2' })
  const wl2 = await call('group/welcome_list', {})
  ok('B16 同群再保存 = 更新而非重复插入',
    w2.ok && w2.data.created === false && wl2.data.list.length === 1 &&
    wl2.data.list[0].welcomeText === '欢迎词 v2')
  const wBad = await call('group/welcome_save', { groupOpenid: GID, welcomeText: '' })
  const wNoBot = await call('group/welcome_save', { groupOpenid: GID, welcomeText: 'x' }, { uid: OWNER, botAppId: '' })
  const wOther = await call('group/welcome_save', { groupOpenid: 'UNKNOWN_GROUP_OPENID_123', welcomeText: 'x' })
  ok('B17 空文案 400 / 缺 botAppId 403 / 未登记的群 404（不允许随便写）',
    wBad.code === 400 && wNoBot.code === 403 && wOther.code === 404)
  const wDel = await call('group/welcome_delete', { groupOpenid: GID })
  const wl3 = await call('group/welcome_list', {})
  ok('B18 删除欢迎词真的从库里移除', wDel.ok && wDel.data.deleted === 1 && wl3.data.list.length === 0)
  const wlOther = await call('group/welcome_list', {}, { uid: 'u_other', botAppId: '9999999999' })
  ok('B19 欢迎词按双键隔离，别的账号读不到', wlOther.data.list.length === 0)

  // 去假成功
  const approve = await call('group/approve_join', { groupOpenid: GID, op: 'approve' })
  ok('B20 入群审批不再无条件 applied:true（改为 501 如实说明）',
    approve.ok === false && approve.code === 501 && approve.message.indexOf('平台未向本应用开放') >= 0)

  ok('B21 整个进退记录 / 欢迎词链路 0 次平台接口调用',
    calls.length === 0, calls)

  // 单独验证 platformResult：MOCK 的 ok:true/configured:false 必须判成失败
  const { H: H2, calls: calls2 } = loadHandlers()
  const mockCalls = []
  const qqMock = {
    setGlobalMute: async () => { mockCalls.push('setGlobalMute'); return { ok: true, configured: false, data: { verified: true } } },
    getMuteSetting: async () => ({ ok: true, configured: false, data: { mode: 'none', members: [] } }),
    sendGroupMessage: async () => ({ ok: true, configured: false, data: { message_id: 'mock_msg_1' } }),
    muteMember: async () => ({ ok: true, configured: false, data: {} }),
    getJoinRequests: async () => ({ ok: true, configured: false, data: { list: [] } })
  }
  const map2 = {
    '../qqClient': qqMock,
    './_common': require(path.join(ROOT, 'server', 'src', 'actions', '_common')),
    '../groupRegistry': require(path.join(ROOT, 'server', 'src', 'groupRegistry')),
    '../groupEvents': require(path.join(ROOT, 'server', 'src', 'groupEvents')),
    '../data/officialApiFields': require(path.join(ROOT, 'server', 'src', 'data', 'officialApiFields')),
    '../qqGateway': { statusAll: () => [] }
  }
  const sb2 = {
    module: { exports: {} }, exports: {},
    require: n => { if (!(n in map2)) throw new Error('unexpected require: ' + n); return map2[n] },
    console, Date, Object, String, Number, Array, Set, Map, RegExp, JSON, Error, Math, isFinite, Promise
  }
  sb2.exports = sb2.module.exports
  vm.runInNewContext(groupsRaw, sb2, { filename: 'groups-mock.js' })
  sb2.module.exports.regAll((name, fn) => { H2[name] = fn })
  const call2 = (name, payload) => H2[name]({ user, payload: payload || {}, coll: n => db.collection(n) })
  const m1 = await call2('group/mute_global', { groupOpenid: GID, mode: 'always' })
  const m2 = await call2('group/send_message', { groupOpenid: GID, content: 'x' })
  const m3 = await call2('group/mute_get', { groupOpenid: GID })
  const m4 = await call2('group/join_requests', { groupOpenid: GID })
  ok('B22 MOCK 演示数据不再假报「已禁言 / 发送成功 / 查询成功」',
    [m1, m2, m3, m4].every(r => r.ok === false && r.code === 503) &&
    [m1, m2, m3, m4].every(r => r.message.indexOf('MOCK') >= 0))
  ok('B23 打桩只被真正需要平台接口的 action 调用，进退记录不打平台',
    mockCalls.length === 1 && calls2.length === 0)

  // ── WS 网关事件明细：桌面端没有 HTTP 回调时，8 个筛选还得有数据 ──
  const GR = require(path.join(ROOT, 'server', 'src', 'groupRegistry'))
  const gwDb = { collection: n => db.collection(n) }
  const beforeAdd = (await call('group/events', { filter: 'BOT_ADD' })).data.list.length
  const rec1 = await GR.recordGatewayEvent(gwDb, { appId: '1903408736' },
    'GROUP_ADD_ROBOT', { group_openid: GID, timestamp: 1730900000 }, 'EV_GW_1')
  ok('B24 WS 网关把「机器人入群」等生命周期事件真落 webhook_events',
    rec1.written === true && db._store.webhook_events.some(x => x._id === 'gw:EV_GW_1' && x.t === 'GROUP_ADD_ROBOT'))
  const rec2 = await GR.recordGatewayEvent(gwDb, { appId: '1903408736' },
    'GROUP_ADD_ROBOT', { group_openid: GID, timestamp: 1730900000 }, 'EV_GW_1')
  ok('B25 平台重投 / 断线重放按事件 id 幂等，不刷屏', rec2.written === false && rec2.reason === 'DUP')
  const rec3 = await GR.recordGatewayEvent(gwDb, { appId: 'NO_SUCH_BOT' },
    'GROUP_MEMBER_ADD', { group_openid: GID, timestamp: 1730900001 }, 'EV_GW_2')
  ok('B26 缺归属（user_bots 查不到）时 fail-closed，不写无主事件',
    rec3.written === false && !db._store.webhook_events.some(x => x._id === 'gw:EV_GW_2'))
  const rec4 = await GR.recordGatewayEvent(gwDb, { appId: '1903408736' },
    'C2C_MESSAGE_CREATE', { user_openid: 'ABC', timestamp: 1730900002 }, 'EV_GW_3')
  ok('B27 非群事件不写进进退记录（C2C 单聊不混入）',
    rec4.written === false && rec4.reason === 'NOT_GROUP_EVENT')
  const afterAdd = await call('group/events', { filter: 'BOT_ADD' })
  ok('B28 网关落库后「机器入」筛选真能查到新事件（不是只有群发言）',
    afterAdd.ok && afterAdd.data.list.length === beforeAdd + 1 &&
    afterAdd.data.list.some(x => x.source === 'webhook_events' && x.type === 'BOT_ADD'))
  const memberAdd = await GR.recordGatewayEvent(gwDb, { appId: '1903408736' },
    'GROUP_MEMBER_ADD', { group_openid: GID, member_openid: 'MEMBER_FFFFFF', nickname: '新成员', timestamp: 1730900003 }, 'EV_GW_4')
  const afterMember = await call('group/events', { filter: 'ADD' })
  ok('B29 「成员加」筛选也能查到网关事件，并带昵称',
    memberAdd.written === true && afterMember.data.list.some(x => x._mname === '新成员'))
}

/* ── C. 源码级断言：布局层级与「不假装」 ── */
console.log('\n=== C. 源码断言（页面 / 后端 / 样式）===')
ok('C1 页面新增「进退记录」Tab，且 switchTab 切到它时真去 loadEvents',
  tabsHasEvents() && page.indexOf("else if (tab === 'events') this.loadEvents()") >= 0)
function tabsHasEvents() {
  return page.indexOf("['list', 'info', 'events', 'mute', 'welcome', 'approval', 'sendmsg']") >= 0 &&
    page.indexOf("events: '进退记录'") >= 0
}
ok('C2 8 个筛选按钮与小程序 group.wxml 一一对应',
  ['all', 'ADD', 'REMOVE', 'BOT_ADD', 'BOT_DEL', 'MSG_ON', 'MSG_OFF', 'MSG_SEND']
    .every(k => page.indexOf("key: '" + k + "'") >= 0) &&
  page.indexOf("ctx.setEventFilter(f.key)") >= 0)
ok('C3 前端调用 group/events 且带 filter / showAll / size 下推参数',
  page.indexOf("call('group/events'") >= 0 && page.indexOf('filter: this.data.eventFilter') >= 0 &&
  page.indexOf('showAll: showAll ? 1 : 0') >= 0 && page.indexOf('size: 100') >= 0)
ok('C4 当前机器人 0 条且本进程有数据时自动切「全部」重拉（对齐小程序降级）',
  page.indexOf('d._rawTotal') >= 0 && page.indexOf('showAll = true') >= 0 &&
  page.indexOf('await fetchEvents(true)') >= 0)
ok('C5 进退记录展示「当前 / 总 / 本进程」统计与诊断三步',
  page.indexOf('当前 {d.events.length} 条') >= 0 && page.indexOf('d.eventsRawTotal') >= 0 &&
  page.indexOf('查看链路诊断') >= 0 && page.indexOf('事件订阅') >= 0)
ok('C6 「群成员管理（5 个 v2 API）」折叠卡保留，但明确「平台未向本应用开放」',
  page.indexOf('群成员管理（5 个 v2 API）') >= 0 &&
  page.indexOf('MEMBER_V2_APIS') >= 0 &&
  page.indexOf('平台未向本应用开放') >= 0 &&
  page.indexOf('不提供「点了弹成功」的占位按钮') >= 0)
ok('C7 事件行展示类型徽标 / 群名 / 成员 / 时间 / 正文 / 来源，且能复制 msg_id',
  ['gec-badge', '_typeLabel', '_gname', '_mname', 'gec-time', 'gec-content', 'WS 网关', 'ctx.copyMsgId']
    .every(k => page.indexOf(k) >= 0))
ok('C8 页面顶部能力状态条如实区分「本地可用 / 需凭据 / 平台未开放」',
  page.indexOf('gec-cap') >= 0 && page.indexOf('本地真实可用') >= 0 &&
  page.indexOf('需真实凭据') >= 0 && page.indexOf('平台未向本应用开放') >= 0)
ok('C9 发消息补 msg_id 输入，并说明「不带＝主动消息每日 4 条」',
  page.indexOf('onSendMsgIdInput') >= 0 && page.indexOf("msgId: String(f.msgId || '').trim()") >= 0 &&
  page.indexOf('每日 4 条') >= 0)
ok('C10 欢迎词从只读列表升级为可保存 / 删除',
  page.indexOf("callAuto('group/welcome_save'") >= 0 && page.indexOf("callAuto('group/welcome_delete'") >= 0)
ok('C11 后端 group/events 只读本地集合，绝不调用 qqClient',
  groups.indexOf("reg('group/events'") >= 0 &&
  groups.indexOf("['webhook_events', 'group_messages']") >= 0 &&
  (() => {
    const start = groups.indexOf("reg('group/events'")
    const end = groups.indexOf("reg('group/info'", start)
    const body = groups.slice(start, end > start ? end : start + 1600)
    return body.indexOf('qq.') < 0
  })())
ok('C12 归属按 user_bots 查库，「全部」也只放宽到本 ownerUserId 名下',
  groups.indexOf("coll('user_bots').find({ ownerUserId: s.ownerUserId })") >= 0 &&
  groups.indexOf('if (owned.has(s.botAppId) || !hasOwnershipRows)') >= 0 &&
  groups.indexOf('const allowed = new Set()') >= 0 &&
  groups.indexOf('s.ownerUserId') >= 0)
ok('C13 platformResult 统一改判 MOCK 假绿，approve_join 不再 applied:true',
  groups.indexOf('function platformResult') >= 0 &&
  groups.indexOf('r.configured === false') >= 0 &&
  groups.indexOf('applied: true') < 0 &&
  groups.indexOf('入群审批下发未实现') >= 0)
ok('C14 文案按㉔铁律写「平台未向本应用开放」，不写「未获授权」',
  page.indexOf('未获授权') < 0 && groups.indexOf('未获授权') < 0)
ok('C15 qqClient 里已无「GET /v2/groups/{openid}」这个不存在的端点',
  qq.indexOf("apiGet('/v2/groups/' + groupOpenid)") < 0 &&
  qq.indexOf("apiGet('/v2/groups/' + groupOpenid + '/info')") >= 0)
ok('C16 group/info 与 group/bot_state 仍为零平台调用的本地口径（回归上一轮修复）',
  groups.indexOf("source: 'local-events'") >= 0 &&
  groups.indexOf("platform_hint: '平台未向本应用开放群资料接口（11253）") >= 0)
ok('C17 新增样式全部走纸语变量、命名空间 .gec-* 不污染其它页面',
  cssRaw.indexOf('.gec-') >= 0 && cssRaw.indexOf('var(--bg-1)') >= 0 &&
  cssRaw.indexOf('var(--text-2)') >= 0 && cssRaw.indexOf('var(--accent-soft)') >= 0)
ok('C18 groupEvents.js 不写死任何演示群 / env 机器人（fail-closed）',
  ev.indexOf('bot_demo_1') >= 0 && evRaw.indexOf('祝桥生活圈') < 0 &&
  evRaw.indexOf('process.env') < 0)
const reg = stripComments(regRaw)
ok('C19 网关把事件 id 透传到 handleIncoming，且落明细放在所有 return 之前',
  gw.indexOf('handleIncoming(db, cred, t, d, eventId)') >= 0 &&
  gw.indexOf("this._onEvent(t, p.d || {}, String(p.id || ''))") >= 0 &&
  (() => {
    const s = gw.indexOf('async function handleIncoming')
    const a = gw.indexOf('groupRegistry.recordGatewayEvent', s)
    // 2026-11-16：分流条件新增频道（!isChannel），改用前缀匹配，
    // 断言本质不变 —— 落明细必须在「事件分流 return」之前。
    const b = gw.indexOf('if (!isC2C && !isGroup', s)
    return s >= 0 && a > s && b > a
  })())
ok('C20 网关落事件按 user_bots 查库判归属、按 _id 幂等、标明 gateway 来源',
  reg.indexOf('async function recordGatewayEvent') >= 0 &&
  reg.indexOf('await resolveScope(db, cred && cred.appId)') >= 0 &&
  reg.indexOf('coll.findOne({ _id: id })') >= 0 &&
  reg.indexOf("source: 'gateway'") >= 0 &&
  reg.indexOf('module.exports') >= 0)

main().then(() => {
  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===')
  process.exit(fail ? 1 : 0)
}).catch(e => {
  console.error('守卫自身抛错：', e && e.stack)
  process.exit(1)
})
