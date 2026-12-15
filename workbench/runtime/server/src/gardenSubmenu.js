// 花园助手二级按钮：把「软件命令库」投射到 QQ 子菜单键盘（纯逻辑，无 DB 依赖）
// ─────────────────────────────────────────────────────────────────────
// 背景（本轮实证）：
//   · 软件「命令库 → 菜单视图 → 🌸 花园助手」下钻页显示 15 张二级卡片；
//   · QQ 机器人点「🌸 花园助手」走的是 commandDefs 里「菜单 花园助手」的
//     写死 9 钮键盘（账号绑定 / 花园游戏 / … / 小程序入口 / 返回主菜单）；
//   · qqGateway ③ 里只有「菜单/帮助」应用一级顺序覆盖、「同城助手」应用
//     communitySubmenu 覆盖，花园助手这条分支完全没有消费者 ⇒ 软件里改顺序、
//     新增、隐藏、改名，机器人一条都不跟。
//
// 本模块把软件侧二级卡片当成唯一真源：
//   · 默认态：从 desktop/src/data/builtinCommands.json 的 menu_garden 派生，
//     与前端 buildChildren 同一套判据（L2 按钮 + 有子按钮的分组节点），
//     读不到 json 时用 FALLBACK_CARDS 兜底，绝不打空线上菜单；
//   · 顺序：command_order_override.order['menu_garden']（命令 id 全量序）；
//   · 减少：custom_commands 同名 enabled:false 覆盖记录 → 移除该卡片；
//   · 增加：custom_commands 本模块新增命令 → 追加卡片，并优先占位；
//   · 改内容：覆盖记录改了显示名 / 新增了同名卡，卡片清单随之变化；
//   · 触发 data：已知卡片走 CARD_TO_DATA（与 commandDefs 静态键盘一致），
//     未知卡片用命令名本身（已验证能被 replyCatalog.matchCommand 命中）。
//   · 上限：QQ 内联键盘 5 行 × 3 列 = 15 钮，末位固定「⬅️ 返回主菜单」；
//     按 data 去重（软件里两张「账号绑定」指向同一指令，机器人只显示一个）。
//   · 回退：baseKeyboard 结构不认识 / 任何异常 → 原静态键盘逐字不变。

'use strict'

const MODULE_KEYS = ['menu_garden', '花园助手', 'menu_花园助手', 'garden']
// 历史 defs 模块 id（commandLibrary.DEF_MODULE_TO_MENU 映射到 menu_garden 的两个）
const LEGACY_MODULE_KEYS = ['plant_care', 'garden_game']
const ROOT_PARENT = '花园助手'
const MAX_BUTTONS = 15
const COLS = 3
const BACK_BUTTON = { label: '⬅️ 返回主菜单', data: '帮助', enter: false }

// 卡片显示名（去 emoji） → QQ 按钮触发 data。
// ⚠️ 右侧必须是机器人既有可命中的指令，勿自行杜撰（replyCatalog.matchCommand 可验）。
const CARD_TO_DATA = {
  '花园助手': '菜单 花园助手',
  '账号绑定': '菜单 绑定',
  '花园游戏': '菜单 花园游戏',
  '我的花园': '菜单 我的花园',
  '趣味测试': '菜单 人格',
  '花卉知识': '菜单 花卉',
  '天气资讯': '菜单 天气',
  '花卉分类': '/花卉分类',
  '使用说明': '花园类说明',
  '养护': '养护',
  '养护工具': '养护工具',
  '养护指南': '养护指南',
  '选地': '选地',
  '兑换': '兑换'
}

// 与 desktop/src/data/builtinCommands.json 的 menu_garden 二级卡片逐项一致。
// 只在 json 读不到时使用（例如服务端被单独部署），守卫会锁定两份清单一致。
const FALLBACK_CARDS = [
  // 「花园助手」自引用卡片已剔除：它是入口自己，不是二级功能（2026-11-19）
  { name: '绑定', label: '🔐 账号绑定', kind: 'button' },
  { name: '花园游戏', label: '🌻 花园游戏', kind: 'button' },
  { name: '我的花园', label: '🌿 我的花园', kind: 'button' },
  { name: '人格', label: '🎯 趣味测试', kind: 'button' },
  { name: '花卉', label: '🌸 花卉知识', kind: 'button' },
  { name: '天气', label: '🌤 天气资讯', kind: 'button' },
  { name: '养护工具', label: '养护工具', kind: 'group' },
  { name: '养护指南', label: '养护指南', kind: 'group' },
  { name: '花卉分类', label: '花卉分类', kind: 'group' },
  { name: '菜单 绑定', label: '🔐 账号绑定', kind: 'button' },
  { name: '花园类说明', label: '📖 使用说明', kind: 'button' }
]

function labelOf(s) {
  const v = String(s == null ? '' : s)
  const t = v.replace(/^[^\u4e00-\u9fa5A-Za-z0-9]+/, '').trim()
  return t || v
}

// 与桌面端 cloneSeed 的 id 生成规则逐字一致（Commands.page.tsx:103）
function sanitize(s) {
  return String(s == null ? '' : s).replace(/[^a-zA-Z0-9\u4e00-\u9fa5]/g, '_')
}

