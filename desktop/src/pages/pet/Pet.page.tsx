import React, { useEffect, useRef, useState } from 'react'
import logo from '@/assets/botbuddy-logo.jpg'
import {
  PetState, PetMood, PET_ACTIONS, MOOD_TEXT, GAME_CHOICES, GAME_TEXT,
  moodOf, levelOf, levelProgress, barTone, rockPaperScissors
} from './petUI'
import './pet.css'

/**
 * 机器人小宠 · 常驻桌面无边框窗口（?win=pet）。
 * 数据来自本机 pet-state.json（经主进程 IPC），不依赖后端 / 网络。
 * 拖拽只发相对位移给主进程，坐标由主进程钳制在工作区内，绝不自己 setPosition。
 */

function api(): any { return (window as any).botApi || {} }

const EMPTY: PetState = {
  v: 1, name: '小芽', species: 'robot', exp: 0, hunger: 70, mood: 70, fatigue: 20, clean: 70,
  actCount: 0, feed: 0, pat: 0, play: 0, wash: 0, rest: 0, game: 0,
  lastAt: 0, pos: null, expanded: false, visible: true
}

/**
 * 机甲小宠头像：直接用项目内的 BOTBUDDY QQ 机器人 logo（与标题栏 / 悬浮球同一张图，
 * vite 打包进产物，离线可用）。原图是带斜切背景的方图，圆形裁剪后贴合球态；
 * 心情不再画在脸上（图片 logo 固定），改由球态心情气泡 + 面板文字体现。
 */
function PetAvatar({ mood, anim }: { mood: PetMood; anim: string }) {
  return (
    <img src={logo} className={'pet-avatar pet-anim-' + anim}
      role="img" alt={'机器人小宠 · ' + MOOD_TEXT[mood].title} draggable={false} />
  )
}

function StatBar({ label, value, tone }: { label: string; value: number; tone: string }) {
  return (
    <div className="pet-stat">
      <div className="pet-stat-head"><span>{label}</span><b>{Math.round(value)}</b></div>
      <div className="pet-stat-track"><i className={'pet-stat-fill pet-tone-' + tone} style={{ width: Math.max(0, Math.min(100, value)) + '%' }} /></div>
    </div>
  )
}

