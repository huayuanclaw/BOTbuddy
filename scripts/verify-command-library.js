// 守卫：命令库必须收录 QQ 机器人「全部按钮 / 各级子按钮」的口令。
//
// 2026-11-11：用户发现点击「菜单 花园助手」回复里有账号绑定 / 花园游戏 /
// 我的花园 / 趣味测试 / 花卉知识 / 天气资讯等二级入口，命令库却一条都没有。
// 本守卫独立（不经过 commandLibrary.js）从三方真源算出期望口令全集，再与
// 实际命令库种子 + 后端内置基线做差集，防止再次漂移。
//
// 三方真源：
//   · server/src/data/menuCatalog.js  —— 15 一级主钮 / 16 二级分类 / 各 keyboard 三级按钮
//   · server/src/data/commandDefs.js  —— COMMAND_DEFS 221 条
//   · server/src/data/groupToolSpecs.js —— 群工具 23 磁贴 cmd[]
const fs = require('fs')
const path = require('path')
const ROOT = path.resolve(__dirname, '..')
const menu = require(path.join(ROOT, 'server/src/data/menuCatalog.js'))
const { COMMAND_DEFS } = require(path.join(ROOT, 'server/src/data/commandDefs.js'))
const { SPECS, CATEGORIES } = require(path.join(ROOT, 'server/src/data/groupToolSpecs.js'))
const seed = JSON.parse(fs.readFileSync(path.join(ROOT, 'desktop/src/data/builtinCommands.json'), 'utf8'))
const pageSrc = fs.readFileSync(path.join(ROOT, 'desktop/src/pages/commands/Commands.page.tsx'), 'utf8')
const libSrc = fs.readFileSync(path.join(ROOT, 'server/src/data/commandLibrary.js'), 'utf8')
const genSrc = fs.readFileSync(path.join(ROOT, 'scripts/build-command-library.js'), 'utf8')

let pass = 0, fail = 0
function ok(cond, msg, extra) {
  if (cond) { pass++; return }
  fail++
  console.error('  ✗ ' + msg + (extra ? '  → ' + extra : ''))
}
function eq(a, b, msg) { ok(a === b, msg, '实际 ' + JSON.stringify(a) + '，期望 ' + JSON.stringify(b)) }

function norm(s) {
  return String(s == null ? '' : s).trim().replace(/^\/+/, '').replace(/\s+/g, ' ').trim()
}

// ── 1) 前置：真源本身健康 ────────────────────────────────────────────
ok(Array.isArray(COMMAND_DEFS) && COMMAND_DEFS.length > 200, '前置：COMMAND_DEFS 是完整数组', 'len=' + (COMMAND_DEFS || []).length)
ok(Array.isArray(menu.MAIN_MENU_L1) && menu.MAIN_MENU_L1.length === 15, '前置：一级主钮 15 个', 'len=' + ((menu.MAIN_MENU_L1 || []).length))
ok(Array.isArray(menu.MENU_CATEGORIES) && menu.MENU_CATEGORIES.length === 21,
  '前置：二级分类 21 个（16 功能 + 5 逐级使用说明）', 'len=' + ((menu.MENU_CATEGORIES || []).length))
ok(Array.isArray(SPECS) && SPECS.length === 23, '前置：群工具磁贴 23 个', 'len=' + ((SPECS || []).length))
ok(Array.isArray(CATEGORIES) && CATEGORIES.length === 4, '前置：群工具 4 大分组')
ok(/buildCommandModules/.test(libSrc) && /buildBuiltinModules/.test(libSrc), '前置：commandLibrary.js 导出两个构建函数')

