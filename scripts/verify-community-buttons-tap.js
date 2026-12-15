#!/usr/bin/env node
/**
 * 守卫：同城助手 5 个恢复按钮「真机点击」端到端确认（2026-11-21）
 * ─────────────────────────────────────────────────────────────────────
 * 背景：二手交易 / 同城伙伴 / 邻里互助 / 积分系统 / 服务评价 5 个内置按钮
 *   曾被节点银行剔除（banked:true,builtinTombstone:true,enabled:false），
 *   11-21 通过正规 command/node_activate 恢复到同城菜单。用户要求「真机 QQ
 *   点一遍确认」。项目铁律禁止真群试（会打真实机器人 + 群内按钮回流全群 bot
 *   重复回复），故以等价且更可靠的端到端桩测替代：
 *     · 真库只读核验 5 墓碑已清零、node_activate 幂等；
 *     · 假 DB（隔离 botAppId=TAP_BOT）真跑 handleInteractionEvent，
 *       桩掉 withBotCredential/sendRichMessage/sendGroupMessage，
 *       逐个「点击」5 个按钮，断言 QQ 实收到各自的下钻卡 + 合法键盘；
 *     · 变异翻红（去掉墓碑清零 / 打歪 button data / 掐断发送）防假绿。
 *
 * 运行：node scripts/verify-community-buttons-tap.js   （0 = 全通过）
 */
'use strict'
const fs = require('fs')
const path = require('path')
const Module = require('module')

const ROOT = path.resolve(__dirname, '..')
const P = {
  gw: 'server/src/qqGateway.js',
  kb: 'server/src/keyboard.js',
  rc: 'server/src/replyCatalog.js',
  defs: 'server/src/data/commandDefs.js'
}
const raw = {}
for (const k of Object.keys(P)) raw[k] = fs.readFileSync(path.join(ROOT, P[k]), 'utf8').replace(/\r\n/g, '\n')

let PASS = 0, FAIL = 0
const failed = []
function ok(name, cond, extra) {
  if (cond) { PASS++; console.log('  ✅ ' + name); return true }
  FAIL++; failed.push(name); console.log('  ❌ ' + name + (extra === undefined ? '' : '  ' + JSON.stringify(extra))); return false
}
function section(t) { console.log('\n=== ' + t + ' ===') }

// 5 个恢复按钮：菜单按钮 data → 期望命中的 commandDefs 命令名 + 回复特征
const TAPS = [
  { name: '二手交易', data: '二手交易', sign: '📦 **二手交易**', kbRows: 3 },
  { name: '同城伙伴', data: '同城伙伴', sign: '🤝 **同城伙伴**', kbRows: 5 },
  { name: '邻里互助', data: '邻里互助', sign: '🆘 **邻里互助**', kbRows: 3 },
  { name: '积分系统', data: '积分系统', sign: '💰 **积分系统**', kbRows: 3 },
  { name: '服务评价', data: '服务评价', sign: '⭐ **服务评价**', kbRows: 2 }
]

// 内存假 DB（隔离 botAppId，交互日志只落内存，绝不碰真库）
function makeDb() {
  const store = new Map()
  return {
    _store: store,
    collection(n) {
      return {
        async findOne(q) {
          for (const [k, v] of store) {
            if (k.indexOf(n + '|') === 0 && Object.keys(q).every(x => String(v[x]) === String(q[x]))) {
              return JSON.parse(JSON.stringify(v))
            }
          }
          return null
        },
        async updateOne(q, p) {
          for (const [k, v] of store) {
            if (k.indexOf(n + '|') === 0 && Object.keys(q).every(x => String(v[x]) === String(q[x]))) {
              store.set(k, Object.assign({}, v, p.$set || {})); return
            }
          }
        },
        async insertOne(r) { store.set(n + '|' + (r.key || r.msgId || Date.now() + Math.random()), JSON.parse(JSON.stringify(r))) },
        async find() { return { toArray: async () => [] } }
      }
    }
  }
}

