// 同城助手二级按钮：把命令库顺序 / 增删覆盖投射到 QQ 子菜单键盘（纯逻辑，无 DB 依赖）
// ─────────────────────────────────────────────────────────────────────
// 背景：软件「命令库 → 菜单视图」里点进「🏘️ 同城助手」后，二级按钮卡片可以
// 上移 / 下移 / ＋子按钮 / 删除·隐藏，改动落在
//   bot_config.command_order_override.order['menu_community']（有序命令 id 数组）
// 与 custom_commands（新增 / 同名 enabled:false 覆盖）。
// 但 QQ 机器人侧一直把 commandDefs 里「同城助手」的 15 钮静态键盘原样下发，
// 顺序与成员都不跟随软件 ⇒ 用户在软件里排好的位置，机器人上完全不一致。
//
// 本模块参照「一级按钮」的 mainMenuKeyboardForOrder 做二级版：
//   · 顺序：按覆盖里的命令 id 解析出命令名，映射到静态键盘按钮的 action.data，
//           保序重排；覆盖里没提到的原按钮按默认序补在末尾（绝不凭空丢按钮）。
//   · 减少：custom_commands 里同名 enabled:false 的按钮从键盘移除。
//   · 增加：custom_commands 里本模块、启用、无上级（二级）且不在预置别名表里的
//           新命令，生成通用按钮插到覆盖指定的位置。
//   · 上限：QQ 内联键盘 5 行 × 3 列 = 15 钮，超出截断（官方硬限制）。
//   · 回退：无覆盖且无增删、键盘结构不认识、任何异常 → 原静态键盘逐字不变，
//           绝不因为读库失败把子菜单打空或恶化线上。
//
// 命令 id 格式（见 desktop/src/pages/commands/Commands.page.tsx:103）：
//   seed_<moduleId>_<sanitizedName> → 例如 seed_menu_community_二手交易
// 自定义命令的 id 是 cmd_xxx，由调用方传入 customMap（id → name）还原。

const MODULE_KEYS = ['menu_community', '同城助手', 'menu_同城助手', 'community']
const MAX_BUTTONS = 15
const COLS = 3

// 命令库二级卡片名 / 按钮 data / 简写 → 静态键盘按钮的 action.data。
// ⚠️ 右侧必须是 commandDefs 里「同城助手」键盘真实存在的 data，勿自行杜撰。
// 左侧同时收录软件里显示的二级卡片名（图1 那种「同城天气 / 同城互助」…）
// 与键盘按钮自己的 data / 简写，保证两套命名都能对上同一个按钮。
const NAME_TO_DATA = {
  '定位系统': '定位系统', '同城定位': '定位系统', '📍 定位系统': '定位系统',
  '便民服务': '便民服务', '同城便民': '便民服务', '🔧 便民服务': '便民服务',
  '同城天气': '天气查询', '天气': '天气查询', '天气查询': '天气查询',
  '天气预报': '天气查询', '🌤️ 天气': '天气查询',
  '二手交易': '二手交易', '同城二手': '二手交易', '二手': '二手交易',
  '📦 二手': '二手交易',
  '同城伙伴': '同城伙伴', '伙伴': '同城伙伴', '🤝 伙伴': '同城伙伴',
  '同城互助': '邻里互助', '互助': '邻里互助', '邻里互助': '邻里互助',
  '🆘 互助': '邻里互助',
  '同城公告': '社区公告', '公告': '社区公告', '社区公告': '社区公告',
  '📢 公告': '社区公告',
  '群管理': '群管理', '🛡️ 群管理': '群管理',
  '同城积分': '积分系统', '积分': '积分系统', '积分系统': '积分系统',
  '💰 积分': '积分系统',
  '同城评价': '服务评价', '评价': '服务评价', '服务评价': '服务评价',
  '⭐ 评价': '服务评价',
  '同城快递': '快递追踪', '快递': '快递追踪', '快递追踪': '快递追踪',
  '📦 快递': '快递追踪',
  '同城外卖': '外卖订餐', '外卖': '外卖订餐', '外卖订餐': '外卖订餐',
  '🍜 外卖': '外卖订餐',
  '同城提醒': '智能提醒', '提醒': '智能提醒', '智能提醒': '智能提醒',
  '⏰ 提醒': '智能提醒',
  '管理员命令': '管理员命令', '设置': '管理员命令', '⚙️ 设置': '管理员命令',
  '使用说明': '群聊类说明', '群聊类说明': '群聊类说明',
  '📖 使用说明': '群聊类说明'
}

