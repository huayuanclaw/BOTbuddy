/**
 * 守卫：qq_api 真实出站 payload（2026-11-02）
 * ─────────────────────────────────────────────────────────────────────────────
 * 为什么不能只做源码正则：
 *   一个字段名写错（`payload.card` → `payload.cards`、`is_wakeup` → `iswakeup`）
 *   在源码断言里可能照样「命中」，但要等线上真发一次才发现 22006 / 340069。
 *   所以这里把 `https.request` 打桩，**真调用** sendGroupMessage / sendC2CMessage，
 *   把最终序列化出去的 JSON 抓下来逐字段比对。
 *
 * 关键点（全部来自官方两份 POST 文档）：
 *   · 单聊 msg_type 支持 0/2/6/7/8；群聊 0/2/7/8（没有 6）
 *   · 传了 markdown / card 后 content **必须为空**
 *   · is_wakeup 与 msg_id / event_id **互斥**（只能主动消息声明）
 *   · 被动回复靠 msg_id + msg_seq；msg_seq 相同会被 40054005 去重
 *   · message_reference.message_id 用于引用回复
 *
 * 同时也覆盖「两份实现」：模块级函数 + createClient 工厂各验一遍
 * （历史上就是漏改一份 → `is not a function`）。
 *
 * 运行：node scripts/verify-qq-msg-payload.js   （退出码 0 = 全通过）
 */
const path = require('path')
const https = require('https')
const { EventEmitter } = require('events')

const ROOT = path.resolve(__dirname, '..')
const F_QQAPI = path.join(ROOT, 'cloudfunctions', 'qq-bot-api', 'qq_api.js')

let pass = 0, fail = 0
function check(label, cond, detail) {
  if (cond) { pass++; console.log('  ✅ ' + label) }
  else { fail++; console.log('  ❌ ' + label + (detail ? '  → ' + detail : '')) }
}
function section(t) { console.log('\n' + t) }

// ── 打桩 https.request ──
// 真实响应也要模拟：getToken 走同一个 _http，不打桩连 token 都拿不到。
const captured = []
const realRequest = https.request
https.request = function (opt, cb) {
  const rec = { method: opt.method, path: opt.path, body: null }
  captured.push(rec)
  const req = new EventEmitter()
  req.write = function (d) { rec.body = d }
  req.destroy = function () {}
  req.end = function () {
    const isToken = String(opt.path || '').indexOf('getAppAccessToken') >= 0
    const payload = isToken
      ? { access_token: 'FAKE_TOKEN_FOR_TEST', expires_in: 7200 }
      : { id: 'ROBOT1.0_FAKE', timestamp: '2026-11-02T10:00:00+08:00', ext_info: { ref_idx: 'REFIDX_fake==' } }
    const res = new EventEmitter()
    res.statusCode = 200
    process.nextTick(function () {
      cb(res)
      res.emit('data', JSON.stringify(payload))
      res.emit('end')
    })
  }
  return req
}

process.env.QQ_APP_ID = '10000001'
process.env.QQ_APP_SECRET = 'secret_for_test'
process.env.QQ_API_BASE = 'https://api.sgroup.qq.com'
process.env.QQ_TOKEN_URL = 'https://bots.qq.com/app/getAppAccessToken'

const qq = require(F_QQAPI)

function lastMessageBody() {
  for (let i = captured.length - 1; i >= 0; i--) {
    const p = String(captured[i].path || '')
    if (/^\/v2\/(groups|users)\/[^/]+\/messages$/.test(p)) {
      return captured[i].body ? JSON.parse(captured[i].body) : {}
    }
  }
  return null
}

const CARD = { type: 'tuwen', content: { title: 'T', description: 'D', url: 'https://a.com/x', pic_url: 'https://a.com/p.jpg' } }

