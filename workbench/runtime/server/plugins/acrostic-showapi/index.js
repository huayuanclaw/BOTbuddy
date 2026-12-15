'use strict'
// 藏头诗生成插件（文件夹插件标准入口，ShowAPI 950-1 藏头诗生成）。
//
// 与 recipe-showapi / news-showapi / poetry-showapi / horoscope-showapi 等既有在线插件
// 共用同一份 showapiAppKey 凭据：950-1 与 1164 / 109 / 1620 / 872 的鉴权完全一致 ——
// 都是 query 参数 appKey（AppKeyAuth in=query），无需 appSecret / 签名。
// 因此「第三方 API Keys / 在线数据源」里填一次 AppKey，本插件即可使用，零新增凭据字段。
//
// 官方 OpenAPI 3.0（https://www.showapi.com/openapi/market/950.yaml）逐字核实：
//   地址 https://route.showapi.com/950-1?appKey={your_appKey}，POST/GET + form-urlencoded
//   请求参数（4 个，均必填 String）：
//     num       '5'=五言 / '7'=七言
//     type      '1'藏头 / '2'藏尾 / '3'藏中 / '4'递增 / '5'递减
//     yayuntype '1'双句一压 / '2'双句押韵 / '3'一三四押
//     key       藏头诗中要包括的句子，最多八个字
//   返回 showapi_res_body: { ret_code: 0 表示成功, list: string[] 生成的多组诗句 }
//
// 关于「选词 / 押韵 / 褒贬优先」的诚实边界（绝不臆造参数）：
//   · 押韵   → 官方 yayuntype 三档，本插件真实映射；
//   · 选词   → 官方只提供 key（用户自己输入要藏的字句），本插件把用户输入的关键词原样传入；
//   · 褒贬优先 → 官方产品描述里的能力说明，OpenAPI 文档**没有**对应请求参数，
//                属上游生成模型的内置倾向；本插件不伪造开关、不本地改写诗句，
//                仅在「情书 / 祝福」等场景页引导用户选用合适的字词。
//   未验证 / 不存在的参数一个都不往上游传，避免无声失败或被上游忽略后假装已生效。
//
// 契约：
//   run(input, ctx)  → { ok:true, data:<acrostic/v1> } 或 { ok:false, error, data:{decline} }
//   claim(input, ctx)→ boolean（QQ 入站消息认领，见 pluginRuntime.claimPlugin）
//   ctx.requestJson 由主程序按 manifest.network 注入，唯一可见的外部能力；
//   AppKey 由主程序注入请求，插件永远拿不到明文。
//
// 不编造原则：
//   · 诗句只取上游 showapi_res_body.list，逐字原样输出，绝不本地生成 / 补句 / 改字；
//   · 缺凭据 / 上游错误 / 0 结果 / 字段缺失 / 请求异常 → 逐字回原因或静默放行；
//   · 娱乐声明：返回内容固定带 disclaimer，这是诚实声明，不是伪造的上游限制。

const SCHEMA = 'acrostic/v1'
const PATH = '/950-1'
const CREDENTIAL = 'showapiAppKey'
const MAX_LEN = 40
const MAX_KEY_CHARS = 8

// 娱乐诚实声明：藏头诗为文字游戏，内容由在线服务生成，仅供参考娱乐。
const DISCLAIMER = '藏头诗属文字游戏，诗句由在线服务自动生成，仅供娱乐与祝福表达参考，不代表文学评价，也不构成任何决策建议。'

const TYPE_LABEL = { '1': '藏头', '2': '藏尾', '3': '藏中', '4': '递增', '5': '递减' }
const NUM_LABEL = { '5': '五言', '7': '七言' }
const RHYME_LABEL = { '1': '双句一压', '2': '双句押韵', '3': '一三四押' }

// 显式意图前缀：必须以这些词开头才认领，绝不把闲聊当创作指令。
// 注意「藏头诗」也在内，但它单独出现时 parseQuery 会因无关键字而拒绝认领，
// 从而让一级按钮「✍️ 藏头诗创作」的子菜单链路（userModuleMenuForBot）正常接管。
const PREFIX_RE = /^(藏头诗|藏头|藏尾|藏中|递增|递减|作诗)(?:\s+|$)/
const TYPE_BY_WORD = {
  '藏头诗': '1', '藏头': '1', '藏尾': '2', '藏中': '3',
  '递增': '4', '递减': '5', '作诗': '1'
}
const NUM_BY_WORD = { '五言': '5', '七言': '7', '五': '5', '七': '7' }
const RHYME_BY_WORD = {
  '押韵1': '1', '押韵一': '1', '双句一压': '1', '一压': '1',
  '押韵2': '2', '押韵二': '2', '双句押韵': '2', '双押': '2',
  '押韵3': '3', '押韵三': '3', '一三四押': '3', '一三四': '3'
}

