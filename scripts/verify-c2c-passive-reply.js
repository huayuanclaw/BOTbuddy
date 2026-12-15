/**
 * 守卫：单聊被动回复按 QQ 官方文档（C2C_MESSAGE_CREATE d.id → msg_id）如实打通
 * ───────────────────────────────────────────────────────────────────────
 * 依据文档：
 *   · 发送单聊消息 POST /v2/users/{openid}/messages：msg_id 被动回复，60 分钟内每条最多 4 次；
 *     msg_seq 与 msg_id 联合去重，相同组合重复发送失败；主动消息受每好友每天 1000 条限制。
 *   · C2C_MESSAGE_CREATE：d.id 即 msg_id，author.user_openid 为目标，同 msg_id 可能重复推送。
 *
 * 真跑原则：
 *   · 真跑 server/src/actions/c2c.js 的 c2c/send（regAll 注入自定义 reg）；
 *   · 桩 qqClient.sendC2cMessage 捕获实际收到的 msgId，返回带 msgSeq 的真 shape；
 *   · 内存假 coll 提供 c2c_history 入站记录（含 srcMsgId=官方 d.id）；
 *   · 验证：窗口内被动回复透传 msg_id / 超时降级主动 / 跨用户 msg_id 拒用 /
 *     落库 passive+msgSeq 与 send 同源 / 前端文案对齐文档；
 *   · 变异翻红：去掉时效校验 / 去掉归属校验 / 不传 msgId。
 *
 * 运行：node scripts/verify-c2c-passive-reply.js
 */
'use strict'

const fs = require('fs')
const path = require('path')
const Module = require('module')

const ROOT = path.resolve(__dirname, '..')
const R = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const C2C_SRC = R('server/src/actions/c2c.js')
const C2C_PAGE = R('desktop/src/pages/c2c/C2c.page.tsx')
const QQ_SRC = R('server/src/qqClient.js')

let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra).slice(0, 320) : '')) }
}

const USER = { uid: 'u_owner', botAppId: '1903406947' }
const MSG_ID = 'ROBOT1.0_abcdefghijklmnopqrstuvwxyz'
const TARGET = '15E9DEEC51752B45B6EFFC695F9F63FBF'
const OTHER = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'

// 内存假集合：支持 findOne / insertOne / find().sort().limit()
function makeColl(inRows) {
  const hist = JSON.parse(JSON.stringify(inRows || []))
  const inserted = []
  const match = (row, q) => Object.keys(q).every(k => {
    const v = q[k]
    if (v instanceof Date) return new Date(row[k]).getTime() === v.getTime()
    return row[k] === v
  })
  return {
    collection(name) {
      if (name !== 'c2c_history') return { findOne: async () => null, find: () => ({ toArray: async () => [] }) }
      return {
        findOne: async (q) => hist.find(r => match(r, q)) || null,
        insertOne: async (doc) => { inserted.push(doc); return { insertedId: doc._id } },
        find: (q) => ({
          sort: () => ({ limit: () => ({ toArray: async () => hist.filter(r => match(r, q)) }) }),
          toArray: async () => hist.filter(r => match(r, q))
        })
      }
    },
    _inserted: inserted
  }
}

// 用自定义 reg 真跑 c2c.js，桩 qqClient.sendC2cMessage 捕获 msgId
function loadC2c(src, capture) {
  const handlers = {}
  const reg = (name, fn) => { handlers[name] = fn }
  // 伪模块：拦截 require('../qqClient')
  const fakeQq = {
    sendC2cMessage: async (target, content, msgType, card, msgId) => {
      capture.calls.push({ target, content, msgType, msgId })
      const seq = msgId ? (capture.seqByMsg[msgId] = (capture.seqByMsg[msgId] || 0) + 1) : 0
      return { ok: true, configured: true, data: { messageId: 'M_' + capture.calls.length, refIdx: '', msgSeq: seq } }
    },
    recallC2cMessage: async () => ({ ok: true, configured: true })
  }
  const ModuleCtor = Module
  const m = new ModuleCtor(path.join(ROOT, 'server/src/actions/c2c.js'), null)
  m.filename = path.join(ROOT, 'server/src/actions/c2c.js')
  m.paths = ModuleCtor._nodeModulePaths(path.dirname(m.filename))
  const origLoad = ModuleCtor._load
  ModuleCtor._load = function (request, parent, isMain) {
    if (request === '../qqClient') return fakeQq
    return origLoad.call(this, request, parent, isMain)
  }
  try { m._compile(src, m.filename) } finally { ModuleCtor._load = origLoad }
  m.exports.regAll(reg)
  return handlers
}

