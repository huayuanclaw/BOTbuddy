'use strict'
// 在线星座运势插件（文件夹插件标准入口，ShowAPI 星座运势查询 872-1）。
//
// 与 recipe-showapi / news-showapi / health-showapi / dream-showapi / disease-showapi /
// hotsearch-showapi / poetry-showapi / lunar-showapi / number-fortune-showapi /
// horoscope-pairing-showapi 共用同一份 showapiAppKey 凭据：ShowAPI 对 872-1 / 872-2 与
// 1164 / 109 / 90 / 1601 / 546 / 3628 / 1620 / 856 / 1617 的鉴权完全一致——
// 都是 query 参数 appKey，无需 appSecret / 签名。因此「第三方 API Keys / 在线数据源」
// 里填一次 AppKey，菜谱、新闻、健康、解梦、疾病、热搜、诗词、黄历、号码吉凶、星座运势、
// 星座配对十五者都能用。
//
// 接口（OpenAPI 3.0 逐字核实，route.showapi.com/872-1，POST + form）：
//   参数：star（12 星座英文值 baiyang/jinniu/shuangzi/juxie/shizi/chunv/tiancheng/
//         tianxie/sheshou/mojie/shuiping/shuangyu）、date（MMdd，自动转查询日）、
//         needTomorrow/needWeek/needMonth/needYear（1=需要，其它不需要）
//   业务体 showapi_res_body：star、ret_code，以及 day/tomorrow/week/month/year 对象：
//     day / tomorrow：summary_star、love_star、money_star、work_star（最高5分）、
//       grxz（贵人星座）、lucky_num、lucky_time（吉时）、lucky_direction（吉利方位）、
//       day_notice（今日提醒）、general_txt、love_txt、work_txt、money_txt、time、lucky_color（吉色）
//     week：上述 + xrxz（小人星座）、lucky_day（幸运日期）、week_notice（本周提醒）、health_txt
//     month：summary/love/work/money_star + yfxz（缘份星座）、grxz、xrxz、
//       lucky_direction、month_advantage（本月优势）、month_weakness（本月弱势）
//     year：general_index、love_index、money_index、work_index（最高100分）、oneword（一句话简评）、
//       general_txt、love_txt、work_txt、money_txt、health_txt、time
//
// 模式：单接入点。QQ 里说出「白羊座 / 金牛座 明日 / 双子座 本周 / 巨蟹座 今年」即触发；
//   不指定周期默认只返回「今日运势」完整内容，并附「今日/明日/本周/本月/本年度」五个切换按钮，
//   点按钮即重新查询该周期完整内容（单周期不截断）；两个星座或「配对」词交给 horoscope-pairing-showapi。
//
// 契约：
//   run(input, ctx) → { ok:true, data:<horoscope/v1> } 或 { ok:false, error, data:{decline} }
//   claim(input, ctx) → boolean（QQ 入站消息认领，见 pluginRuntime.claimPlugin）
//   ctx.requestJson 由主程序按 manifest.network 注入，唯一可见的外部能力；
//   AppKey 主程序注入请求，插件永远拿不到明文。
//
// 不编造原则：
//   · 上游字段缺失 → 逐项标「（上游未提供）」/「-」，不补占位值；
//   · 0 命中 / 缺凭据 / 上游错误 / 未识别对象 → 原样逐字回，不编演示结果；
//   · 娱乐声明：返回内容固定带 disclaimer（星座运势属民俗娱乐分析，仅供参考），
//     这是负责任的诚实声明，不是伪造的上游限制。

const SCHEMA = 'horoscope/v1'
const PATH = '/872-1'
const CREDENTIAL = 'showapiAppKey'
const MAX_LEN = 40

// 娱乐诚实声明：星座运势属民俗娱乐分析，仅供参考，不构成任何决策建议。
const DISCLAIMER = '星座运势内容来源于网络公开数据，属民俗娱乐分析，仅供娱乐参考，不构成任何决策、婚恋、投资或商业建议，请理性看待。'

