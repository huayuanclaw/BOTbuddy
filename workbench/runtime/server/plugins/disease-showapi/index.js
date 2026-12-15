'use strict'
// 在线疾病查询插件（文件夹插件标准入口，ShowAPI 疾病 546）。
//
// 2026-11-10 升级（二级菜单 + 任意病名 + 三接入点联动 + 官方 page 真分页）：
//   · 一级菜单「🏥 疾病查询」不再直接发固定示例「高血压的症状」，改进同名二级菜单；
//     三个 enter:false 前缀让用户输入任意病名 / 科目 id / 疾病 id。
//   · 修好四处真实缺陷：① `查疾病 感冒` 旧 extractKeyword 把「查」削掉留下「疾病 感冒」
//     污染官方 key；② `疾病科室 <id>` 旧版被「科室」误判成 /546-1 科目列表，官方
//     typeId / subTypeId 从未进表单，三接入点没有真正串通；③ /546-2 的 page 写死 '1'，
//     且 allPages/currentPage/allNum/maxResult 四字段全丢；④ 长明细超 QQ 单条 1800
//     上限时从尾部截断会切掉医疗免责声明。
//   · 指令前缀刻意不用「疾病查询 」：replyCatalog._categoryCmd() 会退化首词，
//     带参文本只会再次打开二级菜单（与解梦 1601 / 诗词 1620 同一处理）。
//
// 与 recipe-showapi / news-showapi / health-showapi / dream-showapi 共用同一份
// showapiAppKey 凭据：ShowAPI 对 546 与 1164 / 109 / 90 / 1601 的鉴权完全一致——
// 都是 query 参数 appKey，无需 appSecret / 签名。因此「第三方 API Keys / 在线数据源」
// 里填一次 AppKey，菜谱、新闻、健康、解梦、疾病都能用。
//
// 接入点（OpenAPI 3.0 逐字核实 https://www.showapi.com/openapi/market/546.yaml）：
//   /546-1  查询疾病科目（无参数）          → showapi_res_body{ ret_code, list:[{typeName, typeId, subList:[{subName, subId}]}] }
//   /546-2  关键字查询疾病（key / typeId / subTypeId / page「第几页，每页最多20条」）
//             → showapi_res_body{ ret_code, pagebean{ allPages, currentPage, allNum, maxResult,
//               contentlist:[{id, summary, typeName, typeId, subTypeName, subTypeId, name}] } }
//   /546-3  取得疾病明细（id 必填）         → showapi_res_body{ ret_code,
//             item:{ id, summary, typeName, typeId, subTypeName, subTypeId, name, alias, tagList:[{name, content}] } }
//   官方产品说明：「疾病信息查询工具，覆盖多种常见疾病，方便医生和患者查询症状、诊断、治疗及预防信息。」
//
// 路由：scanPlugins 按目录名 .sort() 升序遍历，disease-showapi（d 开头）排在
//   health-showapi（h）之前，因此「说出疾病名称」必然先被本插件认领，不会被健康知识插件抢走。
//
// 模式分派（claim 只认显式疾病意图，绝不认领闲聊 / 菜谱 / 新闻 / 解梦 / 纯养生）：
//   categories  疾病科目 / 疾病分类 / 科室列表 / 疾病总览 → /546-1
//   department  疾病科室 <typeId> [subTypeId]            → /546-2（真传 typeId / subTypeId）
//   detail      疾病详情 <24 位 hex id>                  → /546-3（id 必填）
//   search      查疾病 <任意病名> / 自然语言疾病名       → /546-2（key=关键词），并自动取首项调 /546-3 补全明细
//   page        「第N页」/「page=N」/ 对象 page           → 真传官方 page，四分页字段逐字回显
//   关键词为空（如只说「疾病」「查病」）      → 如实请补充疾病名称，绝不编造空查询
//
// 契约：
//   run(input, ctx) → { ok:true, data:<disease/v1> } 或 { ok:false, error, data:{decline} }
//   claim(input, ctx) → boolean（QQ 入站消息认领，见 pluginRuntime.claimPlugin）
//   ctx.requestJson 由主程序按 manifest.network 注入，唯一可见的外部能力；
//   AppKey 主程序注入请求，插件永远拿不到明文。
//
// 不编造原则（上游字段逐字映射）：
//   · 上游字段缺失 → 逐项标「上游未提供 / 缺则空串」，不补占位值；
//   · 0 命中 / 缺凭据 / 上游错误 → 原样逐字回，不编演示疾病；
//   · 医疗安全：返回内容固定带 disclaimer（"仅供参考，不能替代专业医师诊断与治疗"），
//     这是负责任的诚实声明，不是伪造的上游限制——上游 546 接口未声明「不得用于终端展示」。
//
// decline：疾病是显式意图（QQ 里只有 claim 认领的消息才会进 run，而 claim 只认疾病词），
//   因此失败时 decline=false，如实把原因回给用户；绝不静默放行把闲聊变成「插件查询失败」。

