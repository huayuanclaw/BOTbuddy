// 按钮键盘结构转换与校验（桌面端「按钮配置及点击响应」引擎层 · 纯函数）
// 输入形态：简写数组 [[{ label, data, enter? }]] / QQ 官方结构 { content: { rows: [{ buttons: [...] }] } } / null
// QQ 官方内联键盘硬限制：最多 5 行、每行最多 3 个按钮，超出必须截断，否则服务端静默丢弃。
const MAX_ROWS = 5
const MAX_PER_ROW = 3

const UNSUPPORT_TIPS = '请更新QQ版本以使用此功能'

// 截断记录：只留内存（不写库），便于排查「配了却显示不全」
const truncations = []
function recordTruncation(reason, detail) {
  const rec = { reason: reason, detail: detail || '', at: new Date().toISOString() }
  truncations.push(rec)
  if (truncations.length > 200) truncations.shift()
  console.warn('[keyboard] ' + reason + (detail ? '：' + detail : ''))
}
function getTruncations() { return truncations.slice() }

// ── 行 / 按钮提取（不做截断，供 validate 检查原始结构）──
function rowsOf(keyboard) {
  if (!keyboard) return []
  if (Array.isArray(keyboard)) return keyboard
  if (keyboard.content && Array.isArray(keyboard.content.rows)) return keyboard.content.rows
  if (Array.isArray(keyboard.rows)) return keyboard.rows
  return []
}
function buttonsOf(row) {
  if (Array.isArray(row)) return row
  if (row && Array.isArray(row.buttons)) return row.buttons
  return []
}

// ── 单个按钮：简写 → 官方 ──
function labelOf(b) {
  if (!b || typeof b !== 'object') return ''
  if (b.label != null) return String(b.label)
  if (b.name != null) return String(b.name)
  if (b.render_data && b.render_data.label != null) return String(b.render_data.label)
  return ''
}
function dataOf(b) {
  if (!b || typeof b !== 'object') return ''
  if (b.data != null) return String(b.data)
  if (b.send_message != null) return String(b.send_message)
  if (b.command != null) return String(b.command)
  if (b.url != null) return String(b.url)
  if (b.action && b.action.data != null) return String(b.action.data)
  return ''
}
function isOfficialButton(b) {
  return !!(b && typeof b === 'object' && (b.render_data || b.action))
}

