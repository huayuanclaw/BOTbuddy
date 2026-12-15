'use strict'
// 在线周公解梦插件（文件夹插件标准入口，ShowAPI 周公解梦 1601）。
//
// 与 recipe-showapi / news-showapi / health-showapi 共用同一份 showapiAppKey 凭据：ShowAPI 对
// 1601 与 1164 / 109 / 90 的鉴权完全一致——都是 query 参数 appKey，无需 appSecret / 签名。因此
// 「第三方 API Keys / 在线数据源」里填一次 AppKey，菜谱、新闻、健康、解梦都能用。
//
// 接入点（OpenAPI 3.0 逐字核实，仅 1 个）：
//   /1601-2  解梦详细（keyWords 必填 / page 可选）→ showapi_res_body{
//              ret_code, contentlist:[{ name, detailList[] }],
//              maxResult, allNum, allPages, currentPage }
//
// 模式：只有 search（关键词解梦），无分类 / 详情端点。关键词为空（如只说「解梦」「周公解梦」）
//   → 如实请用户补充梦境词，绝不编造空查询。
//
// v1.1.0（一级菜单 → 二级菜单）：主菜单「🔮 周公解梦」不再直接发固定示例「梦见蛇」，
//   改为进同名二级菜单，由三个 enter:false 前缀按钮让用户补上自己的梦境内容后发送。
//   同时修好 extractKeyword 三处真实缺陷（「了」被误删 / 口语前缀混入 / 翻页后缀混入），
//   并按官方 page 参数做真分页（页码来自用户指令，总页数来自上游 allPages，绝不编造）。
//
// 契约：
//   run(input, ctx) → { ok:true, data:<dream/v1> } 或 { ok:false, error, data:{decline} }
//   claim(input, ctx) → boolean（QQ 入站消息认领，见 pluginRuntime.claimPlugin）
//   ctx.requestJson 由主程序按 manifest.network 注入，唯一可见的外部能力；
//   AppKey 主程序注入请求，插件永远拿不到明文。
//
// 不编造原则（上游字段逐字映射）：
//   · 上游字段缺失 → 逐项标「上游未提供 / 缺则空串」，不补占位值；
//   · 0 命中 / 缺凭据 / 上游错误 → 原样逐字回，不编演示解梦内容；
//   · 解梦安全：返回内容固定带 disclaimer（"内容参考《周公解梦全书》等民俗资料，仅供娱乐参考，
//     请勿迷信"），这是负责任的诚实声明，不是伪造的上游限制——上游 1601 接口未声明
//     「不得用于终端展示」。
//
// decline：解梦是显式意图（QQ 里只有 claim 认领的消息才会进 run，而 claim 只认解梦词），
//   因此失败时 decline=false，如实把原因回给用户；绝不静默放行把闲聊变成「插件查询失败」。

const SCHEMA = 'dream/v1'
const PATH = '/1601-2'
const CREDENTIAL = 'showapiAppKey'
const MAX_LEN = 40
// pluginMessage.format 会截断超过 1800 字符的回复；这里自行按上限截取并如实标注，
// 保证截取后仍带免责声明与「已截取」的诚实标注，结构化 items 始终保留完整上游内容。
const MAX_REPLY_CHARS = 1800
const DISCLAIMER = '梦境解读来源于网络公开资料（参考《周公解梦全书》等民俗文化内容），仅供娱乐与参考，请勿迷信、不作为现实决策依据。'

function textOf(input) {
  if (typeof input === 'string') return input
  if (!input || typeof input !== 'object') return ''
  for (const k of ['query', 'text', 'keyword', 'name', 'dish', 'input', 'q']) {
    if (typeof input[k] === 'string' && input[k].trim()) return input[k]
  }
  return ''
}

// 显式解梦意图：保守，绝不认领无解梦词的闲聊（如「你好」「今天天气」「红烧肉」「健康 感冒」）。
// 含「新闻 / 菜谱 / 健康」的诉求分别交给 news / recipe / health 插件。
const DREAM_WORDS = ['周公解梦', '解梦', '梦境', '做梦', '梦见', '梦到', '梦见了', '周公梦']
function isDreamIntent(input) {
  const t = textOf(input).trim()
  if (!t) return false
  // 让位给其它在线插件
  if (/(新闻|头条|热搜|热点)/.test(t)) return false
  if (/(菜谱|食谱|做法|怎么做|怎么烧|怎么炒|菜谱大全)/.test(t)) return false
  if (/(健康|养生|保健|疾病|医疗)/.test(t)) return false
  if (/^(周公解梦|解梦|梦境|做梦|梦见|梦到|梦见了|周公梦)\b/.test(t)) return true
  if (DREAM_WORDS.some(w => t.indexOf(w) >= 0)) return true
  return false
}

