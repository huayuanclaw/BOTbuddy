'use strict'
// 在线诗词插件（文件夹插件标准入口，ShowAPI 唐诗宋词元曲 1620）。
//
// 与 recipe-showapi / news-showapi / health-showapi / dream-showapi / disease-showapi /
// hotsearch-showapi 共用同一份 showapiAppKey 凭据：ShowAPI 对 1620 与 1164 / 109 / 90 /
// 1601 / 546 / 3628 的鉴权完全一致——都是 query 参数 appKey，无需 appSecret / 签名。
// 因此「第三方 API Keys / 在线数据源」里填一次 AppKey，十五者都能用（填一次即可十五用）。
//
// 官方产品说明（1620 三个接入点页逐字核实 2026-11-10）：
//   「本API提供集成唐诗、宋词、元曲等古典诗词的查询服务，汇集众多诗人作品，助您便捷探索中国古典文学精髓。」
//   · /1620-3「提供查询朝代列表的API接口，可检索如宋代、唐代、南北朝等朝代的诗词信息。」无表单参数。
//   · /1620-4「这是一个诗词查询API的接口，可根据朝代ID或诗人名称检索诗人信息。」参数 dynastyId / poet / page。
//   · /1620-5「提供诗词查询接口，通过诗人ID获取对应的诗词集合。」参数 poetId / title / page，
//            官方明确「诗词名称（不支持模糊查询）」。
//   三者均为 query 参数 appKey，未声明「不得用于终端展示」类限制。
//
// 接入点（OpenAPI 3.0 逐字核实）：
//   /1620-3  查询朝代列表（无参数）          → showapi_res_body{ ret_code, remark, dynastyInfo:[{dynasty, dynastyId}] }
//   /1620-4  人名或朝代查询诗人（dynastyId / poet / page）
//                                             → showapi_res_body{ ret_code, remark, poetInfo:[{poet, poetId, dynasty, dynastyId, biography}], allPages, currentPage, allNum, maxResult }
//   /1620-5  名称查询诗词列表（poetId / title / page）
//                                             → showapi_res_body{ ret_code, remark, poemInfo:[{title, dynasty, dynastyId, poemId, poetId, poet, note, contentlist:[{original, translation, annotation}]}], allPages, currentPage, allNum, maxResult }
//
// 路由：scanPlugins 按目录名 .sort() 升序遍历，poetry-showapi（p）排在 news-showapi（n）
//   之后、recipe-showapi（r）之前。本插件只认「朝代 / 诗人 / 诗词名」显式意图，绝不认领
//   闲聊 / 新闻 / 菜谱 / 疾病 / 解梦 / 热搜；claim 与 news（新闻）/ recipe（菜名）等互不抢认领。
//
// 模式分派（claim 只认显式诗词意图，run 再细分为 poem / poet / dynasty / overview）：
//   poem     已知诗名词 / `查诗 <任意诗名>` → /1620-5（title=诗名）
//   poet     已知诗人名 / `找诗人 <任意人名>` → /1620-4（poet=人名）→ 取 poetId 再调 /1620-5（poetId）补全其诗词
//   dynasty  「朝代+体裁」/ `朝代 <任意朝代>` → /1620-3 取朝代列表匹配 dynastyId → 再调 /1620-4（dynastyId）列该朝诗人
//   overview 仅含「诗词/古诗」等泛词 / `诗词总览` → /1620-3 列出可查朝代作为引导
//
// 2026-11-10 升级（二级菜单 + 任意关键词 + 真分页 + 字段不丢）：
//   · 一级菜单「📜 唐诗宋词」不再直接发固定示例「静夜思」，改为进同名二级菜单；
//     三个 enter:false 前缀让用户输入**任意**诗名 / 诗人 / 朝代，不再受内置词表限制。
//   · 指令前缀刻意不用「唐诗宋词 」：replyCatalog._categoryCmd() 会退化首词，
//     「唐诗宋词 静夜思」只会再次打开二级菜单；用 `查诗 ` / `找诗人 ` / `朝代 ` 才真落到插件链。
//   · 官方 /1620-4 / /1620-5 均返回 allPages / currentPage / allNum / maxResult 且支持 page 参数，
//     本插件以前写死 page:'1' 并把四个字段全丢了；现在接上 `第N页` / `page=N` 真分页并如实回显。
//   · 官方 /1620-5 示例含 note 字段（如「辞赋精选，高中文言文…」），以前 mapPoem 直接丢弃；
//     现在原样保留到 poems[].note 并在回复里展示，上游没给就不展示、绝不编造。
//   · 长篇古文（原文 + 译文 + 注释）会超过 QQ 单条 1800 字符上限，直接从尾部截断会切掉免责声明；
//     改为只截中间正文、末尾三行（分页 / 空行 / 来源 + 免责声明）原样保留，并如实标注「已截取」。
//
// 契约：
//   run(input, ctx) → { ok:true, data:<poetry/v1> } 或 { ok:false, error, data:{decline} }
//   claim(input, ctx) → boolean（QQ 入站消息认领，见 pluginRuntime.claimPlugin）
//   ctx.requestJson 由主程序按 manifest.network 注入，唯一可见的外部能力；
//   AppKey 主程序注入请求，插件永远拿不到明文。
//
// 不编造原则（上游字段逐字映射）：
//   · 上游字段缺失 → 逐项标「上游未提供」；
//   · 0 命中 / 缺凭据 / 上游错误 → 原样逐字回，不编演示诗词；
//   · 内容声明：诗词来自 ShowAPI 古典文学数据库，仅供学习赏析，引用 / 商用请自行核实版权。
//
// decline：诗词是显式意图（claim 只认诗词关键词），失败时 decline=false，如实把原因回给用户；
//   绝不静默放行把闲聊变成「插件查询失败」。

