'use strict'
// 生肖运势插件（文件夹插件标准入口，ShowAPI 2219-1）。
//
// 与 recipe-showapi / news-showapi / poetry-showapi / horoscope-showapi /
// acrostic-showapi / poison-soup-showapi 等既有在线插件共用同一份 showapiAppKey
// 凭据：2219 与 1164 / 109 / 1620 / 872 / 950 / 2784 的鉴权完全一致 ——
// query 参数 appKey（AppKeyAuth in=query），无需 appSecret / 签名。填一次即可全部使用。
//
// 官方 OpenAPI 3.0（https://www.showapi.com/openapi/market/2219.yaml）逐字核实：
//   地址 https://route.showapi.com/2219-1?appKey={your_appKey}，paths 里只有 post
//   parameters（共 3 个，**全部 in: query**）：
//     · sx            required:true，描述逐字列出 shu/niu/hu/tu/long/she/ma/yang/hou/ji/gou/zhu
//     · needTomorrow  required:false，「1为需要（默认不需要）」
//     · needMonth     required:false，「1为需要（默认不需要）」
//   security: AppKeyAuth(type=apiKey, in=query, name=appKey)
//   x-read-timeout / x-connect-timeout = 15（故 manifest.network.timeoutMs = 15000）
//   外层 showapi_res_code / showapi_res_error / showapi_res_id / showapi_fee_num
//   业务体 showapi_res_body: { ret_code: 0 成功 / 其它失败, remark, shenxiao, sx,
//                             day, tomorrow, month }
//
// 【关键正确性点】官方三个业务参数全部标 in: query，因此走 spec.query 而不是 POST
// 表单体。项目里 lunar-showapi 的 ymd 曾有「旧版误放 POST 表单」的真实修复先例；
// 主程序 pluginRuntime.makeRequestJson 会透传 spec.query，与 appKey 一起拼进 URL。
// 故本插件 spec.query = officialQuery(p)，spec.form 恒为 {}。
//
// 诚实边界（本插件最容易出错、也最必须守住的一条）：
//   产品页写「可获取每日每月运势，包括桃花、事业、财运等，以及 12 生肖注意事项、
//   开运转运小窍门，提供个性化运势指导」，这些全是**上游返回字段的内容描述**：
//     · 桃花   = day/month 的 love_txt + love_star
//     · 事业   = career_txt + career_star，财运 = money_txt + money_star
//     · 注意事项 / 开运窍门 = day 的 lucky_* 与 month 的 advice_txt / summary_txt
//   官方没有任何 topic / type / dimension / scene 参数，也**不能按维度查询**。
//   因此：只逐字展示上游真实返回的字段，绝不传文档外参数、绝不本地筛选或补写运势、
//   绝不内置任何运势语料。「每日每月」是查询范围（day/tomorrow/month），不是本地缓存；
//   官方页面写的是「每两小时更新12生肖最新运势」，本插件不缓存、每次点击都真调一次。
//
// 契约：
//   run(input, ctx)  → { ok:true, data:<zodiac-horoscope/v1> } 或 { ok:false, error, data:{decline} }
//   claim(input, ctx)→ boolean（QQ 入站消息认领，见 pluginRuntime.claimPlugin）
//   ctx.requestJson 由主程序按 manifest.network 注入，唯一可见的外部能力；
//   AppKey 由主程序注入请求，插件永远拿不到明文。
//
// 不编造原则：
//   · sx 必填：用户不给生肖就返回引导，绝不默认猜「鼠」或按当天生肖推算；
//   · 运势文字 / 指数只取上游对应周期对象，逐字原样输出，不改写 / 不补句 / 不美化；
//   · 缺凭据 / 系统级或业务级错误 / 对应周期对象缺失 / 请求异常 → 逐字回原因或静默放行；
//   · 内置语料清单为空（data/notes.json builtinReadings: []），不存在任何兜底运势文案。

const SCHEMA = 'zodiac-horoscope/v1'
const PATH = '/2219-1'
const CREDENTIAL = 'showapiAppKey'
const MAX_LEN = 40

const DISCLAIMER = '生肖运势属民俗娱乐内容，全部文字与指数逐字来自在线服务，不构成任何决策、投资、健康或情感建议，请按需取用。'

