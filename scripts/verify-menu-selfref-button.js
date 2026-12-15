'use strict'
/**
 * 菜单视图自指按钮守卫（2026-11-19「🌻 花园游戏」下钻页多一颗点回自己的按钮）
 * ─────────────────────────────────────────────────────────────────────
 * 场景：软件命令库菜单视图点开「🌻 花园游戏」，下钻页第一颗又是「🌻 花园游戏」
 *       （data=花园游戏），点它回到自己；QQ 图里没有这颗。
 * 根因：种子键盘首钮 data 常等于命令自己的 name，buildKeyboardChildren 用 resolveCmdHit
 *       命中命令自身后照常投影成子节点。QQ 侧 childSubmenu used 去重 / gardenGameSubmenu
 *       PARENT_KEYS 早已排除，软件侧漏了。
 * 判据：严格 bt.data === cmd.name 才剔除；别名命中（保洁/抽卡记录）是有效子钮，不误删。
 *
 * 校验：A 源码契约 / B 纯函数真跑（自指剔除+别名不误伤+普通钮保留）/ C 真库出口 / D 变异翻红
 * 运行：node scripts/verify-menu-selfref-button.js
 */
const fs = require('fs')
const path = require('path')
const ROOT = path.join(__dirname, '..')
const TSX = fs.readFileSync(path.join(ROOT, 'desktop/src/pages/commands/Commands.page.tsx'), 'utf8').replace(/\r\n/g, '\n')
const esbuild = require(path.join(ROOT, 'desktop/node_modules/esbuild'))

let pass = 0, fail = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  [ok] ' + name) }
  else { fail++; bad.push(name); console.log('  [FAIL] ' + name + (detail === undefined ? '' : '  -> ' + String(JSON.stringify(detail)).slice(0, 400))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }
function replaceOnce(src, from, to, label) {
  const i = src.indexOf(from)
  if (i < 0) throw new Error('变异锚点未找到: ' + label)
  if (src.indexOf(from, i + 1) >= 0) throw new Error('变异锚点不唯一: ' + label)
  return src.slice(0, i) + to + src.slice(i + from.length)
}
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
const NAMES = [
  'labelOf', 'plainTitle', 'iconOf', 'isMenuButton', 'isSysCmd', 'tileOf', 'parentOf', 'matchKeyOf',
  'keyboardRowsOf', 'keyboardButtonsOf', 'pageChainButtons', 'matchesCmdName', 'isNavKeyboardButton',
  'isBankedButton', 'resolveCmdHit', 'buildKeyboardChildren'
]
function loadFns(src) {
  let code = 'const MENU_MAX_DEPTH = 24; const KB_DEEP_MAX = 2;\n' +
    'function kbStat(kb:any){if(!kb)return{rows:0,buttons:0};const rows=(kb.content&&kb.content.rows)||kb.rows||(Array.isArray(kb)?kb:[])||[];' +
    'let b=0;for(const r of rows)b+=((r&&r.buttons)||(Array.isArray(r)?r:[])||[]).length;return{rows:rows.length,buttons:b};}\n' +
    NAMES.map(n => grab(src, n)).join('\n') + '\nreturn {' + NAMES.join(',') + '}'
  const js = esbuild.transformSync(code, { loader: 'ts', format: 'cjs' }).code
  return new Function(js)()
}
const F = loadFns(TSX)

function keyboard(rows) {
  return { content: { rows: rows.map(r => ({ buttons: r.map((b, i) => ({
    id: 'btn_' + i, render_data: { label: b[0] }, action: { data: b[1], type: 2, enter: true }
  })) })) } }
}
const SECTION = 'A 源码契约'
section(SECTION)
ok('A1 buildKeyboardChildren 含严格自指判据 bt.data === cmd.name',
  /String\(bt\.data\)\s*===\s*String\(cmd\.name\)\)\s*continue/.test(TSX))
ok('A2 自指判据位于 resolveCmdHit 之后、enabled 过滤之前',
  TSX.indexOf('String(bt.data) === String(cmd.name)') > TSX.indexOf('resolveCmdHit(all, bt.data)') &&
  TSX.indexOf('String(bt.data) === String(cmd.name)') < TSX.indexOf('hit && hit.enabled === false'))
ok('A3 注释锁定「别名命中不误删」口径',
  /别名命中[\s\S]{0,120}保洁/.test(TSX) || /保洁[\s\S]{0,120}别名/.test(TSX))

section('B 纯函数真跑')
// 夹具：命令「花园游戏」键盘首钮 data=花园游戏（自指），其余为正常功能钮。
// 另有别名子钮：命令「便民服务」别名含「保洁」，键盘有 data=保洁（有效子功能，不能删）。
const gameCmd = { id: 'c_game', name: '花园游戏', label: '🌻 花园游戏', parent: '花园助手', level: 2, builtin: true,
  keyboard: keyboard([[['花园状态', '花园游戏'], ['我的信息', '我的信息'], ['签到', '签到']], [['种植', '菜单 种植'], ['返回主菜单', '帮助']]]) }
