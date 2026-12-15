/**
 * wxml-check.js — 小程序 WXML 批量改动后的静态自检工具（本机专用，可长期复用）
 *
 * 用途：批量改写 WXML 后，快速确认「没有把页面改坏」，无需打开开发者工具。
 * 背景：本项目历史上出现过两类静默故障——
 *   ① 批量替换脚本写出 NUL 字节，污染整份 WXML（编译报错但定位困难）；
 *   ② 手动替换整块时漏掉闭合标签（页面能编译但布局被吞，肉眼不易发现）。
 *   本工具用「栈式标签配平 + NUL 扫描 + 类定义核对」把这两类问题在本地拦下来。
 *
 * 用法（bash 的 shim 不可靠，用绝对路径直调 node）：
 *   node C:/Users/Administrator/Desktop/BOTbuddy/scripts/wxml-check.js
 *
 * 覆盖检查：
 *   1. 标签配平（栈式解析，input/image 等在 WXML 中开闭写法都合法的组件整体忽略）
 *   2. NUL 字节扫描
 *   3. mi-* / btn-* / 常用布局类 是否在 app.wxss 或本页 wxss 中有定义（防「空白图标」）
 *   4. 每文件 emoji 数量（用于跟踪「去模板化」进度）
 *   5. 行尾漂移：磁盘被写成 CRLF 而 HEAD 是 LF（会让 diff 整文件漂移、淹没真实改动）
 */
const fs = require('fs')
const cp = require('child_process')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const MP = path.join(ROOT, 'miniprogram')
const PAGES = path.join(MP, 'pages')

// WXML 中既可自闭合又可显式闭合的组件：整体忽略，避免假阳性
const VOID = new Set(['input', 'image', 'icon', 'progress', 'switch', 'slider', 'audio', 'video',
  'camera', 'map', 'web-view', 'ad', 'official-account', 'open-data', 'textarea', 'checkbox', 'radio'])

function walk(dir, acc = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, acc)
    else if (e.name.endsWith('.wxml')) acc.push(p)
  }
  return acc
}

function balance(file) {
  let t = fs.readFileSync(file, 'utf8')
  // 注意：占位符不能含 < 或 > —— 一旦插入 '>' 会让下方标签正则提前截断，
  // 把 <empty-state wx:if="{{x}}" ... /> 误判成「未闭合的开始标签」（本项目踩过）。
  t = t.replace(/<!--[\s\S]*?-->/g, '').replace(/\{\{[\s\S]*?\}\}/g, '@@')
  const re = /<(\/?)([a-zA-Z][\w-]*)([^>]*?)(\/?)>/g
  const st = []
  let m
  while ((m = re.exec(t))) {
    const closing = m[1] === '/', tag = m[2], self = m[4] === '/'
    if (VOID.has(tag)) continue
    if (closing) {
      const top = st.pop()
      if (top !== tag) return `配平异常：期望 </${top}>，实际 </${tag}>（约第 ${t.slice(0, m.index).split('\n').length} 行）`
    } else if (!self) st.push(tag)
  }
  return st.length ? '未闭合：' + st.join(',') : 'OK'
}

// 收集所有 wxss 中定义的类名
function collectDefinedClasses() {
  const set = new Set()
  const scan = d => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) scan(p)
      else if (e.name.endsWith('.wxss')) {
        const css = fs.readFileSync(p, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
        const re = /\.(-?[_a-zA-Z][\w-]*)/g
        let m
        while ((m = re.exec(css))) set.add(m[1])
      }
    }
  }
  scan(MP)
  return set
}

const files = walk(PAGES).concat(walk(MP).filter(f => !f.startsWith(PAGES)))
const uniq = [...new Set(files)]
const defined = collectDefinedClasses()

const badBalance = [], badNul = [], badClass = new Map()
let emojiTotal = 0
const emojiByFile = []

