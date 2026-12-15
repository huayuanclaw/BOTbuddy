'use strict'

// 频道 Markdown 图片素材库（官方 material-management.html，2026-12-11 逐字核对）
//
// 为什么需要它：
//   频道发图有两条路——
//     ① `image` 字段 / multipart `file_image`：一条消息一张图，且平台每次都要重新转存；
//     ② **素材管理**：先上传到平台拿到 `qqbot-media://image/v1/<token>` 引用，
//        之后任意多条 Markdown 消息都能反复引用同一张图（如行情图、日报封面），
//        链接与当前机器人绑定，别人拿到也用不了。
//   官方流程是「申请 → 直传 → 完成」三步，中间那步是 PUT 到 COS **预签名 URL**，
//   不是我们的 openapi 域名 —— 所以不能直接用 apiFetch，必须单独发。
//
// 官方铁律（照抄，不要自行放宽）：
//   · 单张 ≤ 10MB；仅 png / jpeg / gif / webp
//   · 文件名扩展名必须与 Content-Type 一致（服务端只校验扩展名与声明，不验内容）
//   · 单机器人上限 100 张，超限 40035007 → 引导去删旧图
//   · 图片滑动过期：自最后一次被消息引用起 90 天内未使用则失效（40035009）
//   · 上传任务 4 小时失效（40035003），预签名 URL 以 expires_in 为准
//   · 引用链接与机器人绑定，跨机器人引用 40035010
//
// 失败一律按官方 code 如实抛出，绝不返回假链接 —— 假 `qqbot-media://` 会让
// 后续每条 Markdown 消息都在发送时被平台拒绝，比直接报错难排查得多。

const crypto = require('crypto')
const qq = require('./qqClient')

const IMAGE_MAX_BYTES = 10 * 1024 * 1024
const ASSET_LIMIT = 100
const TTL_FALLBACK = 7776000 // 官方 90 天

// 扩展名 ↔ MIME 双向表（官方只认这四种）
const EXT_TO_MIME = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp'
}
const MIME_TO_EXT = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp'
}

const ERR_HINT = {
  '40035001': '图片格式不支持（仅 png / jpeg / gif / webp，且扩展名必须与 Content-Type 一致）',
  '40035002': '图片超过大小上限（10MB）',
  '40035003': '上传任务不存在、已过期（超过 4 小时）或不属于当前机器人，请重新申请上传',
  '40035006': '平台内部错误（COS 处理 / 链接生成失败），稍后重试',
  '40035007': '图片数量已达上限（100 张），请先删除不再使用的图片',
  '40035008': '图片不存在或已被删除',
  '40035009': '图片已过期或已被删除，引用链接不再可用',
  '40035010': '引用链接无效，或不属于当前机器人'
}

function hintOf(code, fallback) {
  const k = String(code || '')
  return ERR_HINT[k] || String(fallback || '平台未给出原因')
}

/** 从文件名取小写扩展名（不含点） */
function extOf(name) {
  const m = String(name || '').match(/\.([A-Za-z0-9]+)$/)
  return m ? m[1].toLowerCase() : ''
}

/** 按文件头魔数识别真实图片类型（只做识别，不改写文件名） */
function sniffMime(buf) {
  const b = buf || Buffer.alloc(0)
  if (b.length < 12) return ''
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png'
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'image/gif'
  if (b.slice(0, 4).toString('ascii') === 'RIFF' && b.slice(8, 12).toString('ascii') === 'WEBP') return 'image/webp'
  return ''
}

/**
 * 本地预筛（在浪费一次上传之前把能本地判掉的全判掉）。
 * 返回 { ok, fileName, contentType, md5, sha1, size } 或抛错。
 */
