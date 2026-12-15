/**
 * 自动回复文案与触发条件 · 引擎层
 * ─────────────────────────────────────────────────────────
 * 聚合三份数据：
 *   · ./data/commandDefs.js   —— COMMAND_DEFS（命令主名 / 别名 / 描述 / 模块 / 默认回复 r / 官方键盘 k）
 *   · ./data/menuCatalog.js   —— 主菜单、分类菜单、内置默认、已知槽位
 *   · ./data/groupToolsCatalog.js —— 群工具 4 大分类 23 磁贴
 *
 * 模板优先级链（对齐 webhook :620-676）：
 *   ① custom_commands ② command_overrides(builtin_override) ③ md_templates ④ builtinDefaults
 * 查库只用内存模式兼容的 findOne，禁用 $or / sort / limit。
 *
 * 键盘有两种形态：
 *   · 官方结构 { content: { rows: [{ buttons: [...] }] } }（COMMAND_DEFS.k / DB 模板），原样透传
 *   · 简写数组 [[{ label, data, enter? }]]（menuCatalog），由 toOfficialKeyboard 转换
 */

const { COMMAND_DEFS } = require('./data/commandDefs')
const menu = require('./data/menuCatalog')
const tools = require('./data/groupToolsCatalog')
const constellation = require('./data/constellationModule')
const acrostic = require('./data/acrosticModule')
const poisonSoup = require('./data/poisonSoupModule')
const zodiac = require('./data/zodiacModule')
const hotWords = require('./data/hotWordsModule')
const communitySubmenu = require('./communitySubmenu')
const gardenSubmenu = require('./gardenSubmenu')
// 花园游戏三级按钮：软件三级卡片（养护/选地/兑换/种植）→ QQ 子菜单键盘
const gardenGameSubmenu = require('./gardenGameSubmenu')
const childSubmenu = require('./childSubmenu')

// ── 归一化 ──────────────────────────────────────────────
// 仅做「去前导 /、trim、小写」三项；中文字符不受影响，原串其余内容全部保留。
// 归一化值用于匹配；原始串在 matchCommand 取 arg 时仍按原大小写保留。
function normalize(text) {
  let v = String(text == null ? '' : text).trim()
  while (v.charAt(0) === '/') v = v.slice(1)
  return v.trim().toLowerCase()
}

// ── 命令精确索引（先主名后别名，大小写无关） ──────────────
const byExact = new Map()
for (const d of COMMAND_DEFS) {
  const k = normalize(d.n)
  if (k && !byExact.has(k)) byExact.set(k, d)
}
for (const d of COMMAND_DEFS) {
  for (const a of (Array.isArray(d.a) ? d.a : [])) {
    const k = normalize(a)
    if (k && !byExact.has(k)) byExact.set(k, d)
  }
}

// ── 内置默认槽位别名（help/h/menu/ping 等也能命中第 4 级） ──
const DEFAULT_SLOT_ALIASES = {
  h: '帮助', help: '帮助',
  menu: '菜单', 功能: '菜单', 功能菜单: '菜单',
  ping: '在线'
}
function _defaultSlot(key) {
  return DEFAULT_SLOT_ALIASES[key] || key
}

// ── API ─────────────────────────────────────────────────

/** 真实计数：命令 / 键盘 / 别名 / 分类 / 磁贴 / 槽位 */
function stats() {
  return {
    commands: COMMAND_DEFS.length,
    withKeyboard: COMMAND_DEFS.filter(d => d.k).length,
    aliases: COMMAND_DEFS.reduce((n, d) => n + (Array.isArray(d.a) ? d.a.length : 0), 0),
    categories: menu.MENU_CATEGORIES.length,
    tiles: tools.ALL_ITEMS.length,
    slots: menu.KNOWN_CMD_SLOTS.length
  }
}

/** 在 COMMAND_DEFS 里按 n 与 a 精确匹配；带参数时先全串再退化首词，返回 arg */
function matchCommand(text) {
  const raw = String(text == null ? '' : text)
  const norm = normalize(raw)
  if (!norm) return null

  // ① 全串匹配（覆盖「菜单 花园助手」这类含空格的主名）
  let def = byExact.get(norm)
  if (def) return _cmdResult(def)

  // ② 退化到首词匹配；arg 用归一化前的原始串，保留原大小写
  const head = norm.split(/\s+/)[0]
  def = byExact.get(head)
  if (!def) return null
  const rawTrimmed = raw.trim().replace(/^\/+/, '').trim()
  const parts = rawTrimmed.split(/\s+/)
  const arg = parts.length > 1 ? parts.slice(1).join(' ') : ''
  return _cmdResult(def, arg)
}

function _cmdResult(def, arg) {
  const out = {
    name: def.n,
    aliases: Array.isArray(def.a) ? def.a.slice() : [],
    desc: def.d,
    module: def.m,
    reply: def.r,
    keyboard: def.k || null,
    source: 'command_defs'
  }
  if (arg !== undefined) out.arg = arg
  return out
}

/** 4 条内置默认（帮助 / 菜单 / 在线 / 分享链接），{nick} 由 lookupTemplate 统一替换 */
function builtinDefaults(nick) {
  return menu.builtinDefaults(nick)
}

// 查库 helper：只用 findOne（内存模式兼容），且不回退系统机器人
async function _findOne(db, name, query) {
  if (!db || typeof db.collection !== 'function') return null
  return await db.collection(name).findOne(query)
}

// ── 主菜单 slot 集合（含别名）─────────────────────────────────────────
// 主菜单命令的按钮 = QQ 一级功能入口，必须与命令库「菜单视图」的一级排列
// （bot_config.command_order_override.moduleOrder）实时一致。
// 🚨 修复（2026-11-16）：此前只在 ④ builtin_default 与 matchCommand 分支应用 moduleOrder，
//    若 custom_commands 里存在「帮助 / 菜单」自定义行（编辑主菜单文字时落库），
//    ① 命中后直接返回其固化键盘，改序永远不生效。现统一在收尾处覆盖，任何层命中都跟随。
const MAIN_MENU_SLOTS = new Set(['帮助', '菜单', 'h', 'help', 'menu', '功能', '功能菜单'])

// 花园助手二级菜单 slot（2026-11-17）：与主菜单同类根因——若 custom_commands 里
// 存在「菜单 花园助手」自定义行（编辑二级菜单文字时落库），① 命中后直接返回其固化
// 的旧 9 钮键盘，③ 的 gardenKeyboardForBot 投影因 if(!reply) 永远跳过，软件里改顺序 /
// 增删 / 改名一律不跟。现统一在 finalize 收尾处按软件命令库投影，任何层命中都跟随。
const GARDEN_MENU_SLOTS = new Set(['菜单 花园助手', '花园助手'])

