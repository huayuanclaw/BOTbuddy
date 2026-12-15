import React from 'react'
import { Page } from '@/wx/page-runtime'
import { call, callAuto } from '@/lib/api'
import BUILTIN_MODULES from '@/data/builtinCommands.json'
import './commands.css'

// 命令库（P3 核心切片）：命令目录 / 搜索 / 命令开关 / 模块开关 / 自定义命令增删改 / 执行 /
// 关键词自动回复 / Markdown 模板与下发 / 指令面板规范预检。
// 契约对齐小程序 pages/commands/commands.js；命令库数据以云端 command/list 为主，
// 但内置命令种子（默认口令 + 回复，见 src/data/builtinCommands.json，移植自小程序
// mock-builtin.js 的 MOCK_BUILTIN_MODULES）作为本地兜底与合并基线，确保即便云端无内置
// 基线或数据异常，桌面端命令库仍始终有完整的默认口令与回复（对齐小程序防御性降级逻辑）。
const TABS = [
  { key: 'commands', name: '命令库' },
  { key: 'keywords', name: '关键词' },
  { key: 'md', name: 'Markdown' }
]

// 逐级编辑：0 全部，1~4 分别只显示一级主钮 / 二级 / 三级 / 四级口令
const LEVEL_FILTERS = [
  { n: '全部', v: 0 },
  { n: 'L1 一级', v: 1 },
  { n: 'L2 二级', v: 2 },
  { n: 'L3 三级', v: 3 },
  { n: 'L4 四级', v: 4 }
]

// ── 按钮模板库按「层级页面」归位 ──
// 逐级页面的 depth：0=一级按钮页，1=二级按钮页，2=三级，3=四级。
// 一级页面只有「一级模板库」，节点银行不在这里混放；二/三/四级页面各显示本层级
// 收入过的按钮（后端 cmdLevel 上限 4，更深的层级封顶到四级）。
function bankLevelOfDepth(depth: number): number {
  const d = Number(depth || 0)
  if (d < 1) return 0
  return Math.min(d + 1, 4)
}
// 当前下钻所在的一级模块 id —— 二~四级按钮模板库「模块范围」的唯一来源。
// 菜单视图里 navPath[0] 是一级模块的 pathKey（= moduleId 字符串，见 buildModuleNode）；
// 兼容 openL1/openGroup 遗留的对象形态 {moduleId,key,label}，以及模块嵌套的 "父 > 子" pathKey。
// 取首段即可锁定一级模块：即使下钻到嵌套子模块，其命令的 module 仍归属该一级模块。
function activeModuleIdOf(navPath: any[]): string {
  const np = navPath || []
  if (!np.length) return ''
  const first = np[0]
  if (first && typeof first === 'object') return String(first.moduleId || first.id || '')
  return String(first || '').split(' > ')[0]
}
// 模板库按「模块 + 层级」双重过滤：模块隔离（不混入其他一级模块的按钮）+ 层级归位。
// moduleId 省略时退化为旧行为（仅按层级），兼容历史调用；不按 parent 过滤——模板库
// 要展示的是「该模块内该层级的全部按钮」，与设置框「仅直接子按钮」形成明确分工。
function bankItemsOfLevel(bank: any[], level: number, moduleId?: string): any[] {
  if (!level) return []
  const mid = String(moduleId || '')
  return (bank || []).filter((b: any) => {
    if (Number(b.level) !== level) return false
    if (mid && String(b.module || b.moduleId || '') !== mid) return false
    return true
  })
}

// ── 单向拖曳策略（唯一真源；只作用于二~四级按钮模板库）──
// 需求：只允许「命令库菜单按钮 → 模板库」，禁止「模板库卡片 → 菜单按钮」的反向拖拽。
// 'block'     库内卡片落回菜单（旧的「拖到按钮上替换」通道）→ 一律拦截，不发 action、零数据改动；
// 'allow'     菜单按钮落入模板库（收入）→ 保持原有行为；
// 'unrelated' 其它拖拽（含一级模板库的 'bank'、树内文件夹式拖拽）→ 不干预，范围外零影响。
function nodeBankDropPolicy(dragKind: string): string {
  const k = String(dragKind || '')
  if (k === 'node-bank') return 'block'
  if (k === 'tree' || k === 'active-mod') return 'allow'
  return 'unrelated'
}

// ── 命令库内容：从 miniprogram/pages/commands/commands.js 移植 ──
// 这些常量原本住在小程序分包内，桌面端此前缺失，导致 Markdown 编辑只能手敲、
// 命令编辑器模块只能填自由文本。现将「命令库内容」整体复制进软件并升级交互。

// Markdown 语法模板（点击即插入到编辑器末尾）
const SYNTAX_TEMPLATES = [
  { name: '一级标题', text: '# {title}' },
  { name: '二级标题', text: '## {title}' },
  { name: '加粗', text: '**{text}**' },
  { name: '链接', text: '[{label}]({url})' },
  { name: '无序列表', text: '- {item}\n- {item}\n- {item}' },
  { name: '图片', text: '![{alt}]({url})' },
  { name: '引用', text: '> {quote}' },
  { name: '分割线', text: '---' }
]

// 快捷预设（常用消息模板，点击即载入编辑器）
const QUICK_PRESETS = [
  { name: '欢迎新人', content: '![avatar #100px #100px](https://thirdqq.qlogo.cn/qqapp/1903406947/8147)\n欢迎加入本群！请阅读以下群规：\n\n1. **文明发言** — 禁止广告、刷屏、政治敏感内容\n2. **互助友爱** — 有问题 @群主 或管理员\n3. **违规处理** — 警告→禁言→踢出\n\n祝你在群里玩得开心！' },
  { name: '群公告', content: '## 📢 群公告\n\n{content}\n\n---\n*发布时间：{date}*' },
  { name: '常见问答', content: '## ❓ 常见问题\n\n**Q: 如何使用机器人？**\nA: 直接发送指令即可，如 `/帮助`\n\n**Q: 如何查看我的数据？**\nA: 进入小程序「仪表盘」页面\n\n---\n*更多问题请联系管理员*' },
  { name: '活动通知', content: '## 🎮 {活动名称}\n\n⏰ 时间：{time}\n📍 地点：{location}\n\n### 活动详情\n{details}\n\n---\n*点击下方按钮报名*' }
]

// 命令归属模块：直接从完整命令库种子生成，保证 15 个一级口令节点都能在
// 「新增命令 / 保存为命令」下拉里选到；避免手写清单与真源再次漂移。
// 2026-11-11 结构升级：顶层只剩 15 个一级节点，原 10 个命令定义模块已并入，
// 下拉里不再出现 community / group_tools 等旧 id（后端仍兼容为别名）。
const CMD_MODULE_OPTIONS = [
  { value: 'custom', label: '自定义' },
  ...(BUILTIN_MODULES as any[]).map((m: any) => ({ value: String(m.id), label: String(m.name || m.id) }))
]

// 动态模块下拉：在「自定义 + 内置模块」基础上，把后端目录里出现的用户自建模块
// （来自 bot_modules，含五个 ShowAPI 用户模块：星座 / 藏头诗 / 毒鸡汤 / 热词 / 生肖）
// 一并纳入，使「新增命令 / 保存为命令」能把命令归属到这些一级节点。与命令库目录
// （this.data.modules，经 command/list + mergeCatalog 合并）口径完全一致，避免出现
// 「模块已在目录里、却在下拉里选不到」的断层。用户模块保留 bot_modules 来源，
// 不并入 BUILTIN_MODULES，以继续走 ShowAPI 插件的认领链路。
function buildModuleOptions(mods: any[]): any[] {
  const opts: any[] = [
    { value: 'custom', label: '自定义' },
    ...(BUILTIN_MODULES as any[]).map((m: any) => ({ value: String(m.id), label: String(m.name || m.id) }))
  ]
  const seen = new Set(opts.map((o) => o.value))
  for (const m of (mods || [])) {
    const id = String(m.id)
    if (seen.has(id)) continue
    seen.add(id)
    opts.push({ value: id, label: String(m.name || id) + (m.userModule ? '（自建）' : '') })
  }
  return opts
}

const CMD_ADMIN_LEVELS = ['所有人', '管理员', '群主']

// ── 按钮键盘编辑器（移植自小程序命令库内容）──
// QQ 官方 action.type 实际只有 0/1/2 三种；「URL(3)」是桌面端语义层命名，
// 序列化时统一映射回 type=0（链接）。4 个 picker 索引 ↔ 真实协议值：0→2 指令、1→1 回调、2→0 链接、3→0 URL
const BTN_TYPES = ['指令(2)', '回调(1)', '链接(0)', 'URL(3)']
const BTN_TYPE_VALS = [2, 1, 0, 0]
const BTN_DATA_PLACEHOLDERS = ['输入要触发的指令（如 /help）', '输入回调携带的数据（bot 会透传）', '输入跳转链接（http/https）', '输入完整 URL（含 https://）']
const BTN_TYPE_COLOR_CLASS = ['kb-type-cmd', 'kb-type-cb', 'kb-type-link', 'kb-type-url']
const BTN_PERMS = ['指定人', '管理员', '所有人']
const BTN_STYLES = ['灰线框', '蓝线框', '白字', '蓝底白字']

// QQ 指令面板规范（bot.q.qq.com/wiki → 指令配置）：名称 ≤8 字、面板总数 ≤24
const QQ_PANEL_NAME_MAX = 8
const QQ_PANEL_TOTAL_MAX = 24
const QQ_PANEL_SCENES = [
  { key: 'group', name: '群聊' },
  { key: 'c2c', name: '单聊' },
  { key: 'channel', name: '频道' },
  { key: 'dm', name: '频道私信' }
]

// QQ type 值 → picker 下标（type=0 对应链接/URL 两个索引，取第一个匹配）
function typeToIdx(t: number) {
  const i = BTN_TYPE_VALS.indexOf(Number(t))
  return i >= 0 ? i : 0
}

// 北京时间的简短时间戳（供快捷预设 {date} 占位）
function fmtDate(ts?: number) {
  const d = new Date(ts || Date.now())
  const p = (n: number) => (n < 10 ? '0' + n : '' + n)
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
}

// ── 内置命令种子（默认口令 + 回复）──
// 移植自小程序 mock-builtin.js 的 MOCK_BUILTIN_MODULES（7 模块 / 105 条命令），
// 用作本地兜底与合并基线，确保桌面端命令库始终有完整的默认口令与回复（对齐小程序）。
function cloneSeed(): any[] {
  const seed = JSON.parse(JSON.stringify(BUILTIN_MODULES))
  // 为种子命令生成稳定 id（基于「模块+命令名」），使内置命令也能被编辑/覆盖；
  // id 稳定 → 多次刷新后编辑结果仍可通过 name 命中合并逻辑，不会漂移。
  for (const m of seed) for (const c of (m.commands || [])) {
    if (!c.id) c.id = 'seed_' + m.id + '_' + String(c.name || '').replace(/[^a-zA-Z0-9一-龥]/g, '_')
  }
  return seed
}
function countCmds(mods: any[]): number {
  return (mods || []).reduce((s, m) => s + (m.commands || []).length, 0)
}
// 完整列表的模块标题：内置一级节点的 name 本身就带 emoji（"🌸 花园助手"），
// 而 bot_modules 类的 node（星座/藏头诗/毒鸡汤/生肖/热词）name 是裸名、图标单存
// 在 icon 字段里。这里统一成「图标 + 名称」，与其它一级节点观感一致；name 已含
// 该图标时原样返回，绝不出现双图标。
function modDisplayName(m: any): string {
  const name = String((m && m.name) || '')
  const icon = String((m && m.icon) || '')
  if (!icon || name.indexOf(icon) === 0) return name
  return icon + ' ' + name
}
// 层级统计摘要：只列「有命令」的层级，省空间也不误导
// 例：{1:0,2:20,3:0,4:0} → 'L2 20'；全 0 → '无命令'
function lvSummaryOf(st: any): string {
  const parts: string[] = []
  for (const k of [1, 2, 3, 4]) {
    const n = Number((st && st[k]) || 0)
    if (n > 0) parts.push('L' + k + ' ' + n)
  }
  return parts.length ? parts.join(' · ') : '无命令'
}
// 后端命令按 name + 别名建索引，便于与种子合并
function indexBackend(mods: any[]): Map<string, any> {
  const map = new Map<string, any>()
  for (const m of mods || []) {
    for (const c of (m.commands || [])) {
      if (c.name) {
        // 同模块键优先：菜单按钮树与命令定义模块常有同名口令
        //（如「花园游戏」既是二级分类也是游戏命令），不能互相串层级。
        map.set(m.id + '::' + c.name, c)
        if (!map.has(c.name)) map.set(c.name, c)
      }
      for (const a of (c.aliases || [])) if (a) map.set(a, c)
    }
  }
  return map
}
// 合并策略（对齐小程序 buildCatalog + _isCmdDataBad）：
// 以种子（默认口令+回复）为骨架，用后端同名/同别名命令覆盖（含用户编辑的 reply/usage/keyboard），
// 后端独有命令（自定义）追加到对应模块，后端独有模块直接并入；启用态优先取后端。
function mergeCatalog(seedMods: any[], backendMods: any[]): any[] {
  const bIdx = indexBackend(backendMods)
  const out = (seedMods || []).map((m) => {
    const bMod = (backendMods || []).find((x) => x.id === m.id)
    const modEnabled = bMod ? (bMod.enabled !== false) : (m.enabled !== false)
    const cmds = (m.commands || []).map((c: any) => {
      const b = (bMod ? bIdx.get(m.id + '::' + c.name) : null) ||
        bIdx.get(c.name) || (c.aliases || []).map((a: string) => bIdx.get(a)).find(Boolean)
      if (b) {
        // 后端 builtin 命令的 keyboard 恒为 null（键盘真源只在桌面端种子 / 自定义命令里），
        // 直接 {...b} 展开会用 null 抹掉种子键盘（定时任务向导 9 钮 / 选模块 29 钮…），
        // 菜单视图因此失去全部下级。只有后端键盘真的带按钮（用户编辑过并保存）才视为覆盖。
        const kbOwn = keyboardButtonsOf(c.keyboard).length > 0 ? c.keyboard : null
        const kb = keyboardButtonsOf(b.keyboard).length > 0 ? b.keyboard : kbOwn
        return { ...c, ...b, keyboard: kb, builtin: !!b.builtin, module: m.id, enabled: b.enabled !== false }
      }
      return { ...c, builtin: true, module: m.id, enabled: c.enabled !== false }
    })
    if (bMod) {
      for (const b of (bMod.commands || [])) {
        if (!(m.commands || []).some((c: any) => c.name === b.name)) {
          cmds.push({ ...b, builtin: !!b.builtin, enabled: b.enabled !== false })
        }
      }
    }
    // kind / icon / userModule 必须透传后端：种子只有 15 个内置一级节点，插件类
    // 模块（星座/藏头诗/毒鸡汤/生肖/热词）只在后端 modules 里，若这里只回 5 个字段，
    // 它们就会丢掉 icon 与 kind ⇒ 完整列表既无图标也无「一级节点」徽章。
    return {
      id: m.id, name: m.name, desc: m.desc,
      kind: (bMod && bMod.kind) || m.kind,
      icon: (bMod && bMod.icon) || m.icon,
      userModule: (bMod && bMod.userModule) || m.userModule,
      // cmdName：内置一级按钮的自定义触发口令，必须透传后端覆盖值。
      // 漏掉会导致：改了保存后重新打开永远显示空（placeholder），且再次保存会把已存值清空。
      cmdName: (bMod && bMod.cmdName) || m.cmdName || '',
      // parent：一级模块嵌套（文件夹式拖拽）的层级归属，由 command/list 依据
      // tree.moduleParents 投射到后端模块上。这里漏掉 ⇒ 种子内置模块（周公解梦 /
      // 黄历查询 / 号码吉凶等）拖到别的一级口令下后，parent 被种子骨架抹成空，
      // buildMenuView 读不到 parent ⇒ 提示「已挂到…下」但卡片仍在根级纹丝不动。
      // 自建模块不在种子里，走下方 {...bm} 分支天然保留，故只需补种子分支。
      parent: (bMod && bMod.parent) || m.parent || '',
      enabled: modEnabled, commands: cmds
    }
  })
  for (const bm of (backendMods || [])) {
    if (!(seedMods || []).some((m) => m.id === bm.id)) {
      // 展开整份后端模块（保留 userModule / icon / desc 等自建模块字段）
      out.push({ ...bm, enabled: bm.enabled !== false, commands: (bm.commands || []).map((c: any) => ({ ...c, enabled: c.enabled !== false })) })
    }
  }
  return out
}

// ── 已入库按钮的前端级联剔除（二/三/四级模板库）──
// 后端 command/list 已把 banked 行及其后代从 modules 剔除，但 mergeCatalog 以内置种子
// 为骨架：后端查不到的条目会用种子原样补回 ⇒ 按钮拖进模板库后「上面还在」。
// 这里以 nodeBank 为唯一真源（恢复后条目消失，按钮自然回归），按真实父子链再剔一次；
// 必须放在 merge / 排序 / 继承之后，作为目录进入视图前的最后一道。
// 返回 { mods, bankedKeys }：bankedKeys = 被剔除命令 + 入库条目的「键盘按钮命中键」
// （module::data / module::label 去表情），供 buildMenuView 的键盘投影（KB: 节点）
// 同步剔除 —— 命令行剔了但键盘 JSON 里的按钮是静态文本，不过滤就会
// 「拖进库里、上面还在」（2026-11-18 用户报告）。
function pruneBanked(mods: any[], nodeBank: any[], treeParents: any): { mods: any[], bankedKeys: any } {
  const bank = Array.isArray(nodeBank) ? nodeBank : []
  const parents = (treeParents && typeof treeParents === 'object') ? treeParents : {}
  const bankedKeys: any = {}
  const addKey = (mod: string, key: any) => {
    const k = String(key || '').trim()
    if (!mod || !k) return
    bankedKeys[mod + '::' + k] = true
    const plain = labelOf(k)
    if (plain && plain !== k) bankedKeys[mod + '::' + plain] = true
  }
  if (!bank.length) return { mods, bankedKeys }
  const banked: any = {}       // module → { name: true }
  const bankedModules: any = {} // moduleChild：整个模块被收入（停用）
  for (const b of bank) {
    if (!b) continue
    const mod = String(b.module || '')
    if (b.kind === 'moduleChild') { bankedModules[mod] = true; continue }
    const nm = String(b.name || '')
    // 入库条目自身的键（含纯键盘钮 kind='btn'：它没有命令行，只靠这些键从键盘投影剔除）
    for (const k of [b.name, b.data, b.label, b.displayLabel]) addKey(mod, k)
    if (!nm) continue
    if (!banked[mod]) banked[mod] = {}
    banked[mod][nm] = true
  }
  const out = (mods || []).map((m: any) => {
    const mod = String(m.id || '')
    if (bankedModules[mod]) return { ...m, enabled: false, commands: [] }
    const names = banked[mod]
    if (!names) return m
    // 父链双真源：tree.parents（层级覆盖）优先，其次命令行自带的 parent（自定义命令建层级时写这里）
    const parentByName: any = {}
    for (const c of (m.commands || [])) parentByName[String(c.name || '')] = String(c.parent || '')
    const hidden = (name: string): boolean => {
      const seen: any = {}
      let cur = String(name || '')
      while (cur && !seen[cur]) {
        seen[cur] = true
        if (names[cur]) return true
        cur = String(parents[mod + '::' + cur] || parentByName[cur] || '')
      }
      return false
    }
    const commands = (m.commands || []).filter((c: any) => {
      if (!hidden(String(c.name || ''))) return true
      // 被剔除命令（含别名）的键一并进 bankedKeys：键盘按钮 data 可能是别名
      //（如「群日程 alias=群日历」，按钮 data=群日历），不加就剔不掉。
      addKey(mod, c.name)
      addKey(mod, c.label)
      for (const a of (c.aliases || [])) addKey(mod, a)
      return false
    })
    return { ...m, commands }
  })
  return { mods: out, bankedKeys }
}

// 应用顺序覆盖：command/list 已按当前用户返回 commandOrder（模块→命令 id 数组）与
// moduleOrder（模块 id 数组）；这里在种子合并后的目录上重排。键统一为命令 id（内置经
// 种子合并后也有稳定 id seed_<module>_<name>），模块键为模块 id。无覆盖时保持种子顺序。
function applyOrder(mods: any[], cmdOrder: any, modOrder: any[]): any[] {
  const mOrder = Array.isArray(modOrder) ? modOrder : []
  const cOrder = cmdOrder && typeof cmdOrder === 'object' ? cmdOrder : {}
  if (mOrder.length) {
    mods = mods.slice().sort((a: any, b: any) => {
      const ia = mOrder.indexOf(a.id), ib = mOrder.indexOf(b.id)
      if (ia < 0 && ib < 0) return 0
      if (ia < 0) return 1
      if (ib < 0) return -1
      return ia - ib
    })
  }
  for (const m of mods) {
    const ov = cOrder[m.id]
    if (!Array.isArray(ov) || !ov.length) continue
    const cmds = m.commands || []
    const used = new Set<number>()
    const matched: any[] = []
    for (const key of ov) {
      const idx = cmds.findIndex((c: any, i: number) => !used.has(i) && c.id === key)
      if (idx >= 0) { used.add(idx); matched.push(cmds[idx]) }
    }
    for (let i = 0; i < cmds.length; i++) if (!used.has(i)) matched.push(cmds[i])
    m.commands = matched
  }
  return mods
}

// 统计按钮键盘规模，供列表徽标显示（避免用户以为「里面什么都没有」）
function kbStat(kb: any): { rows: number, buttons: number } {
  if (!kb) return { rows: 0, buttons: 0 }
  const rows = (kb.content && kb.content.rows) || kb.rows || (Array.isArray(kb) ? kb : []) || []
  let buttons = 0
  for (const r of rows) buttons += ((r && r.buttons) || []).length
  return { rows: rows.length, buttons }
}

// 菜单按钮树里只有 L1/L2 骨架存了真源回复与按钮键盘，其余各级按钮只记
// contentRef（避免同一份长 Markdown 在种子里重复几百次）。载入时按引用
// 挂回内容（共享对象引用，不复制字符串），保证点开任意层级按钮的编辑
// 都能看到完整回复与按钮键盘，而不是一片空白。
function hydrateInherited(mods: any[]): any[] {
  for (const m of mods || []) {
    const cs = m.commands || []
    const byName = new Map<string, any>()
    for (const c of cs) if (c.reply && !byName.has(c.name)) byName.set(c.name, c)
    for (const c of cs) {
      if (c.reply || !c.contentRef) continue
      const ref = byName.get(c.contentRef)
      if (!ref) continue
      c.reply = ref.reply
      // contentRef 只共享回复文本，键盘绝不随引用扩散（2026-11-18 定时任务下钻事故）：
      // 模块入口键盘（如「群工具」6 钮）一旦挂到 113 条叶子上，菜单视图会把入口按钮
      // 当成每条叶子的「子级」（定时任务下钻显示成 互动娱乐/群务管理…），且让 keyboard
      // DAG 记忆化全盘失真。键盘真源 = 命令自身（mergeCatalog 已保证种子键盘不被抹）。
      c.inheritedFrom = c.contentRef
      c.contentSource = c.contentSource || ref.contentSource || ''
    }
    for (const c of cs) c.kbStat = kbStat(c.keyboard)
  }
  return mods
}

// 菜单视图的「选中 / 挪动 / 删除」全靠命令 id 定位，种子文件本身不带 id
//（cloneSeed() 在纯兜底路径补过），但「种子 + 后端 command/list 合并」路径里
// 后端独有命令若漏 id 就会点不中、排序串位。这里对合并后的目录再做一次幂等兜底，
// 命名规则与 cloneSeed 完全一致，保证任何来源的条目都有稳定唯一 id。
function ensureCmdIds(mods: any[]): any[] {
  for (const m of mods || []) {
    // 幂等去重：同名命令合并后可能残留相同 id（如「解禁」两条同名），会破坏
    // 选中/拖拽/memo 判定——重复的追加序号后缀，保持首条 id 稳定（不破坏已保存的排序）。
    const seen = new Set<string>()
    for (const c of (m.commands || [])) {
      if (!c.id) c.id = 'seed_' + m.id + '_' + String(c.name || '').replace(/[^a-zA-Z0-9\u4e00-\u9fa5]/g, '_')
      while (seen.has(String(c.id))) c.id = String(c.id) + '_2'
      seen.add(String(c.id))
    }
  }
  return mods
}

// ══════════════════════════════════════════════════════════════════════
//  菜单视图：按 QQ 菜单的真实样子逐级排列（一级 3 列九宫格 → 二级 2 列按钮网格）
// ══════════════════════════════════════════════════════════════════════
// 判据全部来自命令库种子真源，不另造一份清单：
//   · 按钮    = 带 label 的菜单条目，或用户自建命令（无 label 但 builtin=false）；
//   · 系统命令 = 无 label 的 defs / defs_kb / group_tools 文字口令，QQ 里不是按钮；
//   · parent  = 真实二级分类名（菜谱大全 / 便民服务 / 花园游戏 ...），据此逐级深入；
//   · L1      = 模块自身骨架，不参与网格。
// 主人要求「系统命令摆在后面」：视图层永远先渲染按钮网格、再渲染系统命令区块；
// 排序时只重排按钮所在的槽位，系统命令槽位不动 ⇒ 不会被挤到前面。
const MENU_GRID_COLS = 2

function iconOf(s: any): string {
  const m = String(s || '').match(/^[^\u4e00-\u9fa5A-Za-z0-9]+/)
  return m ? m[0].trim() : '•'
}
function labelOf(s: any): string {
  return String(s || '').replace(/^[^\u4e00-\u9fa5A-Za-z0-9]+/, '').trim() || String(s || '')
}
function plainTitle(m: any): string { return labelOf(m.name) || String(m.id || '') }
function isMenuButton(c: any): boolean {
  return Number(c.level || 2) > 1 && (!!c.label || c.builtin === false)
}
function isSysCmd(c: any): boolean {
  return Number(c.level || 2) > 1 && !isMenuButton(c)
}
function tileOf(c: any, moduleId: string): any {
  const kb = kbStat(c.keyboard)
  return {
    id: String(c.id || ''), name: String(c.name || ''),
    label: String(c.label || c.name || ''), parent: String(c.parent || ''),
    level: Number(c.level || 2), builtin: !!c.builtin, enabled: c.enabled !== false,
    description: String(c.description || ''), replyLen: String(c.reply || '').length,
    kbButtons: kb.buttons, module: String(c.module || moduleId),
    alsoLabels: (c.alsoLabels || []).join('、')
  }
}