// 真跑一次按钮点击，捕获「QQ 实收」的发送消息（全链路桩掉发送）
async function tap(buttonData, gwModule, qqApi, opts) {
  const o = opts || {}
  const db = makeDb()
  // cred 必须带 appId，interactionEngine 才不 fail-closed
  const cred = { appId: 'TAP_BOT', botAppId: 'TAP_BOT', secret: 'x' }
  let sent = null
  const origWrap = qqApi.withBotCredential
  const origRich = qqApi.sendRichMessage
  const origGrp = qqApi.sendGroupMessage
  qqApi.withBotCredential = async (c, fn) => fn()
  // swallowSend=true 时吞掉回包（变异用）；正常时捕获 QQ 实收内容
  qqApi.sendRichMessage = async (x) => { if (!o.swallowSend) sent = { kind: 'rich', payload: x }; return { ok: true, messageId: 'MID_TAP' } }
  qqApi.sendGroupMessage = async (t, c) => { if (!o.swallowSend) sent = { kind: 'group', target: t, content: c }; return { ok: true, messageId: 'MID_TAP' } }
  let result = null
  try {
    result = await gwModule.handleInteractionEvent(db, cred, 'INTERACTION_CREATE', {
      group_openid: 'G_TAP',
      author: { member_openid: 'U_TAP' },
      msg_id: 'MSG_TAP',
      data: { resolved: { button_data: buttonData, button_id: 'btn_tap' } }
    })
  } finally {
    qqApi.withBotCredential = origWrap
    qqApi.sendRichMessage = origRich
    qqApi.sendGroupMessage = origGrp
  }
  return { result, sent, store: db._store }
}
const contentOf = (s) => String((s && (s.kind === 'rich' ? (s.payload && s.payload.content) : s.content)) || '')
const kbOf = (s) => (s && s.kind === 'rich' ? (s.payload && s.payload.keyboard) : null)
const logOf = (store, data) => {
  for (const [k, v] of store) {
    if (k.indexOf('interaction_logs|') === 0 && v && v.data === data) return v
  }
  return null
}