// 花园游戏三级菜单 slot（2026-11-17）：QQ 点「🌻 花园游戏」走 ③ 静态链的 else 分支，
// 用 commandDefs 写死的 9 钮 + childSubmenu 追加，与软件三级 4 张卡片不一致。
// 统一在 finalize / ③ 分支持按软件三级卡片投影，绕开固化键盘。
const GARDEN_GAME_SLOTS = new Set(['菜单 花园游戏', '花园游戏'])

/**
 * 严格按 4 级优先级链查模板：
 *   ① custom_commands{name=slot} ② command_overrides{key='builtin:'+slot,type='builtin_override'}
 *   ③ md_templates{slot} ④ builtinDefaults
 * 每层命中即返回 { content, keyboard, _source }，并对 content 做 {nick} 替换。
 * ctx.botAppId 作为隔离字段并入所有查询，绝不回退到系统机器人。
 */
async function lookupTemplate(db, slot, ctx) {
  const c = ctx || {}
  const nick = c.nick || ''
  const botAppId = c.botAppId
  const key = String(slot == null ? '' : slot).trim()
  if (!key) return null

  const scope = botAppId ? { botAppId } : {}
  const applyNick = (content) => {
    const s = typeof content === 'string' ? content : String(content == null ? '' : content)
    return nick ? s.replace(/\{nick\}/g, nick) : s
  }
  // 统一收尾：主菜单命令的按钮一律按 moduleOrder 动态生成，覆盖任何一层固化的旧键盘。
  // 花园助手二级菜单同理：任何层命中都按软件命令库重建键盘，绕开 custom_commands 固化。
  // 读库 / 排序异常时保留原键盘（fail-safe，绝不把菜单打空）。
  const finalize = async (out) => {
    if (!out || !db) return out
    if (MAIN_MENU_SLOTS.has(key)) {
      try { out.keyboard = await mainMenuKeyboardForBot(db, c) } catch (e) { /* 退回原键盘 */ }
    } else if (GARDEN_MENU_SLOTS.has(key)) {
      try {
        const projected = await gardenKeyboardForBot(db, c, out.keyboard || keyboardFor(key))
        if (projected) out.keyboard = projected
      } catch (e) { /* 退回原键盘 */ }
    } else if (GARDEN_GAME_SLOTS.has(key)) {
      try {
        const projected = await gardenGameKeyboardForBot(db, c, out.keyboard || keyboardFor(key))
        if (projected) out.keyboard = projected
      } catch (e) { /* 退回原键盘 */ }
    }
    return out
  }

  // ① custom_commands（最高优先级；enabled===false 视为停用，整体不触发）
  // refInherited===true：软件命令库把 contentRef 继承显示的内容原样保存的行
  // （编辑「菜谱分类」未改文本 → 继承「菜谱大全」卡落库）。这不是用户自定义文案，
  // 只 inherit 显示物化；QQ 端必须让位给动态接管链（菜谱分类树 / 向导卡等），
  // 否则静态父卡在最高优先级截胡，分类按钮 / 向导流程全部消失（2026-11-19 截图事故）。
  const cc = await _findOne(db, 'custom_commands', Object.assign({ name: key }, scope))
  if (cc && cc.reply) {
    if (cc.enabled === false) return null
    if (cc.refInherited === true) return null
    return finalize({ content: applyNick(cc.reply), keyboard: cc.keyboard || null, _source: 'custom_command' })
  }
  // 星座配对「第一步 → 第二步」动态选择页（2026-11-13）：用户点第一个星座后，
  // 按唯一真源动态生成第二步键盘；纯函数、零写库、零会话状态，非法文本返回 null。
  // 放在 custom_commands 之后，用户若自建同名行仍优先，优先级链不变。
  const pairStep = constellation.pairStep1Page(key)
  if (pairStep) {
    return {
      content: applyNick(pairStep.content), keyboard: pairStep.keyboard,
      _source: 'constellation_pair_step1'
    }
  }

  // ② command_overrides / builtin_override
  const ov = await _findOne(db, 'command_overrides', Object.assign({
    key: 'builtin:' + key, type: 'builtin_override'
  }, scope))
  if (ov && ov.reply) {
    return finalize({ content: applyNick(ov.reply), keyboard: ov.keyboard || null, _source: 'builtin_override' })
  }

  // ③ md_templates
  const md = await _findOne(db, 'md_templates', Object.assign({ slot: key }, scope))
  if (md && md.content) {
    return finalize({ content: applyNick(md.content), keyboard: md.keyboard || null, _source: 'md_template' })
  }

  // ④ 内置默认（主菜单键盘收尾统一由 finalize 按 moduleOrder 覆盖）
  const d = builtinDefaults(nick)[_defaultSlot(key)]
  if (d) {
    const content = (typeof d === 'object' && d !== null) ? d.content : String(d)
    const keyboard = (typeof d === 'object' && d !== null) ? (d.keyboard || null) : null
    return finalize({ content: applyNick(content), keyboard, _source: 'builtin_default' })
  }
  return null
}

/** 从原始输入提取分类 cmd（去前导 / 与「菜单 」前缀，取首词） */
function _categoryCmd(raw) {
  let v = normalize(raw)
  if (v === '菜单' || v === 'menu') return null
  if (v.indexOf('菜单 ') === 0) v = v.slice(3).trim()
  return v.split(/\s+/)[0]
}

/**
 * 组合解析：① lookupTemplate ② matchCommand(r + k) ③ 菜单分类 md ④ null（调用方兜底）
 * 返回统一结构 { content, keyboard, _source, matched?, arg? }
 */
async function resolve(text, db, ctx) {
  const c = ctx || {}
  const raw = String(text == null ? '' : text).trim()

  // ① 模板链（slot 用归一化全串）
  const slot = normalize(raw)
  const tpl = await lookupTemplate(db, slot, c)
  if (tpl) return Object.assign({}, tpl, { matched: slot })

  // ② 命令库默认回复与官方键盘
  const cmd = matchCommand(text)
  if (cmd) {
    const out = {
      content: cmd.reply,
      keyboard: cmd.keyboard,
      _source: 'command_defs',
      matched: cmd.name
    }
    if (cmd.arg !== undefined) out.arg = cmd.arg
    // 主菜单命令（菜单 / 帮助）的键盘是 15 钮主菜单，应用命令库「模块排序」覆盖
    if ((cmd.name === '菜单' || cmd.name === '帮助') && out.keyboard && db) {
      try { out.keyboard = await mainMenuKeyboardForBot(db, c) } catch (e) { /* 退回静态键盘 */ }
    }
    return out
  }

  // ③ 菜单分类富卡片
  const cat = categoryByCmd(_categoryCmd(raw))
  if (cat) {
    let keyboard = cat.keyboard
    // 真链路：命令库该模块页设的列数 → QQ 子菜单跟着排（按模块 id 读取覆盖）
    try {
      const botAppId = (c && (c.botAppId || c.appId)) || ''
      const colsByPath = await readCommandCols(db, botAppId)
      const moduleId = (menu.MAIN_L1_MODULE_ID && menu.MAIN_L1_MODULE_ID[cat.cmd]) || cat.cmd
      const override = colsByPath[String(moduleId)]
      if (override && keyboard) keyboard = reflowKeyboardToCols(keyboard, override)
    } catch (e) { /* 读取/重排失败退回原键盘，绝不打空 */ }
    return {
      content: cat.md,
      keyboard: keyboard,
      _source: 'menu_category',
      matched: cat.cmd
    }
  }

  // ④ 交给调用方兜底
  return null
}