// 十二星座中英文名 → 上游 star 参数英文值（与官方文档逐字一致）
const STAR_TO_EN = {
  '白羊座': 'baiyang', '白羊': 'baiyang',
  '金牛座': 'jinniu', '金牛': 'jinniu',
  '双子座': 'shuangzi', '双子': 'shuangzi',
  '巨蟹座': 'juxie', '巨蟹': 'juxie',
  '狮子座': 'shizi', '狮子': 'shizi',
  '处女座': 'chunv', '处女': 'chunv',
  '天秤座': 'tiancheng', '天秤': 'tiancheng',
  '天蝎座': 'tianxie', '天蝎': 'tianxie',
  '射手座': 'sheshou', '射手': 'sheshou',
  '摩羯座': 'mojie', '摩羯': 'mojie',
  '水瓶座': 'shuiping', '水瓶': 'shuiping',
  '双鱼座': 'shuangyu', '双鱼': 'shuangyu'
}
const EN_TO_CN = {
  baiyang: '白羊座', jinniu: '金牛座', shuangzi: '双子座', juxie: '巨蟹座',
  shizi: '狮子座', chunv: '处女座', tiancheng: '天秤座', tianxie: '天蝎座',
  sheshou: '射手座', mojie: '摩羯座', shuiping: '水瓶座', shuangyu: '双鱼座'
}
const STAR_KEYS = Object.keys(STAR_TO_EN).sort((a, b) => b.length - a.length)
function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') }
const STAR_RE = new RegExp(STAR_KEYS.map(escapeRe).join('|'), 'g')

// 同星座配对识别（2026-11-16）：与配对插件同口径——同一个完整星座名（带『座』）出现 ≥2 次。
// 「白羊座 配 白羊座」findStars 去重后只有 1 个星座，必须在这里显式让位，否则会被本插件当运势抢走。
const FULL_SIGN_KEYS = Object.keys(STAR_TO_EN).filter(k => /座$/.test(k))
const FULL_SIGN_PATTERN = FULL_SIGN_KEYS.map(escapeRe).join('|')
function sameSignPairEn(text) {
  const toks = String(text == null ? '' : text).match(new RegExp(FULL_SIGN_PATTERN, 'g')) || []
  const full = toks.filter(t => /座$/.test(t))
  if (full.length >= 2 && full[0] === full[1]) return STAR_TO_EN[full[0]] || null
  return null
}

function textOf(input) {
  if (typeof input === 'string') return input
  if (!input || typeof input !== 'object') return ''
  for (const k of ['query', 'text', 'keyword', 'name', 'input', 'q', 'content']) {
    if (typeof input[k] === 'string' && input[k].trim()) return input[k]
  }
  return ''
}

// 从文本里找出所有星座（按出现顺序、去重），返回英文值数组。
function findStars(text) {
  const arr = (text || '').match(STAR_RE) || []
  const seen = new Set()
  const out = []
  for (const k of arr) {
    const en = STAR_TO_EN[k]
    if (en && !seen.has(en)) { seen.add(en); out.push(en) }
  }
  return out
}

