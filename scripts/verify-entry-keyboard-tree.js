'use strict'
/**
 * 自定义入口命令 keyboard → 软件菜单树 投影守卫（真跑 + 变异翻红）
 * ─────────────────────────────────────────────────────────────────────
 * 需求（用户，2026-11-17）：群工具的二级菜单按钮以「群工具」命令自身 keyboard 的六钮为准
 *   （🎮互动娱乐/🛡群务管理/📊数据标签/⏰定时订阅/📖使用说明/🏠返回主菜单），
 *   而不是种子里 parent=群聊助手 的旧分组（点歌/群务管理2/3/互动娱乐2）。
 *
 * 根因：QQ 侧点一级按钮命中「入口命令」，展示它自身 keyboard；软件菜单视图原按 parent
 *   关系建树、从不读该 keyboard。真库里只有群工具入口命令 builtin=false，其余 14 模块
 *   builtin=true，故投影只在 builtin=false 入口命令启用，其余走原 buildChildren —— 零回归。
 *
 * 校验：
 *   A. 纯函数真跑：keyboardRowsOf / keyboardButtonsOf / isNavKeyboardButton
 *   B. 真跑 buildModuleNode：builtin=false 入口命令 → 二级按 keyboard 六钮（去导航）；
 *      三级按命中命令 keyboard 展开；builtin=true 对照模块 → 仍走 parent 建树；防环。
 *   C. 源码契约：入口命中 builtin=false 或「功能总览型」内置入口（键盘多数钮指向 label 为空的平铺二级命令）；
 *      buildChildren 原路径保留。
 *   D. 变异翻红：去掉 builtin 判定 / 去导航过滤 / 去投影接线 / 去总览判据 → 断言翻红。
 *
 * 运行：node scripts/verify-entry-keyboard-tree.js
 */
const fs = require('fs')
const path = require('path')
const ROOT = path.join(__dirname, '..')
const TSX = fs.readFileSync(path.join(ROOT, 'desktop/src/pages/commands/Commands.page.tsx'), 'utf8')

