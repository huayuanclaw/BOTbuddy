// QQ 开放平台 v2 API 适配层（取代 qq-bot-api 内的 qq_api 调用）。
// 设计目标：
//   ① 前端契约稳定：所有方法统一返回 { ok, data?, error?, configured }
//   ② 无凭据 / MOCK 模式时 → configured:false 并给出清晰原因，绝不假装成功
//   ③ 真实接入：读 QQ_BOT_APP_ID/QQ_BOT_SECRET，按官方 OAuth 取 app_access_token 再调业务接口
//
// 真实部署时把以下环境变量填好即可启用（与 qq-bot-api 的凭据完全一致）：
//   QQ_BOT_APP_ID / QQ_BOT_SECRET
//   QQ_API_MOCK=1   → 强制走 mock（本地开发、无外网时）
const { AsyncLocalStorage } = require('async_hooks')
const crypto = require('crypto')
// 官方响应字段 / 子频道类型枚举的唯一真源（禁止在本文件自造字段名）
const F = require('./data/officialApiFields')
// 键盘最后一公里兜底：补 id / permission / enter（缺 id 的指令按钮在客户端会退化成
// 「只把文本填进输入框」，2026-11-17 点歌卡事故）。插件的路径不走 toOfficial，必须在这层兜住。
const kbLib = require('./keyboard')

const ENV_APP_ID = process.env.QQ_BOT_APP_ID || ''
const ENV_SECRET = process.env.QQ_BOT_SECRET || ''
const FORCE_MOCK = process.env.QQ_API_MOCK === '1'

// 🚨 凭据必须「按机器人」取，不能只读进程环境变量。
//    桌面端把每个机器人的 AppID/AppSecret 存在 user_bots 里（多用户/多机器人隔离），
//    早期版本只读 .env，导致「库里明明填了 Secret，界面却显示未配置、发消息全走 MOCK、
//    校验凭证永远跳过」——这是「机器人无法使用」的根本原因之一。
//    用 AsyncLocalStorage 让同一次请求内的所有 qqClient 调用都拿到同一台机器人的凭据，
//    并发请求之间不串号（普通模块级变量在 await 之后会被别的请求覆盖）。
const als = new AsyncLocalStorage()

// 单聊「主动消息」统一预检钩子（官方 c2c_msg_receive.html / c2c_msg_reject.html：
// 用户关闭主动消息后机器人无法向该用户发主动消息）。
// 🚨 必须放在这一层：主动单聊发送**不止 c2c/send** —— 定时推送、订阅、素材、点歌、
//    关键词、网络素材都直接调 sendC2cMessage。只在 action 层拦，会漏掉整条推送链。
// 由 server/src/index.js 在启动时注入（读库），默认 null ⇒ 不拦；带 msg_id 的被动回复永不拦。
let proactiveGate = null
function setProactiveGate(fn) { proactiveGate = typeof fn === 'function' ? fn : null }

function currentCred() {
  const c = als.getStore()
  if (c && c.appId && c.secret) {
    return {
      appId: String(c.appId), secret: String(c.secret),
      environment: c.environment === 'sandbox' ? 'sandbox' : 'production',
      source: c.source || 'bot'
    }
  }
  return {
    appId: ENV_APP_ID,
    secret: ENV_SECRET,
    environment: 'production',
    source: (ENV_APP_ID && ENV_SECRET) ? 'env' : 'none'
  }
}

function isMock() {
  if (FORCE_MOCK) return true
  const c = currentCred()
  return !c.appId || !c.secret
}

/** 在一次调用链内绑定某台机器人的凭据（index.js 的 /api 分发入口调用） */
function withBotCredential(cred, fn) {
  return als.run(cred || {}, fn)
}

// 🚨 2026 官方文档（wiki/develop/api-v2/dev-prepare/interface-framework/api-use.html）：
//   获取凭证 = POST https://api.bot.qq.com/app/getAppAccessToken → 返回 { access_token, expires_in }
//   （旧地址 /app/getAppToken 已被网关下线回 503；bots.qq.com 是实测仍可用的历史别名，留作兜底。）
//   openapi 统一地址 = https://api.bot.qq.com（旧 api.sgroup.qq.com 留作网络级兜底）。
const TOKEN_URLS = [
  'https://api.bot.qq.com/app/getAppAccessToken',
  'https://bots.qq.com/app/getAppAccessToken'
]
const API_BASE = 'https://api.bot.qq.com'
const API_BASE_LEGACY = 'https://api.sgroup.qq.com'
const SANDBOX_BASE = 'https://sandbox.api.sgroup.qq.com'

// 带域名兜底的 openapi 请求：主域名网络异常/网关 5xx 时自动换旧域名重试一次
async function apiFetch(path, init) {
  const bases = [apiBase(), API_BASE_LEGACY]
  let lastErr
  for (let i = 0; i < bases.length; i++) {
    try {
      const r = await fetch(bases[i] + path, init)
      if ((r.status === 502 || r.status === 503 || r.status === 504) && i < bases.length - 1) {
        lastErr = new Error('HTTP ' + r.status)
        continue
      }
      return r
    } catch (e) { lastErr = e }
  }
  throw lastErr
}

// 官方错误码 → 人话（只映射最常咬人的几个，其余原样带出）
const ERR_HINTS = {
  100016: 'App ID 或 App Secret 不正确：去 QQ 开放平台 → 机器人 → 开发设置 → 重新复制 App Secret（重置后旧值立即失效）',
  11298: '本机公网 IP 不在该机器人的 IP 白名单里：把公网 IP 加到 QQ 开放平台 → 开发设置 → IP 白名单',
  100007: '机器人未上线/被停用：先在 QQ 开放平台完成发布',
  304023: '推送消息已提交，等待平台人工审核（官方 304023 PUSH_MSG_ASYNC_OK，不是发送失败；审核通过前对方看不到）',
  304024: '回复消息已提交，等待平台人工审核（官方 304024 REPLY_MSG_ASYNC_OK，不是发送失败；审核通过前对方看不到）',
  // ㉔ 铁律：应用级未开放必须写「平台未向本应用开放」，不能写成「未获授权」误导用户去点授权
  11253: '平台未向本应用开放该接口（11253）：属于应用级权限，普通机器人无法自助开通',
  610009: '平台无此接口（610009）：调用的端点不存在，请核对官方 v2 路径',
  // 主动消息配额：QQ 官方硬限制「每个群每月 4 条主动消息」，超额直接发送失败。
  // 桌面「解析并发送」没有用户消息上下文 ⇒ 只能算主动消息 ⇒ 这是最常见的发送失败原因。
  // 必须写清「为什么发不出去 + 怎么才能发出去」，而不是让用户反复徒劳重试。
  40073001: '群主动消息超限（官方硬限制：每个群每月仅 4 条主动消息，被动回复不占额度）—— 等额度到月恢复，或改为在群里 @机器人 发链接走被动回复通道',
  40034122: '平台频控冷却中：短时间内发得太多，等冷却结束再试',
  // 撤回群/单聊消息（DELETE /v2/groups|users/.../messages/{id}）官方专用错误码（2026-11 核对）
  40061001: '撤回参数无效（官方 40061001）：message_id 格式不合法，请核对路径参数',
  306009: '用户 openid 无效（官方 306009）：单聊撤回的 user_openid 与消息不匹配',
  40061002: '消息 ID 无效（官方 40061002）：msgid 格式不正确，无法撤回',
  40062003: '无操作权限（官方 40062003）：机器人若是普通成员只能撤回自己发的消息；要撤回群成员消息需机器人为群管理员，且消息 ID 取自群事件 d.id',
  40064004: '已超出撤回时限（官方 40064004）：消息发送超过 2 分钟不可撤回',
  40064009: '消息已被其他成员撤回（官方 40064009）：无法重复操作',
  40064010: '该消息已由本机器人撤回（官方 40064010）：无法重复撤回',
  50065001: '撤回失败（官方 50065001）：上游暂时不可用，请稍后重试',
  // 用户基本信息（GET /v2/users/{user_openid}/info）官方专用错误码（11-16 新增）
  40184001: '无好友关系（官方 40184001）：用户与机器人无好友关系，无法查询资料 / 发送消息',
  // 批量移除群成员（POST /v2/groups/{gid}/batch_remove_members）官方专用错误码（2026-11 核对）
  40103011: '机器人已关闭「移除群成员」权限（官方 40103011）：到 QQ 开放平台 WEB 管理端给机器人打开「移除群成员」开关',
  40103012: '群主已关闭「移除成员」权限（官方 40103012）：需要群主在群设置里给机器人打开「移除群成员」权限',
  // ── 频道私信（DMS）官方错误码（2026-12-09 逐条对照官方错误码表）──
  // 🚨 私信「主动 vs 被动」是唯一分水岭：带 msg_id 就是被动（不限条数），
  //    不带就是主动（每个机器人每天对同一用户仅 2 条、每天累计 200 条）。
  //    官方把限频也返回成 HTTP 404，只看状态码会误判成「会话不存在」，必须按 code 判。
  304049: '私信主动消息数限频（官方硬限制：每个机器人每天对同一用户仅 2 条主动消息，被动回复不限）'
    + '——主动额度用完只能等次日恢复；想立刻发，让对方先在频道私信里给机器人发一条，5 分钟内回复即走被动通道',
  304050: '私信主动消息总量限频（官方硬限制：每个机器人每天累计 200 条主动消息，被动回复不限）——等次日恢复，或改为被动回复',
  304027: '回复的私信已过期（官方 304027）：被动回复有效期 5 分钟，超时不能再带这条 msg_id——可改发主动消息（每人每天 2 条）',
  304026: '回复的消息 id 错误（官方 304026）：msg_id 必须取自该会话里对方的入站消息',
  304028: '该消息不允许回复（官方 304028）：只能回复当前用户发给机器人的消息',
  304031: '私信已关闭（官方 304031）：对方关闭了与机器人的私信',
  304032: '私信不存在（官方 304032）：缓存的私信会话 id 已失效，需重新创建会话',
  304033: '拉取私信失败（官方 304033）：会话 id 或成员不匹配，需重新创建会话',
  304034: '不是私信成员（官方 304034）：对方不在该私信会话里，需重新创建会话',
  620003: '已经设置过该表情表态（官方 620003）',
  620004: '没有设置过该表情表态（官方 620004），无需取消',
  620006: '表情表态操作限频（官方 620006）：稍后再试',
  // 富媒体「按 URL 现取现发」：QQ 服务器自己下载失败才会回这个码，
  // 本地能看到图不代表它取得到（图源 404 / Content-Type 不对 / 防盗链 / 明文 http）。
  40093007: '富媒体文件下载失败（官方 40093007）：QQ 服务器按 URL 去取时没拿到文件'
    + '——图源可能已失效（404）、Content-Type 不是图片、或图床做了防盗链。换一张图，'
    + '或先把图下载到本地再从输入条上传',
  40093001: '富媒体文件类型不支持（官方 40093001）：换 png/jpg/gif 这类常见格式',
  40093002: '富媒体文件超过大小上限（官方 40093002）：压缩后再发'
}

// 生成分享链接（POST /v2/generate_url_link）官方错误码：文档 10001/10002/10003/10044/11004，
// Python 侧线上实测还见过 100017 / 40023001 频限（属瞬时错误，wrapper 内退避重试）。
const SHARE_LINK_ERR_HINTS = {
  10001: '请求参数异常（官方 10001）：检查 callback_data（≤32 字节）',
  10002: '请求头异常（官方 10002）：检查 Authorization / X-Union-Appid',
  10003: '查询机器人信息异常（官方 10003）：请确认机器人是否存在',
  10044: '从协议头获取 uin 失败（官方 10044）：检查 Authorization Header',
  11004: '生成分享 ARK 失败（官方 11004）：请稍后重试',
  100017: '生成分享链接超过频率限制（官方 100017）：请稍后重试',
  40023001: '生成分享链接超过频率限制（官方 40023001）：请稍后重试'
}
const SHARE_LINK_LIMIT_CODES = new Set(['100017', '40023001'])

function hintOf(code, fallback) {
  const h = ERR_HINTS[Number(code)]
  return h || fallback || ('QQ 错误码 ' + code)
}

function apiBase() {
  const c = currentCred()
  return c.environment === 'sandbox' ? SANDBOX_BASE : API_BASE
}

// token 缓存按「appId + secret 指纹」分桶：换 secret 后旧 token 必须失效，
// 只按 appId 缓存会把上一个 secret 的 token 继续用下去。
const TOKEN_CACHE = new Map()

function tokenKey(c) {
  const fp = crypto.createHash('sha1').update(String(c.secret)).digest('hex').slice(0, 8)
  return c.appId + ':' + fp
}

async function getAppToken(credOverride) {
  const c = credOverride || currentCred()
  if (!c.appId || !c.secret) throw new Error('缺少 App ID / App Secret')
  const key = tokenKey(c)
  const hit = TOKEN_CACHE.get(key)
  if (hit && Date.now() < hit.exp) return hit.token
  let lastResp = null
  for (const TOKEN_URL of TOKEN_URLS) {
    const r = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appId: c.appId, clientSecret: c.secret })
    }).catch((e) => { lastResp = e; return null })
    if (!r) continue
    const j = await r.json().catch(() => ({}))
    // 兼容两种字段：新接口回 access_token，旧文档里是 app_access_token
    const tk = j.access_token || j.app_access_token
    if (!tk) {
      // 明确的业务错误码（如 100016 secret 错误）不用换域名重试，直接抛
      if (j.code) throw new Error(hintOf(j.code, j.message))
      lastResp = new Error('取 token 失败：HTTP ' + r.status + (r.status === 503 ? '（接口地址可能又变了，检查 TOKEN_URLS）' : ''))
      continue
    }
    // 官方：token 生命周期 7200s；临近过期 60s 内再取会拿到新 token，旧 token 有 60s 重叠期。
    // 这里提前 120s 过期，留足时钟漂移余量。
    const exp = Date.now() + Math.max(60, parseInt(j.expires_in || '7200', 10) - 120) * 1000
    TOKEN_CACHE.set(key, { token: tk, exp: exp })
    return tk
  }
  throw (lastResp || new Error('取 token 失败：所有凭证接口均不可达'))
}

