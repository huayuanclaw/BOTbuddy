/**
 * 守卫：插片模块拆分 + 小程序按需加载接线（2026-09-28）
 *
 * 用法：node scripts/verify-slices-split.js
 *
 * 背景：utils/slices.js 曾把「清单数据 + 运行时逻辑」混在一个文件里。
 *   现拆为 utils/slices-manifest.js（纯数据）+ utils/slices.js（逻辑，原样再导出），
 *   目的是数据/逻辑分离；**打包归属不变**——两者都在主包（app.js 冷启动要用）。
 *
 * 断言内容
 *  ① 清单文件是「纯数据」（无函数/箭头/this./wx./api./require/模板串）
 *  ② slices.js 不再内联 SLICES 字面量，且从 './slices-manifest' 引入
 *  ③ 运行期公开接口与拆分前完全一致（6 个导出 + 行为自洽）
 *  ④ app.json 按需加载接线：lazyCodeLoading + preloadRule 合法且指向已注册分包
 *  ⑤ 调用方 require 路径未变（app.js / pages/plugins/plugins.js）
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const MP = path.join(ROOT, 'miniprogram')
const slices = require(path.join(MP, 'utils/slices.js'))
const appJson = JSON.parse(fs.readFileSync(path.join(MP, 'app.json'), 'utf8'))

let fail = 0
const ok = (s) => console.log('  ✅ ' + s)
const bad = (s) => { fail++; console.log('  ❌ ' + s) }
const read = (rel) => fs.readFileSync(path.join(MP, rel), 'utf8')

/* ── ① 清单文件是纯数据 ── */
console.log('════ ① 清单数据模块「纯数据」不变量 ════')
// 先剥掉注释再扫描：文件头说明里会**提到** this./wx./api./require 等字样，
// 直接 indexOf 会自我误报（这是本项目守卫的老坑）。
const manifestBody = read('utils/slices-manifest.js')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n')
  .map((l) => l.replace(/\/\/.*$/, ''))
  .join('\n')
