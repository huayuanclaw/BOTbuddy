/**
 * verify-huahua-paths.js
 * ───────────────────────────────────────────────────────────────────────────
 * 守卫：subpackages/huahua 内所有源码的绝对路径引用必须已加 /subpackages/huahua 前缀。
 *
 * 校验项：
 *  A) 无遗留未加前缀的绝对引用：
 *       /pages/  /components/  /images/  /styles/  /config/  /sounds/  /custom-tab-bar/
 *       /subpackages/content/  /subpackages/user/
 *     判定：上述片段若【未】被 /subpackages/huahua 前缀覆盖，即视为遗漏（固定长度负向环视
 *     (?<!\/subpackages\/huahua) 精确匹配其前的 19 字符是否为 /subpackages/huahua）。
 *  B) 无残留 wx.switchTab(（子包无 tabBar，已全部转 wx.reLaunch）。
 *  C) app.json 注册的 huahua 页全部在磁盘存在（.js 与 .wxml 至少其一）。
 *  D) huahua/app.wxss 的 @import 指向真实存在的文件。
 *
 * 退出码：全部通过=0；任一失败=1。
 */

const fs = require('fs')
const path = require('path')

const MINI = 'E:/Desktop/BOTbuddy/miniprogram'
const HUA = path.join(MINI, 'subpackages/huahua')
const PREFIX = '/subpackages/huahua'
const TEXT_EXT = ['.js', '.wxml', '.json', '.wxss']

// 需加前缀的绝对片段（不含前导斜杠后的那段）
const SEGMENTS = [
  'pages', 'components', 'images', 'styles',
  'config', 'sounds', 'custom-tab-bar',
]
// 这两个是子包根，曾被拍平进 huahua，应写为 /subpackages/huahua/content|user
const SUBPKG_ROOTS = ['subpackages/content', 'subpackages/user']

const errors = []

// 固定长度负向环视：
//  1) 片段前若已是合法子包前缀（/subpackages/huahua 或 /subpackages/flowerAdmin）则跳过；
//  2) 片段前若是相对路径指示 ../ 或 ./ 也跳过——相对引用在 huahua 子树内相对解析，
//     本就无需 /subpackages/huahua 前缀（如 ../../../config/theme 在子包内可正确解析）。
// ⚠️ 2026-10-17：admin（21 页）拆分为独立子包 subpackages/flowerAdmin 后，huahua 内出现
//    合法的跨子包绝对导航引用（/subpackages/flowerAdmin/pages/admin/...）。跨子包
//    wx.navigateTo 合法；被禁的只是跨子包 require/自定义组件/资源引用（本守卫 A 项
//    只管导航路径前缀，C/D/E/F 项管注册与 require）。白名单精确到 flowerAdmin，
//    不接受 flowerAdminX 之类近似前缀（防 Typo 混过）。
const ALLOWED_PREFIXES = ['/subpackages/huahua', '/subpackages/flowerAdmin']
// 2026-10-20：huahua 与 BOTbuddy 主包统一为「同一账号体系」后，出现**合法的主包页面导航**
//   （/pages/login/login 去主包登录、/pages/profile/profile 查看主账号详情——huahua 整包豁免
//   BOTbuddy 登录态，账号信息以主包为准，故必须能跳到主包这两页）。
//   跨包 navigateTo 主包页面是允许的；本守卫要拦的仍是「huahua 内本该指自己却漏了前缀」的引用。
//   白名单精确到完整路径且带右边界（loginX / login2 不会被放过），绝不放行裸 /pages。
const MAIN_PKG_PAGES = ['/pages/login/login', '/pages/profile/profile']
const LB = '(?<!\\/subpackages\\/huahua)(?<!\\.\\.\\/)(?<!\\.\\/)'

function walk(dir, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name)
    if (e.isDirectory()) walk(f, out)
    else if (TEXT_EXT.includes(path.extname(f))) out.push(f)
  }
}

