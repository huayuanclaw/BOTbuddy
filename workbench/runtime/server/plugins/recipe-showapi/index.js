'use strict'
// 在线菜谱插件（文件夹插件标准入口，ShowAPI 菜谱大全 1164 三接入点）。
//
// 与本地 recipe 插件的关系：本地插件自带 5 道菜、全程不联网；本插件只是它的
// 「在线兜底」—— 本地未收录的菜名才轮到这里，命中与否都以上游真实返回为准。
//
// 官方口径：十万多条菜谱数据，可按分类或关键词检索，包含菜名、原料/配方及制作流程。
// 三个接入点各司其职（域名 / 鉴权 / 凭据完全一致，均由主程序按 manifest.network 注入）：
//   · /1164-4 菜谱查询-关键词：cpName + maxResults + page → datas[]（默认；菜名或分类词都可检索）
//   · /1164-2 菜谱分类：无参数 → 三级分类树（一级 → 二级 → 三级词），分类词可用于检索
//   · /1164-1 菜谱查询：id / cpName + maxResults + page → 单条详情（完整原料、步骤、提示）
//
// 契约：
//   run(input, ctx) → { ok:true, data:<recipe/v1 | recipe-categories/v1> } 或 { ok:false, error, data:{decline} }
//   claim(input, ctx) → boolean（QQ 入站消息认领，见 pluginRuntime.claimPlugin）
//   ctx.requestJson 由主程序按 manifest.network 注入，唯一可见的外部能力；
//   AppKey 主程序注入请求，插件永远拿不到明文。
//
// 不编造原则（上游字段与本地 recipe/v1 不是一一对应）：
//   · 上游没有烹饪时间 / 难度 / 份量 / 原料分类 ⇒ 逐项标「上游未提供」，不填 0 分钟、不猜份量；
//   · ylUnit 为空 ⇒ 「上游未标注用量」，绝不补「适量」；
//   · largeImg / smallImg / steps.imgUrl 文档明确「已无」⇒ image.source='none'，绝不编图源；
//   · 分类树的一级 / 二级 / 三级名称全部取自 /1164-2 的真实 key，插件不内置任何分类或菜谱；
//   · 0 命中 / 缺凭据 / 上游错误 ⇒ 原样逐字回，不发假菜谱、不放假分类。
//
// decline：裸菜名在 QQ 里属于「试探性查询」，未命中 / 未配置 / 上游失败时
//   data.decline=true，桥接层静默放行给 AI；显式说「菜谱 X」「X 怎么做」时
//   decline=false，如实把原因回给用户（用户在明确提问，不该被静默）。
//   分类 / 详情指令属于显式操作，失败一律 decline=false 如实回复。
const SCHEMA = 'recipe/v1'
const SCHEMA_CATEGORIES = 'recipe-categories/v1'
const API_PATH = '/1164-4'
const API_PATH_CATEGORY = '/1164-2'
const API_PATH_DETAIL = '/1164-1'
const CREDENTIAL = 'showapiAppKey'
const MAX_DISH_LEN = 40
const MAX_SUMMARY = 300
const MAX_MATCHES = 8
const PAGE_SIZE = 5
// 候选菜谱按钮：最多 6 个（2 行 × 3）——留出第 3 行给翻页钮。
// replyPaging.mergeKeyboard 在长内容分屏时只保留插件键盘前 3 行，再多就会被导航钮挤掉。
const MAX_BUTTON_DISHES = 6
// 分类浏览键盘（1164-2）：每页 9 颗功能钮（3 行）+ 1 行导航，QQ 硬上限 5×3。
// 一级分类按钮 data='菜谱分类 <一级>' → 展开该一级的二级；
// 二级分类按钮 data='菜谱 <二级>' → 走既有 1164-4 按分类词检索，交互口径不变。
const CATEGORY_PAGE_SIZE = 9
const CATEGORY_NAV = {
  back: { label: '🔙 返回分类', data: '菜谱分类' },
  home: { label: '🏠 主菜单', data: '帮助' }
}

// ── 随机取一道（定时推送 / 早报专用，2026-12-10 用户要求）─────────────
// 问题现场：早报勾「在线·菜谱」时把**分类词**当菜名发上游，1164-4 返回的是一条
// 「合集式」条目（cpName 就是那个分类词、只有 1 条原料、没有步骤）⇒ 推出去的正文是
// 「（上游未提供菜品简介）/ 食材 xx / 上游未提供制作步骤」，等于没给菜谱。
// 正确口径：分类词只用来**检索候选**，再从候选里随机挑**一道真实菜**，
// 挑中的条目若缺原料/步骤，用 1164-1 按 id 补全详情；全程仍以上游真实返回为准。
//
// 🚨 本插件不内置任何分类词 / 菜名（verify-plugin-recipe-upgrade 的 A4 会扫源码）：
//    随机模式必须由调用方传 category（早报由 showapiDaily 的模块元数据给），
//    没有分类词就如实报错，绝不拿一个写死的词去凑「在线内容」。
const RANDOM_PAGE_SIZE = 20   // 单次候选量（上游 maxResults 上限内取大值，扩大随机池）
const RANDOM_PAGE_MAX = 3     // 随机翻 1~3 页，避免天天同一批候选
const RANDOM_MAX_TRIES = 3    // 最多试 3 条候选（含按 id 补详情），防止把额度吃光

