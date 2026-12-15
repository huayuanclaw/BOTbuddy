// BOTbuddy 自托管后端入口：替代 CloudBase 三云函数。
// - POST /api          → action 调度器（等价 wx.cloud.callFunction qq-bot-api）
// - POST /webhook/qq   → 等价 qq-bot-webhook（QQ 开放平台回调）
// - GET  /health       → 健康检查

// 🚨 必须在 require('./db') 之前加载 .env：
//    db.js 在**模块顶层**就把 `process.env.MONGO_URI` 读成了常量，
//    晚一行加载 .env，配置就永远不生效 —— 而且不报错，只是静默连默认的 127.0.0.1:27017，
//    极难排查。所以这段必须在所有业务 require 之前。
//    用 Node 内置的 process.loadEnvFile（Node ≥20.12），不引入 dotenv 依赖；
//    .env 不存在是正常情况（CI / 纯开发），不能因此启动失败。
;(function loadDotEnv() {
  const path = require('path')
  const fs = require('fs')
  // 打包改造：优先读可写 data 里的 .env（paths.js 复制的种子模板），
  // 其次兼容 server/.env（开发态 / 资源目录随包），最后原 server/.env。
  const candidates = [
    process.env.BOTBUDDY_DATA_DIR && path.join(process.env.BOTBUDDY_DATA_DIR, '.env'),
    path.join(__dirname, '..', '.env')
  ].filter(Boolean)
  const file = candidates.find(p => { try { return fs.existsSync(p) } catch (e) { return false } }) || candidates[0]
  if (typeof process.loadEnvFile !== 'function') {
    console.warn('[env] 当前 Node 不支持 process.loadEnvFile（需 ≥20.12），.env 未加载')
    return
  }
  try {
    process.loadEnvFile(file)
    console.log('[env] 已加载 ' + file)
  } catch (e) {
    // ENOENT = 没有 .env，属于正常；其他错误（编码/权限）要能看见
    if (e && e.code !== 'ENOENT') console.warn('[env] 加载失败：' + e.message)
  }
})()

const express = require('express')
const cors = require('cors')
const db = require('./db')
const { authUser } = require('./auth')
const { dispatch, PUBLIC } = require('./actions')
const { handleWebhook } = require('./webhook')
const qq = require('./qqClient')
const { buildFingerprint } = require('./buildFingerprint')
const avatarStore = require('./avatarStore')
const runLog = require('./runLog')

// 运行日志：只记「失败」与「关键写操作」，高频读接口（含日志页自己的轮询）一律不记，
// 否则日志页每 10s 刷新一次就会写一条，自己的轮询把自己刷满。
// command/run 与 report/generate 自己在 commands.js / control.js 写了更具体的日志，
// 这里再写一条「执行操作」就成了双份，一并排除。
const LOG_IGNORE = /^(log\/|dashboard\/|system\/|auth\/session|slice\/|env\/|config\/read|control\/status|cmd\/history|ai\/logs|ai\/diagnose|group\/diagnose|group\/events|mybot\/list|command\/run|report\/generate|.*\/(list|get|status|stats|logs|history|diagnose|check)$)/
const LOG_MUTATION = /(set|save|add|update|delete|remove|create|toggle|send|generate|sync|switch|verify|test|dispatch|clear|publish|push|import|claim|restart|run|apply|enable|disable|reset|bind|unbind|refresh|stop|start|reload|command|approve|reject)$/i
const WEBHOOK_REJECTS = ['unknown-appid', 'not-configured', 'skew', 'bad-signature', 'bad-callback-verify']

const app = express()
// 头像直传的本地文件静态出口。必须早于工作台兜底路由安装，否则 /avatars/xxx.png
// 会被 HashRouter 的未知 GET 兜底吞掉。文件名随机且只允许下面这一层，不含目录穿越。
app.use('/avatars', express.static(avatarStore.avatarDir(), {
  index: false,
  maxAge: '1d',
  fallthrough: true,
  setHeaders(res) { res.setHeader('Cache-Control', 'public, max-age=86400') }
}))
// 代码指纹在进程启动时算一次即可：进程内的 handler 表不会变，变了就该由守护换进程。
// 旧版后端只返回 {ok,ts}，守护会把「没有 build」判成版本落后并自动重启。
const BUILD_ID = (() => {
  try { return buildFingerprint() } catch (e) {
    console.warn('[health] 代码指纹计算失败：' + ((e && e.message) || e))
    return ''
  }
})()
const STARTED_AT = Date.now()
app.use(cors())
// 🚨 rawBody 是 QQ webhook 验签的**唯一合法输入**：
//    验签要求「X-Signature-Timestamp + 原始请求体字节」。JSON.parse 之后再 stringify
//    会因为键顺序/空格/数字精度变化导致签名对不上，而且报错看起来像「密钥不对」，极难排查。
//    只在 webhook 路径上留副本，避免所有 5MB 请求都多占一份内存。
app.use(express.json({
  limit: '50mb',
  verify: (req, _res, buf) => {
    if (req.originalUrl && req.originalUrl.indexOf('/webhook/qq') === 0) req.rawBody = Buffer.from(buf)
  }
}))

