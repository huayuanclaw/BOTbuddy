import React from 'react'
import BriefNote from "@/components/BriefNote"
import { Page } from '@/wx/page-runtime'
import { wx } from '@/wx'
import { call, callAuto } from '@/lib/api'
import { logout } from '@/lib/session'
import { getRouter } from '@/wx/bridge'
import {
  VISUAL_STYLES, VISUAL_STYLE_GROUPS, visualStylesOf, APPEARANCE_MODES,
  readVisualStyle, readAppearanceMode, applyVisualStyle, applyAppearanceMode,
  STYLE_FOCUS_KEY
} from '@/lib/visualStyle'
import { writeBotGate } from '@/lib/botGate'

// ── QQ 开放平台工作台（只读辅助）───────────────────────────────────────────
// 软件不提供、也不复刻 QQ 登录框：登录完全由腾讯官方页面在 <webview> 内完成。
// 这里只做两件事：把用户主动复制的 AppID 认出来、把页面已显示的文字里的 AppID 列成候选。
// AppSecret 平台不明文存储且生成需超管扫码，必须由用户手动粘贴一次（mybot/add 契约不变）。
const QQP_URL_DASHBOARD = 'https://q.qq.com/qqbot/dashboard/'
const QQP_URL_HOME = 'https://q.qq.com/'

function extractAppIds(text: string): string[] {
  const out: string[] = []
  const re = /(?<!\d)\d{8,12}(?!\d)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(String(text || ''))) !== null) {
    const id = m[0]
    if (/^1[3-9]\d{9}$/.test(id)) continue // 11 位手机号不是 AppID
    if (out.indexOf(id) < 0) out.push(id)
    if (out.length >= 20) break
  }
  return out
}