/** 主菜单 Markdown（用 menuCatalog 的 md 拼装，逐字一致） */
function helpText() {
  const d = builtinDefaults()['菜单']
  return (typeof d === 'object' && d !== null) ? d.content : String(d)
}

// ── 命令库「模块排序」覆盖 → QQ 主菜单 15 钮键盘 ──────────────────────
// 读取当前机器人自己的 command_order_override.moduleOrder（按 botAppId 隔离，
// 与命令库 command/reorder_modules 写入同一份数据），再用 menuCatalog 重排主菜单键盘。
// 任何异常都退回静态默认键盘，绝不因读库失败把主菜单打空。
async function readMainMenuOrder(db, botAppId) {
  if (!db || !botAppId) return { moduleOrder: [], disabled: [], ownerUserId: '' }
  try {
    const row = await db.collection('bot_config').findOne({
      botAppId: String(botAppId), type: 'command_order_override'
    })
    return {
      moduleOrder: (row && Array.isArray(row.moduleOrder)) ? row.moduleOrder : [],
      // 被停用 / 拖入模板库的一级内置模块集合，QQ 主菜单据此剔除（与命令库「移出」同步）
      disabled: (row && Array.isArray(row.disabledModules)) ? row.disabledModules : [],
      // 带回 ownerUserId 供 bot_modules / custom_commands 按 {ownerUserId, botAppId} 双键收窄
      ownerUserId: (row && row.ownerUserId) ? String(row.ownerUserId) : ''
    }
  } catch (e) { return { moduleOrder: [], disabled: [], ownerUserId: '' } }
}

/** 启用中的用户自建模块（bot_modules）→ QQ 主菜单一级按钮节点（顺序跟 moduleOrder）。 */
async function readUserModulesForMenu(db, botAppId, ownerUserId) {
  if (!db || !botAppId) return []
  try {
    const q = { botAppId: String(botAppId) }
    if (ownerUserId) q.ownerUserId = String(ownerUserId)
    let rows = []
    try { rows = await db.collection('bot_modules').find(q).toArray() }
    catch (e) { rows = [] }
    const seen = new Set()
    const out = []
    for (const m of (rows || [])) {
      if (!m || !m.id || m.enabled === false) continue
      const id = String(m.id)
      if (seen.has(id)) continue
      seen.add(id)
      out.push({ id, name: String(m.name || id), icon: String(m.icon || '📁'), cmdName: String(m.cmdName || '') })
    }
    return out
  } catch (e) { return [] }
}

/**
 * 读取内置一级模块的自定义触发口令：moduleId → cmdName（module_override[id].cmdName）。
 * 按 botAppId 隔离，异常返回空对象（= 全部用默认口令，零回归）。
 */
async function readModuleCmdNames(db, botAppId) {
  if (!db || !botAppId) return {}
  try {
    const row = await db.collection('bot_config').findOne({ botAppId: String(botAppId), type: 'module_override' })
    const ov = (row && row.overrides) || {}
    const out = {}
    for (const id in ov) {
      const v = String((ov[id] && ov[id].cmdName) || '').trim()
      if (v) out[id] = v
    }
    return out
  } catch (e) { return {} }
}

/**
 * 读取 command_tree_override 文档：先按 botAppId 查 command_order_override 行，
 * 带出 ownerUserId 再收窄树文档，避免同一 bot 多管理员时 findOne 命中别人的树（D 点）。
 * 网关 ctx 无 ownerUserId 上下文，但 order 行自带 —— 与 readCommunityState:577 同一标准模式。
 * 异常 / order 行无 owner 时退回纯 botAppId（零回归）。
 */
async function readTreeRowForBot(db, botAppId) {
  if (!db || !botAppId) return null
  try {
    const oq = { botAppId: String(botAppId), type: 'command_order_override' }
    const orow = await db.collection('bot_config').findOne(oq)
    const q = { botAppId: String(botAppId), type: 'command_tree_override' }
    if (orow && orow.ownerUserId) q.ownerUserId = String(orow.ownerUserId)
    return await db.collection('bot_config').findOne(q)
  } catch (e) { return null }
}

/**
 * 文件夹式嵌套的一级模块 id 集合（command_tree_override.moduleParents 的键）。
 * 这些模块已被拖到别的一级节点下，必须从 QQ 主菜单键盘剔除，否则 15 钮硬上限被撑破。
 * D 点：树文档按 order 行 ownerUserId 收窄读取（readTreeRowForBot）。
 * C 点：模块与其父都必须处于激活态才纳入嵌套剔除；父被停用/删除时子模块应回退根级可见，
 *       与 command/list:550-551 的 activeModIds 校验同口径，避免「软件里回退可见、QQ 端彻底消失」。
 *
 * @param {Set<string>} [activeIds] 当前激活的一级模块 id 集合（内置启用 + 自建启用）。
 *   不传时退回旧行为（仅按 moduleParents 有值过滤），保持老调用方零变化。
 */
async function readNestedModules(db, botAppId, activeIds) {
  if (!db || !botAppId) return []
  try {
    const row = await readTreeRowForBot(db, botAppId)
    const mp = (row && row.moduleParents && typeof row.moduleParents === 'object') ? row.moduleParents : {}
    const keys = Object.keys(mp).filter(k => !!mp[k])
    if (!activeIds || !(activeIds instanceof Set) || activeIds.size === 0) return keys
    // 子模块自身与父模块都必须激活；父 id 不在激活集（停用/删除/legacy 消失）⇒ 子回退根级，不再剔除。
    return keys.filter(k => activeIds.has(String(k)) && activeIds.has(String(mp[k])))
  } catch (e) { return [] }
}

