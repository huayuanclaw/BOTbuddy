/**
 * 菜单视图 → 键盘编辑器 自动生成守卫（2026-11-18）
 *
 * 用户诉求：点「校验键盘」时，菜单视图里当前节点（如「趋吉避凶」）的子按钮
 * 自动生成填入键盘编辑器（星座助手/周公解梦/黄历查询/号码吉凶/生肖运馆）。
 *
 * 真源：buildMenuView() 的递归树（来自 command_tree_override.children 的嵌套），
 * 不在编辑器里另造清单。QQ 侧 childSubmenu.project() 读同一份 children 去重。
 *
 * 锁定：
 *  1. menuChildrenAsKeyboardButtons 真跑：定位节点 → 取下一级子按钮 → data/label 真源；
 *  2. 嵌套模块取 cmdName||name（口令），不取父 id；group 节点跳过；≤15 截断；
 *  3. fillKeyboardFromMenu 真跑：按 navPath/选中/命令名定位，3 列补齐空位填入 kbRows；
 *  4. previewKeyboard 智能化：键盘空时先生成填入，非空时才走 button/preview；
 *  5. 变异翻红。
 */
const fs = require('fs')
const path = require('path')
const ROOT = path.join(__dirname, '..')
const esbuild = require(path.join(ROOT, 'desktop/node_modules/esbuild'))
const FILE = path.join(ROOT, 'desktop/src/pages/commands/Commands.page.tsx')
const SRC = fs.readFileSync(FILE, 'utf8').replace(/\r\n/g, '\n')

let pass = 0, fail = 0
const fails = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  [OK] ' + name) }
  else { fail++; fails.push(name + (detail ? ' -> ' + detail : '')); console.log('  [FAIL] ' + name + (detail ? ' -> ' + detail : '')) }
}

console.log('\n======== 菜单视图 → 键盘自动生成 守卫 ========')

// ── 从 TSX 抽取纯函数区，用 esbuild 转译 TS → JS 真跑（与项目其它守卫同口径）────
function grab(src, name) {
  const i = src.indexOf('function ' + name + '(')
  if (i < 0) throw new Error('函数未找到: ' + name)
  let d = 0, st = false, j = i
  for (; j < src.length; j++) {
    if (src[j] === '{') { d++; st = true }
    else if (src[j] === '}') { d--; if (st && d === 0) { j++; break } }
  }
  return src.slice(i, j)
}
const NAMES = ['iconOf', 'labelOf', 'plainTitle', 'isMenuButton', 'isSysCmd', 'tileOf',
  'parentOf', 'matchKeyOf', 'buildMenuView', 'buildModuleNode', 'buildChildren',
  'keyboardRowsOf', 'keyboardButtonsOf', 'isNavKeyboardButton', 'isModuleEntryCommand', 'buildKeyboardChildren',
  'findMenuNode', 'findMenuNodeByPathKey', 'menuChildrenAsKeyboardButtons']
const KBSTAT_STUB = 'function kbStat(kb:any):{rows:number,buttons:number}{if(!kb)return{rows:0,buttons:0};' +
  'const rows=(kb.content&&kb.content.rows)||kb.rows||(Array.isArray(kb)?kb:[])||[];' +
  'let b=0;for(const r of rows)b+=((r&&r.buttons)||[]).length;return{rows:rows.length,buttons:b};}\n'
function loadFns(src) {
  let code = NAMES.map(n => grab(src, n)).join('\n')
  code = 'const MENU_MAX_DEPTH = 24;\nconst MENU_KB_MAX = 15;\nconst MENU_GRID_COLS = 2;\n' +
    KBSTAT_STUB + code + '\nreturn { menuChildrenAsKeyboardButtons, buildMenuView };'
  const js = esbuild.transformSync(code, { loader: 'ts', format: 'cjs' }).code
  return new Function(js)()
}
const loaded = loadFns(SRC)

// ── A. 源码契约 ────────────────────────────────────────
console.log('\n-- A. 源码契约')
ok('A1 纯函数以 buildMenuView 为真源（不自建清单）',
  /const v = buildMenuView\(mods \|\| \[\], '', \{\}(, bankedKeys)?\)/.test(SRC))
ok('A2 嵌套模块 label 取带 emoji 的 name、data 取 cmdName||labelOf(name)，不取父 id',
  /label = modName \|\| label/.test(SRC) &&
  /String\(\(mod && String\(mod\.cmdName \|\| ''\)\.trim\(\)\) \|\| labelOf\(modName\) \|\| label \|\| ''\)/.test(SRC))
ok('A3 group 节点跳过 + ≤15 截断',
  /n\.kind === 'group'/.test(SRC) && /out\.length >= MENU_KB_MAX\) break/.test(SRC))
ok('A4 有「从菜单生成」按钮且绑定 fillKeyboardFromMenu',
  /onClick=\{ctx\.fillKeyboardFromMenu\}/.test(SRC) && />从菜单生成</.test(SRC))