// 显式星座意图：保守，绝不认领无星座词的闲聊。命中一个星座且非配对场景即认领。
// 让位给其它在线插件（含新闻/菜谱/健康/解梦/疾病/诗词/黄历/号码吉凶的显式词），也把双星座/配对词让位给 horoscope-pairing-showapi。
function isHoroscopeIntent(input) {
  const t = textOf(input).trim()
  if (!t) return false
  if (/(新闻|头条|热搜|菜谱|食谱|做法|怎么烧|怎么炒|健康|养生|保健|解梦|梦见|周公|疾病|诗词|唐诗|宋词|元曲|黄历|老黄历|万年历|黄道吉日|宜忌|择日|吉日|冲煞|号码吉凶|吉凶|测吉凶|手机吉凶|车牌吉凶|QQ吉凶|公司吉凶|姓名打分)/.test(t)) return false
  const stars = findStars(t)
  if (stars.length === 0) return false
  // 同星座配对（「白羊座 配 白羊座」）：findStars 去重后只剩 1 个星座，且下列 pairing 正则
  // 不含裸「配」字，若不在这里显式让位就会被本插件当运势抢走。统一交给 horoscope-pairing-showapi。
  if (sameSignPairEn(t)) return false
  // 配对场景（两星座或含配对词）交给 horoscope-pairing-showapi 优先接管。
  // 注意：不把裸「缘分」当配对词——872-1 的 month 对象本就有 yfxz「缘份星座」字段，
  // 「白羊座 缘份星座」属于运势查询，不该被误判为配对。
  const pairing = /(配对|速配|匹配|相配|合得来|合不合|配不配|配吗|在一起|情侣|cp|cp感|速配指数|配对指数|合盘|和谁|跟谁)/i.test(t)
  if (stars.length >= 2 || pairing) return false
  return true
}

// 周期识别：返回需要渲染 / 请求的标记（day 恒由上游返回，这里只控制是否渲染）。
// 无周期词 → 默认只出「今日运势」（完整内容 + 下方菜单按钮切换其它周期，避免单条消息过长）；
// 指定周期词 → 只渲染该周期（单周期内容完整、不截断）。
function needFlags(text) {
  const t = text || ''
  const want = { day: false, tomorrow: false, week: false, month: false, year: false }
  const explicit =
    /(今日|今天|今日运势)/.test(t) ||
    /(明日|明天|明天运势|明日运势)/.test(t) ||
    /(本周|这周|周运|这周运势|本周运势)/.test(t) ||
    /(本月|这个月|月运|本月运势)/.test(t) ||
    /(今年|年度|年运|本年|今年运势|本年度运势)/.test(t)
  if (!explicit) {
    want.day = true
  } else {
    if (/(今日|今天|今日运势)/.test(t)) want.day = true
    if (/(明日|明天|明天运势|明日运势)/.test(t)) want.tomorrow = true
    if (/(本周|这周|周运|这周运势|本周运势)/.test(t)) want.week = true
    if (/(本月|这个月|月运|本月运势)/.test(t)) want.month = true
    if (/(今年|年度|年运|本年|今年运势|本年度运势)/.test(t)) want.year = true
  }
  return want
}

function mmdd() {
  const d = new Date()
  const p = n => String(n).padStart(2, '0')
  return p(d.getMonth() + 1) + p(d.getDate())
}

function declineErr(code, message, explicit) {
  return { ok: false, error: { code, message }, data: { decline: !explicit, available: [] } }
}

function pick(v, empty) {
  const s = String(v == null ? '' : v).trim()
  return s || (empty === undefined ? '（上游未提供）' : empty)
}
function pickNum(v) {
  const s = String(v == null ? '' : v).trim()
  if (s === '') return '（上游未提供）'
  return s
}
// 不再截断：用户明确要求「显示全部内容」，长文本完整保留。
// 单周期回复（今日 / 明日 / 本周 / 本月 / 本年度）均远小于 QQ Markdown 1800 字上限，
// 多周期由「菜单按钮」切换，不堆在同一条消息里，故此处不做任何裁剪。
function clip(s) {
  return String(s == null ? '' : s)
}

