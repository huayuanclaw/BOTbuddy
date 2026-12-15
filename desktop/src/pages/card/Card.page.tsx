import React, { useEffect, useRef, useState } from 'react'
import { call } from '@/lib/api'
import { readVisualStyle, readAppearanceMode } from '@/lib/visualStyle'
import UserCard from '@/layout/UserCard'
import PeerCard from '@/layout/PeerCard'
import GroupCard from '@/layout/GroupCard'
import '@/pages/card/card.css'

/**
 * 资料卡独立小窗（主窗口旁边的小窗，形制参照 QQ 资料卡）
 * ------------------------------------------------------------------
 * 用户口径（2026-12-11 第四轮，5 张截图）：
 *   ① 资料卡不要盖在软件页面上（原来被左侧导航栏压住、还挡住好友列表）；
 *   ② 鼠标移开后不要立刻消失 —— 「保留时间太短，来不及点按钮」；
 *   ③ 要像 QQ 那样显示在**软件旁边**。
 * ⇒ 卡片从「页面内浮层」改成主窗口旁边的独立小窗（窗口本身由 electron/main.js 的
 *   card/open 创建，frameless + 透明 + 子窗口，贴在主窗口左侧，放不下翻右侧）。
 *   卡片不会因为鼠标移开而消失，只有 ✕ / Esc / 卡片里的按钮 / 主窗口关闭才收掉。
 *
 * 数据真源与主窗口完全一致，一个字段都不自己造：
 *   · kind=me   → auth/profile_get（昵称 / 头像 / 账号 / 登录方式 / 手机 / 邮箱 / userId）
 *   · kind=peer → c2c/peers 里 openid 命中的那一行（昵称 / 头像 / 消息条数 / 单聊开关）
 *   · kind=group→ group/info（本地真值：群名/人数来源/群号/头像）+ group/official_info
 *                  （官方 7 字段；取不到就如实写 platform 未开放，绝不冒充）
 * 窗口尺寸由内容决定：量出卡片实际高度后上报主进程（风格/字号变了也不会留空白或截断）。
 */
/** 目标从 URL 里读（kind=me / kind=peer&oid=…）：
 *  同一个窗口会在「好友 A → 好友 B → 我」之间复用，只改 hash，React 树不会重新挂载，
 *  所以必须自己监听 hashchange 重建数据，不能只信首帧的 props。 */
function readTarget() {
  const h = String((typeof window !== 'undefined' && window.location.hash) || '')
  const i = h.indexOf('?')
  const sp = new URLSearchParams(i >= 0 ? h.slice(i + 1) : '')
  const k = String(sp.get('kind') || '')
  return { kind: (k === 'peer' || k === 'group') ? k : 'me', oid: String(sp.get('oid') || '') }
}