// 批量认领清单（CSV）：AppID,AppSecret[,昵称][,production|sandbox]
// 只解析用户主动粘贴的纯文本；不落盘、不写 localStorage、不回显 Secret。
// 支持半角/全角逗号与制表符；表头与 # 注释行自动跳过；上限 20 台防误粘贴。
function parseClaimsCsv(text: string): any[] {
  const out: any[] = []
  const lines = String(text || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
  for (const line of lines) {
    if (/^#|^\/\//.test(line)) continue
    const cells = line.split(/[,，\t]/).map((s) => s.trim().replace(/^["']+|["']+$/g, ''))
    const appId = cells[0] || ''
    const appSecret = cells[1] || ''
    if (/^(appid|app\s*id|应用id|机器人)$/i.test(appId)) continue
    // 与 extractAppIds 同口径：11 位手机号不是 AppID，误粘贴时拦下来而不是提交给后端
    if (!/^\d{8,12}$/.test(appId) || /^1[3-9]\d{9}$/.test(appId)) {
      out.push({ appId, appSecret: '', nickname: '', environment: 'production', invalid: 'AppID 需为 8~12 位纯数字（手机号不是 AppID）' })
    } else if (!appSecret) {
      out.push({ appId, appSecret: '', nickname: '', environment: 'production', invalid: 'AppSecret 为空' })
    } else {
      out.push({
        appId, appSecret, nickname: cells[2] || '',
        environment: /^sandbox$/i.test(cells[3] || '') ? 'sandbox' : 'production', invalid: ''
      })
    }
    if (out.length >= 20) break
  }
  return out
}

// 从内嵌页「已经显示出来的文字」里提取状态快照（只读、非官方数据源）。
// 只认页面上肉眼可见的标签 + 紧随其后的数字；识别不到就留空，绝不猜、绝不补。
function parsePlatformStats(text: string): any {
  const t = String(text || '')
  const num = (labels: string) => {
    const m = t.match(new RegExp('(?:' + labels + ')[^\\d]{0,10}(\\d[\\d,]*)'))
    return m ? m[1].replace(/,/g, '') : ''
  }
  return {
    users: num('累计用户|用户数|累计粉丝|成员数|用户总量'),
    groups: num('累计进群|群数|已添加群|群组数'),
    online: /(?:在线|运行中|已上线)/.test(t) ? '在线' : ''
  }
}

// 设置（P3 核心切片）：我的机器人（增/切/删/校验）· Webhook 回调地址 · Token 状态 ·
// Intents 配置 · 部署自检 · 管理员入口判定。
// 契约对齐小程序 pages/settings/settings.js。
// ⚠️ 切换机器人会改变服务端每次请求解析出的 botAppId（authUser 每次查库），
//    因此切换成功后必须重载本页所有按机器人隔离的数据；桌面端凭证只读且脱敏。
// 小宠可见性跨窗口同步：设置页 / 悬浮球 / 托盘任一处切换后都回读真源。
// 模块级管理订阅与轮询，重复进页面先清理旧的，避免叠加。
let _petVisOff: (() => void) | null = null
let _petVisTimer: number | null = null
function watchPetVisible(refresh: () => void) {
  const a: any = (window as any).botApi || {}
  if (_petVisOff) { _petVisOff(); _petVisOff = null }
  if (_petVisTimer !== null) { window.clearInterval(_petVisTimer); _petVisTimer = null }
  if (typeof a.onPetVisibleChanged === 'function') _petVisOff = a.onPetVisibleChanged(refresh)
  _petVisTimer = window.setInterval(refresh, 8000)
}

export const SettingsPage = Page({
  name: 'settings',
  data: {
    bots: [] as any[],
    activeAppId: '',
    activeBotName: '',
    webhookUrl: '',
    webhookInfo: null as any,
    tokenInfo: null as any,
    activeCredential: null as any,
    intents: [] as any[],
    intentsLoaded: false,
    selfcheck: null as any,
    adminInfo: { isAdmin: false, checked: false },
    account: '',
    // 界面风格：配色与明暗正交，切换只改 CSS 变量，不碰任何业务数据
    visualStyle: readVisualStyle(),
    visualStyles: VISUAL_STYLES,
    // 分区（经典配色 / 水墨国风）+ 每组的风格列表，参照 QQ 主题面板的分区呈现
    visualStyleGroups: VISUAL_STYLE_GROUPS.map((g: any) => ({
      ...g,
      items: visualStylesOf(g.id)
    })),
    appearanceMode: readAppearanceMode(),
    appearanceModes: APPEARANCE_MODES,
    // 桌面增强：开机自启 / 信息浮窗 / 气泡悬浮球（状态来自主进程真实回读）
    desk: {
      isElectron: false,
      loading: true,
      saving: '' as string,
      prefs: { autoStart: false, floatWindow: false, bubble: false, bubbleExpanded: false, bubblePos: null as any },
      autoLaunch: { ok: false, enabled: false, supported: true, reason: '' },
      orbVisible: false,
      // 机器人小宠可见性：真源独立（pet-state.json），从主进程回读，不与 desk.prefs 混用
      petVisible: false,
      // 花友花园小窗可见性：真源独立（garden-window-state.json），同样从主进程回读
      gardenVisible: false,
      hint: ''
    } as any,
    addForm: { nickname: '', appId: '', appSecret: '', environment: 'production' },
    expanded: { desk: true, myBots: true, credentials: false, authInfo: false, intents: false, adminPortal: false } as any,
    resultVisible: false,
    resultTitle: '',
    resultType: 'info' as string,
    resultLines: [] as string[],
    // QQ 开放平台工作台：默认折叠，不影响原有设置页布局与功能
    qqp: {
      open: false,
      isElectron: false,
      status: '',
      busy: false,
      candidates: [] as any[],
      currentUrl: QQP_URL_DASHBOARD,
      inputUrl: QQP_URL_DASHBOARD,
      // 批量认领：Secret 只在页面内存里，执行完立刻清空；结果表绝不回显 Secret
      batchOpen: false,
      batchText: '',
      batchHint: '',
      batchBusy: false,
      batchDone: false,
      batchRows: [] as any[],
      // 机器人状态快照（只读，非官方数据源）
      stats: null as any
    }
  },

  onLoad() {
    // 账号名取自登录时写入的 user_info（退出确认要让人看清「退的是哪个账号」）
    const info = wx.getStorageSync('user_info')
    this.setData({
      account: (info && info.username) || '',
      'qqp.isElectron': !!((window as any).botApi && (window as any).botApi.isElectron),
      // 每次进页面都回读偏好，避免别处切换后本页选中态过期
      visualStyle: readVisualStyle(),
      appearanceMode: readAppearanceMode()
    })
    this.reloadAll()
    this.loadDesk()
    // 小宠可见性：别处（悬浮球/托盘）切换后本页开关同步 + 轮询兜底
    watchPetVisible(() => this.loadDesk())
  },
  onShow() {
    this.setData({ visualStyle: readVisualStyle(), appearanceMode: readAppearanceMode() })
    this.reloadAll()
    this.loadDesk()
    // 标题栏 T 恤按钮跳过来时定位到「界面风格」（一次性标记，读完即删）
    this.focusStyleSection()
  },

  /**
   * 滚到「界面风格」区块：标题栏 T 恤按钮会先写一个一次性标记再跳转。
   * 页面首帧 DOM 还没提交 ⇒ 用短轮询重试，最多 ~1.2s；找不到就安静放弃（不报错、不弹提示）。
   */
  focusStyleSection() {
    let want = ''
    try { want = String(sessionStorage.getItem(STYLE_FOCUS_KEY) || '') } catch (e) { return }
    if (want !== 'style') return
    try { sessionStorage.removeItem(STYLE_FOCUS_KEY) } catch (e) { /* 删不掉也只影响这一次 */ }
    let tries = 0
    const run = () => {
      const el: any = document.getElementById('ps-style')
      if (!el) {
        if (++tries < 10) setTimeout(run, 120)
        return
      }
      // 对齐到顶部而不是居中：这张卡有 12 个风格（约 1000px 高），居中会把「界面风格」标题推出屏幕
      try { el.scrollIntoView({ block: 'start', behavior: 'smooth' }) } catch (e) { el.scrollIntoView() }
      el.classList.add('ps-style-focus')
      setTimeout(() => { try { el.classList.remove('ps-style-focus') } catch (e) {} }, 1600)
    }
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run)
    else setTimeout(run, 60)
  },

  reloadAll() {
    this.loadAccount()
    this.loadBots()
    this.loadWebhook()
    this.loadToken()
    this.loadIntents()
    this.loadActiveCredential()
    this.loadSelfcheck()
    this.loadAdmin()
  },

  showResult(title: string, type: string, lines: string[]) {
    this.setData({ resultVisible: true, resultTitle: title, resultType: type, resultLines: lines })
  },

  // 账号名以服务端为准（localStorage 的 user_info 只是登录那一刻的快照，可能缺失/过期）。
  // 退出的确认框必须能说清「退的是哪个账号」，取不到就如实留空，不编。
  async loadAccount() {
    const res: any = await call('auth/profile_get', {})
    if (res && res.ok && res.data && res.data.username) {
      this.setData({ account: res.data.username })
    }
  },

  toggleSection(e: any) {
    const k = e.currentTarget.dataset.key
    this.setData({ ['expanded.' + k]: !this.data.expanded[k] })
  },

  // ── 桌面增强：真实状态回读 + 显式写入 ────────────────────────────────────
  async loadDesk() {
    const api: any = (window as any).botApi
    const isElectron = !!api && !!api.deskState
    if (!isElectron) {
      this.setData({
        'desk.isElectron': false, 'desk.loading': false,
        'desk.hint': '当前是浏览器预览环境，开机自启与悬浮球仅在桌面客户端可用。'
      })
      return
    }
    this.setData({ 'desk.isElectron': true, 'desk.loading': true })
    // 小宠可见性独立回读：真源是 pet-state.json，不混进 desk.prefs；
    // 查询失败就保留上次显示，不编造状态，也不影响其余桌面偏好加载。
    let petVisible = this.data.desk.petVisible
    if (api.petVisible) {
      try {
        const pv: any = await api.petVisible()
        if (pv && pv.ok) petVisible = !!pv.visible
      } catch (e) { /* 回读失败保留上次值 */ }
    }
    // 花友花园小窗可见性独立回读：真源是 garden-window-state.json
    let gardenVisible = this.data.desk.gardenVisible
    if (api.gardenVisible) {
      try {
        const gv: any = await api.gardenVisible()
        if (gv && gv.ok) gardenVisible = !!gv.visible
      } catch (e) { /* 回读失败保留上次值 */ }
    }
    try {
      const r: any = await api.deskState()
      if (!r || !r.ok) {
        this.setData({ 'desk.loading': false, 'desk.petVisible': petVisible, 'desk.gardenVisible': gardenVisible, 'desk.hint': '读取桌面设置失败：' + ((r && r.reason) || '未知错误') })
        return
      }
      const h = r.prefsReason || (r.autoLaunch && r.autoLaunch.reason) || ''
      this.setData({
        'desk.loading': false,
        'desk.prefs': r.prefs || this.data.desk.prefs,
        'desk.autoLaunch': r.autoLaunch || this.data.desk.autoLaunch,
        'desk.orbVisible': !!r.orbVisible,
        'desk.petVisible': petVisible,
        'desk.gardenVisible': gardenVisible,
        'desk.hint': h
      })
    } catch (e: any) {
      this.setData({ 'desk.loading': false, 'desk.hint': '读取桌面设置异常：' + String((e && e.message) || e) })
    }
  },

  // 切换开关：先落主进程（含系统登录项写入），失败时回滚本地显示并给出原因。
  async toggleDesk(e: any) {
    const key = String((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.key) || '')
    const api: any = (window as any).botApi
    if (!key || !api || !api.deskSet || this.data.desk.saving) return
    const value = !(this.data.desk.prefs[key] === true)
    this.setData({ 'desk.saving': key, 'desk.hint': '正在设置…' })
    try {
      const r: any = await api.deskSet(key, value)
      if (r && r.ok) {
        const patch: any = { 'desk.saving': '', 'desk.prefs': r.prefs || this.data.desk.prefs, 'desk.hint': '' }
        if (key === 'autoStart') patch['desk.autoLaunch'] = { ok: true, enabled: !!r.value, supported: true, reason: '' }
        if (key === 'bubble') patch['desk.orbVisible'] = value
        this.setData(patch)
        this.showResult('桌面设置已更新', 'success', [this.deskLabel(key) + '已' + (value ? '开启' : '关闭')])
      } else {
        this.setData({ 'desk.saving': '', 'desk.hint': '设置失败：' + ((r && r.reason) || '未知错误') })
        this.showResult('桌面设置失败', 'error', [(r && r.reason) || '未知错误'])
        // 失败后重新回读真实状态，避免界面显示与系统实际状态不一致
        this.loadDesk()
      }
    } catch (err: any) {
      this.setData({ 'desk.saving': '', 'desk.hint': '设置异常：' + String((err && err.message) || err) })
      this.loadDesk()
    }
  },

  // 花友花园小窗显示/隐藏：走 garden/show 通道（真源与托盘、软件内页同一个 garden-window-state.json）。
  async toggleGarden() {
    const api: any = (window as any).botApi
    if (!api || !api.gardenShow || this.data.desk.saving) return
    const next = !this.data.desk.gardenVisible
    this.setData({ 'desk.saving': 'garden', 'desk.hint': '正在设置…' })
    try {
      const r: any = await api.gardenShow(next)
      if (r && r.ok) {
        this.setData({ 'desk.saving': '', 'desk.gardenVisible': !!r.visible, 'desk.hint': '' })
        this.showResult('花友花园小窗已' + (next ? '显示' : '隐藏'), 'success', ['开关状态已存到本机，重启软件后保持；花园数据随软件实时同步。'])
      } else {
        this.setData({ 'desk.saving': '', 'desk.hint': '设置失败：' + ((r && r.reason) || '未知错误') })
        this.showResult('花园小窗设置失败', 'error', [(r && r.reason) || '未知错误'])
        this.loadDesk()
      }
    } catch (err: any) {
      this.setData({ 'desk.saving': '', 'desk.hint': '设置异常：' + String((err && err.message) || err) })
      this.loadDesk()
    }
  },

  deskLabel(key: string) {
    return ({ autoStart: '开机自启', floatWindow: '信息浮窗', bubble: '气泡悬浮球' } as any)[key] || key
  },

  // 机器人小宠显示/隐藏：走专用 pet/show 通道（真源与托盘、悬浮球同一个 pet-state.json）。
  // 写入后立即用主进程回执更新开关；失败则重新回读真实状态，绝不让界面显示与窗口实际状态脱节。
  async togglePet() {
    const api: any = (window as any).botApi
    if (!api || !api.petShow || this.data.desk.saving) return
    const next = !this.data.desk.petVisible
    this.setData({ 'desk.saving': 'pet', 'desk.hint': '正在设置…' })
    try {
      const r: any = await api.petShow(next)
      if (r && r.ok) {
        this.setData({ 'desk.saving': '', 'desk.petVisible': !!r.visible, 'desk.hint': '' })
        this.showResult('机器人小宠已' + (next ? '显示' : '隐藏'), 'success', ['开关状态已存到本机，重启软件后保持。'])
      } else {
        this.setData({ 'desk.saving': '', 'desk.hint': '设置失败：' + ((r && r.reason) || '未知错误') })
        this.showResult('小宠设置失败', 'error', [(r && r.reason) || '未知错误'])
        this.loadDesk()
      }
    } catch (err: any) {
      this.setData({ 'desk.saving': '', 'desk.hint': '设置异常：' + String((err && err.message) || err) })
      this.loadDesk()
    }
  },

  // 视觉风格：先落偏好并广播（App 立即换 className），再更新本页选中态；
  // 数据源取 dataset，不依赖同批 setData 的回读时机。
  chooseVisualStyle(e: any) {
    const id = e.currentTarget.dataset.style
    const r = applyVisualStyle(id)
    this.setData({ visualStyle: r.id })
  },

  chooseAppearanceMode(e: any) {
    const mode = e.currentTarget.dataset.mode
    const r = applyAppearanceMode(mode)
    this.setData({ appearanceMode: r.id })
  },

  // 退出登录：确认 → 服务端作废 token → 清本地 → 回登录页（全流程在 lib/session 里）
  async doLogout() { await logout() },

  async loadBots() {
    const res: any = await call('mybot/list', {})
    if (res && res.ok) {
      const bots = (res.data && res.data.bots) || []
      const active = bots.find((b: any) => b.isActive)
      // 设置页是绑定状态的实时真源：增删/切换机器人后顺手同步门控，
      // 让业务页横幅立即纠正（此前缓存从不刷新，导致「已激活却提示未绑定」）。
      writeBotGate(!!active)
      this.setData({ bots, activeAppId: active ? active.appId : '', activeBotName: active ? active.nickname : '' })
    }
  },
  async loadWebhook() {
    // 沙箱反向代理会把后端收到的 Host 改写成内部域名 ⇒ 服务端按 Host 推导会得到
    // https://3000-xxx.sandbox... 这种 QQ 平台根本打不通的地址。浏览器才知道真实
    // 公开域名，这里把 location.origin / sharecode 显式传给服务端作为最高优先级。
    let origin = '', sharecode = ''
    try {
      origin = String((location && location.origin) || '')
      sharecode = new URLSearchParams((location && location.search) || '').get('sharecode') || ''
    } catch (e) { /* 非浏览器环境忽略 */ }
    const res: any = await call('mybot/callback_url', { publicBase: origin, sharecode })
    if (res && res.ok) this.setData({
      webhookUrl: (res.data && res.data.webhookUrl) || '',
      webhookInfo: res.data || null
    })
  },
  async loadToken() {
    const res: any = await call('settings/token_info', {})
    if (res && res.ok) this.setData({ tokenInfo: res.data })
  },
  async loadActiveCredential() {
    const res: any = await call('mybot/get_active', {})
    if (res && res.ok) this.setData({ activeCredential: res.data && res.data.active })
  },
  async loadIntents() {
    const res: any = await call('settings/intents_get', {})
    if (res && res.ok) this.setData({ intents: (res.data && res.data.intents) || [], intentsLoaded: true })
  },
  async loadSelfcheck() {
    const res: any = await call('mybot/selfcheck', {})
    if (res && res.ok) this.setData({ selfcheck: res.data })
  },
  async loadAdmin() {
    const res: any = await call('admin/check', {})
    if (res && res.ok) this.setData({ adminInfo: { isAdmin: !!res.data.isAdmin, checked: true } })
    else this.setData({ adminInfo: { isAdmin: false, checked: true } })
  },
  // 后台管理跳转（2026-11-19）：此前只显示「入口可用」文字没有动作；管理员点击直达 /admin。
  // 非管理员仍 fail-closed：服务端判定不过就不渲染跳转按钮，前端绝不本地放行。
  goAdmin() {
    const r: any = getRouter()
    if (r) r.navigate({ url: '/admin' })
  },

  onAddForm(e: any) {
    const k = e.target.dataset.field
    this.setData({ ['addForm.' + k]: e.target.value })
  },

  // ── QQ 开放平台工作台 ───────────────────────────────────────────────────
  qqpWebview(): any {
    return typeof document !== 'undefined' ? document.getElementById('qqp-webview') : null
  },

  toggleQQP() {
    const open = !this.data.qqp.open
    this.setData({ 'qqp.open': open })
    // 等 React 把容器渲染出来再挂载；webview 必须手动创建，
    // 因为 partition / src 这类属性要在插入 DOM 之前就设好（之后不可改）。
    if (open) setTimeout(() => this.qqpMount(), 80)
  },

  qqpMount() {
    const host = document.getElementById('qqp-frame')
    if (!host || this.qqpWebview()) return
    const api: any = (window as any).botApi
    if (!api || !api.isElectron) return // 浏览器预览：render 里给降级提示
    const wv: any = document.createElement('webview')
    wv.id = 'qqp-webview'
    wv.setAttribute('partition', 'persist:qqopen') // 登录态跨开关保留
    wv.setAttribute('src', QQP_URL_DASHBOARD)
    wv.setAttribute('allowpopups', 'true') // 扫码/快捷登录弹窗，由主进程白名单管控
    wv.style.width = '100%'
    wv.style.height = '100%'
    wv.style.border = '0'
    wv.addEventListener('dom-ready', () => {
      let u = ''
      try { u = wv.getURL() } catch (e) {}
      this.setData({ 'qqp.status': '页面已加载' + (u ? '：' + u : ''), 'qqp.currentUrl': u || QQP_URL_DASHBOARD })
    })
    wv.addEventListener('did-fail-load', (e: any) => {
      if (e && (e.isMainFrame === false || e.errorCode === -3)) return
      this.setData({ 'qqp.status': '页面加载失败（错误码 ' + (e && e.errorCode) + '）。可点「系统浏览器打开」完成登录。' })
    })
    host.appendChild(wv)
  },

  qqpOnUrl(e: any) { this.setData({ 'qqp.inputUrl': e.target.value }) },
  qqpGoInput() { this.qqpGo(String(this.data.qqp.inputUrl || '')) },
  async qqpNav(e: any) {
    const url = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset.url : ''
    if (url) await this.qqpGo(url)
  },

  // 统一入口：主进程白名单判权（显式 loadURL 不走 will-navigate，必须在这里再判一次），
  // 非桌面环境降级为同源正则，避免浏览器预览里加载到任意地址。
  async qqpGo(url: string) {
    const u = String(url || '').trim()
    let allowed = /^https:\/\/(?:[a-z0-9-]+\.)*qq\.com(?:\/|$)/i.test(u)
    const api: any = (window as any).botApi
    if (api && api.checkUrl) {
      try { allowed = !!(await api.checkUrl(u)) } catch (err) { allowed = false }
    }
    if (!u || !allowed) {
      this.setData({ 'qqp.status': '地址不在腾讯开放平台白名单内，已拒绝加载：' + (u || '（空）') })
      return
    }
    const wv: any = this.qqpWebview()
    if (wv && wv.loadURL) {
      try { wv.loadURL(u); this.setData({ 'qqp.currentUrl': u, 'qqp.status': '正在打开 ' + u }) }
      catch (err) { this.setData({ 'qqp.status': '打开失败：' + String(err) }) }
    } else this.setData({ 'qqp.status': '内嵌浏览器未就绪，请点「系统浏览器打开」。' })
  },

  qqpReload() { const wv: any = this.qqpWebview(); if (wv && wv.reload) wv.reload() },
  qqpBack() {
    const wv: any = this.qqpWebview()
    if (wv && wv.canGoBack && wv.canGoBack() && wv.goBack) wv.goBack()
  },

  qqpOpenSystem() {
    let url = QQP_URL_DASHBOARD
    try { const wv: any = this.qqpWebview(); url = (wv && wv.getURL && wv.getURL()) || QQP_URL_DASHBOARD } catch (e) {}
    const api: any = (window as any).botApi
    if (api && api.openExternal) {
      const r: any = api.openExternal(url)
      if (r && r.ok === false) {
        this.setData({ 'qqp.status': '打开失败：' + String(r.reason || '地址不在允许名单内') + '。可手动访问 ' + QQP_URL_DASHBOARD })
        return
      }
    } else if (typeof window !== 'undefined') window.open(url, '_blank')
    this.setData({ 'qqp.status': '已在系统浏览器打开腾讯官方页面（扫码 / 快捷登录更稳）；登录后复制 AppID / AppSecret 填到下方「新增机器人绑定」。' })
  },

  // 主路径：用户在官方页点「复制 AppID」→ 回软件点这里 → 自动填入绑定表单。
  // 只处理用户主动复制的纯文本，不碰 cookie、不调平台接口。
  async qqpFromClipboard() {
    const api: any = (window as any).botApi
    if (!api || !api.readClipboard) {
      this.setData({ 'qqp.status': '当前不是桌面客户端环境；请在平台点「复制 AppID」后直接粘到「新增机器人绑定」。' })
      return
    }
    const text = String((await api.readClipboard()) || '')
    const ids = extractAppIds(text)
    if (!ids.length) {
      this.setData({ 'qqp.status': '剪贴板里没识别到 8~12 位纯数字 AppID。请在该机器人的「开发管理」里点 AppID 右侧的「复制」后再试。' })
      return
    }
    this.setData({
      'addForm.appId': ids[0],
      'expanded.myBots': true,
      'qqp.candidates': ids.map((id) => ({ appId: id, nickname: '' })),
      'qqp.status': '识别到 ' + ids.length + ' 个候选，已把 ' + ids[0] + ' 填入「新增机器人绑定」，请核对后再补 App Secret。'
    })
    this.qqpRevealForm()
  },

  // 实验性兜底：只读当前页面已经显示出来的文字，不点击、不调接口、不读存储。
  // 平台改版导致识别不到是预期行为，降级到剪贴板 / 手动复制。
  async qqpScan() {
    const wv: any = this.qqpWebview()
    if (!wv || !wv.executeJavaScript) {
      this.setData({ 'qqp.status': '内嵌浏览器未就绪（仅打包后的桌面客户端可用）。' })
      return
    }
    this.setData({ 'qqp.busy': true, 'qqp.status': '正在读取当前页面已显示的文本…' })
    try {
      const raw = await wv.executeJavaScript('document && document.body ? document.body.innerText : ""')
      const text = String(raw || '')
      const ids = extractAppIds(text)
      const lines = text.split(/\n+/).map((s: string) => s.trim()).filter(Boolean)
      const cands = ids.slice(0, 12).map((id) => {
        const line = lines.find((l: string) => l.indexOf(id) >= 0) || ''
        const nm = (line.replace(id, '').match(/[\u4e00-\u9fa5A-Za-z0-9_\-]{2,20}/) || [''])[0]
        return { appId: id, nickname: nm }
      })
      const st = parsePlatformStats(text)
      this.setData({
        'qqp.busy': false,
        'qqp.candidates': cands,
        // 与 AppID 候选同一次只读扫描得到；非官方数据源，不留历史、不落库
        'qqp.stats': { ...st, at: new Date().toLocaleString('zh-CN') },
        'qqp.status': cands.length
          ? '页面文本中识别到 ' + cands.length + ' 个候选 AppID，请核对后点「填入」。状态快照已同步更新（只读）。'
          : '当前页面文本里没有 AppID；机器人列表卡片通常不显示 AppID，请进入该机器人的「开发管理」再复制。状态快照已尝试读取。'
      })
    } catch (e) {
      this.setData({ 'qqp.busy': false, 'qqp.status': '读取失败：' + String(e) + '。可改用「从剪贴板识别」。' })
    }
  },

  qqpFill(e: any) {
    const ds = (e && e.currentTarget && e.currentTarget.dataset) || {}
    const id = String(ds.appid || '')
    if (!id) return
    const nick = String(ds.nickname || '')
    const patch: any = {
      'addForm.appId': id,
      'expanded.myBots': true,
      'qqp.status': '已填入 ' + id + '，请补 App Secret 后点「添加」。'
    }
    if (nick && !this.data.addForm.nickname) patch['addForm.nickname'] = nick
    this.setData(patch)
    this.qqpRevealForm()
  },

  qqpRevealForm() {
    setTimeout(() => {
      try {
        const el: any = document.querySelector('.page-settings .subform')
        if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'center' })
      } catch (e) {}
    }, 90)
  },

  // ── 批量认领清单：逐台真校验 + 一键切换激活 ─────────────────────────────
  qqpToggleBatch() { this.setData({ 'qqp.batchOpen': !this.data.qqp.batchOpen }) },
  qqpBatchText(e: any) { this.setData({ 'qqp.batchText': e.target.value, 'qqp.batchDone': false }) },
  async qqpBatchFromClipboard() {
    const api: any = (window as any).botApi
    if (!api || !api.readClipboard) {
      this.setData({ 'qqp.batchHint': '当前不是桌面客户端环境，请直接把清单粘贴到下方文本框。' })
      return
    }
    this.setData({
      'qqp.batchText': String((await api.readClipboard()) || ''),
      'qqp.batchDone': false,
      'qqp.batchHint': '已从剪贴板载入，请先点「预览清单」核对，再执行认领。'
    })
  },
  qqpBatchPreview() {
    const rows = parseClaimsCsv(this.data.qqp.batchText)
    const valid = rows.filter((r: any) => !r.invalid).length
    this.setData({
      'qqp.batchRows': rows, 'qqp.batchDone': false,
      'qqp.batchHint': rows.length
        ? '解析到 ' + rows.length + ' 行，其中 ' + valid + ' 行可提交；清单里绝不回显 Secret。'
        : '清单为空，请先粘贴 CSV 或点「从剪贴板载入」。'
    })
  },
  async qqpBatchRun() {
    const rows = parseClaimsCsv(this.data.qqp.batchText)
    if (!rows.length) { this.setData({ 'qqp.batchHint': '清单为空，请先粘贴并预览。' }); return }
    if (this.data.qqp.batchBusy) return
    const validCount = rows.filter((r: any) => !r.invalid).length
    // 批量写库前显式确认；Electron 里 confirm 被禁用时返回 undefined 不能误判成「取消」
    const confirmed = (typeof window !== 'undefined' && window.confirm)
      ? window.confirm('即将逐台提交 ' + validCount + ' 台机器人（共 ' + rows.length + ' 行，' + (rows.length - validCount) +
        ' 行不合法会跳过）。\n每台都会真保存凭据并换取 access_token，激活位会随提交移动。继续吗？')
      : true
    if (confirmed === false) return
    this.setData({ 'qqp.batchBusy': true, 'qqp.batchRows': [], 'qqp.batchHint': '正在逐台保存并真校验…' })
    const results: any[] = []
    for (const r of rows) {
      this.setData({ 'qqp.batchHint': '正在处理第 ' + (results.length + 1) + '/' + rows.length + ' 台：' + (r.appId || '（空行）') })
      if (r.invalid) { results.push({ appId: r.appId, nickname: r.nickname, verified: false, message: r.invalid }); continue }
      let res: any = null
      try {
        res = await callAuto('mybot/add', {
          appId: r.appId, appSecret: r.appSecret,
          nickname: r.nickname || r.appId, environment: r.environment
        }, '校验 ' + r.appId + ' 中...')
      } catch (err) {
        results.push({ appId: r.appId, nickname: r.nickname, verified: false, message: '请求异常：' + String(err) })
        continue
      }
      const d = (res && res.data) || {}
      // 后端 mybot/add 即使校验未通过也返回 ok:true，必须看 data.verified 才能判定
      const verified = !!(res && res.ok && d.verified)
      results.push({
        appId: r.appId, nickname: r.nickname || r.appId, verified,
        message: verified
          ? '已拿到 access_token（长度 ' + (d.tokenLength || '-') + '）'
          : String((res && res.message) || d.error || '未知原因')
      })
    }
    // Secret 只存在于本次会话内存：执行完立刻清空输入，绝不写本地文件或持久化存储
    this.setData({
      'qqp.batchBusy': false, 'qqp.batchRows': results, 'qqp.batchDone': true, 'qqp.batchText': '',
      'qqp.batchHint': '完成：' + results.filter((x: any) => x.verified).length + '/' + results.length +
        ' 台校验通过。逐台串行执行，最后提交的那台默认占激活位；可在结果行点「设为当前」切换。'
    })
    this.loadBots()
  },
  async qqpBatchSwitch(e: any) {
    const appId = String((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.appid) || '')
    if (!appId) return
    const res: any = await callAuto('mybot/switch', { appId }, '切换中...')
    if (res && res.ok) { this.setData({ 'qqp.batchHint': '已切换激活机器人：' + appId }); this.reloadAll() }
    else this.setData({ 'qqp.batchHint': '切换失败：' + String((res && res.message) || '未知错误') })
  },
  qqpBatchClear() {
    this.setData({ 'qqp.batchText': '', 'qqp.batchRows': [], 'qqp.batchDone': false, 'qqp.batchHint': '已清空（Secret 不会残留）。' })
  },

  async addBot() {
    const f = this.data.addForm
    // 后端现在是「保存 + 立刻真校验」：同一 App ID 重复提交 = 更新凭据，
    // 所以 App Secret 被重置后不用先删绑定（激活中的机器人也删不掉）。
    const res: any = await callAuto('mybot/add', f, '保存并校验中...')
    if (res && res.ok) {
      const d = res.data || {}
      const verified = !!d.verified
      this.setData({ addForm: { nickname: '', appId: '', appSecret: '', environment: 'production' } })
      this.showResult(
        verified ? (d.rebind ? '凭据已更新并通过校验' : '机器人已添加并通过校验') : '已保存，但校验未通过',
        verified ? 'success' : 'error',
        verified
          ? ['已成功获取 access_token（长度 ' + (d.tokenLength || '-') + '）' + (d.rebind ? '，旧指纹已覆盖' : '') + '。']
          : [String((res && res.message) || d.error || '未知原因'),
             '凭证已存进库，修好后直接再提交同一个 App ID 覆盖即可（不必删除绑定）。']
      )
      this.loadBots()
    } else this.showResult('保存失败', 'error', [(res && res.message) || '未知错误'])
  },

  async switchBot(e: any) {
    const appId = e.currentTarget.dataset.appid
    const nickname = e.currentTarget.dataset.nickname
    const res: any = await callAuto('mybot/switch', { appId }, '切换中...')
    if (res && res.ok) {
      this.setData({ activeAppId: appId, activeBotName: nickname || appId })
      this.showResult('已切换激活机器人', 'success', [
        '当前机器人：' + (nickname || appId) + '（' + appId + '）',
        '后续请求的归属键已更新，按机器人隔离的数据会随新机器人重新加载。'
      ])
      this.reloadAll()
    } else this.showResult('切换失败', 'error', [(res && res.message) || '未知错误'])
  },

  async deleteBot(e: any) {
    const appId = e.currentTarget.dataset.appid
    const res: any = await callAuto('mybot/delete', { appId }, '删除中...')
    if (res && res.ok) { this.showResult('已删除', 'success', [res.message]); this.loadBots() }
    else this.showResult('删除失败', 'error', [(res && res.message) || '未知错误'])
  },

  async verifyBot(e: any) {
    const res: any = await callAuto('mybot/verify', { appId: e.currentTarget.dataset.appid }, '校验中...')
    if (res && res.ok) {
      const okv = !!(res.data && res.data.verified)
      // 后端现在真的去换 token：失败时必须把原因（error/lastError）说清楚，不能只说「未通过」
      const lines = okv
        ? ['已成功获取 app_access_token（token 长度 ' + (res.data.tokenLength || '-') + '）', '机器人已标记为 online']
        : [res.data && (res.data.error || res.data.reason) || res.message || '未知原因']
      this.showResult(okv ? '凭证校验通过' : '凭证校验失败（已如实记录原因）', okv ? 'success' : 'error', lines)
    }
    this.loadBots()
  },

  async refreshToken() {
    const res: any = await callAuto('dashboard/refresh_token', {}, '刷新中...')
    if (res && res.ok) { this.showResult('Token 刷新', res.data.refreshed ? 'success' : 'info', [res.data.reason || res.message]); this.loadToken() }
  },

  toggleIntent(e: any) {
    const key = e.currentTarget.dataset.key
    const intents = this.data.intents.map((x: any) => x.key === key ? { ...x, enabled: !x.enabled } : x)
    this.setData({ intents })
  },

  async saveIntents() {
    const obj: any = {}
    for (const i of this.data.intents) obj[i.key] = !!i.enabled
    const res: any = await callAuto('settings/intents_set', { intents: obj }, '保存中...')
    if (res && res.ok) { this.showResult('Intents 已保存', 'success', ['作用于当前激活机器人：' + (this.data.activeAppId || '（无）')]); this.loadIntents() }
    else this.showResult('保存失败', 'error', [(res && res.message) || '未知错误'])
  },

  render(ctx: any) {
    const d = ctx.data
    const t = d.tokenInfo || {}
    const cred = d.activeCredential || {}
    const sc = d.selfcheck || {}
    return (
      <div className="page-settings">
        <h2>设置</h2>
        <div className="hint">当前激活机器人：{d.activeBotName || '（无）'} {d.activeAppId ? '· ' + d.activeAppId : ''}。切换后按机器人隔离的数据会整体变化。</div>

        {d.resultVisible && (
          <div className="card">
            <div className="btn-row">
              <b className={d.resultType === 'error' ? 'err' : (d.resultType === 'success' ? 'ok' : '')}>{d.resultTitle}</b>
              <button className="link" onClick={() => ctx.setData({ resultVisible: false })}>关闭</button>
            </div>
            {d.resultLines.map((l: string, i: number) => <div key={i} className="meta">{l}</div>)}
          </div>
        )}

        {/* 界面风格：与明暗基调正交；切换只改 CSS 变量，不碰业务数据与交互。
            id=ps-style：标题栏 T 恤按钮跳过来时按它定位（见 focusStyleSection）。 */}
        <div className="card" id="ps-style">
          <div className="btn-row">
            <b>界面风格</b>
            <span className="meta">
              当前：{(d.visualStyles.find((s: any) => s.id === d.visualStyle) || d.visualStyles[0]).name}
              {' · '}全局配色与圆角即时生效，不影响功能
            </span>
          </div>
          {/* 按分区渲染（参照 QQ 主题面板）：每张卡片顶部是该风格的整套底色预览，
              下方是名称/描述；选中态主色描边 + 右上角勾选。 */}
          {d.visualStyleGroups.map((g: any) => (
            <div className="ps-style-group" key={g.id} data-group={g.id}>
              <b>{g.name}</b>
              <span className="meta">{g.desc}</span>
              <div className="ps-style-grid">
                {g.items.map((s: any) => (
                  <button
                    key={s.id}
                    type="button"
                    className={'ps-style-card' + (d.visualStyle === s.id ? ' selected' : '')}
                    data-style={s.id}
                    onClick={ctx.chooseVisualStyle}
                    aria-pressed={d.visualStyle === s.id}
                    title={s.name + ' · ' + s.desc}
                  >
                    <span
                      className="ps-style-thumb"
                      style={{ background: 'linear-gradient(135deg, ' + s.panel + ' 0%, ' + s.swatch[0] + ' 100%)' }}
                    >
                      <i style={{ background: s.swatch[0] }} />
                      <i style={{ background: s.swatch[1] }} />
                    </span>
                    <span className="ps-style-body">
                      <b>{s.name}</b>
                      <span className="meta">{s.desc}</span>
                      {d.visualStyle === s.id && <span className="ps-style-on">✓ 当前使用</span>}
                    </span>
                    {d.visualStyle === s.id && <span className="ps-style-check">✓</span>}
                  </button>
                ))}
              </div>
            </div>
          ))}
          <div className="ps-appearance">
            <label>明暗基调</label>
            {d.appearanceModes.map((m: any) => (
              <button
                key={m.id}
                type="button"
                className={'chip' + (d.appearanceMode === m.id ? ' on' : '')}
                data-mode={m.id}
                onClick={ctx.chooseAppearanceMode}
                aria-pressed={d.appearanceMode === m.id}
              >
                {d.appearanceMode === m.id ? '✓ ' : ''}{m.name}
              </button>
            ))}
            <span className="meta">跟随系统时由操作系统外观决定</span>
          </div>
        </div>

        {/* 桌面增强：开机自启 / 信息浮窗 / 气泡悬浮球（仅桌面客户端可用） */}
        <div className="card desk-card">
          <div className="btn-row">
            <b className="link" data-key="desk" onClick={ctx.toggleSection}>{d.expanded.desk ? '▾' : '▸'} 桌面增强（开机自启 · 浮窗 · 悬浮球 · 小宠）</b>
            <span className="meta">{d.desk.isElectron ? (d.desk.loading ? '读取中…' : ((d.desk.orbVisible ? '悬浮球已显示' : '悬浮球已隐藏') + ' · 小宠' + (d.desk.petVisible ? '已显示' : '已隐藏') + ' · 花园' + (d.desk.gardenVisible ? '已显示' : '已隐藏'))) : '仅桌面客户端'}</span>
          </div>
          {d.expanded.desk && (
            <>
              {!d.desk.isElectron && (
                <div className="hint">当前是浏览器预览环境，以下功能依赖桌面客户端的系统能力（登录项、无边框窗口），请在软件内使用。</div>
              )}
              {d.desk.isElectron && (
                <>
                  <label className={'desk-row' + (d.desk.saving === 'autoStart' ? ' busy' : '')}>
                    <span className="desk-row-main">
                      <b>开机自动启动</b>
                      <span className="meta">开机或重启后自动运行 BOTbuddy，常驻托盘不弹窗</span>
                    </span>
                    <button type="button" className={'desk-switch' + (d.desk.prefs.autoStart ? ' on' : '')}
                      data-key="autoStart" disabled={!!d.desk.saving}
                      aria-pressed={!!d.desk.prefs.autoStart} onClick={ctx.toggleDesk}>
                      <span className="desk-knob" />
                      <span className="desk-switch-text">{d.desk.saving === 'autoStart' ? '设置中…' : (d.desk.prefs.autoStart ? '已开启' : '已关闭')}</span>
                    </button>
                  </label>
                  {!d.desk.autoLaunch.supported && (
                    <div className="hint">当前系统不支持开机自启：{d.desk.autoLaunch.reason || '请改用系统启动项管理'}</div>
                  )}
                  <label className={'desk-row' + (d.desk.saving === 'bubble' ? ' busy' : '')}>
                    <span className="desk-row-main">
                      <b>气泡悬浮球</b>
                      <span className="meta">桌面常驻小球，可拖拽移动，点击展开 / 收起快捷面板</span>
                    </span>
                    <button type="button" className={'desk-switch' + (d.desk.prefs.bubble ? ' on' : '')}
                      data-key="bubble" disabled={!!d.desk.saving}
                      aria-pressed={!!d.desk.prefs.bubble} onClick={ctx.toggleDesk}>
                      <span className="desk-knob" />
                      <span className="desk-switch-text">{d.desk.saving === 'bubble' ? '设置中…' : (d.desk.prefs.bubble ? '已开启' : '已关闭')}</span>
                    </button>
                  </label>
                  <label className={'desk-row' + (d.desk.saving === 'floatWindow' ? ' busy' : '')}>
                    <span className="desk-row-main">
                      <b>信息浮窗</b>
                      <span className="meta">展开悬浮球后显示待办事件、机器人状态与快捷入口（需先开启悬浮球）</span>
                    </span>
                    <button type="button" className={'desk-switch' + (d.desk.prefs.floatWindow ? ' on' : '')}
                      data-key="floatWindow" disabled={!!d.desk.saving || !d.desk.prefs.bubble}
                      aria-pressed={!!d.desk.prefs.floatWindow} onClick={ctx.toggleDesk}>
                      <span className="desk-knob" />
                      <span className="desk-switch-text">{d.desk.saving === 'floatWindow' ? '设置中…' : (d.desk.prefs.floatWindow ? '已开启' : '已关闭')}</span>
                    </button>
                  </label>
                  <label className={'desk-row' + (d.desk.saving === 'pet' ? ' busy' : '')}>
                    <span className="desk-row-main">
                      <b>机器人小宠</b>
                      <span className="meta">桌面常驻的机甲小宠：可喂食、逗玩、查看成长状态；此开关即时显示 / 隐藏</span>
                    </span>
                    <button type="button" className={'desk-switch' + (d.desk.petVisible ? ' on' : '')}
                      data-key="pet" disabled={!!d.desk.saving}
                      aria-pressed={!!d.desk.petVisible} onClick={ctx.togglePet}>
                      <span className="desk-knob" />
                      <span className="desk-switch-text">{d.desk.saving === 'pet' ? '设置中…' : (d.desk.petVisible ? '已显示' : '已隐藏')}</span>
                    </button>
                  </label>
                  <label className={'desk-row' + (d.desk.saving === 'garden' ? ' busy' : '')}>
                    <span className="desk-row-main">
                      <b>花友花园小窗</b>
                      <span className="meta">桌面常驻的种花小窗：看花卉从种子到绽放的成长过程；与「花友游戏」页同一份数据，此开关即时显示 / 隐藏</span>
                    </span>
                    <button type="button" className={'desk-switch' + (d.desk.gardenVisible ? ' on' : '')}
                      data-key="garden" disabled={!!d.desk.saving}
                      aria-pressed={!!d.desk.gardenVisible} onClick={ctx.toggleGarden}>
                      <span className="desk-knob" />
                      <span className="desk-switch-text">{d.desk.saving === 'garden' ? '设置中…' : (d.desk.gardenVisible ? '已显示' : '已隐藏')}</span>
                    </button>
                  </label>
                  {d.desk.hint && <div className="hint">{d.desk.hint}</div>}
                  <div className="hint">悬浮球、小宠与花园小窗的位置、开关状态会保存在本机；关闭软件不会丢失设置。托盘菜单也可快速显示 / 隐藏这三者。</div>
                </>
              )}
            </>
          )}
        </div>

        {/* 我的机器人 */}
        <div className="card">
          <div className="btn-row"><b className="link" data-key="myBots" onClick={ctx.toggleSection}>{d.expanded.myBots ? '▾' : '▸'} 我的机器人（{d.bots.length}）</b></div>
          {d.expanded.myBots && (
            <>
              {d.bots.map((b: any) => (
                <div key={b.appId} className={'list-item' + (b.isActive ? ' row-sel' : '')}>
                  <div className="btn-row">
                    <b>{b.nickname}</b>
                    <span className="meta">{b.appId} · {b.environment} · {b.status}</span>
                    {b.isActive && <span className="badge">当前激活</span>}
                  </div>
                  <div className="sub-actions">
                    {!b.isActive && <button className="link" data-appid={b.appId} data-nickname={b.nickname} onClick={ctx.switchBot}>切换为当前</button>}
                    <button className="link" data-appid={b.appId} onClick={ctx.verifyBot}>校验凭证</button>
                    {!b.isActive && <button className="link danger" data-appid={b.appId} onClick={ctx.deleteBot}>删除</button>}
                  </div>
                </div>
              ))}
              <div className="subform">
                <b>新增机器人绑定</b>
                <div className="grid">
                  <div className="field"><label>昵称</label><input className="input" data-field="nickname" value={d.addForm.nickname} onChange={ctx.onAddForm} /></div>
                  <div className="field"><label>App ID（8~12 位数字）</label><input className="input" data-field="appId" value={d.addForm.appId} onChange={ctx.onAddForm} /></div>
                  <div className="field"><label>App Secret</label><input className="input" type="password" data-field="appSecret" value={d.addForm.appSecret} onChange={ctx.onAddForm} /></div>
                  <div className="field"><label>环境</label><select data-field="environment" value={d.addForm.environment} onChange={ctx.onAddForm}><option value="production">正式</option><option value="sandbox">沙箱</option></select></div>
                </div>
                <button className="btn" onClick={ctx.addBot}>添加</button>
              </div>
            </>
          )}
        </div>

        {/* QQ 开放平台工作台：内嵌腾讯官方登录页，软件不接触密码 / Cookie / AppSecret */}
        <div className="card qqp-card">
          <div className="btn-row"><b className="link" onClick={ctx.toggleQQP}>{d.qqp.open ? '▾' : '▸'} QQ 开放平台工作台（登录 · 查看我的机器人 · 辅助填表）</b></div>
          {d.qqp.open && (
            <>
              <BriefNote tone="info">登录由腾讯官方页面完成，软件不读取、不保存你的 QQ 密码、Cookie 与 AppSecret。AppSecret 只能在平台「开发管理」由超级管理员扫码生成后手动粘贴一次。</BriefNote>
              <div className="qqp-bar">
                {/* 网页版没有 Electron webview：只保留真正能用的入口，不摆点了没反应的按钮 */}
                {d.qqp.isElectron && (
                  <>
                    <button className="btn ghost" data-url={QQP_URL_DASHBOARD} onClick={ctx.qqpNav}>我的机器人</button>
                    <button className="btn ghost" data-url={QQP_URL_HOME} onClick={ctx.qqpNav}>开放平台首页</button>
                    <button className="btn ghost" onClick={ctx.qqpBack}>后退</button>
                    <button className="btn ghost" onClick={ctx.qqpReload}>刷新</button>
                    <button className="btn ghost" onClick={ctx.qqpScan} disabled={!!d.qqp.busy}>{d.qqp.busy ? '读取中…' : '读取页面候选'}</button>
                  </>
                )}
                <button className="btn" onClick={ctx.qqpOpenSystem}>系统浏览器打开</button>
                <button className="btn ghost" onClick={ctx.qqpFromClipboard}>从剪贴板识别 AppID</button>
              </div>
              {d.qqp.isElectron && (
                <div className="qqp-addr">
                  <input className="input" value={d.qqp.inputUrl} onChange={ctx.qqpOnUrl} placeholder="https://q.qq.com/qqbot/dashboard/" />
                  <button className="btn ghost" onClick={ctx.qqpGoInput}>打开地址</button>
                </div>
              )}
              {!d.qqp.isElectron
                ? <div className="qqp-fallback">网页版工作台不支持内嵌腾讯登录页（官方页面禁止被嵌入）。请点「系统浏览器打开」在官方页登录 → 进入「我的机器人 / 开发管理」→ 复制 AppID 与 AppSecret → 回到下方「新增机器人绑定」粘贴添加。内嵌登录仅在打包后的桌面客户端可用。</div>
                : <div className="qqp-frame" id="qqp-frame" />}
              <div className="qqp-status">{d.qqp.status || (d.qqp.isElectron
                ? '内嵌浏览器使用独立登录会话（persist:qqopen），关闭再打开仍保留登录态。若快捷登录控件不可用，请选「其他登录方式」扫码或账密登录。'
                : '网页版请在系统浏览器完成登录；复制 AppID 后可点「从剪贴板识别 AppID」自动填入绑定表单。')}</div>
              {d.qqp.candidates.length > 0 && (
                <div className="qqp-cands">
                  <b>候选 AppID（需人工核对）</b>
                  {d.qqp.candidates.map((c: any) => (
                    <div key={c.appId} className="qqp-cand">
                      <span className="meta">{c.appId}{c.nickname ? ' · ' + c.nickname : ''}</span>
                      <button className="link" data-appid={c.appId} data-nickname={c.nickname} onClick={ctx.qqpFill}>填入绑定表单</button>
                    </div>
                  ))}
                </div>
              )}
              {/* 机器人状态快照：只读，明确标注非官方数据源；网页版没有内嵌页可扫，不展示 */}
              {d.qqp.isElectron && (
                <div className="qqp-stats">
                  <div className="btn-row"><b>机器人状态快照（只读）</b><span className="meta">非官方数据源</span></div>
                  <div className="grid">
                    <div className="stat"><span className="meta">在线状态</span><b>{d.qqp.stats ? (d.qqp.stats.online || '未识别') : '--'}</b></div>
                    <div className="stat"><span className="meta">累计用户</span><b>{d.qqp.stats ? (d.qqp.stats.users || '--') : '--'}</b></div>
                    <div className="stat"><span className="meta">累计进群</span><b>{d.qqp.stats ? (d.qqp.stats.groups || '--') : '--'}</b></div>
                    <div className="stat"><span className="meta">快照时间</span><b>{d.qqp.stats ? d.qqp.stats.at : '--'}</b></div>
                  </div>
                  <BriefNote tone="info">数据仅来自内嵌页当前可见文字（与「读取页面候选」同一次只读扫描），不是平台官方接口、不自动刷新、不写入自有后端、不留历史；平台改版或页面没显示该字段时会留空，请以平台页面为准，不要据此结算。</BriefNote>
                </div>
              )}

              {/* 批量认领清单：CSV → 逐台真校验 → 一键切换激活 */}
              <div className="qqp-batch">
                <div className="btn-row">
                  <b className="link" onClick={ctx.qqpToggleBatch}>{d.qqp.batchOpen ? '▾' : '▸'} 多台机器人批量认领（CSV → 真校验 → 切换激活）</b>
                </div>
                {d.qqp.batchOpen && (
                  <>
                    <BriefNote tone="info">
                      每行一台：<code>AppID, AppSecret, 昵称（可选）, production|sandbox（可选）</code>。支持中英文逗号 / 制表符、表头与 # 注释行，最多 20 台。
                      AppSecret 平台只显示一次，只能由你手动粘贴；清单只留在当前会话内存，执行后立即清空，不写文件、不进日志、结果表不回显。
                    </BriefNote>
                    <textarea className="qqp-textarea" rows={5} value={d.qqp.batchText} onChange={ctx.qqpBatchText}
                      placeholder={'appId,appSecret,nickname\n1903408736,xxxxxxxx,花园助手\n1903407841,yyyyyyyy,养护工具'} />
                    <div className="qqp-bar">
                      <button className="btn ghost" onClick={ctx.qqpBatchFromClipboard}>从剪贴板载入</button>
                      <button className="btn ghost" onClick={ctx.qqpBatchPreview}>预览清单</button>
                      <button className="btn" onClick={ctx.qqpBatchRun} disabled={!!d.qqp.batchBusy}>{d.qqp.batchBusy ? '认领中…' : '开始认领'}</button>
                      <button className="btn ghost" onClick={ctx.qqpBatchClear}>清空</button>
                    </div>
                    {d.qqp.batchHint && <div className="qqp-status">{d.qqp.batchHint}</div>}
                    {d.qqp.batchRows.length > 0 && (
                      <div className="qqp-table">
                        <div className="qqp-tr qqp-th"><span>AppID</span><span>昵称</span><span>结果 / 原因</span><span>操作</span></div>
                        {d.qqp.batchRows.map((r: any, i: number) => (
                          <div key={r.appId + '-' + i} className="qqp-tr">
                            <span className="meta">{r.appId || '（空行）'}</span>
                            <span className="meta">{r.nickname || '--'}</span>
                            <span className={'meta ' + (d.qqp.batchDone ? (r.verified ? 'ok' : 'err') : '')}>
                              {r.message || r.invalid || '待提交（Secret 已隐藏）'}
                            </span>
                            <span>{d.qqp.batchDone && r.verified && <button className="link" data-appid={r.appId} onClick={ctx.qqpBatchSwitch}>设为当前</button>}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
              <BriefNote tone="info">「读取页面候选」只读取当前页面已显示的文字（document.body.innerText），不调用任何平台私有接口、不点击任何按钮；平台改版后识别不到属正常，请改用剪贴板或手动复制。</BriefNote>
            </>
          )}
        </div>

        {/* 凭证（脱敏） */}
        <div className="card">
          <div className="btn-row"><b className="link" data-key="credentials" onClick={ctx.toggleSection}>{d.expanded.credentials ? '▾' : '▸'} 当前机器人凭证（只读）</b></div>
          {d.expanded.credentials && (
            <div className="grid">
              <div className="stat"><span className="meta">App ID</span><b>{cred.appId || '--'}</b></div>
              <div className="stat"><span className="meta">内部归属键</span><b>{cred.botAppId || '--'}</b></div>
              <div className="stat"><span className="meta">Secret 长度</span><b>{cred.secret ? cred.secret.length : '--'}</b></div>
              <div className="stat"><span className="meta">Secret 前缀</span><b>{cred.secret ? cred.secret.prefix + '…' : '--'}</b></div>
            </div>
          )}
          {d.expanded.credentials && <div className="hint">完整凭证不出服务端，仅返回长度与前 6 位。</div>}
        </div>

        {/* 认证与连接 */}
        <div className="card">
          <div className="btn-row"><b className="link" data-key="authInfo" onClick={ctx.toggleSection}>{d.expanded.authInfo ? '▾' : '▸'} 认证与连接</b></div>
          {d.expanded.authInfo && (
            <>
              <div className="grid">
                <div className="stat"><span className="meta">QQ 凭据</span><b className={t.configured ? 'ok' : 'err'}>{t.configured ? '已配置' : '未配置（降级）'}</b></div>
                <div className="stat"><span className="meta">凭据来源</span><b>{t.source === 'bot' ? '机器人自身（' + (t.appId || '') + '）' : t.source === 'env' ? '.env 全局' : '无'}</b></div>
                <div className="stat"><span className="meta">Token 状态</span><b>{t.tokenStatus || '--'}</b></div>
                <div className="stat"><span className="meta">凭证长度 / 前缀</span><b>{t.secretLength || 0} / {t.secretPrefix || '--'}…</b></div>
              </div>
              <div className="ps-webhook-field">
                <div className="ps-webhook-head">
                  <label>Webhook 回调地址</label>
                  <span className="meta">仅切换成 Webhook 接入时才需要 · 必须带 ?appId=，否则服务端找不到该机器人的 Secret 验签；WorkBuddy 托管链接还必须带 sharecode</span>
                </div>
                <BriefNote tone="info">当前接入方式默认是 WebSocket（出站长连接），不需要在 QQ 平台填回调地址。只有你在 QQ 开放平台把「事件订阅与回调 → 接入方式」改成 Webhook 时，才把下面整条地址填进去。</BriefNote>
                <input className="input" readOnly value={d.webhookUrl} />
                {d.webhookInfo && d.webhookInfo.note && <div className="meta">{d.webhookInfo.note}</div>}
                {d.webhookInfo && d.webhookInfo.shareCodeRequired && (
                  <div className="err">当前链接缺少 sharecode，QQ 回调会被 WorkBuddy 平台拦截（403 链接不完整）。请从完整分享链接打开工作台后重新加载本页。</div>
                )}
              </div>
              <div className="btn-row"><button className="btn ghost" onClick={ctx.refreshToken}>刷新 Token</button><button className="link" onClick={ctx.loadSelfcheck}>重新自检</button></div>
              {sc.checklist && (
                <div className="subform">
                  <b>部署自检 {sc.passed ? '（全部通过）' : '（存在未通过项）'}</b>
                  {sc.checklist.map((x: any) => (
                    <div key={x.key} className="meta">{x.passed ? '✅' : '⚠️'} {x.label}{!x.passed && x.detail ? ' · ' + x.detail : ''}</div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>

        {/* Intents */}
        <div className="card">
          <div className="btn-row"><b className="link" data-key="intents" onClick={ctx.toggleSection}>{d.expanded.intents ? '▾' : '▸'} Intents 事件订阅</b></div>
          {d.expanded.intents && (
            <>
              <div className="hint">配置按当前激活机器人隔离（{d.activeAppId || '未绑定'}）。</div>
              {d.intents.map((i: any) => (
                <label key={i.key} className="check">
                  <input type="checkbox" data-key={i.key} checked={!!i.enabled} onChange={ctx.toggleIntent} />
                  <b>{i.label}</b> <span className="meta">{i.key} · {i.desc}</span>
                </label>
              ))}
              <button className="btn" onClick={ctx.saveIntents} disabled={!d.intentsLoaded}>保存 Intents</button>
            </>
          )}
        </div>

        {/* 管理员入口：fail-closed，非管理员不渲染入口与跳转 */}
        <div className="card">
          <div className="btn-row"><b className="link" data-key="adminPortal" onClick={ctx.toggleSection}>{d.expanded.adminPortal ? '▾' : '▸'} 后台管理入口</b></div>
          {d.expanded.adminPortal && (
            d.adminInfo.checked && d.adminInfo.isAdmin
              ? <div className="ok">已确认平台管理员身份，后台管理入口可用。
                  <button className="btn" style={{ marginLeft: 10 }} onClick={ctx.goAdmin}>进入后台管理 ›</button>
                </div>
              : <div className="hint">当前账号非平台管理员，入口不展示（服务端 fail-closed 判定）。</div>
          )}
        </div>

        {/* 会话卡片：标题用分组名，不要和按钮文案重复（2026-11-06 报障「内容重复」） */}
        <div className="card">
          <div className="btn-row">
            <b>账号会话</b>
            <button className="btn ghost" onClick={ctx.doLogout}>退出登录</button>
          </div>
          <div className="meta">当前账号：{d.account || '（未能读取到账号名）'}</div>
          <div className="hint">
            退出会请服务端把这张令牌真正作废（不只是本机忘记它），之后必须重新输入账号密码。
            本机数据（机器人配置、订阅、任务、日志）不会被删除。
          </div>
        </div>
      </div>
    )
  }
})
