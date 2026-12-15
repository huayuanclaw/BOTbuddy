// 桌面端视觉风格真源：与明暗基调（app_theme_mode）正交的一层配色/圆角选择。
//
// 设计约束：
//   1) 只切 CSS 自定义属性（--style-accent* / --radius*），所有页面继续消费
//      var(--accent) / var(--bg-*) 等既有变量，组件零改动、交互零改动；
//   2) 明暗基调仍由 App.tsx 的 app_theme_mode 独立控制，风格不覆盖明/暗底色；
//   3) fail-safe：非法 id 一律回默认 paper，不写坏 localStorage、不制造空 class；
//   4) 切换通过事件广播给 App，React className 与 DOM 立即同步，设置页不必重开。
export type VisualStyleId =
  | 'paper' | 'ocean' | 'forest' | 'plum' | 'amber' | 'ink' | 'rose' | 'sky'
  | 'gold' | 'lilac' | 'celadon' | 'cinnabar'

export interface VisualStyleDef {
  id: VisualStyleId
  name: string
  desc: string
  swatch: [string, string]
  // 预览色块底色（取该风格的深色底，仅用于设置页卡片展示，不参与运行期配色）
  panel: string
  // 分组 id：设置页按组渲染（参照 QQ 主题面板的「精品尝鲜 / 水墨国风」分区）
  group: string
}

export const VISUAL_STYLE_KEY = 'app_visual_style'
export const VISUAL_STYLE_EVENT = 'botbuddy:visual-style'
export const APPEARANCE_KEY = 'app_theme_mode'
export const APPEARANCE_EVENT = 'botbuddy:appearance-mode'
export const DEFAULT_VISUAL_STYLE: VisualStyleId = 'paper'

/** 设置页「界面风格」定位标记：标题栏 T 恤按钮写、设置页 onShow 读一次即删（一次性） */
export const STYLE_FOCUS_KEY = 'bb_focus_settings'

export const APPEARANCE_MODES = [
  { id: 'system', name: '跟随系统' },
  { id: 'light', name: '浅色' },
  { id: 'dark', name: '深色' }
]

export const VISUAL_STYLE_GROUPS = [
  { id: 'classic', name: '经典配色', desc: '柔和现代色系，整套底色一起换，久看不累' },
  { id: 'inkwash', name: '水墨国风', desc: '秋水共长天一色，低饱和东方色' }
]

export const VISUAL_STYLES: VisualStyleDef[] = [
  // ── 经典配色 ───────────────────────────────────────────────
  { id: 'paper', name: '纸语', desc: '陶土 · 苔绿（默认）', swatch: ['#c98a4b', '#a9b187'], panel: '#1b1815', group: 'classic' },
  { id: 'ocean', name: '青屿', desc: '靛蓝 · 青绿', swatch: ['#5b93c4', '#4fa89b'], panel: '#141a21', group: 'classic' },
  { id: 'forest', name: '苔庭', desc: '松绿 · 橄榄', swatch: ['#7fa86b', '#b5a267'], panel: '#161c14', group: 'classic' },
  { id: 'plum', name: '暮紫', desc: '紫棠 · 玫瑰', swatch: ['#a477b5', '#c47f93'], panel: '#1a151d', group: 'classic' },
  { id: 'amber', name: '琥珀', desc: '暖橙 · 赤陶', swatch: ['#d69a45', '#b97a52'], panel: '#1e1712', group: 'classic' },
  { id: 'ink', name: '墨韵', desc: '墨黑 · 黛青', swatch: ['#8f9aa6', '#6f8a94'], panel: '#101113', group: 'classic' },
  { id: 'rose', name: '樱粉', desc: '樱粉 · 豆沙', swatch: ['#d98fa5', '#b8778c'], panel: '#1e1618', group: 'classic' },
  { id: 'sky', name: '晴空', desc: '天青 · 湖蓝', swatch: ['#6fb3d2', '#58a3b8'], panel: '#131a1f', group: 'classic' },
  // ── 水墨国风 ───────────────────────────────────────────────
  { id: 'gold', name: '典雅金', desc: '金箔 · 赭石', swatch: ['#c9a45c', '#a8823f'], panel: '#1d1a12', group: 'inkwash' },
  { id: 'lilac', name: '丁香紫', desc: '丁香 · 藕荷', swatch: ['#b295c9', '#9678ad'], panel: '#1a161e', group: 'inkwash' },
  { id: 'celadon', name: '芸豆青', desc: '芸豆 · 竹青', swatch: ['#8fae9b', '#6f917f'], panel: '#141c1a', group: 'inkwash' },
  { id: 'cinnabar', name: '辰砂', desc: '辰砂 · 朱砂', swatch: ['#c96a5a', '#a94f42'], panel: '#1f1615', group: 'inkwash' }
]

// 按组切分，供设置页分区渲染；组顺序与 VISUAL_STYLE_GROUPS 一致。
export function visualStylesOf(group: string): VisualStyleDef[] {
  return VISUAL_STYLES.filter((s) => s.group === group)
}

const IDS = VISUAL_STYLES.map((s) => s.id)

export function isVisualStyle(id: any): id is VisualStyleId {
  return IDS.indexOf(id) >= 0
}

export function readVisualStyle(): VisualStyleId {
  try {
    const v = localStorage.getItem(VISUAL_STYLE_KEY)
    return isVisualStyle(v) ? v : DEFAULT_VISUAL_STYLE
  } catch (_) {
    return DEFAULT_VISUAL_STYLE
  }
}

// 立即把 class 落到当前 .app-shell（不等 React 重渲染），再广播让 App state 同步。
export function applyVisualStyle(id: any): { ok: boolean; id: VisualStyleId } {
  const safe = isVisualStyle(id) ? id : DEFAULT_VISUAL_STYLE
  try { localStorage.setItem(VISUAL_STYLE_KEY, safe) } catch (_) { /* 隐私模式下忽略 */ }
  const shell = typeof document !== 'undefined' ? document.querySelector('.app-shell') : null
  if (shell) {
    for (const s of IDS) shell.classList.remove('style-' + s)
    shell.classList.add('style-' + safe)
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(VISUAL_STYLE_EVENT, { detail: safe }))
  }
  return { ok: isVisualStyle(id), id: safe }
}

// 明暗基调沿用既有 app_theme_mode，不另起真源；仅补上设置页 UI 与即时广播。
const APPEARANCE_IDS = APPEARANCE_MODES.map((m) => m.id)

export function isAppearanceMode(id: any): boolean {
  return APPEARANCE_IDS.indexOf(id) >= 0
}

export function readAppearanceMode(): string {
  try {
    const v = localStorage.getItem(APPEARANCE_KEY)
    return isAppearanceMode(v) ? v : 'system'
  } catch (_) {
    return 'system'
  }
}

export function applyAppearanceMode(mode: any): { ok: boolean; id: string } {
  const safe = isAppearanceMode(mode) ? mode : 'system'
  try { localStorage.setItem(APPEARANCE_KEY, safe) } catch (_) { /* 隐私模式下忽略 */ }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(APPEARANCE_EVENT, { detail: safe }))
  }
  return { ok: isAppearanceMode(mode), id: safe }
}
