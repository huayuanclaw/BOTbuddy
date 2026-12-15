'use strict'
// 守卫：AI 设置成功 → 群里真的回 AI 答案（而不是固定菜单）。
//
// 真实故障（2026-11-06，取自本机 MongoDB 的 ai_logs）：
//   · 对话测试台（source=console）「你是谁？」成功；
//   · 私聊自动回复（source=c2c）同问连续失败：
//       「大模型返回内容为空（可能被内容安全策略拦截）」；
//   · 群里回的却是 replyEngine.build() 的兜底菜单「🌱 花园小助手 · 能做的事」。
//   差异只在自动回复会拼 historyTurns=6 的多轮上下文，且失败被网关空 catch 静默吞掉。
//
// 本守卫三层验证，全部真跑、不靠正则假装：
//   A. vm 真跑 aiService 纯函数（内容解析 / 上下文构造 / 重试判定）
//   B. 打桩 fetch + 假库端到端跑 replyFor（空内容→自动降级重试、401/402 不重试、双键缓存）
//   C. 真实 qqGateway.handleIncoming 收群消息，断言出站是 AI 文本、失败时留痕
//   D. ai/diagnose 假库端到端 + 源码断言（无空 catch、无明文 Key、无演示机器人回退）
//
// 跑法：cd E:/Desktop/BOTbuddy && node desktop/scripts/verify-ai-group-reply.js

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
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra).slice(0, 320))) }
}
async function check(name, fn) {
  try { ok(name, !!await fn()) }
  catch (e) { fail++; console.log('  ✗ ' + name + '  → 抛错 ' + e.message) }
}

// 逐字符状态机剔注释（字符串里的 // 与 /* 必须保留）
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

/* ── 假库：兼容 findOne / find().sort().limit().toArray() / insertOne / updateOne ── */
function matchQuery(doc, q) {
  for (const k of Object.keys(q || {})) {
    const want = q[k], got = doc[k]
    if (want && typeof want === 'object' && !Array.isArray(want)) {
      for (const op of Object.keys(want)) {
        const v = want[op]
        if (op === '$ne') { if (got === v) return false }
        else if (op === '$in') { if (v.indexOf(got) < 0) return false }
        else if (op === '$exists') { if ((got !== undefined && got !== null) !== !!v) return false }
        else if (op === '$gte') { if (!(got >= v)) return false }
        else if (op === '$lte') { if (!(got <= v)) return false }
        else return false
      }
    } else if (String(got) !== String(want)) return false
  }
  return true
}
function makeDb(seed) {
  const store = {}
  for (const k of Object.keys(seed || {})) store[k] = seed[k].slice()
  const rows = name => (store[name] = store[name] || [])
  return {
    _store: store,
    collection(name) {
      return {
        findOne: async q => rows(name).find(d => matchQuery(d, q || {})) || null,
        find: (q) => {
          let list = rows(name).filter(d => matchQuery(d, q || {}))
          const cur = {
            sort(spec) {
              const key = Object.keys(spec || {})[0]
              const dir = spec[key] === -1 ? -1 : 1
              list = list.slice().sort((a, b) => (new Date(a[key] || 0) - new Date(b[key] || 0)) * dir)
              return cur
            },
            limit(n) { list = list.slice(0, n); return cur },
            toArray: async () => list.slice()
          }
          return cur
        },
        insertOne: async d => { rows(name).push(Object.assign({}, d)); return { ok: 1 } },
        updateOne: async (q, upd) => {
          const d = rows(name).find(x => matchQuery(x, q || {}))
          if (d) {
            if (upd && upd.$set) Object.assign(d, upd.$set)
            if (upd && upd.$setOnInsert) Object.assign(d, upd.$setOnInsert)
          }
          return { ok: 1, matchedCount: d ? 1 : 0 }
        },
        deleteOne: async q => {
          const i = rows(name).findIndex(d => matchQuery(d, q || {}))
          if (i >= 0) rows(name).splice(i, 1)
          return { ok: 1 }
        }
      }
    }
  }
}

