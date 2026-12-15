'use strict'
// QQ 入站消息 → 文件夹插件的通用桥接层（主程序侧唯一入口）。
//
// 定位：网页「插件中心」是显式查询（plugin/runtime/query），QQ 里是隐式消息。
//       两者共用同一个 pluginRuntime 与同一份启用状态，绝不造第二套判据：
//         · runPlugin / claimPlugin  → server/src/pluginRuntime.js（唯一运行时）
//         · readDisabled（双键状态）→ server/src/actions/pluginRuntime.js（唯一真源）
//       桥接层只做「认领 → 执行 → 通用格式化」，不懂任何插件的业务字段。
//
// 优先级：由 qqGateway 放在「静态 command_defs」之后、「AI 自动回复」之前。
//   用户自定义模板 / 百度识图 / 种植 / 同城定位 / 群工具 / 既有 221 条命令全部优先，
//   只有这些都没命中、且插件自己 claim() 明确认领时才接管，零误伤。
//
// 图片边界（2026-11-12 更新，如实写明，不假装做得到）：
//   · 本地 assets/ 的 dataUrl 不是公网 https URL，QQ Markdown **不接受内联**，这条不变；
//   · 新闻类插件（manifest.output.cardCover === true）可拿**原文页面自己的
//     og:image**：由 server/src/newsCover.js 受控解析（SSRF 防护 / 超时 / 字节上限），
//     产出带显式尺寸的 `![封面 #Wpx #Hpx](https://...)` 插在正文最前；
//   · 上游直接给了图片字段时优先用它，免一次外网请求；
//   · 抓不到 / 被拦 / 无 og:image ⇒ **如实无图降级**，绝不编造图源、绝不发占位图，
//     也绝不调用未验证的富媒体上传接口假装「已发图」。
//   · 插件本身仍拿不到新的联网能力：封面解析发生在主程序侧，不进插件 ctx。
//
// fail-closed：缺归属、缺机器人、状态读不出、插件目录不可读、插件坏掉、
//   插件未声明 qq、入口无 claim、claim 抛错或超时 —— 一律不认领，
//   让网关继续走 AI / 兜底菜单，绝不吞掉用户消息。
const runtime = require('./pluginRuntime')
const pluginHttp = require('./pluginHttp')
const creds = require('./pluginCredentials')
const newsCover = require('./newsCover')
const paging = require('./replyPaging')
const { readDisabled } = require('./actions/pluginRuntime')

const MAX_TEXT_LEN = 80
const MAX_REPLY_CHARS = 1800
const MAX_JSON_CHARS = 1200

function decline(reason) {
  return { claimed: false, content: '', reason }
}

function normalizeText(text) {
  return String(text == null ? '' : text).trim().replace(/\s+/g, ' ').trim()
}

/**
 * 通用格式化：插件自己给 replyText 就用它（内容由插件负责，主程序不碰业务字段）；
 * 没给就按原始 JSON 摘要展示 —— 后续财务 / 考试插件不改主程序即可沿用。
 *
 * 2026-11-10 对外文案收口：不再追加「—— 文件夹插件 <插件名> v<版本号>」这类技术署名。
 * 发给 QQ 用户的回复里只保留插件自己写好的正文、来源与免责声明，
 * 绝不出现厂商名 / 接口编号 / 插件目录名 / 版本号；插件身份只留在内部 source: 'plugin:<id>' 字段里。
 */
// 按「整行」截断：正文里每条标题是 `[标题](url)`，按字符硬切会留下半截 markdown
// 链接 ⇒ 整条 Markdown 消息语法损坏、客户端发送失败。宁可少列几条，也绝不产出半截链接。
function clipAtLine(s, max) {
  if (String(s || '').length <= max) return String(s || '')
  const tail = '\n（内容较长已截断，完整信息可在插件中心查看）'
  const out = []
  let n = 0
  for (const line of String(s).split('\n')) {
    if (n + line.length + 1 > max - tail.length) break
    out.push(line)
    n += line.length + 1
  }
  return out.join('\n') + tail
}

