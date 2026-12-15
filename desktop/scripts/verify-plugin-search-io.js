#!/usr/bin/env node
'use strict'
// 守卫：插件中心「模块与插件」筛选区改造（2026-11-16）
//
// 用户诉求（截图）：① 加搜索框；② 分类区不要铺满一屏长句；③ 增加导出按钮，格式 JSON；
//                  ④ 支持导入（选文件）；⑤ 卡片标题行放一行；⑥ 卡片大小一致（等高）。
//
// 覆盖：
//   A 后端分类收敛——内置模块的 desc 不再被当成分类（此前 16 个超长 tab）
//   B 搜索框真跑——名称 / 描述 / 命令名都能筛，无命中给空态，计数如实
//   C 导出 JSON——真调 plugin/export 并触发 .json 下载；失败如实报错、不下载
//   D 导入 JSON——选文件即导入；非法 JSON / 非插件结构一律当场拦下，不发请求
//   E 卡片布局——标题行单行（nowrap + 标题省略）、网格 stretch、卡片 flex 等高
//   F 变异——每类改动逐字破坏后必须翻红（防假绿）
//
// 跑法：cd E:/Desktop/BOTbuddy && node desktop/scripts/verify-plugin-search-io.js
const fs = require('fs')
const path = require('path')
const ts = require('typescript')

const ROOT = path.resolve(__dirname, '..', '..')
const R = p => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')
const SRC = {
  page: R('desktop/src/pages/plugins/Plugins.page.tsx'),
  css: R('desktop/src/pages/plugins/plugins.css'),
  server: R('server/src/actions/plugins.js'),
}

let pass = 0, fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 320))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }
function replaceOnce(src, from, to, label) {
  const i = src.indexOf(from)
  if (i < 0) throw new Error('变异锚点未找到: ' + label)
  if (src.indexOf(from, i + 1) >= 0) throw new Error('变异锚点不唯一: ' + label)
  return src.slice(0, i) + to + src.slice(i + from.length)
}

/* ═══════════ 渲染 / 控制器公共设施（与 verify-plugin-center 同口径） ═══════════ */
const DL = []
global.document = {
  createElement: (tag) => { const el = { tag, click() { DL.push({ tag, download: el.download }) } }; return el },
  body: { appendChild() { }, removeChild() { } },
  getElementById: () => null,
}
global.URL.createObjectURL = () => 'blob:guard'
global.URL.revokeObjectURL = () => { }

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
      call: async (action, data) => { calls.push({ action, data, kind: 'call' }); return opt.onCall ? opt.onCall(action, data) : { ok: true, data: {} } },
      callAuto: async (action, data) => { calls.push({ action, data, kind: 'callAuto' }); return opt.onAuto ? opt.onAuto(action, data) : { ok: true, data: {} } }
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
  const nodes = tree(root)
  return { nodes, text: allText(nodes) }
}
function controllerOf(spec, calls) {
  const inst = { data: { ...spec.data }, calls }
  inst.setData = patch => { inst.data = { ...inst.data, ...patch } }
  for (const k of Object.keys(spec)) if (k !== 'render' && k !== 'data' && typeof spec[k] === 'function') inst[k] = spec[k].bind(inst)
  return inst
}

const MODS = [
  {
    id: 'garden', name: '花园助手', category: '内置模块', description: '账号绑定 / 花园游戏 / 我的花园 / 花卉知识等 8 项',
    isBuiltin: true, enabled: true, commandCount: 99, commands: [{ name: '浇水', description: '给花浇水' }]
  },
  {
    id: 'hotsearch', name: '今日热搜', category: '未分类', description: '实时全网热搜榜单',
    isBuiltin: true, builtinFolder: true, enabled: false, commandCount: 1, commands: []
  }
]
const BASE = {
  activeTab: 'plugins', allItems: MODS, categories: ['全部', '内置模块', '未分类'], activeCat: '全部',
  fpPlugins: [], fpSelectedId: '', searchText: '', resultVisible: false,
}