const SCHEMA = 'disease/v1'
const PATH_CATEGORIES = '/546-1'
const PATH_SEARCH = '/546-2'
const PATH_DETAIL = '/546-3'
const CREDENTIAL = 'showapiAppKey'
const MAX_LEN = 40
// pluginMessage.format() 会在 replyText 后再拼一行 label 并二次截断；这里预留 64 字符，
// 保证超长回复经过 QQ 桥接层后末尾的医疗免责声明仍然完整，不会被主程序切掉。
const MAX_REPLY_CHARS = 1800
const FORMAT_LABEL_RESERVE = 64
const DISCLAIMER = '疾病信息来源于网络公开数据，仅供参考与学习，不能替代专业医师的诊断、治疗与用药建议；如有身体不适请及时就医。'

// 长前缀必须排在短前缀之前，否则「疾病总览」会被「疾病查询」等截坏。
const CMD_CATEGORIES = ['疾病总览', '疾病科目', '疾病分类', '科室列表']
const CMD_DEPARTMENT = ['疾病科室']
const CMD_DETAIL = ['疾病详情']
const CMD_SEARCH = ['查疾病', '疾病查询']

function textOf(input) {
  if (typeof input === 'string') return input
  if (!input || typeof input !== 'object') return ''
  for (const k of ['query', 'text', 'keyword', 'name', 'dish', 'input', 'q']) {
    if (typeof input[k] === 'string' && input[k].trim()) return input[k]
  }
  return ''
}

// 官方 page 真分页：文本「第N页」/「page=N」优先，其次对象 input.page；越界 / 非数字如实回 1。
function pageOf(input, raw) {
  const t = String(raw || '')
  const m = t.match(/第\s*(\d+)\s*页/i) || t.match(/page\s*=\s*(\d+)/i)
  let n = m ? Number(m[1]) : (input && typeof input === 'object' && input.page != null ? Number(input.page) : 1)
  if (!Number.isFinite(n) || n < 1 || n > 999) n = 1
  return String(Math.floor(n))
}

// 显式前缀后的原始参数：只清翻页后缀与口语疑问尾词，不删病名里的实词（尤其不删「了」）。
function cleanKeyword(s) {
  let t = String(s || '').trim().replace(/\s+/g, ' ')
  t = t.replace(/第\s*\d+\s*页/gi, ' ').replace(/page\s*=\s*\d+/gi, ' ')
  t = t.replace(/^(请(问)?|我想(知道|了解)?|帮我|查(一下|一查)?|一下|关于|什么是)\s*/, '')
  t = t.replace(/(的症状|什么原因|怎么治|怎么治疗|如何治|注意什么|严重吗|能治好吗|传染吗|吃什么药|怎么预防|是什么|吗|呢|吧|啊|呀|哦|。|？|\?|！|!)\s*$/, '')
  return t.trim().replace(/\s+/g, ' ').trim()
}

// 唯一显式分派入口：用户输入任意病名 / typeId / diseaseId，不受内置词表限制。
function parseExplicit(input, raw) {
  const s = String(raw == null ? (typeof input === 'string' ? input : textOf(input)) : raw)
    .trim().replace(/\s+/g, ' ')
  if (!s) return null
  const m = s.match(/^(疾病总览|疾病科目|疾病分类|科室列表|疾病科室|疾病详情|查疾病|疾病查询)\s*(.*)$/)
  if (!m) return null
  const lead = m[1]
  const page = pageOf(input, s)
  if (CMD_CATEGORIES.indexOf(lead) >= 0) {
    return { mode: 'categories', keyword: '', diseaseId: '', typeId: '', subTypeId: '', page, lead }
  }
  const rest = cleanKeyword(m[2])
  if (CMD_DETAIL.indexOf(lead) >= 0) {
    const id = (rest.match(/[0-9a-f]{20,}/i) || [])[0] || ''
    return { mode: 'detail', keyword: '', diseaseId: id, typeId: '', subTypeId: '', page, lead }
  }
  if (CMD_DEPARTMENT.indexOf(lead) >= 0) {
    const ids = rest.split(/\s+/).filter(Boolean)
    return { mode: 'department', keyword: '', diseaseId: '', typeId: ids[0] || '', subTypeId: ids[1] || '', page, lead }
  }
  if (!rest) return { mode: 'empty', keyword: '', diseaseId: '', typeId: '', subTypeId: '', page, lead }
  return { mode: 'search', keyword: rest, diseaseId: '', typeId: '', subTypeId: '', page, lead }
}

