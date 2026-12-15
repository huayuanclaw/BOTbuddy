// 出站 WebSocket 连通性探针（只读诊断，不碰任何业务集合 / 不写库 / 不接凭据）
// ---------------------------------------------------------------------------
// 用途：判断「发布沙箱」能否承载 QQ 机器人的 WebSocket 事件网关长连接。
//
// 为什么单独做它：
//   机器人「在线」= 有一个进程用它的 AppID/AppSecret 连着 QQ 的 wss 网关并维持心跳
//   （qqGateway.js）。云端发布包为安全默认 GATEWAY_OFF=1，从不建连。要判断云端能否
//   真的承载这条长连接，必须先在**沙箱内**实测：
//     ① Node 运行时的 WebSocket 实现可用（全局 WebSocket 或 ws 包）；
//     ② 能连到真实 QQ 网关 wss://api.sgroup.qq.com/websocket/ 并完成握手（收到 op10 Hello）；
//     ③ 连接能保持 N 秒并定时发心跳不被平台回收（serverless 沙箱的关键失败点）。
//
// 探针分层（每层独立计时，任一层失败不阻断其它层，便于定位卡点）：
//   A. runtime  —— WebSocket 构造器是否可用、来源（global / ws 包）
//   B. qq-open  —— 连真实 QQ 网关，看是否收到首帧 Hello（判断 TCP/TLS/握手可达）
//   C. qq-hold  —— 在该连接上保持 holdMs 毫秒并定时发心跳 op1，看是否被中途断开
//   D. echo     —— 公共 echo 服务作辅助参照（部分网络不可达，不参与结论判定）
//
// 铁律：
//   1. 全程只用公开地址，不读取任何机器人凭据 / token / secret；
//   2. 不写任何数据库集合、不落盘、不改运行时状态；
//   3. 严格总超时（<= 20s），避免拖垮单端口 HTTP 服务；
//   4. 不发 Identify（不发凭据）；只发心跳 op1 保活，不订阅任何事件、不收发业务消息。

const TIMEOUT_MS = 18000
const ECHO_URL = 'wss://echo.websocket.events'
const QQ_GATEWAY_URL = 'wss://api.sgroup.qq.com/websocket/'

function wsCtor() {
  if (typeof WebSocket === 'function') return { Ctor: WebSocket, source: 'global' }
  try { return { Ctor: require('ws'), source: 'ws-package' } } catch (e) {
    return { Ctor: null, source: 'none', error: String((e && e.message) || e) }
  }
}

function classify(err) {
  const s = String((err && err.message) || err || '')
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(s)) return 'DNS_FAIL'
  if (/ECONNREFUSED/i.test(s)) return 'CONN_REFUSED'
  if (/ETIMEDOUT|timeout/i.test(s)) return 'TIMEOUT'
  if (/certificate|self[- ]signed|TLS|SSL/i.test(s)) return 'TLS_FAIL'
  if (/403|401|upgrade|unexpected response/i.test(s)) return 'HANDSHAKE_REJECT'
  return 'SOCKET_ERROR'
}

