/**
 * migrate-huahua.js
 * ───────────────────────────────────────────────────────────────────────────
 * 将 flower-miniprogram（花园小助手完整版）整树镜像进
 * BOTbuddy/miniprogram/subpackages/huahua，并重写所有【绝对路径】引用，
 * 使完整版 ~127 页作为独立子包可正常加载（与原已迁的 subpackages/garden 游戏互不重叠）。
 *
 * 设计要点：
 *  1) flower 内部一律用【相对 require】（../../../utils/...），镜像后结构不变 ⇒ 无需改动；
 *  2) 仅【绝对路径】引用需要加 /subpackages/huahua 前缀：
 *       /subpackages/content/  → /subpackages/huahua/content/
 *       /subpackages/user/     → /subpackages/huahua/user/
 *       /pages/garden/         → /subpackages/garden/    （游戏已独立迁出）
 *       /pages/                → /subpackages/huahua/pages/
 *       /components/ /images/ /styles/ /config/ /sounds/ /custom-tab-bar/
 *                             → /subpackages/huahua/<同名>/
 *  3) 子包内没有 tabBar，故 wx.switchTab → wx.reLaunch（保留 4 个“标签”页的可达性）；
 *  4) 子包级全局样式：flower app.wxss → subpackages/huahua/app.wxss（@import 改写绝对路径）。
 *
 * 幂等保护：目标目录已存在则中止，避免半截覆盖。
 */

const fs = require('fs')
const path = require('path')

const SRC = 'E:/Desktop/flower-miniprogram/miniprogram'
const DEST = 'E:/Desktop/BOTbuddy/miniprogram/subpackages/huahua'

// 需要镜像到 huahua 根的子树（其余为宿主文件，不搬）
const COPY_DIRS = [
  'pages',            // 除 pages/garden
  'subpackages/content',
  'subpackages/user',
  'components',
  'utils',
  'images',
  'styles',
  'config',
  'sounds',
  'custom-tab-bar',
]
// 镜像时把"子包根"拍平进 huahua 根：subpackages/content -> content
const FLATTEN = {
  'subpackages/content': 'content',
  'subpackages/user': 'user',
}

const TEXT_EXT = new Set(['.js', '.wxml', '.json', '.wxss', '.ts', '.wxs'])

function rewritePaths(text) {
  // 仅改写【绝对路径】：匹配 (边界)(/X/) 形式，边界为 字符串起始 / 引号 / ( / [ / = / 空格 / 逗号 / 冒号。
  // 这样相对路径（如 ../../styles/...）不会被误伤——它本来在新嵌套层级下就解析正确。
  const rules = [
    ['/subpackages/content/', '/subpackages/huahua/content/'],
    ['/subpackages/user/', '/subpackages/huahua/user/'],
    ['/pages/garden', '/subpackages/garden'],
    ['/pages/', '/subpackages/huahua/pages/'],
    ['/components/', '/subpackages/huahua/components/'],
    ['/images/', '/subpackages/huahua/images/'],
    ['/styles/', '/subpackages/huahua/styles/'],
    ['/config/', '/subpackages/huahua/config/'],
    ['/sounds/', '/subpackages/huahua/sounds/'],
    ['/custom-tab-bar/', '/subpackages/huahua/custom-tab-bar/'],
  ]
  let t = text
  for (const [from, to] of rules) {
    const esc = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const re = new RegExp('(["\'(=\\[\\s:,]|^)' + esc, 'g')
    t = t.replace(re, (m, pre) => pre + to)
  }
  return t
}

// 仅对 .js：wx.switchTab → wx.reLaunch（子包无 tabBar）
function rewriteSwitchTab(text) {
  return text.split('wx.switchTab(').join('wx.reLaunch(')
}