/** QQ 主菜单键盘（命令库模块排序 + 停用覆盖 + 用户自建模块同步生效版）；异常退回默认序。 */
async function mainMenuKeyboardForBot(db, ctx) {
  const botAppId = (ctx && (ctx.botAppId || ctx.appId)) || ''
  const { moduleOrder, disabled, ownerUserId } = await readMainMenuOrder(db, botAppId)
  const userMods = await readUserModulesForMenu(db, botAppId, ownerUserId)
  const cmdNameById = await readModuleCmdNames(db, botAppId)
  // C 点：构造当前激活的一级模块 id 集合，供嵌套剔除做 active 校验。
  // 内置：MAIN_L1_MODULE_ID 全量去掉 disabled；自建：readUserModulesForMenu 已过滤 enabled。
  const disabledSet = new Set(disabled || [])
  const activeIds = new Set()
  const idMap = menu.MAIN_L1_MODULE_ID || {}
  for (const k in idMap) {
    const mid = String(idMap[k] || '')
    if (mid && !disabledSet.has(mid)) activeIds.add(mid)
  }
  for (const u of (userMods || [])) if (u && u.id) activeIds.add(String(u.id))
  const nested = await readNestedModules(db, botAppId, activeIds)
  // 主菜单键盘跟随命令库「菜单视图」根级列数（bot_config.command_cols.__root__），
  // 与子菜单 readCommandCols 同源；不传 / 读库异常 → menuCatalog 回退 3 列，零回归。
  let rootCols = 0
  try { rootCols = (await readCommandCols(db, botAppId))['__root__'] } catch (e) { /* 退回默认 3 列 */ }
  return menu.mainMenuKeyboardForOrder(moduleOrder, disabled, userMods, cmdNameById, nested, rootCols)
}

/**
 * 把「用户自定义的一级按钮触发口令」归一化回原始口令，使点击后仍能命中原有功能。
 * 场景：用户把「群聊助手」一级按钮的命令名改成「我的群」，QQ 按钮 data 变成「我的群」，
 *       若不匹配回「菜单 群工具」则 matchCommand 落空 → 解答疑/AI 兜底，点了没反应。
 * 映射来源：① 内置模块 module_override[id].cmdName → 该模块 MAIN_MENU_L1 原始 data；
 *           ② 自建模块 bot_modules.cmdName → 该模块名（userModuleMenuForBot 按模块名命中）。
 * 只做「整串精确命中」的替换，未命中 / 读库异常一律原样返回，绝不劫持普通聊天。
 */
async function resolveCustomCmd(db, ctx, text) {
  const raw = String(text == null ? '' : text).trim()
  if (!raw || !db) return raw
  const botAppId = (ctx && (ctx.botAppId || ctx.appId)) || ''
  if (!botAppId) return raw
  const key = normalize(raw)
  try {
    // 🛡️ 用户命令优先（2026-11-17 真库 bug 修复）：若原始口令本身已命中用户自己配的
    // 自定义命令 / 覆盖 / 模板，则绝不归一化——否则会把用户配的同名命令劫持成原始一级菜单。
    // 真库实证：用户把「群聊助手」一级按钮 cmdName 改成「群工具」，且 custom_commands
    // 里有一条 name=「群工具」的自定义命令（带了用户配的二级键盘）。点击按钮发出「群工具」
    // 本应命中该自定义命令，却被无条件归一化成「菜单 群工具」→ 退化首词命中「菜单」→ 回主菜单。
    // 只有「内置默认（builtin_default）」不算用户自定义，仍走归一化，避免与内置槽位冲突。
    try {
      const userHit = await lookupTemplate(db, raw, ctx)
      if (userHit && (userHit._source === 'custom_command' || userHit._source === 'builtin_override' || userHit._source === 'md_template')) {
        return raw
      }
    } catch (e) { /* 探测失败不阻断归一化，继续下面的兜底映射 */ }

    // ① 内置模块：cmdName → 原始 data
    const row = await db.collection('bot_config').findOne({ botAppId: String(botAppId), type: 'module_override' })
    const ov = (row && row.overrides) || {}
    const id2cmd = menu.MAIN_L1_MODULE_ID || {}
    for (const id in ov) {
      const cn = normalize((ov[id] && ov[id].cmdName) || '')
      if (!cn || cn !== key) continue
      // 由 moduleId 反查 cmd，再取 MAIN_MENU_L1 原始 data（与 commands.js#moduleOpenData 同口径）
      let cmd = null
      for (const k in id2cmd) { if (id2cmd[k] === id) { cmd = k; break } }
      const node = cmd ? (menu.MAIN_MENU_L1 || []).find(n => n.cmd === cmd) : null
      const original = node && node.data ? String(node.data) : cmd
      if (original) return original
    }
    // ② 自建模块：cmdName → 模块名（原 data）。按 botAppId 读，异常也不影响内置结果。
    try {
      const oc = await db.collection('bot_config').findOne({ botAppId: String(botAppId), type: 'command_order_override' })
      const q = { botAppId: String(botAppId) }
      if (oc && oc.ownerUserId) q.ownerUserId = String(oc.ownerUserId)
      const mods = await db.collection('bot_modules').find(q).toArray()
      const hit = (mods || []).find(m => m && m.enabled !== false && normalize((m && m.cmdName) || '') === key)
      if (hit && hit.name) return String(hit.name)
    } catch (e) { /* 自建模块映射失败不影响内置映射 */ }
  } catch (e) { /* 读库异常：原样返回 */ }
  return raw
}

/**
 * 用户自建模块子菜单（QQ 端点击「星座助手」等自建一级按钮的落点）：
 * 『菜单 X』/ 裸模块名 / 模块 id → bot_modules 找启用模块，再取其 custom_commands
 * 生成 md + 官方键盘（每行 3 钮）。任何一步失败返回 null，绝不劫持既有链路。
 */
