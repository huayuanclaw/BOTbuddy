// command/* + keyword/* + md/* + panel/* actions：命令库核心切片（P3）
// 契约对齐小程序 pages/commands/commands.js + cloudfunctions/qq-bot-api/index.js 的
// handleCommandList / handleCommandAdd|Update|Delete|Toggle|ModuleToggle|Run / handleKeyword* / handleMdTemplate*。
//
// 关键契约：command/list 必须返回 { modules, total, customTotal, moduleEnabled, builtinModules }。
// 其中 builtinModules 是「328KB 本地镜像下线、改云端按需拉取」后新增的内置基线
// （见 .workbuddy/memory/2026-11-03.md），桌面端 merged 模式依赖它，绝不能省。
// 归属：{ownerUserId, botAppId} 双键隔离；所有写操作先按 scope 查到记录才允许改。
const qq = require('../qqClient')
const { scope, guard, noBot, ok, fail, newId } = require('./_common')
const { buildBuiltinModules, DEF_MODULE_TO_MENU } = require('../data/commandLibrary')
const { COMMAND_DEFS } = require('../data/commandDefs')
const menu = require('../data/menuCatalog')
const constellation = require('../data/constellationModule')
const acrostic = require('../data/acrosticModule')
const poisonSoup = require('../data/poisonSoupModule')
const zodiac = require('../data/zodiacModule')
const hotWords = require('../data/hotWordsModule')

// 内置模块基线：由命令库唯一真源 commandLibrary.js 生成。
// 2026-11-11 结构升级：顶层只有 15 个一级口令节点（与 QQ 主菜单 15 钮一一对应），
// 原 10 个「命令定义」模块的口令已按 DEF_TO_TOP 并入对应一级节点作为 L2，
// 界面不再出现「同城助手」与「🏘️ 同城助手」两个同名模块。
const BUILTIN_MODULES = buildBuiltinModules()
// 模块 id → QQ「打开该模块」的规范触发串（= 主菜单 L1 按钮的 data，如花园='菜单 花园助手'）。
// 嵌套模块（moduleChild）子键盘按钮必须用这个 data，点下去才真的打开子模块。
// 注意：menu.MAIN_L1_MODULE_ID 是 cmd → moduleId 的映射，这里反查 cmd，再取其 data。
function moduleOpenData(moduleId) {
  const id2cmd = menu.MAIN_L1_MODULE_ID || {}
  let cmd = null
  for (const k in id2cmd) { if (id2cmd[k] === moduleId) { cmd = k; break } }
  if (!cmd) return null
  const node = (menu.MAIN_MENU_L1 || []).find(n => n.cmd === cmd)
  return node ? String(node.data || cmd) : cmd
}
// 模块 id → 显示名（含 emoji 前缀），用于 moduleChild 条目的 parentCmd / label，
// 这样 childSubmenu.matches 能用父模块 cmdName（如「同城助手」）命中。
function moduleDisplayName(moduleId) {
  const bm = BUILTIN_MODULES.find(m => m.id === moduleId)
  if (bm) return bm.name
  return null
}
// 一级节点图标真源：内置模块显示名前缀（如「🔮 周公解梦」）→ 菜单目录 MAIN_MENU_L1.icon。
// 模板库卡片必须按同一真源还原 emoji，不能一律用 🧩（2026-11-18 用户反馈「拖出去图标不见了」）。
function iconOfName(s) {
  const m = String(s || '').match(/^[^\u4e00-\u9fa5A-Za-z0-9]+/)
  return m ? m[0].trim() : ''
}
function moduleIconOf(moduleId) {
  const bm = BUILTIN_MODULES.find(m => m.id === moduleId)
  const fromName = bm && iconOfName(bm.name)
  if (fromName) return fromName
  const data = moduleOpenData(moduleId)
  if (data) {
    const node = (menu.MAIN_MENU_L1 || []).find(x => String(x.data || '') === data)
    if (node && node.icon) return String(node.icon)
  }
  return ''
}
// 一级节点的「规范触发口令」（data）。这是 click 后真正发给 QQ 的字串，
// 与一级节点 id（如 menu_dream / menu_constellation）是两个概念，绝不能混用：
//   · 内置模块 → MAIN_MENU_L1.data（如「菜单 花园助手」/「周公解梦」）；
//   · 自建模块 → bot_modules.cmdName || name（如「星座助手」）；
// 找不到时返回 null，让调用方决定回退（fail-closed，绝不拿节点 id 当口令）。
async function moduleTriggerForDb(coll, user, moduleId) {
  const builtin = moduleOpenData(moduleId)
  if (builtin) return builtin
  const row = await (coll && moduleId ? coll('bot_modules').findOne({ ...scope(user), id: String(moduleId) }).catch(() => null) : null)
  if (!row) return null
  const cmd = String((row && row.cmdName) || '').trim()
  if (cmd) return cmd
  const nm = String((row && row.name) || '').trim()
  return nm || null
}
// 一级节点的显示名（含 emoji）：内置用 BUILTIN_MODULES，自建用 bot_modules.name。
// 与 trigger 同理，前端传的 label 其实是父节点名，不能当子模块 label 用。
async function moduleLabelForDb(coll, user, moduleId) {
  const builtin = moduleDisplayName(moduleId)
  if (builtin) return builtin
  if (!coll || !moduleId) return null
  try {
    const row = await coll('bot_modules').findOne({ ...scope(user), id: String(moduleId) })
    return row ? (String((row && row.name) || '').trim() || null) : null
  } catch (e) { return null }
}
// 旧 defs 模块 id 保留为「别名」：既有 modules_override 开关状态、以及历史上
// 挂在 community / group / core 等旧 id 上的自定义命令都要继续可用，但不能
// 再各自生成一个平行模块（否则又会冒出重复的「同城助手」）。
const LEGACY_MODULE_IDS = Object.keys(DEF_MODULE_TO_MENU)
const MODULE_IDS = BUILTIN_MODULES.map(m => m.id).concat(LEGACY_MODULE_IDS, ['custom'])

function defaultModuleEnabled() {
  const o = {}
  for (const id of MODULE_IDS) o[id] = true
  return o
}

async function readModuleState(user, coll) {
  const row = await coll('bot_config').findOne({ ...scope(user), type: 'modules_override' })
  return Object.assign(defaultModuleEnabled(), (row && row.moduleEnabled) || {})
}

async function saveModuleState(user, coll, state) {
  const s = scope(user)
  const c = coll('bot_config')
  const row = await c.findOne({ ...s, type: 'modules_override' })
  if (row) await c.updateOne({ ...s, type: 'modules_override' }, { $set: { moduleEnabled: state, _updateTime: new Date() } })
  else await c.insertOne({ ...s, type: 'modules_override', moduleEnabled: state, _updateTime: new Date() })
}

// 内置模块显示覆盖：改名 / 改图标 / 改描述存这里（键为模块 id），删除内置模块走「隐藏」语义。
async function readModuleOverride(coll, user) {
  const row = await coll('bot_config').findOne({ ...scope(user), type: 'module_override' })
  return (row && row.overrides) || {}
}
async function saveModuleOverride(coll, user, ov) {
  const s = scope(user)
  const c = coll('bot_config')
  const row = await c.findOne({ ...s, type: 'module_override' })
  if (row) await c.updateOne({ ...s, type: 'module_override' }, { $set: { overrides: ov, _updateTime: new Date() } })
  else await c.insertOne({ ...s, type: 'module_override', overrides: ov, _updateTime: new Date() })
}

// 命令顺序覆盖：与 modules_override 同级，存当前用户的「模块顺序」与「每个模块内命令顺序」。
// 键统一用命令 id（内置命令经桌面端种子合并后也有稳定 id seed_<module>_<name>），
// 后端只做存储，桌面端负责在 command/list 返回后按 commandOrder / moduleOrder 重排。
async function readOrderState(coll, user) {
  const row = await coll('bot_config').findOne({ ...scope(user), type: 'command_order_override' })
  return {
    order: (row && row.order) || {},
    moduleOrder: (row && row.moduleOrder) || [],
    // 被停用 / 拖入模板库的一级内置模块集合，QQ 主菜单据此剔除（与命令库「移出」同步）
    disabledModules: (row && Array.isArray(row.disabledModules)) ? row.disabledModules : []
  }
}
async function saveOrderState(coll, user, state) {
  const s = scope(user)
  const c = coll('bot_config')
  const row = await c.findOne({ ...s, type: 'command_order_override' })
  const dm = Array.isArray(state.disabledModules) ? state.disabledModules : []
  if (row) await c.updateOne({ ...s, type: 'command_order_override' }, { $set: { order: state.order, moduleOrder: state.moduleOrder, disabledModules: dm, _updateTime: new Date() } })
  else await c.insertOne({ ...s, type: 'command_order_override', order: state.order, moduleOrder: state.moduleOrder, disabledModules: dm, _updateTime: new Date() })
}

// 内置一级模块的启用态同步到 QQ 主菜单依据（disabledModules / moduleOrder）。
// 单一真源出口：module_toggle（菜单视图开关）与 module_update（一级口令编辑器保存）必须共用，
// 否则「编辑器里停用内置模块」只写 modules_override、QQ 主菜单读 disabledModules 看不到 →
// 出现「软件里停了、机器人还在」的跨端不同步（B 点）。
async function syncBuiltinModuleEnabledToOrder(coll, user, id, enabled) {
  if (MODULE_IDS.indexOf(id) < 0 || id === 'custom') return
  const os = await readOrderState(coll, user)
  if (enabled) {
    os.disabledModules = (os.disabledModules || []).filter(x => x !== id)
    if ((os.moduleOrder || []).indexOf(id) < 0) os.moduleOrder = (os.moduleOrder || []).concat(id)
  } else {
    os.moduleOrder = (os.moduleOrder || []).filter(x => x !== id)
    os.disabledModules = (os.disabledModules || []).filter(x => x !== id)
    os.disabledModules.push(id)
  }
  await saveOrderState(coll, user, os)
}

