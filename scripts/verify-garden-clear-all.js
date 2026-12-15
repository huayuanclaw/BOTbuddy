#!/usr/bin/env node
'use strict'
/**
 * 守卫：花园游戏「🧹 一键铲除」（2026-11-12，用户截图：6 块地 4 块枯萎）
 * ────────────────────────────────────────────────────────────────────────
 * 现象：花园游戏卡片里每块枯萎地都写「发送 /铲除 N 清空」，键盘只有
 *       「✂️ 一键收获」，没有铲除入口 ⇒ 4 块枯萎要手打 4 次命令。
 *
 * 修复契约（本守卫逐条锁死）：
 *   A. commandDefs.js 的模板 / 键盘 / 别名一字不改，按钮由 renderKeyboard 第二参数
 *      ctx 注入（单参旧调用 / 其它键盘完全不注入）；
 *   B. 「铲除 全部」经 runLocalOp 走 clear_all，只清枯萎 stage === -1，
 *      生长中 / 已绽放 / 钱包一个不动；无枯萎如实回，不假报成功；
 *   C. 单块「铲除 3」仍是原来的 opClear，不回归；
 *   D. 注入遵守 QQ 官方 5 行 × 每行 3 钮硬限制、id 唯一、幂等、原 9 钮顺序不变；
 *   E. 网关传 ctx、支持「一键铲除」文本别名、clear_all 成功后补回花园键盘。
 *
 * 二次反馈（2026-11-12 15:10）：用户点「🧹 一键铲除」后枯萎还在。实证为
 *   「花园游戏」的枯萎由 renderReply → advance 按种植时间临时算出但未落库，
 *   而 opClearAll 直接读库仍是 stage=1 ⇒ 判定 0 块枯萎、回「无需铲除」。
 *   修复：操作侧统一先 advance；渲染侧演进结果落库；回执附清理后 6 块地清单。
 *   E 段用「每次 findOne 返回独立副本」的桩 Mongo 真复现该回滚。
 *
 * 真跑：Module._compile 加载 localRuntime 与 9 组变异，桩 db（null）走内存态 +
 *       桩 Mongo 复现真实库；keyboard.validate 真校验官方结构；变异必须真跑到坏行为才翻红。
 *
 * 运行：node scripts/verify-garden-clear-all.js   （退出码 0 = 全通过）
 */
const fs = require('fs')
const path = require('path')
const Module = require('module')

const ROOT = path.resolve(__dirname, '..')
const P = (...a) => path.join(ROOT, ...a)
const read = p => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n')
const LOCAL = P('server/src/localRuntime.js')

const localRaw = read(LOCAL)
const gwRaw = read(P('server/src/qqGateway.js'))
const defsRaw = read(P('server/src/data/commandDefs.js'))
const L = require(LOCAL)
const { COMMAND_DEFS } = require(P('server/src/data/commandDefs'))
const kbLib = require(P('server/src/keyboard'))
const replyCatalog = require(P('server/src/replyCatalog'))

let pass = 0, fail = 0, mutations = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra).slice(0, 300) : '')) }
}
/** 变异编译：filename 用真实路径，保证相对 require / __dirname 仍可解析 */
function compileVariant(src) {
  const m = new Module(LOCAL, module)
  m.filename = LOCAL
  m.paths = Module._nodeModulePaths(path.dirname(LOCAL))
  m._compile(src, LOCAL)
  return m.exports
}
function mutate(src, from, to, tag) {
  if (src.indexOf(from) < 0) throw new Error('变异锚点未找到: ' + tag)
  const out = src.replace(from, to)
  if (out === src) throw new Error('变异未生效: ' + tag)
  return out
}
function variant(from, to, tag) {
  const X = compileVariant(mutate(localRaw, from, to, tag))
  mutations++
  return X
}
const clone = o => JSON.parse(JSON.stringify(o))
const def = n => COMMAND_DEFS.find(d => d.n === n)
const ctxOf = extra => Object.assign({ botAppId: 'GUARD_CLEAR', openid: 'U', groupOpenid: '' }, extra || {})
const btnsOf = kb => (kb && kb.content && Array.isArray(kb.content.rows))
  ? kb.content.rows.flatMap(r => (r && Array.isArray(r.buttons)) ? r.buttons : []) : []
