/**
 * 守卫：🔥 热榜数据源「双源降级 + 错误可读 + 署名诚实」（2026-09-30）
 * ────────────────────────────────────────────────────────────────────────
 * 起因（线上错误报告 2026-09-30 13:53）：
 *
 *   `知乎热榜失败: [object Object]`
 *
 *  两个问题叠在一起，必须同时钉死：
 *
 *  ① **错误不可读**：`_getJson` / `_httpsGetJson` 在非 2xx 时 reject 的是**解析后的响应体对象**
 *     （只有 statusCode，没有 message），于是 `'失败: ' + (e && e.message || e)` 把对象直接
 *     拼进字符串 ⇒ `[object Object]`。日志里看不出是鉴权、超时还是被限流，等于没记。
 *     ⇒ 统一走 `_errText(e)`：Error 取 message，对象取 statusCode + 嵌套 error.message + 截断 raw。
 *
 *  ② **源已失效**：知乎官方 `api/v3/feed/topstory/hot-lists/total` 对无登录态请求恒定
 *     HTTP 401 `{"error":{"code":101,"name":"AuthenticationError","message":"身份未经过验证"}}`
 *     ⇒ 只挂官方源＝热榜永远拿不到。改为「免登录聚合源（主）+ 官方（备）」，任一成功即用。
 *
 *  ③ **顺带修的谎言**：`_newsHot` 原来结尾写死「💡 数据来源：微博 / 知乎」，
 *     知乎挂了还在给它署名 ⇒ 对用户撒谎。改为按**实际拿到数据**的来源拼接。
 *
 * 本守卫锁死 4 类回归：
 *   A. 知乎抓取必须是「聚合源（主）+ 官方（备）」双路（webhook 与 api 各自一份副本，都得改）
 *   B. 聚合源必须校验 `code === 200`（不盲信 data 数组）
 *   C. `_errText` 存在 + 被调用 + **vm 真跑**验证串化结果（绝不出现 `[object Object]`）
 *   D. 来源署名按实际来源拼接（不写死「微博 / 知乎」）
 *
 * 运行：node scripts/verify-news-source.js   （退出码 0 = 全通过）
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const P = (...a) => path.join(ROOT, ...a)
const read = (p) => fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : ''

const apiSrc = read(P('cloudfunctions', 'qq-bot-api', 'index.js'))
const whSrc = read(P('cloudfunctions', 'qq-bot-webhook', 'index.js'))

const checks = []
const check = (name, cond, detail) => checks.push({ name, ok: !!cond, detail: detail || '' })

/* ── 提取：顶层 function（花括号配平；提取不到即判失败，防「对着空串静默为真」）── */
function fnBody(src, name) {
  const re = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(')
  const m = re.exec(src)
  if (!m) return ''
  let i = src.indexOf('{', m.index)
  if (i < 0) return ''
  let depth = 0
  for (let j = i; j < src.length; j++) {
    const c = src[j]
    if (c === '{') depth++
    else if (c === '}') { depth--; if (depth === 0) return src.slice(m.index, j + 1) }
  }
  return ''
}

const whZhihu = fnBody(whSrc, '_newsZhihu')
const whHot = fnBody(whSrc, '_newsHot')
const apiZhihu = fnBody(apiSrc, '_dailyFetchNewsZhihu')
const apiFetchHot = fnBody(apiSrc, '_fetchHotListDetailed')
const whErrText = fnBody(whSrc, '_errText')
const apiErrText = fnBody(apiSrc, '_errText')

const extracted = { whZhihu, whHot, apiZhihu, apiFetchHot, whErrText, apiErrText }
const missed = Object.keys(extracted).filter(k => !extracted[k])
check(
  '关键函数均可从源码提取（提取数>0，防假绿）',
  missed.length === 0 && whZhihu.length > 200 && apiZhihu.length > 200 && apiFetchHot.length > 500 && whHot.length > 100,
  '缺失：' + missed.join(', ') + '（改名/搬家后必须同步改守卫）'
)

/* ── A. 知乎抓取双源（webhook 与 api 是两份不互 require 的副本，必须都改）── */
// 源既可能是**内联字面量**，也可能是**模块顶部常量**（webhook 用 NEWS_ZHIHU_60S_URL / NEWS_ZHIHU_URL，
// api 用 NEWS_ZHIHU_60S_URL + 内联官方 URL）⇒ 两种写法都算数，别只认一种把守卫写成假红。
const ZH_60S = /60s\.viki\.moe\/v2\/zhihu|NEWS_ZHIHU_60S_URL/
const ZH_OFFICIAL = /zhihu\.com\/api\/v3\/feed\/topstory\/hot-lists\/total|NEWS_ZHIHU_URL/
const firstIdx = (s, pats) => pats.map(p => { const i = s.indexOf(p); return i < 0 ? Infinity : i }).reduce((a, b) => Math.min(a, b), Infinity)

check('webhook `_newsZhihu`：聚合源（主）+ 官方（备）双路都在',
  ZH_60S.test(whZhihu) && ZH_OFFICIAL.test(whZhihu),
  '🚨 只挂官方源 ⇒ 401 恒失败，热榜永远拿不到（线上事故根因）')

check('api `_dailyFetchNewsZhihu`：聚合源（主）+ 官方（备）双路都在',
  ZH_60S.test(apiZhihu) && ZH_OFFICIAL.test(apiZhihu),
  '早报 news 模块走这条；api 与 webhook 不互 require ⇒ 必须各改各的')

check('api `_fetchHotListDetailed`（热搜卡片）：聚合源（主）+ 官方（备）双路都在',
  ZH_60S.test(apiFetchHot) && ZH_OFFICIAL.test(apiFetchHot),
  '新闻速递 / 公众号图文的卡片吃这条源')

check('主源在前、备源在后（先试免登录，再回落官方）',
  firstIdx(whZhihu, ['60s.viki.moe', 'NEWS_ZHIHU_60S_URL']) < firstIdx(whZhihu, ['zhihu.com/api/v3', 'NEWS_ZHIHU_URL']) &&
    firstIdx(apiZhihu, ['60s.viki.moe', 'NEWS_ZHIHU_60S_URL']) < firstIdx(apiZhihu, ['zhihu.com/api/v3', 'NEWS_ZHIHU_URL']) &&
    firstIdx(apiFetchHot, ['60s.viki.moe', 'NEWS_ZHIHU_60S_URL']) < firstIdx(apiFetchHot, ['zhihu.com/api/v3', 'NEWS_ZHIHU_URL']),
  '顺序颠倒会让失效的官方源长期挡在前面')

/* ── B. 聚合源解析：校验 code，且卡片版用真实原题链接 + 搜索页兜底 ── */
check('三处聚合源均校验 code === 200（不盲信 data 数组）',
  (whZhihu.match(/code === 200/g) || []).length >= 1 &&
    (apiZhihu.match(/code === 200/g) || []).length >= 1 &&
    (apiFetchHot.match(/code === 200/g) || []).length >= 1,
  '聚合源报错时会回 {code:非200} ⇒ 不校验会把错误体当榜单读')

check('三处均取 title 字段（聚合源字段名是 title，不是官方的 target.title）',
  /\.title \|\| ''/.test(whZhihu) && /\.title \|\| ''/.test(apiZhihu) && /it && it\.title/.test(apiFetchHot),
  '字段名对不上 ⇒ 解析出 0 条，静默降级到兜底池')

check('卡片版取聚合源的真实原题链接 link（拿不到才回落知乎搜索页）',
  /it\.link/.test(apiFetchHot) && /zhihu\.com\/search\?q='\s*\+\s*encodeURIComponent\(/.test(apiFetchHot),
  '卡片按钮的「看详情」必须指回原题；搜索页只是兜底')

/* ── C. `_errText`：存在 + 被调用 + vm 真跑 ── */
check('webhook 与 api 各有一份 `_errText`（两份副本不互 require）',
  whErrText.length > 100 && apiErrText.length > 100,
  '缺一份 ⇒ 那一侧的错误日志继续打 [object Object]')

const zhihuErrSites = [
  /知乎热榜\(聚合源\)失败: ' \+ _errText\(e\)/.test(whZhihu),
  /知乎热榜\(官方源\)失败: ' \+ _errText\(e\)/.test(whZhihu),
  /微博热搜失败: ' \+ _errText\(e\)/.test(whSrc),
  /zhihu news\(60s\) failed:', _errText\(e\)/.test(apiZhihu),
  /zhihu news failed:', _errText\(e\)/.test(apiZhihu),
  /zhihu hot detail\(60s\) failed:', _errText\(e\)/.test(apiFetchHot),
  /zhihu hot detail failed:', _errText\(e\)/.test(apiFetchHot),
  /weibo news failed:', _errText\(e\)/.test(apiSrc)
]
check('🚨 热榜失败日志全部改走 _errText（8 处调用点）',
  zhihuErrSites.every(Boolean),
  '未通过数：' + zhihuErrSites.filter(x => !x).length + '（残留 `e && e.message || e` ⇒ 又打 [object Object]）')

check('新闻抓取区已无裸 `e && e.message || e`（旧写法会把对象拼成 [object Object]）',
  !/\(e && e\.message \|\| e\)/.test(whZhihu + apiZhihu + apiFetchHot + whHot),
  '同文件其它模块仍可用旧写法，但热榜这条链路必须干净')

// vm 真跑：把源码里的 `_errText` 放进沙箱跑用例表（不是「看着像」就算通过）
function runErrText(fnSrc) {
  const ctx = { console }
  ctx.Error = Error // 让 `e instanceof Error` 对宿主 Error 成立（vm 内 Error 与宿主不同源）
  vm.createContext(ctx)
  vm.runInContext(fnSrc, ctx)
  return vm.runInContext('_errText', ctx)
}

const cases = [
  { name: '知乎 401 响应体（本次事故原形）', arg: { statusCode: 401, error: { code: 101, name: 'AuthenticationError', message: '身份未经过验证' } }, must: ['401', '身份未经过验证'] },
  { name: 'Error 超时', arg: new Error('请求超时'), must: ['请求超时'] },
  { name: '被限流 403（嵌套 message）', arg: { statusCode: 403, error: { message: '暂时限制本次访问' } }, must: ['403', '暂时限制本次访问'] },
  { name: 'HTML 响应体（_raw 截断）', arg: { statusCode: 502, _raw: '<html><head><title>502 Bad Gateway</title></head><body>...</body></html>' }, must: ['502'] },
  { name: '空值不炸', arg: null, must: ['未知错误'] },
  { name: '字符串原样回', arg: 'timeout 10000ms', must: ['timeout 10000ms'] }
]

for (const [label, fnSrc] of [['webhook', whErrText], ['api', apiErrText]]) {
  if (!fnSrc) continue
  let fn = null
  try { fn = runErrText(fnSrc) } catch (e) { /* 下面统一判失败 */ }
  check('`_errText`（' + label + '）可在 vm 中加载执行', typeof fn === 'function', '函数体提取/执行失败 ⇒ 用例全跳过（假绿）')
  if (typeof fn !== 'function') continue
  for (const c of cases) {
    let out = ''
    try { out = String(fn(c.arg)) } catch (e) { out = 'THREW: ' + e.message }
    const ok = out && out.indexOf('[object Object]') < 0 && c.must.every(m => out.indexOf(m) >= 0)
    check('vm 真跑 · ' + label + ' · ' + c.name + ' ⇒ "' + out.slice(0, 60) + '"', ok,
      '期望包含：' + c.must.join(' / ') + '，且绝不含 [object Object]')
  }
}

/* ── D. 来源署名诚实：只写实际拿到数据的来源 ── */
check('🚨 `_newsHot` 按实际来源署名（不再写死「微博 / 知乎」）',
  /srcs\.push\('微博'\)/.test(whHot) && /srcs\.push\('知乎'\)/.test(whHot) &&
    /数据来源：' \+ srcs\.join\(' \/ '\)/.test(whHot) &&
    !/数据来源：微博 \/ 知乎/.test(whHot),
  '知乎挂了还给它署名 ⇒ 用户以为看到的是知乎内容（撒谎）')

check('主源失败只记 warn、备源失败才记 error（避免「其实成功」与「失败」混记）',
  /_log\('warn', '知乎热榜\(聚合源\)失败/.test(whZhihu) && /_log\('error', '知乎热榜\(官方源\)失败/.test(whZhihu),
  '主源挂了但备源成功时若记 error ⇒ 日志告警噪音（本次事故就是把 warn 级问题报成 error）')

/* ── 输出 ── */
let failed = 0
console.log('══════ 守卫：热榜数据源「双源降级 + 错误可读 + 署名诚实」══════')
for (const c of checks) {
  console.log('  ' + (c.ok ? '✅' : '❌') + ' ' + c.name + (c.ok ? '' : '\n       ↳ ' + c.detail))
  if (!c.ok) failed++
}
console.log('')
if (failed) {
  console.log('❌ ' + failed + ' 项未通过（单源挂掉 / 错误打成 [object Object] / 署名撒谎）')
  process.exit(1)
}
console.log('✅ 全部 ' + checks.length + ' 项通过')
process.exit(0)