/** 真实校验一对凭据（校验凭证按钮用）：能换到 app_access_token 才算通过 */
async function verifyCredential(appId, secretStr) {
  if (!appId || !secretStr) return { ok: false, configured: false, error: '缺少 App ID 或 App Secret' }
  if (FORCE_MOCK) return { ok: false, configured: false, error: 'QQ_API_MOCK=1，已跳过真实校验（去掉该变量再试）' }
  try {
    const tk = await getAppToken({ appId: String(appId), secret: String(secretStr) })
    return {
      ok: true, configured: true,
      tokenLength: String(tk).length, tokenPrefix: String(tk).slice(0, 6)
    }
  } catch (e) {
    return { ok: false, configured: true, error: String((e && e.message) || e) }
  }
}

async function apiGet(path) {
  const tk = await getAppToken()
  const r = await apiFetch(path, { headers: { Authorization: 'QQBot ' + tk, 'X-Union-Appid': currentCred().appId } })
  const j = await r.json().catch(() => ({}))
  // HTTP 非 2xx 必须先判失败——官方 4xx/5xx 可能不带 body.code，只靠 code 会把失败当空成功（fail-closed）。
  if (r && r.ok === false) throw new Error('QQ API ' + path + ' → HTTP ' + r.status + ' ' + hintOf(j.code, j.message || '请求失败'))
  if (j.code && String(j.code) !== '0') throw new Error('QQ API ' + path + ' → ' + hintOf(j.code, j.message || j.code))
  return j
}

// 官方 v2 的写接口统一走 POST + JSON；错误码翻成人话（11253 必须写「平台未向本应用开放」）
async function apiPostJson(path, body) {
  const r = await apiFetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'QQBot ' + (await getAppToken()), 'X-Union-Appid': currentCred().appId },
    body: JSON.stringify(body)
  })
  const j = await r.json().catch(() => ({}))
  if (r && r.ok === false) throw new Error('QQ API ' + path + ' → HTTP ' + r.status + ' ' + hintOf(j.code, j.message || '请求失败'))
  if (j.code && String(j.code) !== '0') throw new Error('QQ API ' + path + ' → ' + hintOf(j.code, j.message || j.code))
  return j
}

// 统一包装：未配置直接返回 configured:false
function notConfigured(action) {
  return { ok: false, configured: false, error: 'QQ API 未配置（当前机器人没有 App Secret，且 .env 里也没有 QQ_BOT_APP_ID/QQ_BOT_SECRET）。' + action + ' 需要真实凭据才能在线上生效。' }
}

async function safe(fn, mock) {
  if (isMock()) return { ok: true, configured: false, data: mock, note: 'MOCK 模式：返回演示数据，未真正调用 QQ 接口' }
  try { return { ok: true, configured: true, data: await fn() } }
  catch (e) { return { ok: false, configured: true, error: String((e && e.message) || e) } }
}

// 官方 RFC3339 要求北京时区 +08:00 且不带毫秒；toISOString() 的 ...xxxZ 会被 400 拒绝
// （真机实测：`请求参数mute_expire_at无效`）。所有写入官方的到期时间统一走这里。
function rfc3339Beijing(ms) {
  const d = new Date(ms + 8 * 3600 * 1000)
  return d.toISOString().replace(/\.\d{3}Z$/, '+08:00')
}

/* ── 业务接口（均按官方 v2 路径）── */

// 群列表：QQ 官方**没有**这个接口。早期实现打 /v2/groups，必然回 610009/11253，
// 还用两条演示群冒充结果（假绿）。现在显式失败，群列表只由群事件登记（groupRegistry + group/sync）。
async function getGroupList() {
  return { ok: false, configured: true, error: 'QQ 官方未提供「机器人所在群列表」接口；群列表由已收到的群事件自动登记（group/sync）' }
}

// 生成分享链接：官方 POST /v2/generate_url_link（50 QPS，邀请用户添加机器人为好友）。
// 请求体只有 callback_data（可选）：用户通过链接加好友时原样回传给开发者。
// ⚠️ 文档表格写「32 字符」，但线上按 UTF-8 字节强制校验（Python 侧实测超 32 字节回 10001）；
//    这里按更严格的字节口径拒绝，且不做静默截断（截断会改变回传数据的语义）。
// 响应文档为 data.url；顶层可能带 retcode/code/err_code ⇒ HTTP + 业务码双检，
// 无 url / 非 http(s) / 空响应一律 fail-closed，绝不返回演示链接。
async function generateUrlLink(callbackData) {
  const raw = callbackData == null ? '' : String(callbackData)
  const bytes = raw ? Buffer.byteLength(raw, 'utf8') : 0
  if (bytes > 32) {
    return { ok: false, configured: !isMock(), error: 'callback_data 超过官方 32 字节上限（当前 ' + bytes + ' 字节），请缩短后重试。' }
  }
  if (isMock()) return notConfigured('按官方文档 POST /v2/generate_url_link 生成分享链接')
  const body = raw ? { callback_data: raw } : {}
  let lastErr = ''
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await apiFetch('/v2/generate_url_link', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'QQBot ' + (await getAppToken()), 'X-Union-Appid': currentCred().appId },
        body: JSON.stringify(body)
      })
      const j = await r.json().catch(() => ({}))
      const code = j && (j.retcode != null ? j.retcode : (j.code != null ? j.code : j.err_code))
      if (!r.ok || (code != null && String(code) !== '0')) {
        const why = SHARE_LINK_ERR_HINTS[String(code)] || (j && (j.message || j.msg)) || '上游未给出原因'
        const err = new Error('QQ API 生成分享链接 → HTTP ' + r.status + (code != null ? ' code ' + code : '') + '：' + why)
        err.shareCode = code == null ? '' : String(code)
        throw err
      }
      const url = String((j.data && j.data.url) || '')
      if (!/^https?:\/\//i.test(url)) throw new Error('官方 /generate_url_link 未返回有效 data.url（空响应或非法 URL），按 fail-closed 处理')
      return { ok: true, configured: true, data: { url }, callback_data: raw }
    } catch (e) {
      lastErr = String((e && e.message) || e)
      const code = String((e && e.shareCode) || '')
      if (SHARE_LINK_LIMIT_CODES.has(code) && attempt < 2) { await new Promise(res => setTimeout(res, 1500)); continue }
      return { ok: false, configured: true, error: lastErr }
    }
  }
  return { ok: false, configured: true, error: lastErr || '生成分享链接失败（重试 2 次后仍失败）' }
}

// 用户基本信息：官方 GET /v2/users/{user_openid}/info（10 QPS，2026-11-16 新增）。
// 响应体 4 字段：union_openid / username / avatar / allow_proactive_msg。
// 错误码 40184001「无好友关系」：真实原因透传，绝不拿本地昵称冒充官方真值。
// openid 是平台下发的 opaque 串，按项目铁律绝不 urlencode，直接拼路径（由 action safeId 白名单把门）。
async function getUserInfo(userOpenid) {
  if (!userOpenid) return { ok: false, configured: !isMock(), error: '缺少 user_openid' }
  if (isMock()) return notConfigured('按官方文档 GET /v2/users/{user_openid}/info 获取用户基本信息')
  try {
    const j = await apiGet('/v2/users/' + userOpenid + '/info')
    const d = j.data || j || {}
    if (!d || !Object.keys(d).length) {
      return { ok: false, configured: true, error: '官方 /users/{user_openid}/info 返回空响应（0 字段），按 fail-closed 处理' }
    }
    return {
      ok: true, configured: true,
      data: {
        union_openid: String(d.union_openid || ''),
        username: String(d.username || ''),
        avatar: String(d.avatar || ''),
        allow_proactive_msg: d.allow_proactive_msg === true
      }
    }
  } catch (e) {
    return { ok: false, configured: true, error: String((e && e.message) || e) }
  }
}

// 群信息：官方 GET /v2/groups/{group_openid}/info（30 QPM，11253 白名单能力）。
// 官方文档响应体 7 字段（2026-11-16 新增 union_group_openid）；旧实现自造 member_count / max_member_count 永远读不到人数，
// 且 MOCK 返回「演示群」属编造 ⇒ 这里按文档逐字映射，无凭据/失败一律 fail-closed。
// 官方错误码 11253 原文：应用无接口访问权限，该接口仅白名单机器人可用，请联系平台运营申请权限。
async function getGroupInfo(groupOpenid) {
  if (!groupOpenid) return { ok: false, configured: !isMock(), error: '缺少 group_openid' }
  if (isMock()) return notConfigured('按官方文档 GET /v2/groups/{group_openid}/info 获取群信息')
  try {
    const j = await apiGet('/v2/groups/' + groupOpenid + '/info')
    const d = j.data || j || {}
    // 0 结果 ⇒ fail-closed：空响应绝不伪装成「6 个字段全是空值」的成功结果
    if (!d || !Object.keys(d).length) {
      return { ok: false, configured: true, error: '官方 /info 返回空响应（0 字段），按 fail-closed 处理' }
    }
    return {
      ok: true, configured: true,
      data: {
        group_openid: String(d.group_openid || groupOpenid),
        group_name: String(d.group_name || ''),
        group_finger_memo: String(d.group_finger_memo || ''),
        group_class_text: String(d.group_class_text || ''),
        group_tags: Array.isArray(d.group_tags) ? d.group_tags.map(String) : [],
        group_member_num: Number(d.group_member_num) || 0,
        union_group_openid: String(d.union_group_openid || '')
      }
    }
  } catch (e) {
    return { ok: false, configured: true, error: String((e && e.message) || e) }
  }
}

// 频道详情：官方 GET /guilds/{guild_id}（50 QPS）。
// 🚨 频道侧端点官方全部**没有 /v2 前缀**：/users/@me/guilds、/guilds/{guild_id}、
//    /guilds/{guild_id}/channels。旧实现自造 /v2/... 前缀，真实凭据下必然 610009。
// 响应体 9 字段逐字映射；无凭据 / 上游失败 / 空响应一律 fail-closed，绝不编造演示频道。
async function getGuildDetail(guildId) {
  if (!guildId) return { ok: false, configured: !isMock(), error: '缺少 guild_id' }
  if (isMock()) return notConfigured('按官方文档 GET /guilds/{guild_id} 获取频道详情')
  try {
    const j = await apiGet('/guilds/' + guildId)
    const d = j.data || j || {}
    // 0 结果 ⇒ fail-closed：空响应绝不伪装成「9 个字段全是空值」的成功结果
    if (!d || !Object.keys(d).length) {
      return { ok: false, configured: true, error: '官方 /guilds/{guild_id} 返回空响应（0 字段），按 fail-closed 处理' }
    }
    return {
      ok: true, configured: true,
      data: {
        id: String(d.id || guildId),
        name: String(d.name || ''),
        icon: String(d.icon || ''),
        owner_id: String(d.owner_id || ''),
        owner: d.owner === true,
        member_count: Number(d.member_count) || 0,
        max_members: Number(d.max_members) || 0,
        description: String(d.description || ''),
        joined_at: String(d.joined_at || '')
      }
    }
  } catch (e) {
    return { ok: false, configured: true, error: String((e && e.message) || e) }
  }
}

// 机器人在群内状态：官方 GET /v2/groups/{group_openid}/bot_state（30 QPM，11253 白名单能力）。
// 官方响应 5 字段：member_openid / joined_at / allow_proactive_msg / recv_msg_setting / member_role。
// 🚨 旧实现用 safe() 在 MOCK 下编造 {joined:true,mute:false}，违反「无凭据不编造」铁律 ⇒ 去掉。
async function getBotState(groupOpenid) {
  if (!groupOpenid) return { ok: false, configured: !isMock(), error: '缺少 group_openid' }
  if (isMock()) return notConfigured('按官方文档 GET /v2/groups/{group_openid}/bot_state 获取机器人群内状态')
  try {
    const j = await apiGet('/v2/groups/' + groupOpenid + '/bot_state')
    const d = j.data || j || {}
    if (!d || !Object.keys(d).length) {
      return { ok: false, configured: true, error: '官方 /bot_state 返回空响应（0 字段），按 fail-closed 处理' }
    }
    return {
      ok: true, configured: true,
      data: {
        member_openid: String(d.member_openid || ''),
        joined_at: String(d.joined_at || ''),
        allow_proactive_msg: d.allow_proactive_msg === true,
        recv_msg_setting: String(d.recv_msg_setting || ''),
        member_role: String(d.member_role || '')
      }
    }
  } catch (e) {
    return { ok: false, configured: true, error: String((e && e.message) || e) }
  }
}

