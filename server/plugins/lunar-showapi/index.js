'use strict'
// 在线黄历插件（文件夹插件标准入口，ShowAPI 黄历 856）。
//
// 2026-11-10 升级（三接入点 + 二级菜单 + ymd 改 query + 一日全览）：
//   · 官方 market/856.yaml 逐字核实：856 共有 /856-2 黄历、/856-3 吉时、/856-4 吉神凶煞
//     三个接入点，旧版「官方文档未逐字给出 856-3 / 856-4 响应字段结构」的结论不成立，
//     本版按官方 YAML 逐字段接入，绝不编造未声明字段。
//   · 官方三个接入点的 ymd 均标 `in: query`（required: true），旧版误放 POST 表单；
//     主程序 pluginRuntime.makeRequestJson 已透传 spec.query，本版改为 query: { ymd }。
//   · 一级菜单「📅 黄历查询」不再直接发固定查询「黄历」，改进同名二级菜单；
//     三种能力 + 一日全览（真调三条路径）都可带任意日期。
//   · 长回复按 QQ 单条上限截取时保留末尾来源与民俗免责声明，并预留桥接层 label 空间。
//
// 与 recipe-showapi / news-showapi / health-showapi / dream-showapi / disease-showapi /
// hotsearch-showapi / poetry-showapi / number-fortune-showapi / horoscope-showapi /
// horoscope-pairing-showapi 共用同一份 showapiAppKey 凭据：ShowAPI 对 856 与
// 1164 / 109 / 90 / 1601 / 546 / 3628 / 1620 / 1617 / 872 的鉴权完全一致——都是 query 参数 appKey，
// 无需 appSecret / 签名。因此「第三方 API Keys / 在线数据源」里填一次 AppKey，
// 菜谱、新闻、健康、解梦、疾病、热搜、诗词、黄历、号码吉凶、星座运势、星座配对十五者都能用。
//
// 官方产品说明（逐字）：「提供黄历信息，辅助您规划日常生活和重要事宜，例如选择吉日、避免冲煞。」
//
// 接入点（OpenAPI 3.0 逐字核实 https://www.showapi.com/openapi/market/856.yaml）：
//   /856-2 黄历        「黄历查询API接入点，提供自1901年1月1日起至当前年份的时间范围查询服务。」
//                      ymd 必填 in:query（格式 yyyyMMdd）
//                      → showapi_res_body{ ret_code, nongli, zhishen, jieqi24, nayin, tszf,
//                         shengxiao, rulueli, xsyj, xingzuo, ganzhi, dizhi, pzbj, zhiri, msg,
//                         gongli, jsyq, ji, jieri, qixiang, chongsha, yi, wxcy }
//   /856-3 吉时        「吉时查询API接入点覆盖1901年1月1日至当前年份的时间范围，可查询该时段内的吉时信息。」
//                      ymd 必填 in:query
//                      → 12 时辰对象 zi/chou/yin/mao/chen/si/wu/wei/shen/you/xu/hai，
//                        官方展开 zi 的字段 {jixiong 吉凶, jishen 吉神, shijian 时间,
//                        xiongshen 凶神, shichong 时冲, shizhu 时柱}，其余时辰官方只标 properties:{}，
//                        本版按上游对象自身键逐项原样展示，绝不补写官方未给的字段。
//   /856-4 吉神凶煞    「吉神凶煞查询API接入点，可查询从1901年1月1日至当前年份的数据。」
//                      ymd 必填 in:query
//                      → 31 个业务字段（月支 / 月七煞 / 犯太岁 / 财神 / 推荐吉时 / 太岁位 等）+ ret_code / msg，
//                        全部逐字映射，未识别 key 原样收进 extraLines。
//
// 模式分派（claim 只认显式黄历意图，绝不认领闲聊 / 新闻 / 菜谱 / 健康 / 解梦 / 疾病 / 诗词）：
//   lunar    查黄历 <日期> / 黄历 / 黄道吉日…     → /856-2
//   jishi    查吉时 <日期> / 吉时                  → /856-3
//   shensha  吉神凶煞 <日期>                      → /856-4
//   all      一日全览 <日期> / 黄历全览            → 依次真调 /856-2 + /856-3 + /856-4
//   未给日期一律用今天；非法日期（上游 ret_code != 0）如实回原因，绝不编造黄历。
//
// 契约：
//   run(input, ctx) → { ok:true, data:<lunar/v1> } 或 { ok:false, error, data:{decline} }
//   claim(input, ctx) → boolean（QQ 入站消息认领，见 pluginRuntime.claimPlugin）
//   ctx.requestJson 由主程序按 manifest.network 注入，唯一可见的外部能力；
//   AppKey 主程序注入请求，插件永远拿不到明文。
//
// 不编造原则（上游字段逐字映射）：
//   · 上游字段缺失 → 逐项标「（上游未提供）」/「-」，不补占位值；
//   · 0 命中 / 缺凭据 / 上游错误 / 非法日期 → 原样逐字回，不编演示黄历；
//   · 民俗声明：返回内容固定带 disclaimer（吉凶宜忌属民俗说法，仅供参考），
//     这是负责任的诚实声明，不是伪造的上游限制。
//
// decline：黄历是显式意图（QQ 里只有 claim 认领的消息才会进 run，而 claim 只认黄历词），
//   因此失败时 decline=false，如实把原因回给用户；绝不静默放行把闲聊变成「插件查询失败」。

