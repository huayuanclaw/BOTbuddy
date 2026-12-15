/**
 * 会话内「网络素材」面板的纯函数判据。
 *
 * 单独放 lib 而不是写在组件里，是为了能被守卫 vm 真跑（组件带 JSX，不好直接跑）。
 * 判据只有一条硬约束：**官方只收直链视频（mp4/mov）**，B 站结果是观看页链接，
 * 拿它当视频发必然失败 —— 与其让用户点完看到一条报错，不如当场说清楚。
 */
export function isDirectVideo(url: string): boolean {
  return /^https?:\/\/.+\.(mp4|mov)(\?|#|$)/i.test(String(url || ''))
}

/** 从直链里取文件名（给本地回显 / 日志用；去掉 query 与 hash，超长截断） */
export function fileNameOf(url: string, fallback = '网络素材'): string {
  const s = String(url || '').split('#')[0].split('?')[0]
  const n = s.split('/').pop() || ''
  return (n || fallback).slice(0, 40)
}

/**
 * 点结果标题时要「打开网页 + 带进直链框」的那个地址。
 * 优先 pageUrl（B 站这类结果的观看页），没有就用 url 本身；不是 http(s) 一律给空串（不打开空白页）。
 */
export function pageLinkOf(item: any): string {
  const p = String((item && (item.pageUrl || item.url)) || '')
  return /^https?:\/\//.test(p) ? p : ''
}

/**
 * 搜索结果这一行能做什么：
 *   · 音频 → 先试点歌（能解析出可播放的流就发真语音），失败由组件降级成卡片
 *   · 真直链视频（mp4/mov）→ 直接发
 *   · 其它（B 站观看页、平台页）→ **发卡片**（封面 + 标题 + 链接按钮，和定时推送同一种形态）
 *   · 连网页链接都没有 → 只能打开
 * 为什么观看页也给「发卡片」而不是「打开」：定时推送能把图片/音频/视频推到群里，
 * 靠的正是 Markdown 卡片，而不是富媒体消息。链接发出去，用户在 QQ 里点开就能看/听。
 */
export function itemActionOf(item: any, type: string): { act: 'song' | 'send' | 'card' | 'open'; label: string } {
  if (type === 'audio') return { act: 'song', label: '点歌发送' }
  if (isDirectVideo(String((item && item.url) || ''))) return { act: 'send', label: '发送' }
  if (pageLinkOf(item)) return { act: 'card', label: '发卡片' }
  return { act: 'open', label: '打开' }
}

/**
 * 直链框里这条地址到底能不能发出去（发送前最后一道闸）。
 *   · 必须 http(s)；
 *   · 视频类型（fileType=2）必须真的是 mp4/mov —— 官方按 URL 取流，
 *     观看页（B 站等）不是媒体文件，发出去只会拿到一条失败回执。
 * 点搜索结果回填的往往正是观看页，所以这道闸不能省。
 */
export function urlSendable(url: string, fileType: number): boolean {
  const u = String(url || '').trim()
  if (!/^https?:\/\//.test(u)) return false
  if (Number(fileType) === 2) return isDirectVideo(u)
  return true
}
