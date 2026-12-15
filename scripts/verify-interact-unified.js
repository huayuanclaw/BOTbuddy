/**
 * verify-interact-unified.js
 * ─────────────────────────────────────────────────────────────
 * 守卫目标：P2 互动模块增强 —— 统一「互动娱乐」入口（2026-10-20，走查报告 P2 末项）。
 *
 * 背景：插片中心（pages/plugins/plugins）有**两个数据源**：
 *   ① utils/slices-manifest.js 权威插片清单（可开关 + 参与门控）
 *   ② data/group-menu-interact.js + group-menu-tools.js 群页同源补全（恒可用）
 * 「每日运势」2026-10-20 因封建迷信红线从插片清单摘除，但第二数据源又把运势
 * 卡片补回公开页 —— 清单删了 ≠ 入口没了，双数据源必须分别设防。
 * 本次：① BANNED_SOURCE_ENTRIES 禁入清单，两处消费点（_collectSourceModules /
 * _buildInteractUnified）分别过滤；② 新增统一「互动娱乐」入口块（聚合双源 7 项、
 * 剔运势、带群内指令与启用态汇总），分类区不再重复列出；③ goSlice 三条路径
 * 全部带 fail 兜底（页面没了 toast、脏 id toast、未启用保留引导弹层）。
 *
 * 验证方式：
 *   A. 静态：禁入清单键值（带右边界）+ 两处过滤点 + _rebuildSlices 双源去重
 *      + data 三字段 + sliceSelectedList 合并互动可开关项 + goSlice 三路径兜底
 *      （navigateTo fail 计数在 goSlice 体内数，不整文件数——防别处同类写法掩护）。
 *   B. vm 真跑 _buildInteractUnified：7 卡（8 减运势）、truthDare 映射清单 id
 *      interact-truthDare 且启用态可随入参翻转、其余 6 项常开、cmd 非空；
 *      禁入项永不到卡里（变异正对照：不过滤时 8 卡含 fortune）。
 *   C. vm 真跑 goSlice 四场景：启用插片→navigateTo 带 fail／停用插片→modal 引导／
 *      功能模块→navigateTo 带 fail／未知 id→toast「未找到该功能入口」；
 *      并真调 fail 回调验证「页面暂不可用」反馈。
 *   D. wxml/wxss：统一块位置（sel-strip 后 cat-scroll 前）+ 双向锁（@import 链 +
 *      app.wxss）+ 布局纪律（.iu-list 为纵向 flex 流，非固定列网格，无半行孤钮）
 *      + 否定断言（wxml 无 fortune，配行数自证与正对照防恒绿）。
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '../miniprogram')
const JS = path.join(ROOT, 'pages/plugins/plugins.js')
const WXML = path.join(ROOT, 'pages/plugins/plugins.wxml')
const WXSS = path.join(ROOT, 'pages/plugins/plugins.wxss')
const APP_WXSS = path.join(ROOT, 'app.wxss')

let failures = 0
function assert(cond, msg) {
  if (cond) console.log('  ✓ ' + msg)
  else { console.error('  [FAIL] ' + msg); failures++ }
}

// 大括号配平提取器（普通版：匹配首个 [^\w.$]NAME( 调用或定义）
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

// 定义锚定版：只匹配 `function NAME(`（function 声明，防调用点抢匹配）
function extractFnBodyDef(src, name) {
  const re = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(')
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

// 方法定义锚定版：匹配 `NAME(param) {`（Page({...}) 里的方法简写）。
// 🚨 必须带参数名锚定：_rebuildSlices 在注释里被提及（`见 _buildInteractUnified）`），
//    且 _collectSourceModules 在 _rebuildSlices 体内有无参调用点 —— 普通提取器
//    会抢到调用点，括号配平后抓到毫不相干的一段 ⇒ 断言恒绿/恒红。
function extractMethodBody(src, name, param) {
  const re = new RegExp('[^\\w.$]' + name + '\\s*\\(' + param + '\\)\\s*\\{')
  const m = re.exec(src)
  if (!m) return null
  const bodyStart = m.index + m[0].length - 1
  let depth = 0, bodyEnd = -1
  for (let i = bodyStart; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') { depth--; if (depth === 0) { bodyEnd = i; break } }
  }
  if (bodyEnd < 0) return null
  return src.slice(bodyStart, bodyEnd + 1)
}

// 提取 `const NAME = { ... }` 对象字面量（配平到闭合花括号）
function extractConstObject(src, name) {
  const re = new RegExp('const\\s+' + name + '\\s*=\\s*\\{')
  const m = re.exec(src)
  if (!m) return null
  const start = m.index + m[0].length - 1
  let depth = 0, end = -1
  for (let i = start; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') { depth--; if (depth === 0) { end = i; break } }
  }
  return end < 0 ? null : src.slice(start, end + 1)
}

const js = fs.readFileSync(JS, 'utf8')
const wxml = fs.readFileSync(WXML, 'utf8')
const wxss = fs.readFileSync(WXSS, 'utf8')

// ═══════════════════════════════════════════════════════════════
console.log('A. 静态：禁入清单 + 双数据源分别设防 + 双源去重 + goSlice 兜底')

const bannedObj = extractConstObject(js, 'BANNED_SOURCE_ENTRIES')
assert(!!bannedObj, 'BANNED_SOURCE_ENTRIES 常量可提取（' + (bannedObj ? bannedObj.length : 0) + ' 字符）')
if (bannedObj) {
  // 路径断言带右边界：键是 'pages/interact/fortune/index/index':（引号+冒号收尾）
  assert(/['"]pages\/interact\/fortune\/index\/index['"]\s*:/.test(bannedObj),
    "禁入清单含运势页键 'pages/interact/fortune/index/index'（带引号右边界，防半串误配）")
  assert(/封建迷信/.test(bannedObj), '禁入清单注明红线理由（封建迷信，2026-10-20 决策）')
}

// 两处消费点分别过滤（双数据源必须分别设防——只防一处等于没防）
const collectBody = extractFnBodyDef(js, '_collectSourceModules')
assert(!!collectBody, '_collectSourceModules() 定义可提取（第二数据源补全处）')
if (collectBody) {
  assert(/BANNED_SOURCE_ENTRIES\[raw\]/.test(collectBody),
    '_collectSourceModules push 带禁入过滤（群页同源补全不再把运势带回公开页）')
}
const buildBody = extractMethodBody(js, '_buildInteractUnified', 'enabled')
assert(!!buildBody, '_buildInteractUnified(enabled) 定义可提取（统一入口构建处）')
if (buildBody) {
  assert(/BANNED_SOURCE_ENTRIES\[raw\]/.test(buildBody),
    '_buildInteractUnified 带禁入过滤（统一入口构建时直接剔除运势）')
}
// 自证：两个过滤点断言不是同一处代码的重复命中（函数体互不含对方标志）
if (collectBody && buildBody) {
  assert(!/interactUnified/.test(collectBody) && !/_SOURCE_MODULES/.test(buildBody),
    '自证：两个过滤点分属不同函数（collect 无 interactUnified 标志 / build 无 _SOURCE_MODULES 标志，防同一处代码被数两次）')
}

// _rebuildSlices 双源去重：分类区两个卡片源都按 interactEntries 剔除互动项
const rebuildBody = extractMethodBody(js, '_rebuildSlices', 'enabled')
assert(!!rebuildBody, '_rebuildSlices(enabled) 定义可提取')
if (rebuildBody) {
  assert(/interactEntries\[_normEntry\(s\.entry\)\]/.test(rebuildBody),
    '权威插片清单侧按互动 entry 去重（统一区列过的，分类区不重复）')
  assert(/!interactEntries\[m\.entry\]/.test(rebuildBody),
    '群页同源补全侧按互动 entry 去重（第二数据源同样不重复）')
  assert(/interactUnified\.filter\(c => !c\.lockedOn && c\.on\)/.test(rebuildBody),
    'sliceSelectedList 合并互动区可开关项（防搬家丢 chip：真插片启用态仍在已选条）')
  assert(/interactTotal:\s*interactUnified\.length/.test(rebuildBody) &&
         /interactOnCount:\s*interactUnified\.filter\(c => c\.on\)\.length/.test(rebuildBody),
    '_rebuildSlices setData 带出 interactTotal/interactOnCount（汇总计数与卡片同源）')
}

// data 三字段（wxml 绑定的存在性前提）
assert(/interactUnified:\s*\[\]/.test(js), 'data.interactUnified 初始化为 []（wxml wx:for 不炸）')
assert(/interactTotal:\s*0/.test(js) && /interactOnCount:\s*0/.test(js),
  'data.interactTotal/interactOnCount 初始化为 0（{{}} 绑定有初值）')

// goSlice 三路径兜底
const goBody = extractMethodBody(js, 'goSlice', 'e')
assert(!!goBody, 'goSlice(e) 定义可提取')
if (goBody) {
  const failCount = (goBody.match(/fail:\s*\(\)\s*=>\s*wx\.showToast\(\{\s*title:\s*'页面暂不可用'/g) || []).length
  assert(failCount === 2,
    'goSlice 体内两处 navigateTo 均带 fail 兜底（插片路径 + 功能模块路径；体内计数 ' + failCount + '，不整文件数）')
  // 自证：计数器不是恒 2（合成串正对照：1 处 → 1）
  const probeOne = "wx.navigateTo({ url: '/a', fail: () => wx.showToast({ title: '页面暂不可用', icon: 'none' }) })"
  const probeOneCount = (probeOne.match(/fail:\s*\(\)\s*=>\s*wx\.showToast\(\{\s*title:\s*'页面暂不可用'/g) || []).length
  assert(probeOneCount === 1, '自证：fail 探测器对单处写法计 1（正对照，防上面 === 2 恒绿）')
  assert(/wx\.showToast\(\{\s*title:\s*'未找到该功能入口'/.test(goBody),
    'goSlice 未知 id → toast「未找到该功能入口」（原静默无反应，用户点了没反馈）')
  assert(/title:\s*'功能未启用'/.test(goBody),
    'goSlice 未启用插片保留原「功能未启用」引导弹层（行为不回退）')
}

// ═══════════════════════════════════════════════════════════════
console.log('B. vm 真跑：_buildInteractUnified 聚合正确性')

const slicesMod = require(path.join(ROOT, 'utils/slices'))
const interactData = require(path.join(ROOT, 'data/group-menu-interact'))

if (buildBody) {
  // 被调函数与模块级常量必须注入沙箱（vm 陷阱：不注入 ⇒ ReferenceError 被函数自身
  // 逻辑吞掉或直接抛出，vm 场景 added 为空 ⇒ 断言恒绿）。全部挂真实实现，不打手写桩。
  const normFn = vm.runInNewContext('(function (raw) ' + extractFnBodyDef(js, '_normEntry') + ')', {})
  const splitFn = vm.runInNewContext('(function (raw) ' + extractFnBodyDef(js, '_splitIcon') + ')', {})
  const sandbox = {
    INTERACT_PAGES: interactData.INTERACT_PAGES,
    slices: slicesMod,
    getApp: () => ({ globalData: { enabledSlices: {} } }),
    _normEntry: normFn,
    _splitIcon: splitFn,
    BANNED_SOURCE_ENTRIES: bannedObj ? { 'pages/interact/fortune/index/index': true } : {},
    console: console
  }
  const fn = vm.runInNewContext('(function (enabled) ' + buildBody + ')', sandbox)
  const cards = fn.call({}, {})

  assert(Array.isArray(cards) && cards.length === 7,
    'vm 真跑：默认启用集 → 7 张卡（群页 8 项减禁入运势；实际 ' + (cards && cards.length) + '）')
  assert(cards.every(c => c.entry !== '/pages/interact/fortune/index/index'),
    'vm 真跑：禁入项（运势）不在任何卡里（公开页零暴露）')
  assert(cards.every(c => typeof c.cmd === 'string' && c.cmd.length > 0),
    'vm 真跑：每张卡带 cmd 群内指令（状态反馈：既知页面入口也知群里怎么触发）')

  const td = cards.find(c => c.entry === '/pages/interact/truth-dare/index/index')
  assert(!!td, 'vm 真跑：真心话大冒险在统一区（清单同 entry 命中）')
  if (td) {
    assert(td.id === 'interact-truthDare',
      'vm 真跑：truthDare 映射**清单 id** interact-truthDare（' + td.id + '，开关与门控不丢）')
    assert(td.lockedOn === false && td.on === true && td.status === '已启用',
      'vm 真跑：truthDare 可开关且默认启用（defaultOn:true → on=true；lockedOn=' + td.lockedOn + '）')
  }
  const others = cards.filter(c => c.id !== 'interact-truthDare')
  assert(others.length === 6 && others.every(c => /^interact-/.test(c.id) && c.lockedOn === true && c.on === true),
    'vm 真跑：其余 6 项为 interact-* 常开入口（清单未纳管 ⇒ 恒可用， lockedOn/on 均 true）')

  // 启用态翻转：传入停用集 → truthDare 卡 on=false / 已停用
  const cardsOff = fn.call({}, { 'interact-truthDare': false })
  const tdOff = cardsOff.find(c => c.id === 'interact-truthDare')
  assert(tdOff && tdOff.on === false && tdOff.status === '已停用',
    'vm 真跑：传入停用集 → truthDare 卡 on=false 已停用（开关状态真透传，非写死）')

  // 变异正对照：不过滤禁入时运势会回到卡里（证明「7 卡」断言对缺陷敏感）
  const leakSandbox = Object.assign({}, sandbox, {
    BANNED_SOURCE_ENTRIES: {}
  })
  const leakFn = vm.runInNewContext('(function (enabled) ' + buildBody + ')', leakSandbox)
  const leakCards = leakFn.call({}, {})
  assert(leakCards.length === 8 && leakCards.some(c => c.entry === '/pages/interact/fortune/index/index'),
    '自证（正对照）：禁入清单为空时 vm 得 8 卡含运势 ⇒ 证明禁入过滤真实有效、断言对缺陷敏感')
}

// ═══════════════════════════════════════════════════════════════
console.log('C. vm 真跑：goSlice 四场景 + fail 回调真调')

if (goBody) {
  const normFn = vm.runInNewContext('(function (raw) ' + extractFnBodyDef(js, '_normEntry') + ')', {})
  const collectFn = vm.runInNewContext('(function () ' + extractFnBodyDef(js, '_collectSourceModules') + ')', {
    _SOURCE_MODULES: null,
    INTERACT_PAGES: interactData.INTERACT_PAGES,
    TOOLS_CATEGORIES: require(path.join(ROOT, 'data/group-menu-tools')).TOOLS_CATEGORIES,
    _normEntry: normFn,
    BANNED_SOURCE_ENTRIES: { 'pages/interact/fortune/index/index': true }
  })
  // wx mock：记录三类 API 调用（不打返回桩，真跑 fail/success 回调）
  const calls = { nav: [], modal: [], toast: [] }
  const wxMock = {
    navigateTo(o) { calls.nav.push(o) },
    showModal(o) { calls.modal.push(o) },
    showToast(o) { calls.toast.push(o) }
  }
  const sandbox = {
    slices: slicesMod,
    _collectSourceModules: collectFn,
    wx: wxMock,
    console: console
  }
  const fn = vm.runInNewContext('(function (e) ' + goBody + ')', sandbox)
  const page = {
    data: { enabledSlices: {} },
    _setSingleSlice() { /* 引导弹层确认后才调，本场景不触发 */ }
  }

  // 场景 1：已启用插片（truthDare 默认启用）→ navigateTo + fail 回调
  fn.call(page, { currentTarget: { dataset: { id: 'interact-truthDare' } } })
  assert(calls.nav.length === 1 && calls.nav[0].url === '/pages/interact/truth-dare/index/index',
    '场景1 启用插片 → navigateTo 到 truth-dare 页（url=' + (calls.nav[0] && calls.nav[0].url) + '）')
  assert(calls.nav.length === 1 && typeof calls.nav[0].fail === 'function',
    '场景1 navigateTo 带 fail 回调（页面未注册/已删时有反馈，不静默）')
  if (calls.nav.length === 1 && typeof calls.nav[0].fail === 'function') {
    calls.nav[0].fail()
    assert(calls.toast.length === 1 && calls.toast[0].title === '页面暂不可用',
      'fail 回调真调 → toast「页面暂不可用」（' + (calls.toast[0] && calls.toast[0].title) + '）')
  }

  // 场景 2：停用插片 → 保留引导弹层
  calls.nav.length = 0; calls.toast.length = 0
  const pageOff = { data: { enabledSlices: { 'interact-truthDare': false } }, _setSingleSlice() {} }
  fn.call(pageOff, { currentTarget: { dataset: { id: 'interact-truthDare' } } })
  assert(calls.modal.length === 1 && calls.modal[0].title === '功能未启用' && calls.nav.length === 0,
    '场景2 停用插片 → showModal「功能未启用」且不 navigate（引导开启，行为不回退）')

  // 场景 3：功能模块（清单外，interact-lottery 在第二数据源）→ navigateTo + fail
  calls.modal.length = 0
  fn.call(page, { currentTarget: { dataset: { id: 'interact-lottery' } } })
  assert(calls.nav.length === 1 && calls.nav[0].url === '/pages/lottery/lottery' && typeof calls.nav[0].fail === 'function',
    '场景3 功能模块 → navigateTo 到 lottery 页且带 fail（url=' + (calls.nav[0] && calls.nav[0].url) + '）')

  // 场景 4：未知 id → toast 明确告知
  calls.nav.length = 0
  fn.call(page, { currentTarget: { dataset: { id: 'interact-nonexistent-xyz' } } })
  assert(calls.nav.length === 0 && calls.toast.length === 1 && calls.toast[0].title === '未找到该功能入口',
    '场景4 未知 id → toast「未找到该功能入口」（脏 id/数据源漂移不静默）')
}

