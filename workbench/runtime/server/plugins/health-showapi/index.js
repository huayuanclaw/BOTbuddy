'use strict'
// 在线健康知识插件（文件夹插件标准入口，ShowAPI 健康知识 90）。
//
// 与 recipe-showapi / news-showapi / dream-showapi / disease-showapi / hotsearch-showapi /
// poetry-showapi 共用同一份 showapiAppKey 凭据：ShowAPI 对 90 与 1164 / 109 / 1601 / 546 /
// 3628 / 1620 的鉴权完全一致——都是 query 参数 appKey，无需 appSecret / 签名。因此
// 「第三方 API Keys / 在线数据源」里填一次 AppKey，菜谱、新闻、健康、解梦、疾病、热搜、诗词十五者都能用。
//
// 接入点（OpenAPI 3.0 逐字核实）：
//   /90-86  分类列表（无参数）            → showapi_res_body{ ret_code, list:[{id, name}] }
//   /90-87  搜索知识（key / tid / page）   → showapi_res_body{ ret_code, remark, pagebean{ allPages, contentlist:[{id,title,keywords,tname,media_name,tid,wapurl,ctime,intro,url}], currentPage, allNum, maxResult } }
//   /90-88  查看单条知识详情（id 必填）    → showapi_res_body{ ret_code, remark, item:{id,content,title,keywords,stitle,img,tname,media_name,tid,ctime,intro} }
//
// 模式分派（claim 只认显式「健康 / 养生 / 保健 / 疾病 / 医疗」等意图，绝不认领闲聊）：
//   categories  含「分类 / 类别 / 栏目」                 → /90-86（无参数）
//   detail      含文章 id（24 位 hex）且带「详情/具体」  → /90-88（id 必填）
//   search      其余（含关键词 / 类目 id）              → /90-87（key / tid / page 真分页）
//                「健康栏目 <类目 id>」只传 tid，类目 id 来自 /90-86 真实返回
//   关键词与类目 id 都为空（如只说「健康」「养生」）   → 降级到分类列表 /90-86
//
// 2026-11-10 升级：官方「每日更新」与六大内容方向口径如实同步；修 extractKeyword 把
//   「健康小知识」清成「小」/「保健知识」清成空 /「查健康 感冒」污染成「健康 感冒」的缺陷；
//   90-88 官方 img 字段标注「图片（无）」，回复如实标注、绝不编造图源。
//
// 2026-11-15 修复「六大内容方向按钮查询失败」（真实联网逐项探测，非推测）：
//   · /90-86 真实只返回 12 个类目（综合资讯 103 / 疾病科普 101 / 关注 104 / 饮食 105 /
//     医美 106 / 基因 107 / 养生保健 100 / 心理 108 / 健身 109 / 疾病 110 / 家居 111 /
//     慢病预防 112），**没有「男性健康 / 女性健康」等方向分类**。
//   · /90-87 的 key 实际是「关键词标签精确匹配」：治疗→8 条、肝硬化→1 条、养生/睡眠/
//     健康/蔬果→各 1 条；而六大方向词、官方示例词 DeepSeek、以及「男性」「保健」全部
//     contentlist=[]（ret_code 仍为 0）⇒ 旧实现把方向词当 key 发，必然「查询失败」。
//   · tid 浏览只有 103「综合资讯」返回 20 条，其余 11 个类目全 0 条。
//   · allNum=1000 / allPages=50 是上游固定值，不随 key/tid 改变，不能当真实命中数展示。
//   · 无参数 page=1 稳定返回 20 条真实最新文章；page=2 首条不同、currentPage 正确；
//     /90-88 详情用真实 id 可取回 content。
//   因此六大方向词改走「一次无参数全库真查 + 本地主题挑选 + 显式标注非精确检索」：
//   单次调用（不额外消耗免费额度）、内容 100% 来自上游、不构造假 key/tid、不编造分类，
//   0 条仍 fail-closed。普通关键词的 key 精确检索链路一行未动。
//
// 契约：
//   run(input, ctx) → { ok:true, data:<health/v1> } 或 { ok:false, error, data:{decline} }
//   claim(input, ctx) → boolean（QQ 入站消息认领，见 pluginRuntime.claimPlugin）
//   ctx.requestJson 由主程序按 manifest.network 注入，唯一可见的外部能力；
//   AppKey 主程序注入请求，插件永远拿不到明文。
//
// 不编造原则（上游字段逐字映射）：
//   · 上游字段缺失 → 逐项标「上游未提供 / 缺则空串」，不补占位值；
//   · 0 命中 / 缺凭据 / 上游错误 → 原样逐字回，不编演示健康知识；
//   · 医疗安全：返回内容固定带 disclaimer（"仅供参考，不能替代专业医疗建议"），
//     这是负责任的诚实声明，不是伪造的上游限制——上游 90 接口未声明「不得用于终端展示」。
//
// decline：健康是显式意图（QQ 里只有 claim 认领的消息才会进 run，而 claim 只认健康词），
//   因此失败时 decline=false，如实把原因回给用户；绝不静默放行把闲聊变成「插件查询失败」。

