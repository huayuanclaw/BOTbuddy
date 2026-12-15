/**
 * 花园游戏命令层级归属守卫（真跑 + 种子一致性 + 变异翻红，2026-11-17）
 * ────────────────────────────────────────────────────────────────────────
 * 用户需求：花园游戏是二级菜单；其下的操作命令
 *（养护/选地/兑换/全收/我的信息/打药/施肥/浇/种/种子商城/等级榜/签到/
 *  花园游戏指令/铲除，另含同类「收获」）都应是三级菜单按钮，
 * 上级=花园游戏，层级路径=花园助手 › 花园游戏 › X。
 *
 * 锁死：
 *   A. 真源 commandLibrary.js：GARDEN_GAME_L3 集合齐全；buildBuiltinModules
 *      真跑后这 15 条 L3 + parent=花园游戏 + 三级路径；
 *   B. 两个二级入口（花园游戏 / 菜单 花园游戏）保持 L2 + parent=花园助手；
 *   C. 派生产物 builtinCommands.json 与真源逐条一致（种子没漏重新生成）；
 *   D. 其它模块 defs 命令不被误伤（level 仍 2、path 两级）；
 *   E. 变异翻红：去掉 GARDEN_GAME_L3 判定 / 从集合删一条 / 三级路径改两级 /
 *      误纳其它模块命令。
 *
 * 运行：node scripts/verify-garden-game-levels.js
 */
'use strict'
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.join(__dirname, '..')
const LIB_FILE = path.join(ROOT, 'server/src/data/commandLibrary.js')
const libSrc = fs.readFileSync(LIB_FILE, 'utf8')
const seed = JSON.parse(fs.readFileSync(path.join(ROOT, 'desktop/src/data/builtinCommands.json'), 'utf8'))

let pass = 0, fail = 0
const failures = []
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; failures.push(name); console.log('  ✗ ' + name + (extra === undefined ? '' : ' → ' + JSON.stringify(extra))) }
}
function section(s) { console.log('\n=== ' + s + ' ===') }

// 用户点名的三级命令（截图逐项）+ 同类「收获」。
const L3_NAMES = [
  '养护', '选地', '兑换', '全收', '我的信息', '打药', '收获', '施肥',
  '浇', '种', '种子商城', '等级榜', '签到', '花园游戏指令', '铲除'
]
const L2_ENTRIES = ['花园游戏', '菜单 花园游戏']

function loadLib(code) {
  const m = { exports: {} }
  const req = (id) => id.charAt(0) === '.' ? require(path.resolve(path.dirname(LIB_FILE), id)) : require(id)
  new Function('require', 'module', 'exports', '__filename', '__dirname', code)(
    req, m, m.exports, LIB_FILE, path.dirname(LIB_FILE))
  return m.exports
}
function replaceOnce(src, from, to, label) {
  if (src.indexOf(from) < 0) throw new Error(label + ' 锚点不存在')
  const i = src.indexOf(from)
  return src.slice(0, i) + to + src.slice(i + from.length)
}

const lib = loadLib(libSrc)