const SCHEMA = 'poetry/v1'
const PATH_DYNASTIES = '/1620-3' // 查询朝代列表（无参数）
const PATH_POETS = '/1620-4'     // 人名或朝代查询诗人
const PATH_POEMS = '/1620-5'     // 名称查询诗词列表
const CREDENTIAL = 'showapiAppKey'
const MAX_LEN = 40
const MAX_REPLY_CHARS = 1800
const DISCLAIMER = '诗词内容来源于网络公开资料（唐诗宋词元曲），仅供学习、鉴赏与传统文化交流使用；如有引用或商用需求请自行核实版权与出处。'

// 二级菜单的显式指令前缀（唯一作用是告诉插件用户要查什么，不是内置诗词数据）。
// 真实朝代 / 诗人 / 诗名一律由上游 1620 三个接入点返回，本插件不内置任何诗词内容。
const CMD_POEM = ['查诗', '诗名']
const CMD_POET = ['找诗人', '诗人']
const CMD_DYN = ['朝代']
const CMD_OVERVIEW = ['诗词总览', '朝代总览']
const PAGE_RE_G = /(第\s*\d+\s*页|page\s*=\s*\d+)/gi

// 著名诗人（用于 claim / parseIntent 的人名认领，命中即视为诗词意图）。
const POETS = [
  '李白', '杜甫', '苏轼', '辛弃疾', '白居易', '王维', '李商隐', '杜牧', '李清照', '柳永',
  '陆游', '陶渊明', '屈原', '纳兰性德', '孟浩然', '王昌龄', '岑参', '高适', '王之涣', '贺知章',
  '刘禹锡', '韩愈', '柳宗元', '欧阳修', '王安石', '黄庭坚', '范仲淹', '晏殊', '秦观', '周邦彦',
  '姜夔', '文天祥', '龚自珍', '李煜', '曹操', '曹植', '王勃', '陈子昂', '张九龄', '元稹',
  '李贺', '温庭筠', '韦庄', '李璟', '晏几道', '张先', '曾巩', '苏洵', '苏辙', '司马光',
  '岳飞', '杨万里', '范成大', '朱熹', '蒋捷', '张炎', '元好问', '马致远', '张养浩', '关汉卿',
  '白朴', '郑光祖', '乔吉', '张可久', '王实甫', '汤显祖', '唐寅', '高启', '仓央嘉措'
]