// 确定性随机：input.seed 存在 ⇒ 同一 seed 同一道菜（守卫生成可复现），
// 否则用 ctx.random（宿主可注入）或 Math.random，保证每天换菜。
function rngOf(input, ctx) {
  const seed = input && typeof input === 'object' ? Number(input.seed) : NaN
  if (Number.isFinite(seed)) {
    let a = Math.floor(Math.abs(seed)) % 4294967296
    return function () {
      a = (a + 0x6D2B79F5) % 4294967296
      let t = a
      t = Math.imul(t ^ (t >>> 15), t | 1)
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }
  if (ctx && typeof ctx.random === 'function') {
    return function () {
      const v = Number(ctx.random())
      return Number.isFinite(v) ? Math.min(0.999999, Math.max(0, v)) : Math.random()
    }
  }
  return Math.random
}

// 条目完整度：有步骤权重最高，其次原料条数。0 分 = 不可展示（只有菜名的空壳）。
function dishScore(x) {
  if (!x || !x.cpName) return 0
  const steps = Array.isArray(x.steps) ? x.steps.filter(s => s && s.content).length : 0
  const yl = Array.isArray(x.yl) ? x.yl.filter(s => s && s.ylName).length : 0
  return steps * 10 + yl
}

function shuffleFrom(arr, start) {
  const n = arr.length
  if (!n) return []
  const s = Math.min(n - 1, Math.max(0, Math.floor(start) % n))
  return arr.slice(s).concat(arr.slice(0, s))
}

function textOf(input) {
  if (typeof input === 'string') return input
  if (!input || typeof input !== 'object') return ''
  for (const k of ['dish', 'text', 'name', 'query', 'keyword']) {
    if (typeof input[k] === 'string' && input[k].trim()) return input[k]
  }
  return ''
}

// 与本地菜谱插件同一套规范化口径（菜名前缀 / 后缀都吃掉，但不改菜名本身）。
// 升级：额外吃掉翻页后缀「第N页 / page=N」，避免把翻页词当菜名发给上游。
function normalizeDish(input) {
  let s = textOf(input).trim().replace(/\s+/g, ' ').trim()
  s = s.replace(/^(菜谱|食谱|做法|查菜谱|查询菜谱|怎么做|如何做|做菜)\s*[:：,，]?\s*/, '').trim()
  s = s.replace(/(怎么做啊|怎么做|如何做|怎样做|咋做|的做法|做法|菜谱|食谱|怎么烧|怎么炒)[?？!！。\s]*$/, '').trim()
  s = s.replace(/(第\s*\d+\s*页|page\s*[=:]\s*\d+)/gi, '').trim()
  return s
}

function keyOf(s) {
  return String(s || '').replace(/\s+/g, '').toLowerCase()
}

// 显式提问：用户明确在要菜谱，此时失败必须如实回复，不能静默。
function isExplicit(input) {
  const s = textOf(input).trim()
  return /^(菜谱|食谱|查菜谱|查询菜谱|做法|怎么做|如何做|怎样做)\s*[:：,，]?\s*\S/.test(s) ||
    /(怎么做|如何做|怎样做|咋做|的做法|做法|菜谱|食谱|怎么烧|怎么炒)[?？!！。\s]*$/.test(s)
}

// 闲聊 / 命令 / 疑问句一律不认领：宁可少查一次，也绝不把「你好」「今天吃什么」
// 变成「未收录菜名」的插件回复。未命中还有 decline 二次兜底。
const STOP_WORDS = [
  '你好', '您好', '在吗', '谢谢', '多谢', '哈哈', '嘿嘿', '早安', '晚安', '早上好', '下午好',
  '什么', '怎么', '为什么', '谁', '哪里', '几点', '帮助', '菜单', '功能', '签到', '天气',
  '时间', '日期', '机器人', '打卡', '积分', '余额', '今天', '明天', '昨天', '可以', '不是',
  '没有', '测试', '收到', '好的', '是的', '好吃', '难吃', '喜欢', '讨厌', '想吃', '吃了',
  '吃吗', '来点', '随便', '推荐吗', '吗', '呢', '吧', '啊', '呀', '哦', '嗯'
]

// 祈使句 / 让机器人干活的指令也不是菜名：「帮我写一段代码」「查一下天气」。
// 只用多字词，避免误伤「发糕」「写意菜」这类含单字的真实菜名。
const IMPERATIVE_WORDS = [
  '帮我', '请帮', '请给', '给我', '查一下', '查查', '看看', '告诉', '生成', '翻译',
  '打开', '设置', '发送', '写一段', '写代码', '计算', '推荐一下', '有没有',
  '是不是', '多少', '来一份', '怎么查'
]

function looksLikeDish(s) {
  const dish = String(s || '')
  if (dish.length < 2 || dish.length > 20) return false
  if (!/^[\u4e00-\u9fa5a-zA-Z0-9·]+$/.test(dish)) return false
  if (!/[\u4e00-\u9fa5]/.test(dish)) return false
  if (/^\d+$/.test(dish)) return false
  if (IMPERATIVE_WORDS.some(w => dish.indexOf(w) >= 0)) return false
  return !STOP_WORDS.some(w => dish.indexOf(w) >= 0)
}

/**
 * QQ 入站消息认领：显式菜谱意图 或 「像菜名」的短文本。
 * 绝不联网、绝不做模糊编辑距离比对、绝不认领含口语词的句子。
 * 「菜谱分类 / 菜谱详情」属于显式菜谱意图，同样由本插件认领后分派到对应接入点。
 */
function claim(input) {
  const dish = normalizeDish(input)
  if (!dish || dish.length > MAX_DISH_LEN) return false
  if (isExplicit(input)) return true
  return looksLikeDish(dish)
}

// 统一的失败 envelope：裸菜名带 decline，显式提问不带。
function declineErr(code, message, explicit) {
  return {
    ok: false,
    error: { code, message },
    data: { decline: !explicit, available: [] }
  }
}

// 三种业务模式的唯一分派点：显式 mode（插件中心试运行）优先，其次按指令前缀。
// 未命中任何新模式时一律回落到默认的关键词检索，保证 QQ 里直接发菜名的旧行为不变。
function modeOf(input) {
  const raw = textOf(input).trim()
  const m = input && typeof input === 'object' ? input : {}
  if (m.mode === 'random' || /^菜谱\s*随机|^随机菜谱|^随机\s*菜谱|^换个菜谱|^今天吃什么/.test(raw)) {
    return { mode: 'random', raw }
  }
  if (m.mode === 'categories' || /^菜谱\s*分类|^菜谱大类|^分类浏览/.test(raw)) {
    return { mode: 'categories', raw }
  }
  if (m.mode === 'detail' || /^菜谱\s*详情|^菜谱\s*(id|编号)/i.test(raw)) {
    return { mode: 'detail', raw }
  }
  return { mode: 'dish', raw }
}

// 随机模式的分类词：显式 category > dish > 去掉「菜谱随机 / 换个菜谱」等前缀后的剩余词。
function randomCategoryOf(input) {
  const m = input && typeof input === 'object' ? input : {}
  const explicit = String(m.category || '').trim()
  if (explicit) return explicit
  const raw = textOf(input).trim()
  const rest = raw
    .replace(/^菜谱\s*随机|^随机菜谱|^随机\s*菜谱|^换个菜谱|^今天吃什么/, '')
    .replace(/(第\s*\d+\s*页|page\s*[=:]\s*\d+)/gi, '')
    .trim()
  return rest || normalizeDish({ text: raw })
}

function pageOf(input, raw) {
  const p = input && typeof input === 'object' ? Number(input.page) : 0
  if (Number.isInteger(p) && p >= 1 && p <= 100) return p
  const t = String(raw || '').match(/第\s*(\d+)\s*页|page\s*[=:]\s*(\d+)/i)
  if (t) {
    const n = Number(t[1] || t[2])
    if (n >= 1 && n <= 100) return n
  }
  return 1
}

// 新增模式专用的上游校验（默认检索分支保留自己的逐字校验，两者互不干扰）。
function parseUpstream(r, explicit) {
  if (!r || !r.ok) {
    const code = r && r.error ? String(r.error.code || 'SHOWAPI_HTTP_ERROR') : 'SHOWAPI_HTTP_ERROR'
    const msg = r && r.error ? String(r.error.message || '') : '外部请求未返回内容'
    return { error: declineErr(code, msg, explicit) }
  }
  const env = (r.data && typeof r.data === 'object') ? r.data : {}
  if (String(env.showapi_res_code || 0) !== '0') {
    return { error: declineErr('SHOWAPI_RES_CODE', 'ShowAPI 返回错误 ' + String(env.showapi_res_code) +
      '：' + String(env.showapi_res_error || '（上游未给出原因）'), explicit) }
  }
  const body = (env.showapi_res_body && typeof env.showapi_res_body === 'object') ? env.showapi_res_body : {}
  if (String(body.ret_code || '0') !== '0' || body.flag === false) {
    return { error: declineErr('SHOWAPI_BUSINESS', 'ShowAPI 业务未成功：' +
      String(body.msg || body.remark || '（上游未给出原因）'), explicit) }
  }
  return { env, body }
}

function tipLines(item) {
  const tip = String((item && item.tip) || '').trim()
  return tip ? [tip.slice(0, 500)] : []
}

function toResult(item, dish, picked, env, apiPath) {
  const pathUsed = apiPath || API_PATH
  const yl = Array.isArray(item.yl) ? item.yl : []
  const rawSteps = Array.isArray(item.steps) ? item.steps.slice() : []
  rawSteps.sort((a, b) => (Number(a && a.orderNum) || 0) - (Number(b && b.orderNum) || 0))
  // 2026-11-15 展示净化：上游没给用量 / 分类时留空即可，不再在 QQ 正文里
  // 逐条追加「上游未标注用量」「（上游未分类）」这类内部占位标注。
  // 结构化字段仍如实留空，绝不编造用量或分类去填空。
  const ingredients = yl.filter(x => x && x.ylName).map(x => ({
    name: String(x.ylName),
    amount: String((x.ylUnit == null ? '' : x.ylUnit)).trim(),
    // 官方 1164 的 yl[] 只有 ylName / ylUnit，没有分类字段；留空，不臆造字段去取。
    category: ''
  }))
  const steps = rawSteps.filter(x => x && x.content).map((x, i) => ({
    index: i + 1, title: '第 ' + (i + 1) + ' 步', detail: String(x.content), minutes: 0
  }))
  const des = String((item && item.des) || '')
  const summary = des.length > MAX_SUMMARY ? des.slice(0, MAX_SUMMARY) + '…（上游简介已截断）' : des
  const image = {
    source: 'none', asset: '', mime: '', dataUrl: '', alt: '',
    note: 'ShowAPI 菜谱大全文档标注 largeImg / smallImg / steps.imgUrl「已无」，本次结果不含图片；不编造图源'
  }
  const sources = [
    { type: 'remote-api', path: 'route.showapi.com' + pathUsed,
      note: '本次真实调用：关键词查询 cpName=' + dish + '，返回 ' +
        (Array.isArray(env.showapi_res_body && env.showapi_res_body.datas) ? env.showapi_res_body.datas.length : 0) +
        ' 条；命中方式 ' + (picked === 'exact' ? '菜名精确匹配' : '取上游第一条') },
    { type: 'remote-doc', path: 'www.showapi.com/apis/recipe-collection-1164',
      note: '接口字段口径来自官方文档；菜谱信息来源于网络，仅供参考' }
  ]
  const result = {
    schema: SCHEMA,
    dish: String(item.cpName || ''),
    aliases: [],
    summary,
    cookingTime: {
      prepMinutes: 0, cookMinutes: 0, totalMinutes: 0,
      label: '上游未提供烹饪时间'
    },
    difficulty: '上游未提供',
    servings: '上游未提供',
    ingredients,
    steps,
    tips: tipLines(item),
    image,
    sources
  }
  result.replyText = replyTextOf(result)
  return result
}

// 按钮标签：QQ 内联键盘按钮文字过长会被挤成两行/截断，这里按 9 个字收紧并补省略号。
// 只影响显示，点击行为由 data 决定（data 里带完整 id / 菜名，不截断）。
function buttonLabel(name) {
  const s = String(name == null ? '' : name).trim()
  if (!s) return '菜谱'
  return s.length > 9 ? s.slice(0, 9) + '…' : s
}

// 「本次还检索到」的可点按钮 + 上游结果翻页按钮（2026-11-16 用户要求）：
//   · 有检索到的其它菜品 ⇒ 每道菜一颗按钮，data='菜谱详情 <id>'，点击直接回该菜详情；
//   · 上游 allPages > 1 ⇒ 补「上一页 / 下一页」，data='菜谱 <原查询> 第N页'，点击重新检索。
// 行数硬上限 3 行：候选最多 2 行（6 个），翻页占第 3 行；分屏时加 2 行导航正好 5 行。
// 全部候选与分页信息都来自本次真实上游返回，0 条 / 只有 1 页时不生成空按钮。
function searchKeyboard(r) {
  const rows = []
  const cur = String((r && r.dish) || '')
  const list = (r && Array.isArray(r.matches)) ? r.matches : []
  const others = list
    .filter(m => m && m.id && String(m.name || '') !== cur)
    .slice(0, MAX_BUTTON_DISHES)
  const btns = others.map(m => ({ label: buttonLabel(m.name), data: '菜谱详情 ' + m.id }))
  for (let i = 0; i < btns.length; i += 3) rows.push(btns.slice(i, i + 3))

  const pg = (r && r.pagination) || {}
  const page = Number(pg.page) || 1
  const allPages = Number(pg.allPages) || 1
  const query = String((r && r.query) || cur || '').trim()
  const pager = []
  if (query && page > 1) {
    pager.push({ label: '⬅️ 上页菜品', data: '菜谱 ' + query + ' 第' + (page - 1) + '页' })
  }
  if (query && allPages > page) {
    pager.push({ label: '下页菜品 ➡️', data: '菜谱 ' + query + ' 第' + (page + 1) + '页' })
  }
  if (pager.length) rows.push(pager)
  return rows.slice(0, 3)
}

function replyTextOf(r) {
  // 只显示上游真正给了的元信息；「上游未提供」是内部占位，不进 QQ 正文。
  const meta = []
  if (r.cookingTime && r.cookingTime.label && r.cookingTime.label !== '上游未提供烹饪时间') {
    meta.push('⏱ ' + r.cookingTime.label)
  }
  if (r.difficulty && r.difficulty !== '上游未提供') meta.push('难度：' + r.difficulty)
  if (r.servings && r.servings !== '上游未提供') meta.push('份量：' + r.servings)
  const lines = [
    '**' + r.dish + '**',
    r.summary || '（上游未提供菜品简介）',
    ''
  ]
  if (meta.length) lines.push(meta.join(' ｜ '), '')
  lines.push('**食材**')
  if (!r.ingredients.length) lines.push('- 上游未提供原料清单')
  for (const i of r.ingredients) {
    let row = '- ' + i.name
    if (i.amount) row += ' ' + i.amount
    if (i.category) row += '（' + i.category + '）'
    lines.push(row)
  }
  lines.push('', '**步骤**')
  if (!r.steps.length) lines.push('- 上游未提供制作步骤')
  for (const s of r.steps) {
    lines.push(s.index + '. **' + s.title + '**')
    lines.push('   ' + s.detail)
  }
  if (r.tips.length) {
    lines.push('', '**小贴士**')
    for (const t of r.tips) lines.push('- ' + t)
  }
  // 检索元数据：主程序 pluginMessage.format 有 1800 字符硬截断，这里只列少量短字段，
  // 长文本一律不追加；完整候选列表在结构化 data.matches 里，同名菜品用编号区分。
  // 2026-11-16：候选菜品与翻页都已做成 QQ 内联按钮（见 searchKeyboard），
  // 正文提示同步改成「点按钮」，同时保留文字口令兜底（按钮失效时仍可手打）。
  if (r.matches && r.matches.length > 1) {
    // 候选条目与按钮严格同源同序：searchKeyboard 取「有 id 且不是当前菜」的前 MAX_BUTTON_DISHES 个。
    const others = r.matches
      .filter(m => m && String(m.name || '') !== r.dish)
      .slice(0, MAX_BUTTON_DISHES)
    const clickable = others.filter(m => m && m.id)
    lines.push('', '**本次还检索到**')
    if (clickable.length) {
      // 有按钮时正文只列菜名：24 位上游 id 属技术字段，点击已由按钮承载，正文不再暴露。
      for (const m of clickable) lines.push('- ' + m.name)
      lines.push('点下方按钮直接查看其它菜谱；也可发「菜谱详情 编号」手打查询')
    } else {
      for (const m of others) lines.push('- ' + m.name)
      lines.push('发「菜谱详情 编号」或更完整的菜名可查看其它菜谱')
    }
  }
  if (r.pagination && (r.pagination.allNum > 1 || r.pagination.allPages > 1)) {
    const canPage = (Number(r.pagination.allPages) || 1) > 1 && String(r.query || '').trim()
    lines.push('本次共 ' + r.pagination.allNum + ' 条，第 ' + r.pagination.page + '/' +
      r.pagination.allPages + ' 页' +
      (canPage
        ? '；点「下页菜品」按钮翻页，也可发「菜谱 ' + r.query + ' 第2页」'
        : ''))
  }
  lines.push('—— 内容来源于网络，仅供交流学习')
  return lines.join('\n')
}

// 把「十万多条」的真实检索结果附在结构化数据上：候选列表、分页、命中方式。
// 默认分支的字段与旧版逐字一致，这里只新增字段并重算 replyText。
function attachSearchMeta(result, list, body, dish, page) {
  const allNum = Number(body.allNum)
  const allPages = Number(body.allPage)
  const matches = list.filter(x => x && x.cpName).slice(0, MAX_MATCHES).map(x => ({
    name: String(x.cpName).slice(0, 30),
    id: String(x.id || ''),
    category: String(x.type || ''),
    ingredientCount: Array.isArray(x.yl) ? x.yl.length : 0,
    stepCount: Array.isArray(x.steps) ? x.steps.length : 0
  }))
  result.mode = 'dish'
  result.query = dish
  result.matchedBy = result.sources[0].note.indexOf('菜名精确匹配') >= 0 ? 'exact' : 'first'
  result.matches = matches
  result.pagination = {
    page,
    allPages: Number.isFinite(allPages) && allPages > 0 ? allPages : 1,
    allNum: Number.isFinite(allNum) ? allNum : list.length,
    maxResults: PAGE_SIZE
  }
  // 先算按钮再生成正文：replyTextOf 依据 keyboard 是否存在决定提示「点按钮」还是「发口令」。
  result.keyboard = searchKeyboard(result)
  result.replyText = replyTextOf(result)
  return result
}

// ── 1164-2：真实三级分类树 ────────────────────────────────
// 分类名全部来自上游 body 的 key；插件不内置任何分类，也不拿本地词表冒充上游结果。
function categoryGroups(body) {
  const groups = []
  for (const k of Object.keys(body || {})) {
    const v = body[k]
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue
    const subs = []
    for (const s of Object.keys(v)) {
      if (!Array.isArray(v[s])) continue
      subs.push({ name: s, items: v[s].filter(x => typeof x === 'string') })
    }
    groups.push({ name: k, subs })
  }
  return groups
}

// 分页解析：既认对象入参 page（插件中心试运行），也认整串口令尾部的「第N页」。
// 关键：页码必须从 focus 里剥掉，否则「菜谱分类 肉类 第2页」会被当成一级分类名去找，
// 上游匹配不到 → 假失败。focus 取自 m.category（显式传参）时本身不带页码。
function categoryPageOf(input, raw) {
  const m = input && typeof input === 'object' ? input : {}
  const p = Number(m.page)
  if (Number.isInteger(p) && p >= 1) return p
  const hit = String(raw || '').match(/第\s*(\d+)\s*页|page\s*[=:]\s*(\d+)/i)
  return hit ? Math.max(1, Number(hit[1] || hit[2]) || 1) : 1
}

function stripCategoryPage(raw) {
  return String(raw || '')
    .replace(/(第\s*\d+\s*页|page\s*[=:]\s*\d+)/gi, '')
    .replace(/\s+/g, ' ').trim()
}

function categoryPagerData(focus, page) {
  return '菜谱分类' + (focus ? ' ' + focus : '') + ' 第' + page + '页'
}

// 分页条目的唯一真源：正文与键盘必须取同一份 names / totalPages，
// 否则会出现「文字列了 15 个二级、按钮只给 9 颗」这种层级对不上的情况。
function categoryPager(groups, focus) {
  const g = focus ? (groups || []).find(x => x.name === focus) : null
  const names = focus ? (g ? g.subs.map(s => s.name) : []) : (groups || []).map(x => x.name)
  return { names, totalPages: Math.max(1, Math.ceil(names.length / CATEGORY_PAGE_SIZE)) }
}

// 一级/二级统一按 3 列排版：一级钮 → 展开对应二级；二级钮 → 按词检索菜谱。
// 导航行固定压底（🔙 返回分类 / 上下页 / 🏠 主菜单），最多 3 颗，避免第 6 行。
function categoryKeyboard(groups, focus, page) {
  const { names, totalPages } = categoryPager(groups, focus)
  const cur = Math.min(Math.max(1, Number(page) || 1), totalPages)
  const rows = []
  const slice = names.slice((cur - 1) * CATEGORY_PAGE_SIZE, cur * CATEGORY_PAGE_SIZE)
  for (let i = 0; i < slice.length; i += 3) {
    rows.push(slice.slice(i, i + 3).map(name => ({
      label: name,
      data: focus ? '菜谱 ' + name : '菜谱分类 ' + name
    })))
  }
  const nav = []
  if (focus) nav.push(CATEGORY_NAV.back)
  if (totalPages > 1 && cur > 1) {
    nav.push({ label: '⬅️ 上页', data: categoryPagerData(focus, cur - 1) })
  }
  if (totalPages > 1 && cur < totalPages) {
    nav.push({ label: '➡️ 下页', data: categoryPagerData(focus, cur + 1) })
  }
  nav.push(CATEGORY_NAV.home)
  if (nav.length) rows.push(nav.slice(0, 3))
  return rows.slice(0, 5)
}

function categoryReplyText(groups, focus, page) {
  const lines = ['**菜谱分类（ShowAPI 1164-2 真实分类树）**', '']
  const g = focus ? groups.find(x => x.name === focus) : null
  const { names, totalPages } = categoryPager(groups, focus)
  const cur = Math.min(Math.max(1, Number(page) || 1), totalPages)
  const pg = totalPages > 1 ? '（第 ' + cur + '/' + totalPages + ' 页）' : ''
  if (focus) {
    // 二级页：面包屑写清「一级 › 二级」，页码与键盘同步，不会文字列全 15 项却只给 9 颗钮。
    lines.push('上游本次返回 ' + groups.length + ' 个一级分类，以下展开「' + focus + '」' + pg + '。')
    lines.push('该一级分类下共 ' + names.length +
      ' 个二级分类，点下方二级按钮按词检索菜谱；点「🔙 返回分类」回一级列表。', '')
    const subs = g ? g.subs.slice((cur - 1) * CATEGORY_PAGE_SIZE, cur * CATEGORY_PAGE_SIZE) : []
    for (const s of subs) {
      const sample = s.items.slice(0, 5).join(' / ') || '（上游未提供三级词）'
      lines.push('- ' + s.name + '：' + sample +
        (s.items.length > 5 ? ' …（共 ' + s.items.length + ' 个）' : ''))
    }
    lines.push('')
  } else {
    lines.push('上游本次返回 ' + groups.length + ' 个一级分类' + pg +
      '（点下方一级分类按钮查看对应二级分类；也可发「菜谱分类 <一级分类>」展开）。', '')
    const slice = groups.slice((cur - 1) * CATEGORY_PAGE_SIZE, cur * CATEGORY_PAGE_SIZE)
    for (const x of slice) {
      lines.push('- ' + x.name + '（' + x.subs.length + ' 个二级分类）')
    }
    lines.push('')
  }
  lines.push('用法：发「菜谱 <分类词>」按分类检索菜谱，或直接发任意菜名关键词；发「菜谱详情 编号」看完整做法。')
  lines.push('分类与菜谱均来自真实查询，信息来源于网络，仅供交流学习。')
  return lines.join('\n')
}

async function runCategories(input, ctx) {
  const c = ctx || {}
  const raw = textOf(input).trim()
  const m = input && typeof input === 'object' ? input : {}
  const page = categoryPageOf(input, raw)
  const focus = String(m.category || '').trim() ||
    stripCategoryPage(raw.replace(/^菜谱\s*分类|^菜谱大类|^分类浏览/, ''))
  if (typeof c.requestJson !== 'function') {
    return declineErr('HTTP_NOT_AVAILABLE', '主程序未提供受控 HTTP 通道，在线查询不可用（插件不能自行联网）', true)
  }
  let r = null
  try {
    r = await c.requestJson({ path: API_PATH_CATEGORY, method: 'POST', credential: CREDENTIAL, form: {} })
  } catch (e) {
    return declineErr('SHOWAPI_REQUEST_ERROR', '在线查询异常：' + String((e && e.message) || e), true)
  }
  const parsed = parseUpstream(r, true)
  if (parsed.error) return parsed.error
  const groups = categoryGroups(parsed.body)
  if (!groups.length) {
    return declineErr('SHOWAPI_CATEGORY_EMPTY', 'ShowAPI 菜谱分类接口本次未返回任何分类（上游返回 0 个一级分类）', true)
  }
  if (focus && !groups.some(g => g.name === focus)) {
    return declineErr('SHOWAPI_CATEGORY_NOT_FOUND', '上游分类树中没有「' + focus + '」这个一级分类；发「菜谱分类」查看真实分类列表', true)
  }
  const { totalPages } = categoryPager(groups, focus)
  const data = {
    schema: SCHEMA_CATEGORIES,
    mode: 'categories',
    focus: focus || '',
    groupCount: groups.length,
    groups,
    page: Math.min(Math.max(1, page), totalPages),
    pageCount: totalPages,
    keyboard: categoryKeyboard(groups, focus, page),
    replyText: categoryReplyText(groups, focus, page),
    sources: [
      { type: 'remote-api', path: 'route.showapi.com' + API_PATH_CATEGORY,
        note: '本次真实调用：菜谱分类，无请求参数；返回 ' + groups.length + ' 个一级分类' },
      { type: 'remote-doc', path: 'www.showapi.com/apis/recipe-collection-category-1164-2',
        note: '三级分类结构口径来自官方文档；分类词可用于 1164-4 关键词检索' }
    ]
  }
  c.log && c.log('info', '菜谱分类真查：' + groups.length + ' 个一级分类')
  return { ok: true, data }
}

// ── 1164-1：按菜谱 id / 菜名查完整详情 ─────────────────────
async function runDetail(input, ctx) {
  const c = ctx || {}
  const raw = textOf(input).trim()
  const m = input && typeof input === 'object' ? input : {}
  let id = String(m.id || '').trim()
  let name = String(m.dishName || '').trim()
  if (!id) {
    const rest = raw.replace(/^菜谱\s*详情|^菜谱\s*(id|编号)\s*/i, '').trim()
    if (/^[0-9a-f]{16,}$/i.test(rest)) id = rest
    // 对象入参的 dishName 不能被空 rest 覆盖：插件中心试运行可显式传 { mode:'detail', dishName }。
    else name = rest || name || normalizeDish({ text: raw })
  }
  const form = id
    ? { id, maxResults: '5', page: '1' }
    : { cpName: name, maxResults: '5', page: '1' }
  if (!id && !form.cpName) {
    return declineErr('SHOWAPI_INPUT_EMPTY', '请输入菜谱 id 或菜名，例如「菜谱详情 5c3dfddfe9b6cc65afc9427e」', true)
  }
  if (typeof c.requestJson !== 'function') {
    return declineErr('HTTP_NOT_AVAILABLE', '主程序未提供受控 HTTP 通道，在线查询不可用（插件不能自行联网）', true)
  }
  let r = null
  try {
    r = await c.requestJson({ path: API_PATH_DETAIL, method: 'POST', credential: CREDENTIAL, form })
  } catch (e) {
    return declineErr('SHOWAPI_REQUEST_ERROR', '在线查询异常：' + String((e && e.message) || e), true)
  }
  const parsed = parseUpstream(r, true)
  if (parsed.error) return parsed.error
  const list = Array.isArray(parsed.body.datas) ? parsed.body.datas : []
  if (!list.length) {
    return declineErr('SHOWAPI_DETAIL_NOT_FOUND', 'ShowAPI 菜谱查询（1164-1）未返回「' +
      (id || form.cpName) + '」的详情（上游返回 0 条）', true)
  }
  const item = list.find(x => x && x.cpName) || null
  if (!item) {
    return declineErr('SHOWAPI_DATA_INVALID', '上游返回的菜谱条目缺少菜名字段，无法展示', true)
  }
  const result = toResult(item, id || form.cpName, 'exact', parsed.env, API_PATH_DETAIL)
  result.mode = 'detail'
  result.query = id || form.cpName
  result.sources[0].note = '本次真实调用：菜谱详情查询 ' +
    (id ? 'id=' + id : 'cpName=' + form.cpName) + '，返回 ' + list.length + ' 条；命中方式 菜名精确匹配'
  // 详情页给一颗「返回列表」：点它按菜名重新检索，回到带候选按钮的那一屏（闭环，不用手打口令）。
  if (result.dish) {
    result.keyboard = [[{ label: '🔙 返回列表', data: '菜谱 ' + result.dish }]]
  }
  result.replyText = replyTextOf(result).replace(
    '—— 内容来源于网络，仅供交流学习',
    '—— 内容来源于网络（菜谱详情），仅供交流学习')
  c.log && c.log('info', '菜谱详情真查：' + result.dish)
  return { ok: true, data: result }
}

// ── 随机一道菜（定时推送 / 早报）────────────────────────
// 早报正文有硬约束：pluginMessage / 早报渲染对在线插件只取前 8 行、每行 160 字。
// 完整 replyText（含「本次还检索到」「共 N 条」）会被截断成半截，所以随机模式走紧凑版：
// 菜名 + 一句简介 + 食材一行 + 前 3 步，正好塞进 8 行，且不带候选/翻页噪声。
function clipText(s, n) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n) + '…' : t
}

