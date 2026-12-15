/**
 * 桌面自托管后端 ·「百度识图 / 发图即识别」真实链路
 * ─────────────────────────────────────────────────────────────
 * 对齐：cloudfunctions/qq-bot-webhook/index.js
 *   · 3010-3081 百度 access_token + image-classify（plant/animal/dish/general 万物识别）
 *   · 3210-3228 _autoRecognizeImage 纯图片「发图即识别」结果卡片
 *   · 3231-3270 _communityRecognizeCmd「识图 / 植物识别」命令
 *
 * 事故背景（2026-11-07，用户截图：百度 API 配置「已配置」，但识图不能正常识别）：
 *   ① service_keys 里百度 API Key / Secret Key 已按机器人隔离存好，
 *      可 serviceKeys 的百度卡 usage 却明写「桌面端当前没有图片识别入口，
 *      不会发起百度上游请求」——密钥从来没有被任何链路消费；
 *   ② qqGateway.handleIncoming 用 String(d.content) 判空后立即 return，
 *      QQ 的纯图片消息 content 为空、图片只在 d.attachments[].url，
 *      于是「发一张花」这条消息连日志都进不去，更不可能识别；
 *   ③ 静态 commandDefs 的「花草识别」还只会回「请去小程序上传照片」的死链引导。
 *
 * 现在：网关把图片 URL 交给本模块 → 本机下载图片二进制 → base64 直传百度
 *   image-classify（不依赖百度抓取 QQ 会过期的临时链）→ 真结果才渲染卡片。
 *   发纯图片自动识别；「识图 / 植物识别 / 花草识别 / 拍照识花 / 百度识图」等
 *   命令可带图片 URL，也可反查该用户最近一张图。
 *   2026-11-21：植物接口把非植物判成「非植物 2.8%」时，自动降级到用户已开通的
 *   advanced_general（万物识别），keyword/root 归一化为 name 后渲染通用卡片；
 *   显式「万物识别 / 通用识别 / 物体识别」则直达该端点，不再多花一次植物配额。
 *
 * 铁律：
 *   ① 只认 service_keys 中当前 bot 的 Key，绝不回退 env、绝不跨机器人串用；
 *      没 Key 就如实说没配置，不拿历史结果 / 固定花名冒充识别。
 *   ② token / 图片 / 识别任一环失败都逐字回原因，绝不假成功；
 *      百度 HTTP 200 也可能带 error_code，必须检查。
 *   ③ 明文 Key / Secret / token 绝不进回复文案与日志（scrub 统一过滤）。
 *   ④ 图片只取 http(s) 公网地址、拒绝内网、限 4MB / 8s，避免 SSRF 与超大请求。
 */
'use strict'

const { URL } = require('url')
const serviceKeys = require('./serviceKeys')

const BAIDU_HOST = 'https://aip.baidubce.com'
const TOKEN_URL = BAIDU_HOST + '/oauth/2.0/token'
const ENDPOINTS = {
  plant: '/rest/2.0/image-classify/v1/plant',
  animal: '/rest/2.0/image-classify/v1/animal',
  ingredient: '/rest/2.0/image-classify/v1/ingredient',
  car: '/rest/2.0/image-classify/v1/car',
  dish: '/rest/2.0/image-classify/v2/dish',
  // 通用物体和场景识别高级版（用户开通的「万物识别」）：返回 keyword/root/score，
  // 与植物接口不同名，必须归一化后再渲染，否则会显示「未知植物」。
  general: '/rest/2.0/image-classify/v2/advanced_general'
}
const CATEGORY_LABELS = {
  plant: '植物识别', animal: '动物识别', ingredient: '食材识别',
  car: '车型识别', dish: '菜品识别', general: '通用物体和场景识别'
}
const CATEGORY_EMOJI = {
  plant: '🌿', animal: '🐾', ingredient: '🥗', car: '🚗', dish: '🍽️', general: '🔍'
}
const WORD_CATEGORY = {
  '植物识别': 'plant', '花草识别': 'plant', '拍照识花': 'plant',
  '百度识图': 'plant', '动物识别': 'animal', '菜品识别': 'dish',
  '识图': 'plant', '看图识物': 'plant', '识别': 'plant',
  '识别一下': 'plant', '这是什么': 'plant',
  // 万物识别显式入口：想直接识别任意物体，不必先被植物接口判成「非植物」再降级
  '万物识别': 'general', '通用识别': 'general', '物体识别': 'general',
  '识别万物': 'general', '通用物体识别': 'general'
}
const CMD_WORDS = Object.keys(WORD_CATEGORY).join('|')
const CMD_RE = new RegExp('^(?:' + CMD_WORDS + ')\\s*(.*)$')

