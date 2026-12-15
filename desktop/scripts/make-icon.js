// 生成 desktop/assets/icon.ico（256×256，PNG 内嵌）与 icon.png。
// 为什么自己写：项目没有图标源文件，electron-builder 的 win.icon 指向缺失文件会打包失败；
// 用纯 Node（zlib + 手写 PNG/ICO 头）生成，不引入 sharp/canvas 之类重依赖，任何机器可复现。
// 用法：node scripts/make-icon.js
const fs = require('fs')
const path = require('path')
const zlib = require('zlib')

const SIZE = 256
const SS = 4 // 超采样倍数，用于边缘抗锯齿
const W = SIZE * SS

/* ---------- CRC32 / PNG ---------- */
const CRC_TABLE = (() => {
  const t = new Int32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c
  }
  return t
})()
function crc32(buf) {
  let c = -1
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ -1) >>> 0
}
function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body), 0)
  return Buffer.concat([len, body, crc])
}
function encodePNG(width, height, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0
  const raw = Buffer.alloc((width * 4 + 1) * height)
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0 // filter: none
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4)
  }
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))])
}

/* ---------- 绘制：深色圆角底 + 五瓣花 ---------- */
const BG = [0x0f, 0x0f, 0x23]
const PETAL = [0x34, 0xd3, 0x99]
const CENTER = [0xfb, 0xbf, 0x24]

function insideRoundedRect(x, y, w, h, r) {
  const rx = Math.min(Math.max(x, r), w - r)
  const ry = Math.min(Math.max(y, r), h - r)
  const dx = x - rx
  const dy = y - ry
  return dx * dx + dy * dy <= r * r
}

const buf = Buffer.alloc(W * W * 4)
const cx = W / 2
const cy = W / 2
const R_CENTER = W * 0.135
const R_PETAL = W * 0.40
const RADIUS_CORNER = W * 0.235

let petalPixels = 0
for (let y = 0; y < W; y++) {
  for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4
    if (!insideRoundedRect(x, y, W, W, RADIUS_CORNER)) { buf[i + 3] = 0; continue }
    let col = BG
    const dx = x - cx
    const dy = y - cy
    const d = Math.sqrt(dx * dx + dy * dy)
    const th = Math.atan2(dy, dx)
    // 五瓣轮廓：半径随角度起伏，|cos(2.5θ)| 产生 5 个瓣
    const rp = R_PETAL * (0.58 + 0.42 * Math.abs(Math.cos(2.5 * th)))
    if (d <= rp) { col = PETAL; petalPixels++ }
    if (d <= R_CENTER) col = CENTER
    buf[i] = col[0]
    buf[i + 1] = col[1]
    buf[i + 2] = col[2]
    buf[i + 3] = 255
  }
}

// 降采样（按 alpha 加权，避免透明边缘发黑）
const out = Buffer.alloc(SIZE * SIZE * 4)
for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    let sa = 0, sr = 0, sg = 0, sb = 0
    for (let sy = 0; sy < SS; sy++) {
      for (let sx = 0; sx < SS; sx++) {
        const j = ((y * SS + sy) * W + (x * SS + sx)) * 4
        const a = buf[j + 3]
        sa += a; sr += buf[j] * a; sg += buf[j + 1] * a; sb += buf[j + 2] * a
      }
    }
    const k = (y * SIZE + x) * 4
    if (sa === 0) { out[k + 3] = 0; continue }
    out[k] = Math.round(sr / sa)
    out[k + 1] = Math.round(sg / sa)
    out[k + 2] = Math.round(sb / sa)
    out[k + 3] = Math.round(sa / (SS * SS))
  }
}

/* ---------- ICO 封装 ---------- */
const png = encodePNG(SIZE, SIZE, out)
const header = Buffer.alloc(6)
header.writeUInt16LE(0, 0)
header.writeUInt16LE(1, 2)
header.writeUInt16LE(1, 4)
const entry = Buffer.alloc(16)
entry[0] = 0 // 0 表示 256
entry[1] = 0
entry[2] = 0
entry[3] = 0
entry.writeUInt16LE(1, 4)  // planes
entry.writeUInt16LE(32, 6) // bpp
entry.writeUInt32LE(png.length, 8)
entry.writeUInt32LE(22, 12)
const ico = Buffer.concat([header, entry, png])

const assetsDir = path.join(__dirname, '..', 'assets')
fs.mkdirSync(assetsDir, { recursive: true })
const icoPath = path.join(assetsDir, 'icon.ico')
const pngPath = path.join(assetsDir, 'icon.png')
fs.writeFileSync(icoPath, ico)
fs.writeFileSync(pngPath, png)

/* ---------- 自证：回读文件头，断言尺寸与类型 ---------- */
const back = fs.readFileSync(icoPath)
const okType = back.readUInt16LE(2) === 1 && back.readUInt16LE(4) === 1
const w = back[6] === 0 ? 256 : back[6]
const h = back[7] === 0 ? 256 : back[7]
const pngSig = back.slice(22, 30).toString('hex') === '89504e470d0a1a0a'
if (!okType || !pngSig || w !== 256 || h !== 256) {
  console.error('[FAIL] icon.ico 校验失败', { okType, pngSig, w, h })
  process.exit(1)
}
if (petalPixels === 0) {
  console.error('[FAIL] 花瓣像素为 0，绘制逻辑没生效（禁止全绿假象）')
  process.exit(1)
}
console.log('[PASS] icon.ico', `${back.length} bytes`, `${w}x${h}`, 'petalPixels=' + petalPixels)
console.log('[PASS] icon.png', `${png.length} bytes`)
