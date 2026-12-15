import React, { useCallback, useEffect, useRef, useState } from 'react'
import { wx } from '@/wx'
import { call } from '@/lib/api'

/**
 * 机甲签到勋章（经典模式账户区中央入口）
 * ------------------------------------------------------------------
 * 用户口径（2026-12-13）：账户区中央增加「机器人等级」勋章，变形金刚式机械机甲视觉，
 *   展示当前等级；点击打开**应用内签到弹窗**（不跳外链）。
 *
 * 三条铁律：
 *   ① 单一数据源：勋章角标与弹窗读同一份 status（签到成功后一次 setStatus），绝不两处各自算等级；
 *   ② fail-closed：状态拉取失败不编造等级，角标显示「?」、title 提示重试；
 *   ③ 状态一致 + 可关闭：✕ / 遮罩 / Esc 三种方式都能关，签到后重拉状态。
 * 登录态 + botAppId 由服务端 guard，组件自身不判断登录。
 */

type Status = {
  level: { level: number; name: string; exp: number; curMin: number; nextMin: number; toNext: number; progress: number; max: boolean }
  exp: number
  points: number
  totalDays: number
  streak: number
  maxStreak: number
  lastDate: string
  todayChecked: boolean
  date: string
}

/** 机械机甲头（内联 SVG，随等级点亮核心）。level 越高机甲越"满级"发光。 */
function MechMedal({ level, checked, large }: { level: number; checked: boolean; large?: boolean }) {
  const sz = large ? 72 : 44
  return (
    <svg width={sz} height={sz} viewBox="0 0 44 44" role="img" aria-label={'机甲勋章 Lv.' + level}
      className={'qq-checkin-mech' + (checked ? ' checked' : '')} aria-hidden="false">
      {/* 外盾 */}
      <path d="M22 2 37 8v13c0 9.5-6 15.6-15 19.5C13 36.6 7 30.5 7 21V8L22 2Z"
        fill="var(--accent-soft)" stroke="var(--accent)" strokeWidth="1.6" strokeLinejoin="round" />
      {/* 机甲面甲 */}
      <path d="M22 7 32 11v9.5c0 6.6-4.3 11.2-10 13.8-5.7-2.6-10-7.2-10-13.8V11L22 7Z"
        fill="var(--bg-1)" stroke="var(--accent)" strokeWidth="1.2" />
      {/* 头冠 / 天线 */}
      <path d="M22 3.5v4M14 6l2.4 3M30 6l-2.4 3" stroke="var(--accent)" strokeWidth="1.6" strokeLinecap="round" />
      {/* 面甲分件 */}
      <path d="M15 16.5 22 14l7 2.5M16 27l6 3 6-3" fill="none" stroke="var(--accent)" strokeWidth="1.1" strokeLinejoin="round" />
      {/* 发光眼：等级≥3 双亮，否则单亮；已签到常亮 */}
      <path d="M16.5 20.5 20 22l-3.5 1.5M27.5 20.5 24 22l3.5 1.5"
        fill="none" stroke={checked || level >= 3 ? 'var(--ok, #4caf50)' : 'var(--text-3)'}
        strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      {/* 能量核心 */}
      <circle cx="22" cy="22" r="2.6" fill={checked ? 'var(--accent)' : 'var(--bg-2)'} stroke="var(--accent)" strokeWidth="1" />
      {/* 等级角标 */}
      <g>
        <rect x="24" y="27" width="16" height="11" rx="5.5" fill="var(--accent)" />
        <text x="32" y="35" textAnchor="middle" fontSize="8" fontWeight="700" fill="#fff"
          fontFamily="system-ui, sans-serif">Lv.{level}</text>
      </g>
    </svg>
  )
}
export function CheckinMedal() {
  const [status, setStatus] = useState<Status | null>(null)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState(false)
  const alive = useRef(true)

  const load = useCallback(async () => {
    try {
      const r = await call('botCheckin/state', {})
      if (!alive.current) return
      if (r && r.ok) { setStatus(r.data || null); setErr('') }
      else setErr(String((r && r.message) || '等级状态加载失败'))
    } catch (e: any) {
      if (alive.current) setErr(String((e && e.message) || '等级状态加载异常'))
    }
  }, [])

  useEffect(() => {
    alive.current = true
    load()
    return () => { alive.current = false }
  }, [load])

  // Esc 关闭弹窗
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  const doCheckin = useCallback(async () => {
    if (busy) return
    if (status && status.todayChecked) return
    setBusy(true)
    try {
      const r = await call('botCheckin/do', {})
      if (!r || !r.ok) {
        wx.showToast({ title: String((r && r.message) || '签到失败'), icon: 'none' })
        return
      }
      // 单一数据源：签到结果与弹窗、勋章角标一起刷新
      setStatus(r.data || null)
      setErr('')
      const up = r.data && r.data.levelUp
      wx.showToast({
        title: up ? ('升级！Lv.' + up.level + ' ' + up.name) : ('签到成功 +' + (r.data ? r.data.gain : 0) + ' 经验'),
        icon: up ? 'success' : 'none',
      })
    } catch (e: any) {
      wx.showToast({ title: String((e && e.message) || '签到异常'), icon: 'none' })
    } finally {
      if (alive.current) setBusy(false)
    }
  }, [busy, status])

  const level = status && status.level ? status.level.level : 0
  const name = status && status.level ? status.level.name : ''
  const checked = !!(status && status.todayChecked)
  const medalTitle = status
    ? ('签到 · 当前 Lv.' + level + (name ? ' ' + name : '') + (checked ? '（今日已签到）' : '（今日可签到）'))
    : ('签到（等级状态加载失败，点击重试）')

  return (
    <>
      <button
        className={'qq-checkin-medal' + (checked ? ' checked' : '')}
        id="qq-checkin-medal"
        title={medalTitle}
        aria-label={medalTitle}
        aria-haspopup="dialog"
        aria-expanded={open ? 'true' : 'false'}
        onClick={() => { setOpen(true); load() }}
      >
        <MechMedal level={level} checked={checked} />
      </button>

      {open && (
        <div className="qq-checkin-layer" id="qq-checkin-layer">
          <div className="qq-checkin-mask" onClick={() => setOpen(false)} />
          <div className="qq-checkin-dialog" role="dialog" aria-modal="true" aria-label="机器人签到" id="qq-checkin-dialog">
            <div className="qq-checkin-head">
              <b>机器人签到</b>
              <button className="qq-checkin-close" id="qq-checkin-close" title="关闭" aria-label="关闭"
                onClick={() => setOpen(false)}>×</button>
            </div>

            {status ? (
              <>
                <div className="qq-checkin-hero">
                  <MechMedal level={level} checked={checked} large />
                  <div className="qq-checkin-hero-txt">
                    <div className="qq-checkin-lv">Lv.{level} {name}</div>
                    <div className="qq-checkin-sub">
                      {status.level.max
                        ? '已达最高等级'
                        : ('距下一级还需 ' + status.level.toNext + ' 经验')}
                    </div>
                  </div>
                </div>
                <div className="qq-checkin-bar" title={'经验 ' + status.exp + ' / ' + status.level.nextMin}>
                  <div className="qq-checkin-bar-in" style={{ width: status.level.progress + '%' }} />
                </div>
                <div className="qq-checkin-grid">
                  <div><span>连续</span><b>{status.streak}<i> 天</i></b></div>
                  <div><span>累计</span><b>{status.totalDays}<i> 天</i></b></div>
                  <div><span>积分</span><b>{status.points}</b></div>
                </div>
                <div className="qq-checkin-foot">
                  {checked
                    ? <span className="qq-checkin-done">今日已签到 · 最高连续 {status.maxStreak} 天</span>
                    : <span>每日签到积累经验，连续签到加成更高</span>}
                </div>
                <button className="qq-checkin-go" id="qq-checkin-go" disabled={busy || checked} onClick={doCheckin}>
                  {busy ? '签到中…' : checked ? '今日已签到' : '今日签到 · +20 经验'}
                </button>
              </>
            ) : (
              <div className="qq-checkin-tip err">
                <span>{err || '等级状态暂不可用'}</span>
                <button className="link" onClick={load}>重试</button>
              </div>
            )}
            <div className="qq-checkin-hint">点 ✕ / 遮罩 / Esc 均可关闭</div>
          </div>
        </div>
      )}
    </>
  )
}

export default CheckinMedal
