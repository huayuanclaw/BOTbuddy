// 定点断言：入群欢迎 / 退群告别卡片 —— 「成员名字 + 头像 + 末尾具体时间 + 键盘按钮」（2026-09-27）。
//
// 用法：node scripts/verify-welcome-card.js
//
// 需求原文：「入群欢迎，增加新加入群成员名字，头像，最后显示加群的具体时间，
//            入群增加几个键盘按钮：帮助、签到、互动娱乐、定时订阅；退群同样要名字/头像/时间」。
//
// 为什么必须自动化（本轮排查出的 4 个真实缺口）：
//   ① 【键盘根本不发】webhook 的入群分支只在**旧集合** group_welcome 里读 keyboard；
//      v2 分支（welcomeConfigs，小程序与 QQ 菜单共用的那份）只读 welcomeMsg/welcomeImages
//      → 在小程序里配了按钮，群里一个都不会出现。
//   ② 【退群头像/时间全丢】退群分支发的是 `sendGroupMessage({content})` 纯文字 + 静默 catch：
//      头像根本没发；时间要模板自己写才有。
//   ③ 【退群文案改不动】退群只读 group_leave_prompts，而全仓**没有任何写入方**
//      → 小程序上改告别语对真实退群完全无效（改了像没改）。
//   ④ 【模板没写占位符就丢元素】模板可能是「欢迎新同学！」这种不含 {name} 的句子
//      → 卡片只剩头像、没有名字；同理不含时间占位符就永远没有时间。
//
// 本脚本的 4 类守卫：
//   A. 内容不变量：名字行/时间行「缺则补、有则尊重」的边界（三侧实现同一张用例表真跑比对）
//   B. 键盘正确性：按钮指令必须是命令库里真实存在的（否则是点了没反应的死按钮）；行宽 ≤2
//   C. 数据源/发送形态：按钮来自 v2 配置、以 markdown(msg_type=2) 发送（键盘只能挂 markdown）
//   D. 防漂移：三份同契约实现（webhook / group_services / 小程序预览）行为必须逐字一致
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const WH = path.join(ROOT, 'cloudfunctions', 'qq-bot-webhook', 'index.js')
const GS = path.join(ROOT, 'cloudfunctions', 'qq-bot-api', 'group_services.js')
const PG_JS = path.join(ROOT, 'miniprogram', 'pages', 'welcome', 'index', 'index.js')
const PG_WXML = path.join(ROOT, 'miniprogram', 'pages', 'welcome', 'index', 'index.wxml')
const PG_WXSS = path.join(ROOT, 'miniprogram', 'pages', 'welcome', 'index', 'index.wxss')
const SHARED_WXSS = path.join(ROOT, 'miniprogram', 'styles', 'group-features.wxss')
const CATALOG = path.join(ROOT, 'cloudfunctions', 'qq-bot-api', 'command_catalog.js')

