/**
 * 完整列表「打开时默认全部收起」守卫（2026-11-20 用户诉求）
 *
 * 用户诉求：打开完整列表时，默认位全部收起（= 全部收起）。
 *
 * 真源与配套（本守卫锁定）：
 *  A. loadCatalog 构建完目录后 expanded 全 false（不再默认展开全部模块）；
 *  B. switchView 切到 'list' 时再兜底收起一次（防止从菜单视图带回旧展开态）；
 *     切到 'menu' 不动 expanded（菜单视图走 navPath 逐级下钻，不读 expanded）。
 *  C. applyFilter 有搜索词 / 层级快选时自动展开命中模块——否则默认收起后
 *     「搜到了却看不见」会被当成没搜到（默认收起的必要配套，不是回到全展开）。
 *  D. 变异翻红：默认展开回 true / 切换不兜底 / 搜索不展开，三个判据都要翻红。
 *
 * 运行：node scripts/verify-command-list-default-collapse.js
 */
'use strict'
const fs = require('fs')
const path = require('path')
const ROOT = path.join(__dirname, '..')
const FILE = path.join(ROOT, 'desktop/src/pages/commands/Commands.page.tsx')
const SRC = fs.readFileSync(FILE, 'utf8').replace(/\r\n/g, '\n')
const ts = require(path.join(ROOT, 'desktop/node_modules/typescript'))