for (const f of uniq) {
  const raw = fs.readFileSync(f)
  const rel = path.relative(MP, f).replace(/\\/g, '/')
  if (raw.includes(0)) badNul.push(rel)
  const b = balance(f)
  if (b !== 'OK') badBalance.push(rel + ' → ' + b)

  const s = raw.toString('utf8')
  const n = (s.match(/\p{Extended_Pictographic}/gu) || []).length
  emojiTotal += n
  if (n) emojiByFile.push([rel, n])

  // 只检查「可能被漏定义」的两类：mi-* / btn-*（其余类名为历史命名，不追溯）
  const cls = s.match(/class="[^"]*"/g) || []
  for (const c of cls) {
    const body = c.slice(7, -1)
    // 跳过含 {{ }} 的动态类（正则切分会误判，如 {{a?'mi-c-ok':'mi-alert'}}）
    if (body.includes('{{')) continue
    for (const name of body.split(/\s+/)) {
      if (!name) continue
      if ((name.startsWith('mi-') || name.startsWith('btn-')) && !defined.has(name)) {
        if (!badClass.has(name)) badClass.set(name, [])
        badClass.get(name).push(rel)
      }
    }
  }
}

// ── ⑤ 行尾噪音：伪 diff 与字节漂移 ──
// 背景（2026-09-27 实战）：c2c.wxml 被写入工具改成 CRLF，功能无碍，
// 但 `git diff` 变成 205 行「整文件改动」，真正的 12 行修复被淹没，
// 结果 wxml/wxss 渲染层那一轮漏提交（HEAD 仍是 util.trunc(targetOpenid)）。
// (a) 伪 diff：原始 diff 行数 ≫「忽略空白」行数 ⇒ 真实改动被行尾差异淹没。
// (b) 字节漂移：磁盘 CRLF 而 HEAD blob 是 LF ⇒ 违反「磁盘字节＝提交字节」的回滚前提。
//     注：个别文件会被 git stat 缓存掩盖（status 显示干净），故 (b) 只按原始 CR 统计，不依赖 status。
function diffLines(rel, ignoreWs) {
  const args = ['diff', '--numstat', '--', rel]
  if (ignoreWs) args.splice(1, 0, '-w')
  try {
    const out = cp.execFileSync('git', args, { cwd: MP, maxBuffer: 1 << 24 }).toString().trim()
    if (!out) return 0
    const [a, d] = out.split('\t')
    return (parseInt(a, 10) || 0) + (parseInt(d, 10) || 0)
  } catch (e) { return 0 }
}
const fakeDiff = []
let byteDrift = 0
for (const f of uniq) {
  const buf = fs.readFileSync(f)
  let diskCr = 0
  for (const byte of buf) if (byte === 13) diskCr++
  if (!diskCr) continue
  const rel = path.relative(MP, f).replace(/\\/g, '/')
  const raw = diffLines(rel, false)
  if (raw) {
    const w = diffLines(rel, true)
    if (raw - w >= 20) fakeDiff.push(rel + '（原始 ' + raw + ' 行 vs 忽略空白 ' + w + ' 行）')
  }
  let headCr
  try {
    const hb = cp.execFileSync('git', ['show', 'HEAD:' + rel], { cwd: MP, maxBuffer: 1 << 26 })
    headCr = 0
    for (const byte of hb) if (byte === 13) headCr++
  } catch (e) { continue }   // 未入库 / 无 HEAD → 跳过
  if (headCr === 0) byteDrift++
}

console.log('================ WXML 静态自检 ================')
console.log('扫描文件数：' + uniq.length)
console.log('')
console.log('① 标签配平：' + (badBalance.length ? '❌ ' + badBalance.length + ' 个文件异常' : '✅ 全部 OK'))
badBalance.forEach(x => console.log('   - ' + x))
console.log('② NUL 字节：' + (badNul.length ? '❌ ' + badNul.join(', ') : '✅ 0'))
console.log('③ 未定义的 mi-*/btn-* 类：' + (badClass.size ? '⚠️ ' + badClass.size + ' 个' : '✅ 无'))
for (const [k, v] of badClass) console.log('   - ' + k + ' ← ' + [...new Set(v)].join(', '))
console.log('④ emoji 总量：' + emojiTotal + '（装饰性已图标化，功能性保留为 UX 指示）')
emojiByFile.sort((a, b) => b[1] - a[1]).slice(0, 8).forEach(([f, n]) => console.log('   - ' + f + ': ' + n))
console.log('⑤ 行尾噪音：' + (fakeDiff.length ? '⚠️ ' + fakeDiff.length + ' 个伪 diff（真实改动被行尾差异淹没）' : '✅ 无伪 diff')
  + '；字节漂移 ' + byteDrift + ' 个（磁盘 CRLF / HEAD LF，不影响编译但违反字节快照）')
fakeDiff.forEach(x => console.log('   - ' + x))
console.log('===============================================')

const fail = badBalance.length || badNul.length
process.exit(fail ? 1 : 0)