// 读取禁言设置：官方 GET /v2/groups/{group_openid}/restrict_chat_setting（30 QPM，需群管理员）。
// 文档响应：global_rule{mode:none|always|schedule, schedule_rules[], recurring_rules[]} + members[]（禁言中成员）。
// fail-closed：官方返回空体（无 global_rule 且无 members 字段）必须判失败，不能伪装成 none/0（截图痛点）。
async function getMuteSetting(groupOpenid) {
  return safe(async () => {
    const j = await apiGet('/v2/groups/' + groupOpenid + '/restrict_chat_setting')
    const d = j.data || j || {}
    if (!d.global_rule && !Array.isArray(d.members)) {
      throw new Error('禁言设置查询未获官方确认（响应为空），按 fail-closed 处理')
    }
    const rule = d.global_rule || {}
    return {
      mode: rule.mode || 'none',
      schedule_rules: Array.isArray(rule.schedule_rules) ? rule.schedule_rules : [],
      recurring_rules: Array.isArray(rule.recurring_rules) ? rule.recurring_rules : [],
      members: Array.isArray(d.members) ? d.members : []
    }
  }, { mode: 'none', members: [], schedule_rules: [], recurring_rules: [] })
}

// 全员禁言 / 解除：严格按官方文档走「成员禁言」，不再写 global_rule。
// 官方索引里「群禁言」只有 GET 查询 + POST 设置成员禁言；global_rule 只出现在 GET 响应 schema，
// POST 文档的请求体只有 members[]。旧实现往 global_rule 写 mode=always，HTTP 200 但状态不变，
// 回读仍 none ⇒ 截图报错。这里改为：列群成员 → 过滤普通成员（member_role=member 且 bot=false）
// → 每批 ≤20 调官方 members[] → GET 回读逐人确认；解除只处理调用方传入的名单，避免误解除。
// 官方限制：单次 ≤20、最长 30 天、只能操作普通成员；因此「全员禁言」是功能等价的按成员实现，
// 不等同于群级 global_rule.mode=always（官方没有该写入接口）。
async function listAllGroupMembers(groupOpenid) {
  const all = []
  const seen = new Set()
  let cursor = ''
  for (let page = 0; page < 200; page++) {
    const r = await getMemberList(groupOpenid, cursor)
    if (!r || r.ok === false) throw new Error('读取群成员失败，无法确认全员禁言范围：' + String((r && r.error) || '官方未返回成员'))
    const d = (r && r.data) || {}
    if (!Array.isArray(d.members)) throw new Error('群成员响应缺少 members 数组，按 fail-closed 处理')
    for (const m of d.members) {
      const id = String((m && m.member_openid) || '')
      if (id && !seen.has(id)) { seen.add(id); all.push(m) }
    }
    cursor = String(d.next_cursor || '')
    if (!cursor) return all
    // 官方 members GET 限 60 QPM（≈1 QPS），分页之间留 1.1s 避免 429。
    await new Promise(res => setTimeout(res, 1100))
  }
  throw new Error('群成员超过 6000 人，超出本次安全上限，已中止，未继续下发禁言')
}

// 官方对「目标成员是机器人/群主/管理员」的拒绝：这类候选可跳过，不能判定整批失败。
function isMuteRoleError(err) {
  const s = String(err || '')
  return /目标成员为机器人\/群主\/管理员|不允许被禁言|不是普通成员|不能操作群主|不能操作管理员/.test(s)
}

// 官方 members[] 批量写：op=add|update|del，单次 ≤20，最长 30 天，最短 5 分钟（真机实测）。
async function muteMembersBatch(groupOpenid, ids, opts) {
  const o = (opts && typeof opts === 'object') ? opts : {}
  return safe(async () => {
    const plain = [...new Set((Array.isArray(ids) ? ids : []).map(String).filter(Boolean))]
    if (!plain.length) throw new Error('没有可操作的成员')
    if (plain.length > 20) throw new Error('官方单次禁言不能超过 20 个成员')
    const op = ['add', 'update', 'del'].indexOf(o.op) >= 0 ? o.op : 'add'
    const secs = Math.max(0, parseInt(o.duration) || 0)
    if (secs > 30 * 24 * 3600) throw new Error('官方禁言最长 30 天')
    // 真机实测：到期时间距今不足 5 分钟会得到「请求参数mute_expire_at无效」。
    if (op !== 'del' && secs && secs < 300) throw new Error('官方最短禁言 5 分钟（更短会被判 mute_expire_at 无效）')
    // op=del 时官方允许空串表示立即解除；add/update 必须给 RFC3339 到期时间。
    const expireAt = op === 'del' ? '' : rfc3339Beijing(Date.now() + secs * 1000)
    const members = plain.map(id => ({ op, member_openid: id, mute_expire_at: expireAt }))
    await apiPostJson('/v2/groups/' + groupOpenid + '/restrict_chat_setting', { members })
    return { requested: plain.length, op, duration: secs, expireAt, memberOpenids: plain }
  }, { requested: 0, op: 'add', duration: 0, expireAt: '', memberOpenids: [], note: 'MOCK：未真正下发到 QQ（需凭据）' })
}

async function setGlobalMute(groupOpenid, mode, opts) {
  return safe(async () => {
    const targetMode = mode === 'none' || mode === 'always' ? mode : ''
    if (!targetMode) throw new Error('官方未提供群级定时/周期禁言写入接口（GET 只能读取 global_rule），不能创建规则')
    const o = (opts && typeof opts === 'object') ? opts : {}
    const maxSecs = 30 * 24 * 3600
    let ids = []
    let expireAt = ''
    let requestedCount = 0
    const skipDetails = []
    if (targetMode === 'always') {
      const secs = Math.min(maxSecs, Math.max(300, parseInt(o.duration) || 0))
      if (secs < 300) throw new Error('官方最短禁言 5 分钟（更短会被判 mute_expire_at 无效）')
      expireAt = rfc3339Beijing(Date.now() + secs * 1000)
      // 名单优先用调用方传入的本地已登记成员；官方 /members 接口属 11253，很多机器人拿不到。
      let candidates = [...new Set((Array.isArray(o.memberOpenids) ? o.memberOpenids : []).map(String).filter(Boolean))]
      if (!candidates.length) {
        const all = await listAllGroupMembers(groupOpenid)
        const ordinary = m => !!m && String(m.member_role || '') === 'member' && m.bot !== true
        candidates = [...new Set(all.filter(ordinary).map(m => String(m.member_openid)))]
      }
      for (const id of (Array.isArray(o.extraMemberOpenids) ? o.extraMemberOpenids : [])) {
        candidates.push(String(id))
      }
      candidates = [...new Set(candidates)].slice(0, 200)
      if (!candidates.length) throw new Error('没有可禁言的候选成员：官方成员列表未开放，本地也没有已发言成员。可让普通成员在群里发言后再试')
      requestedCount = candidates.length
      // 逐个下发：官方对管理员/机器人会整批拒绝，必须逐个试并把非普通成员跳过。
      for (let i = 0; i < candidates.length; i++) {
        const id = candidates[i]
        const w = await muteMembersBatch(groupOpenid, [id], { op: 'add', duration: secs })
        if (w && w.ok) ids.push(id)
        else {
          const err = String((w && w.error) || '未知错误')
          if (isMuteRoleError(err)) { skipDetails.push({ memberOpenid: id, reason: err }); continue }
          throw new Error('禁言未获官方确认（成员 ' + id.slice(-6) + '）：' + err)
        }
        if (i + 1 < candidates.length) await new Promise(res => setTimeout(res, 1100))
      }
      if (!ids.length) throw new Error('所有候选成员都是群主/管理员/机器人，未下发任何禁言。请在群内让普通成员发言后再试，或提供普通成员 OpenID')
    } else {
      const requested = [...new Set((Array.isArray(o.memberOpenids) ? o.memberOpenids : []).map(String).filter(Boolean))]
      requestedCount = requested.length
      if (!requested.length) throw new Error('没有本软件设置的全员禁言记录，未解除任何禁言（避免误解除单独禁言）')
      const before = await getMuteSetting(groupOpenid)
      if (!before || before.ok === false) throw new Error('解除前回读禁言状态失败，无法确认范围（fail-closed）')
      const active = new Set(((before.data && before.data.members) || [])
        .filter(m => Date.parse(String(m.mute_expire_at || '')) > Date.now())
        .map(m => String(m.member_openid || '')))
      ids = requested.filter(id => active.has(id))
      for (let i = 0; i < ids.length; i += 20) {
        const w = await muteMembersBatch(groupOpenid, ids.slice(i, i + 20), { op: 'del', duration: 0 })
        if (!w || w.ok === false) throw new Error('批量解除未获官方确认：' + String((w && w.error) || '未知错误'))
        if (i + 20 < ids.length) await new Promise(res => setTimeout(res, 1100))
      }
    }
    // 写后 GET 回读逐人核对：官方 POST 只回 {}，必须以此判定真实结果。
    const verify = await getMuteSetting(groupOpenid)
    if (!verify || verify.ok === false) throw new Error('写入后回读禁言状态失败，无法确认是否生效（fail-closed）')
    const stillMuted = new Set(((verify.data && verify.data.members) || [])
      .filter(m => Date.parse(String(m.mute_expire_at || '')) > Date.now() - 5000)
      .map(m => String(m.member_openid || '')))
    const pending = ids.filter(id => targetMode === 'always' ? !stillMuted.has(id) : stillMuted.has(id))
    if (pending.length) {
      throw new Error((targetMode === 'always' ? '禁言' : '解除') + '未生效：' + pending.length + ' 名成员状态不符（按 fail-closed 处理）')
    }
    return {
      verified: true, mode: targetMode, requested: requestedCount, affected: ids.length,
      skipped: skipDetails.length, skipDetails,
      expireAt, memberOpenids: ids,
      note: targetMode === 'none' ? '已按官方 members[] op=del 解除并回读确认' : '已按官方 members[] op=add 逐个禁言并回读确认'
    }
  }, { verified: false, mode, note: 'MOCK：未真正下发到 QQ（需凭据）' })
}

// 成员禁言：官方 POST /restrict_chat_setting（60 QPM），members:[{ op:add|update|del, member_openid, mute_expire_at }]。
// 文档铁律：add/update 只能操作普通成员（不能群主/管理员/机器人）；单次 ≤20；最长 30 天；op=del 可空 expire 立即解除。
async function muteMember(groupOpenid, memberOpenid, opts) {
  const o = (opts && typeof opts === 'object') ? opts : { duration: parseInt(opts) || 0 }
  const op = ['add', 'update', 'del'].indexOf(o.op) >= 0 ? o.op : ((parseInt(o.duration) || 0) > 0 ? 'add' : 'del')
  const secs = Math.max(0, parseInt(o.duration) || 0)
  return safe(async () => {
    if (secs > 30 * 24 * 3600) throw new Error('官方禁言最长 30 天')
    if (op !== 'del' && secs && secs < 300) throw new Error('官方最短禁言 5 分钟（更短会被判 mute_expire_at 无效）')
    const member = { op, member_openid: String(memberOpenid) }
    // op=del 时 mute_expire_at 可空表示立即解除；add/update 才需要到期时间（RFC3339，至少 5 分钟后）
    if (op !== 'del' && o.muteExpireAt) {
      const ms = Date.parse(String(o.muteExpireAt))
      if (!isFinite(ms) || ms - Date.now() < 5 * 60 * 1000) throw new Error('mute_expire_at 必须是至少 5 分钟后的 RFC3339 时间')
      member.mute_expire_at = String(o.muteExpireAt)
    }
    else if (op !== 'del' && secs) member.mute_expire_at = rfc3339Beijing(Date.now() + secs * 1000)
    else if (op === 'del') member.mute_expire_at = o.muteExpireAt ? String(o.muteExpireAt) : ''
    await apiPostJson('/v2/groups/' + groupOpenid + '/restrict_chat_setting', { members: [member] })
    return { ok: true, memberOpenid, op, duration: secs }
  }, { ok: true, memberOpenid, op, duration: secs, note: 'MOCK：未真正下发到 QQ（需凭据）' })
}

// 入群审批列表：官方 GET /v2/groups/{group_openid}/join_request_list（30 QPM，需群管理员）。
// 官方文档 JoinRequest 字段逐字映射；字段名对齐前端 camelCase（避免 snake/camel 错配导致
// 「来源恒显主动申请」「审批参数取不到」旧 bug）。verify_info 保留原结构供展示验证消息/问答。
// risk_tips / union_openid / invited_by / bot 等官方字段一并透出，不编造。
async function getJoinRequests(groupOpenid, cursor, limit) {
  return safe(async () => {
    // 官方文档支持 cursor + limit（默认 20 / 最大 50）；原实现不传分页参数 ⇒
    // 超过 20 条入群申请永远只显示第一页，也没有 next_cursor 可翻页。
    const qs = []
    if (cursor) qs.push('cursor=' + encodeURIComponent(String(cursor)))
    const lim = limit === undefined || limit === null || limit === '' ? null : Math.min(50, Math.max(1, Number(limit) || 20))
    if (lim) qs.push('limit=' + lim)
    const path = '/v2/groups/' + groupOpenid + '/join_request_list' + (qs.length ? ('?' + qs.join('&')) : '')
    const j = await apiGet(path)
    // 上游若以 {ok:false} 形态返回，绝不能当成「暂无入群申请」。
    if (j && j.ok === false) throw new Error('入群申请查询失败：' + String(j.error || j.message || '官方未返回申请'))
    const raw = (j.data && (j.data.list || j.data.join_requests)) || j.data || j.list || []
    const list = Array.isArray(raw) ? raw : []
    const normOne = (x) => {
      const r = x || {}
      const v = r.verify_info || {}
      return {
        // 官方 snake_case 真值（保留，审批回传要用原始 id）
        join_request_id: String(r.join_request_id || ''),
        member_openid: String(r.member_openid || ''),
        union_openid: String(r.union_openid || ''),
        username: String(r.username || r.user_name || '未知用户'),
        apply_at: String(r.apply_at || ''),
        apply_source: String(r.apply_source || ''),
        invited_by: String(r.invited_by || ''),
        bot: r.bot === true,
        risk_tips: String(r.risk_tips || ''),
        verify_info: v && typeof v === 'object' ? v : {},
        // 前端一致的 camelCase 镜像（同一来源，绝不另算）
        joinRequestId: String(r.join_request_id || ''),
        memberOpenid: String(r.member_openid || ''),
        applySource: String(r.apply_source || ''),
        invitedBy: String(r.invited_by || '')
      }
    }
    return { list: list.map(normOne), next_cursor: String(j.next_cursor || j.data?.next_cursor || ''), count: list.length }
  }, { list: [], next_cursor: '', count: 0 })
}

