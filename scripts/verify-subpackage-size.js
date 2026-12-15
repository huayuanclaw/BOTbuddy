#!/usr/bin/env node
/**
 * verify-subpackage-size.js
 * ───────────────────────────────────────────────────────────────────────────
 * 守卫：每个代码包（主包 + 各分包）的估算体积不得超过微信上限。
 *
 * 背景：2026-10-17 huahua 分包 DevTools 实测 3504KB > 2048KB 被上传拦截，
 *   治理（删死文件+压缩+拆 admin）后需常驻防回归。
 *
 * 估算模型（由 2026-10-17 实测单点拟合：huahua 磁盘 4408.4KB → DevTools 3504KB）：
 *   DevTools口径 ≈ 代码字节(js/wxml/wxss/json)×0.74 + 图片字节(png/jpg/svg/gif/webp)×1.0
 *   （DevTools 对代码压缩、图片原样打包；packOptions.ignore 的文件不计入；
 *    .git/node_modules 等 VCS 与缓存目录 DevTools 不上传，同样不计入）
 *
 * 阈值：子包 ≤ 2048KB（微信硬上限）即红；>1900KB 黄标预警；全量 ≤ 20MB 即红。
 * ⚠️ 主包（root '.'）无实测校准点（模型 0.74 仅由 huahua 单点拟合），
 *    超限只黄标不红——避免误红阻塞提交；请以 DevTools 上传实测为准。
 *
 * DevTools 上传前检查镜像（2026-10-18 新增，源于拆 flowerAdmin 后实测三项未通过）：
 *   ① 单媒体文件 >200K 即红（DevTools「图片和音频资源大小不应超过 200K」）；
 *   ② 组件被 usingComponents 声明但全仓 wxml 零标签使用即红
 *      （DevTools「不应存在无使用的组件」——flowerAdmin 拆包时拷贝了 3 个
 *       admin 页从未渲染的组件，触发此项；修复=删组件副本+清死声明）；
 *   ③ 组件目录零声明只黄标（DevTools 现不报，属死代码债；豁免 custom-tab-bar
 *      框架约定加载——它自动加载、从不进 usingComponents）。
 *
 * 自证项：① estimator 单测（公式自洽/文件数/ignore 全通配/目录 ignore/
 *   分包排除）；② .git 排除单测（临时目录结构）；③ app.json 分包目录必须存在；
 *   ④ 媒体扫描基数自证（扫不到 50 个媒体即红，walk 失效先红）；
 *   ⑤ 组件使用图自证（已知活组件 huahua/footerInfo 必须判「已使用」，
 *      映射或 wxml 扫描失效时先红，防止「声明未用」检查恒绿）。
 */

const fs = require('fs')
const path = require('path')

const MINI = 'E:/Desktop/BOTbuddy/miniprogram'
const IMG_EXT = ['.png', '.jpg', '.jpeg', '.svg', '.gif', '.webp']
const CODE_EXT = ['.js', '.wxml', '.wxss', '.json']
const CODE_RATIO = 0.74
const LIMIT_KB = 2048
const WARN_KB = 1900
const TOTAL_LIMIT_KB = 20 * 1024
// DevTools 不上传的目录（VCS/依赖/本地缓存）——miniprogram 自身是 git 仓，
// .git/ 有 2.6MB，不计入包体积（2026-10-17 修正：此前误把 .git 算进主包）
const NEVER_PACKAGED = ['.git', 'node_modules', 'miniprogram_npm', '.wxcloud']

const errors = []
const warns = []

// ── packOptions.ignore 读取与匹配 ──
function loadIgnore() {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(MINI, 'manifest.json'), 'utf8'))
    return (m.packOptions && m.packOptions.ignore) || []
  } catch (e) { return [] }
}
function matchIgnore(rel, rules) {
  // rel 形如 subpackages/huahua/pages/x/y.js（相对 miniprogram，正斜杠）
  return rules.some(r => {
    const rule = r.replace(/\\/g, '/').replace(/^\.\//, '')
    if (rule.includes('*')) {
      const re = new RegExp('^' + rule.split('*').map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$')
      return re.test(rel) || re.test(path.basename(rel))
    }
    return rel === rule || rel.startsWith(rule + '/') || path.basename(rel) === rule
  })
}

// ── 体积估算 ──
// excludeRoots：主包估算时需排除的分包根目录（相对 miniprogram）
function estimate(dir, ignoreRules, excludeRoots = []) {
  let code = 0, img = 0, files = 0
  ;(function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      const rel = path.relative(MINI, p).split(path.sep).join('/')
      if (e.isDirectory() && NEVER_PACKAGED.includes(e.name)) continue
      if (e.isDirectory() && excludeRoots.some(r => rel === r || rel.startsWith(r + '/'))) continue
      if (matchIgnore(rel, ignoreRules)) continue
      if (e.isDirectory()) walk(p)
      else {
        const ext = path.extname(e.name).toLowerCase()
        const size = fs.statSync(p).size
        files++
        if (IMG_EXT.includes(ext)) img += size
        else if (CODE_EXT.includes(ext)) code += size
        // 其余扩展名（.md/.py/.html 等）DevTools 也打包 ⇒ 计入代码侧
        else code += size
      }
    }
  })(dir)
  return { code, img, files, total: code * CODE_RATIO + img }
}