let pass = 0, fail = 0, mutations = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  [ok] ' + name) }
  else { fail++; bad.push(name); console.log('  [FAIL] ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 400))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }
function has(s, t) { return String(s).indexOf(t) >= 0 }
function replaceOnce(src, from, to, label) {
  const i = src.indexOf(from)
  if (i < 0) throw new Error('变异锚点未找到: ' + label)
  return src.slice(0, i) + to + src.slice(i + from.length)
}
function extractMethod(name, src) {
  const re = new RegExp('async\\s+' + name + '\\s*\\(|\\n\\s*' + name + '\\s*\\(')
  const m = re.exec(src)
  if (!m) return null
  const open = src.indexOf('{', m.index)
  let depth = 0, i = open
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') { depth--; if (depth === 0) break }
  }
  return i > open ? src.slice(open + 1, i) : null
}
function grabFn(name, src) {
  const sf = ts.createSourceFile('commands.tsx', src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let found = null
  const walk = (n) => {
    if (!found && ts.isFunctionDeclaration(n) && n.name && n.name.text === name) { found = n; return }
    ts.forEachChild(n, walk)
  }
  walk(sf)
  if (!found) return null
  return ts.transpileModule(found.getText(sf), { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText
}
function makeMethod(name, src, extra) {
  const body = extractMethod(name, src)
  if (body === null) return null
  const code = (extra || '') + 'function __m(e) {' + body + '\n}'
  const js = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText
  return new Function(js + '\nreturn __m;')()
}
function mkCtx(data) {
  const ctx = {
    data: Object.assign({ modules: [], view: [], search: '', levelFilter: 0, expanded: {}, gridFocusId: '' }, data),
    setData(patch, cb) { Object.assign(ctx.data, patch); if (typeof cb === 'function') cb() }
  }
  return ctx
}

function main() {
  section('A. 源码契约')
  const lc = extractMethod('loadCatalog', SRC) || ''
  ok('A1 loadCatalog 默认展开改为全收起（expanded[m.id]=false）',
    has(lc, 'expanded[m.id] = false') && !has(lc, '默认展开全部模块'), lc.slice(-700))
  const sv = extractMethod('switchView', SRC) || ''
  ok('A2 switchView 切到 list 兜底收起，且仅对 list 生效',
    has(sv, "mode === 'list'") && has(sv, 'expanded[m.id] = false'))
  ok('A3 switchView 清掉旧展开态是整份重建（不合并旧 expanded）',
    has(sv, 'const expanded: any = {}') && has(sv, 'patch.expanded = expanded'))
  const af = extractMethod('applyFilter', SRC) || ''
  ok('A4 applyFilter 搜索/层级筛选时自动展开命中模块',
    has(af, 'if (q || lv !== 0)') && has(af, 'patch.expanded = expanded') &&
    has(af, 'm.commands.length > 0'))
  ok('A5 默认收起不改动渲染真源（命令行仍由 expanded 控制）',
    has(SRC, '{d.expanded[m.id] && m.commands.map('))

  section('B. 方法真跑')
  const matchFn = grabFn('matchCommandItem', SRC)
  ok('B0 matchCommandItem 提取成功', !!matchFn)
  const switchView = makeMethod('switchView', SRC)
  const applyFilter = makeMethod('applyFilter', SRC, matchFn || '')
  ok('B1 switchView / applyFilter 均可执行', !!switchView && !!applyFilter)

  if (switchView) {
    const c1 = mkCtx({ modules: [{ id: 'a' }, { id: 'b' }], expanded: { a: true, b: true }, viewMode: 'menu' })
    switchView.call(c1, { currentTarget: { dataset: { mode: 'list' } } })
    ok('B2 切到完整列表 → expanded 全 false（旧展开态不残留）',
      c1.data.viewMode === 'list' && c1.data.expanded.a === false && c1.data.expanded.b === false,
      c1.data.expanded)
    ok('B3 切视图同时清掉选中/拖拽/九宫格聚焦',
      c1.data.selectedId === '' && c1.data.selectedPathKey === '' &&
      c1.data.dragId === '' && c1.data.gridFocusId === '')

    const c2 = mkCtx({ modules: [{ id: 'a' }], expanded: { a: true }, viewMode: 'list' })
    switchView.call(c2, { currentTarget: { dataset: { mode: 'menu' } } })
    ok('B4 切到菜单视图不动 expanded（菜单逐级下钻不读它）',
      c2.data.viewMode === 'menu' && c2.data.expanded.a === true, c2.data.expanded)

    const c3 = mkCtx({ modules: [{ id: 'a' }], expanded: { a: true }, viewMode: 'list' })
    switchView.call(c3, { currentTarget: { dataset: {} } })
    ok('B5 非法 mode 回退 menu 且不误收起（fail-closed）',
      c3.data.viewMode === 'menu' && c3.data.expanded.a === true)
  }

  if (applyFilter) {
    const mods = [
      { id: 'a', kind: 'menu', commands: [{ name: '我的花园', level: 2 }] },
      { id: 'b', commands: [{ name: '天气查询', level: 2 }] }
    ]
    const c4 = mkCtx({ modules: mods, view: mods, search: '花园', expanded: { a: false, b: false } })
    applyFilter.call(c4)
    ok('B6 搜索命中模块自动展开、未命中保持收起',
      c4.data.expanded.a === true && c4.data.expanded.b === false, c4.data.expanded)
    ok('B7 搜索只留命中命令行（默认收起不把整卡带出）',
      c4.data.view.length === 1 && c4.data.view[0].commands.length === 1,
      c4.data.view.map((m) => m.id))

    const c5 = mkCtx({ modules: mods, view: mods, search: '', levelFilter: 2, expanded: { a: false, b: false } })
    applyFilter.call(c5)
    ok('B8 层级快选（非 0）也自动展开命中模块',
      c5.data.expanded.a === true && c5.data.expanded.b === true, c5.data.expanded)

    const c6 = mkCtx({ modules: mods, view: mods, search: '', levelFilter: 0, expanded: { a: false, b: false } })
    applyFilter.call(c6)
    ok('B9 无搜索无层级筛选 → 展开态原样保留（打开即全收起）',
      c6.data.expanded.a === false && c6.data.expanded.b === false, c6.data.expanded)
  }

  section('C. 变异翻红')
  // M1 loadCatalog 改回默认全展开 → A1 翻红
  {
    const m = replaceOnce(SRC, 'for (const m of mods) expanded[m.id] = false',
      'for (const m of mods) expanded[m.id] = true', 'M1 默认收起')
    const body = extractMethod('loadCatalog', m) || ''
    ok('M1 默认改回全展开 → A1 契约翻红', has(body, 'expanded[m.id] = true'))
    mutations++
  }
  // M2 switchView 去掉 list 兜底收起 → B2 真跑翻红
  {
    const m = replaceOnce(SRC, "if (mode === 'list') {", "if (mode === '__never__') {", 'M2 切换兜底')
    const fn = makeMethod('switchView', m)
    const c = mkCtx({ modules: [{ id: 'a' }], expanded: { a: true } })
    if (fn) fn.call(c, { currentTarget: { dataset: { mode: 'list' } } })
    ok('M2 去掉 list 兜底 → 切回完整列表仍带旧展开态（翻红）',
      c.data.expanded.a === true, c.data.expanded)
    mutations++
  }
  // M3 applyFilter 去掉搜索自动展开 → B6 真跑翻红
  {
    const m = replaceOnce(SRC, 'if (q || lv !== 0) {', 'if (false && (q || lv !== 0)) {', 'M3 搜索展开')
    const fn = makeMethod('applyFilter', m, matchFn || '')
    const c = mkCtx({
      modules: [{ id: 'a', commands: [{ name: '我的花园', level: 2 }] }],
      view: [{ id: 'a', commands: [{ name: '我的花园', level: 2 }] }],
      search: '花园', expanded: { a: false }
    })
    if (fn) fn.call(c)
    ok('M3 搜索不再自动展开 → 命中却看不见（翻红）',
      c.data.expanded.a === false, c.data.expanded)
    mutations++
  }

  console.log('\n=========== 结果：' + pass + ' PASS / ' + fail + ' FAIL，变异 ' + mutations + ' 组 ===========')
  if (fail) console.log('失败项：' + bad.join(' | '))
  process.exit(fail ? 1 : 0)
}
main()
