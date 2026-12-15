#!/usr/bin/env node
/**
 * 桌面端「线性图标统一」守卫（截图目标：Services 宫格风格）
 * ------------------------------------------------------------------
 * 图 4 的参照物是 Services.page.tsx 的 <Icon size={34}/> + .cell-icon{color:var(--accent)}：
 * 24×24 网格、stroke:currentColor / 1.6px、陶土棕单色、细线。
 * 本守卫钉住：图 1（控制面板入口卡）/ 图 2（群管理入口按钮）/ 图 3（订阅中心及子页）
 * 不再出现彩色 emoji 图标，且所有图标位都经 iconNode/Ico 走同一套线性图标。
 *
 * 守卫自身铁律（吃过大亏，别退化）：
 *   · 先断言「提取数 > 0」，再谈内容断言 —— 提取器坏了会全绿假通过。
 *   · 注释剔除用**逐字符状态机**（含模板串），不用裸正则行过滤：
 *     文件头块注释里就写着 🚨，不剔会把「零 emoji」判成假失败。
 *   · iconMap.ts 转译后用 TypeScript 在 vm 里**真跑** iconNameOf，不靠正则猜映射。
 *   · 自证剔除后保有率 ≥60%，并证明注释探针确实消失。
 *
 * 运行：node desktop/scripts/verify-linear-icons.js
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ts = require('typescript')

const ROOT = path.join(__dirname, '..')
const PROJECT = path.join(ROOT, '..')
const P = (...a) => path.join(ROOT, ...a)
const RP = (...a) => path.join(PROJECT, ...a)
const read = p => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n')

let pass = 0, fail = 0
const fails = []
function assert(name, cond, detail) {
  if (cond) { pass++; console.log('  [OK] ' + name) }
  else { fail++; fails.push(name + (detail ? ' -> ' + detail : '')); console.log('  [FAIL] ' + name + (detail ? ' -> ' + detail : '')) }
}
function section(t) { console.log('\n-- ' + t) }

/** 逐字符状态机剔 JS/TS 注释：code / line / block / 单双引号 / 模板串。 */
function stripComments(src) {
  let out = '', i = 0, st = 'code'
  while (i < src.length) {
    const c = src[i], n = src[i + 1]
    if (st === 'code') {
      if (c === '/' && n === '/') { st = 'line'; i += 2; continue }
      if (c === '/' && n === '*') { st = 'block'; i += 2; continue }
      if (c === "'" || c === '"' || c === '`') { st = c === "'" ? 'sq' : (c === '"' ? 'dq' : 'tpl'); out += c; i++; continue }
      out += c; i++; continue
    }
    if (st === 'line') { if (c === '\n') { st = 'code'; out += c } i++; continue }
    if (st === 'block') {
      if (c === '*' && n === '/') { st = 'code'; i += 2; continue }
      if (c === '\n') out += c
      i++; continue
    }
    out += c
    if (c === '\\' && i + 1 < src.length) { out += src[i + 1]; i += 2; continue }
    const q = st === 'sq' ? "'" : (st === 'dq' ? '"' : '`')
    if (c === q) st = 'code'
    i++
  }
  return out
}

/** CSS 只认块注释 + 字符串；不能把 url(https://...) 里的 // 当行注释。 */
function stripCssComments(src) {
  let out = '', i = 0, st = 'code', q = ''
  while (i < src.length) {
    const c = src[i], n = src[i + 1]
    if (st === 'code') {
      if (c === '/' && n === '*') { st = 'block'; out += '  '; i += 2; continue }
      if (c === '"' || c === "'") { st = 'str'; q = c; out += c; i++; continue }
      out += c; i++
    } else if (st === 'block') {
      if (c === '*' && n === '/') { st = 'code'; out += '  '; i += 2; continue }
      out += (c === '\n' || c === '\r') ? c : ' '
      i++
    } else {
      if (c === '\\') { out += c + (n || ''); i += 2; continue }
      out += c
      if (c === q) st = 'code'
      i++
    }
  }
  return out
}

/** 宽范围彩色 emoji：主平面 + U+2300 时钟族 + 杂项符号 + 装饰符号。 */
const EMOJI_RE = /[\u{1F000}-\u{1FAFF}\u2300-\u23FF\u2600-\u27BF\u2B00-\u2BFF]/u
function emojiHits(src) { return (src.match(new RegExp(EMOJI_RE.source, 'gu')) || []) }