// coverImage 只收「真实公网 https 图片 URL」；由 newsCover.coverMd 统一生成带显式
// 尺寸的 markdown 片段，调用方不能自己塞片段（避免绕过尺寸 / 协议校验）。
function format(plugin, envelope, coverImage, maxChars) {
  if (!envelope || envelope.ok !== true) {
    const why = envelope && envelope.error
      ? String(envelope.error.message || '插件未说明原因')
      : '插件未返回内容'
    return '**查询失败**\n' + why.slice(0, 200)
  }
  const d = envelope.data
  let out = ''
  if (d && typeof d.replyText === 'string' && d.replyText.trim()) {
    out = d.replyText.trim()
  } else {
    out = '**' + String(plugin.name || plugin.id) + ' 查询结果**\n```\n' +
      JSON.stringify(d, null, 1).slice(0, MAX_JSON_CHARS) + '\n```'
  }
  const cover = newsCover.coverMd(coverImage)
  if (cover) out = cover + '\n' + out
  // maxChars 省略时行为与旧版完全一致（1800 硬截断，守卫直接调 format 不受影响）。
  // 生产链路传 Infinity 取完整原文，改由 replyPaging 按屏承载，绝不再丢后半段内容。
  return clipAtLine(out, maxChars == null ? MAX_REPLY_CHARS : maxChars)
}

// 「显示全部内容」的正文来源：插件可用 data.fullText 给出**无省略**的全部条目原文
// （解梦默认只列前 8 条 × 前 12 行，完整原文在这里）。没给就返回 ''，
// 表示该插件本来就没有省略，完整视图与默认视图同源，按钮仍统一存在。
function formatFull(plugin, envelope, coverImage) {
  const d = (envelope && envelope.data) || {}
  if (typeof d.fullText !== 'string' || !d.fullText.trim()) return ''
  const cover = newsCover.coverMd(coverImage)
  return (cover ? cover + '\n' : '') + d.fullText.trim()
}

// 默认展示的正文来源：少数老插件为了适配旧的 1800 字上限，自己在 replyText 里
// 做过硬截断并写过「已按上限截取 / 可在插件中心查看」。现在长内容由 replyPaging
// 分屏承载，这类话既过时又把内容藏起来。插件用 data.displayText 给出未截断原文，
// 桥接层优先展示它；replyText 原样保留供插件中心与既有守卫使用，两者互不干扰。
function formatDisplay(plugin, envelope, coverImage) {
  const d = (envelope && envelope.data) || {}
  if (typeof d.displayText === 'string' && d.displayText.trim()) {
    const cover = newsCover.coverMd(coverImage)
    return (cover ? cover + '\n' : '') + d.displayText.trim()
  }
  return format(plugin, envelope, coverImage, Infinity)
}

/**
 * 图文卡片封面：只给 manifest.output.cardCover === true 的插件。
 * ① 上游 items[].image 直接给了真实图片 → 优先用，免一次外网请求（逐字映射，不编造）；
 * ② 否则用第一条真实原文链接解析 og:image（newsCover 受控通道）；
 * ③ 任何失败 / 无图 → 返回 ''，format 走无图降级，文字内容一字不丢。
 */
const MAX_COVER_CANDIDATES = 3
async function resolveCoverImage(data, inject) {
  const d = (data && typeof data === 'object') ? data : {}
  const items = Array.isArray(d.items) ? d.items : []
  if (!items.length) return { image: '', source: 'none', reason: 'NO_ITEMS' }
  const upstream = items.find(it => it && typeof it.image === 'string' && newsCover.safeUrl(it.image))
  if (upstream) return { image: upstream.image.trim(), source: 'upstream', reason: '' }
  // 实测中文新闻站并非每条原文页都写 og:image（澎湃有、部分门户没有）。
  // 旧版只试第一条，第一条无图就整条消息无图 ⇒ 按展示顺序取前 3 条真实原文链接
  // 并行解析，再按 items 顺序挑第一个成功；结果与网络快慢无关，保持确定性。
  const seen = Object.create(null)
  const links = []
  for (const it of items) {
    const u = String((it && (it.link || it.url)) || '')
    if (!newsCover.safeUrl(u) || seen[u]) continue
    seen[u] = 1
    links.push(u)
    if (links.length >= MAX_COVER_CANDIDATES) break
  }
  if (!links.length) return { image: '', source: 'none', reason: 'NO_SAFE_LINK' }
  const resolver = typeof inject.coverResolver === 'function' ? inject.coverResolver : newsCover.resolveCover
  const results = await Promise.all(links.map(async u => {
    try {
      const r = await resolver(u, inject.coverDeps)
      if (r && typeof r.image === 'string' && r.image) {
        return { image: r.image, source: String(r.source || 'og:image'), reason: '' }
      }
      return { image: '', source: 'none', reason: String((r && r.reason) || 'NO_OG_IMAGE') }
    } catch (e) {
      return { image: '', source: 'none', reason: 'RESOLVER_ERROR' }
    }
  }))
  const hit = results.find(x => x.image)
  return hit || { image: '', source: 'none', reason: results.map(x => x.reason).join('|') }
}

