'use strict'
/**
 * 频道（Guild）官方能力守卫（2026-11-16）
 * ─────────────────────────────────────────────────────────────
 * 被守护的实现：
 *   server/src/channelApi.js         —— 一对一路径映射（官方 30 篇文档逐条核对）
 *   server/src/actions/channelOps.js —— channel/op 分发（登录态 / 二次确认 / fail-closed）
 *   server/src/data/channelCapabilities.js —— 能力矩阵（页面「能力」Tab 的唯一真源）
 *   desktop/src/pages/channel/Channel.page.tsx —— 视图（只提交参数、原样展示官方回包）
 *
 * 断言分四段：
 *   A. 静态：路径与字段口径（无 /v2、mute_seconds 为字符串、id 白名单、唯一发送实现）
 *   B. channelApi 真跑（桩 qqClient + 桩 HTTP）：真实请求路径、body 白名单、204 空体、
 *      官方错误码透出、MOCK 拒绝写操作、路径穿越拒绝
 *   C. channel/op 真跑（桩 channelApi）：401 门控、破坏性操作二次确认、审核态文案、
 *      参数校验、403/502 语义、known_channels 双键写回
 *   D. 变异翻红：每组改坏一处，判据必须变红（防假绿）
 *
 * 运行：node scripts/verify-channel-ops.js
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const P = {
  api: path.join(ROOT, 'server/src/channelApi.js'),
  ops: path.join(ROOT, 'server/src/actions/channelOps.js'),
  caps: path.join(ROOT, 'server/src/data/channelCapabilities.js'),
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

/* ── 模块加载：桩 + 相对 require 改绝对，便于变异副本也能拿到同一套桩 ── */
const TMP = []
function absolutize(src, filePath) {
  const dir = path.dirname(filePath)
  return src.replace(/require\((['"])(\.[^'"]+)\1\)/g, (m, q, rel) => {
    return 'require(' + JSON.stringify(path.resolve(dir, rel)) + ')'
  })
}
function installStub(absPath, exportsObj) {
  require.cache[absPath] = { id: absPath, filename: absPath, loaded: true, exports: exportsObj, children: [], paths: [] }
}
function loadModule(filePath, source, stubs, tag) {
  const code = absolutize(source, filePath)
  const target = path.join(__dirname, '.tmp-' + tag + '.js')
  fs.writeFileSync(target, '// 守卫临时副本（自动生成，运行结束即删）\n' + code)
  TMP.push(target)
  for (const [p, exp] of Object.entries(stubs || {})) installStub(p, exp)
  delete require.cache[target]
  return require(target)
}
function reload(filePath, source, stubs, tag) {
  for (const [p, exp] of Object.entries(stubs || {})) installStub(p, exp)
  return loadModule(filePath, source, stubs, tag + '-' + Math.random().toString(36).slice(2, 7))
}

// ── 桩 qqClient：记录每次 apiFetch，绝不联网 ──
function makeQQ(opts) {
  const o = opts || {}
  const calls = []
  const qq = {
    calls,
    isMock: () => !!o.mock,
    currentCred: () => ({ appId: 'APPID_TEST', secret: 'x', environment: 'production' }),
    getAppToken: async () => 'TOKEN_TEST',
    hintOf: (code, fallback) => {
      const m = {
        11253: '平台未向本应用开放该接口（11253）：属于应用级权限，普通机器人无法自助开通',
        610009: '平台无此接口（610009）：调用的端点不存在，请核对官方 v2 路径'
      }
      return m[Number(code)] || fallback || ('QQ 错误码 ' + code)
    },
    apiFetch: async (p, init) => {
      calls.push({ path: p, method: (init && init.method) || 'GET', body: (init && init.body) || null })
      if (o.onFetch) return o.onFetch(p, init)
      return {
        ok: true, status: 200,
        text: async () => JSON.stringify({ id: 'MSG_1', channel_id: 'C1', guild_id: 'G1' })
      }
    },
    auditNoteOf: r => (r && r.data && r.data.audit === true) ? '频道主动消息已进人工审核（官方 304023 PUSH_MSG_ASYNC_OK）' : ''
  }
  qq.sendChannelMessage = async (cid, payload) => {
    calls.push({ path: '/channels/' + cid + '/messages', method: 'POST', body: JSON.stringify(payload), viaSend: true })
    if (o.sendResult) return o.sendResult
    return { ok: true, configured: true, data: { message_id: 'MSG_1', audit: false, delivered: true, auditId: '' } }
  }
  return qq
}

/* ═════════ A. 静态口径 ═════════ */
function runA() {
  section('A. 静态：路径 / 字段 / 唯一实现')
  const api = SRC.api
  ok('A1 channelApi 全文不含 /v2 前缀（频道端点官方无 v2）', api.indexOf("'/v2/") < 0 && api.indexOf('"/v2/') < 0)
  ok('A2 发送子频道消息复用 qqClient.sendChannelMessage（不自建第二套发送语义）',
    /qq\.sendChannelMessage\(cid, payload\)/.test(api))
  const paths = [
    ["'/channels/' + idOf(channelId, 'channelId')", '子频道详情/删除'],
    ["'/guilds/' + idOf(guildId, 'guildId') + '/channels'", '创建子频道'],
    ["'/channels/' + idOf(channelId, 'channelId') + '/online_nums'", '在线人数'],
    ["'/users/@me/dms'", '创建私信会话'],
    ["'/guilds/' + idOf(guildId, 'guildId') + '/message/setting'", '消息频率'],
    ["'/reactions/' + Number(type || 1) + '/' + idOf(emojiId, 'emojiId', 32)", '表情表态']
  ]
  for (const [frag, name] of paths) ok('A3 ' + name + ' 路径按官方文档拼装', api.indexOf(frag) >= 0, frag)
  ok('A4 禁言 mute_seconds 以字符串下发（官方字段类型是 string）',
    /return \{ mute_seconds: String\(Math\.floor\(n\)\) \}/.test(api))
  ok('A5 平台 id 白名单正则存在且只放 [A-Za-z0-9_-]', /const ID_RE = \/\^\[A-Za-z0-9_-\]\+\$\//.test(api))
  ok('A6 撤回消息带 hidetip 查询参数', /hidetip=true/.test(api))
  ok('A7 删除成员只接受 3/7/15/30/-1 天撤回范围',
    /DELETE_HISTORY_DAYS = \[0, 3, 7, 15, 30, -1\]/.test(api))
  // 判据是「私信消息体与子频道发送同字段」，不锁写法：现行实现先把 msgId trim 再写
  // （`const msgId = o.msgId ? String(o.msgId).trim() : ''; if (msgId) body.msg_id = msgId`），
  // 与旧的 `if (o.msgId) body.msg_id = String(o.msgId)` 等价且更稳（空串不再写进 body）。
  ok('A8 私信发送与子频道发送同字段（content/markdown/embed/ark/image + msg_id）',
    /body\.markdown = \{ content: String\(o\.markdown\) \}/.test(api) &&
    (/if \(msgId\) body\.msg_id = msgId/.test(api) || /if \(o\.msgId\) body\.msg_id = String\(o\.msgId\)/.test(api)))
  const ops = SRC.ops
  ok('A9 channel/op 全部走 guard(user) 门控', /const g = guard\(user\); if \(g\) return g/.test(ops))
  ok('A10 破坏性操作必须 confirm===true（删除子频道 / 踢出成员）',
    (ops.match(/p\.confirm !== true/g) || []).length === 2)
  ok('A11 未注册进 PUBLIC（登录态专属）',
    fs.readFileSync(path.join(ROOT, 'server/src/actions/index.js'), 'utf8').indexOf("'channel/op'") < 0)
  const capsSrc = require(P.caps)
  const items = capsSrc.CAPS.reduce((n, g) => n + g.items.length, 0)
  ok('A12 能力矩阵条目数 > 20 且三态隐私标记齐全（' + items + ' 条）',
    items > 20 && capsSrc.CAPS.every(g => g.items.every(it => ['public', 'private', 'audit'].indexOf(it.privacy) >= 0)))
  ok('A13 能力矩阵含主动消息硬限制与事件订阅表',
    capsSrc.LIMITS.length >= 4 && capsSrc.EVENTS.some(e => e.name === 'MESSAGE_AUDIT_PASS / REJECT'))
  ok('A14 页面不再提供「申请接口权限」假按钮',
    SRC.page.indexOf('applyPerm') < 0 && SRC.page.indexOf('接口权限') < 0)
  ok('A15 页面渲染 7 个 Tab（频道/消息/成员/私信/订阅推送/帖子/能力）',
    (SRC.page.match(/key: '(\w+)', name: '/g) || []).length === 7)
  // 2026-11-16 帖子 Tab 根因：页面读本地 forum_threads 种子，真频道有帖也显示「暂无帖子」
  ok('A16 官方帖子列表/详情一对一路径（GET /threads、GET /threads/{tid}，无 /v2）',
    /'\/channels\/' \+ idOf\(channelId, 'channelId'\) \+ '\/threads'/.test(api) &&
    /'\/threads\/' \+ idOf\(threadId, 'threadId', 160\)/.test(api))
  ok('A17 帖子解析认官方顶层 threads / thread_info（不读 j.data、不把字段当平铺）',
    /Array\.isArray\(j\.threads\)/.test(SRC.ops) && /t\.thread_info/.test(SRC.ops) &&
    !/j\.data\s*\|\|\s*\[\]/.test(SRC.qq.slice(SRC.qq.indexOf('async function getForumThreads'), SRC.qq.indexOf('async function getForumThreads') + 1400)))
  ok('A18 页面帖子读/看/发都走 channel/op 的 thread_*（不再碰本地 forum_threads）',
    /op: 'thread_list', channelId: cid/.test(SRC.page) &&
    /op: 'thread_get'/.test(SRC.page) && /op: 'thread_create'/.test(SRC.page) &&
    !/channel\/post_op/.test(SRC.page) && !/deleteThread/.test(SRC.page))
}

/* ═════════ B. channelApi 真跑 ═════════ */
async function runB() {
  section('B. channelApi 真跑（桩 qqClient，零联网）')
  const qq = makeQQ({})
  const api = loadModule(P.api, SRC.api, { [P.qq]: qq }, 'api')

  await api.getChannelDetail('C1')
  ok('B1 GET /channels/{id} 真实路径', qq.calls[0].path === '/channels/C1' && qq.calls[0].method === 'GET', qq.calls[0].path)

  qq.calls.length = 0
  await api.patchChannel('C1', { name: '改名', position: 5, junk: 'DROP_ME' })
  const pBody = JSON.parse(qq.calls[0].body)
  ok('B2 PATCH body 只带官方白名单字段（未知字段被丢弃）',
    qq.calls[0].method === 'PATCH' && pBody.name === '改名' && pBody.position === 5 && pBody.junk === undefined, pBody)

  // 204 空体（撤回 / 禁言 / 表态的官方正常返回）
  const qq204 = makeQQ({ onFetch: async () => ({ ok: true, status: 204, text: async () => '' }) })
  const api204 = loadModule(P.api, SRC.api, { [P.qq]: qq204 }, 'api204')
  let threw204 = null
  try { await api204.recallMessage('C1', 'M1', true) } catch (e) { threw204 = e }
  ok('B3 204 空体视为成功（撤回 / 禁言 / 表态不能当失败）',
    !threw204 && qq204.calls[0].path === '/channels/C1/messages/M1?hidetip=true', threw204 && threw204.message)

  // 官方错误码透出
  const qqErr = makeQQ({ onFetch: async () => ({ ok: false, status: 403, text: async () => JSON.stringify({ code: 11253, message: 'no permission' }) }) })
  const apiErr = loadModule(P.api, SRC.api, { [P.qq]: qqErr }, 'apiErr')
  let e11253 = null
  try { await apiErr.listMembers('G1', 0, 100) } catch (e) { e11253 = e }
  ok('B4 上游失败把官方 code 原样带出并翻成人话',
    !!e11253 && /11253/.test(e11253.message) && /平台未向本应用开放/.test(e11253.message), e11253 && e11253.message)

  qq.calls.length = 0
  await api.muteGuild('G1', 600)
  ok('B5 全员禁言 body = {mute_seconds:"600"}（字符串）',
    qq.calls[0].method === 'PATCH' && qq.calls[0].path === '/guilds/G1/mute' && JSON.parse(qq.calls[0].body).mute_seconds === '600',
    qq.calls[0].body)
  qq.calls.length = 0
  await api.muteMember('G1', 'U1', 0)
  ok('B6 解除禁言下发 "0"（官方口径）',
    qq.calls[0].path === '/guilds/G1/members/U1/mute' && JSON.parse(qq.calls[0].body).mute_seconds === '0')

  qq.calls.length = 0
  await api.muteMembers('G1', ['U1', 'U2'], 120)
  const mBody = JSON.parse(qq.calls[0].body)
  ok('B7 批量禁言 body 带 user_ids 数组 + mute_seconds',
    mBody.user_ids.length === 2 && mBody.mute_seconds === '120' && qq.calls[0].path === '/guilds/G1/mute', mBody)

  qq.calls.length = 0
  await api.removeMember('G1', 'U1', { addBlacklist: true, deleteHistoryMsgDays: 7 })
  const rBody = JSON.parse(qq.calls[0].body)
  ok('B8 踢人 body = add_blacklist + delete_history_msg_days',
    qq.calls[0].method === 'DELETE' && rBody.add_blacklist === true && rBody.delete_history_msg_days === 7, rBody)

  qq.calls.length = 0
  let eDays = null
  try { await api.removeMember('G1', 'U1', { deleteHistoryMsgDays: 5 }) } catch (e) { eDays = e }
  ok('B9 非法撤回天数（5 天）直接拒绝且零请求',
    !!eDays && qq.calls.length === 0, eDays && eDays.message)

  let eTrav = null
  try { await api.getChannelDetail('../users/@me') } catch (e) { eTrav = e }
  ok('B10 路径穿越 id 被白名单拒绝', !!eTrav && /不是合法的平台 id/.test(eTrav.message), eTrav && eTrav.message)

  const qqMock = makeQQ({ mock: true })
  const apiMock = loadModule(P.api, SRC.api, { [P.qq]: qqMock }, 'apiMock')
  let eMock = null
  try { await apiMock.createChannel('G1', { name: '公告区' }) } catch (e) { eMock = e }
  ok('B11 MOCK（无真实凭据）时写操作直接拒绝，绝不假装成功',
    !!eMock && /没有真实 AppSecret/.test(eMock.message) && qqMock.calls.length === 0, eMock && eMock.message)

  qq.calls.length = 0
  await api.reactionUsers('C1', 'M1', 1, '4', 'ck', 999)
  ok('B12 表态用户列表 cookie / limit 按官方口径（limit 夹到 50）',
    qq.calls[0].path === '/channels/C1/messages/M1/reactions/1/4?cookie=ck&limit=50', qq.calls[0].path)

  let eEmpty = null
  try { await api.sendMessage('C1', {}) } catch (e) { eEmpty = e }
  ok('B13 发送消息 5 个字段全空 → 直接拒绝', !!eEmpty && /至少要有一个字段/.test(eEmpty.message))

  qq.calls.length = 0
  await api.sendMessage('C1', { content: 'hi', msgId: 'EVT_9' })
  const sBody = JSON.parse(qq.calls[0].body)
  ok('B14 发送走唯一实现，msgId 透传给 qqClient（由它映射为官方 msg_id，被动回复）',
    qq.calls[0].viaSend === true && sBody.msgId === 'EVT_9' && sBody.content === 'hi', sBody)
  ok('B14b qqClient 侧把 opts.msgId / eventId / messageReference 映射成官方字段',
    /if \(opts\.msgId\) body\.msg_id = String\(opts\.msgId\)/.test(SRC.qq) &&
    /if \(opts\.eventId\) body\.event_id = String\(opts\.eventId\)/.test(SRC.qq) &&
    /if \(opts\.messageReference\) body\.message_reference = opts\.messageReference/.test(SRC.qq))

  const qqOnline = makeQQ({ onFetch: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ online_nums: 7 }) }) })
  const apiOnline = loadModule(P.api, SRC.api, { [P.qq]: qqOnline }, 'apiOnline')
  const online = await apiOnline.onlineNums('C1')
  ok('B15 在线人数解析 online_nums', online.online_nums === 7 && qqOnline.calls[0].path === '/channels/C1/online_nums')

  qq.calls.length = 0
  await api.deleteChannel('C1')
  ok('B16 删除子频道 = DELETE /channels/{id}，无 body',
    qq.calls[0].method === 'DELETE' && qq.calls[0].path === '/channels/C1' && qq.calls[0].body === null)

  const qqDms = makeQQ({ onFetch: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ guild_id: 'DMS_G', channel_id: 'DMS_C', create_time: '1642545606' }) }) })
  const apiDms = loadModule(P.api, SRC.api, { [P.qq]: qqDms }, 'apiDms')
  const dms = await apiDms.createDms('U1', 'G1')
  const dBody = JSON.parse(qqDms.calls[0].body)
  ok('B17 创建私信会话 POST /users/@me/dms（recipient_id + source_guild_id）',
    qqDms.calls[0].path === '/users/@me/dms' && dBody.recipient_id === 'U1' && dBody.source_guild_id === 'G1' &&
    dms.guild_id === 'DMS_G', dBody)

  // B18/B19：官方论坛读帖两端点（顶层 threads / thread，字段在 thread_info 内）
  const THREAD_FIX = {
    threads: [{
      guild_id: 'G1', channel_id: 'C1', author_id: 'U1',
      thread_info: {
        thread_id: 'B_59101362700301001441152186803328090X60-1645416537',
        title: '官方帖子标题', date_time: '2026-11-16T12:08:57+08:00',
        content: JSON.stringify({ paragraphs: [{ elems: [{ text: { text: '第一段' }, type: 1 }] }, { elems: [{ text: { text: '第二段' }, type: 1 }] }] })
      }
    }],
    is_finish: 1
  }
  const qqThread = makeQQ({ onFetch: async () => ({ ok: true, status: 200, text: async () => JSON.stringify(THREAD_FIX) }) })
  const apiThread = loadModule(P.api, SRC.api, { [P.qq]: qqThread }, 'apiThread')
  const tList = await apiThread.listForumThreads('C1')
  ok('B18 帖子列表 = GET /channels/{cid}/threads，解析官方 threads',
    qqThread.calls[0].method === 'GET' && qqThread.calls[0].path === '/channels/C1/threads' &&
    tList.threads.length === 1 && tList.threads[0].thread_info.thread_id === THREAD_FIX.threads[0].thread_info.thread_id,
    qqThread.calls[0])
  qqThread.calls.length = 0
  await apiThread.getForumThread('C1', 'B_59101362700301001441152186803328090X60-1645416537')
  ok('B19 帖子详情 = GET /channels/{cid}/threads/{tid}（Forum thread_id 含 _ - 原样透传）',
    qqThread.calls[0].path === '/channels/C1/threads/B_59101362700301001441152186803328090X60-1645416537',
    qqThread.calls[0].path)
  let eThreadTrav = null
  try { await apiThread.getForumThread('C1', '../users/@me') } catch (e) { eThreadTrav = e }
  ok('B20 帖子 id 同样走白名单，路径穿越被拒', !!eThreadTrav && /不是合法的平台 id/.test(eThreadTrav.message))
}

