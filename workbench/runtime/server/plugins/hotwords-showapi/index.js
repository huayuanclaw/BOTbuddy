'use strict'
// 网络搜索热词排行插件（文件夹插件标准入口，ShowAPI 313）。
//
// 与既有 hotsearch-showapi（3628-1「全网实时热搜」，带 url/title/summary/rank 与版权声明）
// 是两套不同接口，并存而不互相替代：
//   · 3628-1 无参数、返回带原文链接的新闻热搜；claim 词是「热搜 / 热榜」；
//   · 313   两个接入点、按 tab / category / country 分类、返回热搜词 + 热度分 + 趋势；
//           claim 词只用「热词」，绝不出现「热搜 / 热榜」。
// 目录名 hotwords-showapi 按 .sort() 排在 hotsearch-showapi 之后，进一步保证
// 「热搜」仍由既有插件优先认领（verify-plugin-hotsearch-showapi E1/E3/E4 契约）。
//
// 官方 OpenAPI 3.0（https://www.showapi.com/openapi/market/313.yaml）逐字核实：
//   /313-1  post  分类查询  post.parameters: []，requestBody schema 无 properties
//                          → showapi_res_body.{ ret:[{ tab, category:string[] }], ret_code }
//                          x-read-timeout: 5 / x-connect-timeout: 5
//   /313-2  post  热词榜    requestBody(application/x-www-form-urlencoded) 三个参数：
//                          tab(必填，英文主分类字符串) / category(可选，汉字子类别) /
//                          country(可选，汉字地区)
//                          → showapi_res_body.{ list:[{ level, name, num, trend }], ret_code }
//                          x-read-timeout: 10 / x-connect-timeout: 5
//   鉴权    AppKeyAuth (in=query, name=appKey)，与全部 ShowAPI 插件共用同一 showapiAppKey。
//   产品说明「每日更新两次，提供各分类下的热门搜索词汇」= 上游语料更新频率，本地不缓存。
//
// 【参数位置】313 的 tab / category / country 在 requestBody 表单体里 → 一律走 form，
//   query 恒空（AppKey 由主程序注入 query.appKey，插件不碰）。这与 2219 生肖运势的
//   sx / needTomorrow / needMonth 全部 in:query 恰好相反，绝不能照抄。
//
// 【不臆造】官方未公布完整 tab 枚举；realtime(313-2 示例) / novel(313-1 返回示例) /
//   star(313-1 描述举例) / game(313-1 描述举例) 都只是文档示例值，不是分类清单。
//   完整 tab 只能真调 /313-1 取回。插件不内置任何热词、不推断分类、不缓存榜单。
//
// 【不歧义】category 与 country 都是自由汉字串，官方无区分标记，因此强制
//   「子类=」「地区=」显式前缀，绝不按位置猜第三个 token。tab 必填，缺省只给引导、
//   绝不默认 realtime，也不消耗 API。
//
// 【文档不一致】/313-2 描述写「可调用分类查询看分类中是否有 country 列表」，但 /313-1
//   的 OpenAPI 返回 schema 只声明 tab 与 category。插件对 country 只做 Array.isArray
//   容错逐字展示（上游真给才显示），不伪造结构、不声称官方一定有此字段。
//
// 契约：
//   run(input, ctx)  → { ok:true, data:<hotwords/v1> } 或 { ok:false, error, data:{decline} }
//   claim(input, ctx)→ boolean（QQ 入站消息认领，见 pluginRuntime.claimPlugin）
//   ctx.requestJson 由主程序按 manifest.network 注入，唯一可见的外部能力；
//   AppKey 主程序注入请求，插件永远拿不到明文。
//
// fail-closed：缺凭据 / 系统级错误 / 业务 ret_code 非 0 / ret 或 list 为空 / 网络失败 /
//   受控通道缺失 / 无 tab，全部逐字回原因，绝不用演示热词兜底。

const SCHEMA = 'hotwords/v1'
const PATH_CATEGORIES = '/313-1'
const PATH_RANKING = '/313-2'
const CREDENTIAL = 'showapiAppKey'
const MAX_LEN = 60
const REPLY_BUDGET = 1500

// 官方 description 原文：trend「up为升  down为降低   same为持平」。只是展示图例，
// 不改写上游字段本身；未识别值原样显示。
const TREND_LEGEND = 'up=升 / down=降低 / same=持平（官方口径）'
const UPDATE_NOTE = '官方产品说明：每日更新两次，提供各分类下的热门搜索词汇；本机器人不缓存、每次点击都真调。'
const DISCLAIMER = '—— 热词与热度数据来源于网络，仅供趋势参考，不代表本机器人观点'

