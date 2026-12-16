// BOTbuddy 桌面版 - Electron 主进程（Windows 目标）
// 职责：窗口、单实例锁、托盘、自动更新钩子、把渲染进程请求代理到自托管 API。
const { app, BrowserWindow, Tray, Menu, ipcMain, shell, dialog, clipboard, safeStorage, session, screen } = require('electron')
const fs = require('fs')
const path = require('path')
const { pathToFileURL } = require('url')
// 桌面增强：偏好读写 + 开机自启封装（都在裸 Node 可真跑，守卫会测）
const deskPrefs = require('./deskPrefs')
const autoLaunch = require('./autoLaunch')
// 桌面机器人小宠：常驻无边框小窗 + 本地状态机（纯函数真源，见 electron/petCore.js）
const petCore = require('./petCore')
// 花友游戏桌面小窗：窗口状态真源（visible/pos/size），玩法数据在后端 garden_runtime_state
const gardenWinCore = require('./gardenWinCore')
// 🚨 打包改造：必须在 require('./backend') 之前安装路径环境变量。
// backend.js 在 require 时就按 env 固化 ROOT/DATA/SERVER（见 backend.js:17-25），
// 晚于此行注入会导致打包态仍按仓库相对路径找 server → 安装后起不来。
require('./paths').installEnv()
const backend = require('./backend')
const { createDistWatcher } = require('./dist-watch')
const appMenu = require('./appMenu')
const qqGuard = require('./qqplatform-guard')
const wxGuard = require('./wxsearch-guard')
// 桌面端自动更新（无业务服务器：只读软件平台静态清单）。编排层注入真实依赖，纯逻辑在 updater.js。
const updaterHost = require('./updaterHost')

const isDev = !app.isPackaged
// 只有显式给了 dev server 才走热更新（vite 在跑）；否则一律加载 dist/index.html。
// 旧写法按 isDev 就 loadURL(5173)，而 `vite build && electron .` 并没有起 dev server ⇒ 白屏。
const DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL || ''
// 后端地址不在这里硬编码：由 preload 注入 window.botApi.baseUrl（见 electron/preload.js）

let mainWindow = null
let tray = null
let distWatcher = null
let orbWindow = null          // 气泡悬浮球 / 信息浮窗：同一个无边框窗口的两种尺寸形态
let petWindow = null          // 机器人小宠：常驻桌面的无边框小窗（球态 / 面板态两种尺寸）
let gardenWindow = null       // 花友游戏：常驻桌面的花园小窗（?win=garden，与 /garden 页同源）
let loginWindow = null        // 未登录时的紧凑登录小窗（frameless / 透明 / 无菜单）
let authLoggedIn = false      // 主进程侧的登录态镜像；真源仍是渲染层 localStorage 的 session_token
let authToken = ''            // 登录成功时前端交来的票据，用于给新建主窗口兜底注入
let bootChecked = false       // 冷启动只读一次票据；退出后再建小窗不许被旧票据拉回主窗口
// 登录小窗固定宽度，高度由页面内容通过 login/resize 上报，避免「卡片外一大片白底」。
const LOGIN_WIN = { width: 420, height: 480, minH: 360, maxH: 820 }

// ── 统一应用图标 ─────────────────────────────────────────────────────────
// 所有窗口（主窗口 / 悬浮球）与托盘共用同一枚 BOTbuddy logo（assets/icon.ico）。
// 🚨 Windows 上 BrowserWindow 不设 icon 会显示 Electron 默认的「蓝色原子」图标
//    （即用户截图那个）——必须显式传入，任务栏/标题栏/Alt-Tab 才会用品牌 logo。
// 开发态 <desktop>/assets/icon.ico；打包态 extraResources 放到 <resources>/assets/icon.ico。
// 不能只按 __dirname 找 —— asar 内 __dirname=app.asar/electron，图标不在 asar 里。
function appIconPath() {
  const devIcon = path.join(__dirname, '../assets/icon.ico')
  const resIcon = path.join(process.resourcesPath || path.join(__dirname, '..'), 'assets', 'icon.ico')
  return fs.existsSync(devIcon) ? devIcon : resIcon
}

// ── 桌面增强：偏好真源 ─────────────────────────────────────────────────────
// 配置文件放 userData，与凭据文件同目录但独立；只存布尔开关与坐标，无敏感信息。
function prefsFile() { return path.join(app.getPath('userData'), deskPrefs.PREFS_FILE) }
function readPrefs() { return deskPrefs.loadPrefs(prefsFile(), fs, path) }
function writePrefs(data) { return deskPrefs.savePrefs(prefsFile(), data, fs, path) }
function curPrefs() { return readPrefs().data }

// 悬浮球窗口来源校验：只接受自己的渲染进程，主窗口/来宾页一律拒绝。
function orbGuard(event) {
  return !!orbWindow && !orbWindow.isDestroyed() && event.sender === orbWindow.webContents
}
function orbAlive() { return !!orbWindow && !orbWindow.isDestroyed() }

function workArea() {
  try { return screen.getPrimaryDisplay().workArea } catch (e) { return { x: 0, y: 0, width: 1920, height: 1080 } }
}

// 球态 72×72，展开浮窗 320×420；两种尺寸共用同一窗口，切换不重建（避免闪烁/丢状态）。
const ORB_BALL = { width: 72, height: 72 }
const ORB_PANEL = { width: 320, height: 420 }

function notifyOrbState() {
  if (!orbAlive()) return
  try {
    orbWindow.webContents.send('orb/state', {
      expanded: !!curPrefs().bubbleExpanded,
      floating: !!curPrefs().floatWindow,
      bubble: !!curPrefs().bubble
    })
  } catch (e) {}
}

/** 创建悬浮球窗口；已存在则按当前偏好纠正显示/尺寸/位置，不重复创建。 */
function createOrb() {
  const p = curPrefs()
  if (!p.bubble) { if (orbAlive()) orbWindow.hide(); return }
  if (orbAlive()) { syncOrbGeometry(p); orbWindow.show(); notifyOrbState(); return }

  orbWindow = new BrowserWindow({
    width: ORB_BALL.width, height: ORB_BALL.height,
    minWidth: ORB_BALL.width, minHeight: ORB_BALL.height,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,             // 拖拽由渲染层 mouse + IPC setPosition 精确控制
    alwaysOnTop: true,
    skipTaskbar: true,
    fullscreenable: false,
    backgroundColor: '#00000000',
    icon: appIconPath(),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.js')
    }
  })
  const orbHtml = path.join(__dirname, '../dist/index.html')
  if (DEV_SERVER_URL) orbWindow.loadURL(DEV_SERVER_URL + '?win=orb')
  else orbWindow.loadFile(orbHtml, { query: { win: 'orb' } })
  orbWindow.setAlwaysOnTop(true, 'screen-saver')
  syncOrbGeometry(p)
  orbWindow.once('ready-to-show', () => { if (orbAlive()) { orbWindow.show(); notifyOrbState() } })
  orbWindow.on('closed', () => { orbWindow = null })
}

/** 按偏好同步窗口尺寸与位置（位置钳制在工作区内）。 */
function syncOrbGeometry(p) {
  if (!orbAlive()) return
  const pref = p || curPrefs()
  const size = pref.bubbleExpanded ? ORB_PANEL : ORB_BALL
  const wa = workArea()
  const pos = deskPrefs.clampPos({
    x: pref.bubblePos ? pref.bubblePos.x : undefined,
    y: pref.bubblePos ? pref.bubblePos.y : undefined,
    w: size.width, h: size.height
  }, wa)
  orbWindow.setSize(size.width, size.height, false)
  orbWindow.setPosition(pos.x, pos.y)
}

/** 悬浮球开关变化：开则创建/显示，关则隐藏（不销毁，保留位置与状态）。 */
function applyBubble(enabled) {
  if (enabled) createOrb()
  else if (orbAlive()) orbWindow.hide()
  notifyOrbState()
}

// ── 机器人小宠：常驻桌面窗口（2026-12-16）─────────────────────────────
// 独立于悬浮球：位置/状态存 pet-state.json（userData），默认常驻显示。
// 球态紧凑、面板态展开；拖拽由渲染层 mouse + IPC 增量平移，坐标主进程钳制。
const PET_BALL = { width: 112, height: 126 }
const PET_PANEL = { width: 300, height: 408 }
function petFile() { return path.join(app.getPath('userData'), petCore.STATE_FILE) }
function readPet() { return petCore.loadPetState(petFile(), fs, path, Date.now()) }
function writePet(data) { return petCore.savePetState(petFile(), data, fs, path) }
function petAlive() { return !!petWindow && !petWindow.isDestroyed() }
function petGuard(event) {
  return !!petWindow && !petWindow.isDestroyed() && event.sender === petWindow.webContents
}
function notifyPet() {
  if (!petAlive()) return
  try { petWindow.webContents.send('pet/state', readPet().data) } catch (e) {}
}
// 小宠可见性变更广播：设置页开关 / 悬浮球快捷按钮 / 托盘 / 面板收进托盘都会走到这里。
// 只发信号，各端自行回读 pet/visible 真源，避免跨窗口传脏数据（与 garden/changed 同范式）。
function notifyPetVisible() {
  const at = Date.now()
  try { if (windowAlive() && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('pet/visible-changed', { at }) } catch (e) {}
  try { if (orbAlive()) orbWindow.webContents.send('pet/visible-changed', { at }) } catch (e) {}
  try { if (petAlive()) petWindow.webContents.send('pet/visible-changed', { at }) } catch (e) {}
}
function petGeometry(state) {
  const p = state || readPet().data
  return p.expanded ? PET_PANEL : PET_BALL
}
function syncPetGeometry(state) {
  if (!petAlive()) return
  const p = state || readPet().data
  const size = petGeometry(p)
  const wa = workArea()
  const pos = petCore.clampPetPos({
    x: p.pos ? p.pos.x : undefined,
    y: p.pos ? p.pos.y : undefined,
    w: size.width, h: size.height
  }, wa)
  petWindow.setSize(size.width, size.height, false)
  petWindow.setPosition(pos.x, pos.y)
}

/** 创建小宠常驻窗；已存在则纠正几何并显示。visible=false 时只隐藏不销毁。 */
function createPet() {
  const loaded = readPet()
  if (!loaded.ok) console.warn('[pet] ' + loaded.reason)
  const p = loaded.data
  if (!p.visible) { if (petAlive()) petWindow.hide(); return }
  if (petAlive()) { syncPetGeometry(p); petWindow.show(); notifyPet(); return }

  petWindow = new BrowserWindow({
    width: PET_BALL.width, height: PET_BALL.height,
    minWidth: 112, minHeight: 126,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,             // 拖拽由渲染层 mouse + IPC setPosition 精确控制
    alwaysOnTop: true,
    skipTaskbar: true,
    fullscreenable: false,
    backgroundColor: '#00000000',
    icon: appIconPath(),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.js')
    }
  })
  const petHtml = path.join(__dirname, '../dist/index.html')
  if (DEV_SERVER_URL) petWindow.loadURL(DEV_SERVER_URL + '?win=pet')
  else petWindow.loadFile(petHtml, { query: { win: 'pet' } })
  petWindow.setAlwaysOnTop(true, 'screen-saver')
  syncPetGeometry(p)
  petWindow.once('ready-to-show', () => { if (petAlive()) { petWindow.show(); notifyPet() } })
  petWindow.on('closed', () => { petWindow = null })
}