/* ═════════ C. channel/op 真跑 ═════════ */
function makeCapStub(o, calls) {
  const push = (name) => (...args) => { calls.push({ fn: name, args }) }
  const stub = {
    getChannelDetail: async (id) => { calls.push({ fn: 'getChannelDetail', args: [id] }); return o.detail || { id, name: '活动日程', type: 0 } },
    createChannel: async (g, b) => { calls.push({ fn: 'createChannel', args: [g, b] }); return o.created || { id: 'NEW_C', name: b.name, guild_id: g, type: 0 } },
    patchChannel: async (id, b) => { calls.push({ fn: 'patchChannel', args: [id, b] }); return { id, name: b.name || '活动日程' } },
    deleteChannel: async (id) => { calls.push({ fn: 'deleteChannel', args: [id] }); return {} },
    onlineNums: async (id) => {
      calls.push({ fn: 'onlineNums', args: [id] })
      // 505007：官方只对语音 / 直播子频道返回在线人数，文字子频道会报这个码
      if (o.onlineThrow) throw new Error(o.onlineThrow)
      return { online_nums: 3 }
    },
    sendMessage: async (cid, opts) => {
      calls.push({ fn: 'sendMessage', args: [cid, opts] })
      if (o.sendThrow) throw new Error(o.sendThrow)
      return o.sendData || { message_id: 'MSG_1', audit: false, delivered: true }
    },
    recallMessage: push('recallMessage'),
    reaction: push('reaction'),
    reactionUsers: async () => ({ users: [{ id: 'U1', username: '甲' }], cookie: '', is_end: true }),
    listMembers: async () => [{ user: { id: 'U1', username: '甲' }, nick: '', roles: ['1'], joined_at: '2026-01-01T00:00:00+08:00' }],
    getMember: async () => ({ user: { id: 'U1', username: '甲' }, roles: ['1'] }),
    removeMember: push('removeMember'),
    listRoles: async () => [{ id: '1', name: '全体成员', number: 9 }],
    listRoleMembers: async () => ({ data: [{ user: { id: 'U1', username: '甲' } }], next: '0' }),
    muteGuild: push('muteGuild'),
    muteMember: push('muteMember'),
    muteMembers: async () => ({ user_ids: ['U1'] }),
    getMessageSetting: async () => ({ disable_create_dm: false, disable_push_msg: true, channel_ids: ['1'], channel_push_max_num: 2 }),
    createDms: async () => ({ guild_id: 'DMS_G', channel_id: 'DMS_C', create_time: '1' }),
    sendDmsMessage: async () => ({ message_id: 'DMS_M1' }),
    recallDmsMessage: push('recallDmsMessage'),
    listForumThreads: async (cid) => {
      calls.push({ fn: 'listForumThreads', args: [cid] })
      if (o.threadListThrow) throw new Error(o.threadListThrow)
      return o.threadList || { threads: [], is_finish: 1 }
    },
    getForumThread: async (cid, tid) => {
      calls.push({ fn: 'getForumThread', args: [cid, tid] })
      return o.threadDetail || { thread: { thread_info: { thread_id: 'T1', title: '默认帖', content: '正文' } } }
    }
  }
  return stub
}

