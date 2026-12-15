/**
 * verify-group-subtab.js
 * ─────────────────────────────────────────────────────────────
 * 守卫目标：群管理页子 Tab 切换器 = 3 列磁贴宫格（9 项）+「群工具」整宽入口。
 *
 * 沿革：
 *   2026-10-20 走查 P1-4：原 3 列宫格占首屏 ~480rpx ⇒ 改成横向滚动 pills（.gsub-bar）。
 *   2026-10-22 主人指定改回磁贴形态（截图指定）：磁贴带图标更好认、群工具整宽更醒目。
 *   ⇒ 样式**全部复用** app.wxss 全局磁贴族（与 channel 页同源），group.wxss 的 gsub-* 全删。
 *
 * 验证方式（4 组）：
 *   A. wxml：.tab-grid 宫格 + 9 个 .tab-cell + 1 个 .tab-cell-wide(tools)；
 *      10 项 data-tab 集合齐备；**每个磁贴的 activeTab 判断值与 data-tab 同值**
 *      （防「点群列表却高亮群信息」这类静默错位）；图标/文字双向锁；
 *      否定断言（本页不再有 gsub-*）剔注释后扫 + 双自证。
 *   B. JS：switchTab 分派表对 10 个 Tab 仍在 + vm 真跑切 Tab（落地/loader/未知 Tab 不崩）。
 *   C. 样式：group.wxss 不再定义 gsub-*（剔注释后反向锁）；全局磁贴族
 *      .tab-grid/.tab-cell/.tab-ico/.tab-txt/.tab-cell-press/.tab-cell-wide/.is-active 真定义；
 *      列数 3 且 9 % 3 === 0（禁半行孤钮）。
 *   D. 共用自证：channel 页仍用 .tab-grid（证明全局族不许删，删了会连坐）。
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '../miniprogram')
const GROUP_WXML = path.join(ROOT, 'pages/group/group.wxml')
const GROUP_JS = path.join(ROOT, 'pages/group/group.js')
const GROUP_WXSS = path.join(ROOT, 'pages/group/group.wxss')
const APP_WXSS = path.join(ROOT, 'app.wxss')
const CHANNEL_WXML = path.join(ROOT, 'pages/channel/channel.wxml')

let failures = 0
function assert(cond, msg) {
  if (cond) console.log('  ✓ ' + msg)
  else { console.error('  [FAIL] ' + msg); failures++ }
}

// 剔注释（反向断言前必做：注释里会写「已删除 .gsub-*」之类说明，整份扫会假红）
function stripComments(src) {
  return src
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
}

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

const wxml = fs.readFileSync(GROUP_WXML, 'utf8')
const js = fs.readFileSync(GROUP_JS, 'utf8')
const wxss = fs.readFileSync(GROUP_WXSS, 'utf8')
const appWxss = fs.readFileSync(APP_WXSS, 'utf8')

// ═══════════════════════════════════════════════════════════════
console.log('A. wxml：3 列磁贴宫格 + 9 项 + 群工具整宽，10 Tab 齐备')
assert(/<view class="tab-grid">/.test(wxml), 'wxml 含 .tab-grid 磁贴宫格容器')

// 普通磁贴：class="tab-cell {{activeTab==='x'?'is-active':''}}" ... data-tab="y"
const CELL_RE = /<view class="tab-cell \{\{activeTab==='([a-z]+)'\?'is-active':''\}\}" hover-class="tab-cell-press" hover-stay-time="90" bindtap="switchTab" data-tab="([^"]+)">/g
const cells = []
let m
while ((m = CELL_RE.exec(wxml)) !== null) cells.push({ highlight: m[1], tab: m[2] })
assert(cells.length === 9, '普通磁贴 .tab-cell 共 9 个（3 列 × 3 行，实际 ' + cells.length + '）')

// 整宽磁贴：群工具
const WIDE_RE = /<view class="tab-cell tab-cell-wide \{\{activeTab==='([a-z]+)'\?'is-active':''\}\}" hover-class="tab-cell-press" hover-stay-time="90" bindtap="switchTab" data-tab="([^"]+)">/g
const wides = []
while ((m = WIDE_RE.exec(wxml)) !== null) wides.push({ highlight: m[1], tab: m[2] })
assert(wides.length === 1, '整宽磁贴 .tab-cell-wide 共 1 个（群工具，实际 ' + wides.length + '）')
assert(wides.length === 1 && wides[0].tab === 'tools', '整宽磁贴就是 tools（群工具聚合入口）')
assert(wides.length === 1 && wides[0].highlight === 'tools',
  '整宽磁贴高亮判断值 === data-tab（tools 对齐）')
assert(/<text class="tab-arrow">›<\/text>/.test(wxml), '群工具磁贴带 › 箭头暗示下级')

// 10 个 Tab 集合齐备
const EXPECTED = ['list', 'info', 'mute', 'approval', 'strategy', 'welcome', 'events', 'sendmsg', 'recall', 'tools']
const tabs = cells.map(c => c.tab).concat(wides.map(c => c.tab))
assert(tabs.length === 10, '磁贴总数 10（9 + 1 整宽，实际 ' + tabs.length + '）')
EXPECTED.forEach(t => assert(tabs.indexOf(t) >= 0, '子 Tab 含 ' + t))
assert(tabs.length === EXPECTED.length && EXPECTED.every(t => tabs.indexOf(t) >= 0),
  '子 Tab 集合与期望 10 项一一对应（无多无少）')
assert(new Set(tabs).size === tabs.length, '10 个 data-tab 无重复（防复制粘贴漏改 tab 值）')

// 每个磁贴「高亮判断值 === data-tab」（真实故障类型：点群列表却高亮群信息）
cells.concat(wides).forEach(c => {
  assert(c.highlight === c.tab,
    '磁贴 ' + c.tab + ' 的 activeTab 判断值与 data-tab 同值（实际判断 ' + c.highlight + '）')
})

// 图标 + 文字双向锁（图标必须真在 app.wxss 定义，文字必须与设计一致）
const ICON_RE = /<view class="tab-ico"><view class="mi (mi-[a-z-]+) mi-c-cyan"><\/view><\/view>\s*<view class="tab-txt">([^<]+)<\/view>/g
const icons = []
const labels = []
while ((m = ICON_RE.exec(wxml)) !== null) { icons.push(m[1]); labels.push(m[2]) }
assert(icons.length === 10, '10 个磁贴各有 tab-ico 图标 + tab-txt 文字（实际 ' + icons.length + ' 组）')
const EXPECTED_LABELS = ['群列表', '群信息', '成员禁言', '入群审批', '加群策略', '欢迎词', '进退记录', '发消息', '撤回', '群工具']
EXPECTED_LABELS.forEach(l => assert(labels.indexOf(l) >= 0, '磁贴文字含「' + l + '」'))
icons.forEach(ic => {
  assert(new RegExp('\\.' + ic + '\\b').test(appWxss), 'app.wxss 定义图标 .' + ic + '（wxml 引用的图标真实存在）')
})
assert(!/\.mi-nonexistent-xyz\b/.test(appWxss), '自证：图标探测器对假类名返回 false（防恒绿）')

// 否定断言：本页不再有 gsub-* 残留（剔注释后扫，配双自证）
const wxmlCode = stripComments(wxml)
const wxssCode = stripComments(wxss)
assert(wxml.length - wxmlCode.length > 50 && wxmlCode.length > 3000,
  '自证0：剔注释生效（wxml 原文 ' + wxml.length + ' → 剔后 ' + wxmlCode.length + '，防「剔太狠恒真」）')
assert(wxmlCode.indexOf('gsub-') < 0, 'group.wxml 无 gsub-* 残留（磁贴改造已彻底，不双形态并存）')
assert(wxssCode.indexOf('gsub-') < 0, 'group.wxss 无 gsub-* 死样式残留（样式只留全局族一份）')
assert(/gsub-/.test(wxml) || /gsub-/.test(wxss),
  '自证1：原文里确实还有「gsub-」字样（搬迁注释），证明上面 stripComments 真剔掉了东西')
assert(/class="tab-grid"/.test(fs.readFileSync(CHANNEL_WXML, 'utf8')),
  '自证2：channel 页仍在用 tab-grid（证明「gsub 已删」不是靠清空整个文件恒绿）')

// ═══════════════════════════════════════════════════════════════
console.log('B. JS：switchTab 分派表完好 + vm 真跑')
const switchBody = extractFnBody(js, 'switchTab')
assert(!!switchBody, 'group.js 含 switchTab()（大括号配平提取）')
if (switchBody) {
  ;['welcome', 'strategy', 'events', 'list', 'info', 'approval', 'mute', 'recall'].forEach(t => {
    assert(switchBody.indexOf("'" + t + "'") >= 0, 'switchTab 分派表含 ' + t + ' 分支')
  })
  assert(/loadWelcomes/.test(switchBody) && /loadJoinStrategies/.test(switchBody) && /loadEvents/.test(switchBody),
    'switchTab 仍调 loadWelcomes/loadJoinStrategies/loadEvents（切 Tab 真加载数据）')
  assert(/loadJoinRequests/.test(switchBody) && /refreshMute/.test(switchBody) && /refreshGroupDetail/.test(switchBody),
    'switchTab 仍调 loadJoinRequests/refreshMute/refreshGroupDetail')
  assert(/loadRecallCandidates/.test(switchBody),
    'switchTab 仍调 loadRecallCandidates（recall 分支：已选群自动拉历史消息）')
  assert(/tools Tab 现在是 4 个分类入口卡片，无需动态加载数据/.test(switchBody),
    'switchTab 保留 tools「无需加载」注释（分类入口卡是静态数据）')
  assert(/sendmsg 无需自动加载/.test(switchBody), 'switchTab 保留 sendmsg「无需加载」注释')

  // vm 真跑：切 welcome → activeTab 落地 + loadWelcomes 被调
  {
    const calls = { loadWelcomes: 0, loadJoinStrategies: 0, setData: [] }
    const ctx = {
      data: { recallForm: { groupId: '' } },
      setData(p) { calls.setData.push(p); Object.assign(this.data, p) },
      loadWelcomes() { calls.loadWelcomes++ },
      loadJoinStrategies() { calls.loadJoinStrategies++ },
      loadEvents() {}, loadGroups() {}, refreshGroupDetail() {}, loadJoinRequests() {}, refreshMute() {},
      loadRecallCandidates() {}
    }
    const fn = vm.runInNewContext('(function (e) ' + switchBody + ')', {})
    fn.call(ctx, { currentTarget: { dataset: { tab: 'welcome' } } })
    assert(calls.setData.some(p => p.activeTab === 'welcome'), 'vm 真跑：切 welcome ⇒ activeTab 落地')
    assert(calls.loadWelcomes === 1, 'vm 真跑：切 welcome ⇒ loadWelcomes 被调一次')
    assert(calls.loadJoinStrategies === 0, 'vm 真跑：切 welcome 不误调其他 loader')
  }
  // vm 真跑：未知 Tab → 只落 activeTab，不崩（防白名单外值触发数据加载）
  {
    const calls = { setData: [], any: 0 }
    const ctx = {
      data: { recallForm: { groupId: '' } },
      setData(p) { calls.setData.push(p); Object.assign(this.data, p) },
      loadWelcomes() { calls.any++ }, loadJoinStrategies() { calls.any++ }, loadEvents() { calls.any++ },
      loadGroups() { calls.any++ }, refreshGroupDetail() { calls.any++ }, loadJoinRequests() { calls.any++ },
      refreshMute() { calls.any++ }, loadRecallCandidates() { calls.any++ }
    }
    const fn = vm.runInNewContext('(function (e) ' + switchBody + ')', {})
    fn.call(ctx, { currentTarget: { dataset: { tab: 'nonsense' } } })
    assert(calls.setData.some(p => p.activeTab === 'nonsense'), 'vm 真跑：未知 Tab ⇒ activeTab 仍落地（不卡死）')
    assert(calls.any === 0, 'vm 真跑：未知 Tab ⇒ 零 loader 调用（防越权/无效数据加载）')
  }
}

// ═══════════════════════════════════════════════════════════════
console.log('C. 样式：全局磁贴族真定义 + 列数 3 + 9 % 3 === 0（禁半行孤钮）')
;['tab-grid', 'tab-cell', 'tab-ico', 'tab-txt', 'tab-cell-press', 'tab-cell-wide', 'tab-arrow'].forEach(cls => {
  assert(new RegExp('\\.' + cls + '\\s*\\{').test(appWxss), 'app.wxss 定义 .' + cls + '（wxml 引用的类真实存在）')
})
assert(/\.tab-cell\.is-active\s*\{/.test(appWxss), 'app.wxss 定义 .tab-cell.is-active（选中态样式）')

const colMatch = appWxss.match(/\.tab-grid\s*\{[^}]*grid-template-columns:\s*repeat\((\d+),\s*1fr\)/)
assert(!!colMatch, 'app.wxss 的 .tab-grid 定义列数 repeat(N, 1fr)')
const cols = colMatch ? parseInt(colMatch[1], 10) : 0
assert(cols === 3, '.tab-grid 列数为 3（与设计稿 3 列磁贴一致，实际 ' + cols + '）')
assert(cells.length % cols === 0,
  '普通磁贴数(' + cells.length + ') % 列数(' + cols + ') === 0 ⇒ 无半行孤钮（历史 bug：4 列 5 钮）')
assert(/\.tab-cell-wide\s*\{[^}]*grid-column:\s*1\s*\/\s*-1/.test(appWxss),
  '.tab-cell-wide 用 grid-column:1/-1 横跨整行（群工具独占一行，不被挤进半行）')

console.log('')
console.log('D. 共用自证：channel 页仍用 .tab-grid（全局族不许删）')
assert(/<view class="tab-grid">/.test(fs.readFileSync(CHANNEL_WXML, 'utf8')),
  'channel.wxml 仍引用 .tab-grid（删除全局族会连坐频道页）')

console.log('')
if (failures === 0) { console.log('✅ verify-group-subtab: ALL PASS'); process.exit(0) }
else { console.error('❌ verify-group-subtab: ' + failures + ' 项失败'); process.exit(1) }