async function run() {
  // ════════════════ 模块级实现 ════════════════
  section('A 模块级 sendGroupMessage / sendC2CMessage')

  await qq.sendGroupMessage('G1', { card: CARD })
  let b = lastMessageBody()
  check('A1 群聊传 card ⇒ msg_type=8 且 card 原样带出',
    b && b.msg_type === 8 && b.card && b.card.type === 'tuwen' &&
    b.card.content.title === 'T' && b.card.content.pic_url === 'https://a.com/p.jpg', JSON.stringify(b))

  check('A2 群聊卡片消息不得带 content（带了就是 22006 类型与内容不匹配）',
    b && b.content === undefined, JSON.stringify(b))

  await qq.sendGroupMessage('G1', { markdown: { content: '## hi' } })
  b = lastMessageBody()
  check('A3 群聊 markdown ⇒ msg_type=2 且 markdown 是对象',
    b && b.msg_type === 2 && b.markdown && b.markdown.content === '## hi', JSON.stringify(b))

  await qq.sendGroupMessage('G1', { content: 'plain' })
  b = lastMessageBody()
  check('A4 群聊纯文本 ⇒ msg_type=0 + content',
    b && b.msg_type === 0 && b.content === 'plain', JSON.stringify(b))

  await qq.sendGroupMessage('G1', { media: { file_info: 'FI' } })
  b = lastMessageBody()
  check('A5 群聊富媒体 ⇒ msg_type=7 + media.file_info',
    b && b.msg_type === 7 && b.media && b.media.file_info === 'FI', JSON.stringify(b))

  await qq.sendGroupMessage('G1', { content: 'reply', msgId: 'MID1', msgSeq: 9 })
  b = lastMessageBody()
  check('A6 被动回复带 msg_id + 显式 msg_seq（相同 msg_seq 会被 40054005 去重）',
    b && b.msg_id === 'MID1' && b.msg_seq === 9 && b.client_msg_id === undefined, JSON.stringify(b))

  await qq.sendGroupMessage('G1', { content: 'auto seq', msgId: 'MID2' })
  b = lastMessageBody()
  check('A7 未指定 msg_seq 时自动生成 1~65535 的整数',
    b && typeof b.msg_seq === 'number' && b.msg_seq >= 1 && b.msg_seq <= 65535, JSON.stringify(b))

  await qq.sendGroupMessage('G1', { content: 'ref', messageReference: { message_id: 'REFIDX_a==' } })
  b = lastMessageBody()
  check('A8 群聊引用回复 ⇒ message_reference.message_id 透传',
    b && b.message_reference && b.message_reference.message_id === 'REFIDX_a==', JSON.stringify(b))

  await qq.sendC2CMessage('U1', { card: CARD })
  b = lastMessageBody()
  check('A9 单聊传 card ⇒ msg_type=8 + card，且 content 必须是空串',
    b && b.msg_type === 8 && b.card && b.card.type === 'tuwen' && b.content === '', JSON.stringify(b))

  await qq.sendC2CMessage('U1', { markdown: { content: 'md' } })
  b = lastMessageBody()
  check('A10 单聊 markdown ⇒ msg_type=2 且 content 置空（官方：传了 markdown 后此字须为空）',
    b && b.msg_type === 2 && b.content === '' && b.markdown.content === 'md', JSON.stringify(b))

  await qq.sendC2CMessage('U1', { content: 'wake', isWakeup: true })
  b = lastMessageBody()
  check('A11 单聊主动消息 + isWakeup ⇒ is_wakeup=true 且无 msg_id',
    b && b.is_wakeup === true && b.msg_id === undefined && b.client_msg_id, JSON.stringify(b))

  await qq.sendC2CMessage('U1', { content: 'wake in passive', msgId: 'MID3', isWakeup: true })
  b = lastMessageBody()
  check('A12 被动回复里 is_wakeup 必须被丢弃（官方：与 msg_id 互斥）',
    b && b.is_wakeup === undefined && b.msg_id === 'MID3', JSON.stringify(b))

  await qq.sendC2CMessage('U1', { inputNotify: { input_type: 1, input_second: 60 }, msgId: 'MID4' })
  b = lastMessageBody()
  check('A13 单聊输入中状态 ⇒ msg_type=6 + input_notify（群聊没有 6）',
    b && b.msg_type === 6 && b.input_notify && b.input_notify.input_type === 1, JSON.stringify(b))

  await qq.sendC2CMessage('U1', { media: { file_info: 'FI2' } })
  b = lastMessageBody()
  check('A14 单聊富媒体 ⇒ msg_type=7 + media',
    b && b.msg_type === 7 && b.media.file_info === 'FI2', JSON.stringify(b))

  await qq.sendC2CMessage('U1', { content: 'ref', messageReference: { message_id: 'REFIDX_b==' } })
  b = lastMessageBody()
  check('A15 单聊引用回复 ⇒ message_reference 透传',
    b && b.message_reference && b.message_reference.message_id === 'REFIDX_b==', JSON.stringify(b))

  check('A16 message_reference 为空对象时不塞空壳（避免平台参数错误）',
    await (async () => {
      await qq.sendGroupMessage('G1', { content: 'x', messageReference: {} })
      const bb = lastMessageBody()
      return bb && bb.message_reference === undefined
    })(), '空对象被发出去了')

  // ════════════════ createClient 工厂实现 ════════════════
  section('B createClient 工厂（第二份实现，历史上最容易漏）')
  const c = qq.createClient('10000002', 'secret2')

  await c.sendGroupMessage('G2', { card: CARD })
  b = lastMessageBody()
  check('B1 工厂版群聊 card ⇒ msg_type=8 + card',
    b && b.msg_type === 8 && b.card && b.card.content.title === 'T', JSON.stringify(b))

  await c.sendC2CMessage('U2', { card: CARD })
  b = lastMessageBody()
  check('B2 工厂版单聊 card ⇒ msg_type=8 + content 置空',
    b && b.msg_type === 8 && b.content === '', JSON.stringify(b))

  await c.sendC2CMessage('U2', { content: 'w', isWakeup: true })
  b = lastMessageBody()
  check('B3 工厂版单聊 isWakeup ⇒ is_wakeup=true 且无 msg_id',
    b && b.is_wakeup === true && b.msg_id === undefined, JSON.stringify(b))

  await c.sendC2CMessage('U2', { content: 'p', msgId: 'MID5', isWakeup: true })
  b = lastMessageBody()
  check('B4 工厂版被动回复丢弃 is_wakeup',
    b && b.is_wakeup === undefined && b.msg_id === 'MID5', JSON.stringify(b))

  await c.sendGroupMessage('G2', { markdown: { content: 'm' } })
  b = lastMessageBody()
  check('B5 工厂版群聊 markdown ⇒ msg_type=2',
    b && b.msg_type === 2 && b.markdown.content === 'm', JSON.stringify(b))

  // ════════════════ 路径与鉴权 ════════════════
  section('C 请求路径与鉴权头')
  const lastUrlRec = captured.filter(r => /^\/v2\/users\/U2\/messages$/.test(String(r.path || ''))).pop()
  check('C1 单聊路径为 /v2/users/{openid}/messages',
    !!lastUrlRec, '未捕获到单聊请求')
  const authOk = captured.some(r => r.path && r.path.indexOf('getAppAccessToken') >= 0)
  check('C2 token 走独立换取接口（/app/getAppAccessToken）', authOk)

  https.request = realRequest
}

run().then(() => {
  console.log('\n────────────────────────────────────────────')
  console.log((fail === 0 ? '✅ 全部通过' : '❌ 失败 ' + fail + ' 项') + '：' + pass + ' 通过 / ' + (pass + fail) + ' 总计')
  process.exit(fail === 0 ? 0 : 1)
}).catch(e => {
  console.error('守卫自身异常：', e && e.stack || e)
  process.exit(2)
})
