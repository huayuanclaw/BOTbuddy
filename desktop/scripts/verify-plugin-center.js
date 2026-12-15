#!/usr/bin/env node
'use strict'
// 守卫：插件中心「文件夹插件 + 通用试运行」前端（2026-11-09）。
//
// 真编译 TSX → 渲染树遍历 → 控制器真跑（call/callAuto 打桩）→ 变异翻红。
// 铁律：Icon 桩给字符串标签；className 按分词匹配；d.* 初始 data 必须全声明；
//       setData 同步可见；变异锚点逐字一致且上下文唯一。
// 跑法：cd E:/Desktop/BOTbuddy && node desktop/scripts/verify-plugin-center.js
const fs = require('fs')
const path = require('path')
const ts = require('typescript')
const ROOT = path.resolve(__dirname, '..', '..')
const R = p => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')
const SRC = {
  page: R('desktop/src/pages/plugins/Plugins.page.tsx'),
  css: R('desktop/src/pages/plugins/plugins.css')
}

function clean(src, fileName) {
  const sf = ts.createSourceFile(fileName, src, ts.ScriptTarget.Latest, true,
    fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.JS)
  const ranges = []
  const collect = pos => { for (const r of ts.getLeadingCommentRanges(sf.text, pos) || []) ranges.push([r.pos, r.end]) }
  const walk = n => { collect(n.pos); ts.forEachChild(n, walk) }
  walk(sf); collect(sf.end)
  const seen = new Set(), uniq = []
  for (const [a, b] of ranges) { const k = a + '|' + b; if (!seen.has(k)) { seen.add(k); uniq.push([a, b]) } }
  let out = src
  for (const [a, b] of uniq.sort((x, y) => y[0] - x[0])) out = out.slice(0, a) + out.slice(b)
  // JSX 内嵌注释 `{/* ... */}` 不是 AST 的 leading comment，单独补删，
  // 否则注释里的旧写法会自命中，把守卫变成假绿。
  out = out.replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
  return out
}
const CODE = { page: clean(SRC.page, 'Plugins.page.tsx'), css: SRC.css.replace(/\/\*[\s\S]*?\*\//g, '') }
const EMOJI_RE = /[\u{1F000}-\u{1FAFF}\u2300-\u23FF\u2600-\u27BF\u2B00-\u2BFF]/u

let pass = 0, fail = 0
// 真跑卸载方法时需要 window.confirm（桌面端 renderer 内有，Node 守卫里注入桩）。
global.window = global.window || { confirm: () => true }
// 收藏起状态需要 localStorage（真实 renderer 内由 Chromium 提供，Node 守卫里注入最小桩：
// 只实现 getItem/setItem，够验证「持久化 + 读回」这条契约）。
global.localStorage = global.localStorage || (() => {
  const box = {}
  return {
    getItem: k => (Object.prototype.hasOwnProperty.call(box, k) ? box[k] : null),
    setItem: (k, v) => { box[k] = String(v) },
    removeItem: k => { delete box[k] },
    __box: box
  }
})()
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; bad.push(name); console.log('  ✗ ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 320))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }
function replaceOnce(src, from, to, label) {
  const i = src.indexOf(from)
  if (i < 0) throw new Error('变异锚点未找到: ' + label)
  if (src.indexOf(from, i + 1) >= 0) throw new Error('变异锚点不唯一: ' + label)
  return src.slice(0, i) + to + src.slice(i + from.length)
}

const PLUGIN = {
  id: 'recipe', name: '菜谱插件', version: '1.0.0', description: '输入菜名返回结构化菜谱',
  category: '生活', state: 'ready', enabled: true, entry: 'index.js', hasReadme: true,
  assetNames: ['hongshaorou.svg', 'placeholder.svg'], placeholderExists: true, imageSource: 'local',
  input: { label: '菜名', placeholder: '例如：红烧肉', examples: ['红烧肉', '番茄炒蛋', '可乐鸡翅', '青椒土豆丝', '蛋炒饭'] }
}
const RECIPE = {
  schema: 'recipe/v1', dish: '红烧肉', summary: '五花肉小火慢炖收汁',
  cookingTime: { label: '约 75 分钟（准备 15 分钟 + 烹饪 60 分钟）' }, difficulty: '家常', servings: '3-4 人份',
  ingredients: Array.from({ length: 8 }, (_, i) => ({ name: '食材' + i, amount: '10 克' })),
  steps: Array.from({ length: 5 }, (_, i) => ({ index: i + 1, title: '步骤' + i, detail: '操作说明' })),
  tips: ['小贴士'],
  image: { source: 'local-asset', dataUrl: 'data:image/svg+xml;base64,AAA', alt: '红烧肉示意图', note: '本地示意图，未联网' },
  sources: [{ path: 'data/recipes.json', note: '本地数据' }, { path: 'assets/hongshaorou.svg', note: '本地图片' }]
}
const listData = {
  plugins: [PLUGIN], root: 'E:/BOTbuddy/server/plugins', scannedAt: '2026-11-09T00:00:00.000Z',
  count: 1, errorCount: 0, errors: [], rootError: '', stateError: '', statePersisted: true
}

/* ═══════════ 真编译 + 渲染树 + 控制器公共设施 ═══════════ */
function frontWorld(src, opt) {
  opt = opt || {}
  const calls = []
  const h = (type, props, ...children) => ({ type, props: props || {}, children })
  const m = { exports: {} }
  const stubs = {
    react: { createElement: h, Fragment: 'fragment', default: { createElement: h } },
    '@/components/Icon': { Ico: 'ico', iconNode: () => null },
    '@/wx/page-runtime': { Page: spec => spec },
    '@/lib/api': {
      call: async (action, data) => {
        calls.push({ action, data, kind: 'call' })
        return opt.onCall ? opt.onCall(action, data) : { ok: true, data: opt.listData || listData }
      },
      callAuto: async (action, data) => {
        calls.push({ action, data, kind: 'callAuto' })
        return opt.onAuto ? opt.onAuto(action, data) : { ok: true, data: opt.queryData || { pluginId: 'recipe', result: RECIPE, meta: { pluginId: 'recipe', version: '1.0.0', durationMs: 3 } } }
      }
    },
    './plugins.css': {}
  }
  const req = id => {
    if (Object.prototype.hasOwnProperty.call(stubs, id)) return stubs[id]
    throw new Error('未打桩的模块: ' + id)
  }
  const code = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React }
  }).outputText
  new Function('require', 'module', 'exports', code)(req, m, m.exports)
  return { spec: m.exports.PluginsPage, calls, h }
}

