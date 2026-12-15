// 微信文章链接解析（桌面端自托管后端）
// ---------------------------------------------------------------------------
// 搜狗微信搜索页里文章结果给的是 `https://weixin.sogou.com/link?url=...` 跳转页，
// 该页用一段 JS 把真实 `https://mp.weixin.qq.com/s?...` 地址分片拼出来（还需要
// 搜索页下发的 SNUID/SUID cookie，否则回反爬页）。直接把这个跳转链接丢给链接解析，
// 只会得到「搜狗微信搜索」的空壳标题 —— 这就是「搜到了却解析不出文章内容」的根因。
//
// 本模块做两件事，全部只读、带超时与字节上限、失败如实返回 null/ogOk:false：
//   ① resolveSogouLink：还原成微信原文地址；
//   ② parseWxArticle：从微信文章 HTML 里取标题 / 摘要 / 封面 / 公众号 / 发布时间。
// 🚨 绝不编造标题或描述：微信没给就留空（链接解析页已有 ogOk:false 的诚实降级）。
// ---------------------------------------------------------------------------
const UA_PC = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'
const TIMEOUT_MS = 8000
const MAX_BYTES = 1200 * 1024        // 微信文章页实测约 3.5MB，只读前 1.2MB 足够取 head + 正文开头
const SOGOU_HOSTS = ['wx.sogou.com', 'weixin.sogou.com']
const COOKIE_SEED_URL = 'https://weixin.sogou.com/weixin?type=2&query=wxarticle'

function isSogouLink(url) {
  try {
    const u = new URL(String(url || '').trim())
    const h = u.hostname.toLowerCase()
    return SOGOU_HOSTS.some((x) => h === x || h.endsWith('.' + x)) && /^\/link(?:\/|\?|$)/.test(u.pathname)
  } catch (e) { return false }
}
function isWxArticle(url) {
  try {
    const u = new URL(String(url || '').trim())
    return u.hostname.toLowerCase() === 'mp.weixin.qq.com' && /^\/s(?:\/|\?|$)/.test(u.pathname)
  } catch (e) { return false }
}
function httpsify(u) {
  let s = String(u || '').trim()
  if (s.indexOf('//') === 0) s = 'https:' + s
  else if (s.indexOf('http://') === 0) s = 'https://' + s.slice(7)
  return /^https:\/\/[^\s)]+$/i.test(s) ? s : ''
}
function decodeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Number(n)))
}
function clean(s, max) {
  return decodeHtml(String(s == null ? '' : s)).replace(/\s+/g, ' ').trim().slice(0, max || 200)
}
function safeKey(k) { return String(k).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') }

// 只在 head 片段里找 meta：微信正文里几 MB 的 JS 也含 `og:xxx` 字符串，全文扫会误命中
function metaOf(html, key) {
  const scope = String(html || '').slice(0, 240 * 1024)
  const tags = scope.match(/<meta\b[^>]*>/gi) || []
  const hit = new RegExp('(?:property|name)\\s*=\\s*["\']?\\s*' + safeKey(key) + '\\b', 'i')
  for (const tag of tags) {
    if (!hit.test(tag)) continue
    const m = tag.match(/content\s*=\s*["']([^"']*)["']/i)
    if (m && m[1].trim()) return clean(m[1], 300)
  }
  return ''
}
// `var msg_title = 'xxx'.html(false)` / `var ct = "1605255341"` / `var msg_cdn_url = "..."`
function jsVar(html, name) {
  const scope = String(html || '').slice(0, 700 * 1024)
  const re = new RegExp('(?:var\\s+)?' + safeKey(name) + '\\s*=\\s*(["\'])([\\s\\S]*?)\\1')
  const m = re.exec(scope)
  return m ? clean(m[2], 300) : ''
}
function idText(html, id) {
  const i = String(html || '').indexOf('id="' + id + '"')
  if (i < 0) return ''
  const gt = String(html).indexOf('>', i)
  if (gt < 0) return ''
  const tail = String(html).slice(gt + 1, gt + 4000)
  return clean(tail.split('<')[0], 200)
}
// 微信正文摘要：og:description 常为空 ⇒ 退到 msg_desc，再退到 #js_content 开头真实文字
function bodySummary(html) {
  const s = String(html || '')
  const i = s.indexOf('id="js_content"')
  if (i < 0) return ''
  const gt = s.indexOf('>', i)
  if (gt < 0) return ''
  const tail = s.slice(gt + 1, gt + 200 * 1024)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
  return clean(tail, 140)
}
function msgDesc(html) {
  const m = /msg_desc\s*=\s*htmlDecode\(["']([^"']*)["']\)/.exec(String(html || '').slice(0, 700 * 1024))
  return m ? clean(m[1], 200) : ''
}

// 带硬上限的 GET：读满 maxBytes 就断开，不让一个 3.5MB 页面拖垮整轮解析
async function fetchLimited(url, opts) {
  const o = opts || {}
  const impl = o.fetchImpl || fetch
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), o.timeoutMs || TIMEOUT_MS)
  try {
    const r = await impl(url, {
      signal: ctrl.signal,
      // 默认 manual（解析 /link 时要读 Location）；搜索入口需要跟随 307 到落地页，
      // 由调用方显式传 redirect:'follow'，避免改动所有既有解析链路的行为。
      redirect: o.redirect || 'manual',
      headers: Object.assign({
        'User-Agent': UA_PC,
        'Accept': 'text/html,application/xhtml+xml',
      }, o.headers || {}),
    })
    const headers = r.headers || {}
    const location = String((headers.get && headers.get('location')) || '')
    const cap = o.maxBytes || MAX_BYTES
    let text = ''
    if (r.body && typeof r.body.getReader === 'function') {
      const reader = r.body.getReader()
      const chunks = []
      let n = 0
      while (n < cap) {
        const step = await reader.read()
        if (step.done) break
        const b = Buffer.from(step.value || [])
        chunks.push(b); n += b.length
      }
      try { reader.cancel() } catch (e) {}
      text = Buffer.concat(chunks).toString('utf8')
    } else if (typeof r.text === 'function') {
      text = String((await r.text()) || '').slice(0, cap)
    }
    return { status: Number(r.status || 0), location, text, headers }
  } finally {
    clearTimeout(timer)
  }
}

