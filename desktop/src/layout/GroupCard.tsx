import React, { useState } from 'react'
import { Icon } from '@/components/Icon'

/**
 * 群资料卡（会话列表里**鼠标停在群头像上**就弹出的小跳窗，形制参照 QQ 群资料卡）
 * ------------------------------------------------------------------
 * 用户口径（2026-12-12 傍晚，4 张截图）：
 *   ① 「群头像也参照单聊头像，显示群信息，跳窗也设置成 0.5 秒」；
 *   ② 内容按「群信息」那份字段来（群 OpenID / 群名称 / 群简介 / 群分类 / 群标签 /
 *      群成员人数 / 跨应用关联群标识）；
 *   ③ 版式参照 QQ 群资料卡：左边头像、右边群名 + 群号(人数)、下面逐行字段、底部两个按钮。
 *
 * 数据真源（一个字段都不自己造）：
 *   · kind=group 的窗口同时拉两路：
 *     - `group/official_info`（官方 GET /v2/groups/{openid}/info，7 字段真值；取不到时 state=unavailable）；
 *     - `group/info`（本地真值：群名、人数来源标签、群号、头像 CDN）。
 *   官方取不到就如实写「平台未开放」并给原因，绝不拿本地值冒充官方值。
 *   · 群头像来自「群内绑定群号」落库的 `avatar`；没有就首字占位（官方不提供群头像）。
 */

export interface GroupCardProps {
  /** group/info 的 data（本地真值） */
  info: any
  /** group/official_info 的 data（官方字段视图，可能 unavailable） */
  official: any
  onClose: () => void
  /** 「发消息」= 回到主窗口选中该群聊（走既有 selectGroup，不新造路由） */
  onOpen: (groupOpenid: string) => void
  /** 「群设置」= 打开群管理页 */
  onSettings?: () => void
  /** 页面内浮层坐标（纯浏览器调试回退用；桌面端卡片是独立小窗，不传） */
  at?: { left: number; top: number }
}

function initialOf(name: string) {
  const s = String(name || '').trim()
  return s ? s.slice(0, 1).toUpperCase() : '群'
}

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

/** 官方字段可能是字符串 / 数字 / 数组（group_tags）/ 空串；数组按 · 连接，空值返回空串 */
function fmtValue(v: any): string {
  if (v === null || v === undefined) return ''
  if (Array.isArray(v)) return v.filter(x => x !== null && x !== undefined && String(x).trim() !== '').map(x => String(x).trim()).join(' · ')
  return String(v).trim()
}

const PLATFORM_OFF = '平台未开放'

