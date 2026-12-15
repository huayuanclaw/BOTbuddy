'use strict'
// 守卫：订阅中心「每日早报」的版式层级 / 对齐 / 内容组织。
//
// 实测现象（2026-11-06 16:07）：截图 1 页头 markdown 星号裸露；截图 2 模块胶囊
//   被压成竖条、分类名飘在中间、全选/全不选被挤到卡片左下角、说明被横向裁掉。
// 根因：把 global.css 的 .field（单行 flex、标签固定 64px、不换行）当多行表单用，
//   还把 7 个分类 .field 嵌进另一个 .field；.grid 是 <table> 皮肤并不分栏；
//   .badge.bad 把「未选中 / 已存在」画成错误红。
// 修法：复用 push.css 的 .psh-*（与定时推送页修好后的截图同款），daily.css 只放
//   页面专属的时段卡 / 日志 / 状态语义色；一行一分类、胶囊整词折行、窄屏单列。
// 跑法：cd E:/Desktop/BOTbuddy && node desktop/scripts/verify-daily-layout.js

const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ts = require('typescript')

const DESKTOP = path.join(__dirname, '..')
const ROOT = path.join(DESKTOP, '..')
const R = p => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')

const pageRaw = R('desktop/src/pages/subscribe/SubscribeDaily.page.tsx')
const dailyCssRaw = R('desktop/src/pages/subscribe/daily.css')
const pushCssRaw = R('desktop/src/pages/subscribe/push.css')
const wechatRaw = R('desktop/src/pages/subscribe/SubscribeWechat.page.tsx')
const smokeRaw = R('desktop/scripts/smoke-p5-ui.js')
const globalCssRaw = R('desktop/src/global.css')

let pass = 0, fail = 0
const fails = []
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else {
    fail++; fails.push(name)
    console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra).slice(0, 320)))
  }
}

// 逐字符状态机剔注释：保留字符串里的 // 与 /*，绝不整段吞代码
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
function exactRule(rules, sel) { return rules.filter(r => r.selector === sel)[0] }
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

const page = stripComments(pageRaw)
const wechat = stripComments(wechatRaw)
const rulesDaily = cssRules(stripComments(dailyCssRaw))
const rulesPush = cssRules(stripComments(pushCssRaw))

console.log('\n=== A. 守卫自身不骗人（先断言提取数 > 0）===')
ok('A1 剔注释后页面保有率 ≥60%（状态机没吞正文）',
  page.length / pageRaw.length >= 0.6, { raw: pageRaw.length, clean: page.length })
ok('A2 daily.css 真解析出规则块 ≥ 12 条', rulesDaily.length >= 12, rulesDaily.length)
ok('A3 push.css 真解析出规则块 ≥ 30 条（复用的是真样式）', rulesPush.length >= 30, rulesPush.length)
const sdlRules = rulesDaily.filter(r => r.selector.indexOf('.sdl-') >= 0 || r.selector.indexOf('.page-subscribe-daily') >= 0)
ok('A4 .sdl-* / 页面作用域规则提取数 ≥ 10 条', sdlRules.length >= 10, sdlRules.length)
ok('A5 注释探针已剔除（daily.css 文件头「逐字竖排」不进正文）',
  stripComments(dailyCssRaw).indexOf('逐字竖排') < 0)
ok('A6 全局 .field / .grid 的旧定义确实仍在（证明塌陷根因不是臆测）',
  /\.field\s*\{[^}]*display:\s*flex/.test(globalCssRaw) &&
  /\.grid\s*\{[^}]*border-collapse/.test(globalCssRaw))

console.log('\n=== B. 页面结构：塌陷根因不再复现 ===')
ok('B1 同时引入 push.css（通用网格）与 daily.css（页面专属）',
  page.indexOf("import './push.css'") >= 0 && page.indexOf("import './daily.css'") >= 0)
ok('B2 不再使用 className="field"（64px 固定标签 + 不换行 flex）', page.indexOf('className="field"') < 0)
ok('B3 不再使用 className="grid"（那是 <table> 皮肤，不分栏）', page.indexOf('className="grid"') < 0)
ok('B4 不再使用 .badge / .btn-row / .sub-actions（错误红底与横排挤压绝迹）',
  page.indexOf('badge') < 0 && page.indexOf('btn-row') < 0 && page.indexOf('sub-actions') < 0)
