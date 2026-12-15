'use strict'
// 文章封面解析（桌面端主程序侧受控能力，2026-11-12）
// ---------------------------------------------------------------------------
// 背景：QQ 里点「新闻榜」得到的是一长串裸 URL 文本（见用户截图），用户要求改成
//   「卡片图片 + 蓝色可点标题 + 来源·时间」，不再显示链接。
//   ShowAPI 109 / 3628 的官方返回字段里**没有图片**（109-35 contentlist 只有
//   title/link/pubDate/source/channelId/channelName/id/desc；109-37 只有
//   top[].link/top[].top、hot[].link/hot[].hot_research/hot[].desc）。
//   ⇒ 不能凭空造图；唯一诚实的图源是**原文页面自己的 og:image / twitter:image**。
//
// 本模块只做一件事：给一个真实原文 URL，异步解析出真实封面 URL（https）。
//   · 严格 SSRF 防护：只 http(s)、拒 userinfo / 非标准端口 / 回环 / 私有段 /
//     链路本地 / 云元数据域名 / 十进制 IP 混淆；重定向逐跳重新校验，最多 2 跳；
//   · 硬边界：2500ms 超时、只读前 128KB、只在 <head> 内找 meta；
//   · 失败（无网 / 反爬 / 无 og:image / 图片地址非法）一律返回 image:''，
//     由调用方走「无图降级」，**绝不编造图源、绝不返回占位图 URL**；
//   · deps.fetchImpl 可注入（守卫用本机 http server 真往返，不依赖公网）。
//
// 尺寸：QQ Markdown 图片必须带显式尺寸，否则手机端渲染成 0 尺寸（见 subCard.js
//   _coverMd 的既有结论）。这里用 480x300 缺省版式，不谎称是图片真实宽高。
// ---------------------------------------------------------------------------
const http = require('http')
const https = require('https')
const { URL } = require('url')

const TIMEOUT_MS = 2500
const MAX_BYTES = 128 * 1024
const HEAD_SCAN = 64 * 1024
const DEFAULT_SIZE = [480, 300]
const UA = 'Mozilla/5.0 (compatible; BOTbuddyNewsCover/1.0)'
const MAX_REDIRECTS = 2

// 只允许「字面量公网主机名」。DNS rebinding 需出口防火墙配合，此处如实不做 DNS 预解析。
function isForbiddenHost(raw) {
  let h = String(raw || '').toLowerCase().trim().replace(/\.$/, '')
  if (h.charAt(0) === '[' && h.charAt(h.length - 1) === ']') h = h.slice(1, -1)
  if (!h) return true
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true
  if (h === 'metadata' || h === 'metadata.google.internal') return true
  // IPv6 字面量（含冒号）：回环 / 未指定 / ULA / 链路本地 / IPv4-mapped 一律拒
  if (h.indexOf(':') >= 0) {
    return h === '::1' || h === '::' || /^f[cd]/.test(h) || /^fe[89ab]/.test(h) || h.indexOf('::ffff:') === 0
  }
  // 纯数字主机名（2130706433 / 0x7f000001 之类）一律拒，防 IP 混淆绕过
  if (/^\d+$/.test(h)) return true
  // 非规范点分十进制 → 当作普通域名放行（连接失败自然兜底）
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return false
  const p = h.split('.').map(Number)
  if (p.some(n => n > 255)) return true
  const a = p[0], b = p[1]
  if (a === 0 || a === 10 || a === 127 || a >= 224) return true
  if (a === 169 && b === 254) return true                 // 链路本地 / 云元数据
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 100 && b >= 64 && b <= 127) return true     // CGNAT
  if (a === 198 && (b === 18 || b === 19)) return true  // 基准测试网段
  return false
}

// 校验并规范化一个外链；不合法返回 null（绝不抛）
function safeUrl(raw) {
  let u = null
  try { u = new URL(String(raw || '').trim()) } catch (e) { return null }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
  if (u.username || u.password) return null
  if (u.port && u.port !== '80' && u.port !== '443') return null
  if (isForbiddenHost(u.hostname)) return null
  return u
}