const otherCmds = [
  { id: 'c_me', name: '我的信息', label: '', keyboard: keyboard([[['明细', '我的信息明细']]]) },
  { id: 'c_sign', name: '签到', label: '每日签到', keyboard: keyboard([[['去签到', '签到确认']]]) },
  { id: 'c_plant', name: '菜单 种植', label: '🌱 种植', keyboard: keyboard([[['播种', '播种']]]) }
]
const allGame = [gameCmd].concat(otherCmds)
const kidsGame = F.buildKeyboardChildren(gameCmd, allGame, 'menu_garden', '', () => true, {}, ['menu_garden'], [], new Map(), null).map(k => k.buttonData)
ok('B1 花园游戏下钻页剔除自指钮 data=花园游戏', !kidsGame.includes('花园游戏'), kidsGame)
ok('B2 其余功能钮（我的信息/签到/种植）保留', ['我的信息', '签到', '菜单 种植'].every(d => kidsGame.includes(d)), kidsGame)
ok('B3 导航钮（帮助）仍不上树', !kidsGame.includes('帮助'), kidsGame)

const svcCmd = { id: 'c_svc', name: '便民服务', label: '', aliases: ['便民菜单', '保洁', '维修', '开锁'],
  keyboard: keyboard([[['保洁', '保洁'], ['维修', '维修']], [['开锁', '开锁'], ['服务列表', '服务列表']]]) }
const kidsSvc = F.buildKeyboardChildren(svcCmd, [svcCmd], 'menu_community', '', () => true, {}, ['menu_community'], [], new Map(), null).map(k => k.buttonData)
ok('B4 别名命中的子钮（保洁/维修/开锁）不被误删', ['保洁', '维修', '开锁'].every(d => kidsSvc.includes(d)), kidsSvc)
ok('B5 有效功能钮（服务列表）保留', kidsSvc.includes('服务列表'), kidsSvc)

// 无键盘命令：不产生子节点（回归基线）
const leaf = { id: 'c_leaf', name: '查看天气', label: '', keyboard: null }
ok('B6 无键盘命令不产生子节点', F.buildKeyboardChildren(leaf, [leaf], 'menu_garden', '', () => true, {}, ['menu_garden'], [], new Map(), null).length === 0)

section('C 真库出口')
const db = require(path.join(ROOT, 'server/src/db.js'))
const A = require(path.join(ROOT, 'server/src/actions'))
;(async () => {
  try {
    await db.connect()
    const u = { uid: 'u_c95eb3c63c35d743', botAppId: '1903406947' }
    const r = await A.dispatch('command/list', { user: u, payload: {}, coll: db.collection })
    const seedRaw = fs.readFileSync(path.join(ROOT, 'desktop/src/data/builtinCommands.json'), 'utf8')
    const seed = JSON.parse(seedRaw)
    for (const mm of seed) for (const c of (mm.commands || [])) if (!c.id) c.id = 'seed_' + mm.id + '_' + String(c.name || '').replace(/[^a-zA-Z0-9一-龥]/g, '_')
    // 精简 mergeCatalog：只取种子里 menu_garden 的键盘（builtin 键盘真源在种子）
    const mg = seed.find(x => x.id === 'menu_garden')
    const game = (mg.commands || []).find(c => c.name === '花园游戏')
    const kids = F.buildKeyboardChildren(game, mg.commands, 'menu_garden', '', () => true, {}, ['menu_garden'], [], new Map(), null).map(k => k.buttonData)
    ok('C1 真库种子「花园游戏」下钻页无自指钮 data=花园游戏', !kids.includes('花园游戏'), kids)
    ok('C2 真库种子「花园游戏」保留 9 颗功能钮', ['我的信息', '签到', '种子商城', '全收', '等级榜', '菜单 种植', '菜单 养护', '铲除 全部', '花园类说明'].every(d => kids.includes(d)), kids)
    ok('C3 真库种子「便民服务」别名子钮仍保留', (() => {
      const mc = seed.find(x => x.id === 'menu_community')
      const svc = (mc.commands || []).find(c => c.name === '便民服务')
      const k = F.buildKeyboardChildren(svc, mc.commands, 'menu_community', '', () => true, {}, ['menu_community'], [], new Map(), null).map(x => x.buttonData)
      return ['保洁', '维修', '开锁'].every(d => k.includes(d))
    })())
  } catch (e) { ok('C 真库出口执行', false, String(e && e.message || e)) }

  section('D 变异翻红')
  const anchor = 'if (String(bt.data) === String(cmd.name)) continue\n    // 以完整列表为真源'
  // D1：删掉自指判据 → 花园游戏下钻页重新出现自指钮
  const srcD1 = replaceOnce(TSX, anchor, '// 以完整列表为真源', 'D1 去自指判据')
  const FD1 = loadFns(srcD1)
  const kD1 = FD1.buildKeyboardChildren(gameCmd, allGame, 'menu_garden', '', () => true, {}, ['menu_garden'], [], new Map(), null).map(k => k.buttonData)
  ok('D1 去掉自指判据 → 花园游戏自指钮回归（翻红）', kD1.includes('花园游戏'), kD1)
  // D2：改成过宽的 hit===cmd → 便民服务别名子钮被误删（翻红）
  const srcD2 = replaceOnce(TSX, 'if (String(bt.data) === String(cmd.name)) continue', 'if ((kbHolder || hit) === cmd) continue', 'D2 过宽判据')
  const FD2 = loadFns(srcD2)
  const kD2 = FD2.buildKeyboardChildren(svcCmd, [svcCmd], 'menu_community', '', () => true, {}, ['menu_community'], [], new Map(), null).map(k => k.buttonData)
  ok('D2 改成 hit===cmd → 保洁/维修别名子钮被误删（翻红）', !kD2.includes('保洁') && !kD2.includes('维修'), kD2)

  console.log('\n结果: 通过 ' + pass + ' / 失败 ' + fail + (bad.length ? '  失败项: ' + bad.join(' | ') : '  全部通过 ✅'))
  process.exit(fail ? 1 : 0)
})()
