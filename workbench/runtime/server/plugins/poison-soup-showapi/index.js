'use strict'
// 毒鸡汤插件（文件夹插件标准入口，ShowAPI 2784-1 生成毒鸡汤）。
//
// 与 recipe-showapi / news-showapi / poetry-showapi / horoscope-showapi /
// acrostic-showapi 等既有在线插件共用同一份 showapiAppKey 凭据：2784-1 与
// 1164 / 109 / 1620 / 872 / 950 的鉴权完全一致 —— query 参数 appKey
// （AppKeyAuth in=query），无需 appSecret / 签名。填一次即可全部使用，零新增凭据字段。
//
// 官方 OpenAPI 3.0（https://www.showapi.com/openapi/market/2784.yaml）逐字核实：
//   地址 https://route.showapi.com/2784-1?appKey={your_appKey}，POST/GET
//   paths./2784-1.post.parameters = []  ← 【零业务参数】
//   security: AppKeyAuth(type=apiKey, in=query, name=appKey)
//   Header content-type=application/x-www-form-urlencoded（非必填，主程序固定）
//   x-read-timeout / x-connect-timeout = 5（故 manifest.network.timeoutMs = 5000）
//   外层 showapi_res_code / showapi_res_error / showapi_res_id / showapi_fee_num
//   业务体 showapi_res_body: { ret_code: 0 成功 / -1 失败, remark, emposion }
//   注意 emposion 是官方原始字段名（不是 emotion），不得改名。
//
// 诚实边界（本插件最容易出错、也最必须守住的一条）：
//   产品页写「170 字内」「社会热点与网络热梗」「每日更新」「覆盖职场、催婚等 21 类
//   痛点话题」，这些全是**上游语料的内容描述**，不是请求参数。官方接入指南明确写
//   「不可按主题」，且未公布 21 类完整清单。因此：
//     · form 恒为 {}，绝不传 topic / category / type / scene 等文档外参数；
//     · 命令库里的「职场 / 催婚」等场景按钮只是**打卡引导标签**，每次真调都是
//       上游随机返回一句，绝不假装按主题筛选、绝不本地按场景编句；
//     · 场景词只在回复里标注并同时写明「接口不支持按主题筛选」。
//
// 契约：
//   run(input, ctx)  → { ok:true, data:<poison-soup/v1> } 或 { ok:false, error, data:{decline} }
//   claim(input, ctx)→ boolean（QQ 入站消息认领，见 pluginRuntime.claimPlugin）
//   ctx.requestJson 由主程序按 manifest.network 注入，唯一可见的外部能力；
//   AppKey 由主程序注入请求，插件永远拿不到明文。
//
// 不编造原则：
//   · 金句只取上游 showapi_res_body.emposion，逐字原样输出，不截断 / 不改字 / 不补句；
//   · 缺凭据 / 上游错误 / 0 结果 / 字段缺失 / 请求异常 → 逐字回原因或静默放行；
//   · 内置语料清单为空（data/notes.json builtinQuotes: []），不存在任何兜底金句。

const SCHEMA = 'poison-soup/v1'
const PATH = '/2784-1'
const CREDENTIAL = 'showapiAppKey'
const MAX_LEN = 40
const MAX_SCENE_CHARS = 12
const SUGGESTED_MAX = 170

const DISCLAIMER = '毒鸡汤属反讽式娱乐文案，内容由在线服务随机生成，不构成任何建议、评价或事实陈述，请按需取用。'

// 显式意图前缀：必须以这些词开头且后接空白 / 标点 / 结尾才认领，绝不把闲聊当触发。
// 「☠️ 毒鸡汤铺」是一级模块名（后面跟「铺」），不会命中，故子菜单链路不会被插件劫持。
// 刻意不放裸「再来一句」：那会抢走星座 / 菜谱等插件后面的「再来一句」闲聊。
const TRIGGERS = [
  '来句毒鸡汤', '再来一句毒鸡汤', '毒鸡汤', '心灵砒霜',
  '反鸡汤', '毒一句', '暴击金句'
]
const TRIGGER_RE = /^(来句毒鸡汤|再来一句毒鸡汤|毒鸡汤|心灵砒霜|反鸡汤|毒一句|暴击金句)(?=[\s，,。.!！?？]|$)/
// 让位给其它在线插件的显式词：避免「毒鸡汤 星座」「毒鸡汤 白羊座」这类串抢占别的业务。
// 12 星座名逐个列出（不能只写「星座」）：用户常直接发星座名，带毒鸡汤前缀时仍应归运势插件。
const STOP_RE = /(新闻|头条|热搜|菜谱|食谱|做法|怎么烧|健康|养生|解梦|梦见|周公|疾病|黄历|吉日|宜忌|吉时|号码吉凶|测吉凶|星座|运势|配对|白羊座|金牛座|双子座|巨蟹座|狮子座|处女座|天秤座|天蝎座|射手座|摩羯座|水瓶座|双鱼座|查诗|找诗人|朝代|诗人|诗词|藏头|藏尾|作诗|静夜思)/

