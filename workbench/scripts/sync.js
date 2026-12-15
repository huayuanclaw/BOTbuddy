// 从原项目同步「同一份」前端构建产物与后端源码到工作台发布包。
// 目的：不复制业务逻辑、不写第二套实现 —— 工作台与桌面版永远同源，改一处两端一致。
//
// 用法（在 workbench/ 目录下）：node scripts/sync.js
// 前置：先在 desktop/ 跑 npm run build 产出 desktop/dist。

const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const PROJECT = path.join(ROOT, '..')
const TASKS = [
  { name: '前端构建产物', src: path.join(PROJECT, 'desktop', 'dist'), dst: path.join(ROOT, 'public'), must: 'index.html' },
  { name: '后端 action / 数据层', src: path.join(PROJECT, 'server', 'src'), dst: path.join(ROOT, 'runtime', 'server', 'src'), must: 'index.js' },
  { name: '文件夹型插件', src: path.join(PROJECT, 'server', 'plugins'), dst: path.join(ROOT, 'runtime', 'server', 'plugins'), must: null }
]

const SKIP = /^(node_modules|\.data|\.git|__pycache__)$/
const SKIP_FILE = /(\.log$|\.bak|副本|\.DS_Store$|Thumbs\.db$)/

function filter(src) {
  const base = path.basename(src)
  if (SKIP.test(base)) return false
  if (fs.existsSync(src) && fs.statSync(src).isFile() && SKIP_FILE.test(base)) return false
  return true
}

function countFiles(dir) {
  let n = 0
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) n += countFiles(path.join(dir, e.name))
    else n++
  }
  return n
}

let failed = false
const report = []
for (const t of TASKS) {
  if (!fs.existsSync(t.src)) {
    console.error('[sync] 缺少源目录：' + t.src + (t.name === '前端构建产物' ? '（请先跑 desktop/ 的 npm run build）' : ''))
    failed = true
    continue
  }
  if (t.must && !fs.existsSync(path.join(t.src, t.must))) {
    console.error('[sync] 源目录缺少 ' + t.must + '：' + t.src)
    failed = true
    continue
  }
  // 只清理由本脚本生成的两个目标目录，不动其他任何文件。
  fs.rmSync(t.dst, { recursive: true, force: true })
  fs.mkdirSync(t.dst, { recursive: true })
  fs.cpSync(t.src, t.dst, { recursive: true, filter })
  const n = countFiles(t.dst)
  report.push({ name: t.name, from: path.relative(PROJECT, t.src).replace(/\\/g, '/'), to: path.relative(ROOT, t.dst).replace(/\\/g, '/'), files: n })
  console.log('[sync] ' + t.name + ' → ' + path.relative(ROOT, t.dst) + '（' + n + ' 个文件）')
}

if (failed) {
  console.error('[sync] 同步未完成，请先补齐上述源目录/文件')
  process.exit(1)
}

fs.writeFileSync(
  path.join(ROOT, 'SYNC_META.json'),
  JSON.stringify({ syncedAt: new Date().toISOString(), source: '项目根 desktop/dist + server/src + server/plugins', tasks: report }, null, 2)
)

// 上传前用 node scripts/sync.js --clean-data 清空运行时数据。
// ⚠️ data/*.json 含账号哈希与业务数据，绝不能随包上传；本地调试时不要带这个参数。
if (process.argv.indexOf('--clean-data') >= 0) {
  const dataDir = path.join(ROOT, 'data')
  fs.rmSync(dataDir, { recursive: true, force: true })
  fs.mkdirSync(dataDir, { recursive: true })
  console.log('[sync] 已清空 data/（运行时数据不随包上传）')
}
console.log('[sync] 完成，已写 SYNC_META.json。下一步：node scripts/verify-workbench.js')
