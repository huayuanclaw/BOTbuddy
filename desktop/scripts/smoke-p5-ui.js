// P5 页面 UI 冒烟：真实 Electron 里逐页切换订阅中心 9 个子页，断言标题渲染 + 无运行时报错。
// 用法（后端需已启动）：
//   env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe scripts/smoke-p5-ui.js
const { app, BrowserWindow } = require('electron')
const path = require('path')

// 路由 → 页面必须出现的标题文案（漏注册/白屏/import 崩都会在这里暴露）
const ROUTES = [
  ['/subscribe', '订阅中心'],
  ['/subscribe/push', '定时内容推送'],
  ['/subscribe/daily', '每日早报'],
  ['/subscribe/keyword', '关键词订阅'],
  ['/subscribe/wechat', '公众号订阅'],
  ['/subscribe/wechat/add', '添加公众号订阅'],
  ['/subscribe/wechat/search', '搜索公众号'],
  ['/subscribe/wechat/detail', '订阅详情'],
  ['/subscribe/wechat/history', '推送历史'],
  ['/subscribe/wechat/time', '推送时间设置']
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

    // 真实接口登录（用冒烟账号的固定凭据：admin 是种子账号）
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
        return { hash: location.hash, len: text.length, text: text.slice(0, 400) }
      })()`)
      const hit = (r.text || '').indexOf(keyword) >= 0
      results.push({ route, keyword, ok: hit, len: r.len, head: (r.text || '').split('\n').slice(0, 6).join(' | ') })
      console.log((hit ? '  ✓ ' : '  ✗ ') + route + ' → 含「' + keyword + '」' + (hit ? '' : '，实际：' + r.head))
    }
    const bad = results.filter(r => !r.ok)

    // 交互：证明按钮真的接上了（不是只有静态文案）
    const interact = await win.webContents.executeJavaScript(`(async () => {
      const sleep = ms => new Promise(r => setTimeout(r, ms))
      const byText = (sel, t) => [...document.querySelectorAll(sel)].find(e => (e.textContent || '').trim() === t)
      const out = {}
      const pickSelect = async (sel, idx) => {
        const el = document.querySelector(sel)
        if (!el || el.options.length <= idx) return false
        // React 受控 select：必须用原生 setter 绕过 value tracker 再派发 change，否则 onChange 不触发
        const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set
        setter.call(el, el.options[idx].value)
        el.dispatchEvent(new Event('change', { bubbles: true }))
        await sleep(700)
        return true
      }
      // 订阅列表：先选群（未选目标时「添加」按钮是置灰的，这是正确行为），再开添加面板
      location.hash = '#/subscribe'; await sleep(1000)
      out.pickedGroup = await pickSelect('.page-subscribe select', 1)
      const addBtn = byText('.page-subscribe button', '＋ 添加 B站 / 微博')
      out.hasAddBtn = !!addBtn
      out.addBtnEnabled = !!(addBtn && !addBtn.disabled)
      if (addBtn && !addBtn.disabled) { addBtn.click(); await sleep(350) }
      out.addPanel = !!document.querySelector('.page-subscribe input[data-field="addUid"]')
      // 子导航：第一行 tabs 必须是 5 个子页入口
      const navRow = document.querySelectorAll('.page-subscribe .tabs')[0]
      out.subNav = navRow ? navRow.querySelectorAll('.tab').length : 0
      // 定时推送：胶囊 + 预览按钮
      location.hash = '#/subscribe/push'; await sleep(1000)
      // 定时推送胶囊已改专用 .psh-chip（不再用全局 .badge，避免未选中项套错误红底）
      out.pushCapsules = [...document.querySelectorAll('.page-subscribe-push .psh-chip')].filter(b => /每日早报|多媒体推送|新闻速递|自定义文本/.test(b.textContent || '')).length
      out.hasPreviewBtn = !!byText('.page-subscribe-push button', '预览正文（不发）')
      // 关键词：配置区有 cron 输入
      location.hash = '#/subscribe/keyword'; await sleep(1000)
      out.kwCron = !!document.querySelector('.page-subscribe-keyword input[data-field="cron"]')
      // 每日早报：预设时段按钮
      location.hash = '#/subscribe/daily'; await sleep(1000)
      // 每日早报预设按钮已改专用 .psh-chip（不再用全局 .badge，避免语义色反转）
      out.dailyPresets = [...document.querySelectorAll('.page-subscribe-daily .psh-chip')].filter(b => /早安版|午间版|晚安版/.test(b.textContent || '')).length
      // 公众号：文章源设置 + 目标选择
      location.hash = '#/subscribe/wechat'; await sleep(1000)
      out.wxCfg = !!document.querySelector('.page-subscribe-wechat input[data-field="baseUrl"]')
      // 时间设置：汇总时刻 chips
      location.hash = '#/subscribe/wechat/time'; await sleep(1000)
      out.timeHours = [...document.querySelectorAll('.page-subscribe-wechat-time .badge')].filter(b => /:00$/.test((b.textContent || '').trim())).length
      return out
    })()`)
    console.log('交互检查 ' + JSON.stringify(interact))
    const interactOk = interact.hasAddBtn && interact.addBtnEnabled && interact.addPanel &&
      interact.subNav === 5 && interact.pushCapsules >= 4 && interact.hasPreviewBtn && interact.kwCron &&
      interact.dailyPresets >= 3 && interact.wxCfg && interact.timeHours >= 5

    const ok = bad.length === 0 && errors.length === 0 && interactOk
    if (errors.length) console.log('运行时错误：' + JSON.stringify(errors.slice(0, 5), null, 2))
    if (!interactOk) console.log('[FAIL] 交互检查未全通过')
    console.log(ok
      ? '[PASS] ' + results.length + ' 个订阅子页渲染正常，交互元素齐全，无运行时报错'
      : '[FAIL] ' + bad.length + ' 个页面未渲染出预期内容')
    app.exit(ok ? 0 : 1)
  } catch (e) {
    console.error('[FAIL] 异常:', e && e.message)
    app.exit(1)
  }
})