const datasOf = kb => btnsOf(kb).map(b => String((b && b.action && b.action.data) || ''))
const findClear = kb => btnsOf(kb).find(b => b && String((b.action && b.action.data) || '') === '铲除 全部')
const DEAD = [0, 1, 2, 5]

async function seedDead(X, ctx, deadIdx) {
  const s = await X.loadState(null, ctx)
  ;(deadIdx || DEAD).forEach(i => { s.plots[i] = Object.assign({}, s.plots[i], { seed: '玫瑰', stage: -1, health: 0 }) })
  // 真实 opPlant 会写 plantedAt / waterAt；桩数据必须补齐，否则 advance 会把
  // 「种植时间 0」的生长中地块当成几十年没浇水的枯花，产生假失败。
  const liveAt = Date.now()
  s.plots[3] = Object.assign({}, s.plots[3], { seed: '雏菊', stage: 2, health: 80, plantedAt: liveAt, waterAt: liveAt })
  s.plots[4] = Object.assign({}, s.plots[4], { seed: '向日葵', stage: 4, health: 90, plantedAt: liveAt, waterAt: liveAt })
  await X.saveState(null, ctx, s)
  return s
}
/** 5 行 × 3 钮全满、且含「全收」按钮的花园式键盘（用来验上限） */
function fullKeyboard() {
  const rows = []
  for (let r = 0; r < 5; r++) {
    const buttons = []
    for (let c = 0; c < 3; c++) {
      buttons.push({
        id: 'f' + r + c,
        render_data: { label: 'B' + r + c, visited_label: 'B' + r + c, style: 1 },
        action: { type: 2, permission: { type: 2 }, data: (r === 0 && c === 0) ? '全收' : 'x' + r + c, enter: true }
      })
    }
    rows.push({ buttons })
  }
  return { content: { rows } }
}

console.log('\n=== A. 源码契约（commandDefs 未改，按钮只在渲染层注入） ===')
ok('A1 localRuntime 导出一键铲除全套 API（真 require）',
  typeof L.opClearAll === 'function' && typeof L.isClearAllIntent === 'function' &&
  typeof L.appendClearAllButton === 'function' && typeof L.hasClearAllButton === 'function' &&
  typeof L.renderKeyboard === 'function')
ok('A2 commandDefs.js 一字未改：仍 221 条、别名表 / 键盘里没有「一键铲除」',
  COMMAND_DEFS.length === 221 && defsRaw.indexOf('一键铲除') < 0 &&
  !(def('铲除').a || []).includes('一键铲除') && defsRaw.indexOf('{city}天气预报') > 0)
ok('A3 按钮常量：data=「铲除 全部」、label 含「一键铲除」、id 稳定',
  L.CLEAR_ALL_DATA === '铲除 全部' && L.CLEAR_ALL_LABEL.indexOf('一键铲除') >= 0 &&
  L.CLEAR_ALL_ID === 'garden_clear_all' && L.clearAllButton().action.data === '铲除 全部')
ok('A4 只按 stage === -1 筛枯萎，不放宽到「有种子的地块」',
  localRaw.indexOf('if (p && p.seed && p.stage === -1) dead.push(i + 1)') > 0)
ok('A5 无枯萎分支如实回「无需铲除」，不写库不假报成功',
  localRaw.indexOf('当前没有枯萎地块，无需铲除') > 0 &&
  localRaw.indexOf('if (!dead.length) {') > 0)
ok('A6 runLocalOp 只在显式「全部 / 一键 / all」时走 clear_all',
  localRaw.indexOf('if (isClearAllIntent(raw, arg))') > 0 &&
  localRaw.indexOf("return { kind: 'clear_all', text: r.text }") > 0 &&
  localRaw.indexOf('return /全部|一键|所有|all|枯萎/i.test(t)') > 0)
ok('A7 QQ 键盘 5 行 × 3 钮上限常量与 keyboard.js 同口径',
  localRaw.indexOf('const MAX_KB_ROWS = 5') > 0 && localRaw.indexOf('const MAX_KB_BTNS = 3') > 0 &&
  read(P('server/src/keyboard.js')).indexOf('const MAX_ROWS = 5') > 0)
ok('A8 网关把 ctx 传给 renderKeyboard（否则按钮永远不出现）',
  gwRaw.indexOf('localRuntime.renderKeyboard(officialKeyboard, {') > 0 &&
  gwRaw.indexOf('matched: cmdInfo ? cmdInfo.name') > 0)
