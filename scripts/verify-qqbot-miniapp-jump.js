#!/usr/bin/env node
// verify-qqbot-miniapp-jump.js
//
// 回归守卫：QQ 机器人「打开小程序」入口 —— 最终形态 = **发小程序码图片**。
//
//   【按钮 action.data】= `小程序码`（type:2 指令按钮）
//       点它 = 发「小程序码」指令 → 机器人回一张小程序码图片，用户长按识别进小程序。
//   【正文 / 复制口令】= MINI_PROGRAM_SCHEME
//       #小程序://Buddy/jIHDbfda0ojUqfd —— 只能长按复制到微信里点，QQ 内点不动。
//
// ── 为什么最后只能发码（2026-10-19 一天内五次迭代的血泪史）──
// ① 上午：DB `command_overrides#builtin:菜单` 把 scheme 配成 **type:2 指令按钮**
//    ⇒ 点击只把 data 填进输入框发送，不跳转。官方
//    bot.q.qq.com/wiki/develop/api-v2/server-inter/message/trans/msg-btn.html：
//      type 0 跳转 / 1 回调 / 2 指令；reply、enter、anchor **仅 type=2 可用**。
// ② 中午：修成 type:0 + 正确 scheme，真机仍点不开 —— `#小程序://` 是**微信私有锚点协议**，
//    QQ 完全不认，点击静默无反应（不报错、不弹 unsupport_tips）。
// ③ 下午：改 https（`m.q.qq.com/a/p/{appid}`），又被要求「全改成 scheme」⇒ 改回 scheme。
// ④ 再反馈「不能正常打开」⇒ 回到 https 双轨。
// ⑤ 主人确认「两端都试过，都打不开」⇒ https 也被证伪：
//    该 URL 服务端**不校验 appid**（真/假 appid 返回同一张 5264 字节「QQ 版本过低」兜底页），
//    非 QQ 环境一律 `mqqapi://microapp/open?url=…&src_type=web`，手机 QQ 也进不去。
//    ⇒ 定稿：**机器人直接发小程序码图片**（`cloud.openapi.wxacode.getUnlimited`，同环境已绑定小程序，无需 AppSecret）。
//
// 平台边界（官方只承认三条在 QQ 内打开微信小程序的路径）：
//   ① 扫 / 长按识别小程序码（机器人发图片，唯一 100% 可行）
//   ② QQ 搜索框 →「小程序」→ 搜名称
//   ③ 点 QQ 原生小程序分享卡片（机器人无法构造）
// 所以正文必须始终保留 ① 的替代（搜索 + 口令），本守卫一并锁住。
//
// 写法约定（项目铁律）：断言按函数体取、不用字符窗口；每条否定断言配自证项。
// 另注：**不要对本文件做全文件剥注释** —— 源码里有含 `//` 的正则字面量
//       （`/^#小程序:\/\//i`、`/^https?:\/\//i`），逐字符剥注释器不认正则字面量，
//       会把正则里的 `//` 当行注释、吞掉该行后续源码（铁律⑦）。

const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const WEBHOOK = path.join(ROOT, 'cloudfunctions/qq-bot-webhook/index.js')

const EXPECTED_APPID = 'wxc714f95e9f2d03d6'
const EXPECTED_LINK = 'https://m.q.qq.com/a/p/' + EXPECTED_APPID
const EXPECTED_SCHEME = '#小程序://Buddy/jIHDbfda0ojUqfd'

let failed = 0
let passed = 0
function ok(name, cond, detail) {
  if (cond) { passed++; console.log('  ✅ ' + name) }
  else { failed++; console.log('  ❌ ' + name + (detail ? '\n       → ' + detail : '')) }
}