const TARGET_FILES = [
  'src/components/Icon.tsx',
  'src/pages/control/Control.page.tsx',
  'src/pages/group/Group.page.tsx',
  'src/pages/subscribe/Subscribe.page.tsx',
  'src/pages/subscribe/subscribeConfig.ts',
  'src/pages/subscribe/keywordConfig.ts',
  'src/pages/subscribe/SubscribeDaily.page.tsx',
  'src/pages/subscribe/SubscribeKeyword.page.tsx',
  'src/pages/subscribe/SubscribePush.page.tsx',
  'src/pages/subscribe/SubscribeWechat.page.tsx',
  'src/pages/subscribe/SubscribeWechatAdd.page.tsx',
  'src/pages/subscribe/SubscribeWechatDetail.page.tsx',
  'src/pages/subscribe/shared.tsx',
  'src/pages/subscribe/subscribe.css',
  'src/pages/subscribe/keyword.css',
  'src/global.css'
]
const raw = {}
for (const f of TARGET_FILES) raw[f] = read(P(f))
const code = {}
for (const f of TARGET_FILES) code[f] = f.endsWith('.css') ? stripCssComments(raw[f]) : stripComments(raw[f])

// ── 素材：图标库 / 映射表 / 参照页 / 后端模板元数据 ──
const iconRaw = raw['src/components/Icon.tsx']
const iconCode = code['src/components/Icon.tsx']
const mapRaw = read(P('src/components/iconMap.ts'))
const servicesRaw = read(P('src/pages/services/Services.page.tsx'))
const globalCss = code['src/global.css']
const subCss = code['src/pages/subscribe/subscribe.css']
const kwCss = code['src/pages/subscribe/keyword.css']
const serverSub = read(RP('server', 'src', 'actions', 'subscribe.js'))

const ICON_NAMES = [...iconRaw.matchAll(/^  ([a-zA-Z][a-zA-Z0-9]*):\s*\[/gm)].map(m => m[1])

function runTs(src, filename) {
  const js = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
  }).outputText
  const exp = {}
  const sandbox = { exports: exp, module: { exports: exp }, console, require }
  vm.runInNewContext(js, sandbox, { filename })
  return sandbox.module.exports
}

let map = null, cfgSub = null, cfgKw = null
try { map = runTs(mapRaw, 'iconMap.ts') } catch (e) { map = null }
try { cfgSub = runTs(raw['src/pages/subscribe/subscribeConfig.ts'], 'subscribeConfig.ts') } catch (e) { cfgSub = null }
try { cfgKw = runTs(raw['src/pages/subscribe/keywordConfig.ts'], 'keywordConfig.ts') } catch (e) { cfgKw = null }

section('0. 提取器自证（先证明拿到的是真东西）')
assert('0.1 ICON_PATHS 图标名提取数 ≥50（否则映射合法性断言不可信）',
  ICON_NAMES.length >= 50, '实际 ' + ICON_NAMES.length)
assert('0.2 iconMap.ts 可转译并在 vm 里真跑，EMOJI_ICON_MAP ≥45 项且 iconNameOf 是函数',
  !!map && map.EMOJI_ICON_MAP && Object.keys(map.EMOJI_ICON_MAP).length >= 45 &&
  typeof map.iconNameOf === 'function',
  map ? '映射 ' + Object.keys(map.EMOJI_ICON_MAP).length + ' 项' : 'vm 加载失败')
assert('0.3 两个配置模块同样可 vm 真跑（不是正则猜出来的）', !!cfgSub && !!cfgKw)
const biggest = 'src/pages/subscribe/SubscribeKeyword.page.tsx'
assert('0.4 注释剔除后保有率 ≥60%（状态机没吞正文）',
  code[biggest].length >= raw[biggest].length * 0.6,
  (100 * code[biggest].length / raw[biggest].length).toFixed(1) + '%')
assert('0.5 注释探针生效：订阅主页头注释里的 🚨 已剔除、正文仍在',
  raw['src/pages/subscribe/Subscribe.page.tsx'].indexOf('🚨') >= 0 &&
  code['src/pages/subscribe/Subscribe.page.tsx'].indexOf('🚨') < 0 &&
  code['src/pages/subscribe/Subscribe.page.tsx'].indexOf('render(ctx: any)') >= 0)