// 著名诗词标题（用于 claim / parseIntent 的诗词名认领）。
const POEMS = [
  '静夜思', '将进酒', '望庐山瀑布', '赠汪伦', '黄鹤楼送孟浩然之广陵', '早发白帝城', '春晓', '登鹳雀楼',
  '凉州词', '出塞', '芙蓉楼送辛渐', '鹿柴', '九月九日忆山东兄弟', '渭城曲', '山居秋暝', '使至塞上',
  '送元二使安西', '春夜喜雨', '望岳', '闻官军收河南河北', '蜀相', '水调歌头', '念奴娇赤壁怀古',
  '江城子密州出猎', '定风波', '声声慢', '如梦令', '一剪梅', '醉花阴', '武陵春', '渔家傲', '满江红',
  '钗头凤', '卜算子咏梅', '青玉案元夕', '永遇乐京口北固亭怀古', '破阵子', '西江月', '虞美人', '相见欢',
  '浪淘沙', '天净沙秋思', '山坡羊潼关怀古', '沁园春雪', '木兰诗', '敕勒歌', '长歌行', '七步诗', '观沧海',
  '归园田居', '春江花月夜', '滕王阁序', '琵琶行', '长恨歌', '卖炭翁', '茅屋为秋风所破歌', '兵车行',
  '石壕吏', '前赤壁赋', '岳阳楼记', '爱莲说', '陋室铭', '醉翁亭记', '桃花源记'
]

// 完整朝代名（用于认领「唐代 / 宋代 / 元代」等裸朝代词，无需带体裁后缀）。
// 官方 /1620-3 返回示例含「两汉」「未知」，两者逐字补入；词表只用于判断「是否诗词意图」，
// 真正的 dynastyId 永远来自 /1620-3 上游返回的 dynastyInfo，绝不用本地词表推算。
const DYNASTY_NAMES = [
  '唐代', '宋代', '元代', '清代', '明代', '魏晋', '南北朝', '五代', '金朝', '隋代', '先秦', '近代', '现代',
  '两汉', '未知'
]

// 泛诗词表面词（claim 只用，run 里若只命中这些且无具体实体则走 overview）。
const POETRY_WORDS = [
  '唐诗', '宋词', '元曲', '古诗', '诗词', '诗句', '背一首', '朗诵', '背诵', '吟诵',
  '咏', '诗作', '词作', '读首诗', '来一首诗', '读首词', '唐诗宋词', '古典诗词'
]

function textOf(input) {
  if (typeof input === 'string') return input
  if (!input || typeof input !== 'object') return ''
  for (const k of ['query', 'text', 'keyword', 'name', 'input', 'q', 'dish']) {
    if (typeof input[k] === 'string' && input[k].trim()) return input[k]
  }
  return ''
}

function normDyn(s) { return String(s || '').replace(/[代朝国]/g, '') }

function matchDynasty(list, kw) {
  const target = normDyn(kw)
  if (!target) return null
  let hit = list.find(d => normDyn(d.dynasty) === target)
  if (hit) return hit
  hit = list.find(d => normDyn(d.dynasty).indexOf(target) === 0)
  if (hit) return hit
  hit = list.find(d => normDyn(d.dynasty).indexOf(target) >= 0)
  return hit || null
}

// 页码唯一来源：用户指令里的「第N页 / page=N」或对象入参 page；未指定回 1，
// 越界（<1 / >999 / 非数字）如实回 1，绝不编造页码。官方 1620-4 / 1620-5 均支持 page。
function pageOf(input, raw) {
  const t = String(raw || '')
  const m = t.match(/第\s*(\d+)\s*页/i) || t.match(/page\s*=\s*(\d+)/i)
  let n = m ? Number(m[1]) : (input && typeof input === 'object' && input.page != null ? Number(input.page) : 1)
  if (!Number.isFinite(n) || n < 1 || n > 999) n = 1
  return String(Math.floor(n))
}