// 分类查询显式词（精确匹配，不含「热搜 / 热榜」，不抢既有插件）。
const CATEGORY_WORDS = ['热词分类', '查热词分类', '热词类别', '分类热词', '热词目录']

// 让位词：既有在线插件 / 一级按钮 / 闲聊，一律不认领。
// 特别注意「热搜 / 热榜」必须让位给 hotsearch-showapi(3628-1) 与 news-showapi。
const STOP_RE = /(热搜|热榜|新闻|头条|热点|资讯|菜谱|食谱|做法|怎么烧|健康|养生|解梦|梦见|周公|疾病|黄历|吉日|宜忌|吉时|吉神|号码吉凶|星座|运势|配对|生肖|属相|查诗|找诗人|朝代|诗人|诗词|静夜思|藏头|藏尾|作诗|毒鸡汤|心灵砒霜|藏头诗)/

function textOf(input) {
  if (typeof input === 'string') return input
  if (!input || typeof input !== 'object') return ''
  for (const k of ['query', 'text', 'keyword', 'name', 'input', 'q']) {
    if (typeof input[k] === 'string' && input[k].trim()) return input[k]
  }
  return ''
}

/** QQ 入站认领：只认「热词」家族的显式指令，其余一律放行。 */
function claim(input) {
  const t = textOf(input).trim()
  if (!t || t.length > MAX_LEN) return false
  if (STOP_RE.test(t)) return false
  if (CATEGORY_WORDS.indexOf(t) >= 0) return true
  // 「热词榜 realtime」/「热词 novel」/「热词」；刻意要求空格或串尾，
  // 这样一级按钮名「📈 热词趋势馆」与「热词分类清单」都不会被误认领。
  return /^(热词榜|热词)(?:\s|$)/.test(t)
}

function declineErr(code, message, explicit) {
  return {
    ok: false,
    error: { code, message },
    data: { decline: !explicit, available: [] }
  }
}

/**
 * 解析指令 → 官方请求参数。零臆造：tab 只能来自用户输入（真值来自 /313-1），
 * category / country 必须显式前缀，绝不按位置猜。
 * @returns {{mode:string,path:string,form:object,tab?:string,category?:string,country?:string,error?:string,message?:string}}
 */
function parseQuery(text) {
  const t = String(text == null ? '' : text).trim().replace(/\s+/g, ' ')
  if (!t) {
    return { mode: '', path: '', form: {}, error: 'HW_INPUT_EMPTY', message: '请输入热词指令，例如「热词分类」「热词榜 realtime」' }
  }
  if (CATEGORY_WORDS.indexOf(t) >= 0) {
    return { mode: 'categories', path: PATH_CATEGORIES, form: {}, text: t }
  }
  const m = /^(热词榜|热词)(?:\s+(.*))?$/.exec(t)
  if (!m) return { mode: '', path: '', form: {}, error: 'HW_NOT_INTENT', message: '未识别的热词指令；先发「热词分类」查看可用主分类' }
  let rest = String(m[2] || '').trim()
  if (!rest) {
    return {
      mode: 'ranking', path: PATH_RANKING, form: {}, error: 'HW_NO_TAB',
      message: 'tab 是官方唯一必填参数。请先发「热词分类」取回真实主分类，再用「热词榜 <tab>」查询；机器人绝不默认猜一个 tab'
    }
  }

  let category = '', country = ''
  const cm = /(?:^|\s)子类=([^\s]+)(?=\s|$)/.exec(rest)
  if (cm) { category = cm[1]; rest = rest.replace(cm[0], ' ').trim() }
  const gm = /(?:^|\s)地区=([^\s]+)(?=\s|$)/.exec(rest)
  if (gm) { country = gm[1]; rest = rest.replace(gm[0], ' ').trim() }

  const parts = rest.split(/\s+/).filter(Boolean)
  if (parts.length !== 1) {
    return {
      mode: 'ranking', path: PATH_RANKING, form: {}, error: 'HW_BAD_TAB',
      message: '一次只能给一个英文主分类 tab；子类别与地区请用「子类=」「地区=」显式标注，机器人不按位置猜参数'
    }
  }
  const tab = parts[0]
  // 官方原话「主分类字符串（英文参数）」；只做字符形态校验，绝不白名单枚举。
  if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(tab)) {
    return {
      mode: 'ranking', path: PATH_RANKING, form: {}, error: 'HW_BAD_TAB',
      message: 'tab 必须是英文主分类字符串（如 realtime / novel），请发「热词分类」查看上游真实返回值'
    }
  }
  const form = { tab }
  if (category) form.category = category
  if (country) form.country = country
  return { mode: 'ranking', path: PATH_RANKING, form, tab, category, country, text: t }
}

