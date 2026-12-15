// scripts/probe-media-search.js
// 目标：为富媒体页「搜索网上图片/视频」确定**境内免 Key 可用**的数据源，并确认直链格式在 QQ 白名单内。
// 事实前提（scripts/probe-net-reach.js 实测）：openverse / wikimedia / archive.org / wallhaven / unsplash / google 全部不可达，
//      所以主流图库 API（Pexels/Pixabay/Unsplash/Wikimedia/Openverse）在本网络与生产云函数内均不可用，一律排除。
// 本脚本只测境内候选：360 图片搜索、Bing CN 图片、Bing CN 视频、B 站（带 Cookie 重试）。
// 用法：node scripts/probe-media-search.js [关键词]
'use strict'

const kw = process.argv[2] || '猫'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'
const QQ_IMG = ['jpg', 'jpeg', 'png', 'gif', 'webp']
const QQ_VDO = ['mp4', 'mov']

function extOf(u) {
  if (!u) return ''
  const p = String(u).split('?')[0].split('#')[0]
  const m = p.match(/\.([a-zA-Z0-9]{1,6})$/)
  return m ? m[1].toLowerCase() : ''
}
function okExt(u, wl) { return wl.indexOf(extOf(u)) >= 0 }
function jline(o) { try { return JSON.stringify(o) } catch (e) { return String(o) } }

async function get(url, headers, ms) {
  const t0 = Date.now()
  try {
    const r = await fetch(url, { headers: Object.assign({ 'User-Agent': UA, Accept: '*/*' }, headers || {}), redirect: 'follow', signal: AbortSignal.timeout(ms || 10000) })
    const t = await r.text()
    return { status: r.status, ms: Date.now() - t0, text: t, ct: r.headers.get('content-type') || '' }
  } catch (e) { return { status: 0, ms: Date.now() - t0, err: ((e && e.message) || String(e)).slice(0, 60), text: '' } }
}

// ── 解码 HTML 里 bing 塞进 m="..." 属性的 JSON（实体是 &quot; 与 &#x27;）──
function decodeEnt(s) {
  return String(s).replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
}
function pickBingM(html, limit) {
  const out = []
  const re = /m="([^"]{20,2000})"/g
  let m
  while ((m = re.exec(html)) && out.length < (limit || 50)) {
    const raw = decodeEnt(m[1])
    let o = null
    try { o = JSON.parse(raw) } catch (e) { continue }
    out.push(o)
  }
  return out
}

// ═══ 1. 360 图片搜索 ═══
async function probe360Image(k) {
  console.log('\n▸ [图片] 360 so.com  image.so.com/j')
  const url = 'https://image.so.com/j?q=' + encodeURIComponent(k) + '&src=srp&correct=' + encodeURIComponent(k) + '&sn=0&pn=10'
  const r = await get(url, { Referer: 'https://image.so.com/' })
  console.log('  HTTP ' + r.status + ' ' + r.ms + 'ms  bytes=' + r.text.length)
  let j = null
  try { j = JSON.parse(r.text) } catch (e) { console.log('  非 JSON: ' + r.text.slice(0, 120)); return }
  const list = (j && j.list) || []
  console.log('  total=' + j.total + '  本页=' + list.length)
  if (list[0]) console.log('  首条字段: ' + Object.keys(list[0]).join(','))
  const norm = list.map(function (x) {
    return { title: x.title, big: x.img, thumb: x.thumb, w: x.width, h: x.height, page: x.url || x.link }
  })
  norm.slice(0, 4).forEach(function (x, i) {
    console.log('   [' + i + '] ' + String(x.title || '').slice(0, 26) + ' | big.ext=' + (extOf(x.big) || '-') + ' ' + String(x.big).slice(0, 88))
  })
  const usable = norm.filter(function (x) { return okExt(x.big, QQ_IMG) })
  console.log('  ⇒ 格式达标 ' + usable.length + '/' + norm.length)
  if (norm[0] && norm[0].big) {
    const p = await get(norm[0].big, { Range: 'bytes=0-0' })
    console.log('  首条大图可达性: HTTP ' + p.status + ' ct=' + (p.ct || '-'))
  }
  return usable
}

// ═══ 2. Bing CN 图片 ═══
async function probeBingImage(k) {
  console.log('\n▸ [图片] cn.bing.com/images/async')
  const url = 'https://cn.bing.com/images/async?q=' + encodeURIComponent(k) + '&first=0&count=20&mmasync=1'
  const r = await get(url, { Referer: 'https://cn.bing.com/images/search?q=' + encodeURIComponent(k) })
  console.log('  HTTP ' + r.status + ' ' + r.ms + 'ms  bytes=' + r.text.length)
  const arr = pickBingM(r.text, 50)
  console.log('  解析出 m= 块 ' + arr.length + ' 个')
  const norm = arr.map(function (o) {
    return { title: o.t, murl: o.murl, turl: o.turl, page: o.purl, w: o.mw, h: o.mh }
  }).filter(function (x) { return x.murl })
  norm.slice(0, 4).forEach(function (x, i) {
    console.log('   [' + i + '] ' + String(x.title || '').slice(0, 26) + ' | ext=' + (extOf(x.murl) || '-') + ' ' + String(x.murl).slice(0, 88))
  })
  const usable = norm.filter(function (x) { return okExt(x.murl, QQ_IMG) })
  console.log('  ⇒ 格式达标 ' + usable.length + '/' + norm.length)
  return usable
}