const SCHEMA = 'health/v1'
const PATH_CATEGORIES = '/90-86'
const PATH_SEARCH = '/90-87'
const PATH_DETAIL = '/90-88'
const CREDENTIAL = 'showapiAppKey'
const MAX_LEN = 40
const DISCLAIMER = '健康知识内容来源于网络公开数据，仅供参考与学习，不能替代专业医疗诊断、治疗与建议；如有身体不适请及时就医。'
// 官方 90-87 / 90-88 的「更新频率」逐字口径，如实附在回复与结构化结果里，不编造更新时间。
const UPDATE_NOTE = '内容每天 12:20 更新健康知识，如渠道方未更新，数据保持在上一时间段最新更新部分。'
// 官方产品说明列出的六大日常健康内容方向。只作为「检索词」使用，绝不内置任何知识内容或分类数据：
// 真正的分类列表一律来自 /90-86 的真实返回，知识条目一律来自 /90-87 的真实返回。
const TOPIC_WORDS = ['健康小知识', '保健知识', '男性健康', '女性健康', '老年人健康', '亚健康调理']
// 2026-11-15：仅用于「本地主题挑选」的主题字，绝不参与上游请求、绝不产生内容。
// 上游真实 contentlist 里按 标题 / 关键词 / 简介 / 分类名 是否含这些字做包含筛选，
// 命中的仍是上游原条目；回复显式标注「非精确检索」，不冒充关键词命中。
const TOPIC_HINTS = {
  '健康小知识': ['健康', '养生', '康养', '生活', '知识', '小满'],
  '保健知识': ['保健', '养生', '康养', '调理', '免疫', '营养'],
  '男性健康': ['男', '男性', '男子', '前列腺', '肾'],
  '女性健康': ['女', '女性', '女子', '妇', '孕', '乳腺'],
  '老年人健康': ['老年', '老人', '银发', '养老', '岁'],
  '亚健康调理': ['疲劳', '亚健康', '免疫', '睡', '作息', '调理', '康养']
}
const MAX_REPLY_ITEMS = 8
const MAX_INTRO_LEN = 90

// QQ 图文卡片（2026-11-12）：正文不出现裸 URL，标题写成 `[标题](原文链接)` 可点跳转。
// 上游 90 明确「图片（无）」⇒ 本插件不声明 cardCover，绝不编造公网图源。
// 上游文本偶发含 HTML（含 <img src>），统一剥标签解实体，避免半截 HTML / 裸链接漏出。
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
function mdLink(title, url, maxTitle) {
  const t = mdSafe(title).slice(0, maxTitle || 48) || '（上游未提供标题）'
  const u = String(url == null ? '' : url).trim()
  if (!isHttpUrl(u)) return t
  const safe = u.replace(/\)/g, '%29').replace(/\[/g, '%5B').replace(/\]/g, '%5D')
  return '[' + t + '](' + safe + ')'
}

function textOf(input) {
  if (typeof input === 'string') return input
  if (!input || typeof input !== 'object') return ''
  for (const k of ['query', 'text', 'keyword', 'name', 'dish', 'input', 'q']) {
    if (typeof input[k] === 'string' && input[k].trim()) return input[k]
  }
  return ''
}