ok('A9 网关支持「一键铲除」文本别名，且保留 matchCommand(content) 原锚点',
  gwRaw.indexOf('const isClearAllAlias =') > 0 &&
  gwRaw.indexOf('replyCatalog.matchCommand(content) ||') > 0 &&
  gwRaw.indexOf("replyCatalog.matchCommand('铲除 全部')") > 0)
ok('A10 clear_all 成功后补回花园键盘（点一次不会光屏）',
  gwRaw.indexOf("op.kind === 'clear_all' && !officialKeyboard") > 0 &&
  gwRaw.indexOf("replyCatalog.matchCommand('花园游戏')") > 0)
// 2026-11-12 二次反馈「一键铲除铲不干净」：库里 stage=1 但展示按时间演进成枯萎，
// 操作侧不 advance 就永远读到 0 块枯萎。以下两条把「显示 / 操作同源」锁进源码。
ok('A11 opClearAll / opClear 都先经 advance 再判地块（与展示同一口径）',
  (localRaw.match(/const s = advance\(await loadState\(db, ctx\), Date\.now\(\), ctx && ctx\.content\)/g) || []).length >= 2 &&
  localRaw.indexOf('const s = advance(await loadState(db, ctx), Date.now(), ctx && ctx.content)\n  const dead = []') > 0)
ok('A12 renderReply 的状态演进结果在变化时写回，显示与存储同源',
  localRaw.indexOf('const plotsBefore = JSON.stringify(s0.plots)') > 0 &&
  localRaw.indexOf('if (JSON.stringify(s.plots) !== plotsBefore) {') > 0 &&
  localRaw.indexOf('await saveState(db, c, s)') > 0)
ok('A13 一键铲除回执附清理后 6 块地清单，点一次就看得见「铲干净了」',
  localRaw.indexOf('🌻 **铲除后的花园**') > 0 &&
  localRaw.indexOf("return '  第' + (i + 1) + '块地：' + label") > 0)

