// 登录页 UI 冒烟：在真实 Electron 渲染进程里填表 → 点按钮 → 断言跳转与 token。
// 目的：证明「能点、能提交、能登录」，而不是只看接口 curl 通就算完。
// 用法：env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe scripts/smoke-login-ui.js
// 依赖：后端已启动（默认 http://127.0.0.1:3000/api，BOTBUDDY_API_BASE 可覆盖）
const { app, BrowserWindow } = require('electron')
const path = require('path')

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
    await win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'), { hash: '/login' })
    await wait(1200)

    const uname = 'ui_' + Date.now().toString(36)
    const pw = 'ui-pass-2026'

    // React 受控输入必须走原生 value setter + input 事件，直接 el.value= 不会触发 onChange
    const script = `(async () => {
      const sleep = (ms) => new Promise(r => setTimeout(r, ms))
      const setVal = (el, v) => {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
        setter.call(el, v)
        el.dispatchEvent(new Event('input', { bubbles: true }))
      }
      const byText = (sel, t) => [...document.querySelectorAll(sel)].find(e => (e.textContent || '').trim() === t)
      const out = { steps: [] }

      // ① 切到「注册」
      const regTab = byText('.seg.tab .seg-item', '注册')
      if (!regTab) return { error: '找不到注册 tab' }
      regTab.click(); await sleep(400)
      out.steps.push('切到注册')

      // ② 填账号 / 密码 / 确认密码（注册态输入顺序：账号、手机号(选填)、密码、确认密码）
      const inputs = [...document.querySelectorAll('.login-card input')]
      out.inputCount = inputs.length
      if (inputs.length < 4) return { error: '注册态输入框数量异常: ' + inputs.length }
      setVal(inputs[0], ${JSON.stringify(uname)})
      setVal(inputs[2], ${JSON.stringify(pw)})
      setVal(inputs[3], ${JSON.stringify(pw)})
      await sleep(150)
      out.steps.push('填写表单')

      // ③ 提交
      const btn = document.querySelector('.login-card button.submit')
      if (!btn) return { error: '找不到提交按钮' }
      out.btnText = (btn.textContent || '').trim()
      btn.click()
      await sleep(2500)

      out.steps.push('已点击提交')
      out.hash = location.hash
      out.token = !!localStorage.getItem('session_token')
      out.userInfo = localStorage.getItem('user_info')
      out.text = document.body.innerText.slice(0, 160)

      // ④ 清掉登录态回到登录页，用「账号密码」再登一次（第二条代码路径）
      localStorage.removeItem('session_token')
      location.hash = '#/login'
      await sleep(900)
      const inputs2 = [...document.querySelectorAll('.login-card input')]
      out.loginInputCount = inputs2.length
      if (inputs2.length >= 2) {
        setVal(inputs2[0], ${JSON.stringify(uname)})
        setVal(inputs2[1], ${JSON.stringify(pw)})
        await sleep(150)
        const btn2 = document.querySelector('.login-card button.submit')
        btn2.click()
        await sleep(2500)
        out.hash2 = location.hash
        out.token2 = !!localStorage.getItem('session_token')
      }
      return out
    })()`

    const r = await win.webContents.executeJavaScript(script)
    console.log('UI ' + JSON.stringify(r, null, 2))

    const ok = !r.error &&
      r.hash && r.hash.indexOf('/dashboard') >= 0 &&
      r.token === true &&
      r.hash2 && r.hash2.indexOf('/dashboard') >= 0 &&
      r.token2 === true &&
      errors.length === 0

    if (!ok) console.log('[FAIL] ' + JSON.stringify({ error: r.error, hash: r.hash, token: r.token, hash2: r.hash2, token2: r.token2, errors }))
    else console.log('[PASS] 注册→自动登录→跳转仪表盘；账号密码二次登录 均正常（账号 ' + uname + '）')
    app.exit(ok ? 0 : 1)
  } catch (e) {
    console.error('[FAIL] 异常:', e && e.message)
    app.exit(1)
  }
})