function paginationOf(pb, requestedPage) {
  const b = (pb && typeof pb === 'object') ? pb : {}
  const pick = k => (b[k] === undefined || b[k] === null || b[k] === '') ? '上游未提供' : String(b[k])
  return {
    requestedPage: String(requestedPage || '1'),
    currentPage: pick('currentPage'),
    allPages: pick('allPages'),
    allNum: pick('allNum'),
    maxResult: pick('maxResult')
  }
}

function paginationLine(pg) {
  return '分页：请求第 ' + pg.requestedPage + ' 页 · 上游当前页 ' + pg.currentPage +
    ' / 总页数 ' + pg.allPages + ' · 总数 ' + pg.allNum + ' · 每页上限 ' + pg.maxResult
}

// 只截中间正文，末尾三行（分页 / 空行 / 来源 + 医疗免责声明）原样保留。
function clipReply(text) {
  if (text.length <= MAX_REPLY_CHARS - FORMAT_LABEL_RESERVE) return { text, truncated: false }
  const note = '\n\n…（上游返回内容较长，已按 QQ 单条消息上限截取；完整内容可在插件中心「试运行」查看，本软件不删改上游原文）'
  const lines = text.split('\n')
  const tail = lines.slice(-3).join('\n')
  const head = lines.slice(0, -3).join('\n')
  const budget = Math.max(0, MAX_REPLY_CHARS - FORMAT_LABEL_RESERVE - note.length - tail.length - 2)
  return { text: head.slice(0, budget) + note + '\n' + tail, truncated: true }
}

function omitLine(total, shown, unit) {
  return total > shown
    ? '（共 ' + total + ' ' + unit + '，本条展示前 ' + shown + ' ' + unit + '，其余 ' + (total - shown) + ' ' + unit + ' 未展示）'
    : ''
}

