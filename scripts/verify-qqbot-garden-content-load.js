#!/usr/bin/env node
// verify-qqbot-garden-content-load.js
//
// 回归守卫：QQ 机器人两条云函数（qq-bot-api / qq-bot-webhook）在「冷启动加载」时，
// 其 garden_bridge.js 会在顶层调用 createGardenContent({ callGarden })，而该工厂
// 返回的对象必须包含 buildFallbackWeather（天气降级）。
//
// 历史事故（2026-10-18）：garden_content.js 中一段 JSDoc 注释 `/*` 漏写 `*/`，
// 把 `function buildFallbackWeather` 整段注释掉，导致模块顶层抛
// `ReferenceError: buildFallbackWeather is not defined` —— 整个云函数冷启动即崩
// （CloudBase 报 `145 code exit unexpected` / `FUNCTIONS_EXECUTE_FAIL`，duration=0）。
// 本守卫用与线上一致的加载路径复现该崩溃，确保不再回归。
//
// 通过判据：两个花园 bridge 都能成功 require，且 content.buildFallbackWeather 是函数。

const path = require('path')
const Module = require('module')
const ROOT = path.resolve(__dirname, '..')

// ── 桩件：避免依赖本地 node_modules（CloudBase 侧由 installDependency 安装）──
const fakeDb = () => {
  const o = {}
  const chain = () => o
  o.collection = chain
  o.where = chain
  o.limit = chain
  o.orderBy = chain
  o.field = chain
  o.skip = chain
  o.get = () => Promise.resolve({ data: [] })
  o.count = () => Promise.resolve({ total: 0 })
  o.add = () => Promise.resolve({ _id: 'x' })
  o.update = () => Promise.resolve({})
  o.remove = () => Promise.resolve({})
  o.doc = chain
  o.serverDate = () => ({})
  o.RegExp = () => ({})
  return o
}
const stubs = {
  'wx-server-sdk': {
    init() {},
    database() { return fakeDb() },
    callFunction() { return Promise.resolve({ result: {} }) },
    getWXContext() { return { OPENID: '', UNIONID: '', FROM_SERVICE: false } }
  },
  'nodemailer': { createTransport() { return { sendMail() { return Promise.resolve({}) } } } },
  'tweetnacl': {}
}

const origRequire = Module.prototype.require
Module.prototype.require = function (id) {
  if (Object.prototype.hasOwnProperty.call(stubs, id)) return stubs[id]
  return origRequire.apply(this, arguments)
}

let failed = 0
const targets = ['qq-bot-api', 'qq-bot-webhook']
for (const fn of targets) {
  // 1) 生产冷启动路径：require garden_bridge.js 会在顶层执行
  //    `const content = createGardenContent({ callGarden })`。若 buildFallbackWeather
  //    被注释掉，这里会直接抛 ReferenceError，走 catch。
  const bridgePath = path.join(ROOT, 'cloudfunctions', fn, 'garden_bridge.js')
  try {
    require(bridgePath)
    console.log('[PASS] ' + fn + ': garden_bridge 冷启动加载无异常')
  } catch (e) {
    console.error('[FAIL] ' + fn + ': garden_bridge 加载崩溃 ->', (e && e.message) || e)
    failed++
    continue
  }
  // 2) 显式校验工厂产物含 buildFallbackWeather（双保险）
  try {
    const gcPath = path.join(ROOT, 'cloudfunctions', fn, 'garden_content.js')
    const createGardenContent = require(gcPath)
    const content = createGardenContent({ callGarden() {} })
    if (typeof content.buildFallbackWeather !== 'function') {
      console.error('[FAIL] ' + fn + ': createGardenContent 产物缺少 buildFallbackWeather')
      failed++
    } else {
      console.log('[PASS] ' + fn + ': createGardenContent 产物含 buildFallbackWeather')
    }
  } catch (e) {
    console.error('[FAIL] ' + fn + ': 调用 createGardenContent 异常 ->', (e && e.message) || e)
    failed++
  }
}

// 直接校验两个 garden_content.js 里 buildFallbackWeather 未被注释掉（文本级兜底）
const fs = require('fs')
for (const fn of targets) {
  const gc = path.join(ROOT, 'cloudfunctions', fn, 'garden_content.js')
  const src = fs.readFileSync(gc, 'utf8')
  const m = src.match(/function\s+buildFallbackWeather\s*\(/g)
  if (!m || m.length === 0) {
    console.error('[FAIL] ' + fn + ': garden_content.js 中未找到 buildFallbackWeather 定义（疑似被注释）')
    failed++
  } else {
    console.log('[PASS] ' + fn + ': 文本级确认 buildFallbackWeather 已定义 (x' + m.length + ')')
  }
}

if (failed > 0) {
  console.error('\n❌ verify-qqbot-garden-content-load 失败：' + failed + ' 项')
  process.exit(1)
}
console.log('\n✅ verify-qqbot-garden-content-load 全部通过')