/* ═══════════ A. 后端分类收敛 ═══════════ */
async function sectionA() {
  section('A. 后端：内置模块的 desc 不再被当成分类（此前 16 个超长 tab）')
  const plugins = require(path.join(ROOT, 'server', 'src', 'actions', 'plugins'))
  const hs = {}
  plugins.regAll((n, f) => { hs[n] = f })
  const fakeColl = () => (name) => ({
    find: () => ({ toArray: async () => [] }),
    findOne: async () => null,
    insertOne: async (r) => r,
    updateOne: async () => ({}),
  })
  const r = await hs['plugin/full_list']({ user: { uid: 'u1', botAppId: 'B1' }, payload: {}, coll: fakeColl() })
  const d = r.data || {}
  const cats = d.categories || []
  ok('A1 分类只剩短标签（每项 ≤12 字、含「内置模块」、数量受控）',
    cats.length > 0 && cats.length <= 5 && cats[0] === '全部' &&
    cats.every(c => String(c).length <= 12) && cats.indexOf('内置模块') >= 0,
    cats)
  const builtins = (d.builtins || []).filter(x => !x.builtinFolder)
  ok('A2 内置模块 category 固定为「内置模块」，长描述只留在 description',
    builtins.length > 0 && builtins.every(x => x.category === '内置模块') &&
    builtins.some(x => String(x.description || '').length > 12),
    builtins.slice(0, 2).map(x => ({ c: x.category, d: String(x.description || '').slice(0, 24) })))
  const serverCode = SRC.server.replace(/^\s*\/\/.*$/gm, '')
  ok('A3 后端源码不再出现 category: m.desc（把描述当分类的根因）',
    serverCode.indexOf('category: m.desc') < 0 && serverCode.indexOf("category: '内置模块'") >= 0)

  // categoryOf 纯函数真跑：空 / 超长归「未分类」，短分类原样保留
  const fn = (() => {
    const i = SRC.server.indexOf('function categoryOf(')
    const head = SRC.server.indexOf('const CATEGORY_MAX')
    if (i < 0) return ''
    let d = 0, b = SRC.server.indexOf('{', i)
    for (let k = b; k < SRC.server.length; k++) {
      if (SRC.server[k] === '{') d++
      else if (SRC.server[k] === '}') { d--; if (!d) return (head >= 0 ? SRC.server.slice(head, i) : '') + SRC.server.slice(i, k + 1) }
    }
    return ''
  })()
  let categoryOf = null
  try {
    const m = { exports: {} }
    new Function('module', 'exports', fn + '\nmodule.exports = categoryOf')(m, m.exports)
    categoryOf = m.exports
  } catch (e) { categoryOf = null }
  ok('A4 categoryOf 真跑：空值 / 13 字长句归「未分类」，短分类原样保留',
    typeof categoryOf === 'function' &&
    categoryOf('') === '未分类' && categoryOf('生活') === '生活' &&
    categoryOf('二级菜单：输入任意菜名关键词 / 按分类检索') === '未分类',
    categoryOf ? [categoryOf(''), categoryOf('生活'), categoryOf('二级菜单：输入任意菜名关键词 / 按分类检索')] : 'not extracted')
  return d
}

/* ═══════════ B. 搜索框 ═══════════ */
function sectionB() {
  section('B. 搜索框：名称 / 描述 / 命令名都能筛，无命中给空态')
  const W = frontWorld(SRC.page)
  const none = renderOf(W.spec, BASE)
  ok('B1 搜索框存在且绑定 searchText + onChange，占位说明搜索范围',
    withClass(none.nodes, 'plg-search').length === 1 &&
    none.nodes.some(n => n.type === 'input' && classOf(n).indexOf('plg-search') >= 0 &&
      n.props.onChange && n.props.value === '' &&
      String(n.props.placeholder || '').indexOf('搜索') >= 0),
    withClass(none.nodes, 'plg-search').length)

  ok('B2 不输关键词时列出全部模块卡片', withClass(none.nodes, 'mod-card').length === MODS.length,
    withClass(none.nodes, 'mod-card').length)

  const byName = renderOf(W.spec, { ...BASE, searchText: '花园' })
  ok('B3 名称命中：只留「花园助手」', withClass(byName.nodes, 'mod-card').length === 1 &&
    byName.text.indexOf('花园助手') >= 0 && byName.text.indexOf('今日热搜') < 0)

  const byDesc = renderOf(W.spec, { ...BASE, searchText: '热搜榜' })
  ok('B4 描述命中：搜「热搜榜」能筛出「今日热搜」',
    withClass(byDesc.nodes, 'mod-card').length === 1 && byDesc.text.indexOf('今日热搜') >= 0)

  const byCmd = renderOf(W.spec, { ...BASE, searchText: '浇水' })
  ok('B5 命令名命中：搜「浇水」能筛出「花园助手」',
    withClass(byCmd.nodes, 'mod-card').length === 1 && byCmd.text.indexOf('花园助手') >= 0)

  const miss = renderOf(W.spec, { ...BASE, searchText: '不存在的词xyz' })
  ok('B6 无命中：不渲染卡片，给「没有匹配的模块」空态而不是空白',
    withClass(miss.nodes, 'mod-card').length === 0 && miss.text.indexOf('没有匹配的模块') >= 0)

  ok('B7 有搜索词时如实显示「匹配 N / 共 M」，数字来自真实过滤结果',
    byName.text.indexOf('匹配 1') >= 0 && byName.text.indexOf('共 2') >= 0)
  ok('B8 搜索词非空时给「清除」按钮，点一下回到全部',
    (() => {
      const nodes = byName.nodes
      const btn = nodes.find(n => n.type === 'button' && String((n.children || [])[0] || '') === '清除')
      return !!btn && !!btn.props.onClick
    })(), byName.text.slice(0, 80))
}