// ── 2) 独立算出期望口令全集 ──────────────────────────────────────────
const expected = new Map()   // normName → 来源说明
function add(raw, from) {
  const n = norm(raw)
  if (n && !expected.has(n)) expected.set(n, from)
}
for (const d of COMMAND_DEFS) add(d.n, 'commandDefs/' + d.m)
for (const x of (menu.MAIN_MENU_L1 || [])) {
  const data = String(x.data || '')
  add(/^https?:\/\//i.test(data) ? x.cmd : (data || x.cmd), '一级主钮/' + x.title)
}
for (const c of (menu.MENU_CATEGORIES || [])) add(c.cmd || c.title, '二级分类/' + c.title)
for (const c of (menu.MENU_CATEGORIES || [])) {
  const kb = c.keyboard
  const rows = kb ? (Array.isArray(kb) ? kb : (kb.rows || [])) : []
  for (const row of rows) {
    const btns = (row && row.buttons) || (Array.isArray(row) ? row : []) || []
    for (const b of btns) add(b.data || b.cmd, '三级按钮/' + c.title)
  }
}
for (const s of SPECS) for (const c of (s.cmd || [])) add(c, '群工具磁贴/' + s.name)
// commandDefs 的 67 条命令键盘里还有大量真实可点按钮（此前整批漏收），
// 同样必须进命令库。链接型 data 与导航按钮不是功能口令，不计入期望。
for (const d of COMMAND_DEFS) {
  const kb = d.k
  const rows = (kb && kb.content && kb.content.rows) || (kb && kb.rows) || (Array.isArray(kb) ? kb : []) || []
  for (const r of rows) {
    const btns = (r && r.buttons) || (Array.isArray(r) ? r : []) || []
    for (const b of btns) {
      const label = String((b.render_data && b.render_data.label) || b.label || '')
      const data = String((b.action && b.action.data) || b.data || '')
      const n = norm(data)
      if (!n || /^https?:\/\//i.test(n)) continue
      if (/返回主菜单|返回|主菜单|⬅|🏠/.test(label) || /^(帮助|menu|菜单)$/i.test(n)) continue
      add(n, '命令键盘按钮/' + d.n)
    }
  }
}

// 实际：种子 + 后端内置基线
const actualSeed = new Set()
for (const m of seed) for (const c of (m.commands || [])) actualSeed.add(norm(c.name))
let backend = null
try { backend = require(path.join(ROOT, 'server/src/actions/commands.js')).BUILTIN_MODULES } catch (e) { /* 下面断言会翻红 */ }
const actualBackend = new Set()
if (backend) for (const m of backend) for (const c of (m.commands || [])) actualBackend.add(norm(c.name))

const missingSeed = [...expected.keys()].filter((n) => !actualSeed.has(n))
const missingBackend = [...expected.keys()].filter((n) => !actualBackend.has(n))
ok(missingSeed.length === 0, '命令库种子零遗漏（' + expected.size + ' 个口令）',
  missingSeed.length ? missingSeed.slice(0, 12).map((n) => n + '[' + expected.get(n) + ']').join(', ') : '')
ok(missingBackend.length === 0, '后端内置基线零遗漏',
  missingBackend.length ? missingBackend.slice(0, 12).map((n) => n + '[' + expected.get(n) + ']').join(', ') : '')

// ── 3) 结构：15 个一级节点菜单模块 + 层级字段 ────────────────────────
const menuMods = seed.filter((m) => m.kind === 'menu')
eq(menuMods.length, 15, '15 个一级口令菜单模块全部存在')
// 2026-11-11：用户要求命令库界面不再出现「按钮树」几个字，三处一起锁死防回潮
ok(menuMods.every((m) => String(m.name || '').indexOf('按钮树') < 0),
  '15 个菜单模块名不含「按钮树」后缀',
  menuMods.filter((m) => String(m.name || '').indexOf('按钮树') >= 0).map((m) => m.name).join(','))
ok(pageSrc.indexOf('>按钮树<') < 0, '命令库页面类型徽标不再显示「按钮树」')
ok(libSrc.indexOf("+ ' · 按钮树'") < 0, '真源不再拼接「· 按钮树」模块名后缀')
const l1 = (menu.MAIN_MENU_L1 || [])
for (const x of l1) {
  const slug = {
    '花园助手': 'garden', '同城助手': 'community', '群工具': 'group_tools',
    '本机花园': 'local_garden', '帮助': 'help', '使用说明': 'help', '加群': 'join',
    '菜谱大全': 'recipe', '新闻头条': 'news', '健康知识': 'health',
    '周公解梦': 'dream', '疾病查询': 'disease', '今日热搜': 'hotsearch',
    '唐诗宋词': 'poetry', '黄历查询': 'lunar', '号码吉凶': 'number'
  }[x.cmd]
  const m = seed.find((mm) => mm.id === 'menu_' + (slug || x.cmd))
  ok(!!m, '一级节点「' + x.title + '」有对应菜单模块')
  if (m) {
    ok((m.commands || []).some((c) => c.level === 1), '「' + x.title + '」含 L1 主钮条目')
  }
}

const garden = seed.find((m) => m.id === 'menu_garden')
ok(!!garden, '花园助手菜单模块存在')
if (garden) {
  const l2 = new Set((garden.commands || []).filter((c) => c.level === 2).map((c) => c.name))
  for (const n of ['花园助手', '绑定', '花园游戏', '我的花园', '人格', '花卉', '天气']) {
    ok(l2.has(n), '花园助手二级入口「' + n + '」已收录')
  }
  ok((garden.commands || []).some((c) => c.level === 3), '花园助手含三级按钮')
}

// 每条都要有层级字段；模块内不允许同名（cloneSeed 生成 id 依赖唯一性）
let noLevel = 0, dupInModule = 0, noPath = 0
for (const m of seed) {
  const seen = new Set()
  for (const c of (m.commands || [])) {
    if (!c.level) noLevel++
    if (!c.path) noPath++
    if (seen.has(c.name)) dupInModule++
    seen.add(c.name)
  }
}
eq(noLevel, 0, '每条命令都有 level 层级字段')
eq(noPath, 0, '每条命令都有 path 归属路径')
eq(dupInModule, 0, '模块内无同名命令（id 唯一）')

// ── 4) 前端：下拉动态化、搜索覆盖层级、总数取合并结果 ────────────────
ok(/BUILTIN_MODULES as any\[\]\)\.map/.test(pageSrc), '模块下拉由完整种子动态生成（不手写清单）')
ok(/matchCommandItem\(c, q\)/.test(pageSrc), '搜索只作用于命令项（matchCommandItem）')
ok(/function matchCommandItem[\s\S]{0,220}c\.name, c\.description, c\.usage, c\.label/.test(pageSrc) &&
  !/function matchCommandItem[\s\S]{0,220}(c\.path|c\.parent|m\.name)/.test(pageSrc),
  '搜索只匹配命令自身字段，层级路径/父级/模块名不参与（不展开下级按钮）')
ok(/total = countCmds\(mods\)/.test(pageSrc), '「共 X 条」取合并后真实目录条数')
ok(/m\.id \+ '::' \+ c\.name/.test(pageSrc), '合并时同模块优先，避免同名口令串层级')
ok(/lv-badge/.test(pageSrc) && /cmd-path/.test(pageSrc), '页面渲染层级徽标与归属路径')

// ── 5) 后端：内置基线模块与种子对齐 ──────────────────────────────────
ok(!!backend, '后端 commands.js 可真跑导出 BUILTIN_MODULES')
if (backend) {
  eq(backend.length, seed.length, '后端模块数与命令库种子一致')
  const seedIds = new Set(seed.map((m) => m.id))
  const missingIds = [...seedIds].filter((id) => !backend.some((m) => m.id === id))
  ok(missingIds.length === 0, '后端覆盖种子全部模块 id', missingIds.join(', '))
  ok(backend.reduce((n, m) => n + (m.commands || []).length, 0) > 300, '后端基线不再是 8 条占位')
}

// ── 6) 内容完整性：命令库里每条都必须有回复 / 按钮，杜绝「点开全空」 ──
// 2026-11-11 用户截图：点「菜谱大全」编辑，回复内容和按钮键盘全空。根因是
// 生成器把旧种子的空串 reply 当成有效值 + 菜单条目从未挂 menuCatalog 的 md。
const BAD_WORD = /ShowAPI|showapi|AppKey|appKey|文件夹插件|接口编号/i
function kbRowsOf(kb) {
  if (!kb) return []
  return (kb.content && kb.content.rows) || kb.rows || (Array.isArray(kb) ? kb : []) || []
}
let emptyReply = 0, brokenRef = 0, badKbStruct = 0, badWord = 0, inherited = 0, withReply = 0
for (const m of seed) {
  const cs = m.commands || []
  const owners = new Set(cs.filter((c) => c.reply && String(c.reply).trim()).map((c) => c.name))
  for (const c of cs) {
    const hasReply = !!(c.reply && String(c.reply).trim())
    if (hasReply) {
      withReply++
      if (BAD_WORD.test(String(c.reply))) badWord++
    } else if (c.contentRef) {
      inherited++
      if (!owners.has(c.contentRef)) brokenRef++
    } else emptyReply++
    if (kbRowsOf(c.keyboard).length && !(c.keyboard && c.keyboard.content)) badKbStruct++
  }
}
eq(emptyReply, 0, '零「无回复且无继承引用」的空白条目')
eq(brokenRef, 0, '所有 contentRef 都能在同模块解析到有回复的骨架')
eq(badKbStruct, 0, '所有键盘都是 QQ 官方 {content:{rows}} 结构（编辑器可回填）')
eq(badWord, 0, '全部回复零禁词（ShowAPI / AppKey / 文件夹插件等）')
ok(withReply > 200, '骨架回复已挂载（不再是 8 条占位）', '实际 ' + withReply)
ok(inherited > 100, '深层按钮通过继承获得内容', '实际 ' + inherited)

// 菜单骨架的回复与键盘必须与 menuCatalog 真源逐字一致
const catByTitle = {}
for (const c of (menu.MENU_CATEGORIES || [])) catByTitle[c.title] = c
let replyMismatch = 0, kbMismatch = 0, kbChecked = 0
for (const m of seed.filter((x) => x.kind === 'menu')) {
  for (const c of (m.commands || [])) {
    const mm = /二级菜单「(.+?)」/.exec(String(c.contentSource || ''))
    if (!mm) continue
    const cat = catByTitle[mm[1]]
    if (!cat) { replyMismatch++; kbMismatch++; continue }
    if (String(c.reply || '') !== String(cat.md || '')) replyMismatch++
    const srcRows = Array.isArray(cat.keyboard) ? cat.keyboard : []
    const dstRows = (c.keyboard && c.keyboard.content && c.keyboard.content.rows) || []
    kbChecked++
    if (srcRows.length !== dstRows.length) { kbMismatch++; continue }
    for (let r = 0; r < srcRows.length; r++) {
      const a = srcRows[r] || []
      const b = (dstRows[r] && dstRows[r].buttons) || []
      if (a.length !== b.length) { kbMismatch++; break }
      for (let i = 0; i < a.length; i++) {
        const bl = b[i] && b[i].render_data ? b[i].render_data.label : ''
        const bd = b[i] && b[i].action ? b[i].action.data : ''
        if (String(a[i].label || '') !== String(bl) || String(a[i].data || '') !== String(bd)) { kbMismatch++; break }
      }
    }
  }
}
ok(kbChecked >= 15, '二级菜单骨架键盘逐项参与比对', '实际 ' + kbChecked)
eq(replyMismatch, 0, '菜单骨架回复与 menuCatalog.md 逐字一致')
eq(kbMismatch, 0, '菜单骨架键盘按钮 label / data 与真源逐字一致')

// 2026-11-11：10 个 defs 模块已并入 15 个一级节点，键盘改按全库统计。
// 同名口令合并时菜单骨架优先，defs 自带键盘由 67 条降为 61 条（其余 6 条
// 与菜单骨架同名，回复 / 键盘由骨架持有），但全库带键盘条目 88 条且零空白。
const allCmds = seed.flatMap((m) => m.commands || [])
const defKb = allCmds.filter((c) => kbRowsOf(c.keyboard).length).length
ok(defKb >= 67, '并入一级节点后全库键盘条目不少于原 67 条', '实际 ' + defKb)
ok(allCmds.filter((c) => c.legacyModule && kbRowsOf(c.keyboard).length).length >= 55,
  '命令定义键盘随口令一起并入（不再依赖独立模块）')

// ── 7) 生成器 / 页面：修复逻辑本身也要锁死，防止回退 ─────────────────
ok(/pickContent/.test(genSrc) && !/typeof o\.reply === 'string'\) \? o\.reply/.test(genSrc),
  '生成器修复空串 reply 回退 bug，改用真源内容取值')
