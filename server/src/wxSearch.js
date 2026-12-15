// 搜狗微信搜索：服务端只读抓取（网页版工作台用）
// ---------------------------------------------------------------------------
// 背景：公众号「搜文章」原本靠 Electron <webview> 打开搜狗结果页，再用
// executeJavaScript 只读扫 DOM。发布成 WorkBuddy 网页工作台后 isElectron=false，
// webview 根本不会创建 ⇒ 搜索按钮点了没反应、内嵌页永远不可用。
//
// 本模块把同一份只读扫描逻辑搬到服务端：带 UA / 超时 / 体积上限抓一次搜狗
// 结果页，解析成与前端 scanLinks() 完全相同形状的卡片（title/desc/account/
// date/cover/url/host），翻页也走同一个 action。
// 🚨 只抓公开搜索结果，不点击、不提交、不读 cookie / localStorage、不伪造内容；
//    风控 / 验证码由搜狗决定，抓不到就返回空数组 + 明确 note。
// ---------------------------------------------------------------------------
const wxArticle = require('./wxArticle')

// 2026-11-26 二次核实搜狗微信入口（以微信搜索首页表单为唯一真源）：
//   - 旧 weixin.sogou.com/weixin?type=2 返回空 body；
//   - 猜测的 www.sogou.com/weixin/?...&sessiontime= 干净会话里直接 403；
//   - 首页 <form action="https://www.sogou.com/iweixin"> 才是真入口，服务端实测
//     能拿到 6~10 条真实文章，链接直接是 mp.weixin.qq.com 原文（无需 /link 还原）。
// 先走 iweixin，失败再依次试历史格式（见 searchSogouWechat 的 strategies）。
const SEARCH_IWEXIN = 'https://www.sogou.com/iweixin'
const SEARCH_BASE = 'https://www.sogou.com/weixin/'
const SEARCH_BASE_LEGACY = 'https://weixin.sogou.com/weixin'
const TIMEOUT_MS = 8000
const MAX_BYTES = 900 * 1024

// 搜狗页面里的 HTML 实体（前端 innerText 会自动解码，服务端要手动补）
const ENTITIES = {
  ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’',
  hellip: '…', mdash: '—', ndash: '–', times: '×', middot: '·',
  nbsp: ' ', amp: '&', quot: '"', apos: "'", lt: '<', gt: '>'
}

function decode(s) {
  return String(s == null ? '' : s)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, code) => {
      if (/^#x/i.test(code)) {
        const n = parseInt(code.slice(2), 16)
        return Number.isFinite(n) ? String.fromCodePoint(n) : m
      }
      if (/^#/.test(code)) {
        const n = parseInt(code.slice(1), 10)
        return Number.isFinite(n) ? String.fromCodePoint(n) : m
      }
      const key = String(code).toLowerCase()
      return Object.prototype.hasOwnProperty.call(ENTITIES, key) ? ENTITIES[key] : m
    })
}

function clean(s, max) {
  // 结果卡片里几乎全是 <em> 高亮等内联标签，替换成空格会把「【美食】」拆成
  // 「【 美食 】」；直接去掉标签再压空白，标题 / 摘要才和页面上看到的一致。
  return decode(String(s == null ? '' : s).replace(/<[^>]*>/g, ''))
    .replace(/\s+/g, ' ').trim().slice(0, max || 200)
}

function hostOf(u) {
  try { return new URL(u).hostname } catch (e) { return '' }
}

function abs(u, base) {
  if (!u) return ''
  try { return new URL(String(u), base).href } catch (e) { return '' }
}

function attr(tag, name) {
  if (!tag) return ''
  const m = String(tag).match(new RegExp('\\b' + name + '\\s*=\\s*(["\'])([\\s\\S]*?)\\1', 'i'))
  return m ? decode(m[2]) : ''
}

function pick(html, re) {
  const m = re.exec(String(html || ''))
  return m ? m[0] : ''
}

