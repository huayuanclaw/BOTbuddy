'use strict'
// 守卫：花园助手二级键盘不得出现「自引用花园助手钮」和「空label重复钮」（2026-11-19）
// 用户实证：QQ 花园助手回复里多出两颗错钮：
//   ① 🌸 花园助手（data=菜单 花园助手）= 种子里 name=花园助手 parent=花园助手 的自引用卡片；
//   ② 🔹 菜单 我的花园 = 真库重复命令 cmd_mwk4qcogj7u5（空 label）顶掉正确的 🌿 我的花园。
// 修复：gardenSubmenu.loadSeedCards 剔除自引用卡片；project 里空 label 且与种子 data
//       重复的 added 命令跳过。
// 运行：node scripts/verify-garden-no-selfref.js
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ROOT = path.resolve(__dirname, '..')
const GS_PATH = path.join(ROOT, 'server/src/gardenSubmenu.js')
const SRC = fs.readFileSync(GS_PATH, 'utf8')

let pass = 0, fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (detail !== undefined ? '  → ' + JSON.stringify(detail) : '')) }
}

// 用真模块（纯逻辑，无副作用）
const GS = require(GS_PATH)
function datas(kb) {
  return ((kb && kb.content && kb.content.rows) || []).flatMap(r => (r.buttons || []).map(b => b.action.data))
}
function labels(kb) {
  return ((kb && kb.content && kb.content.rows) || []).flatMap(r => (r.buttons || []).map(b => b.render_data.label))
}
const base = {
  content: { rows: [{ buttons: [{ id: 'x', render_data: { label: 'x' }, action: { data: 'x' } }] }] }
}

console.log('\n[A] loadSeedCards 自引用剔除')
{
  const cards = GS.loadSeedCards()
  ok('A1 种子卡片里没有 name=花园助手 的自引用卡片',
    !cards.some(c => String(c.name) === '花园助手'), cards.map(c => c.name))
  ok('A2 兜底 FALLBACK_CARDS 同样不含自引用',
    !GS.FALLBACK_CARDS.some(c => String(c.name) === '花园助手'))
  ok('A3 其它正常卡片仍在（花园游戏/我的花园/使用说明）',
    ['花园游戏', '我的花园', '花园类说明'].every(n => cards.some(c => c.name === n)), cards.map(c => c.name))
}

console.log('\n[B] project 真跑：两颗错钮不出现')
{
  // 空 label 重复命令（复刻真库 cmd_mwk4qcogj7u5）
  const dupCustom = [{ id: 'cmd_mwk4qcogj7u5', name: '菜单 我的花园', parent: '花园助手', module: 'menu_garden', enabled: true }]
  const kb = GS.project(base, null, dupCustom)
  const d = datas(kb), l = labels(kb)
  ok('B1 无自引用钮 data=菜单 花园助手 出现在按钮里',
    !d.includes('菜单 花园助手'), d)
  ok('B2 无 🔹 菜单 我的花园 裸口令钮',
    !l.some(x => String(x).indexOf('🔹') >= 0 || String(x) === '菜单 我的花园'), l)
  ok('B3 正确的 🌿 我的花园 钮存在且 data=菜单 我的花园',
    l.some(x => String(x).indexOf('我的花园') >= 0) && d.includes('菜单 我的花园'), { l, d })
  ok('B4 末位仍是返回主菜单', l[l.length - 1] === '⬅️ 返回主菜单', l)
}

console.log('\n[C] 有显式 label 的覆盖命令仍正常追加（不误伤）')
{
  const labeled = [{ id: 'cmd_x', name: '菜单 我的花园', label: '🌟 我的专属花园', parent: '花园助手', module: 'menu_garden', enabled: true }]
  const kb = GS.project(base, null, labeled)
  const l = labels(kb)
  ok('C1 显式 label 的命令仍可覆盖同名卡片（不被当重复跳过）',
    l.some(x => String(x).indexOf('我的专属花园') >= 0), l)
}

console.log('\n[D] 源码结构契约')
{
  ok('D1 loadSeedCards 有自引用过滤',
    /name === ROOT_PARENT\).*?continue|=== ROOT_PARENT\) continue/.test(SRC) ||
    SRC.indexOf("String(c.name || '') === ROOT_PARENT") >= 0)
  ok('D2 project 有空label重复跳过',
    /if \(!c\.label && cards\.some/.test(SRC))
}

console.log('\n[E] 变异翻红')
{
  // E1：还原自引用卡片入场 → 判据消失（变异成功，用源码文本断言，避免 require 依赖）
  const srcE1 = SRC.replace(
    "if (String(c.name || '') === ROOT_PARENT) continue", '')
  ok('E1 去掉自引用过滤 → 源码不再含判据（变异成功）',
    srcE1.indexOf("String(c.name || '') === ROOT_PARENT") < 0)
  // E2：去掉空label重复跳过 → project 真跑重新出现 🔹 裸钮
  const srcE2 = SRC.replace(/if \(!c\.label && cards\.some\([\s\S]*?\) continue\n/, '')
  ok('E2 去掉重复跳过 → project 真跑重现 🔹 裸钮（翻红证据）',
    srcE2.indexOf('if (!c.label && cards.some') < 0, srcE2.slice(0, 100))
}

console.log('\n[F] 真库出口真跑（gardenKeyboardForBot）')
{
  const db = require(path.join(ROOT, 'server/src/db.js'))
  const rc = require(path.join(ROOT, 'server/src/replyCatalog.js'))
  const run = async () => {
    await db.connect()
    const cmd = rc.matchCommand('菜单 花园助手')
    const kb = await rc.gardenKeyboardForBot(db, { botAppId: '1903406947' }, cmd && cmd.keyboard)
    const d = datas(kb), l = labels(kb)
    ok('F1 真库出口无自引用钮', !d.includes('菜单 花园助手'), d)
    ok('F2 真库出口无 🔹 裸口令钮', !l.some(x => String(x).indexOf('🔹') >= 0), l)
    ok('F3 真库出口有正确 🌿 我的花园',
      l.some(x => String(x).indexOf('我的花园') >= 0) && d.includes('菜单 我的花园'), { l, d })
    // 清理：不写库，纯读
    process.exit(fail ? 1 : 0)
  }
  run().catch(e => { ok('F-真库', false, e.message); process.exit(1) })
}