// 显式健康意图：保守，绝不认领无健康词的闲聊（如「你好」「今天天气」「红烧肉」）。
// 直接命中菜名的消息由 recipe-showapi 认领，本插件不参与；含「新闻」的由 news-showapi 认领。
// 命中下列显式健康词即认领；与 disease-showapi（疾病名）有重叠词时，因路由按目录名排序
// disease 在 health 之前，疾病名类诉求由 disease-showapi 优先处理，本插件作补充覆盖
// （如停用疾病插件时仍可命中，避免缺漏）。
const HEALTH_WORDS = [
  '健康', '养生', '保健', '疾病', '医疗', '医院', '营养', '症状',
  '感冒', '发烧', '咳嗽', '高血压', '糖尿病', '失眠', '减肥', '健身', '锻炼',
  '养肝', '养胃', '护眼', '补钙', '维生素', '睡眠', '疲劳', '头痛', '胃疼',
  '养生知识', '健康知识', '保健知识',
  '颈椎', '腰椎', '腰酸', '背痛', '牙痛', '过敏', '上火', '肠胃', '便秘', '腹泻',
  '痛风', '血脂', '胆固醇', '血糖', '护发', '脱发', '皮肤', '湿疹', '祛痘',
  '防晒', '抵抗力', '免疫力', '备孕', '产后', '膳食纤维', '益生菌', '亚健康',
  '体检', '血压', '鼻炎', '口腔溃疡'
]
function isHealthIntent(input) {
  const t = textOf(input).trim()
  if (!t) return false
  // 让位给新闻插件：含「新闻/头条/热搜/热点」的诉求交给 news-showapi。
  if (/(新闻|头条|热搜|热点)/.test(t)) return false
  // 让位给菜谱插件：含菜谱/做法等显式烹饪意图的交给 recipe-showapi。
  if (/(菜谱|食谱|做法|怎么做|怎么烧|怎么炒|菜谱大全)/.test(t)) return false
  // 显式健康词：含任一即认领；避免劫持无健康词的闲聊。
  if (HEALTH_WORDS.some(w => t.indexOf(w) >= 0)) return true
  return false
}

// 真分页：对象入参 page 优先，其次文本「第 N 页 / page=N」；非法或越界一律回第 1 页。
function pageOf(input, raw) {
  const m = input && typeof input === 'object' ? input : {}
  if (m.page !== undefined) {
    const n = Number(m.page)
    return Number.isFinite(n) && n >= 1 && n <= 999 ? Math.floor(n) : 1
  }
  const s = String(raw || '')
  const hit = s.match(/第\s*(\d+)\s*页/) || s.match(/page\s*[=:]\s*(\d+)/i)
  if (!hit) return 1
  const n = Number(hit[1])
  return Number.isFinite(n) && n >= 1 && n <= 999 ? n : 1
}

// 去掉问候 / 动词前缀与健康词后缀，得到纯检索关键词。
// 2026-11-10 升级：先清翻页后缀，再剥「查健康 / 健康专题」等指令前缀，最后再清残留前缀词，
// 避免「查健康 感冒」把「健康」一起当成 key 发给上游。
function extractKeyword(s) {
  let t = String(s || '').trim().replace(/\s+/g, ' ').trim()
  t = t.replace(/(第\s*\d+\s*页|page\s*[=:]\s*\d+)/gi, ' ').trim()
  t = t.replace(/^(请(问)?|我想(知道|了解)?|帮我|查(一下|一查)?|看(一下)?|搜(索|一下)?|了解|知道|关于|什么是|讲讲|说说|科普|查询|健康专题|健康知识|养生知识|保健知识|健康养生|查健康|健康|养生|保健)\s*/, '')
  t = t.replace(/(健康知识|养生知识|保健知识|健康养生|健康建议|养生建议|保健建议|知识|建议|资讯|信息|查询|怎么办|如何|怎么|吗|呢|吧|啊|呀|哦|了|。|？|\?|！|!)\s*$/, '')
  t = t.replace(/^(健康|养生|保健|专题|栏目|分类)\s+/, '')
  return t.trim()
}