// 显式疾病意图：保守，绝不认领无疾病词的闲聊（如「你好」「今天天气」「红烧肉」）。
// 含「新闻 / 菜谱 / 解梦」的诉求分别交给 news / recipe / dream 插件。
// 含「养生 / 保健 / 营养 / 减肥 / 健身」等纯健康养生词（且无疾病词）交给 health 插件。
// 注意：scanPlugins 字典序使本插件在 health-showapi 之前被认领，因此具体病名会被本插件优先接管。
const DISEASE_WORDS = [
  '疾病', '病症', '病名', '症状', '病因', '诊断', '治疗', '治愈', '痊愈', '预防', '防治',
  '并发症', '复发', '传染', '感染', '就诊', '挂号', '就诊',
  '感冒', '发烧', '发热', '咳嗽', '咳痰', '咽痛', '流鼻涕', '头痛', '头晕', '眩晕', '乏力',
  '高血压', '低血压', '糖尿病', '高血糖', '低血糖', '心脏病', '冠心病', '心律失常', '心衰',
  '心肌梗死', '中风', '脑卒中', '脑梗塞', '脑出血', '贫血', '白血病', '淋巴瘤',
  '肝炎', '乙肝', '甲肝', '脂肪肝', '肝硬化', '胃炎', '胃溃疡', '胃食管反流', '肠炎', '结肠炎',
  '阑尾炎', '胆囊炎', '胆结石', '胰腺炎', '肺炎', '支气管炎', '哮喘', '慢阻肺', '肺结核', '肺癌',
  '肾炎', '肾结石', '尿路感染', '前列腺炎', '阳痿', '早泄', '不孕不育', '月经不调', '痛经',
  '更年期', '阴道炎', '乳腺炎', '甲状腺', '甲亢', '甲减', '痛风', '类风湿', '关节炎',
  '骨质疏松', '腰椎间盘突出', '颈椎病', '肩周炎', '痔疮', '湿疹', '皮炎', '荨麻疹', '银屑病',
  '痤疮', '脱发', '白癜风', '疱疹', '水痘', '带状疱疹', '流感', '麻疹', '腮腺炎', '手足口病',
  '登革热', '疟疾', '艾滋病', '梅毒', '淋病', '过敏', '鼻炎', '鼻窦炎', '中耳炎', '咽炎',
  '扁桃体炎', '牙周炎', '口腔溃疡', '青光眼', '白内障', '近视', '远视', '散光', '耳鸣',
  '听力下降', '失眠', '焦虑', '抑郁', '神经衰弱', '多动症', '自闭症', '阿尔茨海默', '帕金森',
  '癫痫', '肿瘤', '癌症', '囊肿', '肌瘤', '息肉', '肥胖', '营养不良', '维生素缺乏',
  '食物中毒', '酒精中毒', '中暑', '冻伤', '溺水', '烧伤', '烫伤', '骨折', '扭伤',
  '狂犬病', '宠物咬伤'
]
function isDiseaseIntent(input) {
  const t = textOf(input).trim()
  if (!t) return false
  // 显式前缀（查疾病 / 疾病科目 / 疾病科室 / 疾病详情 …）直接认领，用户输入任意词都真查上游。
  if (parseExplicit(input, t)) return true
  // 让位给其它在线插件
  if (/(新闻|头条|热搜|热点)/.test(t)) return false
  if (/(菜谱|食谱|做法|怎么做|怎么烧|怎么炒|菜谱大全)/.test(t)) return false
  if (/(解梦|周公解梦|梦境|做梦|梦见|梦到)/.test(t)) return false
  // 纯健康养生（无疾病词）交给 health 插件
  if (/(养生|保健|营养|减肥|健身|锻炼|养肝|养胃|护眼|补钙|维生素|睡眠|疲劳|作息)/.test(t) &&
      !DISEASE_WORDS.some(w => t.indexOf(w) >= 0) &&
      !/(炎|癌|瘤|综合征)$/.test(t)) return false
  if (/^(疾病|病症|查病|疾病查询|疾病搜索|病症查询|病名查询)\b/.test(t)) return true
  if (DISEASE_WORDS.some(w => t.indexOf(w) >= 0)) return true
  // 兜底：以疾病后缀结尾（肺炎 / 肝癌 / 淋巴瘤 / 某某综合征 等），几乎都是疾病词
  if (/[一-龥]{1,6}(炎|癌|瘤|综合征)$/.test(t)) return true
  return false
}

// 去掉问候 / 动词前缀与疾病后缀，得到纯检索关键词（自然语言路径保留，不用于显式前缀）。
function extractKeyword(s) {
  let t = String(s || '').trim().replace(/\s+/g, ' ').trim()
  t = t.replace(/^(请(问)?|我想(知道|了解)?|帮我|查(一下|一查)?|看(一下)?|搜(索|一下)?|了解|关于|什么是|讲讲|说说|疾病|病症|查病|查询|搜索|疾病查询|病症查询)\s*/, '')
  t = t.replace(/(疾病|病症|的症状|什么原因|怎么治|怎么治疗|如何治|注意什么|严重吗|能治好吗|传染吗|吃什么药|怎么预防|是什么|吗|呢|吧|啊|呀|哦|了|。|？|\?|！|!)\s*$/, '')
  return t.trim()
}

// 兼容旧的单参 parseIntent(raw) 与新的 parseIntent(input, raw)。
function parseIntent(input, raw) {
  if (raw === undefined && (typeof input === 'string' || input == null)) {
    raw = input == null ? '' : input
    input = null
  }
  const t = String(raw == null ? textOf(input) : raw).trim()
  const page = pageOf(input, t)
  const ex = parseExplicit(input, t)
  if (ex) return ex
  // ShowAPI 546 的 id 形如 24 位十六进制（如 55bf03b5c5479fa8da1ea1ce）。
  const idMatch = t.match(/[0-9a-f]{20,}/i)
  if (idMatch && /(详情|详细|具体|这条|那项|看|内容|介绍|是什么)/.test(t)) {
    return { mode: 'detail', diseaseId: idMatch[0], keyword: '', typeId: '', subTypeId: '', page }
  }
  if (/(科目|分类|科室|有哪些科目|科目列表|全部科室|科室列表)/.test(t)) {
    return { mode: 'categories', diseaseId: '', keyword: '', typeId: '', subTypeId: '', page }
  }
  const keyword = extractKeyword(t)
  return { mode: 'search', diseaseId: '', keyword, typeId: '', subTypeId: '', page }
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
      path: 'www.showapi.com/apis/common-diseases-546',
      note: '接口字段口径来自官方 OpenAPI 文档；内容来源于网络，仅供参考与学习'
    }
  ]
}