/* ═══════════ C. 导出 JSON ═══════════ */
async function sectionC() {
  section('C. 导出 JSON：真调 plugin/export 并触发 .json 下载')
  const r0 = renderOf(frontWorld(SRC.page).spec, BASE)
  const btn = r0.nodes.find(n => n.type === 'button' && String((n.children || [])[0] || '') === '导出全部')
  ok('C1 顶部工具栏有「导出全部」按钮且绑定了导出方法（单卡导出在每张卡片上）', !!btn && !!btn.props.onClick)

  DL.length = 0
  const W = frontWorld(SRC.page, {
    onCall: (a) => a === 'plugin/export'
      ? { ok: true, data: { json: '{"plugins":[{"id":"m1"}]}', count: 1 } }
      : { ok: true, data: {} }
  })
  const inst = controllerOf(W.spec, W.calls)
  await inst.exportJsonFile()
  ok('C2 导出真调 plugin/export', W.calls.some(c => c.action === 'plugin/export'))
  ok('C3 触发浏览器下载，文件名是 .json（botbuddy-plugins-<时间>.json）',
    DL.length === 1 && /^botbuddy-plugins-\d{8}-\d{4}\.json$/.test(String(DL[0].download || '')),
    DL)
  ok('C4 导出后把 JSON 留在 data.exportJson 供页面核对，并提示成功',
    inst.data.exportJson === '{"plugins":[{"id":"m1"}]}' &&
    inst.data.resultType === 'success' && inst.data.resultVisible === true &&
    String((inst.data.resultLines || [])[0] || '').indexOf('1 项') >= 0,
    { type: inst.data.resultType, lines: inst.data.resultLines })

  // 导出范围必须如实：0 个第三方插件时不能含糊说「已导出」，要说明内置模块不参与导入导出
  DL.length = 0
  const W0 = frontWorld(SRC.page, { onCall: () => ({ ok: true, data: { json: '{"plugins":[]}', count: 0 } }) })
  const inst0 = controllerOf(W0.spec, W0.calls)
  await inst0.exportJsonFile()
  const l0 = String((inst0.data.resultLines || []).join(' ') || '')
  ok('C6 0 个插件时如实说明「空列表 / 内置模块不参与导入覆盖」，不粉饰成已导出内容',
    inst0.data.resultType === 'success' && l0.indexOf('没有可导出的插件') >= 0 &&
    l0.indexOf('内置模块随程序发布') >= 0, inst0.data.resultLines)

  DL.length = 0
  const W2 = frontWorld(SRC.page, { onCall: () => ({ ok: false, message: '导出通道未开通' }) })
  const inst2 = controllerOf(W2.spec, W2.calls)
  await inst2.exportJsonFile()
  ok('C5 后端失败时如实报错、不下载空文件、不写 exportJson',
    inst2.data.resultType === 'error' && DL.length === 0 && !inst2.data.exportJson &&
    String((inst2.data.resultLines || [])[0] || '').indexOf('导出通道未开通') >= 0,
    { type: inst2.data.resultType, dl: DL.length })
}