;(async () => {
  section('A. 真源 GARDEN_GAME_L3 集合 + buildBuiltinModules 真跑')
  {
    const set = lib.GARDEN_GAME_L3
    ok('A1 导出 GARDEN_GAME_L3 集合', set instanceof Set, typeof set)
    for (const n of L3_NAMES) ok('A1 集合含「' + n + '」', set && set.has(n))
    ok('A2 集合不含二级入口「花园游戏」', !set.has('花园游戏'))
    ok('A2 集合不含二级入口「菜单 花园游戏」', !set.has('菜单 花园游戏'))

    const mods = lib.buildBuiltinModules()
    const garden = mods.find(m => m.id === 'menu_garden')
    ok('A3 buildBuiltinModules 含 menu_garden', !!garden)
    for (const n of L3_NAMES) {
      const c = (garden.commands || []).find(x => x.name === n)
      ok('A4 「' + n + '」L3+上级花园游戏+三级路径',
        !!c && c.level === 3 && c.parent === '花园游戏' &&
        String(c.path).indexOf('花园助手 › 花园游戏 › ') === 0,
        c && { level: c.level, parent: c.parent, path: c.path })
    }
  }

  section('B. 二级入口保持 L2')
  {
    const garden = lib.buildBuiltinModules().find(m => m.id === 'menu_garden')
    for (const n of L2_ENTRIES) {
      const c = (garden.commands || []).find(x => x.name === n)
      ok('B1 「' + n + '」仍 L2 + parent=花园助手',
        !!c && c.level === 2 && c.parent === '花园助手',
        c && { level: c.level, parent: c.parent })
    }
  }

  section('C. 派生产物 builtinCommands.json 与真源一致')
  {
    const garden = seed.find(m => m.id === 'menu_garden')
    ok('C1 种子含 menu_garden', !!garden)
    for (const n of L3_NAMES) {
      const c = (garden.commands || []).find(x => x.name === n)
      ok('C2 种子「' + n + '」L3+上级花园游戏+三级路径',
        !!c && c.level === 3 && c.parent === '花园游戏' &&
        String(c.path).indexOf('花园助手 › 花园游戏 › ') === 0,
        c && { level: c.level, parent: c.parent, path: c.path })
    }
    for (const n of L2_ENTRIES) {
      const c = (garden.commands || []).find(x => x.name === n)
      ok('C3 种子「' + n + '」仍 L2', !!c && c.level === 2 && c.parent === '花园助手',
        c && { level: c.level, parent: c.parent })
    }
  }

  section('D. 其它模块命令不被误伤')
  {
    // 注意：必须用 buildCommandModules()（保留 source/legacyModule），
    // buildBuiltinModules() 的轻量投影会丢掉 source，无法区分 defs 与菜单按钮。
    const full = lib.buildCommandModules()
    const others = full.filter(m => m.id !== 'menu_garden')
    const defsCmds = []
    for (const m of others) for (const c of (m.commands || [])) {
      if (c.source === 'defs') defsCmds.push({ m: m.id, c })
    }
    ok('D1 存在其它模块 defs 命令可校验', defsCmds.length > 0, defsCmds.length)
    const hurt = defsCmds.filter(({ c }) => c.level !== 2 || String(c.path).split('›').length > 2)
    ok('D1 其它模块 defs 命令仍 L2 + 两级路径（未被三级化）', hurt.length === 0,
      hurt.slice(0, 5).map(({ m, c }) => ({ module: m, name: c.name, level: c.level, path: c.path })))

    // 健康知识的 L3 是菜单按钮键盘本身的层级（source='menu'），不是本次被误伤的 defs。
    const health = others.find(m => m.id === 'menu_health')
    const hDefs = health ? (health.commands || []).filter(c => c.source === 'defs') : []
    ok('D2 健康知识模块无 defs 命令被三级化', !!health && hDefs.length === 0, hDefs.map(c => c.name))
  }

  section('E. 变异翻红')
  {
    // E1: ② 段去掉 GARDEN_GAME_L3 判定（一律 L2）
    const e1src = replaceOnce(libSrc,
      'const isGardenL3 = GARDEN_GAME_L3.has(String(c.name || \'\'))',
      'const isGardenL3 = false', 'E1')
    const e1 = loadLib(e1src)
    const g1 = e1.buildBuiltinModules().find(m => m.id === 'menu_garden')
    const c1 = (g1.commands || []).find(x => x.name === '签到')
    ok('E1 去掉三级判定 → 签到回落 L2（翻红）', !!c1 && c1.level === 2, c1 && c1.level)

    // E2: 集合删一条
    const e2src = replaceOnce(libSrc,
      "  '浇', '种', '种子商城', '等级榜', '签到', '花园游戏指令', '铲除'",
      "  '浇', '种', '种子商城', '等级榜', '花园游戏指令', '铲除'", 'E2')
    const e2 = loadLib(e2src)
    ok('E2 集合删「签到」→ 集合不再含它（翻红）', !e2.GARDEN_GAME_L3.has('签到'))

    // E3: 三级路径改回两级。
    // 必须选「纯 defs」命令：签到/等级榜/全收 等的最终路径来自 collectMenuButtons()
    // 的带 label 菜单按钮（aliasOf:'defs'），改 ② 段 path 不会影响它们。
    // 打药 无 label、只在 ② 段生成，能真实反映该行改动。
    const e3src = replaceOnce(libSrc,
      "path: isGardenL3 ? '花园助手 › 花园游戏 › ' + c.name : parent + ' › ' + c.name,",
      "path: parent + ' › ' + c.name,", 'E3')
    const e3 = loadLib(e3src)
    const g3 = e3.buildBuiltinModules().find(m => m.id === 'menu_garden')
    const c3 = (g3.commands || []).find(x => x.name === '打药')
    ok('E3 三级路径改两级 → 打药 path 无「花园游戏」段（翻红）',
      !!c3 && String(c3.path).indexOf('花园游戏') < 0, c3 && c3.path)

    // E4: 误把其它模块命令塞进三级集合 → D1 口径应能检出跨模块误伤。
    const e4src = replaceOnce(libSrc,
      "  '浇', '种', '种子商城', '等级榜', '签到', '花园游戏指令', '铲除'",
      "  '浇', '种', '种子商城', '等级榜', '签到', '花园游戏指令', '铲除', '二手交易'", 'E4')
    const e4 = loadLib(e4src)
    const e4Hurt = []
    for (const m of e4.buildCommandModules()) {
      if (m.id === 'menu_garden') continue
      for (const c of (m.commands || [])) if (c.source === 'defs' && c.level !== 2) e4Hurt.push(c.name)
    }
    ok('E4 误纳其它模块命令 → 跨模块三级化可检出（翻红）', e4Hurt.includes('二手交易'), e4Hurt.slice(0, 5))
  }

  console.log('\n守卫结果：PASS=' + pass + '  FAIL=' + fail)
  if (fail) { console.log('失败项：\n  - ' + failures.join('\n  - ')); process.exit(1) }
  console.log('✅ 花园游戏命令层级归属正确（15 条 L3 + 2 入口 L2）')
})().catch(e => { console.error(e); process.exit(1) })