function dateOf(block) {
  const m = /timeConvert\(\s*['"](\d{9,11})['"]\s*\)/.exec(block)
  if (!m) return ''
  const d = new Date(Number(m[1]) * 1000)
  if (Number.isNaN(d.getTime())) return ''
  const p = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
}

// 解析搜索结果页。结构与前端 SCAN_SCRIPT 对齐，避免两套卡片形状。
function parseResults(html, pageUrl) {
  const out = []
  const seen = Object.create(null)
  const start = String(html || '').search(/<ul\b[^>]*class=["'][^"']*news-list[^"']*["'][^>]*>/i)
  if (start < 0) return { items: out, page: 1, maxPage: 1, total: '', note: '搜狗没有返回结果列表（可能被风控或改版）' }
  const end = String(html).indexOf('</ul>', start)
  const scope = String(html).slice(start, end > start ? end : undefined)
  const liRe = /<li\b[^>]*>[\s\S]*?<\/li>/gi
  let m
  while ((m = liRe.exec(scope)) && out.length < 20) {
    const block = m[0]
    const h3 = pick(block, /<h3\b[^>]*>[\s\S]*?<\/h3>/i)
    const a = pick(h3, /<a\b[^>]*>[\s\S]*?<\/a>/i)
    const href = abs(attr(a, 'href'), pageUrl)
    const title = clean(h3.replace(/^<h3\b[^>]*>/i, '').replace(/<\/h3>\s*$/i, ''), 90)
    if (!/^\/link(?:\/|\?|$)/i.test(new URL(href, pageUrl).pathname) && !/mp\.weixin\.qq\.com/i.test(href)) continue
    if (!title) continue
    const key = 't:' + title.replace(/[【】\[\]\s]/g, '').slice(0, 60)
    if (seen[key]) continue
    seen[key] = 1
    const imgTag = pick(pick(block, /<div\b[^>]*class=["'][^"']*img-box[^"']*["'][^>]*>[\s\S]*?<\/div>/i), /<img\b[^>]*>/i)
    const rawCover = attr(imgTag, 'data-src') || attr(imgTag, 'src') || attr(imgTag, 'data-original')
    const coverRaw = abs(rawCover, pageUrl).replace(/^http:\/\//i, 'https://')
    out.push({
      title,
      desc: clean(pick(block, /<p\b[^>]*class=["'][^"']*txt-info[^"']*["'][^>]*>[\s\S]*?<\/p>/i), 180),
      account: clean(pick(block, /<span\b[^>]*class=["'][^"']*all-time-y2[^"']*["'][^>]*>[\s\S]*?<\/span>/i), 40),
      date: dateOf(block),
      cover: /^https:\/\//i.test(coverRaw) ? coverRaw : '',
      url: href,
      host: hostOf(href),
    })
  }

  let page = 1
  const cur = /[?&]page=(\d+)/.exec(pageUrl)
  if (cur) page = Math.max(1, Number(cur[1]) || 1)
  let maxPage = page
  const pageNums = String(html).match(/id=["']sogou_page_(\d+)["']/gi) || []
  pageNums.forEach((s) => {
    const n = Number(/(\d+)/.exec(s)[1])
    if (n > maxPage) maxPage = n
  })
  maxPage = Math.min(10, Math.max(1, maxPage))
  const next = /<a\b[^>]*id=["']sogou_next["'][^>]*>/i.exec(String(html) || '')
  const nextUrl = next ? abs(attr(next[0], 'href'), pageUrl) : ''
  const total = clean(pick(html, /<div\b[^>]*class=["']mun["'][^>]*>[\s\S]*?<\/div>/i), 60)
  const note = out.length ? '' : (nextUrl ? '本页没有识别到文章条目' : '搜狗没有返回结果列表（可能被风控或改版）')
  return { items: out, page, maxPage, total, nextUrl, note }
}

// 微信搜索首页表单 action=/iweixin 的结果页（2026-11-26 真源）：
// 服务端渲染的 <div hidden id="S:n"><article class="result-card">…</article> 里带完整卡片，
// 标题/摘要/公众号/日期/封面/原文链接都是真实字段；链接本就是 mp.weixin.qq.com，
// 不经过 /link 跳转，也不需要伪造 token。页面自带「已经到底啦」，只有一页。
function parseIweixinResults(html, pageUrl) {
  const out = []
  const seen = Object.create(null)
  const re = /<article\b[^>]*class="[^"]*result-card[^"]*"[^>]*>[\s\S]*?<\/article>/gi
  let m
  while ((m = re.exec(String(html || ''))) && out.length < 20) {
    const block = m[0]
    const titleA = pick(block, /<a\b[^>]*linkid&quot;:&quot;title[^>]*>[\s\S]*?<\/a>/i)
    if (!titleA) continue
    const href = abs(attr(titleA, 'href'), pageUrl).replace(/^http:\/\//i, 'https://')
    if (!/^https:\/\/mp\.weixin\.qq\.com\//i.test(href)) continue
    const title = clean(titleA.replace(/^<a\b[^>]*>/i, '').replace(/<\/a>\s*$/i, ''), 90)
    if (!title) continue
    const key = 't:' + title.replace(/[【】\[\]\s]/g, '').slice(0, 60)
    if (seen[key]) continue
    seen[key] = 1
    const summaryA = pick(block, /<a\b[^>]*linkid&quot;:&quot;summary[^>]*>[\s\S]*?<\/a>/i)
    const descP = pick(summaryA, /<p\b[^>]*>[\s\S]*?<\/p>/i)
    const metaA = pick(block, /<a\b[^>]*linkid&quot;:&quot;metainfo[^>]*>[\s\S]*?<\/a>/i)
    const spans = []
    const spanRe = /<span\b[^>]*>([\s\S]*?)<\/span>/gi
    let sm
    while ((sm = spanRe.exec(metaA))) spans.push(clean(sm[1], 40))
    const bg = /background-image:\s*url\(([^)]+)\)/i.exec(block)
    // 🚨 封面是带 url= 嵌套参数的 sogoucdn 缩略图，完整 URL 常超 300 字符；
    //    之前 clean(..., 300) 会把 &appid=... 截掉，图片必然 404。只解码实体，
    //    不截断（给足 2000 上限兜底），再统一提升 https。
    const cover = bg ? clean(bg[1].replace(/^["']|["']$/g, ''), 2000).replace(/^http:\/\//i, 'https://') : ''
    out.push({
      title,
      desc: clean(descP, 180),
      account: spans[0] || '',
      date: /^\d{4}-\d{2}-\d{2}$/.test(spans[1] || '') ? spans[1] : '',
      cover: /^https:\/\//i.test(cover) ? cover : '',
      url: href,
      host: hostOf(href),
    })
  }
  const note = out.length ? '' : '搜狗微信搜索未返回结果（可能触发风控 / 关键词无结果）'
  // 新入口一次返回全部结果、没有下一页链接；如实报 1 页，不要假装有 10 页。
  return { items: out, page: 1, maxPage: 1, total: '', nextUrl: '', note }
}

function buildUrl(keyword, page, variant) {
  const p = Math.min(10, Math.max(1, Number(page) || 1))
  if (variant === 'iweixin') {
    // 真源表单字段只有 tab / query / s_from；page 参数无效且会拿到空页，绝不拼上去。
    const u = new URL(SEARCH_IWEXIN)
    u.searchParams.set('tab', 'weixin_vertical')
    u.searchParams.set('query', String(keyword || '').trim().slice(0, 80))
    u.searchParams.set('s_from', 'result_up')
    return u.href
  }
  const legacy = variant === 'legacy' || variant === 'wap'
  const u = new URL(variant === 'wap' ? 'https://weixin.sogou.com/weixinwap' : (legacy ? SEARCH_BASE_LEGACY : SEARCH_BASE))
  u.searchParams.set('query', String(keyword || '').trim().slice(0, 80))
  u.searchParams.set('page', String(p))
  u.searchParams.set('ie', 'utf8')
  if (legacy) {
    u.searchParams.set('type', '2')
  } else {
    // 新入口：tab=weixin_vertical + 动态 sessiontime，模仿真实浏览器从首页发起搜索。
    u.searchParams.set('tab', 'weixin_vertical')
    u.searchParams.set('sessiontime', String(Date.now()))
  }
  // 搜狗输入法提示相关参数：实务里带齐更接近真实浏览器请求，能显著降低首次拦截率。
  if (variant !== 'wap') {
    u.searchParams.set('_sug_', 'n')
    u.searchParams.set('_sug_type_', '')
  }
  return u.href
}

// 先访问首页拿 SNUID / SUID / ABTEST / SUV。无 Cookie 的新会话在云服务器 IP 上
// 几乎必弹验证码；这是线上实测「本地能搜、发布后搜不到」的根因。
async function seedCookies(o) {
  if (o.cookie !== undefined) return String(o.cookie || '')
  try {
    const r = await wxArticle.fetchLimited('https://weixin.sogou.com/', {
      fetchImpl: o.fetchImpl, timeoutMs: 5000, maxBytes: 64 * 1024,
      headers: { 'User-Agent': wxArticle.UA_PC, 'Accept-Language': 'zh-CN,zh;q=0.9' },
    })
    const headers = r.headers || {}
    const raw = (typeof headers.getSetCookie === 'function' && headers.getSetCookie()) ||
      [String((headers.get && headers.get('set-cookie')) || '')]
    const out = []
    for (const line of raw) {
      const m = String(line).match(/^\s*([^=;\s]+)=([^;]*)/)
      if (m && /^(SNUID|SUID|ABTEST|SUV)$/i.test(m[1])) out.push(m[1] + '=' + m[2])
    }
    return out.join('; ')
  } catch (e) { return '' }
}

const UA_MOBILE = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36'

// 唯一的对外入口：多策略依次尝试，成功返回结构化结果；全部失败返回 note + 空数组。
async function searchSogouWechat(keyword, page, deps) {
  const o = deps || {}
  const kw = String(keyword || '').trim().slice(0, 80)
  if (!kw) return { items: [], page: 1, maxPage: 1, total: '', note: '请填写搜索关键词' }
  const cookie = await seedCookies(o)
  const strategies = [
    { variant: 'iweixin', ua: wxArticle.UA_PC },   // 真源：首页表单 action=/iweixin
    { variant: 'new', ua: wxArticle.UA_PC },       // 历史新入口 www.sogou.com/weixin/?tab=...
    { variant: 'legacy', ua: wxArticle.UA_PC },    // 旧入口 weixin.sogou.com/weixin?type=2 兜底
    { variant: 'new', ua: UA_MOBILE },
    { variant: 'wap', ua: UA_MOBILE },
  ]
  let lastNote = ''
  for (const s of strategies) {
    const url = buildUrl(kw, page, s.variant)
    const headers = {
      'User-Agent': s.ua,
      'Accept-Language': 'zh-CN,zh;q=0.9',
      'Accept': 'text/html,application/xhtml+xml',
      'Referer': 'https://weixin.sogou.com/',
    }
    if (cookie) headers.Cookie = cookie
    let r
    try {
      r = await wxArticle.fetchLimited(url, {
        fetchImpl: o.fetchImpl, timeoutMs: TIMEOUT_MS, maxBytes: MAX_BYTES, headers,
        // /iweixin 会 307 到真正的落地页，必须跟随；其余历史格式保持 manual。
        redirect: s.variant === 'iweixin' ? 'follow' : undefined,
      })
    } catch (e) {
      lastNote = '搜索请求超时或网络异常：' + String((e && e.message) || e)
      continue
    }
    const html = String(r.text || '')
    if (/请输入验证码|antispider|访问过于频繁/.test(html)) {
      lastNote = '搜狗触发人机验证'
      continue
    }
    const parsed = s.variant === 'iweixin' ? parseIweixinResults(html, url) : parseResults(html, url)
    if (!parsed.items.length) {
      lastNote = parsed.note || '没有识别到文章条目'
      continue
    }
    parsed.currentUrl = url
    parsed.source = s.variant
    return parsed
  }
  return {
    items: [], page: Number(page) || 1, maxPage: 10, total: '',
    note: (lastNote || '没有识别到文章条目') + '：服务端已依次尝试 PC / 移动入口仍不可用，请点「系统浏览器打开」在浏览器里搜索后复制链接。',
  }
}

module.exports = { searchSogouWechat, parseResults, parseIweixinResults, buildUrl, decode, clean }
