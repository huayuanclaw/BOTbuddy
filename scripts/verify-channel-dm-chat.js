'use strict'
// 守卫：消息页「频道私信」第三分段（2026-12-09）。
//
// 用户诉求（截图原话）：「频道的私信也加在「好友 | 群聊」一行上，获取频道成员，点击后就能进行私信等功能」。
//
// 本守卫锁四件事：
//   A. 前端契约：分段三个（好友/群聊/频道私信）；成员来自官方 member_list；点成员开会话；
//      发送走 channel/op 的 dms_send（先 dms_create 拿 guild_id）；私信下富媒体/流式/输入中必须禁用；
//   B. 后端行为（vm 真跑 channelOps.js）：
//      dm_threads 按成员聚合本地留档、dm_history 优先按私信 guild_id 精筛并回传已知会话 id、
//      dms_send 出站留档到 channel_messages(scene='dm', direction='out')；
//   C. fail-closed：未绑定机器人返回空表不串库；官方无 message_id 必须报错且不落库；缺参数 400；
//   D. 变异翻红：把 scene 改成 'channel'、把 openid 过滤摘掉、把 userId 留空、把前端发送换成 c2c/send
//      → 断言必须变红。
//
// 官方事实（本守卫不依赖网络）：
//   · 成员 GET /guilds/{guild_id}/members（仅私域机器人）
//   · 会话 POST /users/@me/dms → { guild_id, channel_id }
//   · 发送 POST /dms/{guild_id}/messages（文本，可带 msg_id 做被动回复）
//   · 官方**没有**私信历史读接口 ⇒ 历史只能是本地 channel_messages(scene='dm')

const fs = require('fs')
const path = require('path')
const ROOT = path.join(__dirname, '..')

let pass = 0, fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  [OK] ' + name) }
  else { fail++; console.log('  [XX] ' + name + (detail ? ' — ' + detail : '')) }
}

const OPS = path.join(ROOT, 'server/src/actions/channelOps.js')
const CHAT = path.join(ROOT, 'desktop/src/pages/c2c/Chat.page.tsx')
const CSS = path.join(ROOT, 'desktop/src/pages/c2c/chat.css')
const VITE = path.join(ROOT, 'desktop/vite.config.ts')
const QQCLIENT = path.join(ROOT, 'server/src/qqClient.js')
const CHAPI = path.join(ROOT, 'server/src/channelApi.js')
const src = fs.readFileSync(OPS, 'utf8')
const chatSrc = fs.readFileSync(CHAT, 'utf8')
const cssSrc = fs.readFileSync(CSS, 'utf8')
const viteSrc = fs.readFileSync(VITE, 'utf8')
const qqSrc = fs.readFileSync(QQCLIENT, 'utf8')
const chapiSrc = fs.readFileSync(CHAPI, 'utf8')

/* ─────────────── A. 前端契约 ─────────────── */
console.log('\nA. 消息页第三分段与成员入口')
ok('A1 分段第三个按钮是「频道私信」且 data-tab=dm',
  /data-tab="dm"[^>]*>频道私信</.test(chatSrc) && /data-tab="group"/.test(chatSrc) && /data-tab="friend"/.test(chatSrc))
ok('A2 tab 类型扩成三态（friend | group | dm）',
  /tab:\s*'friend'\s*as\s*'friend'\s*\|\s*'group'\s*\|\s*'dm'/.test(chatSrc))
ok('A3 activeKind 也扩成三态（含 dm）',
  /activeKind:\s*''\s*as\s*''\s*\|\s*'friend'\s*\|\s*'group'\s*\|\s*'dm'/.test(chatSrc))
ok('A4 成员来自官方 member_list（不自造库表）',
  /op:\s*'member_list'/.test(chatSrc) && /channel\/op/.test(chatSrc))