async function userModuleMenuForBot(db, ctx, text) {
  if (!db) return null
  const botAppId = (ctx && (ctx.botAppId || ctx.appId)) || ''
  if (!botAppId) return null
  const raw = String(text == null ? '' : text).trim()
  if (!raw) return null
  let v = normalize(raw)
  if (v.indexOf('菜单 ') === 0) v = v.slice(3).trim()
  const key = v.split(/\s+/)[0]
  if (!key) return null
  try {
    const row = await db.collection('bot_config').findOne({
      botAppId: String(botAppId), type: 'command_order_override'
    })
    const q = { botAppId: String(botAppId) }
    if (row && row.ownerUserId) q.ownerUserId = String(row.ownerUserId)
    let mods = []
    try { mods = await db.collection('bot_modules').find(q).toArray() }
    catch (e) { mods = [] }
    // 去掉前导 emoji / 空白再比对一次，兼容「🔮 星座助手」与「星座助手」两种写法
    const plain = (s) => String(s || '').replace(/^[^\u4e00-\u9fa5A-Za-z0-9]+/, '').trim()
    const keyPlain = plain(key)
    // 一级按钮的 data 常是「emoji + 空格 + 名称」（如「✍️ 藏头诗创作」）：
    // 只取首词会得到纯 emoji，keyPlain 为空 ⇒ 永远匹配不到模块，点一级按钮没反应。
    // 整串去前导 emoji 后再比对一次，兼容「✍️ 藏头诗创作」/「藏头诗创作」/
    // 「菜单 藏头诗创作」三种写法；对不带 emoji 的既有模块只是多一次等价比对，零回归。
    const fullPlain = plain(v)
    // 🚨 2026-11-16：模块菜单只认「整串就是模块名」；首词后面还带实词时是查询指令，
    //    绝不能按首词命中模块介绍页——否则历史裸名「生肖运势」会把真调串
    //    「生肖运势 牛 今日」抢先吃掉，pluginMessage.claim 永远收不到，用户只看到介绍页。
    //    点一级按钮 data=完整模块名（如「🐲 生肖运势馆」/「✍️ 藏头诗创作」）仍走 fullPlain 命中，
    //    「菜单 X」剥前缀后 key 即整串也照常命中，零回归。
    const rest = v.slice(key.length).trim()
    const exactOnly = !!rest
    const mod = (mods || []).find(m => m && m.enabled !== false && (
      String(m.id) === (exactOnly ? v : key) ||
      String(m.name || '') === (exactOnly ? v : key) ||
      (keyPlain && !exactOnly && plain(m.name) === keyPlain) ||
      (fullPlain && plain(m.name) === fullPlain)
    ))
    if (!mod) return null
    let cmds = []
    try { cmds = await db.collection('custom_commands').find(q).toArray() }
    catch (e) { cmds = [] }
    // 藏头诗 / 毒鸡汤 / 生肖运势 / 网络热词榜四个模块各有 20 行二~四级命令
    // （parent 链最深 4 级）：QQ 子菜单只展示 parent==='' 的 4 个 L2 顶层按钮，
    // L3 / L4 由各层 keyboard 逐级下钻，避免 20 个按钮一次性平铺挤爆 5 行上限。
    // 按 STANDBY_ID 分派 isTop，其它用户模块（含星座）行为一字不变。
    const isTop = String(mod.id) === acrostic.STANDBY_ID ? acrostic.isTopLevel
      : String(mod.id) === poisonSoup.STANDBY_ID ? poisonSoup.isTopLevel
        : String(mod.id) === zodiac.STANDBY_ID ? zodiac.isTopLevel
          : String(mod.id) === hotWords.STANDBY_ID ? hotWords.isTopLevel
            : null
    const items = (cmds || [])
      .filter(c => c && String(c.module || '') === String(mod.id) && c.enabled !== false &&
        (!isTop || isTop(c)))
      .map(c => ({ label: String(c.label || c.name || ''), data: String(c.data || c.name || '') }))
      .filter(x => x.label)
    // 星座助手「半生成态」只读兜底（2026-11-13）：一级按钮已建但二级命令 0 行时，
    // 按唯一真源 spec 出子菜单，保证 QQ 端仍能进入并使用两个星座插件。零写入、零编造；
    // 判定用「原始行数」，用户主动停用 / 收入模板库（行仍在）时绝不复活，也不影响其它模块。
    const rawForMod = (cmds || []).filter(c => c && String(c.module || '') === String(mod.id))
    if (!rawForMod.length && String(mod.id) === constellation.STANDBY_ID) {
      const fallback = constellation.spec.commands.map(c => ({
        label: String(c.label || c.name || ''), data: String(c.data || c.name || '')
      })).filter(x => x.label)
      if (fallback.length) items.push(...fallback)
    }
    // 藏头诗「半生成态」只读兜底：与星座同口径，一级按钮已建但 custom_commands
    // 该模块 0 行时，按唯一真源只出 4 个 L2 顶层按钮。零写入、零编造；
    // 判定用「原始行数」，用户主动停用 / 收入模板库（行仍在）时绝不复活。
    if (!rawForMod.length && String(mod.id) === acrostic.STANDBY_ID) {
      const acFallback = acrostic.spec.commands.filter(acrostic.isTopLevel).map(c => ({
        label: String(c.label || c.name || ''), data: String(c.data || c.name || '')
      })).filter(x => x.label)
      if (acFallback.length) items.push(...acFallback)
    }
    // 毒鸡汤「半生成态」只读兜底：同上，只出 4 个 L2 顶层按钮。零写入、零编造，
    // 绝不复活用户主动停用 / 收入模板库的行。
    if (!rawForMod.length && String(mod.id) === poisonSoup.STANDBY_ID) {
      const psFallback = poisonSoup.spec.commands.filter(poisonSoup.isTopLevel).map(c => ({
        label: String(c.label || c.name || ''), data: String(c.data || c.name || '')
      })).filter(x => x.label)
      if (psFallback.length) items.push(...psFallback)
    }
    // 生肖运势「半生成态」只读兜底：同上，只出 4 个 L2 顶层按钮。零写入、零编造，
    // 绝不复活用户主动停用 / 收入模板库的行。
    if (!rawForMod.length && String(mod.id) === zodiac.STANDBY_ID) {
      const zFallback = zodiac.spec.commands.filter(zodiac.isTopLevel).map(c => ({
        label: String(c.label || c.name || ''), data: String(c.data || c.name || '')
      })).filter(x => x.label)
      if (zFallback.length) items.push(...zFallback)
    }
    // 网络热词榜「半生成态」只读兜底：同上，只出 4 个 L2 顶层按钮。零写入、零编造，
    // 绝不复活用户主动停用 / 收入模板库的行。
    if (!rawForMod.length && String(mod.id) === hotWords.STANDBY_ID) {
      const hFallback = hotWords.spec.commands.filter(hotWords.isTopLevel).map(c => ({
        label: String(c.label || c.name || ''), data: String(c.data || c.name || '')
      })).filter(x => x.label)
      if (hFallback.length) items.push(...hFallback)
    }
    if (!items.length) return null
    // 子菜单按钮矩阵：默认每行 2 个（与一级主菜单 2026-09-12 改 2 列、命令库 2 列一致的口径，
    // 按钮文字不被截断）。QQ 内联键盘上限 5 行 —— 超过 8 个按钮（4 行 + 末行返回主菜单会超 5 行）
    // 的模块回退 3 列以不超限；其余默认 2 列。
    // 真链路：命令库该模块页设的列数优先（按模块 id 读取覆盖），超限自动提升到 ≤5 行。
    const colsByPath = await readCommandCols(db, botAppId)
    const cols = resolveSubmenuCols(items.length, colsByPath[String(mod.id)])
    const rows = []
    for (let i = 0; i < items.length; i += cols) {
      rows.push(items.slice(i, i + cols).map(x => ({ label: x.label, data: x.data, enter: true })))
    }
    const name = String(mod.name || mod.id)
    const icon = String(mod.icon || '📁')
    const desc = String(mod.desc || '')
    const md = ['# ' + icon + ' ' + name, '', desc || '（未填写模块说明）', '', '👇 点下方按钮使用'].join('\n')
    return { content: md, keyboard: toOfficialKeyboard(rows), name, _source: 'user_module' }
  } catch (e) { return null }
}

