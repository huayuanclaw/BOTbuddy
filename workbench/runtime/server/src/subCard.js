// 订阅动态推送「Markdown 卡片」构造器（桌面端）
//
// 🚨 2026-11-07：桌面端原先 renderCard() 拼的是一串 `[标题](url)` 裸链接，且 deliver()
//    用 sendGroupMessage(id, text) 以 **msg_type=0 纯文本**发出 ⇒ QQ 里 `**` 不渲染、
//    链接被客户端自动染色成一长串蓝色 URL，与小程序里「封面 + 标题 + 时间 + ▶打开视频按钮」
//    的卡片完全不是一回事。这里逐字对齐小程序云端 `cloudfunctions/qq-bot-api/index.js`
//    的 _subBrand / _subKindVerb / _subCard / _subCardMulti / _imgMd / _coverMd 契约，
//    桌面端只负责把同一份卡片用 msg_type=2 发出去（外发在 qqClient.js）。
//
// 契约要点（改动前先回看小程序，别在这里自创文案）：
//   ① 头部：`**📺 {name} 更新了新视频**`（动词按 kind / 源类型变化）；
//   ② 封面：`![封面 #Wpx #Hpx](https://...)`，**必须带显式尺寸**，否则手机端 0 尺寸消失；
//   ③ 正文：`**{title}**` + `🕒 MM-DD HH:mm · {kind}  🔥刚刚更新`（30 分钟内）；
//   ④ 链接**只走键盘按钮**，正文绝不出现裸 URL（否则又变回截图里那一长串蓝链）；
//   ⑤ 三级降级：带图卡片 → 无图卡片 → 纯文本（由 deliver 执行，本模块备齐三份内容）。
//   ⑥ 键盘只能挂 Markdown（msg_type=2），无有效 URL 时绝不挂死按钮。

const http = require('http')
const https = require('https')

const MAX_ITEMS = 8                 // 与小程序 SUB_AGG_MAX / 桌面 AGG_MAX 同口径
const FRESH_WINDOW_MS = 30 * 60 * 1000
const COVER_FALLBACK_SIZE = { bilibili: [480, 300], weibo: [480, 300], web: [480, 300], song: [300, 300] }
const COVER_IMG_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'

// ── 三种源的「图标 / 缺省名 / 按钮文案」集中一处（与云端 _subBrand 逐字一致）──
function brand(type) {
  const isMp = type === 'wechatMp'
  const isWb = type === 'weibo'
  return {
    isMp: isMp,
    isWeibo: isWb,
    icon: isMp ? '📢 ' : (isWb ? '🧣 ' : '📺 '),
    defName: isMp ? '公众号' : (isWb ? '微博博主' : 'B站UP主'),
    defKind: isMp ? '文章' : (isWb ? '微博' : '视频'),
    openOne: isMp ? '▶ 查看全文' : (isWb ? '▶ 查看微博' : '▶ 打开视频'),
    openMany: isMp ? '▶ 查看最新文章' : (isWb ? '▶ 查看最新微博' : '▶ 查看最新视频'),
  }
}

// 按 kind 生成「人话动词」（云端 _subKindVerb）
function kindVerb(kind, isBili) {
  const k = String(kind || '')
  if (k.indexOf('视频') >= 0) return isBili ? '更新了新视频' : '发了新视频'
  if (k.indexOf('专栏') >= 0) return '发布了新专栏'
  if (k.indexOf('文章') >= 0 || k.indexOf('图文') >= 0) return '发布了新文章'
  if (k.indexOf('动态') >= 0) return '发布了新动态'
  if (k.indexOf('微博') >= 0 || k.indexOf('blog') >= 0) return '发了新微博'
  return isBili ? '更新了' : '发了新内容'
}