/**
 * 尝试用文件夹插件接管一条 QQ 入站消息。
 * @param {object} db  本地库（只需 collection()）
 * @param {string} text 清洗后的消息正文（群 @ 前缀已由网关去掉）
 * @param {object} ctx  {botAppId, ownerUserId, openid, groupOpenid, isC2C, msgId}
 * @param {object} [opts] 可选注入（守卫用）：{ http, credentialFor, coverResolver, coverDeps }；
 *                 生产调用不传，默认使用真 pluginHttp / pluginCredentials / newsCover。
 *                 守卫注入 coverResolver 桩即可离线真跑，绝不因封面解析触发公网请求。
 * @returns {Promise<{claimed:boolean, content:string, source?:string, pluginId?:string,
 *                    schema?:string, markdown?:boolean, reason?:string}|null>}
 *          claimed:false ⇒ 网关必须继续走原有 AI / 兜底链路。
 */
async function resolve(db, text, ctx, opts) {
  const raw = normalizeText(text)
  if (!raw || raw.length > MAX_TEXT_LEN) return decline('text-empty-or-too-long')
  if (!db || typeof db.collection !== 'function') return decline('no-db')

  const c = ctx || {}
  const ownerUserId = String(c.ownerUserId || '')
  const botAppId = String(c.botAppId || '')
  // 无主 / 无激活机器人：绝不跨账号响应，也绝不回退演示数据。
  if (!ownerUserId || !botAppId) return decline('no-owner-or-bot')

  // ── 统一分页 / 展开口令：优先于任何插件认领 ──────────────────────────
  // 只从刚才那条长内容生成的会话缓存里取屏，绝不重新跑插件：
  // 随机类插件翻页内容不会变，也不会重复真调上游 / 多扣一次额度。
  // 缓存不存在或已过期一律不认领，放行给后面的命令与 AI（fail-closed）。
  const nav = paging.parseNav(raw)
  if (nav) {
    const s = paging.load(c)
    if (!s || !Array.isArray(s.brief) || !s.brief.length) return decline('paging-session-expired')
    let expanded = !!s.expanded
    let page = Number(s.page) || 0
    if (nav.kind === 'prev') page = page - 1
    else if (nav.kind === 'next') page = page + 1
    else if (nav.kind === 'showAll') { expanded = true; page = 0 }
    else if (nav.kind === 'collapse') { expanded = false; page = 0 }
    const v = paging.viewOf(s, expanded, page)
    s.expanded = v.expanded
    s.page = v.page
    return {
      claimed: true,
      content: v.text,
      keyboard: paging.mergeKeyboard(s.pluginKeyboard, { expanded: v.expanded }),
      source: 'plugin:' + s.pluginId,
      pluginId: s.pluginId,
      markdown: true,
      reason: 'paging'
    }
  }

  let state = null
  try {
    state = await readDisabled({ uid: ownerUserId, botAppId }, n => db.collection(n))
  } catch (e) {
    return decline('state-read-error')
  }
  // persisted:false 表示状态集合真的读失败；此时不知道插件是否被停用，保守不认领。
  if (!state || state.persisted !== true) return decline('state-not-persisted')

  let scan = null
  try {
    scan = runtime.scanPlugins()
  } catch (e) {
    return decline('scan-error')
  }
  if (!scan || scan.rootError) return decline('plugin-root-unreadable')

  const candidates = (scan.plugins || []).filter(p =>
    p && p.state === 'ready' && p.qq && p.qq.enabled === true
  )
  if (!candidates.length) return decline('no-qq-plugin')

  // 在线插件的凭据读取器与受控 HTTP 通道：与插件中心 query 走同一套参数构造，
  // 双键仍是 {ownerUserId, botAppId}，绝不跨账号借用别人的 AppKey。
  // 守卫可注入桩 http / credentialFor 做离线真跑；不传时一律走真实实现。
  const credCtx = { uid: ownerUserId, botAppId }
  const inject = opts || {}
  const httpImpl = (inject.http && typeof inject.http.requestJson === 'function') ? inject.http : pluginHttp
  const credFor = typeof inject.credentialFor === 'function'
    ? inject.credentialFor
    : (name => creds.valueFor(db, credCtx, name))
  let declinedBy = ''

  for (const p of candidates) {
    const disabled = state.disabled[p.id] === true
    const runOptions = {
      disabled, http: httpImpl,
      credentialFor: credFor
    }
    let claimed = null
    try {
      claimed = await runtime.claimPlugin(null, p.id, raw, runOptions)
    } catch (e) {
      continue // 单个插件认领异常不得影响其它插件与原回复链
    }
    if (!claimed || !claimed.claimed) continue

    // 已认领：执行失败也必须给一句如实反馈，不能静默吞掉变成 AI 回复。
    // 唯一例外是插件主动放弃（decline）：裸菜名试探时未配置 / 上游失败 / 0 命中，
    // 此时放行给后面的插件与 AI，绝不把闲聊变成「插件查询失败」。
    let envelope = null
    try {
      const param = String((p.input && p.input.param) || 'text')
      const input = { [param]: raw, text: raw }
      envelope = await runtime.runPlugin(null, p.id, input, runOptions)
    } catch (e) {
      envelope = { ok: false, error: { message: '插件执行异常：' + String((e && e.message) || e) } }
    }
    if (envelope && envelope.ok === false && envelope.data && envelope.data.decline === true) {
      declinedBy = p.id
      continue
    }
    // 只有声明了 output.cardCover 的资讯类插件才解析封面；失败一律无图降级，绝不影响文字回复。
    // 守卫 / 沙箱注入了自定义 http 通道却没显式给 coverResolver ⇒ 绝不绕过该通道去发真实
    // 外网请求（离线守卫必须零公网请求，也不该为封面等 2.5s 超时）；生产调用不传 opts，
    // 走真实 newsCover。需要测封面就显式注入 coverResolver（见 verify-news-card-link.js）。
    let coverImage = ''
    let coverReason = ''
    if (p.output && p.output.cardCover === true && envelope && envelope.ok === true &&
      !(inject.http && typeof inject.coverResolver !== 'function')) {
      const cr = await resolveCoverImage(envelope.data, inject)
      coverImage = cr.image
      // 只记原因短语，不记任何 URL / 凭据；实机「为什么没图」可直接查网关日志。
      coverReason = cr.image ? ('已出图 · ' + cr.source) : ('无图降级 · ' + cr.reason)
    }
    // ── 长内容统一分页：完整原文不再被 1800 字硬截断丢掉后半段 ──────────
    // 内容一屏放得下 ⇒ 原样下发（只保留插件自带键盘，不多加按钮）；
    // 放不下 ⇒ 按整行分屏、首次只回第 1 屏，并挂统一四钮键盘。
    const pluginKb = (envelope && envelope.data && Array.isArray(envelope.data.keyboard))
      ? envelope.data.keyboard : []
    const briefText = formatDisplay(p, envelope, coverImage)
    const brief = paging.splitScreens(briefText)
    const fullView = formatFull(p, envelope, coverImage)
    const full = fullView ? paging.splitScreens(fullView) : null
    const needsPaging = brief.length > 1 || !!(full && full.length > 1)
    let content = briefText
    let keyboard = pluginKb.length ? pluginKb : null
    if (needsPaging) {
      const sess = paging.makeSession({ brief, full, pluginId: p.id, pluginKeyboard: pluginKb })
      paging.save(c, sess)
      const v = paging.viewOf(sess, false, 0)
      content = v.text
      keyboard = paging.mergeKeyboard(pluginKb, { expanded: false })
    }
    return {
      claimed: true,
      content,
      keyboard,
      coverReason,
      source: 'plugin:' + p.id,
      pluginId: p.id,
      schema: String((p.output && p.output.schema) || ''),
      markdown: true,
      reason: 'claimed'
    }
  }
  return decline(declinedBy ? 'plugin-declined:' + declinedBy : 'not-claimed')
}

module.exports = {
  resolve, format, formatFull, formatDisplay, decline, normalizeText,
  MAX_TEXT_LEN, MAX_REPLY_CHARS, MAX_JSON_CHARS
}