// 相对 / 协议相对 / http 的图片地址统一成公网 https 绝对地址；失败返回 ''
function httpsify(value, base) {
  let s = String(value == null ? '' : value).trim()
  if (!s) return ''
  s = s.replace(/&amp;/gi, '&')
  if (s.indexOf('//') === 0) s = 'https:' + s
  else if (/^http:\/\//i.test(s)) s = 'https://' + s.slice(7)
  else if (!/^https:\/\//i.test(s)) {
    try { s = new URL(s, base || 'https://example.invalid/').toString() } catch (e) { return '' }
  }
  const u = safeUrl(s)
  if (!u) return ''
  return 'https://' + u.host + u.pathname + u.search
}

// 只在 <head> 里找图：正文里几 MB 的 JS 常含 og:xxx 字符串，全文扫会误命中。
// 实测中文新闻站并非都写 og:image（澎湃有、部分门户没有），因此依次兼容
// og:image / twitter:image / itemprop=image / link[rel=image_src] / head 内 JSON-LD。
// 只做「页面自己声明的真实图地址」逐字提取，绝不拼造、绝不返回占位图。
function attrOf(tag, name) {
  const m = tag.match(new RegExp('\\b' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i'))
  return m ? String(m[1] || m[2] || m[3] || '').trim() : ''
}
function metaImage(html) {
  const h = String(html || '')
  if (!h) return ''
  const end = h.search(/<\/head\s*>/i)
  // 没有 </head> 的残页退到 <body> 之前；绝不把正文里的假 og:image 当封面。
  const body = h.search(/<body\b/i)
  const cut = end >= 0 ? end : (body >= 0 ? body : HEAD_SCAN)
  const scope = h.slice(0, Math.min(cut, HEAD_SCAN))
  const tags = scope.match(/<meta\b[^>]*>/gi) || []
  const keys = ['og:image', 'og:image:url', 'twitter:image']
  for (const key of keys) {
    for (const tag of tags) {
      if (!new RegExp('(?:property|name)\\s*=\\s*["\']?\\s*' + key + '\\b', 'i').test(tag)) continue
      const v = attrOf(tag, 'content')
      if (v) return v
    }
  }
  for (const tag of tags) {
    if (!/itemprop\s*=\s*["']?\s*image\b/i.test(tag)) continue
    const v = attrOf(tag, 'content')
    if (v) return v
  }
  const links = scope.match(/<link\b[^>]*>/gi) || []
  for (const tag of links) {
    if (!/rel\s*=\s*["']?\s*image_src\b/i.test(tag)) continue
    const v = attrOf(tag, 'href')
    if (v) return v
  }
  const ld = scope.match(/"image"\s*:\s*"([^"]+)"/i)
  if (ld && ld[1].trim()) return ld[1].trim()
  return ''
}

// 受控 GET：超时 / 字节上限 / 不自动跟随重定向（逐跳由 resolveCover 重新校验）
function fetchHtml(u, deps, budgetMs) {
  const d = deps || {}
  if (typeof d.fetchImpl === 'function') {
    return Promise.resolve().then(() => d.fetchImpl(u.toString(), { timeoutMs: budgetMs, maxBytes: MAX_BYTES }))
  }
  return new Promise(resolve => {
    const mod = u.protocol === 'https:' ? https : http
    let done = false
    const finish = v => { if (done) return; done = true; try { req.destroy() } catch (e) {} ; resolve(v) }
    const req = mod.request({
      method: 'GET', hostname: u.hostname, port: u.port || undefined,
      path: (u.pathname || '/') + (u.search || ''),
      headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml', Range: 'bytes=0-' + (MAX_BYTES - 1) },
      timeout: budgetMs,
    }, res => {
      // 3xx 由调用方决定是否跟随（并重新校验目标），这里只回 Location
      if (res.statusCode >= 300 && res.statusCode < 400) {
        res.resume()
        return finish({ redirect: String(res.headers.location || '') })
      }
      if (res.statusCode >= 400) { res.resume(); return finish(null) }
      const chunks = []
      let n = 0
      res.on('data', c => { chunks.push(c); n += c.length; if (n >= MAX_BYTES) finish(Buffer.concat(chunks).toString('utf8')) })
      res.on('end', () => finish(Buffer.concat(chunks).toString('utf8')))
      res.on('error', () => finish(null))
    })
    req.on('timeout', () => finish(null))
    req.on('error', () => finish(null))
    req.end()
  })
}

/**
 * 解析文章真实封面。
 * @param {string} url 原文链接（必须真实来自上游，禁止用户可任意构造的内网地址）
 * @param {object} [deps] { fetchImpl(url, opts) } —— 守卫可注入本机 http server 桩
 * @returns {Promise<{image:string, source:string, reason:string}>}
 *          image:'' 表示无可用封面，调用方必须走无图降级，绝不能编造。
 */
async function resolveCover(url, deps) {
  const first = safeUrl(url)
  if (!first) return { image: '', source: 'none', reason: 'URL_FORBIDDEN' }
  let u = first
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    let r = null
    try { r = await fetchHtml(u, deps, TIMEOUT_MS) } catch (e) { r = null }
    if (r && typeof r === 'object' && r.redirect) {
      if (hop >= MAX_REDIRECTS) return { image: '', source: 'none', reason: 'TOO_MANY_REDIRECTS' }
      const next = safeUrl(new URL(r.redirect, u.toString()).toString())
      if (!next) return { image: '', source: 'none', reason: 'REDIRECT_FORBIDDEN' }
      u = next
      continue
    }
    const html = typeof r === 'string' ? r : ''
    if (!html) return { image: '', source: 'none', reason: 'FETCH_FAILED' }
    const image = httpsify(metaImage(html), u.toString())
    if (!image) return { image: '', source: 'none', reason: 'NO_OG_IMAGE' }
    return { image, source: 'og:image', reason: '' }
  }
  return { image: '', source: 'none', reason: 'TOO_MANY_REDIRECTS' }
}

// QQ Markdown 图片片段：必须带显式尺寸（subCard.imgMd 同款语法）
function coverMd(image, alt, w, h) {
  const u = safeUrl(image)
  if (!u) return ''
  const W = Math.round(Number(w) || DEFAULT_SIZE[0]), H = Math.round(Number(h) || DEFAULT_SIZE[1])
  // 图片 URL 里若含 ')' 会提前闭合 markdown 图片语法 ⇒ 统一 %29，与 mdLink 同款收口。
  const target = ('https://' + u.host + u.pathname + u.search).replace(/\)/g, '%29')
  return '![' + String(alt || '封面') + ' #' + W + 'px #' + H + 'px](' + target + ')'
}

module.exports = {
  TIMEOUT_MS, MAX_BYTES, HEAD_SCAN, DEFAULT_SIZE, UA, MAX_REDIRECTS,
  isForbiddenHost, safeUrl, httpsify, metaImage, resolveCover, coverMd,
}