// 已入库按钮的「键盘按钮命中键」判断：pruneBanked 返回的 bankedKeys
//（module::data / module::去表情label）。键盘投影（KB: 节点）的按钮是静态 JSON 文本，
// 命令行剔除后仍会渲染成卡片 —— 必须在这里同步剔除（2026-11-18「拖进库里、上面还在」）。
function isBankedButton(bankedKeys: any, moduleId: string, data: string, label: string): boolean {
  if (!bankedKeys || typeof bankedKeys !== 'object') return false
  const m = String(moduleId || '')
  if (!m) return false
  const d = String(data || '').trim()
  const l = labelOf(String(label || ''))
  return (!!d && !!bankedKeys[m + '::' + d]) || (!!l && !!bankedKeys[m + '::' + l])
}

// render 每次从「合并 + 排序 + 继承展开后」的真实目录算视图，不落 data，
// 避免 setData 时机错位；486 条数据线性扫描，开销可忽略。
function parentOf(c: any): string {
  return String(c.parent || '')
}
// 节点用于「匹配子按钮」的标准键：用标签去 emoji 后的名字（与子按钮 parent 字段约定一致）。
// 种子数据里 L2 按钮的 name 是短键（如「绑定」），但子按钮的 parent 用的是标签去 emoji 名（如「账号绑定」），
// 必须用标签派生键才能正确挂载子级，否则子项会被错误拆成翻页分组。
function matchKeyOf(c: any): string {
  return labelOf(String(c.label || c.name || ''))
}

// ══════════════════════════════════════════════════════════════════════
//  菜单视图：统一递归按钮树（一级 3 列九宫格 → 点击任意卡片逐级联动展开
//  二级 / 三级 / … 无限层级，每一级都使用与一级完全一致的卡片网格样式）。
//  顺序真源仍是云端 command_order_override，编辑 / 排序 / 增删能力逐层保留。
// ══════════════════════════════════════════════════════════════════════
function buildMenuView(mods: any[], search: string, expanded: any, bankedKeys?: any): any {
  const q = String(search || '').trim().toLowerCase()
  const match = (s: any) => !q || String(s == null ? '' : s).toLowerCase().indexOf(q) >= 0
  const allPathKeys: string[] = []
  const nodes: any[] = []
  for (const m of (mods || [])) {
    // 已拖入模板库（停用）的一级内置按钮不再出现在上方九宫格：
    // 它只应出现在页面底部的「一级模板库 · 已停用内置」区，供随时拖回启用。
    if (m.enabled === false) continue
    const cmds = m.commands || []
    const modHit = match(m.name) || cmds.some((c: any) => match(c.name) || match(c.label) || match(c.description))
    if (!modHit) continue
    const node = buildModuleNode(m, q, match, expanded, allPathKeys, bankedKeys)
    if (node) nodes.push(node)
  }
  // ── 一级模块嵌套（双区模板库 + 文件夹式拖拽）──
  // 有 parent 的模块节点从根级移到父模块节点的 children，成为二级子按钮（文件夹）。
  // 父模块自身不可见（停用）时退回根级，避免孤儿嵌套。
  const byId = new Map<string, any>()
  for (const n of nodes) byId.set(String(n.moduleId), n)
  // 若父模块入口命令的键盘已经生成过同一颗子模块钮（用户编辑一级命令时点过
  // 「从菜单生成」），键盘投影与 moduleParents 嵌套会各出一张卡 —— 菜单视图就多出
  // 一颗按钮。QQ 侧 childSubmenu.project 本来就按 data 去重，这里同口径就地替换成
  // 模块节点：既去掉重复，又保留模块节点自带的下钻子树（键盘投影节点没有子级）。
  for (const n of nodes.slice()) {
    const p = String(n.parent || '')
    if (!p) continue
    const parent = byId.get(p)
    if (!parent || !parent.enabled) { n.parent = ''; continue }
    const idx = nodes.indexOf(n)
    if (idx >= 0) nodes.splice(idx, 1)
    n.pathKey = parent.pathKey + ' > ' + n.moduleId
    n.kind = 'module'
    n.level = (parent.level || 1) + 1
    n.hasChildren = (n.children || []).length > 0
    n.childButtons = n.children.length
    n.userModule = !!n.userModule
    const kids = parent.children || []
    const nk = labelOf(String(n.label || n.title || n.moduleId || ''))
    const dup = kids.findIndex((ch: any) => {
      if (ch && ch.kind === 'module') return String(ch.moduleId) === String(n.moduleId)
      const d = labelOf(String((ch && (ch.buttonData || (ch.tile && ch.tile.name))) || (ch && ch.label) || ''))
      return !!nk && (d === nk || labelOf(String((ch && ch.label) || '')) === nk)
    })
    if (dup >= 0) kids[dup] = n
    else kids.push(n)
    parent.children = kids
    parent.hasChildren = true
    parent.childButtons = kids.length
  }
  // 系统命令：可直接发送的文字口令（非菜单按钮），固定排在按钮之后，单独区块呈现。
  // 排除「文件夹型系统命令」（空 label、作为父分类承载子按钮，已在递归树里以分组节点呈现），避免重复出现。
  const sysCmds: any[] = []
  for (const m of (mods || [])) {
    // 与上方九宫格同口径：已拖入模板库（停用）的一级内置模块，其系统命令也不再保留
    if (m.enabled === false) continue
    const all = m.commands || []
    for (const c of all) {
      if (isSysCmd(c) && match(c.name) && !all.some((d: any) => isMenuButton(d) && parentOf(d) === String(c.name))) {
        sysCmds.push(tileOf(c, m.id))
      }
    }
  }
  return { mode: 'tree', nodes, sysCmds, allPathKeys }
}

const MENU_MAX_DEPTH = 24 // 远超业务所需的「无限层级」安全上限
// 同一命令键盘在深层分支的最大展开次数（0 次记忆化 = 卡死事故，无限 = 指数爆炸）
const KB_DEEP_MAX = 2
// 一级模块自己的入口命令判据：后端 command/add、command/update 都不写 level 字段，
// 自建一级命令缺省 level=2 —— 旧 kbEntry 判据 Number(level||2)<=1 只认种子里 level=1
// 的内置入口，漏掉自建入口。结果入口命令被 buildChildren 当普通二级按钮渲染：
// 拖 N 个一级模块进来，菜单里就多出 1 颗与模块同名的按钮（2026-11-19「趋吉避凶」
// 事故）。身份判据与后端 moduleChild 同口径：无 parent + 名字命中模块 id/cmdName/
// 显示名（去表情），且带键盘（承载该模块的子菜单）。
function isModuleEntryCommand(c: any, m: any): boolean {
  // 只认自建入口（builtin=false）：内置模块的种子入口（如「菜单 花园助手」）有自己的
  // parent 建树 / gardenSubmenu 链路，误认领会把桌面树整棵换成键盘投影（旧守卫翻红）。
  if (!c || c.builtin !== false || parentOf(c)) return false
  const nm = labelOf(String(c.name || ''))
  const lb = labelOf(String(c.label || ''))
  if (!nm && !lb) return false
  const keys = [m && m.id, m && String(m.cmdName || ''), m && plainTitle(m)]
    .map((x: any) => labelOf(String(x || ''))).filter(Boolean)
  return keys.some((k: string) => k === nm || k === lb)
}
function buildModuleNode(m: any, q: string, match: any, expanded: any, allPathKeys: string[], bankedKeys?: any): any {
  const moduleId = String(m.id)
  const rootKey = plainTitle(m)
  const pathKey = moduleId
  allPathKeys.push(pathKey)
  const all = m.commands || []
  let buttons = 0, sys = 0
  for (const c of all) { if (isMenuButton(c)) buttons++; else if (isSysCmd(c)) sys++ }
  // 入口命令（无 parent / level<=1 / 带 keyboard）→ 二级按钮以它自身 keyboard 为准，
  // 与 QQ 侧点击一级按钮的展示同源；两类入口适用：
  //   ① 用户自建入口命令 builtin=false（历史行为）；
  //   ② 内置「功能总览型」入口（群工具 / 同城助手）：QQ 展示入口 keyboard 的四/十五钮，
  //      而种子里 parent=模块名的二级项是平铺叶子命令（label 为空），parent 建树只会
  //      显示它们的父分组（点歌 / 违禁词 / 菜单 群务管理 3…），与完整列表对不上。
  // 其余模块（使用说明 / 各大检索模块等）按钮都命中带 label 的分类命令，仍走 parent 建树。
  // ③ 自建一级命令：无 level 但名字就是模块名/cmdName，且带键盘 —— 它就是模块入口，
  //   键盘即模块子菜单，绝不能再当普通二级按钮渲染（否则多出一颗同名按钮）。
  const kbEntry = (all || []).find((c: any) =>
    !parentOf(c) && keyboardButtonsOf(c.keyboard).length > 0 &&
    (isModuleEntryCommand(c, m) ||
      (Number(c.level || 2) <= 1 && (c.builtin === false || isOverviewKeyboardEntry(c, all)))))
  // kbMemo：一次构建内每个命令的 keyboard 只展开一次。真实库里同模块键盘互引是
  // 稠密 DAG（同城助手 24 键盘 / 103 内部边），环检测只挡住回路、挡不住指数级
  // 路径枚举（同一条链会在不同分支里被重复展开），曾把单次 buildModuleNode 拖到
  // 4 秒、每次渲染都卡死。记忆化后同一命令的子树只构建一次。
  // kbOwner（2026-11-18 15:23 事故）：「入口层优先」——QQ 卡的返回按钮（如「十连」键盘
  // data=菜单 群务管理）会在互动娱乐的深层子树里把「群务管理」提前展开并占住 memo，
  // 轮到入口层的「群务管理」按钮时被跳过 → 二级卡没有下级箭头。先把二级按钮全部预占
  // owner='entry'，深层交叉引用一律让位；入口层按钮本身强制展开（isEntryBtn）。
  const kbOwner = new Map<string, string | number>()
  if (kbEntry) {
    for (const bt of keyboardButtonsOf(kbEntry.keyboard).filter((b: any) => !isNavKeyboardButton(b.label))) {
      // 已入库按钮不参与预占：它连卡片都不会渲染（buildKeyboardChildren 同口径剔除），
      // 还预占会把展开名额白白消耗在一张看不见的卡上。
      if (isBankedButton(bankedKeys, moduleId, bt.data, bt.label)) continue
      const { hit: h0, kbHolder } = resolveCmdHit(all, bt.data)
      const h = kbHolder || h0
      if (h && h !== kbEntry && Number(h.level || 2) >= 1) kbOwner.set(String(h.id || ('KB:' + bt.data)), 'entry')
    }
  }
  const children = kbEntry
    ? buildKeyboardChildren(kbEntry, all, moduleId, q, match, expanded, [moduleId], allPathKeys, kbOwner, bankedKeys)
    : buildChildren(all, rootKey, moduleId, q, match, expanded, [moduleId], allPathKeys, true, kbOwner, bankedKeys)
  return {
    kind: 'module', key: moduleId, pathKey, moduleId,
    label: plainTitle(m), icon: m.icon || iconOf(m.name), title: plainTitle(m),
    enabled: m.enabled !== false, builtin: false, userModule: !!m.userModule,
    level: 1, hasChildren: children.length > 0,     childButtons: children.length,
    buttons, sysCount: sys,
    id: moduleId, desc: String(m.desc || ''),
    parent: String(m.parent || ''),
    expanded: !!expanded[pathKey], children
  }
}

// 纯递归：按 parent / 标签派生键逐级深入，返回与一级卡片同构的节点数组。
// groupKey = 本级兄弟组所用的 parent 键（与 parentOf(c) 同一命名空间），groupRoot 表示
// 是否为模块直属层。选中卡片后的 ↑↓ 直接复用这两个字段，避免从 pathKey（段是命令 id，
// 不是 parent 名）反推而永远匹配不到兄弟组。
function buildChildren(all: any[], curKey: string, moduleId: string, q: string, match: any, expanded: any, pathPrefix: string[], allPathKeys: string[], isRoot: boolean, kbOwner?: Map<string, string | number>, bankedKeys?: any): any[] {
  const nodes: any[] = []
  if (pathPrefix.length > MENU_MAX_DEPTH) return nodes
  const visible = (c: any) => c.enabled !== false
  const direct = (all || []).filter((c: any) => {
    // 隐藏（同名 enabled:false 覆盖）必须从菜单卡片里真正移除，不能只留灰卡片：
    // 否则点「删除 / 隐藏」后按钮仍在软件里，机器人侧也无法判断该不该删。
    if (!visible(c)) return false
    const p = parentOf(c)
    if (isRoot) return (p === curKey) || (!p && c.builtin === false)
    return p === curKey
  })
  for (const c of direct) {
    if (isMenuButton(c)) {
      if (q && !match(c.name) && !match(c.label) && !match(c.description) && !match(c.parent)) continue
      const id = String(c.id)
      const key = id
      const mk = matchKeyOf(c)
      const pathKey = pathPrefix.concat(key).join(' > ')
      allPathKeys.push(pathKey)
      // 环检测：① 本命令已经在祖先链里出现过；② 子层键等于本级键且自己就挂在该键下
      //（自引用，如「🌸 花园助手」parent=花园助手 且 matchKeyOf=花园助手 —— 递归进
      // mk 会把自己再挂成自己的子节点）。②必须同时要求 parentOf(c)===mk：星座模块
      // 的「星座助手」行 parent=''，只是恰好与模块同名（matchKeyOf=星座助手=根层
      // curKey），不满足 ② 就被误判成环、子节点清空 ⇒ 「星座助手下面没有 12 星座」。
      const cyclic = pathPrefix.indexOf(key) >= 0 || (mk === curKey && parentOf(c) === mk)
      // 子树真源与 QQ 同源（2026-11-19 生肖树事故）：命令自带键盘时 QQ 点开显示的是
      // 键盘按钮（lookupTemplate 附 cmd.keyboard），不是 parent 文件夹子行 —— 旧版
      // 挑选生肖 v2 已升级成 12 生肖直连键盘，但 spec 保留的 L3 四组行（鼠牛虎…）
      // parent 仍挂挑选生肖，文件夹建树就把它们当子节点 ⇒ 软件显示 4 组、QQ 显示 12 生肖。
      // 自带键盘 → 子节点一律键盘投影；无键盘才回退 parent 文件夹建树。
      const ownKb = keyboardButtonsOf(c.keyboard)
      const children = cyclic ? [] : (ownKb.length > 0
        ? buildKeyboardChildren(c, all, moduleId, q, match, expanded, pathPrefix.concat(key), allPathKeys, kbOwner || new Map(), bankedKeys)
        : buildChildren(all, mk, moduleId, q, match, expanded, pathPrefix.concat(key), allPathKeys, false, kbOwner, bankedKeys))
      const t = tileOf(c, moduleId)
      nodes.push({
        kind: 'button', key, pathKey, moduleId, id,
        label: t.label || String(c.name), icon: iconOf(c.label || c.name),
        level: Number(c.level || 2), enabled: c.enabled !== false, builtin: !!c.builtin,
        hasChildren: children.length > 0, childButtons: children.length, sysCount: 0,
        parent: mk, groupKey: curKey, groupRoot: isRoot,
        expanded: !!expanded[pathKey], children, tile: t
      })
    } else if (isSysCmd(c)) {
      // 类别文件夹（系统命令但作为父分类承载子按钮）→ 分组节点，同样可展开
      const mkey = String(c.name)
      const hasKids = (all || []).some((d: any) => isMenuButton(d) && visible(d) && parentOf(d) === mkey)
      if (hasKids) {
        const key = 'G:' + mkey
        const pathKey = pathPrefix.concat(key).join(' > ')
        allPathKeys.push(pathKey)
        const cyclic = pathPrefix.indexOf(key) >= 0 || mkey === curKey
        const children = cyclic ? [] : buildChildren(all, mkey, moduleId, q, match, expanded, pathPrefix.concat(key), allPathKeys, false, kbOwner, bankedKeys)
        nodes.push({
          kind: 'group', key, pathKey, moduleId, id: String(c.id || key),
          label: String(c.name), icon: iconOf(c.name), level: Number(c.level || 2),
          enabled: c.enabled !== false, builtin: false,
          hasChildren: children.length > 0, childButtons: children.length, sysCount: 0,
          parent: mkey, groupKey: curKey, groupRoot: isRoot,
          expanded: !!expanded[pathKey], children
        })
      }
    }
  }
  return nodes
}

// 键盘投影页的 ↑↓：二级卡片顺序真源是入口命令 keyboard 的按钮数组，不是命令 order。
// 旧 moveTreeNode 只改 command/reorder 的 order —— parent 建树视图会变，键盘投影视图
// 纹丝不动（用户实证「花园助手二级页 ↑↓ 失效」）。这里在键盘按钮数组上交换相邻两钮，
// 保留原 rows 结构 / 按钮 id / enter 等所有字段；跨行按「展示顺序」平坦交换。
// dir=-1 上移 / +1 下移；首钮上移、末钮下移返回 ok=false（调用方静默不做，符合直觉）。
function reorderKeyboardButtons(kb: any, data: string, dir: number): any {
  const work = JSON.parse(JSON.stringify(kb || null))
  const rows = keyboardRowsOf(work)
  if (!rows || !rows.length) return { ok: false }
  const slots: any[] = []
  for (const r of rows) {
    const arr: any[] = Array.isArray(r) ? r : ((r && r.buttons) || [])
    for (let i = 0; i < arr.length; i++) slots.push({ arr, i, b: arr[i] })
  }
  const btnData = (b: any) => String((b && b.action && b.action.data) || (b && b.data) || '')
  const at = slots.findIndex((s: any) => btnData(s.b) === String(data))
  const to = at + dir
  if (at < 0 || to < 0 || to >= slots.length) return { ok: false }
  const fromData = btnData(slots[at].b), toData = btnData(slots[to].b)
  const tmp = slots[at].arr[slots[at].i]
  slots[at].arr[slots[at].i] = slots[to].arr[slots[to].i]
  slots[to].arr[slots[to].i] = tmp
  return { ok: true, kb: work, fromData, toData }
}

// ── 菜单视图「同级拖拽排序」纯函数（2026-11-20）──
// 与「拖到另一张卡片上成为子按钮」的文件夹式拖拽区分：卡片底部/右侧出现专用把手，
// 按住把手拖到**同一层**的兄弟卡片上 = 把源按钮移动到目标位置（重排），落点不再是「成为子按钮」。
// 需求铁律：拖拽调整后，完整列表依据菜单视图的变更自动同步排序。
// 实现口径：重排提交走 command/reorder（命令级）/ command/reorder_modules（一级模块级），
// 与完整列表 ↑↓ 用的是同一份 order 真源（bot_config.command_order_override），
// loadCatalog 后两个视图一起重排 —— 绝不写第二份"菜单专用顺序"。
// 纯函数抽出便于守卫真跑 + 变异翻红（id 数组与键盘按钮数组两种载体）。
function moveIdToSlot(ids: string[], fromId: string, toId: string): { ok: boolean, ids: string[] } {
  const a = (ids || []).map(String)
  const from = a.indexOf(String(fromId))
  const to = a.indexOf(String(toId))
  if (from < 0 || to < 0 || from === to) return { ok: false, ids: a }
  const moved = a.splice(from, 1)[0]
  a.splice(to, 0, moved)
  return { ok: true, ids: a }
}
// 键盘投影页的顺序真源是 keyboard 的按钮数组：把 fromData 的按钮移到 toData 的位置，
// 保留 rows 结构 / 按钮 id / enter 等全部字段；跨行按展示顺序平坦移动。
function moveKbButtonToSlot(kb: any, fromData: string, toData: string): { ok: boolean, kb: any } {
  const work = JSON.parse(JSON.stringify(kb || null))
  const rows = keyboardRowsOf(work)
  if (!rows || !rows.length) return { ok: false, kb: work }
  const slots: any[] = []
  for (const r of rows) {
    const arr: any[] = Array.isArray(r) ? r : ((r && r.buttons) || [])
    for (let i = 0; i < arr.length; i++) slots.push({ arr, i, b: arr[i] })
  }
  const btnData = (b: any) => String((b && b.action && b.action.data) || (b && b.data) || '')
  const from = slots.findIndex((s: any) => btnData(s.b) === String(fromData))
  const to = slots.findIndex((s: any) => btnData(s.b) === String(toData))
  if (from < 0 || to < 0 || from === to) return { ok: false, kb: work }
  const moved = slots[from].arr.splice(slots[from].i, 1)[0]
  slots[to].arr.splice(slots[to].i, 0, moved)
  return { ok: true, kb: work }
}

// 菜单子按钮 → QQ 官方键盘 JSON（供「确认布局并同步到机器人」直接下发）。
// 与 collectKeyboard 同构但用确定性 id（同步是幂等操作，重复同步不应产出随机按钮 id）。
function menuBtnsToOfficialKb(rows: any[]): any {
  const validRows: any[] = []
  for (const row of (rows || [])) {
    const valid = ((row && row.buttons) || []).filter((b: any) => b && b.label && String(b.label).trim())
    if (!valid.length) continue
    validRows.push({ buttons: valid.map((b: any, i: number) => ({
      id: 'sync_' + String(b.data || '').replace(/[^\w一-龥]/g, '').slice(0, 24) + '_' + i,
      render_data: { label: b.label, visited_label: '', style: 0 },
      action: { type: 2, permission: { type: 2 }, data: b.data || '', enter: true, reply: false, unsupport_tips: '' }
    })) })
  }
  return validRows.length ? { content: { rows: validRows } } : null
}

// 菜单子按钮 → 键盘编辑行（列数真源唯一）：「从菜单生成」与「确认布局并同步到机器人」
// 共用这一个函数，杜绝两处各写一份列数钳制导致「视图两列 / QQ 三列」漂移。
// wantCols 非法回退 3；超过 5×3 硬上限时自动提升列数到物理可行最小值（后端同口径）。
function menuBtnsToKbRows(btns: any[], wantCols: number): { rows: any[], cols: number } {
  const count = (btns || []).length
  let cols = (wantCols === 1 || wantCols === 2 || wantCols === 3) ? wantCols : 3
  let guard = 0
  while (cols < 3 && Math.ceil(count / cols) > 5 && guard < 4) { cols++; guard++ }
  const rows: any[] = []
  for (let i = 0; i < count; i += cols) {
    const cells = (btns || []).slice(i, i + cols).map((b: any, j: number) => ({
      _id: 'mb' + (i + j), label: b.label, data: b.data,
      type: 2, typeIdx: 0, perm: 2, style: 0, enter: true
    }))
    while (cells.length < cols) cells.push({ _id: 'mb' + (i + cells.length) + '_empty', label: '', data: '', type: 2, typeIdx: 0, perm: 2, style: 0, enter: true })
    rows.push({ _id: 'mrow' + i, buttons: cells })
  }
  return { rows, cols }
}