// 上游热词名偶发含 HTML / markdown 敏感字符：整段净化，但不改内容语义。
function plainText(s) {
  return String(s == null ? '' : s)
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"').replace(/&#39;/gi, "'")
    .replace(/&amp;/gi, '&')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ').trim()
}
function mdSafe(s) {
  return plainText(s).replace(/[*_`\[\]()]/g, ' ').replace(/\s+/g, ' ').trim()
}

/** 按整行累加，超限停止列条目；尾部来源与更新说明一字不丢。 */
function joinReply(head, body, tailExtra) {
  const tail = [''].concat(tailExtra || []).concat([DISCLAIMER, UPDATE_NOTE])
  const lines = head.slice()
  let n = lines.join('\n').length + tail.join('\n').length + 1
  for (const line of body) {
    if (n + line.length + 1 > REPLY_BUDGET) break
    lines.push(line)
    n += line.length + 1
  }
  return lines.concat(tail).join('\n')
}

function makeSources(env, path, note) {
  return [
    {
      type: 'remote-api',
      path: 'route.showapi.com' + path,
      note: '本次真实调用：' + note + '；showapi_res_id=' + String(env && env.showapi_res_id || '（上游未提供）')
    },
    {
      type: 'remote-doc',
      path: 'www.showapi.com/openapi/market/313.yaml',
      note: '字段与参数口径来自官方 OpenAPI 3.0；每日更新两次；分类清单以 /313-1 真实返回为准'
    }
  ]
}

/** /313-1：逐字展示上游 ret[] 的 tab / category，country 只在真给时才显示。 */
function buildCategories(body, explicit, env) {
  const ret = Array.isArray(body.ret) ? body.ret : []
  if (!ret.length) return declineErr('HW_NO_CATEGORY', '上游未返回任何分类（ret 为空），请稍后重试或先查「热词榜 <tab>」', explicit)
  const items = ret.map(it => {
    const o = (it && typeof it === 'object') ? it : {}
    return {
      tab: String(o.tab || ''),
      category: Array.isArray(o.category) ? o.category.map(String).filter(Boolean) : [],
      // 官方 313-1 schema 未声明 country；只在 313-2 描述里被提及。真给才逐字展示。
      country: Array.isArray(o.country) ? o.country.map(String).filter(Boolean) : []
    }
  }).filter(x => x.tab)
  if (!items.length) return declineErr('HW_NO_CATEGORY', '上游返回的分类缺少 tab 字段，无法列出主分类', explicit)

  const result = {
    schema: SCHEMA,
    mode: 'categories',
    tab: '', category: '', country: '',
    total: items.length,
    summary: '上游共返回 ' + items.length + ' 个主分类（tab）',
    items,
    sources: makeSources(env, PATH_CATEGORIES, '/313-1 分类查询，零业务参数，返回 ' + items.length + ' 个主分类'),
    replyText: replyCategories(items)
  }
  return { ok: true, data: result }
}

function replyCategories(items) {
  const head = ['# 🔍 网络热词 · 分类清单（上游真值）', '', '共 **' + items.length + '** 个主分类，点按钮或发「热词榜 <tab>」查榜。', '']
  const body = []
  items.forEach((it, i) => {
    // 2026-11-15 展示净化：分类标识是上游真实数据，保留但不再用反引号渲染成代码块。
    body.push((i + 1) + '. ' + mdSafe(it.tab) + ' — 子类别：' + (it.category.length ? it.category.map(mdSafe).join(' / ') : '（上游未提供）'))
    if (it.country.length) body.push('   地区：' + it.country.map(mdSafe).join(' / '))
  })
  return joinReply(head, body, [
    // 2026-11-15 展示净化：不再显示接口编号 / 参数名 / 反引号代码样式。
    '> 本清单来自实时查询，不内置、不推断分类。',
    '> 「子类=」「地区=」是可选参数，地区并非所有分类都支持。'
  ])
}

/** /313-2：逐字展示 list[] 的 num / name / level / trend，缺字段不补占位数值。 */
function buildRanking(body, q, explicit, env) {
  const list = Array.isArray(body.list) ? body.list : []
  if (!list.length) return declineErr('HW_NO_RANKING', '上游未返回热词榜单（list 为空），该分类可能暂无数据，请换个 tab 或稍后重试', explicit)
  const items = list.map(it => {
    const o = (it && typeof it === 'object') ? it : {}
    return {
      num: o.num == null ? '' : String(o.num),
      name: mdSafe(o.name),
      level: o.level == null ? '' : String(o.level),
      trend: o.trend == null ? '' : String(o.trend)
    }
  }).filter(x => x.name)
  if (!items.length) return declineErr('HW_NO_RANKING', '上游返回的热词条目缺少 name 字段，无可展示内容', explicit)

  const params = Object.keys(q.form || {}).map(k => k + '=' + String(q.form[k])).join(' & ')
  const result = {
    schema: SCHEMA,
    mode: 'ranking',
    tab: String(q.tab || ''),
    category: String(q.category || ''),
    country: String(q.country || ''),
    total: items.length,
    summary: '「' + String(q.tab || '') + '」热词榜共 ' + items.length + ' 条',
    items,
    sources: makeSources(env, PATH_RANKING, '/313-2 热词榜，form { ' + params + ' }，返回 ' + items.length + ' 条'),
    replyText: replyRanking(items, q)
  }
  return { ok: true, data: result }
}

function replyRanking(items, q) {
  // 2026-11-15 展示净化：查询条件改成中文标签，不再出现 tab= 这类参数名与反引号代码样式。
  const parts = ['分类：' + String(q.tab || '')]
  if (q.category) parts.push('子类：' + String(q.category))
  if (q.country) parts.push('地区：' + String(q.country))
  const head = ['# 📈 网络热词榜 · ' + String(q.tab || ''), '', '查询条件：' + parts.join('　｜　') + '　｜　共 ' + items.length + ' 条', '']
  const body = items.map(it => {
    const rank = it.num || '（上游未提供）'
    const level = it.level ? '热度 ' + mdSafe(it.level) : '热度（上游未提供）'
    const trend = it.trend ? '趋势 ' + mdSafe(it.trend) : '趋势（上游未提供）'
    return rank + '. ' + it.name + '　· ' + level + '　· ' + trend
  })
  return joinReply(head, body, [
    '> 趋势图例：' + TREND_LEGEND + '　内容来源于网络，仅供参考。',
    '> 想查别的分类：发「热词分类」取回真实 tab，再发「热词榜 <tab>」。'
  ])
}

module.exports = {
  claim, parseQuery, plainText, mdSafe, joinReply,
  buildCategories, replyCategories, buildRanking, replyRanking, makeSources,
  SCHEMA, PATH_CATEGORIES, PATH_RANKING, CREDENTIAL, MAX_LEN, REPLY_BUDGET,
  CATEGORY_WORDS, STOP_RE, TREND_LEGEND, UPDATE_NOTE, DISCLAIMER,
  async run(input, ctx) {
    const explicit = claim(input)
    const raw = textOf(input)
    const q = parseQuery(raw)
    if (q.error) return declineErr(q.error, q.message, explicit)

    const c = ctx || {}
    if (typeof c.requestJson !== 'function') {
      return declineErr('HTTP_NOT_AVAILABLE', '主程序未提供受控 HTTP 通道，在线热词榜不可用（插件不能自行联网）', explicit)
    }

    let r = null
    try {
      // 313 的业务参数在 requestBody 表单体里 → form；query 恒空（AppKey 由主程序注入）。
      r = await c.requestJson({ path: q.path, method: 'POST', credential: CREDENTIAL, form: q.form, query: {} })
    } catch (e) {
      return declineErr('HW_REQUEST_ERROR', '在线热词查询异常：' + String((e && e.message) || e), explicit)
    }
    if (!r || !r.ok) {
      const code = r && r.error ? String(r.error.code || 'HW_HTTP_ERROR') : 'HW_HTTP_ERROR'
      const msg = r && r.error ? String(r.error.message || '') : '外部请求未返回内容'
      return declineErr(code, msg, explicit)
    }

    const env = (r.data && typeof r.data === 'object') ? r.data : {}
    if (Number(env.showapi_res_code) !== 0) {
      return declineErr('SHOWAPI_RES_CODE', 'ShowAPI 返回错误 ' + String(env.showapi_res_code) + '：' +
        String(env.showapi_res_error || '（上游未给出原因）'), explicit)
    }
    const body = (env.showapi_res_body && typeof env.showapi_res_body === 'object') ? env.showapi_res_body : {}
    if (Number(body.ret_code || 0) !== 0) {
      return declineErr('SHOWAPI_BUSINESS', 'ShowAPI 业务未成功（ret_code=' + String(body.ret_code) + '）：' +
        String(body.remark || body.msg || '（上游未给出原因）'), explicit)
    }

    try {
      return q.mode === 'categories'
        ? buildCategories(body, explicit, env)
        : buildRanking(body, q, explicit, env)
    } catch (e) {
      return declineErr('HW_DATA_INVALID', '上游返回数据结构异常：' + String((e && e.message) || e), explicit)
    }
  }
}