;(async () => {
  console.log('\n=== B. 状态机真跑（只清枯萎 / 不误铲 / 单块不回归） ===')
  const m = replyCatalog.matchCommand('铲除 全部')
  ok('B1 「铲除 全部」真解析成 铲除 + arg=全部（garden_game）',
    m && m.name === '铲除' && m.arg === '全部' && m.module === 'garden_game' && !!m.reply)
  ok('B2 单块「铲除 3」不误判为一键意图',
    L.isClearAllIntent('铲除 3', '3') === false && L.isClearAllIntent('一键铲除', '') === true)
  const c1 = ctxOf({ openid: 'B_DEAD' })
  const s1 = await seedDead(L, c1)
  const wallet1 = JSON.stringify(s1.wallet)
  const status = L.gardenStatusText(s1, null)
  ok('B3 枯萎行引导「一键铲除」，底部有聚合提示，地块清单仍 6 行',
    (status.match(/第\d块地/g) || []).length === 6 &&
    status.indexOf('点「🧹 一键铲除」') > 0 && status.indexOf('**一键铲除** 一次清空') > 0)
  const r1 = await L.opClearAll(null, c1)
  const s2 = await L.loadState(null, c1)
  ok('B4 一键铲除真清 4 块枯萎，回执点名地块号',
    r1.ok === true && r1.count === 4 && r1.text.indexOf('4 块枯萎地块') > 0 &&
    r1.text.indexOf('第 1、2、3、6 块') > 0)
  ok('B5 生长中 / 已绽放 / 钱包一个不动，并写养护记录',
    DEAD.every(i => s2.plots[i].seed === '' && s2.plots[i].stage === 0) &&
    s2.plots[3].seed === '雏菊' && s2.plots[3].stage === 2 &&
    s2.plots[4].seed === '向日葵' && s2.plots[4].stage === 4 &&
    JSON.stringify(s2.wallet) === wallet1 && (s2.records.clean || []).length === 1)
  const r2 = await L.opClearAll(null, c1)
  ok('B6 第二次（无枯萎）如实回「无需铲除」，状态不再变化',
    r2.count === 0 && r2.text.indexOf('无需铲除') > 0 &&
    JSON.stringify((await L.loadState(null, c1)).plots) === JSON.stringify(s2.plots))
  const c2 = ctxOf({ openid: 'B_ROUTE' })
  await seedDead(L, c2)
  const routed = await L.runLocalOp(null, '铲除 全部', { name: '铲除', module: 'garden_game', arg: '全部' }, c2)
  ok('B7 runLocalOp 路由到 clear_all（不是单块 clear 提示）',
    routed.kind === 'clear_all' && routed.text.indexOf('已一键铲除') > 0)
  const c3 = ctxOf({ openid: 'B_SINGLE' })
  const s3 = await L.loadState(null, c3)
  s3.plots[2] = Object.assign({}, s3.plots[2], { seed: '玫瑰', stage: -1 })
  s3.plots[0] = Object.assign({}, s3.plots[0], { seed: '雏菊', stage: -1 })
  await L.saveState(null, c3, s3)
  const single = await L.runLocalOp(null, '铲除 3', { name: '铲除', module: 'garden_game', arg: '3' }, c3)
  const s4 = await L.loadState(null, c3)
  ok('B8 单块「铲除 3」原行为不回归：只清第 3 块',
    single.kind === 'clear' && single.text.indexOf('第 3 块地') > 0 &&
    s4.plots[2].seed === '' && s4.plots[0].seed === '雏菊')

  console.log('\n=== C. 键盘真跑（注入 / 上限 / 幂等 / 不污染） ===')
  const gameKb = clone(def('花园游戏').k)
  const before = datasOf(gameKb)
  const out = L.renderKeyboard(gameKb, { matched: '花园游戏', module: 'garden_game', source: 'command_defs' })
  const added = findClear(out)
  ok('C1 花园游戏键盘多出 1 个「🧹 一键铲除」按钮，data=铲除 全部',
    before.length === 9 && btnsOf(out).length === 10 && !!added &&
    added.render_data.label.indexOf('一键铲除') >= 0 && added.id === 'garden_clear_all' &&
    added.action.type === 2 && added.action.enter === true)
  ok('C2 原 9 个按钮的 data / 顺序一字不变',
    datasOf(out).filter(x => x !== '铲除 全部').join('|') === before.join('|'))
  const v = kbLib.validate(out)
  ok('C3 keyboard.validate 真校验通过（行数 ≤5、每行 ≤3、id 唯一）',
    v.ok === true && v.rows <= 5 && out.content.rows.every(r => r.buttons.length <= 3), v.errors)
  ok('C4 注入只发生在拷贝上，COMMAND_DEFS 静态键盘零污染',
    JSON.stringify(def('花园游戏').k).indexOf('一键铲除') < 0)
  ok('C5 单参旧调用 / 其它命令 / 主菜单一律不注入',
    L.hasClearAllButton(L.renderKeyboard(clone(gameKb))) === false &&
    L.hasClearAllButton(L.renderKeyboard(clone(gameKb), { matched: '菜单' })) === false &&
    L.hasClearAllButton(L.renderKeyboard(clone(gameKb), { matched: '种子商城' })) === false)
  ok('C6 幂等：再渲染一次不会叠出第二个按钮',
    btnsOf(L.renderKeyboard(out, { matched: '花园游戏' })).length === 10)
  let samePath = true
  for (const n of ['全收', '菜单 花园游戏']) {
    const k = L.renderKeyboard(clone(def(n).k), { matched: n })
    if (!L.hasClearAllButton(k) || !kbLib.validate(k).ok) samePath = false
  }
  ok('C7 「全收」「菜单 花园游戏」两条同源键盘同样注入且不越限', samePath)
  const full = L.renderKeyboard(fullKeyboard(), { matched: '花园游戏' })
  ok('C8 5 行 × 3 钮全满时如实不注入，绝不越过 QQ 官方硬限制',
    L.hasClearAllButton(full) === false && full.content.rows.length === 5 &&
    kbLib.validate(full).ok === true)

  console.log('\n=== E. 二次反馈回归：库里 stage>0、界面却显示枯萎（2026-11-12） ===')
  /**
   * 模拟真实 Mongo：findOne 每次返回**独立深拷贝**（覆盖 MEMORY 里的旧对象），
   * updateOne 真记录写回。这样才能复现「渲染时 advance 改了内存、下次读库又回滚」。
   */
  function staleDb(cfgs) {
    const old = Date.now() - 3 * 24 * 3600 * 1000
    const base = L.defaultState('E_KEY')
    const plots = JSON.parse(JSON.stringify(base.plots))
    ;(cfgs || [{ i: 0, seed: '雏菊', stage: 1, health: 100 }]).forEach(c => {
      Object.assign(plots[c.i], {
        seed: c.seed, icon: '🌱', stage: c.stage, health: c.health,
        plantedAt: c.plantedAt === undefined ? old : c.plantedAt,
        waterAt: c.waterAt === undefined ? old : c.waterAt
      })
    })
    const row = { key: 'E_KEY', state: Object.assign(base, { plots }), updatedAt: new Date() }
    const box = { writes: 0 }
    box.db = {
      collection: () => ({
        findOne: async () => JSON.parse(JSON.stringify(row)),
        updateOne: async (_q, u) => { box.writes++; row.state = u.$set.state; return { modifiedCount: 1 } },
        insertOne: async () => ({})
      })
    }
    box.plots = () => row.state.plots
    return box
  }
  const ectx = extra => Object.assign({ botAppId: 'GUARD_CLEAR_E', openid: 'E' }, extra || {})
  const view = (X, db, ctx) => X.renderReply(db, '占位',
    Object.assign({}, ctx, { matched: '花园游戏', source: 'command_defs' }))

  const b1 = staleDb()
  ok('E1 桩 DB 还原真实库：stage=1 / health=100 / 种植于 3 天前',
    b1.plots()[0].stage === 1 && b1.plots()[0].health === 100 && b1.plots()[0].seed === '雏菊')
  const v1 = await view(L, b1.db, ectx())
  ok('E2 「花园游戏」按时间演进显示 💀 枯萎', v1.text.indexOf('💀 枯萎') > 0)
  ok('E3 渲染后的演进结果落库，DB 与显示同为 stage=-1',
    b1.plots()[0].stage === -1 && b1.writes === 1)
  const b2 = staleDb()
  const clr2 = await L.opClearAll(b2.db, ectx({ openid: 'E_DIRECT' }))
  ok('E4 不预先渲染也铲得干净：opClearAll 自己 advance，count=1、库里地块清空',
    clr2.ok === true && clr2.count === 1 && b2.plots()[0].seed === '' && b2.plots()[0].stage === 0)
  const b3 = staleDb()
  const routed3 = await L.runLocalOp(b3.db, '铲除 全部',
    { name: '铲除', module: 'garden_game', arg: '全部' }, ectx({ openid: 'E_ROUTE' }))
  const v3 = await view(L, b3.db, ectx({ openid: 'E_ROUTE' }))
  ok('E5 按钮「铲除 全部」端到端：走 clear_all，再渲染 6 块地全空闲',
    routed3.kind === 'clear_all' && v3.text.indexOf('💀 枯萎') < 0 &&
    (v3.text.match(/🌾 空闲/g) || []).length === 6)
  ok('E6 回执直接列出铲除后 6 块地，点一次就看见铲干净了',
    (routed3.text.match(/第\d块地/g) || []).length === 6 &&
    routed3.text.indexOf('铲除后的花园') > 0 && routed3.text.indexOf('💀 枯萎') < 0)
  const b4 = staleDb([
    { i: 0, seed: '雏菊', stage: 1, health: 100 },
    { i: 1, seed: '玫瑰', stage: 4, health: 100, plantedAt: Date.now(), waterAt: Date.now() },
    { i: 2, seed: '向日葵', stage: 2, health: 0, plantedAt: Date.now(), waterAt: Date.now() }
  ])
  const clr4 = await L.opClearAll(b4.db, ectx({ openid: 'E_MIX' }))
  ok('E7 只清枯萎：刚绽放的花不动，健康归零地块按展示口径一并清',
    clr4.count === 2 && b4.plots()[0].seed === '' && b4.plots()[2].seed === '' &&
    b4.plots()[1].seed === '玫瑰' && b4.plots()[1].stage === 4)

  console.log('\n=== D. 变异翻红（坏行为必须真跑出来） ===')
  const X1 = variant('  if (wantsGardenClear(ctx, out) && !hasClearAllButton(out)) out = appendClearAllButton(out)',
    '  /* M1 不注入 */', 'M1')
  ok('M1 去掉注入 → QQ 上按钮消失（翻红）',
    !L.hasClearAllButton(X1.renderKeyboard(clone(gameKb), { matched: '花园游戏' })))

  const X2 = variant('if (p && p.seed && p.stage === -1) dead.push(i + 1)',
    'if (p && p.seed) dead.push(i + 1)', 'M2')
  const cM2 = ctxOf({ openid: 'M2' })
  await seedDead(X2, cM2)
  const sM2 = await X2.loadState(null, cM2)
  ok('M2 放宽到「所有有种子的地」→ 生长中 / 绽放被误铲（翻红）',
    sM2.plots[3].seed === '雏菊' && sM2.plots[4].seed === '向日葵' &&
    (await X2.opClearAll(null, cM2)).count === 6 &&
    (await X2.loadState(null, cM2)).plots[3].seed === '')

  const X3 = variant("text: '🌾 当前没有枯萎地块，无需铲除。生长中 / 已绽放的花卉不会被清空。'",
    "text: '🧹 已一键铲除 6 块枯萎地块。'", 'M3')
  const cM3 = ctxOf({ openid: 'M3' })
  ok('M3 无枯萎也假报成功（翻红）',
    (await X3.opClearAll(null, cM3)).text.indexOf('已一键铲除') >= 0)

  const X4 = variant("  if (GARDEN_CLEAR_CMDS.indexOf(String((ctx && ctx.matched) || '')) < 0) return false",
    '  /* M4 放开命令白名单 */', 'M4')
  ok('M4 放开命令白名单 → 非花园命令的含「全收」键盘被污染（翻红）',
    L.hasClearAllButton(X4.renderKeyboard(clone(gameKb), { matched: '天气' })) === true)

  const X5 = variant("const CLEAR_ALL_DATA = '铲除 全部'", "const CLEAR_ALL_DATA = '铲除 1'", 'M5')
  const kM5 = X5.renderKeyboard(clone(gameKb), { matched: '花园游戏' })
  ok('M5 按钮 data 改成「铲除 1」→ 点一次只会铲第 1 块（翻红）',
    X5.CLEAR_ALL_DATA === '铲除 1' && btnsOf(kM5).some(b => b.action && b.action.data === '铲除 1'))

  const X6 = variant('  return /全部|一键|所有|all|枯萎/i.test(t)', '  return false', 'M6')
  const cM6 = ctxOf({ openid: 'M6' })
  await seedDead(X6, cM6)
  const rM6 = await X6.runLocalOp(null, '铲除 全部', { name: '铲除', module: 'garden_game', arg: '全部' }, cM6)
  ok('M6 不识别「全部」→ 退回单块提示、4 块枯萎仍在（翻红）',
    rM6.kind !== 'clear_all' && rM6.text.indexOf('请指定地块') >= 0 &&
    (await X6.loadState(null, cM6)).plots.filter(p => p.stage === -1).length === 4)

  const X7 = variant('const MAX_KB_ROWS = 5', 'const MAX_KB_ROWS = 99', 'M7')
  const kM7 = X7.renderKeyboard(fullKeyboard(), { matched: '花园游戏' })
  ok('M7 放开行数上限 → 塞出第 6 行，validate 报错（翻红）',
    kM7.content.rows.length === 6 && kbLib.validate(kM7).ok === false)

  const X8 = variant('  const s = advance(await loadState(db, ctx), Date.now(), ctx && ctx.content)\n  const dead = []',
    '  const s = await loadState(db, ctx)\n  const dead = []', 'M8')
  const bM8 = staleDb()
  ok('M8 opClearAll 不 advance → 库里 stage=1 判定 0 块枯萎、地还在（翻红）',
    (await X8.opClearAll(bM8.db, ectx({ openid: 'M8' }))).count === 0 &&
    bM8.plots()[0].seed === '雏菊')

  const X9 = variant('  if (JSON.stringify(s.plots) !== plotsBefore) {', '  if (false) {', 'M9')
  const bM9 = staleDb()
  const vM9 = await view(X9, bM9.db, ectx({ openid: 'M9' }))
  ok('M9 renderReply 不落库 → 显示枯萎但库里仍 stage=1（翻红）',
    vM9.text.indexOf('💀 枯萎') > 0 && bM9.plots()[0].stage === 1 && bM9.writes === 0)

  ok('D8 9 组变异全部执行且锚点唯一', mutations === 9, mutations)
  console.log('\n' + pass + ' 通过 / ' + fail + ' 失败 · 变异 ' + mutations + ' 组')
  process.exitCode = fail ? 1 : 0
})().catch(e => {
  console.error('守卫异常：', e && e.stack ? e.stack : e)
  process.exitCode = 1
})