function freshCapture() { return { calls: [], seqByMsg: {} } }

function inboundRow(over) {
  return Object.assign({
    id: 'h_in', ownerUserId: USER.uid, botAppId: USER.botAppId, direction: 'in', fromOpenid: TARGET, srcMsgId: MSG_ID,
    receiveTime: new Date(Date.now() - 5 * 60 * 1000).toISOString(), content: '你好', status: 'received'
  }, over || {})
}

console.log('\n[A] 源码契约：msg_id 真源 + 文档频控文案')
{
  ok('A1 c2c/send 接收 replyToMsgId', /replyToMsgId/.test(C2C_SRC))
  ok('A2 透传给 qq.sendC2cMessage 第 5 参', /passiveMsgId \|\| undefined/.test(C2C_SRC) && /sendC2cMessage\(targetOpenid[\s\S]{0,200}passiveMsgId/.test(C2C_SRC))
  ok('A3 60 分钟窗口常量存在', /PASSIVE_WINDOW_MS = 60 \* 60 \* 1000/.test(C2C_SRC))
  ok('A4 落库 passive + msgSeq 与真值同源', /passive, replyToMsgId: passiveMsgId/.test(C2C_SRC) && /r\.data\.msgSeq/.test(C2C_SRC))
  ok('A5 前端文案含认证/未认证 10QPS/5QPS', /10 QPS/.test(C2C_PAGE) && /5 QPS/.test(C2C_PAGE) && /30 QPM/.test(C2C_PAGE))
  ok('A6 前端文案含单关系 20 QPM / 每好友 1000 条', /20 QPM/.test(C2C_PAGE) && /1000 条/.test(C2C_PAGE))
  ok('A7 前端文案含召回 30 天 4 周期 + 撤回 2 分钟', /30 天/.test(C2C_PAGE) && /4 个周期/.test(C2C_PAGE) && /2 分钟/.test(C2C_PAGE))
  ok('A8 qqClient 回传 msgSeq 落库同源', /msgSeq: 0/.test(QQ_SRC) && /return \{ messageId: r2\.message_id[\s\S]{0,200}msgSeq \}/.test(QQ_SRC))
}

console.log('\n[B] 真跑 c2c/send：被动回复窗口与归属')
;(async () => {
  // B1 窗口内 + 同用户 ⇒ 被动回复透传 msg_id
  {
    const cap = freshCapture()
    const click = loadC2c(C2C_SRC, cap)
    const coll = makeColl([inboundRow()])
    const r = await click['c2c/send']({ user: USER, payload: { targetOpenid: TARGET, content: 'hi', msgType: 'text', replyToMsgId: MSG_ID }, coll: coll.collection })
    ok('B1 窗口内被动回复成功', !!r.ok, r)
    ok('B2 msg_id 透传到 send 第 5 参', cap.calls.length === 1 && cap.calls[0].msgId === MSG_ID, cap.calls)
    ok('B3 返回 passive=true 且带 msgSeq', r.data && r.data.passive === true && r.data.msgSeq === 1, r.data)
    const rec = coll._inserted[0]
    ok('B4 落库 passive/replyTo/msgSeq 真值同源', rec && rec.passive === true && rec.replyToMsgId === MSG_ID && rec.msgSeq === 1, rec)
  }
  // B5 超时 ⇒ 降级主动消息
  {
    const cap = freshCapture()
    const click = loadC2c(C2C_SRC, cap)
    const coll = makeColl([inboundRow({ receiveTime: new Date(Date.now() - 61 * 60 * 1000).toISOString() })])
    const r = await click['c2c/send']({ user: USER, payload: { targetOpenid: TARGET, content: 'hi', msgType: 'text', replyToMsgId: MSG_ID }, coll: coll.collection })
    ok('B5 超时仍发送成功（降级主动）', !!r.ok, r)
    ok('B6 超时不带 msg_id（主动消息）', cap.calls[0].msgId === undefined || cap.calls[0].msgId === '', cap.calls[0])
    ok('B7 返回 passive=false + 提示', r.data.passive === false && /超时|无效/.test(r.data.note), r.data)
  }
  // B8 跨用户 msg_id ⇒ 拒用（fail-closed）
  {
    const cap = freshCapture()
    const click = loadC2c(C2C_SRC, cap)
    const coll = makeColl([inboundRow({ fromOpenid: OTHER })])  // msg_id 属于别人
    const r = await click['c2c/send']({ user: USER, payload: { targetOpenid: TARGET, content: 'hi', msgType: 'text', replyToMsgId: MSG_ID }, coll: coll.collection })
    ok('B8 跨用户 msg_id 不用于被动回复', cap.calls[0].msgId === undefined || cap.calls[0].msgId === '', cap.calls[0])
    ok('B9 跨用户返回 passive=false', r.data.passive === false, r.data)
  }
  // B10 无 replyToMsgId ⇒ 纯主动消息
  {
    const cap = freshCapture()
    const click = loadC2c(C2C_SRC, cap)
    const coll = makeColl([inboundRow()])
    const r = await click['c2c/send']({ user: USER, payload: { targetOpenid: TARGET, content: 'hi', msgType: 'text' }, coll: coll.collection })
    ok('B10 主动消息不带 msg_id / passive=false', (cap.calls[0].msgId === undefined || cap.calls[0].msgId === '') && r.data.passive === false, { call: cap.calls[0], d: r.data })
  }

  console.log('\n[C] 变异翻红：破坏时效/归属/透传必须失败')
  {
    // C1 去掉时效校验（age 判断恒真）
    const broken1 = C2C_SRC.replace('ageMs >= 0 && ageMs <= PASSIVE_WINDOW_MS', 'true')
    const cap = freshCapture()
    const click = loadC2c(broken1, cap)
    const coll = makeColl([inboundRow({ receiveTime: new Date(Date.now() - 61 * 60 * 1000).toISOString() })])
    await click['c2c/send']({ user: USER, payload: { targetOpenid: TARGET, content: 'hi', msgType: 'text', replyToMsgId: MSG_ID }, coll: coll.collection })
    ok('C1 去掉时效校验 → 超时仍带 msg_id（翻红）', cap.calls[0].msgId === MSG_ID, cap.calls[0])
  }
  {
    // C2 去掉同用户校验
    const broken2 = C2C_SRC.replace('const sameTarget = src && String(src.fromOpenid || \'\') === targetOpenid', 'const sameTarget = true')
    const cap = freshCapture()
    const click = loadC2c(broken2, cap)
    const coll = makeColl([inboundRow({ fromOpenid: OTHER })])
    await click['c2c/send']({ user: USER, payload: { targetOpenid: TARGET, content: 'hi', msgType: 'text', replyToMsgId: MSG_ID }, coll: coll.collection })
    ok('C2 去掉归属校验 → 跨用户带 msg_id（翻红）', cap.calls[0].msgId === MSG_ID, cap.calls[0])
  }
  {
    // C3 不传 msgId（第 3 参抹掉；旧锚点是 sendC2cMessage 第5参，新链路统一收口到 dispatchSend）
    const broken3 = C2C_SRC.replace(
      "const r = await dispatchSend(targetOpenid, payload, passiveMsgId || undefined)",
      "const r = await dispatchSend(targetOpenid, payload, undefined)")
    const cap = freshCapture()
    const click = loadC2c(broken3, cap)
    const coll = makeColl([inboundRow()])
    const r = await click['c2c/send']({ user: USER, payload: { targetOpenid: TARGET, content: 'hi', msgType: 'text', replyToMsgId: MSG_ID }, coll: coll.collection })
    ok('C3 不传 msgId → 窗口内实际下发丢 msg_id（翻红）', cap.calls[0].msgId === undefined, cap.calls[0])
  }

  console.log('\n结果: 通过 ' + pass + ' / ' + (pass + fail) + '，失败 ' + fail)
  process.exit(fail ? 1 : 0)
})()
