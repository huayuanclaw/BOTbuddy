/**
 * 完整列表层级归属守卫（2026-11-20 用户诉求）：
 *   逐项核对所有下级按钮的父子关系；把错误挂在「📖 使用说明」下的 30 个功能命令
 *   全部归到「🌸 花园助手」下；使用说明只保留 4 个分类说明页。
 *
 * 根因：commandLibrary.js 的 DEF_TO_TOP 把 core / menu_panel / hello_demo 三个
 *       旧 defs 模块统一映射到「使用说明」，功能命令（开启群发 / 我的ID /
 *       我的位置 / 面板管理…）被塞进说明节点。
 * 修复：buildCommandModules 的 ②-b rehomeHelpDefs：定向把这些 defs 命令迁到
 *       menu_garden、parent=花园助手；同名 garden 已有真源的丢弃副本；
 *       功能 defs_kb 子按钮跟随迁移；parent=帮助 的导航 defs_kb 丢弃。
 *       QQ 花园二级键盘投影 11 张卡片逐字不变（由 verify-garden-submenu-sync 锁定）。
 *
 * 校验：A 真源结构 / B 种子产物 / C 逐项归属 + 悬空 / D 变异翻红。
 * 运行：node scripts/verify-command-hierarchy-attribution.js
 */
'use strict'
const fs = require('fs'), vm = require('vm'), path = require('path')
const ROOT = path.join(__dirname, '..')
const LIB_PATH = path.join(ROOT, 'server/src/data/commandLibrary.js')
const SEED_PATH = path.join(ROOT, 'desktop/src/data/builtinCommands.json')
const SRC = fs.readFileSync(LIB_PATH, 'utf8')
const SEED = JSON.parse(fs.readFileSync(SEED_PATH, 'utf8'))
const DIR = path.dirname(LIB_PATH)