// ── 命令库「二级按钮」顺序 / 增删覆盖 → QQ「同城助手」子菜单键盘 ──────────
// 与一级 readMainMenuOrder 同源：bot_config.command_order_override（按 botAppId 隔离）。
// 覆盖文档里带 ownerUserId 时一并用它查 custom_commands，避免同一 bot 多管理员串数据。
// 任何一步失败都回退静态键盘：宁可暂时不跟序，也绝不把子菜单打空。
async function readCommunityState(db, botAppId) {
  if (!db || !botAppId) return null
  try {
    const row = await db.collection('bot_config').findOne({
      botAppId: String(botAppId), type: 'command_order_override'
    })
    const q = { botAppId: String(botAppId) }
    if (row && row.ownerUserId) q.ownerUserId = String(row.ownerUserId)
    let customs = []
    try { customs = await db.collection('custom_commands').find(q).toArray() }
    catch (e) { customs = [] }
    // 文件夹式拖拽的父子层级覆盖：与主菜单 / 同城 / 花园子菜单同一份状态读取，
    // 无覆盖时 children 为空 ⇒ 三个 project 行为逐字不变。
    let tree = { parents: {}, children: [] }
    try {
      const tq = { botAppId: String(botAppId), type: 'command_tree_override' }
      if (row && row.ownerUserId) tq.ownerUserId = String(row.ownerUserId)
      const trow = await db.collection('bot_config').findOne(tq)
      if (trow) tree = {
        parents: (trow.parents && typeof trow.parents === 'object') ? trow.parents : {},
        children: Array.isArray(trow.children) ? trow.children : []
      }
    } catch (e) { /* 无层级覆盖：零影响 */ }
    return { override: row || null, customs: customs, tree: tree }
  } catch (e) { return null }
}

/** QQ「同城助手」二级键盘（命令库二级顺序 / 增删覆盖生效版）；异常回退静态默认键盘。 */
async function communityKeyboardForBot(db, ctx, baseKeyboard) {
  if (!baseKeyboard) return null
  const botAppId = (ctx && (ctx.botAppId || ctx.appId)) || ''
  const st = await readCommunityState(db, botAppId)
  if (!st) return baseKeyboard
  try {
    const kb = communitySubmenu.project(baseKeyboard, st.override, st.customs, st.tree)
    return reflowOfficialToCols(kb, await colOverrideFor(db, botAppId, 'menu_community'))
  }
  catch (e) { return baseKeyboard }
}

// ── 命令库「花园助手」二级卡片 → QQ「🌸 花园助手」子菜单键盘 ──────────
// 与同城助手共用同一份状态读取（bot_config.command_order_override + custom_commands，
// 按 botAppId 隔离）。差别是花园助手的静态 9 钮键盘与软件 15 张二级卡片本来就不
// 一致，所以 gardenSubmenu 以软件卡片清单为真源生成键盘，顺序 / 隐藏 / 新增 / 改名
// 全部跟随；无覆盖时也生成与软件一致的默认态。异常一律回退静态键盘。
async function gardenKeyboardForBot(db, ctx, baseKeyboard) {
  if (!baseKeyboard) return null
  const botAppId = (ctx && (ctx.botAppId || ctx.appId)) || ''
  const st = await readCommunityState(db, botAppId)
  if (!st) return baseKeyboard
  try {
    const kb = gardenSubmenu.project(baseKeyboard, st.override, st.customs, st.tree)
    return reflowOfficialToCols(kb, await colOverrideFor(db, botAppId, 'menu_garden'))
  }
  catch (e) { return baseKeyboard }
}

// ── 命令库「花园游戏」三级卡片 → QQ「🌻 花园游戏」子菜单键盘 ──────────
// 与二级共用 readCommunityState（order_override + custom_commands + tree，按 bot 隔离）。
// 三级只认 parent=花园游戏 的卡片，以软件卡片清单为真源生成键盘（替换而非追加）。
// 异常 / 无 db 一律回退静态 9 钮键盘，绝不打空线上。
async function gardenGameKeyboardForBot(db, ctx, baseKeyboard) {
  if (!baseKeyboard) return null
  const botAppId = (ctx && (ctx.botAppId || ctx.appId)) || ''
  const st = await readCommunityState(db, botAppId)
  if (!st) return baseKeyboard
  try {
    const kb = gardenGameSubmenu.project(baseKeyboard, st.tree, st.customs, st.override)
    return reflowOfficialToCols(kb, await colOverrideFor(db, botAppId, 'menu_garden'))
  }
  catch (e) { return baseKeyboard }
}

/**
 * QQ 父卡片子键盘（文件夹式拖拽生效版）：软件里把 A 拖到 B 下后，B 的键盘要能看到 A。
 * 没有层级覆盖时原键盘逐字不变；异常 / 读库失败也原样回退，绝不把线上键盘打空。
 * 只按 botAppId 读（与 readMainMenuOrder 同口径），网关无 ownerUserId 上下文。
 */
/**
 * 读取时重算 moduleChild 的 data/label（真源：内置映射 / bot_modules）。
 * 历史拖拽把父节点 id 误写成子按钮 data（如「趋吉避凶」），读取时按 childModule
 * 重新解析为「星座助手 / 周公解梦」这类规范口令，保证点得开、标签不重复父名。
 * 读库异常 / 解析不到时保留原值（fail-safe，不恶化线上）。
 */
