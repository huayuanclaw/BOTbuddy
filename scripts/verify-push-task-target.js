/**
 * 守卫：定时内容推送「已创建任务列表」的目标可见性 + 编辑入口（2026-10-21）
 * ─────────────────────────────────────────────────────────────
 * 用户反馈（附截图）：
 *   「已创建的定时推送」里只写「每天 · 1 个群」，**看不出设置的是哪个群**；
 *   而且列表里只有「立即执行 / 删除」，**没法改内容** —— 两条不同群的同名任务长得一模一样。
 *   ⇒ 必须：① 列表显示目标群真名；② 每行有「编辑内容」入口。
 *
 * 这条改动最容易的三种「静默失效」（都不报错，只能靠肉眼看）：
 *   ① 取名逻辑退化：三份列表（群 / 私聊 / 频道）并行加载，谁后回来名字就缺 ⇒
 *      首屏停在 ID 尾号甚至空串，用户还是认不出；而且**任务记录自带的名字**
 *      （t.groupName / t.channelLabels）不依赖任何列表，是首屏唯一可靠的来源，删了就没兜底。
 *   ② 编辑入口点了没反应：`editPushTask` 没定义 / 面板没展开 / 没滚回顶部
 *      （面板在列表上方，不滚就「屏幕上什么都没变」）。
 *   ③ **最危险的一条**：编辑时顺手把目标一起提交 —— 云端 task/update 会按「订阅中心单群模型」
 *      覆盖掉原任务的多群目标。所以提交体必须仍然只有 { id, source }（本守卫 A8 钉死）。
 *
 * 断言分两类：
 *   A. 静态契约（切片断言，逐个函数体自证，防被别的函数掩护）
 *   B. vm 真跑 `_targetDetail` —— 输入真实形态的任务记录，比对输出文案（含兜底与截断）
 *
 * 运行：node scripts/verify-push-task-target.js   （退出码 0 = 全通过）
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const DIR = path.join(ROOT, 'miniprogram', 'pages', 'subscribe', 'push')
const jsSrc = fs.readFileSync(path.join(DIR, 'index.js'), 'utf8')
const wxml = fs.readFileSync(path.join(DIR, 'index.wxml'), 'utf8')

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('  ✅ ' + name) }
  else { fail++; console.log('  ❌ ' + name + (detail ? ' → ' + detail : '')) }
}

/* ── 工具：按「函数签名 → 大括号配对」截出函数体 ──
 * 🚨 为什么必须切片：本页 loadGroups / loadPushC2C / loadPushChannels 里都有
 *    `this._set({ … })`，整份源码扫「有没有调 _refreshTaskTargets」会被任何一处掩护。
 *    截出单个函数体后逐个断言，删掉其中一处就必红。
 * ⚠️ 签名必须带「换行 + 2 空格缩进」前缀：这些名字**同时是调用点**（如 this._refreshTaskTargets()），
 *    只按名字 indexOf 会先命中调用点，然后从调用点后面的某个 `{` 开始配对 ⇒ 截出垃圾片段（实测过）。 */
function sliceFn(src, sig) {
  const key = '\n  ' + sig + ' {'
  const i = src.indexOf(key)
  if (i < 0) return ''
  const open = i + key.length - 1
  let depth = 0
  for (let k = open; k < src.length; k++) {
    if (src[k] === '{') depth++
    else if (src[k] === '}') {
      depth--
      if (!depth) return src.slice(open, k + 1)
    }
  }
  return ''
}
// 剔行注释：否定断言（「函数里没有 X」）若碰上注释里提到 X 会假红（MEMORY 铁律）
function stripLineComments(s) {
  return s.split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n')
}

/* ══════════════════ A. 静态契约 ══════════════════ */

/* A0 前置自证：切片器真的截到了东西（正则/配对写错则后面全恒绿） */
const fTaskRow = sliceFn(jsSrc, '_taskRow(t)')
const fTargetDetail = sliceFn(jsSrc, '_targetDetail(t)')
const fRefresh = sliceFn(jsSrc, '_refreshTaskTargets()')
const fEdit = sliceFn(jsSrc, 'editPushTask(e)')
const fLoadGroups = sliceFn(jsSrc, 'async loadGroups()')
const fLoadC2C = sliceFn(jsSrc, 'async loadPushC2C()')
const fLoadChan = sliceFn(jsSrc, 'async loadPushChannels()')
check('A0 切片自证：六个关键函数体都截到了（长度 > 200，防配对失败导致后面恒绿）',
  [fTaskRow, fTargetDetail, fRefresh, fEdit, fLoadGroups, fLoadC2C, fLoadChan]
    .every(s => s.length > 200),
  [fTaskRow, fTargetDetail, fRefresh, fEdit, fLoadGroups, fLoadC2C, fLoadChan]
    .map(s => s.length).join('/'))