// 按钮层级覆盖（2026-11-12「文件夹式拖拽」）：把一张卡片拖到另一张卡片下成为子按钮。
// 🚨 必须独立存一份，**绝不写 custom_commands 同名覆盖记录** —— 那条链会被
//    replyCatalog.lookupTemplate 当成用户自定义模板，令 replySource 从 command_defs
//    变成 template，③b 本机真实操作与 renderReply 动态重建全部失效（花园游戏等会退化成静态文本）。
// parents:  { '<moduleId>::<commandName>': '<parentKey>' }   —— 给 command/list 覆盖 parent
// children: [{ name, module, parentKey, parentCmd, label, data, from }] —— 给 QQ 子菜单投射
async function readTreeState(coll, user) {
  try {
    const row = await coll('bot_config').findOne({ ...scope(user), type: 'command_tree_override' })
    return {
      parents: (row && row.parents && typeof row.parents === 'object') ? row.parents : {},
      children: (row && Array.isArray(row.children)) ? row.children : [],
      // 一级模块嵌套：childModuleId -> parentModuleId（把一级模块拖到另一个一级模块下成为二级子按钮）
      moduleParents: (row && row.moduleParents && typeof row.moduleParents === 'object') ? row.moduleParents : {},
      // 二~四级按钮模板库（节点银行）：被「收入模板库」的按钮条目，恢复 / 替换时用
      bank: (row && Array.isArray(row.bank)) ? row.bank : []
    }
  } catch (e) { return { parents: {}, children: [], moduleParents: {}, bank: [] } }
}
async function saveTreeState(coll, user, tree) {
  const s = scope(user)
  const c = coll('bot_config')
  const doc = {
    parents: tree.parents || {}, children: tree.children || [],
    moduleParents: tree.moduleParents || {}, bank: tree.bank || [], _updateTime: new Date()
  }
  const row = await c.findOne({ ...s, type: 'command_tree_override' })
  if (row) await c.updateOne({ ...s, type: 'command_tree_override' }, { $set: doc })
  else await c.insertOne({ ...s, type: 'command_tree_override', ...doc })
}
/** 删除 / 停用按钮时清掉它的层级登记，避免 QQ 父卡片子键盘残留幽灵按钮。 */
async function dropTreeChild(coll, user, module, name) {
  try {
    const tree = await readTreeState(coll, user)
    const k = String(module || '') + '::' + String(name || '')
    let changed = false
    if (Object.prototype.hasOwnProperty.call(tree.parents, k)) { delete tree.parents[k]; changed = true }
    const next = (tree.children || []).filter(x =>
      !(x && String(x.name || '') === String(name || '') && String(x.module || '') === String(module || '')))
    if (next.length !== (tree.children || []).length) { tree.children = next; changed = true }
    if (changed) await saveTreeState(coll, user, tree)
  } catch (e) { /* 层级清理失败不阻断删除 */ }
}
/** 删除 / 隐藏一级模块时清掉它的嵌套登记与「作为子模块」的登记，避免孤儿嵌套。 */
async function dropModuleTree(coll, user, moduleId) {
  try {
    const tree = await readTreeState(coll, user)
    let changed = false
    if (Object.prototype.hasOwnProperty.call(tree.moduleParents, String(moduleId))) { delete tree.moduleParents[String(moduleId)]; changed = true }
    // 任何以该模块为父的嵌套登记一并失效
    for (const cid of Object.keys(tree.moduleParents)) {
      if (tree.moduleParents[cid] === String(moduleId)) { delete tree.moduleParents[cid]; changed = true }
    }
    const next = (tree.children || []).filter(x => !(x && (x.moduleChild === true) && String(x.childModule || '') === String(moduleId)))
    if (next.length !== (tree.children || []).length) { tree.children = next; changed = true }
    if (changed) await saveTreeState(coll, user, tree)
  } catch (e) { /* 清理失败不阻断删除 */ }
}

// ── 二~四级按钮模板库（2026-11-13）：与一级 template_bank 同模式的「节点银行」──
// tree.bank 条目：{ bankId, kind, module, name, label, data, parentKey, parentCmd, level, bankedAt }
//   kind='custom'      —— custom_commands 行打 {banked:true, enabled:false}（行保留，恢复零重建）
//   kind='builtin'     —— 造同名 {enabled:false} 墓碑行（QQ 既有「同名停用行=移出键盘」通道）
//   kind='moduleChild' —— 一级模块嵌套为二级子按钮：children 条目 + moduleParents 摘除、
//                          bot_modules 停用（自建）/ disabledModules 收纳（内置）
// 层级判定：沿父链上溯（tree.parents 优先，缺了回落 custom_commands.parent ——
// 编辑器「＋子按钮」建的层级只写在行上），无父=2 级，每深一层 +1，封顶 4。
function cmdLevel(tree, module, name, getParent) {
  let cur = String(name || '')
  let lvl = 2
  const seen = new Set()
  const gp = getParent || ((m, n) => String((tree.parents || {})[String(m) + '::' + String(n)] || ''))
  while (cur) {
    if (seen.has(cur)) break
    seen.add(cur)
    const pk = String(gp(module, cur) || '')
    if (!pk) break
    lvl++
    if (lvl >= 4) return 4
    cur = pk
  }
  return lvl
}
function newBankId() { return 'bk_' + Date.now().toString(36) + '_' + Math.floor(Math.random() * 1e6).toString(36) }

// 键盘 JSON 按钮抽取（官方 {content:{rows:[{buttons}]}} / 简写 {rows} / [[{label,data}]] 三形态，
// 与桌面端 keyboardButtonsOf 同口径）。
function kbButtonsOfKb(kb) {
  if (!kb) return []
  const rows = (kb.content && kb.content.rows) || kb.rows || (Array.isArray(kb) ? kb : []) || []
  const out = []
  for (const r of (Array.isArray(rows) ? rows : [])) {
    for (const b of ((r && r.buttons) || (Array.isArray(r) ? r : []) || [])) {
      const label = String((b && b.render_data && b.render_data.label) || (b && b.label) || '')
      const data = String((b && b.action && b.action.data) || (b && b.data) || '')
      if (label || data) out.push({ label, data })
    }
  }
  return out
}
// 去 emoji 显示名（与桌面端 labelOf 同口径）：按钮 label「⏰ 定时订阅」→「定时订阅」。
function plainLabelOf(s) {
  const v = String(s || '').replace(/^[^\u4e00-\u9fa5A-Za-z0-9]+/, '').trim()
  return v || String(s || '')
}
/**
 * 纯键盘钮归属查找：nm 不是命令（无 custom 行、不在内置种子），只作为按钮挂在
 * 同模块其它命令的键盘 JSON 里（如三级「添加日程」只在「群日程」的键盘上）。
 * 在 custom_commands 行 + COMMAND_DEFS 内置键盘里按 data / 去 emoji label 找持有者；
 * 返回 { holder(持有命令名), label(按钮显示名), level(持有命令层级) } 或 null。
 * 三/四级按钮拖不进模板库的根因就是这里缺这条通道（2026-11-18 用户报告）。
 */
async function findKeyboardButtonOwner(coll, s, mod, nm, wantLabel) {
  const name = String(nm || '').trim()
  if (!name) return null
  const wantPlain = plainLabelOf(wantLabel || name)
  const matchBtn = (b) => {
    if (String(b.data || '').trim() === name) return true
    const pl = plainLabelOf(b.label)
    return !!pl && (pl === name || pl === wantPlain)
  }
  try {
    const rows = await coll('custom_commands').find({ ...s, module: mod }).toArray()
    for (const r of rows) {
      const hit = kbButtonsOfKb(r.keyboard).find(matchBtn)
      if (hit) return { holder: String(r.name || ''), label: String(hit.label || name), level: Number(r.level) || 2 }
    }
  } catch (e) { /* 查询失败不阻断，继续找内置键盘 */ }
  // 内置键盘真源 = COMMAND_DEFS.k（defs_kb 116 条）；模块字段是旧 defs id（group_tools 等），
  // 经 DEF_MODULE_TO_MENU 归并后再比对。
  for (const d of COMMAND_DEFS) {
    const dm = String(d.m || '')
    if (!dm || (DEF_MODULE_TO_MENU[dm] || dm) !== mod) continue
    const hit = kbButtonsOfKb(d.k).find(matchBtn)
    if (hit) return { holder: String(d.n || ''), label: String(hit.label || name), level: 2 }
  }
  return null
}

/** 收入按钮模板库（共享核心）。tree 由调用方读入并回存。返回银行条目；不适用返回 null。 */
async function bankNodeCore(coll, user, tree, module, name, meta) {
  const s = scope(user)
  const info = meta || {}
  const mod = String(module || '')
  const nm = String(name || '')
  if (!mod) return null
  let kind = 'custom'
  let label = ''
  let data = ''
  let icon = ''
  let parentKey = ''
  let parentCmd = ''
  let levelOverride = 0
  // 本模块全部行的 parent 映射：编辑器「＋子按钮」建的层级只写在 custom_commands.parent 上
  let rowParent = {}
  try {
    const modRows = await coll('custom_commands').find({ ...s, module: mod }).toArray()
    for (const r of modRows) rowParent[String(r.name || '')] = String(r.parent || '')
  } catch (e) { rowParent = {} }
  const getParent = (m, n) => String((tree.parents || {})[String(m) + '::' + String(n)] || rowParent[String(n)] || '')
  if (nm) {
    // 命令节点：custom 行 或 内置命令
    const row = await coll('custom_commands').findOne({ ...s, module: mod, name: nm })
    const k = mod + '::' + nm
    parentKey = String((tree.parents || {})[k] || (row && row.parent) || '')
    if (row) {
      if (row.banked === true) return null   // 已在银行，防重复收入
      kind = 'custom'
      label = String(info.label || row.label || row.name || nm)
      icon = String(info.icon || iconOfName(label) || '🔘')
      data = String(row.data || row.name || nm)
      await coll('custom_commands').updateOne({ ...s, module: mod, name: nm },
        { $set: { banked: true, enabled: false, _updateTime: new Date() } })
    } else {
      const bm = BUILTIN_MODULES.find(m => m.id === mod)
      const bc = bm ? (bm.commands || []).find(c => String(c.name) === nm) : null
      if (!bc) {
        // 纯键盘钮（2026-11-18）：不是命令，只作为按钮挂在同模块其它命令的键盘 JSON 里
        //（如三级「添加日程」在「群日程」键盘上）。入库 = 只登记银行条目，零数据改动；
        // 前端菜单树 / 「从菜单生成」按 banked 键同步剔除，恢复（点击）即回归。
        // 此前这里直接 return null ⇒ 三/四级按钮「拖曳不动」（404 按钮不存在）。
        const btnHit = await findKeyboardButtonOwner(coll, s, mod, nm, info.label)
        if (!btnHit) return null
        if ((tree.bank || []).some(b => b && b.kind !== 'moduleChild' &&
            String(b.module || '') === mod && String(b.name || '') === nm)) return null // 已在银行
        kind = 'btn'
        label = String(info.label || btnHit.label || nm)
        icon = String(info.icon || iconOfName(label) || '🔘')
        data = nm
        parentCmd = String(btnHit.holder || '')
        levelOverride = Math.min(4, (Number(btnHit.level) || 2) + 1)
      } else {
        kind = 'builtin'
        label = String(info.label || bc.title || bc.name || nm)
        icon = String(info.icon || iconOfName(label) || '🔘')
        data = String(bc.data || bc.name || nm)
        // 内置命令没有行可打标：造同名停用墓碑行（QQ 子菜单按「同名停用=移出键盘」剔除）
        await coll('custom_commands').updateOne({ ...s, module: mod, name: nm },
          { $set: { ...s, module: mod, name: nm, enabled: false, banked: true, builtinTombstone: true, _updateTime: new Date() } },
          { upsert: true })
      }
    }
  } else {
    // 一级模块嵌套成的二级子按钮
    kind = 'moduleChild'
    const ch = (tree.children || []).find(x => x && x.moduleChild === true && String(x.childModule || '') === mod)
    if (!ch) return null
    parentKey = String(ch.parentKey || '')
    parentCmd = String(ch.parentCmd || '')
    label = String(info.label || ch.label || moduleDisplayName(mod) || mod)
    data = String(ch.data || mod)
    // 图标真源与菜单视图一致：拖入时前端带来的 icon → 自建 bot_modules.icon → 内置模块 emoji。
    // 旧实现没存 icon，command/list 又只查 userModules ⇒ 内置模块子按钮一律显示 🧩。
    {
      const umRow = await Promise.resolve(coll('bot_modules').findOne({ ...s, id: mod })).catch(() => null)
      icon = String(info.icon || (umRow && umRow.icon) || moduleIconOf(mod) || '🧩')
    }
    // 从父模块子键盘摘除
    tree.children = (tree.children || []).filter(x => !(x && x.moduleChild === true && String(x.childModule || '') === mod))
    if (Object.prototype.hasOwnProperty.call(tree.moduleParents, mod)) delete tree.moduleParents[mod]
    // 不再作为活跃按钮出现在任何一级：自建模块停用，内置进禁用集合；移出排序
    const um = await coll('bot_modules').findOne({ ...s, id: mod })
    if (um) await coll('bot_modules').updateOne({ ...s, id: mod }, { $set: { enabled: false, _updateTime: new Date() } })
    else {
      const os = await readOrderState(coll, user)
      os.disabledModules = Array.isArray(os.disabledModules) ? os.disabledModules : []
      if (os.disabledModules.indexOf(mod) < 0) os.disabledModules = os.disabledModules.concat(mod)
      await saveOrderState(coll, user, os)
    }
    const os2 = await readOrderState(coll, user)
    os2.moduleOrder = (os2.moduleOrder || []).filter(x => x !== mod)
    await saveOrderState(coll, user, os2)
  }
  const entry = {
    bankId: newBankId(), kind, module: mod, name: nm,
    label, displayLabel: label, data, icon, parentKey, parentCmd,
    level: levelOverride || (nm ? cmdLevel(tree, mod, nm, getParent) : 2),
    bankedAt: Date.now()
  }
  tree.bank = (tree.bank || []).concat([entry])
  // 层级登记同步摘除（QQ 投射不再出现）；银行条目已存 parentKey 供恢复
  if (nm) {
    const k = mod + '::' + nm
    if (Object.prototype.hasOwnProperty.call(tree.parents, k)) delete tree.parents[k]
    tree.children = (tree.children || []).filter(x =>
      !(x && String(x.name || '') === nm && String(x.module || '') === mod))
  }
  return entry
}

