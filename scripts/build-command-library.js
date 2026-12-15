// 生成完整命令库种子 desktop/src/data/builtinCommands.json。
//
// 唯一真源是 server/src/data/commandLibrary.js（聚合 menuCatalog / commandDefs /
// groupToolSpecs 三方），本脚本只做两件事：
//   1) 保留旧种子里人工编写的默认回复 / 描述 / 键盘（按 模块 id + 命令名 命中）；
//   2) 把旧种子里骨架没有的历史条目（如「禁言(频道版)」）追加回去，绝不丢数据。
// 幂等：可反复运行，第二次起旧种子已是完整库，合并结果不变。
//
// 用法：node scripts/build-command-library.js
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const ROOT = path.resolve(__dirname, '..')
const OUT = path.join(ROOT, 'desktop/src/data/builtinCommands.json')
const LIB = require(path.join(ROOT, 'server/src/data/commandLibrary.js'))
const TW = require(path.join(ROOT, 'server/src/data/taskWizardSpec.js'))
const { buildCommandModules, DEF_MODULE_TO_MENU, DEF_TO_TOP } = LIB

// 定时向导的 6 个节点（定时任务 + 5 步）是独立入口，任何命令都不得再把它们当别名：
// 桌面菜单视图按「名字精确 或 别名」找子节点，别名先命中就会把整棵向导树挡掉。
// 旧种子曾把「定时任务」写成「群任务」的别名，必须在这里清掉，否则重建后又复活。
const WIZ_RESERVED = new Set([TW.ROOT_NAME].concat(TW.STEPS.map((s) => s.name)))
function keepAliases(list) {
  return (Array.isArray(list) ? list : []).filter((a) => !WIZ_RESERVED.has(String(a == null ? '' : a)))
}

function readOld() {
  try { return JSON.parse(fs.readFileSync(OUT, 'utf8')) } catch (e) { return [] }
}

function sig(v) {
  return crypto.createHash('sha1').update(String(v == null ? '' : JSON.stringify(v))).digest('hex').slice(0, 12)
}
function hasRows(kb) {
  if (!kb) return false
  const rows = (kb.content && kb.content.rows) || kb.rows || (Array.isArray(kb) ? kb : [])
  return Array.isArray(rows) && rows.length > 0
}
// 内容取值：真源优先（仅菜单类条目），同时尊重用户在命令库里改过的回复 / 键盘。
// 用 12 位哈希快照代替整份内容副本：旧值 == 上次真源 → 采用新真源；
// 旧值被用户改过 → 保留。避免菜单真源更新后种子永远停在旧文案。
// 历史 bug：旧代码 `typeof o.reply === 'string' ? o.reply : c.reply` 把空串
// 当成有效值，导致菜单 181 条回复 / 键盘永远是空的。
function pickContent(o, key, truth, allowTruth) {
  const oldVal = o ? o[key] : null
  const sigKey = key === 'reply' ? 'srcReplySig' : 'srcKbSig'
  const oldSig = o ? o[sigKey] : ''
  const hasTruth = key === 'reply' ? !!(truth && String(truth).trim()) : hasRows(truth)
  const empty = key === 'reply' ? '' : null
  if (!hasTruth || !allowTruth) {
    const hasOld = oldVal != null && (key === 'reply' ? !!String(oldVal).trim() : hasRows(oldVal))
    return { value: hasOld ? oldVal : (truth != null ? truth : empty), sig: oldSig || '' }
  }
  const truthSig = sig(truth)
  const hasOld = oldVal != null && (key === 'reply' ? !!String(oldVal).trim() : hasRows(oldVal))
  const untouched = !hasOld || !oldSig || sig(oldVal) === oldSig
  return untouched ? { value: truth, sig: truthSig } : { value: oldVal, sig: oldSig }
}

const old = readOld()
const oldByKey = new Map()      // moduleId::name → 旧条目
const oldModById = new Map()
for (const m of old) {
  oldModById.set(m.id, m)
  for (const c of (m.commands || [])) oldByKey.set(m.id + '::' + c.name, c)
}

