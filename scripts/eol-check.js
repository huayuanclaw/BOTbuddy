// 行尾噪音守卫（覆盖 .js / .wxml / .wxss / .json 四类）：
// 找出「行尾差异把真实改动淹没」的伪 diff —— 提交前必须先统一行尾，否则 git 历史里
// 会留下整文件改写的假记录，导致漏提交 / 无法 review。
//
// 用法：node scripts/eol-check.js        → 无噪音 exit 0，有噪音 exit 1
//        node scripts/eol-check.js --all  → 额外列出「磁盘 CRLF 但会被 git 规范化」的文件
//
// ── 为什么单独做一个脚本 ─────────────────────────────────────
//   2026-09-27 连续两轮踩到同一个坑：
//     · c2c.wxml 被写成 CRLF（205 CR）→ 205 行「全文件改动」把 12 行真修复淹没，
//       渲染层因此漏提交一整轮；
//     · settings.wxml（427 CR）+ settings.js（659 CR）同样中招，
//       而 wxml-check 只扫 .wxml、wxss-check 只扫 .wxss —— **settings.js 完全无人看守**。
//
// ── 判据为什么不能用「磁盘 CR 数」────────────────────────────
//   实测（miniprogram 仓库，core.autocrlf=true + .gitattributes `* -text`）：
//     pages/admin/admin.js  磁盘 16855 CR / HEAD blob 纯 LF，但 `git add` 后
//       index blob 与 HEAD **完全相同**（4150543b…）→ 提交不会产生任何噪音。
//   也就是说多数字节漂移会被 git 自己吸收，用 CR 计数判定会误报一大片
//   （本仓实测 38 个文件含 CR，其中真正有害的只有 3 个）。
//   因此判据取「git diff 报告的行数」：
//     原始 numstat 行数  >  忽略空白 numstat 行数   ⇒ 差额就是被淹没的真改动，有害。
//   注意 ⚠️ `git status` 会被 stat 缓存掩盖（磁盘满 CR、HEAD 是 LF 的文件照样报「干净」），
//   所以不能用 status，必须用 `git diff`（强制内容比对）。
//
// 注：这也解释了为什么 `--all` 里那些文件**不需要**处理 —— 它们提交是安全的。
//
// ── 2026-09-27 二次修正：判据必须配「行尾风格不一致」这个硬前置 ──────
//   实战反例：改 commands.js 时把 5 处单行函数折成多行（新增空行），
//     raw=130 / ws=126 → 差额 4 被报成「噪音」，但磁盘与 HEAD **都是纯 LF**（CR=0），
//     根本不存在行尾噪音。原因：`-w`(--ignore-all-space) 会把「纯空白/换行重排」的
//     改动行也忽略掉，于是 raw>ws 对**空白类真实改动**天然误报。
//   修正：行尾噪音的必要条件是「磁盘与 HEAD 的行尾风格不一致」——
//     风格一致（都无 CR / 都含 CR）⇒ 不可能是行尾噪音，直接跳过本文件。
//   判 HEAD 行尾不能用 `git show`（会经 smudge filter），要用 `git cat-file blob`；
//     本仓 `* -text` 无转换，cat-file 输出即仓库原样字节。
const fs = require('fs')
const path = require('path')
const cp = require('child_process')

const ROOT = path.join(__dirname, '..')
const MP = path.join(ROOT, 'miniprogram')          // miniprogram 是独立 git 仓库（根仓库忽略它）
const EXTS = ['.js', '.wxml', '.wxss', '.json']
const SKIP_DIRS = new Set(['node_modules', 'miniprogram_npm', '.git', 'backup'])

const showAll = process.argv.indexOf('--all') >= 0

function countCR(buf) {
  let n = 0
  for (const b of buf) if (b === 13) n++
  return n
}

function walk(dir, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name)) continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) { walk(p, out); continue }
    if (EXTS.indexOf(path.extname(e.name)) >= 0) out.push(p)
  }
  return out
}

