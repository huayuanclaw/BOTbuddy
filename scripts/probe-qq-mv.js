// scripts/probe-qq-mv.js
// 路径 C 可行性实测：取一条真实 QQ 音乐 MV 地址 + 看体积。
// 逻辑：① 极简参数拿歌手 singerMID → ② 专用 MV 端点取 MV 列表 → ③ 取 MV 播放地址 → ④ 探体积。
// 用法：node scripts/probe-qq-mv.js [关键词]
'use strict'

const MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 9_1 like Mac OS X) AppleWebKit/601.1.46 (KHTML, like Gecko) Version/9.0 Mobile/13B143 Safari/601.1'
const kw = process.argv[2] || '周杰伦'
const H = { 'User-Agent': MOBILE_UA, Referer: 'http://y.qq.com' }
const COMM = { cv: 4747474, ct: 24, format: 'json', inCharset: 'utf-8', outCharset: 'utf-8', notice: 0, platform: 'yqq.json', needNewCode: 1, uin: 0 }

function jline(o) { try { return JSON.stringify(o) } catch (e) { return String(o) } }
async function getJson(url, headers) {
  const r = await fetch(url, { headers, signal: AbortSignal.timeout(8000) })
  const t = await r.text()
  try { return { status: r.status, json: JSON.parse(t) } } catch (e) { return { status: r.status, json: null, raw: t.slice(0, 200) } }
}
async function postJson(url, body, headers) {
  const r = await fetch(url, { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, headers), body: JSON.stringify(body), signal: AbortSignal.timeout(8000) })
  const t = await r.text()
  try { return { status: r.status, json: JSON.parse(t) } } catch (e) { return { status: r.status, json: null, raw: t.slice(0, 200) } }
}

async function mvUrl(mvid) {
  const fname = 'M000' + mvid + '.mp4'
  const attempts = [
    ['music.vkey.GetVkey/UrlGetVkey', { module: 'music.vkey.GetVkey', method: 'UrlGetVkey', param: { guid: String(Date.now()), songmid: [mvid], songtype: [1], uin: '0', loginflag: 1, platform: '20', filename: [fname] } }],
    ['MvUrlGetVkey/GetMVUrl', { module: 'MvUrlGetVkey', method: 'GetMVUrl', param: { guid: String(Date.now()), songmid: [mvid], songtype: [1], uin: '0', loginflag: 1, platform: '20', filename: [fname] } }],
    ['MvUrlGetVkey/GetUrl', { module: 'MvUrlGetVkey', method: 'GetUrl', param: { guid: String(Date.now()), songmid: [mvid], filename: [fname] } }]
  ]
  const out = []
  for (const [name, req] of attempts) {
    const r = await postJson('https://u.y.qq.com/cgi-bin/musicu.fcg', { comm: COMM, req_1: req }, H)
    const info = r.json && r.json.req_1
    const d = (info && info.data) || {}
    let purl = ''
    try { purl = ((d.midurlinfo || [])[0] || {}).purl || '' } catch (e) {}
    if (!purl) { try { purl = ((d.url_info || [])[0] || {}).purl || '' } catch (e) {} }
    if (!purl) purl = d.purl || ''
    out.push({ name, code: r.json && r.json.code, subcode: info && info.code, purl: purl ? purl.slice(0, 90) : '', dataKeys: Object.keys(d).join(',') })
    if (purl) return { url: purl.indexOf('http') === 0 ? purl : ('https://ws.stream.qqmusic.qq.com/' + purl), via: name, attempts: out }
  }
  return { url: '', attempts: out }
}

async function probeSize(url) {
  let len = 0, type = '', status = 0
  try {
    const r = await fetch(url, { method: 'HEAD', headers: H, signal: AbortSignal.timeout(8000) })
    status = r.status; len = Number(r.headers.get('content-length') || 0); type = r.headers.get('content-type') || ''
  } catch (e) {}
  if (!len) {
    try {
      const r2 = await fetch(url, { headers: Object.assign({ Range: 'bytes=0-0' }, H), signal: AbortSignal.timeout(8000) })
      status = status || r2.status
      const m = (r2.headers.get('content-range') || '').match(/\/(\d+)$/)
      if (m) len = Number(m[1])
      type = type || r2.headers.get('content-type') || ''
    } catch (e) {}
  }
  return { status, len, type }
}

