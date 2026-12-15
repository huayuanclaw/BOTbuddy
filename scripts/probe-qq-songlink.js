// scripts/probe-qq-songlink.js
// 目标：确定「点开就能用 QQ音乐播放」的歌曲链接形态。
// 步骤：① 按「歌名 歌手」搜 QQ音乐拿到 songmid → ② 逐个候选链接实测可达性与落地形态。
// 用法：node scripts/probe-qq-songlink.js "晴天 周杰伦"
'use strict'

const MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 15_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.0 Mobile/15E148 Safari/604.1'
const PC_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'
const kw = process.argv[2] || '晴天 周杰伦'
const H = { 'User-Agent': MOBILE_UA, Referer: 'http://y.qq.com' }

function jline(o) { try { return JSON.stringify(o) } catch (e) { return String(o) } }

async function getJson(url, headers) {
  try {
    const r = await fetch(url, { headers: headers || H, signal: AbortSignal.timeout(8000) })
    const t = await r.text()
    try { return { status: r.status, json: JSON.parse(t) } } catch (e) { return { status: r.status, json: null } }
  } catch (e) { return { status: 0, err: (e && e.message) || String(e) } }
}

// ── ① 搜索：优先极简参数（实测全参数会被风控返回 0 条）──
async function searchSong(kw) {
  const eps = [
    ['search_for_qq_cp(极简)', 'http://c.y.qq.com/soso/fcgi-bin/search_for_qq_cp?w=' + encodeURIComponent(kw) + '&format=json&p=1&n=5'],
    ['client_search_cp(极简)', 'https://c.y.qq.com/soso/fcgi-bin/client_search_cp?w=' + encodeURIComponent(kw) + '&format=json&p=1&n=5'],
    ['client_search_cp(t=0)', 'https://c.y.qq.com/soso/fcgi-bin/client_search_cp?w=' + encodeURIComponent(kw) + '&format=json&p=1&n=5&t=0']
  ]
  for (const [name, ep] of eps) {
    const r = await getJson(ep)
    const list = (r.json && r.json.data && r.json.data.song && r.json.data.song.list) || []
    console.log('  [' + name + '] status=' + r.status + ' code=' + (r.json && r.json.code) + ' n=' + list.length)
    if (list.length) {
      return { via: name, list: list.map(function (s) {
        return {
          songmid: s.songmid,
          name: s.songname || s.title,
          singer: (s.singer || []).map(function (x) { return x.name }).join('/'),
          album: (s.albumname || (s.album && s.album.name) || '')
        }
      }) }
    }
  }
  return { via: null, list: [] }
}

// ── ② 候选链接实测：看状态码 / 是否跳转 / 落地是否是可播放页面 ──
async function probeUrl(label, url, ua) {
  const out = { label, url: url.slice(0, 100), status: 0, finalUrl: '', title: '', hasPlayer: false, hasOpenApp: false, bytes: 0 }
  try {
    const r = await fetch(url, { headers: { 'User-Agent': ua || MOBILE_UA, Referer: 'http://y.qq.com' }, redirect: 'follow', signal: AbortSignal.timeout(10000) })
    out.status = r.status
    out.finalUrl = r.url.slice(0, 120)
    const t = await r.text()
    out.bytes = t.length
    const m = t.match(/<title[^>]*>([^<]{0,80})<\/title>/i)
    out.title = m ? m[1].trim() : ''
    out.hasPlayer = /playsong|player|audio|songmid|music\.play/i.test(t)
    out.hasOpenApp = /打开QQ音乐|打开 QQ 音乐|qqmusic:\/\/|openapp/i.test(t)
  } catch (e) { out.err = (e && e.message) || String(e) }
  return out
}

;(async function () {
  console.log('=== QQ音乐歌曲链接形态实测 ===  关键词:', kw)

  console.log('[1] 搜索 QQ音乐')
  const s = await searchSong(kw)
  if (!s.list.length) { console.log('  [X] 搜不到歌，终止'); return }
  console.log('  命中接口: ' + s.via + '，共 ' + s.list.length + ' 条')
  s.list.slice(0, 3).forEach(function (x, i) { console.log('   ' + i + '. ' + x.name + ' - ' + x.singer + '  mid=' + x.songmid) })
  const hit = s.list[0]
  const mid = hit.songmid

  console.log('[2] 候选链接实测（mid=' + mid + '）')
  const cands = [
    ['PC歌曲详情', 'https://y.qq.com/n/ryqq/songDetail/' + mid, PC_UA],
    ['PC歌曲详情(移动UA)', 'https://y.qq.com/n/ryqq/songDetail/' + mid, MOBILE_UA],
    ['旧版歌曲页', 'https://y.qq.com/n/yqq/song/' + mid + '.html', MOBILE_UA],
    ['移动播放页v8', 'https://i.y.qq.com/v8/playsong.html?songmid=' + mid + '&songtype=0', MOBILE_UA],
    ['搜索页', 'https://y.qq.com/n/ryqq/search?w=' + encodeURIComponent(kw), MOBILE_UA]
  ]
  for (const [label, url, ua] of cands) {
    const r = await probeUrl(label, url, ua)
    console.log('  ' + label + ': ' + jline(r))
    if (r.bytes) await new Promise(function (res) { setTimeout(res, 250) })
  }
})().catch(function (e) { console.log('[ERR]', (e && e.message) || e) })
