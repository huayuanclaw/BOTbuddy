#!/usr/bin/env node
/**
 * 守卫：WXML 组件引用完整性（根治 `Component is not found in path "wx://not-found"`）
 * ───────────────────────────────────────────────────────────────────────────
 * 背景：2026-10-22 真机/工具两次报
 *   `MiniProgramError: Component is not found in path "wx://not-found"`
 *   堆栈落在 `recurseComponentImpl → At.create`（创建组件实例时递归解析子组件）。
 *   这个报错**不告诉你是哪个标签**，且时有时无（分包/缓存相关），纯靠肉眼几乎无法定位
 *   ⇒ 把「能让微信解析失败的所有静态成因」一次扫全，任何一条不满足就直接红。
 *
 * 覆盖 5 类成因（每类都必须自证「真扫到了足够多的样本」，否则正则/解析写错会恒绿）：
 *   A  usingComponents 路径解析后 .js/.wxml 必须真实存在（含空串、非字符串、plugin:// 例外）
 *   B  WXML 标签必须「内置 ∪ 本页 usingComponents」；**白名单绝不放不存在的标签**
 *      （踩过：早期手写白名单误把 `span` 当内置，而小程序根本没有 `span` ⇒ 漏报）
 *   C  usingComponents 的 key 必须 `^[a-z][a-z0-9-]*$`（驼峰 key 在 glass-easel 下解析不到）
 *   D  被引用组件的 json 必须 `"component": true`（缺失 ⇒ 不肯当组件注册）
 *   E  包归属：**主包不得引用分包组件**、独立分包不得跨包引用
 *      （主包页面引用分包组件时，分包未下载 ⇒ 运行期拿不到 ⇒ 正好退化成 wx://not-found，
 *        且「分包已加载时正常」，所以表现为**间歇性**，最容易被误判成缓存问题）
 *   F  <import>/<include>/<wxs src> 目标文件必须存在（模板被删后，其中的标签无从解析）
 *
 * 运行：node scripts/verify-wxml-components.js
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const MP = path.join(ROOT, 'miniprogram')
const APP_JSON = path.join(MP, 'app.json')

let pass = 0, fail = 0
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name) }
  else { fail++; console.log('  ❌ ' + name + (extra ? '  >> ' + extra : '')) }
}

// 微信内置组件（基础库 3.x）。🚨 只收**真实存在**的：
//   没有 span / div / p / a / img（小程序文本一律 <text>，未知标签会被解析成占位组件 wx://not-found）。
const BUILTIN = new Set(`
view scroll-view swiper swiper-item match-media movable-area movable-view
cover-view cover-image icon text rich-text progress button checkbox checkbox-group
form input label picker picker-view picker-view-column radio radio-group slider switch
textarea navigator functional-page-navigator audio image video camera live-player live-pusher
map canvas open-data web-view ad ad-custom official-account block template import include
wxs slot editor keyboard-accessory page-container share-element navigation-bar page-meta
root-portal grid-view list-view sticky-header sticky-section store-home store-product
channel-live channel-video voip-room
`.trim().split(/\s+/))

function walk(dir, ext, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === '.git' || e.name === 'node_modules') continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, ext, out)
    else if (e.name.endsWith(ext)) out.push(p)
  }
  return out
}
const rel = (p) => path.relative(ROOT, p).replace(/\\/g, '/')
const stripWxComment = (s) => s.replace(/<!--[\s\S]*?-->/g, '')

// ── 分包表 ──
const appJson = JSON.parse(fs.readFileSync(APP_JSON, 'utf8'))
const subs = (appJson.subPackages || appJson.subpackages || []).map(s => ({
  root: String(s.root || '').replace(/^\/|\/$/g, ''),
  indep: !!s.independent
}))
const GLOBAL_COMPS = new Set(Object.keys(appJson.usingComponents || {}))
function pkgOf(p) {
  const n = rel(p).replace(/^miniprogram\//, '')
  for (const s of subs) if (n === s.root || n.startsWith(s.root + '/')) return s
  return null
}

const jsonFiles = walk(MP, '.json')
const wxmlFiles = walk(MP, '.wxml')

console.log('════ A. usingComponents 路径存在性 ════')
const aBad = []
let aCount = 0
for (const f of jsonFiles) {
  let j
  try { j = JSON.parse(fs.readFileSync(f, 'utf8')) } catch (e) { aBad.push([f, 'JSON 解析失败: ' + e.message]); continue }
  const uc = j.usingComponents
  if (!uc) continue
  const dir = path.dirname(f)
  for (const [k, v] of Object.entries(uc)) {
    if (typeof v !== 'string' || !v.trim()) { aBad.push([f, k + ' -> ' + JSON.stringify(v) + '（空/非字符串）']); continue }
    if (v.startsWith('plugin://')) continue
    aCount++
    const base = v.startsWith('/') ? path.join(MP, v) : path.normalize(path.join(dir, v))
    const hasJs = fs.existsSync(base + '.js') || fs.existsSync(base + '.ts')
    const hasWxml = fs.existsSync(base + '.wxml')
    if (!hasJs || !hasWxml) aBad.push([f, k + ' -> ' + v + '（js:' + hasJs + ' wxml:' + hasWxml + '）'])
  }
}
check('A0 自证：扫到足够多 usingComponents 条目（>100）', aCount > 100, aCount + ' 条')
check('A1 所有 usingComponents 目标（.js + .wxml）均存在', aBad.length === 0,
  aBad.slice(0, 5).map(x => rel(x[0]) + ' :: ' + x[1]).join(' | '))

console.log('════ B. WXML 标签必须已注册（wx://not-found 的主因）════')
const bBad = []
let bTags = 0
for (const w of wxmlFiles) {
  const dir = path.dirname(w)
  const base = w.slice(0, -5)
  const reg = new Set(GLOBAL_COMPS)
  for (const jf of [base + '.json', path.join(dir, 'index.json')]) {
    if (!fs.existsSync(jf)) continue
    try {
      const j = JSON.parse(fs.readFileSync(jf, 'utf8'))
      Object.keys(j.usingComponents || {}).forEach(k => reg.add(k))
    } catch (e) { /* A 段已报 */ }
    break
  }
  const src = stripWxComment(fs.readFileSync(w, 'utf8'))
    .replace(/<wxs[\s\S]*?<\/wxs>/g, '')
  const tags = new Set()
  for (const m of src.matchAll(/<\/?([A-Za-z][A-Za-z0-9_-]*)/g)) tags.add(m[1])
  for (const t of tags) {
    bTags++
    if (BUILTIN.has(t) || reg.has(t)) continue
    bBad.push([w, t])
  }
}
// 阈值说明：按「每个 wxml 去重后的标签」累加（不是全文出现次数），
//   185 个 wxml 实测约 990 个 ⇒ 取 500 作下界，既能防「扫了个空」又不至于改几个文件就假红。
check('B0 自证：扫到足够多标签引用（>500）', bTags > 500, bTags + ' 个')
check('B1 无「既非内置、也未在 usingComponents 注册」的标签', bBad.length === 0,
  bBad.slice(0, 8).map(x => rel(x[0]) + ' :: <' + x[1] + '>').join(' | '))
