'use strict'

// 子频道消息 → 被动回复卡片（唯一真源）
//
// 为什么必须有它：
//   本项目此前只接了「群」与「单聊」两条入站链路。`qqGateway.handleIncoming` 里
//   `if (!isC2C && !isGroup) return` 会把频道事件（AT_MESSAGE_CREATE / MESSAGE_CREATE）
//   整条静默丢掉 ⇒ 在子频道里 @机器人，机器人永远没反应、连日志都没有。
//
//   而频道与群/单聊是三套不同的契约（官方 event-emit / send / format 三篇文档）：
//     · 端点：`POST /channels/{channel_id}/messages` —— **没有 /v2 前缀**
//       （群是 /v2/groups/{openid}/messages，单聊是 /v2/users/{openid}/messages）
//     · 请求体：没有 msg_type、没有 keyboard（传 keyboard 必失败 304057），
//       只有 content / embed / ark / markdown / image / msg_id / event_id / message_reference
//     · 主动消息（不带 msg_id）每个子频道每天 20 条，且**进人工审核**（304023，
//       只回 data.message_audit.audit_id，不给 message_id，审核通过前频道里看不到）
//     · 被动回复（带 msg_id = 触发事件的消息 id）**不进审核、立刻可见**
//       ⇒ 这正是「频道内 @机器人 → 立刻看到卡片」唯一能落地的通路。
//
// 铁律：
//   ① 事件名与 d.channel_id 必须同时成立才认频道消息，宁可漏，不可把别的
//      MESSAGE_CREATE 误投到频道端点。
//   ② 回复必须带 msg_id。拿不到 msg_id 就**不发**，绝不静默退化成主动消息
//      （那是进审核 + 消耗 20 条/天配额，用户还看不到）。
//   ③ embed 是频道唯一的结构化卡片；正文一律先净化成纯文本 —— embed 里不渲染
//      markdown，原样塞 `**` / `>` 会把符号露给用户。
//   ④ 长度按官方字段保守截断，超长改成纯文本 content 一次发出，绝不拼接多条刷屏。

// 官方事件（event-emit.html）：
//   PUBLIC_GUILD_MESSAGES(1<<30) → AT_MESSAGE_CREATE   —— 收到 @机器人 的消息（公域基础权限）
//   GUILD_MESSAGES(1<<9)        → MESSAGE_CREATE       —— 频道内全部消息（**仅私域**机器人可订阅）
// 两个事件的对象结构相同，正文都在 d.content，含 `<@!bot_id>` 形式的 at 前缀。
const CHANNEL_MESSAGE_EVENTS = ['AT_MESSAGE_CREATE', 'MESSAGE_CREATE']

function isChannelMessageEvent(t, d) {
  const type = String(t || '')
  if (CHANNEL_MESSAGE_EVENTS.indexOf(type) < 0) return false
  const ids = channelIdsOf(d)
  return !!ids.channelId
}

// 频道私信（DIRECT_MESSAGE_CREATE，intents 1<<12「仅私域」）。
// 🚨 它**不能**走 /channels/{id}/messages：官方私信是独立端点
//    POST /dms/{guild_id}/messages，这里的 guild_id 是「私信会话」的 id，
//    与频道（guild）id 不是一回事。混用会被上游拒。
// 但入站规则（清洗 / 落库 / 必须有 msg_id 才发）与子频道一致，所以共用一套纯函数。
const DIRECT_MESSAGE_EVENTS = ['DIRECT_MESSAGE_CREATE']

function isDirectMessageEvent(t, d) {
  const type = String(t || '')
  if (DIRECT_MESSAGE_EVENTS.indexOf(type) < 0) return false
  // 🚨 只认事件名：guild_id（私信会话 id）是否存在的判定留在调用方，
  //    这样「事件到了但缺会话 id」能被如实记成丢弃原因，而不是伪装成
  //    「未接入的消息类型」——两者排查方向完全不同。
  void d
  return true
}

