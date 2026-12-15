/**
 * verify-daily-entry-unify.js
 * ─────────────────────────────────────────────────────────────
 * 守卫目标：P1 统一「每日早报」入口（2026-10-20，走查报告 P1 项）。
 *
 * 背景：「每日早报定制」原有三套入口、两个目标——
 *   ① 订阅中心 pages/subscribe/index 的 navigateToDaily 跳 /pages/tasks/tasks
 *      （早期早报是 tasks 里的一种源类型的的历史设计）；
 *   ② tasks 页自己的 goDailyReport 跳 /pages/subscribe/daily/index（专属页）；
 *   ③ group-menu-tools 的「每日早报」条目 path = pages/subscribe/daily/index。
 * ⇒ 从订阅中心点「每日早报定制」会落到任务列表页，找不到模块化配置。
 * 本次把 ① 统一到专属页，并只传 daily 页 onLoad 真读的 groupId 参数。
 *
 * 验证方式：
 *   A. subscribe 页 navigateToDaily 目标 = /pages/subscribe/daily/index，
 *      且不再是 /pages/tasks/tasks（否定断言配双自证）。
 *   B. 三处入口目标一致（subscribe / tasks / group-menu-tools 全是专属页）。
 *   C. 目标页已注册（app.json 按根解析）+ daily 页 onLoad 真读 groupId
 *      （证明传 groupId 不会被静默丢弃）。
 *   D. vm 真跑 navigateToDaily 3 场景：群目标 → URL 带 groupId；
 *      频道/私聊目标 → 裸 URL 不带参（早报按群定制，频道无概念）；
 *      fail → toast 兜底不静默。
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '../miniprogram')
const APP_JSON = path.join(ROOT, 'app.json')
const SUB_IDX_JS = path.join(ROOT, 'pages/subscribe/index/index.js')
const SUB_IDX_WXML = path.join(ROOT, 'pages/subscribe/index/index.wxml')
const TASKS_JS = path.join(ROOT, 'pages/tasks/tasks.js')
const DAILY_JS = path.join(ROOT, 'pages/subscribe/daily/index.js')
const GROUP_MENU_TOOLS = path.join(ROOT, 'data/group-menu-tools.js')

const DAILY_URL = '/pages/subscribe/daily/index'

let failures = 0
function assert(cond, msg) {
  if (cond) console.log('  ✓ ' + msg)
  else { console.error('  [FAIL] ' + msg); failures++ }
}

// 提取函数体（大括号配平，前置否定 [^\w.$] 防误匹配 xxxNavigateToDaily 之类）
function extractFnBody(src, name) {
  const re = new RegExp('[^\\w.$]' + name + '\\s*\\(')
  const m = re.exec(src)
  if (!m) return null
  let i = m.index + m[0].length - 1
  let depth = 0, end = -1
  for (; i < src.length; i++) {
    if (src[i] === '(') depth++
    else if (src[i] === ')') { depth--; if (depth === 0) { end = i; break } }
  }
  if (end < 0) return null
  let j = end + 1
  while (j < src.length && src[j] !== '{') j++
  let k = j, d = 0, bodyEnd = -1
  for (; k < src.length; k++) {
    if (src[k] === '{') d++
    else if (src[k] === '}') { d--; if (d === 0) { bodyEnd = k; break } }
  }
  if (bodyEnd < 0) return null
  return src.slice(j, bodyEnd + 1)
}

const subIdxJs = fs.readFileSync(SUB_IDX_JS, 'utf8')
const subIdxWxml = fs.readFileSync(SUB_IDX_WXML, 'utf8')
const tasksJs = fs.readFileSync(TASKS_JS, 'utf8')
const dailyJs = fs.readFileSync(DAILY_JS, 'utf8')

// ═══════════════════════════════════════════════════════════════
console.log('A. subscribe 页 navigateToDaily 目标改为专属页')
const navBody = extractFnBody(subIdxJs, 'navigateToDaily')
assert(!!navBody, 'subscribe/index/index.js 含 navigateToDaily()（入口未被误删）')
if (navBody) {
  assert(navBody.indexOf(DAILY_URL) >= 0,
    'navigateToDaily 跳 ' + DAILY_URL + '（专属多时段配置页）')
  // 否定断言配双自证：目标不得再是 tasks 任务列表页
  const TASKS_DETECTOR = /url:\s*'\/pages\/tasks\/tasks'/
  assert(TASKS_DETECTOR.test("wx.navigateTo({ url: '/pages/tasks/tasks' })"),
    '自证1：tasks 探测器对旧写法有效（正对照，防否定断言恒绿）')
  assert(!TASKS_DETECTOR.test(navBody),
    '自证2：navigateToDaily 函数体非空可提取（' + navBody.length + ' 字符），且不再跳 /pages/tasks/tasks')
  // 断言必须带右边界引号：否则 navigateToDailyX 之类改名会被子串匹配放过（变异测试 M7 教训）
  assert(/bindtap="navigateToDaily"/.test(subIdxWxml),
    'subscribe wxml 仍绑定 navigateToDaily（入口在页面上活着；带右边界引号防改名假绿）')
}

// ═══════════════════════════════════════════════════════════════
console.log('B. 三处早报入口目标一致')
const goDailyBody = extractFnBody(tasksJs, 'goDailyReport')
assert(!!goDailyBody, 'tasks.js 含 goDailyReport()（第二处入口）')
assert(!!goDailyBody && goDailyBody.indexOf(DAILY_URL) >= 0,
  'tasks 页 goDailyReport 也跳 ' + DAILY_URL + '（与 subscribe 页一致）')

const gmtSrc = fs.readFileSync(GROUP_MENU_TOOLS, 'utf8')
const dailyEntry = gmtSrc.match(/\{\s*id:\s*'daily'[\s\S]*?\}/)
assert(!!dailyEntry, 'group-menu-tools.js 含 id:daily 条目（第三处入口，自证：文件 ' + gmtSrc.length + ' 字符）')
assert(!!dailyEntry && /path:\s*'pages\/subscribe\/daily\/index'/.test(dailyEntry[0]),
  'group-menu「每日早报」path = pages/subscribe/daily/index（三处一致）')

// ═══════════════════════════════════════════════════════════════
console.log('C. 目标页已注册 + onLoad 真读 groupId（证明传参不哑弹）')
const appJson = JSON.parse(fs.readFileSync(APP_JSON, 'utf8'))
const registered = new Set()
;(appJson.pages || []).forEach(p => registered.add(p))
;(appJson.subPackages || []).forEach(sp => {
  const root = sp.root.replace(/\/+$/, '')
  ;(sp.pages || []).forEach(p => registered.add(root + '/' + p))
})
assert(registered.size >= 150, '自证：注册页集合非空（共 ' + registered.size + ' 页，防下面断言恒绿）')
assert(registered.has('pages/subscribe/daily/index'),
  'pages/subscribe/daily/index 按根解析后确已注册（跳转目标可达）')
assert(/options\s*&&\s*options\.groupId\b/.test(dailyJs),
  'daily 页 onLoad 读 options.groupId（\\b 词边界防 options.groupIdX 子串误过；传 groupId 会被消费，不哑弹）')
assert(/globalData\.currentGroupId/.test(dailyJs),
  'daily 页无参时回退 globalData.currentGroupId（裸 URL 也有兜底）')

// ═══════════════════════════════════════════════════════════════
console.log('D. vm 真跑 navigateToDaily 3 场景')
if (navBody) {
  // 场景 1：当前目标是群 → URL 带 groupId（进去不用重选群）
  {
    const calls = { navigateTo: [], showToast: [] }
    const wx = {
      navigateTo(o) { calls.navigateTo.push(o) },
      showToast(o) { calls.showToast.push(o) }
    }
    const ctx = { _curTarget: () => ({ type: 'group', id: 'G123', label: '测试群' }) }
    const fn = vm.runInNewContext('(function () ' + navBody + ')', { wx })
    fn.call(ctx)
    assert(calls.navigateTo.length === 1 && calls.navigateTo[0].url === DAILY_URL + '?groupId=G123',
      'vm 真跑：群目标 → ' + DAILY_URL + '?groupId=G123（带上下文）')
    assert(calls.showToast.length === 0, 'vm 真跑：成功路径不弹 toast')
  }
  // 场景 2：当前目标是频道/私聊 → 裸 URL 不带参（早报按群定制，频道无概念；
  //   绝不传一个会被 daily 页静默丢弃的参数 —— tasks 页的教训）
  {
    const calls = { navigateTo: [], showToast: [] }
    const wx = {
      navigateTo(o) { calls.navigateTo.push(o) },
      showToast(o) { calls.showToast.push(o) }
    }
    const ctx = { _curTarget: () => ({ type: 'channel', id: 'C999', label: '测试频道' }) }
    const fn = vm.runInNewContext('(function () ' + navBody + ')', { wx })
    fn.call(ctx)
    assert(calls.navigateTo.length === 1 && calls.navigateTo[0].url === DAILY_URL,
      'vm 真跑：频道目标 → 裸 URL 不带参（daily 页从 globalData 兜底选群）')
  }
  // 场景 3：跳转失败 → toast 兜底不静默
  {
    const calls = { navigateTo: [], showToast: [] }
    const wx = {
      navigateTo(o) { calls.navigateTo.push(o); if (typeof o.fail === 'function') o.fail(new Error('mock')) },
      showToast(o) { calls.showToast.push(o) }
    }
    const ctx = { _curTarget: () => ({ type: 'group', id: 'G123', label: '测试群' }) }
    const fn = vm.runInNewContext('(function () ' + navBody + ')', { wx })
    fn.call(ctx)
    assert(calls.showToast.length === 1 && /每日早报/.test(calls.showToast[0].title || ''),
      'vm 真跑：跳转失败弹「打开每日早报失败」toast 兜底（不静默）')
  }
}

console.log('')
if (failures === 0) { console.log('✅ verify-daily-entry-unify: ALL PASS'); process.exit(0) }
else { console.error('❌ verify-daily-entry-unify: ' + failures + ' 项失败'); process.exit(1) }