export function CardPage({ query }: any) {
  const [target, setTarget] = useState(readTarget)
  const kind = target.kind
  const oid = target.oid
  const api: any = (typeof window !== 'undefined' && (window as any).botApi) || {}

  const [profile, setProfile] = useState<any>(null)
  const [peer, setPeer] = useState<any>(null)
  const [groupInfo, setGroupInfo] = useState<any>(null)
  const [groupOfficial, setGroupOfficial] = useState<any>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const boxRef = useRef<HTMLDivElement | null>(null)

  const styleId = readVisualStyle()
  const mode = readAppearanceMode()
  const isLight = mode === 'light' || (mode === 'system' && !matchMedia('(prefers-color-scheme: dark)').matches)

  // 窗口可能在 cardNav 里被主进程先销毁，此时再 invoke 会被拒/抛错 —— 一律吞掉
  const closeCard = () => {
    if (typeof api.cardClose !== 'function') return
    const p = api.cardClose()
    if (p && typeof p.catch === 'function') p.catch(() => {})
  }
  const navTo = (path: string) => { if (typeof api.cardNav === 'function') api.cardNav(path, '') }
  const openPeer = (id: string) => { if (typeof api.cardNav === 'function') api.cardNav('', id) }
  // 群卡「发消息」：走同一条 card/nav，但带 group（主进程回投 card/group）
  const openGroup = (gid: string) => { if (typeof api.cardNav === 'function') api.cardNav('', '', gid) }

  // 换对象：先清空旧内容，避免「新 URL + 旧卡片」错位
  useEffect(() => {
    const onHash = () => setTarget(readTarget())
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  // 透明窗口：body 默认是 --bg 实底，不清掉圆角外会露出一块方底（窗口不能做圆角）
  useEffect(() => {
    document.body.setAttribute('data-card-win', '1')
    return () => { document.body.removeAttribute('data-card-win') }
  }, [])

  useEffect(() => {
    let alive = true
    // 换对象先清空：否则会短暂出现「新对象的名字 + 上一个人的 OpenID/信息」
    setProfile(null)
    setPeer(null)
    setGroupInfo(null)
    setGroupOfficial(null)
    setLoading(true)
    setError('')

    // ── 群卡：本地真值 + 官方 7 字段，两路并发；官方取不到不影响卡片显示 ──
    if (kind === 'group') {
      Promise.allSettled([
        call('group/info', { groupOpenid: oid }),
        call('group/official_info', { groupOpenid: oid })
      ]).then(([loc, off]: any[]) => {
        if (!alive) return
        const lv = loc && loc.status === 'fulfilled' ? loc.value : null
        const ov = off && off.status === 'fulfilled' ? off.value : null
        if (lv && lv.ok && lv.data) setGroupInfo(lv.data)
        else setError(String((lv && (lv.message || lv.msg)) || '未找到该群记录'))
        // 官方视图：ok 时 data 里有 state/fields/reason；失败也保留有结构的不可用态（文案才准确）
        setGroupOfficial(ov && ov.data ? ov.data : null)
        setLoading(false)
      }).catch(() => {
        if (!alive) return
        setLoading(false)
        setError('群资料读取失败')
      })
      return () => { alive = false }
    }

    const req = kind === 'peer' ? call('c2c/peers', {}) : call('auth/profile_get', {})
    req.then((res: any) => {
      if (!alive) return
      if (!res || !res.ok) {
        setLoading(false)
        setError(String((res && (res.msg || res.message || res.error)) || '资料读取失败'))
        return
      }
      if (kind === 'peer') {
        const list = Array.isArray(res.data && res.data.list) ? res.data.list : []
        const hit = list.find((x: any) => String((x && x.openid) || '') === oid)
        if (!hit) { setLoading(false); setError('未找到该好友的资料'); return }
        setPeer(Object.assign({}, hit, { openid: oid }))
      } else {
        setProfile(res.data || null)
      }
      setLoading(false)
    }).catch(() => {
      if (!alive) return
      setLoading(false)
      setError('资料读取失败')
    })
    return () => { alive = false }
  }, [kind, oid])

  // 高度上报：内容一变化就量一次（不写死像素，换风格/长 OpenID 折行都不会截断）。
  // 🚨 量的是**卡片本身**（.qq-usercard），不是外面那层带 padding 的容器：
  //    容器若跟窗口等高（min-height:100%），量出来就是窗口高度 ⇒ 上报后窗口又变高 ⇒ 正反馈到上限。
  useEffect(() => {
    const wrap = boxRef.current
    if (!wrap || typeof api.cardResize !== 'function') return
    const el = wrap.querySelector('.qq-usercard') || wrap
    const push = () => {
      const h = Math.ceil(el.getBoundingClientRect().height) + 26
      if (h > 0) api.cardResize(h)
    }
    push()
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(push)
      ro.observe(el)
      return () => ro.disconnect()
    }
  }, [profile, peer, groupInfo, groupOfficial, loading, error])

  // 悬停上报（用户口径 2026-12-12：「鼠标箭头还在跳窗上时，跳窗不得隐藏消失」）：
  // 主进程靠量光标位置判定收窗，透明子窗口在部分缩放下会量偏 1~2px，鼠标停在卡片边缘
  // 也可能被判成「移开」。这里由卡片自己把「在窗内」这个事实报给主进程，作为权威信号。
  // mouseout 只有在 relatedTarget 为空（真正离开窗口）时才算离开——窗内元素之间移动不算。
  useEffect(() => {
    if (!api || typeof api.cardHover !== 'function') return
    const inside = () => { try { api.cardHover(true) } catch (e) { /* 主进程已关窗，忽略 */ } }
    const leave = (e: MouseEvent) => {
      if (e && e.relatedTarget) return
      try { api.cardHover(false) } catch (err) { }
    }
    inside()
    window.addEventListener('mouseover', inside)
    window.addEventListener('mouseout', leave)
    // 窗口失焦 / 页面隐藏时也别停在「窗内」：宁可让主进程按几何判定收窗
    const blur = () => { try { api.cardHover(false) } catch (e) { } }
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('mouseover', inside)
      window.removeEventListener('mouseout', leave)
      window.removeEventListener('blur', blur)
      blur()
    }
  }, [])

  // Esc 关卡片（卡片窗口自己聚焦时生效；没聚焦时按 Esc 属于主窗口，不会误关）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeCard() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <div className={'app-shell card-shell style-' + styleId + ' ' + (isLight ? 'day' : '') + ' theme-' + mode}>
      <div className="card-win" ref={boxRef}>
        {/* 顶部一小条拖动区：小窗可以拖到别的位置（按钮默认 no-drag，点得动） */}
        <div className="card-win-drag" />
        {kind === 'peer' && !peer && (
          <div className="qq-usercard card-win-card">
            <div className="qq-uc-tip">{error || '正在读取资料…'}</div>
            <div className="qq-uc-acts">
              <button className="qq-uc-btn" onClick={closeCard}>关闭</button>
            </div>
          </div>
        )}
        {kind === 'peer' && peer && (
          <PeerCard peer={peer} at={{ left: 0, top: 0 }} onClose={closeCard} onOpen={openPeer} />
        )}
        {/* 群卡：本地真值组好就画（官方字段可能不可用，卡片里如实标注，不阻塞显示） */}
        {kind === 'group' && groupInfo && (
          <GroupCard info={groupInfo} official={groupOfficial} onClose={closeCard}
            onOpen={openGroup} onSettings={() => navTo('/group')} />
        )}
        {kind === 'group' && !groupInfo && (
          <div className="qq-usercard card-win-card">
            <div className="qq-uc-tip">{error || '正在读取群资料…'}</div>
            <div className="qq-uc-acts">
              <button className="qq-uc-btn" onClick={closeCard}>关闭</button>
            </div>
          </div>
        )}
        {kind === 'me' && (
          <UserCard profile={profile} loading={loading} error={error} onClose={closeCard} onNav={navTo} />
        )}
      </div>
    </div>
  )
}
