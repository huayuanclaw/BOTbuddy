/**
 * 守卫：QQ 频道「主动推送」按子频道类型分派接口（2026-09-30）
 * ─────────────────────────────────────────────────────────────
 * 背景（线上实测坐实，用户报「推送 QQ 频道失败 / 显示成功但频道里什么都没有」）：
 *   QQ 频道侧有**两套互不相通的接口** ——
 *     POST /channels/{cid}/messages —— 只服务「文字子频道」(type=0)
 *     PUT  /channels/{cid}/threads  —— 论坛子频道 (type=10007) 发帖（官方 put_thread.html）
 *   对论坛子频道打 messages 接口，平台返回 HTTP 200 + code=304023「消息提交安全审核成功」，
 *   既没有 message_id、内容也**永远不会出现**。旧实现把它判成「成功」，
 *   于是小程序显示「成功 1/2 个目标」而频道里什么都没有 —— 这是**静默假成功**，最难查。
 *   另：messages 接口的 content **不允许包含 url**（400/304003），而 threads 的正文允许 ⇒
 *   走错接口还会让「🎵 音频：<url>」这类降级正文直接 400。
 *
 * 因此本守卫锁死四件事（全部可离线跑，不联网）：
 *   A 类型分派：_chanPushMode / _chanForm 真跑用例表（文字=message / 论坛=thread / 其余=unsupported）
 *     ＋ 2026-09-30 二次（用户截图：帖子标题被切成「…进行时》- 猫和」、正文露一条长 BV 链接、没有封面）：
 *       论坛帖正文改用 markdown（format=3）把卡片里的**封面图 + 行内链接**带进频道
 *       —— 频道**没有内联键盘**，群/私聊那套跳转按钮无处安放。
 *       锁三件事：① 标题按**显示宽度**收边 + 省略号（不再按码元硬切、不再切在词中间）；
 *                ② 卡片跳转按钮 → 行内链接（type=2 指令按钮不进正文）；
 *                ③ **纯文本兜底恒在**（频道 markdown 官方标注需内邀开通 ⇒ 平台一拒就要能退回），
 *                   且纯文字正文不切 format=3（无收益不冒风险）。
 *   B 成功判据：_channelThreadOk（task_id）/ _channelMessageId（message_id）真跑，
 *              且投递层**必须**用它们判定「平台是否真受理」（304023 只对文字子频道算成功）
 *   C 不许回落：两份 _taskDeliver 的频道分支在 unsupported / 全失败时**绝不回落 sendText**（vm 真跑）
 *   D 同口径：api 与 scheduler 两份副本 + 两份 qq_api.js 的 createClient 暴露面必须齐全
 *              （缺 publishChannelThread ⇒ 用「自己的机器人凭证」推论坛必 is not a function）
 *   E 只放可推类型：前端两处目标选择器 + 写入侧服务端校验
 *
 * 用法：node scripts/verify-channel-deliver.js   → 退出码 0 即全绿
 */
'use strict'
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const P = (...a) => path.join(ROOT, ...a)
const read = (p) => {
  let s = fs.readFileSync(p, 'utf8')
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1)   // 去 BOM
  if (!s.trim()) throw new Error('空文件：' + p)
  return s
}

const API = P('cloudfunctions', 'qq-bot-api', 'index.js')
const SCH = P('cloudfunctions', 'qq-bot-scheduler', 'index.js')
const API_QQAPI = P('cloudfunctions', 'qq-bot-api', 'qq_api.js')
const SCH_QQAPI = P('cloudfunctions', 'qq-bot-scheduler', 'qq_api.js')
const TASKS_JS = P('miniprogram', 'pages', 'tasks', 'tasks.js')
const TASKS_WXML = P('miniprogram', 'pages', 'tasks', 'tasks.wxml')
const SUB_JS = P('miniprogram', 'pages', 'subscribe', 'push', 'index.js') // 2026-10-08：频道选择器 + PUSHABLE 过滤 + pushChanHidden 提示已随「定时内容推送」抽离到 push 子页
const SUB_WXML = P('miniprogram', 'pages', 'subscribe', 'push', 'index.wxml')

const apiSrc = read(API)
const schSrc = read(SCH)
const apiQq = read(API_QQAPI)
const schQq = read(SCH_QQAPI)
const tasksJs = read(TASKS_JS)
const tasksWxml = read(TASKS_WXML)
const subJs = read(SUB_JS)
const subWxml = read(SUB_WXML)

let pass = 0
let fail = 0
const failures = []
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  \u2705 ' + name) } else {
    fail++; failures.push(name)
    console.log('  \u274c ' + name + (extra ? '  ' + extra : ''))
  }
}

