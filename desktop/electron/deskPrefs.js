'use strict'
// 桌面增强功能偏好（开机自启 / 信息浮窗 / 气泡悬浮球）的唯一真源。
// ---------------------------------------------------------------------------
// 设计铁律：
//   ① fail-closed：文件缺失 / 损坏 / 字段非法一律回默认（全关），绝不"猜一个开"。
//   ② 纯函数优先：normalizePrefs / clampPos 不碰 fs，守卫可在裸 Node 真跑 + 变异翻红。
//   ③ 可注入 fs/path：load/save 接收依赖，测试用内存桩，不写真实 userData。
//   ④ 只存偏好，不存凭据 / token；位置是屏幕坐标数字，无注入面。

const PREFS_FILE = 'desk-features.json'

// 默认全关：新用户/首次运行不会被突然弹出的悬浮球打扰。
const DEFAULT_PREFS = Object.freeze({
  autoStart: false,
  floatWindow: false,
  bubble: false,
  bubblePos: null,          // { x, y } | null；null = 由主进程放默认位置
  bubbleExpanded: false
})

const BOOL_KEYS = ['autoStart', 'floatWindow', 'bubble', 'bubbleExpanded']

function isFiniteNum(x) { return typeof x === 'number' && isFinite(x) }

/** 把任意来源的对象归一化为合法偏好；非法字段一律回默认，不抛异常。 */
function normalizePrefs(raw) {
  const src = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {}
  const out = {}
  for (const k of BOOL_KEYS) out[k] = src[k] === true
  const p = src.bubblePos
  if (p && typeof p === 'object' && !Array.isArray(p) && isFiniteNum(p.x) && isFiniteNum(p.y)) {
    out.bubblePos = { x: Math.round(p.x), y: Math.round(p.y) }
  } else {
    out.bubblePos = null
  }
  return out
}

/** 把 (x,y) 钳制在工作区内，避免悬浮球被拖到屏幕外再也找不回来。 */
function clampPos(pos, workArea) {
  const wa = workArea && typeof workArea === 'object' ? workArea : {}
  const x0 = isFiniteNum(wa.x) ? wa.x : 0
  const y0 = isFiniteNum(wa.y) ? wa.y : 0
  const x1 = isFiniteNum(wa.width) ? x0 + wa.width : 1920
  const y1 = isFiniteNum(wa.height) ? y0 + wa.height : 1080
  // 窗口尺寸上界：球态 72、展开态 320×420；预留足够边距，宁可往里收不可露出去。
  const w = isFiniteNum(pos && pos.w) ? Math.max(48, Math.min(360, pos.w)) : 72
  const h = isFiniteNum(pos && pos.h) ? Math.max(48, Math.min(460, pos.h)) : 72
  let x = isFiniteNum(pos && pos.x) ? pos.x : x1 - w - 24
  let y = isFiniteNum(pos && pos.y) ? pos.y : y1 - h - 24
  x = Math.max(x0, Math.min(x1 - w, x))
  y = Math.max(y0, Math.min(y1 - h, y))
  return { x: Math.round(x), y: Math.round(y) }
}

/** 读偏好：文件不存在/解析失败/字段非法 → 默认全关，并给出 reason 供界面提示。 */
function loadPrefs(file, fs, path) {
  const reason = ''
  try {
    if (!fs.existsSync(file)) return { ok: true, data: Object.assign({}, DEFAULT_PREFS), reason: '' }
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, data: Object.assign({}, DEFAULT_PREFS), reason: '配置文件格式异常，已按默认关闭处理' }
    }
    return { ok: true, data: normalizePrefs(raw), reason }
  } catch (e) {
    return {
      ok: false,
      data: Object.assign({}, DEFAULT_PREFS),
      reason: '读取桌面偏好失败，已按默认关闭处理：' + String((e && e.message) || e)
    }
  }
}

/** 写偏好：先原子写临时文件再 rename，避免写入中途断电留下半个 JSON。 */
function savePrefs(file, data, fs, path) {
  try {
    const dir = path.dirname(file)
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
    const tmp = file + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(normalizePrefs(data), null, 2), 'utf8')
    fs.renameSync(tmp, file)
    return { ok: true, data: normalizePrefs(data), reason: '' }
  } catch (e) {
    return { ok: false, reason: String((e && e.message) || e) }
  }
}

module.exports = {
  PREFS_FILE, DEFAULT_PREFS, BOOL_KEYS,
  normalizePrefs, clampPos, loadPrefs, savePrefs
}
