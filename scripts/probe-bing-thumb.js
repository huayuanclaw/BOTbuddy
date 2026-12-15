// scripts/probe-bing-thumb.js
// 目标：确认 Bing 视频/图片结果里 thid 拼出的缩略图 URL 是否可达（避免前端全是裂图）。
// 用法：node scripts/probe-bing-thumb.js [关键词]
'use strict'
const kw = process.argv[2] || '猫'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'
function decodeEnt(s) { return String(s).replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, '&') }
function pickM(html, limit) { const out = []; const re = /m="([^"]{20,4000})"/g; let m; while ((m = re.exec(html)) && out.length < limit) { try { out.push(JSON.parse(decodeEnt(m[1]))) } catch (e) {} } return out }

async function get(url, headers, ms) {
  try { const r = await fetch(url, { headers: Object.assign({ 'User-Agent': UA }, headers || {}), signal: AbortSignal.timeout(ms || 10000) }); return { s: r.status, ct: r.headers.get('content-type') || '', len: r.headers.get('content-length') || '' } } catch (e) { return { s: 0, err: ((e && e.message) || '').slice(0, 60) } }
}

;(async function () {
  console.log('=== Bing 缩略图 URL 拼法实测 ===  关键词: ' + kw)
  const r = await fetch('https://cn.bing.com/videos/search?q=' + encodeURIComponent(kw), { headers: { 'User-Agent': UA } })
  const html = await r.text()
  const arr = pickM(html, 8)
  console.log('视频块 ' + arr.length + ' 个；首块: ' + JSON.stringify(arr[0]).slice(0, 320))
  const thids = arr.map(function (o) { return o.thid }).filter(Boolean).slice(0, 3)
  for (const t of thids) {
    for (const cand of [
      'https://www.bing.com/th?id=' + t + '&w=320&h=180&c=7&rs=1&p=0&o=5&pid=1.7',
      'https://tse1.mm.bing.net/th?id=' + t + '&w=320&h=180&c=7',
      'https://www.bing.com/th?id=' + t,
    ]) {
      const h = await get(cand)
      console.log('  ' + String(h.s).padEnd(4) + ' ct=' + String(h.ct).padEnd(14) + ' len=' + String(h.len).padStart(8) + '  ' + cand.slice(0, 96) + ' ' + (h.err || ''))
    }
    console.log('  ---')
  }
  // 图片块也看下 turl（Bing 图片自带缩略图直链）
  const ir = await fetch('https://cn.bing.com/images/async?q=' + encodeURIComponent(kw) + '&first=0&count=10&mmasync=1', { headers: { 'User-Agent': UA, Referer: 'https://cn.bing.com/images/search?q=' + encodeURIComponent(kw) } })
  const ihtml = await ir.text()
  const iarr = pickM(ihtml, 5)
  console.log('图片块首块的 murl/turl: ' + JSON.stringify({ t: iarr[0] && iarr[0].t, murl: iarr[0] && iarr[0].murl, turl: iarr[0] && iarr[0].turl }).slice(0, 300))
})()