const SCHEMA = 'lunar/v1'
const PATH = '/856-2'
const PATH_JISHI = '/856-3'
const PATH_SHENSHA = '/856-4'
const CREDENTIAL = 'showapiAppKey'
const MAX_LEN = 60
const MAX_REPLY_CHARS = 1800
const FORMAT_LABEL_RESERVE = 64

// 民俗诚实声明：黄历吉凶属民俗说法，仅供参考，不构成择日 / 婚嫁 / 动土等决策建议。
const DISCLAIMER = '黄历内容来源于网络公开数据，仅供传统民俗文化参考，不构成任何择日、婚嫁、动土等决策建议；吉凶宜忌属民俗说法，请理性看待。'

// 长前缀必须排在短前缀之前，否则「一日全览」会被「黄历」等截坏。
const CMD_ALL = ['一日全览', '黄历全览']
const CMD_JISHI = ['查吉时', '吉时']
const CMD_SHENSHA = ['吉神凶煞', '查吉神', '吉神']
const CMD_LUNAR = ['查黄历', '黄历']

// 官方 856-3 的 12 时辰键与中文名（官方 YAML 逐个列出）。
const HOUR_KEYS = [
  ['zi', '子时'], ['chou', '丑时'], ['yin', '寅时'], ['mao', '卯时'],
  ['chen', '辰时'], ['si', '巳时'], ['wu', '午时'], ['wei', '未时'],
  ['shen', '申时'], ['you', '酉时'], ['xu', '戌时'], ['hai', '亥时']
]
// 官方只展开 zi 的六个字段；其余时辰若上游返回同名键也按此标注，未知键原样展示。
const HOUR_LABELS = {
  jixiong: '吉凶', jishen: '吉神', shijian: '时间',
  xiongshen: '凶神', shichong: '时冲', shizhu: '时柱'
}
// 官方 856-4 逐字列出的业务字段（key + 中文描述），跳过 ret_code / msg。
const SHENSHA_FIELDS = [
  ['yuezhi', '月支'], ['yueqisha', '月七煞'], ['fantaisui', '犯太岁'], ['esbx', '二十八宿'],
  ['caishen', '财神'], ['yuesansha', '月三煞'], ['niansansha', '年三煞'], ['jiuxing', '九星'],
  ['nianqisha', '年七煞'], ['wuhou', '物候'], ['rilu', '日禄'], ['rikongwang', '日空亡'],
  ['zhongdong', '仲冬'], ['niankongwang', '年空亡'], ['suipowei', '岁破位'], ['risansha', '日三煞'],
  ['niantaisui', '年太岁'], ['zhishen12', '十二值神'], ['zhiri12', '十二值日'], ['tjjs', '推荐吉时'],
  ['yueling', '月令'], ['riqisha', '日七煞'], ['xishen', '喜神'], ['yinguishen', '阴贵神'],
  ['fushen', '福神'], ['yuexiang', '月相'], ['yuekongwang', '月空亡'], ['yangguishen', '阳贵神'],
  ['yjgx', '易经卦象'], ['liuyao', '六曜'], ['taisuiwei', '太岁位']
]