// ── 官方结构规范化：补 id / permission / enter（QQ 客户端硬要求）──
// 事故（主人 2026-11-17 截图）：点歌卡「🎵 点歌」点下去不触发，只把「点歌」填进输入框。
// 根因：songCard / petCard 直接手搓官方结构，按钮**没有 id**（官方文档里 id 是必填，
//   同一 keyboard 内唯一），action 也缺 permission / enter。缺 id 的指令按钮在客户端
//   失去「点击即发送」语义 ⇒ 降级成「填入输入框」。凡经过简写数组（toOfficialButton）
//   或 groupItemCards / replyCatalog 的按钮都自带 id，所以只有这两张卡中招。
// 处理：发送前统一补齐，不改行数 / 每行个数（那会动到别人调好的版式），纯补字段。
let _NORM_SEQ = 0
function uniqueId(base, seen) {
  let id = base, i = 2
  while (seen[id]) { id = base + '_' + i; i += 1 }
  seen[id] = true
  return id
}
function fixButton(b, r, c, seen) {
  const src = (b && typeof b === 'object') ? b : { render_data: { label: String(b == null ? '' : b) }, action: { type: 2, data: '' } }
  const out = Object.assign({}, src)
  const rawId = src.id != null && String(src.id) !== '' ? String(src.id) : ''
  out.id = uniqueId(rawId || ('btn_r' + r + 'c' + c), seen)
  const rd = src.render_data || {}
  const label = rd.label != null ? String(rd.label) : labelOf(src)
  out.render_data = {
    label: label,
    visited_label: rd.visited_label != null ? String(rd.visited_label) : label,
    style: rd.style != null ? rd.style : 1
  }
  const act = (src.action && typeof src.action === 'object') ? src.action : {}
  const type = act.type != null ? Number(act.type) : 2
  const action = Object.assign({}, act)
  action.type = type
  if (!action.permission || typeof action.permission !== 'object') action.permission = { type: 2 }
  if (action.data == null) action.data = dataOf(src)
  if (!action.unsupport_tips) action.unsupport_tips = UNSUPPORT_TIPS
  if (type === 2) {
    // 缺省即 true：点一下直接发送 data；只有显式 false 才保留「只填输入框」（补参数类按钮）
    action.enter = act.enter !== false
    if (typeof action.reply !== 'boolean') action.reply = false
  } else {
    // type:0 跳转按钮带 enter 会让 QQ 客户端解析异常、跳转失败（cloudfunctions 侧已验证过的坑）
    delete action.enter
    delete action.reply
  }
  out.action = action
  return out
}
// 幂等：已经规范过的结构再过一次不会变（id 已存在则原样保留位置）
function normalizeOfficial(kb) {
  const rows = rowsOf(kb)
  if (!rows.length) return kb
  _NORM_SEQ += 1
  const seen = Object.create(null)
  const outRows = rows.map(function (row, r) {
    const bs = buttonsOf(row)
    return { buttons: bs.map(function (b, c) { return fixButton(b, r, c, seen) }) }
  })
  if (rows.length > MAX_ROWS || outRows.some(function (x) { return x.buttons.length > MAX_PER_ROW })) {
    recordTruncation('官方结构按钮超限（未自动裁剪，请检查调用方）', rows.length + ' 行 / 最多 ' + outRows.reduce(function (m, x) { return Math.max(m, x.buttons.length) }, 0) + ' 个')
  }
  return { content: { rows: outRows } }
}

function toOfficialButton(b, r, c) {
  // 已是官方按钮：补齐缺失 id 后原样透传
  if (isOfficialButton(b)) {
    if (b.id) return b
    return Object.assign({}, b, { id: 'btn_r' + r + 'c' + c })
  }
  const label = labelOf(b)
  const data = dataOf(b)
  return {
    id: (b && b.id) || ('btn_r' + r + 'c' + c),
    render_data: {
      label: label,
      visited_label: (b && b.visited_label != null) ? String(b.visited_label) : label,
      style: (b && b.style != null) ? b.style : 1
    },
    action: {
      type: 2,
      permission: { type: 2 },
      unsupport_tips: UNSUPPORT_TIPS,
      data: data,
      enter: b ? b.enter !== false : true,
      reply: false
    }
  }
}

// ── 简写行数组 → 官方结构（含 5 行 × 每行 3 个截断）──
function rowsToOfficial(rows) {
  let src = Array.isArray(rows) ? rows : []
  // 容错：扁平按钮数组 [{label,data}]（误把「按钮」当「行」传入）会被逐行处理成空行，
  // 最终 QQ 完全不显示按钮。这里自动识别并折成「每行 ≤3 个」的合法行数组，
  // 避免静默失效。判据：每个元素都是「非数组、且不含 .buttons 字段」的对象（即按钮本身）。
  const isFlatButtons = src.length > 0 && src.every(function (x) {
    return x && typeof x === 'object' && !Array.isArray(x) && !Array.isArray(x.buttons)
  })
  if (isFlatButtons) {
    const chunked = []
    for (let i = 0; i < src.length; i += MAX_PER_ROW) chunked.push(src.slice(i, i + MAX_PER_ROW))
    src = chunked
  }
  const keptRows = src.slice(0, MAX_ROWS)
  if (src.length > MAX_ROWS) {
    recordTruncation('键盘行数超过 ' + MAX_ROWS + ' 行，已截断', '原始 ' + src.length + ' 行')
  }
  const out = []
  for (let r = 0; r < keptRows.length; r++) {
    const bs = buttonsOf(keptRows[r])
    const kept = bs.slice(0, MAX_PER_ROW)
    if (bs.length > MAX_PER_ROW) {
      recordTruncation('第 ' + (r + 1) + ' 行按钮数超过 ' + MAX_PER_ROW + ' 个，已截断', '原始 ' + bs.length + ' 个')
    }
    out.push({ buttons: kept.map(function (b, c) { return toOfficialButton(b, r, c) }) })
  }
  return normalizeOfficial({ content: { rows: out } })
}