/** 显示/隐藏小宠（托盘、面板按钮共用）；隐藏只改 visible 不销毁窗口。 */
function applyPetVisible(visible) {
  const loaded = readPet()
  const p = loaded.data
  p.visible = !!visible
  const saved = writePet(p)
  if (visible) createPet()
  else if (petAlive()) petWindow.hide()
  notifyPet()
  if (saved.ok) notifyPetVisible()
  return saved
}

// ── 花友游戏桌面小窗（2026-12-16）────────────────────────────────────────
// 与 /garden 软件内页共用同一个 GardenGame 组件与后端 gardenGame/* 真源；
// 这里只管窗口形态（visible / 几何 / 托盘开关），不碰花园数据。
function gardenFile() { return path.join(app.getPath('userData'), gardenWinCore.STATE_FILE) }
function readGardenWin() { return gardenWinCore.loadState(gardenFile(), fs, path, Date.now()) }
function writeGardenWin(data) { return gardenWinCore.saveState(gardenFile(), data, fs, path) }
function gardenAlive() { return !!gardenWindow && !gardenWindow.isDestroyed() }
function gardenGuard(event) {
  return !!gardenWindow && !gardenWindow.isDestroyed() && event.sender === gardenWindow.webContents
}
function syncGardenGeometry(state) {
  if (!gardenAlive()) return
  const g = state || readGardenWin().data
  const size = g.size || gardenWinCore.DEFAULT_SIZE
  const pos = gardenWinCore.clampGardenPos(g.pos, workArea(), size)
  gardenWindow.setSize(size.width, size.height, false)
  gardenWindow.setPosition(pos.x, pos.y)
}

/** 创建花园常驻小窗；已存在则纠正几何并显示。visible=false 时只隐藏不销毁。 */
function createGarden() {
  const loaded = readGardenWin()
  if (!loaded.ok) console.warn('[garden-win] ' + loaded.reason)
  const g = loaded.data
  if (!g.visible) { if (gardenAlive()) gardenWindow.hide(); return }
  if (gardenAlive()) { syncGardenGeometry(g); gardenWindow.show(); return }
  gardenWindow = new BrowserWindow({
    width: g.size.width, height: g.size.height,
    minWidth: gardenWinCore.MIN_W, minHeight: gardenWinCore.MIN_H,
    frame: false,
    transparent: true,
    resizable: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    fullscreenable: false,
    backgroundColor: '#00000000',
    icon: appIconPath(),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.js')
    }
  })
  const gardenHtml = path.join(__dirname, '../dist/index.html')
  if (DEV_SERVER_URL) gardenWindow.loadURL(DEV_SERVER_URL + '?win=garden')
  else gardenWindow.loadFile(gardenHtml, { query: { win: 'garden' } })
  gardenWindow.setAlwaysOnTop(true, 'screen-saver')
  syncGardenGeometry(g)
  gardenWindow.once('ready-to-show', () => { if (gardenAlive()) gardenWindow.show() })
  gardenWindow.on('closed', () => { gardenWindow = null })
}

/** 显示/隐藏花园小窗（托盘、设置页、软件内页共用）；隐藏只改 visible 不销毁。 */
function applyGardenVisible(visible) {
  const loaded = readGardenWin()
  const g = loaded.data
  g.visible = !!visible
  const saved = writeGardenWin(g)
  if (visible) createGarden()
  else if (gardenAlive()) gardenWindow.hide()
  return saved
}

// ── 登录小窗（2026-12-10 用户口径）──────────────────────────────────────
// 「登录不需要窗口标题栏/菜单栏，只保留中间小窗口，周围的白色也不需要」。
// 做法：未登录时**只**创建一个 frameless 透明小窗（无系统标题栏、无菜单、
// 页面只有一张贴边表单卡），主窗口等登录成功后才创建；两者从不同时显示。
function loginAlive() {
  return !!loginWindow && !loginWindow.isDestroyed()
}
function loginIndexFile() { return path.join(__dirname, '../dist/index.html') }
function loadLoginPage() {
  if (!loginAlive()) return
  // 显式拼 file:// URL：loadFile 的 hash 参数在不同 Electron 版本对前导 # 的处理不一致，
  // 这里直接写死 hash，保证 HashRouter 一定收到 /login?compact=1。
  const target = DEV_SERVER_URL
    ? DEV_SERVER_URL + '#/login?compact=1'
    : pathToFileURL(loginIndexFile()).href + '#/login?compact=1'
  loginWindow.loadURL(target)
}
function createLoginWindow() {
  if (loginAlive()) { loginWindow.show(); loginWindow.focus(); return }
  loginWindow = new BrowserWindow({
    width: LOGIN_WIN.width, height: LOGIN_WIN.height,
    minWidth: LOGIN_WIN.width, maxWidth: LOGIN_WIN.width,
    minHeight: LOGIN_WIN.minH, maxHeight: LOGIN_WIN.maxH,
    resizable: false, maximizable: false, fullscreenable: false,
    frame: false, transparent: true,
    backgroundColor: '#00000000',
    center: true, show: false, skipTaskbar: false,
    icon: appIconPath(),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.js')
    }
  })
  // frameless 窗口没有系统菜单栏，再显式置空一次，杜绝全局应用菜单被挂上去。
  loginWindow.setMenu(null)
  loadLoginPage()
  // 启动时判登录态：票据真源在渲染层 localStorage，已有票据直接进主窗口。
  // 🚨 只在冷启动判一次：退出登录时主窗口刚被销毁，未落盘的 removeItem 可能丢，
  //    若每次建小窗都重读磁盘上的旧票据，界面会被立刻拉回主窗口（无限来回切）。
  loginWindow.webContents.once('did-finish-load', () => {
    if (!loginAlive()) return
    console.log('[auth] login did-finish-load bootChecked=' + bootChecked)
    if (bootChecked) { loginWindow.show(); loginWindow.focus(); return }
    bootChecked = true
    loginWindow.webContents.executeJavaScript("localStorage.getItem('session_token') || ''")
      .then(t => { authToken = String(t || '').trim(); console.log('[auth] boot tokenLen=' + authToken.length); applyAuthState(!!authToken) })
      .catch(() => applyAuthState(false))
  })
  loginWindow.on('closed', () => { loginWindow = null })
}

// 唯一的登录态切换入口：未登录 → 紧凑小窗，已登录 → 主窗口 + 中文菜单。
// ⚠️ 「设置应用菜单」这句调用在本文件里只能出现一次：verify-desktop-menu-zh.js
//    的 C1 变异只替换第一处，写两处会让「去掉菜单就翻红」的判据失效。
function applyAuthState(loggedIn, reset) {
  console.log('[auth] applyAuthState', !!loggedIn, 'reset=' + !!reset, 'main=' + windowAlive(), 'login=' + loginAlive())
  authLoggedIn = !!loggedIn
  if (authLoggedIn) {
    Menu.setApplicationMenu(buildAppMenu())
    if (loginAlive()) { loginWindow.hide(); loginWindow.destroy() }
    loginWindow = null
    if (!windowAlive()) createMainWindow()
    else { mainWindow.show(); mainWindow.focus() }
  } else {
    Menu.setApplicationMenu(null)
    if (windowAlive()) { mainWindow.hide(); mainWindow.destroy() }
    mainWindow = null
    if (!loginAlive()) createLoginWindow()
    else {
      if (reset) loadLoginPage()
      loginWindow.show(); loginWindow.focus()
    }
  }
}