ok('A5 previewKeyboard 键盘空时先自动生成填入',
  /if \(!this\.collectKeyboard\(\)\) \{[\s\S]{0,160}?const n = this\.fillKeyboardFromMenu\(\)/.test(SRC))
ok('A6 填入后提示「再次点击校验」',
  /请核对后再次点击「校验键盘」|再次点击「校验键盘」/.test(SRC))
// 本轮（点击没反应）修复契约
ok('A7 有 editorNotice 弹窗内反馈字段与渲染（结果卡片被遮罩挡住）',
  /editorNotice: null as null/.test(SRC) && /d\.editorNotice && \(/.test(SRC) && /className=\{?'kb-notice/.test(SRC))
ok('A8 fillKeyboardFromMenu 兼容 navPath 对象末段',
  /typeof last === 'string'[\s\S]{0,200}?last\.moduleId/.test(SRC))
ok('A9 fillKeyboardFromMenu 有 try\/catch 异常捕获',
  /fillKeyboardFromMenu\(\) \{[\s\S]{0,2500}?try \{[\s\S]{0,6000}?catch \(e: any\)/.test(SRC))
ok('A10 fill/preview 反馈走 editorNotice 而非被遮挡的 showResult',
  /this\.editorNotice\('success', '已从菜单生成键盘'/.test(SRC) && /this\.editorNotice\('info', '请先核对'/.test(SRC))
// 本轮（主菜单「帮助」无法生成）修复契约
ok('A11 menuChildrenAsKeyboardButtons 支持 root 定位取根级一级按钮',
  /locate && locate\.root === true\) return buildBtns\(nodes\)/.test(SRC))
ok('A12 fillKeyboardFromMenu 识别主菜单命令（帮助/菜单/别名 help,h）追加 root 定位',
  /mainCmdKeys = \['帮助', '菜单', '主菜单', 'help', 'h'\]/.test(SRC) && /if \(isMainCmd\) tries\.push\(\{ root: true, name \}\)/.test(SRC))

// 本轮（2026-11-18「又生成不了了」）稳定身份 id + module/parent 表单兜底契约
ok('A13 menuChildrenAsKeyboardButtons 支持 id 定位（editingId/selectedId 稳定身份）',
  /if \(!target && locate && locate\.id\) target = findMenuNode\(nodes, String\(locate\.id\)\)/.test(SRC))
ok('A14 menuChildrenAsKeyboardButtons 支持 module / parent 表单兜底（深搜，不漏嵌套模块）',
  /locate && locate\.module/.test(SRC) && /locate && locate\.parent/.test(SRC) && /walkM\(nodes\)/.test(SRC))
ok('A15 fillKeyboardFromMenu 把 editingId / selectedId / module / parent 都加入 tries',
  /tries\.push\(\{ id: editingId, name \}\)/.test(SRC) &&
  /tries\.push\(\{ id: selId, name \}\)/.test(SRC) &&
  /tries\.push\(\{ parent: fParent, name \}\)/.test(SRC) &&
  /tries\.push\(\{ module: fModule, name \}\)/.test(SRC))
ok('A16 root 定位排在 parent/module 表单兜底之前（编辑「帮助」不被二级节点抢走）',
  (() => {
    const f = SRC.indexOf('fillKeyboardFromMenu() {')
    const seg = SRC.slice(f, SRC.indexOf('let btns', f))
    return seg.indexOf('root: true, name') < seg.indexOf('parent: fParent') &&
      seg.indexOf('root: true, name') < seg.indexOf('module: fModule')
  })())
// 本轮（2026-11-18 菜单视图两列/生成三列不一致）修复契约
ok('A17 生成列数读菜单视图同源配置 menuCols()，不再写死 3 列',
  /typeof \(this as any\)\.menuCols === 'function'[\s\S]{0,120}?Number\(\(this as any\)\.menuCols\(\)\)/.test(SRC) &&
  !/for \(let i = 0; i < btns\.length; i \+= 3\)/.test(SRC) &&
  /i \+= cols/.test(SRC))
// 列数钳制已提取到共享纯函数 menuBtnsToKbRows（「从菜单生成」与「确认同步」共用真源）
ok('A18 列数做 5 行硬上限提升（与后端 resolveSubmenuCols 同口径）',
  /Math\.ceil\(count \/ cols\) > 5/.test(SRC) && /cols\+\+/.test(SRC) &&
  /menuBtnsToKbRows\(btns, wantCols\)/.test(SRC))
ok('A19 非法列数回退 3、成功提示带实际列数',
  /wantCols === 1 \|\| wantCols === 2 \|\| wantCols === 3\) \? wantCols : 3/.test(SRC) &&
  /个子按钮按[\s\S]{0,40}列生成键盘/.test(SRC))

// ── B. 纯函数真跑 ──────────────────────────────────────
console.log('\n-- B. menuChildrenAsKeyboardButtons 真跑')
// 构造真源 mods：父模块「趋吉避凶」+ 5 个嵌套子模块（parent=父 id），1 个 group
const MODS = [
  { id: 'quji', name: '趋吉避凶', userModule: true, cmdName: '趋吉避凶', commands: [] },
  { id: 'm_astro', name: '星座助手', userModule: true, parent: 'quji', cmdName: '星座助手', commands: [] },
  { id: 'm_dream', name: '周公解梦', userModule: true, parent: 'quji', cmdName: '周公解梦', commands: [] },
  { id: 'm_almanac', name: '黄历查询', userModule: true, parent: 'quji', cmdName: '', commands: [] },
  { id: 'm_num', name: '号码吉凶', userModule: true, parent: 'quji', cmdName: '号码吉凶', commands: [] },
  { id: 'm_zodiac', name: '生肖运馆', userModule: true, parent: 'quji', cmdName: '生肖运馆', commands: [] }
]
const run = loaded.menuChildrenAsKeyboardButtons
const byName = run(MODS, { pathKey: '', name: '趋吉避凶' })
ok('B1 按命令名定位父节点取到 5 个子按钮', !!byName && byName.length === 5, JSON.stringify(byName))
ok('B2 子按钮 data 为子模块真口令（非父 id quji）',
  !!byName && byName.map(b => b.data).join(',') === '星座助手,周公解梦,黄历查询,号码吉凶,生肖运馆',
  byName && byName.map(b => b.data).join(','))
ok('B3 未设 cmdName 的子模块回退模块名（黄历查询）',
  !!byName && byName[2].data === '黄历查询', byName && byName[2].data)
ok('B4 label 用子模块显示名',
  !!byName && byName[0].label === '星座助手', byName && byName[0].label)
ok('B5 按钮类型=2 指令、enter=true',
  !!byName && byName.every(b => b.type === 2 && b.enter === true))
const none = run(MODS, { pathKey: '', name: '不存在的按钮' })
ok('B6 定位不到返回 null（fail-closed，不编造）', none === null, JSON.stringify(none))

// 2026-11-18 用户截图：内置模块 name 带 emoji、无 cmdName（真库 menu_dream 等），
// label 必须保留 emoji 显示名、data 必须是去 emoji 的真口令，绝不能对调。
const BUILTIN_MODS = [
  { id: 'quji', name: '趋吉避凶', commands: [] },
  { id: 'menu_dream', name: '🔮 周公解梦', parent: 'quji', commands: [] },
  { id: 'menu_number', name: '🔢 号码吉凶', parent: 'quji', commands: [] },
  { id: 'menu_lunar', name: '📅 黄历查询', parent: 'quji', commands: [] },
  { id: 'menu_constellation', name: '星座助手', cmdName: '星座助手', parent: 'quji', commands: [] }
]
const bi = run(BUILTIN_MODS, { pathKey: '', name: '趋吉避凶' })
ok('B8 内置模块 name 带 emoji 无 cmdName：label=显示名、data=去 emoji 口令（不再对调）',
  !!bi && bi[0].label === '🔮 周公解梦' && bi[0].data === '周公解梦' &&
  bi[1].label === '🔢 号码吉凶' && bi[1].data === '号码吉凶' &&
  bi[2].label === '📅 黄历查询' && bi[2].data === '黄历查询',
  bi && JSON.stringify(bi.map(b => ({ label: b.label, data: b.data }))))
ok('B9 自建模块 name 无 emoji：label=data=模块名（幂等，不误伤）',
  !!bi && bi[3].label === '星座助手' && bi[3].data === '星座助手',
  bi && JSON.stringify(bi[3]))

// 主菜单「帮助」：root 定位取根级一级按钮（真源=buildMenuView 根 nodes）
const ROOT_MODS = [
  { id: 'menu_news', name: '📰 新闻头条', commands: [] },
  { id: 'menu_help', name: '📖 使用说明', commands: [] },
  { id: 'menu_dream', name: '🔮 周公解梦', commands: [] },
  { id: 'quji', name: '趋吉避凶', commands: [] },
  { id: 'menu_dream2', name: '🔮 周公解梦2', parent: 'quji', commands: [] }
]
const rb = run(ROOT_MODS, { root: true, name: '帮助' })
ok('B10 root 定位返回根级一级按钮（不局限某下钻节点）',
  !!rb && rb.length >= 3 && rb.length <= 15, rb && String(rb.length))
ok('B11 root 按钮 label 保留 emoji 显示名、data 为去 emoji 口令',
  !!rb && rb.some(b => b.label === '📰 新闻头条' && b.data === '新闻头条') &&
  rb.some(b => b.label === '🔮 周公解梦' && b.data === '周公解梦'),
  rb && JSON.stringify(rb.map(b => ({ label: b.label, data: b.data }))))

// 本轮：name≠label（命令口令 ≠ 菜单显示名）时 name 定位落空 → 靠 id / parent / module 兜底
const NAME_LABEL_MODS = [
  { id: 'mg', name: '🌸 花园与本机', commands: [] },
  { id: 'm_game', name: '🌻 花园游戏', parent: 'mg', commands: [] },
  // 显示名带 emoji，但编辑命令的口令叫「签到」（name≠label）：name 定位必落空
  { id: 'm_sign', name: '📋 签到', parent: 'm_game', cmdName: '', commands: [] }
]
const idGot = run(NAME_LABEL_MODS, { id: 'm_game' })
ok('B12 按 id 精确定位节点取子按钮（name≠label 也能生成）',
  !!idGot && idGot.length === 1 && idGot[0].data === '签到', JSON.stringify(idGot))
const parentGot = run(NAME_LABEL_MODS, { parent: '🌻 花园游戏', name: '签到' })
ok('B13 按 parent 表单字段定位父节点取子按钮',
  !!parentGot && parentGot.length === 1 && parentGot[0].data === '签到', JSON.stringify(parentGot))
const moduleGot = run(NAME_LABEL_MODS, { module: 'm_game' })
ok('B14 按 module 表单字段深搜定位节点（含被嵌套节点）取子按钮',
  !!moduleGot && moduleGot.length === 1 && moduleGot[0].data === '签到', JSON.stringify(moduleGot))
ok('B15 custom 伪模块不触发 module 兜底（fail-closed，不编造）',
  run(NAME_LABEL_MODS, { module: 'custom' }) === null, JSON.stringify(run(NAME_LABEL_MODS, { module: 'custom' })))

// 超限截断：造 18 个子模块
const MANY = [{ id: 'p', name: '父', commands: [] }]
for (let i = 0; i < 18; i++) MANY.push({ id: 'c' + i, name: '子' + i, parent: 'p', cmdName: '子' + i, commands: [] })
const capped = run(MANY, { pathKey: '', name: '父' })
ok('B7 超过 15 个按钮截断到 15（QQ 硬上限）', !!capped && capped.length === 15, capped && String(capped.length))

// ── C. fillKeyboardFromMenu / previewKeyboard 真跑 ─────
console.log('\n-- C. 方法真跑')
function extractMethod(name, src) {
  const re = new RegExp('async\\s+' + name + '\\s*\\(|\\n\\s*' + name + '\\s*\\(')
  const m = re.exec(src)
  if (!m) return null
  const open = src.indexOf('{', m.index)
  let depth = 0, i = open
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') { depth--; if (depth === 0) break }
  }
  return src.slice(open + 1, i)
}
function mkCtx(kbRows, navPath) {
  const history = []
  const notices = []
  const c = {
    data: {
      modules: MODS, navPath: navPath || ['quji'], selectedPathKey: '',
      editingName: '趋吉避凶', form: { name: '趋吉避凶' }, kbRows: kbRows || []
    },
    setData(p) { Object.assign(this.data, p) },
    showResult(t, type, lines) { history.push({ t, type, lines }) },
    // 弹窗内即时反馈（本轮修复：showResult 被 fixed 遮罩挡住，改用 editorNotice）
    editorNotice(type, title, lines) {
      this.setData({ editorNotice: { type, title, lines } })
      notices.push({ t: title, type, lines })
    },
    collectKeyboard() {
      const valid = (this.data.kbRows || []).filter(r => (r.buttons || []).some(b => b.label && b.label.trim()))
      return valid.length ? { content: { rows: valid } } : null
    },
    _history: history, _notices: notices
  }
  return c
}
// 把 Page 方法体当 TS 转译（`{...}` 体直接包进 function；previewKeyboard 单独加 async）
const tsBody = (body, isAsync) => esbuild.transformSync((isAsync ? 'async ' : '') + 'function __m(){' + body + '}', { loader: 'ts', format: 'cjs' }).code
// 列数钳制真源 menuBtnsToKbRows 被 fillKeyboardFromMenu 调用：抽取后注入 harness
function grabFn(name, source) {
  const TS = require(path.join(ROOT, 'desktop/node_modules/typescript'))
  const text = source || SRC
  const sf = TS.createSourceFile('commands.tsx', text, TS.ScriptTarget.Latest, true, TS.ScriptKind.TSX)
  let found = null
  const walk = (n) => {
    if (!found && TS.isFunctionDeclaration(n) && n.name && n.name.getText(sf) === name) { found = n; return }
    TS.forEachChild(n, walk)
  }
  walk(sf)
  if (!found) throw new Error('未找到函数 ' + name)
  return found.getText(sf)
}
const menuRowsJS = esbuild.transformSync(grabFn('menuBtnsToKbRows'), { loader: 'ts', format: 'cjs' }).code
const menuRowsFn = new Function(menuRowsJS + '\nreturn menuBtnsToKbRows')()
// 统一构造 fillKeyboardFromMenu 可执行体：共享列数真源 menuBtnsToKbRows 必须注入
function buildFill(fillJS, children) {
  return new Function('menuChildrenAsKeyboardButtons', 'menuBtnsToKbRows',
    fillJS + '\nreturn __m;')(children, menuRowsFn)
}
const fillJS = tsBody(extractMethod('fillKeyboardFromMenu', SRC) || '')
const fillFn = buildFill(fillJS, run)
const c1 = mkCtx([])
const n = fillFn.call(c1)
ok('C1 fillKeyboardFromMenu 生成 5 个按钮', n === 5, String(n))
ok('C2 kbRows 按 3 列补齐成 2 行', c1.data.kbRows.length === 2 && c1.data.kbRows[0].buttons.length === 3, JSON.stringify(c1.data.kbRows.length))
ok('C3 第一行 data 正确', c1.data.kbRows[0].buttons.map(b => b.data).join(',') === '星座助手,周公解梦,黄历查询')
ok('C3b 成功反馈写进弹窗内 editorNotice（不再用被遮挡的 showResult）',
  c1._notices.some(x => /已从菜单生成键盘/.test(x.t)) && c1._history.length === 0,
  JSON.stringify(c1._notices))

// 本轮核心修复：navPath 末段为对象 {moduleId,key,label} 时也能定位（openL1/openGroup 遗留形态）
const cObj = mkCtx([], [{ moduleId: 'quji', key: '', label: '趋吉避凶' }])
const nObj = fillFn.call(cObj)
ok('C3c navPath 末段为对象时仍能生成 5 个按钮', nObj === 5 && cObj.data.kbRows.length === 2, String(nObj) + ' rows=' + cObj.data.kbRows.length)

// 定位彻底落空时给出弹窗内错误提示（不再静默无反应）
const cMiss = mkCtx([], [])
cMiss.data.form = { name: '一个不存在的命令' }
cMiss.data.editingName = '一个不存在的命令'
const nMiss = fillFn.call(cMiss)
ok('C3d 定位落空时返回 0 且弹窗内有「无法生成」提示（非静默）',
  nMiss === 0 && cMiss._notices.some(x => /无法生成/.test(x.t)),
  String(nMiss) + ' ' + JSON.stringify(cMiss._notices))

// 生成函数抛异常时捕获并给弹窗内提示（避免静默）
const cThrow = mkCtx([])
const fillJSThrow = tsBody(extractMethod('fillKeyboardFromMenu', SRC) || '')
const fillFnThrow = buildFill(fillJSThrow, () => { throw new Error('boom') })
const nThrow = fillFnThrow.call(cThrow)
ok('C3e 生成异常被捕获并给弹窗提示（非静默崩溃）',
  nThrow === 0 && cThrow._notices.some(x => /生成异常/.test(x.t)),
  String(nThrow) + ' ' + JSON.stringify(cThrow._notices))

// 本轮核心：编辑「帮助」主菜单命令，前面定位落空 → root 兜底生成一级按钮
const cHelp = mkCtx([], [])
cHelp.data.modules = ROOT_MODS
cHelp.data.form = { name: '帮助', aliases: 'help,h' }
cHelp.data.editingName = '帮助'
const nHelp = fillFn.call(cHelp)
ok('C3f 编辑「帮助」主菜单命令：root 兜底生成成功（不再报「无法生成」）',
  nHelp > 0 && !cHelp._notices.some(x => /无法生成/.test(x.t)),
  String(nHelp) + ' ' + JSON.stringify(cHelp._notices))
ok('C3g 「帮助」生成的键盘含 main 按钮 label/data 对（emoji 显示名/去 emoji 口令）',
  cHelp.data.kbRows.some(r => r.buttons.some(b => b.label === '📰 新闻头条' && b.data === '新闻头条')),
  JSON.stringify(cHelp.data.kbRows.map(r => r.buttons.map(b => [b.label, b.data]))))

// 本轮核心：列数跟随菜单视图配置（menuCols）——用户设两列，生成也两列。
// mkCtx 默认无 menuCols 方法 ⇒ 生产代码回退 3 列（上面 C1/C2 已覆盖）。
// 这里注入 menuCols 模拟用户在菜单视图设的列数。
function withCols(cols) {
  const c = mkCtx([], [])
  c.menuCols = () => cols
  return c
}
const cTwo = withCols(2)
const nTwo = fillFn.call(cTwo)
ok('C7 菜单视图设两列时，从菜单生成也按 2 列补齐（不再写死三列）',
  nTwo === 5 && cTwo.data.kbRows.length === 3 &&
  cTwo.data.kbRows.every(r => r.buttons.length === 2) &&
  cTwo.data.kbRows[0].buttons.map(b => b.data).join(',') === '星座助手,周公解梦',
  JSON.stringify(cTwo.data.kbRows.map(r => r.buttons.map(b => b.data))))
ok('C7b 两列成功提示带实际列数（与菜单视图一致）',
  cTwo._notices.some(x => /按 2 列生成键盘/.test(x.t || '') ||
    (x.lines && x.lines.join('').indexOf('2 列生成键盘') >= 0)),
  JSON.stringify(cTwo._notices))
const cOne = withCols(1)
const nOne = fillFn.call(cOne)
ok('C8 单列时按 1 列补齐成 5 行（5 钮 ≤5 行，不提升）',
  nOne === 5 && cOne.data.kbRows.length === 5 &&
  cOne.data.kbRows.every(r => r.buttons.length === 1),
  JSON.stringify(cOne.data.kbRows.map(r => r.buttons.length)))
// 造 11 个子按钮：1 列会 11 行 > 5 ⇒ 提升到 3 列（ceil(11/3)=4 行）
const MANY11 = [{ id: 'p11', name: '父11', commands: [] }]
for (let i = 0; i < 11; i++) MANY11.push({ id: 'k' + i, name: '子' + i, parent: 'p11', cmdName: '子' + i, commands: [] })
const cBump = withCols(1)
cBump.data.modules = MANY11
cBump.data.form = { name: '父11' }
cBump.data.editingName = '父11'
const nBump = fillFn.call(cBump)
ok('C9 单列但按钮超 5 行时自动提升到 3 列（QQ 5 行硬上限）',
  nBump === 11 && cBump.data.kbRows.length === 4 &&
  cBump.data.kbRows.every(r => r.buttons.length === 3),
  JSON.stringify({ n: nBump, rows: cBump.data.kbRows.length, cols: cBump.data.kbRows[0] && cBump.data.kbRows[0].buttons.length }))
const cBad = withCols(99)
const nBad = fillFn.call(cBad)
ok('C10 非法列数（99）回退 3 列',
  nBad === 5 && cBad.data.kbRows.length === 2 && cBad.data.kbRows[0].buttons.length === 3,
  JSON.stringify(cBad.data.kbRows.map(r => r.buttons.length)))

const prevJS = tsBody(extractMethod('previewKeyboard', SRC) || '', true)
// previewKeyboard 依赖 this.fillKeyboardFromMenu / this.collectKeyboard / callAuto
const prevFn = new Function('callAuto', prevJS + '\nreturn __m;')(async () => ({ ok: true }))
const c2 = mkCtx([])
c2.fillKeyboardFromMenu = function () { return fillFn.call(this) }
;(async () => {
  await prevFn.call(c2)
  ok('C4 键盘空时 previewKeyboard 先生成填入，不误报「暂无按钮」',
    c2.data.kbRows.length === 2 && c2._notices.some(h => /已从菜单生成键盘/.test(h.t)), JSON.stringify(c2._notices))
  ok('C5 生成后提示再次点击校验', c2._notices.some(h => h.lines && h.lines.join('').includes('再次点击')), JSON.stringify(c2._notices))

  // 键盘已有内容时：不再生成，走校验（用 callAuto 计数）
  let calls = 0
  const prevFn2 = new Function('callAuto', prevJS + '\nreturn __m;')(async () => { calls++; return { ok: true, data: { validation: { ok: true, rows: 1, buttons: 3 } } } })
  const c3 = mkCtx([{ _id: 'r0', buttons: [{ label: 'A', data: 'A', type: 2 }, { label: 'B', data: 'B', type: 2 }, { label: '', data: '', type: 2 }] }])
  c3.fillKeyboardFromMenu = function () { throw new Error('不应再次生成') }
  await prevFn2.call(c3)
  ok('C6 键盘非空时走 button/preview 校验（不重复生成）', calls === 1 && c3._notices.some(h => /键盘结构合法/.test(h.t)), JSON.stringify(c3._notices))

  // ── D. 变异翻红 ──────────────────────────────────────
  console.log('\n-- D. 变异翻红')
  const mutant = SRC.replace("data = String((mod && String(mod.cmdName || '').trim()) || labelOf(modName) || label || '')",
    "data = String(n.id || '')")
  ok('D1 变异源码确实改变', mutant !== SRC)
  const loadedMutant = loadFns(mutant)
  const bad = loadedMutant.menuChildrenAsKeyboardButtons(MODS, { pathKey: '', name: '趋吉避凶' })
  ok('D2 变异后 data 变成节点 id（B2 翻红）', !!bad && bad[0].data === 'm_astro', bad && bad[0].data)

  // 本轮核心修复变异：label/data 换回旧的对调实现 → B8 翻红
  const mutantSwap = SRC
    .replace("      label = modName || label\n", "      label = label\n")
    .replace("data = String((mod && String(mod.cmdName || '').trim()) || labelOf(modName) || label || '')",
      "data = String((mod && (String(mod.cmdName || '').trim() || mod.name)) || label || '')")
  ok('D7 label/data 对调变异确实改变', mutantSwap !== SRC)
  const loadedSwap = loadFns(mutantSwap)
  const sw = loadedSwap.menuChildrenAsKeyboardButtons(BUILTIN_MODS, { pathKey: '', name: '趋吉避凶' })
  ok('D8 换回旧实现后内置模块 label/data 对调（B8 翻红）',
    !!sw && sw[0].label === '周公解梦' && sw[0].data === '🔮 周公解梦',
    sw && JSON.stringify(sw[0]))

  // 本轮主菜单修复变异：去掉 root 定位 → B10/C3f 翻红
  const mutantRoot = SRC.replace("if (locate && locate.root === true) return buildBtns(nodes)",
    "if (locate && locate.root === true) return null")
  ok('D9 去 root 定位变异确实改变', mutantRoot !== SRC)
  const loadedNoRoot = loadFns(mutantRoot)
  const nr = loadedNoRoot.menuChildrenAsKeyboardButtons(ROOT_MODS, { root: true, name: '帮助' })
  ok('D10 去掉 root 定位后「帮助」生成落空（B10/C3f 翻红）', nr === null, JSON.stringify(nr))

  // 变异：去掉主菜单识别 → 编辑「帮助」不再追加 root，生成落空（C3f 翻红）
  const mutantMain = SRC.replace("if (isMainCmd) tries.push({ root: true, name })", "/* 变异：不识别主菜单 */")
  ok('D11 去主菜单识别变异确实改变', mutantMain !== SRC)
  const fillMainJS = tsBody(extractMethod('fillKeyboardFromMenu', mutantMain) || '')
  const fillMainFn = buildFill(fillMainJS, run)
  const cHelpBad = mkCtx([], [])
  cHelpBad.data.modules = ROOT_MODS
  cHelpBad.data.form = { name: '帮助', aliases: 'help,h' }
  cHelpBad.data.editingName = '帮助'
  const nHelpBad = fillMainFn.call(cHelpBad)
  ok('D12 去掉主菜单识别后「帮助」生成落空（C3f 翻红）',
    nHelpBad === 0 && cHelpBad._notices.some(x => /无法生成/.test(x.t)),
    String(nHelpBad) + ' ' + JSON.stringify(cHelpBad._notices))

  // 本轮修复变异：对象末段兼容被去掉 → 对象 navPath 定位落空（C3c 翻红）
  const mutantObj = SRC.replace("? last\n        : String((last && (last.pathKey || last.key || last.moduleId || last.id)) || '')",
    "? last\n        : ''")
  ok('D3 对象末段兼容变异确实改变', mutantObj !== SRC)
  const fillObjJS = tsBody(extractMethod('fillKeyboardFromMenu', mutantObj) || '')
  const fillObjFn = buildFill(fillObjJS, run)
  const cObjBad = mkCtx([], [{ moduleId: 'quji', key: '', label: '趋吉避凶' }])
  // 编辑子命令时 form.name ≠ 节点名，此时只能靠 navPath 末段定位（对象形态）
  cObjBad.data.form = { name: '星座运势' }
  cObjBad.data.editingName = '星座运势'
  const nObjBad = fillObjFn.call(cObjBad)
  ok('D4 去掉对象末段兼容后对象 navPath 生成落空（C3c 翻红）', nObjBad === 0, String(nObjBad))

  // 本轮修复变异：成功反馈换回 showResult → editorNotice 不再有成功提示（C3b 翻红）
  const mutantNotice = SRC.replace("this.editorNotice('success', '已从菜单生成键盘',", "this.showResult('已从菜单生成键盘',")
  ok('D5 editorNotice 变异确实改变', mutantNotice !== SRC)
  const fillNoticeJS = tsBody(extractMethod('fillKeyboardFromMenu', mutantNotice) || '')
  const fillNoticeFn = buildFill(fillNoticeJS, run)
  const cNoticeBad = mkCtx([])
  fillNoticeFn.call(cNoticeBad)
  ok('D6 换回 showResult 后弹窗内无成功提示（C3b 翻红）',
    !cNoticeBad._notices.some(x => /已从菜单生成键盘/.test(x.t)) && cNoticeBad._history.some(x => /已从菜单生成键盘/.test(x.t)),
    JSON.stringify({ notices: cNoticeBad._notices, history: cNoticeBad._history }))

  // 本轮修复变异：去掉 id 定位 → B12 翻红
  const mutantId = SRC.replace("if (!target && locate && locate.id) target = findMenuNode(nodes, String(locate.id))", "/* 变异：去 id 定位 */")
  ok('D13 去 id 定位变异确实改变', mutantId !== SRC)
  const loadedNoId = loadFns(mutantId)
  ok('D14 去掉 id 定位后 name≠label 命令生成落空（B12 翻红）',
    loadedNoId.menuChildrenAsKeyboardButtons(NAME_LABEL_MODS, { id: 'm_game' }) === null,
    JSON.stringify(loadedNoId.menuChildrenAsKeyboardButtons(NAME_LABEL_MODS, { id: 'm_game' })))

  // 本轮修复变异：root 排到 parent/module 之后 → 编辑「帮助」被二级节点抢走（C3f 翻红）
  const mutantOrder = SRC.replace(
    'if (isMainCmd) tries.push({ root: true, name })\n      // 稳定身份兜底',
    '/* 变异：root 后移 */\n      // 稳定身份兜底')
  // 在 tries 末尾（module 之后）补回 root，制造顺序回归
    .replace('if (fModule && fModule !== \'custom\') tries.push({ module: fModule, name })\n      let btns',
      'if (fModule && fModule !== \'custom\') tries.push({ module: fModule, name })\n      if (isMainCmd) tries.push({ root: true, name })\n      let btns')
  ok('D15 root 后移变异确实改变', mutantOrder !== SRC)
  // 顺序回归用「源码契约」判定最稳（C3f 的真跑已用真库 mods 覆盖 root 优先）：
  // root 后移后，A16 的顺序断言应翻红。
  const mutantSeg = mutantOrder.slice(mutantOrder.indexOf('fillKeyboardFromMenu() {'), mutantOrder.indexOf('let btns', mutantOrder.indexOf('fillKeyboardFromMenu() {')))
  ok('D16 root 后移后 A16 顺序契约翻红（root 不再先于 parent/module）',
    !(mutantSeg.indexOf('root: true, name') < mutantSeg.indexOf('parent: fParent') &&
      mutantSeg.indexOf('root: true, name') < mutantSeg.indexOf('module: fModule')),
    JSON.stringify({ root: mutantSeg.indexOf('root: true, name'), parent: mutantSeg.indexOf('parent: fParent') }))

  // 本轮修复变异：列数改回写死 3 → C7（两列）翻红
  const mutantCols = SRC
    .replace("const wantCols = (typeof (this as any).menuCols === 'function') ? Number((this as any).menuCols()) : 3",
      "const wantCols = 3 /* 变异：写死三列 */")
  ok('D17 写死列数变异确实改变', mutantCols !== SRC)
  const fillColsJS = tsBody(extractMethod('fillKeyboardFromMenu', mutantCols) || '')
  const fillColsFn = buildFill(fillColsJS, run)
  const cTwoBad = withCols(2)
  fillColsFn.call(cTwoBad)
  ok('D18 写死三列后设两列仍生成 3 列（C7 翻红）',
    cTwoBad.data.kbRows.length === 2 && cTwoBad.data.kbRows[0].buttons.length === 3,
    JSON.stringify(cTwoBad.data.kbRows.map(r => r.buttons.length)))

  // 本轮修复变异：去掉 5 行提升 → C9（超限提升）翻红
  // 列数钳制已提取到 menuBtnsToKbRows：变异体必须同时重建 helper + fill 方法
  const MUT_CLAUSE = 'while (cols < 3 && Math.ceil(count / cols) > 5 && guard < 4) { cols++; guard++ }'
  const mutantGuard = SRC.replace(MUT_CLAUSE, '/* 变异：去掉行数提升 */')
  ok('D19 去行数提升变异确实改变', mutantGuard !== SRC)
  const mutantRowsJS = esbuild.transformSync(grabFn('menuBtnsToKbRows', mutantGuard), { loader: 'ts', format: 'cjs' }).code
  const mutantRowsFn = new Function(mutantRowsJS + '\nreturn menuBtnsToKbRows')()
  const fillGuardJS = tsBody(extractMethod('fillKeyboardFromMenu', mutantGuard) || '')
  const fillGuardFn = new Function('menuChildrenAsKeyboardButtons', 'menuBtnsToKbRows',
    fillGuardJS + '\nreturn __m;')(run, mutantRowsFn)
  const cBumpBad = withCols(1)
  cBumpBad.data.modules = MANY11
  cBumpBad.data.form = { name: '父11' }
  cBumpBad.data.editingName = '父11'
  fillGuardFn.call(cBumpBad)
  ok('D20 去掉行提升后单列 11 钮生成 11 行（C9 翻红）',
    cBumpBad.data.kbRows.length === 11 && cBumpBad.data.kbRows.every(r => r.buttons.length === 1),
    JSON.stringify({ rows: cBumpBad.data.kbRows.length }))

  // ── E. parseKeyboard 回填保留已保存列数（2026-11-18「保存后 2 列又变 3 列」）──
  console.log('\n-- E. parseKeyboard 回填列数')
  function loadParse(src) {
    const pkBody = extractMethod('parseKeyboard', src)
    const typeIdx = grab(src, 'typeToIdx')
    const objSrc = 'const BTN_TYPE_VALS=[2,0,1];\n' + typeIdx +
      '\nreturn ({ typeToIdx, newEmptyRow(){return {_id:"r",buttons:[]}}, parseKeyboard(kbJson:any){' + pkBody + '} });'
    const js = esbuild.transformSync(objSrc, { loader: 'ts', format: 'cjs' }).code
    return new Function(js)()
  }
  const parseObj = loadParse(SRC)
  const savedKb = (labels) => ({ content: { rows: [{ buttons: labels.map(l => ({
    render_data: { label: l }, action: { data: l, type: 2, permission: { type: 2 }, enter: true }
  })) }] } })
  ok('E1 parseKeyboard 源码不再无条件补齐到 3 列',
    !/while \(btns\.length < 3\) btns\.push/.test(SRC) &&
    /const keep = filled\.length \? Math\.min\(3, btns\.length\) : 1/.test(SRC))
  const pk2 = parseObj.parseKeyboard(savedKb(['新闻头条', '诗词歌赋']))
  ok('E2 已保存 2 列 → 重开编辑器仍是 2 列（不再塞空 3rd 钮）',
    pk2.length === 1 && pk2[0].buttons.length === 2 &&
    pk2[0].buttons.map(b => b.label).join(',') === '新闻头条,诗词歌赋',
    JSON.stringify(pk2[0] && pk2[0].buttons.map(b => b.label)))
  const pk1 = parseObj.parseKeyboard(savedKb(['单钮']))
  ok('E3 已保存 1 列 → 重开仍是 1 列', pk1[0].buttons.length === 1, JSON.stringify(pk1[0].buttons.map(b => b.label)))
  const pk3 = parseObj.parseKeyboard(savedKb(['A', 'B', 'C']))
  ok('E4 已保存 3 列 → 仍是 3 列（不回归）', pk3[0].buttons.length === 3, JSON.stringify(pk3[0].buttons.length))
  const pkEmpty = parseObj.parseKeyboard({ content: { rows: [{ buttons: [] }] } })
  ok('E5 空行仍保留 1 个可编辑槽', pkEmpty[0].buttons.length === 1, JSON.stringify(pkEmpty[0].buttons.length))
  // 变异翻红：换回无条件补齐到 3 → E2/E3 翻红
  const mutantParse = SRC.replace(
    "        const keep = filled.length ? Math.min(3, btns.length) : 1\n        return { _id: 'row_' + ri, buttons: btns.slice(0, keep) }",
    "        while (btns.length < 3) btns.push({ _id: 'x', label: '', data: '', type: 2, typeIdx: 0, perm: 2, style: 0, enter: true })\n        return { _id: 'row_' + ri, buttons: btns.slice(0, 3) }")
  ok('E6 补齐变异确实改变', mutantParse !== SRC)
  const parseBad = loadParse(mutantParse)
  const pk2Bad = parseBad.parseKeyboard(savedKb(['新闻头条', '诗词歌赋']))
  ok('E7 换回补齐到 3 后 2 列变 3 列（E2 翻红）', pk2Bad[0].buttons.length === 3, JSON.stringify(pk2Bad[0].buttons.length))

  console.log('\n======== 结果：' + pass + ' PASS / ' + fail + ' FAIL ========')
  if (fail) { console.log('失败项：\n - ' + fails.join('\n - ')); process.exitCode = 1 }
})().catch(e => { console.error(e); process.exitCode = 1 })
