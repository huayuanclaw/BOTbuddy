// 花园游戏三级按钮：把「软件命令库」投射到 QQ 子菜单键盘（纯逻辑，无 DB 依赖）
// ─────────────────────────────────────────────────────────────────────
// 背景（2026-11-17 实证）：
//   · 软件「命令库 → 菜单视图 → 🌸 花园助手 → 🌻 花园游戏」三级页显示 4 张卡片：
//     养护(4 子按钮) / 选地(6 子按钮) / 兑换(6 子按钮) / 🌱 种植(内置按钮)；
//   · QQ 机器人点「🌻 花园游戏」走的是 commandDefs 里写死的 9 钮键盘
//     （花园状态 / 我的信息 / 每日签到 / 种子商城 / 一键收获 / 🏆 等级榜 /
//      🌱 种植 / 💧 养护 / 返回主菜单），childSubmenu 再「追加」tree.children
//     里的养护/选地/兑换 ⇒ 显示 13 钮，与软件 4 张卡片完全对不上。
//   · 二级「花园助手」已有 gardenSubmenu 替换式投影；三级缺的正是同一套。
//
// 本模块与 gardenSubmenu 同口径，以软件三级卡片为唯一真源：
//   · 卡片来源：command_tree_override.children 里 parentKey/parentCmd=花园游戏 的
//     下沉卡片（养护/选地/兑换）+ builtinCommands.json menu_garden 下
//     parent=花园游戏 的种子卡片（🌱 种植）；顺序与软件 command/list 一致
//     （先拖拽卡片，再种子卡片）；
//   · 减少：custom_commands 同名 enabled:false 覆盖记录 → 移除该卡片；
//   · 增加：custom_commands 本父级新增命令 → 追加卡片；
//   · 改名：覆盖记录改了显示名 → 跟随；原触发 data 固化，改名不影响可点性；
//   · 触发 data：已知卡片走 CARD_TO_DATA（都能被机器人命中，种植走 ①b 三步链）；
//   · 上限：QQ 内联键盘 5 行 × 3 列 = 15 钮，末位固定「⬅️ 返回主菜单」；
//   · 回退：baseKeyboard 结构不认识 / 任何异常 → 原静态键盘逐字不变。
//     因此「以软件为准」后，硬编码的一键收获/签到/商城不再出现；localRuntime 的
//     「一键铲除」自动注入也不再重复触发（本投影按钮自带 data=铲除 全部，
//     hasClearAllButton 幂等识别）。2026-11-17 用户要求在软件三级页显式加一块
//     「🧹 一键铲除」卡片，真源在 menuCatalog 花园游戏 subs/keyboard，投影随种子带入。

'use strict'

const PARENT_KEYS = ['花园游戏', '菜单 花园游戏']
const MAX_BUTTONS = 15
const COLS = 3
const BACK_BUTTON = { label: '⬅️ 返回主菜单', data: '帮助', enter: false }

// 三级卡片显示名（去 emoji） → QQ 按钮触发 data。
// ⚠️ 右侧必须能被 replyCatalog.matchCommand / qqGateway 命中，勿自行杜撰。
//    「菜单 种植」在 COMMAND_DEFS 无定义，但 qqGateway ①b 种植三步链专门拦截它。
const CARD_TO_DATA = {
  '养护': '养护',
  '选地': '选地',
  '兑换': '兑换',
  '种植': '菜单 种植',
  '菜单 种植': '菜单 种植',
  // 2026-11-17：三级页新增「🧹 一键铲除」，data 必须与 localRuntime.CLEAR_ALL_DATA
  // 逐字一致（铲除 全部），否则点按走不到 opClearAll；改名也不影响可点性。
  '一键铲除': '铲除 全部',
  '铲除 全部': '铲除 全部'
}

// 与软件三级页 4 张卡片一致，仅在 json / tree 都读不到时兜底。
const FALLBACK_CARDS = [
  { name: '养护', label: '养护', data: '养护' },
  { name: '选地', label: '选地', data: '选地' },
  { name: '兑换', label: '兑换', data: '兑换' },
  { name: '菜单 种植', label: '🌱 种植', data: '菜单 种植' }
]

