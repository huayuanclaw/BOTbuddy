// 截图工具：登录后跳指定路由并截整页，用于「改完样式到底长什么样」的视觉自证。
// 不用 PowerShell 截屏：Add-Type 被安全策略拦，而且系统截屏会把整个桌面拍进来。
//
// 用法（⚠️ 必须 MSYS_NO_PATHCONV=1，见下面第 1 条）：
//   MSYS_NO_PATHCONV=1 env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe \
//     scripts/shot-page.js "#/envcheck" envcheck-light.png [light|dark]
//
// 🚨 踩过的坑，别再改回去：
//   1) **Git Bash 会把 "#/envcheck" 里的 /envcheck 当路径改写**成
//      C:/Users/.../PortableGit/envcheck（MSYS path conversion），脚本收到的参数就已经错了。
//      症状极隐蔽：hash 变成 `#C:/Users/.../envcheck` ⇒ 不匹配任何路由 ⇒ 命中
//      <Route path="*"> 的 Navigate('/dashboard') ⇒ 截出来永远是首页。
//      第一次排查时误判成「Electron 忽略 loadFile 的 hash」「重新加载后 localStorage 丢了」，
//      其实都不是 —— 加 MSYS_NO_PATHCONV=1 即可（这是本项目反复踩的老坑）。
//   2) userData 必须隔离 —— 主应用正在跑时单实例锁会让本脚本直接 quit（无输出、像脚本坏了）。
//   3) 全程只在**同一个文档**内操作（loadURL 带 hash → 未登录被踢到 login → 注入 token → 改 hash 回目标页），
//      不重新导航，避免 localStorage/主题状态被重置带来的额外变量。
const { app, BrowserWindow, ipcMain } = require('electron')
const path = require('path')
const os = require('os')
const fs = require('fs')

app.setPath('userData', path.join(os.tmpdir(), 'botbuddy-shot-' + process.pid))