// 12 生肖：拼音逐字取自官方 sx 参数描述，中文名与顺序按官方示例「申猴 = hou」对齐。
const ZODIACS = [
  { cn: '鼠', pinyin: 'shu', label: '🐭 鼠' },
  { cn: '牛', pinyin: 'niu', label: '🐮 牛' },
  { cn: '虎', pinyin: 'hu', label: '🐯 虎' },
  { cn: '兔', pinyin: 'tu', label: '🐰 兔' },
  { cn: '龙', pinyin: 'long', label: '🐲 龙' },
  { cn: '蛇', pinyin: 'she', label: '🐍 蛇' },
  { cn: '马', pinyin: 'ma', label: '🐴 马' },
  { cn: '羊', pinyin: 'yang', label: '🐑 羊' },
  { cn: '猴', pinyin: 'hou', label: '🐵 猴' },
  { cn: '鸡', pinyin: 'ji', label: '🐔 鸡' },
  { cn: '狗', pinyin: 'gou', label: '🐶 狗' },
  { cn: '猪', pinyin: 'zhu', label: '🐷 猪' }
]

// 周期 → 官方业务体里的对象名。默认「今日」不传任何可选参数（官方默认不需要）。
const PERIODS = {
  day: { key: 'day', label: '今日' },
  tomorrow: { key: 'tomorrow', label: '明日' },
  month: { key: 'month', label: '本月' }
}

// 字段清单逐字取自官方 OpenAPI 3.0 showapi_res_body.{day,tomorrow,month}.properties。
// label 里的中文是官方 description 原词（桃花 / 开运饰物 / 建议忠告 …），
// 只为展示分组，不参与请求、不表示可以按维度筛选。
const FIELD_MAPS = {
  day: [
    ['time', '时间'],
    ['love_txt', '爱情运势'], ['love_star', '爱情指数'],
    ['career_txt', '事业运势'], ['career_star', '事业指数'],
    ['money_txt', '财运运势'], ['money_star', '财运指数'],
    ['lucky_noble', '事业贵人'], ['lucky_jewelry', '开运饰物'],
    ['lucky_color', '幸运颜色'], ['lucky_num', '幸运位数'],
    ['lucky_direction', '开运方向']
  ],
  tomorrow: [
    ['time', '日期'],
    ['love_txt', '爱情运势'], ['love_star', '爱情指数'],
    ['career_txt', '事业运势'], ['career_star', '事业指数'],
    ['money_txt', '财运运势'], ['money_star', '财运指数']
  ],
  month: [
    ['time', '时间'],
    ['total_txt', '整体运势'], ['summary_txt', '总运'],
    ['love_txt', '爱情运势'], ['career_txt', '事业运势'], ['money_txt', '财运运势'],
    ['health_txt', '健康运势'], ['advice_txt', '建议忠告']
  ]
}
const STAR_KEYS = new Set(['love_star', 'career_star', 'money_star'])

// 显式意图前缀：必须以这些词开头且后接空白 / 标点 / 结尾才认领，绝不把闲聊当触发。
// 「🐲 生肖运势馆」是一级模块名（后面跟「馆」），不会命中，故子菜单链路不会被插件劫持。
const TRIGGERS = ['生肖运势', '属相运势', '生肖', '属相']
const TRIGGER_RE = /^(生肖运势|属相运势|生肖|属相)(?=[\s，,。.!！?？]|$)/
// 让位给其它在线插件的显式词：避免「生肖运势 白羊座」「生肖运势 黄历」这类串抢占别的业务。
// 12 星座名逐个列出（不能只写「星座」），星座运势插件靠直接发星座名触发。
// 「运势」不能进让位表：它就在本插件的触发词「生肖运势」里。
const STOP_RE = /(新闻|头条|热搜|菜谱|食谱|做法|怎么烧|健康|养生|解梦|梦见|周公|疾病|黄历|吉日|宜忌|吉时|吉神凶煞|一日全览|号码吉凶|测吉凶|星座|配对|白羊座|金牛座|双子座|巨蟹座|狮子座|处女座|天秤座|天蝎座|射手座|摩羯座|水瓶座|双鱼座|查诗|找诗人|朝代|诗人|诗词|藏头|藏尾|作诗|静夜思|毒鸡汤|反鸡汤|心灵砒霜)/