function mapDetailItem(it) {
  if (!it || typeof it !== 'object') return null
  const tagList = Array.isArray(it.tagList) ? it.tagList.map(t => ({
    name: String((t && t.name) || ''),
    content: String((t && t.content) || '')
  })) : []
  const tags = {}
  tagList.forEach(t => { if (t.name) tags[t.name] = t.content })
  return {
    id: String(it.id || ''),
    name: String(it.name || ''),
    alias: String(it.alias || ''),
    summary: String(it.summary || ''),
    typeName: String(it.typeName || ''),
    subTypeName: String(it.subTypeName || ''),
    tagList,
    tags
  }
}

function tailLines(source, pg, extra) {
  return [
    (extra ? extra + ' · ' : '') + paginationLine(pg),
    '',
    source + ' · ' + DISCLAIMER
  ]
}

function buildCategories(body, explicit, env, pg) {
  const list = Array.isArray(body.list) ? body.list : []
  if (!list.length) return declineErr('DISEASE_NO_CATEGORIES', 'ShowAPI 未返回任何疾病科目', explicit)
  const items = []
  list.forEach(c => {
    const subs = Array.isArray(c.subList) ? c.subList : []
    items.push({
      type: 'category',
      typeId: String(c.typeId == null ? '' : c.typeId),
      typeName: String(c.typeName || ''),
      subList: subs.map(s => ({ subId: String(s.subId == null ? '' : s.subId), subName: String(s.subName || '') }))
    })
  })
  const total = items.length
  const result = {
    schema: SCHEMA,
    mode: 'categories',
    query: '', keyword: '',
    total,
    pagination: pg,
    summary: '疾病科目共 ' + total + ' 个',
    items,
    sources: makeSources(PATH_CATEGORIES, '无参数', env, items.length),
    disclaimer: DISCLAIMER,
    replyText: replyCategories(items, total, pg)
  }
  return { ok: true, data: result }
}

function buildSearch(body, keyword, explicit, env, detailItem, pg) {
  const pb = (body.pagebean && typeof body.pagebean === 'object') ? body.pagebean : {}
  const list = Array.isArray(pb.contentlist) ? pb.contentlist : []
  if (!list.length) return declineErr('DISEASE_NOT_FOUND', 'ShowAPI 未检索到「' + String(keyword || '') + '」相关的疾病（上游返回 0 条）', explicit)
  const items = list.map(it => ({
    type: 'disease',
    id: String(it.id || ''),
    name: String(it.name || ''),
    summary: String(it.summary || ''),
    typeName: String(it.typeName || ''),
    subTypeName: String(it.subTypeName || '')
  }))
  const total = Number(pb.allNum) || items.length
  const primary = detailItem ? mapDetailItem(detailItem) : null
  const result = {
    schema: SCHEMA,
    mode: 'search',
    query: String(keyword || ''), keyword: String(keyword || ''),
    total,
    pagination: pg,
    summary: '「' + String(keyword || '') + '」相关疾病共 ' + total + ' 条（展示前 ' + items.length + ' 条）' + (primary ? '，已取首项「' + (primary.name || '') + '」补全明细' : ''),
    primary,
    items,
    sources: makeSources(PATH_SEARCH, 'key=' + String(keyword || ''), env, items.length),
    disclaimer: DISCLAIMER,
    replyText: replySearch(items, keyword, total, primary, pg)
  }
  return { ok: true, data: result }
}

function buildDetail(body, id, explicit, env, pg) {
  const it = (body.item && typeof body.item === 'object') ? body.item : null
  if (!it) return declineErr('DISEASE_DETAIL_NOT_FOUND', 'ShowAPI 未返回该疾病明细（上游 item 为空）', explicit)
  const primary = mapDetailItem(it)
  const result = {
    schema: SCHEMA,
    mode: 'detail',
    query: '', keyword: '', diseaseId: String(id || ''),
    total: 1,
    pagination: pg,
    summary: primary && primary.name ? primary.name : '疾病明细',
    primary,
    items: [],
    sources: makeSources(PATH_DETAIL, 'id=' + String(id || ''), env, 1),
    disclaimer: DISCLAIMER,
    replyText: replyDetail(primary, pg)
  }
  return { ok: true, data: result }
}