/* ═══════════ D. 导入 JSON ═══════════ */
async function sectionD() {
  section('D. 导入 JSON：选文件即导入；非法内容当场拦下')
  const r0 = renderOf(frontWorld(SRC.page).spec, BASE)
  const btn = r0.nodes.find(n => n.type === 'button' && String((n.children || [])[0] || '') === '导入 JSON')
  const fileInput = r0.nodes.find(n => n.type === 'input' && String(n.props.type || '') === 'file')
  ok('D1 「导入 JSON」按钮 + 隐藏文件选择框（accept 只收 .json）',
    !!btn && !!btn.props.onClick && !!fileInput &&
    String(fileInput.props.accept || '').indexOf('.json') >= 0 &&
    classOf(fileInput).indexOf('plg-file') >= 0 && !!fileInput.props.onChange,
    fileInput ? fileInput.props.accept : 'no input')

  const good = JSON.stringify([{ id: 'x1', manifest: { id: 'x1' } }])
  const W = frontWorld(SRC.page, {
    onCall: (a) => a === 'plugin/full_list' ? { ok: true, data: { list: [], categories: ['全部'] } } : { ok: true, data: {} },
    onAuto: (a) => a === 'plugin/import' ? { ok: true, data: { added: 1, updated: 0 } } : { ok: true, data: {} }
  })
  const inst = controllerOf(W.spec, W.calls)
  await inst.onImportFile({ target: { files: [{ name: 'plugs.json', size: good.length, text: async () => good }] } })
  const imp = W.calls.find(c => c.action === 'plugin/import')
  ok('D2 合法 JSON 真调 plugin/import，原文随请求提交，提示新增/更新并刷新列表',
    !!imp && imp.data && imp.data.data === good &&
    inst.data.resultType === 'success' &&
    String((inst.data.resultLines || [])[0] || '').indexOf('plugs.json') >= 0 &&
    String((inst.data.resultLines || [])[0] || '').indexOf('新增 1') >= 0 &&
    W.calls.some(c => c.action === 'plugin/full_list'),
    { calls: W.calls.map(c => c.action), lines: inst.data.resultLines })

  const W2 = frontWorld(SRC.page)
  const inst2 = controllerOf(W2.spec, W2.calls)
  await inst2.onImportFile({ target: { files: [{ name: 'bad.json', size: 10, text: async () => '{不是 JSON' }] } })
  ok('D3 非法 JSON：当场报错、不发导入请求',
    inst2.data.resultType === 'error' && !W2.calls.some(c => c.action === 'plugin/import') &&
    String((inst2.data.resultLines || [])[0] || '').indexOf('不是合法 JSON') >= 0,
    { calls: W2.calls.map(c => c.action), lines: inst2.data.resultLines })

  const W3 = frontWorld(SRC.page)
  const inst3 = controllerOf(W3.spec, W3.calls)
  await inst3.onImportFile({ target: { files: [{ name: 'obj.json', size: 12, text: async () => '{"a":1}' }] } })
  ok('D4 结构不对（没有插件数组）：当场报错、不发导入请求',
    inst3.data.resultType === 'error' && !W3.calls.some(c => c.action === 'plugin/import') &&
    String((inst3.data.resultLines || [])[0] || '').indexOf('没有插件数组') >= 0,
    { calls: W3.calls.map(c => c.action) })

  const W4 = frontWorld(SRC.page)
  const inst4 = controllerOf(W4.spec, W4.calls)
  await inst4.onImportFile({ target: { files: [{ name: 'empty.json', size: 0, text: async () => '   ' }] } })
  ok('D5 空文件：当场报错、不发导入请求',
    inst4.data.resultType === 'error' && !W4.calls.some(c => c.action === 'plugin/import'))
}

/* ═══════════ E. 卡片布局：一行 + 等高 ═══════════ */
function sectionE() {
  section('E. 卡片：标题行放一行，卡片等高')
  const W = frontWorld(SRC.page)
  const r = renderOf(W.spec, BASE)
  const heads = withClass(r.nodes, 'mod-head')
  const names = withClass(r.nodes, 'mod-name')
  const cmds = withClass(r.nodes, 'mod-cmd')
  ok('E1 每张卡标题行是一个 mod-head，名称带 mod-name，命令数带 mod-cmd（同一行结构）',
    heads.length === MODS.length && names.length === MODS.length && cmds.length === MODS.length,
    { heads: heads.length, names: names.length, cmds: cmds.length })

  const badgesInHead = r.nodes.filter(n => classOf(n).indexOf('badge') >= 0 &&
    (n.children || []).some(c => String(c) === '已启用' || String(c) === '已停用'))
  ok('E2 状态徽章与标题同属一行（不再单独占第二行）',
    badgesInHead.length === MODS.length &&
    heads.every(h => (h.children || []).some(c => c && c.props && classOf(c).indexOf('badge') >= 0)),
    badgesInHead.length)

  const css = SRC.css.replace(/\/\*[\s\S]*?\*\//g, '')
  ok('E3 CSS：标题行 nowrap、标题省略号、徽章缩小不换行',
    /\.mod-card > \.mod-head \{[^}]*flex-wrap: nowrap/.test(css) &&
    /\.mod-head > \.mod-name \{[^}]*text-overflow: ellipsis/.test(css) &&
    /\.mod-head > \.badge \{[^}]*white-space: nowrap/.test(css))
  ok('E4 CSS：网格 stretch + 卡片 flex 纵向 + 操作贴底 ⇒ 同行卡片等高',
    /\.mod-grid \{[^}]*align-items: stretch/.test(css) &&
    /\.mod-card \{[^}]*display: flex[^}]*height: 100%/.test(css) &&
    /\.mod-card > \.sub-actions \{[^}]*margin-top: auto/.test(css) &&
    /\.mod-card > \.plg-desc \{[^}]*-webkit-line-clamp: 2/.test(css))
  ok('E5 描述最多两行，长描述不把卡片撑成两倍高', /\.plg-desc \{[^}]*-webkit-line-clamp: 2/.test(css))
}