/* ── fetch 打桩：记录每次请求体，按队列返回上游响应 ── */
let fetchCalls = []
let fetchPlan = []
global.fetch = async (url, opts) => {
  fetchCalls.push({ url: String(url), body: JSON.parse(String((opts && opts.body) || '{}')) })
  const next = fetchPlan.length > 1 ? fetchPlan.shift() : (fetchPlan[0] || { status: 200, json: {} })
  return { ok: next.status === 200, status: next.status, text: async () => JSON.stringify(next.json) }
}
function plan(status, json) { fetchPlan = [{ status, json }]; fetchCalls = [] }
function planSeq(list) { fetchPlan = list.slice(); fetchCalls = [] }
function replyJson(text) { return { choices: [{ message: { role: 'assistant', content: text } }] } }

const APPID = '1903408736'
const UID = 'u_ai_guard'
const GID = 'GROUP_OPENID_HEX_01'
function aiConfig(overrides) {
  return Object.assign({
    _id: 'ai_cfg_1', ownerUserId: UID, botAppId: APPID, appId: APPID,
    aiEnabled: true, activeProvider: 'hunyuan',
    providers: { hunyuan: { baseUrl: 'https://example.invalid/v1', model: 'hy3-preview', apiKey: 'K'.repeat(51) } },
    customModels: [], systemPrompt: 'SYS', temperature: 0.7, maxTokens: 500,
    trigger: 'always', prefix: '/ai', historyTurns: 6
  }, overrides || {})
}
function baseSeed(extra) {
  return Object.assign({
    user_bots: [{ appId: APPID, botAppId: APPID, ownerUserId: UID, appSecret: 'S'.repeat(32), isActive: true }],
    ai_config: [], ai_logs: [], group_messages: [], c2c_messages: [],
    c2c_history: [], known_groups: [], webhook_events: [],
    custom_commands: [], command_overrides: [], md_templates: []
  }, extra || {})
}

console.log('\n=== 0. 提取器自证（防恒真断言）===')
const aiRaw = SERVER_SRC('aiService.js')
const gwRaw = SERVER_SRC('qqGateway.js')
const aiActRaw = SERVER_SRC('actions/ai.js')
const pageRaw = DESKTOP_SRC('pages/ai/Ai.page.tsx')
const guardRaw = R('desktop/scripts/verify-ai-group-reply.js')
const probe = 'const a = "http://x/*y*/"; // 注释里写 fallback_menu\nlet b = 1 /* 块 */\nfunction f(){ return b }'
const stripped = stripComments(probe)
ok('0.1 注释剔除器自证：正文保留、注释里的探针被吃掉、字符串里的 /* 保留',
  stripped.indexOf('let b = 1') >= 0 && stripped.indexOf('function f()') >= 0 &&
  stripped.indexOf('注释里写 fallback_menu') < 0 && stripped.indexOf('http://x/*y*/') >= 0)
ok('0.2 五份源码全部读到且剔注释后保有率 ≥ 60%',
  [aiRaw, gwRaw, aiActRaw, pageRaw, guardRaw].every(raw => raw.length > 300 && stripComments(raw).length / raw.length >= 0.60))
const aiSrc = stripComments(aiRaw), gwSrc = stripComments(gwRaw)
const actSrc = stripComments(aiActRaw), pageSrc = stripComments(pageRaw)
ok('0.3 关键代码确实被提取（不是只剔出注释）',
  aiSrc.indexOf('async function replyFor') >= 0 && aiSrc.indexOf('function buildMessages') >= 0 &&
  gwSrc.indexOf('async function handleIncoming') >= 0 && actSrc.indexOf("reg('ai/diagnose'") >= 0)

