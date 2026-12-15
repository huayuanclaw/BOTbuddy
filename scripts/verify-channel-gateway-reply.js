'use strict'
/**
 * 频道「@机器人 → 被动回复卡片」守卫（2026-11-16）
 * ─────────────────────────────────────────────────────────────
 * 被守护的实现：
 *   server/src/channelReply.js —— 频道入站契约唯一真源
 *                                （事件判定 / @前缀清洗 / 正文净化 / embed 卡片 / msg_id 校验）
 *   server/src/qqGateway.js    —— 把频道事件接进回复链，发送走 /channels/{id}/messages
 *   server/src/actions/settings.js —— Intents 清单（频道@消息 / 频道全部消息）
 *
 * 为什么必须有这组断言（本轮修的真实 bug）：
 *   handleIncoming 里 `if (!isC2C && !isGroup) return` 把 AT_MESSAGE_CREATE 整条丢弃，
 *   子频道里 @机器人 永远没反应、网关日志一行不留。修好之后还有四个「静默错」风险，
 *   每一个都会让功能看起来「做了但没用」：
 *     ① 回复不带 msg_id → 退化成主动消息：进人工审核（304023）+ 每天 20 条配额，
 *        用户看不到任何东西，还以为发成功了；
 *     ② 走到群端点 /v2/groups/{id}/messages → 上游 404/11001，频道里永远没有；
 *     ③ 不洗 `<@!bot_id>` 前缀 → 「帮助」匹配不到命令，只会落到兜底菜单；
 *     ④ 频道消息写进 group_messages → 仪表盘/群列表被频道 id 污染。
 *
 * 断言分六段：
 *   A. 静态口径（事件名 / 端点 / 字段 / 不污染群表）
 *   B. channelReply 纯函数真跑（前缀清洗 / 净化 / 卡片 / msg_id 门控）
 *   C. handleIncoming 真跑（桩 qq + 桩 db）：@消息 → 一次 sendChannelMessage、
 *      msg_id 正确、embed 有标题、无 keyboard、写 channel_messages、不写 group_messages
 *   D. 边界：机器人自己 / 缺 msg_id / 缺 channel_id / 私域 MESSAGE_CREATE / 只@不说话 /
 *      审核态 delivered:false / 超长正文改纯文本
 *   E. Intents：默认含频道@（1<<30）；显式关掉才不订阅；清单文案按官方原文
 *   F. 变异翻红（5 组，每组改坏一处，判据必须变红）
 *
 * 运行：node scripts/verify-channel-gateway-reply.js
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const P = {
  gw: path.join(ROOT, 'server/src/qqGateway.js'),
  cr: path.join(ROOT, 'server/src/channelReply.js'),
  settings: path.join(ROOT, 'server/src/actions/settings.js'),
  page: path.join(ROOT, 'desktop/src/pages/channel/Channel.page.tsx'),
  qq: path.join(ROOT, 'server/src/qqClient.js')
}
const SRC = {}
for (const k of Object.keys(P)) SRC[k] = fs.readFileSync(P[k], 'utf8')

let pass = 0, fail = 0, muts = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  [ok] ' + name) }
  else {
    fail++; bad.push(name)
    console.log('  [FAIL] ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 300)))
  }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

/* ── 临时副本 / 桩（与 verify-channel-ops.js 同口径，便于变异副本拿到同一套桩） ── */
const TMP = []
function absolutize(src, filePath) {
  const dir = path.dirname(filePath)
  return src.replace(/require\((['"])(\.[^'"]+)\1\)/g, (m, q, rel) => (
    'require(' + JSON.stringify(path.resolve(dir, rel)) + ')'
  ))
}
function installStub(absPath, exportsObj) {
  require.cache[absPath] = {
    id: absPath, filename: absPath, loaded: true, exports: exportsObj, children: [], paths: []
  }
}
function loadVariant(filePath, source, tag) {
  const code = absolutize(source, filePath)
  const target = path.join(__dirname, '.tmp-' + tag + '-' + Math.random().toString(36).slice(2, 7) + '.js')
  fs.writeFileSync(target, '// 守卫临时副本（自动生成，运行结束即删）\n' + code)
  TMP.push(target)
  delete require.cache[target]
  return require(target)
}
function cleanup() {
  for (const f of TMP) { try { fs.unlinkSync(f) } catch (e) { /* 已删 */ } }
}

/* ═════════ A. 静态口径 ═════════ */
function runA() {
  section('A. 静态：事件名 / 端点 / 字段 / 不污染群表')
  const gw = SRC.gw
  ok('A1 网关引入频道入站契约模块（不再把频道事件当无主事件丢掉）',
    /const channelReply = require\('\.\/channelReply'\)/.test(gw))
  ok('A2 分流用「事件名 + channel_id 同时成立」判定，而非只看事件名',
    /const isChannel = channelReply\.isChannelMessageEvent\(t, d\)/.test(gw))
  ok('A3 无主事件 return 已放行频道与私信（isC2C || isGroup || isChannel || isChannelDm）',
    /if \(!isC2C && !isGroup && !isChannel && !isChannelDm\) \{/.test(gw))
  ok('A4 频道回复走 sendChannelMessage（频道端点无 /v2，与群端点分开）',
    /qq\.sendChannelMessage\(channelId, body\)/.test(gw))
  ok('A5 频道正文由 channelBodyOf 生成（embed 卡片 + msg_id 一处组装）',
    /channelReply\.channelBodyOf\(reply, msgId[^)]*\)/.test(gw))
  ok('A6 缺 msg_id 直接放弃（绝不退化成主动消息）',
    /if \(isChanScene && !msgId\) \{/.test(gw) && gwen(gw).indexOf('放弃回复') >= 0)
  ok('A7 频道/私信消息写 channel_messages，不写 group_messages',
    /isC2C \? 'c2c_messages' : \(isChanScene \? 'channel_messages' : 'group_messages'\)/.test(gw))
  ok('A8 出站记录带 delivered / auditPending / auditId（审核态可追溯）',
    /delivered: outDelivered/.test(gw) && /auditPending: isChannel \?/.test(gw) && /auditId: isChannel \?/.test(gw))
  const cr = SRC.cr
  ok('A9 事件名单只含官方两个频道消息事件（私信不混进来）',
    /CHANNEL_MESSAGE_EVENTS = \['AT_MESSAGE_CREATE', 'MESSAGE_CREATE'\]/.test(cr) &&
    !/CHANNEL_MESSAGE_EVENTS\s*=\s*\[[^\]]*DIRECT_MESSAGE_CREATE/.test(cr))
  ok('A10 channelBodyOf 缺 msg_id 返回 null（唯一判定点）',
    /if \(!id\) return null/.test(cr))
  ok('A11 发送体只组装官方字段（msgId→msg_id、embed），不塞 keyboard / msg_type',
    /const embed = \{ title: title \}/.test(cr) &&
    !/body\.keyboard/.test(cr) && !/body\.msg_type/.test(cr) && !/\.keyboard\s*=/.test(cr))
  ok('A12 频道页写明「@机器人 → 被动消息立刻可见」与 Intents 前提（用户能自测）',
    SRC.page.indexOf('被动消息') >= 0 && SRC.page.indexOf('AT_MESSAGE_CREATE') >= 0 &&
    SRC.page.indexOf('频道@消息') >= 0)
}
function gwen(s) { return s }

/* ═════════ B. channelReply 纯函数真跑 ═════════ */
function runB() {
  section('B. channelReply 纯函数真跑')
  const cr = require(P.cr)
  ok('B1 清洗 `<@!id>` 前缀', cr.cleanChannelContent('<@!1234567890> 帮助') === '帮助')
  ok('B2 清洗连续多个 mention', cr.cleanChannelContent('<@!123> <@!456>  帮助') === '帮助')
  ok('B3 兼容群端 [@昵称] / @昵称 前缀', cr.cleanChannelContent('[@花卉小助手] 天气') === '天气' &&
    cr.cleanChannelContent('@花卉小助手 天气') === '天气')
  ok('B4 正文中间出现的 < 不动（只洗开头 mention）',
    cr.cleanChannelContent('帮助 1<2') === '帮助 1<2')
  ok('B5 plainize 去 markdown 标记与表情标签',
    cr.plainize('**标题**\n> 引用\n<faceType=1,id="1",ext="x">内容`') === '标题\n引用\n内容')
  ok('B6 短文本 → embed 卡片（首行作标题，其余作正文）', (() => {
    const c = cr.channelCardOf('# 帮助\n主菜单：发送序号')
    return c.kind === 'embed' && c.embed.title === '帮助' && c.embed.description === '主菜单：发送序号'
  })())
  ok('B7 超长文本 → 纯文本 content（不截半句话硬塞进 embed）', (() => {
    const c = cr.channelCardOf('标题\n' + 'x'.repeat(2000))
    return c.kind === 'text' && c.content.length <= cr.CONTENT_MAX && c.content.indexOf('x'.repeat(50)) >= 0
  })())
  ok('B8 超长首行按标题上限截断并加省略号', (() => {
    const c = cr.channelCardOf('一'.repeat(80))
    return c.kind === 'embed' && c.embed.title.length <= cr.EMBED_TITLE_MAX && /…$/.test(c.embed.title)
  })())
  ok('B9 channelBodyOf 无 msg_id → null（调用方必须据此不发）',
    cr.channelBodyOf('帮助', '') === null && cr.channelBodyOf('帮助', null) === null)
  ok('B10 channelBodyOf 有 msg_id → 只带 msgId + embed/content',
    (() => {
      const b = cr.channelBodyOf('帮助\n主菜单', 'MSG_1')
      const keys = Object.keys(b).sort().join(',')
      return keys === 'embed,msgId' && b.msgId === 'MSG_1' && b.embed.title === '帮助'
    })())
  ok('B11 空正文 → null（不发空消息）', cr.channelBodyOf('   ', 'MSG_1') === null)
  ok('B12 isChannelMessageEvent 事件名与 channel_id 必须同时成立', (() => {
    return cr.isChannelMessageEvent('AT_MESSAGE_CREATE', { channel_id: 'C1' }) === true &&
      cr.isChannelMessageEvent('AT_MESSAGE_CREATE', {}) === false &&
      cr.isChannelMessageEvent('GROUP_AT_MESSAGE_CREATE', { channel_id: 'C1' }) === false &&
      cr.isChannelMessageEvent('DIRECT_MESSAGE_CREATE', { channel_id: 'C1' }) === false
  })())
}

/* ═════════ C/D. handleIncoming 真跑 ═════════ */
function makeDb() {
  const store = {}
  const match = (row, q) => Object.keys(q || {}).every(k => row[k] === q[k])
  const collection = (name) => {
    const rows = store[name] || (store[name] = [])
    return {
      _rows: rows,
      insertOne: async (doc) => { rows.push(doc); return { acknowledged: true } },
      findOne: async (q) => rows.find(r => match(r, q)) || null,
      updateOne: async () => ({ modifiedCount: 1 }),
      find: (q) => ({ toArray: async () => rows.filter(r => match(r, q)) })
    }
  }
  return { collection, _store: store, count: (n) => (store[n] || []).length, rows: (n) => store[n] || [] }
}

function patchDeps() {
  const qq = require(P.qq)
  const calls = { chan: [], group: [], rich: [], c2c: [], dm: [] }
  qq.withBotCredential = async (cred, fn) => fn()
  // 频道私信的唯一实现挂在 channelApi 上（POST /dms/{guild_id}/messages），
  // 桩在这里才能区分「走对了私信端点」还是「错投到子频道端点」。
  const channelApi = require(path.join(ROOT, 'server/src/channelApi.js'))
  channelApi.sendDmsMessage = async (gid, body) => {
    calls.dm.push({ gid, body })
    return { message_id: 'DM_OUT_' + calls.dm.length }
  }
  qq.sendChannelMessage = async (cid, body) => {
    calls.chan.push({ cid, body })
    return { ok: true, configured: true, data: { message_id: 'CH_OUT_' + calls.chan.length, audit: false, delivered: true, auditId: '' } }
  }
  qq.sendGroupMessage = async (gid, content, t, msgId) => {
    calls.group.push({ gid, content, msgId })
    return { ok: true, data: { message_id: 'G_OUT' } }
  }
  qq.sendC2cMessage = async (oid, content, t, card, msgId) => {
    calls.c2c.push({ oid, content, msgId })
    return { ok: true, messageId: 'C_OUT' }
  }
  qq.sendRichMessage = async (o) => { calls.rich.push(o); return { ok: true, messageId: 'R_OUT' } }

  const contentStore = require(path.join(ROOT, 'server/src/contentStore.js'))
  contentStore.overridesFor = async () => ({})

  const localRuntime = require(path.join(ROOT, 'server/src/localRuntime.js'))
  localRuntime.renderReply = async (db, text) => ({ text })
  localRuntime.renderKeyboard = (kb) => kb

  const replyCatalog = require(path.join(ROOT, 'server/src/replyCatalog.js'))
  // ① 四级模板链永远命中：让后续链路按既有 `if (!reply)` 全部跳过，
  //    这样本组断言只测「频道分流 + 发送 + 落库」，不掺其它业务分支。
  replyCatalog.lookupTemplate = async () => ({ content: '# 帮助\n主菜单：发送序号 1-15', _source: 'custom_command' })

  return calls
}

function cred() { return { appId: 'APPID_TEST', secret: 'x', environment: 'production', source: 'bot' } }
function authorOf(o) { return Object.assign({ id: 'U1', username: '小明', bot: false }, o || {}) }

async function runCD() {
  section('C. handleIncoming 真跑：频道 @ 消息 → 一次被动回复卡片')
  const calls = patchDeps()
  const gw = require(P.gw)
  const db = makeDb()
  const d = {
    id: 'MSG_A1', channel_id: 'CH1', guild_id: 'GD1',
    content: '<@!1234567890> 帮助', timestamp: '2026-11-16T06:00:00+08:00',
    author: authorOf()
  }
  await gw.handleIncoming(db, cred(), 'AT_MESSAGE_CREATE', d, 'EVT_1')

  ok('C1 @消息只发一次（不重复、不降级重发）', calls.chan.length === 1, calls.chan.length)
  const c1 = calls.chan[0] || { body: {} }
  ok('C2 发到事件里的 channel_id（不是群 openid）', c1.cid === 'CH1', c1.cid)
  ok('C3 带 msg_id（被动回复）且等于事件消息 id', c1.body.msgId === 'MSG_A1', c1.body.msgId)
  ok('C4 走 embed 卡片，标题取回复首行', !!(c1.body.embed && c1.body.embed.title === '帮助'), c1.body.embed)
  ok('C5 embed 正文已净化（不含 markdown 标记）',
    !c1.body.embed || !/\*\*|^#/m.test(String(c1.body.embed.description || '')))
  ok('C6 请求体不含 keyboard / msg_type（频道字段集里没有）',
    c1.body.keyboard === undefined && c1.body.msg_type === undefined)
  ok('C7 没有走群 / 单聊 / 富媒体端点', calls.group.length === 0 && calls.c2c.length === 0 && calls.rich.length === 0)
  const inRows = db.rows('channel_messages').filter(r => r.direction === 'in')
  const outRows = db.rows('channel_messages').filter(r => r.direction === 'out')
  ok('C8 入站落 channel_messages，保留平台原文 + 清洗后正文',
    inRows.length === 1 && inRows[0].content === '<@!1234567890> 帮助' && inRows[0].cleanContent === '帮助')
  ok('C9 入站带 channelId / guildId（频道会话定位）',
    inRows.length === 1 && inRows[0].channelId === 'CH1' && inRows[0].guildId === 'GD1')
  ok('C10 出站落 channel_messages 且 ok=true / delivered=true',
    outRows.length === 1 && outRows[0].ok === true && outRows[0].delivered === true)
  ok('C11 频道消息不污染 group_messages / c2c_messages',
    db.count('group_messages') === 0 && db.count('c2c_messages') === 0)

  section('D. 边界：不该回的不回，该如实标的不粉饰')

  // D1 机器人自己发的消息
  calls.chan.length = 0
  const db2 = makeDb()
  await gw.handleIncoming(db2, cred(), 'AT_MESSAGE_CREATE', {
    id: 'MSG_B1', channel_id: 'CH1', content: '帮助', author: authorOf({ bot: true })
  }, 'EVT_2')
  ok('D1 机器人自己的消息不回复（防死循环）', calls.chan.length === 0, calls.chan.length)

  // D2 缺 msg_id
  calls.chan.length = 0
  const db3 = makeDb()
  await gw.handleIncoming(db3, cred(), 'AT_MESSAGE_CREATE', {
    id: '', channel_id: 'CH1', content: '帮助', author: authorOf()
  }, 'EVT_3')
  ok('D2 缺 msg_id 不发（不退化成主动消息 / 不烧 20 条配额）', calls.chan.length === 0, calls.chan.length)
  ok('D3 缺 msg_id 也不落库（没有可回复的对象）', db3.count('channel_messages') === 0, db3.count('channel_messages'))

  // D4 缺 channel_id 的事件名不当频道消息
  calls.chan.length = 0
  await gw.handleIncoming(makeDb(), cred(), 'AT_MESSAGE_CREATE', {
    id: 'MSG_D1', content: '帮助', author: authorOf()
  }, 'EVT_4')
  ok('D4 无 channel_id 不按频道发送（避免误投错误端点）', calls.chan.length === 0, calls.chan.length)

  // D5 私域 MESSAGE_CREATE（频道全部消息）在被 @ 时同样能回
  calls.chan.length = 0
  await gw.handleIncoming(makeDb(), cred(), 'MESSAGE_CREATE', {
    id: 'MSG_E1', channel_id: 'CH2', content: '帮助',
    mentions: [{ id: 'BOT_SELF', username: 'BOTbuddy', bot: true }],
    author: authorOf()
  }, 'EVT_5')
  ok('D5 私域 GUILD_MESSAGES 的 MESSAGE_CREATE（@了我）也能被动回复',
    calls.chan.length === 1 && calls.chan[0].cid === 'CH2' && calls.chan[0].body.msgId === 'MSG_E1')

  // D6 只 @ 不说话 → 补「帮助」菜单
  calls.chan.length = 0
  const db6 = makeDb()
  await gw.handleIncoming(db6, cred(), 'AT_MESSAGE_CREATE', {
    id: 'MSG_F1', channel_id: 'CH3', content: '<@!1234567890>', author: authorOf()
  }, 'EVT_6')
  const in6 = db6.rows('channel_messages').filter(r => r.direction === 'in')[0] || {}
  ok('D6 只 @ 不说话：补成「帮助」而不是静默丢弃（频道专属用法）',
    calls.chan.length === 1 && in6.cleanContent === '帮助', in6.cleanContent)

  // D7 审核态：平台仍把消息挂起时，出站记录必须如实 delivered:false
  const qqMod = require(P.qq)
  const origSend = qqMod.sendChannelMessage
  qqMod.sendChannelMessage = async () => ({
    ok: true, configured: true,
    data: { message_id: 'AUDIT_9', audit: true, auditPending: true, delivered: false, auditId: 'AUDIT_9' }
  })
  const db7 = makeDb()
  await gw.handleIncoming(db7, cred(), 'AT_MESSAGE_CREATE', {
    id: 'MSG_G1', channel_id: 'CH4', content: '帮助', author: authorOf()
  }, 'EVT_7')
  const out7 = db7.rows('channel_messages').filter(r => r.direction === 'out')[0] || {}
  ok('D7 平台返回审核态时出站记录 delivered:false + auditId 落库（不粉饰成已送达）',
    out7.delivered === false && out7.auditPending === true && out7.auditId === 'AUDIT_9')
  qqMod.sendChannelMessage = origSend

  // D8 超长回复改纯文本 content
  const rc = require(path.join(ROOT, 'server/src/replyCatalog.js'))
  const origTpl = rc.lookupTemplate
  rc.lookupTemplate = async () => ({ content: '长菜单\n' + '条目说明'.repeat(400), _source: 'custom_command' })
  calls.chan.length = 0
  await gw.handleIncoming(makeDb(), cred(), 'AT_MESSAGE_CREATE', {
    id: 'MSG_H1', channel_id: 'CH5', content: '帮助', author: authorOf()
  }, 'EVT_8')
  const h = calls.chan[0] || { body: {} }
  ok('D8 超长正文改纯文本 content（embed.description 塞不下就不硬塞）',
    typeof h.body.content === 'string' && h.body.content.length > 0 && h.body.embed === undefined)
  rc.lookupTemplate = origTpl

  // D9 私域 MESSAGE_CREATE 但没 @ 机器人：只留档，绝不回复（否则频道里每句话都被回）
  calls.chan.length = 0
  const db9 = makeDb()
  await gw.handleIncoming(db9, cred(), 'MESSAGE_CREATE', {
    id: 'MSG_I1', channel_id: 'CH6', content: '大家早上好',
    mentions: [{ id: 'U9', username: '路人', bot: false }],
    author: authorOf({ id: 'U9' })
  }, 'EVT_9')
  ok('D9 MESSAGE_CREATE 未 @机器人 → 不回复但留档（防频道刷屏）',
    calls.chan.length === 0 && db9.count('channel_messages') === 1,
    { chan: calls.chan.length, rows: db9.count('channel_messages') })
  ok('D10 只剩 @ 前缀的正文才判为「@到我」',
    (() => {
      const cr = require(P.cr)
      return cr.addressedToBot({ content: '<@!123> 帮助' }, '<@!123> 帮助') === true &&
        cr.addressedToBot({ content: '1<2 成立吗' }, '1<2 成立吗') === false &&
        cr.addressedToBot({ mentions: [{ bot: true }] }, '随便说') === true
    })())

  // D11 同一条 @消息被 MESSAGE_CREATE / AT_MESSAGE_CREATE 各推一次 → 只回一次
  calls.chan.length = 0
  const msgJ = 'MSG_J1'
  await gw.handleIncoming(makeDb(), cred(), 'AT_MESSAGE_CREATE', {
    id: msgJ, channel_id: 'CH7', content: '<@!1> 帮助', author: authorOf()
  }, 'EVT_10a')
  await gw.handleIncoming(makeDb(), cred(), 'MESSAGE_CREATE', {
    id: msgJ, channel_id: 'CH7', content: '<@!1> 帮助',
    mentions: [{ bot: true }], author: authorOf()
  }, 'EVT_10b')
  ok('D11 同一 msgId 双事件（@消息 + 全部消息）只回复一次', calls.chan.length === 1, calls.chan.length)

  // D12/D13 频道私信（DIRECT_MESSAGE_CREATE，1<<12「仅私域」）
  //   此前这个事件名既不在 isC2C/isGroup 也不在 isChannel 里 → 整条静默丢弃，
  //   用户在频道私信里说话机器人一声不响。修好后必须走 /dms 端点，不能错投子频道端点。
  calls.chan.length = 0
  calls.dm.length = 0
  const dbDm = makeDb()
  await gw.handleIncoming(dbDm, cred(), 'DIRECT_MESSAGE_CREATE', {
    id: 'MSG_DM1', channel_id: 'DMCH1', guild_id: 'DMSGUILD1',
    content: '帮助', author: authorOf()
  }, 'EVT_DM1')
  ok('D12 频道私信回复走 /dms 端点（不是 /channels），guild_id 用私信会话 id',
    calls.dm.length === 1 && calls.dm[0].gid === 'DMSGUILD1' &&
    calls.dm[0].body.msgId === 'MSG_DM1' && calls.chan.length === 0,
    { dm: calls.dm.length, chan: calls.chan.length, gid: (calls.dm[0] || {}).gid })
  ok('D13 私信入站也落 channel_messages 并标 scene=dm（与子频道区分）',
    dbDm.rows('channel_messages').filter(r => r.direction === 'in' && r.scene === 'dm').length === 1,
    dbDm.rows('channel_messages').map(r => r.scene))

  // D14 私信缺 guild_id（私信会话 id）→ 不发（打 /dms 需要它）
  calls.dm.length = 0
  await gw.handleIncoming(makeDb(), cred(), 'DIRECT_MESSAGE_CREATE', {
    id: 'MSG_DM2', channel_id: 'DMCH2', content: '帮助', author: authorOf()
  }, 'EVT_DM2')
  ok('D14 私信缺 guild_id → 不发（不能瞎猜会话 id）', calls.dm.length === 0, calls.dm.length)
}

/* ═════════ E. Intents 口径 ═════════ */
function runE() {
  section('E. Intents：默认订阅频道@，显式关掉才不订阅')
  const gw = require(P.gw)
  const bit = 1 << 30, GM = 1 << 9
  ok('E1 DEFAULT_INTENTS 含 PUBLIC_GUILD_MESSAGES（1<<30，频道@消息）',
    (gw.DEFAULT_INTENTS & bit) === bit, gw.DEFAULT_INTENTS)
  ok('E2 默认不订阅 GUILD_MESSAGES（1<<9，仅私域可订阅，公域会 4014 断连）',
    (gw.DEFAULT_INTENTS & GM) === 0, gw.DEFAULT_INTENTS)
  ok('E3 SAFE_INTENTS 保留频道@（降级后 @机器人 仍然可用）', (gw.SAFE_INTENTS & bit) === bit)

  const cfgOf = (cfg) => ({
    collection: () => ({ findOne: async () => (cfg ? { intents: cfg } : null) })
  })
  const p1 = gw.intentsFor(cfgOf(null), 'A1')
  const p2 = gw.intentsFor(cfgOf({ GUILDS: true }), 'A1')
  const p3 = gw.intentsFor(cfgOf({ PUBLIC_GUILD_MESSAGES: false }), 'A1')
  const p4 = gw.intentsFor(cfgOf({ GUILD_MESSAGES: true }), 'A1')
  return Promise.all([p1, p2, p3, p4]).then(([v1, v2, v3, v4]) => {
    ok('E4 无配置 → 默认集合（含频道@）', v1 === gw.DEFAULT_INTENTS, v1)
    ok('E5 老配置没有 PUBLIC_GUILD_MESSAGES 这个 key → 仍订阅（不能当关闭）',
      (v2 & bit) === bit, v2)
    ok('E6 显式 false → 不订阅频道@', (v3 & bit) === 0, v3)
    ok('E7 勾了「频道全部消息」→ 叠加 1<<9', (v4 & GM) === GM, v4)

    const settings = SRC.settings
    ok('E8 Intents 清单列出「频道@消息」且标注默认开',
      /key: 'PUBLIC_GUILD_MESSAGES', label: '频道@消息'/.test(settings) && /defaultOn: true/.test(settings))
    ok('E9 「频道全部消息」按官方原文写「仅私域可订阅」（不是「需申请」）',
      /key: 'GUILD_MESSAGES', label: '频道全部消息'/.test(settings) && /仅私域机器人可订阅/.test(settings))
    ok('E10 Intents 清单正文里不再有「需申请的消息权限」这种与官方不符的描述',
      (() => {
        const block = (settings.match(/const INTENT_FLAGS = \[[\s\S]*?\n\]/) || [''])[0]
        return block.length > 0 && block.indexOf('需申请的消息权限') < 0
      })())
    ok('E11 intents_get 对 defaultOn 项用 !== false 判据（老配置不显示成关闭）',
      /enabled: f\.defaultOn \? cfg\[f\.key\] !== false : !!cfg\[f\.key\]/.test(settings))
  })
}

/* ═════════ F. 变异翻红 ═════════ */
async function runF() {
  section('F. 变异翻红（改坏一处，判据必须变红）')

  const gw = require(P.gw)
  const crMod = require(P.cr)
  const calls = patchDeps()

  // M1：channelBodyOf 不再校验 msg_id → 「缺 msg_id 不发」必须翻红
  {
    const from = "  const id = String(msgId || '').trim()\n  if (!id) return null"
    if (SRC.cr.indexOf(from) < 0) throw new Error('M1 锚点不存在')
    const v = loadVariant(P.cr, SRC.cr.replace(from, "  const id = String(msgId || 'X').trim()"), 'm1')
    const b = v.channelBodyOf('帮助', '')
    ok('M1 变异：去掉 msg_id 门控 → 「无 msg_id 也发送」判据翻红', b !== null, b)
    muts++
  }

  // M2：网关把频道发送改回群端点 → 「发到 channel_id」必须翻红
  {
    const from = 'qq.sendChannelMessage(channelId, body)'
    if (SRC.gw.indexOf(from) < 0) throw new Error('M2 锚点不存在')
    const v = loadVariant(P.gw, SRC.gw.replace(from, 'qq.sendGroupMessage(groupOpenid, reply, 0, msgId)'), 'm2')
    calls.chan.length = 0
    calls.group.length = 0
    await v.handleIncoming(makeDb(), cred(), 'AT_MESSAGE_CREATE', {
      id: 'MSG_M1', channel_id: 'CH1', guild_id: 'GD1', content: '帮助', author: authorOf()
    }, 'EVT_M1')
    ok('M2 变异：频道回复改走群端点 → 「只发一次频道消息」判据翻红',
      calls.chan.length !== 1 && calls.group.length === 1, { chan: calls.chan.length, group: calls.group.length })
    muts++
  }

  // M3：不洗 @ 前缀 → cleanContent 必须翻红
  {
    const from = '  for (let i = 0; i < 8; i++) {\n    const next = s.replace(/^\\s*<@[!&]?[A-Za-z0-9_-]+>\\s*/i, \'\')'
    if (SRC.cr.indexOf(from) < 0) throw new Error('M3 锚点不存在')
    const v = loadVariant(P.cr, SRC.cr.replace(from, '  for (let i = 0; i < 0; i++) {\n    const next = s.replace(/^\\s*<@[!&]?[A-Za-z0-9_-]+>\\s*/i, \'\')'), 'm3')
    ok('M3 变异：不清洗 <@!id> 前缀 → 命令匹配判据翻红',
      v.cleanChannelContent('<@!123> 帮助') !== '帮助', v.cleanChannelContent('<@!123> 帮助'))
    muts++
  }

  // M4：频道落库改成 group_messages → 「不污染群表」必须翻红
  {
    const from = "isC2C ? 'c2c_messages' : (isChanScene ? 'channel_messages' : 'group_messages')"
    if (SRC.gw.indexOf(from) < 0) throw new Error('M4 锚点不存在')
    const v = loadVariant(P.gw, SRC.gw.replace(from, "isC2C ? 'c2c_messages' : 'group_messages'"), 'm4')
    const dbm = makeDb()
    await v.handleIncoming(dbm, cred(), 'AT_MESSAGE_CREATE', {
      id: 'MSG_M4', channel_id: 'CH1', guild_id: 'GD1', content: '帮助', author: authorOf()
    }, 'EVT_M4')
    ok('M4 变异：频道消息写进 group_messages → 「不污染群表」判据翻红',
      dbm.count('group_messages') > 0, { group: dbm.count('group_messages'), chan: dbm.count('channel_messages') })
    muts++
  }

  // M5：卡片不净化正文 → 「embed 不含 markdown 标记」必须翻红
  {
    const from = 'const plain = channelGuide(text, o.keyboard, CONTENT_MAX)'
    if (SRC.cr.indexOf(from) < 0) throw new Error('M5 锚点不存在')
    const v = loadVariant(P.cr, SRC.cr.replace(from, "const plain = String(text == null ? '' : text).slice(0, CONTENT_MAX)"), 'm5')
    const c = v.channelCardOf('**标题**\n> 正文')
    ok('M5 变异：卡片不净化正文 → markdown 标记漏进 embed 判据翻红',
      /\*\*|^> /m.test(String((c && c.embed && c.embed.description) || '') + ' ' + String((c && c.embed && c.embed.title) || '')),
      c && c.embed)
    muts++
  }

  // M7：把「是否 @ 到我」判成恒真 → 「未 @ 不回」（D9）必须翻红
  {
    const from = 'function addressedToBot(d, rawContent) {\n  const x = d || {}'
    if (SRC.cr.indexOf(from) < 0) throw new Error('M7 锚点不存在')
    const v = loadVariant(P.cr, SRC.cr.replace(from, 'function addressedToBot(d, rawContent) {\n  return true\n  const x = d || {}'), 'm7')
    const backup = require.cache[P.cr]
    installStub(P.cr, v)
    try {
      const gwm = loadVariant(P.gw, SRC.gw, 'm7gw')
      const cm = patchDeps()
      cm.chan.length = 0
      await gwm.handleIncoming(makeDb(), cred(), 'MESSAGE_CREATE', {
        id: 'MSG_M7', channel_id: 'CH9', content: '大家早上好', mentions: [], author: authorOf({ id: 'U7' })
      }, 'EVT_M7')
      ok('M7 变异：把「@到我」判成恒真 → 「未 @ 不回」判据翻红', cm.chan.length > 0, cm.chan.length)
    } finally {
      if (backup) require.cache[P.cr] = backup
    }
    muts++
  }

  // M8：去掉 msgId 去重 → 「双事件只回一次」（D11）必须翻红
  {
    const from = '  if (isChanScene && channelReplyTaken(cred.appId, msgId)) {'
    if (SRC.gw.indexOf(from) < 0) throw new Error('M8 锚点不存在')
    const v = loadVariant(P.gw, SRC.gw.replace(from, '  if (false && channelReplyTaken(cred.appId, msgId)) {'), 'm8')
    const cm = patchDeps()
    cm.chan.length = 0
    const dup = 'MSG_M8'
    await v.handleIncoming(makeDb(), cred(), 'AT_MESSAGE_CREATE', {
      id: dup, channel_id: 'CH8', content: '<@!1> 帮助', author: authorOf()
    }, 'EVT_M8a')
    await v.handleIncoming(makeDb(), cred(), 'MESSAGE_CREATE', {
      id: dup, channel_id: 'CH8', content: '<@!1> 帮助', mentions: [{ bot: true }], author: authorOf()
    }, 'EVT_M8b')
    ok('M8 变异：去掉 msgId 去重 → 同一条 @消息被回两次（判据翻红）', cm.chan.length === 2, cm.chan.length)
    muts++
  }

  // M9：私信错投子频道端点 → 「私信走 /dms」判据（D12）必须翻红
  {
    const from = 'channelApi.sendDmsMessage(guildId, body)'
    if (SRC.gw.indexOf(from) < 0) throw new Error('M9 锚点不存在')
    const v = loadVariant(P.gw, SRC.gw.replace(from, 'qq.sendChannelMessage(channelId, body)'), 'm9')
    const cm = patchDeps()
    cm.chan.length = 0
    cm.dm.length = 0
    await v.handleIncoming(makeDb(), cred(), 'DIRECT_MESSAGE_CREATE', {
      id: 'MSG_M9', channel_id: 'DMCH9', guild_id: 'DMSG9', content: '帮助', author: authorOf()
    }, 'EVT_M9')
    ok('M9 变异：私信改走 /channels 端点 → 判据翻红（dm 调用为 0、错投子频道）',
      cm.dm.length === 0 && cm.chan.length === 1, { dm: cm.dm.length, chan: cm.chan.length })
    muts++
  }

  // 兜底：变异不得影响正式模块（channelBodyOf 仍必须门控 msg_id）
  ok('M6 变异全部在临时副本里，正式 channelReply 未被改动',
    crMod.channelBodyOf('帮助', '') === null && gw.DEFAULT_INTENTS === (1 << 0 | 1 << 1 | 1 << 30 | 1 << 25))
  muts++
}

;(async () => {
  try {
    runA()
    runB()
    await runCD()
    await runE()
    await runF()
  } catch (e) {
    fail++
    bad.push('脚本异常')
    console.error('\n[脚本异常] ' + ((e && e.stack) || e))
  } finally {
    cleanup()
  }
  console.log('\n────────────────────────────')
  console.log('通过 ' + pass + ' / 失败 ' + fail + ' / 变异 ' + muts)
  if (fail) { console.log('失败项：\n  - ' + bad.join('\n  - ')); process.exitCode = 1 }
})()
