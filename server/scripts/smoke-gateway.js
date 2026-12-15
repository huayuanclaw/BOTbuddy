// QQ 事件网关 + 自动回复 的协议级冒烟测试。
//
// 为什么用假 socket 而不是真连 QQ：
//   ① 真实连接需要有效 AppSecret（当前库里那份返回 100016），CI/本机都没法稳定复现；
//   ② 要验证的是「帧格式是否严格符合官方 opcode 规范」——用假 socket 才能逐帧断言
//      （真连时平台只会用一个 4004/4014 关掉连接，看不出到底哪一帧错了）。
//   假 socket 实现了 addEventListener/send/close，行为与浏览器 WebSocket 一致。
//
// 覆盖：op10→op2 鉴权帧、READY、心跳 op1/op11、事件去重、op7、op9、close 4014 降级、resume(op6)、
//      以及「收到『你好』→ 真的调用了发消息（带 msg_id，被动回复）」。
process.env.QQ_API_MOCK = '1'   // handleIncoming 里的发送走 MOCK，免得打真接口

const path = require('path')
const assert = require('assert')
const gwMod = require(path.join(__dirname, '..', 'src', 'qqGateway'))
const replyEngine = require(path.join(__dirname, '..', 'src', 'replyEngine'))

let pass = 0, fail = 0
function ok(cond, label, extra) {
  if (cond) { pass++; console.log('  ✅ ' + label) }
  else { fail++; console.log('  ❌ ' + label + (extra ? ('  → ' + JSON.stringify(extra).slice(0, 240)) : '')) }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

class FakeSocket {
  constructor() { this.frames = []; this.listeners = {}; this.closedCode = null }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn) }
  send(data) { this.frames.push(JSON.parse(data)) }
  close(code) { this.closedCode = code || 1000; this.emit('close', { code: this.closedCode }) }
  emit(type, ev) { (this.listeners[type] || []).forEach((fn) => fn(ev)) }
  push(obj) { this.emit('message', { data: JSON.stringify(obj) }) }
  last(op) { return [...this.frames].reverse().find((f) => f.op === op) }
}

function fakeDb() {
  const store = {
    c2c_messages: [], group_messages: [], c2c_history: [],
    // 归属表：单聊历史镜像要靠它把 appId 映射到 ownerUserId（页面按双键过滤）
    user_bots: [{ appId: '10000001', botAppId: '10000001', ownerUserId: 'u_smoke' }]
  }
  return {
    _store: store,
    collection(name) {
      const rows = () => (store[name] = store[name] || [])
      return {
        findOne: async (q) => {
          const list = rows()
          const keys = Object.keys(q || {})
          if (!keys.length) return list[0] || null
          return list.find((d) => keys.every((k) => {
            const want = q[k]
            if (want && typeof want === 'object' && want.$ne !== undefined) return d[k] !== want.$ne
            if (want && typeof want === 'object') return true
            return String(d[k]) === String(want)
          })) || null
        },
        find: () => ({ toArray: async () => rows() }),
        insertOne: async (doc) => { rows().push(doc); return { ok: true } },
        updateOne: async () => ({ ok: true })
      }
    }
  }
}