// 让位给其它在线插件的显式词：避免「藏头 春望」这类串抢占诗词 / 菜谱等插件。
// 前缀本身已足够显式，这里只挡确实会撞车的高频业务词，不扩大到普通中文。
const STOP_RE = /(新闻|头条|热搜|菜谱|食谱|做法|怎么烧|健康|养生|解梦|梦见|周公|疾病|黄历|吉日|宜忌|号码吉凶|星座|运势|配对|查诗|找诗人|朝代)/

const ERR_MSG = {
  AC_INPUT_EMPTY: '请输入创作指令，例如「藏头 易源数据」「藏尾 七言 生日快乐」',
  AC_INPUT_TOO_LONG: '创作指令不能超过 ' + MAX_LEN + ' 个字符',
  AC_NO_INTENT: '未识别到藏头诗意图，请以「藏头 / 藏尾 / 藏中 / 递增 / 递减 / 作诗」开头',
  AC_KEY_EMPTY: '还缺关键字：请说出要藏进诗句的字句（最多 ' + MAX_KEY_CHARS + ' 个字）',
  AC_KEY_TOO_LONG: '关键字最多 ' + MAX_KEY_CHARS + ' 个字（官方 950-1 key 限制），请缩短后再试'
}

function textOf(input) {
  if (typeof input === 'string') return input
  if (!input || typeof input !== 'object') return ''
  for (const k of ['query', 'text', 'keyword', 'name', 'input', 'q', 'content']) {
    if (typeof input[k] === 'string' && input[k].trim()) return input[k]
  }
  return ''
}

/**
 * 把自然语言指令解析成官方 950-1 的四个参数。
 * 纯函数；任何一步不合法都返回 {error}，由调用方 fail-closed 处理。
 */
function parseQuery(text) {
  const t = String(text == null ? '' : text).trim().replace(/\s+/g, ' ')
  if (!t) return { error: 'AC_INPUT_EMPTY' }
  if (Array.from(t).length > MAX_LEN) return { error: 'AC_INPUT_TOO_LONG' }
  const m = t.match(PREFIX_RE)
  if (!m) return { error: 'AC_NO_INTENT' }
  let type = TYPE_BY_WORD[m[1]] || '1'
  let num = '5'          // 默认五言
  let yayuntype = '1'    // 默认双句一压
  const rest = t.slice(m[0].length).trim()
  const keyParts = []
  for (const w of rest.split(/\s+/)) {
    if (!w) continue
    if (Object.prototype.hasOwnProperty.call(NUM_BY_WORD, w)) { num = NUM_BY_WORD[w]; continue }
    if (Object.prototype.hasOwnProperty.call(RHYME_BY_WORD, w)) { yayuntype = RHYME_BY_WORD[w]; continue }
    // 允许「作诗 藏尾 五言 生日快乐」这类把诗体写在中间的自然说法
    if (Object.prototype.hasOwnProperty.call(TYPE_BY_WORD, w)) { type = TYPE_BY_WORD[w]; continue }
    keyParts.push(w)
  }
  const key = keyParts.join('').replace(/\s+/g, '')
  if (!key) return { error: 'AC_KEY_EMPTY' }
  if (Array.from(key).length > MAX_KEY_CHARS) return { error: 'AC_KEY_TOO_LONG' }
  return { num, type, yayuntype, key }
}

/** QQ 入站消息认领：显式前缀 + 合法关键字 + 不让位其它插件，三者缺一不可。 */
function isAcrosticIntent(input) {
  const t = textOf(input).trim()
  if (!t || STOP_RE.test(t)) return false
  return !parseQuery(t).error
}

function declineErr(code, message, explicit) {
  return { ok: false, error: { code, message }, data: { decline: !explicit, available: [] } }
}

function ordinal(n) {
  const cn = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十']
  return '第' + (cn[n] || String(n + 1)) + '首'
}