// 标题里的 * _ ` [ ] ( ) 会破坏卡片语法（云端实测会让整条发送失败）
function mdSafe(s) {
  return String(s == null ? '' : s).replace(/[*_`\[\]()]/g, ' ').replace(/\s+/g, ' ').trim()
}
function timeText(ms) {
  const d = new Date(Number(ms) || 0)
  if (isNaN(d.getTime())) return ''
  const p = function (n) { return String(n).padStart(2, '0') }
  return (d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
}
function isHttpUrl(s) { return /^https?:\/\/[^\s]+$/i.test(String(s || '').trim()) }

// ── 封面片段（云端 _imgMd / _imgMdOk）──
function imgMd(url, alt, w, h) {
  let u = String(url || '').trim()
  if (u.indexOf('//') === 0) u = 'https:' + u
  else if (u.indexOf('http://') === 0) u = 'https://' + u.slice(7)
  if (!/^https?:\/\/[^\s)]+$/i.test(u)) return ''
  const W = Math.round(Number(w) || 0), H = Math.round(Number(h) || 0)
  const size = (W > 0 && H > 0) ? (' #' + W + 'px #' + H + 'px') : ''
  return '![' + (alt || '封面') + size + '](' + u + ')'
}
// 只收「单个、单行、带显式尺寸、https」的片段；宁可无图也绝不产出残缺 markdown
function imgMdOk(img) {
  const s = String(img || '').trim()
  if (!s || s.indexOf('\n') >= 0) return ''
  return /^!\[[^\]\n]*?#\s*\d+px\s*#\s*\d+px\]\(https:\/\/[^\s)\n]+\)$/.test(s) ? s : ''
}

// 从图片头解析真实宽高（零依赖，JPEG/PNG/GIF/WebP）；解不出返回 null
function imgSizeOf(buf) {
  if (!buf || buf.length < 16) return null
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) {
    return [buf.readUInt32BE(16), buf.readUInt32BE(20)]
  }
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) {
    return [buf.readUInt16LE(6), buf.readUInt16LE(8)]
  }
  if (buf.length >= 30 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') {
    const fmt = buf.toString('latin1', 12, 16)
    if (fmt === 'VP8 ') return [buf.readUInt16LE(26) & 0x3FFF, buf.readUInt16LE(28) & 0x3FFF]
    if (fmt === 'VP8L') { const b = buf.readUInt32LE(21); return [(b & 0x3FFF) + 1, ((b >> 14) & 0x3FFF) + 1] }
    if (fmt === 'VP8X') return [buf.readUIntLE(24, 3) + 1, buf.readUIntLE(27, 3) + 1]
    return null
  }
  if (buf[0] === 0xFF && buf[1] === 0xD8) {
    let i = 2
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xFF) { i++; continue }
      const m = buf[i + 1]
      if (m === 0xFF) { i++; continue }
      if (m === 0x01 || (m >= 0xD0 && m <= 0xD9)) { i += 2; continue }
      if (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC) {
        return [buf.readUInt16BE(i + 7), buf.readUInt16BE(i + 5)]
      }
      const seg = buf.readUInt16BE(i + 2)
      if (seg < 2) break
      i += 2 + seg
    }
    return null
  }
  return null
}

// 取图片前 64KB（Range + 短超时 + 硬上限）；任何失败返回 null，绝不抛
function imgHead(url, timeoutMs) {
  return new Promise(function (resolve) {
    let u
    try { u = new URL(url) } catch (e) { return resolve(null) }
    const mod = (u.protocol === 'http:') ? http : https
    let done = false
    const finish = function (b) { if (done) return; done = true; try { req.destroy() } catch (e) {}; resolve(b) }
    const req = mod.request({
      method: 'GET', hostname: u.hostname, port: u.port || undefined, path: u.pathname + u.search,
      headers: { 'User-Agent': COVER_IMG_UA, Range: 'bytes=0-65535' },
      timeout: timeoutMs || 2500,
    }, function (res) {
      if (res.statusCode >= 400) { res.resume(); return finish(null) }
      const chunks = []
      let n = 0
      res.on('data', function (c) { chunks.push(c); n += c.length; if (n >= 65536) finish(Buffer.concat(chunks)) })
      res.on('end', function () { finish(Buffer.concat(chunks)) })
      res.on('error', function () { finish(null) })
    })
    req.on('timeout', function () { finish(null) })
    req.on('error', function () { finish(null) })
    req.end()
  })
}

// 尺寸缓存：一轮推送里同一封面被多个目标共享，只付一次探测；上限 300 防无界增长
const sizeCache = Object.create(null)
let sizeCacheN = 0
function resetSizeCache() {
  for (const k in sizeCache) delete sizeCache[k]
  sizeCacheN = 0
}
// 异步解析封面真实尺寸 → 带尺寸的 markdown 片段。预算不足 400ms 不联网、不写缓存。
async function coverMdOf(url, alt, kind, budgetMs) {
  let u = String(url || '').trim()
  if (u.indexOf('//') === 0) u = 'https:' + u
  else if (u.indexOf('http://') === 0) u = 'https://' + u.slice(7)
  if (!/^https?:\/\/[^\s)]+$/i.test(u)) return ''
  const def = COVER_FALLBACK_SIZE[kind] || [480, 300]
  const wait = Math.min(2500, Number(budgetMs) || 2500)
  let dim = sizeCache[u]
  if (dim === undefined) {
    if (wait < 400) return imgMd(u, alt, def[0], def[1])
    dim = null
    try { const b = await imgHead(u, wait); if (b) dim = imgSizeOf(b) } catch (e) { dim = null }
    if (sizeCacheN >= 300) resetSizeCache()
    sizeCache[u] = dim
    sizeCacheN++
  }
  return imgMd(u, alt, (dim && dim[0]) || def[0], (dim && dim[1]) || def[1])
}

// ── 键盘：链接只走按钮，正文无裸 URL（云端 _subCard / _subCardMulti 同款结构）──
function openKeyboard(label, url) {
  if (!isHttpUrl(url)) return null
  return {
    content: {
      rows: [{
        buttons: [{
          id: 'sub_open',
          render_data: { label: label, visited_label: label, style: 1 },
          action: { type: 0, permission: { type: 2 }, data: String(url).trim(), unsupport_tips: '请更新QQ版本以使用此功能' },
        }],
      }],
    },
  }
}

// 定时内容推送的「通用图文卡」：与订阅动态卡片同款版式（头行 / 封面 / 粗体正文 /
// 时间行 / 键盘按钮），但头部文案由内容源如实给出，不套用「某某更新了新视频」的订阅语义。
// 链接只走键盘按钮 —— 正文出现裸 URL 会被 QQ 客户端染成一整条蓝色长链（旧形态）。
// 单聊接口不支持 keyboard ⇒ 另备一份把链接写成 markdown 超链接的 c2cMarkdown。
// bullets 可选：新闻速递这类「一次推多条」的源用得上，否则卡片只显示第一条会丢内容；
// 所有下发形态（带封面 / 无封面 / 单聊 / 纯文本）共用同一份条目，绝不各写一套排版。
function cardGeneric(o) {
  const x = o || {}
  const head = mdSafe(x.head || '').slice(0, 60)
  const title = mdSafe(x.title || '').slice(0, 80) || '（无标题）'
  const cover = imgMdOk(x.coverMd)
  const meta = mdSafe(x.meta || '').slice(0, 40)
  const url = isHttpUrl(x.url) ? String(x.url).trim() : ''
  const label = String(x.buttonLabel || '▶ 查看内容').slice(0, 20)
  const bullets = (Array.isArray(x.bullets) ? x.bullets : [])
    .map(function (s) { return mdSafe(String(s || '')).slice(0, 80) }).filter(Boolean).slice(0, 10)
  const listMd = bullets.length > 1 ? ('\n' + bullets.map(function (s, i) { return (i + 1) + '. ' + s }).join('\n')) : ''
  // 详细正文：cardGeneric 原本只有 head / title / bullets / meta，
  // 于是每日早报 8 个模块现抓的正文全被丢掉，群里只剩「☀️ 早安，今日早报」这一行（用户截图）。
  // detail 只收纯文本行，逐行 mdSafe（*_`[]() 会破坏卡片语法），总量封顶 900：
  // 已验证能真发出的新闻卡（10 条 × 80 字 + 头行/时间行）也是这个量级；再长官方容易拒收，
  // 一拒收就退成无图纯文本，用户要的「图片卡片」又没了。超出就整行丢掉，不截半句。
  const detailLines = String(x.detail || '').split(/\r?\n/).map(function (s) { return mdSafe(s) }).filter(Boolean)
  const detailOut = []
  let detailLen = 0
  for (const line of detailLines) {
    if (detailLen + line.length + 1 > 900) break
    detailOut.push(line)
    detailLen += line.length + 1
  }
  const detailMd = detailOut.length ? ('\n' + detailOut.join('\n')) : ''
  const body = '**' + title + '**' + listMd + detailMd + (meta ? ('\n🕒 ' + meta) : '')
  const main = (head ? head + '\n' : '') + (cover ? cover + '\n' : '') + body
  const fallback = (head ? head + '\n' : '') + body
  const linkMd = url ? ('\n[' + label + '](' + url + ')') : ''
  return {
    head: head, title: title, meta: meta, cover: cover, url: url,
    bullets: bullets, buttonLabel: url ? label : '',
    markdown: main,
    fallbackMarkdown: cover ? fallback : '',
    c2cMarkdown: main + linkMd,
    c2cFallbackMarkdown: fallback + linkMd,
    keyboard: url ? openKeyboard(label, url) : null,
    plain: head + '\n' + title + listMd + detailMd + (meta ? ('\n🕒 ' + meta) : '') + (url ? ('\n' + url) : ''),
    hasCover: !!cover,
    detail: detailOut.join('\n'),
    detailLines: detailOut.length,
  }
}

// 单条更新卡片
function cardOne(type, name, item, coverMd) {
  const b = brand(type)
  const isBili = !b.isWeibo && !b.isMp
  const label = mdSafe(name) || b.defName
  const it = item || {}
  const kind = it.kind || b.defKind
  const head = '**' + b.icon + label + ' ' + kindVerb(kind, isBili) + '**'
  const title = mdSafe(String(it.title || '')).slice(0, 80)
  // 摘要（可选）：只认 excerpt 这一个字段名，订阅推送的 item 没有它 ⇒ 既有版式零变化。
  // 微信文章卡片靠它把「简要内容」放进正文（此前只渲染标题 + 时间，摘要被完全丢掉）。
  const excerpt = mdSafe(String(it.excerpt || '')).slice(0, 90)
  const cover = imgMdOk(coverMd)
  const t = it.ts ? timeText(it.ts) : ''
  const fresh = it.ts && (Date.now() - it.ts) < FRESH_WINDOW_MS
  const body = '**' + (title || '（无标题）') + '**'
    + (excerpt ? '\n' + excerpt : '')
    + '\n🕒 ' + (t ? (t + ' · ') : '') + kind + (fresh ? '  🔥刚刚更新' : '')
  const url = String(it.url || '')
  const keyboard = openKeyboard(b.openOne, url)
  const main = head + (cover ? '\n' + cover : '') + '\n' + body
  const fallback = head + '\n' + body
  // 🚨 单聊不认 keyboard ⇒ 必须另备带 markdown 超链接的版本，否则私聊订阅推送
  //    只有「封面 + 标题 + 时间」，用户看不到任何可点按钮（与关键词推送不一致）。
  //    fail-closed：无有效 http(s) url 时绝不挂死链，与 openKeyboard 同判据。
  const linkMd = isHttpUrl(url) ? ('\n[' + b.openOne + '](' + url.trim() + ')') : ''
  return {
    markdown: main,
    fallbackMarkdown: cover ? fallback : '',   // 无图时不必重复试第二级
    keyboard: keyboard,
    c2cMarkdown: main + linkMd,
    c2cFallbackMarkdown: fallback + linkMd,
    plain: b.icon + label + ' ' + kindVerb(kind, isBili) + '\n' + (title || '') + (excerpt ? ('\n' + excerpt) : '') + (isHttpUrl(url) ? ('\n' + url) : ''),
    shown: 1,
    hasCover: !!cover,
  }
}

// 同 UP 主短时多更聚合卡片
function cardMulti(type, name, items, coverMd) {
  const b = brand(type)
  const label = mdSafe(name) || b.defName
  const all = Array.isArray(items) ? items.filter(Boolean) : []
  const n = all.length
  const unit = b.isMp ? '篇' : '条'
  const lines = ['**' + b.icon + label + ' 一口气更新了 ' + n + ' ' + unit + '**', '']
  all.slice(0, MAX_ITEMS).forEach(function (it, i) {
    const t = mdSafe(String(it.title || '（无标题）')).slice(0, 60)
    const tt = it.ts ? timeText(it.ts) : ''
    const k = it.kind || b.defKind
    lines.push((i + 1) + '. ' + t + (tt ? ('  · ' + tt) : '') + '  (' + k + ')')
  })
  if (n > MAX_ITEMS) lines.push('… 还有 ' + (n - MAX_ITEMS) + ' ' + unit)
  const newest = all[0] || {}
  const url = String(newest.url || '')
  const keyboard = openKeyboard(b.openMany, url)
  const cover = imgMdOk(coverMd)
  const body = lines.join('\n')
  const main = (cover ? cover + '\n' : '') + body
  // 聚合卡同样要能在单聊里点开最新一条（私聊不认 keyboard，链接走 markdown）。
  const linkMd = isHttpUrl(url) ? ('\n[' + b.openMany + '](' + url.trim() + ')') : ''
  return {
    markdown: main,
    fallbackMarkdown: cover ? body : '',
    keyboard: keyboard,
    c2cMarkdown: main + linkMd,
    c2cFallbackMarkdown: body + linkMd,
    plain: label + ' 一口气更新了 ' + n + ' ' + unit + '\n' +
      all.slice(0, 3).map(function (it) { return String(it.title || '') }).join('\n') +
      (isHttpUrl(url) ? ('\n' + url) : ''),
    shown: Math.min(n, MAX_ITEMS),
    hasCover: !!cover,
  }
}

// 统一出口：预览与到点推送必须走同一个构造器（绝不另写一份排版）。
// opts.coverMd 可直接注入已解析片段（守卫 / 无网络环境用）；opts.probe === false 时
// 不联网、直接按源类型的缺省尺寸出图，绝不因封面探测拖垮整轮推送。
async function buildCard(type, name, items, opts) {
  const o = opts || {}
  // 🚨 不在这里 slice(0, MAX_ITEMS)：云端 _subCardMulti 自己按 SUB_AGG_MAX 罗列，
  //    但「一口气更新了 N 条」的 N 必须是**真实新增条数**。提前截断会把 10 条写成 8 条。
  const arr = Array.isArray(items) ? items.filter(Boolean) : []
  if (!arr.length) return cardOne(type, name, {}, '')
  const kind = type === 'wechatMp' ? 'web' : (type === 'weibo' ? 'weibo' : 'bilibili')
  let coverMd = ''
  if (Object.prototype.hasOwnProperty.call(o, 'coverMd')) {
    coverMd = imgMdOk(o.coverMd)
  } else if (o.probe === false) {
    const def = COVER_FALLBACK_SIZE[kind] || [480, 300]
    coverMd = imgMd(arr[0].cover, '封面', def[0], def[1])
  } else {
    try { coverMd = imgMdOk(await coverMdOf(arr[0].cover, '封面', kind, 2500)) } catch (e) { coverMd = '' }
  }
  return arr.length === 1
    ? cardOne(type, name, arr[0], coverMd)
    : cardMulti(type, name, arr, coverMd)
}

module.exports = {
  MAX_ITEMS, FRESH_WINDOW_MS, COVER_FALLBACK_SIZE,
  brand, kindVerb, mdSafe, timeText, isHttpUrl,
  imgMd, imgMdOk, imgSizeOf, coverMdOf, resetSizeCache,
  openKeyboard, cardOne, cardMulti, cardGeneric, buildCard,
}
