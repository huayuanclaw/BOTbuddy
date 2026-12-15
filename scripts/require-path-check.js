#!/usr/bin/env node
/**
 * 小程序 require 相对路径巡检（scripts/require-path-check.js）
 * ─────────────────────────────────────────────────────────────
 * 为什么需要它：
 *   小程序没有 TS/打包器的路径校验，相对 require 写错（尤其分包内 utils）
 *   只会在**真机/模拟器打开该页时**才崩，且报错信息是「模块未找到」，
 *   排查时容易被误判成业务 bug。本项目已因此踩坑 3 次（同一个「多写一级 ..」模式）：
 *     pages/subscribe/utils/constants.js  → ../../../../data/daily-modules（越界，应为 3 级）
 *     pages/draw/index/index.js           → ../../utils/canvas-draw   （应为 1 级）
 *     pages/voice/index/index.js          → ../../utils/audio         （应为 1 级）
 *
 * 检查两条：
 *   ① 越界 —— 解析后跳出 miniprogram/ 编译根（必然失败）
 *   ② 缺失 —— 解析目标 .js / .json / .wxss / .wxml / /index.js 均不存在
 *
 * 用法：node scripts/require-path-check.js
 * 退出码：有异常 = 1（可挂 CI / pre-commit）
 *
 * 注意：会跳过注释行与行内注释，避免把「用法示例」误判为真实引用。
 */
const fs = require('fs')
const path = require('path')

const MP = path.resolve(__dirname, '..', 'miniprogram')
const EXTS = ['', '.js', '.json', '.wxss', '.wxml', '/index.js']

function walk(dir, acc) {
  let ents
  try { ents = fs.readdirSync(dir, { withFileTypes: true }) } catch (_) { return acc }
  for (const e of ents) {
    if (e.name === 'node_modules' || e.name === '.git') continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, acc)
    else if (e.name.endsWith('.js')) acc.push(p)
  }
  return acc
}

const isFile = (p) => { try { return fs.statSync(p).isFile() } catch (_) { return false } }

// 从一行里抽出「真实生效」的 require 路径（跳过注释里的）
function scanLine(line) {
  const out = []
  const raw = line
  // 整行注释：行首是 // 或 * 或 /*（JSDoc 块内每行以 * 开头，且通常不含 //）
  if (/^\s*(\/\/|\*|\/\*)/.test(raw)) return out
  const ci = raw.indexOf('//')
  let from = 0
  while (true) {
    const idx = raw.indexOf('require(', from)
    if (idx < 0) break
    from = idx + 8
    if (ci >= 0 && idx > ci) break // require 落在行内注释里
    const rest = raw.slice(idx)
    const m = rest.match(/^require\(\s*['"]([^'"]+)['"]\s*\)/)
    if (m) out.push({ spec: m[1], col: idx + 1 })
  }
  return out
}

const files = walk(MP, [])
const bad = []
let relCount = 0

for (const f of files) {
  let src
  try { src = fs.readFileSync(f, 'utf8') } catch (_) { continue }
  const dir = path.dirname(f)
  src.split(/\r?\n/).forEach((line, i) => {
    for (const { spec } of scanLine(line)) {
      if (!spec.startsWith('.')) continue
      relCount++
      const abs = path.resolve(dir, spec)
      const rel = path.relative(MP, abs)
      const outside = rel.startsWith('..') || path.isAbsolute(rel)
      const ok = EXTS.some(suf => isFile(abs + suf))
      if (outside || !ok) {
        bad.push({
          file: path.relative(MP, f).split(path.sep).join('/'),
          line: i + 1,
          spec,
          target: 'miniprogram/' + rel.split(path.sep).join('/'),
          outside
        })
      }
    }
  })
}

console.log('================ 小程序 require 路径巡检 ================')
console.log('扫描 .js：' + files.length + ' 个，相对 require：' + relCount + ' 条')
if (!bad.length) {
  console.log('✅ 无越界 / 无缺失')
  console.log('=========================================================')
  process.exit(0)
}
console.log('❌ 异常 ' + bad.length + ' 条：\n')
for (const b of bad) {
  console.log((b.outside ? '  [越界] ' : '  [缺失] ') + b.file + ':' + b.line)
  console.log('         ' + b.spec + '   →   ' + b.target)
}
console.log('\n提示：分包内 utils 到 miniprogram/ 的级数 = pages 之后还剩几层目录。')
console.log('=========================================================')
process.exit(1)