const ERR_MSG = {
  ZODIAC_NO_INTENT: '未识别到生肖运势意图，请以「生肖运势 / 生肖 / 属相」开头，例如「生肖运势 鼠 今日」',
  ZODIAC_INPUT_TOO_LONG: '触发指令不能超过 ' + MAX_LEN + ' 个字符',
  ZODIAC_NO_SX: '请指定生肖后再查询（如「生肖运势 鼠 今日」「生肖 龙 本月」）。sx 是官方必填参数，机器人不会替你默认猜一个生肖'
}

function textOf(input) {
  if (typeof input === 'string') return input
  if (!input || typeof input !== 'object') return ''
  for (const k of ['query', 'text', 'keyword', 'name', 'input', 'q', 'content']) {
    if (typeof input[k] === 'string' && input[k].trim()) return input[k]
  }
  return ''
}

/** 从用户补充串里找生肖：官方拼音优先（带词边界），其次第一个出现的中文生肖字。 */
function findZodiac(rest) {
  for (const z of ZODIACS) {
    const re = new RegExp('(^|[^a-z])' + z.pinyin + '(?=$|[^a-z])', 'i')
    if (re.test(rest)) return z
  }
  let best = null, bestIdx = Infinity
  for (const z of ZODIACS) {
    const i = rest.indexOf(z.cn)
    if (i >= 0 && i < bestIdx) { bestIdx = i; best = z }
  }
  return best
}

/** 周期：明日 > 本月 > 默认今日。今日不传任何可选参数，逐字对齐「默认不需要」。 */
function findPeriod(rest) {
  if (/(明日|明天|次日|tomorrow)/i.test(rest)) return 'tomorrow'
  if (/(本月|这个月|月运|month)/i.test(rest)) return 'month'
  return 'day'
}

/**
 * 解析触发词 / 生肖 / 周期。纯函数。
 *   空串合法（桌面插件中心试运行 → explicit:false），但**不产生 sx**，run 会 fail-closed 给引导；
 *   非空但无显式触发词 / 撞上别的业务 → {error}，不消耗 API 额度。
 */
function parseQuery(text) {
  const t = String(text == null ? '' : text).trim().replace(/\s+/g, ' ')
  if (!t) return { trigger: '', sx: '', cn: '', period: 'day', periodLabel: '今日', explicit: false }
  if (Array.from(t).length > MAX_LEN) return { error: 'ZODIAC_INPUT_TOO_LONG' }
  if (STOP_RE.test(t)) return { error: 'ZODIAC_NO_INTENT' }
  const m = t.match(TRIGGER_RE)
  if (!m) return { error: 'ZODIAC_NO_INTENT' }
  const rest = t.slice(m[0].length)
    .replace(/^[\s，,。.!！?？]+/, '')
    .replace(/[\s，,。.!！?？]+$/, '')
  const z = findZodiac(rest)
  const period = findPeriod(rest)
  return {
    trigger: m[1],
    sx: z ? z.pinyin : '',
    cn: z ? z.cn : '',
    zodiacLabel: z ? z.label : '',
    period,
    periodLabel: PERIODS[period].label,
    explicit: true
  }
}

/** QQ 入站消息认领：只有显式触发词才接管；空输入是桌面行为，不参与 QQ 认领。 */
function isZodiacIntent(input) {
  const t = textOf(input).trim()
  if (!t) return false
  const p = parseQuery(t)
  return !p.error && p.explicit === true
}

/**
 * 官方 query 参数：只可能包含 sx / needTomorrow / needMonth 三个 key，
 * 且 needTomorrow 与 needMonth 互斥、值恒为字符串 '1'。绝不追加文档外参数。
 */
function officialQuery(p) {
  const q = { sx: p.sx }
  if (p.period === 'tomorrow') q.needTomorrow = '1'
  if (p.period === 'month') q.needMonth = '1'
  return q
}

function declineErr(code, message, explicit) {
  return { ok: false, error: { code, message }, data: { decline: !explicit, available: [] } }
}

