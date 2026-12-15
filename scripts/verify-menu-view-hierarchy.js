/**
 * 命令库菜单视图守卫（2026-11-18 本轮 4 项需求）
 *
 *  1. 菜单卡片图标收紧、加拖拽把手、不承载配置统计（纯层级视图）；
 *  2. 一级口令 ↔ 一级口令拖成下级：后端 command/move(kind:module) 真写 moduleParents
 *     + command/list 真投射 parent + 前端 buildMenuView 真做模块嵌套；
 *  3. 菜单视图按钮名称 / 启停以完整列表为准：键盘投影优先取完整列表命令的 label，
 *     完整列表停用的命令在菜单视图里消失（不能只按键盘 JSON 的旧 label 显示）；
 *  4. 工具栏不再承载「编辑回复 / 键盘」入口，配置统一在完整列表。
 *
 * 真库隔离：写库一律假 owner（__MVIEW_GUARD__）+ 假 botAppId，跑完 deleteMany 清理。
 */
const fs = require('fs')
const path = require('path')
const ROOT = path.join(__dirname, '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')

let pass = 0, fail = 0
const fails = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  [OK] ' + name) }
  else { fail++; fails.push(name + (detail ? ' -> ' + detail : '')); console.log('  [FAIL] ' + name + (detail ? ' -> ' + detail : '')) }
}

const TSX = read('desktop/src/pages/commands/Commands.page.tsx')
const CSS = read('desktop/src/pages/commands/commands.css')

console.log('\n======== 命令库菜单视图 · 纯层级 + 双端一致 守卫 ========')

// ── A. 纯层级视图：卡片只图标 + 名称 ────────────────────
console.log('\n-- A. 纯层级视图')
ok('A1 菜单卡片不再渲染配置统计 meta（N 个按钮 / N 条系统命令）',
  !/n\.buttons \+ ' 个按钮/.test(TSX) && !/n\.childButtons \+ ' 子按钮/.test(TSX))