function makeSources(env) {
  return [
    {
      type: 'remote-api',
      path: 'route.showapi.com' + PATH,
      note: '本次真实调用：950-1 藏头诗生成，showapi_res_id=' + String((env && env.showapi_res_id) || '（上游未提供）')
    },
    {
      type: 'remote-doc',
      path: 'www.showapi.com/openapi/market/950.yaml',
      note: '参数与返回字段口径来自官方 OpenAPI 3.0 文档；诗句全部来自上游，不本地生成'
    }
  ]
}

function buildResult(p, list, env) {
  const numLabel = NUM_LABEL[p.num] || p.num
  const typeLabel = TYPE_LABEL[p.type] || p.type
  const rhymeLabel = RHYME_LABEL[p.yayuntype] || p.yayuntype
  const lines = []
  lines.push('✍️ **藏头诗 · ' + p.key + '**')
  lines.push('')
  // 2026-11-15 展示净化：不再用反引号把参数渲染成「代码」，纯中文说明即可。
  lines.push(numLabel + ' · ' + typeLabel + ' · ' + rhymeLabel + '　关键字 ' + Array.from(p.key).length + ' 字，共生成 ' + list.length + ' 首')
  lines.push('')
  for (let i = 0; i < list.length; i++) {
    lines.push('**' + ordinal(i) + '**')
    lines.push(list[i])
    lines.push('')
  }
  lines.push('> 想换种写法？试试「藏尾 七言 ' + p.key + '」「藏头 五言 押韵2 ' + p.key + '」')
  lines.push('')
  lines.push('—— 内容来源于网络，仅供娱乐')
  lines.push(DISCLAIMER)
  const replyText = lines.join('\n').replace(/\n{3,}/g, '\n\n')
  return {
    ok: true,
    data: {
      schema: SCHEMA,
      key: p.key,
      num: p.num, numLabel,
      type: p.type, typeLabel,
      yayuntype: p.yayuntype, rhymeLabel,
      poems: list.slice(),
      count: list.length,
      summary: p.key + ' · ' + numLabel + typeLabel + ' · ' + rhymeLabel,
      sources: makeSources(env),
      disclaimer: DISCLAIMER,
      replyText
    }
  }
}

module.exports = {
  claim: isAcrosticIntent,
  isAcrosticIntent, parseQuery, textOf, ordinal,
  SCHEMA, PATH, CREDENTIAL, MAX_LEN, MAX_KEY_CHARS, DISCLAIMER,
  TYPE_LABEL, NUM_LABEL, RHYME_LABEL, TYPE_BY_WORD, NUM_BY_WORD, RHYME_BY_WORD,

  async run(input, ctx) {
    const explicit = isAcrosticIntent(input)
    const raw = textOf(input)
    const p = parseQuery(raw)
    if (p.error) return declineErr(p.error, ERR_MSG[p.error] || '指令不合法', explicit)

    const c = ctx || {}
    if (typeof c.requestJson !== 'function') {
      return declineErr('HTTP_NOT_AVAILABLE', '主程序未提供受控 HTTP 通道，在线藏头诗不可用（插件不能自行联网）', explicit)
    }
    let r = null
    try {
      // 四个参数逐字对齐官方 OpenAPI，不追加任何文档外的参数。
      r = await c.requestJson({
        path: PATH, method: 'POST', credential: CREDENTIAL,
        form: { num: p.num, type: p.type, yayuntype: p.yayuntype, key: p.key }
      })
    } catch (e) {
      return declineErr('AC_REQUEST_ERROR', '藏头诗生成异常：' + String((e && e.message) || e), explicit)
    }
    if (!r || !r.ok) {
      const code = r && r.error ? String(r.error.code || 'AC_HTTP_ERROR') : 'AC_HTTP_ERROR'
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
      return declineErr('AC_FAIL', '藏头诗生成失败：' + String(body.remark || body.msg || '（上游未给出原因）'), explicit)
    }
    // 诗句只取上游 list，逐字原样保留；空 / 非数组 / 全空串一律视为 0 结果。
    const list = (Array.isArray(body.list) ? body.list : [])
      .filter(x => typeof x === 'string' && x.trim())
      .map(x => x.trim())
    if (!list.length) {
      return declineErr('AC_NO_POEM', '上游未返回任何诗句（list 为空），请换个关键字或稍后重试', explicit)
    }
    return buildResult(p, list, env)
  }
}
