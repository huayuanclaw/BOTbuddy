// BOTbuddy 个人工作台 · 发布包入口
// ---------------------------------------------------------------------------
// 只做两件事：① 在 require 任何业务模块之前注入环境变量；② 启动原后端。
// 业务逻辑、action 表、鉴权、数据层全部来自 runtime/server/src（由 scripts/sync.js
// 从 server/src 原样复制），这里不复制、不重写，避免「两端行为漂移」。
//
// 发布到 WorkBuddy 时：directory = 本目录，startCmd = "node index.js"，
// 服务监听 process.env.PORT 并绑定 0.0.0.0（由 runtime/server/src/index.js 完成）。

const path = require('path')
const ROOT = __dirname

// 🚨 顺序铁律：server/src/db.js 在**模块顶层**就把 MONGO_URI / PERSIST_COLLS
// 读成常量，晚一行注入就静默不生效（且不报错）。必须在任何 require('./runtime/...') 之前。
process.env.WORKBENCH_ROOT = ROOT
process.env.WORKBENCH_MODE = '1'
// 云端文档持久化：业务集合存到 workbench_docs，发布沙箱重建后数据不丢。
// 桌面版不设此变量，仍走原来的 MongoDB / 内存集合路径，零回归。
if (!process.env.BOTBUDDY_CLOUD_DB) process.env.BOTBUDDY_CLOUD_DB = '1'
process.env.WORKBENCH_STATIC_DIR = path.join(ROOT, 'public')
process.env.BOTBUDDY_DATA_DIR = path.join(ROOT, 'data')
process.env.BOTBUDDY_PERSIST_DIR = path.join(ROOT, 'data')
// 默认全集合落盘：共享给多用户后，进程重启不能丢配置 / 订阅 / 任务。
// 桌面版不设此变量 ⇒ 仍只落 users，零回归。
if (!process.env.BOTBUDDY_PERSIST_COLLS) process.env.BOTBUDDY_PERSIST_COLLS = '*'

// 🚨 JWT 密钥跨发布引导（平台发布不提供环境变量注入）：
// 未注入 JWT_SECRET 时，先读云数据库 _system/jwt_secret（跨容器持久）；
// 云端不可用再退回 data/.jwt-secret；都没有才生成 48 字节强随机值并写回两处。
// 必须在 require 业务模块前完成（server/src/auth.js 在模块顶层把 SECRET 读成常量）。
async function ensureJwtSecret() {
  const crypto = require('crypto')
  const fs = require('fs')
  const cloudDb = require('./runtime/server/src/cloudDb')
  const secretFile = path.join(ROOT, 'data', '.jwt-secret')
  let cloudSecret = ''
  if (cloudDb.enabled()) {
    try { cloudSecret = await cloudDb.getSystemValue('jwt_secret') || '' }
    catch (e) { console.warn('[workbench] 云端 JWT 密钥读取失败（回退本地）：' + ((e && e.message) || e)) }
  }
  // 优先级：云端 > 平台注入 > 本地文件 > 新生成。
  // 云端一旦有值就以其为准，保证容器重建后已签发 token 继续有效。
  let secret = cloudSecret
  if (secret.length < 32) secret = String(process.env.JWT_SECRET || '')
  if (secret.length < 32) {
    try { secret = fs.readFileSync(secretFile, 'utf8').trim() } catch (e) { /* 首次启动无文件 */ }
  }
  if (secret.length < 32) secret = crypto.randomBytes(48).toString('hex')
  // 无论密钥来自哪里，只要云端还没有就写一份（修复：平台注入密钥时原来直接 return，
  // 导致云端永远没有副本，下次容器重建又换一把钥匙 ⇒ 全体用户被迫重新登录）。
  if (cloudDb.enabled() && cloudSecret.length < 32) {
    try { await cloudDb.setSystemValue('jwt_secret', secret) }
    catch (e) { console.warn('[workbench] JWT 密钥写入云端失败：' + ((e && e.message) || e)) }
  }
  try {
    fs.mkdirSync(path.dirname(secretFile), { recursive: true })
    fs.writeFileSync(secretFile, secret, { mode: 0o600 })
  } catch (e) {
    console.warn('[workbench] JWT 密钥本地持久化失败（本次仍用内存值）：' + ((e && e.message) || e))
  }
  process.env.JWT_SECRET = secret
}

// 发布沙箱只有一个 HTTP 端口，没有 MongoDB。
// 2026-11-23 线上探针 /workbench/ws-probe 实测：沙箱能连真实 QQ 网关并保持长连接
// （cloudGatewayFeasible=true，握手 162ms / 保持 6113ms + 2 次心跳），证实云端可承载
// 机器人 WebSocket 长连接。因此默认开启事件网关（GATEWAY_OFF=0），让「我的机器人」
// 绑定真实 AppID/AppSecret 后即可上线；未绑定/无有效凭据时 startAll 会自行跳过，不报错。
// 调度器同样默认开启：云端是单实例（无多实例重复推送风险），开启后订阅日报 / 定时
// 群发 / 任务补跑才真正工作，环境自检的「定时调度器」也会转绿。
if (!process.env.GATEWAY_OFF) process.env.GATEWAY_OFF = '0'
if (!process.env.SCHEDULER_OFF) process.env.SCHEDULER_OFF = '0'

// ⚠️ 不设 MONGO_URI：db.js 会尝试 require('mongodb')（发布包刻意不装该驱动，
//    以免被发布预检查判为「依赖外部数据库」），失败后按既有逻辑自动降级到
//    文件型 JSON 集合。这是原项目自带的降级路径，不是新写的第二套存储。
// ⚠️ 不创建 .env：根目录 server/.env 含指向本机的数据库连接串，
//    随包上传会触发发布预检查拒绝。JWT 密钥走上面的自包含引导，其它密钥不要入包。
//    （此处刻意不写出该连接串字面量，避免被预检查文本扫描误命中。）

// 必须先等 JWT 密钥从云端读出，再加载后端（auth.js 顶层固化 SECRET）。
ensureJwtSecret()
  .then(() => require('./runtime/server/src/index.js'))
  .catch((e) => { console.error('[workbench] 启动失败：', e); process.exit(1) })
