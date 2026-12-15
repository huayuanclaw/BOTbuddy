// 5 段标准 cron 匹配器（分 时 日 月 周），供调度器判定「这一分钟该不该跑」。
//
// 为什么自己写而不用 node-cron 的判定：
//   node-cron 的 schedule() 是「注册 + 自行计时」，它不暴露「这个表达式在第 T 分钟是否命中」。
//   而定时侧需要「扫全表 + 逐条用记录自己的 cron 判定」——记录是数据，不是注册项。
//   所以：node-cron 只负责「每分钟叫我一次」（tick），命中判定由本模块完成，两者职责分开。
//
// 支持：* ? a,b a-b a-b/n */n （与 keyword.js 的 validCron 白名单 /^[\d*?,\/-]+$/ 对齐）
// 🚨 语义坑（必须按 Vixie cron，不能自己发明）：
//   「日」与「周」**同时受限**时是 **OR**，不是 AND。
//   例：`0 9 1 * 1` = 「每月 1 号」**或**「每周一」的 9 点，不是「1 号且是周一」。
//   若按 AND 实现，所有「每月 1 号 + 每周一」类表达式都会大面积漏跑（还很难发现）。

const FIELDS = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'dom', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12 },
  { name: 'dow', min: 0, max: 7 }, // 0 与 7 都是周日
]

// 解析单个字段 → Set；返回 { any: boolean, set: Set }
// any=true 表示「该字段未受限」（* 或 ?），用于 dom/dow 的 OR 语义判定。
function parseField(expr, spec) {
  const raw = String(expr == null ? '' : expr).trim()
  if (!raw) throw new Error(spec.name + ' 字段为空')
  if (raw === '*' || raw === '?') return { any: true, set: null }

  const set = new Set()
  for (const part of raw.split(',')) {
    const seg = part.trim()
    if (!seg) throw new Error(spec.name + ' 字段含空项：' + raw)
    let m = seg.match(/^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/)
    if (!m) throw new Error(spec.name + ' 字段无法解析：' + seg)

    const hasRange = m[2] !== undefined
    const hasStep = m[3] !== undefined
    let lo, hi
    if (m[1] === '*') {
      if (!hasStep) { // 单独一个 * 已经在上方返回，这里只可能是 * 混在列表里
        for (let v = spec.min; v <= spec.max; v++) set.add(v)
        continue
      }
      lo = spec.min; hi = spec.max
    } else {
      lo = Number(m[1])
      hi = hasRange ? Number(m[2]) : (hasStep ? spec.max : lo)
    }
    if (lo > hi) throw new Error(spec.name + ' 字段范围倒置：' + seg)
    const step = hasStep ? Number(m[3]) : 1
    if (!step || step < 1) throw new Error(spec.name + ' 字段步长非法：' + seg)
    for (let v = lo; v <= hi; v += step) {
      // dow 的 7 归一化成 0（周日），避免「set 里同时存在 0 和 7」
      set.add(spec.name === 'dow' && v === 7 ? 0 : v)
    }
  }
  // 越界值一律判非法（宁可启动时报错，也不要「静默永不命中」的死订阅）
  for (const v of set) {
    if (v < spec.min || v > spec.max) throw new Error(spec.name + ' 字段越界：' + v)
  }
  return { any: false, set: set }
}

// 语法校验：只判能不能解析，不判时间点
function validateCron(expr) {
  const parts = String(expr == null ? '' : expr).trim().split(/\s+/)
  if (parts.length !== 5) return { ok: false, error: '需要 5 段（分 时 日 月 周），当前 ' + parts.length + ' 段' }
  try {
    parts.forEach((p, i) => parseField(p, FIELDS[i]))
    return { ok: true, error: '' }
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) }
  }
}

// 预解析缓存：每分钟要判几十上百条记录，重复解析同一表达式是纯浪费
const CACHE = new Map()
const CACHE_MAX = 500
function compiled(expr) {
  const key = String(expr == null ? '' : expr).trim()
  if (CACHE.has(key)) return CACHE.get(key)
  const parts = key.split(/\s+/)
  if (parts.length !== 5) throw new Error('cron 需要 5 段：' + key)
  const fields = parts.map((p, i) => parseField(p, FIELDS[i]))
  const c = { minute: fields[0], hour: fields[1], dom: fields[2], month: fields[3], dow: fields[4] }
  if (CACHE.size >= CACHE_MAX) CACHE.clear() // 记录数有界，整表清空比 LRU 简单且够用
  CACHE.set(key, c)
  return c
}

function hit(f, v) { return f.any || f.set.has(v) }

// 判定某一时刻是否命中（传入的 Date 必须已经是「目标时区的墙上时间」的字段来源）
// 简便用法：cronMatches(cron, bjPartsOf(now))
function cronMatches(expr, parts) {
  let c
  try { c = compiled(expr) } catch (e) { return false } // 坏表达式 ⇒ 判不命中，绝不抛出打断整轮扫描
  const p = parts || {}
  if (!hit(c.minute, Number(p.minute))) return false
  if (!hit(c.hour, Number(p.hour))) return false
  if (!hit(c.month, Number(p.month))) return false
  const domOk = hit(c.dom, Number(p.dom))
  const dowOk = hit(c.dow, Number(p.dow))
  // 🚨 Vixie 语义：日与周都受限 ⇒ OR；否则 AND
  if (!c.dom.any && !c.dow.any) return domOk || dowOk
  return domOk && dowOk
}

// 北京时间墙上字段（与工程内铁律一致：+8h 后取 UTC 字段，绝不用本地时区）
function bjPartsOf(ms) {
  const d = new Date((ms == null ? Date.now() : ms) + 8 * 3600 * 1000)
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    dom: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    dow: d.getUTCDay(),
  }
}

// 计划键：同一分钟只跑一次（用于记录级去重，也是「计划时刻」而非「当前分钟」的判定凭据）
function planKeyOf(ms) {
  const p = bjPartsOf(ms)
  return p.year + '-' + String(p.month).padStart(2, '0') + '-' + String(p.dom).padStart(2, '0') +
    ' ' + String(p.hour).padStart(2, '0') + ':' + String(p.minute).padStart(2, '0')
}

// 「下一次会跑在什么时候」——给配置页做「预计下次推送」提示（最多向后找 366 天）
function nextRunOf(expr, fromMs) {
  const start = Math.floor((fromMs == null ? Date.now() : fromMs) / 60000) * 60000
  for (let i = 1; i <= 366 * 24 * 60; i++) {
    const t = start + i * 60000
    if (cronMatches(expr, bjPartsOf(t))) return t
  }
  return 0
}

module.exports = { validateCron, cronMatches, bjPartsOf, planKeyOf, nextRunOf, parseField }
