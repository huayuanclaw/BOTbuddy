// 头像本地存储：把编辑资料页选中的图片落到服务端持久目录，并回一个可被桌面端加载的 URL。
// 设计边界：
//   - 只接受 PNG/JPEG/WebP/GIF 的 data URL；SVG / 其他格式一律拒绝。
//   - 文件落在 .data/avatars（与本地数据库持久化同目录），文件名用 uid 哈希 + 随机串，
//     既不能目录穿越，也不会把用户 ID 明文暴露在 URL 里。
//   - GET /avatars/:file 由 server/src/index.js 静态托管；写操作仍只走 action 鉴权。
//   - 旧头像若也是本模块生成的文件，更新成功后顺手删除，避免长期堆积。
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const MAX_AVATAR_BYTES = 2 * 1024 * 1024
const MAX_DATA_URL_CHARS = Math.ceil(MAX_AVATAR_BYTES * 4 / 3) + 64

const TYPES = {
  'image/png': {
    ext: 'png',
    magic: b => b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 &&
      b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a
  },
  'image/jpeg': {
    ext: 'jpg',
    magic: b => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff
  },
  'image/webp': {
    ext: 'webp',
    magic: b => b.length >= 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP'
  },
  'image/gif': {
    ext: 'gif',
    magic: b => b.length >= 6 && /^GIF8[79]a$/.test(b.toString('ascii', 0, 6))
  }
}

function avatarDir() {
  const base = process.env.BOTBUDDY_PERSIST_DIR || path.join(__dirname, '..', '.data')
  return path.join(base, 'avatars')
}

function hashUid(uid) {
  return crypto.createHash('sha256').update(String(uid || '')).digest('hex').slice(0, 16)
}

function parseDataUrl(value) {
  const raw = String(value || '').trim()
  if (!raw || raw.length > MAX_DATA_URL_CHARS) return { ok: false, error: '图片过大或数据无效，请选择 2MB 以内的 PNG/JPG/WebP/GIF' }
  const m = /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i.exec(raw)
  if (!m) return { ok: false, error: '仅支持 PNG / JPG / WebP / GIF 图片' }
  const mime = String(m[1]).toLowerCase() === 'image/jpg' ? 'image/jpeg' : String(m[1]).toLowerCase()
  const type = TYPES[mime]
  if (!type) return { ok: false, error: '不支持的图片格式' }
  const base64 = String(m[2]).replace(/\s+/g, '')
  if (!base64 || base64.length % 4 !== 0) return { ok: false, error: '图片数据不完整，请重新选择' }
  let buf
  try { buf = Buffer.from(base64, 'base64') } catch (e) { return { ok: false, error: '图片数据无法解析' } }
  if (!buf || !buf.length || buf.length > MAX_AVATAR_BYTES) return { ok: false, error: '图片需小于 2MB，请压缩后重试' }
  if (!type.magic(buf)) return { ok: false, error: '图片内容与格式不符，请换一张图片' }
  return { ok: true, buf, ext: type.ext, mime, bytes: buf.length }
}

function saveAvatar(uid, parsed) {
  try {
    const dir = avatarDir()
    fs.mkdirSync(dir, { recursive: true })
    const filename = hashUid(uid) + '-' + crypto.randomBytes(12).toString('hex') + '.' + parsed.ext
    fs.writeFileSync(path.join(dir, filename), parsed.buf, { mode: 0o600 })
    return { ok: true, filename, bytes: parsed.bytes }
  } catch (e) {
    return { ok: false, error: '头像写入失败：' + String((e && e.message) || e) }
  }
}

function avatarNameFromUrl(url) {
  const m = String(url || '').match(/(?:^|\/avatars\/)([a-f0-9]{16}-[a-f0-9]{24}\.(?:png|jpg|webp|gif))(?:\?|$)/i)
  return m ? m[1] : ''
}

function isOwnAvatarUrl(uid, url) {
  const name = avatarNameFromUrl(url)
  return !!name && name.indexOf(hashUid(uid) + '-') === 0
}

function removeAvatar(uid, url) {
  if (!isOwnAvatarUrl(uid, url)) return false
  const name = avatarNameFromUrl(url)
  if (!/^[a-f0-9]{16}-[a-f0-9]{24}\.(?:png|jpg|webp|gif)$/i.test(name)) return false
  try { fs.unlinkSync(path.join(avatarDir(), name)); return true } catch (e) { return false }
}

function avatarUrl(req, filename) {
  const name = path.basename(String(filename || ''))
  if (!/^[a-f0-9]{16}-[a-f0-9]{24}\.(?:png|jpg|webp|gif)$/i.test(name)) return ''
  const host = req && typeof req.get === 'function' ? String(req.get('host') || '') : ''
  if (!host || !/^[A-Za-z0-9.:-]+$/.test(host)) return '/avatars/' + name
  let proto = req && typeof req.get === 'function' ? String(req.get('x-forwarded-proto') || '') : ''
  proto = proto.split(',')[0].trim()
  if (proto !== 'http' && proto !== 'https') proto = (req && req.protocol === 'https') ? 'https' : 'http'
  return proto + '://' + host + '/avatars/' + name
}

module.exports = {
  MAX_AVATAR_BYTES,
  avatarDir,
  hashUid,
  parseDataUrl,
  saveAvatar,
  avatarNameFromUrl,
  isOwnAvatarUrl,
  removeAvatar,
  avatarUrl
}
