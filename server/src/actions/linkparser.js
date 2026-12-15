// 链接解析 linkparser/*（对齐小程序 pages/admin/linkparser 与云端 group_services.link*）
//
// 集合：linkParserConfigs（按群一份，_id 固定 linkcfg_<groupId>，防多份配置漂移）
//       linkParseLogs（解析流水，也是自动解析频控的唯一依据）
//
// 🚨 三条从云端继承下来的铁律：
//   ① 抓不到 OG 就**留空**并标 ogOk:false —— 绝不填「XX 链接」「这是页面描述」之类假内容。
//   ② 被判权 / 白名单拦下的解析**不写自动流水**：写了会把冷却窗口无限延长
//      （第一次命中后永远处于冷却中），自动回复再也不会触发。
//   ③ 自动解析默认 **关闭**（autoEnabled:false）：群里来条链接就自动回卡片 = 刷屏事故。
const { guard, ok, fail } = require('./_common')
const wxArticle = require('../wxArticle')
const subCard = require('../subCard')

const COL_CFG = 'linkParserConfigs'
const COL_LOG = 'linkParseLogs'

const PLATFORMS = {
  bilibili: { name: 'B站', icon: '📺', color: '#fb7299', domains: ['bilibili.com', 'b23.tv', 'bilibili.cn'] },
  douyin: { name: '抖音', icon: '🎵', color: '#000000', domains: ['douyin.com', 'v.douyin.com'] },
  weibo: { name: '微博', icon: '📱', color: '#e6162d', domains: ['weibo.com', 'weibo.cn'] },
  zhihu: { name: '知乎', icon: '📝', color: '#0084ff', domains: ['zhihu.com'] },
  xiaohongshu: { name: '小红书', icon: '📕', color: '#fe2c55', domains: ['xiaohongshu.com', 'xhslink.com'] },
  taobao: { name: '淘宝', icon: '🛒', color: '#ff5000', domains: ['taobao.com', 'tmall.com'] },
  github: { name: 'GitHub', icon: '💻', color: '#24292e', domains: ['github.com'] },
  youtube: { name: 'YouTube', icon: '▶️', color: '#ff0000', domains: ['youtube.com', 'youtu.be'] },
  twitter: { name: 'Twitter', icon: '🐦', color: '#1da1f2', domains: ['twitter.com', 'x.com'] },
  wechat: { name: '微信', icon: '💬', color: '#07c160', domains: ['mp.weixin.qq.com'] },
  baidu: { name: '百度', icon: '🐾', color: '#2932e1', domains: ['baidu.com'] },
  juejin: { name: '掘金', icon: '⛏️', color: '#1e80ff', domains: ['juejin.cn'] },
  csdn: { name: 'CSDN', icon: '🌐', color: '#fc5531', domains: ['csdn.net', 'blog.csdn.net'] },
  baike: { name: '百科', icon: '📖', color: '#00a1d6', domains: ['baike.baidu.com'] },
}
const SHORT_DOMAINS = ['bit.ly', 't.cn', 'dwz.cn', 'suo.im', 'url.cn', 'tinyurl.com', 'dwz.win', '0x0.st', 'r6e.cn']
// 默认白名单从平台表推导：平台表增删时自动跟着变（本项目「两份副本必不一致」的老坑）
const DEFAULT_WHITELIST = Array.from(new Set(
  Object.keys(PLATFORMS).reduce(function (acc, k) { return acc.concat(PLATFORMS[k].domains || []) }, [])
)).sort()

const CFG_DEFAULTS = {
  enabled: true,
  mode: 'whitelist',
  format: 'card',
  showTitle: true,
  showDescription: true,
  showImage: true,
  showFavicon: true,
  expandShortUrl: true,
  videoDirectLink: false,
  notifyRisk: true,
  notifyUsers: [],
  whitelistDomains: DEFAULT_WHITELIST.slice(),
  blacklistDomains: ['bit.ly', 't.cn', 'dwz.cn', 'suo.im', 'url.cn'],
  totalParsed: 0,
  autoEnabled: false,
  autoMaxPerMessage: 1,
  autoCooldownSec: 30,
  autoDedupeSec: 300,
  autoDailyCap: 20,
}
const VALID_MODES = ['whitelist', 'blacklist', 'all']
const VALID_FORMATS = ['simple', 'card', 'detailed']
const AUTO_CLAMP = {
  autoMaxPerMessage: [1, 5, 1],
  autoCooldownSec: [0, 3600, 30],
  autoDedupeSec: [0, 86400, 300],
  autoDailyCap: [1, 100, 20],
}
const OG_MAX_BYTES = 200 * 1024
const OG_TIMEOUT_MS = 6000
const AUTO_WINDOW_MS = 24 * 3600 * 1000

function clampInt(v, min, max, def) {
  const n = Math.round(Number(v))
  if (!isFinite(n)) return def
  return Math.min(max, Math.max(min, n))
}
// ── 搜狗结果页「同条元数据」兜底 ──────────────────────────────────────────────
// 背景（2026-11-16 实测）：搜狗 /link 还原出来的是 s?src=11&timestamp=…&signature=… 临时签名链接，
// 服务端抓取必被 302 到人机验证页 ⇒ og/title/image 全空；而前端搜索结果里**本来就有**标题 /
// 摘要 / 封面 / 公众号，用户也已经在软件里看到了。把这些真实存在的数据随请求带上，
// 只用来补「微信原文没抓到」的字段，并在返回里标注 metaSource，绝不写成「微信原文抓到了」。
function cleanMetaText(v, max) {
  return String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max || 200)
}
function safeMetaUrl(v) {
  const s = cleanMetaText(v, 600)
  return /^https?:\/\/[^\s)]+$/i.test(s) ? s : ''
}
function unwrapSogouCover(v) {
  const s = safeMetaUrl(v)
  if (!s) return ''
  try {
    const u = new URL(s)
    // 搜狗缩略图 URL 的 url= 参数里带着原始 mmbiz.qpic.cn 封面，优先用原图
    if (/sogoucdn\.com$/i.test(u.hostname)) {
      const inner = safeMetaUrl(u.searchParams.get('url'))
      if (inner) return inner
    }
  } catch (e) {}
  return s
}
function normalizeMeta(raw) {
  const m = raw && typeof raw === 'object' ? raw : {}
  return {
    title: cleanMetaText(m.title, 90),
    description: cleanMetaText(m.description || m.desc, 180),
    image: unwrapSogouCover(m.image || m.cover),
    siteName: cleanMetaText(m.siteName || m.account, 40),
    date: cleanMetaText(m.date, 20),
  }
}
function metaTs(dateText) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateText || ''))) return 0
  const t = Date.parse(String(dateText) + 'T00:00:00+08:00')
  return isFinite(t) ? t : 0
}

