// P4 页面 UI 冒烟：真实 Electron 里逐页切换，断言标题渲染 + 无运行时报错。
// 用法（后端需已启动）：env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe scripts/smoke-p4-ui.js
const { app, BrowserWindow } = require('electron')
const path = require('path')

const ROUTES = [
  ['/tasks', '定时任务'],
  ['/wordfilter', '违禁词'],
  ['/menu', '自定义菜单'],
  ['/logs', '运行日志'],
  ['/envcheck', '环境自检'],
  ['/services', '服务开关'],
  ['/profile/edit', '编辑资料'],
  ['/profile/security', '账号安全'],
  ['/profile/notifications', '消息通知']
]

const wait = (ms) => new Promise(r => setTimeout(r, ms))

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
  win.webContents.on('console-message', (_e, level, msg) => { if (level >= 3) errors.push('console: ' + msg) })

  try {
    await win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'))
    await wait(1000)

    // 用真实接口登录，拿到 token 后写进 localStorage（等价用户登录后的状态）
    const login = await win.webContents.executeJavaScript(`(async () => {
      const base = (window.botApi && window.botApi.baseUrl) || 'http://127.0.0.1:3000/api'
      const r = await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'auth/login', username: 'admin', password: 'admin123' }) })
      const j = await r.json()
      if (!j.ok) return { ok: false, message: j.message }
      localStorage.setItem('session_token', j.data.token)
      localStorage.setItem('user_info', JSON.stringify(j.data.user || {}))
      return { ok: true }
    })()`)
    if (!login.ok) {
      console.log('[FAIL] 登录失败：' + JSON.stringify(login))
      app.exit(1); return
    }

    const results = []
    for (const [route, keyword] of ROUTES) {
      const r = await win.webContents.executeJavaScript(`(async () => {
        location.hash = '#${route}'
        await new Promise(r => setTimeout(r, 900))
        const text = document.body.innerText || ''
        return { hash: location.hash, len: text.length, text: text.slice(0, 300) }
      })()`)
      const hit = (r.text || '').indexOf(keyword) >= 0
      results.push({ route, keyword, ok: hit, len: r.len, head: (r.text || '').split('\n').slice(0, 6).join(' | ') })
      console.log((hit ? '  ✓ ' : '  ✗ ') + route + ' → 含「' + keyword + '」' + (hit ? '' : '，实际：' + r.head))
    }

    const bad = results.filter(r => !r.ok)

    // 交互冒烟：证明按钮真的接上了（不是只有静态文案）
    const interact = await win.webContents.executeJavaScript(`(async () => {
      const sleep = ms => new Promise(r => setTimeout(r, ms))
      const byText = (sel, t) => [...document.querySelectorAll(sel)].find(e => (e.textContent || '').trim() === t)
      const out = {}
      location.hash = '#/tasks'; await sleep(900)
      const add = byText('.page-tasks button', '新建任务')
      out.hasAddBtn = !!add
      if (add) { add.click(); await sleep(400) }
      out.editorOpen = !!document.querySelector('.page-tasks textarea')
      location.hash = '#/wordfilter'; await sleep(900)
      const wfAdd = byText('.page-wordfilter button', '新增规则')
      out.hasWfAdd = !!wfAdd
      if (wfAdd) { wfAdd.click(); await sleep(400) }
      out.wfEditorOpen = !!document.querySelector('.page-wordfilter select')
      location.hash = '#/menu'; await sleep(900)
      out.panelTab = !!byText('.page-menu button', '指令面板')
      return out
    })()`)
    console.log('交互检查 ' + JSON.stringify(interact))
    const interactOk = interact.hasAddBtn && interact.editorOpen && interact.hasWfAdd && interact.wfEditorOpen && interact.panelTab

    const ok = bad.length === 0 && errors.length === 0 && interactOk
    if (errors.length) console.log('运行时错误：' + JSON.stringify(errors.slice(0, 5), null, 2))
    console.log(ok
      ? '[PASS] ' + results.length + ' 个 P4 页面全部渲染正常，无运行时报错'
      : '[FAIL] ' + bad.length + ' 个页面未渲染出预期内容')
    app.exit(ok ? 0 : 1)
  } catch (e) {
    console.error('[FAIL] 异常:', e && e.message)
    app.exit(1)
  }
})