async function normalizeModuleChildren(db, botAppId, children) {
  let mods = []
  try {
    mods = await db.collection('bot_modules').find({ botAppId: String(botAppId) }).toArray()
  } catch (e) { mods = [] }
  const id2cmd = menu.MAIN_L1_MODULE_ID || {}
  const dataByCmd = {}
  for (const n of (menu.MAIN_MENU_L1 || [])) dataByCmd[n.cmd] = String(n.data || '')
  const builtinName = {}
  for (const k in id2cmd) {
    const node = (menu.MAIN_MENU_L1 || []).find(n => n.cmd === k)
    builtinName[id2cmd[k]] = node ? String(node.title || k) : k
  }
  const resolve = (id) => {
    const mid = String(id == null ? '' : id)
    let cmd = null
    for (const k in id2cmd) if (id2cmd[k] === mid) { cmd = k; break }
    const builtinData = cmd ? (dataByCmd[cmd] || cmd) : null
    const builtinLabel = builtinName[mid] || null
    const um = (mods || []).find(x => x && String(x.id) === mid)
    const customData = um ? (String(um.cmdName || '').trim() || String(um.name || '').trim()) : null
    const customLabel = um ? String(um.name || '').trim() : null
    return {
      data: builtinData || customData || null,
      label: builtinLabel || customLabel || null
    }
  }
  return (children || []).map(c => {
    if (!c || c.moduleChild !== true || !c.childModule) return c
    const r = resolve(c.childModule)
    const out = { ...c }
    if (r.data) out.data = r.data
    if (r.label) out.label = r.label
    // parentCmd 同理：自建父节点早期写成 id，重算成父模块口令/显示名
    if (c.parentKey) {
      const pr = resolve(c.parentKey)
      if (pr.data || pr.label) out.parentCmd = pr.label || pr.data
    }
    return out
  })
}

async function childKeyboardForBot(db, ctx, baseKeyboard, cmdName) {
  const botAppId = (ctx && (ctx.botAppId || ctx.appId)) || ''
  if (!db || !botAppId || !cmdName) return baseKeyboard
  try {
    // D 点：树文档按 order 行 ownerUserId 收窄读取（与主菜单 readNestedModules 同一份），
    // 避免同一 bot 多管理员时 findOne 命中别人的树，子键盘串数据。
    const row = await readTreeRowForBot(db, botAppId)
    const children = (row && Array.isArray(row.children)) ? row.children : []
    if (!children.length) return baseKeyboard
    // 读取时修正历史脏数据：早期拖拽把「父节点 id」误写进 moduleChild.data/label
    // （自建模块真源解析不到时回退成前端传的父 id），导致子按钮点不开 / 标签重复父名。
    // 这里按 childModule 真源重算 data/label，不改库、新数据同样走此口径，零副作用。
    const fixed = await normalizeModuleChildren(db, botAppId, children)
    return childSubmenu.project(baseKeyboard, fixed, cmdName)
  } catch (e) { return baseKeyboard }
}

// ── 命令库「模块子菜单列数」覆盖（2026-11-14 真链路）──────────────────────
// 命令库某页设几列，QQ 该模块子菜单就跟几列。落库字段：bot_config.type='command_cols'
// 的 colsByPath（键 = 模块 id，命令库模块顶级页 pageKey === moduleId，与前端 menuPageKey 对齐）。
// QQ 内联键盘硬上限 5 行 × 3 列；重排时若所选列数会让总行数超 5（含末行返回主菜单），
// 自动提升列数到物理可行的最小值（最多 3），既尊重用户意图又不被 QQ 拒收。
async function readCommandCols(db, botAppId) {
  if (!db || !botAppId) return {}
  try {
    const row = await db.collection('bot_config').findOne({ botAppId: String(botAppId), type: 'command_cols' })
    return (row && row.colsByPath && typeof row.colsByPath === 'object') ? row.colsByPath : {}
  } catch (e) { return {} }
}
// 根据按钮数 + 用户覆盖（1/2/3）得出最终列数；超限时提升列数到 ≤5 行。
function resolveSubmenuCols(n, override) {
  let cols = (override === 1 || override === 2 || override === 3) ? override : (n > 8 ? 3 : 2)
  let guard = 0
  // 5 行上限含末行返回主菜单：按钮行 ceil(n/cols) + 1（返回行）≤ 5 ⇒ ceil(n/cols) ≤ 4
  while (cols < 3 && Math.ceil(n / cols) + 1 > 5 && guard < 4) { cols++; guard++ }
  return cols
}
// 把写死的简写键盘按目标列数重排（保留按钮顺序，抽离末行「返回主菜单」并在末行补回）。
function reflowKeyboardToCols(rows, override, returnLabel, returnData) {
  if (!Array.isArray(rows)) return rows
  const rl = returnLabel || '⬅️ 返回主菜单'
  const rd = returnData || '帮助'
  const buttons = []
  let ret = null
  for (const r of rows) {
    for (const b of r) {
      if (!b) continue
      const isRet = String(b.data) === rd || String(b.label || '').indexOf('返回主菜单') >= 0
      if (isRet) ret = b
      else buttons.push(b)
    }
  }
  const cols = resolveSubmenuCols(buttons.length, override)
  const out = []
  for (let i = 0; i < buttons.length; i += cols) out.push(buttons.slice(i, i + cols))
  if (out.length < 5) out.push([ret || { label: rl, data: rd }])
  return out
}

// ── 官方结构键盘按命令库列数重排（2026-11-19 真链路）──────────────────
// gardenSubmenu / communitySubmenu / gardenGameSubmenu 三个动态投影模块内部写死
// COLS=3，命令库把某模块页设成两列时 QQ 仍回三列。本函数在这三个投影的出口
// 按 bot_config.command_cols 覆盖重排：保留按钮顺序，抽离末行「返回主菜单」，
// 遵守 QQ 5 行 × 3 列硬上限（功能钮 ceil(n/cols) ≤ 4 行，返回钮独占或并入末行）。
// 无合法覆盖 / 结构异常 → 原样返回，零回归。
function reflowOfficialToCols(kb, override) {
  if (!kb || !kb.content || !Array.isArray(kb.content.rows)) return kb
  const want = Number(override)
  if (want !== 1 && want !== 2 && want !== 3) return kb
  const buttons = []
  let back = null
  for (const r of kb.content.rows) {
    for (const b of ((r && r.buttons) || [])) {
      if (!b) continue
      const d = String((b.action && b.action.data) || '')
      const label = String((b.render_data && b.render_data.label) || '')
      if (!back && (d === '帮助' || label.indexOf('返回主菜单') >= 0)) { back = b; continue }
      buttons.push(b)
    }
  }
  // 钳制：按实际布局（下方返回钮在末行不满时并入末行）估算总行数，提升列数到物理可行的最小值。
  // 🚨 判据必须与实际布局一致：旧式 `ceil(n/cols)+1>5` 假设返回钮独占一行，
  // 于是 9 功能钮的「花园游戏」被算成 5+1=6 行超限，从用户设的 2 列强提到 3 列
  // （2026-11-19 截图：软件两列、QQ 三列）。真实布局会把返回并入末行，
  // 9+1=10 钮按 2 列正好 5 行，完全合法。改为把返回当普通钮一起计数。
  let cols = want
  let guard = 0
  const totalWithBack = buttons.length + (back ? 1 : 0)
  while (cols < 3 && Math.ceil(totalWithBack / cols) > 5 && guard < 4) { cols++; guard++ }
  const out = []
  for (let i = 0; i < buttons.length; i += cols) out.push({ buttons: buttons.slice(i, i + cols) })
  if (back) {
    const last = out[out.length - 1]
    if (last && last.buttons.length < cols) last.buttons.push(back)
    else out.push({ buttons: [back] })
  }
  return { content: { rows: out } }
}

