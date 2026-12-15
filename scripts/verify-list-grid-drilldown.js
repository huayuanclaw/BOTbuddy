'use strict'
/**
 * 完整列表「九宫格内下钻」守卫（2026-11-19 用户报告）
 * ─────────────────────────────────────────────────────────────────────
 * 需求：完整列表切到「九宫格显示」后，点某颗按钮 → 九宫格常驻，下方只列该按钮的下级命令，
 *       其他同级 / 无关命令隐藏；点另一颗按钮按新按钮重新筛选；「显示全部按钮」回总览。
 *
 * 旧行为（缺陷）：openModuleFromGrid 直接 setData({listLayout:'rows'}) 切回整张逐模块列表，
 *       所有模块默认全展开 ⇒ 满屏无关命令，无法“按当前按钮”看层级。
 *
 * 修复：新增模块作用域纯函数 gridDrillRows(view,listLayout,gridFocusId) 只按 id 取当前模块；
 *       gridFocusId 状态记录当前按钮；openModuleFromGrid 只改聚焦不切布局；clearGridFocus 回总览；
 *       switchView/toggleListLayout 清聚焦；applyFilter 在聚焦模块被筛掉时自动清聚焦。
 *
 * 校验：A 源码契约 / B gridDrillRows 纯函数真跑 / C 页面方法真跑 / D 变异翻红 / E 真库出口真跑
 * 运行：node scripts/verify-list-grid-drilldown.js
 */
const fs = require('fs')
const path = require('path')
const ROOT = path.join(__dirname, '..')
const TSX = fs.readFileSync(path.join(ROOT, 'desktop/src/pages/commands/Commands.page.tsx'), 'utf8').replace(/\r\n/g, '\n')
const esbuild = require(path.join(ROOT, 'desktop/node_modules/esbuild'))

