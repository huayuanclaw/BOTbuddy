/* eslint-disable no-console */
/**
 * 命令库「一级节点」一致性守卫（2026-11-16）
 *
 * 背景（真实缺陷）：
 *   完整列表里 15 个内置一级节点有「一级节点」徽章 + 图标；而落在 bot_modules 的
 *   插件类一级节点（🔮 星座助手 / ✍️ 藏头诗创作 / ☠️ 毒鸡汤铺 / 🐉 生肖运势 /
 *   🔥 网络热词榜）既没有徽章、名字前也没有图标；并且搜索这些一级节点名时整卡
 *   消失（因为命令级过滤后 commands.length === 0 被末尾 filter 丢掉）。
 *
 * 本守卫锁四件事，全部真跑（vm 执行从源码提取的函数），不靠正则猜行为：
 *   A 后端 command/list 的 bot_modules 输出带 kind:'menu'（一级节点语义）
 *   B 前端 modDisplayName：裸名补图标、已含图标不重复、无图标原样
 *   C 前端 mergeCatalog：kind / icon / userModule 透传后端（种子骨架不吞字段）
 *   D 前端 applyFilter：一级节点名命中 → 整卡保留且命令不被关键词过滤；
 *                      命令名命中 → 只留命中；无命中 → 空
 *
 * 用法：node server/scripts/verify-command-node-consistency.js
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '../..')
const TSX_PATH = path.join(ROOT, 'desktop/src/pages/commands/Commands.page.tsx')
const SERVER_PATH = path.join(ROOT, 'server/src/actions/commands.js')

let pass = 0
const fails = []
function ok(cond, name) {
  if (cond) { pass++; console.log('  [OK]   ' + name) }
  else { fails.push(name); console.log('  [FAIL] ' + name) }
}
function eq(actual, expect, name) {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expect)
  if (a === e) { pass++; console.log('  [OK]   ' + name) }
  else { fails.push(name); console.log('  [FAIL] ' + name + '\n         实际=' + a + '\n         期望=' + e) }
}

/** 从 startIdx 处的 '{' 起做花括号配平，返回包含首尾大括号的完整块 */
function extractBlock(src, startIdx) {
  const open = src.indexOf('{', startIdx)
  if (open < 0) return ''
  let depth = 0, i = open, quote = '', esc = false
  for (; i < src.length; i++) {
    const ch = src[i]
    if (quote) {
      if (esc) { esc = false; continue }
      if (ch === '\\') { esc = true; continue }
      if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue }
    if (ch === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue }
    if (ch === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i) + 1; continue }
    if (ch === '{') depth++
    else if (ch === '}') { depth--; if (depth === 0) return src.slice(open, i + 1) }
  }
  return ''
}

/** 去掉 TS 类型标注，够本文件这几个函数用（不碰字符串内的冒号内容） */
function stripTs(code) {
  return code
    .replace(/new (Map|Set|WeakMap|WeakSet)<[^>]*>\(/g, 'new $1(')
    .replace(/:\s*(any|string|number|boolean)(\[\])?/g, '')
    .replace(/\)\s*:\s*(Map|Set|Array)<[^>]*>/g, ')')
    .replace(/\bas\s+(any|string|number)\b/g, '')
}

function extractFunction(src, headerPattern) {
  const idx = src.search(headerPattern)
  if (idx < 0) return null
  const body = extractBlock(src, idx)
  if (!body) return null
  const head = src.slice(idx, src.indexOf('{', idx))
  return { head: head.replace(/^\s*/, ''), body }
}

/** 去掉注释：静态断言必须在「真代码」上做，否则注释掉的语句也会被正则当真 */
function stripComments(code) {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[ \t]*\/\/.*$/gm, '')
}

const tsx = fs.readFileSync(TSX_PATH, 'utf8')
const serverSrc = fs.readFileSync(SERVER_PATH, 'utf8')

