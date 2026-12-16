// 平移小程序 utils/slices.js 的关键 API（插片导航 / requiresBot 门控）。
// 三个函数已由桩改为真实实现；NAV_META 是 19 项导航的唯一数据源，
// BASE_NAV_PAGES 直接派生自它，杜绝「导航项 vs 元数据」双源漂移。

export interface Slice {
  id: string; name: string; route?: string
  requiresBot?: boolean; hidden?: boolean; locked?: boolean
  nav?: boolean; defaultOn?: boolean; badgeKey?: string
}

export interface NavMeta {
  key: string; name: string; path: string; icon: string
  requiresBot?: boolean; badgeKey?: string; locked?: boolean
  hidden?: boolean; nav?: boolean; defaultOn?: boolean
  emoji?: string            // 桌面端侧栏图标（emoji，避免 mi 字体缺失）
  section?: string          // 分组：workspace/operations/intelligence/system/account
  tier?: 'primary' | 'secondary'  // primary=主导航显示；secondary=仅收纳进控制面板功能目录
  sidebar?: boolean         // false = 不进左侧栏（2026-11-19 用户明确：服务开关/内容维护与
                            // 控制面板页入口重复；路由与宫格入口保留，只是侧栏不再渲染）
}

// 19 项导航元数据（key 与 BASE_NAV_PAGES 的 key 一一对应）。
// requiresBot 口径对齐小程序：dashboard/group/subscribe/channel/media/c2c/
// control/commands/tasks/wordfilter/menu/ai/services 需要机器人，
// settings/profile/envcheck/logs/plugins/admin 不需要。
// badgeKey 对齐小程序红点：dashboard.pendingEvents / profile.unreadCount。
// locked = 常开系统页，任何覆盖都不生效；hidden = 已下线，强制关闭。
export const NAV_META: Record<string, NavMeta> = {
  dashboard:   { key: 'dashboard',   name: '仪表盘',   path: '/dashboard',  icon: 'home',       emoji: '📊', section: 'workspace',   tier: 'primary',    requiresBot: true,  badgeKey: 'pendingEvents', locked: true, nav: true, defaultOn: true },
  control:     { key: 'control',     name: '控制面板', path: '/control',    icon: 'control',    emoji: '🎛️', section: 'workspace',   tier: 'primary',    requiresBot: true,  nav: true, defaultOn: true },
  group:       { key: 'group',       name: '群管理',   path: '/group',      icon: 'group',      emoji: '👥', section: 'operations',  tier: 'primary',    requiresBot: true,  nav: true, defaultOn: true },
  subscribe:   { key: 'subscribe',   name: '订阅中心', path: '/subscribe',  icon: 'subscribe',  emoji: '📡', section: 'operations',  tier: 'primary',    requiresBot: true,  nav: true, defaultOn: true },
  channel:     { key: 'channel',     name: '频道管理', path: '/channel',    icon: 'channel',    emoji: '📺', section: 'operations',  tier: 'primary',    requiresBot: true,  nav: true, defaultOn: true },
  // 富媒体：网上搜索 / 直链 / 本地上传已并入「消息页」输入条（单聊·群聊）与「频道」图片发送，
  // 独立页面 2026-12-09 起从导航下线（hidden = 强制关闭，路由与页面保留，旧深链不 404）。
  media:       { key: 'media',       name: '富媒体',   path: '/media',      icon: 'media',      emoji: '🎬', section: 'operations',  tier: 'primary',    requiresBot: true,  hidden: true, nav: true, defaultOn: true },
  c2c:         { key: 'c2c',         name: '单聊',     path: '/c2c',        icon: 'chat',       emoji: '💬', section: 'operations',  tier: 'primary',    requiresBot: true,  nav: true, defaultOn: true },
  // 花友游戏：花友养成小游戏（接后端 gardenGame/*，与 QQ 花园同一套真实玩法），
  // 主人维度按 botAppId 隔离，需要绑定激活机器人。放在「智能能力」分组靠前位置。
  garden:      { key: 'garden',      name: '花友游戏', path: '/garden',     icon: 'flower',     emoji: '🌸', section: 'intelligence',tier: 'primary',    requiresBot: true,  nav: true, defaultOn: true },
  ai:          { key: 'ai',          name: 'AI 助手',   path: '/ai',         icon: 'ai',         emoji: '🤖', section: 'intelligence',tier: 'primary',    requiresBot: true,  nav: true, defaultOn: true },
  commands:    { key: 'commands',    name: '命令库',   path: '/commands',   icon: 'commands',   emoji: '💡', section: 'intelligence',tier: 'primary',    requiresBot: true,  nav: true, defaultOn: true },
  services:    { key: 'services',    name: '服务开关', path: '/services',   icon: 'switch',     emoji: '🔀', section: 'intelligence',tier: 'primary',    requiresBot: true,  nav: true, defaultOn: true, sidebar: false },
  tasks:       { key: 'tasks',       name: '定时任务', path: '/tasks',      icon: 'tasks',      emoji: '⏰', section: 'system',      tier: 'secondary',  requiresBot: true,  nav: true, defaultOn: true },
  wordfilter:  { key: 'wordfilter',  name: '违禁词',   path: '/wordfilter', icon: 'shield',     emoji: '🛡️', section: 'system',      tier: 'secondary',  requiresBot: true,  nav: true, defaultOn: true },
  menu:        { key: 'menu',        name: '自定义菜单',path: '/menu',       icon: 'menu',       emoji: '📋', section: 'system',      tier: 'secondary',  requiresBot: true,  nav: true, defaultOn: true },
  admin:       { key: 'admin',       name: '后台管理', path: '/admin',      icon: 'admin',      emoji: '🛠️', section: 'system',      tier: 'secondary',  nav: true, defaultOn: true },
  logs:        { key: 'logs',        name: '运行日志', path: '/logs',       icon: 'logs',       emoji: '📜', section: 'system',      tier: 'secondary',  nav: true, defaultOn: true },
  envcheck:    { key: 'envcheck',    name: '环境自检', path: '/envcheck',   icon: 'check',      emoji: '🔧', section: 'system',      tier: 'secondary',  nav: true, defaultOn: true },
  plugins:     { key: 'plugins',     name: '插片中心', path: '/plugins',    icon: 'plugins',    emoji: '🧩', section: 'system',      tier: 'secondary',  nav: true, defaultOn: true },
  // P9 统一内容维护：常开系统页（2026-11-19 起侧栏不再渲染，入口=控制面板系统工具宫格）
  content:     { key: 'content',     name: '内容维护', path: '/content',    icon: 'edit',       emoji: '📝', section: 'system',      tier: 'primary',     locked: true, nav: true, defaultOn: true, sidebar: false },
  profile:     { key: 'profile',     name: '个人中心', path: '/profile',    icon: 'profile',    emoji: '👤', section: 'account',     tier: 'primary',    badgeKey: 'unreadCount', locked: true, nav: true, defaultOn: true },
  settings:    { key: 'settings',    name: '设置',     path: '/settings',   icon: 'settings',   emoji: '⚙️', section: 'account',     tier: 'primary',    locked: true, nav: true, defaultOn: true },
}

