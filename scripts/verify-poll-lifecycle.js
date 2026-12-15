#!/usr/bin/env node
/**
 * verify-poll-lifecycle.js
 * ─────────────────────────────────────────────────────────────────────────────
 * 锁死：**凡是会打网络的轮询（setInterval）页面，必须有 onHide 停表**。
 *
 * 报障原文（2026-10-23，真机）：
 *   cloud.callFunction:fail errCode: -501003 exceed request limit
 *   at auth/session_check —— 连登录都进不去。
 * 实测根因（CloudBase 控制面数据，MCP queryEnv 取的）：
 *   ① 环境是**个人版**（baas_personal），额度 = InvokeNum 20 万次/月 + 资源点 4 万/月，
 *      且 `EnableOverrun: false`（不允许超额）⇒ 一旦触顶，全环境请求直接被拒。
 *   ② 本周期实际消耗：网关调用 533,840 次、云函数调用 119,779 次、
 *      FLEXDB 读 1,056,344 次（读请求一项就吃掉 76% 的资源点）。
 *   ③ 两大固定消耗源：
 *      · pages/dashboard/dashboard.js 每 10 秒拉一次 dashboard/overview
 *      · pages/dashboard/index/index.js 每 30 秒拉一次 realtime
 *      · pages/logs/logs.js 每 10 秒拉一次 log/recent
 *      三者**都只在 onUnload 清定时器、没有 onHide** ⇒ 用户切到别的页面时页面并不销毁，
 *      定时器继续跑，一天 8,640 次 × N 天，把额度烧穿。
 *
 * 判据（两层，缺一层会漏）：
 *   ① 直接网络轮询：setInterval 的参数区里直接出现 `api.call(` / `req.call(` / `API.xxx`
 *   ② 间接网络轮询：参数区里调用 `this.someMethod(`，而 someMethod 的函数体内有网络调用
 * 命中后要求该文件同时具备：
 *   · `onHide()`（页面退后台的钩子）
 *   · onHide 体内含 `clearInterval` 或调用 `_stop...`（真的把表停掉）
 *
 * 豁免：文件任意位置写 `poll-exempt` 注释可跳过（用于确认为纯本地动画的场景），
 *      但守卫会把它打印出来，避免悄悄豁免。
 */
'use strict'

const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const MP = path.join(ROOT, 'miniprogram')

let pass = 0
const fails = []
function ok(cond, name) {
  if (cond) { pass++; console.log('  ✅ ' + name) }
  else { fails.push(name); console.log('  ❌ ' + name) }
}

/** 扫 .js（跳过 node_modules / miniprogram_npm / lib 数据文件） */
function walkJs(dir, out) {
  let ents = []
  try { ents = fs.readdirSync(dir, { withFileTypes: true }) } catch (e) { return out }
  for (const f of ents) {
    if (f.name === 'node_modules' || f.name === 'miniprogram_npm' || f.name === '.git') continue
    const p = path.join(dir, f.name)
    if (f.isDirectory()) walkJs(p, out)
    else if (f.name.endsWith('.js')) out.push(p)
  }
  return out
}

/** 从 `(` 位置起按括号配平取出参数区（不含外层括号） */
function takeArgs(src, openIdx) {
  let depth = 0
  for (let i = openIdx; i < src.length; i++) {
    const c = src[i]
    if (c === '(') depth++
    else if (c === ')') {
      depth--
      if (depth === 0) return src.slice(openIdx + 1, i)
    }
  }
  return ''
}

/** 取某个页面方法的函数体（先跨过参数表再找 `{`，避免被默认参数里的 `{}` 骗到） */
function fnBody(src, name) {
  const re = new RegExp('(?:^|\\n)\\s*(?:async\\s+)?' + name.replace(/[$]/g, '\\$') + '\\s*\\(', 'g')
  const m = re.exec(src)
  if (!m) return ''
  const open = src.indexOf('(', m.index)
  const close = src.indexOf(')', open)
  if (close < 0) return ''
  const bs = src.indexOf('{', close)
  if (bs < 0) return ''
  let depth = 0
  for (let i = bs; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') {
      depth--
      if (depth === 0) return src.slice(bs, i + 1)
    }
  }
  return ''
}

const NET_DIRECT = /(?:^|[^A-Za-z0-9_$])(?:api|req|request|API)\s*\.\s*call\s*\(/
const NET_ANY = /(?:^|[^A-Za-z0-9_$])(?:api|req|request)\s*\.\s*call\s*\(|\bAPI\s*\.\s*[A-Za-z_$]+\s*\./

const files = walkJs(MP, [])
ok(files.length > 100, '自证：扫描到足够多的 js 文件（' + files.length + ' 个）')

const pollPages = []
for (const f of files) {
  const src = fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n')
  if (src.indexOf('setInterval') < 0) continue
  if (src.indexOf('poll-exempt') >= 0) {
    console.log('  ⚠️ 已豁免（文件内标注 poll-exempt）: ' + path.relative(MP, f).replace(/\\/g, '/'))
    continue
  }
  const re = /setInterval\s*\(/g
  let m
  while ((m = re.exec(src)) !== null) {
    const region = takeArgs(src, m.index + m[0].length - 1)
    let networked = NET_DIRECT.test(region)
    if (!networked) {
      const calls = []
      const mre = /this\.([A-Za-z_$][\w$]*)\s*\(/g
      let cm
      while ((cm = mre.exec(region)) !== null) calls.push(cm[1])
      for (const name of calls) {
        const body = fnBody(src, name)
        if (body && NET_ANY.test(body)) { networked = true; break }
      }
    }
    if (networked) {
      pollPages.push({ file: f, src, key: region.replace(/\s+/g, ' ').slice(0, 60) })
      break
    }
  }
}

ok(pollPages.length >= 1, '自证：识别到网络轮询页面（' + pollPages.length + ' 个）')

for (const p of pollPages) {
  const rel = path.relative(MP, p.file).replace(/\\/g, '/')
  const hasHide = /(?:^|\n)\s*onHide\s*\(/.test(p.src)
  const hideBody = hasHide ? fnBody(p.src, 'onHide') : ''
  const stops = /clearInterval/.test(hideBody) || /_stop[A-Za-z_$]*\s*\(/.test(hideBody)
  ok(hasHide && stops, 'H onHide 停表: ' + rel)
  if (!hasHide || !stops) console.log('       ↳ 轮询体: ' + p.key)
}

console.log('\n──────────────────────────────────────────────────────')
if (!fails.length) {
  console.log('✅ verify-poll-lifecycle：' + pass + '/' + pass + ' 全部通过')
  process.exit(0)
} else {
  console.log('❌ verify-poll-lifecycle：' + fails.length + ' 项失败（通过 ' + pass + '）')
  fails.forEach(f => console.log('   · ' + f))
  process.exit(1)
}