// ── 按函数名取函数体（花括号配对；跳过字符串/模板）──
function bodyOf(src, name) {
  const re = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(', 'g')
  const m = re.exec(src)
  if (!m) return ''
  let i = m.index + m[0].length
  let depth = 1
  while (i < src.length && depth > 0) {
    if (src[i] === '(') depth++
    else if (src[i] === ')') depth--
    i++
  }
  while (i < src.length && src[i] !== '{') i++
  const start = i
  depth = 0
  while (i < src.length) {
    const c = src[i]
    if (c === '"' || c === "'" || c === '`') {
      const q = c; i++
      while (i < src.length) {
        if (src[i] === '\\') { i += 2; continue }
        if (src[i] === q) { i++; break }
        i++
      }
      continue
    }
    if (c === '{') depth++
    else if (c === '}') { depth--; if (depth === 0) { i++; break } }
    i++
  }
  return src.slice(start, i)
}

// 取整个函数声明源码（含函数名与参数表），供 vm 真跑
function declOf(src, name) {
  const body = bodyOf(src, name)
  if (!body) return ''
  const idx = src.indexOf(body)
  if (idx < 0) return ''
  const re = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(')
  const m = re.exec(src)
  if (!m) return ''
  return src.slice(m.index, idx + body.length)
}

const raw = fs.readFileSync(WEBHOOK, 'utf8')
const code = raw

console.log('═'.repeat(70))
console.log('守卫：小程序入口（按钮=发「小程序码」指令 / 正文=scheme 口令 / 出口发图）')
console.log('═'.repeat(70))

// ═══ 1. 两个常量必须各就各位 ═══
console.log('\n── 1. 入口常量 ──')
const appidMatch = raw.match(/const\s+MINI_PROGRAM_APPID\s*=\s*'([^']+)'/)
ok('（自证）能提取到 MINI_PROGRAM_APPID', !!appidMatch, '未取到 → 后面链路全断')
ok('appid 为本项目微信小程序 ' + EXPECTED_APPID,
  !!appidMatch && appidMatch[1] === EXPECTED_APPID,
  appidMatch ? '实际: ' + appidMatch[1] : '未取到')
ok('MINI_PROGRAM_LINK 由 QQ 小程序链接规则拼接',
  /const\s+MINI_PROGRAM_LINK\s*=\s*'https:\/\/m\.q\.qq\.com\/a\/p\/'\s*\+\s*MINI_PROGRAM_APPID/.test(raw),
  '这不是 QQ 小程序链接 → 按钮点了打不开')

const schemeMatch = raw.match(/const\s+MINI_PROGRAM_SCHEME\s*=\s*'([^']+)'/)
ok('（自证）能提取到 MINI_PROGRAM_SCHEME', !!schemeMatch)
ok('scheme 为 ' + EXPECTED_SCHEME,
  !!schemeMatch && schemeMatch[1] === EXPECTED_SCHEME,
  schemeMatch ? '实际: ' + schemeMatch[1] : '未取到')

