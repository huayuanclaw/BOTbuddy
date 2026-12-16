/**
 * 花友游戏 · 共享核心（纯 TS，无 JSX / 无 import）
 * ------------------------------------------------------------------
 * 软件内页 /garden 与桌面常驻小窗 ?win=garden 共用本模块，保证两处
 * 阶段、文案、图标、进度口径完全一致；守卫可 transpile 后在 vm 真跑。
 *
 * 🚨 数据全部来自后端 gardenGame/state（garden_runtime_state 真源）：
 *    这里的阶段只是把后端的 stage(1-4) + progress 映射成用户可见的
 *    5 个成长画面（种子/发芽/生长/含苞/绽放），不生成、不编造任何资产。
 */
export type GardenPlot = {
  land: number
  seed: string
  icon: string
  stage: number          // -1 枯萎 / 0 空闲 / 1 种子 / 2 成长 / 3 含苞 / 4 绽放
  health: number
  plantedAt: number
  waterAt: number
  stageText: string
  progress: number       // 当前后端阶段内进度 0-100
  minutesLeft: number
  bloomed: boolean
  dead: boolean
  seedInfo: { name: string; icon: string; price: number; levelRequired: number; minutes: number } | null
}

export type GardenView = {
  plots: GardenPlot[]
  wallet: { droplet: number; gold: number; points: number }
  profile: { level: number; exp: number; need: number; signStreak: number; signDays: number; lastSignDate: string; todaySigned: boolean; avatar?: string; ownerName?: string; bound?: boolean }
  inventory: Record<string, number>
  shop: { name: string; icon: string; price: number; levelRequired: number; minutes: number; owned: number }[]
  collection: any[]
  records: Record<string, any[]>
  stats: { bloomed: number; growing: number; dead: number; empty: number }
  city: string
  updatedAt: number
}

/** 用户可见的 5 个成长画面（对齐小程序 garden.js stageNames 的语义） */
export const GROWTH_PHASES = ['种子', '发芽', '生长', '含苞', '绽放'] as const
export type GrowthPhase = typeof GROWTH_PHASES[number]

/**
 * 把后端 stage + progress 映射成可见成长画面：
 *   stage1 前半→种子、后半→发芽；stage2→生长；stage3→含苞；stage4→绽放。
 * 这样 4 个后端阶段能呈现连续 5 帧成长，且每帧都由真值推导（不是随机动画）。
 */
export function growthPhase(p: GardenPlot | null | undefined): GrowthPhase | '空闲' | '枯萎' {
  if (!p || !p.seed) return '空闲'
  if (p.stage === -1 || p.dead) return '枯萎'
  if (p.stage >= 4 || p.bloomed) return '绽放'
  if (p.stage === 3) return '含苞'
  if (p.stage === 2) return '生长'
  // stage 1：按阶段内进度拆成「种子 / 发芽」两帧
  return (p.progress >= 50) ? '发芽' : '种子'
}

/** 成长画面在 5 帧里的序号（0-4），用于进度轨道高亮；枯萎/空闲返回 -1 */
export function phaseIndex(p: GardenPlot | null | undefined): number {
  const ph = growthPhase(p)
  return GROWTH_PHASES.indexOf(ph as any)
}

/** 兼容别名（组件侧语义化命名） */
export const growthPhaseOf = growthPhase
export const phaseIndexOf = phaseIndex

/** 小窗模式只保留核心 Tab（花园/商店/兑换），软件内页显示全部 */
export function gardenTabsForMode(mode: 'full' | 'mini'): readonly { key: GardenTab; label: string; icon: string }[] {
  if (mode === 'mini') return GARDEN_TABS.filter(t => ['garden', 'shop', 'exchange'].indexOf(t.key) >= 0)
  return GARDEN_TABS
}

/** 地块角标文案：阶段 + 绽放/枯萎强调 */
export function plotLabel(p: GardenPlot | null | undefined): string {
  if (!p) return ''
  const ph = growthPhase(p)
  if (ph === '枯萎') return '🥀 枯萎'
  if (ph === '绽放') return '🌸 绽放'
  if (ph === '空闲') return '🌾 空闲'
  return ph
}

/** 地块健康色调：枯萎红 / 健康绿 / 一般黄 */
export function healthTone(health: number, dead: boolean): string {
  if (dead) return 'bad'
  if (health >= 70) return 'good'
  if (health >= 40) return 'mid'
  return 'bad'
}

/** 存活且可养护（浇水/施肥/打药）*/
export function canCare(p: GardenPlot | null | undefined): boolean {
  return !!(p && p.seed && p.stage > 0 && !p.dead)
}

/** 可收获（绽放未枯萎） */
export function canHarvest(p: GardenPlot | null | undefined): boolean {
  return !!(p && p.bloomed && !p.dead)
}

/** 剩余时间的中文提示（minutesLeft 来自后端，未绽放时才有意义） */
export function timeHint(p: GardenPlot | null | undefined): string {
  if (!p || !p.seed) return '点击播种'
  if (p.dead) return '已枯萎 · 铲除后可重种'
  if (p.bloomed) return '已绽放 · 可收获'
  const m = Math.max(1, Math.round(p.minutesLeft || 1))
  return m >= 60 ? ('约 ' + Math.floor(m / 60) + ' 小时 ' + (m % 60) + ' 分后升阶')
                 : ('约 ' + m + ' 分钟后升阶')
}

/** 等级进度百分比（exp / need），封顶 100 */
export function levelPercent(profile: { exp: number; need: number } | null | undefined): number {
  if (!profile) return 0
  const need = Math.max(1, profile.need || 1)
  return Math.max(0, Math.min(100, Math.round((profile.exp || 0) / need * 100)))
}

/** 二级面板定义：与小程序底部导航对齐，但聚焦"看成长"这条主线 */
export const GARDEN_TABS = [
  { key: 'garden', label: '花园', icon: '🌻' },
  { key: 'shop', label: '商店', icon: '🛒' },
  { key: 'collection', label: '图鉴', icon: '📖' },
  { key: 'tasks', label: '任务', icon: '📋' },
  { key: 'rank', label: '排行', icon: '🏆' },
  { key: 'exchange', label: '兑换', icon: '💱' }
] as const
export type GardenTab = typeof GARDEN_TABS[number]['key']

/** 任务小项的完成判定（全部基于真实 state，不编造奖励数量） */
export function taskDone(key: string, view: GardenView | null): boolean {
  if (!view) return false
  if (key === 'signin') return !!view.profile.todaySigned
  if (key === 'water') return (view.records.water || []).length > 0
  if (key === 'fertilize') return (view.records.fertilize || []).length > 0
  if (key === 'harvest') return (view.records.clean || []).some((r: any) => /收获/.test(String(r.text || '')))
  if (key === 'plant') return view.plots.some(p => !!p.seed)
  return false
}
