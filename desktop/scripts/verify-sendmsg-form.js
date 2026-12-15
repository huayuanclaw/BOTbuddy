'use strict'
// 守卫：群管理「发消息」表单的显示不能突兀。
//
// 实测现象（2026-11-06 13:31）：截图里「事件 msg_id（留空＝主动消息，每日限 4 条）」
//   被逐字压成 6~7 行竖排；旁边 <input> 是浏览器默认白框，「发送」是灰色默认小方块，
//   与纸语米色卡片完全脱节。
// 根因：global.css 的 .field label 固定 64px 且不管换行，长说明被塞进去；
//   而通用控件皮肤只匹配 .input（class），裸 <input> / 裸 <button> 吃不到。
// 修法：短标签 + 独立 .gsm-help 说明行 + .gsm-row 网格 + 主按钮；
//   全局把文本类裸 input 纳入同一套皮肤（checkbox/radio 等仍排除）。
// 跑法：cd E:/Desktop/BOTbuddy && node desktop/scripts/verify-sendmsg-form.js

const fs = require('fs')
const path = require('path')
const vm = require('vm')

const DESKTOP = path.join(__dirname, '..')
const ROOT = path.join(DESKTOP, '..')
const R = p => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')

const pageRaw = R('desktop/src/pages/group/Group.page.tsx')
const cssRaw = R('desktop/src/pages/group/group.css')
const globalRaw = R('desktop/src/global.css')
const groupsRaw = R('server/src/actions/groups.js')

let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra).slice(0, 320))) }
}

// 逐字符状态机剔注释：保留字符串里的 // 与 /*（CSS 里没有字符串，但复用同一口径）
function stripComments(src) {
  let out = '', state = 'code', quote = ''
  for (let i = 0; i < src.length; i++) {
    const c = src[i], n = src[i + 1]
    if (state === 'code' && (c === '"' || c === "'" || c === '`')) { quote = c; state = 'str'; out += c; continue }
    if (state === 'str') {
      out += c
      if (c === '\\') { out += (n || ''); i++; continue }
      if (c === quote) { state = 'code'; quote = '' }
      continue
    }
    if (state === 'code' && c === '/' && n === '/') { state = 'line'; i++; continue }
    if (state === 'code' && c === '/' && n === '*') { state = 'block'; i++; continue }
    if (state === 'line') { if (c === '\n') { state = 'code'; out += c } continue }
    if (state === 'block') { if (c === '*' && n === '/') { state = 'code'; i++; out += ' ' } continue }
    out += c
  }
  return out
}

// 真解析 CSS 规则块（括号配对），而不是全文 indexOf 猜样式
function cssRules(src) {
  const clean = stripComments(src)
  const out = []
  let selector = '', body = '', depth = 0
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i]
    if (c === '{') {
      depth++
      if (depth === 1) { selector = body.trim(); body = '' }
      else body += c
      continue
    }
    if (c === '}') {
      depth--
      if (depth === 0) { out.push({ selector, body: body.trim() }); selector = ''; body = '' }
      else body += c
      continue
    }
    body += c
  }
  return out
}
function ruleOf(rules, sel) { return rules.find(r => r.selector.indexOf(sel) >= 0) || null }
// 精确匹配：选择器解析结果不含花括号，且 .gsm-row 与 .gsm-row > label 必须区分开
function exactRule(rules, sel) { return rules.find(r => r.selector.trim() === sel) || null }
function mediaBody(src, needle) {
  const at = src.indexOf(needle)
  if (at < 0) return ''
  const open = src.indexOf('{', at)
  if (open < 0) return ''
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(open + 1, i) }
  }
  return ''
}

console.log('=== 0. 提取器自证（防恒真断言）===')
const probe = 'const a = "http://x/*y*/"; // 注释里写 事件 msg_id\nlet b = 1 /* 块注释 */\nfunction f(){ return b }'
const sp = stripComments(probe)
ok('0.1 状态机剔注释：字符串里的 /* 不被误判，注释内容真被剔掉',
  sp.indexOf('注释里写') < 0 && sp.indexOf('http://x/*y*/') >= 0 && sp.indexOf('function f') >= 0)
ok('0.2 四份源码全部读到且剔注释后保有率 ≥ 60%',
  [pageRaw, cssRaw, globalRaw, groupsRaw].every(s => s.length > 500) &&
  [pageRaw, cssRaw, globalRaw, groupsRaw].every(s => stripComments(s).length >= s.length * 0.6))
