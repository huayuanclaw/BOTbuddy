// scripts/probe-media-video2.js
// 目标：继续为「网上视频」找境内可用源。重点：百度图片/视频、Bing 视频主页面 HTML、其他 360 端点。
// 用法：node scripts/probe-media-video2.js [关键词]
'use strict'

const kw = process.argv[2] || '猫'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'
function jline(o) { try { return JSON.stringify(o).slice(0, 300) } catch (e) { return String(o).slice(0, 300) } }

async function get(url, headers, ms, asBuffer) {
  const t0 = Date.now()
  try {
    const r = await fetch(url, { headers: Object.assign({ 'User-Agent': UA, Accept: '*/*' }, headers || {}), redirect: 'follow', signal: AbortSignal.timeout(ms || 12000) })
    const t = asBuffer ? ('[binary ' + (await r.arrayBuffer()).byteLength + 'B]') : await r.text()
    return { status: r.status, ms: Date.now() - t0, text: t, ct: r.headers.get('content-type') || '' }
  } catch (e) { return { status: 0, ms: Date.now() - t0, err: ((e && e.message) || String(e)).slice(0, 70), text: '' } }
}

// ── 1. 百度图片 acjson ──
async function baiduImage(k) {
  console.log('\n▸ [图片] image.baidu.com/search/acjson')
  const url = 'https://image.baidu.com/search/acjson?tn=resultjson_com&logid=1&ipn=rj&ct=201326592&fp=result&word=' + encodeURIComponent(k) + '&pn=0&rn=30&gsm=1e'
  const r = await get(url, { Referer: 'https://image.baidu.com/' })
  console.log('  ' + r.status + ' ' + r.ms + 'ms bytes=' + r.text.length + ' ct=' + (r.ct || '-') + ' ' + (r.err || ''))
  try {
    const j = JSON.parse(r.text)
    const d = (j && j.data) || []
    console.log('  data=' + d.length)
    const f = d.filter(function (x) { return x && (x.thumbURL || x.middleURL || x.objURL) })[0]
    if (f) { console.log('  首条字段: ' + Object.keys(f).join(',').slice(0, 200)); console.log('  样例: ' + jline({ thumbURL: f.thumbURL, middleURL: f.middleURL, objURL: f.objURL, fromPageTitleEnc: f.fromPageTitleEnc, width: f.width, height: f.height })) }
  } catch (e) { console.log('  非 JSON: ' + r.text.slice(0, 100).replace(/\s+/g, ' ')) }
}

// ── 2. Bing 视频主页面（从 HTML 里抓 m="..."）──
function decodeEnt(s) { return String(s).replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>') }
function pickM(html, limit) {
  const out = []; const re = /m="([^"]{20,3000})"/g; let m
  while ((m = re.exec(html)) && out.length < (limit || 60)) { try { out.push(JSON.parse(decodeEnt(m[1]))) } catch (e) {} }
  return out
}
async function bingVideoPage(k) {
  for (const u of [
    'https://cn.bing.com/videos/search?q=' + encodeURIComponent(k) + '&FORM=HDRSC3',
    'https://cn.bing.com/videos/search?q=' + encodeURIComponent(k),
    'https://www.bing.com/videos/search?q=' + encodeURIComponent(k)
  ]) {
    const r = await get(u, { Referer: 'https://cn.bing.com/' })
    const arr = pickM(r.text, 80)
    console.log('\n▸ [视频] ' + u.replace('?q=' + encodeURIComponent(k), '') + ' → ' + r.status + ' ' + r.ms + 'ms bytes=' + r.text.length + ' m块=' + arr.length + ' ' + (r.err || ''))
    if (arr.length) {
      const hasUrl = arr.filter(function (o) { return o.murl || o.mediaUrl || o.contentUrl || o.videoUrl })
      console.log('  含媒体字段块=' + hasUrl.length + '  首块字段: ' + Object.keys(arr[0]).join(',').slice(0, 200))
      hasUrl.slice(0, 4).forEach(function (o, i) { console.log('   [' + i + '] ' + jline({ t: o.t, murl: o.murl, mediaUrl: o.mediaUrl, contentUrl: o.contentUrl, duration: o.dura || o.duration })) })
      if (hasUrl.length) return
    }
  }
}

// ── 3. 其他 360 / 搜狗端点 ──
async function misc() {
  const cands = [
    ['360-video-api', 'https://api.video.so.com/v1/search?q=' + encodeURIComponent(kw) + '&pn=10'],
    ['360-mp4', 'https://mp4.so.com/j?q=' + encodeURIComponent(kw) + '&pn=10'],
    ['quark', 'https://api.quark.cn/v1/search'],
    ['vvhan-host', 'https://api.vvhan.com/'],
    ['pearktrue-host', 'https://api.pearktrue.cn/'],
    ['oioweb-host', 'https://api.oioweb.cn/'],
  ]
  for (const c of cands) {
    const r = await get(c[1], {}, 10000)
    console.log('\n▸ [杂] ' + c[0] + ' → ' + r.status + ' ' + r.ms + 'ms bytes=' + r.text.length + ' ' + (r.err || ''))
    console.log('  ' + r.text.slice(0, 130).replace(/\s+/g, ' '))
  }
}

;(async function () {
  console.log('=== 富媒体「网上视频」源实测 v2 ===  关键词: ' + kw)
  await baiduImage(kw)
  await bingVideoPage(kw)
  await misc()
})()