// ═══ 2. 核心红线：scheme 绝不许进按钮 ═══
console.log('\n── 2. 红线：scheme 禁止进按钮 ──')
const allLines = raw.split(/\r?\n/)
const btnLines = allLines.filter(l => /_kbBtn\s*\(|_kbFill\s*\(|_kbUrlBtn\s*\(/.test(l))
ok('（自证）文件里确实存在按钮构建调用', btnLines.length > 0,
  '取不到按钮行 → 下面的否定断言会恒绿')
const badBtnLines = btnLines.filter(l => l.includes('MINI_PROGRAM_SCHEME'))
ok('没有任何按钮把 MINI_PROGRAM_SCHEME 当 data（scheme 进按钮 = 点了没反应）',
  badBtnLines.length === 0,
  '命中 ' + badBtnLines.length + ' 行：' + badBtnLines.slice(0, 3).join(' | '))

const dataLines = allLines.filter(l => /\bdata\s*:\s*MINI_PROGRAM_SCHEME\b/.test(l))
ok('没有任何对象字面量把 MINI_PROGRAM_SCHEME 写进 data',
  dataLines.length === 0,
  '命中 ' + dataLines.length + ' 行')

// 自证：scheme 仍在正文/口令里被使用（否则上面的否定断言毫无意义）
const schemeUses = allLines.filter(l => l.includes('MINI_PROGRAM_SCHEME') && !/^\s*\/\//.test(l))
ok('（自证）MINI_PROGRAM_SCHEME 仍在正文/口令中被使用',
  schemeUses.length >= 2,
  '只剩 ' + schemeUses.length + ' 处 → 否定断言可能因"没人用"而恒绿')

// 🚨 新红线（2026-10-19 定稿）：入口按钮**不得再拿链接当 data**（QQ 打不开，等于死按钮）
const linkBtnLines = btnLines.filter(l => l.includes('MINI_PROGRAM_LINK'))
ok('没有任何按钮再拿 MINI_PROGRAM_LINK 当 data（链接在 QQ 里点不开）',
  linkBtnLines.length === 0,
  '命中 ' + linkBtnLines.length + ' 行：' + linkBtnLines.slice(0, 3).join(' | '))
const mpBtnLines = btnLines.filter(l => l.indexOf("'小程序码'") >= 0)
ok('（自证）确实存在「发码」指令按钮（否则上面的红线可能因"没人入口"而恒绿）',
  mpBtnLines.length >= 4,
  '只有 ' + mpBtnLines.length + ' 个发码按钮 → 入口覆盖不足')

// ═══ 3. _kbBtn 对 https 自动降级为跳转按钮 ═══
console.log('\n── 3. _kbBtn 自动降级 ──')
const kbBtnBody = bodyOf(code, '_kbBtn')
ok('（自证）取到 _kbBtn 函数体', !!kbBtnBody)
ok('_kbBtn 识别 http/https 并转交 _kbUrlBtn',
  /\^https\?:\\\/\\\//.test(kbBtnBody) && /_kbUrlBtn\s*\(\s*label\s*,\s*s\s*\)/.test(kbBtnBody),
  kbBtnBody.slice(0, 220))
ok('（自证）_kbBtn 体内确实构造了 type: 2 指令按钮', /type:\s*2/.test(kbBtnBody))
const urlBranchPos = kbBtnBody.search(/\^https\?:/)
const typeTwoPos = kbBtnBody.indexOf('type: 2')
ok('https 分支出现在 type:2 构造之前（否则会先构造指令按钮）',
  urlBranchPos >= 0 && typeTwoPos >= 0 && urlBranchPos < typeTwoPos,
  'https分支@' + urlBranchPos + ' type2@' + typeTwoPos)

// ═══ 4. _kbUrlBtn 生成的是官方 type:0 跳转按钮 ═══
console.log('\n── 4. _kbUrlBtn 协议结构 ──')
const urlBtnBody = bodyOf(code, '_kbUrlBtn')
ok('（自证）取到 _kbUrlBtn 函数体', !!urlBtnBody)
ok('_kbUrlBtn 使用官方跳转类型 type: 0', /type:\s*0\b/.test(urlBtnBody))
ok('_kbUrlBtn 【不】携带 enter 字段（官方：enter 仅指令按钮可用）',
  !/\benter\s*:/.test(urlBtnBody),
  '函数体内出现 enter: 赋值 → type:0 会被客户端判为异常结构')
ok('_kbUrlBtn 携带 unsupport_tips（官方标注必填）', /unsupport_tips\s*:/.test(urlBtnBody))

// ═══ 5. 归一函数：任何形态的按钮 data 都收敛到 https ═══
console.log('\n── 5. _canonMiniEntry 归一 ──')
const canonDecl = declOf(raw, '_canonMiniEntry')
ok('（自证）取到 _canonMiniEntry 声明', !!canonDecl, '未取到 → 后续行为测试会失效')
const canonReturns = (canonDecl.match(/return\s+MINI_PROGRAM_[A-Z_]+/g) || [])
ok('（自证）归一函数里确实有多个 return 分支', canonReturns.length >= 2,
  '只找到 ' + canonReturns.length + ' 个 → 提取可能失效')
ok('归一函数的 return 全部指向 MINI_PROGRAM_LINK（按钮只能拿 https）',
  canonReturns.length >= 2 && canonReturns.every(r => /MINI_PROGRAM_LINK$/.test(r)),
  '实际: ' + canonReturns.join(', '))
ok('归一函数识别微信 scheme（旧数据要被纠正）', /#小程序/.test(canonDecl))

// ═══ 6. _sanitizeKeyboard 关键动作 ═══
console.log('\n── 6. _sanitizeKeyboard 消毒动作 ──')
const sanBody = bodyOf(code, '_sanitizeKeyboard')
ok('（自证）取到 _sanitizeKeyboard 函数体', !!sanBody)
ok('MP_TRIGGER 常量 = 小程序码',
  /const\s+MP_TRIGGER\s*=\s*'小程序码'/.test(code))
ok('把 action.type 改写为 2（指令按钮：点它发「小程序码」）', /type:\s*2\b/.test(sanBody))
ok('把 action.data 改写为 MP_TRIGGER', /data:\s*MP_TRIGGER/.test(sanBody),
  '未改写 → 数据库残留的死链接按钮不会被救活')
ok('补 enter: true（type:2 才生效）', /\benter:\s*true\b/.test(sanBody),
  'type:2 缺 enter → 点了不会发出指令')
ok('回写 reply: false（避免把指令再当消息回传）', /action\.reply\s*=\s*false/.test(sanBody))
ok('清掉 anchor（type:2 会跳锚点）', /delete\s+action\.anchor/.test(sanBody))
ok('保留原始 render_data（不得篡改用户看到的按钮文案）',
  !/render_data\s*:/.test(sanBody),
  '函数体里出现 render_data: 赋值 → 可能覆盖按钮文案')
ok('幂等判定用的是「已是发码指令」而不是「已是 https」',
  /alreadyOk[\s\S]{0,160}a\.data\s*===\s*MP_TRIGGER/.test(sanBody),
  '幂等条件写错 → 每次发送都会重造键盘（或干脆不生效）')

// ═══ 7. 发送路径确实调用了消毒 ═══
console.log('\n── 7. 发送出口接线 ──')
ok('（自证）发送路径存在 `sendOpts.keyboard = replyKeyboard`',
  /sendOpts\.keyboard\s*=\s*replyKeyboard/.test(code))
ok('发送前把 replyKeyboard 过一遍 _sanitizeKeyboard',
  /replyKeyboard\s*=\s*_sanitizeKeyboard\s*\(\s*replyKeyboard\s*\)/.test(code),
  '未接线 → 数据库里的历史错误结构会原样发给 QQ')

// ═══ 8. 指引文案与兜底 ═══
console.log('\n── 8. 指引文案与兜底 ──')
ok('（自证）存在 `_miniProgramTip` 入口回复', /function\s+_miniProgramTip\s*\(/.test(code))
const tipBody = bodyOf(code, '_miniProgramTip')
ok('_miniProgramTip 正文保留 scheme 口令行（主人指定的展示形态）',
  /content:[\s\S]*MINI_PROGRAM_SCHEME/.test(tipBody))
ok('_miniProgramTip 的按钮是「发码」指令按钮（不是链接）',
  /_kbBtn\('🌱 打开小程序',\s*'小程序码'\)/.test(tipBody),
  '按钮又改回链接 → QQ 里点了没反应')
ok('_miniProgramTip 正文说明了「点一下才发图」',
  tipBody.indexOf('小程序码') >= 0,
  '正文没提发码 → 用户不知道点完会来一张图')
ok('_miniProgramTip 给了「复制口令」按钮', /小程序口令/.test(tipBody))
ok('_miniProgramTip 正文给了 QQ 搜索框兜底路径',
  tipBody.indexOf('搜索框') >= 0 && tipBody.indexOf('小程序') >= 0,
  '缺少官方兜底路径 → 小概率场景下用户无路可走')
ok('（自证）`小程序口令` 指令分支存在（否则按钮点了没反应）',
  /t\s*===\s*'小程序口令'/.test(code),
  '缺少该分支 → 「📋 复制口令」按钮会是死按钮')
ok('识别用户发来的 `#小程序://` 文本并回引导',
  raw.indexOf('/^#小程序:\\/\\//i.test(t)') >= 0,
  '未找到 /^#小程序:\\/\\//i.test(t) 分支')

// ═══ 8.5 小程序码链路（发图 = 唯一可行通道）═══
console.log('\n── 8.5 小程序码生成 / 发送链路 ──')
const mpReplyBody = bodyOf(code, '_miniProgramCodeReply')
const mpUrlBody = bodyOf(code, '_mpCodeUrl')
ok('（自证）取到 _miniProgramCodeReply 函数体', !!mpReplyBody)
ok('（自证）取到 _mpCodeUrl 函数体', !!mpUrlBody)

ok('「小程序码」指令分支存在且真的 await 发码回复',
  /t\s*===\s*'小程序码'[\s\S]{0,120}return\s+await\s+_miniProgramCodeReply\s*\(\s*\)/.test(code),
  '分支缺失或没 await → 用户点了只收到 undefined')
ok('「小程序码」分支排在「小程序口令」之前',
  code.indexOf("t === '小程序码'") < code.indexOf("t === '小程序口令'"))
ok('用 wxacode.getUnlimited 生成小程序码（无需 AppSecret）',
  /cloud\.openapi\.wxacode\.getUnlimited\s*\(/.test(mpUrlBody))
ok('传 check_path: false（页面未发布也能出码）',
  /check_path\s*:\s*false/.test(mpUrlBody))
ok('scene/page 参数齐全',
  /scene\s*:/.test(mpUrlBody) && /page\s*:/.test(mpUrlBody))
ok('图片上传到云存储（cloud.uploadFile）',
  /cloud\.uploadFile\s*\(/.test(mpUrlBody))
ok('fileId 落库缓存（避免每次都冷生成）',
  /MP_CODE_COLL/.test(mpUrlBody) && /doc\('default'\)/.test(mpUrlBody))
ok('换 https 临时链接（cloud.getTempFileURL）',
  /cloud\.getTempFileURL\s*\(/.test(mpUrlBody))
ok('临时链接取不到就抛错（不得静默返回空串）',
  /tempFileURL[\s\S]{0,160}throw new Error/.test(mpUrlBody),
  '静默返回空串 → 上层会发出空图片消息')
ok('回复体带 media（fileType: 1 = 图片）',
  /media\s*:\s*\{\s*url\s*:[\s\S]{0,40}fileType\s*:\s*1/.test(mpReplyBody))
ok('生成失败不抛给用户（catch 后降级为纯文本）',
  /catch\s*\(e\)[\s\S]{0,260}_log\('warn'[\s\S]{0,260}return\s*\{/.test(mpReplyBody),
  '失败直接 throw → 用户收到「服务异常」而不是兜底文案')
ok('生成过程有超时保护（_withTimeout）',
  /_withTimeout\s*\(\s*_mpCodeUrl/.test(mpReplyBody),
  '无超时 → webhook 15s 硬边界下会被 433 掐断')
// 文案兜底：微信小程序码（雷达码）是微信私有编码，QQ 的「识别图中二维码」不一定认得出，
// 所以「保存图片 → 微信扫一扫 → 相册选图」这条必须写在最前面，不能只写「长按识别」。
ok('发码文案把「保存图片 → 微信扫一扫」写进正文',
  /保存图片/.test(mpReplyBody) && /扫一扫/.test(mpReplyBody),
  '只写「长按识别」→ QQ 认不出微信码时用户无路可走')
ok('（自证）三条兜底都在文案里（保存图片 / 长按识别 / QQ 搜索框）',
  ['保存图片', '识别图中二维码', '搜索框'].every(k => mpReplyBody.indexOf(k) >= 0),
  '兜底项缺失 → 某个场景下用户被卡死')
ok('支持 MP_CODE_FILEID 直挂（openapi 拿不到凭据时的兜底通道）',
  /process\.env\.MP_CODE_FILEID/.test(mpUrlBody),
  '缺此通道 → 本环境 -501001 时只能退化成纯文本')
ok('直挂 fileId 的读取排在「现生成」之前（否则配了也不生效）',
  mpUrlBody.indexOf('MP_CODE_FILEID') >= 0 &&
  mpUrlBody.indexOf('MP_CODE_FILEID') < mpUrlBody.indexOf('getUnlimited'),
  '顺序反了 → 每次都会先撞 openapi 失败')

// 发送出口：media 必须被消费，且失败不能触发文字兜底重发
console.log('\n── 8.6 media 发送出口 ──')
ok('从回复对象解构出 reply.media', /replyMedia\s*=\s*reply\.media\s*\|\|\s*null/.test(code))
ok('群聊走 client.sendGroupMedia', /client\.sendGroupMedia\s*\(\s*targetId/.test(code))
ok('单聊走 client.sendC2CMedia', /client\.sendC2CMedia\s*\(\s*targetId/.test(code))
ok('频道走 image 字段（频道不支持 msg_type=7）',
  /image\s*:\s*replyMedia\.url/.test(code))
ok('图片发送有独立 try/catch（失败只记日志）',
  /图片消息发送失败/.test(code),
  '图片失败若冒泡会触发文字兜底 → 用户收到两遍文字')


console.log('\n── 9. 行为测试（vm 真跑）──')
let sandbox = null
try {
  const vm = require('vm')
  const lines = []
  lines.push('const MINI_PROGRAM_APPID = ' + JSON.stringify(EXPECTED_APPID))
  lines.push('const MINI_PROGRAM_LINK = ' + JSON.stringify(EXPECTED_LINK))
  lines.push('const MINI_PROGRAM_SCHEME = ' + JSON.stringify(EXPECTED_SCHEME))
  // 🚨 vm 沙箱必须补模块级常量：_sanitizeKeyboard 现在依赖 MP_TRIGGER（铁律⑥）
  lines.push("const MP_TRIGGER = '小程序码'")
  lines.push(canonDecl)
  lines.push(declOf(raw, '_sanitizeKeyboard'))
  lines.push('module.exports = { _canonMiniEntry, _sanitizeKeyboard }')
  const ctx = { module: { exports: {} } }
  vm.runInNewContext(lines.join('\n'), ctx, { timeout: 3000 })
  sandbox = ctx.module.exports
} catch (e) {
  console.log('  ⚠️  vm 装载失败: ' + (e && e.message || e))
}
ok('（自证）归一/消毒函数已在 vm 中装载',
  !!sandbox && typeof sandbox._canonMiniEntry === 'function' && typeof sandbox._sanitizeKeyboard === 'function')

if (sandbox) {
  // 9.1 归一函数单点
  ok('_canonMiniEntry 微信口令 → QQ 小程序链接（按钮用）',
    sandbox._canonMiniEntry(EXPECTED_SCHEME) === EXPECTED_LINK,
    '实际: ' + sandbox._canonMiniEntry(EXPECTED_SCHEME))
  ok('_canonMiniEntry 返回值必须是 https（绝不能是 #小程序://）',
    String(sandbox._canonMiniEntry(EXPECTED_SCHEME)).startsWith('https://'))
  ok('_canonMiniEntry 旧版下线口令 → 收敛到当前链接',
    sandbox._canonMiniEntry('#小程序://花园小助手/开心花园/35IYJL4YHbVIvPD') === EXPECTED_LINK)
  ok('_canonMiniEntry 旧 QQ 链接 → 收敛到本项目入口',
    sandbox._canonMiniEntry('https://m.q.qq.com/a/p/1108291530') === EXPECTED_LINK)
  ok('_canonMiniEntry 普通指令 → 空串（不得误伤）',
    sandbox._canonMiniEntry('菜单 花园助手') === '')
  ok('_canonMiniEntry 普通 https → 空串（不得劫持外链）',
    sandbox._canonMiniEntry('https://qm.qq.com/q/oYRngBsXmg') === '')

  // 9.2 复现事故结构：type:2 + 旧小程序 scheme
  const brokenKb = {
    content: {
      rows: [
        { buttons: [
          { id: 'menu_grouptools', render_data: { label: '🧰 群聊助手', visited_label: '🧰 群聊助手', style: 1 }, action: { type: 2, permission: { type: 2 }, data: '菜单 群工具', enter: true, reply: false, unsupport_tips: 'x' } },
          { id: 'miniprogram_entry', render_data: { label: '🌱 打开花园小助手', visited_label: '🌱 打开花园小助手', style: 0 }, action: { type: 2, permission: { type: 2 }, data: '#小程序://花园小助手/开心花园/35IYJL4YHbVIvPD', enter: true, reply: false, unsupport_tips: 'x' } }
        ] }
      ]
    }
  }
  const fixed = sandbox._sanitizeKeyboard(brokenKb)
  const fixedBtn = fixed.content.rows[0].buttons[1]
  ok('事故复现：死链按钮被改写为 type:2 指令按钮', fixedBtn.action.type === 2, '实际: ' + fixedBtn.action.type)
  ok('事故复现：data 归一为「小程序码」', fixedBtn.action.data === '小程序码', '实际: ' + fixedBtn.action.data)
  ok('事故复现：补上 enter（否则点了不发指令）', fixedBtn.action.enter === true, '实际: ' + fixedBtn.action.enter)
  ok('事故复现：reply 被强制 false（否则指令会被当消息回传）', fixedBtn.action.reply === false, '实际: ' + fixedBtn.action.reply)
  ok('事故复现：按钮文案保持原样（不改 label）',
    fixedBtn.render_data && fixedBtn.render_data.label === '🌱 打开花园小助手')
  ok('事故复现：保留 permission / unsupport_tips',
    !!fixedBtn.action.permission && !!fixedBtn.action.unsupport_tips)
  ok('事故复现：普通指令按钮不受影响（data 仍为「菜单 群工具」）',
    fixed.content.rows[0].buttons[0].action.type === 2 &&
    fixed.content.rows[0].buttons[0].action.data === '菜单 群工具')

  // 9.3 幂等（结构已是「发码指令」时原样返回）
  const goodKb = {
    content: {
      rows: [
        { buttons: [
          { id: 'a', render_data: { label: '🌱 打开花园小助手', visited_label: '🌱 打开花园小助手', style: 0 }, action: { type: 2, permission: { type: 2 }, data: '小程序码', enter: true, reply: false, unsupport_tips: 'x' } }
        ] }
      ]
    }
  }
  ok('幂等：结构已正确时原样返回（不产生冗余拷贝）', sandbox._sanitizeKeyboard(goodKb) === goodKb)

  // 9.3b 历史死链（type:0 + m.q.qq.com）必须被救活成发码指令
  const deadKb = {
    content: {
      rows: [
        { buttons: [
          { id: 'c', render_data: { label: '📱 小程序入口', visited_label: '📱 小程序入口', style: 1 }, action: { type: 0, permission: { type: 2 }, data: EXPECTED_LINK, unsupport_tips: 'x' } }
        ] }
      ]
    }
  }
  const revived = sandbox._sanitizeKeyboard(deadKb).content.rows[0].buttons[0]
  ok('历史死链按钮被救活：type 0 → 2 且 data = 小程序码',
    revived.action.type === 2 && revived.action.data === '小程序码',
    'type=' + revived.action.type + ' data=' + revived.action.data)
  ok('救活后按钮文案不变（仍是「📱 小程序入口」）',
    revived.render_data.label === '📱 小程序入口')

  // 9.4 其它 https 按钮不被误伤
  const httpsKb = {
    content: { rows: [{ buttons: [
      { id: 'b', render_data: { label: '👥 加群', visited_label: '👥 加群', style: 1 }, action: { type: 0, permission: { type: 1 }, data: 'https://qm.qq.com/q/oYRngBsXmg', unsupport_tips: 'x' } }
    ] }] }
  }
  ok('普通 https 跳转按钮不被误改', sandbox._sanitizeKeyboard(httpsKb) === httpsKb)

  // 9.5 空/异常结构不炸
  ok('null 键盘安全返回', sandbox._sanitizeKeyboard(null) === null)
  ok('无 content 的键盘安全返回', (() => {
    const k = { id: 'tpl' }
    return sandbox._sanitizeKeyboard(k) === k
  })())
}

console.log('\n' + '─'.repeat(70))
console.log((failed === 0 ? '✅ 全部通过' : '❌ 失败 ' + failed + ' 项') + `（通过 ${passed} / 共 ${passed + failed}）`)
process.exit(failed === 0 ? 0 : 1)