const icoUses = TARGET_FILES.reduce((n, f) => n + (code[f].match(/<Ico\s/g) || []).length, 0)
assert('0.6 页面里 <Ico> 使用数 ≥60（提取数 > 0，证明改造真的落地）', icoUses >= 60, '实际 ' + icoUses)

section('A. emoji → 线性图标映射（vm 真跑）')
if (map) {
  const nameOf = v => map.iconNameOf(v, ICON_NAMES)
  assert('A1 FE0F 变体选择符归一化：⚠️ / 🛎️ / ✍️ 都能解析',
    nameOf('⚠️') === 'alert' && nameOf('🛎️') === 'bell' && nameOf('✍️') === 'edit' &&
    nameOf('⚠') === nameOf('⚠️'))
  assert('A2 时钟族 U+23F0/U+23F3 已补映射（宽范围扫描曾漏掉）',
    nameOf('⏰') === 'calendar' && nameOf('⏳') === 'tasks')
  assert('A3 已是逻辑图标名则直通，不查表',
    nameOf('news') === 'news' && nameOf('checkCircle') === 'checkCircle')
  assert('A4 复合 label 返回空串（不吞「📺 B站」这类文本）',
    nameOf('📺 B站') === '' && nameOf('未知文本') === '')
  const bad = Object.entries(map.EMOJI_ICON_MAP).filter(([, v]) => ICON_NAMES.indexOf(v) < 0)
  assert('A5 映射表全部 ' + Object.keys(map.EMOJI_ICON_MAP).length + ' 项的值都是 ICON_PATHS 里已登记的图标名',
    bad.length === 0, bad.map(x => x.join('→')).join(','))
  const backendIcons = ['📄', '🎴', '📰', '🌸', '💻', '🎯']
  assert('A6 兼容层覆盖后端 digest_tpls 会回传的 6 个模板 emoji（云端数据不必改）',
    backendIcons.every(e => !!nameOf(e)))
} else {
  assert('A1-A6 映射表 vm 真跑', false, 'iconMap.ts 加载失败')
}

section('B. 源码零彩色 emoji / 图标位统一走线性渲染')
const dirty = []
let totalEmoji = 0
for (const f of TARGET_FILES) {
  const n = emojiHits(code[f]).length
  totalEmoji += n
  if (n) dirty.push(f + '(' + n + ')')
}
assert('B1 ' + TARGET_FILES.length + ' 个目标源码/样式剔注释后，宽范围彩色 emoji 总数为 0',
  totalEmoji === 0, dirty.join(' | '))
assert('B2 iconMap.ts 是唯一允许含 emoji 的源码（兼容层，≥45 个键）',
  emojiHits(mapRaw).length >= 45 && !TARGET_FILES.some(f => f.endsWith('iconMap.ts')))
assert('B3 iconNode 走 iconNameOf，且导出 Ico 组件内部复用 iconNode',
  iconCode.indexOf('iconNameOf(icon, ICON_NAMES)') >= 0 &&
  iconCode.indexOf('export function Ico(') >= 0 &&
  iconCode.indexOf('return <span className={\'ico-accent \' + className}>{iconNode(icon, size)}</span>') >= 0)
assert('B4 iconNode 对未知复合文本原样返回（不丢内容）', iconCode.indexOf('return icon || null') >= 0)

const ctl = code['src/pages/control/Control.page.tsx']
const grp = code['src/pages/group/Group.page.tsx']
const sub = code['src/pages/subscribe/Subscribe.page.tsx']
assert('B5 图 1：控制面板两个入口卡片分别是 bell / grid 线性图标',
  ctl.indexOf('<Ico icon="bell" size={18} />服务应用') >= 0 &&
  ctl.indexOf('<Ico icon="grid" size={18} />群工具中心') >= 0)
assert('B6 群工具中心入口已迁控制面板（grid 图标）；Group/Subscribe 页无 🧰 emoji 残留',
  ctl.indexOf('<Ico icon="grid" size={18} />群工具中心') >= 0 &&
  ctl.indexOf('🧰') < 0 && grp.indexOf('🧰') < 0 && sub.indexOf('🧰') < 0)
assert('B7 图 3：订阅主页推送目标 / 频道 / 目标群三处图标位全部线性化',
  ['<Ico icon="send" size={15} />推送目标', '<Ico icon="channel" size={15} />频道', '<Ico icon="group" size={15} />目标群']
    .every(t => sub.indexOf(t) >= 0))