const PURITY = [
  [/=>/, '箭头函数'],
  [/\bfunction\b/, 'function 关键字'],
  [/\bthis\b/, 'this 引用'],
  [/\bwx\./, 'wx 调用'],
  [/\bapi\./, 'api 调用'],
  [/\brequire\s*\(/, 'require'],
  [/\$\{/, '模板字符串'],
]
PURITY.forEach(([re, label]) => {
  if (!re.test(manifestBody)) ok('清单不含 ' + label)
  else bad('清单混入 ' + label + ' —— 外置数据必须是纯字面量')
})
if (manifestBody.indexOf('const SLICES = [') >= 0) ok('清单导出源 SLICES 数组存在')
else bad('清单缺少 const SLICES = [')
if (/module\.exports\s*=\s*\{\s*SLICES\s*\}/.test(manifestBody)) ok('清单仅导出 { SLICES }')
else bad('清单 module.exports 形状异常（应恰为 { SLICES }）')

/* ── ② slices.js 不再内联、且正确引用清单 ── */
console.log('════ ② 逻辑文件不再内联清单 ════')
const logicSrc = read('utils/slices.js')
if (logicSrc.indexOf('const SLICES = [') < 0) ok('slices.js 已无内联 SLICES 字面量')
else bad('slices.js 仍内联 SLICES 字面量（双源风险）')
if (logicSrc.indexOf("require('./slices-manifest')") >= 0) ok("slices.js 从 './slices-manifest' 引入清单")
else bad("slices.js 未引入 './slices-manifest'")

/* ── ③ 运行期公开接口一致 ── */
console.log('════ ③ 运行期公开接口与行为 ════')
const KEYS = ['SLICES', 'getSliceByRoute', 'sliceNavPages', 'resolveEnabled', 'categories', '_ROUTE_SLICE']
const miss = KEYS.filter((k) => slices[k] === undefined)
if (miss.length === 0) ok('6 个公开导出齐全：' + KEYS.join(' / '))
else bad('导出缺失：' + miss.join(', '))
if (Array.isArray(slices.SLICES) && slices.SLICES.length > 0) ok('SLICES 是非空数组（' + slices.SLICES.length + ' 项）')
else bad('SLICES 非非空数组')

// _ROUTE_SLICE 必须与 SLICES 自洽重算结果逐项相同
const norm = (p) => (p || '').replace(/^\//, '').replace(/^pages\//, '')
const recomputed = {}
slices.SLICES.forEach((s) => { recomputed[norm(s.entry)] = s.id })
const kA = Object.keys(slices._ROUTE_SLICE).sort().join(',')
const kB = Object.keys(recomputed).sort().join(',')
const sameMap = kA === kB && kA.split(',').every((k) => slices._ROUTE_SLICE[k] === recomputed[k])
if (sameMap) ok('_ROUTE_SLICE 与由 SLICES 重算的映射完全一致（' + kA.split(',').length + ' 条）')
else bad('_ROUTE_SLICE 与重算结果不一致')

// getSliceByRoute 路由归一化：带/不带 pages/ 前缀都要命中
const g1 = slices.getSliceByRoute('pages/group/group')
const g2 = slices.getSliceByRoute('group/group')
if (g1 && g2 && g1.id === 'group' && g2.id === 'group') ok("getSliceByRoute 归一化正常（pages/group/group 与 group/group → 'group'）")
else bad('getSliceByRoute 归一化异常')
if (slices.getSliceByRoute('pages/nonexistent/none') === null) ok('未登记路由返回 null')
else bad('未登记路由未返回 null')

// resolveEnabled：locked 常开、覆盖生效
const en = slices.resolveEnabled({})
const lockedOk = slices.SLICES.filter((s) => s.locked).every((s) => en[s.id] === true)
if (lockedOk) ok('locked 插片恒为 true')
else bad('locked 插片被覆盖（应不可关闭）')
if (slices.resolveEnabled({ group: false }).group === false) ok('非 locked 插片的用户覆盖生效（group:false）')
else bad('用户覆盖未生效')
if (slices.resolveEnabled({ dashboard: false }).dashboard === true) ok('locked 插片忽略用户覆盖')
else bad('locked 插片被用户覆盖关掉了')

// categories
const cats = slices.categories()
if (Array.isArray(cats) && cats.length > 0 && cats.indexOf('核心') >= 0) ok('categories() 正常（' + cats.length + ' 类：' + cats.join('/') + '）')
else bad('categories() 异常')

// sliceNavPages：显式关闭的 nav 插片被过滤
const fakeNav = slices.SLICES.filter((s) => s.nav).map((s) => ({ path: '/' + norm(s.entry) }))
const navAll = slices.sliceNavPages(fakeNav, slices.resolveEnabled({}))
const navOff = slices.sliceNavPages(fakeNav, slices.resolveEnabled({ group: false }))
if (navAll.length === fakeNav.length && navOff.length === fakeNav.length - 1) ok('sliceNavPages 过滤行为正确（关闭 1 个 nav 插片 ⇒ 少 1 项）')
else bad('sliceNavPages 过滤异常（全开 ' + navAll.length + ' / 关 group 后 ' + navOff.length + '，期望 ' + fakeNav.length + ' 与 ' + (fakeNav.length - 1) + '）')

/* ── ④ app.json 按需加载接线 ── */
console.log('════ ④ app.json 按需加载 / 分包预下载接线 ════')
if (appJson.lazyCodeLoading === 'requiredComponents') ok('lazyCodeLoading = requiredComponents（按需注入）')
else bad('lazyCodeLoading 未配置或值异常（实际 ' + appJson.lazyCodeLoading + '）')

const subNames = (appJson.subPackages || []).map((s) => s.name)
const subRoots = (appJson.subPackages || []).map((s) => s.root)
const allPagePaths = []
;(appJson.pages || []).forEach((p) => allPagePaths.push(p))
;(appJson.subPackages || []).forEach((sp) => (sp.pages || []).forEach((p) => allPagePaths.push(sp.root + '/' + p)))

const pr = appJson.preloadRule || {}
const prKeys = Object.keys(pr)
if (prKeys.length > 0) {
  let allKeyOk = true, allPkgOk = true, allNetOk = true
  prKeys.forEach((k) => {
    if (allPagePaths.indexOf(k) < 0) { allKeyOk = false; bad('preloadRule 触发页未注册：' + k) }
    const cfg = pr[k] || {}
    if (cfg.network && ['all', 'wifi'].indexOf(cfg.network) < 0) { allNetOk = false; bad('preloadRule.network 非法：' + cfg.network) }
    ;(cfg.packages || []).forEach((n) => { if (subNames.indexOf(n) < 0) { allPkgOk = false; bad('preloadRule 引用了未注册分包：' + n) } })
  })
  if (allKeyOk) ok('preloadRule 触发页均为已注册页面（' + prKeys.join(', ') + '）')
  if (allNetOk) ok('preloadRule.network 取值合法')
  if (allPkgOk) {
    const total = prKeys.reduce((n, k) => n + ((pr[k].packages || []).length), 0)
    ok('preloadRule 引用的分包名全部已注册（共 ' + total + ' 个引用）')
  }
} else {
  console.log('     （未配置 preloadRule —— 属可选项，不视为失败）')
}

// 分包 root 目录必须真实存在
const missRoot = subRoots.filter((r) => !fs.existsSync(path.join(MP, r)))
if (missRoot.length === 0) ok('全部分包 root 目录存在（' + subRoots.length + ' 个分包）')
else bad('分包 root 目录缺失：' + missRoot.join(', '))

/* ── ⑤ 调用方 require 路径未变 ── */
console.log('════ ⑤ 调用方 require 路径未变 ════')
const appSrc = read('app.js')
const plugSrc = read('pages/plugins/plugins.js')
if (appSrc.indexOf("require('./utils/slices')") >= 0) ok("app.js 仍 require('./utils/slices')")
else bad("app.js 的 slices require 路径被改动")
if (plugSrc.indexOf("require('../../utils/slices')") >= 0) ok("pages/plugins/plugins.js 仍 require('../../utils/slices')")
else bad('plugins.js 的 slices require 路径被改动')

console.log('')
console.log(fail === 0 ? '✅ 插片拆分 / 按需加载守卫全部通过' : '❌ 插片拆分 / 按需加载守卫失败 ' + fail + ' 项')
process.exit(fail === 0 ? 0 : 1)
