'use strict'
// 守卫：QQ 群「@机器人有回复 + 群列表有数据」全链路。
//
// 实测三现象同源（2026-11-06）：私聊能回、群里 @ 不回、群列表空。
// 根因不是凭据（网关 online、intents 含 1<<25），而是三处断点：
//   ① 群 @ 事件只认 GROUP_AT_MESSAGE_CREATE，漏了 QQ 也会下发的 GROUP_MESSAGE_CREATE；
//   ② 群 content 带 <@!openid> / @昵称 前缀，命令匹配没清洗；
//   ③ known_groups 零写入路径，前端提示的「同步群列表」action 根本不存在。
//
// 守卫生存铁律：
//   · 先自证提取数 > 0，再断言；注释剔除用逐字符状态机（旧正则会被 task/* 骗到吞代码）；
//   · 纯函数与端到端都**真跑**（require 真模块 + 假库），不靠正则假装；
//   · 归属 fail-closed：缺 scope / 缺真实 group_openid 绝不写，绝不跨机器人。
// 跑法：cd E:/Desktop/BOTbuddy && node desktop/scripts/verify-group-reply.js

const fs = require('fs')
const path = require('path')
const vm = require('vm')

const DESKTOP = path.join(__dirname, '..')
const ROOT = path.join(DESKTOP, '..')
const R = p => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')
const SERVER_SRC = p => R('server/src/' + p)
const DESKTOP_SRC = p => R('desktop/src/' + p)

let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra).slice(0, 300))) }
}
function check(name, fn) {
  try { ok(name, !!fn()) }
  catch (e) { fail++; console.log('  ✗ ' + name + '  → 抛错 ' + e.message) }
}

// 逐字符状态机剔注释：保留字符串里的 // 与 /*（本项目吃过「被 task/* 骗到吞 75% 代码」的亏）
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

const regRaw = SERVER_SRC('groupRegistry.js')
const gwRaw = SERVER_SRC('qqGateway.js')
const bridgeRaw = SERVER_SRC('eventBridge.js')
const webhookRaw = SERVER_SRC('webhook.js')
const groupsRaw = SERVER_SRC('actions/groups.js')
const pageRaw = DESKTOP_SRC('pages/group/Group.page.tsx')
const p8Raw = R('server/scripts/verify-p8-wiring.js')

const reg = stripComments(regRaw)
const gw = stripComments(gwRaw)
const bridge = stripComments(bridgeRaw)
const webhook = stripComments(webhookRaw)
const groups = stripComments(groupsRaw)
const page = stripComments(pageRaw)

console.log('=== 0. 提取器自证（防「恒真断言」）===')
const probe = 'const a = "http://x/*y*/"; // 注释里写 GROUP_MESSAGE_CREATE 与 <@!openid>\nlet b = 1 /* 块注释 */\nfunction f(){ return b }'
const stripped = stripComments(probe)
ok('0.1 注释剔除器自证：正文保留、注释里的探针被吃掉',
  stripped.indexOf('let b = 1') >= 0 && stripped.indexOf('function f()') >= 0 &&
  stripped.indexOf('注释里写 GROUP_MESSAGE_CREATE') < 0 &&
  stripped.indexOf('http://x/*y*/') >= 0)
ok('0.2 六份源码全部读到且剔注释后保有率 ≥ 60%',
  [regRaw, gwRaw, bridgeRaw, webhookRaw, groupsRaw, pageRaw].every((raw, i) => {
    const s = stripComments(raw)
    return raw.length > 200 && s.length / raw.length >= 0.60
  }))
ok('0.3 关键代码确实被提取（不是只剔出注释）',
  reg.indexOf('function cleanGroupContent') >= 0 && gw.indexOf('async function handleIncoming') >= 0 &&
  groups.indexOf("reg('group/sync'") >= 0 && page.indexOf('从历史事件回填') >= 0)