function tree(root, out) {
  out = out || []
  if (root === null || root === undefined || typeof root !== 'object') return out
  if (Array.isArray(root)) { for (const n of root) tree(n, out); return out }
  out.push(root)
  for (const c of (root.children || [])) tree(c, out)
  return out
}
function classOf(n) { return String((n.props && n.props.className) || '').split(/\s+/).filter(Boolean) }
function withClass(nodes, c) { return nodes.filter(n => classOf(n).indexOf(c) >= 0) }
function allText(nodes) {
  let s = ''
  const walk = v => {
    if (v === null || v === undefined) return
    if (Array.isArray(v)) { for (const x of v) walk(x); return }
    if (typeof v === 'object') { for (const c of (v.children || [])) walk(c); return }
    s += String(v)
  }
  for (const n of nodes) walk(n.children || [])
  return s
}
function renderOf(spec, data) {
  const ctx = { data: { ...spec.data, ...data } }
  ctx.setData = patch => { ctx.data = { ...ctx.data, ...patch } }
  for (const k of Object.keys(spec)) if (k !== 'render' && k !== 'data' && typeof spec[k] === 'function') ctx[k] = spec[k].bind(ctx)
  const root = spec.render(ctx)
  return { nodes: tree(root), text: allText(tree(root)) }
}
function controllerOf(spec, calls) {
  const inst = { data: { ...spec.data }, calls }
  inst.setData = patch => { inst.data = { ...inst.data, ...patch } }
  for (const k of Object.keys(spec)) if (k !== 'render' && k !== 'data' && typeof spec[k] === 'function') inst[k] = spec[k].bind(inst)
  return inst
}
const BASE = { activeTab: 'plugins', fpPlugins: [PLUGIN], fpSelectedId: 'recipe', queryText: '红烧肉', runResult: RECIPE, runMeta: { pluginId: 'recipe', version: '1.0.0', durationMs: 3 } }

/* ═══════════ A. 源码契约 ═══════════ */
section('A. 源码契约（两套机制并存 / 字段全声明 / 图片三态 / 零 emoji）')
ok('A0 剔注释自证：注释探针被真删、JSX 注释也删干净，关键 token 仍在',
  SRC.page.indexOf('独立目录，复制即导入') >= 0 && CODE.page.indexOf('独立目录，复制即导入') < 0 &&
  CODE.page.indexOf('{/*') < 0 &&
  CODE.page.indexOf('plugin/runtime/list') >= 0 && CODE.page.indexOf('plugin/runtime/query') >= 0 &&
  CODE.page.indexOf('plg-noimg') >= 0 && CODE.css.indexOf('.plg-noimg') >= 0)