// ── toOfficial：统一输出官方结构或 null ──
// 简写数组 → 生成稳定 id 的官方结构；官方结构 → 补 id / enter 后透传；配置对象 → 交给 fromMenuConfig
function toOfficial(keyboard) {
  if (!keyboard) return null
  if (Array.isArray(keyboard)) return rowsToOfficial(keyboard)
  if (keyboard.content && Array.isArray(keyboard.content.rows)) return normalizeOfficial(keyboard)
  if (typeof keyboard === 'object') return fromMenuConfig(keyboard)
  return null
}

// ── validate：检查行数 / 每行按钮数 / action.data / label / id 唯一 ──
function validate(keyboard) {
  const errors = []
  const rows = rowsOf(keyboard)
  const seen = Object.create(null)
  let buttons = 0
  if (rows.length > MAX_ROWS) {
    errors.push('行数 ' + rows.length + ' 超过上限 ' + MAX_ROWS)
  }
  rows.forEach(function (row, r) {
    const bs = buttonsOf(row)
    if (bs.length > MAX_PER_ROW) {
      errors.push('第 ' + (r + 1) + ' 行按钮数 ' + bs.length + ' 超过上限 ' + MAX_PER_ROW)
    }
    bs.forEach(function (b, c) {
      buttons += 1
      const prefix = '第 ' + (r + 1) + ' 行第 ' + (c + 1) + ' 个按钮'
      const label = b && b.render_data ? b.render_data.label : (b ? b.label : '')
      if (!String(label == null ? '' : label).trim()) errors.push(prefix + ' label 为空')
      let data = ''
      if (b && b.action) data = b.action.data
      else if (b) data = (b.data != null ? b.data : '')
      if (!String(data == null ? '' : data).trim()) errors.push(prefix + ' 缺少 action.data')
      const id = b && b.id
      if (isOfficialButton(b) && !id) errors.push(prefix + ' 缺少 id')
      if (id != null && id !== '') {
        if (seen[id]) errors.push(prefix + ' id 重复：' + id)
        seen[id] = true
      }
    })
  })
  return { ok: errors.length === 0, errors: errors, rows: rows.length, buttons: buttons }
}

// ── fromMenuConfig：把桌面端 menu/query、panel/list 等配置转成官方键盘 ──
// 支持：简写数组 / { rows } / { items:[{label,data}] } / { panels } / { buttons } / 官方结构 / null
function itemToShorthand(it) {
  if (!it || typeof it !== 'object') return { label: '', data: '' }
  return { label: labelOf(it), data: dataOf(it), enter: it.enter !== false }
}
function itemsToRows(items) {
  const rows = []
  for (let i = 0; i < items.length; i += MAX_PER_ROW) {
    rows.push(items.slice(i, i + MAX_PER_ROW).map(itemToShorthand))
  }
  return rowsToOfficial(rows)
}
function fromMenuConfig(config) {
  if (!config) return null
  if (Array.isArray(config)) return rowsToOfficial(config)
  if (typeof config !== 'object') return null
  if (config.content && Array.isArray(config.content.rows)) return config
  if (config.keyboard && config.keyboard !== config) return fromMenuConfig(config.keyboard)
  if (Array.isArray(config.rows)) return rowsToOfficial(config.rows)
  if (Array.isArray(config.items)) return itemsToRows(config.items)
  if (Array.isArray(config.panels)) {
    // panel/list：{ type:'command'|'link', name, command | url }
    const items = config.panels.map(function (p) {
      return {
        label: (p && p.name) || '',
        data: (p && p.type === 'link') ? ((p && p.url) || '') : ((p && p.command) || (p && p.url) || ''),
        enter: p ? p.enter !== false : true
      }
    })
    return itemsToRows(items)
  }
  if (Array.isArray(config.buttons)) {
    // menu/query：{ type:'send_message'|'menu', name, send_message | sub_menu_items }
    const items = []
    config.buttons.forEach(function (b) {
      if (b && b.type === 'menu' && Array.isArray(b.sub_menu_items)) {
        b.sub_menu_items.forEach(function (s) {
          items.push(itemToShorthand({ label: s && s.name, data: s && s.send_message }))
        })
      } else {
        items.push(itemToShorthand({ label: b && b.name, data: b && b.send_message }))
      }
    })
    return itemsToRows(items)
  }
  return null
}