function transformFile(fullPath, relPath) {
  const ext = path.extname(fullPath).toLowerCase()
  if (!TEXT_EXT.has(ext)) return // 图片/字体等二进制原样拷贝
  let buf
  try { buf = fs.readFileSync(fullPath, 'utf8') } catch (e) { return }
  let text = buf
  text = rewritePaths(text)
  if (ext === '.js') text = rewriteSwitchTab(text)
  fs.writeFileSync(fullPath, text)
}

function copyRecursive(srcDir, destDir, ctx) {
  if (!fs.existsSync(srcDir)) return
  fs.mkdirSync(destDir, { recursive: true })
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const s = path.join(srcDir, entry.name)
    const d = path.join(destDir, entry.name)
    if (entry.isDirectory()) {
      // pages/garden 已独立迁到 subpackages/garden，跳过
      if (ctx.skipDirs.has(s)) { ctx.skipped.push(s); continue }
      copyRecursive(s, d, ctx)
    } else {
      fs.copyFileSync(s, d)
      transformFile(d, path.relative(DEST, d))
      ctx.copied++
    }
  }
}

function main() {
  if (fs.existsSync(DEST)) {
    console.error('[ABORT] 目标已存在：' + DEST + '（先清理/归档再跑，避免半截覆盖）')
    process.exit(1)
  }
  const ctx = { copied: 0, skipped: [] }
  const skipDirs = new Set()
  // 跳过 flower 宿主文件 + 游戏包 + 噪音目录
  skipDirs.add(path.join(SRC, 'pages/garden'))
  skipDirs.add(path.join(SRC, 'node_modules'))
  skipDirs.add(path.join(SRC, '.git'))
  skipDirs.add(path.join(SRC, 'docs'))
  skipDirs.add(path.join(SRC, 'scripts'))

  for (const dir of COPY_DIRS) {
    const src = path.join(SRC, dir)
    const dest = path.join(DEST, FLATTEN[dir] || dir)
    copyRecursive(src, dest, { ...ctx, skipDirs })
  }

  // flower app.wxss → huahua/app.wxss（@import 改写绝对路径）
  const srcWxss = path.join(SRC, 'app.wxss')
  if (fs.existsSync(srcWxss)) {
    let w = fs.readFileSync(srcWxss, 'utf8')
    w = rewritePaths(w) // 先处理 /images/ 等绝对引用（styles/ 无前导斜杠不会被误伤）
    // 再修 @import：只匹配无前导斜杠的 styles/...（rewritePaths 不会动它），避免二次加前缀
    w = w.replace(/@import\s+["'](styles\/[^"']+)["']/g, (m, p) => `@import "/subpackages/huahua/${p}"`)
    fs.writeFileSync(path.join(DEST, 'app.wxss'), w)
    console.log('[OK] 写子包全局样式 subpackages/huahua/app.wxss')
  }

  console.log('[DONE] 拷贝文件数=' + ctx.copied + '，跳过目录=' + ctx.skipped.length)

  // 生成 app.json 所需的 page 列表（相对 huahua 根）
  const flowerApp = JSON.parse(fs.readFileSync(path.join(SRC, 'app.json'), 'utf8'))
  const pages = []
  flowerApp.pages.forEach(p => { if (!p.startsWith('pages/garden')) pages.push(p) })
  flowerApp.subpackages.forEach(sp => {
    if (sp.root === 'pages/garden') return
    const prefix = sp.root.replace(/^subpackages\//, '').replace(/^pages\//, 'pages/')
    sp.pages.forEach(p => {
      const rel = sp.root.startsWith('subpackages/')
        ? sp.root.replace('subpackages/', '') + '/' + p
        : sp.root + '/' + p
      pages.push(rel)
    })
  })
  fs.writeFileSync(path.join(DEST, '..', 'huahua-pages.json'), JSON.stringify(pages, null, 2))
  console.log('[OK] 生成 page 列表，共 ' + pages.length + ' 页 → BOTbuddy/miniprogram/huahua-pages.json')
  console.log(pages.join('\n'))
}

main()