// 前缀清理分两层：A 是主语 / 时间 / 礼貌语（可叠加，如「我昨晚梦见蛇」），
// B 是解梦动词（只清一次，避免「梦见看牙」被二次削成「牙」）。
const LEAD_A = /^(?:请问|请|麻烦|帮我|我想知道|我想了解|我想|我要|我|昨晚|今天|昨天|夜里|刚刚|刚才)\s*/
const LEAD_B = /^(?:周公解梦|解梦|梦境|做梦|梦见了|梦见|梦到|周公梦|梦|查一下|查一查|查询|查|搜索一下|搜索|搜|了解一下|了解|关于|什么是|讲讲|说说|看一下|看)\s*/
// 只清理明确的疑问 / 语气后缀；「了」是梦境描述的自然组成（「牙掉了」），绝不删。
const TAIL_RE = /(?:这个梦|的梦|的寓意|是什么意思|代表什么|怎么解|帮我解|解读|分析|吗|呢|吧|啊|呀|哦|。|？|\?|！|!)\s*$/
const PAGE_RE = /(?:\s*第\s*\d+\s*页|\s*page\s*=\s*\d+)\s*$/i

function stripLead(t, re) {
  let prev
  do { prev = t; t = t.replace(re, '') } while (t !== prev)
  return t
}

// 去掉口语 / 时间 / 解梦词前缀、疑问后缀与翻页后缀，得到纯检索关键词。
// v1.1.0 修好三处真实缺陷：①「梦见牙掉了」不再被删成「牙掉」；②「我梦见蛇」「昨晚梦到水」
// 不再把口语前缀混进 keyWords；③「解梦 蛇 第2页」不再把「第2页」当关键词（页码由 pageOf 单独解析）。
function extractKeyword(s) {
  let t = String(s || '').trim().replace(/\s+/g, ' ').trim()
  t = t.replace(PAGE_RE, '').trim()
  t = stripLead(t, LEAD_A)
  t = t.replace(LEAD_B, '').trim()
  t = t.replace(TAIL_RE, '').trim()
  return t
}

// 页码唯一来源：用户指令里的「第N页 / page=N」或对象入参 page；未指定回 1，
// 越界（<1 / >999 / 非数字）如实回 1，绝不编造页码。
function pageOf(input, raw) {
  const t = String(raw || '')
  const m = t.match(/第\s*(\d+)\s*页/i) || t.match(/page\s*=\s*(\d+)/i)
  let n = m ? Number(m[1]) : (input && typeof input === 'object' && input.page != null ? Number(input.page) : 1)
  if (!Number.isFinite(n) || n < 1 || n > 999) n = 1
  return String(Math.floor(n))
}

// 2026-11-15 起**不再截断**：QQ 长内容统一由主程序 replyPaging 按整行分屏承载，
// 首屏只展示精简视图，点「显示全部内容」切到无省略的完整原文，逐屏看完全部条目。
// 绝不再出现「已按上限截取 / 完整内容可在插件中心查看」这类把后半段藏起来的话。
// 保留本函数与导出只为兼容既有入口与旧调用方，语义恒为「不截断」。
function clipReply(text) {
  return { text: String(text == null ? '' : text), truncated: false }
}

function declineErr(code, message, explicit) {
  return {
    ok: false,
    error: { code, message },
    data: { decline: !explicit, available: [] }
  }
}

function makeSources(path, note, env, count) {
  return [
    {
      type: 'remote-api',
      path: 'route.showapi.com' + path,
      note: '本次真实调用：' + note + '，返回 ' + count + ' 条；showapi_res_id=' + String(env && env.showapi_res_id || '（上游未提供）')
    },
    {
      type: 'remote-doc',
      path: 'www.showapi.com/apis/zhougong-dream-interpretation-1601',
      note: '接口字段口径来自官方 OpenAPI 文档；内容参考《周公解梦全书》等民俗资料，仅供娱乐参考'
    }
  ]
}