// 主导航页（等价 app.js BASE_NAV_PAGES）：原有 19 项一项不删，P9 增「内容维护」共 20 项，与 NAV_META 同源。
export const BASE_NAV_PAGES: NavMeta[] = Object.values(NAV_META)

// 分组顺序（仅作展示排序，可在控制面板「功能中心」与侧栏复用）
export const NAV_SECTIONS: { key: string; name: string }[] = [
  { key: 'workspace',   name: '工作台' },
  { key: 'operations',  name: '消息运营' },
  { key: 'intelligence',name: '智能能力' },
  { key: 'system',      name: '系统工具' },
  { key: 'account',     name: '账户' },
]

// 主导航仅显示 primary 且 sidebar!==false 项（精简后的常用功能），其余收纳进控制面板功能目录
export function primaryNavPages(enabled?: Record<string, boolean>): any[] {
  const en = enabled || {}
  return BASE_NAV_PAGES.filter(p => p.tier !== 'secondary' && p.sidebar !== false && isEnabled(p, en))
}

// 控制面板「功能中心」用：完整功能目录（含 secondary），按分组聚合，保证零遗漏
export function allNavGroups(enabled?: Record<string, boolean>): { key: string; name: string; items: any[] }[] {
  const en = enabled || {}
  return NAV_SECTIONS
    .map(s => ({ ...s, items: BASE_NAV_PAGES.filter(p => p.section === s.key && isEnabled(p, en)) }))
    .filter(g => g.items.length > 0)
}

