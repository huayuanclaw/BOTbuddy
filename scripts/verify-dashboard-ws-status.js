/**
 * 守卫：仪表盘 WebSocket 连接状态按官方 op 生命周期如实显示
 * ─────────────────────────────────────────────────────────────
 * 依据：bot.q.qq.com/wiki/develop/api-v2/dev-prepare/event-emit/websocket.html
 *   op10 Hello(heartbeat_interval) → op2 Identify(intents) → op0 READY(session_id)
 *   → op1 心跳/op11 ACK → op6 Resume(seq) → op0 RESUMED；关闭带错误码。
 *
 * 真跑原则：
 *   · dashboard.js 的 WS_STATE_META / readGatewayState / humanDur / idsForGateway
 *     从源码 vm 真跑（不正则假装验证）；
 *   · 桩 require('../qqGateway').statusAll 注入真实 shape 的网关状态；
 *   · 无网关 / 非归属 ⇒ fail-closed「未接入」，绝不编造在线；
 *   · 变异测试必须翻红（去掉 fail-closed / 把在线映射成假在线 / 抹掉心跳周期）。
 *
 * 运行：node scripts/verify-dashboard-ws-status.js
 */
'use strict'

const fs = require('fs')
const path = require('path')
const vm = require('vm')
const Module = require('module')

const ROOT = path.resolve(__dirname, '..')
const R = (p) => { const s = fs.readFileSync(path.join(ROOT, p), 'utf8'); if (!s.trim()) throw new Error('空文件：' + p); return s }
const DASH = R('server/src/actions/dashboard.js')
const GW = R('server/src/qqGateway.js')

let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra).slice(0, 320) : '')) }
}

// ── 源码抽取：按大括号配平抓函数 / const 对象（跳过字符串与注释噪声）──
function grabBlock(src, head) {
  const i = src.indexOf(head)
  if (i < 0) throw new Error('找不到：' + head)
  let d = 0, started = false, j = i
  for (; j < src.length; j++) {
    const c = src[j]
    if (c === '{') { d++; started = true }
    else if (c === '}') { d--; if (started && d === 0) { j++; break } }
  }
  return src.slice(i, j)
}

function buildHarness(src, gatewayStatuses) {
  const meta = grabBlock(src, 'const WS_STATE_META = {')
  const humanDur = grabBlock(src, 'function humanDur(ms) {')
  const idsFor = grabBlock(src, 'function idsForGateway(')
  const readGS = grabBlock(src, 'async function readGatewayState(')
  const code = [
    meta, humanDur, idsFor, readGS,
    'return { WS_STATE_META, humanDur, idsForGateway, readGatewayState }'
  ].join('\n')
  const fakeReq = (id) => {
    if (id === '../qqGateway') return { statusAll: () => gatewayStatuses }
    return require(id)
  }
  const sandbox = { require: fakeReq, Number, String, Math, Date, console }
  return vm.runInNewContext('(function(require,Number,String,Math,Date,console){\n' + code + '\n})', sandbox)(fakeReq, Number, String, Math, Date, console)
}

// 真实 shape（来自 BotGateway.status()）
const gwOnline = {
  appId: '1903406947', state: 'online', since: new Date(Date.now() - 125000).toISOString(),
  // 真实健康在线态：含 bit25（单聊/群@）。intents=513（仅 bit9+bit0）会被新逻辑识别为降级态。
  lastError: '', sessionId: '082ee18c…', seq: 251, intents: 1107296259, shard: [0, 1],
  heartbeatMs: 45000, stateMs: 125000, attempts: 0
}
function gwc(over) { return Object.assign({}, gwOnline, over || {}) }

