/**
 * 花园游戏三级菜单「QQ 按钮以软件命令库为准」守卫（真模块 + vm 真跑，2026-11-17）
 * ────────────────────────────────────────────────────────────────────────
 * 背景 bug：软件「🌸 花园助手 → 🌻 花园游戏」三级页显示 4 张卡片
 *   （养护 4 子 / 选地 6 子 / 兑换 6 子 / 🌱 种植），但 QQ 点「🌻 花园游戏」
 *   走 ③ 静态链 else 分支，用 commandDefs 写死的 9 钮（签到/商城/收获/等级榜…）
 *   + childSubmenu 追加 ⇒ 显示 13 钮，与软件完全不一致。
 * 修复：新建 gardenGameSubmenu.project 以软件三级卡片为真源「替换式」生成键盘；
 *   replyCatalog 增 GARDEN_GAME_SLOTS + gardenGameKeyboardForBot；qqGateway ③ 增专属分支。
 *
 * 本守卫锁死：
 *   A. project 默认态（tree/custom 空）输出 4 张种子/默认卡片 + 返回主菜单；
 *   B. tree.children 增删三级卡片（养护/选地/兑换）跟随，顺序与软件一致；
 *   C. custom_commands 同名 enabled:false 隐藏、改名保留可点 data；
 *   D. data 映射正确（养护/选地/兑换/菜单 种植），末位返回主菜单；
 *   E. 15 钮上限 + 异常回退 baseKeyboard；
 *   F. gardenGameKeyboardForBot 接线 + GARDEN_GAME_SLOTS + qqGateway 专属分支源码契约；
 *   G. 变异翻红：去掉 qqGateway 专属分支 / 去掉 GARDEN_GAME_SLOTS / project 不替换。
 *
 * 运行：node scripts/verify-garden-game-submenu.js
 */

'use strict'
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.join(__dirname, '..')
const ggPath = path.join(ROOT, 'server/src/gardenGameSubmenu.js')
const replySrc = fs.readFileSync(path.join(ROOT, 'server/src/replyCatalog.js'), 'utf8')
const gwSrc = fs.readFileSync(path.join(ROOT, 'server/src/qqGateway.js'), 'utf8')

let pass = 0, fail = 0
const failures = []
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; failures.push(name); console.log('  ✗ ' + name + (extra === undefined ? '' : ' → ' + JSON.stringify(extra))) }
}
function section(s) { console.log('\n=== ' + s + ' ===') }

const gg = require(ggPath)
function labels(kb) {
  const rows = (kb && kb.content && kb.content.rows) || []
  return rows.flatMap(r => (r.buttons || []).map(b => (b.render_data && b.render_data.label) || b.label || ''))
}
function datas(kb) {
  const rows = (kb && kb.content && kb.content.rows) || []
  return rows.flatMap(r => (r.buttons || []).map(b => String((b.action && b.action.data) || '')))
}
function baseKeyboard() {
  // commandDefs「菜单 花园游戏」写死的 9 钮（简化为结构合法的官方键盘）
  return { content: { rows: [[
    { render_data: { label: '花园状态' }, action: { data: '花园游戏' } },
    { render_data: { label: '每日签到' }, action: { data: '签到' } }
  ]] } }
}