// 反向自证：白名单里不许出现小程序不存在的标签（早期误把 span 当内置，导致 100% 漏报）
const FAKE = ['span', 'div', 'p', 'a', 'img', 'section', 'header', 'footer', 'ul', 'li']
check('B2 自证：内置白名单不含 HTML 标签（否则会漏报真实 not-found）',
  FAKE.every(t => !BUILTIN.has(t)), FAKE.filter(t => BUILTIN.has(t)).join(','))

console.log('════ C/D. key 命名 + component 标志 ════')
const cBad = [], dBad = []
let dCount = 0
for (const f of jsonFiles) {
  let j
  try { j = JSON.parse(fs.readFileSync(f, 'utf8')) } catch (e) { continue }
  const uc = j.usingComponents
  if (!uc) continue
  const dir = path.dirname(f)
  for (const [k, v] of Object.entries(uc)) {
    if (!/^[a-z][a-z0-9-]*$/.test(k)) cBad.push([f, k + ' -> ' + v])
    if (typeof v !== 'string' || v.startsWith('plugin://')) continue
    const base = v.startsWith('/') ? path.join(MP, v) : path.normalize(path.join(dir, v))
    const cj = base + '.json'
    if (!fs.existsSync(cj)) continue
    dCount++
    try {
      const c = JSON.parse(fs.readFileSync(cj, 'utf8'))
      if (c.component !== true) dBad.push([f, base])
    } catch (e) { /* A 段已报 */ }
  }
}
check('C0 key 命名全部为「小写字母开头 + 小写/数字/连字符」', cBad.length === 0,
  cBad.slice(0, 5).map(x => rel(x[0]) + ' :: ' + x[1]).join(' | '))