/* ══════════ 提取工具 ══════════ */
// 提一个顶层具名函数（按花括号配平收尾）。取不到返回 null —— 🚨 调用方必须自己断言「提取数>0」，
// 否则「改个名」会让下面的真跑断言全部假绿。
function extractFn(src, name) {
  const re = new RegExp('(?:^|\\n)((?:async\\s+)?function\\s+' + name + '\\s*\\([^)]*\\)\\s*\\{)')
  const m = re.exec(src)
  if (!m) return null
  // m[0] 含前导换行，m[1] 才是函数本体 ⇒ 起点必须用「长度差」算，
  // 不能 indexOf('function')（那会把 async 前缀切掉，vm 里 await 直接 SyntaxError）
  const start = m.index + (m[0].length - m[1].length)
  // 🚨 必须从**函数体开括号**（m[1] 的最后一个字符）开始配平。
  //    旧写法从 start 往后找第一个 '{' —— 遇到「参数带默认对象」的函数（如 `opts = {}`）时，
  //    那个参数里的 `}` 立刻把 depth 归零，只截出 57 字符的函数头 ⇒ 后续所有断言都在空切片上跑。
  //    2026-10-22 由 D8 暴露（sendChannelMessage(channelId, opts = {}) 正是这种签名）。
  const bodyStart = m.index + m[0].length - 1
  let depth = 0
  for (let i = bodyStart; i < src.length; i++) {
    const c = src[i]
    if (c === '{') depth++
    else if (c === '}') { depth--; if (depth === 0) return src.slice(start, i + 1) }
  }
  return null
}
function sandboxOf(src, names, consts) {
  const srcs = (names || []).map(n => extractFn(src, n)).filter(Boolean)
  const box = Object.assign({}, consts || {})
  const ctx = vm.createContext(box)
  vm.runInContext(srcs.join('\n') + '\n;globalThis.__EX = {' + names.join(',') + '}', ctx)
  return vm.runInContext('__EX', ctx)
}

/* ══════════ A 类型分派 ══════════ */
console.log('════ A 按子频道类型分派接口 ════')
const apiMode = extractFn(apiSrc, '_chanPushMode')
check('A0-0 提取自证：api 侧拿到 _chanPushMode（提取失败即失败，防改名后假绿）', !!apiMode, '')
const modeFx = apiMode ? sandboxOf(apiSrc, ['_chanPushMode'], {})['_chanPushMode'] : null
check('A0 两份云函数都含类型分派函数 _chanPushMode', !!apiMode && !!extractFn(schSrc, '_channelThreadOk'), '')
if (modeFx) {
  const MODE_CASES = [
    [0, 'message'], [10007, 'thread'],
    [2, 'unsupported'], [4, 'unsupported'], [10005, 'unsupported'], [10006, 'unsupported'],
    [10008, 'unsupported'], [10011, 'unsupported'],
    ['0', 'message'], ['10007', 'thread'],
    [undefined, 'unsupported'], [null, 'unsupported'], ['', 'unsupported'],
    ['guild', 'unsupported']
  ]
  const wrong = MODE_CASES.filter(c => modeFx(c[0]) !== c[1])
  check('A1 _chanPushMode 用例表（' + MODE_CASES.length + ' 例）逐条命中（文字=message / 论坛=thread / 其余=unsupported）',
    wrong.length === 0, wrong.map(c => JSON.stringify(c[0]) + '→' + modeFx(c[0])).join(' | '))
}

// 🚀 2026-09-30 二次：论坛帖正文改用 markdown（format=3）后，_chanForm 的依赖多了一批 ——
//    _chanTitleOf（按显示宽度收边，修「…进行时》- 猫和」的硬切）/ _chanKindLabel /
//    _chanMdLink（长 URL 收进行内链接）/ _chanJumpLinks（卡片跳转按钮 → 行内链接）/ _wideChar。
// 🚀 2026-10-07 三次：_chanForm 又把媒体 / 链接 URL 交给 _chanBiliSafeUrl 收口
//    （B站视频改写成 CloudBase 静态托管落地页 —— 修「频道里手机端打不开 bilibili.com」）
//    ⇒ 依赖再 +1。⚠️ 漏加会让沙箱 ReferenceError，守卫整个挂掉（本次即是）。
const FORM_DEPS = ['_chanPushMode', '_chanHeadline', '_channelTypeName',
  '_chanTitleOf', '_chanKindLabel', '_chanMdLink', '_chanJumpLinks', '_chanBiliSafeUrl', '_chanBiliAppUrl', '_wideChar']