/* ── A. vm 真跑纯函数 ── */
console.log('\n=== A. aiService 纯函数 vm 真跑 ===')
const sandbox = {
  module: { exports: {} }, exports: {}, console,
  fetch: global.fetch, AbortController, setTimeout, clearTimeout,
  Date, Math, JSON, String, Number, Array, Object, RegExp, Error, Map, Promise, isFinite, parseInt
}
sandbox.exports = sandbox.module.exports
vm.runInNewContext(aiRaw, sandbox, { filename: 'aiService.js' })
const AI_VM = sandbox.module.exports
const VM_EXPORTS = ['contentOf', 'buildMessages', 'needsRetry', 'resolve', 'statusOf', 'replyFor', 'chat',
  'cachedConfig', 'clearCache', 'clampText', 'maskKey', 'providerOptions',
  'mergeProviders', 'mergeCustomModels', 'getConfig', 'saveConfig', 'logCall', 'inCooldown']
ok('A1 vm 真跑导出 18 个可执行成员（先断言提取数 > 0）',
  VM_EXPORTS.length === 18 && VM_EXPORTS.every(k => typeof AI_VM[k] === 'function'))
ok('A2 contentOf 普通字符串答案', AI_VM.contentOf(replyJson('我是 AI')).text === '我是 AI')
ok('A3 contentOf 多模态 content 数组', AI_VM.contentOf({ choices: [{ message: { content: [{ type: 'text', text: '你好' }, { type: 'text', text: '世界' }] } }] }).text === '你好\n世界')
const emptyThinking = AI_VM.contentOf({ choices: [{ message: { content: '', reasoning_content: '思考'.repeat(40) } }] })
ok('A4 推理模型只有 reasoning_content 时不冒充答案，如实给原因',
  emptyThinking.text === '' && /reasoning_content/.test(emptyThinking.reason))
ok('A5 缺 choices 也不假装有答案', AI_VM.contentOf({}).text === '' && /choices/.test(AI_VM.contentOf({}).reason))

const hist = [
  { direction: 'in', content: '<@!ABCDEF123> 你是谁？', cleanContent: '你是谁？', createdAt: new Date(1) },
  { direction: 'out', content: '🌱 花园小助手 · 能做的事', createdAt: new Date(2) },
  { direction: 'in', content: '你是谁？', cleanContent: '你是谁？', createdAt: new Date(3) }
]
const msgs = AI_VM.buildMessages({ systemPrompt: 'SYS', historyTurns: 6 }, hist, '你是谁？')
ok('A6 buildMessages：system 后首条是 user，角色严格交替',
  msgs[0].role === 'system' && msgs[1].role === 'user' &&
  msgs.slice(1).every((m, i, arr) => i === 0 || arr[i - 1].role !== m.role), msgs)
// 历史里本来就有一条同内容提问（网关已把本次 in 落库），正确行为是「替换末尾、
// 不额外 push 一条 user」，而不是全文只能出现一次。旧判据把这两件事混为一谈。
ok('A7 buildMessages：末尾替换成当前提问，不额外重复拼一条 user',
  msgs[msgs.length - 1].role === 'user' && msgs[msgs.length - 1].content === '你是谁？' &&
  msgs.filter(m => m.role === 'user').length === 2 &&
  msgs[msgs.length - 1].content.indexOf('\n你是谁？') < 0, msgs)
ok('A8 buildMessages：@ 十六进制前缀不进模型上下文（用 cleanContent）',
  msgs.every(m => String(m.content).indexOf('<@!') < 0))
ok('A9 buildMessages：historyTurns=0 时只有 system + 当前 user',
  AI_VM.buildMessages({ systemPrompt: 'SYS', historyTurns: 0 }, hist, '在吗').length === 2)
ok('A10 buildMessages：连续同 role 被合并（不会出现 user 紧跟 user）',
  AI_VM.buildMessages({ systemPrompt: 'S', historyTurns: 6 }, [
    { direction: 'in', content: '甲', createdAt: new Date(1) },
    { direction: 'in', content: '乙', createdAt: new Date(2) },
    { direction: 'in', content: '丙', createdAt: new Date(3) }
  ], '丙').slice(1).every((m, i, arr) => i === 0 || arr[i - 1].role !== m.role))
