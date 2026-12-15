/**
 * snapshot-tool-style.js — 「群工具页面视觉统一」改造前的字节快照
 *
 * 背景：miniprogram/pages/** 的 wxml/wxss 在 git 里多为 untracked，
 *       git 恢复不了 → 破坏性改动前必须自建字节级快照。
 * 用法：node scripts/snapshot-tool-style.js
 * 产物：scripts/_tool_style_backup/<用 ~ 连接的相对路径>
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const OUT = path.join(__dirname, '_tool_style_backup')

const FILES = [
  'miniprogram/pages/group/group-features.wxss',
  'miniprogram/pages/group/group.wxml',
  'miniprogram/pages/group/group.js',
  'miniprogram/pages/group/category/index/index.wxml',
  'miniprogram/pages/group/category/index/index.js',
  'miniprogram/pages/group/category/index/index.wxss',
]

if (!fs.existsSync(OUT)) fs.mkdirSync(OUT, { recursive: true })

let n = 0
for (const rel of FILES) {
  const src = path.join(ROOT, rel)
  if (!fs.existsSync(src)) {
    console.log('MISS  ' + rel)
    continue
  }
  const dst = path.join(OUT, rel.replace(/[\\/]/g, '~'))
  // 幂等：已存在就不覆盖（保留「改造前」那一版）
  if (fs.existsSync(dst)) {
    console.log('KEEP  ' + path.basename(dst))
    continue
  }
  fs.writeFileSync(dst, fs.readFileSync(src))
  console.log('SAVE  ' + path.basename(dst) + '  ' + fs.statSync(dst).size + 'B')
  n++
}
console.log('--- 新增快照 ' + n + ' 个，目录 ' + OUT)
