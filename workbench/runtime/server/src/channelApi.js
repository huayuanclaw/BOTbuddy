// 频道（Guild）OpenAPI 能力层：严格一对一路径映射，不做二次语义包装。
//
// 官方文档（2026-11-16 逐篇核对，wiki/develop/api-v2/…）：
//   发送消息      POST   /channels/{channel_id}/messages            主动消息进人工审核；填 msg_id/event_id 为被动消息
//   内嵌格式      content 内 <@user_id> / @everyone / <#channel_id> / <emoji:id>（仅 type=1 系统表情）
//   撤回消息      DELETE /channels/{channel_id}/messages/{message_id}?hidetip=   仅私域
//   子频道详情    GET    /channels/{channel_id}
//   子频道列表    GET    /guilds/{guild_id}/channels
//   创建子频道    POST   /guilds/{guild_id}/channels                 仅私域 + 管理员
//   修改子频道    PATCH  /channels/{channel_id}                      仅私域 + 管理员
//   删除子频道    DELETE /channels/{channel_id}                      仅私域 + 管理员，删除不可恢复
//   在线人数      GET    /channels/{channel_id}/online_nums          仅音视频 / 直播子频道
//   成员列表      GET    /guilds/{guild_id}/members?after=&limit=    仅私域
//   成员详情      GET    /guilds/{guild_id}/members/{user_id}        仅私域
//   删除成员      DELETE /guilds/{guild_id}/members/{user_id}        仅私域 + 踢人权限
//   身份组列表    GET    /guilds/{guild_id}/roles                    仅私域
//   身份组成员    GET    /guilds/{guild_id}/roles/{role_id}/members  仅私域
//   全员禁言      PATCH  /guilds/{guild_id}/mute                     mute_seconds='0' 为解除
//   单人禁言      PATCH  /guilds/{guild_id}/members/{user_id}/mute
//   批量禁言      PATCH  /guilds/{guild_id}/mute + user_ids[]
//   消息频率      GET    /guilds/{guild_id}/message/setting
//   创建私信      POST   /users/@me/dms                              {recipient_id, source_guild_id}
//   发私信        POST   /dms/{guild_id}/messages                    每人每天 2 条主动 / 累计 200 条
//   撤回私信      DELETE /dms/{guild_id}/messages/{message_id}?hidetip=
//   表情表态      PUT/DELETE /channels/{cid}/messages/{mid}/reactions/{type}/{id}
//   表态用户      GET    /channels/{cid}/messages/{mid}/reactions/{type}/{id}?cookie=&limit=
//   帖子列表      GET    /channels/{cid}/threads                    仅私域，顶层 threads + is_finish
//   帖子详情      GET    /channels/{cid}/threads/{thread_id}        仅私域，顶层 thread
//
// 铁律：
//   ① 路径参数只允许平台下发的 opaque 字符（[A-Za-z0-9_-]），绝不把任意输入拼进 URL；
//   ② 失败一律抛错并把官方 code 原样带出（hintOf 翻人话），由 action 层 fail-closed；
//   ③ 未配置真实凭据（MOCK）时写操作绝不假装成功 —— 这里直接拒绝，不发演示数据；
//   ④ 子频道发送只有一个实现（qqClient.sendChannelMessage）；私信是独立端点，
//      审核态按官方错误码表单独判定，绝不把 304023/304024 当失败。
const qq = require('./qqClient')

const ID_RE = /^[A-Za-z0-9_-]+$/

// 官方错误码表（openapi/error/error.html 原文）：
//   304023 PUSH_MSG_ASYNC_OK 推送消息异步调用成功, 等待人工审核
//   304024 REPLY_MSG_ASYNC_OK 回复消息异步调用成功, 等待人工审核
// 两者都是「平台已收下、排队等审核」的**成功语义**，HTTP 200 + 业务 code，
// 只回 data.message_audit.audit_id、不给 message_id。审核通过前对方看不到，
// 机器人也查不到进度。绝不按失败处理（旧实现抛错 ⇒ 界面出现「发送失败：（不是失败）」）。
const DMS_AUDIT_CODES = new Set(['304023', '304024'])

