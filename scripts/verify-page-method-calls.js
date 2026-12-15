#!/usr/bin/env node
/**
 * verify-page-method-calls.js — 「this.xxx() 被调用但页面无此方法」守卫
 *
 * 事故背景（2026-10-18）：huahua profile.js quickLogin() 的 Promise.all 里
 * 调 this.loadNotifications()（复数拼写），而正确定义是三处都在用的
 * this.loadNotification()（单数，系统公告加载）⇒ 登录成功后 Promise.all
 * 整体 reject，被 catch 吞成「登录失败，请重试」——**假失败**：
 * openid 已拿到、setData 已做、toast「登录成功」已显示，用户却看到失败。
 * 这类错误 node --check 抓不到（语法合法）、编译期也不报，只在真机运行炸。
 *
 * 检查逻辑：
 *   ① vm 真实执行页面文件——miniprogram 内的 require 依赖**递归走同一 vm**
 *      （否则 aiService.js 等被依赖文件在真实 Node 全局里跑，getApp/wx 全缺），
 *      wx 用递归 chainable Proxy（wx.cloud.database() 任意深链路均可走）
 *   ② 捕获 Page(...) 实参对象 ⇒ Object.keys 得全部方法（含 ThemeMixin.apply
 *      注入的 refreshTheme/updateThemeCSSVariables/applyNavigationBarColor）
 *   ③ 正则提取源码中所有 this.xxx( 调用
 *   ④ 白名单（setData/生命周期）或「调用行/前一行有 typeof this.xxx === 'function'」
 *      防御式守卫的，豁免（子包无原生 tabBar 时 getTabBar 靠此模式保命）
 *   ⑤ 其余「调用但方法表里没有」即红
 *
 * 目标过滤：页面 = 目录名与文件名一致（pages/foo/foo.js 或 pages/foo/index/index.js）
 * 且非 ESM（小程序不支持 ESM，import/export 顶层的文件不是页面）
 *
 * 自证项：
 *   A. 必须至少扫到 N 个页面且全部加载成功（walk/vm 链路失效即红）
 *   B. 必须至少提取到 1 个 mixin 注入方法（mixin 注入链路失效即红）
 *   C. 变异注入（Mutation Test）：M1 单数改复数（复现本事故）、
 *      M2 注入全新不存在方法——任一未被抓住 ⇒ 恒绿陷阱，自证项先红
 *
 * 用法：node scripts/verify-page-method-calls.js [--all]
 *   默认扫 huahua 子包页面；--all 扫全仓页面（可能有历史存量，红项需逐条判断）
 */
'use strict';

const fs = require('fs')
const path = require('path')
const vm = require('vm')

const MINI_ROOT = path.resolve(__dirname, '..', 'miniprogram')

// ── 白名单：微信 Page 原型方法 + 生命周期 ──
const BUILTIN = new Set([
  'setData', 'selectComponent', 'createSelectorQuery', 'createIntersectionObserver',
  'getOpenerEventChannel', 'onLoad', 'onShow', 'onReady', 'onHide', 'onUnload',
  'onPullDownRefresh', 'onReachBottom', 'onPageScroll', 'onResize',
  'onTabItemTap', 'onAddToFavorites', 'onSaveExitState',
  'onShareAppMessage', 'onShareTimeline', 'onUpload'
])

/** 递归 chainable Proxy：wx.cloud.database().collection().where()... 任意深均可走 */
function makeChainable() {
  const fn = function () { return makeChainable() }
  return new Proxy(fn, {
    get: (t, prop) => {
      if (prop === 'then') return undefined // 防被当 thenable 挂起
      if (prop === Symbol.toPrimitive) return () => ''
      return makeChainable()
    },
    apply: () => makeChainable()
  })
}

/** 防御式调用豁免：调用行或前一行出现 typeof this.xxx 且伴随 'function' 比较 */
function hasTypeofGuard(curLine, prevLine, method) {
  for (const line of [curLine, prevLine]) {
    if (line.includes(`typeof this.${method}`) && /===?\s*'function'/.test(line)) return true
  }
  return false
}

function walk(dir, out = []) {
  let entries
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch (e) { return out }
  for (const e of entries) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) {
      if (e.name === 'node_modules' || e.name === '.git' || e.name === 'miniprogram_npm') continue
      walk(p, out)
    } else if (e.name.endsWith('.js')) {
      out.push(p)
    }
  }
  return out
}

/** 页面判定：目录名与文件名一致（pages/foo/foo.js 或 pages/foo/index/index.js） */
function isPageFile(file) {
  const base = path.basename(file, '.js')
  const dir = path.basename(path.dirname(file))
  return dir === base || dir === 'index'
}

