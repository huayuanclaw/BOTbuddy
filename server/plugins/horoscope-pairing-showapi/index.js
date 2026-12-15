'use strict'
// 在线星座配对插件（文件夹插件标准入口，ShowAPI 星座配对 872-2）。
//
// 与 recipe-showapi / news-showapi / health-showapi / dream-showapi / disease-showapi /
// hotsearch-showapi / poetry-showapi / lunar-showapi / number-fortune-showapi /
// horoscope-showapi 共用同一份 showapiAppKey 凭据：ShowAPI 对 872-2 / 872-1 与
// 1164 / 109 / 90 / 1601 / 546 / 3628 / 1620 / 856 / 1617 的鉴权完全一致——
// 都是 query 参数 appKey，无需 appSecret / 签名。因此「第三方 API Keys / 在线数据源」
// 里填一次 AppKey，菜谱、新闻、健康、解梦、疾病、热搜、诗词、黄历、号码吉凶、星座运势、
// 星座配对十五者都能用。
//
// 接口（OpenAPI 3.0 逐字核实，route.showapi.com/872-2，POST + form）：
//   参数：star1 / star2（12 星座英文值，必填）、gender1 / gender2（1=男 0=女，必填）
//   业务体 showapi_res_body：proportion（配对比重，如 "54:46"）、affection（亲情）、
//     love（爱情）、married（婚姻）、friendship（友情）、lqxy（两情相悦）、forever（天长地久）、
//     match（综合配对指数，如 "70分"）、predestination（缘分解析）、suggest（恋爱建议）、
//     info（其它建议）、match_case（配对示例）、attention（注意事项）、review（速配点评）、
//     grxz1 / grxz2（星座中文名）、gender1 / gender2（"男"/"女"）、star1 / star2（英文值）、
//     remark、ret_code
//
// 官方接入点说明逐字：「星座配对可根据您和另一半的星座，提供未来发展趋势及方向的参考信息，
//   数据结果仅供娱乐参考」。
//
// 模式：单接入点。QQ 里说出「白羊座 配 金牛座」「白羊男和金牛女配对」即触发。
//   性别是上游必填参数：用户写明则用其真实值；未写明按「男 / 女」默认组合查询，并在
//   genderNote 与 replyText 中如实标注这是默认值（不是上游返回、不是编造，是显式查询约定）。
//
// 契约：
//   run(input, ctx) → { ok:true, data:<horoscope-pairing/v1> } 或 { ok:false, error, data:{decline} }
//   claim(input, ctx) → boolean（QQ 入站消息认领，见 pluginRuntime.claimPlugin）
//   ctx.requestJson 由主程序按 manifest.network 注入，唯一可见的外部能力；
//   AppKey 主程序注入请求，插件永远拿不到明文。
//
// 不编造原则：
//   · 上游字段缺失 → 逐项标「（上游未提供）」，不补占位值；
//   · 0 命中 / 缺凭据 / 上游错误 / 只给一个星座 → 原样逐字回，不编演示结果；
//   · 娱乐声明：返回内容固定带 disclaimer（官方标注仅供娱乐参考），
//     这是负责任的诚实声明，不是伪造的上游限制。

const SCHEMA = 'horoscope-pairing/v1'
const PATH = '/872-2'
const CREDENTIAL = 'showapiAppKey'
const MAX_LEN = 60

// 娱乐诚实声明：官方接入点说明逐字标注「数据结果仅供娱乐参考」。
const DISCLAIMER = '星座配对内容来源于网络公开数据，官方标注「数据结果仅供娱乐参考」；配对指数与缘分解析属民俗娱乐说法，仅供娱乐参考，不构成任何婚恋、情感或决策建议，请理性看待。'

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
const STAR_PATTERN = STAR_KEYS.map(escapeRe).join('|')
// 每次新建正则实例，避免带 g 标志的 lastIndex 跨调用污染（守卫会反复调用 claim / findStars）。
function starRegex() { return new RegExp(STAR_PATTERN, 'g') }