const MAX_IMAGE_BYTES = 4 * 1024 * 1024
const TOKEN_TIMEOUT_MS = 8000
const RECOGNIZE_TIMEOUT_MS = 15000
const IMAGE_TIMEOUT_MS = 8000
// 百度 token 相关错误码：110 Access token invalid / 111 Access token expired / 100 Invalid parameter
const TOKEN_ERROR_CODES = [100, 110, 111]

const NO_KEY_MD = '🔍 **看图识物未配置**\n\n请在「AI 助手 → 第三方 API Keys → 百度 API 配置」保存 API Key / Secret Key 后重试。\n💡 本机不会编造识别结果，也不会拿历史结果凑数。'
const NO_IMAGE_MD = '🔍 没找到可识别的图片。用法：直接发一张图片（植物给养护建议，其它物体自动走万物识别）；或发「万物识别 / 植物识别 / 识图 图片URL」（URL 需 http(s) 开头）；也可先发图再发命令。'

// 进程内 token 缓存：按 apiKey 隔离，换机器人 / 换 Key 都不会串 token。
const TOKEN_CACHE = new Map()
// 进程内最近图片：网关收到图片时登记，供「识图」无参命令反查；DB 里另有冗余落库。
const RECENT_IMAGE = new Map()

function scrub(s, secrets) {
  let out = String(s == null ? '' : s)
  for (const k of secrets || []) {
    const v = String(k || '')
    if (v) out = out.split(v).join('***')
  }
  return out.slice(0, 240)
}

/** 群 @ / CQ / 斜杠前缀清洗，与 communityLoc.clean 同口径 */
function clean(text) {
  let s = String(text == null ? '' : text)
    .replace(/<@!?\d+>/g, ' ')
    .replace(/\[@[^\]]*\]/g, ' ')
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  s = s.replace(/^\/+/, '').replace(/^@[^\s]+\s*/, '')
  return s.replace(/\s+/g, ' ').trim()
}

