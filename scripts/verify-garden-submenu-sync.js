/**
 * 「花园助手」二级按钮 ↔ QQ 机器人子菜单同步守卫（真跑）
 * ─────────────────────────────────────────────────────────
 * 需求：软件「命令库 → 菜单视图 → 🌸 花园助手」下钻页的二级卡片，必须与
 *       QQ 机器人点「🌸 花园助手」后显示的按钮一致；软件里改位置 / 增加 /
 *       删除·隐藏 / 改按钮内容，机器人都要跟随；软件里要能真的删掉按钮。
 *
 * 根因：qqGateway ③ 只有「菜单/帮助」应用一级顺序覆盖、「同城助手」应用
 *       communitySubmenu 覆盖；「菜单 花园助手 / 花园助手」这条入口直接把
 *       commandDefs 的写死 9 钮原样下发，软件侧的 15 张二级卡片没有任何
 *       运行时消费者；前端 buildChildren 还漏了 enabled:false 过滤，且分组
 *       卡片（id=G:<名称>）在排序 / 编辑 / 删除里都找不到目标命令。
 *
 * 投射：server/src/gardenSubmenu.js（纯逻辑，真源 = 桌面 seed + override + customs）
 * 接入：server/src/replyCatalog.js → server/src/qqGateway.js
 * 前端：desktop/src/pages/commands/Commands.page.tsx
 *
 * 校验：默认态一致 / 顺序 / 隐藏 / 新增 / 改内容 / 上限 / 回退 / 桩 db 真跑 /
 *       接入契约 / 前端真跑 / 变异翻红
 *
 * 运行：node scripts/verify-garden-submenu-sync.js
 */
'use strict'
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const P = (p) => path.resolve(__dirname, '..', p)
const read = (p) => fs.readFileSync(p, 'utf8')

const SRC = {
  gs: read(P('server/src/gardenSubmenu.js')),
  reply: read(P('server/src/replyCatalog.js')),
  gateway: read(P('server/src/qqGateway.js')),
  tsx: read(P('desktop/src/pages/commands/Commands.page.tsx')),
  seed: read(P('desktop/src/data/builtinCommands.json'))
}
const GS = require(P('server/src/gardenSubmenu.js'))
const reply = require(P('server/src/replyCatalog.js'))

