// 守卫：频道页「论坛帖子 + 频道私信 DMS」全链路
// ───────────────────────────────────────────────────────────────────────────
// 背景（必读）：2026-10-12 第三次拒审（微信 2.1 社交-笔记 / 个人主体未开放类目）后，
// 频道页的帖子能力被整体下线，verify-no-banned-tools.js 当时断言「零残留」。
// 2026-10-22 经主人**明确决定恢复**帖子能力，并新增官方 DMS 私信能力，
// 故本守卫锁的是「接得对」而不是「没有」：
//   A  qq_api.js：DMS 三方法在**四处**都暴露（顶层 / createClient 内 / client 返回对象 / module.exports）
//      —— 少任何一处，用「自己机器人凭证」调用时必然 is not a function（本项目历史事故）。
//   B  index.js：handleChannelDmsOp 存在 + 路由注册 + 归属校验 + 凭证选择 + 私域失败文案
//   C  页面侧：Tab 数 3 整除 / 帖子五 op / 私信三 op / 双向绑定 / data 初值
//   D  反向锁：绝不调用未授权的 op=comment；绝不把系统机器人当作 DMS 发送主体
//
// 运行：node scripts/verify-channel-forum-dms.js
const fs = require('fs')
const path = require('path')
const assert = require('assert')

const ROOT = path.resolve(__dirname, '..')
const QQAPI = path.join(ROOT, 'cloudfunctions/qq-bot-api/qq_api.js')
const APIIDX = path.join(ROOT, 'cloudfunctions/qq-bot-api/index.js')
const P_DIR = path.join(ROOT, 'miniprogram/pages/channel')
const P_JS = path.join(P_DIR, 'channel.js')
const P_WXML = path.join(P_DIR, 'channel.wxml')
const P_DATA = path.join(P_DIR, 'channel-data.js')
const P_WXSS = path.join(P_DIR, 'channel.wxss')

let pass = 0, failCount = 0
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name) }
  else { failCount++; console.log('  ❌ ' + name + (extra ? '  >> ' + extra : '')) }
}

// 括号配对截取函数体（只截「函数体」，不截调用点；先自证长度）
// 🚨 必须先跳过**参数列表**再找函数体开括号：签名带默认对象时（`async function f(a, opts = {})`），
//    直接从 header 找第一个 `{` 会命中参数里的 `{}`，那个 `}` 立刻把 depth 归零 ⇒ 只截出函数头，
//    后续断言全在空切片上跑（2026-10-22 在 verify-channel-deliver 的 extractFn 上真实踩过）。
function sliceFn(src, header) {
  const i = src.indexOf(header)
  if (i < 0) return ''
  let k = src.indexOf('(', i)
  if (k < 0) return ''
  let pd = 0
  for (; k < src.length; k++) {
    if (src[k] === '(') pd++
    else if (src[k] === ')') { pd--; if (pd === 0) break }
  }
  let j = k
  while (j < src.length && src[j] !== '{') j++
  if (src[j] !== '{') return ''
  let depth = 0
  const start = j
  for (; j < src.length; j++) {
    if (src[j] === '{') depth++
    else if (src[j] === '}') { depth--; if (depth === 0) return src.slice(start, j + 1) }
  }
  return ''
}

const read = (p) => fs.readFileSync(p, 'utf8')

// ─────────────────────────────────────────────────────────────
// A. qq_api.js：DMS 四处暴露 + 运行时真跑
console.log('════ A. qq_api.js 的 DMS 三方法四处暴露 ════')
const qqSrc = read(QQAPI)
const WXML = read(P_WXML)
const PJS = read(P_JS)
const PDATA = read(P_DATA)
const WXSS = read(P_WXSS)

Array.prototype.forEach.call(['createDmsSession', 'sendDmsMessage', 'recallDmsMessage'], (fn) => {
  const n = (qqSrc.match(new RegExp('\\b' + fn + '\\b', 'g')) || []).length
  // 顶层定义 + createClient 内定义 + 两处暴露 ≈ 至少 4 次；逐个函数断言（不看合计，防互相掩护）
  check('A1 qq_api.js 中 ' + fn + ' 出现 ≥4 次（定义×2 + 暴露×2）', n >= 4, '实际 ' + n + ' 次')
})

let qq = null
try { qq = require(QQAPI) } catch (e) { check('A2 qq_api.js 可 require', false, e && e.message) }
if (qq) {
  check('A2 qq_api.js 可 require', true)
  Array.prototype.forEach.call(['createDmsSession', 'sendDmsMessage', 'recallDmsMessage'], (fn) => {
    check('A2 module.exports 暴露 ' + fn, typeof qq[fn] === 'function', '实际 ' + typeof qq[fn])
  })
  let client = null
  try { client = qq.createClient({ appId: 'guard-app', secret: 'guard-secret' }) } catch (e) { client = null }
  if (client) {
    check('A3 createClient 可构造', true)
    Array.prototype.forEach.call(['createDmsSession', 'sendDmsMessage', 'recallDmsMessage'], (fn) => {
      check('A3 createClient 暴露 ' + fn + '（自己机器人凭证可用）', typeof client[fn] === 'function', '实际 ' + typeof client[fn])
    })
  } else {
    check('A3 createClient 可构造', false, '构造失败 ⇒ 后续 A3 断言无法验证')
  }
}