/* ── A. 纯函数真跑 ── */
console.log('\n=== A. 群事件纯函数真跑（require 真模块，非正则模拟）===')
// 用 vm 加载真实 CommonJS 模块，隔离 require 缓存，证明函数体真被执行
function loadGroupRegistry() {
  const sandbox = { module: { exports: {} }, exports: {}, require, console, Date, Object, String, Number, Array, Set, Map, RegExp, JSON, Error, isFinite }
  sandbox.exports = sandbox.module.exports
  sandbox.__dirname = path.join(ROOT, 'server', 'src')
  vm.runInNewContext(regRaw, sandbox, { filename: 'groupRegistry.js' })
  return sandbox.module.exports
}
const G = loadGroupRegistry()
const PURE = ['isGroupMessageEvent', 'isGroupLifecycleEvent', 'isGroupRelatedEvent', 'cleanGroupContent',
  'groupOpenidFrom', 'isRealGroupOpenid', 'shortGroupId', 'knownGroupDoc', 'collectGroupIdsFromEvents',
  'memberOpenidsFromEvents', 'displayGroupProfile', 'normalizeProfileInput',
  'resolveScope', 'learnGroup', 'handleGroupPresence', 'backfillFromEvents',
  'gatewayEventKind', 'recordGatewayEvent',
  'noteEvent', 'eventDiagnostics', 'resetEventProbe']
// 断言随功能演进改：2026-11-06 群资料本地化 +4、网关事件明细落库 +2，写死 15 会误判回归
ok('A0 导出的 21 个函数全部可执行（先断言提取数 > 0）',
  PURE.length === 21 && PURE.every(k => typeof G[k] === 'function'))

const CLEAN = [
  ['<@!9688C30E8C637A5C2CD8181D23E7779F> 帮助', '帮助'],
  ['<@9688C30E> 帮助', '帮助'],
  ['[@花卉小助手] 帮助', '帮助'],
  ['@花卉小助手 帮助', '帮助'],
  ['＠花卉小助手 帮助', '帮助'],
  ['  <@!ABCDEF>   帮助  ', '帮助'],
  ['帮助', '帮助'],
  ['@花卉小助手', '@花卉小助手'],
  ['@某人 帮我查一下 @机器人', '帮我查一下 @机器人'],
  ['', '']
]
check('A1 cleanGroupContent 10 种形态全对（含十六进制 openid 标签）', () =>
  CLEAN.every(([a, b]) => G.cleanGroupContent(a) === b))
check('A2 纯 "@机器人" 不被误删成空（避免回一句莫名其妙的菜单）', () =>
  G.cleanGroupContent('@花卉小助手') !== '')

ok('A3 两个群 @ 事件名都识别', G.isGroupMessageEvent('GROUP_AT_MESSAGE_CREATE') && G.isGroupMessageEvent('GROUP_MESSAGE_CREATE'))
ok('A4 C2C 不会被误判成群消息（否则单聊回复会走群发送）',
  !G.isGroupMessageEvent('C2C_MESSAGE_CREATE') && !G.isGroupRelatedEvent('C2C_MESSAGE_CREATE'))
ok('A5 入群/退群/成员事件都属于群相关（用于登记群列表）',
  ['GROUP_ADD_ROBOT', 'GROUP_DEL_ROBOT', 'GROUP_MEMBER_ADD', 'GROUP_MEMBER_REMOVE']
    .every(t => G.isGroupRelatedEvent(t)))
ok('A6 事件真值提取兼容官方字段与历史别名',
  G.groupOpenidFrom({ group_openid: 'AAA' }) === 'AAA' &&
  G.groupOpenidFrom({ groupOpenid: 'BBB' }) === 'BBB' &&
  G.groupOpenidFrom({}) === '')
ok('A7 假群 id 粗筛：演示种子不进真实库',
  G.isRealGroupOpenid('A1B2C3D4E5F60718293A4B5C6D7E8F90') &&
  !G.isRealGroupOpenid('g_10001') && !G.isRealGroupOpenid('group_12') && !G.isRealGroupOpenid('G1') && !G.isRealGroupOpenid(''))