ok('A11 needsRetry：空内容 / 超时 / 5xx 才重试',
  AI_VM.needsRetry({ emptyContent: true, message: '大模型返回内容为空' }) === true &&
  AI_VM.needsRetry(new Error('大模型请求超时（>30000ms）')) === true &&
  AI_VM.needsRetry(new Error('大模型返回 HTTP 503：上游故障')) === true)
ok('A12 needsRetry：401 / 402 / 403 绝不重试（不浪费额度）',
  [401, 402, 403].every(c => AI_VM.needsRetry(new Error('大模型返回 HTTP ' + c + '：x')) === false))
ok('A13 resolve 双键配置可读，关闭时如实拒绝',
  AI_VM.resolve(aiConfig()).ok === true &&
  AI_VM.resolve(aiConfig({ aiEnabled: false })).ok === false &&
  AI_VM.resolve(null).ok === false)

/* ── B. replyFor 端到端（真实模块 + 假库 + fetch 打桩）── */
console.log('\n=== B. replyFor 端到端：空内容自动降级重试 ===')
process.env.QQ_API_MOCK = '1'
const ai = require(path.join(ROOT, 'server', 'src', 'aiService'))
const gw = require(path.join(ROOT, 'server', 'src', 'qqGateway'))

async function runB() {
  // B1 第一次只返回思考内容（content 空）→ 自动去掉历史重试 → 成功
  ai.clearCache()
  let db1 = makeDb(baseSeed({ ai_config: [aiConfig()] }))
  planSeq([
    { status: 200, json: { choices: [{ message: { content: '', reasoning_content: '想'.repeat(200) } }] } },
    { status: 200, json: replyJson('我是花园小助手 AI，可以帮你查花语和养护日历。') }
  ])
  const r1 = await ai.replyFor(db1, {
    scope: { uid: UID, botAppId: APPID, appId: APPID },
    text: '你是谁？', isGroup: true, openid: 'member_1', groupOpenid: 'B_G1'
  })
  ok('B1 首次空内容 → 降级重试成功，返回 AI 文本且标记 retried',
    !!r1 && r1.text === '我是花园小助手 AI，可以帮你查花语和养护日历。' && r1.retried === true, r1)
  ok('B2 真的打了两次上游，第二次只带 system + 当前提问',
    fetchCalls.length === 2 && fetchCalls[1].body.messages.length === 2 &&
    fetchCalls[1].body.messages[1].content === '你是谁？' &&
    fetchCalls[1].body.max_tokens >= 1200, fetchCalls.map(c => c.body.messages.length))
  const logs1 = db1._store.ai_logs || []
  ok('B3 两次尝试都留痕（1 失败 + 1 成功），失败原因可查',
    logs1.length === 2 && logs1.filter(l => l.ok === false).length === 1 &&
    logs1.filter(l => l.ok === true).length === 1 &&
    logs1.some(l => /降级重试成功/.test(String(l.error || ''))), logs1.map(l => l.ok))
  ok('B4 请求体里没有明文 Key（Key 只在 Authorization 头）',
    fetchCalls.every(c => JSON.stringify(c.body).indexOf('K'.repeat(20)) < 0))

  // B5 401 / 402 不重试
  ai.clearCache()
  let db2 = makeDb(baseSeed({ ai_config: [aiConfig()] }))
  planSeq([
    { status: 401, json: { error: { message: 'Incorrect API key' } } },
    { status: 200, json: replyJson('不该出现') }
  ])
  const r2 = await ai.replyFor(db2, {
    scope: { uid: UID, botAppId: APPID, appId: APPID },
    text: '测试401', isGroup: true, groupOpenid: 'B_G2'
  })
  ok('B5 HTTP 401 不重试，只打一次上游并返回结构化失败原因',
    fetchCalls.length === 1 && !!r2 && r2.fail === true && /401/.test(r2.reason), { calls: fetchCalls.length, r2 })

  ai.clearCache()
  let db3 = makeDb(baseSeed({ ai_config: [aiConfig()] }))
  plan(402, { error: { message: 'Insufficient Balance' } })
  const r3 = await ai.replyFor(db3, {
    scope: { uid: UID, botAppId: APPID, appId: APPID },
    text: '测试402', isGroup: false, openid: 'o_3'
  })
  ok('B6 HTTP 402 余额不足不重试（不空耗额度）',
    fetchCalls.length === 1 && !!r3 && r3.fail === true && /402/.test(r3.reason))

  // B7 配置关闭 → 0 次上游
  ai.clearCache()
  let db4 = makeDb(baseSeed({ ai_config: [aiConfig({ aiEnabled: false, activeProvider: 'off' })] }))
  plan(200, replyJson('不该出现'))
  const r4 = await ai.replyFor(db4, {
    scope: { uid: UID, botAppId: APPID, appId: APPID },
    text: '测试关闭', isGroup: true, groupOpenid: 'B_G4'
  })
  ok('B7 AI 关闭时 0 次上游调用，返回明确原因而不是裸 null',
    fetchCalls.length === 0 && !!r4 && r4.fail === true && !!r4.reason, r4)

  // B8 双键缓存：同 botAppId 两条不同 owner 的配置绝不串号
  ai.clearCache()
  const offDoc = aiConfig({ _id: 'ai_off', ownerUserId: 'u_other', aiEnabled: false, activeProvider: 'off' })
  const onDoc = aiConfig({ _id: 'ai_on', ownerUserId: UID })
  let db5 = makeDb(baseSeed({ ai_config: [offDoc, onDoc] }))
  const c5 = await ai.cachedConfig(db5, { uid: UID, botAppId: APPID })
  ok('B8 cachedConfig 按 {ownerUserId,botAppId} 精筛，不拿别人的「已关闭」配置',
    !!c5 && c5._id === 'ai_on' && c5.aiEnabled === true, c5 && c5._id)

  // B9 查不到不缓存 null：插入配置后立刻可读
  ai.clearCache()
  let db6 = makeDb(baseSeed({ ai_config: [] }))
  const c60 = await ai.cachedConfig(db6, { uid: UID, botAppId: APPID })
  db6._store.ai_config.push(aiConfig())
  const c61 = await ai.cachedConfig(db6, { uid: UID, botAppId: APPID })
  ok('B9 查不到不缓存 null（数据库抖动恢复后无需等 15 秒）',
    c60 === null && !!c61 && c61.aiEnabled === true)

  // B10 上下文按 botAppId 精筛，别的机器人消息不进本机器人上下文
  ai.clearCache()
  let db7 = makeDb(baseSeed({
    ai_config: [aiConfig()],
    group_messages: [
      { botAppId: 'OTHER_BOT', groupOpenid: 'B_G7', direction: 'in', content: '别家机器人的机密', createdAt: new Date(Date.now() - 3000) },
      { botAppId: APPID, groupOpenid: 'B_G7', direction: 'in', content: '本机器人的问题', createdAt: new Date(Date.now() - 2000) }
    ]
  }))
  plan(200, replyJson('正常回答'))
  await ai.replyFor(db7, {
    scope: { uid: UID, botAppId: APPID, appId: APPID },
    text: '继续', isGroup: true, groupOpenid: 'B_G7'
  })
  ok('B10 上下文按 botAppId 精筛，绝不串进别家机器人消息',
    fetchCalls.length === 1 && JSON.stringify(fetchCalls[0].body.messages).indexOf('别家机器人的机密') < 0)
}