ok('B5 分类行改用 .psh-cat / .psh-mods（嵌套关系由 D 段渲染树再验）',
  page.indexOf('className="psh-cat"') >= 0 && page.indexOf('className="psh-mods"') >= 0)
ok('B6 模块区有独立 .psh-mods-head 与 .psh-mods-ops（计数/全选不再和分类挤一行）',
  page.indexOf('className="psh-mods-head"') >= 0 && page.indexOf('className="psh-mods-ops"') >= 0)
ok('B7 全选 / 全不选两个 data-all 都在且绑 setAllMods',
  (page.match(/data-all="[01]"/g) || []).length === 2 &&
  (page.match(/onClick={ctx\.setAllMods}/g) || []).length === 2)
ok('B8 分类胶囊放在 .psh-chips 里（整词不换行由 CSS 保证）',
  /className="psh-cat"[\s\S]{0,200}className="psh-chips"/.test(page))
ok('B9 页头说明不再写 markdown 星号、改成两段成行',
  page.indexOf('走**同一个生成器**') < 0 && (page.match(/psh-hint-line/g) || []).length === 2)
ok('B10 根容器与子导航契约不变（冒烟脚本依赖）',
  page.indexOf('className="page-subscribe-daily"') >= 0 &&
  page.indexOf('<SubNav active="/subscribe/daily" />') >= 0)
