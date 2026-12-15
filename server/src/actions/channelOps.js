// channel/op：频道（Guild）真实能力入口（2026-11-16 按官方文档整块补齐）。
//
// 设计：
//   ① 一个 action 承载全部频道能力（payload.op 分发），前端只依赖一条契约；
//   ② 真实调用全部走 channelApi（一对一路径映射），本文件只做：登录态门控 / 参数白名单 /
//      破坏性操作二次确认 / 本地 known_channels 缓存同步 / 错误与审核态的人话化；
//   ③ 失败一律 fail-closed：不编造数据、不把「平台未开放」写成「发送失败」、不返回演示行。
//
// 归属：不需要按 {ownerUserId, botAppId} 查数据（频道数据在 QQ 侧），
// 但 known_channels 的写回必须带 scope，避免跨机器人串数据。
const qq = require('../qqClient')
const cap = require('../channelApi')
const C = require('../data/channelCapabilities')
const assets = require('../mediaAssets')
const channelReply = require('../channelReply')
const { guard, ok, fail, scope } = require('./_common')

// 官方错误码 → HTTP 语义：让前端能区分「平台未开放（403 口径）」和「上游抖动（502）」
function codeOf(msg) {
  const s = String(msg || '')
  if (/11253|610009|仅私域|私域机器人|不支持申请/.test(s)) return 403
  if (/未配置|没有真实 AppSecret|MOCK/.test(s)) return 503
  // 505007「requested channel is not audio or live channel」：在线人数只对语音 / 直播子频道有效，
  // 文字子频道天然没有这个数据。这是「请求对象不适用」，不是上游故障，按 400 口径返回。
  if (/505007|not audio or live/i.test(s)) return 400
  if (/缺少|请填写|请选择|请至少|必须|不是合法的|至少要有一个|只支持|最多/.test(s)) return 400
  return 502
}

function bad(e) {
  const msg = String((e && e.message) || e || '未知错误')
  const code = String((e && e.code) || '')
  // 私信会话类错误（304032 不存在 / 304033 拉取失败 / 304034 不是成员）说明缓存的会话 id 已失效，
  // 属于「重试即可自愈」而不是权限问题，必须回 409 让前端知道可以重建会话，不能混进 502。
  if (/^(304032|304033|304034)$/.test(code)) return fail(msg, 409)
  return fail(msg, codeOf(msg))
}

/* ── 频道私信额度（官方 dms.html 原文，2026-12-09 核对）──
 * · 带 msg_id ⇒ 被动消息，**没有条数限制**；
 * · 不带 ⇒ 主动消息，每个机器人每天对同一用户 2 条、每天累计 200 条；
 * · 官方把超额返回成 HTTP 404 + code 304049/304050，只看状态码会误判成「会话不存在」。
 * 这里只做本地口径的**只读**核算（不猜测官方剩余额度）：官方额度以它自己的回包为准。
 */
const DM_PASSIVE_MS = 5 * 60 * 1000
const DM_ACTIVE_PER_USER = 2
const DM_ACTIVE_PER_DAY = 200

// 官方额度按自然日重置。服务端与用户同处东八区，直接取本机 00:00。
function dmDayStart() {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  return d
}

// 当日键（本地时区）：官方限频标记按天失效，跨天自动作废，不需要清理任务。
function dmDayKey() {
  const d = new Date()
  const p = n => (n < 10 ? '0' + n : String(n))
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
}

// 统计「今天明确记为主动」的出站私信条数。
// 只认 passive === false：旧记录没有该字段（口径无法判定），一律不计入，
// 否则会把「不知道是主动还是被动」的历史行当成已用额度，造成合法发送被误拦。
async function dmQuotaOf(coll, appId, userId) {
  const since = dmDayStart()
  const scopeOr = [{ botAppId: appId }, { appId }]
  const uid = String(userId || '')
  let activeToday = 0
  let lastInboundAt = null
  let blocked = null
  try {
    activeToday = await coll('channel_messages').countDocuments({
      scene: 'dm', direction: 'out', passive: false, openid: uid,
      createdAt: { $gte: since }, $or: scopeOr
    })
  } catch (e) { activeToday = 0 }
  try {
    const lastIn = await coll('channel_messages').findOne(
      { scene: 'dm', direction: 'in', openid: uid, $or: scopeOr },
      { sort: { createdAt: -1 } }
    )
    if (lastIn && lastIn.createdAt) lastInboundAt = new Date(lastIn.createdAt)
  } catch (e) { lastInboundAt = null }
  // 官方限频标记：本地记录「今天这台机器人已被上游拒过主动私信」。
  // 目的不是猜测官方剩余额度，而是把「已确定失败」的结论留下来 ——
  // 否则界面永远显示 0/2（失败的发送不会落库），用户只会反复撞同一个 404。
  try {
    blocked = await coll('dm_quota_block').findOne({ botAppId: appId, userId: uid, day: dmDayKey() })
  } catch (e) { blocked = null }
  const ageMs = lastInboundAt ? (Date.now() - lastInboundAt.getTime()) : -1
  return {
    activeToday,
    activeLimit: DM_ACTIVE_PER_USER,
    dayLimit: DM_ACTIVE_PER_DAY,
    activeLeft: Math.max(0, DM_ACTIVE_PER_USER - activeToday),
    passiveWindowMs: DM_PASSIVE_MS,
    passiveAvailable: ageMs >= 0 && ageMs <= DM_PASSIVE_MS,
    lastInboundAt,
    blocked: !!blocked,
    blockedCode: blocked ? String(blocked.code || '') : ''
  }
}