export default function GroupCard({ info, official, onClose, onOpen, onSettings, at }: GroupCardProps) {
  const [copied, setCopied] = useState(false)
  const d = info || {}
  const gid = String(d.group_openid || '')
  const name = String(d.group_name || '').trim() || ('群 · ' + String(d.short_id || ''))
  const av = String(d.avatar || '')
  const gnum = String(d.group_number || '').replace(/[^0-9]/g, '')
  const memberLabel = String(d.member_label || '')

  // 官方资料「调通了」与「某个字段为空」是两件事（真机分错过一次）：
  //   · 调不通（11253 / 无凭据）⇒ 逐行写「平台未开放」，并在卡片底部给原因；
  //   · 调通了但该字段为空（群标签 []、跨应用未绑定）⇒ 写「（无）」/「—」，这就是官方真值。
  const offAvail = !!(official && official.state === 'available')
  const offFields: any[] = (official && Array.isArray(official.fields)) ? official.fields : []
  const offReason = String((official && (official.reason || official.hint)) || '官方群资料未取到')

  /** 官方字段原值：调通且该字段 available 才有值；「是否平台未开放」由 offAvail 统一决定 */
  const fieldVal = (key: string): string => {
    if (!offAvail) return ''
    const f = offFields.find((x: any) => String(x && x.key) === key)
    return f && f.state === 'available' ? fmtValue(f.value) : ''
  }

  // 官方成员人数优先；官方没有时退回本地「已知 N 人」（措辞照抄服务端，绝不冒充群总人数）
  const memberNum = fieldVal('group_member_num')
  const tagsText = fieldVal('group_tags')
  const tags = tagsText ? tagsText.split(/\s*·\s*/).filter(Boolean) : []

  const rows: { k: string; v: string; empty: string }[] = [
    { k: '群简介', v: fieldVal('group_finger_memo'), empty: '—' },
    { k: '群分类', v: fieldVal('group_class_text'), empty: '—' },
    { k: '群标签', v: tagsText, empty: '（无）' },
    { k: '群成员人数', v: memberNum || memberLabel, empty: '—' },
    { k: '跨应用关联群标识', v: fieldVal('union_group_openid'), empty: '—' }
  ]

  const doCopy = () => {
    if (!gid) return
    if (copyText(gid)) {
      setCopied(true)
      setTimeout(() => setCopied(false), 1600)
    }
  }

  return (
    <div className="qq-usercard qq-groupcard" id="qq-groupcard" role="dialog" aria-label="群资料"
      style={at ? { left: Math.round(at.left) + 'px', top: Math.round(at.top) + 'px' } : undefined}>
      <div className="qq-gc-top">
        <span className="qq-uc-av qq-gc-av" data-i={initialOf(name)}>
          {av ? <img src={av} alt={name} onError={(e: any) => { e.currentTarget.style.display = 'none' }} /> : null}
        </span>
        <div className="qq-gc-id">
          <b title={name}>{name}</b>
          <span className="qq-gc-sub">
            {gnum ? <em className="qq-gc-num">{gnum}</em> : <em className="qq-gc-num off" title="官方不返回群号：在群里发「绑定群号 123456789」后才有群头像与群号">群号未绑定</em>}
            <i>·</i>
            <span className="qq-gc-cnt" title={memberLabel || ''}>{memberNum ? memberNum + ' 人' : (memberLabel || '人数未知')}</span>
          </span>
        </div>
        <button className="qq-uc-x" title="关闭" aria-label="关闭" onClick={onClose}>
          <Icon name="close" size={14} />
        </button>
      </div>

      {tags.length > 0 && (
        <div className="qq-gc-chips">
          {tags.map(t => <span key={t} className="qq-gc-chip">{t}</span>)}
        </div>
      )}

      {/* 群 OpenID：与好友卡同款独立块 + 一键复制（排障/对接唯一有用的标识） */}
      <div className={'qq-uc-openid' + (gid ? '' : ' empty')}>
        <span className="qq-uc-oid-k">群 OpenID</span>
        <b className="qq-uc-oid-v" title={gid || '未取到'}>{gid || '未取到'}</b>
        <button className={'qq-uc-copy' + (copied ? ' done' : '')} disabled={!gid}
          title="复制群 OpenID" onClick={doCopy}>
          <Icon name={copied ? 'check' : 'copy'} size={12} />
          <span>{copied ? '已复制' : '复制'}</span>
        </button>
      </div>

      <div className="qq-uc-rows qq-gc-rows">
        {rows.map(r => (
          <div className="qq-uc-row" key={r.k}>
            <span>{r.k}</span>
            {!offAvail
              ? <b className="qq-gc-off" title={offReason}>{PLATFORM_OFF}</b>
              : <b className={r.v ? '' : 'qq-gc-off'} title={r.v || r.empty}>{r.v || r.empty}</b>}
          </div>
        ))}
      </div>

      {!offAvail && (
        <div className="qq-gc-note" title={offReason}>
          官方群资料未取到，以上字段如实标注「{PLATFORM_OFF}」：{offReason.slice(0, 60)}
        </div>
      )}

      <div className="qq-uc-acts">
        {/* 先 onOpen 再 onClose：卡片在小窗里时，onClose 会销毁窗口，
            之后再发的 IPC 会被主进程按非法来源拒绝（好友卡踩过同一个坑）。 */}
        <button className="qq-uc-btn primary" onClick={() => { onOpen(gid); onClose() }} disabled={!gid}>发消息</button>
        <button className="qq-uc-btn" onClick={() => { if (onSettings) onSettings(); onClose() }}>群设置</button>
      </div>
    </div>
  )
}
