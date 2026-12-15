// media/* + music/* actions：富媒体页核心切片（P2）
// 契约对齐 cloudfunctions/qq-bot-api/index.js handleMedia* 系列：
//   media/search          → { type, keyword, page, list, sources, count, hasMore, canDirectSend, note }
//   media/send_url        → { file_uuid, file_info, ttl }
//   media/upload_rich     → { file_uuid, file_info }
//   media/send_bili_video → { message_id, bvid }
//   media/send_fileinfo   → { message_id }
//   music/get_url         → { url, songId, source }
// 网上搜索：图片接 360 + Bing CN，视频接 B 站（只给观看页；直链需 Referer，见 BILI_VIDEO_NOTE），音频接 web-music-api。
// 任一外部源可达即用真实结果；全部不可达（无外网 / 依赖未装）才降级回演示数据并明确标注，
// 绝不把演示图当真图发出去。
const qq = require('../qqClient')
const { mediaPreviewOf, richLabelOf } = require('../mediaPreview')

// ── 演示搜索结果（离线降级用，结构与真实 media/search 一致）──
const MOCK_MEDIA = {
  image: [
    { url: 'https://picsum.photos/seed/garden1/640/400', thumb: 'https://picsum.photos/seed/garden1/160/100', title: '花园晨光', source: '360' },
    { url: 'https://picsum.photos/seed/garden2/640/400', thumb: 'https://picsum.photos/seed/garden2/160/100', title: '月季特写', source: 'bing' },
    { url: 'https://picsum.photos/seed/garden3/640/400', thumb: 'https://picsum.photos/seed/garden3/160/100', title: '多肉组合', source: '360' }
  ],
  video: [
    { url: 'https://www.bilibili.com/video/BV1xx411c7mD', title: '家庭养花入门 · 十分钟讲透浇水', cover: 'https://picsum.photos/seed/video1/320/180', bvid: 'BV1xx411c7mD', duration: 624, durationText: '10:24', source: 'bilibili' },
    { url: 'https://www.bilibili.com/video/BV1yy411c7mE', title: '月季修剪实操', cover: 'https://picsum.photos/seed/video2/320/180', bvid: 'BV1yy411c7mE', duration: 378, durationText: '06:18', source: 'bilibili' }
  ],
  audio: [
    { url: 'https://example.invalid/mock_song_1.mp3', title: '花好月圆', artist: '演示歌手', songId: 's_1', duration: 214, source: 'netease' },
    { url: 'https://example.invalid/mock_song_2.mp3', title: '春日序曲', artist: '演示歌手', songId: 's_2', duration: 186, source: 'kuwo' }
  ]
}

// ── 网络工具 ──
const MEDIA_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'
const BILI_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'
const BILI_REF = 'https://www.bilibili.com/'
/**
 * 视频搜索只能给「观看页」的原因（2026-12-09 实测，不是推测）：
 *   playurl 解析出来的 mp4 直链在 *.bilivideo.com 上必须带 Referer: https://www.bilibili.com/，
 *   同一个 URL 三种请求头实测 —— 带 Referer 206 / 不带 Referer 403 / 什么都不带 403。
 *   而 QQ 官方服务器按 URL 取流时不会带这个 Referer ⇒ 直链发过去必定 403。
 * 所以这里不做「解析直链自动发送」的假动作，只把链接交到用户手上。
 */
const BILI_VIDEO_NOTE = 'B 站结果是观看页；其视频直链必须带 Referer(bilibili.com) 才给数据（实测无 Referer 一律 403），QQ 服务器取流必失败 ⇒ 点标题打开网页，或粘贴其它站点可直取的 mp4/mov 到「直链」'
const MEDIA_IMG_EXTS = ['jpg', 'jpeg', 'png', 'gif', 'webp']
const FETCH_TIMEOUT = 8000

function _ext(u) {
  if (!u) return ''
  const p = String(u).split('?')[0].split('#')[0]
  const m = p.match(/\.([a-zA-Z0-9]{1,6})$/)
  return m ? m[1].toLowerCase() : ''
}
function _decodeEnt(s) {
  return String(s).replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
}
// 从 Bing 异步结果里抓 m="({...})" 的 JSON 块（图片/视频结果都是这个结构）
function _pickBingBlocks(html, limit) {
  const out = []
  if (!html) return out
  const re = /m="([^"]{20,4000})"/g
  let m
  while ((m = re.exec(html)) && out.length < (limit || 60)) {
    try { out.push(JSON.parse(_decodeEnt(m[1]))) } catch (_) { /* 非 JSON 块，跳过 */ }
  }
  return out
}
async function _getJson(url, headers) {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(FETCH_TIMEOUT) })
  if (!res.ok) return null
  return res.json().catch(() => null)
}
async function _getText(url, headers) {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(FETCH_TIMEOUT), redirect: 'follow' })
  if (!res.ok) return ''
  return res.text().catch(() => '')
}