ok('B11 5 个 daily_report2/* action 契约齐全，且写操作走 callAuto',
  ["'daily_report2/get'", "'daily_report2/generate'", "'daily_report2/logs'",
    "'daily_report2/save'", "'daily_report2/send'"].every(s => page.indexOf(s) >= 0) &&
  /callAuto\('daily_report2\/save'/.test(page) && /callAuto\('daily_report2\/send'/.test(page))
ok('B12 预设按钮带 data-key 且绑 addPeriod；时段字段带 data-field',
  /data-key=\{p\.key\} onClick=\{ctx\.addPeriod\}/.test(page) &&
  ['name', 'time', 'template', 'city', 'customText'].every(f => page.indexOf('data-field="' + f + '"') >= 0))
ok('B13 冒烟脚本已改用 .psh-chip 选择器（不再数旧 .badge）',
  smokeRaw.indexOf('.page-subscribe-daily .psh-chip') >= 0 &&
  smokeRaw.indexOf('.page-subscribe-daily .badge') < 0)
const dailyBackend = stripComments(R('server/src/actions/daily.js'))
ok('B16 前端时段校验与后端 validTime 同口径（位数 + 0-23 时 + 0-59 分，不只查位数）',
  /Number\(tm\[1\]\)\s*>\s*23/.test(page) && /Number\(tm\[2\]\)\s*>\s*59/.test(page) &&
  /h > 23/.test(dailyBackend) && /mi > 59/.test(dailyBackend))

console.log('\n=== C. CSS 真解析：与参照版式同款、语义色不反 ===')
const row = exactRule(rulesPush, '.psh-row')
ok('C1 复用 .psh-row = 92px 标签列 + minmax(0,1fr) 内容列，不含旧 64px',
  !!row && /grid-template-columns:\s*92px minmax\(0,\s*1fr\)/.test(row.body) && row.body.indexOf('64px') < 0)
const grid2 = exactRule(rulesPush, '.psh-grid')
ok('C2 复用 .psh-grid 是真两列（旧 .grid 是 table 皮肤）',
  !!grid2 && /grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/.test(grid2.body))
const chip = exactRule(rulesPush, '.psh-chip')
ok('C3 胶囊整词 nowrap 且不被 flex 压缩（不再逐字竖排）',
  !!chip && /white-space:\s*nowrap/.test(chip.body) && /flex:\s*0 0 auto/.test(chip.body) &&
  !!exactRule(rulesPush, '.psh-chips') && /flex-wrap:\s*wrap/.test(exactRule(rulesPush, '.psh-chips').body))
ok('C4 选中态走 accent-soft，未选中态中性（无 err 语义色）',
  !!exactRule(rulesPush, '.psh-chip.is-on') && /var\(--accent-soft\)/.test(exactRule(rulesPush, '.psh-chip.is-on').body) &&
  chip.body.indexOf('var(--err') < 0)
const cat = exactRule(rulesPush, '.psh-cat')
ok('C5 分类行 64px 名 + minmax(0,1fr) 胶囊区，分类名 nowrap',
  !!cat && /grid-template-columns:\s*64px minmax\(0,\s*1fr\)/.test(cat.body) &&
  !!exactRule(rulesPush, '.psh-cat-name') && /white-space:\s*nowrap/.test(exactRule(rulesPush, '.psh-cat-name').body))
ok('C6 模块面板纵向排列、计数与操作左右分布',
  !!exactRule(rulesPush, '.psh-mods') && /flex-direction:\s*column/.test(exactRule(rulesPush, '.psh-mods').body) &&
  !!exactRule(rulesPush, '.psh-mods-head') && /justify-content:\s*space-between/.test(exactRule(rulesPush, '.psh-mods-head').body))
const rootRule = exactRule(rulesDaily, '.page-subscribe-daily')
ok('C7 daily.css 有页面作用域与 980px 内容宽（不与 push 页串样式）',
  !!rootRule && /max-width:\s*980px/.test(rootRule.body))
const added = exactRule(rulesDaily, '.page-subscribe-daily .psh-chip.is-added')
ok('C8 「已添加预设」是中性弱化，不再用错误红 / 强调色',
  !!added && added.body.indexOf('var(--err') < 0 && added.body.indexOf('var(--accent-soft)') < 0 &&
  /var\(--text-3\)/.test(added.body))
const errTag = exactRule(rulesDaily, '.page-subscribe-daily .psh-tag.is-err')
ok('C9 发送失败标签如实标红（停用 is-off 与失败 is-err 不混用）',
  !!errTag && /var\(--err-soft\)/.test(errTag.body) && /var\(--err-text\)/.test(errTag.body))
const logRow = exactRule(rulesDaily, '.sdl-log-row')
ok('C10 日志行 flex-wrap 且 min-width:0（长名称不撑破卡片）',
  !!logRow && /flex-wrap:\s*wrap/.test(logRow.body) && /min-width:\s*0/.test(logRow.body))
ok('C11 时段卡/预览/开关的专属规则齐全',
  !!exactRule(rulesDaily, '.sdl-period') && !!exactRule(rulesDaily, '.sdl-preview') &&
  !!exactRule(rulesDaily, '.sdl-switch') && !!exactRule(rulesDaily, '.sdl-log'))
ok('C12 daily.css 全部规则走纸语变量，无硬编码色值',
  rulesDaily.every(r => !/#[0-9a-fA-F]{3,8}\b/.test(r.body) && !/rgba?\(/.test(r.body)))
const narrowPush = cssRules(stripComments(mediaBody(pushCssRaw, '@media (max-width: 760px)')))
const narrowDaily = mediaBody(dailyCssRaw, '@media (max-width: 760px)')
ok('C13 窄屏真解析：push.css 退化为单列，daily.css 收口操作区',
  narrowPush.length >= 3 && narrowPush.some(r => /grid-template-columns:\s*1fr/.test(r.body)) &&
  /\.page-subscribe-daily \.psh-actions/.test(narrowDaily))

console.log('\n=== B2. 相邻子页同类风险已收口（系统性排查）===')
ok('B14 公众号页文章源设置不再用 .grid + 2×.field，改 .psh-grid/.psh-row',
  wechat.indexOf("import './push.css'") >= 0 &&
  /className="psh-grid"[\s\S]{0,700}className="psh-row"/.test(wechat) &&
  !/className="grid"[\s\S]{0,400}className="field"/.test(wechat))
ok('B15 公众号页保留 baseUrl 字段、password 输入与令牌不回显语义',
  wechat.indexOf('data-field="baseUrl"') >= 0 &&
  wechat.indexOf('type="password"') >= 0 &&
  wechat.indexOf('c.hasToken') >= 0 && wechat.indexOf('ctx.tokenField') >= 0)

console.log('\n=== D. vm 真跑渲染树（比正则更硬的结构回归判据）===')
const js = ts.transpileModule(pageRaw, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React }
}).outputText
const calls = []
const h = (type, props, ...children) => ({ type, props: props || {}, children })
const stubs = {
  react: { createElement: h, Fragment: 'fragment', default: { createElement: h } },
  '@/components/Icon': { Ico: () => null, iconNode: () => null },
  '@/wx/page-runtime': { Page: spec => spec },
  '@/wx': { wx: { showModal: async () => ({ confirm: false }) } },
  '@/lib/api': {
    call: async (action) => {
      calls.push(action)
      if (action === 'daily_report2/logs') return { ok: true, data: [] }
      return { ok: true, data: { enabled: true, periods: [], modulesMeta: [], templatesMeta: [], cities: [], presets: [] } }
    },
    callAuto: async (action) => { calls.push(action); return { ok: true, data: {} } }
  },
  './shared': {
    SubNav: () => null,
    loadTargetOptions: async () => ({ groups: [{ id: 'g1', name: '群一', memberCount: 12 }], channels: [] }),
    targetFromQuery: () => ({ pushTargetType: 'group', pushTargetId: 'g1', label: '群一' }),
    go: () => {}, fmtTime: () => '11-06 16:07'
  },
  './push.css': {}, './daily.css': {}
}
const sandbox = {
  exports: {}, module: { exports: {} }, console,
  require: name => {
    if (Object.prototype.hasOwnProperty.call(stubs, name)) return stubs[name]
    throw new Error('未打桩的模块: ' + name)
  },
  setTimeout, Promise, Date, JSON, String, Number, Array, Object, Math
}
vm.runInNewContext(js, sandbox, { filename: 'SubscribeDaily.page.tsx' })
const spec = sandbox.module.exports.SubscribeDailyPage || sandbox.exports.SubscribeDailyPage
ok('D1 真跑拿到 Page spec 且方法数 ≥ 18', !!spec && Object.keys(spec).length >= 18,
  spec && Object.keys(spec).length)

function fakeThis(over) {
  const patches = []
  const data = Object.assign({}, spec.data, over)
  const t = Object.assign({}, spec, {
    data,
    setData(patch) {
      patches.push(patch)
      Object.keys(patch).forEach(k => {
        if (k.indexOf('cfg.') === 0) data.cfg[k.slice(4)] = patch[k]
        else data[k] = patch[k]
      })
    },
    patches
  })
  return t
}
function collect(root) {
  const nodes = [], texts = []
  function walk(n) {
    if (n === null || n === undefined || n === false || n === true) return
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
// page-runtime 注入的 ctx 含 spec 全部方法；只给 data 会把 onClick 全变成 undefined
function ctxFor(t) { return Object.assign({}, spec, { data: t.data }) }

// 对齐参照截图的 7 分类 / 29 项模块
const CAT_COUNTS = { 基础: 3, 人文: 5, 资讯: 3, 娱乐: 6, 工具: 4, 生活: 5, 花卉: 3 }
const META = []
Object.keys(CAT_COUNTS).forEach(c => {
  for (let i = 1; i <= CAT_COUNTS[c]; i++) META.push({ key: c + i, label: c + '模块' + i, icon: 'news', category: c })
})
const PRESETS = [
  { key: 'morning', name: '早安版', icon: 'A', time: '08:00', template: 'simple', modules: ['基础1', '人文1'] },
  { key: 'noon', name: '午间版', icon: 'B', time: '12:00', template: 'simple', modules: ['资讯1'] },
  { key: 'night', name: '晚安版', icon: 'C', time: '21:00', template: 'simple', modules: ['娱乐1'] }
]
const PERIODS = [
  { key: 'morning', name: '早安版', icon: 'A', time: '08:00', enabled: true,
    modules: ['基础1', '人文1', '娱乐1'], template: 'simple', city: '北京', customText: '' },
  { key: 'noon', name: '午间版', icon: 'B', time: '12:00', enabled: false,
    modules: ['资讯1'], template: 'card', city: '上海', customText: '午间提示' }
]
const base = fakeThis({
  gId: 'g1', gName: '群一',
  groups: [{ id: 'g1', name: '群一', memberCount: 12 }],
  msg: '测试提示', msgType: 'success',
  cfg: { enabled: true, periods: PERIODS.map(p => Object.assign({}, p, { modules: p.modules.slice() })) },
  modulesMeta: META, templatesMeta: [{ key: 'simple', label: '简约' }, { key: 'card', label: '卡片' }],
  cities: ['北京', '上海'], presets: PRESETS,
  previews: { morning: { text: '早报正文', ts: Date.now(), sections: [] } },
  logs: [
    { id: 'l1', periodName: '早安版', status: 'ok', trigger: 'manual', sentAt: Date.now() },
    { id: 'l2', periodName: '午间版', status: 'fail', trigger: 'cron', sentAt: Date.now(), error: '未配置机器人' }
  ]
})
const tree = collect(spec.render.call(base, ctxFor(base)))
ok('D2 render 真跑出节点 ≥ 120 且根是 page-subscribe-daily',
  tree.nodes.length >= 120 && tree.nodes[0] && cls(tree.nodes[0]) === 'page-subscribe-daily',
  tree.nodes.length)
const badCls = tree.nodes.filter(n => {
  const c = cls(n).split(/\s+/)
  return ['field', 'grid', 'badge', 'bad', 'btn-row', 'sub-actions'].some(x => c.indexOf(x) >= 0)
})
ok('D3 真实渲染树里 0 个 .field / .grid / .badge / .btn-row（塌陷根因绝迹）',
  badCls.length === 0, badCls.slice(0, 5).map(cls))
const catNodes = ofClass(tree, 'psh-cat')
ok('D4 2 个时段 × 7 分类 = 14 个 .psh-cat，29 项模块按钮各出现 2 次',
  catNodes.length === 14 && ofClass(tree, 'psh-chip').length >= META.length * 2,
  { cats: catNodes.length, chips: ofClass(tree, 'psh-chip').length })
ok('D4b .psh-cat 子树里不再嵌 .psh-row / .psh-control（不再行套行）',
  catNodes.length === 14 && catNodes.every(n =>
    collect(n).nodes.every(x => cls(x).indexOf('psh-row') < 0 && cls(x).indexOf('psh-control') < 0)))
const modBtns = ofClass(tree, 'psh-chip').filter(n => n.props.onClick === spec.toggleMod)
ok('D5 58 个模块按钮全绑 toggleMod，带 data-key + data-mod，且无错误态类',
  modBtns.length === META.length * PERIODS.length &&
  modBtns.every(n => n.props['data-key'] && n.props['data-mod'] && cls(n).indexOf('bad') < 0),
  modBtns.length)
ok('D6 每个时段都有独立 .psh-mods-head + 全选/全不选（data-all 成对）',
  ofClass(tree, 'psh-mods-head').length === PERIODS.length &&
  ofClass(tree, 'psh-chip').filter(n => n.props.onClick === spec.setAllMods).length === PERIODS.length * 2)
ok('D7 配置范围 1 个 + 每时段 1 个 .psh-grid；分区标题每时段 2 个',
  ofClass(tree, 'psh-grid').length === 1 + PERIODS.length &&
  ofClass(tree, 'psh-section-title').length === PERIODS.length * 2,
  { grids: ofClass(tree, 'psh-grid').length, titles: ofClass(tree, 'psh-section-title').length })
// JSX 会把「已选 3 / 29 项」编译成多个相邻文本/数字节点，必须拼起来判，不能找单一节点
ok('D8 计数文案「已选 N / 29 项」与参照截图同口径',
  tree.texts.some(t => t.indexOf('已选 ') >= 0) && tree.texts.join('').indexOf('/ 29 项') >= 0,
  tree.texts.filter(t => t.indexOf('已选 ') >= 0).slice(0, 4))
ok('D9 预设按钮 3 个绑 addPeriod，文案含早安版/午间版/晚安版',
  ofClass(tree, 'psh-chip').filter(n => n.props.onClick === spec.addPeriod).length === 3 &&
  ['早安版', '午间版', '晚安版'].every(s => tree.texts.join('|').indexOf(s) >= 0))
ok('D10 已存在的预设是中性 is-added，未存在的不带错误红',
  ofClass(tree, 'psh-chip').filter(n => cls(n).indexOf('is-added') >= 0).length === PERIODS.length &&
  ofClass(tree, 'psh-chip').every(n => cls(n).indexOf('bad') < 0))
ok('D11 发送失败日志用 is-err、成功用 is-on（停用 is-off 不混用）',
  ofClass(tree, 'psh-tag').filter(n => cls(n).indexOf('is-err') >= 0).length === 1 &&
  ofClass(tree, 'psh-tag').filter(n => cls(n).indexOf('is-on') >= 0).length === 2)
ok('D12 渲染文本里不再出现 markdown 星号，主要文案与按钮契约仍在',
  !tree.texts.some(t => t.indexOf('**') >= 0) &&
  ['每日早报', '配置范围', '推送时段', '内容模块', '预览正文', '立即发送', '发送日志', '保存配置']
    .every(s => tree.texts.join('|').indexOf(s) >= 0))
ok('D13 渲染树里所有 onClick={ctx.*} / onChange={ctx.*} 都能在 spec 找到实现（无死按钮）',
  (() => {
    const names = Array.from(new Set(Array.from(page.matchAll(/on(?:Click|Change)=\{ctx\.(\w+)\}/g)).map(m => m[1])))
    return names.length >= 8 && names.every(n => typeof spec[n] === 'function')
  })(), Array.from(new Set(Array.from(page.matchAll(/on(?:Click|Change)=\{ctx\.(\w+)\}/g)).map(m => m[1]))))

// 空态/加载态也要真跑一次：确认没有旧布局类，也不会抛异常
const empty = fakeThis({ loading: false, cfg: { enabled: true, periods: [] }, presets: PRESETS, logs: [] })
const emptyTree = collect(spec.render.call(empty, ctxFor(empty)))
ok('D14 空时段分支真跑无异常、仍用 .psh-empty 且无旧布局类',
  ofClass(emptyTree, 'psh-empty').length >= 1 &&
  emptyTree.nodes.every(n => ['field', 'grid', 'badge', 'btn-row'].every(x => cls(n).split(/\s+/).indexOf(x) < 0)))

console.log('\n=== E. 功能链路不回归（vm 真跑方法，不靠正则猜）===')
;(async () => {
  const t2 = fakeThis({
    gId: 'g1', cfg: { enabled: true, periods: PERIODS.map(p => Object.assign({}, p, { modules: p.modules.slice() })) },
    modulesMeta: META
  })
  const before = t2.data.cfg.periods[0].modules.length
  spec.toggleMod.call(t2, { currentTarget: { dataset: { key: 'morning', mod: '花卉1' } } })
  const afterAdd = t2.data.cfg.periods[0].modules.length
  spec.toggleMod.call(t2, { currentTarget: { dataset: { key: 'morning', mod: '花卉1' } } })
  ok('E1 toggleMod 真改对应时段 modules（加/减各一次），其它时段不受影响',
    afterAdd === before + 1 && t2.data.cfg.periods[0].modules.length === before &&
    t2.data.cfg.periods[1].modules.indexOf('花卉1') < 0,
    { before, afterAdd, afterRemove: t2.data.cfg.periods[0].modules.length })

  spec.setAllMods.call(t2, { currentTarget: { dataset: { key: 'morning', all: '1' } } })
  const allPicked = t2.data.cfg.periods[0].modules.length
  spec.setAllMods.call(t2, { currentTarget: { dataset: { key: 'morning', all: '0' } } })
  ok('E2 全选得到 29 项、全不选清空（以 modulesMeta 为唯一真源）',
    allPicked === META.length && t2.data.cfg.periods[0].modules.length === 0 &&
    t2.data.cfg.periods[1].modules.length === 1,
    { allPicked, afterClear: t2.data.cfg.periods[0].modules.length })

  const t3 = fakeThis({ cfg: { enabled: true, periods: [] }, presets: PRESETS })
  spec.addPeriod.call(t3, { currentTarget: { dataset: { key: 'morning' } } })
  const addedCount = t3.data.cfg.periods.length
  spec.addPeriod.call(t3, { currentTarget: { dataset: { key: 'morning' } } })
  ok('E3 addPeriod 新增时段带默认城市/模板，重复添加不新增且给出提示',
    addedCount === 1 && t3.data.cfg.periods[0].city === '北京' &&
    t3.data.cfg.periods[0].template === 'simple' &&
    t3.data.cfg.periods.length === 1 && t3.data.msg.indexOf('该时段已存在') >= 0)

  const t4 = fakeThis({ cfg: { enabled: true, periods: PERIODS.map(p => Object.assign({}, p)) } })
  const handler = spec.periodHandler.call(t4, 'morning')
  handler({ target: { dataset: { field: 'time' }, value: '09:30' } })
  const toggled = t4.data.cfg.periods[0].enabled
  spec.togglePeriodEnabled.call(t4, { currentTarget: { dataset: { key: 'morning' } } })
  ok('E4 periodHandler 真改该时段字段；togglePeriodEnabled 真翻转且不串时段',
    t4.data.cfg.periods[0].time === '09:30' && t4.data.cfg.periods[1].time === '12:00' &&
    t4.data.cfg.periods[0].enabled === !toggled)

  const t5 = fakeThis({ gId: '', cfg: { enabled: true, periods: PERIODS } })
  await spec.save.call(t5)
  ok('E5 save 未选群时如实拦下（不发请求）',
    t5.data.msg.indexOf('请先选择目标群') >= 0 && calls.indexOf('daily_report2/save') < 0, t5.data.msg)
  const t6 = fakeThis({
    gId: 'g1', cfg: { enabled: true, periods: [{ key: 'morning', name: '早安版', time: '25:99', modules: ['基础1'] }] }
  })
  await spec.save.call(t6)
  ok('E6 save 拦下 25:99（修版式没丢校验，且与后端同口径）',
    t6.data.msg.indexOf('HH:MM') >= 0 && calls.indexOf('daily_report2/save') < 0, t6.data.msg)
  const t6b = fakeThis({
    gId: 'g1', cfg: { enabled: true, periods: [{ key: 'morning', name: '早安版', time: '23:59', modules: ['基础1'] }] }
  })
  calls.length = 0
  await spec.save.call(t6b)
  ok('E6b 合法边界 23:59 不被误拒（校验不是恒拒）',
    calls.indexOf('daily_report2/save') >= 0 && t6b.data.msg.indexOf('HH:MM') < 0, t6b.data.msg)
  const t7 = fakeThis({
    gId: 'g1', cfg: { enabled: true, periods: [{ key: 'morning', name: '早安版', time: '08:00', modules: [] }] }
  })
  await spec.save.call(t7)
  ok('E7 save 校验空模块（到点不会发空早报）',
    t7.data.msg.indexOf('一个模块都没选') >= 0, t7.data.msg)

  const t8 = fakeThis()
  calls.length = 0
  await spec.onLoad.call(t8, {})
  await new Promise(r => setTimeout(r, 0))
  ok('E8 onLoad 真跑会拉 daily_report2/get 与 daily_report2/logs',
    calls.indexOf('daily_report2/get') >= 0 && calls.indexOf('daily_report2/logs') >= 0, calls)
  const t9 = fakeThis()
  calls.length = 0
  await spec.loadLogs.call(t9)
  ok('E9 loadLogs 兼容「data 是数组」契约（不误报没发过）',
    Array.isArray(t9.data.logs) && t9.data.logs.length === 0 && calls.indexOf('daily_report2/logs') >= 0)

  const t10 = fakeThis({ gId: 'g1', cfg: { enabled: true, periods: PERIODS } })
  calls.length = 0
  await spec.preview.call(t10, { currentTarget: { dataset: { key: 'morning' } } })
  ok('E10 预览走 daily_report2/generate，且如实写回正文（未发送）',
    calls.indexOf('daily_report2/generate') >= 0 &&
    t10.data.previews.morning && t10.data.previews.morning.text === '',
    calls)

  console.log('\n===============================================')
  if (fail === 0) { console.log('[PASS] 全部通过：' + pass + ' 条断言'); process.exit(0) }
  else { console.log('[FAIL] 失败 ' + fail + ' 条 / 共 ' + (pass + fail) + ' 条'); fails.forEach(f => console.log('   - ' + f)); process.exit(1) }
})().catch(e => { console.error('守卫执行异常:', e); process.exit(1) })