const ERR_MSG = {
  PS_NO_INTENT: '未识别到毒鸡汤意图，请以「毒鸡汤 / 反鸡汤 / 心灵砒霜 / 毒一句」开头（也可留空直接执行）',
  PS_INPUT_TOO_LONG: '触发指令不能超过 ' + MAX_LEN + ' 个字符'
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
 * 解析触发词与「场景引导词」。
 * 纯函数。官方零业务参数，所以这里产出的 scene **不进入请求**，只用于回复里如实标注。
 *    空串合法（桌面插件中心可不填直接执行 → explicit:false）；
 *   非空但无显式触发词 / 撞上别的业务 → {error}，fail-closed 不消耗 API 额度。
 */
function parseQuery(text) {
  const t = String(text == null ? '' : text).trim().replace(/\s+/g, ' ')
  if (!t) return { trigger: '毒鸡汤', scene: '', explicit: false }
  if (Array.from(t).length > MAX_LEN) return { error: 'PS_INPUT_TOO_LONG' }
  if (STOP_RE.test(t)) return { error: 'PS_NO_INTENT' }
  const m = t.match(TRIGGER_RE)
  if (!m) return { error: 'PS_NO_INTENT' }
  const rest = t.slice(m[0].length)
    .replace(/^[\s，,。.!！?？]+/, '')
    .replace(/[\s，,。.!！?？]+$/, '')
  const scene = Array.from(rest).slice(0, MAX_SCENE_CHARS).join('')
  return { trigger: m[1], scene, explicit: true }
}

/** QQ 入站消息认领：只有显式触发词才接管；空输入是桌面行为，不参与 QQ 认领。 */
function isSoupIntent(input) {
  const t = textOf(input).trim()
  if (!t) return false
  const p = parseQuery(t)
  return !p.error && p.explicit === true
}

function declineErr(code, message, explicit) {
  return { ok: false, error: { code, message }, data: { decline: !explicit, available: [] } }
}

function makeSources(env) {
  return [
    {
      type: 'remote-api',
      path: 'route.showapi.com' + PATH,
      note: '本次真实调用：2784-1 生成毒鸡汤（零业务参数），showapi_res_id=' +
        String((env && env.showapi_res_id) || '（上游未提供）')
    },
    {
      type: 'remote-doc',
      path: 'www.showapi.com/openapi/market/2784.yaml',
      note: '官方 OpenAPI 3.0：parameters 为 []，不可按主题；金句全部来自上游，不本地生成'
    }
  ]
}

function buildResult(text, p, env) {
  const len = Array.from(text).length
  const over = len > SUGGESTED_MAX
  const lines = []
  lines.push('☠️ **毒鸡汤 · 灵魂暴击**')
  lines.push('')
  // 2026-11-15 展示净化：不显示接口编号、参数口径、英文字段名与逐字溯源行。
  // 字数 / 是否超出上游建议长度 / 真实调用信息仍逐字留在结构化 data 里（内部用）。
  if (p.scene) lines.push('场景：' + p.scene)
  lines.push('')
  // 逐字原样，不用引用前缀 / 不截断 / 不改写；上游若有换行也保留。
  lines.push(text)
  lines.push('')
  lines.push('> 想换一句？再发「再来一句毒鸡汤」。')
  lines.push('—— 内容来源于网络，仅供娱乐')
  lines.push(DISCLAIMER)
  const replyText = lines.join('\n').replace(/\n{3,}/g, '\n\n')
  return {
    ok: true,
    data: {
      schema: SCHEMA,
      text,
      length: len,
      scene: p.scene || '',
      trigger: p.trigger,
      resId: String((env && env.showapi_res_id) || ''),
      overSuggestedLength: over,
      sources: makeSources(env),
      disclaimer: DISCLAIMER,
      replyText
    }
  }
}

module.exports = {
  claim: isSoupIntent,
  isSoupIntent, parseQuery, textOf, buildResult, makeSources,
  SCHEMA, PATH, CREDENTIAL, MAX_LEN, MAX_SCENE_CHARS, SUGGESTED_MAX,
  TRIGGERS, TRIGGER_RE, STOP_RE, DISCLAIMER, ERR_MSG,

  async run(input, ctx) {
    const explicit = isSoupIntent(input)
    const p = parseQuery(textOf(input))
    if (p.error) return declineErr(p.error, ERR_MSG[p.error] || '指令不合法', explicit)

    const c = ctx || {}
    if (typeof c.requestJson !== 'function') {
      return declineErr('HTTP_NOT_AVAILABLE', '主程序未提供受控 HTTP 通道，在线毒鸡汤不可用（插件不能自行联网）', explicit)
    }
    let r = null
    try {
      // 官方 parameters 为 []：form 恒空，绝不放任何文档外参数（含场景词）。
      r = await c.requestJson({
        path: PATH, method: 'POST', credential: CREDENTIAL, form: {}
      })
    } catch (e) {
      return declineErr('PS_REQUEST_ERROR', '毒鸡汤请求异常：' + String((e && e.message) || e), explicit)
    }
    if (!r || !r.ok) {
      const code = r && r.error ? String(r.error.code || 'PS_HTTP_ERROR') : 'PS_HTTP_ERROR'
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
      return declineErr('PS_FAIL', '毒鸡汤生成失败：' +
        String(body.remark || '（上游未给出原因，ret_code=' + String(body.ret_code) + '）'), explicit)
    }
    // 金句只认官方 emposion 字段，逐字原样；空 / 非字符串一律 0 结果。
    const text = typeof body.emposion === 'string' ? body.emposion.trim() : ''
    if (!text) {
      return declineErr('PS_NO_TEXT', '上游未返回毒鸡汤正文（showapi_res_body.emposion 为空），请稍后重试', explicit)
    }
    return buildResult(text, p, env)
  }
}
