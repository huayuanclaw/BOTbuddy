'use strict'
// 守卫：订阅中心「定时内容推送」的版式层级 / 对齐 / 内容组织。
//
// 实测现象（2026-11-06 15:16）：截图 1 内容源说明被挤到右侧裁掉，版式/天气城市
//   变成超宽单行；截图 2 模块分组被压成 6 列窄条，胶囊文字逐字竖排，
//   「模块（4 已选）」溢出到卡片左侧，分类名飘在中间。
// 根因：页面把 global.css 的 .field（单行 flex、标签固定 64px、不换行）当多行表单用，
//   又把 6 个分组 .field 直接嵌进另一个 .field ⇒ 每列只剩 ~40px；
//   .grid 是 <table> 皮肤，并不能分栏；`.badge.bad` 还把「未选中」画成错误红。
// 修法：专用 .psh-* 网格（92px 标签列 + minmax(0,1fr) 内容列）、分组一行一类、
//   胶囊 nowrap 自动折行、未选中中性态 / 选中 accent 态、窄屏退化单列。
// 附带修真 bug：默认源就是「每日早报」，但旧版只在点击胶囊时才拉模块清单
//   ⇒ 首次进页面模块永远空、保存必报「请至少勾选一个早报模块」。
// 跑法：cd E:/Desktop/BOTbuddy && node desktop/scripts/verify-push-layout.js

const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ts = require('typescript')

const DESKTOP = path.join(__dirname, '..')
const ROOT = path.join(DESKTOP, '..')
const R = p => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')

const pageRaw = R('desktop/src/pages/subscribe/SubscribePush.page.tsx')
const cssRaw = R('desktop/src/pages/subscribe/push.css')
const smokeRaw = R('desktop/scripts/smoke-p5-ui.js')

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
const cssClean = stripComments(cssRaw)
const rules = cssRules(cssClean)

console.log('\n=== A. 守卫自身不骗人（先断言提取数 > 0）===')
ok('A1 剔注释后页面保有率 ≥60%（状态机没吞正文）',
  page.length / pageRaw.length >= 0.6, { raw: pageRaw.length, clean: page.length })
ok('A2 CSS 真解析出规则块 ≥ 30 条', rules.length >= 30, rules.length)
const pshRules = rules.filter(r => r.selector.indexOf('.psh-') >= 0)
ok('A3 .psh-* 规则提取数 ≥ 25 条（不是空跑）', pshRules.length >= 25, pshRules.length)
ok('A4 注释探针已剔除（注释里的「单行 flex」不进正文）', cssClean.indexOf('单行 flex') < 0)

