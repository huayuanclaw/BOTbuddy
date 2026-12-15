/**
 * 守卫：页面模块拆分（P1-9）与群页层级削减（P1-10）
 *
 * 用法：node scripts/verify-page-split.js
 *
 * ── P1-9（admin / channel 静态数据外置）──
 *  ① 数据模块必须保持**纯字面量**：不含 函数 / 箭头函数 / this / wx / api / require
 *     （这是当初能做「零行为变更」外置的前提，后人往里写逻辑会破坏该前提）。
 *  ② 页面模块必须真的引用了数据模块，且运行期 Page.data 与数据模块**同一对象**。
 *  ③ 键数 / JSON 长度基线（防拆分或后续重构时静默丢数据）。
 *     ⚠️ 若确为「有意」修改种子数据导致基线不符，请更新下方 BASELINE 再提交。
 *
 * ── P1-10（group 冗余层级）──
 *  ④ 死方法 navigateToFeature 已从 group.js 移除（运行期断言 Page 上不存在该成员），
 *     且全仓无任何 wxml 绑定它。
 *  ⑤ 群工具分类计数由 data/group-menu-*.js 派生：运行期断言与独立算出的值一致，
 *     且 group.js 内不再出现写死的 count 数字。
 *  ⑥ group.wxml 不再写死「N 项功能」，改为绑定 {{toolTotal}}。
 *  ⑦ 分类详情页进入功能页用 redirectTo（不带 navigateTo 级联），回退栈 3 层压到 2 层。
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const MP = path.join(ROOT, 'miniprogram')

// 数据模块基线：键数（数组则为元素数）/ JSON 长度。
// ⚠️ 有意增删种子数据时须同步更新此处，否则视为「静默丢数据」。
const BASELINE = {
  // 2026-10-12 下调：模块筛选下拉摘除 community 项（同城生活功能整体移除）⇒ JSON 6011→5970。
  // 2026-10-16 上调：管理页 Tab 栏末尾新增「🌸花卉」跳转型入口（tabs 数组 +'garden'，键数不变）
  //   ⇒ JSON 5970→5979。属**有意**新增 UI 入口，非静默丢数据。
  // 2026-10-20 下调：'garden' 从 Tab 栏迁入「快捷操作」按钮（goFlowerData），
  //   tabs 数组去掉该元素 ⇒ JSON 5979→5970。属**有意**的入口搬家（目的地不变），
  //   同期新增 goAiConfig / goFlowerData 两个方法（在 admin.js，不占本文件 JSON 长度）。
  // 2026-10-20 P2 操作审计：+auditLogsAll/auditLogs/auditFilter/auditLoading 四字段（156→160）
  'pages/admin/admin-data.js': { keys: 160, jsonLen: 6052 },
  // 2026-10-07 下调：为过微信审核删掉「竞猜」命令 + 互动娱乐第 1 页键盘的竞猜按钮
  //   ⇒ 命令 217→216、JSON 183320→182750。改的是种子数据，属有意变更。
  // 2026-10-07 二次下调：删掉「红包打赏/匿名悄悄话/群友互助」三处键盘按钮及其 reply 文案
  //   ⇒ JSON 182750→182030（命令数仍 216，删的是键盘按钮非 commands 数组）。
  // 2026-10-12 三度下调：删掉「菜单 互动娱乐 2」的「📝 话题」按钮及其 description/reply 文案
  //   ⇒ JSON 182030→181800（命令数仍 216）。
  // 2026-10-12 四度下调（同批 2.1 社交-笔记）：① 整块摘除 community 模块 49 条命令、
  //   ② 摘除 channel 模块 14 条「帖子/论坛」类命令、③ 摘除 core 两处主菜单键盘的
  //   「🏘️ 同城助手」按钮并改写 3 处文案 ⇒ 9 模块/216 命令 → **8 模块/154 命令**，
  //   JSON 181800→120089。
  // 2026-10-12 五度下调：再摘「树洞」命令（aliases 漂流瓶/树洞替身/匿名倾诉 ⇒
  //   3.1 匿名社交 + 2.1 UGC）⇒ 8 模块/153 命令，JSON 120089→119772。
  // 2026-10-12 六度微调：给「菜单 互动娱乐 2」补回「点歌」按钮（小程序互动娱乐第 2 页本就含点歌，
  //   命令库镜像此前漏配）⇒ JSON 119772→120014（8 模块/153 命令不变，仅补 1 个键盘按钮）。
  // 2026-10-12 群务管理 3 页镜像对齐 GROUPS：把 admin 镜像里「菜单 群务管理/2/3」原先非法的
  //   rows:[[btn,btn]]（缺 buttons 键，QQ 键盘 API 不接受）修正为标准 rows:[{buttons:[...]}]，
  //   仅改键盘结构、命令条数与键数(8)不变 ⇒ JSON 120014→124609（新增 buttons 键名）。
  //   命令总数确为 155（非此前注释误写的 153）：与上一轮「群务管理」从 1 页扩成 3 页
  //   （新增「菜单 群务管理 2 / 3」两条命令条目）后的真实规模一致；已校验命令名集合与改动前备份完全一致。
  // 2026-10-20 下调 124609→124481：品牌名统一措辞（「花园小助手」→「BOTbuddy」等文案改写）
  //   带来的既有漂移，已核对**模块数 8 / 命令数 155 均未变**（只改文案不改结构）。
  'pages/admin/admin-cmd-modules.js': { keys: 8, jsonLen: 124481 },
  // 2026-09-29 上调：新增「订阅与定时发送」Tab 的 5 个初始字段（pushTabLoaded / pushTasks /
  //   pushTaskLoading / pushTaskHint / chanPushName）+ tabList 多一项 ⇒ 键 87→92。
  // 2026-10 上调：论坛 Tab 新增「帖子标题 / 正文格式 / 格式选项 / 回帖弹窗」4 个初始字段
  //   （postTitle / postFormat / postFormatOpts / replyModal）⇒ 键 92→96。
  // 2026-10-05 上调：回帖入口改「按平台权限自动露出」，新增 replyAllowed / replyPermNote
  //   （门控判定结果 + 隐藏原因）⇒ 键 96→98。
  // 2026-10-05 再上调：新增「🤖 自动回帖」配置弹窗的初始字段 frCfg
  //   （关闭 / 固定文案 / AI 生成 + 仅被@时回帖）⇒ 键 98→99。
  // 2026-10-12 大幅下调：「帖子」Tab 整体移除（审核 2.1 社交-笔记）⇒ 删掉 postId /
  //   postContent / postTitle / postFormat / postFormatOpts / replyAllowed / replyPermNote /
  //   frCfg / replyModal / threadList / threadListEmpty / selectedThreadId / threadDetail
  //   共 13 个字段 + tabList 的 forum 项 ⇒ 键 99→**86**、JSON 3593→**2919**。
  // 2026-10-22 上回调（主人明确决定恢复帖子能力 + 新增频道私信 DMS）：
  //   + tabList 两项（forum / dms ⇒ 7→9，正好 3×3 不落孤钮）
  //   + 帖子 5 项（threadList / threadsLoaded / threadsLoading / threadHint / threadForm / threadBusy）
  //   + 详情 6 项（threadDetailOpen / threadLoading / threadError / threadDetail /
  //                threadReplyCommentId / threadReplyContent）
  //   + 私信 6 项（dmsForm / dmsGuildId / dmsChannelId / dmsMessageId / dmsHideTip / dmsBusy）
  //   ⇒ 键 86→**104**、JSON 2919→**3415**。
  // 2026-10-22 再调整（平台能力边界导致 UI 形态变化）：
  //   实测 GET /guilds/{gid}/api_permission —— 论坛 6 项全 auth_status=1，唯独缺
  //   `POST /threads/{tid}/comment`（评论主帖）⇒ 应用级未开放，频道内无法授权；
  //   且平台未开放「读评论列表」⇒ 用户拿不到 comment_id ⇒「回复评论」也走不通。
  //   故改为「追加补充」= 用已授权的 PATCH /threads/{tid} 改帖：
  //   + 2 项（threadAppendContent / threadAppendBusy）
  //   （threadReplyCommentId / threadReplyContent 两个旧字段**保留未删**：后端 op=reply 能力仍在，
  //     将来平台若开放读评论接口可直接复用，不为此再动一次 data 结构。）
  //   ⇒ 键 104→**106**、JSON 3415→**3465**。
  // 2026-10-22 追加「接口授权」能力（官方 api_permissions 两个接口）：
  //   查状态 GET /guilds/{gid}/api_permission、申请 POST /guilds/{gid}/api_permission/demand。
  //   + 2 项（apiPermBusy / apiPermInfo）
  //   ⇒ 键 106→**108**、JSON 3465→**3502**。
  'pages/channel/channel-data.js': { keys: 108, jsonLen: 3502 },
}

let fail = 0
const ok = (s) => console.log('  ✅ ' + s)
const bad = (s) => { fail++; console.log('  ❌ ' + s) }
const read = (rel) => fs.readFileSync(path.join(MP, rel), 'utf8')

/* ══════════ P1-9 ══════════ */
console.log('════ ① 数据模块纯字面量不变量 ════')
const PURITY = [
  [/=>/, '箭头函数'],
  [/\bfunction\b/, 'function 关键字'],
  [/\bthis\./, 'this 引用'],
  [/\bwx\./, 'wx 调用'],
  [/\bapi\./, 'api 调用'],
  [/\brequire\s*\(/, 'require'],
  [/\$\{/, '模板字符串'],
]
Object.keys(BASELINE).forEach(rel => {
  const raw = read(rel)
  const at = raw.indexOf('module.exports')
  const body = at >= 0 ? raw.slice(at) : raw   // 从 exports 起扫，跳过文件头注释（注释里的 require/wx 字样不应自我误报）
  const hit = PURITY.filter(([re]) => re.test(body)).map(([, label]) => label)
  if (hit.length === 0) ok(rel + ' 仍为纯字面量（无函数/this/wx/api/require/模板串）')
  else bad(rel + ' 混入了逻辑：' + hit.join('、'))
})

console.log('════ ② 页面 → 数据模块的接线（运行期） ════')
// 用最小桩件在 Node 里加载页面模块，捕获 Page({...}) 实参
const noop = () => {}
global.wx = new Proxy(
  { getStorageSync: () => '', setStorageSync: noop, removeStorageSync: noop, getSystemInfoSync: () => ({ theme: 'light' }), getAppBaseInfo: () => ({ theme: 'light' }) },
  { get: (t, k) => (k in t ? t[k] : (typeof k === 'string' ? noop : undefined)) })
global.getApp = () => ({ globalData: {} })
global.getCurrentPages = () => []
global.Component = (o) => { global.__cmp = o }
const loadPage = (rel) => {
  let cap = null
  global.Page = (o) => { cap = o }
  delete require.cache[require.resolve(path.join(MP, rel))]
  require(path.join(MP, rel))
  return cap
}

const PAGES = [
  ['pages/admin/admin.js', 'pages/admin/admin-data.js', './admin-data.js'],
  ['pages/channel/channel.js', 'pages/channel/channel-data.js', './channel-data.js'],
]
PAGES.forEach(([pageRel, dataRel, req]) => {
  let cap = null
  try { cap = loadPage(pageRel) } catch (e) { bad(pageRel + ' 加载失败：' + (e && e.message)); return }
  if (!cap || !cap.data) { bad(pageRel + ' 未捕获到 Page.data'); return }
  const mod = require(path.join(MP, dataRel))
  if (cap.data === mod) ok(pageRel + ' 的 data 就是 ' + dataRel + ' 导出的同一对象（引用一致）')
  else bad(pageRel + ' 的 data 与 ' + dataRel + ' 不是同一引用')
  const src = read(pageRel)
  if (src.indexOf("require('" + req + "')") >= 0) ok(pageRel + ' 文本内含 require(' + req + ')')
  else bad(pageRel + ' 未按预期 require(' + req + ')')
  if (!/^  data: \{/m.test(src)) ok(pageRel + ' 已无内联 data 块（无残留双份数据）')
  else bad(pageRel + ' 仍残留内联 data 块')
})

console.log('════ ③ 种子数据基线（防静默丢数据） ════')
Object.keys(BASELINE).forEach(rel => {
  const mod = require(path.join(MP, rel))
  const keys = Object.keys(mod).length
  const jsonLen = JSON.stringify(mod).length
  const b = BASELINE[rel]
  if (keys === b.keys && jsonLen === b.jsonLen) ok(rel + ' 基线吻合（键 ' + keys + ' / JSON ' + jsonLen + ' 字符）')
  else bad(rel + ' 基线不符：键 ' + keys + '（期望 ' + b.keys + '）/ JSON ' + jsonLen + '（期望 ' + b.jsonLen + '）；如属有意改动请更新本脚本 BASELINE')
})

/* ══════════ P1-10 ══════════ */
console.log('════ ④ group 死方法已移除 ════')
const groupPage = loadPage('pages/group/group.js')
if (groupPage && typeof groupPage.navigateToFeature === 'undefined') ok('group 页运行期不存在 navigateToFeature（死代码已清除）')
else bad('group 页仍存在 navigateToFeature 成员')
// 全仓 wxml 不得绑定它
const allWxml = []
;(function walk(dir) {
  fs.readdirSync(dir, { withFileTypes: true }).forEach(d => {
    const p = path.join(dir, d.name)
    if (d.isDirectory()) walk(p)
    else if (d.name.endsWith('.wxml')) allWxml.push(p)
  })
})(MP)
const bound = allWxml.filter(p => /bind(?:tap|:tap)="navigateToFeature"/.test(fs.readFileSync(p, 'utf8')))
// 分类详情页自己有一个同名方法，属正常；只需确认没有页面去绑 group 的那个
const groupBinding = bound.filter(p => p.indexOf(path.join('group', 'group.wxml')) >= 0)
if (groupBinding.length === 0) ok('无任何 wxml 在 group 页绑定 navigateToFeature（' + bound.length + ' 处绑定均属分类详情页自有方法）')
else bad('group.wxml 仍绑定 navigateToFeature：' + groupBinding.join(', '))

console.log('════ ⑤ 分类计数由数据源派生 ════')
const { INTERACT_PAGES } = require(path.join(MP, 'data/group-menu-interact.js'))
const { TOOLS_CATEGORIES } = require(path.join(MP, 'data/group-menu-tools.js'))
const cnt = (pages) => (pages || []).reduce((s, p) => s + ((p.items || []).length), 0)
const pagesOf = (id) => (TOOLS_CATEGORIES.find(c => c.id === id) || {}).pages
const expect = {
  interact: cnt(INTERACT_PAGES),
  manage: cnt(pagesOf('group-manage')),
  data: cnt(pagesOf('data-tags')),
  scheduled: cnt(pagesOf('scheduled')),
}
const cats = (groupPage && groupPage.data && groupPage.data.toolCategories) || []
if (cats.length !== 4) bad('toolCategories 数量异常：' + cats.length)
cats.forEach(c => {
  if (c.count === expect[c.id]) ok('分类 ' + c.id + ' 计数 = ' + c.count + '（与数据源一致）')
  else bad('分类 ' + c.id + ' 计数 ' + c.count + ' ≠ 数据源 ' + expect[c.id])
})
const total = Object.keys(expect).reduce((s, k) => s + expect[k], 0)
if (groupPage && groupPage.data && groupPage.data.toolTotal === total) ok('toolTotal = ' + total + '（派生自四类之和）')
else bad('toolTotal 异常：' + (groupPage && groupPage.data && groupPage.data.toolTotal) + '，期望 ' + total)
const gsrc = read('pages/group/group.js')
if (!/count:\s*\d/.test(gsrc)) ok('group.js 内已无写死的 count 数字字面量')
else bad('group.js 仍存在写死的 count: 数字')

console.log('════ ⑥ group.wxml 不再写死「N 项功能」 ════')
const gw = read('pages/group/group.wxml')
if (gw.indexOf('{{toolTotal}}') >= 0 && !/\d+\s*项功能/.test(gw)) ok('已改为 {{toolCategories.length}} 个分类 · {{toolTotal}} 项功能')
else bad('group.wxml 仍写死功能数（' + (gw.match(/\d+\s*项功能/) || ['无绑定']) + '）')

console.log('════ ⑦ 分类页进入功能页 = redirectTo 减层（禁止 navigateTo 级联） ════')
const cj = read('pages/group/category/index/index.js')
// 只取跳转实现本体：按**唯一**的「函数签名 + 空格花括号」锚定，别用 `_featureUrl(path)`
//  —— 注释里也出现过一次 `this._featureUrl(path)`，用它当右边界会把函数体切空。
const cjStart = cj.indexOf('_openFeature(path, source) {')
const cjEnd = cj.indexOf('_featureUrl(path) {')
const cjOpen = (cjStart >= 0 && cjEnd > cjStart) ? cj.slice(cjStart, cjEnd) : ''
// 🚨 自证项：先确认提取器真的取到了函数体，否则下面的否定断言会 100% 恒绿。
if (cjOpen.length === 0) bad('提取器失效：未取到 _openFeature 函数体（否定断言不可信）')
else ok('已取到 _openFeature 函数体（' + cjOpen.split('\n').length + ' 行，否定断言可信）')
if (/wx\.redirectTo\(/.test(cjOpen)) ok('category 页功能页跳转使用 wx.redirectTo（回退栈 3→2 层）')
else bad('category 页未使用 wx.redirectTo')
// 2026-10-16 修正滞后断言：实现已**刻意**删掉 redirectTo→navigateTo 的级联兜底
//   （该级联是「routeDone with a webviewId X is not found」报错的根因之一，见 _openFeature 上方注释），
//   原断言却要求「必须保留 navigateTo 兜底」⇒ 与实现相反、恒红，只会让人整体跳过本守卫。
//   改为锁住真正的意图：跳转函数体内不得再出现 navigateTo 级联。
if (cjOpen.length === 0) { /* 已在上方报错，不重复计数 */ }
else if (!/wx\.navigateTo\(/.test(cjOpen)) ok('跳转函数体内无 navigateTo 级联（不再撑回 3 层 / 不触发 routeDone 报错）')
else bad('_openFeature 内又出现 navigateTo 级联（把回退栈撑回 3 层）')

console.log('════ ⑧ admin 命令库镜像外置为惰性加载（P0①） ════')
const ajSrc = read('pages/admin/admin.js')
if (ajSrc.indexOf('this.data.cmdModulesLocal') < 0) ok('admin.js 已不再从 Page.data 读取 cmdModulesLocal')
else bad('admin.js 仍从 Page.data 读取 cmdModulesLocal（493KB 仍会随首屏克隆）')
if (ajSrc.indexOf("require('./admin-cmd-modules.js')") >= 0 && /_cmdModulesLocal\(\)/.test(ajSrc)) ok('admin.js 已改为惰性 require(./admin-cmd-modules.js)')
else bad('admin.js 缺少惰性镜像加载器')
delete require.cache[require.resolve(path.join(MP, 'pages/admin/admin-data.js'))]
const adData = require(path.join(MP, 'pages/admin/admin-data.js'))
if (typeof adData.cmdModulesLocal === 'undefined') ok('admin-data.js 已移除 cmdModulesLocal（首屏 data 载荷 189350 → 5979 字符）')
else bad('admin-data.js 仍内联 cmdModulesLocal（未真正外置）')
const cmMod = require(path.join(MP, 'pages/admin/admin-cmd-modules.js'))
if (Array.isArray(cmMod) && cmMod.length === 8 && cmMod.reduce((s, x) => s + ((x.commands || []).length), 0) === 155) ok('admin-cmd-modules.js = 8 模块 / 155 命令（纯数据数组）')
else bad('admin-cmd-modules.js 结构 / 规模异常')

console.log('')
console.log(fail === 0 ? '✅ 页面拆分 / 层级守卫全部通过' : '❌ 页面拆分 / 层级守卫失败 ' + fail + ' 项')
process.exit(fail === 0 ? 0 : 1)