function makeCollStub(log) {
  return (name) => ({
    updateOne: async (q, u, opt) => { log.push({ coll: name, op: 'updateOne', q, u, opt }); return { upsertedCount: 1 } },
    deleteOne: async (q) => { log.push({ coll: name, op: 'deleteOne', q }); return { deletedCount: 1 } },
    find: () => ({ toArray: async () => [] })
  })
}

async function runC() {
  section('C. channel/op 真跑（桩 channelApi，零联网）')
  const qq = makeQQ({})
  let capCalls = []
  let collLog = []
  const caps = makeCapStub({}, capCalls)
  installStub(P.qq, qq)
  const opsMod = loadModule(P.ops, SRC.ops, { [P.qq]: qq, [P.api]: caps }, 'ops')
  const handlers = {}
  opsMod.regAll((name, fn) => { handlers[name] = fn })
  const run = (payload, user) => handlers['channel/op']({
    user: user === undefined ? { uid: 'U_OWNER', botAppId: 'BOT_A' } : user,
    payload, coll: makeCollStub(collLog)
  })

  const r401 = await run({ op: 'caps' }, null)
  ok('C1 无登录态 → 401（登录态专属）', r401.ok === false && r401.code === 401, r401)

  const rCaps = await run({ op: 'caps' })
  ok('C2 caps 返回能力矩阵 / 事件 / 限制 / 当前 intents',
    rCaps.ok === true && rCaps.data.caps.length >= 5 &&
    rCaps.data.events.length >= 6 && rCaps.data.limits.length >= 4 &&
    /PUBLIC_GUILD_MESSAGES/.test(rCaps.data.intents))

  capCalls.length = 0
  const rDelNo = await run({ op: 'channel_delete', channelId: 'C1' })
  ok('C3 删除子频道未勾选确认 → 400 且零上游调用',
    rDelNo.ok === false && rDelNo.code === 400 && capCalls.length === 0, rDelNo)

  collLog = []
  capCalls.length = 0
  const rDel = await run({ op: 'channel_delete', channelId: 'C1', confirm: true })
  ok('C4 确认后真删 + 同步清 known_channels（带双键 scope）',
    rDel.ok === true && capCalls.some(c => c.fn === 'deleteChannel') &&
    collLog.some(l => l.op === 'deleteOne' && l.q.id === 'C1' && l.q.ownerUserId === 'U_OWNER' && l.q.botAppId === 'BOT_A'), rDel)

  capCalls.length = 0
  const rRmNo = await run({ op: 'member_remove', guildId: 'G1', userId: 'U1' })
  ok('C5 踢人未勾选确认 → 400 且零上游调用',
    rRmNo.ok === false && rRmNo.code === 400 && capCalls.length === 0)

  capCalls.length = 0
  const rSend = await run({ op: 'msg_send', channelId: 'C1', mode: 'text', content: '你好' })
  ok('C6 文本发送 → ok + message_id + 被动/主动标记',
    rSend.ok === true && rSend.data.messageId === 'MSG_1' && rSend.data.delivered === true &&
    rSend.data.passive === false && /已下发到子频道/.test(rSend.message), rSend)

  const capsAudit = makeCapStub({ sendData: { message_id: 'AUD1', audit: true, delivered: false, auditId: 'AUD1' } }, [])
  const opsAudit = loadModule(P.ops, SRC.ops, { [P.qq]: qq, [P.api]: capsAudit }, 'opsAudit')
  const hAudit = {}
  opsAudit.regAll((n, f) => { hAudit[n] = f })
  const rAudit = await hAudit['channel/op']({ user: { uid: 'U', botAppId: 'B' }, payload: { op: 'msg_send', channelId: 'C1', mode: 'text', content: 'x' }, coll: makeCollStub([]) })
  ok('C7 审核态（304023）回执必须写「未送达」+ audit + delivered:false',
    rAudit.ok === true && rAudit.data.audit === true && rAudit.data.delivered === false &&
    /未送达子频道/.test(rAudit.message) && /304023/.test(rAudit.message), rAudit)

  const rEmb = await run({ op: 'msg_send', channelId: 'C1', mode: 'embed', embed: {} })
  ok('C8 Embed 无标题无描述 → 400', rEmb.ok === false && rEmb.code === 400)
  const rArk = await run({ op: 'msg_send', channelId: 'C1', mode: 'ark', ark: {} })
  ok('C9 Ark 无 template_id → 400', rArk.ok === false && rArk.code === 400)
  const rImg = await run({ op: 'msg_send', channelId: 'C1', mode: 'image' })
  ok('C10 图片模式无 URL → 400', rImg.ok === false && rImg.code === 400)

  capCalls.length = 0
  const rUnmute = await run({ op: 'mute_guild', guildId: 'G1', seconds: 0 })
  ok('C11 全员禁言秒数 0 → 文案写「已解除全员禁言」',
    rUnmute.ok === true && /解除/.test(rUnmute.message) && capCalls[0].args[1] === 0, rUnmute.message)

  // 批量禁言的空名单校验在 channelApi（官方 body 组装处），因此这里用「真实 channelApi + 桩 qqClient」跑，
  // 用桩 channelApi 测只会测到桩自己（假绿）。
  const qqReal = makeQQ({})
  const apiReal = loadModule(P.api, SRC.api, { [P.qq]: qqReal }, 'apiReal')
  const opsReal = loadModule(P.ops, SRC.ops, { [P.qq]: qqReal, [P.api]: apiReal }, 'opsReal')
  const hReal = {}
  opsReal.regAll((n, f) => { hReal[n] = f })
  const rBatch = await hReal['channel/op']({ user: { uid: 'U', botAppId: 'B' }, payload: { op: 'mute_members', guildId: 'G1', userIds: [], seconds: 60 }, coll: makeCollStub([]) })
  ok('C12 批量禁言空名单 → 400 且零上游请求',
    rBatch.ok === false && rBatch.code === 400 && qqReal.calls.length === 0, rBatch)

  const capsDenied = makeCapStub({}, [])
  capsDenied.listMembers = async () => { throw new Error('QQ API GET /guilds/G1/members → HTTP 403：平台未向本应用开放该接口（11253）：属于应用级权限，普通机器人无法自助开通（code 11253）') }
  const opsDenied = loadModule(P.ops, SRC.ops, { [P.qq]: qq, [P.api]: capsDenied }, 'opsDenied')
  const hDenied = {}
  opsDenied.regAll((n, f) => { hDenied[n] = f })
  const rDenied = await hDenied['channel/op']({ user: { uid: 'U', botAppId: 'B' }, payload: { op: 'member_list', guildId: 'G1' }, coll: makeCollStub([]) })
  ok('C13 平台未开放（11253）→ code 403 且原文带官方码（不吞成「失败」）',
    rDenied.ok === false && rDenied.code === 403 && /11253/.test(rDenied.message), rDenied)

  const qqRecent = makeQQ({})
  qqRecent.getChannelMessages = async () => ({ ok: false, configured: true, error: 'QQ API GET /channels/C1/messages → HTTP 403：平台未向本应用开放该接口（11253）' })
  const opsRecent = loadModule(P.ops, SRC.ops, { [P.qq]: qqRecent, [P.api]: makeCapStub({}, []) }, 'opsRecent')
  const hRecent = {}
  opsRecent.regAll((n, f) => { hRecent[n] = f })
  const rRecent = await hRecent['channel/op']({ user: { uid: 'U', botAppId: 'B' }, payload: { op: 'msg_recent', channelId: 'C1' }, coll: makeCollStub([]) })
  ok('C14 读取最近消息上游失败 → 502（不是「0 条消息」假成功）',
    rRecent.ok === false && rRecent.code === 502 && /11253/.test(rRecent.message), rRecent)

  const rUnknown = await run({ op: 'nope' })
  ok('C15 未知 op → 400', rUnknown.ok === false && rUnknown.code === 400)

  // 2026-11-16 真机撞到：文字子频道点「在线人数」→ 官方 505007
  // 「requested channel is not audio or live channel」。这是「请求对象不适用」，
  // 不是上游故障 —— 必须按 400 返回并翻成人话，不能甩英文原码 + 502。
  const opsOn = loadModule(P.ops, SRC.ops, {
    [P.qq]: makeQQ({}),
    [P.api]: makeCapStub({ onlineThrow: 'QQ API GET /channels/C1/online_nums → HTTP 403 code=505007 msg=requested channel is not audio or live channel' }, [])
  }, 'opsOn')
  const hOn = {}
  opsOn.regAll((n, f) => { hOn[n] = f })
  const rOn = await hOn['channel/op']({ user: { uid: 'U', botAppId: 'B' }, payload: { op: 'online_nums', channelId: 'C1' }, coll: makeCollStub([]) })
  ok('C15b 505007（文字子频道没有在线人数）→ 400 且翻成中文说明',
    rOn.ok === false && rOn.code === 400 && /语音/.test(rOn.message) && /505007/.test(rOn.message), rOn)

  collLog = []
  capCalls.length = 0
  const rCreate = await run({ op: 'channel_create', guildId: 'G1', body: { name: '公告区', type: 0 } })
  ok('C16 创建成功后按双键写回 known_channels（跨机器人不串数据）',
    rCreate.ok === true && collLog.some(l => l.coll === 'known_channels' && l.u.$set.id === 'NEW_C' &&
      l.u.$set.ownerUserId === 'U_OWNER' && l.u.$set.botAppId === 'BOT_A' && l.opt.upsert === true), rCreate)

  // ── 论坛帖子真跑（2026-11-16：页面「暂无帖子」根因在解析层）──
  const RICH = JSON.stringify({
    paragraphs: [
      { elems: [{ text: { text: '第一段' }, type: 1 }], props: {} },
      { elems: [{ text: { text: '第二段' }, type: 1 }], props: {} }
    ]
  })
  const forumList = {
    threads: [{ guild_id: 'G1', channel_id: 'C1', author_id: 'U1', thread_info: {
      thread_id: 'T1', title: '官方真帖', content: RICH, date_time: '2026-11-16T12:08:57+08:00'
    } }],
    is_finish: 1
  }
  const forumDetail = { thread: { guild_id: 'G1', channel_id: 'C1', author_id: 'U7', thread_info: {
    thread_id: 'T7', title: '详情标题', content: RICH, date_time: '2026-11-16T13:00:00+08:00'
  } } }
  const fCalls = []
  const opsForum = loadModule(P.ops, SRC.ops, {
    [P.qq]: qq, [P.api]: makeCapStub({ threadList: forumList, threadDetail: forumDetail }, fCalls)
  }, 'opsForum')
  const hForum = {}
  opsForum.regAll((n, f) => { hForum[n] = f })
  const fRun = (payload) => hForum['channel/op']({ user: { uid: 'U', botAppId: 'B' }, payload, coll: makeCollStub([]) })

  const rList = await fRun({ op: 'thread_list', channelId: 'C1' })
  ok('C17 帖子列表真解析官方 threads/thread_info，RichText 扁平为纯文本摘要',
    rList.ok === true && rList.data.count === 1 && rList.data.list[0].threadId === 'T1' &&
    rList.data.list[0].authorId === 'U1' && rList.data.list[0].snippet === '第一段 第二段' &&
    rList.data.list[0].snippet.indexOf('paragraphs') < 0, rList)

  const rGet = await fRun({ op: 'thread_get', channelId: 'C1', threadId: 'T7' })
  ok('C18 帖子详情真解析 thread_info，正文保留段落换行',
    rGet.ok === true && rGet.data.thread.threadId === 'T7' &&
    rGet.data.thread.contentText === '第一段\n第二段' && fCalls.some(c => c.fn === 'getForumThread' && c.args[1] === 'T7'), rGet)

  const rNotForum = await fRun({ op: 'thread_create', channelId: 'C1', title: '标题', content: '正文' })
  ok('C19 非论坛子频道（默认 type=0）发帖 → 400，不发到 /messages 冒充帖子',
    rNotForum.ok === false && rNotForum.code === 400 && /论坛子频道/.test(rNotForum.message) &&
    !fCalls.some(c => c.fn === 'sendMessage'), rNotForum)

  const okCalls = []
  const opsForumOk = loadModule(P.ops, SRC.ops, {
    [P.qq]: qq,
    [P.api]: makeCapStub({ detail: { id: 'C1', type: 10007 }, sendData: { message_id: 'TASK_1', mode: 'thread', delivered: true, audit: false } }, okCalls)
  }, 'opsForumOk')
  const hForumOk = {}
  opsForumOk.regAll((n, f) => { hForumOk[n] = f })
  const rCreated = await hForumOk['channel/op']({ user: { uid: 'U', botAppId: 'B' }, payload: { op: 'thread_create', channelId: 'C1', title: '标题', content: '正文' }, coll: makeCollStub([]) })
  ok('C20 论坛发帖成功才回真实 task_id',
    rCreated.ok === true && rCreated.data.threadTaskId === 'TASK_1' &&
    okCalls.some(c => c.fn === 'sendMessage' && c.args[1].title === '标题'), rCreated)

  const opsDeniedThread = loadModule(P.ops, SRC.ops, {
    [P.qq]: qq,
    [P.api]: makeCapStub({ threadListThrow: 'QQ API GET /channels/C1/threads → HTTP 403：平台未向本应用开放该接口（11253）' }, [])
  }, 'opsDeniedThread')
  const hDeniedThread = {}
  opsDeniedThread.regAll((n, f) => { hDeniedThread[n] = f })
  const rDeniedThread = await hDeniedThread['channel/op']({ user: { uid: 'U', botAppId: 'B' }, payload: { op: 'thread_list', channelId: 'C1' }, coll: makeCollStub([]) })
  ok('C21 读帖被平台拒绝（11253）→ 403 + 官方码，不伪装成「0 条帖子」',
    rDeniedThread.ok === false && rDeniedThread.code === 403 && /11253/.test(rDeniedThread.message), rDeniedThread)
}

