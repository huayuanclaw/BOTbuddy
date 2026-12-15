'use strict'
/* eslint-disable no-console */
// scripts/probe-bili-video.js
// B 站视频链路探针（可复用）：验证「免登录 → 搜索 → 取 mp4 直链 → QQ 服务端可裸拉」是否仍成立。
//
// 为什么锁定 B 站（2026-09-27 实测，其余 8 条路全部排除）：
//   · Bing 视频搜索 / Bing qft=video_filter-mp4 / Bing riverview —— murl 恒为观看页，整页 0 个 .mp4
//   · 搜狗 /vc/np 聚合播放页 —— 判定为第三方站，拒
//   · 百度 sf/vsearch —— 191KB HTML 但 0 个 mp4
//   · 抖音分享页（PC / iOS / Bytespider / Baiduspider / Sogou / 360Spider UA）—— _ROUTER_DATA 只剩 loaderData
//   · 抖音 iteminfo —— 200 但 0 字节；抖音 play 接口 —— 0 字节
//   · 网易云 MV 搜索 code=400；QQ 音乐 MV 全端点 404
//   · 微博（m.weibo.cn / weibo.com / visitor cookie）—— 需登录态（ok:-100）
//   · 央视 search.php —— 拿不到 pid
//   ⇒ B 站是唯一「免登录 + 免签名 + 直链可被第三方服务端裸拉」的视频源。
//
// 用法：node scripts/probe-bili-video.js [关键词]
// 退出码：0 = 全链路可用；1 = 有环节失败（同时打印失败环节）
const KW = process.argv[2] || '猫和老鼠'
const PC_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'
const REF = 'https://www.bilibili.com/'

let bad = 0
function step(name, okFlag, detail) {
  console.log((okFlag ? '  ✅ ' : '  ❌ ') + name + (detail ? '  ' + detail : ''))
  if (!okFlag) bad++
}
async function req(url, headers, ms) {
  const t0 = Date.now()
  try {
    const r = await fetch(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(ms || 9000) })
    const buf = Buffer.from(await r.arrayBuffer())
    return { status: r.status, ms: Date.now() - t0, ct: r.headers.get('content-type') || '', buf, sc: r.headers.get('set-cookie') || '' }
  } catch (e) { return { status: 0, ms: Date.now() - t0, ct: '', buf: Buffer.alloc(0), err: String((e && e.message) || e).slice(0, 70), sc: '' } }
}
function jar(sc) {
  return String(sc || '').split(/,(?=[^;]+=)/).map(s => s.split(';')[0].trim()).filter(Boolean).join('; ')
}

;(async () => {
  console.log('\n===== B 站视频链路探针 =====  关键词: ' + KW + '\n')

  // ① 免登录拿 buvid3（搜索接口的准入凭证，缺则 412）
  const home = await req(REF, { 'User-Agent': PC_UA })
  const ck = jar(home.sc)
  step('① 首页取 buvid3（免登录）', home.status === 200 && /buvid3/.test(ck), 'cookie=' + ck.slice(0, 60))
  const H = { 'User-Agent': PC_UA, Referer: REF, Accept: 'application/json, text/plain, */*', ...(ck ? { Cookie: ck } : {}) }

  // ② 搜索
  const s = await req('https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=' +
    encodeURIComponent(KW) + '&page=1&page_size=20', H)
  let sj = null
  try { sj = JSON.parse(s.buf.toString('utf8')) } catch (_) {}
  const arr = (sj && sj.data && sj.data.result) || []
  step('② 搜索返回结果（code=0）', sj && sj.code === 0 && arr.length > 0, 'code=' + (sj && sj.code) + ' 条数=' + arr.length)
  if (!arr.length) { console.log('\n❌ 链路中断于搜索\n'); process.exit(1) }
  const first = arr[0]
  console.log('     首条: ' + String(first.title || '').replace(/<[^>]+>/g, '').slice(0, 40) +
    ' | duration=' + first.duration + ' | bvid=' + first.bvid)

  // ③ view 拿 cid
  const v = await req('https://api.bilibili.com/x/web-interface/view?bvid=' + first.bvid, H)
  let vj = null
  try { vj = JSON.parse(v.buf.toString('utf8')) } catch (_) {}
  const cid = vj && vj.data && vj.data.cid
  step('③ view 拿 cid', !!cid, 'cid=' + cid + ' 标题=' + ((vj && vj.data && vj.data.title) || '').slice(0, 26))

  // ④ playurl 拿真 mp4 直链 + size
  const p = await req('https://api.bilibili.com/x/player/playurl?bvid=' + first.bvid + '&cid=' + cid +
    '&qn=16&fnval=0&platform=html5&high_quality=0', H)
  let pj = null
  try { pj = JSON.parse(p.buf.toString('utf8')) } catch (_) {}
  const durl = pj && pj.data && pj.data.durl && pj.data.durl[0]
  const sizeMB = durl ? durl.size / 1048576 : 0
  const soft = 30
  step('④ playurl 返回 mp4 直链 + size', !!(durl && durl.url),
    sizeMB ? (sizeMB.toFixed(1) + 'MB → ' + (sizeMB <= soft ? '内嵌播放 inline ✅' : '超 30MB 软限 → 文件卡片 ⚠️')) : '')

  // ⑤ 关键：模拟 QQ 服务端裸拉（不带 Referer）—— 决定「走 URL 上传」还是「必须云函数分片」
  if (durl && durl.url) {
    const t0 = Date.now()
    const r = await fetch(durl.url, {
      headers: { 'User-Agent': 'QQBot/1.0', Range: 'bytes=0-2047' },
      redirect: 'follow', signal: AbortSignal.timeout(9000),
    })
    const b = Buffer.from(await r.arrayBuffer())
    const mp4 = b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70
    step('⑤ 无 Referer 裸拉（QQ 服务端可直取？）',
      (r.status === 200 || r.status === 206) && mp4,
      'HTTP ' + r.status + ' ' + (r.headers.get('content-type') || '-') + ' ' + (mp4 ? 'ftyp(MP4) ✅' : '非 MP4 ❌') + ' ' + (Date.now() - t0) + 'ms')
    // ⑥ 实测下载速率（估云函数分片方案的可行性：15s 预算能下多少）
    const t1 = Date.now()
    const dl = await req(durl.url, { 'User-Agent': PC_UA, Referer: REF, Range: 'bytes=0-4194303' }, 15000)
    const sec = (Date.now() - t1) / 1000
    step('⑥ 估算下载速率（分片兜底可行性）', dl.status === 206 || dl.status === 200,
      dl.buf.length + 'B / ' + sec.toFixed(1) + 's = ' + (dl.buf.length / 1048576 / (sec || 1)).toFixed(1) + ' MB/s')
  }

  console.log('\n' + (bad === 0
    ? '✅ 全链路可用：B 站搜索 → mp4 直链 → QQ 可裸拉（URL 上传主路成立）'
    : '❌ 有 ' + bad + ' 个环节失败，链路需重新评估') + '\n')
  process.exit(bad === 0 ? 0 : 1)
})()
