#!/usr/bin/env node
/**
 * verify-mock-split.js —— 演示数据层「主包 / 分包」分层契约守卫（P1⑤ · 2026-09-28）
 *
 * 背景（P1⑤ 2026-09-28）：utils/mock.js 原本 253KB 全在主包，其中
 *   · 内置命令种子目录（~104KB）＝ commands 页**同步**兜底所需；
 *   · 其余演示层（~150KB 内存态 + 全部 action）只在「未配置云环境」时用 ⇒ 移入分包。
 *   拆法：utils/mock-builtin.js（主包） + mockdemo/mock-demo.js（分包 mockdemo）。
 *
 * 🚨 2026-09-29 二次调整：内置命令目录也**搬出主包**。
 *   devtools「代码质量 → 主包 → JS文件：主包内不应存在主包未使用的JS文件」点名了它
 *   （还有 data/task-templates.js）—— 只被两个**分包**引用却住在主包，全体用户白下载 105KB。
 *   两个消费方（pages/commands 与 mockdemo）分属不同分包，而小程序**禁止分包互相引用**
 *   ⇒ 各自分包内放一份（逐字节一致）。主包从此零 mock 体积。
 *
 * 本守卫锁死最容易在后续改动里被破坏的四件事：
 *  1) 体积回退：演示层又被静态 require 回主包（分包异步化失效 ⇒ 主包白背 150KB）；
 *  2) 同步路径被破坏：commands 页兜底改成依赖**别的**分包（同分包相对路径才是对的）；
 *  3) 白下载：mockdemo 被写进 preloadRule（云端模式也会预下载，收益归零）；
 *  4) 两份 mock-builtin 漂移（改一份忘另一份 ⇒ 命令库兜底与演示目录不一致）。
 *
 * 退出码：0 全通过 / 1 有失败
 */
const fs = require('fs')
const vm = require('vm')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const MP = path.join(ROOT, 'miniprogram')

let pass = 0
const fails = []
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name) }
  else { fails.push(name); console.log('  ❌ ' + name + (extra ? '  [' + extra + ']' : '')) }
}
function read(p) { try { return fs.readFileSync(p, 'utf8') } catch (e) { return '' } }
const sz = (p) => { try { return fs.statSync(p).size } catch (e) { return -1 } }
const rel = (p) => path.relative(MP, p).replace(/\\/g, '/')

console.log('\n=========== 演示数据层 主包/分包 分层契约自检 ===========\n')

/* ─────────── A. 分层结构 ─────────── */
console.log('── A. 分层结构')
const BUILTIN = path.join(MP, 'pages', 'commands', 'mock-builtin.js')   // 主份（命令库页自带）
const BUILTIN2 = path.join(MP, 'mockdemo', 'mock-builtin.js')           // 副本（演示分包自带）
const OLD_IN_MAIN = path.join(MP, 'utils', 'mock-builtin.js')
const DEMO = path.join(MP, 'mockdemo', 'mock-demo.js')
const OLDMOCK = path.join(MP, 'utils', 'mock.js')

ok('A1 旧的 utils/mock.js 已移除（不再双份）', sz(OLDMOCK) < 0)
ok('A2 主份 pages/commands/mock-builtin.js 存在且 < 130KB', sz(BUILTIN) > 0 && sz(BUILTIN) < 130 * 1024, sz(BUILTIN) + 'B')
ok('A2b utils/mock-builtin.js 已离开主包（否则 devtools 代码质量仍判未通过）', sz(OLD_IN_MAIN) < 0)
ok('A2c 副本 mockdemo/mock-builtin.js 存在且与主份**逐字节一致**',
  sz(BUILTIN2) > 0 && fs.readFileSync(BUILTIN).equals(fs.readFileSync(BUILTIN2)), sz(BUILTIN2) + 'B')
