const fs = require('fs')
const path = require('path')
const ROOT = 'E:/Desktop/BOTbuddy/miniprogram/subpackages/huahua'

function walk(dir, cb) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) {
      if (e.name === 'node_modules') continue
      walk(p, cb)
    } else if (e.name.endsWith('.js')) {
      cb(p)
    }
  }
}

const bad = []
walk(ROOT, (f) => {
  const rel = path.relative(ROOT, f).split(path.sep)
  const depth = rel.length - 1
  const txt = fs.readFileSync(f, 'utf8')
  const re = /require\(\s*['"]((\.\.\/)+)([^'"]+)['"]\s*\)/g
  let m
  while ((m = re.exec(txt))) {
    const ups = (m[1].match(/\.\.\//g) || []).length
    const target = m[2]
    if (ups > depth) {
      bad.push({ file: path.relative(ROOT, f), ups, depth, target })
    }
  }
})

console.log('潜在过冲 require 数量:', bad.length)
const byUps = {}
bad.forEach((b) => {
  const k = b.ups + 'up@depth' + b.depth
  byUps[k] = (byUps[k] || 0) + 1
})
console.log('按 上跳数@深度 分布:', JSON.stringify(byUps))
const cls = bad.filter((b) => /^(utils|components|images|styles|config|sounds)\//.test(b.target))
console.log('其中 utils/components/images/styles/config/sounds 类:', cls.length)
cls.slice(0, 20).forEach((b) => console.log(' -', b.file, '| require(' + '../'.repeat(b.ups) + b.target + ')'))
