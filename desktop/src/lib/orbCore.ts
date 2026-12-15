// 气泡悬浮球 / 信息浮窗的纯逻辑（无 DOM / 无 React，守卫可 vm 真跑）。
// 数据源只认主进程回传的真实状态；拉取失败一律显示缺省文案，绝不编造数字。

export interface OrbState {
  expanded: boolean
  floating: boolean
  bubble: boolean
}

export interface OrbInfo {
  ok: boolean
  pending: number | null
  botName: string
  summary: string
}

/** 把主进程事件载荷归一化为合法状态；非法值全部回退为 false（fail-closed）。 */
export function normalizeOrbState(raw: any): OrbState {
  const s = raw && typeof raw === 'object' ? raw : {}
  return {
    expanded: s.expanded === true,
    floating: s.floating === true,
    bubble: s.bubble === true
  }
}

/** 从后端 action 的真实返回里提取「重要信息」；失败或缺字段一律缺省，不编造。 */
export function buildOrbInfo(overview: any, botCheck: any): OrbInfo {
  const ov = overview && overview.ok && overview.data ? overview.data : {}
  const bc = botCheck && botCheck.ok && botCheck.data ? botCheck.data : {}
  const pendingRaw = ov.pendingEvents
  const pending = typeof pendingRaw === 'number' && isFinite(pendingRaw) && pendingRaw >= 0 ? pendingRaw : null
  const botName = typeof bc.nickname === 'string' && bc.nickname.trim() ? bc.nickname.trim() : ''
  const backendOk = !!(overview && overview.ok)
  const summary = !backendOk
    ? '后端连接失败，信息暂时无法获取'
    : (pending === null ? '待办事件数暂不可用' : (pending > 0 ? '有 ' + pending + ' 项待办事件待处理' : '暂无待办事件'))
  return { ok: backendOk, pending, botName, summary }
}

/** 浮窗快捷入口白名单：只允许应用内路由，杜绝站外 URL 混进快捷操作。 */
export const ORB_SHORTCUTS: { path: string; label: string; icon: string }[] = [
  { path: '/dashboard', label: '仪表盘', icon: 'home' },
  { path: '/group', label: '群管理', icon: 'group' },
  { path: '/tasks', label: '定时任务', icon: 'tasks' },
  { path: '/subscribe', label: '订阅中心', icon: 'subscribe' },
  { path: '/settings', label: '设置', icon: 'settings' }
]

/** 校验快捷入口路径：必须在白名单内，否则拒绝（主进程还有第二道正则）。 */
export function safeShortcutPath(path: string): string {
  return ORB_SHORTCUTS.some((s) => s.path === path) ? path : ''
}