// 平台 id 一律 opaque 串：非法/超长直接抛，避免路径穿越与 SSRF 式拼接
function idOf(v, name, max) {
  const s = String(v == null ? '' : v).trim()
  if (!s) throw new Error('缺少 ' + (name || 'id'))
  if (s.length > (max || 128) || !ID_RE.test(s)) throw new Error((name || 'id') + ' 不是合法的平台 id：' + s.slice(0, 32))
  return s
}

function requireReal() {
  if (qq.isMock()) {
    throw new Error('当前机器人没有真实 AppSecret，频道接口无法调用（不返回演示数据）。请到「我的机器人」补全凭据并校验通过。')
  }
}

// 统一请求：apiFetch 已做域名兜底；这里只补 Authorization / 错误码 → 人话。
// 204 / 200 空体是官方多个写接口的正常返回（撤回、禁言、表态），不能当失败。
async function call(method, path, body) {
  requireReal()
  const tk = await qq.getAppToken()
  const headers = { Authorization: 'QQBot ' + tk, 'X-Union-Appid': qq.currentCred().appId }
  const init = { method, headers }
  if (body !== undefined && body !== null) {
    headers['Content-Type'] = 'application/json'
    init.body = JSON.stringify(body)
  }
  const r = await qq.apiFetch(path, init)
  const text = await r.text().catch(() => '')
  let j = {}
  if (text) { try { j = JSON.parse(text) } catch (e) { j = {} } }
  const code = j.code || j.err_code
  if (!r.ok || (code && String(code) !== '0')) {
    const why = j.message || j.err_msg || j.msg || (text ? text.slice(0, 120) : '上游未给出原因')
    // 不打印 token / 消息正文，只保留方法 / 路径 / 状态 / 官方码
    console.error('[channelApi] ' + method + ' ' + path + ' → HTTP ' + r.status + ' code=' + (code || '-') + ' msg=' + why)
    throw new Error('QQ API ' + method + ' ' + path + ' → HTTP ' + r.status + '：'
      + qq.hintOf(code || r.status, why) + (code ? '（code ' + code + '）' : ''))
  }
  return j
}

/* ── 子频道 ── */
function getChannelDetail(channelId) {
  return call('GET', '/channels/' + idOf(channelId, 'channelId'))
}

// 创建子频道：官方 body 白名单，未知字段一律丢弃（严格 schema 下多字段会被拒）
function createChannel(guildId, body) {
  const b = body || {}
  const payload = {}
  const put = (k, v) => { if (v !== undefined && v !== null && v !== '') payload[k] = v }
  put('name', b.name ? String(b.name).slice(0, 64) : undefined)
  put('type', b.type === 0 || b.type ? Number(b.type) : undefined)
  put('sub_type', b.subType === 0 || b.subType ? Number(b.subType) : undefined)
  put('position', b.position ? Number(b.position) : undefined)
  put('parent_id', b.parentId ? String(b.parentId) : undefined)
  put('private_type', b.privateType === 0 || b.privateType ? Number(b.privateType) : undefined)
  if (Array.isArray(b.privateUserIds) && b.privateUserIds.length) {
    payload.private_user_ids = b.privateUserIds.map(String).filter(Boolean)
  }
  put('speak_permission', b.speakPermission === 0 || b.speakPermission ? Number(b.speakPermission) : undefined)
  put('application_id', b.applicationId ? String(b.applicationId) : undefined)
  if (!payload.name) throw new Error('创建子频道必须填写名称')
  if (payload.type === undefined) payload.type = 0
  return call('POST', '/guilds/' + idOf(guildId, 'guildId') + '/channels', payload)
}

function patchChannel(channelId, body) {
  const b = body || {}
  const payload = {}
  const put = (k, v) => { if (v !== undefined && v !== null && v !== '') payload[k] = v }
  put('name', b.name ? String(b.name).slice(0, 64) : undefined)
  put('position', b.position ? Number(b.position) : undefined)
  put('parent_id', b.parentId ? String(b.parentId) : undefined)
  put('private_type', b.privateType === 0 || b.privateType ? Number(b.privateType) : undefined)
  put('speak_permission', b.speakPermission === 0 || b.speakPermission ? Number(b.speakPermission) : undefined)
  if (!Object.keys(payload).length) throw new Error('没有要修改的字段')
  return call('PATCH', '/channels/' + idOf(channelId, 'channelId'), payload)
}