ok(/contentRef/.test(libSrc) && /toOfficialKeyboard/.test(libSrc), '真源给菜单挂官方结构键盘并写继承引用')
ok(/function hydrateInherited/.test(pageSrc), '页面载入时展开继承内容')
ok(/Array\.isArray\(kb\) \? kb/.test(pageSrc), 'parseKeyboard 兼容简写数组键盘')
ok(/editorInheritedFrom/.test(pageSrc), '编辑继承条目时显示来源提示')
ok(/kbStat/.test(pageSrc), '列表显示回复字数 / 键盘按钮数徽标')

// ── 8) 2026-11-11 逐级使用说明 ───────────────────────────────────────
// 主菜单不再堆一大段说明书；说明按「总览 → 类别页 → 各功能菜单底部入口」逐级展开。
const menuRaw = fs.readFileSync(path.join(ROOT, 'server/src/data/menuCatalog.js'), 'utf8')
const helpMd = String((menu.builtinDefaults()['菜单'] || {}).content || '')
ok(helpMd.length > 0 && helpMd.length < 1000, '主菜单帮助已精简（不再堆叠全量功能介绍）', '实际 ' + helpMd.length + ' 字')
ok(helpMd.indexOf('花园相关入口都在') < 0 && helpMd.indexOf('八者都不再只回固定示例') < 0,
  '主菜单不再重复展开每个二级菜单的用法')