function textOf(input) {
  if (typeof input === 'string') return input
  if (!input || typeof input !== 'object') return ''
  for (const k of ['query', 'text', 'keyword', 'name', 'input', 'q', 'date']) {
    if (typeof input[k] === 'string' && input[k].trim()) return input[k]
  }
  return ''
}

// 唯一显式分派入口：四种能力都可带任意日期，不受内置词表限制。
function parseExplicit(input, raw) {
  const s = String(raw == null ? (typeof input === 'string' ? input : textOf(input)) : raw)
    .trim().replace(/\s+/g, ' ')
  if (!s) return null
  const m = s.match(/^(一日全览|黄历全览|吉神凶煞|查吉神|查吉时|查黄历|吉时|吉神|黄历)\s*(.*)$/)
  if (!m) return null
  const lead = m[1]
  const dateText = String(m[2] || '').trim()
  const mode = CMD_ALL.indexOf(lead) >= 0 ? 'all'
    : (CMD_JISHI.indexOf(lead) >= 0 ? 'jishi'
      : (CMD_SHENSHA.indexOf(lead) >= 0 ? 'shensha' : 'lunar'))
  return { mode, lead, dateText, ymd: extractYmd(dateText) }
}

function pathsOf(mode) {
  if (mode === 'jishi') return [PATH_JISHI]
  if (mode === 'shensha') return [PATH_SHENSHA]
  if (mode === 'all') return [PATH, PATH_JISHI, PATH_SHENSHA]
  return [PATH]
}

// 兼容旧的单参 parseIntent(raw) 与新的 parseIntent(input, raw)。
function parseIntent(input, raw) {
  if (raw === undefined && (typeof input === 'string' || input == null)) {
    raw = input == null ? '' : input
    input = null
  }
  const t = String(raw == null ? textOf(input) : raw).trim()
  const ex = parseExplicit(input, t)
  if (ex) return ex
  return { mode: 'lunar', lead: '', dateText: t, ymd: extractYmd(t) }
}

// 显式黄历意图：保守，绝不认领无黄历词的闲聊（如「你好」「今天天气」「红烧肉」「静夜思」）。
// 命中下列显式黄历词即认领；与解梦 / 健康 / 新闻 / 菜谱 / 诗词等其它在线插件用词无重叠。
const LUNAR_WORDS = [
  '黄历', '老黄历', '万年历', '黄道吉日', '今日宜忌', '宜忌', '择日', '吉日',
  '冲煞', '黄历运势', '黄历查询', '今日黄历', '黄历宜忌', '查黄历', '看黄历',
  '老黄历查询', '每日黄历', '通胜', '皇历', '黄历吉日'
]
function isLunarIntent(input) {
  const t = textOf(input).trim()
  if (!t) return false
  // 四种显式能力前缀直接认领（查吉时 / 吉神凶煞 / 一日全览 不含「黄历」二字也必须能进插件链）。
  if (parseExplicit(input, t)) return true
  // 让位给其它在线插件：含这些显式词的交给对应插件，避免抢认领。
  if (/(新闻|头条|热搜|热点|菜谱|食谱|做法|怎么烧|怎么炒|健康|养生|保健|解梦|梦见|周公|疾病|诗词|唐诗|宋词|元曲)/.test(t)) return false
  if (LUNAR_WORDS.some(w => t.indexOf(w) >= 0)) return true
  return false
}