const css = stripComments(cssRaw)
const glob = stripComments(globalRaw)
const page = stripComments(pageRaw)
const rules = cssRules(css)
const globalRules = cssRules(glob)
ok('0.3 CSS 规则解析提取数 > 0（先自证不是空数组）',
  rules.length >= 12 && globalRules.length >= 20, { rules: rules.length, global: globalRules.length })
const sendStart = page.indexOf("d.activeTab === 'sendmsg'")
const sendEnd = page.indexOf('</div>\n      </div>', sendStart)
const send = sendStart >= 0 ? page.slice(sendStart, sendEnd > sendStart ? sendEnd : sendStart + 3500) : ''
ok('0.4 「发消息」区块能按边界提取（不写死字符窗）',
  send.length > 700 && send.indexOf('gsm-form') >= 0 && send.indexOf('doSendGroupMessage') >= 0,
  { start: sendStart, end: sendEnd, len: send.length })
ok('0.5 关键字面量可提取到（提取数 > 0）',
  ['gsm-row', 'gsm-help', 'input:not([type])', 'group/send_message'].every(k =>
    [page, css, glob, groupsRaw].some(s => s.indexOf(k) >= 0)))

console.log('=== A. 页面结构：短标签 + 独立说明 ===')
const longLabel = '事件 msg_id（留空＝主动消息，每日限 4 条）'
ok('A1 旧的超长 label 已彻底移除（竖排根因）', page.indexOf(longLabel) < 0)
ok('A2 标签改成短文本「事件 msg_id」', send.indexOf('<label>事件 msg_id</label>') >= 0)
ok('A3 长说明独立成 .gsm-help，且仍讲清主动/被动与额度',
  send.indexOf('className="gsm-help"') >= 0 &&
  send.indexOf('每日限 4 条') >= 0 && send.indexOf('被动回复') >= 0)
ok('A4 msg_id 输入框显式带 .input（吃到统一皮肤）',
  send.indexOf('className="input" placeholder="从「进退记录 → 发言」复制"') >= 0)
ok('A5 发送按钮改成纸语主按钮 .btn，不再是裸 button',
  send.indexOf('className="btn" onClick={ctx.doSendGroupMessage}') >= 0 &&
  send.indexOf('发送群消息') >= 0 &&
  send.indexOf('<button onClick=') < 0)
ok('A6 四个表单行标签齐全且顺序正确',
  ['<label>目标群</label>', '<label>消息类型</label>', '<label>消息内容</label>', '<label>事件 msg_id</label>']
    .every(k => send.indexOf(k) >= 0) &&
  (send.match(/className="gsm-row"/g) || []).length === 4)
ok('A7 发消息区块不再使用 .field（避免再撞 64px 固定标签）', send.indexOf('className="field"') < 0)
ok('A8 结果条用统一的 .gsm-result + 语义状态色',
  send.indexOf("'gsm-result ' + (d.sendMsgResult.ok ? 'is-ok' : 'is-err')") >= 0)
ok('A9 顶部说明保留官方路径 / 真实可用 / App Secret / msg_id 来源',
  send.indexOf("POST /v2/groups/") >= 0 && send.indexOf('真实可用') >= 0 &&
  send.indexOf('App Secret') >= 0 && send.indexOf('进退记录 → 发言') >= 0)
ok('A10 页签数组仍包含 sendmsg（没把功能改丢）',
  page.indexOf("'welcome', 'approval', 'sendmsg']") >= 0 && page.indexOf("sendmsg: '发消息'") >= 0)
ok('A11 每日 4 条口径仍在（verify-group-events C9 不断裂）', page.indexOf('每日 4 条') >= 0)

console.log('=== B. 群管理 CSS：真解析规则块 ===')
const rowRule = exactRule(rules, '.gsm-row')
const labelRule = exactRule(rules, '.gsm-row > label')
const controlRule = exactRule(rules, '.gsm-control')
const inputRule = ruleOf(rules, '.gsm-row select, .gsm-row textarea, .gsm-control .input')
const actionsRule = exactRule(rules, '.gsm-actions')
ok('B1 .gsm-row 用网格且标签列 92px > 旧 64px',
  !!rowRule && /grid-template-columns:\s*92px/.test(rowRule.body) &&
  /minmax\(0,\s*1fr\)/.test(rowRule.body) && rowRule.body.indexOf('64px') < 0,
  rowRule && rowRule.body.slice(0, 160))
