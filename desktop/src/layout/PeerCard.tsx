import React, { useState } from 'react'
import { Icon } from '@/components/Icon'

/**
 * 好友资料卡（会话列表里**鼠标停在头像上**就弹出的小跳窗，形制参照 QQ 资料卡）
 * ------------------------------------------------------------------
 * 与 UserCard 的分工：
 *   · UserCard = 「我」的资料（数据真源 auth/profile_get）；
 *   · PeerCard = 某个好友/单聊用户（数据真源 c2c/peers 的那一行，一个字段都不自己造）。
 *
 * 🚨 用户明确要求「包括他的 openID」：OpenID（= peer.openid，QQ 单聊的 openid）
 *    单独占一块、等宽字体、可一键复制 —— 排障/对接时唯一有用的标识。
 *
 * 定位：position: fixed，left/top 由调用方按头像矩形算好后传入（默认在头像右侧、略高于头像顶，
 * 越界时由调用方夹回窗口内）。**不在组件里写死像素**，窗口宽度随模式变化也能贴住。
 *
 * 头像失败必须回落首字（铁律：`<img>` 失败要有首字兜底），不出现空头像。
 */
export interface PeerCardProps {
  peer: any
  at: { left: number; top: number }
  onClose: () => void
  /** 「发消息」= 选中该会话（走既有 selectPeer，不新造路由） */
  onOpen: (openid: string) => void
}

function initialOf(name: string) {
  const s = String(name || '').trim()
  return s ? s.slice(0, 1).toUpperCase() : '友'
}

function fmtTime(v: any) {
  if (!v) return ''
  const d = new Date(v)
  if (isNaN(d.getTime())) return ''
  const p = (n: number) => (n < 10 ? '0' + n : String(n))
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
}

/** 复制：优先异步剪贴板，失败/无权限时回落到 textarea + execCommand（Electron 里两者都可用） */
function copyText(t: string): boolean {
  if (!t) return false
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(t).catch(() => fallbackCopy(t))
      return true
    }
  } catch (e) { /* 落到下面的兜底 */ }
  return fallbackCopy(t)
}

function fallbackCopy(t: string): boolean {
  try {
    const ta = document.createElement('textarea')
    ta.value = t
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    const done = document.execCommand('copy')
    document.body.removeChild(ta)
    return done
  } catch (e) {
    return false
  }
}

export default function PeerCard({ peer, at, onClose, onOpen }: PeerCardProps) {
  const [copied, setCopied] = useState(false)
  const p = peer || {}
  const openid = String(p.openid || '')
  const name = String(p.name || '').trim() || ('QQ用户·' + openid.slice(-4))
  const av = String(p.avatar || '')
  // 单聊接收开关：官方事件优先（known），没收到事件时如实写「未知」，不假装开启/关闭
  const pref = p.msgPref || {}
  const prefText = !pref || !pref.known
    ? '未知（未收到官方事件）'
    : (pref.enabled === false ? '已关闭' : '已开启')

  const rows = [
    { k: '最近消息', v: fmtTime(p.lastTime) || '暂无消息' },
    { k: '消息条数', v: String(Number(p.msgCount) || 0) + ' 条' },
    { k: '单聊接收', v: prefText },
    { k: '主动消息', v: p.canProactive === false ? (String(p.proactiveReason || '') || '不可主动发送') : '可主动发送' }
  ]

  const doCopy = () => {
    if (!openid) return
    if (copyText(openid)) {
      setCopied(true)
      setTimeout(() => setCopied(false), 1600)
    }
  }

  return (
    <div className="qq-usercard qq-peercard" id="qq-peercard" role="dialog" aria-label="好友资料"
      style={{ left: Math.round(at.left) + 'px', top: Math.round(at.top) + 'px' }}
      /* 卡片自己接管 mouseenter/leave：鼠标从头像挪到卡片上（中间有间距）时不能被立刻关掉 */
      onMouseEnter={(e: any) => e.stopPropagation()}>
      <div className="qq-uc-top">
        <span className="qq-uc-av" data-i={initialOf(name)}>
          {av ? <img src={av} alt={name} onError={(e: any) => { e.currentTarget.style.display = 'none' }} /> : null}
        </span>
        <div className="qq-uc-id">
          <b title={name}>{name}</b>
          <span className="qq-uc-sub">好友 · 单聊</span>
        </div>
        <button className="qq-uc-x" title="关闭" aria-label="关闭" onClick={onClose}>
          <Icon name="close" size={14} />
        </button>
      </div>

      {/* OpenID：单独一块、等宽字体、可复制（用户明确要求「包括他的 openID」） */}
      <div className={'qq-uc-openid' + (openid ? '' : ' empty')}>
        <span className="qq-uc-oid-k">OpenID</span>
        <b className="qq-uc-oid-v" title={openid || '未取到'}>{openid || '未取到'}</b>
        <button className={'qq-uc-copy' + (copied ? ' done' : '')} disabled={!openid}
          title="复制 OpenID" onClick={doCopy}>
          <Icon name={copied ? 'check' : 'copy'} size={12} />
          <span>{copied ? '已复制' : '复制'}</span>
        </button>
      </div>

      <div className="qq-uc-bio"><span>{String(p.preview || '暂无消息记录')}</span></div>

      <div className="qq-uc-rows">
        {rows.map(r => (
          <div className="qq-uc-row" key={r.k}>
            <span>{r.k}</span>
            <b title={r.v}>{r.v}</b>
          </div>
        ))}
      </div>

      <div className="qq-uc-acts">
        {/* 🚨 先 onOpen 再 onClose：卡片在小窗里时，onClose 会把窗口销毁，
            之后 onOpen 发的 IPC 就成了「已销毁窗口的调用」，主进程会按非法来源拒绝
            （真机踩过：点「发消息」只关了卡片、没进会话）。 */}
        <button className="qq-uc-btn primary" onClick={() => { onOpen(openid); onClose() }}>发消息</button>
        <button className="qq-uc-btn" onClick={doCopy} disabled={!openid}>复制 OpenID</button>
      </div>
    </div>
  )
}
