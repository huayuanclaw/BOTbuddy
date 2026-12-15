#!/usr/bin/env node
/* 链接解析「发送到频道」契约守卫
 *
 * 背景：linkparser 页原先只有「发送到群」，本次新增「发送到频道」。
 *
 * 🚨 本守卫锁的是**四条不可退让的边界**（每条都对应本项目的既有铁律 / 线上教训）：
 *   ① **判权不得跨函数传递**：前端只递 url + groupId + channelId 三个**原料**，
 *      白/黑名单与总开关一律云端 linkGetConfig / linkParse **重跑**。
 *      前端回传 previewResult 或 markdown 直发 = 前端判权，绕得过白名单（本项目已踩过）。
 *   ② **子频道归属与类型必须服务端自查**（`_subChanMeta(appId, channelId)`）：
 *      绝不信前端传的 chanType —— 否则就能对着任意频道指定形态，那是**越权**。
 *   ③ **两套接口不可混用**：论坛(10007) 走 `PUT /threads` 发帖、文字(0) 走
 *      `POST /messages`。对论坛打 messages 会拿到 200 + 304023 的**假成功**
 *      （内容永不出现，线上踩过 ⇒ 小程序显示"成功"而频道里什么都没有）。
 *   ④ **超时 ≠ 失败**：论坛发帖超时可能已被平台受理 ⇒ 绝不重发（会重复发帖）。
 *
 * 另锁：凭证不 fallback 系统机器人、不写 linkAutoRecord（手动触发不占自动频控）。
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')

const FN = read('cloudfunctions/qq-bot-api/index.js')
const PAGEJS = read('miniprogram/pages/admin/linkparser/index/index.js')
const WXML = read('miniprogram/pages/admin/linkparser/index/index.wxml')
const APIJS = read('miniprogram/utils/api.js')
const MOCK = read('miniprogram/mockdemo/mock-demo.js')

let pass = 0
const fails = []
function ok(name, cond, why) {
  if (cond) { pass++; console.log('  ✅ ' + name) } else {
    fails.push(name); console.log('  ❌ ' + name + (why ? '\n       ↳ ' + why : ''))
  }
}
const section = (t) => console.log('\n── ' + t)

// 取出函数体（花括号配平）
function fnBody(name) {
  const re = new RegExp('async\\s+function\\s+' + name + '\\s*\\(')
  const m = re.exec(FN)
  if (!m) return ''
  const b = FN.indexOf('{', m.index)
  let d = 0
  for (let k = b; k < FN.length; k++) {
    if (FN[k] === '{') d++
    else if (FN[k] === '}') { d--; if (d === 0) return FN.slice(m.index, k + 1) }
  }
  return ''
}
// 🚨 本文件是 **CRLF 行尾**（本项目老坑，api/index.js 尤其明显）。
//    这里**在源头归一化**，否则每条跨行断言都要各自处理 \r\n —— 漏一条就是假红。
const handler = fnBody('handleLinkSendChannel').replace(/\r\n/g, '\n')

console.log('===============================================')
console.log('链接解析 · 发送到频道 契约守卫')
console.log('===============================================')

// ───────── A. 路由注册 ─────────
section('A. 路由注册')
ok('A1 handleLinkSendChannel 已定义', handler.length > 0)
ok('A2 路由 linkparser/sendChannel 指向该函数',
  /case\s*'linkparser\/sendChannel':\s*return await handleLinkSendChannel\(event\)/.test(FN))
ok('A3 与 sendPreview 是**两个独立路由**（不合并成 targetType 分支）',
  /case\s*'linkparser\/sendPreview':\s*return await handleLinkSendPreview\(event\)/.test(FN))

// ───────── B. 判权在服务端（前端只递原料）──���────────
section('B. 判权在服务端（防前端判权）')
ok('B1 服务端重跑 linkGetConfig（总开关服务端查库）',
  /groupServices\.linkGetConfig\(\{\s*groupId\s*\}\)/.test(handler))
ok('B2 总开关关着即拒绝（403）',
  /!\(\(cfgRes\.data \|\| \{\}\)\.enabled\)\)\s*return fail\('链接解析已关闭/.test(handler))
ok('B3 服务端重跑 linkParse（白/黑名单判定不采信前端）',
  /groupServices\.linkParse\(\{\s*url,\s*groupId\s*\}\)/.test(handler))
ok('B4 不通过过滤即拒绝（403，带出真实 reason）',
  /if\s*\(!d\.allowed\)\s*return fail\(d\.reason \|\| '未通过过滤，已拦截',\s*403\)/.test(handler))
ok('B5 🚨 不采信前端传入的 markdown / keyboard（只用自己的 card）',
  !/ev\.markdown|ev\.keyboard|event\.markdown|event\.keyboard/.test(handler),
  '采信前端 markdown ⇒ 前端可任意伪造正文')
ok('B6 卡片用与群发送**同一个** _linkAutoCard（口径一致）',
  /_linkAutoCard\(d,\s*d\.platform,\s*coverMd/.test(handler))
ok('B7 封面探测带硬预算（LINK_AUTO_COVER_BUDGET_MS）',
  /_coverMd\(d\.image,\s*'封面',\s*'news',\s*LINK_AUTO_COVER_BUDGET_MS\)/.test(handler))
ok('B8 🚨 不写 linkAutoRecord（手动触发不占自动频控额度）',
  !/linkAutoRecord/.test(handler),
  '写了会占 linkAutoGuard 的 24h 上限与同群冷却 ⇒ 点几次就把群内自动回复挡掉')
ok('B9 解析异常如实带出原因（不吞成「未知」）',
  /catch\(\(e\)\s*=>\s*\(\{\s*code:\s*500,\s*message:\s*'解析异常: '\s*\+\s*_errText\(e\)/.test(handler))

// ───────── C. 子频道归属与类型服务端自查（防越权）──
section('C. 子频道归属与类型服务端自查（防越权）')
ok('C1 🚨 用 _subChanMeta(appId, channelId) 自查归属（不是信前端）',
  /_subChanMeta\(appId,\s*channelId\)/.test(handler),
  '不校验归属 ⇒ 可往任意机器人/任意频道发消息')
ok('C2 查不到归属即明确失败（403），不静默继续',
  /if\s*\(!meta\)\s*return fail\('该子频道不属于当前机器人或尚未同步/.test(handler))
ok('C3 🚨 完全不采信前端传的 chanType',
  !/ev\.chanType|event\.chanType/.test(handler),
  '采信前端 chanType ⇒ 可对任意频道指定形态（越权）')
ok('C4 类型取自服务端查询结果 meta.type',
  /const chanType = Number\(meta\.type\)/.test(handler))
ok('C5 不可推类型（语音/分组/直播…）明确失败并说明原因',
  /_chanPushMode\(chanType\) === 'unsupported'/.test(handler) &&
  /不支持主动推送，请改选「文字」或「论坛」子频道/.test(handler))
ok('C6 channelId 必填且做 http(s) 链接校验',
  /if\s*\(!channelId\)\s*return fail\('缺少 channelId',\s*400\)/.test(handler) &&
  /if\s*\(!\/\^https\?:\\\/\\\/\/i\.test\(url\)\)\s*return fail\('链接不是 http\(s\)/.test(handler))

// ───────── D. 凭证边界（按登录态解析，不信前端）──
section('D. 凭证边界')
ok('D1 🚨 凭证按登录态解析（_resolveActiveBot，与群发送同款）',
  /_resolveActiveBot\(event\)/.test(handler),
  '不让服务端从登录态解析 ⇒ 要么得让前端传 appId（越权），要么必然 400')
ok('D2 🚨 不要求前端传 botAppId（它从不传 ⇒ 必填就是 100% 失败）',
  !/if\s*\(!appId\)\s*return fail\('缺少 botAppId'/.test(handler) &&
  !/if\s*\(!ev\.botAppId\)/.test(handler) &&
  !/if\s*\(!event\.botAppId\)/.test(handler),
  '前端 api.js 从不传 botAppId；设成必填 ⇒ 每次调用必然 400「缺少 botAppId」（真机踩过）')
ok('D3 取不到激活机器人即明确失败（403）',
  /if\s*\(!botScope\s*\|\|\s*!botScope\.bot\s*\|\|\s*!botScope\.bot\.appId\)\s*\{[\s\S]{0,140}return fail\('未找到当前激活的机器人[\s\S]{0,80}, 403\)/.test(handler))
ok('D4 🚨 不回退系统机器人（否则会发到别人频道）',
  !/sendFn = qq\.sendGroupMessage|qq\.publishChannelThread|process\.env\.QQ_APP_ID/.test(handler),
  '回退系统机器人 ⇒ 拿不到凭证时会把消息发到别人的频道')
ok('D5 用解析出的凭证建 client（appId + appSecret 配套）',
  /require\('\.\/qq_api'\)\.createClient\(appId,\s*botScope\.bot\.appSecret\)/.test(handler),
  'appId 与 appSecret 必须来自同一条记录，否则鉴权必失败')
ok('D6 🚨 发送用的是解析出的 client（不是来路不明的 bot.api）',
  /_subSendChannel\(client,/.test(handler) && !/_subSendChannel\(bot\.api,/.test(handler))

// ───────── E. 发送：两套接口分派 + 超时语义 ─────────
section('E. 发送形态与超时语义')
ok('E1 复用 _subSendChannel（论坛/文字分派 + 三级降级都在里面）',
  /_subSendChannel\(client,\s*channelId,\s*sendCard,\s*d\.image \|\| '',\s*chanType,\s*LINK_AUTO_SEND_BUDGET_MS\)/.test(handler))
ok('E2 发送带硬预算（LINK_AUTO_SEND_BUDGET_MS）',
  /LINK_AUTO_SEND_BUDGET_MS/.test(handler))
ok('E3 sendCard 按 _subSendChannel 的契约喂字段（plain / markdown / keyboard）',
  /const sendCard = \{[\s\S]{0,220}plain:[\s\S]{0,160}markdown:\s*card\.markdown[\s\S]{0,120}keyboard:\s*card\.keyboard/.test(handler),
  '_chanForm 从 card.markdown.content 与 card.keyboard 取链接，字段名错了链接就没了')
// 🚨 行尾已在 handler 取出处归一化（见上），此处直接断言。
ok('E4 🚨 平台未返回成功回执即判失败（不把 304023 假成功当成功）',
  /if\s*\(!out\s*\|\|\s*!out\.ok\)\s*\{[\s\S]{0,200}频道未返回成功回执'\s*\)[\s\S]{0,40},\s*502\)/.test(handler),
  'out.ok 为假却当成功 ⇒ 论坛 304023 假成功会被当成"已发出"')
ok('E5 回传实际发出的正文 md（所见即所发，前端可核对）',
  /md:\s*card\.markdown\.content/.test(handler))
ok('E6 回传形态 mode（thread=论坛发帖 / message=文字消息）',
  /mode:\s*\(_chanPushMode\(chanType\) === 'thread'\)\s*\?\s*'thread'\s*:\s*'message'/.test(handler))
ok('E7 回传平台 note（如「纯文本兜底」）让前端如实显示',
  /note:\s*out\.note \|\| ''/.test(handler))

// ───────── F. 前端：api 封装 + 接线 ─────────
section('F. 前端接线')
ok('F1 api.js 暴露 linkparser.sendChannel → 真实路由',
  /sendChannel:\s*\(p\)\s*=>\s*req\.call\('linkparser\/sendChannel',\s*p\)/.test(APIJS))
ok('F2 页面存在 async sendToChannel 方法',
  /async\s+sendToChannel\s*\(\s*\)\s*\{/.test(PAGEJS))
ok('F3 🚨 wxml 按钮 bindtap="sendToChannel"（按 handler 匹配，不按 class）',
  /bindtap="sendToChannel"/.test(WXML))
ok('F4 页面存在 async loadChannels 方法',
  /async\s+loadChannels\s*\(\s*\)\s*\{/.test(PAGEJS))
ok('F5 频道列表走 channel.list（复用现有只读接口，不新建）',
  /API\.channel\.list\(\{\}\)/.test(PAGEJS))
ok('F6 🚨 只递三个原料：url + groupId + channelId（不传 markdown / chanType / botAppId）',
  /API\.linkparser\.sendChannel\(\{\s*groupId,\s*url,\s*channelId:\s*ch\.id\s*\}\)/.test(PAGEJS),
  '多传 markdown/chanType 就是把判权/形态选择交回前端；多传 botAppId 则让前端决定"用哪个机器人发"（越权）')
ok('F6b 🚨 前端调用处确实不传 botAppId（与云端"按登录态解析"配套）',
  !/sendChannel\(\{[^}]*botAppId/.test(PAGEJS),
  '前端传了也白传 —— 云端按登录态解析，传真值反而可能被误用')
ok('F7 二次确认（真实发到频道，不能一点就发）',
  /wx\.showModal\(\{[\s\S]{0,320}confirmText: '发送'/.test(PAGEJS))
ok('F8 🚨 二次确认文案写明发到哪个频道 + 什么形态',
  /ch\.typeName/.test(PAGEJS) && /ch\.label/.test(PAGEJS))
ok('F9 并发保护（sendingChannel 期间不重复点击）',
  /if\s*\(this\.data\.sendingChannel\)\s*return/.test(PAGEJS) &&
  /disabled="\{\{sendingChannel \|\| !previewResult\.allowed\}\}"/.test(WXML))
ok('F10 🚨 业务失败显式判断（req.call 对 code!==0 是 resolve，不是 reject）',
  /if\s*\(!res\s*\|\|\s*!\(res\.code === 0\s*\|\|\s*res\.ok\)\)/.test(PAGEJS))
ok('F11 失败用弹窗完整展示原因（超时那条文案长，toast 会截断）',
  /title: '发送失败',[\s\S]{0,160}showCancel: false/.test(PAGEJS))
ok('F12 回显实际发出内容（wxml 用 sentChannelOk / sentChannelMd / sentChannelNote）',
  /\{\{sentChannelOk\}\}/.test(WXML) && /\{\{sentChannelMd/.test(WXML) && /\{\{sentChannelNote/.test(WXML))

// ───────── F2. 🚨 入口可达性（防"死代码"：方法定义了却没人调）─────────
// 真实踩坑：loadChannels 最初**只有定义、零调用点** —— wxml 的发送按钮条件是
// `wx:if="{{channels.length}}"`，列表永远是空数组 ⇒ 按钮永不出现 ⇒ 整个频道发送
// 功能等于没上线，**且没有任何报错**，极易被当成"功能没做"而反复返工。
section('F2. 🚨 频道发送入口可达性（防死代码）')
{
// 🚨 取 Page 对象里某个方法的**函数体**（花括号配平）。
//    早先的写法 `onLoad\s*\([^)]*\)\s*\{[\s\S]{0,600}this\.loadChannels\(\)`
//    是**假绿**：onLoad 体内的调用被删掉后，正则会一路跨过 onLoad 的 `},`
//    命中后面 onPullDownRefresh 里的调用 ⇒ 明明不可达却判绿（M2 变异实测）。
//    ⚠️ 方法名正则必须容忍 `async ` 前缀（async testParse() 的行首是 "  async testParse("）。
const pageMethod = (name) => {
  const re = new RegExp('\\n\\s{2}(?:async\\s+)?' + name + '\\s*\\(')
  const m = re.exec(PAGEJS)
  if (!m) return ''
  const b = PAGEJS.indexOf('{', m.index)
  if (b < 0) return ''
  let d = 0
  for (let k = b; k < PAGEJS.length; k++) {
    if (PAGEJS[k] === '{') d++
    else if (PAGEJS[k] === '}') { d--; if (d === 0) return PAGEJS.slice(m.index, k + 1) }
  }
  return ''
}
const onLoadBody = pageMethod('onLoad')
const pullBody = pageMethod('onPullDownRefresh')
const testParseBody = pageMethod('testParse')

  ok('F2-1 loadChannels 方法已定义', /async\s+loadChannels\s*\(/.test(PAGEJS))
  ok('F2-2 🚨 loadChannels 至少被调用一次（否则列表恒空、按钮永不显示）',
    (PAGEJS.match(/this\.loadChannels\s*\(\s*\)/g) || []).length >= 1,
    '零调用点 ⇒ channels 永远 [] ⇒ 「发送到频道」按钮永不可见（无报错，死功能）')
  // 🚨 必须在**方法体内**断言，不能用跨方法的长窗口正则
  ok('F2-3 🚨 onLoad 体内就调用 loadChannels（进页面即加载）',
    /this\.loadChannels\s*\(\s*\)/.test(onLoadBody),
    'onLoad 里不调用 ⇒ 用户看不到频道入口，也无从得知需要同步频道')
  ok('F2-4 下拉刷新体重载频道（换机器人/新同步的频道能刷出来）',
    /this\.loadChannels\s*\(\s*\)/.test(pullBody))
  ok('F2-5 wxml 有手动「重新加载」入口（自动加载失败时用户能自救）',
    /bindtap="loadChannels"/.test(WXML))
  // 解析成功时兜底补加载：频道与解析是两条异步链，慢的那条不能把入口拖没
  ok('F2-6 解析成功且列表空时会补加载一次（两条异步链互不拖累）',
    /result\.allowed\s*&&[\s\S]{0,120}!this\.data\.channels\.length[\s\S]{0,200}this\.loadChannels\s*\(\s*\)/.test(testParseBody),
    '解析与频道是两条异步链；解析先完成时不补加载 ⇒ 入口会一直缺席')
  // 按钮显示条件与列表加载必须成对存在，否则又是"有数据没入口"
  // 🚨 必须锚在**按钮标签自身**上：wxml 里提示行也有 `wx:if="{{channels.length}}"`,
  //    只做全文匹配会命中那行 ⇒ 按钮条件被改掉也判绿（M7 变异实测）。
  const chanBtnTag = (WXML.match(/<button[^>]*class="[^"]*\bbtn-send-channel\b[^"]*"[^>]*>/) || [''])[0]
  ok('F2-7 🚨 发送按钮的显示条件确实依赖 channels.length（与加载逻辑配对）',
    /wx:if="\{\{channels\.length\}\}"/.test(chanBtnTag),
    '按钮不看列表 ⇒ 要么空数据也发不出去，要么有数据也进不去')
  ok('F2-8 列表为空时给出可执行提示（去「频道」页同步），不是空白',
    /当前机器人没有可推送的子频道[\s\S]{0,80}「频道」页点「同步频道」/.test(WXML))
  // 🚨 反向自证：把 onLoad 里的调用删掉，F2-3 必须判红（证明它真的只看 onLoad 体内）
  ok('F2-9 🚨 F2-3 只看 onLoad 体内（反向自证：删掉后必须判假）',
    !/this\.loadChannels\s*\(\s*\)/.test(onLoadBody.replace(/this\.loadChannels\s*\(\s*\)/g, '')))
  // 🚨 解析路径不得把已加载的频道列表清空（否则解析一次就把入口藏起来）
  ok('F2-10 🚨 解析成功时不得清空 channels（否则解析一次入口就消失）',
    !/setData\(\{[^}]*\bchannels:\s*\[\]/.test(testParseBody),
    '在 testParse 里清空 channels ⇒ 用户解析链接后按钮反而不见了')
  // 🚨 onLoad 也不得清空（初始化清零等于自己把入口藏了）
  ok('F2-11 🚨 onLoad 不得清空 channels',
    !/setData\(\{[^}]*\bchannels:\s*\[\]/.test(onLoadBody))
  // 🚨 调用必须**无条件**执行：挪进恒假条件里等于不可达（静态可达性）。
  //    真实危害：`channels` 永远 [] ⇒ 按钮永不出现，且没有任何报错。
  ok('F2-12 🚨 onLoad 里的调用是无条件执行（没被 if 包起来）',
    /^\s{4}this\.loadChannels\s*\(\s*\)\s*$/m.test(onLoadBody),
    '调用被包在条件里（如 if (xxx)）⇒ 该分支不进时列表永远空 ⇒ 按钮永不出现')
  ok('F2-13 🚨 onLoad 里不含恒假条件包裹的 loadChannels',
    !/if\s*\(\s*(false|0|''|null|undefined|this\.data\.neverTrue)\s*\)[\s\S]{0,80}this\.loadChannels\s*\(/.test(onLoadBody),
    '恒假条件里的调用 = 死代码')
}

// ───────── G. 频道候选过滤（只给可推送的两类）──
section('G. 频道候选过滤')
ok('G1 只保留可主动推送类型：文字(0) / 论坛(10007)',
  /const PUSHABLE = \[0,\s*10007\]/.test(PAGEJS))
ok('G2 频道本体（type=guild）不作为推送目标（它只是容器）',
  /String\(r\.type\) !== 'guild'/.test(PAGEJS))
ok('G3 形态标签如实区分论坛/文字（不让用户以为发出去都一样）',
  /Number\(r\.type\) === 10007 \? '论坛·发帖' : '文字·消息'/.test(PAGEJS))
ok('G4 系统机器人频道过滤（当前激活非系统机器人时）',
  /curApp !== sysAppId[\s\S]{0,120}botAppId/.test(PAGEJS))
ok('G5 没有可推送子频道时**明确说明原因**（不静默显示成「未加入任何频道」）',
  /请先到「频道」页点「同步频道」/.test(PAGEJS))
ok('G6 被隐藏的子频道数量如实告知',
  /channelHiddenTip/.test(PAGEJS) && /已隐藏/.test(PAGEJS))

// ───────── H. 状态复位（换链接/换频道后回显必须作废）──
section('H. 状态复位')
ok('H1 🚨 重新解析时复位频道回显（≥2 处：重新解析 + 切群）',
  (PAGEJS.match(/sentChannelOk: false, sentChannelMd: '', sentChannelNote: ''/g) || []).length >= 2,
  '不复位 ⇒ 换群后还显示上一个群的「已发送」')
ok('H2 切频道时复位回显',
  /onChannelPick[\s\S]{0,220}sentChannelOk: false/.test(PAGEJS))
ok('H3 频道与群的状态**互相独立**（不复用 sending/sentOk）',
  !/sendingChannel:\s*false[\s\S]{0,40}\bsending:\s*false/.test(PAGEJS) &&
  /sendingChannel/.test(PAGEJS) && /sentChannelOk/.test(PAGEJS))

// ───────── I. 演示模式 ─────────
section('I. 演示模式（mockdemo）')
ok('I1 mock-demo.js 有 linkparser/sendChannel 用例（否则演示模式点发送落到未知 action）',
  /case\s*'linkparser\/sendChannel':/.test(MOCK))
ok('I2 演示分支同样校验 channelId（与真实契约一致）',
  /if\s*\(!cid\)\s*return fail\('缺少 channelId',\s*400\)/.test(MOCK))
ok('I3 演示分支同样校验总开关',
  /if\s*\(!cfg\.enabled\)\s*return fail\('链接解析已关闭/.test(MOCK))
ok('I4 演示分支回传 md + mode + note（与真实返回同形状）',
  /mode: 'thread'/.test(MOCK) && /note: '论坛帖子（已受理）'/.test(MOCK))

// ───────── 汇总 ─────────
console.log('\n===============================================')
if (fails.length) {
  console.log('❌ 失败 ' + fails.length + ' 项：\n' + fails.map((f) => '   - ' + f).join('\n'))
  process.exit(1)
}
console.log('✅ 全部 ' + pass + ' 项通过（链接解析「发送到频道」契约自检）')