function labelOf(s) {
  const v = String(s == null ? '' : s)
  const t = v.replace(/^[^\u4e00-\u9fa5A-Za-z0-9]+/, '').trim()
  return t || v
}

// 与桌面端 cloneSeed / ensureCmdIds 的 id 规则逐字一致（Commands.page.tsx）。
function sanitize(s) {
  return String(s == null ? '' : s).replace(/[^a-zA-Z0-9\u4e00-\u9fa5]/g, '_')
}
function orderIdOf(card) {
  if (card.id) return String(card.id)
  return 'seed_menu_garden_' + sanitize(card.name)
}

/**
 * 按软件命令库的 order.menu_garden 给三级卡片重排（2026-11-17 用户反馈）。
 * 卡片集合不变，只改顺序：软件菜单视图 applyOrder() 用命令 id 数组重排整模块后
 * buildChildren 再按 parent 取子级，故三级卡片的相对次序 = 它们在整张 order 表里的
 * 相对次序。QQ 侧必须用同一张表，否则出现「软件 我的信息/每日签到/养护工具…、
 * QQ 养护/选地/兑换…」这种集合相同但顺序不一致的错位。
 * 无 override / 无 order 表时原样返回（保持历史默认行为，绝不打空线上）。
 */
function orderCards(all, override) {
  const order = (override && override.order && override.order.menu_garden) || null
  if (!Array.isArray(order) || !order.length) return all
  const byKey = {}
  for (const c of all) {
    byKey[orderIdOf(c)] = c
    byKey[sanitize(c.name)] = c
    byKey[String(c.name)] = c
    byKey[labelOf(c.label)] = c
  }
  const out = []
  const used = new Set()
  for (const key of order) {
    const c = byKey[String(key)]
    if (c && !used.has(c)) { out.push(c); used.add(c) }
  }
  for (const c of all) if (!used.has(c)) out.push(c)
  return out
}

function isParent(p) {
  return PARENT_KEYS.indexOf(String(p == null ? '' : p).trim()) >= 0
}

/** 从 builtinCommands.json menu_garden 派生 parent=花园游戏 的种子三级卡片。 */
function loadSeedCards() {
  try {
    const all = require('../../desktop/src/data/builtinCommands.json')
    const m = (all || []).find(x => x && String(x.id) === 'menu_garden')
    if (!m || !Array.isArray(m.commands)) return FALLBACK_CARDS.map(c => ({ ...c }))
    const out = []
    for (const c of m.commands) {
      if (!isParent(c.parent)) continue
      // 只取「菜单按钮卡片」：有 label 或用户自建（builtin=false）。
      // 花园游戏的 L3 文字口令（种/浇/施肥/签到… 2026-11-17 归到 parent=花园游戏）
      // 虽 parent 命中，但它们无 label 且 builtin=true —— 是系统口令不是菜单按钮卡片，
      // 软件三级页 buildChildren 的 isMenuButton 也把它们排除，故 QQ 三级键盘同样不收，
      // 否则 15 条口令会涌进键盘、冲掉上一轮以软件为准的 4 张卡片。
      const isMenuBtn = !!String(c.label || '').trim() || c.builtin === false
      if (!isMenuBtn) continue
      out.push({
        name: String(c.name || ''),
        label: String(c.label || c.name || ''),
        data: String(c.data || '')
      })
    }
    return out.length ? out : FALLBACK_CARDS.map(c => ({ ...c }))
  } catch (e) {
    return FALLBACK_CARDS.map(c => ({ ...c }))
  }
}

function cardData(card) {
  return String(card.data || CARD_TO_DATA[labelOf(card.label)] ||
    CARD_TO_DATA[labelOf(card.name)] || card.name || '')
}

