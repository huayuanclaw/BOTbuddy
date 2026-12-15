'use strict'
/* eslint-disable no-console */
// 守卫：紧凑登录小窗（2026-12-10 用户口径）
//   「登录不需要窗口标题栏/菜单栏，只保留中间小窗口，周围的白色也不需要」。
//
// 实现要点：未登录时只创建一个 frameless / transparent / setMenu(null) 的小窗，
//   页面以 #/login?compact=1 载入紧凑皮肤（html/body/.app-shell 全透明、卡片贴边、
//   高度随内容上报）；登录成功后才创建带中文菜单的主窗口；退出登录再切回小窗。
//
// 判据口径：main.js 用 vm + 电子桩**真跑**启动 / 登录 / 退出三条链路；
//   TSX / CSS / preload / session 用静态契约 + 变异翻红；全程不联网、不碰真库。
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ROOT = path.join(__dirname, '..')
const P = {
  main: 'desktop/electron/main.js',
  preload: 'desktop/electron/preload.js',
  login: 'desktop/src/pages/login/Login.page.tsx',
  css: 'desktop/src/pages/login/Login.css',
  session: 'desktop/src/lib/session.ts'
}
const SRC = {}
for (const k of Object.keys(P)) SRC[k] = fs.readFileSync(path.join(ROOT, P[k]), 'utf8').replace(/\r\n/g, '\n')

