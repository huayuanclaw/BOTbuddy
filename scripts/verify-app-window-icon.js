'use strict'
// 守卫：所有 BrowserWindow（主窗口 / 悬浮球）必须显式设置 icon 指向 BOTbuddy logo，
// 否则 Windows 会显示 Electron 默认的「蓝色原子」图标（用户截图那个）。
// 真源：appIconPath() 解析 assets/icon.ico，托盘/主窗口/悬浮球三处共用。
// 变异翻红：摘掉任一窗口的 icon 或让 appIconPath 返回别的图标 → 必须被抓到。

const fs = require('fs')
const path = require('path')
const ROOT = path.join(__dirname, '..')
const MAIN = path.join(ROOT, 'desktop', 'electron', 'main.js')
const ICO = path.join(ROOT, 'desktop', 'assets', 'icon.ico')

let pass = 0, fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  [OK] ' + name) }
  else { fail++; console.log('  [XX] ' + name + (detail ? ' — ' + detail : '')) }
}

const src = fs.readFileSync(MAIN, 'utf8')

// 1) appIconPath 必须存在且解析到 icon.ico
ok('appIconPath 函数存在', /function\s+appIconPath\s*\(/.test(src))
ok('appIconPath 指向 assets/icon.ico', /assets['"]\s*,\s*['"]icon\.ico['"]|['"]icon\.ico['"]/.test(src))

// 2) 提取所有 new BrowserWindow({...}) 块，逐个断言含 icon
const blocks = []
const re = /new\s+BrowserWindow\s*\(\s*\{/g
let m
while ((m = re.exec(src)) !== null) {
  // 从 { 开始做大括号配平
  let i = m.index + m[0].length - 1, depth = 0, end = -1
  for (let j = i; j < src.length; j++) {
    if (src[j] === '{') depth++
    else if (src[j] === '}') { depth--; if (depth === 0) { end = j; break } }
  }
  if (end > i) blocks.push(src.slice(i, end + 1))
}
ok('检测到 2 个 BrowserWindow（主窗口 + 悬浮球）', blocks.length >= 2, '实际 ' + blocks.length)
blocks.forEach(function (b, idx) {
  ok('BrowserWindow#' + (idx + 1) + ' 设置了 icon: appIconPath()', /icon\s*:\s*appIconPath\s*\(\s*\)/.test(b))
  // 任何 icon: 赋值都必须指向 appIconPath，不允许硬编码别的路径
  const iconAssigns = b.match(/icon\s*:\s*[^,}\n]+/g) || []
  ok('BrowserWindow#' + (idx + 1) + ' 所有 icon 赋值都指向 appIconPath()',
    iconAssigns.length > 0 && iconAssigns.every(function (a) { return /appIconPath\s*\(\s*\)/.test(a) }),
    JSON.stringify(iconAssigns))
})

// 3) 托盘也复用同一个图标（避免不一致）：createTray 函数体内必须先算 appIconPath() 再传给 new Tray
const trayFn = /function\s+createTray\s*\(\s*\)\s*\{[\s\S]*?\n\}/.exec(src)
ok('托盘复用 appIconPath()', !!trayFn && /appIconPath\s*\(\s*\)/.test(trayFn[0]) && /new Tray\(\s*iconPath\s*\)/.test(trayFn[0]))

// 4) 实际 icon.ico 文件存在且内容非空（不是空壳）
ok('assets/icon.ico 存在', fs.existsSync(ICO))
if (fs.existsSync(ICO)) ok('icon.ico 非空（>1KB）', fs.statSync(ICO).size > 1024, fs.statSync(ICO).size + ' bytes')

// 5) 变异翻红：去掉第一个窗口的 icon 后必须被守卫抓到
const mutated = src.replace(/icon\s*:\s*appIconPath\s*\(\s*\),?/, '')
let mutatedBlocks = []
let mm, re2 = /new\s+BrowserWindow\s*\(\s*\{/g
while ((mm = re2.exec(mutated)) !== null) {
  let i = mm.index + mm[0].length - 1, depth = 0, end = -1
  for (let j = i; j < mutated.length; j++) {
    if (mutated[j] === '{') depth++
    else if (mutated[j] === '}') { depth--; if (depth === 0) { end = j; break } }
  }
  if (end > i) mutatedBlocks.push(mutated.slice(i, end + 1))
}
ok('变异翻红：摘掉一个 icon 后守卫能抓到', mutatedBlocks.some(function (b) {
  return !/icon\s*:\s*appIconPath\s*\(\s*\)/.test(b)
}), '变异后仍有全部 icon = 守卫失效')

console.log('\n结果: ' + pass + ' 通过 / ' + fail + ' 失败')
process.exit(fail ? 1 : 0)
