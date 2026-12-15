// 一次性诊断：用隐藏窗口加载 dist，回读 preload 注入值与渲染后的 DOM 文本长度。
// 目的：证明「窗口不白屏 + 后端地址真的注入了」，而不是只看进程存在就宣称跑通。
// 用法：env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe scripts/diag-render.js
const { app, BrowserWindow } = require('electron')
const path = require('path')
const os = require('os')

// 🚨 必须换 userData：requestSingleInstanceLock 是按 userData 判定的，
// 主应用正在跑时诊断实例会直接 app.quit()（表现为「脚本无输出就退出」）。
app.setPath('userData', path.join(os.tmpdir(), 'botbuddy-diag-' + process.pid))

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, '..', 'electron', 'preload.js')
    }
  })
  const errors = []
  win.webContents.on('did-fail-load', (_e, code, desc) => errors.push(code + ' ' + desc))
  // level: 0 verbose / 1 info / 2 warning / 3 error。warning（如 dev 期 CSP 提示）不算渲染失败。
  win.webContents.on('console-message', (_e, level, msg) => { if (level >= 3) errors.push('console: ' + msg) })

  try {
    await win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'))
    await new Promise(r => setTimeout(r, 1500))
    const info = await win.webContents.executeJavaScript(`({
      baseUrl: (window.botApi && window.botApi.baseUrl) || null,
      isElectron: !!(window.botApi && window.botApi.isElectron),
      hash: location.hash,
      title: document.title,
      bodyLen: document.body.innerText.trim().length,
      hasRoot: !!document.getElementById('root'),
      rootChildren: document.getElementById('root') ? document.getElementById('root').children.length : -1,
      text: document.body.innerText.slice(0, 120)
    })`)
    console.log('DIAG ' + JSON.stringify(info, null, 2))

    // 零凭据连通探针：auth/login 空参数应返回 400「请输入账号和密码」。
    // 能拿到 400 就证明「渲染进程 → 后端 → action 路由 → 参数校验」整条链路通；
    // 拿不到则是 fetch/CSP/后端未起，必须报红，不能拿界面出来了当跑通。
    const probe = await win.webContents.executeJavaScript(`(async () => {
      try {
        const r = await fetch((window.botApi && window.botApi.baseUrl) || '', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'auth/login' })
        })
        const j = await r.json()
        return { status: r.status, code: j.code, message: j.message }
      } catch (e) { return { error: String(e) } }
    })()`)
    console.log('PROBE ' + JSON.stringify(probe))

    const ok = info.baseUrl && info.bodyLen > 0 && info.rootChildren > 0 && probe.code === 400 && errors.length === 0
    console.log(ok ? '[PASS] 渲染 / 注入 / 后端连通 全部正常' : '[FAIL] ' + JSON.stringify({ errors, probe }))
    app.exit(ok ? 0 : 1)
  } catch (e) {
    console.error('[FAIL] 诊断异常:', e && e.message)
    app.exit(1)
  }
})
