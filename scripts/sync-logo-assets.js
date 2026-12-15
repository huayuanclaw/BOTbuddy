const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const srcDir = path.join(ROOT, 'assets', 'logos')
const dstDir = path.join(ROOT, 'miniprogram', 'assets', 'logo')

// 源文件名 -> 规范命名（主图标采用 BOT+buddy 新版）
const MAP = {
  'Modify_the_uploaded_robot_head_2026-09-22T03-31-24.png': 'logo-appicon-1024.png'
}

fs.mkdirSync(dstDir, { recursive: true })

let ok = 0
for (const [src, dst] of Object.entries(MAP)) {
  const from = path.join(srcDir, src)
  const to = path.join(dstDir, dst)
  if (!fs.existsSync(from)) {
    console.error('MISSING SOURCE:', from)
    continue
  }
  fs.copyFileSync(from, to)
  console.log('OK  ' + dst)
  ok++
}
console.log(`\nDONE: ${ok}/${Object.keys(MAP).length} copied -> ${dstDir}`)
