// QQ 机器人 v2 WebSocket 网关客户端（官方：event-emit.html + opcode.html）
//
// 为什么必须有它：
//   桌面端跑在用户电脑上，没有公网 HTTPS 域名，QQ 平台的 webhook 回调永远打不进来。
//   官方明确支持两种接入方式（webhook / websocket），WebSocket 是**出站连接**——
//   只要本机能上外网就能收事件，不需要公网 IP、不需要备案域名、不需要反代。
//   在此之前程序只有 webhook，所以「发消息给机器人」永远不会被处理：
//   表现就是 QQ 里一直显示「…」然后什么都没有。
//
// 严格按官方 OpCode 实现：
//   op 10 Hello（下发 heartbeat_interval）
//   op  2 Identify（token 必须 "QQBot {AccessToken}"，intents 位或，shard 必填）
//   op  1 Heartbeat（d = 收到的最新 s，首帧为 null）+ op 11 ACK
//   op  6 Resume（session_id + seq，断线补发遗漏事件）
//   op  7 Reconnect / op 9 Invalid Session / op 0 Dispatch
//   op 12 是 webhook 的回包，WS 模式不用
const qq = require('./qqClient')
// 官方「单聊消息接收开启 / 关闭」事件（C2C_MSG_RECEIVE / C2C_MSG_REJECT，Intent 1<<25）。
// WS 网关没有 webhook_events 原始行，必须在这里同样写进 c2c_msg_prefs，
// 否则桌面端（唯一能收事件的链路是 WS）永远看不到用户在 QQ 里的开关操作。
const c2cMsgPref = require('./c2cMsgPref')
const eventFields = require('./eventFields')
const replyEngine = require('./replyEngine')
const aiService = require('./aiService')
// P8：小程序同款文案/按钮目录（221 条命令 + 67 套键盘 + 4 级模板优先级）、
// 按钮点击响应、官方键盘构造、群工具触发命令。原 replyEngine 保留为最后一级兜底。
const replyCatalog = require('./replyCatalog')
const interactionEngine = require('./interactionEngine')
const keyboardLib = require('./keyboard')
// 「菜单 种植」→ 选地块 → 选花卉 → 本机播种（对齐小程序 webhook 的 _ggPlantGuide / _ggSeedSelect 契约）
const gardenPlant = require('./gardenPlant')
// 关联小程序停运后，由软件自身生成并维护的底层运行数据（种子目录 / 花园状态 /
// 天气 / 养护 / 模板变量）。发送前统一渲染，commandDefs 的模板与键盘一字不改。
const localRuntime = require('./localRuntime')
// 统一内容维护：/content 页保存的内容按 bot 实时读库，注入本次回复的渲染上下文。
const contentStore = require('./contentStore')
// 同城助手定位：高德 Key 真地理编码 + 本机位置持久化（对齐 webhook _communityLocate）
const communityLoc = require('./communityLoc')
// 同城助手附近搜索：外卖/便民/导航/今天吃什么 → 高德 POI 真链路（对齐云端 _communityPoi）
const communityPoi = require('./communityPoi')
// 百度识图：按当前机器人的 service_keys 真调 baidu image-classify。
// 之前纯图片消息在下面第 436 行被 if (!content) return 直接丢掉，
// 密钥虽已配置却永远没有消费方，用户看到的就是「百度识图不能识别」。
const baiduVision = require('./baiduVision')
// 「历史上的今天」真实数据源：60s 聚合接口（免 key、免 AI），与云端同源。
// 点该按钮（data=历史，enter=true 会同时发文本「历史」）必须显示真实历史事件，
// 不能被真心话抽题历史别名劫持、更不能显示「请检查 AI 配置」的误导兜底。
const historyToday = require('./historyToday')
// 群号自助绑定：官方接口/事件都不返回群号（group_id 就是 32 位 openid），
// 群头像只能按群号拼 CDN ⇒ 由群里发「绑定群号 123456789」一次性告诉平台。
const groupNumberBind = require('./groupNumberBind')
// 机器人养成（宠物）状态卡：带彩色进度条的真数据卡
const petCard = require('./petCard')
const pointsReply = require('./pointsReply')
// 点歌交互卡：真搜索 → 候选序号按钮 → 点序号入队 → 队列 / 切歌 / 取消 / 榜单
const songCard = require('./songCard')
// QQ 端自主订阅中心：群/私聊都能自助订阅，数据走 subscribe/bot_* 与软件端同源
const qqSubscribe = require('./qqSubscribe')
// QQ 端自主定时任务向导：群/私聊都能自助配置，数据走 task/bot_* 与软件端同源
const qqTaskPush = require('./qqTaskPush')
const actions = require('./actions')
// 文件夹插件 QQ 消息桥接：只有插件自己 claim() 认领的菜名等消息才接管，
// 其余一律放行给 AI / 兜底菜单。启用状态与插件中心共用同一份双键真值。
const pluginMessage = require('./pluginMessage')
// 群事件登记 / @ 前缀清洗 / 入站诊断：QQ 官方没有群列表 API，群只能从事件里学。
const groupRegistry = require('./groupRegistry')
// 频道（子频道）入站契约：@ 前缀清洗 / 正文净化 / embed 卡片 / 被动回复 msg_id 校验。
// 频道与群/单聊是三套不同端点与字段，全部收敛在这个模块里，网关只做分流。
const channelReply = require('./channelReply')
// 频道私信发送（POST /dms/{guild_id}/messages）唯一实现在 channelApi 里，
// 这里只调用、不重复拼路径，避免两处契约漂移。
const channelApi = require('./channelApi')

const OP = {
  DISPATCH: 0, HEARTBEAT: 1, IDENTIFY: 2, RESUME: 6, RECONNECT: 7,
  INVALID_SESSION: 9, HELLO: 10, HEARTBEAT_ACK: 11
}

// 平台配置类错误：重试永远不会自己变好（要改开放平台配置 / 换 AppSecret / 发布机器人 /
// 加 IP 白名单）。逐字对应 qqClient.js 的 ERR_HINTS（100007 / 100016 / 11298）与
// restart() 的「机器人不存在」。命中即熔断，避免每 60s 拉一次 token 并写一条日志。
// 2026-11-13 实测：backend.log 累积 24092 行，其中 16781 行是这两类重复错误。
const PERMANENT_ERRORS = [
  '机器人未上线/被停用',          // 100007：未完成发布 / 被停用
  'App ID 或 App Secret 不正确',  // 100016：secret 重置后旧值失效
  'IP 白名单',                    // 11298：本机公网 IP 未加白
  '机器人不存在或没有 AppSecret'
]
function isPermanentError(msg) {
  const s = String(msg || '')
  return PERMANENT_ERRORS.some(k => s.indexOf(k) >= 0)
}

// 官方 Intents 位定义（只列本程序用得到的）
const INTENT_BITS = {
  GUILDS: 1 << 0,
  GUILD_MEMBERS: 1 << 1,
  GUILD_MESSAGES: 1 << 9,
  DIRECT_MESSAGE: 1 << 12,
  GROUP_AND_C2C_EVENT: 1 << 25,   // C2C_MESSAGE_CREATE / GROUP_AT_MESSAGE_CREATE 等
  PUBLIC_GUILD_MESSAGES: 1 << 30
}

// 默认订阅：频道基础 + 公域@消息 + 群/单聊事件。
// 官方说明 GUILDS / PUBLIC_GUILD_MESSAGES / GUILD_MEMBERS 是默认有权限的基础事件，
// GROUP_AND_C2C_EVENT 需要机器人具备群/单聊能力；若平台回 4014，会自动降级重连并如实记原因。
const DEFAULT_INTENTS =
  INTENT_BITS.GUILDS | INTENT_BITS.GUILD_MEMBERS |
  INTENT_BITS.PUBLIC_GUILD_MESSAGES | INTENT_BITS.GROUP_AND_C2C_EVENT

// 4014 降级阶梯：先砍「需官方单独审批的高权限位」再重试，仍被拒才砍单聊/群@位。
// 高权限位（频道全部消息 bit9 / 频道私信 bit12）——官方要私域资质或单独开通，普通机器人带上它们
// 会让整次 Identify 被 4014 拒绝，连本该有权限的单聊位（bit25）也一起失效。实测：只砍这两位保留
// bit25 即可稳定 online（intents=1107296259），单聊/群@照常收发。
const PRIVILEGED_BITS = INTENT_BITS.GUILD_MESSAGES | INTENT_BITS.DIRECT_MESSAGE
// 无权限时的最终兜底集合（只保留官方默认开放的三类）——连单聊位都不给时才会到这里。
const SAFE_INTENTS = INTENT_BITS.GUILDS | INTENT_BITS.GUILD_MEMBERS | INTENT_BITS.PUBLIC_GUILD_MESSAGES

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function log(tag, msg) {
  console.log('[gateway ' + tag + '] ' + msg)
}