function normDomain(raw) {
  if (!raw || typeof raw !== 'string') return ''
  let s = raw.trim().toLowerCase()
  s = s.replace(/^[a-z]+:\/\//, '').replace(/^\/+/, '')
  const q = s.indexOf('?'); if (q >= 0) s = s.slice(0, q)
  const h = s.indexOf('#'); if (h >= 0) s = s.slice(0, h)
  const sl = s.indexOf('/'); if (sl >= 0) s = s.slice(0, sl)
  s = s.replace(/^\.+|\.+$/g, '').replace(/\.{2,}/g, '.').replace(/^www\./, '')
  return s
}
function extractDomain(url) {
  const s = String(url || '').trim()
  if (!s) return ''
  try {
    const u = new URL(/^[a-z]+:\/\//i.test(s) ? s : 'http://' + s)
    return normDomain(u.hostname)
  } catch (e) {
    const m = s.match(/^[a-z]+:\/\/([^/?#]+)/i) || s.match(/([a-z0-9.-]+\.[a-z]{2,})(?:[/?#]|$)/i)
    return normDomain(m ? m[1] : '')
  }
}
function identifyPlatform(domain) {
  if (!domain) return null
  for (const k of Object.keys(PLATFORMS)) {
    const p = PLATFORMS[k]
    if (p.domains.some(function (d) { return domain === d || domain.endsWith('.' + d) })) {
      return Object.assign({ key: k }, p)
    }
  }
  return null
}
function inList(domain, list) {
  if (!domain || !Array.isArray(list)) return false
  return list.some(function (d) {
    const nd = normDomain(d)
    return nd && (domain === nd || domain.endsWith('.' + nd))
  })
}
function absUrl(v, base) {
  const s = String(v || '').trim()
  if (!s) return ''
  if (/^https?:\/\//i.test(s)) return s
  if (s.indexOf('//') === 0) return 'https:' + s
  try { return new URL(s, base || 'https://example.invalid/').toString() } catch (e) { return '' }
}

// OG 解析：只看 <head>（body 里常有大段 JS 字符串，正则扫全文会把脚本里的 title 误当标题）
function parseOgHtml(html) {
  const h = String(html || '')
  if (!h) return null
  const headEnd = h.search(/<\/head\s*>/i)
  const scope = headEnd > 0 ? h.slice(0, headEnd) : h.slice(0, OG_MAX_BYTES)
  const metaOf = function (attr, key) {
    const re = new RegExp('<meta[^>]*' + attr + '\\s*=\\s*["\']?[^"\'>]*' + key + '[^"\'>]*["\']?[^>]*>', 'ig')
    let m = null
    let best = ''
    while ((m = re.exec(scope))) {
      const c = m[0].match(/content\s*=\s*["']([^"']*)["']/i)
      if (c && c[1] && c[1].trim().length > best.length) best = c[1].trim()
    }
    return best
  }
  const og = function (k) { return metaOf('property', k) || metaOf('name', k) }
  const title = og('og:title') || (scope.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || ''
  const desc = og('og:description') || og('description') || ''
  const image = og('og:image') || og('twitter:image') || ''
  const siteName = og('og:site_name') || ''
  const clean = function (s) { return String(s || '').replace(/\s+/g, ' ').trim() }
  const t = clean(title).slice(0, 120)
  const d = clean(desc).slice(0, 200)
  if (!t && !d && !image) return null
  return { title: t, description: d, image: absUrl(image), siteName: clean(siteName).slice(0, 60) }
}

// 抓 OG：带硬上限；失败一律返回 null，由调用方如实标 ogOk:false
async function fetchOg(url) {
  let u = null
  try { u = new URL(url) } catch (e) { return null }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
  const ctrl = new AbortController()
  const timer = setTimeout(function () { ctrl.abort() }, OG_TIMEOUT_MS)
  try {
    const r = await fetch(u.toString(), {
      signal: ctrl.signal,
      redirect: 'follow',
      headers: {
        // 空 UA 常被 403：用一个老实 UA，不伪装具体浏览器版本
        'User-Agent': 'Mozilla/5.0 (compatible; BOTbuddyLinkParser/1.0)',
        'Accept': 'text/html,application/xhtml+xml',
      },
    })
    if (!r.ok) return null
    const ctype = String(r.headers.get('content-type') || '')
    if (ctype && !/text\/html|application\/xhtml|text\/plain/i.test(ctype)) return null
    const buf = await r.text()
    return parseOgHtml(buf.slice(0, OG_MAX_BYTES))
  } catch (e) {
    return null
  } finally {
    clearTimeout(timer)
  }
}

// 短链还原（防御式：失败回退原 URL，绝不阻塞主流程）
async function expandShort(url) {
  let u = null
  try { u = new URL(/^[a-z]+:\/\//i.test(url) ? url : 'http://' + url) } catch (e) { return url }
  const ctrl = new AbortController()
  const timer = setTimeout(function () { ctrl.abort() }, 4000)
  try {
    const r = await fetch(u.toString(), { method: 'HEAD', redirect: 'manual', signal: ctrl.signal })
    const loc = r.headers.get('location')
    return (loc && /^https?:\/\//i.test(loc)) ? loc : url
  } catch (e) {
    return url
  } finally {
    clearTimeout(timer)
  }
}

function cfgId(groupId) { return 'linkcfg_' + String(groupId) }
function mergeCfg(cfg) {
  const base = JSON.parse(JSON.stringify(CFG_DEFAULTS))
  if (cfg && typeof cfg === 'object') {
    for (const k of Object.keys(CFG_DEFAULTS)) {
      if (cfg[k] !== undefined && cfg[k] !== null) base[k] = cfg[k]
    }
  }
  return base
}
async function getConfig(coll, groupId) {
  const fixed = await coll(COL_CFG).findOne({ _id: cfgId(groupId) })
  if (fixed) return fixed
  // 兼容历史无固定 _id 的旧数据
  const rows = await coll(COL_CFG).find({ groupId: String(groupId) }).toArray()
  return rows[0] || null
}
async function saveConfig(coll, groupId, patch) {
  const cur = await getConfig(coll, groupId)
  const merged = Object.assign({}, mergeCfg(cur), patch || {}, { groupId: String(groupId), updateTime: new Date() })
  const id = (cur && cur._id) || cfgId(groupId)
  const exist = await coll(COL_CFG).findOne({ _id: id })
  if (exist) await coll(COL_CFG).updateOne({ _id: id }, { $set: merged })
  else await coll(COL_CFG).insertOne(Object.assign({ _id: id }, merged))
  return merged
}
// 多格式消息拼装（遵循 show* 开关）
function buildMessage(info, cfg, platform) {
  const lines = []
  const siteName = platform ? platform.name : (info.siteName || info.domain || '链接')
  if (cfg.format === 'simple') {
    lines.push('🔗 ' + (info.title || siteName))
    if (info.url) lines.push(info.url)
  } else if (cfg.format === 'card') {
    lines.push('【' + siteName + '】')
    if (cfg.showTitle && info.title) lines.push('📌 ' + info.title)
    if (cfg.showDescription && info.description) lines.push('📝 ' + String(info.description).slice(0, 100))
    if (info.author) lines.push('✍️ ' + info.author)
    if (cfg.showFavicon && info.favicon) lines.push('🌐 ' + info.favicon)
    // 🚨 老版「卡片」格式不带链接 ⇒ 群里收到一张点不开的卡片。所有格式都必须带上可打开的原文地址。
    if (info.url) lines.push('🔗 ' + info.url)
  } else {
    lines.push('🔗 链接解析')
    lines.push('━━━━━━━━━━━━━━━')
    if (platform) lines.push(platform.icon + ' 平台：' + platform.name)
    if (cfg.showTitle && info.title) lines.push('📌 标题：' + info.title)
    if (cfg.showDescription && info.description) lines.push('📝 描述：' + info.description)
    if (info.author) lines.push('👤 作者：' + info.author)
    lines.push('🔗 链接：' + info.url)
    if (cfg.showFavicon && info.favicon) lines.push('🌐 图标：' + info.favicon)
  }
  return lines.filter(Boolean).join('\n')
}

// 微信文章卡片：与订阅推送同一份 subCard 构造器（封面显式尺寸 + 链接只走「▶ 查看全文」按钮）。
// 预览与实发都调它，绝不另写一份排版。probe 不联网，封面用显式缺省尺寸，避免解析一次等 2.5s。
function buildArticleCard(info) {
  const cover = subCard.imgMd(info.image, '封面', 480, 300)
  return subCard.cardOne('wechatMp', info.wxAccount || info.siteName || '公众号', {
    title: info.title || '', url: info.url, kind: '文章', ts: info.ts || 0,
    // 摘要走 excerpt：卡片正文里补上「简要内容」，此前只渲染标题 + 时间
    excerpt: info.description || '',
  }, cover)
}

// ── 子频道专用「原生 Embed 卡片」─────────────────────────────────────────────
// 2026-11-16 实测频道三连败：markdown 50056（未内邀开通）、keyboard 304057（频道无此字段）、
// content 含 mp.weixin.qq.com 304003（链接未在机器人管理端报备）。
// Embed 是官方在频道唯一支持的结构化卡片（title / description / thumbnail），
// 所以频道链路：embed 带图 → embed 无图 → 纯文本，**全程不出现 mp.weixin.qq.com、keyboard、
// markdown**。群链路一行不动。
function chanText(v, max) {
  return String(v == null ? '' : v)
    .replace(/[*_`\[\]()]/g, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, max || 100)
    // 域名替换放最后：否则标记里的方括号会被上面的 markdown 净化吃掉
    .replace(/mp\.weixin\.qq\.com/gi, '[微信原文]')
}
function channelCardOf(d) {
  const info = d || {}
  const title = chanText(info.title, 60) || '（无标题）'
  const desc = chanText(info.description, 100)
  const site = chanText(info.siteName || info.author, 20)
  const cover = /^https?:\/\/[^\s)]+$/i.test(String(info.image || '')) &&
    !/mp\.weixin\.qq\.com/i.test(String(info.image)) ? String(info.image) : ''
  const embed = { title: title, prompt: (site || '公众号') + (info.metaSource ? ' · 搜狗结果' : '') }
  if (desc) embed.description = desc
  if (cover) embed.thumbnail = { url: cover }
  const text = title + (desc ? '\n' + desc : '')
  // 🚨 论坛帖子正文（PUT /threads）官方允许 URL，文字子频道 content 禁 URL（304003，连封面
  //    URL 都会被扫）。所以原文只作为**独立 link 字段**向下传，绝不混进 embed/text/md——
  //    那三处仍然零 URL，文字子频道走原路径时 304003 防线一寸不动。
  const link = /^https?:\/\/[^\s)]+$/i.test(String(info.url || '')) ? String(info.url) : ''
  return { embed: embed, text: text, md: '**' + title + '**' + (desc ? '\n' + desc : ''), link: link }
}

// 核心解析：parse / sendPreview / sendArticleCard / autoGuard 共用（同一函数 ⇒ 允许与拦截口径必然一致）
async function doParse(coll, input) {
  const opts = input || {}
  const url = String(opts.url || '').trim()
  const groupId = String(opts.groupId || '')
  const cfg = groupId ? mergeCfg(await getConfig(coll, groupId)) : mergeCfg(null)
  if (!url) return { ok: false, error: '缺少 url', code: 400 }
  const blocked = function (reason, extra) {
    return Object.assign({
      allowed: false, reason: reason, title: '', description: '', image: '',
      url: url, platform: null, message: '', risk: false,
    }, extra || {})
  }
  if (!cfg.enabled) return { ok: true, data: blocked('解析功能已关闭') }

  // ① 搜狗微信的 /link?url= 只是跳转页，必须先还原成 mp.weixin.qq.com/s 原文地址，
  //    否则白名单判的是搜狗域名、抓到的也只是「搜狗微信搜索」空壳页。
  let finalUrl = url
  let wxResolved = false
  if (wxArticle.isSogouLink(url)) {
    const rr = await wxArticle.resolveSogouLink(url, opts.wxDeps).catch(function () { return null })
    if (rr && rr.url) {
      finalUrl = rr.url
      wxResolved = true
    } else {
      return {
        ok: true,
        data: blocked('搜狗跳转链接未能还原为微信原文地址（平台反爬或链接已过期）：请在搜狗页面点开文章，复制地址栏里的 mp.weixin.qq.com 链接',
          { wxResolved: false, wxArticle: true }),
      }
    }
  }
  const domain = extractDomain(finalUrl)
  if (!domain) return { ok: true, data: blocked('无法识别的链接') }

  let allowed = true, reason = '', risk = false
  if (cfg.mode === 'whitelist') {
    // 空名单回落平台表：存量配置里 whitelistDomains 可能是 []，
    // 不回落就会出现「开了开关也永远没反应」（这是云端踩过的坑，注释照抄以警示）。
    const wl = (Array.isArray(cfg.whitelistDomains) && cfg.whitelistDomains.length) ? cfg.whitelistDomains : DEFAULT_WHITELIST
    if (!inList(domain, wl)) { allowed = false; reason = '域名不在白名单中' }
  } else if (cfg.mode === 'blacklist') {
    if (inList(domain, cfg.blacklistDomains)) { allowed = false; reason = '域名在黑名单中（已拦截）' }
  } else {
    if (inList(domain, cfg.blacklistDomains)) risk = true
  }
  const platform = identifyPlatform(domain)
  if (cfg.expandShortUrl && inList(domain, SHORT_DOMAINS)) {
    finalUrl = await expandShort(finalUrl).catch(function () { return finalUrl })
  }
  if (!allowed) {
    await record(coll, { groupId: groupId, domain: domain, platform: platform && platform.name, title: '', success: false, reason: reason })
    return { ok: true, data: Object.assign(blocked(reason, { url: finalUrl, platform: platform, risk: risk }), { wxResolved: wxResolved, wxArticle: wxArticle.isWxArticle(finalUrl) }) }
  }

  // ② 微信文章走 wxArticle（og:title / msg_title / js_content / js_name），其它站点照旧抓 OG。
  //    抓不到摘要一律 ogOk:false + 如实原因，绝不填「示例标题 / 这是页面描述」。
  const isWx = wxArticle.isWxArticle(finalUrl)
  const og = isWx
    ? await wxArticle.parseWxArticle(finalUrl, opts.wxDeps).catch(function () { return null })
    : await fetchOg(finalUrl).catch(function () { return null })
  const ogFromWx = !!(og && (og.title || og.description || og.image))
  const info = {
    title: (og && og.title) || '',
    description: (og && og.description) || '',
    image: (og && og.image) || '',
    favicon: 'https://' + domain + '/favicon.ico',
    siteName: (og && og.siteName) || (platform ? platform.name : domain),
    author: (isWx && og && og.author) || '',
    ts: (isWx && og && og.ts) || 0,
    wxAccount: (isWx && og && og.siteName) || '',
    domain: domain,
    url: finalUrl,
  }
  // 临时签名链接过不了人机验证时，用前端「同条搜狗结果」里用户已经看到的真实字段补齐。
  // 只补空字段，微信原文已有的值绝不被覆盖；来源在 data 上如实标注。
  let metaUsed = false
  const metaFields = []
  if (isWx) {
    const meta = normalizeMeta(opts.meta)
    if (meta.title && !info.title) { info.title = meta.title; metaFields.push('标题') }
    if (meta.description && !info.description) { info.description = meta.description; metaFields.push('摘要') }
    if (meta.image && !info.image) { info.image = meta.image; metaFields.push('封面') }
    if (!info.wxAccount && meta.siteName) { info.wxAccount = meta.siteName; info.siteName = meta.siteName }
    if (!info.ts && meta.date) info.ts = metaTs(meta.date)
    metaUsed = metaFields.length > 0
  }
  const ogOk = !!(info.title || info.description || info.image)
  const ogNote = metaUsed
    ? ('微信原文未能抓取，已使用搜狗结果里的' + metaFields.join(' / ') + '（真实搜索结果，非伪造）；' +
        (ogFromWx ? '微信原文字段优先。' : ((og && og.note) || '临时签名链接通常需浏览器人工验证。')))
    : (ogOk ? '' : ((og && og.note) || '该站点未提供摘要信息（多为需登录或纯前端渲染），已按链接本身推送'))
  await record(coll, {
    groupId: groupId, botAppId: opts.botAppId, url: finalUrl, domain: domain,
    platform: platform && platform.name, title: info.title,
    success: ogOk, reason: ogOk ? (metaUsed ? '使用搜狗结果元数据' : '') : '未取到 OG',
  })
  const data = {
    allowed: true, reason: '',
    title: info.title, description: info.description, image: info.image, url: finalUrl,
    favicon: info.favicon, siteName: info.siteName,
    platform: platform, message: buildMessage(info, cfg, platform), risk: risk,
    ogOk: ogOk,
    ogNote: ogNote,
    wxMetaUsed: metaUsed, metaSource: metaUsed ? '搜狗搜索结果' : '', metaFields: metaFields,
    wxResolved: wxResolved, wxArticle: isWx, author: info.author, ts: info.ts,
  }
  if (isWx) {
    const card = buildArticleCard(info)
    data.cardMarkdown = card.markdown
    data.cardFallbackMarkdown = card.fallbackMarkdown
    data.cardPlain = card.plain
    data.cardKeyboard = card.keyboard
  }
  return { ok: true, data: data }
}

// 流水落库 + totalParsed 自增（失败不影响主响应）
async function record(coll, o) {
  try {
    await coll(COL_LOG).insertOne({
      _id: 'plog_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      groupId: String(o.groupId || ''),
      botAppId: String(o.botAppId || ''),
      // 2026-11-16：此前调用处传了 url 却没落库，排障时只剩一串「未取到 OG」无从复现
      url: String(o.url || '').slice(0, 500),
      domain: String(o.domain || ''),
      platform: String(o.platform || '其他'),
      title: String(o.title || '').slice(0, 200),
      success: !!o.success,
      reason: String(o.reason || '').slice(0, 200),
      auto: !!o.auto,
      createdAt: new Date(),
    })
    if (o.groupId) {
      const cfg = mergeCfg(await getConfig(coll, o.groupId))
      await saveConfig(coll, o.groupId, { totalParsed: (Number(cfg.totalParsed) || 0) + 1 })
    }
  } catch (e) {
    console.error('[linkparser] 写流水失败：' + ((e && e.message) || e))
  }
}

function regAll(reg) {
  // ── 解析 ──
  reg('linkparser/parse', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    // 不传 groupId 时按「平台默认配置」解析（用于「试一下」而不落库到某个群）
    const r = await doParse(coll, { url: payload.url, groupId: payload.groupId, botAppId: user.botAppId, meta: payload.meta })
    if (!r.ok) return fail(r.error, r.code)
    const d = r.data
    if (!d.allowed) return ok(d, d.reason || '已拦截')
    return ok(d, d.ogOk ? '解析成功' : ('解析完成（' + d.ogNote + '）'))
  })

  // ── 读配置 ──
  reg('linkparser/getConfig', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    if (!groupId) return fail('缺少 groupId', 400)
    const cfg = mergeCfg(await getConfig(coll, groupId))
    return ok(Object.assign({}, cfg, {
      meta: {
        modes: [{ key: 'whitelist', label: '白名单' }, { key: 'blacklist', label: '黑名单' }, { key: 'all', label: '全部放行' }],
        formats: [{ key: 'simple', label: '简洁' }, { key: 'card', label: '卡片' }, { key: 'detailed', label: '详细' }],
        platforms: Object.keys(PLATFORMS).map(function (k) { return Object.assign({ key: k }, PLATFORMS[k]) }),
        shortDomains: SHORT_DOMAINS,
        clamp: AUTO_CLAMP,
      },
    }))
  })

  // ── 存配置（只认白名单字段 + 数值夹取）──
  reg('linkparser/updateConfig', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    const cfgIn = payload.config
    if (!groupId || !cfgIn || typeof cfgIn !== 'object') return fail('缺少参数', 400)
    const safe = {}
    for (const k of Object.keys(CFG_DEFAULTS)) {
      if (cfgIn[k] !== undefined) safe[k] = cfgIn[k]
    }
    if (safe.mode && VALID_MODES.indexOf(safe.mode) < 0) safe.mode = 'whitelist'
    if (safe.format && VALID_FORMATS.indexOf(safe.format) < 0) safe.format = 'card'
    if (!Array.isArray(safe.whitelistDomains)) delete safe.whitelistDomains
    if (!Array.isArray(safe.blacklistDomains)) delete safe.blacklistDomains
    if (safe.whitelistDomains) safe.whitelistDomains = safe.whitelistDomains.map(normDomain).filter(Boolean)
    if (safe.blacklistDomains) safe.blacklistDomains = safe.blacklistDomains.map(normDomain).filter(Boolean)
    // 越界一律夹回：冷却填 0 / 上限填 9999 会把机器人变成刷屏机
    for (const k of Object.keys(AUTO_CLAMP)) {
      if (safe[k] === undefined) continue
      const c = AUTO_CLAMP[k]
      safe[k] = clampInt(safe[k], c[0], c[1], c[2])
    }
    const merged = await saveConfig(coll, groupId, safe)
    return ok({ config: merged }, '配置已更新')
  })

  // ── 白 / 黑名单增删 ──
  // 🚨 这个工厂函数**必须是普通函数**：写成 async 会返回 Promise，
  //    reg('linkparser/addBlacklist', mutate(...)) 注册进去的就是一个 Promise，
  //    调用时抛 "h is not a function"（500 且看不出所以然）。
  function mutate(field, add) {
    return async function ({ user, payload, coll }) {
      const g = guard(user); if (g) return g
      const groupId = String(payload.groupId || '')
      const clean = normDomain(String(payload.domain || ''))
      if (!groupId || !clean) return fail('缺少参数或域名格式不正确', 400)
      const cfg = mergeCfg(await getConfig(coll, groupId))
      const list = Array.isArray(cfg[field]) ? cfg[field].slice() : []
      if (add) {
        if (list.some(function (d) { return normDomain(d) === clean })) return fail('域名已在列表中', 400)
        list.push(clean)
      } else {
        const i = list.findIndex(function (d) { return normDomain(d) === clean })
        if (i < 0) return fail('域名不在列表中', 404)
        list.splice(i, 1)
      }
      const patch = {}
      patch[field] = list
      await saveConfig(coll, groupId, patch)
      const out = {}
      out[field] = list
      return ok(out, add ? '已添加' : '已移除')
    }
  }
  reg('linkparser/addWhitelist', mutate('whitelistDomains', true))
  reg('linkparser/removeWhitelist', mutate('whitelistDomains', false))
  reg('linkparser/addBlacklist', mutate('blacklistDomains', true))
  reg('linkparser/removeBlacklist', mutate('blacklistDomains', false))

  // ── 短链还原 ──
  reg('linkparser/expandShortUrl', async ({ user, payload }) => {
    const g = guard(user); if (g) return g
    const url = String(payload.url || '')
    if (!url) return fail('缺少 url', 400)
    const expanded = await expandShort(url).catch(function () { return url })
    return ok({ original: url, expanded: expanded, changed: expanded !== url })
  })

  // ── 统计 ──
  reg('linkparser/getStats', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    if (!groupId) return fail('缺少 groupId', 400)
    const days = Math.max(1, Math.min(365, Number(payload.days) || 30))
    const since = Date.now() - days * 86400000
    const logs = (await coll(COL_LOG).find({ groupId: groupId }).toArray())
      .filter(function (l) { return new Date(l.createdAt || 0).getTime() >= since })
    const pf = {}, dm = {}, dd = {}
    for (const l of logs) {
      pf[l.platform || '其他'] = (pf[l.platform || '其他'] || 0) + 1
      dm[l.domain || ''] = (dm[l.domain || ''] || 0) + 1
      const d = new Date(new Date(l.createdAt || 0).getTime() + 8 * 3600 * 1000).toISOString().slice(0, 10)
      dd[d] = (dd[d] || 0) + 1
    }
    return ok({
      totalParsed: logs.length,
      successCount: logs.filter(function (l) { return l.success }).length,
      autoCount: logs.filter(function (l) { return l.auto }).length,
      platformStats: Object.keys(pf).map(function (k) { return { name: k, count: pf[k] } }).sort(function (a, b) { return b.count - a.count }),
      topDomains: Object.keys(dm).map(function (k) { return { domain: k, count: dm[k] } }).sort(function (a, b) { return b.count - a.count }).slice(0, 10),
      dailyStats: Object.keys(dd).map(function (k) { return { date: k, count: dd[k] } }).sort(function (a, b) { return a.date.localeCompare(b.date) }),
      days: days,
    })
  })

  // ── 历史流水 ──
  reg('linkparser/getLogs', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    if (!groupId) return fail('缺少 groupId', 400)
    const limit = Math.max(1, Math.min(100, Number(payload.limit) || 50))
    const rows = (await coll(COL_LOG).find({ groupId: groupId }).toArray())
      .sort(function (a, b) { return new Date(b.createdAt || 0) - new Date(a.createdAt || 0) })
      .slice(0, limit)
    return ok(rows.map(function (r) {
      return {
        id: r._id, url: r.url || '', domain: r.domain || '', platform: r.platform || '',
        title: r.title || '', success: !!r.success, reason: r.reason || '',
        auto: !!r.auto,
        createdAt: r.createdAt ? new Date(r.createdAt).toISOString() : '',
      }
    }))
  })

  // ── 测试解析结果**真实发到群**（判权与卡片构造全在服务端重跑）──
  // 🚨 桌面端不构造键盘按钮（qqClient.sendGroupMessage 只支持 content/msgType）：
  //    这一点如实写在返回里，不假装「带打开按钮」。
  reg('linkparser/sendPreview', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '').trim()
    const url = String(payload.url || '').trim()
    if (!groupId) return fail('缺少 groupId', 400)
    if (!/^https?:\/\//i.test(url)) return fail('链接不是 http(s)，无法发送', 400)
    const cfg = mergeCfg(await getConfig(coll, groupId))
    if (!cfg.enabled) return fail('链接解析已关闭（请先打开总开关再发送）', 403)
    const pr = await doParse(coll, { url: url, groupId: groupId, botAppId: user.botAppId })
    if (!pr.ok) return fail('解析失败: ' + pr.error, 500)
    const d = pr.data
    if (!d.allowed) return fail(d.reason || '未通过过滤，已拦截', 403)
    let qq = null
    try { qq = require('../qqClient') } catch (e) { qq = null }
    if (!qq) return fail('未加载 QQ 客户端模块', 500)
    let r = null
    try { r = await qq.sendGroupMessage(groupId, d.message) } catch (e) { r = { ok: false, error: String((e && e.message) || e) } }
    const good = !!(r && r.ok && r.configured !== false && r.data && r.data.message_id)
    if (!good) {
      return fail('发送失败：' + String((r && (r.error || r.message)) || 'MOCK 模式未真正下发') + '（解析本身是成功的，正文见 data.md）', 502)
    }
    return ok({
      msgId: (r.data && r.data.message_id) || '',
      md: d.message,
      keyboard: false,
      note: '桌面端以 Markdown 文本下发，未构造键盘按钮',
    }, '已发送到群')
  })

  // ── 微信文章「搜到 → 解析 → 发送」：结构化 Markdown 卡片 + 「▶ 查看全文」键盘按钮 ──
  // 与 sendPreview 分开：sendPreview 是普通链接的纯文本测试发送（旧契约不动），
  // 这里只服务微信文章；判权 / 还原 / 解析 / 排版全在服务端重跑，前端只传 url + 目标。
  reg('linkparser/sendArticleCard', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '').trim()
    const channelId = String(payload.channelId || '').trim()
    const targetType = payload.targetType === 'channel' ? 'channel' : 'group'
    const targetId = targetType === 'channel' ? channelId : groupId
    const url = String(payload.url || '').trim()
    if (!targetId) return fail('请先选择推送目标（群 / 子频道）', 400)
    if (!/^https?:\/\//i.test(url)) return fail('链接不是 http(s)，无法发送', 400)
    const cfg = mergeCfg(await getConfig(coll, groupId || channelId))
    if (!cfg.enabled) return fail('链接解析已关闭（请先打开总开关再发送）', 403)
    // 失败时把可复制正文放进 data.md，方便用户手动发（fail() 本身不带 data，故显式组装）
    const failWithMd = function (message, code, md) {
      return { ok: false, code: code || 502, message: message, data: { md: md || '' } }
    }
    // meta 只来自登录用户看到的「同条搜狗结果」；服务端仍重跑判权 / 还原 / 排版，不采信前端 markdown。
    const pr = await doParse(coll, {
      url: url, groupId: groupId || channelId, botAppId: user.botAppId, meta: payload.meta,
    })
    if (!pr.ok) return failWithMd('解析失败：' + pr.error, 500, '')
    const d = pr.data
    if (!d.allowed) return failWithMd(d.reason || '未通过过滤，已拦截', 403, '')
    if (!d.wxArticle || !d.cardMarkdown) {
      return failWithMd('该链接不是微信文章，请用「测试解析」的普通发送', 400, d.message)
    }
    // 🚨 真没内容就别发「（无标题）」空卡：如实报错并给出可复制正文（fail-closed）
    if (d.ogOk === false) {
      return failWithMd('微信原文与搜狗结果都没取到标题 / 摘要 / 封面，已停止发送（不会推空卡片）：' +
        (d.ogNote || '上游未提供可用内容'), 422, d.message)
    }
    let qq = null
    try { qq = require('../qqClient') } catch (e) { qq = null }
    if (!qq) return failWithMd('未加载 QQ 客户端模块', 500, d.message)
    const send = async function (body) {
      return targetType === 'channel'
        ? await qq.sendChannelMessage(targetId, body)
        : await qq.sendGroupMessage(targetId, body)
    }
    // 三级降级。群：Markdown 卡 → 无封面 → 纯文本（含原文链接，既有口径不动）。
    // 频道：Embed 带图 → Embed 无图 → 纯文本，**不带 markdown / keyboard / mp.weixin.qq.com**
    //（这三项正是 50056 / 304057 / 304003 的触发源）。
    // 🚨 MOCK / 凭据缺失一律当场判失败，绝不继续降级、绝不记成已发送。
    const keys = { keyboard: d.cardKeyboard }
    const tries = []
    if (targetType === 'channel') {
      const cc = channelCardOf(Object.assign({}, d, { metaSource: d.metaSource }))
      // link 只给论坛发帖接口读（正文允许 URL）；文字子频道 /messages 完全不看这个字段，
      // 因此 304003 防线不变。最后一级纯文本降级也刻意不带 link。
      tries.push({ mode: 'embed', md: cc.md, body: { embed: cc.embed, content: cc.text, link: cc.link } })
      if (cc.embed.thumbnail) {
        const noCover = Object.assign({}, cc.embed)
        delete noCover.thumbnail
        tries.push({ mode: 'embed-no-cover', md: cc.md, body: { embed: noCover, content: cc.text, link: cc.link } })
      }
      tries.push({ mode: 'text', md: cc.md, body: cc.text })
    } else {
      if (keys.keyboard) {
        tries.push({ mode: 'card', md: d.cardMarkdown, body: { markdown: d.cardMarkdown, keyboard: keys.keyboard, content: '' } })
        if (d.cardFallbackMarkdown) {
          tries.push({ mode: 'no-cover', md: d.cardFallbackMarkdown, body: { markdown: d.cardFallbackMarkdown, keyboard: keys.keyboard, content: '' } })
        }
      }
      tries.push({ mode: 'text', md: d.message, body: d.message })
    }
    const errs = []
    for (const t of tries) {
      let r = null
      try { r = await send(t.body) } catch (e) { r = { ok: false, error: String((e && e.message) || e) } }
      if (r && r.configured === false) {
        return failWithMd('发送失败：QQ 未配置凭据（MOCK 模式），消息并未真正下发；请到「我的机器人」填真实 AppID / AppSecret', 502, d.message)
      }
      // 🚨 频道主动消息默认进**人工审核**：官方返回 304023（PUSH_MSG_ASYNC_OK，
      //    「推送消息异步调用成功，等待人工审核」），只给 audit_id、不给 message_id。
      //    ⚠️ 这只代表「平台收下了」，**不等于已送达**：公域机器人的频道主动消息在人工审核
      //    通过前不会出现在子频道里，机器人也无法查询进度 / 加急。所以：
      //      ① 判成功只为了避免继续降级重发（同一条消息被提交多次、多张审核单）；
      //      ② 回执必须 delivered:false，前端按「未送达」展示，绝不再写"已发送"。
      const good = !!(r && r.ok && r.data && (r.data.message_id || r.data.audit === true))
      if (good) {
        const auditing = r.data.audit === true
        // 论坛子频道（type 10007）走的是官方发帖接口 PUT /channels/{cid}/threads，
        // 回传 task_id、不是 304023 审核单；帖子一般即时可见。与文字子频道的「审核中」
        // 是两回事，回执必须分开写，不能把成功的发帖说成「未送达」、也不能让前端弹审核核对框。
        const isThread = r.data.mode === 'thread'
        const auditNote = auditing && !isThread
          ? '（官方 304023：推送消息异步调用成功，等待人工审核；人工审核通过前子频道里看不到，机器人无法查询进度或加急）'
          : ''
        return ok({
          msgId: r.data.message_id || r.data.auditId || '',
          md: t.md,
          plain: d.cardPlain || d.message,
          keyboard: targetType !== 'channel' && t.mode !== 'text' && !!keys.keyboard,
          mode: isThread ? 'thread' : t.mode,
          audit: auditing && !isThread,
          delivered: auditing ? false : true,
          auditId: isThread ? '' : (r.data.auditId || ''),
          threadTaskId: isThread ? (r.data.threadTaskId || r.data.message_id || '') : '',
          note: targetType === 'channel'
            ? (isThread
              ? '已用官方发帖接口发布为论坛帖子（标题 / 摘要 / 封面 / 阅读原文链接齐全，task_id ' + (r.data.threadTaskId || '') + '）'
              : (t.mode === 'embed' ? '频道原生 Embed 图文卡片已提交（链接需先在机器人管理端报备，故正文不含原文 URL）'
                : (t.mode === 'embed-no-cover' ? '封面未被频道接受，已提交无图 Embed 卡片'
                  : 'Embed 未被频道接受，已提交纯文本（不含未报备的原文 URL）'))) + auditNote
            : (t.mode === 'text' ? '平台拒收 Markdown 卡片，已降级为纯文本（含原文链接）'
              : (t.mode === 'no-cover' ? '封面未被平台接受，已发无封面卡片' : 'Markdown 图文卡片已下发')),
          article: {
            title: d.title, author: d.author, url: d.url, cover: d.image, ogOk: d.ogOk,
            metaSource: d.metaSource || '',
          },
        }, isThread
          ? '已发布到论坛子频道（task_id ' + (r.data.threadTaskId || '') + '，正文含可点击的「阅读原文」链接）；帖子通常即时可见，如未出现请到该子频道确认'
          : (auditing
            ? '未送达子频道：官方 304023 等待人工审核（PUSH_MSG_ASYNC_OK，审核单号 ' +
              (r.data.auditId || '未返回') + '）。文字子频道的机器人主动消息需经平台人工审核，审核通过前频道里看不到；' +
              '要立刻可见请改发到群 / 单聊，或在子频道里 @机器人 触发被动回复'
            : ('已发送' + (targetType === 'channel' ? '到子频道' : '到群'))))
      }
      errs.push(t.mode + '：' + String((r && (r.error || r.message)) || '发送未成功'))
    }
    return failWithMd('发送失败（已按卡片→无封面→纯文本逐层尝试）：' + errs.join('；'), 502, d.message)
  })

  // ── 核对「审核中」那条到底有没有真的出现在子频道 ──
  // 频道主动消息（304023）只承诺「等待人工审核」，机器人拿不到审核结果、也没有查询接口；
  // 唯一可靠的证据是**这条消息有没有真的出现在子频道消息列表里**。
  // 这里真调 GET /channels/{id}/messages?limit=50，按标题逐字匹配。三条铁律：
  //   ① 查不到 ≠ 没发出去：可能是还在审核 → 文案必须区分「最近 N 条里没有」，不写"发送失败"；
  //   ② 权限不足 / 上游报错一律 fail-closed 带官方 code（绝不返回「0 条」把用户带偏）；
  //   ③ 不采信前端传来的"已发送"结论，只认这次真查回来的消息列表。
  reg('linkparser/channelVerify', async ({ user, payload }) => {
    const g = guard(user); if (g) return g
    const channelId = String(payload.channelId || '').trim()
    const title = String(payload.title || '').trim()
    if (!channelId) return fail('缺少 channelId', 400)
    if (!title) return fail('缺少要核对的文章标题', 400)
    let qq = null
    try { qq = require('../qqClient') } catch (e) { qq = null }
    if (!qq) return fail('未加载 QQ 客户端模块', 500)
    let res = null
    try { res = await qq.getChannelMessages(channelId, 50) } catch (e) {
      const raw = String((e && e.message) || e)
      // 11253 = 平台未向本应用开放该接口（实测：读子频道消息属应用级权限，公域机器人无法自助开通）。
      // 这时不是"没发出去"，而是**没法验证**——必须说清楚，否则用户会以为核对失败＝发送失败。
      if (/11253/.test(raw)) {
        return fail('无法自动核对：平台未向本应用开放「读取子频道消息」接口（官方 11253），' +
          '只能直接到该子频道里看有没有这条。发送请求本身已被平台受理（304023 等待人工审核）。', 502)
      }
      return fail('核对失败：' + raw, 502)
    }
    if (!res || res.configured === false) {
      return fail('核对失败：' + String((res && res.error) || 'QQ 未配置凭据（MOCK 模式），无法读取子频道消息'), 502)
    }
    if (res.ok === false) return fail('核对失败：' + String(res.error || '上游未返回消息列表'), 502)
    const list = res.list || []
    const needle = title.slice(0, 24)
    const hit = list.filter(function (m) {
      const hay = [m.content || ''].concat((m.embeds || []).map(function (e) {
        return String((e && e.title) || '') + ' ' + String((e && e.description) || '')
      })).join(' ')
      return needle && hay.indexOf(needle) >= 0
    })[0] || null
    return ok({
      found: !!hit,
      scanned: list.length,
      matchedId: hit ? hit.id : '',
      matchedAt: hit ? hit.timestamp : '',
      needle: needle,
      channelId: channelId,
      checkedAt: new Date().toISOString(),
    }, hit
      ? '已出现在子频道（说明审核已通过）'
      : ('最近 ' + list.length + ' 条消息里没有这条：要么还在人工审核队列，要么已被平台拦下（机器人无法查询审核结果）'))
  })

  // ── 自动解析闸门（服务端唯一判据）──
  reg('linkparser/autoGuard', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    const url = String(payload.url || '').trim()
    if (!groupId) return ok({ skip: true, reason: '缺少 groupId' })
    const cfg = mergeCfg(await getConfig(coll, groupId))
    if (!cfg.autoEnabled) return ok({ skip: true, reason: '群内自动解析未开启' })
    const now = Date.now()
    const cooldownMs = clampInt(cfg.autoCooldownSec, 0, 3600, 30) * 1000
    const dedupeMs = clampInt(cfg.autoDedupeSec, 0, 86400, 300) * 1000
    const cap = clampInt(cfg.autoDailyCap, 1, 100, 20)

    let rows = []
    try {
      rows = (await coll(COL_LOG).find({ groupId: groupId, auto: true }).toArray())
        .filter(function (r) { return new Date(r.createdAt || 0).getTime() >= now - AUTO_WINDOW_MS })
        .sort(function (a, b) { return new Date(b.createdAt || 0) - new Date(a.createdAt || 0) })
        .slice(0, 200)
    } catch (e) {
      // 查不到流水 ⇒ 闸门不可信 ⇒ 宁可不发也不刷屏（自动回复是锦上添花，刷屏是事故）
      console.error('[linkparser] 读取流水失败，本次放弃自动回复：' + ((e && e.message) || e))
      return ok({ skip: true, reason: '频控检查失败，本次未自动回复' })
    }
    if (rows.length >= cap) return ok({ skip: true, reason: '24 小时内已自动解析 ' + rows.length + ' 条，达到上限 ' + cap + ' 条' })
    if (dedupeMs > 0 && url) {
      const dup = rows.filter(function (r) { return String(r.url || '').trim() === url })[0]
      if (dup && (now - new Date(dup.createdAt).getTime()) < dedupeMs) {
        return ok({ skip: true, reason: '该链接 ' + Math.round(dedupeMs / 1000) + ' 秒内已解析过' })
      }
    }
    if (cooldownMs > 0 && rows.length) {
      const last = new Date(rows[0].createdAt).getTime() || 0
      if (now - last < cooldownMs) return ok({ skip: true, reason: '距上次解析不足 ' + Math.round(cooldownMs / 1000) + ' 秒' })
    }
    return ok({ skip: false, reason: '' })
  })

  // ── 自动解析流水（成功/失败/原因都记；只有真跑过的才写，被闸门跳过的不写）──
  reg('linkparser/autoRecord', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    if (!groupId) return fail('缺少 groupId', 400)
    await record(coll, {
      groupId: groupId, botAppId: user.botAppId,
      url: payload.url, domain: extractDomain(String(payload.url || '')),
      platform: payload.platform, title: payload.title,
      success: payload.success === true, reason: payload.reason, auto: true,
    })
    return ok(null, '已记录')
  })
}

module.exports = {
  regAll, PLATFORMS, CFG_DEFAULTS, DEFAULT_WHITELIST, COL_CFG, COL_LOG,
  extractDomain, normDomain, identifyPlatform, doParse, buildArticleCard, buildMessage,
  normalizeMeta, unwrapSogouCover, metaTs, channelCardOf,
}