// 搜狗 /link 页需要搜索页下发的 SNUID/SUID；先做一次无害的搜索请求拿 cookie
async function sogouCookie(deps) {
  const o = deps || {}
  if (o.cookie !== undefined) return String(o.cookie || '')
  const impl = o.fetchImpl || fetch
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 5000)
  try {
    const r = await impl(COOKIE_SEED_URL, { signal: ctrl.signal, headers: { 'User-Agent': UA_PC } })
    const h = r.headers || {}
    const raw = (typeof h.getSetCookie === 'function' && h.getSetCookie()) ||
      [String((h.get && h.get('set-cookie')) || '')]
    const out = []
    for (const line of raw) {
      const m = String(line).match(/^\s*([^=;\s]+)=([^;]*)/)
      if (m && /^(SNUID|SUID|ABTEST|SUV)$/i.test(m[1])) out.push(m[1] + '=' + m[2])
    }
    return out.join('; ')
  } catch (e) {
    return ''
  } finally {
    clearTimeout(timer)
  }
}

// ① 还原搜狗跳转 → mp.weixin.qq.com/s 原文地址。失败一律 null，绝不拿跳转链接冒充原文。
async function resolveSogouLink(url, deps) {
  if (!isSogouLink(url)) return null
  const o = deps || {}
  const cookie = await sogouCookie(o)
  const headers = { Referer: COOKIE_SEED_URL }
  if (cookie) headers.Cookie = cookie
  let r
  try {
    r = await fetchLimited(url, { fetchImpl: o.fetchImpl, timeoutMs: 6000, maxBytes: 64 * 1024, headers })
  } catch (e) { return null }
  if (r.location) {
    const loc = httpsify(r.location.indexOf('/') === 0 ? 'https://weixin.sogou.com' + r.location : r.location)
    if (isWxArticle(loc)) return { url: loc, note: '' }
  }
  const html = r.text || ''
  if (!html || /请输入验证码|antispider|访问过于频繁/.test(html)) return null
  // 页面形如：var url = ''; url += 'https://mp.'; url += 'weixin.qq.c'; ...
  const re = /url\s*\+?=\s*(['"])([^'"]*)\1/g
  let m, acc = ''
  while ((m = re.exec(html))) acc += m[2]
  acc = acc.replace(/@/g, '')
  return isWxArticle(acc) ? { url: acc, note: '' } : null
}

function emptyArticle(url, note) {
  return { ogOk: false, note: note || '', title: '', description: '', image: '', siteName: '', author: '', ts: 0, url: String(url || '') }
}

// ② 读微信文章元数据。抓不到就是抓不到（ogOk:false），不填「示例标题/这是页面描述」。
async function parseWxArticle(url, deps) {
  if (!isWxArticle(url)) return emptyArticle(url, '不是微信文章链接（需 mp.weixin.qq.com/s 开头）')
  const o = deps || {}
  let r
  try {
    r = await fetchLimited(url, {
      fetchImpl: o.fetchImpl, timeoutMs: TIMEOUT_MS, maxBytes: MAX_BYTES,
      headers: { Referer: 'https://weixin.sogou.com/' },
    })
  } catch (e) {
    return emptyArticle(url, '抓取微信文章超时或网络异常（原文链接本身仍有效，可直接发送链接）')
  }
  const html = r.text || ''
  if (!html) return emptyArticle(url, '微信未返回页面内容')
  // 🚨 搜狗还原出来的 `s?src=11&timestamp=…&signature=…` 是**临时签名链接**：
  //    服务端无浏览器 cookie / 过不了人机验证时，微信回 302 到 /mp/wappoc_appmsgcaptcha，
  //    redirect:'manual' 下命中不到 og/msg_title/js_content。实测（2026-11-16）换 UA / Referer
  //    五种组合全部 302，只有浏览器里人工验证后才拿得到正文。这里必须如实报「人机验证」，
  //    不能再说成「微信页面未提供摘要」——那是把拦截误报成上游没数据。
  const location = String(r.location || '')
  if (/appmsgcaptcha|appmsg_code|captcha|verify/i.test(location) || /未知错误/.test(html.slice(0, 4000))) {
    return emptyArticle(url, '微信对临时签名链接要求人机验证（HTTP ' + r.status + ' 跳转到验证页），服务器端无法自动通过：请在浏览器打开文章，复制地址栏里的永久链接（形如 mp.weixin.qq.com/s/xxxxx）再解析；搜狗结果里已展示的标题 / 摘要 / 封面可由前端一并提交使用')
  }
  // 失败原因必须分清，不能一律说「链接仍有效」——那对失效链接是错误引导。
  // 实测（2026-11-16）：搜狗生成的 mp.weixin.qq.com/s?src=11&timestamp=…&signature=… 临时签名链接
  // 过期后，微信返回 HTTP 200 + 「参数错误」页；换 UA / Referer 均无法通过，说明是签名失效而非反爬。
  const head = html.slice(0, 20000)
  if (/参数错误/.test(head)) {
    return emptyArticle(url, '该链接已失效（微信返回「参数错误」）：多为搜狗搜索生成的临时签名链接（带 src=11&signature=…）已过期。请在浏览器打开文章后，复制地址栏里的永久链接（形如 mp.weixin.qq.com/s/xxxxx）再试')
  }
  if (/该内容已被发布者删除/.test(head)) {
    return emptyArticle(url, '文章已被发布者删除，微信不再提供标题 / 摘要 / 封面')
  }
  if (/环境异常|去验证|请输入验证码/.test(head)) {
    return emptyArticle(url, '微信要求人机验证，服务器端抓取被拦截（文章本身仍可打开）；可直接按链接发送，或换网络环境重试')
  }
  const title = metaOf(html, 'og:title') || jsVar(html, 'msg_title') || idText(html, 'activity-name')
  const image = httpsify(metaOf(html, 'og:image') || jsVar(html, 'msg_cdn_url'))
  const description = metaOf(html, 'og:description') || msgDesc(html) || bodySummary(html)
  const siteName = idText(html, 'js_name') || metaOf(html, 'og:site_name') || '微信公众平台'
  const author = metaOf(html, 'og:article:author')
  const ct = jsVar(html, 'ct')
  const ts = /^\d{9,11}$/.test(ct) ? Number(ct) * 1000 : 0
  const ogOk = !!(title || description || image)
  return {
    ogOk,
    note: ogOk ? '' : '微信页面未提供可用的标题 / 摘要 / 封面，已按链接本身推送',
    title: clean(title, 120), description: clean(description, 200),
    image, siteName: clean(siteName, 60), author: clean(author, 60), ts,
    url: String(url),
  }
}

module.exports = {
  UA_PC, TIMEOUT_MS, MAX_BYTES, COOKIE_SEED_URL,
  isSogouLink, isWxArticle, httpsify, decodeHtml, clean,
  metaOf, jsVar, idText, bodySummary, msgDesc,
  fetchLimited, sogouCookie, resolveSogouLink, parseWxArticle, emptyArticle,
}