// ═══════════════════════════════════════════════════════════════
console.log('D. wxml/wxss：统一块位置 + 双向锁 + 布局纪律 + 禁入零暴露')

// 位置：sel-strip 之后、cat-scroll 之前（先汇总已选，再统一互动区，再分类筛选）
assert(wxml.indexOf('interact-unified') >= 0, 'wxml 含统一互动入口块（interact-unified）')
assert(wxml.indexOf('interact-unified') > wxml.indexOf('sel-strip') &&
       wxml.indexOf('interact-unified') < wxml.indexOf('cat-scroll'),
  '统一块排在 sel-strip 之后、分类筛选之前（indexOf 定位，防顺序退化）')
assert(/wx:for="\{\{interactUnified\}\}"/.test(wxml), '统一块 wx:for 遍历 interactUnified')
assert(/wx:if="\{\{interactUnified\.length>0\}\}"/.test(wxml),
  '统一块按 interactUnified.length>0 判显隐（无互动项时不空壳）')
assert(/bindtap="goSlice"\s+data-id="\{\{item\.id\}\}"/.test(wxml),
  '统一块进入按钮走 goSlice（三路径兜底生效，不另起 navigateTo）')
assert(/\{\{interactOnCount\}\}\/\{\{interactTotal\}\} 项已启用/.test(wxml),
  '区块头带汇总计数（{{interactOnCount}}/{{interactTotal}} 项已启用，与 js 同源）')
