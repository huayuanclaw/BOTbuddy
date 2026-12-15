import React, { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Icon } from '@/components/Icon'
import { call } from '@/lib/api'
import { STYLE_FOCUS_KEY } from '@/lib/visualStyle'

/**
 * 头部工具按钮：天气跳窗 + 界面风格（T 恤）
 * ------------------------------------------------------------------
 * 用户口径（2026-12-12）：「天气和界面风格按钮下移，放在『好友 14 / 群 11』的左边」。
 * 于是这两个按钮从标题栏搬到**经典模式账户区那一行**（紧贴勋章左侧）；效率模式没有账户区，
 * 仍在标题栏原位显示。两处共用这一份实现 —— 只有一份天气逻辑、一份跳转逻辑，
 * 不会出现「标题栏那份修了、账户区那份没修」的双份漂移。
 *
 * 🚨 三条铁律（从 TitleBar 原实现继承，一条都不能丢）：
 *   ① 天气失败如实显示原因，绝不显示占位温度（早报/天气链同一条铁律）；
 *   ② 点「界面风格」只写一次性 sessionStorage 标记再跳设置页，不改路由参数、
 *      不给设置页加新入口逻辑 —— 从左侧栏点「设置」时不会被这个标记带跑；
 *   ③ 浏览器里（无 botApi / 未登录）不得报错：call 失败静默、跳转照常。
 */

const WX_REFRESH_MS = 15 * 60 * 1000

function apiOf(): any {
  return (typeof window !== 'undefined' && (window as any).botApi) || null
}

/** 标题栏按钮上只放「温度数字」，不把 12~21°C 这种区间整串塞进去（窄窗会挤坏标题栏） */
function shortTemp(d: any): string {
  if (!d) return ''
  const t = String(d.temp || '')
  const hi = String(d.high || '')
  if (/~/.test(t)) return hi ? hi.replace('°C', '°') : ''
  return t ? t.replace('°C', '°') : ''
}

function fmtClock(ts: any): string {
  const n = Number(ts) || 0
  if (!n) return ''
  const d = new Date(n)
  const p = (v: number) => (v < 10 ? '0' + v : String(v))
  return p(d.getHours()) + ':' + p(d.getMinutes())
}

/** 天气跳窗打开后自动消失的时长（2026-12-13 用户口径：2 秒） */
const WX_POP_AUTO_MS = 2000