// ── 图片：360（主源）──
async function _searchImage360(keyword, page, per) {
  const pn = Math.max(0, (page - 1) * per)
  const url = 'https://image.so.com/j?q=' + encodeURIComponent(keyword) +
    '&src=srp&correct=' + encodeURIComponent(keyword) + '&sn=' + pn + '&pn=' + per
  const j = await _getJson(url, { 'User-Agent': MEDIA_UA, Referer: 'https://image.so.com/' })
  const list = []
  const used = new Set()
  if (j && Array.isArray(j.list)) {
    for (const x of j.list) {
      const u = x.img || ''
      if (!u || !/^https?:\/\//.test(u) || used.has(u)) continue
      if (MEDIA_IMG_EXTS.indexOf(_ext(u)) < 0) continue
      used.add(u)
      list.push({ title: x.title || keyword, url: u, thumb: x.thumb || x.img || '', pageUrl: x.link || '', source: '360', sendable: true })
    }
  }
  return list
}
// ── 图片：Bing CN（备源）──
async function _searchBingImages(keyword, page, per) {
  const pn = Math.max(0, (page - 1) * per)
  const url = 'https://cn.bing.com/images/async?q=' + encodeURIComponent(keyword) +
    '&first=' + (pn + 1) + '&count=' + per + '&mmasync=1'
  const html = await _getText(url, {
    'User-Agent': MEDIA_UA, Referer: 'https://cn.bing.com/images/search?q=' + encodeURIComponent(keyword)
  })
  const list = []
  const used = new Set()
  for (const o of _pickBingBlocks(html, per)) {
    const u = o.murl || ''
    if (!u || used.has(u)) continue
    if (MEDIA_IMG_EXTS.indexOf(_ext(u)) < 0) continue
    used.add(u)
    list.push({ title: o.t || keyword, url: u, thumb: o.turl || u, pageUrl: o.purl || '', source: 'bing', sendable: true })
  }
  return list
}

// ── 图片可用性探测（发之前先确认「QQ 服务器真能取到」）──
/**
 * 为什么必须探：官方富媒体是「按 URL 现取现发」，取不到只回一条
 * `40093007 富媒体文件下载失败`，前端完全看不出是哪张图坏了。
 * 实测 360 的结果里 24 条有 16 条已经失效（404 / 200 但 Content-Type 是 octet-stream / 空），
 * 用户点十次会失败十次 —— 所以在发之前、以及在搜索返回前都探一遍。
 *
 * 判据（缺一不可）：
 *   ① 状态 2xx；② Content-Type 是 image/*；③ 头 12 字节是真实图片魔数。
 * 只拿 12 字节（Range），大图不整包下载。
 */
function _magicOf(buf) {
  const b = buf || Buffer.alloc(0)
  if (b.length < 4) return ''
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg'
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png'
  if (b.slice(0, 3).toString('ascii') === 'GIF') return 'gif'
  if (b.length >= 12 && b.slice(8, 12).toString('ascii') === 'WEBP') return 'webp'
  if (b[0] === 0x42 && b[1] === 0x4d) return 'bmp'
  return ''
}
async function _readHead(res, n) {
  if (!res.body || typeof res.body.getReader !== 'function') {
    const all = Buffer.from(await res.arrayBuffer().catch(() => new ArrayBuffer(0)))
    return all.slice(0, n)
  }
  const reader = res.body.getReader()
  try {
    const first = await reader.read()
    return Buffer.from((first && first.value) || new Uint8Array(0)).slice(0, n)
  } finally { try { await reader.cancel() } catch (_) { /* 已关闭 */ } }
}
/** 探一次（单 URL，不升级协议） */
async function _probeOnce(url, timeoutMs) {
  const u = String(url || '').trim()
  if (!/^https?:\/\//.test(u)) return { ok: false, why: '不是 http(s) 链接' }
  let r
  try {
    r = await fetch(u, {
      method: 'GET', redirect: 'follow',
      headers: { 'User-Agent': MEDIA_UA, Range: 'bytes=0-11', Accept: 'image/*,*/*;q=0.8' },
      signal: AbortSignal.timeout(Math.max(1500, Number(timeoutMs) || 4500))
    })
  } catch (e) {
    return { ok: false, why: '取不到（' + String((e && e.message) || e) + '）' }
  }
  const ct = String(r.headers.get('content-type') || '').toLowerCase()
  const head = await _readHead(r, 12)
  if (!(r.status >= 200 && r.status < 300)) return { ok: false, why: 'HTTP ' + r.status }
  if (ct.indexOf('image/') !== 0) {
    // 有些老图床给 `application/octet-stream`（甚至是空）但内容是 JPEG。
    // 浏览器能显示，可 QQ 侧是按 URL 去下载再判类型的 —— 这类正是 40093007 的高发区，
    // 实测占 360 结果的近一半，所以这里一律判不可发，宁可少给几张。
    return { ok: false, why: 'Content-Type 不是图片（' + (ct || '空') + '）' }
  }
  const m = _magicOf(head)
  if (!m) return { ok: false, why: '内容不是图片（Content-Type 说是 ' + ct + '）' }
  // 真实大小：支持 Range 时在 Content-Range 里，不支持时就是 Content-Length
  let size = Number(r.headers.get('content-length') || 0)
  const cr = String(r.headers.get('content-range') || '')
  const mm = cr.match(/\/(\d+)\s*$/)
  if (mm) size = Number(mm[1]) || size
  return { ok: true, why: '', type: m, size: size, weak: false }
}
/**
 * 探一个 URL 能不能被「别人」取到；http 明文先按原样探，失败再升 https 试一次
 * （官方服务器对明文协议不保证放行，很多图床也只给 https 放行）。
 * 返回的 url 是最终确认可用的那个，调用方必须用它去发，不要再用原始串。
 */
async function _probeImage(url, timeoutMs) {
  const u = String(url || '').trim()
  // 明文 http 优先升 https 再探：QQ 侧下载对协议更保守，不少图床对 http 也有额外拦截。
  // 升上去能用就用 https（更稳），升不上去再退回原串（http 官方也支持，只是风险高一点）。
  if (/^http:\/\//i.test(u)) {
    const up = u.replace(/^http:\/\//i, 'https://')
    const s2 = await _probeOnce(up, timeoutMs)
    if (s2.ok) return Object.assign({ url: up }, s2, { upgraded: true })
  }
  const first = await _probeOnce(u, timeoutMs)
  return Object.assign({ url: u }, first)
}
/** 并发探测前 limit 条，超出预算的一律当「可用」（宁可放过，也不因慢站点误杀） */
async function _probeImages(items, limit, concurrency, budgetMs) {
  const head = items.slice(0, limit)
  const rest = items.slice(limit)
  const verdict = new Array(head.length)
  const deadline = Date.now() + budgetMs
  let cursor = 0
  async function worker() {
    while (cursor < head.length) {
      const k = cursor++
      if (Date.now() > deadline) { verdict[k] = { ok: true, why: '', type: '', size: 0, weak: true }; continue }
      verdict[k] = await _probeImage(head[k].url, Math.max(1500, deadline - Date.now()))
    }
  }
  const n = Math.max(1, Math.min(concurrency, head.length))
  await Promise.all(Array.from({ length: n }, worker))
  const kept = []
  for (let k = 0; k < head.length; k++) {
    const v = verdict[k]
    if (!v || !v.ok) continue
    let it = head[k]
    // 探测时可能把 http 明文升成了 https，发出去必须用确认可用的那一条
    if (v.url && v.url !== it.url) it = Object.assign({}, it, { url: v.url })
    kept.push(it)
  }
  return { list: kept.concat(rest), checked: head.length, dropped: head.length - kept.length }
}

/** 单张图「取回本地」的体积上限：官方单聊二进制直传 5MB，base64 膨胀 4/3，留点余量 */
const GRAB_IMAGE_MAX = 4 * 1024 * 1024

/**
 * 把网图取回本地，转 base64 交给上层用 file_data 发送。
 *
 * 这是 40093007 的**根治手段**：官方富媒体 url 模式是「QQ 服务器自己下载」，
 * 图床对它的 UA/Referer/协议有任何挑剔都会失败，而我们在本地下载完全可控。
 * 代价是 base64 体积涨 4/3，所以设了 4MB 上限（超了明确拒绝，不硬塞）。
 */
async function _grabImage(url, maxBytes) {
  const cap = Number(maxBytes) || GRAB_IMAGE_MAX
  const probe = await _probeImage(url, 6000)
  if (!probe.ok) return { ok: false, error: '这张图现在取不到：' + probe.why }
  const realUrl = probe.url || url
  let res
  try {
    res = await fetch(realUrl, {
      headers: { 'User-Agent': MEDIA_UA, Accept: 'image/*,*/*;q=0.8' },
      redirect: 'follow', signal: AbortSignal.timeout(15000)
    })
  } catch (e) {
    return { ok: false, error: '下载失败：' + String((e && e.message) || e) }
  }
  if (!res.ok) return { ok: false, error: '下载失败：HTTP ' + res.status }
  const declared = Number(res.headers.get('content-length') || 0)
  if (declared && declared > cap) {
    return { ok: false, error: '这张图 ' + (declared / 1048576).toFixed(1) + 'MB，超过 ' + (cap / 1048576).toFixed(0) + 'MB 的直传上限，换一张小图' }
  }
  const buf = Buffer.from(await res.arrayBuffer())
  if (!buf.length) return { ok: false, error: '下载到 0 字节（图源返回空）' }
  if (buf.length > cap) {
    return { ok: false, error: '这张图 ' + (buf.length / 1048576).toFixed(1) + 'MB，超过 ' + (cap / 1048576).toFixed(0) + 'MB 的直传上限，换一张小图' }
  }
  const type = _magicOf(buf.slice(0, 12))
  if (!type) return { ok: false, error: '下载到的内容不是图片（可能是错误页）' }
  return {
    ok: true, fileData: buf.toString('base64'), size: buf.length, type: type,
    url: realUrl, mime: type === 'jpeg' ? 'image/jpeg' : 'image/' + type
  }
}

// ── 视频：B 站（只给观看页；其直链带 Referer 校验，见 BILI_VIDEO_NOTE）──
async function _biliCookie() {
  try {
    const res = await fetch(BILI_REF, { headers: { 'User-Agent': BILI_UA, Referer: BILI_REF }, signal: AbortSignal.timeout(5000) })
    const cookies = (res.headers && res.headers.getSetCookie && res.headers.getSetCookie()) || []
    const joined = cookies.join('; ')
    const m = joined.match(/buvid3=([^;]+)/)
    if (m) return 'buvid3=' + m[1]
    const body = await res.text().catch(() => '')
    const m2 = body.match(/buvid3["']?\s*[:=]\s*["']?([A-Za-z0-9]+)/)
    if (m2) return 'buvid3=' + m2[1]
  } catch (_) { /* 取不到 cookie 就免 cookie 重试，B 站可能 412，由上层 catch 兜底 */ }
  return ''
}
function _biliDurSec(v) {
  const s = String(v == null ? '' : v).trim()
  if (!s) return 0
  const p = s.split(':').map(function (x) { return Number(x) || 0 })
  if (p.length >= 3) return p[0] * 3600 + p[1] * 60 + p[2]
  if (p.length === 2) {
    if (p[0] > 600 && p[1] < 10) return p[0]     // 「秒:毫秒」误判成「分:秒」会得到 28 小时
    return p[0] * 60 + p[1]
  }
  return p[0]
}
function _biliDurText(sec) {
  const s = Math.max(0, Number(sec) || 0)
  if (!s) return ''
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), q = Math.floor(s % 60)
  return (h ? h + ':' + String(m).padStart(2, '0') : String(m)) + ':' + String(q).padStart(2, '0')
}
async function _searchBiliVideo(keyword, page) {
  const ck = await _biliCookie().catch(function () { return '' })
  const q = 'search_type=video&keyword=' + encodeURIComponent(keyword) + '&page=' + page + '&page_size=20'
  const j = await _getJson('https://api.bilibili.com/x/web-interface/search/type?' + q, {
    'User-Agent': BILI_UA, Referer: BILI_REF, Accept: 'application/json, text/plain, */*', 'Accept-Language': 'zh-CN,zh;q=0.9',
    ...(ck ? { Cookie: ck } : {})
  })
  if (!j || j.code !== 0) return []
  const arr = (j.data && j.data.result) || []
  const out = []
  const used = new Set()
  for (const x of arr) {
    const m = String(x.bvid || '').match(/BV[0-9A-Za-z]{10}/)
    const bvid = m ? m[0] : ''
    if (!bvid || used.has(bvid)) continue
    used.add(bvid)
    const sec = _biliDurSec(x.duration)
    const pic = String(x.pic || '')
    out.push({
      title: String(x.title || '').replace(/<[^>]+>/g, ''),   // 搜索标题含 <em> 高亮，剥掉
      url: 'https://www.bilibili.com/video/' + bvid,           // 回填用观看页；真实直链按 bvid 发送时再解析
      bvid: bvid,
      thumb: pic.indexOf('//') === 0 ? 'https:' + pic : pic,
      pageUrl: 'https://www.bilibili.com/video/' + bvid,
      duration: sec, durationText: _biliDurText(sec),
      author: String(x.author || ''),
      source: 'bilibili', sendable: false,   // 只有观看页：直链带 Referer 校验，发不出去（见 BILI_VIDEO_NOTE）
    })
  }
  return out
}

// ── 音频：web-music-api（netease/kuwo/migu；ESM，运行时动态 import）──
let _wmaCache = null
let _wmaTried = false
async function _getMusicApi() {
  if (_wmaTried) return _wmaCache
  _wmaTried = true
  const fetchImpl = (typeof globalThis.fetch === 'function') ? globalThis.fetch : null
  if (!fetchImpl) return null
  try {
    const mod = await import('web-music-api')
    _wmaCache = mod.createMusicApi(fetchImpl)
  } catch (_) { _wmaCache = null }
  return _wmaCache
}
// 音频源封面归一化：// 与 http 都升成 https（subCard.imgMd 只收 https，否则手机端 0 尺寸）。
function normCover(u) {
  const s = String(u == null ? '' : u).trim()
  if (s.indexOf('//') === 0) return 'https:' + s
  if (/^http:\/\//i.test(s)) return 'https://' + s.slice(7)
  return /^https:\/\//i.test(s) ? s : ''
}
// 酷我同一首歌常出现「原唱条目无封面、Live/同名版有封面」（实测「麒麟 - 早安」）。
// 只在歌手相同、歌名去括号/空白后相同时借用同批次真实封面；跨歌手或不同曲目一律不借，
// 借用失败就留空让下游出无图卡，绝不编造封面。
function _songKey(x) {
  return String((x && x.artist) || '').trim().toLowerCase().replace(/[\s　]+/g, '')
    + '|' + String((x && x.title) || '').trim().toLowerCase()
      .replace(/[\s　]+/g, '').replace(/[（(].*?[)）]/g, '')
}
function fillSameSongCovers(list) {
  const rows = Array.isArray(list) ? list : []
  const byKey = {}
  for (const x of rows) {
    const c = normCover(x && x.cover)
    if (!c) continue
    const k = _songKey(x)
    if (!byKey[k]) byKey[k] = c
  }
  for (const x of rows) {
    if (normCover(x && x.cover)) { x.cover = normCover(x.cover); continue }
    const c = byKey[_songKey(x)]
    if (c) x.cover = c
  }
  return rows
}

/**
 * 音乐封面可用性预检（2026-12-13 修「手机端卡片图片一直加载失败」）。
 *
 * 🚨 根因：图片搜索那条链路有 `_probeImages` 预检（Content-Type 必须是 image/*），
 *    但**音乐源这条链路没有** —— `_searchAudio` 按 netease → kuwo → migu 顺序
 *    取第一个有结果的源，封面直接塞进 markdown。实测咪咕封面
 *    `https://d.musicapp.migu.cn/.../file-down/00/3q/cc/gn` 返回
 *    `content-type: application/octet-stream` 且 URL **无扩展名**：
 *      · 浏览器能显示（JPEG 魔数正常）；
 *      · QQ 手机端按 URL 下载后判类型 ⇒ 直接显示「加载失败」。
 *    所以桌面端预览一切正常，手机端才炸 —— 典型的「本地好、远端坏」。
 *
 * 判据与 `_probeOnce` 完全一致（状态 2xx + Content-Type 是 image/* + 头 12 字节是图片魔数），
 * 保证「能发出去的封面」与「图片搜索」是同一把尺子。
 *
 * 行为：
 *   · 有封面且探不通 ⇒ 该条目**剔除**（不拿一张坏图糊卡片）；
 *   · 没封面（源就没给图）⇒ 条目**保留**，下游会出无封面卡（比坏图好）；
 *   · 整源全被剔除 ⇒ 继续试下一个源，不因为一个源封面坏就整条链路失败。
 */
async function _probeSongCovers(list, limit, budgetMs) {
  const rows = Array.isArray(list) ? list : []
  const withCover = []
  const noCover = []
  for (const x of rows) {
    const c = normCover(x && x.cover)
    if (!c) { noCover.push(x); continue }
    withCover.push(Object.assign({}, x, { cover: c }))
  }
  if (!withCover.length) return { list: rows, dropped: 0, checked: 0 }
  // ⚠️ 不能直接用 _probeImages：它探测的是 items[].url，而音乐条目的 url 是**播放直链**，
  //    图片在 cover 字段。这里按 cover 逐条探，判据与 _probeOnce 完全一致。
  const cap = Math.min(withCover.length, Math.max(1, Number(limit) || 12))
  const deadline = Date.now() + (Number(budgetMs) || 5000)
  const verdict = new Array(cap)
  let cursor = 0
  async function worker() {
    while (cursor < cap) {
      const k = cursor++
      if (Date.now() >= deadline) { verdict[k] = { ok: true, weak: true }; continue }
      verdict[k] = await _probeImage(withCover[k].cover, Math.max(1500, deadline - Date.now()))
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, cap) }, worker))
  const kept = []
  let dropped = 0
  for (let k = 0; k < cap; k++) {
    const v = verdict[k]
    if (!v || !v.ok) { dropped++; continue }
    // 探测时可能把 http 明文升成了 https，发出去必须用确认可用的那一条
    const c = v.url ? normCover(v.url) : withCover[k].cover
    kept.push(Object.assign({}, withCover[k], { cover: c }))
  }
  // 超出预检预算的条目原样保留（宁可放过，也不因慢源误杀）
  const rest = withCover.slice(cap)
  // 有真封面的条目优先（卡片能出图），没封面的排后面
  return { list: kept.concat(rest).concat(noCover), dropped: dropped, checked: cap }
}

async function _searchAudio(keyword) {
  const api = await _getMusicApi().catch(function () { return null })
  if (!api) return { list: [], available: false }
  const sources = ['netease', 'kuwo', 'migu']
  let coverDropped = 0
  let coverChecked = 0
  for (const src of sources) {
    try {
      const songs = await Promise.race([
        api.search(keyword, [src]),
        // song 构建后面还要留 QQ音乐 songmid 解析 + 前端 15s 预览预算，单源只给 3s。
        new Promise(function (_, rej) { setTimeout(rej, 3000) })
      ])
      if (Array.isArray(songs) && songs.length) {
        const list = songs.slice(0, 20).map(function (it) {
          const artist = it.artist || it.singer || ''
          const singer = Array.isArray(artist) ? artist.join('/') : String(artist || '')
          return {
            title: it.name || '', artist: singer, songId: String((it.id != null) ? it.id : ''),
            url: it.url || '', cover: normCover(it.cover || it.coverUrl), duration: Number(it.duration) || 0,
            source: it.source || src, sendable: true
          }
        }).filter(function (x) { return x.title })
        if (list.length) {
          // 封面可用性预检：探不通的封面条目直接剔除（手机端会显示「加载失败」），
          // 没封面的条目保留（下游出无封面卡，比坏图好）。
          const filled = fillSameSongCovers(list)
          const pr = await _probeSongCovers(filled, 12, 5000)
          coverChecked += pr.checked
          coverDropped += pr.dropped
          const kept = pr.list
          if (kept.length) return { list: kept, available: true, source: src, coverDropped: coverDropped, coverChecked: coverChecked }
          // 这个源的封面全坏 ⇒ 试下一个源（别拿一整源坏图硬发）
          coverDropped += 0
        }
      }
    } catch (_) { /* 该源失败试下一个 */ }
  }
  return { list: [], available: true, exhausted: true, coverDropped: coverDropped, coverChecked: coverChecked }
}

// ── QQ音乐播放入口（早餐音乐卡片按钮）──
// 与小程序云端 2026-10-21 定稿同源：不发音频文件，改发「封面卡片 + ▶ 播放按钮」，
// 按钮直跳 QQ音乐播放页，点开即播，不受语音 5 分钟限制，也不会出现下载图标。
// 实测依据（云端 scripts/probe-qq-songlink.js）：
//   · 搜索 API 必须用极简参数，附加 catZhida/new_json/aggr 会被风控返 0 条；
//   · https://y.qq.com/n/ryqq/songDetail/{songmid} 移动端会自动 302 到 playsong 页；
//   · 搜索页 https://y.qq.com/n/ryqq/search?w=.. 实测无效 ⇒ 拿不到 songmid 必须返回空串，
//     绝不用搜索页凑一个死链按钮。
const QQ_MUSIC_SEARCH_API = 'http://c.y.qq.com/soso/fcgi-bin/search_for_qq_cp'
const QQ_MUSIC_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 15_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.0 Mobile/15E148 Safari/604.1'
function _qmNorm(s) {
  return String(s || '').replace(/[\s\-_.·、,，。()（）\[\]【】《》'"!?！？]/g, '').toLowerCase()
}
// 挑最贴近「歌名 + 歌手」的一条，避免同名 Live / 翻唱版本串味
function _qmPick(list, name, singer) {
  if (!Array.isArray(list) || !list.length) return null
  const nn = _qmNorm(name), ns = _qmNorm(singer)
  let best = null, bestScore = -1
  for (const it of list) {
    const sn = _qmNorm(it.songname || it.title)
    const sr = _qmNorm((it.singer || []).map(function (x) { return x.name }).join('/'))
    let sc = 0
    if (nn && sn === nn) sc += 4
    else if (nn && sn.indexOf(nn) >= 0) sc += 2
    if (ns && sr && sr.indexOf(ns) >= 0) sc += 3
    if (it.songmid) sc += 1
    if (sc > bestScore) { bestScore = sc; best = it }
  }
  return best
}
// 尽力解析播放页：失败 / 超时 / 未命中一律静默返回 ''，绝不抛、绝不阻塞主流程。
async function resolveQQMusicUrl(name, singer, timeoutMs) {
  const kw = [name, singer].filter(Boolean).join(' ').trim()
  if (!kw || typeof globalThis.fetch !== 'function') return ''
  try {
    const url = QQ_MUSIC_SEARCH_API + '?w=' + encodeURIComponent(kw) + '&format=json&p=1&n=5'
    const ms = Math.max(800, Number(timeoutMs) || 2500)
    const res = await fetch(url, {
      headers: { 'User-Agent': QQ_MUSIC_UA, Referer: 'http://y.qq.com' },
      signal: AbortSignal.timeout(ms)
    })
    if (!res || !res.ok) return ''
    const j = await res.json().catch(function () { return null })
    const list = (j && j.data && j.data.song && j.data.song.list) || []
    const hit = _qmPick(list, name, singer)
    const mid = hit && hit.songmid ? String(hit.songmid).trim() : ''
    return mid ? ('https://y.qq.com/n/ryqq/songDetail/' + mid) : ''
  } catch (_) { return '' }
}

// ── 点歌直链：web-music-api 取真实音频流 ──
// 桌面端无云存储，无法像云端那样转存拿公网直链；改为把音频 blob 转 base64 内联，
// 由前端再调 media/send_url（fileType=3 语音 + fileData）直接上传，免去公网 url 依赖。
// 入参：songId（优先精确定位）/ source（音源提示）/ name（兜底关键词）。
async function getSongStream(songId, source, name) {
  const api = await _getMusicApi().catch(function () { return null })
  if (!api) return { ok: false, error: '音乐搜索模块未安装（web-music-api）' }
  const ALL = ['netease', 'kuwo', 'migu', 'qq']
  const known = function (s) { return ALL.indexOf(s) >= 0 }
  const srcs = (source && known(source)) ? [source] : ['netease', 'kuwo', 'migu']
  const trySearch = async function (kw, src) {
    try {
      const songs = await Promise.race([
        api.search(kw, [src]),
        new Promise(function (_, rej) { setTimeout(rej, 6000) })
      ])
      if (Array.isArray(songs) && songs.length) {
        return (songId && songs.filter(function (s) { return String(s.id) === String(songId) })[0]) || songs[0]
      }
    } catch (_) { /* 该源失败试下一个 */ }
    return null
  }
  // 流有效判定：blob 存在且体积 ≥1KB（migu 等源失败时可能返回 47 字节 json，需剔除）
  const tryStream = async function (song) {
    try {
      const st = await api.stream(song, 'standard')
      if (st && st.blob && st.size >= 1000) return st
    } catch (_) {}
    return null
  }
  // 1) 主源定位：songId 空时首源命中即定，不再跨源覆盖到错误源
  let song = null
  let usedSrc = null
  for (const src of srcs) {
    const cand = await trySearch(name || songId, src)
    if (cand) { song = cand; usedSrc = src; break }
  }
  // 2) 主源取流；失败则换其它源用 name 重搜重取（单源版权/区域受限常见）
  let st = song ? await tryStream(song) : null
  if (!st) {
    for (const src of ALL) {
      if (src === usedSrc) continue
      const cand = await trySearch(name || songId, src)
      if (!cand) continue
      const s2 = await tryStream(cand)
      if (s2) { song = cand; st = s2; break }
    }
  }
  if (!song || !st) return { ok: false, error: '获取音频流失败：所有音源均不可用' }
  let buf
  try { buf = Buffer.from(await st.blob.arrayBuffer()) } catch (e) { return { ok: false, error: '音频解码失败' } }
  if (!buf || !buf.length) return { ok: false, error: '音频内容为空' }
  const singer = Array.isArray(song.artist) ? song.artist.join('/') : (song.artist || '')
  return {
    ok: true,
    fileData: buf.toString('base64'),
    ext: st.ext || 'mp3',
    size: st.size || buf.length,
    type: String(st.type || 'audio/mpeg').split(';')[0],
    songName: song.name || name || '',
    singer: singer,
    songId: String((song.id != null) ? song.id : ''),
    source: song.source || source || usedSrc || ''
  }
}

// ── 点歌候选（多源合并）──
// 单源 search 只回 ~9 条，凑不出一页以上，用户永远翻不到原唱；
// 三源合并（netease/kuwo/migu）约 30 条、耗时基本不变——web-music-api 内部本来就是
// Promise.allSettled 并发拉全部源，一次调用即可。返回结构与 searchExternal('audio') 对齐。
async function searchSongCandidates(keyword, timeoutMs) {
  const kw = String(keyword || '').trim()
  if (!kw) return { list: [], mock: false, sources: [] }
  const api = await _getMusicApi().catch(function () { return null })
  if (!api) return { list: [], mock: false, sources: [], note: '音乐搜索模块未安装（web-music-api）' }
  let songs = []
  try {
    songs = await Promise.race([
      api.search(kw, ['netease', 'kuwo', 'migu']),
      new Promise(function (_, rej) { setTimeout(rej, Math.max(2000, Number(timeoutMs) || 5000)) })
    ])
  } catch (_) { songs = [] }
  if (!Array.isArray(songs) || !songs.length) return { list: [], mock: false, sources: [] }
  const seen = new Set()
  const list = []
  for (const it of songs) {
    const title = String(it.name || it.title || '').trim()
    if (!title) continue
    const artist = it.artist || it.singer || ''
    const singer = Array.isArray(artist) ? artist.join('/') : String(artist || '')
    // 同一首在不同源可能是同一 id，按「源 + id + 歌名」去重，避免列表里出现两条一模一样的
    const key = String(it.source || '') + '|' + String(it.id != null ? it.id : '') + '|' + title
    if (seen.has(key)) continue
    seen.add(key)
    list.push({
      title: title, artist: singer, songId: String(it.id != null ? it.id : ''),
      source: String(it.source || ''), duration: Number(it.duration) || 0,
      cover: normCover(it.cover || it.coverUrl)
    })
    if (list.length >= 30) break
  }
  const sources = []
  for (const x of list) if (x.source && sources.indexOf(x.source) < 0) sources.push(x.source)
  return { list: fillSameSongCovers(list), mock: false, sources: sources }
}

// ── 聚合搜索（media/search 与 tasks webSearch 构建共用）──
// 返回 { list, mock, sources, note }：
//   mock=false ⇒ 列表来自真实外部源；mock=true ⇒ 全部外部源不可达，列表为演示数据。
async function searchExternal(type, keyword, page) {
  type = String(type || 'image').toLowerCase()
  keyword = String(keyword || '').trim()
  page = Math.max(1, Number(page) || 1)
  const per = type === 'video' ? 20 : 30
  const connected = []
  let list = []
  let imageProbe = null
  let coverDropped = 0
  let coverChecked = 0

  if (type === 'image') {
    const [a, b] = await Promise.allSettled([
      _searchImage360(keyword, page, per),
      _searchBingImages(keyword, page, per)
    ])
    // Bing 排前面：实测同一关键词下 Bing 的图更新、CDN 也稳（23/23 可直取），
    // 360 常给几年前别人站的缓存图（24 条里 16 条已失效），只作补充。
    if (b.status === 'fulfilled' && b.value.length) { list = list.concat(b.value); connected.push('bing') }
    if (a.status === 'fulfilled' && a.value.length) { list = list.concat(a.value); connected.push('360') }
    // 发之前先探一遍：官方是「按 URL 现取现发」，失效图只会回 40093007，用户看不出是哪张坏了。
    if (list.length) {
      const pr = await _probeImages(list, 48, 10, 6000)
      list = pr.list
      imageProbe = pr
    }
  } else if (type === 'video') {
    try { const v = await _searchBiliVideo(keyword, page); if (v.length) { list = v; connected.push('bilibili') } } catch (_) {}
  } else if (type === 'audio') {
    const r = await _searchAudio(keyword)
    if (r.list.length) { list = r.list; connected.push(r.source || 'web-music-api') }
    if (r.coverDropped) {
      coverDropped = r.coverDropped
      coverChecked = r.coverChecked
    }
  }

  if (list.length) {
    const note = type === 'video'
      ? BILI_VIDEO_NOTE + '；真实数据来自 ' + connected.join('/')
      : '真实数据来自 ' + connected.join('/') + '，已接通外部搜索源' +
        (imageProbe && imageProbe.dropped
          ? '；已剔除 ' + imageProbe.dropped + ' 张现在取不到的图（官方按 URL 现取现发，取不到必失败）'
          : '') +
        (coverDropped
          ? '；已剔除 ' + coverDropped + ' 张手机端加载不了的封面（Content-Type 不是图片 / 已失效，出卡会显示「加载失败」）'
          : '')
    return { list: list, mock: false, sources: connected, note: note, canDirectSend: type !== 'video', hasMore: type !== 'video' }
  }

  // 全部外部源不可达 ⇒ 离线降级为演示数据（明确标注，绝不冒充线上结果）
  const mockList = (MOCK_MEDIA[type] || []).map(function (x, i) {
    return Object.assign({}, x, { _id: type + '_mock_' + page + '_' + i })
  })
  const why = type === 'audio' ? '音频源(web-music-api)未安装' : '外部搜索源不可达（无外网）'
  const note = type === 'video'
    ? BILI_VIDEO_NOTE + '。' + why + '，已降级为演示数据'
    : why + '，已降级为演示数据（不会把演示图当真图发出）'
  return { list: mockList, mock: true, sources: [], note: note, canDirectSend: type !== 'video', hasMore: false }
}

/**
 * 卡片已经发出去了，还要**写进本地记录**。
 *
 * 桌面「消息」页的群聊 / 单聊历史读的是 group_messages / c2c_history —— 官方没有
 * 「拉取历史消息」接口，本地库就是唯一真值。只发不写的结果就是：QQ 群里已经躺着
 * 一张卡片，桌面版会话里什么都没有（用户截图对比的就是这个）。
 *
 * 字段口径与网关出站落库（qqGateway 回复链）完全一致：
 *   content 存正文原文、keyboard 存官方结构原样、msgType 标形态，
 * 前端据此用同一套 QqMarkdown 渲染出与 QQ 端同一条同一种样子的气泡 + 按钮。
 */
async function recordCardOut(o) {
  const now = new Date()
  const botAppId = String((o.user && (o.user.botAppId || o.user.appId)) || '')
  const keyboard = o.keyboard || null
  const msgType = o.mode === 'text' ? 'text' : 'markdown'
  try {
    if (o.targetType === 'group') {
      await o.coll('group_messages').insertOne({
        botAppId, appId: botAppId,
        direction: 'out', msgId: String(o.msgId || ''), replyTo: String(o.replyTo || ''),
        groupOpenid: String(o.targetId || ''),
        content: String(o.body || ''), cleanContent: String(o.body || ''),
        ok: true, error: '',
        keyboard, msgType,
        // 卡片专属留痕：事后核对「这条到底是卡片还是普通消息」不用猜
        card: true, cardUrl: String(o.url || ''),
        createdAt: now
      })
      return
    }
    // 单聊：归属双键（ownerUserId + botAppId），与 c2c/send、网关镜像同口径
    const id = 'h_' + now.getTime().toString(36) + Math.random().toString(36).slice(2, 5)
    await o.coll('c2c_history').insertOne({
      _id: id, id,
      ownerUserId: String((o.user && o.user.uid) || ''), botAppId,
      direction: 'out', targetOpenid: String(o.targetId || ''), nickname: '',
      msgType, content: String(o.body || ''), keyboard,
      sendTime: now.toISOString(), _createTime: now,
      status: 'sent', messageId: String(o.msgId || ''),
      recallableUntil: new Date(now.getTime() + 120000),
      card: true, cardUrl: String(o.url || '')
    })
  } catch (e) { /* 落库失败不影响「已经真发出去了」这个事实 */ }
}

/**
 * 真富媒体（msg_type=7）发出去后必须留一份「桌面能显示的副本」。
 * 与 recordCardOut 分开：卡片存 markdown，富媒体存 fileType + base64 / 图片 URL；
 * 只存摘要 `[富媒体] 文件名` 正是「QQ 里有图有声、桌面只有一行字」的根因。
 */
async function recordRichOut(o) {
  const now = new Date()
  const botAppId = String((o.user && (o.user.botAppId || o.user.appId)) || '')
  const pv = mediaPreviewOf(o.payload)
  const label = richLabelOf(o.payload)
  const msgId = String(o.msgId || '')
  try {
    if (o.targetType === 'group') {
      await o.coll('group_messages').insertOne({
        botAppId, appId: botAppId,
        direction: 'out', msgId, replyTo: String(o.payload.replyToMsgId || ''),
        groupOpenid: String(o.targetId || ''),
        content: label, cleanContent: label,
        ok: true, error: '',
        msgType: 'media', rich: true, mediaPreview: pv,
        createdAt: now
      })
      return
    }
    const id = 'h_' + now.getTime().toString(36) + Math.random().toString(36).slice(2, 5)
    await o.coll('c2c_history').insertOne({
      _id: id, id,
      ownerUserId: String((o.user && o.user.uid) || ''), botAppId,
      direction: 'out', targetOpenid: String(o.targetId || ''), nickname: '',
      msgType: 'media', content: label, mediaPreview: pv,
      imageUrl: pv.imageUrl,
      sendTime: now.toISOString(), _createTime: now,
      status: 'sent', messageId: msgId,
      recallableUntil: new Date(now.getTime() + 120000),
      rich: true
    })
  } catch (e) { /* 已真发出去的事实不因留档失败而回滚 */ }
}

function regAll(reg) {
  // ── 网上搜索（图片 / 视频 / 音频）──
  reg('media/search', async ({ payload }) => {
    const type = String(payload.type || 'image').toLowerCase()
    const keyword = String(payload.keyword || '').trim()
    const page = Math.max(1, Number(payload.page) || 1)
    if (!keyword) return { ok: false, code: 400, message: '请输入搜索关键词' }
    if (['image', 'video', 'audio'].indexOf(type) < 0) return { ok: false, code: 400, message: '不支持的搜索类型：' + type }
    const r = await searchExternal(type, keyword, page)
    return {
      ok: true, code: 0,
      data: {
        type, keyword, page, list: r.list,
        sources: r.sources.length ? r.sources
          : (type === 'image' ? ['360', 'bing'] : (type === 'video' ? ['bilibili', 'bing'] : ['netease', 'kuwo', 'migu'])),
        pageSize: r.list.length, count: r.list.length, hasMore: r.hasMore,
        canDirectSend: r.canDirectSend, note: r.note, mock: r.mock
      }
    }
  })

  // ── URL 发送富媒体（url 直链，或 fileData 内联音频——点歌场景）──
  reg('media/send_url', async ({ payload, user, coll }) => {
    const url = String(payload.url || '').trim()
    const fileData = String(payload.fileData || '')
    if (!fileData && !/^https?:\/\//.test(url)) return { ok: false, code: 400, message: 'URL 必须以 http(s):// 开头，或提供 fileData 音频数据' }
    const r = await qq.sendUrlMedia(payload.targetType, payload.targetId || payload.targetOpenid, url, Number(payload.fileType) || 1, payload.srvSendMsg, fileData)
    if (!r.ok) return { ok: false, code: r.configured ? 500 : 503, message: r.error }
    const d = (r && r.data) || {}
    const msgId = String(d.message_id || d.messageId || '')
    const pv = mediaPreviewOf(payload)
    // srvSendMsg=false 是「只上传不发送」（老富媒体页的上传用途），那种调用没有 message_id，
    // 绝不能凭空落一条已发送记录；fail-closed。
    const srv = payload.srvSendMsg
    if (msgId && srv !== false && srv !== 'false') {
      await recordRichOut({
        coll, user, payload, msgId,
        targetType: payload.targetType === 'group' ? 'group' : 'c2c',
        targetId: payload.targetId || payload.targetOpenid
      })
    }
    return {
      ok: true, code: 0,
      data: {
        ...d, messageId: msgId,
        // 前端即时回显用同一份预览数据，不必猜文件名 / 类型（与落库、与 QQ 显示的原件同源）
        mediaPreview: pv, content: richLabelOf(payload)
      }
    }
  })

  // ── 会话内「网络素材」卡片发送（图片 / 视频 / 音频统一兜底）──
  // 为什么需要它：官方富媒体是「按 URL 现取现发」——
  //   · 视频源（B 站）直链强制校验 Referer，QQ 服务器取流一律 403；
  //   · 音频源常整体不可用（实测「所有音源均不可用」）；
  //   · 图床随时失效（40093007）。
  // 定时推送之所以能把图片 / 音频 / 视频推到群里，靠的**不是富媒体消息**，
  // 而是 Markdown 卡片（封面 + 标题 + 链接按钮）——链接发出去，用户在 QQ 里点开就能看。
  // 这里把同一套构建器（subCard.cardGeneric）搬到会话内，卡片发不出去才退成纯文本。
  reg('media/send_card', async ({ payload, user, coll }) => {
    const sub = require('../subCard')
    const targetType = String(payload.targetType || '') === 'group' ? 'group' : 'c2c'
    const targetId = String(payload.targetId || payload.targetOpenid || '').trim()
    if (!targetId) return { ok: false, code: 400, message: '缺少发送目标' }
    const kind = ['image', 'video', 'audio', 'file'].indexOf(String(payload.kind || '')) >= 0
      ? String(payload.kind) : 'image'
    const it = payload.item || {}
    // 卡片必须有一个可点的链接：观看页 / 原图页 / 播放页都行，没有就不发（不造假链接）
    const page = String(it.pageUrl || it.url || '').trim()
    const link = /^https?:\/\//i.test(page) ? page : ''
    if (!link) return { ok: false, code: 400, message: '这条结果没有可发送的网页链接' }
    const cover = String(it.thumb || it.cover || '').trim()
    const kw = String(payload.keyword || '').trim()
    const kindLabel = kind === 'image' ? '图片' : (kind === 'video' ? '视频' : (kind === 'audio' ? '音频' : '文件'))
    const ico = kind === 'image' ? '🖼' : (kind === 'video' ? '🎬' : (kind === 'audio' ? '🎵' : '📎'))
    const buttonLabel = kind === 'video' ? '▶ 观看视频'
      : (kind === 'audio' ? '🎵 播放歌曲' : (kind === 'image' ? '🖼 查看原图' : '📎 打开文件'))
    // 封面尺寸按类型给：音频封面是方图，视频 16:9，图片偏宽。缺尺寸手机端会渲染成 0 高。
    const size = kind === 'audio' ? [300, 300] : (kind === 'image' ? [640, 400] : [480, 300])
    const card = sub.cardGeneric({
      head: '🌐 网络素材 · ' + ico + ' ' + kindLabel + (kw ? '「' + kw + '」' : ''),
      title: String(it.title || kw || kindLabel),
      meta: [String(it.artist || it.singer || it.up || ''), String(it.source || '')].filter(Boolean).join(' · '),
      url: link,
      buttonLabel: buttonLabel,
      coverMd: (/^https?:\/\//i.test(cover) ? sub.imgMd(cover, '封面', size[0], size[1]) : ''),
    })
    // 三级降级：带封面 → 去封面 → 纯文本。封面图挂了不能拖累整条消息（卡片里还有链接）。
    const tries = [{ mode: 'card', md: card.markdown, kb: card.keyboard }]
    if (card.fallbackMarkdown) tries.push({ mode: 'no-cover', md: card.fallbackMarkdown, kb: card.keyboard })
    tries.push({ mode: 'text', md: '', kb: null })
    const replyTo = String(payload.replyToMsgId || '')
    const errs = []
    for (const tr of tries) {
      let r = null
      try {
        if (targetType === 'group') {
          r = await qq.sendGroupMessage(targetId, tr.mode === 'text'
            ? { content: card.plain }
            : { markdown: tr.md, keyboard: tr.kb, content: '' })
        } else {
          // 单聊接口不认 keyboard：链接改走 markdown 超链接；纯文本兜底显式传 'text'。
          r = await qq.sendC2cMessage(targetId, tr.mode === 'text' ? card.plain : card.c2cMarkdown,
            tr.mode === 'text' ? 'text' : 'markdown', null, replyTo)
        }
      } catch (e) { r = { ok: false, configured: true, error: String((e && e.message) || e) } }
      if (r && r.configured === false) {
        return { ok: false, code: 503, message: String(r.note || '机器人未配置 QQ 凭据，未真实发送') }
      }
      const d = (r && r.data) || {}
      const delivered = !!(r && r.ok && (d.messageId || d.message_id || d.noContent))
      if (delivered) {
        const outId = String(d.messageId || d.message_id || '')
        // 落库正文与真正下发的那一份严格同源：群用 markdown 原文、单聊用 c2cMarkdown
        // （单聊接口不认 keyboard，链接在正文里；两边不能各写一套，否则桌面显示与 QQ 又不一致）
        const body = tr.mode === 'text'
          ? card.plain
          : (targetType === 'group' ? tr.md : card.c2cMarkdown)
        await recordCardOut({
          coll, user, targetType, targetId, msgId: outId, replyTo, url: link,
          body, keyboard: targetType === 'group' ? tr.kb : null, mode: tr.mode
        })
        return {
          ok: true, code: 0,
          data: {
            mode: tr.mode, messageId: outId, url: link, hasCover: !!card.cover,
            // 回给前端做即时回显：正文 + 按钮与落库的那条完全相同，
            // 用户点完立刻能看到「和 QQ 里一样」的卡片，不必等下一次拉取
            markdown: body, keyboard: targetType === 'group' ? (tr.kb || null) : null
          }
        }
      }
      errs.push(tr.mode + '：' + String((r && (r.error || r.note)) || '未返回 message_id'))
    }
    return { ok: false, code: 500, message: '卡片发送失败：' + errs.join('；') }
  })

  // ── 分片富媒体上传（本地文件）──
  reg('media/upload_rich', async ({ payload }) => {
    const r = await qq.uploadRichMedia(payload.targetType, payload.targetId || payload.targetOpenid, Number(payload.fileType) || 1, payload.fileName || 'file', Number(payload.fileSize) || 0)
    if (!r.ok) return { ok: false, code: r.configured ? 500 : 503, message: r.error }
    return { ok: true, code: 0, data: r.data }
  })

  // ── 图片「取回本地」再发（根治 40093007：不让 QQ 服务器去下载）──
  reg('media/fetch_image', async ({ payload }) => {
    const u = String(payload.url || '').trim()
    if (!/^https?:\/\//.test(u)) return { ok: false, code: 400, message: '链接必须以 http(s):// 开头' }
    const r = await _grabImage(u, Number(payload.maxBytes) || GRAB_IMAGE_MAX)
    if (!r.ok) return { ok: false, code: 422, message: r.error }
    return {
      ok: true, code: 0,
      data: { fileData: r.fileData, size: r.size, type: r.type, mime: r.mime, url: r.url }
    }
  })

  // ── 图片可用性预检（点发送前先确认 QQ 服务器真能取到，避免 40093007）──
  reg('media/check_url', async ({ payload }) => {
    const u = String(payload.url || '').trim()
    if (!/^https?:\/\//.test(u)) return { ok: false, code: 400, message: '链接必须以 http(s):// 开头' }
    const r = await _probeImage(u, 5000)
    if (!r.ok) {
      return { ok: false, code: 422, message: '这张图现在取不到：' + r.why + '（官方按 URL 现取现发，取不到就发不出去）' }
    }
    return { ok: true, code: 0, data: { url: r.url || u, type: r.type, size: r.size, weak: !!r.weak } }
  })

  // ── B 站视频内嵌发送 ──
  reg('media/send_bili_video', async ({ payload }) => {
    if (!payload.bvid) return { ok: false, code: 400, message: '缺少 bvid' }
    const r = await qq.sendBiliVideo(payload.targetType, payload.targetId || payload.targetOpenid, payload.bvid, payload.title || '')
    if (!r.ok) return { ok: false, code: r.configured ? 500 : 503, message: r.error }
    return { ok: true, code: 0, data: r.data }
  })

  // ── 发送已上传的 file_info ──
  reg('media/send_fileinfo', async ({ payload }) => {
    if (!payload.fileInfo) return { ok: false, code: 400, message: '请填写 file_info' }
    const r = await qq.sendFileInfo(payload.targetType, payload.targetId || payload.targetOpenid, payload.fileInfo)
    if (!r.ok) return { ok: false, code: r.configured ? 500 : 503, message: r.error }
    return { ok: true, code: 0, data: r.data }
  })

  // ── 点歌直链（真正取流，返回 base64 内联音频；桌面端无云存储故不返回外链）──
  reg('music/get_url', async ({ payload }) => {
    const r = await getSongStream(payload.songId || '', payload.source || '', payload.name || '')
    if (!r.ok) return { ok: false, code: 502, message: r.error }
    return {
      ok: true, code: 0,
      data: {
        url: '', fileData: r.fileData, ext: r.ext, size: r.size, type: r.type,
        songName: r.songName, singer: r.singer, songId: r.songId, source: r.source
      }
    }
  })
}

module.exports = {
  regAll, searchExternal, searchSongCandidates, getSongStream, resolveQQMusicUrl, normCover, fillSameSongCovers,
  // 图片可用性判据：导出只为让守卫/自检能直接跑（业务代码请走 searchExternal / media/check_url）
  _magicOf, _probeImage, _grabImage
}