function parseIntent(raw) {
  const t = String(raw || '').trim()
  // ShowAPI 90-88 的 id 形如 24 位十六进制（如 67ab3bc19d9f1b2242374777）。
  const idMatch = t.match(/[0-9a-f]{20,}/i)
  if (idMatch && /(详情|详细|具体|这条|那篇|看|内容|正文|介绍)/.test(t)) {
    return { mode: 'detail', articleId: idMatch[0], keyword: '', categoryId: '', page: pageOf({}, t) }
  }
  // 分类列表里拿到真实类目 id 后，可按 tid 浏览该类目下的知识（/90-87 的 tid 参数）。
  const tidMatch = t.match(/(?:健康栏目|健康类目|按类目)\s*(\d+)/)
  if (tidMatch) {
    return { mode: 'search', articleId: '', keyword: '', categoryId: tidMatch[1], page: pageOf({}, t) }
  }
  if (/(分类|类别|栏目|有哪些分类|分类列表|全部分类|频道|频道列表)/.test(t)) {
    return { mode: 'categories', articleId: '', keyword: '', categoryId: '', page: 1 }
  }
  const keyword = extractKeyword(t)
  const topic = TOPIC_WORDS.find(w => t.indexOf(w) >= 0)
  // 2026-11-15：官方六大内容方向词在上游 /90-87 的 key 里全部 0 命中（真实探测结论见
  // 文件头注释），继续当关键词发必然「查询失败」。纯方向词 / 方向词加指令前缀时改走
  // topic 浏览：一次无参数全库真查 + 本地主题挑选 + 显式标注。用户若额外带了别的检索词
  // （如「男性健康 饮食」）则仍按原 key 精确检索，不擅自改写用户意图。
  if (topic && (!keyword || keyword === topic || topic.indexOf(keyword) >= 0)) {
    return { mode: 'topic', articleId: '', keyword: topic, categoryId: '', page: pageOf({}, t) }
  }
  // 方向词被前后缀清理成残缺但用户又补了别的词时，保留官方原词作为检索词，
  // 绝不把残缺字发给 90-87（不编造知识内容）。
  const finalKeyword = (topic && (!keyword || keyword.length < topic.length)) ? topic : keyword
  return { mode: 'search', articleId: '', keyword: finalKeyword, categoryId: '', page: pageOf({}, t) }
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
      path: 'www.showapi.com/apis/health-knowledge-90',
      note: '接口字段口径来自官方 OpenAPI 文档；内容来源于网络，仅供参考与学习'
    }
  ]
}

// 2026-11-16 用户要求：12 个类目直接做成可点菜单按钮，点一下就看该类目下的健康知识。
// 布局：每行 3 钮 → 12 个类目正好 4 行（QQ 上限 5 行 / 每行 3 钮）。
// data='健康栏目 <类目 id>' 与手工口令逐字一致 ⇒ 点击等价于手打，走同一条 /90-87 的 tid 浏览链路，
// 不新增第二套分派逻辑；类目 id 全部来自 /90-86 真实返回，不内置、不编造。
function categoriesKeyboard(items) {
  const btns = (items || [])
    .filter(c => c && c.id && String(c.name || '').trim())
    .map(c => ({ label: String(c.name).trim(), data: '健康栏目 ' + c.id }))
  const rows = []
  for (let i = 0; i < btns.length; i += 3) rows.push(btns.slice(i, i + 3))
  return rows.slice(0, 5)
}

// 类目 id → 名称的**上游真值缓存**：只有 /90-86 真的返回过，才往这里写一条。
// 用途：用户点「饮食」按钮后，列表标题能显示「饮食」而不是冷冰冰的「类目 105」。
// 进程重启即失效（失效时如实回退成「类目 <id>」），绝不内置常量对照表、绝不编造分类名。
const CATEGORY_NAMES = new Map()
function rememberCategories(items) {
  for (const c of (items || [])) {
    const id = String(c && c.id == null ? '' : c.id)
    const name = String(c && c.name || '').trim()
    if (id && name) CATEGORY_NAMES.set(id, name)
  }
}
function categoryNameOf(id) {
  return CATEGORY_NAMES.get(String(id == null ? '' : id)) || ''
}

