'use strict'
/* eslint-disable no-console */
// scripts/verify-subscribe-push.js
// 契约守卫：把「订阅动态推送」这条链路锁死（2026-09-28 实装）。
//
// 被锁的核心契约（每条都有真跑断言，不做纯字符串包含）：
//   1. 抓取侧多级回退 + **内部截止预算**（否则多个 5s 候选串起来会顶穿 api 15s 硬上限）；
//   2. B站 按名搜索**必须用结果里的 mid 精确过滤**（否则会把别人的视频挂到本 UP主 名下）；
//   3. 判新游标放在**订阅记录**上：首次只写基线不推送、发送失败绝不写游标（下轮自动重试）；
//   4. 卡片键盘**绝不出死按钮**（无有效 URL 时不挂键盘）；
//   5. scheduler 只做「周期驱动」：时间槽去重 + 显式 job 绕过节流 + await 调用 api。
//
// 跑法：node scripts/verify-subscribe-push.js
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const ROOT = path.join(__dirname, '..')

let pass = 0, fail = 0
const failures = []
function ok(name, cond) {
  if (cond) { pass++ } else { fail++; failures.push(name); console.log('  ❌ ' + name) }
}
function read(p) { return fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n') }
// 🚨 守卫自身会骗人：断言「某段代码已删除」时，注释里为解释原因而**复述该段代码**会命中自己。
//   凡「不得再出现」类断言，一律先 stripComments 再查（与 verify-welcome-card 同款实现）。
const stripComments = (s) => s.replace(/^[ \t]*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')
// 括号配平提取
function balanced(src, openIdx, o, c) {
  o = o || '{'; c = c || '}'
  let d = 0
  for (let i = openIdx; i < src.length; i++) {
    if (src[i] === o) d++
    else if (src[i] === c) { d--; if (d === 0) return src.slice(openIdx, i + 1) }
  }
  return src.slice(openIdx)
}
// 🚨 找函数体的左花括号不能直接 indexOf('{')：参数默认值形如 `function f(a, opts = {})`
//    会先暴露 `{}` 的 `{`，配平立刻收尾 ⇒ 提取到空函数体（断言集体 FAIL 却看着像「代码没写」）。
function extractFn(src, name) {
  const m = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(').exec(src)
  if (!m) return ''
  const parenOpen = src.indexOf('(', m.index)
  const parenClose = balanced(src, parenOpen, '(', ')')
  const afterParen = parenOpen + parenClose.length
  const open = src.indexOf('{', afterParen)
  if (open < 0) return ''
  return src.slice(m.index, open) + balanced(src, open)
}
function runFn(src, name, deps) {
  const body = extractFn(src, name)
  if (!body) throw new Error('未找到函数 ' + name)
  const keys = Object.keys(deps || {})
  const factory = new Function(keys.join(', '), 'return (' + body.replace(/^(async\s+)?function\s+/, 'function ') + ')')
  return factory.apply(null, keys.map(k => deps[k]))
}
const numOf = (src, name) => {
  const m = new RegExp('const\\s+' + name + '\\s*=\\s*(\\d+)').exec(src)
  return m ? Number(m[1]) : NaN
}

console.log('\n================ 订阅动态推送 契约自检 ================\n')

const IDX = read('cloudfunctions/qq-bot-api/index.js')
const SCH = read('cloudfunctions/qq-bot-scheduler/index.js')

// ═══════════ A. 抓取侧：B站 多级回退（含内部截止预算） ═══════════
console.log('── A. 抓取侧：B站 多级回退')
const biliFeed = extractFn(IDX, '_biliFeedItems')
ok('A1 存在 _biliFeedItems(uid, name)', !!biliFeed && /_biliFeedItems\s*\(\s*uid\s*,\s*name\s*\)/.test(IDX))
// ⚠️ 不能拿「出现次数」判调用点：函数**定义行** `async function _biliFeedItems(uid, name) {` 也匹配
// ⚠️ 2026-10-05：新增第三个调用点 `_subFeedOf`（detail/check_now/digest_send_now 的统一取数入口），
//    它也必须带 name —— B站按名搜索是当前唯一可用源，漏传 name 就直接抓不到。
ok('A1b 三个调用点都传了 name（preview / push_scan / _subFeedOf）',
  (IDX.match(/await\s+_biliFeedItems\(uid,\s*name\)/g) || []).length === 2 &&
  (IDX.match(/await\s+_biliFeedItems\(src\.uid,\s*src\.name\)/g) || []).length === 1 &&
  /_subFeedOf[\s\S]{0,400}_biliFeedItems\(uid,\s*name\)/.test(extractFn(IDX, '_subFeedOf')))
ok('A2 已删除「必 412」的空间动态端点（不得出现在可执行 URL 里）', IDX.indexOf("'https://api.bilibili.com/x/polymer") < 0)
ok('A2b 已删除死代码 _biliParseDynamic', (IDX.match(/_biliParseDynamic/g) || []).length === 0)
ok('A3 已删除 space_history 端点（404 已下线）', IDX.indexOf('space_history') < 0 || !/https?:\/\/[^\s'"]*space_history/.test(IDX))
ok('A4 内部截止预算函数 left() 存在', /const\s+left\s*=\s*function/.test(biliFeed))
const httpGets = (biliFeed.match(/_subHttpGet\(/g) || []).length
const capped = (biliFeed.match(/Math\.min\([^)]*left\(\)\s*\)/g) || []).length
ok('A5 每次外网请求都按剩余预算封顶（' + capped + '/' + httpGets + '）', httpGets > 0 && capped >= httpGets)
ok('A6 三个候选 tag 齐全（wbi_vlist / vlist / search_mid）',
  /'bili:wbi_vlist'/.test(biliFeed) && /'bili:vlist'/.test(biliFeed) && /'bili:search_mid'/.test(biliFeed))
ok('A7 WBI 签名仍带指纹参数（dm_img_*）', /dm_img_list/.test(biliFeed) && /dm_img_str/.test(biliFeed) && /dm_img_inter/.test(biliFeed))
ok('A8 无空 catch（失败原因必须进 diag）', !/catch\s*\([^)]*\)\s*\{\s*\}/.test(biliFeed))
ok('A9 每个候选失败都会 push 出诊断', (biliFeed.match(/diag\.push\(/g) || []).length >= 4)

// ── A10 真跑：按名搜索必须 mid 精确过滤（反例：别人的视频不得混入）──
const biliBvid = runFn(IDX, '_biliBvid', {})
const stripTags = runFn(IDX, '_subStripTags', {})
const toHttps = runFn(IDX, '_subHttps', {})
const parseSearch = runFn(IDX, '_biliParseSearch', { _biliBvid: biliBvid, _subStripTags: stripTags, _subHttps: toHttps })
const searchJson = {
  code: 0,
  data: {
    result: [
      { mid: 999, bvid: 'BV1AAAAAAAAA', title: '<em class="keyword">别的</em>人的视频', pic: '//i0.hdslb.com/a.jpg', pubdate: 1700000000 },
      { mid: 123, bvid: 'BV1BBBBBBBBB', title: '我要的投稿', pic: 'http://i0.hdslb.com/b.jpg', pubdate: 1700000100 },
      { mid: '123', bvid: 'BV1CCCCCCCCC', title: '第二条', pic: 'https://i0.hdslb.com/c.jpg', pubdate: 1700000200 },
    ],
  },
}
const got = parseSearch(searchJson, 123)
ok('A10 只保留该 mid 的投稿（2/3）', got.length === 2 && got.every(x => x.id !== 'BV1AAAAAAAAA'))
ok('A10b mid 数字/字符串两种形态都能匹配', got.length === 2)
ok('A10c 标题去 HTML 标签', got.every(x => x.title.indexOf('<') < 0))
ok('A10d cover 统一升 https', got.every(x => /^https:\/\//.test(x.cover)))
ok('A10e ts 由 pubdate（秒）换算', got[0].ts === 1700000100 * 1000)
ok('A10f 返回空数组而不是抛错（搜不到不影响后续回退）', parseSearch({ code: -412, message: 'banned' }, 123).length === 0)

// ── A11 真跑：投稿列表解析 ──
const parseVlist = runFn(IDX, '_biliParseVlist', { _biliBvid: biliBvid, _subHttps: toHttps })
const vl = parseVlist({ code: 0, data: { list: { vlist: [
  { bvid: 'BV1DDDDDDDDD', title: 't1', pic: '//x/a.jpg', created: 1700000000 },
  { bvid: '', title: 'no bvid', created: 1 },
] } } })
ok('A11 跳过无 bvid 的条目', vl.length === 1)
ok('A11b url 为标准视频页', vl[0].url === 'https://www.bilibili.com/video/BV1DDDDDDDDD')
ok('A11c created 秒 → ts 毫秒', vl[0].ts === 1700000000000)

// ── A12 真跑：WBI 签名（打乱表 + wts + w_rid）──
const tabMatch = /const\s+BILI_MIXIN_KEY_ENC_TAB\s*=\s*\[([\s\S]*?)\]/.exec(IDX)
ok('A12 找到 MIXIN_KEY_ENC_TAB', !!tabMatch)
const TAB = eval('[' + tabMatch[1] + ']')
ok('A12b TAB 是 0..63 的合法排列', TAB.length === 64 && new Set(TAB).size === 64 && Math.min.apply(null, TAB) === 0 && Math.max.apply(null, TAB) === 63)
const mixinKey = runFn(IDX, '_biliMixinKey', { BILI_MIXIN_KEY_ENC_TAB: TAB })
ok('A12c mixin 恒为 32 位（按 TAB 打乱后截断）', mixinKey('abcdefghijklmnopqrstuvwxyz012345', 'ZYXWVUTSRQPONMLKJIHGFEDCBA987654').length === 32)
const wbiSign = runFn(IDX, '_biliWbiSign', { crypto })
const qs = wbiSign({ mid: '123', ps: 5, keyword: "a!'()*b" }, 'MIXINKEY0123456789ABCDEFGHIJKLM')
const qp = qs.split('&').filter(Boolean)
const paramKeys = qp.filter(x => x.indexOf('=') > 0).map(x => x.split('=')[0])
ok('A13 签名含 wts', paramKeys.indexOf('wts') >= 0)
ok('A13b 签名含 w_rid', paramKeys.indexOf('w_rid') >= 0)
ok('A13c 参数按 key 升序（w_rid 除外）', (() => {
  const k = paramKeys.filter(x => x !== 'w_rid')
  return k.join(',') === k.slice().sort().join(',')
})())
ok('A13d 值里的 !\'()* 被剔除', qs.indexOf('%21') < 0 && decodeURIComponent(qs).indexOf("!'()*") < 0)
ok('A13e w_rid 是 md5(query + mixin) 的 32 位十六进制', (() => {
  const rid = qp.find(x => x.indexOf('w_rid=') === 0).slice(6)
  const query = qp.filter(x => x.indexOf('w_rid=') !== 0).join('&')
  return rid.length === 32 && rid === crypto.createHash('md5').update(query + 'MIXINKEY0123456789ABCDEFGHIJKLM').digest('hex')
})())

// ═══════════ B. 微博：如实降级（不得伪造） ═══════════
console.log('── B. 微博：如实降级')
const weiboFeed = extractFn(IDX, '_weiboFeedItems')
ok('B1 微博多级回退存在', !!weiboFeed)
ok('B1b 微博同样受内部截止预算约束', /const\s+left\s*=\s*function/.test(weiboFeed) && (weiboFeed.match(/Math\.min\([^)]*left\(\)\s*\)/g) || []).length >= 2)
ok('B2 微博失败只返回空 + diag（绝不伪造条目）', /return\s*\{\s*items:\s*\[\]/.test(weiboFeed))
ok('B2b 微博失败返回带 reason（上游不只是一个空 items）', /reason:\s*_subDiagReason\(diag,\s*'weibo'\)/.test(weiboFeed))
ok('B2c B站失败同样带 reason（两侧同口径）', /reason:\s*_subDiagReason\(diag,\s*'bilibili'\)/.test(extractFn(IDX, '_biliFeedItems')))
// 🚨🚨 2026-09-29：preview 的失败原因**不再硬编码一句「需访客登录态」**（那是写死的猜测，
//   与真实端点返回脱钩），改为统一由 _subDiagReason(diag) 从实测诊断里提炼 ⇒ 断言跟着改契约。
ok('B3 preview 失败原因改由 _subDiagReason 产出（与实际端点返回同源）',
  /reason:\s*items\.length\s*\?\s*''\s*:\s*\(\(r\s*&&\s*r\.reason\)\s*\|\|\s*_subDiagReason/.test(extractFn(IDX, 'handleSubscribePreview')))
ok('B3b 不再存在按平台写死的失败原因文案',
  !/未能获取微博动态：该接口需访客登录态/.test(IDX) && !/未能获取 B站 动态：详见 diag/.test(IDX))
// ── 真跑：诊断 → 可读原因（线上实况 107603=432、ajax=200/ok=-100）──
const diagReason = runFn(IDX, '_subDiagReason', {})
const wbDiag = [
  { tag: 'weibo:107603', status: 432, code: null, message: '', url: 'https://m.weibo.cn/api/container/getIndex?type=uid&value=1&containerid=1076031' },
  { tag: 'weibo:107603+p3', status: 432, code: null, message: '', url: 'https://m.weibo.cn/api/container/getIndex?page_type=03' },
  { tag: 'weibo:ajax', status: 200, code: -100, message: '', url: 'https://weibo.com/ajax/statuses/mymblog?uid=1' },
]
const rWb = diagReason(wbDiag, 'weibo')
ok('B4 微博诊断 → 明说「需登录态」', /需登录态/.test(rWb))
ok('B4b 原因串里带各端点真实返回（432 与 -100 都在，失败原因不被吞）',
  rWb.indexOf('432') >= 0 && rWb.indexOf('-100') >= 0)
ok('B4c B站诊断（-799 风控）不误判成「需登录态」',
  !/需登录态/.test(diagReason([{ tag: 'bili:vlist', status: 200, code: -799 }], 'bilibili')))
ok('B4d 诊断全空 → 有兜底文案（绝不返回空串）', diagReason([], 'weibo').length > 4)
ok('B4e 诊断里只有 error 字段（无 status/code）也能给出原因',
  /TIMEOUT/.test(diagReason([{ tag: 'weibo:107603', error: 'TIMEOUT' }], 'weibo')))

// ── B4f 微博聚合源(RSS)（2026-10-06）──
// 微博三条匿名端点实测**全挂**（m 站 432 / PC ajax 200+Forbidden），且官方无「取任意博主」的
// 免授权接口 ⇒ 唯一可用途径是「用户填 https 聚合源」，与公众号同款。
// 契约：① 失败原因必须**指路**（说清要填聚合源），不能只说「需登录态」让用户干等；
//      ② 填了聚合源 ⇒ 优先走它，不碰端点；③ item 形状与另两分支同构（否则卡片渲染缺字段）。
ok('B4f-1 微博失败原因指路到「聚合源(RSS)」（不只是说「需登录态」）',
  /聚合源/.test(diagReason(wbDiag, 'weibo')))
ok('B4f-2 微博失败原因仍保留「需登录态」定性（B4 的口径不能因加了指路而丢失）',
  /需登录态/.test(diagReason(wbDiag, 'weibo')))
ok('B4f-3 _weiboFeedItems 接受 feedUrl 第二参（有聚合源才可能抓到）',
  /function _weiboFeedItems\s*\(uid,\s*feedUrl\)/.test(IDX))
ok('B4f-4 feedUrl 进聚源 key（同一博主不同聚合源不得共用一次抓取结果）',
  (function () {
    // ⚠️ 断言要挂在**真正那行 key**上，且只查「这行里含 feedUrl」——
    //    早先写成「行尾必须是 feedUrl」是错的：行尾是 String(...) 的右括号。
    const line = IDX.split('\n').find(function (l) { return /const key = String\(s\.botAppId/.test(l) }) || ''
    return !!line && /String\(s\.feedUrl \|\| ''\)/.test(line)
  })())
ok('B4f-5 状态回写按 src.recs 的 _id 精确回写（禁用 where feedUrl 空串：存量记录无该字段会命中 0 条）',
  /recIds[\s\S]{0,400}db\.command\.in\(recIds\)/.test(IDX) &&
  !/_subWhere\(\{ botAppId: src\.botAppId \}, \{ type: src\.type, uid: src\.uid, feedUrl:/.test(IDX))
ok('B4f-6 预览与到点推送都传 feedUrl（预览 ≡ 到点，否则预览说抓不到而到点能抓到）',
  (function () {
    const pv = IDX.slice(IDX.indexOf('async function handleSubscribePreview'))
    return /_weiboFeedItems\(uid, feedUrl\)/.test(pv) && /event && event\.feedUrl/.test(pv)
  })())
// B4f-7 微博入口已于 2026-10-06 下线（实测：公共 RSSHub 实例全部 503，
//   要用只能自建 + 配 Cookie + 定期续期，对「订阅一个博主」成本过高）。
//   ⇒ 断言口径**反转**：不再要求前端有 feedUrl 输入，而是要求它**已彻底移除**，
//      且**后端与存量数据仍在**（否则库里 2 条微博订阅会静默损坏 —— 铁律「隐藏≠移除」）。
ok('B4f-7 微博入口已下线：前端**无** feedUrl 输入残留（quickFeedUrl / onQuickFeedUrlInput 都不该有）',
  (function () {
    const fe = read('miniprogram/pages/subscribe/index/index.js')
    const wxml = read('miniprogram/pages/subscribe/index/index.wxml')
    return fe.indexOf('quickFeedUrl') < 0 && fe.indexOf('onQuickFeedUrlInput') < 0 &&
      wxml.indexOf('bindinput="onQuickFeedUrlInput"') < 0
  })(), '前端仍有微博 feedUrl 输入残留')
ok('B4f-7b 微博平台按钮已从快捷订阅区移除（但**列表 tab 保留**，存量要能删）',
  (function () {
    const wxml = read('miniprogram/pages/subscribe/index/index.wxml')
    const noCreateEntry = wxml.indexOf('data-type="weibo"') < 0
    // 列表 tab 仍在，且带 wx:if="{{weiboCount > 0}}" ⇒ 删完自动消失
    const hasLegacyTab = /data-tab="weibo"/.test(wxml) && /wx:if="\{\{weiboCount > 0\}\}"/.test(wxml)
    return noCreateEntry && hasLegacyTab
  })(), '平台按钮未移除，或列表 tab 未按「计数>0 才显示」保留')
ok('B4f-7c 后端**仍保留**微博支持（SUB_TYPES 含 weibo + _weiboFeedItems 在）',
  /const SUB_TYPES = \['bilibili', 'weibo', 'wechatMp'\]/.test(IDX) &&
  /function _weiboFeedItems/.test(IDX),
  '后端微博被删 ⇒ 存量订阅会静默损坏')
ok('B4f-8 聚合源地址不回显完整值（第三方 RSS 的 token 常在 path/query，只回 host）',
  /function _subFeedHost\s*\(/.test(IDX) && /feedHost:\s*_subFeedHost\(/.test(IDX) &&
  !/\n\s*feedUrl:\s*String\(x\.feedUrl/.test(IDX))
// B4f-9 🚨 `_taskFetchFeed` 的条目字段名是 **text**（不是 title）——它服务 _taskBuildFeed。
//   写 it.title ⇒ 恒 undefined ⇒ 标题全变「（无正文）」。这是 2026-10-06 线上冒烟实测抓到的
//   （source=weibo:feed、ok=true，但三条 title 全空）。断言直接锁「必须兜住 text」。
ok('B4f-9 微博聚合源分支读 it.text（_taskFetchFeed 的真实字段名，漏了标题恒为空）',
  (function () {
    const b = extractFn(IDX, '_weiboFeedItems') || ''
    return /it\.title \|\| it\.text/.test(b) && /it\.text \|\| it\.title/.test(b)
  })())
ok('B4f-10 微博 RSS item 必带 id（判重游标；漏了则每轮都判为新 ⇒ 重复推送）',
  (function () {
    const b = extractFn(IDX, '_weiboFeedItems') || ''
    return /id:\s*id\s*,/.test(b)
  })())

// ═══════════ C. 卡片：键盘无死按钮 + markdown 安全 ═══════════
console.log('── C. 推送卡片')
const subTimeText = runFn(IDX, '_subTimeText', {})
const mdSafe = runFn(IDX, '_subMdSafe', {})
// 封面尺寸解析三件套：_subCard / _songCard 现在依赖 _imgMdOk，必须先取出真实实现再注入
const imgMdOk = runFn(IDX, '_imgMdOk', {})
const imgMd = runFn(IDX, '_imgMd', {})
const imgSizeOf = runFn(IDX, '_imgSizeOf', {})
// ⚠️ _subCard 之后新增了 _subKindVerb 依赖（「更新了新视频 / 发了新微博」文案），
//    注入表必须同步补齐，否则守卫自身抛 ReferenceError ≠ 实现有问题。
const subKindVerb = runFn(IDX, '_subKindVerb', {})
// ⚠️ 2026-10-05 补：_subCard 第一行就是 `const b = _subBrand(type)`，
//    注入表漏了它 ⇒ 守卫抛 ReferenceError（守卫自己的锅，不是实现有问题）。
const subBrand = runFn(IDX, '_subBrand', {})
// 再有：_isHttpUrl（URL 合法性）/ _chanTitleOf（按显示宽度收边）—— 同样是后来加进 _subCard 的依赖
const isHttpUrl = runFn(IDX, '_isHttpUrl', {})
const chanTitleOf = runFn(IDX, '_chanTitleOf', {})
const subCard = runFn(IDX, '_subCard', { _subMdSafe: mdSafe, _subTimeText: subTimeText, _imgMdOk: imgMdOk, _subKindVerb: subKindVerb, _subBrand: subBrand, _isHttpUrl: isHttpUrl, _chanTitleOf: chanTitleOf })
const cardNoUrl = subCard('bilibili', '某UP主', { id: 'x', title: '标题', url: '', kind: '视频', ts: 1700000000000 })
ok('C1 无有效 URL → 不挂键盘（否则就是死按钮）', cardNoUrl.keyboard === null)
const COVER_MD = '![封面 #480px #300px](https://i0.hdslb.com/x.jpg)'
const card = subCard('bilibili', '某UP主', { id: 'x', title: '标题', url: 'https://www.bilibili.com/video/BV1', coverMd: COVER_MD, kind: '视频', ts: 1700000000000 })
ok('C2 有 URL → 键盘按钮为跳转类型 action.type=0', !!(card.keyboard && card.keyboard.content.rows[0].buttons[0].action.type === 0))
ok('C2b 按钮 permission.type=2（所有人可点）', card.keyboard.content.rows[0].buttons[0].action.permission.type === 2)
ok('C2c 按钮 data 就是 URL（不会变成死按钮）', card.keyboard.content.rows[0].buttons[0].action.data === 'https://www.bilibili.com/video/BV1')
ok('C2d 按钮有 unsupport_tips', !!card.keyboard.content.rows[0].buttons[0].action.unsupport_tips)
// ⚠️ 断言「标题片段」而非整条 markdown：卡片本就带 `**加粗**` 语法，整体匹配必然误报
ok('C3 标题里的 markdown 元字符被抹掉（否则整条发送失败）', !/[*_`\[\]()]/.test(mdSafe('标题 `code` [链接](url) _斜_')))
const badTitle = subCard('bilibili', 'a*b', { id: 'x', title: '标题 `code` [链接](url) _斜_', url: 'https://x/y', kind: '视频', ts: 0 })
ok('C3b 标题片段进入卡片后已无原文元字符', badTitle.markdown.content.indexOf('`code`') < 0 && badTitle.markdown.content.indexOf('[链接]') < 0)
ok('C3c 名称同样被安全化', badTitle.markdown.content.indexOf('a*b') < 0)
ok('C4 三级降级内容齐备（带图 / 无图 / 纯文本）', !!card.markdown.content && !!card.fallbackMarkdown.content && !!card.plain)
ok('C4b 无图降级确实去掉了图片语法', card.fallbackMarkdown.content.indexOf('![') < 0)
ok('C4c 纯文本兜底带 URL（用户仍能点）', card.plain.indexOf('https://www.bilibili.com/video/BV1') > 0)
// ── 🚨🚨 2026-09-28 封面显式尺寸契约（「PC 有封面、手机没封面」修复）──
ok('C5 合法片段原样进 markdown', card.markdown.content.indexOf(COVER_MD) >= 0)
ok('C5b 图片带**显式尺寸**（手机端可见的唯一条件）', /#\d+px\s#\d+px/.test(card.markdown.content))
const noSize = subCard('bilibili', 'n', { id: 'x', title: 't', url: 'https://x/y', coverMd: '![封面](https://x/y.jpg)', kind: '视频', ts: 0 })
ok('C5c 无尺寸片段被 _imgMdOk 拦下（宁可无图，也不发手机端看不见的图）', noSize.markdown.content.indexOf('![') < 0)
const junkCover = subCard('bilibili', 'n', { id: 'x', title: 't', url: 'https://x/y', coverMd: 'javascript:alert(1)', kind: '视频', ts: 0 })
ok('C5d 非法片段被拦下（不破坏 markdown 语法）', junkCover.markdown.content.indexOf('![') < 0)
const noCover = subCard('bilibili', 'n', { id: 'x', title: 't', url: 'https://x/y', kind: '视频', ts: 0 })
ok('C5e 完全不带封面 → 无图（不抛、不残缺）', noCover.markdown.content.indexOf('![') < 0)
ok('C6 _imgMdOk 在 api 侧存在且只认「单行 + 显式尺寸 + https」',
  !!extractFn(IDX, '_imgMdOk') && /#\\s\*\\d\+px/.test(extractFn(IDX, '_imgMdOk')))
ok('C6b _imgMd 产出官方语法 ![摘要 #宽px #高px](url)',
  imgMd('https://x/y.jpg', '封面', 480, 300) === '![封面 #480px #300px](https://x/y.jpg)')
ok('C6c _imgSizeOf 能解析真实图片头（PNG）', (() => {
  const b = Buffer.alloc(24)
  b.writeUInt32BE(0x89504E47, 0); b.writeUInt32BE(0x0D0A1A0A, 4)
  b.writeUInt32BE(1024, 16); b.writeUInt32BE(768, 20)
  const r = imgSizeOf(b)
  return r && r[0] === 1024 && r[1] === 768
})())
ok('C6d _imgSizeOf 对未知格式返回 null（不抛）', imgSizeOf(Buffer.alloc(32, 7)) === null)
ok('C8 _songCard 也改收封面片段（点歌卡片同源修复）',
  /function _songCard\(songName, singer, coverMd, qmUrl, extraLine\)/.test(IDX) &&
  /function _songCard\(songName, singer, coverMd, qmUrl, extraLine\)/.test(SCH))
// 🚨 断言必须**限定在 _songCard 内**：原写法统计「全文件出现次数 === 1」，
//    任何新增的同类收口写法（如 2026-09-30 的视频链接卡 `_webVideoLinkCard` 也用 `_imgMdOk(coverMd)`）
//    都会把它撞红 —— 断的应是「歌卡做了收口」这件事，不是「全仓只许出现一次」。
// （与项目惯例一致：断语义，不锁字面量/计数。）
ok('C8b 两侧 _songCard 都用 _imgMdOk 收口（封面片段合法性收口）',
  /_imgMdOk\(coverMd\)/.test(extractFn(IDX, '_songCard')) && /_imgMdOk\(coverMd\)/.test(extractFn(SCH, '_songCard')))
// ── 🚨 判活探针：preview 回传「实际会发送的卡片正文」──
const preview = extractFn(IDX, 'handleSubscribePreview')
ok('C9 preview 回传实际会发送的卡片正文（判活探针 + 预览名副其实）',
  /sampleMarkdown:/.test(preview) && /coverMd:/.test(preview))
ok('C9b preview 的样张封面走 _coverMd（带显式尺寸），不是裸 URL',
  /await _coverMd\(items\[0\]\.cover/.test(preview))
// ⚠️ 2026-10-05 修：样张调用早已从 `name || ('UID ' + uid)` 改成 `name || ''`
//    （名称缺省统一交给 _subBrand().defName，'UID https://xxx' 会把整条 RSS 地址顶进标题行）。
ok('C9c preview 用 _subCard 构造样张（预览与实际发送同源，不会漂移）',
  /_subCard\(type,\s*name \|\| '',\s*Object\.assign\(\{\}, items\[0\], \{ coverMd: coverMd \}\)\)/.test(preview))
ok('C9d preview 的封面解析包了 try（失败退无图，不影响预览本身）',
  /try \{ coverMd = await _coverMd/.test(preview))

// ═══════════ D. 扫描推送：判新与去重契约 ═══════════
console.log('── D. 扫描推送：判新与去重')
// ⚠️ 2026-10-05：发送链路已抽成 **_subDeliverOne 唯一出口**（定时扫描 / 立即检查 / 立即推送汇总
//    三条触发路径共用）。降级链（群三级 + 频道分派）的断言必须覆盖这个出口，
//    否则「实现搬了家」⇒ 断言扫的是 push_scan 的旧残留 ⇒ 假绿。
const scan = extractFn(IDX, 'handleSubscribePushScan') + '\n' + extractFn(IDX, '_subDeliverOne')
ok('D0 扫描与手动入口共用 _subDeliverOne（发送只有一份实现）',
  /_subDeliverOne\(/.test(extractFn(IDX, 'handleSubscribePushScan')) &&
  /_subDeliverOne\(/.test(extractFn(IDX, 'handleSubscribeDigestSendNow')))
ok('D1 存在 handleSubscribePushScan', !!scan)
ok('D2 一次读取全部启用订阅且带 orderBy（limit 不带 orderBy ＝ 非确定性）', /\.where\(where\)\.orderBy\('createdAt'/.test(scan))
ok('D3 首次不推：无 lastPushedItemId 时只写基线并 continue', (() => {
  const i = scan.indexOf('if (!lastId)')
  if (i < 0) return false
  const seg = scan.slice(i, i + 700)
  return /lastPushedItemId/.test(seg) && /lastBaselineAt/.test(seg) && /continue/.test(seg) && !/sendGroupMessage/.test(seg)
})())
// ⚠️ 判新逻辑已抽成 _subNewItems(items, lastId)（3.4 多更聚合的前置）：循环里只负责
//    取结果并分支，故此处同时断言「调用点」与「helper 在基线=最新时返回空」两件事。
ok('D4 判新走 _subNewItems(items, lastId)（最新已推过 → 空数组 → skipped）',
  /_subNewItems\(items,\s*lastId\)/.test(scan) && /!newItems\.length\)\s*\{\s*out\.skipped\+\+/.test(scan))
ok('D4b _subNewItems 用条目 id 与基线比对，基线即最新时返回空', (() => {
  const fn = extractFn(IDX, '_subNewItems')
  return /String\(i\.id\)\s*===\s*id/.test(fn) && /idx === 0\)\s*return \[\]/.test(fn)
})())
ok('D5 发送失败分支绝不写 lastPushedItemId（下轮自动重试）', (() => {
  const i = scan.indexOf('} else {', scan.indexOf('if (okSent)'))
  if (i < 0) return false
  const seg = scan.slice(i, i + 500)
  // ⚠️ 判「赋值」而不是「出现」：该分支的注释里**刻意**写了 lastPushedItemId 三个字说明「不写它」
  return /lastPushError/.test(seg) && !/lastPushedItemId\s*:/.test(seg)
})())
ok('D6 发送成功才写游标（lastPushedItemId + lastPushAt + pushCount）', (() => {
  const i = scan.indexOf('if (okSent) {')
  if (i < 0) return false
  // ⚠️ 2026-10-05：成功分支里先算了推送历史补丁（logPatch）再写库 ⇒ 固定 500 字符窗口会切不到游标。
  //    改为切到分支结束（`} else {`），断言「成功分支里必须有游标三件套」，语义不变且不随实现长度漂移。
  const end = scan.indexOf('} else {', i)
  const seg = scan.slice(i, end < 0 ? scan.length : end)
  return /lastPushedItemId/.test(seg) && /lastPushAt/.test(seg) && /pushCount/.test(seg)
})())
// ⚠️ 2026-10-05 修：变量名早已从 gid 改成 tg.id（目标统一走 _subTarget 归一化）。
ok('D7 群不可发送时跳过（不算失败）', /setId\[tg\.id\]/.test(scan) && /out\.skipped\+\+/.test(scan))
ok('D8 状态写回带 botAppId（防跨 bot 串改）', /_subWhere\(\{\s*botAppId:\s*src\.botAppId\s*\}/.test(scan))
ok('D9 归属条件不含 ownerUserId', !/ownerUserId/.test(scan))
ok('D10 发送包了超时（_subTimeout）且 await', /await\s+_subTimeout\(client\.sendGroupMessage/.test(scan))
ok('D11 三级降级发送都在', /tag:\s*'card'/.test(scan) && /tag:\s*'card-noimg'/.test(scan) && /tag:\s*'text'/.test(scan))
ok('D12 取不到内容时如实记 lastFeedError（不静默）', /lastFeedError:\s*latest\s*\?\s*''\s*:/.test(scan))
// ── 🚨🚨 2026-09-29 修：lastFeedError 必须写「真实原因」，不得写无信息量的占位串 ──
//   旧实现写死 '未取到动态（端点返回见 diag）'：该串不含任何平台反馈，又被 _subFriendlyErr
//   当成「没有新动态」⇒ 手机端显示「本轮抓取失败：暂未获取到新动态」，把「抓不到」说成「没更新」。
ok('D12b 不再写死「未取到动态（端点返回见 diag）」占位串', stripComments(IDX).indexOf('未取到动态（端点返回见 diag）') < 0)
ok('D12c lastFeedError 优先取 feed.reason（有信息量的诊断摘要）',
  /const\s+feedFail\s*=\s*feedErr\s*\|\|\s*\(feed\s*&&\s*feed\.reason\)\s*\|\|/.test(scan) &&
  /lastFeedError:\s*latest\s*\?\s*''\s*:\s*feedFail/.test(scan))
ok('D12d feedFail 兜底回落到 _subDiagReason（连 reason 都缺时也不写空话）',
  /_subDiagReason\(\(feed\s*&&\s*feed\.diag\)\s*\|\|\s*\[\],\s*src\.type\)/.test(scan))
ok('D13 逐源返回诊断（endpoints）', /endpoints:\s*\(feed\s*&&\s*feed\.diag\)/.test(scan))

// ── D14 预算常量关系（15s 硬上限）──
const BUDGET = numOf(IDX, 'SUB_PUSH_BUDGET_MS')
const FEEDB = numOf(IDX, 'SUB_FEED_BUDGET_MS')
const FETCHT = numOf(IDX, 'SUB_FETCH_TIMEOUT_MS')
const SENDT = numOf(IDX, 'SUB_SEND_TIMEOUT_MS')
ok('D14 常量都可解析', [BUDGET, FEEDB, FETCHT, SENDT].every(n => !isNaN(n)))
ok('D14b 抓取总预算 < 任务预算 < 15s 硬上限', FEEDB < BUDGET && BUDGET <= 11000 && BUDGET + 4000 < 15000)
ok('D14c 单个候选超时 ≤ 抓取总预算', FETCHT <= FEEDB)
ok('D14d 抓取预留用「多级总预算」而非单次超时', /Date\.now\(\)\s*-\s*started\s*\+\s*SUB_FEED_BUDGET_MS\s*>\s*SUB_PUSH_BUDGET_MS/.test(scan))
ok('D14e 发送预留用发送超时', /Date\.now\(\)\s*-\s*started\s*\+\s*SUB_SEND_TIMEOUT_MS\s*>\s*SUB_PUSH_BUDGET_MS/.test(scan))

// ── 🚨 封面显式尺寸：推送循环必须先按预算异步解析封面，再建卡 ──
// （放这里是因为要用到 scan —— 上面 C 段的位置 scan 还没定义）
ok('D16 推送循环先异步解析封面（带预算）再建卡',
  /await _coverMd\(\(latest && latest\.cover\) \|\| ''/.test(scan) && /SUB_PUSH_BUDGET_MS - \(Date\.now\(\) - started\)/.test(scan))
ok('D16b 封面解析包了 try（失败退无图，绝不拖垮整轮推送）', /try \{ topCoverMd = await _coverMd/.test(scan))
ok('D16c 封面解析的预算里已扣除发送超时（不会把最后一跳挤出去）',
  /SUB_PUSH_BUDGET_MS - \(Date\.now\(\) - started\) - SUB_SEND_TIMEOUT_MS/.test(scan))
ok('D16d 解析后的片段经 Object.assign 注入卡片（不污染原条目）',
  /_subCard\(src\.type, rec\.name \|\| src\.name,\s*Object\.assign\(\{\},\s*newest,\s*\{ coverMd: topCoverMd \}\)\)/.test(scan))

// ── D15 路由登记 ──
ok('D15 dispatch 有 subscribe/preview', /case 'subscribe\/preview':/.test(IDX))
ok('D15b dispatch 有 subscribe/push_scan', /case 'subscribe\/push_scan':/.test(IDX))
// ⚠️ 2026-10-05 修：白名单加入第三种源 wechatMp 后，这里仍在断言「只有两项」⇒ 恒假。
//    断言的意图是「平台类型受白名单约束」，应判**白名单存在且被 indexOf 校验**。
ok('D15c 平台类型白名单仍生效（三源：bilibili / weibo / wechatMp）',
  /SUB_TYPES\s*=\s*\[\s*'bilibili'\s*,\s*'weibo'\s*,\s*'wechatMp'\s*\]/.test(IDX) &&
  /SUB_TYPES\.indexOf\(type\)\s*<\s*0/.test(IDX))

// ═══════════ E. scheduler：只做周期驱动 ═══════════
console.log('── E. scheduler 周期驱动')
ok('E1 触发名映射含 subscribe_push', /job:\s*'subscribe_push'/.test(SCH))
const slotFn = extractFn(SCH, '_pushSlotKey')
ok('E2 存在 _pushSlotKey', !!slotFn)
const pushSlotKey = runFn(SCH, '_pushSlotKey', { SUB_PUSH_INTERVAL_MIN: numOf(SCH, 'SUB_PUSH_INTERVAL_MIN') })
const d1 = new Date(2026, 8, 28, 10, 3, 20), d2 = new Date(2026, 8, 28, 10, 4, 59), d3 = new Date(2026, 8, 28, 10, 5, 1)
ok('E2b 同一槽内 key 相同（10:03:20 与 10:04:59）', pushSlotKey(d1) === pushSlotKey(d2))
ok('E2c 跨槽 key 不同（10:04:59 vs 10:05:01）', pushSlotKey(d2) !== pushSlotKey(d3))
ok('E2d 槽 key 按 5 分钟取整', pushSlotKey(d3).endsWith('10:05') && pushSlotKey(d1).endsWith('10:00'))
ok('E3 用 _claimJobRun 做周期去重', /_claimJobRun\('system',\s*'subscribe_push'/.test(SCH))
ok('E4 显式 job 绕过节流（便于联调）', /wantJob\s*===\s*'subscribe_push'/.test(SCH) && /const claimed = \(wantJob === 'subscribe_push'\) \? true :/.test(SCH))
ok('E5 await 调用 api 的 push_scan', /await cloud\.callFunction\(\{[^}]*name:\s*'qq-bot-api'[^}]*action:\s*'subscribe\/push_scan'/s.test(SCH))
ok('E6 未被认领时如实记 skipped（不静默）', /already ran in this slot/.test(SCH))

// ═══════════ F. 订阅列表：推送状态只读回显（不写、不伪造） ═══════════
console.log('── F. 订阅列表回传推送状态')
ok('F1 _subPushStatusText / _subAgoText 已定义', !!extractFn(IDX, '_subPushStatusText') && !!extractFn(IDX, '_subAgoText'))
const subFriendlyErr = runFn(IDX, '_subFriendlyErr', {})
const pushStatus = runFn(IDX, '_subPushStatusText', { _subAgoText: runFn(IDX, '_subAgoText', {}), _subFriendlyErr: subFriendlyErr })
ok('F2 从未检查 → 等待首次抓取', pushStatus({}).indexOf('等待首次抓取') >= 0)
ok('F3 已检查但无内容 → 暂无可推内容', pushStatus({ lastCheckedAt: new Date() }).indexOf('暂无可推内容') >= 0)
ok('F4 已建基线 → 等待新投稿', pushStatus({ lastCheckedAt: new Date(), lastPushedItemId: 'BV1' }).indexOf('等待新投稿') >= 0)
ok('F5 已推送 → 带累计条数', (() => { const t = pushStatus({ lastPushAt: new Date(), lastPushedItemId: 'BV1', pushCount: 3 }); return t.indexOf('上次推送') >= 0 && t.indexOf('3 条') >= 0 })())
ok('F6 抓取失败 → 明示失败（不伪装成正常）', pushStatus({ lastFeedError: '未取到动态' }).indexOf('抓取失败') >= 0)
// ── 🚨🚨 2026-09-29 修（本次核心）：错误串**不得被美化成一个假结论** ──
//   旧 `_subFriendlyErr` 把第 1 条分支给了「未取到动态|没有新动态|…」⇒ 只要串里带「未取到动态」
//   四个字就显示「暂未获取到新动态」，用户无从分辨「平台不让抓」还是「博主真没发」。
//   新口径：错误串先按「平台拒绝（登录/限流）→ 超时/网络 → 发送 → 兜底」定性；
//   「没有新动态」只能由「抓取成功但无新条目」表达（那种情况 err 本就是空串）。
const friendlyOldPh = subFriendlyErr('未取到动态（端点返回见 diag）')
ok('F10 旧占位串不再被说成「没有新动态」',
  friendlyOldPh.indexOf('暂未获取到新动态') < 0 && friendlyOldPh.indexOf('没有新动态') < 0)
ok('F10b 含 432 / -100 的串 → 明说「源平台需登录态」',
  /需登录态/.test(subFriendlyErr('微博接口需登录态（107603: 432；ajax: 200/ok=-100）')))
ok('F10c 「未取到动态」与「432」同时出现 → 判为需登录态（顺序即语义）',
  /需登录态/.test(subFriendlyErr('未取到动态（HTTP 432）')))
ok('F10d 空串 → 空文案（没失败就不显示失败行）', subFriendlyErr('') === '')
ok('F10e 真·无内容仍能表达「暂未获取到新动态」（语义没丢，只是不再从占位串反推）',
  /暂未获取到新动态/.test(subFriendlyErr('端点正常但无内容')))
ok('F10f 限流类串不被误判成「没有新动态」',
  /限流/.test(subFriendlyErr('B站各端点均未取到内容（vlist: 200/ok=-799）')))
ok('F10g 状态行整体仍以「⚠️ 本轮抓取失败」开头（对外口径不变）',
  /^⚠️ 本轮抓取失败/.test(pushStatus({ lastFeedError: '微博接口需登录态（107603: 432）' })))
const decoSrc = extractFn(IDX, '_subDeco')
ok('F7 _subDeco 回传 pushStatusText', /pushStatusText:\s*_subPushStatusText\(x\)/.test(decoSrc))
ok('F8 _subDeco 回传 lastFeedError / pushCount / lastPushAt', /lastFeedError:/.test(decoSrc) && /pushCount:/.test(decoSrc) && /lastPushAt:/.test(decoSrc))
ok('F9 列表接口本身不写推送状态（只读）', !/lastPushAt|lastPushedItemId|lastFeedError/.test(extractFn(IDX, 'handleSubscribeList') || ''))


console.log('\n================ 结果 ================')
console.log('通过 ' + pass + ' / 失败 ' + fail)
if (fail) { console.log('\n失败项：'); failures.forEach(f => console.log('  - ' + f)); process.exit(1) }
console.log('✅ 订阅动态推送契约全部通过\n')
