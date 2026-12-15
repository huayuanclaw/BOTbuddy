'use strict'
// 在线号码吉凶插件（文件夹插件标准入口，ShowAPI 号码吉凶 1617）。
//
// 与 recipe-showapi / news-showapi / health-showapi / dream-showapi / disease-showapi /
// hotsearch-showapi / poetry-showapi / lunar-showapi / horoscope-showapi /
// horoscope-pairing-showapi 共用同一份 showapiAppKey 凭据：
// ShowAPI 对 1617 与 1164 / 109 / 90 / 1601 / 546 / 3628 / 1620 / 856 / 872 的鉴权完全一致——
// 都是 query 参数 appKey，无需 appSecret / 签名。因此「第三方 API Keys / 在线数据源」
// 里填一次 AppKey，菜谱、新闻、健康、解梦、疾病、热搜、诗词、黄历、号码吉凶、
// 星座运势、星座配对十五者都能用。
//
// 接入点（OpenAPI 3.0 逐字核实，共 5 个，均 POST + form）：
//   /1617-1 手机号测吉凶   → 参数 mobile
//   /1617-2 车牌号测吉凶   → 参数 carNo
//   /1617-3 QQ号测吉凶     → 参数 qq
//   /1617-4 公司名测吉凶   → 参数 companyName
//   /1617-5 姓名打分       → 参数 surname + name
//   1617-1~4 返回 showapi_res_body{ ret_code, remark, title, expList:String[] }
//   1617-5   返回 showapi_res_body{ ret_code, remark, contentList:Object[] }，
//            每项形如 { title:String, expList:String[] }（官方返回示例共 8 组，含五格 / 三才 / 总论等）
//   expList 内每行形如「号码：xxx / 数理：第N数 / 签语：xxx / 吉凶：吉 / 详解：xxx」；
//   但车牌号 / 公司名的 key 完全不同（「您测试的车牌号 / 命理 / 可能给车主带来的性格暗示及运势诱导」、
//   「易理 / 『数理』」），未识别的行必须原样保留，绝不丢弃上游真实内容。
//
// 模式：单接入点群。QQ 里说出「测吉凶 137... / 车牌号 沪A·12345 吉凶 / QQ号 123 吉凶 /
//   公司名 腾讯科技 吉凶 / 姓名 张三 打分」即触发；按识别出的类型选对应 1617 接入点。
//
// 契约：
//   run(input, ctx) → { ok:true, data:<number-fortune/v1> } 或 { ok:false, error, data:{decline} }
//   claim(input, ctx) → boolean（QQ 入站消息认领，见 pluginRuntime.claimPlugin）
//   ctx.requestJson 由主程序按 manifest.network 注入，唯一可见的外部能力；
//   AppKey 主程序注入请求，插件永远拿不到明文。
//
// 不编造原则：
//   · 上游字段缺失 → 逐项标「（上游未提供）」/「-」，不补占位值；
//   · 0 命中 / 缺凭据 / 上游错误 / 未识别对象 → 原样逐字回，不编演示结果；
//   · 娱乐声明：返回内容固定带 disclaimer（基于周易数理的数字测算属民俗娱乐说法，仅供参考），
//     这是负责任的诚实声明，不是伪造的上游限制。

const SCHEMA = 'number-fortune/v1'
const CREDENTIAL = 'showapiAppKey'
const MAX_LEN = 60
// pluginMessage.format 会截断超过 1800 字符的回复；1617-5 姓名打分官方返回 8 组长文，
// 这里自行按上限截取并如实标注「已截取 / 完整内容在插件中心试运行查看」，绝不编造或删改上游原文。
const MAX_REPLY_CHARS = 1800
const MAX_SECTION_GROUPS = 6
const SECTION_GROUP_LABEL = '上游共'

// 各类型对应的 1617 接入点与参数构造
const PATHS = { mobile: '/1617-1', carNo: '/1617-2', qq: '/1617-3', company: '/1617-4', name: '/1617-5' }
const TYPE_LABEL = { mobile: '手机号', carNo: '车牌号', qq: 'QQ号', company: '公司名', name: '姓名' }
function formFor(type, val) {
  switch (type) {
    case 'mobile': return { mobile: val.value }
    case 'carNo': return { carNo: val.value }
    case 'qq': return { qq: val.value }
    case 'company': return { companyName: val.value }
    case 'name': return { surname: val.surname || '', name: val.name || '' }
    default: return {}
  }
}