// ── 日期解析：返回 yyyyMMdd 字符串，或 null（null 表示用今天） ──
function pad2(n) { return String(n).padStart(2, '0') }
function todayYmd() {
  const d = new Date()
  return d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate())
}
function isValidYmd(y, m, d) {
  if (y < 1901 || y > 2100) return false
  const dt = new Date(y, m - 1, d)
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d
}
function extractYmd(s) {
  const t = String(s || '')
  // 相对日期
  let delta = null
  if (/大后天/.test(t)) delta = 3
  else if (/后天/.test(t)) delta = 2
  else if (/(明天|明日)/.test(t)) delta = 1
  else if (/(昨天|昨日)/.test(t)) delta = -1
  else if (/前天/.test(t)) delta = -2
  if (delta !== null) {
    const d = new Date(); d.setDate(d.getDate() + delta)
    return d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate())
  }
  // 8 位数字 yyyymmdd（如 20260211）：整体截取后交给 isValidYmd 校验，避免逐段正则漏吃位数
  const m8 = t.match(/(?:19|20)\d{6}/)
  if (m8) {
    const v = m8[0]
    const y = +v.slice(0, 4), mo = +v.slice(4, 6), d = +v.slice(6, 8)
    if (isValidYmd(y, mo, d)) return v
  }
  // 中文 年月日（如 2026年2月11日）
  const mc = t.match(/(?:19|20)\d{2}年\d{1,2}月\d{1,2}日?/)
  if (mc) {
    const v = mc[0]
    const y = +v.slice(0, 4), mo = +v.match(/年(\d{1,2})/)[1], d = +v.match(/月(\d{1,2})/)[1]
    if (isValidYmd(y, mo, d)) return y + pad2(mo) + pad2(d)
  }
  // 分隔符 年月日（如 2026-02-11 / 2026/2/11 / 2026.2.11）
  const ms = t.match(/(?:19|20)\d{2}[-/.]\d{1,2}[-/.]\d{1,2}/)
  if (ms) {
    const parts = ms[0].split(/[-/.]/)
    const y = +parts[0], mo = +parts[1], d = +parts[2]
    if (isValidYmd(y, mo, d)) return y + pad2(mo) + pad2(d)
  }
  // 月日（无年份，用今年）
  const md = t.match(/\d{1,2}月\d{1,2}日?/)
  if (md) {
    const v = md[0]
    const mo = +v.match(/(\d{1,2})月/)[1], d = +v.match(/月(\d{1,2})/)[1]
    const y = new Date().getFullYear()
    if (isValidYmd(y, mo, d)) return y + pad2(mo) + pad2(d)
  }
  return null
}

function declineErr(code, message, explicit) {
  return { ok: false, error: { code, message }, data: { decline: !explicit, available: [] } }
}

function makeSources(paths, ymd, env) {
  const list = Array.isArray(paths) ? paths : [paths]
  const api = list.map(p => ({
    type: 'remote-api',
    path: 'route.showapi.com' + p,
    note: '本次真实调用：ymd=' + ymd + '，showapi_res_id=' + String(env && env.showapi_res_id || '（上游未提供）')
  }))
  api.push({
    type: 'remote-doc',
    path: 'www.showapi.com/apis/lunar-calendar-fortune-856',
    note: '接口字段口径来自官方 OpenAPI 文档；内容来源于网络，仅供传统民俗文化参考'
  })
  return api
}

function pick(v, empty) {
  const s = String(v == null ? '' : v).trim()
  return s || (empty === undefined ? '（上游未提供）' : empty)
}

