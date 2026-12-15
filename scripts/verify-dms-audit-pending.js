/* verify-dms-audit-pending.js
 * 频道私信「304023 / 304024 被误判为发送失败」回归守卫。
 *
 * 官方文档依据：
 *   dms.html            POST /users/@me/dms、POST /dms/{guild_id}/messages
 *                       主动 2 条/人/天、累计 200 条/天，被动（带 msg_id）不限条数
 *   error/error.html    304023 PUSH_MSG_ASYNC_OK  推送消息异步调用成功, 等待人工审核
 *                       304024 REPLY_MSG_ASYNC_OK 回复消息异步调用成功, 等待人工审核
 *
 * 旧 bug：channelApi.sendDmsMessage 用「HTTP 200 + code≠0 ⇒ 抛错」一刀切，
 *   把「异步调用成功、等待人工审核」抛成『私信发送失败：…（不是失败）』，
 *   桌面端显示红字失败，且平台已收下的消息既不落库也不提示审核，用户反复重发。
 *
 * 本守卫一律 vm/new Function 真跑，纯静态锚点只作附带校验；每条关键判据都有变异翻红。
 */
'use strict'
const fs = require('fs')
const path = require('path')
const ROOT = path.resolve(__dirname, '..')
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')

const SRC = {
  api: read('server/src/channelApi.js'),
  ops: read('server/src/actions/channelOps.js'),
  chat: read('desktop/src/pages/c2c/Chat.page.tsx'),
  qq: read('server/src/qqClient.js'),
  gw: read('server/src/qqGateway.js')
}
let pass = 0, fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log('  ✅ ' + name) }
  else { fail++; console.log('  ❌ ' + name + (detail ? ' → ' + String(detail).slice(0, 300) : '')) }
}
const eq = (a, b, name) => ok(name, a === b, 'got=' + JSON.stringify(a) + ' want=' + JSON.stringify(b))
const mutate = (s, from, to) => {
  if (s.indexOf(from) < 0) throw new Error('变异锚点不存在：' + from)
  return s.replace(from, to)
}

/* ───────────── A. channelApi.sendDmsMessage 真跑上游响应 ───────────── */
console.log('\n=== A. 私信端点响应判定（vm 真跑 channelApi.js） ===')

function loadApi(source, resp, opts) {
  const o = opts || {}
  const calls = []
  const qqStub = {
    isMock: () => false,
    getAppToken: async () => 'tk_test',
    currentCred: () => ({ appId: 'bot_1' }),
    hintOf: (code, fb) => String(fb || ('QQ 错误码 ' + code)),
    apiFetch: async (p, init) => {
      calls.push({ path: p, init })
      return {
        ok: (o.status || 200) >= 200 && (o.status || 200) < 300,
        status: o.status || 200,
        json: async () => resp
      }
    }
  }
  const mod = { exports: {} }
  const fn = new Function('require', 'module', 'exports', 'console', source)
  fn(name => {
    if (name === './qqClient') return qqStub
    throw new Error('未桩的 require: ' + name)
  }, mod, mod.exports, { log() {}, error() {} })
  return { api: mod.exports, calls }
}

function errOf(p) { return p.then(() => null, e => e) }

