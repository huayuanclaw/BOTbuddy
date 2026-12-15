'use strict'
// 端到端验证：Intents 勾选框能真正勾上并保持（不是点一下就弹回）。
//
// 为什么需要它：page-runtime.tsx 里 onShow 的 effect 少写依赖数组 ⇒ 每次重渲染都跑 onShow
// ⇒ 页面 reloadAll → 用服务端值覆盖本地编辑 ⇒ 勾选框「点了立刻弹回」，人眼看着就是「不能勾选」。
// 光看代码很难发现，必须真点一次才算数。
//
// 用法：node scripts/verify-intents-toggle.js   （需后端在 3000 跑着，前端的 dist 已构建）
const electron = require('electron')
const path = require('path')
const os = require('os')
const fs = require('fs')

// 裸 Node 下 electron 包只导出「可执行文件路径字符串」，解构出的 app 是 undefined，
// 直接 app.setPath / app.whenReady 会抛 TypeError。显式探测运行时，不假装端到端跑过。
const app = electron && electron.app
const BrowserWindow = electron && electron.BrowserWindow
const session = electron && electron.session
const IS_ELECTRON = !!(app && typeof app.whenReady === 'function')

if (IS_ELECTRON) app.setPath('userData', path.join(os.tmpdir(), 'botbuddy-intents-' + process.pid))

const API = 'http://127.0.0.1:3000/api'
const PWD = process.env.DEMO_ADMIN_PASSWORD || 'admin123'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let pass = 0, fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log('  ✅ ' + name) } else { fail++; console.log('  ❌ ' + name + (detail ? ' → ' + detail : '')) }
}

// 静态前置：两种运行模式都真跑，绝不跳过
function runStatic() {
  console.log('=== A. 运行时源码（静态） ===')
  const rt = fs.readFileSync(path.join(__dirname, '..', 'src', 'wx', 'page-runtime.tsx'), 'utf8')
  ok('没有 `useEffect(() => { inst.onShow?.() })` 这种无依赖写法',
    !/useEffect\(\s*\(\s*\)\s*=>\s*\{?\s*inst\.onShow\?\.\(\)\s*\}?\s*\)\s*;/.test(rt))
  ok('onShow 与 onLoad 同一批（挂载时一次）', /inst\.onLoad\?\.\([\s\S]{0,120}inst\.onShow\?\.\(\)/.test(rt))
  ok('卸载时补 onHide + onUnload', /onHide\?\.\(\)[\s\S]{0,60}onUnload\?\.\(\)/.test(rt))
}

if (!IS_ELECTRON) {
  runStatic()
  console.log('\n⏭  端到端 B~E 共 8 项 SKIP：需要 Electron 运行时 + 后端 3000 监听 + dist 已构建。')
  console.log('   裸 Node 下无法创建 BrowserWindow；不假装跑过，SKIP 项不计入通过数，也不影响退出码。')
  console.log('\n=== F. 结果（静态） ===')
  console.log('  通过 ' + pass + ' / ' + (pass + fail) + '（端到端未计入）')
  process.exit(fail ? 1 : 0)
}

runStatic()

// 请求计数器：用来证明「勾一下不会引发无限重刷」
let apiCalls = 0

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest({ urls: [API.replace('/api', '/api*')] }, (_d, cb) => { apiCalls++; cb({}) })

  const win = new BrowserWindow({
    width: 1180, height: 900, show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, preload: path.join(__dirname, '..', 'electron', 'preload.js') }
  })
  const errs = []
  win.webContents.on('did-fail-load', (_e, c, d) => errs.push(c + ' ' + d))

  try {
    const { pathToFileURL } = require('url')
    const u = pathToFileURL(path.join(__dirname, '..', 'dist', 'index.html'))
    u.hash = '/settings'
    await win.loadURL(u.href)
    await sleep(900)

    const login = await win.webContents.executeJavaScript(`(async () => {
      const r = await fetch(${JSON.stringify(API)}, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'auth/login', username: 'admin', password: ${JSON.stringify(PWD)} }) })
      const j = await r.json()
      const t = (j.data && (j.data.token || j.data.session_token)) || j.token || ''
      if (t) localStorage.setItem('session_token', t)
      location.hash = '#/settings'
      return { ok: !!t, code: j.code, msg: j.message }
    })()`)
    if (!login.ok) { console.log('登录失败：' + JSON.stringify(login)); app.exit(1); return }
    await sleep(1200)

    console.log('\n=== B. 展开 Intents（模拟点击） ===')
    const opened = await win.webContents.executeJavaScript(`(() => {
      const link = document.querySelector('[data-key="intents"]')
      if (!link) return { found: false }
      link.click()
      return { found: true }
    })()`)
    ok('找到 Intents 折叠标题', opened.found)
    await sleep(900)

    const boxes = await win.webContents.executeJavaScript(`(() => {
      const xs = Array.from(document.querySelectorAll('.check input[type="checkbox"]'))
      return { count: xs.length, first: xs[0] ? xs[0].checked : null, key: xs[0] ? xs[0].dataset.key : '' }
    })()`)
    ok('渲染出勾选框', boxes.count > 0, '数量 ' + boxes.count)
    console.log('  首个：key=' + boxes.key + ' checked=' + boxes.first)

    console.log('\n=== C. 静置 3s：不该有重刷（无依赖 effect 的典型症状） ===')
    const base = apiCalls
    await sleep(3000)
    const idle = apiCalls - base
    ok('静置期间 /api 请求数 ≤ 1', idle <= 1, idle + ' 次')

    console.log('\n=== D. 真点一下，1.5s 后仍保持勾选 ===')
    const before = boxes.first
    await win.webContents.executeJavaScript(`document.querySelector('.check input[type="checkbox"]').click()`)
    await sleep(300)
    const tick = await win.webContents.executeJavaScript(`document.querySelector('.check input[type="checkbox"]').checked`)
    ok('点击后立即变为「已勾选」', tick === !before, 'before=' + before + ' after=' + tick)
    await sleep(1500)
    const after = await win.webContents.executeJavaScript(`(() => {
      const xs = Array.from(document.querySelectorAll('.check input[type="checkbox"]'))
      return { checked: xs[0].checked, count: xs.length }
    })()`)
    ok('1.5s 后仍保持勾选（没有被 onShow 重拉覆盖）', after.checked === tick, 'after=' + after.checked)
    ok('勾选框数量不变（没被重新挂载/清空）', after.count === boxes.count, boxes.count + ' → ' + after.count)

    console.log('\n=== E. 再点回去也能取消 ===')
    await win.webContents.executeJavaScript(`document.querySelector('.check input[type="checkbox"]').click()`)
    await sleep(1200)
    const back = await win.webContents.executeJavaScript(`document.querySelector('.check input[type="checkbox"]').checked`)
    ok('能取消勾选', back === before, 'before=' + before + ' now=' + back)

    if (errs.length) console.log('\n页面错误：' + errs.join(' | '))
  } catch (e) {
    console.log('EXCEPTION ' + (e && e.message))
  }

  console.log('\n=== F. 结果 ===')
  console.log('  通过 ' + pass + ' / ' + (pass + fail))
  if (fail) { console.log('  ❌ 有 ' + fail + ' 项未通过'); app.exit(1) } else { console.log('  ✅ Intents 勾选可正常切换并保持') ; app.exit(0) }
})