ok('B2 标签 white-space: nowrap（关键：绝不再逐字竖排）',
  !!labelRule && /white-space:\s*nowrap/.test(labelRule.body) && /padding-top/.test(labelRule.body))
ok('B3 控件列 min-width: 0（长 msg_id 不撑破网格）',
  !!controlRule && /min-width:\s*0/.test(controlRule.body))
ok('B4 控件宽度统一 100% 且清掉全局 margin',
  !!inputRule && /width:\s*100%/.test(inputRule.body) && /margin:\s*0/.test(inputRule.body) &&
  /box-sizing:\s*border-box/.test(inputRule.body))
const btnRule = exactRule(rules, '.gsm-actions .btn')
ok('B5 操作区有分隔线与主按钮最小宽度',
  !!actionsRule && /border-top:\s*1px solid var\(--border-soft\)/.test(actionsRule.body) &&
  !!btnRule && /min-width:\s*118px/.test(btnRule.body))
const helpRule = exactRule(rules, '.gsm-help')
ok('B6 说明文字是弱化辅助层级（小字号 + var 颜色）',
  !!helpRule && /font-size:\s*11\.5px/.test(helpRule.body) && /color:\s*var\(--text-3\)/.test(helpRule.body))
const narrow = cssRules(stripComments(mediaBody(css, '@media (max-width: 760px)')))
const narrowRow = exactRule(narrow, '.gsm-row')
ok('B7 窄屏 media 真解析出内层规则，且退化成单列（不是继续挤压）',
  narrow.length >= 2 && !!narrowRow &&
  /grid-template-columns:\s*1fr/.test(narrowRow.body),
  narrow.map(r => r.selector))