const modules = buildCommandModules()
// 2026-11-20：真源是唯一权威，donor 只补「真源完全没有」的历史条目。
// 旧种子里同一命令常在多个模块留副本（30 个 defs 功能命令曾被错误挂在
// menu_help），若按模块回灌会把已迁到 menu_garden 的命令重新塞回 help，
// 并强制 parent='📖 使用说明'，破坏层级归属修正。用全局真源名集合拦截。
const truthNames = new Set()
for (const tm of modules) for (const c of (tm.commands || [])) truthNames.add(c.name)
const seenByModule = new Map()

for (const m of modules) {
  const seen = new Set()
  // 2026-11-11：命令库顶层只剩 15 个一级节点，模块名 / 说明一律跟随
  // menuCatalog 真源（一级按钮改名、desc 变更都要生效），不被旧种子锁死。

  m.commands = m.commands.map((c) => {
    const key = m.id + '::' + c.name
    seen.add(c.name)
    // 旧 defs 模块的命令已并入一级节点：按「旧模块 id::命令名」命中，
    // 保住用户改过的回复 / 键盘和稳定 id，避免重构后排序覆盖漂移。
    const legacyKey = c.legacyModule ? (c.legacyModule + '::' + c.name) : ''
    const o = (legacyKey && oldByKey.get(legacyKey)) || oldByKey.get(key)
    // 2026-11-11：命令定义（defs）的回复 / 键盘同样来自权威真源，也必须参与
    // 签名比对，否则真源文案改了（如主菜单帮助精简）种子会永远停在旧值。
    const fromTruth = c.source === 'menu' || c.source === 'defs_kb' || c.source === 'defs' ||
      c.source === 'task_wizard' || c.source === 'group_tools'
    let rp = pickContent(o, 'reply', c.reply || '', fromTruth)
    // group_tools 真源 reply 为空（定时订阅三兄弟卡走 contentRef 指 L2 真源）时，
    // 清掉旧版「真源缺失时代」生成的无签名 reply —— 无签名说明不是用户改的，
    // 是此前生成器留下的通用文案，不清则永远盖不掉（2026-11-18）。
    if (c.source === 'group_tools' && !String(c.reply || '').trim() &&
        o && o.source === 'group_tools' && String((o && o.reply) || '').trim() && !(o && o.srcReplySig)) {
      rp = { value: '', sig: '' }
    }
    const kb = pickContent(o, 'keyboard', c.keyboard || null, fromTruth)
    const base = {
      id: (o && o.id) || '',
      name: c.name,
      aliases: keepAliases((o && Array.isArray(o.aliases)) ? o.aliases : (c.aliases || [])),
      description: (o && o.description) || c.description || '',
      module: m.id,
      builtin: true,
      adminLevel: (o && typeof o.adminLevel === 'number') ? o.adminLevel : 0,
      usage: (o && o.usage) || c.usage || '/' + c.name,
      reply: rp.value,
      keyboard: kb.value,
      enabled: (o && o.enabled !== undefined) ? o.enabled : (c.enabled !== false),
      level: c.level || 2,
      parent: c.parent || '',
      path: c.path || '',
      label: c.label || '',
      source: c.source || 'defs'
    }
    if (rp.sig) base.srcReplySig = rp.sig
    if (kb.sig) base.srcKbSig = kb.sig
    if (c.contentSource) base.contentSource = c.contentSource
    if (c.contentRef) base.contentRef = c.contentRef
    if (c.inherited) base.inherited = true
    if (c.alsoLabels && c.alsoLabels.length) base.alsoLabels = c.alsoLabels
    if (c.aliasOf) base.aliasOf = c.aliasOf
    if (c.template) base.template = true
    if (c.isLink) base.isLink = true
    if (c.legacyModule) base.legacyModule = c.legacyModule
    return base
  })

  // 旧种子独有的历史条目「只增不删」：同 id 的旧模块 + 归并进本节点的
  // 10 个旧 defs 模块都算 donor。旧版只查同 id，删掉 defs 顶层模块后
  // 「禁言(频道版)」「浇水提醒(重复)」等历史命令会静默丢失，这里补上。
  const donors = old.filter((om) => om.id === m.id || DEF_MODULE_TO_MENU[om.id] === m.id)
  for (const om of donors) {
    for (const c of (om.commands || [])) {
      if (seen.has(c.name)) continue
      // 一级节点改名后旧的 L1 骨架是孤儿，不能把旧主菜单长文案继续留在命令库里
      if (c.level === 1 && c.source === 'menu') continue
      // 真源已收录的命令不再从旧种子回灌：旧副本的 parent/path 是历史错误归属，
      // 回灌会覆盖真源修正（如 30 个功能命令从「使用说明」迁到「花园助手」）。
      if (truthNames.has(c.name)) continue
      seen.add(c.name)
      m.commands.push(Object.assign({}, c, {
        module: m.id, builtin: true,
        level: c.level || 2,
        // 旧 path 形如「基础系统 / reload」，统一改成逐级分隔符，
        // 与真源「一级节点 › 子口令」保持一致，方便页面逐级展示
        parent: m.name,
        path: m.name + ' › ' + c.name,
        source: c.source || 'legacy'
      }))
    }
  }
  // 追加的历史条目可能打乱逐级顺序，重新稳定排序回 L1 → L2 → L3 → L4
  m.commands.sort((a, b) => (a.level || 2) - (b.level || 2))
  seenByModule.set(m.id, seen)
}