function flagIfAbsoluteUnprefixed(text, rel, pattern) {
  // pattern: 形如 /pages/ 或 /subpackages/content/ 的片段（含前导斜杠）
  // 仅在「绝对引用且未加合法子包前缀」时报告：
  //   - 若片段前已是 .../subpackages/huahua 或 .../subpackages/flowerAdmin → 合法，跳过
  //   - 若片段前是 ../ 或 ./（相对引用）      → 子包内相对解析，合法，跳过
  const re = new RegExp(pattern, 'g')
  let m
  while ((m = re.exec(text))) {
    const before = text.slice(0, m.index) // 前导 / 之前的内容（不含该 /）
    if (ALLOWED_PREFIXES.some(p => before.endsWith(p))) continue // 已加合法子包前缀
    if (before.endsWith('..') || before.endsWith('./')) continue // 相对引用（../ 或 ./）
    // 主包页面导航白名单（整条路径匹配 + 右边界；见 MAIN_PKG_PAGES 注释）
    const tail = text.slice(m.index)
    if (MAIN_PKG_PAGES.some(p => new RegExp('^' + p.replace(/\//g, '\\/') + '(?![\\w\\-\\/])').test(tail))) continue
    return true // 命中一次即足够
  }
  return false
}

// 自证：白名单不得退化成万能放行
function selfCheckAllowlist() {
  if (!flagIfAbsoluteUnprefixed('/pages/dashboard/dashboard', 'self', '\\/pages\\/')) {
    errors.push('[S1] 自证失败：非白名单主包页未被标记（白名单过宽 = 守卫失效）')
  }
  if (flagIfAbsoluteUnprefixed('/pages/login/login', 'self', '\\/pages\\/')) {
    errors.push('[S2] 自证失败：白名单主包页被误判（白名单未生效）')
  }
  if (!flagIfAbsoluteUnprefixed('/pages/login/loginX', 'self', '\\/pages\\/')) {
    errors.push('[S3] 自证失败：白名单右边界失效（/pages/login/loginX 被放过）')
  }
}

function checkFile(file) {
  const text = fs.readFileSync(file, 'utf8')
  const rel = path.relative(MINI, file).replace(/\\/g, '/')
  for (const seg of SEGMENTS) {
    if (flagIfAbsoluteUnprefixed(text, rel, '\\/' + seg + '\\/')) {
      errors.push(`[A] ${rel} : 遗漏未加前缀的绝对引用 /${seg}/`)
    }
  }
  for (const root of SUBPKG_ROOTS) {
    if (flagIfAbsoluteUnprefixed(text, rel, '\\/' + root.replace('/', '\\/') + '\\/')) {
      errors.push(`[A] ${rel} : 遗漏未改写的子包根 /${root}/（应为 /subpackages/huahua/${root.replace('subpackages/', '')}/）`)
    }
  }
  if (/\bwx\.switchTab\(/.test(text)) {
    errors.push(`[B] ${rel} : 仍存在 wx.switchTab(（应已转 wx.reLaunch）`)
  }
  // E) 无「相对路径内被错误插入 subpackages/huahua」的过冲引用
  //    例：../../../subpackages/huahua/config/theme（正确应为 ../../../config/theme）
  //    这类是 migrate 把相对路径中的 /config/ 等片段误改写所致，解析会多回退一层。
  const over = text.match(/(?:\.\.\/|\.\/|^\.\.\/|^\.\/)subpackages\/huahua\//g)
  if (over) errors.push(`[E] ${rel} : 相对路径内被错误插入 subpackages/huahua（过冲引用）×${over.length}`)
}

function checkAppJsonPages() {
  const app = JSON.parse(fs.readFileSync(path.join(MINI, 'app.json'), 'utf8'))
  const huahua = app.subPackages.find(s => s.name === 'huahua')
  if (!huahua) { errors.push('[C] app.json 未注册 huahua 子包'); return }
  for (const p of huahua.pages) {
    const js = path.join(HUA, p + '.js')
    const wxml = path.join(HUA, p + '.wxml')
    if (!fs.existsSync(js) && !fs.existsSync(wxml)) {
      errors.push(`[C] 注册页缺失文件：subpackages/huahua/${p}.{js,wxml}`)
    }
  }
}

function checkAppWxssImports() {
  const wxss = path.join(HUA, 'app.wxss')
  if (!fs.existsSync(wxss)) { errors.push('[D] 缺失 subpackages/huahua/app.wxss'); return }
  const text = fs.readFileSync(wxss, 'utf8')
  const re = /@import\s+["']([^"']+)["']/g
  let m
  while ((m = re.exec(text))) {
    const imp = m[1]
    if (!imp.startsWith('/')) { errors.push(`[D] app.wxss @import 非绝对路径：${imp}`); continue }
    const abs = path.join(MINI, imp)
    if (!fs.existsSync(abs)) errors.push(`[D] app.wxss @import 目标不存在：${imp}`)
  }
}

function main() {
  if (!fs.existsSync(HUA)) { errors.push('huahua 子包目录不存在'); report(); }
  selfCheckAllowlist() // 白名单自身先自证（防恒绿）
  const files = []
  walk(HUA, files)
  files.forEach(checkFile)
  checkAppJsonPages()
  checkAppWxssImports()
  checkRelativeOvershoot(files)
  report()
}

function report() {
  if (errors.length === 0) {
    console.log('[verify-huahua-paths] ✅ 全部通过：无遗漏路径、无 switchTab、注册页齐全、wxss 引用有效、相对 require 层级正确')
    process.exit(0)
  } else {
    console.log('[verify-huahua-paths] ❌ 发现 ' + errors.length + ' 处问题：')
    errors.forEach(e => console.log('  - ' + e))
    process.exit(1)
  }
}

/**
 * F) 相对 require 上跳层级不得过冲：
 *    以文件相对 huahua 根的真实目录深度为准，require('../../..X') 的 ../ 数量必须 ≤ 深度，
 *    否则会解析到 huahua 之外（如 subpackages/utils，不存在）→ 页面打开即 module not found。
 *    这正是 migrate 把 content/*、user/* 拍平后未同步下调 ../ 层级导致的遗留 bug。
 */
function resolveModule(fromFile, reqPath) {
  const base = path.resolve(path.dirname(fromFile), reqPath)
  for (const c of [base, base + '.js', base + '.json', base + '.wxml', base + '.wxss']) {
    try { if (fs.existsSync(c) && fs.statSync(c).isFile()) return c } catch (e) {}
  }
  return null
}

function checkRelativeOvershoot(files) {
  // ⚠️ 2026-10-16：必须先**剥注释**再扫。location.js 的 JSDoc 里写了一行
  //    `const { resolveCity, getCachedCity } = require('../../utils/location')`
  //    作为「调用方用法示例」，本身不是可执行 require；不剥注释会误报为「层级过冲」，
  //    而文件里其实一个真实 require 都没有 ⇒ 守卫假红，真 bug 会被噪声淹没。
  const stripComments = (src) => src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')) // 块注释（含 JSDoc）→ 空格占位，保留行数
    .replace(/(^|[^:])\/\/[^\n]*/g, (m, p1) => p1)                 // 行注释（避开 http:// 的 ://）

  // —— 自证项：剥注释必须「能剥掉注释」且「不误杀真代码」，否则本断言恒绿或误报 ——
  const SELFTEST_COMMENTED = "/**\n * 示例：const x = require('../../utils/foo')\n */\n"
  const SELFTEST_REAL = "const x = require('../../utils/foo')\n"
  const selfPropsOk = stripComments(SELFTEST_COMMENTED).indexOf('require') < 0
  const selfPropsKeep = stripComments(SELFTEST_REAL).indexOf('require') >= 0
  if (selfPropsOk && selfPropsKeep) {
    console.log('  ✅ 自证：注释剥离有效（JSDoc 内 require 被忽略，真实 require 仍被扫描）')
  } else {
    errors.push(`[F-selftest] 注释剥离自证失败（剥掉注释=${selfPropsOk} 保留真码=${selfPropsKeep}）⇒ 本段断言不可信`)
  }

  const re = /require\(\s*['"](\.\.\/)+[^'"]*['"]\s*\)/g
  for (const f of files) {
    if (!f.endsWith('.js')) continue
    const rel = path.relative(HUA, f).split(path.sep)
    const depth = rel.length - 1
    const txt = stripComments(fs.readFileSync(f, 'utf8'))
    let m
    re.lastIndex = 0
    while ((m = re.exec(txt))) {
      const inner = m[0].match(/['"]([^'"]*)['"]/)[1]
      const ups = (inner.match(/\.\.\//g) || []).length
      if (ups <= depth) continue
      const orig = resolveModule(f, inner)
      if (orig) continue // 原路径能解析，合法
      const rest = inner.replace(/^(\.\.\/)+/, '')
      const corrected = resolveModule(f, '../'.repeat(depth) + rest)
      const relPath = path.relative(MINI, f).replace(/\\/g, '/')
      if (corrected) {
        errors.push(`[F] ${relPath} : 相对 require 层级过冲 ${ups} 层（文件深度 ${depth}），应为 ${'../'.repeat(depth)}（修复：将 ${inner} 改为 ${'../'.repeat(depth) + rest}）`)
      } else {
        errors.push(`[F] ${relPath} : 相对 require 层级过冲且降层后仍无法解析：${inner}（需人工核对）`)
      }
    }
  }
}

main()