// ── buttonDataOf：从 QQ INTERACTION_CREATE 事件体里逐级容错提取按钮 data ──
// 真实事件可能位于 d.data.resolved.button_data / d.data.resolved.data / d.button_data / d.data 等多处
const DATA_KEYS = ['button_data', 'buttonData', 'custom_data', 'value', 'cmd', 'data']
const ID_KEYS = ['button_id', 'buttonId', 'btn_id', 'id']
const ENTER_KEYS = ['enter', 'auto_send', 'autoSend']

function buttonDataOf(event) {
  if (!event || typeof event !== 'object') return null
  const d = (event.d && typeof event.d === 'object') ? event.d : event

  // 候选对象容器：按「最具体」→「最兜底」排列
  const containers = []
  function add(o) {
    if (o && typeof o === 'object' && !Array.isArray(o)) containers.push(o)
  }
  add(d.data && d.data.resolved)
  add(d.data && d.data.resolved && d.data.resolved.button_data)
  add(d.data)
  add(d.interaction)
  add(d)
  add(event.data)
  add(event.payload)
  if (d !== event) add(event)

  let data = null
  let hitRaw = null
  for (let i = 0; i < containers.length && !data; i++) {
    const c = containers[i]
    for (let j = 0; j < DATA_KEYS.length; j++) {
      const v = c[DATA_KEYS[j]]
      if (typeof v === 'string' && v.trim()) { data = v; hitRaw = c; break }
      if (typeof v === 'number') { data = String(v); hitRaw = c; break }
    }
  }
  // 顶层字符串兜底：d.button_data / d.data / event.data 本身就是文本
  if (!data) {
    const strs = [d.button_data, d.buttonData, d.custom_data, d.data, event.data, event.button_data]
    for (let i = 0; i < strs.length; i++) {
      if (typeof strs[i] === 'string' && strs[i].trim()) { data = strs[i]; break }
    }
  }
  if (data == null) return null

  // enter / buttonId：优先命中容器，再逐级向上找
  let enter = true
  let buttonId = ''
  const sources = hitRaw ? [hitRaw].concat(containers) : containers
  for (let i = 0; i < sources.length; i++) {
    const s = sources[i]
    if (!s || typeof s !== 'object') continue
    if (!buttonId) {
      for (let j = 0; j < ID_KEYS.length; j++) {
        const v = s[ID_KEYS[j]]
        if (v != null && typeof v !== 'object') { buttonId = String(v); break }
      }
    }
    for (let j = 0; j < ENTER_KEYS.length; j++) {
      if (s[ENTER_KEYS[j]] === false) enter = false
    }
  }
  return { data: data, enter: enter, buttonId: buttonId, raw: event }
}

// ── isLink：是否 http(s) 链接 ──
function isLink(data) {
  return /^https?:\/\//i.test(String(data == null ? '' : data).trim())
}

module.exports = {
  MAX_ROWS: MAX_ROWS,
  MAX_PER_ROW: MAX_PER_ROW,
  toOfficial: toOfficial,
  normalizeOfficial: normalizeOfficial,
  validate: validate,
  fromMenuConfig: fromMenuConfig,
  buttonDataOf: buttonDataOf,
  isLink: isLink,
  truncations: truncations,
  getTruncations: getTruncations
}