ok(helpMd.indexOf('使用说明') >= 0 && helpMd.indexOf('在线内容均来自网络公开数据') >= 0,
  '主菜单保留说明入口指引与在线内容声明')
ok(!BAD_WORD.test(helpMd), '主菜单帮助零禁词')

const l1Titles = (menu.MAIN_MENU_L1 || []).map((x) => x.title)
ok(l1Titles.indexOf('使用说明') >= 0 && l1Titles.length === 15, '一级新增「使用说明」且仍为 15 钮')
const mainKb = menu.mainMenuKeyboard()
ok(mainKb.length === 5 && mainKb.every((r) => r.length <= 3), '主键盘仍 5 行 × 每行 ≤3（QQ 上限）')
ok(mainKb.some((r) => r.some((b) => b.label === '📖 使用说明' && b.data === '使用说明')),
  '主键盘含「📖 使用说明」按钮')

const usageCmds = ['使用说明', '花园类说明', '内容类说明', '群聊类说明', '快速上手']
const usagePages = ['使用说明', '花园与本机', '在线内容', '群聊与同城', '快速上手']
for (const cmd of usageCmds) {
  const cat = (menu.MENU_CATEGORIES || []).find((c) => c.cmd === cmd)
  ok(!!cat, '说明分类「' + cmd + '」存在')
  if (!cat) continue
  ok(String(cat.md || '').length > 100, '「' + cat.title + '」有实际说明内容')
  ok(Array.isArray(cat.keyboard) && cat.keyboard.length > 0 && cat.keyboard.length <= 5,
    '「' + cat.title + '」键盘 ≤5 行')
  ok((cat.keyboard || []).every((r) => r.length <= 3), '「' + cat.title + '」每行 ≤3 钮')
  ok(!BAD_WORD.test(String(cat.md || '')), '「' + cat.title + '」说明零禁词')
  ok(actualSeed.has(norm(cmd)), '说明口令「' + cmd + '」已收进命令库种子')
  ok(actualBackend.has(norm(cmd)), '说明口令「' + cmd + '」已进后端基线')
}
// 逐级：每个功能二级菜单末行都要有「📖 使用说明」入口（说明页自身用「📖 说明总览」）
let noUsageEntry = 0
for (const c of (menu.MENU_CATEGORIES || [])) {
  if (usagePages.indexOf(c.title) >= 0) continue
  const rows = c.keyboard || []
  const last = rows[rows.length - 1] || []
  if (!last.some((b) => b && b.label === '📖 使用说明')) noUsageEntry++
}
eq(noUsageEntry, 0, '全部功能二级菜单都有「📖 使用说明」逐级入口')
// 说明文案下沉后仍在真源文件里，旧插件守卫的说明 token 不会失配
for (const t of ['在线内容均来自网络公开数据', '说出星座名', '白羊座', '测吉凶 13778888777', '11 款']) {
  ok(menuRaw.indexOf(t) >= 0, '说明 token「' + t + '」仍留在 menuCatalog 真源')
}