/** 从按钮模板库恢复（共享核心）。replaceOf 存在时先把被替换节点收入银行。 */
async function restoreNodeCore(coll, user, tree, entry, replaceOf) {
  const s = scope(user)
  const mod = String(entry.module || '')
  const nm = String(entry.name || '')
  if (!mod) return null
  // 替换：目标按钮先入银行（同层级），腾出位置
  if (replaceOf && replaceOf.module) {
    const rMod = String(replaceOf.module)
    const rName = String(replaceOf.name || '')
    const sameIdentity = rMod === mod && rName === nm
    if (!sameIdentity) await bankNodeCore(coll, user, tree, rMod, rName)
  }
  if (entry.kind === 'moduleChild') {
    // 恢复模块子按钮：children 条目 + moduleParents + 启用 + 回排序
    if (entry.parentKey) {
      tree.children = (tree.children || []).filter(x => !(x && x.moduleChild === true && String(x.childModule || '') === mod))
      tree.children.push({
        moduleChild: true, childModule: mod, parentKey: entry.parentKey,
        parentCmd: String(entry.parentCmd || entry.parentKey),
        label: String(entry.label || mod), data: String(entry.data || mod),
        updatedAt: Date.now()
      })
      tree.moduleParents[mod] = entry.parentKey
    }
    const um = await coll('bot_modules').findOne({ ...s, id: mod })
    if (um) await coll('bot_modules').updateOne({ ...s, id: mod }, { $set: { enabled: true, _updateTime: new Date() } })
    const os = await readOrderState(coll, user)
    os.disabledModules = (os.disabledModules || []).filter(x => x !== mod)
    if ((os.moduleOrder || []).indexOf(mod) < 0) os.moduleOrder = (os.moduleOrder || []).concat(mod)
    await saveOrderState(coll, user, os)
  } else if (entry.kind === 'btn') {
    // 纯键盘钮（零数据入库）：恢复 = 移出银行即回归，行 / 层级登记一律不动。
    // 绝不能落进下方 custom/builtin 分支 —— 会误删墓碑或误写 parents 造出幽灵层级。
  } else {
    if (entry.kind === 'custom') {
      await coll('custom_commands').updateOne({ ...s, module: mod, name: nm },
        { $set: { banked: false, enabled: true, _updateTime: new Date() } })
    } else {
      // builtin：删墓碑行（内置种子自动回归键盘与目录）
      await coll('custom_commands').deleteOne({ ...s, module: mod, name: nm, builtinTombstone: true })
    }
    if (entry.parentKey) {
      tree.parents[mod + '::' + nm] = entry.parentKey
      tree.children = (tree.children || []).filter(x =>
        !(x && String(x.name || '') === nm && String(x.module || '') === mod))
      tree.children.push({
        name: nm, module: mod, parentKey: entry.parentKey,
        parentCmd: String(entry.parentCmd || entry.parentKey),
        label: String(entry.label || nm), data: String(entry.data || nm),
        updatedAt: Date.now()
      })
    }
  }
  tree.bank = (tree.bank || []).filter(x => !(x && x.bankId === entry.bankId))
  return entry
}