assert(/wx:if="\{\{item\.cmd\}\}"\s*class="iu-cmd">群内指令：\{\{item\.cmd\}\}/.test(wxml),
  '每张卡展示群内指令（有 cmd 才渲染；状态反馈闭环）')

// 否定断言：wxml 不得出现运势页（公开页零暴露）。
// 🚨 否定断言必配自证（正则写错则 100% 恒绿）：① 证明扫描覆盖了足够多真实代码行；
//    ② 正对照——把 fortune 注入探针串，探测器必须能命中。
const wxmlLines = wxml.split('\n')
const wxmlCodeLines = wxmlLines.filter(l => !/^\s*<!--/.test(l))
assert(wxmlCodeLines.length >= wxmlLines.length * 0.6 && wxmlCodeLines.length > 80,
  '自证：wxml 剔注释后剩 ' + wxmlCodeLines.length + '/' + wxmlLines.length + ' 行真实代码（否定断言扫描覆盖充分）')
assert(!/fortune/.test(wxml),
  '否定断言：wxml 无 fortune 字样（运势入口零暴露；含注释层一并扫）')
const fortuneProbe = wxml.replace('interact-unified', 'fortune-probe')
assert(/fortune/.test(fortuneProbe),
  '自证（正对照）：注入 fortune 探针后探测器命中 ⇒ 上面否定断言对缺陷敏感，非恒绿')