let pass = 0, fail = 0, mutations = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  [ok] ' + name) }
  else { fail++; bad.push(name); console.log('  [FAIL] ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 400))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }
function has(s, t) { return String(s).indexOf(t) >= 0 }
function replaceOnce(src, from, to, label) {
  if (!has(src, from)) throw new Error('变异锚点未找到: ' + label)
  return src.replace(from, to)
}
function kbCount(kb) {
  if (!kb) return 0
  const rows = (kb.content && kb.content.rows) || kb.rows || (Array.isArray(kb) ? kb : []) || []
  let n = 0
  for (const r of rows) n += ((r && r.buttons) || []).length
  return n
}

const esbuild = require(path.join(ROOT, 'desktop/node_modules/esbuild'))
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
const FN_NAMES = [
  'labelOf', 'plainTitle', 'iconOf', 'isMenuButton', 'isSysCmd', 'tileOf', 'parentOf', 'matchKeyOf',
  'buildModuleNode', 'buildChildren', 'keyboardRowsOf', 'keyboardButtonsOf', 'isNavKeyboardButton',
  'isPageNavButton', 'matchesCmdName', 'pageChainButtons',
  'isOverviewKeyboardEntry', 'isModuleEntryCommand', 'resolveCmdHit', 'buildKeyboardChildren', 'isBankedButton',
  'mergeCatalog', 'indexBackend', 'hydrateInherited'
]
function loadFns(src) {
  let code = FN_NAMES.map(n => grab(src, n)).join('\n')
  code = 'const MENU_MAX_DEPTH = 24;\nconst KB_DEEP_MAX = 2;\n' +
    'function kbStat(kb){if(!kb)return{rows:0,buttons:0};' +
    'const rows=(kb.content&&kb.content.rows)||kb.rows||(Array.isArray(kb)?kb:[])||[];' +
    'let b=0;for(const r of rows)b+=((r&&r.buttons)||[]).length;return{rows:rows.length,buttons:b};}\n' +
    code + '\nreturn {' + FN_NAMES.join(',') + '}'
  const js = esbuild.transformSync(code, { loader: 'ts', format: 'cjs' }).code
  return new Function(js)()
}

function keyboard(buttonsByRow) {
  return { content: { rows: buttonsByRow.map(row => ({ buttons: row.map((b, i) => ({
    id: 'btn_' + i, render_data: { label: b[0] }, action: { data: b[1], type: 2 }
  })) })) } }
}

// 合成：群工具模块（自定义入口命令 builtin=false）+ 对照模块（种子入口 builtin=true）
function makeMods() {
  const entryKb = keyboard([
    [['🎮 互动娱乐', '菜单 互动娱乐'], ['🛡️ 群务管理', '菜单 群务管理']],
    [['📊 数据标签', '菜单 数据标签'], ['⏰ 定时订阅', '菜单 定时订阅']],
    [['📖 使用说明', '群聊类说明'], ['🏠 返回主菜单', '帮助']]
  ])
  const grpKb = keyboard([[['🎴 抽卡', '抽卡'], ['🎯 竞猜', '竞猜']], [['下一页 ➡️', '菜单 互动娱乐 2']]])
  // 真分页对：第 2 页带「上一页」指回第 1 页（QQ 互动娱乐 2 页的真实形态）
  const grpKb2 = keyboard([[['⬅️ 上一页', '菜单 互动娱乐']], [['💰 打赏', '打赏'], ['🙏 求签', '求签']]])
  // 伪分页：目标页没有「上一页」指回 ⇒ 不是真分页对，绝不合并
  const grpKbFake = keyboard([[['✨ 假页钮', '假页钮']]])
  const groupTools = {
    id: 'menu_group_tools', name: '🧰 群聊助手', enabled: true,
    commands: [
      { id: 'cmd_entry', name: '群工具', label: '🧰 群聊助手', level: 1, parent: '', builtin: false, keyboard: entryKb, reply: '总览' },
      { id: 'cmd_fun', name: '菜单 互动娱乐', label: '', level: 2, parent: '群聊助手', builtin: true, keyboard: grpKb },
      { id: 'cmd_fun2', name: '菜单 互动娱乐 2', label: '', level: 2, parent: '群聊助手', builtin: true, keyboard: grpKb2 },
      { id: 'cmd_mgr', name: '菜单 群务管理', label: '', level: 2, parent: '群聊助手', builtin: true, keyboard: keyboard([[['🚫 违禁词', '违禁词'], ['下一页 ➡️', '菜单 群务管理 9']]]) },
      { id: 'cmd_mgr9', name: '菜单 群务管理 9', label: '', level: 2, parent: '群聊助手', builtin: true, keyboard: grpKbFake },
      { id: 'cmd_data', name: '菜单 数据标签', label: '', level: 2, parent: '群聊助手', builtin: true, keyboard: keyboard([[['📊 活跃榜', '活跃榜']]]) },
      { id: 'cmd_sub', name: '菜单 定时订阅', label: '', level: 2, parent: '群聊助手', builtin: true, keyboard: keyboard([[['⏰ 定时任务', '定时任务']]]) },
      { id: 'cmd_help', name: '群聊类说明', label: '📖 使用说明', level: 3, parent: '群聊助手', builtin: true, keyboard: null },
      // 旧分组：若走 parent 建树会显示这些（投影后应被取代）
      { id: 'cmd_old', name: '点歌', label: '', level: 2, parent: '群聊助手', builtin: true, keyboard: null },
      { id: 'cmd_oldkid', name: '选歌', label: '选歌', level: 3, parent: '点歌', builtin: true, keyboard: null }
    ]
  }
  // 真库现状：群工具的入口命令是种子内置（builtin=true），键盘钮指向 label='' 的平铺二级命令；
  // 同城助手同构（15 钮 / 47 个 label='' 二级项）。这类模块必须同样按 keyboard 投影。
  const builtinOverview = {
    id: 'menu_group_tools', name: '🧰 群聊助手', enabled: true,
    commands: [
      { id: 'b_entry', name: '群工具总览', label: '群工具总览', level: 1, parent: '', builtin: true, keyboard: entryKb, reply: '总览' },
      { id: 'b_fun', name: '菜单 互动娱乐', label: '', level: 2, parent: '群聊助手', builtin: true, keyboard: grpKb },
      { id: 'b_mgr', name: '菜单 群务管理', label: '', level: 2, parent: '群聊助手', builtin: true, keyboard: null },
      { id: 'b_data', name: '菜单 数据标签', label: '', level: 2, parent: '群聊助手', builtin: true, keyboard: null },
      { id: 'b_sub', name: '菜单 定时订阅', label: '', level: 2, parent: '群聊助手', builtin: true, keyboard: null },
      { id: 'b_help', name: '群聊类说明', label: '📖 使用说明', level: 3, parent: '群聊助手', builtin: true, keyboard: null },
      { id: 'b_old', name: '点歌', label: '', level: 2, parent: '群聊助手', builtin: true, keyboard: null },
      { id: 'b_oldkid', name: '点歌榜', label: '点歌榜', level: 4, parent: '点歌', builtin: true, keyboard: null }
    ]
  }
  const seedMod = {
    id: 'menu_seed', name: '📁 种子模块', enabled: true,
    commands: [
      { id: 's_entry', name: '种子入口', label: '📁 种子入口', level: 1, parent: '', builtin: true,
        keyboard: keyboard([[['不该显示', '不该显示']]]) },
      { id: 's_kid', name: '真实二级', label: '真实二级', level: 2, parent: '种子模块', builtin: true, keyboard: null }
    ]
  }
  return [groupTools, seedMod, builtinOverview]
}

function main() {
  const F = loadFns(TSX)
  section('A. 纯函数真跑')
  ok('提取到新函数并可运行', !!(F && F.keyboardRowsOf && F.keyboardButtonsOf && F.isNavKeyboardButton && F.buildKeyboardChildren && F.buildModuleNode))
  if (!F) return
  const kb = keyboard([[['A', 'a'], ['B', 'b']], [['C', 'c']]])
  ok('keyboardRowsOf 读 content.rows', F.keyboardRowsOf(kb).length === 2, F.keyboardRowsOf(kb).length)
  const btns = F.keyboardButtonsOf(kb).map(b => b.data)
  ok('keyboardButtonsOf 提取全部 data', JSON.stringify(btns) === '["a","b","c"]', btns)
  ok('keyboardButtonsOf 兼容空 keyboard', F.keyboardButtonsOf(null).length === 0)
  // 真库简化格式（custom_commands 42/49 处）：行 = [{label,data,enter},…] 直接是按钮数组，
  // 星座运势 12 颗星座钮就是这种 —— 漏认即「往下的菜单按钮没有显示」
  const simpleKb = [
    [{ label: '白羊座', data: '白羊座', enter: true }, { label: '金牛座', data: '金牛座', enter: true }],
    [{ label: '双子座', data: '双子座', enter: true }],
  ]
  const simpleBtns = F.keyboardButtonsOf(simpleKb).map(b => b.data)
  ok('keyboardButtonsOf 兼容真库简化格式（行=按钮数组）',
    JSON.stringify(simpleBtns) === '["白羊座","金牛座","双子座"]', simpleBtns)
  // D14 变异翻红：回退成只认信封格式 → 简化格式行解析成 0 钮（星座按钮隐形复发）
  const srcD14 = replaceOnce(TSX,
    "const btnList: any[] = Array.isArray(r) ? r : ((r && r.buttons) || [])",
    "const btnList: any[] = (r && r.buttons) || []", 'D14 回退简化格式支持')
  const FD14 = loadFns(srcD14)
  ok('D14 只认信封格式 → 简化格式行解析成 0 钮（变异成功）',
    FD14.keyboardButtonsOf(simpleKb).length === 0, FD14.keyboardButtonsOf(simpleKb).length)
  mutations++
  ok('isNavKeyboardButton 识别返回/主菜单/翻页',
    F.isNavKeyboardButton('🏠 返回主菜单') && F.isNavKeyboardButton('⬅️ 上一页') && F.isNavKeyboardButton('下一页 ➡️'))
  ok('isNavKeyboardButton 不误伤功能钮', !F.isNavKeyboardButton('🎮 互动娱乐') && !F.isNavKeyboardButton('抽卡'))
  ok('isPageNavButton 只认上/下页', F.isPageNavButton('下一页 ➡️') && F.isPageNavButton('⬅️ 上一页') && !F.isPageNavButton('🎴 抽卡'))
  ok('matchesCmdName：名字/别名命中，尾部空格不误判',
    F.matchesCmdName({ name: '菜单 互动娱乐', aliases: [] }, '菜单 互动娱乐') &&
    F.matchesCmdName({ name: '群日程', aliases: ['群日历'] }, '群日历') &&
    !F.matchesCmdName({ name: '群日程', aliases: ['群日历'] }, '群签到'))
  {
    const mm = makeMods()
    const chain = F.pageChainButtons(mm[0].commands[1], mm[0].commands)
    ok('pageChainButtons：沿「下一页」真分页对扁平合并（抽卡/竞猜/打赏/求签）',
      JSON.stringify(chain.map(b => b.data)) === '["抽卡","竞猜","打赏","求签"]', chain.map(b => b.data))
    const fake = F.pageChainButtons(mm[0].commands.find(c => c.name === '菜单 群务管理'), mm[0].commands)
    ok('pageChainButtons：伪分页（无上一页指回）不合并', JSON.stringify(fake.map(b => b.data)) === '["违禁词"]', fake.map(b => b.data))
  }

  section('B. 真跑 buildModuleNode：群工具按 keyboard / 种子模块按 parent')
  const mods = makeMods()
  const match = (s) => !s || String(s).indexOf(String(s).toLowerCase()) >= 0
  const gt = F.buildModuleNode(mods[0], '', () => true, {}, [])
  const labels = (gt.children || []).map(c => c.label)
  ok('群工具二级 = 入口 keyboard 五功能节点（去导航钮）',
    JSON.stringify(labels) === '["🎮 互动娱乐","🛡️ 群务管理","📊 数据标签","⏰ 定时订阅","📖 使用说明"]', labels)
  ok('导航钮「返回主菜单」不成为下钻节点', labels.indexOf('🏠 返回主菜单') < 0, labels)
  ok('旧分组「点歌」被投影取代、不再出现', labels.indexOf('点歌') < 0, labels)
  const fun = (gt.children || []).find(c => c.label === '🎮 互动娱乐')
  ok('二级「互动娱乐」可展开三级（命中命令 keyboard）',
    !!fun && fun.children.some(c => c.label === '🎴 抽卡'), fun && fun.children.map(c => c.label))
  ok('三级翻页导航钮被过滤（上一页/下一页不上树）', !!fun && !fun.children.some(c => /下一页|上一页/.test(c.label)))
  // 分页扁平合并（2026-11-19 群务管理/互动娱乐「下一页」丢失修复）：
  // 第 2 页（真分页对：带「上一页」指回第 1 页）的功能钮并入第 1 页节点
  ok('分页合并：第 2 页功能钮（打赏/求签）并入「互动娱乐」节点',
    !!fun && fun.childButtons === 4 && fun.children.some(c => c.label === '💰 打赏') && fun.children.some(c => c.label === '🙏 求签'),
    fun && fun.children.map(c => c.label))
  const mgr = (gt.children || []).find(c => c.label === '🛡️ 群务管理')
  ok('伪分页不合并：目标页无「上一页」指回 ⇒ 不并入（防误吞跨卡按钮）',
    !!mgr && mgr.childButtons === 1 && !mgr.children.some(c => /假页钮/.test(c.label)),
    mgr && mgr.children.map(c => c.label))
  const sub = (gt.children || []).find(c => c.label === '📖 使用说明')
  ok('使用说明钮命中命令（id 用真命令 id）', !!sub && sub.id === 'cmd_help', sub && sub.id)

  const sm = F.buildModuleNode(mods[1], '', () => true, {}, [])
  const smLabels = (sm.children || []).map(c => c.label)
  ok('种子模块（builtin=true 入口）仍走 parent 建树（零回归）',
    JSON.stringify(smLabels) === '["真实二级"]', smLabels)
  ok('种子模块不误用入口 keyboard 的「不该显示」', smLabels.indexOf('不该显示') < 0, smLabels)

  // 真库现状：builtin=true 的群工具 / 同城助手（功能总览型）必须同样按 keyboard 投影
  const bo = F.buildModuleNode(mods[2], '', () => true, {}, [])
  const boLabels = (bo.children || []).map(c => c.label)
  ok('内置功能总览入口（群工具）二级按 keyboard 投影（带 emoji）',
    JSON.stringify(boLabels) === '["🎮 互动娱乐","🛡️ 群务管理","📊 数据标签","⏰ 定时订阅","📖 使用说明"]', boLabels)
  ok('内置功能总览入口不再显示 parent 旧分组「点歌」', boLabels.indexOf('点歌') < 0, boLabels)
  ok('内置总览入口按判据触发投影', F.isOverviewKeyboardEntry(mods[2].commands[0], mods[2].commands))
  ok('普通种子入口（带 label 分类钮）不触发投影', !F.isOverviewKeyboardEntry(mods[1].commands[0], mods[1].commands))
  ok('标签兜底：label 为空的二级命令用键盘按钮文字，不退化成原始口令',
    boLabels[0] === '🎮 互动娱乐' && boLabels[0] !== '菜单 互动娱乐', boLabels[0])

  // 防环：入口 keyboard 若有钮指回入口命令自身，不应无限递归。
  // 2026-11-19 自指钮判据升级：data 严格等于命令 name 的钮在 buildKeyboardChildren
  // 第一层就剔除（与 QQ childSubmenu used 去重同口径，修「🌻 花园游戏」多一颗点回自己），
  // 因此第一层直接无子；旧机制靠 CMD:id cyclic 第二层拦下同样不死循环。
  // 断言核心不变量：树里不出现可无限下钻的自指链（第一层无 data=群工具 的自指钮）。
  const loopMod = JSON.parse(JSON.stringify(mods[0]))
  loopMod.commands[0].keyboard = keyboard([[['回到总览', '群工具']]])
  const lp = F.buildModuleNode(loopMod, '', () => true, {}, [])
  const lpFirst = (lp.children || [])[0]
  ok('自引用 keyboard 不导致死循环（自指钮被剔除，无无限下钻）',
    !(lpFirst && (lpFirst.children || []).some(c => c.buttonData === '群工具')),
    lpFirst && (lpFirst.children || []).map(c => ({ label: c.label, data: c.buttonData, childButtons: c.childButtons })))
  // 同批变异翻红：去掉自指判据 → 自指钮「回到总览」重新出现在第一层（证明上条断言非假绿）
  const srcSelf = replaceOnce(TSX,
    'if (String(bt.data) === String(cmd.name)) continue',
    '; /* 变异：去自指钮判据 */', '去自指钮判据')
  const FS = loadFns(srcSelf)
  const lpS = FS.buildModuleNode(loopMod, '', () => true, {}, [])
  const lpFirstS = (lpS.children || [])[0]
  ok('去自指判据 → 「回到总览」自指钮回归（变异成功）',
    !!(lpFirstS && (lpFirstS.children || []).some(c => c.buttonData === '群工具')),
    lpFirstS && (lpFirstS.children || []).map(c => c.buttonData))

  // E4. 根层行与模块同名 ≠ 自引用环（2026-11-19 星座事故：「星座助手」行 parent=''，
  // matchKeyOf 恰等于模块 plainTitle，旧判据 mk===curKey 直接清空子节点 ⇒ 12 星座消失）
  {
    // 模块名与行名相同：新判据 isModuleEntryCommand 认领它（自建一级命令缺省 level=2），
    // 入口命令的键盘即模块子菜单，绝不能再当普通二级按钮渲染（2026-11-19 同名多余按钮事故）。
    const starMods = [{ id: 'menu_constellation', name: '🔮 星座助手', enabled: true, commands: [
      { id: 'cc_0', name: '星座运势', label: '', level: 2, parent: '', builtin: false,
        keyboard: keyboard([[['白羊座', '白羊座'], ['金牛座', '金牛座'], ['双子座', '双子座']]]) },
      { id: 'cc_1', name: '星座配对', label: '', level: 2, parent: '', builtin: false,
        keyboard: keyboard([[['白羊座 配 金牛座', '白羊座 配 金牛座']]]) },
      { id: 'cc_2', name: '星座助手', label: '🔮 星座助手', level: 2, parent: '', builtin: false,
        keyboard: keyboard([[['🔮 星座运势', '星座运势'], ['💞 星座配对', '星座配对']]]) },
    ] }]
    const sr = F.buildModuleNode(starMods[0], '', () => true, {}, [], null)
    const sHelper = (sr.children || []).find(x => x.tile && x.tile.name === '星座助手')
    ok('E4a 模块入口命令不再渲染成子按钮（同名「星座助手」卡片消失）',
      !sHelper && (sr.children || []).length === 2 &&
        (sr.children || []).some(c => c.tile && c.tile.name === '星座运势') &&
        (sr.children || []).some(c => c.tile && c.tile.name === '星座配对'),
      (sr.children || []).map(c => (c.tile && c.tile.name) || c.label))
    const sYun = (sr.children || []).find(x => x.tile && x.tile.name === '星座运势')
    ok('E4b 星座运势子节点 = 12 星座键盘投影', !!sYun && sYun.children.length === 3, sYun && sYun.children.map(c => c.label))
    // 真自引用仍在：模块内 parent 与模块同名的行（花园助手型）子节点仍被拦
    const gardenMods = [{ id: 'menu_garden', name: '🌸 花园助手', enabled: true, commands: [
      { id: 'g_0', name: '花园助手', label: '🌸 花园助手', level: 2, parent: '花园助手', builtin: false },
      { id: 'g_1', name: '我的花园', label: '🌷 我的花园', level: 3, parent: '花园助手', builtin: false },
    ] }]
    const gr = F.buildModuleNode(gardenMods[0], '', () => true, {}, [], null)
    const gSelf = (gr.children || []).find(x => x.tile && x.tile.name === '花园助手')
    ok('E4c 真自引用（parent=模块名）子节点仍被拦（不重复挂自己）',
      !!gSelf && gSelf.children.length === 0, gSelf && gSelf.children.map(c => c.label))
    // D16 变异翻红：去掉 isModuleEntryCommand 认领 → 旧逻辑漏掉无 level 的自建入口，
    // 入口命令自己变回普通二级按钮（同名多余按钮复发）。
    const srcD16 = replaceOnce(TSX,
      'isModuleEntryCommand(c, m) ||', 'false ||', 'D16 去模块入口认领')
    const FD16 = loadFns(srcD16)
    const sr16 = FD16.buildModuleNode(starMods[0], '', () => true, {}, [], null)
    const sH16 = (sr16.children || []).find(x => x.tile && x.tile.name === '星座助手')
    ok('D16 去掉入口认领 → 同名多余按钮复发（变异成功）',
      !!sH16 && (sr16.children || []).some(c => c.tile && c.tile.name === '星座运势'),
      (sr16.children || []).map(c => (c.tile && c.tile.name) || c.label))
    mutations++
  }

  section('C. 源码契约')
  ok('入口投影同时认 builtin=false 与「功能总览型」内置入口',
    has(TSX, '(c.builtin === false || isOverviewKeyboardEntry(c, all))'))
  ok('总览判据真源函数已定义（3/4 平铺二级命令）',
    has(TSX, 'function isOverviewKeyboardEntry(cmd: any, all: any[]): boolean') && has(TSX, 'flat / matched >= 0.75'))
  ok('标签兜底优先键盘按钮文字（label 为空时）',
    has(TSX, 'const shownLabel = String(explicitOk || bt.label || (hit && hit.name) || bt.data)'))
  ok('buildChildren 原 parent 建树路径保留',
    has(TSX, ': buildChildren(all, rootKey, moduleId, q, match, expanded, [moduleId], allPathKeys, true, kbOwner, bankedKeys)'))
  // 自带键盘 → 子节点键盘投影（与 QQ 点开卡片同源；2026-11-19 生肖树事故）
  ok('buildChildren 自带键盘走键盘投影、无键盘回退 parent 建树',
    has(TSX, 'const ownKb = keyboardButtonsOf(c.keyboard)') &&
    has(TSX, 'buildKeyboardChildren(c, all, moduleId, q, match, expanded, pathPrefix.concat(key), allPathKeys, kbOwner || new Map(), bankedKeys)') &&
    has(TSX, ': buildChildren(all, mk, moduleId, q, match, expanded, pathPrefix.concat(key), allPathKeys, false, kbOwner, bankedKeys)'))
  ok('导航钮过滤接线存在', has(TSX, 'filter((b: any) => !isNavKeyboardButton(b.label))'))
  ok('防环用 CMD:id 前缀', has(TSX, "pathPrefix.indexOf('CMD:' + expId) >= 0"))
  ok('kbOwner 记忆化接线：每命令一次构建只展开一次（防 DAG 指数爆炸）',
    has(TSX, 'const kbOwner = new Map<string, string | number>()') &&
    has(TSX, "(isEntryBtn || (owner !== 'entry' && canDeep))") && has(TSX, 'const KB_DEEP_MAX = 2') &&
    has(TSX, "kbOwner.set(expId, isEntryBtn ? 'entry' : deepUsed + 1)") &&
    has(TSX, "pathPrefix.concat('CMD:' + expId), allPathKeys, kbOwner, bankedKeys)"))
  ok('入口层优先：预占二级按钮 owner=entry，防深层返回钮抢占（15:23 事故）',
    has(TSX, "'entry')") && has(TSX, "kbOwner.set(expId, isEntryBtn ? 'entry' : deepUsed + 1)") &&
    has(TSX, 'const isEntryBtn = pathPrefix.length <= 1'))

  // E. 稠密 DAG 真跑：同一命令被多条路径引用时，环检测挡不住指数级路径枚举
  // （2026-11-18 真库事故：同城助手 24 键盘 / 103 内部边，单次构建 4 秒 → 软件卡死）。
  // 记忆化后每个命令只展开一次，节点数 = 命令数；去记忆化则路径数指数增长。
  section('E. 稠密 DAG 记忆化（卡死事故回归）')
  function countNodes(ns) { let n = 0; for (const x of (ns || [])) { n++; n += countNodes(x.children) } return n }
  function makeDenseDag() {
    // 5 层 × 每层 3 个命令，上层全部指向同一下层三命令：无环但路径数 = 3^4 = 81 条叶子链
    const layers = ['L0', 'L1', 'L2', 'L3', 'L4'].map((p, li) =>
      ['a', 'b', 'c'].map(s => ({ name: p + s, label: p + s, level: li + 1, parent: li === 0 ? '' : 'dag', builtin: false, id: p + s })))
    const flat = layers.flat()
    const kb = (targets) => keyboard([targets.map(t => ['▸ ' + t, t])])
    const entry = flat[0] // L0a 为入口
    entry.keyboard = kb(['L1a', 'L1b', 'L1c'])
    for (let li = 1; li < 4; li++) for (const s of ['a', 'b', 'c']) {
      const cmd = layers[li].find(x => x.name === 'L' + li + s)
      cmd.keyboard = kb(['L' + (li + 1) + 'a', 'L' + (li + 1) + 'b', 'L' + (li + 1) + 'c'])
    }
    return { id: 'menu_dag', name: 'DAG', enabled: true, commands: flat }
  }
  const dag = F.buildModuleNode(makeDenseDag(), '', () => true, {}, [])
  const dagCount = countNodes(dag.children)
  ok('稠密 DAG 记忆化：重复引用线性展开（30 基线，KB_DEEP_MAX=2 允许 ≤60，绝非 120 全路径）',
    dagCount >= 30 && dagCount <= 60, dagCount)
  ok('记忆化不丢首现子树：L1a 首次出现仍带 3 个三级子钮',
    (dag.children || [])[0].childButtons === 3, (dag.children || [])[0].childButtons)

  // E2. 深层抢占回归（2026-11-18 15:23 事故）：入口 → [互动A, 群务B]；
  // A 的深层键盘有一颗「返回」钮 data 指向 B（QQ 卡返回链的真实形态）。
  // 入口层优先修复后：B 的子树挂在入口层；A 深层让位（B 位置无子树）。
  section('E2. 深层抢占回归（群务管理无下级事故）')
  // E3. 自带键盘 → 子节点键盘投影（2026-11-19 生肖树事故：软件显示 4 组旧行、QQ 显示 12 生肖直连钮）
  {
    const directKb = keyboard([
      [['🐭 鼠', '生肖运势 鼠 今日'], ['🐮 牛', '生肖运势 牛 今日'], ['🐯 虎', '生肖运势 虎 今日']],
      [['⬅️ 返回子菜单', '🐲 生肖运势馆']],
    ])
    const zodiacMods = [{ id: 'menu_zodiac_horoscope', name: '🐲 生肖运势馆', enabled: true, commands: [
      { id: 'z_pick', name: '挑选生肖', label: '🐭 挑选生肖', level: 2, parent: '', builtin: false, keyboard: directKb },
      // spec 保留的 L3 旧组行（parent 仍挂挑选生肖，但 QQ 主链路已不经过）
      { id: 'z_g1', name: '鼠牛虎', label: '🐭 鼠牛虎', level: 3, parent: '挑选生肖', builtin: false },
      { id: 'z_g2', name: '兔龙蛇', label: '🐰 兔龙蛇', level: 3, parent: '挑选生肖', builtin: false },
    ] }]
    const zr = F.buildModuleNode(zodiacMods[0], '', () => true, {}, [], null)
    const zp = (zr.children || []).find(c => c.tile && c.tile.name === '挑选生肖')
    ok('E3a 挑选生肖子节点 = 键盘投影 3 钮（旧组行不上树）',
      !!zp && zp.children.length === 3 && zp.children.some(c => c.label === '🐭 鼠') &&
        !zp.children.some(c => c.label === '🐭 鼠牛虎'),
      zp && zp.children.map(c => c.label))
    ok('E3b 导航钮「返回子菜单」不投影',
      !!zp && !zp.children.some(c => /返回/.test(c.label)), zp && zp.children.map(c => c.label))
    // D15 变异翻红：去 ownKb 分支 → 旧组行回流上树
    const srcD15 = replaceOnce(TSX,
      "const ownKb = keyboardButtonsOf(c.keyboard)",
      "const ownKb = [] /* 变异：去自带键盘分支 */", 'D15 去自带键盘投影')
    const FD15 = loadFns(srcD15)
    const zr15 = FD15.buildModuleNode(zodiacMods[0], '', () => true, {}, [], null)
    const zp15 = (zr15.children || []).find(c => c.tile && c.tile.name === '挑选生肖')
    ok('D15 去自带键盘投影 → 旧组行「鼠牛虎」回流上树（变异成功）',
      !!zp15 && zp15.children.some(c => c.label === '🐭 鼠牛虎'), zp15 && zp15.children.map(c => c.label))
    mutations++
  }
  function makeSteal() {
    const kb = (targets) => keyboard([targets.map(t => ['▸ ' + t, t])])
    const cmds = [
      { id: 'cmd_entry', name: '入口', label: '入口', level: 1, parent: '', builtin: false, keyboard: kb(['互动A', '群务B']) },
      { id: 'cmdA', name: '互动A', label: '互动A', level: 2, parent: 'M', builtin: true, keyboard: kb(['A1', '群务B']) },
      { id: 'cmdA1', name: 'A1', label: 'A1', level: 3, parent: 'M', builtin: true, keyboard: kb(['X']) },
      { id: 'cmdX', name: 'X', label: 'X', level: 4, parent: 'M', builtin: true },
      { id: 'cmdB', name: '群务B', label: '群务B', level: 2, parent: 'M', builtin: true, keyboard: kb(['B1']) },
      { id: 'cmdB1', name: 'B1', label: 'B1', level: 3, parent: 'M', builtin: true }
    ]
    return { id: 'menu_steal', name: 'M', enabled: true, commands: cmds }
  }
  // 双分支共享命令夹具（deep 上限）：入口 A/B 两钮，A/B 键盘都指向命令 C（带键盘 [D]）
  function makeDeepShare() {
    const kb = (targets) => keyboard([targets.map(t => ['▸ ' + t, t])])
    const cmds = [
      { id: 'cmd_entry', name: '入口', label: '入口', level: 1, parent: '', builtin: false, keyboard: kb(['A', 'B']) },
      { id: 'cmdA', name: 'A', label: 'A', level: 2, parent: 'M', builtin: true, keyboard: kb(['C']) },
      { id: 'cmdB', name: 'B', label: 'B', level: 2, parent: 'M', builtin: true, keyboard: kb(['C']) },
      { id: 'cmdC', name: 'C', label: 'C', level: 3, parent: 'M', builtin: true, keyboard: kb(['D']) },
      { id: 'cmdD', name: 'D', label: 'D', level: 4, parent: 'M', builtin: true }
    ]
    return { id: 'menu_share', name: 'M', enabled: true, commands: cmds }
  }
  // 导航双角色夹具：「定时任务」键盘的功能钮 🔄 刷新列表 → 定时推送，
  // 而定时推送的命令 label 是导航样式「⬅️ 返回任务列表」（它在管理卡上是返回钮）
  function makeNavLabel() {
    const kb = (targets) => keyboard([targets.map(t => ['▸ ' + t, t])])
    const cmds = [
      { id: 'cmd_entry', name: '入口', label: '入口', level: 1, parent: '', builtin: false, keyboard: kb(['定时任务']) },
      { id: 'cmd_task', name: '定时任务', label: '定时任务', level: 2, parent: 'M', builtin: true,
        keyboard: { content: { rows: [{ buttons: [{ render_data: { label: '🔄 刷新列表' }, action: { data: '定时推送', type: 2 } }] }] } } },
      { id: 'cmd_push', name: '定时推送', label: '⬅️ 返回任务列表', level: 3, parent: 'M', builtin: true }
    ]
    return { id: 'menu_nav', name: 'M', enabled: true, commands: cmds }
  }
  // 群日历别名持有者夹具（2026-11-18 定时任务下钻事故）：L3 叶「群日历」无键盘，
  // 真键盘在 L2「群日程 alias=群日历」上（查看日程/添加日程）。
  function makeCalendarAlias() {
    const kb = (targets) => keyboard([targets.map(t => ['▸ ' + t, t])])
    const cmds = [
      { id: 'cmd_entry', name: '入口', label: '入口', level: 1, parent: '', builtin: false, keyboard: kb(['菜单 定时订阅']) },
      { id: 'cmd_mz', name: '菜单 定时订阅', label: '菜单 定时订阅', level: 2, parent: 'M', builtin: true, keyboard: kb(['定时任务', '群日历']) },
      { id: 'cmd_task', name: '定时任务', label: '定时任务', level: 3, parent: '菜单 定时订阅', builtin: true, keyboard: kb(['定时新建']) },
      { id: 'cmd_cal', name: '群日历', label: '群日历', level: 3, parent: '菜单 定时订阅', builtin: true },
      { id: 'cmd_rc', name: '群日程', aliases: ['群日历'], label: '', level: 2, parent: 'M', builtin: true, keyboard: kb(['查看日程', '添加日程']) },
      { id: 'cmd_view', name: '查看日程', label: '查看日程', level: 3, parent: 'M', builtin: true },
      { id: 'cmd_add', name: '添加日程', label: '添加日程', level: 3, parent: 'M', builtin: true }
    ]
    return { id: 'menu_cal', name: 'M', enabled: true, commands: cmds }
  }
  const steal = F.buildModuleNode(makeSteal(), '', () => true, {}, [])
  const stA = (steal.children || []).find(c => /互动A/.test(c.label))
  const stB = (steal.children || []).find(c => /群务B/.test(c.label))
  ok('入口层 B 不被深层返回钮抢占：二级「群务B」带 1 个三级子钮',
    !!stB && stB.childButtons === 1, stB && stB.childButtons)
  ok('A 深层让位：互动A 子树里的 B 位置无子树（不重复挂）',
    !!stA && (stA.children || []).every(c => c.childButtons === 0 || !/群务B/.test(c.label)),
    stA && (stA.children || []).map(c => c.label + ':' + c.childButtons))

  section('D. 变异翻红')
  // D1 去掉自建入口分支 → 源码契约翻红（真跑翻红由 D4 覆盖 builtin=true 路径）
  const src1 = replaceOnce(TSX, '(c.builtin === false || isOverviewKeyboardEntry(c, all))', '(false || isOverviewKeyboardEntry(c, all))', '去自建入口判定')
  ok('D1 去 builtin=false 分支 → 契约翻红（变异成功）',
    has(TSX, '(c.builtin === false || isOverviewKeyboardEntry(c, all))') && !has(src1, '(c.builtin === false || isOverviewKeyboardEntry(c, all))'))
  // D2 分页合并回退为旧导航过滤 → 第 2 页功能钮消失（2026-11-19 事故复现翻红）
  const src2 = replaceOnce(TSX,
    'const btns = pageChainButtons(cmd, all)',
    'const btns = keyboardButtonsOf(cmd && cmd.keyboard).filter((b: any) => !isNavKeyboardButton(b.label))',
    '分页合并回退为旧过滤')
  const F2 = loadFns(src2)
  const gt2 = F2.buildModuleNode(makeMods()[0], '', () => true, {}, [])
  const fun2 = (gt2.children || []).find(c => c.label === '🎮 互动娱乐')
  ok('D2 分页合并回退 → 第 2 页「打赏/求签」消失（变异成功）',
    !!fun2 && fun2.childButtons === 2 && !fun2.children.some(c => c.label === '💰 打赏'),
    fun2 && fun2.children.map(c => c.label))
  // D3 去投影接线 → 群工具退回旧分组（真跑翻红）
  const src3 = replaceOnce(TSX,
    '? buildKeyboardChildren(kbEntry, all, moduleId, q, match, expanded, [moduleId], allPathKeys, kbOwner, bankedKeys)',
    '? buildChildren(all, rootKey, moduleId, q, match, expanded, [moduleId], allPathKeys, true)',
    '去投影接线')
  const F3 = loadFns(src3)
  const gt3 = F3.buildModuleNode(makeMods()[0], '', () => true, {}, [])
  ok('D3 去投影接线 → 退回旧分组「点歌」（变异成功）',
    (gt3.children || []).some(c => c.label === '点歌'), (gt3.children || []).map(c => c.label))
  // D4 去功能总览判据 → 真库现状的 builtin=true 群工具退回旧分组
  const src4 = replaceOnce(TSX, '(c.builtin === false || isOverviewKeyboardEntry(c, all))', 'c.builtin === false', '去总览判据')
  const F4 = loadFns(src4)
  const bo4 = F4.buildModuleNode(makeMods()[2], '', () => true, {}, [])
  ok('D4 去总览判据 → 内置群工具退回「点歌」（变异成功）',
    (bo4.children || []).some(c => c.label === '点歌'), (bo4.children || []).map(c => c.label))
  // D5 标签兜底改回 name 优先 → emoji 消失
  const src5 = replaceOnce(TSX,
    'String(explicitOk || bt.label || (hit && hit.name) || bt.data)',
    'String(explicitLabel || (hit && hit.name) || bt.label || bt.data)', '标签兜底回退')
  const F5 = loadFns(src5)
  const bo5 = F5.buildModuleNode(makeMods()[2], '', () => true, {}, [])
  ok('D5 标签兜底回退 → emoji 丢失（变异成功）',
    (bo5.children || []).length > 0 && (bo5.children || []).every(c => c.label.indexOf('🎮') < 0),
    (bo5.children || []).map(c => c.label))
  mutations++

  // D6 去记忆化 → 稠密 DAG 路径全枚举，节点数从 12 暴涨到 ≥100（卡死事故真跑翻红）
  const src6 = replaceOnce(TSX,
    "(isEntryBtn || (owner !== 'entry' && canDeep))",
    'true', '去 kbOwner 记忆化')
  const F6 = loadFns(src6)
  const dag6 = F6.buildModuleNode(makeDenseDag(), '', () => true, {}, [])
  const dag6Count = countNodes(dag6.children)
  ok('D6 去记忆化 → 路径数指数爆炸 30→≥100（变异成功）',
    dag6Count >= 100, dag6Count)
  mutations++

  // D7 去入口层预占 → 深层返回钮抢占 B，A 子树里挂上 B 的子树（事故复现翻红）
  const src7 = replaceOnce(TSX,
    "kbOwner.set(String(h.id || ('KB:' + bt.data)), 'entry')",
    "; /* 变异：预占已移除 */", '去入口层预占')
  const F7 = loadFns(src7)
  const steal7 = F7.buildModuleNode(makeSteal(), '', () => true, {}, [])
  const stA7 = (steal7.children || []).find(c => /互动A/.test(c.label))
  ok('D7 去入口层预占 → A 深层挂上 B 子树（变异成功）',
    !!stA7 && (stA7.children || []).some(c => /群务B/.test(c.label) && c.childButtons > 0),
    stA7 && (stA7.children || []).map(c => c.label + ':' + c.childButtons))
  mutations++

  // D8 去别名键盘持有者优先（2026-11-18 群日历下钻修复）：resolveCmdHit 退化成永远
  // 取第一条匹配 → L3 叶「群日历」（无键盘）抢到命中，来自 L2「群日程 alias=群日历」
  // 的 查看日程/添加日程 下级消失（翻红）。
  const src8 = replaceOnce(TSX,
    'const kbHolder = usable(hit) ? hit : (matches.find(usable) || null)',
    'const kbHolder = null /* 变异：去别名持有者优先 */', '去别名持有者优先')
  const F8 = loadFns(src8)
  const cal8 = F8.buildModuleNode(makeCalendarAlias(), '', () => true, {}, [])
  const cal8Node = (cal8.children || []).find(c => /菜单 定时订阅/.test(c.label))
  const cal8Leaf = cal8Node ? (cal8Node.children || []).find(c => /群日历/.test(c.label)) : null
  ok('D8 去别名持有者优先 → 群日历失去下级（变异成功）',
    !!cal8Leaf && cal8Leaf.childButtons === 0,
    cal8Leaf && cal8Leaf.childButtons)
  mutations++

  // D8+ 正向：不变异时群日历经「群日程 alias=群日历」的键盘展开出 查看日程/添加日程
  const calNode = (F.buildModuleNode(makeCalendarAlias(), '', () => true, {}, []).children || [])
    .find(c => /菜单 定时订阅/.test(c.label))
  const calLeaf = calNode ? (calNode.children || []).find(c => /群日历/.test(c.label)) : null
  ok('D8+ 群日历经别名持有者（群日程）展开出 查看日程/添加日程',
    !!calLeaf && calLeaf.childButtons >= 2 &&
    (calLeaf.children || []).some(c => /查看日程/.test(c.label)) &&
    (calLeaf.children || []).some(c => /添加日程/.test(c.label)),
    calLeaf && (calLeaf.children || []).map(c => c.label))
  mutations++

  // D9 去导航样式 label 例外 → 「🔄 刷新列表」钮被命令 label「⬅️ 返回任务列表」顶掉（翻红）
  const src9 = replaceOnce(TSX,
    'const explicitOk = explicitLabel && !isNavKeyboardButton(explicitLabel)',
    'const explicitOk = explicitLabel /* 变异：去导航样式例外 */', '去导航样式 label 例外')
  const F9 = loadFns(src9)
  const nav9 = F9.buildModuleNode(makeNavLabel(), '', () => true, {}, [])
  const task9 = (nav9.children || []).find(c => /定时任务/.test(c.label))
  const refresh9 = task9 ? (task9.children || []).find(c => /刷新列表|返回任务列表/.test(c.label)) : null
  ok('D9 去导航样式例外 → 按钮显示成 ⬅️ 返回任务列表（变异成功）',
    !!refresh9 && /返回任务列表/.test(refresh9.label), refresh9 && refresh9.label)
  mutations++
  // 正向：按钮文字 = 键盘按钮 label
  const navOk = F.buildModuleNode(makeNavLabel(), '', () => true, {}, [])
  const taskOk = (navOk.children || []).find(c => /定时任务/.test(c.label))
  const refreshOk = taskOk ? (taskOk.children || []).find(c => /刷新列表|返回任务列表/.test(c.label)) : null
  ok('D9+ 功能钮显示按钮文字 🔄 刷新列表（命令导航 label 不覆盖）',
    !!refreshOk && /刷新列表/.test(refreshOk.label), refreshOk && refreshOk.label)
  mutations++

  // D13 去分页配对校验 → 伪分页（目标页无「上一页」指回）被误吞（翻红）
  const srcPg = replaceOnce(TSX,
    'if (!back || !matchesCmdName(cur, back.data)) break',
    'if (false) break /* 变异：去分页配对校验 */', '去分页配对校验')
  const Fpg = loadFns(srcPg)
  const gtPg = Fpg.buildModuleNode(makeMods()[0], '', () => true, {}, [])
  const mgrPg = (gtPg.children || []).find(c => c.label === '🛡️ 群务管理')
  ok('D13 去分页配对校验 → 伪分页「假页钮」被误吞（变异成功）',
    !!mgrPg && mgrPg.children.some(c => /假页钮/.test(c.label)),
    mgrPg && mgrPg.children.map(c => c.label))
  mutations++

  // D10 去 deep 上限（恢复一刀切让位）→ 第二条分支的 C 失去下级（翻红）
  const src10 = replaceOnce(TSX,
    "const canDeep = owner === undefined || (typeof owner === 'number' && owner < KB_DEEP_MAX)",
    'const canDeep = owner === undefined /* 变异：恢复一刀切让位 */', '去 deep 上限')
  const F10 = loadFns(src10)
  const sh10 = F10.buildModuleNode(makeDeepShare(), '', () => true, {}, [])
  const b10 = (sh10.children || []).find(c => /B/.test(c.label))
  const bc10 = b10 ? (b10.children || []).find(c => /C/.test(c.label)) : null
  ok('D10 去 deep 上限 → B 分支的 C 失去下级（变异成功）',
    !!bc10 && bc10.childButtons === 0, bc10 && bc10.childButtons)
  mutations++
  // 正向：A、B 两条分支的 C 都能下钻到 D
  const shOk = F.buildModuleNode(makeDeepShare(), '', () => true, {}, [])
  const csOk = []
  for (const br of shOk.children || []) for (const c of (br.children || [])) if (/C/.test(c.label)) csOk.push(c)
  ok('D10+ A/B 两分支的 C 都展开出 D（deep 上限内不重复挡）',
    csOk.length === 2 && csOk.every(c => c.childButtons === 1), csOk.map(c => c.childButtons))
  mutations++

  // ── D11/D12 键盘投影剔除入库按钮（2026-11-18「拖进库里、上面还在」修复）──
  section('D11/D12 入库按钮的键盘投影剔除')
  ok('isBankedButton 提取并可运行', typeof F.isBankedButton === 'function')
  ok('isBankedButton data / 去表情 label 双口径命中',
    F.isBankedButton({ 'menu_group_tools::抽卡': true }, 'menu_group_tools', '抽卡', '') &&
    F.isBankedButton({ 'menu_group_tools::使用说明': true }, 'menu_group_tools', '群聊类说明', '📖 使用说明') &&
    !F.isBankedButton({ 'menu_group_tools::抽卡': true }, 'menu_group_tools', '竞猜', '') &&
    !F.isBankedButton({ 'menu_group_tools::抽卡': true }, 'menu_garden', '抽卡', ''))
  const bankedKeys = { 'menu_group_tools::抽卡': true, 'menu_group_tools::菜单 数据标签': true, 'menu_group_tools::使用说明': true }
  const gtB = F.buildModuleNode(makeMods()[0], '', () => true, {}, [], bankedKeys)
  const labelsB = (gtB.children || []).map(c => c.label)
  function walkAll(ns, fn) { for (const n of (ns || [])) { fn(n); walkAll(n.children, fn) } }
  let sawDeepCard = false
  walkAll(gtB.children, (n) => { if (n.label === '🎴 抽卡') sawDeepCard = true })
  ok('D11 二级入库钮（data 命中）从键盘投影消失',
    labelsB.indexOf('📊 数据标签') < 0, labelsB)
  ok('D11 深层入库钮（抽卡）整棵消失', !sawDeepCard, labelsB)
  ok('D11 label 去表情命中：📖 使用说明消失', labelsB.indexOf('📖 使用说明') < 0, labelsB)
  ok('D11 未入库按钮不受影响',
    labelsB.indexOf('🎮 互动娱乐') >= 0 && labelsB.indexOf('🛡️ 群务管理') >= 0 && labelsB.indexOf('⏰ 定时订阅') >= 0, labelsB)
  ok('D11 bankedKeys 缺省（undefined）零回归',
    JSON.stringify((F.buildModuleNode(makeMods()[0], '', () => true, {}, []).children || []).map(c => c.label)) ===
    '["🎮 互动娱乐","🛡️ 群务管理","📊 数据标签","⏰ 定时订阅","📖 使用说明"]')
  ok('D11 预占跳过入库按钮（kbOwner 预占循环内同口径剔除）',
    has(TSX, "if (isBankedButton(bankedKeys, moduleId, bt.data, bt.label)) continue") &&
    (TSX.match(/isBankedButton\(bankedKeys, moduleId, bt\.data, bt\.label\)/g) || []).length === 2)
  // D12 变异：去掉 buildKeyboardChildren 里的剔除 → 抽卡 / 数据标签全部回流（翻红）
  // 锚点带上后续 resolveCmdHit 行（h0）以锁定投影循环这一处，避免误伤预占循环（同名行有两处）
  const src11 = replaceOnce(TSX,
    'if (isBankedButton(bankedKeys, moduleId, bt.data, bt.label)) continue\r\n    const { hit, kbHolder } = resolveCmdHit(all, bt.data)',
    '/* mutated: no banked filter */\r\n    const { hit, kbHolder } = resolveCmdHit(all, bt.data)', 'D12 去键盘投影剔除')
  const F11 = loadFns(src11)
  const gt11 = F11.buildModuleNode(makeMods()[0], '', () => true, {}, [], bankedKeys)
  let saw11 = false
  walkAll(gt11.children, (n) => { if (n.label === '🎴 抽卡' || n.label === '📊 数据标签') saw11 = true })
  ok('D12 变异后入库按钮回流键盘投影（变异成功）', saw11, (gt11.children || []).map(c => c.label))
  mutations++

  // ── I. merge/hydrate 键盘真源（2026-11-18 定时任务下钻事故）──────────
  section('I. merge/hydrate 键盘真源')
  // I1 mergeCatalog：后端 builtin 命令 keyboard 恒为 null，不得抹掉种子键盘
  const iSeed = [{ id: 'menu_x', name: 'X', commands: [
    { id: 's1', name: '定时任务', label: '', level: 3, parent: 'M', builtin: true, keyboard: keyboard([[['➕ 新建任务', '定时新建']]]) }
  ] }]
  const iBackend = [{ id: 'menu_x', name: 'X', commands: [
    { name: '定时任务', reply: '', keyboard: null, enabled: true, builtin: true }
  ] }]
  const iMerged = F.mergeCatalog(JSON.parse(JSON.stringify(iSeed)), iBackend)[0].commands[0]
  ok('I1 后端 keyboard:null 不抹种子键盘（定时任务保留 1 钮）',
    iMerged && kbCount(iMerged.keyboard) === 1, iMerged && kbCount(iMerged.keyboard))
  const srcI1 = replaceOnce(TSX,
    'const kb = keyboardButtonsOf(b.keyboard).length > 0 ? b.keyboard : kbOwn',
    'const kb = b.keyboard /* 变异：后端键盘无条件覆盖 */', '去种子键盘保留')
  const FI1 = loadFns(srcI1)
  const iM1 = FI1.mergeCatalog(JSON.parse(JSON.stringify(iSeed)), iBackend)[0].commands[0]
  ok('I1m 去保留 → 种子键盘被 null 抹掉（变异成功）',
    iM1 && kbCount(iM1.keyboard) === 0, iM1 && kbCount(iM1.keyboard))
  mutations++
  // I2 hydrateInherited：contentRef 只共享 reply，键盘绝不随引用扩散
  const iHyd = [{ id: 'menu_x', commands: [
    { id: 'r1', name: '群工具', reply: '# 总览', keyboard: keyboard([[['🎮 互动娱乐', '菜单 互动娱乐'], ['🛡️ 群务管理', '菜单 群务管理']]]) },
    { id: 'l1', name: '定时任务', level: 3, parent: '菜单 定时订阅', contentRef: '群工具', keyboard: keyboard([[['➕ 新建任务', '定时新建']]]) },
    { id: 'l2', name: '十连', level: 4, parent: '抽卡', contentRef: '群工具' }
  ] }]
  const h1 = JSON.parse(JSON.stringify(iHyd))
  F.hydrateInherited(h1)
  const hTask = h1[0].commands[1], hTen = h1[0].commands[2]
  ok('I2a contentRef 继承 reply', hTask.reply === '# 总览' && hTen.reply === '# 总览',
    [hTask.reply, hTen.reply])
  ok('I2b 自有键盘不被入口键盘覆盖', kbCount(hTask.keyboard) === 1, kbCount(hTask.keyboard))
  ok('I2c 无自有键盘的叶子不染上入口键盘', kbCount(hTen.keyboard) === 0, kbCount(hTen.keyboard))
  const srcI2 = replaceOnce(TSX,
    'c.inheritedFrom = c.contentRef',
    'c.keyboard = ref.keyboard || c.keyboard || null\nc.inheritedFrom = c.contentRef', '恢复键盘扩散')
  const FI2 = loadFns(srcI2)
  const h2 = JSON.parse(JSON.stringify(iHyd))
  FI2.hydrateInherited(h2)
  ok('I2m 恢复扩散 → 叶子染上入口键盘（变异成功）',
    kbCount(h2[0].commands[2].keyboard) === 2, kbCount(h2[0].commands[2].keyboard))
  mutations++

  console.log('\n' + '='.repeat(60))
  console.log(`守卫结果：PASS=${pass}  FAIL=${fail}  变异组=${mutations}`)
  if (bad.length) { console.log('失败项：\n - ' + bad.join('\n - ')); process.exitCode = 1 }
}
main()
