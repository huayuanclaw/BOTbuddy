import React from 'react'

/**
 * 真富媒体（msg_type=7）的气泡渲染
 * ---------------------------------------------------------------------------
 * QQ 端能直接看图、播放语音；桌面端以前只有 `[富媒体] 文件名` 一行绿字。
 * 原因是桌面「消息」页读本地 c2c_history / group_messages，而发送侧过去只写摘要，
 * 官方又没有拉取历史接口 —— 库里没有可展示的原件，界面再怎么改也出不来图。
 *
 * 现在发送侧把已下载的那份字节写进 mediaPreview.base64（或图片 URL），这里按
 * fileType 渲染 img / audio / video。三个约束：
 *   ① src 只接受我们构造的 data:base64 或 http(s) 链接，不接受 javascript: 等；
 *   ② 图片加载失败要显式兜底成文字，禁止只剩一个灰块；
 *   ③ 没有可展示副本的老记录保持原文案，不假装「有图」。
 */

const SAFE_DATA = /^data:(?:image|audio|video)\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=\s]+$/
const SAFE_HTTP = /^https?:\/\//i
const MIME_OF: Record<number, string> = { 1: 'image/jpeg', 2: 'video/mp4', 3: 'audio/mpeg', 4: 'application/octet-stream' }
const LABEL_OF: Record<string, string> = { image: '图片', video: '视频', audio: '语音', file: '文件' }

export function mediaKindOf(m: any): 'image' | 'video' | 'audio' | 'file' | '' {
  if (!m) return ''
  const pv = m.mediaPreview || m.media || {}
  const ft = Number(pv.fileType || m.fileType || 0)
  if (ft === 1) return 'image'
  if (ft === 2) return 'video'
  if (ft === 3) return 'audio'
  if (ft === 4) return 'file'
  // 网关入站的纯图片消息只有 imageUrl（老口径），按图片处理
  if (String(m.msgType || '') === 'image' || m.imageUrl) return 'image'
  if (String(m.msgType || '') === 'media') return 'file'
  return ''
}

export function mediaSrcOf(m: any): string {
  if (!m) return ''
  const pv = m.mediaPreview || m.media || {}
  const data = String(pv.data || '').trim()
  if (data) {
    const built = /^data:/i.test(data)
      ? data
      : 'data:' + (String(pv.mime || '') || MIME_OF[Number(pv.fileType) || 1] || MIME_OF[1]) + ';base64,' + data
    return SAFE_DATA.test(built) ? built : ''
  }
  const u = String(m.imageUrl || pv.imageUrl || pv.url || '').trim()
  if (!SAFE_HTTP.test(u)) return ''
  // 明文 http 源会被 CSP 挡掉（img-src 只放行少数 qlogo 域名）⇒ 图片统一升 https。
  // 音视频不猜：http 源一律不当播放地址，宁可留文字说明。
  if (/^http:\/\//i.test(u)) {
    const kind = mediaKindOf(m)
    return kind === 'image' ? 'https://' + u.slice(7) : ''
  }
  return u
}

export function mediaLabelOf(m: any): string {
  const pv = m.mediaPreview || m.media || {}
  const raw = String(m.content || '').replace(/^\[富媒体\]\s*/, '').trim()
  return raw || String(pv.name || '').trim() || LABEL_OF[mediaKindOf(m)] || '富媒体'
}

export default function MediaBubble({ m }: { m: any }) {
  const kind = mediaKindOf(m)
  const [broken, setBroken] = React.useState(false)
  if (!kind) return null

  const src = mediaSrcOf(m)
  const label = mediaLabelOf(m)
  const fallback = (
    <span className="qq-media-fallback" title={label}>
      {kind === 'image' ? '🖼' : kind === 'audio' ? '🎵' : kind === 'video' ? '🎬' : '📎'} {label}
      {!src && <em>（历史记录没有保存原件，无法在桌面端显示）</em>}
    </span>
  )
  if (!src || broken) return fallback

  if (kind === 'image') {
    return <img className="qq-bubble-img" src={src} alt={label} title={label} onError={() => setBroken(true)} />
  }
  if (kind === 'audio') {
    return (
      <div className="qq-media-audio">
        <div className="qq-media-cap">🎵 {label}</div>
        <audio controls preload="metadata" src={src} onError={() => setBroken(true)} />
      </div>
    )
  }
  if (kind === 'video') {
    return (
      <div className="qq-media-video">
        <div className="qq-media-cap">🎬 {label}</div>
        <video controls preload="metadata" src={src} onError={() => setBroken(true)} />
      </div>
    )
  }
  return fallback
}
