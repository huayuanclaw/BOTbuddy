#!/usr/bin/env node
// Webhook 验签冒烟：直接调 server/src/webhook.js，不经 HTTP，覆盖所有分支。
//
// 为什么不用「起服务打 HTTP」的方式测：验签失败有 4 种原因（缺头/格式错/签名不对/时钟漂移），
// 每条都要能单独构造。走 HTTP 就得反复起停服务，而且 rawBody 会被 express 再包一层，
// 测不到「原始字节」这个最关键的点。
//
// 用法：node desktop/scripts/smoke-webhook.js
'use strict'
const path = require('path')
const crypto = require('crypto')

const ROOT = path.resolve(__dirname, '../..')
const S = path.join(ROOT, 'server/src')

let pass = 0
const fails = []
function ok(cond, label) {
  if (cond) { pass++; console.log('  ✅ ' + label) }
  else { fails.push(label); console.log('  ❌ ' + label) }
}
const j = (x) => String(JSON.stringify(x))

// ── 假 db：只需要 webhook_events 的 findOne / insertOne ──
function makeDb() {
  const store = Object.create(null)
  return {
    _store: store,
    _events: () => Object.values(store.webhook_events || {}),
    collection(name) {
      if (!store[name]) store[name] = Object.create(null)
      const c = store[name]
      return {
        // 🚨 必须真的按键查：内存库里 insertOne 是直接覆盖，webhook 靠「先查再插」去重
        findOne: async (q) => (q && q._id !== undefined ? (c[q._id] || null) : null),
        insertOne: async (row) => { c[row._id] = row; return { acknowledged: true } }
      }
    }
  }
}

const SECRET = 'test-secret-for-webhook'
process.env.QQ_BOT_SECRET = SECRET

const qqSign = require(path.join(S, 'qqSign'))
const { handleWebhook, registerHandler, EVENT_KINDS } = require(path.join(S, 'webhook'))

const nowTs = () => String(Math.floor(Date.now() / 1000))

// 构造一个「平台会发来的」请求：真实字节 + 正确签名
// 🚨 签名显式传 SECRET，不从 process.env 读：
//    第 3 节要临时删掉 QQ_BOT_SECRET 测「凭据缺失」，那时构造请求仍需要能签名。
function makeReq(bodyObj, opts) {
  const o = opts || {}
  const raw = Buffer.from(JSON.stringify(bodyObj), 'utf8')
  const ts = o.ts || nowTs()
  const sig = o.sig !== undefined ? o.sig : qqSign.sign(ts + raw.toString('utf8'), SECRET)
  const headers = {}
  if (!o.noSig) headers['x-signature-ed25519'] = sig
  if (!o.noTs) headers['x-signature-timestamp'] = ts
  return { headers, rawBody: o.rawBody || raw, body: bodyObj }
}