function toOfficial(buttons) {
  const rows = []
  for (let i = 0; i < buttons.length; i += COLS) {
    rows.push({
      buttons: buttons.slice(i, i + COLS).map(b => ({
        render_data: { label: b.label, visited_label: b.label, style: 1 },
        action: {
          type: 2,
          permission: { type: 2 },
          unsupport_tips: '请更新QQ版本以使用此功能',
          data: String(b.data),
          reply: false,
          enter: b.enter !== false
        }
      }))
    })
  }
  return { content: { rows } }
}

/**
 * 把软件命令库的「花园游戏」三级卡片投射成 QQ 官方键盘。
 * @param {object} baseKeyboard commandDefs 里「菜单 花园游戏」的 k（官方结构，异常回退用）
 * @param {object} tree         bot_config.command_tree_override（可为 null）
 * @param {Array}  customs      custom_commands 里本 bot 的文档（可为 null）
 * @param {object} override     bot_config.command_order_override（可为 null）；
 *                              其 order.menu_garden 是三级卡片顺序真源，与软件一致
 * @returns {object} QQ 官方键盘；结构异常 / 抛错时返回 baseKeyboard 原对象
 */
function project(baseKeyboard, tree, customs, override) {
  if (!baseKeyboard || typeof baseKeyboard !== 'object') return baseKeyboard
  const shapeOk = (baseKeyboard.content && Array.isArray(baseKeyboard.content.rows)) ||
    Array.isArray(baseKeyboard)
  if (!shapeOk) return baseKeyboard
  try {
    const cards = []
    const seen = new Set()

    // ① 拖拽下沉卡片：tree.children 里 parent=花园游戏 的（养护/选地/兑换），保持写入顺序
    for (const k of ((tree && Array.isArray(tree.children)) ? tree.children : [])) {
      if (!k || !isParent(k.parentKey || k.parentCmd)) continue
      const name = String(k.name || '').trim()
      if (!name || seen.has(name)) continue
      seen.add(name)
      cards.push({
        name,
        label: String(k.label || name),
        data: String(k.data || '')
      })
    }

    // ② 种子卡片：builtinCommands.json parent=花园游戏 的（🌱 种植）
    for (const s of loadSeedCards()) {
      const name = String(s.name || '').trim()
      if (!name || seen.has(name)) continue
      seen.add(name)
      cards.push(s)
    }

    // ③ custom_commands：隐藏 / 改名 / 新增（只认 parent=花园游戏 的本级卡片）
    const disabled = new Set()
    const added = []
    for (const c of (Array.isArray(customs) ? customs : [])) {
      if (!c || typeof c !== 'object') continue
      const name = String(c.name || '').trim()
      if (!name || !isParent(c.parent)) continue
      if (c.enabled === false) { disabled.add(name); continue }
      const hit = cards.find(x => x.name === name || labelOf(x.label) === name)
      if (hit) {
        if (c.label) { hit.data = cardData(hit); hit.label = String(c.label) }
        continue
      }
      if (seen.has(name)) continue
      seen.add(name)
      added.push({
        id: String(c.id || ''),
        name,
        label: String(c.label || ('🔹 ' + name)),
        data: String(c.data || '')
      })
    }

    const kept = cards.filter(x => !disabled.has(x.name) && !disabled.has(labelOf(x.label)))
    // 顺序真源：软件菜单视图按 command_order_override.order.menu_garden 重排，
    // QQ 必须用同一张表，否则卡片集合相同但排列错位（用户 2026-11-17 截图反馈）。
    const all = orderCards(kept.concat(added), override)

    const buttons = []
    const usedData = new Set()
    for (const card of all) {
      const d = cardData(card)
      if (!d || usedData.has(d)) continue
      usedData.add(d)
      buttons.push({ label: card.label || card.name, data: d })
    }
    const functional = buttons.slice(0, MAX_BUTTONS - 1)
    functional.push(BACK_BUTTON)
    return toOfficial(functional)
  } catch (e) {
    return baseKeyboard
  }
}

module.exports = {
  PARENT_KEYS, MAX_BUTTONS, COLS, BACK_BUTTON, CARD_TO_DATA, FALLBACK_CARDS,
  labelOf, sanitize, orderIdOf, orderCards, isParent, loadSeedCards, cardData, toOfficial, project
}