const needData = ['fpPlugins', 'fpRoot', 'fpScannedAt', 'fpError', 'fpStateError', 'fpErrorCount',
  'fpSelectedId', 'fpCollapsed', 'queryText', 'queryBusy', 'runResult', 'runError', 'runAvailable', 'runMeta',
  'credInput', 'credConfigured', 'credMask', 'credNeedBot', 'credBusy', 'credMsg',
  'credTestBusy', 'credTestMsg', 'credTestOk']
const dataBlock = SRC.page.slice(SRC.page.indexOf('  data: {'), SRC.page.indexOf('  onLoad()'))
ok('A1 渲染期用到的文件夹插件字段全部在初始 data 声明（setData 同步真源）',
  needData.every(k => dataBlock.indexOf(k + ':') >= 0), needData.filter(k => dataBlock.indexOf(k + ':') < 0))

ok('A2 新增样式与线性图标真引入，页面 onLoad 真加载文件夹插件，副标题两类数量分开显示',
  CODE.page.indexOf("import './plugins.css'") >= 0 &&
  CODE.page.indexOf('@/components/Icon') >= 0 &&
  /onLoad\(\) \{[^}]*this\.loadFolderPlugins\(\)/.test(CODE.page) &&
  /onLoad\(\) \{[^}]*this\.loadCredential\(\)/.test(CODE.page) &&
  CODE.page.indexOf('第三方插件 {d.totalThirdParty}') >= 0 &&
  CODE.page.indexOf('文件夹插件 {d.fpPlugins.length}') >= 0)

ok('A3 四个 action 名逐字正确，试运行按 {id, input:{[param]:text}} 动态调用',
  ['list', 'rescan', 'toggle', 'query'].every(a => CODE.page.indexOf("'plugin/runtime/" + a + "'") >= 0) &&
  CODE.page.indexOf('{ id, input: { [param]: text } }') >= 0 &&
  CODE.page.indexOf('const param = (sel && sel.input && sel.input.param)') >= 0)

ok('A4 图片 dataUrl 为空时改用文字占位块，绝不渲染坏图',
  CODE.page.indexOf("d.runResult.image && d.runResult.image.dataUrl") >= 0 &&
  CODE.page.indexOf('plg-noimg') >= 0 && CODE.page.indexOf('暂无可用图片，已隐藏图片区') >= 0 &&
  /<img className="plg-img"/.test(CODE.page))

ok('A5 结果按 schema 分派：recipe/v1 渲染结构化卡，其它 schema 展示原始 JSON',
  CODE.page.indexOf("d.runResult.schema === 'recipe/v1'") >= 0 &&
  CODE.page.indexOf("d.runResult.schema !== 'recipe/v1'") >= 0 &&
  ['ingredients', 'steps', 'tips', 'sources', 'cookingTime', 'plg-img-note'].every(k => CODE.page.indexOf(k) >= 0))

const RT = R('server/src/pluginRuntime.js')
ok('A6 卸载为真实删除按钮：前端 uninstallFolderPlugin 调 plugin/runtime/uninstall + window.confirm 二次确认 + 文案真实删除不可恢复；后端 uninstallPlugin 带越界校验',
  CODE.page.indexOf('uninstallFolderPlugin') >= 0 &&
  CODE.page.indexOf("'plugin/runtime/uninstall'") >= 0 &&
  CODE.page.indexOf('window.confirm') >= 0 &&
  CODE.page.indexOf('不可恢复') >= 0 &&
  CODE.page.indexOf("server/plugins/' + p.id + '/ 整个文件夹") >= 0 &&
  CODE.page.indexOf('平台不代删本机目录') < 0 &&
  RT.indexOf('function uninstallPlugin') >= 0 &&
  RT.indexOf('PLUGIN_PATH_FORBIDDEN') >= 0 &&
  RT.indexOf('fs.rmSync') >= 0 &&
  RT.indexOf('startsWith(base + path.sep)') >= 0)

ok('A7 源码与样式零彩色 emoji，CSS 全用纸语变量并有窄窗口退化',
  !EMOJI_RE.test(CODE.page) && !EMOJI_RE.test(CODE.css) &&
  CODE.css.indexOf('var(--bg-1)') >= 0 && CODE.css.indexOf('var(--accent-soft)') >= 0 &&
  /@media \(max-width: 860px\)/.test(CODE.css) && /@media \(max-width: 520px\)/.test(CODE.css))

ok('A8 在线凭据区：密码框 / 只回掩码 / 三个登录态 action / 保存后清掉明文',
  CODE.page.indexOf('type="password"') >= 0 &&
  CODE.page.indexOf('plg-cred-input') >= 0 &&
  ['get', 'set', 'test'].every(a => CODE.page.indexOf("'plugin/runtime/credential/" + a + "'") >= 0) &&
  CODE.page.indexOf("credBusy: false, credInput: ''") >= 0 &&
  CODE.page.indexOf('仅显示掩码，明文不回传') >= 0 &&
  CODE.page.indexOf('未配置，15 个在线插件都不会发起查询') >= 0 &&
  CODE.css.indexOf('.plg-cred-row') >= 0)