// 把 day/tomorrow/week/month 某周期对象映射成统一结构（字段缺省标「上游未提供」）。
function mapPeriod(obj, kind) {
  if (!obj || typeof obj !== 'object') return null
  return {
    kind,
    summaryStar: pickNum(obj.summary_star),
    loveStar: pickNum(obj.love_star),
    moneyStar: pickNum(obj.money_star),
    workStar: pickNum(obj.work_star),
    noble: pick(obj.grxz),
    villain: pick(obj.xrxz),
    fate: pick(obj.yfxz),
    luckyNum: pick(obj.lucky_num),
    luckyColor: pick(obj.lucky_color),
    luckyTime: pick(obj.lucky_time),
    luckyDay: pick(obj.lucky_day),
    luckyDirection: pick(obj.lucky_direction),
    notice: pick(obj.day_notice) === '（上游未提供）' ? pick(obj.week_notice) : pick(obj.day_notice),
    advantage: pick(obj.month_advantage),
    weakness: pick(obj.month_weakness),
    generalTxt: pick(obj.general_txt),
    loveTxt: pick(obj.love_txt),
    workTxt: pick(obj.work_txt),
    moneyTxt: pick(obj.money_txt),
    healthTxt: pick(obj.health_txt),
    time: pick(obj.time)
  }
}

// 把 year 对象映射成统一结构。
function mapYear(obj) {
  if (!obj || typeof obj !== 'object') return null
  return {
    generalIndex: pick(obj.general_index),
    loveIndex: pick(obj.love_index),
    moneyIndex: pick(obj.money_index),
    workIndex: pick(obj.work_index),
    oneword: pick(obj.oneword),
    generalTxt: pick(obj.general_txt),
    loveTxt: pick(obj.love_txt),
    workTxt: pick(obj.work_txt),
    moneyTxt: pick(obj.money_txt),
    healthTxt: pick(obj.health_txt),
    time: pick(obj.time)
  }
}

function starStr(label, v) {
  const s = pickNum(v)
  return s === '（上游未提供）' ? (label + '：（上游未提供）') : (label + '：' + s + '/5')
}

function shortFields(p) {
  const out = []
  if (p.noble !== '（上游未提供）') out.push('贵人 ' + p.noble)
  if (p.villain !== '（上游未提供）') out.push('小人 ' + p.villain)
  if (p.fate !== '（上游未提供）') out.push('缘份 ' + p.fate)
  if (p.luckyNum !== '（上游未提供）') out.push('幸运数字 ' + p.luckyNum)
  if (p.luckyColor !== '（上游未提供）') out.push('吉利颜色 ' + p.luckyColor)
  if (p.luckyTime !== '（上游未提供）') out.push('吉时 ' + p.luckyTime)
  if (p.luckyDay !== '（上游未提供）') out.push('幸运日 ' + p.luckyDay)
  if (p.luckyDirection !== '（上游未提供）') out.push('吉利方位 ' + p.luckyDirection)
  return out
}

// compact 模式：短字段（缘份星座 / 吉利颜色 / 幸运数字等用户点名的多项分析）一个不丢，
// 合并成一行；长文本只留简评。用于多周期返回，避免主程序 MAX_REPLY_CHARS 硬截断把
// 「本年度运势」整段切掉。完整文字仍原样保留在 data.day/tomorrow/... 结构化字段里。
function renderPeriod(title, p, maxText, compact) {
  if (!p) return ''
  const C = s => clip(s, maxText)
  const lines = [title]
  lines.push('⭐ ' + starStr('综合', p.summaryStar) + '　' + starStr('爱情', p.loveStar) +
    '　' + starStr('财富', p.moneyStar) + '　' + starStr('事业', p.workStar))
  const shorts = shortFields(p)
  if (compact) {
    if (shorts.length) lines.push('✨ ' + shorts.join(' ｜ '))
    if (p.notice !== '（上游未提供）') lines.push('📌 ' + C(p.notice))
    if (p.advantage !== '（上游未提供）') lines.push('✅ ' + C(p.advantage))
    if (p.weakness !== '（上游未提供）') lines.push('⛔ ' + C(p.weakness))
    if (p.generalTxt !== '（上游未提供）') lines.push('📝 ' + C(p.generalTxt))
  } else {
    if (shorts.length) lines.push('✨ ' + shorts.join(' ｜ '))
    if (p.notice !== '（上游未提供）') lines.push('📌 提醒：' + C(p.notice))
    if (p.advantage !== '（上游未提供）') lines.push('✅ 本月优势：' + C(p.advantage))
    if (p.weakness !== '（上游未提供）') lines.push('⛔ 本月弱势：' + C(p.weakness))
    if (p.generalTxt !== '（上游未提供）') lines.push('📝 简评：' + C(p.generalTxt))
    if (p.loveTxt !== '（上游未提供）') lines.push('💗 爱情：' + C(p.loveTxt))
    if (p.workTxt !== '（上游未提供）') lines.push('💼 事业：' + C(p.workTxt))
    if (p.moneyTxt !== '（上游未提供）') lines.push('💰 财富：' + C(p.moneyTxt))
    if (p.healthTxt !== '（上游未提供）') lines.push('🩺 健康：' + C(p.healthTxt))
  }
  return lines.join('\n')
}

