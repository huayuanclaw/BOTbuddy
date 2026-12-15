// 修复 huahua wxss 的 @import / url() 路径。
// 根因：migrate-huahua.js 的 rewritePaths 用 split('/styles/') 把【相对路径】
// 里的 /styles/ 也改写了，导致 '../../styles/...' 变成 '../../subpackages/huahua/styles/...'
// （向上回退过多层，解析到 subpackages/subpackages/huahua/... 不存在）。
// 正确目标始终是 /subpackages/huahua/styles/...（子包内资源用根绝对路径最稳妥）。
// 本脚本幂等：仅改写需要修正的引用，已正确的保持不动。
const fs = require('fs')
const path = require('path')

const HUAHUA = path.join(__dirname, '..', 'miniprogram', 'subpackages', 'huahua')
const MINI = path.join(__dirname, '..', 'miniprogram')
const PREFIX_SEP = path.sep + path.join('subpackages', 'huahua') + path.sep
const PREFIX_STR = 'subpackages' + path.sep + 'huahua' + path.sep

function walk(dir, cb) {
  if (!fs.existsSync(dir)) return
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name)
    if (ent.isDirectory()) walk(p, cb)
    else cb(p)
  }
}

// 把任意引用归一为根绝对路径 /subpackages/huahua/...；无法判定则返回 null（保持原样）
function normalize(x, fileDir) {
  if (!x || /^(https?:|data:|wxfile:|http:)/.test(x)) return null
  // 归一化：多个前导斜杠折叠为一个（防止出现 //subpackages/...）
  x = x.replace(/^\/+/, '/')
  // 已是正确绝对路径
  if (x.startsWith('/subpackages/huahua/')) return x
  // 绝对路径但缺前缀（/styles/ 等）
  if (x.startsWith('/') && /^\/(styles|images|components|config|sounds|custom-tab-bar)\//.test(x)) {
    return '/subpackages/huahua' + x
  }
  // 相对路径里被错误插入了 subpackages/huahua（如 ../../subpackages/huahua/styles/..）
  const idx = x.indexOf('subpackages/huahua/')
  if (idx >= 0 && (x.startsWith('./') || x.startsWith('../'))) {
    return '/' + x.slice(idx)
  }
  // 普通相对路径：相对 fileDir 解析，若命中 huahua 子树则转绝对
  const abs = path.normalize(path.resolve(fileDir, x))
  const i = abs.indexOf(PREFIX_SEP)
  if (i >= 0) return '/' + abs.slice(i + 1).split(path.sep).join('/')
  if (fs.existsSync(abs)) {
    const i2 = abs.indexOf(PREFIX_SEP)
    if (i2 >= 0) return '/' + abs.slice(i2 + 1).split(path.sep).join('/')
  }
  return null // 外部/无法判定，保持原样
}

const importRe = /(@import\s+["'])([^"']+)(["'])/g
const urlRe = /(url\(\s*["']?)([^"')]+)(["']?\s*\))/g

function fixFile(f) {
  const dir = path.dirname(f)
  let text = fs.readFileSync(f, 'utf8')
  let changed = false
  text = text.replace(importRe, (m, pre, p, post) => {
    const n = normalize(p, dir)
    if (n && n !== p) { changed = true; return pre + n + post }
    return m
  })
  text = text.replace(urlRe, (m, pre, p, post) => {
    const n = normalize(p, dir)
    if (n && n !== p) { changed = true; return pre + n + post }
    return m
  })
  if (changed) fs.writeFileSync(f, text)
  return changed
}

const targets = []
walk(HUAHUA, (p) => { if (p.endsWith('.wxss')) targets.push(p) })

let fixed = 0
for (const t of targets) if (fixFile(t)) fixed++

console.log(`[OK] 扫描 huahua wxss: ${targets.length} 个，修正 ${fixed} 个`)