function createWindow() {
  if (authLoggedIn) { createMainWindow(); return }
  createLoginWindow()
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 800,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#0f0f23',
    title: 'BOTbuddy',
    icon: appIconPath(),
    // 自绘标题栏（2026-12-11 用户要求）：系统标题栏会把「图标 + BOTbuddy」画成一行、
    // 原生菜单栏（文件/编辑/视图/窗口/帮助）再单独占一行。用户要求菜单与品牌**同一行**，
    // 所以改 frameless，由渲染层 layout/TitleBar.tsx 画这一条；菜单项点开时仍弹
    // 主进程的同一份原生子菜单（见下面的 menu/popup），快捷键与 role 语义完全不变。
    frame: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      // 「QQ 开放平台工作台」用 <webview> 承载腾讯官方登录页；默认关闭，此处显式开启。
      // 普通 iframe 会被 X-Frame-Options / frame-ancestors 拦截，webview 是独立浏览上下文。
      webviewTag: true,
      preload: path.join(__dirname, 'preload.js')
    }
  })

  // 最大化状态要回推给渲染层（标题栏的「最大化 / 向下还原」图标跟着换）
  const pushWinState = () => {
    if (!windowAlive()) return
    try { mainWindow.webContents.send('win/state', { maximized: mainWindow.isMaximized() }) } catch (e) { /* 窗口正在销毁 */ }
  }
  mainWindow.on('maximize', pushWinState)
  mainWindow.on('unmaximize', pushWinState)

  if (DEV_SERVER_URL) mainWindow.loadURL(DEV_SERVER_URL)
  else mainWindow.loadFile(path.join(__dirname, '../dist/index.html'))

  // 兜底：两个窗口的 file:// 存储若因窗口销毁/落盘时序不同步，新主窗口会读到旧票据
  // 或空票据 ⇒ 一进来就跳登录页。这里按登录成功时前端交来的票据校正一次，
  // 只有真不一致才注入并重载（正常情况下零刷新）。
  mainWindow.webContents.once('did-finish-load', async () => {
    if (!windowAlive() || !authToken) return
    try {
      const cur = await mainWindow.webContents.executeJavaScript("localStorage.getItem('session_token') || ''")
      if (String(cur || '') !== authToken) {
        await mainWindow.webContents.executeJavaScript(`localStorage.setItem('session_token', ${JSON.stringify(authToken)})`)
        mainWindow.webContents.reloadIgnoringCache()
      }
    } catch (e) { /* 读取失败不阻断主窗口显示 */ }
  })

  // 🚨 必须显式 show：若启动器把 SW_HIDE 塞进 STARTUPINFO（旧 launch.vbs 的坑），
  //    BrowserWindow 会「有进程无窗口」，首次双击看着像没启动，二次双击才因
  //    second-instance 的 show() 显形。这里首帧就绪后强制显示，杜绝该类回归。
  mainWindow.once('ready-to-show', () => {
    if (windowAlive()) {
      mainWindow.show()
      mainWindow.focus()
    }
  })

  // 外链在系统浏览器打开，避免脱离应用
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url)
    return { action: 'deny' }
  })

  // 来宾页面（QQ 开放平台）安全基线：不注入任何 preload、不给 Node、上下文隔离，
  // 且只允许加载白名单内的官方地址。渲染进程即使被 XSS 也不能造出越权 webview。
  mainWindow.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    webPreferences.nodeIntegration = false
    webPreferences.contextIsolation = true
    webPreferences.sandbox = true
    delete webPreferences.preload
    if (params.src && !qqGuard.isUrlAllowed(params.src) && !wxGuard.isUrlAllowed(params.src)) event.preventDefault()
  })

  // 资料卡小窗跟着主窗口走：移动/缩放时重新贴边，最小化/隐藏/关闭时一起收掉。
  // 🚨 用 'move'/'resize' 而不是 'moved'：拖动过程中也要跟手，否则卡片会在原地「掉队」。
  const followCard = () => { if (cardAlive()) placeCardWindow() }
  mainWindow.on('move', followCard)
  mainWindow.on('resize', followCard)
  mainWindow.on('minimize', () => closeCardWindow('主窗最小化'))
  mainWindow.on('hide', () => closeCardWindow('主窗隐藏'))

  // 🚨 必须置空：窗口关掉后 app 仍活着（见 window-all-closed 的托盘保活），
  //    不清引用就会指着一个已销毁的对象。后果是「关窗后再点图标毫无反应」——
  //    second-instance 里 mainWindow.show() 对 destroyed 窗口是静默无效的。
  mainWindow.on('closed', () => { closeCardWindow('主窗关闭'); mainWindow = null })
}

// 窗口是否还「能用来显示」：null / 已销毁 都不行
function windowAlive() {
  return !!mainWindow && !mainWindow.isDestroyed()
}

// 把窗口叫到前台；没有可用窗口就重建（关过窗再启动的关键路径）。
// 未登录时叫醒的是登录小窗，绝不把带菜单的大窗口亮出来。
function focusOrCreate() {
  if (!authLoggedIn) {
    if (!loginAlive()) { createLoginWindow(); return }
    if (loginWindow.isMinimized()) loginWindow.restore()
    loginWindow.show()
    loginWindow.focus()
    return
  }
  if (!windowAlive()) { createMainWindow(); return }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

// Windows 单实例：避免重复启动多个窗口。
// 🚨 单实例锁按 app.getPath('userData') 判定，Chromium 的 --user-data-dir **不改变**它
//    （改的只是 profile 目录）⇒ 想开一个隔离实例做真机验证，必须显式改 userData。
//    BB_USER_DATA 就是给验证用的显式钩子：只在设置了该环境变量时生效，
//    正常启动完全不受影响；不设它就等于没有这段代码。
if (process.env.BB_USER_DATA) {
  try { app.setPath('userData', process.env.BB_USER_DATA) }
  catch (e) { console.warn('[boot] BB_USER_DATA 设置失败：' + (e && e.message)) }
}
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) { app.quit() }
else {
  app.on('second-instance', () => { focusOrCreate() })
  app.whenReady().then(async () => {
    // 🚨 先确保「MongoDB + 后端」就绪再开窗口。
    //    之前后端只由 launch.bat 顺手拉起，进程一死窗口就只剩「网络请求失败」，
    //    列表全空（看着像「数据没了」）。已在跑时这个检查只要几十毫秒。
    const boot = await backend.ensure({ mongoTimeout: 25000, apiTimeout: 20000 })
    createWindow()
    // 菜单由 applyAuthState 按登录态决定：未登录的小窗不挂任何菜单，
    // 登录成功后的主窗口才挂中文菜单（避免在登录界面露出标题栏那排字）。
    createTray()
    // 桌面增强：偏好里的悬浮球开关若为开，启动即恢复；自启状态只回读不重写
    // （写注册表是用户显式操作，启动过程绝不擅自改系统设置）。
    const deskLoad = readPrefs()
    if (!deskLoad.ok) console.warn('[desk] ' + deskLoad.reason)
    if (deskLoad.data.bubble) createOrb()
    // 机器人小宠：默认常驻显示（visible 存于 pet-state.json，只有用户主动关闭才不显示）。
    // 放在后端就绪之后，保证小宠面板若读状态也不受后端未起影响（本地状态机不依赖后端）。
    createPet()
    // 花友花园小窗：默认常驻显示（visible 存于 garden-window-state.json，只有用户主动关闭才不显示）。
    // 与机器人小宠一样启动即在桌面；花园数据仍在后端，本地状态机只管窗口显隐 / 位置。
    createGarden()
    backend.startWatch()
    startupUpdateCheck()
    setupUiHotReload()
    if (!boot.ok) {
      const opts = {
        type: 'error',
        title: '后端未能启动',
        message: '数据库或后端服务启动失败：' + (boot.reason || '未知原因'),
        detail: (boot.steps || []).map((s) => s.name + '：' + s.note).join('\n') +
          '\n\n排查日志：\n' + backend.LOG_PATH + '\n' + backend.SELF_LOG,
        buttons: ['知道了']
      }
      // 未登录时主窗口还不存在，第一个参数不能传 null/undefined。
      const p = windowAlive() ? dialog.showMessageBox(mainWindow, opts) : dialog.showMessageBox(opts)
      p.catch(() => {})
    }
    // 自动更新（electroen-updater）在打包后启用，dev 下跳过
    if (!isDev) setupAutoUpdater()
  })
}

// 内嵌浏览器会话守卫：只对 webview 类型的 WebContents 生效，绝不碰主窗口。
// wxGuests：按来宾当前 URL 判定它是不是「微信文章搜索」页，不采信渲染进程自报。
const wxGuests = new Set()
function isWxGuest(contents) {
  if (wxGuests.has(contents.id)) return true
  try { return wxGuard.isUrlAllowed(contents.getURL()) } catch (e) { return false }
}

// 站外链接被拦截时只通知主窗口渲染层；窗口不存在就静默丢弃，不抛异常。
function notifyWx(text) {
  if (!windowAlive()) return
  try { mainWindow.webContents.send('wxsearch/notice', { text: String(text || '') }) } catch (e) {}
}
function blockedWxText(url) {
  return '已拦截站外链接（不在微信 / 搜狗域名内），页面仍留在软件内：' +
    String(url || '').slice(0, 120) + '；确需访问请点「系统浏览器打开」。'
}

// 搜狗来宾点文章结果：白名单内回到同一个 webview 打开，不弹新窗、不跳系统浏览器。
// 显式 loadURL 不触发 will-navigate，所以主进程必须自己再判一次白名单（唯一判据）。
function wxPopup(contents, url) {
  if (wxGuard.isUrlAllowed(url)) {
    setImmediate(() => {
      try {
        if (!contents.isDestroyed()) {
          const p = contents.loadURL(url)
          if (p && typeof p.catch === 'function') p.catch(() => {})
        }
      } catch (e) {}
    })
  } else {
    notifyWx(blockedWxText(url))
  }
  return { action: 'deny' }
}

// 页内导航到站外：搜狗来宾留在应用内并提示；QQ 来宾沿用原来的系统浏览器出口。
function navigateOut(contents, url) {
  if (isWxGuest(contents)) { notifyWx(blockedWxText(url)); return }
  shell.openExternal(url)
}

app.on('web-contents-created', (_event, contents) => {
  if (contents.getType() !== 'webview') return

  contents.on('did-navigate', (_e, url) => {
    if (wxGuard.isUrlAllowed(url)) wxGuests.add(contents.id)
  })
  contents.on('destroyed', () => { wxGuests.delete(contents.id) })

  // 页面内导航：QQ 官方链路照旧；搜狗来宾只放行自己的白名单，站外一律拦截不跳出软件
  contents.on('will-navigate', (event, url) => {
    if (qqGuard.isUrlAllowed(url)) return
    if (isWxGuest(contents) && wxGuard.isUrlAllowed(url)) return
    event.preventDefault()
    navigateOut(contents, url)
  })

  // 弹窗：搜狗文章结果多为 target=_blank，白名单内回到同一个 webview 打开，
  // 站外链接拦截并提示；绝不在应用内开一个没有导航守卫的新窗口。
  contents.setWindowOpenHandler(({ url }) => {
    if (isWxGuest(contents)) return wxPopup(contents, url)
    if (!qqGuard.isUrlAllowed(url)) {
      shell.openExternal(url)
      return { action: 'deny' }
    }
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true }
      }
    }
  })
})

app.on('window-all-closed', () => {
  // 桌面端默认最小化到托盘而非退出（关窗 = 收进托盘，定时任务在后端 Express 进程里，
  // 不受影响）。关窗后再次双击图标会走 second-instance → focusOrCreate() 重建窗口。
  // 🚨 兜底：托盘没建起来（如 assets/icon.ico 缺失）就不能留一个「隐身进程」——
  //    那种情况下用户既看不到窗口也看不到托盘图标，只能去任务管理器杀。
  if (process.platform !== 'darwin' && !tray) app.quit()
})
app.on('activate', () => { focusOrCreate() })