// ── 自定义入口命令的 keyboard → 菜单树投影 ──
// 背景：QQ 侧点击一级按钮命中的是「入口命令」（如「群工具」），展示的是这条命令自身
// keyboard 的按钮（图1 六钮）；但软件菜单视图原按 parent 关系建树，从不读这条 keyboard，
// 于是二级显示成种子里 parent=模块名的旧分组（点歌/群务管理2/3），与 QQ 不一致。
// 真库里只有「群工具」这类用户自建入口命令 builtin=false，其余 14 模块入口命令是种子自带
// （builtin=true，二级本就由 parent 子命令承载），故只在 builtin=false 入口命令上启用本投影，
// 其余模块一律走 buildChildren 的 parent 建树 —— 零回归。
function keyboardRowsOf(kb: any): any[] {
  if (!kb) return []
  const rows = (kb.content && kb.content.rows) || kb.rows || (Array.isArray(kb) ? kb : []) || []
  return Array.isArray(rows) ? rows : []
}
function keyboardButtonsOf(kb: any): any[] {
  const out: any[] = []
  for (const r of keyboardRowsOf(kb)) {
    // 两种存储格式：QQ 信封（行 = { buttons: […] }，桌面种子 120 处）与真库简化格式
    // （行 = [{label,data,enter},…]，custom_commands 里 42/49 处 —— 星座运势 12 颗
    // 星座钮、生肖运势组键盘都是这种）。QQ 端认简化格式所以按钮正常，软件菜单树
    // 漏认这种行形态 ⇒ 「往下的菜单按钮没有显示」。
    const btnList: any[] = Array.isArray(r) ? r : ((r && r.buttons) || [])
    for (const b of btnList) {
      const label = String((b && b.render_data && b.render_data.label) || (b && b.label) || '')
      const data = String((b && b.action && b.action.data) || (b && b.data) || '')
      if (data) out.push({ label, data })
    }
  }
  return out
}
// 导航类按钮（返回/主菜单/上下页）不作为可下钻的功能节点，避免树里回流循环
function isNavKeyboardButton(label: string): boolean {
  return /返回|主菜单|上一页|下一页|⬅|➡/.test(String(label || ''))
}
// 分页导航钮（上一页/下一页）：QQ 键盘因按钮数上限分页（互动娱乐 15 项 2 页 /
// 群务管理 17 项 3 页），后续页卡片只能靠「下一页 ➡️」到达。
function isPageNavButton(label: string): boolean {
  return /上一页|下一页/.test(String(label || ''))
}
function matchesCmdName(cmd: any, data: string): boolean {
  const d = String(data || '').trim()
  if (!cmd || !d) return false
  if (String(cmd.name || '').trim() === d) return true
  return (cmd.aliases || []).some((a: string) => String(a || '').trim() === d)
}
// 分页卡片扁平合并（2026-11-19 用户报告「互动娱乐/群务管理下面没有显示全部按钮」）：
// 旧投影把导航钮一律剔除 ⇒「下一页」链断掉，第 2/3 页卡片在菜单树里完全不可达
//（互动娱乐只显示第 1 页 8 钮 / 群务管理只显示 6 钮，QQ 端实为 15/17 项）。
// 这里沿「下一页」链把后续页的功能钮扁平并入当前节点的子按钮（按 data 去重、
// 命令 id 防环），分页对必须真配对：目标页键盘带「上一页」且指回本命令。
// 返回/主菜单/上一页/下一页仍一律不上树 —— 树展示的是全部功能，不是翻页操作。
function pageChainButtons(cmd: any, all: any[]): any[] {
  const out: any[] = []
  const seenData = new Set<string>()
  const seenCmd = new Set<string>()
  let cur = cmd
  while (cur && !seenCmd.has(String(cur.id || cur.name || ''))) {
    seenCmd.add(String(cur.id || cur.name || ''))
    for (const b of keyboardButtonsOf(cur && cur.keyboard)) {
      if (isNavKeyboardButton(b.label)) continue
      if (seenData.has(b.data)) continue
      seenData.add(b.data)
      out.push(b)
    }
    const nxt = keyboardButtonsOf(cur && cur.keyboard).find((b: any) => /下一页/.test(String(b.label || '')))
    if (!nxt) break
    const { hit, kbHolder } = resolveCmdHit(all, nxt.data)
    const exp = kbHolder || hit
    if (!exp || !exp.keyboard) break
    const back = keyboardButtonsOf(exp.keyboard).find((b: any) => /上一页/.test(String(b.label || '')))
    if (!back || !matchesCmdName(cur, back.data)) break
    cur = exp
  }
  return out
}
// 内置「功能总览型」入口判据（真源仍是入口命令自身 keyboard）：
// ≥3 个功能钮里，至少 3/4 命中本模块 label 为空的二级命令 —— 这类平铺叶子命令在
// parent 建树里只会作为「系统命令」被父分组吸收，菜单视图因此看不到 QQ 上的真实按钮。
// 反例：「使用说明」的钮全部命中带 label 的分类命令（花园类说明 / 群聊类说明…），
// 「菜谱大全」等检索模块的钮也大多带 label ⇒ 都不触发，保持既有 parent 建树零回归。
function isOverviewKeyboardEntry(cmd: any, all: any[]): boolean {
  const btns = keyboardButtonsOf(cmd && cmd.keyboard).filter((b: any) => !isNavKeyboardButton(b.label))
  if (btns.length < 3) return false
  let matched = 0, flat = 0
  for (const bt of btns) {
    const hit = (all || []).find((c: any) => c.name === bt.data || ((c.aliases || []).indexOf(bt.data) >= 0))
    if (!hit) continue
    matched++
    if (!String(hit.label || '').trim()) flat++
  }
  return matched >= 3 && flat / matched >= 0.75
}
// 键盘按钮 data → 命令命中（2026-11-18 群日历下钻修复）：
// 同名/别名可能命中多条（如 L3 叶「群日历」无键盘，而 L2「群日程 alias=群日历」带
// 查看日程/添加日程键盘）——下级键盘真源在带 keyboard 的那条上，展开优先用它；
// 卡片身份（id/label/启停）仍归第一条匹配，避免选中 / 编辑目标漂移。
function resolveCmdHit(all: any[], data: string) {
  const matches = (all || []).filter((c: any) => c && (c.name === data || ((c.aliases || []).indexOf(data) >= 0)))
  const hit = matches[0] || null
  const usable = (c: any) => c && c.enabled !== false && keyboardButtonsOf(c.keyboard).length > 0
  const kbHolder = usable(hit) ? hit : (matches.find(usable) || null)
  return { hit, kbHolder }
}
// 以命令自身 keyboard 的按钮递归建树；data 命中本模块命令的可继续展开其 keyboard。
// visited 用命令 id 防环（如「返回群聊助手」指回入口命令本身）。
function buildKeyboardChildren(cmd: any, all: any[], moduleId: string, q: string, match: any, expanded: any, pathPrefix: string[], allPathKeys: string[], kbOwner: Map<string, string | number>, bankedKeys?: any): any[] {
  const nodes: any[] = []
  if (pathPrefix.length > MENU_MAX_DEPTH) return nodes
  const btns = pageChainButtons(cmd, all)
  for (const bt of btns) {
    if (q && !match(bt.label) && !match(bt.data)) continue
    // 已入库按钮（二~四级模板库）从键盘投影同步剔除：命令行已由 pruneBanked 剔除，
    // 但键盘 JSON 里的按钮是静态文本 —— 不过滤就是「拖进库里、上面还在」。
    // 分页合并进来的后续页按钮同口径剔除（bankedKeys 由 pruneBanked 按 data/label 生成）。
    if (isBankedButton(bankedKeys, moduleId, bt.data, bt.label)) continue
    const { hit, kbHolder } = resolveCmdHit(all, bt.data)
    // 自指钮剔除（2026-11-19「🌻 花园游戏」下钻页多一颗点回自己的按钮）：
    // 种子键盘首钮 data 常等于命令自己的 name（花园游戏 data=花园游戏、点歌 data=点歌…），
    // 展开该命令键盘时 resolveCmdHit 命中命令自身，若照常投影就多出一颗「显示自己、点回
    // 自己」的冗余卡片。QQ 侧 childSubmenu 的 used 去重 / gardenGameSubmenu 的 PARENT_KEYS
    // 早已排除这类自指钮，软件侧同口径剔除。判据必须严格用 name 相等：
    // ① 不能用 hit===cmd —— 别名命中（便民服务的「保洁/维修」、抽卡的「抽卡记录」）
    //    也是 hit===cmd，但它们是 QQ 上真实可点的子功能钮，误删会丢功能；
    // ② 仅 data 严格等于当前命令 name 才是「点回自己」的无意义自指。
    if (String(bt.data) === String(cmd.name)) continue
    // 以完整列表为真源：完整列表里停用（enabled:false）的命令，菜单视图也必须消失，
    // 不能因为键盘 JSON 里还挂着这颗钮就继续显示（与 buildChildren 的 visible 口径一致）。
    if (hit && hit.enabled === false) continue
    const key = 'KB:' + bt.data
    const pathKey = pathPrefix.concat(key).join(' > ')
    allPathKeys.push(pathKey)
    const id = hit ? String(hit.id || key) : key
    // 展开真源 = kbHolder（带键盘的别名持有者）或 hit 本身；环检测 / 记忆化都挂在
    // 「展开真源」的 id 上（expId），否则群日程→查看日程→群日程这类自引用会漏挡。
    const exp = kbHolder || hit
    const expId = exp ? String(exp.id || key) : key
    const cyclic = !!(exp && pathPrefix.indexOf('CMD:' + expId) >= 0)
    let children: any[] = []
    // isEntryBtn：模块根层（入口 keyboard 直钮）强制展开——预占 owner='entry' 的二级按钮
    // 必须在此处构建子树；深层交叉引用（如「十连」键盘的返回钮）命中 owner='entry'
    // 时一律让位；owner='deep'（别的深层路径已展开过）同样跳过，防 DAG 路径指数枚举。
    const isEntryBtn = pathPrefix.length <= 1
    const owner = kbOwner.get(expId)
    // deep 让位带上限（2026-11-18 群日历下钻修复）：同一命令的键盘先在别的分支深层
    // 展开过时，本处仍允许再展开 KB_DEEP_MAX 次 —— 「群日程」先被数据标签分支展开，
    // 「定时订阅 → 群日历」也必须能下钻。上限挡住稠密 DAG 路径指数枚举（卡死事故）。
    const deepUsed = typeof owner === 'number' ? owner : 0
    const canDeep = owner === undefined || (typeof owner === 'number' && owner < KB_DEEP_MAX)
    if (exp && !cyclic && keyboardButtonsOf(exp.keyboard).length > 0 &&
        (isEntryBtn || (owner !== 'entry' && canDeep))) {
      kbOwner.set(expId, isEntryBtn ? 'entry' : deepUsed + 1)
      children = buildKeyboardChildren(exp, all, moduleId, q, match, expanded, pathPrefix.concat('CMD:' + expId), allPathKeys, kbOwner, bankedKeys)
    }
    const t = hit ? tileOf(hit, moduleId) : {
      id: key, name: bt.data, label: bt.label, parent: String((cmd && cmd.name) || ''),
      level: 2, kbButtons: 0, module: moduleId, alsoLabels: '', description: '', replyLen: 0
    }
    // 显示名优先完整列表里用户显式改过的命令 label；种子里的平铺命令 label 为空，
    // 此时必须用键盘编辑器/QQ 卡片上的按钮文字（带 emoji），不能退化成无 emoji 的 name。
    // 例外：命令 label 是导航样式（返回/主菜单/⬅️…）时绝不覆盖按钮文字 —— 同一命令
    // 在不同卡上角色不同（如「定时推送」在管理卡是「⬅️ 返回任务列表」、在任务卡是
    // 「🔄 刷新列表」），本按钮的文字真源 = 本键盘的按钮 label。
    const explicitLabel = hit ? String(hit.label || '').trim() : ''
    const explicitOk = explicitLabel && !isNavKeyboardButton(explicitLabel) ? explicitLabel : ''
    const shownLabel = String(explicitOk || bt.label || (hit && hit.name) || bt.data)
    nodes.push({
      kind: 'button', key, pathKey, moduleId, id,
      label: shownLabel, icon: iconOf(shownLabel),
      level: hit ? Number(hit.level || 2) : 2, enabled: hit ? hit.enabled !== false : true, builtin: !!(hit && hit.builtin),
      hasChildren: children.length > 0, childButtons: children.length, sysCount: 0,
      parent: String((cmd && cmd.name) || ''), groupKey: String((cmd && cmd.name) || ''), groupRoot: pathPrefix.length <= 1,
      // 键盘投影节点：记住「这张键盘属于谁」+ 本钮自身的 data。↑↓ 必须重排这张 keyboard
      // 的按钮数组，而不是改命令 order（后者只对 parent 建树视图有效，投影视图纹丝不动）。
      // 只有可写命令（真库自定义命令，id 以 cmd_ 开头）才走键盘重排；种子键盘走老 order 路径。
      kbSourceId: String((cmd && cmd.id) || ''), kbData: String(bt.data || ''),
      expanded: !!expanded[pathKey], children, tile: t, buttonData: bt.data
    })
  }
  return nodes
}

// 在统一递归树里按 id / pathKey 查找节点（供拖拽 / 方向键挪动用）
function findMenuNode(nodes: any[], id: string): any {
  for (const n of (nodes || [])) {
    if (String(n.id) === String(id)) return n
    if (n.children) { const r = findMenuNode(n.children, id); if (r) return r }
  }
  return null
}
function findMenuNodeByPathKey(nodes: any[], pk: string): any {
  for (const n of (nodes || [])) {
    if (String(n.pathKey) === String(pk)) return n
    if (n.children) { const r = findMenuNodeByPathKey(n.children, pk); if (r) return r }
  }
  return null
}

// ══════════════════════════════════════════════════════════════════════
//  菜单视图 → 键盘编辑器：把当前节点的下一级子按钮生成成键盘按钮清单。
//  真源只有一份：buildMenuView() 的递归树（子按钮来自 command_tree_override.children
//  的文件夹式嵌套），绝不在编辑器里另造一份清单。QQ 侧 childSubmenu.project() 也
//  读同一份 children 投影并按 data 去重，故把生成的键盘保存回去不会导致重复按钮。
// ══════════════════════════════════════════════════════════════════════
const MENU_KB_MAX = 15 // QQ 内联键盘硬上限 5 行 × 3 列
function menuChildrenAsKeyboardButtons(mods: any[], locate: any, bankedKeys?: any): any[] | null {
  const v = buildMenuView(mods || [], '', {}, bankedKeys)
  const nodes = v.nodes || []
  const byModuleId = new Map<string, any>()
  for (const m of (mods || [])) byModuleId.set(String(m.id), m)
  // targetNode 仅在定位到「一级模块根节点」时传入：它下面那颗与模块同名的入口命令
  // 是模块自身的键盘载体，不是子按钮。编辑一级命令点「从菜单生成」若把它一起写进
  // 键盘，QQ / 软件两侧都会多出一颗同名按钮（2026-11-19 用户截图事故）。
  const buildBtns = (children: any[], targetNode?: any): any[] | null => {
    const out: any[] = []
    const tgtMod = targetNode && targetNode.kind === 'module'
      ? byModuleId.get(String(targetNode.moduleId)) : null
    const selfKeys = tgtMod
      ? [tgtMod.id, String(tgtMod.cmdName || ''), plainTitle(tgtMod)]
        .map((x: any) => labelOf(String(x || ''))).filter(Boolean)
      : []
    for (const n of (children || [])) {
      if (!n || n.kind === 'group' || n.enabled === false) continue
      let label = String(n.label || n.title || '')
      let data = ''
      if (n.kind === 'module') {
        // 嵌套子模块：显示名（按钮文字）取模块 name（内置带 emoji，如「🔮 周公解梦」），
        // 真口令（指令 data）取 bot_modules.cmdName，缺省回退「去 emoji 的模块名」。
        // 与真源 command_tree_override.children 的 label=显示名 / data=口令完全同口径
        // （例：label「🔮 周公解梦」→ data「周公解梦」），也和 QQ 侧 childSubmenu 一致。
        // 旧实现把两者取反：label 用 plainTitle 已去掉 emoji、data 回退到带 emoji 的
        // mod.name ⇒ 按钮文字变口令、指令变带 emoji 的名字（2026-11-18 用户截图）。
        // 绝不取父节点 id / pathKey。
        const mod = byModuleId.get(String(n.moduleId))
        const modName = String((mod && mod.name) || label || '')
        label = modName || label
        data = String((mod && String(mod.cmdName || '').trim()) || labelOf(modName) || label || '')
      } else {
        data = String(n.buttonData || (n.tile && n.tile.name) || n.name || '')
      }
      if (!data) continue
      if (selfKeys.length) {
        const nk = labelOf(String(n.label || n.title || ''))
        const dk = labelOf(data)
        if (selfKeys.some((k: string) => k === nk || k === dk)) continue
      }
      out.push({ label: label || data, data, type: 2, enter: true })
      if (out.length >= MENU_KB_MAX) break
    }
    return out.length ? out : null
  }
  // 根级定位：主菜单命令（帮助/菜单）不在菜单树里当可下钻节点，其「下一级」
  // 就是一级口令九宫格本身。真源仍是 buildMenuView 的 nodes，不另造清单。
  if (locate && locate.root === true) return buildBtns(nodes)
  const pk = String((locate && locate.pathKey) || '')
  let target = pk ? findMenuNodeByPathKey(nodes, pk) : null
  // 稳定身份定位（2026-11-18「又生成不了了」）：navPath/selectedPathKey 都是会随
  // 视图切换、保存重载、卡片下钻而失效的临时 UI 状态；name 又拿命令口令去比菜单
  // 显示名，口令≠显示名时（如「花园类说明」vs「🌸 花园与本机」）必然落空。
  // 而编辑弹窗的 editingId / 菜单卡片的 selectedId 是命令在树里的唯一稳定 id，
  // findMenuNode(nodes,id) 对 45 条命令命中 44。按 id 精确取该命令节点，生成它的
  // 下一级子按钮 —— 与「当前节点下一级」语义一致，且不另造清单（真源仍是树）。
  if (!target && locate && locate.id) target = findMenuNode(nodes, String(locate.id))
  // 表单兜底：新增命令（editingId 空、name 空）或编辑的命令不在菜单树里时，
  // 用编辑表单里已选的模块 / 上级定位。module 取一级模块根节点，parent 取同名
  // 父节点；两者取到的都是同一棵 buildMenuView 树的 children，不另造清单。
  if (!target && locate && locate.module && String(locate.module) !== 'custom') {
    const mid = String(locate.module)
    // 深搜而非只看根级：有 parent 的模块会被 buildMenuView 移到父节点 children 下，
    // 只查 nodes 根级会漏掉被嵌套的模块（如挂到「趋吉避凶」下的内置模块）。
    const walkM = (arr: any[]): any => {
      for (const n of (arr || [])) {
        if (String(n.moduleId) === mid || String(n.id) === mid) return n
        const r = n.children ? walkM(n.children) : null
        if (r) return r
      }
      return null
    }
    target = walkM(nodes)
  }
  if (!target && locate && locate.parent) {
    const wantP = labelOf(String(locate.parent))
    const walkP = (arr: any[]): any => {
      for (const n of (arr || [])) {
        if (labelOf(String(n.label || n.title || '')) === wantP) return n
        const r = n.children ? walkP(n.children) : null
        if (r) return r
      }
      return null
    }
    target = wantP ? walkP(nodes) : null
  }
  if (!target) {
    // 按命令名（去 emoji）深搜定位：完整列表里编辑的命令名通常与菜单按钮同名。
    const want = labelOf(String((locate && locate.name) || ''))
    if (want) {
      const walk = (arr: any[]): any => {
        for (const n of (arr || [])) {
          if (labelOf(String(n.label || n.title || '')) === want) return n
          const r = n.children ? walk(n.children) : null
          if (r) return r
        }
        return null
      }
      target = walk(nodes)
    }
  }
  if (!target) return null
  return buildBtns(target.children || [], target)
}

// 分组卡片（kind:'group'）的 id 是「G:<名称>」，不是 modules.commands 里的真实命令 id。
// ↑↓ / 编辑 / 删除都必须先还原，否则在模块目录里找不到目标 ⇒ 操作静默失效
//（用户表现为「二级卡片不能删除、移动了顺序也没保存」）。
function realCmdId(mod: any, id: string): string {
  const key = String(id || '')
  if (key.indexOf('G:') === 0) {
    const name = key.slice(2)
    const hit = ((mod && mod.commands) || []).find((c: any) => String(c.name || '') === name)
    if (hit) return String(hit.id || key)
  }
  return key
}
function groupNameOf(id: string): string {
  const key = String(id || '')
  return key.indexOf('G:') === 0 ? key.slice(2) : ''
}

// 逐级导航：按 navPath（pathKey 数组）在递归树里向下钻取，返回「当前层节点 + 面包屑」。
// 每一层都是一页（新页面），点击卡片进入下一层，不再在同一页内联展开。
function drillNodes(nodes: any[], navPath: any[]): any {
  let cur = nodes || []
  const crumbs: any[] = [{ label: '一级口令', len: 0 }]
  const path = (navPath || []).map(String)
  for (let i = 0; i < path.length; i++) {
    const pk = path[i]
    const found = (cur || []).find((n: any) => String(n.pathKey) === pk)
    if (!found) return { levelNodes: nodes || [], crumbs, atRoot: true, depth: 0 }
    crumbs.push({ label: found.label, len: i + 1 })
    if (!found.children || !found.children.length) return { levelNodes: [], crumbs, atRoot: false, depth: i + 1 }
    cur = found.children
  }
  return { levelNodes: cur, crumbs, atRoot: path.length === 0, depth: path.length }
}

// 当前菜单「页面」的稳定标识：菜单视图逐页跳转，每页（一级九宫格 / 下钻到某节点的子按钮页）
// 各自独立记忆列数，互不影响。
//   - 根页面（一级九宫格）→ 固定键 '__root__'
//   - 下钻页 → navPath 末段的 pathKey（命令库里全树唯一，含 ' > ' 分隔，不含点号）
// 实际导航走 onMenuTileClick（push pathKey 字符串）+ goNav/goUp（slice），故 navPath 项均为字符串；
// 保留对象分支仅防 openL1/openGroup 等遗留入口。
function menuPageKey(navPath: any[]): string {
  const np = navPath || []
  if (!np.length) return '__root__'
  const last = np[np.length - 1]
  if (typeof last === 'string') return last
  // 模块顶级页（openL1 入口：{moduleId, key:'', label}）→ 直接用 moduleId 作为 pageKey，
  // 与 QQ 子菜单 builder 按模块 id 读取列数覆盖保持一致，使「真链路」两端 key 对齐。
  if (last && last.moduleId && !last.key) return String(last.moduleId)
  return String(last.moduleId || '') + '::' + String(last.key || last.label || '')
}

// 完整列表搜索：只匹配「命令项自身」的字段（口令 / 显示名 / 别名 / 描述 / 用法）。
// 🚨 层级字段（parent / path）与模块名绝不参与匹配——否则搜「我的花园」会把
// parent=我的花园 的「养护指南 / 花卉分类」等下级按钮行一起带出；搜模块名「花园助手」
// 更会把整卡 88 条命令全部放出（真库实证）。搜索只显示匹配命令本身、不展开子级内容。
function matchCommandItem(c: any, q: string): boolean {
  if (!q) return true
  return [c.name, c.description, c.usage, c.label]
    .concat(c.aliases || []).join(' ').toLowerCase().indexOf(q) >= 0
}

// 完整列表九宫格「内下钻」：grid 布局下点某颗按钮（一级节点磁贴）后，下方明细只列该按钮
// 自己的命令，其他同级 / 无关节点的命令行全部隐藏；点另一颗按钮按新 id 重新筛选。
// 🚨 纯函数、只做「按 id 取当前模块」这一件事——绝不展开 parent/path 下级，也绝不改 view 本身：
//    搜索词与层级快选已经由 applyFilter 先作用过，这里只是取当前按钮那一份结果。
//    - listLayout !== 'grid'：逐模块列表模式，返回全部（下钻只属于九宫格模式）；
//    - grid 且 focusId 为空：九宫格总览，明细区不渲染（返回空数组）；
//    - grid 且 focusId 命中：只返回该模块，明细区只显示它的命令。
function gridDrillRows(view: any[], listLayout: string, focusId: string): any[] {
  if (listLayout !== 'grid') return view || []
  const id = String(focusId || '')
  if (!id) return []
  return (view || []).filter((m: any) => String(m && m.id) === id)
}

