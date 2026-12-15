// P6 页面 UI 冒烟：真实 Electron 里逐页切换 admin 七页，断言标题/关键控件渲染 + 无运行时报错。
// 用法（后端需已启动）：
//   env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe scripts/smoke-admin-ui.js
const { app, BrowserWindow } = require('electron')
const path = require('path')

// 路由 → 必须出现的文案（漏注册 / 白屏 / import 崩 / Page 运行时崩，都会在这里暴露）
const ROUTES = [
  ['/admin', '定时调度器'],
  ['/admin/calendar', '群日历'],
  ['/admin/tags', '成员标签'],
  ['/admin/announcement', '群公告'],
  ['/admin/linkparser', '链接解析'],
  ['/admin/checkin', '签到任务'],
  ['/admin/material', '素材库']
]
const NAV_LABELS = ['系统状态', '群日历', '成员标签', '群公告', '链接解析', '签到任务', '素材库']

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

    // 种子账号密码与后端 db.js 对齐（可用 DEMO_ADMIN_PASSWORD 覆盖）
    const PWD = JSON.stringify(process.env.DEMO_ADMIN_PASSWORD || 'admin123')
    const login = await win.webContents.executeJavaScript(`(async () => {
      const base = (window.botApi && window.botApi.baseUrl) || 'http://127.0.0.1:3000/api'
      const r = await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'auth/login', username: 'admin', password: ${PWD} }) })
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
        await new Promise(r => setTimeout(r, 1100))
        const text = document.body.innerText || ''
        // 子导航：admin 七页里第一个 .tabs 就是 AdminNav（链接解析/签到页后面还有自己的 tab）
        const nav = document.querySelector('.page-admin .tabs')
        const tabs = nav ? [...nav.querySelectorAll('.tab')].map(e => (e.textContent || '').trim()) : []
        return { hash: location.hash, len: text.length, text: text.slice(0, 600), tabs: tabs }
      })()`)
      const hit = (r.text || '').indexOf(keyword) >= 0
      const navOk = NAV_LABELS.every(function (l) { return (r.tabs || []).some(function (t) { return t.indexOf(l) >= 0 }) })
      results.push({ route, keyword, ok: hit && navOk, len: r.len, navOk: navOk, tabs: (r.tabs || []).length, head: (r.text || '').split('\n').slice(0, 5).join(' | ') })
      console.log((hit && navOk ? '  ✓ ' : '  ✗ ') + route + ' → 含「' + keyword + '」/' + (navOk ? '子导航 7 项' : '子导航缺失(' + (r.tabs || []).length + ')') +
        (hit ? '' : '，实际：' + r.head))
    }
    const bad = results.filter(r => !r.ok)

    // 交互：证明控件真的接上了（不是只有静态文案）
    const interact = await win.webContents.executeJavaScript(`(async () => {
      const sleep = ms => new Promise(r => setTimeout(r, ms))
      const byText = (sel, t) => [...document.querySelectorAll(sel)].find(e => (e.textContent || '').trim() === t)
      const pickSelect = async (sel, idx) => {
        const el = document.querySelector(sel)
        if (!el || el.options.length <= idx) return false
        const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set
        setter.call(el, el.options[idx].value)
        el.dispatchEvent(new Event('change', { bubbles: true }))
        await sleep(900)
        return true
      }
      const out = {}

      // ① 系统状态：调度器卡 + 两个按钮（预演 / 立即执行）
      location.hash = '#/admin'; await sleep(1100)
      out.schCard = /定时调度器/.test(document.body.innerText || '')
      out.hasDryBtn = !!byText('.page-admin button', '预演一轮（不真发）')
      out.hasRunBtn = !!byText('.page-admin button', '立即执行一轮')

      // ② 群日历：月历格子（.page-admin div.grid 里的日期格）
      location.hash = '#/admin/calendar'; await sleep(1200)
      out.calCells = document.querySelectorAll('.page-admin .grid > div').length

      // ③ 成员标签 / ④ 群公告：先选群，页面才有内容
      location.hash = '#/admin/tags'; await sleep(1100)
      out.tagsPicked = await pickSelect('.page-admin select', 1)

      location.hash = '#/admin/announcement'; await sleep(1100)
      out.annPicked = await pickSelect('.page-admin select', 1)
      out.annHasCreate = !!byText('.page-admin button', '＋ 新建公告')

      // ⑤ 链接解析：选群 → 切到「测试解析」→ 出现链接输入框 + 发送按钮
      location.hash = '#/admin/linkparser'; await sleep(1100)
      out.lpPicked = await pickSelect('.page-admin select', 1)
      const testTab = byText('.page-admin .tab', '测试解析')
      out.lpHasTestTab = !!testTab
      if (testTab) { testTab.click(); await sleep(500) }
      out.lpUrlInput = !!document.querySelector('.page-admin input[placeholder*="bilibili"]')
      out.lpSendBtn = !!byText('.page-admin button', '发到群')
      out.lpKeyboardNote = /键盘按钮/.test(document.body.innerText || '')

      // ⑥ 签到任务：选群 → 第二个 .tabs 才是页面自己的五个 tab（第一个是 AdminNav）
      location.hash = '#/admin/checkin'; await sleep(1100)
      out.ckPicked = await pickSelect('.page-admin select', 1)
      const ckNav = document.querySelectorAll('.page-admin .tabs')[1]
      out.ckTabs = ckNav ? ckNav.querySelectorAll('.tab').length : 0
      const memberTab = byText('.page-admin .tab', '成员详情')
      if (memberTab) { memberTab.click(); await sleep(400) }
      out.ckMemberInput = !!document.querySelector('.page-admin input[placeholder="openid / userId"]')

      // ⑦ 素材库：外链模式提示 + 登记表单
      location.hash = '#/admin/material'; await sleep(1200)
      const mt = document.body.innerText || ''
      out.mtExternal = /外链/.test(mt)
      out.mtCloudId = /cloudFileId/.test(mt)
      out.mtRegInput = !!document.querySelector('.page-admin input[placeholder*="your-cdn"]')
      out.mtHasRegBtn = !!byText('.page-admin button', '登记')

      return out
    })()`)
    console.log('交互检查 ' + JSON.stringify(interact))
    const interactOk = interact.schCard && interact.hasDryBtn && interact.hasRunBtn &&
      interact.calCells >= 30 &&
      interact.tagsPicked && interact.annPicked && interact.annHasCreate &&
      interact.lpPicked && interact.lpHasTestTab && interact.lpUrlInput && interact.lpSendBtn && interact.lpKeyboardNote &&
      interact.ckPicked && interact.ckTabs === 5 && interact.ckMemberInput &&
      interact.mtExternal && interact.mtCloudId && interact.mtRegInput && interact.mtHasRegBtn

    const ok = bad.length === 0 && errors.length === 0 && interactOk
    if (errors.length) console.log('运行时错误：' + JSON.stringify(errors.slice(0, 5), null, 2))
    if (!interactOk) console.log('[FAIL] 交互检查未全通过')
    console.log(ok
      ? '[PASS] ' + results.length + ' 个 admin 页面渲染正常，子导航齐全，关键控件可交互，无运行时报错'
      : '[FAIL] ' + bad.length + ' 个页面未渲染出预期内容')
    app.exit(ok ? 0 : 1)
  } catch (e) {
    console.error('[FAIL] 异常:', e && e.message)
    app.exit(1)
  }
})