async function testApi() {
  const AUD = { code: 304023, message: 'push message is waiting for audit', data: { message_audit: { audit_id: 'AUD_23' } } }
  const A1 = loadApi(SRC.api, AUD)
  const r1 = await A1.api.sendDmsMessage('DMS_1', { content: '你好' })
  ok('A1 304023（HTTP 200）不抛错：官方「异步调用成功」不是失败',
    !!r1 && r1.audit === true && r1.auditPending === true && r1.delivered === false)
  eq(r1 && r1.message_id, '', 'A2 审核态没有 message_id（官方只给 audit_id）')
  eq(r1 && r1.auditId, 'AUD_23', 'A3 透出 data.message_audit.audit_id 供事后核对')
  eq(r1 && r1.auditCode, '304023', 'A4 保留官方 code 便于区分主动/被动审核')
  eq(r1 && r1.passive, false, 'A5 不带 msg_id ⇒ 主动口径（计入今日 2 条）')
  eq(A1.calls[0] && A1.calls[0].path, '/dms/DMS_1/messages', 'A6 端点仍是官方 POST /dms/{guild_id}/messages')
  ok('A7 主动请求体不带 msg_id', !/msg_id/.test(String(A1.calls[0] && A1.calls[0].init.body)))

  const A2 = loadApi(SRC.api, { code: 304024, data: { message_audit: { audit_id: 'AUD_24' } } })
  const r2 = await A2.api.sendDmsMessage('DMS_1', { content: '回复', msgId: 'IN_1' })
  ok('A8 304024（被动回复审核中）同样不是失败',
    !!r2 && r2.audit === true && r2.delivered === false && r2.auditCode === '304024')
  eq(r2 && r2.passive, true, 'A9 带 msg_id ⇒ 被动口径（不占额度）')
  ok('A10 被动请求体真的带 msg_id', /"msg_id":"IN_1"/.test(String(A2.calls[0] && A2.calls[0].init.body)))

  const A3 = loadApi(SRC.api, { code: 304049, message: '私信主动消息数限频' }, { status: 404 })
  const e3 = await errOf(A3.api.sendDmsMessage('DMS_1', { content: 'x' }))
  ok('A11 真错误（404 + 304049）仍按失败抛错', !!e3 && /私信发送失败/.test(String(e3.message)))
  eq(e3 && e3.code, '304049', 'A12 官方 code 仍挂到 error 上（action 才能分流）')

  const A4 = loadApi(SRC.api, { id: 'MID_1' })
  const r4 = await A4.api.sendDmsMessage('DMS_1', { content: 'ok', msgId: 'IN_1' })
  eq(r4 && r4.message_id, 'MID_1', 'A13 正常成功仍返回 message_id')
  ok('A14 正常成功不带审核态', !(r4 && r4.audit))

  // 变异：审核码判断被摘掉 ⇒ 304023 退化成「发送失败」，A1 必须翻红
  const broken = mutate(SRC.api, "if (DMS_AUDIT_CODES.has(codeStr)) {", "if (false) {")
  const B1 = loadApi(broken, AUD)
  const eb = await errOf(B1.api.sendDmsMessage('DMS_1', { content: '你好' }))
  ok('A15 变异：摘掉 304023/304024 审核分支 ⇒ 真的抛成「私信发送失败」（翻红证据）',
    !!eb && /私信发送失败/.test(String(eb.message)), eb && eb.message)
}

/* ───────────── B. action dms_send 的审核态回执 / 留档 ───────────── */
console.log('\n=== B. dms_send 真跑（vm 真跑 channelOps.js） ===')

function fakeColl(o) {
  const opt = o || {}
  const calls = []
  return {
    calls,
    coll: name => ({
      insertOne: async doc => { calls.push({ op: 'insertOne', name, doc }); return { insertedId: 'x' } },
      countDocuments: async () => 0,
      findOne: async () => (name === 'dm_quota_block' ? null : null),
      updateOne: async () => ({ modifiedCount: 1 }),
      find: () => ({ sort: () => ({ limit: () => ({ toArray: async () => [] }) }), toArray: async () => [] })
    })
  }
}

function loadOps(source, sendResult, over) {
  const o = over || {}
  const handlers = {}
  const sent = [], created = []
  const capStub = {
    createDms: async (uid, gid) => { created.push({ uid, gid }); return { guild_id: 'DMS_NEW', channel_id: 'CH_DM' } },
    sendDmsMessage: async (gid, opts) => {
      sent.push({ gid, opts })
      if (o.throwCode) {
        const e = new Error('上游拒绝')
        e.code = o.throwCode
        throw e
      }
      return sendResult
    },
    recallDmsMessage: async () => ({}),
    listMembers: async () => [],
    getMember: async () => ({})
  }
  const stubs = {
    '../qqClient': { currentCred: () => ({ appId: 'bot_1' }), auditNoteOf: () => '' },
    '../channelApi': capStub,
    '../data/channelCapabilities': { CAPS: {}, EVENTS: [], LIMITS: {} },
    './_common': require(path.join(ROOT, 'server/src/actions/_common.js'))
  }
  const mod = { exports: {} }
  new Function('require', 'module', 'exports', 'console', source)(
    name => stubs[name] || require(path.join(ROOT, 'server/src/actions', name)),
    mod, mod.exports, { log() {}, error() {} })
  mod.exports.regAll((action, handler) => { handlers[action] = handler })
  handlers.__calls = { sent, created }
  return handlers
}

const AUDIT_RESULT = {
  message_id: '', audit: true, auditPending: true, delivered: false,
  auditId: 'AUD_23', auditCode: '304023', passive: false
}