// ── 9) 2026-11-11 结构升级：15 个一级节点 + 逐级 L1→L4 ─────────────
// 用户截图反馈：命令库里同时出现「同城助手(47 条)」与「🏘️ 同城助手(90 条)」，
// 要求顶层就是 QQ 主菜单的 15 个一级口令，二级 / 三级 / 四级逐级往下挂。
const LIB = require(path.join(ROOT, 'server/src/data/commandLibrary.js'))
const cmdSrc = fs.readFileSync(path.join(ROOT, 'server/src/actions/commands.js'), 'utf8')
const cssSrc = fs.readFileSync(path.join(ROOT, 'desktop/src/pages/commands/commands.css'), 'utf8')
const topIds = (menu.MAIN_MENU_L1 || []).map((x) => 'menu_' + (LIB.TOP_SLUG[x.cmd] || x.cmd))
const seedIds = seed.map((m) => m.id)
eq(seed.length, 15, '命令库顶层只有 15 个一级口令节点', '实际 ' + seed.length)
ok(topIds.every((id) => seedIds.indexOf(id) >= 0), '15 个一级节点与 MAIN_MENU_L1 一一对应',
  topIds.filter((id) => seedIds.indexOf(id) < 0).join(','))
eq(new Set(seed.map((m) => m.name)).size, 15, '零重复模块名（不再有两个「同城助手」）')
ok(seed.every((m) => m.kind === 'menu'), '不存在平行的命令定义 / legacy 顶层模块',
  seed.filter((m) => m.kind !== 'menu').map((m) => m.id).join(','))