function deleteChannel(channelId) {
  return call('DELETE', '/channels/' + idOf(channelId, 'channelId'))
}

// 在线人数只对音视频 / 直播子频道有意义，文字子频道官方会直接报错（如实透出，不填 0）
function onlineNums(channelId) {
  return call('GET', '/channels/' + idOf(channelId, 'channelId') + '/online_nums')
}

/* ── 消息 ── */
// 发送统一走 qqClient.sendChannelMessage（唯一实现：markdown 50056 降级 + 304023 审核态）
async function sendMessage(channelId, opts) {
  const cid = idOf(channelId, 'channelId')
  const o = opts || {}
  // 频道接口要求 content / embed / ark / image / markdown 至少有一个
  // （multipart 场景可只给 file_image）
  const hasAny = !!(o.content || o.embed || o.markdown || o.ark || o.image || o.fileImage)
  if (!hasAny) throw new Error('content / embed / ark / image / markdown / file_image 至少要有一个字段')
  const payload = { ...o }
  if (o.content) payload.content = String(o.content).slice(0, 2000)
  const r = await qq.sendChannelMessage(cid, payload)
  if (!r || r.ok !== true) {
    throw new Error((r && r.error) || '频道消息发送失败（上游未给出原因）')
  }
  if (r.configured === false) throw new Error('当前机器人没有真实 AppSecret，消息未真正下发（不返回演示结果）')
  return r.data || {}
}

function recallMessage(channelId, messageId, hideTip) {
  const q = hideTip ? '?hidetip=true' : ''
  return call('DELETE', '/channels/' + idOf(channelId, 'channelId')
    + '/messages/' + idOf(messageId, 'messageId', 160) + q)
}

function reaction(channelId, messageId, type, emojiId, on) {
  const path = '/channels/' + idOf(channelId, 'channelId')
    + '/messages/' + idOf(messageId, 'messageId', 160)
    + '/reactions/' + Number(type || 1) + '/' + idOf(emojiId, 'emojiId', 32)
  return call(on ? 'PUT' : 'DELETE', path)
}

function reactionUsers(channelId, messageId, type, emojiId, cookie, limit) {
  let path = '/channels/' + idOf(channelId, 'channelId')
    + '/messages/' + idOf(messageId, 'messageId', 160)
    + '/reactions/' + Number(type || 1) + '/' + idOf(emojiId, 'emojiId', 32)
  const n = Math.max(1, Math.min(50, Number(limit) || 20))
  path += '?cookie=' + encodeURIComponent(String(cookie || '')) + '&limit=' + n
  return call('GET', path)
}

/* ── 成员 / 身份组（全部仅私域） ── */
function listMembers(guildId, after, limit) {
  const n = Math.max(1, Math.min(400, Number(limit) || 100))
  return call('GET', '/guilds/' + idOf(guildId, 'guildId')
    + '/members?after=' + encodeURIComponent(String(after || '0')) + '&limit=' + n)
}

function getMember(guildId, userId) {
  return call('GET', '/guilds/' + idOf(guildId, 'guildId') + '/members/' + idOf(userId, 'userId'))
}

// 删除成员：官方 body 可带 add_blacklist / delete_history_msg_days（仅 3/7/15/30/-1）
const DELETE_HISTORY_DAYS = [0, 3, 7, 15, 30, -1]
function removeMember(guildId, userId, opts) {
  const o = opts || {}
  const payload = {}
  if (o.addBlacklist === true || o.addBlacklist === false) payload.add_blacklist = !!o.addBlacklist
  const days = Number(o.deleteHistoryMsgDays)
  if (days) {
    if (DELETE_HISTORY_DAYS.indexOf(days) < 0) throw new Error('撤回消息天数只支持 3 / 7 / 15 / 30 / -1（-1 = 全部）')
    payload.delete_history_msg_days = days
  }
  return call('DELETE', '/guilds/' + idOf(guildId, 'guildId') + '/members/' + idOf(userId, 'userId'),
    Object.keys(payload).length ? payload : undefined)
}

function listRoles(guildId) {
  return call('GET', '/guilds/' + idOf(guildId, 'guildId') + '/roles')
}