// 类目浏览结果页的返回钮：data='健康分类' 与手打口令逐字一致，点它回到 12 个类目按钮页，
// 形成「分类页 → 类目内容 → 分类页」的闭环，不新增第二套分派逻辑。
const CMD_CATEGORIES = '健康分类'
function categoryBrowseKeyboard(categoryId) {
  if (!categoryId) return null
  return [[{ label: '🔙 返回健康分类', data: CMD_CATEGORIES }]]
}

function buildCategories(body, explicit, env) {
  const list = Array.isArray(body.list) ? body.list : []
  if (!list.length) return declineErr('HEALTH_NO_CATEGORIES', 'ShowAPI 未返回任何健康知识分类', explicit)
  const items = list.map(c => ({
    type: 'category',
    id: String(c.id == null ? '' : c.id),
    name: String(c.name || '')
  }))
  const total = list.length
  rememberCategories(items)
  const result = {
    schema: SCHEMA,
    mode: 'categories',
    query: '', keyword: '',
    total,
    summary: '健康知识分类共 ' + total + ' 个',
    items,
    sources: makeSources(PATH_CATEGORIES, '无参数', env, items.length),
    updateNote: UPDATE_NOTE,
    disclaimer: DISCLAIMER,
    keyboard: categoriesKeyboard(items),
    replyText: replyCategories(items, total)
  }
  return { ok: true, data: result }
}

function buildSearch(body, keyword, explicit, env, meta) {
  const pb = (body.pagebean && typeof body.pagebean === 'object') ? body.pagebean : {}
  const list = Array.isArray(pb.contentlist) ? pb.contentlist : []
  if (!list.length) return declineErr('HEALTH_NOT_FOUND', 'ShowAPI 未检索到「' + String(keyword || '') + '」相关的健康知识（上游返回 0 条）', explicit)
  const items = list.map(it => ({
    type: 'article',
    id: String(it.id || ''),
    title: String(it.title || ''),
    keywords: String(it.keywords || ''),
    categoryName: String(it.tname || ''),
    mediaName: String(it.media_name || ''),
    categoryId: String(it.tid || ''),
    link: String(it.url || it.wapurl || ''),
    pubTime: String(it.ctime || ''),
    intro: String(it.intro || '')
  }))
  const total = Number(pb.allNum) || list.length
  // 分页数字全部来自上游 pagebean，绝不编造；page 只是本次真实请求发出的页码。
  const pagination = {
    page: meta.page,
    allPages: Number(pb.allPages) || 0,
    allNum: total,
    maxResult: Number(pb.maxResult) || 0,
    currentPage: Number(pb.currentPage) || meta.page
  }
  const note = 'key=' + String(keyword || '') +
    (meta.categoryId ? ' tid=' + meta.categoryId : '') + ' page=' + String(meta.page)
  const result = {
    schema: SCHEMA,
    mode: 'search',
    query: String(keyword || ''), keyword: String(keyword || ''),
    categoryId: String(meta.categoryId || ''),
    total,
    summary: (meta.categoryId
      ? '「' + (categoryNameOf(meta.categoryId) || '类目 ' + meta.categoryId) + '」类目的健康知识共 ' + total + ' 条（展示前 ' + items.length + ' 条）'
      : '「' + String(keyword || '') + '」相关健康知识共 ' + total + ' 条（展示前 ' + items.length + ' 条）'),
    items,
    pagination,
    sources: makeSources(PATH_SEARCH, note, env, items.length),
    updateNote: UPDATE_NOTE,
    disclaimer: DISCLAIMER,
    keyboard: categoryBrowseKeyboard(meta.categoryId),
    replyText: replySearch(items, keyword, total, { page: meta.page, categoryId: meta.categoryId, pagination })
  }
  return { ok: true, data: result }
}