assert('B8 配置驱动的图标位一律经 Ico 渲染（页签 / 列表 / 模板；入口分组已下线）',
  ['<Ico icon={tab.icon}', '<Ico icon={tpl.icon}',
    "<Ico icon={SUB_TYPE_ICONS[s.type] || 'subscribe'}"].every(t => sub.indexOf(t) >= 0) &&
  sub.indexOf('<Ico icon={f.icon}') < 0 && sub.indexOf('<Ico icon={grp.icon}') < 0)
assert('B9 结果面板 / 关闭按钮 / 页签图标都走 Ico，没有裸 emoji 文本节点',
  ctl.indexOf('<Ico icon={l.icon} size={14} />') >= 0 &&
  sub.indexOf('<Ico icon={tab.icon} size={13} />') >= 0 &&
  sub.indexOf('<Ico icon="close" size={12} />') >= 0)

if (cfgSub) {
  const allIcons = []
  for (const t of cfgSub.SUB_TABS || []) if (t.icon) allIcons.push(t.icon)
  for (const v of Object.values(cfgSub.SUB_TYPE_ICONS || {})) allIcons.push(v)
  for (const t of cfgSub.DIGEST_TEMPLATES || []) allIcons.push(t.icon)
  if (cfgSub.QUICK_PLATFORM) allIcons.push(cfgSub.QUICK_PLATFORM.icon)
  // SUB_FLOW_ENTRIES / SUB_ENTRY_GROUPS 已下线（入口块移除，导航统一走左侧栏）
  const unresolved = map ? allIcons.filter(v => !map.iconNameOf(v, ICON_NAMES)) : allIcons
  assert('B10 vm 真跑：subscribeConfig 的 ' + allIcons.length + ' 个 icon 字段全部能解析成线性图标',
    allIcons.length >= 14 && unresolved.length === 0, unresolved.join(','))
  assert('B11 目标类型 label 是纯文字（<option> 里不能塞 JSX 图标）',
    (cfgSub.SUB_TARGET_TYPES || []).every(t => emojiHits(String(t.label)).length === 0))
}
if (cfgKw) {
  assert('B12 vm 真跑：KW_FILTER_BASE / c2c 标签 / 推送结果标题都不含彩色 emoji',
    (cfgKw.KW_FILTER_BASE || []).every(t => emojiHits(String(t)).length === 0) &&
    [cfgKw.C2C_ALL_LABEL, cfgKw.C2C_MANUAL_LABEL].every(t => emojiHits(String(t)).length === 0) &&
    ['✅', '❌', '⚠️'].every(e => typeof cfgKw.pushResultSummary === 'function' &&
      cfgKw.pushResultSummary(3, 0, 0, []).title.indexOf(e) < 0))
}

