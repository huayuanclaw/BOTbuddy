'use strict'
// 在线热搜插件（文件夹插件标准入口，ShowAPI 热搜 3628）。
//
// 与 recipe-showapi / news-showapi / health-showapi / dream-showapi / disease-showapi 共用同一份
// showapiAppKey 凭据：ShowAPI 对 3628 与 1164 / 109 / 90 / 1601 / 546 的鉴权完全一致——
// 都是 query 参数 appKey，无需 appSecret / 签名。因此「第三方 API Keys / 在线数据源」
// 里填一次 AppKey，六者都能用（填一次即可六用）。
//
// 接入点（OpenAPI 3.0 逐字核实）：
//   /3628-1  获取热搜（无参数）  → showapi_res_body{ list:[{url,title,summary,rank}], remark, ret_code }
//
// 路由：scanPlugins 按目录名 .sort() 升序遍历，hotsearch-showapi（h-o）排在 health-showapi（h-e）
//   之后、news-showapi（n）之前。因此「热搜」会被本插件优先于 news-showapi 认领；而「新闻 / 头条 /
//   热点 / 资讯」等不含「热搜 / 热榜」词的诉求仍由 news-showapi 处理，互不抢认领。
//
// 模式分派（claim 只认显式「热搜 / 热榜」意图，绝不认领闲聊 / 新闻 / 菜谱 / 疾病 / 解梦）：
//   热搜接口无参数，run 一律调用 /3628-1；claim 仅决定 QQ 入站消息是否认领。
//
// 契约：
//   run(input, ctx) → { ok:true, data:<hotsearch/v1> } 或 { ok:false, error, data:{decline} }
//   claim(input, ctx) → boolean（QQ 入站消息认领，见 pluginRuntime.claimPlugin）
//   ctx.requestJson 由主程序按 manifest.network 注入，唯一可见的外部能力；
//   AppKey 主程序注入请求，插件永远拿不到明文。
//
// 不编造原则（上游字段逐字映射）：
//   · 上游字段缺失 → 逐项标「上游未提供 / 缺则空串」，不补占位值；
//   · 0 命中 / 缺凭据 / 上游错误 → 原样逐字回，不编演示热搜；
//   · 合规边界：上游 OpenAPI 明确「仅供内部数据分析、统计及机器学习使用，不得用于终端展示。
//     版权问题请联系新闻发布者。」本插件如实标注（compliance 字段 + replyText 末尾），
//     不伪造合规能力，对外展示前由使用者自行评估版权与当地合规要求。
//
// decline：热搜是显式意图（claim 只认热搜关键词），失败时 decline=false，如实把原因回给用户；
//   绝不静默放行把闲聊变成「插件查询失败」。
//
// QQ 图文卡片（2026-11-12）：正文不出现裸 URL，标题写成 `[标题](原文链接)` 可点跳转；
//   封面由主程序按 manifest.output.cardCover 解析原文 og:image，插件不联网、不编造图源。

const SCHEMA = 'hotsearch/v1'
const PATH_HOTSEARCH = '/3628-1'
const CREDENTIAL = 'showapiAppKey'
const MAX_LEN = 40
const COMPLIANCE = '上游声明「仅供内部数据分析、统计及机器学习使用，不得用于终端展示。版权问题请联系新闻发布者。」本结果仅作开发者自用参考，对外展示前请自行评估版权与当地合规要求。'
// 插件正文预算：桥接层 MAX_REPLY_CHARS=1800，给封面片段 / 尾部声明留余量。
const REPLY_BUDGET = 1450

function textOf(input) {
  if (typeof input === 'string') return input
  if (!input || typeof input !== 'object') return ''
  for (const k of ['query', 'text', 'keyword', 'name', 'input', 'q']) {
    if (typeof input[k] === 'string' && input[k].trim()) return input[k]
  }
  return ''
}

