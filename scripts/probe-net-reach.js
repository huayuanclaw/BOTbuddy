// scripts/probe-net-reach.js
// 目标：分清「境外域名不可达」与「只是慢」，为富媒体搜索源选型提供网络事实依据。
// 用法：node scripts/probe-net-reach.js
'use strict'

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'

const HOSTS = [
  // ── 境外（候选源依赖）──
  ['openverse', 'https://api.openverse.org/v1/images/?q=cat&page_size=1'],
  ['wikimedia', 'https://commons.wikimedia.org/w/api.php?action=query&format=json&titles=Main%20Page'],
  ['archive.org', 'https://archive.org/advancedsearch.php?q=cat&rows=1&output=json'],
  ['wallhaven', 'https://wallhaven.cc/api/v1/search?q=cat'],
  ['unsplash', 'https://unsplash.com/napi/search/photos?query=cat&per_page=1'],
  ['pexels', 'https://api.pexels.com/videos/search?query=cat&per_page=1'],
  ['google', 'https://www.google.com/generate_204'],
  // ── 境内（可用源依赖）──
  ['qq-music', 'https://c.y.qq.com/soso/fcgi-bin/search_for_qq_cp?w=cat&format=json&p=1&n=1'],
  ['weibo', 'https://weibo.com/ajax/side/hotSearch'],
  ['zhihu', 'https://www.zhihu.com/api/v3/feed/topstory/hot-lists/total?limit=1'],
  ['zhihu-60s', 'https://60s.viki.moe/v2/zhihu'], // 2026-09-30 起知乎官方 401 ⇒ 实际主源（免登录聚合）
  ['oioweb', 'https://api.oioweb.cn/api/common/HistoricalToday?month=9&day=27'],
  ['sogou-pic', 'https://pic.sogou.com/napi/pc/searchList?mode=1&start=0&xml_len=3&query=%E7%8C%AB'],
  ['so-image', 'https://image.so.com/j?q=%E7%8C%AB&src=srp&pn=3'],
  ['bing-cn', 'https://cn.bing.com/images/async?q=%E7%8C%AB&first=0&count=5&mmasync=1'],
  ['bilibili', 'https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=%E7%8C%AB&page=1'],
  ['vvhan', 'https://api.vvhan.com/api/wallpaper/views?type=json'],
  ['tenapi', 'https://tenapi.cn/v2/hotlist?type=weibo'],
  ['pearktrue', 'https://api.pearktrue.cn/api/hotlist/weibo.php'],
]

async function probe(name, url, ms) {
  const t0 = Date.now()
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: '*/*' }, redirect: 'follow', signal: AbortSignal.timeout(ms) })
    const t = await r.text()
    return { name, status: r.status, ms: Date.now() - t0, bytes: t.length, head: t.slice(0, 90).replace(/\s+/g, ' ') }
  } catch (e) {
    return { name, status: 0, ms: Date.now() - t0, bytes: 0, err: ((e && e.message) || String(e)).slice(0, 60) }
  }
}

;(async function () {
  const ms = Number(process.env.T || 12000)
  console.log('=== 网络可达性实测（超时 ' + ms + 'ms）===')
  const jobs = HOSTS.map(function (h) { return probe(h[0], h[1], ms) })
  const rs = await Promise.all(jobs)
  rs.forEach(function (r) {
    const flag = r.status >= 200 && r.status < 400 ? '✅' : (r.status ? '⚠️' : '❌')
    console.log(flag + '  ' + r.name.padEnd(12) + ' status=' + String(r.status).padEnd(4) + ' ' + String(r.ms).padStart(6) + 'ms  bytes=' + String(r.bytes).padStart(7) + '  ' + (r.err || r.head))
  })
})().catch(function (e) { console.log('[ERR]', (e && e.stack) || e) })