// 从覆盖对象里挑出第一个命中的有序 id 数组（无则 null → 调用方回退）
function pickOrderedIds(override) {
  if (!override || typeof override !== 'object') return null
  const order = override.order
  if (!order || typeof order !== 'object') return null
  for (const k of MODULE_KEYS) {
    const v = order[k]
    if (Array.isArray(v) && v.length) return v
  }
  return null
}

// 把有序 id 解析成命令名：优先自定义命令查表，其次按 seed_<module>_<name> 解析，
// 兜底直接用 id（命中不到别名表时会走新增按钮 / 被忽略）。
function resolveNames(orderedIds, customMap) {
  const cm = customMap || {}
  return (orderedIds || []).map((id) => {
    const sid = String(id || '')
    if (cm[sid]) return cm[sid]
    for (const k of MODULE_KEYS) {
      const p = 'seed_' + k + '_'
      if (sid.indexOf(p) === 0) return sid.slice(p.length)
    }
    const m = /^seed_(.+)_(.+)$/.exec(sid)
    if (m) return m[2]
    return sid
  })
}

// 展平静态键盘为按钮数组。只认「官方结构 {content.rows[].buttons[]}」与
// 「简写二维数组」，其它结构一律回退（绝不猜）。
function flatten(baseKeyboard) {
  if (!baseKeyboard || typeof baseKeyboard !== 'object') return null
  if (baseKeyboard.content && Array.isArray(baseKeyboard.content.rows)) {
    const out = []
    for (const r of baseKeyboard.content.rows) {
      if (!r || !Array.isArray(r.buttons)) continue
      for (const b of r.buttons) if (b && typeof b === 'object') out.push(b)
    }
    return out.length ? out : null
  }
  if (Array.isArray(baseKeyboard)) {
    const out = []
    for (const r of baseKeyboard) {
      if (!Array.isArray(r)) continue
      for (const b of r) if (b && typeof b === 'object') out.push(b)
    }
    return out.length ? out : null
  }
  return null
}

function dataOf(b) {
  if (!b || typeof b !== 'object') return ''
  if (b.action && b.action.data != null) return String(b.action.data)
  if (b.data != null) return String(b.data)
  return ''
}

// 原生官方按钮原样复用（保留 id / click_limit / reply / enter 等全部字段），
// 新增命令的简写按钮补齐 QQ 官方结构。
function toOfficialButton(b) {
  if (b && b.render_data && b.action) return b
  const label = String((b && (b.label || b.name)) || '')
  const data = String((b && b.data) || label)
  return {
    render_data: { label: label, visited_label: label, style: 1 },
    action: {
      type: 2, permission: { type: 2 },
      unsupport_tips: '请更新QQ版本以使用此功能',
      data: data, reply: false, enter: true
    }
  }
}

function toOfficial(buttons) {
  const rows = []
  for (let i = 0; i < buttons.length; i += COLS) {
    rows.push({ buttons: buttons.slice(i, i + COLS).map(toOfficialButton) })
  }
  return { content: { rows } }
}

/**
 * 把软件命令库的二级顺序 / 增删覆盖投射到「同城助手」静态键盘。
 * @param {object} baseKeyboard commandDefs 里「同城助手」的 k（官方结构）
 * @param {object} override     bot_config.command_order_override 文档（可为 null）
 * @param {Array}  customs      custom_commands 里本 bot 的文档（可为 null）
 * @returns {object} QQ 官方键盘；无覆盖 / 结构异常时返回 baseKeyboard 原对象
 */