// ───────────────────────────────────────────────────────────────────────────
// P2 群管理域（2026-11-14 按官方 v2 文档补齐）
// 全部走 safe()：MOCK / 无凭据返回 configured:false，由 groups.js 的 platformResult
// 统一翻成「未真正执行」失败（绝不把演示数据当成功）。真实凭据下按官方路径下发。
//
// 官方群成员 / 黑名单 / 加群策略等接口属应用级内邀能力，平台可能未向本应用开放（11253）；
// 真实调用收到 11253 时 apiPostJson/apiGet 已翻成人话，这里只如实透出，绝不编造。
// ───────────────────────────────────────────────────────────────────────────

// 撤回群消息：官方 DELETE /v2/groups/{group_openid}/messages/{message_id}（10 QPS，2 分钟上限）。
// 成功 HTTP 200 无响应体；失败官方可能回 40061001/40062003/40064004/50065001 或 HTTP 层错误。
// ⚠️ 必须检查 r.ok 与响应体 code：任何失败都抛错交给 safe() 转成 ok:false，绝不把失败伪装成 recalled:true。
// 权限（官方文档）：群管理员可撤自己+普通成员消息（成员 ID 取自群事件 d.id）；普通成员只能撤自己发的。
async function recallGroupMessage(groupOpenid, messageId) {
  return safe(async () => {
    const r = await apiFetch('/v2/groups/' + groupOpenid + '/messages/' + messageId, {
      method: 'DELETE', headers: { Authorization: 'QQBot ' + (await getAppToken()), 'X-Union-Appid': currentCred().appId }
    })
    // 无响应体是官方正常成功（200）；即便如此也只读一次 json 兼容网关错误体，空体视作无 code。
    const j = await r.json().catch(() => ({}))
    const code = j.code || j.err_code
    if (!r.ok || (code && String(code) !== '0')) {
      const why = j.message || j.err_msg || j.msg || '上游未给出原因'
      throw new Error('QQ API 撤回群消息 → HTTP ' + r.status + '：' + hintOf(code || r.status, why) + (code ? '（code ' + code + '）' : ''))
    }
    return { recalled: true, messageId: String(messageId) }
  }, { recalled: false, messageId: String(messageId), note: 'MOCK：未真正撤回（需凭据）' })
}

// 入群申请审批：官方 POST /v2/groups/{group_openid}/approval_join_request/{member_openid}
// body: op=approve|decline、join_request_id、reject_reason、add_to_member_blacklist。
// 机器人需群管理员身份；返回 { approved:true/false }。
async function approveJoinRequest(groupOpenid, memberOpenid, opts) {
  const o = opts || {}
  // 官方只认 approve|decline：非法值绝不能静默降级成 approve（等价于误放行陌生人入群）。
  const op = String(o.op || '')
  return safe(async () => {
    if (op !== 'approve' && op !== 'decline') throw new Error('入群审批 op 非法（只允许 approve / decline），已拒绝下发：' + op)
    const body = { op }
    if (o.joinRequestId) body.join_request_id = String(o.joinRequestId)
    if (op === 'decline') {
      if (o.rejectReason) body.reject_reason = String(o.rejectReason)
      if (o.addToBlacklist) body.add_to_member_blacklist = true
    }
    await apiPostJson('/v2/groups/' + groupOpenid + '/approval_join_request/' + memberOpenid, body)
    return { approved: op === 'approve', op, memberOpenid: String(memberOpenid) }
  }, { approved: false, op, memberOpenid: String(memberOpenid), note: 'MOCK：未真正下发审批（需凭据）' })
}

// 群成员列表：官方 GET /v2/groups/{group_openid}/members（60 QPM，每页固定 ≤30，仅 cursor 分页）。
// 文档请求体只有 cursor——每页条数官方固定 30，没有 limit 参数（多传可能报未知参数）。
// 返回 { members:[Member], next_cursor }；Member = member_openid/username/member_role/bot/joined_at/union_openid。
async function getMemberList(groupOpenid, cursor) {
  return safe(async () => {
    const path = '/v2/groups/' + groupOpenid + '/members' + (cursor ? ('?cursor=' + encodeURIComponent(String(cursor))) : '')
    const j = await apiGet(path)
    // apiGet 正常会抛错；上游异常若以 {ok:false} 形态返回也必须翻红，不能当成空成员列表。
    if (j && j.ok === false) throw new Error('群成员查询失败：' + String(j.error || j.message || '官方未返回成员'))
    const d = j.data || j || {}
    if (!Array.isArray(d.members)) throw new Error('群成员响应缺少 members 数组，按 fail-closed 处理')
    const list = d.members
    return { members: list, next_cursor: String(d.next_cursor || '') }
  }, { members: [], next_cursor: '' })
}

// 群成员详情：官方 GET /v2/groups/{group_openid}/members/{member_openid}（30 QPM）。
async function getMemberDetail(groupOpenid, memberOpenid) {
  return safe(async () => {
    const j = await apiGet('/v2/groups/' + groupOpenid + '/members/' + memberOpenid)
    return j.data || j || {}
  }, {})
}

// 批量移除成员：官方 POST /v2/groups/{group_openid}/batch_remove_members（30 QPM，≤20）。
// 文档请求体只有 member_openids——没有 add_to_member_blacklist 字段（早期多传会被官方忽略/报错，已移除）。
// 官方响应 remove_members_result=success 才算真成功；非 success 一律 fail-closed，绝不报「已移除」。
// 「同时加入黑名单」改由 action 层在移除成功后另调 POST /member_blacklist op=add（两接口独立）。
async function batchRemoveMembers(groupOpenid, memberOpenids) {
  const ids = Array.isArray(memberOpenids) ? memberOpenids.slice(0, 20) : []
  return safe(async () => {
    const j = await apiPostJson('/v2/groups/' + groupOpenid + '/batch_remove_members', { member_openids: ids.map(String) })
    const d = j.data || j || {}
    if (String(d.remove_members_result || '') !== 'success') {
      throw new Error('移除未获官方确认（remove_members_result≠success）' + (j.message ? '：' + j.message : '，按 fail-closed 处理'))
    }
    return { remove_members_result: 'success', requested: ids.length }
  }, { note: 'MOCK：未真正移除（需凭据）' })
}

// 群黑名单查询：官方 GET /v2/groups/{group_openid}/member_blacklist（30 QPM，cursor 分页，limit 默认20/最大100）。
async function getBlacklist(groupOpenid, cursor, limit) {
  return safe(async () => {
    const qs = []
    if (cursor) qs.push('cursor=' + encodeURIComponent(String(cursor)))
    const lim = limit === undefined || limit === null || limit === '' ? null : Math.min(100, Math.max(1, Number(limit) || 20))
    if (lim) qs.push('limit=' + lim)
    const path = '/v2/groups/' + groupOpenid + '/member_blacklist' + (qs.length ? ('?' + qs.join('&')) : '')
    const j = await apiGet(path)
    const d = j.data || j || {}
    return { users: Array.isArray(d.users) ? d.users : [], next_cursor: String(d.next_cursor || '') }
  }, { users: [], next_cursor: '' })
}

// 群黑名单操作：官方 POST /v2/groups/{group_openid}/member_blacklist，body.op=add|del、member_openids ≤20。
// 官方响应 fail_openids[]=操作失败的成员；非空表示部分失败，必须逐一带出，绝不报「全部成功」。
// 文档铁律：目标成员仍在群中时无法加入黑名单——UI 需提示先移除再拉黑。
async function operateBlacklist(groupOpenid, op, memberOpenids) {
  const ids = Array.isArray(memberOpenids) ? memberOpenids.slice(0, 20) : []
  return safe(async () => {
    const body = { op: op === 'del' ? 'del' : 'add', member_openids: ids.map(String) }
    const j = await apiPostJson('/v2/groups/' + groupOpenid + '/member_blacklist', body)
    const d = j.data || j || {}
    if (!Object.keys(d).length && !j.fail_openids) {
      throw new Error('黑名单操作未获官方确认（响应为空），按 fail-closed 处理')
    }
    const raw = d.fail_openids !== undefined ? d.fail_openids : j.fail_openids
    const failOpenids = Array.isArray(raw) ? raw.map(String) : []
    return { op: body.op, requested: ids.length, fail_openids: failOpenids, ok_count: ids.length - failOpenids.length }
  }, { note: 'MOCK：未真正操作黑名单（需凭据）' })
}

// 入群自动审批策略列表：官方 GET /v2/groups/join_approval_strategy（60 QPM，按创建时间倒序，limit 默认20/最大50）。
async function listJoinApprovalStrategies(cursor, limit) {
  return safe(async () => {
    const qs = []
    if (cursor) qs.push('cursor=' + encodeURIComponent(String(cursor)))
    const lim = limit === undefined || limit === null || limit === '' ? null : Math.min(50, Math.max(1, Number(limit) || 20))
    if (lim) qs.push('limit=' + lim)
    const path = '/v2/groups/join_approval_strategy' + (qs.length ? ('?' + qs.join('&')) : '')
    const j = await apiGet(path)
    const d = j.data || j || {}
    return { strategies: Array.isArray(d.strategies) ? d.strategies : [], next_cursor: String(d.next_cursor || '') }
  }, { strategies: [], next_cursor: '' })
}

// 创建入群自动审批策略：官方 POST /v2/groups/join_approval_strategy。
// body: group_openids[] | group_ids[]（二选一）、is_enable、expire_at、remark。
async function createJoinApprovalStrategy(body) {
  return safe(async () => {
    // 官方文档：group_openids 与 group_ids 二选一必填且互斥，各 ≤100；
    // is_enable=on|off（默认 on）、expire_at RFC3339（默认一年）、remark ≤255 汉字。
    const gos = Array.isArray(body.groupOpenids) ? body.groupOpenids.map(String).filter(Boolean) : []
    const gids = Array.isArray(body.groupIds) ? body.groupIds.map(String).filter(Boolean) : []
    if (!gos.length && !gids.length) throw new Error('创建策略必须填写 group_openids 或 group_ids')
    if (gos.length && gids.length) throw new Error('group_openids 与 group_ids 互斥，不能同时填写（官方会直接报错）')
    if (gos.length > 100 || gids.length > 100) throw new Error('官方限制单策略最多关联 100 个群')
    const b = {}
    if (gos.length) b.group_openids = gos
    else b.group_ids = gids
    if (body.isEnable !== undefined && body.isEnable !== '') {
      const en = String(body.isEnable)
      if (en !== 'on' && en !== 'off') throw new Error('is_enable 只能是 on / off')
      b.is_enable = en
    }
    if (body.expireAt) {
      const exp = String(body.expireAt)
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(exp))
        throw new Error('expire_at 必须是 RFC3339 格式（如 2027-08-05T15:30:16+08:00）')
      b.expire_at = exp
    }
    if (body.remark) {
      const rm = String(body.remark)
      if (Array.from(rm).length > 255) throw new Error('remark 最多 255 个汉字')
      b.remark = rm
    }
    const j = await apiPostJson('/v2/groups/join_approval_strategy', b)
    return j.data || j || {}
  }, { note: 'MOCK：未真正创建策略（需凭据）' })
}

// 修改入群自动审批策略：官方 PATCH /v2/groups/join_approval_strategy/{strategy_id}（60 QPM）。
// 文档 body：is_enable / expire_at / group_action{op:add|del, group_openids|group_ids} / remark。
// fail-closed：裸 apiFetch 必须检查 r.ok，HTTP 4xx/5xx 空体（11253/404）不能当成功。
async function updateJoinApprovalStrategy(strategyId, body) {
  return safe(async () => {
    const b = {}
    if (body.isEnable !== undefined && body.isEnable !== '') {
      const en = String(body.isEnable)
      if (en !== 'on' && en !== 'off') throw new Error('is_enable 只能是 on / off')
      b.is_enable = en
    }
    if (body.expireAt) {
      const exp = String(body.expireAt)
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(exp))
        throw new Error('expire_at 必须是 RFC3339 格式（如 2027-08-05T15:30:16+08:00）')
      b.expire_at = exp
    }
    if (body.remark !== undefined) b.remark = String(body.remark || '')
    if (body.groupAction && body.groupAction.op) {
      const op = String(body.groupAction.op)
      if (op !== 'add' && op !== 'del') throw new Error('group_action.op 只能是 add / del')
      const gos = Array.isArray(body.groupAction.groupOpenids) ? body.groupAction.groupOpenids.map(String).filter(Boolean) : []
      const gids = Array.isArray(body.groupAction.groupIds) ? body.groupAction.groupIds.map(String).filter(Boolean) : []
      // 官方文档：group_openids 与 group_ids 互斥，且群标识形式须与创建时一致。
      if (gos.length && gids.length) throw new Error('group_action 的 group_openids 与 group_ids 互斥，不能同时填写')
      if (!gos.length && !gids.length) throw new Error('group_action 至少需要一组群标识')
      if (gos.length > 100 || gids.length > 100) throw new Error('官方限制单次 group_action 最多 100 个群')
      const ga = { op }
      if (gos.length) ga.group_openids = gos
      else ga.group_ids = gids
      b.group_action = ga
    }
    const r = await apiFetch('/v2/groups/join_approval_strategy/' + strategyId, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: 'QQBot ' + (await getAppToken()), 'X-Union-Appid': currentCred().appId }, body: JSON.stringify(b)
    })
    const d = await r.json().catch(() => ({}))
    if (r && r.ok === false) throw new Error('QQ API patch strategy → HTTP ' + r.status + ' ' + hintOf(d.code, d.message || '请求失败'))
    if (d.code && String(d.code) !== '0') throw new Error('QQ API patch strategy → ' + hintOf(d.code, d.message || d.code))
    return d.data || d || {}
  }, { note: 'MOCK：未真正修改策略（需凭据）' })
}