/* ── C. 真实群消息 → handleIncoming ── */
console.log('\n=== C. 群消息端到端：出站必须是 AI 文本 ===')
function groupEvent(text, gid) {
  return {
    id: 'MSG_' + gid, content: '<@!ABCDEF123456> ' + text,
    author: { member_openid: 'MEMBER_' + gid, bot: false },
    group_openid: gid
  }
}
async function runC() {
  // C1 AI 正常 → 群回复是 AI 文本，不是兜底菜单
  ai.clearCache()
  let db = makeDb(baseSeed({ ai_config: [aiConfig()] }))
  plan(200, replyJson('我是 AI 助手，可以帮你查今日花语。'))
  await gw.handleIncoming(db, { appId: APPID, secret: 'S'.repeat(32), source: 'bot' },
    'GROUP_AT_MESSAGE_CREATE', groupEvent('你是谁？', 'C_G1'))
  const out1 = (db._store.group_messages || []).filter(r => r.direction === 'out').pop() || {}
  ok('C1 群里发「你是谁？」→ 回的是 AI 生成的答案，不是「能做的事」菜单',
    out1.content === '我是 AI 助手，可以帮你查今日花语。' &&
    String(out1.content).indexOf('能做的事') < 0, out1.content)
  ok('C2 出站落库 replySource=ai、aiError 为空',
    String(out1.replySource).indexOf('ai') === 0 && !out1.aiError, { src: out1.replySource, err: out1.aiError })
  ok('C3 出站带 replyTo=事件 msg_id（被动回复口径不变）',
    out1.replyTo === 'MSG_C_G1', out1.replyTo)
  ok('C4 入站落库保留 @ 原文、清洗后用于命令匹配',
    (db._store.group_messages || []).some(r => r.direction === 'in' &&
      String(r.content).indexOf('<@!') >= 0 && r.cleanContent === '你是谁？'))

  // C5 上游两次都失败 → 回落菜单，但必须留下可查原因
  ai.clearCache()
  let db2 = makeDb(baseSeed({ ai_config: [aiConfig()] }))
  planSeq([
    { status: 200, json: { choices: [{ message: { content: '', reasoning_content: 'x'.repeat(90) } }] } },
    { status: 502, json: { error: { message: 'Bad Gateway' } } }
  ])
  await gw.handleIncoming(db2, { appId: APPID, secret: 'S'.repeat(32), source: 'bot' },
    'GROUP_MESSAGE_CREATE', groupEvent('讲个笑话', 'C_G2'))
  const out2 = (db2._store.group_messages || []).filter(r => r.direction === 'out').pop() || {}
  ok('C5 AI 失败仍回菜单（不哑巴），但 replySource 标 fallback_menu',
    /能做的事|直接发命令名即可/.test(String(out2.content)) && out2.replySource === 'fallback_menu', out2.content)
  ok('C6 aiError 落库且不含任何密钥 / 用户正文',
    !!out2.aiError && String(out2.aiError).indexOf('K'.repeat(20)) < 0 &&
    String(out2.aiError).indexOf('讲个笑话') < 0, out2.aiError)
  ok('C7 GROUP_MESSAGE_CREATE 别名也走同一条 AI 链路（不是静默丢弃）',
    fetchCalls.length === 2 && (db2._store.group_messages || []).some(r => r.direction === 'out'), fetchCalls.length)

  // C8 命令精确命中不调 AI（确定性优先）
  ai.clearCache()
  let db3 = makeDb(baseSeed({ ai_config: [aiConfig()] }))
  plan(200, replyJson('不该出现'))
  await gw.handleIncoming(db3, { appId: APPID, secret: 'S'.repeat(32), source: 'bot' },
    'GROUP_AT_MESSAGE_CREATE', groupEvent('帮助', 'C_G3'))
  const out3 = (db3._store.group_messages || []).filter(r => r.direction === 'out').pop() || {}
  ok('C8 命令「帮助」精确命中时 0 次大模型调用，回复来源不是 ai',
    fetchCalls.length === 0 && !!out3.content && String(out3.replySource).indexOf('ai') !== 0,
    { calls: fetchCalls.length, src: out3.replySource })

  // C9 未配置时不出错、也不假装 AI 生效
  ai.clearCache()
  let db4 = makeDb(baseSeed({ ai_config: [] }))
  plan(200, replyJson('不该出现'))
  await gw.handleIncoming(db4, { appId: APPID, secret: 'S'.repeat(32), source: 'bot' },
    'GROUP_AT_MESSAGE_CREATE', groupEvent('随便问一句', 'C_G4'))
  const out4 = (db4._store.group_messages || []).filter(r => r.direction === 'out').pop() || {}
  ok('C9 未配置 AI 时 0 次调用、回落菜单并写明「尚未配置」原因',
    fetchCalls.length === 0 && !!out4.content && /尚未配置|未选择|AI/.test(String(out4.aiError)),
    { calls: fetchCalls.length, err: out4.aiError })
}