function replyTextCompact(r) {
  const lines = ['**' + String(r.dish || '今日菜谱') + '**']
  const sum = String(r.summary || '').trim()
  if (sum) lines.push(clipText(sum, 90))
  const ing = (r.ingredients || []).map(i => i.name + (i.amount ? ' ' + i.amount : '')).join('、')
  lines.push('**食材** ' + (ing ? clipText(ing, 80) : '上游未提供原料清单'))
  if (r.steps && r.steps.length) {
    lines.push('**步骤**')
    for (const s of r.steps.slice(0, 3)) lines.push(clipText(s.index + '. ' + s.detail, 80))
    if (r.steps.length > 3) lines.push('…共 ' + r.steps.length + ' 步，发「菜谱 ' + r.dish + '」看完整做法')
  } else {
    lines.push('**步骤** 上游未提供制作步骤')
  }
  return lines.join('\n')
}

// 1164-1 按 id 补详情：随机挑中的条目常常只有菜名/少量原料，步骤要单独取。
// 失败不抛：返回 null，由调用方继续试下一条候选（绝不拿空壳当结果）。
async function detailById(c, id) {
  if (!id || typeof c.requestJson !== 'function') return null
  try {
    const r = await c.requestJson({
      path: API_PATH_DETAIL, method: 'POST', credential: CREDENTIAL,
      form: { id: String(id), maxResults: '5', page: '1' }
    })
    const parsed = parseUpstream(r, true)
    if (parsed.error) return null
    const list = Array.isArray(parsed.body.datas) ? parsed.body.datas : []
    return list.find(x => x && String(x.id || '') === String(id)) || list.find(x => x && x.cpName) || null
  } catch (e) { return null }
}