// ── 应用菜单（中文）─────────────────────────────────────────────────────
// 模板本身在 electron/appMenu.js（纯数据、可离线断言），这里只做「取目录 + 建菜单」。
// 不设置应用菜单时 Electron 会挂英文默认菜单（File / Edit / View / Window / Help）。
function buildAppMenu() {
  const dataDir = (() => { try { return app.getPath('userData') } catch (e) { return '' } })()
  const logDir = backend.LOG_PATH ? path.dirname(backend.LOG_PATH) : ''
  const openDir = (which) => {
    const dir = which === 'log' ? logDir : dataDir
    if (dir) shell.openPath(dir).catch(() => {})
  }
  const about = () => {
    const opts = {
      type: 'info',
      title: '关于 BOTbuddy',
      message: 'BOTbuddy',
      detail: '版本 ' + app.getVersion() + '\n本机桌面端：QQ 机器人管理工具',
      buttons: ['知道了']
    }
    // 不能把 undefined 当第一个参数传：Electron 靠「第一个参数是不是 BrowserWindow」分流，
    // 显式传 undefined 可能被当成 options，弹窗就废了。
    const p = windowAlive()
      ? dialog.showMessageBox(mainWindow, opts)
      : dialog.showMessageBox(opts)
    p.catch(() => {})
  }
  // 「检查更新」：菜单点击 → 主进程检查 → 结果推给主窗口弹窗（窗口没开则沿用关于弹窗提示）。
  const checkUpdate = () => {
    const host = require('./updaterHost')
    host.check({
      fetchImpl: (u, init) => fetch(u, init), AbortController,
      fs, path, configPath: updateConfigPath(),
      userDataDir: app.getPath('userData'),
      currentVersion: app.getVersion(), hasInstaller: true
    }).then((r) => {
      if (windowAlive()) {
        mainWindow.webContents.send('update/prompt', r)
        if (mainWindow.isMinimized()) mainWindow.restore()
        mainWindow.focus()
      } else if (!r.ok) {
        dialog.showMessageBox({ type: 'info', title: '检查更新', message: r.reason || '暂时无法检查更新', buttons: ['知道了'] }).catch(() => {})
      }
    }).catch(() => {})
  }
  return Menu.buildFromTemplate(appMenu.templateOf({
    isMac: process.platform === 'darwin', openDir: openDir, about: about, checkUpdate: checkUpdate
  }))
}

// 更新配置路径：开发态在 desktop 根，打包态在 resources/update-config/（extraResources 带入）。
function updateConfigPath() {
  const dev = path.join(__dirname, '../update.config.json')
  const res = path.join(process.resourcesPath || path.join(__dirname, '..'), 'update-config', 'update.config.json')
  return fs.existsSync(dev) ? dev : res
}

// 启动后静默检查一次（延迟 6s，避开首屏；配置开关 + 间隔节流由渲染层 prefs + 主进程在此控速）。
function startupUpdateCheck() {
  const host = require('./updaterHost')
  const cfg = (() => { try { return JSON.parse(fs.readFileSync(updateConfigPath(), 'utf8')) } catch (e) { return null } })()
  if (!cfg || cfg.checkOnStartup === false || !cfg.manifestUrl || /example\.com/.test(cfg.manifestUrl)) return
  const mark = path.join(app.getPath('userData'), 'update-last-check.json')
  const now = Date.now()
  const gapH = Number(cfg.checkIntervalHours) > 0 ? Number(cfg.checkIntervalHours) : 12
  // 🚨 首次启动时 mark 文件不存在 ⇒ 视为 last=0（一定要检查），不能因读失败就 return，
  //    否则启动静默检查永远不会执行。只有在「距上次检查未到间隔」时才跳过。
  let last = 0
  try { last = Number(JSON.parse(fs.readFileSync(mark, 'utf8')).at) || 0 } catch (e) { last = 0 }
  if (now - last < gapH * 3600000) return
  try { fs.writeFileSync(mark, JSON.stringify({ at: now }), 'utf8') } catch (e) { return }
  setTimeout(() => {
    host.check({
      fetchImpl: (u, init) => fetch(u, init), AbortController,
      fs, path, configPath: updateConfigPath(),
      userDataDir: app.getPath('userData'),
      currentVersion: app.getVersion(), hasInstaller: true
    }).then((r) => {
      if (r && r.ok && r.prompt && windowAlive()) mainWindow.webContents.send('update/prompt', r)
    }).catch(() => {})
  }, 6000)
}


function createTray() {
  // 与窗口共用同一枚 logo（appIconPath），杜绝托盘/任务栏图标不一致。
  const iconPath = appIconPath()
  try {
    tray = new Tray(iconPath)
    const ctx = Menu.buildFromTemplate([
      { label: '显示 BOTbuddy', click: () => focusOrCreate() },
      {
        label: '显示 / 隐藏悬浮球',
        click: () => {
          const p = curPrefs()
          const next = Object.assign(p, { bubble: !p.bubble })
          const saved = writePrefs(next)
          if (!saved.ok) return
          applyBubble(next.bubble)
        }
      },
      {
        label: '显示 / 隐藏机器人小宠',
        click: () => {
          const visible = !readPet().data.visible
          const saved = applyPetVisible(visible)
          if (!saved.ok) console.warn('[pet] 切换显示失败：' + saved.reason)
        }
      },
      {
        label: '显示 / 隐藏花友花园',
        click: () => {
          const visible = !readGardenWin().data.visible
          const saved = applyGardenVisible(visible)
          if (!saved.ok) console.warn('[garden-win] 切换显示失败：' + saved.reason)
        }
      },
      { label: '重新加载界面', click: () => {
        if (windowAlive()) mainWindow.webContents.reloadIgnoringCache()
        else if (loginAlive()) loginWindow.webContents.reloadIgnoringCache()
      } },
      { label: '退出', click: () => app.quit() }
    ])
    tray.setToolTip('BOTbuddy')
    tray.setContextMenu(ctx)
    tray.on('click', () => focusOrCreate())
  } catch (e) { console.warn('托盘初始化跳过:', e.message) }
}

// 构建产物变了就刷新窗口：本地迭代时 npm run build 之后无需手动关窗重开。
// 用 reloadIgnoringCache 而不是 loadFile，避免 HTTP 缓存继续吃旧 chunk；
// 路由是 HashRouter，刷新会保留当前 hash，用户仍停留在原页面。
function setupUiHotReload() {
  if (DEV_SERVER_URL || app.isPackaged) return
  distWatcher = createDistWatcher({
    distDir: path.join(__dirname, '../dist'),
    debounceMs: 1200,
    onChange: () => {
      console.log('[ui] dist 已更新，自动刷新窗口')
      if (windowAlive()) mainWindow.webContents.reloadIgnoringCache()
      if (loginAlive()) loginWindow.webContents.reloadIgnoringCache()
    }
  })
}

// 渲染进程 → 主进程：代理 API（主进程带 token/cookie 更稳妥；此处仅透传 url）
ipcMain.handle('api-proxy', async (_e, { url, options }) => {
  try {
    const res = await fetch(url, options)
    const text = await res.text()
    return { ok: res.ok, status: res.status, text }
  } catch (err) { return { ok: false, error: String(err) } }
})

// 渲染进程 → 主进程：手动重试拉起后端（界面上「重试」用；也可被诊断脚本调用）
ipcMain.handle('backend/ensure', async () => await backend.ensure({ mongoTimeout: 25000, apiTimeout: 20000 }))

// 渲染进程遇到「未知 action」时请求换版：Node 不会热加载，旧后端进程会一直用旧
// handler 表。是否允许终止旧进程由 backend.js 的三道安全校验决定，这里只转发结果。
ipcMain.handle('backend/restart', async () => await backend.restart())