// 双向锁：统一块引用的类必须真在 wxss 链定义（页面 wxss + app.wxss；
// plugins.wxss 当前无 @import，链解析仍走程序化路径，未来加了 import 自动覆盖）
function resolveWxssChain(entryFile) {
  const seen = new Set()
  const out = []
  const files = []
  function walk(file) {
    if (seen.has(file)) return
    seen.add(file)
    let src = ''
    try { src = fs.readFileSync(file, 'utf8') } catch (e) { return }
    out.push(src)
    files.push(file)
    const importRe = /@import\s+["']([^"']+)["']/g
    let m
    while ((m = importRe.exec(src)) !== null) {
      const spec = m[1]
      const abs = spec.charAt(0) === '/'
        ? path.join(ROOT, spec.replace(/^\//, ''))
        : path.resolve(path.dirname(file), spec)
      walk(abs)
    }
  }
  walk(entryFile)
  walk(APP_WXSS)
  return { text: out.join('\n'), files }
}
const chain = resolveWxssChain(WXSS)
const allWxss = chain.text
assert(chain.files.length >= 2 && chain.files.some(f => f.indexOf('app.wxss') >= 0),
  '自证：wxss 链含页面 wxss + app.wxss（共 ' + chain.files.length + ' 个文件，链解析有效）')

// 从 wxml 统一块提取静态类（剔动态 token：{{}} 与三元表达式产生的类逐个显式验）
const blockStart = wxml.indexOf('interact-unified') - 200
const blockEnd = wxml.indexOf('cat-scroll')
const iuBlock = wxml.slice(blockStart, blockEnd)
const usedClasses = new Set()
const classRe = /class="([^"]+)"/g
let cm
while ((cm = classRe.exec(iuBlock)) !== null) {
  cm[1].split(/\s+/).filter(Boolean).forEach(c => {
    // 剔动态 token：{{}} 与三元表达式产生的类（如 iu-status-{{item.statusType}}）
    // 不能只查开头——动态片段可能在 token 中部；静态基名与三态类下面逐个显式验
    if (!/\{|\?/.test(c)) usedClasses.add(c)
  })
}
// 动态类基名（iu-status-{{item.statusType}} → on/off/locked 三态）显式逐个验
usedClasses.add('iu-status-on')
usedClasses.add('iu-status-off')
usedClasses.add('iu-status-locked')
assert(usedClasses.size >= 12,
  '自证：统一块提取到 ' + usedClasses.size + ' 个待验类（防下面逐类校验恒绿）')
const missing = []
usedClasses.forEach(c => {
  if (!new RegExp('\\.' + c + '[\\s,{:.]').test(allWxss)) missing.push(c)
})
assert(missing.length === 0,
  '双向锁：统一块所有类均在 wxss 链定义' + (missing.length ? '（缺失：' + missing.join(', ') + '）' : ''))
// 自证：探测器对不存在的类报缺失（正对照）
assert(!new RegExp('\\.iu-nonexistent-xyz[\\s,{:.]').test(allWxss),
  '自证：.iu-nonexistent-xyz 不在 wxss 链（探测器对未定义类有效，防双向锁恒绿）')

// 布局纪律：统一块刻意用纵向卡片流（每项一行），不用固定列网格 ⇒ 无「半行孤钮」
const listBlockMatch = wxss.match(/\.iu-list\s*\{[^}]*\}/)
assert(!!listBlockMatch, 'wxss 含 .iu-list 规则块（锚点存在）')
if (listBlockMatch) {
  assert(/flex-direction:\s*column/.test(listBlockMatch[0]),
    '.iu-list 为纵向 flex 流（每项一行；非 grid，项数 7 奇偶变化都不产生半行孤钮）')
  assert(!/grid-template-columns/.test(listBlockMatch[0]),
    '.iu-list 块内无 grid-template-columns（不用固定列网格，7 项（奇）也不会出现孤钮）')
}
// 后写胜出自证：.iu-status-on/off/locked 三态都真定义了颜色（防只写基类漏状态类）
;['on', 'off', 'locked'].forEach(t => {
  const re = new RegExp('\\.iu-status-' + t + '\\s*\\{[^}]*color:')
  assert(re.test(wxss), '.iu-status-' + t + ' 定义了 color（状态徽标三态真有着色，非只写基类）')
})

console.log('')
if (failures === 0) { console.log('✅ verify-interact-unified: ALL PASS'); process.exit(0) }
else { console.error('❌ verify-interact-unified: ' + failures + ' 项失败'); process.exit(1) }