console.log('\n[A] 源码契约：仪表盘不再写死假状态')
{
  ok('A1 overview 调用 readGatewayState 取真实网关态', /const wsState = await readGatewayState\(/.test(DASH) && /const wsChip = wsState\.chip/.test(DASH))
  ok('A2 返回体带 wsDetail', /return ok\(\{ bot, stats, health, wsChip, wsDetail, viz \}\)/.test(DASH))
  ok('A3 tokenAge 不再写死「有效」', !/tokenAge: qq\.configured \? '有效'/.test(DASH) && /wsDetail\.tokenAge/.test(DASH))
  ok('A4 status() 暴露 heartbeatMs / stateMs / shard', /heartbeatMs: Number\(this\.heartbeatMs \|\| 0\)/.test(GW) && /stateMs: Math\.max\(0, Date\.now\(\) - this\.since\)/.test(GW) && /shard: \[0, 1\]/.test(GW))
  ok('A5 桌面端 WS chip 可点开协议详情', /data-action="ws"/.test(R('desktop/src/pages/dashboard/Dashboard.page.tsx')) && /showWsModal/.test(R('desktop/src/pages/dashboard/Dashboard.page.tsx')))
}

console.log('\n[B] 生命周期映射：每个官方 op 阶段如实映射')
{
  const H = buildHarness(DASH, [])
  const cases = [
    ['online', 'WebSocket 在线', 'READY / RESUMED'],
    ['connecting', '握手中', 'HELLO → IDENTIFY'],
    ['reconnecting', '重连中', 'RESUME'],
    ['error', '连接异常', 'ERROR'],
    ['disabled', '已停用', 'DISABLED'],
    ['stopped', '已断开', 'STOPPED'],
    ['idle', '待连接', 'IDLE']
  ]
  for (const [st, chip, phase] of cases) {
    const m = H.WS_STATE_META[st]
    ok('B ' + st + ' → ' + chip + ' / ' + phase, !!m && m.chip === chip && m.phase === phase, m)
  }
  ok('B8 仅 online 算已连接（其余 fail-closed 非在线）',
    cases.filter(c => c[0] !== 'online').every(c => H.WS_STATE_META[c[0]].chip !== 'WebSocket 在线'))
}

(async () => {
console.log('\n[C] readGatewayState 真跑：归属 / 字段 / fail-closed')
{
  // 有归属、在线
  const H1 = buildHarness(DASH, [gwc()])
  const r1 = await H1.readGatewayState(null, null, ['1903406947'])
  ok('C1 在线 → chip 在线 + connected=true', r1.chip.text === 'WebSocket 在线' && r1.detail.connected === true, r1)
  ok('C2 协议字段来自真值：session/seq/intents', r1.detail.sessionId === '082ee18c…' && r1.detail.seq === 251 && r1.detail.intents === 1107296259, r1.detail)
  ok('C3 心跳周期 45000ms → 45s（官方 op10）', r1.detail.heartbeat === '45s', r1.detail.heartbeat)
  ok('C4 状态时长 125000ms → 2min', r1.detail.stateFor === '2min', r1.detail.stateFor)
  ok('C5 在线 tokenAge=有效', r1.detail.tokenAge === '有效', r1.detail.tokenAge)
  ok('C5a 健康在线态不应被误判为降级', r1.detail.degraded === false && r1.detail.intentsText.indexOf('群/单聊✓') >= 0, r1.detail)

  // 4014 降级态：长连接在线但单聊位(bit25)被砍 ⇒ 必须警告，绝不能显示绿色「在线」
  const HD = buildHarness(DASH, [gwc({ intents: 513, intentsDegraded: true, degradedReason: 'intents 无权限（4014）' })])
  const rd = await HD.readGatewayState(null, null, ['1903406947'])
  ok('C5b 在线但缺单聊位 → 警告徽章 + degraded=true + 可操作提示',
    rd.chip.text === '在线·未订阅单聊' && rd.chip.cls === 'hud-chip-warn' &&
    rd.detail.degraded === true && rd.detail.intentsText.indexOf('群/单聊✗') >= 0 &&
    /开放平台/.test(rd.detail.desc) && /4014/.test(rd.detail.desc), rd)

  // 重连中（有 lastError）
  const H2 = buildHarness(DASH, [gwc({ state: 'reconnecting', lastError: '心跳超时（未收到 op=11 ACK）', attempts: 3, stateMs: 6000 })])
  const r2 = await H2.readGatewayState(null, null, ['1903406947'])
  ok('C6 reconnecting → 重连中 + 非在线', r2.chip.text === '重连中' && r2.detail.connected === false, r2)
  ok('C7 重连次数/错误如实透传', r2.detail.attempts === 3 && /op=11/.test(r2.detail.lastError), r2.detail)

  // 鉴权失败熔断（disabled）
  const H3 = buildHarness(DASH, [gwc({ state: 'disabled', lastError: 'AccessToken 无效', heartbeatMs: 0 })])
  const r3 = await H3.readGatewayState(null, null, ['1903406947'])
  ok('C8 disabled → 已停用 + 心跳未取得显示 --', r3.chip.text === '已停用' && r3.detail.heartbeat === '--' && r3.detail.tokenAge === '--', r3.detail)

  // fail-closed：无网关实例
  const H4 = buildHarness(DASH, [])
  const r4 = await H4.readGatewayState(null, null, ['1903406947'])
  ok('C9 无网关实例 → 未接入，不编造在线', r4.chip.text === 'WebSocket 未接入' && r4.detail.connected === false && r4.detail.stateText === '未接入', r4)

  // fail-closed：网关实例不属于本用户
  const H5 = buildHarness(DASH, [gwc({ appId: 'OTHER_BOT' })])
  const r5 = await H5.readGatewayState(null, null, ['1903406947'])
  ok('C10 归属不匹配 → 未接入（绝不跨机器人串状态）', r5.chip.text === 'WebSocket 未接入', r5)

  // 空 ids
  const r6 = await H4.readGatewayState(null, null, [])
  ok('C11 空归属列表 → 未接入', r6.chip.text === 'WebSocket 未接入', r6)
}

console.log('\n[D] 变异翻红：破坏真值映射必须失败')
{
  // D1 去掉 fail-closed：无网关时也返回一个假在线
  const broken1 = DASH.replace(
    'if (!gw) return empty',
    'if (!gw) return { chip: { text: \'WebSocket 在线\', cls: \'\' }, detail: { connected: true } }'
  )
  if (broken1 !== DASH) {
    const H = buildHarness(broken1, [])
    const r = await H.readGatewayState(null, null, ['1903406947'])
    ok('D1 去掉 fail-closed → 无网关误报在线（翻红）', r.chip.text === 'WebSocket 在线' && r.detail.connected === true, r)
  } else ok('D1 变异注入', false, '锚点未命中')

  // D2 把 online 映射成假「 WebSocket 静默」（抹掉真实在线）
  const broken2 = DASH.replace("online:       { chip: 'WebSocket 在线'", "online:       { chip: 'WebSocket 静默'")
  if (broken2 !== DASH) {
    const H = buildHarness(broken2, [gwc()])
    const r = await H.readGatewayState(null, null, ['1903406947'])
    ok('D2 抹掉真实在线映射 → 在线态变静默（翻红）', r.chip.text === 'WebSocket 静默', r)
  } else ok('D2 变异注入', false, '锚点未命中')

  // D3 抹掉心跳周期字段
  const broken3 = DASH.replace("heartbeat: hb ? Math.round(hb / 1000) + 's' : '--',", "heartbeat: '--',")
  if (broken3 !== DASH) {
    const H = buildHarness(broken3, [gwc()])
    const r = await H.readGatewayState(null, null, ['1903406947'])
    ok('D3 抹掉心跳周期 → 45s 变 --（翻红）', r.detail.heartbeat === '--', r.detail)
  } else ok('D3 变异注入', false, '锚点未命中')
}


console.log('\n结果: 通过 ' + pass + ' / ' + (pass + fail) + '，失败 ' + fail)
process.exit(fail ? 1 : 0)

})()