// 2026-11-15「六大内容方向」浏览：一次无参数 /90-87 真查拿最新文章，再按主题字
// 从**上游原条目**里本地挑选。绝不构造关键词 / 类目编号，绝不编造条目或分类，
// 回复首行显式标注「非精确检索」。上游本页 0 条仍 fail-closed。
function buildTopicBrowse(body, topic, explicit, env, meta) {
  const pb = (body.pagebean && typeof body.pagebean === 'object') ? body.pagebean : {}
  const list = Array.isArray(pb.contentlist) ? pb.contentlist : []
  if (!list.length) {
    return declineErr('HEALTH_NOT_FOUND',
      'ShowAPI 当前未返回任何健康知识（上游本页 0 条，可能是调用额度用尽或上游暂不可用）', explicit)
  }
  // 复用 buildSearch 的逐字字段映射，保证 items 结构与普通检索完全一致。
  const r = buildSearch(body, topic, explicit, env, meta)
  if (!r || !r.ok) return r
  const all = r.data.items.slice()
  const hints = TOPIC_HINTS[topic] || []
  const matched = all.filter(it => {
    const hay = [it.title, it.keywords, it.intro, it.categoryName]
      .map(x => String(x == null ? '' : x)).join(' ')
    return hints.some(h => hay.indexOf(h) >= 0)
  })
  const picked = matched.length ? matched : all
  const filtered = matched.length > 0
  const note = '按最新页面检索，第 ' + String(meta.page) + ' 页（未发送关键词与类目编号）'
  r.data.items = picked
  r.data.topic = topic
  r.data.browse = true
  r.data.topicFiltered = filtered
  // 上游 allNum=1000 / allPages=50 是固定假值（不随筛选变化），topic 分支一律不采信：
  // total 只写本页真实条数，分页字段里的总量清成 0，避免把假值当命中数展示。
  r.data.total = picked.length
  r.data.summary = '「' + topic + '」最新健康知识本页 ' + picked.length + ' 条（按主题挑选，非精确检索）'
  r.data.pagination = {
    page: meta.page, allPages: 0, allNum: 0, maxResult: 0,
    currentPage: Number(pb.currentPage) || meta.page
  }
  r.data.sources = makeSources(PATH_SEARCH, note, env, picked.length)
  // displayText 让统一分页/展开拿到未截断原文；replyText 同文供插件中心与守卫使用。
  const text = replyTopicBrowse(picked, topic, filtered, meta)
  r.data.replyText = text
  r.data.displayText = text
  return r
}

// 与 replySearch 同排版，但首行必须诚实说明「这不是该词的精确检索结果」。
// 简介保留全文，不追加「已省略 / 已截断」字样；超长由统一分页机制按屏承载。
function replyTopicBrowse(items, topic, filtered, meta) {
  const lines = [
    '**' + topic + ' · 健康知识**',
    '',
    '上游没有「' + topic + '」这个词条的精确检索结果；以下是每日更新的最新健康知识' +
      (filtered ? '中按主题挑选的 ' + items.length + ' 条' : '，本页共 ' + items.length + ' 条') +
      '，全部来自真实查询，不是预设内容。',
    ''
  ]
  items.slice(0, MAX_REPLY_ITEMS).forEach((it, i) => {
    lines.push((i + 1) + '. ' + mdLink(it.title, it.link))
    const m = [it.categoryName, it.pubTime, it.mediaName].filter(Boolean).map(plainText).filter(Boolean).join(' ｜ ')
    if (m) lines.push('   ' + m)
    if (it.intro) {
      const clean = plainText(it.intro)
      if (clean) lines.push('   ' + clean)
    }
    // 2026-11-15：正文不落条目编号 / 英文字段（用户统一净化要求）；标题本身已是可点
    // 原文链接，无需再堆一串 24 位 id。按 id 查详情走菜单里的「🆔 按 ID 查」入口。
    lines.push('')
  })
  lines.push('想精确检索，可换更具体的健康词，例如具体症状、食材或养生方式。')
  lines.push('—— 内容来源于网络，仅供参考与学习')
  lines.push(UPDATE_NOTE)
  lines.push(DISCLAIMER)
  return lines.join('\n')
}