/* A1 列表行必须把「目标真名」带进 data（模板没有这个字段就只能显示「1 个群」） */
check('A1 _taskRow 产出 targetDetail（列表行的目标真名字段）',
  /targetDetail:\s*this\._targetDetail\(t\)/.test(fTaskRow),
  '缺 targetDetail: this._targetDetail(t) ⇒ 列表永远只有「1 个群」')
check('A1-2 自证：_taskRow 里 targetText（数量）仍在（改了名字不能把数量弄丢）',
  /targetText:/.test(fTaskRow))

/* A2 模板必须真的渲染它（JS 算了不渲染 = 白算） */
check('A2 wxml 渲染 item.targetDetail',
  /\{\{\s*item\.targetDetail\s*\}\}/.test(wxml))

/* A3 取名函数被两处调用（逐个断言：MEMORY 铁律「不能看合计次数，两函数会互相掩护」） */
check('A3-1 _targetDetail 被 _taskRow 调用 ≥1 次', /this\._targetDetail\(t\)/.test(fTaskRow))
check('A3-2 _targetDetail 被 _refreshTaskTargets 调用 ≥1 次',
  /this\._targetDetail\(r\)/.test(fRefresh))

/* A4 三份列表加载完都要重算一次目标名（各自在**自己的函数体内**断言） */
;[
  ['loadGroups', fLoadGroups],
  ['loadPushC2C', fLoadC2C],
  ['loadPushChannels', fLoadChan],
].forEach(([nm, body]) => {
  check('A4 ' + nm + ' 结束后调用 _refreshTaskTargets（各自函数体内）',
    /_refreshTaskTargets\(\)/.test(body),
    nm + ' 里没有重算目标名 ⇒ 首屏会停在 ID 尾号上')
})

/* A5 记录自带名字的兜底不能删：它不依赖任何列表，是首屏唯一可靠来源。
 * ⚠️ 只断言「出现过 t.groupName」是**弱断言**（变量定义了不用也算过，实测变异存活）⇒
 *    必须锁「它真的接在群名解析表达式上」。 */
check('A5 群名兜底真的接在群名解析上（不只是定义了 t.groupName）',
  /return findName\(gs, id, 'groupOpenid'\)[\s\S]{0,220}recGroupName/.test(fTargetDetail))