// 读某模块页的列数覆盖（1/2/3），无配置返回 null；按 botAppId 隔离。
async function colOverrideFor(db, botAppId, moduleId) {
  try {
    const colsByPath = await readCommandCols(db, botAppId)
    const v = Number(colsByPath[String(moduleId)])
    return (v === 1 || v === 2 || v === 3) ? v : null
  } catch (e) { return null }
}

/** 从 MENU_CATEGORIES 找分类，返回其 md + keyboard */
function categoryByCmd(cmd) {
  const q = normalize(cmd)
  if (!q) return null
  const cat = menu.MENU_CATEGORIES.find(c =>
    normalize(c.cmd) === q || normalize(c.title) === q
  )
  if (!cat) return null
  return { md: cat.md, keyboard: cat.keyboard || null, cmd: cat.cmd, title: cat.title }
}

/**
 * 内置菜单分类子菜单（如「周公解梦」二级键盘）按命令库该模块页列数重排。
 * 与 userModuleMenuForBot 同源：读 bot_config.command_cols（按 botAppId 隔离），
 * 按模块 id（menu.MAIN_L1_MODULE_ID[cat.cmd]）取覆盖；无覆盖 / 异常时原键盘逐字不变。
 * 上限钳制在 reflowKeyboardToCols 内（5 行 × 3 列）。qqGateway 分类分支直调本函数。
 */
async function categoryKeyboardForBot(db, ctx, cat) {
  if (!cat || !cat.keyboard) return cat
  try {
    const botAppId = (ctx && (ctx.botAppId || ctx.appId)) || ''
    const colsByPath = await readCommandCols(db, botAppId)
    const moduleId = (menu.MAIN_L1_MODULE_ID && menu.MAIN_L1_MODULE_ID[cat.cmd]) || cat.cmd
    const override = colsByPath[String(moduleId)]
    if (override) return Object.assign({}, cat, { keyboard: reflowKeyboardToCols(cat.keyboard, override) })
  } catch (e) { /* 读取/重排失败退回原键盘，绝不打空 */ }
  return cat
}

/** 从 COMMAND_DEFS 的 k（官方）或 MENU_CATEGORIES.keyboard（简写）取键盘 */
function keyboardFor(slot) {
  const q = normalize(slot)
  if (!q) return null
  const def = byExact.get(q)
  if (def && def.k) return def.k
  const cat = menu.MENU_CATEGORIES.find(c =>
    normalize(c.cmd) === q || normalize(c.title) === q
  )
  if (cat && cat.keyboard) return cat.keyboard
  return null
}

/**
 * 简写键盘 → QQ 官方键盘。每行 ≤3 个、≤5 行，超出截断；按钮 id 稳定生成。
 * 官方结构（含 content.rows）原样透传。
 */
function toOfficialKeyboard(k) {
  if (!k) return null
  if (k.content && Array.isArray(k.content.rows)) return k
  if (!Array.isArray(k)) return null

  const rows = k.slice(0, 5).map((row, r) => ({
    buttons: (Array.isArray(row) ? row : []).slice(0, 3).map((b, c) => ({
      id: 'kb_' + (r + 1) + '_' + (c + 1),
      render_data: {
        label: String(b.label == null ? '' : b.label),
        visited_label: String(b.label == null ? '' : b.label),
        style: 1
      },
      action: {
        type: 2,
        permission: { type: 2 },
        unsupport_tips: '请更新QQ版本以使用此功能',
        data: String(b.data == null ? '' : b.data),
        reply: false,
        enter: b.enter !== false
      }
    }))
  }))
  return { content: { rows } }
}

// 群工具「功能项」键盘：点分类页里的功能按钮后，回复要能继续点下去。
// 主人 2026-11-17 反馈：点「互动娱乐 → 🤖 养成」只回一段说明，下面没有按钮，
// 消息里点完就断了。这里按口令查 groupItemCards 的动作键盘（纯函数、零读库）：
//   · 整串精确优先（'宠物'）；
//   · 带参口令退化首词（'点歌 晴天' → '点歌'）。
// 未收录的口令返回 null，调用方保持原样（绝不凭空造键盘）。
function groupItemKeyboardForBot(text) {
  const key = String(text == null ? '' : text).trim()
  if (!key) return null
  let cards = null
  try { cards = require('./data/groupItemCards') } catch (e) { return null }
  try {
    const exact = cards.buildKeyboard(key)
    if (exact) return exact
    const head = key.split(/\s+/)[0]
    if (head && head !== key) return cards.buildKeyboard(head)
  } catch (e) { /* 真源异常 → 原样返回，绝不影响正常回复 */ }
  return null
}

// 群工具功能项「卡片」：分类页里有、但整条回复链（模板/群工具/命令库/插件）
// 都没人接的口令（打赏 / 求签 / 花语占卜 / #公告# 等），按真源给一张如实卡片，
// 不装成功、不编内容、不留「点了没反应」的死钮。未收录口令返回 null。
function groupItemCardForBot(text) {
  const key = String(text == null ? '' : text).trim()
  if (!key) return null
  let cards = null
  try { cards = require('./data/groupItemCards') } catch (e) { return null }
  try {
    const exact = cards.cardFor(key)
    if (exact) return exact
    const head = key.split(/\s+/)[0]
    if (head && head !== key) return cards.cardFor(head)
  } catch (e) { /* 真源异常 → 交给后续兜底 */ }
  return null
}

module.exports = {
  stats,
  normalize,
  matchCommand,
  builtinDefaults,
  lookupTemplate,
  resolve,
  helpText,
  categoryByCmd,
  categoryKeyboardForBot,
  keyboardFor,
  toOfficialKeyboard,
  mainMenuKeyboardForBot,
  readMainMenuOrder,
  readModuleCmdNames,
  readNestedModules,
  resolveCustomCmd,
  readUserModulesForMenu,
  userModuleMenuForBot,
  communityKeyboardForBot,
  readCommunityState,
  gardenKeyboardForBot,
  gardenGameKeyboardForBot,
  groupItemKeyboardForBot,
  groupItemCardForBot,
  childKeyboardForBot,
  // 纯算法助手：仅供单元守卫（verify-command-cols-linkage）直测重排与列数钳制
  resolveSubmenuCols,
  reflowKeyboardToCols,
  reflowOfficialToCols,
  colOverrideFor,
}
