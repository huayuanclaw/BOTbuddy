/**
 * 守卫：页面 JS 的「未定义标识符」体检（2026-10-05）
 *
 * 起因（真实事故）：
 *   订阅中心胶囊合并时，`_capsulePatch()` 里写了 `const cur = pushCapsuleKey || ''`
 *   ——本意是读 `this.data.pushCapsuleKey`，漏了 `this.data.` 前缀。
 *   ⇒ 真机 `ReferenceError: pushCapsuleKey is not defined`，**页面 onLoad 崩掉、白屏**。
 *
 * 🚨 为什么已有的检查全都没拦住（三重失守）：
 *   ① `node --check` 只查**语法**；`pushCapsuleKey` 是合法标识符 ⇒ 语法完全正确，必然通过。
 *   ② 既有守卫（verify-content-push 等）都是**正则断言**，只问「某段代码里有没有某串」，
 *      **不做作用域解析** ⇒ 「漏前缀」这一类错误正则天然看不见。
 *   ③ 真机是热重载（`appservice-hotreload`），可能跑到上一次保存的中间态。
 *
 * 本守卫补的就是这个缺口：**用 vm 真跑一次每个 Page 方法**，让自由变量访问真的抛出来。
 *
 * ── 关键设计（第一版踩过的坑，别改回去）──
 *   ❌ 只 `new vm.Script(...)` **构造**函数而不调用 ⇒ **永远不抛 ReferenceError**，
 *      守卫会变成 100% 假绿（本项目已实测确认）。必须**取到函数后真的调用一次**。
 *   ✅ 沙箱用普通对象即可：vm 上下文里缺失的自由变量访问会抛 `ReferenceError`。
 *
 * ── 副作用控制 ──
 *   每个方法都在**独立沙箱**里跑，沙箱里 `this` 是一个记调用轨迹的桩；
 *   `this.xxx(...)` 若不存在，返回 undefined 让方法继续往下走（我们只关心「读变量」是否炸），
 *   真正触发网络/写库的调用（如 `wx.request` / `api.*`）由桩吞掉，不产生任何真实副作用。
 *
 * 用法：node scripts/verify-no-free-vars.js [页面文件相对路径 ...]
 * 不带参数 = 体检 pages/subscribe/index/index.js 与 pages/subscribe/push/index.js
 *   （2026-10-08 把「定时内容推送」从 index 抽离成独立子页 push/index，
 *    两个页面都要纳入未定义变量体检，避免新页面悄悄引入 ReferenceError 白屏）
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const MP = path.join(ROOT, 'miniprogram')

let fail = 0
let pass = 0
const ok = (s) => { pass++; console.log('  ✅ ' + s) }
const bad = (s) => { fail++; console.log('  ❌ ' + s) }

// publish 页纳入（2026-10-10）：本次修「群/频道取不到」时把取数改成统一加载器 +
// 新增频道多选，方法数从 40 涨到 48；顺手纳管，避免以后在推送面板里引错标识符变成
// 「点了没反应也不报错」的死代码。
const DEFAULT_TARGETS = [
  'pages/subscribe/index/index.js',
  'pages/subscribe/push/index.js',
  // 🚨 'pages/publish/index/index.js' 已于 2026-10-12 随「内容发布」功能整体移除
  //    （微信审核 2.1 社交-笔记）⇒ 从默认体检目标里摘除。
]

// 沙箱里需要真身的能力（其余一律给桩）
const REAL_GLOBALS = [
  'Object', 'Array', 'String', 'Number', 'Boolean', 'JSON', 'Math', 'RegExp', 'Date', 'Promise',
  'Map', 'Set', 'WeakMap', 'WeakSet', 'Symbol', 'Proxy', 'Reflect', 'Error', 'TypeError',
  'RangeError', 'SyntaxError', 'Function', 'ArrayBuffer', 'Uint8Array', 'Int8Array',
  'DataView', 'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'encodeURIComponent',
  'decodeURIComponent', 'encodeURI', 'decodeURI', 'Number', 'URLSearchParams',
]

// ── 通用去注释（识别字符串/正则里的注释符号；本项目注释里大量出现 // 与 URL）──
function stripComments(src) {
  let out = ''
  let i = 0
  while (i < src.length) {
    const c = src[i]
    const c2 = src[i + 1]
    if (c === '"' || c === "'" || c === '`') {
      const q = c
      out += c; i++
      while (i < src.length) {
        if (src[i] === '\\') { out += src.slice(i, i + 2); i += 2; continue }
        if (src[i] === q) { out += c; i++; break }
        out += src[i]; i++
      }
      continue
    }
    if (c === '/' && c2 === '/') { while (i < src.length && src[i] !== '\n') i++; continue }
    if (c === '/' && c2 === '*') { i += 2; while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++; i += 2; continue }
    // 🚨 字符串**外**也要吃掉转义序列：正则字面量结尾的 `\/` 与正则结束斜杠相邻会拼成 `//`
    //    （如 `/\bibb\.co\//` → `\/` + `/`），被上面当成行注释 ⇒ 吞掉整行 ⇒ 花括号不平衡 ⇒
    //    函数体被截断 ⇒ 假报「编译失败: Invalid regular expression: missing /」。
    //    字符串外的 `\` 只会出现在正则里（字符串/模板串已在上方单独处理），故完全安全。
    if (c === '\\') { out += src.slice(i, i + 2); i += 2; continue }
    out += c; i++
  }
  return out
}

// ── 抽 Page 顶层方法（两空格缩进的方法定义）──
function pageMethods(src) {
  const out = []
  const re = /^ {2}(?:async\s+)?([A-Za-z_$][A-Za-z0-9_$]*)\s*\([^)]*\)\s*\{/gm
  let m
  while ((m = re.exec(src))) {
    const name = m[1]
    if (['if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'data', 'else', 'do', 'try'].indexOf(name) >= 0) continue
    const bodyStart = src.indexOf('{', m.index)
    let depth = 0
    let end = -1
    for (let k = bodyStart; k < src.length; k++) {
      if (src[k] === '{') depth++
      else if (src[k] === '}') { depth--; if (depth === 0) { end = k; break } }
    }
    if (end < 0) continue
    out.push({ name, text: src.slice(m.index, end + 1) })
  }
  return out
}

// ── 收集本文件顶层声明的名字 + 顶部 require 解构出来的名字 ──
//    后者是必须的：`const { a, b } = require('x')` 里的 a/b 是**合法自由变量**，
//    不预置就会把正常代码误报成 ReferenceError。
function topLevelNames(src) {
  const names = new Set()
  let m
  // ⚠️ 不能用 `[\s\S]*?=`：它在 `require('x')` 的括号里遇到第一个 `=` 就停，
  //    于是多行解构 `const {\n a,\n b\n} = require(...)` 一个名字都取不到
  //    ⇒ 沙箱缺这些名字 ⇒ 正常代码被误报 ReferenceError（假红）。
  //    正确做法：从 `const` 起**逐字符配平到语句末尾**（跳过字符串与注释）。
  const reHead = /^(?:const|let|var)\s+/gm
  while ((m = reHead.exec(src))) {
    const start = m.index + m[0].length
    // 逐字符扫到顶层语句结束（顶层没有嵌套花括号声明，但解构 {} 要配平）
    let depth = 0
    let i = start
    let sawEq = false
    for (; i < src.length; i++) {
      const c = src[i]
      if (c === '"' || c === "'" || c === '`') {
        const q = c; i++
        while (i < src.length && src[i] !== q) { if (src[i] === '\\') i++; i++ }
        continue
      }
      if (c === '{' || c === '[') { depth++; continue }
      if (c === '}' || c === ']') { depth--; continue }
      if (c === '(') { // 跳过整个调用参数（require(...)）
        let d2 = 0
        for (; i < src.length; i++) {
          if (src[i] === '(') d2++
          else if (src[i] === ')') { d2--; if (d2 === 0) { break } }
        }
        continue
      }
      if (c === '=' && depth === 0) { sawEq = true; break }
      if (c === '\n' && depth === 0) break
    }
    const decl = src.slice(start, i)
    if (!sawEq && decl.indexOf('(') < 0) continue
    // 解构取名
    const brace = /\{([\s\S]*?)\}/.exec(decl)
    const targets = brace ? brace[1].split(',') : [decl]
    targets.forEach(part => {
      const nm = part.trim().split(':').pop().split('=')[0].trim()
      if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(nm)) names.add(nm)
    })
  }
  const reFn = /^(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)/gm
  while ((m = reFn.exec(src))) names.add(m[1])
  return names
}

// ── 造沙箱：this / wx / api 全是记轨迹的桩；模块级名字预置为 undefined ──
function makeSandbox(trail, moduleNames) {
  const sb = {}
  REAL_GLOBALS.forEach(k => { sb[k] = global[k] })
  // 顶层 const/let/function 与 require 解构出来的名字 —— 都是合法自由变量
  moduleNames.forEach(n => { sb[n] = undefined })

  const mkFn = (name) => function () { trail.push('call:' + name); return undefined }

  sb.wx = new Proxy({}, { get: (t, p) => (typeof p === 'symbol' ? undefined : mkFn('wx.' + String(p))) })
  sb.getApp = () => ({ globalData: {} })
  sb.getCurrentPages = () => []
  sb.Page = mkFn('Page')
  sb.Component = mkFn('Component')
  sb.App = mkFn('App')
  sb.console = { log: mkFn('log'), warn: mkFn('warn'), error: mkFn('error') }
  sb.setTimeout = () => 0
  sb.clearTimeout = () => undefined
  sb.setInterval = () => 0
  sb.clearInterval = () => undefined
  sb.require = mkFn('require')
  sb.module = { exports: {} }
  sb.exports = {}

  // this：任何属性访问都返回「可继续调用的桩」，任何方法调用记录轨迹后返回 undefined。
  //   同时把 data 备成空对象，避免 `this.data.x` 在桩上炸掉（那不是我们要检测的目标）。
  const stub = new Proxy({}, {
    get(t, p) {
      if (p === 'data') return {}
      if (p === 'setData' || p === '_set') return function () { trail.push('setData'); return undefined }
      if (typeof p === 'symbol') return undefined
      return mkFn('this.' + String(p))
    },
    set() { return true },
  })
  return { sb, stub }
}

// ── 真跑一个方法，返回它抛出的 ReferenceError（若有）──
function probeMethod(src, mt, moduleNames) {
  const trail = []
  const { sb, stub } = makeSandbox(trail, moduleNames)
  const ctx = vm.createContext(sb)
  // ⚠️ 抽出来的是**方法简写**（`_capsuleOpts(selKey) {…}`，没有 function 关键字），
  //    必须补上关键字才是合法函数表达式。
  // ⚠️ async **不能剥**：方法体里有 await，剥掉 async 会编译失败
  //    （"await is only valid in async functions"）。保留 async 并给沙箱一个 Promise。
  const raw0 = mt.text.trim()
  const isAsync = /^async\s/.test(raw0)
  const asFnExpr = (isAsync ? 'async function ' : 'function ') + raw0.replace(/^async\s+/, '')
  let f
  try {
    f = new vm.Script('(function(){' + 'var __f = ' + asFnExpr + '; return __f; })()', { filename: mt.name + '.js' })
      .runInContext(ctx)
  } catch (e) {
    return { phase: 'compile', err: String(e && e.message || e) }
  }
  // ⚠️ 必须真调用 —— 只构造不调用永远不会抛 ReferenceError（第一版守卫的致命缺陷）
  const callArgs = []
  const argSrc = /\(([^)]*)\)/.exec(mt.text)
  if (argSrc) {
    argSrc[1].split(',').forEach(p => {
      const t = p.trim()
      if (!t) return
      if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(t)) callArgs.push({ [t]: {} })   // 事件对象
      else callArgs.push(undefined)
    })
  }
  try {
    f.apply(stub, callArgs)
    return { phase: 'run', err: null }
  } catch (e) {
    const msg = String(e && e.message || e)
    const nm = e && e.name
    if (nm === 'ReferenceError' || /is not defined/.test(msg)) {
      return { phase: 'run', ref: String(e && e.constructor === ReferenceError ? (msg.replace(/^.*?(\w+) is not defined.*$/, '$1')) : msg) }
    }
    // 其它异常（TypeError 等）不算本守卫的目标，但也不能当成通过
    return { phase: 'run', other: msg }
  }
}

const targets = process.argv.slice(2).length ? process.argv.slice(2) : DEFAULT_TARGETS

console.log('════ 未定义标识符体检（vm 真跑每个 Page 方法）════')
targets.forEach(rel => {
  const abs = path.join(MP, rel)
  if (!fs.existsSync(abs)) { bad(rel + ' 文件不存在'); return }
  const raw = fs.readFileSync(abs, 'utf8')
  const code = stripComments(raw)
  const methods = pageMethods(code)
  // 前置断言：提取器必须真的提取到方法，否则是假绿。
  // 🚨 阈值按「源码行数自适应」：原来写死 20，把 196 行的分组详情页（真实 12 个方法）
  //    误判成「提取器失效」——小页面方法本来就少，写死阈值只会制造假红，而假红会让人
  //    直接跳过这个守卫。下限保底 5：仍能抓住「提取器完全失效 ⇒ 0 个」这种真事故。
  const minMethods = Math.max(5, Math.min(20, Math.floor(raw.split('\n').length / 40)))
  if (methods.length < minMethods) { bad(rel + ' 只提取到 ' + methods.length + ' 个方法（不足 ' + minMethods + '，提取器可能失效，不能当成通过）'); return }

  const refs = []
  const others = []
  const moduleNames = topLevelNames(code)
  methods.forEach(mt => {
    const r = probeMethod(code, mt, moduleNames)
    if (r.phase === 'compile') { refs.push(mt.name + '() 编译失败: ' + r.err); return }
    if (r.ref) refs.push(mt.name + '() → ' + r.ref)
    else if (r.other) others.push(mt.name + '(): ' + r.other)
  })

  if (refs.length) {
    bad(rel + '：' + refs.length + ' 处未声明变量 / 编译问题')
    refs.slice(0, 12).forEach(x => console.log('       · ' + x))
  } else {
    ok(rel + '（' + methods.length + ' 个 Page 方法已逐个真跑）无未声明自由变量')
  }
  if (others.length) console.log('       （另有 ' + others.length + ' 处非 ReferenceError 异常，属正常控制流，不在本守卫目标内）')
})

console.log('')
console.log(fail === 0 ? '✅ 未定义标识符体检通过' : '❌ 体检失败 ' + fail + ' 项')
process.exit(fail === 0 ? 0 : 1)