;(async function main() {
  console.log('\n=== 1. 密钥派生（官方算法：secret 字符串翻倍取前 32 字节，非 sha256）===')
  ok(qqSign.configured() === true, '配置了 QQ_BOT_SECRET 时 configured() 为 true')
  const seed = qqSign.seedFrom(SECRET)
  ok(seed.length === 32, '派生 seed 恰好 32 字节（实际 ' + seed.length + '）')
  const short = qqSign.seedFrom('ab')
  ok(short.length === 32, '短 secret 也会翻倍补到 32 字节')
  ok(!short.equals(seed), '不同 secret 派生不同 seed')
  ok(qqSign.seedFrom(SECRET).equals(seed), '同一 secret 派生结果稳定')
  // 官方 DEMO（event-emit.html）：secret=DG5g3B4j9X2KOErG 的 seed = 原串翻倍截 32
  ok(qqSign.seedFrom('DG5g3B4j9X2KOErG').toString('latin1') === 'DG5g3B4j9X2KOErGDG5g3B4j9X2KOErG',
    'seed 与官方 DEMO 一致（DG5g…DG5g… 截 32 字节）')
  // 官方 DEMO（sign.html）：secret=naOC0ocQE3shWLAfffVLB1rhYPG7 派生的公钥必须逐字节吻合，
  // 否则和平台侧根本不是一对密钥（历史上用 sha256 派生时冒烟全绿但真实回调必然失败）
  const demoPub = new Uint8Array(qqSign.publicKeyFrom('naOC0ocQE3shWLAfffVLB1rhYPG7')
    .export({ type: 'spki', format: 'der' }).subarray(-32))
  const expectPub = [215,195,98,254,120,174,248,31,242,50,135,180,147,98,139,93,176,42,60,79,227,11,33,94,77,25,96,155,93,118,103,58]
  ok(JSON.stringify([...demoPub]) === JSON.stringify(expectPub), '公钥与官方 DEMO 逐字节吻合')
  // 官方 DEMO：op=13 应答签名必须与文档示例逐字符相同
  ok(qqSign.sign('1725442341' + 'Arq0D5A61EgUu4OxUvOp', 'DG5g3B4j9X2KOErG') ===
    '87befc99c42c651b3aac0278e71ada338433ae26fcb24307bdc5ad38c1adc2d01bcfcadc0842edac85e85205028a1132afe09280305f13aa6909ffc2d652c706',
    'op=13 应答签名与官方示例逐字符吻合')

  console.log('\n=== 2. 签名 / 验签自证（检测器要有牙齿）===')
  const pub = qqSign.publicKeyFrom(SECRET)
  const msg = 'hello-qq'
  const sig2 = qqSign.sign(msg)
  ok(crypto.verify(null, Buffer.from(msg), pub, Buffer.from(sig2, 'hex')) === true, 'sign() 产出的签名能被公钥验证')
  ok(crypto.verify(null, Buffer.from(msg + 'x'), pub, Buffer.from(sig2, 'hex')) === false, '改一个字符后验签判否')

  const t = nowTs()
  const raw = Buffer.from('{"a":1}', 'utf8')
  const goodSig = qqSign.sign(t + raw.toString('utf8'))
  ok(qqSign.verify(t, raw, goodSig).ok === true, 'verify() 对合法签名判真')
  ok(qqSign.verify(t, Buffer.from('{"a":2}'), goodSig).ok === false, 'body 变了验签判否（证明用的是原始字节）')
  ok(qqSign.verify(t, raw, 'zzzz').ok === false, '签名非 hex 时判否而不是抛异常')
  ok(qqSign.verify(t, raw, '').ok === false, '缺签名判否')
  ok(/时间戳/.test(qqSign.skewOk('', 300).reason) || qqSign.skewOk('', 300).ok === false, '空时间戳判否')
  ok(qqSign.skewOk(String(Math.floor(Date.now() / 1000) - 1000), 300).ok === false, '1000 秒前的时间戳判为过期（防重放）')
  ok(qqSign.skewOk(nowTs(), 300).ok === true, '当前时间戳通过')

  console.log('\n=== 3. 凭据缺失：必须拒绝，不许跳过验签放行 ===')
  const savedSecret = process.env.QQ_BOT_SECRET
  delete process.env.QQ_BOT_SECRET
  {
    const db = makeDb()
    const r = await handleWebhook(db, makeReq({ op: 0, t: 'GROUP_AT_MESSAGE_CREATE', id: 'e1', d: {} }))
    ok(r.status === 503, '无 secret ⇒ 503（实际 ' + r.status + '）')
    ok(r.extra.reason === 'not-configured', '原因标注为 not-configured')
    ok(db._events().length === 0, '被拒绝的请求不落库')
  }
  process.env.QQ_BOT_SECRET = savedSecret

  console.log('\n=== 4. 验签失败分支 ===')
  {
    const db = makeDb()
    const r1 = await handleWebhook(db, makeReq({ op: 0, t: 'X', id: 'e2' }, { noSig: true }))
    ok(r1.status === 401 && r1.extra.reason === 'bad-signature', '缺签名头 ⇒ 401')

    const r2 = await handleWebhook(db, makeReq({ op: 0, t: 'X', id: 'e3' }, { noTs: true }))
    ok(r2.status === 401, '缺时间戳头 ⇒ 401')

    const r3 = await handleWebhook(db, makeReq({ op: 0, t: 'X', id: 'e4' }, { sig: 'a'.repeat(128) }))
    ok(r3.status === 401 && /签名不匹配/.test(r3.extra.detail || ''), '签名错误 ⇒ 401 且说明是不匹配')

    const r4 = await handleWebhook(db, makeReq({ op: 0, t: 'X', id: 'e5' }, { ts: String(Math.floor(Date.now() / 1000) - 999) }))
    ok(r4.status === 401 && r4.extra.reason === 'skew', '过期时间戳 ⇒ 401 且判为 skew')

    ok(db._events().length === 0, '所有验签失败的请求都没落库')
  }

  console.log('\n=== 5. op=13 回调地址验证 ===')
  {
    const db = makeDb()
    const d = { plain_token: 'Arq0zLq3Y1l4VvKz', event_ts: '1735000000' }
    const r = await handleWebhook(db, makeReq({ op: 13, d: d }))
    ok(r.status === 200, 'op=13 返回 200')
    ok(r.body.plain_token === d.plain_token, '回显 plain_token')
    ok(typeof r.body.signature === 'string' && r.body.signature.length === 128, 'signature 是 128 位 hex')
    // 平台会用同一个 secret 派生的公钥验这个应答
    const okSig = crypto.verify(null, Buffer.from(d.event_ts + d.plain_token), pub, Buffer.from(r.body.signature, 'hex'))
    ok(okSig === true, '应答签名可被公钥验证（签名内容 = event_ts + plain_token）')
    ok(Object.keys(r.body).length === 2, '应答体只有 plain_token / signature 两个字段（多字段会被平台判失败）')
    ok(db._events().length === 0, 'op=13 不入库（它不是业务事件）')
  }

  console.log('\n=== 6. 事件落库 / 去重 / 分发 ===')
  {
    const db = makeDb()
    const ev = { op: 0, t: 'GROUP_AT_MESSAGE_CREATE', id: 'EV-1', s: 7, d: { content: 'hello', group_openid: 'g1' } }
    const r1 = await handleWebhook(db, makeReq(ev))
    ok(r1.status === 200 && r1.extra.reason === 'event-stored', '合法事件 ⇒ 200 且入库')
    ok(r1.body.op === 12, '事件应答体为 {op:12}（官方 HTTP Callback ACK）')
    ok(r1.extra.kind === 'group_at', '事件已归类为 group_at')
    const rows = db._events()
    ok(rows.length === 1 && rows[0]._id === 'EV-1', '落库 _id 用平台事件 id')
    ok(rows[0].handled === false, '无处理器时 handled=false（没接就是没接）')
    ok(/未接入/.test(rows[0].handleNote || ''), 'handleNote 明确写了业务分发未接入')

    const r2 = await handleWebhook(db, makeReq(ev))
    ok(r2.status === 200 && r2.extra.reason === 'dedup', '同一事件重推 ⇒ dedup（不重复处理）')
    ok(r2.body.op === 12, '重推也应答 {op:12}')
    ok(db._events().length === 1, '去重后库里仍只有 1 条')

    // 注册处理器后应标记 handled:true
    registerHandler('GROUP_AT_MESSAGE_CREATE', async (row) => { row.__touched = true })
    const ev2 = { op: 0, t: 'GROUP_AT_MESSAGE_CREATE', id: 'EV-2', d: {} }
    const r3 = await handleWebhook(db, makeReq(ev2))
    ok(r3.extra.handled === true, '注册处理器后 handled=true')

    // 处理器抛异常不能把请求打成 500（平台会重推，进而雪崩）
    registerHandler('C2C_MESSAGE_CREATE', async () => { throw new Error('boom') })
    const ev3 = { op: 0, t: 'C2C_MESSAGE_CREATE', id: 'EV-3', d: {} }
    const r4 = await handleWebhook(db, makeReq(ev3))
    ok(r4.status === 200, '处理器抛异常仍回 200（避免平台无限重推）')
    const bad = db._events().find(x => x._id === 'EV-3')
    ok(bad && /处理器异常/.test(bad.handleNote || ''), '异常被记进 handleNote，没有吞掉')

    const unknown = { op: 0, t: 'SOMETHING_NEW', id: 'EV-4', d: {} }
    const r5 = await handleWebhook(db, makeReq(unknown))
    ok(r5.extra.kind === 'unknown', '未知事件类型归为 unknown 而不是丢弃')
    ok(Object.keys(EVENT_KINDS).length >= 8, 'EVENT_KINDS 覆盖常见 QQ 事件类型（' + Object.keys(EVENT_KINDS).length + ' 种）')
  }

  console.log('\n=== 7. 原始字节 vs 重新序列化（最容易踩的坑）===')
  {
    const db = makeDb()
    // 平台发来的原始字节带空格，键顺序固定；如果我们用 JSON.stringify(req.body) 再签，
    // 字节就变了 ⇒ 校验必失败。这里显式构造「带空格的原始体」，证明只认原始字节。
    const rawWithSpaces = Buffer.from('{ "op": 0, "t": "GROUP_AT_MESSAGE_CREATE", "id": "EV-SPACE", "d": {"a": 1} }', 'utf8')
    const parsed = JSON.parse(rawWithSpaces.toString('utf8'))
    const ts = nowTs()
    const sig = qqSign.sign(ts + rawWithSpaces.toString('utf8'))
    const r = await handleWebhook(db, {
      headers: { 'x-signature-ed25519': sig, 'x-signature-timestamp': ts },
      rawBody: rawWithSpaces,
      body: parsed
    })
    ok(r.status === 200, '带空格的原始体 + 按原始体签名 ⇒ 通过')

    // 反过来：用 JSON.stringify(body) 的字节签名，但 rawBody 是带空格的 ⇒ 必须判否
    const wrongSig = qqSign.sign(ts + JSON.stringify(parsed))
    const r2 = await handleWebhook(db, {
      headers: { 'x-signature-ed25519': wrongSig, 'x-signature-timestamp': ts },
      rawBody: rawWithSpaces,
      body: parsed
    })
    ok(r2.status === 401, '用「重新序列化」的字节签名 ⇒ 401（证明验签只认原始字节）')
  }

  console.log('\n' + '='.repeat(52))
  console.log('Webhook 冒烟：' + pass + ' 通过 / ' + fails.length + ' 失败')
  if (fails.length) { console.log('\n失败项：'); fails.forEach(f => console.log('  - ' + f)); process.exit(1) }
  console.log('✅ 全部通过')
})().catch(e => { console.error('脚本异常:', e); process.exit(1) })