function project(baseKeyboard, override, customs, tree) {
  const flat = flatten(baseKeyboard)
  if (!flat) return baseKeyboard

  const orderedIds = pickOrderedIds(override)
  const list = Array.isArray(customs) ? customs : []
  const customMap = {}
  const disabledData = new Set()
  const added = []
  const seenAdded = new Set()

  for (const c of list) {
    if (!c || typeof c !== 'object') continue
    const name = String(c.name || '').trim()
    if (!name) continue
    const mod = String(c.module || '')
    if (MODULE_KEYS.indexOf(mod) < 0) continue      // 只认本模块的命令，别把别处命令塞进同城菜单
    if (c.id) customMap[String(c.id)] = name
    if (c.enabled === false) {
      disabledData.add(NAME_TO_DATA[name] || name)
      continue
    }
    // 只有「二级」新增命令才进主键盘；带 parent 的是某个卡片下的子按钮（L3+）。
    const parent = String(c.parent || '')
    if (parent && parent !== '同城助手' && MODULE_KEYS.indexOf(parent) < 0) continue
    if (NAME_TO_DATA[name]) continue                // 已存在的预置按钮：只影响顺序 / 显隐，不重复加
    if (seenAdded.has(name)) continue
    seenAdded.add(name)
    added.push({ label: '🔹 ' + name, data: name })
  }

  // 文件夹式拖拽：被拖到别的卡片下（parent 非空且不是本模块根）的按钮已经不是
  // 二级主菜单成员，必须从主键盘移除；它们会出现在父卡片的子键盘（childSubmenu）。
  // 不读这份 tree 会造成「软件里拖走了、QQ 主菜单还留着」的第二次不同步。
  const sunk = new Set()
  for (const ch of ((tree && Array.isArray(tree.children)) ? tree.children : [])) {
    if (!ch) continue
    const p = String(ch.parentKey || '')
    if (!p || p === '同城助手' || MODULE_KEYS.indexOf(p) >= 0) continue
    const n = String(ch.name || '').trim()
    if (n) sunk.add(n)
  }
  for (const n of sunk) {
    disabledData.add(NAME_TO_DATA[n] || n)
    disabledData.add(n)
  }

  // 无覆盖且无增删 ⇒ 原样回退（JSON 逐字一致，守卫锁死）
  if (!orderedIds && !disabledData.size && !added.length) return baseKeyboard

  const byData = {}
  for (const b of flat) {
    const d = dataOf(b)
    if (d && !byData[d]) byData[d] = b
  }
  const addedByData = {}
  for (const a of added) addedByData[a.data] = a

  const out = []
  const used = new Set()
  function pushByData(d) {
    if (!d || used.has(d) || disabledData.has(d)) return
    const b = byData[d] || addedByData[d]
    if (!b) return
    out.push(b)
    used.add(d)
  }

  // ① 覆盖里的顺序（含新增命令），命中别名表才落到真实按钮
  const names = orderedIds ? resolveNames(orderedIds, customMap) : []
  for (const n of names) pushByData(NAME_TO_DATA[n] || n)
  // ② 新增但没写进覆盖序的命令优先占位：用户刚加的按钮不能被引擎自带的
  //    15 个默认按钮挤到第 16 位再被上限截掉，否则「增加」看起来没生效。
  for (const a of added) pushByData(a.data)
  // ③ 覆盖里没提到的原按钮按默认序补末尾（未隐藏），最终受 15 钮上限截断
  for (const b of flat) {
    const d = dataOf(b)
    if (d && !used.has(d) && !disabledData.has(d)) { out.push(b); used.add(d) }
  }

  return toOfficial(out.slice(0, MAX_BUTTONS))
}

module.exports = {
  MODULE_KEYS, MAX_BUTTONS, COLS, NAME_TO_DATA,
  pickOrderedIds, resolveNames, flatten, dataOf, toOfficial, project
}