const GID = 'A1B2C3D4E5F60718293A4B5C6D7E8F90'
ok('A8 knownGroupDoc 缺 scope 或群 id 时返回 null（fail-closed）',
  G.knownGroupDoc({ group_openid: GID }, null, 'app', new Date()) === null &&
  G.knownGroupDoc({}, { ownerUserId: 'u', botAppId: 'b' }, 'app', new Date()) === null)
const doc = G.knownGroupDoc({ group_openid: GID }, { ownerUserId: 'u1', botAppId: '1903408736' }, '1903408736', new Date(0))
ok('A9 knownGroupDoc 字段对齐 group/list 读取口径，群名如实标注占位',
  doc.groupOpenid === GID && doc.groupId === GID && doc.ownerUserId === 'u1' &&
  doc.botAppId === '1903408736' && doc.alive === true && doc.nameSource === 'placeholder' &&
  doc.name.indexOf('7E8F90') >= 0)
ok('A10 事件带真名才用真名（绝不编造群名）',
  G.knownGroupDoc({ group_openid: GID, group_name: '花园小助手测试群' },
    { ownerUserId: 'u1', botAppId: 'b' }, 'b', new Date(0)).name === '花园小助手测试群')
const collected = G.collectGroupIdsFromEvents([
  { botAppId: '1903408736', groupOpenid: GID },
  { botAppId: '1903408736', d: { group_openid: GID } },
  { botAppId: '1903408736', groupOpenid: 'g_10001' },
  { botAppId: 'bot_demo_1', groupOpenid: 'ZZZZZZZZZZZZZZZZZZZZ' },
  { botAppId: '9999999999', groupOpenid: 'CCCCCCCCCCCCCCCCCCCC' }
])
ok('A11 历史事件填：去重、排演示 id、排演示机器人',
  collected.length === 2 && collected[0].groupOpenid === GID &&
  collected.map(x => x.groupOpenid).indexOf('g_10001') < 0 &&
  collected.map(x => x.groupOpenid).indexOf('ZZZZZZZZZZZZZZZZZZZZ') < 0)

/* ── B. 端到端真跑：群 @ → 回复 + 登记 ── */
console.log('\n=== B. 端到端真跑（假库 + MOCK 发送，两个事件名各跑一遍）===')
process.env.QQ_API_MOCK = '1'
const gwMod = require(path.join(ROOT, 'server', 'src', 'qqGateway'))
const actions = require(path.join(ROOT, 'server', 'src', 'actions'))
const G2 = require(path.join(ROOT, 'server', 'src', 'groupRegistry'))

function fakeDb() {
  const store = {
    user_bots: [{ appId: '1903408736', botAppId: '1903408736', ownerUserId: 'u_real' }],
    known_groups: [], group_messages: [], c2c_messages: [], c2c_history: [],
    custom_commands: [], bot_config: [], webhook_events: [], group_welcomes: []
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
        insertMany: async a => { for (const d of a) rows(n).push(Object.assign({}, d)); return { ok: 1 } },
        updateOne: async (q, u) => {
          const d = rows(n).find(x => match(x, q))
          if (d && u && u.$set) Object.assign(d, u.$set)
          return { modifiedCount: d ? 1 : 0 }
        },
        deleteOne: async q => {
          const i = rows(n).findIndex(x => match(x, q))
          if (i >= 0) rows(n).splice(i, 1)
          return { deletedCount: i >= 0 ? 1 : 0 }
        }
      }
    }
  }
}
const CRED = { appId: '1903408736', secret: 'S'.repeat(32), source: 'bot' }
const groupEvent = (t, id) => ({
  id, content: '<@!9688C30E8C637A5C2CD8181D23E7779F> 帮助',
  group_openid: GID, author: { member_openid: 'MEMBER01', username: '捍卫周末' }
})