/* ═════════ E. 前端 TSX 真编译 + 各 Tab 真渲染 ═════════ */
function runE() {
  section('E. 前端 TSX 真编译 + 7 个 Tab 真渲染')
  const vm = require('vm')
  const ts = require(path.join(ROOT, 'desktop/node_modules/typescript'))
  const compileTS = src => ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React }
  }).outputText
  const h = (type, props, ...children) => ({ type: type == null ? 'fragment' : type, props: props || {}, children })
  const calls = []
  const stubs = {
    react: { createElement: h, Fragment: 'fragment', default: { createElement: h, Fragment: 'fragment' } },
    '@/wx/page-runtime': { Page: spec => spec },
    '@/wx': { wx: { showToast: () => {} } },
    // 频道页 2026-11-20 起「频道」tab 照搬群管理左侧子分区导航，新增 Ico + channel.css
'@/components/Icon': { Ico: () => null, Icon: () => null },
    '@/components/BriefNote': { __esModule: true, default: 'BriefNote' },
    // 频道页 2026-12-09 接入「网络素材」面板（原富媒体页下线）；本守卫只测 channel/op 的 7 个 Tab，
    // 面板给空桩，行为由 verify-media-in-conversation 覆盖。
    '@/components/MediaPicker': { default: () => null },
    './channel.css': {},
    '@/lib/api': {
      call: async (a, d) => { calls.push({ action: a, data: d }); return { ok: true, data: {} } },
      callWithLoading: async (a, d) => { calls.push({ action: a, data: d }); return { ok: true, data: { list: [] } } },
      callAuto: async (a, d) => { calls.push({ action: a, data: d }); return { ok: true, data: {} } }
    }
  }
  const m = { exports: {} }
  const sb = {
    exports: m.exports, module: m,
    require: n => { if (Object.prototype.hasOwnProperty.call(stubs, n)) return stubs[n]; throw new Error('未打桩模块: ' + n) },
    console, window: {}, setTimeout, Promise, Date, JSON, String, Number, Array, Object, Math, RegExp,
    Error, Boolean, Map, Set, parseInt, parseFloat, isFinite, encodeURIComponent
  }
  vm.runInNewContext(compileTS(SRC.page), sb, { filename: 'Channel.page.tsx' })
  const spec = m.exports.ChannelPage
  ok('E1 TSX 真编译出 ChannelPage spec（render + data 齐全）', !!spec && typeof spec.render === 'function' && !!spec.data)

  const renderBody = SRC.page.slice(SRC.page.indexOf('render(ctx'))
  const used = Array.from(new Set((renderBody.match(/\bd\.([A-Za-z_$][\w$]*)/g) || []).map(x => x.slice(2))))
  const missing = used.filter(k => !Object.prototype.hasOwnProperty.call(spec.data, k))
  ok('E2 渲染期 d.* 全在初始 data 声明（提取 ' + used.length + ' 个，防白屏）',
    used.length > 60 && missing.length === 0, missing)

  const treeNodes = (node, out) => {
    out = out || []
    if (node == null || typeof node === 'boolean') return out
    if (Array.isArray(node)) { node.forEach(n => treeNodes(n, out)); return out }
    if (typeof node === 'object' && node.type) { out.push(node); treeNodes(node.children, out) }
    return out
  }
  const allText = (node) => {
    if (node == null || typeof node === 'boolean') return ''
    if (Array.isArray(node)) return node.map(allText).join('')
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (typeof node === 'object' && node.children) return node.children.map(allText).join('')
    return ''
  }
  const renderWith = (patch) => {
    const inst = Object.assign({}, spec, { data: Object.assign({}, spec.data, patch), setData() {} })
    return spec.render(inst)
  }
  const capsMod = require(P.caps)

  // 2026-11-20 频道 tab 已拆 4 个子分区（左侧导航 + 右侧单页）：
  // overview/subchannels/settings/official 按 activeSection 条件渲染，需分别渲染后合并文本。
  const tChan = ['overview', 'subchannels', 'settings', 'official']
    .map(sec => allText(renderWith({ activeTab: 'channel', activeSection: sec }))).join(' ')
  ok('E3 频道 Tab：4 子分区导航 + 子频道详情/新建/修改/删除/频道设置五块（按分区渲染），并标出官方路径与「仅私域」',
    ['频道总览', '子频道管理', '频道设置', '官方资料'].every(x => tChan.indexOf(x) >= 0) &&
    ['子频道详情', '新建子频道', '修改当前子频道', '删除当前子频道', '频道设置'].every(x => tChan.indexOf(x) >= 0) &&
    tChan.indexOf('/channels/{channel_id}') >= 0 && tChan.indexOf('/guilds/{guild_id}/channels') >= 0 &&
    tChan.indexOf('仅私域') >= 0 && tChan.indexOf('删除后无法恢复') >= 0, tChan.slice(0, 160))

  const tMsg = allText(renderWith({ activeTab: 'message', msgMode: 'embed' }))
  ok('E4 消息 Tab：5 种格式 + 被动回复 + Embed 字段 + 主动消息限制说明',
    ['文本', 'Embed 卡片', 'Ark 模板', 'Markdown', '图片'].every(x => tMsg.indexOf(x) >= 0) &&
    tMsg.indexOf('msg_id') >= 0 && tMsg.indexOf('被动回复') >= 0 &&
    tMsg.indexOf('20 条') >= 0 && tMsg.indexOf('304023') >= 0)

  const tAudit = allText(renderWith({
    activeTab: 'message',
    msgResult: { ok: true, audit: true, message: '未送达子频道：频道主动消息已进人工审核（官方 304023）', messageId: 'AUD1' }
  }))
  ok('E5 审核态渲染成警示（未送达 + 审核单号），不渲染成绿色成功',
    tAudit.indexOf('未送达子频道') >= 0 && tAudit.indexOf('审核单号 AUD1') >= 0)

  const tMember = allText(renderWith({ activeTab: 'member' }))
  ok('E6 成员 Tab：踢出二次确认 / 撤回天数（3·7·15·30·-1）/ 身份组 / 批量禁言',
    tMember.indexOf('确认踢出该成员') >= 0 && tMember.indexOf('-1 · 全部消息') >= 0 &&
    tMember.indexOf('批量禁言') >= 0 && tMember.indexOf('身份组') >= 0 &&
    tMember.indexOf('公域机器人暂不支持申请') >= 0)

  const tDms = allText(renderWith({ activeTab: 'dms' }))
  ok('E7 私信 Tab：创建会话 / 每人每天 2 条 / 撤回',
    tDms.indexOf('创建私信会话') >= 0 && tDms.indexOf('每人每天 2 条') >= 0 && tDms.indexOf('撤回私信') >= 0)

  const tForum = allText(renderWith({ activeTab: 'forum' }))
  ok('E7b 帖子 Tab 明示官方实时读取，且不再提供官方不存在的「删除帖子」按钮',
    tForum.indexOf('实时读取 QQ 官方频道') >= 0 && tForum.indexOf('发新帖') >= 0 &&
    tForum.indexOf('刷新') >= 0 && tForum.indexOf('删除') < 0, tForum.slice(0, 160))

  const tCaps = allText(renderWith({
    activeTab: 'caps',
    caps: { caps: capsMod.CAPS, events: capsMod.EVENTS, limits: capsMod.LIMITS, intents: 'GUILDS | PUBLIC_GUILD_MESSAGES', note: '平台未向本应用开放的能力没有自助申请通道' }
  }))
  ok('E8 能力 Tab：三态徽章 + 27 条接口 + 硬限制 + 事件表 + 当前 intents',
    tCaps.indexOf('公域可用') >= 0 && tCaps.indexOf('仅私域') >= 0 && tCaps.indexOf('进审核') >= 0 &&
    tCaps.indexOf('/channels/{channel_id}/messages') >= 0 &&
    tCaps.indexOf('每个子频道每天 20 条') >= 0 &&
    tCaps.indexOf('AT_MESSAGE_CREATE') >= 0 && tCaps.indexOf('PUBLIC_GUILD_MESSAGES') >= 0)

  // 渲染期不产生任何网络调用（Tab 切换只读本地 data，除显式按钮外零请求）
  ok('E9 纯渲染零请求（不因切 Tab 自动打接口）', calls.length === 0, calls.map(c => c.action))
}