/** 规范化 QQ 附件图片地址：补全协议相对 URL，只放行 http(s) */
function normalizeImageUrl(u) {
  let s = String(u == null ? '' : u).trim()
  if (!s) return ''
  if (s.indexOf('//') === 0) s = 'https:' + s
  if (!/^https?:\/\//i.test(s)) return ''
  return s
}

/** QQ v2 图片可能在 attachments、msg_elements，或顶层的 image / image_url */
function imageUrlFrom(d) {
  const obj = d || {}
  const atts = Array.isArray(obj.attachments) ? obj.attachments : []
  for (const a of atts) {
    if (!a || !a.url) continue
    const ct = String(a.content_type || a.contentType || '')
    if (ct && ct.indexOf('image') < 0) continue
    const u = normalizeImageUrl(a.url)
    if (u) return u
  }
  const els = Array.isArray(obj.msg_elements) ? obj.msg_elements : []
  for (const e of els) {
    if (!e || e.type !== 'image' || !e.url) continue
    const u = normalizeImageUrl(e.url)
    if (u) return u
  }
  return normalizeImageUrl(obj.image_url || obj.imageUrl || (obj.image && obj.image.url) || '')
}

function recentKey(ctx) {
  const c = ctx || {}
  // 群与单聊分键：群里不同成员发的图片不能互相串用。
  return String(c.botAppId || '') + '|' + String(c.groupOpenid || '') + '|' + String(c.openid || '')
}
function noteImage(ctx, url) {
  const u = normalizeImageUrl(url)
  if (u) RECENT_IMAGE.set(recentKey(ctx), u)
  return u
}
/** 先查进程内最近图，再查入站消息落库的 imageUrl（按 bot + 用户隔离） */
async function recentImage(db, ctx) {
  const mem = RECENT_IMAGE.get(recentKey(ctx)) || ''
  if (mem) return mem
  try {
    if (!db || typeof db.collection !== 'function') return ''
    // 单聊落 c2c_messages，群聊落 group_messages（网关入站两处都写了 imageUrl）。
    const isGroup = !!(ctx && ctx.groupOpenid)
    const collName = isGroup ? 'group_messages' : 'c2c_messages'
    const who = isGroup
      ? { groupOpenid: String(ctx.groupOpenid) }
      : { openid: String((ctx && ctx.openid) || '') }
    const rows = await db.collection(collName).find(Object.assign({
      botAppId: String((ctx && ctx.botAppId) || ''),
      direction: 'in'
    }, who)).toArray()
    const hits = (rows || []).filter(function (r) { return r && r.imageUrl })
      .sort(function (a, b) { return new Date(b.createdAt || 0) - new Date(a.createdAt || 0) })
    return hits.length ? normalizeImageUrl(hits[0].imageUrl) : ''
  } catch (e) { return '' }
}

/** 解析识图意图；不认识返回 null，交回原回复链 */
function parse(text, isPureImage) {
  if (isPureImage) return { kind: 'auto', category: 'plant', url: '' }
  const s = clean(text)
  if (!s) return null
  const m = s.match(CMD_RE)
  if (!m) return null
  const arg = String(m[1] || '').trim()
  return {
    kind: 'command',
    word: s.split(/\s+/)[0],
    category: WORD_CATEGORY[s.split(/\s+/)[0]] || 'plant',
    url: normalizeImageUrl(arg)
  }
}

/** 读当前机器人自己的百度密钥：缺 Key / 缺 bot 一律 fail-closed，不回退 env */
async function keysFor(db, ctx) {
  let r = null
  // 唯一真源：serviceKeys 的百度卡读取器（缺 bot / 缺字段一律空，不回退 env）。
  try { r = await serviceKeys.baiduKeysFor(db, ctx || {}) } catch (e) { r = null }
  return {
    apiKey: String((r && r.apiKey) || ''),
    secretKey: String((r && r.secretKey) || ''),
    appId: String((r && r.appId) || '')
  }
}

function withTimeout(ms) {
  const ctl = new AbortController()
  const to = setTimeout(function () { ctl.abort() }, ms)
  return { signal: ctl.signal, done: function () { clearTimeout(to) } }
}

/** 百度全部接口都是 application/x-www-form-urlencoded POST；失败不抛，返回可诊断对象 */
async function postForm(url, fields, timeoutMs) {
  const t = withTimeout(timeoutMs || TOKEN_TIMEOUT_MS)
  try {
    const body = Object.keys(fields).map(function (k) {
      return encodeURIComponent(k) + '=' + encodeURIComponent(fields[k])
    }).join('&')
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body, signal: t.signal
    })
    const text = await r.text()
    let j = null
    try { j = JSON.parse(text) } catch (e) { j = null }
    return { status: r.status, json: j, raw: String(text || '').slice(0, 200) }
  } catch (e) {
    return { status: 0, json: null, raw: '', err: String((e && e.message) || e).slice(0, 160) }
  } finally { t.done() }
}

/** 图片地址安全检查：只放行 http(s) 公网主机，阻断内网 SSRF */
function safeImageUrl(url) {
  const s = normalizeImageUrl(url)
  if (!s) return null
  let u = null
  try { u = new URL(s) } catch (e) { return null }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
  const h = String(u.hostname || '').toLowerCase()
  if (!h || /^(localhost|::1|0\.0\.0\.0|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h)) return null
  return u
}

