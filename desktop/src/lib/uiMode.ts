/**
 * 界面模式真源：经典模式 / 效率模式（对照 QQ 标题栏的「切换为经典模式 / 效率模式」）
 * ------------------------------------------------------------------
 * · efficiency（默认，即改造前的样子）：左侧图标栏 + 会话列表 + 右侧聊天区，三栏并列；
 * · classic：右侧聊天区收起，只留图标栏 + 会话列表（列表顶部显示用户头像，点开头像看资料卡），
 *   点某个会话时才整屏切到聊天区，头部有返回按钮。
 *
 * 与 visualStyle.ts 同一套范式（本文件保持纯 TS、无 JSX、无 import）：
 *   localStorage 落盘 → window 广播事件 → App 改 class → 各页面按 class/事件跟随。
 * 守卫会 transpile 后在 vm 里**真跑**本模块，所以这里不能依赖 React 或 DOM 之外的东西。
 */

export type UiMode = 'efficiency' | 'classic'

export const UI_MODE_KEY = 'app_ui_mode'
export const UI_MODE_EVENT = 'botbuddy:ui-mode'
export const DEFAULT_UI_MODE: UiMode = 'efficiency'

/** 两种模式的文案（按钮 tooltip / 菜单 / 设置页共用，避免三处各写一遍） */
export const UI_MODES: { id: UiMode; name: string; desc: string }[] = [
  { id: 'efficiency', name: '效率模式', desc: '图标栏 + 会话列表 + 聊天区三栏并列，适合大窗口' },
  { id: 'classic', name: '经典模式', desc: '收起聊天区只留列表，点会话再整屏展开（窄窗口更好用）' }
]

export function isUiMode(v: any): v is UiMode {
  return v === 'efficiency' || v === 'classic'
}

export function readUiMode(): UiMode {
  try {
    const v = localStorage.getItem(UI_MODE_KEY)
    return isUiMode(v) ? v : DEFAULT_UI_MODE
  } catch (e) {
    // 隐私模式 / 存储被禁用：回默认，绝不抛错打断启动
    return DEFAULT_UI_MODE
  }
}

/**
 * 让主进程按模式调窗口尺寸：经典模式收窄成 QQ 主面板（约 400px），效率模式还原。
 * 浏览器 / 守卫 vm 里没有 botApi ⇒ 静默跳过，纯逻辑测试不受影响。
 * 只发一个模式名，尺寸规则全在主进程（渲染层不能任意改窗口）。
 */
function syncWindowSize(mode: UiMode) {
  try {
    const api = typeof window !== 'undefined' && (window as any).botApi
    if (api && typeof api.setUiMode === 'function') api.setUiMode(mode)
  } catch (e) { /* 窗口尺寸失败不影响模式本身 */ }
}

/**
 * 切换模式：写偏好 + 广播 + 通知窗口尺寸。非法入参一律回默认并如实返回 ok:false
 * （调用方据此提示，而不是假装切换成功）。
 */
export function applyUiMode(next: any): { ok: boolean; id: UiMode } {
  const safe: UiMode = isUiMode(next) ? next : DEFAULT_UI_MODE
  try { localStorage.setItem(UI_MODE_KEY, safe) } catch (e) { /* 存不下不影响本次生效 */ }
  try {
    if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent(UI_MODE_EVENT, { detail: safe }))
    }
  } catch (e) { /* 广播失败不影响已生效的偏好 */ }
  syncWindowSize(safe)
  return { ok: isUiMode(next), id: safe }
}

/** 在两种模式之间来回切（标题栏那颗按钮直接调它） */
export function toggleUiMode(): { ok: boolean; id: UiMode } {
  return applyUiMode(readUiMode() === 'classic' ? 'efficiency' : 'classic')
}

/** 按钮 tooltip：说的是「点了会变成什么」，与 QQ 的「切换为经典模式」一致 */
export function uiModeTip(current: UiMode): string {
  return current === 'classic' ? '切换为效率模式' : '切换为经典模式'
}

/** 外壳 class：CSS 靠它收起/展开聊天区，不用每个页面各写一套判断 */
export function uiModeClass(mode: UiMode): string {
  return mode === 'classic' ? 'mode-classic' : 'mode-efficiency'
}
