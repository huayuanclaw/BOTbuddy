import React from 'react'
import { parseMarkdown, type MdBlock, type MdRun } from '@/lib/qqMarkdown'

/**
 * QQ 官方 Markdown 渲染器（气泡正文用）
 * ------------------------------------------------------------------
 * 只渲染官方文档列出的子集，**不用 dangerouslySetInnerHTML**：全部走 React 节点，
 * 消息里的任何 `<script>` / `onerror=` 都只会当纯文本显示，不存在注入面。
 * 链接一律 `target="_blank"`：主窗口的 setWindowOpenHandler 会拦下并交给系统浏览器，
 * 绝不在应用内导航（应用内导航会让整个软件跳走且没有返回入口）。
 */

const SAFE_HREF = /^https?:\/\//i

function renderRun(r: MdRun, key: number): React.ReactNode {
  switch (r.t) {
    case 'b': return <strong key={key}>{r.v}</strong>
    case 'i': return <em key={key}>{r.v}</em>
    case 'bi': return <strong key={key}><em>{r.v}</em></strong>
    case 's': return <del key={key}>{r.v}</del>
    case 'code': return <code key={key} className="qq-md-code">{r.v}</code>
    case 'link':
      // 非 http(s) 链接（javascript: / data: 等）一律降级成纯文本，不给点击面
      return SAFE_HREF.test(r.href)
        ? <a key={key} className="qq-md-link" href={r.href} target="_blank" rel="noreferrer noopener">{r.v}</a>
        : <span key={key}>{r.v}</span>
    case 'img':
      return SAFE_HREF.test(r.src)
        ? <img key={key} className="qq-md-img" src={r.src} alt={r.v} loading="lazy" onError={(e: any) => { e.currentTarget.style.display = 'none' }} />
        : <span key={key}>{r.v}</span>
    default: return <React.Fragment key={key}>{r.v}</React.Fragment>
  }
}

function runs(list: MdRun[]): React.ReactNode[] {
  return (list || []).map((r, i) => renderRun(r, i))
}

/** 多行文本：行与行之间保留软换行（QQ 里是实打实的换行，不是空格） */
function lines(list: MdRun[][]): React.ReactNode[] {
  const out: React.ReactNode[] = []
  ;(list || []).forEach((ln, i) => {
    if (i > 0) out.push(<br key={'br' + i} />)
    out.push(<React.Fragment key={'l' + i}>{runs(ln)}</React.Fragment>)
  })
  return out
}

function Block({ b, k }: { b: MdBlock; k: number }) {
  switch (b.type) {
    case 'h': {
      const Tag = ('h' + Math.min(6, Math.max(1, b.level))) as any
      return <Tag className={'qq-md-h qq-md-h' + b.level}>{runs(b.runs)}</Tag>
    }
    case 'quote':
      return <blockquote className="qq-md-quote">{lines(b.lines)}</blockquote>
    case 'hr':
      return <div className="qq-md-hr" role="separator" />
    case 'code':
      return <pre className="qq-md-pre"><code>{b.text}</code></pre>
    case 'ul':
    case 'ol':
      return (
        <div className={'qq-md-list ' + b.type}>
          {b.items.map((it: any, i: number) => (
            <div className="qq-md-li" key={i} style={{ paddingLeft: (it.depth || 0) * 14 }}>
              <span className="qq-md-li-mark">{b.type === 'ol' ? (it.index || i + 1) + '.' : '•'}</span>
              <span className="qq-md-li-body">{runs(it.runs)}</span>
            </div>
          ))}
        </div>
      )
    default:
      return <p className="qq-md-p" key={k}>{lines(b.lines)}</p>
  }
}

export default function QqMarkdown({ text }: { text: string }) {
  const blocks = React.useMemo(() => parseMarkdown(text), [text])
  if (!blocks.length) return <span className="qq-md-empty">{String(text || '')}</span>
  return (
    <div className="qq-md">
      {blocks.map((b, i) => <Block b={b} k={i} key={i} />)}
    </div>
  )
}