// 同星座配对识别（2026-11-16）：findStars 按英文值去重，导致「白羊座 配 白羊座」只剩 1 个星座、
// 被 HP_NO_SECOND_STAR 误拦。这里只认「同一个完整星座名（带『座』）出现 ≥2 次」——第二步按钮
// data 是 pairQueryFor(A,A)=「A座 配 A座」，两个都是完整名，能命中；而「白羊座和白羊」「处女座和处女」
// 是「完整名 + 简称」，完整名只出现 1 次，不命中，仍保持去重语义（守卫 D15 / 运势 D12 不翻红）。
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

// 从文本里按出现顺序找出所有星座（去重），返回英文值数组。长名优先（"白羊座" 先于 "白羊"）。
function findStars(text) {
  const arr = String(text || '').match(starRegex()) || []
  const seen = new Set()
  const out = []
  for (const k of arr) {
    const en = STAR_TO_EN[k]
    if (en && !seen.has(en)) { seen.add(en); out.push(en) }
  }
  return out
}

// 解析性别：必须先把星座名整段剔除，否则「处女座」的「女」、「女生」等会被误读成性别。
// 识别顺序按文本出现顺序，返回 '1'(男) / '0'(女) 数组；未写明返回空数组。
function extractGenders(text) {
  const stripped = String(text || '').replace(starRegex(), ' ')
  const arr = stripped.match(/男|女|男生|女生|男孩|女孩|♂|♀/g) || []
  const out = []
  for (const g of arr) {
    if (/女|♀/.test(g)) out.push('0')
    else out.push('1')
  }
  return out
}
function genderLabel(g) { return g === '1' ? '男' : (g === '0' ? '女' : '（未标注）') }

// 显式配对词。注意：不把裸「缘分」「缘份」当配对词——872-1 的 month 对象本就有
// yfxz「缘份星座」字段，「白羊座 缘份星座」属于运势查询，应让位给 horoscope-showapi。
const PAIRING_WORDS = /(配对|速配|匹配|相配|配不配|配吗|合不合|合得来|在一起|情侣|cp|cp感|速配指数|配对指数|合盘|和谁|跟谁|缘分解析)/i

// 让位给其它在线插件的显式意图词（与 horoscope-showapi 口径一致）。
const DEFER_RE = /(新闻|头条|热搜|菜谱|食谱|做法|怎么烧|怎么炒|健康|养生|保健|解梦|梦见|周公|疾病|诗词|唐诗|宋词|元曲|黄历|老黄历|万年历|黄道吉日|宜忌|择日|吉日|冲煞|号码吉凶|吉凶|测吉凶|手机吉凶|车牌吉凶|QQ吉凶|公司吉凶|姓名打分)/

// QQ 入站认领：两个不同星座 或 同一完整星座两次（同星座配对）或 单星座 + 显式配对词。
// 单星座且无配对词一律返回 false，让位给 horoscope-showapi（绝不抢运势）。
function isPairingIntent(input) {
  const t = textOf(input).trim()
  if (!t) return false
  if (DEFER_RE.test(t)) return false
  const stars = findStars(t)
  if (stars.length >= 2) return true
  if (sameSignPairEn(t)) return true // 同星座配对：「白羊座 配 白羊座」去重后仅 1 星座，这里补认领
  if (stars.length === 1 && PAIRING_WORDS.test(t)) return true
  return false
}

function declineErr(code, message, explicit) {
  return { ok: false, error: { code, message }, data: { decline: !explicit, available: [] } }
}

function pick(v, empty) {
  const s = String(v == null ? '' : v).trim()
  return s || (empty === undefined ? '（上游未提供）' : empty)
}
// 不再截断：用户明确要求「显示全部内容」，长文本（速配点评 / 缘分解析 / 恋爱建议 /
// 注意事项 / 配对示例 / 其它建议）完整保留。单条配对回复若超出 QQ Markdown 1800 字上限，
// 由主程序 pluginMessage.clipAtLine 在「整行」粒度优雅降级（不会留下半截 markdown 链接），
// 插件层不再自行裁剪、不再追加「已省略」。
function clip(s) {
  return String(s == null ? '' : s)
}