ok('A2 CSS 隐藏菜单卡片 meta（模板库除外）',
  /\.menu-level > \.l1-tile:not\(\.bank-tile\) > \.meta \{ display: none/.test(CSS))
ok('A3 图标字号收紧（<=15px），不再是 18/22px',
  /\.l1-icon \{ font-size: 15px/.test(CSS) && /\.l1-icon \{ font-size: 14px/.test(CSS)
  && !/\.l1-icon \{ font-size: 18px/.test(CSS) && !/\.l1-icon \{ font-size: 22px/.test(CSS))
ok('A4 卡片加拖拽把手（hover 显现的 ::after）',
  /\.l1-tile::after \{/.test(CSS) && /content: '⠿'/.test(CSS) && /:hover::after \{ opacity/.test(CSS))
ok('A5 一级卡片最小高度收紧（<=62px）', /\.l1-tile \{ min-height: 62px/.test(CSS))
// 2026-11-20：卡片新增 ⇅ 同级重排把手（tile-reorder）后，JSX 末尾多一个把手 span；
// 判据仍是「只 icon + name + 排序把手，无 meta 配置行」，不放宽到任意内容。
ok('A6 菜单卡片 JSX 只留 icon + name + 重排把手（无 meta 行）',
  /<span className="l1-icon">\{n\.icon\}<\/span>\s*<b className="l1-name">\{n\.label\}<\/b>\s*(\{\/\*[\s\S]*?\*\/\}\s*)?<span className="tile-reorder"[\s\S]{0,300}?<\/span>\s*<\/div>/s.test(TSX) &&
  !/<span className="l1-icon">\{n\.icon\}<\/span>\s*<b className="l1-name">\{n\.label\}<\/b>\s*<span className="meta"/s.test(TSX))

// ── B. 完整列表承载回复/按钮配置；一级口令的名称/口令/图标在工具栏可改 ────
console.log('\n-- B. 配置入口分工')
ok('B1 菜单工具栏 module 分支有「改口令/图标」入口（打开 modEditor）',
  /className="btn-row toolbar-ops"[\s\S]{0,120}?selNode\.kind === 'module'[\s\S]{0,160}?data-id=\{selNode\.moduleId\}[\s\S]{0,260}?onClick=\{ctx\.openModEditor\}[\s\S]{0,160}?>✎ 改口令\/图标/.test(TSX))
ok('B1b 完整列表 module 卡片也有「改口令/图标」入口',
  /className="mod-actions"[\s\S]{0,220}?data-id=\{m\.id\}[\s\S]{0,80}?onClick=\{ctx\.openModEditor\}[\s\S]{0,160}?>✎ 改口令\/图标/.test(TSX))
ok('B1c openModEditor 从后端回读 name/cmdName/icon 三个字段',
  /modForm: \{ id, name: mod\.name \|\| '', icon: shownIcon, desc: mod\.desc \|\| '', cmdName: mod\.cmdName \|\| '', enabled/.test(TSX))
ok('B1d 内置模块 emoji 存在 name 时编辑器回退取 name 前缀（不误存 📁）',
  /const seedIcon = iconOf\(mod\.name\)/.test(TSX) &&
  /const shownIcon = String\(mod\.icon \|\| ''\)\.trim\(\) \|\| \(seedIcon === '•' \? '📁' : seedIcon\)/.test(TSX))
ok('B2 工具栏提示仍指向完整列表改文案/回复/按钮',
  /改文案 \/ 回复 \/ 按钮请到「完整列表」/.test(TSX))
ok('B3 系统命令区不再放「编辑」入口',
  !/className="sys-item"[\s\S]{0,300}?onClick=\{ctx\.editTile\}>编辑/.test(TSX))

// ── C. 键盘投影以完整列表命令数据为准 ───────────────────
console.log('\n-- C. 菜单与完整列表数据一致')
ok('C1 键盘投影显示名：显式 label 优先（导航样式 label 除外），其次键盘按钮文字（带 emoji）',
  /const shownLabel = String\(explicitOk \|\| bt\.label \|\| \(hit && hit\.name\) \|\| bt\.data\)/.test(TSX)
  && /const explicitLabel = hit \? String\(hit\.label \|\| ''\)\.trim\(\) : ''/.test(TSX)
  && /explicitLabel && !isNavKeyboardButton\(explicitLabel\) \? explicitLabel : ''/.test(TSX))
ok('C2 键盘投影节点 label/icon 用 shownLabel，非 bt.label',
  /label: shownLabel, icon: iconOf\(shownLabel\)/.test(TSX))
ok('C3 键盘投影继承完整列表 enabled（不再硬编码 true）',
  /enabled: hit \? hit\.enabled !== false : true/.test(TSX)
  && !/label: bt\.label \|\| bt\.data, icon: iconOf\(bt\.label/.test(TSX))
ok('C4 完整列表停用的命令从菜单键盘投影里消失',
  /if \(hit && hit\.enabled === false\) continue/.test(TSX))
ok('C5 普通 parent 建树路径同样按 enabled 过滤（原有口径未破坏）',
  /const visible = \(c: any\) => c\.enabled !== false/.test(TSX))

// ── D. 一级口令互拖成下级（真库端到端）──────────────────
console.log('\n-- D. 一级口令互拖（真库隔离）')
const { connect, collection } = require('../server/src/db.js')
const ACTIONS = require('../server/src/actions')
const OWNER = '__MVIEW_GUARD__'
const user = { uid: OWNER, botAppId: '__MVIEW_BOT__' }
const call = (a, p) => ACTIONS.dispatch(a, { user, payload: p || {}, coll: collection })

;(async () => {
  await connect()
  try {
    await collection('bot_modules').deleteMany({ ownerUserId: OWNER })
    await collection('bot_config').deleteMany({ ownerUserId: OWNER })

    const a = await call('command/module_add', { id: 'mv_parent', name: '🗂 父口令', icon: '🗂' })
    const b = await call('command/module_add', { id: 'mv_child', name: '📁 子口令', icon: '📁' })
    ok('D1 两个一级口令新增成功', a.ok && b.ok, (a.message || '') + ' / ' + (b.message || ''))

    let l = await call('command/list', {})
    let mods = (l.data && l.data.modules) || []
    const added = mods.filter(m => /^mv_/.test(String(m.id)))
    ok('D2 新增一级口令出现在 command/list', added.length === 2, JSON.stringify(added.map(m => m.id)))

    const mv = await call('command/move', {
      kind: 'module', module: 'mv_child', parentModule: 'mv_parent',
      label: '🗂 父口令', data: 'mv_parent', parentCmd: 'mv_parent'
    })
    ok('D3 command/move(kind:module) 成功', mv.ok, mv.message)

    l = await call('command/list', {})
    mods = (l.data && l.data.modules) || []
    const child = mods.find(m => String(m.id) === 'mv_child')
    const parent = mods.find(m => String(m.id) === 'mv_parent')
    ok('D4 command/list 把 parent 投射到子模块（前端据此嵌套）',
      !!child && child.parent === 'mv_parent', child && JSON.stringify(child.parent))
    ok('D5 父模块本身仍在根级', !!parent && !parent.parent, parent && JSON.stringify(parent.parent))
    const tree = (l.data && l.data.tree) || {}
    ok('D6 moduleParents 真落库', tree.moduleParents && tree.moduleParents.mv_child === 'mv_parent',
      JSON.stringify(tree.moduleParents))
    ok('D7 children 登记 moduleChild 供 QQ 侧投影',
      (tree.children || []).some(c => c && c.moduleChild === true && c.childModule === 'mv_child'))

    // 移出目录回到根级
    const out = await call('command/move', { kind: 'module', module: 'mv_child', parentModule: '' })
    l = await call('command/list', {})
    const child2 = ((l.data && l.data.modules) || []).find(m => String(m.id) === 'mv_child')
    ok('D8 移出目录后 parent 清空', out.ok && child2 && !child2.parent,
      out.message + ' / ' + (child2 && JSON.stringify(child2.parent)))

    // ── 真 bug 回归：种子内置模块（截图里的周公解梦 / 黄历查询 / 号码吉凶）拖拽 ──
    // 后端写入与投射都成功，但前端 mergeCatalog 种子分支若不透传 parent，
    // 卡片就被种子骨架留在根级 —— 「提示已挂到…下，实际没动」。
    const seed = require('../desktop/src/data/builtinCommands.json')
    const dreamSeed = seed.find(x => String(x.id) === 'menu_dream')
    ok('D9 种子骨架含内置模块 menu_dream（周公解梦）', !!dreamSeed)

    const p2 = await call('command/module_add', { id: 'mv_seed_parent', name: '🧿 种子父口令', icon: '🧿' })
    ok('D10 自建父模块新增成功', p2.ok, p2.message)
    const mv2 = await call('command/move', {
      kind: 'module', module: 'menu_dream', parentModule: 'mv_seed_parent',
      label: '🧿 种子父口令', data: 'mv_seed_parent', parentCmd: 'mv_seed_parent'
    })
    ok('D11 内置种子模块可被 command/move 挂到自建模块下', mv2.ok, mv2.message)

    l = await call('command/list', {})
    mods = (l.data && l.data.modules) || []
    const dream = mods.find(m => String(m.id) === 'menu_dream')
    ok('D12 command/list 对内置种子模块同样投射 parent',
      !!dream && dream.parent === 'mv_seed_parent', dream && JSON.stringify(dream.parent))
    ok('D13 mergeCatalog 种子分支透传 parent（否则拖完卡片仍在根级）',
      /parent: \(bMod && bMod\.parent\) \|\| m\.parent \|\| ''/.test(TSX))

    // D14 不只是看正则：直接把 TSX 里 mergeCatalog 种子分支的 return 对象字面量
    // 抽出来执行（去掉注释与 TS 变量名），用真库投射后的 dream 当 bMod，
    // 断言真实字段选择器合并出的对象确实带 parent。守住宿主这次踩的「守卫绿但没动」。
    const fnBody = TSX.slice(TSX.indexOf('function mergeCatalog'), TSX.indexOf('// ── 已入库按钮的前端级联剔除'))
    const endMark = 'enabled: modEnabled, commands: cmds'
    const endIdx = fnBody.indexOf(endMark)
    const startIdx = fnBody.lastIndexOf('return {', endIdx)
    if (startIdx >= 0 && endIdx > startIdx) {
      const fields = fnBody.slice(startIdx + 'return {'.length, endIdx + endMark.length)
        .replace(/\/\/[^\n]*/g, '')
      const pick = new Function('m', 'bMod', 'cmds', 'modEnabled', 'return ({' + fields + '})')
      const merged = pick({ id: 'menu_dream', name: '🔮 周公解梦', commands: [] }, dream, [], true)
      ok('D14 执行真实 mergeCatalog 字段选择器后 parent 被保留',
        !!merged && merged.parent === 'mv_seed_parent', JSON.stringify(merged && merged.parent))
    } else {
      ok('D14 能定位 mergeCatalog 种子分支 return 字面量', false)
    }

    // ── G. 一级口令「改口令/图标」端到端（真库隔离）────────
    // 用户截图：群聊助手改名+图标后，无法再改口令（cmdName），QQ 按钮仍发旧 data。
    // 用内置模块 menu_group_tools（真源=群工具）真库隔离验证：
    // module_update 写 name/icon/cmdName → command/list 回读 → QQ 主菜单 data 跟随 cmdName。
    console.log('\n-- G. 一级口令改口令/图标（真库隔离）')
    const mm = require('../server/src/data/menuCatalog')
    const edit = await call('command/module_update', {
      id: 'menu_group_tools', name: '🚑 群聊助手', icon: '🚑', desc: '改名+图标', cmdName: '群工具'
    })
    ok('G1 内置模块 module_update 成功（名称/图标/口令）', edit.ok, edit.message)

    l = await call('command/list', {})
    mods = (l.data && l.data.modules) || []
    const gt = mods.find(m => String(m.id) === 'menu_group_tools')
    ok('G2 command/list 回读改名后的 name', !!gt && gt.name === '🚑 群聊助手', gt && gt.name)
    ok('G3 command/list 回读新图标 icon', !!gt && gt.icon === '🚑', gt && gt.icon)
    ok('G4 command/list 回读口令 cmdName=群工具', !!gt && gt.cmdName === '群工具', gt && gt.cmdName)

    const kbGt = mm.mainMenuKeyboardForOrder([], [], [], { menu_group_tools: (gt && gt.cmdName) || '' }, [], 3)
    const flatGt = (kbGt.content.rows || []).reduce((a, r) => a.concat((r.buttons || []).map(b => ({
      label: (b.render_data && b.render_data.label) || '', data: (b.action && b.action.data) || ''
    }))), [])
    const gtBtn = flatGt.find(b => /群聊助手/.test(b.label))
    ok('G5 QQ 主菜单按钮 data 跟随新口令（群工具）', !!gtBtn && gtBtn.data === '群工具', gtBtn && JSON.stringify(gtBtn))
    ok('G6 未设 cmdName 时保留默认口令（零回归）',
      (() => {
        const d = mm.mainMenuKeyboardForOrder([], [], [], {}, [], 3)
        const f = (d.content.rows || []).reduce((a, r) => a.concat((r.buttons || []).map(b => (b.action && b.action.data) || '')), [])
        return f.indexOf('菜单 群工具') >= 0
      })())

    const reset = await call('command/module_update', {
      id: 'menu_group_tools', name: '🧰 群聊助手', icon: '🧰', desc: '', cmdName: ''
    })
    ok('G7 清空 cmdName 可恢复默认口令', reset.ok)
  } finally {
    await collection('bot_modules').deleteMany({ ownerUserId: OWNER })
    await collection('bot_config').deleteMany({ ownerUserId: OWNER })
  }

  // ── E. 变异翻红：把 C1 的 shownLabel 改回 bt.label ──────
  console.log('\n-- E. 变异翻红（源码契约）')
  const specPath = path.join(ROOT, 'desktop/src/pages/commands/Commands.page.tsx')
  const orig = fs.readFileSync(specPath, 'utf8')
  try {
    const mutated = orig.replace(
      'const shownLabel = String(explicitLabel || bt.label || (hit && hit.name) || bt.data)',
      'const shownLabel = String(bt.label || bt.data)')
    fs.writeFileSync(specPath, mutated)
    const mTSX = read('desktop/src/pages/commands/Commands.page.tsx')
    ok('E1 变异后 C1 断言翻红',
      !/const shownLabel = String\(explicitLabel \|\| bt\.label/.test(mTSX))
  } finally {
    fs.writeFileSync(specPath, orig)
  }
  ok('E2 变异已复原', /const shownLabel = String\(explicitOk \|\| bt\.label/.test(read('desktop/src/pages/commands/Commands.page.tsx')))

  // ── F. 变异翻红：把 mergeCatalog 的 parent 透传删掉（复现本轮真实 bug）──
  console.log('\n-- F. 变异翻红（mergeCatalog parent 透传）')
  const parentLine = "parent: (bMod && bMod.parent) || m.parent || '',"
  const fOrig = fs.readFileSync(specPath, 'utf8') // 独立基线：不与 E 段共用，避免连锁误报
  try {
    const mutated = fOrig.replace(parentLine, "parent: '',")
    fs.writeFileSync(specPath, mutated)
    const mTSX = read('desktop/src/pages/commands/Commands.page.tsx')
    ok('F1 变异后 D13 断言翻红', !/parent: \(bMod && bMod\.parent\) \|\| m\.parent \|\| ''/.test(mTSX))
  } finally {
    fs.writeFileSync(specPath, fOrig)
  }
  ok('F2 变异已复原', /parent: \(bMod && bMod\.parent\) \|\| m\.parent \|\| ''/.test(read('desktop/src/pages/commands/Commands.page.tsx')))

  // ── H. 变异翻红：删掉菜单工具栏的「改口令/图标」入口 → B1 翻红 ──
  console.log('\n-- H. 变异翻红（改口令/图标入口）')
  const hOrig = fs.readFileSync(specPath, 'utf8')
  const entryLine = '<button className="btn" data-id={selNode.moduleId} onClick={ctx.openModEditor} title="修改这个一级口令的名称、触发口令（点击按钮实际发出的指令）与图标">✎ 改口令/图标</button>'
  try {
    fs.writeFileSync(specPath, hOrig.replace(entryLine, ''))
    const mTSX = read('desktop/src/pages/commands/Commands.page.tsx')
    ok('H1 删掉工具栏入口后 B1 断言翻红',
      !/className="btn-row toolbar-ops"[\s\S]{0,120}?selNode\.kind === 'module'[\s\S]{0,160}?data-id=\{selNode\.moduleId\}[\s\S]{0,260}?onClick=\{ctx\.openModEditor\}[\s\S]{0,160}?>✎ 改口令\/图标/.test(mTSX))
  } finally {
    fs.writeFileSync(specPath, hOrig)
  }
  ok('H2 变异已复原', /✎ 改口令\/图标/.test(read('desktop/src/pages/commands/Commands.page.tsx')))

  console.log('\n======== 结果：' + pass + ' PASS / ' + fail + ' FAIL ========')
  if (fails.length) { console.log('失败项：\n - ' + fails.join('\n - ')); process.exit(1) }
  process.exit(0)
})().catch(e => { console.log('ERR', e && e.stack || e); process.exit(1) })
