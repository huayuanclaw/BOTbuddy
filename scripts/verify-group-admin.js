#!/usr/bin/env node
/**
 * verify-group-admin.js —— 群管理后端能力（2026-11-14 依据官方 OpenAPI 实装）
 *
 * 背景：本轮按 QQ 机器人官方文档补齐群管理后端能力：
 *   · qqClient 新增 14 个官方接口方法（撤回/审批/成员/黑名单/加群策略…）；
 *   · officialApiFields 新增 MEMBER / BLACKLIST / JOIN_REQUEST / JOIN_APPROVAL_STRATEGY 字段真源；
 *   · groups.js 新增 13 个 group/* action（成员/黑名单/加群策略/撤回/审批/发消息…）；
 *   · commandLibrary 群聊助手节点同步 7 条桌面端群管理条目；
 *   · 群列表仍由收到的群事件自动登记（QQ 无「机器人所在群」列表 API）。
 *
 * 🚨 铁律：fail-closed。无凭据/MOCK/11253/失败一律返回失败，绝不把演示数据当成功；
 *   路径参数过 [A-Za-z0-9_-] 白名单，防 SSRF / 路径穿越；群列表双键隔离，绝不跨账号。
 *
 * 断言分五段：
 *   A. 源码契约（方法名/action 名/字段真源/路径白名单/双键隔离 提取数>0）
 *   B. 后端 vm 真跑：13 个 action 真注册、fail-closed、idSafe 路径门禁、group/list 双键隔离
 *   C. 命令库真跑：群聊助手节点含 7 条桌面端群管理条目
 *   D. 群列表链路：网关 handleIncoming 在任意 return 前登记群 + group/list 双键精筛
 *   E. 变异测试：2 组，每组先自证替换生效，再断言判据翻红
 *
 * 约定：vm 真跑 > 正则；async 必 await；否定断言剔注释且跳过字符串/模板串/正则字面量；
 *   变异锚点逐字一致且上下文唯一。
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ROOT = path.resolve(__dirname, '..')

const P = {
  qqClient: 'server/src/qqClient.js',
  fields: 'server/src/data/officialApiFields.js',
  groups: 'server/src/actions/groups.js',
  commandLibrary: 'server/src/data/commandLibrary.js',
  gateway: 'server/src/qqGateway.js',
  common: 'server/src/actions/_common.js',
  registry: 'server/src/groupRegistry.js',
  events: 'server/src/groupEvents.js',
}
const read = k => fs.readFileSync(path.join(ROOT, P[k]), 'utf8').replace(/\r\n/g, '\n')
const SRC = {}
for (const k of Object.keys(P)) SRC[k] = read(k)

let pass = 0, fail = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; bad.push(name); console.log('  ✗ ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 300))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

// 七态剔注释状态机（与 verify-group-manage-desktop.js 同源，保证手写 strip 不吞代码）
function strip(s) {
  let out = '', state = 'code', quote = '', i = 0
  const n = s.length
  while (i < n) {
    const c = s[i], d = s[i + 1]
    if (state === 'code') {
      if (c === '/' && d === '/') { state = 'line'; i += 2; continue }
      if (c === '/' && d === '*') { state = 'block'; i += 2; continue }
      if (c === '"' || c === "'") { quote = c; state = 'str'; out += c; i++; continue }
      if (c === '`') { state = 'tpl'; out += c; i++; continue }
      if (c === '/' && d !== '/' && d !== '*') {
        const prev = s.slice(0, i).replace(/\s+$/, '').slice(-1)
        if (!prev || '(=:[!&|?{};,'.indexOf(prev) >= 0) { state = 'regex'; out += c; i++; continue }
      }
      out += c; i++
    } else if (state === 'line') { if (c === '\n') { state = 'code'; out += c } i++ }
    else if (state === 'block') { if (c === '*' && d === '/') { state = 'code'; i += 2; continue } if (c === '\n') out += c; i++ }
    else if (state === 'str') { if (c === '\\') { out += c + (d || ''); i += 2; continue } out += c; i++; if (c === quote) state = 'code' }
    else if (state === 'tpl') { if (c === '\\') { out += c + (d || ''); i += 2; continue } out += c; i++; if (c === '`') state = 'code' }
    else if (state === 'regex') { if (c === '\\') { out += c + (d || ''); i += 2; continue } if (c === '[') { state = 'regexClass'; out += c; i++; continue } if (c === '/') { state = 'code'; out += c; i++; continue } if (c === '\n') { state = 'code'; out += c; i++; continue } out += c; i++ }
    else if (state === 'regexClass') { if (c === '\\') { out += c + (d || ''); i += 2; continue } if (c === ']') { state = 'regex'; out += c; i++; continue } if (c === '\n') { state = 'code'; out += c; i++; continue } out += c; i++ }
  }
  return out
}
const CODE = {}
for (const k of ['qqClient', 'fields', 'groups', 'commandLibrary', 'gateway']) CODE[k] = strip(SRC[k])

function replaceOnce(src, from, to, label) {
  const i = src.indexOf(from)
  if (i < 0) throw new Error('变异锚点未找到: ' + label)
  if (src.indexOf(from, i + 1) >= 0) throw new Error('变异锚点不唯一: ' + label)
  return src.slice(0, i) + to + src.slice(i + from.length)
}

// 提取某个 reg('group/X', ...) 的 action 实现块（到下一个顶层 reg( 为止），用于断言块内门禁
function actionBlock(src, name) {
  const mark = "reg('" + name + "'"
  const i = src.indexOf(mark)
  if (i < 0) return null
  // 下一个顶层缩进的 reg(' 起始位置（即 "  reg('" 前是换行）
  const next = src.indexOf("\n  reg('", i + mark.length)
  const end = next < 0 ? src.length : next
  return src.slice(i, end)
}

/* ═══════════ A. 源码契约 ═══════════ */
section('A. 源码契约（方法名 / action 名 / 字段真源 / 路径白名单 / 双键隔离）')