function renderYear(y, maxText, compact) {
  if (!y) return ''
  const C = s => clip(s, maxText)
  const lines = ['### 📆 本年度运势']
  if (y.generalIndex !== '（上游未提供）') lines.push('📊 综合 ' + y.generalIndex + '　爱情 ' + y.loveIndex + '　财富 ' + y.moneyIndex + '　事业 ' + y.workIndex)
  if (y.oneword !== '（上游未提供）') lines.push('💡 一句话：' + C(y.oneword))
  if (y.generalTxt !== '（上游未提供）') lines.push('📝 概述：' + C(y.generalTxt))
  if (!compact) {
    if (y.loveTxt !== '（上游未提供）') lines.push('💗 爱情：' + C(y.loveTxt))
    if (y.workTxt !== '（上游未提供）') lines.push('💼 事业：' + C(y.workTxt))
    if (y.moneyTxt !== '（上游未提供）') lines.push('💰 财富：' + C(y.moneyTxt))
    if (y.healthTxt !== '（上游未提供）') lines.push('🩺 健康：' + C(y.healthTxt))
  }
  return lines.join('\n')
}

function makeSources(env) {
  return [
    {
      type: 'remote-api',
      path: 'route.showapi.com' + PATH,
      note: '本次真实调用：872-1 星座运势查询，showapi_res_id=' + String(env && env.showapi_res_id || '（上游未提供）')
    },
    {
      type: 'remote-doc',
      path: 'www.showapi.com/apis/horoscope-872',
      note: '接口字段口径来自官方 OpenAPI 文档；内容来源于网络，仅供娱乐与民俗参考'
    }
  ]
}

// 周期切换键盘：每条运势回复都带，点按钮即重新查询该周期完整内容（单周期不截断）。
// 按钮 data 是「星座名 + 周期词」的自然指令，可被本插件 claim 原样接管。
// 返回「行数组」格式 [[{label,data}]]（QQ 内联键盘契约：顶层是行、每行是按钮数组，
// 最多 5 行 × 每行 3 钮），5 个周期按每行 ≤3 折成 2 行，否则 keyboardLib 会把
// 扁平按钮数组误当成「行」而生成空行（QQ 不显示任何按钮）。
//
// 2026-11-15 续6：末行加「🔮 星座运势」返回钮，标签与二级菜单里那颗按钮逐字一致。
// data='星座运势' 不含具体星座名 ⇒ 本插件 claim() 返回 false、配对插件同样让位，
// 于是由 qqGateway 静态命令层（lookupTemplate 在 pluginMessage.resolve 之前）命中同名
// custom_command，回「请点下方按钮选择您的星座」+ 12 星座 4×3 选择页，用户可换别的星座。
// 零会话状态、零写库、天然按人 / 按机器人隔离，与生肖 v2 的「返回挑选生肖」同一套手法。
// 共 3 行 7 钮：replyPaging.mergeKeyboard 取 base.slice(0,3) + 2 行导航 = 5 行，
// 正好是 QQ 上限，长内容分页时这两颗返回钮也不会被挤掉。
// 2026-11-16：末行在「🔮 星座运势」旁补一颗「💞 星座配对」——同样不含具体星座名，
// data='星座配对' ⇒ 本插件 claim() false、配对插件 claim() 也 false（无星座），
// 由 qqGateway 静态命令层命中同名 custom_command 回「星座配对」第一步 12 星座键盘。
function periodKeyboard(starLabel) {
  const btns = [
    { label: '今日运势', data: starLabel + ' 今日运势' },
    { label: '明日运势', data: starLabel + ' 明日运势' },
    { label: '本周运势', data: starLabel + ' 本周运势' },
    { label: '本月运势', data: starLabel + ' 本月运势' },
    { label: '本年度运势', data: starLabel + ' 本年度运势' }
  ]
  const rows = []
  for (let i = 0; i < btns.length; i += 3) rows.push(btns.slice(i, i + 3))
  rows.push([
    { label: '🔮 星座运势', data: '星座运势' },
    { label: '💞 星座配对', data: '星座配对' }
  ])
  return rows
}