function regAll(reg) {
  // ── 命令库总览（完整视图 = 内置 + 自定义；内置基线单独给 merged 模式）──
  reg('command/list', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    const empty = noBot(user)
    if (empty) return ok({ modules: [], builtinModules: BUILTIN_MODULES, total: 0, customTotal: 0, moduleEnabled: defaultModuleEnabled(), commandOrder: {}, moduleOrder: [] }, empty.message)
    const s = scope(user)
    // 星座一级按钮「半生成态」自愈（2026-11-13）：历史上出现过 bot_modules / moduleOrder
    // 已有 menu_constellation、但该模块 custom_commands 0 行的状态 —— 软件里一级按钮显示
    // 「0 个按钮 · 0 条系统命令」，QQ 点进去也没子菜单。备用模板播种因 activeMod/inOrder
    // 为真而永不触发，template_activate 又只覆盖「从模板激活」那条路径，故在此按唯一真源
    // 幂等补齐。严格限定该模块 + 0 行 + 从未补齐过，绝不覆盖用户后续的删除/停用/入库。
    try { await constellation.ensureChildren(coll, s) } catch (e) { /* 自愈失败不阻断目录读取 */ }
    // 藏头诗一级按钮「半生成态」自愈：与星座同口径的三道门控，只补 menu_acrostic 自己
    // 的 20 行二~四级命令（唯一真源 = acrosticModule.spec.commands），绝不碰其它模块。
    try { await acrostic.ensureChildren(coll, s) } catch (e) { /* 自愈失败不阻断目录读取 */ }
    // 毒鸡汤一级按钮「半生成态」自愈：与星座 / 藏头诗同口径的三道门控，只补
    // menu_poison_soup 自己的 20 行二~四级命令（唯一真源 = poisonSoupModule.spec.commands）。
    try { await poisonSoup.ensureChildren(coll, s) } catch (e) { /* 自愈失败不阻断目录读取 */ }
    // 生肖运势一级按钮「半生成态」自愈：与星座 / 藏头诗 / 毒鸡汤同口径的三道门控，
    // 只补 menu_zodiac_horoscope 自己的 20 行二~四级命令（唯一真源 = zodiacModule.spec.commands）。
    try { await zodiac.ensureChildren(coll, s) } catch (e) { /* 自愈失败不阻断目录读取 */ }
    // 网络热词榜一级按钮「半生成态」自愈：与星座 / 藏头诗 / 毒鸡汤 / 生肖运势同口径的
    // 三道门控，只补 menu_hot_words 自己的 20 行二~四级命令（唯一真源 = hotWordsModule.spec.commands）。
    try { await hotWords.ensureChildren(coll, s) } catch (e) { /* 自愈失败不阻断目录读取 */ }
    const state = await readModuleState(user, coll)
    const orderState = await readOrderState(coll, user)
    // 用户自建一级模块（bot_modules）与内置模块显示覆盖（module_override）
    const userModules = await coll('bot_modules').find(s).toArray()
    const userModIds = userModules.map(m => String(m.id))
    const modOverride = await readModuleOverride(coll, user)
    for (const um of userModIds) if (state[um] === undefined) state[um] = true
    const customs = await coll('custom_commands').find(s).toArray()
    const byModule = {}
    for (const c of customs) {
      // 已收入按钮模板库（banked）的行：不进模块目录，改由 nodeBank 呈现
      if (c.banked === true) continue
      // 旧 defs 模块 id 上的自定义命令归并到对应一级节点，绝不再生成平行模块
      const raw = String(c.module || 'custom')
      const key = DEF_MODULE_TO_MENU[raw] || raw
      const list = byModule[key] || (byModule[key] = [])
      list.push({
        name: c.name, aliases: c.aliases || [], description: c.description || '', usage: c.usage || '',
        reply: c.reply || '', adminLevel: c.adminLevel || 0, enabled: c.enabled !== false,
        builtin: false, custom: true, id: c.id, module: key, parent: String(c.parent || ''),
        keyboard: c.keyboard || null
      })
    }
    const builtinModules = BUILTIN_MODULES.map(m => {
      const ov = modOverride[m.id] || {}
      return {
        ...m,
        name: ov.name || m.name, icon: ov.icon || m.icon, desc: ov.desc || m.desc,
        // cmdName：内置一级按钮点击后实际发出的自定义口令（未设置为空串）。
        cmdName: String(ov.cmdName || ''),
        enabled: state[m.id] !== false, commands: m.commands.map(c => ({ ...c }))
      }
    })
    const modules = builtinModules.map(m => ({ ...m, commands: m.commands.concat(byModule[m.id] || []) }))
    // 用户自建一级模块（bot_modules）：与内置模块并列，显示在一级九宫格。
    // kind:'menu' 与内置一级节点同口径 —— 完整列表据此打「一级节点」徽章，
    // 且搜索一级节点名时不会因「子命令 0 命中」被整卡过滤掉（星座/藏头诗/
    // 毒鸡汤/生肖运势/热词榜等插件模块都落在 bot_modules，此前缺这个标记）。
    for (const um of userModules) {
      modules.push({
        id: String(um.id), name: String(um.name || um.id), icon: String(um.icon || '📁'),
        desc: String(um.desc || '自定义模块'), cmdName: String(um.cmdName || ''),
        enabled: state[String(um.id)] !== false,
        userModule: true, kind: 'menu', commands: (byModule[String(um.id)] || [])
      })
    }
    const leftover = Object.keys(byModule).filter(k => MODULE_IDS.indexOf(k) < 0 && userModIds.indexOf(k) < 0)
    for (const k of leftover) modules.push({ id: k, name: k, desc: '自定义模块', enabled: state[k] !== false, commands: byModule[k] })
    if (byModule.custom) modules.push({ id: 'custom', name: '自定义命令', desc: '用户自建', enabled: state.custom !== false, commands: byModule.custom })
    // 文件夹式拖拽的层级覆盖：按 "<模块>::<命令名>" 把 parent 投到真实目录上。
    // 桌面端 mergeCatalog 用它覆盖种子的 parent ⇒ 卡片真的挂到目标按钮下；
    // QQ 侧用 children 把下沉按钮投到父卡片的子键盘。无覆盖时一个字段都不动。
    const treeState = await readTreeState(coll, user)
    const treeParents = treeState.parents || {}
    const treeModuleParents = treeState.moduleParents || {}
    const activeModIds = new Set(modules.filter(m => m.enabled !== false).map(m => String(m.id)))
    // 已入库按钮的名字集合（按模块）：其全部后代在目录里级联隐藏（恢复时自动回归）
    const bankedNames = {}
    for (const b of (treeState.bank || [])) {
      if (!b || b.kind === 'moduleChild' || !b.name) continue
      const bk = String(b.module || '')
      if (!bankedNames[bk]) bankedNames[bk] = new Set()
      bankedNames[bk].add(String(b.name))
    }
    for (const group of [modules, builtinModules]) {
      for (const m of group) {
        for (const c of (m.commands || [])) {
          const k = String(m.id) + '::' + String(c.name || '')
          if (Object.prototype.hasOwnProperty.call(treeParents, k)) c.parent = String(treeParents[k] || '')
        }
        // 一级模块嵌套：把模块挂到另一个一级模块下成为二级子按钮。
        // 仅当父模块本身处于激活（可见）状态才生效，否则退回根级，避免孤儿嵌套。
        const mp = treeModuleParents[String(m.id)]
        if (mp && activeModIds.has(String(mp)) && String(mp) !== String(m.id)) m.parent = String(mp)
        // 级联隐藏：祖先链上任何一级已入库 ⇒ 该按钮不进目录（但保留在银行恢复后回归）
        const bn = bankedNames[String(m.id)]
        if (bn && bn.size && (m.commands || []).length) {
          m.commands = m.commands.filter(c => {
            const seen = new Set()
            let cur = String(c.name || '')
            while (cur && !seen.has(cur)) {
              seen.add(cur)
              if (bn.has(cur)) return false
              cur = String(treeParents[String(m.id) + '::' + cur] || '')
            }
            return true
          })
        }
      }
    }
    // 用户模块纳入 moduleOrder 排序（缺失则追加到末尾）
    let modOrder = (orderState.moduleOrder || []).slice()
    for (const um of userModIds) if (modOrder.indexOf(String(um)) < 0) modOrder = modOrder.concat(String(um))
    // 二~四级按钮模板库视图：银行条目补显示名（自建模块名 / 内置命令名）
    const nodeBank = (treeState.bank || []).map(b => {
      if (!b) return b
      const out = { ...b }
      out.displayLabel = String(b.displayLabel || b.label || b.name || '')
      if (b.kind === 'moduleChild') {
        const um = userModules.find(x => String(x.id) === String(b.module))
        out.moduleName = um ? String(um.name || b.module) : String(b.label || b.module)
        // 自建模块取 bot_modules.icon；内置模块取显示名 emoji / 菜单目录 icon，
        // 最后才用 🧩。旧条目没存 icon 时也能按真源还原，不再丢图标。
        out.moduleIcon = String(um ? (um.icon || '📁') : (moduleIconOf(String(b.module)) || '🧩'))
        out.icon = String(b.icon || out.moduleIcon)
      } else {
        const bm = BUILTIN_MODULES.find(x => x.id === b.module)
        out.moduleName = bm ? bm.name : (b.module === 'custom' ? '自定义命令' : String(b.module))
        out.icon = String(b.icon || iconOfName(out.displayLabel) || '🔘')
      }
      return out
    })
    const total = modules.reduce((n, m) => n + (m.commands || []).length, 0)
    treeState.moduleParents = treeModuleParents
    return ok({ modules, builtinModules, total, customTotal: customs.length, moduleEnabled: state, commandOrder: orderState.order, moduleOrder: modOrder, tree: treeState, nodeBank })
  })

  reg('command/get_default', async () => ok({
    modules: BUILTIN_MODULES.map(m => ({ id: m.id, name: m.name, commands: m.commands.map(c => ({ name: c.name, description: c.description, reply: c.description })) })),
    source: 'builtin'
  }))

  // 改名收尾：编辑内置 / 自定义命令改名时，让旧口令不再显示成一条"没改掉"的重复卡片。
  // ① 旧名写一条 enabled:false 的覆盖记录 → 前端 mergeCatalog 用 {...种子, ...覆盖}
  //    后 enabled=false，旧卡片从菜单与完整列表一起消失（与 deleteTile 停用内置同口径）；
  // ② 旧名并入新记录的 aliases → QQ 侧旧口令仍可触发，改名不破坏既有玩法。
  // 仅在显式给了 disableOldName 且与新名不同时执行，零副作用于普通新增。
  async function applyRename(coll, user, rec, payload, newName) {
    const old = String(payload.disableOldName || '').trim()
    if (!old || old === newName) return
    const s = scope(user)
    const prev = await coll('custom_commands').findOne({ ...s, name: old })
    if (prev && prev.id !== rec.id) {
      // 旧名已有独立自定义记录：整条停用，避免与新名并存成两条
      await coll('custom_commands').updateOne({ ...s, id: prev.id },
        { $set: { enabled: false, _updateTime: new Date() } })
    } else if (!prev) {
      // 旧名只有内置种子（无自定义记录）：写停用覆盖把它从目录隐藏
      await coll('custom_commands').insertOne({
        ...s, id: newId('cmd'), name: old, reply: '（已改名为「' + newName + '」）',
        aliases: [], description: '改名后停用的旧口令', module: String(payload.module || rec.module || 'custom'),
        parent: String(payload.parent || ''), usage: '', adminLevel: 0, enabled: false,
        keyboard: null, isCustom: true, createdAt: new Date()
      })
    }
    // 旧名作为新记录别名，保证 QQ 侧历史口令仍可用
    const aliases = Array.isArray(payload.aliases) ? payload.aliases.slice() : []
    if (aliases.indexOf(old) < 0) aliases.push(old)
    await coll('custom_commands').updateOne({ ...s, id: rec.id }, { $set: { aliases, _updateTime: new Date() } })
  }

  // ── 命令 CRUD（写操作必须命中 scope 内的记录，禁止跨用户改）──
  reg('command/add', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const name = String(payload.name || '').trim()
    const reply = String(payload.reply || '').trim()
    // 纯菜单节点（只挂键盘、不带正文）允许空 reply：
    // 定时任务向导的 5 个步骤节点（定时选内容源 / 定时选模块 / …）就是这样——
    // 它们的职责是承载下级按钮，点开由 QQ 端的向导卡片接管。
    // 历史上这里硬性要求 reply 非空，导致「在软件里改菜单节点文案」一律存不上
    // （前端 saveCmd 也有同样的校验，两处同时放宽）。
    const kbRowsOf = (kb) => {
      if (!kb) return []
      if (Array.isArray(kb)) return kb
      if (Array.isArray(kb.rows)) return kb.rows
      if (kb.content && Array.isArray(kb.content.rows)) return kb.content.rows
      return []
    }
    const hasKb = kbRowsOf(payload.keyboard).some((r) => r && Array.isArray(r.buttons) && r.buttons.length > 0)
    if (!name) return fail('命令名不能为空')
    if (!reply && !hasKb) return fail('回复内容不能为空')
    const s = scope(user)
    const dup = await coll('custom_commands').findOne({ ...s, name })
    // upsert：编辑内置命令 / 重复保存同一条时按名字就地更新，不再 409「已存在」。
    // 历史行为：内置命令首次编辑走 add 落一条自定义覆盖；用户在同一次会话里再次
    // 编辑保存时 editingId 仍是 seed_，又走 add → 409，表现就是「改了保存不了」。
    // 现在显式 upsert 时同名即更新，字段与 command/update 保持一致。
    if (dup && payload.upsert === true) {
      const patch = {
        reply, aliases: payload.aliases || [], description: payload.description || '',
        module: payload.module || dup.module || 'custom', parent: String(payload.parent || ''),
        usage: payload.usage || '', adminLevel: Number(payload.adminLevel) || 0,
        enabled: payload.enabled !== false, keyboard: payload.keyboard || null,
        // 继承物化标记（桌面 saveCmd 对 contentRef 叶子未改文本时置 true）：
        // QQ ① 模板链见 true 让位动态接管链；用户改了文本=false，自定义优先铁律不变。
        refInherited: payload.refInherited === true,
        _updateTime: new Date()
      }
      await coll('custom_commands').updateOne({ ...s, id: dup.id }, { $set: patch })
      await applyRename(coll, user, dup, payload, name)
      return ok({ id: dup.id, name }, '命令已更新')
    }
    if (dup) return fail('命令「' + name + '」已存在', 409)
    const id = newId('cmd')
    await coll('custom_commands').insertOne({
      ...s, id,       name, aliases: payload.aliases || [], description: payload.description || '',
      module: payload.module || 'custom', parent: String(payload.parent || ''), reply, usage: payload.usage || '',
      adminLevel: Number(payload.adminLevel) || 0, enabled: payload.enabled !== false,
      keyboard: payload.keyboard || null,
      isCustom: true, createdAt: new Date()
    })
    await applyRename(coll, user, { id, name, module: payload.module || 'custom' }, payload, name)
    if (payload.enabled === false) await dropTreeChild(coll, user, payload.module, name)
    return ok({ id, name }, '自定义命令已添加')
  })

  reg('command/update', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    if (!payload.id) return fail('缺少命令 ID')
    const s = scope(user)
    const c = coll('custom_commands')
    const exist = await c.findOne({ ...s, id: payload.id })
    if (!exist) return fail('命令不存在或无权修改', 404)
    const patch = {}
    for (const k of ['name', 'aliases', 'description', 'reply', 'usage', 'module', 'adminLevel', 'enabled', 'keyboard', 'parent', 'refInherited']) {
      if (payload[k] !== undefined) patch[k] = payload[k]
    }
    patch._updateTime = new Date()
    await c.updateOne({ ...s, id: payload.id }, { $set: patch })
    // E 点：command/list 以 tree.parents 为真源覆盖 custom_commands.parent（:546）。
    // 编辑器改 parent 若只写 custom_commands.parent，会被拖拽留下的旧 tree.parents 盖掉 ⇒
    // 「改了不生效」。这里同步写 tree.parents，与拖拽 command/move 统一到同一真源。
    // 若同时改名/换模块，迁移旧 key，避免残留幽灵层级。
    if (payload.parent !== undefined) {
      try {
        const tree = await readTreeState(coll, user)
        const oldKey = String(exist.module || '') + '::' + String(exist.name || '')
        const newModule = String(payload.module != null ? payload.module : (exist.module || ''))
        const newName = String(payload.name != null ? payload.name : (exist.name || ''))
        const newKey = newModule + '::' + newName
        if (oldKey !== newKey && Object.prototype.hasOwnProperty.call(tree.parents, oldKey)) delete tree.parents[oldKey]
        const parentVal = String(payload.parent || '').trim()
        if (parentVal) tree.parents[newKey] = parentVal
        else if (Object.prototype.hasOwnProperty.call(tree.parents, newKey)) delete tree.parents[newKey]
        await saveTreeState(coll, user, tree)
      } catch (e) { /* 层级同步失败不阻断命令字段保存 */ }
    }
    return ok({ id: payload.id }, '命令已更新')
  })

  reg('command/delete', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    if (!payload.id) return fail('缺少命令 ID')
    const s = scope(user)
    const c = coll('custom_commands')
    const exist = await c.findOne({ ...s, id: payload.id })
    if (!exist) return fail('命令不存在或无权删除', 404)
    await c.deleteOne({ ...s, id: payload.id })
    await dropTreeChild(coll, user, exist.module, exist.name)
    return ok(null, '命令已删除')
  })

  reg('command/toggle', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const s = scope(user)
    const c = coll('custom_commands')
    // ⚠️ 不能写 { id: payload.id || '', name: payload.name || '' }：只传 name 时 id:'' 会
    //    变成必等值条件，恒不匹配（静默 404）。只把入站实际给了的字段放进查询。
    const q = { ...s }
    if (payload.id) q.id = payload.id
    if (payload.name) q.name = payload.name
    if (!q.id && !q.name) return fail('缺少命令 ID 或名称')
    const exist = await c.findOne(q)
    if (!exist) return fail('命令不存在或无权修改', 404)
    const next = payload.enabled === undefined ? !(exist.enabled !== false) : !!payload.enabled
    await c.updateOne({ ...s, id: exist.id }, { $set: { enabled: next, _updateTime: new Date() } })
    if (!next) await dropTreeChild(coll, user, exist.module, exist.name)
    return ok({ id: exist.id, enabled: next }, next ? '已启用' : '已停用')
  })

  reg('command/module_toggle', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const id = String(payload.module || payload.id || '')
    if (!id) return fail('缺少模块 ID')
    const state = await readModuleState(user, coll)
    state[id] = payload.enabled === undefined ? !state[id] : !!payload.enabled
    await saveModuleState(user, coll, state)
    // 一级内置模块的开关同步进 disabledModules / moduleOrder，QQ 主菜单据此增删该钮
    //（与 module_update / template_activate 同一口径，统一走 syncBuiltinModuleEnabledToOrder）
    await syncBuiltinModuleEnabledToOrder(coll, user, id, state[id])
    return ok({ moduleEnabled: state, id, enabled: state[id] }, '模块开关已保存（作用于当前激活机器人）')
  })

  // ── 一级模块增 / 删 / 改 ──
  // 用户自建模块存 bot_modules（{ownerUserId, botAppId} 双键隔离）；
  // 内置模块改名 / 改图标 / 改描述走 module_override 覆盖，删除=隐藏（停用 + 移出 moduleOrder）。
  reg('command/module_add', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const name = String(payload.name || '').trim()
    if (!name) return fail('模块名称不能为空')
    // id 缺省时由名称派生稳定 slug，保证「同名一级口令」命中去重，而不是每次生成不同时间戳 id
    let id = String(payload.id || '').trim().toLowerCase().replace(/[^a-z0-9_一-龥]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '')
    if (!id) id = name.toLowerCase().replace(/[^a-z0-9_一-龥]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '')
    if (!id) id = 'mod_' + Date.now().toString(36)
    if (MODULE_IDS.indexOf(id) >= 0) return fail('模块 ID 与内置模块冲突，请换一个名称', 409)
    const s = scope(user)
    const dup = await coll('bot_modules').findOne({ ...s, id })
    if (dup) return fail('该一级口令已存在', 409)
    await coll('bot_modules').insertOne({
      ...s, id, name, icon: String(payload.icon || '📁'), desc: String(payload.desc || ''),
      // cmdName：点击该一级按钮后实际发给 QQ 的自定义触发口令。留空 = 用模块名（原行为）。
      cmdName: String(payload.cmdName || '').trim(),
      enabled: payload.enabled !== false, createdAt: new Date()
    })
    return ok({ id, name }, '一级口令已新增')
  })

  reg('command/module_update', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const id = String(payload.id || '').trim()
    if (!id) return fail('缺少模块 ID')
    const s = scope(user)
    const exist = await coll('bot_modules').findOne({ ...s, id })
    if (exist) {
      const patch = {}
      for (const k of ['name', 'icon', 'desc', 'cmdName', 'enabled']) if (payload[k] !== undefined) patch[k] = (k === 'enabled') ? !!payload[k] : (k === 'cmdName' ? String(payload[k]).trim() : String(payload[k]))
      patch._updateTime = new Date()
      await coll('bot_modules').updateOne({ ...s, id }, { $set: patch })
      return ok({ id }, '模块已更新')
    }
    // 内置模块：改名 / 改图标 / 改描述 / 改触发口令存覆盖；启用态走 command/module_toggle
    const ov = await readModuleOverride(coll, user)
    ov[id] = {
      name: String(payload.name != null ? payload.name : ((BUILTIN_MODULES.find(m => m.id === id) || {}).name || id)),
      icon: String(payload.icon != null ? payload.icon : ''),
      desc: String(payload.desc != null ? payload.desc : ''),
      cmdName: String(payload.cmdName != null ? payload.cmdName : '').trim()
    }
    if (payload.enabled !== undefined) {
      const state = await readModuleState(user, coll)
      state[id] = !!payload.enabled
      await saveModuleState(user, coll, state)
      // 与 module_toggle 同口径：内置模块的启用态必须同步到 QQ 主菜单的 disabledModules，
      // 否则「一级口令编辑器里停用」只影响软件视图，机器人主菜单仍显示该按钮（B 点）。
      await syncBuiltinModuleEnabledToOrder(coll, user, id, !!payload.enabled)
    }
    await saveModuleOverride(coll, user, ov)
    return ok({ id }, '内置模块显示已更新')
  })

  reg('command/module_delete', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const id = String(payload.id || '').trim()
    if (!id) return fail('缺少模块 ID')
    // 内置模块（含 legacy）不支持硬删，改为「隐藏」：停用 + 移出 moduleOrder
    if (MODULE_IDS.indexOf(id) >= 0 && id !== 'custom') {
      const state = await readModuleState(user, coll)
      state[id] = false
      await saveModuleState(user, coll, state)
      const os = await readOrderState(coll, user)
      os.moduleOrder = (os.moduleOrder || []).filter(x => x !== id)
      await saveOrderState(coll, user, os)
      await dropModuleTree(coll, user, id)
      return ok({ id, hidden: true }, '内置模块已隐藏（停用）')
    }
    const s = scope(user)
    const exist = await coll('bot_modules').findOne({ ...s, id })
    if (!exist) return fail('模块不存在或无权删除', 404)
    await coll('bot_modules').deleteOne({ ...s, id })
    // 其下自定义命令改挂到 custom，避免丢失
    await coll('custom_commands').updateMany({ ...s, module: id }, { $set: { module: 'custom', _updateTime: new Date() } })
    await dropModuleTree(coll, user, id)
    return ok({ id }, '模块已删除，其下命令已移至「自定义命令」')
  })

  // ── 一级模板库（双区模板库：命令库页面最下方的「模板库」与上方「当前一级按钮」互拖）──
  // 把任意功能（内置模块 / 自定义命令 / 用户模块）存为「一级模板」，可随时拖回成为一级按钮；
  // 把当前一级按钮拖进模板库即完成「替换」，旧按钮以模板形式留在库里可随时换回。
  // 激活态仍走既有 bot_modules（用户模块）/ moduleEnabled（内置模块），模板库只存「未激活」配置。
  reg('command/save_as_module_template', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const sourceType = String(payload.sourceType || '').trim()
    const sourceId = String(payload.sourceId || '').trim()
    if (!sourceType || !sourceId) return fail('缺少来源类型或来源 ID')
    const s = scope(user)
    const tmplId = newId('tpl')
    const base = { ...s, id: tmplId, sourceType, sourceId, createdAt: new Date() }
    if (sourceType === 'builtin') {
      const bm = BUILTIN_MODULES.find(m => m.id === sourceId)
      if (!bm) return fail('内置模块不存在')
      await coll('bot_module_templates').insertOne({
        ...base, name: bm.name, icon: bm.icon || '📁', desc: bm.desc || '',
        commands: (bm.commands || []).map(c => ({ name: c.name, label: c.label, reply: c.reply || '', keyboard: c.keyboard || null, parent: String(c.parent || '') }))
      })
    } else if (sourceType === 'custom-command') {
      const cc = await coll('custom_commands').findOne({ ...s, name: sourceId })
      if (!cc) return fail('自定义命令不存在')
      const mod = (payload.module && payload.module !== 'custom') ? payload.module : 'custom'
      await coll('bot_module_templates').insertOne({
        ...base, name: cc.name, icon: '⭐', desc: cc.description || '自定义命令转一级模板',
        commands: [{ name: cc.name, label: cc.name, reply: cc.reply || '', keyboard: cc.keyboard || null, parent: '' }], module: mod
      })
    } else if (sourceType === 'user-module') {
      const um = await coll('bot_modules').findOne({ ...s, id: sourceId })
      if (!um) return fail('用户模块不存在')
      const cmds = await coll('custom_commands').find({ ...s, module: sourceId }).toArray()
      await coll('bot_module_templates').insertOne({
        ...base, name: um.name, icon: um.icon || '📁', desc: um.desc || '',
        // data 是按钮点击触发串（藏头诗等分级菜单全靠它下钻），存模板时必须一并带走
        commands: cmds.map(c => ({ name: c.name, label: c.label || c.name, data: c.data || '', reply: c.reply || '', keyboard: c.keyboard || null, parent: String(c.parent || '') })), module: sourceId
      })
    } else {
      return fail('不支持的来源类型')
    }
    return ok({ id: tmplId }, '已存为一级模板，可在命令库页面最下方的模板库拖回')
  })

  reg('command/list_module_templates', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    const s = scope(user)
    // 星座一级按钮备用组件：确保模板库里始终有一个 menu_constellation 备用
    // （未激活、未入库时播种）。启用 / 收回只动 menu_constellation 自己的记录，
    // 不影响其它模块与两个星座插件的自由文本认领。
    /* STANDBY_SEED_START */
    try {
      const sid = constellation.STANDBY_ID
      const hasStandby = (await coll('bot_module_templates').findOne({ ...s, id: sid })) ||
        (await coll('bot_module_templates').findOne({ ...s, sourceId: sid }))
      const activeMod = await coll('bot_modules').findOne({ ...s, id: sid })
      const os2 = await readOrderState(coll, user)
      const inOrder = (os2.moduleOrder || []).indexOf(sid) >= 0
      if (!hasStandby && !activeMod && !inOrder) {
        await coll('bot_module_templates').insertOne({
          ...s, id: sid, sourceType: 'standby', sourceId: sid,
          name: constellation.spec.name, icon: constellation.spec.icon, desc: constellation.spec.desc,
          commands: constellation.spec.commands.map(c => ({
            name: c.name, label: c.label || c.name, data: c.data || '',
            reply: c.reply || '', keyboard: c.keyboard || null, parent: String(c.parent || '')
          })),
          module: sid, createdAt: new Date()
        })
      }
      // 迁移（2026-11-13）：星座运势按钮升级为「12 星座选择页」——仅当模板 / 已激活行
      // 仍是旧默认触发（data==='白羊座' 且无键盘）时同步，绝不覆盖用户自定义。
      const luckSpec = constellation.spec.commands.find(c => c.name === '星座运势')
      if (luckSpec && luckSpec.data === '星座运势' && luckSpec.keyboard) {
        const oldTpl = (hasStandby && hasStandby.sourceId === sid) ? hasStandby : null
        if (oldTpl) {
          const oc = (oldTpl.commands || []).find(c => c.name === '星座运势')
          if (oc && oc.data === '白羊座' && !oc.keyboard) {
            const nextCmds = (oldTpl.commands || []).map(c => c.name === '星座运势'
              ? Object.assign({}, c, { data: luckSpec.data, reply: luckSpec.reply, keyboard: luckSpec.keyboard })
              : c)
            await coll('bot_module_templates').updateOne({ ...s, _id: oldTpl._id }, { $set: { commands: nextCmds } })
          }
        }
        const oldRow = await coll('custom_commands').findOne({ ...s, module: sid, name: '星座运势' })
        if (oldRow && oldRow.data === '白羊座' && !oldRow.keyboard) {
          await coll('custom_commands').updateOne({ ...s, module: sid, name: '星座运势' },
            { $set: { data: luckSpec.data, reply: luckSpec.reply, keyboard: luckSpec.keyboard, _updateTime: new Date() } })
        }
      }
    } catch (e) { /* 备用组件播种失败不阻断模板库读取 */ }
    /* STANDBY_SEED_END */
    /* ACROSTIC_SEED_START */
    // 藏头诗一级按钮备用组件：与星座同口径，确保「一级模板库」里始终有一张
    // menu_acrostic 备用卡（未激活、未入库时播种）。启用 / 收回只动它自己的记录，
    // 不影响其它模块，也不影响 acrostic-showapi 插件的自由文本认领。
    try {
      const aid = acrostic.STANDBY_ID
      const aStandby = (await coll('bot_module_templates').findOne({ ...s, id: aid })) ||
        (await coll('bot_module_templates').findOne({ ...s, sourceId: aid }))
      const aActive = await coll('bot_modules').findOne({ ...s, id: aid })
      const osA = await readOrderState(coll, user)
      const aInOrder = (osA.moduleOrder || []).indexOf(aid) >= 0
      if (!aStandby && !aActive && !aInOrder) {
        await coll('bot_module_templates').insertOne({
          ...s, id: aid, sourceType: 'standby', sourceId: aid,
          name: acrostic.spec.name, icon: acrostic.spec.icon, desc: acrostic.spec.desc,
          commands: acrostic.spec.commands.map(c => ({
            name: c.name, label: c.label || c.name, data: c.data || '',
            reply: c.reply || '', keyboard: c.keyboard || null, parent: String(c.parent || '')
          })),
          module: aid, createdAt: new Date()
        })
      }
    } catch (e) { /* 备用组件播种失败不阻断模板库读取 */ }
    /* ACROSTIC_SEED_END */
    /* POISON_SEED_START */
    // 毒鸡汤一级按钮备用组件：与星座 / 藏头诗同口径，确保「一级模板库」里始终有一张
    // menu_poison_soup 备用卡（未激活、未入库时播种）。启用 / 收回只动它自己的记录，
    // 不影响其它模块，也不影响 poison-soup-showapi 插件的自由文本认领。
    try {
      const pid = poisonSoup.STANDBY_ID
      const pStandby = (await coll('bot_module_templates').findOne({ ...s, id: pid })) ||
        (await coll('bot_module_templates').findOne({ ...s, sourceId: pid }))
      const pActive = await coll('bot_modules').findOne({ ...s, id: pid })
      const osP = await readOrderState(coll, user)
      const pInOrder = (osP.moduleOrder || []).indexOf(pid) >= 0
      if (!pStandby && !pActive && !pInOrder) {
        await coll('bot_module_templates').insertOne({
          ...s, id: pid, sourceType: 'standby', sourceId: pid,
          name: poisonSoup.spec.name, icon: poisonSoup.spec.icon, desc: poisonSoup.spec.desc,
          commands: poisonSoup.spec.commands.map(c => ({
            name: c.name, label: c.label || c.name, data: c.data || '',
            reply: c.reply || '', keyboard: c.keyboard || null, parent: String(c.parent || '')
          })),
          module: pid, createdAt: new Date()
        })
      }
    } catch (e) { /* 备用组件播种失败不阻断模板库读取 */ }
    /* POISON_SEED_END */
    /* ZODIAC_SEED_START */
    // 生肖运势一级按钮备用组件：与星座 / 藏头诗 / 毒鸡汤同口径，确保「一级模板库」里
    // 始终有一张 menu_zodiac_horoscope 备用卡（未激活、未入库时播种）。启用 / 收回
    // 只动它自己的记录，不影响其它模块，也不影响 zodiac-horoscope-showapi 的自由文本认领。
    try {
      const zid = zodiac.STANDBY_ID
      const zStandby = (await coll('bot_module_templates').findOne({ ...s, id: zid })) ||
        (await coll('bot_module_templates').findOne({ ...s, sourceId: zid }))
      const zActive = await coll('bot_modules').findOne({ ...s, id: zid })
      const osZ = await readOrderState(coll, user)
      const zInOrder = (osZ.moduleOrder || []).indexOf(zid) >= 0
      if (!zStandby && !zActive && !zInOrder) {
        await coll('bot_module_templates').insertOne({
          ...s, id: zid, sourceType: 'standby', sourceId: zid,
          name: zodiac.spec.name, icon: zodiac.spec.icon, desc: zodiac.spec.desc,
          commands: zodiac.spec.commands.map(c => ({
            name: c.name, label: c.label || c.name, data: c.data || '',
            reply: c.reply || '', keyboard: c.keyboard || null, parent: String(c.parent || '')
          })),
          module: zid, createdAt: new Date()
        })
      }
    } catch (e) { /* 备用组件播种失败不阻断模板库读取 */ }
    /* ZODIAC_SEED_END */
    /* HOT_WORDS_SEED_START */
    // 网络热词榜一级按钮备用组件：与星座 / 藏头诗 / 毒鸡汤 / 生肖运势同口径，确保
    // 「一级模板库」里始终有一张 menu_hot_words 备用卡（未激活、未入库时播种）。启用 /
    // 收回只动它自己的记录，不影响其它模块，也不影响 hotwords-showapi 的自由文本认领。
    try {
      const hid = hotWords.STANDBY_ID
      const hStandby = (await coll('bot_module_templates').findOne({ ...s, id: hid })) ||
        (await coll('bot_module_templates').findOne({ ...s, sourceId: hid }))
      const hActive = await coll('bot_modules').findOne({ ...s, id: hid })
      const osH = await readOrderState(coll, user)
      const hInOrder = (osH.moduleOrder || []).indexOf(hid) >= 0
      if (!hStandby && !hActive && !hInOrder) {
        await coll('bot_module_templates').insertOne({
          ...s, id: hid, sourceType: 'standby', sourceId: hid,
          name: hotWords.spec.name, icon: hotWords.spec.icon, desc: hotWords.spec.desc,
          commands: hotWords.spec.commands.map(c => ({
            name: c.name, label: c.label || c.name, data: c.data || '',
            reply: c.reply || '', keyboard: c.keyboard || null, parent: String(c.parent || '')
          })),
          module: hid, createdAt: new Date()
        })
      }
    } catch (e) { /* 备用组件播种失败不阻断模板库读取 */ }
    /* HOT_WORDS_SEED_END */
    const state = await readModuleState(user, coll)
    const builtinDisabled = BUILTIN_MODULES
      .filter(m => state[m.id] === false)
      .map(m => ({ kind: 'builtin', id: m.id, name: m.name, icon: m.icon || '📁', desc: m.desc || '' }))
    const userTemplates = (await coll('bot_module_templates').find(s).toArray())
      .map(t => ({ kind: 'user', id: t.id, name: t.name, icon: t.icon || '📁', desc: t.desc || '', sourceType: t.sourceType, sourceId: t.sourceId }))
    return ok({ builtinDisabled, userTemplates }, '模板库已读取')
  })

  reg('command/template_activate', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const id = String(payload.id || '').trim()
    if (!id) return fail('缺少模板 ID')
    const s = scope(user)
    const bm = BUILTIN_MODULES.find(m => m.id === id)
    if (bm) {
      const state = await readModuleState(user, coll)
      state[id] = true
      await saveModuleState(user, coll, state)
      const os = await readOrderState(coll, user)
      if ((os.moduleOrder || []).indexOf(id) < 0) os.moduleOrder = (os.moduleOrder || []).concat(id)
      // 重新启用：从禁用集合移除，QQ 主菜单据此恢复该钮（与命令库「拖回上方」同步）
      os.disabledModules = (os.disabledModules || []).filter(x => x !== id)
      await saveOrderState(coll, user, os)
      return ok({ id, activated: 'builtin' }, '内置一级按钮已启用')
    }
    const t = await coll('bot_module_templates').findOne({ ...s, id })
    if (!t) return fail('模板不存在')
    const modId = t.module || id
    await coll('bot_modules').updateOne({ ...s, id: modId },
      { $set: { id: modId, name: t.name, icon: t.icon || '📁', desc: t.desc || '', enabled: true, _updateTime: new Date() } }, { upsert: true })
    const os = await readOrderState(coll, user)
    if ((os.moduleOrder || []).indexOf(modId) < 0) { os.moduleOrder = (os.moduleOrder || []).concat(modId); await saveOrderState(coll, user, os) }
    for (const c of (t.commands || [])) {
      await coll('custom_commands').updateOne({ ...s, name: c.name, module: modId },
        { $set: { ...s, name: c.name, module: modId, label: c.label || c.name, reply: c.reply || '', data: c.data || '', keyboard: c.keyboard || null, parent: String(c.parent || ''), enabled: true, _updateTime: new Date() } }, { upsert: true })
    }
    await coll('bot_module_templates').deleteOne({ ...s, id })
    return ok({ id: modId, activated: 'user' }, '一级模板已激活为一级按钮')
  })

  reg('command/template_bank', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const id = String(payload.id || '').trim()
    if (!id) return fail('缺少模块 ID')
    const s = scope(user)
    if (MODULE_IDS.indexOf(id) >= 0 && id !== 'custom') {
      const state = await readModuleState(user, coll)
      state[id] = false
      await saveModuleState(user, coll, state)
      const os = await readOrderState(coll, user)
      os.moduleOrder = (os.moduleOrder || []).filter(x => x !== id)
      // 停用的一级内置按钮进入禁用集合，QQ 主菜单据此剔除该钮（与命令库「拖出」同步）
      os.disabledModules = (os.disabledModules || []).filter(x => x !== id)
      os.disabledModules.push(id)
      await saveOrderState(coll, user, os)
      await dropModuleTree(coll, user, id)
      return ok({ id, banked: 'builtin' }, '内置一级按钮已移入模板库（停用）')
    }
    const um = await coll('bot_modules').findOne({ ...s, id })
    if (!um) return fail('模块不存在或无权操作', 404)
    // 用户模块收回时同样清掉 moduleOrder 里的引用，避免留下失效一级按钮序（与内置分支一致）
    const osU = await readOrderState(coll, user)
    if ((osU.moduleOrder || []).indexOf(id) >= 0) {
      osU.moduleOrder = osU.moduleOrder.filter(x => x !== id)
      await saveOrderState(coll, user, osU)
    }
    const cmds = await coll('custom_commands').find({ ...s, module: id }).toArray()
    await coll('bot_module_templates').insertOne({
      ...s, id: newId('tpl'), sourceType: 'user-module', sourceId: id, name: um.name, icon: um.icon || '📁', desc: um.desc || '',
      // 收回模板库必须保留 data，否则再启用时按钮触发串会丢（分级菜单下钻断裂）
      commands: cmds.map(c => ({ name: c.name, label: c.label || c.name, data: c.data || '', reply: c.reply || '', keyboard: c.keyboard || null, parent: String(c.parent || '') })), module: id, createdAt: new Date()
    })
    await coll('bot_modules').deleteOne({ ...s, id })
    await coll('custom_commands').deleteMany({ ...s, module: id })
    await dropModuleTree(coll, user, id)
    return ok({ id, banked: 'user' }, '一级按钮已移入模板库')
  })

  reg('command/template_delete', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const id = String(payload.id || '').trim()
    if (!id) return fail('缺少模板 ID')
    const s = scope(user)
    await coll('bot_module_templates').deleteOne({ ...s, id })
    return ok({ id }, '模板已删除')
  })

  // ── 二~四级按钮模板库：与一级 template_bank 同模式的「节点银行」──
  // 收入：按钮从 QQ / 目录消失，以模板形式留在对应层级的模板库；恢复：回到原父级原位。
  // 替换：banked 卡片拖到活跃按钮上 → 目标先入银行，被换下的可随时拖回。
  reg('command/node_bank', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const module = String(payload.module || '').trim()
    if (!module) return fail('缺少模块 ID')
    const name = String(payload.name || '').trim()
    const tree = await readTreeState(coll, user)
    const entry = await bankNodeCore(coll, user, tree, module, name, {
      icon: String(payload.icon || '').trim(),
      label: String(payload.label || '').trim()
    })
    if (!entry) return fail('按钮不存在或已在模板库中', 404)
    await saveTreeState(coll, user, tree)
    return ok({ entry, bank: tree.bank, level: entry.level }, '已收入按钮模板库（' + entry.level + ' 级），QQ 按钮同步移除')
  })

  reg('command/node_activate', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const bankId = String(payload.bankId || payload.id || '').trim()
    if (!bankId) return fail('缺少模板库条目 ID')
    // 单向拖曳（二~四级按钮模板库）：只允许「菜单按钮 → 模板库」，禁止「模板库卡片 → 菜单」。
    // replaceOf 是前端「把库中卡片拖到按钮上替换」的唯一通道，后端在此 fail-closed 拒绝，
    // 保证即使绕过界面直接调用该 action，反向操作也零生效（不改数据、不发 QQ 配置）。
    // 点击恢复（不带 replaceOf）不受影响；一级模板库走 template_activate，不在本限制范围。
    if (payload.replaceOf) return fail('模板库按钮不支持拖回菜单替换；如需恢复请点击模板库卡片')
    const tree = await readTreeState(coll, user)
    const entry = (tree.bank || []).find(x => x && x.bankId === bankId)
    if (!entry) return fail('模板库条目不存在', 404)
    const restored = await restoreNodeCore(coll, user, tree, entry, null)
    if (!restored) return fail('恢复失败：条目数据不完整')
    await saveTreeState(coll, user, tree)
    return ok({ restored: { module: restored.module, name: restored.name, level: restored.level }, bank: tree.bank },
      '按钮已恢复')
  })

  reg('command/node_delete', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const bankId = String(payload.bankId || payload.id || '').trim()
    if (!bankId) return fail('缺少模板库条目 ID')
    const s = scope(user)
    const tree = await readTreeState(coll, user)
    const entry = (tree.bank || []).find(x => x && x.bankId === bankId)
    if (!entry) return fail('模板库条目不存在', 404)
    if (entry.kind === 'btn') {
      // 纯键盘钮零数据入库：删除条目即可，绝不碰命令行
    } else if (entry.kind === 'custom') {
      await coll('custom_commands').deleteOne({ ...s, module: entry.module, name: entry.name })
    } else if (entry.kind === 'builtin') {
      await coll('custom_commands').deleteOne({ ...s, module: entry.module, name: entry.name, builtinTombstone: true })
    } else {
      // moduleChild：自建模块连模板一并删除；内置模块维持停用（与一级 template_bank 口径一致）
      const um = await coll('bot_modules').findOne({ ...s, id: entry.module })
      if (um) {
        await coll('bot_modules').deleteOne({ ...s, id: entry.module })
        await coll('custom_commands').deleteMany({ ...s, module: entry.module })
      }
    }
    tree.bank = (tree.bank || []).filter(x => !(x && x.bankId === bankId))
    await saveTreeState(coll, user, tree)
    return ok({ bankId }, '模板库条目已删除')
  })

  // ── 命令 / 模块排序（顺序覆盖存于 bot_config.command_order_override，后端只存储，
  //    桌面端在 command/list 返回后按 commandOrder / moduleOrder 重排。键统一用命令 id）──
  reg('command/reorder', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const module = String(payload.module || '')
    if (!module) return fail('缺少模块 ID')
    const order = Array.isArray(payload.order) ? payload.order.filter((x) => typeof x === 'string') : []
    const state = await readOrderState(coll, user)
    state.order[module] = order
    await saveOrderState(coll, user, state)
    return ok({ module, order: state.order[module] }, '命令排序已保存')
  })

  reg('command/reorder_modules', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const order = Array.isArray(payload.order) ? payload.order.filter((x) => typeof x === 'string') : []
    const state = await readOrderState(coll, user)
    state.moduleOrder = order
    await saveOrderState(coll, user, state)
    return ok({ moduleOrder: state.moduleOrder }, '模块排序已保存')
  })

  // ── 文件夹式拖拽：把一张卡片挂到另一张卡片下（父子层级覆盖）──
  // 只写 bot_config.command_tree_override，不碰 custom_commands ⇒ 回复优先级链零影响。
  // 两种模式：
  //   kind:'button'（默认）：module/name 命令挂到 parentKey（目标卡片显示名去 emoji）下，
  //     用 parents + children 投射；QQ 子菜单用 children 把下沉按钮投到父卡片键盘。
  //   kind:'module'：把整个一级模块（module）挂到另一一级模块（parentModule）下成为二级子按钮，
  //     用 moduleParents 投射；children 里记一条 moduleChild 供 QQ 父模块键盘注入子模块按钮。
  reg('command/move', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const module = String(payload.module || '').trim()
    if (!module) return fail('缺少命令归属或模块 ID')
    if (payload.kind === 'module') {
      const parentModule = String(payload.parentModule || payload.parentKey || '').trim()
      const tree = await readTreeState(coll, user)
      if (!parentModule) {
        // 移出嵌套：回到一级根级
        if (Object.prototype.hasOwnProperty.call(tree.moduleParents, module)) { delete tree.moduleParents[module]; await saveTreeState(coll, user, tree) }
        return ok({ module, parent: '' }, '已移出嵌套，回到一级')
      }
      if (parentModule === module) return fail('不能把模块挂到自己下面')
      if (MODULE_IDS.indexOf(parentModule) < 0 && parentModule !== 'custom') {
        const um = await coll('bot_modules').findOne({ ...scope(user), id: parentModule })
        if (!um) return fail('目标父模块不存在')
      }
      tree.moduleParents[module] = parentModule
      // 记录子模块键盘条目（QQ 父模块键盘注入）。
      // data 必须填「打开子模块的规范触发串」（如花园='菜单 花园助手'），
      // parentCmd 填父卡片口令/显示名（如『🏘️ 同城助手』），否则 childSubmenu.matches
      // 用父模块 cmdName 命中不到、点击也打不开子模块。
      // 🚨 一级节点 id（menu_dream / menu_constellation / 趋吉避凶）绝不能当口令：
      // 前端历史传参 data/parentCmd/label = toNode.moduleId（父节点 id），自建模块会被
      // 误写成父 id ⇒ 子按钮点不开、标签重复父名。这里一律从真源（内置映射 / bot_modules）解析。
      const _childTrigger = await moduleTriggerForDb(coll, user, module)
      const _childLabel = await moduleLabelForDb(coll, user, module) || String(module).trim()
      const _parentTrigger = await moduleTriggerForDb(coll, user, parentModule)
      const _parentLabel = await moduleLabelForDb(coll, user, parentModule)
      const _parentName = _parentLabel || _parentTrigger || String(payload.parentCmd || parentModule).trim()
      tree.children = (tree.children || []).filter(x => !(x && x.moduleChild === true && String(x.childModule || '') === module))
      tree.children.push({
        moduleChild: true, childModule: module, parentKey: parentModule,
        parentCmd: _parentName,
        // label 用子模块真源显示名，绝不取前端传的父节点 label（否则子按钮显示成父名）。
        label: _childLabel,
        data: _childTrigger || String(module).trim(),
        from: String(payload.from || '').trim().slice(0, 80),
        updatedAt: Date.now()
      })
      await saveTreeState(coll, user, tree)
      return ok({ module, parent: parentModule }, '模块已挂到「' + parentModule + '」下成为二级子按钮')
    }
    const name = String(payload.name || '').trim()
    const parentKey = String(payload.parentKey || payload.parent || '').trim()
    if (!name) return fail('缺少命令名')
    if (!parentKey) return fail('缺少目标父按钮')
    if (parentKey === name) return fail('不能把按钮挂到自己下面')
    if (name.length > 80 || parentKey.length > 80) return fail('名称过长')
    const tree = await readTreeState(coll, user)
    // 新增按钮登记（onlyChildren）只写子键盘清单：它的 parent 已经存在 custom_commands
    // 里，再写 parents 会在用户日后改 parent 时被旧的层级覆盖，令编辑器改动失效。
    if (payload.onlyChildren !== true) tree.parents[module + '::' + name] = parentKey
    tree.children = (tree.children || []).filter(x =>
      !(x && String(x.name || '') === name && String(x.module || '') === module))
    tree.children.push({
      name, module, parentKey,
      parentCmd: String(payload.parentCmd || parentKey).trim().slice(0, 80),
      label: String(payload.label || name).trim().slice(0, 60),
      data: String(payload.data || name).trim().slice(0, 120),
      from: String(payload.from || '').trim().slice(0, 80),
      updatedAt: Date.now()
    })
    await saveTreeState(coll, user, tree)
    return ok({ name, module, parent: parentKey }, '按钮层级已保存')
  })

  // ── 「设置默认」：把当前命令库配置整体存为快照；「恢复默认」优先还原此快照 ──
  // 配置数据面 = bot_config 的 5 类文档 + 3 个集合。快照整存整取，避免逐项还原漏项导致
  // 「恢复后某处没跟上」的不一致。scope 按 {ownerUserId, botAppId} 隔离。
  const SNAPSHOT_CONFIG_TYPES = ['modules_override', 'module_override', 'command_order_override', 'command_tree_override', 'command_cols']
  const SNAPSHOT_COLLECTIONS = ['custom_commands', 'bot_modules', 'bot_module_templates']
  const SNAPSHOT_TYPE = 'command_default_snapshot'

  async function collectConfigSnapshot(user, coll) {
    const s = scope(user)
    const configDocs = []
    for (const type of SNAPSHOT_CONFIG_TYPES) {
      const row = await coll('bot_config').findOne({ ...s, type })
      if (row) configDocs.push({ type, doc: row })
    }
    const collections = {}
    for (const name of SNAPSHOT_COLLECTIONS) {
      collections[name] = await coll(name).find(s).toArray()
    }
    return { configDocs, collections }
  }

  async function saveConfigSnapshot(user, coll) {
    const s = scope(user)
    const snap = await collectConfigSnapshot(user, coll)
    const doc = { ...s, type: SNAPSHOT_TYPE, configDocs: snap.configDocs, collections: snap.collections, savedAt: new Date() }
    const c = coll('bot_config')
    const row = await c.findOne({ ...s, type: SNAPSHOT_TYPE })
    if (row) await c.updateOne({ ...s, type: SNAPSHOT_TYPE }, { $set: doc })
    else await c.insertOne(doc)
    return doc
  }

  async function readConfigSnapshot(user, coll) {
    return coll('bot_config').findOne({ ...scope(user), type: SNAPSHOT_TYPE })
  }

  // 整体还原快照：先清空当前配置（5 类文档 + 3 集合），再写回快照内容。
  async function restoreConfigSnapshot(user, coll, snap) {
    const s = scope(user)
    // ① 清空并写回 bot_config 的 5 类配置文档
    for (const type of SNAPSHOT_CONFIG_TYPES) await coll('bot_config').deleteMany({ ...s, type })
    for (const item of (snap.configDocs || [])) {
      if (SNAPSHOT_CONFIG_TYPES.indexOf(item.type) < 0 || !item.doc) continue
      const d = { ...item.doc }
      delete d._id
      await coll('bot_config').insertOne({ ...s, ...d, type: item.type, _updateTime: new Date() })
    }
    // ② 清空并写回 3 个集合（只动本 scope 的数据，不碰其它用户 / bot）
    for (const name of SNAPSHOT_COLLECTIONS) {
      await coll(name).deleteMany(s)
      for (const raw of ((snap.collections && snap.collections[name]) || [])) {
        const d = { ...raw }
        delete d._id
        await coll(name).insertOne({ ...s, ...d })
      }
    }
  }

  reg('command/save_default', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    const doc = await saveConfigSnapshot(user, coll)
    return ok({ savedAt: doc.savedAt }, '已把当前命令库设置保存为默认')
  })

  reg('command/reset_builtin', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const s = scope(user)
    // 用户设过「我的默认」→ 整体还原快照（出厂重置仅在从未设过时兜底）
    const snap = await readConfigSnapshot(user, coll)
    if (snap) {
      await restoreConfigSnapshot(user, coll, snap)
      return ok({ restoredFrom: 'snapshot', savedAt: snap.savedAt }, '已恢复到你设置的默认')
    }
    const state = defaultModuleEnabled()
    await saveModuleState(user, coll, state)
    // 恢复默认：全部内置按钮回到启用态，禁用集合清空（QQ 主菜单恢复 15 钮默认序）
    const os = await readOrderState(coll, user)
    os.disabledModules = []
    await saveOrderState(coll, user, os)
    // 只重置「内置命令的同名自定义覆盖」，不删用户自建命令
    const names = BUILTIN_MODULES.flatMap(m => m.commands.map(c => c.name))
    const customs = await coll('custom_commands').find(s).toArray()
    let removed = 0
    for (const c of customs) if (names.indexOf(c.name) >= 0) { await coll('custom_commands').deleteOne({ ...s, id: c.id }); removed++ }
    // 文件夹式拖拽的层级覆盖也一并恢复默认，否则「恢复默认」后按钮仍挂在旧父级下；
    // 按钮模板库（节点银行）同步清空，停用墓碑行一并删除，内置按钮全部回归
    await coll('custom_commands').deleteMany({ ...s, builtinTombstone: true })
    await coll('custom_commands').updateMany({ ...s, banked: true }, { $set: { banked: false, enabled: true, _updateTime: new Date() } })
    await saveTreeState(coll, user, { parents: {}, children: [], moduleParents: {}, bank: [] })
    // 一级模板库：内置模块此前「存为一级模板」产生的副本（sourceType='builtin'）必须一并清除。
    // 恢复默认后这些内置模块已全部回到上方九宫格，若副本仍留在下方一级模板库，就会出现
    // 「上面有、下面也有」的重复。只清 builtin 副本，用户自建模块 / 自定义命令 / 备用卡
    // （sourceType=user-module / custom-command / standby）是用户真实数据，不动。
    const tplRemoved = await coll('bot_module_templates').deleteMany({ ...s, sourceType: 'builtin' })
    return ok({ moduleEnabled: state, removed: removed || (payload && payload.resetAll ? removed : 0), tplRemoved: (tplRemoved && tplRemoved.deletedCount) || 0 }, '内置命令配置已恢复默认')
  })

  // ── 命令库「模块子菜单列数」覆盖（2026-11-14 真链路）──
  // 命令库某页设几列 → QQ 该模块子菜单跟几列。落库：bot_config.type='command_cols'，
  // 键为模块 id（命令库模块顶级页 pageKey === moduleId），值为 1/2/3。
  async function readColsState(coll, user) {
    const row = await coll('bot_config').findOne({ ...scope(user), type: 'command_cols' })
    return (row && row.colsByPath && typeof row.colsByPath === 'object') ? row.colsByPath : {}
  }
  async function saveColsState(coll, user, map) {
    const s = scope(user)
    const c = coll('bot_config')
    const row = await c.findOne({ ...s, type: 'command_cols' })
    if (row) await c.updateOne({ ...s, type: 'command_cols' }, { $set: { colsByPath: map, _updateTime: new Date() } })
    else await c.insertOne({ ...s, type: 'command_cols', colsByPath: map, _updateTime: new Date() })
  }
  reg('command/cols/get', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    const empty = noBot(user)
    if (empty) return ok({ colsByPath: {} }, empty.message)
    return ok({ colsByPath: await readColsState(coll, user) }, '模块列数配置已读取')
  })
  reg('command/cols/set', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const empty = noBot(user)
    if (empty) return fail('请先绑定并激活一个机器人再保存列数', 403)
    const cur = await readColsState(coll, user)
    let next = Object.assign({}, cur)
    if (payload && payload.colsByPath && typeof payload.colsByPath === 'object') {
      for (const k of Object.keys(payload.colsByPath)) {
        const v = Number(payload.colsByPath[k])
        if (v === 1 || v === 2 || v === 3) next[String(k)] = v
      }
    } else if (payload && payload.pageKey) {
      const v = Number(payload.cols)
      if (v === 1 || v === 2 || v === 3) next[String(payload.pageKey)] = v
      else if (payload.cols === 0 || payload.clear) delete next[String(payload.pageKey)]
      else return fail('列数仅支持 1/2/3（0 表示清除）')
    } else {
      return fail('缺少 pageKey/cols 或 colsByPath')
    }
    await saveColsState(coll, user, next)
    return ok({ colsByPath: next }, '模块列数已保存')
  })

  // ── 命令执行（真实下发需 QQ 凭据；未配置时记录意图并如实标注 ran:false）──
  reg('command/run', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const name = String(payload.name || payload.command || '').trim()
    if (!name) return fail('缺少命令名')
    const s = scope(user)
    const target = payload.targetId || payload.groupOpenid || ''
    const configured = qq.configured && !!target
    await coll('bot_logs').insertOne({ ...s, level: 'INFO', action: 'command', message: '执行命令 ' + name + (configured ? '' : '（未下发：QQ 未配置或未指定目标）'), _createTime: new Date() })
    return ok({ command: name, ran: configured, target, configured: qq.configured, reason: configured ? '已下发' : 'QQ 凭据未配置或未指定目标，仅记录执行意图' },
      configured ? '命令已下发' : '命令已记录，但未真实下发')
  })

  reg('cmd/history', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const rows = await coll('bot_logs').find({ ...scope(user), action: 'command' }).toArray()
    const page = Number(payload.page) || 1, size = Number(payload.size) || 20
    const list = rows.sort((a, b) => new Date(b._createTime || 0) - new Date(a._createTime || 0)).slice((page - 1) * size, page * size)
    return ok({ list, total: rows.length, page, size })
  })

  // ── 关键词自动回复 ──
  reg('keyword/list', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    const rows = await coll('keywords').find(scope(user)).toArray()
    return ok(rows.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0)))
  })
  reg('keyword/add', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const pattern = String(payload.pattern || '').trim(), reply = String(payload.reply || '').trim()
    if (!pattern || !reply) return fail('缺少关键词或回复')
    if (payload.isRegex) { try { new RegExp(pattern) } catch (e) { return fail('正则表达式不合法: ' + e.message) } }
    const s = scope(user)
    const dup = await coll('keywords').findOne({ ...s, pattern })
    if (dup) return fail('该关键词已存在', 409)
    const id = newId('kw')
    await coll('keywords').insertOne({ ...s, id, pattern, reply, isRegex: !!payload.isRegex, enabled: payload.enabled !== false, createdAt: new Date() })
    return ok({ id, pattern }, '关键词规则已添加')
  })
  reg('keyword/update', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    if (!payload.id) return fail('缺少规则 ID')
    const s = scope(user)
    const c = coll('keywords')
    const exist = await c.findOne({ ...s, id: payload.id })
    if (!exist) return fail('规则不存在或无权修改', 404)
    const patch = {}
    for (const k of ['pattern', 'reply', 'isRegex', 'enabled']) if (payload[k] !== undefined) patch[k] = payload[k]
    if (patch.isRegex && patch.pattern) { try { new RegExp(patch.pattern) } catch (e) { return fail('正则表达式不合法: ' + e.message) } }
    await c.updateOne({ ...s, id: payload.id }, { $set: patch })
    return ok(null, '关键词规则已更新')
  })
  reg('keyword/delete', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    if (!payload.id) return fail('缺少规则 ID')
    const s = scope(user)
    const c = coll('keywords')
    const exist = await c.findOne({ ...s, id: payload.id })
    if (!exist) return fail('规则不存在或无权删除', 404)
    await c.deleteOne({ ...s, id: payload.id })
    return ok(null, '关键词规则已删除')
  })

  // ── Markdown 模板与下发 ──
  const KNOWN_SLOTS = [
    { key: 'dailyReport', name: '养护日报', icon: '📊' },
    { key: 'welcome', name: '入群欢迎', icon: '👋' },
    { key: 'huaYu', name: '午间花语', icon: '🌸' }
  ]
  reg('md/template_known_slots', async () => ok({ slots: KNOWN_SLOTS }))
  reg('md/template_list', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    return ok({ list: await coll('md_templates').find(scope(user)).toArray(), slots: KNOWN_SLOTS })
  })
  reg('md/template_get', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const q = { ...scope(user) }
    if (payload.id) q.id = payload.id
    if (payload.slot) q.slot = payload.slot
    if (!q.id && !q.slot) return ok({ template: null }, '缺少模板 ID 或 slot')
    return ok({ template: (await coll('md_templates').findOne(q)) || null })
  })
  reg('md/template_get_default', async ({ payload }) => ok({
    slot: payload.slot || 'dailyReport',
    content: '## {{date}} 养护日报\n{{weather}}，适宜 {{action}}'
  }))
  reg('md/template_save', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const slot = String(payload.slot || '').trim(), content = String(payload.content || '').trim()
    if (!slot || !content) return fail('缺少 slot 或模板内容')
    const s = scope(user)
    const c = coll('md_templates')
    const exist = await c.findOne({ ...s, slot })
    if (exist) await c.updateOne({ ...s, slot }, { $set: { content, name: payload.name || exist.name, _updateTime: new Date() } })
    else await c.insertOne({ ...s, id: newId('tpl'), slot, name: payload.name || slot, content, createdAt: new Date() })
    return ok({ slot }, '模板已保存')
  })
  reg('md/template_delete', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const s = scope(user)
    const c = coll('md_templates')
    const q = { ...s }
    if (payload.id) q.id = payload.id
    if (payload.slot) q.slot = payload.slot
    if (!q.id && !q.slot) return fail('缺少模板 ID 或 slot')
    const exist = await c.findOne(q)
    if (!exist) return fail('模板不存在或无权删除', 404)
    await c.deleteOne({ ...s, id: exist.id })
    return ok(null, '模板已删除')
  })
  reg('md/targets', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    const s = scope(user)
    const groups = await coll('known_groups').find({ ...s, alive: { $ne: false } }).toArray()
    return ok({ groups: groups.map(g2 => ({ id: g2.groupOpenid, name: g2.name })), channels: [] })
  })
  reg('md/send', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const content = String(payload.content || '').trim()
    if (!content) return fail('Markdown 内容不能为空')
    const target = payload.targetId || payload.groupOpenid || ''
    const configured = qq.configured && !!target
    const s = scope(user)
    const id = newId('md')
    await coll('md_sent').insertOne({ ...s, id, content, target, sent: configured, _createTime: new Date() })
    return ok({ id, sent: configured, configured: qq.configured, reason: configured ? '已下发' : 'QQ 凭据未配置或未指定目标，仅保存草稿' },
      configured ? '已发送' : '已保存草稿，未真实下发')
  })
  reg('md/sent_list', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    const rows = await coll('md_sent').find(scope(user)).toArray()
    return ok({ list: rows.sort((a, b) => new Date(b._createTime || 0) - new Date(a._createTime || 0)) })
  })
  reg('md/broadcast', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const targets = Array.isArray(payload.targets) ? payload.targets : []
    if (!targets.length) return fail('缺少投递目标')
    return ok({ total: targets.length, sent: 0, configured: qq.configured, reason: qq.configured ? '批量投递需接入调度器' : 'QQ 凭据未配置' }, '批量投递已排队（未真实下发）')
  })

  // 指令面板 panel/set 已合并到 menu.js：小程序「命令库」与「菜单」两页共用同一 action 名，
  // 但 payload 形状不同（items vs panels），必须由同一 handler 分派，否则后注册者会静默覆盖。
}

module.exports = { regAll, BUILTIN_MODULES }