// 删除入群自动审批策略：官方 DELETE /v2/groups/join_approval_strategy/{strategy_id}（60 QPM）。
// fail-closed：必须检查 r.ok / code；旧实现无条件 {deleted:true} 把 11253/403/404 全伪装成功。
async function deleteJoinApprovalStrategy(strategyId) {
  return safe(async () => {
    const r = await apiFetch('/v2/groups/join_approval_strategy/' + strategyId, {
      method: 'DELETE', headers: { Authorization: 'QQBot ' + (await getAppToken()), 'X-Union-Appid': currentCred().appId }
    })
    const d = await r.json().catch(() => ({}))
    if (r && r.ok === false) throw new Error('QQ API delete strategy → HTTP ' + r.status + ' ' + hintOf(d.code, d.message || '请求失败'))
    if (d.code && String(d.code) !== '0') throw new Error('QQ API delete strategy → ' + hintOf(d.code, d.message || d.code))
    return { deleted: true, strategyId: String(strategyId) }
  }, { deleted: false, strategyId: String(strategyId), note: 'MOCK：未真正删除策略（需凭据）' })
}

// 手动执行入群自动审批策略：官方 POST /v2/groups/join_approval_strategy/{strategy_id}/execute（60 QPM）。
// 异步执行（约 10 分钟）；文档无请求体——不传 openids（旧实现多传会被忽略/报错）。
async function executeJoinApprovalStrategy(strategyId) {
  return safe(async () => {
    const j = await apiPostJson('/v2/groups/join_approval_strategy/' + strategyId + '/execute', {})
    return j.data || j || {}
  }, { note: 'MOCK：未真正执行策略（需凭据）' })
}

// 修改策略白名单号码：官方 POST /v2/groups/join_approval_strategy/{strategy_id}/whitelist_users（60 QPM）。
// body.op=add|del、whitelist_users[]（字符串避免 JS 精度问题），单次 ≤10000、总量 ≤10W。
async function setStrategyWhitelist(strategyId, op, whitelistUsers) {
  const ids = Array.isArray(whitelistUsers) ? whitelistUsers.map(String) : []
  return safe(async () => {
    if (!ids.length) throw new Error('白名单号码不能为空')
    if (ids.length > 10000) throw new Error('官方白名单单次最多 10000 个号码')
    // 官方定义是 QQ 号码（数字字符串，用字符串避免精度丢失）；非法值必须拦在本地。
    const bad = ids.filter(s => !/^\d{5,12}$/.test(s))
    if (bad.length) throw new Error('白名单只能填 5~12 位 QQ 号码，非法值：' + bad.slice(0, 3).join('、'))
    const body = { op: op === 'del' ? 'del' : 'add', whitelist_users: ids }
    const j = await apiPostJson('/v2/groups/join_approval_strategy/' + strategyId + '/whitelist_users', body)
    return j.data || j || {}
  }, { note: 'MOCK：未真正修改白名单（需凭据）' })
}

// 官方（消息发送文档）：带 msg_id 的被动回复，同一个 msg_id 最多回复 5 次，
// 且 msg_seq 必须递增（不传或恒为 1 时，第 2 条起会被判重拒绝）。
// 这里按 msg_id 维护递增序号，5 分钟（msg_id 有效窗口）后自动清理。
const MSG_SEQ = new Map()
function bumpMsgSeq(msgId) {
  const now = Date.now()
  const hit = MSG_SEQ.get(msgId)
  const n = (hit && now - hit.ts < 5 * 60 * 1000) ? hit.n + 1 : 1
  MSG_SEQ.set(msgId, { n: n, ts: now })
  if (MSG_SEQ.size > 500) {
    for (const [k, v] of MSG_SEQ) { if (now - v.ts > 5 * 60 * 1000) MSG_SEQ.delete(k) }
  }
  return n
}

// markdown 内容既收官方对象 {content}，也收字符串（订阅卡片构造器给的是字符串）
function mdContent(md) {
  if (typeof md === 'string') return md
  return String((md && md.content) || '')
}

// 发消息统一入口（群 / 频道 / 单聊 / 富媒体共用同一套判据）。
// 🚨 旧实现各自 apiFetch 后只取 `j.id`：上游返回 4xx 时响应体是 {code,message}，
//    `id` 为空 ⇒ 被上层当成「发送未成功」，**错误码彻底丢失**，用户只看到一句无从排查的话。
//    现在把「HTTP 非 2xx / code≠0 / 缺 message_id」三种情况全部抛成带官方错误码 + 人话
//    原因的错误（hintOf 已覆盖 100016 / 11298 / 100007 / 11253 / 610009 等高频码）。
// 特例：304023（频道消息审核中）不是失败，官方不回 id —— 保留 audit 语义交给上层展示。
// 官方「发送子频道消息」支持 application/json 与 multipart/form-data 两种：
// 后者专为本地图片 `file_image` 准备（无需先把图挂到公网），且示例明确要求
// **对象/数组字段先序列化成 JSON 字符串**再放进表单。
// 这里统一构造，供频道与私信共用；有 file_image 时 request 头**不能**手写
// Content-Type —— boundary 必须由 fetch 按 FormData 生成，手写会把 boundary 写丢、上游直接 400。
function buildFormData(body, fileImage) {
  const fd = new FormData()
  const src = body || {}
  for (const k of Object.keys(src)) {
    const v = src[k]
    if (v === undefined || v === null || v === '') continue
    fd.append(k, typeof v === 'string' ? v : JSON.stringify(v))
  }
  if (fileImage) {
    const buf = Buffer.isBuffer(fileImage.buffer) ? fileImage.buffer
      : Buffer.from(String(fileImage.base64 || ''), 'base64')
    if (!buf.length) throw new Error('file_image 内容为空')
    const name = String(fileImage.fileName || 'image.png')
    const type = String(fileImage.contentType || 'image/png')
    fd.append('file_image', new Blob([buf], { type }), name)
  }
  return fd
}

async function postMessageJson(path, body, fileImage) {
  const fd = fileImage ? buildFormData(body, fileImage) : null
  const r = await apiFetch(path, {
    method: 'POST',
    headers: fd
      ? { Authorization: 'QQBot ' + (await getAppToken()), 'X-Union-Appid': currentCred().appId }
      : { 'Content-Type': 'application/json', Authorization: 'QQBot ' + (await getAppToken()), 'X-Union-Appid': currentCred().appId },
    body: fd || JSON.stringify(body)
  })
  const j = await r.json().catch(() => ({}))
  const code = j.code || j.err_code
  // 🚨 304023 PUSH_MSG_ASYNC_OK（主动）/ 304024 REPLY_MSG_ASYNC_OK（被动）= 官方
  //    「消息异步调用成功，**等待人工审核**」，语义是「平台收下了，排队等审核」，
  //    **不是已送达**：审核通过前频道/私信里看不到，机器人也无法查询进度 / 加急。
  //    所以这里如实给出 delivered:false + auditPending:true，同时保留 audit_id 作为唯一可追踪编号。
  //    上层不得再把「有 id」当成已送达（旧实现就是这么把审核中报成"已发送"的）。
  if (String(code) === '304023' || String(code) === '304024') {
    const auditId = (j.data && j.data.message_audit && j.data.message_audit.audit_id) || j.audit_id || ''
    console.log('[qqClient] 消息进入人工审核 code=' + code + ' audit_id=' + (auditId || '-') + ' path=' + path)
    return { message_id: j.id || j.message_id || '', audit: true, auditPending: true, delivered: false, auditId: auditId, raw: j }
  }
  if (!r.ok) {
    const why = j.message || j.err_msg || j.msg || '上游未给出原因'
    // 失败必须落日志：此前 safe() 把错误吞成返回值且不打日志，线上出事时 backend.log 一片空白，
    // 只能靠用户截图猜。这里只打路径 / 状态 / 错误码 / 官方原文，不含 token 与消息正文。
    console.error('[qqClient] 消息发送失败 ' + path + ' → HTTP ' + r.status + ' code=' + (code || '-') + ' msg=' + why)
    throw new Error('QQ API ' + path + ' → HTTP ' + r.status + '：' + hintOf(code || r.status, why)
      + (code ? '（code ' + code + '）' : '') + '（原始响应：' + JSON.stringify(j).slice(0, 160) + '）')
  }
  if (code && String(code) !== '0') {
    console.error('[qqClient] 消息发送失败 ' + path + ' → code=' + code + ' msg=' + (j.message || '-'))
    // 🚨 code 必须原样保留在人话后面：只给中文提示会让排查无从下手（要能拿去搜官方文档）。
    throw new Error('QQ API ' + path + ' → ' + hintOf(code, j.message || code) + '（code ' + code + '）')
  }
  const id = j.id || j.message_id || ''
  // 🚨 单聊 /v2/users/{openid}/messages 成功时官方回 **HTTP 204 No Content**（无 body、无 message_id）
  //    —— 这是官方的「已送达」语义。旧实现一律当失败 ⇒ 订阅单聊推送整条降级链每级都真发
  //    一遍再判失败：用户一次收到 3 条重复消息、游标零推进、下一轮又重发（fail=52/ok=0 实证）。
  //    判据收紧为「2xx 且响应体为空」才按已送达放行；有 body 没 id 仍是异常，照旧抛错。
  const emptyBody = !j || Object.keys(j).length === 0
  if (!id && r.status >= 200 && r.status < 300 && emptyBody) {
    console.log('[qqClient] 消息已送达（HTTP ' + r.status + ' No Content，官方单聊无 message_id）path=' + path)
    return { message_id: '', noContent: true, delivered: true, audit: false, raw: {} }
  }
  if (!id) {
    console.error('[qqClient] 消息发送失败 ' + path + ' → 上游未返回 message_id，响应=' + JSON.stringify(j).slice(0, 160))
    throw new Error('QQ API ' + path + ' → 上游未返回 message_id（HTTP ' + r.status + '，响应：' + (JSON.stringify(j).slice(0, 160) || '空') + '）')
  }
  return { message_id: id, audit: false, raw: j }
}

// 发送群消息
// 第二参兼容两种形态（2026-11-07 起）：
//   ① 字符串 → 纯文本 msg_type=0（既有调用全部不变）
//   ② 结构化对象 { markdown, keyboard, content, card } → 按官方 v2 组包：
//      markdown ⇒ msg_type=2 且 **content 必须为空**；keyboard 只能挂 Markdown。
//      🚨 订阅卡片此前把 markdown 文本当纯文本发，QQ 里 `**` 与 `[标题](url)` 全部裸奔。
// 群消息 msg_type 只认**数字**：0 文本 / 2 markdown / 7 富媒体 / 8 卡片。
// 🚨 调用方（桌面「消息」页群聊输入条）传的是**字符串别名** 'text'/'markdown'（与单聊同一套语义），
//    旧实现直接把它塞进 msg_type，body 变成 {"msg_type":"text",...}，官方回
//    40011000「请求数据异常」——群聊文本一条都发不出去（用户 12-09 实测）。
//    这里统一归一化：数字原样透传，字符串别名映射成官方数字，未知/空一律按文本。
function groupMsgTypeNum(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  const s = String(v == null ? '' : v).trim().toLowerCase()
  if (s === 'markdown' || s === '2') return 2
  if (s === 'card' || s === 'ark' || s === '8') return 8
  if (s === 'media' || s === 'image' || s === 'file' || s === 'video' || s === 'voice' || s === '7') return 7
  return 0
}

async function sendGroupMessage(groupOpenid, content, msgType, msgId) {
  return safe(async () => {
    const opts = (content && typeof content === 'object') ? content : null
    let body
    if (opts && opts.markdown) {
      body = { msg_type: 2, markdown: { content: mdContent(opts.markdown) }, content: '' }
      if (opts.keyboard) body.keyboard = kbLib.normalizeOfficial(opts.keyboard)
    } else if (opts && opts.card) {
      body = { msg_type: 8, card: opts.card, content: '' }
      if (opts.keyboard) body.keyboard = kbLib.normalizeOfficial(opts.keyboard)
    } else {
      // content 一律转字符串：数字/布尔直接塞进去同样会被官方判「请求数据异常」。
      const mt = groupMsgTypeNum((opts && opts.msgType) || msgType)
      const raw = opts ? opts.content : content
      const text = raw == null ? '' : String(raw)
      if (mt === 2) {
        // msg_type=2 时官方只认 markdown.content，content 必须为空 ——
        // 归一化把 'Markdown' 之类的大小写变体映射成 2 之后，正文得挪进 markdown 里，
        // 否则「数字对了但字段放错」，照样 40011000。
        body = { msg_type: 2, markdown: { content: mdContent(text) }, content: '' }
      } else {
        body = { msg_type: mt, content: text }
      }
    }
    const refId = (opts && opts.msgId) || msgId
    if (refId) { body.msg_id = refId; body.msg_seq = bumpMsgSeq(refId) }
    return await postMessageJson('/v2/groups/' + groupOpenid + '/messages', body)
  }, { message_id: 'mock_msg_' + Date.now() })
}