// 娱乐诚实声明：号码吉凶属民俗娱乐说法，仅供参考，不构成任何决策建议。
const DISCLAIMER = '号码吉凶内容来源于网络公开数据，基于周易数理的数字测算属民俗娱乐说法，仅供娱乐参考，请理性看待，不构成任何决策、婚恋、投资或商业建议。'

function textOf(input) {
  if (typeof input === 'string') return input
  if (!input || typeof input !== 'object') return ''
  for (const k of ['query', 'text', 'keyword', 'name', 'input', 'q', 'content']) {
    if (typeof input[k] === 'string' && input[k].trim()) return input[k]
  }
  return ''
}

// 显式号码吉凶意图：保守，绝不认领无吉凶意图的闲聊（如「你好」「今天天气」「红烧肉」）。
// 命中下列显式意图即认领；与新闻 / 菜谱 / 健康 / 解梦 / 疾病 / 诗词 / 黄历等其它在线插件用词不重叠。
// 去空格后再匹配，兼容「姓名 张三 打分」式带空格写法。
function isNumberFortuneIntent(input) {
  const t = textOf(input).trim()
  if (!t) return false
  // 让位给其它在线插件：含这些显式词的交给对应插件，避免抢认领。
  if (/(新闻|头条|热搜|菜谱|食谱|做法|怎么烧|怎么炒|健康|养生|保健|解梦|梦见|周公|疾病|诗词|唐诗|宋词|元曲|黄历|老黄历|万年历|黄道吉日|宜忌|择日|吉日|冲煞)/.test(t)) return false
  const tn = t.replace(/\s/g, '')
  // ① 显式吉凶 / 打分意图词（去空格后匹配）
  if (/(吉凶|号码吉凶|数字吉凶|手机吉凶|车牌吉凶|QQ吉凶|公司吉凶|姓名打分|号码打分|周易数理|趋吉避凶|测吉凶|看吉凶|算吉凶|查吉凶|测号码|算号码)/.test(tn)) return true
  // ②「姓名 / 名字」+「打分」组合（允许中间夹字）
  if (/(姓名|名字)/.test(tn) && /打分/.test(tn)) return true
  // ③「测 / 算 / 查 / 看」+ 类型词 + 吉凶/打分 组合（避免「查一下公司」等无吉凶意图误触发）
  if (/(测|算|查|看)(?:一下|一测)?/.test(tn) && /(手机|车牌|车号|QQ|qq|公司|企业|姓名|名字|号码|数字|周易|数理)/.test(tn) && /(吉凶|打分)/.test(tn)) return true
  return false
}

// ── 类型识别：返回 mobile / carNo / qq / company / name / null ──
function detectType(t) {
  const tl = t.toLowerCase()
  if (/(公司|企业|集团|有限|厂|工作室|科技|网络|商贸|实业)/.test(t)) return 'company'
  if (/(手机|mobile)/.test(tl)) return 'mobile'
  if (/(车牌|牌照|车号|行驶证)/.test(t)) return 'carNo'
  if (/qq/.test(tl)) return 'qq'
  if (/(姓名|名字|取名)/.test(t)) return 'name'
  // 模式兜底
  if (/1[3-9]\d{9}/.test(t)) return 'mobile'
  const norm = t.replace(/[\s·\-]/g, '')
  if (/[京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼使领][A-Za-z][A-Za-z0-9]{4,6}/.test(norm)) return 'carNo'
  const digits = t.replace(/\D/g, '')
  if (digits.length >= 5 && digits.length <= 11 && !/^1[3-9]\d{9}$/.test(digits)) return 'qq'
  // 兜底：去掉意图/类型词后仍有中文，当作公司名 / 姓名；纯意图词（如「测吉凶」）不兜底
  const stripped = t.replace(STRIP_RE, '').replace(/\s/g, '').trim()
  if (/[一-龥]/.test(stripped)) return 'company'
  return null
}

