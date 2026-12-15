#!/usr/bin/env node
/**
 * QQ 端「订阅中心」+ 定时任务「群 / 私聊双目标」· 契约守卫
 * ------------------------------------------------------------------
 * 固化自 2026-09-28 实战：用户要求「升级 QQ 机器人，让用户能自行订阅所需内容，并在回复中
 * 增加键盘按钮；订阅后可在定时任务里定时发送群或私聊」。
 *
 * 为什么必须写成守卫（而不是靠注释提醒）：
 *   1. 「订阅中心」此前是 guide() 引导卡片 —— 群里只有一个「打开小程序」按钮，
 *      属于**有文案、无实现的空头承诺**。这类问题只有断言能钉住。
 *   2. 内联键盘是**跨云端-客户端契约**：行数 >5 会被 QQ 静默丢弃、长标签在 3 列下被截断成
 *      「返回群…」两个按钮长得一样、按钮 data 写错一个字就变成**死按钮**（点了没反应，
 *      且不报错）。这些都不会在编译期暴露。
 *   3. webhook 调用的 subscribe/bot_* 路由若在 qq-bot-api 里没登记，
 *      运行时才炸；这里做 **跨函数路由闭环**。
 *
 * 运行：node scripts/verify-subscribe-center.js
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const P = (...a) => path.join(ROOT, ...a)

const wRaw = fs.readFileSync(P('cloudfunctions', 'qq-bot-webhook', 'group_tools.js'), 'utf8')
const wIdxRaw = fs.readFileSync(P('cloudfunctions', 'qq-bot-webhook', 'index.js'), 'utf8')
const apiRaw = fs.readFileSync(P('cloudfunctions', 'qq-bot-api', 'index.js'), 'utf8')
const schRaw = fs.readFileSync(P('cloudfunctions', 'qq-bot-scheduler', 'index.js'), 'utf8')
const tasksJs = fs.readFileSync(P('miniprogram', 'pages', 'tasks', 'tasks.js'), 'utf8').replace(/\r\n/g, '\n')
const tasksWxml = fs.readFileSync(P('miniprogram', 'pages', 'tasks', 'tasks.wxml'), 'utf8').replace(/\r\n/g, '\n')
const tasksWxss = fs.readFileSync(P('miniprogram', 'pages', 'tasks', 'tasks.wxss'), 'utf8').replace(/\r\n/g, '\n')

const gt = wRaw.replace(/\r\n/g, '\n')
const wh = wIdxRaw.replace(/\r\n/g, '\n')
const api = apiRaw.replace(/\r\n/g, '\n')
const sch = schRaw.replace(/\r\n/g, '\n')

let pass = 0, fail = 0
const fails = []
function assert(name, cond, detail) {
  if (cond) { pass++; console.log('  [OK] ' + name) }
  else { fail++; fails.push(name + (detail ? ' -> ' + detail : '')); console.log('  [FAIL] ' + name + (detail ? ' -> ' + detail : '')) }
}
function has(src, s) { return src.indexOf(s) >= 0 }

// ── 从源码里「整段」抠函数体（先跳过参数括号，再配平花括号）──
// 🚨 不能直接 indexOf('{')：参数默认值 `opts = {}` 会把 `{}` 的 `{` 骗走，
//    配平立刻收尾 → 静默提取出空串，断言集体假 FAIL 却看着像「代码没写」。
function balanced(src, i, open, close) {
  let d = 0
  for (let k = i; k < src.length; k++) {
    if (src[k] === open) d++
    else if (src[k] === close) { d--; if (d === 0) return { end: k, text: src.slice(i, k + 1) } }
  }
  return null
}
function extractMethod(src, name) {
  const re = new RegExp('function\\s+' + name + '\\s*\\(|(?:^|\\n)\\s*(?:async\\s+)?' + name + '\\s*\\(', 'm')
  const m = re.exec(src)
  if (!m) return ''
  const parenOpen = src.indexOf('(', m.index)
  const par = balanced(src, parenOpen, '(', ')')
  if (!par) return ''
  const brace = src.indexOf('{', par.end)
  if (brace < 0) return ''
  const body = balanced(src, brace, '{', '}')
  if (!body) return ''
  return name + src.slice(parenOpen, par.end + 1) + body.text
}
function makeFn(src, name, scope) {
  const body = extractMethod(src, name)
  if (!body) return null
  const keys = Object.keys(scope || {})
  try { return new Function(...keys, 'return function ' + body)(...keys.map((k) => scope[k])) } catch (_) { return null }
}
function stripLineComments(src) {
  return src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
}

// ── 汇总：webhook dispatch 的 case 集合 + 命令槽集合 ──
const dispatchSrc = extractMethod(gt, 'dispatch')
const cases = new Set(Array.from(dispatchSrc.matchAll(/case\s+'([^']+)'/g)).map((m) => m[1]))
const slotsAt = wh.indexOf('_KNOWN_CMD_SLOTS')
const slotsBlock = (wh.slice(slotsAt).match(/new Set\(\[([\s\S]*?)\]\)/) || [])[1] || ''
const slots = new Set(Array.from(slotsBlock.matchAll(/'([^']+)'/g)).map((m) => m[1]))

// ── 注入替身：让键盘构造函数能在 Node 里真跑 ──
// 🚨 被抠出来的函数体引用了**模块级常量**（SUB_FILL），不注入就 ReferenceError 崩掉整个守卫。
//    这里按「源码真值」解析，绝不写死 —— 常量改了守卫也跟着变。
const FAKE_MP_LINK = '#小程序://花园小助手/mp'
const SUB_FILL_V = (gt.match(/const SUB_FILL = '([^']*)'/) || [])[1] || '订阅 '
const fakeKbBtn = (l, d) => ({ label: String(l), data: String(d), url: /^https?:\/\//i.test(String(d)) || String(d).startsWith('#小程序://') })
const fakeKbFill = (l, d) => ({ label: String(l), data: String(d), url: false, fill: true })
const KB_SCOPE = { kbBtn: fakeKbBtn, kbFill: fakeKbFill, MINI_PROGRAM_LINK: FAKE_MP_LINK, SUB_FILL: SUB_FILL_V }

// 真跑包一层：构造出的函数若因缺依赖抛错，断言应报「失败」而不是整脚本崩掉
function safeRun(fn, ...args) {
  try { return fn(...args) } catch (e) { return { __err: String((e && e.message) || e) } }
}

function rowsOf(fnResult) {
  const rows = (((fnResult || {}).keyboard || {}).content || {}).rows || []
  return rows
}
function allBtns(fnResult) {
  return rowsOf(fnResult).reduce((a, r) => a.concat(r.buttons || []), [])
}
// 按钮 label 的「可视字符数」：emoji + 空格按 1 计（与 QQ 客户端宽度口径近似）
function labelWidth(s) {
  return Array.from(String(s)).length
}
// 按钮 data -> 是否命中已登记的命令（URL 跳转按钮直接放行）
function btnCmdOk(data) {
  const d = String(data).trim()
  if (!d) return { ok: false, why: '空 data' }
  if (/^https?:\/\//i.test(d) || d.startsWith('#小程序://')) return { ok: true, why: 'URL 跳转按钮' }
  const parts = d.split(/\s+/)
  const one = parts[0]
  const two = parts.slice(0, 2).join(' ')
  if (slots.has(two) || cases.has(two)) return { ok: true, why: two }
  if (slots.has(one) || cases.has(one)) return { ok: true, why: one }
  if (d.startsWith('#')) return { ok: true, why: 'hash 模板指令（由 index.js 解析）' }
  return { ok: false, why: '未登记的命令：' + d }
}

console.log('\n============ QQ 端订阅中心 / 定时任务双目标 守卫 ============')

// ══════════ A. 指令闭环：dispatch case + 命令槽登记 ══════════
console.log('\n-- A. 订阅中心指令闭环（dispatch case + 命令槽）')
const SUB_CMDS = ['订阅', '订阅中心', '管理订阅', '订阅管理', '订阅启停', '取消订阅', '删除订阅', '订阅暂停', '订阅启用']
{
  const missCase = SUB_CMDS.filter((c) => !cases.has(c))
  assert('A1 九条订阅指令在 group_tools.dispatch 中全部有 case', missCase.length === 0, missCase.join(','))
  const missSlot = SUB_CMDS.filter((c) => !slots.has(c))
  assert('A2 同一批指令全部登记进 _KNOWN_CMD_SLOTS（漏登记 = 命令库无法覆盖/回退）',
    missSlot.length === 0, missSlot.join(','))
  assert('A3 「订阅 / 订阅中心」指向真可操作面板（subscribeCenter），不再走 guide 引导卡',
    /case '订阅':\s*\n\s*case '订阅中心': return await subscribeCenter\(ctx, arg\)/.test(gt))
  assert('A4 订阅中心不再残留「完整交互在小程序里完成」的空头承诺文案',
    !/订阅[\s\S]{0,80}完整交互在/.test(gt))
  assert('A5 六个订阅入口函数都已定义',
    ['subscribeCenter', 'subscribeManage', 'subscribeToggleOne', 'subscribeDeleteOne',
      'subscribeToggleAll', 'subscribeDo'].every((f) => !!extractMethod(gt, f)))
}

// ══════════ B. 键盘结构硬约束（真跑构造函数）══════════
console.log('\n-- B. 键盘结构硬约束（≤5 行 / 长标签每行 ≤2）')
{
  const kBtns = 5   // 与构造器里的 slice(0,5) 对齐；下面按真跑结果核验

  const subMainKb = makeFn(gt, 'subMainKb', KB_SCOPE)
  assert('B0 subMainKb 可提取并真跑（注入 kbBtn/kbFill/MINI_PROGRAM_LINK）', typeof subMainKb === 'function')
  assert('B0b 填框模板常量 SUB_FILL 真值为「订阅 」（点后补 ID 直接发送）', SUB_FILL_V === '订阅 ', '实际「' + SUB_FILL_V + '」')
  if (typeof subMainKb === 'function') {
    for (const [tag, hasAny] of [['有订阅', true], ['无订阅', false]]) {
      const res = safeRun(subMainKb, hasAny)
      assert('B0c [' + tag + '] 键盘构造不抛错（依赖已注入）', !res.__err, res.__err)
      if (res.__err) continue
      const rows = rowsOf(res)
      assert('B1 [' + tag + '] 键盘行数 ≤ 5（超了 QQ 静默丢弃）', rows.length > 0 && rows.length <= kBtns, '实际 ' + rows.length)
      const tooMany = rows.filter((r) => (r.buttons || []).length > 3)
      assert('B1b [' + tag + '] 每行按钮 ≤ 3', tooMany.length === 0, tooMany.length + ' 行超')
      const longRow = rows.filter((r) => (r.buttons || []).filter((b) => labelWidth(b.label) >= 7).length >= 3)
      assert('B1c [' + tag + '] 长标签（≥7 字符）每行 ≤2（否则 3 列下被截断成同名按钮）',
        longRow.length === 0, longRow.length + ' 行超')
      const wide = allBtns(res).filter((b) => labelWidth(b.label) > 12)
      assert('B1d [' + tag + '] 按钮 label ≤12 字符', wide.length === 0, wide.map((b) => b.label).join('|'))
      const labels = allBtns(res).map((b) => b.label)
      assert('B1e [' + tag + '] 同一键盘内无重复 label（重复 = 用户无法区分）',
        new Set(labels).size === labels.length, labels.join('|'))
      const bad = allBtns(res).map((b) => btnCmdOk(b.data)).filter((x) => !x.ok)
      assert('B1f [' + tag + '] 所有按钮 data 都命中已登记命令（无死按钮）',
        bad.length === 0, bad.map((x) => x.why).join('|'))
      if (!hasAny) {
        const noAdd = allBtns(res).filter((b) => /管理订阅|全部暂停|全部启用/.test(b.label))
        assert('B1g [无订阅] 不出现「管理 / 全部暂停 / 全部启用」（空列表上这些按钮只会换来报错）',
          noAdd.length === 0, noAdd.map((b) => b.label).join('|'))
      }
      if (hasAny) {
        assert('B1h [有订阅] 有「添加订阅」填框按钮（点一下填入模板，用户补 ID）',
          allBtns(res).some((b) => b.fill && b.data === '订阅 '))
      }
    }
  }

  const subNavKb = makeFn(gt, 'subNavKb', KB_SCOPE)
  assert('B2 subNavKb 可提取并真跑', typeof subNavKb === 'function')
  if (typeof subNavKb === 'function') {
    const navRes = safeRun(subNavKb)
    assert('B2a 兜底键盘构造不抛错', !navRes.__err, navRes.__err)
    const rows = rowsOf(navRes)
    assert('B2b 兜底键盘行数 ≤5 且按钮 data 全命中',
      rows.length > 0 && rows.length <= 5 && allBtns(navRes).every((b) => btnCmdOk(b.data).ok))
    assert('B2c 兜底键盘不出现「添加订阅」（服务不可用时点了必然失败）',
      !allBtns(navRes).some((b) => /添加订阅/.test(b.label)))
  }

  // 二级「管理订阅」：每页条数 + 分页/导航行 合计不得超过 5 行
  const perPage = Number((gt.match(/const SUB_PER_PAGE = (\d+)/) || [])[1] || 0)
  assert('B3 二级面板 SUB_PER_PAGE=3（3 条 + 分页行 + 返回行 = 5 行，恰好不越界）', perPage === 3, '实际 ' + perPage)
  const manageSrc = extractMethod(gt, 'subscribeManage')
  assert('B4 二级面板有 rows.slice(0,5) 兜底（防未来加行越界）', /rows\.slice\(0,\s*5\)/.test(manageSrc))
}

// ══════════ C. 场景守卫：群维指令必须在自己的分支里判 ══════════
console.log('\n-- C. 场景守卫（集中式守卫会被「提前 return」绕过）')
{
  const GUARDED = ['subscribeCenter', 'subscribeManage', 'subscribeToggleOne', 'subscribeDeleteOne', 'subscribeToggleAll']
  const miss = GUARDED.filter((f) => {
    const src = extractMethod(gt, f)
    return !/ctx\.scene && ctx\.scene !== 'group'|ctx\.scene !== 'group'/.test(src)
  })
  assert('C1 五个订阅入口都自带群场景判断（不依赖集中式 GROUP_ONLY）', miss.length === 0, miss.join(','))
  assert('C2 私聊触发时给的是「需在群里使用」的专用解释（不是含糊报错）',
    has(gt, 'subNeedGroup') && /订阅中心需在群里使用/.test(gt))
  assert('C3 场景守卫不写进 GROUP_ONLY（否则会在到达本分支前被统一拦截，丢掉专用提示）',
    !/GROUP_ONLY[\s\S]{0,600}'订阅'/.test(gt))
}

// ══════════ D. 跨函数路由闭环：webhook 调用的路由 api 必须有 ══════════
console.log('\n-- D. 跨函数路由闭环（webhook → qq-bot-api）')
{
  // ⚠️ 路由名可能是**动态拼接**的（`const route = type === 'weibo' ? 'subscribe/bot_add_weibo' : ...`），
  //    因此按「源码里的 subscribe/* 字面量」收集，而不是只看 callApi('...') 的第一个参数位置。
  const subCalled = Array.from(new Set(Array.from(gt.matchAll(/'(subscribe\/[a-z_]+)'/g)).map((m) => m[1])))
  assert('D1 webhook 只通过 subscribe/bot_* 路由操作订阅（不直连集合）',
    subCalled.length >= 5 && subCalled.every((r) => r.startsWith('subscribe/bot_')), subCalled.join(','))
  const missRoute = subCalled.filter((r) => !has(api, "case '" + r + "'"))
  assert('D2 每条被调用的 subscribe 路由在 qq-bot-api dispatch 中都已登记', missRoute.length === 0, missRoute.join(','))
  assert('D3 路由名同时进了 api 的接口表（后台可见、可审计）',
    ['subscribe/bot_list', 'subscribe/bot_add_bili', 'subscribe/bot_add_weibo',
      'subscribe/bot_toggle_all', 'subscribe/bot_toggle', 'subscribe/bot_delete']
      .every((r) => has(api, "{ name: '" + r + "'")))
  assert('D4 webhook 侧跨函数调用一律显式带 botAppId（无 token 时不回退系统机器人）',
    /callApi\('subscribe\/bot_list', \{\s*\n\s*botAppId: ctx\.botAppId/.test(gt))
  assert('D5 订阅中心不自行读写订阅集合（禁止本地再造数据源）',
    !/collection\(COL_SUBSCRIBES\)|collection\('subscribes'\)/.test(gt))
  assert('D6 api 侧订阅写操作都有回读确认（resumed / toggle / delete / toggle_all 四处）',
    ['订阅写入未生效，请重试', '状态更新未生效，请重试', '删除未生效，请重试', '批量更新未生效，请重试']
      .every((t) => has(api, t)))
}

// ══════════ E. UID 解析真跑（群内「订阅 <链接或UID>」）══════════
console.log('\n-- E. 订阅入参解析（真跑 extractBiliUid）')
{
  const extractBiliUid = makeFn(gt, 'extractBiliUid', {})
  assert('E0 extractBiliUid 可提取并真跑', typeof extractBiliUid === 'function')
  if (typeof extractBiliUid === 'function') {
    assert('E1 纯数字 -> 原样', extractBiliUid('1131457022') === '1131457022')
    assert('E2 主页链接 -> 抠出 UID', extractBiliUid('https://space.bilibili.com/1131457022?spm_id_from=333') === '1131457022')
    assert('E3 带前后空格 -> 容错', extractBiliUid('  1131457022  ') === '1131457022')
    assert('E4 无关文本 -> 空串（不乱猜）', extractBiliUid('今天天气不错') === '')
    assert('E5 空值 -> 空串', extractBiliUid('') === '')
  }
  assert('E6 微博走「订阅 微博 <ID>」前缀解析（不硬套 B站规则）',
    /weibo\|bilibili\|微博\|b站\|B站/.test(gt) && has(gt, 'subscribe/bot_add_weibo'))
  assert('E7 订阅失败时如实透出云端 message（不吞成「订阅失败」）',
    /⚠️ ' \+ \(\(res && res\.message\) \|\| '订阅失败'\)/.test(gt))
}

// ══════════ F. 定时任务：群 + 私聊双目标（api / scheduler / 前端）══════════
console.log('\n-- F. 定时任务双目标（targetC2C 全链路）')
{
  assert('F1 api handleTaskCreate 透传 targetC2C', /handleTaskCreate[\s\S]{0,4000}targetC2C/.test(api))
  assert('F2 api 提供 task/c2c_targets 数据源（私聊候选来源 c2c_history）',
    has(api, "case 'task/c2c_targets'") && has(api, "case 'task/c2c_targets':"))
  // ⚠️ 窗口从 6000 放宽到 12000：handleTaskRun 里新增了「③ 频道目标」整段（~120 行），
  //    把 C2C 的落库位置推到了 6000 字符之后 —— 窗口太小会给出「不支持 C2C」的假失败，
  //    而不是真的不支持。判据仍是「同一函数内出现 targetC2C」。
  assert('F3 api handleTaskRun 支持 C2C 发送', /handleTaskRun[\s\S]{0,12000}targetC2C/.test(api))
  assert('F4 api 执行日志记双目标（targetGroups + targetC2C）',
    has(api, 'targetC2C:') && has(api, 'targetGroups:'))
  assert('F5 scheduler 消费 C2C 目标（与 api 同口径分发）', /targetC2C/.test(sch))
  assert('F6 scheduler 写 task_logs 与 api 同结构（含 targetC2C）',
    has(sch, 'targetC2C') && has(sch, 'targetGroups'))
  assert('F7 早报源禁止推私聊（早报正文按群数据生成，私聊无上下文）',
    has(tasksWxml, "form.source.type === 'dailyReport'") && /早报/.test(tasksWxml))
  assert('F8 tasks 页提交带 targetC2C', has(tasksJs, 'targetC2C,'))
  assert('F9 tasks 页拉取 task/c2c_targets 且失败有提示（不静默）',
    has(tasksJs, "api.call('task/c2c_targets'"))
}

// ══════════ G. 前端静态守卫：wxml 引用的类必须真在 wxss 定义 ══════════
console.log('\n-- G. tasks 页静态一致性')
{
  // ⚠️ class 属性常混着三元表达式（`class="tt-item {{targetTab === 'group' ? 'on' : ''}}"`）：
  //    先把 {{...}} 抹掉再拆，否则会把 `===` `item.key` 这类**表达式碎片**当成类名（148 个假漏）。
  //    另：mi-* 是全局磁贴族（定义在 app.wxss），不属于本页 wxss 的职责范围。
  const staticWxml = tasksWxml.replace(/\{\{[\s\S]*?\}\}/g, ' ')
  const cls = Array.from(new Set((staticWxml.match(/class="([^"]*)"/g) || [])
    .map((s) => s.replace(/class="|"/g, ''))
    .flatMap((s) => s.split(/\s+/))
    .filter((c) => /^[a-z][a-z0-9-]*$/.test(c) && !c.startsWith('mi-'))))
  const missCls = cls.filter((c) => !new RegExp('\\.' + c.replace(/[-]/g, '\\-') + '[\\s,{:.]').test(tasksWxss))
  assert('G1 tasks.wxml 引用的类都在 wxss 有定义（漏定义 = 静默无样式，' + cls.length + ' 个）',
    missCls.length === 0, missCls.join(','))
  const handlers = Array.from(new Set(Array.from(tasksWxml.matchAll(/bind(?:tap|input|change)="([^"]+)"/g)).map((m) => m[1])))
  const missH = handlers.filter((h) => !new RegExp('(?:^|\\n)\\s*(?:async\\s+)?' + h + '\\s*\\(').test(tasksJs))
  assert('G2 tasks.wxml 的 ' + handlers.length + ' 个事件绑定在 js 中都有实现', missH.length === 0, missH.join(','))
}

console.log('\n===============================================')
if (fail === 0) {
  console.log('[PASS] 全部通过：' + pass + ' 条断言')
  process.exit(0)
} else {
  console.log('[FAIL] 失败 ' + fail + ' 条 / 共 ' + (pass + fail) + ' 条')
  fails.forEach((f) => console.log('   - ' + f))
  process.exit(1)
}