function makeSources(form, env) {
  return [
    {
      type: 'remote-api',
      path: 'route.showapi.com' + PATH,
      note: '本次真实调用：872-2 星座配对，star1=' + form.star1 + ' gender1=' + form.gender1 +
        ' star2=' + form.star2 + ' gender2=' + form.gender2 + '，showapi_res_id=' + String(env && env.showapi_res_id || '（上游未提供）')
    },
    {
      type: 'remote-doc',
      path: 'www.showapi.com/apis/horoscope-pairing-872-2',
      note: '接口字段口径来自官方 OpenAPI 文档；官方接入点说明标注「数据结果仅供娱乐参考」'
    }
  ]
}

function buildResult(body, form, genderNote, raw, env) {
  const star1 = pick(body.star1, form.star1)
  const star2 = pick(body.star2, form.star2)
  const label1 = EN_TO_CN[form.star1] || form.star1
  const label2 = EN_TO_CN[form.star2] || form.star2
  const g1 = pick(body.gender1, genderLabel(form.gender1))
  const g2 = pick(body.gender2, genderLabel(form.gender2))

  const result = {
    schema: SCHEMA,
    query: raw,
    star1, star2, starLabel1: label1, starLabel2: label2,
    gender1: g1, gender2: g2,
    requestGender1: form.gender1, requestGender2: form.gender2,
    genderNote,
    proportion: pick(body.proportion),
    love: pick(body.love),
    married: pick(body.married),
    affection: pick(body.affection),
    friendship: pick(body.friendship),
    lqxy: pick(body.lqxy),
    forever: pick(body.forever),
    match: pick(body.match),
    predestination: pick(body.predestination),
    suggest: pick(body.suggest),
    info: pick(body.info),
    matchCase: pick(body.match_case),
    attention: pick(body.attention),
    review: pick(body.review),
    grxz1: pick(body.grxz1),
    grxz2: pick(body.grxz2),
    remark: pick(body.remark),
    sources: makeSources(form, env),
    disclaimer: DISCLAIMER,
    summary: label1 + ' × ' + label2 + ' 星座配对'
  }
  result.replyText = replyText(result)
  return { ok: true, data: result }
}

function replyText(r) {
  const lines = []
  lines.push('💞 **' + r.starLabel1 + ' × ' + r.starLabel2 + ' 星座配对**')
  lines.push('')
  lines.push('查询组合：' + r.starLabel1 + '（' + r.gender1 + '） × ' + r.starLabel2 + '（' + r.gender2 + '）')
  lines.push('⚠️ ' + r.genderNote)
  lines.push('')
  lines.push('🎯 综合配对指数：**' + r.match + '**　配对比重：' + r.proportion)
  lines.push('')
  lines.push('**各项配对指数**')
  lines.push('- 爱情 ' + r.love + '　婚姻 ' + r.married + '　两情相悦 ' + r.lqxy)
  lines.push('- 亲情 ' + r.affection + '　友情 ' + r.friendship + '　天长地久 ' + r.forever)
  if (r.review !== '（上游未提供）') { lines.push(''); lines.push('💬 速配点评：' + clip(r.review)) }
  if (r.predestination !== '（上游未提供）') { lines.push(''); lines.push('🔮 **缘分解析**'); lines.push(clip(r.predestination)) }
  if (r.suggest !== '（上游未提供）') { lines.push(''); lines.push('💡 **恋爱建议**'); lines.push(clip(r.suggest)) }
  if (r.attention !== '（上游未提供）') { lines.push(''); lines.push('⚠️ **注意事项**'); lines.push(clip(r.attention)) }
  if (r.matchCase !== '（上游未提供）') { lines.push(''); lines.push('📖 **配对示例**'); lines.push(clip(r.matchCase)) }
  if (r.info !== '（上游未提供）') { lines.push(''); lines.push('📝 **其它建议**'); lines.push(clip(r.info)) }
  lines.push('')
  lines.push('—— 内容来源于网络，上游标注「数据结果仅供娱乐参考」')
  lines.push(DISCLAIMER)
  return lines.join('\n')
}

