/**
 * 花园助手子菜单顺序覆盖守卫（真跑，无 DB 依赖）
 * ─────────────────────────────────────────────────────────
 * 校验「命令库菜单库改 花园助手 二级按钮顺序」能正确投射到 QQ 机器人子菜单键盘：
 *   · 无覆盖 / 空覆盖 → 回退写死键盘（8 项 + 返回主菜单），顺序与历史写死版一致；
 *   · 有 command_order_override.order['menu_garden'] 覆盖 → 子菜单按覆盖序重排；
 *   · 命令 id 解析：seed_menu_garden_<name> → name，且只渲染 SPEC 内已知 8 项（filterKnown）；
 *   · 小程序入口(__MINI_PROGRAM_LINK__) 占位必须被真实链接替换；
 *   · 末位「返回主菜单」data='帮助' 不自动发送（enter:false），其余 enter:true；
 *   · 2 列排布，QQ 内联键盘结构正确。
 *
 * 运行：node scripts/verify-garden-submenu-order.js
 */

const gs = require('../cloudfunctions/qq-bot-webhook/garden_submenu')

let pass = 0
let fail = 0
function ok(cond, label) {
  if (cond) { pass++ } else { fail++; console.error('  ✗ ' + label) }
}
function eq(a, b, label) {
  ok(JSON.stringify(a) === JSON.stringify(b), label + '（期望 ' + JSON.stringify(b) + '，实得 ' + JSON.stringify(a) + '）')
}

// 工具：从 toOfficial 输出抽取扁平 [label|data,...]
function flat(kb) {
  return (kb.content.rows || []).flatMap(r => (r.buttons || []).map(b => b.render_data.label + '|' + b.action.data))
}
function flatLabels(kb) {
  return (kb.content.rows || []).flatMap(r => (r.buttons || []).map(b => b.render_data.label))
}

const MINI = 'https://m.q.qq.com/a/p/TESTAPPID'

console.log('① 无覆盖 / 空覆盖：pickOrderedIds 必须返回 null（触发回退键盘）')
ok(gs.pickOrderedIds(null) === null, 'null → null')
ok(gs.pickOrderedIds(undefined) === null, 'undefined → null')
ok(gs.pickOrderedIds({}) === null, '{} → null')
ok(gs.pickOrderedIds({ order: {} }) === null, '{order:{}} → null')
ok(gs.pickOrderedIds({ order: { other: ['a'] } }) === null, '命中不到 menu_garden 键 → null')

console.log('② 有覆盖：pickOrderedIds 按 MODULE_KEYS 命中 menu_garden')
const OV = ['seed_menu_garden_绑定', 'seed_menu_garden_花园游戏', 'seed_menu_garden_我的花园',
  'seed_menu_garden_人格', 'seed_menu_garden_花卉', 'seed_menu_garden_天气',
  'seed_menu_garden_花卉分类', 'seed_menu_garden_本机花园']
eq(gs.pickOrderedIds({ order: { menu_garden: OV } }), OV, 'order.menu_garden 命中')
eq(gs.pickOrderedIds({ order: { '花园助手': OV } }), OV, 'order.花园助手 兼容别名命中')

console.log('③ resolveNames：seed_<mod>_<name> 解析为命令名（cmd / 标题两种别名都覆盖）')
eq(gs.resolveNames(OV, null),
  ['绑定', '花园游戏', '我的花园', '人格', '花卉', '天气', '花卉分类', '本机花园'],
  'id → name 解析正确')
// 自定义命令查表 + 兜底直接用 id
eq(gs.resolveNames(['custom_xyz', 'seed_menu_garden_绑定'], { custom_xyz: '我的自定义' }),
  ['我的自定义', '绑定'], 'customMap 优先 + 兜底 id')

console.log('④ filterKnown：只保留 SPEC 内已知 8 项，丢弃合并进来的 defs 命令')
const mixed = ['绑定', '花园游戏', '浇水', '我的花园', '人格', '病虫害诊断', '花卉', '天气', '花卉分类', '本机花园']
eq(gs.filterKnown(mixed),
  ['绑定', '花园游戏', '我的花园', '人格', '花卉', '天气', '花卉分类', '本机花园'],
  '过滤掉非 SPEC 命令，保留 8 项且保序')

console.log('⑤ buildGardenRows：2 列排布 + 末位「返回主菜单」+ 小程序链接替换')
const rows = gs.buildGardenRows(
  ['绑定', '花园游戏', '我的花园', '人格', '花卉', '天气', '花卉分类', '本机花园'], MINI)
ok(rows.length === 5, '8 项 + 返回主菜单 = 5 行（2 列）')
eq(rows[4], [{ label: '⬅️ 返回主菜单', data: '帮助' }], '末行仅「返回主菜单」')
// 小程序入口/本机花园 占位被替换
const flatRows = rows.flatMap(r => r.map(b => b.label + '|' + b.data))
ok(flatRows.some(s => s.indexOf(MINI) >= 0), '小程序入口/本机花园 链接已被真实 MINI 替换')

console.log('⑥ toOfficial：QQ 官方内联键盘结构 + enter 语义')
const kb = gs.toOfficial(rows)
ok(kb && kb.content && Array.isArray(kb.content.rows), '结构含 content.rows')
ok(kb.content.rows.every(r => r.buttons.every(b => b.action && b.action.type === 2 && b.action.permission && b.action.permission.type === 2)), '每个按钮 action.type=2 + permission.type=2')
const back = kb.content.rows[kb.content.rows.length - 1].buttons[0]
ok(back.action.data === '帮助' && back.action.enter === false, '返回主菜单 enter:false')
const first = kb.content.rows[0].buttons[0]
ok(first.action.enter === true, '普通按钮 enter:true（点击即发送）')

console.log('⑦ 完整链路：无覆盖 → 回退键盘（与历史写死版逐字一致，9 钮含返回主菜单）')
const fb = gs.toOfficial(gs.FALLBACK_KEYBOARD)
const fbLabels = flatLabels(fb)
ok(fbLabels.length === 9, '回退键盘共 9 钮（8 功能 + 返回主菜单）')
eq(fbLabels,
  ['🔐 账号绑定', '🌻 花园游戏', '🌿 我的花园', '🎯 趣味测试',
   '🌸 花卉知识', '🌤 天气资讯', '🌺 花卉分类', '📱 小程序入口', '⬅️ 返回主菜单'],
  '回退键盘顺序与历史写死版一致')

console.log('⑧ 完整链路：有覆盖 → 子菜单按覆盖序重排（验证「命令库改序 → 机器人同步」）')
const reversed = OV.slice().reverse() // 本机花园 → 绑定
const namesR = gs.resolveNames(reversed, null)
const knownR = gs.filterKnown(namesR)
const rowsR = gs.buildGardenRows(knownR, MINI)
const kbR = gs.toOfficial(rowsR)
const labelsR = flatLabels(kbR)
ok(labelsR[0] === '📱 本机花园', '覆盖序生效：首位变为本机花园')
ok(labelsR[labelsR.length - 2] === '🔐 账号绑定', '覆盖序生效：账号绑定落到返回主菜单前')
ok(labelsR[labelsR.length - 1] === '⬅️ 返回主菜单', '末位仍为返回主菜单')

console.log('')
console.log('守卫结果：' + pass + ' 通过 / ' + fail + ' 失败')
process.exit(fail === 0 ? 0 : 1)