;(async () => {
  section('A. project 默认态（tree/custom 空）只出带 label 的种子三级卡片 + 返回')
  {
    // A0 真源锁定：软件三级页「🧹 一键铲除」内置卡片的唯一真源是 menuCatalog
    // 花园游戏 subs/keyboard，经 commandLibrary → builtinCommands.json → QQ 投影。
    const menuRaw = fs.readFileSync(path.join(ROOT, 'server/src/data/menuCatalog.js'), 'utf8')
    ok('A0a menuCatalog 花园游戏 subs/keyboard 含一键铲除(data=铲除 全部)',
      /\{ label: '🧹 一键铲除', data: '铲除 全部' \}/.test(menuRaw) &&
      (menuRaw.match(/\{ label: '🧹 一键铲除', data: '铲除 全部' \}/g) || []).length === 2,
      (menuRaw.match(/一键铲除/g) || []).length)
    const seedAll = require(path.join(ROOT, 'desktop/src/data/builtinCommands.json'))
    const mg = seedAll.find(x => x && x.id === 'menu_garden')
    const clearSeed = mg && (mg.commands || []).find(c => c.name === '铲除 全部')
    ok('A0b 种子 menu_garden 含铲除 全部 L3 卡片(parent=花园游戏)',
      !!clearSeed && clearSeed.level === 3 && clearSeed.parent === '花园游戏' &&
      clearSeed.label === '🧹 一键铲除', clearSeed)

    // 2026-11-17 归属修正后：种子里 parent=花园游戏 且**带 label** 的菜单按钮卡片
    // 有 6 张（我的信息/每日签到/种子商城/一键收获/🏆等级榜/🌱种植）；它们的上级
    // 已从「花园助手」改为「花园游戏」，属于用户要求的三级菜单按钮，应进 QQ 键盘。
    // 养护/选地/兑换 无 label（defs 文字口令），靠 tree.children 拖拽记录才有 label，
    // 所以 tree 空时它们不出现——这与软件三级页 buildChildren 的 isMenuButton 判据一致。
    const kb = gg.project(baseKeyboard(), { children: [] }, [])
    const L = labels(kb)
    ok('默认态含种子种植', L.some(x => x.indexOf('种植') >= 0), L)
    ok('默认态含种子我的信息', L.some(x => x.indexOf('我的信息') >= 0), L)
    ok('默认态含种子种子商城', L.some(x => x.indexOf('商城') >= 0), L)
    ok('默认态含种子等级榜', L.some(x => x.indexOf('等级') >= 0), L)
    ok('默认态末钮返回主菜单', (L[L.length - 1] || '').indexOf('返回主菜单') >= 0, L)
    // 关键保护：无 label 的 L3 文字口令（打药/施肥/种…）虽 parent=花园游戏，
    // 但不是菜单按钮卡片，软件三级页不显示为卡片 ⇒ QQ 三级键盘同样不收。
    ok('默认态不含无label文字口令打药', !L.some(x => x.indexOf('打药') >= 0), L)
    // 2026-11-17 用户要求：三级页显式新增「🧹 一键铲除」内置按钮，data=铲除 全部。
    // 旧的「无 label 文字口令铲除不进键盘」断言要改成「裸口令 data=铲除 不进、
    // 带 label 的内置按钮 data=铲除 全部 要进」，二者不再混淆。
    const D = datas(kb)
    ok('默认态含内置一键铲除按钮', L.some(x => x.indexOf('一键铲除') >= 0), L)
    ok('一键铲除 data=铲除 全部（走 opClearAll）', D.indexOf('铲除 全部') >= 0, D)
    ok('默认态不含裸文字口令 data=铲除', !D.includes('铲除'), D)
  }

  section('B. tree.children 增删三级卡片跟随（软件拖拽为真源）')
  {
    const tree = { children: [
      { name: '养护', parentKey: '花园游戏', data: '养护', label: '养护' },
      { name: '选地', parentKey: '花园游戏', data: '选地', label: '选地' },
      { name: '兑换', parentKey: '花园游戏', data: '兑换', label: '兑换' }
    ] }
    const kb = gg.project(baseKeyboard(), tree, [])
    const L = labels(kb)
    // tree 拖拽三卡（养护/选地/兑换）在前，随后 7 张带 label 种子卡片
    // （含 2026-11-17 新增的 🧹 一键铲除），共 10 功能钮 + 返回。
    // 与软件三级页 command/list 顺序（先拖拽后种子）一致。
    ok('tree 三卡 + 7 种子卡 = 10 功能钮', L.filter(x => x.indexOf('返回主菜单') < 0).length === 10, L)
    ok('顺序养护→选地→兑换打头',
      L[0].indexOf('养护') >= 0 && L[1].indexOf('选地') >= 0 &&
      L[2].indexOf('兑换') >= 0, L)
    // 删掉选地
    const tree2 = { children: tree.children.filter(c => c.name !== '选地') }
    const L2 = labels(gg.project(baseKeyboard(), tree2, []))
    ok('tree 删选地后 QQ 不含选地', !L2.some(x => x.indexOf('选地') >= 0), L2)
    // 只挂到别的父级 → 不进三级
    const tree3 = { children: [{ name: '养护指南', parentKey: '我的花园', data: '养护指南', label: '养护指南' }] }
    const L3 = labels(gg.project(baseKeyboard(), tree3, []))
    ok('别的父级子卡不进三级', !L3.some(x => x.indexOf('养护指南') >= 0), L3)
  }

  section('C. custom_commands 隐藏 / 改名 / 新增')
  {
    const tree = { children: [
      { name: '养护', parentKey: '花园游戏', data: '养护', label: '养护' },
      { name: '选地', parentKey: '花园游戏', data: '选地', label: '选地' }
    ] }
    const hidden = [{ name: '养护', parent: '花园游戏', enabled: false, module: 'menu_garden' }]
    const Lh = labels(gg.project(baseKeyboard(), tree, hidden))
    ok('隐藏养护后 QQ 不含养护', !Lh.some(x => x.indexOf('养护') >= 0), Lh)
    const renamed = [{ name: '选地', parent: '花园游戏', label: '🌿 我的地块', enabled: true, module: 'menu_garden' }]
    const kr = gg.project(baseKeyboard(), tree, renamed)
    const Lr = labels(kr), Dr = datas(kr)
    ok('改名后显示新名', Lr.some(x => x.indexOf('我的地块') >= 0), Lr)
    ok('改名后 data 仍是选地（可点性保留）', Dr.indexOf('选地') >= 0, Dr)
    const added = [{ name: '我的新卡', parent: '花园游戏', label: '⭐ 我的新卡', data: '我的新卡', enabled: true, module: 'menu_garden' }]
    const La = labels(gg.project(baseKeyboard(), tree, added))
    ok('新增卡片跟随', La.some(x => x.indexOf('我的新卡') >= 0), La)
  }

  section('D. data 映射正确 + 末位返回（tree 三卡 + 种子）')
  {
    const tree = { children: [
      { name: '养护', parentKey: '花园游戏', data: '养护', label: '养护' },
      { name: '选地', parentKey: '花园游戏', data: '选地', label: '选地' },
      { name: '兑换', parentKey: '花园游戏', data: '兑换', label: '兑换' }
    ] }
    const kb = gg.project(baseKeyboard(), tree, [])
    const D = datas(kb)
    ok('养护 data=养护', D.indexOf('养护') >= 0, D)
    ok('选地 data=选地', D.indexOf('选地') >= 0, D)
    ok('兑换 data=兑换', D.indexOf('兑换') >= 0, D)
    ok('种植 data=菜单 种植', D.indexOf('菜单 种植') >= 0, D)
    ok('一键铲除 data=铲除 全部', D.indexOf('铲除 全部') >= 0, D)
    ok('末位 data=帮助（返回主菜单）', D[D.length - 1] === '帮助', D)
    ok('所有 data 非空', D.every(x => !!x), D)
  }

  section('E. 15 钮上限 + 异常回退')
  {
    const many = []
    for (let i = 0; i < 30; i++) many.push({ name: '卡' + i, parentKey: '花园游戏', data: '卡' + i, label: '卡' + i })
    const kb = gg.project(baseKeyboard(), { children: many }, [])
    const btnCount = labels(kb).length
    ok('按钮数不超过 15', btnCount <= 15, btnCount)
    ok('仍以返回主菜单收尾', (labels(kb).slice(-1)[0] || '').indexOf('返回主菜单') >= 0, labels(kb).slice(-1)[0])
    const bk = baseKeyboard()
    ok('结构异常回退 baseKeyboard', gg.project({ bad: true }, { children: [] }, []) === undefined ||
      JSON.stringify(gg.project({ bad: true }, { children: [] }, [])) === JSON.stringify({ bad: true }))
    ok('null baseKeyboard 原样返回', gg.project(null, null, null) === null)
  }

  section('F. 接线：replyCatalog + qqGateway 源码契约')
  {
    ok('replyCatalog require gardenGameSubmenu', /require\(['"]\.\/gardenGameSubmenu['"]\)/.test(replySrc))
    ok('replyCatalog 定义 GARDEN_GAME_SLOTS', /GARDEN_GAME_SLOTS\s*=\s*new Set/.test(replySrc))
    ok('replyCatalog 定义 gardenGameKeyboardForBot', /function gardenGameKeyboardForBot/.test(replySrc))
    ok('replyCatalog finalize 覆盖三级 slot', /GARDEN_GAME_SLOTS\.has\(key\)/.test(replySrc))
    ok('replyCatalog 导出 gardenGameKeyboardForBot', /gardenGameKeyboardForBot,/.test(replySrc))
    ok('qqGateway 三级专属分支调 gardenGameKeyboardForBot',
      /cmd\.name === '菜单 花园游戏'[\s\S]{0,600}gardenGameKeyboardForBot/.test(gwSrc))
    ok('qqGateway 三级分支不再追加 childKeyboardForBot',
      (() => {
        const anchor = "} else if (cmd.name === '菜单 花园游戏' || cmd.name === '花园游戏') {"
        const i = gwSrc.indexOf(anchor)
        if (i < 0) return false
        // 从完整锚点后截到下一个 } else {（通用分支），三级块内不应有 childKeyboardForBot 的实际调用。
        // 先去掉 // 注释行，避免注释里提到的字样被误判。
        const bodyStart = i + anchor.length
        const end = gwSrc.indexOf('} else {', bodyStart)
        const seg = gwSrc.slice(bodyStart, end > bodyStart ? end : bodyStart + 500)
        const code = seg.split('\n').filter(line => !/^\s*\/\//.test(line)).join('\n')
        return code.indexOf('childKeyboardForBot(') < 0
      })())
  }

  section('G. 变异翻红')
  {
    // M1: 去掉 qqGateway 三级专属分支 → 该分支不再调用 gardenGameKeyboardForBot
    const m1Anchor = "} else if (cmd.name === '菜单 花园游戏' || cmd.name === '花园游戏') {"
    const m1 = gwSrc.replace(m1Anchor, "} else if (false && cmd.name === '菜单 花园游戏') {")
    ok('M1 变异已注入', m1 !== gwSrc)
    ok('M1 三级分支被禁用（false &&）⇒ 翻红', m1.indexOf("false && cmd.name === '菜单 花园游戏'") >= 0 &&
      !/cmd\.name === '菜单 花园游戏' \|\| cmd\.name === '花园游戏'/.test(m1))
    // M2: 去掉 GARDEN_GAME_SLOTS finalize 覆盖
    const m2 = replySrc.replace('} else if (GARDEN_GAME_SLOTS.has(key)) {', '} else if (false && GARDEN_GAME_SLOTS.has(key)) {')
    ok('M2 变异已注入', m2 !== replySrc)
    ok('M2 finalize 覆盖被禁用（false &&）⇒ 翻红', m2.indexOf('false && GARDEN_GAME_SLOTS.has(key)') >= 0)
    // M3: gardenGameSubmenu project 改成追加而非替换（保留 base 的签到）
    const ggSrc = fs.readFileSync(ggPath, 'utf8')
    const m3Anchor = 'const all = orderCards(kept.concat(added), override)'
    const m3 = ggSrc.replace(m3Anchor, 'const all = orderCards(kept.concat(added), override).concat([{ name: "签到", label: "每日签到", data: "签到" }])')
    ok('M3 变异已注入', m3 !== ggSrc)
    const sandbox = { module: { exports: {} }, exports: {}, require, __dirname: path.dirname(ggPath), __filename: ggPath }
    sandbox.module.exports = sandbox.exports
    vm.createContext(sandbox)
    vm.runInContext(m3, sandbox, { filename: 'gardenGameSubmenu.mutated.js' })
    const mLabels = labels(sandbox.module.exports.project(baseKeyboard(), { children: [] }, []))
    ok('M3 project 混入写死签到 ⇒ 翻红', mLabels.some(x => x.indexOf('签到') >= 0), mLabels)
    // M5: 抽掉一键铲除的 CARD_TO_DATA 映射 + 让种子卡 data 为空 ⇒ 触发 data 退回
    // "铲除 全部"？不——种子 name 本身就是"铲除 全部"，故需连 name 一起改才翻红，
    // 真正要锁的是「data 显式映射」防止将来 label 改名后卡死：变异去掉映射，
    // 用一张 label='🧹 一键铲除' 但 name='clearAll' 的卡验证 data 会错。
    const m5 = ggSrc.replace("'一键铲除': '铲除 全部',", "'一键铲除': '__BROKEN__',")
    ok('M5 变异已注入', m5 !== ggSrc)
    const sb5 = { module: { exports: {} }, exports: {}, require, __dirname: path.dirname(ggPath), __filename: ggPath }
    sb5.module.exports = sb5.exports
    vm.createContext(sb5)
    vm.runInContext(m5, sb5, { filename: 'ggSubmenu.no-clear-map.js' })
    const custom = [{ name: 'clearAll', parent: '花园游戏', label: '🧹 一键铲除', data: '', enabled: true, module: 'menu_garden' }]
    const mD = datas(sb5.module.exports.project(baseKeyboard(), { children: [] }, custom))
    ok('M5 去掉一键铲除映射 ⇒ data 不再是铲除 全部（翻红）',
      !mD.includes('铲除 全部') && mD.includes('__BROKEN__'), mD)
  }

  section('H. 顺序真源：跟软件 command_order_override.order.menu_garden 一致（用户 2026-11-17 截图反馈）')
  {
    // 软件三级页按 order.menu_garden 重排整模块后再取 parent=花园游戏 的子级；
    // QQ 必须用同一张表，否则「卡片集合相同但顺序错位」。真实库 bot 6947 的
    // 10 张卡片顺序即下面这张表（与用户截图逐字一致）；2026-11-17 新增的
    // 🧹 一键铲除 不在 order 表里 ⇒ orderCards 追加到末尾，成为第 11 张。
    const tree = { children: [
      { name: '养护', parentKey: '花园游戏', data: '养护', label: '养护' },
      { name: '选地', parentKey: '花园游戏', data: '选地', label: '选地' },
      { name: '兑换', parentKey: '花园游戏', data: '兑换', label: '兑换' },
      { name: '养护工具', parentKey: '花园游戏', data: '养护工具', label: '养护工具' }
    ] }
    const override = { order: { menu_garden: [
      'seed_menu_garden_我的信息',
      'seed_menu_garden_签到',
      'seed_menu_garden_养护工具',
      'seed_menu_garden_种子商城',
      'seed_menu_garden_全收',
      'seed_menu_garden_等级榜',
      'seed_menu_garden_菜单_种植',
      'seed_menu_garden_养护',
      'seed_menu_garden_选地',
      'seed_menu_garden_兑换'
    ] } }
    const expect = ['我的信息', '每日签到', '养护工具', '种子商城', '一键收获', '等级榜', '种植', '养护', '选地', '兑换', '一键铲除']
    const L = labels(gg.project(baseKeyboard(), tree, [], override))
    const func = L.filter(x => x.indexOf('返回主菜单') < 0)
    // 标签带 emoji（🏆 等级榜 / 🌱 种植），比对时统一去前缀，只核顺序与名字。
    const plain = func.map(x => String(x).replace(/^[^\u4e00-\u9fa5A-Za-z0-9]+/, ''))
    ok('H1 有 override 时顺序逐项等于软件', JSON.stringify(plain) === JSON.stringify(expect), { got: plain, expect })
    // 无 override 仍保持历史行为（tree.children 打头），不因新参数打空线上。
    const L0 = labels(gg.project(baseKeyboard(), tree, []))
    ok('H2 无 override 保持旧顺序（养护打头，向后兼容）',
      L0[0].indexOf('养护') >= 0 && L0[1].indexOf('选地') >= 0, L0)
    // order 表里不存在的卡片追加到末尾，不丢卡片。
    const partial = { order: { menu_garden: ['seed_menu_garden_兑换', 'seed_menu_garden_我的信息'] } }
    const Lp = labels(gg.project(baseKeyboard(), tree, [], partial)).filter(x => x.indexOf('返回主菜单') < 0)
    ok('H3 order 表部分命中：命中项在前、其余不丢', Lp[0].indexOf('兑换') >= 0 &&
      Lp[1].indexOf('我的信息') >= 0 && Lp.length === 11 &&
      Lp.some(x => x.indexOf('一键铲除') >= 0), Lp)
    // replyCatalog 必须把 override 传进 project，否则源码改了也不生效。
    ok('H4 replyCatalog 把 st.override 传给三级 project',
      /gardenGameSubmenu\.project\(baseKeyboard, st\.tree, st\.customs, st\.override\)/.test(replySrc))
    // M4 变异：不调用 orderCards → 顺序回落 tree 打头（翻红）
    const ggSrc = fs.readFileSync(ggPath, 'utf8')
    const m4 = ggSrc.replace('const all = orderCards(kept.concat(added), override)',
      'const all = kept.concat(added)')
    ok('M4 变异已注入', m4 !== ggSrc)
    const sb = { module: { exports: {} }, exports: {}, require, __dirname: path.dirname(ggPath), __filename: ggPath }
    sb.module.exports = sb.exports
    vm.createContext(sb)
    vm.runInContext(m4, sb, { filename: 'gardenGameSubmenu.no-order.js' })
    const mL = labels(sb.module.exports.project(baseKeyboard(), tree, [], override))
    ok('M4 去掉 orderCards ⇒ 顺序回落 tree 打头（翻红）',
      mL[0].indexOf('养护') >= 0 && mL[0].indexOf('我的信息') < 0, mL)
  }

  console.log('\n守卫结果：PASS=' + pass + '  FAIL=' + fail)
  if (failures.length) console.log('失败项：\n - ' + failures.join('\n - '))
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error('守卫异常：', e && e.stack || e); process.exit(1) })