const gsmRules = rules.filter(r => r.selector.indexOf('.gsm-') >= 0)
ok('B8 .gsm-* 规则全部走纸语变量，无硬编码色值（先断言数量 > 0）',
  gsmRules.length >= 10 &&
  gsmRules.every(r => !/#[0-9a-fA-F]{3,8}\b/.test(r.body) && !/rgba?\(/.test(r.body)),
  { count: gsmRules.length })
ok('B9 结果条成功/失败用语义色变量而非写死颜色',
  !!ruleOf(rules, '.gsm-result.is-ok') && /var\(--ok-soft\)/.test(ruleOf(rules, '.gsm-result.is-ok').body) &&
  !!ruleOf(rules, '.gsm-result.is-err') && /var\(--err-soft\)/.test(ruleOf(rules, '.gsm-result.is-err').body))
const pageTabsRule = exactRule(rules, '.page-group > .tabs')
const pageTileRule = exactRule(rules, '.page-group > .tabs > .tab.gmg-tile')
const pageWideRule = exactRule(rules, '.page-group > .gmg-wide')
// 2026-11-09：按小程序 group.wxml 的 3×3 磁贴宫格改版。旧断言锁「7 页签同排不换行」，
// 现在改为更强的宫格契约：3 列 grid + 9 磁贴整除无孤钮 + 整宽群工具入口 + 纸语变量。
ok('B10 群管理改为 3 列磁贴宫格（9 项整除，无半行孤钮，不再是挤在一行的 7 页签）',
  !!pageTabsRule && /display:\s*grid/.test(pageTabsRule.body) &&
  /grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/.test(pageTabsRule.body) &&
  page.indexOf("const tabs = ['list', 'info', 'events', 'mute', 'welcome', 'approval', 'sendmsg']") >= 0 &&
  (page.match(/\{ key: '/g) || []).length >= 9 && 9 % 3 === 0)
ok('B11 磁贴走 .gmg-tile 专名 + 纸语变量，且整宽「群工具」入口独占一行',
  !!pageTileRule && /min-width:\s*0/.test(pageTileRule.body) &&
  /var\(--bg-1\)/.test(pageTileRule.body) && /var\(--border\)/.test(pageTileRule.body) &&
  !!pageWideRule && /width:\s*100%/.test(pageWideRule.body) &&
  /border:\s*1px solid var\(--accent\)/.test(pageWideRule.body) &&
  page.indexOf('className="tab gmg-wide"') >= 0)
ok('B12 宫格四态如实标注，未接入项只展开说明不调任何 action',
  ['local', 'credential', 'locked', 'missing'].every(s => page.indexOf("state: '" + s + "'") >= 0) &&
  page.indexOf('CAP_STATE_LABEL') >= 0 && page.indexOf('CAP_NOTES') >= 0 &&
  page.indexOf("if (key === 'strategy' || key === 'recall')") >= 0 &&
  page.indexOf('this.setData({ capNote: key })') >= 0 &&
  page.indexOf('桌面端未接入') >= 0)
ok('B13 窄窗口宫格退化为 2 列 / 1 列（不继续挤压）',
  mediaBody(css, '@media (max-width: 860px)').indexOf('repeat(2, minmax(0, 1fr))') >= 0 &&
  mediaBody(css, '@media (max-width: 520px)').indexOf('grid-template-columns: 1fr') >= 0)

console.log('=== C. 全局：裸 input 皮肤（同类问题系统修复）===')
const baseRule = ruleOf(globalRules, '.input, input:not([type])')
ok('C1 通用控件皮肤真包含文本类裸 input',
  !!baseRule && ['input[type="text"]', 'input[type="number"]', 'input[type="password"]',
    'select, textarea'].every(k => baseRule.selector.indexOf(k) >= 0) &&
  /background:\s*var\(--bg-2\)/.test(baseRule.body),
  baseRule && baseRule.selector.slice(0, 220))
ok('C2 皮肤补了 box-sizing，宽度 100% 不再溢出卡片',
  !!baseRule && /box-sizing:\s*border-box/.test(baseRule.body))
const focusRule = ruleOf(globalRules, '.input:focus, input:not([type]):focus')
ok('C3 focus 态同步扩展（否则裸输入框高亮缺失）',
  !!focusRule && focusRule.selector.indexOf('input[type="text"]:focus') >= 0 &&
  /var\(--accent-soft\)/.test(focusRule.body))
const checkboxRule = ruleOf(globalRules, 'input[type="checkbox"]')
ok('C4 checkbox 仍保留原生样式，且新选择器不匹配它',
  !!checkboxRule && /width:\s*auto/.test(checkboxRule.body) &&
  !!baseRule && baseRule.selector.indexOf('input[type="checkbox"]') < 0)
const fieldLabelRule = exactRule(globalRules, '.field label')
ok('C5 .field label 仍是 64px（只在本页绕开，不擅自改全局影响其它页）',
  !!fieldLabelRule && /width:\s*64px/.test(fieldLabelRule.body))
const tabActiveRule = exactRule(globalRules, '.tab.active')
const tabsRule = exactRule(globalRules, '.tabs')
ok('C6 页签皮肤未被本轮改动（沿用上一轮确认的侧栏风格）',
  !!tabActiveRule && /var\(--accent-soft\)/.test(tabActiveRule.body) &&
  !!tabsRule && /border-bottom/.test(tabsRule.body))

console.log('=== D. 功能链路不回归 ===')
ok('D1 msg_id 输入仍绑定到 onSendMsgIdInput',
  page.indexOf('onSendMsgIdInput') >= 0 && send.indexOf('onChange={ctx.onSendMsgIdInput}') >= 0)
ok('D2 发送时仍真透传 msgId（被动回复）',
  page.indexOf("msgId: String(f.msgId || '').trim()") >= 0 &&
  page.indexOf("callWithLoading('group/send_message'") >= 0)
ok('D3 后端 group/send_message 把 msgId 传给 qqClient',
  groupsRaw.indexOf("qq.sendGroupMessage(payload.groupOpenid, payload.content, payload.msgType, payload.msgId)") >= 0)
ok('D4 三种消息类型选项保留',
  ['文本消息(0)', 'Markdown(2)', '富媒体/图片(7)'].every(k => send.indexOf(k) >= 0))
ok('D5 目标群下拉仍用 groupPickerList 且带「请选择」',
  send.indexOf('d.groupPickerList.findIndex') >= 0 && send.indexOf('<option value={-1}>请选择</option>') >= 0)
// vm 真跑一次边界提取逻辑，防止「提取到空串还全绿」
const vmOut = vm.runInNewContext(
  '(function(src, key){ const i = src.indexOf(key); return i < 0 ? 0 : src.slice(i, i + 1200).length })(page, "d.activeTab === \'sendmsg\'")',
  { page })
ok('D6 vm 真跑区块提取，确认返回非空长度', vmOut > 700, vmOut)

console.log('\n=== 结果：' + pass + '/' + (pass + fail) + ' 通过，' + fail + ' 失败 ===')
if (fail) process.exitCode = 1