function buildResult(body, star, raw, flags, env) {
  const day = flags.day ? mapPeriod(body.day, 'day') : null
  const tomorrow = flags.tomorrow ? mapPeriod(body.tomorrow, 'tomorrow') : null
  const week = flags.week ? mapPeriod(body.week, 'week') : null
  const month = flags.month ? mapPeriod(body.month, 'month') : null
  const year = flags.year ? mapYear(body.year) : null

  const period = {
    requested: flags,
    hasDay: !!day, hasTomorrow: !!tomorrow, hasWeek: !!week, hasMonth: !!month, hasYear: !!year
  }

  const label = EN_TO_CN[star] || star
  const activeCount = [day, tomorrow, week, month, year].filter(Boolean).length
  const buildSections = (maxText, compact) => {
    const s = []
    if (day) s.push(renderPeriod('### 🌞 今日运势', day, maxText, compact))
    if (tomorrow) s.push(renderPeriod('### 🌝 明日运势', tomorrow, maxText, compact))
    if (week) s.push(renderPeriod('### 📅 本周运势', week, maxText, compact))
    if (month) s.push(renderPeriod('### 🗓 本月运势', month, maxText, compact))
    if (year) s.push(renderYear(year, maxText, compact))
    return s
  }
  // 单条消息只渲染一个周期（默认今日，或用户点选的周期），故内容恒为完整不截断；
  // 多周期对比由下方「周期切换菜单按钮」逐条展开，不堆在同一条消息里。
  // 以下 compact 分支为防御性兜底：万一未来需要一次渲染多周期，仍能优雅降级。
  const fullMax = activeCount >= 4 ? 60 : (activeCount >= 2 ? 100 : 200)
  let sections = buildSections(fullMax, false)
  let compact = false
  let text = replyText(label, sections, compact)
  if (text.length > 1600) {
    compact = true
    sections = buildSections(activeCount >= 4 ? 40 : 60, true)
    text = replyText(label, sections, compact)
  }

  const result = {
    schema: SCHEMA,
    star,
    starLabel: label,
    period,
    compact,
    day, tomorrow, week, month, year,
    summary: label + ' 星座运势',
    sources: makeSources(env),
    disclaimer: DISCLAIMER,
    replyText: text,
    keyboard: periodKeyboard(label)
  }
  return { ok: true, data: result }
}

function replyText(label, sections, compact) {
  const lines = []
  lines.push('🔮 **' + label + ' 星座运势**')
  lines.push('')
  for (const s of sections) {
    lines.push(s)
    lines.push('')
  }
  // 2026-11-15：不再把用户引到「插件中心试运行」，长内容统一由「显示全部内容」按钮承载。
  if (compact) lines.push('（内容较多，点「显示全部内容」查看完整解析）')
  lines.push('—— 内容来源于网络，仅供娱乐与民俗参考，不构成决策建议')
  lines.push(DISCLAIMER)
  return lines.join('\n').replace(/\n{3,}/g, '\n\n')
}

