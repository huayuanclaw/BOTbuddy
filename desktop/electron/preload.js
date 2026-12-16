// 预加载脚本：向渲染进程暴露受控的 ipc 通道与运行参数（上下文隔离下安全桥接）。
// ⚠️ 渲染进程拿不到 process.env，后端地址必须从这里注入，否则打包后 file:// 下
//    fetch('/api') 会变成 file:///api，所有接口静默失败（开发期只表现为「操作失败」）。
const { contextBridge, ipcRenderer } = require('electron')

// dev 默认本机后端；生产用 BOTBUDDY_API_BASE 注入 Lighthouse 地址（勿写死域名）
const DEFAULT_API = 'http://127.0.0.1:3000/api'
const baseUrl = process.env.BOTBUDDY_API_BASE || DEFAULT_API

contextBridge.exposeInMainWorld('botApi', {
  baseUrl,
  isElectron: true,
  proxy: (url, options) => ipcRenderer.invoke('api-proxy', { url, options }),
  // 让界面在「连不上后端」时能请求主进程把后端重新拉起来（见 electron/backend.js）
  ensureBackend: () => ipcRenderer.invoke('backend/ensure'),
  // 「未知 action」= 后端跑的是旧代码：请求主进程安全换版（不重放本次请求）
  restartBackend: () => ipcRenderer.invoke('backend/restart'),
  // 「记住密码」：明文只在渲染进程内存里，落盘一律由主进程做系统级加密；
  // 加密不可用时主进程返回 ok:false，登录页如实提示「密码未保存」。
  credentialGet: () => ipcRenderer.invoke('auth/credential-get'),
  credentialSet: (cred) => ipcRenderer.invoke('auth/credential-set', cred),
  credentialClear: () => ipcRenderer.invoke('auth/credential-clear'),
  // 紧凑登录小窗：尺寸由表单内容上报（切注册/找回视图自动变高）、右上角 × 退出、
  // 登录/退出登录时通知主进程切窗口。三个通道主进程都做来源校验。
  loginResize: (h) => ipcRenderer.invoke('login/resize', h),
  loginClose: () => ipcRenderer.invoke('login/close'),
  authChanged: (loggedIn, token) => ipcRenderer.invoke('auth/state', { loggedIn: !!loggedIn, token: String(token || '') }),
  // QQ 开放平台工作台：用户点「从剪贴板识别」/「系统浏览器打开」时才调用，
  // 两个通道都在主进程做来源校验 + 域名白名单（qqplatform-guard.js）。
  readClipboard: () => ipcRenderer.invoke('qqplatform/read-clipboard'),
  openExternal: (url) => ipcRenderer.invoke('qqplatform/open-external', url),
  checkUrl: (url) => ipcRenderer.invoke('qqplatform/check-url', url),
  // 微信文章搜索内嵌页：独立白名单通道，不复用 QQ 登录工作台的判权入口
  wxCheckUrl: (url) => ipcRenderer.invoke('wxsearch/check-url', url),
  wxOpenExternal: (url) => ipcRenderer.invoke('wxsearch/open-external', url),
  // 把本应用 wxsearch 浏览器会话的搜狗 cookie 交给本机服务端搜索（不落盘、不日志）
  wxGetCookies: () => ipcRenderer.invoke('wxsearch/cookies'),
  // 主进程拦截站外链接时推送提示；返回退订函数，页面卸载时移除监听
  onWxNotice: (cb) => {
    if (typeof cb !== 'function') return () => {}
    const listener = (_e, payload) => cb(payload)
    ipcRenderer.on('wxsearch/notice', listener)
    return () => ipcRenderer.removeListener('wxsearch/notice', listener)
  },
  // ── 桌面增强（开机自启 / 信息浮窗 / 气泡悬浮球）────────────────────────
  // 只读回显 + 显式写入，主进程全部做来源校验；渲染层拿不到 fs / 注册表。
  deskState: () => ipcRenderer.invoke('desk/state'),
  deskSet: (key, value) => ipcRenderer.invoke('desk/set', { key, value }),
  // 主进程→主窗口：浮窗快捷入口请求切到某个应用内路由（HashRouter）
  onDeskNavigate: (cb) => {
    if (typeof cb !== 'function') return () => {}
    const listener = (_e, payload) => cb(payload)
    ipcRenderer.on('desk/navigate', listener)
    return () => ipcRenderer.removeListener('desk/navigate', listener)
  },
  // ── 自绘标题栏（frameless 主窗口）──────────────────────────────────
  // 窗口按钮与菜单弹出都必须由主进程执行；主进程逐个校验调用方是主窗口渲染进程。
  // 菜单只按「一级菜单名」弹出已存在的那份原生子菜单（渲染层造不出新菜单）。
  winMinimize: () => ipcRenderer.invoke('win/minimize'),
  winToggleMaximize: () => ipcRenderer.invoke('win/maximize'),
  winClose: () => ipcRenderer.invoke('win/close'),
  winState: () => ipcRenderer.invoke('win/state'),
  onWinState: (cb) => {
    if (typeof cb !== 'function') return () => {}
    const listener = (_e, payload) => cb(payload)
    ipcRenderer.on('win/state', listener)
    return () => ipcRenderer.removeListener('win/state', listener)
  },
  menuPopup: (label, x, y) => ipcRenderer.invoke('menu/popup', { label: String(label || ''), x: Number(x) || 0, y: Number(y) || 0 }),
  // 界面模式 → 窗口尺寸（经典模式收窄成 QQ 主面板宽度，效率模式还原）；主进程校验来源
  setUiMode: (mode) => ipcRenderer.invoke('win/ui-mode', mode === 'classic' ? 'classic' : 'efficiency'),
  // ── 资料卡小窗（显示在软件旁边，不遮挡页面）─────────────────────────
  // 主窗口只发「看谁」；卡片窗口自己只能关自己 / 报高度 / 请求跳转，改不了窗口尺寸与位置。
  cardOpen: (kind, oid, anchor) => ipcRenderer.invoke('card/open', {
    kind: String(kind || 'me'),
    oid: String(oid || ''),
    // 锚点矩形（头像在窗口内容里的坐标）：主进程用它判断「鼠标是否还停在头像上」，
    // 只看小窗有没有焦点做不到「鼠标移开就收起来」。
    anchor: anchor && typeof anchor === 'object'
      ? { x: Number(anchor.x) || 0, y: Number(anchor.y) || 0, w: Number(anchor.w) || 0, h: Number(anchor.h) || 0 }
      : null
  }),
  cardClose: () => ipcRenderer.invoke('card/close'),
  cardResize: (h) => ipcRenderer.invoke('card/resize', h),
  // 卡片窗口上报「鼠标是否在本窗内」：用户口径「箭头还在跳窗上时，跳窗不得隐藏消失」。
  // 只上报状态，窗口收不收由主进程决定（渲染层依旧没有关窗以外的窗口控制权）。
  cardHover: (inside) => ipcRenderer.invoke('card/hover', { inside: !!inside }),
  cardNav: (path, peer, group) => ipcRenderer.invoke('card/nav', {
    path: String(path || ''),
    peer: String(peer || ''),
    group: String(group || '')
  }),
  // 卡片里点「发消息」→ 主进程转发回主窗口，由消息页选中该会话
  onCardPeer: (cb) => {
    if (typeof cb !== 'function') return () => {}
    const listener = (_e, payload) => cb(payload)
    ipcRenderer.on('card/peer', listener)
    return () => ipcRenderer.removeListener('card/peer', listener)
  },
  // 群资料卡里点「发消息」→ 主窗口选中该群聊（与好友卡同一套通道，只是带 groupOpenid）
  onCardGroup: (cb) => {
    if (typeof cb !== 'function') return () => {}
    const listener = (_e, payload) => cb(payload)
    ipcRenderer.on('card/group', listener)
    return () => ipcRenderer.removeListener('card/group', listener)
  },
  // ── 悬浮球专用（仅球窗口自己的渲染进程会被主进程放行）────────────────
  orbMove: (pos) => ipcRenderer.invoke('orb/move', pos),
  orbToggle: () => ipcRenderer.invoke('orb/toggle'),
  orbClose: () => ipcRenderer.invoke('orb/close'),
  orbNavigate: (path) => ipcRenderer.invoke('orb/navigate', { path }),
  onOrbState: (cb) => {
    if (typeof cb !== 'function') return () => {}
    const listener = (_e, payload) => cb(payload)
    ipcRenderer.on('orb/state', listener)
    return () => ipcRenderer.removeListener('orb/state', listener)
  },
  // ── 机器人小宠专用（仅小宠窗口自己的渲染进程会被主进程放行）────────────────
  petState: () => ipcRenderer.invoke('pet/state'),
  petAct: (kind, outcome) => ipcRenderer.invoke('pet/act', { kind, outcome }),
  petMove: (delta) => ipcRenderer.invoke('pet/move', delta),
  petToggle: () => ipcRenderer.invoke('pet/toggle'),
  petClose: () => ipcRenderer.invoke('pet/close'),
  petRename: (name) => ipcRenderer.invoke('pet/rename', { name }),
  // 小宠可见性：主窗口（设置页）与悬浮球共用；主进程走 deskGuard，不与 pet/* 混用
  petVisible: () => ipcRenderer.invoke('pet/visible'),
  petShow: (visible) => ipcRenderer.invoke('pet/show', { visible: !!visible }),
  // 小宠可见性变更订阅：设置页 / 悬浮球 / 托盘任一处切换后，各端回读 pet/visible 真源
  onPetVisibleChanged: (cb) => {
    if (typeof cb !== 'function') return () => {}
    const listener = (_e, payload) => cb(payload)
    ipcRenderer.on('pet/visible-changed', listener)
    return () => ipcRenderer.removeListener('pet/visible-changed', listener)
  },
  // 花友花园小窗：visible 读写（主窗口/设置页/软件内页 + 花园窗自己），拖拽位移，隐藏
  gardenVisible: () => ipcRenderer.invoke('garden/visible'),
  gardenShow: (visible) => ipcRenderer.invoke('garden/show', { visible: !!visible }),
  gardenMove: (delta) => ipcRenderer.invoke('garden/move', delta),
  gardenClose: () => ipcRenderer.invoke('garden/close'),
  // 花园数据变更广播：任一端写操作后通知主进程，由主进程转发给主窗口 + 小窗，双端同源
  gardenChanged: () => ipcRenderer.invoke('garden/changed'),
  onGardenChanged: (cb) => {
    if (typeof cb !== 'function') return () => {}
    const listener = (_e, payload) => cb(payload)
    ipcRenderer.on('garden/changed', listener)
    return () => ipcRenderer.removeListener('garden/changed', listener)
  },
  onPetState: (cb) => {
    if (typeof cb !== 'function') return () => {}
    const listener = (_e, payload) => cb(payload)
    ipcRenderer.on('pet/state', listener)
    return () => ipcRenderer.removeListener('pet/state', listener)
  },
  // ── 应用内更新（无业务服务器：清单来自软件平台静态托管）──────────────────
  // 所有通道主进程都校验调用方是主窗口；安装信息一律主进程重新拉清单，渲染层传不得指定包路径。
  updateCheck: () => ipcRenderer.invoke('update/check'),
  updateInstall: () => ipcRenderer.invoke('update/install'),
  updateSnooze: (hours) => ipcRenderer.invoke('update/snooze', hours),
  updateSkip: (version) => ipcRenderer.invoke('update/skip', version),
  updateOpenDownload: (url) => ipcRenderer.invoke('update/open-download', url),
  // 主进程 → 渲染层：菜单「检查更新」/ 启动静默检查命中后推送给弹窗
  onUpdatePrompt: (cb) => {
    if (typeof cb !== 'function') return () => {}
    const listener = (_e, payload) => cb(payload)
    ipcRenderer.on('update/prompt', listener)
    return () => ipcRenderer.removeListener('update/prompt', listener)
  }
})