function channelIdsOf(d) {
  const x = d || {}
  return {
    channelId: String(x.channel_id || x.channelId || '').trim(),
    guildId: String(x.guild_id || x.guildId || '').trim()
  }
}

// `MESSAGE_CREATE`（GUILD_MESSAGES 1<<9，**仅私域**可订阅）推的是子频道里的
// **全部消息**，不是「@了机器人的消息」。不判断就直接回 ⇒ 频道里任何人的每句话
// 都会引来一次机器人回复，等于刷屏。
// 判据优先级：
//   ① 官方 Message 对象里的 mentions 数组（含 bot:true 即 @ 了某个机器人）；
//   ② 没有 mentions 字段时的兜底：content 以 `<@!id>` / `<@&id>` 开头（会被清洗掉）。
// 正文中间出现的 `<` 一律不算，避免「1<2」这种误判。
function addressedToBot(d, rawContent) {
  const x = d || {}
  const ms = x.mentions || x.mention_users
  if (Array.isArray(ms) && ms.some(m => m && (m.bot === true || m.is_bot === true))) return true
  const s = String(rawContent == null ? '' : rawContent)
  return /^\s*<@[!&]?[A-Za-z0-9_-]+>/.test(s)
}

// 频道 @ 消息的 content 形如 `<@!1234567890> 帮助`（也可能连续 @ 多人）。
// 只清洗**开头**的 mention：正文中间出现的 `<` 不该被动。
// 群那套 [@昵称] / @昵称 前缀这里也兼容，避免不同端格式差异导致命令匹配不到。
function cleanChannelContent(raw) {
  let s = String(raw == null ? '' : raw)
  // `<@!id>` / `<@id>` / `<@&id>`（@身份组）
  for (let i = 0; i < 8; i++) {
    const next = s.replace(/^\s*<@[!&]?[A-Za-z0-9_-]+>\s*/i, '')
    if (next === s) break
    s = next
  }
  // 群端形态兜底：`[@昵称] ` / `@昵称 `
  s = s.replace(/^\s*\[@[^\]]{0,40}\]\s*/, '')
  s = s.replace(/^\s*@[^\s@]{1,40}\s+/, '')
  return s.trim()
}

// ── 频道 / 私信入站内容类型（官方 type/overview.html + event.html）──
// 接收侧 `message_type`：0 文本（content）/ 3 结构化卡片（ark_data）/ 103 引用消息（msg_elements）。
// 图片 · 视频 · 语音 · 文件**不占用 message_type**，一律走 `attachments[]`，用 `content_type` 区分。
// 旧实现只从 attachments 里抠第一张图（baiduVision.imageUrlFrom），视频 / 语音 / 文件与
// 引用内容全部丢失 —— 桌面端只看到一句空的 "[富媒体]" 甚至整条空白。
const MEDIA_LIST_MAX = 10

