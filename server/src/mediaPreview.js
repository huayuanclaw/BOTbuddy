// 富媒体「本地可展示副本」的统一口径。
// ---------------------------------------------------------------------------
// 为什么需要它：QQ 端的 msg_type=7 消息在官方服务器上有原件，QQ 能直接显示图片 /
// 播放语音；但桌面「消息」页读的是本地 c2c_history / group_messages，官方又没有
// 拉取历史消息接口。过去只往库里写 `[富媒体] 文件名` 这行摘要 ⇒ QQ 里有图有声，
// 桌面端永远只有一行绿字（用户 2026-12-10 截图）。
//
// 这里把「已经下载到手的那份字节」随消息一起留档，桌面端据此渲染 img / audio / video。
// 只留真正可展示的数据：base64 超过上限就不留（不让几 MB 的字符串撑爆库），
// 但消息本身和文字摘要照常保存 —— fail-closed，不编造、不假装有预览。
const MAX_PREVIEW_B64 = 6 * 1024 * 1024

function mediaPreviewOf(o) {
  const p = o || {}
  const fileType = Number(p.fileType || (p.file_info ? 4 : 1)) || 1
  const raw = String(p.fileData || p.data || '')
  const m = raw.match(/^data:([^;,]+);base64,([\s\S]*)$/i)
  const b64 = m ? String(m[2] || '') : raw
  const data = b64.length <= MAX_PREVIEW_B64 ? b64 : ''
  const url = String(p.url || p.mediaUrl || p.imageUrl || '').trim()
  const safeUrl = /^https?:\/\//i.test(url) ? url : ''
  return {
    fileType,
    mime: String((m && m[1]) || p.mime || ''),
    data,
    // 只有图片才把 URL 当预览源：音视频链接在 QQ 侧常带 Referer 校验（B 站实测 403），
    // 桌面端拿它当 audio/video src 只会静默失败，不如留文字说明。
    url: safeUrl,
    imageUrl: fileType === 1 && /^https:\/\//i.test(safeUrl) ? safeUrl : '',
    name: String(p.fileName || p.name || '').slice(0, 80)
  }
}

function richLabelOf(o) {
  const p = o || {}
  const name = String(p.fileName || p.name || '').slice(0, 60)
  if (name) return '[富媒体] ' + name
  const ft = Number(p.fileType || 1)
  return '[富媒体] ' + (ft === 1 ? '图片' : ft === 2 ? '视频' : ft === 3 ? '语音' : '文件')
}

module.exports = { mediaPreviewOf, richLabelOf, MAX_PREVIEW_B64 }