/* ════════════════════════════════════════════════════════════════
 * P2：频道（Guild）/ 富媒体（Rich Media）/ 单聊（C2C）
 * 统一走 safe()：MOCK 时返回结构化演示数据（configured:false），
 * 生产填 QQ_BOT_APP_ID/SECRET 后按官方 v2 路径真实调用。
 * ⚠️ 频道/富媒体真实接口的权限矩阵见 REFERENCE.md「频道 API 可用性矩阵」，
 *    11253（应用级未开放）/ 610009（平台无此 API）不可自助开通，前端必须能降级展示。
 * ════════════════════════════════════════════════════════════════ */

/* ── 频道 ── */

// 机器人已加入的频道（guild）列表：官方 GET /users/@me/guilds（50 QPS，**无 /v2 前缀**）。
// 参考小程序蓝本 handleChannelSync 的 '/users/@me/guilds?limit=100'；响应可能是数组、
// {guilds:[...]} 或 {data:[...]}，字段兼容官方 id / 网关 guild_id 两套命名。
// 🚨 旧实现打 /v2/users/@me/guilds（自造路径 → 610009），且用 safe() 回两条 MOCK 演示频道；
//    这里全部去掉：无凭据 / 上游失败 / 0 结果一律如实，绝不拿演示数据当「机器人所在频道」。
async function getGuildList() {
  if (isMock()) return notConfigured('按官方文档 GET /users/@me/guilds 获取机器人已加入的频道列表')
  try {
    const j = await apiGet('/users/@me/guilds?limit=100')
    const raw = Array.isArray(j) ? j : (j && (j.guilds || j.data)) || []
    const arr = Array.isArray(raw) ? raw : []
    const data = arr.filter(g => g && (g.id || g.guild_id)).map(g => ({
      id: String(g.id || g.guild_id || ''),
      name: String(g.name || g.guild_name || ''),
      icon: String(g.icon || g.guild_icon || ''),
      memberCount: Number(g.member_count || g.memberCount || 0) || 0
    }))
    return { ok: true, configured: true, data }
  } catch (e) {
    return { ok: false, configured: true, error: String((e && e.message) || e) }
  }
}

// 指定频道下的子频道列表：官方 GET /guilds/{guild_id}/channels（50 QPS，**无 /v2 前缀**）。
// 官方 Channel 结构 12 字段逐字映射，typeName 用字段真源里的官方枚举（与小程序蓝本一致）。
async function getChannelList(guildId) {
  if (!guildId) return { ok: false, configured: !isMock(), error: '缺少 guild_id' }
  if (isMock()) return notConfigured('按官方文档 GET /guilds/{guild_id}/channels 获取子频道列表')
  try {
    const j = await apiGet('/guilds/' + guildId + '/channels')
    const raw = Array.isArray(j) ? j : (j && (j.channels || j.data)) || []
    const arr = Array.isArray(raw) ? raw : []
    const data = arr.filter(c => c && (c.id || c.channel_id)).map(c => {
      const t = Number(c.type != null ? c.type : c.channel_type) || 0
      return {
        id: String(c.id || c.channel_id || ''),
        name: String(c.name || c.channel_name || ''),
        type: t,
        typeName: F.channelTypeName(t),
        guild_id: String(c.guild_id || guildId),
        guildId: String(c.guild_id || guildId),
        sub_type: Number(c.sub_type) || 0,
        position: Number(c.position) || 0,
        parent_id: String(c.parent_id || ''),
        owner_id: String(c.owner_id || ''),
        private_type: Number(c.private_type) || 0,
        speak_permission: Number(c.speak_permission) || 0,
        application_id: String(c.application_id || ''),
        permissions: String(c.permissions || '')
      }
    })
    return { ok: true, configured: true, data }
  } catch (e) {
    return { ok: false, configured: true, error: String((e && e.message) || e) }
  }
}

// 频道同步：返回 guild + 子频道合并列表（供 channel/sync 落库）。
// 🚨 旧实现把上游失败 / MOCK 演示数据 / 0 结果一律吞成 {ok:true, data:[]}，
//    前端于是显示「同步完成」却「暂无频道数据」（典型假绿）。这里改 fail-closed：
//    无真实凭据、上游失败、0 结果都必须如实返回原因，绝不把演示数据当同步结果。
async function syncChannels() {
  const g = await getGuildList()
  if (!g || !g.ok) {
    return { ok: false, configured: !!(g && g.configured), error: (g && g.error) || '获取频道列表失败' }
  }
  if (g.configured === false) {
    return { ok: false, configured: false, error: '未配置真实 QQ 凭据，MOCK 演示频道不作为同步结果。请先在「我的机器人」补全 App Secret 并校验通过。' }
  }
  const guilds = (g && g.data) || []
  if (!guilds.length) {
    return { ok: true, configured: true, data: [], empty: true,
      note: '官方 GET /users/@me/guilds 返回 0 个频道：该机器人当前不在任何 QQ 频道内，请先在 QQ 中把机器人添加到频道。' }
  }
  const rows = []
  const errors = []
  const detailErrors = []
  for (const item of guilds) {
    // 官方 GET /guilds/{guild_id} 补 9 字段频道详情；失败只记原因，绝不阻断整个列表
    let officialDetail = null
    const d = await getGuildDetail(item.id)
    if (d && d.ok && d.configured !== false && d.data) officialDetail = d.data
    else detailErrors.push('频道 ' + item.id + ' 详情：' + ((d && d.error) || '未返回真值'))
    // 与小程序蓝本 handleChannelSync 一致的扁平 rows 结构（页面字段命名保持不变）
    rows.push({
      id: item.id, name: item.name, type: 'guild', typeName: '频道',
      guildId: '', guildName: '', icon: item.icon || '', memberCount: item.memberCount || 0,
      official: officialDetail
    })
    const c = await getChannelList(item.id)
    if (!c || !c.ok) {
      errors.push('频道 ' + item.id + ' 子频道列表：' + ((c && c.error) || '读取失败'))
      continue
    }
    if (c.configured === false) continue // 单个频道 MOCK 数据不落库
    for (const ch of ((c && c.data) || [])) {
      rows.push({
        id: ch.id, name: ch.name, type: String(ch.type), typeName: ch.typeName,
        guildId: item.id, guildName: item.name,
        // 官方 Channel 12 字段逐字保留，供前端按官方文档展示
        official: {
          id: ch.id, guild_id: ch.guildId, name: ch.name, type: ch.type,
          sub_type: ch.sub_type, position: ch.position, parent_id: ch.parent_id,
          owner_id: ch.owner_id, private_type: ch.private_type,
          speak_permission: ch.speak_permission, application_id: ch.application_id,
          permissions: ch.permissions
        }
      })
    }
  }
  const notes = []
  if (errors.length) notes.push('部分频道子频道未同步：' + errors.join('；'))
  if (detailErrors.length) notes.push('部分频道详情未取到：' + detailErrors.join('；'))
  return {
    ok: true, configured: true, data: rows, empty: rows.length === 0,
    note: notes.join('｜')
  }
}