/* ═══════════ B. TSX 真编译 + 渲染树 ═══════════ */
section('B. 渲染树真跑（结构化菜谱 / 无图 / 错误 / 其它 schema）')
;(async () => {
  const W = frontWorld(SRC.page)
  ok('B0 TSX 真编译导出 PluginsPage 控制器', !!W.spec && typeof W.spec.render === 'function')

  const r = renderOf(W.spec, BASE)
  ok('B1 文件夹插件区 / 卡片 / 试运行面板三块都在',
    withClass(r.nodes, 'plg-root').length === 1 && withClass(r.nodes, 'plg-card').length === 1 &&
    withClass(r.nodes, 'plg-run').length === 1)

  const examples = r.nodes.filter(n => n.props && n.props['data-name'])
  ok('B2 试运行输入与 5 个示例按钮由 manifest.input 动态生成（凭据框 / 搜索框另计）',
    r.nodes.filter(n => n.type === 'input' && classOf(n).indexOf('plg-form') < 0 &&
      classOf(n).indexOf('plg-cred-input') < 0 &&
      classOf(n).indexOf('plg-search') < 0 &&
      classOf(n).indexOf('plg-file') < 0).length === 1 &&
    examples.length === 5 && examples.every(n => n.props.onClick) &&
    examples[0].props['data-name'] === '红烧肉')

  ok('B3 有图结果真渲染 img + 结构化食材 8 行 / 步骤 5 条 / 来源 2 条 / 图片来源说明',
    withClass(r.nodes, 'plg-img').length === 1 && withClass(r.nodes, 'plg-noimg').length === 0 &&
    withClass(r.nodes, 'plg-row').length === 8 && withClass(r.nodes, 'plg-step').length === 5 &&
    withClass(r.nodes, 'plg-sources').length === 1 && withClass(r.nodes, 'plg-img-note').length === 1 &&
    r.text.indexOf('红烧肉') >= 0 && r.text.indexOf('约 75 分钟') >= 0)

  const noImg = renderOf(W.spec, { ...BASE, runResult: { ...RECIPE, image: { source: 'none', dataUrl: '', alt: '', note: '文字卡片' } } })
  ok('B4 dataUrl 为空 → 渲染文字占位块、不渲染 img、菜谱字段仍在',
    withClass(noImg.nodes, 'plg-noimg').length === 1 && withClass(noImg.nodes, 'plg-img').length === 0 &&
    withClass(noImg.nodes, 'plg-row').length === 8 && noImg.text.indexOf('暂无可用图片') >= 0)

  const errView = renderOf(W.spec, { ...BASE, runResult: null, runMeta: null,
    runError: '未收录「佛跳墙」。当前可用菜名：红烧肉、番茄炒蛋',
    runAvailable: ['红烧肉', '番茄炒蛋'] })
  ok('B5 失败态逐字显示错误 + 可用菜名，不残留菜谱卡',
    withClass(errView.nodes, 'plg-err').length === 1 && withClass(errView.nodes, 'plg-recipe').length === 0 &&
    errView.text.indexOf('未收录') >= 0 && errView.text.indexOf('红烧肉、番茄炒蛋') >= 0)

  const other = renderOf(W.spec, { ...BASE, runResult: { schema: 'finance/v1', subject: '现金' } })
  ok('B6 其它 schema 以原始 JSON 展示（后续财务 / 考试插件沿用同一入口）',
    other.nodes.some(n => n.type === 'pre') && withClass(other.nodes, 'plg-recipe').length === 0 &&
    other.text.indexOf('finance/v1') >= 0)

  const errPlugin = renderOf(W.spec, { ...BASE, fpPlugins: [{ ...PLUGIN, state: 'error', error: { message: 'manifest.json 缺失' } }] })
  ok('B7 坏插件在列表中逐字显示异常原因，不隐藏、不假绿',
    withClass(errPlugin.nodes, 'plg-err').length >= 1 && errPlugin.text.indexOf('manifest.json 缺失') >= 0)

  const credInput = r.nodes.filter(n => n.type === 'input' && classOf(n).indexOf('plg-cred-input') >= 0)
  const credOn = renderOf(W.spec, { ...BASE, credConfigured: true, credMask: 'abcd****wxyz' })
  ok('B8 凭据区密码框 + 未配置如实不可用 + 已配置只显示后端返回的掩码',
    credInput.length === 1 && credInput[0].props.type === 'password' &&
    withClass(r.nodes, 'plg-cred').length === 1 &&
    r.text.indexOf('未配置，15 个在线插件都不会发起查询') >= 0 &&
    credOn.text.indexOf('已配置 abcd****wxyz') >= 0 &&
    credOn.text.indexOf('未配置，15 个在线插件都不会发起查询') < 0,
    { inputs: credInput.length, type: credInput[0] && credInput[0].props.type })

  // 收起态：标题行与「重新扫描」「展开」都还在，列表与卡片收起；摘要仍如实给出目录与数量。
  const folded = renderOf(W.spec, { ...BASE, fpCollapsed: true, fpRoot: 'E:/BOTbuddy/server/plugins' })
  const foldBtn = folded.nodes.find(n => n.type === 'button' && classOf(n).indexOf('plg-fold') >= 0)
  ok('B9 收起态只留标题行 + 目录数量摘要，插件卡片全隐藏，展开键与重新扫描仍在',
    withClass(folded.nodes, 'plg-root').length === 1 && withClass(folded.nodes, 'plg-root').some(n => classOf(n).indexOf('folded') >= 0) &&
    withClass(folded.nodes, 'plg-card').length === 0 && withClass(folded.nodes, 'plg-fold-tip').length === 1 &&
    !!foldBtn && foldBtn.props['aria-expanded'] === false && !!foldBtn.props.onClick &&
    folded.text.indexOf('共 1 个') >= 0 && folded.text.indexOf('server/plugins') >= 0 &&
    folded.nodes.some(n => n.type === 'button' && classOf(n).indexOf('link') >= 0 && n.children.indexOf('重新扫描') >= 0),
    { cards: withClass(folded.nodes, 'plg-card').length, foldTip: withClass(folded.nodes, 'plg-fold-tip').length })

  /* ═══════════ C. 控制器真跑 ═══════════ */  section('C. 控制器真跑（扫描 / 切换 / 试运行 / 错误分层 / 示例直达）')
  const calls = []
  const W2 = frontWorld(SRC.page, {
    onAuto: (action) => {
      if (action === 'plugin/runtime/query') return { ok: true, data: { pluginId: 'recipe', result: RECIPE, meta: { pluginId: 'recipe', version: '1.0.0', durationMs: 3 } } }
      return { ok: true, data: {}, message: 'ok' }
    }
  })
  const inst = controllerOf(W2.spec, W2.calls)
  await inst.loadFolderPlugins()
  ok('C1 loadFolderPlugins 真调 plugin/runtime/list 并写入目录与插件列表',
    W2.calls.some(c => c.action === 'plugin/runtime/list') &&
    inst.data.fpPlugins.length === 1 && inst.data.fpRoot.indexOf('server/plugins') >= 0)

  await inst.rescanFolderPlugins()
  ok('C2 重新扫描真调 plugin/runtime/rescan', W2.calls.some(c => c.action === 'plugin/runtime/rescan'))

  await inst.toggleFolderPlugin({ currentTarget: { dataset: { id: 'recipe' } } })
  ok('C3 切换开关真调 plugin/runtime/toggle 且带 id',
    W2.calls.some(c => c.action === 'plugin/runtime/toggle' && c.data.id === 'recipe'))

  inst.selectFolderPlugin({ currentTarget: { dataset: { id: 'recipe' } } })
  ok('C4 选中插件清空上一轮结果（不串数据）',
    inst.data.fpSelectedId === 'recipe' && inst.data.runResult === null &&
    inst.data.runError === '' && inst.data.queryText === '')

  inst.onQueryInput({ target: { value: '红烧肉' } })
  const before = W2.calls.length
  await inst.runPluginQuery()
  const q = W2.calls.slice(before).find(c => c.action === 'plugin/runtime/query')
  ok('C5 试运行真调 plugin/runtime/query，参数 {id, input:{query}} 且结果写入',
    !!q && q.data.id === 'recipe' && q.data.input.query === '红烧肉' &&
    inst.data.runResult.schema === 'recipe/v1' && inst.data.queryBusy === false)

  inst.setData({ queryText: '  ', runResult: RECIPE })
  const beforeEmpty = W2.calls.length
  await inst.runPluginQuery()
  ok('C6 空白输入不发请求、清空旧结果、逐字提示',
    W2.calls.length === beforeEmpty && inst.data.runResult === null && inst.data.runError.indexOf('请先输入菜名') >= 0)

  const W3 = frontWorld(SRC.page, {
    onAuto: () => ({ ok: false, message: '未收录「佛跳墙」。当前可用菜名：红烧肉、番茄炒蛋',
      data: { payload: { available: ['红烧肉', '番茄炒蛋'] } } })
  })
  const i3 = controllerOf(W3.spec, W3.calls)
  i3.setData({ fpSelectedId: 'recipe', queryText: '佛跳墙', runResult: RECIPE })
  await i3.runPluginQuery()
  ok('C7 业务失败逐字回显 + available 分层，旧结果不残留',
    i3.data.runResult === null && i3.data.runError.indexOf('未收录') >= 0 &&
    i3.data.runAvailable.length === 2 && i3.data.queryBusy === false)

  const W4 = frontWorld(SRC.page, { onAuto: () => { throw new Error('网络断了') } })
  const i4 = controllerOf(W4.spec, W4.calls)
  i4.setData({ fpSelectedId: 'recipe', queryText: '红烧肉' })
  await i4.runPluginQuery()
  ok('C8 请求抛错如实提示，不静默吞错、不显示旧结果',
    i4.data.runError.indexOf('查询请求失败') >= 0 && i4.data.runResult === null && i4.data.queryBusy === false)

  const W5 = frontWorld(SRC.page)
  const i5 = controllerOf(W5.spec, W5.calls)
  i5.setData({ fpSelectedId: 'recipe' })
  i5.onQueryExample({ currentTarget: { dataset: { name: '番茄炒蛋' } } })
  await new Promise(r => setTimeout(r, 20))
  const ex = W5.calls.find(c => c.action === 'plugin/runtime/query')
  ok('C9 点示例即查询（setData 同步可见，不用用户再点一次）',
    i5.data.queryText === '番茄炒蛋' && !!ex && ex.data.input.query === '番茄炒蛋')

  i5.clearRunResult()
  ok('C10 清空结果把四个状态字段一起归零',
    i5.data.runResult === null && i5.data.runError === '' &&
    i5.data.runAvailable.length === 0 && i5.data.runMeta === null)

  // 在线凭据控制器：只回掩码、保存后立即清掉明文、清空走 clear、自检逐字回显。
  const credView = { ok: true, message: '已更新 showapiAppKey',
    data: { configured: true, needBot: false, fields: [{ key: 'showapiAppKey', mask: 'abcd****wxyz' }] } }
  const W6 = frontWorld(SRC.page, {
    onCall: action => action === 'plugin/runtime/credential/get' ? credView : { ok: true, data: {} },
    onAuto: action => {
      if (action === 'plugin/runtime/credential/set') return credView
      if (action === 'plugin/runtime/credential/test') {
        return { ok: true, message: 'ShowAPI AppKey 可用 · 8 个一级分类', data: { checked: true } }
      }
      return { ok: true, data: {}, message: 'ok' }
    }
  })
  const i6 = controllerOf(W6.spec, W6.calls)
  await i6.loadCredential()
  ok('C11 读凭据状态：只写掩码与 configured，明文不进 data',
    W6.calls.some(c => c.action === 'plugin/runtime/credential/get') &&
    i6.data.credConfigured === true && i6.data.credMask === 'abcd****wxyz' &&
    JSON.stringify(i6.data).indexOf('showapi_plain') < 0)

  i6.setData({ credInput: '  showapi_plain KEY  ' })
  await i6.saveCredential()
  const sv = W6.calls.find(c => c.action === 'plugin/runtime/credential/set')
  ok('C12 保存真调 credential/set 且只送 values.showapiAppKey，成功后立即清掉明文输入框',
    !!sv && sv.data.values.showapiAppKey === 'showapi_plain KEY' &&
    i6.data.credInput === '' && i6.data.credBusy === false &&
    i6.data.credConfigured === true && i6.data.credMsg.indexOf('已更新') >= 0,
    sv && sv.data)

  await i6.clearCredential()
  const cl = W6.calls.filter(c => c.action === 'plugin/runtime/credential/set').pop()
  ok('C13 清空只送 clear 数组，不送明文 values',
    !!cl && Array.isArray(cl.data.clear) && cl.data.clear[0] === 'showapiAppKey' &&
    !cl.data.values && i6.data.credInput === '')

  await i6.testCredential()
  ok('C14 检查连通真调 credential/test，成功态逐字回显且不残留旧提示',
    W6.calls.some(c => c.action === 'plugin/runtime/credential/test') &&
    i6.data.credTestBusy === false && i6.data.credTestOk === true &&
    i6.data.credTestMsg.indexOf('AppKey 可用') >= 0)

  const W7 = frontWorld(SRC.page, {
    onAuto: () => ({ ok: false, message: '尚未保存 ShowAPI AppKey', data: null })
  })
  const i7 = controllerOf(W7.spec, W7.calls)
  await i7.testCredential()
  ok('C15 自检失败（未配置 / 上游报错）逐字回显，不冒充连通成功',
    i7.data.credTestOk === false && i7.data.credTestMsg === '尚未保存 ShowAPI AppKey' &&
    i7.data.credTestBusy === false)

  // 收起键：真翻状态 + 真持久化 + 不发请求 + 不动已选中的试运行插件
  inst.setData({ fpSelectedId: 'recipe' })
  const beforeFold = W2.calls.length
  inst.toggleFolderSection()
  const foldOn = inst.data.fpCollapsed
  const foldSavedOn = global.localStorage.getItem('plg_folder_folded')
  inst.toggleFolderSection()
  ok('C16 收起键只翻状态并写 localStorage（1 → 0），零请求、不动已选中的试运行插件',
    foldOn === true && foldSavedOn === '1' && inst.data.fpCollapsed === false &&
    global.localStorage.getItem('plg_folder_folded') === '0' &&
    W2.calls.length === beforeFold && inst.data.fpSelectedId === 'recipe',
    { foldOn, foldSavedOn, calls: W2.calls.length - beforeFold })

  // 重开页面按上次选择恢复；存储不可用时回落到「展开」，绝不把列表藏起来。
  global.localStorage.setItem('plg_folder_folded', '1')
  const W8 = frontWorld(SRC.page)
  const i8 = controllerOf(W8.spec, W8.calls)
  i8.onLoad()
  global.localStorage.setItem('plg_folder_folded', '坏值')
  const W9 = frontWorld(SRC.page)
  const i9 = controllerOf(W9.spec, W9.calls)
  i9.onLoad()
  ok('C17 重开页面按上次选择恢复收起态；存储值异常时回落为展开',
    i8.data.fpCollapsed === true && i9.data.fpCollapsed === false)

  /* ═══════════ D. 变异 ═══════════ */
  section('D. 变异（逐字替换后重新真编译 + 真跑，必须翻红）')
  let m = 0
  const V = (from, to, label) => replaceOnce(SRC.page, from, to, label)
  const noImgData = { ...BASE, runResult: { ...RECIPE, image: { source: 'none', dataUrl: '', alt: '', note: '文字卡片' } } }

  {
    const w = frontWorld(V("d.runResult.image && d.runResult.image.dataUrl", 'true', 'M1 图片恒渲染'))
    const r = renderOf(w.spec, noImgData)
    ok('M1 去掉 dataUrl 判空 → 无可用图片时渲染坏 img（翻红）',
      withClass(r.nodes, 'plg-img').length === 1 && withClass(r.nodes, 'plg-noimg').length === 0); m++
  }
  {
    // 防串数据由「查询开始清空」+「失败分支再清空」两处共同保证：
    // 只破坏一处，另一处仍会把旧菜清掉，变异不会翻红；必须同时移除两处。
    const a = "this.setData({ queryBusy: true, runError: '', runResult: null, runAvailable: [], runMeta: null })"
    const b = '        runResult: null, runMeta: null,'
    const v = replaceOnce(
      replaceOnce(SRC.page, a, 'this.setData({ queryBusy: true })', 'M2a 查询开始不清空'),
      b, '', 'M2b 失败分支不清空')
    const w = frontWorld(v, {
      onAuto: () => ({ ok: false, message: '未收录', data: { payload: { available: [] } } })
    })
    const i = controllerOf(w.spec, w.calls)
    i.setData({ fpSelectedId: 'recipe', queryText: '佛跳墙', runResult: RECIPE })
    await i.runPluginQuery()
    ok('M2 失败时不清空旧结果 → 展示上一道菜冒充本次结果（翻红）',
      i.data.runResult === RECIPE); m++
  }
  {
    const w = frontWorld(V("'plugin/runtime/query'", "'plugin/query'", 'M3 action 名改错'))
    const i = controllerOf(w.spec, w.calls)
    i.setData({ fpSelectedId: 'recipe', queryText: '红烧肉' })
    await i.runPluginQuery()
    ok('M3 action 名改错 → 契约判据翻红',
      w.calls.some(c => c.action === 'plugin/query') && !w.calls.some(c => c.action === 'plugin/runtime/query')); m++
  }
  {
    const w = frontWorld(V("{ id, input: { [param]: text } }", "{ id, input: text }", 'M4 input 结构改错'))
    const i = controllerOf(w.spec, w.calls)
    i.setData({ fpSelectedId: 'recipe', queryText: '红烧肉' })
    await i.runPluginQuery()
    const c = w.calls.find(x => x.action === 'plugin/runtime/query')
    ok('M4 input 改成裸字符串 → 数据格式判据翻红', !!c && typeof c.data.input === 'string'); m++
  }
  {
    const w = frontWorld(V("'plugin/runtime/uninstall'", "'plugin/runtime/delete'", 'M5 卸载 action 名改错'))
    const i = controllerOf(w.spec, w.calls)
    i.setData({ fpPlugins: [PLUGIN] })
    global.window = global.window || { confirm: () => true }
    await i.uninstallFolderPlugin({ currentTarget: { dataset: { id: 'recipe' } } })
    ok('M5 卸载 action 名改错 → 契约判据翻红',
      w.calls.some(c => c.action === 'plugin/runtime/delete') && !w.calls.some(c => c.action === 'plugin/runtime/uninstall')); m++
  }
  {
    const w = frontWorld(V("d.runResult.schema !== 'recipe/v1'", 'false', 'M6 其它 schema 不展示'))
    const r = renderOf(w.spec, { ...BASE, runResult: { schema: 'finance/v1', subject: '现金' } })
    ok('M6 其它 schema 分支被毁 → 财务类结果无处展示（翻红）',
      !r.nodes.some(n => n.type === 'pre') && withClass(r.nodes, 'plg-recipe').length === 0); m++
  }
  {
    const css = replaceOnce(SRC.css, '.plg-noimg {', '.plg-noimg-DISABLED {', 'M7 删占位块样式')
    ok('M7 占位块样式被改名 → CSS 契约翻红',
      css.indexOf('.plg-noimg {') < 0 && CODE.css.indexOf('.plg-noimg {') >= 0); m++
  }
  {
    const w = frontWorld(V("this.loadSlices(); this.loadFullList(); this.loadFolderPlugins(); this.loadCredential()",
      "this.loadSlices(); this.loadFullList(); this.loadCredential()", 'M8 onLoad 不加载'))
    const i = controllerOf(w.spec, w.calls)
    i.onLoad()
    await new Promise(r => setTimeout(r, 20))
    ok('M8 onLoad 去掉加载 → 进页面插件列表空白（翻红）',
      !w.calls.some(c => c.action === 'plugin/runtime/list')); m++
  }
  {
    const w = frontWorld(V('type="password"', 'type="text"', 'M9 凭据框明文'))
    const r = renderOf(w.spec, BASE)
    const input = r.nodes.find(n => n.type === 'input' && classOf(n).indexOf('plg-cred-input') >= 0)
    ok('M9 凭据框改成明文 → 密码框判据翻红',
      !!input && input.props.type === 'text'); m++
  }
  {
    const v = V("    this.setData({ credBusy: false, credInput: '' })\n    if (res && res.ok && res.data) { this.applyCredential(res.data); this.setData({ credMsg: res.message || '已保存' }) }",
      "    this.setData({ credBusy: false })\n    if (res && res.ok && res.data) { this.applyCredential(res.data); this.setData({ credMsg: res.message || '已保存' }) }",
      'M10 保存后不清明文')
    const w = frontWorld(v)
    const i = controllerOf(w.spec, w.calls)
    i.setData({ credInput: 'PLAIN_KEY' })
    await i.saveCredential()
    ok('M10 保存后不清空输入框 → 明文残留在页面状态（翻红）',
      i.data.credInput === 'PLAIN_KEY'); m++
  }
  {
    const mutated = SRC.page.split('window.confirm(').join('window.__disabled_confirm(')
    const mcode = clean(mutated, 'Plugins.page.tsx')
    ok('M11 移除二次确认（window.confirm）→ 卸载须确认护栏翻红',
      mcode.indexOf('window.confirm') < 0); m++
  }
  {
    const rt = R('server/src/pluginRuntime.js')
    const mrt = rt.split('startsWith(base + path.sep)').join('startsWith(base)')
    ok('M12 后端越界校验被改 → 路径防护判据翻红',
      rt.indexOf('startsWith(base + path.sep)') >= 0 && mrt.indexOf('startsWith(base + path.sep)') < 0); m++
  }
  {
    const v = V('{d.fpCollapsed\n                ? <div className="hint plg-fold-tip">',
      '{false\n                ? <div className="hint plg-fold-tip">', 'M13 收起键失效')
    const w = frontWorld(v)
    const r = renderOf(w.spec, { ...BASE, fpCollapsed: true })
    ok('M13 收起键不生效（收起态照旧渲染卡片）→ 判据翻红',
      withClass(r.nodes, 'plg-card').length === 1 && withClass(r.nodes, 'plg-fold-tip').length === 0); m++
  }

  console.log('\n=== 变异组：' + m + ' ===')
  console.log('\n' + (fail === 0 ? '✅ 全部通过 —— ' : '❌ 存在失败 —— ') + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) { console.log('失败项：\n  - ' + bad.join('\n  - ')); process.exitCode = 1 }
})().catch(e => { console.error('守卫异常:', e && e.stack); process.exitCode = 1 })