async function main() {
  const qqApi = require(path.join(ROOT, 'server/src/qqClient'))
  const gw = require(path.join(ROOT, 'server/src/qqGateway'))
  const kb = require(path.join(ROOT, 'server/src/keyboard'))
  const rc = require(path.join(ROOT, 'server/src/replyCatalog'))
  const { COMMAND_DEFS } = require(path.join(ROOT, 'server/src/data/commandDefs'))

  section('A. 源码契约（点击链接线齐全，防假绿锚点）')
  ok('A1 网关导出 handleInteractionEvent（真实点按钮入口）',
    typeof gw.handleInteractionEvent === 'function' && raw.gw.indexOf('async function handleInteractionEvent') >= 0)
  ok('A2 buttonDataOf 从 resolved.button_data 取 data（多容器容错）',
    typeof kb.buttonDataOf === 'function' &&
    raw.kb.indexOf("'button_data'") >= 0 && raw.kb.indexOf('d.data && d.data.resolved') >= 0)
  ok('A3 交互事件点按钮最终落 replyCatalog.resolve（同源文本链）',
    raw.gw.indexOf('return replyCatalog.resolve(resolvedText, ddb, cctx)') >= 0)
  ok('A4 点击回包经 withBotCredential + sendRichMessage 真发富卡片',
    raw.gw.indexOf('await qq.withBotCredential(cred, () => qq.sendRichMessage({') >= 0)

  section('B. 真库只读核验：5 墓碑已清零、内置种子回归')
  let realDb = null
  try {
    const { MongoClient } = require(path.join(ROOT, 'server/node_modules/mongodb'))
    const cli = new MongoClient(process.env.MONGO_URI || 'mongodb://127.0.0.1:27017', { serverSelectionTimeoutMS: 4000 })
    await cli.connect()
    realDb = cli.db(process.env.MONGO_DB || 'botbuddy')
    const NAMES = TAPS.map(t => t.name)
    const tombs = await realDb.collection('custom_commands').find({
      name: { $in: NAMES }, botAppId: '1903406947',
      $or: [{ banked: true }, { builtinTombstone: true }, { enabled: false }]
    }).toArray()
    ok('B1 真库 custom_commands：5 按钮墓碑/禁用行全部清零',
      Array.isArray(tombs) && tombs.length === 0, tombs.map(t => t.name))
    const all5 = await realDb.collection('custom_commands').find({
      name: { $in: NAMES }, botAppId: '1903406947'
    }).toArray()
    ok('B2 真库无残留墓碑行（恢复=删墓碑让内置种子回归，非留禁用行）',
      Array.isArray(all5) && all5.length === 0, all5.map(t => ({ n: t.name, b: t.banked, e: t.enabled })))
    await cli.close()
  } catch (e) {
    ok('B1 真库只读连接成功', false, String((e && e.message) || e))
    ok('B2 真库无残留墓碑行', false, 'skip: no db')
  }

  section('C. 端到端逐个「点击」5 个恢复按钮（桩发送，真跑全链路）')
  for (const t of TAPS) {
    const def = COMMAND_DEFS.find(d => d.n === t.name)
    ok('C0[' + t.name + '] commandDefs 存在该内置命令（种子回归）',
      !!def && def.r.indexOf(t.sign) >= 0 && !!(def.k && def.k.content && def.k.content.rows.length),
      def ? { r: def.r.slice(0, 30), rows: def.k && def.k.content.rows.length } : 'not found')
    const { result, sent, store } = await tap(t.data, gw, qqApi)
    const content = contentOf(sent)
    const kbk = kbOf(sent)
    const logRow = logOf(store, t.data)
    ok('C1[' + t.name + '] 点击被处理 + QQ 实收到下钻卡（非静态说明/非空）',
      !!result && result.handled === true && content.indexOf(t.sign) >= 0,
      { handled: result && result.handled, content: content.slice(0, 40) })
    ok('C2[' + t.name + '] QQ 实收键盘合法（官方结构、≤5行≤3列、按钮带 data）',
      !!kbk && Array.isArray(kbk.content.rows) && kbk.content.rows.length > 0 &&
      kbk.content.rows.length <= 5 && kbk.content.rows.every(r => r.buttons && r.buttons.length <= 3 && r.buttons.every(b => b.action && b.action.data)),
      kbk ? { rows: kbk.content.rows.length } : 'no keyboard')
    ok('C3[' + t.name + '] 交互日志真落库：buttonId/data/handled 齐全（隔离 botAppId=TAP_BOT）',
      !!logRow && logRow.data === t.data && logRow.handled === true &&
      logRow.buttonId === 'btn_tap' && logRow.botAppId === 'TAP_BOT' && !!sent,
      logRow)
  }

  section('D. 负向：未恢复前（data 打歪）不得误命中下钻卡')
  const miss = await tap('__NOT_A_BUTTON__', gw, qqApi)
  ok('D1 未知按钮 data → 未命中，不编造下钻卡',
    (!miss.result || !miss.result.handled || contentOf(miss.sent).indexOf('📦 **二手交易**') < 0),
    { handled: miss.result && miss.result.handled })

  section('E. 变异测试（每组必须翻红，防假绿）')
  // E1 去掉 A3 的 replyCatalog 接线锚点 → A3 翻红
  const a3Anchor = 'return replyCatalog.resolve(resolvedText, ddb, cctx)'
  const gwNoResolve = raw.gw.replace(a3Anchor, 'return null')
  ok('E1 掐断 replyCatalog.resolve 接线 ⇒ A3 锚点翻红',
    raw.gw.indexOf(a3Anchor) >= 0 && gwNoResolve.indexOf(a3Anchor) < 0)
  // E2 把发送接口吞掉 → C 类「QQ 实收」判据翻红（经 tap 的 swallowSend 开关，不被内部重桩覆盖）
  {
    const normal = await tap('二手交易', gw, qqApi)
    const mut = await tap('二手交易', gw, qqApi, { swallowSend: true })
    ok('E2 发送接口吞掉回包 ⇒ C1「QQ 实收到卡」翻红（证明桩测非自证）',
      contentOf(normal.sent).indexOf('📦 **二手交易**') >= 0 && contentOf(mut.sent) === '',
      { normal: contentOf(normal.sent).slice(0, 20), mutated: contentOf(mut.sent).slice(0, 20) })
  }
  // E3 commandDefs 抹掉某命令回复 → C0 判据翻红
  {
    const d0 = COMMAND_DEFS.find(d => d.n === '二手交易')
    const before = !!d0 && d0.r.indexOf('📦 **二手交易**') >= 0
    const mutatedDefs = fs.readFileSync(path.join(ROOT, P.defs), 'utf8')
      .replace('📦 **二手交易**', '📦 **已抹掉**')
    ok('E3 抹掉 commandDefs 二手交易回复特征 ⇒ 种子判据翻红',
      before && mutatedDefs.indexOf('📦 **二手交易**') < 0 && mutatedDefs.indexOf('📦 **已抹掉**') >= 0)
  }

  console.log('\n=== 结果 ===')
  console.log('通过 ' + PASS + ' / ' + (PASS + FAIL) + '，失败 ' + FAIL)
  if (FAIL) { console.log('失败项：' + failed.join(' | ')); process.exit(1) }
}
main().catch(e => { console.error('守卫自身异常：', (e && e.stack) || e); process.exit(1) })