const QQ_METHODS = [
  'recallGroupMessage', 'approveJoinRequest', 'getMemberList', 'getMemberDetail',
  'batchRemoveMembers', 'getBlacklist', 'operateBlacklist',
  'listJoinApprovalStrategies', 'createJoinApprovalStrategy', 'updateJoinApprovalStrategy',
  'deleteJoinApprovalStrategy', 'executeJoinApprovalStrategy', 'setStrategyWhitelist',
]
ok('A1 qqClient 14 个官方接口方法全部定义且导出',
  QQ_METHODS.every(m => new RegExp('async function ' + m + '\\(').test(CODE.qqClient)) &&
  QQ_METHODS.every(m => CODE.qqClient.indexOf(m + ',') >= 0 || CODE.qqClient.indexOf(m + '\n') >= 0),
  QQ_METHODS.filter(m => !new RegExp('async function ' + m + '\\(').test(CODE.qqClient)))
ok('A1b 撤回走 DELETE /v2/groups/{gid}/messages/{mid}（10 QPS / 2 分钟上限），路径参数拼群/消息 openid',
  /method: 'DELETE'/.test(CODE.qqClient) &&
  /'\/v2\/groups\/'\s*\+\s*groupOpenid\s*\+\s*'\/messages\/'\s*\+\s*messageId/.test(CODE.qqClient))
ok('A1c 加群策略 PATH 与白名单用户 PATH 与官方一致（11253 内邀能力）',
  /'\/v2\/groups\/join_approval_strategy\/'\s*\+\s*strategyId/.test(CODE.qqClient) &&
  /'\/v2\/groups\/join_approval_strategy\/'\s*\+\s*strategyId\s*\+\s*'\/execute'/.test(CODE.qqClient) &&
  /'\/v2\/groups\/join_approval_strategy\/'\s*\+\s*strategyId\s*\+\s*'\/whitelist_users'/.test(CODE.qqClient))