// 只截中间正文，末尾三行（空行 / 来源 / 民俗免责声明）原样保留。
function clipReply(text) {
  if (text.length <= MAX_REPLY_CHARS - FORMAT_LABEL_RESERVE) return { text, truncated: false }
  const note = '\n\n…（上游返回内容较长，已按 QQ 单条消息上限截取；完整内容可在插件中心「试运行」查看，本软件不删改上游原文）'
  const lines = text.split('\n')
  const tail = lines.slice(-3).join('\n')
  const head = lines.slice(0, -3).join('\n')
  const budget = Math.max(0, MAX_REPLY_CHARS - FORMAT_LABEL_RESERVE - note.length - tail.length - 2)
  return { text: head.slice(0, budget) + note + '\n' + tail, truncated: true }
}

function tailLines() {
  // 对外文案零厂商名 / 零接口编号；真实来源只留在结构化 data.sources 里。
  return [
    '',
    '—— 内容来源于网络，仅供传统民俗文化参考，不构成决策建议',
    DISCLAIMER
  ]
}

// 官方 /856-2 逐字列出的业务字段（跳过系统字段）；其余 key 一律原样保留，不丢上游内容。
const LUNAR_KNOWN_KEYS = [
  'ret_code', 'msg', 'remark', 'nongli', 'zhishen', 'jieqi24', 'nayin', 'tszf',
  'shengxiao', 'rulueli', 'xsyj', 'xingzuo', 'ganzhi', 'dizhi', 'pzbj', 'zhiri',
  'gongli', 'jsyq', 'ji', 'jieri', 'qixiang', 'chongsha', 'yi', 'wxcy'
]
function lunarFields(body) {
  const b = (body && typeof body === 'object') ? body : {}
  return {
    gongli: pick(b.gongli, '-'), nongli: pick(b.nongli, '-'),
    shengxiao: pick(b.shengxiao, '-'), xingzuo: pick(b.xingzuo, '-'),
    ganzhi: pick(b.ganzhi, '-'), nayin: pick(b.nayin, '-'),
    zhishen: pick(b.zhishen, '-'), zhiri: pick(b.zhiri, '-'),
    chongsha: pick(b.chongsha, '-'), yi: pick(b.yi, '-'), ji: pick(b.ji, '-'),
    jsyq: pick(b.jsyq, '-'), xsyj: pick(b.xsyj, '-'), pzbj: pick(b.pzbj, '-'),
    tszf: pick(b.tszf, '-'), wxcy: pick(b.wxcy, '-'), jieri: pick(b.jieri, '-'),
    jieqi24: pick(b.jieqi24, '-'), qixiang: pick(b.qixiang, '-'),
    rulueli: pick(b.rulueli, '-'), dizhi: pick(b.dizhi, '-')
  }
}
// 上游未在官方 YAML 里声明的 key：原样列出，不编造中文名、不丢弃。
function lunarExtraLines(body) {
  const b = (body && typeof body === 'object') ? body : {}
  const out = []
  Object.keys(b).forEach(k => {
    if (LUNAR_KNOWN_KEYS.indexOf(k) >= 0) return
    const val = String(b[k] == null ? '' : b[k]).trim()
    if (!val) return
    out.push('· ' + k + '：' + val)
  })
  return out
}

function replyLunarText(f) {
  const lines = []
  lines.push('📅 **黄历 · ' + f.gongli + '**')
  lines.push('')
  lines.push('农历：' + f.nongli)
  lines.push('生肖：' + f.shengxiao + '　星座：' + f.xingzuo)
  lines.push('干支：' + f.ganzhi)
  lines.push('五行纳音：' + f.nayin)
  lines.push('值神：' + f.zhishen + '　值日：' + f.zhiri)
  lines.push('冲煞：' + f.chongsha)
  lines.push('')
  lines.push('✅【宜】' + f.yi)
  lines.push('❌【忌】' + f.ji)
  lines.push('')
  lines.push('🌟 吉神宜趋：' + f.jsyq)
  lines.push('⚠️ 凶神宜忌：' + f.xsyj)
  lines.push('📜 彭祖百忌：' + f.pzbj)
  lines.push('📍 胎神占方：' + f.tszf)
  lines.push('👕 五行穿衣：' + f.wxcy)
  if (f.jieri && f.jieri !== '-') lines.push('🎉 节日：' + f.jieri)
  if (f.jieqi24 && f.jieqi24 !== '-') lines.push('🌿 24节气：' + f.jieqi24)
  if (f.qixiang && f.qixiang !== '-') lines.push('🌤 气象：' + f.qixiang)
  if (f.rulueli && f.rulueli !== '-') lines.push('📆 儒略历：' + f.rulueli)
  if (f.dizhi && f.dizhi !== '-') lines.push('🔟 地支：' + f.dizhi)
  return lines.concat(tailLines()).join('\n')
}