let pass = 0, fail = 0, mutations = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; bad.push(name); console.log('  ✗ ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 500))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }
function load(src) {
  const m = { exports: {} }
  const rq = (n) => n.startsWith('.') ? require(path.join(DIR, n)) : require(n)
  vm.runInNewContext(src, { module: m, exports: m.exports, require: rq, console, Set, Map, Object, Array, String, Number, JSON, RegExp, Boolean, Math })
  return m.exports
}
function lab(s) { return String(s == null ? '' : s).replace(/^[^\u4e00-\u9fa5A-Za-z0-9]+/, '').trim() || String(s || '') }
const REHOME_MODS = ['core', 'menu_panel', 'hello_demo']
// 截图点名 + 同类：这些命令必须归到花园助手、不再挂使用说明
const MUST_GARDEN = ['开启群发', '我的ID', '我的位置', '花园助手', 'reload', '关闭群发',
  '分享链接', '在线', '小程序', '帮助', '提醒', '撤回', '清除定位', '群列表', '菜单',
  '设置管理员', '验证码', '删面板', '建面板', '改面板', '查菜单', '查面板', '清菜单',
  '设菜单', '今日名言', '你好']
// 花园已有真源的同名命令：不再在 help 留副本（garden 侧必须存在）
const DEDUP_TO_GARDEN = ['绑定', '绑定 状态', '菜单 绑定', '菜单 花园助手']
const HELP_PAGES = ['花园类说明', '内容类说明', '群聊类说明', '快速上手']

function main() {
  const lib = load(SRC)
  const mods = lib.buildCommandModules()
  const help = mods.find(m => m.id === 'menu_help')
  const garden = mods.find(m => m.id === 'menu_garden')
  const seedHelp = SEED.find(m => m.id === 'menu_help')
  const seedGarden = SEED.find(m => m.id === 'menu_garden')

  section('A. 真源结构')
  ok('A0 真实源码有 ②-b rehomeHelpDefs 定向归属修正',
    /rehomeHelpDefs/.test(SRC) && /REHOME\s*=\s*\{\s*core:\s*true,\s*menu_panel:\s*true,\s*hello_demo:\s*true/.test(SRC))
  ok('A1 不改 DEF_TO_TOP / DEF_MODULE_TO_MENU（避免污染 QQ 投影/检索按钮）',
    /core: '使用说明'/.test(SRC) && /menu_panel: '使用说明'/.test(SRC) && /hello_demo: '使用说明'/.test(SRC))
  ok('A2 menu_help 下 parent=使用说明 恰好只剩 4 个说明分类页',
    help.commands.filter(c => c.parent === '使用说明').length === 4 &&
    HELP_PAGES.every(n => help.commands.some(c => c.name === n && c.parent === '使用说明')),
    help.commands.filter(c => c.parent === '使用说明').map(c => c.name))
  ok('A3 menu_help 下 parent=花园助手 残留为 0（功能命令已全部迁走）',
    help.commands.filter(c => c.parent === '花园助手').length === 0,
    help.commands.filter(c => c.parent === '花园助手').map(c => c.name))

  section('B. 种子产物（前端完整列表读它）')
  ok('B0 种子 menu_help 下 parent=使用说明 恰好 4 条',
    seedHelp.commands.filter(c => c.parent === '使用说明').length === 4,
    seedHelp.commands.filter(c => c.parent === '使用说明').map(c => c.name))
  ok('B1 种子 menu_help 下无 parent=花园助手 的悬空命令',
    seedHelp.commands.filter(c => c.parent === '花园助手').length === 0)

  section('C. 逐项核对：30 个功能命令归属 garden')
  const missing = MUST_GARDEN.filter(n => !garden.commands.some(c => c.name === n && c.parent === '花园助手'))
  ok('C1 截图点名 + 同类的功能命令全部归到 garden(parent=花园助手)', missing.length === 0, missing)
  const stillHelp = MUST_GARDEN.filter(n => seedHelp.commands.some(c => c.name === n && String(c.source || '') === 'defs'))
  ok('C2 这些 defs 命令不再留在 help（种子侧）', stillHelp.length === 0, stillHelp)
  const dedupMissing = DEDUP_TO_GARDEN.filter(n => !garden.commands.some(c => c.name === n))
  ok('C3 garden 已有真源的同名命令仍在（副本去重不丢功能）', dedupMissing.length === 0, dedupMissing)
  const seedMust = MUST_GARDEN.filter(n => !seedGarden.commands.some(c => c.name === n && c.parent === '花园助手'))
  ok('C4 种子侧同样逐项归位', seedMust.length === 0, seedMust)
  // 悬空审计：每个模块内 parent 必须能在同模块找到上级（排除已知设计性 parent）
  const DESIGN_PARENTS = new Set(['账号绑定', '花卉知识', '天气资讯'])
  const orphan = []
  for (const m of mods) {
    const keys = new Set([lab(m.name)])
    for (const c of m.commands) { keys.add(lab(c.label || c.name)); keys.add(String(c.name || '')) }
    for (const c of m.commands) {
      const p = String(c.parent || '')
      if (p && !keys.has(p) && !DESIGN_PARENTS.has(p)) orphan.push(m.id + '::' + c.name + '→' + p)
    }
  }
  // 只断言 help / garden 两模块不新增悬空（其它模块的历史设计性 parent 不在本轮范围）
  const hgOrphan = orphan.filter(x => x.indexOf('menu_help::') === 0 || x.indexOf('menu_garden::') === 0)
  ok('C5 help / garden 模块无归属悬空', hgOrphan.length === 0, hgOrphan.slice(0, 15))
  // 无重名
  for (const [tag, m] of [['真源', garden], ['种子', seedGarden]]) {
    const names = m.commands.map(c => String(c.name || ''))
    ok('C6 ' + tag + ' garden 模块内无重名命令', new Set(names).size === names.length)
  }

  section('D. 变异翻红')
  // D1 把 ②-b 整段抹掉 → C2 应翻红（defs 命令仍留在 help）
  {
    const start = SRC.indexOf('  (function rehomeHelpDefs() {')
    const end = SRC.indexOf('  // ③ 每个一级节点内按 level 稳定升序', start)
    if (start < 0 || end < 0) throw new Error('变异锚点未找到: rehomeHelpDefs 段')
    const mutant = SRC.slice(0, start) + SRC.slice(end)
    const mlib = load(mutant)
    const mh = mlib.buildCommandModules().find(m => m.id === 'menu_help')
    const left = MUST_GARDEN.filter(n => mh.commands.some(c => c.name === n && c.source === 'defs'))
    ok('D1 去掉归属修正 → 功能命令仍挂 help（翻红）', left.length > 0, left.slice(0, 5))
    mutations++
  }
  // D2 把 rehome 模块集合清空 → A1 契约翻红
  {
    const mutant = SRC.replace(/REHOME\s*=\s*\{\s*core:\s*true,\s*menu_panel:\s*true,\s*hello_demo:\s*true\s*\}/, 'REHOME = {}')
    ok('D2 rehome 集合清空 → 源码契约翻红',
      !/REHOME\s*=\s*\{\s*core:\s*true/.test(mutant))
    const mh = load(mutant).buildCommandModules().find(m => m.id === 'menu_help')
    const left = MUST_GARDEN.filter(n => mh.commands.some(c => c.name === n && c.source === 'defs'))
    ok('D2b rehome 集合清空 → 命令仍错误挂 help（翻红）', left.length > 0, left.slice(0, 5))
    mutations++
  }
  // D3 把投影污染约束去掉（把 parent=帮助 的 defs_kb 也迁走）→ 归类守卫应能识别 garden 多出帮助分组
  {
    const mutant = SRC.replace(" && c.parent !== '帮助'", '').replace(/if \(c\.source === 'defs_kb' && c\.parent === '帮助'\) \{[\s\S]*?\n      \} else if/, "if (false) { } else if")
    const mg = load(mutant).buildCommandModules().find(m => m.id === 'menu_garden')
    function isBtn(c) { return Number(c.level || 2) > 1 && (!!c.label || c.builtin === false) }
    const hasHelpGroup = mg.commands.some(c => c.name === '帮助') &&
      mg.commands.some(c => isBtn(c) && c.parent === '帮助')
    ok('D3 误迁「帮助」导航按钮 → garden 多出帮助分组（翻红证据）', hasHelpGroup)
    mutations++
  }

  console.log('\n=========== 结果：' + pass + ' PASS / ' + fail + ' FAIL，变异 ' + mutations + ' 组 ===========')
  if (fail) console.log('失败项：' + bad.join(' | '))
  process.exit(fail ? 1 : 0)
}
main()