console.log('\n=== B. 页面结构：塌陷根因不再复现 ===')
ok('B1 页面引入专用 push.css', page.indexOf("import './push.css'") >= 0)
ok('B2 不再使用 className="field"（64px 固定标签 + 不换行 flex）', page.indexOf('className="field"') < 0)
ok('B3 不再使用 className="grid"（那是 <table> 皮肤，不分栏）', page.indexOf('className="grid"') < 0)
// 2026-11-07 判据精确化：预览面板新增了专用 .psh-pv-badge 角标（语义完全不同），
// 旧的「整页禁止出现 badge 字样」会把合法角标误判成错误红底 ⇒ 改为按类名 / CSS 规则精确判。
ok('B4 不再使用全局 .badge（未选中项不再套错误红底）；预览角标走专用 .psh-pv-badge',
  page.indexOf('className="badge') < 0 &&
  !/(^|\s)\.badge(\s|\{|,|:)/m.test(cssClean) &&
  (page.match(/psh-pv-badge/g) || []).length >= 1 &&
  (cssClean.match(/\.psh-pv-badge/g) || []).length >= 2)
ok('B5 分类行改用专用 .psh-cat / .psh-mods（结构嵌套关系由 D 段渲染树再验）',
  page.indexOf('className="psh-cat"') >= 0 && page.indexOf('className="psh-mods"') >= 0)
const sectionNos = page.match(/psh-section-no/g) || []
ok('B6 四层分区标题齐全（内容源 / 内容参数 / 预览推送内容 / 排期与目标）', sectionNos.length === 4, sectionNos.length)
const i03 = page.indexOf('psh-section-no">03')
const iPvTitle = page.indexOf('psh-pv-title">预览推送内容')
const i04 = page.indexOf('psh-section-no">04')
const iPlanTitle = page.indexOf('排期与目标', i04)
ok('B6b 源码顺序：03 预览标题在 04 排期标题之前（不是只把编号文字改掉）',
  i03 > 0 && iPvTitle > i03 && i04 > iPvTitle && iPlanTitle > i04,
  { i03, iPvTitle, i04, iPlanTitle })
ok('B7 两列参数区用 .psh-grid 且不止一处', (page.match(/className="psh-grid"/g) || []).length >= 2,
  (page.match(/className="psh-grid"/g) || []).length)
ok('B8 分组区有独立 .psh-mods-head（计数与全选操作不再和分类挤一行）',
  page.indexOf('className="psh-mods-head"') >= 0 && page.indexOf('className="psh-mods-ops"') >= 0)
ok('B9 全选 / 全不选两个 data-all 都在且绑 pickAllModules',
  (page.match(/data-all="[01]"/g) || []).length === 2 &&
  (page.match(/onClick={ctx\.pickAllModules}/g) || []).length === 2)
ok('B10 分类胶囊放在 .psh-chips 里（整词不换行由 CSS 保证）',
  /className="psh-cat"[\s\S]{0,180}className="psh-chips"/.test(page))
// 2026-11-07 判据精确化：预览 helper 里必然有 markdown 清洗正则 /\*\*/，
// 预览卡片也会解释 markdown 标记 ⇒ 旧「整页不含 **」判据自命中。
// 真正要守的是**页头说明**不写裸星号（JSX 不渲染粗体），所以按切片判。
const hintBlock = (page.match(/<div className="hint psh-hint">[\s\S]*?<\/div>/) || [''])[0]
ok('B11 页头说明不再写 markdown 星号、改成多段成行',
  hintBlock.length > 0 && hintBlock.indexOf('**') < 0 && (page.match(/psh-hint-line/g) || []).length >= 2)
ok('B11b 预览面板自带脚注与提示行（长说明不铺回表单）',
  page.indexOf('className="psh-pv-foot"') >= 0 && page.indexOf('className="psh-pv-tip') >= 0)
ok('B12 默认早报：onLoad 在目标加载完成后主动拉模块清单（修真 bug）',
  /loadTargets\(\)\.then\([\s\S]{0,220}ensureDailyMeta\(\)/.test(page))
ok('B13 根容器与子导航契约不变（冒烟脚本依赖）',
  page.indexOf('className="page-subscribe-push"') >= 0 &&
  page.indexOf('<SubNav active="/subscribe/push" />') >= 0)

console.log('\n=== C. CSS 真解析：网格 / 折行 / 对齐 ===')
const row = exactRule(rules, '.psh-row')
ok('C1 .psh-row 是 92px 标签列 + minmax(0,1fr) 内容列，且不含旧 64px',
  !!row && /grid-template-columns:\s*92px minmax\(0,\s*1fr\)/.test(row.body) && row.body.indexOf('64px') < 0,
  row && row.body.slice(0, 180))
const label = exactRule(rules, '.psh-row > label')
ok('C2 标签 nowrap + 顶部对齐（关键：绝不逐字竖排）',
  !!label && /white-space:\s*nowrap/.test(label.body) && /padding-top/.test(label.body))
const control = exactRule(rules, '.psh-control')
ok('C3 内容列 min-width:0 且纵向堆叠（说明不再被挤到右侧裁掉）',
  !!control && /min-width:\s*0/.test(control.body) && /flex-direction:\s*column/.test(control.body))
const ctrlInput = exactRule(rules, '.psh-control select, .psh-control textarea, .psh-control .input,\n.psh-control input:not([type])') ||
  rules.filter(r => r.selector.indexOf('.psh-control select') >= 0 && r.selector.indexOf('input:not([type])') >= 0)[0]
ok('C4 控件统一 100% 宽、清掉全局 margin、border-box（不撑破卡片）',
  !!ctrlInput && /width:\s*100%/.test(ctrlInput.body) && /margin:\s*0/.test(ctrlInput.body) &&
  /box-sizing:\s*border-box/.test(ctrlInput.body), ctrlInput && ctrlInput.selector.slice(0, 160))
const grid2 = exactRule(rules, '.psh-grid')
ok('C5 .psh-grid 是真两列（旧 .grid 是 table 皮肤，实际不分栏）',
  !!grid2 && /grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/.test(grid2.body))
const chips = exactRule(rules, '.psh-chips')
ok('C6 胶囊容器 flex-wrap: wrap（放不下自动折行，不是压窄）',
  !!chips && /flex-wrap:\s*wrap/.test(chips.body))
const chip = exactRule(rules, '.psh-chip')
ok('C7 胶囊整词不换行且不被 flex 压缩',
  !!chip && /white-space:\s*nowrap/.test(chip.body) && /flex:\s*0 0 auto/.test(chip.body))
ok('C8 选中态走 accent，未选中态中性（无 err 语义色）',
  !!exactRule(rules, '.psh-chip.is-on') && /var\(--accent-soft\)/.test(exactRule(rules, '.psh-chip.is-on').body) &&
  !!chip && chip.body.indexOf('var(--err') < 0)
const cat = exactRule(rules, '.psh-cat')
ok('C9 分类行是 64px 名 + minmax(0,1fr) 胶囊区，互证不挤压',
  !!cat && /grid-template-columns:\s*64px minmax\(0,\s*1fr\)/.test(cat.body) &&
  !!exactRule(rules, '.psh-cat-name') && /white-space:\s*nowrap/.test(exactRule(rules, '.psh-cat-name').body))
const mods = exactRule(rules, '.psh-mods')
ok('C10 模块面板纵向排列且 min-width:0',
  !!mods && /flex-direction:\s*column/.test(mods.body) && /min-width:\s*0/.test(mods.body))
const actions = exactRule(rules, '.psh-actions')
ok('C11 操作区有上分隔线、右对齐、主按钮最小宽度',
  !!actions && /border-top:\s*1px solid var\(--border-soft\)/.test(actions.body) &&
  /justify-content:\s*flex-end/.test(actions.body) &&
  !!exactRule(rules, '.psh-actions .btn') && /min-width:\s*118px/.test(exactRule(rules, '.psh-actions .btn').body))
ok('C12 .psh-* 规则全部走纸语变量，无硬编码色值',
  pshRules.length > 0 && pshRules.every(r => !/#[0-9a-fA-F]{3,8}\b/.test(r.body) && !/rgba?\(/.test(r.body)))
const narrow = cssRules(stripComments(mediaBody(cssRaw, '@media (max-width: 760px)')))
const narrowRow = exactRule(narrow, '.psh-row, .psh-grid, .psh-cat') ||
  narrow.filter(r => r.selector.indexOf('.psh-row') >= 0)[0]
ok('C13 窄屏 media 真解析出内层规则并退化单列（不继续挤压）',
  narrow.length >= 3 && !!narrowRow && /grid-template-columns:\s*1fr/.test(narrowRow.body),
  narrow.map(r => r.selector))

console.log('\n=== D. vm 真跑渲染树（比正则更硬的结构回归判据）===')
// 用经典 React.createElement 编译 TSX，stub 全部别名模块；Page 直接返回 spec。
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
      const data = action === 'task/list' ? [] : { modulesMeta: [], templatesMeta: [], cities: [] }
      return { ok: true, data }
    },
    callAuto: async (action) => { calls.push(action); return { ok: true, ran: true } }
  },
  '@/data/daily-modules': {
    pushCapsuleSources: () => [{ key: 'webSearch', label: '网上搜索', icon: 'search' }],
    taskSourceDef: k => ({ key: k, label: String(k), icon: 'news', desc: '说明', mediaTypes: [{ key: 'image', label: '图片', icon: 'image' }] }),
    PUSH_REPEAT: [{ label: '每天', val: null }, { label: '工作日', val: [1, 2, 3, 4, 5] }, { label: '周末', val: [0, 6] }, { label: '自定义', val: [] }],
    PUSH_COUNTS: [{ label: '3 条', val: 3 }, { label: '5 条', val: 5 }],
    PUSH_WEB_IMG_COUNTS: [{ label: '1 张', val: 1 }, { label: '3 张', val: 3 }],
    WEEK_FULL: ['日', '一', '二', '三', '四', '五', '六'],
    autoReportLabel: () => '早报'
  },
  './shared': {
    SubNav: () => null,
    loadTargetOptions: async () => ({ groups: [], channels: [] }),
    targetFromQuery: () => ({ pushTargetType: 'group', pushTargetId: '' }),
    targetLabelOf: () => '未选择', go: () => {}, fmtTime: () => '11-06 15:16'
  },
  './push.css': {}
}
const sandbox = {
  exports: {}, module: { exports: {} }, console,
  require: name => {
    if (Object.prototype.hasOwnProperty.call(stubs, name)) return stubs[name]
    throw new Error('未打桩的模块: ' + name)
  },
  setTimeout, Promise, Date, JSON, String, Number, Array, Object, Math
}
vm.runInNewContext(js, sandbox, { filename: 'SubscribePush.page.tsx' })
const spec = sandbox.module.exports.SubscribePushPage || sandbox.exports.SubscribePushPage
ok('D1 真跑拿到 Page spec 且方法数 ≥ 20', !!spec && Object.keys(spec).length >= 20,
  spec && Object.keys(spec).length)

function fakeThis(over) {
  const patches = []
  const f = Object.assign({}, spec.data.form, over && over.form)
  const data = Object.assign({}, spec.data, over, { form: f })
  const t = Object.assign({}, spec, {
    data,
    setData(patch) { patches.push(patch); Object.keys(patch).forEach(k => {
      if (k.indexOf('form.') === 0) data.form[k.slice(5)] = patch[k]
      else data[k] = patch[k]
    }) },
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
    if (typeof n === 'object') {
      if (n.props || n.type) {
        nodes.push(n)
        if (n.children) n.children.forEach(walk)
        if (n.props && n.props.children) walk(n.props.children)
      }
    }
  }
  walk(root)
  return { nodes, texts }
}
function cls(n) { return String((n.props && n.props.className) || '') }
function ofClass(C, c) { return C.nodes.filter(n => cls(n).split(/\s+/).indexOf(c) >= 0) }
// page-runtime 注入的 ctx 含 spec 全部方法；只给 data 会把 onClick 全变成 undefined
function ctxFor(t) { return Object.assign({}, spec, { data: t.data }) }

const CATS = ['基础', '人文', '资讯', '娱乐', '工具', '生活']
const META = CATS.flatMap((c, i) => [1, 2, 3].map(j => ({ key: c + j, label: c + '模块' + j, icon: 'news', category: c, def: i === 0 })))
const base = fakeThis({
  msg: '测试提示', msgType: 'success',
  modulesMeta: META, templatesMeta: [{ key: 'simple', label: '简约' }], cities: ['北京', '上海'],
  preview: { text: '正文', error: '', ts: Date.now(), sourceType: 'dailyReport' },
  tasks: [{ id: 't1', name: '测试推送', timeText: '08:00', enabled: true, repeatText: '每天',
    source: { type: 'news' }, targetGroups: [], targetChannels: [], targetC2C: [],
    summary: '摘要', runCount: 1, successCount: 1, failCount: 0 }]
})
const tree = collect(spec.render.call(base, ctxFor(base)))
ok('D2 render 真跑出节点 ≥ 80 且根是 page-subscribe-push',
  tree.nodes.length >= 80 && tree.nodes[0] && cls(tree.nodes[0]) === 'page-subscribe-push',
  tree.nodes.length)
const badCls = tree.nodes.filter(n => {
  const c = cls(n).split(/\s+/)
  return c.indexOf('field') >= 0 || c.indexOf('grid') >= 0 || c.indexOf('badge') >= 0 ||
    c.indexOf('bad') >= 0 || c.indexOf('btn-row') >= 0
})
ok('D3 真实渲染树里 0 个 .field / .grid / .badge / .btn-row（塌陷根因绝迹）',
  badCls.length === 0, badCls.slice(0, 5).map(cls))
const catNodes = ofClass(tree, 'psh-cat')
ok('D4 6 个分类渲染成 6 个 .psh-cat，胶囊总数 ≥ 24',
  catNodes.length === CATS.length && ofClass(tree, 'psh-chip').length >= 24,
  { cats: catNodes.length, chips: ofClass(tree, 'psh-chip').length })
ok('D4b .psh-cat 子树里不再嵌 .psh-row / .psh-control（塌陷根因绝迹）',
  catNodes.length === CATS.length && catNodes.every(n =>
    collect(n).nodes.every(x => cls(x).indexOf('psh-row') < 0 && cls(x).indexOf('psh-control') < 0)))
const modBtns = ofClass(tree, 'psh-chip').filter(n => n.props.onClick === spec.toggleModule)
ok('D5 18 个模块按钮都绑 toggleModule 且无错误态类',
  modBtns.length === META.length && modBtns.every(n => cls(n).indexOf('bad') < 0), modBtns.length)
const capBtns = ofClass(tree, 'psh-chip').filter(n => n.props.onClick === spec.pickCapsule)
ok('D6 4 个内容源胶囊 data-key 完整且绑 pickCapsule',
  capBtns.length === 4 && ['dailyReport', 'media', 'news', 'text'].every(k => capBtns.some(n => n.props['data-key'] === k)))
ok('D7 全选/全不选按钮真绑 pickAllModules 且带 data-all',
  ofClass(tree, 'psh-chip').filter(n => n.props.onClick === spec.pickAllModules).length === 2 &&
  ['1', '0'].every(v => ofClass(tree, 'psh-chip').some(n => String(n.props['data-all']) === v)))
ok('D8 真渲染出 4 个分区标题、≥2 个两列 .psh-grid、操作区/任务卡/主卡内的预览面板',
  ofClass(tree, 'psh-section-title').length === 4 &&
  ofClass(tree, 'psh-grid').length >= 2 &&
  ofClass(tree, 'psh-actions').length === 1 &&
  ofClass(tree, 'psh-task').length === 1 &&
  ofClass(tree, 'psh-pv-body').length === 1 &&
  ofClass(tree, 'psh-pv-sec').length === 1 &&
  tree.texts.some(t => t.indexOf('正文预览') >= 0))
ok('D9 主要文案与按钮契约仍在（标题 / 预览 / 创建 / 已创建的推送 / 关闭）',
  ['定时内容推送', '预览正文（不发）', '创建推送', '已创建的推送'].every(s => tree.texts.join('|').indexOf(s) >= 0))

// 切到「多媒体 → 网上搜索」再真跑一次：确认动态分支也没有旧类名
const mediaCtx = fakeThis({ form: { capsule: 'media', srcKey: 'webSearch' } })
const mediaTree = collect(spec.render.call(mediaCtx, ctxFor(mediaCtx)))
ok('D10 多媒体分支真渲染出搜索关键词/条数两列，且同样 0 个旧布局类',
  ofClass(mediaTree, 'psh-grid').length >= 1 &&
  mediaTree.nodes.some(n => n.props && n.props['data-field'] === 'kw') &&
  mediaTree.nodes.every(n => ['field', 'grid', 'badge'].indexOf(cls(n)) < 0))

// ── 预览面板（2026-11-07）：示意态常驻，真实态同一张卡片换真值 ──
ok('D12 常驻预览面板：示意徽标 + 目标/时间行 + 拉取真实内容 + 可复制文本',
  ofClass(tree, 'psh-pv-card').length === 1 &&
  tree.texts.some(t => t.indexOf('内容形态示意') >= 0) &&
  ofClass(tree, 'psh-pv-meta-line').length === 2 &&
  tree.texts.some(t => t.indexOf('拉取真实内容') >= 0) &&
  tree.texts.some(t => t.indexOf('可复制文本') >= 0))
const REAL_CARD = {
  real: true, title: '🎬 真实视频标题', badge: '真实搜索 · 视频', sub: 'UP主 · bilibili',
  dur: '03:26', overlay: '▶', mode: 'cover', thumbs: ['https://img.example/cover.jpg'],
  list: ['第一条', '第二条'], body: '🔍 网上搜索 · 视频\n真实视频标题\nhttps://www.bilibili.com/video/BVxxx',
  media: '📎 桌面端按文本发出上面的链接', note: '真实结果来自 bilibili', ph: '', phIcon: '',
  text: '🔍 网上搜索 · 视频\n真实视频标题'
}
const realCtx = fakeThis({
  pvOpen: true, pvReal: true, pvAt: '11:21', pvCard: REAL_CARD,
  preview: { text: REAL_CARD.text, error: '', ts: Date.now(), sourceType: 'webSearch' }
})
const realTree = collect(spec.render.call(realCtx, ctxFor(realCtx)))
const realCardNode = ofClass(realTree, 'psh-pv-card')[0]
ok('D13 真实态：真实徽标/封面/时长/播放角标/逐条列表/媒体行齐全，且示意占位与示意徽标都不出现',
  !!realCardNode && cls(realCardNode).indexOf('is-real') >= 0 &&
  realTree.texts.some(t => t.indexOf('真实内容 · 11:21') >= 0) &&
  ofClass(realTree, 'psh-pv-cover-img').length === 1 &&
  realTree.texts.some(t => t.indexOf('03:26') >= 0) &&
  ofClass(realTree, 'psh-pv-list-row').length === 2 &&
  ofClass(realTree, 'psh-pv-ph').length === 0 &&
  realTree.texts.join('|').indexOf('内容形态示意') < 0 &&
  realTree.texts.some(t => t.indexOf('桌面端按文本发出') >= 0))
const foldedCtx = fakeThis({ pvOpen: false })
const foldedTree = collect(spec.render.call(foldedCtx, ctxFor(foldedCtx)))
ok('D14 收起态不渲染预览内容区（「点此收起」真的生效）',
  ofClass(foldedTree, 'psh-pv-head').length === 1 &&
  ofClass(foldedTree, 'psh-pv-body').length === 0 &&
  ofClass(foldedTree, 'psh-pv-card').length === 0)

// 2026-11-07：用户要求「预览推送内容排第三，排期与目标排第四」。
// 只数编号 / 只查字符串会假绿 ⇒ 按渲染树前序（= 真实 DOM 顺序）验四个分区，
// 并用「交换两块」「编号重复」两组变异证明判据能翻红。
function sectionInfo(t) {
  const heads = ofClass(t, 'psh-section-title').map(n => ({ node: n, text: collect(n).texts.join('') }))
  const idx = n => t.nodes.indexOf(n)
  const pvBody = ofClass(t, 'psh-pv-body')[0]
  const acts = ofClass(t, 'psh-actions')[0]
  const nos = heads.map(x => (x.text.match(/0\d/) || [''])[0]).join(',')
  const parts = {
    count: heads.length, nos,
    t0: !!heads[0] && heads[0].text.indexOf('内容源') >= 0,
    t1: !!heads[1] && heads[1].text.indexOf('内容参数') >= 0,
    t2: !!heads[2] && heads[2].text.indexOf('预览推送内容') >= 0,
    t3: !!heads[3] && heads[3].text.indexOf('排期与目标') >= 0,
    order: heads.length === 4 && idx(heads[2].node) < idx(heads[3].node),
    pvBeforePlan: !!pvBody && !!heads[3] && idx(pvBody) < idx(heads[3].node),
    actsAfterPlan: !!acts && !!heads[3] && idx(acts) > idx(heads[3].node),
    idx: {
      h2: heads[2] ? idx(heads[2].node) : -1, h3: heads[3] ? idx(heads[3].node) : -1,
      pv: pvBody ? idx(pvBody) : -1, acts: acts ? idx(acts) : -1
    }
  }
  const right = parts.count === 4 && parts.nos === '01,02,03,04' &&
    parts.t0 && parts.t1 && parts.t2 && parts.t3 &&
    parts.order && parts.pvBeforePlan && parts.actsAfterPlan
  return { heads, nos, parts, right }
}
const secInfo = sectionInfo(tree)
ok('D15 渲染树按 DOM 顺序：01 内容源 → 02 内容参数 → 03 预览推送内容 → 04 排期与目标，提交按钮在最后',
  secInfo.right, secInfo.parts)
const pvSecHead = ofClass(tree, 'psh-pv-sec')[0]
const pvHeadNode = ofClass(tree, 'psh-pv-head')[0]
ok('D16 03 预览是主卡内的分区（不再漂在卡外），标题复用分区标题样式且可折叠',
  !!pvSecHead && cls(pvSecHead).indexOf('psh-section') >= 0 &&
  !!pvHeadNode && cls(pvHeadNode).indexOf('psh-section-title') >= 0 &&
  pvHeadNode.props.onClick === spec.togglePreview &&
  ofClass(tree, 'psh-pv-body').length === 1)
const secHeadRule = exactRule(rules, '.psh-pv-sec .psh-pv-head')
ok('D17 03 标题有纸语覆盖规则：去掉独立卡底边框、字号与其它分区同形、无硬编码色',
  !!secHeadRule && /margin:\s*20px 0 6px/.test(secHeadRule.body) &&
  secHeadRule.body.indexOf('border-bottom: 0') >= 0 &&
  !!exactRule(rules, '.psh-pv-sec .psh-pv-title') &&
  !/#([0-9a-fA-F]{3,8})\b/.test(cssRaw))

function compileVariant(srcText) {
  const js2 = ts.transpileModule(srcText, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React }
  }).outputText
  const sb = {
    exports: {}, module: { exports: {} }, console,
    require: name => {
      if (Object.prototype.hasOwnProperty.call(stubs, name)) return stubs[name]
      throw new Error('未打桩的模块: ' + name)
    },
    setTimeout, Promise, Date, JSON, String, Number, Array, Object, Math
  }
  vm.runInNewContext(js2, sb, { filename: 'variant.tsx' })
  return sb.module.exports.SubscribePushPage || sb.exports.SubscribePushPage
}
function treeOf(sp) {
  const t = Object.assign({}, sp, { data: Object.assign({}, sp.data, { form: Object.assign({}, sp.data.form) }) })
  return collect(sp.render.call(t, Object.assign({}, sp, { data: t.data })))
}
const A = pageRaw.indexOf('          {/* 03 预览推送内容')
const B = pageRaw.indexOf('          {/* 04 排期与目标 */}')
const C = pageRaw.indexOf('          <div className="psh-actions">')
const swapped = (A > 0 && B > A && C > B)
  ? pageRaw.slice(0, A) + pageRaw.slice(B, C) + pageRaw.slice(A, B) + pageRaw.slice(C)
  : pageRaw
ok('D18 变异源真的把 03/04 两块交换了（不是空跑）', swapped !== pageRaw && A > 0 && B > A && C > B)
const swapInfo = sectionInfo(treeOf(compileVariant(swapped)))
ok('D19 交换两块 ⇒ 四个分区仍渲染出来、但「03 是预览 / 04 是排期」判据翻红（不是别的错误造成的红）',
  swapInfo.heads.length === 4 && !swapInfo.right &&
  swapInfo.parts.t2 === false && swapInfo.parts.t3 === false,
  { nos: swapInfo.nos, parts: swapInfo.parts })
const dupNo = pageRaw.replace(
  '<span className="psh-section-no">04</span>排期与目标',
  '<span className="psh-section-no">03</span>排期与目标')
const dupInfo = sectionInfo(treeOf(compileVariant(dupNo)))
ok('D20 编号重复（04 写成 03）⇒ 仅编号判据翻红，其余结构仍完好',
  dupNo !== pageRaw && dupInfo.heads.length === 4 && dupInfo.nos === '01,02,03,03' && !dupInfo.right,
  { nos: dupInfo.nos, parts: dupInfo.parts })

;(async () => {
console.log('\n=== E. 功能链路不回归（vm 真跑方法，不靠正则猜）===')
const t2 = fakeThis()
ok('E1 默认内容源是每日早报、默认模板/城市齐全',
  t2.data.form.srcKey === 'dailyReport' && t2.data.form.template === 'simple' && t2.data.form.city === '北京')
const types = ['dailyReport', 'news', 'webSearch', 'direct', 'song', 'wechatMp', 'text']
const built = types.map(k => {
  t2.data.form.srcKey = k
  t2.data.form.kw = '猫,狗'; t2.data.form.url = 'https://a.b/c.mp3'; t2.data.form.midList = 'm1,m2'
  return spec.buildSource.call(t2)
})
ok('E2 buildSource 7 种源都产出对应 type（预览与保存共用唯一口径）',
  built.length === 7 && built.every((s, i) => s.type === types[i]) &&
  Array.isArray(built[0].modules) && built[2].mediaType === 'image' && built[4].songs.length === 2,
  built.map(s => s.type))
const t3 = fakeThis()
spec.pickCapsule.call(t3, { currentTarget: { dataset: { key: 'media' } } })
ok('E3 pickCapsule 切到多媒体真更新 capsule/srcKey 且清空预览',
  t3.data.form.capsule === 'media' && t3.data.form.srcKey === 'webSearch' &&
  t3.patches.some(p => p.preview === null))
const t4 = fakeThis({ form: { modules: [] }, modulesMeta: META })
spec.pickAllModules.call(t4, { currentTarget: { dataset: { all: '1' } } })
const allPicked = t4.data.form.modules.length
spec.pickAllModules.call(t4, { currentTarget: { dataset: { all: '0' } } })
ok('E4 全选得到 18 项、全不选清空（以 meta 为唯一真源）',
  allPicked === META.length && t4.data.form.modules.length === 0,
  { allPicked, afterClear: t4.data.form.modules.length })
const t5 = fakeThis()
spec.toggleWeek.call(t5, { currentTarget: { dataset: { n: '3' } } })
spec.toggleWeek.call(t5, { currentTarget: { dataset: { n: '3' } } })
ok('E5 自定义星期可加可减，且强制 repeatIdx=3',
  t5.data.form.weekdays.length === 0 && t5.data.repeatIdx === 3)
ok('E6 预览走 task/build、保存走 task/create|update、列表/执行/启停/删除 action 齐全',
  ["'task/build'", "'task/create'", "'task/update'", "'task/list'", "'task/run'", "'task/toggle'", "'task/delete'", "'daily_report2/get'"]
    .every(s => page.indexOf(s) >= 0))
ok('E7 立即执行如实回报 ran=false（未真正下发）', /ran\s*===\s*false/.test(page))
  const t6 = fakeThis()
  calls.length = 0
  await spec.onLoad.call(t6, {})
  await new Promise(r => setTimeout(r, 0))
  ok('E8 onLoad 真跑会拉到 daily_report2/get（默认早报模块清单不再空）',
    calls.indexOf('daily_report2/get') >= 0, calls)
  ok('E9 onLoad 同时拉任务列表且未抛异常', calls.indexOf('task/list') >= 0, calls)
  ok('E10 冒烟脚本已改用 .psh-chip 选择器（不再数旧 .badge）',
    smokeRaw.indexOf('.page-subscribe-push .psh-chip') >= 0 &&
    smokeRaw.indexOf('.page-subscribe-push .badge') < 0)
  ok('E11 渲染树里所有 onClick={ctx.*} 都能在 spec 找到实现（无死按钮）',
    (() => {
      const names = Array.from(new Set(Array.from(page.matchAll(/on(?:Click|Change)={ctx\.(\w+)}/g)).map(m => m[1])))
      return names.length >= 12 && names.every(n => typeof spec[n] === 'function')
    })(), Array.from(new Set(Array.from(page.matchAll(/on(?:Click|Change)={ctx\.(\w+)}/g)).map(m => m[1]))))

  console.log('\n===============================================')
  if (fail === 0) { console.log('[PASS] 全部通过：' + pass + ' 条断言'); process.exit(0) }
  else { console.log('[FAIL] 失败 ' + fail + ' 条 / 共 ' + (pass + fail) + ' 条'); fails.forEach(f => console.log('   - ' + f)); process.exit(1) }
})().catch(e => { console.error('守卫执行异常:', e); process.exit(1) })