async function runRandom(input, ctx) {
  const c = ctx || {}
  const m = input && typeof input === 'object' ? input : {}
  const category = randomCategoryOf(input)
  if (!category) {
    return declineErr('SHOWAPI_INPUT_EMPTY', '随机菜谱需要指定分类词，例如「菜谱随机 <分类词>」；分类词可发「菜谱分类」查看', true)
  }
  if (typeof c.requestJson !== 'function') {
    return declineErr('HTTP_NOT_AVAILABLE', '主程序未提供受控 HTTP 通道，在线查询不可用（插件不能自行联网）', true)
  }
  const rnd = rngOf(input, c)
  const page = 1 + Math.floor(rnd() * RANDOM_PAGE_MAX)
  const fetchPage = async function (p) {
    const r = await c.requestJson({
      path: API_PATH, method: 'POST', credential: CREDENTIAL,
      form: { cpName: category, maxResults: String(RANDOM_PAGE_SIZE), page: String(p) }
    })
    const parsed = parseUpstream(r, true)
    if (parsed.error) return parsed
    return {
      list: Array.isArray(parsed.body.datas) ? parsed.body.datas : [],
      body: parsed.body, env: parsed.env
    }
  }
  let got = null
  try {
    got = await fetchPage(page)
  } catch (e) {
    return declineErr('SHOWAPI_REQUEST_ERROR', '在线查询异常：' + String((e && e.message) || e), true)
  }
  if (got.error) return got.error
  // 随机页越界（上游没有第 N 页）⇒ 回落到第 1 页，不把「翻过头」当成「没这道菜」。
  if (!got.list.length && page > 1) {
    try { got = await fetchPage(1) } catch (e) {
      return declineErr('SHOWAPI_REQUEST_ERROR', '在线查询异常：' + String((e && e.message) || e), true)
    }
    if (got.error) return got.error
  }
  const list = got.list
  if (!list.length) {
    return declineErr('SHOWAPI_NOT_FOUND', 'ShowAPI 菜谱大全在「' + category + '」下本次返回 0 条（上游无结果）', true)
  }
  // 候选池：真实菜名 + 有原料/步骤；菜名等于分类词的「合集条目」直接剔除
  // （现场就是它：cpName 就是分类词、1 条原料、0 步骤）。
  const named = list.filter(x => x && x.cpName && keyOf(x.cpName) !== keyOf(category))
  const pool = named.filter(x => dishScore(x) > 0)
  const cands = pool.length ? pool : named
  if (!cands.length) {
    return declineErr('SHOWAPI_DATA_INVALID', '上游「' + category + '」结果里没有可展示的具体菜名（返回 ' +
      list.length + ' 条，均为分类/空壳条目），未编造菜谱', true)
  }
  const order = shuffleFrom(cands, Math.floor(rnd() * cands.length)).slice(0, RANDOM_MAX_TRIES)
  let item = null
  let tried = 0
  let detailCalls = 0
  for (const cand of order) {
    tried++
    let cur = cand
    const steps = Array.isArray(cur.steps) ? cur.steps.filter(s => s && s.content).length : 0
    if (!steps && cur.id) {
      const d = await detailById(c, String(cur.id))
      detailCalls++
      if (d) cur = d
    }
    if (dishScore(cur) > 0) { item = cur; break }
  }
  if (!item) {
    return declineErr('SHOWAPI_NO_DETAIL', '上游「' + category + '」候选里没有带原料/步骤的完整菜谱（试了 ' +
      tried + ' 条，含 ' + detailCalls + ' 次详情查询），未编造内容', true)
  }
  const result = toResult(item, category, 'random', got.env, API_PATH)
  result.mode = 'random'
  result.query = category
  result.category = category
  result.pick = { category, page, candidates: cands.length, tried, detailCalls }
  result.sources[0].note = '本次真实调用：按「' + category + '」检索（第 ' + page + ' 页，maxResults=' +
    RANDOM_PAGE_SIZE + '，候选 ' + cands.length + ' 条），随机取中「' + result.dish + '」' +
    (detailCalls ? '，并用 1164-1 按 id 补全详情' : '')
  // QQ 侧给「换一道」：点一下换一条（同一分类重随机），闭环不用手打。
  result.keyboard = [[
    { label: '🔁 换一道', data: '菜谱随机 ' + category },
    { label: '🔙 返回列表', data: '菜谱 ' + result.dish }
  ]]
  result.replyText = replyTextCompact(result)
  if (!m.compact) {
    // QQ 单聊/群里可以看完整版；早报/推送传 compact:true 走紧凑版（8 行内）。
    result.replyText = replyTextOf(result)
  }
  c.log && c.log('info', '随机菜谱：' + result.dish + '（分类 ' + category + '，第 ' + page + ' 页）')
  return { ok: true, data: result }
}