function buildSearch(body, keyword, explicit, env, page) {
  const list = Array.isArray(body.contentlist) ? body.contentlist : []
  if (!list.length) return declineErr('DREAM_NOT_FOUND', 'ShowAPI 未检索到「' + String(keyword || '') + '」相关的梦境解读（上游返回 0 条）', explicit)
  const items = list.map(it => {
    const details = Array.isArray(it.detailList) ? it.detailList.map(String) : []
    return {
      type: 'dream',
      name: String(it.name || ''),
      detailList: details,
      detail: details.join('\n')
    }
  })
  const total = Number(body.allNum) || items.length
  // 分页真值全部取自上游：currentPage / allPages / maxResult 缺失时留空并如实标注，绝不编造。
  const allPages = Number(body.allPages) || 0
  const currentPage = Number(body.currentPage) || Number(page) || 1
  const maxResult = body.maxResult == null ? '' : String(body.maxResult)
  const pagination = { page: String(page), currentPage, allPages, allNum: total, maxResult }
  const built = replySearch(items, keyword, total, pagination)
  const result = {
    schema: SCHEMA,
    mode: 'search',
    query: String(keyword || ''), keyword: String(keyword || ''),
    total,
    pagination,
    truncated: false,
    summary: '「' + String(keyword || '') + '」相关梦境解读共 ' + total + ' 条（展示前 ' + items.length + ' 条）',
    items,
    sources: makeSources(PATH, 'keyWords=' + String(keyword || '') + '&page=' + String(page), env, items.length),
    disclaimer: DISCLAIMER,
    replyText: built.text,
    // 无省略的完整原文：桥接层「显示全部内容」按钮用它，不再只列前 8 条 × 前 12 行。
    fullText: built.fullText
  }
  return { ok: true, data: result }
}

// 两种视图共用同一份上游原文，差别只在「精简视图」限量、「完整视图」不限量。
// 两者都不截断；分屏由主程序统一处理，所有长内容功能的按钮与样式因此完全一致。
function replySearch(items, keyword, total, pagination) {
  const head = ['**「' + String(keyword || '') + '」的梦境解读（共 ' + total + ' 条）**', '']
  const p = pagination || {}
  // 总页数来自上游 allPages；上游没给就如实说「未提供」，不猜、不补 1。
  // 这里只说明本次数据页码，不再写「发…第N页」文本翻页提示：
  // 内容翻页统一交给「上一页 / 下一页」按钮，避免两套翻页口径打架。
  const pageLine = p.allPages > 0
    ? '（第 ' + p.currentPage + ' / ' + p.allPages + ' 页，共 ' + total + ' 条）'
    : '（上游未提供总页数，本次为第 ' + p.page + ' 页；共 ' + total + ' 条）'
  const tail = [
    pageLine,
    '—— 内容来源于网络，内容参考《周公解梦全书》等民俗资料，仅供娱乐参考',
    DISCLAIMER
  ]
  const build = limitItems => {
    const lines = head.slice()
    const list = limitItems ? items.slice(0, 8) : items
    list.forEach((it, i) => {
      lines.push((i + 1) + '. **' + (it.name || '（上游未提供标题）') + '**')
      const details = it.detailList || []
      ;(limitItems ? details.slice(0, 12) : details).forEach(d => lines.push('   ' + d))
      lines.push('')
    })
    lines.push.apply(lines, tail)
    return lines.join('\n')
  }
  return { text: build(true), fullText: build(false), truncated: false }
}

module.exports = {
  claim: isDreamIntent,
  isDreamIntent, extractKeyword, pageOf, clipReply,
  SCHEMA, PATH, CREDENTIAL, MAX_LEN, MAX_REPLY_CHARS, DISCLAIMER,
  async run(input, ctx) {
    const explicit = isDreamIntent(input)
    const raw = textOf(input)
    if (!raw) return declineErr('DREAM_INPUT_EMPTY', '请输入梦境关键词，例如「梦见蛇」「解梦 牙掉了」', explicit)
    if (raw.length > MAX_LEN) {
      return declineErr('DREAM_INPUT_TOO_LONG', '梦境关键词不能超过 ' + MAX_LEN + ' 个字符', explicit)
    }
    const c = ctx || {}
    if (typeof c.requestJson !== 'function') {
      return declineErr('HTTP_NOT_AVAILABLE', '主程序未提供受控 HTTP 通道，在线解梦不可用（插件不能自行联网）', explicit)
    }

    const keyword = extractKeyword(raw)
    if (!keyword) {
      return declineErr('DREAM_KEYWORD_EMPTY', '没听懂你想解哪个梦，请补充梦境关键词，例如「梦见蛇」「梦见飞翔」', explicit)
    }
    const page = pageOf(input, raw)

    let r = null
    try {
      r = await c.requestJson({ path: PATH, method: 'POST', credential: CREDENTIAL, form: { keyWords: keyword, page } })
    } catch (e) {
      return declineErr('DREAM_REQUEST_ERROR', '在线解梦查询异常：' + String((e && e.message) || e), explicit)
    }
    if (!r || !r.ok) {
      const code = r && r.error ? String(r.error.code || 'DREAM_HTTP_ERROR') : 'DREAM_HTTP_ERROR'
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
      const m = body.remark || body.msg || '（上游未给出原因）'
      return declineErr('SHOWAPI_BUSINESS', 'ShowAPI 业务未成功：' + String(m), explicit)
    }

    try {
      return buildSearch(body, keyword, explicit, env, page)
    } catch (e) {
      return declineErr('DREAM_DATA_INVALID', '上游返回数据结构异常：' + String((e && e.message) || e), explicit)
    }
  }
}