// ═══ 3. Bing CN 视频 ═══
async function probeBingVideo(k) {
  console.log('\n▸ [视频] cn.bing.com/videos/async')
  const url = 'https://cn.bing.com/videos/async?q=' + encodeURIComponent(k) + '&first=0&count=20&mmasync=1'
  const r = await get(url, { Referer: 'https://cn.bing.com/videos/search?q=' + encodeURIComponent(k) })
  console.log('  HTTP ' + r.status + ' ' + r.ms + 'ms  bytes=' + r.text.length)
  if (!r.text.length) { console.log('  ' + (r.err || '')); return [] }
  // 视频结果里常含 mediaUrl / murl；同时抓 <a class="mc_vtvc_link" ... m="{...}">
  const arr = pickBingM(r.text, 50)
  console.log('  解析出 m= 块 ' + arr.length + ' 个')
  if (arr[0]) console.log('  首块字段: ' + Object.keys(arr[0]).join(','))
  const norm = []
  arr.forEach(function (o) {
    const cand = [o.mediaUrl, o.murl, o.videoUrl, o.contentUrl, o.url].filter(Boolean)
    let hit = ''
    for (const c of cand) { if (okExt(c, QQ_VDO)) { hit = c; break } }
    if (!hit && cand.length) hit = cand[0]
    if (hit) norm.push({ title: o.t || o.vt || o.title, murl: hit, dur: o.dura || o.duration, page: o.purl || o.pageUrl, thumb: o.turl || o.thumbnailUrl })
  })
  norm.slice(0, 4).forEach(function (x, i) {
    console.log('   [' + i + '] ' + String(x.title || '').slice(0, 30) + ' dur=' + x.dur + ' | ext=' + (extOf(x.murl) || '-') + ' ' + String(x.murl).slice(0, 84))
  })
  const usable = norm.filter(function (x) { return okExt(x.murl, QQ_VDO) })
  console.log('  ⇒ 格式达标 ' + usable.length + '/' + norm.length)
  return usable
}

// ═══ 4. B 站（带 buvid Cookie）═══
async function probeBilibili(k) {
  console.log('\n▸ [视频] api.bilibili.com 搜索（首次 412 后补 Cookie 重试）')
  const base = 'https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=' + encodeURIComponent(k) + '&page=1'
  let r = await get(base, { Referer: 'https://www.bilibili.com/' })
  console.log('  裸请求 HTTP ' + r.status + '  ' + r.text.slice(0, 60).replace(/\s+/g, ' '))
  if (r.status === 412) {
    const cov = await get('https://www.bilibili.com/', {}, 10000)
    const ck = (cov.text.match(/buvid3=([^;"]+)/) || [])[1]
    console.log('  取 buvid3: ' + (ck ? ck.slice(0, 20) + '...' : '(未取到)'))
    r = await get(base, { Referer: 'https://www.bilibili.com/', Cookie: ck ? 'buvid3=' + ck : '' })
    console.log('  带 Cookie 重试 HTTP ' + r.status + '  bytes=' + r.text.length)
  }
  try {
    const j = JSON.parse(r.text)
    const list = (j && j.data && j.data.result) || []
    console.log('  结果数=' + list.length + '  code=' + j.code)
    list.slice(0, 3).forEach(function (x, i) {
      console.log('   [' + i + '] ' + String(x.title || '').replace(/<[^>]+>/g, '').slice(0, 30) + ' bvid=' + x.bvid + ' pic=' + String(x.pic).slice(0, 50))
    })
    console.log('  ⇒ 注：B 站只有业务页(bvid)，无 mp4 直链（DASH 分片+防盗链），不可直接推送 QQ')
  } catch (e) { console.log('  非 JSON（风控页）') }
}

// ═══ 5. 音频：复用既有 music/search 的可行性对照 ═══
function noteAudio() {
  console.log('\n▸ [音频] 复用既有音乐链路（无需新源）')
  console.log('  事实：qq-bot-api 已有 music/search（web-music-api，netease/kuwo/migu，境内可达）')
  console.log('        + handleMusicGetUrl 取流后上传云存储 → getTempFileURL 得到 QQ 可拉取的 https 直链（mp3）。')
  console.log('  ⇒ 音频搜索直接复用该链路即可，无需引入新数据源。')
}

;(async function () {
  console.log('=== 富媒体「网上搜索」境内数据源实测 ===  关键词: ' + kw)
  const img360 = await probe360Image(kw)
  const imgBing = await probeBingImage(kw)
  const vdoBing = await probeBingVideo(kw)
  await probeBilibili(kw)
  noteAudio()

  console.log('\n' + '═'.repeat(70))
  console.log('【汇总】图片可用源: 360=' + (img360 || []).length + ' 条达标 / BingCN=' + (imgBing || []).length + ' 条达标')
  console.log('        视频可用源: BingCN=' + (vdoBing || []).length + ' 条达标')
  console.log('        音频: 复用 music/search（已上线）')
  console.log('═'.repeat(70))
})().catch(function (e) { console.log('[ERR]', (e && e.stack) || e) })