// 856-3：官方只展开 zi 的六个字段，其余时辰按上游对象自身键逐项原样展示。
function jishiFields(body) {
  const b = (body && typeof body === 'object') ? body : {}
  const hours = {}, lines = [], extraKeys = []
  HOUR_KEYS.forEach(([key, label]) => {
    const v = b[key]
    if (!v || typeof v !== 'object' || Array.isArray(v)) {
      hours[key] = null
      lines.push('· ' + label + '：' + pick(v, '上游未提供'))
      return
    }
    const item = {}
    const parts = []
    Object.keys(v).forEach(k => {
      const val = String(v[k] == null ? '' : v[k]).trim()
      item[k] = val
      const name = HOUR_LABELS[k] || k
      if (!HOUR_LABELS[k]) extraKeys.push(label + '.' + k)
      parts.push(name + '：' + (val || '上游未提供'))
    })
    hours[key] = item
    lines.push('· **' + label + '**' + (parts.length ? '　' + parts.join('　') : '（上游未提供该时辰字段）'))
  })
  return { hours, lines, extraKeys }
}

// 856-4：官方 31 个业务字段逐字映射；未识别 key 原样收进 extraLines，不丢内容、不编造中文名。
function shenshaFields(body) {
  const b = (body && typeof body === 'object') ? body : {}
  const fields = {}, lines = [], extraLines = [], missing = []
  SHENSHA_FIELDS.forEach(([key, label]) => {
    const val = pick(b[key], '')
    fields[key] = val
    if (val) lines.push('· ' + label + '：' + val)
    else missing.push(label)
  })
  Object.keys(b).forEach(k => {
    if (k === 'ret_code' || k === 'msg' || SHENSHA_FIELDS.some(([kk]) => kk === k)) return
    const val = String(b[k] == null ? '' : b[k]).trim()
    if (!val) return
    fields[k] = val
    extraLines.push('· ' + k + '：' + val)
  })
  if (extraLines.length) lines.push('', '**上游其它字段（原样保留）**', ...extraLines)
  if (missing.length) lines.push('', '（上游未提供：' + missing.join(' / ') + '）')
  // extraLines 必须一并返回：v1.1.0 曾只在 lines 里展示、忘了挂进结构化结果，
  // 导致 manifest 声明的 shenshaExtraLines 恒为 undefined（真实缺陷，已修）。
  return { fields, lines, missing, extraLines }
}

function buildResult(mode, results, ymd, explicit) {
  const byPath = {}
  results.forEach(r => { byPath[r.path] = r })
  const lunar = byPath[PATH], jishi = byPath[PATH_JISHI], shensha = byPath[PATH_SHENSHA]
  const env = (lunar || results[0] || {}).env || {}
  const result = {
    schema: SCHEMA,
    mode,
    query: ymd,
    ymd: ymd,
    total: 1,
    paths: results.map(r => r.path),
    sources: makeSources(results.map(r => r.path), ymd, env),
    disclaimer: DISCLAIMER
  }
  const lines = []
  if (lunar) {
    const f = lunarFields(lunar.body)
    Object.assign(result, f)
    result.lunar = f
    result.summary = '黄历 · ' + f.gongli
    const extra = lunarExtraLines(lunar.body)
    result.lunarExtraLines = extra
    // 去掉黄历段自己的末尾三行（空行 / 来源 / 免责声明），统一由 tailLines 在最后补齐。
    lines.push('## 📅 黄历', ...replyLunarText(f).split('\n').slice(0, -3))
    if (extra.length) lines.push('', '**上游其它字段（原样保留）**', ...extra)
  }
  if (jishi) {
    const j = jishiFields(jishi.body)
    result.hours = j.hours
    result.hourExtraKeys = j.extraKeys
    if (lines.length) lines.push('')
    lines.push('## ⏰ 十二时辰吉凶', ...j.lines)
  }
  if (shensha) {
    const s = shenshaFields(shensha.body)
    result.shensha = s.fields
    result.shenshaExtraLines = s.extraLines
    result.shenshaMissing = s.missing
    if (lines.length) lines.push('')
    lines.push('## 🌟 吉神凶煞', ...s.lines)
  }
  if (!result.summary) result.summary = '黄历 · ' + ymd
  result.replyText = lines.concat(tailLines()).join('\n')
  return { ok: true, data: result }
}