const builtinSrc = read(BUILTIN)
ok('A3 mock-builtin 导出 MOCK_BUILTIN_MODULES / buildCatalog / dispatchBuiltin',
  /module\.exports = \{ MOCK_BUILTIN_MODULES, buildCatalog, dispatchBuiltin \}/.test(builtinSrc))
ok('A4 分包 mockdemo/mock-demo.js 存在且导出 dispatch（< 200KB）',
  sz(DEMO) > 0 && sz(DEMO) < 200 * 1024 && /module\.exports = \{ dispatch \}/.test(read(DEMO)), sz(DEMO) + 'B')

/* ─────────── B. 依赖方向合法 ─────────── */
console.log('\n── B. 依赖方向（微信分包引用规则）')
const appJson = JSON.parse(read(path.join(MP, 'app.json')) || '{}')
const subs = appJson.subPackages || appJson.subpackages || []
const demoRel = rel(DEMO)                                   // mockdemo/mock-demo.js
const rootOfDemo = subs.find((s) => demoRel.indexOf(s.root + '/') === 0)
ok('B1 演示层确实落在某个分包 root 内（不是主包）', !!rootOfDemo, demoRel)
ok('B2 该分包名为 mockdemo 且已声明页面', !!rootOfDemo && rootOfDemo.name === 'mockdemo' && (rootOfDemo.pages || []).includes('index/index'))

