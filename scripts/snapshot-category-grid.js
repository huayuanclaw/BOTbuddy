const fs = require('fs')
const path = require('path')

const files = [
  'miniprogram/data/group-menu-interact.js',
  'miniprogram/data/group-menu-tools.js',
  'miniprogram/pages/group/category/index/index.wxml',
  'miniprogram/pages/group/category/index/index.wxss',
]

const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const dir = path.join('scripts', '_category_grid_backup', stamp)

fs.mkdirSync(dir, { recursive: true })
for (const f of files) {
  const src = path.resolve(f)
  if (!fs.existsSync(src)) {
    console.log('MISS', f)
    continue
  }
  const dest = path.join(dir, f.replace(/\//g, '~'))
  fs.copyFileSync(src, dest)
  console.log('BACKUP', f, '→', dest)
}
console.log('SNAPSHOT OK', dir)