const route = (process.argv[2] || '#/envcheck').replace(/^#/, '')
const outName = process.argv[3] || 'shot.png'
const theme = process.argv[4] || 'light'
// 窗口高度可调：验证「侧栏最后一项在小窗口下能否滚到」时必须用矮窗口跑，
// 默认 900 高正好能塞下 18 项，反而不容易暴露裁切问题。
const WIN_H = Number(process.argv[5] || 900) || 900
const API = 'http://127.0.0.1:3000/api'
const PWD = process.env.DEMO_ADMIN_PASSWORD || 'admin123'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1180, height: WIN_H, show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, '..', 'electron', 'preload.js')
    }
  })

  // 这个脚本复用真实 preload，所以 renderer 会调 botApi.ensureBackend()；
  // 不注册 handler 就会刷 "No handler registered for 'backend/ensure'"（页面照常截，但日志脏）
  ipcMain.handle('backend/ensure', async () => ({ ok: true, steps: [], note: 'shot-page: 仅截图，不接管后端' }))

  const errs = []
  win.webContents.on('did-fail-load', (_e, code, desc) => errs.push(code + ' ' + desc))
  win.webContents.on('console-message', (_e, level, msg) => { if (level >= 3) errs.push('console: ' + msg) })

  try {
    const { pathToFileURL } = require('url')
    const u = pathToFileURL(path.join(__dirname, '..', 'dist', 'index.html'))
    u.hash = route
    await win.loadURL(u.href)
    await sleep(900)

    // 同一文档内完成：落主题 + 登录 + 写 token + 跳目标路由
    const step = await win.webContents.executeJavaScript(`(async () => {
      localStorage.setItem('app_theme_mode', ${JSON.stringify(theme)})
      let hasToken = !!localStorage.getItem('session_token')
      let code = null, msg = ''
      if (!hasToken) {
        const r = await fetch(${JSON.stringify(API)}, { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'auth/login', username: 'admin', password: ${JSON.stringify(PWD)} }) })
        const j = await r.json()
        code = j.code
        msg = j.message || ''
        const t = (j.data && (j.data.token || j.data.session_token)) || j.token || ''
        if (t) { localStorage.setItem('session_token', t); hasToken = true }
      }
      location.hash = ${JSON.stringify('#' + route)}
      return { hasToken, code, msg, hashNow: location.hash }
    })()`)

    if (!step.hasToken) {
      console.log('SHOT FAIL 登录失败：' + JSON.stringify(step))
      app.exit(1); return
    }

    await sleep(400)

    // 等真正的数据渲染出来，而不是干等固定时间：
    // 环境自检要查 20+ 个集合，Mongo 首次查询可能超过 2s，固定 sleep 会截到「自检中…」。
    const waited = await win.webContents.executeJavaScript(`(async () => {
      const t0 = Date.now()
      while (Date.now() - t0 < 12000) {
        const items = document.querySelectorAll('.list-item').length
        const loading = document.body.innerText.indexOf('自检中') >= 0 || document.body.innerText.indexOf('加载中') >= 0
        if (items > 0 && !loading) return { items: items, ms: Date.now() - t0 }
        await new Promise(r => setTimeout(r, 200))
      }
      return { items: document.querySelectorAll('.list-item').length, ms: Date.now() - t0, timeout: true }
    })()`)
    console.log('WAIT ' + JSON.stringify(waited))
    // 🚨 隐藏窗口（show:false）不会持续重绘，capturePage 可能拿到**旧帧**：
    //    实测 waited 显示 9 项已渲染，但截出来还是「自检中…」的初始画面。
    //    DOM 就绪后再多等一会儿，让合成器输出新帧。
    await sleep(1500)

    // 侧栏可滚性自证：scrollHeight > clientHeight 说明确实超长了，
    // 而「能否滚到」必须靠「滚到底后最后一项 bottom 是否落在容器内」判定 ——
    // 只看 scrollHeight 不能证明用户真的点得到最后一项。
    const info = await win.webContents.executeJavaScript(`(() => {
      const shell = document.querySelector('.app-shell')
      const btns = Array.from(document.querySelectorAll('.btn.ghost')).slice(0, 4).map(b => {
        const cs = getComputedStyle(b)
        return { text: b.innerText.trim(), color: cs.color, bg: cs.backgroundColor }
      })
      const sb = document.querySelector('.sidebar')
      const items = sb ? Array.from(sb.querySelectorAll('.nav-item')) : []
      const last = items[items.length - 1]
      const sbcs = sb ? getComputedStyle(sb) : null
      return {
        cls: shell ? shell.className : '', hash: location.hash, theme: localStorage.getItem('app_theme_mode'),
        bodyLen: document.body.innerText.trim().length, btns,
        nav: sb ? {
          count: items.length,
          last: last ? last.innerText.trim() : '',
          overflowY: sbcs.overflowY,
          clientH: sb.clientHeight, scrollH: sb.scrollHeight,
          overflows: sb.scrollHeight > sb.clientHeight + 1,
          lastBottom: last ? Math.round(last.getBoundingClientRect().bottom) : null,
          sidebarBottom: Math.round(sb.getBoundingClientRect().bottom),
        } : null
      }
    })()`)

    const out = path.join(__dirname, outName)
    // 第 6 个参数 = 'bottom' 时把内容区滚到底（长页面底部的卡片，如「退出登录」，否则永远截不到）
    if (process.argv[6] === 'bottom') {
      await win.webContents.executeJavaScript(`(async () => {
        const c = document.querySelector('.content')
        if (c) c.scrollTop = c.scrollHeight
        await new Promise(r => setTimeout(r, 250))
      })()`)
      await sleep(600)
    }
    const img = await win.capturePage()
    fs.writeFileSync(out, img.toPNG())

    // 再滚到底截一张，证明「设置」真的可达（不是靠猜 CSS）
    let after = null
    if (info.nav && info.nav.overflows) {
      after = await win.webContents.executeJavaScript(`(async () => {
        const sb = document.querySelector('.sidebar')
        const items = Array.from(sb.querySelectorAll('.nav-item'))
        const last = items[items.length - 1]
        sb.scrollTop = sb.scrollHeight
        await new Promise(r => setTimeout(r, 250))
        const rb = last.getBoundingClientRect(), sb2 = sb.getBoundingClientRect()
        return { scrollTop: Math.round(sb.scrollTop), last: last.innerText.trim(),
                 lastVisible: rb.top >= sb2.top - 1 && rb.bottom <= sb2.bottom + 1 }
      })()`)
      await sleep(500)
      const img2 = await win.capturePage()
      fs.writeFileSync(out.replace(/\.png$/, '-bottom.png'), img2.toPNG())
    }

    console.log('SHOT ' + JSON.stringify({ out, step, info, after, errs }, null, 2))
    app.exit(errs.length ? 1 : 0)
  } catch (e) {
    console.error('SHOT FAIL ' + (e && e.message))
    app.exit(1)
  }
})