/* ── D. ai/diagnose 假库端到端 ── */
console.log('\n=== D. 链路自检 action（只读）===')
async function runD() {
  const aiActions = require(path.join(ROOT, 'server', 'src', 'actions', 'ai'))
  const handlers = {}
  aiActions.regAll((a, fn) => { handlers[a] = fn })
  ok('D1 regAll 注册了 ai/diagnose', typeof handlers['ai/diagnose'] === 'function')

  const seed = baseSeed({
    ai_config: [aiConfig()],
    group_messages: [
      { botAppId: APPID, groupOpenid: GID, direction: 'in', content: '<@!X> 你是谁？', cleanContent: '你是谁？', createdAt: new Date(Date.now() - 5000) },
      { botAppId: APPID, groupOpenid: GID, direction: 'out', content: '🌱 花园小助手 · 能做的事', replySource: 'fallback_menu', aiError: '大模型返回内容为空', createdAt: new Date(Date.now() - 4000) }
    ],
    ai_logs: [
      { ownerUserId: UID, botAppId: APPID, source: 'c2c', ok: false, error: '大模型返回内容为空', createdAt: new Date(Date.now() - 4000) },
      { ownerUserId: UID, botAppId: APPID, source: 'console', ok: true, error: '', createdAt: new Date(Date.now() - 3000) }
    ]
  })
  const db = makeDb(seed)
  const res = await handlers['ai/diagnose']({
    user: { uid: UID, ownerUserId: UID, botAppId: APPID },
    payload: {}, coll: n => db.collection(n)
  })
  ok('D2 诊断返回 ok 且按机器人带出配置 / 网关 / 最近消息 / 调用统计',
    res && res.ok === true && !!res.data && res.data.botAppId === APPID &&
    res.data.config.configured === true && !!res.data.lastInbound && !!res.data.lastOutbound &&
    res.data.autoCalls.total === 1, res && res.data && res.data.autoCalls)
  ok('D3 诊断能定位「回的是兜底菜单 + AI 失败原因」',
    res.data.verdict === 'error' && res.data.findings.some(f => /兜底菜单/.test(f)) &&
    res.data.findings.some(f => /大模型返回内容为空/.test(f)), res.data.findings)
  ok('D4 诊断不回传明文 Key（只给 provider / model）',
    JSON.stringify(res.data).indexOf('K'.repeat(20)) < 0)

  const dOk = aiActions.buildDiagnosis({
    botAppId: APPID,
    config: { configured: true, provider: 'hunyuan', model: 'hy3-preview' },
    gateway: [{ appId: APPID, state: 'connected' }],
    lastInbound: { time: new Date(), scene: 'group', content: '你好' },
    lastOutbound: { time: new Date(), replySource: 'ai', aiError: '' },
    autoCalls: { total: 2, ok: 2, failed: 0, lastError: '' }
  })
  ok('D5 链路正常时 verdict=ok 并给出「已由 AI 生成」结论',
    dOk.verdict === 'ok' && dOk.findings.some(f => /链路正常/.test(f)))

  const dNoEvent = aiActions.buildDiagnosis({
    botAppId: APPID, config: { configured: true, provider: 'hunyuan', model: 'hy3-preview' },
    gateway: [{ appId: APPID, state: 'connected' }],
    lastInbound: null, lastOutbound: null,
    autoCalls: { total: 0, ok: 0, failed: 0, lastError: '' }
  })
  ok('D6 没收到任何事件时给出「同 AppID 另一套后端抢连接」等可执行排查项',
    dNoEvent.verdict === 'error' && dNoEvent.findings.some(f => /另一套后端|Intents|发布上线/.test(f)))

  const noUser = await handlers['ai/diagnose']({ user: null, payload: {}, coll: n => db.collection(n) })
  ok('D7 未登录时 401 门控（敏感 handler 前置登录）', noUser.code === 401)
  const noBot = await handlers['ai/diagnose']({ user: { uid: UID }, payload: {}, coll: n => db.collection(n) })
  ok('D8 无激活机器人 fail-closed，不查全库', noBot.ok === true && noBot.data.botAppId === '')
}