check('D0 自证：实际打开检查的组件 json > 100', dCount > 100, dCount + ' 个')
check('D1 被引用组件的 json 均有 "component": true', dBad.length === 0,
  dBad.slice(0, 5).map(x => rel(x[1]) + '.json').join(' | '))

console.log('════ E. 包归属（跨包引用 = 间歇性 not-found）════')
const eBad = []
let eCount = 0
for (const f of jsonFiles) {
  let j
  try { j = JSON.parse(fs.readFileSync(f, 'utf8')) } catch (e) { continue }
  const uc = j.usingComponents
  if (!uc) continue
  const src = pkgOf(f)
  const dir = path.dirname(f)
  for (const [k, v] of Object.entries(uc)) {
    if (typeof v !== 'string' || v.startsWith('plugin://')) continue
    eCount++
    const base = v.startsWith('/') ? path.join(MP, v) : path.normalize(path.join(dir, v))
    const dst = pkgOf(base)
    // 主包（src=null）引用分包组件 ⇒ 分包未下载时解析失败
    if (!src && dst) eBad.push([f, k + ' -> ' + v + '（组件在分包 ' + dst.root + '）'])
    // 独立分包只能用自己的组件
    else if (src && src.indep && (!dst || dst.root !== src.root)) {
      eBad.push([f, k + ' -> ' + v + '（独立分包 ' + src.root + ' 不得跨包引用）'])
    }
  }
}
check('E0 自证：扫到足够多跨包判定样本（>100）', eCount > 100, eCount + ' 条')
check('E1 无「主包引用分包组件」/「独立分包跨包引用」', eBad.length === 0,
  eBad.slice(0, 5).map(x => rel(x[0]) + ' :: ' + x[1]).join(' | '))

