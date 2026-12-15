// scripts/probe-media-video.js
// 目标：为富媒体页「搜索网上视频」找到**境内免 Key、能给出可直推 mp4 直链**的源。
// 背景：Bing 视频端点 404、B 站 412 风控、境外源(pexels/pixabay)全部不可达。
// 本脚本实测境内候选：360 视频搜索、搜狗视频、聚合 API(vvhan/pearktrue/tenapi/oioweb)。
// 用法：node scripts/probe-media-video.js [关键词]
'use strict'

const kw = process.argv[2] || '猫'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'

function jline(o) { try { return JSON.stringify(o).slice(0, 260) } catch (e) { return String(o).slice(0, 260) } }
function extOf(u) {
  if (!u) return ''
  const p = String(u).split('?')[0].split('#')[0]
  const m = p.match(/\.([a-zA-Z0-9]{1,6})$/)
  return m ? m[1].toLowerCase() : ''
}

async function get(url, headers, ms) {
  const t0 = Date.now()
  try {
    const r = await fetch(url, { headers: Object.assign({ 'User-Agent': UA, Accept: '*/*' }, headers || {}), redirect: 'follow', signal: AbortSignal.timeout(ms || 12000) })
    const t = await r.text()
    return { status: r.status, ms: Date.now() - t0, text: t, ct: r.headers.get('content-type') || '' }
  } catch (e) { return { status: 0, ms: Date.now() - t0, err: ((e && e.message) || String(e)).slice(0, 70), text: '' } }
}

async function head(url) {
  try {
    const r = await fetch(url, { method: 'GET', headers: { 'User-Agent': UA, Range: 'bytes=0-1023' }, redirect: 'follow', signal: AbortSignal.timeout(12000) })
    return { status: r.status, ct: r.headers.get('content-type') || '', len: r.headers.get('content-length') || '' }
  } catch (e) { return { status: 0, err: ((e && e.message) || '').slice(0, 60) } }
}

// ═══ 1. 360 视频搜索 ═══
async function probe360Video(k) {
  console.log('\n▸ [视频] video.so.com/j')
  for (const path of ['https://video.so.com/j?q=' + encodeURIComponent(k) + '&pn=10&src=srp', 'https://video.so.com/j?q=' + encodeURIComponent(k) + '&pn=10']) {
    const r = await get(path, { Referer: 'https://video.so.com/' })
    console.log('  ' + r.status + ' ' + r.ms + 'ms bytes=' + r.text.length + '  ' + (r.err || '') + '  ' + r.text.slice(0, 80).replace(/\s+/g, ' '))
    if (r.status === 200 && r.text.trim().slice(0, 1) === '{') {
      let j = null; try { j = JSON.parse(r.text) } catch (e) {}
      if (j) {
        const list = j.list || j.data || j.result || []
        console.log('  list=' + (Array.isArray(list) ? list.length : 'n/a') + ' keys=' + Object.keys(j).slice(0, 8).join(','))
        if (Array.isArray(list) && list[0]) {
          console.log('  首条字段: ' + Object.keys(list[0]).join(','))
          console.log('  首条: ' + jline(list[0]))
        }
      }
    }
  }
}

// ═══ 2. 聚合 API 候选（返回直链 mp4 的短视频接口）═══
async function probeApis(k) {
  const cands = [
    ['vvhan-mp4', 'https://api.vvhan.com/api/video/mp4'],
    ['vvhan-video', 'https://api.vvhan.com/api/video?type=json'],
    ['pearktrue-video', 'https://api.pearktrue.cn/api/video/'],
    ['pearktrue-video2', 'https://api.pearktrue.cn/api/video/mp4.php'],
    ['oioweb-video', 'https://api.oioweb.cn/api/video/mp4'],
    ['tenapi-dy', 'https://tenapi.cn/v2/douyinvideo?url=' + encodeURIComponent('https://v.douyin.com/test/')],
  ]
  for (const c of cands) {
    const r = await get(c[1], {}, 12000)
    const isJson = r.text.trim().slice(0, 1) === '{' || r.text.trim().slice(0, 1) === '['
    console.log('\n▸ [视频] ' + c[0] + ' → ' + r.status + ' ' + r.ms + 'ms bytes=' + r.text.length + ' ct=' + (r.ct || '-'))
    console.log('  ' + (r.err || '') + ' ' + (isJson ? jline(JSON.parse(r.text)) : r.text.slice(0, 140).replace(/\s+/g, ' ')))
  }
}

// ═══ 3. 搜狗图片（作为图片第二/第三源备用）═══
async function probeSogouPic(k) {
  console.log('\n▸ [图片备用] pic.sogou.com/napi')
  const url = 'https://pic.sogou.com/napi/pc/searchList?mode=1&start=0&xml_len=10&query=' + encodeURIComponent(k)
  const r = await get(url, { Referer: 'https://pic.sogou.com/' })
  console.log('  ' + r.status + ' ' + r.ms + 'ms bytes=' + r.text.length + '  ' + (r.err || '') + '  ' + r.text.slice(0, 100).replace(/\s+/g, ' '))
  if (r.status === 200 && r.text.trim().slice(0, 1) === '{') {
    let j = null; try { j = JSON.parse(r.text) } catch (e) {}
    if (j) {
      const items = (j.data && j.data.items) || j.items || []
      console.log('  items=' + items.length)
      if (items[0]) { console.log('  首条字段: ' + Object.keys(items[0]).join(',')); console.log('  首条: ' + jline(items[0])) }
    }
  }
}

// ═══ 4. 若拿到 mp4 直链，验证 QQ 能否拉取 ═══
async function verifyMp4(url) {
  const h = await head(url)
  console.log('  直链可达性: HTTP ' + h.status + ' ct=' + (h.ct || '-') + ' len=' + (h.len || '-') + ' ' + (h.err || ''))
  console.log('  ⇒ QQ file_type=2 只接 mp4/mov；ct 需为 video/mp4 或 octet-stream')
}

;(async function () {
  console.log('=== 富媒体「网上视频」源实测 ===  关键词: ' + kw)
  await probe360Video(kw)
  await probeSogouPic(kw)
  await probeApis(kw)
})()
