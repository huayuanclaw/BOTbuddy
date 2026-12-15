import React, { isValidElement, useState } from 'react'
import { Ico } from '@/components/Icon'

/**
 * 统一的「一句话说明 + 可展开详情」提示块。
 *
 * 设计目的：官方文档口径、限制条件、能力边界必须保留，但不应把整页变成说明书。
 * 默认只展示短摘要；需要查证时点「详情」就地展开，不弹窗、不遮挡页面。
 */
function plainTextOf(node: React.ReactNode): string {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(plainTextOf).join(' ')
  if (isValidElement(node)) return plainTextOf((node.props as any).children)
  return ''
}

function autoSummary(node: React.ReactNode): string {
  const raw = plainTextOf(node).replace(/\s+/g, ' ').trim()
  if (!raw) return '官方说明'
  const cut = raw.search(/[。！？；;]/)
  let s = cut >= 12 && cut <= 60 ? raw.slice(0, cut) : raw.slice(0, 42)
  s = s.replace(/[，、：:]$/, '')
  return s.length < raw.length ? s + '…' : s
}

export default function BriefNote({ children, summary, api, tone = 'info', icon = 'infoCircle', style, className = '' }: {
  children: React.ReactNode
  /** 默认自动截取正文首句；关键位置建议传人工短句，保证一眼可读 */
  summary?: string
  /** 右上角淡色 API 标签，如 GET /v2/groups/info */
  api?: string
  tone?: 'info' | 'warn'
  icon?: string
  style?: React.CSSProperties
  className?: string
}) {
  const [open, setOpen] = useState(false)
  const label = summary || autoSummary(children)
  return (
    <div className={`brief-note ${tone === 'warn' ? 'is-warn' : ''} ${open ? 'is-open' : ''} ${className}`} style={style}>
      <div className="brief-note-head">
        <Ico icon={icon} size={14} />
        <span className="brief-note-summary" title={label}>{label}</span>
        {api && <span className="brief-note-api">{api}</span>}
        <button type="button" className="brief-note-toggle" onClick={() => setOpen(v => !v)} aria-expanded={open}>
          {open ? '收起' : '详情'}
        </button>
      </div>
      {open && <div className="brief-note-body">{children}</div>}
    </div>
  )
}