// 显式热搜意图：只认「热搜 / 热榜」家族，绝不认领「新闻 / 头条 / 热点 / 资讯」等（留给 news-showapi）。
// 注意：scanPlugins 字典序使本插件在 news-showapi 之前被认领，因此「热搜」会优先被本插件接管。
const HOTSEARCH_WORDS = [
  '热搜', '热榜', '热搜榜', '今日热搜', '实时热搜', '全网热搜', '最新热搜',
  '微博热搜', '百度热搜', '抖音热搜', '知乎热搜', '头条热榜', '热搜前十', '热搜排名', '热搜第一'
]
function isHotsearchIntent(input) {
  const t = textOf(input).trim()
  if (!t) return false
  // 直接以热搜 / 热榜词开头
  if (/^(热搜|热榜|今日热搜|实时热搜|全网热搜|最新热搜|微博热搜|百度热搜|抖音热搜|知乎热搜|头条热榜|热搜榜|热搜排名|热搜前十|热搜第一)/.test(t)) return true
  // 以热搜 / 热榜词结尾
  if (/(热搜|热榜|热搜榜|热搜排名|热搜前十|热搜第一)$/.test(t)) return true
  // 含热搜 / 热榜词
  if (HOTSEARCH_WORDS.some(w => t.indexOf(w) >= 0)) return true
  return false
}

function declineErr(code, message, explicit) {
  return {
    ok: false,
    error: { code, message },
    data: { decline: !explicit, available: [] }
  }
}

