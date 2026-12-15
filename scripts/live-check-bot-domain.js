#!/usr/bin/env node
/**
 * 真机判定：这台机器人是「公域」还是「私域」。
 *
 * 官方依据（dev-prepare/interface-framework/event-emit.html + 各 intents 说明）：
 *   · GUILD_MESSAGES (1<<9)            —— 文档原文「仅私域机器人能够设置」
 *   · DIRECT_MESSAGE (1<<12)           —— 频道私信，同样只有私域可订阅
 *   · PUBLIC_GUILD_MESSAGES (1<<30)    —— 公域/私域都能订阅（@机器人）
 *   · GUILDS (1<<0)                    —— 基础，都能订阅
 * 公域机器人把 1<<9 塞进 Identify 会被平台直接拒绝（close 4914/4014 一类），
 * 私域机器人则照常收到 READY。⇒ 用「只带 1<<9 握手一次」就能得到权威答案。
 *
 * 只读：不发送任何频道消息、不改数据库、不动正在跑的网关（只是额外开一个
 * 短连接，握手拿到结果后立刻关闭）。退出码 0 成功判定，2 无可用机器人。
 */
const path = require('path')
const ROOT = path.resolve(__dirname, '..')
process.chdir(ROOT)

try { process.loadEnvFile(path.join(ROOT, 'server', '.env')) } catch (e) { /* 允许用进程环境变量 */ }

const db = require(path.join(ROOT, 'server', 'src', 'db.js'))
const qq = require(path.join(ROOT, 'server', 'src', 'qqClient.js'))

const BITS = {
  GUILDS: 1 << 0,
  GUILD_MEMBERS: 1 << 1,
  GUILD_MESSAGES: 1 << 9,
  DIRECT_MESSAGE: 1 << 12,
  GROUP_AND_C2C: 1 << 25,
  PUBLIC_GUILD_MESSAGES: 1 << 30
}

function line(s) { process.stdout.write(String(s) + '\n') }

/** 拆解一个 intents 数字，用于把「配置里到底订了什么」讲清楚 */
function explain(n) {
  const out = []
  for (const [k, v] of Object.entries(BITS)) if ((n & v) === v) out.push(k + '(1<<' + Math.log2(v) + ')')
  const known = out.reduce((s, x) => s + BITS[x.split('(')[0]], 0)
  if (n & ~known) out.push('未识别位=' + (n & ~known))
  return out.length ? out.join(' + ') : '0'
}

/** 握手一次，返回 { ok, code, reason, note } —— 不常驻 */
function probeOnce(url, token, intents) {
  return new Promise((resolve) => {
    let done = false
    let ws = null
    let hb = null
    const finish = (res) => {
      if (done) return
      done = true
      if (hb) clearInterval(hb)
      try { ws && ws.close() } catch (e) { /* 已经关了 */ }
      resolve(res)
    }
    const timer = setTimeout(() => finish({ ok: false, timeout: true }), 15000)
    try {
      ws = new WebSocket(url)
    } catch (e) {
      clearTimeout(timer)
      return finish({ ok: false, note: 'WebSocket 构造失败：' + String((e && e.message) || e) })
    }
    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({
        op: 2,
        d: { token: 'QQBot ' + token, intents, shard: [0, 1], properties: {} }
      }))
    })
    ws.addEventListener('message', (ev) => {
      let p = null
      try { p = JSON.parse(String(ev.data)) } catch (e) { return }
      if (p.op === 10) {
        const ms = Number(p.d && p.d.heartbeat_interval) || 30000
        hb = setInterval(() => { try { ws.send(JSON.stringify({ op: 1, d: null })) } catch (e) { } }, ms)
        return
      }
      if (p.op === 0 && p.t === 'READY') {
        clearTimeout(timer)
        finish({ ok: true, sessionId: String((p.d && p.d.session_id) || '').slice(0, 8) })
        return
      }
      // 平台用 op=9 回「无效 session」：Identify 被拒时也会走这条
      if (p.op === 9) { clearTimeout(timer); finish({ ok: false, invalidSession: true, d: p.d }) }
    })
    ws.addEventListener('error', () => { /* 由 close 统一收尾 */ })
    ws.addEventListener('close', (ev) => {
      clearTimeout(timer)
      finish({ ok: false, code: ev.code, reason: String(ev.reason || '') })
    })
  })
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms))

/**
 * 官方对 Identify 有频控（同一 AppID 短时间多次 identify 会直接回 INVALID_SESSION，
 * 与「订阅位无权限」长得一模一样）。所以这里：间隔 6s + 失败重试 1 次，
 * 避免把「被限流」误判成「公域」——误判会让用户白折腾一次平台申请。
 */