// 官方帖子正文是 RichText JSON 字符串：
//   {"paragraphs":[{"elems":[{"text":{"text":"一段正文"},"type":1}],"props":{}}]}
// 只抽官方 text.text（链接取 link.text），绝不把 paragraphs/elems/props 等字段名暴露给用户；
// JSON 解析失败按纯文本原样返回（官方也允许 content 直接是纯文本）。
function threadPlain(v, join) {
  const raw = v == null ? '' : String(v)
  if (!raw) return ''
  let paras = null
  try {
    const j = JSON.parse(raw)
    if (j && Array.isArray(j.paragraphs)) paras = j.paragraphs
  } catch (e) { /* 纯文本正文 */ }
  if (!paras) return raw
  return paras.map(function (p) {
    return (Array.isArray(p && p.elems) ? p.elems : []).map(function (el) {
      if (!el) return ''
      if (el.text && typeof el.text.text === 'string') return el.text.text
      if (typeof el.text === 'string') return el.text
      if (el.type === 2 && el.link && typeof el.link.text === 'string') return el.link.text
      return ''
    }).join('')
  }).filter(Boolean).join(join === ' ' ? ' ' : '\n')
}

// 频道 / 子频道 id 白名单（与 channelApi 同一判据，这里提前挡一次，避免无意义的上游调用）
// 频道成员头像是**明文 http**（官方 member_list / get_member 原样返回
// http://thirdqq.qlogo.cn/g?b=oidb&k=...）。桌面端页面带 CSP，img-src 只放 https:
// ⇒ <img> 被直接拦掉、onError 又把图藏了，整列成员只剩灰圆（2026-12-09 用户截图）。
// 同一地址换成 https 实测 200 image/jpeg，所以这里统一升级协议；
// 非 http(s) 一律给空串（绝不把任意串塞进 <img src>，与 eventFields 同口径）。
function secureAvatar(v) {
  const s = String(v == null ? '' : v).trim()
  if (!s) return ''
  if (/^https:\/\//i.test(s)) return s
  if (/^http:\/\//i.test(s)) return 'https://' + s.slice(7)
  return ''
}

function need(payload, keys) {
  for (const k of keys) {
    const v = String((payload && payload[k]) || '').trim()
    if (!v) throw new Error('缺少 ' + k)
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(v)) throw new Error(k + ' 不是合法的平台 id')
  }
}

function regAll(reg) {
  // ── 能力矩阵（纯静态文档口径，不发上游请求）──
  reg('channel/op', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const op = String(payload.op || 'caps')
    const p = payload || {}

    try {
      switch (op) {
        /* ─────────── 文档口径 ─────────── */
        case 'caps':
          return ok({
            caps: C.CAPS, events: C.EVENTS, limits: C.LIMITS,
            // 网关当前默认订阅（qqGateway.DEFAULT_INTENTS），如实告知而非声称「全事件已订阅」
            intents: 'GUILDS | GUILD_MEMBERS | PUBLIC_GUILD_MESSAGES | GROUP_AND_C2C_EVENT',
            note: '带「私域」标记的接口官方原文写明「公域机器人暂不支持申请，仅私域机器人可用」，调用会被平台拒绝（11253 一类），页面会如实显示官方错误码。'
          })

        /* ─────────── 子频道 ─────────── */
        case 'channel_detail': {
          need(p, ['channelId'])
          const j = await cap.getChannelDetail(p.channelId)
          return ok({ channel: j }, '已获取子频道详情')
        }
        case 'channel_create': {
          need(p, ['guildId'])
          const j = await cap.createChannel(p.guildId, p.body || p)
          // 真建成功才写缓存：失败时绝不落一条「看起来存在」的子频道
          try {
            await coll('known_channels').updateOne(
              { id: String(j.id || ''), ...scope(user) },
              {
                $set: {
                  id: String(j.id || ''), name: String(j.name || ''), type: String(j.type == null ? 0 : j.type),
                  typeName: j.type === 10007 ? '论坛' : (j.type === 10006 ? '应用' : (j.type === 10005 ? '直播' : (j.type === 2 ? '语音' : '文字'))),
                  guildId: String(j.guild_id || p.guildId), guildName: String(p.guildName || ''),
                  ...scope(user), official: j, _syncAt: new Date()
                }
              },
              { upsert: true }
            )
          } catch (e) { /* 缓存写失败不影响真实结果 */ }
          return ok({ channel: j }, '已创建子频道（官方已返回真实 id）')
        }
        case 'channel_patch': {
          need(p, ['channelId'])
          const j = await cap.patchChannel(p.channelId, p.body || p)
          try {
            await coll('known_channels').updateOne(
              { id: String(p.channelId), ...scope(user) },
              { $set: { name: String(j.name || ''), official: j, _syncAt: new Date() } }
            )
          } catch (e) { /* 缓存写失败不影响真实结果 */ }
          return ok({ channel: j }, '已修改子频道')
        }
        case 'channel_delete': {
          need(p, ['channelId'])
          // 删除不可恢复：必须显式 confirm，绝不因为「点了按钮」就真删
          if (p.confirm !== true) return fail('删除子频道不可恢复，请勾选确认后再执行', 400)
          await cap.deleteChannel(p.channelId)
          try { await coll('known_channels').deleteOne({ id: String(p.channelId), ...scope(user) }) } catch (e) { /* 同上 */ }
          return ok({ deleted: true }, '已删除子频道（官方返回 200，不可恢复）')
        }
        case 'online_nums': {
          need(p, ['channelId'])
          let j
          try {
            j = await cap.onlineNums(p.channelId)
          } catch (e) {
            const s = String((e && e.message) || e)
            // 官方 505007 原文：requested channel is not audio or live channel。
            // 文字子频道没有「在线人数」这个概念，这里翻成人话，不把英文原码甩给用户。
            if (/505007|not audio or live/i.test(s)) {
              return fail('该子频道不是语音 / 直播子频道：官方在线人数接口只对这两类返回数据（原码 505007 requested channel is not audio or live channel）', 400)
            }
            throw e
          }
          return ok({ onlineNums: Number(j.online_nums) || 0 }, '已获取在线人数')
        }

        /* ─────────── 消息 ─────────── */
        case 'msg_send': {
          need(p, ['channelId'])
          const mode = String(p.mode || 'text')
          const opts = { msgId: p.msgId ? String(p.msgId) : '', eventId: p.eventId ? String(p.eventId) : '' }
          if (mode === 'text') opts.content = String(p.content || '')
          else if (mode === 'markdown') { opts.markdown = String(p.content || ''); opts.content = '' }
          else if (mode === 'embed') {
            const e = p.embed || {}
            const embed = {}
            if (e.title) embed.title = String(e.title).slice(0, 120)
            if (e.prompt) embed.prompt = String(e.prompt).slice(0, 400)
            if (e.thumbnail) embed.thumbnail = { url: String(e.thumbnail) }
            if (e.description) embed.description = String(e.description).slice(0, 400)
            const fields = (Array.isArray(e.fields) ? e.fields : [])
              .map(f => ({ name: String((f && f.name) || '').slice(0, 60), value: String((f && f.value) || '').slice(0, 200) }))
              .filter(f => f.name && f.value).slice(0, 10)
            if (fields.length) embed.fields = fields
            if (!Object.keys(embed).length) return fail('Embed 至少要填写标题或描述', 400)
            opts.embed = embed
            if (p.content) opts.content = String(p.content)
          } else if (mode === 'ark') {
            const a = p.ark || {}
            const tid = Number(a.templateId)
            if (!tid) return fail('Ark 必须填写 template_id', 400)
            const kv = (Array.isArray(a.kv) ? a.kv : [])
              .map(x => ({ key: String((x && x.key) || ''), value: String((x && x.value) || '') }))
              .filter(x => x.key).slice(0, 20)
            opts.ark = { template_id: tid, kv }
            opts.content = ''
          } else if (mode === 'image') {
            if (!p.image) return fail('请填写图片 URL', 400)
            opts.image = String(p.image)
            if (p.content) opts.content = String(p.content)
          } else if (mode === 'quote') {
            // 引用消息（官方 message_reference）：把被引用的那条挂在正文上方一起下发。
            // ignore_get_message_error=false ⇒ 被引用消息已删/无权限时**直接报错**，
            // 不静默退化成普通消息 —— 用户点的是"引用"，发出去却不是引用会误以为平台不支持。
            const qmid = String(p.quoteMessageId || '').trim()
            if (!qmid) return fail('请填写要引用的消息 id', 400)
            if (!String(p.content || '').trim()) return fail('引用消息需要填写正文', 400)
            opts.content = String(p.content)
            opts.messageReference = {
              message_id: qmid,
              ignore_get_message_error: false,
              fail_if_not_exists: true
            }
          } else if (mode === 'file_image') {
            // 本地图片直传（官方 multipart 专有字段 file_image）：不必先把图挂到公网。
            // 本地预筛与素材库同一套（≤10MB、png/jpeg/gif/webp、扩展名与内容一致），
            // 判不掉的错误在上传前就返回人话，别浪费一次注定失败的请求。
            let fi
            try {
              fi = assets.inspectImage({
                base64: p.imageData, fileName: p.imageName, contentType: p.imageType
              })
            } catch (e) {
              return fail(String((e && e.message) || e), 400)
            }
            opts.fileImage = { buffer: fi.buffer, fileName: fi.fileName, contentType: fi.contentType }
            if (p.content) opts.content = String(p.content)
          } else {
            return fail('不支持的消息类型：' + mode, 400)
          }
          const d = await cap.sendMessage(p.channelId, opts)
          const audit = d.audit === true
          const passive = !!(opts.msgId || opts.eventId)
          const note = audit
            ? qq.auditNoteOf({ data: d })
            : (passive ? '被动回复已下发（不占主动消息配额、不经审核）' : '已下发到子频道')
          return ok({
            messageId: d.message_id || '', audit, auditId: d.auditId || '',
            delivered: d.delivered !== false, passive, mode
          }, audit ? ('未送达子频道：' + note) : note)
        }
        case 'msg_recent': {
          need(p, ['channelId'])
          const r = await qq.getChannelMessages(p.channelId, p.limit || 50)
          if (!r || r.ok !== true) return fail((r && r.error) || '读取子频道消息失败', 502)
          if (r.configured === false) return fail('当前机器人没有真实 AppSecret，无法读取子频道消息', 503)
          const list = (r.data && r.data.list) || []
          // 官方返回的是原始 Message 对象（附件在 attachments[]、引用在 message_reference /
          // msg_elements）。这里统一补成 mediaList / quote，桌面与本地留档用同一套字段渲染，
          // 免得前端为「官方消息」和「本地消息」写两套解析。
          const normalized = list.map(function (m) {
            const one = Object.assign({}, m)
            one.mediaList = channelReply.mediaListOf(m)
            one.quote = channelReply.quoteOf(m)
            return one
          })
          return ok({ list: normalized, count: normalized.length, limit: (r.data && r.data.limit) || 50 },
            normalized.length ? ('已读取最近 ' + normalized.length + ' 条') : '官方返回 0 条消息')
        }
        case 'msg_recall': {
          need(p, ['channelId', 'messageId'])
          await cap.recallMessage(p.channelId, p.messageId, p.hideTip !== false)
          return ok({ recalled: true }, '已撤回（官方返回 200）')
        }
        case 'reaction': {
          need(p, ['channelId', 'messageId'])
          const type = Number(p.type || 1)
          const emojiId = String(p.emojiId || '')
          if (!emojiId) return fail('请填写表情 id（type=1 系统表情，参考官方 Emoji 列表）', 400)
          if (p.action === 'list') {
            const j = await cap.reactionUsers(p.channelId, p.messageId, type, emojiId, p.cookie, p.limit)
            const users = (j.users || []).map(u => ({ id: String(u.id || ''), username: String(u.username || ''), avatar: secureAvatar(u.avatar) }))
            return ok({ users, count: users.length, cookie: String(j.cookie || ''), isEnd: j.is_end !== false },
              users.length ? ('该表情共 ' + users.length + ' 人（本页）') : '该表情暂无表态用户')
          }
          const on = p.action !== 'remove'
          await cap.reaction(p.channelId, p.messageId, type, emojiId, on)
          return ok({ on, type, emojiId }, on ? '已表态' : '已取消表态')
        }

        /* ─────────── 图片素材库（官方 material-management）───────────
           频道 Markdown 里可以写 `![](qqbot-media://image/v1/<token>)` 引用平台托管的图：
           一次上传、多条消息反复引用（行情图 / 日报封面），不依赖公网 CDN 是否还活着。
           官方硬约束：单张 ≤10MB、仅 png/jpeg/gif/webp、每机器人 100 张、
           滑动过期 90 天（每次被消息引用就顺延）。 */
        case 'media_image_list': {
          const r = await assets.listImages(p.cursor)
          return ok(r, r.images.length
            ? ('共 ' + r.total + ' 张有效图片（上限 ' + r.limit + ' 张）')
            : '素材库还没有图片（上传后可在 Markdown 里用 qqbot-media 引用）')
        }
        case 'media_image_upload': {
          let buf
          try {
            const info = assets.inspectImage({ base64: p.imageData, fileName: p.imageName, contentType: p.imageType })
            buf = { buffer: info.buffer, fileName: info.fileName, contentType: info.contentType }
          } catch (e) {
            return fail(String((e && e.message) || e), 400)
          }
          const r = await assets.uploadImage(buf)
          // 顺手把可直接粘贴的 Markdown 片段给出，省得用户自己拼语法拼错，
          // 也避免把 preview_url（短时效外链、禁止持久化）当成正式引用。
          const md = assets.markdownRef(r.url, p.alt || r.fileName, p.width, p.height)
          return ok({ ...r, markdown: md },
            '已上传到素材库（image_id ' + r.imageId + '）：在 Markdown 里写 ' + md
            + ' 即可引用，90 天内被引用会自动顺延有效期')
        }
        case 'media_image_delete': {
          const id = String(p.imageId || '').trim()
          if (!id) return fail('请选择要删除的图片（image_id）', 400)
          await assets.removeImage(id)
          return ok({ imageId: id, deleted: true },
            '已删除并释放配额（已发送的消息不受影响：平台发送时已转存副本）')
        }

        /* ─────────── 论坛帖子（官方 content/forum：GET 列表/详情、PUT 发帖）─────────── */
        case 'thread_list': {
          need(p, ['channelId'])
          const j = await cap.listForumThreads(p.channelId)
          // 🚨 顶层 threads / thread_info 是官方真结构；j.data 是别的接口的形状，不能混用。
          const list = (Array.isArray(j.threads) ? j.threads : []).map(function (t) {
            const info = (t && t.thread_info) || {}
            const plain = threadPlain(info.content)
            return {
              threadId: String(info.thread_id || ''),
              title: String(info.title || ''),
              authorId: String((t && t.author_id) || ''),
              dateTime: String(info.date_time || ''),
              snippet: plain.replace(/\s+/g, ' ').trim().slice(0, 120),
              contentText: plain
            }
          }).filter(function (x) { return x.threadId })
          return ok({ list, count: list.length, isFinish: Number(j.is_finish) === 1 },
            list.length ? ('已读取 ' + list.length + ' 条帖子') : '官方返回 0 条帖子')
        }
        case 'thread_get': {
          need(p, ['channelId', 'threadId'])
          const j = await cap.getForumThread(p.channelId, p.threadId)
          const t = j.thread || {}
          const info = t.thread_info || {}
          const plain = threadPlain(info.content)
          const thread = {
            threadId: String(info.thread_id || p.threadId),
            title: String(info.title || ''),
            authorId: String(t.author_id || ''),
            dateTime: String(info.date_time || ''),
            contentText: plain,
            rawContent: String(info.content || '')
          }
          return ok({ thread, contentText: plain }, '已读取帖子详情')
        }
        case 'thread_create': {
          need(p, ['channelId'])
          const title = String(p.title || '').trim()
          const content = String(p.content || '').trim()
          if (!title) return fail('请输入帖子标题', 400)
          if (!content) return fail('请输入帖子正文', 400)
          // 只有 type 10007 论坛子频道走 PUT /threads；其它类型先挡，避免把帖子发成文字消息。
          const ch = await cap.getChannelDetail(p.channelId)
          if (Number(ch.type) !== 10007) {
            return fail('只有论坛子频道（type 10007）能发帖子，当前子频道 type='
              + String(ch.type == null ? '?' : ch.type), 400)
          }
          // qqClient.sendChannelMessage 按 known_channels.type 分派；官方详情已确认是 10007，
          // 先按双键写回缓存，避免库里缺 type 时误走 /messages 吃 304023 假成功。
          try {
            await coll('known_channels').updateOne(
              { id: String(p.channelId), ...scope(user) },
              {
                $set: {
                  id: String(p.channelId), name: String(ch.name || ''), type: '10007', typeName: '论坛',
                  guildId: String(ch.guild_id || ''), ...scope(user), official: ch, _syncAt: new Date()
                }
              },
              { upsert: true }
            )
          } catch (e) { /* 缓存写失败不影响真实发帖结果 */ }
          const d = await cap.sendMessage(p.channelId, { title, content })
          if (d.audit === true || d.delivered === false) {
            return fail('帖子未被确认发布，请刷新列表核对（不把审核中当已发布）', 502)
          }
          const tid = String(d.message_id || d.threadTaskId || '')
          if (!tid) return fail('官方未返回 task_id，发帖结果不确定', 502)
          return ok({ threadTaskId: tid }, '帖子已发布到论坛')
        }

        /* ─────────── 成员 / 身份组 ─────────── */
        case 'member_list': {
          need(p, ['guildId'])
          const arr = await cap.listMembers(p.guildId, p.after, p.limit)
          const list = (Array.isArray(arr) ? arr : []).map(m => ({
            userId: String((m.user && m.user.id) || ''),
            username: String((m.user && m.user.username) || ''),
            avatar: secureAvatar(m.user && m.user.avatar),
            nick: String(m.nick || ''),
            roles: Array.isArray(m.roles) ? m.roles.map(String) : [],
            joinedAt: String(m.joined_at || ''),
            bot: !!(m.user && m.user.bot)
          })).filter(x => x.userId)
          return ok({
            list, count: list.length,
            // 官方翻页：拿最后一个人的 user id 当 after，回包为空才算拉完
            nextAfter: list.length ? list[list.length - 1].userId : ''
          }, list.length ? ('已读取 ' + list.length + ' 名成员') : '官方返回 0 名成员（或该机器人无成员读取权限）')
        }
        case 'member_get': {
          need(p, ['guildId', 'userId'])
          const j = await cap.getMember(p.guildId, p.userId)
          // 详情接口同样回明文 http 头像：升级协议后再透出（否则页面 CSP 拦掉变灰圆）
          const member = (j && typeof j === 'object')
            ? { ...j, user: (j.user && typeof j.user === 'object') ? { ...j.user, avatar: secureAvatar(j.user.avatar) } : j.user }
            : j
          return ok({ member }, '已获取成员详情')
        }
        case 'member_remove': {
          need(p, ['guildId', 'userId'])
          if (p.confirm !== true) return fail('踢出成员不可撤销，请勾选确认后再执行', 400)
          await cap.removeMember(p.guildId, p.userId, {
            addBlacklist: p.addBlacklist === true,
            deleteHistoryMsgDays: p.deleteHistoryMsgDays
          })
          return ok({ removed: true }, '已踢出成员（官方返回 204）')
        }
        case 'role_list': {
          need(p, ['guildId'])
          const arr = await cap.listRoles(p.guildId)
          const list = (Array.isArray(arr) ? arr : []).map(r => ({
            id: String(r.id || ''), name: String(r.name || ''),
            color: Number(r.color) || 0, hoist: Number(r.hoist) || 0,
            number: Number(r.number) || 0, permissions: String(r.permissions || '')
          })).filter(x => x.id)
          return ok({ list, count: list.length }, list.length ? ('已读取 ' + list.length + ' 个身份组') : '官方返回 0 个身份组')
        }
        case 'role_members': {
          need(p, ['guildId', 'roleId'])
          const j = await cap.listRoleMembers(p.guildId, p.roleId, p.startIndex, p.limit)
          const list = (Array.isArray(j.data) ? j.data : []).map(m => ({
            userId: String((m.user && m.user.id) || ''),
            username: String((m.user && m.user.username) || ''),
            nick: String(m.nick || '')
          })).filter(x => x.userId)
          return ok({ list, count: list.length, next: String(j.next || '') },
            list.length ? ('该身份组共 ' + list.length + ' 人（本页）') : '该身份组暂无成员')
        }

        /* ─────────── 禁言 / 频率 ─────────── */
        case 'mute_guild': {
          need(p, ['guildId'])
          await cap.muteGuild(p.guildId, p.seconds)
          const sec = Number(p.seconds)
          return ok({ seconds: sec }, sec ? ('已开启全员禁言 ' + sec + ' 秒') : '已解除全员禁言')
        }
        case 'mute_member': {
          need(p, ['guildId', 'userId'])
          await cap.muteMember(p.guildId, p.userId, p.seconds)
          const sec = Number(p.seconds)
          return ok({ seconds: sec }, sec ? ('已禁言该成员 ' + sec + ' 秒') : '已解除该成员禁言')
        }
        case 'mute_members': {
          need(p, ['guildId'])
          const j = await cap.muteMembers(p.guildId, p.userIds, p.seconds)
          const done = (j.user_ids || []).map(String)
          const sec = Number(p.seconds)
          return ok({ userIds: done, count: done.length },
            (sec ? '已批量禁言 ' : '已批量解除 ') + done.length + ' 人' + (done.length ? '' : '（官方未返回成功名单）'))
        }
        case 'msg_setting': {
          need(p, ['guildId'])
          const j = await cap.getMessageSetting(p.guildId)
          return ok({
            disableCreateDm: j.disable_create_dm === true,
            disablePushMsg: j.disable_push_msg === true,
            channelIds: Array.isArray(j.channel_ids) ? j.channel_ids.map(String) : [],
            channelPushMaxNum: Number(j.channel_push_max_num) || 0,
            raw: j
          }, '已获取频道消息频率设置')
        }

        /* ─────────── 私信 ─────────── */
        case 'dms_create': {
          need(p, ['recipientId', 'sourceGuildId'])
          const j = await cap.createDms(p.recipientId, p.sourceGuildId)
          return ok({
            dmsGuildId: String(j.guild_id || ''), channelId: String(j.channel_id || ''),
            createTime: String(j.create_time || '')
          }, '已建立私信会话')
        }
        case 'dms_send': {
          need(p, ['dmsGuildId'])
          const content = String(p.content || '').trim()
          // 私信侧补充两种官方内容类型：本地图片（multipart file_image）与引用消息
          // （message_reference）。纯图片私信 content 允许为空 —— 旧代码强制要求正文，
          // 导致"只想发张图"根本发不出去。
          let fileImage = null
          if (p.imageData || p.imageName) {
            try {
              const fi = assets.inspectImage({
                base64: p.imageData, fileName: p.imageName, contentType: p.imageType
              })
              fileImage = { buffer: fi.buffer, fileName: fi.fileName, contentType: fi.contentType }
            } catch (e) {
              return fail(String((e && e.message) || e), 400)
            }
          }
          if (!content && !fileImage) return fail('请填写私信内容或选择本地图片', 400)
          const quoteId = String(p.quoteMessageId || '').trim()
          const outOpts = { content, fileImage }
          if (quoteId) {
            outOpts.messageReference = {
              message_id: quoteId,
              ignore_get_message_error: false,
              fail_if_not_exists: true
            }
          }
          const userId = String(p.userId || '').trim()
          const sourceGuildId = String(p.sourceGuildId || '').trim()
          const appId = String((user && user.botAppId) || '')
          // forceActive=true：明确要求发主动消息（例如被动窗口已过、用户点「改发主动消息」）。
          // 被动候选一律由调用方给出 msg_id —— 服务端不替它猜，避免把过期 id 当有效 id 用。
          const wantActive = p.forceActive === true
          const useMsgId = wantActive ? '' : String(p.msgId || '').trim()

          // 主动额度预检：官方每人每天 2 条，用满后上游只会回 404 + 304049。
          // 本地能确认「今天已发满 2 条主动」时直接拦下并给可操作提示，省掉一次注定失败的请求。
          if (!useMsgId && appId && userId) {
            const q = await dmQuotaOf(coll, appId, userId)
            if (q.blocked) {
              return fail('官方今日已对该成员拒发主动私信（code ' + (q.blockedCode || '304049')
                + '：每个机器人每天对同一用户仅 2 条主动消息，官方硬限制，明日恢复）。'
                + '被动回复不受此限：让对方先在频道私信里给机器人发一条消息，5 分钟内回复即可立刻发出。', 429)
            }
            if (q.activeToday >= q.activeLimit) {
              return fail('今日对该成员的私信主动消息已用满官方上限 ' + q.activeLimit
                + ' 条（每个机器人每天对同一用户仅 2 条主动消息，官方硬限制，无法绕过）。'
                + '想立刻再发：让对方先在频道私信里给机器人发一条消息，5 分钟内回复即走被动通道（不占额度）。', 429)
            }
          }

          let dmsGuildId = String(p.dmsGuildId || '')
          let d = null
          let lastErr = null
          try {
            d = await cap.sendDmsMessage(dmsGuildId, { ...outOpts, msgId: useMsgId })
          } catch (e) { lastErr = e }
          // 会话 id 失效自愈：官方 304032/304033/304034 ⇒ 用 (recipient_id, source_guild_id)
          // 重新创建私信会话，拿到新 guild_id 后重试一次；新 id 回传前端覆盖本地缓存。
          if (!d && /^(304032|304033|304034)$/.test(String((lastErr && lastErr.code) || ''))
            && userId && sourceGuildId && p.noRecreate !== true) {
            try {
              const fresh = await cap.createDms(userId, sourceGuildId)
              const nid = String((fresh && fresh.guild_id) || '')
              if (nid) {
                dmsGuildId = nid
                d = await cap.sendDmsMessage(nid, { ...outOpts, msgId: useMsgId })
              }
            } catch (e2) { lastErr = e2 }
          }
          if (!d) {
            const code = String((lastErr && lastErr.code) || '')
            // 官方明确限频（304049 单人 2 条 / 304050 全局 200 条）⇒ 落一个当日标记。
            // 失败的消息不会进出站留档，若不记这一笔，界面永远显示「今日已发 0/2」，
            // 用户只能反复撞同一个 404。标记只影响「主动」口径，被动回复照常可发。
            if (/^(304049|304050)$/.test(code) && appId && userId) {
              try {
                const day = dmDayKey()
                await coll('dm_quota_block').updateOne(
                  { botAppId: appId, userId, day },
                  { $set: { botAppId: appId, userId, day, code, at: new Date() } },
                  { upsert: true }
                )
              } catch (e) { /* 标记失败不影响错误回传 */ }
            }
            return fail(String((lastErr && lastErr.message) || '私信发送失败'), 502)
          }
          // 官方 304023 / 304024：平台已收下、等待人工审核（不是失败、也不是已送达）。
          // 只回 audit_id、不给 message_id，绝不落到「官方未返回 message_id」的失败分支。
          const audit = !!(d.audit === true || d.auditPending === true)
          const auditId = String(d.auditId || '')
          const auditCode = String(d.auditCode || '304023')
          const outMsgId = String(d.message_id || (audit ? ('audit_' + (auditId || 'pending')) : ''))
          if (!d.message_id && !audit) return fail('官方未返回 message_id，私信发送结果不确定', 502)
          const mode = useMsgId ? 'passive' : 'active'
          // 出站留档：官方没有「私信历史」读接口（GET /dms 不存在），不落库则重启后
          // 自己在频道私信里发过什么全丢。落库集合/字段与网关入站完全同一张 channel_messages
          // （scene='dm'），读侧一次查询就能按时间轴拼出「我发的 + 对方发的」。
          // passive 字段是额度核算的唯一依据（旧记录无此字段 ⇒ 不计入，避免误拦）。
          // 审核态仍要留档（否则事后查「为什么对方没收到」永远说不清），但必须标
          // auditPending / delivered:false，界面才知道这条还没送达。
          // 归属仍用 botAppId（与网关 cred.appId 同口径）；写失败绝不影响已确认送达的结果。
          try {
            if (appId) {
              await coll('channel_messages').insertOne({
                botAppId: appId, appId, direction: 'out',
                msgId: outMsgId,
                openid: userId,
                guildId: String(dmsGuildId || ''),
                channelId: String(p.dmsChannelId || ''),
                scene: 'dm', content: content || '[图片]', cleanContent: content || '[图片]', rawType: 'DMS_OUT',
                // 本地图直传没有公网 url 可回读：留档只记类型/文件名/体积，桌面按类型出占位气泡，
                // 不编造一个平台并不存在的图片地址。
                mediaList: fileImage
                  ? [{ type: 'image', url: '', filename: fileImage.fileName, size: fileImage.buffer ? fileImage.buffer.length : 0, local: true }]
                  : [],
                quote: quoteId ? { messageId: quoteId } : null,
                passive: !!useMsgId, replyToMsgId: useMsgId,
                auditPending: audit, delivered: !audit, auditId, auditCode,
                createdAt: new Date(),
                nickname: '', username: '', memberNickname: '', avatar: ''
              })
            }
          } catch (e) { /* 留档失败不影响发送结果 */ }
          const quota = (appId && userId) ? await dmQuotaOf(coll, appId, userId) : null
          if (audit) {
            return ok({ messageId: '', mode, dmsGuildId, audit: true, auditPending: true,
              delivered: false, auditId, auditCode, quota },
              '私信已提交平台人工审核（官方 ' + auditCode + '）：平台已收下，审核通过前对方看不到，'
              + '机器人无法查询进度或加急。' + (mode === 'active'
                ? '本条按主动消息计入今日额度；想立刻送达，让对方先在 QQ 私信里给机器人发一条，5 分钟内回复即走被动通道（不占额度）。'
                : '被动回复不占主动额度。'))
          }
          return ok({ messageId: d.message_id, mode, dmsGuildId, quota },
            mode === 'passive' ? '私信已下发（被动回复，不占主动额度）' : '私信已下发（主动消息，计入每日 2 条额度）')
        }
        // 私信会话总览：按成员聚合本地留档（入站来自网关 DIRECT_MESSAGE_CREATE，出站来自 dms_send）。
        // 只做只读聚合，不发任何上游请求；没有记录就返回空表，不编造会话。
        case 'dm_threads': {
          const appId = String((user && user.botAppId) || '')
          if (!appId) return ok({ list: [], count: 0 }, '未绑定激活机器人，无频道私信记录')
          const rows = await coll('channel_messages')
            .find({ scene: 'dm', $or: [{ botAppId: appId }, { appId }] })
            .sort({ createdAt: -1 }).limit(500).toArray()
          const by = {}
          for (const r of rows) {
            const uid = String(r.openid || '')
            if (!uid) continue
            if (!by[uid]) {
              by[uid] = {
                userId: uid, dmsGuildId: '', lastTime: r.createdAt || null,
                preview: '', count: 0, nickname: String(r.nickname || r.memberNickname || ''),
                avatar: String(r.avatar || '')
              }
            }
            const cur = by[uid]
            cur.count++
            if (!cur.dmsGuildId && r.guildId) cur.dmsGuildId = String(r.guildId)
            if (!cur.preview) {
              // 纯附件消息没有正文：按类型给可辨识摘要，别让会话列表显示成空白一行。
              const ml = Array.isArray(r.mediaList) ? r.mediaList : []
              const kind = ml.length ? ml[0].type : ''
              const label = kind === 'image' ? '[图片]' : kind === 'video' ? '[视频]'
                : kind === 'voice' ? '[语音]' : kind === 'file' ? '[文件]' : ''
              cur.preview = (r.direction === 'out' ? '我：' : '')
                + (String(r.cleanContent || r.content || '').slice(0, 60) || label)
            }
          }
          const list = Object.keys(by).map(k => by[k])
          return ok({ list, count: list.length },
            list.length ? ('已读取 ' + list.length + ' 个私信会话') : '本地暂无频道私信记录')
        }
        // 单个成员的私信历史（时间轴）：优先按私信会话 guild_id 精筛，否则按成员 user_id。
        // 同时回传已知的私信会话 id —— 前端拿到它就不用再 dms_create（官方重复创建会报错）。
        case 'dm_history': {
          const uid = String(p.userId || '').trim()
          const dms = String(p.dmsGuildId || '').trim()
          if (!uid && !dms) return fail('缺少 userId 或 dmsGuildId', 400)
          const appId = String((user && user.botAppId) || '')
          if (!appId) return ok({ list: [], dmsGuildId: '' }, '未绑定激活机器人，无频道私信记录')
          const q = { scene: 'dm', $or: [{ botAppId: appId }, { appId }] }
          // 🚨 2026-12-11 真库实证的 bug：旧版「有 dmsGuildId 就只按 guildId 查、忽略 userId」。
          //    私信会话 id 会因会话重建而变，前端 dmSessions 缓存易过期/错配：
          //    用户带着**正确的 userId**点进来，却因缓存了一个旧的/别的会话 guildId，
          //    只查到 1 条甚至 0 条 —— 真库里明明有 16 条，桌面却显示「暂无该成员私信记录」。
          //    openid 才是成员的唯一标识（入站/出站落库恒定为它，不随会话 id 变化），
          //    所以 userId 优先；只有当调用方确实没给 userId（只给会话 id）时才退回 guildId。
          //    查到后回传记录里真实的 guildId（下方 known），让前端顺手纠正过期缓存。
          if (uid) q.openid = uid
          else if (dms) q.guildId = dms
          const limit = Math.min(Math.max(Number(p.limit) || 100, 1), 200)
          const rows = await coll('channel_messages').find(q).sort({ createdAt: -1 }).limit(limit).toArray()
          const list = rows.slice().reverse().map(r => ({
            id: String(r.msgId || r._id || ''),
            direction: r.direction === 'out' ? 'out' : 'in',
            content: String(r.cleanContent || r.content || ''),
            time: r.createdAt || null,
            nickname: String(r.nickname || r.memberNickname || ''),
            avatar: secureAvatar(r.avatar),
            msgId: String(r.msgId || ''),
            dmsGuildId: String(r.guildId || ''),
            // 出站口径（旧记录没有 passive 字段 ⇒ 空串，不冒充主动也不冒充被动）
            mode: r.direction === 'out'
              ? (r.passive === true ? 'passive' : (r.passive === false ? 'active' : ''))
              : '',
            // 审核中（304023/304024）的消息刷新后仍要显示「审核中」，不能变成普通「已送达」。
            auditPending: r.auditPending === true || (r.delivered === false && !!r.auditId),
            auditId: String(r.auditId || ''),
            // 附件（图片/视频/语音/文件）与引用消息：官方无历史接口，桌面只能靠本地留档，
            // 不透出这两项，历史里的图/视频/引用关系刷新一次就永久看不见了。
            mediaList: Array.isArray(r.mediaList) ? r.mediaList : [],
            quote: r.quote || null,
            imageUrl: String(r.imageUrl || '')
          }))
          // 回传记录里真实的会话 id 供前端纠正缓存；查不到记录时才退回入参。
          // （旧版恒返回入参 dms，把过期/错配的会话 id 又写回缓存，bug 永远修不好。）
          const known = String((rows[0] && rows[0].guildId) || dms || '')
          // 额度一并回传：前端输入条要显示「被动可用 / 今日主动已发 N/2」，
          // 让用户在点发送之前就知道这次是走被动还是烧主动额度。
          const quota = uid ? await dmQuotaOf(coll, appId, uid) : null
          return ok({ list, dmsGuildId: known, quota },
            list.length ? ('已读取 ' + list.length + ' 条私信记录') : '暂无该成员的私信记录，可直接发送建立会话')
        }
        case 'dms_recall': {
          need(p, ['dmsGuildId', 'messageId'])
          await cap.recallDmsMessage(p.dmsGuildId, p.messageId, p.hideTip !== false)
          return ok({ recalled: true }, '已撤回私信（官方返回 200）')
        }

        default:
          return fail('不支持的 op: ' + op, 400)
      }
    } catch (e) {
      return bad(e)
    }
  })
}

module.exports = { regAll }