/** 按 content_type 归类；没有 content_type 时按文件名扩展名兜底 */
function mediaKindOf(contentType, filename) {
  const ct = String(contentType || '').toLowerCase()
  if (/^image\//.test(ct) || ct === 'image') return 'image'
  if (/^video\//.test(ct)) return 'video'
  if (/^voice\//.test(ct) || /^audio\//.test(ct) || /silk|amr\b/.test(ct)) return 'voice'
  const m = String(filename || '').match(/\.([A-Za-z0-9]+)$/)
  const ext = m ? m[1].toLowerCase() : ''
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'].indexOf(ext) >= 0) return 'image'
  if (['mp4', 'mov', 'webm', 'avi', 'mkv'].indexOf(ext) >= 0) return 'video'
  if (['silk', 'amr', 'mp3', 'wav', 'ogg', 'm4a'].indexOf(ext) >= 0) return 'voice'
  return 'file'
}

/** attachments（+ msg_elements 里的媒体元素）→ 归一化媒体列表，按 url/文件名去重 */
function mediaListOf(d) {
  const x = d || {}
  const out = []
  const seen = {}
  function push(raw, forced) {
    if (!raw) return
    const url = String(raw.url || raw.src || raw.file_url || '').trim()
    const filename = String(raw.filename || raw.file_name || raw.name || '').trim()
    if (!url && !filename) return
    const contentType = String(raw.content_type || raw.contentType || '')
    const type = forced || mediaKindOf(contentType, filename)
    const key = type + '|' + (url || filename)
    if (seen[key]) return
    seen[key] = 1
    out.push({
      type,
      url,
      filename,
      contentType,
      size: Number(raw.size) || 0,
      width: Number(raw.width) || 0,
      height: Number(raw.height) || 0
    })
  }
  const atts = Array.isArray(x.attachments) ? x.attachments : []
  for (const a of atts) push(a)
  const els = Array.isArray(x.msg_elements) ? x.msg_elements : []
  for (const e of els) {
    if (!e) continue
    const t = String(e.type || '')
    if (t === 'image' || t === 'video' || t === 'voice' || t === 'file') push(e, t)
    else if (Array.isArray(e.attachments)) for (const a of e.attachments) push(a)
  }
  return out.slice(0, MEDIA_LIST_MAX)
}

/**
 * 引用消息（官方 message_type=103，嵌套内容在 msg_elements）。
 * 返回 null 表示这条不是引用消息。
 * 引用内容可能因权限/已撤回而拿不到，此时仍返回 messageId ——
 * 让界面显示「引用了某条消息（内容不可见）」，而不是假装这条消息没引用任何东西。
 */
function quoteOf(d) {
  const x = d || {}
  const ref = x.message_reference || {}
  const refId = String(ref.message_id || ref.messageId || '').trim()
  const els = Array.isArray(x.msg_elements) ? x.msg_elements : []
  const isQuote = Number(x.message_type) === 103 || !!refId
  if (!isQuote) return null
  const texts = []
  const media = []
  for (const e of els) {
    if (!e) continue
    const t = String(e.type || '')
    if (t === 'text' || t === 'plain') {
      const s = String(e.content || e.text || '')
      if (s.trim()) texts.push(s)
    } else if (t === 'image' || t === 'video' || t === 'voice' || t === 'file') {
      media.push({
        type: t,
        url: String(e.url || e.src || '').trim(),
        filename: String(e.filename || e.file_name || '')
      })
    }
  }
  return {
    messageId: refId,
    content: plainize(texts.join(' '), 300),
    mediaList: media.slice(0, MEDIA_LIST_MAX)
  }
}

// 频道正文净化：markdown → 纯文本（embed.description 不渲染 markdown）。
function plainize(text, max) {
  let s = String(text == null ? '' : text)
  s = s.replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')       // 图片 → 替代文字
  s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 $2')   // 链接 → 文本 + 地址
  s = s.replace(/<faceType=[^>]*>/gi, '')              // QQ 表情标签
  s = s.replace(/<@[!&]?[A-Za-z0-9_-]+>/g, '')         // 残留 mention
  // 行内代码/代码块：`x` 与 ```x``` 都要去掉。旧写法 `/```?/` 只匹配 2~3 个反引号，
  // 单个反引号会原样漏进频道卡片（用户看到 `帮助` 这种裸符号）。
  s = s.replace(/\*\*|__|~~|`{1,3}/g, '')            // 加粗 / 下划线 / 删除线 / 代码
  s = s.replace(/^\s{0,3}#{1,6}\s+/gm, '')             // 标题井号
  s = s.replace(/^\s{0,3}>\s?/gm, '')                  // 引用
  s = s.replace(/[ \t]+$/gm, '')
  s = s.replace(/\n{3,}/g, '\n\n')
  s = s.trim()
  if (max && s.length > max) s = s.slice(0, max - 1).replace(/\s+$/, '') + '…'
  return s
}

// embed 字段保守上限（官方 format.html 未给精确字数；超过会被上游按 schema 拒，
// 这里按历史实测的安全值截断，宁可少几行也不整条发不出去）。
const EMBED_TITLE_MAX = 40
const EMBED_DESC_MAX = 1000
const EMBED_PROMPT_MAX = 48
const CONTENT_MAX = 1500

// ── 频道/私信没有按钮：把 keyboard 转成「照抄就能发」的文字指令 ──
// 🚨 官方频道端点（/channels/{id}/messages、/dms/{guild_id}/messages）的请求体字段集只有
//    content / embed / ark / markdown / image / msg_id / event_id / message_reference，
//    **没有 keyboard**。2026-11-16 实测透传 keyboard 直接回
//    304057「not allowed custom keyborad」——不是我们漏发，是平台根本不收。
//    但命令库正文是照群/单聊写的，满是「👇 点下方按钮…」，在频道里这句话必然落空
//    （用户截图：正文正常、却找不到按钮）。这里做两件事：
//      ① 把「点下方按钮」类引导句换成频道可行的说法；
//      ② 若本次回复本来带按钮，就把按钮的「标签 → 实际指令」列成清单，用户照抄即可。
const BUTTON_HINT_FALLBACK = '💡 频道内不支持按钮，直接发送上面的指令即可'
const BUTTON_HINT_RE = /(?:👇\s*)?(?:请)?(?:点击|点)\s*(?:下方|下面)\s*(?:的)?\s*按钮[^\n]*/g

function stripButtonHint(text, fallback) {
  const s = String(text == null ? '' : text)
  const rep = String(fallback || BUTTON_HINT_FALLBACK)
  return s.replace(BUTTON_HINT_RE, rep)
}

// keyboard 转文字清单。兼容两种结构：原始 {content:{rows}} 与官方 {rows}。
// 只列「有 label 且有 data」的按钮；enter:false 的是「填前缀」类按钮，标注需补内容。
function buttonsToText(kb, limit) {
  const rows = (kb && (kb.rows || (kb.content && kb.content.rows))) || []
  const max = Number(limit) > 0 ? Number(limit) : 12
  const seen = {}
  const out = []
  for (let i = 0; i < rows.length; i++) {
    const bs = (rows[i] && rows[i].buttons) || []
    for (let j = 0; j < bs.length; j++) {
      const b = bs[j] || {}
      const label = String((b.render_data && b.render_data.label) || '').trim()
      const data = String((b.action && b.action.data) || '').trim()
      if (!label || !data) continue
      const key = label + '|' + data
      if (seen[key]) continue
      seen[key] = 1
      if (out.length >= max) break
      const needFill = !!(b.action && b.action.enter === false)
      out.push('· ' + label + ' → ' + (needFill
        ? '发送「' + data + '…」并在后面补上内容'
        : '发送「' + data + '」'))
    }
    if (out.length >= max) break
  }
  return out
}

// 频道正文统一入口：净化 → 换掉按钮引导语 → 追加指令清单（并给清单预留长度）。
function channelGuide(text, kb, max) {
  const cap = Number(max) > 0 ? Number(max) : CONTENT_MAX
  const list = buttonsToText(kb)
  // 有清单才说「发送下面的指令」；没有清单时只说「直接发指令」，绝不指向不存在的内容。
  const hint = list.length
    ? '💡 频道内不支持按钮，直接发送下面的指令即可'
    : '💡 频道内不支持按钮，直接发送指令即可'
  let s = plainize(text, cap)
  if (!s) return ''
  s = stripButtonHint(s, hint)
  if (!list.length) return s
  const block = '📋 可直接发送的指令：\n' + list.join('\n')
  const room = cap - block.length - 2
  if (room > 0 && s.length > room) s = s.slice(0, room - 1).replace(/\s+$/, '') + '…'
  return s + '\n\n' + block
}

// 把一条回复文本变成频道发送体。
// 短消息 → embed 卡片（首行当标题，其余当正文）；长消息 → 纯文本 content，
// 避免 description 被截断后用户看到半句话还得不到完整内容。
function channelCardOf(text, opts) {
  const o = opts || {}
  const plain = channelGuide(text, o.keyboard, CONTENT_MAX)
  if (!plain) return null
  const lines = plain.split('\n')
  let head = ''
  let at = -1
  for (let i = 0; i < lines.length; i++) {
    const l = String(lines[i] || '').trim()
    if (l) { head = l; at = i; break }
  }
  const body = lines.slice(at + 1).join('\n').replace(/^\n+/, '').trim()
  const tooLong = plain.length > EMBED_DESC_MAX
  // 纯文本太长、或首行本身就超标题上限（像一段话而非标题）→ 不硬套卡片
  if (tooLong || !head) {
    return { kind: 'text', content: plain }
  }
  const title = head.length > EMBED_TITLE_MAX
    ? head.slice(0, EMBED_TITLE_MAX - 1).replace(/\s+$/, '') + '…'
    : head
  const embed = { title: title }
  if (body) embed.description = body.slice(0, EMBED_DESC_MAX)
  const prompt = String(o.prompt == null ? 'BOTbuddy · 频道被动回复' : o.prompt)
  if (prompt) embed.prompt = prompt.slice(0, EMBED_PROMPT_MAX)
  return { kind: 'embed', embed: embed }
}

// 组装 sendChannelMessage 的第二个参数（官方请求体）。
// 🚨 msg_id 缺失直接返回 null：调用方必须据此**放弃发送**并如实记原因，
//    绝不允许退化成不带 msg_id 的主动消息（进审核 + 每天 20 条配额）。
function channelBodyOf(text, msgId, opts) {
  const id = String(msgId || '').trim()
  if (!id) return null
  // 频道没有 keyboard 字段，但按钮里的指令必须让用户看得见 ——
  // 由 channelCardOf → channelGuide 把按钮转成正文清单（见上方说明）。
  const card = channelCardOf(text, opts)
  if (!card) return null
  const body = { msgId: id }
  if (card.kind === 'embed') body.embed = card.embed
  else body.content = card.content
  return body
}

// 频道私信（DMS）回复体：走 content 纯文本，不走 embed。
// 🚨 2026-12-11 真机实证：私信端点虽然接受 embed，但 QQ 私信客户端把 embed 渲染成
//    「只有标题、description 空白」的白卡（用户截图：🌸 BOTbuddy — 主菜单 + 一整块空白），
//    正文一字看不见。而同样是这份文本，用 content 纯文本下发在私信里显示正常。
//    子频道（/channels/{id}/messages）的 embed 渲染正常，故只有私信这一路改纯文本。
//    msg_id 仍是被动回复的唯一凭据，缺则返回 null（绝不退化主动消息）。
function dmBodyOf(text, msgId, kb) {
  const id = String(msgId || '').trim()
  if (!id) return null
  const plain = channelGuide(text, kb, CONTENT_MAX)
  if (!plain) return null
  return { msgId: id, content: plain }
}

module.exports = {
  CHANNEL_MESSAGE_EVENTS, DIRECT_MESSAGE_EVENTS,
  isChannelMessageEvent, isDirectMessageEvent, channelIdsOf, cleanChannelContent, plainize,
  addressedToBot, channelCardOf, channelBodyOf, dmBodyOf,
  channelGuide, buttonsToText, stripButtonHint, BUTTON_HINT_FALLBACK,
  mediaKindOf, mediaListOf, quoteOf, MEDIA_LIST_MAX,
  EMBED_TITLE_MAX, EMBED_DESC_MAX, CONTENT_MAX
}