/** 本机下载图片 → base64，避免把 QQ 会过期的临时链丢给百度抓取 */
async function fetchImage(url, timeoutMs) {
  const u = safeImageUrl(url)
  if (!u) return { ok: false, reason: '图片地址不是可访问的 http(s) 公网地址' }
  const t = withTimeout(timeoutMs || IMAGE_TIMEOUT_MS)
  try {
    const r = await fetch(u.href, {
      signal: t.signal, redirect: 'follow',
      headers: { 'User-Agent': 'Mozilla/5.0 BOTbuddy/1.0', Accept: 'image/*,*/*;q=0.8' }
    })
    if (!r.ok) return { ok: false, reason: '图片下载失败（HTTP ' + r.status + '）' }
    const ct = String((r.headers && r.headers.get && r.headers.get('content-type')) || '')
    if (ct && !/^image\//i.test(ct) && !/octet-stream/i.test(ct)) {
      return { ok: false, reason: '图片地址返回的不是图片内容（' + ct.slice(0, 60) + '）' }
    }
    const declared = Number((r.headers && r.headers.get && r.headers.get('content-length')) || 0)
    if (declared > MAX_IMAGE_BYTES) return { ok: false, reason: '图片超过 4MB 限制' }
    const buf = Buffer.from(await r.arrayBuffer())
    if (!buf.length) return { ok: false, reason: '图片内容为空' }
    if (buf.length > MAX_IMAGE_BYTES) return { ok: false, reason: '图片超过 4MB 限制' }
    return { ok: true, base64: buf.toString('base64'), bytes: buf.length, contentType: ct }
  } catch (e) {
    return { ok: false, reason: '图片下载异常：' + String((e && e.message) || e).slice(0, 120) }
  } finally { t.done() }
}

/** 取 access_token：按 apiKey 缓存，force 时强制刷新（token 失效重试用） */
async function accessToken(apiKey, secretKey, force) {
  const hit = TOKEN_CACHE.get(apiKey)
  if (!force && hit && hit.token && Date.now() < hit.expiresAt) {
    return { ok: true, token: hit.token, cached: true }
  }
  const r = await postForm(TOKEN_URL, {
    grant_type: 'client_credentials', client_id: apiKey, client_secret: secretKey
  }, TOKEN_TIMEOUT_MS)
  const secrets = [apiKey, secretKey]
  if (!r.status) return { ok: false, reason: scrub('百度鉴权请求失败：' + r.err, secrets) }
  if (r.status < 200 || r.status >= 300) return { ok: false, reason: '百度鉴权 HTTP ' + r.status }
  const j = r.json
  if (!j || !j.access_token) {
    const detail = j ? String(j.error_description || j.error_msg || j.error || '') : (r.raw || '返回非 JSON')
    return { ok: false, reason: scrub('百度鉴权未返回 access_token（' + detail + '）', secrets) }
  }
  const expiresIn = Number(j.expires_in || 2592000)
  TOKEN_CACHE.set(apiKey, {
    token: String(j.access_token),
    expiresAt: Date.now() + Math.max(60, expiresIn - 3600) * 1000
  })
  return { ok: true, token: String(j.access_token), cached: false }
}

/** 真调百度 image-classify；error_code / 空结果 / 网络错一律如实失败 */
async function recognize(base64, category, apiKey, secretKey) {
  const path = ENDPOINTS[category] || ENDPOINTS.plant
  const secrets = [apiKey, secretKey]
  for (let attempt = 0; attempt < 2; attempt++) {
    const t = await accessToken(apiKey, secretKey, attempt > 0)
    if (!t.ok) return { ok: false, reason: t.reason }
    const url = BAIDU_HOST + path + '?access_token=' + encodeURIComponent(t.token)
    const fields = { image: base64, top_num: '5' }
    // 万物识别不消费百科字段；垂直接口保持原参数一字不变（守卫按 image/top_num 校验）
    if (category !== 'general') fields.baike_num = '3'
    const r = await postForm(url, fields, RECOGNIZE_TIMEOUT_MS)
    if (!r.status) return { ok: false, reason: scrub('百度识别请求失败：' + r.err, secrets.concat([t.token])) }
    if (r.status < 200 || r.status >= 300) return { ok: false, reason: '百度识别 HTTP ' + r.status }
    const j = r.json
    if (!j) return { ok: false, reason: '百度识别返回非 JSON（HTTP ' + r.status + '）' }
    if (j.error_code) {
      const code = Number(j.error_code)
      if (TOKEN_ERROR_CODES.indexOf(code) >= 0 && attempt === 0) {
        TOKEN_CACHE.delete(apiKey)
        continue
      }
      return {
        ok: false,
        reason: scrub('百度识图接口错误(' + j.error_code + ')：' + String(j.error_msg || '未知错误'), secrets.concat([t.token]))
      }
    }
    const items = Array.isArray(j.result) ? j.result : []
    if (!items.length) return { ok: false, reason: '百度未返回识别结果', empty: true }
    return { ok: true, items: normalizeItems(items), logId: String(j.log_id || '') }
  }
  return { ok: false, reason: '百度鉴权失效，刷新 token 后仍未通过' }
}