module.exports = {
  claim, normalizeDish, isExplicit, looksLikeDish, toResult, replyTextOf,
  replyTextCompact, runRandom, detailById, rngOf, dishScore, randomCategoryOf,
  modeOf, pageOf, categoryGroups, categoryReplyText, runCategories, runDetail,
  categoryPageOf, stripCategoryPage, categoryPagerData, categoryPager, categoryKeyboard,
  searchKeyboard, buttonLabel, attachSearchMeta,
  SCHEMA, SCHEMA_CATEGORIES, API_PATH, API_PATH_CATEGORY, API_PATH_DETAIL,
  CREDENTIAL, MAX_DISH_LEN, MAX_BUTTON_DISHES, PAGE_SIZE, STOP_WORDS,
  RANDOM_PAGE_SIZE, RANDOM_PAGE_MAX, RANDOM_MAX_TRIES,
  async run(input, ctx) {
    const picked = modeOf(input)
    if (picked.mode === 'random') return runRandom(input, ctx)
    if (picked.mode === 'categories') return runCategories(input, ctx)
    if (picked.mode === 'detail') return runDetail(input, ctx)

    const explicit = isExplicit(input)
    const dish = normalizeDish(input)
    if (!dish) return declineErr('SHOWAPI_INPUT_EMPTY', '请输入菜名，例如「红烧肉」或「菜谱 佛跳墙」', explicit)
    if (dish.length > MAX_DISH_LEN) {
      return declineErr('SHOWAPI_INPUT_TOO_LONG', '菜名不能超过 ' + MAX_DISH_LEN + ' 个字符', explicit)
    }
    const c = ctx || {}
    if (typeof c.requestJson !== 'function') {
      return declineErr('HTTP_NOT_AVAILABLE', '主程序未提供受控 HTTP 通道，在线查询不可用（插件不能自行联网）', explicit)
    }
    const page = pageOf(input, picked.raw)

    let r = null
    try {
      r = await c.requestJson({
        path: API_PATH, method: 'POST', credential: CREDENTIAL,
        form: { cpName: dish, maxResults: String(PAGE_SIZE), page: String(page) }
      })
    } catch (e) {
      return declineErr('SHOWAPI_REQUEST_ERROR', '在线查询异常：' + String((e && e.message) || e), explicit)
    }
    if (!r || !r.ok) {
      const code = r && r.error ? String(r.error.code || 'SHOWAPI_HTTP_ERROR') : 'SHOWAPI_HTTP_ERROR'
      const msg = r && r.error ? String(r.error.message || '') : '外部请求未返回内容'
      return declineErr(code, msg, explicit)
    }

    const env = (r.data && typeof r.data === 'object') ? r.data : {}
    if (Number(env.showapi_res_code) !== 0) {
      return declineErr('SHOWAPI_RES_CODE', 'ShowAPI 返回错误 ' + String(env.showapi_res_code) + '：' +
        String(env.showapi_res_error || '（上游未给出原因）'), explicit)
    }
    const body = (env.showapi_res_body && typeof env.showapi_res_body === 'object') ? env.showapi_res_body : {}
    if (String(body.ret_code || '0') !== '0' || body.flag === false) {
      return declineErr('SHOWAPI_BUSINESS', 'ShowAPI 业务未成功：' +
        String(body.msg || body.remark || '（上游未给出原因）'), explicit)
    }
    const list = Array.isArray(body.datas) ? body.datas : []
    if (!list.length) {
      return declineErr('SHOWAPI_NOT_FOUND', 'ShowAPI 菜谱大全未收录「' + dish + '」（上游返回 0 条）', explicit)
    }
    let item = list.find(x => x && keyOf(x.cpName) === keyOf(dish)) || null
    let pickedBy = 'exact'
    if (!item) {
      item = list.find(x => x && x.cpName) || null
      pickedBy = 'first'
    }
    if (!item) {
      return declineErr('SHOWAPI_DATA_INVALID', '上游返回的菜谱条目缺少菜名字段，无法展示', explicit)
    }
    const result = toResult(item, dish, pickedBy, env)
    attachSearchMeta(result, list, body, dish, page)
    // 早报/推送场景传 compact:true ⇒ 8 行内的紧凑版（早报渲染只取前 8 行）。
    if (input && typeof input === 'object' && input.compact) result.replyText = replyTextCompact(result)
    c.log && c.log('info', '在线菜谱命中：' + result.dish + '（' + pickedBy + '）')
    return { ok: true, data: result }
  }
}