/** ESM 判定：顶层 import/export（小程序页面不会是 ESM，出现即非页面） */
function isEsm(src) {
  return /^\s*import[\s{('"*]|^\s*export[\s{*d]|export\s+default/m.test(src)
}

/**
 * 构造按 filename 解析的 require：miniprogram 内依赖递归走同一 vm
 * （保证 getApp/wx/Page 可见），外部依赖走 Node 原生 require。
 * ⚠️ 不能依赖 this.__filename——vm 里普通函数 this 是全局对象，拿不到模块路径，
 * 必须以闭包绑定的 filename 为解析基准（曾退化成 process.cwd() 导致全灭）。
 */
function makeRequire(sandbox, filename, moduleCache) {
  return function sandboxRequire(id) {
    const nodeRequire = require('module').createRequire(filename)
    let resolved
    try { resolved = nodeRequire.resolve(id) } catch (e) { return nodeRequire(id) }
    if (!resolved.startsWith(MINI_ROOT)) return nodeRequire(id)
    if (moduleCache.has(resolved)) return moduleCache.get(resolved).exports
    const src = fs.readFileSync(resolved, 'utf8')
    // ESM 依赖（export 语法，微信构建期转译、vm script 模式跑不了）：
    // stub 成 chainable proxy——这些模块是工具函数/配置，不承载页面 this.xxx
    // 方法定义，stub 化不影响「调用-定义」匹配的完整性
    if (/^\s*export[\s{*d]|export\s+default/m.test(src)) {
      const esmStub = { __esmStub: true }
      moduleCache.set(resolved, { exports: esmStub })
      return esmStub
    }
    const moduleObj = { exports: {} }
    moduleCache.set(resolved, moduleObj) // 先占位，支持循环依赖
    const sub = Object.assign({}, sandbox, {
      module: moduleObj,
      exports: moduleObj.exports,
      __filename: resolved,
      __dirname: path.dirname(resolved)
    })
    sub.require = makeRequire(sub, resolved, moduleCache)
    try {
      vm.runInNewContext(src, sub, { filename: resolved })
    } catch (e) {
      moduleCache.delete(resolved)
      throw new Error(`依赖 ${path.relative(MINI_ROOT, resolved)} 执行失败: ${e.message}`)
    }
    moduleObj.exports = sub.module.exports
    return moduleObj.exports
  }
}

/** vm 真实执行页面文件，返回 Page() 实参对象（含 mixin 注入方法） */
function loadPageMethods(file, moduleCache = new Map()) {
  let captured = null
  const sandbox = {
    Page: (opts) => { captured = opts },
    Component: (opts) => { captured = opts },
    getApp: () => ({
      globalData: { cloudInitialized: true, openid: '', userInfo: null, themeModeClass: '' },
      getClientId: () => ''
    }),
    wx: makeChainable(),
    console: { log: () => {}, info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
    setTimeout, clearTimeout, setInterval, clearInterval,
    Promise, Date, Math, JSON, Object, Array, String, Number, Boolean, RegExp, Error
  }
  sandbox.require = makeRequire(sandbox, file, moduleCache)
  try {
    vm.runInNewContext(fs.readFileSync(file, 'utf8'), sandbox, { filename: file })
  } catch (e) {
    throw new Error(`vm 执行失败: ${e.message}`)
  }
  if (!captured) throw new Error('未捕获到 Page()/Component() 实参')
  return captured
}

/** 提取所有 this.xxx( 调用（含行号） */
function extractCalls(src) {
  const calls = []
  const lines = src.split(/\r\n|\n/)
  const re = /(^|[^.\w$])this\.([A-Za-z_$][\w$]*)\s*\(/g
  lines.forEach((line, i) => {
    re.lastIndex = 0
    let m
    while ((m = re.exec(line))) {
      calls.push({ method: m[2], line: i + 1, text: line.trim(), prev: i > 0 ? lines[i - 1].trim() : '' })
    }
  })
  return calls
}

function relOf(p) { return path.relative(MINI_ROOT, p).replace(/\\/g, '/') }

// ── 目标收集（页面判定 + ESM 排除） ──
const scanAll = process.argv.includes('--all')
const roots = scanAll
  ? [path.join(MINI_ROOT, 'pages'), path.join(MINI_ROOT, 'subpackages')]
  : [path.join(MINI_ROOT, 'subpackages', 'huahua', 'pages'), path.join(MINI_ROOT, 'subpackages', 'huahua', 'user')]
const candidates = []
for (const r of roots) candidates.push(...walk(r))
const targets = []
const skipped = []
for (const f of candidates) {
  const src = fs.readFileSync(f, 'utf8')
  if (isEsm(src)) { skipped.push(`${relOf(f)} (ESM)`); continue }
  if (!/\bPage\s*\(|\bComponent\s*\(/.test(src)) { skipped.push(`${relOf(f)} (无Page/Component)`); continue }
  if (!isPageFile(f)) { skipped.push(`${relOf(f)} (非页面命名)`); continue }
  targets.push(f)
}

const errors = []
let pageCount = 0
let mixinMethodHits = 0
const sharedModuleCache = new Map() // 跨页共享依赖 cache（utils 无状态，仅提方法名）

const MIXIN_METHODS = ['refreshTheme', 'updateThemeCSSVariables', 'applyNavigationBarColor']

for (const file of targets) {
  let page
  try {
    page = loadPageMethods(file, sharedModuleCache)
  } catch (e) {
    errors.push(`[加载失败] ${relOf(file)}: ${e.message}`)
    continue
  }
  pageCount++
  const defined = new Set(Object.keys(page))
  for (const mm of MIXIN_METHODS) if (defined.has(mm)) mixinMethodHits++
  const src = fs.readFileSync(file, 'utf8')
  for (const c of extractCalls(src)) {
    if (BUILTIN.has(c.method)) continue
    if (hasTypeofGuard(c.text, c.prev, c.method)) continue
    if (!defined.has(c.method)) {
      errors.push(`[调用未定义] ${relOf(file)}:${c.line} this.${c.method}() — ${c.text.slice(0, 80)}`)
    }
  }
}

// ── 自证项 ──
if (targets.length === 0) errors.push('[自证A] 目标页面收集为 0，walk 路径/页面判定失效')
if (pageCount < targets.length) errors.push(`[自证A] ${targets.length - pageCount} 个页面加载失败，vm 链路不完整`)
if (mixinMethodHits === 0) errors.push('[自证B] 未提取到任何 ThemeMixin 注入方法，mixin 注入链路失效')
// 自证C：变异注入（Mutation Test）——两类变异都必须被抓住
{
  const real = path.join(MINI_ROOT, 'subpackages/huahua/pages/profile/profile.js')
  // 临时文件必须与 profile.js 同目录：页面内 require('../../utils/authHelper') 等
  // 相对路径以此文件目录解析，放 /tmp 会加载失败、伪装成「抓住」
  const tmp = path.join(path.dirname(real), '.verify-selfcheck-tmp.js')
  const src = fs.readFileSync(real, 'utf8')
  const mutants = []
  const m1 = src.replace('this.loadNotification()', 'this.loadNotifications()')
  if (m1 !== src) mutants.push({ name: 'M1-单数改复数(复现事故)', src: m1 })
  const m2 = src.replace('this.loadUserStats()', 'this.__no_such_method__()')
  if (m2 !== src) mutants.push({ name: 'M2-注入不存在方法', src: m2 })
  if (mutants.length < 2) {
    errors.push('[自证C] 变异注入基准失效：profile.js 中未找到替换锚点')
  } else {
    for (const mu of mutants) {
      fs.writeFileSync(tmp, mu.src)
      try {
        const page = loadPageMethods(tmp)
        const defined = new Set(Object.keys(page))
        const caught = extractCalls(mu.src).some(c => !BUILTIN.has(c.method) && !hasTypeofGuard(c.text, c.prev, c.method) && !defined.has(c.method))
        if (!caught) errors.push(`[自证C] 变异 ${mu.name} 未被抓住（恒绿陷阱）`)
      } catch (e) {
        // 变异体加载失败 ≠ 抓住：同目录下 require 应可解析，加载异常说明守卫链路有问题
        errors.push(`[自证C] 变异 ${mu.name} 加载异常（非「抓住」）: ${e.message}`)
      } finally {
        try { fs.unlinkSync(tmp) } catch (e) {}
      }
    }
  }
}

if (errors.length > 0) {
  console.error(`❌ verify-page-method-calls 失败（${errors.length} 项）:`)
  errors.forEach(e => console.error('   ' + e))
  console.error(`   扫描: ${pageCount}/${targets.length} 页 | mixin 方法命中: ${mixinMethodHits} | 跳过: ${skipped.length}`)
  process.exit(1)
}
console.log(`✅ verify-page-method-calls 通过（${scanAll ? '全仓' : 'huahua'} ${pageCount} 页，mixin 方法命中 ${mixinMethodHits}，无「调用未定义」）`)
process.exit(0)