// 路径断言：官方三条 URL 必须一字不差
check('A4 建会话路径 = POST /users/@me/dms',
  /apiRequest\('POST',\s*'\/users\/@me\/dms'/.test(qqSrc))
check('A5 发私信路径 = POST /dms/{guild_id}/messages',
  /'_req\('POST',\s*'\/dms\/' \+ dmsGuildId \+ '\/messages'/.test(qqSrc) ||
  /apiRequest\('POST',\s*'\/dms\/' \+ dmsGuildId \+ '\/messages'/.test(qqSrc))
check('A6 撤回私信路径 = DELETE /dms/{guild_id}/messages/{mid}?hidetip=',
  /'_req\('DELETE',\s*'\/dms\/' \+ dmsGuildId \+ '\/messages\/' \+ encodeURIComponent\(messageId\) \+ q\)/.test(qqSrc) ||
  /apiRequest\('DELETE',\s*'\/dms\/' \+ dmsGuildId \+ '\/messages\/' \+ encodeURIComponent\(messageId\) \+ q\)/.test(qqSrc))
check('A7 建会话请求体字段为官方 snake_case（recipient_id / source_guild_id）',
  /recipient_id:\s*String\(recipientId/.test(qqSrc) && /source_guild_id:\s*String\(sourceGuildId/.test(qqSrc))

// ─────────────────────────────────────────────────────────────
// B. index.js：handler + 路由 + 鉴权
console.log('════ B. index.js 的 channel/dms_op 链路 ════')
const idxSrc = read(APIIDX)
const dmsBody = sliceFn(idxSrc, 'async function handleChannelDmsOp')
check('B0 取到 handleChannelDmsOp 函数体（长度 >800，否定断言可信）', dmsBody.length > 800, '长度 ' + dmsBody.length)
check('B1 路由 channel/dms_op 已注册', /case 'channel\/dms_op':\s*return await handleChannelDmsOp\(event\)/.test(idxSrc))
check('B2 归属校验调 _verifyChannelAccess', /await _verifyChannelAccess\(event, gidForAuth\)/.test(dmsBody))
check('B3 缺 sourceGuildId 直接 400（不靠平台兜底）', /缺少 sourceGuildId/.test(dmsBody))
check('B4 凭证走 _chanApiForApp（不 fallback 系统机器人）',
  /await _chanApiForApp\(event\)/.test(dmsBody) && !/\bqq\.sendDmsMessage\b|\bqq\.createDmsSession\b/.test(dmsBody))
check('B5 三个 op 都在 handler 内分支处理',
  /op === 'create'/.test(dmsBody) && /op === 'send'/.test(dmsBody) && /op === 'recall'/.test(dmsBody))
const VALID_OPS = (dmsBody.match(/const validOps = \[([^\]]+)\]/) || [null, ''])[1]
check('B6 validOps 白名单恰好三个（create/send/recall）',
  /'create'/.test(VALID_OPS) && /'send'/.test(VALID_OPS) && /'recall'/.test(VALID_OPS) && VALID_OPS.split(',').length === 3,
  '实际：' + VALID_OPS)
check('B7 建会话缺 guild_id 时明确失败（不许带着空 ID 继续发）',
  /平台未返回私信 guild_id/.test(dmsBody))
check('B8 公域机器人 403 有专门人话文案（不甩原始 errMsg）',
  /仅「私域机器人」可用/.test(dmsBody))
check('B9 配额类失败映射 429（每天 2 条 / 累计 200 条）',
  /状态码.*429|, 429\)/.test(dmsBody) && /200 条主动消息/.test(dmsBody))
check('B10 命令清单登记了 channel/dms_op', /name: 'channel\/dms_op'/.test(idxSrc))
check('B11 失败一律走 fail()（不 throw 到外层被吞）', !/\bthrow new Error\('私信/.test(dmsBody))
// 未登录必须被显式挡住：_chanApiForApp 在无激活机器人时会回落到系统机器人，
// 不先做登录门控 ⇒ 未登录者猜中 guildId 就能借系统 bot 发私信（骚扰通道）。
check('B12 显式登录门控在最前面（未登录 401，不依赖 _chanApiForApp 兜底）',
  /const u0 = await _mybotUser\(event\)[\s\S]{0,120}if \(!u0\) return fail\('未登录', 401\)/.test(dmsBody))

// ─────────────────────────────────────────────────────────────
// C. 页面侧
console.log('════ C. 频道页接线 ════')
const tabBlock = (PDATA.match(/tabList:\s*\[([\s\S]*?)\n\s*\],/) || [null, ''])[1] || ''
const tabKeys = (tabBlock.match(/key:\s*'([a-z_]+)'/g) || []).map((s) => s.replace(/.*'([a-z_]+)'.*/, '$1'))
check('C1 tabList 含 forum / dms', tabKeys.indexOf('forum') >= 0 && tabKeys.indexOf('dms') >= 0, tabKeys.join('/'))
check('C2 tabList 数量 % 3 === 0（3 列宫格不留孤钮）', tabKeys.length > 0 && tabKeys.length % 3 === 0, '共 ' + tabKeys.length)

Array.prototype.forEach.call(['loadThreads', 'openThread', 'submitThread', 'deleteThread', 'submitThreadReply',
  'createDms', 'sendDms', 'recallDms'], (fn) => {
  check('C3 channel.js 定义 ' + fn, new RegExp('(?:^|\\n)\\s{2,}(?:async\\s+)?' + fn + '\\s*\\(').test(PJS))
})
Array.prototype.forEach.call(['thread_list', 'get', 'create', 'delete_thread', 'reply'], (op) => {
  check("C4 帖子 op '" + op + "' 被真实调用", new RegExp("op:\\s*'" + op + "'").test(PJS))
})
Array.prototype.forEach.call(['create', 'send', 'recall'], (op) => {
  check("C5 私信 op '" + op + "' 被真实调用", new RegExp("op:\\s*'" + op + "'").test(PJS))
})
check('C6 帖子/私信调用一律走官方路由名', /channel\/post_op/.test(PJS) && /channel\/dms_op/.test(PJS))
check('C7 data 帖子初值安全（threadList: [] / threadDetail: null）',
  /threadList:\s*\[\]/.test(PDATA) && /threadDetail:\s*null/.test(PDATA))
check('C8 WXML 有 forum / dms 两个 activeTab 区块',
  /activeTab==='forum'/.test(WXML) && /activeTab==='dms'/.test(WXML))
check('C9 WXML 详情弹层用既有 .td-* 样式族（不新造一套）',
  /td-modal-mask/.test(WXML) && /td-modal-box/.test(WXML) && /td-modal-mask/.test(WXSS))
check('C10 弹层文本节点用 <text> 包裹（view 内裸文本会被裁剪）',
  /<text class="td-content-text"/.test(WXML))
check('C11 列表/弹层不直接渲染 RichText JSON（必须已扁平化）',
  /_richTextToPlain|_contentText/.test(PJS))

// 双向锁：WXML 绑定的帖子/私信方法必须都在 JS 定义
const bound = []
{
  const re = /(?:bind|catch)(?:tap|change|input)="([A-Za-z_][A-Za-z0-9_]*)"/g
  const kw = /^(loadThreads|openThread|hideThreadDetail|onThreadFmt|submitThread|deleteThread|submitThreadReply|createDms|sendDms|recallDms)$/
  let m
  while ((m = re.exec(WXML)) !== null) if (kw.test(m[1])) bound.push(m[1])
}
const uniq = Array.from(new Set(bound))
const undef = uniq.filter((f) => !new RegExp('(?:^|\\n)\\s{2,}(?:async\\s+)?' + f + '\\s*\\(').test(PJS))
check('C12 绑定方法全部有定义（' + uniq.length + ' 个）', uniq.length >= 8 && undef.length === 0,
  undef.length ? '未定义：' + undef.join('/') : '只绑定了 ' + uniq.length + ' 个')

// ─────────────────────────────────────────────────────────────
// D. 反向锁（必须先剔注释，防注释骗红）
console.log('════ D. 反向锁 ════')
function stripComments(s) {
  return String(s)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
}
const pjsRaw = PJS, pjs = stripComments(PJS)
check('D0 剔注释自证（剔后仍 >80% 原文）', pjs.length > pjsRaw.length * 0.8,
  pjs.length + '/' + pjsRaw.length)
check('D1 绝不调用未授权的 op=comment（必报 11253）', !/op:\s*'comment'/.test(pjs))
check('D2 不拿系统机器人 qq.* 直接发私信（必须走 _chanApiForApp 返回的 api）',
  !/\bqq\.(createDmsSession|sendDmsMessage|recallDmsMessage)\s*\(/.test(pjs))
check('D3 私信发送必须带 dmsGuildId（不能拿真实频道 ID 顶替）',
  /op:\s*'send',[\s\S]{0,200}dmsGuildId:\s*this\.data\.dmsGuildId/.test(pjs))
check('D4 私信三个 op 都带 sourceGuildId（服务端归属校验的前提）',
  (pjs.match(/sourceGuildId/g) || []).length >= 4)

// ─────────────────────────────────────────────────────────────
// E. 输入控件可输入性
// 2026-10-22 真机报障「不能填写回复内容」的根因锁：
//   回帖 input/textarea 原本写在 <scroll-view class="td-body"> 内部 ——
//   textarea 是原生组件，① 被滚动区裁切（正文一长只剩半截）；② 点击常被滚动容器吃掉；
//   ③ 未给显式高度时微信渲染成 0 高，看到的是占位符但点不到光标。
//   修法＝回帖区整块移出滚动区（独立 .td-reply）+ 每个控件给显式高度。
//   本组就是防回潮：任何一次「顺手把它挪回滚动区」都会被 E1/E2/E3 抓住。
console.log('════ E. 输入控件可输入性 ════')
const wxmlClean = stripComments(WXML)
const wxssClean = stripComments(WXSS)

// 用嵌套计数截出 <scroll-view class="td-body"> 与配对 </scroll-view> 之间的内容
function sliceScrollBody(src) {
  const openRe = /<scroll-view\b[^>]*class="[^"]*\btd-body\b[^"]*"[^>]*>/
  const m = openRe.exec(src)
  if (!m) return ''
  const start = m.index + m[0].length
  const re = /<(\/?)scroll-view\b[^>]*>/g
  re.lastIndex = start
  let depth = 1
  let t
  while ((t = re.exec(src)) !== null) {
    if (t[1] === '/') {
      depth--
      if (depth === 0) return src.slice(start, t.index)
    } else depth++
  }
  return ''
}
const scrollBody = sliceScrollBody(wxmlClean)
check('E0 自证：确实截到帖子详情滚动区内容（否则 E1/E2 恒绿）',
  scrollBody.length > 100, scrollBody.length + ' 字符')
check('E1 滚动区内不得出现 <textarea>（原生组件被滚动区裁切 / 吃掉点击）',
  !/<textarea\b/i.test(scrollBody))
check('E2 滚动区内不得出现 <input>（同上，且会被 flex 压成 0 高）',
  !/<input\b/i.test(scrollBody))
check('E3 回帖区是滚动区之外的独立区块 .td-reply',
  /class="td-reply"/.test(wxmlClean) && !/td-reply/.test(scrollBody))
check('E4 textarea 有显式 rpx 高度（无高度 ⇒ 渲染 0 高、点不到光标）',
  /\.td-reply-area\s*\{[^}]*height:\s*\d+rpx/.test(wxssClean))

// 截出「补充区」整块（.td-reply 起、.td-actions 止）用于块内断言
const replyBlock = (() => {
  const i = wxmlClean.indexOf('class="td-reply"')
  if (i < 0) return ''
  const j = wxmlClean.indexOf('class="td-actions"', i)
  return j > i ? wxmlClean.slice(i, j) : ''
})()
check('E5 自证：截到「补充区」整块（长度 >100，否则下面断言恒绿）',
  replyBlock.length > 100, replyBlock.length + ' 字符')
// 2026-10-22 二次调整：平台未开放「读评论列表」⇒ 评论 ID 无从得知 ⇒ 该输入框是死胡同，必须撤掉。
// 留着它 = 让用户对着一个永远填不对的框发呆。
check('E5a 补充区内不得再出现 <input>（评论 ID 已无从得知，输入框是死胡同）',
  !/<input\b/i.test(replyBlock))
check('E5b 补充区绑定 threadAppendContent（不再是 threadReplyContent）',
  /value="\{\{threadAppendContent\}\}"/.test(replyBlock) && !/threadReplyContent/.test(replyBlock))
check('E6 补充区控件带 cursor-spacing（键盘弹出不遮挡输入框）',
  /class="td-reply-area"/.test(replyBlock) &&
  (replyBlock.match(/cursor-spacing=/g) || []).length >= 1)
check('E7 滚动区让出高度给回帖区（max-height ≤ 40vh 且 min-height:0 允许被压）',
  /\.td-body\s*\{[^}]*max-height:\s*(?:[1-3]\d|40)vh/.test(wxssClean) &&
  /\.td-body\s*\{[^}]*min-height:\s*0/.test(wxssClean))
check('E8 回帖区不被压缩（.td-reply flex-shrink:0）',
  /\.td-reply\s*\{[^}]*flex-shrink:\s*0/.test(wxssClean))
check('E9 底部按钮区不被压缩（.td-actions flex-shrink:0）',
  /\.td-actions\s*\{[^}]*flex-shrink:\s*0/.test(wxssClean))

// 2026-10-22 实测（scripts/check-api-permission.js 查 /guilds/{gid}/api_permission）：
//   本机器人 50 项接口中论坛相关 6 项全 auth_status=1，**唯独缺** POST /threads/{tid}/comment。
//   ⇒ 11253 属「应用级未开放」，不是频道级授权缺失，用户在频道里怎么点都授不出来。
//   文案若写「未获授权」，用户会去开放平台后台找那个不存在的开关 ⇒ 必须写清「无法自助开通」。
check('E10 11253 文案必须点明「应用级/无法自助开通」，且不得写成「未获授权」',
  wxmlClean.length > 5000 &&
  !/未获授权/.test(wxmlClean) &&
  /应用级/.test(wxmlClean) &&
  /无法自助开通/.test(wxmlClean),
  '文案会误导用户去后台找不存在的授权开关')
// 撤掉的输入框，样式也必须一起撤 —— 留着就是「改了看不见」的死规则
check('E10a WXSS 已删除 .td-reply-input 死样式（输入框已撤）',
  wxssClean.length > 5000 && !/\.td-reply-input\s*\{/.test(wxssClean))

// ── 「追加补充」（改帖实现）──────────────────────────────────
// 平台未开放「评论主帖」+ 未开放「读评论列表」⇒ 改用已授权的 PATCH /threads/{tid}。
// 这条链路比普通回帖**更危险**：它改的是整篇帖子正文，PATCH 覆盖不可逆。
// 所以守卫要同时锁三件事：前端有二次确认、后端先读原文再拼、绝不传 format。
const pjsClean = stripComments(PJS)
const idxAppend = pjsClean.indexOf('async appendThread(')
const idxModal = idxAppend < 0 ? -1 : pjsClean.indexOf('showModal', idxAppend)
const idxCall = idxAppend < 0 ? -1 : pjsClean.indexOf("op: 'append'", idxAppend)
check('E11 自证：channel.js 找到 appendThread（否定断言前提）', idxAppend >= 0)
check('E11a WXML 有按钮绑定 appendThread', /catchtap="appendThread"/.test(wxmlClean))
check('E11b JS 定义 appendThread 且真正调 op=append',
  idxAppend >= 0 && idxCall > idxAppend)
// 🚨 二次确认必须在发请求**之前**：改整篇正文不可逆，误点一次就回不去了。
check('E11c 追加前必须有二次确认弹窗（showModal 在 op=append 之前）',
  idxAppend >= 0 && idxModal > idxAppend && idxCall > idxModal)
check('E11d 追加按钮显示 busy 文案（防连点重复追加）',
  /\{\{threadAppendBusy \?/.test(wxmlClean) && /threadAppendBusy:\s*false/.test(PDATA))
// 🚨 只断言「showModal 在调用之前」是不够的：把 `if (!conf) return` 改成 `if (false) return`
//    照样弹窗、照样发请求 —— 用户点了「取消」帖子还是被改了。必须锁住「确认结果真的被用来阻断」。
const appendBody = idxAppend < 0 ? '' : pjsClean.slice(idxAppend, idxAppend + 3000)
check('E11e 自证：截到 appendThread 函数体（长度 >500）', appendBody.length > 500, appendBody.length + ' 字符')
check('E11f 二次确认结果必须真正阻断请求（if (!conf) return 不得被架空）',
  /if \(!conf\) return/.test(appendBody), '取消后仍会发请求 = 用户点取消帖子照样被改')
check('E11g conf 必须来自 showModal 的 confirm 值（不是写死的变量）',
  /r\s*&&\s*r\.confirm/.test(appendBody))

const postBody = sliceFn(idxSrc, 'async function handleChannelPostOp')
check('E12 自证：截到 handleChannelPostOp 函数体（长度 >3000）', postBody.length > 3000, postBody.length + ' 字符')
check('E12a 后端有 op=append 分支', /op === 'append'/.test(postBody))
check('E12b op=append 在 validOps 白名单内', /validOps = \['create'[^\]]*'append'/.test(postBody))
check('E12c 追加前必须先把原帖读回来（否则会拿新内容覆盖掉原文）',
  /op === 'append'/.test(postBody) &&
  /await api\.getChannelThread\(/.test(postBody.slice(postBody.indexOf("op === 'append'"))))
const upCall = (postBody.match(/api\.updateChannelThread\([^)]*\)/) || [''])[0]
check('E13 改帖走 api.updateChannelThread（PATCH /threads/{tid}）', !!upCall, upCall || '未找到调用')
// 🚨 反向锁：传 format 会把 RichText 帖子降级成纯文本，原格式永久丢失。
check('E13a 改帖调用绝不传 format（防 RichText 被降级成纯文本）',
  !!upCall && !/format/.test(upCall), upCall)
check('E13b RichText 走「追加段落」而不是「转纯文本再拼」',
  /_appendRichTextParagraph\(/.test(idxSrc) && /paragraphs\.push\(/.test(idxSrc))
check('E13c 时间戳固定 GMT+8（云函数运行时是 UTC，直接格式化会慢 8 小时）',
  /_nowCnStamp/.test(idxSrc) && /3600 \* 1000/.test(idxSrc) && /getUTCHours/.test(idxSrc))

// ─────────────────────────────────────────────────────────────
// F. 接口授权（2026-10-22，官方 api_permissions 两个接口）
//   查询 GET  /guilds/{gid}/api_permission
//   申请 POST /guilds/{gid}/api_permission/demand   ← 路径必须带 /demand
// 🚨 旧实现有两处硬错，当年因此把整条能力误判成「只能后台人工审核」而下线：
//    ① 路径漏了 `/demand` 后缀（打到查询那条路径的方法上，平台不认）
//    ② `api_identify` 传成字符串（官方要求 `{path, method}` 对象）
//    2026-10-22 按官方文档修正后实测：对已授权的 reply 申请 → HTTP 200 且平台自动补全接口名。
console.log('════ F. 接口授权（查询 + 申请）════')
check('F0 自证：拿到两份云函数源码（否则下面断言可能恒绿）',
  qqSrc.length > 5000 && idxSrc.length > 5000, qqSrc.length + '/' + idxSrc.length)
check('F1 申请路径必须带 /demand 后缀，且顶层与 client 内**两处都有**',
  (qqSrc.match(/'\/guilds\/' \+ guildId \+ '\/api_permission\/demand'/g) || []).length >= 2,
  '只改一处 ⇒ 另一处仍是旧写法，用自己机器人凭证时必失败')
check('F2 api_identify 必须是对象 {path, method}，两处都对（官方要求，传字符串必 400）',
  (qqSrc.match(/api_identify:\s*\{/g) || []).length >= 2 &&
  /api_identify:\s*\{[\s\S]{0,160}path:[\s\S]{0,160}method:/.test(qqSrc))
// 反向锁：剔注释后再扫，防「注释里写了正确路径」骗绿
const qqClean = stripComments(qqSrc)
check('F3 反证：不存在漏 /demand 的 POST 申请写法',
  qqClean.length > 5000 &&
  !/apiRequest\('POST',\s*'\/guilds\/' \+ guildId \+ '\/api_permission'/.test(qqClean))
// 申请是「以本机器人名义」发起的 ⇒ createClient 内必须也有一份，否则用自己凭证时 is not a function
check('F4 applyApiPermission 顶层 + createClient 内各一份（共 ≥2 处定义）',
  (qqSrc.match(/function applyApiPermission\(/g) || []).length >= 2)
// 🚨 必须限定在 api_perm 分支内：文件里还有 QQ_ERR_HINTS 的 '610009' 说明，
//    不切片的话「把分支里的翻译删掉」也会因为别处的文案而假绿（变异 M26 实测漏捕获过）。
const idxPermOp = idxSrc.indexOf("if (op === 'api_perm') {")
const permOpBody = idxPermOp < 0 ? '' : idxSrc.slice(idxPermOp, idxPermOp + 3500)
check('F5 自证：截到 api_perm 分支（长度 >800）', permOpBody.length > 800, permOpBody.length + ' 字符')
check('F5 610009 必须翻译成「应用级未开放 + 只能提工单」（别让用户以为再点一次就好）',
  /code === '610009'/.test(permOpBody) &&
  /应用级未开放/.test(permOpBody) &&
  /422/.test(permOpBody))
check('F6 desc 必须清洗（平台对括号/斜杠/冒号返回 code 51，报错还不说是哪个字符）',
  /function _safeDemandDesc/.test(idxSrc) &&
  idxSrc.indexOf('[^\\u4e00-\\u9fa5A-Za-z0-9 ]') >= 0)
check('F7 610010/610012/610013 有专门文案（已授权 / 限频）',
  /610010/.test(idxSrc) && /610012/.test(idxSrc) && /610013/.test(idxSrc))
check('F8 api_perm 重新进入 validOps 白名单（不再返 410 死路）',
  /validOps = \['user_perm_get'[^\]]*'api_perm'\]/.test(idxSrc) &&
  !/不支持接口代提/.test(idxSrc))

// 前端接线
check('F9 WXML 有两个授权入口（查状态 / 申请）',
  /bindtap="loadApiPerm"/.test(wxmlClean) && /bindtap="applyCommentPerm"/.test(wxmlClean))
check('F10 JS 定义 loadApiPerm 与 applyCommentPerm',
  /(?:^|\n)\s{2,}async loadApiPerm\s*\(/.test(pjsClean) &&
  /(?:^|\n)\s{2,}async applyCommentPerm\s*\(/.test(pjsClean))
const idxApplyPerm = pjsClean.indexOf('async applyCommentPerm(')
const permBody = idxApplyPerm < 0 ? '' : pjsClean.slice(idxApplyPerm, idxApplyPerm + 2500)
check('F11 自证：截到 applyCommentPerm 函数体（长度 >400）', permBody.length > 400, permBody.length + ' 字符')
check('F12 申请前必须二次确认，且确认结果真正阻断（同 E11f 的道理）',
  /wx\.showModal\(/.test(permBody) && /if \(!conf\) return/.test(permBody))
check('F13 前端 apiIdentify 传的是对象且路径与方法正确',
  /apiIdentify:\s*\{\s*path:\s*'\/channels\/\{channel_id\}\/threads\/\{thread_id\}\/comment',\s*method:\s*'POST'\s*\}/.test(permBody))
check('F14 data 有 apiPermBusy / apiPermInfo 初值',
  /apiPermBusy:\s*false/.test(PDATA) && /apiPermInfo:\s*''/.test(PDATA))
// 🚨 登录门控：api_perm / api_perm_list 是本 handler 里唯一走 _chanApiForApp 的路径，
//    该函数在无激活机器人时会回落系统机器人 ⇒ 不挡登录就能借系统机器人烧掉「每天 3 条授权额度」。
//    注意门控写在 try 之前、api_perm 分支**之前**，所以不能拿 idxPermOp 往后切片。
const guardIdx = idxSrc.indexOf("if (op === 'api_perm' || op === 'api_perm_list')")
const guardBody = guardIdx < 0 ? '' : idxSrc.slice(guardIdx, guardIdx + 900)
check('F15 自证：找到 api_perm 登录门控块（长度 >100）', guardBody.length > 100, guardBody.length + ' 字符')
check('F15 api_perm / api_perm_list 有显式登录门控（401，不依赖 _chanApiForApp 兜底）',
  /const u0 = await _mybotUser\(event\)/.test(guardBody) && (() => {
    // 🚨 不能用「固定 120 字符窗口」：门控块里后来加了诊断日志，窗口一超就假红（2026-10-22 实测）。
    //    改为「定位 if (!u0) 起点 → 在受限区间内找 401 返回」，既能容纳日志又不放过删除变异。
    const k = guardBody.indexOf('if (!u0)')
    if (k < 0) return false
    return /return fail\('未登录', 401\)/.test(guardBody.slice(k, k + 800))
  })())
// 安全：诊断日志只许打印 token 长度/前几位，绝不许把整串写进日志（token 等同口令）
check('F16 门控诊断日志不得整串打印 token（只允许长度/前 6 位）',
  !/console\.warn\([^)]*\+\s*_tk\s*[,)]/.test(guardBody) &&
  /_tk\.slice\(0, 6\)/.test(guardBody) &&
  /len=' \+ _tk\.length/.test(guardBody))

// ─────────────────────────────────────────────────────────────
// G. 登录态回跳 + 401 提示（2026-10-22 真机两连坑）
//   ① 登录后 reLaunch 报 `page "channel/channel" is not found`
//      —— request.js 把**归一化路由**（_normRoute 削掉了 pages/）当回跳地址存了
//   ② 登录页中央浮着一坨 610009 长文案
//      —— callAuto 在 401 已跳登录页之后仍 showToast
console.log('════ G. 登录态回跳与 401 提示 ════')
const reqSrc = read(path.join(ROOT, 'miniprogram/utils/request.js'))
const loginSrc = read(path.join(ROOT, 'miniprogram/pages/login/login.js'))
const reqClean = stripComments(reqSrc)

check('G0 自证：读到 request.js 与 login.js（长度 >2000）',
  reqSrc.length > 2000 && loginSrc.length > 2000, reqSrc.length + '/' + loginSrc.length)
// 正向：回跳地址必须用原始 route（带 pages/ 前缀）
check('G1 回跳地址用原始 route（rawTop），不能用归一化值',
  /__redirect_after_login',\s*'\/' \+ rawTop/.test(reqClean) &&
  /const rawTop = String\(\(pages\[pages\.length - 1\] \|\| \{\}\)\.route \|\| ''\)/.test(reqClean))
// 反向：绝不能再用 `'/' + caller`（归一化值，会削掉 pages/）
check('G2 反证：不存在 `\'/\' + caller` 这种归一化路由当回跳的写法',
  reqClean.length > 2000 && !/__redirect_after_login',\s*'\/' \+ caller/.test(reqClean))
// 登录页必须能修正历史脏数据（用户 storage 里已经存了 /channel/channel）
check('G3 登录页有 _fixRedirect 兜底（补回 pages/ 前缀）',
  /function _fixRedirect\(raw\)/.test(loginSrc) && /return '\/pages' \+ u/.test(loginSrc))
check('G4 登录页跳转前必须过 _fixRedirect',
  /const target = _fixRedirect\(redirectUrl\) \|\| '\/pages\/dashboard\/dashboard'/.test(loginSrc))
check('G5 _fixRedirect 会把「回跳登录页」判成空（否则登录成功又回登录页，死循环）',
  /\/\^\\\/pages\\\/login\\\/login\//.test(loginSrc))
// 401 已跳登录页时不得再弹提示（否则提示挂在登录页上）
check('G6 callAuto 在 __authHandled 时直接返回、不弹任何提示',
  /if \(res && res\.__authHandled\) return res/.test(reqClean))
check('G7 长文案改走 showModal（微信 toast 会把长句折成一大块黑框，读不完）',
  /msg\.length > 24/.test(reqClean) && /wx\.showModal\(\{ title: '操作失败', content: msg/.test(reqClean))
// 页面侧：新增的两个授权方法必须自己过滤 401，不能只靠 callAuto
check('G8 loadApiPerm / applyCommentPerm 都检查 __authHandled',
  (pjsClean.match(/if \(res && res\.__authHandled\) return/g) || []).length >= 2)

// ── G9~G12：登录态失效判定必须「只认 401」（2026-10-22 真机事故）──
//   事故链：频道页「接口授权」失败时后端返回
//     fail('权限操作失败(api_perm_list): msg=... access_token is invalid ...', 500)
//   旧判定拿 /未登录|过期|重新登录|无效|token/i 扫 message ⇒ 裸词 `token` 命中
//   ⇒ 误判成「用户登录态失效」⇒ 清 session_token + reLaunch 登录页
//   ⇒ 用户「刚登录成功、点一下查状态又被踢回登录页」（且越点越循环）。
//   🚨 这类判定用正则断言极易写错恒绿 ⇒ 这里用 vm **真跑** 源码，喂真实样本验行为。
const REQ_JS = path.join(ROOT, 'miniprogram/utils/request.js')
const reqMod = (() => {
  try {
    const vm = require('vm')
    const src = read(REQ_JS)
    // 只注入 request.js 顶层会碰到的宿主 API；模块本身不发真实请求
    const sandbox = {
      module: { exports: {} },
      console: { log() {}, warn() {}, error() {} },
      require: (p) => {
        // './loading' 是唯一的本地依赖，给个空壳
        if (/loading/.test(p)) return { show() {}, hide() {} }
        return {}
      },
      wx: {
        getStorageSync: () => '',
        setStorageSync() {}, removeStorageSync() {},
        cloud: { callFunction() {} },
        showToast() {}, showModal() {}, reLaunch() {}
      },
      getApp: () => ({ globalData: { cloudMode: true } }),
      getCurrentPages: () => [{ route: 'pages/channel/channel' }],
      setTimeout: () => 0
    }
    vm.createContext(sandbox)
    vm.runInContext(src, sandbox, { filename: 'request.js' })
    return sandbox.module.exports
  } catch (e) { return null }
})()
check('G9 自证：vm 真跑 request.js 并拿到 _isSessionExpired',
  !!(reqMod && typeof reqMod._isSessionExpired === 'function'),
  reqMod ? Object.keys(reqMod).join(',') : 'load failed')
const _ise = (reqMod && reqMod._isSessionExpired) || (() => 'NOFN')
// 反例 1：机器人 access_token 失效（500）—— 绝不能被当成用户掉登录态
check('G10 机器人 access_token 报错（500）不得触发登录跳转',
  _ise('channel/perm_op', { code: 500, message: '权限操作失败(api_perm_list): msg=access_token is invalid | code=11253' }) === false)
// 反例 2：接口授权类业务失败（含「授权」「接口权限」）同样不得跳登录
check('G10b 「授权链接已过期/接口权限不足」类业务失败不得跳登录',
  _ise('channel/perm_op', { code: 422, message: '授权链接已过期，请重新申请接口权限' }) === false)
// 正例 1：真 401 —— 必须跳（后端表达会话不可用的唯一方式）
check('G11 code=401 必须判为登录态失效',
  _ise('channel/perm_op', { code: 401, message: '未登录' }) === true)
// 正例 2：业务码但 message 明确说用户会话没了（兼容历史后端），也必须跳
//   ⚠️ action 必须挑一个**不在 AUTH_FLOW_ACTIONS 白名单**里的（dashboard/overview 在名单内，
//      用它当样本会恒 false —— 2026-10-22 初版就是这么假红的）。
check('G11b 业务码但 message 明确「登录已过期」仍须判为失效',
  _ise('channel/perm_op', { code: 0, ok: false, message: '登录已过期，请重新登录' }) === true)
// 反向锁：判定体内不得再出现裸词 /token/i 扫 message 的旧写法
check('G12 反向锁：判定体内不得再有 `/…token…/.test(message)` 旧写法',
  !/\/[^/\n]*token[^/\n]*\/i?\.test\(\s*(result\.)?message/.test(reqClean))

// ── G13~G15：会话代际校验（旧会话迟到 401 不得清掉刚登录的新 token）──
//   事故时序：未登录发起的请求 401 迟到 → 用户已登录并回跳 → 迟到的 401 命中
//   「top === caller ⇒ 当前会话失效」→ removeStorageSync 把**新 token** 清掉 → 再踢回登录页。
const _stale = (reqMod && reqMod._isStaleSession) || (() => 'NOFN')
check('G13 自证：vm 拿到 _isStaleSession', typeof _stale === 'function')
check('G13a 旧 token 的迟到 401 必须判为「旧会话」（忽略）',
  _stale('OLD_TOKEN', 'NEW_TOKEN') === true)
check('G13b 同一代 token 的 401 必须判为「当前会话」（处理）',
  _stale('SAME', 'SAME') === false)
check('G13c 未登录者首发 401（快照与当前都为空）必须照常处理，不能被吞掉',
  _stale('', '') === false)
check('G14 代际校验必须真的被接到 401 处理链上（定义≠可用）',
  /if \(_isStaleSession\(tkSnapshot, _curTk\)\)/.test(reqClean) &&
  /_maybeHandleAuthFail\(action, result, callerRoute, tkSnapshot\)/.test(reqClean) &&
  /const tkSnapshot = _tk \|\| ''/.test(reqClean))
check('G14b 代际校验必须早于 _authRedirecting / route 判断（否则迟到 401 仍可能清 token）',
  reqClean.indexOf('_isStaleSession(tkSnapshot, _curTk)') < reqClean.indexOf('if (_authRedirecting) return true'))
check('G15 反向锁：清 token 前必须先过代际校验（不得出现无条件 removeStorageSync 的新入口）',
  (reqClean.match(/removeStorageSync\('session_token'\)/g) || []).length === 1)

// ─────────────────────────────────────────────────────────────
console.log('\n──────────────────────────────────────────────────────')
console.log('共 ' + (pass + failCount) + ' 条断言，失败 ' + failCount + ' 条')
if (failCount === 0) console.log('✅ 全部通过')
else { console.log('❌ 有 ' + failCount + ' 项未通过'); process.exit(1) }