async function main() {
  for (const t of ['GROUP_AT_MESSAGE_CREATE', 'GROUP_MESSAGE_CREATE']) {
    const db = fakeDb()
    G2.resetEventProbe()
    await gwMod.handleIncoming(db, CRED, t, groupEvent(t, 'M-' + t))
    const gm = db._store.group_messages
    const kg = db._store.known_groups
    ok('B1 ' + t + '：收到 + 回复各落一条（群里真的回了）',
      gm.length === 2 && gm[0].direction === 'in' && gm[1].direction === 'out' && gm[1].ok === true)
    ok('B2 ' + t + '：入站保留原文、命令匹配用清洗后文本',
      gm[0].content.indexOf('<@!') === 0 && gm[0].cleanContent === '帮助')
    ok('B3 ' + t + '：出站回复带事件 msg_id（被动回复，不吃主动条数）',
      gm[1].replyTo === 'M-' + t)
    ok('B4 ' + t + '：群被登记进 known_groups（双键归属 + 真 group_openid）',
      kg.length === 1 && kg[0].groupOpenid === GID &&
      kg[0].ownerUserId === 'u_real' && kg[0].botAppId === '1903408736')
    ok('B5 ' + t + '：不串写单聊历史', db._store.c2c_history.length === 0)
    const diag = G2.eventDiagnostics()
    ok('B6 ' + t + '：诊断如实记到 1 条群事件', diag.total === 1 && diag.groupEvents === 1)
  }

  // 归属 fail-closed：没有 user_bots 归属 ⇒ 绝不写无主群
  {
    const db = fakeDb(); db._store.user_bots = []
    await gwMod.handleIncoming(db, CRED, 'GROUP_AT_MESSAGE_CREATE', groupEvent('t', 'M-NOBOT'))
    ok('B7 查不到机器人归属时不写 known_groups（fail-closed）', db._store.known_groups.length === 0)
    ok('B8 但回复链不受群登记失败影响（不打断主流程）',
      db._store.group_messages.filter(x => x.direction === 'out').length === 1)
  }
  // 机器人自己的消息不回（防死循环）
  {
    const db = fakeDb()
    const ev = groupEvent('t', 'M-BOT'); ev.author.bot = true
    await gwMod.handleIncoming(db, CRED, 'GROUP_AT_MESSAGE_CREATE', ev)
    ok('B9 author.bot=true 不回复（防自问自答死循环）', db._store.group_messages.length === 0)
  }
  // 生命周期事件也登记群
  {
    const db = fakeDb()
    await gwMod.handleIncoming(db, CRED, 'GROUP_ADD_ROBOT', { group_openid: GID, timestamp: 1 })
    ok('B10 GROUP_ADD_ROBOT 也登记群（无正文也能证明机器人在群里）', db._store.known_groups.length === 1)
  }
  // 退群标 alive:false
  {
    const db = fakeDb(); db._store.known_groups.push(Object.assign(
      G.knownGroupDoc({ group_openid: GID }, { ownerUserId: 'u_real', botAppId: '1903408736' }, '1903408736', new Date(0)), {}))
    await gwMod.handleIncoming(db, CRED, 'GROUP_DEL_ROBOT', { group_openid: GID })
    ok('B11 GROUP_DEL_ROBOT 把群标为 alive:false（群列表不再显示）',
      db._store.known_groups.length === 1 && db._store.known_groups[0].alive === false)
  }

  console.log('\n=== C. group/list / group/sync / group/diagnose 真跑 ===')
  const db = fakeDb()
  db._store.group_messages.push({ botAppId: '1903408736', appId: '1903408736', groupOpenid: GID, direction: 'in', content: '帮助' })
  const user = { uid: 'u_real', botAppId: '1903408736' }
  const call = (name, payload) => actions.dispatch(name, { user, payload: payload || {}, coll: n => db.collection(n) })
  const before = await call('group/list')
  ok('C1 同步前 group/list 为空（如实，不拿演示种子冒充）', before.data.length === 0)
  const sync = await call('group/sync')
  ok('C2 group/sync 真回填 1 个群并返回来源计数',
    sync.ok && sync.data.added === 1 && sync.data.total === 1 && sync.data.sources.group_messages === 1)
  ok('C3 group/sync 明确标注来源是本地事件、不是平台接口',
    sync.data.source === 'local-events' && sync.message.indexOf('历史事件') >= 0)
  const after = await call('group/list')
  ok('C4 同步后 group/list 真的能查到该群', after.data.length === 1 && after.data[0].groupOpenid === GID)
  const diag = await call('group/diagnose')
  ok('C5 group/diagnose 返回已知群数、网关与两个群 @ 别名',
    diag.ok && diag.data.knownGroups === 1 &&
    diag.data.groupMessageEvents.indexOf('GROUP_AT_MESSAGE_CREATE') >= 0 &&
    diag.data.groupMessageEvents.indexOf('GROUP_MESSAGE_CREATE') >= 0 &&
    typeof diag.data.hint === 'string' && diag.data.hint.length > 10)
  const noBot = await actions.dispatch('group/sync', { user: { uid: 'u_real', botAppId: '' }, payload: {}, coll: n => db.collection(n) })
  ok('C6 缺 botAppId 时 group/sync 返回 0 且不写库（fail-closed）',
    noBot.ok && noBot.data.added === 0 && noBot.data.total === 0)
  const noLogin = await actions.dispatch('group/sync', { user: {}, payload: {}, coll: n => db.collection(n) })
  ok('C7 未登录时 group/sync 返 401', noLogin.code === 401)
  // 跨机器人：别人的事件绝不能被回填进来
  {
    const db2 = fakeDb()
    db2._store.group_messages.push({ botAppId: '9999999999', appId: '9999999999', groupOpenid: GID, direction: 'in' })
    const r = await actions.dispatch('group/sync', { user, payload: {}, coll: n => db2.collection(n) })
    ok('C8 别的机器人的事件不会被回填（跨机器人隔离）', r.data.total === 0 && r.data.added === 0)
  }

  /* ── D. 静态接线契约（防止以后有人改回只认一个事件名 / 删掉登记）── */
  console.log('\n=== D. 静态接线契约 ===')
  const hi = gw.indexOf('async function handleIncoming')
  const idxPresence = gw.indexOf('handleGroupPresence')
  // 2026-11-16：分流条件新增频道（!isChannel），串变成三元。用前缀匹配避免每次
  // 新增事件类别都要改这里；断言本质不变 —— 登记必须在「事件分流 return」之前。
  const idxReturn = gw.indexOf('if (!isC2C && !isGroup')
  ok('D1 群登记 + 诊断放在所有 return 之前（否则群事件被静默丢掉）',
    hi >= 0 && idxPresence > hi && idxReturn > idxPresence)
  ok('D2 网关用 groupRegistry.isGroupMessageEvent 判群消息（不再硬编码单一事件名）',
    gw.indexOf('groupRegistry.isGroupMessageEvent(t)') >= 0 &&
    gw.indexOf("const isGroup = t === 'GROUP_AT_MESSAGE_CREATE'") < 0)
  ok('D3 群消息进回复链前先清洗 @ 前缀、落库保留原文',
    gw.indexOf('groupRegistry.cleanGroupContent(rawContent)') >= 0 &&
    gw.indexOf('content: rawContent, cleanContent: content') >= 0)
  ok('D4 群成员 openid 被提取（群工具 dispatch 不再拿空 openid）',
    gw.indexOf('author.member_openid') >= 0)
  ok('D5 eventBridge 消息类含 3 类（C2C + 两个群 @ 别名）',
    bridge.indexOf("'GROUP_MESSAGE_CREATE'") >= 0 && bridge.indexOf("'GROUP_AT_MESSAGE_CREATE'") >= 0 &&
    bridge.indexOf("'C2C_MESSAGE_CREATE'") >= 0)
  ok('D6 eventBridge 给群生命周期事件注册了登记 handler',
    bridge.indexOf('GROUP_PRESENCE_EVENTS') >= 0 && bridge.indexOf('onGroupPresence') >= 0 &&
    bridge.indexOf('for (const t of GROUP_PRESENCE_EVENTS) webhook.registerHandler') >= 0)
  ok('D7 webhook EVENT_KINDS 把两个群 @ 别名都归为 group_at',
    webhook.indexOf("GROUP_MESSAGE_CREATE: 'group_at'") >= 0 &&
    webhook.indexOf("GROUP_AT_MESSAGE_CREATE: 'group_at'") >= 0)
  ok('D8 groups.js 真的注册了 group/sync 与 group/diagnose',
    groups.indexOf("reg('group/sync'") >= 0 && groups.indexOf("reg('group/diagnose'") >= 0)
  ok('D9 group/sync 不打不存在的官方群列表接口（不去调 qq.getGroupList）',
    groups.indexOf('backfillFromEvents') >= 0 &&
    groups.indexOf('qq.getGroupList') < 0)
  ok('D10 group/list 仍按双键隔离（未被改成全表）',
    /find\(\{ \.\.\.scope\(user\), alive/.test(groups))
  ok('D11 前端空态改成可执行按钮 + 诊断，不再指向不存在的「群工具同步」',
    page.indexOf('ctx.syncGroups') >= 0 && page.indexOf("callAuto('group/sync'") >= 0 &&
    page.indexOf("call('group/diagnose'") >= 0 &&
    page.indexOf('暂无群，请先在「群工具」里同步群列表') < 0 &&
    page.indexOf('群事件') >= 0)
  ok('D12 前端写操作走 callAuto（项目契约）',
    page.indexOf("callAuto('group/sync'") >= 0 && page.indexOf("call('group/sync'") < 0)

  /* ── E. 过期断言已随功能演进修正（防 P8 假回归）── */
  console.log('\n=== E. 既有守卫同步演进 ===')
  const p8 = stripComments(p8Raw)
  ok('E1 P8 判据已改为 3 类消息事件并做双向一致性校验',
    p8.indexOf('两个群 @ 别名') >= 0 && p8.indexOf('MESSAGE_EVENTS.length === 3') >= 0)
  ok('E2 P8 软门控判据改判真实实现 primaryNavGroups（不再指向不存在的 sliceNavPages）',
    p8.indexOf('primaryNavGroups(slices.data.enabled)') >= 0)
  // 2026-11-06 后续：补齐「进退事件记录」时新增了 group.css。
  // 判据从「文件不存在」演进为「命名空间收敛、不污染订阅/关键词等无关模块」，
  // 否则守卫会因为功能正常演进而自判回归（过期断言 = 自判回归）。
  const gcss = fs.existsSync(path.join(ROOT, 'desktop/src/pages/group/group.css'))
    ? stripComments(R('desktop/src/pages/group/group.css')) : ''
  // 2026-11-06 后续：修「发消息页签单独掉行」时又加了本页局部的
  // `.page-group > .tabs`。它是 scoped 到群管理页的布局微调，不是全局皮肤覆盖，
  // 所以判据从「不许出现 .tabs」收敛为「不许有裸 .tabs 全局规则」——
  // 既保留「不污染订阅/关键词」的强度，也不再因正常演进而自判回归。
  const globalTabsRule = gcss.split('\n').some(line => /^\s*\.tabs\b/.test(line) && line.indexOf('{') >= 0)
  ok('E3 群管理样式用独立 .gec-* 命名空间且页签规则局部作用域，不污染无关模块',
    gcss.indexOf('.gec-card') >= 0 && gcss.indexOf('var(--bg-1)') >= 0 &&
    gcss.indexOf('.subc-') < 0 && gcss.indexOf('.kwc-') < 0 &&
    gcss.indexOf('.page-subscribe') < 0 &&
    gcss.indexOf('.page-group > .tabs') >= 0 && !globalTabsRule)

  console.log('\n' + '='.repeat(56))
  console.log('群回复 + 群登记守卫：' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) process.exit(1)
  console.log('✅ 全部通过')
}
main().catch(e => { console.error('守卫运行异常：', e); process.exit(1) })