async function testOps() {
  const c = fakeColl()
  const h = loadOps(SRC.ops, AUDIT_RESULT)
  const r = await h['channel/op']({
    user: { uid: 'u1', botAppId: 'bot_1' },
    payload: { op: 'dms_send', dmsGuildId: 'DMS_1', userId: 'U100', sourceGuildId: 'G1', dmsChannelId: 'CH_DM', content: '你好' },
    coll: c.coll
  })
  ok('B1 审核态是成功回执（r.ok=true），绝不再报「私信发送失败」/「已下发」',
    r && r.ok === true && !/发送失败/.test(String(r.message || '')) && !/已下发/.test(String(r.message || '')),
    JSON.stringify(r))
  ok('B2 回执如实标注 audit / 未送达 / 无 message_id',
    !!(r && r.data && r.data.audit === true && r.data.auditPending === true &&
      r.data.delivered === false && r.data.messageId === '' && r.data.auditId === 'AUD_23'),
    JSON.stringify(r && r.data))
  ok('B3 文案写清「人工审核 + 对方暂时看不到 + 无法查询进度」',
    /人工审核/.test(String(r.message || '')) && /对方看不到/.test(String(r.message || '')) && /无法查询进度/.test(String(r.message || '')),
    r.message)
  ok('B4 文案给可操作出口：让对方先发一条、5 分钟内走被动不占额度',
    /让对方先在 QQ 私信里给机器人发一条/.test(String(r.message || '')) &&
    /5 分钟内/.test(String(r.message || '')) && /不占额度/.test(String(r.message || '')),
    r.message)
  const ins = c.calls.find(x => x.op === 'insertOne' && x.name === 'channel_messages')
  ok('B5 审核态仍落库（否则事后查不到「为什么对方没收到」）',
    !!ins && ins.doc.scene === 'dm' && ins.doc.direction === 'out' && ins.doc.openid === 'U100')
  ok('B6 落库标 auditPending=true / delivered=false / auditId',
    !!ins && ins.doc.auditPending === true && ins.doc.delivered === false && ins.doc.auditId === 'AUD_23',
    JSON.stringify(ins && ins.doc))
  ok('B7 主动审核态仍计入今日额度（passive=false，不冒充被动）',
    !!ins && ins.doc.passive === false && /^audit_/.test(String(ins.doc.msgId || '')),
    ins && ins.doc.msgId)
  eq(h.__calls.sent.length, 1, 'B8 只提交一次（不因审核态重复重发，避免多张审核单）')
  eq(h.__calls.created.length, 0, 'B9 审核态不误判为会话失效、不重建会话')

  // 被动审核态（304024）
  const c2 = fakeColl()
  const h2 = loadOps(SRC.ops, Object.assign({}, AUDIT_RESULT, { auditCode: '304024', passive: true }))
  const r2 = await h2['channel/op']({
    user: { uid: 'u1', botAppId: 'bot_1' },
    payload: { op: 'dms_send', dmsGuildId: 'DMS_1', userId: 'U100', content: '回复', msgId: 'IN_1' },
    coll: c2.coll
  })
  const ins2 = c2.calls.find(x => x.op === 'insertOne' && x.name === 'channel_messages')
  ok('B10 被动审核态 mode=passive / passive=true / 不占额度',
    !!(r2 && r2.ok && r2.data.mode === 'passive' && ins2 && ins2.doc.passive === true) &&
    /不占主动额度/.test(String(r2.message || '')), JSON.stringify(r2 && r2.data))

  // 正常成功仍走原路径（不破坏既有 78 条契约）
  const c3 = fakeColl()
  const h3 = loadOps(SRC.ops, { message_id: 'MID_1', passive: false })
  const r3 = await h3['channel/op']({
    user: { uid: 'u1', botAppId: 'bot_1' },
    payload: { op: 'dms_send', dmsGuildId: 'DMS_1', userId: 'U100', content: 'ok' },
    coll: c3.coll
  })
  ok('B11 正常成功仍回「私信已下发」，不带审核态',
    !!(r3 && r3.ok && r3.data.messageId === 'MID_1' && !r3.data.audit && /已下发/.test(String(r3.message || ''))),
    JSON.stringify(r3))

  // 空 message_id 且无审核态 ⇒ 仍 fail-closed（旧 B13 语义不变）
  const c4 = fakeColl()
  const h4 = loadOps(SRC.ops, { message_id: '', passive: false })
  const r4 = await h4['channel/op']({
    user: { uid: 'u1', botAppId: 'bot_1' },
    payload: { op: 'dms_send', dmsGuildId: 'DMS_1', userId: 'U100', content: 'x' },
    coll: c4.coll
  })
  ok('B12 无 message_id 且非审核态 ⇒ 仍 502 且不落库',
    !!(r4 && !r4.ok && r4.code === 502) && !c4.calls.some(x => x.op === 'insertOne'),
    JSON.stringify(r4))

  // 变异 1：还原旧实现（不识别审核态）⇒ 审核态落进「官方未返回 message_id」502 失败
  const m1 = mutate(SRC.ops, 'const audit = !!(d.audit === true || d.auditPending === true)',
    'const audit = false')
  const hm1 = loadOps(m1, AUDIT_RESULT)
  const rm1 = await hm1['channel/op']({
    user: { uid: 'u1', botAppId: 'bot_1' },
    payload: { op: 'dms_send', dmsGuildId: 'DMS_1', userId: 'U100', content: '你好' },
    coll: fakeColl().coll
  })
  ok('B13 变异：还原旧实现（不识别审核态）⇒ 又变成 502「发送失败」（翻红证据）',
    !!(rm1 && rm1.ok === false && rm1.code === 502), JSON.stringify(rm1))

  // 变异 2：落库不标 auditPending ⇒ B6 翻红
  const m2 = mutate(SRC.ops, 'auditPending: audit, delivered: !audit, auditId, auditCode,',
    'auditPending: false, delivered: true, auditId, auditCode,')
  const cm2 = fakeColl()
  const hm2 = loadOps(m2, AUDIT_RESULT)
  await hm2['channel/op']({
    user: { uid: 'u1', botAppId: 'bot_1' },
    payload: { op: 'dms_send', dmsGuildId: 'DMS_1', userId: 'U100', content: '你好' },
    coll: cm2.coll
  })
  const im2 = cm2.calls.find(x => x.op === 'insertOne' && x.name === 'channel_messages')
  ok('B14 变异：审核态被写成「已送达」⇒ B6 判据翻红',
    !!(im2 && im2.doc.auditPending === false && im2.doc.delivered === true),
    JSON.stringify(im2 && im2.doc))
}