// ── 个人工作台（可选，默认关闭）────────────────────────────────────────────
// WORKBENCH_MODE=1 时，在同一 Express 进程内额外托管前端静态资源、工作台元接口
// 与共享策略门控；桌面版 / 原有启动链路不设该变量 ⇒ 本段完全不执行，
// POST /api、POST /webhook/qq、GET /health 的契约零改动。
// 🚨 必须在 app.post('/api') 注册之前安装：共享策略中间件要先于业务 handler 执行。
let WORKBENCH = null
if (String(process.env.WORKBENCH_MODE || '') === '1') {
  try {
    WORKBENCH = require('./workbench')
    WORKBENCH.install(app, { BUILD_ID, STARTED_AT })
  } catch (e) {
    console.warn('[workbench] 挂载失败（后端其余能力不受影响）：' + ((e && e.message) || e))
  }
}

async function start() {
  await db.connect()

  // 打包快照：首次启动时把随包业务配置导入新机器的 MongoDB（幂等，绝不覆盖已有数据）。
  // 必须在 db.connect() 之后（演示种子已播）、API 监听之前（用户第一眼看到的就是真实数据）。
  try {
    await require('./seedImport').importSeed(db.db())
  } catch (e) {
    console.warn('[seed] 导入 skipped（不影响启动）：' + ((e && e.message) || e))
  }

  // 主 API：单一 action 入口
  app.post('/api', async (req, res) => {
    const payload = req.body || {}
    const action = payload.action
    if (!action) return res.json({ ok: false, code: 400, message: '缺少 action' })

    // 登录态校验（等价小程序 handler 的 event.token 校验）
    let user = null
    if (PUBLIC.indexOf(action) < 0) {
      user = await authUser(payload)
      if (!user) return res.json({ ok: false, code: 401, message: '未登录或登录已过期' })
    }

    // 🚨 凭据注入：QQ AppID/AppSecret 存在 user_bots（每台机器人一份），不在 .env。
    //    不注入的话，qqClient 只能看到 .env（空的）⇒ configured 恒 false ⇒
    //    界面显示「未配置（降级）」、校验凭证永远跳过、发消息全走 MOCK。
    //    归属铁律：只认「当前用户 + isActive」查出来的那条，且必须与 authUser 解析的
    //    botAppId 一致；对不上就当没有凭据（绝不回退系统机器人/环境变量）。
    let botCred = null
    if (user && user.botAppId) {
      try {
        const bot = await db.collection('user_bots').findOne({ ownerUserId: user.uid, isActive: true })
        // 查询条件本身就是「当前用户 + 唯一激活」，所以查出来的那条就是归属所在。
        // ⚠️ 不要再用 botAppId === bot.appId 做硬比对：历史种子数据的 botAppId 是演示值
        //    （bot_demo_1），拿它跟真实 appId 比必然不等 ⇒ 凭据被判为不匹配 ⇒ 又退回未配置。
        //    凭据属于 appId，这里以 appId 为准。
        if (bot && bot.appSecret) {
          botCred = {
            appId: String(bot.appId),
            secret: String(bot.appSecret),
            environment: bot.environment === 'sandbox' ? 'sandbox' : 'production',
            source: 'bot'
          }
          if (bot.botAppId && String(bot.botAppId) !== String(bot.appId)) {
            console.warn('[api] 机器人 ' + bot.appId + ' 的 botAppId(' + bot.botAppId + ') 与 appId 不一致，凭据按 appId 使用')
          }
        }
      } catch (e) {
        console.warn('[api] 读取机器人凭据失败，本次按未配置处理:', e && e.message)
      }
    }

    try {
      const result = await qq.withBotCredential(botCred, () =>
        dispatch(action, { payload, user, coll: db.collection.bind(db), qqCredential: botCred, req })
      )
      // 统一运行日志：失败必记，关键写操作记 INFO；user 为 null（PUBLIC 接口）时不写，
      // 因为无归属的日志既违反双键隔离，也永远不会被任何账号看到。
      if (user && !LOG_IGNORE.test(action)) {
        const failed = !result || result.ok === false
        if (failed || LOG_MUTATION.test(action)) {
          await runLog.writeForUser(db, user, failed ? 'ERROR' : 'INFO', 'api:' + action,
            (failed ? '操作失败 ' : '执行操作 ') + action + '：' +
            String((result && result.message) || '无响应').slice(0, 160))
        }
      }
      res.json(result)
    } catch (err) {
      console.error('[api]', action, '异常:', err)
      if (user) await runLog.writeForUser(db, user, 'ERROR', 'api:' + action,
        '接口异常 ' + action + '：' + String((err && err.message) || err).slice(0, 160))
      res.json({ ok: false, code: 500, message: '服务器内部错误' })
    }
  })

  // QQ 机器人 webhook（等价 qq-bot-webhook）：验签 → op=13 回调地址验证 → 事件去重落库 → 分发
  app.post('/webhook/qq', async (req, res) => {
    try {
      const out = await handleWebhook(db, {
        headers: req.headers,
        rawBody: req.rawBody,
        body: req.body,
        // 多机器人共用同一个回调 URL 时，用 ?appId= 定位是哪台机器人（各自的 App Secret）
        appId: (req.query && req.query.appId) || ''
      })
      const ex = out.extra || {}
      // 回调定位：query appId 或官方请求头 X-Bot-Appid；没有 appId 就不写日志（fail-closed）。
      const webhookAppId = String((req.query && req.query.appId) || req.headers['x-bot-appid'] || '')
      // 只把「值得人看」的分支打出来，正常事件入库不打（否则每分钟刷屏）
      if (ex.reason && WEBHOOK_REJECTS.indexOf(ex.reason) >= 0) {
        console.warn('[webhook] 拒绝回调：' + ex.reason + (ex.detail ? ' · ' + ex.detail : ''))
        await runLog.writeForApp(db, webhookAppId, 'ERROR', 'webhook',
          '回调被拒绝（' + ex.reason + '）' + (ex.detail ? '：' + String(ex.detail).slice(0, 120) : ''))
      } else if (ex.reason === 'callback-verify-ok') {
        await runLog.writeForApp(db, webhookAppId || ex.appId, 'INFO', 'webhook', '回调地址验证通过（op=13）')
      }
      // event-stored / dedup 不写：事件明细已在 webhook_events，由 log/recent 聚合展示，避免双份
      res.status(out.status).json(out.body)
    } catch (err) {
      console.error('[webhook] 处理异常:', err)
      res.status(500).json({ ok: false, code: 500, message: 'webhook 内部错误' })
    }
  })

  // P8：把 webhook 事件接到统一业务处理器，让 webhook 与 WebSocket 两条接收链路
  // 共用同一套「模板 → 群工具 → 命令库 → AI → 菜单」回复链与按钮点击响应。
  try {
    require('./eventBridge').install(db)
  } catch (e) {
    console.warn('[event-bridge] 安装失败：' + ((e && e.message) || e))
  }

  // 官方 c2c_msg_receive/reject：把「用户是否接收主动消息」的预检挂到 qqClient 的
  // 唯一单聊发送出口，覆盖 c2c/send 之外的定时推送 / 订阅 / 素材 / 点歌等全部主动路径。
  // 带 msg_id 的被动回复在 qqClient 内部不会被拦；读库失败放行，绝不冒充已知状态。
  try {
    const qqClient = require('./qqClient')
    const c2cMsgPref = require('./c2cMsgPref')
    qqClient.setProactiveGate(async ({ botAppId, openid }) => {
      if (!botAppId || !openid) return { allowed: true, reason: 'NO_SCOPE' }
      const r = await c2cMsgPref.loadDecisionOf((n) => db.collection(n), botAppId, openid)
      return r.decision
    })
  } catch (e) {
    console.warn('[c2c-msg-pref] 主动消息预检未挂载：' + ((e && e.message) || e))
  }

  // 健康检查同时报「代码版本 + PID + 启动时间」：Electron 守护靠 build 判断
  // 端口上的进程是不是当前磁盘代码，靠 pid 安全地终止旧进程（绝不盲杀端口占用者）。
  app.get('/health', (_req, res) => res.json({
    ok: true, ts: Date.now(), build: BUILD_ID, pid: process.pid, startedAt: STARTED_AT
  }))

  const port = process.env.PORT || 3000
  // 工作台 / 发布沙箱要求显式监听 PORT 并绑定 0.0.0.0；桌面版未开 WORKBENCH_MODE 时
  // 传 undefined 保持 Express 默认 host，行为与改造前完全一致。
  const host = WORKBENCH ? '0.0.0.0' : undefined
  app.listen(port, host, () => console.log('[server] BOTbuddy 后端监听 http://localhost:' + port))

  // 定时侧：node-cron 每分钟 tick，驱动订阅抓取 / 汇总 / 早报 / 关键词 / 定时任务。
  // 关闭方式：SCHEDULER_OFF=1（多进程部署时只让一个实例开，其余设此变量，避免重复推送）
  if (String(process.env.SCHEDULER_OFF || '') !== '1') {
    require('./scheduler').start(db)
  } else {
    console.log('[server] SCHEDULER_OFF=1：本进程不启动调度器')
  }

  // 事件侧：WebSocket 网关（出站连接，桌面端没有公网回调地址时唯一能收消息的路径）。
  // 关闭方式：GATEWAY_OFF=1。
  // 不等它连上再继续：凭据不对/网络不通时也要让界面能用（状态在 env/check 里如实显示）。
  try {
    await require('./qqGateway').startAll(db)
  } catch (e) {
    console.warn('[gateway] 启动失败：' + ((e && e.message) || e))
  }
}

// 退出时断开网关，避免留下僵尸连接（平台对并发连接数有限制）
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    try { require('./qqGateway').stopAll() } catch (e) {}
    process.exit(0)
  })
}

start().catch(e => { console.error('启动失败:', e); process.exit(1) })