// ── app.json 分包清单 ──
const app = JSON.parse(fs.readFileSync(path.join(MINI, 'app.json'), 'utf8'))
const packages = [{ name: 'main', root: '.' }]
;(app.subPackages || []).forEach(s => packages.push({ name: s.name || s.root, root: s.root }))
const ignoreRules = loadIgnore()

// ── 自证项 ①：estimator 单测 ──
{
  const dir = path.join(MINI, 'subpackages/huahua')
  const r = estimate(dir, [])
  const expect = r.code * CODE_RATIO + r.img
  if (Math.abs(r.total - expect) > 1) errors.push('[自证] estimator 公式自洽性失败')
  if (r.files < 100) errors.push('[自证] huahua 文件数异常偏少（' + r.files + '），walk 可能失效')
  // ignore 全通配单测：ignore(['*']）后一切字节应归零
  const rAll = estimate(dir, ['*'])
  if (rAll.total !== 0 || rAll.files !== 0) errors.push(`[自证] ignore(['*']) 未生效（total=${rAll.total}, files=${rAll.files}）`)
  // 目录 ignore 单测
  const r3 = estimate(dir, ['subpackages/huahua/pages'])
  const r4 = estimate(dir, [])
  if (!(r3.total < r4.total)) errors.push('[自证] ignore(目录) 未生效')
  // 分包排除单测：主包估算排除各分包根后，体积必须显著小于全根目录
  const roots = (app.subPackages || []).map(s => s.root)
  const rMain = estimate(MINI, [], roots)
  const rAll2 = estimate(MINI, [], [])
  if (!(rMain.total < rAll2.total * 0.5)) errors.push('[自证] 主包分包排除未生效')
  // .git 排除单测：临时目录 .git/big.js + real.js，只有 real.js 计入
  const tRoot = path.join(MINI, '.workbuddy/_size_selftest')
  fs.mkdirSync(path.join(tRoot, '.git'), { recursive: true })
  fs.writeFileSync(path.join(tRoot, '.git/big.js'), 'x'.repeat(100000))
  fs.writeFileSync(path.join(tRoot, 'real.js'), 'y'.repeat(1000))
  const rGit = estimate(tRoot, [], [])
  fs.rmSync(tRoot, { recursive: true, force: true })
  if (rGit.files !== 1 || rGit.code !== 1000) {
    errors.push(`[自证] .git 排除未生效（files=${rGit.files}, code=${rGit.code}，期望 files=1, code=1000）`)
  }
}
const subRoots = (app.subPackages || []).map(s => s.root)
let grand = 0
packages.forEach(pkg => {
  const dir = path.join(MINI, pkg.root)
  if (!fs.existsSync(dir)) { errors.push(`[包缺失] ${pkg.name}（${pkg.root}）目录不存在`); return }
  // 主包估算须排除各分包根（否则等于全小程序体积）；分包自身传空排除表
  const isMain = pkg.root === '.'
  const r = estimate(dir, ignoreRules, isMain ? subRoots : [])
  grand += r.total
  const kb = (r.total / 1024)
  const tag = kb > LIMIT_KB ? '❌ 超限' : (kb > WARN_KB ? '⚠️ 预警' : '✅')
  console.log(`  ${tag} ${pkg.name.padEnd(14)} 估算 ${kb.toFixed(0).padStart(5)}KB（代码 ${(r.code / 1024).toFixed(0)}KB×${CODE_RATIO} + 图片 ${(r.img / 1024).toFixed(0)}KB，${r.files} 文件）${isMain ? '（主包无实测校准点，仅预警）' : ''}`)
  if (kb > LIMIT_KB) {
    if (isMain) warns.push(`main 估算 ${kb.toFixed(0)}KB 可能超 ${LIMIT_KB}KB（模型未校准，请以 DevTools 上传实测为准）`)
    else errors.push(`[超限] ${pkg.name} 估算 ${kb.toFixed(0)}KB > ${LIMIT_KB}KB`)
  }
  else if (kb > WARN_KB) warns.push(`${pkg.name} 估算 ${kb.toFixed(0)}KB 已超预警线 ${WARN_KB}KB`)
})

// ── DevTools 上传前检查镜像 ──
const MEDIA_EXT = ['.png', '.jpg', '.jpeg', '.svg', '.gif', '.webp', '.mp3', '.wav', '.m4a', '.aac', '.ogg']
const MEDIA_LIMIT_KB = 200
// 全仓文件扫描（含各分包；NEVER_PACKAGED 目录除外）
function walkAll(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (NEVER_PACKAGED.includes(e.name)) continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walkAll(p, out)
    else out.push(p)
  }
  return out
}
const allFiles = walkAll(MINI)
const relOf = p => path.relative(MINI, p).split(path.sep).join('/')