// ── 桌面端自动更新：注入真实依赖给编排层（纯逻辑守卫可脱 Electron 真跑）──────
function updateDeps() {
  const ud = app.getPath('userData')
  const cfgPath = app.isPackaged
    ? path.join(process.resourcesPath || ud, 'update-config', 'update.config.json')
    : path.join(__dirname, '..', 'update.config.json')
  return {
    fs, path, fetchImpl: fetch, AbortController,
    userDataDir: ud,
    configPath: cfgPath,
    currentVersion: app.getVersion(),
    hasInstaller: app.isPackaged,
    stopBackend: async () => { try { await backend.stopApi() } catch (e) {} },
    restartBackend: async () => { try { await backend.ensure({ mongoTimeout: 25000, apiTimeout: 20000 }) } catch (e) {} },
    spawnInstaller: async (exe) => {
      // 拉起安装器后退出应用，让 NSIS 覆盖安装（userData 不在安装目录，数据不丢）。
      const cp = require('child_process')
      const child = cp.spawn(exe, [], { detached: true, stdio: 'ignore' })
      child.on('error', () => {})
      child.unref()
      return true
    }
  }
}
ipcMain.handle('update/check', async (event) => {
  if (!fromMainWindow(event)) return { ok: false, reason: '非法调用来源' }
  try { return await updaterHost.check(updateDeps()) }
  catch (e) { return { ok: false, reason: '检查更新异常：' + String(e && e.message || e) } }
})
ipcMain.handle('update/snooze', (event, hours) => {
  if (!fromMainWindow(event)) return { ok: false, reason: '非法调用来源' }
  return updaterHost.snooze(updateDeps(), hours)
})
ipcMain.handle('update/skip', (event, version) => {
  if (!fromMainWindow(event)) return { ok: false, reason: '非法调用来源' }
  return updaterHost.skip(updateDeps(), version)
})
ipcMain.handle('update/install', async (event) => {
  if (!fromMainWindow(event)) return { ok: false, reason: '非法调用来源' }
  try { return await updaterHost.install(updateDeps()) }
  catch (e) { return { ok: false, reason: '安装异常：' + String(e && e.message || e), stage: 'exception' } }
})
ipcMain.handle('update/open-download', async (event, url) => {
  if (!fromMainWindow(event)) return { ok: false, reason: '非法调用来源' }
  // 只放行 http(s)，且只开软件平台下载页，不接受任意协议（file: / javascript: 一律拒绝）。
  const u = String(url || '')
  if (!/^https?:\/\//i.test(u)) return { ok: false, reason: '下载页地址非法' }
  try { await shell.openExternal(u); return { ok: true } }
  catch (e) { return { ok: false, reason: '打开下载页失败' } }
})

// ── 自绘标题栏：窗口控制 + 原生菜单弹出（frameless 主窗口专用）──────────────
// 三个窗口通道都校验调用方是主窗口渲染进程（内嵌 webview / 悬浮球 / 登录小窗一律拒绝）；
// 菜单通道同理：只允许主窗口按「一级菜单名」弹出**已存在**的那份原生子菜单，
// 绝不接受渲染层传自定义菜单结构（否则等于把主进程菜单变成任意代码入口）。
function fromMainWindow(event) {
  return windowAlive() && event.sender === mainWindow.webContents
}
ipcMain.handle('win/minimize', (event) => {
  if (!fromMainWindow(event)) return { ok: false, reason: '非法调用来源' }
  mainWindow.minimize()
  return { ok: true }
})
ipcMain.handle('win/maximize', (event) => {
  if (!fromMainWindow(event)) return { ok: false, reason: '非法调用来源' }
  if (mainWindow.isMaximized()) mainWindow.unmaximize()
  else mainWindow.maximize()
  return { ok: true, maximized: mainWindow.isMaximized() }
})
ipcMain.handle('win/close', (event) => {
  if (!fromMainWindow(event)) return { ok: false, reason: '非法调用来源' }
  // 只关窗口、不退出进程：托盘保活 + second-instance 能再叫醒（见 focusOrCreate）
  mainWindow.close()
  return { ok: true }
})
ipcMain.handle('win/state', (event) => {
  if (!fromMainWindow(event)) return { ok: false, maximized: false }
  return { ok: true, maximized: mainWindow.isMaximized() }
})
ipcMain.handle('menu/popup', (event, payload) => {
  if (!fromMainWindow(event)) return { ok: false, reason: '非法调用来源' }
  const label = String((payload && payload.label) || '')
  const menu = Menu.getApplicationMenu()
  const item = menu ? menu.items.find(it => it.label === label) : null
  if (!item || !item.submenu) return { ok: false, reason: '菜单项不存在' }
  const x = Math.max(0, Math.round(Number(payload && payload.x) || 0))
  const y = Math.max(0, Math.round(Number(payload && payload.y) || 0))
  // 弹出的就是 electron/appMenu.js 那一份真源：role / 快捷键 / 点击回调全部照旧
  item.submenu.popup({ window: mainWindow, x, y })
  return { ok: true, label }
})

// ── 经典模式 / 效率模式：窗口本身也跟着变（用户口径「应该变成 QQ 主面板那样」）──
//   · classic   → 记住当前 bounds，把窗口收窄到 QQ 主面板宽度（420px），临时放宽最小宽度；
//   · efficiency→ 还原切换前的 bounds 与最小宽度。
// 尺寸只由主进程改，渲染层只发一个模式名 —— 渲染层不能任意改窗口（否则等于开放一个窗口控制口）。
// 注意：只在**第一次**进入经典模式时记住原尺寸，重复调用不覆盖，否则记住的是已收窄的尺寸。
// 2026-12-12 晚二次收窄：460 → 420（用户口径「缩进后的页面可以再缩进一点」）；
//   菜单文字改图标后标题栏省下约 50px，420px 下「图标菜单 + 天气 + 模式键 + 三窗口键」仍不挤。
const CLASSIC_WIDTH = 420
const CLASSIC_MIN_W = 380, CLASSIC_MIN_H = 520
const NORMAL_MIN_W = 960, NORMAL_MIN_H = 640
let preClassicBounds = null
ipcMain.handle('win/ui-mode', (event, mode) => {
  if (!fromMainWindow(event)) return { ok: false, reason: '非法调用来源' }
  const want = mode === 'classic' ? 'classic' : 'efficiency'
  try {
    if (want === 'classic') {
      // 最大化状态下 setBounds 无效，必须先还原
      if (mainWindow.isMaximized()) mainWindow.unmaximize()
      const b = mainWindow.getBounds()
      if (!preClassicBounds) preClassicBounds = b
      mainWindow.setMinimumSize(CLASSIC_MIN_W, CLASSIC_MIN_H)
      mainWindow.setBounds({
        x: b.x, y: b.y,
        width: CLASSIC_WIDTH,
        height: Math.max(b.height, CLASSIC_MIN_H)
      })
    } else {
      mainWindow.setMinimumSize(NORMAL_MIN_W, NORMAL_MIN_H)
      if (preClassicBounds) {
        const b = preClassicBounds
        preClassicBounds = null
        mainWindow.setBounds({
          x: b.x, y: b.y,
          width: Math.max(b.width, NORMAL_MIN_W),
          height: Math.max(b.height, NORMAL_MIN_H)
        })
      }
    }
    return { ok: true, mode: want, bounds: mainWindow.getBounds() }
  } catch (e) {
    return { ok: false, reason: String((e && e.message) || e) }
  }
})

// ── 资料卡小窗：显示在**软件旁边**，不遮挡页面 ────────────────────────────
// 用户口径（2026-12-11 第四轮，5 张截图）：
//   ① 「登陆用户的信息被旁边的导航栏遮挡了，可以放在页面的旁边，类似 QQ 资料卡」；
//   ② 「用户的信息保留时间太短，来不及点按钮」——原来鼠标移开 240ms 就关，按钮根本点不到；
//   ③ 「也遮挡了软件页面，可以设置为在软件页面的旁边」。
// 做法：资料卡 = 主窗口的**子窗口**（parent ⇒ 跟着主窗口层级走，但不置顶到别的应用之上），
//   frameless + 透明 + skipTaskbar，贴在主窗口左侧；左侧放不下就翻到右侧，一律夹回当前显示器工作区。
//   窗口尺寸/位置/生命周期全在主进程，渲染层只能发「看谁」（kind + oid），不开放窗口控制口。
let cardWindow = null
let cardTarget = ''            // 'me' | 'peer:<openid>'：同一对象重复打开只复显、不重载
const CARD_WIN = { width: 344, height: 560, minH: 240, maxH: 860, gap: 10 }

// ── 悬停生命周期（2026-12-12 用户口径）────────────────────────────────
// 「鼠标放在头像上就一直显示，鼠标挪走了跳窗自动消失」——小窗是独立窗口，
// 渲染层的 mouseleave 管不到「鼠标从卡片上挪开」这一步，所以由主进程用光标位置判定：
//   光标在卡片内 or 在锚点（头像/账户区）矩形内 ⇒ 保持（并清零倒计时）；
//   两边都不在 ⇒ 记下离开时刻，**满 0.5 秒**才收。
// 0.5 秒是用户最终口径（2026-12-12 傍晚三次调整）：5 秒 → 2 秒 → **0.5 秒**（要更短）。
//   只要光标停在卡片上就一直不消失，离开后 0.5 秒仍没回到卡片/锚点才收。
// 锚点坐标由渲染层随 card/open 一起送来（窗口内容坐标），每轮用主窗口当前 contentBounds 换算成屏幕坐标，
// 主窗口移动 / 缩放后也不用重新同步。
let cardAnchor = null          // { x, y, w, h } 窗口内容坐标
let cardShownAt = 0            // 小窗真正显示的时刻（close 日志带存活时长，便于核验 0.5 秒宽限）
let cardHoverTimer = null
let cardLeaveAt = 0
// 2026-12-12 用户口径：「鼠标箭头还在跳窗上时，跳窗不得隐藏消失」。
// 光靠主进程量光标位置不够稳：透明子窗口在某些缩放下 getBounds() 会量偏 1~2px，
// 鼠标明明停在卡片边缘也会被判成「移开」。所以卡片窗口自己再报一份**权威信号**
// （窗内 mouseover → inside:true，mouseout 且没有 relatedTarget → inside:false）；
// 只要它说「鼠标在窗内」就不收窗，几何判定降级成兜底。
let cardHovered = false
let cardHoverMiss = 0          // 连续「卡片说在里面、几何却不在」的轮数（兜住万一丢事件卡死的标记）
const CARD_HOVER_MS = 120
const CARD_LEAVE_MS = 500      // 移开后 0.5 秒内没回到卡片/锚点才收（用户口径 0.5 秒）

function stopCardHoverWatch() {
  if (cardHoverTimer) { clearInterval(cardHoverTimer); cardHoverTimer = null }
  cardLeaveAt = 0
  cardHovered = false
  cardHoverMiss = 0
}

function anchorScreenRect() {
  if (!cardAnchor || !windowAlive()) return null
  try {
    const cb = mainWindow.getContentBounds()
    return { x: cb.x + cardAnchor.x, y: cb.y + cardAnchor.y, w: cardAnchor.w, h: cardAnchor.h }
  } catch (e) { return null }
}

function pointIn(r, p) {
  return !!r && p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h
}

function expandRect(r, n) {
  return r ? { x: r.x - n, y: r.y - n, w: r.w + n * 2, h: r.h + n * 2 } : null
}

// 「锚点 → 卡片」之间的通道：两个矩形并集的外接框。
// 卡片贴在主窗口左边、头像在窗口里，鼠标必须横穿这段距离才能到达卡片；
// 只判「在卡片内 or 在锚点内」的话，走这段路的半秒里就可能被收掉（实测真机踩到）。
function corridorRect(a, b) {
  if (!a || !b) return null
  const x = Math.min(a.x, b.x)
  const y = Math.min(a.y, b.y)
  const r = Math.max(a.x + a.w, b.x + b.w)
  const bt = Math.max(a.y + a.h, b.y + b.h)
  return { x, y, w: r - x, h: bt - y }
}

function startCardHoverWatch() {
  stopCardHoverWatch()
  if (!cardAlive()) return
  cardHoverTimer = setInterval(() => {
    if (!cardAlive()) { stopCardHoverWatch(); return }
    // 主窗口最小化 / 已关：卡片本就看不见，直接收掉（别留一个「看不见还在判定悬停」的窗）
    if (!windowAlive() || mainWindow.isMinimized()) { closeCardWindow('主窗不可见'); return }
    let p = null
    try { p = screen.getCursorScreenPoint() } catch (e) { return }
    let bounds = null
    let inCard = true   // 取不到 bounds 时当作「在卡片内」：宁可多显示一拍，也不要闪退
    try { bounds = cardWindow.getBounds(); inCard = pointIn(bounds, p) } catch (e) { inCard = true }
    // ① 卡片窗口自己报告的悬停信号最可信（用户口径：箭头还在跳窗上就不得消失）
    if (cardHovered) {
      if (inCard) cardHoverMiss = 0
      else cardHoverMiss++
      // 连续约 1 秒「它说在里面、量出来却不在」⇒ 认定这个标记丢了 mouseout，退回几何判定
      if (cardHoverMiss < 8) { cardLeaveAt = 0; return }
    } else cardHoverMiss = 0
    // ② 几何兜底：卡片内 ∪ 锚点（外扩 6px）∪ 两者之间的通道
    const a = anchorScreenRect()
    // 锚点四周各放宽 6px：头像有 2~3px 外发光，贴着边缘移动时不该被判成「移开」
    const aPad = expandRect(a, 6)
    const cPad = expandRect(bounds, 6)
    if (inCard || (aPad && pointIn(aPad, p)) || pointIn(corridorRect(cPad, aPad), p)) {
      cardLeaveAt = 0
      return
    }
    if (!cardLeaveAt) { cardLeaveAt = Date.now(); return }
    if (Date.now() - cardLeaveAt >= CARD_LEAVE_MS) closeCardWindow('光标离开满 0.5 秒')
  }, CARD_HOVER_MS)
}

function cardAlive() { return !!cardWindow && !cardWindow.isDestroyed() }
function cardIndexFile() { return path.join(__dirname, '../dist/index.html') }

// 贴边：左侧优先（QQ 资料卡在主面板左边）；左边出屏就翻到右侧；上下夹回工作区。
function placeCardWindow() {
  if (!cardAlive() || !windowAlive()) return
  try {
    const mb = mainWindow.getBounds()
    const cb = cardWindow.getBounds()
    const wa = screen.getDisplayMatching(mb).workArea
    let x = mb.x - cb.width - CARD_WIN.gap
    if (x < wa.x) x = mb.x + mb.width + CARD_WIN.gap
    if (x + cb.width > wa.x + wa.width) x = Math.max(wa.x, wa.x + wa.width - cb.width)
    let y = mb.y
    if (y < wa.y) y = wa.y
    if (y + cb.height > wa.y + wa.height) y = Math.max(wa.y, wa.y + wa.height - cb.height)
    cardWindow.setPosition(Math.round(x), Math.round(y), false)
  } catch (e) { /* 显示器热插拔瞬间可能取不到 bounds，忽略即可 */ }
}

function closeCardWindow(reason) {
  cardTarget = ''
  stopCardHoverWatch()
  if (!cardAlive()) { cardShownAt = 0; return }
  // reason 只为排错留痕（悬停判定 / 换页 / 按钮 / 主窗收起），不影响行为
  const shown = cardShownAt ? ((Date.now() - cardShownAt) / 1000).toFixed(1) + 's' : '-'
  console.log('[card] close' + (reason ? ' (' + reason + ', 存活 ' + shown + ')' : ''))
  cardShownAt = 0
  const w = cardWindow
  cardWindow = null
  try { w.destroy() } catch (e) { /* 已经在销毁途中 */ }
}

function cardUrl(kind, oid) {
  // kind：me / peer（好友）/ group（群）；后两者都必须带 oid
  const qs = (kind === 'peer' || kind === 'group')
    ? ('kind=' + kind + '&oid=' + encodeURIComponent(oid))
    : 'kind=me'
  return DEV_SERVER_URL
    ? (DEV_SERVER_URL + '#/card?' + qs)
    : (pathToFileURL(cardIndexFile()).href + '#/card?' + qs)
}

function createCardWindow(kind, oid) {
  cardWindow = new BrowserWindow({
    width: CARD_WIN.width, height: CARD_WIN.height,
    // 子窗口：跟着主窗口层级（主窗口在前时它在旁边可见），不会压到其它应用上面
    parent: windowAlive() ? mainWindow : undefined,
    frame: false, transparent: true, backgroundColor: '#00000000',
    resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
    skipTaskbar: true, show: false, hasShadow: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.js')
    }
  })
  cardWindow.setMenu(null)
  cardWindow.loadURL(cardUrl(kind, oid))
  // showInactive：不抢主窗口焦点（悬停只是「看一眼」，不该把输入框的焦点抢走）
  cardWindow.once('ready-to-show', () => {
    if (!cardAlive()) return
    placeCardWindow()
    cardWindow.showInactive()
    cardShownAt = Date.now()
    // 显示之后再开始判定：否则窗口还没画出来就可能被「光标不在卡片里」判掉
    startCardHoverWatch()
  })
  cardWindow.on('closed', () => { cardWindow = null; cardTarget = ''; stopCardHoverWatch() })
}