// B3 主包内不得有「静态 require 分包」（回调形式才是合法的分包异步化）
function walkJs(dir, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git') continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walkJs(p, out)
    else if (e.name.endsWith('.js')) out.push(p)
  }
  return out
}
const inSub = (r) => subs.some((s) => r.indexOf(s.root + '/') === 0)
const staticCrossReqs = []
for (const f of walkJs(MP, [])) {
  const r = rel(f)
  if (inSub(r)) continue                                     // 只管主包侧
  const src = read(f)
  const re = /require\(\s*['"]([^'"]*mockdemo\/[^'"]*)['"]\s*\)/g   // 无第二参 ⇒ 静态
  let m
  while ((m = re.exec(src))) staticCrossReqs.push(r + ' → ' + m[1])
}
ok('B3 主包内无「静态 require 分包」（必须走分包异步化回调）', staticCrossReqs.length === 0, staticCrossReqs.join(' | '))

const reqSrc = read(path.join(MP, 'utils', 'request.js'))
ok('B4 request.js 用回调式 require 拉演示层（分包异步化）',
  /require\(\s*'\.\.\/mockdemo\/mock-demo\.js'\s*,/.test(reqSrc))
ok('B5 request.js 演示分支不再静态依赖主包 mock', !/require\(\s*'\.\/mock'\s*\)/.test(reqSrc))

const cmdSrc = read(path.join(MP, 'pages', 'commands', 'commands.js'))
ok('B6 commands 页同步兜底走**同分包**的 ./mock-builtin（不跨分包）',
  /require\(['"]\.\/mock-builtin['"]\)/.test(cmdSrc) &&
  /_mockBuiltin\.dispatchBuiltin\(/.test(cmdSrc) &&
  /_mockBuiltin\.MOCK_BUILTIN_MODULES/.test(cmdSrc))

const demoSrc2 = read(DEMO)
ok('B7 演示层 require **同分包**的 ./mock-builtin.js（不跨分包）',
  /require\(\s*'\.\/mock-builtin\.js'\s*\)/.test(demoSrc2))
ok('B8 演示层的相对依赖已重指（./time → ../utils/time）',
  /require\(\s*'\.\.\/utils\/time'\s*\)/.test(demoSrc2) && !/require\(\s*'\.\/time'\s*\)/.test(demoSrc2))

/* ─────────── C. 真跑：契约与体积收益 ─────────── */
console.log('\n── C. 真跑（进程内加载真源码）')
function loadModule(file, deps) {
  const src = fs.readFileSync(file, 'utf8')
  const mod = { exports: {} }
  const fn = new vm.Script('(function(module, exports, require){' + src + '\n})', { filename: file }).runInThisContext()
  fn(mod, mod.exports, (p) => {
    if (Object.prototype.hasOwnProperty.call(deps, p)) return deps[p]
    throw new Error('unexpected require: ' + p)
  })
  return mod.exports
}
const timeStub = { fmtCST: () => '1970-01-01 00:00:00' }

;(async () => {
  let builtin, demo
  try {
    builtin = loadModule(BUILTIN, {})
    demo = loadModule(DEMO, { '../utils/time': timeStub, './mock-builtin.js': builtin })
  } catch (e) {
    ok('C1 两个模块都能独立加载', false, e.message)
    return finish()
  }
  ok('C1 两个模块都能独立加载（builtin 零外部依赖）', true)
  // 副本也要能独立加载，且与主份给出完全一样的目录（真跑比对，不是只看字节）
  const builtin2 = loadModule(BUILTIN2, {})
  const b2Res = await builtin2.dispatchBuiltin('command/list')
  const b1Res = await builtin.dispatchBuiltin('command/list')
  ok('C1b 副本 dispatchBuiltin 输出与主份一致（name 序列逐条比对）',
    JSON.stringify(b1Res) === JSON.stringify(b2Res))

  const bRes = b1Res
  ok('C2 dispatchBuiltin("command/list") 结构正确',
    !!(bRes && bRes.ok && bRes.data && Array.isArray(bRes.data.modules) && bRes.data.modules.length > 0))
  const names = (bRes.data.modules || []).flatMap((m) => (m.commands || []).map((c) => c.name))
  const modCount = bRes.data.total
  ok('C3 主包兜底目录 = 纯内置（不含演示自定义命令 团建报名/值班表）',
    names.indexOf('团建报名') < 0 && names.indexOf('值班表') < 0,
    'total=' + modCount)

  const dRes = await demo.dispatch('command/list')
  ok('C4 演示层 dispatch("command/list") 仍可用（离线演示能力保留）',
    !!(dRes && dRes.ok && dRes.data && Array.isArray(dRes.data.modules)))
  ok('C5 演示层目录 ⊇ 主包内置目录（多出的是演示自定义命令）',
    dRes.data.total >= modCount && dRes.data.customTotal === 2,
    'demo=' + dRes.data.total + ' builtin=' + modCount + ' custom=' + dRes.data.customTotal)

  const trivial = await demo.dispatch('mybot/check')
  ok('C6 演示层非目录类 action 正常（mybot/check）', !!(trivial && trivial.ok))

  /* ─────────── D. 体积与预下载 ─────────── */
  console.log('\n── D. 体积与预下载')
  const demoBytes = sz(DEMO)
  ok('D1 演示层体积确实 ≥ 120KB（否则本次分层无意义）', demoBytes >= 120 * 1024, (demoBytes / 1024).toFixed(1) + 'KB')
  // 🚨 2026-09-29 后：主包里**一个 mock 文件都不该有**（内置目录已随各分包下发）
  const mainMock = ['mock.js', 'mock-builtin.js', 'mock-demo.js']
    .map((n) => path.join(MP, 'utils', n)).filter((p) => sz(p) >= 0)
  ok('D2 主包 utils/ 内已无任何 mock 文件（防内置目录/演示层回流主包）',
    mainMock.length === 0, mainMock.map(rel).join('、'))
  const pr = appJson.preloadRule || {}
  const preloadPkgs = Object.keys(pr).reduce((a, k) => a.concat((pr[k] || {}).packages || []), [])
  ok('D3 mockdemo **不在** preloadRule（云端模式绝不预下载）', preloadPkgs.indexOf('mockdemo') < 0)

  finish()
})()

function finish() {
  console.log('\n================ 结果 ================')
  console.log('通过 ' + pass + ' / 失败 ' + fails.length)
  if (fails.length) {
    console.log('\n失败项：')
    fails.forEach((f) => console.log('  - ' + f))
    process.exit(1)
  }
  console.log('✅ 演示数据层分层契约全部通过\n')
}