// QQ 返回的 url 有时不带协议尾巴，统一补成可直接连的 wss 地址
function normalizeUrl(u) {
  let url = String(u || '').trim()
  if (!url) throw new Error('网关地址为空（/gateway/bot 未返回 url）')
  if (!/^wss?:\/\//i.test(url)) url = 'wss://' + url
  url = url.replace(/\/+$/, '')
  return url + '/'
}

// 网关连接实例：一台机器人一个连接（官方 shard 机制这里用 [0,1]，单连接即全量）
class BotGateway {
  constructor(opts) {
    this.appId = String(opts.appId)
    this.secret = String(opts.secret)
    this.db = opts.db
    const fullIntents = Number(opts.intents || DEFAULT_INTENTS)
    // 首连就剔除高权限位：它们需官方单独审批，带上会让整次 Identify 被 4014 拒，
    // 连本该可用的单聊/群@也一起失效。需要时用「事件订阅」显式开启可再放开（见下方 _privilegedOk）。
    this._privilegedOk = !!opts.allowPrivileged   // 显式声明已获官方审批才保留 bit9/bit12
    this.desiredIntents = fullIntents             // 配置层期望值（供 UI/对照，不随降级改）
    this.intents = this._privilegedOk ? fullIntents : (fullIntents & ~PRIVILEGED_BITS)
    this.intentsDegraded = false                  // 是否被平台 4013/4014 强制降级
    this.degradedReason = ''
    this._intentsOverride = null
    this._socketFactory = opts.socketFactory || ((url) => new WebSocket(url))
    this._token = opts.getToken || (() => qq.getAppToken({ appId: this.appId, secret: this.secret }))
    this._gatewayUrl = opts.getGatewayUrl || (() => qq.withBotCredential(this._cred(), () => qq.apiGet('/gateway/bot')))
    this._send = opts.send || ((payload) => this._sendViaQQ(payload))
    this._onEvent = opts.onEvent || ((t, d, id) => handleIncoming(this.db, this._cred(), t, d, id))

    this.ws = null
    this.sessionId = ''
    this.lastSeq = null
    this.heartbeatMs = 0
    this.state = 'idle'
    this.since = Date.now()
    this.lastError = ''
    this.attempts = 0
    this._stopped = true
    this._lastLoggedError = ''   // 连续相同错误只打一次日志，避免每 60s 刷屏
    this._seen = new Map()   // 事件去重（resume 会补发）
  }

  _cred() {
    return { appId: this.appId, secret: this.secret, environment: 'production', source: 'bot' }
  }

  status() {
    return {
      appId: this.appId,
      state: this.state,
      since: new Date(this.since).toISOString(),
      lastError: this.lastError,
      sessionId: this.sessionId ? (this.sessionId.slice(0, 8) + '…') : '',
      seq: this.lastSeq,
      intents: this.intents,
      desiredIntents: this.desiredIntents,
      intentsDegraded: !!this.intentsDegraded,
      degradedReason: String(this.degradedReason || ''),
      shard: [0, 1],
      // 官方文档 op=10 Hello 下发的 heartbeat_interval（毫秒）；0 表示还没收到 Hello。
      heartbeatMs: Number(this.heartbeatMs || 0),
      // 当前状态已持续的毫秒数（前端显示"在线时长/重连已等待"），由 since 真实推导，不落库。
      stateMs: Math.max(0, Date.now() - this.since),
      attempts: this.attempts
    }
  }

  _setState(s, err) {
    this.state = s
    this.since = Date.now()
    if (err !== undefined) this.lastError = String(err || '')
  }

  start() {
    if (!this._stopped) return this
    this._stopped = false
    this._run()
    return this
  }

  stop() {
    this._stopped = true
    this._setState('stopped')
    try { this.ws && this.ws.close() } catch (e) {}
  }

  async _run() {
    while (!this._stopped) {
      let url = ''
      try {
        this._setState('connecting', '')
        const info = (await this._gatewayUrl()) || {}
        url = normalizeUrl(info.url)
        const token = await this._token()
        if (this._stopped) break
        await this._session(url, token)
      } catch (e) {
        this.lastError = String((e && e.message) || e)
        this._setState('error', this.lastError)
        // 日志去重：旧逻辑每次重试都打一条，永久性错误以 60s 间隔无限重连会把
        // backend.log 刷成几万行、把真正的网络故障埋掉。错误文案变化时才重新记一条。
        if (this.lastError !== this._lastLoggedError) {
          log(this.appId, '连接失败：' + this.lastError)
          this._lastLoggedError = this.lastError
        }
        // 配置/平台侧错误重试无意义 ⇒ 熔断退出重连循环。
        // 恢复路径：修正配置后在界面点「重连」（restart 会重建实例），或重启后端。
        if (isPermanentError(this.lastError)) {
          this._stopped = true
          this._setState('disabled', this.lastError)
          log(this.appId, '已停止自动重连：' + this.lastError + '（修正配置后点「重连」或重启后端）')
          break
        }
      }
      if (this._stopped) break
      // 退避：3s 起，翻倍，上限 60s；成功 READY 后清零
      this.attempts = Math.min(this.attempts + 1, 6)
      const wait = Math.min(3000 * Math.pow(2, this.attempts - 1), 60000)
      this._setState('reconnecting', this.lastError)
      await sleep(wait)
    }
  }

  // 建立一条连接，直到它关闭为止（resolve 后由 _run 决定是否重连）
  _session(url, token) {
    return new Promise((resolve) => {
      let ws
      try { ws = this._socketFactory(url) } catch (e) {
        this.lastError = String((e && e.message) || e)
        return resolve()
      }
      this.ws = ws
      let hbTimer = null
      let acked = true
      let settled = false
      const done = () => { if (settled) return; settled = true; clearInterval(hbTimer); resolve() }

      const send = (obj) => {
        try { ws.send(JSON.stringify(obj)) } catch (e) { /* 关闭中发送失败属正常 */ }
      }

      const heartbeat = () => {
        if (!acked) {
          // 两轮没收到 ACK ⇒ 僵尸连接（NAT 超时常见），必须主动断开重连
          this.lastError = '心跳超时（未收到 op=11 ACK），主动重连'
          try { ws.close() } catch (e) {}
          return
        }
        acked = false
        send({ op: OP.HEARTBEAT, d: this.lastSeq === null ? null : this.lastSeq })
      }

      const identify = () => {
        send({
          op: OP.IDENTIFY,
          d: {
            token: 'QQBot ' + token,
            intents: this.intents,
            shard: [0, 1],
            properties: { $os: 'windows', $browser: 'botbuddy', $device: 'desktop' }
          }
        })
      }

      const resume = () => {
        send({ op: OP.RESUME, d: { token: 'QQBot ' + token, session_id: this.sessionId, seq: this.lastSeq } })
      }

      const onPayload = async (ev) => {
        let p = ev && ev.data !== undefined ? ev.data : ev
        if (typeof p === 'string') { try { p = JSON.parse(p) } catch (e) { return } }
        if (!p || typeof p !== 'object') return

        if (p.op === OP.HELLO) {
          this.heartbeatMs = Number((p.d && p.d.heartbeat_interval) || 41250)
          hbTimer = setInterval(heartbeat, Math.max(1000, this.heartbeatMs))
          // 有 session 就续连（官方：断线重连不需要重新 Identify）
          if (this.sessionId && this.lastSeq !== null) resume()
          else identify()
          return
        }

        if (p.op === OP.HEARTBEAT_ACK) { acked = true; return }
        if (p.op === OP.HEARTBEAT) { send({ op: OP.HEARTBEAT, d: this.lastSeq }); return }
        if (p.op === OP.RECONNECT) {
          this.lastError = '平台下发 op=7 要求重连'
          try { ws.close() } catch (e) {}
          return
        }
        if (p.op === OP.INVALID_SESSION) {
          // token/intents/session 有错 ⇒ 清掉会话，重新 Identify
          this.sessionId = ''
          this.lastSeq = null
          this.lastError = 'op=9 会话无效，重新鉴权'
          try { ws.close() } catch (e) {}
          return
        }
        if (p.op !== OP.DISPATCH) return

        if (typeof p.s === 'number') this.lastSeq = p.s
        const t = String(p.t || '')
        if (t === 'READY') {
          this.sessionId = String((p.d && p.d.session_id) || '')
          this.attempts = 0
          this._setState('online', '')
          log(this.appId, '已上线（session=' + this.sessionId.slice(0, 8) + '…，intents=' + this.intents + '）')
          return
        }
        if (t === 'RESUMED') {
          this._setState('online', '')
          log(this.appId, '已恢复会话，补发事件完成')
          return
        }
        // 业务事件：去重后分发（resume 会补发同一批事件）
        const id = String(p.id || '')
        if (id) {
          const now = Date.now()
          if (this._seen.has(id)) return
          this._seen.set(id, now)
          if (this._seen.size > 800) {
            for (const [k, v] of this._seen) { if (now - v > 10 * 60 * 1000) this._seen.delete(k) }
          }
        }
        // 每个业务事件都留一行脚印：频道/私信事件到底有没有下发、
        // 平台给的是哪个事件名，是「没回复」类问题唯一能自证的证据。
        // 覆盖 C2C / 群 / 频道 / 私信 / 未接入的未知类型。
        if (t !== 'READY' && t !== 'RESUMED') {
          const dd = p.d || {}
          log(this.appId, '← ' + t
            + (dd.channel_id ? ' channel=' + String(dd.channel_id) : '')
            + (dd.guild_id ? ' guild=' + String(dd.guild_id) : '')
            + (dd.id ? ' msg=' + String(dd.id).slice(-6) : ''))
        }
        try { await this._onEvent(t, p.d || {}, String(p.id || '')) } catch (e) {
          log(this.appId, '事件处理异常 ' + t + '：' + ((e && e.message) || e))
        }
      }

      ws.addEventListener('message', onPayload)
      ws.addEventListener('error', () => { /* 由 close 统一收尾 */ })
      ws.addEventListener('close', (ev) => {
        clearInterval(hbTimer)
        const code = ev && ev.code
        if (code) {
          if (code === 4004) {
            this.lastError = '鉴权失败（4004）：AccessToken 无效 ⇒ 检查 AppID/AppSecret'
            this.sessionId = ''; this.lastSeq = null
          } else if (code === 4013 || code === 4014) {
            // 请求了无权限的 intents ⇒ 官方直接关连接。分层降级，尽量保住单聊/群@位：
            //   第 1 级：砍高权限位（bit9/bit12），保留 bit25 —— 绝大多数机器人到这级就好了；
            //   第 2 级：连 bit25 都不给，砍到 SAFE_INTENTS（此时真的收不到私聊/群@，必须告警）。
            const afterPrivileged = this.intents & ~PRIVILEGED_BITS
            if (this.intents !== afterPrivileged) {
              this.intents = afterPrivileged
              this._privilegedOk = false
              this.lastError = 'intents 无权限（' + code + '）：已关闭需审批的「频道全部消息/频道私信」权限再重连'
              this.degradedReason = this.lastError
              this.intentsDegraded = true
              log(this.appId, this.lastError + '，intents=' + this.intents)
            } else {
              this.intents = this.intents & SAFE_INTENTS
              this.lastError = 'intents 无权限（' + code + '）：平台未向该应用开放单聊/群聊事件，将收不到私聊与群@消息'
              this.degradedReason = this.lastError
              this.intentsDegraded = true
              log(this.appId, this.lastError + '，intents=' + this.intents)
            }
            this.sessionId = ''; this.lastSeq = null
          } else if (code === 4006 || code === 4007 || code === 4008 || code === 4009) {
            this.lastError = '会话失效（' + code + '），将重新鉴权'
            this.sessionId = ''; this.lastSeq = null
          }
        }
        this.ws = null
        done()
      })
    })
  }

  // 默认发送实现：走 qqClient（凭据绑定在本机器人的 ALS 上下文里）
  _sendViaQQ(payload) {
    return qq.withBotCredential(this._cred(), async () => {
      if (payload.kind === 'c2c') {
        return qq.sendC2cMessage(payload.openid, payload.content, 'text', null, payload.msgId)
      }
      return qq.sendGroupMessage(payload.groupOpenid, payload.content, 0, payload.msgId)
    })
  }
}

// ── 单聊页数据镜像 ──
// 「单聊」页读的是 c2c_history（{ownerUserId, botAppId} 双键隔离），而网关落的是
// c2c_messages（按 appId 的原始事件流）。只写后者 ⇒ QQ 里已经聊起来了，
// 桌面端「最近用户 / 收件箱 / 发送历史」三块却全是空的，看起来像「收发没通」。
// 这里把每条入/出站消息同时镜像进 c2c_history，字段口径与 c2c/send 落库完全一致
// （botAppId 取 bot.botAppId || bot.appId，与 authUser 给 user.botAppId 的算法一致）。
const _histScope = new Map()   // appId -> { uid, botAppId, at }

async function historyScope(db, appId) {
  const key = String(appId)
  const hit = _histScope.get(key)
  if (hit && Date.now() - hit.at < 30000) return hit
  let row = null
  try { row = await db.collection('user_bots').findOne({ appId: key }) } catch (e) { /* 查不到就按无主处理 */ }
  const scope = row
    ? { uid: String(row.ownerUserId || ''), botAppId: String(row.botAppId || row.appId || key), at: Date.now() }
    : { uid: '', botAppId: '', at: Date.now() }
  _histScope.set(key, scope)
  return scope
}

async function mirrorC2cHistory(db, cred, rec) {
  try {
    const s = await historyScope(db, cred.appId)
    if (!s.uid) return                      // 没有归属就不写：绝不落一条无主记录（否则全站可见）
    if (rec.srcId) {
      const dup = await db.collection('c2c_history').findOne({
        ownerUserId: s.uid, botAppId: s.botAppId, srcMsgId: rec.srcId
      }).catch(() => null)
      if (dup) return                       // 同一平台消息只镜像一次（断线重放/回填脚本都会命中这里）
    }
    const now = new Date()
    const id = 'h_' + now.getTime().toString(36) + Math.random().toString(36).slice(2, 5)
    const doc = {
      _id: id, id,
      ownerUserId: s.uid, botAppId: s.botAppId,
      direction: rec.direction,
      msgType: rec.imageUrl ? 'image' : (rec.msgType || 'text'),
      content: rec.content,
      // 内联键盘随消息一起留档：QQ 里这条回复下方有一排按钮，桌面端要按同一条记录渲染出来，
      // 否则「同一条回复在两端长得不一样」（用户截图对比的就是这个）。
      // 只存官方结构原样，不存渲染结果；老记录没有这个字段 ⇒ 前端按空数组处理。
      keyboard: rec.keyboard || null,
      imageUrl: rec.imageUrl || '',
      nickname: rec.nickname || '',
      // 官方 11-16 新增：事件作者头像 / 跨应用统一标识（真值来自平台，缺失留空）
      avatar: eventFields.safeAvatarUrl(rec.avatar),
      unionOpenid: String(rec.unionOpenid || ''),
      // 幂等键：同一个平台 msgId 只镜像一次（回填脚本与新消息共用这条判据，不会重复）
      srcMsgId: rec.srcId || '',
      _createTime: now
    }
    if (rec.direction === 'in') {
      doc.fromOpenid = rec.openid
      doc.receiveTime = now.toISOString()
      doc.status = 'received'
    } else {
      doc.targetOpenid = rec.openid
      doc.sendTime = now.toISOString()
      doc.status = rec.ok ? 'sent' : 'failed'
      doc.messageId = rec.messageId || ''
      doc.recallableUntil = new Date(now.getTime() + 120000)
    }
    await db.collection('c2c_history').insertOne(doc)

    // 昵称沿用：历史事件可能没带昵称；11-16 起官方已下发 author.username/avatar，
    // 但旧记录仍可从同一个人之前学到的真名补齐，不让列表退回「QQ用户·尾4位」。
    if (rec.direction === 'in' && !doc.nickname) {
      const known = await db.collection('c2c_history').findOne({
        ownerUserId: s.uid, botAppId: s.botAppId, nickname: { $ne: '' },
        $or: [{ fromOpenid: rec.openid }, { targetOpenid: rec.openid }]
      }).catch(() => null)
      if (known && known.nickname) {
        await db.collection('c2c_history').updateOne({ _id: id }, { $set: { nickname: known.nickname } }).catch(() => {})
      }
    }
  } catch (e) { /* 镜像失败不影响回复主流程 */ }
}

// 按钮点击（官方 INTERACTION_CREATE 及容错别名）→ 取 button_data → 当命令解析 → 回包。
// 与普通消息分开：点击事件的 d 里没有 content，走 handleIncoming 会被静默丢掉。
async function handleInteractionEvent(db, cred, t, d) {
  const s = await historyScope(db, cred.appId).catch(() => ({ uid: '', botAppId: '' }))
  // 「历史上的今天」按钮点击（data=历史）走真实数据源，不用 commandDefs 的
  // 「请检查 AI 配置」误导兜底；与文本链 ②a 同源同口径，其余按钮一律委托原目录。
  const resolveWithHistory = async function (text, ddb, cctx) {
    if (/^\/?\s*(历史|历史上的今天|那年今天|history)\s*$/i.test(String(text || '').trim())) {
      let htText = null
      try { htText = await historyToday.resolveText() } catch (e) { /* 如实兜底 */ }
      return { content: htText || '📅 **历史上的今天**\n\n⚠️ 暂时取不到历史数据，请稍后再试。', keyboard: null, msgType: 0 }
    }
    // 自定义一级口令（按钮 data）归一化回原始口令，确保点击回调也命中原功能。
    // 与文本链 handleIncoming 同源；未命中 / 异常原样返回，绝不劫持其它按钮。
    let resolvedText = text
    try {
      const norm = await replyCatalog.resolveCustomCmd(ddb, cctx, text)
      if (norm) resolvedText = norm
    } catch (e) { /* 归一化失败：用原 data 继续 */ }
    // 订阅中心按钮（管理订阅 / 订阅启停 / 全部启停 / 刷新 / 返回）与文本链 ①e 同源。
    // 🚨 交互事件不走 handleIncoming：缺了这一段，按钮点了只会回命令库静态文案。
    try {
      const gid = String((d && (d.group_openid || d.groupOpenid)) || '')
      const uid = String((d && (d.user_openid || d.openid ||
        (d.author && (d.author.member_openid || d.author.user_openid)))) || '')
      const chId = String((d && (d.channel_id || d.channelId)) || '')
      const subR = await qqSubscribe.resolve(ddb, resolvedText, {
        botAppId: s.botAppId || cred.appId,
        groupId: gid, openid: uid,
        scene: chId ? 'channel' : (gid ? 'group' : 'c2c'),
        nick: String((d && d.author && (d.author.username || d.author.nickname || d.author.nick)) || '')
      })
      if (subR && subR.content) {
        return { content: subR.content, keyboard: subR.keyboard || null, msgType: subR.keyboard ? 2 : 0, _source: subR.source }
      }
    } catch (e) { /* 订阅中心失败：继续走原目录，绝不影响其它按钮 */ }
    // 定时任务向导按钮（新建/选源/选模块/分页/时间/启停/删除/保存）与文本链 ①f 同源。
    // 🚨 订阅中心卡的「📤 定时推送」按钮 data='定时任务' 现在也要靠这一段接管，否则点了回静态文案。
    try {
      const gid = String((d && (d.group_openid || d.groupOpenid)) || '')
      const uid = String((d && (d.user_openid || d.openid ||
        (d.author && (d.author.member_openid || d.author.user_openid)))) || '')
      const chId = String((d && (d.channel_id || d.channelId)) || '')
      const tpR = await qqTaskPush.resolve(ddb, resolvedText, {
        botAppId: s.botAppId || cred.appId,
        groupId: gid, openid: uid,
        scene: chId ? 'channel' : (gid ? 'group' : 'c2c'),
        nick: String((d && d.author && (d.author.username || d.author.nickname || d.author.nick)) || '')
      })
      if (tpR && tpR.content) {
        return { content: tpR.content, keyboard: tpR.keyboard || null, msgType: tpR.keyboard ? 2 : 0, _source: tpR.source }
      }
    } catch (e) { /* 定时任务向导失败：继续走原目录，绝不影响其它按钮 */ }
    // 宠物卡按钮（投喂 / 安抚 / 玩耍 / 换宠物 / 宠物种类 小狗 / 改名 …）与文本链 ②b 同源。
    // 🚨 交互事件不走 handleIncoming，缺了这一段按钮点了就只回命令库静态文字（不换种类）。
    try {
      const gid = String((d && (d.group_openid || d.groupOpenid)) || '')
      const uid = String((d && (d.user_openid || d.openid ||
        (d.author && (d.author.member_openid || d.author.user_openid)))) || '')
      const petR = await petCard.resolve(ddb, resolvedText, {
        ownerUserId: s.uid,
        botAppId: s.botAppId || cred.appId,
        groupId: gid || uid,
        openid: uid,
        nick: String((d && d.author && (d.author.username || d.author.nickname || d.author.nick)) || '')
      })
      if (petR && petR.content) {
        return { content: petR.content, keyboard: petR.keyboard || null, msgType: petR.keyboard ? 2 : 0, _source: petR.source }
      }
    } catch (e) { /* 宠物卡失败：继续走原目录，绝不影响其它按钮 */ }
    // 点歌卡按钮（选歌 N / 点歌页 N / 队列 / 切歌 / 取消点歌 N …）与文本链 ②c 同源。
    // 🚨 交互事件不走 handleIncoming，缺了这一段按钮点了就没反应（与「菜单」按钮踩过的坑同一类）。
    try {
      const gid = String((d && (d.group_openid || d.groupOpenid)) || '')
      const uid = String((d && (d.user_openid || d.openid ||
        (d.author && (d.author.member_openid || d.author.user_openid)))) || '')
      const songR = await songCard.resolve(ddb, resolvedText, {
        ownerUserId: s.uid,
        botAppId: s.botAppId || cred.appId,
        groupId: gid || uid,
        targetType: gid ? 'group' : 'c2c',
        openid: uid,
        nick: String((d && d.author && (d.author.username || d.author.nickname || d.author.nick)) || '')
      })
      if (songR && songR.content) {
        return { content: songR.content, keyboard: songR.keyboard || null, msgType: songR.keyboard ? 2 : 0, _source: songR.source }
      }
    } catch (e) { /* 点歌失败：继续走原目录，绝不影响其它按钮 */ }
    return replyCatalog.resolve(resolvedText, ddb, cctx)
  }
  const r = await interactionEngine.handleInteraction({
    db, cred,
    event: { t, d: d || {} },
    ctx: { botAppId: s.botAppId || cred.appId, appId: cred.appId, nick: '', resolve: resolveWithHistory }
  })
  if (!r || !r.handled || !r.content) return r || null

  const groupOpenid = String((d && (d.group_openid || d.groupOpenid)) || '')
  const openid = String((d && (d.user_openid || d.openid ||
    (d.author && (d.author.member_openid || d.author.user_openid)))) || '')
  const target = groupOpenid || openid
  if (!target) return r
  const msgId = String((d && (d.msg_id || d.id)) || '')
  const official = r.keyboard ? keyboardLib.toOfficial(r.keyboard) : null
  try {
    await qq.withBotCredential(cred, () => qq.sendRichMessage({
      isC2C: !groupOpenid, target, content: r.content,
      keyboard: official, msgType: official ? 'markdown' : 'text', msgId
    }))
  } catch (e) { /* 发送失败不影响事件处理 */ }
  return r
}

// 收到消息 → 查库里的命令 → 回复 → 双向落库
//
// 频道事件去重：私域机器人若同时订阅了 GUILD_MESSAGES(1<<9) 与 PUBLIC_GUILD_MESSAGES(1<<30)，
// 同一条「@机器人」的消息会被 MESSAGE_CREATE 和 AT_MESSAGE_CREATE **各推一次**
// （两个事件的 id 不同，网关层 _seen 去不掉）⇒ 不去重就会对同一句话回两遍。
// 按 msgId 记 10 分钟（与官方被动消息 5 分钟有效期同量级，留余量）。
const _chanReplied = new Map()
function channelReplyTaken(appId, msgId) {
  const k = String(appId) + ':' + String(msgId)
  const now = Date.now()
  const t = _chanReplied.get(k)
  if (t && now - t < 10 * 60 * 1000) return true
  _chanReplied.set(k, now)
  if (_chanReplied.size > 2000) {
    for (const [kk, vv] of _chanReplied) { if (now - vv > 10 * 60 * 1000) _chanReplied.delete(kk) }
  }
  return false
}

async function handleIncoming(db, cred, t, d, eventId) {
  // 单聊消息接收开关：官方事件体只有 openid + timestamp，没有 content / msg_id。
  // 必须放在所有消息判定之前 —— 落到下面会被 `if (!isC2C && !isGroup ...) return` 静默丢弃，
  // 桌面端就永远不知道用户关了主动消息，继续白白发消息直到官方拒收。
  if (c2cMsgPref.isC2cPrefEvent(t)) {
    const r = await c2cMsgPref.handleC2cMsgPref((n) => db.collection(n), cred, t, d, {
      eventId: String(eventId || ''), source: 'gateway'
    })
    log(String(cred && cred.appId), '单聊消息开关 ' + t + '：' +
      (r.ok ? (r.action + ' / ' + (r.enabled ? '允许主动消息' : '关闭主动消息')) : '未落库 ' + r.reason))
    return
  }
  // 任何入站事件（含群入群/退群、交互、非消息类）都先留诊断痕迹并登记群。
  // 必须放在所有 return 之前：QQ 官方没有「机器人所在群列表」接口，群只能从事件里学；
  // 少了这一步，群里聊得再热闹，群管理页也永远是空的。
  groupRegistry.noteEvent(t, d)
  // 非消息类群事件（成员加/退、机器人进退、消息开关）也要落明细：
  // 桌面端走 WS 网关时没有 HTTP 回调，不写 webhook_events 进退记录就只剩「群发言」。
  // 只在群相关事件里写，缺归属一律不写；失败不能拖垮回复主流程。
  await groupRegistry.recordGatewayEvent(db, cred, t, d, eventId).catch((e) => {
    log(String(cred && cred.appId), '群事件明细落库失败 ' + t + '：' + String((e && e.message) || e))
  })
  // 登记失败绝不能拖垮回复主流程，但也不许静默吞掉（守卫禁止空 catch）
  await groupRegistry.handleGroupPresence(db, cred, t, d).catch((e) => {
    log(String(cred && cred.appId), '群登记失败 ' + t + '：' + String((e && e.message) || e))
  })

  // 交互事件必须先分流：下面的 isC2C/isGroup 双判会把它静默丢掉
  if (interactionEngine.isInteractionEvent(t)) {
    return handleInteractionEvent(db, cred, t, d)
  }
  const isC2C = t === 'C2C_MESSAGE_CREATE'
  // QQ 实际下发的群 @ 消息事件名有两个（main.py 已双注册、小程序 message_parse.js 同口径）：
  // 只认 GROUP_AT_MESSAGE_CREATE 会把 GROUP_MESSAGE_CREATE 整批静默丢弃 ⇒ 群里「已读不回」。
  const isGroup = groupRegistry.isGroupMessageEvent(t)
  // 🚨 频道消息（AT_MESSAGE_CREATE / MESSAGE_CREATE）此前在下面 `if (!isC2C && !isGroup) return`
  //    被整条静默丢弃 —— 在子频道里 @机器人 永远没反应，网关日志里连一行都不留。
  //    频道是独立端点（/channels/{id}/messages，无 /v2）、独立字段（无 msg_type / 无 keyboard）、
  //    独立规则（不带 msg_id 的主动消息每天 20 条 + 进人工审核）。
  //    这里把它接进同一条回复链，只有「发送」一步换成频道的被动回复。
  const isChannel = channelReply.isChannelMessageEvent(t, d)
  // 频道私信（DIRECT_MESSAGE_CREATE，1<<12「仅私域」）：入站规则与子频道一致，
  // 但发送端点必须是 /dms/{guild_id}/messages —— 混用会被上游拒。
  // 之前这个事件名既不在 isC2C 也不在 isGroup / isChannel 里 ⇒ 整条静默丢弃，
  // 用户在频道私信里说话机器人一声不响，日志里连一行都没有。
  const isChannelDm = channelReply.isDirectMessageEvent(t, d)
  // 子频道与私信共用：清洗正文 / 必须有 msg_id / 同一张落库表 / 同一条去重
  const isChanScene = isChannel || isChannelDm
  if (!isC2C && !isGroup && !isChannel && !isChannelDm) {
    log(String(cred && cred.appId), '忽略事件 ' + t + '（未接入的消息类型）')
    return
  }

  const author = d.author || {}
  // 昵称真值只认平台给的 author.member_nickname（群内昵称）/ username / nickname：
  // 11-16 官方在事件作者里新增了头像 + 群内昵称，取不到就留空，由读取侧中性兜底，
  // 绝不根据 openid 编造名字。头像只接受 http(s)（eventFields 里统一白名单）。
  const profile = eventFields.authorProfileFrom(d)
  const authorName = profile.nickname
  if (author.bot) return                       // 别回机器人自己的消息，否则死循环
  const msgId = String(d.id || '')
  // 群 @ 消息 content 带 <@!openid> / [@昵称] / @昵称 前缀；不清洗则「帮助」匹配不到命令。
  // 落库保留原文（审计用），命令匹配统一用清洗后文本。
  const rawContent = String(d.content || '')
  let content = isGroup ? groupRegistry.cleanGroupContent(rawContent)
    : (isChanScene ? channelReply.cleanChannelContent(rawContent) : rawContent)
  // QQ v2 的图片不在 content 里，只在 attachments[].url / msg_elements。
  // 旧版只认 content，纯图片消息在这里被整条丢弃 ⇒ 发花永远不识别。
  const imageUrl = baiduVision.imageUrlFrom(d)
  // 频道 / 私信：再完整解析一遍附件（图片·视频·语音·文件）与引用消息。
  // 只抠第一张图的话，视频/语音/文件在桌面端完全不可见、引用关系也标不出来。
  const mediaList = isChanScene ? channelReply.mediaListOf(d) : []
  const quote = isChanScene ? channelReply.quoteOf(d) : null
  const hasMedia = mediaList.length > 0
  const isPureImage = !content.trim() && !!imageUrl
  // 频道里「只 @ 机器人不说话」是常规用法（就想看菜单）。群那条链路是直接 return，
  // 频道这里补成「帮助」，让用户点一下就拿到主菜单卡片；带图/视频/语音时仍走识图，不劫持。
  if (isChanScene && !content.trim() && !hasMedia) content = '帮助'
  const openid = String(author.user_openid || author.member_openid || author.id || '')
  const groupOpenid = groupRegistry.groupOpenidFrom(d)
  // 频道事件带 guild_id / channel_id（author.id 是频道用户 id，不是 openid）
  const chanIds = channelReply.channelIdsOf(d)
  const channelId = chanIds.channelId
  const guildId = chanIds.guildId
  // 丢包必须留原因：这些 return 以前全是静默的，线上「发了没反应」时无从判断
  // 到底是没收到事件、还是被哪一道门拦下。
  if (!content && !imageUrl && !hasMedia) {
    log(String(cred.appId), '丢弃 ' + t + '：既没有正文也没有图片/附件')
    return
  }
  if (isC2C && !openid) {
    log(String(cred.appId), '丢弃 C2C：事件里没有 openid')
    return
  }
  if (isGroup && !groupOpenid) {
    log(String(cred.appId), '丢弃群消息：事件里没有 group_openid')
    return
  }
  if (isChannel && !channelId) {
    log(String(cred.appId), '丢弃频道消息：事件里没有 channel_id')
    return
  }
  if (isChannelDm && !guildId) {
    log(String(cred.appId), '丢弃频道私信：事件里没有 guild_id（私信会话 id）')
    return
  }
  // 🚨 频道被动回复必须带 msg_id（= 本条事件的消息 id）。拿不到就不发：
  //    退化成「不带 msg_id 的主动消息」会进人工审核（304023）、每天只有 20 条配额，
  //    用户还看不到 —— 静默发出去等于什么都没做，还烧配额。
  if (isChanScene && !msgId) {
    log(String(cred.appId), '频道消息缺少 msg_id，放弃回复（不能退化成主动消息）')
    return
  }

  const now = new Date()
  const collName = isC2C ? 'c2c_messages' : (isChanScene ? 'channel_messages' : 'group_messages')
  try {
    await db.collection(collName).insertOne({
      botAppId: cred.appId, appId: cred.appId,
      direction: 'in', msgId, openid, groupOpenid,
      // 频道会话定位（群/单聊为空）：子频道 id 是频道消息的唯一归属，仪表盘与核对靠它
      channelId, guildId,
      // 子频道 / 私信分开记：核对「频道里有没有显示」只对子频道成立
      scene: isChannelDm ? 'dm' : (isChannel ? 'channel' : ''),
      // 审计保留平台原文；命令匹配用上面清洗后的 content（群 @ / <@!id> 前缀不进正文）
      content: rawContent, cleanContent: content, rawType: t, createdAt: now,
      // 图片 URL 落库：供「识图」命令无参时反查该用户最近一张图片（按 bot+openid 隔离）
      imageUrl: imageUrl || '',
      // 附件全类型（图片/视频/语音/文件）：官方接收侧这四类都走 attachments，
      // 用 content_type 区分，不占用 message_type。桌面按 type 分别渲染。
      mediaList,
      // 引用消息（message_type=103 / message_reference）：内容可能因权限不可见，
      // 只留 messageId 也要存，界面才能显示「引用了某条消息」。
      quote,
      messageType: Number(d.message_type) || 0,
      // 平台真名（可能为空）：仪表盘活跃用户列表用它替代裸 openid
      nickname: authorName,
      // 官方 11-16 新增事件字段：群内昵称 / 头像 / 统一标识 / 跨应用关联群标识
      username: profile.username,
      memberNickname: profile.memberNickname,
      avatar: profile.avatar,
      unionOpenid: profile.unionOpenid,
      unionGroupOpenid: profile.unionGroupOpenid
    })
  } catch (e) { /* 记录失败不影响回复 */ }
  if (isC2C) await mirrorC2cHistory(db, cred, {
    direction: 'in', openid, content: content || (imageUrl ? '[图片]' : ''),
    imageUrl, srcId: msgId, nickname: authorName,
    avatar: profile.avatar, unionOpenid: profile.unionOpenid
  })
  if (imageUrl) baiduVision.noteImage({ botAppId: cred.appId, openid, groupOpenid }, imageUrl)

  // 🚨 MESSAGE_CREATE（GUILD_MESSAGES 1<<9，仅私域）推的是子频道里的**全部消息**，
  //    不是「@了机器人的消息」。只落库不判断就会对频道里每句话都回一遍 = 刷屏。
  //    放在入站落库之后：没 @ 的消息仍然留档（审计用），但绝不进回复链。
  if (isChannel && t === 'MESSAGE_CREATE' && !channelReply.addressedToBot(d, rawContent)) {
    log(String(cred.appId), '频道消息未 @机器人，仅留档不回复（channel=' + channelId + '）')
    return
  }

  // 同一条「@消息」可能被 MESSAGE_CREATE / AT_MESSAGE_CREATE 各推一次（事件 id 不同）
  // ⇒ 只回一次。必须放在「是否 @ 到我」判断**之后**：否则先到的
  // MESSAGE_CREATE（未 @、不回复）会把 msgId 占掉，后到的 AT_MESSAGE_CREATE 反被拦掉，
  // 结果是「@了也不回」—— 比重复回复更难排查。
  if (isChanScene && channelReplyTaken(cred.appId, msgId)) {
    log(String(cred.appId), '频道消息 …' + String(msgId).slice(-6) + ' 已回复过（@消息双事件），跳过')
    return
  }

  // 回复优先级（对齐小程序 webhook.handleMessage：模板 → 模块处理器 → 命令库默认 → AI → 菜单）
  //   🚨 群工具处理器必须排在 command_defs 静态默认之前：否则「抽卡 / 运势 / 签到榜」
  //      只会回一段说明文案而不真的执行 —— 小程序 _builtInDefaults 的注释里明确警告过这个坑。
  let reply = ''
  let officialKeyboard = null
  let replySource = ''
  // 百度识图结果是 Markdown 卡片（msg_type=2），不是裸 ** 文本；与订阅卡片同口径。
  let markdownReply = false
  // 记录本次命中的命令主名 / 模块 / 参数：本地数据层按它决定渲染哪套真值。
  let cmdInfo = null
  const catalogCtx = { botAppId: cred.appId, appId: cred.appId, nick: '' }
  // 🚨 自定义一级口令归一化（2026-11-17）：用户可在「编辑一级口令」里给一级按钮设命令名，
  //    按钮 data 随之变成自定义口令（如「我的群」）。若不匹配回原始口令（如「菜单 群工具」），
  //    matchCommand / userModuleMenuForBot 全部落空 ⇒ 点了没反应。这里在命令链入口把自定义口令
  //    还原成原始口令。只影响命令匹配用的 content，不动已落库的 rawContent（审计原文不变）；
  //    未命中 / 读库异常原样返回，绝不劫持普通聊天。
  if (content) {
    try {
      const normalizedCmd = await replyCatalog.resolveCustomCmd(db, catalogCtx, content)
      if (normalizedCmd && normalizedCmd !== content) content = normalizedCmd
    } catch (e) { /* 归一化失败：用原口令继续，零影响 */ }
  }
  // 每条消息读一次：不缓存到模块级变量（多个 bot 会串内容），异常时退回内置真值，
  // 绝不因为内容库故障把整条回复链打断。页面保存后下一条 QQ 消息即看到新内容。
  let contentOverrides = {}
  try {
    contentOverrides = await contentStore.overridesFor(db, { botAppId: cred.appId })
  } catch (e) {
    log(String(cred.appId), '内容维护覆盖读取失败（回退内置真值）：' + String((e && e.message) || e))
  }
  const localCtx = {
    botAppId: cred.appId, openid, groupOpenid, nick: '', msgId, imageUrl, isPureImage,
    // 频道会话定位（群/单聊为空）：识图 / 插件 / 本机操作按频道维度隔离时用得到
    channelId, guildId,
    content: contentOverrides
  }

  // ① 四级模板链：custom_commands → command_overrides → md_templates → 内置默认
  //    纯图片消息没有文字，不能拿空串去查模板（否则可能命中空模板或浪费一次 DB）。
  if (content) {
    try {
      const slot = replyCatalog.normalize(content)
      const tpl = await replyCatalog.lookupTemplate(db, slot, catalogCtx)
      if (tpl && tpl.content) {
        reply = tpl.content
        replySource = tpl._source || 'template'
        if (tpl.keyboard) officialKeyboard = keyboardLib.toOfficial(tpl.keyboard)
        // 🚨 本机动态展示命令接管（2026-11-19 截图：软件存了「花园游戏 — 操作指南」
        // 静态文案到 custom_command，QQ 就一直回指南、看不到 6 块地真状态）。
        // 这些命令的文字本就该由 localRuntime.dynamicContent 按本机状态实时生成；
        // 普通的 ①模板链命中不设 cmdInfo、source 也不是 command_defs，动态重建整条被跳过。
        // 这里只挑「纯展示型」命令（与 localRuntime.dynamicContent 的展示 case 对齐），
        // 有副作用的命令（收获/全收/签到/兑换/铲除/种植/浇水…）一律不碰，避免重复执行。
        // 只兜 cmdInfo（若上层未设）并把 source 标记为 local_dynamic 供 renderReply 识别；
        // 用户自定义文案优先级不变——动态重建只替换这类命令的展示内容，键盘仍走原投影链。
        if (!cmdInfo && localRuntime.isDynamicDisplayCmd(slot)) {
          const m = replyCatalog.matchCommand(slot)
          cmdInfo = { name: slot, module: (m && m.module) || '', arg: '' }
          replySource = 'local_dynamic'
        }
      }
    } catch (e) { /* 目录异常不影响后续回复链 */ }
  }

  // ①d 点歌交互卡：真搜索 → 候选序号按钮 → 点序号入队 → 队列 / 切歌 / 取消 / 榜单。
  //    事故（主人 2026-11-17 截图 + 小程序 pages/music/index）：发「点歌 猫和老鼠」只回一段
  //    纯文本歌单（1. xxx - xxx (0:25)），**下面没有任何按钮**，点歌流程直接断在这；
  //    grouptool 的 handleSong 又只认本地 song_catalog 那 8 首种子，搜不到真实曲目。
  //    🚨 位置很关键：必须在 ① 模板链**之后**——用户自建 custom_commands / builtin_override /
  //    md_template 一律优先（那才是「软件里能改的口令」）；只有命中的是**内置默认**文案
  //    （或压根没命中）时才由真数据卡接管，绝不抢用户自定义内容。
  if (songCard.intentOf(content) && (!reply || replySource === 'builtin_default')) {
    try {
      const ss = await historyScope(db, cred.appId)
      if (ss.uid) {
        const songR = await songCard.resolve(db, content, {
          ownerUserId: ss.uid,
          botAppId: ss.botAppId || cred.appId,
          groupId: groupOpenid || openid,
          targetType: groupOpenid ? 'group' : 'c2c',
          openid: openid,
          // 昵称只认平台给的 author.username/nickname，取不到就留空（读取侧中性兜底为「匿名」）
          nick: authorName
        })
        if (songR && songR.content) {
          reply = songR.content
          replySource = songR.source
          cmdInfo = { name: '点歌', module: 'group_tools', arg: '' }
          officialKeyboard = null
          if (songR.keyboard) officialKeyboard = keyboardLib.toOfficial(songR.keyboard)
        }
      }
    } catch (e) {
      log(String(cred.appId), '点歌卡失败：' + String((e && e.message) || e))
    }
  }

  // ①e QQ 端自主订阅中心（2026-11-18）：群里订阅到本群、私聊订阅到自己，
  //    真查/真写 subscribe_sources（与软件端同源），不再回「去小程序维护」的静态引导。
  //    🚨 必须在 ③ 之前：commandDefs 的「订阅」是静态文案，先命中就永远进不来；
  //       同时只在 ① 没给自定义模板内容时接管，用户在软件里改的口令仍然优先。
  if (!reply && qqSubscribe.intentOf(content)) {
    try {
      const ss = await historyScope(db, cred.appId)
      const subR = await qqSubscribe.resolve(db, content, {
        botAppId: ss.botAppId || cred.appId,
        groupId: groupOpenid, openid: openid,
        scene: isC2C ? 'c2c' : (isChanScene ? 'channel' : 'group'),
        nick: authorName
      })
      if (subR && subR.content) {
        reply = subR.content
        replySource = subR.source
        cmdInfo = { name: '订阅中心', module: 'group_tools', arg: '' }
        if (subR.keyboard) officialKeyboard = keyboardLib.toOfficial(subR.keyboard)
      }
    } catch (e) {
      log(String(cred.appId), 'QQ订阅中心失败：' + String((e && e.message) || e))
    }
  }

  // ①f QQ 端自主定时任务向导（2026-11-18）：群里建到本群、私聊建到自己，
  //    分步选源→选模块→设时间→保存，真写 scheduled_tasks（与软件端同源，到点由 scheduler 推）。
  //    🚨 必须在 ③ 之前：commandDefs 的「定时任务」是静态文案，先命中就永远进不来。
  //       与 ①e 同口径：只在 ① 没给自定义模板内容时接管。
  if (!reply && qqTaskPush.intentOf(content)) {
    try {
      const ss = await historyScope(db, cred.appId)
      const tpR = await qqTaskPush.resolve(db, content, {
        botAppId: ss.botAppId || cred.appId,
        groupId: groupOpenid, openid: openid,
        scene: isC2C ? 'c2c' : (isChanScene ? 'channel' : 'group'),
        nick: authorName
      })
      if (tpR && tpR.content) {
        reply = tpR.content
        replySource = tpR.source
        cmdInfo = { name: '定时推送', module: 'group_tools', arg: '' }
        if (tpR.keyboard) officialKeyboard = keyboardLib.toOfficial(tpR.keyboard)
      }
    } catch (e) {
      log(String(cred.appId), 'QQ定时推送向导失败：' + String((e && e.message) || e))
    }
  }

  // ①a 百度识图：必须在 ③ 静态 command_defs 之前。
  //    commandDefs 的「花草识别」只会回「请到小程序上传照片」的死链引导，
  //    而 service_keys 里已经配好的百度 Key 从来没有被任何链路消费。
  //    这里按当前机器人自己的 Key 真下载图片 → 真调百度 → 真结果才出卡片；
  //    纯图片自动识别，「识图 / 植物识别」等命令可带 URL 或沿用本次/最近图片。
  //    用户自定义模板（①）仍然优先，其余优先级链完全不动。
  if (!reply) {
    try {
      const vis = await baiduVision.resolve(db, content, localCtx)
      if (vis && vis.content) {
        reply = vis.content
        replySource = vis.source
        if (vis.markdown) markdownReply = true
      }
    } catch (e) {
      log(String(cred.appId), '百度识图链路异常：' + String((e && e.message) || e))
    }
  }

  // ①b 种植三步链：必须在 ③ 静态 command_defs 之前。
  //    「菜单 种植」在 COMMAND_DEFS 里没有定义，matchCommand 会退化首词命中「菜单」
  //    ⇒ 回一级菜单（或落到 AI/兜底），用户看到的就是「点种植没反应」。
  //    对齐小程序 webhook：入口先出 _ggPlantGuide 选地块卡片，
  //    点地块再走 _ggSeedSelect 分页选花，点花由本机 localRuntime 真播种。
  if (!reply) {
    try {
      const plant = await gardenPlant.resolve(db, content, localCtx)
      if (plant && plant.content) {
        reply = plant.content
        replySource = plant.source
        if (plant.keyboard) officialKeyboard = keyboardLib.toOfficial(plant.keyboard)
      }
    } catch (e) {
      log(String(cred.appId), '种植选花失败：' + String((e && e.message) || e))
    }
  }

  // ② 群工具真实交互（抽卡/运势/真心话/点歌/榜单/防刷屏…），按 {ownerUserId,botAppId} 隔离
  // ①c 同城定位真实链路：必须在 ③ 静态 command_defs 之前。
  //     commandDefs 里「同城定位 / 定位系统 / 我的位置 / 清除定位」写死张江高科，
  //     高德 Key 明明已存进 service_keys 却从未被定位链消费，用户看到的就是「定位不了」。
  //     现在由 communityLoc 真地理编码 + 本机持久化 + 真值回显；静态模板与
  //     「定位系统」原有 6 按钮键盘都不改，用户自定义模板（①）仍然优先。
  if (!reply) {
    try {
      const locR = await communityLoc.resolve(db, content, localCtx)
      if (locR && locR.content) {
        reply = locR.content
        replySource = locR.source
        if (locR.keyboard) officialKeyboard = keyboardLib.toOfficial(locR.keyboard)
        // 定位后把本机气候基线切到该城市，让天气 / 养护按定位推算（本地推算，非实时实况）。
        if (locR.loc && locR.loc.cityName && localRuntime.CITY_CLIMATE[locR.loc.cityName]) {
          try {
            const st = await localRuntime.loadState(db, localCtx)
            st.city = locR.loc.cityName
            await localRuntime.saveState(db, localCtx, st)
          } catch (e) { /* 天气联动失败不影响定位结果 */ }
        }
      }
    } catch (e) {
      log(String(cred.appId), '同城定位失败：' + String((e && e.message) || e))
    }
  }

  // ①d 同城附近搜索真实链路：外卖 火锅 / 便民服务 / 保洁 / 导航到 X / 今天吃什么。
  //     必须在 ③ 静态 command_defs 之前：commandDefs 里这些命令写死「此命令为动态功能…
  //     先发定位…」的说明卡（用户截图：定位了也只回说明、显示不了附近商家）。
  //     现在由 communityPoi 真读 Key + 真位置 → 高德 place/around 3km 就近排序，
  //     无定位 / 附近无结果回退 place/text 全城。无 Key / 上游失败 / 0 结果如实，
  //     绝不编造商家。非附近指令返回 null，原链路逐字不变；用户自定义模板（①）仍优先。
  if (!reply) {
    try {
      const poiR = await communityPoi.resolve(db, content, localCtx)
      if (poiR && poiR.content) {
        reply = poiR.content
        replySource = poiR.source
        if (poiR.keyboard) officialKeyboard = keyboardLib.toOfficial(poiR.keyboard)
      }
    } catch (e) {
      log(String(cred.appId), '同城附近搜索失败：' + String((e && e.message) || e))
    }
  }

  // ②0 群号自助绑定：官方任何接口都不返回群号（群资料 7 字段无头像/群号；群 @ 事件里
  //     group_id 就是那串 32 位 openid，真库 200 条事件全字段扫描「5~12 位纯数字」0 次）。
  //     群头像只能按群号拼 p.qlogo.cn ⇒ 必须由群里知道群号的人告诉平台一次。
  //     放在 ② 群工具之前：否则「群号 123456789」会被当成某个群工具别名/首词命中劫持。
  //     命中条件极窄（整串正则 + 纯数字群号），裸词「群号」与自然语言一律不拦。
  if (!reply && isGroup && groupOpenid &&
      (groupNumberBind.parseBindCommand(content) || groupNumberBind.isClearCommand(content))) {
    let bindScope = null
    try { bindScope = await groupRegistry.resolveScope(db, cred.appId) } catch (e) { bindScope = null }
    let bindR = null
    try {
      bindR = await groupNumberBind.resolve(
        { dispatch: actions.dispatch, coll: (n) => db.collection(n) },
        { scope: bindScope, groupOpenid, content, author, openid }
      )
    } catch (e) {
      log(String(cred.appId), '群号绑定异常：' + String((e && e.message) || e))
      bindR = { content: '⚠️ 群号绑定出现异常，群头像保持原样。' + String((e && e.message) || ''), source: 'group_number_bind_error' }
    }
    if (bindR && bindR.content) {
      reply = bindR.content
      replySource = bindR.source
      cmdInfo = { name: '群号', module: 'group', arg: '' }
    }
  }

  // ②a 「历史上的今天」专属真数据链：必须在 ② 群工具之前。
  //    事故（主人 2026-11-17 截图）：「历史上的今天」按钮 data=历史、enter=true 会同时
  //    发一条文本「历史」，而裸词「历史」恰好是真心话抽题历史的 grouptool 别名
  //    （groupToolSpecs.cmd + interactionAlias('truth-dare','历史')）⇒ ② 段抢先命中，
  //    点历史按钮却回「🕘 抽题历史」+ 32 位 openid。这里在 ② 之前把裸词「历史」
  //    （及 news 别名）直接解析为真实历史事件；取名 query 精确匹配，绝不误伤
  //    「真心话 历史」这类带前缀的抽题历史（那类仍走 ② 群工具）。
  //    取不到真数据 fail-closed：如实说暂时取不到，绝不编造、不再误导去配 AI。
  if (!reply && /^\/?\s*(历史|历史上的今天|那年今天|history)\s*$/i.test(String(content || '').trim())) {
    let htText = null
    try { htText = await historyToday.resolveText() } catch (e) { /* 失败走如实兜底 */ }
    reply = htText || '📅 **历史上的今天**\n\n⚠️ 暂时取不到历史数据，请稍后再试。'
    replySource = htText ? 'history_today' : 'history_today_fallback'
    cmdInfo = { name: '历史', module: 'news', arg: '' }
  }

  // ②b 机器人养成（宠物）状态卡：必须在 ② 群工具之前。
  //    事故（主人 2026-11-17 截图）：点「互动娱乐 → 🤖 养成」只回命令库里的静态说明，
  //    没有等级 / 饱食 / 心情，更没有进度条；grouptool 的 pet 处理器虽真落库，却只回
  //    一行「饱食度 50/100」纯文本、不给键盘。这里在 ② 之前把
  //    「宠物 / 宠物状态 / 投喂 / 安抚 / 玩耍 / 宠物 <名字>」整串匹配出来：
  //    数值仍走 grouptool 的 pet 处理器（同一文档 group_tool_states，绝不另开假账），
  //    渲染改由 petCard 出带进度条的状态卡 + 投喂/安抚/玩耍/返回 四钮。
  //    读不到 / 写失败 ⇒ 返回 null，原链路照旧，绝不编造数值。
  if (!reply) {
    try {
      const ps = await historyScope(db, cred.appId)
      if (ps.uid) {
        const petR = await petCard.resolve(db, content, {
          ownerUserId: ps.uid,
          botAppId: ps.botAppId || cred.appId,
          groupId: groupOpenid,
          openid: openid,
          nick: ''
        })
        if (petR && petR.content) {
          reply = petR.content
          replySource = petR.source
          cmdInfo = { name: '宠物', module: 'group_tools', arg: '' }
          if (petR.keyboard) officialKeyboard = keyboardLib.toOfficial(petR.keyboard)
        }
      }
    } catch (e) {
      log(String(cred.appId), '机器人养成卡失败：' + String((e && e.message) || e))
    }
  }

  // ②c 统一积分卡：签到 / 每日签到 / 群签到 / 我的积分 / 积分榜 / 积分说明 真数据接管（2026-11-19）。
  //    签到复用 checkin/* 真实现（连签/宝箱/成就 + 统一钱包入账），余额查 pointsHub，
  //    绝不另开假账；静态种子里的「156 分」假数据被真数据卡覆盖。
  //    🚨 同 songCard 口径：只接管「无回复 / 内置默认文案」，用户自定义口令一律优先。
  if (!reply || replySource === 'builtin_default') {
    try {
      if (pointsReply.intentOf(content)) {
        const qs = await historyScope(db, cred.appId)
        if (qs.uid) {
          const pR = await pointsReply.resolve(db, content, {
            ownerUserId: qs.uid,
            botAppId: qs.botAppId || cred.appId,
            groupId: groupOpenid || '',
            openid: openid,
            nick: authorName
          })
          if (pR && pR.content) {
            reply = pR.content
            replySource = pR.source
            cmdInfo = { name: '积分', module: 'group_tools', arg: '' }
            officialKeyboard = pR.keyboard ? keyboardLib.toOfficial(pR.keyboard) : null
          }
        }
      }
    } catch (e) {
      log(String(cred.appId), '积分卡失败：' + String((e && e.message) || e))
    }
  }

  if (!reply) {
    try {
      const s = await historyScope(db, cred.appId)
      const r = await actions.dispatch('grouptool/dispatch', {
        user: { uid: s.uid, ownerUserId: s.uid, botAppId: s.botAppId || cred.appId },
        payload: { cmd: content, text: content, groupId: groupOpenid, openid, nick: '' },
        coll: (n) => db.collection(n)
      })
      if (r && r.ok && r.data && r.data.handled && r.data.content) {
        reply = r.data.content
        replySource = 'grouptool:' + (r.data.toolId || '')
        if (r.data.keyboard) officialKeyboard = keyboardLib.toOfficial(r.data.keyboard)
      }
    } catch (e) { /* 群工具异常不影响后续回复链 */ }
  }

  // ③ 命令库 221 条静态默认文案 + 67 套官方键盘 / 菜单分类富卡片
  if (!reply) {
    try {
      // 「一键铲除」是花园游戏按钮同源的文本别名；commandDefs 别名表一字不改。
      // 先按原文匹配（保留既有优先级链），未命中且是快捷别名时才退化为
      // 带参的「铲除 全部」，其余输入零影响。
      const isClearAllAlias = /^\/?\s*一键铲除(?:全部|所有|枯萎)?\s*$/.test(String(content || ''))
      const cmd = replyCatalog.matchCommand(content) ||
        (isClearAllAlias ? replyCatalog.matchCommand('铲除 全部') : null)
      if (cmd && cmd.reply) {
        reply = cmd.reply
        replySource = 'command_defs'
        cmdInfo = { name: cmd.name, module: cmd.module, arg: cmd.arg || '' }
        if (cmd.keyboard) {
          // 主菜单命令（菜单 / 帮助）的键盘必须应用命令库「模块排序」覆盖，
          // 否则在 BOTbuddy 里挪动一级按钮、机器人主菜单却不动。
          if ((cmd.name === '菜单' || cmd.name === '帮助')) {
            try { officialKeyboard = await replyCatalog.mainMenuKeyboardForBot(db, catalogCtx) }
            catch (e) { officialKeyboard = keyboardLib.toOfficial(cmd.keyboard) }
          } else if (cmd.name === '同城助手') {
            // 主菜单状态行：对齐云端 webhook「📊 状态: 高德=✅ 百度=❌ 快递=✅ H5=❌」，
            // 但前三项读本机 serviceKeys 真值（与「同城状态」命令同源），不写死假状态。
            // 只在静态种子 reply 上追加；用户自定义模板（①）命中时 replySource 非 command_defs，
            // 根本不会走到这里，绝不覆盖用户自己的文案。
            try {
              const statusLine = await communityPoi.statusLine(db, catalogCtx)
              if (statusLine && reply.indexOf('📊 状态:') < 0) reply = reply + '\n\n' + statusLine
            } catch (e) { /* 状态行失败不影响主菜单下发 */ }
            // 二级按钮：软件命令库里改位置 / 增加 / 删除·隐藏都要跟随。
            // 读 command_order_override.order['menu_community'] + custom_commands 重排
            // 这条 15 钮子菜单；读不到 / 异常时原样回退静态键盘，绝不恶化线上。
            // 只认「同城助手」这一条 L1 入口，community 模块下其它子菜单键盘不受影响。
            try {
              officialKeyboard = await replyCatalog.communityKeyboardForBot(db, catalogCtx, cmd.keyboard) ||
                keyboardLib.toOfficial(cmd.keyboard)
            } catch (e) { officialKeyboard = keyboardLib.toOfficial(cmd.keyboard) }
            // 文件夹式嵌套模块：把挂在本模块下的子模块按钮追加进键盘（如一级模块拖到「同城助手」下）
            try { officialKeyboard = await replyCatalog.childKeyboardForBot(db, catalogCtx, officialKeyboard, cmd.name) || officialKeyboard }
            catch (e) { /* 子键盘投射失败不影响原键盘 */ }
          } else if (cmd.name === '菜单 花园助手' || cmd.name === '花园助手') {
            // 二级按钮：软件「🌸 花园助手」下钻页的卡片清单是唯一真源。
            // 主菜单按钮 data='菜单 花园助手'、文本口令 '花园助手' 两个入口都覆盖；
            // 顺序 / 隐藏 / 新增 / 改名由 gardenSubmenu 投射，异常回退静态键盘。
            try {
              officialKeyboard = await replyCatalog.gardenKeyboardForBot(db, catalogCtx, cmd.keyboard) ||
                keyboardLib.toOfficial(cmd.keyboard)
            } catch (e) { officialKeyboard = keyboardLib.toOfficial(cmd.keyboard) }
            // 同上：追加挂在本模块下的子模块按钮
            try { officialKeyboard = await replyCatalog.childKeyboardForBot(db, catalogCtx, officialKeyboard, cmd.name) || officialKeyboard }
            catch (e) { /* 子键盘投射失败不影响原键盘 */ }
          } else if (cmd.name === '菜单 花园游戏' || cmd.name === '花园游戏') {
            // 三级按钮：软件「🌻 花园游戏」下钻页的三级卡片清单是唯一真源。
            // 替换式投影（gardenGameSubmenu）：只显示 parent=花园游戏 的卡片
            // （养护/选地/兑换/🌱 种植），不保留 commandDefs 写死的签到/商城/收获钮。
            // 不再走 childKeyboardForBot 追加，避免硬编码子钮回流。
            try {
              officialKeyboard = await replyCatalog.gardenGameKeyboardForBot(db, catalogCtx, cmd.keyboard) ||
                keyboardLib.toOfficial(cmd.keyboard)
            } catch (e) { officialKeyboard = keyboardLib.toOfficial(cmd.keyboard) }
          } else {
            officialKeyboard = keyboardLib.toOfficial(cmd.keyboard)
            // 文件夹式拖拽：被挂到本卡片下的子按钮追加进键盘；零覆盖时原键盘逐字不变。
            try {
              officialKeyboard = await replyCatalog.childKeyboardForBot(db, catalogCtx, officialKeyboard, cmd.name) || officialKeyboard
            } catch (e) { /* 子键盘投射失败不影响原键盘 */ }
          }
        }
        // 原本没有键盘的叶子卡片，拖入子按钮后也要有一张能点的键盘（否则 QQ 上彻底点不到）。
        if (!officialKeyboard) {
          try { officialKeyboard = await replyCatalog.childKeyboardForBot(db, catalogCtx, null, cmd.name) }
          catch (e) { /* 回退纯文本 */ }
        }
      }
      if (!reply) {
        const head = String(content).trim().split(/\s+/)[0]
        const cat = replyCatalog.categoryByCmd(content) || replyCatalog.categoryByCmd(head)
        if (cat) {
          // 真链路：命令库该模块页列数 → QQ 子菜单跟着排（按模块 id 读 command_cols 覆盖）
          const cat2 = await replyCatalog.categoryKeyboardForBot(db, catalogCtx, cat)
          reply = cat2.md
          replySource = 'menu_category'
          cmdInfo = { name: cat2.cmd, module: '', arg: '' }
          if (cat2.keyboard) officialKeyboard = keyboardLib.toOfficial(cat2.keyboard)
        }
      }
      // ③a.5 用户自建模块子菜单：点 QQ 主菜单里「添加的按钮」（如星座助手）落在这里。
      // 放在 menu_category 兜底之后、本机操作 / 插件认领之前；未命中返回 null 零影响。
      if (!reply) {
        try {
          const um = await replyCatalog.userModuleMenuForBot(db, catalogCtx, content)
          if (um && um.content) {
            reply = um.content
            replySource = 'user_module'
            cmdInfo = { name: um.name, module: '', arg: '' }
            if (um.keyboard) officialKeyboard = um.keyboard
            // 文件夹式嵌套：菜单视图里把子模块拖到本自建模块下后，QQ 端也要能把
            // 子按钮投到卡片键盘上（与 ③ 命令链 / 同城 / 花园分支同口径）。
            // um.name 为模块显示名，与 children.parentCmd 同口径；无 moduleChild 时
            // childKeyboardForBot 原样返回 base，零影响；异常也回退原键盘。
            try {
              officialKeyboard = await replyCatalog.childKeyboardForBot(db, catalogCtx, officialKeyboard, um.name) || officialKeyboard
            } catch (e) { /* 子键盘投射失败不影响原键盘 */ }
          }
        } catch (e) { /* 自建模块解析失败：继续走既有链路 */ }
      }
    } catch (e) { /* 忽略：仍有下层兜底 */ }
  }

  // ③b 本机真实操作：仅当落到 command_defs 静态默认时才接管。
  //    用户自定义模板（①）与群工具（②）已命中的命令完全不介入，优先级链不变。
  //    小程序停运前这些命令只回一段静态说明，现在由本地状态生成真结果。
  if (reply && replySource === 'command_defs' && cmdInfo) {
    try {
      const op = await localRuntime.runLocalOp(db, content, cmdInfo, localCtx)
      if (op && op.text) {
        reply = op.text
        replySource = 'local_op:' + op.kind
        // 「铲除」命令本身不带键盘：一键铲除成功后补回花园游戏按钮栏，
        // 否则点一次按钮就再也看不到任何操作入口。
        if (op.kind === 'clear_all' && !officialKeyboard) {
          try {
            const g = replyCatalog.matchCommand('花园游戏')
            if (g && g.keyboard) officialKeyboard = keyboardLib.toOfficial(g.keyboard)
          } catch (e) { /* 回退纯文本，不阻断回复 */ }
        }
      }
    } catch (e) {
      log(String(cred.appId), '本机花园操作失败：' + String((e && e.message) || e))
    }
  }

  // ③c 文件夹插件（通用）：放在静态 command_defs 之后、AI 之前。
  //    「红烧肉」「菜谱 番茄炒蛋」这类文本前面所有层级都不命中，旧链路只会进 AI 或
  //    兜底菜单。现在由插件自己 claim() 明确认领后才执行，未认领绝不劫持聊天。
  //    用户自定义模板 / 识图 / 种植 / 定位 / 群工具 / 221 条命令优先级全部不变。
  //    插件已认领但执行失败也如实回一句原因，不静默吞掉变成 AI 回复。
  if (!reply && content && !isPureImage) {
    try {
      const s = await historyScope(db, cred.appId)
      // botAppId 用网关自己的凭据（= 登录态激活机器人 AppID），不借 user_bots 的
      // 历史别名字段，保证与插件中心 toggle 写入的 scope(user) 是同一把键。
      const pr = await pluginMessage.resolve(db, content, {
        botAppId: cred.appId, ownerUserId: s.uid,
        openid, groupOpenid, isC2C, msgId
      })
      if (pr && pr.claimed && pr.content) {
        reply = pr.content
        replySource = pr.source || 'plugin'
        if (pr.markdown) markdownReply = true
        // 插件自带的菜单键盘（如星座运势的周期切换按钮）：原样转官方结构并走 Markdown 富媒体下发。
        if (pr.keyboard && Array.isArray(pr.keyboard) && pr.keyboard.length) {
          officialKeyboard = keyboardLib.toOfficial(pr.keyboard)
          markdownReply = true
        }
        // 图文卡封面只记原因短语（不含 URL / 凭据），便于实机定位「为什么没图」。
        if (pr.coverReason) log(String(cred.appId), '图文卡封面 ' + pr.coverReason)
      }
    } catch (e) {
      log(String(cred.appId), '文件夹插件消息链异常：' + String((e && e.message) || e))
    }
  }

  // ③c 群工具「功能项」兜底卡（主人 2026-11-17）：
  //     分类页里有这个按钮，但整条链（模板 / 群工具 / 命令库 / 插件）都没人接
  //     的口令（打赏 / 求签 / 花语占卜 / #公告# 之类），以前会掉进 AI 或彻底静默，
  //     用户点完不知道发生了什么。这里按真源回一张如实卡片 + 「返回分类 / 主菜单」，
  //     不装成功、不编内容。放在插件链之后，绝不抢插件已认领的口令。
  if (!reply) {
    try {
      const card = replyCatalog.groupItemCardForBot(content)
      if (card) {
        reply = card.r
        replySource = 'group_item_card'
        cmdInfo = card.item ? { name: card.item.cmd, module: 'group_tools', arg: '' } : cmdInfo
        if (card.k) officialKeyboard = keyboardLib.toOfficial(card.k)
      }
    } catch (e) { /* 兜底卡异常不影响后续 AI / 菜单兜底 */ }
  }

  // ③b 群工具功能项键盘兜底（主人 2026-11-17）：
  //     ① 模板 / ② 群工具（真实数据）/ ③ 命令库 任一层给出回复但**没带键盘**时，
  //     按该口令补挂「功能动作 + 返回分类 + 主菜单」。点「互动娱乐 → 养成 / 群签到」
  //     这类功能后消息里没有按钮、点完就断的问题在这里统一收口。
  //     只对群工具/命令库来源生效，正文一字不改，AI 自由文本与外链卡片不掺和。
  if (reply && !officialKeyboard &&
      (replySource === 'command_defs' || replySource === 'menu_category' ||
       replySource.indexOf('grouptool:') === 0)) {
    try {
      const ikb = replyCatalog.groupItemKeyboardForBot((cmdInfo && cmdInfo.name) || content)
      if (ikb) officialKeyboard = keyboardLib.toOfficial(ikb)
    } catch (e) { /* 功能键盘异常不影响正常回复 */ }
  }

  // ④ 桌面端原有自定义命令 / 问候 / 帮助精确命中
  if (!reply) reply = await replyEngine.buildStrict(db, { appId: cred.appId, text: content })
  // AI 诊断：以前这里用空 catch 吞掉一切异常、失败也只回固定菜单，
  // 结果「设置页显示已开启、群里却回菜单」完全查不到原因。现在把原因留痕，
  // 但绝不含密钥、不含用户正文（只记原因短语与长度）。
  let aiReason = ''
  if (!reply) {
    let aiRes = null
    try {
      const s = await historyScope(db, cred.appId)
      aiRes = await aiService.replyFor(db, {
        scope: { uid: s.uid, botAppId: s.botAppId, appId: cred.appId },
        text: content, isGroup, openid, groupOpenid
      })
    } catch (e) {
      aiReason = 'AI 链路异常：' + String((e && e.message) || e)
      log(String(cred.appId), aiReason)
    }
    if (aiRes && aiRes.skip) return          // 冷却：静默，防刷屏 / 防 bot→bot 连锁
    if (aiRes && aiRes.text) {
      reply = aiRes.text
      replySource = 'ai' + (aiRes.retried ? ':retry' : '')
    } else {
      aiReason = (aiRes && aiRes.reason) || aiReason || 'AI 未返回内容'
      log(String(cred.appId), 'AI 自动回复未生效（回落命令菜单）：' + aiReason)
    }
  }
  if (!reply) {
    reply = await replyEngine.build(db, { appId: cred.appId, text: content })
    if (reply) replySource = 'fallback_menu'
  }
  if (!reply) return

  // ⑤ 统一渲染：由本机数据填充所有 {占位符}、重建留空的段落、替换指向已停运
  //    小程序的过期引导。AI 自由文本不参与（避免把用户正文里的花括号当模板）。
  //    commandDefs 的文案 / 键盘 / 别名完全不改，只在这一层做「数据注入」。
  //    百度识图结果里的名称 / 百科摘要都是上游真实文本，不参与模板占位符注入。
  //    文件夹插件的 replyText 是插件自己拼好的最终文案（可能含花括号/代码块），
  //    同样不参与模板占位符注入，避免被当成本机变量误替换。
  if (replySource.indexOf('ai') !== 0 &&
      replySource.indexOf('baidu_vision') !== 0 &&
      replySource.indexOf('history_today') !== 0 &&
      replySource.indexOf('plugin:') !== 0) {
    try {
      const rendered = await localRuntime.renderReply(db, reply, {
        botAppId: cred.appId, openid, groupOpenid, nick: '', msgId,
        matched: cmdInfo ? cmdInfo.name : '',
        arg: cmdInfo ? cmdInfo.arg : '',
        module: cmdInfo ? cmdInfo.module : '',
        source: replySource,
        content: contentOverrides
      })
      reply = rendered.text
      officialKeyboard = localRuntime.renderKeyboard(officialKeyboard, {
        matched: cmdInfo ? cmdInfo.name : '',
        arg: cmdInfo ? cmdInfo.arg : '',
        module: cmdInfo ? cmdInfo.module : '',
        source: replySource
      })
    } catch (e) {
      log(String(cred.appId), '本机数据渲染失败（原文下发）：' + String((e && e.message) || e))
    }
  }

  let out
  try {
    if (isChannelDm) {
      // 🚨 频道私信是独立端点 POST /dms/{guild_id}/messages，guild_id 是**私信会话 id**，
      //    不是频道 id。拿去打 /channels/{id}/messages 必被上游拒。
      //    与子频道一样必须带 msg_id 才是被动回复（私信主动消息每人每天只有 2 条）。
      // 🚨 私信客户端把 embed 渲染成「只有标题的白卡、正文空白」，故私信回复走 content 纯文本
      //    （子频道仍用 embed）。msg_id 仍是被动回复凭据，缺则 dmBodyOf 返回 null → 不发。
      const body = channelReply.dmBodyOf(reply, msgId, officialKeyboard)
      out = body
        ? await qq.withBotCredential(cred, () => channelApi.sendDmsMessage(guildId, body))
        : { ok: false, error: '私信回复正文为空，未发送（不退化主动消息）' }
    } else if (isChannel) {
      // 🚨 频道走独立端点 /channels/{channel_id}/messages（官方无 /v2 前缀），
      //    且**必须**带 msg_id 才是被动回复：不带就是主动消息 → 进人工审核（304023）、
      //    每天只有 20 条配额、审核通过前频道里看不到。
      //    keyboard 一律丢弃（频道字段集里没有它，传了必回 304057）；
      //    结构化内容只能靠 embed，正文由 channelReply 净化成纯文本再入卡片。
      const body = channelReply.channelBodyOf(reply, msgId, { keyboard: officialKeyboard })
      out = body
        ? await qq.withBotCredential(cred, () => qq.sendChannelMessage(channelId, body))
        : { ok: false, error: '频道回复正文为空，未发送（不退化主动消息）' }
    } else {
      out = await qq.withBotCredential(cred, () => (
        // 命中带按钮的模板/命令、或百度识图结果 → 用 msg_type=2 Markdown 下发；
        // 纯文本仍走原来的被动回复路径（不改既有行为，冒烟断言不受影响）。
        (officialKeyboard || markdownReply)
          ? qq.sendRichMessage({
              isC2C, target: isC2C ? openid : groupOpenid,
              content: reply, keyboard: officialKeyboard,
              msgType: 'markdown', msgId
            })
          : (isC2C
              ? qq.sendC2cMessage(openid, reply, 'text', null, msgId)
              : qq.sendGroupMessage(groupOpenid, reply, 0, msgId))
      ))
    }
  } catch (e) {
    out = { ok: false, error: String((e && e.message) || e) }
  }
  // 频道返回体在 safe() 的 data 里（sendChannelMessage 是统一 safe 包装）；
  // 私信是独立端点 channelApi.sendDmsMessage，审核态字段直接挂在 out 上。
  // 审核中（304023/304024）官方只给 audit_id，这里显式带出，UI/日志可如实展示「未送达」。
  const chanData = (out && out.data) || {}
  const outDelivered = isChanScene ? (chanData.delivered !== false && (!out || out.delivered !== false)) : true
  const outId = String((out && (out.messageId || out.message_id)) ||
    chanData.message_id || chanData.auditId || (out && out.auditId) || '')

  try {
    await db.collection(collName).insertOne({
      botAppId: cred.appId, appId: cred.appId,
      direction: 'out', msgId: outId,
      replyTo: msgId, openid, groupOpenid,
      channelId: channelId || '', guildId: guildId || '',
      scene: isChannelDm ? 'dm' : (isChannel ? 'channel' : ''),
      content: reply, ok: !!(out && out.ok !== false), error: (out && out.error) || '',
      // 群聊也留档「这条回复挂了哪些按钮 / 是不是 Markdown」：群消息页与 QQ 端要保持同一条消息同一种形态。
      // 频道没有 keyboard 字段（传了必回 304057），所以频道场景一律不写。
      keyboard: (!isChanScene && officialKeyboard) ? officialKeyboard : null,
      msgType: (!isChanScene && (officialKeyboard || markdownReply)) ? 'markdown' : 'text',
      // 频道：delivered=false 表示平台排队等人工审核（审核通过前频道里看不到），
      // 私信：channelApi 把审核态直接挂在 out 上，同样必须落库，
      // 这条必须留档，否则事后查「为什么对方没收到」永远说不清。
      delivered: outDelivered,
      auditPending: isChannel ? (chanData.auditPending === true || chanData.audit === true)
        : (isChannelDm ? (!!out && (out.auditPending === true || out.audit === true)) : false),
      auditId: isChannel ? String(chanData.auditId || '')
        : (isChannelDm ? String((out && out.auditId) || '') : ''),
      // 诊断字段：一眼看出这条回复是 AI / 命令 / 兜底菜单，以及 AI 为何没生效
      replySource: replySource || 'template',
      aiError: aiReason ? String(aiReason).slice(0, 240) : '',
      createdAt: new Date()
    })
    await db.collection('user_bots').updateOne(
      { appId: cred.appId },
      { $set: { lastEventAt: new Date(), lastReplyAt: new Date() } }
    ).catch(() => {})
  } catch (e) { /* 忽略 */ }

  if (isC2C) {
    await mirrorC2cHistory(db, cred, {
      direction: 'out', openid, content: reply,
      // 与 QQ 端一致的完整形态：正文是否 Markdown、这条回复挂了哪些按钮
      msgType: (officialKeyboard || markdownReply) ? 'markdown' : 'text',
      keyboard: officialKeyboard || null,
      ok: !!(out && out.ok !== false),
      messageId: (out && (out.messageId || out.message_id)) || '',
      // 出站消息本身可能拿不到 message_id（发送失败），用「回复的是哪条」做幂等键
      srcId: 'out:' + msgId
    })
  }
}

/* ── 多机器人管理 ── */

const registry = new Map()   // appId -> BotGateway

// 读该机器人的 Intents 配置（设置页那 6 个复选框），没配就用默认集合
async function intentsFor(db, appId) {
  try {
    const row = await db.collection('bot_config').findOne({ botAppId: appId, type: 'intents_config' })
    const cfg = (row && row.intents) || null
    if (!cfg) return DEFAULT_INTENTS
    // 频道 @消息（PUBLIC_GUILD_MESSAGES）是官方基础权限，缺省必须开着：老配置里没有这个 key，
    // 用 `!!cfg` 判断会把它当「关闭」，子频道里 @机器人 就收不到事件（连日志都没有）。
    // 只有用户显式关掉（=== false）才真的不订阅。
    let bits = INTENT_BITS.GUILDS
    if (cfg.PUBLIC_GUILD_MESSAGES !== false) bits |= INTENT_BITS.PUBLIC_GUILD_MESSAGES
    if (cfg.GUILD_MEMBERS) bits |= INTENT_BITS.GUILD_MEMBERS
    if (cfg.GUILD_MESSAGES) bits |= INTENT_BITS.GUILD_MESSAGES
    if (cfg.DIRECT_MESSAGE) bits |= INTENT_BITS.DIRECT_MESSAGE
    // 群@ 与单聊共用 1<<25：任一勾选即订阅
    if (cfg.GROUP_AT_MESSAGE_CREATE || cfg.C2C_MESSAGE_CREATE) bits |= INTENT_BITS.GROUP_AND_C2C_EVENT
    return bits
  } catch (e) {
    return DEFAULT_INTENTS
  }
}

async function startAll(db) {
  if (String(process.env.GATEWAY_OFF || '') === '1') {
    console.log('[gateway] GATEWAY_OFF=1：本进程不连接事件网关')
    return []
  }
  let bots = []
  try {
    bots = await db.collection('user_bots')
      .find({ isActive: true, appSecret: { $exists: true, $ne: '' } })
      .toArray()
  } catch (e) {
    console.warn('[gateway] 读取机器人失败：' + ((e && e.message) || e))
    return []
  }
  const started = []
  const skipped = []
  for (const b of bots) {
    const appId = String(b.appId || '')
    if (!/^\d{8,12}$/.test(appId)) continue     // 跳过演示数据（bot_demo_1 这类）
    // QQ 的 AppSecret 是 32 位；库里那些 len=1/12/15 的是早期冒烟测试留下的假数据，
    // 连上去只会每 30~60s 报一次 100016，把真实问题埋掉。
    if (String(b.appSecret || '').length < 16) { skipped.push(appId); continue }
    if (registry.has(appId)) continue
    const intents = await intentsFor(db, appId)
    // 🚨 真库已勾选「频道私信 / 频道全部消息」时必须保留特权位：构造函数默认剔除 bit9/bit12，
    //    会 DIRECT_MESSAGE_CREATE 一条都收不到 ⇒ AI 回复链根本无从触发（单聊/群聊 bit25 不受影响）。
    //    平台若未开通该权限，下面 4014 降级阶梯会自动砍掉这两位再重连，不会连累单聊/群聊。
    const g = new BotGateway({ appId, secret: String(b.appSecret), intents, db,
      allowPrivileged: !!(intents & PRIVILEGED_BITS) })
    registry.set(appId, g)
    g.start()
    started.push(appId)
  }
  if (skipped.length) console.log('[gateway] 跳过 ' + skipped.length + ' 台疑似占位凭据的机器人：' + skipped.slice(0, 5).join(', ') + (skipped.length > 5 ? ' …' : ''))
  if (started.length) console.log('[gateway] 已启动 ' + started.length + ' 个机器人连接：' + started.join(', '))
  else console.log('[gateway] 没有可连接的机器人（需 isActive + AppSecret）')
  return started
}

function statusAll() {
  return [...registry.values()].map((g) => g.status())
}

// 界面「重连」按钮用：停掉旧的、重建（改了 secret / intents 后必须重建）
async function restart(db, appId) {
  const old = registry.get(appId)
  if (old) { old.stop(); registry.delete(appId) }
  const b = await db.collection('user_bots').findOne({ appId: String(appId) })
  if (!b || !b.appSecret) return { ok: false, error: '机器人不存在或没有 AppSecret' }
  const intents = await intentsFor(db, String(appId))
  // 与 startAll 同口径：界面「重连」后也要按真库订阅配置保留 bit12/bit9。
  const g = new BotGateway({ appId: String(appId), secret: String(b.appSecret), intents, db,
    allowPrivileged: !!(intents & PRIVILEGED_BITS) })
  registry.set(String(appId), g)
  g.start()
  return { ok: true, status: g.status() }
}

function stopAll() {
  for (const g of registry.values()) g.stop()
  registry.clear()
}

// 只停一台（切换激活机器人时，旧的那台必须断开，否则两台同时在收消息）
function stopOne(appId) {
  const id = String(appId)
  const g = registry.get(id)
  if (g) { g.stop(); registry.delete(id) }
}

module.exports = {
  BotGateway, startAll, stopAll, stopOne, statusAll, restart, intentsFor, handleIncoming,
  handleInteractionEvent,
  INTENT_BITS, DEFAULT_INTENTS, SAFE_INTENTS,
  // 供 server/scripts/verify-gateway-fuse.js 真跑：禁止把永久性错误又改回无限重试
  isPermanentError, PERMANENT_ERRORS
}
