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

const re = /require\(\s*['"](\.\.\/)+[^'"]*['"]\s*\)/g
let total = 0
const unresolved = []
walk(ROOT, (f) => {
  const rel = path.relative(ROOT, f).split(path.sep)
  const depth = rel.length - 1
  const txt = fs.readFileSync(f, 'utf8')
  let m
  re.lastIndex = 0
  while ((m = re.exec(txt))) {
    const full = m[0]
    // 提取引号内路径
    const inner = full.match(/['"]([^'"]*)['"]/)[1]
    const ups = (inner.match(/\.\.\//g) || []).length
    if (ups <= depth) continue // 正常
    total++
    const actual = path.resolve(path.dirname(f), inner)
    const okActual = fs.existsSync(actual)
    // 降到 depth 层
    const rest = inner.replace(/^(\.\.\/)+/, '')
    const corrected = path.resolve(path.dirname(f), '../'.repeat(depth) + rest)
    const okCorrected = fs.existsSync(corrected)
    unresolved.push({
      file: path.relative(ROOT, f),
      inner,
      depth,
      okActual,
      okCorrected,
      correctedInner: '../'.repeat(depth) + rest
    })
  }
})

console.log('过冲 require 总数:', total)
console.log('其中 降到正确层级后命中:', unresolved.filter((u) => u.okCorrected).length)
console.log('降到正确层级后仍缺失(需人工):', unresolved.filter((u) => !u.okCorrected).length)
// 打印仍缺失的
unresolved.filter((u) => !u.okCorrected).forEach((u) =>
  console.log('  [缺失]', u.file, '|', u.inner, '->', u.correctedInner)
)
// 取样命中的
console.log('--- 命中样例(前10) ---')
unresolved.filter((u) => u.okCorrected).slice(0, 10).forEach((u) =>
  console.log('  [OK]', u.file, '|', u.inner, '->', u.correctedInner)
)