// ── 按类型从文本里提取目标值 ──
const STRIP_RE = /(吉凶|测|算|查|看|一下|一测|帮(?:我)?|这个|那个|的|手机号?|车牌(?:号)?|牌照|QQ(?:号)?|qq(?:号)?|公司(?:名)?|企业|姓名|名字|打分|周易数理|趋吉避凶|数字|查询|帮我)/g
function extractValue(t, type) {
  if (type === 'mobile') {
    const m = t.match(/1[3-9]\d{9}/)
    return { value: m ? m[0] : '' }
  }
  if (type === 'carNo') {
    const norm = t.replace(/[\s·\-]/g, '')
    const m = norm.match(/[京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼使领][A-Za-z][A-Za-z0-9]{4,6}/)
    return { value: m ? m[0] : '' }
  }
  if (type === 'qq') {
    let v = ''
    const m1 = t.match(/qq\D*?(\d{5,11})/i)
    if (m1) v = m1[1]
    else {
      const m2 = t.match(/(\d{5,11})/)
      if (m2) v = m2[1]
    }
    if (!v) v = t.replace(/\D/g, '')
    return { value: (v && v.length >= 5 && v.length <= 11) ? v : '' }
  }
  if (type === 'company') {
    let v = ''
    const m1 = t.match(/公司名?\s*[是为:：]?\s*([^\s,，。.；;]+)/)
    if (m1) v = m1[1]
    else {
      const m2 = t.match(/(?:公司|企业|集团|厂|工作室|科技|网络|商贸|实业)\s*([^\s,，。.；;]+)/)
      if (m2) v = m2[1]
      else v = t.replace(STRIP_RE, '').trim()
    }
    return { value: v }
  }
  if (type === 'name') {
    // 先去除意图/类型词与空格，剩余中文首字为姓、余为名的兜底解析；
    // 同时剔除「打分 / 吉凶」等动作词，避免误并入姓名。
    const stripped = t.replace(STRIP_RE, '').replace(/\s/g, '').trim()
    const cjk = stripped.replace(/[^一-龥]/g, '')
    const surname = cjk.length >= 2 ? cjk[0] : ''
    const name = cjk.length >= 2 ? cjk.slice(1) : ''
    return { surname, name, value: surname + name }
  }
  return { value: '' }
}

function declineErr(code, message, explicit) {
  return { ok: false, error: { code, message }, data: { decline: !explicit, available: [] } }
}

function makeSources(path, val, env) {
  return [
    {
      type: 'remote-api',
      path: 'route.showapi.com' + path,
      note: '本次真实调用：' + (val && val.value ? val.value : (val && (val.surname + val.name) ? (val.surname + val.name) : '')) + '，showapi_res_id=' + String(env && env.showapi_res_id || '（上游未提供）')
    },
    {
      type: 'remote-doc',
      path: 'www.showapi.com/apis/number-fortune-1617',
      note: '接口字段口径来自官方 OpenAPI 文档；内容来源于网络，基于周易数理的数字测算属民俗娱乐说法，仅供娱乐参考'
    }
  ]
}

function pick(v, empty) {
  const s = String(v == null ? '' : v).trim()
  return s || (empty === undefined ? '（上游未提供）' : empty)
}

// 解析 expList（1617-1~4）：数组内每行形如「字段：值」。
// 官方 5 个接入点的 key 并不统一：手机号 / QQ号用「号码 / 数理 / 签语 / 吉凶 / 详解」，
// 车牌号用「您测试的车牌号 / 命理 / 数理 / 可能给车主带来的性格暗示及运势诱导」，
// 公司名用「易理 / 『数理』」。未识别的行一律原样保留进 extraLines，
// 绝不丢弃上游真实返回（v1.0.0 曾导致车牌 / 公司名回复几乎空白）。
function parseExpList(expList) {
  const out = { number: '', shuli: '', qianyu: '', jixiong: '', xiangjie: '', extraLines: [] }
  for (const line of (expList || [])) {
    if (typeof line !== 'string') continue
    const idx = line.indexOf('：')
    const idx2 = line.indexOf(':')
    const sep = idx >= 0 ? idx : (idx2 >= 0 ? idx2 : -1)
    if (sep < 0) { if (line.trim()) out.extraLines.push(line.trim()); continue }
    const key = line.slice(0, sep).trim()
    const val = line.slice(sep + 1).trim()
    if (key === '号码') out.number = val
    else if (key === '数理' || key === '『数理』') out.shuli = val
    else if (key === '签语' || key === '『签语』') out.qianyu = val
    else if (key === '吉凶') out.jixiong = val
    else if (key === '详解') out.xiangjie = val
    else out.extraLines.push(line.trim())
  }
  return out
}

// 解析 1617-5 contentList：官方真实结构是对象数组 [{ title:String, expList:String[] }, ...]。
// 同时兼容旧版字符串 / 字符串数组兜底（上游若改结构也不崩），但绝不编造分组标题。
function parseContentList(contentList) {
  if (typeof contentList === 'string') return { sections: [], text: contentList, groupCount: 0 }
  if (!Array.isArray(contentList)) {
    return { sections: [], text: contentList == null ? '' : String(contentList), groupCount: 0 }
  }
  const sections = []
  for (const item of contentList) {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const lines = (Array.isArray(item.expList) ? item.expList : [])
        .filter(x => typeof x === 'string' && x.trim())
        .map(x => x.trim())
      sections.push({ title: String(item.title || '').trim(), lines })
    } else if (typeof item === 'string' && item.trim()) {
      sections.push({ title: '', lines: [item.trim()] })
    }
  }
  return { sections, text: '', groupCount: sections.length }
}