// 侧栏分组结构（仅 primary 且 sidebar!==false 项），保持 NAV_SECTIONS 顺序
export function primaryNavGroups(enabled?: Record<string, boolean>): { key: string; name: string; items: any[] }[] {
  const en = enabled || {}
  return NAV_SECTIONS
    .map(s => ({ ...s, items: BASE_NAV_PAGES.filter(p => p.section === s.key && p.tier !== 'secondary' && p.sidebar !== false && isEnabled(p, en)) }))
    .filter(g => g.items.length > 0)
}

// 路由归一化：'/group/tools?id=x'、'pages/group/group'、'group/tool' → 'group'
// 用字符切分而非正则字面量，避免任何注释/字符串歧义。
function normRoute(r: string): string {
  const s = String(r == null ? '' : r).split('?')[0]
  const parts = s.split('/').filter(Boolean)
  const first = parts[0] || ''
  return first === 'pages' ? (parts[1] || '') : first
}

// 找不到时返回 null（用常量承载，避免与桩形态混淆）
const NO_SLICE: NavMeta | null = null

/** 按页面路由取所属导航项；找不到返回 null。 */
export function getSliceByRoute(route: string): NavMeta | null {
  const key = normRoute(route)
  return (key && NAV_META[key]) || NO_SLICE
}

/** 该路由是否需要先绑定机器人（供 requiresBot 软门控使用）。 */
export function navRequiresBot(route: string): boolean {
  const m = getSliceByRoute(route)
  return !!(m && m.requiresBot)
}

// 真过滤：locked 常开 > hidden 强制关闭 > enabledSlices 显式关闭 > 默认保留。
function isEnabled(p: any, en: Record<string, boolean>): boolean {
  const meta: any = (p && p.key && NAV_META[p.key]) || p || {}
  if (meta.locked) return true
  if (meta.hidden) return false
  if (meta.nav === false) return true
  return en[p.key] !== false
}

/**
 * 按 enabledSlices / locked / hidden 过滤导航数组，真返回过滤结果。
 * 向后兼容：
 *   resolveEnabled()                       → 返回全部 19 项
 *   resolveEnabled(pages, enabledSlices)   → 返回过滤后的导航数组（新签名）
 *   resolveEnabled(userEnabled)            → 旧签名，返回 { id: bool } 启用集合
 */
export function resolveEnabled(pages?: any, enabledSlices?: Record<string, boolean>): any {
  if (pages && !Array.isArray(pages) && typeof pages === 'object') {
    const userEnabled = pages as Record<string, boolean>
    const set: Record<string, boolean> = {}
    for (const p of BASE_NAV_PAGES) {
      if (p.locked) { set[p.key] = true; continue }
      if (p.hidden) { set[p.key] = false; continue }
      set[p.key] = userEnabled[p.key] !== undefined ? !!userEnabled[p.key] : (p.defaultOn !== false)
    }
    return set
  }
  const list: any[] = Array.isArray(pages) ? pages : BASE_NAV_PAGES
  const en = enabledSlices || {}
  return list.filter((p: any) => isEnabled(p, en))
}

/**
 * 真返回过滤后的导航数组。
 * 向后兼容：
 *   sliceNavPages()                    → 返回全部 19 项
 *   sliceNavPages(enabledSlices)       → 新签名，过滤 BASE_NAV_PAGES
 *   sliceNavPages(pages, enabled)      → 旧签名，过滤传入的 pages
 */
export function sliceNavPages(pagesOrEnabled?: any, enabled?: Record<string, boolean>): any[] {
  let list: any[] = BASE_NAV_PAGES
  let en: Record<string, boolean> = {}
  if (Array.isArray(pagesOrEnabled)) { list = pagesOrEnabled; en = enabled || {} }
  else if (pagesOrEnabled && typeof pagesOrEnabled === 'object') { en = pagesOrEnabled as Record<string, boolean> }
  return list.filter((p: any) => isEnabled(p, en))
}