// ① 单媒体文件 >200K（DevTools「图片和音频资源大小不应超过 200K」）
const bigMedia = allFiles
  .filter(p => MEDIA_EXT.includes(path.extname(p).toLowerCase()))
  .map(p => ({ rel: relOf(p), size: fs.statSync(p).size }))
  .filter(f => f.size > MEDIA_LIMIT_KB * 1024)
bigMedia.forEach(f => errors.push(`[媒体超限] ${f.rel} ${(f.size / 1024).toFixed(1)}KB > ${MEDIA_LIMIT_KB}KB`))
// 自证④：媒体扫描基数（walk 失效时先红，防止 ① 恒绿）
const mediaCount = allFiles.filter(p => MEDIA_EXT.includes(path.extname(p).toLowerCase())).length
if (mediaCount < 50) errors.push(`[自证] 媒体扫描仅 ${mediaCount} 个文件（<50），walk 可能失效`)

// ②③ 组件使用图：usingComponents 的 tag → 组件 json 绝对路径（支持绝对/相对/无扩展名）
const tag2comp = new Map()
allFiles.filter(p => p.endsWith('.json')).forEach(jp => {
  let j; try { j = JSON.parse(fs.readFileSync(jp, 'utf8')) } catch (e) { return }
  if (!j.usingComponents) return
  const dir = path.dirname(jp)
  Object.entries(j.usingComponents).forEach(([tag, cfg]) => {
    const raw = typeof cfg === 'string' ? cfg : (cfg && cfg.path) || ''
    if (!raw || /^(plugin|dynamicLib)/.test(raw)) return
    const abs = raw.startsWith('/') ? path.resolve(MINI, '.' + raw) : path.resolve(dir, raw)
    tag2comp.set(tag, abs)
  })
})
const wxmlTexts = allFiles.filter(p => p.endsWith('.wxml')).map(p => fs.readFileSync(p, 'utf8'))
const compJsons = allFiles.filter(p => p.endsWith('.json')).filter(jp => {
  try { return JSON.parse(fs.readFileSync(jp, 'utf8')).component === true } catch (e) { return false }
})
compJsons.forEach(cj => {
  const rel = relOf(cj)
  // custom-tab-bar 是框架约定加载（各包 custom-tab-bar/index 自动加载，从不进 usingComponents）
  if (rel.includes('custom-tab-bar/')) return
  const abs = path.resolve(cj)
  const tags = [...tag2comp.entries()].filter(([, c]) => c === abs || c === abs.replace(/\.json$/, '')).map(([t]) => t)
  if (tags.length === 0) {
    warns.push(`[零声明组件] ${rel} 无任何 usingComponents 指向（DevTools 现不报，属死代码债，建议删除）`)
    return
  }
  const used = tags.some(t => wxmlTexts.some(w => w.includes('<' + t)))
  if (!used) errors.push(`[声明未用组件] ${rel} 被声明（tag: ${tags.join(',')}）但全仓 wxml 零使用`)
})
// 自证⑤：已知活组件 huahua/footerInfo 必须判「已使用」（映射或 wxml 扫描失效时先红）
{
  const fab = compJsons.find(p => relOf(p) === 'subpackages/huahua/components/footerInfo/footerInfo.json')
  if (!fab) errors.push('[自证] 未找到基准组件 huahua/footerInfo，检查失效')
  else {
    const abs = path.resolve(fab)
    const tags = [...tag2comp.entries()].filter(([, c]) => c === abs || c === abs.replace(/\.json$/, '')).map(([t]) => t)
    if (tags.length === 0) errors.push('[自证] footerInfo 无 tag 映射，usingComponents 收集失效')
    else if (!tags.some(t => wxmlTexts.some(w => w.includes('<' + t)))) errors.push('[自证] footerInfo 被判零使用但实际在用，wxml 扫描失效')
  }
}

const grandKB = grand / 1024
console.log(`  ${grandKB > TOTAL_LIMIT_KB ? '❌' : '✅'} 全量合计 ${grandKB.toFixed(0)}KB / ${TOTAL_LIMIT_KB}KB`)
if (grandKB > TOTAL_LIMIT_KB) errors.push(`[总量超限] ${grandKB.toFixed(0)}KB > ${TOTAL_LIMIT_KB}KB`)

if (warns.length) { console.log('[verify-subpackage-size] ⚠️ 预警：'); warns.forEach(w => console.log('  - ' + w)) }
if (errors.length) {
  console.log('[verify-subpackage-size] ❌ 发现 ' + errors.length + ' 处问题：')
  errors.forEach(e => console.log('  - ' + e))
  process.exit(1)
}
console.log('[verify-subpackage-size] ✅ 全部通过：各包估算体积均在限额内')
process.exit(0)