// 按 QQ 单条消息上限截取回复文本，并如实标注（结构化 data 始终保留完整上游内容）。
function clipReply(text) {
  if (text.length <= MAX_REPLY_CHARS) return { text, truncated: false }
  const note = '\n\n…（上游返回内容较长，已按 QQ 单条消息上限截取；完整内容可在插件中心「试运行」查看，本软件不删改上游原文）'
  return { text: text.slice(0, Math.max(0, MAX_REPLY_CHARS - note.length)) + note, truncated: true }
}

function buildResult(body, type, raw, val, env) {
  const remark = pick(body.remark, '')
  const title = pick(body.title, '')
  let number = '', shuli = '', qianyu = '', jixiong = '', xiangjie = '', content = ''
  let extraLines = [], sections = [], groupCount = 0
  if (Array.isArray(body.expList)) {
    const p = parseExpList(body.expList)
    number = p.number; shuli = p.shuli; qianyu = p.qianyu; jixiong = p.jixiong; xiangjie = p.xiangjie
    extraLines = p.extraLines
  } else if (body.contentList != null) {
    // 1617-5 姓名打分：官方真实返回 contentList 是对象数组 [{title, expList[]}]；
    // 字符串 / 字符串数组是旧版兜底，仍按原样保留进 content，绝不编造分组。
    const p = parseContentList(body.contentList)
    sections = p.sections
    groupCount = p.groupCount
    content = p.text
    if (!content && sections.length) {
      content = sections.map(s => (s.title ? s.title + '\n' : '') + s.lines.join('\n')).join('\n\n')
    }
  }

  const built = replyText({
    type, label: TYPE_LABEL[type] || type, val, query: raw,
    number, shuli, qianyu, jixiong, xiangjie, content,
    title, remark, extraLines, sections, groupCount
  })
  const result = {
    schema: SCHEMA,
    type, query: raw,
    targetType: TYPE_LABEL[type] || type,
    apiPath: PATHS[type],
    number, shuli, qianyu, jixiong, xiangjie, content,
    title, remark, extraLines, sections, groupCount,
    omittedGroups: built.omittedGroups,
    truncated: built.truncated,
    sources: makeSources(PATHS[type], val, env),
    disclaimer: DISCLAIMER,
    replyText: built.text,
    // 2026-11-15：displayText = 未截断的默认正文（QQ 首次展示用）；
    // fullText = 无省略的完整分组（「显示全部内容」按钮用）。
    displayText: built.display,
    fullText: built.full
  }
  return { ok: true, data: result }
}

function replyText(f) {
  const shown = (f.val && f.val.value) ? f.val.value
    : (f.val && (f.val.surname + f.val.name) ? (f.val.surname + f.val.name) : f.query)
  // 两种视图共用同一份上游原文：默认限量分组，完整视图不省略任何分组。
  // 2026-11-15：正文不再出现「插件中心试运行」这类把内容藏起来的话，
  // 长内容统一由主程序分屏 + 「显示全部内容」按钮承载。
  const build = limitGroups => {
    const lines = []
    lines.push('🔢 **' + f.label + '吉凶测算**')
    lines.push('')
    lines.push('测算对象：' + shown)
    if (f.title && f.title !== '-' && f.title !== '（上游未提供）') lines.push('📌 ' + f.title)
    lines.push('')
    if (f.number) lines.push('📞 号码：' + f.number)
    if (f.shuli) lines.push('🔢 数理：' + f.shuli)
    if (f.qianyu) lines.push('📜 签语：' + f.qianyu)
    if (f.jixiong) lines.push('🀄 吉凶：' + f.jixiong)
    if (f.xiangjie) lines.push('💡 详解：' + f.xiangjie)
    // 车牌号的「命理 / 您测试的车牌号 / 可能给车主带来的性格暗示及运势诱导」、
    // 公司名的「易理 / 『数理』」等上游真实行，一律原样展示，绝不丢弃。
    for (const line of (f.extraLines || [])) lines.push('· ' + line)
    let omittedGroups = 0
    if (f.sections && f.sections.length) {
      const kept = limitGroups ? f.sections.slice(0, MAX_SECTION_GROUPS) : f.sections
      omittedGroups = f.sections.length - kept.length
      for (const s of kept) {
        lines.push('')
        if (s.title) lines.push('**' + s.title + '**')
        for (const line of s.lines) lines.push('· ' + line)
      }
      if (omittedGroups > 0) {
        lines.push('', '（' + SECTION_GROUP_LABEL + ' ' + f.sections.length + ' 组结果，此处展示前 ' + kept.length + ' 组；点「显示全部内容」查看全部）')
      }
    } else if (f.content) {
      lines.push('')
      lines.push(f.content)
    }
    if (f.remark && f.remark !== '-' && f.remark !== '（上游未提供）') {
      lines.push('')
      lines.push('（' + f.remark + '）')
    }
    lines.push('')
    lines.push('—— 内容来源于网络，基于周易数理的数字测算属民俗娱乐说法，仅供娱乐参考')
    lines.push(DISCLAIMER)
    return { text: lines.join('\n'), omittedGroups }
  }
  const brief = build(true)
  const full = build(false)
  const clipped = clipReply(brief.text)
  return {
    text: clipped.text, truncated: clipped.truncated,
    omittedGroups: brief.omittedGroups,
    display: brief.text,   // 未截断的默认正文
    full: full.text        // 无省略的完整分组
  }
}