// 旧种子里整个模块都不在新真源中的情况（防御性保留）。
// 2026-11-11：10 个旧 defs 顶层模块已按 DEF_MODULE_TO_MENU 归并到 15 个
// 一级节点，**绝不能再作为 legacy 模块复活**，否则界面又会冒出两个「同城助手」。
const legacyDefIds = new Set(Object.keys(DEF_MODULE_TO_MENU))
for (const om of old) {
  if (modules.some((m) => m.id === om.id)) continue
  if (legacyDefIds.has(om.id)) continue
  modules.push({
    id: om.id, name: om.name, desc: om.desc || '', enabled: true, kind: 'legacy',
    commands: (om.commands || []).map((c) => Object.assign({}, c, { level: c.level || 2, source: 'legacy' }))
  })
}

fs.writeFileSync(OUT, JSON.stringify(modules, null, 2) + '\n', 'utf8')

// 同步输出「完整按钮配置」文档：结构清晰、按顶级节点归类，便于后续归类与编辑。
// 文档由同一份真源驱动，不手抄，杜绝「文档与命令库再次不一致」。
const DOC = path.join(ROOT, 'docs/QQ机器人完整口令库.md')
function esc(s) { return String(s == null ? '' : s).replace(/\|/g, '\\|').replace(/\n/g, ' ') }
function kbCount(kb) {
  if (!kb) return 0
  const rows = (kb.content && kb.content.rows) || kb.rows || (Array.isArray(kb) ? kb : [])
  return rows.reduce((n, r) => n + ((r && r.buttons) || []).length, 0)
}
function writeDoc(mods) {
  const L = []
  const total = mods.reduce((n, m) => n + m.commands.length, 0)
  const lvAll = { 1: 0, 2: 0, 3: 0, 4: 0 }
  for (const m of mods) for (const c of m.commands) {
    const k = c.level || 2
    if (lvAll[k] !== undefined) lvAll[k]++
  }
  L.push('# QQ 机器人完整口令库（自动生成，勿手改）', '')
  L.push('> 唯一真源：`server/src/data/commandLibrary.js`（聚合 `menuCatalog.js` / `commandDefs.js` / `groupToolSpecs.js`）')
  L.push('> 生成命令：`node scripts/build-command-library.js` → 同时写出 `desktop/src/data/builtinCommands.json` 与本文档')
  L.push('> 校验命令：`node scripts/verify-command-library.js`')
  L.push('')
  L.push('**规模**：' + mods.length + ' 个一级口令节点（与 QQ 主菜单 15 钮一一对应）/ ' + total + ' 条口令。')
  L.push('**逐级**：L1 ' + lvAll[1] + ' · L2 ' + lvAll[2] + ' · L3 ' + lvAll[3] + ' · L4 ' + lvAll[4] + '。')
  L.push('')
  L.push('## 一、一级口令节点总览', '')
  L.push('| 模块 id | 一级节点 | L1 | L2 | L3 | L4 | 合计 | 说明 |')
  L.push('|---|---|---:|---:|---:|---:|---:|---|')
  for (const m of mods) {
    const c = { 1: 0, 2: 0, 3: 0, 4: 0 }
    for (const x of m.commands) { const k = x.level || 2; if (c[k] !== undefined) c[k]++ }
    L.push('| `' + m.id + '` | ' + esc(m.name) + ' | ' + c[1] + ' | ' + c[2] + ' | ' + c[3] + ' | ' + c[4] + ' | ' +
      m.commands.length + ' | ' + esc(m.desc || '') + ' |')
  }
  L.push('')
  L.push('## 二、逐级口令明细（L1 → L2 → L3 → L4）', '')
  L.push('层级：`L1` 一级主钮 · `L2` 二级分类 / 命令定义 · `L3` 三级按钮 · `L4` 群工具磁贴深层口令。')
  L.push('「口令」列即 QQ 里真实可点 / 可发的触发内容；同一节点内按层级逐级往下排列。', '')
  const LV_NAME = { 1: '一级主钮', 2: '二级口令 / 命令定义', 3: '三级按钮', 4: '四级 / 深层口令' }
  for (const m of mods) {
    L.push('### ' + esc(m.name) + ' · `' + m.id + '`', '')
    L.push('> ' + esc(m.desc || '') + ' · 共 ' + m.commands.length + ' 条', '')
    for (const lv of [1, 2, 3, 4]) {
      const rows = m.commands.filter((c) => (c.level || 2) === lv)
      if (!rows.length) continue
      L.push('#### L' + lv + ' · ' + LV_NAME[lv] + '（' + rows.length + ' 条）', '')
      L.push('| 口令 | 按钮名 | 归属路径 | 上级 | 回复 | 键盘 | 内容来源 |')
      L.push('|---|---|---|---|---:|---:|---|')
      for (const c of rows) {
        const replyLen = String(c.reply || '').length
        const btnCount = kbCount(c.keyboard)
        const from = c.contentRef ? '继承「' + esc(c.contentRef) + '」' : (c.contentSource ? esc(c.contentSource) : '—')
        L.push('| `' + esc(c.name) + '` | ' + esc(c.label || '') + ' | ' +
          esc(c.path || '') + ' | ' + esc(c.parent || '—') + ' | ' + replyLen + ' 字 | ' + btnCount + ' 钮 | ' + from + ' |')
      }
      L.push('')
    }
  }
  L.push('## 三、旧「命令定义」模块归并映射', '')
  L.push('2026-11-11 起命令库顶层只保留 15 个一级节点，原 10 个命令定义模块的口令已按此表并入所属节点，不再平行展示（避免两个「同城助手」）。', '')
  L.push('| 旧模块 id | 旧模块名 | 归并到一级节点 |')
  L.push('|---|---|---|')
  for (const meta of LIB.DEF_MODULES) {
    const top = DEF_TO_TOP[meta.id] || '使用说明'
    L.push('| `' + meta.id + '` | ' + esc(meta.name) + ' | ' + esc(top) + ' (`' + (DEF_MODULE_TO_MENU[meta.id] || '') + '`) |')
  }
  L.push('')
  L.push('## 四、维护方式', '')
  L.push('1. 菜单要加按钮 → 改 `server/src/data/menuCatalog.js`；要加可发口令 → 改 `server/src/data/commandDefs.js`；群工具磁贴 → 改 `server/src/data/groupToolSpecs.js`。')
  L.push('2. 顶级节点 / 二级分类归属映射在 `server/src/data/commandLibrary.js` 的 `TOP_SLUG` / `CATEGORY_TOP` / `DEF_TO_TOP`，新增一级节点时同步补映射。')
  L.push('3. 跑 `node scripts/build-command-library.js` 重建种子与本文档；`node scripts/verify-command-library.js` 验零遗漏；`npm --prefix desktop run build` 重建桌面端产物。')
  L.push('4. 桌面端实际加载 `desktop/dist`，改完须**完全退出客户端重开**；后端改了 `server/src`，由守护自动换版或托盘退出重开。')
  L.push('')
  fs.writeFileSync(DOC, L.join('\n'), 'utf8')
}
writeDoc(modules)

const total = modules.reduce((n, m) => n + m.commands.length, 0)
const byKind = {}
for (const m of modules) byKind[m.kind || '?'] = (byKind[m.kind || '?'] || 0) + m.commands.length
console.log('[build-command-library] 已生成 ' + path.relative(ROOT, OUT))
console.log('[build-command-library] 已生成 ' + path.relative(ROOT, DOC))
console.log('  模块 ' + modules.length + ' 个 / 命令 ' + total + ' 条')
console.log('  分类 ' + JSON.stringify(byKind))
console.log('  旧种子 ' + old.reduce((n, m) => n + (m.commands || []).length, 0) + ' 条已并入')