function replyCategories(items, total, pg) {
  const shown = Math.min(items.length, 50)
  const lines = ['**疾病科目（共 ' + total + ' 个）**' + omitLine(total, shown, '个'), '']
  items.slice(0, 50).forEach((c, i) => {
    const subs = (c.subList || []).map(s => s.subName).filter(Boolean).join('、')
    lines.push((i + 1) + '. ' + (c.typeName || '（上游未提供科目名）') +
      (c.typeId ? '（科目编号 ' + c.typeId + '）' : '') + (subs ? '（' + subs + '）' : ''))
  })
  // 2026-11-15 展示净化：不再用反引号把操作口令渲染成代码块。
  lines.push('', '💡 发「疾病科室 编号」可按该科目继续检索；发「疾病详情 编号」查看完整明细。')
  const tail = tailLines('—— 内容来源于网络，仅供参考与学习', pg,
    '本查询未提供分页字段')
  return lines.concat(tail).join('\n')
}

function replySearch(items, keyword, total, primary, pg) {
  const shown = Math.min(items.length, 8)
  const lines = ['**「' + String(keyword || '') + '」相关疾病（共 ' + total + ' 条）**' + omitLine(total, shown, '条'), '']
  items.slice(0, 8).forEach((it, i) => {
    lines.push((i + 1) + '. **' + (it.name || '（上游未提供疾病名）') + '**' +
      (it.typeName ? '（' + it.typeName + (it.subTypeName ? ' / ' + it.subTypeName : '') + '）' : ''))
    if (it.summary) lines.push('   ' + it.summary)
    lines.push('')
  })
  if (primary) {
    lines.push('>> 疾病明细：' + (primary.name || '') + (primary.alias ? '（别名：' + primary.alias + '）' : ''))
    if (primary.summary) lines.push(primary.summary)
    Object.keys(primary.tags || {}).forEach(k => {
      const v = primary.tags[k]
      lines.push('【' + k + '】' + (v || '（上游未提供）'))
    })
  }
  const tail = tailLines('—— 内容来源于网络，仅供参考与学习', pg, '')
  return lines.concat(tail).join('\n')
}

function replyDetail(primary, pg) {
  if (!primary) return '（上游未返回疾病明细）'
  const lines = ['**' + (primary.name || '（上游未提供疾病名）') + '**']
  if (primary.alias) lines.push('别名：' + primary.alias)
  const dept = [primary.typeName, primary.subTypeName].filter(Boolean).join(' / ')
  if (dept) lines.push('科室：' + dept)
  lines.push('')
  if (primary.summary) lines.push(primary.summary)
  Object.keys(primary.tags || {}).forEach(k => {
    const v = primary.tags[k]
    lines.push('', '【' + k + '】', v || '（上游未提供）')
  })
  const tail = tailLines('—— 内容来源于网络，仅供参考与学习', pg,
    '按疾病编号查单条，未提供分页字段')
  return lines.concat(tail).join('\n')
}

