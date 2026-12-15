import React, { useState } from 'react'
import { Icon } from '@/components/Icon'
import { safeAvatarUrl } from '@/lib/profileForm'
import { loginTypeLabel, loginTypeTitle } from '@/lib/loginType'

/**
 * 用户资料卡（经典模式顶部头像**悬停**弹出，形制参照 QQ 的资料卡）
 * ------------------------------------------------------------------
 * 数据真源：auth/profile_get（nickname / username / avatar / bio / phone / email / loginType / lastLogin / userId），
 * 一个字段都不自己造：没填就显示「未填写 / 未绑定」，绝不假装有数据。
 *
 * 🚨 用户明确要求「包括他的 openID」：OpenID（= 本机账号 userId，形如 u_xxxxxxxx）
 *    单独占一块、等宽字体、可一键复制 —— 这是对外沟通/排障时唯一有用的标识，
 *    混在一堆信息行里既看不清也不好选，所以不从 rows 里再重复一遍。
 *
 * 头像走 safeAvatarUrl（只放行 http(s) 与本机 /avatars/ 路径），失败回落首字，
 * 与消息页 / 个人中心的兜底口径一致（`<img>` 失败必须有首字兜底）。
 */
export interface UserCardProps {
  profile: any
  loading: boolean
  error: string
  onClose: () => void
  onNav: (path: string) => void
}

function initialOf(name: string) {
  const s = String(name || '').trim()
  return s ? s.slice(0, 1).toUpperCase() : '我'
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

export default function UserCard({ profile, loading, error, onClose, onNav }: UserCardProps) {
  const [copied, setCopied] = useState(false)
  const p = profile || {}
  const name = String(p.nickname || p.username || '未登录')
  const av = safeAvatarUrl(p.avatar)
  // OpenID = 本机账号 userId（后端 profileView 的 userId 就是 users._id）；老数据可能叫 openid，一并兼容
  const openid = String(p.userId || p.openid || p._id || '')

  const rows = [
    { k: '账号', v: String(p.username || '--') },
    // 登录方式用统一中文标签（裸 local 只留在 title 里查得到）
    { k: '登录方式', v: loginTypeLabel(p.loginType) + (p.hasPassword === false ? ' · 未设密码' : '') },
    { k: '最近登录', v: fmtTime(p.lastLogin) || '未记录' },
    { k: '手机', v: p.phone ? String(p.phone) : '未绑定' },
    { k: '邮箱', v: p.email ? String(p.email) : '未绑定' }
  ]

  const doCopy = () => {
    if (!openid) return
    if (copyText(openid)) {
      setCopied(true)
      setTimeout(() => setCopied(false), 1600)
    }
  }

  return (
    <div className="qq-usercard" id="qq-usercard" role="dialog" aria-label="我的资料">
      <div className="qq-uc-top">
        <span className="qq-uc-av" data-i={initialOf(name)}>
          {av ? <img src={av} alt={name} onError={(e: any) => { e.currentTarget.style.display = 'none' }} /> : null}
        </span>
        <div className="qq-uc-id">
          <b>{name}</b>
          <span className="qq-uc-sub" title={loginTypeTitle(p.loginType)}>
            {/* 2026-12-12 用户口径：去掉「在线」两字；登录方式用统一中文标签 */}
            <i className="qq-classic-on" aria-hidden="true" />
            <span className="qq-classic-sub-t">{loginTypeLabel(p.loginType)}</span>
          </span>
        </div>
        <button className="qq-uc-x" title="关闭" aria-label="关闭" onClick={onClose}>
          <Icon name="close" size={14} />
        </button>
      </div>

      {/* OpenID：单独一块、等宽字体、可复制（用户明确要求「包括他的 openID」） */}
      <div className={'qq-uc-openid' + (openid ? '' : ' empty')}>
        <span className="qq-uc-oid-k">OpenID</span>
        <b className="qq-uc-oid-v" title={openid || '未取到'}>
          {openid || '未取到（重新登录后再试）'}
        </b>
        <button className={'qq-uc-copy' + (copied ? ' done' : '')} disabled={!openid}
          title="复制 OpenID" onClick={doCopy}>
          <Icon name={copied ? 'check' : 'copy'} size={12} />
          <span>{copied ? '已复制' : '复制'}</span>
        </button>
      </div>

      <div className="qq-uc-bio"><span>{String(p.bio || '还没有填写个性签名。')}</span></div>

      {loading && <div className="qq-uc-tip">正在读取资料…</div>}
      {!!error && !loading && <div className="qq-uc-tip err">{error}</div>}

      <div className="qq-uc-rows">
        {rows.map(r => (
          <div className="qq-uc-row" key={r.k}>
            <span>{r.k}</span>
            <b title={r.v}>{r.v}</b>
          </div>
        ))}
      </div>

      {/* 🚨 先 onNav 再 onClose：卡片在小窗里时 onClose 会销毁窗口，
          之后 onNav 发的 IPC 就是「已销毁窗口的调用」，主进程按非法来源拒绝
          （真机踩过：点「个人中心」只关了卡片、没跳页）。 */}
      <div className="qq-uc-acts">
        <button className="qq-uc-btn primary" onClick={() => { onNav('/profile'); onClose() }}>个人中心</button>
        <button className="qq-uc-btn" onClick={() => { onNav('/profile/edit'); onClose() }}>编辑资料</button>
        <button className="qq-uc-btn" onClick={() => { onNav('/settings'); onClose() }}>设置</button>
      </div>
    </div>
  )
}
