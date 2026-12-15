'use strict'
/* eslint-disable no-console */
// scripts/verify-linkparser-send-preview.js
// 契约守卫：链接解析「测试解析 → 发送到群」链路（2026-10-06）
// ────────────────────────────────────────────────────────────────────────
// 背景（用户截图反馈）：`pages/admin/linkparser/index` 能解析出预览，但**只有「保存配置」
// 没有发送按钮** —— 想验证某个链接在群里长什么样，只能先配好再等群友发，没法当场试。
//
// 加「发送到群」按钮时最容易踩的三颗雷（本守卫就是拿来钉死它们的）：
//   ① **前端判权**：图省事让前端把 `previewResult.message` 回传直发 ⇒ 白/黑名单与总开关
//      全被绕过（本项目铁律：判权不得跨函数传递，入站只传身份原料）。
//      ⇒ 真跑断言：往 event 里塞伪造的 message/markdown/allowed/keyboard，断言发给 QQ 的
//        仍然是**云端重新构造的卡片**，且 linkParse 被以 {url, groupId} 重跑。
//   ② **吃掉自动解析频控**：顺手写一条 linkAutoRecord（它恒带 `auto:true`）⇒ linkAutoGuard
//      会把它计入 24h 上限与同群冷却 ⇒ 点几次「发送到群」就把群内自动回复挡掉了。
//      ⇒ 真跑断言：全程 `linkAutoRecord` 调用次数 = 0（用 spy，不靠读源码猜）。
//   ③ **所见非所发**：预览块原本写「群内将发送：」+ 简版文案，而真正发出去的是
//      「卡片 + 打开原文按钮」⇒ 用户点了发送会以为发的是那段文字。
//      ⇒ 断言该误导标题已不复存在，且新标题如实说明「简版文案预览（实际发送为卡片…）」，
//        并且发送成功后回显**云端回传的实际卡片正文**。
//
// 另：手动发送要 **enabled 但不要 autoEnabled**（autoEnabled 是「群内自动回复」开关，
// 手动测试本就该独立于它）；超时 ≠ 失败（消息可能已被 QQ 收下 ⇒ 如实提示、不诱导重发）。
//
// 跑法：node scripts/verify-linkparser-send-preview.js   （退出码 0 = 全通过）
const fs = require('fs')
const path = require('path')
const ROOT = path.join(__dirname, '..')