module.exports = {
  claim: isHoroscopeIntent,
  isHoroscopeIntent, findStars, needFlags, mmdd, sameSignPairEn,
  STAR_TO_EN, EN_TO_CN, STAR_KEYS,
  SCHEMA, PATH, CREDENTIAL, MAX_LEN, DISCLAIMER,
  mapPeriod, mapYear, renderPeriod, renderYear, clip, periodKeyboard,
  async run(input, ctx) {
    const explicit = isHoroscopeIntent(input)
    const raw = textOf(input)
    if (!raw) return declineErr('HS_INPUT_EMPTY', '请输入星座名称，例如「白羊座」「金牛座 明日」「双子座 本周」「巨蟹座 今年」', explicit)
    if (raw.length > MAX_LEN) {
      return declineErr('HS_INPUT_TOO_LONG', '星座运势指令不能超过 ' + MAX_LEN + ' 个字符', explicit)
    }
    const stars = findStars(raw)
    if (stars.length === 0) {
      return declineErr('HS_NO_STAR', '没认出星座，请说出十二星座之一（如「白羊座」「水瓶座」）', explicit)
    }
    // 同星座配对（「白羊座 配 白羊座」）在 claim 阶段已让位；这里再兜一层，
    // 防止插件中心显式试运行时把配对串当运势查询发上游。
    if (sameSignPairEn(raw)) {
      return declineErr('HS_PAIRING', '这是同星座配对指令，请用「星座配对」查询（如「白羊座 配 白羊座」）', explicit)
    }
    if (stars.length >= 2) {
      return declineErr('HS_PAIRING', '检测到两个星座，星座配对请由「星座配对」插件处理（如「白羊座 配 金牛座」）', explicit)
    }
    const c = ctx || {}
    if (typeof c.requestJson !== 'function') {
      return declineErr('HTTP_NOT_AVAILABLE', '主程序未提供受控 HTTP 通道，在线运势不可用（插件不能自行联网）', explicit)
    }
    const star = stars[0]
    const flags = needFlags(raw)
    const form = { star, date: mmdd() }
    if (flags.tomorrow) form.needTomorrow = '1'
    if (flags.week) form.needWeek = '1'
    if (flags.month) form.needMonth = '1'
    if (flags.year) form.needYear = '1'
    let r = null
    try {
      r = await c.requestJson({ path: PATH, method: 'POST', credential: CREDENTIAL, form })
    } catch (e) {
      return declineErr('HS_REQUEST_ERROR', '星座运势查询异常：' + String((e && e.message) || e), explicit)
    }
    if (!r || !r.ok) {
      const code = r && r.error ? String(r.error.code || 'HS_HTTP_ERROR') : 'HS_HTTP_ERROR'
      const msg = r && r.error ? String(r.error.message || '') : '外部请求未返回内容'
      return declineErr(code, msg, explicit)
    }
    const env = (r.data && typeof r.data === 'object') ? r.data : {}
    if (Number(env.showapi_res_code) !== 0) {
      return declineErr('SHOWAPI_RES_CODE', 'ShowAPI 返回错误 ' + String(env.showapi_res_code) + '：' +
        String(env.showapi_res_error || '（上游未给出原因）'), explicit)
    }
    const body = (env.showapi_res_body && typeof env.showapi_res_body === 'object') ? env.showapi_res_body : {}
    if (String(body.ret_code || '0') !== '0') {
      return declineErr('HS_FAIL', '星座运势查询失败：' + String(body.remark || body.msg || '（上游未给出原因）'), explicit)
    }
    try {
      return buildResult(body, star, raw, flags, env)
    } catch (e) {
      return declineErr('HS_DATA_INVALID', '上游返回数据结构异常：' + String((e && e.message) || e), explicit)
    }
  }
}