let pass = 0, fail = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; bad.push(name); console.log('  ✗ ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 300))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }
function replaceOnce(src, from, to, label) {
  const i = src.indexOf(from)
  if (i < 0) throw new Error('变异锚点未找到: ' + label)
  if (src.indexOf(from, i + 1) >= 0) throw new Error('变异锚点不唯一: ' + label)
  return src.slice(0, i) + to + src.slice(i + from.length)
}
function load(code, file) {
  const mod = { exports: {} }
  const req = (id) => (id.charAt(0) === '.') ? require(path.resolve(path.dirname(file), id)) : require(id)
  new Function('require', 'module', 'exports', '__filename', '__dirname', code)(
    req, mod, mod.exports, file, path.dirname(file))
  return mod.exports
}
function rowsOf(kb) { return (kb && kb.content && kb.content.rows) || [] }
function datas(kb) {
  return rowsOf(kb).flatMap(r => (r.buttons || []).map(b => (b.action && b.action.data) || b.data || ''))
}
function labels(kb) {
  return rowsOf(kb).flatMap(r => (r.buttons || []).map(b => (b.render_data && b.render_data.label) || b.label || ''))
}

// 软件「🌸 花园助手」下钻页二级卡片（真源 = loadSeedCards()）。
// 2026-11-17 归属修正：养护/选地/兑换 依用户要求下沉为「花园游戏」三级，
// 2026-11-19：入口自引用卡片「🌸 花园助手」（种子里 name=花园助手 parent=花园助手）
// 已从二级清单剔除 —— QQ 二级键盘里它是点回自己的错钮。由 12 张减为 11 张。
// 二级页不再有这 3 张 → 由 15 张减为 12 张（11 张卡片 + 1 张重复账号绑定占位）。
// 断言一律按真源 cards 动态计算，不硬编码旧数字，守卫强度不降。
const VIEW_LABELS = [
  '🔐 账号绑定', '🌻 花园游戏', '🌿 我的花园', '🎯 趣味测试',
  '🌸 花卉知识', '🌤 天气资讯', '养护工具', '养护指南', '花卉分类',
  '🔐 账号绑定', '📖 使用说明'
]
const cards = GS.loadSeedCards()
const orderOf = (names) => names.map(n => {
  const c = cards.find(x => x.name === n)
  return c ? GS.cardKey(c) : 'seed_menu_garden_' + GS.sanitize(n)
})
const overrideOf = (names, key) => ({ order: { [key || 'menu_garden']: orderOf(names) } })
const ALL_NAMES = cards.map(c => c.name)

/* ═════════ A. 根因实证 + 真源 ═════════ */
section('A. 根因实证（软件卡片 ≠ 静态键盘）与真源')
const hit = reply.matchCommand('菜单 花园助手')
const base = hit && hit.keyboard
ok('A1 matchCommand 命中「菜单 花园助手」', !!hit && hit.name === '菜单 花园助手')
ok('A2 静态键盘是官方结构且只有 9 钮', !!base && rowsOf(base).length === 5 && datas(base).length === 9,
  { rows: rowsOf(base).length, n: datas(base).length })
ok('A3 静态键盘里有「小程序入口」而软件卡片里没有（不一致实证）',
  labels(base).some(x => x.indexOf('小程序入口') >= 0) && !VIEW_LABELS.some(x => x.indexOf('小程序入口') >= 0))
const VIEW_LEN = VIEW_LABELS.length
ok('A4 软件 seed 派生出 ' + VIEW_LEN + ' 张二级卡片，与真源逐项一致',
  cards.length === VIEW_LEN && JSON.stringify(cards.map(c => c.label)) === JSON.stringify(VIEW_LABELS), cards.map(c => c.label))
ok('A4b 下沉为三级的养护/选地/兑换已不在二级页',
  !cards.some(c => ['养护', '选地', '兑换'].indexOf(String(c.name)) >= 0), cards.map(c => c.name))
ok('A5 seed 真源来自桌面 builtinCommands.json（不是手写副本）',
  SRC.gs.indexOf("require('../../desktop/src/data/builtinCommands.json')") >= 0 &&
  JSON.stringify(GS.FALLBACK_CARDS.map(c => c.label)) === JSON.stringify(VIEW_LABELS))
ok('A6 每张卡片都有可命中指令（matchCommand 或 categoryByCmd）', (() => {
  for (const c of cards) {
    const d = GS.cardData(c)
    if (!reply.matchCommand(d) && !reply.categoryByCmd(d)) return false
  }
  return true
})())
ok('A7 两张「账号绑定」指向同一条指令（去重后可腾出返回按钮槽位）', (() => {
  const binds = cards.filter(c => String(c.label || '').indexOf('账号绑定') >= 0)
  return binds.length === 2 && GS.cardData(binds[0]) === GS.cardData(binds[1])
})())

/* ═════════ B. 默认态一致 ═════════ */
section('B. 默认态：机器人按钮与软件 ' + VIEW_LEN + ' 张卡片一致')
const kb0 = GS.project(base, null, [])
const d0 = datas(kb0), l0 = labels(kb0)
// 12 钮（11 卡片 + 返回）→ 4 行；账号绑定重复被 data 去重。
const NOCK = d0.length
ok('B1 无覆盖也按卡片数生成键盘（不是回退 9 钮静态键盘）',
  rowsOf(kb0).length === Math.ceil(NOCK / 3) && NOCK === 11, { rows: rowsOf(kb0).length, n: NOCK })
// VIEW_LABELS 有 12 项（含 2 张同显示名「账号绑定」），投影按 data 去重后
// 只剩 11 张不同按钮 + 返回。断言投影文案 = VIEW_LABELS 去掉重复的第二张账号绑定。
const VIEW_DEDUP = VIEW_LABELS.filter((x, i) => VIEW_LABELS.indexOf(x) === i)
ok('B2 功能按钮文案与软件逐项一致（账号绑定去重、末位返回）',
  JSON.stringify(l0.slice(0, -1)) === JSON.stringify(VIEW_DEDUP), { got: l0.slice(0, -1), want: VIEW_DEDUP })
ok('B3 重复「账号绑定」按 data 去重，只显示一个',
  d0.filter(x => x === '菜单 绑定').length === 1 && l0.indexOf('📖 使用说明') === VIEW_LEN - 2)
ok('B4 末位固定「⬅️ 返回主菜单」且 enter:false', (() => {
  const all = rowsOf(kb0).flatMap(r => r.buttons)
  const b = all[all.length - 1]
  return b && b.render_data.label === '⬅️ 返回主菜单' && b.action.data === '帮助' && b.action.enter === false
})())
ok('B5 其余按钮 enter:true / action 字段齐全', (() => {
  const all = rowsOf(kb0).flatMap(r => r.buttons)
  return all.slice(0, -1).every(b => b.action.type === 2 && b.action.permission.type === 2 &&
    b.action.reply === false && b.action.enter === true && !!b.render_data.visited_label)
})())
ok('B6 软件里没有的「小程序入口」不再下发（项目既有死链清理口径）',
  l0.every(x => x.indexOf('小程序入口') < 0))

/* ═════════ C. 顺序跟随 ═════════ */
section('C. 软件里改位置 / 移动 → 机器人按钮跟随')
// 2026-11-17：兑换/选地/养护 已下沉为「花园游戏」三级，不再是二级卡片；
// 移动测试改用二级仍存在的「我的花园」「天气」（与真实卡片名一致）。
const moved = ['我的花园', '天气'].concat(ALL_NAMES.filter(n => n !== '我的花园' && n !== '天气'))
const kbC = GS.project(base, overrideOf(moved), [])
ok('C1 覆盖序首位 = 我的花园、次位 = 天气', datas(kbC)[0] === '菜单 我的花园' && datas(kbC)[1] === '菜单 天气', datas(kbC).slice(0, 3))
ok('C2 G:<名称> 分组键能被解析', GS.resolveOrderKeys(['G:养护工具'], cards, {})[0] === '养护工具')
ok('C3 cmd_ 自定义 id 经 customMap 解析', GS.resolveOrderKeys(['cmd_new'], cards, { cmd_new: '新按钮' })[0] === '新按钮')
ok('C4 seed_ 前缀按 sanitize 还原（含空格的命令名）',
  GS.resolveOrderKeys(['seed_menu_garden_菜单_绑定'], cards, {})[0] === '菜单 绑定')
ok('C5 覆盖没提到的卡片按默认序补末尾、一个不丢',
  datas(kbC).length === NOCK && datas(kbC).indexOf('/花卉分类') >= 0)
ok('C6 兼容历史模块键「花园助手」', datas(GS.project(base, overrideOf(moved, '花园助手'), []))[0] === '菜单 我的花园')
ok('C7 别模块的覆盖不被误认', GS.pickOrderedIds({ order: { menu_community: ['x'] } }) === null)

/* ═════════ D. 删除 / 隐藏跟随 ═════════ */
section('D. 软件里删除·隐藏 → 机器人按钮移除')
const hidden = [
  { name: '绑定', module: 'menu_garden', enabled: false },
  { name: '我的花园', module: 'menu_garden', enabled: false }
]
const kbD = GS.project(base, null, hidden)
ok('D1 隐藏的内置按钮不再出现', datas(kbD).indexOf('菜单 绑定') < 0, datas(kbD))
ok('D2 隐藏的分组卡片不再出现', labels(kbD).indexOf('🌿 我的花园') < 0, labels(kbD))
ok('D3 其余按钮保留、总数减少 2（' + (NOCK - 2) + ' 钮）', datas(kbD).length === NOCK - 2, datas(kbD))
ok('D4 别模块的隐藏不影响花园键盘', (() => {
  const d = datas(GS.project(base, null, [{ name: '绑定', module: 'menu_community', enabled: false }]))
  return JSON.stringify(d) === JSON.stringify(d0)
})())
ok('D5 隐藏记录挂在旧模块 id（plant_care）上也能识别',
  labels(GS.project(base, null, [{ name: '花卉分类', module: 'plant_care', enabled: false }])).indexOf('花卉分类') < 0)

/* ═════════ E. 增加 / 改内容跟随 ═════════ */
section('E. 软件里增加 / 改按钮内容 → 机器人按钮跟随')
const addedCustoms = [{ id: 'cmd_carpool', name: '邻里拼车', module: 'menu_garden', parent: '', enabled: true }]
const withNew = ['cmd_carpool'].concat(ALL_NAMES)
const kbE = GS.project(base, { order: { menu_garden: withNew } }, addedCustoms)
ok('E1 新按钮出现在覆盖指定的第 1 位', datas(kbE)[0] === '邻里拼车', datas(kbE).slice(0, 3))
ok('E2 新按钮是合法官方结构且 label 含新名称', (() => {
  const b = rowsOf(kbE)[0].buttons[0]
  return b && b.action.type === 2 && b.render_data.label.indexOf('邻里拼车') >= 0
})())
ok('E3 新命令没写进覆盖序时也优先占位，不被默认卡片挤掉', (() => {
  const d = datas(GS.project(base, overrideOf(ALL_NAMES.slice(0, 3)), addedCustoms))
  return d.indexOf('邻里拼车') >= 0 && d.length === NOCK + 1
})())
ok('E4 用户改了显示名（同名覆盖带 label）→ 按钮文案跟随且指令不失效', (() => {
  const kb = GS.project(base, null, [{ name: '绑定', module: 'menu_garden', enabled: true, label: '🔐 我的账号' }])
  const i = labels(kb).indexOf('🔐 我的账号')
  return i >= 0 && datas(kb)[i] === '菜单 绑定'
})())
ok('E5 用户把命令改名（新名记录）→ 新按钮出现，与软件显示一致', (() => {
  const kb = GS.project(base, null, [{ name: '花园新入口', module: 'menu_garden', enabled: true }])
  return datas(kb).indexOf('花园新入口') >= 0
})())
ok('E6 三级子按钮不进二级主键盘', (() => {
  const kb = GS.project(base, null, [{ name: '我要卖', module: 'menu_garden', parent: '二手交易', enabled: true }])
  return datas(kb).indexOf('我要卖') < 0
})())
ok('E7 同名覆盖不会重复加按钮', (() => {
  const kb = GS.project(base, null, [{ name: '绑定', module: 'menu_garden', enabled: true }])
  return datas(kb).filter(x => x === '菜单 绑定').length === 1
})())
ok('E8 超出 15 钮上限被截断、仍 5 行', (() => {
  const many = []
  for (let i = 0; i < 20; i++) many.push({ name: '新按钮' + i, module: 'menu_garden', enabled: true })
  const kb = GS.project(base, null, many)
  return datas(kb).length === 15 && rowsOf(kb).length === 5
})())

/* ═════════ F. 回退 / 异常 ═════════ */
section('F. 异常一律回退静态键盘（绝不把子菜单打空）')
ok('F1 baseKeyboard 结构不认识 → 原对象逐字返回', (() => {
  const weird = { foo: 'bar' }
  return GS.project(weird, null, []) === weird
})())
ok('F2 baseKeyboard 为 null → 原值返回', GS.project(null, null, []) === null)
ok('F3 customs 不是数组 → 仍生成默认键盘', JSON.stringify(datas(GS.project(base, null, 'bad'))) === JSON.stringify(d0))
ok('F4 override 结构坏 → 仍生成默认键盘', JSON.stringify(datas(GS.project(base, { order: 'bad' }, []))) === JSON.stringify(d0))
ok('F5 静态键盘本身仍是 9 钮、未被改写', datas(base).length === 9)

/* ═════════ G. replyCatalog 经桩 db 真跑 ═════════ */
section('G. replyCatalog.gardenKeyboardForBot 经桩 db 真跑')
function makeDb(o) {
  const seen = []
  return {
    seen,
    collection(name) {
      if (name === 'bot_config') return {
        findOne: async (q) => {
          seen.push({ coll: name, q })
          if (o && o.botFail) throw new Error('bot_config down')
          return (o && o.override) || null
        }
      }
      if (name === 'custom_commands') return {
        find: (q) => ({
          toArray: async () => {
            seen.push({ coll: name, q })
            if (o && o.customFail) throw new Error('custom_commands down')
            return (o && o.customs) || []
          }
        })
      }
      return { findOne: async () => null, find: () => ({ toArray: async () => [] }) }
    }
  }
}
;(async () => {
  const db1 = makeDb({ override: Object.assign({ ownerUserId: 'u_demo', botAppId: 'bot_demo_1' }, overrideOf(moved)) })
  const kb1 = await reply.gardenKeyboardForBot(db1, { botAppId: 'bot_demo_1' }, base)
  ok('G1 经 db 读覆盖后顺序生效', datas(kb1)[0] === '菜单 我的花园' && datas(kb1)[1] === '菜单 天气', datas(kb1).slice(0, 3))
  ok('G2 查询带 botAppId 隔离', db1.seen.every(s => s.q && s.q.botAppId === 'bot_demo_1'))
  ok('G3 custom_commands 查询带 ownerUserId（同 bot 多管理员不串）',
    db1.seen.some(s => s.coll === 'custom_commands' && s.q.ownerUserId === 'u_demo'))
  const db2 = makeDb({ override: null, customs: [] })
  const kb2 = await reply.gardenKeyboardForBot(db2, { botAppId: 'bot_demo_1' }, base)
  ok('G4 无覆盖文档 → 生成与软件一致的默认 ' + NOCK + ' 钮（不再退回 9 钮）',
    datas(kb2).length === NOCK && JSON.stringify(datas(kb2)) === JSON.stringify(d0))
  const db3 = makeDb({ botFail: true })
  const kb3 = await reply.gardenKeyboardForBot(db3, { botAppId: 'bot_demo_1' }, base)
  ok('G5 bot_config 故障 → 原键盘逐字回退', JSON.stringify(kb3) === JSON.stringify(base))
  const db4 = makeDb({ override: Object.assign({ botAppId: 'bot_demo_1' }, overrideOf(moved)), customFail: true })
  const kb4 = await reply.gardenKeyboardForBot(db4, { botAppId: 'bot_demo_1' }, base)
  ok('G6 custom_commands 故障 → 顺序仍生效、只降级增删', datas(kb4)[0] === '菜单 我的花园')
  const db5 = makeDb({ override: { botAppId: 'bot_demo_1' }, customs: hidden })
  const kb5 = await reply.gardenKeyboardForBot(db5, { botAppId: 'bot_demo_1' }, base)
  ok('G7 经 db 读到隐藏覆盖 → 按钮真移除', datas(kb5).indexOf('菜单 绑定') < 0 && labels(kb5).indexOf('🌿 我的花园') < 0)
  ok('G8 baseKeyboard 为 null → 返回 null', (await reply.gardenKeyboardForBot(db1, { botAppId: 'x' }, null)) === null)
  ok('G9 文本入口「花园助手」也有键盘可投射', (() => {
    const h = reply.matchCommand('花园助手')
    return !!h && !!h.keyboard && datas(GS.project(h.keyboard, null, [])).length === NOCK
  })())

  /* ═════════ H. 接入契约 ═════════ */
  section('H. 接入契约（锚点逐字唯一）')
  ok('H1 qqGateway 覆盖主菜单 data 与文本两个入口',
    SRC.gateway.indexOf("cmd.name === '菜单 花园助手' || cmd.name === '花园助手'") >= 0 &&
    SRC.gateway.indexOf('replyCatalog.gardenKeyboardForBot(db, catalogCtx, cmd.keyboard)') >= 0)
  ok('H2 一级菜单与同城助手分支都没被误伤',
    SRC.gateway.indexOf('replyCatalog.mainMenuKeyboardForBot(db, catalogCtx)') >= 0 &&
    SRC.gateway.indexOf("cmd.name === '同城助手'") >= 0 &&
    SRC.gateway.indexOf('replyCatalog.communityKeyboardForBot(db, catalogCtx, cmd.keyboard)') >= 0)
  ok('H3 新分支有静态键盘兜底',
    SRC.gateway.indexOf('catch (e) { officialKeyboard = keyboardLib.toOfficial(cmd.keyboard) }') >= 0)
  ok('H4 replyCatalog 导出 gardenKeyboardForBot 且复用同一份状态读取',
    SRC.reply.indexOf('gardenKeyboardForBot,') >= 0 &&
    SRC.reply.indexOf('const st = await readCommunityState(db, botAppId)') >= 0 &&
    SRC.reply.indexOf("const gardenSubmenu = require('./gardenSubmenu')") >= 0)
  ok('H5 上限与列数写死在纯逻辑层',
    SRC.gs.indexOf('const MAX_BUTTONS = 15') >= 0 && SRC.gs.indexOf('const COLS = 3') >= 0)

  /* ═════════ I. 前端：能删、能移、能编辑（静态契约 + vm 真跑） ═════════ */
  section('I. 前端分组卡片可删除 / 可排序 / 可编辑')
  ok('I1 buildChildren 过滤 enabled:false（隐藏的卡片真的消失）',
    SRC.tsx.indexOf('if (!visible(c)) return false') >= 0)
  ok('I2 realCmdId / groupNameOf 工具函数存在',
    SRC.tsx.indexOf('function realCmdId(mod: any, id: string): string') >= 0 &&
    SRC.tsx.indexOf('function groupNameOf(id: string): string') >= 0)
  ok('I3 deleteTile 支持 G:<名称> 分组卡片',
    SRC.tsx.indexOf('const gname = groupNameOf(id)') >= 0 &&
    SRC.tsx.indexOf("if (gname || String(id).indexOf('seed_') === 0)") >= 0)
  ok('I4 editTile / moveTreeNode / commitTileOrder 都走 realCmdId',
    SRC.tsx.indexOf('const rid = realCmdId(mod, id)') >= 0 &&
    SRC.tsx.indexOf('set.add(realCmdId(mod, String(t.id)))') >= 0 &&
    SRC.tsx.indexOf('byId.get(realCmdId(mod, newIds[k]))') >= 0)
  ok('I5 隐藏记录带 parent（机器人按模块归属识别）',
    SRC.tsx.indexOf("parent: String(t.parent || '')") >= 0)

  // vm 真跑前端纯函数：隐藏一条 L2 命令后，菜单树里不应再出现该卡片
  const ts = require(P('desktop/node_modules/typescript'))
  const a = SRC.tsx.indexOf('function kbStat')
  const b = SRC.tsx.indexOf('export const CommandsPage')
  const pure = SRC.tsx.slice(a, b)
  const TAIL = '\nmodule.exports={buildMenuView,ensureCmdIds,realCmdId,groupNameOf};'
  function runPure(srcText) {
    const js = ts.transpileModule(srcText + TAIL, {
      compilerOptions: { target: ts.ScriptTarget.ES2019, module: ts.ModuleKind.CommonJS }
    }).outputText
    const mod = { exports: {} }
    vm.runInNewContext(js, { module: mod, exports: mod.exports, console, Map, Set, Date, JSON })
    return mod.exports
  }
  const FP = runPure(pure)
  const RAW = JSON.parse(SRC.seed)
  const seed = FP.ensureCmdIds(JSON.parse(JSON.stringify(RAW)))
  const g = seed.find(m => m.id === 'menu_garden')
  const target = g.commands.find(c => c.name === '绑定' && c.label)
  ok('I6 前置：花园助手模块里确实存在「绑定」二级卡片命令', !!target)
  const before = FP.buildMenuView(seed, '', {}).nodes.find(n => n.id === 'menu_garden')
  ok('I7 正常态：二级层含「账号绑定」卡片',
    before.children.some(n => String(n.label || '').indexOf('账号绑定') >= 0))
  const seedHidden = JSON.parse(JSON.stringify(seed))
  let hidCount = 0
  for (const c of seedHidden.find(m => m.id === 'menu_garden').commands) {
    if (String(c.label || c.name || '').indexOf('账号绑定') >= 0) { c.enabled = false; hidCount++ }
  }
  ok('I8a 前端删除时会把同显示名的两条种子命令一起停用', hidCount >= 2, { hidCount })
  const after = FP.buildMenuView(seedHidden, '', {}).nodes.find(n => n.id === 'menu_garden')
  ok('I8 隐藏后：卡片真的从菜单视图消失',
    !after.children.some(n => String(n.label || '').indexOf('账号绑定') >= 0))
  ok('I10 deleteTile 真按「同级同显示名」收集全部目标并逐条停用',
    SRC.tsx.indexOf('const labelKey = labelOf(String(found.label || found.name || \'\'))') >= 0 &&
    SRC.tsx.indexOf('targets.push(c)') >= 0 &&
    SRC.tsx.indexOf('for (const t of targets)') >= 0)
  ok('I9 realCmdId 把 G:养护工具 还原成真实命令 id', (() => {
    const rid = FP.realCmdId(g, 'G:养护工具')
    return rid !== 'G:养护工具' && g.commands.some(c => String(c.id) === rid && c.name === '养护工具')
  })())

  /* ═════════ J. 变异翻红（逐字替换后真跑到坏行为） ═════════ */
  section('J. 变异（逐字替换后真跑，必须翻红）')
  const GS_FILE = P('server/src/gardenSubmenu.js')
  let mutations = 0
  function mutate(from, to, label) {
    const code = replaceOnce(SRC.gs, from, to, label)
    mutations++
    return load(code, GS_FILE)
  }
  const m1 = mutate('  if (!shapeOk) return baseKeyboard', '  /* M1 不回退坏结构 */', 'M1')
  ok('M1 坏键盘结构不回退 → 被强改成新键盘（翻红）',
    !!(m1.project({ foo: 'bar' }, null, []) || {}).content)

  const m2 = mutate('    functional.push(BACK_BUTTON)', '    /* M2 不带返回主菜单 */', 'M2')
  ok('M2 去掉返回主菜单 → 只剩 ' + (NOCK - 1) + ' 钮（翻红）',
    datas(m2.project(base, null, [])).length === NOCK - 1)

  const m3 = mutate('buttons.slice(0, MAX_BUTTONS - 1)', 'buttons.slice(0, MAX_BUTTONS)', 'M3')
  ok('M3 放开功能钮上限 → 16 钮 / 6 行（翻红）', (() => {
    const many = []
    for (let i = 0; i < 20; i++) many.push({ name: '新按钮' + i, module: 'menu_garden', enabled: true })
    const kb = m3.project(base, null, many)
    return datas(kb).length === 16 && rowsOf(kb).length === 6
  })())

  const m4 = mutate('      if (!d || usedData.has(d) || disabledData.has(d)) continue',
    '      if (!d || disabledData.has(d)) continue', 'M4')
  ok('M4 去掉 data 去重 → 两张「账号绑定」都出现（翻红）',
    datas(m4.project(base, null, [])).filter(x => x === '菜单 绑定').length === 2)

  const m5 = mutate('    for (const c of all) push(c)', '    /* M5 默认卡片不补齐 */', 'M5')
  ok('M5 默认卡片不补齐 → 只剩覆盖序指定的少数钮（翻红）', (() => {
    // 2026-11-17：二级卡片减为 12 张、15 钮上限未填满，原「新增被挤出」变异
    // 在新数据规模下不再翻红；改为锁死「覆盖未提及的默认卡片按序补齐」这一环。
    const d = datas(m5.project(base, overrideOf(ALL_NAMES.slice(0, 3)), []))
    const normal = datas(GS.project(base, overrideOf(ALL_NAMES.slice(0, 3)), []))
    return d.length === 4 && normal.length === NOCK
  })())

  const m6 = mutate('        disabled.add(name)\n        continue', '        /* M6 不处理隐藏 */', 'M6')
  ok('M6 不处理隐藏 → 删掉的按钮仍在（翻红）',
    datas(m6.project(base, null, hidden)).indexOf('菜单 绑定') >= 0)

  const m7 = mutate('    for (const k of keys) push(idx[k] || idx[labelOf(k)] || idx[String(k).replace(/^G:/, \'\')])',
    '    /* M7 不按覆盖序 */', 'M7')
  ok('M7 不按覆盖序 → 顺序退回软件默认态（翻红）',
    datas(m7.project(base, overrideOf(moved), []))[0] !== '菜单 我的花园')

  // 前端变异：去掉 visible 过滤，隐藏卡片应重新出现
  const badPure = replaceOnce(pure, '    if (!visible(c)) return false', '    /* M8 不过滤隐藏 */', 'M8')
  const BP = runPure(badPure)
  const bp = BP.buildMenuView(seedHidden, '', {}).nodes.find(n => n.id === 'menu_garden')
  mutations++
  ok('M8 前端去掉隐藏过滤 → 删掉的卡片又回来（翻红）',
    bp.children.some(n => String(n.label || '').indexOf('账号绑定') >= 0))

  ok('J9 全部变异都真跑且翻红', mutations === 8, { mutations })

  console.log('\n=== 变异组：' + mutations + ' ===')
  if (fail) console.log('\n失败项：\n  - ' + bad.join('\n  - '))
  console.log(fail ? '\n❌ ' + pass + ' 通过 / ' + fail + ' 失败' : '\n✅ 全部通过 —— ' + pass + ' 通过 / 0 失败')
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error('守卫异常：', e); process.exit(1) })