// ── QQ Markdown 图文卡辅助（与 news-showapi / server/src/subCard.js 同口径）──
// 上游 title / summary 偶发含 HTML 标签（含 <img src>），必须整段剥掉：否则标签里的
// URL 会被 QQ 染成裸链接、还可能在截断处留下半截 HTML。与 feeds.stripTags 同口径，
// 且先解实体再去标签，杜绝 `&lt;img&gt;` 绕过。
function plainText(s) {
  return String(s == null ? '' : s)
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"').replace(/&#39;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, function (_m, h) { return String.fromCharCode(parseInt(h, 16)) })
    .replace(/&#(\d+);/g, function (_m, d) { return String.fromCharCode(parseInt(d, 10)) })
    .replace(/&amp;/gi, '&')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ').trim()
}
function mdSafe(s) {
  return plainText(s).replace(/[*_`\[\]()]/g, ' ').replace(/\s+/g, ' ').trim()
}
function isHttpUrl(s) {
  // 允许 URL 含 ')'（新闻链接常见），闭合问题由 mdLink 的 %29 转义解决。
  return /^https?:\/\/[^\s]+$/i.test(String(s == null ? '' : s).trim())
}
// 可点标题：URL 合法 → [标题](链接)（正文不显示裸 URL）；无链接 / 非法 → 纯文字，绝不留死链。
function mdLink(title, url, maxTitle) {
  const t = mdSafe(title).slice(0, maxTitle || 48) || '（上游未提供标题）'
  const u = String(url == null ? '' : url).trim()
  if (!isHttpUrl(u)) return t
  const safe = u.replace(/\)/g, '%29').replace(/\[/g, '%5B').replace(/\]/g, '%5D')
  return '[' + t + '](' + safe + ')'
}
// 官方 3628-1 无图片字段；上游真给了才逐字映射，绝不编造图源。
const IMAGE_KEYS = ['image', 'imageUrl', 'imageurl', 'pic', 'picUrl', 'img', 'imgUrl', 'thumb', 'thumbnail', 'cover', 'coverUrl']
function imageOf(raw) {
  const it = (raw && typeof raw === 'object') ? raw : {}
  for (const k of IMAGE_KEYS) {
    const v = it[k]
    if (typeof v === 'string' && isHttpUrl(v)) return v.trim()
  }
  if (Array.isArray(it.imageurls) && it.imageurls.length) {
    const v = it.imageurls[0] && it.imageurls[0].url
    if (typeof v === 'string' && isHttpUrl(v)) return v.trim()
  }
  return ''
}
// 按整行累加，超限停止列条目；尾部来源与合规声明一字不丢（绝不按字符硬切 markdown 链接）。
function joinReply(head, body) {
  const tail = ['', '—— 内容来源于网络，版权归原作者，仅供参考', COMPLIANCE]
  const lines = head.slice()
  let n = lines.join('\n').length + tail.join('\n').length + 1
  for (const line of body) {
    if (n + line.length + 1 > REPLY_BUDGET) break
    lines.push(line)
    n += line.length + 1
  }
  return lines.concat(tail).join('\n')
}

function makeSources(env, count) {
  return [
    {
      type: 'remote-api',
      path: 'route.showapi.com' + PATH_HOTSEARCH,
      note: '本次真实调用：获取热搜（无参数），返回 ' + count + ' 条；showapi_res_id=' + String(env && env.showapi_res_id || '（上游未提供）')
    },
    {
      type: 'remote-doc',
      path: 'www.showapi.com/apis/hotsearch-internet-3628',
      note: '接口字段口径来自官方 OpenAPI 文档；热搜内容来源于网络，版权归原作者，仅供参考'
    }
  ]
}

function buildHotsearch(body, explicit, env) {
  const list = Array.isArray(body.list) ? body.list : []
  if (!list.length) return declineErr('HOTSEARCH_EMPTY', 'ShowAPI 暂未返回热搜列表（上游返回 0 条）', explicit)
  const items = list.map((it, i) => ({
    type: 'hotsearch',
    rank: Number(it.rank) || (i + 1),
    title: plainText(it.title) || '上游未提供',
    summary: plainText(it.summary),
    url: String(it.url || ''),
    image: imageOf(it)
  }))
  const total = items.length
  const result = {
    schema: SCHEMA,
    mode: 'hotsearch',
    query: '', keyword: '',
    total,
    summary: '最新热搜共 ' + total + ' 条',
    items,
    sources: makeSources(env, items.length),
    compliance: COMPLIANCE,
    replyText: replyHotsearch(items)
  }
  return { ok: true, data: result }
}

function replyHotsearch(items) {
  const head = ['**最新热搜**', '']
  const body = []
  items.slice(0, 30).forEach((it, i) => {
    const r = it.rank || (i + 1)
    body.push(r + '. ' + mdLink(it.title, it.url))
    if (it.summary) body.push('   ' + mdSafe(it.summary).slice(0, 46))
  })
  return joinReply(head, body)
}

module.exports = {
  claim: isHotsearchIntent,
  isHotsearchIntent, plainText, mdSafe, mdLink, imageOf, isHttpUrl, joinReply, replyHotsearch, REPLY_BUDGET,
  SCHEMA, PATH_HOTSEARCH, CREDENTIAL, MAX_LEN, COMPLIANCE,
  async run(input, ctx) {
    const explicit = isHotsearchIntent(input)
    const raw = textOf(input)
    if (!raw) return declineErr('HOTSEARCH_INPUT_EMPTY', '请输入热搜相关指令，例如「热搜」「微博热搜」「今日热搜榜」', explicit)
    if (raw.length > MAX_LEN) {
      return declineErr('HOTSEARCH_INPUT_TOO_LONG', '热搜指令不能超过 ' + MAX_LEN + ' 个字符', explicit)
    }
    const c = ctx || {}
    if (typeof c.requestJson !== 'function') {
      return declineErr('HTTP_NOT_AVAILABLE', '主程序未提供受控 HTTP 通道，在线热搜不可用（插件不能自行联网）', explicit)
    }

    let r = null
    try {
      r = await c.requestJson({ path: PATH_HOTSEARCH, method: 'POST', credential: CREDENTIAL, form: {} })
    } catch (e) {
      return declineErr('HOTSEARCH_REQUEST_ERROR', '在线热搜查询异常：' + String((e && e.message) || e), explicit)
    }
    if (!r || !r.ok) {
      const code = r && r.error ? String(r.error.code || 'HOTSEARCH_HTTP_ERROR') : 'HOTSEARCH_HTTP_ERROR'
      const msg = r && r.error ? String(r.error.message || '') : '外部请求未返回内容'
      return declineErr(code, msg, explicit)
    }

    const env = (r.data && typeof r.data === 'object') ? r.data : {}
    if (Number(env.showapi_res_code) !== 0) {
      return declineErr('SHOWAPI_RES_CODE', 'ShowAPI 返回错误 ' + String(env.showapi_res_code) + '：' +
        String(env.showapi_res_error || '（上游未给出原因）'), explicit)
    }
    const body = (env.showapi_res_body && typeof env.showapi_res_body === 'object') ? env.showapi_res_body : {}
    if (Number(body.ret_code || '0') !== 0) {
      const m = body.msg || body.remark || '（上游未给出原因）'
      return declineErr('SHOWAPI_BUSINESS', 'ShowAPI 业务未成功：' + String(m), explicit)
    }

    try {
      return buildHotsearch(body, explicit, env)
    } catch (e) {
      return declineErr('HOTSEARCH_DATA_INVALID', '上游返回数据结构异常：' + String((e && e.message) || e), explicit)
    }
  }
}
