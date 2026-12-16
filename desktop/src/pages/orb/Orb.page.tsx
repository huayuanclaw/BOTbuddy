import React, { useEffect, useRef, useState } from 'react'
import { call } from '@/lib/api'
import { Icon } from '@/components/Icon'
import orbLogo from '@/assets/botbuddy-logo.jpg'
import {
  OrbState, OrbInfo, normalizeOrbState, buildOrbInfo,
  ORB_SHORTCUTS, safeShortcutPath
} from '@/lib/orbCore'
import './orb.css'

// 气泡悬浮球 / 信息浮窗：同一个无边框窗口的两种形态。
// 数据来自本机真实后端（dashboard/overview + mybot/check），失败如实缺省。
// 拖拽只发相对位移给主进程，坐标由主进程钳制在工作区内，绝不自己 setPosition。

function api(): any { return (window as any).botApi || {} }

export function OrbPage() {
  const [state, setState] = useState<OrbState>({ expanded: false, floating: true, bubble: true })
  const [info, setInfo] = useState<OrbInfo>({ ok: false, pending: null, botName: '', summary: '正在获取信息…' })
  const [busy, setBusy] = useState(false)
  // 小宠可见性：真源在主进程 pet-state.json，与设置页 / 托盘同源，回读失败默认隐藏不编造。
  const [petVisible, setPetVisible] = useState(false)
  const drag = useRef<{ sx: number; sy: number; moved: boolean } | null>(null)

  // 拉取重要信息：两个 action 独立容错，任一失败都只降级对应字段。
  const loadInfo = async () => {
    setBusy(true)
    const [ov, bc] = await Promise.all([
      call('dashboard/overview', {}).catch(() => null),
      call('mybot/check', {}).catch(() => null)
    ])
    setInfo(buildOrbInfo(ov, bc))
    setBusy(false)
  }

  useEffect(() => {
    let alive = true
    const a = api()
    const off = a.onOrbState ? a.onOrbState((s: any) => { if (alive) setState(normalizeOrbState(s)) }) : null
    a.deskState && a.deskState().then((r: any) => {
      if (alive && r && r.ok) setState(normalizeOrbState(r.prefs))
    }).catch(() => {})
    // 小宠可见性：真源回读 + 跨窗口订阅 + 轮询兜底（设置页/托盘切换后按钮态同步）
    const reloadPet = () => {
      a.petVisible && a.petVisible().then((r: any) => {
        if (alive && r && r.ok) setPetVisible(!!r.visible)
      }).catch(() => {})
    }
    reloadPet()
    let offPet: (() => void) | null = null
    if (typeof a.onPetVisibleChanged === 'function') offPet = a.onPetVisibleChanged(reloadPet)
    loadInfo()
    const timer = setInterval(loadInfo, 60000)
    const petTimer = setInterval(reloadPet, 8000)
    return () => { alive = false; if (off) off(); if (offPet) offPet(); clearInterval(timer); clearInterval(petTimer) }
  }, [])

  useEffect(() => { if (state.expanded) loadInfo() }, [state.expanded])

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
    d.sx = e.screenX
    d.sy = e.screenY
    const a = api()
    if (a.orbMove) a.orbMove({ dx, dy }).catch(() => {})
  }
  const onMouseUp = () => { drag.current = null }

  const toggle = async () => {
    const a = api()
    if (drag.current && drag.current.moved) return   // 拖完不误触展开
    if (!a.orbToggle) return
    const r = await a.orbToggle()
    if (r && r.ok) setState((s) => ({ ...s, expanded: !!r.expanded }))
  }

  const navigate = async (path: string) => {
    const safe = safeShortcutPath(path)
    if (!safe) return
    const a = api()
    if (a.orbNavigate) await a.orbNavigate(safe)
  }

  const close = async () => {
    const a = api()
    if (a.orbClose) await a.orbClose()
  }

  // 一键显示 / 隐藏机器人小宠：写完用主进程回执校正，失败不本地乐观更新。
  const togglePet = async () => {
    const a = api()
    if (!a.petShow) return
    const next = !petVisible
    try {
      const r = await a.petShow(next)
      if (r && r.ok) setPetVisible(!!r.visible)
    } catch (e) { /* 写失败保留原显示 */ }
  }

  // 收起态：圆形气泡球，可拖拽，点击展开
  if (!state.expanded) {
    return (
      <div className="orb-root orb-ball" onMouseDown={onMouseDown} onMouseMove={onMouseMove}
        onMouseUp={onMouseUp} onMouseLeave={onMouseUp} onClick={toggle} title="点击展开 BOTbuddy 快捷面板">
        <img className="orb-logo" src={orbLogo} alt="BOTbuddy" draggable={false} />
        {info.ok && info.pending !== null && info.pending > 0 && <span className="orb-badge">{info.pending > 99 ? '99+' : info.pending}</span>}
      </div>
    )
  }

  // 展开态：信息浮窗（可拖拽标题栏 + 重要信息 + 快捷入口）
  return (
    <div className="orb-root orb-panel">
      <div className="orb-head" onMouseDown={onMouseDown} onMouseMove={onMouseMove} onMouseUp={onMouseUp}>
        <img className="orb-logo-mini" src={orbLogo} alt="" draggable={false} />
        <b>BOTbuddy 快捷面板</b>
        <button className="orb-icon-btn" title="收起" onClick={toggle}><Icon name="chevronDown" size={16} /></button>
        <button className="orb-icon-btn" title="关闭悬浮球" onClick={close}><Icon name="close" size={15} /></button>
      </div>
      <div className="orb-body">
        <div className="orb-section-title">运行状态</div>
        <div className="orb-summary">{busy ? '正在刷新…' : info.summary}</div>
        <div className="orb-meta">
          <span>后端：{info.ok ? '已连接' : '未连接'}</span>
          <span>机器人：{info.botName || '未配置'}</span>
        </div>
        <button className="orb-refresh" onClick={loadInfo} disabled={busy}>{busy ? '刷新中…' : '刷新信息'}</button>

        <div className="orb-section-title">快捷入口</div>
        <div className="orb-shortcuts">
          {ORB_SHORTCUTS.map((s) => (
            <button key={s.path} className="orb-shortcut" onClick={() => navigate(s.path)}>
              <Icon name={s.icon} size={18} />
              <span>{s.label}</span>
            </button>
          ))}
          <button className={'orb-shortcut' + (petVisible ? ' on' : '')} onClick={togglePet}
            title="一键显示 / 隐藏桌面机器人小宠" aria-pressed={petVisible}>
            <Icon name="bot" size={18} />
            <span>{petVisible ? '隐藏小宠' : '显示小宠'}</span>
          </button>
        </div>
      </div>
      <div className="orb-foot"><span className="meta">拖动标题栏可移动 · 点击箭头收起</span></div>
    </div>
  )
}
