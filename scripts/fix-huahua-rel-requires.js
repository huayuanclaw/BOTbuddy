/**
 * 修正 huahua 子包内「相对 require 上跳层级过多」的迁移遗留 bug。
 * 成因：迁移脚本把 content/*、user/* 等目录从 flower 的深层结构拍平后，
 *       相对 require 的 ../ 层级未同步下调，导致 require('../../../utils/x')
 *       解析到 subpackages/utils（不存在）→ 页面打开即 module not found。
 * 修正：对每个 .js，按其相对 huahua 根的真实目录深度，把过冲的 ../ 数量降到 depth。
 *       仅当「降层后路径可解析」且「原路径不可解析」时才改，幂等安全。
 */
const fs = require('fs')
const path = require('path')
const ROOT = 'E:/Desktop/BOTbuddy/miniprogram/subpackages/huahua'

function resolveModule(fromFile, reqPath) {
  // 模拟 node/微信 require 的扩展名解析
  const base = path.resolve(path.dirname(fromFile), reqPath)
  const candidates = [base, base + '.js', base + '.json', base + '.wxml', base + '.wxss']
  for (const c of candidates) {
    try { if (fs.existsSync(c) && fs.statSync(c).isFile()) return c } catch (e) {}
  }
  return null
}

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
let changedFiles = 0
let changedReqs = 0
const fails = []

walk(ROOT, (f) => {
  const rel = path.relative(ROOT, f).split(path.sep)
  const depth = rel.length - 1
  let txt = fs.readFileSync(f, 'utf8')
  let modified = false
  let m
  re.lastIndex = 0
  // 逐处替换
  const out = txt.replace(re, (full) => {
    const inner = full.match(/['"]([^'"]*)['"]/)[1]
    const ups = (inner.match(/\.\.\//g) || []).length
    if (ups <= depth) return full // 正常，不动
    const origResolved = resolveModule(f, inner)
    if (origResolved) return full // 原路径其实能解析，不动
    // 降到 depth 层
    const rest = inner.replace(/^(\.\.\/)+/, '')
    const corrected = '../'.repeat(depth) + rest
    const corResolved = resolveModule(f, corrected)
    if (!corResolved) {
      fails.push({ file: path.relative(ROOT, f), inner, corrected })
      return full
    }
    changedReqs++
    modified = true
    return full.replace(inner, corrected)
  })
  if (modified) {
    fs.writeFileSync(f, out)
    changedFiles++
  }
})

console.log('已修正文件数:', changedFiles)
console.log('已修正 require 数:', changedReqs)
if (fails.length) {
  console.log('未能自动修正(需人工):', fails.length)
  fails.slice(0, 20).forEach((x) => console.log('  ', x.file, '|', x.inner, '->', x.corrected))
} else {
  console.log('全部可自动修正，无残留。')
}
