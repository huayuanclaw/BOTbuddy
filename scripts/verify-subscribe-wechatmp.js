/**
 * 守卫：📢 公众号（wechatMp）订阅 —— 文章源 / 抓取 / 每日汇总 / 小程序端
 * ─────────────────────────────────────────────────────────────
 * 固化自 2026-10-05「小程序订阅公众号 → 更新 → 自动推到群 / 频道」。
 *
 * 这个功能最容易踩、且**踩了不会报错**的四件事：
 *   ① **微信没有公开的文章列表 API**。抓不到就是抓不到 —— 绝不能返回空数组了事，
 *      空数组会顺着 _subFriendlyErr 被美化成「公众号没更新」，用户永远不知道是源没配。
 *      ⇒ 必须给带 HTTP 码 / 服务返回提示 / 「未配置」字样的 reason。
 *   ② **B站/微博 的 UID 校验不能套到公众号上**：公众号标识可以是 fakeid，
 *      也可以是一个 RSS 地址（http 开头、含各种字符）⇒ 复用「纯数字」校验会直接拒掉 RSS 订阅。
 *   ③ **待发队列不许新建集合**：项目铁律「订阅的判新游标放订阅记录上」的同一条理由 ——
 *      多一个集合就多一处漂移（清理 / 归属 / 判重各写一遍），而它本来就只属于这一条订阅。
 *   ④ **第三种源加进来后，两处「二分法」必须跟着改**：
 *      _subDiagReason 的 `isWb ? '微博' : 'B站'`、卡片里的 `isBili = type !== 'weibo'`。
 *      漏改 ⇒ 公众号的失败被说成「B站各端点均未取到内容」，用户永远排查不到点上。
 *
 * 本守卫锁五组契约：
 *   A 类型模型（三种源 / 路由 / 前端封装 / 校验分支 / 未新建集合 / 文案不再二分）
 *   B 抓取两路（RSS / 自建服务 / 如实 reason / 令牌不进 URL / 幂等 id / 降频）
 *   C 每日汇总（队列在记录上 / 入队即推游标 / 到点判定 / 发完清队）
 *   D vm 真跑（RSS 解析 / 入队去重 / 到点用例表 / 基址归一化 / 三源文案）
 *   E 小程序端（订阅中心不再有公众号表单［反例］ / 文章源-模板弹窗字段仍在 / 提交分派 /
 *     样式类存在 / 旧路径未被改动 / wechat 流程页承载能力边界告知）
 *     2026-10-10 变更：快捷订阅面板的「📢 公众号」表单下线（改走 subscribe/index 上方
 *     「📰 公众号订阅（订阅制）」的 pages/subscribe/wechat/* 流程页）⇒ E1–E7 从
 *     「面板里有公众号」**翻转为反例 + 改指流程页**，不是删断言。
 *
 * 运行：node scripts/verify-subscribe-wechatmp.js   （退出码 0 = 全通过）
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const P = (...a) => path.join(ROOT, ...a)
const API = P('cloudfunctions', 'qq-bot-api', 'index.js')
const SUB_INDEX_JS = P('miniprogram', 'pages', 'subscribe', 'index', 'index.js')
const SUB_INDEX_WXML = P('miniprogram', 'pages', 'subscribe', 'index', 'index.wxml')
const SUB_INDEX_WXSS = P('miniprogram', 'pages', 'subscribe', 'index', 'index.wxss')
// 🚫 2026-10-10：快捷订阅面板的公众号表单已下线 ⇒ 公众号的「入口 + 能力边界告知 +
//    提交分派」搬到了 wechat 流程页（index 主页 与 add 添加页）⇒ 相关断言改读它们。
const WECHAT_IDX_WXML = P('miniprogram', 'pages', 'subscribe', 'wechat', 'index', 'index.wxml')
const WECHAT_ADD_JS = P('miniprogram', 'pages', 'subscribe', 'wechat', 'add', 'index.js')
const WECHAT_ADD_WXML = P('miniprogram', 'pages', 'subscribe', 'wechat', 'add', 'index.wxml')
const API_JS = P('miniprogram', 'utils', 'api.js')

const read = (p) => { const s = fs.readFileSync(p, 'utf8'); if (!s.trim()) throw new Error('空文件：' + p); return s }
const apiSrc = read(API)
const idxSrc = read(SUB_INDEX_JS)
const idxWxml = read(SUB_INDEX_WXML)
const idxWxss = read(SUB_INDEX_WXSS)
const wIdxWxml = read(WECHAT_IDX_WXML)
const wAddJs = read(WECHAT_ADD_JS)
const wAddWxml = read(WECHAT_ADD_WXML)
const apiJsSrc = read(API_JS)

let pass = 0, fail = 0
function check (label, cond, detail) {
  if (cond) { pass++; console.log('  \u2705 ' + label) }
  else { fail++; console.log('  \u274c ' + label + (detail ? '  \u2192 ' + detail : '')) }
}
function section (t) { console.log('\n' + t) }

/* ── 工具 ── */
function stripComments (src) {
  let out = '', i = 0
  while (i < src.length) {
    const c = src[i], d = src[i + 1]
    if (c === '\\' && d) { out += c + d; i += 2; continue }
    if (c === '"' || c === "'" || c === '`') {
      const q = c; out += c; i++
      while (i < src.length) {
        const x = src[i]
        if (x === '\\') { out += x + (src[i + 1] || ''); i += 2; continue }
        out += x; i++
        if (x === q) break
      }
      continue
    }
    if (c === '/' && d === '/') { while (i < src.length && src[i] !== '\n') i++; continue }
    if (c === '/' && d === '*') { i += 2; while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++; i += 2; continue }
    out += c; i++
  }
  return out
}
// 按花括号配平取函数整段（同时支持 `function f(`、`const f = (` 与 Page 里的简写方法）
function extractFn (src, name) {
  const re = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(|(?:const|let|var)\\s+' + name + '\\s*=\\s*(?:async\\s*)?\\(?[^)]*\\)?\\s*=>')
  let m = re.exec(src)
  if (!m) m = new RegExp('^\\s{2}(?:async\\s+)?' + name + '\\s*\\([^)]*\\)\\s*\\{', 'm').exec(src)
  if (!m) return ''
  const start = m.index
  let i = src.indexOf('{', start + m[0].length - 1)
  if (i < 0) return ''
  let depth = 0, inStr = null, esc = false
  for (; i < src.length; i++) {
    const c = src[i]
    if (inStr) {
      if (esc) { esc = false; continue }
      if (c === '\\') { esc = true; continue }
      if (c === inStr) inStr = null
      continue
    }
    if (c === '"' || c === "'" || c === '`') { inStr = c; continue }
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue }
    if (c === '/' && src[i + 1] === '*') { i += 2; while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++; i++; continue }
    if (c === '{') depth++
    else if (c === '}') { depth--; if (depth === 0) return src.slice(start, i + 1) }
  }
  return ''
}
function numConst (src, name) {
  const m = new RegExp('const\\s+' + name + '\\s*=\\s*([0-9]+)').exec(src)
  return m ? Number(m[1]) : NaN
}
function wxmlRoots (src) {
  const out = new Set()
  for (const m of src.matchAll(/\{\{([^}]*)\}\}/g)) {
    const expr = String(m[1]).replace(/'[^']*'|"[^"]*"/g, ' ')
    for (const kv of expr.split(/[?:&|!()=<>+\-*/%\s]+/)) {
      const head = String(kv).split(/[.[\]]/)[0]
      if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(head)) out.add(head)
    }
  }
  return [...out]
}
function dataKeysOf (src) {
  const keys = new Set()
  const m = /data:\s*\{/.exec(src)
  if (m) {
    let i = m.index + m[0].length - 1, depth = 0, end = -1
    for (let k = i; k < src.length; k++) {
      if (src[k] === '{') depth++
      else if (src[k] === '}') { depth--; if (!depth) { end = k; break } }
    }
    if (end > 0) {
      for (const line of src.slice(i, end + 1).split('\n')) {
        const mm = /^\s{4}([A-Za-z_$][A-Za-z0-9_$]*)\s*:/.exec(line)
        if (mm) keys.add(mm[1])
      }
    }
  }
  for (const mm of src.matchAll(/^\s{2}(?:async\s+)?([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/gm)) keys.add(mm[1])
  return keys
}
// ⚠️ app / navActive 例外：app.js 包装了全局 Page()，在每个页面 onLoad 里注入
//    data.app（顶部导航 {{app.navPages}}）与 data.navActive（导航高亮），页面自身不定义。
//    E7b 反向断言注入点仍在，防止白名单变成黑洞。
check('E7b app.js 仍全局注入导航字段 app / navActive（白名单未失效）', (() => {
  const appJs = fs.readFileSync(path.join(ROOT, 'miniprogram', 'app.js'), 'utf8')
  return /this\.setData\(\{ app:/.test(appJs) && /navActive: '\/' \+/.test(appJs)
})())
const KW = new Set(['item', 'index', 'true', 'false', 'null', 'undefined', 'app', 'navActive'])

const apiCode = stripComments(apiSrc)

/* ══════════════════════════════════════════════════════════════
 * A. 类型模型
 * ══════════════════════════════════════════════════════════════ */
section('=== A. 类型模型（第三种源 / 路由 / 校验分支 / 不新建集合）===')
check('A1 SUB_TYPES 含 wechatMp（新增的第三种订阅源）',
  /const\s+SUB_TYPES\s*=\s*\[[^\]]*'wechatMp'/.test(apiCode))
check('A2 SUB_TYPE_LABEL 有公众号的中文名（列表页 typeLabel 不能空）',
  /wechatMp:\s*'公众号'/.test(apiCode))
check('A3 四个新路由全部注册（少一个 = 前端调了落到「未知指令」）',
  /case\s+'subscribe\/add_wechatmp'/.test(apiCode) &&
  /case\s+'subscribe\/wechatmp_search'/.test(apiCode) &&
  /case\s+'subscribe\/wechatmp_cfg_get'/.test(apiCode) &&
  /case\s+'subscribe\/wechatmp_cfg_set'/.test(apiCode))
check('A4 路由文档清单同步补了这四条（否则运维按清单排查会漏）',
  /subscribe\/add_wechatmp',\s*desc:/.test(apiSrc))
check('A5 前端 utils/api.js 有对应四个封装',
  /addWechatMp:\s*\(p\)\s*=>\s*req\.call\('subscribe\/add_wechatmp'/.test(apiJsSrc) &&
  /wechatMpSearch:\s*\(p\)\s*=>\s*req\.call\('subscribe\/wechatmp_search'/.test(apiJsSrc) &&
  /wechatMpCfgGet:\s*\(p\)\s*=>\s*req\.call\('subscribe\/wechatmp_cfg_get'/.test(apiJsSrc) &&
  /wechatMpCfgSet:\s*\(p\)\s*=>\s*req\.call\('subscribe\/wechatmp_cfg_set'/.test(apiJsSrc))

const addFn = extractFn(apiSrc, '_subAdd')
check('A6 🚨 wechatMp **不套用**「纯数字 UID」校验（RSS 地址是 http 开头且非数字）',
  /type\s*===\s*'wechatMp'\s*\)\s*\{[\s\S]{0,400}?!name\)\s*return\s+fail\('请填写公众号名称/.test(addFn) &&
  !/type\s*===\s*'wechatMp'\s*&&\s*!\/\^\\d/.test(addFn))
check('A7 wechatMp 名称必填（公众号没有免登录的「按 fakeid 反查昵称」接口，取不到只能让用户填）',
  /请填写公众号名称/.test(addFn))
check('A8 订阅记录写入 digest / digestHour / pendingItems / pendingDigestDate（汇总态全在记录上）',
  /digest:\s*digest/.test(addFn) && /digestHour:\s*digest\s*\?\s*digestHour/.test(addFn) &&
  /pendingItems:\s*\[\]/.test(addFn) && /pendingDigestDate:\s*''/.test(addFn))
check('A9 汇总时刻取**白名单**（任意小时会错位成「设了 3 点却等到下一轮扫描才发」）',
  /SUB_MP_DIGEST_HOURS\.indexOf\(digestHourIn\)\s*>=\s*0/.test(addFn) &&
  /const\s+SUB_MP_DIGEST_HOURS\s*=\s*\[/.test(apiCode))
check('A10 🚨 **未新建集合**：库里不许出现 wechatSubscriptions / pendingArticles 这类第二套表',
  !/wechatSubscriptions/.test(apiCode) && !/pendingArticles/.test(apiCode))

check('A11 🚨 _subDiagReason 认第三种源（漏改 ⇒ 公众号的失败被说成「B站各端点均未取到内容」）',
  /type\s*===\s*'wechatMp'\s*\?\s*'公众号'/.test(apiCode))
check('A12 🚨 _subFriendlyErr 有「未配置文章源」分支，且**排在登录墙之前**（那句暗示「等着就行」，而这件事等不好）',
  (function () {
    const f = extractFn(apiSrc, '_subFriendlyErr')
    const a = f.indexOf('未配置')
    const b = f.indexOf('源平台需登录态')
    return a > 0 && b > 0 && a < b
  })())
check('A13 🚨 卡片文案走 _subBrand 单一出口（否则会写成「📺 公众号发了新文章」这种错版）',
  /function\s+_subBrand\s*\(/.test(apiCode) &&
  (apiCode.match(/_subBrand\(/g) || []).length >= 4,
  '调用数=' + (apiCode.match(/_subBrand\(/g) || []).length)
check('A14 _subDeco 回显 digest / digestHour / pendingCount（列表页要能看出「攒了几篇」）',
  /digest:\s*!!x\.digest/.test(extractFn(apiSrc, '_subDeco')) &&
  /pendingCount:/.test(extractFn(apiSrc, '_subDeco')))

/* ══════════════════════════════════════════════════════════════
 * B. 抓取两路
 * ══════════════════════════════════════════════════════════════ */
section('=== B. 抓取两路（RSS / 自建服务 / 如实 reason / 令牌 / 幂等 / 降频）===')
const mpFeedFn = extractFn(apiSrc, '_wechatMpFeedItems')
check('B0 取到 _wechatMpFeedItems（提取失败会让整段静默假绿）', mpFeedFn.length > 300, 'len=' + mpFeedFn.length)
// 🚨 判别**必须**走 _isHttpUrl，不能写 `/^https?:\/\//i` 这类正则字面量：
//    它里面的 `//` 会被 extractFn 当成行注释起点，把同行 `{` 吃掉 ⇒ 提取出的函数中途截断 ⇒ 守卫静默假绿。
check('B1 判别口径只有**一处**：uid 以 http(s) 开头 ⇒ RSS，否则 ⇒ fakeid（且用 _isHttpUrl 而非正则字面量）',
  /_isHttpUrl\(id\)/.test(mpFeedFn) && !/https\?:\\/.test(mpFeedFn))
check('B2 🚨 未配置自建服务 ⇒ 给带「未配置」字样的 reason（绝不回空数组了事）',
  /未配置公众号文章服务/.test(mpFeedFn))
check('B3 RSS 非 200 ⇒ reason 带真实 HTTP 码（用户看得到是源挂了还是被墙）',
  /RSS 源返回 HTTP/.test(mpFeedFn))
check('B4 RSS 取回但解析不到条目 ⇒ 也如实说（不等于「公众号没更新」）',
  /没解析到文章条目/.test(mpFeedFn))
check('B5 🚨 令牌只走 Header、**绝不拼进 URL**（拼进去会落进服务方访问日志与诊断串）',
  /\.Authorization\s*=\s*'Bearer/.test(extractFn(apiSrc, '_wechatMpHdr')) &&
  !/baseUrl\s*\+\s*[^'"]*token/i.test(mpFeedFn))
check('B6 幂等 id 稳定：RSS 用 guid/link；自建服务用 aid/link（判新游标靠它，不能每次都变）',
  /guid\s*\|\|\s*link\s*\|\|\s*titleRaw/.test(extractFn(apiSrc, '_rssParseItems')) &&
  /aid\s*\|\|\s*link\s*\|\|\s*title/.test(mpFeedFn))
check('B7 单次请求超时取 min(自身超时, 剩余预算) ⇒ 绝不顶穿 api 的 25s 上限',
  /Math\.min\(SUB_FETCH_TIMEOUT_MS,\s*left\(\)\)/.test(mpFeedFn))
check('B8 🚨 push_scan 三路分派（weibo / wechatMp / bili）缺一路就永远不推',
  /src\.type\s*===\s*'wechatMp'\s*\)\s*\?\s*await\s+_wechatMpFeedItems/.test(apiCode))
check('B9 公众号降频：两次检查至少隔 SUB_MP_MIN_INTERVAL_MS（5 分钟一查纯属白烧登录态）',
  /SUB_MP_MIN_INTERVAL_MS/.test(apiCode) &&
  /src\.type\s*===\s*'wechatMp'\s*&&\s*src\.lastCheckedAt/.test(apiCode))
check('B10 文章源配置每 bot **只读一次**（DB 往返＝第一成本）',
  /const\s+mpCfgOf\s*=\s*async\s*function/.test(apiCode) &&
  /mpCfgs\[botAppId\]\s*!==\s*undefined/.test(apiCode))
check('B11 搜号接口在未配置时**明确报错**（不是返回空列表冒充「没搜到」）',
  /未配置公众号文章服务/.test(extractFn(apiSrc, 'handleSubscribeWechatMpSearch')))
check('B12 令牌**不回显明文**（读配置只给掩码）',
  /hasToken/.test(extractFn(apiSrc, 'handleSubscribeWechatMpCfgGet')) &&
  !/token:\s*String\(\(cfg/.test(extractFn(apiSrc, 'handleSubscribeWechatMpCfgGet')))
check('B13 保存配置后**回读确认**（where().update() 命中 0 条不报错）',
  /回读不一致/.test(extractFn(apiSrc, 'handleSubscribeWechatMpCfgSet')))

/* ══════════════════════════════════════════════════════════════
 * C. 每日汇总
 * ══════════════════════════════════════════════════════════════ */
section('=== C. 每日汇总（队列在订阅记录上 / 入队即推游标 / 到点判定 / 发完清队）===')
const scanFn = extractFn(apiSrc, 'handleSubscribePushScan')
check('C0 取到 push_scan（提取失败会让整段静默假绿）', scanFn.length > 2000, 'len=' + scanFn.length)
check('C1 队列存在**订阅记录**的 pendingItems 上（不新建集合）',
  /pendingItems:\s*digestQueue/.test(scanFn))
check('C2 🚨 入队时**游标照常推进**（否则下一轮把同一批再入队一次 ⇒ 队列里出现重复条目）',
  /pendingItems:\s*digestQueue,\s*lastPushedItemId:\s*newest\.id/.test(scanFn))
check('C3 到点才发：未到汇总时刻或队列为空 ⇒ continue（白天静默，不打扰）',
  /!digestQueue\.length\s*\|\|\s*!_subDigestDue\(rec,\s*now\)\)\s*continue/.test(scanFn))
check('C4 汇总走 _subCardDigest（不是拿单条卡片去发）',
  /_subCardDigest\(src\.type/.test(scanFn))
check('C5 🚨 发完**清队 + 记当天日期**（不清 ⇒ 第二天把昨天的又发一遍；不记 ⇒ 当天反复发）',
  /pendingItems:\s*digestQueue\s*\?\s*\[\]/.test(scanFn) &&
  /pendingDigestDate:\s*digestQueue\s*\?\s*_subDayKey\(now\)/.test(scanFn))
check('C6 汇总的 lastPushTitle 写「今日汇总 N 篇」（列表页看得出发的是汇总不是单篇）',
  /今日汇总/.test(scanFn))
check('C7 🚨 发送失败时**不**清队（queue 留着，下轮重试；绝不静默丢消息）',
  (function () {
    const i = scanFn.indexOf('lastPushError: sendErr')
    return i > 0 && !/pendingItems/.test(scanFn.slice(i, i + 300))
  })())
check('C8 队列有上限（防止长期不发把记录撑爆）',
  /SUB_MP_MAX_PENDING/.test(apiCode) && /slice\(-SUB_MP_MAX_PENDING\)/.test(extractFn(apiSrc, '_subPendingMerge')))

/* ══════════════════════════════════════════════════════════════
 * D. vm 真跑
 * ══════════════════════════════════════════════════════════════ */
section('=== D. vm 真跑（RSS 解析 / 入队去重 / 到点用例表 / 基址 / 三源文案）===')
const MAX_PENDING = numConst(apiSrc, 'SUB_MP_MAX_PENDING')
const sandbox = { console, SUB_MP_MAX_PENDING: MAX_PENDING, Date, isFinite, Number, String, RegExp }
try {
  vm.createContext(sandbox)
  vm.runInContext(
    extractFn(apiSrc, '_isHttpUrl') + '\n' +
    extractFn(apiSrc, '_subStripTags') + '\n' +
    extractFn(apiSrc, '_subHttps') + '\n' +
    extractFn(apiSrc, '_rssParseItems') + '\n' +
    extractFn(apiSrc, '_wechatMpBase') + '\n' +
    extractFn(apiSrc, '_subPendingOf') + '\n' +
    extractFn(apiSrc, '_subPendingMerge') + '\n' +
    extractFn(apiSrc, '_subDayKey') + '\n' +
    extractFn(apiSrc, '_subDigestDue') + '\n' +
    extractFn(apiSrc, '_subBrand') + '\n' +
    'this.__rss = _rssParseItems; this.__base = _wechatMpBase; this.__merge = _subPendingMerge;' +
    'this.__due = _subDigestDue; this.__day = _subDayKey; this.__brand = _subBrand;',
    sandbox, { timeout: 5000 })
} catch (e) {
  check('D0 提取并运行公众号函数失败', false, String(e && e.message))
}

if (sandbox.__rss) {
  const rss2 = '<?xml version="1.0"?><rss><channel><title>t</title>' +
    '<item><title><![CDATA[第一篇 &amp; 标题]]></title><link>https://mp.weixin.qq.com/s/AAA</link>' +
    '<guid>AAA</guid><pubDate>Mon, 05 Oct 2026 10:00:00 GMT</pubDate>' +
    '<description><![CDATA[<img src="http://mmbiz.qpic.cn/a.jpg">摘要]]></description></item>' +
    '<item><title>第二篇</title><link>https://mp.weixin.qq.com/s/BBB</link></item>' +
    '</channel></rss>'
  const r = sandbox.__rss(rss2)
  check('D1 RSS2.0 解析出 2 条', r.length === 2, 'got=' + r.length)
  check('D2 CDATA + HTML 实体被正确还原（`&amp;` ⇒ `&`，不是原样带标签）',
    r[0] && r[0].title === '第一篇 & 标题', 'got=' + (r[0] && r[0].title))
  check('D3 幂等 id 取 guid（判新游标靠它，不能每次抓取都变）',
    r[0] && r[0].id === 'AAA', 'got=' + (r[0] && r[0].id))
  check('D4 🚨 封面一律升 https（QQ 客户端对 http 图有混合内容拦截风险）',
    r[0] && r[0].cover === 'https://mmbiz.qpic.cn/a.jpg', 'got=' + (r[0] && r[0].cover))
  check('D5 没时间戳的条目 ts=0（**不得**用 Date.now() 冒充发布时间，否则永远判成「刚刚更新」）',
    r[1] && r[1].ts === 0, 'got=' + (r[1] && r[1].ts))
  check('D6 有 pubDate 的条目 ts 是毫秒时间戳',
    r[0] && r[0].ts > 1e12 && r[0].ts < 2e12, 'got=' + (r[0] && r[0].ts))

  const atom = '<feed><entry><title>T1</title><link href="https://x/1"/><id>u1</id></entry></feed>'
  const ra = sandbox.__rss(atom)
  check('D7 Atom（<entry> + href 型 link）也能解析（聚合站两种格式都在用）',
    ra.length === 1 && ra[0].url === 'https://x/1', JSON.stringify(ra))
  check('D8 非 XML（如登录页 HTML）⇒ 0 条，**不抛异常**（抓取侧据此如实报「没解析到条目」）',
    (function () { try { return sandbox.__rss('<html><body>请扫码登录</body></html>').length === 0 } catch (e) { return false } })())
}

if (sandbox.__base) {
  check('D9 未配置 / 停用 / 非 http(s) ⇒ 一律空串（调用方据此报「未配置」，绝不拿去发请求）',
    sandbox.__base(null) === '' &&
    sandbox.__base({ baseUrl: 'https://a.com', enabled: false }) === '' &&
    sandbox.__base({ baseUrl: 'a.com' }) === '')
  const b = sandbox.__base({ baseUrl: 'https://a.com/' })
  check('D10 合法地址原样返回且去掉结尾斜杠（避免拼出 //api/...）', b === 'https://a.com', 'got=' + b)
}

if (sandbox.__merge) {
  const m0 = sandbox.__merge({ pendingItems: [] }, [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }])
  check('D11 空队列 + 两条新条目 ⇒ 入队 2', m0.length === 2, 'got=' + m0.length)
  const m1 = sandbox.__merge({ pendingItems: m0 }, [{ id: 'b', title: 'B' }, { id: 'c', title: 'C' }])
  check('D12 🚨 重复 id 不入队（否则汇总里会出现同一篇两次）',
    m1.length === 3 && m1.filter(x => x.id === 'b').length === 1, 'got=' + JSON.stringify(m1.map(x => x.id)))
  const many = []
  for (let i = 0; i < MAX_PENDING + 5; i++) many.push({ id: 'k' + i, title: 'T' + i })
  const m2 = sandbox.__merge({ pendingItems: [] }, many)
  check('D13 队列有上限 ' + MAX_PENDING + '（防长期不发把记录撑爆）',
    m2.length === MAX_PENDING, 'got=' + m2.length)
}

if (sandbox.__due) {
  // 固定一个「北京时间 21:00」的时刻：UTC 2026-10-05T13:00Z ⇒ 北京 21:00
  const at21 = Date.parse('2026-10-05T13:00:00Z')
  const at10 = Date.parse('2026-10-05T02:00:00Z')   // 北京 10:00
  check('D14 到点且当天没发过 ⇒ 该发',
    sandbox.__due({ digestHour: 20, pendingDigestDate: '' }, at21) === true)
  check('D15 没到点（10:00 < 20:00）⇒ 不发（白天静默采集）',
    sandbox.__due({ digestHour: 20, pendingDigestDate: '' }, at10) === false)
  check('D16 🚨 当天已发过 ⇒ 不再发（否则每 5 分钟一轮会反复刷同一份汇总）',
    sandbox.__due({ digestHour: 20, pendingDigestDate: sandbox.__day(at21) }, at21) === false)
  check('D17 🚨 _subDayKey 按**北京时间**算日界（用 UTC 会把早上 8 点前的更新算进前一天）',
    sandbox.__day(Date.parse('2026-10-05T16:30:00Z')) === '2026-10-06',
    'got=' + sandbox.__day(Date.parse('2026-10-05T16:30:00Z')))
}

if (sandbox.__brand) {
  check('D18 三源图标/缺省名/按钮文案各不相同（公众号是 📢 / 公众号 / 查看全文）',
    sandbox.__brand('wechatMp').icon === '📢 ' &&
    sandbox.__brand('wechatMp').defName === '公众号' &&
    sandbox.__brand('bilibili').icon === '📺 ' &&
    sandbox.__brand('weibo').icon === '🧣 ' &&
    sandbox.__brand('wechatMp').openOne !== sandbox.__brand('bilibili').openOne)
}

/* ══════════════════════════════════════════════════════════════
 * E. 小程序端
 * ══════════════════════════════════════════════════════════════ */
section('=== E. 小程序端（三选一 / 字段有定义 / 提交分派 / 样式类 / 旧路径未动）===')
check('E1 🚫 快捷订阅面板不再含公众号表单（重复入口已下线）：idxWxml 无 data-type="wechatMp"',
  !/data-type="wechatMp"/.test(idxWxml),
  'idxWxml 仍含 data-type="wechatMp"')
check('E1b 公众号唯一入口仍在：index 上方「📰 公众号订阅（订阅制）」group-picker（goWechatFlow）',
  /bindtap="goWechatFlow"/.test(idxWxml) && /📰 公众号订阅（订阅制）/.test(idxWxml))
const idxCode = stripComments(idxSrc)
check('E2 🚫 idxSrc 提交不再分派 addWechatMp（公众号一律走 wechat/add）',
  !/await\s+API\.subscribe\.addWechatMp/.test(idxCode),
  'idxSrc 仍调 API.subscribe.addWechatMp')
check('E2b wechat/add 页仍承接口：wAddJs 调 API.subscribe.addWechatMp(payload)',
  /API\.subscribe\.addWechatMp/.test(wAddJs))
check('E2c 🚨 旧 B站/微博 分派原样保留（未被误删）',
  /type\s*===\s*'bilibili'\s*\?\s*await\s+API\.subscribe\.addBili/.test(idxSrc) &&
  /API\.subscribe\.addWeibo/.test(idxSrc))
check('E3 🚫 idxSrc 提交不再读 mpUid（公众号标识处理已迁出）',
  !/this\.data\.mpUid/.test(idxCode) && !/const\s+uid\s*=\s*this\.data\.mpUid/.test(idxCode),
  'idxSrc 仍读 mpUid')
check('E4 🚫 _quickFirstMissing 不再有 wechatMp 独立分支（公众号校验已迁出）',
  (function () {
    const f = extractFn(idxSrc, '_quickFirstMissing')
    return f.indexOf("type === 'wechatMp'") < 0
  })(), 'idxSrc._quickFirstMissing 仍含 wechatMp 分支')
check('E5 🚫 idxSrc 提交不再带 mpDigest / payload.digest（汇总配置已迁出到 wechat/add）',
  !/payload\.digest\s*=/.test(idxCode) && !/this\.data\.mpDigest/.test(idxCode),
  'idxSrc 仍带 mpDigest')
const idxKeys = dataKeysOf(idxSrc)
const MP_FORM_FIELDS = ['mpName', 'mpUid', 'mpUidError', 'mpKeyword', 'mpSearching', 'mpResults',
  'mpSearched', 'mpSearchHint', 'mpDigest', 'mpDigestHours', 'mpDigestHourOpts', 'mpDigestIdx',
  'mpDigestHourText', 'mpTplOpts', 'mpTplIdx', 'mpTplLabel', 'mpTplDesc']
const formMiss = MP_FORM_FIELDS.filter(k => idxKeys.has(k))
check('E6 🚫 idxSrc data 不再定义快捷公众号表单专属字段',
  formMiss.length === 0, 'idxSrc 仍定义：' + formMiss.join(','))
const MP_RETAIN_FIELDS = ['mpCfgOpen', 'mpCfgBase', 'mpCfgToken', 'mpCfgHasToken', 'mpCfgEnabled',
  'mpCfgBusy', 'mpCfgHint', 'mpCfgLoaded', 'tplList', 'tplOpen', 'tplSubId', 'tplKey', 'tplPreview',
  'tplFrom', 'tplEmpty', 'tplBusy', 'tplSaving', 'tplHint', 'mpCount']
const retainMiss = MP_RETAIN_FIELDS.filter(k => !idxKeys.has(k))
check('E6b ✅ 文章源-模板弹窗字段与列表计数仍保留（存量公众号订阅需管理文章源/换模板）',
  retainMiss.length === 0, '缺失：' + retainMiss.join(','))
const MP_FORM_METHODS = ['onMpKeywordInput', 'doMpSearch', 'pickMpResult', 'onMpNameInput',
  'onMpUidInput', 'onMpDigestToggle', 'onMpDigestHour', 'onMpTplChange']
const formM = MP_FORM_METHODS.filter(k => idxKeys.has(k))
check('E7 🚫 idxSrc 不再定义快捷公众号表单方法', formM.length === 0, 'idxSrc 仍定义：' + formM.join(','))
const MP_RETAIN_METHODS = ['loadMpCfg', 'openMpCfg', 'closeMpCfg', 'onMpCfgBaseInput',
  'onMpCfgTokenInput', 'saveMpCfg']
const retainM = MP_RETAIN_METHODS.filter(k => !idxKeys.has(k))
check('E7c ✅ 文章源弹窗方法仍保留（openMpCfg 等，否则存量公众号无法改文章源）',
  retainM.length === 0, '缺失：' + retainM.join(','))
const idxRootMiss = wxmlRoots(idxWxml).filter(k => !KW.has(k) && !idxKeys.has(k))
check('E8 index 页 WXML 引用的裸根字段全部有定义', idxRootMiss.length === 0, idxRootMiss.slice(0, 12).join(','))

// 🚨 wxml 的类必须真在 wxss 里定义（小程序 CSS 只能页面级复刻，缺类 = 样式全掉且不报错）
const used = new Set()
for (const m of idxWxml.matchAll(/class="([^"]*)"/g)) {
  for (const c of String(m[1]).split(/\s+/)) {
    if (c && !/^\{\{/.test(c) && /^(mp-|item-mp|kb-)/.test(c)) used.add(c)
  }
}
const missCls = [...used].filter(c => !new RegExp('\\.' + c.replace(/[-]/g, '\\-') + '\\s*[,{ .:]').test(idxWxss))
check('E9 WXML 用到的 mp-* / kb-* / item-mp 类全部在 wxss 里有定义', missCls.length === 0, missCls.join(','))

check('E10 🚨 B站 / 微博 原路径**未被改动**：UID 输入行、识别昵称、清空按钮都还在',
  /bindinput="onQuickUidInput"/.test(idxWxml) &&
  /bindtap="onQuickResolve"/.test(idxWxml) &&
  /bindtap="onQuickClear"/.test(idxWxml) &&
  /纯数字 UID/.test(idxWxml))
check('E11 🚨 公众号能力边界在 wechat 流程页**建之前**就讲清（不在快捷面板了）',
  /微信没有公开/.test(wIdxWxml) && /微信没有公开/.test(wAddWxml))
check('E12 列表 tab 与条目都认第三种源（不然公众号订阅会「加得进、看不见」）',
  /data-tab="wechatMp"/.test(idxWxml) &&
  /item\.type\s*===\s*'wechatMp'\s*\?\s*'📢'/.test(idxWxml) &&
  /mpCount/.test(idxWxml))
check('E13 汇总态在列表里可见（「几点发 · 队列几篇」，否则用户会以为订阅坏了）',
  /item\.digest/.test(idxWxml) && /item\.pendingCount/.test(idxWxml))
check('E14 公众号缺文章源时列表项有可点的「去配置文章源」入口（报错文案本身不可点 ⇒ 用户找不到路）',
  /class="item-fix-link"[^>]*bindtap="openMpCfg"/.test(idxWxml))
check('E15 新增「去配置文章源」入口的样式已定义（缺类 = 渲染成无样式的裸文字）',
  /\.item-fix-link\s*[,{ .:]/.test(idxWxss))

console.log('\n' + '─'.repeat(52))
console.log('共 ' + (pass + fail) + ' 条断言，失败 ' + fail + ' 条')
if (fail === 0) console.log('\u2705 全部 ' + pass + ' 项通过')
process.exit(fail === 0 ? 0 : 1)