function listRoleMembers(guildId, roleId, startIndex, limit) {
  const n = Math.max(1, Math.min(400, Number(limit) || 100))
  return call('GET', '/guilds/' + idOf(guildId, 'guildId') + '/roles/' + idOf(roleId, 'roleId')
    + '/members?start_index=' + encodeURIComponent(String(startIndex || '0')) + '&limit=' + n)
}

/* ── 禁言 / 消息频率 ── */
// 官方两个字段都是**字符串**，二选一；'0' = 解除。传数值会被严格 schema 拒。
function muteBody(seconds) {
  const s = String(seconds == null ? '' : seconds).trim()
  if (!s) throw new Error('请填写禁言秒数（0 = 解除禁言）')
  const n = Number(s)
  if (!isFinite(n) || n < 0) throw new Error('禁言秒数必须是非负数字（0 = 解除）')
  return { mute_seconds: String(Math.floor(n)) }
}

function muteGuild(guildId, seconds) {
  return call('PATCH', '/guilds/' + idOf(guildId, 'guildId') + '/mute', muteBody(seconds))
}

function muteMember(guildId, userId, seconds) {
  return call('PATCH', '/guilds/' + idOf(guildId, 'guildId') + '/members/' + idOf(userId, 'userId') + '/mute',
    muteBody(seconds))
}

function muteMembers(guildId, userIds, seconds) {
  const list = (Array.isArray(userIds) ? userIds : []).map(String).map(s => s.trim()).filter(Boolean)
  if (!list.length) throw new Error('请至少选择一个成员')
  if (list.length > 100) throw new Error('单次批量禁言最多 100 人')
  for (const u of list) idOf(u, 'userId')
  const body = muteBody(seconds)
  body.user_ids = list
  return call('PATCH', '/guilds/' + idOf(guildId, 'guildId') + '/mute', body)
}

function getMessageSetting(guildId) {
  return call('GET', '/guilds/' + idOf(guildId, 'guildId') + '/message/setting')
}

/* ── 私信（DMS） ── */
function createDms(recipientId, sourceGuildId) {
  return call('POST', '/users/@me/dms', {
    recipient_id: idOf(recipientId, 'recipientId'),
    source_guild_id: idOf(sourceGuildId, 'sourceGuildId')
  })
}