/** 天气跳窗按钮：只显示「图标 + 温度」，详情/来源/建议全在跳窗里 */
export function WeatherButton(props: { className?: string }) {
  const nav = useNavigate()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [data, setData] = useState<any>(null)
  const [err, setErr] = useState('')
  const alive = useRef(true)
  // 自动收起定时器：打开时起表，鼠标悬停在跳窗上时暂停（跳窗内有「刷新」按钮要能点）
  const autoTimer = useRef<any>(null)

  const clearAuto = useCallback(() => {
    if (autoTimer.current) { clearTimeout(autoTimer.current); autoTimer.current = null }
  }, [])

  const startAuto = useCallback(() => {
    clearAuto()
    autoTimer.current = setTimeout(() => {
      autoTimer.current = null
      setOpen(false)
    }, WX_POP_AUTO_MS)
  }, [clearAuto])

  // 卸载时清掉定时器，避免对已卸载组件 setState
  useEffect(() => () => clearAuto(), [clearAuto])

  // 打开 ⇒ 起 2 秒表；关闭 ⇒ 清表
  useEffect(() => {
    if (open) startAuto()
    else clearAuto()
    return clearAuto
  }, [open, startAuto, clearAuto])

  const load = useCallback(async (force: boolean) => {
    setBusy(true)
    try {
      const r = await call('weather/now', force ? { refresh: true } : {})
      if (!alive.current) return
      if (r && r.ok && r.data) { setData(r.data); setErr('') }
      else setErr(String((r && r.message) || '天气获取失败'))
    } catch (e: any) {
      if (alive.current) setErr(String((e && e.message) || '天气获取异常'))
    } finally {
      if (alive.current) setBusy(false)
    }
  }, [])

  // 进界面拉一次，之后每 15 分钟静默刷新（点「刷新」强制绕过服务端缓存）
  useEffect(() => {
    alive.current = true
    load(false)
    const t = setInterval(() => { load(false) }, WX_REFRESH_MS)
    return () => { alive.current = false; clearInterval(t) }
  }, [load])

  const tempShort = shortTemp(data)
  const title = data
    ? (data.city + ' ' + (data.text || '') + ' ' + (data.temp || ''))
    : (err || '天气（点击查看）')
  const wrapCls = 'qq-tb-wx-wrap' + (props.className ? ' ' + props.className : '')

  return (
    <div className={wrapCls}>
      <button
        className={'qq-tb-wx' + (err && !data ? ' err' : '') + (open ? ' on' : '')}
        id="qq-weather-btn"
        title={title}
        aria-label="天气"
        aria-expanded={open ? 'true' : 'false'}
        onClick={() => setOpen(v => !v)}
      >
        <Icon name={data ? 'sun' : 'cloud'} size={15} />
        {tempShort && <span className="qq-tb-wx-t">{tempShort}</span>}
      </button>

      {open && (
        <>
          <div className="qq-wx-mask" onClick={() => setOpen(false)} />
          {/* 悬停时暂停 2 秒倒计时（跳窗内有「刷新」按钮和「配置高德 Key」要能点），
              鼠标移出后再重新起表；不悬停则 2 秒后自动消失。 */}
          <div className="qq-wx-pop" id="qq-weather-pop" role="dialog" aria-label="天气"
            onMouseEnter={clearAuto}
            onMouseLeave={startAuto}>
            <div className="qq-wx-head">
              <b>{data ? data.city : '天气'}</b>
              <button className="qq-wx-refresh" disabled={busy} title="刷新天气"
                onClick={() => load(true)}>
                <Icon name="refresh" size={13} />
                <span>{busy ? '刷新中' : '刷新'}</span>
              </button>
            </div>

            {busy && !data && <div className="qq-wx-tip">正在获取天气…</div>}

            {!busy && !data && (
              <div className="qq-wx-tip err">
                <span>{err || '天气暂不可用'}</span>
                <button className="link" onClick={() => load(true)}>重试</button>
              </div>
            )}

            {data && (
              <>
                <div className="qq-wx-main">
                  <span className="qq-wx-ico">{data.icon || ''}</span>
                  <b className="qq-wx-temp">{data.temp}</b>
                  <span className="qq-wx-text">{data.text}</span>
                </div>
                <div className="qq-wx-rows">
                  {!!data.humidity && <span>湿度<b>{data.humidity}</b></span>}
                  {!!data.wind && <span>风<b>{data.wind}</b></span>}
                  {!!data.rain && <span>降水<b>{data.rain}%</b></span>}
                </div>
                {!!data.suggestion && <div className="qq-wx-sug">{data.suggestion}</div>}
                <div className="qq-wx-foot">
                  <span>{data.source}{data.updatedAt ? ' · ' + fmtClock(data.updatedAt) : ''}</span>
                  {!data.amap && (
                    <button className="link" onClick={() => { setOpen(false); nav('/ai') }}
                      title="去「AI 助手 → 第三方 API Keys」保存高德 Key 与城市">
                      配置高德 Key
                    </button>
                  )}
                </div>
                {!data.amap && !data.hasKey && (
                  <div className="qq-wx-note">未配置高德 Key：当前用免 Key 真实源（open-meteo），城市按本机默认城市。配置后走高德实况。</div>
                )}
              </>
            )}
          </div>
        </>
      )}
    </div>
  )
}

/** 界面风格（T 恤）：跳设置页并定位到「界面风格」区块 */
export function StyleButton(props: { className?: string }) {
  const nav = useNavigate()
  const goStyle = () => {
    try { sessionStorage.setItem(STYLE_FOCUS_KEY, 'style') } catch (e) { /* 存不下就只跳页面 */ }
    nav('/settings')
  }
  return (
    <button
      className={'qq-tb-style' + (props.className ? ' ' + props.className : '')}
      id="qq-style-btn"
      title="界面风格"
      aria-label="界面风格"
      onClick={goStyle}
    >
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M6.05 2.15 3.35 3.4 1.9 6.35l1.95 1.05.85-.95v6.2h6.6V6.45l.85.95 1.95-1.05L12.65 3.4 9.95 2.15c-.35.95-1.05 1.45-1.95 1.45s-1.6-.5-1.95-1.45Z"
          stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" strokeLinecap="round" />
      </svg>
    </button>
  )
}

export default StyleButton