ipcMain.handle('card/open', (event, payload) => {
  if (!fromMainWindow(event)) return { ok: false, reason: '非法调用来源' }
  const rawKind = String((payload && payload.kind) || 'me')
  const kind = (rawKind === 'peer' || rawKind === 'group') ? rawKind : 'me'
  const oid = String((payload && payload.oid) || '').slice(0, 128)
  // 好友卡要 peer 的 openid，群卡要 group 的 group_openid —— 缺了就不开窗（绝不画一张空卡）
  if (kind !== 'me' && !oid) return { ok: false, reason: kind === 'group' ? '缺少群 OpenID' : '缺少 OpenID' }
  // 锚点（头像矩形）：非法/缺失一律当作「没有锚点」，此时退化为「光标离开卡片才收」。
  const rawA = payload && payload.anchor
  const an = rawA && typeof rawA === 'object' ? rawA : null
  const okA = an && isFinite(Number(an.x)) && isFinite(Number(an.y)) && Number(an.w) > 0 && Number(an.h) > 0
  cardAnchor = okA ? { x: Number(an.x), y: Number(an.y), w: Number(an.w), h: Number(an.h) } : null
  const target = kind === 'me' ? 'me' : (kind + ':' + oid)
  if (cardAlive()) {
    // 同一对象：只复显（悬停会反复触发，不能每次都重载页面，否则一直闪）
    if (cardTarget === target) { placeCardWindow(); startCardHoverWatch(); return { ok: true, reused: true } }
    cardTarget = target
    // 🚨 换对象只改 hash：同一文档内的片段导航不会重新挂载 React 树（真机踩过：
    //    从好友卡切到我的卡，URL 变了但页面还是上一张卡）。这里显式推 hash 并让页面
    //    自己监听 hashchange 重建数据；窗口还在加载时回落到 loadURL。
    const qs = kind === 'me' ? 'kind=me' : ('kind=' + kind + '&oid=' + encodeURIComponent(oid))
    const frag = '#/card?' + qs
    try {
      const p = cardWindow.webContents.executeJavaScript('location.hash = ' + JSON.stringify(frag))
      if (p && typeof p.catch === 'function') p.catch(() => { if (cardAlive()) cardWindow.loadURL(cardUrl(kind, oid)) })
    } catch (e) {
      cardWindow.loadURL(cardUrl(kind, oid))
    }
    placeCardWindow()
    startCardHoverWatch()
    return { ok: true, reused: true }
  }
  cardTarget = target
  createCardWindow(kind, oid)
  console.log('[card] open ' + target)
  return { ok: true, created: true }
})

// 卡片窗口上报「鼠标在不在窗内」（用户口径：箭头还在跳窗上时，跳窗不得隐藏消失）。
// 只认卡片窗口自己发来的；主窗口发来一律拒（来源校验与其它卡片通道同一套）。
ipcMain.handle('card/hover', (event, payload) => {
  if (!cardAlive() || event.sender !== cardWindow.webContents) return { ok: false, reason: '非法调用来源' }
  const inside = !!(payload && payload.inside)
  cardHovered = inside
  if (inside) { cardLeaveAt = 0; cardHoverMiss = 0 }
  return { ok: true, inside }
})

ipcMain.handle('card/close', (event) => {
  // 主窗口也能关（页面切走/卸载时要收掉），卡片窗口只能关自己
  const fromMain = windowAlive() && event.sender === mainWindow.webContents
  const fromCard = cardAlive() && event.sender === cardWindow.webContents
  if (!fromMain && !fromCard) return { ok: false, reason: '非法调用来源' }
  closeCardWindow(fromMain ? '主窗口请求关闭' : '卡片自身关闭')
  return { ok: true }
})

// 高度由卡片内容自己上报（风格/字号变了也不会留一片空白或截断），主进程只做夹取。
ipcMain.handle('card/resize', (event, h) => {
  if (!cardAlive() || event.sender !== cardWindow.webContents) return { ok: false, reason: '非法调用来源' }
  const n = Number(h)
  if (!isFinite(n)) return { ok: false, reason: '非法窗口尺寸' }
  const height = Math.round(Math.min(CARD_WIN.maxH, Math.max(CARD_WIN.minH, n)))
  try {
    const b = cardWindow.getBounds()
    if (b.height !== height) cardWindow.setBounds({ x: b.x, y: b.y, width: CARD_WIN.width, height }, false)
    placeCardWindow()
    return { ok: true, height }
  } catch (e) {
    return { ok: false, reason: String((e && e.message) || e) }
  }
})

// 卡片里的「个人中心 / 编辑资料 / 设置 / 发消息」：转发给主窗口执行，再收掉卡片。
// 只接受应用内路径（/xxx）与 openid，渲染层造不出任意跳转。
ipcMain.handle('card/nav', (event, payload) => {
  if (!cardAlive() || event.sender !== cardWindow.webContents) return { ok: false, reason: '非法调用来源' }
  const p = String((payload && payload.path) || '')
  const peer = String((payload && payload.peer) || '').slice(0, 128)
  const group = String((payload && payload.group) || '').slice(0, 128)
  if (windowAlive()) {
    if (/^\/[a-z0-9\-\/]*$/i.test(p)) {
      try { mainWindow.webContents.send('desk/navigate', { path: p }) } catch (e) {}
    }
    if (peer) {
      try { mainWindow.webContents.send('card/peer', { openid: peer }) } catch (e) {}
    }
    // 群卡「发消息」：与好友卡同一条路子，只是回到主窗口时选中「群聊」会话
    if (group) {
      try { mainWindow.webContents.send('card/group', { groupOpenid: group }) } catch (e) {}
    }
  }
  closeCardWindow('卡片里点了跳转')
  return { ok: true }
})