function inspectImage(input) {
  const o = input || {}
  // 桌面端文件选择给的是 data URL（data:image/png;base64,…）：直接按 base64 解码会
  // 把前缀当数据、解出 0 字节并报「内容为空」——这里统一剥掉前缀再解码。
  let raw = String(o.base64 || '')
  const dm = raw.match(/^data:([^;,]+)?;base64,/)
  if (dm) raw = raw.slice(dm[0].length)
  const buf = Buffer.isBuffer(o.buffer) ? o.buffer : Buffer.from(raw, 'base64')
  if (!buf.length) throw new Error('图片内容为空（请提供二进制或 base64）')
  if (buf.length > IMAGE_MAX_BYTES) {
    throw new Error('图片超过大小上限：' + (buf.length / 1024 / 1024).toFixed(2) + 'MB > 10MB')
  }
  const sniffed = sniffMime(buf)
  if (!sniffed) throw new Error('文件内容不是合法图片（仅支持 png / jpeg / gif / webp）')
  let fileName = String(o.fileName || '').trim()
  if (!fileName) fileName = 'image.' + MIME_TO_EXT[sniffed]
  const ext = extOf(fileName)
  const declared = EXT_TO_MIME[ext] || ''
  if (!declared) throw new Error('文件名扩展名不受支持：' + (ext ? '.' + ext : '(无扩展名)') + '（仅 png/jpeg/gif/webp）')
  // 官方「文件名与 Content-Type 扩展名需一致」：这里以真实内容为准纠正 MIME，
  // 但**不改文件名**——扩展名与内容不符时直接拒绝，让调用方先去改对，
  // 而不是偷偷改个名字上传（服务端 complete 之后发送时才炸，更难查）。
  if (declared !== sniffed) {
    throw new Error('文件扩展名与内容不符：.' + ext + ' 声明的类型是 ' + declared
      + '，但内容是 ' + sniffed + '（官方要求两者一致）')
  }
  const mime = String(o.contentType || sniffed)
  if (MIME_TO_EXT[mime] !== MIME_TO_EXT[sniffed] && mime !== sniffed) {
    throw new Error('Content-Type 与图片内容不符：声明 ' + mime + '，实际 ' + sniffed)
  }
  return {
    ok: true,
    fileName,
    contentType: sniffed,
    size: buf.length,
    md5: crypto.createHash('md5').update(buf).digest('hex'),
    sha1: crypto.createHash('sha1').update(buf).digest('hex'),
    buffer: buf
  }
}

async function callJson(method, path, body) {
  if (typeof qq.isMock === 'function' && qq.isMock()) {
    const e = new Error('当前机器人没有真实 AppSecret（MOCK 模式），素材库不会真正上传，也不返回可用的 qqbot-media 链接')
    e.mock = true
    throw e
  }
  const headers = {
    'Content-Type': 'application/json',
    Authorization: 'QQBot ' + (await qq.getAppToken()),
    'X-Union-Appid': qq.currentCred().appId
  }
  const init = { method, headers }
  if (body !== undefined) init.body = JSON.stringify(body)
  const r = await qq.apiFetch(path, init)
  const j = await r.json().catch(() => ({}))
  const code = j.code || j.err_code
  const codeStr = code ? String(code) : ''
  if (!r.ok || (code && codeStr !== '0')) {
    const err = new Error('素材库请求失败：' + hintOf(codeStr, j.message || j.err_msg || ('HTTP ' + r.status))
      + (codeStr ? '（code ' + codeStr + '）' : '') + ' · HTTP ' + r.status)
    err.code = codeStr
    err.httpStatus = r.status
    throw err
  }
  return j
}

/** 第 1 步：申请上传，拿预签名 URL */
async function prepare(input) {
  const o = input || {}
  const fileName = String(o.fileName || '').trim()
  const size = Number(o.fileSize) || 0
  const contentType = String(o.contentType || '').trim()
  const md5 = String(o.md5 || '').trim().toLowerCase()
  const sha1 = String(o.sha1 || '').trim().toLowerCase()
  if (!fileName) throw new Error('缺少 file_name')
  if (!size || size > IMAGE_MAX_BYTES) throw new Error('file_size 必须大于 0 且不超过 10MB')
  if (!MIME_TO_EXT[contentType]) throw new Error('content_type 仅支持 image/png、image/jpeg、image/gif、image/webp')
  if (!/^[0-9a-f]{32}$/.test(md5)) throw new Error('md5 必须是 32 位十六进制')
  if (!/^[0-9a-f]{40}$/.test(sha1)) throw new Error('sha1 必须是 40 位十六进制')
  const j = await callJson('POST', '/v2/media-images/prepare', {
    file_name: fileName, file_size: size, content_type: contentType, md5, sha1
  })
  const uploadId = String(j.upload_id || '')
  const presignedUrl = String(j.presigned_url || '')
  if (!uploadId || !presignedUrl) throw new Error('preview 响应缺少 upload_id / presigned_url')
  return {
    uploadId,
    presignedUrl,
    expiresIn: Number(j.expires_in) || 0
  }
}