const legacyIds = Object.keys(LIB.DEF_MODULE_TO_MENU)
eq(legacyIds.length, 10, '10 个旧 defs 模块都有归并映射')
ok(legacyIds.every((id) => seedIds.indexOf(id) < 0), '旧 defs 模块 id 不再作为顶层模块出现')
ok(legacyIds.every((id) => seedIds.indexOf(LIB.DEF_MODULE_TO_MENU[id]) >= 0),
  '旧 defs 模块归并目标都是真实存在的一级节点')

let l1Bad = 0, orderBad = 0, pathBad = 0
for (const m of seed) {
  const cs = m.commands || []
  if (cs.filter((c) => c.level === 1).length !== 1) l1Bad++
  for (let i = 1; i < cs.length; i++) if ((cs[i].level || 2) < (cs[i - 1].level || 2)) orderBad++
  // L1 主钮的 path 就是一级节点名本身，不带分隔符
  for (const c of cs) if (Number(c.level || 2) > 1 && String(c.path || '').indexOf('›') < 0) pathBad++
}
eq(l1Bad, 0, '每个一级节点恰好 1 条 L1 主钮条目')
eq(orderBad, 0, '每个节点内口令按 L1 → L2 → L3 → L4 逐级排列（无逆序）')
eq(pathBad, 0, '每条口令都有逐级归属路径（含 › 分隔符）')
for (const n of ['浇水提醒(重复)', '禁言(频道版)']) {
  ok(seed.some((m) => (m.commands || []).some((c) => c.name === n)),
    '旧 defs 模块独有历史口令「' + n + '」已并入一级节点（零丢数据）')
}
// 后端基线、生成器、页面必须一起演进，任何一处回退都会让重复模块复活
if (backend) eq(backend.length, 15, '后端 command/list 内置基线同为 15 个一级节点')
ok(/DEF_MODULE_TO_MENU/.test(genSrc) && /legacyDefIds/.test(genSrc),
  '生成器明确阻止 10 个旧 defs 模块复活成第 16 个顶层模块')
ok(/donors/.test(genSrc), '生成器把旧 defs 模块独有历史条目并入一级节点')
ok(/DEF_MODULE_TO_MENU\[raw\]/.test(cmdSrc), '后端把挂在旧 defs id 上的自定义命令归并到一级节点')
ok(/LEGACY_MODULE_IDS/.test(cmdSrc), '后端保留旧 defs 模块 id 别名（旧开关状态不丢）')
ok(/LEVEL_FILTERS/.test(pageSrc) && /onLevelFilter/.test(pageSrc),
  '页面提供层级快选，可单独筛出一级 / 二级 / 三级 / 四级编辑')
ok(/lvStats/.test(pageSrc) && /moduleTotal/.test(pageSrc), '模块头显示各层条数与总条数')
ok(/tree-line/.test(pageSrc), '子级口令显示逐级引导符')
ok(/一级节点/.test(pageSrc), '模块徽标标为「一级节点」')
ok(/\.cmd-row\.lv-2/.test(cssSrc) && /\.cmd-row\.lv-3/.test(cssSrc) && /\.cmd-row\.lv-4/.test(cssSrc),
  'L2 / L3 / L4 逐级缩进样式存在')

console.log('[verify-command-library] ' + pass + ' passed, ' + fail + ' failed')
process.exit(fail ? 1 : 0)