console.log('=== A. 后端 command/list：bot_modules → 一级节点 ===')
{
  const anchor = 'for (const um of userModules) {'
  const idx = serverSrc.indexOf(anchor)
  ok(idx >= 0, 'A1 找到 bot_modules 并入 modules 的循环')
  const block = idx >= 0 ? extractBlock(serverSrc, idx + anchor.length - 1) : ''
  ok(block.length > 40, 'A2 可提取循环体（长度>40，断言非空转）')
  ok(/kind:\s*'menu'/.test(block), "A3 循环体内声明 kind: 'menu'（一级节点语义）")
  ok(/userModule:\s*true/.test(block), 'A4 保留 userModule:true（菜单卡加虚线边框依赖）')
}

console.log('\n=== B. 前端 modDisplayName：图标补齐且不重复 ===')
{
  const fn = extractFunction(tsx, /function modDisplayName\s*\(/)
  ok(!!fn, 'B0 提取到 modDisplayName')
  const sandbox = {}
  vm.createContext(sandbox)
  vm.runInContext(stripTs('const String_ = String; function modDisplayName' + fn.head.replace(/^function modDisplayName/, '') + fn.body + '\nthis.__fn = modDisplayName;'), Object.assign(sandbox, { exports: {} }))
  const call = (m) => sandbox.__fn(m)
  eq(call({ name: '星座助手', icon: '🔮' }), '🔮 星座助手', 'B1 裸名 + icon ⇒ 补图标')
  eq(call({ name: '🔮 星座助手', icon: '🔮' }), '🔮 星座助手', 'B2 name 已含该图标 ⇒ 不重复')
  eq(call({ name: '毒鸡汤铺', icon: '' }), '毒鸡汤铺', 'B3 无 icon ⇒ 原样')
  eq(call({ name: '🌸 花园助手' }), '🌸 花园助手', 'B4 只有 name ⇒ 原样')
  eq(call(null), '', 'B5 空入参不抛错')
}

console.log('\n=== C. 前端 mergeCatalog：kind / icon / userModule 透传 ===')
{
  const idxBack = extractFunction(tsx, /function indexBackend\s*\(/)
  const merge = extractFunction(tsx, /function mergeCatalog\s*\(/)
  ok(!!idxBack && !!merge, 'C0 提取到 indexBackend + mergeCatalog')
  // 依赖闭包（2026-11-18 键盘覆盖判定）：mergeCatalog 引用 keyboardButtonsOf → keyboardRowsOf
  const kbRows = extractFunction(tsx, /function keyboardRowsOf\s*\(/)
  const kbBtns = extractFunction(tsx, /function keyboardButtonsOf\s*\(/)
  ok(!!kbRows && !!kbBtns, 'C0b 提取到 keyboardRowsOf / keyboardButtonsOf（键盘覆盖判定依赖）')
  const src = [
    stripTs('function indexBackend' + idxBack.head.replace(/^function indexBackend/, '') + idxBack.body),
    stripTs('function keyboardRowsOf' + kbRows.head.replace(/^function keyboardRowsOf/, '') + kbRows.body),
    stripTs('function keyboardButtonsOf' + kbBtns.head.replace(/^function keyboardButtonsOf/, '') + kbBtns.body),
    stripTs('function mergeCatalog' + merge.head.replace(/^function mergeCatalog/, '') + merge.body),
    'this.__fn = mergeCatalog;'
  ].join('\n')
  const sandbox = { Map, Set, JSON, Object, Array, String, Number }
  vm.createContext(sandbox)
  vm.runInContext(src, sandbox)
  const call = (seed, back) => sandbox.__fn(seed, back)

  // 场景 A：种子骨架命中（走 mergeCatalog 的「同 id 合并」分支，即 208 行 return）
  // 这是 icon / kind / userModule 透传真正生效的分支 —— 内置模块被用户改过图标、
  // 或后端给内置模块补了 userModule 标记时，绝不能因为种子没有该字段就丢掉。
  const seed = [{ id: 'menu_garden', name: '🌸 花园助手', desc: '内置', kind: 'menu', commands: [{ name: '浇水' }] }]
  const back = [
    { id: 'menu_garden', name: '🌸 花园助手', icon: '🌸', userModule: true, enabled: true, commands: [{ name: '浇水' }] },
    {
      id: 'menu_zodiac_horoscope', name: '生肖运势', icon: '🐉', desc: '生肖', kind: 'menu',
      userModule: true, enabled: true, commands: [{ name: '今日运势' }]
    }
  ]
  const out = call(seed, back)
  const garden = out.find((m) => m.id === 'menu_garden')
  eq(garden && garden.kind, 'menu', 'C5 后端 kind 缺省时保留种子 kind（不被 undefined 冲掉）')
  eq(garden && garden.icon, '🌸', 'C6 后端 icon 透传到「同 id 合并」分支（此前被丢弃）')
  eq(garden && garden.userModule, true, 'C7 后端 userModule 透传到「同 id 合并」分支')

  // 场景 B：后端独有一级节点（走 spread 分支）—— 插件类模块都走这条
  const zodiac = out.find((m) => m.id === 'menu_zodiac_horoscope')
  ok(!!zodiac, 'C8 后端独有一级节点并入结果')
  eq(zodiac && zodiac.kind, 'menu', 'C9 kind 随 spread 保留（徽章判据）')
  eq(zodiac && zodiac.icon, '🐉', 'C10 icon 随 spread 保留（标题补图标）')
  eq(zodiac && zodiac.userModule, true, 'C11 userModule 随 spread 保留')
}

console.log('\n=== D. 前端 applyFilter：一级节点名命中也保留整卡 ===')
{
  const af = extractFunction(tsx, /applyFilter\(\)\s*\{/)
  ok(!!af, 'D0 提取到 applyFilter')
  const src = stripTs('function applyFilter' + af.head.replace(/^\s*applyFilter/, '') + af.body)
  const sandbox = {}
  vm.createContext(sandbox)
  vm.runInContext(src + '\nthis.__fn = applyFilter;', sandbox)

  const modules = [
    { id: 'menu_poison_soup', name: '毒鸡汤铺', icon: '☠️', kind: 'menu', desc: 'd', commands: [
      { name: '今日暴击', level: 2, description: '随手一句', usage: 'x' },
      { name: '场景打卡', level: 2, description: '', usage: '' }
    ] },
    { id: 'menu_dream', name: '🔮 周公解梦', kind: 'menu', desc: 'd', commands: [
      { name: '梦见蛇', level: 2, description: '蛇', usage: '' }
    ] }
  ]
  const run = (search, levelFilter) => {
    const captured = {}
    sandbox.__fn.call({
      data: { search, levelFilter, modules },
      setData(o) { Object.assign(captured, o) }
    })
    return captured.view || []
  }

  const byMod = run('毒鸡汤', 0)
  eq(byMod.map((m) => m.id), ['menu_poison_soup'], 'D1 搜一级节点名 ⇒ 该节点出现（此前会整卡消失）')
  eq(byMod[0] && byMod[0].commands.map((c) => c.name), ['今日暴击', '场景打卡'],
    'D2 一级节点名命中时保留其全部命令（不被关键词二次过滤）')

  const byCmd = run('梦见蛇', 0)
  eq(byCmd.map((m) => m.id), ['menu_dream'], 'D3 搜命令名 ⇒ 只出现命中命令的模块')
  eq(byCmd[0] && byCmd[0].commands.map((c) => c.name), ['梦见蛇'], 'D4 命令名命中时仍只留命中命令')

  const none = run('zzz-不存在', 0)
  eq(none.length, 0, 'D5 无命中 ⇒ 空（不误留整卡）')

  const lv1 = run('毒鸡汤', 1)
  ok(lv1.map((m) => m.id).indexOf('menu_poison_soup') >= 0,
    'D6 名命中 + L1 层级筛 ⇒ 该一级节点仍在结果里')
  eq(lv1.find((m) => m.id === 'menu_poison_soup').commands.length, 0,
    'D7 L1 筛选下模块无 L1 命令 ⇒ 命令数为 0 但卡仍在')

  // D10/D11：按「图标」检索一级节点 —— name 里没有该字符，只有 nameHitOf 的
  // icon 分支能命中；若把 map 内的 modHit 去掉，命令会被关键词二次过滤成 0 条。
  const byIcon = run('☠️', 0)
  eq(byIcon.map((m) => m.id), ['menu_poison_soup'], 'D10 搜图标命中一级节点 ⇒ 该节点出现')
  eq(byIcon[0] && byIcon[0].commands.length, 2, 'D11 图标命中时命令不被关键词二次过滤（modHit 生效）')

  // D12/D13：「L1 一级」筛选（不输搜索词）下，一级节点自身必须成卡出现。
  // 这些节点的命令行都是 level=2，若只按命令层级过滤，它们会整卡消失。
  const lvAll = run('', 1)
  eq(lvAll.map((m) => m.id), ['menu_poison_soup', 'menu_dream'],
    'D12 无搜索 + L1 筛选 ⇒ 所有一级节点都出现（含无 L1 命令的）')
  eq(lvAll.every((m) => m.commands.length === 0), true, 'D13 L1 筛选下命令按层级收紧为 0 条')

  const all = run('', 0)
  eq(all.map((m) => m.id), ['menu_poison_soup', 'menu_dream'], 'D8 无搜索词 ⇒ 全部模块保持')

  // D9：名字命中的「空壳一级节点」（命令全被拖进模板库等）也必须出现 ——
  // 这条只能靠末尾 filter 的 nameHitOf 兜底，map 内的 modHit 无法让 0 条命令过关。
  const emptyModules = [
    { id: 'menu_empty', name: '空节点', icon: '📦', kind: 'menu', desc: 'd', commands: [] },
    { id: 'menu_dream', name: '🔮 周公解梦', kind: 'menu', desc: 'd', commands: [{ name: '梦见蛇', level: 2 }] }
  ]
  const captured = {}
  sandbox.__fn.call({
    data: { search: '空节点', levelFilter: 0, modules: emptyModules },
    setData(o) { Object.assign(captured, o) }
  })
  eq((captured.view || []).map((m) => m.id), ['menu_empty'], 'D9 名命中但 0 条命令的一级节点仍显示（filter 兜底）')
}

console.log('\n=== E. 静态锚点：渲染处接线 ===')
{
  ok(/modDisplayName\(m\)/.test(tsx), 'E1 完整列表标题走 modDisplayName（图标统一）')
  ok(/\(m\.kind === 'menu' \|\| m\.userModule\) && <span className="kind-badge">一级节点<\/span>/.test(tsx),
    'E2 徽章判据含 kind:menu 或 userModule（后端未重启时也不掉徽章）')
  ok(/nameHitOf\(m\)/.test(tsx), 'E3 applyFilter 采用 nameHitOf 判定')
}

console.log('\n=== F. 完整列表呈现方式切换：列表 ⇄ 九宫格 ===')
{
  const tsxCode = stripComments(tsx)
  // 必须锚「state 里独占一行的默认值」：openModuleFromGrid 内部也有
  // `setData({ listLayout: 'rows' })`，用宽松正则会被它误命中，默认值改成 grid 也测不出来。
  ok(/^\s{4}listLayout:\s*'rows',\s*$/m.test(tsxCode), 'F1 state 默认仍是列表呈现（不改变既有习惯）')
  ok(/toggleListLayout\(\)\s*\{/.test(tsxCode), 'F2 切换方法存在')
  ok(/listLayout === 'grid' \? 'rows' : 'grid'/.test(tsxCode), 'F3 切换在 rows / grid 之间来回')
  ok(/ctx\.toggleListLayout/.test(tsxCode), 'F4 工具栏有切换按钮接线')
  ok(/九宫格显示[\s\S]{0,80}列表显示|列表显示[\s\S]{0,80}九宫格显示/.test(tsxCode), 'F5 按钮文案随当前呈现方式变化')
  ok(/ctx\.openModuleFromGrid/.test(tsxCode), 'F6 九宫格磁贴点击走 openModuleFromGrid')
  // 磁贴点击的行为要按「函数体」断言：函数体内本身有 `{ ...(this.data.expanded) }`，
  // 用 [^}]* 会被那个右花括号提前截断，导致断言永远落空。
  const omg = (extractFunction(tsxCode, /openModuleFromGrid\(e: any\)\s*\{/) || { body: '' }).body
  ok(!!omg, 'F7a 提取到 openModuleFromGrid 函数体')
  ok(/listLayout: 'rows'/.test(omg), 'F7 点磁贴切回列表呈现')
  ok(/expanded\[id\] = true/.test(omg), 'F8 点磁贴同时展开该模块（总览→详情一步到位）')
  ok(/d\.listLayout === 'grid' && d\.view\.length > 0/.test(tsxCode), 'F9 九宫格块仅在列表视图且有数据时渲染')
  ok(/d\.listLayout !== 'grid' && d\.view\.map/.test(tsxCode), 'F10 九宫格下不重复渲染列表卡')
  ok(/d\.listLayout !== 'grid' && <button className="btn ghost" onClick=\{ctx\.expandAll\}/.test(tsxCode),
    'F11 九宫格下隐藏「展开全部」（对磁贴无意义）')
  ok(/mod-tile-name/.test(tsxCode) && /lvSummaryOf\(m\.lvStats\)/.test(tsxCode), 'F12 磁贴显示模块名与层级摘要')

  const css = fs.readFileSync(path.join(ROOT, 'desktop/src/pages/commands/commands.css'), 'utf8')
  ok(/\.page-commands \.mod-grid\s*\{[^}]*grid-template-columns/.test(css), 'F13 .mod-grid 为网格布局')
  ok(/\.page-commands \.mod-tile\s*\{/.test(css), 'F14 .mod-tile 磁贴样式存在')
  ok(/@media \(max-width: 820px\)\s*\{\s*\.page-commands \.mod-grid\s*\{[^}]*repeat\(2/.test(css), 'F15 窄窗回退两列')
  // 类名独立性：九宫格不复用菜单视图的 .l1-grid/.l1-tile，改一边不牵连另一边
  ok(!/class(?:Name)?=\{?['"]l1-tile[^'"]*['"]?\}?[^>]*data-id=\{m\.id\} onClick=\{ctx\.openModuleFromGrid\}/.test(tsx),
    'F16 九宫格磁贴未复用 .l1-tile（与菜单视图解耦）')

  const fn = extractFunction(tsx, /function lvSummaryOf\s*\(/)
  ok(!!fn, 'F17 提取到 lvSummaryOf')
  if (fn) {
    const sandbox = { Number }
    vm.createContext(sandbox)
    vm.runInContext(stripTs('function lvSummaryOf' + fn.head.replace(/^function lvSummaryOf/, '') + fn.body
      + '\nthis.__fn = lvSummaryOf;'), sandbox)
    const call = (st) => sandbox.__fn(st)
    eq(call({ 1: 0, 2: 20, 3: 0, 4: 0 }), 'L2 20', 'F18 只列有命令的层级')
    eq(call({ 1: 2, 2: 18, 3: 1, 4: 0 }), 'L1 2 · L2 18 · L3 1', 'F19 多层按 L1→L4 顺序拼接')
    eq(call({ 1: 0, 2: 0, 3: 0, 4: 0 }), '无命令', 'F20 全 0 ⇒ 无命令')
    eq(call(null), '无命令', 'F21 空入参不抛错')
  }
}

console.log('\n===============================================')
console.log(fails.length === 0
  ? '全部通过 ' + pass + ' / ' + pass
  : '失败 ' + fails.length + ' 条 / 共 ' + (pass + fails.length))
if (fails.length) { fails.forEach((f) => console.log(' - ' + f)); process.exit(1) }
