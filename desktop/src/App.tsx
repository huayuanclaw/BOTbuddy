import React, { useEffect, useState } from 'react'
// Electron 打包后是 file:// 协议，BrowserRouter 的 pushState 会让路径脱离 index.html，
// 刷新/深链直接白屏 ⇒ 统一用 HashRouter（dev 与打包后行为一致）。
import { HashRouter, useLocation } from 'react-router-dom'
import { UIProvider } from '@/wx/ui'
import { RouterProvider, AppRoutes, registerRoute } from '@/wx/router'
import { primaryNavGroups } from '@/lib/slices'
import { call } from '@/lib/api'
import { readVisualStyle, isVisualStyle, VISUAL_STYLE_EVENT, isAppearanceMode, APPEARANCE_EVENT } from '@/lib/visualStyle'
import { readUiMode, isUiMode, uiModeClass, UI_MODE_EVENT, type UiMode } from '@/lib/uiMode'
import { gateFromCheck, writeBotGate, markBotGateUnchecked } from '@/lib/botGate'
import { LoginPage } from '@/pages/login/Login.page'
import { DashboardPage } from '@/pages/dashboard/Dashboard.page'
import { CardPage } from '@/pages/card/Card.page'
import { AppRail } from '@/layout/AppRail'
import { TitleBar } from '@/layout/TitleBar'
import { UpdateDialog } from '@/layout/UpdateDialog'
import '@/global.css'
import '@/layout/layout.css'
import '@/layout/update.css'

// 注册路由（后续逐页补充：group / subscribe / admin / commands ...）
registerRoute('/login', LoginPage)
registerRoute('/dashboard', DashboardPage)
// 资料卡独立小窗的页面（只在 card/open 建出来的小窗里加载，主窗口不会走到这里）
registerRoute('/card', CardPage)

export default function App() {
  const [navGroups, setNavGroups] = useState(() => primaryNavGroups())
  // 插片启用表原样留存：图标栏与「更多功能」都要用它过滤，否则 secondary 页（定时任务/日志/后台…）
  // 会因为没有 primary 分组而被当成「未启用」从宫格里消失 —— 那是导航改版最容易吞入口的地方。
  const [slices, setSlices] = useState<Record<string, boolean> | null>(null)
  const [badges, setBadges] = useState<Record<string, number>>({})
  const [themeMode, setThemeMode] = useState<string>('system')
  const [visualStyle, setVisualStyle] = useState<string>(() => readVisualStyle())
  const isLight = themeMode === 'light' || (themeMode === 'system' && !matchMedia('(prefers-color-scheme: dark)').matches)

  // 浮窗快捷入口：主进程把主窗口叫到前台后发来应用内路由，这里切到对应页。
  useEffect(() => {
    const api: any = (window as any).botApi
    if (!api || !api.onDeskNavigate) return
    const off = api.onDeskNavigate((p: any) => {
      const path = String((p && p.path) || '')
      if (/^\/[a-z0-9\-\/]*$/i.test(path)) { window.location.hash = '#' + path }
    })
    return () => { if (off) off() }
  }, [])

  // 设置页切风格 → 广播到此处更新 className；非法 detail 一律回默认，不影响明暗模式
  useEffect(() => {
    const onStyle = (e: any) => setVisualStyle(isVisualStyle(e && e.detail) ? e.detail : 'paper')
    const onAppearance = (e: any) => setThemeMode(isAppearanceMode(e && e.detail) ? e.detail : 'system')
    window.addEventListener(VISUAL_STYLE_EVENT, onStyle)
    window.addEventListener(APPEARANCE_EVENT, onAppearance)
    return () => {
      window.removeEventListener(VISUAL_STYLE_EVENT, onStyle)
      window.removeEventListener(APPEARANCE_EVENT, onAppearance)
    }
  }, [])

  useEffect(() => {
    // 资料卡小窗只负责画一张卡片：不拉插片/机器人/概览三份数据（省三次请求，
    // 也不会因为卡片窗口的失败回包把门控缓存改成「未绑定」）。
    if (String(window.location.hash || '').indexOf('#/card') === 0) return
    // 等价 app.js _loadAppearance：读偏好 → 写全局
    const mode = localStorage.getItem('app_theme_mode')
    setThemeMode(['system', 'light', 'dark'].includes(mode || '') ? mode! : 'system')
    // 注册全局 app（等价 getApp()）
    ;(window as any).__botApp = {
      globalData: { envId: 'self-hosted', cloudMode: true, themeMode, navGroups }
    }

    // P8：插片软门控 + needBot 状态（对齐小程序 app.js 的 resolveEnabled / _botCheckedAt）。
    // 图标栏按 slice/list 的启用表过滤（仅 primary 项）；bot 检查结果写缓存供路由门控横幅读取；
    // 顶部徽标取 dashboard/overview 的 pendingEvents（真实值，无则为 0、不渲染）。
    Promise.all([
      call('slice/list', {}).catch(() => null),
      call('mybot/check', {}).catch(() => null),
      call('dashboard/overview', {}).catch(() => null),
    ]).then(([slices, bot, dash]: any[]) => {
      if (bot) {
        // 口径以「确有激活机器人」为准，不是「查询接口 ok」；失败只标记未确认，不误报未绑定。
        const hasBot = gateFromCheck(bot)
        const gate = hasBot === null ? markBotGateUnchecked() : writeBotGate(hasBot)
        const app: any = (window as any).__botApp || {}
        app.globalData = Object.assign(app.globalData || {}, {
          needsBotConfig: gate.checked && !gate.hasBot,
          hasBotConfig: gate.hasBot,
          checkedBot: gate.checked
        })
      } else {
        // check 调用失败：清掉旧的 done 标记，避免残留 '0' 永久误报
        markBotGateUnchecked()
      }
      if (slices && slices.ok && slices.data && slices.data.enabled) {
        setSlices(slices.data.enabled)
        const filtered = primaryNavGroups(slices.data.enabled)
        // 防止云端插片 id 与桌面导航 key 口径不一致时把导航清空
        if (filtered.length >= 3) setNavGroups(filtered)
      }
      if (dash && dash.ok && dash.data) {
        const n = Number(dash.data.pendingEvents) || 0
        if (n > 0) setBadges({ pendingEvents: n })
      }
    })
  }, [])

  return (
    <HashRouter>
      <UIProvider>
        <RouterProvider>
          <Shell navGroups={navGroups} slices={slices} badges={badges} visualStyle={visualStyle} themeMode={themeMode} isLight={isLight} />
        </RouterProvider>
        {/* 应用内更新弹窗：浮层在 .app-shell 之外，必须显式前景色（见 update.css 的 var 回退值） */}
        <UpdateDialog />
      </UIProvider>
    </HashRouter>
  )
}

