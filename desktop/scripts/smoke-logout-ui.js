// 退出登录 UI 冒烟：真实 Electron 里点按钮，验证「确认 → 服务端作废 → 回登录页」整条链路。
//
// 🚨 两个必须真的验到的点：
//   1. 取消（点「取消」）后**不能**退出 —— 顺手点错就掉登录态是很烦的；
//   2. 退出后拿刚才那张 token 去调后端必须被拒 —— 只清 localStorage 的假登出会在这里露馅。
//
// 用法（后端需已启动）：
//   env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe scripts/smoke-logout-ui.js
const { app, BrowserWindow } = require('electron')
const path = require('path')

const API = 'http://127.0.0.1:3000/api'
const PWD = process.env.DEMO_ADMIN_PASSWORD || 'admin123'
const wait = (ms) => new Promise(r => setTimeout(r, ms))

let pass = 0
const fails = []
function ok(cond, label) {
  if (cond) { pass++; console.log('  ✓ ' + label) }
  else { fails.push(label); console.log('  ✗ ' + label) }
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1180, height: 900, show: false,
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
    await wait(900)

    const login = await win.webContents.executeJavaScript(`(async () => {
      const base = (window.botApi && window.botApi.baseUrl) || 'http://127.0.0.1:3000/api'
      const r = await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'auth/login', username: 'admin', password: ${JSON.stringify(PWD)} }) })
      const j = await r.json()
      if (!j.ok) return { ok: false, message: j.message }
      localStorage.setItem('session_token', j.data.token)
      localStorage.setItem('user_info', JSON.stringify(j.data.user || {}))
      location.hash = '#/settings'
      return { ok: true, token: j.data.token }
    })()`)
    if (!login.ok) { console.log('[FAIL] 登录失败：' + JSON.stringify(login)); app.exit(1); return }
    const token = login.token
    await wait(1200)

    // ── 侧栏常驻入口 ──
    const nav = await win.webContents.executeJavaScript(`(() => {
      const foot = document.querySelector('.sidebar-foot')
      const b = foot ? foot.querySelector('button') : null
      return { has: !!foot, text: b ? b.textContent.trim() : '', visible: b ? b.getBoundingClientRect().height > 0 : false }
    })()`)
    ok(nav.has && nav.text === '退出登录', '侧栏底部有常驻「退出登录」按钮')
    ok(nav.visible, '该按钮有实际尺寸（不是被折叠/零高度）')

    // ── 设置页内的入口 + 账号名 ──
    const setp = await win.webContents.executeJavaScript(`(() => {
      const t = document.body.innerText || ''
      return { hasCard: t.indexOf('退出登录') >= 0, hasAccount: /当前账号：/.test(t), hasHint: t.indexOf('本机数据') >= 0 }
    })()`)
    ok(setp.hasCard, '设置页有「退出登录」卡片')
    ok(setp.hasAccount, '卡片写明当前账号（让人看清退的是谁）')
    ok(setp.hasHint, '卡片说明「本机数据不会被删除」（避免误以为会清库）')

    // ── 个人中心也有入口 ──
    const prof = await win.webContents.executeJavaScript(`(async () => {
      location.hash = '#/profile'
      await new Promise(r => setTimeout(r, 900))
      const btns = [...document.querySelectorAll('button')].filter(b => b.textContent.trim() === '退出登录')
      return { count: btns.length, text: (document.body.innerText || '').slice(0, 200) }
    })()`)
    ok(prof.count >= 2, '个人中心也有「退出登录」（页面内 1 个 + 侧栏 1 个，共 ' + prof.count + '）')

    // ── 取消不能退 ──
    const cancelled = await win.webContents.executeJavaScript(`(async () => {
      // 页面内那个按钮（DOM 顺序第一个 = 内容区，最后一个才是侧栏？侧栏在内容区之前）
      // ⇒ 统一用「文本 + 是否在 .sidebar-foot 内」来定位侧栏那个，避免点错。
      const foot = document.querySelector('.sidebar-foot button')
      foot.click()
      await new Promise(r => setTimeout(r, 400))
      const all = [...document.querySelectorAll('button')]
      const cancel = all.filter(b => b.textContent.trim() === '取消').pop()
      const modalShown = !!cancel
      if (cancel) cancel.click()
      await new Promise(r => setTimeout(r, 400))
      return { modalShown, hash: location.hash, token: localStorage.getItem('session_token') ? 'kept' : 'gone' }
    })()`)
    ok(cancelled.modalShown, '点「退出登录」先弹确认框（不是一点就走）')
    ok(cancelled.hash.indexOf('/login') < 0 && cancelled.token === 'kept', '点「取消」后仍在原页面且 token 未被清除')

    // ── 确认退出 ──
    const done = await win.webContents.executeJavaScript(`(async () => {
      const foot = document.querySelector('.sidebar-foot button')
      foot.click()
      await new Promise(r => setTimeout(r, 400))
      const all = [...document.querySelectorAll('button')]
      const confirm = all.filter(b => b.textContent.trim() === '退出登录').pop()
      if (!confirm) return { clicked: false }
      confirm.click()
      await new Promise(r => setTimeout(r, 1200))
      return {
        clicked: true,
        hash: location.hash,
        token: localStorage.getItem('session_token'),
        body: (document.body.innerText || '').slice(0, 300)
      }
    })()`)
    ok(done.clicked, '确认按钮可点')
    ok(done.hash.indexOf('/login') >= 0, '退出后跳回登录页（实际 hash: ' + done.hash + '）')
    ok(!done.token, 'localStorage 里的 session_token 已清除')
    ok(/已退出登录|已在本机退出/.test(done.body), '给出退出结果提示（不是静默跳转）')

    // ── 服务端真的作废了 ──
    const r = await fetch(API, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'auth/profile_get', token: token })
    })
    const j = await r.json().catch(() => ({}))
    ok(j.ok !== true, '🚨 用退出前的 token 再调后端被拒（假登出会在这里通过）')
    ok(j.code === 401, '拒绝码 401（实际 ' + j.code + '：' + (j.message || '') + '）')

    // ── 退出后刷新页面不应再回到内页 ──
    const afterReload = await win.webContents.executeJavaScript(`(async () => {
      location.hash = '#/settings'
      await new Promise(r => setTimeout(r, 700))
      location.reload()
      return 'reloaded'
    })()`)
    await wait(1400)
    const guard = await win.webContents.executeJavaScript(`(() => ({
      hash: location.hash, hasToken: !!localStorage.getItem('session_token')
    }))()`)
    ok(!guard.hasToken, '刷新后仍然没有 token（' + afterReload + '）')
    ok(guard.hash.indexOf('/login') >= 0, '未登录访问 #/settings 被守卫踢回登录页（hash: ' + guard.hash + '）')

    ok(errors.length === 0, '无渲染 / 控制台错误' + (errors.length ? '：' + errors.join(' | ') : ''))

    console.log('\n=== 退出登录 UI 冒烟：' + pass + ' 通过 / ' + fails.length + ' 失败 ===')
    if (fails.length) { fails.forEach(f => console.log('  - ' + f)); app.exit(1) }
    app.exit(0)
  } catch (e) {
    console.error('冒烟异常：' + (e && e.stack || e))
    app.exit(1)
  }
})