module.exports = {
  claim: isLunarIntent,
  isLunarIntent, extractYmd, todayYmd, parseIntent, parseExplicit, pathsOf, clipReply,
  SCHEMA, PATH, PATH_JISHI, PATH_SHENSHA, CREDENTIAL, MAX_LEN, DISCLAIMER,
  MAX_REPLY_CHARS, CMD_ALL, CMD_JISHI, CMD_SHENSHA, CMD_LUNAR,
  async run(input, ctx) {
    const explicit = isLunarIntent(input)
    const raw = textOf(input)
    if (!raw) return declineErr('LUNAR_INPUT_EMPTY', '请输入黄历查询，例如「黄历」「今日黄历」「黄历 2026-02-11」「明天黄历」', explicit)
    if (raw.length > MAX_LEN) {
      return declineErr('LUNAR_INPUT_TOO_LONG', '黄历查询指令不能超过 ' + MAX_LEN + ' 个字符', explicit)
    }
    const c = ctx || {}
    if (typeof c.requestJson !== 'function') {
      return declineErr('HTTP_NOT_AVAILABLE', '主程序未提供受控 HTTP 通道，在线黄历不可用（插件不能自行联网）', explicit)
    }
    const intent = parseIntent(input, raw)
    const ymd = intent.ymd || extractYmd(raw) || todayYmd()
    const paths = pathsOf(intent.mode)
    const results = []
    for (const path of paths) {
      let r = null
      try {
        // 官方 856 三个接入点的 ymd 均标 in:query；主程序 makeRequestJson 会把它与 appKey 一起注入 URL。
        r = await c.requestJson({ path: path, method: 'POST', credential: CREDENTIAL, query: { ymd }, form: {} })
      } catch (e) {
        return declineErr('LUNAR_REQUEST_ERROR', '在线黄历查询异常：' + String((e && e.message) || e), explicit)
      }
      if (!r || !r.ok) {
        const code = r && r.error ? String(r.error.code || 'LUNAR_HTTP_ERROR') : 'LUNAR_HTTP_ERROR'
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
        const m = body.msg || body.remark || '（上游未给出原因，可能是日期格式不合法或超出可查范围）'
        return declineErr('LUNAR_DATE_INVALID', '黄历查询失败：' + String(m) + '（支持 1901-01-01 起的日期，格式 yyyyMMdd）', explicit)
      }
      results.push({ path, body, env })
    }
    try {
      const out = buildResult(intent.mode, results, ymd, explicit)
      if (out && out.ok && out.data && typeof out.data.replyText === 'string') {
        // 2026-11-15：未截断原文交给桥接层统一分屏；replyText 保留旧口径，互不干扰。
        out.data.displayText = out.data.replyText
        const clipped = clipReply(out.data.replyText)
        out.data.replyText = clipped.text
        out.data.truncated = clipped.truncated
      }
      return out
    } catch (e) {
      return declineErr('LUNAR_DATA_INVALID', '上游返回数据结构异常：' + String((e && e.message) || e), explicit)
    }
  }
}
