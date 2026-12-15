'use strict'
// 频道私信 AI 自动回复链路守卫（2026-12-11）
// 根因回归：真库已勾选 DIRECT_MESSAGE，但构造网关时不传 allowPrivileged ⇒ bit12 被剔除，
// 私信事件不下发；HTTP 回调链路也没登记 DIRECT_MESSAGE_CREATE ⇒ 两条入口都接不到。
// 本脚本全程桩掉发送口，vm/require 真跑四场景，绝不发真消息。
const path = require('path')
const fs = require('fs')
const ROOT = path.join(__dirname, '..')
let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('✓ ' + name) }
  else { fail++; console.log('❌ ' + name + (extra === undefined ? '' : ' | ' + JSON.stringify(extra).slice(0, 320))) }
}
const SRC = {
  gateway: fs.readFileSync(path.join(ROOT, 'server/src/qqGateway.js'), 'utf8'),
  webhook: fs.readFileSync(path.join(ROOT, 'server/src/webhook.js'), 'utf8'),
  bridge: fs.readFileSync(path.join(ROOT, 'server/src/eventBridge.js'), 'utf8')
}
const ALLOW_RE = /allowPrivileged:\s*!!\(intents\s*&\s*PRIVILEGED_BITS\)/g
function countAllow(s) { return (s.match(ALLOW_RE) || []).length }

function fakeDb() {
  const store = {}
  return {
    collection(n) {
      store[n] = store[n] || []
      const arr = store[n]
      const cur = () => ({ sort() { return this }, limit() { return this }, toArray: async () => arr.slice() })
      return {
        findOne: async () => arr[0] || null, find: cur,
        insertOne: async (d) => { arr.push(d); return { insertedId: d._id } },
        updateOne: async () => ({ modifiedCount: 0 }),
        deleteOne: async () => ({ deletedCount: 0 }),
        countDocuments: async () => arr.length
      }
    }
  }
}