// 万物识别返回 keyword/root，植物等垂直接口返回 name/baike_info。
// 统一成 name 供卡片共用；不删上游原始字段，便于诊断。
function normalizeItems(items) {
  return (Array.isArray(items) ? items : []).map(function (it) {
    if (!it || typeof it !== 'object' || it.name || !it.keyword) return it
    return Object.assign({}, it, { name: String(it.keyword) })
  })
}

// 百度植物接口对非植物图会返回「非植物 + 极低分」；此时必须改走万物识别，
// 否则用户已开通的通用物体接口永远不会被调用（发机器人图只得到 2.8% 非植物）。
function shouldFallbackToGeneral(items) {
  const top = Array.isArray(items) ? items[0] : null
  if (!top) return true
  const name = String(top.name || top.keyword || '')
  if (name.indexOf('非植物') >= 0) return true
  const s = Number(top.score)
  return isFinite(s) && s < 0.001
}

function scoreOf(it) {
  return (it && it.score != null) ? '（相似度 ' + (Number(it.score) * 100).toFixed(1) + '%）' : ''
}

/** 纯图片自动识别：逐字对齐云端 _autoRecognizeImage 的结果卡片 */
function autoMd(items) {
  const top = items[0] || {}
  const name = String(top.name || '未知植物')
  const desc = String((top.baike_info && top.baike_info.description) || '')
  return '🌿 **植物识别结果**\n\n**' + name + '** ' + scoreOf(top) + '\n\n' +
    (desc ? '📖 ' + desc.slice(0, 120) + '\n\n' : '') +
    '💧 想知道养护方法，发「养护 ' + name + '」\n' +
    '🔄 认错了？发「植物识别」+换张清晰叶子/花的照片'
}

// 万物识别结果卡片：keyword 已归一化为 name，root 是百度大类（如「动物」「生活用品」）。
function generalMd(items, commandMode) {
  const lines = (Array.isArray(items) ? items : []).slice(0, commandMode ? 5 : 3).map(function (it, i) {
    const name = String((it && it.name) || '未知物体')
    const root = String((it && it.root) || '')
    return (i + 1) + '. **' + name + '** ' + scoreOf(it) + (root ? '（' + root + '）' : '')
  })
  return '🔍 **看图识物结果**（百度通用物体和场景识别）：\n\n' + lines.join('\n') +
    '\n\n💡 想识别植物并获取养护建议，发「植物识别」+图片；也可发「万物识别 / 动物识别 / 菜品识别」+图片指定类别'
}

/** 命令识别：多候选列表，逐字对齐云端 _communityRecognizeCmd */
function commandMd(items, category) {
  const cat = ENDPOINTS[category] ? category : 'plant'
  const lines = items.slice(0, 5).map(function (it, i) {
    const bk = String((it && it.baike_info && it.baike_info.description) || '')
    return (i + 1) + '. **' + String((it && it.name) || '未知') + '** ' + scoreOf(it) +
      (bk ? '\n   ' + bk.slice(0, 60) : '')
  })
  return (CATEGORY_EMOJI[cat] || '🔍') + ' **识别结果**（百度 ' + (CATEGORY_LABELS[cat] || '植物识别') + '）：\n' +
    lines.join('\n') + '\n\n💡 类型更准可发「植物识别 / 动物识别 / 菜品识别」+图片'
}