// 私信消息体与「发送子频道消息」一致（官方原文）；这里同样复用唯一发送实现，
// 只是把路径换成 /dms/{guild_id}/messages（私信 guild_id 来自创建会话 / DIRECT_MESSAGE_CREATE 事件）。
//
// 🚨 主动 / 被动是私信唯一的生死线（官方 dms.html 原文）：
//   · 填 msg_id ⇒ 被动消息，没有条数限制；
//   · 不填 ⇒ 主动消息，每个机器人每天对同一用户仅 2 条、每天累计 200 条。
//   超额官方返回 HTTP **404** + code 304049/304050 —— 只看状态码会误判成「会话不存在」，
//   所以这里必须按 code 判，并把 code 挂到 error 上供 action 层分流（重建会话 / 提示额度）。
async function sendDmsMessage(dmsGuildId, opts) {
  const gid = idOf(dmsGuildId, 'dmsGuildId')
  const o = opts || {}
  // 官方私信消息体与「发送子频道消息」一致：content / embed / ark / image / markdown /
  // message_reference 至少给一个；multipart 场景可用 file_image 单独成一条图片消息。
  const hasAny = !!(o.content || o.embed || o.markdown || o.ark || o.image || o.fileImage)
  if (!hasAny) throw new Error('content / embed / ark / image / markdown / file_image 至少要有一个字段')
  requireReal()
  const tk = await qq.getAppToken()
  const body = {}
  if (o.content) body.content = String(o.content).slice(0, 2000)
  if (o.markdown) body.markdown = { content: String(o.markdown) }
  if (o.embed) body.embed = o.embed
  if (o.ark) body.ark = o.ark
  // 本地图与图片 URL 同时给时以二进制为准（与子频道一致）
  if (o.image && !o.fileImage) body.image = String(o.image)
  // 引用消息：官方 message_reference 对象（子频道与私信同结构）
  if (o.messageReference) body.message_reference = o.messageReference
  const msgId = o.msgId ? String(o.msgId).trim() : ''
  if (msgId) body.msg_id = msgId
  // 填 event_id 同样是**被动消息**（回复某条事件，不吃主动额度、不进审核）
  const eventId = o.eventId ? String(o.eventId).trim() : ''
  if (eventId) body.event_id = eventId
  const fd = o.fileImage ? qq.buildFormData(body, o.fileImage) : null
  const r = await qq.apiFetch('/dms/' + gid + '/messages', {
    method: 'POST',
    headers: fd
      ? { Authorization: 'QQBot ' + tk, 'X-Union-Appid': qq.currentCred().appId }
      : { 'Content-Type': 'application/json', Authorization: 'QQBot ' + tk, 'X-Union-Appid': qq.currentCred().appId },
    body: fd || JSON.stringify(body)
  })
  const j = await r.json().catch(() => ({}))
  const code = j.code || j.err_code
  const codeStr = code ? String(code) : ''
  // 🚨 304023 / 304024 = 官方「异步调用成功，等待人工审核」，不是失败。
  //    旧实现把它落进下面通用错误分支，桌面端于是显示
  //    「私信发送失败：频道消息在审核中（不是失败）（code 304023）· HTTP 200」。
  //    这里如实返回「已提交、未送达」的结构化结果，交给 action 层展示审核态。
  if (DMS_AUDIT_CODES.has(codeStr)) {
    const au = (j.data && j.data.message_audit) || {}
    const auditId = String(au.audit_id || j.audit_id || '')
    console.log('[channelApi] 私信已提交人工审核 code=' + codeStr
      + ' audit_id=' + (auditId || '-') + ' passive=' + !!msgId)
    return {
      message_id: '', audit: true, auditPending: true, delivered: false,
      auditId, auditCode: codeStr, passive: !!msgId, raw: j
    }
  }
  if (!r.ok || (code && codeStr !== '0')) {
    // 有业务 code 时以 code 的官方解释为主（HTTP 404 在这里是限频/会话类错误的通用外壳，不具信息量）
    const hint = qq.hintOf(code, j.message || j.err_msg || '上游未给出原因')
    const err = new Error('私信发送失败：' + hint + (code ? '（code ' + code + '）' : '') + ' · HTTP ' + r.status)
    err.code = code ? String(code) : ''
    err.httpStatus = r.status
    throw err
  }
  return { message_id: String(j.id || j.message_id || ''), passive: !!msgId, raw: j }
}

function recallDmsMessage(dmsGuildId, messageId, hideTip) {
  return call('DELETE', '/dms/' + idOf(dmsGuildId, 'dmsGuildId')
    + '/messages/' + idOf(messageId, 'messageId', 160) + (hideTip ? '?hidetip=true' : ''))
}

/* ── 论坛帖子（官方 content/forum，仅私域）── */
// 官方文档（2026-11-16 逐字核对）：
//   GET /channels/{channel_id}/threads          → { threads:[Thread], is_finish }
//   GET /channels/{channel_id}/threads/{thread_id} → { thread: ThreadInfo }
// 🚨 顶层字段是 threads / thread，**不是 data**；真实字段在 thread_info 里
//    （thread_id / title / content / date_time）。旧实现读 j.data、把字段当平铺，
//    于是真频道有帖也解析成 0 条，页面永远显示「该子频道暂无帖子」。
// 公域机器人调用官方会拒绝；调用失败一律抛错并由 action 层 fail-closed，不返回演示空列表。
function listForumThreads(channelId) {
  return call('GET', '/channels/' + idOf(channelId, 'channelId') + '/threads')
}

function getForumThread(channelId, threadId) {
  return call('GET', '/channels/' + idOf(channelId, 'channelId')
    + '/threads/' + idOf(threadId, 'threadId', 160))
}

module.exports = {
  idOf,
  // 子频道
  getChannelDetail, createChannel, patchChannel, deleteChannel, onlineNums,
  // 消息
  sendMessage, recallMessage, reaction, reactionUsers,
  // 成员 / 身份组
  listMembers, getMember, removeMember, listRoles, listRoleMembers,
  // 禁言 / 频率
  muteGuild, muteMember, muteMembers, getMessageSetting,
  // 私信
  createDms, sendDmsMessage, recallDmsMessage,
  // 论坛帖子
  listForumThreads, getForumThread
}
