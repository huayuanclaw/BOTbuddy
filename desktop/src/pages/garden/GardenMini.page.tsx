import React, { useEffect, useRef, useState } from 'react'
import { GardenGame } from './GardenGame'
import './gardenMini.css'

/**
 * 花友游戏 · 桌面常驻小窗（?win=garden）。
 * 轻量渲染树，不加载整站路由 / 侧栏。窗口拖拽由主进程 IPC 处理，
 * 这里只渲染游戏本体 + 一条可拖拽标题栏（renderer 发相对位移）。
 */
function api(): any { return (window as any).botApi || {} }

export function GardenMiniPage() {
  const drag = useRef<{ sx: number; sy: number } | null>(null)

  const onDown = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('button')) return
    drag.current = { sx: e.clientX, sy: e.clientY }
  }
  const onMove = (e: React.MouseEvent) => {
    if (!drag.current) return
    const dx = e.clientX - drag.current.sx
    const dy = e.clientY - drag.current.sy
    drag.current = { sx: e.clientX, sy: e.clientY }
    const a = api()
    if (a.gardenMove) a.gardenMove({ dx, dy })
  }
  const onUp = () => { drag.current = null }

  const close = () => { const a = api(); if (a.gardenClose) a.gardenClose() }

  return (
    <div className="gdmini-shell" onMouseDown={onDown} onMouseMove={onMove} onMouseUp={onUp} onMouseLeave={onUp}>
      <div className="gdmini-bar">
        <span>🌸 花友花园</span>
        <button className="gdmini-close" onClick={close} title="隐藏花园小窗">✕</button>
      </div>
      <div className="gdmini-content"><GardenGame mode="mini" /></div>
    </div>
  )
}