/**
 * 结果页键盘（2026-11-15）：与星座助手 periodKeyboard 同口径，参考它的「三周期 +
 * 返回」样式。返回「行数组」[[{label,data}]]（QQ 内联键盘契约：顶层是行、每行是
 * 按钮数组，最多 5 行 × 每行 3 钮）；返回扁平按钮数组会被 keyboard.js 当成空行，
 * QQ 一颗按钮都不显示（星座插件此前踩过这个坑）。
 *
 * · 三个周期按钮 data 是「生肖运势 <生肖> <周期>」自然指令，可被本插件 claim()
 *   原样接管，点一次真查一次，绝不复用/编造上一次的结果；
 * · 末行「返回挑选生肖」data='挑选生肖' 由静态命令层命中 custom_command，
 *   回到 12 生肖直选菜单，于是「换生肖」零会话状态、天然按人/按机器人隔离；
 * · 全程不写库、不缓存，与 zodiacModule 的 12 生肖直连按钮共用同一套触发串。
 */
function resultKeyboard(p) {
  const cn = String((p && p.cn) || '').trim()
  if (!cn) return []
  return [
    [
      { label: '🌞 今日运势', data: '生肖运势 ' + cn + ' 今日', enter: true },
      { label: '🌙 明日运势', data: '生肖运势 ' + cn + ' 明日', enter: true },
      { label: '📅 本月运势', data: '生肖运势 ' + cn + ' 本月', enter: true }
    ],
    [{ label: '🔙 返回挑选生肖', data: '挑选生肖', enter: true }]
  ]
}

function makeSources(env, p) {
  return [
    {
      type: 'remote-api',
      path: 'route.showapi.com' + PATH,
      note: '本次真实调用：2219-1 生肖运势（query: ' + JSON.stringify(officialQuery(p)) +
        '），showapi_res_id=' + String((env && env.showapi_res_id) || '（上游未提供）')
    },
    {
      type: 'remote-doc',
      path: 'www.showapi.com/openapi/market/2219.yaml',
      note: '官方 OpenAPI 3.0：3 个参数全部 in:query，无按主题 / 按维度筛选参数；运势文字与指数全部来自上游，不本地生成'
    }
  ]
}

/** 把上游某周期对象逐字映射成展示行；未知 key 原样收进 extra，绝不补写官方没有的字段。 */
function mapSection(section, period) {
  const fields = []
  const used = new Set()
  for (const [key, label] of FIELD_MAPS[period]) {
    used.add(key)
    if (!Object.prototype.hasOwnProperty.call(section, key)) continue
    const raw = section[key]
    if (raw === null || raw === undefined || String(raw).trim() === '') continue
    fields.push({
      key, label,
      value: String(raw).trim(),
      star: STAR_KEYS.has(key)
    })
  }
  const extra = []
  for (const k of Object.keys(section)) {
    if (used.has(k)) continue
    const raw = section[k]
    if (raw === null || raw === undefined || String(raw).trim() === '') continue
    extra.push({ key: k, value: String(raw).trim() })
  }
  return { fields, extra }
}

function buildResult(env, p, body) {
  const section = (body[p.period] && typeof body[p.period] === 'object') ? body[p.period] : null
  if (!section) return null
  const mapped = mapSection(section, p.period)
  if (!mapped.fields.length && !mapped.extra.length) return null

  // 生肖中文名优先取上游 shenxiao；上游没给就退回请求里的中文生肖，并如实标注。
  const fromUpstream = typeof body.shenxiao === 'string' && body.shenxiao.trim()
  const shenxiao = fromUpstream ? body.shenxiao.trim() : p.cn
  const lines = []
  lines.push('# 🐲 生肖运势 · ' + (shenxiao || p.zodiacLabel) + ' · ' + p.periodLabel)
  lines.push('')
  // 2026-11-15 展示净化：QQ 回复面向终端用户，不出现接口编号 / 请求参数 /
  // 英文字段名 / 技术溯源行。真实调用信息只留在结构化 data.sources（插件中心内部用），
  // 上游字段名仍逐字保存在 data.fields[].key / data.extra[].key，一字不丢、只是不显示。
  for (const f of mapped.fields) {
    lines.push('- **' + f.label + '**：' + f.value +
      (f.star ? '　〔满分 5〕' : ''))
  }
  if (mapped.extra.length) {
    lines.push('')
    lines.push('**其它信息**')
    for (const e of mapped.extra) lines.push('- ' + e.value)
  }
  lines.push('')
  // 2026-11-15：换周期改由结果页按钮完成（见 resultKeyboard），正文不再堆文字指令提示。
  lines.push('—— 内容来源于网络，运势每两小时更新一次，仅供参考')
  lines.push(DISCLAIMER)
  const replyText = lines.join('\n').replace(/\n{3,}/g, '\n\n')
  const timeRow = mapped.fields.find(f => f.key === 'time')
  return {
    ok: true,
    data: {
      schema: SCHEMA,
      shenxiao,
      sx: p.sx,
      period: p.period,
      periodLabel: p.periodLabel,
      time: timeRow ? timeRow.value : '',
      fields: mapped.fields,
      extra: mapped.extra,
      resId: String((env && env.showapi_res_id) || ''),
      sources: makeSources(env, p),
      disclaimer: DISCLAIMER,
      replyText,
      keyboard: resultKeyboard(p)
    }
  }
}

