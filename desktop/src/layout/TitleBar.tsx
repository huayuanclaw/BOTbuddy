import React, { useEffect, useState } from 'react'
import logo from '@/assets/botbuddy-logo.jpg'
import { readUiMode, toggleUiMode, uiModeTip, UI_MODE_EVENT, isUiMode } from '@/lib/uiMode'
import { StyleButton, WeatherButton } from '@/layout/HeadTools'

/**
 * 自绘标题栏（2026-12-11 按用户要求重做；2026-12-12 精简菜单 + 加天气跳窗）
 * ------------------------------------------------------------------
 * 现场问题：主窗口用系统边框 ⇒ Windows 把「图标 + BOTbuddy」画成第一行，
 * Electron 的原生菜单栏（文件/编辑/视图/窗口/帮助）又单独占第二行，两行各占 30px 且割裂。
 * 用户要求：菜单放在品牌名的**右边**（同一行），标题栏上沿再加一条边框。
 *
 * 做法：主窗口 frame:false（见 electron/main.js），这里自绘一整条：
 *   ① 左：应用图标 + BOTbuddy；
 *   ② 中：文件 / 编辑 / 视图 / 帮助 —— 文案与 electron/appMenu.js 的 TOP_LABELS 同源
 *      （守卫 verify-desktop-titlebar-classic-mode.js 会比对两处，防止漂移）；
 *      🚨 2026-12-12 晚用户口径「文字改为图标」：这里只画 15px 线性图标，
 *      文字只保留在 title / aria-label / data-menu 上（图标化不能丢语义与可访问性）；
 *      点击不自己造菜单，而是让主进程把**同一份**原生子菜单弹出来（快捷键、role 语义不变）；
 *   ③ 右：天气跳窗 + 模式切换按钮 + 最小化 / 最大化 / 关闭。
 *
 * 🚨 用户口径（2026-12-12）：「窗口」这一项与右边的三个窗口按钮完全重复，直接删掉；
 *    标题栏再放一个天气按钮，点开是天气跳窗（高德已配好 Key 就显示当地实况）。
 *
 * 🚨 三条铁律：
 *   ① 拖动区只能给空白处：所有按钮必须 no-drag，否则点不动（Windows 上 drag 区吞掉点击）；
 *   ② 关闭按钮只 close 主窗口（托盘保活、二次启动能再叫醒，见 main.js 的 focusOrCreate）；
 *   ③ 浏览器里（无 botApi / 未登录）不得报错：菜单、窗口按钮、天气全部静默降级。
 */

// 与 electron/appMenu.js 的 TOP_LABELS 必须逐字一致（守卫 B2 比对）
// 🚨 2026-12-12 晚用户口径：「文字改为图标」——标题栏只画图标，文字退到 title / aria-label /
//    data-menu 上（菜单弹层仍然按 label 找原生子菜单，一处都不能少）。
const MENU_LABELS = ['文件', '编辑', '视图', '帮助']

/** 四个一级菜单的线性图标（与右侧窗口按钮同一套 1.3px 描边、currentColor，深浅色都自适应） */
const MENU_ICONS: Record<string, React.ReactElement> = {
  文件: (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M9.2 1.9H4.1a1.6 1.6 0 0 0-1.6 1.6v9a1.6 1.6 0 0 0 1.6 1.6h7.8a1.6 1.6 0 0 0 1.6-1.6V5.6L9.2 1.9Z"
        stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      <path d="M9.1 2v3.5h3.4" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
    </svg>
  ),
  编辑: (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M2.4 13.6l.7-3.4 7.6-7.6a1.5 1.5 0 0 1 2.1 0l.6.6a1.5 1.5 0 0 1 0 2.1l-7.6 7.6-3.4.7Z"
        stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      <path d="M9.5 3.6l2.9 2.9" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  ),
  视图: (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M1.4 8S3.9 3.6 8 3.6 14.6 8 14.6 8 12.1 12.4 8 12.4 1.4 8 1.4 8Z"
        stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      <circle cx="8" cy="8" r="2.1" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  ),
  帮助: (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="6.2" stroke="currentColor" strokeWidth="1.3" />
      <path d="M6.2 6.2a1.85 1.85 0 1 1 2.6 1.7c-.55.25-.8.65-.8 1.2v.3"
        stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      <path d="M8 11.7h.01" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  )
}

function apiOf(): any {
  return (typeof window !== 'undefined' && (window as any).botApi) || null
}

/** 网页工作台（浏览器预览）里：原生菜单弹窗 / 窗口最小化·最大化·关闭都没有真实能力
 *  （垫片 botApi 不提供 menuPopup / winMinimize / winToggleMaximize / winClose），
 *  这些按钮点了没反应、窄屏还把标题栏挤成一团（手机截图反馈 2026-12-14）。
 *  ⇒ 网页端只保留真实可用的「品牌 + 界面风格 + 天气 + 模式切换」，
 *    无效的原生日菜单与窗口按钮不渲染。桌面 Electron(isElectron:true) 全部照常，零影响。 */
function isWebPreview(): boolean {
  const a = apiOf()
  return !!a && a.isElectron === false
}

