// scripts/probe-sub-feed.js —— 订阅推送侧「动态抓取接口」可用性探针
// 目的：在写码前先实测「B站 UP主最新投稿 / 微博博主最新微博」到底哪条路能走通。
// 铁律：绝不凭记忆写第三方接口（本项目已多次因「照文档推断」出错）。
//
// 用法：node scripts/probe-sub-feed.js [biliUid] [weiboUid]
// 输出：每个候选端点的 HTTP 状态 + 关键字段（便于判断该端点是否可用）
const https = require('https')
const http = require('http')

const BILI_UID = process.argv[2] || '1131457022'   // 人民日报（已知 card 接口能取到）
const WEIBO_UID = process.argv[3] || '1642591402'  // 人民日报微博

const UA_DESKTOP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'
const UA_MOBILE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1'

function req(url, headers, timeoutMs) {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve({ ok: false, err: 'TIMEOUT ' + timeoutMs + 'ms' }), timeoutMs || 8000)
    let u
    try { u = new URL(url) } catch (e) { clearTimeout(t); return resolve({ ok: false, err: 'BAD_URL' }) }
    const mod = u.protocol === 'http:' ? http : https
    const r = mod.request({
      method: 'GET', hostname: u.hostname, path: u.pathname + u.search, port: u.port || undefined,
      headers: Object.assign({ 'Accept': '*/*', 'Accept-Language': 'zh-CN,zh;q=0.9' }, headers || {}),
    }, (res) => {
      let buf = ''
      res.setEncoding('utf8')
      res.on('data', (c) => { buf += c })
      res.on('end', () => {
        clearTimeout(t)
        resolve({ ok: res.statusCode >= 200 && res.statusCode < 400, status: res.statusCode, body: buf, headers: res.headers })
      })
    })
    r.on('error', (e) => { clearTimeout(t); resolve({ ok: false, err: 'NET ' + e.message }) })
    r.setTimeout(timeoutMs || 8000, () => { try { r.destroy() } catch (e) {} ; clearTimeout(t); resolve({ ok: false, err: 'SOCKET_TIMEOUT' }) })
    r.end()
  })
}

function head(s, n) { return String(s || '').slice(0, n || 160).replace(/\s+/g, ' ') }
function j(s) { try { return JSON.parse(s) } catch (e) { return null } }

// 先拿 buvid3（B站多数接口需要它做「首次访问」判定）
async function getBuvid() {
  const r = await req('https://www.bilibili.com/', { 'User-Agent': UA_DESKTOP }, 8000)
  const sc = (r.headers && r.headers['set-cookie']) || []
  const hit = sc.find((c) => /buvid3=/.test(c))
  return hit ? hit.split(';')[0] : ''
}