let pass = 0, fail = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; bad.push(name); console.log('  ✗ ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 240))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

/* ── 静态契约 ─────────────────────────────────────────────────────────── */
const compactWindowOk = s => {
  // 只在 createLoginWindow 函数体内找 frameless 配置：悬浮球窗口也是 frame:false，
  // 不限定范围会让「把登录窗改回 frame:true」的变异被悬浮球的配置顶成假通过。
  const from = s.indexOf('function createLoginWindow()')
  const to = s.indexOf('function applyAuthState')
  const seg = from >= 0 && to > from ? s.slice(from, to) : ''
  return /function createLoginWindow\(\)/.test(s) &&
    /frame:\s*false,\s*transparent:\s*true/.test(seg) &&
    /loginWindow\.setMenu\(null\)/.test(seg) &&
    /Menu\.setApplicationMenu\(null\)/.test(s) &&
    (s.match(/Menu\.setApplicationMenu\(buildAppMenu\(\)\)/g) || []).length === 1 &&
    /function createMainWindow\(\)/.test(s) &&
    /function applyAuthState\(loggedIn, reset\)/.test(s) &&
    /#\/login\?compact=1/.test(s)
}
const ipcOk = s =>
  /ipcMain\.handle\('auth\/state'/.test(s) &&
  /ipcMain\.handle\('login\/resize'/.test(s) &&
  /ipcMain\.handle\('login\/close'/.test(s) &&
  /n > LOGIN_WIN\.maxH/.test(s) &&
  /event\.sender !== loginWindow\.webContents/.test(s) &&
  /loginWindow\.setBounds\(\{ x: b\.x, y: b\.y, width: LOGIN_WIN\.width, height \}, false\)/.test(s)
const credOk = s =>
  /function credGuard\(event\)/.test(s) &&
  /const fromLogin = loginAlive\(\) && event\.sender === loginWindow\.webContents/.test(s) &&
  /return fromMain \|\| fromLogin/.test(s) &&
  (s.match(/if \(!credGuard\(event\)\)/g) || []).length === 3
const preloadOk = s =>
  /loginResize:\s*\(h\) => ipcRenderer\.invoke\('login\/resize', h\)/.test(s) &&
  /loginClose:\s*\(\) => ipcRenderer\.invoke\('login\/close'\)/.test(s) &&
  /authChanged:\s*\(loggedIn, token\) => ipcRenderer\.invoke\('auth\/state'/.test(s)
const loginPageOk = s =>
  /compact: false/.test(s) && /query\.compact === '1'/.test(s) &&
  /_fitWindow\(\)/.test(s) && /typeof document === 'undefined'/.test(s) &&
  /ResizeObserver/.test(s) && /login-compact-win/.test(s) &&
  /_notifyAuth\(true, r\.data\.token\)/.test(s) &&
  /typeof api\.authChanged !== 'function'/.test(s) &&
  /className=\{'login-wrap' \+ \(d\.compact \? ' login-compact' : ''\)\}/.test(s) &&
  /\{d\.compact && <button className="login-close"/.test(s) &&
  /typeof api\.loginClose !== 'function'/.test(s)
const cssOk = s =>
  /html\.login-compact-win, body\.login-compact-win/.test(s) &&
  /html:has\(\.login-compact\) \.app-shell/.test(s) &&
  /height: auto; min-height: 0; background: transparent !important/.test(s) &&
  /\.login-wrap\.login-compact \{[\s\S]{0,200}min-height: 0; height: auto; padding: 10px;[\s\S]{0,120}background: transparent/.test(s) &&
  /-webkit-app-region: drag/.test(s) &&
  /-webkit-app-region: no-drag/.test(s) &&
  /\.login-wrap\.login-compact \.login-close/.test(s) &&
  // 普通 /login 路由（浏览器预览 / 兜底）仍保留原来的 480px 单栏渐变卡
  /width: min\(480px, 100%\)/.test(s) &&
  /--lg-bg: linear-gradient/.test(s)
const sessionOk = s => /api\.authChanged\(false\)/.test(s) && /clearSession\(\)/.test(s)
// 票据可靠性：退出时先删票再销毁窗口；冷启动只判一次；主窗口票据不一致时兜底注入。
const reliabilityOk = s =>
  /let bootChecked = false/.test(s) &&
  /if \(bootChecked\) \{ loginWindow\.show\(\)/.test(s) &&
  /localStorage\.removeItem\('session_token'\)/.test(s) &&
  /authToken = loggedIn \?/.test(s) &&
  /JSON\.stringify\(authToken\)/.test(s) &&
  /mainWindow\.webContents\.once\('did-finish-load', async/.test(s)
const fitOk = s => /requestAnimationFrame\(report\)/.test(s) && /setTimeout\(report, 240\)/.test(s)

/* ── vm 真跑主进程 ────────────────────────────────────────────────────── */
function runMain(src, o) {
  o = o || {}
  const created = [], menuCalls = [], ipc = {}, appEvents = {}
  let quitHit = 0
  const appMenu = require(path.join(ROOT, 'desktop', 'electron', 'appMenu.js'))
  const fsStub = {
    existsSync: () => false,
    readFileSync: () => Buffer.from(''),
    writeFileSync: () => {},
    unlinkSync: () => {},
    appendFileSync: () => {}
  }
  class FakeWin {
    constructor(opts) {
      this.options = opts
      this.visible = false
      this.destroyed = false
      this.minimized = false
      this.menu = 'unset'
      this.size = { w: opts.width, h: opts.height }
      this.listeners = {}
      this.wcListeners = {}
      this.reloads = 0
      const self = this
      this.webContents = {
        executeJavaScript: async () => (o.token || ''),
        setWindowOpenHandler: () => {},
        on: (ev, cb) => { (self.wcListeners[ev] = self.wcListeners[ev] || []).push(cb) },
        once: (ev, cb) => { (self.wcListeners[ev] = self.wcListeners[ev] || []).push(cb) },
        reloadIgnoringCache: () => { self.reloads++ },
        send: () => {},
        loadURL: (u) => { self.loaded = u },
        loadFile: (p) => { self.loaded = p },
        isDestroyed: () => self.destroyed
      }
      created.push(this)
    }
    show() { this.visible = true }
    hide() { this.visible = false }
    focus() {}
    destroy() {
      this.destroyed = true; this.visible = false
      ;(this.listeners.closed || []).forEach(f => f())
    }
    isDestroyed() { return this.destroyed }
    setMenu(m) { this.menu = m }
    setSize(w, h) { this.size = { w, h } }
    getBounds() { return { x: 0, y: 0, width: this.size.w, height: this.size.h } }
    setBounds(b) { this.size = { w: b.width, h: b.height } }
    isMinimized() { return this.minimized }
    restore() { this.minimized = false }
    getPosition() { return [0, 0] }
    setPosition() {}
    setAlwaysOnTop() {}
    on(ev, cb) { (this.listeners[ev] = this.listeners[ev] || []).push(cb) }
    once(ev, cb) { (this.listeners[ev] = this.listeners[ev] || []).push(cb) }
    loadURL(u) { this.loaded = u }
    loadFile(p) { this.loaded = p }
  }
  class FakeTray {
    constructor() { this.menu = null }
    setToolTip() {}
    setContextMenu(m) { this.menu = m }
    on() {}
  }
  const electron = {
    app: {
      isPackaged: true,
      getPath: () => 'C:/fake-user-data',
      setPath: () => {},
      getVersion: () => '0.0.0',
      requestSingleInstanceLock: () => true,
      quit: () => { quitHit++ },
      whenReady: () => Promise.resolve(),
      on: (ev, cb) => { appEvents[ev] = cb }
    },
    BrowserWindow: FakeWin,
    Tray: FakeTray,
    Menu: {
      setApplicationMenu: (m) => menuCalls.push(m),
      buildFromTemplate: (tpl) => ({ tpl })
    },
    ipcMain: { handle: (name, fn) => { ipc[name] = fn } },
    shell: { openExternal: () => {}, openPath: () => Promise.resolve() },
    dialog: { showMessageBox: () => Promise.resolve({ response: 0 }) },
    clipboard: { readText: () => '' },
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: () => Buffer.from('enc'),
      decryptString: () => '{}'
    },
    session: { fromPartition: () => ({ cookies: { get: async () => [] } }) },
    screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) }
  }
  const stubs = {
    electron,
    fs: fsStub,
    path,
    url: require('url'),
    './deskPrefs': {
      PREFS_FILE: 'prefs.json',
      BOOL_KEYS: ['bubble'],
      loadPrefs: () => ({ ok: true, data: { bubble: false } }),
      savePrefs: () => ({ ok: true, data: {} }),
      clampPos: (p) => ({ x: p.x || 0, y: p.y || 0 })
    },
    './autoLaunch': { readLoginItem: () => ({ ok: true, supported: false }), applyLoginItem: () => ({ ok: true, enabled: false }) },
    './paths': { installEnv: () => {} },
    './backend': {
      LOG_PATH: 'C:/logs/b.log', SELF_LOG: 'C:/logs/s.log',
      ensure: async () => ({ ok: true, steps: [] }),
      startWatch: () => {}, stopWatch: () => {}, restart: async () => ({ ok: true })
    },
    './dist-watch': { createDistWatcher: () => ({ stop: () => {}, current: 'x' }) },
    './appMenu': appMenu,
    './qqplatform-guard': { isUrlAllowed: () => false, DEFAULT_URL: '' },
    './wxsearch-guard': { isUrlAllowed: () => false }
  }
  const sandbox = {
    module: { exports: {} }, exports: {},
    require: (name) => {
      if (Object.prototype.hasOwnProperty.call(stubs, name)) return stubs[name]
      throw new Error('未打桩的模块: ' + name)
    },
    __dirname: path.join(ROOT, 'desktop', 'electron'),
    process: { platform: 'win32', resourcesPath: 'C:/res', env: {}, execPath: 'node' },
    console, Buffer, Promise, JSON, String, Number, Array, Object, Math, RegExp, Error,
    Boolean, Date, Map, Set, isFinite, parseInt, parseFloat, setTimeout, setImmediate
  }
  vm.runInNewContext(src, sandbox, { filename: 'main.js' })
  const fire = (win, ev, wc) => {
    const list = wc ? win.wcListeners[ev] : win.listeners[ev]
    ;(list || []).forEach(f => f())
  }
  return { created, menuCalls, ipc, appEvents, fire, quit: () => quitHit }
}
const flush = () => new Promise(r => setImmediate(() => setImmediate(r)))

async function realRun() {
  const w = runMain(SRC.main)
  await flush()
  const loginWin = w.created[0]
  ok('R1 启动只创建了 1 个窗口，且是 frameless + 透明登录小窗',
    w.created.length === 1 && !!loginWin && loginWin.options.frame === false &&
    loginWin.options.transparent === true && loginWin.options.resizable === false,
    w.created.map(x => x.options))
  ok('R2 小窗显式置空自己的菜单（frameless 窗口不会有系统菜单栏）',
    loginWin.menu === null, { winMenu: loginWin.menu })
  ok('R3 小窗以 #/login?compact=1 载入（紧凑皮肤唯一入口）',
    /#\/login\?compact=1/.test(String(loginWin.loaded || '')), loginWin.loaded)
  ok('R4 主窗口在登录前根本不存在（不会露出标题栏/中文菜单）',
    !w.created.some(x => x.options && x.options.title === 'BOTbuddy'))

  // 启动判定：localStorage 无票据 → 显示登录小窗
  w.fire(loginWin, 'did-finish-load', true)
  await flush()
  ok('R5 启动读完 localStorage 无票据 → 小窗可见、仍无应用菜单',
    loginWin.visible === true && w.menuCalls[w.menuCalls.length - 1] === null)

  // 小窗还活着时读凭据：登录页 onLoad 的「记住密码」就发生在这个窗口里，
  // 旧版只认主窗口会把保存的密码读不回来（典型的「在小窗里登录就失效」）。
  const cred = await w.ipc['auth/credential-get']({ sender: loginWin.webContents })
  ok('R6 记住密码通道放行登录小窗（不是「非法调用来源」）',
    !!cred && cred.reason !== '非法调用来源', cred)

  // 登录成功：小窗上报 → 主窗口 + 中文菜单
  const r = await w.ipc['auth/state']({ sender: loginWin.webContents }, { loggedIn: true, token: 'tk' })
  await flush()
  const mainWin = w.created[1]
  // 🚨 2026-12-11 起「主窗口」不再是系统边框窗：用户要求菜单与品牌同一行，
  //    主窗口改 frame:false + 渲染层自绘标题栏（layout/TitleBar.tsx）。
  //    所以「带标题栏」的判据从 frame!==false 改成：不是那个透明小窗 + 渲染层真的画了 .qq-titlebar
  //    + preload 真的给了窗口按钮通道（三件缺一，用户就既没有系统按钮也没有自绘按钮）。
  const tbCss = fs.readFileSync(path.join(ROOT, 'desktop/src/layout/layout.css'), 'utf8')
  const tbPre = fs.readFileSync(path.join(ROOT, 'desktop/electron/preload.js'), 'utf8')
  ok('R7 auth/state(true) 真跑：回复成功、销毁小窗、创建带（自绘）标题栏的主窗口',
    !!(r && r.ok) && loginWin.destroyed === true && !!mainWin &&
    mainWin.options.title === 'BOTbuddy' && mainWin.options.transparent !== true &&
    mainWin.options.frame === false && tbCss.indexOf('.qq-titlebar') >= 0 &&
    /winMinimize:/.test(tbPre) && /winClose:/.test(tbPre),
    { r, destroyed: loginWin && loginWin.destroyed, main: mainWin && mainWin.options })
  const lastMenu = w.menuCalls[w.menuCalls.length - 1]
  ok('R8 登录成功才挂中文应用菜单（一级是「文件/编辑/视图/窗口/帮助」）',
    !!lastMenu && Array.isArray(lastMenu.tpl) &&
    lastMenu.tpl.map(x => x.label).join('/') === '文件/编辑/视图/窗口/帮助')
  w.fire(mainWin, 'ready-to-show')
  ok('R9 主窗口首帧就绪后显式 show（不会出现有进程无窗口）', mainWin.visible === true)

  // 退出登录：主窗口销毁 → 小窗回来
  const out = await w.ipc['auth/state']({ sender: mainWin.webContents }, { loggedIn: false })
  await flush()
  const loginWin2 = w.created[2]
  w.fire(loginWin2, 'did-finish-load', true)
  await flush()
  ok('R10 退出登录真跑：主窗口销毁、菜单清空、重新显示紧凑小窗',
    !!(out && out.ok) && mainWin.destroyed === true &&
    w.menuCalls[w.menuCalls.length - 1] === null &&
    !!loginWin2 && loginWin2.options.frame === false && loginWin2.visible === true,
    { out, destroyed: mainWin.destroyed, third: loginWin2 && loginWin2.options })
  // 退出后再重载小窗，不许被磁盘上残留的旧票据拉回主窗口
  const before = w.created.length
  w.fire(loginWin2, 'did-finish-load', true)
  await flush()
  ok('R10b 退出后重复加载小窗仍停在登录态（冷启动只判一次票据）',
    w.created.length === before && loginWin2.visible === true &&
    w.menuCalls[w.menuCalls.length - 1] === null, w.created.length)

  // 尺寸自适应与来源校验
  const sender = loginWin2.webContents
  const good = await w.ipc['login/resize']({ sender }, 520)
  const tooSmall = await w.ipc['login/resize']({ sender }, 100)
  const tooBig = await w.ipc['login/resize']({ sender }, 9999)
  const badSender = await w.ipc['login/resize']({ sender: { fake: true } }, 520)
  ok('R11 login/resize 真跑：合法高度生效、越界与非法来源一律拒绝',
    good.ok === true && loginWin2.size.h === 520 && loginWin2.size.w === 420 &&
    tooSmall.ok === false && tooBig.ok === false && badSender.ok === false,
    { good, tooSmall, tooBig, badSender, size: loginWin2.size })
  ok('R12 login/close 与 auth/state 都拒绝非本应用窗口的调用',
    (await w.ipc['login/close']({ sender: { fake: true } })) === false &&
    (await w.ipc['auth/state']({ sender: { fake: true } }, { loggedIn: true })).ok === false)

  // 启动已有票据：不应该再要求登录
  const w2 = runMain(SRC.main, { token: 'still_valid' })
  await flush()
  const bootLogin = w2.created[0]
  w2.fire(bootLogin, 'did-finish-load', true)
  await flush()
  ok('R13 启动已有 session_token → 直接切主窗口，不弹登录小窗',
    w2.created.length === 2 && bootLogin.destroyed === true &&
    w2.created[1].options.title === 'BOTbuddy' &&
    Array.isArray((w2.menuCalls[w2.menuCalls.length - 1] || {}).tpl),
    w2.created.map(x => x.options.title || 'login'))
}

/* ── 变异翻红 ─────────────────────────────────────────────────────────── */
function mutate(src, from, to) {
  const out = src.replace(from, to)
  ok('M0 变异替换生效自证 · ' + String(from).slice(0, 28), out !== src)
  return out
}

section('A. 静态契约：小窗 / 无菜单 / 紧凑皮肤 / 登录态切换')
ok('A1 main.js 建小窗：frameless + transparent + setMenu(null) + 紧凑 hash', compactWindowOk(SRC.main))
ok('A2 全局中文菜单只在已登录分支设置一次（守住旧中文菜单判据）',
  (SRC.main.match(/Menu\.setApplicationMenu\(buildAppMenu\(\)\)/g) || []).length === 1 &&
  /authLoggedIn\) \{\s*Menu\.setApplicationMenu\(buildAppMenu\(\)\)/.test(SRC.main))
ok('A3 三个新增 IPC 都做尺寸/来源校验', ipcOk(SRC.main))
ok('A4 记住密码仍只放行主窗口 / 登录小窗，三处调用点不变', credOk(SRC.main))
ok('A5 preload 暴露 loginResize / loginClose / authChanged', preloadOk(SRC.preload))
ok('A6 登录页紧凑模式：compact 数据、自适应高度、关闭按钮、登录成功上报', loginPageOk(SRC.login))
ok('A7 CSS：html/body/app-shell 透明、卡片贴边、可拖动、输入可点', cssOk(SRC.css))
ok('A8 普通 /login 的 480px 渐变单栏卡原样保留（兜底不破）',
  /width: min\(480px, 100%\)/.test(SRC.css) && /--lg-bg: linear-gradient/.test(SRC.css))
ok('A9 退出登录通知主进程切回小窗', sessionOk(SRC.session))
ok('A11 票据可靠性：冷启动只判一次、退出先删票、主窗口兜底注入', reliabilityOk(SRC.main))
ok('A12 窗口高度在紧凑样式生效后复测（卡片下方不留空白）', fitOk(SRC.login))
ok('A10 旧硬契约仍在：h2 标题 / 忘记密码？/ 三段视图',
  /<h2>BOTbuddy 智能工作平台<\/h2>/.test(SRC.login) &&
  /忘记密码？/.test(SRC.login) && /tab: 'recover'/.test(SRC.login))

section('B. vm 真跑主进程：启动 → 登录 → 退出 → 自适应尺寸')
realRun().then(() => {
  section('C. 变异翻红')
  ok('C1 把 frame 改回 true → A1 翻红', !compactWindowOk(mutate(SRC.main, 'frame: false, transparent: true', 'frame: true, transparent: true')))
  ok('C2 删掉 loginWindow.setMenu(null) → A1 翻红', !compactWindowOk(mutate(SRC.main, 'loginWindow.setMenu(null)', '')))
  ok('C3 紧凑模式改回渐变满屏底 → A7 翻红',
    !cssOk(mutate(SRC.css, '  background: transparent;\n  align-items: stretch;', '  background: var(--lg-bg);\n  align-items: stretch;')))
  ok('C4 登录成功不上报主进程 → A6 翻红',
    !loginPageOk(mutate(SRC.login, 'this._notifyAuth(true, r.data.token)', '')))
  ok('C5 退出登录不通知主进程 → A9 翻红',
    !sessionOk(mutate(SRC.session, 'api.authChanged(false)', '')))
  ok('C6 preload 去掉 loginResize → A5 翻红',
    !preloadOk(mutate(SRC.preload, "loginResize: (h) => ipcRenderer.invoke('login/resize', h),", '')))
  ok('C7 凭据通道重新只认主窗口 → A4 翻红',
    !credOk(mutate(SRC.main, 'return fromMain || fromLogin', 'return fromMain')))
  ok('C8 关闭按钮无条件渲染（普通登录页也会冒出一个 ×）→ A6 翻红',
    !loginPageOk(mutate(SRC.login, "{d.compact && <button className=\"login-close\"", "<button className=\"login-close\"")))
  ok('C10 去掉「冷启动只判一次」→ A11 翻红',
    !reliabilityOk(mutate(SRC.main, 'if (bootChecked) { loginWindow.show(); loginWindow.focus(); return }', '')))
  ok('C11 退出时不先删票据 → A11 翻红',
    !reliabilityOk(mutate(SRC.main, "localStorage.removeItem('session_token')", "localStorage.getItem('session_token')")))
  ok('C12 去掉下一帧复测 → A12 翻红',
    !fitOk(mutate(SRC.login, 'requestAnimationFrame(report)', 'report()')))
  ok('C13 尺寸调整退回 setSize（缩小失效）→ A3 翻红',
    !ipcOk(mutate(SRC.main, 'loginWindow.setBounds({ x: b.x, y: b.y, width: LOGIN_WIN.width, height }, false)', 'loginWindow.setSize(LOGIN_WIN.width, height, false)')))

  // 真跑变异：把登录成功分支改成不可达
  const broken = mutate(SRC.main, '  if (authLoggedIn) {\n    Menu.setApplicationMenu', '  if (false) {\n    Menu.setApplicationMenu')
  return realBroken()
  function realBroken() {
    return new Promise(resolve => {
      const w = runMain(broken)
      flush().then(async () => {
        const lw = w.created[0]
        w.fire(lw, 'did-finish-load', true)
        await flush()
        await w.ipc['auth/state']({ sender: lw.webContents }, { loggedIn: true })
        await flush()
        ok('C9 真跑变异：登录成功分支不可达 → 不再创建主窗口（R6 判据翻红）',
          w.created.length === 1, w.created.length)
        resolve()
      })
    })
  }
}).then(() => {
  console.log('\n========================================')
  console.log('结果：' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) { console.log('失败项：\n  - ' + bad.join('\n  - ')); process.exitCode = 1 }
}).catch(e => {
  console.error('守卫自身异常：', e && e.stack)
  process.exitCode = 1
})
