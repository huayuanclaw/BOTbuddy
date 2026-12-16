/**
 * 机器人小宠 · 渲染层纯逻辑（无 React / 无 DOM，守卫可在裸 Node 真跑）。
 * 真源状态计算在 electron/petCore.js；这里只做展示映射：情绪文案、表情、等级进度、动作清单。
 */

export type PetMood = 'happy' | 'ok' | 'sad' | 'hungry' | 'sleepy' | 'dirty'
export interface PetState {
  v: number
  name: string
  species: string
  exp: number
  hunger: number
  mood: number
  fatigue: number
  clean: number
  actCount: number
  feed: number
  pat: number
  play: number
  wash: number
  rest: number
  game: number
  lastAt: number
  pos: { x: number; y: number } | null
  expanded: boolean
  visible: boolean
}

export interface PetAction {
  kind: string
  icon: string
  label: string
  hint: string
}

/** 面板里的五个日常养护 / 逗玩动作（与 petCore.ACTION_DELTA 白名单一一对应） */
export const PET_ACTIONS: PetAction[] = [
  { kind: 'feed', icon: '🍖', label: '喂食', hint: '饱食 +22 · 精神满满' },
  { kind: 'wash', icon: '🧼', label: '清洁', hint: '清洁 +30 · 干干净净' },
  { kind: 'rest', icon: '💤', label: '休息', hint: '疲劳 -32 · 恢复体力' },
  { kind: 'pat', icon: '🤗', label: '摸摸头', hint: '心情 +8 · 被宠爱' },
  { kind: 'play', icon: '🎾', label: '玩耍', hint: '心情 +11 · 消耗体力' }
]

export const MOOD_TEXT: Record<PetMood, { face: string; title: string; tip: string }> = {
  happy: { face: '◕‿◕', title: '开心', tip: '状态很棒，陪我玩会儿吧！' },
  ok: { face: '•‿•', title: '平静', tip: '一切都好，摸摸头会更开心～' },
  sad: { face: '•﹏•', title: '低落', tip: '有点无聊，陪我玩一下好不好…' },
  hungry: { face: '•ㅅ•', title: '饿了', tip: '肚子咕咕叫，快喂我一口！' },
  sleepy: { face: '—‿—', title: '困了', tip: '累得睁不开眼，让我歇一会儿…' },
  dirty: { face: '•～•', title: '脏了', tip: '身上灰扑扑，帮我洗个澡吧～' }
}

/** 由状态判情绪：优先级与 petCore.moodOf 完全一致（疲劳 > 饥饿 > 清洁 > 心情）。 */
export function moodOf(s: PetState): PetMood {
  if ((s.fatigue || 0) >= 75) return 'sleepy'
  if ((s.hunger ?? 100) <= 25) return 'hungry'
  if ((s.clean ?? 100) <= 25) return 'dirty'
  if ((s.mood || 0) <= 30) return 'sad'
  if ((s.mood || 0) >= 70) return 'happy'
  return 'ok'
}

/** 与 petCore.levelOf 同口径：floor(sqrt(exp/50)) + 1 */
export function levelOf(exp: number): number {
  const e = Math.max(0, Number(exp) || 0)
  return Math.floor(Math.sqrt(e / 50)) + 1
}

/** 当前等级内经验进度：{ cur, need, pct } */
export function levelProgress(exp: number): { cur: number; need: number; pct: number } {
  const lv = levelOf(exp)
  const base = 50 * (lv - 1) * (lv - 1)
  const next = 50 * lv * lv
  const cur = Math.max(0, Math.floor(exp) - base)
  const need = Math.max(1, next - base)
  return { cur, need, pct: Math.round((cur / need) * 100) }
}

/** 状态条配色：高绿 / 中黄 / 低红；growth 恒定主色（与群养成进度条同口径）。 */
export function barTone(value: number, mode?: 'progress'): string {
  if (mode === 'progress') return 'growth'
  const v = Number(value) || 0
  if (v >= 70) return 'high'
  if (v >= 40) return 'mid'
  return 'low'
}

/** 猜拳小游戏：返回 'win' | 'lose' | 'draw'（渲染层选一个，主进程只接受三种 outcome）。 */
export function rockPaperScissors(me: 'rock' | 'scissors' | 'paper', bot: 'rock' | 'scissors' | 'paper'): 'win' | 'lose' | 'draw' {
  if (me === bot) return 'draw'
  if ((me === 'rock' && bot === 'scissors') || (me === 'scissors' && bot === 'paper') || (me === 'paper' && bot === 'rock')) return 'win'
  return 'lose'
}

export const GAME_CHOICES: Array<{ id: 'rock' | 'scissors' | 'paper'; icon: string; label: string }> = [
  { id: 'rock', icon: '✊', label: '石头' },
  { id: 'scissors', icon: '✌️', label: '剪刀' },
  { id: 'paper', icon: '🖐️', label: '布' }
]

export const GAME_TEXT: Record<'win' | 'lose' | 'draw', string> = {
  win: '赢啦！你好厉害～',
  lose: '我赢了！再来一局？',
  draw: '平局，心有灵犀！'
}