function isMenuButton(c) {
  return Number(c.level || 2) > 1 && (!!c.label || c.builtin === false)
}

/** 从桌面端命令库种子派生「花园助手」二级卡片（与前端 buildChildren 同判据）。 */
function loadSeedCards() {
  try {
    const all = require('../../desktop/src/data/builtinCommands.json')
    const m = (all || []).find(x => x && String(x.id) === 'menu_garden')
    if (!m || !Array.isArray(m.commands)) return FALLBACK_CARDS.map(c => ({ ...c }))
    const cmds = m.commands
    const out = []
    for (const c of cmds) {
      const p = String(c.parent || '')
      const atRoot = p === ROOT_PARENT || (!p && c.builtin === false)
      if (!atRoot) continue
      // 自引用卡片：种子里「花园助手」挂在 parent=花园助手（入口自己）下面，
      // 投影到 QQ 二级键盘会生成一颗点回自己的「🌸 花园助手」钮（2026-11-19 用户实证错误）。
      // 它是入口导航而非二级功能，二级键盘里必须剔除；不影响 command/list 软件树。
      if (String(c.name || '') === ROOT_PARENT) continue
      if (isMenuButton(c)) {
        out.push({ name: String(c.name || ''), label: String(c.label || c.name || ''), kind: 'button' })
      } else if (Number(c.level || 2) > 1) {
        const hasKids = cmds.some(d =>
          isMenuButton(d) && d.enabled !== false && String(d.parent || '') === String(c.name || ''))
        if (hasKids) out.push({ name: String(c.name || ''), label: String(c.name || ''), kind: 'group' })
      }
    }
    return out.length ? out : FALLBACK_CARDS.map(c => ({ ...c }))
  } catch (e) {
    return FALLBACK_CARDS.map(c => ({ ...c }))
  }
}

function cardKey(card) {
  if (card.kind === 'group') return 'G:' + card.name
  return 'seed_menu_garden_' + sanitize(card.name)
}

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

/** 把有序 id 解析成卡片名（支持 seed_ 前缀 / G: 分组键 / cmd_ 自定义命令）。 */
function resolveOrderKeys(orderedIds, cards, customMap) {
  const cm = customMap || {}
  const byId = {}
  const bySan = {}
  for (const c of cards) {
    byId[cardKey(c)] = c.name
    byId[c.name] = c.name
    bySan[sanitize(c.name)] = c.name
    byId[labelOf(c.label)] = c.name
  }
  return (orderedIds || []).map((id) => {
    const sid = String(id == null ? '' : id)
    if (cm[sid]) return cm[sid]
    if (byId[sid]) return byId[sid]
    if (sid.indexOf('G:') === 0 && byId[sid]) return byId[sid]
    for (const k of MODULE_KEYS) {
      const p = 'seed_' + k + '_'
      if (sid.indexOf(p) === 0) {
        const tail = sid.slice(p.length)
        return bySan[tail] || tail
      }
    }
    const m = /^seed_(.+)_(.+)$/.exec(sid)
    if (m) return bySan[m[2]] || m[2]
    return sid
  })
}

function belongsToGarden(c) {
  const mod = String(c.module || '')
  const parent = String(c.parent || '')
  return MODULE_KEYS.indexOf(mod) >= 0 || LEGACY_MODULE_KEYS.indexOf(mod) >= 0 ||
    parent === ROOT_PARENT
}