check('A5-2 频道名兜底用到 task.channelLabels', /channelLabels/.test(fTargetDetail))
check('A5-3 最终兜底是 ID 尾号（_idTail），不会留空串',
  /_idTail\(id\)/.test(fTargetDetail) && /function _idTail\(/.test(jsSrc))

/* A6 编辑入口三件套：wxml 按钮 → 方法定义 → 展开面板 */
check('A6-1 wxml 有「编辑内容」按钮并绑 editPushTask',
  /bindtap="editPushTask"/.test(wxml) && /编辑内容/.test(wxml))
check('A6-2 js 定义了 editPushTask 且调用 _applyEditTask',
  /editPushTask\(e\)\s*\{/.test(jsSrc) && /this\._applyEditTask\(hit\)/.test(fEdit))
check('A6-3 编辑后滚回顶部（面板在列表上方，不滚＝点了没反应）',
  /wx\.pageScrollTo\(/.test(fEdit))
check('A6-4 横幅显示编辑目标 editingTaskTarget 且 wxml 渲染',
  /editingTaskTarget:/.test(jsSrc) && /\{\{\s*editingTaskTarget\s*\}\}/.test(wxml))

/* A7 正在编辑的那条要有视觉标记（否则改了半天不知道改的是哪条） */
check('A7 wxml 行 class 带 is-editing 且 wxss 有定义',
  /is-editing/.test(wxml) && /\.push-item\.is-editing/.test(
    fs.readFileSync(path.join(DIR, 'index.wxss'), 'utf8')))

/* A8 🚨 红线：编辑保存只提交 { id, source }，绝不带目标 ——
 *    云端 task/update 收到 targetGroups 就会覆盖原任务目标，多群任务会被清成单群。 */
check('A8 编辑提交体仍然只有 { id, source }（不得带上目标，否则清空多群目标）',
  /const payload\s*=\s*\{\s*id:\s*this\.data\.editingTaskId,\s*source:\s*this\._buildPushSource\(\)\s*\}/.test(jsSrc))
check('A8-2 否定断言：editPushTask 内不得出现 targetGroups / targetC2C / targetChannels 提交',
  !/targetGroups:|targetC2C:|targetChannels:/.test(fEdit))
check('A8-3 自证：editPushTask 剔注释后行数 ≥ 5（防切片失败导致 A8-2 恒绿）',
  stripLineComments(fEdit).split('\n').length >= 5,
  '行数 ' + stripLineComments(fEdit).split('\n').length)

/* ══════════════════ B. vm 真跑 _targetDetail ══════════════════ */
const sandbox = {
  console,
  wx: {
    pageScrollTo() {}, vibrateShort() {}, showToast() {},
    getStorageSync() { return '' }, showLoading() {}, hideLoading() {},
  },
  Page: (cfg) => { sandbox.__cfg = cfg },
  getApp: () => ({ globalData: {} }),
  setTimeout, clearTimeout, Promise, Date, Math, JSON, String, Number, Array, Object, RegExp,
  require: (p) => require(path.resolve(DIR, p)),
  module: { exports: {} }, exports: {},
}
sandbox.global = sandbox
vm.createContext(sandbox)
let loadErr = ''
try { vm.runInContext(jsSrc, sandbox, { filename: 'push/index.js' }) } catch (e) { loadErr = e.message }
const cfg = sandbox.__cfg
check('B0 页面脚本可在 vm 沙箱内加载（取到 Page 配置）',
  !!cfg && !loadErr, loadErr || '未取到 Page 配置')
if (!cfg) {
  console.log('\n守卫无法继续（页面脚本加载失败）')
  process.exit(1)
}
check('B0-2 自证：_targetDetail 是真函数（防取到 undefined 后所有用例假绿）',
  typeof cfg._targetDetail === 'function')

cfg.data.groups = [
  { id: '92E8F33C04BDB38F4301C08C78AF1CF0', name: '花卉盆景技术交流' },
  { id: 'GID_B', name: '花园测试群' },
  { id: 'GID_C', name: '第三个群' },
]
cfg.data.pushChannels = [
  { id: 'CH1', name: '综合', label: '祝桥生活圈 / 综合（文字·消息）', guildId: 'GU1', guildName: '祝桥生活圈' },
]
cfg.data.pushC2COptions = [{ id: 'U1', name: '张三' }]

// 用例表：输入 = 真实形态的任务记录；expected = 必须一字不差的输出
const CASES = [
  ['单群 · 群列表命中', { targetGroups: ['92E8F33C04BDB38F4301C08C78AF1CF0'] }, '群「花卉盆景技术交流」'],
  ['单群 · 列表没有、用记录名', { targetGroups: ['92E8F33C04BDB38F4301C08C78AF1CF0'.replace(/92E8/, 'AAAA')], groupName: 'QQ机器人测试群' }, '群「QQ机器人测试群」'],
  ['单群 · 都没有 ⇒ ID 尾号（不空、不编名）', { targetGroups: ['A1B2C3D4E5F60718293A4B5C6D7E8F90'] }, '群「…7E8F90」'],
  ['三群 ⇒ 只列前两个 + 等 N 个', { targetGroups: ['92E8F33C04BDB38F4301C08C78AF1CF0', 'GID_B', 'GID_C'] }, '群「花卉盆景技术交流」「花园测试群」等 3 个'],
  ['私聊', { targetC2C: ['U1'] }, '私聊「张三」'],
  ['频道 · 列表命中（带 Guild 前缀、去掉形态后缀）', { targetChannels: ['CH1'] }, '频道「祝桥生活圈 / 综合」'],
  ['频道 · 用记录快照 channelLabels', { targetChannels: ['CH9'], channelLabels: { CH9: '大频道 / 闲聊' } }, '频道「大频道 / 闲聊」'],
  ['无目标 ⇒ 空串（模板 wx:if 自动不渲染）', {}, ''],
  ['三路混合', { targetGroups: ['92E8F33C04BDB38F4301C08C78AF1CF0'], targetC2C: ['U1'], targetChannels: ['CH1'] },
    '群「花卉盆景技术交流」 · 私聊「张三」 · 频道「祝桥生活圈 / 综合」'],
]
let ran = 0
CASES.forEach(([label, input, expected]) => {
  let out
  try { out = cfg._targetDetail.call(cfg, input) } catch (e) { out = 'THROW: ' + e.message }
  ran++
  check('B ' + label,
    out === expected, '实际 ' + JSON.stringify(out) + ' ≠ 期望 ' + JSON.stringify(expected))
})
check('B9 自证：用例全部真跑过（' + CASES.length + ' 条）', ran === CASES.length)

console.log('\n──────────────────────────────────────')
console.log('共 ' + (pass + fail) + ' 条断言，失败 ' + fail + ' 条')
if (fail) process.exit(1)
console.log('✅ 全部 ' + pass + ' 项通过（定时任务列表 · 目标可见性 + 编辑入口）')