// 外壳：自绘标题栏（品牌 + 中文菜单同行 + 窗口按钮）+ QQ 式左侧图标栏 + 内容区。
// 「消息」页（/c2c）要占满整屏做双栏会话，故去掉 .content 的内边距与最大宽度；
// 其余页面保持原 padding / max-width，20 个既有页面视觉零变化。
// 经典/效率模式只在外壳加一个 class（mode-classic / mode-efficiency），
// 具体收起哪一栏交给 CSS，页面组件不必各写一套判断。
function Shell({ navGroups, slices, badges, visualStyle, themeMode, isLight }: any) {
  const loc = useLocation()
  const fullBleed = loc.pathname === '/c2c'
  // 登录/注册页不挂图标栏：未登录时点任何入口都会被守卫弹回来，只会干扰输入。
  // 登录小窗是独立的 frameless 透明窗，标题栏也不能画（会把 420px 的卡片挤下去）。
  const bare = loc.pathname === '/login'
  const [uiMode, setUiMode] = useState<UiMode>(() => readUiMode())
  useEffect(() => {
    const onMode = (e: any) => setUiMode(isUiMode(e && e.detail) ? e.detail : readUiMode())
    window.addEventListener(UI_MODE_EVENT, onMode)
    return () => window.removeEventListener(UI_MODE_EVENT, onMode)
  }, [])
  // 网页工作台：窗口缩进（窄屏）后自动切「经典模式」QQ 主面板紧凑布局。
  // 桌面 Electron 有自己的窗口尺寸策略（切模式时主进程改窗口尺寸），不参与此逻辑，零影响。
  // ── 只广播事件、不写 localStorage ──：用户手动选择的模式仍在偏好里，窗口放大后自动恢复，
  //    不会被自动切换覆盖；窄屏下的临时切换只是"本次窗口宽度下的呈现"，不是改用户设置。
  useEffect(() => {
    if (loc.pathname === '/card') return
    const api: any = (window as any).botApi
    if (!api || api.isElectron !== false) return // 仅浏览器预览环境
    const THRESHOLD = 1100 // ≤1100px 视为窄窗口：常见笔记本半屏/窗口缩进都落在此区间
    const apply = () => {
      const narrow = window.innerWidth <= THRESHOLD
      const base = readUiMode()
      const want: UiMode = narrow ? 'classic' : base
      // 只在"期望模式"与当前外壳 class 不一致时广播，避免 resize 每帧都发事件
      const shell = document.querySelector('.app-shell')
      const cur = shell && shell.classList.contains('mode-classic') ? 'classic' : 'efficiency'
      if (want !== cur) {
        try { window.dispatchEvent(new CustomEvent(UI_MODE_EVENT, { detail: want })) } catch (e) { /* 老浏览器忽略 */ }
      }
    }
    const t = window.setTimeout(apply, 60) // 等首帧渲染出 .app-shell 后再判断
    window.addEventListener('resize', apply)
    return () => { window.clearTimeout(t); window.removeEventListener('resize', apply) }
  }, [loc.pathname])

  // 资料卡小窗：整个窗口只画一张卡片 —— 不能套 .app-shell（那是整块实底 + 标题栏 + 图标栏），
  // 否则透明窗口里会出现一块方形底板，圆角直接失效。
  if (loc.pathname === '/card') {
    return <main className="content card-content"><AppRoutes /></main>
  }
  return (
    <div className={'app-shell qq-shell style-' + visualStyle + ' ' + (isLight ? 'day' : '') + ' theme-' + themeMode + ' ' + uiModeClass(uiMode) + (fullBleed ? ' page-full' : '')}>
      {!bare && <TitleBar />}
      <div className="app-body">
        {!bare && <AppRail navGroups={navGroups} slices={slices} badges={badges} />}
        <main className={'content' + (fullBleed ? ' content-full' : '') + (bare ? ' content-bare' : '')}>
          <AppRoutes />
        </main>
      </div>
    </div>
  )
}
