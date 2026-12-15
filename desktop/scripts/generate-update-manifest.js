'use strict'
// 生成静态更新清单 version.json：发布到「软件平台静态目录」的唯一真源。
// 用法：node scripts/generate-update-manifest.js [releaseDir]
//   - 版本号取 package.json 的 version（与 app.getVersion() 同源，禁止另写一份）
//   - 安装包取 <releaseDir> 下最新的 *.exe（NSIS），算 sha512 + size
//   - 更新说明取 ../CHANGELOG.md 顶部该版本段落（没有就用通用文案，禁编造功能）
//   - 下载文件名写进清单；installer 主进程只认清单里的文件名，不接受渲染层传路径。
// fail-closed：没有任何 .exe 直接报错退出（绝不生成一份「有版本无安装包」的空清单）。
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const DESKTOP = path.resolve(__dirname, '..')
const releaseDir = path.resolve(process.argv[2] || path.join(DESKTOP, 'release'))

function loadJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch (e) { return null }
}

function sha512Of(file) {
  const h = crypto.createHash('sha512')
  const fd = fs.openSync(file, 'r')
  const buf = Buffer.allocUnsafe(1024 * 1024)
  let n
  try { while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n)) }
  finally { fs.closeSync(fd) }
  return h.digest('hex')
}

function latestExe(dir) {
  if (!fs.existsSync(dir)) return null
  const exes = fs.readdirSync(dir)
    .filter(f => /\.exe$/i.test(f) && /setup/i.test(f))
    .map(f => ({ f, full: path.join(dir, f), mtime: fs.statSync(path.join(dir, f)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime)
  return exes[0] || null
}

function releaseNotesOf(version) {
  const files = [path.join(DESKTOP, 'CHANGELOG.md'), path.resolve(DESKTOP, '../CHANGELOG.md')]
  for (const f of files) {
    if (!fs.existsSync(f)) continue
    const text = fs.readFileSync(f, 'utf8')
    // 匹配 ## [x.y.z] 或 ## x.y.z 段落，取到下一个 ## 为止
    const esc = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const m = text.match(new RegExp('##\\s*\\[?' + esc + '\\]?[^\\n]*\\n([\\s\\S]*?)(?=\\n##\\s|$)'))
    if (m && m[1].trim()) return m[1].trim().slice(0, 500)
  }
  return '版本 ' + version + ' 已发布，详见软件平台下载页。'
}

function main() {
  const pkg = loadJson(path.join(DESKTOP, 'package.json'))
  if (!pkg || !pkg.version) { console.error('[manifest] 读不到 package.json version'); process.exit(1) }
  const cfg = loadJson(path.join(DESKTOP, 'update.config.json')) || {}
  if (!cfg.manifestUrl || /example\.com/.test(cfg.manifestUrl)) {
    console.error('[manifest] update.config.json 的 manifestUrl 仍是占位地址，请先替换成软件平台真实静态地址')
    process.exit(2)
  }
  const exe = latestExe(releaseDir)
  if (!exe) { console.error('[manifest] ' + releaseDir + ' 下没有 *Setup*.exe，先执行 electron:build'); process.exit(3) }

  const manifest = {
    schemaVersion: 1,
    latestVersion: pkg.version,
    minVersion: pkg.minVersion || '0.0.0',
    publishedAt: new Date().toISOString(),
    releaseNotes: releaseNotesOf(pkg.version),
    downloadPageUrl: cfg.downloadPageUrl || '',
    // 安装器只按文件名从「清单同目录」取包，渲染层无法指定任意路径
    package: {
      file: exe.f,
      size: fs.statSync(exe.full).size,
      sha512: sha512Of(exe.full)
    }
  }
  const out = path.join(releaseDir, 'version.json')
  fs.writeFileSync(out, JSON.stringify(manifest, null, 2) + '\n', 'utf8')
  console.log('[manifest] 已生成 ' + out)
  console.log('[manifest] latestVersion=' + manifest.latestVersion + ' package=' + manifest.package.file + ' sha512=' + manifest.package.sha512.slice(0, 16) + '...')
}

if (require.main === module) main()
module.exports = { sha512Of, latestExe, releaseNotesOf }