async function probe(url, token, intents) {
  let last = null
  for (let i = 0; i < 2; i++) {
    last = await probeOnce(url, token, intents)
    if (last.ok) return last
    // INVALID_SESSION / timeout 视为「可能被频控」，退避后重试一次
    if (i === 0 && (last.invalidSession || last.timeout)) { await sleep(6000); continue }
    if (i === 0 && !last.invalidSession) { await sleep(6000); continue }
  }
  return last
}

/** 官方 close code → 人话 */
function closeMeaning(code) {
  const m = {
    4004: 'token 无效（AppID/Secret 不对）',
    4013: 'intents 无效（位值不合法）',
    4014: 'intents 无权限 —— 平台拒绝这个订阅位（公域的典型表现）',
    4914: 'intents 无权限 —— 平台拒绝这个订阅位（公域/未开通的典型表现）',
    4006: 'session 无效',
    4007: 'seq 错误',
    4008: '消息过快',
    4009: 'session 超时',
    4915: '机器人已下线或被停用'
  }
  return m[code] || ('平台关闭连接，code=' + code)
}

async function main() {
  await db.connect()
  const want = String(process.argv[2] || process.env.LIVE_APPID || '')
  const bots = await db.collection('user_bots').find({ appSecret: { $exists: true, $ne: '' } }).toArray()
  const real = bots.filter(b => /^\d{8,12}$/.test(String(b.appId || '')) && String(b.appSecret || '').length >= 16)
  const active = real.filter(b => b.isActive === true)
  const bot = want ? real.find(b => String(b.appId) === want) : (active[0] || real[0])
  if (!bot) {
    line('没有可判定的机器人（凭据完整的只有 ' + real.length + ' 台）' + (want ? '，且没有 AppID=' + want : ''))
    process.exitCode = 2
    return
  }
  const appId = String(bot.appId)
  line('机器人：' + (bot.nickname || '') + '（appId=' + appId.slice(0, 4) + '****' + appId.slice(-2) + '）')
  line('')

  const cred = { appId, secret: String(bot.appSecret), environment: 'production', source: 'bot' }
  const token = await qq.withBotCredential(cred, () => qq.getAppToken())
  if (!token) { line('拿不到 AccessToken，判定中止（凭据或网络问题）'); process.exitCode = 1; return }

  const gw = await qq.withBotCredential(cred, () => qq.apiGet('/gateway/bot'))
  const url = (gw && gw.url) || 'wss://api.sgroup.qq.com/websocket'
  line('① GET /gateway/bot 正常：' + url + '（剩余可建会话 ' + ((gw && gw.session_start_limit && gw.session_start_limit.remaining) || '-') + '/' + ((gw && gw.session_start_limit && gw.session_start_limit.total) || '-') + '）')

  // 库里配置的 intents（网关实际用的就是它）
  let cfgBits = 0
  try {
    const row = await db.collection('bot_config').findOne({ botAppId: appId, type: 'intents_config' })
    const cfg = (row && row.intents) || null
    if (cfg) {
      cfgBits = BITS.GUILDS
      if (cfg.PUBLIC_GUILD_MESSAGES !== false) cfgBits |= BITS.PUBLIC_GUILD_MESSAGES
      if (cfg.GUILD_MEMBERS) cfgBits |= BITS.GUILD_MEMBERS
      if (cfg.GUILD_MESSAGES) cfgBits |= BITS.GUILD_MESSAGES
      if (cfg.DIRECT_MESSAGE) cfgBits |= BITS.DIRECT_MESSAGE
      if (cfg.GROUP_AT_MESSAGE_CREATE || cfg.C2C_MESSAGE_CREATE) cfgBits |= BITS.GROUP_AND_C2C
    }
    line('② 库里 intents 配置：' + (cfg ? cfgBits + ' = ' + explain(cfgBits) : '未配置，用默认值'))
  } catch (e) {
    line('② 读 intents 配置失败：' + String((e && e.message) || e))
  }
  line('')

  // ── 三次握手：基础 / 仅私域位 / 公域 @ 位（每次间隔 6s，避开 Identify 频控）──
  const probes = [
    { label: '③ 基础 GUILDS', intents: BITS.GUILDS },
    { label: '④ GUILD_MESSAGES(1<<9)「仅私域」', intents: BITS.GUILDS | BITS.GUILD_MESSAGES },
    { label: '⑤ DIRECT_MESSAGE(1<<12)「仅私域」', intents: BITS.GUILDS | BITS.DIRECT_MESSAGE },
    { label: '⑥ PUBLIC_GUILD_MESSAGES(1<<30)（公域也能订）', intents: BITS.GUILDS | BITS.PUBLIC_GUILD_MESSAGES }
  ]
  const results = []
  for (let i = 0; i < probes.length; i++) {
    const p = probes[i]
    if (i > 0) await sleep(6000)
    const r = await probe(url, token, p.intents)
    results.push({ ...p, r })
    if (r.ok) line(p.label + ' → READY（会话 ' + r.sessionId + '…）')
    else if (r.timeout) line(p.label + ' → 15 秒无响应（超时）')
    else if (r.invalidSession) line(p.label + ' → 平台回 INVALID_SESSION：这个订阅位不被接受')
    else line(p.label + ' → 拒绝：' + closeMeaning(r.code) + (r.reason ? '｜' + r.reason : ''))
  }
  line('')

  // ── REST 侧的旁证：官方写明「仅私域」的接口能不能调通 ──
  line('⑦ REST 旁证（官方标注「仅私域」的接口）')
  const restOf = async (name, p) => {
    try {
      const j = await qq.withBotCredential(cred, () => qq.apiGet(p))
      void j
      line('   ' + name + ' → 调用成功（私域特征）')
      return true
    } catch (e) {
      const m = String((e && e.message) || e)
      line('   ' + name + ' → 被拒：' + m.slice(0, 90))
      return false
    }
  }
  const gg = await qq.withBotCredential(cred, () => qq.getGuildList()).catch(() => ({ ok: false, data: [] }))
  const g0 = ((gg && gg.data) || [])[0] || null
  let restPrivate = 0
  if (!g0) {
    line('   没有可用频道（guild），REST 旁证跳过')
  } else {
    const gid = String(g0.id || g0.guild_id)
    const chans = await qq.withBotCredential(cred, () => qq.getChannelList(gid)).catch(() => ({ ok: false, data: [] }))
    const c0 = (((chans && chans.data) || [])[0]) || null
    if (await restOf('GET /guilds/{gid}/members?limit=1', '/guilds/' + gid + '/members?limit=1')) restPrivate++
    if (await restOf('GET /guilds/{gid}/roles', '/guilds/' + gid + '/roles')) restPrivate++
    if (c0 && await restOf('GET /channels/{cid}/online_nums', '/channels/' + String(c0.id) + '/online_nums')) restPrivate++
  }
  line('')

  const guard = results[0].r.ok
  const g9 = results[1].r
  const g12 = results[2].r
  const g30 = results[3].r
  line('──────── 判定 ────────')
  if (!guard) {
    line('基础握手都没成功 ⇒ 先修凭据/网络，这次判定无效。')
    process.exitCode = 1
    return
  }
  const privateByMsg = g9.ok === true
  const privateByDm = g12.ok === true
  const privateByRest = restPrivate > 0
  if (privateByMsg || privateByDm || privateByRest) {
    line('结论：【私域机器人】')
    const ev = []
    if (privateByMsg) ev.push('平台接受了 GUILD_MESSAGES(1<<9)')
    if (privateByDm) ev.push('平台接受了 DIRECT_MESSAGE(1<<12)')
    if (privateByRest) ev.push('「仅私域」的 REST 接口调通了 ' + restPrivate + ' 个')
    line('  证据：' + ev.join('；') + '。')
    line('  ⇒ 子频道全部消息都会下发；主动消息直接返回 Message，不进人工审核。')
  } else {
    line('结论：【公域机器人】')
    const ev = []
    if (!privateByMsg) ev.push('GUILD_MESSAGES(1<<9) 被拒')
    if (!privateByDm) ev.push('DIRECT_MESSAGE(1<<12) 被拒')
    if (!privateByRest) ev.push('「仅私域」的 REST 接口全部被拒')
    line('  证据：' + ev.join('；') + '。')
    line('  ⇒ 子频道里只有「@机器人」的消息（1<<30）会下发，普通发言收不到；')
    line('     频道主动消息会返回 304023 进人工审核，审核通过前频道里看不到。')
  }
  line('  参考：PUBLIC_GUILD_MESSAGES(1<<30) 握手 ' + (g30.ok ? '成功' : '失败') + '。')
  if (cfgBits && ((cfgBits & BITS.GUILD_MESSAGES) && !privateByMsg)) {
    line('  ⚠️ 库里配了 1<<9 但平台不接受 —— 网关每次 Identify 都带着这个位，')
    line('     可能整次 Identify 被拒（表现为「机器人没反应」）。先到「设置 → Intents」关掉它再「重连」。')
  }
  process.exitCode = 0
}

main()
  .then(() => process.exit(process.exitCode || 0))
  .catch(e => {
    line('脚本异常：' + String((e && e.stack) || e))
    process.exit(1)
  })