/* ═════════ D. 变异翻红 ═════════ */
async function runD() {
  section('D. 变异（改坏一处，判据必须翻红）')

  // D1 channelApi 频道路径加 /v2 → A1 静态判据翻红
  {
    const m = SRC.api.replace("'/channels/' + idOf(channelId, 'channelId')", "'/v2/channels/' + idOf(channelId, 'channelId')")
    ok('D1 频道路径加 /v2 → 静态判据翻红', SRC.api.indexOf("'/v2/") < 0 && m.indexOf("'/v2/channels/") >= 0); muts++
  }

  // D2 mute_seconds 改为数字下发 → 真跑 body 类型不符
  {
    const mSrc = SRC.api.replace('return { mute_seconds: String(Math.floor(n)) }', 'return { mute_seconds: Math.floor(n) }')
    const qq = makeQQ({})
    const m = loadModule(P.api, mSrc, { [P.qq]: qq }, 'apiM2')
    await m.muteGuild('G1', 600)
    const body = JSON.parse(qq.calls[0].body)
    ok('D2 mute_seconds 变数字 → 官方 string 口径判据翻红',
      typeof body.mute_seconds === 'number' && !/String\(Math\.floor\(n\)\)/.test(mSrc)); muts++
  }

  // D3 去掉 id 白名单 → 路径穿越被接受
  {
    const mSrc = SRC.api.replace(
      "  if (s.length > (max || 128) || !ID_RE.test(s)) throw new Error((name || 'id') + ' 不是合法的平台 id：' + s.slice(0, 32))",
      '  if (s.length > (max || 128)) throw new Error((name || \'id\') + \' 太长\')')
    const qq = makeQQ({})
    const m = loadModule(P.api, mSrc, { [P.qq]: qq }, 'apiM3')
    let e = null
    try { await m.getChannelDetail('../users/@me') } catch (err) { e = err }
    ok('D3 去掉 id 白名单 → 路径穿越被接受（翻红）',
      !e && qq.calls[0].path === '/channels/../users/@me', e && e.message); muts++
  }

  // D4 去掉删除确认 → C3 判据失效
  {
    const mSrc = SRC.ops.replace(
      "          if (p.confirm !== true) return fail('删除子频道不可恢复，请勾选确认后再执行', 400)",
      '          // 变异：去掉二次确认')
    const qq = makeQQ({})
    const calls = []
    const caps = makeCapStub({}, calls)
    const m = loadModule(P.ops, mSrc, { [P.qq]: qq, [P.api]: caps }, 'opsM4')
    const h = {}
    m.regAll((n, f) => { h[n] = f })
    const r = await h['channel/op']({ user: { uid: 'U', botAppId: 'B' }, payload: { op: 'channel_delete', channelId: 'C1' }, coll: makeCollStub([]) })
    ok('D4 去掉删除确认 → 未确认也真删（翻红）',
      r.ok === true && calls.some(c => c.fn === 'deleteChannel')); muts++
  }

  // D5 审核态写成「已发送」→ C7 判据翻红
  {
    const mSrc = SRC.ops.replace(
      "          }, audit ? ('未送达子频道：' + note) : note)",
      "          }, audit ? ('已发送到子频道') : note)")
    const qq = makeQQ({})
    const caps = makeCapStub({ sendData: { message_id: 'A', audit: true, delivered: false } }, [])
    const m = loadModule(P.ops, mSrc, { [P.qq]: qq, [P.api]: caps }, 'opsM5')
    const h = {}
    m.regAll((n, f) => { h[n] = f })
    const r = await h['channel/op']({ user: { uid: 'U', botAppId: 'B' }, payload: { op: 'msg_send', channelId: 'C1', mode: 'text', content: 'x' }, coll: makeCollStub([]) })
    ok('D5 审核态改写成「已发送」→ 文案判据翻红',
      /已发送到子频道/.test(r.message) && !/未送达/.test(r.message)); muts++
  }

  // D6 去掉 MOCK 拒绝 → 无凭据也假装建成
  {
    const mSrc = SRC.api.replace(
      "  if (qq.isMock()) {\n    throw new Error('当前机器人没有真实 AppSecret，频道接口无法调用（不返回演示数据）。请到「我的机器人」补全凭据并校验通过。')\n  }",
      '  // 变异：去掉 MOCK 拒绝')
    const qq = makeQQ({ mock: true })
    const m = loadModule(P.api, mSrc, { [P.qq]: qq }, 'apiM6')
    let e = null
    try { await m.createChannel('G1', { name: '公告区' }) } catch (err) { e = err }
    ok('D6 去掉 MOCK 拒绝 → 无凭据也走真实请求（翻红）',
      !e && qq.calls.length === 1); muts++
  }

  // D7 帖子列表改回读 j.data（旧 bug）→ 真帖被吞成 0 条
  {
    const mSrc = SRC.ops.replace('Array.isArray(j.threads) ? j.threads : []', 'Array.isArray(j.data) ? j.data : []')
    const calls = []
    const m = loadModule(P.ops, mSrc, {
      [P.qq]: makeQQ({}),
      [P.api]: makeCapStub({ threadList: {
        threads: [{ thread_info: { thread_id: 'T1', title: '真帖', content: '' } }], is_finish: 1
      } }, calls)
    }, 'opsM7')
    const h = {}
    m.regAll((n, f) => { h[n] = f })
    const r = await h['channel/op']({ user: { uid: 'U', botAppId: 'B' }, payload: { op: 'thread_list', channelId: 'C1' }, coll: makeCollStub([]) })
    ok('D7 帖子列表改回 j.data → 真帖被吞成 0 条（翻红）',
      r.ok === true && r.data.count === 0 && mSrc !== SRC.ops); muts++
  }

  // D8 帖子字段不读 thread_info（旧 bug）→ threadId 为空，列表被过滤光
  {
    const mSrc = SRC.ops.replace('const info = (t && t.thread_info) || {}', 'const info = t || {}')
    const calls = []
    const m = loadModule(P.ops, mSrc, {
      [P.qq]: makeQQ({}),
      [P.api]: makeCapStub({ threadList: {
        threads: [{ thread_info: { thread_id: 'T1', title: '真帖', content: '' } }], is_finish: 1
      } }, calls)
    }, 'opsM8')
    const h = {}
    m.regAll((n, f) => { h[n] = f })
    const r = await h['channel/op']({ user: { uid: 'U', botAppId: 'B' }, payload: { op: 'thread_list', channelId: 'C1' }, coll: makeCollStub([]) })
    ok('D8 帖子字段改成平铺 → threadId 丢失（翻红）',
      r.ok === true && r.data.count === 0 && mSrc !== SRC.ops); muts++
  }

  // D9 页面帖子调用改回本地 forum_threads 路由 → A18 静态判据翻红
  {
    const mPage = SRC.page.replace(
      "call('channel/op', { op: 'thread_list', channelId: cid })",
      "call('channel/post_op', { op: 'thread_list', channelId: cid })")
    ok('D9 页面改回 channel/post_op 本地库 → 静态判据翻红',
      SRC.page.indexOf('channel/post_op') < 0 && mPage.indexOf('channel/post_op') >= 0); muts++
  }
}

async function main() {
  runA()
  await runB()
  await runC()
  runE()
  await runD()
  console.log('\n' + '─'.repeat(56))
  console.log('结果：' + pass + ' 通过 / ' + fail + ' 失败 / ' + muts + ' 组变异')
  if (fail) { console.log('失败项：'); bad.forEach(x => console.log('  - ' + x)) }
  else console.log('✅ 全部通过')
  process.exitCode = fail ? 1 : 0
}

main()
  .catch(e => { console.error('守卫异常：', e && e.stack); process.exitCode = 2 })
  .finally(() => {
    for (const f of TMP) { try { fs.unlinkSync(f) } catch (e) { /* 清理失败不影响结论 */ } }
  })
