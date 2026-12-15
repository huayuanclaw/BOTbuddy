#!/usr/bin/env node
/**
 * verify-main-package-js.js —— 「主包内不应存在主包未使用的 JS」契约守卫（2026-09-29）
 *
 * 起因：微信开发者工具「代码质量 → 主包 → JS文件」报**未通过**：
 *   主包内不应存在主包未使用的JS文件：data/task-templates.js、utils/mock-builtin.js
 * 两者都只被**分包**引用（tasks 页 / commands 页 + mockdemo 演示层），
 * 却住在主包里 ⇒ 所有用户白下载（合计 ~109KB）。
 *
 * 判定口径（与 devtools 对齐，并在 2026-09-29 用一次真实报告校准过）：
 *   · 入口：app.js + app.json#pages 的主包页面（连同其 usingComponents 组件）
 *   · 只沿**静态 require** `require('x')` 走；`require('x', cb, err)`（分包异步化）不算
 *   · 分包 → 主包 的静态 require **不算**「主包在用」（这正是 devtools 报的违规）
 *   · packOptions.ignore 里的文件不进包，不参与判定
 *   · ⚠️ **组件 / 页面入口**（有同名 .wxml 兄弟的 JS）不适用本条规则 ——
 *     实测 devtools 只点名了 2 个**普通 JS 模块**，4 个只被分包声明的组件未报
 *     （组件走另一条规则）。故本守卫只对「非入口 JS 模块」判失败，入口单独列出供参考。
 *
 * 退出码：0 全通过 / 1 有失败
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const MP = path.join(ROOT, 'miniprogram')
const A = (p) => path.join(MP, p)

let pass = 0
const fails = []
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name) }
  else { fails.push(name); console.log('  ❌ ' + name + (extra ? '  → ' + extra : '')) }
}
function read(p) { try { return fs.readFileSync(p, 'utf8') } catch (e) { return null } }
const isFile = (p) => { try { return fs.statSync(p).isFile() } catch (e) { return false } }
const isDir = (p) => { try { return fs.statSync(p).isDirectory() } catch (e) { return false } }
const relOf = (p) => path.relative(MP, p).replace(/\\/g, '/')

function resolveReq(fromFile, spec) {
  if (!spec || (spec[0] !== '.' && spec[0] !== '/')) return null
  const base = path.resolve(path.dirname(fromFile), spec)
  for (const c of [base, base + '.js', path.join(base, 'index.js')]) {
    if (isFile(c) && c.endsWith('.js')) return path.normalize(c)
  }
  return null
}

/** 静态 require 目标（跳过 `require(x, cb, err)` 这种异步形式） */
function staticRequires(file) {
  const src = read(file)
  if (src == null) return []
  const out = []
  const re = /require\(\s*(['"])([^'"]+)\1\s*([,)])/g
  let m
  while ((m = re.exec(src)) !== null) {
    if (m[3] === ',') continue
    const r = resolveReq(file, m[2])
    if (r) out.push(r)
  }
  return out
}

/** usingComponents —— .json 与同名 .js 都要跟（只跟 .json 会把组件误判成孤儿） */
function componentRefs(jsonPath) {
  const src = read(jsonPath)
  if (!src) return []
  let j
  try { j = JSON.parse(src) } catch (e) { return [] }
  const uc = j.usingComponents || {}
  const out = []
  for (const k of Object.keys(uc)) {
    const v = String(uc[k] || '')
    const p = v[0] === '/' ? path.join(MP, v.slice(1)) : path.resolve(path.dirname(jsonPath), v)
    for (const c of [p + '.json', path.join(p, 'index.json')]) if (isFile(c)) { out.push(c); break }
    for (const c of [p + '.js', path.join(p, 'index.js')]) if (isFile(c)) { out.push(c); break }
  }
  return out
}

console.log('\n=========== 主包 JS 可达性契约自检 ===========\n')
console.log('── A. 结构与口径前提')

const appRaw = read(A('app.json'))
ok('A1 app.json 可解析', !!appRaw)
const appJson = JSON.parse(appRaw || '{}')
const mainPages = appJson.pages || []
const subs = appJson.subPackages || appJson.subpackages || []
const subRoots = subs.map((s) => s.root.replace(/\/$/, ''))
ok('A2 主包页面数 > 0（前置断言：入口集合非空）', mainPages.length > 0, mainPages.length + ' 个')

const projConf = JSON.parse(read(path.join(ROOT, 'project.config.json')) || '{}')
const ignoreRules = (projConf.packOptions && projConf.packOptions.ignore) || []
ok('A3 packOptions.ignore 规则数 > 0（被忽略的文件不进包，须排除）', ignoreRules.length > 0, ignoreRules.length + ' 条')

const inSub = (abs) => {
  const r = relOf(abs)
  return subRoots.some((x) => r === x || r.indexOf(x + '/') === 0)
}
const isIgnored = (abs) => {
  const r = relOf(abs)
  return ignoreRules.some((x) => {
    const v = String(x.value || '').replace(/\/$/, '')
    if (!v) return false
    if (x.type === 'folder') return r === v || r.indexOf(v + '/') === 0
    return r === v
  })
}
/** 是「入口」（页面 / 组件）？判据：有同名 .wxml 兄弟 —— 本规则只管普通 JS 模块 */
const isEntry = (abs) => isFile(abs.replace(/\.js$/, '.wxml'))

/* ── B. 从主包入口做 BFS ── */
console.log('\n── B. 主包入口可达性')
const seeds = []
if (isFile(A('app.js'))) seeds.push(A('app.js'))
for (const p of mainPages) {
  for (const e of ['.js', '.json']) if (isFile(A(p + e))) seeds.push(A(p + e))
}
ok('B1 主包入口种子数 > 0（前置断言）', seeds.length > 0, seeds.length + ' 个文件')

const seen = new Set()
const queue = seeds.slice()
while (queue.length) {
  const cur = path.normalize(queue.shift())
  if (seen.has(cur)) continue
  seen.add(cur)
  if (inSub(cur)) continue                  // 进了分包就不再外扩：分包 → 主包 不算「主包在用」
  for (const n of staticRequires(cur)) if (!seen.has(n)) queue.push(n)
  for (const c of componentRefs(cur)) if (!seen.has(c)) queue.push(c)
}
ok('B2 从主包入口确实走到了文件（前置断言：BFS 有效）', seen.size > 1, seen.size + ' 个')

/* ── C. 枚举主包内 JS 并分类 ── */
console.log('\n── C. 主包内 JS 分类')
const allJs = []
;(function walk(dir) {
  for (const n of fs.readdirSync(dir)) {
    const p = path.join(dir, n)
    if (isDir(p)) {
      if (['node_modules', 'miniprogram_npm', '.git', 'backup'].indexOf(n) >= 0) continue
      if (inSub(p) || isIgnored(p)) continue
      walk(p)
    } else if (n.endsWith('.js')) {
      if (inSub(p) || isIgnored(p)) continue
      allJs.push(path.normalize(p))
    }
  }
})(MP)
ok('C1 主包内 JS 文件数 > 0（前置断言）', allJs.length > 0, allJs.length + ' 个')

const orphans = allJs.filter((f) => !seen.has(f))
const orphanEntries = orphans.filter(isEntry)
const orphanModules = orphans.filter((f) => !isEntry(f))

console.log('   主包内 JS：' + allJs.length + ' 个；主包可达：' + (allJs.length - orphans.length) + ' 个')
if (orphanEntries.length) {
  console.log('   （以下为组件/页面入口，本条规则不适用，仅列出备查）')
  orphanEntries.forEach((f) => console.log('      · ' + relOf(f)))
}

/* ── D. 判据 ── */
console.log('\n── D. 主包不得有「主包用不到的 JS 模块」')
if (orphanModules.length) {
  // 全仓扫一遍「谁在 require 它」，好直接看出该搬进哪个分包
  const allJsEverywhere = []
  ;(function walkAll(dir) {
    for (const n of fs.readdirSync(dir)) {
      const p = path.join(dir, n)
      if (isDir(p)) {
        if (['node_modules', 'miniprogram_npm', '.git', 'backup'].indexOf(n) >= 0) continue
        walkAll(p)
      } else if (n.endsWith('.js')) allJsEverywhere.push(p)
    }
  })(MP)

  console.log('   违规文件（devtools 会判「未通过」）：')
  for (const f of orphanModules) {
    console.log('      · ' + relOf(f) + '   ' + (fs.statSync(f).size / 1024).toFixed(1) + ' KB')
    const base = path.basename(f, '.js')
    const users = allJsEverywhere
      .filter((g) => path.normalize(g) !== f &&
        new RegExp("require\\(\\s*['\"][^'\"]*" + base + "(['\"]|\\.js['\"])").test(read(g) || ''))
      .map((g) => relOf(g) + (inSub(g) ? ' [分包]' : ' [主包]'))
    console.log('        引用方：' + (users.length ? users.join('、') : '（无任何静态引用 ⇒ 疑似废弃，可删）'))
  }
}
ok('D1 主包内不存在「主包未使用的 JS 模块」', orphanModules.length === 0,
  orphanModules.length ? orphanModules.map(relOf).join('、') + '（应搬进使用它的分包）' : '')

// 历史根因防回归：这两个文件曾被 devtools 点名，必须已离开主包
ok('D2 utils/mock-builtin.js 已离开主包（改为各分包自带）', !isFile(A('utils/mock-builtin.js')))
ok('D3 data/task-templates.js 已离开主包（移入 pages/tasks/）', !isFile(A('data/task-templates.js')))
ok('D4 两份 mock-builtin 副本逐字节一致',
  isFile(A('pages/commands/mock-builtin.js')) && isFile(A('mockdemo/mock-builtin.js')) &&
  fs.readFileSync(A('pages/commands/mock-builtin.js')).equals(fs.readFileSync(A('mockdemo/mock-builtin.js'))))
ok('D5 两份副本的消费者都只走同分包相对路径',
  /require\(['"]\.\/mock-builtin['"]\)/.test(read(A('pages/commands/commands.js')) || '') &&
  /require\(['"]\.\/mock-builtin\.js['"]\)/.test(read(A('mockdemo/mock-demo.js')) || ''))

/* ── 汇总 ── */
console.log('\n──────────────────────────────────────')
console.log('共 ' + (pass + fails.length) + ' 条断言，失败 ' + fails.length + ' 条')
if (fails.length) { console.log('失败项：'); fails.forEach((f) => console.log('  · ' + f)); process.exit(1) }
console.log('✅ 主包 JS 分层符合「主包只放主包要用的」\n')
process.exit(0)