// ── 登录小窗 IPC ─────────────────────────────────────────────────────────
// 三个通道都只接受「本应用的登录小窗 / 主窗口」渲染进程，webview 一律拒绝。
// auth/state 是登录态切换唯一入口：登录成功 → 主窗口；退出登录 → 小窗。
ipcMain.handle('auth/state', async (event, payload) => {
  const allowed = credGuard(event)
  if (!allowed) return { ok: false, reason: '非法调用来源' }
  const loggedIn = !!(payload && payload.loggedIn)
  authToken = loggedIn ? String((payload && payload.token) || '') : ''
  console.log('[auth] ipc auth/state', loggedIn, 'tokenLen=' + authToken.length)
  // 退出登录：先在主窗口把票据真正删掉并等这次写入完成，再销毁窗口。
  // 否则窗口一销毁，未落盘的 removeItem 会丢，下次启动又被旧票据带进主界面。
  if (!loggedIn && windowAlive()) {
    try { await mainWindow.webContents.executeJavaScript("localStorage.removeItem('session_token')") } catch (e) {}
  }
  // 延迟到 IPC 回复之后再切窗口：登录成功这次调用就来自即将被销毁的小窗。
  setImmediate(() => applyAuthState(loggedIn, true))
  return { ok: true, loggedIn }
})
ipcMain.handle('login/resize', (event, h) => {
  if (!loginAlive() || event.sender !== loginWindow.webContents) return { ok: false, reason: '非法调用来源' }
  const n = Number(h)
  if (!isFinite(n) || n < LOGIN_WIN.minH || n > LOGIN_WIN.maxH) return { ok: false, reason: '非法窗口尺寸' }
  const height = Math.round(n)
  // 🚨 resizable:false 的 frameless 窗口在 Windows 上 setSize 只能放大、缩小常被忽略，
  //    结果注册视图撑高后再切回登录，窗口下方留一大块「透明却吃掉点击」的区域。
  //    setBounds 直接改窗口矩形，放大缩小都生效。
  const b = loginWindow.getBounds()
  loginWindow.setBounds({ x: b.x, y: b.y, width: LOGIN_WIN.width, height }, false)
  console.log('[login] resize ->', height, 'bounds=' + JSON.stringify(loginWindow.getBounds()))
  return { ok: true, height }
})
ipcMain.handle('login/close', (event) => {
  if (!loginAlive() || event.sender !== loginWindow.webContents) return false
  // 未登录状态下关掉登录窗 = 退出应用；延迟到回复之后，避免 IPC 被截断。
  setImmediate(() => app.quit())
  return true
})


// ── 记住密码：系统级加密保存（Windows DPAPI / macOS Keychain / Linux libsecret）──
// 🚨 绝不把明文密码写进 localStorage 或普通文件。加密不可用时 fail-closed 返回 ok:false，
//    由登录页如实提示「密码未保存」，绝不静默降级成明文（那等于把密码摊在磁盘上）。
//    三个通道都校验调用方是主窗口渲染进程，内嵌 webview 拿不到凭据。
const CRED_FILE = () => path.join(app.getPath('userData'), 'login-credential.bin')
// 登录动作发生在紧凑小窗里，凭据读取/保存必须同时放行小窗；主窗口（已登录态）
// 仍可清除已保存的密码。判权只在一份函数里，不另造第二套。
function credGuard(event) {
  const fromMain = windowAlive() && event.sender === mainWindow.webContents
  const fromLogin = loginAlive() && event.sender === loginWindow.webContents
  return fromMain || fromLogin
}

ipcMain.handle('auth/credential-get', async (event) => {
  if (!credGuard(event)) return { ok: false, reason: '非法调用来源' }
  try {
    if (!safeStorage.isEncryptionAvailable()) return { ok: false, reason: '本机不支持系统级加密' }
    const f = CRED_FILE()
    if (!fs.existsSync(f)) return { ok: true, data: null }
    const obj = JSON.parse(safeStorage.decryptString(fs.readFileSync(f)))
    return { ok: true, data: { username: String(obj.username || ''), password: String(obj.password || '') } }
  } catch (e) { return { ok: false, reason: String((e && e.message) || e) } }
})

ipcMain.handle('auth/credential-set', async (event, cred) => {
  if (!credGuard(event)) return { ok: false, reason: '非法调用来源' }
  try {
    if (!safeStorage.isEncryptionAvailable()) return { ok: false, reason: '本机不支持系统级加密' }
    const username = String((cred && cred.username) || '').trim()
    const password = String((cred && cred.password) || '')
    if (!username || !password) return { ok: false, reason: '账号或密码为空，未保存' }
    const enc = safeStorage.encryptString(JSON.stringify({ username, password }))
    fs.writeFileSync(CRED_FILE(), enc, { mode: 0o600 })
    return { ok: true }
  } catch (e) { return { ok: false, reason: String((e && e.message) || e) } }
})

ipcMain.handle('auth/credential-clear', async (event) => {
  if (!credGuard(event)) return { ok: false, reason: '非法调用来源' }
  try {
    const f = CRED_FILE()
    if (fs.existsSync(f)) fs.unlinkSync(f)
    return { ok: true }
  } catch (e) { return { ok: false, reason: String((e && e.message) || e) } }
})

// ── QQ 开放平台工作台 ─────────────────────────────────────────────────────
// 只提供两个「用户主动触发」的能力：读本机剪贴板纯文本、把官方页交系统浏览器。
// 不读 cookie、不读 localStorage、不代填密码、不把任何登录态发往自有后端。
ipcMain.handle('qqplatform/read-clipboard', (event) => {
  if (!windowAlive() || event.sender !== mainWindow.webContents) return ''
  try { return String(clipboard.readText() || '') } catch (e) { return '' }
})

ipcMain.handle('qqplatform/open-external', (event, url) => {
  if (!windowAlive() || event.sender !== mainWindow.webContents) return false
  if (!qqGuard.isUrlAllowed(url || qqGuard.DEFAULT_URL)) return false
  shell.openExternal(qqGuard.isUrlAllowed(url) ? url : qqGuard.DEFAULT_URL)
  return true
})

// 地址栏/快捷入口在 loadURL 之前先过同一份白名单：显式 loadURL 不触发 will-navigate，
// 若不在这里判一次，用户粘进来的钓鱼域名也会在「官方工作台」里显示。
ipcMain.handle('qqplatform/check-url', (event, url) => {
  if (!windowAlive() || event.sender !== mainWindow.webContents) return false
  return qqGuard.isUrlAllowed(url)
})

// ── 微信文章搜索（内嵌搜狗）──────────────────────────────────────────────
// 与 QQ 工作台两套独立白名单 + 独立通道：登录页不放行搜狗，搜索页不放行任意域名。
// 只做「校验地址」「把当前页交系统浏览器」，以及把本应用自己的 wxsearch 会话
// cookie 交给本机服务端搜索（同一个真实浏览器会话，避免裸 Node 请求被 WAF 拦）。
// 不读页面 localStorage、不代填任何内容、cookie 绝不落日志/磁盘。
ipcMain.handle('wxsearch/check-url', (event, url) => {
  if (!windowAlive() || event.sender !== mainWindow.webContents) return false
  return wxGuard.isUrlAllowed(url)
})
ipcMain.handle('wxsearch/open-external', (event, url) => {
  if (!windowAlive() || event.sender !== mainWindow.webContents) return false
  shell.openExternal(wxGuard.isUrlAllowed(url) ? url : wxGuard.DEFAULT_URL)
  return true
})
// 搜狗微信搜索的真实会话 cookie：只从本应用自己的 persist:wxsearch 分区读，
// 只挑 sogou.com 域名下搜索需要的几个字段，返回给渲染进程后立即用于本机服务端搜索。
ipcMain.handle('wxsearch/cookies', async (event) => {
  if (!windowAlive() || event.sender !== mainWindow.webContents) return ''
  try {
    const list = await session.fromPartition('persist:wxsearch').cookies.get({})
    const keep = /^(SNUID|SUID|ABTEST|SUV|cuid|ssuid|uid|SMYUV|blacklist|BNES_)/i
    return list
      .filter((c) => /(^|\.)sogou\.com$/i.test(String((c && c.domain) || '').replace(/^\./, '')) && keep.test(String((c && c.name) || '')))
      .map((c) => c.name + '=' + c.value)
      .join('; ')
  } catch (e) {
    return ''
  }
})
// ── 桌面增强 IPC：偏好读写 / 开机自启 / 悬浮球交互 ─────────────────────────
// 所有写操作只接受主窗口渲染进程（设置页 / 浮窗自己）；读状态也做来源校验，
// 来宾 webview 拿不到这些通道。
function deskGuard(event) {
  const fromMain = windowAlive() && event.sender === mainWindow.webContents
  const fromOrb = orbGuard(event)
  return fromMain || fromOrb
}

// 一次性回读桌面功能的真实状态：偏好 + 自启（真读系统，不缓存）。
ipcMain.handle('desk/state', async (event) => {
  if (!deskGuard(event)) return { ok: false, reason: '非法调用来源' }
  const lp = readPrefs()
  const al = autoLaunch.readLoginItem(app, {
    platform: process.platform, packaged: app.isPackaged,
    execPath: process.execPath, appDir: path.join(__dirname, '..')
  })
  // 系统登录项是真源：历史版本因 openAtLogin 字段误判，可能出现「注册表已写入、本地偏好仍关」。
  // 这里以系统真实状态纠偏并落盘，避免界面永远显示"已关闭"却重启又自启。
  const prefs = lp.data
  let prefsReason = lp.reason
  if (al.ok && al.supported && prefs.autoStart !== al.enabled) {
    prefs.autoStart = al.enabled
    const fixed = writePrefs(prefs)
    if (!fixed.ok) prefsReason = '自启状态已纠正，但偏好未能保存：' + fixed.reason
  }
  return {
    ok: true,
    prefs,
    prefsReason,
    autoLaunch: al,
    orbVisible: orbAlive() && orbWindow.isVisible()
  }
})

// 通用偏好写入：key ∈ DEFAULT_PREFS 的布尔字段；bubble 字段附带窗口副作用。
ipcMain.handle('desk/set', async (event, payload) => {
  if (!deskGuard(event)) return { ok: false, reason: '非法调用来源' }
  const key = String((payload && payload.key) || '')
  if (deskPrefs.BOOL_KEYS.indexOf(key) < 0) return { ok: false, reason: '未知设置项：' + key }
  const value = !!(payload && payload.value)
  const next = Object.assign(curPrefs(), { [key]: value })
  // autoStart 走系统登录项，不能只写本地 JSON 造成「界面开、系统没开」的假状态。
  if (key === 'autoStart') {
    const r = autoLaunch.applyLoginItem(app, value, {
      platform: process.platform, packaged: app.isPackaged,
      execPath: process.execPath, appDir: path.join(__dirname, '..')
    })
    if (!r.ok) return r
    next.autoStart = r.enabled
  }
  const saved = writePrefs(next)
  if (!saved.ok) return { ok: false, reason: '设置已应用但未能保存：' + saved.reason }
  if (key === 'bubble') applyBubble(value)
  if (key === 'bubbleExpanded' || key === 'floatWindow') syncOrbGeometry(curPrefs())
  notifyOrbState()
  return { ok: true, key, value, prefs: saved.data }
})

