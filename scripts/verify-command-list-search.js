'use strict'
/**
 * 完整列表搜索筛选守卫：搜索只匹配命令项本身，不展开下级按钮 / 子级操作（2026-11-19 用户报告）
 * ─────────────────────────────────────────────────────────────────────
 * 场景：完整列表搜索框输入关键词。旧口径把 c.parent / c.path / 模块名 m.name 也纳入匹配，
 *       且模块名命中时 modHit 让整卡全部命令通过 ⇒ 搜「我的花园」带出「养护指南 / 花卉分类」
 *       两颗下级按钮行；搜「花园助手」整卡 88 条命令全部显示（真库实证）。
 *
 * 修复：新增 matchCommandItem(c,q) 只匹配命令自身字段（name/label/aliases/description/usage）；
 *       applyFilter 末尾也去掉 nameHitOf(m) 整卡保留，筛选仅作用于命令项；无关键词 !q 全量放行。
 *
 * 校验：A 源码契约 / B 纯函数真跑（含别名/描述/大小写/层级字段不命中） / C 变异翻红 / D 真库出口真跑
 * 运行：node scripts/verify-command-list-search.js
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
  else { fail++; bad.push(name); console.log('  [FAIL] ' + name + (detail === undefined ? '' : '  -> ' + String(JSON.stringify(detail)).slice(0, 500))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }
function replaceOnce(src, from, to, label) {
  const i = src.indexOf(from)
  if (i < 0) throw new Error('变异锚点未找到: ' + label)
  if (src.indexOf(from, i + 1) >= 0) throw new Error('变异锚点不唯一: ' + label)
  return src.slice(0, i) + to + src.slice(i + from.length)
}
function grab(src, name) {
  const i = src.indexOf('function ' + name + '(')
  if (i < 0) throw new Error('函数未找到: ' + name)
  let d = 0, st = false, j = i
  for (; j < src.length; j++) {
    if (src[j] === '{') { d++; st = true }
    else if (src[j] === '}') { d--; if (st && d === 0) { j++; break } }
  }
  return src.slice(i, j)
}
function loadFn(src) {
  const code = esbuild.transformSync(grab(src, 'matchCommandItem') + '\nreturn { matchCommandItem }', { loader: 'ts', format: 'cjs' }).code
  return new Function(code)().matchCommandItem
}
function applyFilterView(mods, q, lv, matchCommandItem) {
  lv = lv || 0
  const lvOk = (c) => lv === 0 || Number(c.level || 2) === lv
  const isL1Node = (m) => !!m && (m.kind === 'menu' || m.userModule === true)
  return (mods || []).map((m) => {
    const all = m.commands || []
    return { ...m, commands: all.filter((c) => lvOk(c) && matchCommandItem(c, q)) }
  }).filter((m) => m.commands.length > 0 || (!q && lv === 1 && isL1Node(m)))
}

function main() {
  section('A. 源码契约')
  ok('A1 matchCommandItem 定义在 Page 之外的模块作用域', TSX.indexOf('function matchCommandItem') >= 0 &&
    TSX.indexOf('function matchCommandItem') < TSX.indexOf('export const CommandsPage'))
  const body = grab(TSX, 'matchCommandItem')
  ok('A2 只匹配命令自身字段（name/description/usage/label/aliases）',
    body.indexOf('c.name') >= 0 && body.indexOf('c.description') >= 0 &&
    body.indexOf('c.usage') >= 0 && body.indexOf('c.label') >= 0 && body.indexOf('c.aliases') >= 0, body)
  ok('A3 匹配字段不含 c.parent / c.path / 模块名',
    body.indexOf('c.parent') < 0 && body.indexOf('c.path') < 0 && body.indexOf('m.name') < 0, body)
  ok('A4 无关键词 !q 全量放行（完整列表正常显示）', body.indexOf('if (!q) return true') >= 0, body)
  const af = TSX.slice(TSX.indexOf('  applyFilter() {'), TSX.indexOf('  onSearch(e'))
  ok('A5 applyFilter 命令行改用 matchCommandItem', af.indexOf('matchCommandItem(c, q)') >= 0)
  ok('A6 applyFilter 末尾去掉 modHit / nameHitOf 整卡保留',
    af.indexOf('modHit') < 0 && af.indexOf('nameHitOf') < 0, af.slice(-400))
  ok('A7 L1 空节点保留仅在无搜索词时生效', af.indexOf('(!q && lv === 1 && isL1Node(m))') >= 0)

  section('B. 纯函数真跑')
  const m = loadFn(TSX)
  const c = (name, extra) => Object.assign({ name, label: '', description: '', usage: '', aliases: [] }, extra || {})
  ok('B1 自身口令命中', m(c('我的花园'), '我的花园') === true)
  ok('B2 别名命中', m(c('群日程', { aliases: ['群日历'] }), '群日历') === true)
  ok('B3 描述命中', m(c('毒鸡汤', { description: '每日一剂毒鸡汤' }), '鸡汤') === true)
  ok('B4 用法命中', m(c('菜单 天气', { usage: '/菜单 天气' }), '/菜单 天气') === true)
  ok('B5 大小写不敏感', m(c('ShowAPI Key'), 'showapi') === true)
  ok('B6 空关键词全量命中', m(c('任意'), '') === true)
  ok('B7 c.parent 不再命中（下级按钮不泄漏）', m(c('养护指南', { parent: '我的花园' }), '我的花园') === false)
  ok('B8 c.path 不再命中（层级路径不泄漏）', m(c('花卉分类', { path: '花园助手 › 花卉分类' }), '花园助手') === false)

  section('C. applyFilter 视图真跑：搜父命令不展开下级')
  const mods = [{ id: 'garden', commands: [
    c('我的花园', { level: 2 }),
    c('养护指南', { parent: '我的花园', level: 3 }),
    c('花卉分类', { parent: '我的花园', level: 3 }),
    c('天气', { description: '我的花园天气', level: 2 })
  ] }]
  const v = applyFilterView(mods, '我的花园', 0, m)
  const names = v.flatMap(x => x.commands.map(y => y.name))
  ok('C1 命中命令本身 + 自身描述命中的兄弟，共 2 条', names.length === 2 && names.indexOf('我的花园') >= 0 && names.indexOf('天气') >= 0, names)
  ok('C2 parent=我的花园 的下级按钮「养护指南」不显示', names.indexOf('养护指南') < 0, names)
  ok('C3 parent=我的花园 的下级按钮「花卉分类」不显示', names.indexOf('花卉分类') < 0, names)
  const vAll = applyFilterView(mods, '', 0, m)
  ok('C4 无关键词时完整列表 4 条全显示', vAll.flatMap(x => x.commands).length === 4)
  const vLv = applyFilterView(mods, '', 3, m)
  ok('C5 无关键词 + L3 层级筛选只留 2 条', vLv.flatMap(x => x.commands).length === 2)
  const vLvQ = applyFilterView([{ id: 'm', kind: 'menu', commands: [] }], '无命中', 1, m)
  ok('C6 搜索时 L1 空节点不再保留（无空卡）', vLvQ.length === 0, vLvQ)

  section('D. 变异翻红')
  // M1：把 parent / path 加回匹配字段 → B7/B8 类断言翻红
  const srcM1 = replaceOnce(TSX, 'return [c.name, c.description, c.usage, c.label]',
    'return [c.name, c.description, c.usage, c.label, c.parent, c.path]', 'M1 加回层级字段')
  const mM1 = loadFn(srcM1)
  ok('M1 加回 parent/path → 下级按钮重新命中（翻红）',
    mM1(c('养护指南', { parent: '我的花园' }), '我的花园') === true &&
    mM1(c('花卉分类', { path: '花园助手 › 花卉分类' }), '花园助手') === true)
  // M2：去掉 !q 早退 → 空关键词不再全量
  const srcM2 = replaceOnce(TSX, 'if (!q) return true\n  return [c.name',
    'if (!q) return false\n  return [c.name', 'M2 去空词放行')
  const mM2 = loadFn(srcM2)
  ok('M2 去 !q 全量放行 → 空关键词全灭（翻红）', mM2(c('任意'), '') === false)
  // M3：applyFilter 恢复 modHit 整卡保留 → 源码契约翻红
  const srcM3 = replaceOnce(TSX, 'all.filter((c: any) => lvOk(c) && matchCommandItem(c, q))',
    'all.filter((c: any) => lvOk(c) && (!q || String(m.name || \'\').toLowerCase().indexOf(q) >= 0 || matchCommandItem(c, q)))', 'M3 恢复整卡')
  ok('M3 恢复模块名整卡保留 → 契约文本出现 m.name 命中（翻红）',
    srcM3.indexOf("String(m.name || '')") >= 0 && TSX.indexOf("String(m.name || '')") < 0)

  section('E. 真库出口真跑')
  const db = require(path.join(ROOT, 'server/src/db.js'))
  const A = require(path.join(ROOT, 'server/src/actions'))
  ;(async () => {
    await db.connect()
    const u = { uid: 'u_c95eb3c63c35d743', botAppId: '1903406947' }
    const r = await A.dispatch('command/list', { user: u, payload: {}, coll: db.collection })
    const real = r.data.modules || []
    const vMy = applyFilterView(real, '我的花园', 0, m)
    const realNames = vMy.flatMap(x => x.commands.map(y => y.name))
    ok('E1 真库搜「我的花园」不含下级「养护指南 / 花卉分类」',
      realNames.indexOf('养护指南') < 0 && realNames.indexOf('花卉分类') < 0)
    ok('E2 真库搜「我的花园」仍含命令本身', realNames.indexOf('我的花园') >= 0)
    const vGarden = applyFilterView(real, '花园助手', 0, m)
    const vNone = applyFilterView(real, '', 0, m)
    const gardenCount = vGarden.flatMap(x => x.commands).length
    const noneCount = vNone.flatMap(x => x.commands).length
    ok('E3 真库搜「花园助手」不再整卡带出（< 30 条，旧口径 108）', gardenCount > 0 && gardenCount < 30, gardenCount)
    ok('E4 真库无关键词全量显示（>= 500 条）且严格大于搜索结果', noneCount >= 500 && noneCount > gardenCount, { noneCount, gardenCount })
    const vOldCount = real.reduce((n, mod) => {
      const all = mod.commands || []
      const modHit = String(mod.name || '').toLowerCase().indexOf('我的花园') >= 0
      return n + all.filter(c => [c.name, c.description, c.usage, c.path, c.label, c.parent].concat(c.aliases || [])
        .join(' ').toLowerCase().indexOf('我的花园') >= 0 || modHit).length
    }, 0)
    ok('E5 旧口径确实泄漏（搜「我的花园」旧=' + vOldCount + ' > 新=' + realNames.length + '）', vOldCount > realNames.length)
    finish()
  })().catch(e => { console.error(e); fail++; bad.push('E 真库异常'); finish() })

  function finish() {
    console.log('\n=== 结果 ===')
    console.log('通过 ' + pass + ' / 失败 ' + fail + ' / 变异 ' + 3)
    if (fail) { console.log('失败项: ' + bad.join(' | ')); process.exit(1) }
    process.exit(0)
  }
}
main()