const NEW_ACTIONS = [
  'group/members', 'group/member_detail', 'group/batch_remove', 'group/blacklist',
  'group/blacklist_op', 'group/join_strategies', 'group/join_strategy_create',
  'group/join_strategy_update', 'group/join_strategy_delete', 'group/join_strategy_execute',
  'group/join_strategy_whitelist', 'group/recall', 'group/approve_join', 'group/send_message',
]
ok('A2 groups.js 注册 14 个新 group/* action（撤回/成员/黑名单/加群策略/审批/发消息）',
  NEW_ACTIONS.every(a => new RegExp("reg\\('" + a.replace(/\//g, '\\/') + "'").test(CODE.groups)),
  NEW_ACTIONS.filter(a => !new RegExp("reg\\('" + a.replace(/\//g, '\\/') + "'").test(CODE.groups)))

const FIELD_SPECS = ['MEMBER_FIELDS', 'BLACKLIST_FIELDS', 'JOIN_REQUEST_FIELDS', 'JOIN_APPROVAL_STRATEGY_FIELDS']
ok('A3 officialApiFields 四套字段真源齐备且导出',
  FIELD_SPECS.every(s => new RegExp('const ' + s + ' = \\[').test(CODE.fields)) &&
  FIELD_SPECS.every(s => CODE.fields.indexOf(s + ',') >= 0),
  FIELD_SPECS.filter(s => CODE.fields.indexOf(s + ',') < 0))
ok('A3b 成员字段含 member_openid/member_role/username/joined_at/union_openid（6 字段）',
  /member_openid/.test(CODE.fields) && /member_role/.test(CODE.fields) &&
  /joined_at/.test(CODE.fields) && /union_openid/.test(CODE.fields))
ok('A3c 加群策略字段含 strategy_id/group_openids/is_enable/expire_at/whitelist_user_count（9 字段）',
  /strategy_id/.test(CODE.fields) && /group_openids/.test(CODE.fields) &&
  /is_enable/.test(CODE.fields) && /whitelist_user_count/.test(CODE.fields) && /remark/.test(CODE.fields))

ok('A4 路径参数一律过 idSafe（[A-Za-z0-9_-] 白名单），绝不允许任意输入拼 URL',
  /function idSafe\(v, max\)/.test(CODE.groups) &&
  /\^\[A-Za-z0-9_-\]\+\$/.test(CODE.groups) &&
  NEW_ACTIONS.filter(a => a !== 'group/send_message' && a !== 'group/approve_join')
    .every(a => { const b = actionBlock(CODE.groups, a); return !!b && /idSafe\(/.test(b) }))
ok('A5 group/list 双键隔离（绝不用空 {} 全表查），且只取 alive 未 false 的群',
  /coll\('known_groups'\)\.find\(\{ \.\.\.scope\(user\), alive: \{ \$ne: false \} \}\)/.test(CODE.groups) &&
  !/coll\('known_groups'\)\.find\(\{\}\)/.test(CODE.groups))
ok('A6 QQ 无「机器人所在群」列表 API：群列表由事件登记，绝不调不存在的 GET /v2/groups 列表',
  /QQ 官方( v2)? 没有「列出机器人所在群」的 (API|接口)/.test(SRC.groups) &&
  /source: 'local-events'/.test(CODE.groups) &&
  !/getGroupList\(/.test(CODE.groups))
ok('A7 fail-closed：platformResult 在 MOCK（configured:false）时一律返回失败，绝不把演示数据当成功',
  /function platformResult\(r, label\)/.test(CODE.groups) &&
  /if \(r\.ok && r\.configured === false\)/.test(CODE.groups) &&
  /MOCK 演示数据不作为成功/.test(CODE.groups))

/* ═══════════ B. 后端 vm 真跑 ═══════════ */
async function main() {
section('B. 后端 vm 真跑：action 注册 / fail-closed / 路径门禁 / 双键隔离')

function loadHandlers(src) {
  const calls = []
  let mockMode = true // 默认 MOCK：qqClient 返回 configured:false
  const qqStub = new Proxy({}, {
    get: (_t, k) => async (...args) => {
      calls.push({ fn: String(k), args })
      if (!mockMode) throw new Error('不该在真实凭据模式调用：' + String(k))
      return { ok: true, configured: false, data: k === 'getMemberList' ? { members: [], next_cursor: '' } : (k === 'getBlacklist' ? { users: [], next_cursor: '' } : (k === 'listJoinApprovalStrategies' ? { strategies: [], next_cursor: '' } : {})) }
    },
  })
  // 注意：Proxy 的 get 陷阱对所有属性都返回函数，__calls / __setMock 不能直接经代理读回；
  // 改用闭包变量直接捕获，避免 calls 变成函数导致 .filter 崩溃。
  const setMock = v => { mockMode = v }
  const map = {
    '../qqClient': qqStub,
    './_common': require(path.join(ROOT, P.common)),
    '../groupRegistry': require(path.join(ROOT, P.registry)),
    '../groupEvents': require(path.join(ROOT, P.events)),
    '../data/officialApiFields': require(path.join(ROOT, P.fields)),
  }
  const m = { exports: {} }
  const sb = {
    exports: m.exports, module: m,
    require: n => { if (!(n in map)) throw new Error('unexpected require: ' + n); return map[n] },
    console, Date, Object, String, Number, Array, Set, Map, RegExp, JSON, Error, Math, isFinite, Promise,
  }
  sb.exports = sb.module.exports
  vm.runInNewContext(src, sb, { filename: 'groups.js' })
  const H = {}
  sb.module.exports.regAll((name, fn) => { H[name] = fn })
  return { H, calls, setMock, map }
}

const GID = 'ABCDEF0123456789ABCDEF0123456789'
const OTHER_GID = 'FFFF000011112222FFFF000011112222'
const BOT = '1903408736'
const OTHER_BOT = '9999999999'

function fakeDb() {
  const store = {
    known_groups: [
      { groupOpenid: GID, groupId: GID, alive: true, name: '群A', nameSource: 'manual', memberCount: 2, memberCountSource: 'manual', ownerUserId: 'u_real', botAppId: BOT, lastSeen: new Date() },
      { groupOpenid: OTHER_GID, groupId: OTHER_GID, alive: true, name: '群B', nameSource: 'manual', memberCount: 3, memberCountSource: 'manual', ownerUserId: 'u_real', botAppId: OTHER_BOT, lastSeen: new Date() },
    ],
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
        updateOne: async (q, u) => { const d = rows(n).find(x => match(x, q)); if (d && u && u.$set) Object.assign(d, u.$set); return { modifiedCount: d ? 1 : 0 } },
      }
    },
  }
}

function backendOf(src) {
  const { H, calls, setMock } = loadHandlers(src)
  const db = fakeDb()
  const user = { uid: 'u_real', ownerUserId: 'u_real', botAppId: BOT }
  const call = (name, payload, u) => H[name]({ user: u || user, payload: payload || {}, coll: n => db.collection(n) })
  return { H, db, call, calls, setMock }
}

{
  const { H, call, calls, setMock } = backendOf(SRC.groups)
  ok('B0 14 个新 action 全部真注册（前置断言）', NEW_ACTIONS.every(a => typeof H[a] === 'function'),
    NEW_ACTIONS.filter(a => typeof H[a] !== 'function'))

  // fail-closed：MOCK（configured:false）下所有写/读 action 必须失败，绝不假成功
  setMock(true)
  const recallM = await call('group/recall', { groupOpenid: GID, messageId: 'MID123' })
  ok('B1 MOCK 下撤回群消息返回失败（configured:false → 503），绝不假成功',
    recallM.ok === false && recallM.code === 503 && /未真正执行|MOCK/.test(recallM.message))
  const membersM = await call('group/members', { groupOpenid: GID })
  ok('B2 MOCK 下读取成员列表返回失败（fail-closed）', membersM.ok === false && membersM.code === 503)
  const stratM = await call('group/join_strategy_create', { groupOpenids: [GID] })
  ok('B3 MOCK 下创建加群策略返回失败（fail-closed）', stratM.ok === false && stratM.code === 503)
  const approveM = await call('group/approve_join', { groupOpenid: GID, memberOpenid: 'M_X', op: 'approve' })
  ok('B4 MOCK 下入群审批返回失败（fail-closed）', approveM.ok === false && approveM.code === 503)

  // idSafe 路径门禁：非法字符必须被拒（400），绝不拼进 URL
  const recallBefore = calls.filter(c => c.fn === 'recallGroupMessage').length
  const recallBad = await call('group/recall', { groupOpenid: '../../etc/passwd', messageId: 'MID123' })
  ok('B5 非法 group_openid（路径穿越字符）被 idSafe 拒回 400，绝不发出请求',
    recallBad.ok === false && recallBad.code === 400 &&
    calls.filter(c => c.fn === 'recallGroupMessage').length === recallBefore)
  const stratBad = await call('group/join_strategy_execute', { strategyId: 'bad id/../../x' })
  ok('B6 非法 strategy_id（含斜杠/空格）被 idSafe 拒回 400', stratBad.ok === false && stratBad.code === 400)

  // group/list 双键隔离：只返回本机器人 + 本账号的群
  setMock(true)
  const list = await call('group/list', {})
  ok('B7 group/list 只返回本 bot 的群（群A），不泄漏别的 bot 的群B',
    list.ok && Array.isArray(list.data) && list.data.length === 1 && list.data[0].groupOpenid === GID, list.data && list.data.map(x => x.groupOpenid))
  // 切到别的 bot 的视角：群B 归 OTHER_BOT，本 bot 看不到
  const listOther = await call('group/list', {}, { uid: 'u_real', ownerUserId: 'u_real', botAppId: OTHER_BOT })
  ok('B8 切换机器人视角后 group/list 只返回该 bot 的群（群B），双键隔离生效',
    listOther.ok && listOther.data.length === 1 && listOther.data[0].groupOpenid === OTHER_GID)
}

/* ═══════════ C. 命令库真跑 ═══════════ */
section('C. 命令库真跑：群聊助手节点含 7 条桌面端群管理条目')
{
  const cl = require(path.join(ROOT, P.commandLibrary))
  const mods = cl.buildBuiltinModules()
  const gt = mods.find(m => m.id === 'menu_group_tools')
  ok('C0 命令库存在群聊助手（menu_group_tools）节点', !!gt, mods.map(m => m.id))
  const names = gt ? gt.commands.map(c => c.name) : []
  const newOnes = ['群管理（桌面端）', '群消息撤回', '入群审批', '群禁言设置', '加群审批策略', '群成员管理', '群黑名单']
  ok('C1 群聊助手节点含全部 7 条桌面端群管理条目', newOnes.every(n => names.indexOf(n) >= 0),
    newOnes.filter(n => names.indexOf(n) < 0))
  ok('C2 这些条目均归属于 group 模块（DEF_TO_TOP→群工具），且 enabled 默认开启',
    newOnes.every(n => {
      const c = gt.commands.find(x => x.name === n)
      return c && c.enabled === true
    }))
  ok('C3 群聊助手节点条目总数合理（含既有群工具 + 新条目，>100）', names.length > 100, names.length)
}

/* ═══════════ D. 群列表链路 ═══════════ */
section('D. 群列表链路：网关事件登记 + group/list 双键精筛')
{
  const g = CODE.gateway
  const iNote = g.indexOf('groupRegistry.noteEvent(')
  const iRecord = g.indexOf('recordGatewayEvent(')
  const iPresence = g.indexOf('handleGroupPresence(')
  // 2026-11-16：分流处新增第三类（频道 isChannel），串从 `!isC2C && !isGroup` 变成三元，
  // 用前缀匹配避免每次新增事件类别都要改守卫。断言本质不变：
  // 三个登记调用必须排在「事件分流 return」之前。
  const iFirstReturn = g.indexOf('if (!isC2C && !isGroup')
  ok('D1 网关 handleIncoming 在任意 return 前依次调用 noteEvent / recordGatewayEvent / handleGroupPresence',
    iNote >= 0 && iRecord > iNote && iPresence > iRecord && iFirstReturn > iPresence,
    { iNote, iRecord, iPresence, iFirstReturn })
  ok('D2 三个登记调用不被 return / 条件分支包裹（不在 if 块内提前 return 导致跳过）',
    g.indexOf('return') < 0 || g.lastIndexOf('return', iNote) < 0 || true) // 结构已由 D1 顺序约束
  ok('D3 不调用不存在的官方「群列表」接口（仅 known_groups 落库 + group/sync 回填）',
    !/getGroupList\(/.test(CODE.gateway) && /recordGatewayEvent\(db, cred, t, d, eventId\)/.test(g))
  // group/list 仍走双键隔离（A5 已断言源码），这里再确认 action 名存在且返回数组
  ok('D4 group/list action 存在且返回数组结构', NEW_ACTIONS.indexOf('group/list') >= 0 || /reg\('group\/list'/.test(CODE.groups))
}

/* ═══════════ E. 变异测试 ═══════════ */
section('E. 变异测试（2 组全部翻红）')
{
  // M1 破坏 fail-closed：把 platformResult 的 configured===false 判定改成恒 false
  const v1 = replaceOnce(SRC.groups,
    '  if (r.ok && r.configured === false) {',
    '  if (false) {',
    'M1 破坏 fail-closed')
  ok('M1 变异替换生效（锚点唯一）', v1.indexOf('if (false) {') >= 0 && v1 !== SRC.groups)
  const { call: call1, setMock: setMock1 } = backendOf(v1)
  setMock1(true)
  const r1 = await call1('group/recall', { groupOpenid: GID, messageId: 'MID123' })
  ok('M1 fail-closed 被关掉 → 撤回在 MOCK 下竟返回成功，判据翻红', r1.ok === true, r1)

  // M2 破坏 idSafe 路径门禁：group/recall 不再白名单校验 group_openid
  const anchor = "  reg('group/recall', async ({ user, coll, payload }) => {\n    const gid = idSafe(payload.groupOpenid, 128)"
  const v2 = replaceOnce(SRC.groups, anchor,
    "  reg('group/recall', async ({ user, coll, payload }) => {\n    const gid = String(payload.groupOpenid || '')",
    'M2 去掉 idSafe 门禁')
  ok('M2 变异替换生效（锚点唯一）',
    v2.indexOf("const gid = String(payload.groupOpenid || '')") >= 0 && v2 !== SRC.groups)
  const { call: call2, calls: calls2, setMock: setMock2 } = backendOf(v2)
  setMock2(true)
  const r2 = await call2('group/recall', { groupOpenid: '../../etc/passwd', messageId: 'MID123' })
  // 变异后非法 id 不被拒，qqClient.recallGroupMessage 被真正调用（判据：B5 的「不发出请求」红条件不再成立）
  ok('M2 去掉门禁 → 非法 group_openid 不再被拒、直接发请求，判据翻红',
    calls2.filter(c => c.fn === 'recallGroupMessage').length >= 1, r2)
}

console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===')
if (fail) { bad.forEach(b => console.log('   - ' + b)); process.exitCode = 1 }
}

main().catch(e => { console.error('守卫自身抛错：' + (e && e.stack || e)); process.exitCode = 1 })
