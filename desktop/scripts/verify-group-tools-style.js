'use strict'
/**
 * 守卫：群工具中心 / 通用配置页并入「纸语 Paper & Ink」+ 线性图标。
 * ------------------------------------------------------------------
 * 实测现象（2026-11-06 16:32 截图）：
 *   图 1 详情弹层是深蓝紫 #1c1c33 + 橙色主按钮，与软件米色/纸白卡片割裂；
 *   图 2 分类卡与磁贴用彩色 emoji、微信绿左边框、内部 fc-* 类名，
 *        「待配置」被画成错误红，180px 网格把状态徽标挤到第二行。
 * 根因：这两个页面一直靠 global.css + 行内硬编码色渲染，从未接入软件设计系统；
 *   磁贴图标是**裸 emoji 文本节点**（{t.emoji}），分类图标虽走 iconNode，
 *   但 🎮/🛡️/📊 等未登记映射 ⇒ 原样回退成彩色 emoji。
 * 修法：.gt-* 专用版式（全部 var()）+ iconMap 兼容层补齐 27 个图标值 +
 *   渲染层统一 Ico。数据文件 groupTools.ts 一字不改（保留小程序字段契约）。
 *
 * 守卫铁律：先断言提取数 > 0；状态机剔注释自证 ≥60%；CSS 真解析规则块；
 *   iconMap / groupTools / 两个页面全部 ts.transpileModule → vm **真跑**；
 *   真跑渲染树数节点与文本，不靠正则猜「看起来像改好了」。
 * 运行：cd E:/Desktop/BOTbuddy && node desktop/scripts/verify-group-tools-style.js
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ts = require('typescript')

const DESKTOP = path.join(__dirname, '..')
const ROOT = path.join(DESKTOP, '..')
const R = p => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')

const F = {
  center: 'desktop/src/pages/group/GroupTools.page.tsx',
  detail: 'desktop/src/pages/group/GroupToolDetail.page.tsx',
  css: 'desktop/src/pages/group/group-tools.css',
  data: 'desktop/src/data/groupTools.ts',
  iconMap: 'desktop/src/components/iconMap.ts',
  icon: 'desktop/src/components/Icon.tsx',
  globalCss: 'desktop/src/global.css'
}
const raw = {}
for (const k of Object.keys(F)) raw[k] = R(F[k])

let pass = 0, fail = 0
const fails = []
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else {
    fail++; fails.push(name)
    console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra).slice(0, 300)))
  }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

/** 逐字符状态机剔 JS/TS/CSS 注释：字符串里的 // 与 /* 不被误伤。 */
function stripComments(src) {
  let out = '', st = 'code', q = ''
  for (let i = 0; i < src.length; i++) {
    const c = src[i], n = src[i + 1]
    if (st === 'code') {
      if (c === '/' && n === '/') { st = 'line'; i++; continue }
      if (c === '/' && n === '*') { st = 'block'; i++; continue }
      if (c === '"' || c === "'" || c === '`') { q = c; st = 'str'; out += c; continue }
      out += c; continue
    }
    if (st === 'str') {
      out += c
      if (c === '\\') { out += n || ''; i++; continue }
      if (c === q) { st = 'code'; q = '' }
      continue
    }
    if (st === 'line') { if (c === '\n') { st = 'code'; out += c } continue }
    if (st === 'block') { if (c === '*' && n === '/') { st = 'code'; i++; out += ' ' } else if (c === '\n') out += c; continue }
  }
  return out
}
/** 宽范围彩色 emoji（与 verify-linear-icons.js 同口径）。 */
const EMOJI_RE = /[\u{1F000}-\u{1FAFF}\u2300-\u23FF\u2600-\u27BF\u2B00-\u2BFF]/u
function emojiHits(s) { return (String(s).match(new RegExp(EMOJI_RE.source, 'gu')) || []) }
/** 真解析 CSS 规则块（括号配对），而不是全文 indexOf 猜样式。 */
function cssRules(src) {
  const clean = stripComments(src)
  const out = []
  let selector = '', body = '', depth = 0
  for (const c of clean) {
    if (c === '{') {
      depth++
      if (depth === 1) { selector = body.trim(); body = '' } else body += c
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
function mediaBody(src, at) {
  const i = src.indexOf(at)
  if (i < 0) return ''
  const open = src.indexOf('{', i)
  let depth = 0
  for (let j = open; j < src.length; j++) {
    if (src[j] === '{') depth++
    else if (src[j] === '}') { depth--; if (depth === 0) return src.slice(open + 1, j) }
  }
  return ''
}
const exact = (rules, sel) => rules.filter(r => r.selector === sel)[0]

const center = stripComments(raw.center)
const detail = stripComments(raw.detail)
const cssClean = stripComments(raw.css)
const rules = cssRules(cssClean)
const gtRules = rules.filter(r => r.selector.indexOf('.gt-') >= 0 || r.selector.indexOf('.page-group-') >= 0)
const ICON_NAMES = [...raw.icon.matchAll(/^  ([a-zA-Z][a-zA-Z0-9]*):\s*\[/gm)].map(m => m[1])

section('A. 守卫自身不骗人（提取数 > 0 / 剔注释自证）')
ok('A1 两页剔注释后保有率 ≥60%',
  center.length / raw.center.length >= 0.6 && detail.length / raw.detail.length >= 0.6,
  { c: (center.length / raw.center.length).toFixed(2), d: (detail.length / raw.detail.length).toFixed(2) })
ok('A2 group-tools.css 真解析出 ≥ 40 条规则', rules.length >= 40, rules.length)
ok('A3 .gt-* / 页面作用域规则 ≥ 35 条（不是空 CSS）', gtRules.length >= 35, gtRules.length)
ok('A4 注释探针生效：CSS 文件头「微信绿」已被剔除、正文规则仍在',
  raw.css.indexOf('微信绿') >= 0 && cssClean.indexOf('微信绿') < 0 && cssClean.indexOf('.gt-tile') >= 0)
ok('A5 ICON_PATHS 图标名提取数 ≥ 69（新增 8 个已登记）', ICON_NAMES.length >= 69, ICON_NAMES.length)
ok('A6 全局 .card / .tabs / .tab 纸语皮肤确实存在（证明不是另起一套）',
  /\.card\s*\{[^}]*var\(--bg-1\)/.test(raw.globalCss) &&
  /\.tab\.active\s*\{[^}]*var\(--accent-soft\)/.test(raw.globalCss))

/** ts → vm 真跑（纯 TS 模块 / 页面模块统一入口）。 */
function runTs(src, filename, stubs) {
  const js = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React
    }
  }).outputText
  const exp = {}
  const sandbox = {
    exports: exp, module: { exports: exp }, console,
    require: name => {
      if (stubs && Object.prototype.hasOwnProperty.call(stubs, name)) return stubs[name]
      throw new Error('未打桩的模块: ' + name)
    },
    setTimeout, Promise, Date, JSON, String, Number, Array, Object, Math, RegExp, encodeURIComponent
  }
  vm.runInNewContext(js, sandbox, { filename })
  return sandbox.module.exports
}

let iconMap = null, tools = null
try { iconMap = runTs(raw.iconMap, 'iconMap.ts', {}) } catch (e) { iconMap = null }
try { tools = runTs(raw.data, 'groupTools.ts', {}) } catch (e) { tools = null }
ok('A7 iconMap.ts / groupTools.ts 都能在 vm 里真跑',
  !!iconMap && typeof iconMap.iconNameOf === 'function' &&
  !!tools && tools.GROUP_TOOL_CATEGORIES.length === 4 && tools.ALL_TOOLS.length === 23)

section('B. 图标链路：27 个图标值全部线性化（vm 真跑，不靠正则）')
const iconVals = []
if (tools) {
  for (const c of tools.GROUP_TOOL_CATEGORIES) {
    iconVals.push(c.icon)
    for (const t of c.items) iconVals.push(t.emoji)
  }
}
const nameOf = v => iconMap ? iconMap.iconNameOf(v, ICON_NAMES) : ''
const unresolved = iconVals.filter(v => {
  const n = nameOf(v)
  return !n || ICON_NAMES.indexOf(n) < 0
})
ok('B1 4 分类 + 23 磁贴 = 27 个图标值', iconVals.length === 27, iconVals.length)
ok('B2 27 个图标值全部解析成 ICON_PATHS 已登记名（含 FE0F 变体归一化）',
  unresolved.length === 0, unresolved)
ok('B3 映射表每一项的值都合法（不是拼错的图标名）',
  !!iconMap && Object.entries(iconMap.EMOJI_ICON_MAP).every(([, v]) => ICON_NAMES.indexOf(v) >= 0))
ok('B4 新增 8 个图标名都已登记且映射 ≥ 60 项',
  ['gamepad', 'cards', 'dice', 'mic', 'crystal', 'ban', 'mute', 'arrowLeft'].every(n => ICON_NAMES.indexOf(n) >= 0) &&
  !!iconMap && Object.keys(iconMap.EMOJI_ICON_MAP).length >= 60,
  iconMap ? Object.keys(iconMap.EMOJI_ICON_MAP).length : 0)
ok('B5 数据文件字段契约一字未改（23 项 × emoji/iconClass/path/page/cmd/detail）',
  ['emoji:', 'iconClass:', 'path:', 'page:', 'cmd:', 'detail:', 'highlights:']
    .every(k => (raw.data.match(new RegExp(k, 'g')) || []).length >= 23))
ok('B6 两页剔注释后零彩色 emoji 字面量',
  emojiHits(center).length === 0 && emojiHits(detail).length === 0,
  emojiHits(center).concat(emojiHits(detail)))
ok('B7 两页都 import Ico + group-tools.css',
  center.indexOf("import { Ico } from '@/components/Icon'") >= 0 &&
  detail.indexOf("import { Ico } from '@/components/Icon'") >= 0 &&
  center.indexOf("import './group-tools.css'") >= 0 &&
  detail.indexOf("import './group-tools.css'") >= 0)
ok('B8 五个图标位都走 Ico，且无裸 emoji 文本节点',
  ['<Ico icon={c.icon} size={17}', '<Ico icon={c.icon} size={13}', '<Ico icon={t.emoji}',
    '<Ico icon={detail.emoji}', '<Ico icon={tool.emoji}'].every(s => center.indexOf(s) >= 0 || detail.indexOf(s) >= 0) &&
  !/>\{t\.emoji\}</.test(center) && !/>\{detail\.emoji\}</.test(center) && !/>\{tool\.emoji\}</.test(detail))

section('C. CSS：纸语变量 / 层级 / 对齐 / 语义色（真解析规则块）')
ok('C1 弹层用 .gt-mask + .gt-dialog，不再有深色内联样式对象',
  !!exact(rules, '.gt-mask') && !!exact(rules, '.gt-dialog') &&
  center.indexOf('const MASK') < 0 && center.indexOf('style={MASK}') < 0 && center.indexOf('style={BOX}') < 0)
const dialog = exact(rules, '.gt-dialog')
ok('C2 弹层背景 / 边框 / 文字 / 阴影全部走设计系统变量',
  !!dialog && /var\(--bg-1\)/.test(dialog.body) && /var\(--border\)/.test(dialog.body) &&
  /var\(--text\)/.test(dialog.body) && /var\(--shadow\)/.test(dialog.body))
ok('C3 弹层三段式布局（头 / 可滚动正文 / 底栏），正文 min-height:0 不撑破',
  !!exact(rules, '.gt-dialog-head') && !!exact(rules, '.gt-dialog-body') && !!exact(rules, '.gt-dialog-foot') &&
  /flex:\s*1 1 auto/.test(exact(rules, '.gt-dialog-body').body) &&
  /min-height:\s*0/.test(exact(rules, '.gt-dialog-body').body))
const catActive = exact(rules, '.gt-cat.is-active')
ok('C4 分类卡选中态与侧栏同源：accent 左竖条 + accent-soft 浅底',
  !!catActive && /border-left-color:\s*var\(--accent\)/.test(catActive.body) &&
  /var\(--accent-soft\)/.test(catActive.body))
const grid = exact(rules, '.gt-grid')
ok('C5 磁贴网格 minmax(238px,1fr)，不再 180px 挤到徽标换行',
  !!grid && /minmax\(238px,\s*1fr\)/.test(grid.body) &&
  /\.cards\s*\{[^}]*minmax\(180px/.test(raw.globalCss))
const tile = exact(rules, '.gt-tile')
ok('C6 磁贴纵向 stack、min-width:0、hover 才用 accent 竖条',
  !!tile && /flex-direction:\s*column/.test(tile.body) && /min-width:\s*0/.test(tile.body) &&
  !!exact(rules, '.gt-tile:hover') && /border-left-color:\s*var\(--accent\)/.test(exact(rules, '.gt-tile:hover').body))
ok('C7 图标座 30×30 且清掉 .ico-accent 默认右距（不挤歪名称）',
  !!exact(rules, '.gt-ico') && /width:\s*30px/.test(exact(rules, '.gt-ico').body) &&
  !!exact(rules, '.gt-ico .ico-accent') && /margin-right:\s*0/.test(exact(rules, '.gt-ico .ico-accent').body))
ok('C8 键值行 92px 标签 + minmax(0,1fr) 内容；窄窗口退化单列',
  !!exact(rules, '.gt-kv') && /grid-template-columns:\s*92px minmax\(0,\s*1fr\)/.test(exact(rules, '.gt-kv').body) &&
  /\.gt-kv\s*\{\s*grid-template-columns:\s*1fr/.test(mediaBody(raw.css, '@media (max-width: 760px)')))
ok('C9 除遮罩外零硬编码色（无 #hex / rgb()），主题色一律 var()',
  rules.filter(r => r.selector !== '.gt-mask').every(r =>
    !/#[0-9a-fA-F]{3,8}\b/.test(r.body) && !/rgba?\(/.test(r.body)) &&
  /rgba\(0,\s*0,\s*0,\s*\.46\)/.test(exact(rules, '.gt-mask').body) &&
  !/#[0-9a-fA-F]{3,8}\b/.test(cssClean))
ok('C10 页面零内联硬编码色 / 零微信绿 / 零深色弹层',
  ['#1c1c33', '#e8e8f0', '#07c160', '#e6a23c', 'rgba(7,193,96', 'borderLeft:']
    .every(s => center.indexOf(s) < 0))
ok('C11 .gt-* 命名空间不污染其它页面（所有选择器都带 .gt- 或页面作用域前缀）',
  rules.every(r => r.selector.indexOf('.gt-') >= 0 || r.selector.indexOf('.page-group-') >= 0 ||
    r.selector.indexOf('@media') >= 0))
ok('C12 状态徽标在磁贴里不可点、用中性默认（错误红只留给真错误）',
  !!exact(rules, '.gt-tile-head .badge') && /cursor:\s*default/.test(exact(rules, '.gt-tile-head .badge').body) &&
  center.indexOf("s === ST_MODULE ? 'warn' : ''") >= 0)
ok('C13 详情页 .field 局部增强：标签 92px 可换行、控件 min-width:0、说明独占行',
  !!exact(rules, '.page-group-tool-detail .field') &&
  /flex-wrap:\s*wrap/.test(exact(rules, '.page-group-tool-detail .field').body) &&
  !!exact(rules, '.page-group-tool-detail .field > label') &&
  /white-space:\s*normal/.test(exact(rules, '.page-group-tool-detail .field > label').body) &&
  !!exact(rules, '.page-group-tool-detail .field > .meta'))

section('D. vm 真跑渲染树（结构 / 文本 / 图标 / 弹层）')
const calls = [], navCalls = [], modalCalls = [], clipCalls = []
const h = (type, props, ...children) => {
  if (typeof type === 'function' && type.__isIco) return type(props || {})
  return { type, props: props || {}, children }
}
function Ico(props) { return { type: 'ico', props, children: [] } }
Ico.__isIco = true
const wxStub = {
  showModal: async o => { modalCalls.push(o); return { confirm: false } },
  showToast: o => clipCalls.push(o),
  setClipboardData: o => { clipCalls.push(o); if (o.success) o.success() },
  setStorageSync: () => {},
  getStorageSync: () => ''
}
const stubs = {
  react: { createElement: h, Fragment: 'fragment', default: { createElement: h } },
  '@/components/Icon': { Ico, iconNode: v => h('ico-inline', { icon: v }) },
  '@/wx/page-runtime': { Page: spec => spec },
  '@/wx': { wx: wxStub },
  '@/wx/bridge': { getRouter: () => ({ navigate: n => navCalls.push(n && n.url) }) },
  '@/lib/api': {
    call: async action => {
      calls.push(action)
      if (action === 'mybot/check') return { ok: true, data: { hasBot: true, appId: '1903408736' } }
      if (action === 'grouptool/state') return { ok: true, data: { statuses: { lottery: 'configured', pet: 'module' }, enabled: 2 } }
      if (action === 'grouptool/config_get') return { ok: true, data: { config: { times: 3 }, schema: [{ key: 'times', label: '次数', type: 'number' }] } }
      return { ok: true, data: {} }
    },
    callAuto: async action => { calls.push(action); return { ok: true, data: {} } }
  },
  '@/data/groupTools': tools,
  './group-tools.css': {}
}
let spec = null, detailSpec = null
try {
  spec = runTs(raw.center, 'GroupTools.page.tsx', stubs).GroupToolsPage
  detailSpec = runTs(raw.detail, 'GroupToolDetail.page.tsx', stubs).GroupToolDetailPage
} catch (e) { ok('D0 两个页面都能在 vm 里真跑', false, e.message) }
// 阈值按真实 spec 键数取证（中心页 15 / 详情页 12），不拍脑袋写 18：
// 断言过高的假失败会逼着人往页面里塞无用方法。
ok('D0 两个页面都能在 vm 里真跑（中心页 ≥14 / 详情页 ≥11，且 render 是函数）',
  !!spec && Object.keys(spec).length >= 14 && typeof spec.render === 'function' &&
  !!detailSpec && Object.keys(detailSpec).length >= 11 && typeof detailSpec.render === 'function',
  spec && detailSpec ? [Object.keys(spec).length, Object.keys(detailSpec).length] : 'vm 失败')
if (!spec || !detailSpec) {
  console.log('\n=== 结果：页面 vm 真跑失败，后续断言无意义 ===')
  process.exit(1)
}

function fakeThis(over) {
  const patches = []
  const data = Object.assign({}, spec.data, over || {})
  const t = Object.assign({}, spec, {
    data,
    setData(patch) { patches.push(patch); Object.keys(patch).forEach(k => { data[k] = patch[k] }) },
    patches
  })
  return t
}
function collect(root) {
  const nodes = [], texts = []
  function walk(n) {
    if (n === null || n === undefined || typeof n === 'boolean') return
    if (Array.isArray(n)) { n.forEach(walk); return }
    if (typeof n === 'string' || typeof n === 'number') { texts.push(String(n)); return }
    if (typeof n === 'object' && (n.props || n.type)) {
      nodes.push(n)
      if (n.children) n.children.forEach(walk)
      if (n.props && n.props.children) walk(n.props.children)
    }
  }
  walk(root)
  return { nodes, texts }
}
function cls(n) { return String((n.props && n.props.className) || '') }
function ofClass(C, c) { return C.nodes.filter(n => cls(n).split(/\s+/).indexOf(c) >= 0) }
function ctxFor(t) { return Object.assign({}, spec, { data: t.data }) }
const base = fakeThis({ loaded: true, stateLoaded: true, botChecked: true, botAppId: '1903408736', enabled: 2, statuses: { lottery: '已配置', pet: '已有模块' } })
const tree = collect(spec.render.call(base, ctxFor(base)))
ok('D1 真跑根节点是 .page-group-tools，节点数 ≥ 100',
  tree.nodes.length >= 100 && cls(tree.nodes[0]) === 'page-group-tools', tree.nodes.length)
ok('D2 4 个分类卡 / 4 个页签 / 当前分类 8 个磁贴',
  ofClass(tree, 'gt-cat').length === 4 && ofClass(tree, 'tab').length === 4 && ofClass(tree, 'gt-tile').length === 8,
  { cat: ofClass(tree, 'gt-cat').length, tab: ofClass(tree, 'tab').length, tile: ofClass(tree, 'gt-tile').length })
ok('D3 每个磁贴都有「图标+名称+状态」头、说明、指令、页码四层结构',
  ofClass(tree, 'gt-tile').every(t => {
    const sub = collect(t)
    return ['gt-tile-head', 'gt-tile-desc', 'gt-tile-cmd', 'gt-tile-foot'].every(c => ofClass(sub, c).length === 1) &&
      sub.nodes.filter(n => n.type === 'ico').length >= 1
  }))
ok('D4 每个分类卡都有图标座 / 名称 / 计数 / 说明（不再 btn-row 横排挤压）',
  ofClass(tree, 'gt-cat').every(c => {
    const sub = collect(c)
    return ofClass(sub, 'gt-ico').length === 1 && ofClass(sub, 'gt-cat-name').length === 1 &&
      ofClass(sub, 'gt-count').length === 1 && ofClass(sub, 'gt-cat-desc').length === 1 &&
      ofClass(sub, 'btn-row').length === 0
  }))
const icoNodes = tree.nodes.filter(n => n.type === 'ico')
ok('D5 渲染树里的线性图标节点 ≥ 20，且每个 icon 值都能解析成登记图标名',
  icoNodes.length >= 20 && icoNodes.every(n => {
    const nm = nameOf(n.props.icon)
    return !!nm && ICON_NAMES.indexOf(nm) >= 0
  }), { count: icoNodes.length, bad: icoNodes.filter(n => !nameOf(n.props.icon)).map(n => n.props.icon) })
ok('D6 渲染树文本节点零彩色 emoji（图标不是靠文本渲染的）',
  tree.texts.every(t => emojiHits(t).length === 0),
  tree.texts.filter(t => emojiHits(t).length).slice(0, 5))
ok('D7 渲染树零内联颜色样式（唯一内联是进度条宽度）',
  tree.nodes.every(n => {
    const s = n.props && n.props.style
    if (!s) return true
    const flat = JSON.stringify(s)
    return flat.indexOf('#') < 0 && flat.indexOf('rgb') < 0 && flat.indexOf('borderLeft') < 0
  }))
ok('D8 状态徽标语义：已配置 ok / 已有模块 warn / 待配置中性，且错误红只用于真错误',
  spec.badgeCls.call(ctxFor(base), '已配置') === 'ok' &&
  spec.badgeCls.call(ctxFor(base), '已有模块') === 'warn' &&
  spec.badgeCls.call(ctxFor(base), '待配置') === '' &&
  ofClass(tree, 'badge').filter(n => cls(n).trim() === 'badge').length >= 1)
ok('D9 列表页不再出现小程序内部 fc-* 类名与「小程序路径：」',
  tree.texts.every(t => t.indexOf('fc-') < 0 && t.indexOf('小程序路径：') < 0 &&
    t.indexOf('原小程序页面') < 0))

const withDetail = fakeThis(Object.assign({}, base.data, { detailId: 'lottery' }))
const dTree = collect(spec.render.call(withDetail, ctxFor(withDetail)))
const lottery = tools.ALL_TOOLS.filter(t => t.id === 'lottery')[0]
ok('D10 打开详情真跑出 .gt-mask / .gt-dialog，各 1 个',
  ofClass(dTree, 'gt-mask').length === 1 && ofClass(dTree, 'gt-dialog').length === 1)
ok('D11 弹层保留 detail 全文 / 4 条亮点 / 3 行键值 / 指令与路径',
  dTree.texts.indexOf(lottery.detail) >= 0 && ofClass(dTree, 'gt-highlights').length === 1 &&
  collect(ofClass(dTree, 'gt-highlights')[0]).nodes.filter(n => n.type === 'li').length === lottery.highlights.length &&
  ofClass(dTree, 'gt-kv').length === 3 && dTree.texts.indexOf(lottery.cmd) >= 0 &&
  dTree.texts.indexOf(lottery.path) >= 0 && dTree.texts.indexOf('原小程序页面') >= 0)
ok('D12 弹层保留「打开设置 / 复制指令」与禁用门控语义',
  dTree.texts.some(t => t.indexOf('打开设置') >= 0) && dTree.texts.some(t => t.indexOf('复制指令') >= 0) &&
  dTree.nodes.some(n => n.props && n.props.onClick === spec.openSettings && n.props.disabled === false))
const needBotInst = fakeThis(Object.assign({}, base.data, { needBot: true, detailId: 'lottery' }))
const needBotTree = collect(spec.render.call(needBotInst, ctxFor(needBotInst)))
ok('D13 needBot 时打开设置按钮真被禁用（不是只改文案）',
  needBotTree.nodes.some(n => n.props && n.props.onClick === spec.openSettings && n.props.disabled === true) &&
  ofClass(needBotTree, 'is-warn').length >= 1)
ok('D14 遮罩点击关闭，弹层内部 stopPropagation 不冒泡',
  ofClass(dTree, 'gt-mask')[0].props.onClick === spec.closeDetail &&
  typeof ofClass(dTree, 'gt-dialog')[0].props.onClick === 'function')

// 详情页渲染树（系统性收口：头部图标 / 表单 / 日志契约仍在）
function fakeDetail(over) {
  const data = Object.assign({}, detailSpec.data, over || {})
  return Object.assign({}, detailSpec, { data, setData(p) { Object.keys(p).forEach(k => { data[k] = p[k] }) } })
}
const dt = fakeDetail({ toolId: 'lottery', loading: false, configLoaded: true, configFields: [{ key: 'times', label: '次数', type: 'number', value: 3 }], form: { times: 3 }, logsLoaded: true, logs: [] })
const dtree = collect(detailSpec.render.call(dt, Object.assign({}, detailSpec, { data: dt.data })))
ok('D15 详情页头部线性图标 + 表单 .field/.input + 日志区仍在',
  dtree.nodes.filter(n => n.type === 'ico').length >= 2 &&
  ofClass(dtree, 'gt-detail-head').length === 1 && ofClass(dtree, 'field').length >= 1 &&
  ofClass(dtree, 'input').length >= 1 &&
  dtree.texts.indexOf('原小程序页面：') >= 0 && dtree.texts.every(t => t.indexOf('fc-') < 0))
ok('D16 详情页 notFound 分支仍如实报错',
  (() => {
    const nf = fakeDetail({ notFound: true, toolId: 'nope' })
    const t2 = collect(detailSpec.render.call(nf, Object.assign({}, detailSpec, { data: nf.data })))
    return t2.texts.some(t => t.indexOf('未找到工具') >= 0)
  })())

section('E. 功能链路不回归（vm 真跑方法 / 接口载荷）')
const t1 = fakeThis()
spec.switchCat.call(t1, { currentTarget: { dataset: { cat: 'data' } } })
ok('E1 点分类卡真改 activeCat', t1.data.activeCat === 'data', t1.data.activeCat)
spec.openDetail.call(t1, { currentTarget: { dataset: { id: 'music' } } })
spec.closeDetail.call(t1)
ok('E2 打开 / 关闭详情真改 detailId', t1.patches.some(p => p.detailId === 'music') && t1.data.detailId === '')
ok('E3 statusOf 从 statuses 取值，缺值回落「待配置」',
  spec.statusOf.call(ctxFor(base), 'lottery') === '已配置' &&
  spec.statusOf.call(ctxFor(base), 'music') === '待配置')
spec.copyCmd.call(fakeThis({ detailId: 'lottery' }))
ok('E4 复制指令真调 setClipboardData 且带群内指令',
  clipCalls.some(c => c.data === '抽卡') || clipCalls.some(c => c.title === '已复制指令'), clipCalls.length)
navCalls.length = 0
spec.openSettings.call(fakeThis({ detailId: 'lottery' }))
ok('E5 绑定机器人时真跳 /group/tool?id=lottery',
  navCalls.some(u => String(u).indexOf('/group/tool?id=lottery') >= 0), navCalls)
modalCalls.length = 0
spec.openSettings.call(fakeThis({ detailId: 'lottery', needBot: true }))
ok('E6 未绑定机器人时弹窗拦截，不跳转',
  modalCalls.length === 1 && String(modalCalls[0].title).indexOf('未绑定机器人') >= 0)
calls.length = 0
const tLoad = fakeThis()
;(async () => {
  await spec.load.call(tLoad)
  ok('E7 load 三路并行真实调用 mybot/check / grouptool/state / grouptool/catalog',
    ['mybot/check', 'grouptool/state', 'grouptool/catalog'].every(a => calls.indexOf(a) >= 0), calls)
  ok('E8 load 真写回状态：enabled=2、statuses、botAppId、needBot=false',
    tLoad.data.enabled === 2 && tLoad.data.statuses.lottery === '已配置' &&
    tLoad.data.botAppId === '1903408736' && tLoad.data.needBot === false && tLoad.data.stateLoaded === true,
    { enabled: tLoad.data.enabled, needBot: tLoad.data.needBot })
  const tFail = fakeThis()
  calls.length = 0
  const savedCall = stubs['@/lib/api'].call
  stubs['@/lib/api'].call = async () => ({ ok: false, message: '后端不可用' })
  await spec.load.call(tFail)
  stubs['@/lib/api'].call = savedCall
  ok('E9 三路全失败时如实显示错误 + 状态未加载（不写死假数据）',
    tFail.data.stateLoaded === false && tFail.data.enabled === 0 &&
    String(tFail.data.error).indexOf('后端不可用') >= 0 && String(tFail.data.note).indexOf('未加载') >= 0,
    { error: tFail.data.error, note: tFail.data.note })
  ok('E10 数据契约：TOOL_TOTAL 由 ALL_TOOLS 派生 = 23，toolById 可用',
    tools.TOOL_TOTAL === 23 && !!tools.toolById('lottery') && tools.toolByCmd('抽卡').id === 'lottery')
  ok('E11 详情页配置表单四类型与保存 / 试运行 / 日志契约仍在',
    ["'text'", "'number'", "'switch'", "'select'"].every(s => detail.indexOf(s) >= 0) &&
    detail.indexOf("'grouptool/config_set'") >= 0 && detail.indexOf("'grouptool/dispatch'") >= 0 &&
    detail.indexOf("'grouptool/logs'") >= 0 && detail.indexOf('className="grid"') >= 0)

  console.log('\n===============================================')
  if (fail === 0) console.log('[PASS] 全部通过：' + pass + ' 条断言')
  else {
    console.log('[FAIL] 失败 ' + fail + ' 条 / 共 ' + (pass + fail) + ' 条')
    fails.forEach(f => console.log('   - ' + f))
  }
  process.exit(fail === 0 ? 0 : 1)
})().catch(e => {
  console.log('[ERROR] 异步断言异常：' + (e && e.stack || e))
  process.exit(1)
})
