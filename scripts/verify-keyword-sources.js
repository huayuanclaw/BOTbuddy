/**
 * 守卫：关键词订阅「来源清单」单一真源（云端 ↔ 前端）
 * ─────────────────────────────────────────────────────────────
 * 固化自 2026-10-09「统一 KW 源常量单一真源」优化。
 *
 * 为什么必须有这条守卫：来源清单（sina_news/weibo/baidu_news/zhihu 及其 label、默认勾选）
 * 现在有两份拷贝 —— 云端 qq-bot-api 的 KW_SOURCES / KW_SOURCE_LABELS / KW_DEFAULT_SOURCES，
 * 与前端 miniprogram/pages/subscribe/keyword/index/keyword-sources.js（单一真源，keyword 页从它派生 ALL_SOURCES）。
 * 任一处漏改都不报错 ⇒ 小程序里勾的来源和云端实际抓的来源对不上（静默缺内容）。
 *
 * 本次锁死：
 *   · 云端 KW_SOURCES（集合）== 前端 KW_SOURCES
 *   · 云端 KW_SOURCE_LABELS == 前端 KW_SOURCE_LABELS
 *   · 云端 KW_DEFAULT_SOURCES == 前端 KW_DEFAULT_SOURCES
 *   · KW_RELIABLE_FALLBACK 恒为 ['sina_news'] 且 ⊆ KW_SOURCES（兜底源不可漂移）
 *   · 前端 keyword 页确实从单一真源派生（不再内联第二份）
 *
 * 运行：node scripts/verify-keyword-sources.js   （退出码 0 = 全通过）
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const P = (...a) => path.join(ROOT, ...a)
const API = P('cloudfunctions', 'qq-bot-api', 'index.js')
const FE = P('miniprogram', 'pages', 'subscribe', 'keyword', 'index', 'keyword-sources.js')
const KW_JS = P('miniprogram', 'pages', 'subscribe', 'keyword', 'index', 'index.js')

const read = (p) => { const s = fs.readFileSync(p, 'utf8'); if (!s.trim()) throw new Error('空文件：' + p); return s }
const apiSrc = read(API)
const feSrc = read(KW_JS)

let pass = 0, fail = 0
function check (label, cond, detail) {
  if (cond) { pass++; console.log('  ✅ ' + label) }
  else { fail++; console.log('  ❌ ' + label + (detail ? '  → ' + detail : '')) }
}
function section (t) { console.log('\n' + t) }

// 去注释（免得注释里的 'sina_news' 干扰提取）
function stripComments (src) {
  let out = '', i = 0
  while (i < src.length) {
    const c = src[i], d = src[i + 1]
    if (c === '\\' && d) { out += c + d; i += 2; continue }
    if (c === '"' || c === "'" || c === '`') {
      const q = c; out += c; i++
      while (i < src.length) {
        const x = src[i]
        if (x === '\\') { out += x + (src[i + 1] || ''); i += 2; continue }
        out += x; i++
        if (x === q) break
      }
      continue
    }
    if (c === '/' && d === '/') { while (i < src.length && src[i] !== '\n') i++; continue }
    if (c === '/' && d === '*') { i += 2; while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++; i += 2; continue }
    out += c; i++
  }
  return out
}
// 提取 `const X = [...]` / `{...}` 整段并求值
function extractConst (src, name) {
  const re = new RegExp('const\\s+' + name + '\\s*=\\s*')
  const m = re.exec(src)
  if (!m) return ''
  let i = src.indexOf('=', m.index) + 1
  while (i < src.length && /\s/.test(src[i])) i++
  const ch = src[i]
  if (ch !== '[' && ch !== '{') return ''
  const close = ch === '[' ? ']' : '}'
  let depth = 0, inStr = null, esc = false
  for (; i < src.length; i++) {
    const c = src[i]
    if (inStr) {
      if (esc) { esc = false; continue }
      if (c === '\\') { esc = true; continue }
      if (c === inStr) inStr = null
      continue
    }
    if (c === '"' || c === "'" || c === '`') { inStr = c; continue }
    if (c === '[' || c === '{') depth++
    else if (c === ']' || c === '}') { depth--; if (depth === 0 && c === close) return src.slice(m.index, i + 1) }
  }
  return ''
}
function evalConst (src, name) {
  const seg = extractConst(src, name)
  if (!seg) return undefined
  try { return vm.runInNewContext(seg + '; ' + name) } catch (e) { return undefined }
}

section('=== 单一真源：云端 ↔ 前端 keyword-sources.js ===')
const apiCode = stripComments(apiSrc)
const cloudSources = evalConst(apiCode, 'KW_SOURCES')
const cloudLabels = evalConst(apiCode, 'KW_SOURCE_LABELS')
const cloudDefault = evalConst(apiCode, 'KW_DEFAULT_SOURCES')
const cloudFallback = evalConst(apiCode, 'KW_RELIABLE_FALLBACK')

let feMod
try { feMod = require(FE) } catch (e) { feMod = null }
check('前端 keyword-sources.js 可加载', !!feMod, '')
const feSources = feMod && feMod.KW_SOURCES
const feLabels = feMod && feMod.KW_SOURCE_LABELS
const feDefault = feMod && feMod.KW_DEFAULT_SOURCES

const setEq = (a, b) => Array.isArray(a) && Array.isArray(b) &&
  a.length === b.length && a.every(x => b.indexOf(x) >= 0)

check('A1 云端 KW_SOURCES 取到', Array.isArray(cloudSources) && cloudSources.length >= 2, JSON.stringify(cloudSources))
check('A2 前端 KW_SOURCES 取到', Array.isArray(feSources) && feSources.length >= 2, JSON.stringify(feSources))
check('A3 🔒 云端 KW_SOURCES == 前端 KW_SOURCES（集合）', setEq(cloudSources, feSources),
  'cloud=' + JSON.stringify(cloudSources) + ' fe=' + JSON.stringify(feSources))
check('A4 🔒 云端 KW_SOURCE_LABELS == 前端 KW_SOURCE_LABELS',
  JSON.stringify(cloudLabels) === JSON.stringify(feLabels),
  'cloud=' + JSON.stringify(cloudLabels) + ' fe=' + JSON.stringify(feLabels))
check('A5 🔒 云端 KW_DEFAULT_SOURCES == 前端 KW_DEFAULT_SOURCES',
  JSON.stringify(cloudDefault) === JSON.stringify(feDefault),
  'cloud=' + JSON.stringify(cloudDefault) + ' fe=' + JSON.stringify(feDefault))
check('A6 label 键集合 == 源集合',
  cloudLabels && cloudSources && setEq(Object.keys(cloudLabels).sort(), cloudSources.slice().sort()),
  'keys=' + JSON.stringify(cloudLabels && Object.keys(cloudLabels)))
check('A7 KW_DEFAULT_SOURCES ⊆ KW_SOURCES',
  Array.isArray(cloudDefault) && cloudDefault.every(s => cloudSources.indexOf(s) >= 0),
  JSON.stringify(cloudDefault))
check('A8 🔒 KW_RELIABLE_FALLBACK 恒为 ["sina_news"] 且 ⊆ KW_SOURCES',
  Array.isArray(cloudFallback) && cloudFallback.length === 1 && cloudFallback[0] === 'sina_news' &&
  cloudSources.indexOf('sina_news') >= 0,
  JSON.stringify(cloudFallback))

section('=== 前端 keyword 页确实从单一真源派生（不再内联第二份）===')
check('B1 页面 import 单一真源 keyword-sources.js',
  /require\(\s*['"]\.\/keyword-sources\.js['"]\s*\)/.test(feSrc))
check('B2 🚫 页面不再内联完整来源数组（避免两处漂移）',
  !/const\s+ALL_SOURCES\s*=\s*\[\s*\{\s*key:\s*'sina_news'/.test(feSrc))
check('B3 页面用 KW_SOURCES 派生 allSources（[{key,label}]）',
  /KW_SOURCES\.map\(\s*k\s*=>\s*\(\{\s*key:\s*k/.test(feSrc))

console.log('\n' + '─'.repeat(52))
console.log('共 ' + (pass + fail) + ' 条断言，失败 ' + fail + ' 条')
if (fail === 0) console.log('✅ 全部 ' + pass + ' 项通过')
process.exit(fail === 0 ? 0 : 1)
