#!/usr/bin/env node
/**
 * appwxss-orphans.js —— `app.wxss` 里的「孤儿选择器」分析（P2-1，**只报告、不改动**）
 *
 * 为什么必须保守：类名有**动态拼接**用法，例如
 *     js:  cls: 'av-h' + ((h % 8) + 1)        → 真实用到 av-h1 … av-h8
 *     wxml: class="av {{meAv.cls}}"           → 类名来自 js 数据
 * 只要「精确定位到定义类名」的静态搜索就会把它们判成孤儿，一删就掉样式。
 *
 * 因此本工具只在**两条都成立**时才判为孤儿：
 *   ① 该 token 在 miniprogram 的 wxml / js 里**完全不出现**（含任何子串位置）；且
 *   ② 它的**任何长度 ≥3 的真前缀**都没有以「完整字符串字面量」的形式出现在任意 js 中
 *      （即不存在 `'av-h'` 这种拼接母串）。
 *
 * 用法：node scripts/appwxss-orphans.js [--json]
 *   退出码恒为 0（这是分析工具，不是守卫）。
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const MP = path.join(ROOT, 'miniprogram')
const APPWXSS = path.join(MP, 'app.wxss')
const JSON_OUT = process.argv.indexOf('--json') >= 0

const appSrc = fs.readFileSync(APPWXSS, 'utf8')

/* ── 收集全仓 wxml / js / wxss（除 app.wxss 自身） ── */
function walk(dir, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git') continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.(wxml|js|wxss|wxs)$/.test(e.name) && p !== APPWXSS) out.push(p)
  }
  return out
}
const files = walk(MP, [])
const blob = { wxml: '', js: '', wxss: '' }
for (const f of files) {
  const t = fs.readFileSync(f, 'utf8')
  if (f.endsWith('.wxml')) blob.wxml += t
  else if (f.endsWith('.js')) blob.js += t
  else blob.wxss += t
}

/* ── app.wxss 里出现的所有 .token ── */
const tokens = new Set()
const re = /\.(-?[A-Za-z_][\w-]*)/g
let m
while ((m = re.exec(appSrc))) tokens.add(m[1])

/* ── 抽出所有「动态拼接母串」 ──
 * ⚠️ 第一版有两个坑：
 *   (a) 只找「引号紧邻」的 `'font-family-'`，而 app.js 写的是 `' font-family-'`（引号后带空格）
 *       ⇒ 漏检 ⇒ 把 .font-family-0..3 误判成孤儿。
 *   (b) 改成「前缀只要是字面量子串就算」⇒ 3 字符前缀（btn/state/…）命中面太大 ⇒ 孤儿数归零（假阴性）。
 * 正解：只看真实拼接位点 —— js 里「字面量紧跟 + 号」的尾段标识符，wxml 里「紧邻 {{ 的前缀」。
 */
function dynamicMothers(js, wxml) {
  const set = new Set()
  // js: 'xxx-prefix' + expr     （含 " / ` ；字面量前可有空格：' font-family-'）
  let re = /(['"`])((?:\\.|[^\\])*?)\1\s*\+/g
  let m2
  while ((m2 = re.exec(js))) {
    const content = m2[2].replace(/\\./g, '')
    const tail = content.match(/[A-Za-z_][\w-]*$/)
    if (tail) set.add(tail[0])
  }
  // wxml: class="sb-{{k}}" / class="av-h{{n}}"
  re = /([A-Za-z_][\w-]*)\{\{/g
  while ((m2 = re.exec(wxml))) set.add(m2[1])
  return set
}
const mothers = dynamicMothers(blob.js, blob.wxml)

/* ── 逐个判定 ── */
const orphans = []
for (const t of tokens) {
  const inUse = (blob.wxml + blob.js + blob.wxss).indexOf(t) >= 0
  if (inUse) continue

  // 动态拼接检查：t 以某个真实母串为前缀，且比母串更长（母串本身不算孤儿）
  let dynamic = false
  for (const p of mothers) {
    if (p.length >= 3 && t.length > p.length && t.slice(0, p.length) === p) { dynamic = true; break }
  }
  if (dynamic) continue

  // 估算该选择器块占的字节
  const idx = appSrc.indexOf('.' + t)
  let bytes = 0
  if (idx >= 0) {
    const open = appSrc.indexOf('{', idx)
    const close = open >= 0 ? appSrc.indexOf('}', open) : -1
    if (open >= 0 && close > open) bytes = close + 1 - idx
  }
  orphans.push({ token: t, bytes })
}

orphans.sort((a, b) => b.bytes - a.bytes)
const total = orphans.reduce((s, o) => s + o.bytes, 0)
const wxssBytes = Buffer.byteLength(appSrc, 'utf8')

if (JSON_OUT) {
  console.log(JSON.stringify({ appWxssBytes: wxssBytes, tokenCount: tokens.size, orphanCount: orphans.length, orphanBytes: total, orphans }, null, 2))
  process.exit(0)
}

console.log('\n══════ app.wxss 孤儿选择器分析（保守判定 · 只报告） ══════')
console.log('app.wxss           : ' + (wxssBytes / 1024).toFixed(1) + ' KB')
console.log('出现的类 token 数  : ' + tokens.size)
console.log('判定为孤儿（保守） : ' + orphans.length + ' 个，合计 ≈ ' + total + ' B（' + (total / 1024).toFixed(1) + ' KB）')
if (orphans.length) {
  console.log('\n可安全删除的候选（按占用倒序，Top 30）：')
  orphans.slice(0, 30).forEach((o) => console.log('  .' + o.token.padEnd(28) + String(o.bytes).padStart(6) + ' B'))
} else {
  console.log('\n✅ 无孤儿选择器 —— app.wxss 的每一处定义都能在 wxml/js/wxss 中找到使用痕迹。')
}
console.log('\n注：本工具不做删除。确认无误后再手工清理，并跑 wxss-check + 真机目视。\n')