let failures = 0
function check(cond, label) {
  if (cond) { console.log('  OK   ' + label); return true }
  console.log('  FAIL ' + label); failures++; return false
}
const read = (p) => fs.readFileSync(p, 'utf8')
// 防漂移断言只针对**代码**：这些文件注释里大量解释「旧写法为什么错」，不剥注释会把解释文字当成违规命中
const stripComments = (s) => s.replace(/^[ \t]*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')

// 括号配平提取（非贪婪正则会在一层嵌套后的第一个 } 处误截断）
function balanced(src, from, open, close) {
  let depth = 0
  for (let i = from; i < src.length; i++) {
    if (src[i] === open) depth++
    else if (src[i] === close) { depth--; if (depth === 0) return src.slice(from, i + 1) }
  }
  throw new Error('括号不闭合: ' + src.slice(from, from + 60))
}
// 'function foo(' / 'async function foo('
function extractFn(src, name) {
  const re = new RegExp('(?:^|\\n)[ \\t]*(?:async\\s+)?function\\s+' + name + '\\s*\\(')
  const m = re.exec(src)
  if (!m) throw new Error('未提取到函数 ' + name)
  const open = src.indexOf('{', m.index)
  return src.slice(m.index, open) + balanced(src, open, '{', '}')
}
// Page({}) 内的方法：'name(' / 'async name('
function extractMethod(src, name) {
  const re = new RegExp('(?:^|\\n)[ \\t]*(?:async\\s+)?' + name + '\\s*\\([^)]*\\)\\s*\\{')
  const m = re.exec(src)
  if (!m) throw new Error('未提取到方法 ' + name)
  const open = src.indexOf('{', m.index)
  return src.slice(m.index, open) + balanced(src, open, '{', '}')
}
// 'const NAME = [ ... ]'
function extractConstArr(src, name) {
  const re = new RegExp('const\\s+' + name + '\\s*=\\s*\\[')
  const m = re.exec(src)
  if (!m) throw new Error('未提取到常量数组 ' + name)
  return balanced(src, src.indexOf('[', m.index), '[', ']')
}
// 把提取到的源码转成可求值的函数表达式：
//   'function f(' / 'async function f('  → 原样
//   'f(' / 'async f('                    → 补 function 关键字（Page({}) 内的简写方法）
function toFnExpr(src) {
  const s = src.trim()
  if (/^(async\s+)?function\b/.test(s)) return s
  return s.replace(/^(async\s+)?/, (m, a) => (a || '') + 'function ')
}
const toFn = (src) => new Function('return (' + toFnExpr(src) + ')')()
// 提取出来的函数可能引用同模块的其它私有函数/常量（_welcomeVars → _welcomeNow、_ensureNameLine → NAME_VARS），
// 用参数注入补齐依赖，否则「提取成功但一跑就 ReferenceError」
const toFnWith = (src, deps) => new Function(...Object.keys(deps), 'return (' + toFnExpr(src) + ')')(...Object.values(deps))
const toVal = (src) => new Function('return (' + src + ')')()
// 时间戳归一：三侧各自用「云端事件时间 / 当前时间」，比对时把日期部分抹平
const norm = (s) => String(s).replace(/20\d\d[-/]\d\d[-/]\d\d[ T]?\d\d:\d\d(:\d\d)?/g, '<T>')

function main() {
  const whRaw = read(WH)
  const wh = stripComments(whRaw)
  const gsRaw = read(GS)
  const gs = stripComments(gsRaw)
  const pgRaw = read(PG_JS)
  const pg = stripComments(pgRaw)
  const wxml = read(PG_WXML)

  // ══════════════════════════════════════════════════════
  console.log('\n① 默认按钮：4 个，且指令必须真实存在（防「点了没反应的死按钮」）')
  const DEFAULTS = toVal(extractConstArr(wh, 'DEFAULT_WELCOME_BUTTONS'))
  check(Array.isArray(DEFAULTS) && DEFAULTS.length === 4, 'DEFAULT_WELCOME_BUTTONS 是 4 个按钮')
  const wantLabels = ['帮助', '签到', '互动娱乐', '定时订阅']
  for (const w of wantLabels) {
    check(DEFAULTS.some(b => String(b.label).indexOf(w) >= 0), '默认按钮含「' + w + '」')
  }
  let slots = null
  try { slots = require(CATALOG).knownSlots() } catch (e) { slots = null }
  if (slots) {
    check(slots.length > 100, '命令库 knownSlots 可用（' + slots.length + ' 条）')
    for (const b of DEFAULTS) {
      check(slots.indexOf(b.data) >= 0, '默认按钮指令「' + b.data + '」在命令库中真实存在')
    }
  } else {
    check(false, '未能加载 command_catalog.knownSlots（无法校验按钮指令有效性）')
  }

  // ══════════════════════════════════════════════════════
  console.log('\n② 跨文件同值：小程序预设 = 云端默认按钮')
  const PRESETS = toVal(extractConstArr(pg, 'BUTTON_PRESETS'))
  const KEYS = toVal(extractConstArr(pg, 'DEFAULT_BUTTON_KEYS'))
  check(PRESETS.length === 4, 'BUTTON_PRESETS 是 4 个预设')
  check(PRESETS.map(p => p.data).join('|') === DEFAULTS.map(b => b.data).join('|'),
    '预设与云端默认的指令顺序逐字一致（不一致会出现「预览有按钮、群里没有」）')
  check(PRESETS.map(p => p.label).join('|') === DEFAULTS.map(b => b.label).join('|'),
    '预设与云端默认的按钮文字逐字一致')
  check(KEYS.length === 4 && KEYS.every(k => PRESETS.some(p => p.key === k)), 'DEFAULT_BUTTON_KEYS 四个 key 都能对上预设表')

  // ══════════════════════════════════════════════════════
  console.log('\n③ 入群分支：按钮来源 / 缺失与空数组的区分 / 发送形态')
  const add = stripComments(extractFn(wh, 'handleGroupMemberAdd'))
  check(/Array\.isArray\(v2\.welcomeButtons\)\s*\?\s*v2\.welcomeButtons\s*:\s*DEFAULT_WELCOME_BUTTONS/.test(add),
    'v2 侧按「字段缺失→默认四按钮 / 显式 []→不挂键盘」取值')
  check(!/v2\.welcomeButtons\s*\|\|\s*DEFAULT_WELCOME_BUTTONS/.test(add),
    '未用 || 兜底（会把 null 与 [] 混为一谈，且意图不明）')
  check(/if \(!welcomeKeyboard\) welcomeKeyboard = _buildWelcomeButtonsKeyboard\(DEFAULT_WELCOME_BUTTONS\)/.test(add),
    '旧集合 group_welcome 未配键盘时也补默认四按钮（否则老群永远没按钮）')
  check(/keyboard: welcomeKeyboard/.test(add), '键盘真的进了发送参数（本轮核心缺口 ①）')
  check(/markdown: \{ content: mdContent \}/.test(add), '欢迎卡片以 markdown 发送（msg_type=2，键盘只能挂 markdown）')
  check(/keyboard: welcomeKeyboard\b[\s\S]{0,40}\}/.test(add), 'markdown 与 keyboard 同一条消息发出')
  check(/!\[图片 #40px #40px\]\(\$\{avatarUrl\}\)/.test(add), '头像以「图片 + 尺寸 hint」的 markdown 图片发在卡片顶部')
  check(/_kbAuditWarn\(welcomeKeyboard, 'welcome'\)/.test(add), '发送前跑键盘可读性审计（长标签截断可见化）')
  check(/sendGroupMessage\(gid, \{ content: msg \}\)/.test(add), 'markdown 被拒时降级纯文字（保证欢迎语必达）')
  check(/_log\('error', '\[WELCOME-FAIL\]/.test(add), '三层都失败 ⇒ 记 error（最终投递结果定级）')

  // ══════════════════════════════════════════════════════
  console.log('\n④ 退群分支：与小程序同源配置 + 头像 + 时间')
  const rm = stripComments(extractFn(wh, 'handleGroupMemberDecrease'))
  check(/COL_WELCOME_V2[^\n]*groupId: gid/.test(rm), '退群优先读 welcomeConfigs（与小程序欢迎页同源，缺口 ③）')
  check(/farewellMsg/.test(rm), '退群用 v2 的 farewellMsg 作模板')
  // 注意：源码里写成 `.replace(/\{name\}/g, '{nickname}')`，字面量是 `\{name\}`（带转义反斜杠），
  // 直接用 /\{name\}/ 匹配会落空 —— 这正是「断言看着对、其实永远为真/永远为假」的典型坑。
  check(/\\\{name\\\}/.test(rm) && /\{nickname\}/.test(rm), 'v2 的 {name} 被规范成 {nickname} 再填充')
  check(/farewellOff/.test(rm) && /FAREWELL-SKIP/.test(rm), '总开关/告别开关关闭时不发（原来无视开关照发）')
  check(/COL_LEAVE/.test(rm), '保留旧集合 group_leave_prompts 回退（零回归）')
  check(/_ensureTimeLine\(_ensureNameLine\(tmpl, 'nickname'\), '退群时间', 'leave_time'\)/.test(rm),
    '退群同时补「名字行 + 末尾退群时间」')
  check(/const mdContent = \(avatarUrl[\s\S]{0,120}markdown: \{ content: mdContent \}/.test(rm),
    '退群以 markdown 发送并带头像（缺口 ②：原来是纯文字、头像根本没发）')
  check(/content: msg[\s\S]{0,200}FAREWELL-FALLBACK/.test(rm), '退群 markdown 失败 → 降级纯文字')
  check(/_log\('error', '\[FAREWELL-FAIL\]/.test(rm), '退群最终未送达 ⇒ error')
  check(!/sendGroupMessage\(gid, \{ content: msg \}\) \} catch \(e\) \{\}/.test(rm),
    '退群发送不再是「一行纯文字 + 静默 catch」（原实现失败时群里什么都没有，日志也无线索）')

  // ══════════════════════════════════════════════════════
  console.log('\n⑤ 内容不变量：名字行 / 时间行「缺则补、有则尊重」（三侧真跑同一张用例表）')
  const WH_NAME = toVal(extractConstArr(wh, 'NAME_VARS'))
  const GS_NAME = toVal(extractConstArr(gs, '_WELCOME_NAME_VARS'))
  const PG_NAME = toVal(extractConstArr(pg, 'NAME_VARS'))
  const whName = toFnWith(extractFn(wh, '_ensureNameLine'), { NAME_VARS: WH_NAME })
  const whTime = toFn(extractFn(wh, '_ensureTimeLine'))
  const whFill = toFn(extractFn(wh, '_fillTpl'))
  const gsName = toFnWith(extractFn(gs, '_welcomeEnsureNameLine'), { _WELCOME_NAME_VARS: GS_NAME })
  const gsTime = toFn(extractFn(gs, '_welcomeEnsureTimeLine'))
  const gsFill = toFn(extractFn(gs, '_welcomeFillTpl'))
  const gsNow = toFn(extractFn(gs, '_welcomeNow'))
  const gsVars = toFnWith(extractFn(gs, '_welcomeVars'), { _welcomeNow: gsNow })
  const pgName = toFnWith(extractFn(pg, 'ensureNameLine'), { NAME_VARS: PG_NAME })
  const pgTime = toFn(extractFn(pg, 'ensureTimeLine'))
  const pgFill = toFn(extractFn(pg, 'fillTpl'))

  check(WH_NAME.join('|') === GS_NAME.join('|') && WH_NAME.join('|') === PG_NAME.join('|'),
    '三侧的「昵称占位符集合」一致：' + WH_NAME.join('/'))

  // 用例表：覆盖「有占位符 / 无占位符 / 只有时间 / 只有名字 / 空模板」五类边界
  const CASES = [
    { t: '🎉 欢迎 @{name} 加入本群！\n请遵守群规，玩得开心~', nameLine: false, timeLine: true },
    { t: '欢迎新同学！', nameLine: true, timeLine: true },
    { t: '【入群通知】\n{name} 来了\n{join_time}', nameLine: false, timeLine: false },
    { t: '新成员：{member}', nameLine: false, timeLine: true },
    { t: '请于 {event_time} 前报到', nameLine: true, timeLine: false },
    { t: '', nameLine: true, timeLine: true }
  ]
  const VARS = {
    name: '张三', nickname: '张三', member: '张三',
    group: '测试群', group_name: '测试群',
    join_time: '2026-09-27 13:20:11', leave_time: '2026-09-27 13:20:11',
    event_time: '2026-09-27 13:20:11', time: '2026-09-27 13:20:11',
    member_count: '88', operator: ''
  }
  const gsV = gsVars('张三', '', { groupName: '测试群', memberCount: 88 })
  for (const c of CASES) {
    const tag = JSON.stringify(c.t).slice(0, 26)
    const whOut = whFill(whTime(whName(c.t, 'nickname'), '入群时间', 'join_time'), VARS)
    const gsOut = gsFill(gsTime(gsName(c.t, 'name'), '入群时间', 'join_time'), gsV)
    const pgOut = pgFill(pgTime(pgName(c.t, 'name'), '入群时间', 'join_time'), VARS)
    check(norm(whOut) === norm(gsOut), 'webhook 与 group_services 输出一致 ' + tag + ' → ' + JSON.stringify(norm(whOut)))
    check(norm(whOut) === norm(pgOut), 'webhook 与小程序预览输出一致 ' + tag)
    check(/\*\*张三\*\*/.test(whOut) === !!c.nameLine, '名字行补/不补符合预期 ' + tag)
    check(/🕐 入群时间：/.test(whOut) === !!c.timeLine, '时间行补/不补符合预期 ' + tag)
    if (c.nameLine) check(whOut.indexOf('**张三**') < whOut.replace('**张三**', '').length, '补的名字行在开头（不在末尾） ' + tag)
    if (c.timeLine) check(whOut.trim().split('\n').pop().indexOf('🕐') === 0, '补的时间行确实在最后一行 ' + tag)
  }
  check(/\{\w+\}/.test(whFill('{notexist}', VARS)) === false, '未识别占位符被清空（不会把花括号发到群里）')
  check(typeof gsNow() === 'string' && gsNow().length > 10, 'group_services 的时间格式可读：' + gsNow())

  // ══════════════════════════════════════════════════════
  console.log('\n⑥ 键盘结构：两侧 builder 逐字一致 + 结构合法 + 行宽 ≤2')
  const whKb = toFn(extractFn(wh, '_buildWelcomeButtonsKeyboard'))
  const pgKb = toFn(extractMethod(pg, '_buildButtonsKeyboard'))
  const BTNS = DEFAULTS.map(b => ({ label: b.label, data: b.data }))
  const kbA = whKb(BTNS)
  const kbB = pgKb.call({}, BTNS)
  check(JSON.stringify(kbA) === JSON.stringify(kbB),
    'webhook 与小程序「发送欢迎到群」构造的键盘 JSON 逐字一致')
  check(kbA && kbA.content && Array.isArray(kbA.content.rows), '键盘结构 = {content:{rows}}（QQ 官方唯一认的形状）')
  check(kbA.content.rows.length === 2, '4 个按钮 = 2 行')
  check(kbA.content.rows.every(r => r.buttons.length <= 2), '每行 ≤2 个（QQ 单行超 3 个会被静默压缩成同名按钮）')
  const flat = kbA.content.rows.reduce((a, r) => a.concat(r.buttons), [])
  check(flat.length === 4, '按钮总数 4')
  check(flat.every(b => b.action.type === 2 && b.action.permission.type === 2),
    '全部是指令按钮 type=2 / permission=2（点击即执行，非跳转）')
  check(flat.every(b => b.action.enter === true && b.action.reply === false), 'enter=true 且 reply=false（与主菜单按钮一致）')
  check(flat.every(b => b.render_data.style === 1), 'render_data.style=1（蓝色主按钮，与主菜单观感一致）')
  check(flat.map(b => b.action.data).join('|') === DEFAULTS.map(b => b.data).join('|'), '按钮指令顺序与配置一致')
  check(flat.every(b => b.render_data.label === b.render_data.visited_label), 'label 与 visited_label 一致')
  check(whKb([]) === null, '空数组 ⇒ 不发键盘（就是「用户全部取消勾选」的语义）')
  check(whKb(null) === null && whKb(undefined) === null, 'null/undefined ⇒ 不发键盘（不抛异常）')
  const half = whKb([{ label: '只有标签' }, { label: '好的', data: '帮助' }])
  check(half && half.content.rows.length === 1 && half.content.rows[0].buttons.length === 1,
    '半成品按钮（有标签没指令）被丢弃，不发死按钮')
  const many = whKb(new Array(12).fill(0).map((_, i) => ({ label: 'B' + i, data: 'x' + i })))
  check(many.content.rows.length === 5, '12 个按钮被截到 5 行上限（QQ 只渲染 5 行）')
  check(JSON.stringify(whKb(BTNS)) === JSON.stringify(kbA), '同输入同输出（无随机 id 漂移）')

  // ══════════════════════════════════════════════════════
  console.log('\n⑦ 小程序页面：按钮配置 / 预览 / 测试发送')
  const upd = stripComments(extractMethod(pg, 'updatePreview'))
  check(/ensureNameLine\(/.test(upd) && /ensureTimeLine\(/.test(upd), '实时预览同时套用名字行与时间行规则')
  check(/previewTimeAppended:/.test(upd), '预览能提示「时间行是自动补的」')
  const load = stripComments(extractMethod(pg, 'loadConfig'))
  check(/if \(!Array\.isArray\(cfg\.welcomeButtons\)\) cfg\.welcomeButtons = this\._presetButtons\(DEFAULT_BUTTON_KEYS\)/.test(load),
    'loadConfig：字段缺失 → 默认勾选四预设（与云端同语义）')
  check(/Array\.isArray\(cfg\.welcomeButtons\)\)|Array\.isArray\(cfg\.welcomeButtons\)/.test(load), 'loadConfig 用 Array.isArray 判缺失，不用 ||（空数组是有效值）')
  const sw = stripComments(extractMethod(pg, 'sendWelcome'))
  check(/markdown: \{ content:/.test(sw), '测试发送用 markdown（与真实入群同形态）')
  check(/opts\.keyboard = keyboard/.test(sw), '测试发送带键盘')
  check(!/sendGroupMsg\(\{ groupOpenid: groupId, content: msg \}\)/.test(sw), '测试发送不再用纯 content（那种形态挂不上键盘）')
  const sf = stripComments(extractMethod(pg, 'sendFarewell'))
  check(/markdown: \{ content:/.test(sf), '告别测试发送也用 markdown（含头像）')
  const save = stripComments(extractMethod(pg, 'saveConfig'))
  check(/delete cfg\._id/.test(save) && /delete cfg\._openid/.test(save),
    'saveConfig 摘掉 _id/_openid（整档回写会被云库拒绝，静默失败会让人以为「保存成功」）')
  check(/wx\.hideLoading\(\)\s*\n\s*wx\.showToast\(/.test(sw),
    '先关 loading 再 showToast（两个全局组件会互顶，否则成功提示看不见）')
  const prev = stripComments(extractMethod(pg, 'previewWelcome'))
  check(/groupName: this\.data\.groupNameClean/.test(prev), '预览把「干净的群名」传给云端填 {group_name}（不带「(120人)」后缀）')
  check(/_pickTestAvatar\('welcome'\)/.test(prev), '预览/发送取最近入群成员头像占位（真实事件里是本人头像）')

  // ══════════════════════════════════════════════════════
  console.log('\n⑧ wxml / wxss 契约')
  check(/bindtap="toggleBtn"/.test(wxml), 'wxml 有预设按钮点选入口')
  check(/catchtap="removeBtn"/.test(wxml), 'wxml 有移除按钮（catchtap，不冒泡开到弹层）')
  check(/bindtap="addCustomBtn"/.test(wxml), 'wxml 有自定义按钮添加入口')
  check(/wx:for="\{\{btnPresets\}\}"/.test(wxml), 'wxml 遍历 btnPresets 渲染勾选态')
  check(/wx:for="\{\{config\.welcomeButtons\}\}"/.test(wxml), 'wxml 直接用 config.welcomeButtons 渲染已选/预览（单一数据源）')
  check(/wx:for="\{\{msgButtons\}\}"/.test(wxml), '预览弹窗展示按钮')
  check(/src="\{\{msgAvatar\}\}"/.test(wxml), '预览弹窗展示头像')
  check(/previewTimeAppended/.test(wxml), '预览区展示「时间行为自动补」的说明')

  // wxml 里绑定的方法必须在 js 中真实存在（这类漏写会「点了没反应」且编译不报错）
  const bound = new Set()
  for (const m of wxml.matchAll(/\b(?:bind|catch)[a-zA-Z]*\s*=\s*"([^"{}]+)"/g)) bound.add(m[1])
  const missing = []
  for (const n of bound) {
    if (!new RegExp('(?:^|\\n)[ \\t]*(?:async\\s+)?' + n + '\\s*\\(').test(pgRaw)) missing.push(n)
  }
  check(missing.length === 0, 'wxml 里 ' + bound.size + ' 个事件绑定在 js 中都有实现' + (missing.length ? '（缺：' + missing.join(',') + '）' : ''))

  // 新增类必须在 wxss 里有定义（曾出现 wxml 引用 .hint/.text-muted 却全仓无定义 → 样式静默失效）
  const wxss = read(PG_WXSS) + '\n' + read(SHARED_WXSS)
  const NEW_CLASSES = [
    'btn-preset-grid', 'btn-preset-body', 'btn-preset-label', 'btn-preset-cmd', 'btn-preset-check',
    'btn-chosen-title', 'btn-chosen-item', 'btn-chosen-label', 'btn-chosen-cmd', 'btn-chosen-del',
    'btn-custom-row', 'btn-custom-in',
    'preview-card', 'preview-card-head', 'preview-avatar', 'preview-card-name',
    'preview-card-name-main', 'preview-card-name-sub', 'preview-note',
    'preview-kb', 'preview-kb-btn', 'preview-kb-none',
    'msg-mock', 'msg-avatar', 'msg-tip', 'hint'
  ]
  const undef = NEW_CLASSES.filter(c => {
    const used = new RegExp('class="[^"]*\\b' + c + '\\b').test(wxml)
    if (!used) return false
    return !new RegExp('\\.' + c + '\\s*[,{]').test(wxss)
  })
  check(undef.length === 0, 'wxml 用到的新增类都在 wxss 有定义' + (undef.length ? '（缺：' + undef.join(',') + '）' : ''))
  check(/^\.hint\s*\{/m.test(read(SHARED_WXSS)), '.hint 定义在共享表里（announcement/subscribe/welcome 等页一直引用但从未定义）')

  console.log('\n========================================')
  console.log(failures === 0 ? '全部断言通过 ✅' : failures + ' 条断言失败 ❌')
  console.log('========================================')
  process.exit(failures === 0 ? 0 : 1)
}

main()