/* ───────────── C. 全链路静态锚点 + 变异 ───────────── */
function testStatic() {
  console.log('\n=== C. 前端 / 网关 / 客户端 审核态透传（静态锚点 + 变异） ===')
  ok('C1 前端按 res.data.audit / auditPending 识别审核态',
    /const audit = !!\(res\.data && \(res\.data\.audit === true \|\| res\.data\.auditPending === true\)\)/.test(SRC.chat))
  ok('C2 前端回执写「已提交平台人工审核」且不再写「发送失败」',
    /私信已提交平台人工审核/.test(SRC.chat) &&
    SRC.chat.indexOf('私信发送失败：频道消息在审核中') < 0)
  ok('C3 前端审核消息气泡标「审核中（对方暂不可见）」',
    /m\.auditPending \? ' · 审核中（对方暂不可见）'/.test(SRC.chat))
  ok('C4 前端主动状态栏提示「需平台人工审核」',
    /私信 · 主动（需平台人工审核）· 今日已发/.test(SRC.chat))
  ok('C5 审核态消息体带 auditPending 字段（刷新前可见）',
    /auditPending: audit, auditId: String\(\(res\.data && res\.data\.auditId\) \|\| ''\)/.test(SRC.chat))
  ok('C6 dm_history 透出审核态（刷新后仍显示审核中，不变成已送达）',
    /auditPending: r\.auditPending === true \|\| \(r\.delivered === false && !!r\.auditId\)/.test(SRC.ops))
  ok('C7 qqClient 对 304024 也按审核态处理（被动消息同理）',
    /String\(code\) === '304023' \|\| String\(code\) === '304024'/.test(SRC.qq) &&
    /304024: '回复消息已提交/.test(SRC.qq))
  ok('C8 网关自动回复的私信审核态也落库（out.auditPending / auditId）',
    /isChannelDm \? \(!!out && \(out\.auditPending === true \|\| out\.audit === true\)\)/.test(SRC.gw) &&
    /isChannelDm \? String\(\(out && out\.auditId\) \|\| ''\)/.test(SRC.gw))
  ok('C9 通用错误分支仍保留（真错误照旧 fail-closed）',
    /私信发送失败：' \+ hint/.test(SRC.api) && /err\.code = code \? String\(code\) : ''/.test(SRC.api))
  const m = mutate(SRC.chat, 'const audit = !!(res.data && (res.data.audit === true || res.data.auditPending === true))',
    'const audit = false')
  ok('C10 变异：前端丢掉审核识别 ⇒ C1 翻红',
    !/const audit = !!\(res\.data/.test(m))
  const m2 = mutate(SRC.ops, 'auditPending: r.auditPending === true || (r.delivered === false && !!r.auditId)',
    'auditPending: false')
  ok('C11 变异：dm_history 不透出审核态 ⇒ C6 翻红',
    !/auditPending: r\.auditPending === true/.test(m2))
}

;(async () => {
  try {
    await testApi()
    await testOps()
    testStatic()
  } catch (e) {
    ok('守卫执行异常', false, String((e && e.stack) || e))
  }
  console.log('\n===============================================')
  console.log('结果：' + pass + ' / ' + fail + ' 通过，失败 ' + fail)
  process.exit(fail ? 1 : 0)
})()