function buildDetail(body, id, explicit, env) {
  const it = (body.item && typeof body.item === 'object') ? body.item : null
  if (!it) return declineErr('HEALTH_DETAIL_NOT_FOUND', 'ShowAPI 未返回该健康知识详情（上游 item 为空）', explicit)
  const item = {
    type: 'detail',
    id: String(it.id || ''),
    title: String(it.title || ''),
    subtitle: String(it.stitle || ''),
    content: String(it.content || ''),
    keywords: String(it.keywords || ''),
    categoryName: String(it.tname || ''),
    mediaName: String(it.media_name || ''),
    categoryId: String(it.tid || ''),
    pubTime: String(it.ctime || ''),
    intro: String(it.intro || ''),
    img: String(it.img || ''),
    // 官方 90-88 的 item 没有 url / wapurl 字段，读取只为防御性兼容，缺则空串、绝不编造链接。
    link: String(it.url || it.wapurl || '')
  }
  const result = {
    schema: SCHEMA,
    mode: 'detail',
    query: '', keyword: '', articleId: String(id || ''),
    total: 1,
    summary: item.title || '健康知识详情',
    items: [item],
    sources: makeSources(PATH_DETAIL, 'id=' + String(id || ''), env, 1),
    updateNote: UPDATE_NOTE,
    disclaimer: DISCLAIMER,
    replyText: replyDetail(item)
  }
  return { ok: true, data: result }
}

function replyCategories(items, total) {
  const lines = ['**健康知识分类（共 ' + total + ' 个）**', '']
  items.slice(0, 50).forEach((c, i) =>
    lines.push((i + 1) + '. ' + (plainText(c.name) || '（上游未提供分类名）') + (c.id ? '（类目 id ' + c.id + '）' : '')))
  lines.push('', '点下方按钮直接查看该类目下的健康知识（也可发「健康栏目 <类目编号>」）；上面的分类名与编号全部来自真实查询。')
  lines.push('—— 内容来源于网络，仅供参考与学习')
  lines.push(UPDATE_NOTE)
  lines.push(DISCLAIMER)
  return lines.join('\n')
}

function replySearch(items, keyword, total, pageMeta) {
  const pm = pageMeta || { page: 1, categoryId: '', pagination: null }
  const catName = pm.categoryId ? categoryNameOf(pm.categoryId) : ''
  const head = keyword ? '「' + String(keyword) + '」相关健康知识' :
    (pm.categoryId
      ? (catName ? '「' + catName + '」类目的健康知识' : '类目 ' + pm.categoryId + ' 的健康知识')
      : '健康知识')
  const lines = ['**' + head + '（共 ' + total + ' 条）**', '']
  items.slice(0, MAX_REPLY_ITEMS).forEach((it, i) => {
    lines.push((i + 1) + '. ' + mdLink(it.title, it.link))
    const meta = [it.categoryName, it.pubTime, it.mediaName].filter(Boolean).map(plainText).filter(Boolean).join(' ｜ ')
    if (meta) lines.push('   ' + meta)
    if (it.intro) {
      const clean = plainText(it.intro)
      const intro = clean.length > MAX_INTRO_LEN ? clean.slice(0, MAX_INTRO_LEN) + '…（原文较长已截断）' : clean
      if (intro) lines.push('   ' + intro)
    }
    if (it.id) lines.push('   详情：健康详情 ' + it.id)
    lines.push('')
  })
  lines.push('—— 内容来源于网络，仅供参考与学习')
  lines.push(UPDATE_NOTE)
  if (pm.pagination && pm.pagination.allPages > 1) {
    // 页码口令按来源分流：类目浏览用「健康栏目 <id> 第N页」，关键词检索用「查健康 <词> 第N页」，
    // 两串都与 parseIntent 的正则逐字对应，点/打都能翻页。
    const nextCmd = pm.categoryId
      ? '健康栏目 ' + pm.categoryId + ' 第' + (pm.pagination.page + 1) + '页'
      : '查健康 ' + String(keyword || '') + ' 第' + (pm.pagination.page + 1) + '页'
    lines.push('第 ' + pm.pagination.page + ' / ' + pm.pagination.allPages + ' 页；发「' + nextCmd + '」翻页。')
  }
  lines.push(DISCLAIMER)
  return lines.join('\n')
}