let pass = 0, fail = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  [ok] ' + name) }
  else { fail++; bad.push(name); console.log('  [FAIL] ' + name + (detail === undefined ? '' : '  -> ' + String(JSON.stringify(detail)).slice(0, 600))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }
function replaceOnce(src, from, to, label) {
  const i = src.indexOf(from)
  if (i < 0) throw new Error('变异锚点未找到: ' + label)
  if (src.indexOf(from, i + 1) >= 0) throw new Error('变异锚点不唯一: ' + label)
  return src.slice(0, i) + to + src.slice(i + from.length)
}
// 抓模块作用域函数（function name(...) {...}）
function grabFn(src, name) {
  const i = src.indexOf('function ' + name + '(')
  if (i < 0) throw new Error('函数未找到: ' + name)
  let d = 0, st = false, j = i
  for (; j < src.length; j++) {
    if (src[j] === '{') { d++; st = true }
    else if (src[j] === '}') { d--; if (st && d === 0) { j++; break } }
  }
  return src.slice(i, j)
}
// 抓 Page 对象里的方法（  name(...) {...}），办法：从行首缩进 + 名字 + ( 开始，大括号计数
function grabMethod(src, name) {
  const re = new RegExp('^  ' + name + '\\s*\\(', 'm')
  const m = re.exec(src)
  if (!m) throw new Error('方法未找到: ' + name)
  let d = 0, st = false, j = m.index + m[0].length - 1
  for (; j < src.length; j++) {
    if (src[j] === '{') { d++; st = true }
    else if (src[j] === '}') { d--; if (st && d === 0) { j++; break } }
  }
  return src.slice(m.index, j)
}
function loadFns(src) {
  const code = esbuild.transformSync(grabFn(src, 'gridDrillRows') + '\nreturn { gridDrillRows }', { loader: 'ts', format: 'cjs' }).code
  return new Function(code)()
}
function loadPageMethods(src, names) {
  const body = names.map(n => grabMethod(src, n)).join(',\n')
  const code = esbuild.transformSync('const O = {\n' + body + '\n};\nreturn O', { loader: 'ts', format: 'cjs' }).code
  return new Function(code)()
}
function mockPage(data) {
  return { data: Object.assign({}, data), setData(patch) { Object.assign(this.data, patch) } }
}

function main() {
  section('A. 源码契约')
  ok('A1 gridDrillRows 在 Page 之外的模块作用域', TSX.indexOf('function gridDrillRows(') >= 0 &&
    TSX.indexOf('function gridDrillRows(') < TSX.indexOf('export const CommandsPage'))
  const gf = grabFn(TSX, 'gridDrillRows')
  ok('A2 gridDrillRows 只按模块 id 取当前按钮（不碰 parent/path/命令字段）',
    gf.indexOf("String(m && m.id) === id") >= 0 && gf.indexOf('c.parent') < 0 && gf.indexOf('c.path') < 0, gf)
  ok('A3 grid 无聚焦返回空（总览不渲染下级明细）', gf.indexOf('if (!id) return []') >= 0, gf)
  ok('A4 rows 布局返回全部（下钻只属于 grid 模式）', gf.indexOf("if (listLayout !== 'grid') return view || []") >= 0, gf)
  ok('A5 data 含 gridFocusId 聚焦状态', /gridFocusId:\s*''/.test(TSX))
  const omg = grabMethod(TSX, 'openModuleFromGrid')
  ok('A6 openModuleFromGrid 只设 gridFocusId、不再切回 rows',
    omg.indexOf('gridFocusId: id') >= 0 && omg.indexOf("listLayout: 'rows'") < 0, omg)
  ok('A7 clearGridFocus 清空聚焦', grabMethod(TSX, 'clearGridFocus').indexOf('gridFocusId: \'\'') >= 0)
  ok('A8 switchView / toggleListLayout 清聚焦',
    grabMethod(TSX, 'switchView').indexOf('gridFocusId: \'\'') >= 0 &&
    grabMethod(TSX, 'toggleListLayout').indexOf('gridFocusId: \'\'') >= 0)
  const af = TSX.slice(TSX.indexOf('  applyFilter() {'), TSX.indexOf('  onSearch(e'))
  ok('A9 applyFilter 在聚焦模块被筛掉时自动清聚焦', af.indexOf('focusGone') >= 0 && af.indexOf("gridFocusId: ''") >= 0, af.slice(-400))
  const gridBlock = TSX.slice(TSX.indexOf('{/* 九宫格常驻'), TSX.indexOf('{/* 明细区：'))
  ok('A10 九宫格磁贴 onClick=openModuleFromGrid（不切布局），聚焦有高亮 class',
    gridBlock.indexOf('onClick={ctx.openModuleFromGrid}') >= 0 && gridBlock.indexOf("' focused'") >= 0, gridBlock.slice(0, 500))
  ok('A11 明细区用 gridDrillRows(view,gridFocusId) 渲染，非直接 d.view',
    /gridDrillRows\(d\.view, d\.listLayout, d\.gridFocusId\)\.map/.test(TSX))
  ok('A12 明细提示条有「显示全部按钮」入口', TSX.indexOf('ctx.clearGridFocus') >= 0 && TSX.indexOf('显示全部按钮') >= 0)
  const css = fs.readFileSync(path.join(ROOT, 'desktop/src/pages/commands/commands.css'), 'utf8')
  ok('A13 CSS 有 focused 高亮与下钻提示条样式', css.indexOf('.mod-tile.focused') >= 0 && css.indexOf('.grid-drill-bar') >= 0)

  section('B. gridDrillRows 纯函数真跑')
  const F = loadFns(TSX)
  const mod = (id, names) => ({ id, name: id, commands: names.map(n => ({ name: n, level: 2 })) })
  const view = [mod('garden', ['我的花园', '养护指南']), mod('garden_game', ['花园游戏']), mod('help', ['帮助'])]
  const names = rows => (rows || []).map(m => m.id + ':' + m.commands.map(c => c.name).join('/'))
  ok('B1 rows 模式 → 全部 3 模块', names(F.gridDrillRows(view, 'rows', '')).length === 3, names(F.gridDrillRows(view, 'rows', '')))
  ok('B2 grid 无聚焦 → 明细区空（点总览不显示下级）', F.gridDrillRows(view, 'grid', '').length === 0)
  ok('B3 grid 聚焦 garden → 只 garden 一个模块及其命令',
    JSON.stringify(names(F.gridDrillRows(view, 'grid', 'garden'))) === JSON.stringify(['garden:我的花园/养护指南']),
    names(F.gridDrillRows(view, 'grid', 'garden')))
  ok('B4 切换按钮到 help → 只 help，garden 的命令不再出现',
    JSON.stringify(names(F.gridDrillRows(view, 'grid', 'help'))) === JSON.stringify(['help:帮助']) &&
    names(F.gridDrillRows(view, 'grid', 'help')).join(' ').indexOf('我的花园') < 0,
    names(F.gridDrillRows(view, 'grid', 'help')))
  ok('B5 聚焦不存在的 id → 空（不泄漏任何同级命令）', F.gridDrillRows(view, 'grid', 'NOPE').length === 0)
  ok('B6 聚焦不影响原 view（无副作用）', view.length === 3 && view[0].id === 'garden')

  section('C. 页面方法真跑')
  const P = loadPageMethods(TSX, ['openModuleFromGrid', 'clearGridFocus', 'toggleListLayout', 'switchView'])
  const evt = id => ({ currentTarget: { dataset: { id } } })
  const pg = mockPage({ listLayout: 'grid', gridFocusId: '', expanded: {} })
  P.openModuleFromGrid.call(pg, evt('garden'))
  ok('C1 点 garden：gridFocusId=garden，列表布局仍是 grid（不切回 rows）',
    pg.data.gridFocusId === 'garden' && pg.data.listLayout === 'grid', pg.data)
  ok('C2 点 garden：该模块被展开', pg.data.expanded.garden === true, pg.data.expanded)
  P.openModuleFromGrid.call(pg, evt('help'))
  ok('C3 切按钮到 help：聚焦切换到 help，garden 明细由 gridDrillRows 自然隐藏',
    pg.data.gridFocusId === 'help' && names(F.gridDrillRows(view, pg.data.listLayout, pg.data.gridFocusId)).join(' ').indexOf('我的花园') < 0)
  P.clearGridFocus.call(pg)
  ok('C4 显示全部：gridFocusId 清空，明细区回到空',
    pg.data.gridFocusId === '' && F.gridDrillRows(view, pg.data.listLayout, pg.data.gridFocusId).length === 0)
  P.openModuleFromGrid.call(pg, evt('garden'))
  P.toggleListLayout.call(pg)
  ok('C5 切布局清聚焦', pg.data.listLayout === 'rows' && pg.data.gridFocusId === '')
  pg.data.listLayout = 'grid'; pg.data.gridFocusId = 'help'
  P.switchView.call(pg, { currentTarget: { dataset: { mode: 'menu' } } })
  ok('C6 切视图清聚焦', pg.data.viewMode === 'menu' && pg.data.gridFocusId === '')
  P.openModuleFromGrid.call(pg, evt(''))
  ok('C7 空 id 点击不改聚焦', pg.data.gridFocusId === '')

  section('D. 变异翻红')
  // M1 去掉 id 过滤：grid 聚焦返回全部 → 同类命令泄漏
  const sM1 = replaceOnce(TSX, 'return (view || []).filter((m: any) => String(m && m.id) === id)', 'return view || []', 'M1')
  ok('M1 去掉聚焦过滤 → grid 聚焦仍返回全部模块（翻红）', loadFns(sM1).gridDrillRows(view, 'grid', 'garden').length === 3)
  // M2 openModuleFromGrid 回退成切 rows
  const sM2 = replaceOnce(TSX, 'this.setData({ gridFocusId: id, expanded })', "this.setData({ listLayout: 'rows', expanded })", 'M2')
  const P2 = loadPageMethods(sM2, ['openModuleFromGrid'])
  const pg2 = mockPage({ listLayout: 'grid', gridFocusId: '', expanded: {} })
  P2.openModuleFromGrid.call(pg2, evt('garden'))
  ok('M2 回退成切回 rows → gridFocusId 仍空（翻红）', pg2.data.gridFocusId === '' && pg2.data.listLayout === 'rows', pg2.data)

  section('E. 真库出口真跑')
  const db = require(path.join(ROOT, 'server/src/db.js'))
  const A = require(path.join(ROOT, 'server/src/actions'))
  ;(async () => {
    try {
      await db.connect()
      const u = { uid: 'u_c95eb3c63c35d743', botAppId: '1903406947' }
      const r = await A.dispatch('command/list', { user: u, payload: {}, coll: db.collection })
      const mods = (r.data.modules || []).map(m => ({ id: m.id, name: m.name, commands: m.commands || [] }))
      ok('E1 真库模块非空', mods.length > 0, mods.length)
      const pick = mods.find(m => (m.commands || []).length >= 2)
      if (!pick) { ok('E2 找到含 ≥2 命令的模块', false, '无样本'); finish(); return }
      const drill = F.gridDrillRows(mods, 'grid', pick.id)
      const namesAll = mods.flatMap(m => m.commands.map(c => c.name))
      const drillNames = drill.flatMap(m => m.commands.map(c => c.name))
      ok('E2 真库聚焦只返回 1 个模块', drill.length === 1 && drill[0].id === pick.id, drill.map(m => m.id))
      ok('E3 下级命令数 = 该模块命令数', drillNames.length === pick.commands.length, { drill: drillNames.length, expect: pick.commands.length })
      const others = namesAll.filter(n => drillNames.indexOf(n) < 0)
      ok('E4 其他模块的同级/无关命令全部隐藏', others.length > 0 && others.every(n => drillNames.indexOf(n) < 0),
        { hiddenCount: others.length, sample: others.slice(0, 5) })
      ok('E5 无聚焦时真库明细为空', F.gridDrillRows(mods, 'grid', '').length === 0)
    } catch (e) { ok('E 真库真跑异常', false, String(e && e.stack || e)) }
    finish()
  })()
}
function finish() {
  console.log('\n=== 结果 ===')
  console.log('通过 ' + pass + ' / 失败 ' + fail)
  if (fail) { console.log('失败项: ' + bad.join(' | ')); process.exit(1) }
  process.exit(0)
}
main()