module.exports = {
  claim: isNumberFortuneIntent,
  isNumberFortuneIntent, detectType, extractValue, parseExpList, formFor,
  parseContentList, clipReply, replyText, buildResult, makeSources,
  SCHEMA, PATHS, TYPE_LABEL, CREDENTIAL, MAX_LEN, DISCLAIMER,
  MAX_REPLY_CHARS, MAX_SECTION_GROUPS,
  async run(input, ctx) {
    const explicit = isNumberFortuneIntent(input)
    const raw = textOf(input)
    if (!raw) return declineErr('NF_INPUT_EMPTY', '请输入要测算的内容，例如「测吉凶 13778888777」「车牌号 沪A12345 吉凶」「QQ号 123456 吉凶」「公司名 腾讯科技 吉凶」「姓名 张三 打分」', explicit)
    if (raw.length > MAX_LEN) {
      return declineErr('NF_INPUT_TOO_LONG', '号码吉凶指令不能超过 ' + MAX_LEN + ' 个字符', explicit)
    }
    const c = ctx || {}
    if (typeof c.requestJson !== 'function') {
      return declineErr('HTTP_NOT_AVAILABLE', '主程序未提供受控 HTTP 通道，在线测算不可用（插件不能自行联网）', explicit)
    }
    const type = detectType(raw)
    if (!type) {
      return declineErr('NF_NO_TARGET', '没认出要测算的对象，请明确说出手机号 / 车牌号 / QQ号 / 公司名 或 姓名，例如「测吉凶 13778888777」', explicit)
    }
    const val = extractValue(raw, type)
    if (type === 'mobile' && !val.value) return declineErr('NF_BAD_MOBILE', '没提取到合法手机号（应为 11 位、1 开头），例如「测吉凶 13778888777」', explicit)
    if (type === 'carNo' && !val.value) return declineErr('NF_BAD_CARNO', '没提取到合法车牌号，例如「车牌号 沪A12345 吉凶」', explicit)
    if (type === 'qq' && !val.value) return declineErr('NF_BAD_QQ', '没提取到合法 QQ号（5-11 位纯数字），例如「QQ号 123456 吉凶」', explicit)
    if (type === 'company' && !val.value) return declineErr('NF_BAD_COMPANY', '没提取到公司名称，例如「公司名 腾讯科技 吉凶」', explicit)
    if (type === 'name' && !val.value) return declineErr('NF_BAD_NAME', '没提取到姓名，例如「姓名 张三 打分」', explicit)

    const path = PATHS[type]
    const form = formFor(type, val)
    let r = null
    try {
      r = await c.requestJson({ path, method: 'POST', credential: CREDENTIAL, form })
    } catch (e) {
      return declineErr('NF_REQUEST_ERROR', '号码吉凶查询异常：' + String((e && e.message) || e), explicit)
    }
    if (!r || !r.ok) {
      const code = r && r.error ? String(r.error.code || 'NF_HTTP_ERROR') : 'NF_HTTP_ERROR'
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
      return declineErr('NF_FAIL', '测算失败：' + String(m), explicit)
    }
    try {
      return buildResult(body, type, raw, val, env)
    } catch (e) {
      return declineErr('NF_DATA_INVALID', '上游返回数据结构异常：' + String((e && e.message) || e), explicit)
    }
  }
}
