/**
 * 守卫：preloadRule 与「群工具中心」可达分包自洽（P1⑥）
 *
 * 用法：node scripts/verify-preload.js
 *
 * 判据：
 *  ① preloadRule 的触发页必须是已注册页面；
 *  ② packages 里每个 name 必须是已注册分包；
 *  ③ packages 必须**覆盖**由 data/group-menu-*.js 推出的「群工具中心可达分包」全集
 *     —— 缺一个就意味着用户点该分类项时要临时下载分包（首屏变慢）；
 *  ④ 报告预下载总量（信息项）。
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const MP = path.join(ROOT, 'miniprogram')
const app = JSON.parse(fs.readFileSync(path.join(MP, 'app.json'), 'utf8'))

let fail = 0
const ok = (s) => console.log('  ✅ ' + s)
const bad = (s) => { fail++; console.log('  ❌ ' + s) }

const sub = app.subPackages || []
const nameOfRoot = {}
sub.forEach((s) => { if (s.name) nameOfRoot[s.root] = s.name })

/* ── ③ 由菜单数据推「可达分包」 ── */
const dataDir = path.join(MP, 'data')
const menuFiles = fs.readdirSync(dataDir).filter((f) => f.indexOf('group-menu-') === 0)
const paths = new Set()
menuFiles.forEach((f) => {
  const t = fs.readFileSync(path.join(dataDir, f), 'utf8')
  const re = /path:\s*'([^']+)'/g
  let m
  while ((m = re.exec(t))) paths.add(m[1])
})
const rootOf = (p) => {
  const hit = sub.find((s) => p === s.root || p.indexOf(s.root + '/') === 0)
  return hit ? hit.name : null
}
const needed = new Set()
let mainPkgCount = 0
paths.forEach((p) => {
  const n = rootOf(p)
  if (n) needed.add(n)
  else mainPkgCount++
})
console.log('════ 群工具中心可达性 ════')
console.log('  ℹ️  ' + menuFiles.length + ' 个菜单数据文件、' + paths.size + ' 条路径 → ' +
  needed.size + ' 个分包可达（另有 ' + mainPkgCount + ' 条落在主包，无需预下载）')

/* ── ① 触发页 ── */
console.log('════ ① 触发页合法 ════')
const rule = app.preloadRule || {}
const triggers = Object.keys(rule)
if (!triggers.length) bad('preloadRule 为空')
triggers.forEach((t) => {
  if ((app.pages || []).indexOf(t) >= 0) ok('触发页 ' + t + ' 已注册')
  else bad('触发页 ' + t + ' 未在 app.json pages 中注册')
})

/* ── ② packages 合法 ── */
console.log('════ ② 预下载分包名合法 ════')
const allNames = new Set(sub.map((s) => s.name).filter(Boolean))
const declared = new Set()
triggers.forEach((t) => (rule[t].packages || []).forEach((n) => declared.add(n)))
const illegal = [...declared].filter((n) => !allNames.has(n))
if (!illegal.length) ok('全部 ' + declared.size + ' 个预下载分包名均已在 subPackages 注册')
else bad('存在未注册的分包名：' + illegal.join(', '))

/* ── ③ 覆盖性 ── */
console.log('════ ③ 覆盖四分类可达分包 ════')
const missing = [...needed].filter((n) => !declared.has(n))
if (!missing.length) ok('预下载已覆盖全部 ' + needed.size + ' 个可达分包')
else bad('缺少可达分包（点这些项时需临时下载）：' + missing.join(', '))
const extra = [...declared].filter((n) => !needed.has(n))
if (extra.length) console.log('  ℹ️  额外预下载（非群工具中心直达，属可选）：' + extra.join(', '))

/* ── ④ 体积 ── */
console.log('════ ④ 预下载总量（信息项） ════')
let total = 0
const sizes = []
declared.forEach((n) => {
  const s = sub.find((x) => x.name === n)
  if (!s) return
  let b = 0
  ;(function walk(d) {
    fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
      const p = path.join(d, e.name)
      if (e.isDirectory()) walk(p)
      else if (e.isFile()) b += fs.statSync(p).size
    })
  })(path.join(MP, s.root))
  total += b
  sizes.push([n, b])
})
sizes.sort((a, b) => b[1] - a[1])
sizes.slice(0, 5).forEach(([n, b]) => console.log('  · ' + n.padEnd(12) + (b / 1024).toFixed(1) + ' KB'))
console.log('  预下载合计 ≈ ' + (total / 1024).toFixed(1) + ' KB（wifi 下后台下载，不占主包 2MB 限制）')

console.log('')
console.log(fail === 0 ? '✅ 预下载规则守卫全部通过' : '❌ 预下载规则守卫失败 ' + fail + ' 项')
process.exit(fail === 0 ? 0 : 1)