console.log('════ F. import / include / wxs src 目标存在 ════')
const fBad = []
let fCount = 0
for (const w of wxmlFiles) {
  const dir = path.dirname(w)
  const src = stripWxComment(fs.readFileSync(w, 'utf8'))
  for (const m of src.matchAll(/<(import|include|wxs)\b[^>]*\bsrc\s*=\s*"([^"]+)"/g)) {
    const s = m[2]
    if (/\{\{/.test(s)) continue   // 动态 src 无法静态判定，跳过
    fCount++
    const p = s.startsWith('/') ? path.join(MP, s) : path.normalize(path.join(dir, s))
    if (!fs.existsSync(p)) fBad.push([w, m[1] + ' src="' + s + '"'])
  }
}
check('F0 自证：扫到 import/include/wxs 引用（>0）', fCount > 0, fCount + ' 条')
check('F1 所有 src 目标文件存在', fBad.length === 0,
  fBad.slice(0, 5).map(x => rel(x[0]) + ' :: ' + x[1]).join(' | '))

console.log('════ G. 页面 Page() / 组件 Component() 定义 ════')
// 🚨 这是「文件都在、标签也注册了、运行期仍报 wx://not-found」的最后一类成因：
//   页面/组件的 .js 被清空或只剩注释 ⇒ 框架认了注册、却拿不到实例定义 ⇒ 退化成占位组件。
// 🚨 **剔注释必须逐行状态机，不能用 `/\/\*[\s\S]*?\*\//` 一把梭**：
//   源码里只要出现一个**未配对**的 `/*`（字符串或正则字面量里很常见），
//   一把梭会从那里一路吃到文件末尾，把中间的 `Page(` 全删掉
//   ⇒ 2026-10-22 实测把 3 个完全正常的页面误报成空壳（假红）。逐行状态机能正确处理开闭配对。
function stripByLine(src) {
  const out = []
  let inBlock = false
  for (const line of src.split(/\r?\n/)) {
    let i = 0, keep = ''
    while (i < line.length) {
      if (inBlock) {
        const e = line.indexOf('*/', i)
        if (e < 0) { i = line.length; break }
        inBlock = false; i = e + 2
      } else {
        const a = line.indexOf('/*', i), b = line.indexOf('//', i)
        if (b >= 0 && (a < 0 || b < a)) { keep += line.slice(i, b); i = line.length; break }
        if (a >= 0) { keep += line.slice(i, a); inBlock = true; i = a + 2 }
        else { keep += line.slice(i); i = line.length }
      }
    }
    out.push(keep)
  }
  return out.join('\n')
}
// 页面清单（主包 + 分包）
const allPages = [...(appJson.pages || [])]
for (const s of (appJson.subPackages || appJson.subpackages || [])) {
  for (const p of (s.pages || [])) allPages.push(String(s.root).replace(/\/$/, '') + '/' + p)
}
const gPageBad = []
let gStripOk = 0
for (const p of allPages) {
  const js = path.join(MP, p + '.js')
  if (!fs.existsSync(js)) { gPageBad.push([p, '.js 缺失']); continue }
  const raw = fs.readFileSync(js, 'utf8')
  const code = stripByLine(raw)
  // 自证：剔除不能过狠（否则后续断言恒真/恒假）
  if (code.trim().length >= raw.trim().length * 0.5) gStripOk++
  // 合法页面 = Page(...) 或组件式页面 Component(...)
  if (!/\bPage\s*\(/.test(code) && !/\bComponent\s*\(/.test(code)) {
    gPageBad.push([p, '既无 Page() 也无 Component()，剔注释后仅 ' + code.trim().length + ' 字符'])
  }
}
check('G0 自证：注册页面数 >100 且「剔注释未过狠」的样本 >90%',
  allPages.length > 100 && gStripOk >= allPages.length * 0.9,
  allPages.length + ' 页 / 未过狠 ' + gStripOk)
check('G1 所有注册页面都有 Page()/Component() 定义', gPageBad.length === 0,
  gPageBad.slice(0, 8).map(x => x[0] + ' :: ' + x[1]).join(' | '))

const gCompBad = []
let gCompCount = 0
for (const jf of jsonFiles) {
  let j
  try { j = JSON.parse(fs.readFileSync(jf, 'utf8')) } catch (e) { continue }
  if (j.component !== true) continue
  gCompCount++
  const js = jf.replace(/\.json$/, '.js')
  if (!fs.existsSync(js)) { gCompBad.push([jf, '.js 缺失']); continue }
  const code = stripByLine(fs.readFileSync(js, 'utf8'))
  if (!/\bComponent\s*\(/.test(code)) {
    gCompBad.push([jf, '无 Component() 定义，剔注释后仅 ' + code.trim().length + ' 字符'])
  }
}
check('G2 自证：组件数 >5', gCompCount > 5, gCompCount + ' 个')
check('G3 所有组件都有 Component() 定义', gCompBad.length === 0,
  gCompBad.slice(0, 8).map(x => rel(x[0]) + ' :: ' + x[1]).join(' | '))

console.log('\n──────────────────────────────────────────────────────')
console.log('共 ' + (pass + fail) + ' 条断言，失败 ' + fail + ' 条')
if (fail === 0) {
  console.log('✅ 全部通过')
  console.log('   若微信仍报 "wx://not-found"，静态层已排除 ⇒ 按序试：① 清编译缓存重编译；')
  console.log('   ② 详情→本地设置 关掉「按需注入」再编译（能消 ⇒ 就是漏注册）；③ 调试器 WXML 面板看红色节点。')
} else {
  console.log('❌ 有 ' + fail + ' 项未通过')
  process.exit(1)
}