;(async () => {
  console.log('===== 0) 取 B站 buvid3 =====')
  const buvid = await getBuvid()
  console.log('buvid3 =', buvid ? buvid.slice(0, 24) + '…' : '(未取到)')

  const biliCookie = buvid ? (buvid + ';') : ''

  console.log('\n===== 1) B站 · 空间动态 feed（首选）=====')
  {
    const url = 'https://api.bilibili.com/x/polymer/web-dynamic/v1/feed/space?host_mid=' + BILI_UID +
      '&timezone_offset=-480&features=itemOpusStyle'
    const r = await req(url, { 'User-Agent': UA_DESKTOP, 'Referer': 'https://space.bilibili.com/' + BILI_UID, 'Cookie': biliCookie }, 9000)
    const o = j(r.body)
    if (!o) { console.log('status=' + r.status + ' err=' + (r.err || '') + ' body=' + head(r.body, 200)) }
    else {
      const items = (o.data && o.data.items) || []
      console.log('status=' + r.status + ' code=' + o.code + ' message=' + o.message + ' items=' + items.length)
      items.slice(0, 3).forEach((it, i) => {
        const md = (it.modules && it.modules.module_dynamic) || {}
        const au = (it.modules && it.modules.module_author) || {}
        const arch = md.major && md.major.archive
        console.log('  [' + i + '] id_str=' + it.id_str + ' type=' + it.type + ' time=' + (au.pub_ts || '') +
          ' author=' + head(au.name, 20) + ' text=' + head(md.desc && md.desc.text, 70))
        if (arch) console.log('        archive bvid=' + arch.bvid + ' title=' + head(arch.title, 60) + ' cover=' + head(arch.cover, 60))
        if (md.major && md.major.draw) console.log('        draw items=' + ((md.major.draw.items || []).length))
      })
    }
  }

  console.log('\n===== 2) B站 · 投稿列表 arc/search（备选，可能需 wbi/风控）=====')
  {
    const url = 'https://api.bilibili.com/x/space/arc/search?mid=' + BILI_UID + '&ps=5&pn=1&order=pubdate&jsonp=jsonp'
    const r = await req(url, { 'User-Agent': UA_DESKTOP, 'Referer': 'https://space.bilibili.com/' + BILI_UID, 'Cookie': biliCookie }, 9000)
    const o = j(r.body)
    console.log('status=' + r.status + ' code=' + (o && o.code) + ' message=' + (o && o.message) + ' body=' + head(r.body, 120))
  }

  console.log('\n===== 3) B站 · WBI 版投稿 arc/search（第三备选）=====')
  {
    const url = 'https://api.bilibili.com/x/space/wbi/arc/search?mid=' + BILI_UID + '&ps=5&pn=1&order=pubdate'
    const r = await req(url, { 'User-Agent': UA_DESKTOP, 'Referer': 'https://space.bilibili.com/' + BILI_UID, 'Cookie': biliCookie }, 9000)
    const o = j(r.body)
    console.log('status=' + r.status + ' code=' + (o && o.code) + ' message=' + (o && o.message))
  }

  console.log('\n===== 4) 微博 · m.weibo.cn getIndex（containerid=107603+uid）=====')
  {
    const url = 'https://m.weibo.cn/api/container/getIndex?type=uid&value=' + WEIBO_UID + '&containerid=107603' + WEIBO_UID
    const r = await req(url, {
      'User-Agent': UA_MOBILE,
      'Referer': 'https://m.weibo.cn/u/' + WEIBO_UID,
      'X-Requested-With': 'XMLHttpRequest',
      'MWeibo-Pwa': '1',
    }, 9000)
    const o = j(r.body)
    if (!o) { console.log('status=' + r.status + ' err=' + (r.err || '') + ' body=' + head(r.body, 200)) }
    else {
      const cards = (o.data && o.data.cards) || []
      const mb = cards.filter((c) => c.mblog).map((c) => c.mblog)
      console.log('status=' + r.status + ' ok=' + o.ok + ' cards=' + cards.length + ' mblogs=' + mb.length)
      mb.slice(0, 3).forEach((m, i) => {
        console.log('  [' + i + '] id=' + m.id + ' bid=' + m.bid + ' created=' + m.created_at +
          ' user=' + head(m.user && m.user.screen_name, 20) + ' text=' + head(m.text, 80))
        if (m.pics && m.pics.length) console.log('        pics=' + m.pics.length + ' first=' + head(m.pics[0].large && m.pics[0].large.url, 70))
      })
    }
  }

  console.log('\n===== 5) 微博 · profile/info（备选，已知可能 432）=====')
  {
    const url = 'https://m.weibo.cn/api/container/getIndex?type=uid&value=' + WEIBO_UID
    const r = await req(url, { 'User-Agent': UA_MOBILE, 'Referer': 'https://m.weibo.cn/u/' + WEIBO_UID, 'X-Requested-With': 'XMLHttpRequest' }, 9000)
    const o = j(r.body)
    console.log('status=' + r.status + ' ok=' + (o && o.ok) + ' body=' + head(r.body, 160))
  }

  console.log('\n===== DONE =====')
})()
