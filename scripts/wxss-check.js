/* wxss-check.js —— 常驻自检（与 wxml-check.js 配套）
 * 检查四类会直接导致 WXSS 编译失败 / 样式静默失效的问题：
 *   ① 花括号不配平（编译报 Unexpected token / Unexpected end of input）
 *   ② 文件顶层出现「无选择器的孤立声明」，如 `  background: linear-gradient(...);`
 *      —— 典型成因：改造脚本用半个选择器（`.x {`）当锚点做多行展开，复跑时重复展开
 *   ③ NUL 字节（Windows 工具链截断产物，编译器报 invalid character）
 *   ④ 换行符混用（CRLF 与裸 LF 混杂，易触发解析异常）
 *   ⑤ 伪 diff：文件被整份写成 CRLF，导致 diff 行数 ≫ 真实改动行数
 *      —— 典型危害：真实改动被淹没而漏提交（2026-09-27 c2c.wxml 实战）
 * 用法：node scripts/wxss-check.js        → 全绿 exit 0
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const ROOT_DIR = path.join(ROOT, 'miniprogram')

function walk(dir, acc) {
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name)
    if (fs.statSync(p).isDirectory()) walk(p, acc)
    else if (name.endsWith('.wxss')) acc.push(p)
  }
  return acc
}

function analyze(file) {
  const raw = fs.readFileSync(file, 'utf8')
  const buf = fs.readFileSync(file)
  const issues = []

  // ③ NUL 字节
  let nul = 0
  for (const byte of buf) if (byte === 0) nul++
  if (nul) issues.push('NUL 字节 ' + nul + ' 个')

  // ④ 换行符混用
  const crlf = (raw.match(/\r\n/g) || []).length
  const bareLf = (raw.match(/(?<!\r)\n/g) || []).length

  // ①② 逐行：花括号深度 + 顶层孤立声明
  // 单趟扫描：同时维护块注释状态与花括号深度，并把「非注释字符」累积到 liveTrim，
  // 仅当该行非注释文本处于顶层（depth===0）且形如 `x: ...;` 时才记为顶层孤立声明，
  // 从而排除 /* ... */ 注释块内的声明（避免误报）。
  const lines = raw.split(/\r?\n/)
  let depth = 0
  let inComment = false
  let firstUnbalanced = -1
  const orphans = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const t = line.trim()
    let liveTrim = ''
    let j = 0
    while (j < line.length) {
      if (inComment) {
        const e = line.indexOf('*/', j)
        if (e < 0) { j = line.length; break }
        inComment = false; j = e + 2; continue
      }
      const c = line[j]
      if (c === '/' && line[j + 1] === '*') { inComment = true; j += 2; continue }
      if (c === '"' || c === "'") {
        const q = c; j++
        while (j < line.length && line[j] !== q) { if (line[j] === '\\') j++; j++ }
        j++; continue
      }
      if (c === '{') depth++
      else if (c === '}') { depth--; if (depth < 0 && firstUnbalanced < 0) firstUnbalanced = i + 1 }
      liveTrim += c
      j++
    }
    liveTrim = liveTrim.trim()
    if (depth === 0 && liveTrim && liveTrim.indexOf('{') < 0 &&
        /^[-a-zA-Z]+\s*:/.test(liveTrim) && liveTrim.endsWith(';')) {
      orphans.push('L' + (i + 1) + ': ' + t)
    }
    if (depth < -1) depth = -1
  }
  if (depth !== 0 && firstUnbalanced < 0) firstUnbalanced = lines.length
  if (depth < 0) issues.push('出现多余的 `}`（首个异常在 L' + firstUnbalanced + '）')
  else if (depth > 0) issues.push('缺少 ' + depth + ' 个 `}`（文件在 L' + firstUnbalanced + ' 处提前结束）')
  if (inComment) issues.push('块注释 /* 未闭合')
  if (orphans.length) issues.push('顶层孤立声明 ' + orphans.length + ' 处：' + orphans.slice(0, 4).join(' | '))

  // ④ 换行符混用 → 仅警告（微信编译器可容忍，且历史文件多为混用，不作为失败判据）
  const warns = []
  if (crlf && bareLf) warns.push('换行符混用 CRLF=' + crlf + ' / 裸LF=' + bareLf + '（建议统一，不阻塞编译）')

  return { issues, warns, crlf, bareLf, bytes: buf.length }
}

const files = walk(ROOT_DIR, [])
let bad = 0
let warned = 0
const lines = []
for (const f of files) {
  const r = analyze(f)
  const rel = path.relative(ROOT, f).replace(/\\/g, '/')
  if (r.issues.length) {
    bad++
    lines.push('[X] ' + rel)
    r.issues.forEach(s => lines.push('      - ' + s))
  } else if (r.warns.length) {
    warned++
    lines.push('[!] ' + rel)
    r.warns.forEach(s => lines.push('      - ' + s))
  }
}

const summary = [
  'WXSS 自检：共 ' + files.length + ' 个文件，异常 ' + bad + ' 个' + (warned ? '，警告 ' + warned + ' 个' : ''),
  bad === 0
    ? '三道全绿：花括号配平 / 无顶层孤立声明 / 无 NUL' + (warned ? '（另有 ' + warned + ' 条换行符警告，不阻塞）' : '')
    : lines.join('\n')
]
if (bad === 0 && warned) summary.push(lines.join('\n'))

// ⑤ 伪 diff：只对「含 CR 且在 git 看来已改动」的文件做两次 numstat 比对（避免多余开销）
const cp = require('child_process')
const fakeDiff = []
for (const f of files) {
  const buf = fs.readFileSync(f)
  let cr = 0
  for (const byte of buf) if (byte === 13) cr++
  if (!cr) continue
  const rel = path.relative(ROOT_DIR, f).replace(/\\/g, '/')
  const num = ignoreWs => {
    const args = ['diff', '--numstat', '--', rel]
    if (ignoreWs) args.splice(1, 0, '-w')
    try {
      const out = cp.execFileSync('git', args, { cwd: ROOT_DIR, maxBuffer: 1 << 24 }).toString().trim()
      if (!out) return 0
      const [a, d] = out.split('\t')
      return (parseInt(a, 10) || 0) + (parseInt(d, 10) || 0)
    } catch (e) { return 0 }
  }
  const raw = num(false)
  if (!raw) continue
  const w = num(true)
  if (raw - w >= 20) fakeDiff.push(rel + '（原始 ' + raw + ' 行 vs 忽略空白 ' + w + ' 行）')
}
summary.push('⑤ 伪 diff：' + (fakeDiff.length
  ? '⚠️ ' + fakeDiff.length + ' 个（行尾差异淹没真实改动，提交前先统一行尾）\n   - ' + fakeDiff.join('\n   - ')
  : '✅ 无'))

console.log(summary.join('\n'))
process.exit(bad === 0 ? 0 : 1)