export function PetPage() {
  const [state, setState] = useState<PetState>(EMPTY)
  const [anim, setAnim] = useState('idle')
  const [toast, setToast] = useState('')
  const [busy, setBusy] = useState(false)
  const [gameOpen, setGameOpen] = useState(false)
  const [gameBot, setGameBot] = useState('')
  const [gameResult, setGameResult] = useState('')
  const [renaming, setRenaming] = useState(false)
  const [newName, setNewName] = useState('')
  const drag = useRef<{ sx: number; sy: number; moved: boolean } | null>(null)
  const toastTimer = useRef<number | null>(null)
  const animTimer = useRef<number | null>(null)

  const flash = (text: string, action = 'idle') => {
    setToast(text)
    setAnim(action)
    if (toastTimer.current) window.clearTimeout(toastTimer.current)
    if (animTimer.current) window.clearTimeout(animTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(''), 1800)
    animTimer.current = window.setTimeout(() => setAnim('idle'), 700)
  }

  // 初始状态 + 主进程推送（动作后自动回灌，保证多入口一致）
  useEffect(() => {
    let alive = true
    const a = api()
    a.petState && a.petState().then((r: any) => {
      if (alive && r && r.ok && r.state) setState(r.state)
    }).catch(() => {})
    const off = a.onPetState ? a.onPetState((s: PetState) => { if (alive && s) setState(s) }) : null
    return () => { alive = false; if (off) off() }
  }, [])

  useEffect(() => () => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current)
    if (animTimer.current) window.clearTimeout(animTimer.current)
  }, [])

  // 拖拽：只在头部按住 left 键开始；移动发增量给主进程；松开若未移动则视为点击展开/收起。
  const onMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return
    drag.current = { sx: e.screenX, sy: e.screenY, moved: false }
    e.preventDefault()
  }
  const onMouseMove = (e: React.MouseEvent) => {
    const d = drag.current
    if (!d) return
    const dx = e.screenX - d.sx
    const dy = e.screenY - d.sy
    if (dx === 0 && dy === 0) return
    d.moved = true
    d.sx = e.screenX; d.sy = e.screenY
    const a = api()
    if (a.petMove) a.petMove({ dx, dy }).catch(() => {})
  }
  const onMouseUp = () => { const d = drag.current; drag.current = null; return d && d.moved }

  const toggle = async () => {
    const a = api()
    if (!a.petToggle) return
    const r = await a.petToggle()
    if (r && r.ok) setState((s) => ({ ...s, expanded: !!r.expanded }))
  }

  const doAction = async (kind: string, outcome?: string) => {
    if (busy) return
    setBusy(true)
    try {
      const a = api()
      const r = await a.petAct(kind, outcome)
      if (!r || !r.ok) { flash(r && r.reason ? r.reason : '操作失败，请重试'); return }
      if (r.state) setState(r.state)
      if (r.leveledUp) flash('🎉 升级啦！Lv.' + r.level, kind)
      else if (kind === 'feed') flash('🍖 好好吃，谢谢你！', 'eat')
      else if (kind === 'wash') flash('🧼 洗得香香的～', 'wash')
      else if (kind === 'rest') flash('💤 呼呼，恢复精神中…', 'sleep')
      else if (kind === 'pat') flash('💛 被摸摸头好开心～', 'happy')
      else if (kind === 'play') flash('🎾 玩耍时间到！', 'jump')
    } finally { setBusy(false) }
  }

  const playGame = async (me: 'rock' | 'scissors' | 'paper') => {
    const picks = ['rock', 'scissors', 'paper'] as const
    const bot = picks[Math.floor(Math.random() * 3)]
    const result = rockPaperScissors(me, bot)
    setGameBot(GAME_CHOICES.find((c) => c.id === bot)?.icon || '')
    setGameResult(GAME_TEXT[result])
    await doAction('game', result)
  }

  const submitRename = async () => {
    const name = newName.trim()
    if (!name) return
    const a = api()
    const r = await a.petRename(name)
    if (r && r.ok) { setState((s) => ({ ...s, name })); flash('✏️ 改名成功'); setRenaming(false) }
    else flash(r && r.reason ? r.reason : '改名失败')
  }

  const closePet = async () => { const a = api(); if (a.petClose) await a.petClose() }
  const mood = moodOf(state)
  const info = MOOD_TEXT[mood]
  const lv = levelOf(state.exp)
  const prog = levelProgress(state.exp)

  // 球态：一个可爱的机甲头 + 心情气泡 + 等级角标；点一下展开面板。
  if (!state.expanded) {
    return (
      <div className="pet-root pet-ball-root"
        onMouseDown={onMouseDown} onMouseMove={onMouseMove} onMouseUp={() => { if (!onMouseUp()) toggle() }}
        onMouseLeave={() => { drag.current = null }} title={'点击展开 ' + state.name + ' 的面板（可拖动）'}>
        <div className="pet-ball-glow" />
        <PetAvatar mood={mood} anim={anim} />
        <span className="pet-ball-lv">Lv.{lv}</span>
        <span className="pet-ball-bubble">{info.title}</span>
        {toast && <div className="pet-toast pet-toast-ball">{toast}</div>}
      </div>
    )
  }

  return (
    <div className="pet-root pet-panel">
      <div className="pet-head" onMouseDown={onMouseDown} onMouseMove={onMouseMove}
        onMouseUp={() => { onMouseUp() }} title="拖动标题栏可移动">
        <PetAvatar mood={mood} anim={anim} />
        <div className="pet-head-info">
          {renaming ? (
            <div className="pet-rename">
              <input autoFocus value={newName} maxLength={12} onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') submitRename(); if (e.key === 'Escape') setRenaming(false) }} />
              <button onClick={submitRename}>存</button>
            </div>
          ) : (
            <b className="pet-name" onClick={() => { setNewName(state.name); setRenaming(true) }} title="点击改名">{state.name} ✏️</b>
          )}
          <span className="pet-sub">Lv.{lv} · {info.title}</span>
        </div>
        <button className="pet-icon-btn" title="收起为小球" onClick={toggle}>▾</button>
        <button className="pet-icon-btn" title="收进托盘（托盘菜单可再显示）" onClick={closePet}>✕</button>
      </div>

      <div className="pet-mood-line"><span>{info.tip}</span></div>

      <div className="pet-body">
        <div className="pet-grow">
          <div className="pet-stat-head"><span>成长值（距 Lv.{lv + 1}）</span><b>{prog.cur}/{prog.need}</b></div>
          <div className="pet-stat-track"><i className="pet-stat-fill pet-tone-growth" style={{ width: prog.pct + '%' }} /></div>
        </div>
        <StatBar label="🍚 饱食" value={state.hunger} tone={barTone(state.hunger)} />
        <StatBar label="😊 心情" value={state.mood} tone={barTone(state.mood)} />
        <StatBar label="💪 体力" value={100 - state.fatigue} tone={barTone(100 - state.fatigue)} />
        <StatBar label="🧼 清洁" value={state.clean} tone={barTone(state.clean)} />

        <div className="pet-section">日常养护 · 逗玩</div>
        <div className="pet-actions">
          {PET_ACTIONS.map((a) => (
            <button key={a.kind} className="pet-action" disabled={busy} title={a.hint} onClick={() => doAction(a.kind)}>
              <span className="pet-action-ico">{a.icon}</span>
              <span>{a.label}</span>
            </button>
          ))}
        </div>

        <button className="pet-game-entry" disabled={busy} onClick={() => setGameOpen((v) => !v)}>
          ✊ 猜拳小游戏 · 赢心情 +18 / 成长 +12 <span>{gameOpen ? '收起 ▴' : '展开 ▾'}</span>
        </button>
        {gameOpen && (
          <div className="pet-game">
            <div className="pet-game-choices">
              {GAME_CHOICES.map((c) => (
                <button key={c.id} disabled={busy} onClick={() => playGame(c.id)} title={c.label}>{c.icon}<small>{c.label}</small></button>
              ))}
            </div>
            {gameResult && <div className="pet-game-result">我出了 {gameBot} · {gameResult}</div>}
          </div>
        )}

        <div className="pet-foot">累计互动 {state.actCount} 次 · 数据保存在本机</div>
      </div>
      {toast && <div className="pet-toast">{toast}</div>}
    </div>
  )
}