// 只对「本次有改动」的文件算噪音（全库逐个跑 git diff 太慢且无意义）
function changedFiles() {
  try {
    const out = cp.execFileSync('git', ['diff', '--name-only'], { cwd: MP, maxBuffer: 1 << 26 })
    return out.toString('utf8').split('\n').map(s => s.trim()).filter(Boolean)
  } catch (e) {
    return []
  }
}

function numstat(args, rel) {
  try {
    const out = cp.execFileSync('git', args.concat(['--', rel]), { cwd: MP, maxBuffer: 1 << 26 })
    const line = out.toString('utf8').trim()
    if (!line) return 0
    const parts = line.split(/\s+/)
    return (parseInt(parts[0], 10) || 0) + (parseInt(parts[1], 10) || 0)
  } catch (e) {
    return 0
  }
}

// HEAD（仓库）里的字节是否含 CR。`* -text` ⇒ cat-file 输出就是仓库原样字节（不过 smudge filter）
function headBlobHasCR(rel) {
  try {
    const buf = cp.execFileSync('git', ['cat-file', 'blob', 'HEAD:' + rel], { cwd: MP, maxBuffer: 1 << 26 })
    return countCR(buf) > 0
  } catch (e) {
    return false            // 新文件（HEAD 里还没有）⇒ 无历史行尾可漂移
  }
}

const allFiles = walk(MP, [])
const crFiles = allFiles.filter(f => countCR(fs.readFileSync(f)) > 0)

const noisy = []
const normed = []      // 磁盘含 CR 但 git 会规范化 → 提交安全（仅 --all 展示）
for (const rel of changedFiles()) {
  if (EXTS.indexOf(path.extname(rel)) < 0) continue
  const raw = numstat(['diff', '--numstat'], rel)
  if (!raw) continue                       // git 认为无改动（含被规范化的 CRLF）
  // 硬前置：磁盘与 HEAD 行尾风格一致（都无 CR / 都含 CR）⇒ 不可能有行尾噪音，
  //   此时 raw > ws 只来自「换行重排 / 新增空行」这类空白改动，属 -w 的固有误报。
  if ((countCR(fs.readFileSync(path.join(MP, rel))) > 0) === headBlobHasCR(rel)) continue
  const ws = numstat(['diff', '-w', '--numstat'], rel)
  if (raw > ws) noisy.push({ rel, raw, ws, noise: raw - ws })
}

for (const abs of crFiles) {
  const rel = path.relative(MP, abs).replace(/\\/g, '/')
  const raw = numstat(['diff', '--numstat'], rel)
  if (!raw) normed.push({ rel, cr: countCR(fs.readFileSync(abs)) })
}

console.log('================ 行尾噪音巡检（miniprogram）================')
console.log('扫描 ' + allFiles.length + ' 个文件；磁盘含 CR 的 ' + crFiles.length + ' 个；本次有改动的 ' + changedFiles().length + ' 个')
console.log('')
console.log('🔴 伪 diff（行尾差异淹没真改动）: ' + (noisy.length ? noisy.length + ' 个' : '✅ 无'))
noisy.sort((a, b) => b.noise - a.noise).forEach(n => {
  console.log('   - ' + n.rel + '  (原始 ' + n.raw + ' 行 vs 忽略空白 ' + n.ws + ' 行，噪音 ' + n.noise + ' 行)')
})
if (noisy.length) {
  console.log('     → 提交前先把这些文件统一为 LF，否则历史里会出现整文件改写')
  console.log("     → 还原命令：node -e \"const fs=require('fs');const p=process.argv[1];const b=fs.readFileSync(p);fs.writeFileSync(p,b.toString('utf8').replace(/\\r\\n/g,'\\n').replace(/\\r/g,'\\n'))\" <文件路径>")
}
console.log('')
console.log('✅ 磁盘含 CR 但 git 会规范化（提交不产生噪音，无需处理）: ' + normed.length + ' 个')
if (showAll) normed.forEach(n => console.log('   - ' + n.rel + '  (CR=' + n.cr + ')'))
console.log('=============================================================')
process.exit(noisy.length ? 1 : 0)