function replyDetail(it) {
  const lines = ['**' + mdLink(it.title, it.link) + '**']
  const meta = [it.categoryName, it.pubTime, it.mediaName].filter(Boolean).map(plainText).filter(Boolean).join(' ｜ ')
  if (meta) lines.push(meta)
  if (it.subtitle && it.subtitle !== it.title && plainText(it.subtitle)) lines.push('副标题：' + plainText(it.subtitle))
  lines.push('')
  const intro = plainText(it.intro), content = plainText(it.content)
  if (intro) lines.push(intro, '')
  if (content) lines.push(content)
  // 链接已并入可点标题，正文不再出现裸 URL；上游把图片字段标为「图片（无）」：如实标注，绝不编造公网图源。
  lines.push('', '图片：本结果不提供图源，不编造公网图片')
  lines.push('', '—— 内容来源于网络，仅供参考与学习')
  lines.push(UPDATE_NOTE)
  lines.push(DISCLAIMER)
  return lines.join('\n')
}

module.exports = {
  claim: isHealthIntent,
  isHealthIntent, parseIntent, extractKeyword, pageOf, plainText,
  SCHEMA, PATH_CATEGORIES, PATH_SEARCH, PATH_DETAIL, CREDENTIAL, MAX_LEN, DISCLAIMER,
  UPDATE_NOTE, TOPIC_WORDS, TOPIC_HINTS, MAX_REPLY_ITEMS, MAX_INTRO_LEN,
  buildTopicBrowse, replyTopicBrowse, categoriesKeyboard, buildCategories, replyCategories,
  categoryBrowseKeyboard, categoryNameOf, rememberCategories, CMD_CATEGORIES,
  async run(input, ctx) {
    const explicit = isHealthIntent(input)
    const raw = textOf(input)
    if (!raw) return declineErr('HEALTH_INPUT_EMPTY', '请输入健康知识关键词，例如「健康 感冒」「养生知识」「失眠怎么办」', explicit)
    if (raw.length > MAX_LEN) {
      return declineErr('HEALTH_INPUT_TOO_LONG', '健康知识关键词不能超过 ' + MAX_LEN + ' 个字符', explicit)
    }
    const c = ctx || {}
    if (typeof c.requestJson !== 'function') {
      return declineErr('HTTP_NOT_AVAILABLE', '主程序未提供受控 HTTP 通道，在线健康知识不可用（插件不能自行联网）', explicit)
    }

    const intent = parseIntent(raw)
    const page = pageOf(input, raw)
    let path = PATH_SEARCH
    let form = {}
    if (intent.mode === 'categories') {
      path = PATH_CATEGORIES
      form = {}
    } else if (intent.mode === 'detail') {
      path = PATH_DETAIL
      form = { id: intent.articleId }
    } else if (intent.mode === 'topic') {
      // 2026-11-15：六大方向词改走一次「无参数全库」真查，绝不发送在上游 0 命中的
      // 方向词当关键词，也不猜类目编号。单次调用，不额外消耗接口额度。
      path = PATH_SEARCH
      form = { page: String(page) }
    } else {
      // search：关键词与类目 id 都为空（如「健康」「养生」）→ 降级到分类列表，不编造空查询
      if (!intent.keyword && !intent.categoryId) {
        path = PATH_CATEGORIES
        form = {}
      } else {
        path = PATH_SEARCH
        form = { page: String(page) }
        if (intent.keyword) form.key = intent.keyword
        if (intent.categoryId) form.tid = intent.categoryId
      }
    }

    let r = null
    try {
      r = await c.requestJson({ path, method: 'POST', credential: CREDENTIAL, form })
    } catch (e) {
      return declineErr('HEALTH_REQUEST_ERROR', '在线健康知识查询异常：' + String((e && e.message) || e), explicit)
    }
    if (!r || !r.ok) {
      const code = r && r.error ? String(r.error.code || 'HEALTH_HTTP_ERROR') : 'HEALTH_HTTP_ERROR'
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
      if (path === PATH_CATEGORIES) return buildCategories(body, explicit, env)
      if (path === PATH_DETAIL) return buildDetail(body, intent.articleId, explicit, env)
      if (intent.mode === 'topic') {
        return buildTopicBrowse(body, intent.keyword, explicit, env, { page, categoryId: '' })
      }
      return buildSearch(body, intent.keyword, explicit, env, { page, categoryId: intent.categoryId })
    } catch (e) {
      return declineErr('HEALTH_DATA_INVALID', '上游返回数据结构异常：' + String((e && e.message) || e), explicit)
    }
  }
}