function failMd(reason) {
  return '🔍 **识别未完成**\n\n• 原因：' + reason +
    '\n💡 数据来源：百度 AI（未取得结果，不编造识别结论）'
}

/**
 * 统一入口：由 qqGateway 在本机真实交互层调用。
 * @returns {Promise<{content:string,source:string,markdown:boolean,items?:Array}|null>}
 */
async function resolve(db, text, ctx) {
  const c = ctx || {}
  const isPureImage = !!c.isPureImage || (!String(text || '').trim() && !!c.imageUrl)
  const q = parse(text, isPureImage)
  if (!q) return null

  const keys = await keysFor(db, c)
  if (!keys.apiKey || !keys.secretKey) {
    return { content: NO_KEY_MD, source: 'baidu_vision:no_key', markdown: true }
  }
  const url = q.url || normalizeImageUrl(c.imageUrl) || await recentImage(db, c)
  if (!url) return { content: NO_IMAGE_MD, source: 'baidu_vision:no_image', markdown: true }

  const img = await fetchImage(url)
  if (!img.ok) return { content: failMd(img.reason), source: 'baidu_vision:image_fail', markdown: true }
  const rec = await recognize(img.base64, q.category, keys.apiKey, keys.secretKey)
  if (!rec.ok) {
    return { content: failMd(rec.reason), source: 'baidu_vision:api_fail', markdown: true }
  }

  // 植物接口把非植物判成「非植物 2.8%」时，自动改走用户开通的万物识别。
  // 显式指定其它类别或 general 自身不再降级，避免无谓的第二笔配额。
  if (q.category === 'plant' && shouldFallbackToGeneral(rec.items)) {
    const gen = await recognize(img.base64, 'general', keys.apiKey, keys.secretKey)
    noteImage(c, url)
    if (gen.ok) {
      return {
        content: generalMd(gen.items, q.kind === 'command'),
        source: 'baidu_vision:' + (q.kind === 'auto' ? 'auto_general' : 'command_general'),
        markdown: true,
        items: gen.items
      }
    }
    // 万物识别不可用：保留植物接口真实结果并如实附原因，绝不编造物体名
    const base = q.kind === 'auto' ? autoMd(rec.items) : commandMd(rec.items, q.category)
    return {
      content: base + '\n\n🔎 已尝试万物识别但未成功：' + gen.reason +
        '\n💡 可在百度控制台开通「通用物体和场景识别高级版」后重试',
      source: 'baidu_vision:' + (q.kind === 'auto' ? 'auto' : 'command') + '_general_fail',
      markdown: true,
      items: rec.items
    }
  }

  noteImage(c, url)
  return {
    content: q.kind === 'auto' ? autoMd(rec.items) : commandMd(rec.items, q.category),
    source: 'baidu_vision:' + (q.kind === 'auto' ? 'auto' : 'command'),
    markdown: true,
    items: rec.items
  }
}

/** 供「检查连通」用：只验证密钥能否换到 token，不消耗识图配额 */
async function checkKeys(apiKey, secretKey) {
  const a = String(apiKey || '')
  const s = String(secretKey || '')
  if (!a || !s) return { ok: false, reason: '缺少 API Key 或 Secret Key' }
  const r = await accessToken(a, s, true)
  return r.ok ? { ok: true } : { ok: false, reason: r.reason }
}

module.exports = {
  BAIDU_HOST, ENDPOINTS, CATEGORY_LABELS, WORD_CATEGORY,
  NO_KEY_MD, NO_IMAGE_MD, MAX_IMAGE_BYTES,
  TOKEN_CACHE, RECENT_IMAGE,
  scrub, clean, normalizeImageUrl, imageUrlFrom, recentKey, noteImage, recentImage,
  parse, keysFor, safeImageUrl, postForm, fetchImage, accessToken, recognize,
  scoreOf, normalizeItems, shouldFallbackToGeneral, autoMd, generalMd, commandMd, failMd, resolve, checkKeys
}