// 关键词清理：只去书名号 / 首尾标点 / 翻页后缀，绝不改写诗名本体
// （旧版把「牙掉了」削成「牙掉」的教训：不要做侵入式后缀剥离）。
function cleanKeyword(t) {
  return String(t || '')
    .replace(PAGE_RE_G, ' ')
    .replace(/[《》〈〉]/g, '')
    .replace(/[\s，。！？、,.!?；;：:]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

// 二级菜单显式指令：命中前缀即精准分派，keyword 取用户输入的任意词，
// 不再要求它出现在内置 POEMS / POETS / DYNASTY_NAMES 词表里。
function parseExplicit(input, raw) {
  const s = String(raw == null ? (typeof input === 'string' ? input : '') : raw).trim().replace(/\s+/g, ' ')
  if (!s) return null
  const page = pageOf(input, s)
  // 长前缀必须排在短前缀之前：否则「朝代总览」会被「朝代」截断成 keyword='总览'。
  const m = s.match(/^(诗词总览|朝代总览|找诗人|查诗|诗名|诗人|朝代)\s*(.*)$/)
  if (!m) return null
  const lead = m[1]
  if (CMD_OVERVIEW.indexOf(lead) >= 0) return { mode: 'overview', keyword: '', page, lead }
  const keyword = cleanKeyword(m[2])
  if (!keyword) return { mode: 'empty', keyword: '', page, lead }
  const mode = CMD_POEM.indexOf(lead) >= 0 ? 'poem' : (CMD_POET.indexOf(lead) >= 0 ? 'poet' : 'dynasty')
  return { mode, keyword, page, lead }
}

// 按 QQ 单条消息上限截取回复文本，并如实标注（结构化 data 始终保留完整上游内容）。
// reply* 的末尾固定三行是「分页行 / 空行 / 来源 + 免责声明」，必须从尾部原样保留：
// 直接从尾部截断会把免责声明切掉（与 dream 守卫 D10 同一缺陷），故只截中间正文。
function clipReply(text) {
  if (text.length <= MAX_REPLY_CHARS) return { text, truncated: false }
  const note = '\n\n…（上游返回内容较长，已按 QQ 单条消息上限截取；完整内容可在插件中心「试运行」查看，本软件不删改上游原文）'
  const lines = text.split('\n')
  const tail = lines.slice(-3).join('\n')
  const head = lines.slice(0, -3).join('\n')
  const budget = Math.max(0, MAX_REPLY_CHARS - note.length - tail.length - 2)
  return { text: head.slice(0, budget) + note + '\n' + tail, truncated: true }
}

// 官方上游分页字段逐字映射：缺失一律标「上游未提供」，绝不猜页数 / 条数。
function paginationOf(body, requestedPage) {
  const b = (body && typeof body === 'object') ? body : {}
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
  const p = pg || {}
  return '📄 请求第 ' + p.requestedPage + ' 页 · 上游当前页 ' + p.currentPage +
    ' / 总页数 ' + p.allPages + ' · 总条数 ' + p.allNum + ' · 每页最多 ' + p.maxResult +
    ' 条（页码与条数均来自 ShowAPI 上游返回，上游未提供则如实标注）'
}

// 显式诗词意图：只认朝代+体裁 / 已知诗人 / 已知诗名 / 泛诗词词 / 二级菜单显式前缀，
// 绝不认领闲聊 / 新闻 / 菜谱 / 疾病 / 解梦 / 热搜。
function isPoetryIntent(input) {
  const t = textOf(input).trim()
  if (!t) return false
  if (t.length > MAX_LEN) return false
  if (parseExplicit(input, t)) return true
  if (POETRY_WORDS.some(w => t.indexOf(w) >= 0)) return true
  if (/(唐代|宋代|元代|清代|明代|魏晋|南北朝|五代|金朝|隋代|先秦|近代|现代|唐|宋|元|清|明|金|隋|魏晋|南北朝|五代|先秦|近|现)\s*(代|朝)?\s*(诗|词|曲|赋|诗词)/.test(t)) return true
  if (DYNASTY_NAMES.some(d => t.indexOf(d) >= 0)) return true
  if (POETS.some(p => t.indexOf(p) >= 0)) return true
  if (POEMS.some(p => t.indexOf(p) >= 0)) return true
  return false
}

// 细分意图：优先级 二级菜单显式前缀 > 诗名 > 诗人 > 朝代 > 泛词(overview)。
function parseIntent(input, raw) {
  const t = String(raw == null ? textOf(input) : raw).trim()
  const ex = parseExplicit(input, t)
  if (ex) return ex
  for (const p of POEMS) if (t.indexOf(p) >= 0) return { mode: 'poem', keyword: p, page: pageOf(input, t) }
  for (const p of POETS) if (t.indexOf(p) >= 0) return { mode: 'poet', keyword: p, page: pageOf(input, t) }
  const dm = t.match(/(唐代|宋代|元代|清代|明代|魏晋|南北朝|五代|金朝|隋代|先秦|近代|现代|唐|宋|元|清|明|金|隋|魏晋|南北朝|五代|先秦|近|现)\s*(代|朝)?\s*(诗|词|曲|赋|诗词)/)
  if (dm) return { mode: 'dynasty', keyword: dm[1] + (dm[2] || ''), page: pageOf(input, t) }
  const dn = DYNASTY_NAMES.find(d => t.indexOf(d) >= 0)
  if (dn) return { mode: 'dynasty', keyword: dn, page: pageOf(input, t) }
  if (POETRY_WORDS.some(w => t.indexOf(w) >= 0) || /(诗|词|曲)/.test(t)) return { mode: 'overview', keyword: '', page: pageOf(input, t) }
  return { mode: 'unknown', keyword: '', page: pageOf(input, t) }
}

function declineErr(code, message, explicit) {
  return {
    ok: false,
    error: { code, message },
    data: { decline: !explicit, available: [] }
  }
}

function makeSources(paths, env) {
  const base = paths.map(p => 'route.showapi.com' + p)
  return [
    {
      type: 'remote-api',
      path: base.join(' + '),
      note: '本次真实调用：' + base.join('、') + '，showapi_res_id=' + String(env && env.showapi_res_id || '（上游未提供）')
    },
    {
      type: 'remote-doc',
      path: 'www.showapi.com/apis/tang-song-yuan-poetry-1620',
      note: '接口字段口径来自官方 OpenAPI 文档；诗词内容来源于 ShowAPI 古典文学数据库，仅供学习赏析'
    }
  ]
}

function mapPoem(p) {
  const cl = Array.isArray(p.contentlist) ? p.contentlist : []
  return {
    type: 'poem',
    title: String(p.title || '上游未提供诗名'),
    dynasty: String(p.dynasty || '上游未提供'),
    dynastyId: String(p.dynastyId || ''),
    poemId: String(p.poemId || ''),
    poetId: String(p.poetId || ''),
    poet: String(p.poet || '上游未提供诗人'),
    // 官方 /1620-5 返回示例含 note（如「辞赋精选，高中文言文…」），
    // 以前直接丢弃；现在原样保留，上游没给就是空串，绝不编造。
    note: String(p.note || ''),
    contentlist: cl.map(c => ({
      original: String(c.original || ''),
      translation: String(c.translation || ''),
      annotation: String(c.annotation || '')
    }))
  }
}

function mapPoet(p) {
  return {
    type: 'poet',
    poet: String(p.poet || '上游未提供'),
    poetId: String(p.poetId || ''),
    dynasty: String(p.dynasty || '上游未提供'),
    dynastyId: String(p.dynastyId || ''),
    biography: String(p.biography || '上游未提供生平简介')
  }
}

// ── 统一请求 + 系统级 / 业务级校验 ──
async function callShowApi(ctx, path, form, explicit) {
  if (typeof ctx.requestJson !== 'function') {
    return declineErr('HTTP_NOT_AVAILABLE', '主程序未提供受控 HTTP 通道，在线诗词不可用（插件不能自行联网）', explicit)
  }
  let r
  try {
    r = await ctx.requestJson({ path, method: 'POST', credential: CREDENTIAL, form })
  } catch (e) {
    return declineErr('POETRY_REQUEST_ERROR', '诗词查询异常：' + String((e && e.message) || e), explicit)
  }
  if (!r || !r.ok) {
    const code = r && r.error ? String(r.error.code || 'POETRY_HTTP_ERROR') : 'POETRY_HTTP_ERROR'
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
  return { ok: true, body, env }
}

function omitLine(total, shown, unit) {
  if (total <= shown) return null
  return '（上游共返回 ' + total + ' ' + unit + '，本条展示前 ' + shown + ' ' + unit + '，其余 ' +
    (total - shown) + ' ' + unit + ' 未展示；点「显示全部内容」或翻页查看）'
}

function replyDynasty(dynasty, poets, pg) {
  const shown = Math.min(poets.length, 20)
  const lines = ['**' + dynasty + ' 代表诗人**', '', '共 ' + poets.length + ' 位：', '']
  poets.slice(0, 20).forEach((p, i) => {
    lines.push((i + 1) + '. ' + (p.poet || '（上游未提供）') + '（' + (p.dynasty || '朝代未提供') + '）')
    if (p.biography && p.biography !== '上游未提供生平简介') lines.push('   生平：' + p.biography)
    lines.push('')
  })
  const om = omitLine(poets.length, shown, '位')
  if (om) lines.push(om, '')
  lines.push('想看具体诗人的作品，可点「✍️ 找诗人」输入人名，或直接发「李白」')
  lines.push('', paginationLine(pg), '', '—— ' + DISCLAIMER)
  return lines.join('\n')
}

function replyPoet(top, poems, pg) {
  const shown = Math.min(poems.length, 10)
  const lines = ['**' + (top.poet || '诗人') + '（' + (top.dynasty || '朝代未提供') + '）**', '']
  if (top.biography && top.biography !== '上游未提供生平简介') {
    lines.push('生平：' + top.biography, '')
  }
  lines.push('代表诗词：', '')
  poems.slice(0, 10).forEach((pm, i) => {
    lines.push((i + 1) + '. 《' + (pm.title || '（上游未提供诗名）') + '》')
    if (pm.note) lines.push('   标签：' + pm.note)
    const cl = pm.contentlist || []
    if (cl[0] && cl[0].original) lines.push('   原文：' + cl[0].original)
    if (cl[0] && cl[0].translation) lines.push('   译文：' + cl[0].translation)
    if (cl[0] && cl[0].annotation) lines.push('   注释：' + cl[0].annotation)
    lines.push('')
  })
  const om = omitLine(poems.length, shown, '首')
  if (om) lines.push(om, '')
  lines.push('', paginationLine(pg), '', '—— ' + DISCLAIMER)
  return lines.join('\n')
}

function replyPoem(poems, pg) {
  const shown = Math.min(poems.length, 5)
  const lines = []
  poems.slice(0, 5).forEach((pm, i) => {
    lines.push('**《' + (pm.title || '（上游未提供诗名）') + '》（' + (pm.poet || '诗人未提供') + '·' + (pm.dynasty || '朝代未提供') + '）**', '')
    if (pm.note) lines.push('标签：' + pm.note)
    const cl = pm.contentlist || []
    if (cl[0] && cl[0].original) lines.push('原文：' + cl[0].original)
    if (cl[0] && cl[0].translation) lines.push('译文：' + cl[0].translation)
    if (cl[0] && cl[0].annotation) lines.push('注释：' + cl[0].annotation)
    lines.push('')
  })
  const om = omitLine(poems.length, shown, '首')
  if (om) lines.push(om, '')
  lines.push('', paginationLine(pg), '', '—— ' + DISCLAIMER)
  return lines.join('\n')
}

function replyOverview(dynasties, pg) {
  const names = dynasties.map(d => d.dynasty).join('、')
  const lines = [
    '**唐诗宋词元曲 · 可查询朝代**',
    '',
    '共 ' + dynasties.length + ' 个：' + (names || '（上游未提供）'),
    '',
    '点下方「🏛️ 按朝代」可输入任意朝代；也可以直接发朝代 / 诗人 / 诗词名：',
    '· 唐诗 / 宋代 / 元曲 → 列出该朝诗人',
    '· 李白 / 苏轼 → 诗人生平与代表诗词',
    '· 静夜思 / 将进酒 → 诗词原文、译文与注释',
    '',
    '📄 朝代列表未提供分页字段；上面 ' + dynasties.length + ' 个朝代来自真实查询结果',
    '',
    '—— ' + DISCLAIMER
  ]
  return lines.join('\n')
}

async function runDynasty(ctx, kw, explicit, env0, page) {
  const dres = await callShowApi(ctx, PATH_DYNASTIES, {}, explicit)
  if (!dres.ok) return dres
  const dynasties = Array.isArray(dres.body.dynastyInfo) ? dres.body.dynastyInfo : []
  const hit = matchDynasty(dynasties, kw)
  if (!hit) return declineErr('DYNASTY_NOT_FOUND', '未找到与「' + kw + '」匹配的朝代（上游共返回 ' + dynasties.length + ' 个朝代）', explicit)
  const pres = await callShowApi(ctx, PATH_POETS, { dynastyId: hit.dynastyId, page }, explicit)
  if (!pres.ok) return pres
  const poets = Array.isArray(pres.body.poetInfo) ? pres.body.poetInfo : []
  if (!poets.length) return declineErr('POET_OF_DYNASTY_EMPTY', 'ShowAPI 未返回「' + hit.dynasty + '」的诗人列表', explicit)
  const items = poets.map(mapPoet)
  const pg = paginationOf(pres.body, page)
  const result = {
    schema: SCHEMA,
    mode: 'dynasty',
    query: kw, keyword: hit.dynasty,
    summary: hit.dynasty + ' 代表诗人（共 ' + items.length + ' 位）',
    dynasty: { name: hit.dynasty, dynastyId: hit.dynastyId },
    dynasties: dynasties.map(d => ({ name: String(d.dynasty || ''), dynastyId: String(d.dynastyId || '') })),
    poets: items, poems: [],
    pagination: pg,
    sources: makeSources([PATH_DYNASTIES, PATH_POETS], (pres.env || env0)),
    disclaimer: DISCLAIMER,
    replyText: replyDynasty(hit.dynasty, items, pg)
  }
  return { ok: true, data: result }
}

async function runPoet(ctx, name, explicit, env0, page) {
  const pres = await callShowApi(ctx, PATH_POETS, { poet: name, page }, explicit)
  if (!pres.ok) return pres
  const poets = Array.isArray(pres.body.poetInfo) ? pres.body.poetInfo : []
  if (!poets.length) return declineErr('POET_NOT_FOUND', 'ShowAPI 未收录诗人「' + name + '」', explicit)
  const top = poets[0]
  const poetId = String(top.poetId || '')
  let poems = []
  let pmres = null
  if (poetId) {
    pmres = await callShowApi(ctx, PATH_POEMS, { poetId, page }, explicit)
    if (pmres.ok) poems = Array.isArray(pmres.body.poemInfo) ? pmres.body.poemInfo : []
  }
  const items = poets.map(mapPoet)
  const mappedPoems = poems.map(mapPoem)
  const pg = paginationOf((pmres && pmres.ok ? pmres.body : pres.body), page)
  const result = {
    schema: SCHEMA,
    mode: 'poet',
    query: name, keyword: String(top.poet || name),
    summary: String(top.poet || name) + '（' + String(top.dynasty || '朝代未提供') + '）· 生平与代表诗词',
    dynasty: { name: String(top.dynasty || ''), dynastyId: String(top.dynastyId || '') },
    dynasties: [], poets: items, poems: mappedPoems,
    pagination: pg,
    sources: makeSources([PATH_POETS, PATH_POEMS], (pmres && pmres.env) || pres.env || env0),
    disclaimer: DISCLAIMER,
    // 展示层与结构化 data 同源于 mapPoet / mapPoem，绝不出现「上游原始对象与映射结果两套真值」。
    replyText: replyPoet(items[0], mappedPoems, pg)
  }
  return { ok: true, data: result }
}

async function runPoem(ctx, title, explicit, env0, page) {
  const pmres = await callShowApi(ctx, PATH_POEMS, { title, page }, explicit)
  if (!pmres.ok) return pmres
  const poems = Array.isArray(pmres.body.poemInfo) ? pmres.body.poemInfo : []
  if (!poems.length) return declineErr('POEM_NOT_FOUND', 'ShowAPI 未收录诗词「' + title + '」', explicit)
  const mappedPoems = poems.map(mapPoem)
  const pg = paginationOf(pmres.body, page)
  const result = {
    schema: SCHEMA,
    mode: 'poem',
    query: title, keyword: title,
    summary: '《' + title + '》等（共 ' + poems.length + ' 首）',
    dynasty: null,
    dynasties: [], poets: [], poems: mappedPoems,
    pagination: pg,
    sources: makeSources([PATH_POEMS], pmres.env || env0),
    disclaimer: DISCLAIMER,
    // 展示层与结构化 data 同源于 mapPoem（含官方 note 字段），不另用上游原始对象。
    replyText: replyPoem(mappedPoems, pg)
  }
  return { ok: true, data: result }
}

async function runOverview(ctx, explicit, env0, page) {
  const dres = await callShowApi(ctx, PATH_DYNASTIES, {}, explicit)
  if (!dres.ok) return dres
  const dynasties = Array.isArray(dres.body.dynastyInfo) ? dres.body.dynastyInfo : []
  const result = {
    schema: SCHEMA,
    mode: 'overview',
    query: '', keyword: '',
    summary: '可查询的朝代（共 ' + dynasties.length + ' 个），说出朝代 / 诗人 / 诗词名即可查询',
    dynasty: null,
    dynasties: dynasties.map(d => ({ name: String(d.dynasty || ''), dynastyId: String(d.dynastyId || '') })),
    poets: [], poems: [],
    pagination: paginationOf(dres.body, page),
    sources: makeSources([PATH_DYNASTIES], dres.env || env0),
    disclaimer: DISCLAIMER,
    replyText: replyOverview(dynasties, paginationOf(dres.body, page))
  }
  return { ok: true, data: result }
}

module.exports = {
  claim: isPoetryIntent,
  isPoetryIntent, parseIntent, parseExplicit, pageOf, clipReply, paginationOf,
  SCHEMA, PATH_DYNASTIES, PATH_POETS, PATH_POEMS, CREDENTIAL, MAX_LEN, MAX_REPLY_CHARS, DISCLAIMER,
  CMD_POEM, CMD_POET, CMD_DYN, CMD_OVERVIEW,
  async run(input, ctx) {
    const explicit = isPoetryIntent(input)
    const raw = textOf(input)
    if (!raw) return declineErr('POETRY_INPUT_EMPTY', '请输入诗词相关查询，例如「唐诗」「李白」「静夜思」', explicit)
    if (raw.length > MAX_LEN) {
      return declineErr('POETRY_INPUT_TOO_LONG', '诗词查询指令不能超过 ' + MAX_LEN + ' 个字符', explicit)
    }
    const intent = parseIntent(input, raw)
    const c = ctx || {}
    if (intent.mode === 'unknown') {
      return declineErr('POETRY_NO_INTENT', '未识别到朝代 / 诗人 / 诗词名，请尝试「唐诗」「李白」「静夜思」等', explicit)
    }
    if (intent.mode === 'empty') {
      return declineErr('POETRY_EXPLICIT_EMPTY', '「' + intent.lead + '」后面请补上要查询的诗名 / 人名 / 朝代，例如「' + intent.lead + ' 静夜思」', explicit)
    }
    let out
    try {
      if (intent.mode === 'poem') out = await runPoem(c, intent.keyword, explicit, null, intent.page)
      else if (intent.mode === 'poet') out = await runPoet(c, intent.keyword, explicit, null, intent.page)
      else if (intent.mode === 'dynasty') out = await runDynasty(c, intent.keyword, explicit, null, intent.page)
      else if (intent.mode === 'overview') out = await runOverview(c, explicit, null, intent.page)
    } catch (e) {
      return declineErr('POETRY_DATA_INVALID', '上游返回数据结构异常：' + String((e && e.message) || e), explicit)
    }
    if (out && out.ok && out.data && typeof out.data.replyText === 'string') {
      // 2026-11-15：未截断原文交给桥接层统一分屏；replyText 保留旧口径，互不干扰。
      out.data.displayText = out.data.replyText
      const clipped = clipReply(out.data.replyText)
      out.data.replyText = clipped.text
      out.data.truncated = clipped.truncated
    }
    return out
  }
}