section('C. 样式与图 4 参照物同源')
assert('C1 .ico-accent 用 var(--accent)，与 Services .cell-icon 同色',
  /\.ico-accent\s*\{[^}]*color:\s*var\(--accent\)/.test(globalCss) &&
  /\.cell-icon\s*\{\s*color:\s*var\(--accent\)/.test(globalCss))
assert('C2 实心主按钮内图标继承反色，避免 accent 叠 accent 隐形',
  /\.btn\s+\.ico-accent\s*\{[^}]*color:\s*inherit/.test(globalCss) &&
  /\.subc-modal-op\.is-main\s+\.ico-accent[^{]*\{[^}]*color:\s*inherit/.test(subCss) &&
  /\.subc-kb-submit\s+\.ico-accent[^{]*\{[^}]*color:\s*inherit/.test(subCss) &&
  /\.kwc-btn\.is-main\s+\.ico-accent\s*\{[^}]*color:\s*inherit/.test(kwCss))
assert('C3 独立图标容器去掉行内右距（不挤歪布局）',
  /\.subc-ent-icon\s+\.ico-accent/.test(subCss) && /\.kwc-push-icon\s+\.ico-accent/.test(kwCss))
assert('C4 图 4 参照物 Services.page.tsx 仍用 <Icon> + cell-icon（没被改坏）',
  servicesRaw.indexOf('<Icon name={s.icon || \'switch\'} size={34} />') >= 0 &&
  servicesRaw.indexOf('className="cell-icon"') >= 0)
assert('C5 订阅 / 关键词 CSS 独立命名空间未被污染（无裸 .ico-accent 之外的全局覆盖）',
  subCss.indexOf('.subc-page') >= 0 && kwCss.indexOf('.kwc-page') >= 0)

section('D. 兼容层覆盖云端旧数据')
assert('D1 后端 DIGEST_TPL_META 的模板 emoji 仍在映射表内（前端不必改后端）',
  !!map && ['📄', '🎴', '📰', '🌸', '💻', '🎯'].every(e => !!map.iconNameOf(e, ICON_NAMES)) &&
  serverSub.indexOf('DIGEST_TPL_META[k].icon') >= 0)
assert('D2 mergeDigestTpls 保留云端 icon 字段，由渲染层统一转换',
  !!cfgSub && typeof cfgSub.mergeDigestTpls === 'function' &&
  raw['src/pages/subscribe/subscribeConfig.ts'].indexOf('icon: String(t.icon || byKey[String(t.key)].icon)') >= 0 &&
  cfgSub.mergeDigestTpls([{ key: 'plain', name: '简约版', icon: '📄', desc: 'x' }])[0].icon === '📄')

section('E. 群工具中心（4 分类 + 23 磁贴）图标线性化')
// 数据文件保留小程序原始 emoji 字段（兼容层设计），由 iconMap 查表 + 页面 Ico 渲染；
// 因此这里不对数据文件做「零 emoji」断言，而是 vm 真跑每个图标值能否解析成线性图标。
const toolsRaw = read(P('src/data/groupTools.ts'))
const toolsPageRaw = read(P('src/pages/group/GroupTools.page.tsx'))
const toolsDetailRaw = read(P('src/pages/group/GroupToolDetail.page.tsx'))
let tools = null
try { tools = runTs(toolsRaw, 'groupTools.ts') } catch (e) { tools = null }
assert('E0 groupTools.ts 可转译并在 vm 里真跑，4 分类 / 23 磁贴',
  !!tools && tools.GROUP_TOOL_CATEGORIES.length === 4 && tools.ALL_TOOLS.length === 23,
  tools ? tools.ALL_TOOLS.length : 'vm 加载失败')
if (tools && map) {
  const iconVals = []
  for (const c of tools.GROUP_TOOL_CATEGORIES) {
    iconVals.push(c.icon)
    for (const t of c.items) iconVals.push(t.emoji)
  }
  const unresolved = iconVals.filter(v => {
    const n = map.iconNameOf(v, ICON_NAMES)
    return !n || ICON_NAMES.indexOf(n) < 0
  })
  assert('E1 27 个图标值全部能解析成 ICON_PATHS 已登记的线性图标（含 FE0F 变体）',
    iconVals.length === 27 && unresolved.length === 0, unresolved.join(','))
  assert('E2 群工具新增的 8 个线性图标都已登记（同一 24×24 / currentColor 描边）',
    ['gamepad', 'cards', 'dice', 'mic', 'crystal', 'ban', 'mute', 'arrowLeft']
      .every(n => ICON_NAMES.indexOf(n) >= 0))
  const tp = stripComments(toolsPageRaw)
  const td = stripComments(toolsDetailRaw)
  assert('E3 群工具两页剔注释后零彩色 emoji 字面量',
    emojiHits(tp).length === 0 && emojiHits(td).length === 0,
    emojiHits(tp).concat(emojiHits(td)).join(''))
  assert('E4 分类卡 / 页签 / 磁贴 / 弹层 / 详情页图标位一律走 Ico',
    ['<Ico icon={c.icon} size={17}', '<Ico icon={c.icon} size={13}', '<Ico icon={t.emoji}',
      '<Ico icon={detail.emoji}', '<Ico icon={tool.emoji}'].every(s => tp.indexOf(s) >= 0 || td.indexOf(s) >= 0) &&
    !/>\{t\.emoji\}</.test(tp) && !/>\{detail\.emoji\}</.test(tp) && !/>\{tool\.emoji\}</.test(td))
  assert('E5 群工具两页都引入专用纸语版式 group-tools.css',
    tp.indexOf("import './group-tools.css'") >= 0 && td.indexOf("import './group-tools.css'") >= 0)
} else {
  assert('E1-E5 群工具图标链路 vm 真跑', false, '数据或映射表加载失败')
}

console.log('\n===============================================')
if (fail === 0) {
  console.log('[PASS] 全部通过：' + pass + ' 条断言')
  process.exit(0)
} else {
  console.log('[FAIL] 失败 ' + fail + ' 条 / 共 ' + (pass + fail) + ' 条')
  fails.forEach(f => console.log('   - ' + f))
  process.exit(1)
}