export function TitleBar() {
  const [mode, setMode] = useState<string>(() => readUiMode())
  const [maxed, setMaxed] = useState(false)
  const isWeb = isWebPreview()

  useEffect(() => {
    const onMode = (e: any) => setMode(isUiMode(e && e.detail) ? e.detail : readUiMode())
    window.addEventListener(UI_MODE_EVENT, onMode)
    return () => window.removeEventListener(UI_MODE_EVENT, onMode)
  }, [])

  // 冷启动时偏好可能已经是经典模式：挂载后同步一次窗口尺寸（切换时 applyUiMode 已同步，这里只补首帧）
  useEffect(() => {
    const api = apiOf()
    if (api && api.setUiMode) api.setUiMode(readUiMode())
  }, [])

  useEffect(() => {
    const api = apiOf()
    if (!api) return
    let off: any = null
    // 首帧问一次当前是否最大化，之后由主进程在 maximize/unmaximize 时推
    if (api.winState) api.winState().then((r: any) => setMaxed(!!(r && r.maximized))).catch(() => {})
    if (api.onWinState) off = api.onWinState((s: any) => setMaxed(!!(s && s.maximized)))
    return () => { if (typeof off === 'function') off() }
  }, [])

  // 天气与界面风格按钮：2026-12-12 用户口径「下移，放在『好友 / 群』勋章左边」——
  // 经典模式由 Chat.page 的账户区渲染（见 layout/HeadTools.tsx），标题栏这里只剩效率模式一份。
  // 两份都用同一个组件，不复制实现。

  // 点一级菜单：把原生子菜单弹在按钮正下方（主进程做来源校验 + 找不到就返回 ok:false）
  const openMenu = (e: React.MouseEvent, label: string) => {
    e.preventDefault()
    e.stopPropagation()
    const api = apiOf()
    if (!api || !api.menuPopup) return
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    api.menuPopup(label, Math.round(r.left), Math.round(r.bottom + 2)).catch(() => {})
  }

  const onToggleMode = () => { toggleUiMode() }
  const onMin = () => { const a = apiOf(); if (a && a.winMinimize) a.winMinimize().catch(() => {}) }
  const onMax = () => { const a = apiOf(); if (a && a.winToggleMaximize) a.winToggleMaximize().catch(() => {}) }
  const onClose = () => { const a = apiOf(); if (a && a.winClose) a.winClose().catch(() => {}) }

  const tip = uiModeTip(mode === 'classic' ? 'classic' : 'efficiency')

  return (
    <header className="qq-titlebar" id="qq-titlebar">
      <div className="qq-tb-brand" title="BOTbuddy">
        <img className="qq-tb-logo" src={logo} alt="BOTbuddy" />
        <span className="qq-tb-name">BOTbuddy</span>
      </div>

      {!isWeb && (
        <nav className="qq-tb-menus" aria-label="应用菜单">
          {MENU_LABELS.map(label => (
            <button
              key={label}
              className="qq-tb-menu"
              data-menu={label}
              title={label}
              aria-label={label}
              onClick={(e) => openMenu(e, label)}
            >
              {MENU_ICONS[label]}
            </button>
          ))}
        </nav>
      )}

      {/* 界面风格（T 恤）+ 天气：2026-12-12 用户口径「下移，放在『好友 14 / 群 11』的左边」。
          经典模式的账户区由 Chat.page 渲染这一对按钮（见 layout/HeadTools.tsx）；
          效率模式没有账户区，仍留在标题栏这一行原位。两处都是同一个组件，不复制实现。 */}
      {mode !== 'classic' && <StyleButton />}

      <div className="qq-tb-acts">
        {mode !== 'classic' && <WeatherButton />}

        <button
          className="qq-tb-mode"
          id="qq-mode-toggle"
          data-mode={mode}
          title={tip}
          aria-label={tip}
          aria-pressed={mode === 'classic'}
          onClick={onToggleMode}
        >
          {mode === 'classic' ? (
            /* 经典模式：箭头朝右（点了回到效率模式的双栏） */
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <rect x="1.2" y="2.2" width="13.6" height="11.6" rx="2.4" stroke="currentColor" strokeWidth="1.3" />
              <path d="M6.4 2.4v11.2" stroke="currentColor" strokeWidth="1.3" />
              <path d="M9.2 8h4M11.6 6.2 13.4 8l-1.8 1.8" stroke="currentColor" strokeWidth="1.3"
                strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          ) : (
            /* 效率模式：箭头朝左（点了收起聊天区） */
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <rect x="1.2" y="2.2" width="13.6" height="11.6" rx="2.4" stroke="currentColor" strokeWidth="1.3" />
              <path d="M6.4 2.4v11.2" stroke="currentColor" strokeWidth="1.3" />
              <path d="M13.2 8H9.4M11 6.2 9.2 8l1.8 1.8" stroke="currentColor" strokeWidth="1.3"
                strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          )}
        </button>

        {!isWeb && (
          <>
            <span className="qq-tb-sep" />

            <button className="qq-winbtn" title="最小化" aria-label="最小化" onClick={onMin}>
              <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                <path d="M0 5h10" stroke="currentColor" strokeWidth="1" />
              </svg>
            </button>
            <button className="qq-winbtn" title={maxed ? '向下还原' : '最大化'} aria-label={maxed ? '向下还原' : '最大化'} onClick={onMax}>
              {maxed ? (
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
                  <rect x="0.5" y="2.5" width="7" height="7" rx="1" stroke="currentColor" strokeWidth="1" />
                  <path d="M2.6 2.4V1.5a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-.9" stroke="currentColor" strokeWidth="1" />
                </svg>
              ) : (
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
                  <rect x="0.5" y="0.5" width="9" height="9" rx="1" stroke="currentColor" strokeWidth="1" />
                </svg>
              )}
            </button>
            <button className="qq-winbtn close" title="关闭" aria-label="关闭" onClick={onClose}>
              <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                <path d="M0 0l10 10M10 0L0 10" stroke="currentColor" strokeWidth="1" />
              </svg>
            </button>
          </>
        )}
      </div>
    </header>
  )
}

export default TitleBar