export const CommandsPage = Page({
  name: 'commands',
  data: {
    activeTab: 'commands',
    modules: [] as any[],
    view: [] as any[],
    search: '',
    total: 0,
    customTotal: 0,
    moduleEnabled: {} as any,
    expanded: {} as any,
    // 层级快选：0 = 全部，1~4 = 只看 L1 一级 / L2 二级 / L3 三级 / L4 四级
    levelFilter: 0,
    // 菜单视图：menu = 仿 QQ 菜单逐级网格（默认），list = 原来的完整层级列表
    viewMode: 'menu',
    // 完整列表的呈现方式：rows = 逐模块卡片列表（默认，可展开看命令 / 编辑）
    //                   grid = 模块九宫格总览（点磁贴下钻：九宫格常驻，下方只列当前按钮的命令）
    listLayout: 'rows',
    // 九宫格下钻当前聚焦的一级按钮 id：'' = 总览（不显示下级明细）；
    // 点磁贴设为该模块 id，下方明细只列该按钮的命令；切按钮重新聚焦。切换视图/布局时清空。
    gridFocusId: '',
    // 菜单视图列数：3 = 三列（默认）/ 2 = 两列 / 1 = 单列；作用于一级及以下所有层级的网格（含模板库）
    colsByPath: {} as any,
    // 逐级导航路径：[{ moduleId, key, label }, ...]；空 = 停在一级九宫格
    navPath: [] as any[],
    // 选中态：选中按钮后出现挪动 / 编辑 / 删除操作条
    // selectedPathKey 是选中卡片在递归树里的唯一身份（id 在不同层级可能重复），
    // 操作条一律按它精确找节点，避免选中到「另一层的同名节点」。
    selectedId: '',
    selectedPathKey: '',
    dragId: '',
    // 文件夹式拖拽：按 pathKey 记录源卡片（全树唯一）与当前悬停的放置目标
    dragPathKey: '',
    dropOverKey: '',
    // 拖拽分类：tree=树内卡片 / active-mod=一级模块 / bank=模板库卡片 / reorder=同级重排把手
    dragKind: '',
    // 同级重排把手拖起的源身份（pathKey 全树唯一，groupKey 锁定兄弟组）
    reorderFromKey: '',
    reorderFromId: '',
    reorderGroupKey: '',
    dragModuleId: '',
    dragBankId: '',
    dragBankKind: '',
    // 拖出当前卡片的图标/显示名：收入模板库时随条目一起存，防止图标丢失
    dragIcon: '',
    dragLabel: '',
    // 双区模板库：命令库页面最下方的「模板库」数据
    moduleTemplates: { builtinDisabled: [] as any[], userTemplates: [] as any[] },
    // 二~四级按钮模板库（节点银行）：command/list 返回的已入库按钮条目
    nodeBank: [] as any[],
    // 已入库按钮的「键盘按钮命中键」表（module::data / module::去表情label）：
    // pruneBanked 产出，buildMenuView 键盘投影据此同步剔除入库按钮
    bankedKeys: {} as any,
    // 系统命令区块（固定后置）折叠开关
    sysOpen: false,
    // 命令编辑器
    showEditor: false,
    editingId: '',
    editingBuiltin: false,
    editingName: '',
    form: { name: '', aliases: '', description: '', module: 'custom', parent: '', usage: '', reply: '', enabled: true, adminLevelIdx: 0 },
    editorTitle: '新增自定义命令',
    editorInheritedFrom: '',
    // 编辑弹窗内的即时反馈（showResult 的结果卡片在 fixed 遮罩外，弹窗里看不到；
    // 「从菜单生成 / 校验键盘」的结果必须显示在弹窗内，否则用户以为点击没反应）
    editorNotice: null as null | { type: string, title: string, lines: string[] },
    // 模块 / 权限下拉数据源（移植自小程序命令库内容）
    moduleOptions: CMD_MODULE_OPTIONS,
    adminLevels: CMD_ADMIN_LEVELS,
    // 按钮键盘编辑器
    kbRows: [] as any[],
    btnsType: BTN_TYPES,
    btnsPerm: BTN_PERMS,
    btnsStyle: BTN_STYLES,
    // 指令面板下发（panel/set）
    panelVisible: false,
    panelSceneIdx: 0,
    panelItems: [] as any[],
    panelPinned: [] as any[],
    panelPushing: false,
    panelOverCount: 0,
    qqPanelScenes: QQ_PANEL_SCENES,
    qqPanelNameMax: QQ_PANEL_NAME_MAX,
    qqPanelTotalMax: QQ_PANEL_TOTAL_MAX,
    // 保存为命令
    showSaveAs: false,
    saveAsForm: { name: '', moduleIdx: 0, adminLevelIdx: 0 },
    saveAsSaving: false,
    // 关键词
    keywords: [] as any[],
    kwForm: { pattern: '', reply: '', isRegex: false },
    // Markdown
    templates: [] as any[],
    mdContent: '',
    mdTargets: [] as any[],
    mdTarget: '',
    sentList: [] as any[],
    // 结果
    resultVisible: false,
    resultTitle: '',
    resultType: 'info' as string,
    resultLines: [] as string[],
    loading: false,
    // 一级模块（一级口令）编辑器
    showModEditor: false,
    editingModId: '',
    modEditorTitle: '新增一级口令',
    modForm: { id: '', name: '', icon: '📁', desc: '', cmdName: '', enabled: true },
    // 行内展开树：已展开分支的 pathKey 集合（与 buildMenuView 同口径）
    treeExpanded: {} as any
  },

  onLoad() {
    this.loadCatalog()
    this.loadKeywords()
    this.loadTemplates()
    this.loadTargets()
    this.loadSent()
    this.loadModuleTemplates()
  },

  showResult(title: string, type: string, lines: string[]) {
    this.setData({ resultVisible: true, resultTitle: title, resultType: type, resultLines: lines })
  },

  switchTab(e: any) { this.setData({ activeTab: e.currentTarget.dataset.key }) },

  async loadCatalog() {
    this.setData({ loading: true })
    // 种子作为默认口令+回复基线（始终可用，不依赖后端镜像）
    const seed = cloneSeed()
    let mods: any[] = seed
    let total = countCmds(seed)
    let customTotal = 0
    const moduleEnabled: any = {}
    for (const m of seed) moduleEnabled[m.id] = m.enabled !== false
    let res: any = null
    try {
      res = await call('command/list', {})
      if (res && res.ok && res.data) {
        const backendMods = res.data.modules || []
        const backendTotal = res.data.total || 0
        // 后端数据健康（判据同小程序 _isCmdDataBad：模块非空且命令数 ≥10）→ 以种子为骨架合并后端
        if (backendMods.length > 0 && backendTotal >= 10) {
          mods = mergeCatalog(seed, backendMods)
          // 显示条数以「合并后的真实目录」为准：后端内置基线不含种子里的历史
          // 条目，直接取 res.data.total 会比可见条目少，造成「共 X 条」对不上。
          total = countCmds(mods)
          customTotal = res.data.customTotal || 0
          Object.assign(moduleEnabled, res.data.moduleEnabled || {})
        }
        // 否则：保留种子作为完整默认库（兜底，避免「命令库无默认口令和回复」）
      }
      // 后端不可用（res 非 ok）：种子兜底，保证本地可见默认口令和回复
    } catch (e) { /* 种子兜底 */ }
    // 模块子菜单列数覆盖（真链路）：命令库某页设几列 → QQ 该模块子菜单跟几列。
    // 键为模块 id（模块顶级页 pageKey === moduleId），与 QQ builder 读取口径一致。
    let colsByPath: any = {}
    try {
      const cres = await call('command/cols/get', {})
      if (cres && cres.ok && cres.data && cres.data.colsByPath) colsByPath = cres.data.colsByPath
    } catch (e) { /* 列数配置不可用时不影响目录加载 */ }
    // 任何来源（种子 / 后端合并 / 自定义命令）都必须先有稳定 id，菜单视图靠它定位，
    // 且 applyOrder 用命令 id 匹配保存的顺序数组——必须先补 id 再排序，否则排序永远匹配不到。
    mods = ensureCmdIds(mods)
    // 应用顺序覆盖（后端只存顺序数组，这里在合并后的目录上重排；无覆盖则保持种子顺序）
    const cmdOrder = (res && res.ok && res.data && res.data.commandOrder) || {}
    const modOrder = (res && res.ok && res.data && res.data.moduleOrder) || []
    mods = applyOrder(mods, cmdOrder, modOrder)
    // 把 contentRef 继承的真源回复 / 按钮键盘挂回各级按钮（共享引用，不复制）
    mods = hydrateInherited(mods)
    // 已入库按钮（二~四级模板库）必须在合并/排序/继承之后剔除：mergeCatalog 会用内置种子
    // 把后端已过滤的按钮补回，不剔就会出现「拖进库里、上面还在」。恢复后 nodeBank 少一条，
    // 后端目录重新包含该命令，这里自然不再剔除。
    const nodeBank = (res && res.ok && res.data && res.data.nodeBank)
      ? res.data.nodeBank.map((b: any) => ({ ...b })) : []
    const treeParents = (res && res.ok && res.data && res.data.tree && res.data.tree.parents) || {}
    const pruned = pruneBanked(mods, nodeBank, treeParents)
    mods = pruned.mods
    const bankedKeys = pruned.bankedKeys
    total = countCmds(mods)
    // 打开完整列表时默认全部收起（2026-11-20 用户要求）：只显示一级节点卡头，命令按需点 ▸ 展开，
    // 避免一进页面就把 100+ 条命令铺满屏。展开态不持久化，刷新 / 保存后重载一律回到收起态。
    // 菜单视图走 navPath 逐级下钻、不读 expanded，故此改动不影响菜单视图。
    const expanded: any = {}
    for (const m of mods) expanded[m.id] = false
    this.setData({
      modules: mods, expanded, total, customTotal, moduleEnabled, nodeBank, bankedKeys, colsByPath,
      moduleOptions: buildModuleOptions(mods)
    }, () => this.applyFilter())
    this.setData({ loading: false })
  },

  applyFilter() {
    const q = String(this.data.search || '').trim().toLowerCase()
    const lv = Number(this.data.levelFilter || 0)
    // 搜索只作用于命令项：命令行显示与否一律交给 matchCommandItem（仅按命令项自身字段匹配）。
    // 模块名命中不再「整卡保留全部命令」——那正是搜「花园助手」带出整卡 88 条下级按钮的源头。
    // 无关键词（!q）时全部命令命中，完整列表保持原样。
    const lvOk = (c: any) => lv === 0 || Number(c.level || 2) === lv
    // 一级节点（kind:'menu' / 用户模块）自身就是 L1，故「L1 一级」筛选下即使它没有
    // 任何 level=1 的命令行，也必须作为一张一级节点卡出现（否则四个插件类节点在
    // L1 视图中彻底不可见，与 15 个内置一级节点表现不一致）。仅在无搜索词时生效，
    // 搜索时只留真正有命中命令的模块，避免空卡与「暂无命令」误导文案。
    const isL1Node = (m: any) => !!m && (m.kind === 'menu' || m.userModule === true)
    const view = (this.data.modules || []).map((m: any) => {
      const all = m.commands || []
      // 模块头显示该一级节点下 L1/L2/L3/L4 各层条数，便于逐级定位编辑
      const stat: any = { 1: 0, 2: 0, 3: 0, 4: 0 }
      for (const c of all) {
        const k = Number(c.level || 2)
        if (stat[k] !== undefined) stat[k]++
      }
      return {
        ...m, lvStats: stat, moduleTotal: all.length,
        commands: all.filter((c: any) => lvOk(c) && matchCommandItem(c, q))
      }
    }).filter((m: any) => m.commands.length > 0 || (!q && lv === 1 && isL1Node(m)))
    // 九宫格下钻的聚焦按钮若被搜索/层级筛掉，自动回到总览，避免提示条指向已消失的按钮
    const focus = String(this.data.gridFocusId || '')
    const focusGone = !!focus && !view.some((m: any) => String(m.id) === focus)
    const patch: any = focusGone ? { view, gridFocusId: '' } : { view }
    // 默认收起配套（2026-11-20）：有搜索词 / 层级快选时自动展开命中模块，
    // 否则「搜到了却看不见」会被当成没搜到。清空筛选后保留展开态，可点「收起全部」一键收回。
    if (q || lv !== 0) {
      const expanded: any = Object.assign({}, this.data.expanded || {})
      for (const m of view) if (m.commands.length > 0) expanded[m.id] = true
      patch.expanded = expanded
    }
    this.setData(patch)
  },

  onSearch(e: any) { this.setData({ search: e.target.value }, () => this.applyFilter()) },

  // 层级快选：只显示某一级口令，避免在 100+ 条的节点里翻找要改的那一层
  onLevelFilter(e: any) {
    this.setData({ levelFilter: Number(e.currentTarget.dataset.level || 0) }, () => this.applyFilter())
  },

  toggleExpand(e: any) {
    const id = e.currentTarget.dataset.id
    this.setData({ ['expanded.' + id]: !this.data.expanded[id] })
  },

  async toggleCmd(e: any) {
    const id = e.currentTarget.dataset.id
    const name = e.currentTarget.dataset.name
    const cur = e.currentTarget.dataset.enabled === 'true'
    const res: any = await callAuto('command/toggle', { id, name, enabled: !cur }, '切换中...')
    if (res && res.ok) this.loadCatalog()
    else this.showResult('切换失败', 'error', [(res && res.message) || '未知错误'])
  },

  async toggleModule(e: any) {
    const id = e.currentTarget.dataset.id
    const cur = e.currentTarget.dataset.enabled === 'true'
    const res: any = await callAuto('command/module_toggle', { module: id, enabled: !cur }, '保存中...')
    if (res && res.ok) { this.loadCatalog(); this.loadModuleTemplates() }
    else this.showResult('模块开关失败', 'error', [(res && res.message) || '未知错误'])
  },

  expandAll() {
    const expanded: any = {}
    for (const m of (this.data.modules || [])) expanded[m.id] = true
    this.setData({ expanded })
  },
  collapseAll() {
    const expanded: any = {}
    for (const m of (this.data.modules || [])) expanded[m.id] = false
    this.setData({ expanded })
  },

  // 完整列表呈现方式切换：列表（逐模块卡片） ⇄ 九宫格（模块总览磁贴）
  // 切换布局时清掉下钻聚焦：回总览不该残留某个按钮的下级明细；回逐模块列表也不该被聚焦遮蔽。
  toggleListLayout() {
    this.setData({ listLayout: this.data.listLayout === 'grid' ? 'rows' : 'grid', gridFocusId: '' })
  },
  // 九宫格点模块：原地「内下钻」——九宫格常驻顶部便于随时切换，只把 gridFocusId 设为该按钮；
  // 下方明细区由 gridDrillRows(view, 'grid', gridFocusId) 只渲染该按钮的命令，其他同级/无关命令隐藏。
  // 不再切回 rows 布局（那是旧行为：整张列表展开、满屏无关命令）。
  openModuleFromGrid(e: any) {
    const id = String((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id) || '')
    if (!id) return
    const expanded: any = { ...(this.data.expanded || {}) }
    expanded[id] = true
    this.setData({ gridFocusId: id, expanded })
  },
  // 九宫格下钻「显示全部」：清空聚焦回到总览（九宫格仍常驻，只是不再显示下级明细）
  clearGridFocus() { this.setData({ gridFocusId: '' }) },

  // 在某模块内新增命令：预置 module 字段为该模块，省去在编辑器里再选
  openEditorInModule(e: any) {
    const ds = e.currentTarget.dataset
    const moduleId = ds.module || 'custom'
    const parent = ds.parent || ''
    let defModule = 'custom'
    for (const m of (this.data.modules || [])) if (m.id === moduleId) { defModule = m.id; break }
    this.setData({
      showEditor: true, editingId: '', editingBuiltin: false, editorTitle: '新增命令到「' + (moduleId || '自定义') + (parent ? ' / ' + parent : '') + '」',
      editorInheritedFrom: '',
      form: { name: '', aliases: '', description: '', module: defModule, parent, usage: '', reply: '', enabled: true, adminLevelIdx: 0 },
      kbRows: this.initDefaultKeyboard()
    })
  },

  // 命令排序：在所属模块内上移 / 下移，顺序持久化到后端 command/reorder
  async reorderCmd(e: any) {
    const moduleId = e.currentTarget.dataset.module
    const id = e.currentTarget.dataset.id
    const dir = e.currentTarget.dataset.dir === 'up' ? -1 : 1
    const mod = (this.data.modules || []).find((m: any) => m.id === moduleId)
    if (!mod) return
    const ids = (mod.commands || []).map((c: any) => c.id)
    const i = ids.indexOf(id), j = i + dir
    if (i < 0 || j < 0 || j >= ids.length) return
    const sw = ids[i]; ids[i] = ids[j]; ids[j] = sw
    const res: any = await callAuto('command/reorder', { module: moduleId, order: ids }, '排序中...')
    if (res && res.ok) this.loadCatalog()
    else this.showResult('排序失败', 'error', [(res && res.message) || '未知错误'])
  },

  // 模块排序：上移 / 下移模块（一级按钮）顺序，持久化到 command/reorder_modules
  async reorderModule(e: any) {
    const id = e.currentTarget.dataset.id
    const dir = e.currentTarget.dataset.dir === 'up' ? -1 : 1
    const ids = (this.data.modules || []).map((m: any) => m.id)
    const i = ids.indexOf(id), j = i + dir
    if (i < 0 || j < 0 || j >= ids.length) return
    const sw = ids[i]; ids[i] = ids[j]; ids[j] = sw
    const res: any = await callAuto('command/reorder_modules', { order: ids }, '排序中...')
    if (res && res.ok) this.loadCatalog()
    else this.showResult('模块排序失败', 'error', [(res && res.message) || '未知错误'])
  },

  // ══════════════════════════════════════════════════════════════════
  //  菜单视图：逐级网格交互（选中 / 挪动 / 删除 / 新增）
  // ══════════════════════════════════════════════════════════════════
  switchView(e: any) {
    const mode = String((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.mode) || 'menu')
    const patch: any = { viewMode: mode, selectedId: '', selectedPathKey: '', dragId: '', gridFocusId: '' }
    // 每次切到「完整列表」默认全部收起：上面 loadCatalog 已收起，这里再兜一次，
    // 防止从菜单视图带着旧的展开态切回来，一进来满屏命令（2026-11-20 用户要求）。
    if (mode === 'list') {
      const expanded: any = {}
      for (const m of (this.data.modules || [])) expanded[m.id] = false
      patch.expanded = expanded
    }
    this.setData(patch)
  },

  // 列数切换：3 = 三列 / 2 = 两列 / 1 = 单列；覆盖一级及以下所有层级的菜单网格（含模板库）。
  // 列数按「当前所在页面」局部生效，不影响其他层级 / 其他菜单按钮。
  // 非法值回退默认 3 列。键为当前页标识 menuPageKey(navPath)，各页独立记忆。
  switchCols(e: any) {
    const n = Number(e.currentTarget.dataset.cols || 3)
    const cols = [1, 2, 3].indexOf(n) >= 0 ? n : 3
    const key = menuPageKey(this.data.navPath)
    const map = Object.assign({}, this.data.colsByPath)
    map[key] = cols
    this.setData({ colsByPath: map })
    // 真链路：持久化到后端，使 QQ 子菜单按该模块列数生成（失败静默，不阻塞本地切换）
    call('command/cols/set', { pageKey: key, cols })
  },
  // 读取当前页面应使用的列数（缺省 3 列）——唯一真源：用户持久化的 colsByPath。
  // 三/二/一列切换必须「点击即生效」，active 高亮、网格布局、QQ 键盘下发列数全部读这里，
  // 保证所见即所发。旧版在手机端(≤820px)硬编码 return 3，导致手机上点「两列/单列」
  // 状态与列表都不变（高亮仍钉在三列），已移除；窄屏列数的视觉适配改由 commands.css
  // 的媒体查询负责（cols-3/2/1 各自收紧到合理宽度），桌面端逻辑零变化。
  menuCols(): number {
    return (this.data.colsByPath && this.data.colsByPath[menuPageKey(this.data.navPath)]) || 3
  },

  openL1(e: any) {
    const id = String(e.currentTarget.dataset.id || '')
    const mod = (this.data.modules || []).find((m: any) => m.id === id)
    if (!mod) return
    this.setData({ navPath: [{ moduleId: id, key: '', label: String(mod.name || id) }], selectedId: '', selectedPathKey: '', dragId: '', sysOpen: false })
  },

  openGroup(e: any) {
    const key = String(e.currentTarget.dataset.key || '')
    const np = (this.data.navPath || []).slice()
    if (!np.length || !key) return
    np.push({ moduleId: String(np[0].moduleId || np[0].id || ''), key, label: key })
    this.setData({ navPath: np, selectedId: '', selectedPathKey: '', dragId: '', sysOpen: false })
  },

  // 面包屑 / 返回：len = 保留的导航层数，0 回到一级九宫格
  goNav(e: any) {
    const len = Number((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.len) || 0)
    this.setData({ navPath: (this.data.navPath || []).slice(0, len), selectedId: '', selectedPathKey: '', dragId: '' })
  },
  clearSelect() { this.setData({ selectedId: '', selectedPathKey: '' }) },
  selectTile(e: any) { this.setData({ selectedId: String(e.currentTarget.dataset.id || ''), selectedPathKey: '' }) },
  toggleSysOpen() { this.setData({ sysOpen: !this.data.sysOpen }) },

  selectNode(e: any) {
    this.setData({ selectedId: String(e.currentTarget.dataset.id || ''), selectedPathKey: '' })
  },
  // 在某节点下新增子按钮：parent 设为该节点的 key（分类名 / 按钮名），module 为该模块
  addChildTile(e: any) {
    const ds = e && e.currentTarget && e.currentTarget.dataset
    const moduleId = String((ds && ds.module) || 'custom')
    const parent = String((ds && ds.parent) || '')
    let defModule = 'custom'
    for (const m of (this.data.modules || [])) if (m.id === moduleId) { defModule = m.id; break }
    this.setData({
      showEditor: true, editingId: '', editingBuiltin: false,
      editorTitle: '新增按钮到「' + (parent || '根') + '」',
      editorInheritedFrom: '',
      form: { name: '', aliases: '', description: '', module: defModule, parent, usage: '', reply: '', enabled: true, adminLevelIdx: 0 },
      kbRows: this.initDefaultKeyboard()
    })
  },
  // 树内挪动：在当前 sibling 组内上移 / 下移，提交整模块顺序（仅重排该组，其余命令相对位置不变）。
  // 兄弟组的 parent 键、moduleId、目标 id 全部由选中节点的 groupKey / groupRoot / moduleId / id
  // 直接给出（与 buildChildren 建树时同源），不再从 pathKey 反推 —— pathKey 的段是命令 id，
  // 而 parentOf(c) 是「标签派生名」，两者不同命名空间，反推永远匹配不到兄弟组（历史缺陷）。
  async moveTreeNode(e: any) {
    const ds = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset : {}
    const moduleId = String(ds.module || '')
    const id = String(ds.id || '')
    const groupKey = String(ds.groupkey || '')
    const groupRoot = ds.grouproot === '1'
    const dir = ds.dir === 'up' ? -1 : 1
    if (!moduleId || !id) return
    const mod = (this.data.modules || []).find((m: any) => String(m.id) === moduleId)
    if (!mod) return
    const all = mod.commands || []
    // 键盘投影页（花园助手二级等）：卡片顺序真源是入口命令 keyboard 的按钮数组，
    // command/reorder 改的是命令 order，投影视图完全不读 ⇒ 用户点 ↑↓ 视觉无变化（11-19 实证）。
    // 这类节点带 kbsource/kbdata：来源是真库可写命令（builtin=false）时直接重排键盘按钮并保存；
    // 种子入口（keyboard 只在本地种子、无后端命令可写）退回下面的 order 路径，不报错。
    const kbSourceId = String(ds.kbsource || '')
    const kbData = String(ds.kbdata || '')
    const kbOwner = kbSourceId && all.find((c: any) => String(c.id) === kbSourceId && c.builtin === false)
    if (kbOwner && kbData) {
      const swapped = reorderKeyboardButtons(kbOwner.keyboard, kbData, dir)
      if (!swapped.ok) return
      const res: any = await callAuto('command/update', { id: kbSourceId, keyboard: swapped.kb }, '排序中...')
      if (res && res.ok) this.loadCatalog()
      else this.showResult('排序失败', 'error', [(res && res.message) || '未知错误'])
      return
    }
    // 同层兄弟：既有菜单按钮，也有承载子按钮的「类别文件夹」；过滤口径与 buildChildren 完全一致。
    const visible = (c: any) => c.enabled !== false
    const sibAll = all.filter((c: any) => {
      const p = parentOf(c)
      if (groupRoot) return (p === groupKey) || (!p && c.builtin === false)
      return p === groupKey
    })
    const sibCmds = sibAll.filter((c: any) =>
      isMenuButton(c) || (isSysCmd(c) && all.some((d: any) => isMenuButton(d) && visible(d) && parentOf(d) === String(c.name))))
    const rid = realCmdId(mod, id)
    const target = sibCmds.find((c: any) => String(c.id) === rid)
    if (!target) { this.showResult('排序失败', 'error', ['未找到该按钮的同级组，请刷新目录后重试']); return }
    const ids = sibCmds.map((c: any) => String(c.id))
    const i = ids.indexOf(rid), j = i + dir
    if (i < 0 || j < 0 || j >= ids.length) return
    const sw = ids[i]; ids[i] = ids[j]; ids[j] = sw
    const set = new Set<string>(ids)
    const full = all.map((c: any) => String(c.id))
    const queue = ids.slice()
    const rebuilt = full.map((x: string) => set.has(x) ? queue.shift() as string : x)
    const res: any = await callAuto('command/reorder', { module: moduleId, order: rebuilt }, '排序中...')
    if (res && res.ok) this.loadCatalog()
    else this.showResult('排序失败', 'error', [(res && res.message) || '未知错误'])
  },
  // 菜单视图：返回上一级 / 跳到指定面包屑层级
  goUp() {
    const np = (this.data.navPath || []).slice()
    np.pop()
    this.setData({ navPath: np, selectedId: '', selectedPathKey: '', dragId: '' })
  },
  // 点击卡片主体 = 逐级跳转（原有行为不变）：含子按钮 → 进入下一层「新页面」；
  // 叶子卡片无处可跳，则顺手选中它。跳转会清空选中态，避免操作条停留在上一级的卡片上。
  // 选中身份一律用 pathKey（全树唯一），不用 id（不同层级可能重复）。
  onMenuTileClick(e: any) {
    // 左上角「选中」控件的点击若冒泡到卡片（不同运行时对 stopPropagation 支持不一），
    // 这里再做一次来源判定，确保「只选中」永远不会误触发跳到下一级。
    const t: any = e && e.target
    if (t && String(t.className || '').indexOf('tile-select') >= 0) return
    const pk = String(e.currentTarget.dataset.pathkey || '')
    const id = String(e.currentTarget.dataset.id || '')
    const has = e.currentTarget.dataset.haschildren === '1'
    if (has && pk) {
      this.setData({ navPath: (this.data.navPath || []).concat(pk), selectedId: '', selectedPathKey: '' })
    } else {
      this.setData({ selectedId: id, selectedPathKey: pk })
    }
  },
  // 显式「选中」控件：只选中当前层的这张卡片，绝不跳转。
  // 这样含子按钮的卡片也能在本级就地执行 ↑↓ / 编辑 / 删除 / ＋子按钮，
  // 而「点击主体进下一级」的跳转与层级关系完全不受影响。
  selectMenuCard(e: any) {
    if (e && typeof e.stopPropagation === 'function') e.stopPropagation()
    const ds = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset : {}
    const pk = String(ds.pathkey || '')
    const id = String(ds.id || '')
    this.setData({ selectedId: id, selectedPathKey: pk })
  },

  // 渲染「当前层」的卡片网格：每一级都用与一级完全一致的卡片（.l1-grid + .l1-tile）。
  // 本级只渲染一层；点击含子按钮的卡片 → onMenuTileClick 进入下一层「新页面」（navPath 下钻）。
  // 不再在同一页面内联展开，改为逐级跳转。
  // 渲染「当前层」的卡片网格：每一级都用与一级完全一致的卡片（.l1-grid + .l1-tile）。
  // 本级只渲染一层；卡片本身不再内联操作按钮，所有 ↑↓/编辑/删除·隐藏/＋子按钮
  // 统一收进「选中卡片后出现的顶部操作条」（见 JSX 的 menu-toolbar），避免每张卡片都堆按钮。
  renderMenuCards(nodes: any[], opts?: any): any {
    const ctx = this
    const d = this.data
    const list = nodes || []
    const o = opts || {}
    const items: any[] = []
    for (const n of list) {
      const sel = d.selectedPathKey ? (d.selectedPathKey === n.pathKey) : (d.selectedId === n.id)
      // 菜单视图 = 纯层级视图：卡片只展示「图标 + 名称」。
      // 「N 个按钮 / N 条系统命令 / 内置|自定义」这类配置统计属于完整列表的职责，
      // 不再在菜单卡片上重复呈现（主人 2026-11-18 明确要求）。
      // 真实命令名：button 取 tile.name，分组卡片还原 G:<名称>，一级模块没有命令。
      // QQ 按钮触发串与后端层级覆盖都以它为准，不能用带 emoji 的显示名。
      const cmdName = n.kind === 'module' ? ''
        : (groupNameOf(n.id) || String((n.tile && n.tile.name) || labelOf(n.label)))
      const dragging = String(d.dragPathKey || '') === String(n.pathKey)
      const dropTarget = String(d.dropOverKey || '') === String(n.pathKey)
      items.push(
        <div key={n.pathKey}
          className={'l1-tile' + (n.enabled ? '' : ' disabled') + (n.kind === 'module' && n.userModule ? ' user-mod' : '') + (sel ? ' selected' : '') + (n.kind === 'button' && !n.builtin ? ' custom' : '') + (dragging ? ' dragging' : '') + (dropTarget ? ' drop-target' : '')}
          draggable={true}
          data-pathkey={n.pathKey} data-id={n.id} data-moduleid={n.moduleId} data-kind={n.kind} data-haschildren={n.hasChildren ? '1' : ''}
          data-cmdname={cmdName} data-label={labelOf(n.label)} data-data={cmdName || labelOf(n.label)}
          data-icon={String(n.icon || '')}
          onClick={ctx.onMenuTileClick}
          onDragStart={ctx.dragStart} onDragOver={ctx.dragOver} onDragEnter={ctx.dragOver}
          onDragLeave={ctx.dragLeave} onDrop={ctx.dropTile} onDragEnd={ctx.dragEnd}
          title={(n.desc || n.label) + ' · 拖到另一张卡片上可变成它的子按钮'}>
          {n.hasChildren && <span className="tile-enter" aria-hidden="true">›</span>}
          <button className={'tile-select' + (sel ? ' on' : '')} data-pathkey={n.pathKey} data-id={n.id}
            onClick={ctx.selectMenuCard} title={sel ? '已选中（点此保持选中）' : '选中此按钮以显示操作条'}>
            {sel ? '◉' : '○'}
          </button>
          <span className="l1-icon">{n.icon}</span>
          <b className="l1-name">{n.label}</b>
          {/* 同级重排把手：按住拖到同一层兄弟卡片 = 调整位置（完整列表顺序同步）；
              拖卡片主体仍是「成为子按钮」，两套语义分开，避免误操作把按钮拖成下级。 */}
          <span className="tile-reorder" draggable={true}
            data-reorder="1" data-pathkey={n.pathKey} data-id={n.id}
            data-moduleid={n.moduleId} data-groupkey={n.groupKey || ''}
            onDragStart={ctx.reorderDragStart} onClick={(e: any) => e.stopPropagation()}
            title="按住拖到同一层的兄弟卡片：调整位置（完整列表顺序同步）">⇅</span>
        </div>
      )
    }
    // 按钮排列的最后一处固定放「增加」入口：一级页加一级口令，下钻页在当前层级加按钮。
    if (o.atRoot) {
      items.push(
        <button key="__add_tile__" className="l1-tile tile-add" data-add="module" onClick={ctx.openModEditorAdd}
          title="新增一个一级口令节点">
          <span className="l1-icon">＋</span><b className="l1-name">新增一级口令</b><span className="meta">点此新建</span>
        </button>
      )
    } else {
      items.push(
        <button key="__add_tile__" className="l1-tile tile-add" data-add="tile"
          data-module={o.moduleId || ''} data-parent={o.parentKey || ''} onClick={ctx.addTileAtLevel}
          title="在当前层级末尾新增一个按钮">
          <span className="l1-icon">＋</span><b className="l1-name">增加按钮</b><span className="meta">点此新建</span>
        </button>
      )
    }
    return <div className={'l1-grid menu-level cols-' + this.menuCols()}>{items}</div>
  },

  // ── 一级模块（一级口令）编辑器 ──
  openModEditorAdd() {
    this.setData({ showModEditor: true, editingModId: '', modEditorTitle: '新增一级口令', modForm: { id: '', name: '', icon: '📁', desc: '', cmdName: '', enabled: true } })
  },
  openModEditor(e: any) {
    const id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id
    if (!id) return
    const mod = (this.data.modules || []).find((m: any) => m.id === id)
    if (!mod) return
    // 内置模块种子把 emoji 存在 name 里（如「🧰 群聊助手」），icon 字段为空；
    // 若这里回退 📁，用户打开编辑器只改口令再保存就会把 🧰 悄悄换成 📁。
    // 与菜单视图 iconOf(m.name) 同口径：先取 name 前缀 emoji，取不到才用 📁。
    const seedIcon = iconOf(mod.name)
    const shownIcon = String(mod.icon || '').trim() || (seedIcon === '•' ? '📁' : seedIcon)
    this.setData({
      showModEditor: true, editingModId: id, modEditorTitle: '编辑一级口令：' + (mod.name || id),
      modForm: { id, name: mod.name || '', icon: shownIcon, desc: mod.desc || '', cmdName: mod.cmdName || '', enabled: mod.enabled !== false }
    })
  },
  closeModEditor() { this.setData({ showModEditor: false }) },
  onModForm(e: any) {
    const k = e.target.dataset.field
    const v = e.target.type === 'checkbox' ? e.target.checked : e.target.value
    this.setData({ ['modForm.' + k]: v })
  },
  async saveMod() {
    const f = this.data.modForm
    if (!f.name.trim()) { this.showResult('保存失败', 'error', ['模块名称不能为空']); return }
    const isEdit = !!this.data.editingModId
    const payload: any = { name: f.name.trim(), icon: f.icon || '📁', desc: f.desc || '', cmdName: String(f.cmdName || '').trim(), enabled: f.enabled !== false }
    if (isEdit) payload.id = this.data.editingModId
    else payload.id = f.id || f.name.trim().toLowerCase().replace(/[^a-z0-9_一-龥]/g, '_')
    const action = isEdit ? 'command/module_update' : 'command/module_add'
    const res: any = await callAuto(action, payload, '保存中...')
    if (res && res.ok) {
      // 一级节点保存后必须给出成功反馈：否则用户以为输入没生效（尤其 L1 筛选下
      // 只看到一级卡、看不到其下 L2 命令时）。
      const wasFiltered = Number(this.data.levelFilter || 0) > 0
      this.setData(wasFiltered ? { showModEditor: false, levelFilter: 0 } : { showModEditor: false })
      this.loadCatalog()
      this.showResult('已保存', 'success', [
        '一级口令「' + payload.name + '」已保存' + (wasFiltered ? '，并已切回「全部层级」' : '')
      ])
    }
    else this.showResult('保存失败', 'error', [(res && res.message) || '未知错误'])
  },
  async deleteMod(e: any) {
    const id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id
    if (!id) return
    const name = (e.currentTarget.dataset.name || id) as string
    const mod = (this.data.modules || []).find((m: any) => m.id === id)
    const builtin = mod && !mod.userModule
    if (typeof window !== 'undefined' && window.confirm) {
      const okc = window.confirm('确定要删除一级口令「' + name + '」吗？\n' + (builtin ? '（内置一级口令将从菜单移除，可用「恢复默认」找回）' : '（自建模块将被删除，其下命令移至「自定义命令」）'))
      if (!okc) return
    }
    const res: any = await callAuto('command/module_delete', { id }, '删除中...')
    if (res && res.ok) { this.loadCatalog(); this.loadModuleTemplates() }
    else this.showResult('删除失败', 'error', [(res && res.message) || '未知错误'])
  },

  editTile(e: any) {
    const ds = e && e.currentTarget && e.currentTarget.dataset
    let id = String((ds && ds.id) || this.data.selectedId || '')
    if (!id) { this.showResult('无法编辑', 'error', ['该条目没有可编辑的 id']); return }
    // 分组卡片用 G:<名称> 作 id，编辑器按真实命令 id 取记录，先还原。
    const gname = groupNameOf(id)
    if (gname) {
      for (const m of (this.data.modules || [])) {
        const hit = ((m.commands || []) as any[]).find((c: any) => String(c.name || '') === gname)
        if (hit) { id = String(hit.id || id); break }
      }
    }
    this.openEditor({ currentTarget: { dataset: { id } } } as any)
  },

  addTile(e: any) {
    const ds = e && e.currentTarget && e.currentTarget.dataset
    const np = this.data.navPath || []
    const moduleId = String((ds && ds.module) || (np[0] && (np[0].moduleId || np[0].id)) || 'custom')
    this.openEditorInModule({ currentTarget: { dataset: { module: moduleId } } } as any)
  },
  // 卡片网格末尾的「＋ 增加按钮」：把按钮建在**当前层级**（parent = 本级 groupKey），
  // 而不是模块的根层，否则点「增加」后新按钮会跳到别的页面去。
  addTileAtLevel(e: any) {
    const ds = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset : {}
    const moduleId = String(ds.module || 'custom')
    const parent = String(ds.parent || '')
    let defModule = 'custom'
    for (const m of (this.data.modules || [])) if (m.id === moduleId) { defModule = m.id; break }
    this.setData({
      showEditor: true, editingId: '', editingBuiltin: false,
      editorTitle: '新增按钮到「' + (parent || '当前层级') + '」',
      editorInheritedFrom: '',
      form: { name: '', aliases: '', description: '', module: defModule, parent, usage: '', reply: '', enabled: true, adminLevelIdx: 0 },
      kbRows: this.initDefaultKeyboard()
    })
  },

  // 只重排「当前层按钮」所在的槽位；系统命令槽位原封不动 ⇒ 永远排在后面。
  // 提交全量 id 顺序到 command/reorder，loadCatalog 后由 applyOrder 精确还原。
  async commitTileOrder(moduleId: string, tiles: any[], newIds: string[]) {
    const mod = (this.data.modules || []).find((m: any) => m.id === moduleId)
    if (!mod) return
    const all = (mod.commands || []).slice()
    const set = new Set<string>()
    for (const t of tiles) set.add(realCmdId(mod, String(t.id)))
    const slots: number[] = []
    const byId = new Map<string, any>()
    for (let i = 0; i < all.length; i++) {
      byId.set(String(all[i].id), all[i])
      if (set.has(String(all[i].id))) slots.push(i)
    }
    for (let k = 0; k < newIds.length; k++) {
      const c = byId.get(realCmdId(mod, newIds[k]))
      if (c && slots[k] !== undefined) all[slots[k]] = c
    }
    const order = all.map((c: any) => String(c.id))
    const res: any = await callAuto('command/reorder', { module: moduleId, order }, '排序中...')
    if (res && res.ok) this.loadCatalog()
    else this.showResult('排序失败', 'error', [(res && res.message) || '未知错误'])
  },

  // 方向键挪动：在「选中节点所在同级组」内重排，保持与菜单视图统一的递归树顺序
  async moveTile(e: any) {
    const dir = String(e.currentTarget.dataset.dir || '')
    const step = dir === 'left' ? -1 : dir === 'right' ? 1 : dir === 'up' ? -MENU_GRID_COLS : MENU_GRID_COLS
    const v = buildMenuView(this.data.modules, this.data.search, this.data.treeExpanded, this.data.bankedKeys)
    const sel = findMenuNode(v.nodes, this.data.selectedId)
    if (!sel) return
    const parentKey = sel.pathKey.split(' > ').slice(0, -1).join(' > ')
    const parentNode = parentKey ? findMenuNodeByPathKey(v.nodes, parentKey) : null
    const sibs = (parentNode && parentNode.children) || v.nodes
    const ids = sibs.map((s: any) => String(s.id))
    const i = ids.indexOf(String(this.data.selectedId))
    const j = i + step
    if (i < 0 || j < 0 || j >= ids.length) return
    if (dir === 'left' && i % MENU_GRID_COLS === 0) return
    if (dir === 'right' && i % MENU_GRID_COLS === MENU_GRID_COLS - 1) return
    const sw = ids[i]; ids[i] = ids[j]; ids[j] = sw
    await this.commitTileOrder(sel.moduleId, sibs, ids)
  },

  // ── 同级拖拽排序把手（与「拖到卡片上成子按钮」严格区分）──
  // 卡片右下角的 ⠿ 之外的独立把手（data-reorder="1"）只做同级重排：
  // dragKind='reorder' + reorderFromKey 记源；落到兄弟卡片即把源移到目标槽位。
  // 这样 folder 式拖拽（整卡可拖）保持不变，两套语义互不干扰（守卫逐条锁定）。
  reorderDragStart(e: any) {
    const ds = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset : {}
    const pk = String(ds.pathkey || '')
    if (!pk) return
    const parentDs = e && e.currentTarget && e.currentTarget.parentElement && e.currentTarget.parentElement.dataset
      ? e.currentTarget.parentElement.dataset : {}
    this.setData({
      dragId: String(ds.id || parentDs.id || ''), dragPathKey: pk,
      dragKind: 'reorder', dropOverKey: '',
      reorderFromKey: pk, reorderFromId: String(ds.id || parentDs.id || ''),
      reorderGroupKey: String(ds.groupkey || '')
    })
    try { e.dataTransfer.setData('text/plain', 'reorder:' + pk); e.dataTransfer.effectAllowed = 'move' } catch (_) { /* 可选 */ }
    // 阻止拐点冒泡到卡片自身的 folder 式 dragStart
    if (e && typeof e.stopPropagation === 'function') e.stopPropagation()
  },
  // 提交同级重排：按目标节点的 kind / 兄弟组选择 order 真源，与完整列表 ↑↓ 完全同口径。
  // ① 一级模块↔一级模块：command/reorder_modules（整模块顺序）
  // ② 键盘投影兄弟：command/update 写入口命令 keyboard（kbSourceId 可写命令）
  // ③ 普通命令行：command/reorder（整模块命令 id 顺序）
  // 任一失败 fail-closed 提示，绝不假装成功；成功后 loadCatalog 让完整列表同步重排。
  async commitReorderByDrop(e: any) {
    const ds = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset : {}
    const toPk = String(ds.pathkey || ds.id || '')
    const fromPk = String(this.data.reorderFromKey || this.data.dragPathKey || '')
    this.setData({ reorderFromKey: '', reorderFromId: '', reorderGroupKey: '' })
    if (!fromPk || !toPk || fromPk === toPk) return false
    const v = buildMenuView(this.data.modules, this.data.search, this.data.treeExpanded, this.data.bankedKeys)
    const fromNode = findMenuNodeByPathKey(v.nodes, fromPk)
    const toNode = findMenuNodeByPathKey(v.nodes, toPk)
    if (!fromNode || !toNode) return false
    // 只接受同级：一级↔一级 或 兄弟按钮（父 pathKey 前缀相同）
    const parentOfPk = (pk: string) => String(pk || '').split(' > ').slice(0, -1).join(' > ')
    const isRootPair = fromNode.kind === 'module' && toNode.kind === 'module' && !parentOfPk(fromPk) && !parentOfPk(toPk)
    const isSibling = parentOfPk(fromPk) === parentOfPk(toPk) && !!parentOfPk(fromPk)
    if (!isRootPair && !isSibling) {
      this.showResult('无法排序', 'error', ['只能拖到同一层级的兄弟按钮上；跨层级请用「拖到卡片上成为子按钮」'])
      return false
    }
    if (String(fromNode.moduleId || '') !== String(toNode.moduleId || '')) {
      this.showResult('无法排序', 'error', ['不支持跨一级口令排序'])
      return false
    }
    // ① 一级模块顺序
    if (isRootPair) {
      const ids = (this.data.modules || []).map((m: any) => String(m.id))
      const moved = moveIdToSlot(ids, String(fromNode.moduleId), String(toNode.moduleId))
      if (!moved.ok) return false
      const res: any = await callAuto('command/reorder_modules', { order: moved.ids }, '排序中...')
      if (res && res.ok) { this.loadCatalog(); return true }
      this.showResult('排序失败', 'error', [(res && res.message) || '未知错误'])
      return false
    }
    const mod = (this.data.modules || []).find((m: any) => String(m.id) === String(toNode.moduleId))
    if (!mod) return false
    const all = mod.commands || []
    // ② 键盘投影页：重排入口命令 keyboard 的按钮数组（与 ↑↓ 同口径，只是换槽位）
    const kbSourceId = String(toNode.kbSourceId || fromNode.kbSourceId || '')
    const kbData = String(fromNode.kbData || '')
    const toKbData = String(toNode.kbData || '')
    const kbOwner = kbSourceId && all.find((c: any) => String(c.id) === kbSourceId && c.builtin === false)
    if (kbOwner && kbData && toKbData) {
      const moved = moveKbButtonToSlot(kbOwner.keyboard, kbData, toKbData)
      if (!moved.ok) return false
      const res: any = await callAuto('command/update', { id: kbSourceId, keyboard: moved.kb }, '排序中...')
      if (res && res.ok) { this.loadCatalog(); return true }
      this.showResult('排序失败', 'error', [(res && res.message) || '未知错误'])
      return false
    }
    // ③ 普通命令行：与 moveTreeNode 同口径，重排整模块命令 id 顺序后提交
    const visible = (c: any) => c.enabled !== false
    const groupKey = String(toNode.groupKey || fromNode.groupKey || '')
    const groupRoot = !parentOfPk(toPk).includes(' > ')
    const sibAll = all.filter((c: any) => {
      const p = parentOf(c)
      if (groupRoot) return (p === groupKey) || (!p && c.builtin === false)
      return p === groupKey
    })
    const sibCmds = sibAll.filter((c: any) =>
      isMenuButton(c) || (isSysCmd(c) && all.some((d: any) => isMenuButton(d) && visible(d) && parentOf(d) === String(c.name))))
    const fromId = realCmdId(mod, String(fromNode.id))
    const toId = realCmdId(mod, String(toNode.id))
    const moved = moveIdToSlot(sibCmds.map((c: any) => String(c.id)), fromId, toId)
    if (!moved.ok) return false
    const set = new Set<string>(moved.ids)
    const queue = moved.ids.slice()
    const rebuilt = all.map((c: any) => set.has(String(c.id)) ? queue.shift() as string : String(c.id))
    const res: any = await callAuto('command/reorder', { module: String(mod.id), order: rebuilt }, '排序中...')
    if (res && res.ok) { this.loadCatalog(); return true }
    this.showResult('排序失败', 'error', [(res && res.message) || '未知错误'])
    return false
  },

  // 文件夹式拖拽：拖起一张卡片 → 落到另一张卡片上，成为它的子按钮。
  // 身份一律用 pathKey（全树唯一），不用 id（不同层级可能重复）。
  dragStart(e: any) {
    const ds = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset : {}
    const pk = String(ds.pathkey || '')
    const id = String(ds.id || '')
    // dragKind 区分「树内卡片 / 一级模块 / 模板库卡片」，容器级 drop 据此分发不同动作
    const kind = ds.zone === 'bank' ? 'bank' : (ds.kind === 'module' ? 'active-mod' : 'tree')
    this.setData({
      dragId: id, dragPathKey: pk, dragModuleId: String(ds.moduleid || id),
      dragKind: kind, dropOverKey: '',
      // 拖出时带上菜单视图的图标/显示名：收入模板库后据此还原，避免图标丢失。
      dragIcon: String(ds.icon || ''), dragLabel: String(ds.label || '')
    })
    try { e.dataTransfer.setData('text/plain', pk); e.dataTransfer.effectAllowed = 'move' } catch (_) { /* 拖拽数据可选 */ }
  },
  // 模板库卡片拖拽起点：标记 bank，容器级 drop 据此激活为一级按钮
  bankDragStart(e: any) {
    const ds = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset : {}
    const tplId = String(ds.tplid || '')
    const kind = String(ds.kind || 'user')
    this.setData({ dragKind: 'bank', dragBankId: tplId, dragBankKind: kind, dropOverKey: '' })
    try { e.dataTransfer.setData('text/plain', 'bank:' + tplId); e.dataTransfer.effectAllowed = 'move' } catch (_) { /* 拖拽数据可选 */ }
  },
  dragOver(e: any) {
    if (e && typeof e.preventDefault === 'function') e.preventDefault()
    try { e.dataTransfer.dropEffect = 'move' } catch (_) { /* noop */ }
    const ds = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset : {}
    const pk = String(ds.pathkey || '')
    if (pk && pk !== String(this.data.dragPathKey || '') && String(this.data.dropOverKey || '') !== pk) {
      this.setData({ dropOverKey: pk })
    }
  },
  dragLeave(e: any) {
    const ds = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset : {}
    if (String(ds.pathkey || '') === String(this.data.dropOverKey || '')) this.setData({ dropOverKey: '' })
  },
  dragEnd() { this.setData({ dragId: '', dragPathKey: '', dropOverKey: '', dragIcon: '', dragLabel: '' }) },
  async dropTile(e: any) {
    if (e && typeof e.preventDefault === 'function') e.preventDefault()
    const ds = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset : {}
    // 单向拖曳：二~四级模板库卡片禁止拖回菜单（旧的「拖到按钮上替换」通道已下线）。
    // 即使拖拽状态被程序写入，也在此 fail-closed 拦截：不解析目标、不发 action、零数据改动。
    if (nodeBankDropPolicy(String(this.data.dragKind || '')) === 'block') {
      this.resetDrag()
      this.showResult('已阻止拖回', 'error', ['二~四级模板库按钮不支持拖回菜单；如需恢复请点击模板库卡片'])
      return
    }
    // 同级重排把手（dragKind='reorder'）：落到兄弟卡片 = 调整位置，不走「成为子按钮」。
    // 提交整模块 / 整模块顺序到 command_order_override，与完整列表 ↑↓ 同源 ⇒ 两个视图同步重排。
    if (String(this.data.dragKind || '') === 'reorder') {
      this.setData({ dragId: '', dragPathKey: '', dropOverKey: '', dragKind: '' })
      await this.commitReorderByDrop(e)
      return
    }
    const fromPk = String(this.data.dragPathKey || this.data.dragId || '')
    const toPk = String(ds.pathkey || ds.id || '')
    this.setData({ dragId: '', dragPathKey: '', dropOverKey: '' })
    if (!fromPk || !toPk || fromPk === toPk) return
    const v = buildMenuView(this.data.modules, this.data.search, this.data.treeExpanded, this.data.bankedKeys)
    const fromNode = findMenuNodeByPathKey(v.nodes, fromPk) || findMenuNode(v.nodes, fromPk)
    const toNode = findMenuNodeByPathKey(v.nodes, toPk) || findMenuNode(v.nodes, toPk)
    if (!fromNode || !toNode) return
    // 银行卡片（模板库）落到一级网格由容器 dropOnActive 处理，这里直接放行给上层
    if (String(this.data.dragKind || '') === 'bank') return
    // ① 一级口令 ↔ 一级口令：像文件夹一样把源模块挂到目标模块下，成为二级子按钮（层级嵌套）。
    if (fromNode.kind === 'module' && toNode.kind === 'module') {
      if (String(fromNode.moduleId) === String(toNode.moduleId)) return
      const res: any = await callAuto('command/move', {
        kind: 'module', module: String(fromNode.moduleId),
        parentModule: String(toNode.moduleId),
        label: String(toNode.label || toNode.moduleId),
        data: String(toNode.moduleId), parentCmd: String(toNode.moduleId)
      }, '保存层级中...')
      if (res && res.ok) {
        this.setData({ selectedId: '', selectedPathKey: '' })
        this.loadCatalog()
        this.showResult('层级已更新', 'success', ['「' + fromNode.label + '」已挂到「' + toNode.label + '」下成为二级子按钮'])
      } else {
        this.showResult('移动失败', 'error', [(res && res.message) || '未知错误'])
      }
      return
    }
    // ② 防环：不能把卡片拖进它自己的后代，也不能跨一级口令拖动。
    if (toPk.indexOf(fromPk + ' > ') === 0) {
      this.showResult('无法移动', 'error', ['不能把按钮拖进它自己的子级']); return
    }
    if (String(fromNode.moduleId || '') !== String(toNode.moduleId || '')) {
      this.showResult('无法移动', 'error', ['暂不支持跨一级口令拖动，请先在目标一级口令下新增按钮']); return
    }
    const parentKey = labelOf(toNode.label)
    const parentCmd = String(ds.cmdname || parentKey)
    const name = String((fromNode.tile && fromNode.tile.name) || groupNameOf(fromNode.id) || labelOf(fromNode.label))
    if (!name || name === parentKey) {
      this.showResult('无法移动', 'error', ['不能把按钮挂到自己下面']); return
    }
    const res: any = await callAuto('command/move', {
      module: String(fromNode.moduleId || ''), name,
      parentKey, parentCmd, label: labelOf(fromNode.label),
      data: String((fromNode.tile && fromNode.tile.name) || name),
      from: String(fromNode.groupKey || '')
    }, '保存层级中...')
    if (res && res.ok) {
      this.setData({ selectedId: '', selectedPathKey: '' })
      this.loadCatalog()
      this.showResult('层级已更新', 'success', ['「' + name + '」已成为「' + parentKey + '」的子按钮，QQ 按钮同步生效'])
    } else {
      this.showResult('移动失败', 'error', [(res && res.message) || '未知错误'])
    }
  },

  // ── 双区模板库：模板库卡片 / 一级网格之间互拖 ──
  resetDrag() { this.setData({ dragId: '', dragPathKey: '', dragModuleId: '', dragKind: '', dragBankId: '', dragBankKind: '', dropOverKey: '', dragIcon: '', dragLabel: '' }) },
  async loadModuleTemplates() {
    try {
      const res: any = await call('command/list_module_templates', {})
      if (res && res.ok && res.data) {
        this.setData({
          moduleTemplates: {
            builtinDisabled: (res.data.builtinDisabled || []).map((t: any) => ({ ...t })),
            userTemplates: (res.data.userTemplates || []).map((t: any) => ({ ...t }))
          }
        })
      }
    } catch (e) { /* 模板库读取失败不阻断主视图 */ }
  },
  // 选中任意按钮 / 一级口令 → 存为一级模板
  async saveAsTemplate(e: any) {
    const v = buildMenuView(this.data.modules, this.data.search, this.data.treeExpanded, this.data.bankedKeys)
    const sel = this.data.selectedPathKey
      ? findMenuNodeByPathKey(v.nodes, this.data.selectedPathKey)
      : (this.data.selectedId ? findMenuNode(v.nodes, this.data.selectedId) : null)
    if (!sel) { this.showResult('无法保存', 'error', ['请先选中一个按钮或一级口令']); return }
    let sourceType = '', sourceId = ''
    if (sel.kind === 'module') {
      sourceId = String(sel.moduleId)
      // 内置模块（非用户自建）走 builtin 模板；自建模块走 user-module
      const mod = (this.data.modules || []).find((m: any) => m.id === sel.moduleId)
      sourceType = mod && mod.userModule ? 'user-module' : 'builtin'
    } else {
      sourceType = 'custom-command'
      sourceId = String((sel.tile && sel.tile.name) || groupNameOf(sel.id) || labelOf(sel.label))
      if (!sourceId) { this.showResult('无法保存', 'error', ['该条目没有可作为模板的来源']); return }
    }
    const res: any = await callAuto('command/save_as_module_template', { sourceType, sourceId, module: sel.moduleId }, '保存中...')
    if (res && res.ok) { this.loadModuleTemplates(); this.showResult('已存为一级模板', 'success', ['可在命令库页面最下方的「一级模板库」拖回成为一级按钮']) }
    else this.showResult('保存失败', 'error', [(res && res.message) || '未知错误'])
  },
  // 模板库卡片 → 拖到上方一级网格 → 激活为一级按钮
  async activateTemplate(id: string) {
    if (!id) return
    const res: any = await callAuto('command/template_activate', { id }, '激活中...')
    if (res && res.ok) { this.loadCatalog(); this.loadModuleTemplates() }
    else this.showResult('激活失败', 'error', [(res && res.message) || '未知错误'])
  },
  // 当前一级按钮 → 拖进模板库 → 完成「替换」，旧按钮以模板形式留在库里
  async bankModule(id: string) {
    if (!id) return
    const res: any = await callAuto('command/template_bank', { id }, '移入模板库...')
    if (res && res.ok) { this.loadCatalog(); this.loadModuleTemplates() }
    else this.showResult('移入失败', 'error', [(res && res.message) || '未知错误'])
  },
  // 容器级 drop：模板库卡片落到一级网格 → 激活
  dropOnActive(e: any) {
    if (e && typeof e.preventDefault === 'function') e.preventDefault()
    const kind = String(this.data.dragKind || '')
    if (kind === 'bank') { const id = this.data.dragBankId; this.resetDrag(); if (id) this.activateTemplate(id); return }
    // 一级网格容器同样不接受二~四级模板库卡片（只清理状态，一级模板库行为不变）
    if (nodeBankDropPolicy(kind) === 'block') { this.resetDrag(); return }
  },
  // 容器级 drop：一级模块落到模板库 → 移入
  dropOnBank(e: any) {
    if (e && typeof e.preventDefault === 'function') e.preventDefault()
    const kind = String(this.data.dragKind || '')
    if (kind === 'active-mod') { const id = this.data.dragModuleId; this.resetDrag(); if (id) this.bankModule(id); return }
  },
  bankDragOver(e: any) { if (e && typeof e.preventDefault === 'function') e.preventDefault() },

  // ── 二~四级按钮模板库（节点银行）：拖入收入 / 拖到按钮上替换 / 点击恢复 ──
  nodeBankDragStart(e: any) {
    // 单向拖曳：二~四级模板库卡片禁止拖出。即使 draggable 被外部改写或程序化触发
    // dragstart，也在此 fail-closed：阻止默认拖拽、不写入 'node-bank' 拖拽态，
    // 让反向操作从源头就无法形成。一级模板库（bankDragStart）不在本限制范围。
    if (e && typeof e.preventDefault === 'function') e.preventDefault()
    try { if (e && e.dataTransfer) e.dataTransfer.effectAllowed = 'none' } catch (_) { /* 拖拽数据可选 */ }
    this.setData({ dragKind: '', dragBankId: '', dragBankKind: '', dropOverKey: '' })
  },
  // 活跃按钮 → 拖进对应层级模板库 → 收入（QQ 键盘同步移除）
  async bankActiveNode(moduleId: string, cmdName: string, icon?: string, label?: string) {
    if (!moduleId) return
    const payload: any = { module: moduleId, name: cmdName || '' }
    // 拖入时把菜单视图的图标/显示名一并入库；后端存进银行条目，恢复/展示都不再丢图标。
    if (icon) payload.icon = icon
    if (label) payload.label = label
    const res: any = await callAuto('command/node_bank', payload, '收入模板库...')
    if (res && res.ok) {
      this.loadCatalog()
      this.showResult('已收入模板库', 'success', [
        '「' + (cmdName || moduleId) + '」已收入模板库，可在下方按钮模板库随时恢复',
        '父按钮键盘里若仍显示这颗钮，请到「完整列表」编辑父按钮，点「从菜单生成」再保存，QQ 键盘即同步移除'
      ])
    } else {
      this.showResult('收入失败', 'error', [(res && res.message) || '未知错误'])
    }
  },
  // 容器级 drop：活跃按钮落到按钮模板库 → 收入
  dropOnNodeBank(e: any) {
    if (e && typeof e.preventDefault === 'function') e.preventDefault()
    const kind = String(this.data.dragKind || '')
    // 库内卡片拖回模板库容器：无动作，仅清理状态（单向：库 → 菜单 一律不生效）
    const policy = nodeBankDropPolicy(kind)
    if (policy === 'block') { this.resetDrag(); return }
    if (policy !== 'allow') return
    if (kind === 'tree') {
      const pk = String(this.data.dragPathKey || this.data.dragId || '')
      this.resetDrag()
      if (!pk) return
      const v = buildMenuView(this.data.modules, this.data.search, this.data.treeExpanded, this.data.bankedKeys)
      const node = findMenuNodeByPathKey(v.nodes, pk) || findMenuNode(v.nodes, pk)
      if (!node) return
      // 一级模块（嵌套为二级子按钮的）按模块收入；普通按钮按命令收入
      const icon = String(node.icon || this.data.dragIcon || '')
      const label = labelOf(String(node.label || this.data.dragLabel || ''))
      if (node.kind === 'module') { this.bankActiveNode(String(node.moduleId), '', icon, label); return }
      const cmdName = groupNameOf(node.id) || String((node.tile && node.tile.name) || label)
      this.bankActiveNode(String(node.moduleId), cmdName, icon, label)
      return
    }
    if (kind === 'active-mod') {
      const id = String(this.data.dragModuleId || '')
      const icon = String(this.data.dragIcon || '')
      const label = String(this.data.dragLabel || '')
      this.resetDrag()
      if (id) this.bankActiveNode(id, '', icon, label)
    }
  },
  // 模板库卡片点击 = 恢复原位（单向拖曳：只保留点击恢复，不提供拖回菜单的替换通道）
  async activateNode(bankId: string) {
    if (!bankId) return
    const res: any = await callAuto('command/node_activate', { bankId }, '恢复中...')
    if (res && res.ok) {
      this.loadCatalog()
      this.showResult('按钮已恢复', 'success', ['QQ 按钮排布已同步更新'])
    } else {
      this.showResult('恢复失败', 'error', [(res && res.message) || '未知错误'])
    }
  },
  nodeBankDragOver(e: any) { if (e && typeof e.preventDefault === 'function') e.preventDefault() },
  // 嵌套一级模块移出目录，回到一级根级
  async unNestModule(e: any) {
    const id = e && e.currentTarget && e.currentTarget.dataset ? String(e.currentTarget.dataset.id || '') : ''
    if (!id) return
    const res: any = await callAuto('command/move', { kind: 'module', module: id, parentModule: '' }, '移出中...')
    if (res && res.ok) { this.setData({ selectedId: '', selectedPathKey: '' }); this.loadCatalog() }
    else this.showResult('移出失败', 'error', [(res && res.message) || '未知错误'])
  },


  // 把按钮从菜单与 QQ 键盘一起移除（对用户就是删除），「恢复默认」可找回。
  async deleteTile(e: any) {
    const ds = e && e.currentTarget && e.currentTarget.dataset
    const id = String((ds && ds.id) || this.data.selectedId || '')
    if (!id) { this.showResult('无法删除', 'error', ['请先选中一个按钮']); return }
    // 分组卡片 id 是 G:<名称>：按名称定位它承载的那条系统命令，
    // 否则「未找到该按钮」⇒ 用户看到的就是「二级按钮删不掉」。
    const gname = groupNameOf(id)
    let found: any = null, modId = ''
    for (const m of (this.data.modules || [])) {
      for (const c of (m.commands || [])) {
        const hit = gname ? String(c.name || '') === gname : String(c.id) === id
        if (hit) { found = c; modId = String(m.id); break }
      }
      if (found) break
    }
    if (!found) { this.showResult('无法删除', 'error', ['未找到该按钮']); return }
    // 同一显示名在种子里可能对应多条命令（「🔐 账号绑定」= 绑定 + 菜单 绑定）。
    // 只删一条会留下另一张同名卡片 ⇒ 用户点「删除」后按钮仍在，
    // 机器人侧也会因重复指令残留按钮。同级同显示名的一起停用才叫真删除。
    const labelKey = labelOf(String(found.label || found.name || ''))
    const mod = (this.data.modules || []).find((m: any) => String(m.id) === modId)
    const targets: any[] = []
    for (const c of ((mod && mod.commands) || [])) {
      if (c.enabled === false) continue
      if (labelOf(String(c.label || c.name || '')) !== labelKey) continue
      if (String(c.parent || '') !== String(found.parent || '')) continue
      targets.push(c)
    }
    if (!targets.length) targets.push(found)
    let res: any
    if (gname || String(id).indexOf('seed_') === 0) {
      for (const t of targets) {
        res = await callAuto('command/add', {
          name: t.name, reply: String(t.reply || '（该内置口令已从菜单删除）'),
          module: modId, parent: String(t.parent || ''), enabled: false,
          aliases: [], description: '从菜单删除的内置口令',
          usage: '', adminLevel: 0, keyboard: t.keyboard || null
        }, '删除中...')
        // 已有同名覆盖记录时 add 返回 409，改走 toggle 停用，语义一致
        if (!(res && res.ok)) res = await callAuto('command/toggle', { name: t.name, enabled: false }, '删除中...')
      }
    } else {
      res = await callAuto('command/delete', { id }, '删除中...')
    }
    if (res && res.ok) { this.setData({ selectedId: '', selectedPathKey: '' }); this.loadCatalog() }
    else this.showResult('删除失败', 'error', [(res && res.message) || '未知错误'])
  },

  openEditor(e?: any) {
    const id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id
    if (id) {
      let found: any = null
      for (const m of this.data.modules) for (const c of (m.commands || [])) if (c.id === id) found = c
      if (!found) return
      this.setData({
        showEditor: true, editingId: id, editingBuiltin: !!found.builtin, editorTitle: '编辑命令：' + found.name,
        editingName: String(found.name || ''), editorNotice: null,
        editorInheritedFrom: found.inheritedFrom || '',
        form: { name: found.name || '', aliases: (found.aliases || []).join(','), description: found.description || '', module: found.module || 'custom', parent: found.parent || '', usage: found.usage || '', reply: found.reply || '', enabled: found.enabled !== false, adminLevelIdx: (found.adminLevel ? Number(found.adminLevel) : 0) },
        kbRows: this.parseKeyboard(found.keyboard)
      })
    } else {
      this.setData({
        showEditor: true, editingId: '', editingBuiltin: false, editorTitle: '新增自定义命令',
        editorInheritedFrom: '', editorNotice: null,
        form: { name: '', aliases: '', description: '', module: 'custom', parent: '', usage: '', reply: '', enabled: true, adminLevelIdx: 0 },
        kbRows: this.initDefaultKeyboard()
      })
    }
  },

  closeEditor() {
    this.setData({ showEditor: false })
  },

  onForm(e: any) {
    const k = e.target.dataset.field
    const v = e.target.type === 'checkbox' ? e.target.checked : e.target.value
    this.setData({ ['form.' + k]: v })
  },

  async saveCmd() {
    const f = this.data.form
    // 纯菜单节点（只挂键盘、没有正文）允许空回复：定时任务向导的 5 个步骤节点
    // 就是这种形态（选内容源 / 选模块 / 配参数 / 设时间 / 任务管理），它们的
    // 职责是承载下级按钮，点开由 QQ 端的向导卡片接管。后端 command/add 同口径。
    const kb = this.collectKeyboard()
    // contentRef 叶子（inheritedFrom，如「菜谱分类」继承「菜谱大全」卡）在编辑器里
    // 展示真源回复，只是查看辅助——原样保存若被当成用户自定义落库（enabled:true），
    // QQ ① 模板链最高优先级直接回静态父卡，动态接管链（菜谱分类树 / 向导等）
    // 被彻底截胡（2026-11-19 截图事故：发「菜谱分类」回「菜谱大全」卡且无分类按钮）。
    const editingRow: any = (() => {
      for (const m of (this.data.modules || [])) for (const c of (m.commands || [])) if (c.id === this.data.editingId) return c
      return null
    })()
    // 继承显示的回复未改动 ⇒ refInherited=true（QQ ① 模板链让位动态接管链）；
    // 改动了 ⇒ false，用户自定义优先。reply 文本始终原样保存（后端校验要求非空，
    // 且编辑器下次打开仍能看到继承真源）。
    const inheritedReply = (editingRow && editingRow.inheritedFrom && editingRow.reply) ? String(editingRow.reply) : ''
    const replyUntouched = !!inheritedReply && String(f.reply || '') === inheritedReply
    if (!f.name.trim() || (!f.reply.trim() && !kb)) {
      this.showResult('保存失败', 'error', [
        kb ? '命令名不能为空' : '命令名和回复内容不能为空'
      ]); return
    }
    // 键盘合法性校验（type=0 链接必须 http(s) 开头，否则 QQ 端会拒收）
    const kbErr = this.validateKeyboard()
    if (kbErr) { this.showResult('按钮键盘不合法', 'error', [kbErr]); return }
    // 内置命令（seed_ 开头的 id）首次编辑 = 以同名自定义命令覆盖种子（走 command/add），
    // 这样 command/list 合并时由自定义版覆盖种子版；已覆盖过的命令 builtin 已变 false，走 update。
    const isBuiltinOverride = !!this.data.editingBuiltin && !!this.data.editingId && String(this.data.editingId).indexOf('seed_') === 0
    const newName = String(f.name || '').trim()
    const oldName = String(this.data.editingName || '')
    const renamed = !!oldName && oldName !== newName
    const payload: any = {
      ...f, adminLevel: Number(f.adminLevelIdx || 0),
      // 继承内容未改动时保留原文 + refInherited 标记：QQ ① 模板链对 refInherited 行
      // 让位给动态接管链（菜谱分类树 / 向导卡等），正文与按钮由真数据生成；
      // 用户改动了文本则标记去除，照常按用户自定义优先（铁律不变）。
      refInherited: replyUntouched,
      aliases: String(f.aliases || '').split(/[,，\s]+/).filter(Boolean), keyboard: kb,
      // 改名时把旧名交给后端：停用旧口令卡片 + 并入新记录别名（QQ 侧旧口令仍可用）
      ...(renamed ? { disableOldName: oldName } : {})
    }
    let action = 'command/add'
    if (!isBuiltinOverride && this.data.editingId) {
      // 已是自定义记录：未改名必须走 command/update。
      // 历史坑（2026-11-18 用户反馈）：这里只塞 payload.id 却仍用 command/add，
      // 后端按名字查到同名就 409「已存在」⇒「新增到此模块」保存一次后，
      // 再点编辑改内容第二次保存必失败。改名场景另走 upsert（删 id + disableOldName），
      // 因为要新建一条同名替代并停用旧口令，不能原地 update。
      if (renamed) { delete payload.id; payload.upsert = true }
      else { payload.id = this.data.editingId; action = 'command/update' }
    }
    // 内置覆盖：一律 upsert——首次 add，重复编辑 update，杜绝 409「已存在」导致改了存不上
    if (isBuiltinOverride) payload.upsert = true
    const res: any = await callAuto(action, payload, '保存中...')
    if (res && res.ok) {
      // 新增按钮落在某个父卡片下：只登记 QQ 子键盘清单（onlyChildren），
      // 不写 parents —— 新命令的 parent 已经在 custom_commands 里，重复覆盖会让
      // 用户日后编辑 parent 时被旧层级盖掉。编辑 / 内置同名覆盖不登记。
      const parentKey = String(f.parent || '').trim()
      if (!this.data.editingId && parentKey) {
        try {
          await callAuto('command/move', {
            module: String(f.module || 'custom'), name: String(f.name || '').trim(),
            parentKey, parentCmd: parentKey, onlyChildren: true,
            label: String(f.name || '').trim(), data: String(f.name || '').trim()
          }, '保存层级中...')
        } catch (_) { /* 层级登记失败不阻塞命令保存 */ }
      }
      // 层级筛选下保存：新命令/改名后的命令多为 L2~L4，仍停在 L1 筛选会看不到结果，
      // 用户表现就是「输入的内容保存不了」。保存成功后自动切回「全部层级」并明确提示。
      const wasFiltered = Number(this.data.levelFilter || 0) > 0
      this.setData(wasFiltered ? { showEditor: false, levelFilter: 0 } : { showEditor: false })
      this.loadCatalog()
      this.showResult('已保存', 'success', [
        newName + (wasFiltered ? ' 已保存，并已切回「全部层级」以显示结果' : ' 已保存到命令库')
      ])
    }
    else this.showResult('保存失败', 'error', [(res && res.message) || '未知错误'])
  },

  async deleteCmd(e: any) {
    const id = e.currentTarget.dataset.id
    if (!id) { this.showResult('无法删除', 'error', ['内置命令不支持删除，只能停用']); return }
    let isBuiltin = false
    for (const m of this.data.modules) for (const c of (m.commands || [])) if (c.id === id) { isBuiltin = !!c.builtin; break }
    if (isBuiltin) { this.showResult('无法删除', 'error', ['内置命令不支持删除，只能停用（用「切换开关」即可）']); return }
    const res: any = await callAuto('command/delete', { id }, '删除中...')
    if (res && res.ok) this.loadCatalog()
    else this.showResult('删除失败', 'error', [(res && res.message) || '未知错误'])
  },

  async runCmd(e: any) {
    const name = e.currentTarget.dataset.name
    const res: any = await callAuto('command/run', { name, targetId: '' }, '执行中...')
    if (res && res.ok) this.showResult('执行：' + name, res.data.ran ? 'success' : 'info', [res.data.reason || res.message])
    else this.showResult('执行失败', 'error', [(res && res.message) || '未知错误'])
  },

  async resetBuiltin() {
    const res: any = await callAuto('command/reset_builtin', {}, '恢复中...')
    // 恢复默认会同时清空一级模板库（builtinDisabled 归零 + 内置模块模板副本清除），
    // 必须与九宫格一起重拉，否则下方模板库仍显示恢复前的旧卡，造成
    // 「上面有、下面也有」的视觉重复。两处数据源同源同刷。
    if (res && res.ok) { this.showResult('已恢复默认', 'success', [res.message]); this.loadCatalog(); this.loadModuleTemplates() }
  },

  // 把当前整套命令库配置存为「我的默认」快照；恢复默认时优先还原它（没设过才回出厂）
  async saveDefault() {
    const res: any = await callAuto('command/save_default', {}, '保存中...')
    if (res && res.ok) this.showResult('已设置默认', 'success', [res.message])
    else this.showResult('设置失败', 'error', [(res && res.message) || '未知错误'])
  },

  // ══════════════════════════════
  //  按钮键盘编辑器（命令级）
  // ══════════════════════════════
  initDefaultKeyboard() {
    return [this.newEmptyRow()]
  },

  newEmptyRow() {
    // 每行必须是 { _id, buttons:[...] } 结构：渲染层与 _patchBtn/collectKeyboard 都按此解构。
    // 之前误返回「纯按钮数组」，导致 row.buttons 为 undefined → 编辑弹窗渲染崩溃（黑屏）。
    return {
      _id: 'row_' + Math.random().toString(36).slice(2, 8),
      buttons: [
        { _id: 'b0', label: '', data: '', type: 2, typeIdx: 0, perm: 2, style: 0, enter: true },
        { _id: 'b1', label: '', data: '', type: 2, typeIdx: 0, perm: 2, style: 0, enter: true },
        { _id: 'b2', label: '', data: '', type: 2, typeIdx: 0, perm: 2, style: 0, enter: true }
      ]
    }
  },

  addKbRow() {
    if (this.data.kbRows.length >= 5) { this.showResult('已达上限', 'info', ['QQ 内联键盘最多 5 行']); return }
    this.setData({ kbRows: this.data.kbRows.concat([this.newEmptyRow()]) })
  },

  removeKbRow(e: any) {
    const idx = Number(e.currentTarget.dataset.idx)
    const rows = this.data.kbRows.filter((_: any, i: number) => i !== idx)
    this.setData({ kbRows: rows.length ? rows : [this.newEmptyRow()] })
  },

  _patchBtn(ri: number, bi: number, patch: any) {
    const rows = this.data.kbRows.map((r: any, i: number) => {
      if (i !== ri) return r
      const btns = r.buttons.slice()
      btns[bi] = Object.assign({}, btns[bi], patch)
      return Object.assign({}, r, { buttons: btns })
    })
    this.setData({ kbRows: rows })
  },

  onBtnLabel(e: any) {
    const { ri, bi } = e.currentTarget.dataset
    this._patchBtn(Number(ri), Number(bi), { label: e.target.value })
  },

  onBtnData(e: any) {
    const { ri, bi } = e.currentTarget.dataset
    this._patchBtn(Number(ri), Number(bi), { data: e.target.value })
  },

  onBtnType(e: any) {
    const { ri, bi } = e.currentTarget.dataset
    const idx = Number(e.target.value)
    const realType = BTN_TYPE_VALS[idx] !== undefined ? BTN_TYPE_VALS[idx] : 2
    const patch: any = { type: realType, typeIdx: idx }
    const cur = this.data.kbRows[Number(ri)].buttons[Number(bi)]
    if ((idx === 2 || idx === 3) && !/^https?:\/\//i.test(String(cur.data || ''))) patch.data = ''
    this._patchBtn(Number(ri), Number(bi), patch)
  },

  onBtnPerm(e: any) {
    const { ri, bi } = e.currentTarget.dataset
    this._patchBtn(Number(ri), Number(bi), { perm: Number(e.target.value) })
  },

  onBtnStyle(e: any) {
    const { ri, bi } = e.currentTarget.dataset
    this._patchBtn(Number(ri), Number(bi), { style: Number(e.target.value) })
  },

  onBtnEnter(e: any) {
    const { ri, bi } = e.currentTarget.dataset
    const v = e.target.type === 'checkbox' ? e.target.checked : (e.target.value !== 'false')
    this._patchBtn(Number(ri), Number(bi), { enter: !!v })
  },

  removeButton(e: any) {
    const { ri, bi } = e.currentTarget.dataset
    this._patchBtn(Number(ri), Number(bi), { label: '', data: '', type: 2, typeIdx: 0, perm: 2, style: 0, enter: true })
  },

  // 收集有效按钮（有 label 的）→ QQ 官方 keyboard JSON
  collectKeyboard() {
    const validRows: any[] = []
    for (const row of this.data.kbRows) {
      const validBtns = (row.buttons || []).filter((b: any) => b.label && b.label.trim())
      if (validBtns.length > 0) {
        const btns = validBtns.map((b: any, i: number) => ({
          id: 'btn_' + Math.random().toString(36).slice(2, 8) + '_' + i,
          render_data: { label: b.label, visited_label: '', style: b.style || 0 },
          action: {
            type: (b.type === 0 || b.type === 1 || b.type === 2) ? b.type : 2,
            permission: { type: (b.perm === 0 || b.perm === 1 || b.perm === 2) ? b.perm : 2 },
            data: b.data || '',
            enter: !!b.enter,
            reply: false,
            unsupport_tips: ''
          }
        }))
        validRows.push({ buttons: btns })
      }
    }
    if (validRows.length === 0) return null
    return { content: { rows: validRows } }
  },

  // 校验：type=0（链接/URL）data 必须 http(s)，否则 QQ 端拒收
  validateKeyboard() {
    const rows = this.data.kbRows || []
    for (let ri = 0; ri < rows.length; ri++) {
      const btns = (rows[ri] && rows[ri].buttons) || []
      for (let bi = 0; bi < btns.length; bi++) {
        const b = btns[bi]
        if (!b || !b.label || !String(b.label).trim()) continue
        const t = Number(b.type)
        const d = String(b.data || '').trim()
        if (t === 0 && d && !/^https?:\/\/[^\s]+$/i.test(d)) {
          return '第' + (ri + 1) + '行第' + (bi + 1) + '个按钮「' + b.label + '」是链接模式，data 必须是 http(s) 开头的完整 URL（当前：「' + d.slice(0, 30) + (d.length > 30 ? '...' : '') + '」）'
        }
      }
    }
    return null
  },

  // 解析云端 keyboard JSON 回填到 kbRows（每行最多 3 个按钮）
  parseKeyboard(kbJson: any) {
    if (!kbJson) return [this.newEmptyRow()]
    try {
      const kb = typeof kbJson === 'string' ? JSON.parse(kbJson) : kbJson
      // 兼容三种形态：QQ 官方 {content:{rows}} / 简写 {rows} / menuCatalog 的
      // 简写数组 [[{label,data,enter?}]]。历史上只认前两种，菜单键盘回填全空。
      const rows = (kb.content && kb.content.rows) || kb.rows || (Array.isArray(kb) ? kb : []) || []
      if (!Array.isArray(rows) || rows.length === 0) return [this.newEmptyRow()]
      return rows.map((r: any, ri: number) => {
        const rawBtns = (r && r.buttons) || (Array.isArray(r) ? r : []) || []
        const btns = rawBtns.map((b: any, bi: number) => {
          const t = (b.action && b.action.type) !== undefined ? b.action.type : 2
          const ti = typeToIdx(t)
          return {
            _id: 'r' + ri + 'b' + bi,
            label: (b.render_data && b.render_data.label) || b.label || '',
            data: (b.action && b.action.data) || b.data || '',
            type: t,
            typeIdx: ti,
            perm: (b.action && b.action.permission && b.action.permission.type) !== undefined ? b.action.permission.type : 2,
            style: (b.render_data && b.render_data.style) !== undefined ? b.render_data.style : (b.style !== undefined ? b.style : 0),
            enter: (b.action && b.action.enter) !== undefined ? !!b.action.enter : (b.enter !== undefined ? !!b.enter : true)
          }
        })
        // 🚨 保留云端已保存的每行按钮数（列数），不再强制补齐到 3。
        // 用户先在菜单视图设两列 → 从菜单生成 2 列键盘 → 保存成功；但旧实现这里
        // 无条件 while(<3) 补空 + slice(0,3)，重开编辑器又把 2 列撑成 3 列（多一列空钮），
        // 用户表现为「生成同步了但保存后没保住 2 列」（2026-11-18 截图）。
        // 真源就是已存的 keyboard.content.rows：存几列显示几列，≤3 且 ≥1；
        // 只有整行空（无有效按钮）才补 1 个空编辑槽，保证仍能编辑该行。
        const filled = btns.filter((b: any) => String(b.label || '').trim())
        if (!filled.length && !btns.length) {
          btns.push({ _id: 'r' + ri + 'b0', label: '', data: '', type: 2, typeIdx: 0, perm: 2, style: 0, enter: true })
        }
        const keep = filled.length ? Math.min(3, btns.length) : 1
        return { _id: 'row_' + ri, buttons: btns.slice(0, keep) }
      })
    } catch (_) {
      return [this.newEmptyRow()]
    }
  },

  // 编辑弹窗内的即时提示（结果卡片 showResult 在 fixed 遮罩外，弹窗里根本看不到）。
  editorNotice(type: string, title: string, lines: string[]) {
    this.setData({ editorNotice: { type, title, lines } })
  },

  // 从菜单视图当前下钻节点生成键盘，填入编辑器（真源=菜单层级，不另造清单）。
  // 定位优先级：当前下钻页 navPath 末段 → 选中节点 → 当前编辑命令名。
  // navPath 末段既可能是 pathKey 字符串（onMenuTileClick 下钻），也可能是
  // openL1/openGroup 遗留的对象 {moduleId,key,label} —— 两种都要能定位，否则落空。
  fillKeyboardFromMenu() {
    try {
      const navPath = this.data.navPath || []
      const last = navPath.length ? navPath[navPath.length - 1] : ''
      // 兼容对象形态末段：取 pathKey / key / moduleId 作为定位键。
      const lastPk = typeof last === 'string'
        ? last
        : String((last && (last.pathKey || last.key || last.moduleId || last.id)) || '')
      const selPk = String(this.data.selectedPathKey || '')
      const editingId = String(this.data.editingId || '')
      const selId = String(this.data.selectedId || '')
      const f = this.data.form || {}
      const name = String(f.name || this.data.editingName || '')
      // 依次尝试：navPath 末段（pathKey + 命令名）、选中节点、纯命令名、
      // 编辑命令 id / 选中卡片 id（稳定身份兜底）。
      // 🚨 稳定身份必须进 tries：navPath/selectedPathKey 会在「切到完整列表→编辑」
      // 或保存重载后失效，name 又可能与菜单显示名不同 ⇒ 全落空报「无法生成」。
      // editingId 来自 openEditor（编辑命令卡），selId 来自菜单卡片选中态；
      // 两者都是命令在递归树里的真实 id，menuChildrenAsKeyboardButtons 已支持按 id 定位。
      const tries: any[] = []
      if (lastPk) tries.push({ pathKey: lastPk, name })
      if (selPk) tries.push({ pathKey: selPk, name })
      tries.push({ pathKey: '', name })
      // 主菜单命令（帮助/菜单/主菜单，含别名 help/h）：它本身是回复型命令，
      // 在菜单树里不是可下钻节点 ⇒ 上述 pathKey/name 定位会落空。它的「下一级」
      // 就是一级口令九宫格，故 root 定位取根级按钮（截图：编辑「帮助」要从菜单生成主菜单）。
      // 🚨 root 必须排在 parent/module 表单兜底之前：编辑「帮助」时表单 parent=使用说明
      // 会先命中二级节点生成 2 钮，抢走主菜单九宫格（2026-11-18 回归修复）。
      const aliasStr = Array.isArray(f.aliases) ? f.aliases.join(',') : String(f.aliases || '')
      const plain = (s: any) => String(s || '').replace(/^[^\u4e00-\u9fa5A-Za-z0-9]+/, '').trim().toLowerCase()
      const mainCmdKeys = ['帮助', '菜单', '主菜单', 'help', 'h']
      const isMainCmd = mainCmdKeys.some(k => plain(name) === k) ||
        mainCmdKeys.some(k => String(aliasStr).toLowerCase().split(/[,，\s]+/).indexOf(k) >= 0)
      if (isMainCmd) tries.push({ root: true, name })
      // 稳定身份兜底：editingId 来自 openEditor（编辑命令卡），selId 来自菜单卡片选中态；
      // navPath/selectedPathKey 会在「切到完整列表→编辑」或保存重载后失效，name 又可能
      // 与菜单显示名不同 ⇒ 全落空报「无法生成」。两者是命令在树里的真实 id，按 id 精确定位。
      if (editingId) tries.push({ id: editingId, name })
      if (selId && selId !== editingId) tries.push({ id: selId, name })
      // 表单模块 / 上级兜底：新增命令时 editingId/name 皆空，用表单里选的 module
      // （一级模块根节点）和 parent（同名父节点）仍能生成其下一级按钮。
      const fModule = String(f.module || '')
      const fParent = String(f.parent || '')
      if (fParent) tries.push({ parent: fParent, name })
      if (fModule && fModule !== 'custom') tries.push({ module: fModule, name })
      let btns: any[] | null = null
      for (const loc of tries) {
        const got = menuChildrenAsKeyboardButtons(this.data.modules, loc, this.data.bankedKeys)
        if (got && got.length) { btns = got; break }
      }
      if (!btns) {
        this.editorNotice('error', '无法生成', ['未找到菜单视图中对应的节点，或该节点下没有子按钮。', '请先切到「菜单视图」下钻到目标一级按钮（如「趋吉避凶」），再回来点「从菜单生成」。'])
        return 0
      }
      const btnsCount = btns.length
      // 列数真源 = 菜单视图当前页的列数配置（colsByPath / menuCols()），与菜单网格的
      // cols-N 完全同源，并与「确认布局并同步到机器人」共用 menuBtnsToKbRows。
      const wantCols = (typeof (this as any).menuCols === 'function') ? Number((this as any).menuCols()) : 3
      const built = menuBtnsToKbRows(btns, wantCols)
      const cols = built.cols, rows = built.rows
      this.setData({ kbRows: rows })
      this.editorNotice('success', '已从菜单生成键盘', ['已从菜单视图当前节点的 ' + btnsCount + ' 个子按钮按 ' + cols + ' 列生成键盘并填入下方（与菜单视图列数一致），可修改后保存。'])
      return btns.length
    } catch (e: any) {
      this.editorNotice('error', '生成异常', ['生成键盘时出错：' + String((e && e.message) || e)])
      return 0
    }
  },

  // ── 确认布局并同步到机器人菜单按钮（2026-11-20）──
  // 需求：用户在菜单视图拖好层级 / 位置 / 列数、在完整列表改好回复后，点一个按钮
  // 把「当前正在看的这一层」的布局同步成机器人实际下发的按钮。
  // 三件事一锅端，顺序固定、失败即停（fail-closed）：
  //   ① 列数：command/cols/set（当前页 pageKey）—— 与网格 cols-N 同源；
  //   ② 子按钮：menuChildrenAsKeyboardButtons → menuBtnsToKbRows → 官方 kb；
  //   ③ 写回：把官方 kb 写进入口命令的 keyboard（command/update，只带 keyboard，
  //      绝不覆盖完整列表里编辑的回复内容 —— reply 字段不出现在 payload）。
  // 注：一级根页（atRoot）的「机器人主菜单」由后端 mainMenuKeyboardForBot 依据
  // moduleOrder + __root__ 列数动态投影，无单一命令键盘可写 ⇒ 只做①并把顺序/列数
  // 真源写清，如实告知「主菜单由排序与列数驱动，已同步」，不编造写回成功。
  async syncLayoutToBot() {
    const d = this.data
    try {
      const v = buildMenuView(d.modules, d.search, d.treeExpanded, d.bankedKeys)
      const dr = drillNodes(v.nodes, d.navPath)
      const pageKey = menuPageKey(d.navPath)
      const cols = Number(this.menuCols()) || 3
      // ① 列数先落库：失败即停（不假装后续已同步）
      const colRes: any = await call('command/cols/set', { pageKey, cols })
      if (!colRes || colRes.ok === false) {
        this.showResult('同步失败', 'error', ['列数保存失败：' + ((colRes && colRes.message) || '未知错误')])
        return false
      }
      const locate: any = {}
      const np = d.navPath || []
      if (np.length) locate.pathKey = String(np[np.length - 1])
      if (d.selectedPathKey) locate.pathKey = d.selectedPathKey
      const btns = menuChildrenAsKeyboardButtons(d.modules, locate, d.bankedKeys)
        || (dr.atRoot ? menuChildrenAsKeyboardButtons(d.modules, { root: true }, d.bankedKeys) : null)
      if (!btns || !btns.length) {
        this.showResult('无可同步按钮', 'error', ['当前层级下没有可同步的子按钮；请先下钻到含子按钮的一层，或在菜单视图新增按钮后再同步。列数已保存。'])
        return false
      }
      const built = menuBtnsToKbRows(btns, cols)
      const kb = menuBtnsToOfficialKb(built.rows)
      if (!kb) { this.showResult('同步失败', 'error', ['按钮生成失败（没有合法按钮）']); return false }
      // ③ 找到该层入口命令（可写自定义命令优先；种子入口无写回目标则如实说明）
      const allCmds: any[] = []
      for (const m of (d.modules || [])) for (const c of (m.commands || [])) allCmds.push(c)
      const targetCmd = allCmds.find((c: any) => c && c.id === locate.id && c.builtin === false)
        || allCmds.find((c: any) => c && c.builtin === false && String(c.name || '') === String(dr.crumbs[dr.crumbs.length - 1] && dr.crumbs[dr.crumbs.length - 1].label || '')
          && keyboardButtonsOf(c.keyboard).length > 0)
      const lines = [
        '当前层级 ' + btns.length + ' 个子按钮 · ' + built.cols + ' 列（与菜单视图一致）',
        '列数已写入视图配置；完整列表顺序与本页顺序同源（command_order_override）'
      ]
      if (targetCmd) {
        const res: any = await callAuto('command/update', { id: targetCmd.id, keyboard: kb }, '同步中...')
        if (!res || res.ok === false) {
          this.showResult('同步失败', 'error', ['按钮写回失败：' + ((res && res.message) || '未知错误') + '；列数已保存。'])
          return false
        }
        lines.push('按钮已写回入口命令「' + String(targetCmd.name || targetCmd.label || targetCmd.id) + '」，回复内容保持不变（在完整列表编辑）')
      } else {
        lines.push('本层入口为内置种子命令：QQ 侧由子菜单动态投影驱动，无需写回；布局（层级 / 顺序 / 列数）已同步，回复内容以完整列表为准')
      }
      this.showResult('布局已同步', 'success', lines)
      return true
    } catch (e: any) {
      this.showResult('同步异常', 'error', ['同步时出错：' + String((e && e.message) || e)])
      return false
    }
  },

  // 调用后端 button/preview 校验键盘结构的合法性（行数/按钮数/label/data/id）
  // 键盘为空时智能化：先从菜单视图当前节点自动生成填入，用户确认后再点一次才校验。
  async previewKeyboard() {
    if (!this.collectKeyboard()) {
      const n = this.fillKeyboardFromMenu()
      // fillKeyboardFromMenu 已把成功/失败提示写进弹窗内 editorNotice（showResult 会被遮罩挡住）。
      if (n > 0) this.editorNotice('info', '请先核对', ['已从菜单生成 ' + n + ' 个按钮并填入下方，请核对后再次点击「校验键盘」做结构校验。'])
      return
    }
    const kb = this.collectKeyboard()
    if (!kb) { this.editorNotice('info', '暂无按钮', ['请先填写至少一个有名称的按钮']); return }
    const res: any = await callAuto('button/preview', { keyboard: kb }, '校验中...')
    if (res && res.ok) {
      const v = res.data && res.data.validation
      if (v && v.ok) this.editorNotice('success', '键盘结构合法', ['行数：' + (v.rows || 0) + ' · 按钮数：' + (v.buttons || 0)])
      else this.editorNotice('error', '键盘结构不合法', (v && v.errors) || ['未知问题'])
    } else this.editorNotice('error', '校验失败', [(res && res.message) || '未知错误'])
  },

  // ══════════════════════════════
  //  指令面板预览并下发到 QQ（panel/set）
  // ══════════════════════════════
  buildPanelItems() {
    const mods = this.data.modules || []
    const pinned = this.data.panelPinned || []
    const items: any[] = []
    for (const m of mods) {
      if (m.enabled === false) continue
      for (const c of (m.commands || [])) {
        if (c.enabled === false) continue
        const name = String(c.name || '').trim()
        if (!name) continue
        const desc = String(c.description || c.usage || '').trim()
        items.push({ name, desc, nameLen: name.length, over: name.length > QQ_PANEL_NAME_MAX, pinned: pinned.indexOf(name) >= 0 })
      }
    }
    items.sort((a: any, b: any) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0))
    return items
  },

  openPanelPreview() {
    const items = this.buildPanelItems()
    this.setData({ panelVisible: true, panelItems: items, panelOverCount: items.filter((i: any) => i.over).length })
  },

  closePanelPreview() { this.setData({ panelVisible: false }) },

  onPanelScene(e: any) { this.setData({ panelSceneIdx: Number(e.target.value) }) },

  togglePanelPin(e: any) {
    const name = e.currentTarget.dataset.name
    if (!name) return
    const pinned = this.data.panelPinned.slice()
    const i = pinned.indexOf(name)
    if (i >= 0) pinned.splice(i, 1)
    else pinned.push(name)
    this.setData({ panelPinned: pinned })
    const items = this.buildPanelItems()
    this.setData({ panelItems: items, panelOverCount: items.filter((x: any) => x.over).length })
  },

  async pushPanelToQQ() {
    if (this.data.panelPushing) return
    const items = this.data.panelItems || []
    if (!items.length) { this.showResult('无法下发', 'error', ['没有可下发的命令（命令库为空或全停用）']); return }
    if (items.length > QQ_PANEL_TOTAL_MAX) {
      this.showResult('超出平台上限', 'error', ['当前 ' + items.length + ' 条，超过 QQ 指令面板 ' + QQ_PANEL_TOTAL_MAX + ' 条上限，请停用部分命令后再下发'])
      return
    }
    const overCount = items.filter((i: any) => i.over).length
    if (overCount > 0) {
      const confirmed = typeof window.confirm === 'function'
        ? window.confirm('有 ' + overCount + ' 项名称超过 ' + QQ_PANEL_NAME_MAX + ' 字，在 QQ 指令面板会被截断显示。仍要下发吗？')
        : true
      if (!confirmed) return
    }
    const scene = QQ_PANEL_SCENES[this.data.panelSceneIdx] || QQ_PANEL_SCENES[0]
    const panels = items.map((i: any) => ({ name: i.name, desc: i.desc, type: 'command', onlyAdmin: false }))
    this.setData({ panelPushing: true })
    const res: any = await callAuto('panel/set', { scene: scene.key, items: panels, pinned: this.data.panelPinned }, '下发到 QQ...')
    this.setData({ panelPushing: false })
    if (res && res.ok) {
      this.setData({ panelVisible: false })
      this.showResult('已下发到 QQ 指令面板', 'success', ['场景：' + scene.name, '指令数：' + panels.length + ' 条', '用户在 QQ 重新打开对话窗口后可见'])
    } else {
      this.showResult('下发失败', 'error', [(res && res.message) || '未知错误'])
    }
  },

  // ── 命令库内容：模块/权限下拉 + Markdown 模板/预设 + 保存为命令 ──
  moduleIdx(m: string) {
    const opts = (this.data && this.data.moduleOptions) || CMD_MODULE_OPTIONS
    for (let i = 0; i < opts.length; i++) if (opts[i].value === m) return i
    return 0
  },

  // 语法模板：插入到编辑器末尾
  insertSyntax(e: any) {
    const idx = Number(e.currentTarget.dataset.idx)
    const tpl = SYNTAX_TEMPLATES[idx]
    if (!tpl) return
    this.setData({ mdContent: (this.data.mdContent || '') + '\n' + tpl.text + '\n' })
  },

  // 快捷预设：整段载入编辑器（仅替换 {date}）
  loadPreset(e: any) {
    const idx = Number(e.currentTarget.dataset.idx)
    const p = QUICK_PRESETS[idx]
    if (!p) return
    this.setData({ mdContent: p.content.replace('{date}', fmtDate()) })
  },

  onModule(e: any) {
    const opts = (this.data && this.data.moduleOptions) || CMD_MODULE_OPTIONS
    const v = opts[Number(e.target.value)].value
    this.setData({ 'form.module': v })
  },

  onLevel(e: any) {
    this.setData({ 'form.adminLevelIdx': Number(e.target.value) })
  },

  // 「保存为命令」：把当前 Markdown 内容存为命令库的一条新命令
  openSaveAs() {
    const md = (this.data.mdContent || '').trim()
    let defaultName = ''
    if (md) {
      const firstLine = md.split('\n').find(l => l.trim()) || ''
      defaultName = firstLine.replace(/^#+\s*/, '').replace(/[*_`~>\-[\]]/g, '').trim().slice(0, 12)
    }
    this.setData({ showSaveAs: true, saveAsForm: { name: defaultName, moduleIdx: 0, adminLevelIdx: 0 } })
  },
  closeSaveAs() { this.setData({ showSaveAs: false, saveAsSaving: false }) },
  onSaveAsName(e: any) { this.setData({ 'saveAsForm.name': e.target.value }) },
  onSaveAsModule(e: any) { this.setData({ 'saveAsForm.moduleIdx': Number(e.target.value) }) },
  onSaveAsLevel(e: any) { this.setData({ 'saveAsForm.adminLevelIdx': Number(e.target.value) }) },
  async confirmSaveAs() {
    if (this.data.saveAsSaving) return
    const f = this.data.saveAsForm || {}
    const name = String(f.name || '').trim()
    if (!name) { this.showResult('保存失败', 'error', ['命令名不能为空']); return }
    if (!String(this.data.mdContent || '').trim()) { this.showResult('保存失败', 'error', ['Markdown 内容为空，无法保存为命令']); return }
    const opts = (this.data && this.data.moduleOptions) || CMD_MODULE_OPTIONS
    const moduleOpt = opts[f.moduleIdx] || opts[0]
    this.setData({ saveAsSaving: true })
    const res: any = await callAuto('command/add', {
      name, module: moduleOpt.value, adminLevel: Number(f.adminLevelIdx || 0),
      reply: String(this.data.mdContent || ''), enabled: true, aliases: []
    }, '保存中...')
    this.setData({ saveAsSaving: false })
    if (res && res.ok) {
      this.setData({ showSaveAs: false, activeTab: 'commands' })
      this.loadCatalog()
      this.showResult('已保存到命令库', 'success', ['命令「/' + name + '」已保存到「' + moduleOpt.label + '」模块'])
    } else this.showResult('保存失败', 'error', [(res && res.message) || '未知错误'])
  },

  // ── 关键词 ──
  async loadKeywords() {
    const res: any = await call('keyword/list', {})
    if (res && res.ok) this.setData({ keywords: (res.data || []) as any[] })
  },
  onKwForm(e: any) {
    const k = e.target.dataset.field
    const v = e.target.type === 'checkbox' ? e.target.checked : e.target.value
    this.setData({ ['kwForm.' + k]: v })
  },
  async addKeyword() {
    const res: any = await callAuto('keyword/add', this.data.kwForm, '添加中...')
    if (res && res.ok) { this.setData({ kwForm: { pattern: '', reply: '', isRegex: false } }); this.loadKeywords() }
    else this.showResult('添加失败', 'error', [(res && res.message) || '未知错误'])
  },
  async deleteKeyword(e: any) {
    const res: any = await callAuto('keyword/delete', { id: e.currentTarget.dataset.id }, '删除中...')
    if (res && res.ok) this.loadKeywords()
  },

  // ── Markdown ──
  async loadTemplates() {
    const res: any = await call('md/template_list', {})
    if (res && res.ok) this.setData({ templates: (res.data && res.data.list) || [] })
  },
  async loadTargets() {
    const res: any = await call('md/targets', {})
    if (res && res.ok) this.setData({ mdTargets: (res.data && res.data.groups) || [] })
  },
  async loadSent() {
    const res: any = await call('md/sent_list', {})
    if (res && res.ok) this.setData({ sentList: (res.data && res.data.list) || [] })
  },
  onMdContent(e: any) { this.setData({ mdContent: e.target.value }) },
  onMdTarget(e: any) { this.setData({ mdTarget: e.target.value }) },
  pickTemplate(e: any) {
    // select 的选中值在 e.target.value；option 上没有 data-id，不能用 currentTarget.dataset.id
    const t = this.data.templates.find((x: any) => x.id === e.target.value)
    if (t) this.setData({ mdContent: t.content })
  },
  async deleteTemplate(e: any) {
    const res: any = await callAuto('md/template_delete', { id: e.currentTarget.dataset.id }, '删除中...')
    if (res && res.ok) this.loadTemplates()
  },
  async sendMd() {
    if (!this.data.mdContent.trim()) { this.showResult('发送失败', 'error', ['Markdown 内容不能为空']); return }
    const res: any = await callAuto('md/send', { content: this.data.mdContent, targetId: this.data.mdTarget }, '发送中...')
    if (res && res.ok) {
      this.showResult(res.data.sent ? '已发送' : '已保存草稿', res.data.sent ? 'success' : 'info', [res.data.reason || res.message])
      this.loadSent()
    } else this.showResult('发送失败', 'error', [(res && res.message) || '未知错误'])
  },

  render(ctx: any) {
    const d = ctx.data
    // 九宫格下钻：当前聚焦按钮（用于明细提示条）；不参与筛选，只做展示
    const focusMod = d.gridFocusId ? (d.view || []).find((m: any) => String(m.id) === String(d.gridFocusId)) : null
    return (
      <div className="page-commands">
        <h2>命令库</h2>
        <div className="hint">{d.modules.length} 个一级口令节点 · 共 {d.total} 条命令 · 自定义 {d.customTotal} 条 · 菜单视图按 QQ 菜单逐级排列（一级九宫格 → 点击进二级按钮网格），系统命令固定排在后面 · 内置口令/回复由本地种子兜底，已登录时以云端为准</div>

        <div className="tabs">
          {TABS.map(t => (
            <button key={t.key} className={'tab' + (d.activeTab === t.key ? ' active' : '')} data-key={t.key} onClick={ctx.switchTab}>{t.name}</button>
          ))}
        </div>

        {d.resultVisible && (
          <div className="card">
            <div className="btn-row">
              <b className={d.resultType === 'error' ? 'err' : (d.resultType === 'success' ? 'ok' : '')}>{d.resultTitle}</b>
              <button className="link" onClick={() => ctx.setData({ resultVisible: false })}>关闭</button>
            </div>
            {d.resultLines.map((l: string, i: number) => <div key={i} className="meta">{l}</div>)}
          </div>
        )}

        {/* ── 命令库 Tab ── */}
        {d.activeTab === 'commands' && (
          <>
            <div className="card">
              <div className="btn-row">
                <input className="input" placeholder="搜索口令 / 别名 / 描述 / 层级路径" value={d.search} onChange={ctx.onSearch} />
                <div className="view-switch">
                  <button className={'btn ghost' + (d.viewMode === 'menu' ? ' active' : '')} data-mode="menu" onClick={ctx.switchView}>菜单视图</button>
                  <button className={'btn ghost' + (d.viewMode === 'list' ? ' active' : '')} data-mode="list" onClick={ctx.switchView}>完整列表</button>
                </div>
                {d.viewMode === 'menu' && (
                  <div className="view-switch col-switch">
                    <span className="meta">列数（当前页）</span>
                    <button className={'btn ghost' + (ctx.menuCols() === 3 ? ' active' : '')} data-cols="3" onClick={ctx.switchCols}>三列</button>
                    <button className={'btn ghost' + (ctx.menuCols() === 2 ? ' active' : '')} data-cols="2" onClick={ctx.switchCols}>两列</button>
                    <button className={'btn ghost' + (ctx.menuCols() === 1 ? ' active' : '')} data-cols="1" onClick={ctx.switchCols}>单列</button>
                  </div>
                )}
                <button className="btn" onClick={() => ctx.openEditor()}>新增命令</button>
                <button className="btn ghost" onClick={ctx.loadCatalog}>刷新</button>
                <button className="btn ghost" onClick={ctx.saveDefault} title="把当前这套命令库配置存为「我的默认」；之后点「恢复默认」会优先恢复到它">设置默认</button>
                <button className="btn ghost" onClick={ctx.resetBuiltin}>恢复默认</button>
                <button className="btn ghost" onClick={ctx.openPanelPreview}>指令面板</button>
                {d.viewMode === 'list' && d.listLayout !== 'grid' && <button className="btn ghost" onClick={ctx.expandAll}>展开全部</button>}
                {d.viewMode === 'list' && d.listLayout !== 'grid' && <button className="btn ghost" onClick={ctx.collapseAll}>收起全部</button>}
                {d.viewMode === 'list' && (
                  <button className="btn ghost" onClick={ctx.toggleListLayout} title="完整列表可在「逐模块卡片」与「模块九宫格」之间切换">
                    {d.listLayout === 'grid' ? '列表显示' : '九宫格显示'}
                  </button>
                )}
              </div>
              {d.viewMode === 'list' && (
              <div className="btn-row lv-filter">
                <span className="meta">只看层级：</span>
                {LEVEL_FILTERS.map((x: any) => (
                  <button key={x.v} className={'btn ghost lv-chip' + (Number(d.levelFilter || 0) === x.v ? ' active' : '')}
                    data-level={x.v} onClick={ctx.onLevelFilter}>{x.n}</button>
                ))}
                <span className="meta">· 口令按 L1 → L2 → L3 → L4 逐级往下排列，可单独筛出一层编辑</span>
              </div>
              )}
            </div>

            {d.showEditor && (
              <div className="modal-mask" onClick={ctx.closeEditor}>
                <div className="modal" onClick={(e: any) => e.stopPropagation()}>
                <b>{d.editorTitle}</b>
                <div className="grid">
                  <div className="field"><label>命令名</label><input className="input" data-field="name" value={d.form.name} onChange={ctx.onForm} /></div>
                  <div className="field"><label>别名（逗号分隔）</label><input className="input" data-field="aliases" value={d.form.aliases} onChange={ctx.onForm} /></div>
                  <div className="field"><label>模块</label>
                    <select value={ctx.moduleIdx(d.form.module)} onChange={ctx.onModule}>
                      {d.moduleOptions.map((m: any, i: number) => <option key={m.value} value={i}>{m.label}</option>)}
                    </select>
                  </div>
                  <div className="field"><label>权限</label>
                    <select value={d.form.adminLevelIdx || 0} onChange={ctx.onLevel}>
                      {d.adminLevels.map((lv: string, i: number) => <option key={i} value={i}>{lv}</option>)}
                    </select>
                  </div>
                  <div className="field"><label>用法</label><input className="input" data-field="usage" value={d.form.usage} onChange={ctx.onForm} /></div>
                </div>
                <div className="field"><label>描述</label><input className="input" data-field="description" value={d.form.description} onChange={ctx.onForm} /></div>
                <div className="field"><label>回复内容</label><textarea data-field="reply" value={d.form.reply} onChange={ctx.onForm} /></div>
                {d.editorInheritedFrom && <div className="hint">本条按钮的回复内容继承自「{d.editorInheritedFrom}」；如修改并保存，将作为该口令的独立回复（按钮键盘不随继承，可在下方单独编辑）。</div>}

                <div className="kb-editor">
                  <div className="btn-row">
                    <b>按钮键盘（可选）</b>
                    <span className="meta">每行最多 3 个 · 最多 5 行 · 随命令回复一起下发到 QQ</span>
                    <button className="btn ghost" onClick={ctx.fillKeyboardFromMenu} title="读取菜单视图当前节点的子按钮，自动生成填入下方键盘（真源=菜单层级）">从菜单生成</button>
                    <button className="btn ghost" onClick={ctx.previewKeyboard}>校验键盘</button>
                  </div>
                  {d.editorNotice && (
                    <div className={'kb-notice ' + (d.editorNotice.type === 'error' ? 'err' : (d.editorNotice.type === 'success' ? 'ok' : ''))}>
                      <div className="btn-row">
                        <b>{d.editorNotice.title}</b>
                        <button className="link" onClick={() => ctx.setData({ editorNotice: null })}>关闭</button>
                      </div>
                      {d.editorNotice.lines.map((l: string, i: number) => <div key={i} className="meta">{l}</div>)}
                    </div>
                  )}
                  {d.kbRows.map((row: any, ri: number) => (
                    <div key={row._id || ri} className="kb-row">
                      {row.buttons.map((b: any, bi: number) => (
                        <div key={b._id || bi} className={'kb-cell ' + (BTN_TYPE_COLOR_CLASS[b.typeIdx] || '')}>
                          <div className="kb-cell-head">
                            <input className="input sm" placeholder="按钮文字" value={b.label} data-ri={ri} data-bi={bi} onChange={ctx.onBtnLabel} />
                            <button className="link danger" data-ri={ri} data-bi={bi} onClick={ctx.removeButton}>清空</button>
                          </div>
                          <input className="input sm" placeholder={BTN_DATA_PLACEHOLDERS[b.typeIdx] || '内容'} value={b.data} data-ri={ri} data-bi={bi} onChange={ctx.onBtnData} />
                          <div className="kb-cell-row">
                            <select value={b.typeIdx} data-ri={ri} data-bi={bi} onChange={ctx.onBtnType}>
                              {(d.btnsType || BTN_TYPES).map((t: string, i: number) => <option key={i} value={i}>{t}</option>)}
                            </select>
                            <select value={b.perm} data-ri={ri} data-bi={bi} onChange={ctx.onBtnPerm}>
                              {(d.btnsPerm || BTN_PERMS).map((p: string, i: number) => <option key={i} value={i}>{p}</option>)}
                            </select>
                            <select value={b.style} data-ri={ri} data-bi={bi} onChange={ctx.onBtnStyle}>
                              {(d.btnsStyle || BTN_STYLES).map((s: string, i: number) => <option key={i} value={i}>{s}</option>)}
                            </select>
                          </div>
                          <label className="check sm"><input type="checkbox" checked={b.enter !== false} data-ri={ri} data-bi={bi} onChange={ctx.onBtnEnter} /> 点击发送</label>
                        </div>
                      ))}
                      <button className="link danger" data-idx={ri} onClick={ctx.removeKbRow}>删除此行</button>
                    </div>
                  ))}
                  <button className="btn ghost" onClick={ctx.addKbRow}>+ 添加一行按钮</button>
                </div>

                <label className="check"><input type="checkbox" data-field="enabled" checked={d.form.enabled} onChange={ctx.onForm} /> 启用</label>
                <div className="btn-row">
                  <button className="btn" onClick={ctx.saveCmd}>保存</button>
                  <button className="link" onClick={ctx.closeEditor}>取消</button>
                </div>
              </div>
            </div>
          )}

          {/* ── 一级模块（一级口令）编辑器 ── */}
          {d.showModEditor && (
            <div className="modal-mask" onClick={ctx.closeModEditor}>
              <div className="modal" onClick={(e: any) => e.stopPropagation()}>
                <b>{d.modEditorTitle}</b>
                <div className="grid">
                  <div className="field"><label>名称</label><input className="input" data-field="name" value={d.modForm.name} onChange={ctx.onModForm} placeholder="如：我的工具" /></div>
                  <div className="field"><label>命令名（点击后发送）</label><input className="input" data-field="cmdName" value={d.modForm.cmdName} onChange={ctx.onModForm} placeholder="留空＝用默认口令" /></div>
                  <div className="field"><label>图标 Emoji</label><input className="input" data-field="icon" value={d.modForm.icon} onChange={ctx.onModForm} placeholder="📁" /></div>
                  <div className="field"><label>描述</label><input className="input" data-field="desc" value={d.modForm.desc} onChange={ctx.onModForm} placeholder="一句话说明" /></div>
                </div>
                <div className="hint">命令名＝别人点这个一级按钮时，QQ 实际发出的口令。改这里不会改变功能，只改触发口令；留空则沿用默认口令。</div>
                <label className="check"><input type="checkbox" data-field="enabled" checked={d.modForm.enabled} onChange={ctx.onModForm} /> 启用（显示在一级菜单）</label>
                <div className="btn-row">
                  <button className="btn" onClick={ctx.saveMod}>保存</button>
                  <button className="link" onClick={ctx.closeModEditor}>取消</button>
                </div>
              </div>
            </div>
          )}

            {/* ── 菜单视图：逐级跳转（一级页面 → 点击进二级页面 → 三级页面 …）── */}
            {d.viewMode === 'menu' && (() => {
              const v = buildMenuView(d.modules, d.search, d.treeExpanded, d.bankedKeys)
              const dr = drillNodes(v.nodes, d.navPath)
              const atRoot = dr.atRoot
              // 选中身份优先用 pathKey（全树唯一）：历史版本按 id 找，遇到同名/重复 id 会
              // 定位到另一层的节点，导致进入下一级后操作条指向错误卡片。
              // 兼容旧状态：selectedPathKey 为空时仍按 selectedId 回退。
              const selNode = d.selectedPathKey
                ? findMenuNodeByPathKey(v.nodes, d.selectedPathKey)
                : (d.selectedId ? findMenuNode(v.nodes, d.selectedId) : null)
              return (
                <>
                  <div className="card menu-crumbs">
                    <b>命令库菜单</b>
                    <div className="crumbs">
                      {dr.crumbs.map((c: any, i: number) => (
                        <React.Fragment key={i}>
                          {i > 0 && <span className="crumb-sep">›</span>}
                          <button className={'link crumb' + (i === dr.crumbs.length - 1 ? ' active' : '')}
                            data-len={c.len} onClick={ctx.goNav}>{c.label}</button>
                        </React.Fragment>
                      ))}
                    </div>
                    <span className="meta">本页只管层级：卡片仅显示图标与名称，点卡片逐级进入下一级；拖卡片主体到另一张卡片上即成其子按钮（含一级口令下挂）；拖卡片右上角 ⇅ 把手到同一层兄弟卡片 = 调整位置，完整列表顺序自动同步；同级也可用 ↑↓；移出目录 / 改名称在选中条；回复内容与键盘按钮到「完整列表」页编辑，此处显示的名称 / 启停以完整列表为准；模板库在页面底部可拖回</span>
                    {!atRoot && <button className="btn ghost" onClick={ctx.goUp}>⬅ 返回上一级</button>}
                    <button className="btn" onClick={ctx.openModEditorAdd}>＋ 新增一级口令</button>
                    <button className="btn" onClick={ctx.syncLayoutToBot}
                      title="把当前层级的列数、子按钮布局同步到机器人菜单按钮；回复内容仍在完整列表编辑，不会被覆盖">确认布局并同步到机器人</button>
                  </div>

                  {selNode && (
                    <div className="card menu-toolbar">
                      <span className="toolbar-label">已选中：<b>{selNode.label}</b>{selNode.kind === 'module' ? ' · 一级口令' : (selNode.builtin ? ' · 内置' : ' · 自定义')}</span>
                      {/* 层级组织（排序 / 增删子节点 / 移出目录 / 删除）+ 一级口令自身属性
                          （名称 / 触发口令 cmdName / 图标）。回复内容与键盘按钮仍统一到「完整列表」，
                          避免两处配置口径打架。此前编辑器模态框只有新增入口、编辑入口被删 ⇒
                          用户改了名字和图标后没法改口令（QQ 按钮发出的指令）。 */}
                      <span className="meta">改名称 / 口令 / 图标点「✎ 改口令/图标」；改文案 / 回复 / 按钮请到「完整列表」</span>
                      <div className="btn-row toolbar-ops">
                        {selNode.kind === 'module' ? (
                          <>
                            <button className="btn" data-id={selNode.moduleId} onClick={ctx.openModEditor} title="修改这个一级口令的名称、触发口令（点击按钮实际发出的指令）与图标">✎ 改口令/图标</button>
                            <button className="btn ghost" data-id={selNode.id} data-dir="up" onClick={ctx.reorderModule}>↑ 上移</button>
                            <button className="btn ghost" data-id={selNode.id} data-dir="down" onClick={ctx.reorderModule}>↓ 下移</button>
                            <span className="l1-sep" />
                            <button className="link danger" data-id={selNode.id} data-name={selNode.label} onClick={ctx.deleteMod}>删除</button>
                            <button className="btn ghost" data-parent={selNode.label} data-module={selNode.id} onClick={ctx.addChildTile}>＋ 子按钮</button>
                          </>
                        ) : (
                          <>
                            <button className="btn ghost" data-module={selNode.moduleId} data-id={selNode.id} data-groupkey={selNode.groupKey} data-grouproot={selNode.groupRoot ? '1' : ''} data-kbsource={selNode.kbSourceId || ''} data-kbdata={selNode.kbData || ''} data-dir="up" onClick={ctx.moveTreeNode}>↑ 上移</button>
                            <button className="btn ghost" data-module={selNode.moduleId} data-id={selNode.id} data-groupkey={selNode.groupKey} data-grouproot={selNode.groupRoot ? '1' : ''} data-kbsource={selNode.kbSourceId || ''} data-kbdata={selNode.kbData || ''} data-dir="down" onClick={ctx.moveTreeNode}>↓ 下移</button>
                            <span className="l1-sep" />
                            <button className="link danger" data-id={selNode.id} onClick={ctx.deleteTile}>删除</button>
                            <button className="btn ghost" data-parent={selNode.parent} data-module={selNode.moduleId} onClick={ctx.addChildTile}>＋ 子按钮</button>
                          </>
                        )}
                        <span className="l1-sep" />
                        {selNode.kind === 'module' && selNode.parent && <button className="btn ghost" data-id={selNode.moduleId} onClick={ctx.unNestModule}>移出目录</button>}
                        <button className="btn ghost" onClick={ctx.saveAsTemplate} title="把当前选中的功能存为一级模板，可在页面最下方的模板库随时拖回">存为一级模板</button>
                        <button className="link ghost" onClick={ctx.clearSelect} title="取消选中">取消选中</button>
                      </div>
                    </div>
                  )}

                  <div className="card" onDragOver={ctx.bankDragOver} onDrop={ctx.dropOnActive}>
                    {dr.levelNodes.length === 0 && <div className="card empty">该层级下没有按钮，点下方「＋ 增加按钮」新建</div>}
                    {ctx.renderMenuCards(dr.levelNodes, {
                      atRoot: !!atRoot,
                      moduleId: String((dr.levelNodes[0] && dr.levelNodes[0].moduleId) || ''),
                      parentKey: String((dr.levelNodes[0] && dr.levelNodes[0].groupKey) || '')
                    })}
                  </div>

                  {atRoot && v.sysCmds.length > 0 && (
                    <div className="card sys-block">
                      <div className="btn-row">
                        <button className="link" onClick={ctx.toggleSysOpen}>{d.sysOpen ? '▾' : '▸'} 系统命令（{v.sysCmds.length} 条）</button>
                        <span className="meta">可直接发送的文字口令，不是菜单按钮；固定排在按钮之后</span>
                      </div>
                      {d.sysOpen && (
                        <div className="sys-list">
                          {v.sysCmds.map((t: any, i: number) => (
                            <div key={t.id || i} className="sys-item">
                              <code>{t.name}</code>
                              <span className="meta">{t.description || '—'}</span>
                              <button className="link danger" data-id={t.id} onClick={ctx.deleteTile}>删除</button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* 一级模板库：只在一级按钮页面显示。任意功能可存为模板，拖到上方九宫格即成为一级按钮；
                      把上方一级按钮拖到这里即完成「替换」，旧按钮以模板形式留在库里可随时换回。 */}
                  {atRoot && (
                    <div className="card template-bank" onDragOver={ctx.bankDragOver} onDrop={ctx.dropOnBank}>
                      <b>一级模板库</b>
                      <span className="meta">选中上方任意按钮 / 一级口令点「存为一级模板」可加入；把模板卡拖到上方九宫格即成为一级按钮；把上方一级按钮拖进此区域即完成「替换」，旧按钮以模板形式留在此处可随时换回</span>
                      {(d.moduleTemplates.builtinDisabled.length === 0 && d.moduleTemplates.userTemplates.length === 0) && (
                        <div className="empty">暂无模板：选中上方按钮 / 一级口令，点操作条的「存为一级模板」即可加入</div>
                      )}
                      {(d.moduleTemplates.builtinDisabled.length > 0 || d.moduleTemplates.userTemplates.length > 0) && (
                        <div className={'l1-grid menu-level cols-' + ctx.menuCols()}>
                          {d.moduleTemplates.builtinDisabled.map((t: any) => (
                            <div key={'bd_' + t.id} className="l1-tile bank-tile" draggable={true}
                              data-zone="bank" data-tplid={t.id} data-kind="builtin"
                              onDragStart={ctx.bankDragStart} onClick={(e: any) => ctx.activateTemplate(t.id)}>
                              <span className="l1-icon">{t.icon}</span>
                              <b className="l1-name">{t.name}</b>
                              <span className="meta">已停用内置 · 拖回上方启用</span>
                            </div>
                          ))}
                          {d.moduleTemplates.userTemplates.map((t: any) => (
                            <div key={'ut_' + t.id} className="l1-tile bank-tile" draggable={true}
                              data-zone="bank" data-tplid={t.id} data-kind="user"
                              onDragStart={ctx.bankDragStart} onClick={(e: any) => ctx.activateTemplate(t.id)}>
                              <span className="l1-icon">{t.icon}</span>
                              <b className="l1-name">{t.name}</b>
                              <span className="meta">{t.sourceType === 'custom-command' ? '命令转模板 · 拖回上方启用' : '模板 · 拖回上方启用'}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* ── 二~四级按钮模板库（节点银行）：放在各自的按钮页面，不混在一级页面 ──
                      dr.depth=1 是二级按钮页 → 只显示 level=2 的入库按钮；2→3；3→4；更深封顶 4。 */}
                  {!atRoot && (() => {
                    const bankLevel = bankLevelOfDepth(dr.depth)
                    if (!bankLevel) return null
                    const levelName = bankLevel === 4 ? '四级' : bankLevel === 3 ? '三级' : '二级'
                    // 按当前一级模块 + 层级双重过滤：只显示本模块 {levelName} 入库按钮，
                    // 不混入其他模块；切换选中菜单（navPath 变化）时 render 重算自动同步刷新。
                    const activeModuleId = activeModuleIdOf(d.navPath)
                    const bankItems = bankItemsOfLevel(d.nodeBank, bankLevel, activeModuleId)
                    return (
                      <div className="card template-bank" onDragOver={ctx.nodeBankDragOver} onDrop={ctx.dropOnNodeBank}>
                        <b>{levelName}按钮模板库</b>
                        <span className="meta">把上方{levelName}按钮拖进此区域即收入模板库（QQ 键盘同步移除）；库内按钮为单向存放，不支持拖回菜单替换，点击库中卡片即可恢复到原父级原位。此页只显示当前模块内{levelName}的入库按钮，不混入其他模块</span>
                        {bankItems.length === 0 && (
                          <div className="empty">暂无入库按钮：把上方{levelName}任意按钮拖进此区域即可加入</div>
                        )}
                        {bankItems.length > 0 && (
                          <div className={'l1-grid menu-level cols-' + ctx.menuCols()}>
                            {bankItems.map((b: any) => (
                              <div key={b.bankId} className="l1-tile bank-tile" draggable={false}
                                data-bankid={b.bankId} data-level={b.level}
                                onDragStart={ctx.nodeBankDragStart}
                                onClick={(e: any) => ctx.activateNode(b.bankId)}
                                title={'点击=恢复到原父级' + (b.parentKey ? '「' + b.parentKey + '」下' : '') + '；单向存放，不可拖回菜单'}>
                                <span className="l1-icon">{b.icon || (b.kind === 'moduleChild' ? (b.moduleIcon || '🧩') : '🔘')}</span>
                                <b className="l1-name">{b.displayLabel || (b.kind === 'moduleChild' ? (b.moduleName || b.label) : (b.label || b.name))}</b>
                                <span className="meta">{b.kind === 'moduleChild' ? '模块子按钮 · 点击恢复' : '已收入模板库 · 点击恢复（不可拖回菜单）'}</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )
                  })()}
                </>
              )
            })()}

            {/* ── 完整列表视图：全层级编辑能力保留 ── */}
            {d.viewMode === 'list' && (<>
            {d.view.length === 0 && <div className="card empty">没有匹配的命令</div>}
            {/* 九宫格常驻：一级按钮总览，点磁贴原地“下钻”——九宫格不消失，下方明细只列当前按钮的命令 */}
            {d.listLayout === 'grid' && d.view.length > 0 && (
              <div className="card">
                <div className="mod-grid">
                  {d.view.map((m: any) => (
                    <div key={m.id}
                      className={'mod-tile' + (m.enabled === false ? ' disabled' : '') + (m.kind === 'menu' || m.userModule ? ' node-l1' : '') + (String(d.gridFocusId) === String(m.id) ? ' focused' : '')}
                      data-id={m.id} onClick={ctx.openModuleFromGrid}
                      title={(m.desc || '（无描述）') + ' · 点击下钻：下方只显示该按钮的下级命令，其他同级/无关命令隐藏'}>
                      <b className="mod-tile-name">{modDisplayName(m)}</b>
                      <span className="mod-tile-meta">{m.moduleTotal || m.commands.length} 条</span>
                      {m.lvStats && <span className="mod-tile-lv">{lvSummaryOf(m.lvStats)}</span>}
                    </div>
                  ))}
                </div>
                {d.gridFocusId && (
                  <div className="grid-drill-bar">
                    <span className="meta">正在查看 <b>{focusMod ? modDisplayName(focusMod) : d.gridFocusId}</b> 的下级命令 · 其他同级 / 无关命令已隐藏</span>
                    <button className="link" onClick={ctx.clearGridFocus}>显示全部按钮</button>
                  </div>
                )}
              </div>
            )}
            {/* 明细区：grid 有聚焦时由 gridDrillRows 只取当前按钮，rows 模式取全部 */}
            {gridDrillRows(d.view, d.listLayout, d.gridFocusId).map((m: any) => (
              <div key={m.id} className="card mod-card">
                <div className="mod-head">
                  <b onClick={(e: any) => ctx.toggleExpand(e)} data-id={m.id} className="link mod-toggle">{d.expanded[m.id] ? '▾' : '▸'} {modDisplayName(m)}</b>
                  {(m.kind === 'menu' || m.userModule) && <span className="kind-badge">一级节点</span>}
                  <span className="meta">{m.moduleTotal || m.commands.length} 条 · {m.desc || ''}
                    {m.lvStats && <span className="lv-stats">L1 {m.lvStats[1]} · L2 {m.lvStats[2]} · L3 {m.lvStats[3]} · L4 {m.lvStats[4]}</span>}
                  </span>
                </div>
                <div className="mod-actions">
                  <button className="link" data-id={m.id} onClick={ctx.openModEditor} title="修改一级口令的名称、触发口令（点击按钮实际发出的指令）与图标">✎ 改口令/图标</button>
                  <button className={'badge ' + (d.moduleEnabled[m.id] === false ? 'bad' : '')}
                    data-id={m.id} data-enabled={String(d.moduleEnabled[m.id] !== false)} onClick={ctx.toggleModule}>
                    {d.moduleEnabled[m.id] === false ? '已停用' : '已启用'}
                  </button>
                  <button className="link" data-module={m.id} onClick={ctx.openEditorInModule}>＋ 新增到此模块</button>
                  <button className="link" data-id={m.id} data-dir="up" onClick={ctx.reorderModule}>↑ 上移</button>
                  <button className="link" data-id={m.id} data-dir="down" onClick={ctx.reorderModule}>↓ 下移</button>
                </div>
                {d.expanded[m.id] && m.commands.length === 0 && (
                  <div className="empty">
                    {Number(d.levelFilter || 0) > 0 && (m.moduleTotal || 0) > 0
                      ? <>该一级节点下共有 <b>{m.moduleTotal}</b> 条命令，当前「只看 L{d.levelFilter}」把 L2~L4 全过滤了——不是没保存。点上方「全部」即可看到（含刚保存的命令）。</>
                      : <>该一级节点下暂无命令。点「＋ 新增到此模块」新建；保存后会自动切回「全部层级」显示。</>}
                  </div>
                )}
                {d.expanded[m.id] && m.commands.map((c: any, i: number) => (
                  <div key={c.id || i} className={'list-item cmd-row' + (c.level ? ' lv-' + c.level : '')}>
                    <div className="btn-row">
                      {c.level > 0 && <span className={'lv-badge lv-' + c.level} title="按钮层级">L{c.level}</span>}
                      {c.level > 1 && <span className="tree-line" aria-hidden="true">↳</span>}
                      <b>{c.name}</b>
                      {c.label && <span className="cmd-label">{c.label}</span>}
                      <span className="badge">{c.builtin ? '内置' : '自定义'}</span>
                      <span className={'badge ' + (c.enabled === false ? 'bad' : '')}>{c.enabled === false ? '停用' : '启用'}</span>
                      {c.reply && <span className="meta">回复 {String(c.reply).length} 字</span>}
                      {c.kbStat && c.kbStat.buttons > 0 && <span className="badge">键盘 {c.kbStat.buttons} 钮 / {c.kbStat.rows} 行</span>}
                      {c.inheritedFrom && <span className="badge">继承「{c.inheritedFrom}」</span>}
                    </div>
                    {c.path && <div className="cmd-path">层级：{c.path}{c.parent ? ' · 上级：' + c.parent : ''}</div>}
                    <div className="meta">{c.description || '（无描述）'} · {c.usage || '--'}</div>
                    {c.alsoLabels && c.alsoLabels.length > 0 && <div className="meta">同口令按钮：{c.alsoLabels.join('、')}</div>}
                    {c.reply && (c.inheritedFrom
                      ? <div className="cmd-reply">📄 继承「{c.inheritedFrom}」的 {String(c.reply).length} 字回复与 {c.kbStat ? c.kbStat.buttons : 0} 个按钮，点「编辑」查看完整内容</div>
                      : <div className="cmd-reply">回复：{c.reply}</div>)}
                    <div className="sub-actions">
                      <button className="link" data-module={m.id} data-id={c.id || ''} data-name={c.name} data-enabled={String(c.enabled !== false)} onClick={ctx.toggleCmd}>切换开关</button>
                      <button className="link" data-name={c.name} onClick={ctx.runCmd}>执行</button>
                      {c.id && <button className="link" data-id={c.id} onClick={ctx.openEditor}>编辑</button>}
                      {!c.builtin && c.id && <button className="link danger" data-id={c.id} onClick={ctx.deleteCmd}>删除</button>}
                      <span className="sep" />
                      <button className="link" data-module={m.id} data-id={c.id} data-dir="up" onClick={ctx.reorderCmd} title="上移">↑</button>
                      <button className="link" data-module={m.id} data-id={c.id} data-dir="down" onClick={ctx.reorderCmd} title="下移">↓</button>
                    </div>
                  </div>
                ))}
              </div>
            ))}
            </>)}
          </>
        )}

        {/* ── 关键词 Tab ── */}
        {d.activeTab === 'keywords' && (
          <>
            <div className="card">
              <b>新增关键词自动回复</b>
              <div className="grid">
                <div className="field"><label>关键词 / 正则</label><input className="input" data-field="pattern" value={d.kwForm.pattern} onChange={ctx.onKwForm} /></div>
                <div className="field"><label>回复内容</label><input className="input" data-field="reply" value={d.kwForm.reply} onChange={ctx.onKwForm} /></div>
              </div>
              <label className="check"><input type="checkbox" data-field="isRegex" checked={d.kwForm.isRegex} onChange={ctx.onKwForm} /> 使用正则</label>
              <button className="btn" onClick={ctx.addKeyword}>添加规则</button>
            </div>
            <div className="card">
              <b>已有规则（{d.keywords.length}）</b>
              {d.keywords.length === 0 && <div className="empty">暂无规则</div>}
              {d.keywords.map((k: any) => (
                <div key={k.id} className="list-item">
                  <div className="btn-row"><b>{k.pattern}</b><span className="badge">{k.isRegex ? '正则' : '精确'}</span><span className={'badge ' + (k.enabled === false ? 'bad' : '')}>{k.enabled === false ? '停用' : '启用'}</span></div>
                  <div className="meta">→ {k.reply}</div>
                  <div className="sub-actions"><button className="link danger" data-id={k.id} onClick={ctx.deleteKeyword}>删除</button></div>
                </div>
              ))}
            </div>
          </>
        )}

        {/* ── Markdown Tab ── */}
        {d.activeTab === 'md' && (
          <>
            <div className="card">
              <b>语法模板 / 快捷预设</b>
              <div className="chips">
                {SYNTAX_TEMPLATES.map((t: any, i: number) => (
                  <button key={i} className="chip" data-idx={i} onClick={ctx.insertSyntax}>{t.name}</button>
                ))}
              </div>
              <div className="presets">
                {QUICK_PRESETS.map((p: any, i: number) => (
                  <div key={i} className="preset-card" data-idx={i} onClick={ctx.loadPreset}>
                    <b>{p.name}</b>
                    <div className="meta">{p.content.replace(/\n/g, ' ').slice(0, 36)}…</div>
                  </div>
                ))}
              </div>
              <div className="hint">点击语法模板插入到编辑器末尾；点击快捷预设整段载入。</div>
            </div>

            <div className="card">
              <b>Markdown 下发</b>
              <div className="field">
                <label>套用模板</label>
                <select value="" onChange={ctx.pickTemplate}>
                  <option value="">（选择模板）</option>
                  {d.templates.map((t: any) => <option key={t.id} value={t.id}>{t.name || t.slot} · {t.slot}</option>)}
                </select>
              </div>
              <textarea value={d.mdContent} onChange={ctx.onMdContent} placeholder="## 标题&#10;支持 **加粗**、> 引用" />
              <div className="field">
                <label>投递目标（可选）</label>
                <select value={d.mdTarget} onChange={ctx.onMdTarget}>
                  <option value="">（仅保存草稿）</option>
                  {d.mdTargets.map((t: any) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </div>
              <button className="btn" onClick={ctx.sendMd}>发送 / 保存</button>
              <button className="btn ghost" onClick={ctx.openSaveAs}>保存为命令</button>
              <div className="hint">QQ 凭据未配置时只保存草稿并如实提示，不会返回「已发送」。「保存为命令」把当前 Markdown 内容存进命令库，后续可在「命令库」Tab 管理与触发。</div>
            </div>

            {d.showSaveAs && (
              <div className="card">
                <b>保存为命令库命令</b>
                <div className="field"><label>命令名</label><input className="input" value={d.saveAsForm.name} onChange={ctx.onSaveAsName} placeholder="不含斜杠" /></div>
                <div className="field"><label>模块</label>
                  <select value={d.saveAsForm.moduleIdx} onChange={ctx.onSaveAsModule}>
                    {d.moduleOptions.map((m: any, i: number) => <option key={m.value} value={i}>{m.label}</option>)}
                  </select>
                </div>
                <div className="field"><label>权限</label>
                  <select value={d.saveAsForm.adminLevelIdx} onChange={ctx.onSaveAsLevel}>
                    {d.adminLevels.map((lv: string, i: number) => <option key={i} value={i}>{lv}</option>)}
                  </select>
                </div>
                <div className="hint">将把当前 Markdown 内容作为该命令的回复内容保存（仅当前账号 + 当前机器人可见）。</div>
                <div className="btn-row">
                  <button className="btn" disabled={d.saveAsSaving} onClick={ctx.confirmSaveAs}>保存到命令库</button>
                  <button className="link" onClick={ctx.closeSaveAs}>取消</button>
                </div>
              </div>
            )}
            <div className="card">
              <b>已保存模板</b>
              {d.templates.length === 0 && <div className="empty">暂无模板</div>}
              {d.templates.map((t: any) => (
                <div key={t.id} className="list-item">
                  <div className="btn-row"><b>{t.name || t.slot}</b><span className="badge">{t.slot}</span></div>
                  <div className="meta">{t.content}</div>
                  <div className="sub-actions"><button className="link danger" data-id={t.id} onClick={ctx.deleteTemplate}>删除</button></div>
                </div>
              ))}
            </div>
            <div className="card">
              <b>下发记录</b>
              {d.sentList.length === 0 && <div className="empty">暂无记录</div>}
              {d.sentList.map((s: any) => <div key={s.id} className="list-item"><span className={'badge ' + (s.sent ? '' : 'bad')}>{s.sent ? '已下发' : '草稿'}</span> <span className="meta">{s.target || '无目标'}</span><div>{s.content}</div></div>)}
            </div>
          </>
        )}

        {d.panelVisible && (
          <div className="modal-mask" onClick={ctx.closePanelPreview}>
            <div className="modal" onClick={(e: any) => e.stopPropagation()}>
              <div className="btn-row">
                <b>指令面板预览（下发到 QQ）</b>
                <button className="link" onClick={ctx.closePanelPreview}>关闭</button>
              </div>
              <div className="field">
                <label>下发场景</label>
                <select value={d.panelSceneIdx} onChange={ctx.onPanelScene}>
                  {d.qqPanelScenes.map((s: any, i: number) => <option key={s.key} value={i}>{s.name}</option>)}
                </select>
              </div>
              <div className="meta">
                共 {d.panelItems.length} 条指令 · 上限 {d.qqPanelTotalMax} 条 · 名称 ≤{d.qqPanelNameMax} 字
                {d.panelOverCount > 0 && <span className="warn"> · ⚠️ 有 {d.panelOverCount} 项超长将被截断</span>}
              </div>
              <div className="panel-list">
                {d.panelItems.length === 0 && <div className="empty">没有可下发的命令（命令库为空或全停用）</div>}
                {d.panelItems.map((it: any) => (
                  <div key={it.name} className={'panel-item' + (it.over ? ' over' : '') + (it.pinned ? ' pinned' : '')}>
                    <div className="btn-row">
                      <b>{it.name}</b>
                      {it.pinned && <span className="badge">常用</span>}
                      {it.over && <span className="badge bad">超长</span>}
                    </div>
                    <div className="meta">{it.desc || '（无描述）'}</div>
                    <button className="link" data-name={it.name} onClick={ctx.togglePanelPin}>{it.pinned ? '取消常用' : '置为常用'}</button>
                  </div>
                ))}
              </div>
              <div className="btn-row">
                <button className="btn" disabled={d.panelPushing} onClick={ctx.pushPanelToQQ}>下发到 QQ</button>
                <span className="meta">用户在 QQ 重新打开对话窗口后可见</span>
              </div>
            </div>
          </div>
        )}
      </div>
    )
  }
})