/* ── E. 源码断言 ── */
console.log('\n=== E. 源码断言（不假装 / 不留静默黑洞）===')
ok('E1 网关不再用空 catch 吞掉 AI 异常',
  gwSrc.indexOf('/* AI 异常不影响命令回复 */') < 0 &&
  /catch \(e\) \{\s*aiReason = 'AI 链路异常：'/.test(gwSrc))
ok('E2 出站记录带 replySource / aiError 诊断字段',
  /replySource:\s*replySource \|\| 'template'/.test(gwSrc) && /aiError:\s*aiReason/.test(gwSrc))
ok('E3 AI 成功时 replySource 标 ai，失败回落标 fallback_menu',
  /replySource = 'ai'/.test(gwSrc) && /replySource = 'fallback_menu'/.test(gwSrc))
ok('E4 冷却 skip 分支仍在（防刷屏 / 防 bot→bot 连锁）', /aiRes\.skip/.test(gwSrc))
ok('E5 三级回复链仍齐备：buildStrict → replyFor → build',
  /replyEngine\.buildStrict/.test(gwSrc) && /aiService\.replyFor/.test(gwSrc) && /replyEngine\.build\(/.test(gwSrc))
ok('E6 aiService 用 cleanContent、按 botAppId 精筛上下文',
  /cleanContent \|\| r\.content/.test(aiSrc) && /botAppId: String\(s\.botAppId\)/.test(aiSrc))
ok('E7 失败返回结构化原因，不再 return null 静默',
  /return \{ fail: true, reason: lastWhy/.test(aiSrc) && !/return null\s+\/\/ 失败一律回落/.test(aiSrc))
ok('E8 诊断 action 是惰性 require，不制造 qqGateway 循环依赖',
  actSrc.indexOf('const g = require(\'../qqGateway\')') >= 0 &&
  actSrc.indexOf("require('../qqGateway')\nconst") < 0)
ok('E9 AI 页有「链路自检」入口与诊断结果卡片',
  /ai\/diagnose/.test(pageSrc) && /链路自检/.test(pageSrc) && /d\.diag\.findings/.test(pageSrc))
ok('E10 无明文 Key / 无演示机器人回退',
  aiSrc.indexOf('bot_demo_1') < 0 && actSrc.indexOf('bot_demo_1') < 0 &&
  !/sk-[A-Za-z0-9]{16,}/.test(aiRaw + aiActRaw + gwRaw))

;(async () => {
  await runB()
  await runC()
  await runD()
  console.log('\n====================================================')
  console.log('AI 群回复链路守卫：' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) process.exit(1)
  console.log('✅ 全部通过')
})().catch(e => { console.error('守卫自身异常：', e); process.exit(1) })