module.exports = {
  claim: isDiseaseIntent,
  isDiseaseIntent, parseIntent, parseExplicit, extractKeyword, pageOf, paginationOf, clipReply,
  SCHEMA, PATH_CATEGORIES, PATH_SEARCH, PATH_DETAIL, CREDENTIAL, MAX_LEN, DISCLAIMER,
  MAX_REPLY_CHARS, CMD_CATEGORIES, CMD_DEPARTMENT, CMD_DETAIL, CMD_SEARCH,
  async run(input, ctx) {
    const explicit = isDiseaseIntent(input)
    const raw = textOf(input)
    if (!raw) return declineErr('DISEASE_INPUT_EMPTY', '请输入疾病名称，例如「感冒」「高血压」「糖尿病的症状」', explicit)
    if (raw.length > MAX_LEN) {
      return declineErr('DISEASE_INPUT_TOO_LONG', '疾病名称不能超过 ' + MAX_LEN + ' 个字符', explicit)
    }
    const c = ctx || {}
    if (typeof c.requestJson !== 'function') {
      return declineErr('HTTP_NOT_AVAILABLE', '主程序未提供受控 HTTP 通道，在线疾病查询不可用（插件不能自行联网）', explicit)
    }

    const intent = parseIntent(input, raw)
    const page = intent.page
    const pg = paginationOf({}, page)
    if (intent.mode === 'empty') {
      return declineErr('DISEASE_EXPLICIT_EMPTY', '请在前缀后补上疾病名称或 id，例如「查疾病 感冒」「疾病科室 3」「疾病详情 <24 位 id>」', explicit)
    }
    if (intent.mode === 'detail' && !intent.diseaseId) {
      return declineErr('DISEASE_ID_REQUIRED', '请补充 24 位疾病 id（来自 /546-2 检索结果），本软件不猜测 id', explicit)
    }
    if (intent.mode === 'department' && !intent.typeId) {
      return declineErr('DISEASE_TYPEID_REQUIRED', '请补充上游 /546-1 返回的 typeId，例如「疾病科室 3」；本软件不编造科室 id', explicit)
    }

    let path = PATH_SEARCH
    let form = {}
    if (intent.mode === 'categories') {
      path = PATH_CATEGORIES
      form = {}
    } else if (intent.mode === 'detail') {
      path = PATH_DETAIL
      form = { id: intent.diseaseId }
    } else if (intent.mode === 'department') {
      path = PATH_SEARCH
      form = { page }
      if (intent.typeId) form.typeId = intent.typeId
      if (intent.subTypeId) form.subTypeId = intent.subTypeId
    } else {
      const keyword = intent.keyword
      if (!keyword) {
        return declineErr('DISEASE_KEYWORD_EMPTY', '没听懂你想查哪个病，请补充疾病名称，例如「感冒」「高血压」「糖尿病」', explicit)
      }
      path = PATH_SEARCH
      form = { key: keyword, page }
    }

    let r = null
    try {
      r = await c.requestJson({ path, method: 'POST', credential: CREDENTIAL, form })
    } catch (e) {
      return declineErr('DISEASE_REQUEST_ERROR', '在线疾病查询异常：' + String((e && e.message) || e), explicit)
    }
    if (!r || !r.ok) {
      const code = r && r.error ? String(r.error.code || 'DISEASE_HTTP_ERROR') : 'DISEASE_HTTP_ERROR'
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

    let out = null
    try {
      if (path === PATH_CATEGORIES) out = buildCategories(body, explicit, env, pg)
      else if (path === PATH_DETAIL) out = buildDetail(body, intent.diseaseId, explicit, env, pg)
      else {
        // search / department：自动取首项调 /546-3 补全明细，让「说出疾病名称」直接拿到疾病内容。
        const pb = (body.pagebean && typeof body.pagebean === 'object') ? body.pagebean : {}
        const list = Array.isArray(pb.contentlist) ? pb.contentlist : []
        const realPg = paginationOf(pb, page)
        let detailItem = null
        if (list.length) {
          const topId = String(list[0].id || '')
          if (topId) {
            try {
              const dr = await c.requestJson({ path: PATH_DETAIL, method: 'POST', credential: CREDENTIAL, form: { id: topId } })
              if (dr && dr.ok && dr.data && Number(dr.data.showapi_res_code) === 0) {
                const db = (dr.data.showapi_res_body && typeof dr.data.showapi_res_body === 'object') ? dr.data.showapi_res_body : {}
                if (Number(db.ret_code || '0') === 0 && db.item) detailItem = db.item
              }
            } catch (e) { /* 明细补全失败不影响列表展示，如实降级 */ }
          }
        }
        out = buildSearch(body, intent.keyword, explicit, env, detailItem, realPg)
      }
    } catch (e) {
      return declineErr('DISEASE_DATA_INVALID', '上游返回数据结构异常：' + String((e && e.message) || e), explicit)
    }
    if (out && out.ok && out.data && typeof out.data.replyText === 'string') {
      // 2026-11-15：QQ 长内容改由主程序 replyPaging 按屏承载。未截断原文交给桥接层
      // 优先展示；replyText 保留旧的 1800 口径供插件中心 / 既有守卫使用，内容一字不丢。
      out.data.displayText = out.data.replyText
      const clipped = clipReply(out.data.replyText)
      out.data.replyText = clipped.text
      out.data.truncated = clipped.truncated
    }
    return out
  }
}