async function main() {
  console.log('=== A. 静态：特权位开关与事件登记 ===')
  ok('A1 startAll / restart 两处都按真库订阅保留特权位',
    countAllow(SRC.gateway) === 2, { count: countAllow(SRC.gateway) })
  const m1 = SRC.gateway.replace('allowPrivileged: !!(intents & PRIVILEGED_BITS)', 'allowPrivileged: false')
  ok('A2 变异：摘掉一处特权位开关 → 计数下降（翻红证据）', countAllow(m1) === 1)
  ok('A3 webhook EVENT_KINDS 登记 DIRECT_MESSAGE_CREATE=dm',
    /DIRECT_MESSAGE_CREATE:\s*'dm'/.test(SRC.webhook))
  ok('A4 eventBridge MESSAGE_EVENTS 登记频道私信',
    /const MESSAGE_EVENTS\s*=\s*\[[^\]]*'DIRECT_MESSAGE_CREATE'/.test(SRC.bridge))
  const m2 = SRC.bridge.replace("'C2C_MESSAGE_CREATE', 'GROUP_AT_MESSAGE_CREATE', 'GROUP_MESSAGE_CREATE', 'DIRECT_MESSAGE_CREATE'",
    "'C2C_MESSAGE_CREATE', 'GROUP_AT_MESSAGE_CREATE', 'GROUP_MESSAGE_CREATE'")
  ok('A5 变异：删掉私信事件登记 → A4 翻红',
    !/const MESSAGE_EVENTS\s*=\s*\[[^\]]*'DIRECT_MESSAGE_CREATE'/.test(m2))

  console.log('=== B. 真跑：intents 位与构造行为 ===')
  const gw = require(path.join(ROOT, 'server/src/qqGateway'))
  const DM_BIT = 1 << 12
  const cfgDb = { collection: () => ({ findOne: async () => ({
    intents: { GUILDS: true, DIRECT_MESSAGE: true, C2C_MESSAGE_CREATE: true }
  }) }) }
  const bits = await gw.intentsFor(cfgDb, 'A1')
  ok('B1 真库勾选 DIRECT_MESSAGE → intentsFor 含 bit12', (bits & DM_BIT) === DM_BIT, bits)
  // PRIVILEGED_BITS 是模块内常量（未导出），守卫用等价位掩码复现 startAll 的判定。
  const g = new gw.BotGateway({ appId: '1903406947', secret: 'x', intents: bits, db: cfgDb,
    allowPrivileged: !!(bits & ((1 << 9) | (1 << 12))) })
  ok('B2 修复后构造保留 bit12（私信事件可下发）', (g.intents & DM_BIT) === DM_BIT, g.intents)
  const old = new gw.BotGateway({ appId: '1903406947', secret: 'x', intents: bits, db: cfgDb })
  ok('B3 旧行为（不声明已开通）仍剔除 bit12 —— 正是这次的根因', (old.intents & DM_BIT) === 0, old.intents)

  console.log('=== C. 真跑：四种会话 AI 触发与发送端点 ===')
  const calls = []
  const ai = require(path.join(ROOT, 'server/src/aiService'))
  ai.replyFor = async () => { calls.push(['AI']); return { text: 'AI_AUTO_REPLY' } }
  const qq = require(path.join(ROOT, 'server/src/qqClient'))
  qq.withBotCredential = async (c, fn) => fn()
  qq.sendC2cMessage = async (o, t, ty, kb, mid) => { calls.push(['C2C', o, mid]); return { ok: true } }
  qq.sendGroupMessage = async (gid, t, ty, mid) => { calls.push(['GROUP', gid, mid]); return { ok: true } }
  qq.sendRichMessage = async (x) => { calls.push(['RICH', x.target, x.msgId]); return { ok: true } }
  qq.sendChannelMessage = async (ch, body) => { calls.push(['CHAN', ch, body && body.msgId]); return { ok: true, message_id: 'm_chan' } }
  const chApi = require(path.join(ROOT, 'server/src/channelApi'))
  chApi.sendDmsMessage = async (gid, body) => { calls.push(['DM', gid, body && body.msgId]); return { ok: true, message_id: 'm_dm' } }

  const base = { content: '请帮我想一句随机诗句 8391',
    author: { id: 'U100', user_openid: 'U100', member_openid: 'U100' } }
  const cases = [
    ['单聊', 'C2C_MESSAGE_CREATE', { ...base, id: 'EVT_C2C_001' }, 'C2C'],
    ['群聊', 'GROUP_AT_MESSAGE_CREATE', { ...base, id: 'EVT_GROUP_001', group_openid: 'GROUP_1' }, 'GROUP'],
    ['子频道', 'AT_MESSAGE_CREATE', { ...base, id: 'EVT_CHAN_001', channel_id: 'CH_1', guild_id: 'GUILD_1' }, 'CHAN'],
    ['频道私信', 'DIRECT_MESSAGE_CREATE', { ...base, id: 'EVT_DM_001', channel_id: 'CH_DM', guild_id: 'DM_GUILD_1' }, 'DM']
  ]
  const cred = { appId: '1903406947', secret: 'x', environment: 'production', source: 'bot' }
  for (const [label, t, d, expect] of cases) {
    calls.length = 0
    const db = fakeDb()
    await gw.handleIncoming(db, cred, t, d, 'evt_' + expect)
    const kinds = calls.map(x => x[0])
    ok(label + '：触发 AI 回复', kinds.indexOf('AI') >= 0, kinds)
    ok(label + '：走正确发送端点 ' + expect, kinds.indexOf(expect) >= 0, kinds)
    const send = calls.find(x => x[0] === expect)
    ok(label + '：回复带被动 msg_id（不退化主动消息）', !!send && send[send.length - 1] === d.id, send)
    if (expect === 'DM') {
      ok('频道私信：使用 /dms/{guild_id}，不是 /channels/{id}', send && send[1] === d.guild_id, send)
      ok('频道私信：绝不误走子频道端点', kinds.indexOf('CHAN') < 0, kinds)
      const rows = await db.collection('channel_messages').find().toArray()
      const out = rows.filter(r => r.direction === 'out').slice(-1)[0] || {}
      ok('频道私信：出站落库 scene=dm / replySource=ai / 已送达',
        out.scene === 'dm' && out.replySource === 'ai' && out.delivered !== false, out)
    }
  }

  console.log('\n结果：' + pass + ' / ' + (pass + fail) + ' 通过')
  process.exit(fail ? 1 : 0)
}
main().catch(e => { console.error('ERR', e); process.exit(1) })