;(async function main() {
  console.log('\n=== 1. 建连与鉴权帧（官方 op=10 Hello → op=2 Identify）===')
  let socks = []
  const events = []
  const mk = (extra) => new gwMod.BotGateway(Object.assign({
    appId: '10000001', secret: 'S'.repeat(32), db: fakeDb(), intents: gwMod.DEFAULT_INTENTS,
    getToken: async () => 'TOKEN_ABC',
    getGatewayUrl: async () => ({ url: 'wss://api.bot.qq.com/websocket', shards: 1 }),
    socketFactory: (url) => { const s = new FakeSocket(); s.url = url; socks.push(s); return s },
    onEvent: (t, d) => events.push({ t, d })
  }, extra || {}))

  let g = mk()
  g.start()
  await wait(30)
  ok(socks.length === 1, '建立了一条 WS 连接')
  ok(/\/$/.test(socks[0].url), '网关地址已归一化（补尾斜杠）', socks[0].url)

  socks[0].push({ op: 10, d: { heartbeat_interval: 1000 } })
  await wait(20)
  const ident = socks[0].last(2)
  ok(!!ident, '收到 Hello 后发送 op=2 鉴权')
  ok(ident && ident.d && ident.d.token === 'QQBot TOKEN_ABC', 'token 格式为 "QQBot {AccessToken}"（官方要求）', ident && ident.d)
  ok(ident && Array.isArray(ident.d.shard) && ident.d.shard.length === 2, 'shard 为两元素数组（官方必填）', ident && ident.d.shard)
  ok(ident && (ident.d.intents & (1 << 25)) !== 0, 'intents 含 1<<25（群/单聊事件）', ident && ident.d.intents)

  console.log('\n=== 2. READY / 心跳 / ACK ===')
  socks[0].push({ op: 0, s: 1, t: 'READY', d: { session_id: 'sess-abcdef123456', user: { id: '1', bot: true } } })
  await wait(20)
  ok(g.status().state === 'online', 'READY 后状态为 online', g.status())
  ok(g.status().sessionId.indexOf('sess-abc') === 0, 'session_id 已记录（脱敏展示）', g.status().sessionId)

  await wait(1200)
  const hb = socks[0].last(1)
  ok(!!hb, '按 hello 下发的间隔发送了 op=1 心跳')
  ok(hb && hb.d === 1, '心跳 d 携带收到的最新 s（官方要求）', hb && hb.d)
  socks[0].push({ op: 11 })
  await wait(80)
  ok(g.status().state === 'online', '收到 op=11 ACK 后保持在线')

  console.log('\n=== 3. 事件分发与去重 ===')
  const evt = { op: 0, id: 'EVT-1', s: 2, t: 'C2C_MESSAGE_CREATE', d: { id: 'MSG-1', content: '你好', author: { user_openid: 'U1' } } }
  socks[0].push(evt)
  await wait(20)
  ok(events.length === 1 && events[0].t === 'C2C_MESSAGE_CREATE', '事件已分发给业务层', events)
  socks[0].push(evt)
  await wait(20)
  ok(events.length === 1, '同一事件 id 重推被去重（resume 会补发）')

  console.log('\n=== 4. op=7 重连 / op=9 会话失效 / 4014 降级 ===')
  socks[0].push({ op: 7 })
  await wait(20)
  ok(socks[0].closedCode !== null, 'op=7 时主动关闭连接以触发重连')

  const before = g.intents
  socks[0].push({ op: 9, d: false })
  await wait(20)
  ok(g.sessionId === '', 'op=9 后清空 session（重新 Identify 而不是 Resume）', g.sessionId)

  // 4014 = disallowed intents：不能死循环重试同一个集合，必须降级
  const fake2 = socks[socks.length - 1]
  g.intents = gwMod.DEFAULT_INTENTS
  fake2.close(4014)
  await wait(20)
  ok(g.intents === (gwMod.DEFAULT_INTENTS & gwMod.SAFE_INTENTS), '关闭码 4014 ⇒ intents 自动降到基础集合', g.intents)
  ok(/4014/.test(g.status().lastError), 'lastError 如实写明 4014 原因', g.status().lastError)

  console.log('\n=== 5. 断线续连：有 session 时发 op=6 Resume ===')
  const g2 = mk()
  g2.sessionId = 'sess-resume-1'
  g2.lastSeq = 42
  socks = []
  g2.start()
  await wait(30)
  socks[0].push({ op: 10, d: { heartbeat_interval: 1000 } })
  await wait(20)
  const rs = socks[0].last(6)
  ok(!!rs, '未重新 Identify，而是发 op=6 Resume')
  ok(rs && rs.d.session_id === 'sess-resume-1' && rs.d.seq === 42, 'Resume 带 session_id + seq', rs && rs.d)
  ok(rs && rs.d.token === 'QQBot TOKEN_ABC', 'Resume 的 token 格式同 Identify')
  g2.stop(); g.stop()

  console.log('\n=== 6. 自动回复：收到「你好」→ 真的带 msg_id 回一条 ===')
  ok((await replyEngine.build(fakeDb(), { appId: '10000001', text: '你好' })).indexOf('花园小助手') >= 0, '内置问候有回复')
  ok((await replyEngine.build(fakeDb(), { appId: '10000001', text: '帮助' })).indexOf('能做') >= 0, '内置帮助有回复')
  ok((await replyEngine.build(fakeDb(), { appId: '10000001', text: '  <@!123> 你好  ' })).indexOf('花园') >= 0, '群聊 @ 标签会被剔除后再匹配')
  ok((await replyEngine.build(fakeDb(), { appId: '10000001', text: '随便说点什么' })) !== null, '未命中命令时给菜单而不是已读不回')

  const db = fakeDb()
  await gwMod.handleIncoming(db, { appId: '10000001', secret: 'S'.repeat(32), source: 'bot' },
    'C2C_MESSAGE_CREATE',
    { id: 'MSG-9', content: '你好', author: { user_openid: 'U9' } })
  const recs = db._store.c2c_messages
  ok(recs.length === 2, '收到 + 回复各落一条记录', recs.length)
  ok(recs[0].direction === 'in' && recs[0].content === '你好', '入站记录内容正确')
  ok(recs[1].direction === 'out' && recs[1].replyTo === 'MSG-9', '出站记录带 replyTo=事件 msg_id（被动回复）')
  ok(recs[1].ok === true, 'MOCK 模式下发送被判定为成功（不会假装真实发送）', recs[1].ok)

  // 单聊页读的是 c2c_history（{ownerUserId,botAppId} 双键），网关只写 c2c_messages 的话
  // 页面三块全空 —— 这条断言就是防它再退回去。
  const hist = db._store.c2c_history
  ok(hist && hist.length === 2, '同一批消息也镜像进 c2c_history（单聊页数据源）', hist && hist.length)
  const hin = (hist || [])[0] || {}
  const hout = (hist || [])[1] || {}
  ok(hin.ownerUserId === 'u_smoke' && hin.botAppId === '10000001', '镜像记录带 ownerUserId + botAppId（双键隔离）', hin)
  ok(hin.direction === 'in' && hin.fromOpenid === 'U9' && hin.status === 'received', '入站镜像用 fromOpenid + status=received', hin)
  ok(hout.direction === 'out' && hout.targetOpenid === 'U9' && hout.status === 'sent', '出站镜像用 targetOpenid + status=sent', hout)
  ok(!!hin.receiveTime && !!hout.sendTime, '镜像记录带收发时间（列表按它倒序）')

  // 幂等：同一条平台消息重放（断线补发）不能重复写历史
  await gwMod.handleIncoming(db, { appId: '10000001', secret: 'S'.repeat(32), source: 'bot' },
    'C2C_MESSAGE_CREATE',
    { id: 'MSG-9', content: '你好', author: { user_openid: 'U9' } })
  ok(db._store.c2c_history.length === 2, '同一 msgId 重放不重复写 c2c_history（按 srcMsgId 去重）', db._store.c2c_history.length)

  // 机器人自己发的消息绝不能回，否则死循环
  const db2 = fakeDb()
  await gwMod.handleIncoming(db2, { appId: '10000001', secret: 'S'.repeat(32) },
    'GROUP_AT_MESSAGE_CREATE',
    { id: 'MSG-10', content: '你好', group_openid: 'G1', author: { member_openid: 'M1', bot: true } })
  ok(db2._store.group_messages.length === 0, 'author.bot=true 时不回复（防自问自答死循环）')

  console.log('\n' + '='.repeat(52))
  console.log('网关 + 回复冒烟：' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) process.exit(1)
  console.log('✅ 全部通过')
  process.exit(0)
})().catch((e) => { console.error('测试异常:', e); process.exit(1) })
