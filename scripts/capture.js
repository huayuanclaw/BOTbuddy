/* capture.js — 运行指定脚本并把 stdout+stderr 落盘（规避 Git Bash / PowerShell 的输出吞没）
 * 用法: node scripts/capture.js <target.js> <out.txt> [--check <file>]
 */
const fs = require('fs')
const cp = require('child_process')
const args = process.argv.slice(2)
const target = args[0]
const out = args[1] || 'scripts/_capture_out.txt'
const node = process.execPath
let text = ''
function run(a) {
  try {
    const r = cp.execFileSync(node, a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return { code: 0, out: r }
  } catch (e) {
    return { code: e.status == null ? -1 : e.status, out: (e.stdout || '') + (e.stderr || '') }
  }
}
const r1 = run([target])
text += '$ node ' + target + '\n' + r1.out + '\nEXIT=' + r1.code + '\n'
if (args.indexOf('--check') >= 0) {
  for (const f of args.slice(args.indexOf('--check') + 1)) {
    const r = run(['--check', f])
    text += '\n$ node --check ' + f + '\n' + r.out + (r.code === 0 ? 'SYNTAX_OK\n' : 'SYNTAX_FAIL\n')
  }
}
fs.writeFileSync(out, text, 'utf8')
console.log(text)