;(async function () {
  console.log('=== 路径C实测：QQ音乐MV ===  关键词:', kw)

  // ⓪ 先验证 QQ 音乐"音频"取流是否可用（用户方案依赖 QQ 音乐源，web-music-api 走的就是这条）
  try {
    const ar = await getJson('http://c.y.qq.com/soso/fcgi-bin/search_for_qq_cp?w=' + encodeURIComponent(kw) + '&format=json&p=1&n=3', H)
    const songs = (ar.json && ar.json.data && ar.json.data.song && ar.json.data.song.list) || []
    console.log('[0] QQ 音频搜索命中 ' + songs.length + ' 首')
    if (songs.length) {
      const mid = songs[0].songmid
      const fname = 'M800' + mid + mid + '.mp3'
      const body = { comm: COMM, req_1: { module: 'music.vkey.GetVkey', method: 'UrlGetVkey', param: { guid: String(Date.now()), songmid: [mid], songtype: [0], uin: '0', loginflag: 1, platform: '20', filename: [fname] } } }
      const r = await postJson('https://u.y.qq.com/cgi-bin/musicu.fcg', body, H)
      const purl = ((((r.json || {}).req_1 || {}).data || {}).midurlinfo || [{}])[0].purl || ''
      console.log('    首曲 ' + songs[0].songname + ' → vkey purl=' + (purl ? purl.slice(0, 80) : '(空 → VIP/登录受限，无法播放)'))
    }
  } catch (e) { console.log('[0] ERR ' + (e && e.message)) }

  // ① 拿歌手 singerMID（t=9 = 歌手搜索，极简参数才有数据）
  const s = await getJson('https://c.y.qq.com/soso/fcgi-bin/client_search_cp?w=' + encodeURIComponent(kw) + '&format=json&p=1&n=5&t=9', H)
  const sl = (s.json && s.json.data && s.json.data.singer && s.json.data.singer.list) || []
  console.log('[1] 歌手命中 ' + sl.length + ' 位')
  if (!sl.length) { console.log('[X] 连歌手都搜不到，终止'); return }
  const smid = sl[0].singerMID
  console.log('    首个: ' + sl[0].singerName + ' (' + smid + ')')

  // ② 专用 MV 端点取 MV 列表
  const eps = [
    ['fcg_mvsinger_mvlist(极简)', 'https://c.y.qq.com/mv/fcgi-bin/fcg_mvsinger_mvlist.fcg?singer_mid=' + smid + '&begin=0&num=5&format=json'],
    ['fcg_mvsinger_mvlist(全参)', 'https://c.y.qq.com/mv/fcgi-bin/fcg_mvsinger_mvlist.fcg?ct=24&qqmusic_ver=1298&new_json=1&singer_mid=' + smid + '&begin=0&num=5&format=json&platform=yqq.json&needNewCode=0&inCharset=utf8&outCharset=utf-8'],
    ['fcg_search_mv', 'https://c.y.qq.com/mv/fcgi-bin/fcg_search_mv.fcg?w=' + encodeURIComponent(kw) + '&format=json&p=1&n=5'],
    ['fcg_tag_mvlist', 'https://c.y.qq.com/mv/fcgi-bin/fcg_tag_mvlist.fcg?tagid=1&begin=0&num=5&format=json']
  ]
  let mv = null, mvEp = ''
  for (const [label, ep] of eps) {
    try {
      const r = await getJson(ep, H)
      const d = (r.json && r.json.data) || {}
      const list = d.list || d.mvlist || (d.mv && d.mv.list) || []
      console.log('[2:' + label + '] status=' + r.status + ' code=' + (r.json && r.json.code) + ' n=' + list.length + ' keys=' + Object.keys(d).join(','))
      if (list.length) { mv = list[0]; mvEp = label; break }
    } catch (e) { console.log('[2:' + label + '] ERR ' + (e && e.message)) }
  }
  if (!mv) { console.log('[X] 无任何 MV 端点返回列表 → QQ音乐 MV 搜索不可得'); return }
  const mvid = mv.v_id || mv.vid || mv.mvid || ''
  console.log('[2] 命中端点 ' + mvEp + '，首条原始: ' + jline(mv).slice(0, 300))
  console.log('    mvid = ' + mvid + '  name=' + (mv.mv_name || mv.name) + '  duration=' + mv.duration)
  if (!mvid) { console.log('[X] 无 mvid'); return }

  // ③ 取 MV 播放地址
  const u = await mvUrl(mvid)
  console.log('[3] 取流尝试: ' + jline(u.attempts))
  if (!u.url) { console.log('[X] 未取到 MV 地址（多需 VIP/登录态）'); return }
  console.log('[OK] MV 地址(' + u.via + '): ' + u.url.slice(0, 180))

  // ④ 探体积
  const sz = await probeSize(u.url)
  console.log('[4] 体积: ' + jline({ status: sz.status, bytes: sz.len, MB: sz.len ? (sz.len / 1048576).toFixed(2) : '?', type: sz.type }))
  console.log(sz.len && sz.len > 30 * 1048576 ? '⚠️ 超 file_type=2 的 30MB 软限' : '✅ 在 30MB 软限内')
})().catch((e) => console.log('[ERR]', (e && e.message) || e))