module.exports = {
  claim: isPairingIntent,
  isPairingIntent, findStars, sameSignPairEn, extractGenders, genderLabel,
  STAR_TO_EN, EN_TO_CN, STAR_KEYS, PAIRING_WORDS, DEFER_RE,
  SCHEMA, PATH, CREDENTIAL, MAX_LEN, DISCLAIMER,
  async run(input, ctx) {
    const explicit = isPairingIntent(input)
    const raw = textOf(input)
    if (!raw) return declineErr('HP_INPUT_EMPTY', '请输入要配对的两个星座，例如「白羊座 配 金牛座」', explicit)
    if (raw.length > MAX_LEN) {
      return declineErr('HP_INPUT_TOO_LONG', '星座配对指令不能超过 ' + MAX_LEN + ' 个字符', explicit)
    }
    let stars = findStars(raw)
    if (stars.length === 0) {
      return declineErr('HP_NO_STAR', '没认出星座，请说出十二星座中的两个（如「白羊座 配 金牛座」）', explicit)
    }
    // 同星座配对：「白羊座 配 白羊座」findStars 去重后只剩 1 个，补成两个相同星座再走正常查询链路。
    if (stars.length < 2) {
      const sameEn = sameSignPairEn(raw)
      if (sameEn) stars = [sameEn, sameEn]
    }
    if (stars.length < 2) {
      return declineErr('HP_NO_SECOND_STAR', '星座配对需要两个星座，当前只识别到「' +
        (EN_TO_CN[stars[0]] || stars[0]) + '」，请补上另一个星座，例如「' +
        (EN_TO_CN[stars[0]] || stars[0]) + ' 配 金牛座」', explicit)
    }
    const c = ctx || {}
    if (typeof c.requestJson !== 'function') {
      return declineErr('HTTP_NOT_AVAILABLE', '主程序未提供受控 HTTP 通道，在线配对不可用（插件不能自行联网）', explicit)
    }

    // 性别是上游必填参数：写明则用真实值，缺省按「男 / 女」默认组合并如实标注为默认值。
    const gs = extractGenders(raw)
    let g1, g2, genderNote
    if (gs.length >= 2) {
      g1 = gs[0]; g2 = gs[1]
      genderNote = '已按你写明的性别查询（' + genderLabel(g1) + ' / ' + genderLabel(g2) + '）'
    } else if (gs.length === 1) {
      g1 = gs[0]; g2 = (g1 === '1' ? '0' : '1')
      genderNote = '只识别到一个性别（' + genderLabel(g1) + '），另一个按相反性别默认；可写明「白羊男 配 金牛女」精确查询'
    } else {
      g1 = '1'; g2 = '0'
      genderNote = '未指定性别，本次按「男 / 女」默认组合查询；可写明「白羊男 配 金牛女」精确查询'
    }
    const form = { star1: stars[0], gender1: g1, star2: stars[1], gender2: g2 }

    let r = null
    try {
      r = await c.requestJson({ path: PATH, method: 'POST', credential: CREDENTIAL, form })
    } catch (e) {
      return declineErr('HP_REQUEST_ERROR', '星座配对查询异常：' + String((e && e.message) || e), explicit)
    }
    if (!r || !r.ok) {
      const code = r && r.error ? String(r.error.code || 'HP_HTTP_ERROR') : 'HP_HTTP_ERROR'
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
      return declineErr('HP_FAIL', '星座配对查询失败：' + String(body.remark || body.msg || '（上游未给出原因）'), explicit)
    }
    try {
      return buildResult(body, form, genderNote, raw, env)
    } catch (e) {
      return declineErr('HP_DATA_INVALID', '上游返回数据结构异常：' + String((e && e.message) || e), explicit)
    }
  }
}