// 频道 markdown 降级成纯文本：频道场景 markdown 需内邀开通，未开通直接发会 50056
// 「不允许发送原生 markdown」。被拒的请求并没有下发消息，所以重试一次是安全的。
function mdToPlain(md) {
  return String(md == null ? '' : md)
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\*\*|__|~~|`/g, '')
    .replace(/^\s*[#>]\s*/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim().slice(0, 1000)
}

// 🚨 子频道有**两套互不相通的发送接口**，按子频道 type 分派（2026-11-16 修复）：
//   文字子频道(type=0 / 未查到) → POST /channels/{cid}/messages（content / embed / markdown）
//   论坛子频道(type=10007)      → PUT  /channels/{cid}/threads （body {title, content, format}）
//   直播子频道(type=10005)      → 暂无可用的发帖接口，明确报错，绝不假装成功。
// 对论坛频道打 /messages 会拿到 HTTP 200 + code 304023「push message is waiting for audit」，
// **没有 message_id、内容永远不会出现在帖子里**——这是「接口用错」的假成功，不是需要在审核的
// 文字消息。用户机器人在私域、intents 也全对，照样看不到，根因就在这里。
// 判据真源：known_channels.type（官方 /guilds/{gid}/channels 回传，同步时已落库）。
async function knownChannelType(channelId) {
  try {
    const db = require('./db')
    const cid = String(channelId || '')
    const cloudOn = String(process.env.BOTBUDDY_CLOUD_DB || '') === '1'
    if (!cid || typeof db.collection !== 'function' || (db.isMemory && db.isMemory() && !cloudOn)) return ''
    const row = await db.collection('known_channels').findOne({ id: cid })
    if (!row) return ''
    return String(row.type == null ? (row.channelType == null ? '' : row.channelType) : row.type)
  } catch (e) { return '' } // 查不到 / 未连接 ⇒ 按文字子频道保守处理，绝不阻断发送
}

// 论坛子频道发帖：官方 PUT /channels/{cid}/threads，body {title(必填), content, format}。
// format: 1文本 / 2HTML / 3Markdown / 4JSON；公众号卡片用 3 Markdown，标题与摘要分列、封面以
// 行内链接呈现（论坛正文允许带 URL，与文字子频道 content 禁 URL 不同）。成功返回 task_id。
async function publishForumThread(channelId, opts, text) {
  const title = String((opts && (opts.title || (opts.embed && opts.embed.title))) || '').trim().slice(0, 100)
  let body = ''
  if (opts && opts.markdown) body = mdContent(opts.markdown)
  else if (opts && opts.embed) {
    const e = opts.embed
    body = [e.description || '', opts.content || ''].filter(Boolean).join('\n')
    if (e.thumbnail && e.thumbnail.url) body += (body ? '\n\n' : '') + '![' + (e.title || '封面') + '](' + e.thumbnail.url + ')'
    if (e.prompt) body += (body ? '\n\n' : '') + String(e.prompt)
  } else body = String((opts && opts.content) || (text == null ? '' : text))
  // 🚨 论坛帖子正文允许 URL（与文字子频道 content 禁 URL 相反）：把真实原文做成
  //    Markdown 可点链接，读者点一下就能跳原文。只接受 http(s) 且不含空白/右括号的
  //    完整 URL；没有合法链接就不追加，绝不造占位短链（fail-closed）。
  //    此字段仅论坛路径使用——文字子频道走 sendChannelMessage 的 /messages 分支，
  //    那里从不读 opts.link，304003 防线零改动。
  const link = /^https?:\/\/[^\s)]+$/i.test(String((opts && opts.link) || '')) ? String(opts.link) : ''
  if (link) {
    // 🚨 实测坑：QQ 论坛 markdown 解析器会把 URL 里的 &times 当 HTML 实体 &times;（×），
    //    微信原文常见的 &timestamp= 被吞成 ×tamp= ⇒ 链接打开 404。先把 & 转成 &amp;，
    //    由平台解码回 &（只解一层，不会二次把 &times 再吃掉）。
    const mdLink = link.replace(/&/g, '&amp;')
    body += (body ? '\n\n' : '') + '[📖 阅读原文](' + mdLink + ')'
  }
  const payload = { title: title || body.slice(0, 50) || '分享', content: String(body || ''), format: 3 }
  const path = '/channels/' + channelId + '/threads'
  const j = await apiFetch(path, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: 'QQBot ' + (await getAppToken()), 'X-Union-Appid': currentCred().appId },
    body: JSON.stringify(payload)
  })
  const json = await j.json().catch(() => ({}))
  if (!j.ok) {
    const code = json.code || json.err_code
    const why = json.message || json.err_msg || json.msg || '上游未给出原因'
    console.error('[qqClient] 论坛发帖失败 ' + path + ' → HTTP ' + j.status + ' code=' + (code || '-') + ' msg=' + why)
    throw new Error('QQ API ' + path + ' → HTTP ' + j.status + '：' + hintOf(code || j.status, why) + '（code ' + (code || '-') + '）')
  }
  const code = json.code || json.err_code
  if (code && String(code) !== '0') throw new Error('QQ API ' + path + ' → ' + hintOf(code, json.message || code) + '（code ' + code + '）')
  const taskId = json.task_id || (json.data && json.data.task_id) || ''
  if (!taskId) throw new Error('QQ API ' + path + ' → 发帖未返回 task_id（响应：' + JSON.stringify(json).slice(0, 160) + '）')
  return { message_id: taskId, threadTaskId: taskId, audit: false, auditPending: false, delivered: true, mode: 'thread', raw: json }
}

// 发送子频道消息（频道主动消息：每个子频道每天 ≤20 条，先进审核）
// 🚨 官方「发送子频道消息」通用参数只有 content / embed / ark / message_reference / image /
//    msg_id / event_id / markdown，**没有 msg_type，也没有 keyboard**。此前把群聊的
//    keyboard 透传到频道 → 304057「not allowed custom keyborad」（2026-11-16 实测）。
//    embed 是频道唯一可用的结构化卡片：标题 / 描述 / 缩略图，正是公众号文章需要的三件套。
// 🚨 频道侧端点官方**没有 /v2 前缀**（与群 /v2/groups、单聊 /v2/users 不同）：
//    官方文档「发送子频道消息」= POST /channels/{channel_id}/messages；
//    botpy SDK 与官方 OAS 亦为 /channels/{channel_id}/messages。
//    旧实现自造 /v2/channels/... ⇒ 真实凭据下必然 HTTP 404 + code 11001「不支持的调用」。
async function sendChannelMessage(channelId, content, msgType) {
  // 论坛 / 直播子频道必须先按 type 分派，绝不能一律打 /messages 吃 304023 假成功。
  const ctype = await knownChannelType(channelId)
  if (ctype === '10007') {
    return safe(async () => {
      const opts = (content && typeof content === 'object') ? content : null
      const r = await publishForumThread(channelId, opts, content)
      console.log('[qqClient] 论坛子频道发帖成功 cid=' + channelId + ' task_id=' + r.threadTaskId)
      return r
    }, { message_id: 'mock_thread_' + Date.now(), audit: false, auditPending: false, delivered: false, mode: 'thread', note: 'MOCK：未真正发帖' })
  }
  if (ctype === '10005') {
    return { ok: false, configured: !isMock(), error: '直播子频道（type 10005）官方未提供发帖/发消息接口，请用文字或论坛子频道' }
  }
  return safe(async () => {
    const opts = (content && typeof content === 'object') ? content : null
    let body
    let needsForm = false
    if (opts) {
      if (opts.markdown) body = { markdown: { content: mdContent(opts.markdown) }, content: '' }
      else if (opts.embed) {
        body = { embed: opts.embed }
        if (opts.content) body.content = String(opts.content)
      } else if (opts.ark) body = { ark: opts.ark, content: '' }
      else body = { content: String(opts.content || '') }
      // keyboard 是群 / 单聊字段，频道传了必失败；这里显式丢弃，不替调用方背锅
      if (opts.image) body.image = opts.image
      // 本地图片直传（官方 multipart 专有字段 file_image）优先于 image URL：
      // 两者同时给时以二进制为准，避免"填了本地图却发出去的是旧链接"。
      if (opts.fileImage) { delete body.image; needsForm = true }
      // 官方「发送子频道消息」通用参数还包含 msg_id / event_id / message_reference：
      // 填了 msg_id 或 event_id 即为**被动消息**（不占主动消息 20 条/天配额、不经人工审核）。
      // 频道里有 @机器人 的 Message 时用它，是公域机器人唯一能「立刻可见」的通道。
      if (opts.msgId) body.msg_id = String(opts.msgId)
      if (opts.eventId) body.event_id = String(opts.eventId)
      if (opts.messageReference) body.message_reference = opts.messageReference
    } else {
      // 频道接口官方字段集里**没有 msg_type**（那是群/单聊的字段）；旧实现照搬群聊模板带上它，
      // 与上方注释自相矛盾。这里只发官方字段，避免上游按严格 schema 校验时返 400。
      // msgType 形参保留：不破坏既有调用方签名，频道场景本身也不识别它。
      body = { content: String(content == null ? '' : content) }
    }
    const path = '/channels/' + channelId + '/messages'
    const fileImage = needsForm ? opts.fileImage : null
    let r2
    try {
      r2 = await postMessageJson(path, body, fileImage)
    } catch (e) {
      const msg = String((e && e.message) || e)
      if (!body.markdown || !/code\s+50056\b/.test(msg)) throw e
      // 50056 = 频道未开通原生 markdown；改发纯文本（同一条消息，被拒的那次没下发）
      // 图片与本条 markdown 无关，降级时继续带上，不因正文格式被拒把图一起丢掉。
      r2 = await postMessageJson(path, { content: mdToPlain(body.markdown.content) }, fileImage)
    }
    // 审核中（304023）官方不给 message_id，只给 audit_id。
    // 用**真实的审核单号**填充 message_id，让所有既有「有 id 才算成功」的调用方不至于把
    // 「已排队等审核」误判成网络失败而重复发送；但 delivered 明确为 false —— 审核通过前
    // 频道里看不到，这一条必须让上层能如实展示（绝不把审核中当已送达）。
    return {
      message_id: r2.message_id || r2.auditId || '',
      audit: r2.audit === true,
      auditPending: r2.auditPending === true,
      delivered: r2.audit === true ? false : true,
      auditId: r2.auditId || '',
    }
  }, { message_id: 'mock_chan_' + Date.now(), audit: false, auditPending: false, delivered: false, auditId: '', note: 'MOCK：未真正下发' })
}

// 读取子频道最近消息：官方 GET /channels/{channel_id}/messages?limit=N（无 /v2 前缀）。
// 用途只有一个——**核对「审核中」的那条最终有没有真的出现在子频道里**。
// 🚨 该接口只对私域机器人 / 有相应权限的应用开放；被拒时把官方 code 原样抛出（不假装 0 条）。
async function getChannelMessages(channelId, limit) {
  if (isMock()) return notConfigured('按官方文档 GET /channels/{channel_id}/messages 读取子频道消息')
  const cid = String(channelId || '')
  if (!cid) throw new Error('缺少 channelId')
  const n = Math.max(1, Math.min(100, Number(limit) || 50))
  const j = await apiGet('/channels/' + cid + '/messages?limit=' + n)
  const arr = Array.isArray(j) ? j : ((j && (j.data || j.messages)) || [])
  return {
    channelId: cid,
    limit: n,
    list: (Array.isArray(arr) ? arr : []).map(function (m) {
      const embeds = Array.isArray(m.embeds) ? m.embeds : (m.embed ? [m.embed] : [])
      return {
        id: String(m.id || m.message_id || ''),
        content: String(m.content || ''),
        timestamp: String(m.timestamp || ''),
        embeds: embeds.map(function (e) { return { title: String((e && e.title) || ''), description: String((e && e.description) || '') } }),
        author: String((m.author && (m.author.username || m.author.id)) || ''),
        bot: !!(m.author && m.author.bot),
      }
    }),
  }
}

// 精华消息列表
async function getChannelPins(channelId) {
  return safe(async () => {
    const j = await apiGet('/channels/' + channelId + '/pins')
    return { list: (j.data || []).map(p => ({ id: p.message_id, content: p.content || '' })) }
  }, { list: [{ id: 'msg_pin_1', content: '欢迎来到频道，请先阅读置顶公告' }] })
}

// 论坛帖子列表（官方 content/forum，GET /channels/{channel_id}/threads）
// 🚨 官方文档顶层是 { threads, is_finish }，每条帖子的真实字段在 thread_info 内；
//    旧实现读 j.data、把字段当平铺 ⇒ 真频道有帖也解析成 0 条（页面「暂无帖子」）。
//    未配置 / 上游失败 / 非官方结构一律 fail-closed，绝不返回演示空列表冒充「没有帖子」。
async function getForumThreads(channelId) {
  if (isMock()) return notConfigured('按官方文档 GET /channels/{channel_id}/threads 获取论坛帖子列表')
  try {
    const cid = String(channelId || '').trim()
    if (!cid) return { ok: false, configured: true, error: '缺少 channelId' }
    const j = await apiGet('/channels/' + cid + '/threads')
    if (!Array.isArray(j.threads)) {
      return { ok: false, configured: true, error: '官方未按文档返回 threads 数组，无法确认帖子列表（不按空列表处理）' }
    }
    const list = j.threads.map(function (t) {
      const info = (t && t.thread_info) || {}
      return {
        threadId: String(info.thread_id || ''),
        title: String(info.title || ''),
        authorId: String((t && t.author_id) || ''),
        dateTime: String(info.date_time || ''),
        content: String(info.content || '')
      }
    }).filter(function (x) { return x.threadId })
    return { ok: true, configured: true, data: { list, isFinish: Number(j.is_finish) === 1 } }
  } catch (e) {
    return { ok: false, configured: true, error: String((e && e.message) || e) }
  }
}

// 申请接口权限（11253/610009 等错误由上层翻成人话）
async function applyApiPerm(guildId, path) {
  return safe(async () => {
    const r = await apiFetch('/v2/guilds/' + guildId + '/api_permissions', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'QQBot ' + (await getAppToken()), 'X-Union-Appid': currentCred().appId },
      body: JSON.stringify({ path, method: 'GET', desc: 'BOTbuddy 频道能力' })
    })
    const j = await r.json().catch(() => ({}))
    return { applied: true, api: j.api || '' }
  }, { applied: false, note: 'MOCK：未真正提交申请（需真实凭据 + 应用级权限已开放）' })
}

/* ── 富媒体 ── */

// URL 上传并发送（file_type 1图/2视频/3语音/4文件）
// fileData：base64 内联音频（点歌场景，桌面端无公网存储时用，替代 url）
async function sendUrlMedia(targetType, targetId, url, fileType, srvSendMsg, fileData) {
  return safe(async () => {
    const base = targetType === 'c2c' ? '/v2/users/' + targetId + '/files' : '/v2/groups/' + targetId + '/files'
    const body = { file_type: fileType, srv_send_msg: !!srvSendMsg }
    if (fileData) body.file_data = fileData
    else body.url = url
    const r = await apiFetch(base, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'QQBot ' + (await getAppToken()), 'X-Union-Appid': currentCred().appId },
      body: JSON.stringify(body)
    })
    const j = await r.json().catch(() => ({}))
    // 🚨 旧实现不看状态码：官方 4xx（超 5MB / 类型不支持 / 无权限）时 j 是错误体，
    //    这里仍返回 {file_uuid:'',file_info:'',ttl:0}，外层 safe() 包成 ok:true ⇒
    //    界面显示「已提交」但一条都没发出去（假绿，用户 12-09 实测富媒体"成功"却无消息）。
    //    现在：非 2xx 或拿不到任何文件标识一律抛错，让 safe 转成 ok:false 如实上报。
    const fid = String(j.file_uuid || j.file_info || j.message_id || '')
    if (!r.ok || !fid) {
      const code = j.code || j.err_code || ''
      throw new Error('QQ API ' + base + ' → HTTP ' + r.status + ': ' + (j.message || j.msg || '未返回文件标识') +
        (code ? ' (code ' + code + ')' : '') +
        '（原始响应：' + (JSON.stringify(j).slice(0, 200) || '空') + '）')
    }
    return { file_uuid: j.file_uuid || '', file_info: j.file_info || '', ttl: j.ttl || 0, message_id: j.message_id || '' }
  }, { file_uuid: 'mock_uuid_' + Date.now(), file_info: 'mock_file_info', ttl: 0, note: 'MOCK：未真正上传' })
}

// 分片富媒体上传（本地文件；此处保留契约占位，真实分片见 REFERENCE「富媒体上传」）
async function uploadRichMedia(targetType, targetId, fileType, fileName, fileSize) {
  return safe(async () => {
    const base = targetType === 'c2c' ? '/v2/users/' + targetId + '/files' : '/v2/groups/' + targetId + '/files'
    const r = await apiFetch(base, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'QQBot ' + (await getAppToken()), 'X-Union-Appid': currentCred().appId },
      body: JSON.stringify({ file_type: fileType, file_name: fileName, file_size: fileSize })
    })
    const j = await r.json().catch(() => ({}))
    return { file_uuid: j.file_uuid || '', file_info: j.file_info || '' }
  }, { file_uuid: 'mock_rich_' + Date.now(), file_info: 'mock_file_info', note: 'MOCK：未真正上传' })
}

// B 站视频内嵌（msg_type=7）
async function sendBiliVideo(targetType, targetId, bvid, title) {
  return safe(async () => {
    return sendChannelMessageRaw(targetType, targetId, { msg_type: 7, content: '', media: { bvid, title } })
  }, { message_id: 'mock_bili_' + Date.now(), bvid, title, note: 'MOCK：未真正下发' })
}

// 直接发送已上传的 file_info
async function sendFileInfo(targetType, targetId, fileInfo) {
  return safe(async () => {
    return sendChannelMessageRaw(targetType, targetId, { msg_type: 7, content: '', file_info: fileInfo })
  }, { message_id: 'mock_fi_' + Date.now(), note: 'MOCK：未真正下发' })
}

// 内部：按目标类型选消息端点（群/单聊走 /v2，子频道走无前缀的 /channels）
async function sendChannelMessageRaw(targetType, targetId, body) {
  const path = targetType === 'c2c' ? '/v2/users/' + targetId + '/messages'
    : targetType === 'channel' ? '/channels/' + targetId + '/messages'
      : '/v2/groups/' + targetId + '/messages'
  const r2 = await postMessageJson(path, body)
  return { message_id: r2.message_id || r2.auditId || '', audit: r2.audit === true, auditId: r2.auditId || '' }
}

// 点歌：音乐直链
async function getMusicUrl(songId) {
  return safe(async () => {
    // 真实接入：web-music-api（netease/kuwo/migu）解析直链；这里只保留契约
    return { url: '', songId, source: 'web-music-api' }
  }, { url: 'https://example.invalid/mock.mp3', songId, source: 'mock', note: 'MOCK：演示直链不可播放' })
}

/* ── 单聊 C2C ── */

// 发送单聊消息（msgType: text/markdown/card；card 时 content 必须空、imageUrl 必须清空）
// msgId：收到 C2C_MESSAGE_CREATE 事件时的事件 msg_id——带上才是被动回复（不受主动消息条数限制），
//        不带则算主动消息（官方限每用户每天 4 条）。
async function sendC2cMessage(targetOpenid, content, msgType, card, msgId) {
  return safe(async () => {
    // 官方：用户关闭「主动消息」后机器人无法主动发消息；带 msg_id 的被动回复不受影响。
    // gate 读库失败 / 抛错一律放行，最终由官方裁决并如实回显，绝不冒充「已知允许」。
    if (!msgId && proactiveGate) {
      let gate = null
      try { gate = await proactiveGate({ botAppId: currentCred().appId, openid: String(targetOpenid || '') }) }
      catch (e) { gate = null }
      if (gate && gate.allowed === false) throw new Error(gate.message || '该用户已关闭主动消息，官方会拒发')
    }
    const body = { msg_type: msgType === 'markdown' ? 2 : (msgType === 'card' ? 8 : 0), content: msgType === 'text' ? content : '' }
    if (msgType === 'markdown') body.markdown = { content }
    if (msgType === 'card' && card) body.card = card
    let msgSeq = 0
    if (msgId) { body.msg_id = msgId; msgSeq = bumpMsgSeq(msgId); body.msg_seq = msgSeq }
    // ⚠️ openid 绝不 urlencode：openid 含 + / =，编码后 QQ 侧 @ 不上且零报错（项目铁律）。
    //    路径里直接拼接原始 openid。
    const r2 = await postMessageJson('/v2/users/' + targetOpenid + '/messages', body)
    // 单聊成功常为 204 No Content：noContent=true 交给上层判「已送达」（subscribe.deliver）
    // msgSeq 回传给上层落库，确保留痕的序号与实际发出的 msg_seq 同源（官方相同 msg_id+msg_seq 重复会失败）
    return { messageId: r2.message_id || '', noContent: !!r2.noContent, refIdx: (r2.raw && r2.raw.ext_info && r2.raw.ext_info.ref_idx) || '', msgSeq }
  }, { messageId: 'mock_c2c_' + Date.now(), refIdx: '', msgSeq: 0, note: 'MOCK：未真正下发' })
}

// ── 官方单聊扩展能力（2026-11 对齐 autogen 文档）──

// msg_type=6 输入中状态：input_notify {input_type:1, input_second:≤60}，无正文。
async function sendC2cInput(targetOpenid, inputSecond, msgId) {
  return safe(async () => {
    const sec = Math.max(1, Math.min(60, Number(inputSecond) || 5))
    const body = { msg_type: 6, content: '', input_notify: { input_type: 1, input_second: sec } }
    let msgSeq = 0
    if (msgId) { body.msg_id = msgId; msgSeq = bumpMsgSeq(msgId); body.msg_seq = msgSeq }
    const r2 = await postMessageJson('/v2/users/' + targetOpenid + '/messages', body)
    return { messageId: r2.message_id || '', noContent: !!r2.noContent, refIdx: (r2.raw && r2.raw.ext_info && r2.raw.ext_info.ref_idx) || '', msgSeq, inputSecond: sec }
  }, { messageId: '', refIdx: '', msgSeq: 0, inputSecond: 0, note: 'MOCK：未真正下发输入中状态' })
}

// 单聊富媒体上传：POST /v2/users/{openid}/files，srv_send_msg=false 只换 file_info（不占主动消息频次）。
// 当前仅实现单次上传：URL 直传或 base64 二进制直传；超过官方 5M 上限即 fail-closed 拒绝。
// 分片上传（prepare→PUT→part_finish→合并）是独立后续能力，接入点在「本函数之后、sendC2cMedia 之前」，
// 复用 cloudfunctions/qq-bot-api/qq_api.js 的 uploadPrepare/uploadPartFinish/uploadMediaByUploadId，
// 上层 c2c.js dispatchSend 只依赖本函数返回的 file_info，契约无需改动。
async function uploadC2cFile(targetOpenid, opts) {
  const o = opts || {}
  const fileType = Math.min(4, Math.max(1, Number(o.fileType) || 4))
  const fileData = String(o.fileData || '').replace(/^data:[^;]+;base64,/, '')
  const url = String(o.url || '').trim()
  const fileName = String(o.fileName || '').trim()
  return safe(async () => {
    if (!fileData && !url) throw new Error('富媒体上传缺少 url 或 file_data')
    // 官方：二进制直传 ≤5M；base64 膨胀约 4/3，按 base64 长度粗判，超限明确拒绝不假装成功
    if (fileData && Buffer.byteLength(fileData, 'utf8') > 7 * 1024 * 1024) {
      throw new Error('二进制直传超过官方 5M 上限（base64 估算），请压缩后重试或改用公网 URL')
    }
    const body = { file_type: fileType, srv_send_msg: false }
    if (fileData) { body.file_data = fileData; if (fileName) body.file_name = fileName }
    else body.url = url
    const r = await apiFetch('/v2/users/' + targetOpenid + '/files', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'QQBot ' + (await getAppToken()), 'X-Union-Appid': currentCred().appId },
      body: JSON.stringify(body)
    })
    const j = await r.json().catch(() => ({}))
    const code = j.code || j.err_code
    if (!r.ok || (code && String(code) !== '0')) {
      const why = j.message || j.err_msg || j.msg || '上游未给出原因'
      throw new Error('QQ API 富媒体上传 → HTTP ' + r.status + '：' + hintOf(code || r.status, why) + (code ? '（code ' + code + '）' : ''))
    }
    const fileInfo = String(j.file_info || '')
    if (!fileInfo) throw new Error('QQ API 富媒体上传未返回 file_info，不能发送富媒体消息')
    return { fileInfo, fileUuid: String(j.file_uuid || ''), ttl: Number(j.ttl) || 0 }
  }, { fileInfo: '', fileUuid: '', ttl: 0, note: 'MOCK：未真正上传' })
}

// msg_type=7 富媒体发送：media.file_info 来自 uploadC2cFile。
async function sendC2cMedia(targetOpenid, fileInfo, msgId) {
  return safe(async () => {
    const fi = String(fileInfo || '').trim()
    if (!fi) throw new Error('缺少 file_info：请先用富媒体上传接口获取')
    const body = { msg_type: 7, content: '', media: { file_info: fi } }
    let msgSeq = 0
    if (msgId) { body.msg_id = msgId; msgSeq = bumpMsgSeq(msgId); body.msg_seq = msgSeq }
    const r2 = await postMessageJson('/v2/users/' + targetOpenid + '/messages', body)
    return { messageId: r2.message_id || '', noContent: !!r2.noContent, refIdx: (r2.raw && r2.raw.ext_info && r2.raw.ext_info.ref_idx) || '', msgSeq }
  }, { messageId: '', refIdx: '', msgSeq: 0, note: 'MOCK：未真正下发富媒体' })
}

// 流式单片：POST /v2/users/{openid}/stream_messages。
// chunk = { inputMode:'replace'|'append', inputState:1|10, index, contentType:'text'|'markdown', contentRaw, streamMsgId, msgId }
// 官方响应 id 即 stream_msg_id（首片服务端生成，后续分片必须携带）。
async function sendC2cStreamChunk(targetOpenid, chunk) {
  const c = chunk || {}
  return safe(async () => {
    const body = {
      input_mode: c.inputMode === 'append' ? 'append' : 'replace',
      input_state: Number(c.inputState) === 10 ? 10 : 1,
      index: Math.max(0, Number(c.index) || 0),
      content_type: c.contentType === 'text' ? 'text' : 'markdown',
      content_raw: String(c.contentRaw || '')
    }
    if (c.msgId) { body.msg_id = c.msgId; body.msg_seq = c.msgSeq || bumpMsgSeq(c.msgId) }
    if (c.streamMsgId) body.stream_msg_id = c.streamMsgId
    if (c.isWakeup === true) body.is_wakeup = true
    const r2 = await postMessageJson('/v2/users/' + targetOpenid + '/stream_messages', body)
    return {
      streamMsgId: r2.message_id || String(c.streamMsgId || ''),
      messageId: r2.message_id || '',
      noContent: !!r2.noContent,
      refIdx: (r2.raw && r2.raw.ext_info && r2.raw.ext_info.ref_idx) || '',
      remainMsgLen: (r2.raw && r2.raw.remain_msg_len) || 0,
      msgSeq: body.msg_seq || 0
    }
  }, { streamMsgId: '', messageId: '', refIdx: '', remainMsgLen: 0, msgSeq: 0, note: 'MOCK：未真正下发流式分片' })
}

// 发送「带内联按钮」的 Markdown 消息（群聊 / 单聊）。
// QQ 官方结构：msg_type=2 + markdown.content + keyboard.content.rows[].buttons[]。
// keyboard 必须是官方结构（rows/buttons/render_data/action），由 keyboard.js 的 toOfficial() 产出。
// msgId 不为空时带 msg_id + 递增 msg_seq，算被动回复，不占主动消息每日 4 条限额。
async function sendRichMessage(opts) {
  const o = opts || {}
  const isC2C = o.isC2C === true
  const target = String(o.target || '')
  const content = String(o.content || '')
  const keyboard = o.keyboard || null
  const msgType = o.msgType === 'card' ? 8 : (o.msgType === 'text' && !keyboard ? 0 : 2)
  if (!target) return { ok: false, error: '缺少发送目标' }
  return safe(async () => {
    const body = {
      msg_type: msgType,
      content: msgType === 0 ? content : ''
    }
    if (msgType === 2) body.markdown = { content }
    if (msgType === 8 && o.card) body.card = o.card
    if (keyboard) body.keyboard = kbLib.normalizeOfficial(keyboard)
    if (o.msgId) { body.msg_id = o.msgId; body.msg_seq = bumpMsgSeq(o.msgId) }
    const path = isC2C
      ? '/v2/users/' + target + '/messages'
      : '/v2/groups/' + target + '/messages'
    const r2 = await postMessageJson(path, body)
    return { message_id: r2.message_id, messageId: r2.message_id }
  }, { message_id: 'mock_rich_' + Date.now(), note: 'MOCK：未真正下发' })
}

// 撤回单聊消息（2 分钟窗口由上层校验）
// ⚠️ 2026-12-12 真机踩坑：这里原先只 await apiFetch 就 return recalled:true，
//    而 apiFetch 对 4xx 直接返回 response（只在 502/503/504 换域名重试），
//    于是官方 306009/40061002/40064004 全部被误报成「已撤回」。
//    与群撤回同一口径：检查 HTTP 状态 + 响应体业务码，任何失败都抛给 safe() 转 ok:false。
async function recallC2cMessage(targetOpenid, messageId) {
  return safe(async () => {
    const r = await apiFetch('/v2/users/' + targetOpenid + '/messages/' + messageId, {
      method: 'DELETE', headers: { Authorization: 'QQBot ' + (await getAppToken()), 'X-Union-Appid': currentCred().appId }
    })
    // 官方成功是 HTTP 200 空体；空体视作无 code，兼容网关错误体（一行 json）。
    const j = await r.json().catch(() => ({}))
    const code = j.code || j.err_code
    if (!r.ok || (code && String(code) !== '0')) {
      const why = j.message || j.err_msg || j.msg || '上游未给出原因'
      throw new Error('QQ API 撤回单聊消息 → HTTP ' + r.status + '：' + hintOf(code || r.status, why) + (code ? '（code ' + code + '）' : ''))
    }
    return { recalled: true, messageId: String(messageId) }
  }, { recalled: false, messageId: String(messageId), note: 'MOCK：未真正撤回（需凭据）' })
}

// 频道主动消息审核中（304023）的统一人话。
// 五处调用方（手发频道消息 / 关键词测试推送 / 订阅定时推送 / 素材 / 文章卡片）都要说同一句，
// 各写一份必然漂移，这里做唯一真源：拼在回执后面即可（空串表示真的发出去了）。
const AUDIT_PENDING_NOTE = '频道主动消息已进人工审核（官方 304023 PUSH_MSG_ASYNC_OK），审核通过前子频道里看不到，机器人无法查询进度或加急'
function auditNoteOf(r) {
  return !!(r && r.data && r.data.audit === true) ? AUDIT_PENDING_NOTE : ''
}

module.exports = {
  // ⚠️ 必须是 getter：configured/MOCK 现在取决于「当前请求绑定的是哪台机器人」，
  //    如果导出成值，模块加载那一刻就冻结了（旧代码 15 个调用点会全部判错）。
  get MOCK() { return isMock() },
  get configured() { return !isMock() },
  isConfigured: function () { return !isMock() },
  isMock, currentCred, withBotCredential, setProactiveGate, verifyCredential, hintOf,
  // multipart 组包与发消息统一入口：私信（channelApi）也要用同一套
  // file_image 直传 + 304023/304024 审核态判定，避免两份实现各自漂移。
  buildFormData, postMessageJson,
  // 供事件网关复用：同一套凭据解析（ALS）+ 同一套域名兜底
  getAppToken, apiGet, apiFetch,
  notConfigured,
  getGroupList, getUserInfo, getGroupInfo, getBotState, getMuteSetting, generateUrlLink,
  setGlobalMute, muteMember, getJoinRequests, sendGroupMessage,
  // msg_type 归一化（纯函数）：导出只为可测 —— 字符串别名塞进 msg_type 会 40011000
  groupMsgTypeNum,
  // P2 群管理域（2026-11-14）
  recallGroupMessage, approveJoinRequest, getMemberList, getMemberDetail,
  batchRemoveMembers, getBlacklist, operateBlacklist,
  listJoinApprovalStrategies, createJoinApprovalStrategy, updateJoinApprovalStrategy,
  deleteJoinApprovalStrategy, executeJoinApprovalStrategy, setStrategyWhitelist,
  // P2 频道
  getGuildList, getChannelList, getGuildDetail, syncChannels, sendChannelMessage,
  knownChannelType, publishForumThread,
  getChannelPins, getForumThreads, applyApiPerm, getChannelMessages,
  auditNoteOf, AUDIT_PENDING_NOTE,
  // P2 富媒体
  sendUrlMedia, uploadRichMedia, sendBiliVideo, sendFileInfo, getMusicUrl,
  // P2 单聊
  sendC2cMessage, recallC2cMessage,
  sendC2cInput, uploadC2cFile, sendC2cMedia, sendC2cStreamChunk,
  // P8 带内联按钮的 Markdown 消息
  sendRichMessage
}
