/**
 * 守卫：生产环境 debug 级日志静默（P0③）
 *
 * 用法：node scripts/verify-console-silence.js
 *
 * 判据：
 *  ① app.js#onLaunch 具备「按 envVersion 判定 → release 覆盖 console.log / debug / info」单点开关；
 *  ② 只覆盖 log / debug / info，**绝不**覆盖 warn / error（保留下线线索）；
 *  ③ 开关包在 try/catch 内（取不到环境信息不得阻断启动）；
 *  ④ 统计全仓 console.log/debug/info 处数（信息项，不判失败）。
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const MP = path.join(ROOT, 'miniprogram')
const app = fs.readFileSync(path.join(MP, 'app.js'), 'utf8')

let fail = 0
const ok = (s) => console.log('  ✅ ' + s)
const bad = (s) => { fail++; console.log('  ❌ ' + s) }

console.log('════ ① 环境判定单点开关 ════')
if (/getAccountInfoSync[\s\S]{0,80}envVersion/.test(app)) ok('app.js 以 envVersion 判定运行环境')
else bad('app.js 未见 envVersion 判定')

if (/env === 'release'/.test(app) &&
    /console\.log\s*=\s*\w+/.test(app) &&
    /console\.debug\s*=\s*\w+/.test(app) &&
    /console\.info\s*=\s*\w+/.test(app)) ok('release 分支覆盖 console.log / debug / info')
else bad('未见 release 分支覆盖 console.log / debug / info')

console.log('════ ② 不误伤 warn / error ════')
if (!/console\.warn\s*=/.test(app) && !/console\.error\s*=/.test(app)) ok('未覆盖 console.warn / error（下线线索保留）')
else bad('不应覆盖 console.warn / error')

console.log('════ ③ 异常不阻断启动 ════')
if (/try\s*\{[\s\S]{0,400}getAccountInfoSync[\s\S]{0,600}\}\s*catch/.test(app)) ok('开关包在 try/catch 内')
else bad('开关未用 try/catch 包裹')

console.log('════ ④ 残留统计（信息项） ════')
const files = []
;(function walk(d) {
  fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
    const p = path.join(d, e.name)
    if (e.isDirectory()) {
      if (!['.git', 'node_modules', 'miniprogram_npm', 'backup'].includes(e.name)) walk(p)
    } else if (e.name.endsWith('.js')) files.push(p)
  })
})(MP)
let n = 0
const fset = new Set()
files.forEach((p) => {
  const m = fs.readFileSync(p, 'utf8').match(/console\.(log|debug|info)\s*\(/g)
  if (m) { n += m.length; fset.add(path.relative(MP, p).split(path.sep).join('/')) }
})
console.log('  ℹ️  全仓 console.log/debug/info 调用 ' + n + ' 处（散布 ' + fset.size + ' 个文件）——均由 app.js 单点开关统一静默')

console.log('')
console.log(fail === 0 ? '✅ 日志静默守卫全部通过' : '❌ 日志静默守卫失败 ' + fail + ' 项')
process.exit(fail === 0 ? 0 : 1)