// CHAN_TITLE_MAX_W 是顶层 const（extractFn 只提函数）⇒ 从源码读出**真实值**再注入沙箱。
// 🚨 不写死 60：否则改了常量守卫仍按旧值真跑 ⇒ 假绿。
const mTitleW = /const CHAN_TITLE_MAX_W = (\d+)/.exec(apiSrc)
check('A1b-0 提取自证：读到 CHAN_TITLE_MAX_W（提取失败即失败）', !!mTitleW, '')
const TITLE_W = mTitleW ? Number(mTitleW[1]) : 60
// 🔧 BILI_HOST 自 2026-10-07 起**不再硬编码域名**，改为由环境变量 BILI_LANDING 派生：
//     const BILI_LANDING = String(process.env.BILI_LANDING || '').replace(/\/+$/, '')
//     const BILI_HOST = BILI_LANDING ? BILI_LANDING + '/bili.html' : ''
//   🚫 2026-10-08 三次修复：未设 BILI_LANDING ⇒ 之前回落「腾讯安全域的 middle.html 中间页」，
//      实测那**本身就是拦截提示页**（用户点进去只看到「如需浏览，请使用浏览器访问」）⇒ 已彻底废弃。
//      现在默认回落**规范化原始观看页链接**（可长按复制到浏览器），App 一步直达交给并列的 bilibili:// scheme。
// 守卫 CI 环境不注入该 env ⇒ 走默认分支。这里**锁住派生写法本身**（不写死域名），
// 真实 safe URL 交给「真跑 _chanBiliSafeUrl」算（见 A12b），杜绝假绿。
const mBiliHostDerive = /const BILI_HOST = BILI_LANDING \? BILI_LANDING \+ '\/bili\.html' : ''/.test(apiSrc)
const mBiliLanding = /const BILI_LANDING = String\(/.test(apiSrc)
const mNoMiddle = !/c\.pc\.qq\.com/.test(apiSrc) && !/pfurl/.test(apiSrc)
check('A1b-1 提取自证：BILI_HOST 由 BILI_LANDING 派生 + 🚫 中间页域名已彻底移除（不再硬编码落地页域名）',
  mBiliHostDerive && mBiliLanding && mNoMiddle, '')
// 守卫运行期不注入 BILI_LANDING ⇒ 与线上默认分支同口径：BILI_HOST=''、回落规范化原始观看页。
const BILI_HOST = ''
const apiForm = extractFn(apiSrc, '_chanForm')
check('A2-0 提取自证：api 侧拿到 _chanForm + 依赖函数 + 标题宽度常量',
  !!apiForm && FORM_DEPS.every(n => !!extractFn(apiSrc, n)) && !!mTitleW, '')
if (apiForm) {
  const fx = sandboxOf(apiSrc, FORM_DEPS.concat(['_chanForm']), { CHAN_TITLE_MAX_W: TITLE_W, BILI_HOST })
  const form = fx['_chanForm']
  const wide = fx['_wideChar']
  const _dw = (s) => { let w = 0; for (const ch of String(s || '')) w += (wide(ch.codePointAt(0)) ? 2 : 1); return w }
  const r0 = form({ text: '正文', media: null, error: '', cover: '' }, 0)
  check('A2 文字子频道 ⇒ mode=message（走 POST /messages，正文形态 {content}）',
    r0.mode === 'message' && r0.primary && r0.primary.content === '正文' && !('title' in r0.primary), JSON.stringify(r0))
  const MP3 = 'https://a/b.mp3'
  const r7 = form({ text: '正文', media: { url: MP3, fileType: 3 }, error: '', title: '标题', cover: '' }, 10007)
  check('A3 论坛子频道 ⇒ mode=thread（走 PUT /threads，发帖体 {title, content, format}）',
    r7.mode === 'thread' && !!r7.primary && r7.primary.title === '标题'
    && r7.primary.format === 3 && r7.primary.content.indexOf('[🎵 打开音频](' + MP3 + ')') >= 0, JSON.stringify(r7))
  check('A4 首选形态把媒体链接收进**行内链接**（不露长 URL），兜底形态保留原始 URL（纯文本没有链接语法）',
    !!(r7.primary && r7.primary.content.indexOf('音频：' + MP3) < 0 && r7.primary.content.indexOf('](' + MP3 + ')') >= 0)
    && !!(r7.fallback && r7.fallback.format === 1 && r7.fallback.content.indexOf('🎵 音频：' + MP3) >= 0),
    JSON.stringify(r7))
  const ru = form({ text: '正文', media: null }, 4)
  check('A5 不可推类型（分组）⇒ mode=unsupported + 明确 error + primary/fallback 均空',
    ru.mode === 'unsupported' && !ru.primary && !ru.fallback && /不支持主动推送/.test(ru.error || ''), JSON.stringify(ru))
  const rImg = form({ text: 'T', media: { url: 'https://a/b.png', fileType: 1 }, cover: '' }, 0)
  check('A6 文字子频道保留原有图片原生形态（image 字段）+ fallback 退路',
    rImg.mode === 'message' && !!(rImg.primary && rImg.primary.image) && !!rImg.fallback, JSON.stringify(rImg))
  const rEmpty = form({ text: '', media: null }, 10007)
  check('A7 论坛帖子正文/标题都空时兜底（平台要求 title 必填，空帖会被拒）',
    !!(rEmpty.primary && rEmpty.primary.title && rEmpty.primary.content), JSON.stringify(rEmpty))

  /* ── A8–A10 标题收边：不再按码元硬切（用户截图「…进行时》- 猫和」）── */
  const LONG = '🔍 网上搜索 · 🎬《20分钟纯享版 | 猫和老鼠永远快乐进行时》- 猫和老鼠 (19:57)'
  const longHead = (form({ text: LONG + '\n说明行', media: null }, 10007).primary || {}).title || ''
  check('A8 论坛标题超宽时按显示宽度收边 + 省略号（旧实现切在「猫和老鼠」词中间且看不出被截）',
    longHead.indexOf('…') > 0 && longHead.indexOf('猫和…') < 0 && longHead.indexOf('老鼠') >= 0, JSON.stringify(longHead))
  check('A9 收边后标题的显示宽度 ≤ CHAN_TITLE_MAX_W（含省略号本身）',
    _dw(longHead) > 0 && _dw(longHead) <= TITLE_W, _dw(longHead) + ' > ' + TITLE_W)
  const shortHead = (form({ text: '短标题\n正文', media: null }, 10007).primary || {}).title || ''
  check('A10 短标题原样保留（不无端加省略号）', shortHead === '短标题', JSON.stringify(shortHead))

  /* ── A11–A13 卡片 → 帖子正文：封面图搬进去、跳转按钮改写为行内链接 ── */
  // ⚠️ 这里刻意**不用 B站链接**：_chanBiliSafeUrl 会把 bilibili.com / b23.tv 改写成落地页
  //    （见 A12b）。用它做「原样保留」的用例会与实现脱节 —— 本守卫原先就是这么假红的。
  const BU = 'https://example.com/video/1'
  const CARD = {
    markdown: { content: '**完整标题 - UP主 (19:57)**\n![封面 #480px #300px](https://i0.hdslb.com/a.jpg)\nℹ️ 该视频约 36MB，超出内嵌播放上限，已改为给链接' },
    keyboard: { content: { rows: [{ buttons: [
      { render_data: { label: '▶ 打开视频' }, action: { type: 0, data: BU } }
    ] }] } }
  }
  const rCard = form({ text: '正文首行\nℹ️ 说明', media: null, title: '标题', cover: '', card: CARD }, 10007)
  check('A11 卡片正文 → 帖子正文：封面图（**带显式尺寸**）搬进频道帖（用户要的「带图像」）',
    !!(rCard.primary && rCard.primary.format === 3
      && /!\[封面 #480px #300px\]\(https:\/\//.test(rCard.primary.content)), JSON.stringify(rCard.primary))
  check('A12 卡片跳转按钮 → 行内链接（频道**没有内联键盘**，按钮只能这样落地）；兜底保留原始 URL 且不出现 markdown 语法',
    !!(rCard.primary && rCard.primary.content.indexOf('[▶ 打开视频](' + BU + ')') >= 0)
    && !!(rCard.fallback && rCard.fallback.format === 1
      && rCard.fallback.content.indexOf(BU) >= 0 && rCard.fallback.content.indexOf('[▶ 打开视频]') < 0), JSON.stringify(rCard))
  // 🚨 B站链接在频道里必须落到「能打开」的形态：手机 QQ 内置浏览器拒载 bilibili.com（用户截图即该现象），
  //    PC 端正常。只改写频道形态，群 / 私聊走原生跳转按钮（action.type=0）不受影响。
  //    2026-10-08 三次修复：**不再套任何中间页**（实测是拦截页）；未配 BILI_LANDING ⇒ 回落规范化原始观看页。
  const BILI_BU = 'https://www.bilibili.com/video/BV1x'
  const rBili = form({ text: '正文', media: null, title: '标题', cover: '', card: {
    markdown: { content: '**x**' },
    keyboard: { content: { rows: [{ buttons: [
      { render_data: { label: '▶ 打开视频' }, action: { type: 0, data: BILI_BU } }
    ] }] } }
  } }, 10007)
  // 🚨 真跑 _chanBiliSafeUrl 取「期望 URL」（与源码同口径，不写死域名 / 不假设是否配了 BILI_LANDING）：
  //   配了 ⇒ <域名>/bili.html?bvid=BV1x；未配（默认）⇒ 规范化的原始观看页链接（可长按复制到浏览器）。
  const safeBili = fx['_chanBiliSafeUrl']('https://www.bilibili.com/video/BV1x')
  check('A12b 🚨 频道里 B站链接落到「能打开」的形态（真跑 _chanBiliSafeUrl 取期望 URL；正文不得出现中间页域名）',
    !!(rBili.primary && safeBili
      && rBili.primary.content.indexOf('(' + safeBili + ')') >= 0
      && !/c\.pc\.qq\.com/.test(rBili.primary.content)),
    'safeBili=' + safeBili + ' content=' + JSON.stringify((rBili.primary || {}).content))
  const CARD_CMD = {
    markdown: { content: '**x**\n![封面 #480px #300px](https://a/b.png)' },
    keyboard: { content: { rows: [{ buttons: [{ render_data: { label: '全文 abc' }, action: { type: 2, data: '全文 abc' } }] }] } }
  }
  const rCmd = form({ text: '正文', media: null, title: 't', card: CARD_CMD }, 10007)
  check('A13 指令按钮（action.type=2）不进正文 —— 频道里「点一下发指令」无从谈起，只有跳转按钮才有意义',
    !!(rCmd.primary && rCmd.primary.content.indexOf('全文 abc') < 0), JSON.stringify(rCmd.primary))
  const rText = form({ text: '今天天气不错\n多穿点', media: null, title: '每日早报' }, 10007)
  check('A14 纯文字正文**不切** format=3（无 markdown 收益就不冒平台风险：频道 markdown 需内邀开通）',
    !!rText.primary && rText.primary.format === 1 && rText.fallback === null, JSON.stringify(rText))
  const mdLink = fx['_chanMdLink']
  const once = mdLink('', BU, '开')
  check('A15 _chanMdLink 幂等（正文已有该 URL 不重复追加）+ label 里的 []() 被抹平（否则链接语法被破坏）',
    mdLink(once, BU, '开') === once && mdLink('', BU, 'a[b](c)') === '[a b c](' + BU + ')',
    JSON.stringify(mdLink('', BU, 'a[b](c)')))
}

/* ══════════ B 成功判据 ══════════ */
console.log('════ B 「平台真受理」才算成功（防 304023 假成功回潮）════')
const judgeNames = ['_channelThreadOk', '_channelMessageId', '_channelAuditId']
const apiJudge = sandboxOf(apiSrc, judgeNames, {})
const schJudge = sandboxOf(schSrc, judgeNames, {})
check('B0-0 提取自证：两副本三判据函数全部提取到',
  judgeNames.every(n => typeof apiJudge[n] === 'function' && typeof schJudge[n] === 'function'), '')
// ⚠️ 仓库行尾约定：qq-bot-api 是 CRLF、qq-bot-scheduler 是 LF（铁律，不是笔误）
//    ⇒ 跨文件的「逐字节相同」比较必须先归一化行尾，否则永远假失败。
const nl = (s) => String(s || '').split('\r\n').join('\n')
check('B0 两副本判据实现同名（task_id / message_id / audit_id）',
  nl(extractFn(apiSrc, '_channelThreadOk')) === nl(extractFn(schSrc, '_channelThreadOk'))
  && nl(extractFn(apiSrc, '_channelMessageId')) === nl(extractFn(schSrc, '_channelMessageId'))
  && nl(extractFn(apiSrc, '_channelAuditId')) === nl(extractFn(schSrc, '_channelAuditId')), '')
if (typeof apiJudge._channelThreadOk === 'function') {
  // 发帖成功＝有 task_id；304023 是「消息提交安全审核」，对帖子**不算**成功（帖子没有审核态）
  const T = [
    [{ task_id: '1790734174623449784', create_time: '1' }, '1790734174623449784'],
    [{ _taskId: 'x1' }, 'x1'],
    [{ data: { task_id: 'x2' } }, 'x2'],
    [{ code: 304023, message: '消息提交安全审核成功', data: { message_audit: { audit_id: 'a' } } }, ''],
    [{}, ''], [{ id: 'm1' }, ''], [null, '']
  ]
  const bad = T.filter(c => String(apiJudge._channelThreadOk(c[0]) || '') !== c[1])
  check('B1 _channelThreadOk 用例表（' + T.length + ' 例）：只认 task_id，304023 不算发放成功',
    bad.length === 0, bad.map(c => JSON.stringify(c[0]) + '→' + apiJudge._channelThreadOk(c[0])).join(' | '))
  const M = [
    [{ id: 'm1' }, 'm1'], [{ _messageId: 'm2' }, 'm2'], [{ data: { id: 'm3' } }, 'm3'],
    [{ message_id: 'm4' }, 'm4'], [{ code: 304023 }, ''], [{}, ''], [null, '']
  ]
  const badM = M.filter(c => String(apiJudge._channelMessageId(c[0]) || '') !== c[1])
  check('B2 _channelMessageId 用例表（' + M.length + ' 例）：只认 message_id，空 200 不再算成功',
    badM.length === 0, badM.map(c => JSON.stringify(c[0]) + '→' + apiJudge._channelMessageId(c[0])).join(' | '))
  check('B3 304023（已提交安全审核）对**文字子频道**仍算成功（不是失败，否则会被反复重试重复提交）',
    String(apiJudge._channelAuditId({ code: 304023 }) || '').length > 0, '')
}

// 投递循环必须真的用这些判据（源码级：不能只是函数存在却没人调用）
const runBody = extractFn(apiSrc, 'handleTaskRun') || ''
const schLoop = apiSrc && schSrc ? (schSrc.slice(schSrc.indexOf('// ③ 频道目标')) .slice(0, 6000)) : ''
check('B4 api 频道投递按 mode 分派（mode === \'thread\'）',
  /mode === 'thread'/.test(runBody) && /chanThreadSender/.test(runBody), '')
check('B5 api 频道投递两套判据都用了（task_id / message_id 缺一即抛错）',
  /_channelThreadOk\(/.test(runBody) && /_channelMessageId\(/.test(runBody)
  && /_channelAuditId\(/.test(runBody), '')
check('B6 scheduler 频道投递同款分派（publishChannelThread + 两套判据）',
  /mode === 'thread'/.test(schLoop) && /client\.publishChannelThread\(/.test(schLoop)
  && /_channelThreadOk\(/.test(schLoop) && /_channelMessageId\(/.test(schLoop), '')
check('B7 频道目标缺失形态时**补 unsupported**（防回落到 messages 老路径）',
  /频道推送形态缺失/.test(runBody) && /频道推送形态缺失/.test(schLoop), '')

/* ══════════ C 不许回落 sendText（vm 真跑两份 _taskDeliver）══════════ */
console.log('════ C 频道分支绝不回落 sendText（vm 真跑两份副本）════')
function loadDeliver(src) {
  const fn = extractFn(src, '_taskDeliver')
  if (!fn) return null
  const ctx = vm.createContext({})
  vm.runInContext(fn + '\n;globalThis.__d = _taskDeliver', ctx)
  return vm.runInContext('__d', ctx)
}
const devApi = loadDeliver(apiSrc)
const devSch = loadDeliver(schSrc)
check('C0-0 提取自证：两份 _taskDeliver 都能加载', typeof devApi === 'function' && typeof devSch === 'function', '')

async function runCase(fn, item) {
  const log = []
  const sendText = async (t) => { log.push('text:' + t) }
  const sendMedia = async () => { log.push('media') }
  const sendChan = async (p, mode) => {
    log.push('chan[' + mode + ']:' + JSON.stringify(p))
    if (item && item.__chanFail) throw new Error('chan-fail')
  }
  let r
  try { r = await fn(sendText, sendMedia, item, undefined, sendChan) }
  catch (e) { r = { ok: 'THROW', err: e.message } }
  return { ok: r && r.ok, err: (r && r.err) || '', log: log }
}
const CHAN_CASES = [
  {
    n: 'C1 不可推类型（unsupported）⇒ 记失败 + **零接口调用**',
    item: { text: 'T', chan: { mode: 'unsupported', primary: null, fallback: null, error: '该子频道类型（分组）不支持主动推送' } },
    want: { ok: false, calls: [] }
  },
  {
    n: 'C2 带 mode 但形态为空 ⇒ 记失败（不落进 sendText 老路径）',
    item: { text: 'T', chan: { mode: 'message', primary: null, fallback: null } },
    want: { ok: false, calls: [] }
  },
  {
    n: 'C3 primary+fallback 都失败且**有正文** ⇒ 仍记失败（老实现此处回落 sendText＝假成功）',
    item: { text: 'T', chan: { mode: 'message', primary: { content: 'C' }, fallback: { content: 'C' } }, __chanFail: true },
    want: { ok: false, calls: ['chan[message]', 'chan[message]'] }
  },
  {
    n: 'C4 论坛 thread 成功 ⇒ 记成功 + mode 透传',
    item: { text: 'T', chan: { mode: 'thread', primary: { title: 'TT', content: 'C', format: 1 }, fallback: null } },
    want: { ok: true, calls: ['chan[thread]'] }
  },
  {
    n: 'C5 文字 message 成功 ⇒ 记成功 + mode 透传',
    item: { text: 'T', chan: { mode: 'message', primary: { content: 'C' } } },
    want: { ok: true, calls: ['chan[message]'] }
  }
]
;(async () => {
  const diffs = []
  for (const c of CHAN_CASES) {
    const a = await runCase(devApi, c.item)
    const b = await runCase(devSch, c.item)
    const norm = (r) => JSON.stringify({ ok: r.ok, calls: r.log.map(x => x.split(':')[0]) })
    if (norm(a) !== norm(b)) diffs.push(c.n + ' → api=' + norm(a) + ' scheduler=' + norm(b))
    check(c.n + '（两副本同结果）', norm(a) === JSON.stringify(c.want), 'got=' + norm(a) + ' want=' + JSON.stringify(c.want))
  }
  check('C6 两份 _taskDeliver 频道分支逐例一致（' + CHAN_CASES.length + ' 例）', diffs.length === 0, diffs.join(' | '))

  // 关键回潮断言：频道分支里**不许再出现 sendText(text)**
  const chanBranches = [apiSrc, schSrc].map(s => {
    const i = s.indexOf("if (chan && sendChan) {")
    if (i < 0) return ''
    // 频道分支到「📝 内容发布卡片路径」之间的源码
    const j = s.indexOf('内容发布卡片路径', i)
    return s.slice(i, j > 0 ? j : i + 2600)
  })
  check('C7-0 提取自证：两份源码都切出了频道分支', chanBranches.every(b => b.length > 400), chanBranches.map(b => b.length).join('/'))
  check('C7 频道分支内零 sendText 调用（回落 sendText 就是那条假成功路径）',
    chanBranches.every(b => b.indexOf('sendText(') < 0), '')

  /* ══════════ D 同口径 ══════════ */
  console.log('════ D 双副本 / 双 qq_api 同口径 ════')
  // 🚨 常量一律**从源码提取**，绝不硬编码数字：
  //    这些值会随业务调整（2026-10-06 富媒体 12000 → 40000，给「超限 B站视频中转」腾预算），
  //    一旦写死，下次调整就会得到一条**假红**，而「假红」的下场通常是被人肉改成新数字、
  //    而不是去想「这条断言到底要保证什么」。真正要保证的是「两副本同名同值」。
  const numOf = (src, name) => {
    const m = new RegExp('const\\s+' + name + '\\s*=\\s*(\\d+)').exec(src)
    return m ? Number(m[1]) : NaN
  }
  const mediaApi = numOf(apiSrc, 'TASK_SEND_MEDIA_TIMEOUT_MS')
  const mediaSch = numOf(schSrc, 'TASK_SEND_MEDIA_TIMEOUT_MS')
  const textApi = numOf(apiSrc, 'TASK_SEND_TIMEOUT_MS')
  const textSch = numOf(schSrc, 'TASK_SEND_TIMEOUT_MS')
  const phaseApi = numOf(apiSrc, 'TASK_SEND_PHASE_BUDGET_MS')
  const phaseSch = numOf(schSrc, 'TASK_SEND_PHASE_BUDGET_MS')
  check('D0 常量提取成功（防「提取失败 ⇒ 后面的对账恒真」）',
    mediaApi > 0 && textApi > 0 && phaseApi > 0, 'media=' + mediaApi + ' text=' + textApi + ' phase=' + phaseApi)
  check('D1 富媒体超时常量两副本同名同值（当前 ' + mediaApi + '）',
    mediaApi > 0 && mediaApi === mediaSch, 'api=' + mediaApi + ' sch=' + mediaSch)
  check('D1b 发送阶段软预算两副本同名同值（当前 ' + phaseApi + '）',
    phaseApi > 0 && phaseApi === phaseSch, 'api=' + phaseApi + ' sch=' + phaseSch)
  check('D2 文本路径硬超时仍为 6000（只有富媒体放宽，别把文本也拖长）',
    textApi === 6000 && textSch === 6000, 'api=' + textApi + ' sch=' + textSch)
  const tFx = sandboxOf(apiSrc, ['_taskSendTimeoutMs'], { TASK_SEND_TIMEOUT_MS: textApi, TASK_SEND_MEDIA_TIMEOUT_MS: mediaApi, TASK_SEND_MIN_TIMEOUT_MS: 1500, TASK_SEND_PHASE_BUDGET_MS: phaseApi, Date: Date })
  const tFx2 = sandboxOf(schSrc, ['_taskSendTimeoutMs'], { TASK_SEND_TIMEOUT_MS: textSch, TASK_SEND_MEDIA_TIMEOUT_MS: mediaSch, TASK_SEND_MIN_TIMEOUT_MS: 1500, TASK_SEND_PHASE_BUDGET_MS: phaseSch, Date: Date })
  if (tFx._taskSendTimeoutMs && tFx2._taskSendTimeoutMs) {
    const now = Date.now()
    check('D3 富媒体预算 ' + mediaApi + ' > 文本预算 ' + textApi + '（同一时刻取值）',
      tFx._taskSendTimeoutMs(now, true) === mediaApi && tFx._taskSendTimeoutMs(now, false) === textApi, '')
    check('D4 两副本同参同值（含 isMedia 缺省）',
      tFx._taskSendTimeoutMs(now, true) === tFx2._taskSendTimeoutMs(now, true)
      && tFx._taskSendTimeoutMs(now, false) === tFx2._taskSendTimeoutMs(now, false)
      && tFx._taskSendTimeoutMs(now) === tFx2._taskSendTimeoutMs(now), '')
  } else {
    check('D3/D4 超时预算函数可加载', false, '提取失败')
  }

  // qq_api.js：publishChannelThread 必须进 createClient 返回块（否则用自己机器人凭证推论坛 = is not a function）
  const ccApi = extractFn(apiQq, 'createClient')
  const ccSch = extractFn(schQq, 'createClient')
  check('D5-0 提取自证：两份 qq_api.js 都拿到 createClient', !!ccApi && !!ccSch, '')
  check('D5 两份 createClient 都暴露 publishChannelThread（缺 ⇒ 论坛推送 is not a function）',
    !!ccApi && /publishChannelThread/.test(ccApi) && !!ccSch && /publishChannelThread/.test(ccSch), '')
  check('D6 两份都走官方路径 PUT /channels/{cid}/threads',
    (apiQq.match(/'PUT',\s*'\/channels\/'\s*\+\s*channelId\s*\+\s*'\/threads'/g) || []).length >= 2
    && (schQq.match(/'PUT',\s*'\/channels\/'\s*\+\s*channelId\s*\+\s*'\/threads'/g) || []).length >= 2, '')
  check('D7 发帖体字段齐（title 必填 / content / format=1）+ 挂 _taskId 供上层判成功',
    /title:\s*rawTitle \|\| '新帖子'/.test(apiQq) && /format:\s*opts\.format \|\| 1/.test(apiQq)
    && /sent\._taskId = _extractThreadTaskId\(sent\)/.test(apiQq)
    && /sent\._taskId = _extractThreadTaskId\(sent\)/.test(schQq), '')
  // ⚠️ 2026-10-22 收紧范围：原断言写成「整个 qq_api.js 不许出现 payload.title/payload.format」，
  //    这条在新增「改帖」函数（PATCH /channels/{cid}/threads/{tid}，它本来就该带 title/format）之后
  //    变成**假红** —— 它真正要防的是「发帖才有的 title/format 漏进 messages 消息体」。
  //    改为只在 messages 发送函数体内做否定断言，并自证确实截到了函数体（否则断言恒绿）。
  const msgBody = extractFn(apiQq, 'sendChannelMessage') || ''
  check('D8-0 提取自证：拿到 sendChannelMessage（长度 >200，否则 D8 恒绿）',
    msgBody.length > 200, String(msgBody.length))
  check('D8 留言级别的 messages 接口不出现 title/format 字段（发帖字段不许漏进消息体）',
    msgBody.length > 200 && !/title/.test(msgBody) && !/format/.test(msgBody), '')

  /* ══════════ E 只放可推类型 ══════════ */
  console.log('════ E 前端与服务端只放可推类型 ════')
  check('E1 定时任务页目标列表只保留文字(0)/论坛(10007)',
    /const PUSHABLE = \[0, 10007\]/.test(tasksJs) && /PUSHABLE\.indexOf\(Number\(r\.type\)\) >= 0/.test(tasksJs), '')
  check('E2 定时任务页把类型写进标签（论坛·发帖 / 文字·消息）',
    /论坛·发帖/.test(tasksJs) && /文字·消息/.test(tasksJs), '')
  check('E3 有隐藏项时给出提示（不静默显示成「暂无可用子频道」）',
    /chanHideHint/.test(tasksJs) && /chanHideHint/.test(tasksWxml), '')
  check('E4 订阅中心目标列表同款过滤 + 提示',
    /const PUSHABLE = \[0, 10007\]/.test(subJs) && /pushChanHidden/.test(subJs) && /pushChanHidden/.test(subWxml), '')
  const resolveBody = extractFn(apiSrc, '_resolveTaskChannels') || ''
  check('E5-0 提取自证：拿到 _resolveTaskChannels', resolveBody.length > 200, String(resolveBody.length))
  check('E5 写入侧服务端**按 type 校验**（判权/判定必须查库，不看前端传什么）',
    /_chanPushMode\(r\.type\) === 'unsupported'/.test(resolveBody) && /不支持主动推送/.test(resolveBody), '')
  check('E6 构建侧按 channels 集合拿到 type（查不到 ⇒ unsupported，明确失败不猜接口）',
    /_chanMetaMap/.test(apiSrc) && /无法确定该子频道类型/.test(apiSrc)
    && /add\(cid, 'channel', r\.text, r\.media, r\.error, r\.card, chanFormOf\(cid, r\), r\)/.test(apiSrc), '')

  console.log('')
  console.log('────────────────────────────────')
  console.log((fail === 0 ? '\u2705 全部通过' : '\u274c 有失败项') + '：' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) {
    failures.forEach(f => console.log('   - ' + f))
    process.exit(1)
  }
})()