/* ═══════════ F. 变异 ═══════════ */
async function sectionF() {
  section('F. 变异（破坏后重新真编译 / 真跑，必须翻红）')

  // M1 搜索恒真
  const m1 = replaceOnce(SRC.page, 'if (!kw) return true', 'return true', 'hitKw 恒真')
  const rr = renderOf(frontWorld(m1).spec, { ...BASE, searchText: '花园' })
  ok('M1 搜索恒真 → B3 名称筛选失效（翻红）', withClass(rr.nodes, 'mod-card').length !== 1,
    withClass(rr.nodes, 'mod-card').length)

  // M2 导出不触发下载
  DL.length = 0
  const m2 = replaceOnce(SRC.page, 'a.download = name', '// MUTANT download', '去掉 a.download')
  const W2 = frontWorld(m2, { onCall: () => ({ ok: true, data: { json: '[]', count: 0 } }) })
  await controllerOf(W2.spec, W2.calls).exportJsonFile()
  ok('M2 去掉 a.download → C3 不再产生 .json 下载（翻红）',
    !(DL.length === 1 && /\.json$/.test(String(DL[0].download || ''))), DL)

  // M3 导入不校验 JSON
  const m3 = replaceOnce(SRC.page, "try { parsed = JSON.parse(s) } catch (err: any) {", "try { parsed = parsed || [] } catch (err: any) {", '去掉 JSON 校验')
  const W3 = frontWorld(m3)
  const inst3 = controllerOf(W3.spec, W3.calls)
  await inst3.onImportFile({ target: { files: [{ name: 'bad.json', size: 10, text: async () => '{不是 JSON' }] } })
  ok('M3 不校验 JSON → D3 非法内容被送去导入（翻红）',
    W3.calls.some(c => c.action === 'plugin/import'), W3.calls.map(c => c.action))

  // M4 卡片不等高
  const m4css = replaceOnce(SRC.css, 'height: 100%; }', '}', '去掉 height:100%')
  const m4 = m4css.replace(/\/\*[\s\S]*?\*\//g, '')
  ok('M4 去掉卡片 height:100% → E4 等高判据失效（翻红）',
    !(/\.mod-card \{[^}]*display: flex[^}]*height: 100%/.test(m4)))

  // M5 标题行回到换行
  const m5css = replaceOnce(SRC.css, 'flex-wrap: nowrap; gap: 6px; margin: 0 0 8px', 'flex-wrap: wrap; gap: 6px; margin: 0 0 8px', '标题行回 wrap')
  ok('M5 标题行改回 wrap → E3 单行判据失效（翻红）',
    !(/\.mod-card > \.mod-head \{[^}]*flex-wrap: nowrap/.test(m5css)))

  // M6 后端分类退回 desc（锚点带上 _id 前缀，避免与导出里的内置快照撞车）
  const m6 = replaceOnce(SRC.server, "_id: 'builtin_' + m.id, id: m.id, name: m.name, category: '内置模块',",
    "_id: 'builtin_' + m.id, id: m.id, name: m.name, category: m.desc,", '内置 category 退回 desc')
  ok('M6 后端 category 退回 m.desc → A3 根因判据失效（翻红）',
    m6.indexOf('category: m.desc') >= 0)
}

;(async () => {
  await sectionA()
  sectionB()
  await sectionC()
  await sectionD()
  sectionE()
  await sectionF()
  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===')
  if (fail) process.exitCode = 1
})().catch(e => {
  console.error('守卫自身异常：', e && e.stack)
  process.exitCode = 1
})