ok('A5 点成员调用 selectDm 打开私信会话',
  /onClick=\{\(\)\s*=>\s*ctx\.selectDm\(/.test(chatSrc) && /async selectDm\(/.test(chatSrc))
ok('A6 私信历史走 dm_history（官方无读接口，只读本地留档）',
  /op:\s*'dm_history'/.test(chatSrc))
ok('A7 发送前必须 ensureDmSession（先 dms_create 拿 guild_id）',
  /async ensureDmSession\(/.test(chatSrc) && /op:\s*'dms_create'/.test(chatSrc) &&
  /const sess = await this\.ensureDmSession\(member\)/.test(chatSrc))
ok('A8 发送走 channel/op 的 dms_send（不是 c2c/send / group/send_message）',
  /op:\s*'dms_send'/.test(chatSrc))
ok('A9 私信会话 guild_id 缓存键 = 源频道 + 成员 userId（localStorage 复用，不重复创建）',
  /function dmKey\(guildId: string, userId: string\)/.test(chatSrc) &&
  /DM_SESS_KEY = 'bb_channel_dm_sessions_v1'/.test(chatSrc) &&
  /next\[k\] = \{ dmsGuildId/.test(chatSrc))
ok('A10 私信只放开图片入口（官方 file_image），文件/语音/视频仍禁用并如实说明',
  /title="图片（≤10MB；频道私信走官方 file_image 直传）"/.test(chatSrc) &&
  /频道私信只支持发图片/.test(chatSrc) &&
  !/频道私信暂不支持附件/.test(chatSrc) &&
  (chatSrc.match(/disabled=\{d\.activeKind === 'dm'\}/g) || []).length >= 4)
ok('A11 私信下 Markdown / 流式 / 输入中 均禁用并如实说明',
  /disabled=\{d\.activeKind === 'dm'\} onClick=\{\(\) => ctx\.sendAs\('markdown'\)\}/.test(chatSrc) &&
  /频道私信只支持文本发送/.test(chatSrc) &&
  /d\.activeKind === 'group' \|\| d\.activeKind === 'dm'/.test(chatSrc))
ok('A12 撤回私信入口存在（需要 message_id，不假装能撤回）',
  /async recallDm\(/.test(chatSrc) && /op:\s*'dm_recall'/.test(chatSrc) && /没有可撤回的私信/.test(chatSrc))
ok('A13 三段分段的字号/内边距有适配（否则「频道私信」会被截断）',
  /\.qq-seg button \{[^}]*font-size:\s*12\.5px/.test(cssSrc))
ok('A14 频道选择 + 读取成员/读取更多 控件存在',
  /className="qq-dm-bar"/.test(chatSrc) && /读取成员/.test(chatSrc) && /读取更多成员/.test(chatSrc))
ok('A15 成员头像容器带 data-i（加载失败能回退首字，不剩灰块）',
  /data-i=\{initialOf\(dmMemberLabel\(m\)\)\}/.test(chatSrc) &&
  /\.qq-peer-av\.av-fb::after/.test(cssSrc) && /content: attr\(data-i\)/.test(cssSrc))
ok('A16 onAvatarError 除藏图外还给容器挂 av-fb（真机灰圆的直接成因）',
  /box\.classList\.add\('av-fb'\)/.test(chatSrc))
ok('A17 CSP img-src 放行 QQ 头像 CDN 的 http 源（官方成员头像是明文 http）',
  /thirdqq\.qlogo\.cn/.test(viteSrc) && /qlogo\.cn/.test(viteSrc))
ok('A18 发送私信必须带 sourceGuildId（会话失效时服务端才能重建）',
  /sourceGuildId: String\(this\.data\.dmGuildId \|\| ''\)/.test(chatSrc))
ok('A19 主动/被动由 msgId 决定：被动优先，forceActive 时才不带 msg_id',
  /const passiveId = this\.data\.dmForceActive \? '' : this\.passiveOf\(this\.data\.msgs, DM_PASSIVE_MS\)/.test(chatSrc) &&
  /forceActive: !!this\.data\.dmForceActive/.test(chatSrc))
ok('A20 会话失效（409/304032-304034）清除本地缓存，下次自动重建',
  /Number\(res && res\.code\) === 409/.test(chatSrc) && /delete next\[k\]/.test(chatSrc))
ok('A21 被动过期（304027）不自动改主动，给「改发主动消息」显式出口',
  /304027/.test(chatSrc) && /resendActive/.test(chatSrc) && /改发主动消息/.test(chatSrc))
ok('A22 输入条显示主动额度「今日已发 N/2」',
  /今日已发 ' \+ String\(\(d\.dmQuota && d\.dmQuota\.activeToday\) \|\| 0\)/.test(chatSrc) &&
  /d\.dmQuota\.activeLimit/.test(chatSrc))
ok('A23 dm_history 回传的 quota 落到界面状态',
  /dmQuota: \(r\.data && r\.data\.quota\) \|\| null/.test(chatSrc))
ok('A24 官方已限频时界面如实标注（不继续显示「已发 0/2」误导用户）',
  /官方今日已限频/.test(chatSrc) && /dmQuota\.blocked/.test(chatSrc))

/* ─────────────── B/C. 后端行为（vm 真跑） ─────────────── */
function loadOps(source, over) {
  const o = over || {}
  const handlers = {}
  // 上游调用记录：断言「有没有真的发」「带没带 msg_id」「重建了几次会话」
  const sent = []
  const created = []
  const stubs = {
    '../qqClient': { currentCred: () => ({ appId: 'bot_1' }), apiFetch: async () => ({ ok: true, status: 200, json: async () => ({}) }) },
    '../channelApi': {
      createDms: async (recipientId, sourceGuildId) => {
        created.push({ recipientId, sourceGuildId })
        return {
          guild_id: o.createGuildId === undefined ? 'DMS_' + recipientId : o.createGuildId,
          channel_id: 'CH_DM'
        }
      },
      // failOn: { 第几次调用: '错误码' } —— 用于模拟 304032（会话失效）/304049（额度用满）
      sendDmsMessage: async (dmsGuildId, opts) => {
        sent.push({ gid: dmsGuildId, opts })
        const plan = o.failOn || {}
        const code = plan[sent.length]
        if (code) {
          const e = new Error('上游拒绝（code ' + code + '）')
          e.code = String(code)
          e.httpStatus = 404
          throw e
        }
        return {
          message_id: o.noMessageId ? '' : ('MID_' + sent.length),
          passive: !!opts.msgId
        }
      },
      recallDmsMessage: async () => ({}),
      listMembers: async () => (o.members || []),
      getMember: async () => (o.member || {})
    },
    '../data/channelCapabilities': { CAPS: {}, EVENTS: [], LIMITS: {} },
    './_common': require(path.join(ROOT, 'server/src/actions/_common.js'))
  }
  const mod = { exports: {} }
  const fn = new Function('require', 'module', 'exports', 'console', source)
  fn(name => {
    if (stubs[name]) return stubs[name]
    return require(path.join(ROOT, 'server/src/actions', name))
  }, mod, mod.exports, { log() {} })
  mod.exports.regAll((action, handler) => { handlers[action] = handler })
  handlers.__calls = { sent, created }
  return handlers
}

// 极简 fake coll：记录每次 find 的 where / sort / limit，insertOne 记录写入文档
function fakeColl(docs, opt) {
  const o = opt || {}
  const calls = []
  const chain = (name, where) => {
    const c = {
      sort: (s) => { calls[calls.length - 1].sort = s; return c },
      limit: (n) => { calls[calls.length - 1].limit = n; return c },
      toArray: async () => (docs && docs[name]) || []
    }
    return c
  }
  return {
    calls,
    coll: (name) => ({
      find: (where) => {
        calls.push({ op: 'find', name, where })
        return chain(name, where)
      },
      insertOne: async (doc) => { calls.push({ op: 'insertOne', name, doc }); return { insertedId: 'x' } },
      // 额度核算依赖这两个：count 注入「今日已发主动条数」，findOne 注入「最近一条入站」
      countDocuments: async (where) => {
        calls.push({ op: 'countDocuments', name, where })
        return typeof o.count === 'function' ? o.count(where) : (Number(o.count) || 0)
      },
      // 两个 findOne 语义不同：dm_quota_block 查「今日限频标记」，channel_messages 查「最近入站」
      findOne: async (where, opts) => {
        calls.push({ op: 'findOne', name, where, opts })
        if (name === 'dm_quota_block') return o.blockRow === undefined ? null : o.blockRow
        return o.lastInbound === undefined ? null : o.lastInbound
      },
      updateOne: async (where, update, opts) => {
        calls.push({ op: 'updateOne', name, where, update, opts })
        return { modifiedCount: 1 }
      }
    })
  }
}

const USER = { uid: 'u_test', botAppId: 'bot_1' }
const DM_ROW_IN = {
  scene: 'dm', botAppId: 'bot_1', appId: 'bot_1', direction: 'in',
  msgId: 'IN_1', openid: 'U100', guildId: 'DMS_U100', channelId: 'CH_DM',
  content: '你好机器人', cleanContent: '你好机器人', nickname: '小明', avatar: 'https://a/1.png',
  createdAt: new Date('2026-12-09T02:00:00Z')
}
const DM_ROW_OUT = {
  scene: 'dm', botAppId: 'bot_1', appId: 'bot_1', direction: 'out',
  msgId: 'OUT_1', openid: 'U100', guildId: 'DMS_U100',
  content: '收到', cleanContent: '收到', nickname: '', avatar: '',
  createdAt: new Date('2026-12-09T02:05:00Z')
}

async function runBehavior(source, label) {
  const tag = label ? label + ' ' : ''
  const H = loadOps(source)
  const h = H['channel/op']
  ok(tag + 'B0 channel/op 已注册', typeof h === 'function')
  if (typeof h !== 'function') return

  // B1 dm_threads 按 openid 聚合
  {
    const c = fakeColl({ channel_messages: [DM_ROW_OUT, DM_ROW_IN] })
    const r = await h({ user: USER, payload: { op: 'dm_threads' }, coll: c.coll })
    const list = (r.data && r.data.list) || []
    ok(tag + 'B1 dm_threads 按成员聚合（2 条记录 → 1 个会话）',
      r.ok && list.length === 1 && list[0].userId === 'U100' && list[0].count === 2, JSON.stringify(list))
    ok(tag + 'B2 dm_threads 取最新一条的私信 guild_id 回填',
      list[0] && list[0].dmsGuildId === 'DMS_U100', JSON.stringify(list[0]))
    ok(tag + 'B3 dm_threads 查询必须限定 scene=dm（不把子频道消息混进私信）',
      c.calls[0] && c.calls[0].where.scene === 'dm', JSON.stringify(c.calls[0] && c.calls[0].where))
    ok(tag + 'B4 dm_threads 必须按 botAppId 隔离（$or botAppId/appId）',
      c.calls[0] && Array.isArray(c.calls[0].where.$or) &&
      JSON.stringify(c.calls[0].where.$or).indexOf('bot_1') >= 0)
  }

  // B5 dm_history 同时给 userId 与 dmsGuildId：按 openid 精筛
  // 🚨 2026-12-11 真库实证后改的口径：openid（成员唯一标识）才是私信归属，
  //    私信会话 id 会因会话重建而变、前端缓存易过期/错配。旧断言写的是
  //    「给了 dmsGuildId 就按 guildId 精筛」，正是那个让桌面「明明有 16 条却显示暂无记录」
  //    的 bug 本身 —— 断言跟着真源一起改，不能反过来把修复改回去。
  {
    const c = fakeColl({ channel_messages: [DM_ROW_IN, DM_ROW_OUT] })
    const r = await h({ user: USER, payload: { op: 'dm_history', userId: 'U100', dmsGuildId: 'DMS_U100' }, coll: c.coll })
    const where = (c.calls[0] && c.calls[0].where) || {}
    ok(tag + 'B5 同时给 userId 与 dmsGuildId 时按 openid 精筛（过期会话 id 不盖掉正确 userId）',
      r.ok && where.openid === 'U100' && where.scene === 'dm' && !where.guildId, JSON.stringify(where))
    const list = (r.data && r.data.list) || []
    ok(tag + 'B6 dm_history 出站/入站方向与正文都归一化',
      list.length === 2 && list.some(m => m.direction === 'in' && m.content === '你好机器人') &&
      list.some(m => m.direction === 'out' && m.content === '收到'), JSON.stringify(list))
    ok(tag + 'B7 dm_history 回传入站事件里的私信 guild_id（前端不必重复 dms_create）',
      r.data && r.data.dmsGuildId === 'DMS_U100', JSON.stringify(r.data && r.data.dmsGuildId))
  }

  // B5b 只给 dmsGuildId（没有 userId）时仍按 guildId 精筛
  {
    const c = fakeColl({ channel_messages: [DM_ROW_IN] })
    const r = await h({ user: USER, payload: { op: 'dm_history', dmsGuildId: 'DMS_U100' }, coll: c.coll })
    const where = (c.calls[0] && c.calls[0].where) || {}
    ok(tag + 'B5b 只给会话 id 时按 guildId 精筛（兼容只知会话的调用方）',
      r.ok && where.guildId === 'DMS_U100' && !where.openid, JSON.stringify(where))
  }

  // B8 dm_history 未给 dmsGuildId 时按成员 user_id
  {
    const c = fakeColl({ channel_messages: [DM_ROW_IN] })
    const r = await h({ user: USER, payload: { op: 'dm_history', userId: 'U100' }, coll: c.coll })
    const where = (c.calls[0] && c.calls[0].where) || {}
    ok(tag + 'B8 未给会话 id 时按 openid=userId 查询', r.ok && where.openid === 'U100' && !where.guildId, JSON.stringify(where))
  }

  // B9 缺参数 400
  {
    const c = fakeColl({ channel_messages: [] })
    const r = await h({ user: USER, payload: { op: 'dm_history' }, coll: c.coll })
    ok(tag + 'B9 既无 userId 也无 dmsGuildId → 400（不猜对象）', !r.ok && r.code === 400, JSON.stringify(r))
  }

  // B10 未绑定机器人 → 空表（fail-closed，绝不退化成全表）
  {
    const c = fakeColl({ channel_messages: [DM_ROW_IN] })
    const r = await h({ user: { uid: 'u_test', botAppId: '' }, payload: { op: 'dm_threads' }, coll: c.coll })
    ok(tag + 'B10 未绑定机器人 → 空表且不查库（不串数据）',
      r.ok && (r.data.list || []).length === 0 && c.calls.length === 0, JSON.stringify(r))
  }

  // B11 dms_send 出站留档
  {
    const c = fakeColl({ channel_messages: [] })
    const r = await h({
      user: USER,
      payload: { op: 'dms_send', dmsGuildId: 'DMS_U100', userId: 'U100', dmsChannelId: 'CH_DM', content: '测试私信' },
      coll: c.coll
    })
    const ins = c.calls.find(x => x.op === 'insertOne')
    ok(tag + 'B11 dms_send 成功后落库 channel_messages(scene=dm, direction=out)',
      r.ok && !!ins && ins.name === 'channel_messages' &&
      ins.doc.scene === 'dm' && ins.doc.direction === 'out' && ins.doc.openid === 'U100' &&
      ins.doc.guildId === 'DMS_U100' && ins.doc.msgId === 'MID_1' && ins.doc.content === '测试私信',
      JSON.stringify(ins && ins.doc))
    ok(tag + 'B12 出站留档必须带 botAppId（与网关入站同口径）',
      !!ins && ins.doc.botAppId === 'bot_1')
  }

  // B13 官方无 message_id → 报错且不落库
  {
    const H2 = loadOps(source, { noMessageId: true })
    const c = fakeColl({ channel_messages: [] })
    const r = await H2['channel/op']({
      user: USER, payload: { op: 'dms_send', dmsGuildId: 'DMS_U100', userId: 'U100', content: 'x' }, coll: c.coll
    })
    ok(tag + 'B13 官方未返回 message_id → 502 且不落库（不假装已发送）',
      !r.ok && r.code === 502 && !c.calls.some(x => x.op === 'insertOne'), JSON.stringify(r))
  }

  // B14 dms_create 回传私信 guild_id
  {
    const c = fakeColl({ channel_messages: [] })
    const r = await h({
      user: USER, payload: { op: 'dms_create', recipientId: 'U100', sourceGuildId: 'G1' }, coll: c.coll
    })
    ok(tag + 'B14 dms_create 回传 dmsGuildId/channelId（前端才能发下一条）',
      r.ok && r.data.dmsGuildId === 'DMS_U100' && r.data.channelId === 'CH_DM', JSON.stringify(r.data))
  }

  // B16 成员头像 http → https（CSP 只放 https，明文 http 会被拦成灰圆）
  {
    const H2 = loadOps(source, {
      members: [
        { user: { id: 'U1', username: '甲', avatar: 'http://thirdqq.qlogo.cn/g?b=oidb&k=abc&s=0&t=1' }, nick: '甲', roles: ['1'] },
        { user: { id: 'U2', username: '乙', avatar: 'https://thirdqq.qlogo.cn/g?b=oidb&k=def' }, nick: '乙', roles: [] },
        { user: { id: 'U3', username: '丙', avatar: 'ftp://x/a.png' }, nick: '丙', roles: [] },
        { user: { id: 'U4', username: '丁', avatar: '' }, nick: '丁', roles: [] }
      ]
    })
    const c = fakeColl({ channel_messages: [] })
    const r = await H2['channel/op']({ user: USER, payload: { op: 'member_list', guildId: 'G1' }, coll: c.coll })
    const list = (r.data && r.data.list) || []
    ok(tag + 'B16 member_list 把 http 头像升级成 https（否则被 CSP 拦掉）',
      list[0] && list[0].avatar === 'https://thirdqq.qlogo.cn/g?b=oidb&k=abc&s=0&t=1', JSON.stringify(list[0]))
    ok(tag + 'B17 已是 https 的原样保留', list[1] && list[1].avatar === 'https://thirdqq.qlogo.cn/g?b=oidb&k=def')
    ok(tag + 'B18 非 http(s) 头像给空串（绝不塞进 img src）', list[2] && list[2].avatar === '')
    ok(tag + 'B19 空头像给空串（前端回退首字）', list[3] && list[3].avatar === '')
  }

  // B15 空内容拒绝
  {
    const c = fakeColl({ channel_messages: [] })
    const r = await h({ user: USER, payload: { op: 'dms_send', dmsGuildId: 'DMS_U100', content: '   ' }, coll: c.coll })
    ok(tag + 'B15 空正文 → 400 且不调上游/不落库', !r.ok && r.code === 400 && c.calls.length === 0)
  }

  /* ── 主动 / 被动口径（官方 dms.html：带 msg_id 被动不限；不带主动每人每日 2 条）── */

  // B20-B21 带 msgId ⇒ 被动
  {
    const H2 = loadOps(source)
    const c = fakeColl({ channel_messages: [] })
    const r = await H2['channel/op']({
      user: USER,
      payload: { op: 'dms_send', dmsGuildId: 'DMS_U100', userId: 'U100', content: '收到', msgId: 'IN_1' },
      coll: c.coll
    })
    const sent = H2.__calls.sent
    ok(tag + 'B20 带 msgId ⇒ 上游真的收到 msg_id（走被动，不占额度）',
      r.ok && sent.length === 1 && sent[0].opts.msgId === 'IN_1' && r.data.mode === 'passive',
      JSON.stringify({ sent, data: r.data }))
    const ins = c.calls.find(x => x.op === 'insertOne')
    ok(tag + 'B21 被动留档 passive=true 且记下 replyToMsgId（额度核算的唯一依据）',
      !!ins && ins.doc.passive === true && ins.doc.replyToMsgId === 'IN_1', JSON.stringify(ins && ins.doc))
  }

  // B22 不带 msgId ⇒ 主动
  {
    const H2 = loadOps(source)
    const c = fakeColl({ channel_messages: [] })
    const r = await H2['channel/op']({
      user: USER,
      payload: { op: 'dms_send', dmsGuildId: 'DMS_U100', userId: 'U100', content: '主动一条' },
      coll: c.coll
    })
    const ins = c.calls.find(x => x.op === 'insertOne')
    ok(tag + 'B22 不带 msgId ⇒ 主动（mode=active，passive=false）',
      r.ok && r.data.mode === 'active' && !!ins && ins.doc.passive === false,
      JSON.stringify({ data: r.data, doc: ins && ins.doc }))
  }

  // B23 今日已发满 2 条主动 ⇒ 本地直接拦下，不打上游（省一次注定 404 的请求）
  {
    const H2 = loadOps(source)
    const c = fakeColl({ channel_messages: [] }, { count: 2 })
    const r = await H2['channel/op']({
      user: USER,
      payload: { op: 'dms_send', dmsGuildId: 'DMS_U100', userId: 'U100', content: '第三条' },
      coll: c.coll
    })
    ok(tag + 'B23 今日主动已满 2 条 → 429 且一次上游都不打',
      !r.ok && r.code === 429 && H2.__calls.sent.length === 0 && !c.calls.some(x => x.op === 'insertOne'),
      JSON.stringify({ code: r.code, sent: H2.__calls.sent.length }))
    ok(tag + 'B24 拦截文案必须写清「每人每天 2 条」与「怎么才能立刻发」',
      /2 条/.test(String(r.message)) && /被动/.test(String(r.message)), String(r.message))
  }

  // B25 今日只发过 1 条 ⇒ 允许发送（不误拦）
  {
    const H2 = loadOps(source)
    const c = fakeColl({ channel_messages: [] }, { count: 1 })
    const r = await H2['channel/op']({
      user: USER,
      payload: { op: 'dms_send', dmsGuildId: 'DMS_U100', userId: 'U100', content: '第二条' },
      coll: c.coll
    })
    ok(tag + 'B25 今日只发过 1 条 → 放行并真的调上游', r.ok && H2.__calls.sent.length === 1)
  }

  // B26 额度统计只认「明确记为主动」的行（旧记录无 passive 字段不计入，避免误拦）
  {
    const H2 = loadOps(source)
    const c = fakeColl({ channel_messages: [] }, { count: 0 })
    await H2['channel/op']({
      user: USER,
      payload: { op: 'dms_send', dmsGuildId: 'DMS_U100', userId: 'U100', content: 'x' },
      coll: c.coll
    })
    const cnt = c.calls.find(x => x.op === 'countDocuments')
    const w = (cnt && cnt.where) || {}
    ok(tag + 'B26 额度统计条件必须 passive:false + direction:out + scene:dm + 当日',
      w.passive === false && w.direction === 'out' && w.scene === 'dm' &&
      !!w.createdAt && !!w.createdAt.$gte && w.openid === 'U100', JSON.stringify(w))
  }

  // B27 会话 id 失效（304032）⇒ 重建会话并重试一次，回传新 id
  {
    const H2 = loadOps(source, { createGuildId: 'DMS_NEW', failOn: { 1: '304032' } })
    const c = fakeColl({ channel_messages: [] })
    const r = await H2['channel/op']({
      user: USER,
      payload: { op: 'dms_send', dmsGuildId: 'DMS_OLD', userId: 'U100', sourceGuildId: 'G1', content: '重试' },
      coll: c.coll
    })
    const { sent, created } = H2.__calls
    ok(tag + 'B27 304032 ⇒ 用 (userId, sourceGuildId) 重建会话后重试一次',
      r.ok && created.length === 1 && created[0].recipientId === 'U100' && created[0].sourceGuildId === 'G1' &&
      sent.length === 2 && sent[1].gid === 'DMS_NEW' && r.data.dmsGuildId === 'DMS_NEW',
      JSON.stringify({ created, gids: sent.map(x => x.gid), data: r.data }))
  }

  // B28 额度用满（304049）⇒ 不重试、不落库、如实报错
  {
    const H2 = loadOps(source, { failOn: { 1: '304049' } })
    const c = fakeColl({ channel_messages: [] })
    const r = await H2['channel/op']({
      user: USER,
      payload: { op: 'dms_send', dmsGuildId: 'DMS_U100', userId: 'U100', sourceGuildId: 'G1', content: 'x' },
      coll: c.coll
    })
    ok(tag + 'B28 304049 ⇒ 失败且不重试/不落库（不把限频当会话失效）',
      !r.ok && H2.__calls.sent.length === 1 && H2.__calls.created.length === 0 &&
      !c.calls.some(x => x.op === 'insertOne'), JSON.stringify({ code: r.code, sent: H2.__calls.sent.length }))
  }

  // B29 forceActive=true ⇒ 即使传了 msgId 也不带（用户显式选择主动口径）
  {
    const H2 = loadOps(source)
    const c = fakeColl({ channel_messages: [] })
    const r = await H2['channel/op']({
      user: USER,
      payload: {
        op: 'dms_send', dmsGuildId: 'DMS_U100', userId: 'U100',
        content: '改发主动', msgId: 'IN_1', forceActive: true
      },
      coll: c.coll
    })
    ok(tag + 'B29 forceActive=true ⇒ 上游不带 msg_id（走主动）',
      r.ok && !H2.__calls.sent[0].opts.msgId && r.data.mode === 'active', JSON.stringify(r.data))
  }

  // B32 官方 304049 ⇒ 落「当日已限频」标记（失败发送不落库，不记就永远显示 0/2）
  {
    const H2 = loadOps(source, { failOn: { 1: '304049' } })
    const c = fakeColl({ channel_messages: [] })
    await H2['channel/op']({
      user: USER,
      payload: { op: 'dms_send', dmsGuildId: 'DMS_U100', userId: 'U100', sourceGuildId: 'G1', content: 'x' },
      coll: c.coll
    })
    const up = c.calls.find(x => x.op === 'updateOne' && x.name === 'dm_quota_block')
    ok(tag + 'B32 304049 ⇒ 写入 dm_quota_block（当日键 + 官方 code + upsert）',
      !!up && up.opts && up.opts.upsert === true &&
      up.where.botAppId === 'bot_1' && up.where.userId === 'U100' &&
      /^\d{4}-\d{2}-\d{2}$/.test(String(up.where.day)) && String(up.update.$set.code) === '304049',
      JSON.stringify(up && { where: up.where, set: up.update && up.update.$set }))
  }

  // B33 已限频标记存在 ⇒ 主动发送直接 429，一次上游都不打
  {
    const H2 = loadOps(source)
    const c = fakeColl({ channel_messages: [] }, { count: 0, blockRow: { code: '304049' } })
    const r = await H2['channel/op']({
      user: USER,
      payload: { op: 'dms_send', dmsGuildId: 'DMS_U100', userId: 'U100', content: '再试' },
      coll: c.coll
    })
    ok(tag + 'B33 已限频标记 ⇒ 429 且不打上游，并提示被动通道可发',
      !r.ok && r.code === 429 && H2.__calls.sent.length === 0 && /被动/.test(String(r.message)),
      JSON.stringify({ code: r.code, msg: r.message, sent: H2.__calls.sent.length }))
  }

  // B34 限频标记不影响被动发送（带 msgId 时不做主动额度检查）
  {
    const H2 = loadOps(source)
    const c = fakeColl({ channel_messages: [] }, { blockRow: { code: '304049' } })
    const r = await H2['channel/op']({
      user: USER,
      payload: { op: 'dms_send', dmsGuildId: 'DMS_U100', userId: 'U100', content: '被动回复', msgId: 'IN_1' },
      coll: c.coll
    })
    ok(tag + 'B34 已限频下被动回复照常可发（带 msgId 不查主动额度）',
      r.ok && H2.__calls.sent.length === 1 && r.data.mode === 'passive', JSON.stringify(r.data))
  }

  // B30 dm_history 回传额度：最近入站 2 分钟前 ⇒ 被动可用
  {
    const recent = new Date(Date.now() - 2 * 60 * 1000)
    const c = fakeColl({ channel_messages: [DM_ROW_IN] }, { count: 1, lastInbound: { createdAt: recent } })
    const r = await h({ user: USER, payload: { op: 'dm_history', userId: 'U100' }, coll: c.coll })
    const q = (r.data && r.data.quota) || {}
    ok(tag + 'B30 dm_history 回传额度：activeToday/上限 2/被动可用',
      q.activeToday === 1 && q.activeLimit === 2 && q.passiveAvailable === true, JSON.stringify(q))
  }

  // B31 最近入站 10 分钟前 ⇒ 被动不可用（5 分钟窗口）
  {
    const old = new Date(Date.now() - 10 * 60 * 1000)
    const c = fakeColl({ channel_messages: [DM_ROW_IN] }, { count: 0, lastInbound: { createdAt: old } })
    const r = await h({ user: USER, payload: { op: 'dm_history', userId: 'U100' }, coll: c.coll })
    const q = (r.data && r.data.quota) || {}
    ok(tag + 'B31 入站超过 5 分钟 ⇒ passiveAvailable=false（不能拿过期 id 当被动）',
      q.passiveAvailable === false, JSON.stringify(q))
  }
}

/* ─────────────── E. 错误码口径（官方错误码表逐条对照） ─────────────── */
console.log('\nE. 私信错误码人话化')
ok('E1 304049 写清「每人每天 2 条」且指出被动通道（否则用户只会反复重试）',
  /304049:\s*'[^']*2 条/.test(qqSrc) && /304049:[\s\S]{0,220}被动/.test(qqSrc))
ok('E2 304050 写清「每天累计 200 条」（与 304049 是两条不同的限频）',
  /304050:\s*'[^']*200 条/.test(qqSrc))
ok('E3 304027 写清「5 分钟」有效期（被动窗口过期，不是发送失败）',
  /304027:[\s\S]{0,120}5 分钟/.test(qqSrc))
ok('E4 304032/304033/304034 写清「需重新创建会话」',
  /304032:[\s\S]{0,80}重新创建会话/.test(qqSrc) &&
  /304034:[\s\S]{0,80}重新创建会话/.test(qqSrc))
ok('E5 channelApi 把官方 code 挂到 error 上（action 才能分流：重建会话 / 额度提示）',
  /err\.code = code \? String\(code\) : ''/.test(chapiSrc))
ok('E6 私信报错以官方 code 解释为主，不把 HTTP 404 当成「会话不存在」',
  /私信发送失败：' \+ hint/.test(chapiSrc) && !/QQ API POST \/dms\//.test(chapiSrc))

/* ─────────────── D. 变异翻红 ─────────────── */
async function runMutations() {
  console.log('\nD. 变异翻红（篡改后断言必须变红）')

  // D1 把 scene 改成 'channel' → dm_threads 不再限定私信
  {
    const mutated = src.replace("find({ scene: 'dm', $or: [{ botAppId: appId }, { appId }] })",
      "find({ scene: 'channel', $or: [{ botAppId: appId }, { appId }] })")
    let red = false
    try {
      const H = loadOps(mutated)
      const c = fakeColl({ channel_messages: [DM_ROW_IN] })
      await H['channel/op']({ user: USER, payload: { op: 'dm_threads' }, coll: c.coll })
      red = !(c.calls[0] && c.calls[0].where.scene === 'dm')
    } catch (e) { red = true }
    ok('D1 变异：scene 从 dm 改成 channel → 断言翻红', red)
  }

  // D2 摘掉 openid 过滤 → 会把所有人的私信混在一起
  {
    // 2026-12-11：dm_history 改为「userId 优先」（避免过期 guildId 覆盖正确 userId），
    // 锚点从 `else q.openid = uid` 改为新写法；守护语义不变——openid 精筛被摘掉必须翻红。
    const mutated = src.replace('if (uid) q.openid = uid', 'if (uid) q.openid = { $exists: true }')
    let red = false
    try {
      const H = loadOps(mutated)
      const c = fakeColl({ channel_messages: [DM_ROW_IN] })
      await H['channel/op']({ user: USER, payload: { op: 'dm_history', userId: 'U100' }, coll: c.coll })
      red = !(c.calls[0] && c.calls[0].where.openid === 'U100')
    } catch (e) { red = true }
    ok('D2 变异：openid 精筛被摘掉 → 断言翻红', red)
  }

  // D3 dms_send 落库时 userId 留空 → 历史按成员查不到自己发的
  {
    const mutated = src.replace("openid: userId,", "openid: '',")
    let red = false
    try {
      const H = loadOps(mutated)
      const c = fakeColl({ channel_messages: [] })
      await H['channel/op']({
        user: USER, payload: { op: 'dms_send', dmsGuildId: 'DMS_U100', userId: 'U100', content: 'x' }, coll: c.coll
      })
      const ins = c.calls.find(x => x.op === 'insertOne')
      red = !(ins && ins.doc.openid === 'U100')
    } catch (e) { red = true }
    ok('D3 变异：出站留档 openid 被清空 → 断言翻红', red)
  }

  // D4 未绑定机器人时不再提前返回 → 会退化成跨机器人查询
  {
    const mutated = src.replace("if (!appId) return ok({ list: [], count: 0 }, '未绑定激活机器人，无频道私信记录')", '')
    let red = false
    try {
      const H = loadOps(mutated)
      const c = fakeColl({ channel_messages: [] })
      await H['channel/op']({ user: { uid: 'u_test', botAppId: '' }, payload: { op: 'dm_threads' }, coll: c.coll })
      red = c.calls.length > 0
    } catch (e) { red = true }
    ok('D4 变异：摘掉「未绑定机器人」门控 → 断言翻红', red)
  }

  // D5 前端把私信发送换成 c2c/send → 契约断言翻红
  {
    const mutated = chatSrc.replace("op: 'dms_send'", "op: 'c2c_send'")
    ok('D5 变异：前端私信发送改成 c2c_send → 契约翻红',
      !/op:\s*'dms_send'/.test(mutated) && /op:\s*'dms_send'/.test(chatSrc))
  }

  // D7 后端把 http 头像原样透出（不升级协议）→ 断言翻红
  {
    // 只替换升级那一句（避开正则里的斜杠转义，防止探针本身被转义搞坏）
    const mutated = src.replace("return 'https://' + s.slice(7)", "return ''")
    let red = false
    try {
      const H = loadOps(mutated, {
        members: [{ user: { id: 'U1', username: '甲', avatar: 'http://thirdqq.qlogo.cn/g?b=oidb&k=abc' }, nick: '甲', roles: [] }]
      })
      const c = fakeColl({ channel_messages: [] })
      const r = await H['channel/op']({ user: USER, payload: { op: 'member_list', guildId: 'G1' }, coll: c.coll })
      const av = ((r.data || {}).list || [])[0] || {}
      red = !(av.avatar === 'https://thirdqq.qlogo.cn/g?b=oidb&k=abc')
    } catch (e) { red = true }
    ok('D7 变异：secureAvatar 不升级 http → 断言翻红', red)
  }

  // D8 前端摘掉 av-fb 回退 → 契约翻红
  {
    const mutated = chatSrc.replace("box.classList.add('av-fb')", '')
    ok('D8 变异：摘掉头像失败回退 av-fb → 契约翻红',
      !/box\.classList\.add\('av-fb'\)/.test(mutated) && /box\.classList\.add\('av-fb'\)/.test(chatSrc))
  }

  // D9 落库 passive 写反（!useMsgId）→ B21/B22 必须翻红
  {
    const mutated = src.replace('passive: !!useMsgId,', 'passive: true,')
    let red = false
    try {
      const H = loadOps(mutated)
      const c = fakeColl({ channel_messages: [] })
      await H['channel/op']({
        user: USER, payload: { op: 'dms_send', dmsGuildId: 'DMS_U100', userId: 'U100', content: 'x' }, coll: c.coll
      })
      const ins = c.calls.find(x => x.op === 'insertOne')
      red = !(ins && ins.doc.passive === false)
    } catch (e) { red = true }
    ok('D9 变异：主动消息被记成 passive=true → 断言翻红', red)
  }

  // D10 额度统计把 passive:false 改成 true → 统计口径错，B26 翻红
  {
    const mutated = src.replace('direction: \'out\', passive: false', 'direction: \'out\', passive: true')
    let red = false
    try {
      const H = loadOps(mutated)
      const c = fakeColl({ channel_messages: [] }, { count: 0 })
      await H['channel/op']({
        user: USER, payload: { op: 'dms_send', dmsGuildId: 'DMS_U100', userId: 'U100', content: 'x' }, coll: c.coll
      })
      const cnt = c.calls.find(x => x.op === 'countDocuments')
      red = !(cnt && cnt.where && cnt.where.passive === false)
    } catch (e) { red = true }
    ok('D10 变异：额度统计口径从 passive:false 改成 true → 断言翻红', red)
  }

  // D11 会话失效不再重建 → B27 翻红
  {
    // 该正则出现两处（bad() 的 409 分流 + dms_send 的重建判定），必须全部替换，
    // 只换第一处会让变异点落在 bad() 上、发送链路照旧重建 ⇒ 变异无效（本守卫踩过）
    const mutated = src.split('/^(304032|304033|304034)$/').join('/^(NEVER_MATCH)$/')
    if (mutated === src) throw new Error('D11 变异点未命中：源码正则已变更，请同步更新守卫')
    let red = false
    try {
      const H = loadOps(mutated, { createGuildId: 'DMS_NEW', failOn: { 1: '304032' } })
      const c = fakeColl({ channel_messages: [] })
      const r = await H['channel/op']({
        user: USER,
        payload: { op: 'dms_send', dmsGuildId: 'DMS_OLD', userId: 'U100', sourceGuildId: 'G1', content: 'x' },
        coll: c.coll
      })
      red = !(r.ok && H.__calls.created.length === 1)
    } catch (e) { red = true }
    ok('D11 变异：304032 不再重建会话 → 断言翻红', red)
  }

  // D13 摘掉限频标记写入 → B32 翻红
  {
    const mutated = src.replace("await coll('dm_quota_block').updateOne(", "await (async () => ({}))(")
    if (mutated === src) throw new Error('D13 变异点未命中：限频标记写入语句已变更，请同步更新守卫')
    let red = false
    try {
      const H = loadOps(mutated, { failOn: { 1: '304049' } })
      const c = fakeColl({ channel_messages: [] })
      await H['channel/op']({
        user: USER,
        payload: { op: 'dms_send', dmsGuildId: 'DMS_U100', userId: 'U100', sourceGuildId: 'G1', content: 'x' },
        coll: c.coll
      })
      red = !c.calls.some(x => x.op === 'updateOne' && x.name === 'dm_quota_block')
    } catch (e) { red = true }
    ok('D13 变异：不再记录「官方已限频」→ 断言翻红', red)
  }

  // D12 前端不再尊重 dmForceActive → A19 翻红
  {
    const mutated = chatSrc.replace("const passiveId = this.data.dmForceActive ? '' : this.passiveOf(this.data.msgs, DM_PASSIVE_MS)",
      'const passiveId = this.passiveOf(this.data.msgs, DM_PASSIVE_MS)')
    ok('D12 变异：前端忽略 dmForceActive（被动过期后仍硬发旧 msg_id）→ 契约翻红',
      !/this\.data\.dmForceActive \? '' : this\.passiveOf/.test(mutated) &&
      /this\.data\.dmForceActive \? '' : this\.passiveOf/.test(chatSrc))
  }

  // D6 前端摘掉私信下富媒体禁用 → 契约翻红
  {
    const mutated = chatSrc.replace(/disabled=\{d\.activeKind === 'dm'\}/g, '')
    ok('D6 变异：摘掉私信富媒体禁用 → 契约翻红',
      !/disabled=\{d\.activeKind === 'dm'\}/.test(mutated) &&
      /disabled=\{d\.activeKind === 'dm'\}/.test(chatSrc))
  }
}

;(async () => {
  await runBehavior(src)
  await runMutations()
  console.log('\n结果：' + pass + ' / 0 通过，失败 ' + fail)
  process.exit(fail ? 1 : 0)
})().catch(e => {
  console.error('守卫自身异常：', e && e.stack || e)
  process.exit(2)
})