let pass = 0, fail = 0
const failures = []
function ok(name, cond, detail) {
  if (cond) { pass++ } else {
    fail++; failures.push(name)
    console.log('  ❌ ' + name + (detail ? '\n       ↳ ' + detail : ''))
  }
}
// ⚠️ 宿主是 CRLF（cloudfunctions/** 为 -text）⇒ 跨行 \n 正则会全部落空，先归一到 LF
function read(p) { return fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n') }
const exists = (p) => fs.existsSync(path.join(ROOT, p))

function balanced(src, openIdx, o, c) {
  o = o || '{'; c = c || '}'
  let d = 0
  for (let i = openIdx; i < src.length; i++) {
    if (src[i] === o) d++
    else if (src[i] === c) { d--; if (d === 0) return src.slice(openIdx, i + 1) }
  }
  return src.slice(openIdx)
}
// 🚨 找函数体的 `{` 不能直接 indexOf('{')：参数默认值 `opts = {}` 会先把 `{}` 暴露出来
//    ⇒ 配平立刻收尾、提取到空函数体，且**静默**（断言集体 FAIL 却看着像「代码没写」）。
//    正解：先配平跳过参数括号，再找其后的第一个 `{`。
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
// 🚨 真跑 async 函数**不能**沿用 verify-bili-video-inline 里那个 runFn：
//    它做了 `body.replace(/^(async\s+)?function\s+/, 'function ')`，会把 `async ` **删掉**，
//    于是函数体里的 `await` 变成语法错误。这里原样返回函数表达式即可。
function runFn(src, name, deps) {
  const body = extractFn(src, name)
  if (!body) throw new Error('未找到函数 ' + name)
  const keys = Object.keys(deps || {})
  const factory = new Function(keys.join(', '), 'return (' + body + '\n)')
  return factory.apply(null, keys.map(k => deps[k]))
}

const IDX = read('cloudfunctions/qq-bot-api/index.js')
const APIJS = read('miniprogram/utils/api.js')
const PAGEJS = read('miniprogram/pages/admin/linkparser/index/index.js')
const WXML = read('miniprogram/pages/admin/linkparser/index/index.wxml')
const WXSS = read('miniprogram/pages/admin/linkparser/index/index.wxss')
const MOCK = read('miniprogram/mockdemo/mock-demo.js')

console.log('\n================ 链接解析「测试解析 → 发送到群」契约自检 ================\n')

// ───────── A. 云端：路由 + 函数落位 ─────────
console.log('── A. 云端路由与函数落位')
const FN = extractFn(IDX, 'handleLinkSendPreview')
ok('A1 提取到 handleLinkSendPreview（提取数>0，防「对着空串静默为真」）',
  !!FN && FN.length > 600,
  '实际长度 ' + FN.length + '（改名/搬家后必须同步改守卫）')
ok('A2 路由 `linkparser/sendPreview` 已注册到 handleLinkSendPreview',
  /case\s*'linkparser\/sendPreview':\s*return\s+await\s+handleLinkSendPreview\(event\)/.test(IDX))
ok('A3 路由落在 linkparser 段内（紧邻 autoParse，而非散落他处）',
  /case 'linkparser\/getLogs':[\s\S]{0,400}case 'linkparser\/sendPreview':[\s\S]{0,400}case 'linkparser\/autoParse':/.test(IDX))

// ───────── B. 云端：只收原料，判定服务端重跑 ─────────
console.log('── B. 云端：入站只传身份原料')
ok('B1 只从 event 取 url / groupId 两个原料',
  /const groupId = String\(ev\.groupId \|\| ''\)\.trim\(\)/.test(FN) &&
    /const url = String\(ev\.url \|\| ''\)\.trim\(\)/.test(FN))
// 🚨 核心回归点：不得读取 event 带来的任何「判定/内容」字段
ok('B2 🚨 不读 event 里的 message/markdown/keyboard/allowed/card（防前端判权）',
  !/\bev\.(message|markdown|keyboard|allowed|card|previewResult|reason)\b/.test(FN),
  '前端回传什么就发什么 ⇒ 白名单与总开关全被绕过')
ok('B3 缺 groupId → 400；非 http(s) → 400（绝不拼一条半成品去发）',
  /if \(!groupId\) return fail\('缺少 groupId', 400\)/.test(FN) &&
    /if \(!\/\^https\?:\\\/\\\/\/i\.test\(url\)\) return fail\(/.test(FN))
ok('B4 服务端读配置并校验**总开关**（关着时拒绝，403）',
  /groupServices\.linkGetConfig\(\{ groupId \}\)/.test(FN) &&
    /if \(!\(\(cfgRes\.data \|\| \{\}\)\.enabled\)\) return fail\([^)]*403\)/.test(FN))
// 🚨 手动发送**不要求** autoEnabled（那是「群内自动回复」开关，手动测试本就该独立于它）
ok('B5 🚨 不因 autoEnabled 拒绝（手动发送与群内自动回复解耦）',
  !/autoEnabled/.test(FN),
  '把自动开关也当门槛 ⇒ 用户想手动试一条还得先允许群内刷屏')
ok('B6 服务端**重跑** linkParse（{url, groupId} 两个原料），并据此判 allowed',
  /groupServices\.linkParse\(\{ url, groupId \}\)/.test(FN) &&
    /if \(!d\.allowed\) return fail\(d\.reason \|\| '未通过过滤，已拦截', 403\)/.test(FN))

// ───────── C. 云端：卡片与自动解析同源、不写自动流水 ─────────
console.log('── C. 云端：卡片同源 + 不污染自动频控')
ok('C1 🚨 卡片用与群内自动解析**同一个** `_linkAutoCard`（不另起构造器）',
  (FN.match(/_linkAutoCard\(/g) || []).length === 1,
  '又写一份卡片构造器 ⇒ 手动测出来的和群里收到的不一样（所见非所发）')
ok('C2 封面探测走 `_coverMd` + `LINK_AUTO_COVER_BUDGET_MS`（不硬编码预算）',
  /await _coverMd\(d\.image, '封面', 'news', LINK_AUTO_COVER_BUDGET_MS\)/.test(FN))
ok('C3 keyboard 为空 ⇒ 不发送（不留死按钮 / 不留半成品）',
  /if \(!card\.keyboard\) return fail\(/.test(FN))
ok('C4 发送复用 handleGroupSendMessage（同一套凭证解析与失败文案，实现唯一）',
  /handleGroupSendMessage\(Object\.assign\(\{\}, ev, \{/.test(FN) &&
    /groupOpenid: groupId, markdown: card\.markdown, keyboard: card\.keyboard/.test(FN))
ok('C5 🚨 全程不写 linkAutoRecord（写了会被 linkAutoGuard 计入 24h 上限/冷却）',
  !/linkAutoRecord/.test(FN),
  '手动点几次「发送到群」就把群内自动回复挡掉了，且**静默**——查都无从查起')
ok('C6 发送带硬预算（`_subTimeout` + LINK_AUTO_SEND_BUDGET_MS）',
  // ⚠️ 窗口给足 300 字符：从 `_subTimeout(` 到预算常量之间夹着 handleGroupSendMessage 整段实参，
  //    窗口开太小会假红（本仓「禁用过窄字符窗口」铁律的又一例）
  /_subTimeout\([\s\S]{0,300}LINK_AUTO_SEND_BUDGET_MS, 'link sendPreview send'/.test(FN))
ok('C7 🚨 超时单独成码（504）且文案区分「QQ 可能已收到」，不诱导重发刷屏',
  /if \(e && e\.__timeout\) \{[\s\S]{0,200}return fail\('[^']*可能已收[^']*', 504\)/.test(FN),
  '超时当普通失败 ⇒ 用户重发 ⇒ 群里两条一样的卡片')
ok('C8 其它异常走 `_errText` 如实带出（不吞错）',
  /return fail\('发送失败: ' \+ _errText\(e\), 500\)/.test(FN))
ok('C9 发送层失败**原样透传**（不吞不改）', /if \(!sent \|\| sent\.code !== 0\) return sent \|\| fail\('发送失败', 500\)/.test(FN))
ok('C10 回传**实际发出的卡片正文** md + msgId（供前端「所见即所发」回显）',
  /md: card\.markdown\.content/.test(FN) && /msgId:/.test(FN))

// ───────── D. 前端：api 封装 + 按钮挂对 handler ─────────
console.log('── D. 前端 api 封装与按钮')
ok('D1 api.js 暴露 linkparser.sendPreview → 真实路由',
  /sendPreview:\s*\(p\)\s*=>\s*req\.call\('linkparser\/sendPreview', p\)/.test(APIJS))
ok('D2 页面存在 async sendPreview 方法',
  /async\s+sendPreview\s*\(\s*\)\s*\{/.test(PAGEJS))
// 🚨 按 handler 匹配（别按 class）：class 可改名，handler 才能证明「按钮真的接到这个方法」
ok('D3 🚨 wxml 里按钮 `bindtap="sendPreview"`（按 handler 匹配，不按 class）',
  /bindtap="sendPreview"/.test(WXML),
  '按钮没接上 handler ⇒ 点了毫无反应（就是本次要修的那个症状）')
ok('D4 按钮只在该链接**允许解析**时出现（被拦截的链接不给发送入口）',
  /<view class="preview-send" wx:if="\{\{previewResult\.allowed\}\}">/.test(WXML))
ok('D5 二次确认（真实发到群，不能一点就发）',
  /wx\.showModal\(\{[\s\S]{0,300}confirmText: '发送'/.test(PAGEJS))
ok('D6 🚨 业务失败也要显式判断（`req.call` 对 code!==0 是 resolve，不是 reject）',
  /if \(!res \|\| !\(res\.code === 0 \|\| res\.ok\)\)/.test(PAGEJS),
  '只写 catch ⇒ 云端返回 403/504 时界面当成功，静默什么都没发出去')
ok('D7 失败用弹窗完整展示原因（超时那条文案长，toast 会被截断）',
  /title: '发送失败',[\s\S]{0,160}showCancel: false/.test(PAGEJS))
ok('D8 只递 url + groupId 两个原料（前端不复述判定结果给云端）',
  /API\.linkparser\.sendPreview\(\{ groupId, url \}\)/.test(PAGEJS),
  '把 previewResult 整包回传 ⇒ 又变回前端判权')
ok('D9 并发保护（sending 期间不重复点击）',
  /if \(this\.data\.sending\) return/.test(PAGEJS) && /disabled="\{\{sending\}\}"/.test(WXML))
// 🚨 复位：切链接 / 切群后「已发送」回显必须作废（否则显示的是别的链接的结论）
ok('D10 🚨 重置「已发送」回显（重新解析 + 切群各一次，共 ≥2 处）',
  (PAGEJS.match(/sentOk: false, sentMd: ''/g) || []).length >= 2,
  '回显不复位 ⇒ 换群后还显示上一个群「已发送」')
ok('D11 回显实际发出内容（wxml 用 sentOk / sentMd）',
  /\{\{sentOk\}\}/.test(WXML) && /\{\{sentMd/.test(WXML))

// ───────── E. 前端：所见即所发（口径） + 类名 ─────────
console.log('── E. 前端：口径与样式')
// 🚨 真实发送的是「卡片 + 打开原文按钮」，不是那块简版文案 ⇒ 旧标题会误导
ok('E1 🚨 旧标题「群内将发送」已去除（它与真正发出的卡片不是一回事）',
  !/群内将发送：/.test(WXML) && !/群内将发送：/.test(PAGEJS),
  '保留它 ⇒ 用户点了发送以为发的是这段文字（所见非所发）')
ok('E2 新标题如实说明是「简版文案预览」且实际发卡片 + 按钮',
  /简版文案预览（实际发送为卡片 \+ 「打开原文」按钮）/.test(WXML))
ok('E3 发送按钮下方的提示写明发到哪个群（群名动态绑定）',
  /发送到「\{\{groupName \|\| '当前群'\}\}」/.test(WXML))
// 🚨 wxml 里用到的类必须真的在 wxss 定义（否则一片裸样式）
for (const cls of ['preview-send', 'btn-send-preview', 'preview-send-tip', 'preview-msg.sent']) {
  ok('E4 wxss 定义了 .' + cls, new RegExp('\\.' + cls.replace('.', '\\.') + '\\s*[,{]').test(WXSS))
}
ok('E5 发送按钮给了显式 height + line-height（带 loading 时文字不被压扁）',
  /\.btn-send-preview\s*\{[\s\S]{0,200}height:\s*80rpx;[\s\S]{0,60}line-height:\s*80rpx;/.test(WXSS))
ok('E6 `::after` 边框已清（否则 button 自带一圈细边框）', /\.btn-send-preview::after\s*\{\s*border:\s*none;\s*\}/.test(WXSS))
ok('E7 「已发送」回显与「简版预览」视觉可区分（实线绿 vs 虚线紫）',
  /\.preview-msg\.sent\s*\{[\s\S]{0,200}rgba\(16, 185, 129/.test(WXSS))

// ───────── F. 演示模式 ─────────
console.log('── F. 演示模式（mockdemo 分包）')
ok('F1 mock-demo.js 有 linkparser/sendPreview 用例（否则演示模式点发送落到未知 action）',
  /case 'linkparser\/sendPreview':/.test(MOCK))
ok('F2 演示模式也遵守总开关（关闭时 fail 403）',
  /case 'linkparser\/sendPreview':[\s\S]{0,600}fail\('链接解析已关闭[^']*', 403\)/.test(MOCK))

// ───────── G. vm 真跑：handleLinkSendPreview ─────────
console.log('── G. vm 真跑 handleLinkSendPreview（不采信前端 + 不写自动流水）')
const BASE_PARSE = {
  allowed: true, reason: '', title: 'T', description: 'D',
  image: 'https://mp.weixin.qq.com/x.jpg', url: 'https://mp.weixin.qq.com/s/abc',
  platform: { key: 'wechat', name: '微信', icon: '💬' }, ogOk: true, ogNote: ''
}
const CARD = { markdown: { content: 'CARD_MD' }, keyboard: { content: { rows: [{ buttons: [] }] } } }

function mkDeps(over) {
  over = over || {}
  const calls = { linkGetConfig: 0, linkParse: [], linkAutoRecord: 0, send: [], coverMd: [] }
  const deps = {
    fail: (msg, code, data) => ({ code: code || 500, ok: false, message: msg || 'error', data: data === undefined ? null : data }),
    ok: (data, msg) => ({ code: 0, ok: true, message: msg || 'success', data: data === undefined ? null : data }),
    groupServices: {
      linkGetConfig: async () => {
        calls.linkGetConfig++
        return { code: 0, ok: true, data: { enabled: over.enabled === undefined ? true : over.enabled } }
      },
      linkParse: async (p) => {
        calls.linkParse.push(p)
        return { code: 0, ok: true, data: Object.assign({}, BASE_PARSE, over.parseData || {}) }
      },
      linkAutoRecord: async () => { calls.linkAutoRecord++; return { code: 0, ok: true, data: null } }
    },
    _coverMd: async (u, alt, kind, budget) => {
      calls.coverMd.push({ u: u, alt: alt, kind: kind, budget: budget })
      return '![封面 #480px #300px](https://x/a.jpg)'
    },
    _linkAutoCard: (info, platform, coverMd, note) => {
      calls.cardArgs = { info: info, platform: platform, coverMd: coverMd, note: note }
      return over.card === undefined ? CARD : over.card
    },
    LINK_AUTO_COVER_BUDGET_MS: 3000,
    LINK_AUTO_SEND_BUDGET_MS: 8000,
    _subTimeout: (p, ms, tag) => { calls.sendBudget = ms; calls.sendTag = tag; return p },
    handleGroupSendMessage: async (e2) => {
      calls.send.push(e2)
      if (over.sendThrow) throw over.sendThrow
      return over.sendResult === undefined ? { code: 0, ok: true, message: '群消息已发送', data: { id: 'MID' } } : over.sendResult
    },
    _errText: (e) => String((e && e.message) || e)
  }
  return { deps: deps, calls: calls }
}

;(async () => {
  ok('G0 函数可提取（async，含 await ⇒ 用 runFn 而非 stripper 版）', !!FN && /async function/.test(FN))

  // ① 正常路径 + **前端伪造内容一律不采信**
  {
    const a = mkDeps({})
    const res = await runFn(IDX, 'handleLinkSendPreview', a.deps)({
      groupId: 'G1', url: 'https://mp.weixin.qq.com/s/abc', token: 'TK',
      // 👇 前端可能塞进来的伪造判定/内容，全部必须被无视
      message: '前端伪造文案', markdown: { content: '前端伪造卡片' },
      keyboard: { content: { rows: ['FAKE'] } }, allowed: true, reason: ''
    })
    ok('G1 返回 code 0（已发送）', res.code === 0, '得 ' + JSON.stringify(res))
    ok('G2 🚨 发给 QQ 的 markdown 是**云端卡片**，不是前端塞进来的',
      a.calls.send[0] && a.calls.send[0].markdown && a.calls.send[0].markdown.content === 'CARD_MD',
      '实际 ' + JSON.stringify(a.calls.send[0] && a.calls.send[0].markdown))
    ok('G3 🚨 发给 QQ 的 keyboard 也是**云端卡片**的那份',
      a.calls.send[0] && JSON.stringify(a.calls.send[0].keyboard) === JSON.stringify(CARD.keyboard))
    ok('G4 发送目标 = groupOpenid: groupId', a.calls.send[0] && a.calls.send[0].groupOpenid === 'G1')
    ok('G5 🚨 linkParse 被以 {url, groupId} **原料**重跑一次（服务端判定）',
      a.calls.linkParse.length === 1 && a.calls.linkParse[0].url === 'https://mp.weixin.qq.com/s/abc' &&
        a.calls.linkParse[0].groupId === 'G1',
      '实际 ' + JSON.stringify(a.calls.linkParse))
    ok('G6 回传实际发出的卡片正文 + msgId（供前端回显）',
      res.data && res.data.md === 'CARD_MD' && res.data.msgId === 'MID')
    ok('G7 🚨 全程未写 linkAutoRecord（次数 0，不吃自动解析频控）',
      a.calls.linkAutoRecord === 0, '实际 ' + a.calls.linkAutoRecord + ' 次')
    ok('G8 封面探测预算取自常量（3000，未硬编码）',
      a.calls.coverMd.length === 1 && a.calls.coverMd[0].budget === 3000)
    ok('G9 发送预算取自 LINK_AUTO_SEND_BUDGET_MS（8000）', a.calls.sendBudget === 8000)
  }

  // ② 总开关关闭
  {
    const a = mkDeps({ enabled: false })
    const res = await runFn(IDX, 'handleLinkSendPreview', a.deps)({ groupId: 'G1', url: 'https://a.com/x' })
    ok('G10 总开关关闭 → 403', res.code === 403, '得 ' + JSON.stringify(res))
    ok('G11 总开关关闭时**一次都没发**、也没去解析',
      a.calls.send.length === 0 && a.calls.linkParse.length === 0)
  }

  // ③ 被过滤拦截
  {
    const a = mkDeps({ parseData: { allowed: false, reason: '域名不在白名单中' } })
    const res = await runFn(IDX, 'handleLinkSendPreview', a.deps)({ groupId: 'G1', url: 'https://bit.ly/x' })
    ok('G12 未通过过滤 → 403 且原样带出后端理由',
      res.code === 403 && /域名不在白名单中/.test(res.message), '得 ' + JSON.stringify(res))
    ok('G13 被拦截时未发送', a.calls.send.length === 0)
  }

  // ④ 非 http / 缺群 —— 连配置都不该读
  {
    const a = mkDeps({})
    const r1 = await runFn(IDX, 'handleLinkSendPreview', a.deps)({ groupId: 'G1', url: 'ftp://a.com/x' })
    const r2 = await runFn(IDX, 'handleLinkSendPreview', a.deps)({ url: 'https://a.com/x' })
    ok('G14 非 http(s) → 400', r1.code === 400, '得 ' + JSON.stringify(r1))
    ok('G15 缺 groupId → 400', r2.code === 400, '得 ' + JSON.stringify(r2))
    ok('G16 参数不合法时未读配置、未解析、未发送',
      a.calls.linkGetConfig === 0 && a.calls.linkParse.length === 0 && a.calls.send.length === 0)
  }

  // ⑤ card.keyboard 为空（URL 非法兜底）—— 不发送
  {
    const a = mkDeps({ card: { markdown: { content: 'X' }, keyboard: null } })
    const res = await runFn(IDX, 'handleLinkSendPreview', a.deps)({ groupId: 'G1', url: 'https://a.com/x' })
    ok('G17 keyboard 为空 → 400 且不发送（不留死按钮）', res.code === 400 && a.calls.send.length === 0)
  }

  // ⑥ 无封面 ⇒ 不探测
  {
    const a = mkDeps({ parseData: { image: '' } })
    await runFn(IDX, 'handleLinkSendPreview', a.deps)({ groupId: 'G1', url: 'https://a.com/x' })
    ok('G18 无封面 → 不探测（直接无图降级）', a.calls.coverMd.length === 0)
  }

  // ⑦ OG 抓不到 ⇒ note 如实带进卡片
  {
    const a = mkDeps({ parseData: { ogOk: false, ogNote: '该站点未提供摘要信息', image: '' } })
    await runFn(IDX, 'handleLinkSendPreview', a.deps)({ groupId: 'G1', url: 'https://a.com/x' })
    ok('G19 抓不到 OG ⇒ 把 ogNote 如实交给卡片（不编造摘要）',
      a.calls.cardArgs && a.calls.cardArgs.note === '该站点未提供摘要信息')
  }

  // ⑧ 发送超时
  {
    const te = new Error('link sendPreview send timeout 8000ms')
    te.__timeout = true
    const a = mkDeps({ sendThrow: te })
    const res = await runFn(IDX, 'handleLinkSendPreview', a.deps)({ groupId: 'G1', url: 'https://a.com/x' })
    ok('G20 🚨 发送超时 → 504（与普通失败区分开）', res.code === 504, '得 ' + JSON.stringify(res))
    ok('G21 🚨 超时文案说明「QQ 可能已收到」并提示先确认，不诱导直接重发',
      /可能已收/.test(res.message) && /(不要|先).{0,12}(重发|确认)/.test(res.message),
      '实际：' + res.message)
  }

  // ⑨ 发送层返回失败
  {
    const a = mkDeps({ sendResult: { code: 500, ok: false, message: '发送群消息失败: 频道不存在', data: null } })
    const res = await runFn(IDX, 'handleLinkSendPreview', a.deps)({ groupId: 'G1', url: 'https://a.com/x' })
    ok('G22 发送层失败原样透传（不吞错、不改成成功）',
      res.code === 500 && /发送群消息失败/.test(res.message), '得 ' + JSON.stringify(res))
  }

  // ⑩ 解析抛异常
  {
    const a = mkDeps({})
    a.deps.groupServices.linkParse = async () => { throw new Error('parse boom') }
    const res = await runFn(IDX, 'handleLinkSendPreview', a.deps)({ groupId: 'G1', url: 'https://a.com/x' })
    ok('G23 解析异常 → 500（不崩、不静默成功）', res.code === 500 && /parse boom/.test(res.message),
      '得 ' + JSON.stringify(res))
  }

  // ⑪ 超时标记必须来自 __timeout 而非字符串匹配
  {
    const a = mkDeps({ sendThrow: new Error('timeout 8000ms') })   // 有 'timeout' 字样但**无** __timeout
    const res = await runFn(IDX, 'handleLinkSendPreview', a.deps)({ groupId: 'G1', url: 'https://a.com/x' })
    ok('G24 🚨 无 __timeout 标记的含 "timeout" 字样错误按**普通失败**处理（禁字符串匹配）',
      res.code === 500, '得 ' + JSON.stringify(res))
  }

  // ───────── 输出 ─────────
  console.log('')
  console.log('===============================================')
  if (fail) {
    console.log('❌ ' + fail + '/' + (pass + fail) + ' 项未通过：')
    for (const f of failures) console.log('   - ' + f)
    process.exit(1)
  }
  console.log('✅ 全部 ' + pass + ' 项通过（链接解析「发送到群」契约自检）')
  process.exit(0)
})()
