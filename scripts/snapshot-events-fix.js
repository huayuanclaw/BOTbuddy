/**
 * 快照备份：group_events 写入/读取收敛改造前，对将被修改的文件做字节级备份。
 * 幂等：已存在快照则不覆盖（保留首份原态）。
 * 用法：node scripts/snapshot-events-fix.js
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const OUT = path.join(__dirname, '_events_fix_backup')

const FILES = [
  'cloudfunctions/qq-bot-webhook/index.js',
  'cloudfunctions/qq-bot-api/index.js',
  'miniprogram/pages/group/group.js',
  'miniprogram/pages/group/group.wxml'
]

if (!fs.existsSync(OUT)) fs.mkdirSync(OUT, { recursive: true })

let n = 0
for (const rel of FILES) {
  const src = path.join(ROOT, rel)
  if (!fs.existsSync(src)) { console.log('MISS  ' + rel); continue }
  const dst = path.join(OUT, rel.split('/').join('~'))
  if (fs.existsSync(dst)) { console.log('SKIP  ' + rel + ' (已有快照)'); continue }
  fs.writeFileSync(dst, fs.readFileSync(src))
  const st = fs.statSync(src)
  console.log('SAVE  ' + rel + '  ' + st.size + ' bytes')
  n++
}
console.log('--- 新增快照 ' + n + ' 份 → ' + OUT)