/** 第 2 步：PUT 直传二进制到预签名 URL（COS，不是 openapi 域名） */
async function putBinary(presignedUrl, buffer, contentType) {
  const url = String(presignedUrl || '')
  if (!/^https:\/\//i.test(url)) throw new Error('预签名上传地址不是 https，拒绝直传')
  const r = await fetch(url, {
    method: 'PUT',
    headers: { 'Content-Type': String(contentType || 'application/octet-stream') },
    body: buffer
  })
  if (!r.ok) {
    // 403 的典型原因：PUT 的 Content-Type 与 prepare 声明的 content_type 不一致
    throw new Error('直传图片失败：HTTP ' + r.status
      + (r.status === 403 ? '（通常是 Content-Type 与 prepare 声明不一致）' : ''))
  }
  // COS 回包 ETag 就是文件 MD5（带引号），complete 要它
  const etag = String(r.headers.get('etag') || '').replace(/"/g, '').toLowerCase()
  return { etag }
}

/** 第 3 步：完成上传，拿 image_id 与 qqbot-media 引用 */
async function complete(uploadId, md5) {
  const up = String(uploadId || '')
  const m = String(md5 || '').trim().toLowerCase()
  if (!up) throw new Error('缺少 upload_id')
  if (!/^[0-9a-f]{32}$/.test(m)) throw new Error('md5 必须是 32 位十六进制（COS 返回的 ETag）')
  const j = await callJson('POST', '/v2/media-images/complete', { upload_id: up, md5: m })
  const imageId = String(j.image_id || '')
  const url = String(j.url || '')
  if (!imageId || !url) throw new Error('complete 响应缺少 image_id / url')
  if (!/^qqbot-media:\/\/image\/v1\//.test(url)) {
    throw new Error('平台返回的引用格式异常（期望 qqbot-media://image/v1/…）：' + url.slice(0, 60))
  }
  return {
    imageId,
    url,
    ttl: Number(j.ttl) || TTL_FALLBACK,
    // 官方明确：preview_url 是短时效外链，只供预览自查，禁止持久化
    previewUrl: String(j.preview_url || '')
  }
}

/** 一条龙：本地预筛 → prepare → PUT → complete */
async function uploadImage(input) {
  const info = inspectImage(input)
  const pre = await prepare({
    fileName: info.fileName, fileSize: info.size, contentType: info.contentType, md5: info.md5, sha1: info.sha1
  })
  const put = await putBinary(pre.presignedUrl, info.buffer, info.contentType)
  // 官方以 complete 时与 COS 实际 ETag 比对为准；拿不到 ETag 时回退本地 md5（同源计算结果应当一致）
  const md5 = put.etag || info.md5
  const done = await complete(pre.uploadId, md5)
  return {
    ok: true,
    fileName: info.fileName,
    contentType: info.contentType,
    size: info.size,
    imageId: done.imageId,
    url: done.url,
    ttl: done.ttl,
    previewUrl: done.previewUrl
  }
}

/** 查询当前机器人的有效图片（分页） */
async function listImages(cursor) {
  const c = String(cursor || '')
  const path = '/v2/media-images' + (c ? '?cursor=' + encodeURIComponent(c) : '')
  const j = await callJson('GET', path)
  const images = (Array.isArray(j.images) ? j.images : []).map(x => ({
    imageId: String(x.image_id || ''),
    url: String(x.url || ''),
    fileName: String(x.file_name || ''),
    previewUrl: String(x.preview_url || ''),
    createdAt: Number(x.created_at) || 0,
    expiresAt: Number(x.expires_at) || 0
  })).filter(x => x.imageId && x.url)
  return {
    images,
    nextCursor: String(j.next_cursor || ''),
    total: Number(j.total) || images.length,
    limit: ASSET_LIMIT
  }
}

/** 删除图片，释放配额（已发送消息不受影响，平台发送时已转存副本） */
async function removeImage(imageId) {
  const id = String(imageId || '').trim()
  if (!id) throw new Error('缺少 image_id')
  await callJson('DELETE', '/v2/media-images/' + encodeURIComponent(id) + '/delete')
  return { ok: true, imageId: id }
}

/** Markdown 里引用素材的语法（宽高可选，与公网图片语法一致） */
function markdownRef(url, alt, width, height) {
  const u = String(url || '').trim()
  if (!/^qqbot-media:\/\/image\/v1\//.test(u)) throw new Error('不是合法的 qqbot-media 图片引用')
  const a = String(alt || '图片').replace(/[\[\]]/g, '')
  const w = Number(width) > 0 ? ' #' + Math.round(Number(width)) + 'px' : ''
  const h = Number(height) > 0 ? ' #' + Math.round(Number(height)) + 'px' : ''
  return '![' + a + w + h + '](' + u + ')'
}

module.exports = {
  IMAGE_MAX_BYTES, ASSET_LIMIT, TTL_FALLBACK,
  EXT_TO_MIME, MIME_TO_EXT, ERR_HINT,
  extOf, sniffMime, inspectImage, hintOf,
  prepare, putBinary, complete, uploadImage, listImages, removeImage, markdownRef
}
