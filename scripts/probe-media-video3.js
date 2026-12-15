// scripts/probe-media-video3.js
// 目标：定向确认「能否拿到可直接推 QQ(file_type=2) 的 mp4 直链」。
// 已知：Bing 视频搜索只给观看页(iqiyi/bilibili)，聚合 API 域名 DNS 不通，B 站 412。
// 本轮试：Bing 视频块全字段扫描(.mp4?)、百度视频搜索、好看视频、搜狗视频、微博视频。
// 用法：node scripts/probe-media-video3.js [关键词]
'use strict'

const kw = process.argv[2] || '猫'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'
function jline(o) { try { return JSON.stringify(o) } catch (e) { return String(o) } }
function decodeEnt(s) { return String(s).replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, '&') }
function pickM(html, limit) { const out = []; const re = /m="([^"]{20,4000})"/g; let m; while ((m = re.exec(html)) && out.length < limit) { try { out.push(JSON.parse(decodeEnt(m[1]))) } catch (e) {} } return out }

async function get(url, headers, ms) {
  const t0 = Date.now()
  try {
    const r = await fetch(url, { headers: Object.assign({ 'User-Agent': UA, Accept: '*/*' }, headers || {}), redirect: 'follow', signal: AbortSignal.timeout(ms || 12000) })
    return { status: r.status, ms: Date.now() - t0, text: await r.text(), ct: r.headers.get('content-type') || '' }
  } catch (e) { return { status: 0, ms: Date.now() - t0, err: ((e && e.message) || String(e)).slice(0, 70), text: '' } }
}

// 递归找对象里所有值中含 .mp4 的
function findMp4(o, path, out) {
  if (!o || typeof o !== 'object') return
  for (const k in o) {
    const v = o[k]
    if (typeof v === 'string' && /\.mp4(\?|$)/i.test(v)) out.push(path + '.' + k + ' = ' + v.slice(0, 110))
    else if (v && typeof v === 'object') findMp4(v, path + '.' + k, out)
  }
}

async function bingVideoMp4(k) {
  console.log('\n▸ [视频] Bing 视频块全字段扫描 .mp4')
  const r = await get('https://cn.bing.com/videos/search?q=' + encodeURIComponent(k), { Referer: 'https://cn.bing.com/' })
  const arr = pickM(r.text, 120)
  console.log('  ' + r.status + ' bytes=' + r.text.length + ' 块=' + arr.length)
  let hits = []
  arr.forEach(function (o, i) { const a = []; findMp4(o, '[' + i + ']', a); hits = hits.concat(a) })
  console.log('  含 .mp4 的字段数=' + hits.length)
  hits.slice(0, 6).forEach(function (h) { console.log('   ' + h) })
  if (arr[0]) console.log('  首块完整: ' + jline(arr[0]).slice(0, 500))
}

async function baiduVideo(k) {
  console.log('\n▸ [视频] 百度视频搜索 sv.baidu.com / 好看')
  const cands = [
    ['sv-baidu', 'https://sv.baidu.com/vsearch/video?query=' + encodeURIComponent(k) + '&rn=20'],
    ['haokan-api', 'https://haokan.baidu.com/web/api/video/getQ?query=' + encodeURIComponent(k) + '&rn=20'],
    ['haokan-search', 'https://haokan.baidu.com/web/search/api?query=' + encodeURIComponent(k) + '&rn=20'],
  ]
  for (const c of cands) {
    const r = await get(c[1], { Referer: 'https://haokan.baidu.com/' })
    const isJson = r.text.trim().slice(0, 1) === '{'
    console.log('  ' + c[0] + ' → ' + r.status + ' ' + r.ms + 'ms bytes=' + r.text.length + ' json=' + isJson + ' ' + (r.err || ''))
    if (isJson) { let j = null; try { j = JSON.parse(r.text) } catch (e) {} if (j) { const a = []; findMp4(j, '', a); console.log('    keys=' + Object.keys(j).slice(0, 8).join(',')); console.log('    含 mp4=' + a.length + (a[0] ? ' 例: ' + a[0].slice(0, 120) : '')) } }
    else console.log('    ' + r.text.slice(0, 110).replace(/\s+/g, ' '))
  }
}

async function sogouVideo(k) {
  console.log('\n▸ [视频] 搜狗视频 v.sogou.com')
  const cands = [
    ['sogou-v', 'https://v.sogou.com/api/v1/search?q=' + encodeURIComponent(k) + '&pn=20'],
    ['sogou-v2', 'https://v.sogou.com/pic/searchList?query=' + encodeURIComponent(k)],
    ['sogou-vpage', 'https://v.sogou.com/v?query=' + encodeURIComponent(k)],
  ]
  for (const c of cands) {
    const r = await get(c[1], { Referer: 'https://v.sogou.com/' })
    console.log('  ' + c[0] + ' → ' + r.status + ' ' + r.ms + 'ms bytes=' + r.text.length + ' ' + (r.err || '') + ' ' + r.text.slice(0, 90).replace(/\s+/g, ' '))
  }
}

async function weiboVideo(k) {
  console.log('\n▸ [视频] 微博视频搜索')
  const r = await get('https://weibo.com/ajax/side/search?q=' + encodeURIComponent(k), { Referer: 'https://weibo.com/' })
  console.log('  ' + r.status + ' ' + r.ms + 'ms bytes=' + r.text.length + ' ' + (r.err || '') + ' ' + r.text.slice(0, 120).replace(/\s+/g, ' '))
}

;(async function () {
  console.log('=== 「可直接推 QQ 的 mp4 直链」定向探测 ===  关键词: ' + kw)
  await bingVideoMp4(kw)
  await baiduVideo(kw)
  await sogouVideo(kw)
  await weiboVideo(kw)
})()