// 位置保存：只接受悬浮球自己的渲染层；收相对位移（dx/dy）基于当前位置平移，
// 坐标先钳制在工作区内再落盘。用增量而非渲染层传来的绝对 screenX，
// 避免窗口移动后 screenX 随窗口原点变化导致的拖拽漂移。
ipcMain.handle('orb/move', async (event, delta) => {
  if (!orbGuard(event)) return { ok: false, reason: '非法调用来源' }
  const p = curPrefs()
  const size = p.bubbleExpanded ? ORB_PANEL : ORB_BALL
  const cur = orbWindow.getPosition()
  const dx = delta && isFinite(delta.dx) ? delta.dx : 0
  const dy = delta && isFinite(delta.dy) ? delta.dy : 0
  const clamped = deskPrefs.clampPos({ x: cur[0] + dx, y: cur[1] + dy, w: size.width, h: size.height }, workArea())
  orbWindow.setPosition(clamped.x, clamped.y)
  p.bubblePos = clamped
  writePrefs(p)
  return { ok: true, pos: clamped }
})

// 展开 / 收起浮窗：只改尺寸与状态，不重建窗口。
ipcMain.handle('orb/toggle', async (event) => {
  if (!orbGuard(event)) return { ok: false, reason: '非法调用来源' }
  const p = curPrefs()
  p.bubbleExpanded = !p.bubbleExpanded
  const saved = writePrefs(p)
  if (!saved.ok) return { ok: false, reason: saved.reason }
  syncOrbGeometry(saved.data)
  notifyOrbState()
  return { ok: true, expanded: p.bubbleExpanded }
})

// 浮窗内点「关闭悬浮球」：关开关 + 隐藏窗口，与设置页同一真源。
ipcMain.handle('orb/close', async (event) => {
  if (!orbGuard(event)) return { ok: false, reason: '非法调用来源' }
  const p = curPrefs()
  p.bubble = false
  p.bubbleExpanded = false
  const saved = writePrefs(p)
  applyBubble(false)
  if (!saved.ok) return { ok: false, reason: saved.reason }
  return { ok: true }
})

// 浮窗快捷入口：把主窗口叫到前台并切到指定 hash 路由（HashRouter）。
ipcMain.handle('orb/navigate', async (event, payload) => {
  if (!orbGuard(event)) return { ok: false, reason: '非法调用来源' }
  const raw = String((payload && payload.path) || '/dashboard')
  // 只允许应用内已注册路由，绝不接受站外 URL（浮窗是本地 UI，不是浏览器）。
  if (!/^\/[a-z0-9\-\/]*$/i.test(raw)) return { ok: false, reason: '非法路由' }
  focusOrCreate()
  if (!windowAlive()) return { ok: false, reason: '主窗口暂不可用' }
  try {
    mainWindow.webContents.send('desk/navigate', { path: raw })
    return { ok: true, path: raw }
  } catch (e) { return { ok: false, reason: String((e && e.message) || e) } }
})

// 设置页 / 悬浮球的小宠快捷开关：真源仍是 pet-state.json 的 visible，
// 与托盘菜单走同一个 applyPetVisible（写盘 + 显示/隐藏窗口）。
// 这一对通道放行主窗口与悬浮球（deskGuard）；pet/* 那套只放行小宠自己的窗口，两者不可混用。
ipcMain.handle('pet/visible', async (event) => {
  if (!deskGuard(event)) return { ok: false, reason: '非法调用来源' }
  const loaded = readPet()
  return { ok: loaded.ok, visible: !!loaded.data.visible, reason: loaded.reason }
})

ipcMain.handle('pet/show', async (event, payload) => {
  if (!deskGuard(event)) return { ok: false, reason: '非法调用来源' }
  const visible = !!(payload && payload.visible)
  const saved = applyPetVisible(visible)
  if (!saved.ok) return { ok: false, reason: saved.reason, visible: !visible }
  return { ok: true, visible: !!saved.data.visible }
})

// ── 机器人小宠 IPC：只有小宠自己的渲染进程可调用（来源校验 fail-closed）──
// 状态计算全在 petCore 纯函数里，主进程只做落盘与窗口几何，渲染层传来的只有动作名/增量。
ipcMain.handle('pet/state', async (event) => {
  if (!petGuard(event)) return { ok: false, reason: '非法调用来源' }
  const loaded = readPet()
  return { ok: loaded.ok, state: loaded.data, reason: loaded.reason }
})

ipcMain.handle('pet/act', async (event, payload) => {
  if (!petGuard(event)) return { ok: false, reason: '非法调用来源' }
  const kind = String((payload && payload.kind) || '')
  const outcome = String((payload && payload.outcome) || '')
  const loaded = readPet()
  const res = petCore.applyAction(loaded.data, kind, { outcome: outcome })
  if (!res.ok) return res
  const saved = writePet(res.state)
  if (!saved.ok) return { ok: false, reason: '动作已算出但未能保存：' + saved.reason }
  notifyPet()
  return { ok: true, state: saved.data, delta: res.delta, leveledUp: res.leveledUp, level: res.level, mood: res.mood }
})

// 拖拽：只接受小宠自己的渲染层；收相对位移，坐标钳制在工作区后落盘。
ipcMain.handle('pet/move', async (event, delta) => {
  if (!petGuard(event)) return { ok: false, reason: '非法调用来源' }
  const loaded = readPet()
  const p = loaded.data
  const size = petGeometry(p)
  const cur = petWindow.getPosition()
  const dx = delta && isFinite(delta.dx) ? delta.dx : 0
  const dy = delta && isFinite(delta.dy) ? delta.dy : 0
  const clamped = petCore.clampPetPos({ x: cur[0] + dx, y: cur[1] + dy, w: size.width, h: size.height }, workArea())
  petWindow.setPosition(clamped.x, clamped.y)
  p.pos = clamped
  writePet(p)
  return { ok: true, pos: clamped }
})

// 球态 / 面板态切换：不重建窗口，只改尺寸并落盘（避免闪屏丢动画）。
ipcMain.handle('pet/toggle', async (event) => {
  if (!petGuard(event)) return { ok: false, reason: '非法调用来源' }
  const loaded = readPet()
  const p = loaded.data
  p.expanded = !p.expanded
  const saved = writePet(p)
  if (!saved.ok) return { ok: false, reason: saved.reason }
  syncPetGeometry(saved.data)
  notifyPet()
  return { ok: true, expanded: p.expanded }
})

// 面板内「收进托盘」：关 visible + 隐藏窗口；托盘菜单可再显示。
ipcMain.handle('pet/close', async (event) => {
  if (!petGuard(event)) return { ok: false, reason: '非法调用来源' }
  applyPetVisible(false)
  return { ok: true }
})

// 重命名：只改名字，数值不碰（与群宠物改名同口径）。
ipcMain.handle('pet/rename', async (event, payload) => {
  if (!petGuard(event)) return { ok: false, reason: '非法调用来源' }
  const name = String((payload && payload.name) || '').trim()
  if (!name) return { ok: false, reason: '名字不能为空' }
  if (name.length > petCore.NAME_MAX) return { ok: false, reason: '名字最多 ' + petCore.NAME_MAX + ' 个字' }
  const loaded = readPet()
  const p = loaded.data
  p.name = name
  const saved = writePet(p)
  if (!saved.ok) return { ok: false, reason: saved.reason }
  notifyPet()
  return { ok: true, name: name }
})

// ── 花友花园小窗 IPC ────────────────────────────────────────────────────
// visible 读写：主窗口（设置页 / 软件内页）与花园小窗自己都可调（deskGuard 放行主窗 / 悬浮球，
// gardenGuard 放行花园窗自己）；fail-closed 拒绝其它来源。
function gardenSourceGuard(event) {
  return deskGuard(event) || gardenGuard(event)
}
ipcMain.handle('garden/visible', async (event) => {
  if (!gardenSourceGuard(event)) return { ok: false, reason: '非法调用来源' }
  const loaded = readGardenWin()
  return { ok: loaded.ok, visible: !!loaded.data.visible, reason: loaded.reason }
})
ipcMain.handle('garden/show', async (event, payload) => {
  if (!gardenSourceGuard(event)) return { ok: false, reason: '非法调用来源' }
  const visible = !!(payload && payload.visible)
  const saved = applyGardenVisible(visible)
  if (!saved.ok) return { ok: false, reason: saved.reason, visible: !visible }
  return { ok: true, visible: !!saved.data.visible }
})
// 拖拽：只接受花园小窗自己的渲染层；收相对位移，坐标钳制后落盘。
ipcMain.handle('garden/move', async (event, delta) => {
  if (!gardenGuard(event)) return { ok: false, reason: '非法调用来源' }
  const g = readGardenWin().data
  const cur = gardenWindow.getPosition()
  const dx = delta && isFinite(delta.dx) ? delta.dx : 0
  const dy = delta && isFinite(delta.dy) ? delta.dy : 0
  const pos = gardenWinCore.clampGardenPos(
    { x: cur[0] + dx, y: cur[1] + dy }, workArea(), g.size)
  gardenWindow.setPosition(pos.x, pos.y)
  g.pos = pos
  writeGardenWin(g)
  return { ok: true, pos }
})
// 小窗标题栏 ✕：只隐藏，不销毁（与 small pet 关闭同口径）
ipcMain.handle('garden/close', async (event) => {
  if (!gardenGuard(event)) return { ok: false, reason: '非法调用来源' }
  applyGardenVisible(false)
  return { ok: true }
})
// 数据变更广播：软件内页 / 小窗任一端写操作后调用，主进程把「刷新花园」转发给所有同源窗口。
// 真源在后端 gardenGame/*，这里只发信号（不带数据），各端收到后自行回读，避免跨窗口传脏数据。
ipcMain.handle('garden/changed', async (event) => {
  if (!gardenSourceGuard(event)) return { ok: false, reason: '非法调用来源' }
  const at = Date.now()
  try { if (windowAlive() && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('garden/changed', { at }) } catch (e) {}
  try { if (gardenAlive()) gardenWindow.webContents.send('garden/changed', { at }) } catch (e) {}
  return { ok: true, at }
})

app.on('before-quit', () => {
  backend.stopWatch()
  if (distWatcher) distWatcher.stop()
  if (orbAlive()) orbWindow.destroy()
  if (petAlive()) petWindow.destroy()
  if (gardenAlive()) gardenWindow.destroy()
  if (cardAlive()) closeCardWindow('应用退出')
})

function setupAutoUpdater() {
  // 例：const { autoUpdater } = require('electron-updater')
  // autoUpdater.checkForUpdatesAndNotify()
  // 私有分发需在 server 侧提供 latest.yml + 安装包静态托管
  console.log('[auto-update] 待接入 electron-updater（见 docs/desktop-migration-plan.md 第七节）')
}