// 连接测试：等待 open / 首帧；可选保持 holdMs 并定时发心跳；可选 echo 往返。
// global WebSocket 与 ws 包事件名一致（onopen/onmessage/onclose/onerror）。
function probeOnce(url, opts) {
  const o = opts || {}
  return new Promise((resolve) => {
    const r = wsCtor()
    if (!r.Ctor) return resolve({ ok: false, source: r.source, stage: 'runtime', code: 'NO_WEBSOCKET', ms: 0 })
    const t0 = Date.now()
    let ws
    try { ws = new r.Ctor(url) } catch (e) {
      return resolve({ ok: false, source: r.source, stage: 'construct', code: classify(e), ms: Date.now() - t0 })
    }
    let opened = false
    let echo = false
    let gotFirstFrame = false
    let settled = false
    let holdTimer = null
    let beatTimer = null
    const hardTimer = setTimeout(() => finish(false, 'HARD_TIMEOUT', 'timeout'), o.total || TIMEOUT_MS)

    function finish(ok, code, stage, extra) {
      if (settled) return
      settled = true
      clearTimeout(hardTimer)
      if (holdTimer) clearTimeout(holdTimer)
      if (beatTimer) clearInterval(beatTimer)
      const out = {
        ok: !!ok, source: r.source, stage: stage || (ok ? 'done' : 'unknown'),
        code: code || (ok ? 'OK' : 'UNKNOWN'),
        ms: Date.now() - t0,
        opened, firstFrame: gotFirstFrame,
        echo: o.wantEcho ? echo : undefined,
        beats: o.holdMs ? out_beats : undefined
      }
      try { ws.close() } catch (e) {}
      resolve(Object.assign(out, extra || {}))
    }
    let out_beats = 0

    try {
      ws.onopen = () => {
        opened = true
        if (o.wantEcho && ws.send) {
          try { ws.send('wb-probe-' + Date.now()) } catch (e) {}
        }
        if (o.holdMs) {
          // 心跳：QQ 网关未 Identify 时发 op1 保活（d 为 null）。仅保活，不代表上线。
          if (o.heartbeat) {
            beatTimer = setInterval(() => {
              try { ws.send(JSON.stringify({ op: 1, d: null })); out_beats++ } catch (e) {}
            }, 2000)
          }
          holdTimer = setTimeout(() => finish(true, 'OK', 'hold'), o.holdMs)
        } else if (!o.wantEcho && !o.wantFirstFrame) {
          finish(true, 'OK', 'open')
        }
      }
      ws.onmessage = (ev) => {
        if (!gotFirstFrame) gotFirstFrame = true
        const data = (ev && ev.data !== undefined) ? ev.data : ev
        if (o.wantEcho && typeof data === 'string' && data.indexOf('wb-probe-') === 0) {
          echo = true
          if (!o.holdMs) finish(true, 'OK', 'echo')
        } else if (o.wantFirstFrame && !o.holdMs) {
          finish(true, 'OK', 'first-frame')
        }
      }
      ws.onerror = (ev) => {
        if (settled) return
        finish(false, classify(ev && (ev.error || ev.message || ev)), 'socket')
      }
      ws.onclose = (ev) => {
        if (settled) return
        finish(false, opened ? 'EARLY_CLOSE' : 'CLOSED_BEFORE_OPEN', opened ? 'hold' : 'handshake')
      }
    } catch (e) {
      finish(false, classify(e), 'bind')
    }
  })
}

// 总入口：跑完整分层，整体受总超时保护。
async function probe(opts) {
  const o = opts || {}
  const holdMs = Math.min(Math.max(Number(o.holdMs) || 5000, 500), 12000)
  const startedAt = new Date().toISOString()
  const rt = wsCtor()
  const runtime = {
    ok: !!rt.Ctor,
    source: rt.source,
    node: process.version,
    hasGlobal: typeof WebSocket === 'function'
  }

  // B. QQ 网关握手：只判断可达，不保持（保持交给下一层，避免两连接叠加超时）。
  const qqOpen = await probeOnce(QQ_GATEWAY_URL, { wantFirstFrame: true, total: 6000 })

  // C. QQ 网关长连接保持：真实目标 + 心跳，是「云端能否承载机器人」的硬证据。
  const qqHold = await probeOnce(QQ_GATEWAY_URL, {
    wantFirstFrame: true, holdMs, heartbeat: true, total: Math.min(TIMEOUT_MS - 1000, holdMs + 6000)
  })

  // D. 公共 echo 辅助参照（不可达不影响结论）。
  const echo = await probeOnce(ECHO_URL, { wantEcho: true, total: 5000 })

  const verdict = {
    websocketAvailable: !!rt.Ctor,
    qqHandshake: !!(qqOpen.ok && (qqOpen.firstFrame || qqOpen.opened)),
    qqLongHold: !!(qqHold.ok && qqHold.stage === 'hold' && qqHold.opened),
    echoReachable: !!(echo.ok && echo.echo),
    // 结论只看真实 QQ 网关：能握手 + 能保持心跳 N 秒 ⇒ 云端具备承载条件。
    cloudGatewayFeasible: !!(rt.Ctor && qqOpen.ok && qqHold.ok && qqHold.stage === 'hold' && qqHold.opened)
  }

  return {
    ok: true,
    note: '只读诊断：未使用任何机器人凭据、未发送 Identify、未订阅事件、未写数据；心跳仅用于保活，不代表机器人上线。',
    startedAt,
    holdMs,
    runtime,
    layers: { qqOpen, qqHold, echo },
    verdict,
    hint: verdict.cloudGatewayFeasible
      ? '沙箱能连到真实 QQ 网关并保持长连接：具备承载条件。机器人上线仍需绑定真实 AppID/AppSecret 并开启网关。'
      : verdict.qqHandshake
        ? '沙箱能握手但保持不住长连接（典型 serverless 回收）：机器人长连接应放本机桌面端，云端只做管理面板。'
        : '沙箱连不到 QQ 网关：机器人长连接必须放本机桌面端，云端只做管理面板。'
  }
}

module.exports = { probe, probeOnce, ECHO_URL, QQ_GATEWAY_URL }