/** 卡片 → 触发指令（改名的卡片把原 data 固化在 card.data 上，改名不影响可点性）。 */
function cardData(card) {
  return String(card.data || CARD_TO_DATA[labelOf(card.label)] ||
    CARD_TO_DATA[card.name] || card.name || '')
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
 * 把软件命令库的花园助手二级卡片投射成 QQ 官方键盘。
 * @param {object} baseKeyboard commandDefs 里「菜单 花园助手 / 花园助手」的 k（官方结构）
 * @param {object} override     bot_config.command_order_override 文档（可为 null）
 * @param {Array}  customs      custom_commands 里本 bot 的文档（可为 null）
 * @returns {object} QQ 官方键盘；结构异常 / 抛错时返回 baseKeyboard 原对象
 */
function project(baseKeyboard, override, customs, tree) {
  if (!baseKeyboard || typeof baseKeyboard !== 'object') return baseKeyboard
  const shapeOk = (baseKeyboard.content && Array.isArray(baseKeyboard.content.rows)) ||
    Array.isArray(baseKeyboard)
  if (!shapeOk) return baseKeyboard
  try {
    const cards = loadSeedCards()
    const list = Array.isArray(customs) ? customs : []
    const disabled = new Set()
    const disabledData = new Set()
    const customMap = {}
    const added = []
    const seenAdded = new Set()

    for (const c of list) {
      if (!c || typeof c !== 'object') continue
      const name = String(c.name || '').trim()
      if (!name || !belongsToGarden(c)) continue
      if (c.id) customMap[String(c.id)] = name
      if (c.enabled === false) {
        disabled.add(name)
        continue
      }
      // 入口命令自身不是二级功能（2026-11-19「又多出一颗自指钮」）：
      // 真库有一条自定义入口 cmd_mwjymyp88nf3（name=花园助手 / parent='' / builtin=false /
      // 带 keyboard），loadSeedCards 只剔除了种子里的自引用卡片，这条新建入口却在 added
      // 分支复活：data 未设 → cardData() 落到 CARD_TO_DATA['花园助手']='菜单 花园助手'，
      // 投影出 🔹 花园助手 → data=菜单 花园助手，点回自己。二级键盘与 loadSeedCards
      // 同口径：任何解析成入口自指指令的命令都不进二级卡片。
      if (cardData(c) === CARD_TO_DATA[ROOT_PARENT]) continue
      const hit = cards.find(k => k.name === name || labelOf(k.label) === name)
      if (hit) {
        // 同名覆盖（用户编辑了回复 / 名称）：只认显式 label 覆盖显示文字，
        // 不重复加卡片；回复内容由 replyCatalog 模板优先级链接管。
        // 改显示名前先把原触发指令固化到 card.data，否则改名后查表落空会变死按钮。
        if (c.label) { hit.data = cardData(hit); hit.label = String(c.label) }
        continue
      }
      // 三级及以下子按钮不进二级键盘
      const parent = String(c.parent || '')
      if (parent && parent !== ROOT_PARENT && MODULE_KEYS.indexOf(parent) < 0 &&
        LEGACY_MODULE_KEYS.indexOf(parent) < 0) continue
      if (seenAdded.has(name)) continue
      // 与种子卡片指向同一指令、且自己没有显式显示名 ⇒ 是重复项（典型：真库
      // 「菜单 我的花园」空 label 与种子「我的花园」都 data=菜单 我的花园）。
      // 让它跳过，避免生成「🔹 菜单 我的花园」裸口令钮顶掉正确的「🌿 我的花园」
      // （2026-11-19 用户实证错误）。有显式 label 的覆盖仍照常追加。
      if (!c.label && cards.some(k => cardData(k) === String(c.data || name) ||
        cardData(k) === name)) continue
      seenAdded.add(name)
      added.push({
        name, label: String(c.label || ('🔹 ' + name)), kind: 'custom',
        data: String(c.data || '')
      })
    }

    // 文件夹式拖拽：被拖到别的卡片下（parent 不是花园助手根）的按钮不再是二级
    // 主菜单成员，必须从卡片清单移除；QQ 上由 childSubmenu 挂到父卡片子键盘。
    const sunk = new Set()
    for (const ch of ((tree && Array.isArray(tree.children)) ? tree.children : [])) {
      if (!ch) continue
      const p = String(ch.parentKey || '')
      if (!p || p === ROOT_PARENT || MODULE_KEYS.indexOf(p) >= 0 ||
        LEGACY_MODULE_KEYS.indexOf(p) >= 0) continue
      const n = String(ch.name || '').trim()
      if (n) sunk.add(n)
    }
    for (const n of sunk) disabled.add(n)

    // 软件里有两张卡片指向同一条指令（「绑定」与「菜单 绑定」都显示「账号绑定」）。
    // 只按名字删卡片会留下另一张 ⇒ 用户点删除后机器人按钮还在。这里把被隐藏卡片
    // 的触发指令也记下来，生成按钮时一并跳过，保证「删除」在两侧都彻底生效。
    for (const card of cards) {
      if (disabled.has(card.name) || disabled.has(labelOf(card.label))) disabledData.add(cardData(card))
    }
    const kept = []
    for (const card of cards) {
      if (disabled.has(card.name) || disabled.has(labelOf(card.label))) continue
      kept.push(card)
    }

    const all = kept.concat(added)
    const idx = {}
    for (const c of all) {
      if (!idx[c.name]) idx[c.name] = c
      if (!idx[labelOf(c.label)]) idx[labelOf(c.label)] = c
      idx[cardKey(c)] = c
      idx['seed_menu_garden_' + sanitize(c.name)] = c
    }
    const ordered = []
    const used = new Set()
    function push(c) {
      if (!c || used.has(c.name)) return
      ordered.push(c)
      used.add(c.name)
    }
    const orderedIds = pickOrderedIds(override)
    const keys = orderedIds ? resolveOrderKeys(orderedIds, all, customMap) : []
    for (const k of keys) push(idx[k] || idx[labelOf(k)] || idx[String(k).replace(/^G:/, '')])
    // 新增但没写进覆盖序的命令优先占位：不能被默认卡片挤到 15 位之后截掉。
    for (const a of added) push(a)
    for (const c of all) push(c)

    const buttons = []
    const usedData = new Set()
    for (const card of ordered) {
      const d = cardData(card)
      if (!d || usedData.has(d) || disabledData.has(d)) continue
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
  MODULE_KEYS, LEGACY_MODULE_KEYS, ROOT_PARENT, MAX_BUTTONS, COLS, BACK_BUTTON,
  CARD_TO_DATA, FALLBACK_CARDS,
  labelOf, sanitize, isMenuButton, loadSeedCards, cardKey, pickOrderedIds,
  resolveOrderKeys, belongsToGarden, cardData, toOfficial, project
}