module.exports = {
  claim: isZodiacIntent,
  isZodiacIntent, parseQuery, textOf, officialQuery, mapSection, buildResult, makeSources,
  resultKeyboard,
  SCHEMA, PATH, CREDENTIAL, MAX_LEN, DISCLAIMER, ZODIACS, PERIODS, FIELD_MAPS, STAR_KEYS,
  TRIGGERS, TRIGGER_RE, STOP_RE, ERR_MSG,

  async run(input, ctx) {
    const explicit = isZodiacIntent(input)
    const p = parseQuery(textOf(input))
    if (p.error) return declineErr(p.error, ERR_MSG[p.error] || '指令不合法', explicit)
    // sx 是官方 required:true 的唯一必填业务参数：用户不给生肖 → 引导，绝不默认猜。
    if (!p.sx) return declineErr('ZODIAC_NO_SX', ERR_MSG.ZODIAC_NO_SX, explicit)

    const c = ctx || {}
    if (typeof c.requestJson !== 'function') {
      return declineErr('HTTP_NOT_AVAILABLE', '主程序未提供受控 HTTP 通道，在线生肖运势不可用（插件不能自行联网）', explicit)
    }
    let r = null
    try {
      // 官方 3 个业务参数全部 in:query ⇒ 走 spec.query；POST 表单体恒空。
      // appKey 由主程序注入 query，插件不传、也拿不到明文。
      r = await c.requestJson({
        path: PATH, method: 'POST', credential: CREDENTIAL,
        query: officialQuery(p), form: {}
      })
    } catch (e) {
      return declineErr('ZODIAC_REQUEST_ERROR', '生肖运势请求异常：' + String((e && e.message) || e), explicit)
    }
    if (!r || !r.ok) {
      const code = r && r.error ? String(r.error.code || 'ZODIAC_HTTP_ERROR') : 'ZODIAC_HTTP_ERROR'
      const msg = r && r.error ? String(r.error.message || '') : '外部请求未返回内容'
      return declineErr(code, msg, explicit)
    }
    const env = (r.data && typeof r.data === 'object') ? r.data : {}
    if (env.showapi_res_code !== undefined && env.showapi_res_code !== null &&
        Number(env.showapi_res_code) !== 0) {
      return declineErr('SHOWAPI_RES_CODE', 'ShowAPI 返回错误 ' + String(env.showapi_res_code) + '：' +
        String(env.showapi_res_error || '（上游未给出原因）'), explicit)
    }
    const body = (env.showapi_res_body && typeof env.showapi_res_body === 'object') ? env.showapi_res_body : {}
    if (Number(body.ret_code) !== 0) {
      return declineErr('ZODIAC_FAIL', '生肖运势查询失败：' +
        String(body.remark || '（上游未给出原因，ret_code=' + String(body.ret_code) + '）'), explicit)
    }
    const built = buildResult(env, p, body)
    if (!built) {
      return declineErr('ZODIAC_NO_SECTION', '上游未返回 ' + p.periodLabel + '运势（showapi_res_body.' +
        p.period + ' 缺失或为空），请稍后重试', explicit)
    }
    return built
  }
}
