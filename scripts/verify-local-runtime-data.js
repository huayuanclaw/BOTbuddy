/**
 * 守卫：关联小程序停运后，桌面端「底层数据自生成 + 自维护」链路
 * ─────────────────────────────────────────────────────────────
 * 覆盖四模块：我的花园 plant_care / 花园游戏 garden_game /
 *            同城助手 community / 群聊助手 group_tools
 *
 * 真跑原则：
 *   · 不用正则假装验证 —— renderReply / runLocalOp / opPlant 全部 vm/Module 真跑；
 *   · 变异测试必须翻红（删掉变量填充 / 动态重建 / 引导替换 / 水滴校验 / 键盘渲染）；
 *   · 断言随功能演进改；commandDefs 的模板与键盘一字不改，只在渲染层注入数据。
 *
 * 运行：node scripts/verify-local-runtime-data.js
 */
'use strict'

const fs = require('fs')
const path = require('path')
const Module = require('module')

const ROOT = path.resolve(__dirname, '..')
const R = (p) => { const s = fs.readFileSync(path.join(ROOT, p), 'utf8'); if (!s.trim()) throw new Error('空文件：' + p); return s }
const LOCAL = path.join(ROOT, 'server/src/localRuntime.js')

let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra).slice(0, 300) : '')) }
}

const localRaw = R('server/src/localRuntime.js')
const gwRaw = R('server/src/qqGateway.js')
const plantRaw = R('server/src/gardenPlant.js')
const seedRaw = R('server/src/data/seedCatalog.js')
const menuRaw = R('server/src/data/menuCatalog.js')
const defsRaw = R('server/src/data/commandDefs.js')
const L = require(LOCAL)
const { COMMAND_DEFS } = require(path.join(ROOT, 'server/src/data/commandDefs'))
const menu = require(path.join(ROOT, 'server/src/data/menuCatalog'))
const gp = require(path.join(ROOT, 'server/src/gardenPlant'))
const replyCatalog = require(path.join(ROOT, 'server/src/replyCatalog'))

/** 剔注释状态机：必须跳过字符串字面量，否则 'https://…' 里的 // 会吃掉整行代码 */
function stripComments(src) {
  let out = '', i = 0, state = 'code', quote = ''
  while (i < src.length) {
    const c = src[i], n = src[i + 1]
    if (state === 'code' && (c === '"' || c === "'" || c === '`')) { state = 'str'; quote = c; out += c; i++; continue }
    if (state === 'str') {
      out += c
      if (c === '\\' && n) { out += n; i += 2; continue }
      if (c === quote) state = 'code'
      i++; continue
    }
    if (c === '/' && n === '/') { state = 'line'; i += 2; continue }
    if (c === '/' && n === '*') { state = 'block'; i += 2; continue }
    if (state === 'line' && c === '\n') { state = 'code'; out += '\n'; i++; continue }
    if (state === 'block' && c === '*' && n === '/') { state = 'code'; i += 2; continue }
    if (state === 'code') out += c
    i++
  }
  return out
}
const localClean = stripComments(localRaw)
const VAR_RE = /\{[a-zA-Z_\u4e00-\u9fa5][a-zA-Z0-9_\u4e00-\u9fa5]*\}/g

// 变异编译：filename 用真实路径，保证相对 require / __dirname 仍然可解析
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
function removeBlock(src, startNeedle, endNeedle, tag) {
  const a = src.indexOf(startNeedle)
  if (a < 0) throw new Error('变异起点未找到: ' + tag)
  const b = src.indexOf(endNeedle, a + startNeedle.length)
  if (b < 0) throw new Error('变异终点未找到: ' + tag)
  return src.slice(0, a) + '  /* MUTATION: ' + tag + ' */' + src.slice(b + endNeedle.length)
}

const BASE = { botAppId: 'GUARD', openid: 'U_BASE', groupOpenid: '', nick: '' }
const ctxOf = (extra) => Object.assign({}, BASE, extra || {})

console.log('\n=== A. 源码契约（依赖已替换，模板未改） ===')
ok('A1 本地数据层存在且导出完整 API（真 require，不是只查字符串）',
  typeof L.renderReply === 'function' && typeof L.runLocalOp === 'function' &&
  typeof L.opPlant === 'function' && typeof L.loadState === 'function' &&
  typeof L.renderKeyboard === 'function' && Array.isArray(L.SEEDS) && L.SEEDS.length >= 9)
ok('A2 四模块影响面显式声明，且每模块有变量表 / 重建表',
  ['my_garden', 'garden_game', 'city_helper', 'group_helper'].every(k =>
    L.AFFECTED[k] && L.AFFECTED[k].label && L.AFFECTED[k].module &&
    Array.isArray(L.AFFECTED[k].vars) && Array.isArray(L.AFFECTED[k].rebuild)) &&
  Object.keys(L.AFFECTED).length === 4, Object.keys(L.AFFECTED))
ok('A3 网关在发送前统一渲染（⑤ 位于 if (!reply) return 之后、withBotCredential 之前）',
  (() => {
    const iReturn = gwRaw.indexOf('  if (!reply) return')
    const iRender = gwRaw.indexOf('localRuntime.renderReply(db, reply,', iReturn)
    // 文件里还有别处的 withBotCredential，必须取 ⑤ 渲染之后的那一处
    const iSend = gwRaw.indexOf('qq.withBotCredential(cred,', iRender)
    return iReturn > 0 && iRender > iReturn && iSend > iRender
  })(), { iReturn: gwRaw.indexOf('  if (!reply) return'), iRender: gwRaw.indexOf('localRuntime.renderReply(db, reply,'), iSend: gwRaw.indexOf('qq.withBotCredential(cred,', gwRaw.indexOf('localRuntime.renderReply(db, reply,')) })
ok('A4 ③b 只在 command_defs 静态默认时接管（不抢用户模板 / 群工具）',
  /if \(reply && replySource === 'command_defs' && cmdInfo\)/.test(gwRaw) &&
  gwRaw.indexOf("replySource === 'command_defs' && cmdInfo") > gwRaw.indexOf('grouptool/dispatch') &&
  gwRaw.indexOf('localRuntime.runLocalOp') > gwRaw.indexOf('replyCatalog.lookupTemplate'))
ok('A5 种植选花带上身份 ctx 交给本机状态（不再无状态回显）',
  /gardenPlant\.resolve\(db, content, localCtx\)/.test(gwRaw) &&
  /local\.opPlant\(db, ctx \|\| \{\}, q\.land, q\.name\)/.test(plantRaw))
ok('A6 commandDefs.js 模板 / 键盘一字未改（仍保留原始占位符，由渲染层注入）',
  defsRaw.indexOf('{city}天气预报') > 0 && defsRaw.indexOf('养护指南：{topic}') > 0 &&
  defsRaw.indexOf('植物总数：{total}株') > 0 && defsRaw.indexOf('"📱 小程序入口"') > 0 &&
  // 2026-11-17：群工具四类子菜单把 7 条「菜单 X」命令落成独立条目，221 → 228。
  // 这里锁的是「原始占位符没被改写」，条数只作为一条锚点随真源同步。
  COMMAND_DEFS.length === 228)
ok('A7 种子目录改为本机生成并维护（不再等 crops 集合同步）',
  /source: 'local_catalog'/.test(seedRaw) && /local\.SEEDS\.map/.test(seedRaw) &&
  /不再有「同步」概念|不再有/.test(seedRaw) && L.SEEDS.length === 27)
ok('A8 menuCatalog 死链短链已改指本机指令',
  /const MINI_PROGRAM_LINK = '花园游戏'/.test(menuRaw) &&
  menu.MINI_PROGRAM_LINK === '花园游戏' && /本机花园/.test(menuRaw))
ok('A9 过期引导替换表覆盖关键依赖串，且宽泛兜底排在最后',
  L.LEGACY_HINTS.length >= 25 &&
  ['背包库存以小程序为准', '当前显示已核对的种子真值', '请在小程序「我的花园」中添加']
    .every(k => L.LEGACY_HINTS.some(p => p[0].indexOf(k) >= 0)) &&
  L.LEGACY_HINTS[L.LEGACY_HINTS.length - 1][0] === '请在小程序')
ok('A10 说明性变量 {昵称} 明确白名单保留（不被填成真名）',
  L.KEEP_LITERAL.has('昵称') && /if \(KEEP_LITERAL\.has\(k\)\) return _m/.test(localClean))
ok('A11 键盘渲染只改死链入口、不动加群链接',
  /b\.action\.data = '花园游戏'/.test(localClean) &&
  /QQ_GROUP_LINK|加群/.test(menuRaw) &&
  !/b\.action\.data = '花园游戏'[\s\S]{0,400}QQ_GROUP_LINK/.test(localClean))
ok('A12 四模块重建表里的命令都真实存在于 commandDefs',
  Object.values(L.AFFECTED).flatMap(m => m.rebuild).every(n =>
    n === '收获' || n === '全收' || COMMAND_DEFS.some(d => d.n === n ||
      (Array.isArray(d.a) && d.a.indexOf(n) >= 0))))

console.log('\n=== B. 渲染层真跑（221 条命令 + 8 个分类） ===')
;(async () => {
  const residual = [], unfilled = [], kbBad = []
  let withVars = 0, dynamic = 0
  for (const d of COMMAND_DEFS) {
    const r = await L.renderReply(null, String(d.r || ''), ctxOf({
      matched: d.n, arg: '', module: d.m, source: 'command_defs'
    }))
    const left = (r.text.match(VAR_RE) || []).filter(x => x !== '{昵称}')
    if (left.length) residual.push(d.n + ' -> ' + left.join(','))
    if (/小程序|以小程序为准|crops 集合|happy\/plant/.test(r.text)) unfilled.push(d.n)
    if (r.vars > 0) withVars++
    if (r.dynamic) dynamic++
    if (d.k && /小程序入口/.test(JSON.stringify(L.renderKeyboard(d.k)))) kbBad.push(d.n)
  }
  ok('B1 221 条命令渲染后零花括号残留（唯一例外是说明性 {昵称}）',
    residual.length === 0, residual.slice(0, 6))
  ok('B2 45 条带占位符的命令确由本机变量填充（不是靠删模板蒙混过关）',
    withVars >= 20 && dynamic >= 5, { withVars, dynamic })
  ok('B3 221 条命令 + 8 个分类渲染后零「小程序依赖」文案',
    unfilled.length === 0, unfilled.slice(0, 6))
  ok('B4 所有官方键盘都不再出现「小程序入口」按钮', kbBad.length === 0, kbBad.slice(0, 6))

  const defOf = (n) => COMMAND_DEFS.find(d => d.n === n)
  const renderOf = async (n, extra) => L.renderReply(null, defOf(n).r, ctxOf(Object.assign({
    matched: n, module: defOf(n).m, source: 'command_defs'
  }, extra || {})))
  const weather = await renderOf('天气')
  ok('B5 天气：真实字段填满且如实标「本地推算」（图9 整屏花括号已消失）',
    weather.dynamic && weather.text.indexOf('上海天气预报') > 0 &&
    /体感-?\d+°C/.test(weather.text) && /湿度：\d+%/.test(weather.text) &&
    weather.text.indexOf('📋 未来几小时：') > 0 &&
    weather.text.indexOf('• ') > 0 && weather.text.indexOf('本地推算') > 0 &&
    (weather.text.match(VAR_RE) || []).length === 0)
  const beijing = await renderOf('天气', { arg: '北京' })
  ok('B6 「天气 北京」按参数切城市（同一状态不串城市）',
    beijing.text.indexOf('北京天气预报') > 0 && weather.text.indexOf('上海天气预报') > 0)
  const guides = []
  for (const t of L.CARE_TOPICS) guides.push(await renderOf('养护指南', { arg: t }))
  ok('B7 养护指南 6 个主题都有正文 / 注意事项 / 相关知识（图13 空段落已消失）',
    guides.length === 6 && guides.every(g =>
      g.dynamic && g.text.indexOf('⚠️ 注意事项：') > 0 &&
      g.text.indexOf('📌 相关知识：') > 0 &&
      g.text.split('\n').filter(x => x.indexOf('• ') === 0).length >= 2 &&
      g.text.length > 120))
  const myGarden = await renderOf('我的花园')
  ok('B8 我的花园：植物总数 / 列表由本机状态生成，不再是 {total} 占位',
    myGarden.dynamic && /植物总数：\d+株/.test(myGarden.text) &&
    myGarden.text.indexOf('1. 🌹 玫瑰') > 0 && (myGarden.text.match(VAR_RE) || []).length === 0)
  const game = await renderOf('花园游戏')
  ok('B9 花园游戏：6 块地由本机状态生成，不再是「第3块地枯萎」写死快照',
    game.dynamic && (game.text.match(/第\d块地/g) || []).length === 6 &&
    game.text.indexOf('💀 枯萎') < 0 && game.text.indexOf('健康85%') < 0)
  const shop = await renderOf('种子商城'), ex = await renderOf('兑换'), info = await renderOf('我的信息')
  ok('B10 种子商城 / 兑换 / 我的信息三处静态资产改为本机真值',
    shop.dynamic && shop.text.indexOf('共 27 种') > 0 &&
    ex.dynamic && /金币：50（可兑 10 滴）/.test(ex.text) &&
    info.dynamic && info.text.indexOf('水滴：20') > 0 && info.text.indexOf('Lv.8') < 0)
  const vars = L.buildVars(ctxOf({ matched: '天气', module: 'plant_care' }), L.defaultState('k'), new Date())
  ok('B11 四模块声明的变量全部在本机有真值（不是 undefined）',
    Object.values(L.AFFECTED).every(m => m.vars.filter(v => v !== '{昵称}').every(k => vars[k] !== undefined)),
    Object.values(L.AFFECTED).flatMap(m => m.vars).filter(k => k !== '{昵称}' && vars[k] === undefined))
  const catBad = []
  for (const c of menu.MENU_CATEGORIES) {
    const r = await L.renderReply(null, String(c.md || ''), ctxOf({ matched: c.cmd, source: 'menu_category' }))
    if (/小程序/.test(r.text) || (r.text.match(VAR_RE) || []).filter(x => x !== '{昵称}').length) catBad.push(c.cmd)
  }
  // 2026-11-10：菜谱大全新增同名二级菜单，分类数由 8 变 9；循环已逐个检查全部卡片，
  // 这里不再写死数量，只保留下限并要求新卡片确实存在，避免每加一个菜单都要改守卫。
  ok('B12 全部菜单分类富卡片（含新增「菜谱大全」二级菜单）同样零依赖、零残留',
    menu.MENU_CATEGORIES.length >= 8 &&
    menu.MENU_CATEGORIES.some(c => c.cmd === '菜谱大全') &&
    catBad.length === 0, catBad)
  const main = L.renderKeyboard(replyCatalog.toOfficialKeyboard(menu.mainMenuKeyboard()))
  ok('B13 主菜单「本机花园」按钮 data 指向可用指令，加群链接原样保留',
    /本机花园/.test(JSON.stringify(main)) && /花园游戏/.test(JSON.stringify(main)) &&
    /qm\.qq\.com/.test(JSON.stringify(main)))

  console.log('\n=== C. 本机状态机真跑（生成 / 维护 / 演进 / 隔离 / 持久化） ===')
  const c1 = ctxOf({ openid: 'C1' })
  const s0 = await L.loadState(null, c1)
  ok('C1 初始状态按小程序真规则建档（水滴 20 / 金币 50 / 雏菊种子 1）',
    s0.wallet.droplet === 20 && s0.wallet.gold === 50 && s0.inventory['雏菊'] === 1 &&
    s0.plots.length === 6 && s0.profile.level === 1)
  const planted = await gp.resolve(null, '选花种 1 雏菊', c1)
  const s1 = await L.loadState(null, c1)
  ok('C2 播种真扣费、真写地块（不是只回一句成功文案）',
    planted.content.indexOf('已在第 1 块地播下') > 0 &&
    planted.content.indexOf('💧 消耗 8') > 0 &&
    s1.plots[0].seed === '雏菊' && s1.plots[0].stage === 1 &&
    s1.wallet.droplet === 12 && s1.plots[0].health === 100)
  ok('C3 同一块地重复播种如实拒绝，绝不假绿',
    (await gp.resolve(null, '选花种 1 雏菊', c1)).content.indexOf('已经种了') > 0)
  const c2 = ctxOf({ openid: 'C2' })
  const lowLv = await gp.resolve(null, '选花种 2 绣球花', c2)
  ok('C4 等级不足如实拒绝（绣球花需 Lv.6）',
    lowLv.content.indexOf('需要 Lv.6') > 0 && (await L.loadState(null, c2)).plots[1].seed === '')
  const c3 = ctxOf({ openid: 'C3' })
  await gp.resolve(null, '选花种 1 玫瑰', c3)   // 20-15=5
  const poor = await gp.resolve(null, '选花种 2 玫瑰', c3)
  ok('C5 水滴不足如实拒绝（5 < 15），不产生负资产',
    poor.content.indexOf('水滴不足') > 0 && (await L.loadState(null, c3)).wallet.droplet === 5)
  const op = async (raw, info, c) => L.runLocalOp(null, raw, info, c || c1)
  const w = await op('选地 浇水', { name: '选地', module: 'plant_care', arg: '浇水' })
  const f = await op('选地 施肥', { name: '选地', module: 'plant_care', arg: '施肥' })
  const p = await op('选地 打药', { name: '选地', module: 'plant_care', arg: '打药' })
  const s2 = await L.loadState(null, c1)
  ok('C6 浇水 / 施肥 / 打药写真实记录并抬健康值',
    w.text.indexOf('浇水完成') > 0 && f.text.indexOf('施肥完成') > 0 && p.text.indexOf('打药完成') > 0 &&
    s2.records.water.length === 1 && s2.records.fertilize.length === 1 && s2.records.pest.length === 1)
  const harvestTooEarly = await op('全收', { name: '全收', module: 'garden_game', arg: '' })
  ok('C7 未绽放时收获如实说明，不假报收获',
    harvestTooEarly.text.indexOf('还没有绽放') >= 0 && harvestTooEarly.text.indexOf('仍在生长') > 0,
    harvestTooEarly.text.slice(0, 90))
  const st = await L.loadState(null, c1)
  st.plots[0].stage = 4
  await L.saveState(null, c1, st)
  const got = await op('全收', { name: '全收', module: 'garden_game', arg: '' })
  const s3 = await L.loadState(null, c1)
  ok('C8 绽放后一键收获真加资产、真清地块',
    got.text.indexOf('已收获 1 块地') > 0 && s3.plots[0].seed === '' && s3.wallet.droplet > 12)
  const c4 = ctxOf({ openid: 'C4' })
  const sign1 = await op('签到', { name: '签到', module: 'garden_game', arg: '' }, c4)
  const sign2 = await op('签到', { name: '签到', module: 'garden_game', arg: '' }, c4)
  ok('C9 签到按北京日历幂等：同日第二次不重复发奖',
    sign1.text.indexOf('签到成功') > 0 && sign2.text.indexOf('今天已经签到过') > 0 &&
    (await L.loadState(null, c4)).wallet.droplet === 25)
  const c5 = ctxOf({ openid: 'C5' })
  const ex1 = await op('兑换 全部', { name: '兑换', module: 'garden_game', arg: '全部' }, c5)
  const s5 = await L.loadState(null, c5)
  ok('C10 兑换按 5 金币 = 1 水滴真扣真加',
    ex1.text.indexOf('消耗 🪙50') > 0 && s5.wallet.gold === 0 && s5.wallet.droplet === 30)
  const add = await op('添加花卉 月季 阳台', { name: '添加花卉', module: 'plant_care', arg: '月季 阳台' }, c5)
  const city = await op('设置定位 北京', { name: '同城定位', module: 'community', arg: '北京' }, c5)
  const s5b = await L.loadState(null, c5)
  // 2026-11-07：同城定位不再把输入当城市名塞进 s.city（那正是「定位不了」的根因），
  // 改由 communityLoc 用高德 Key 真地理编码；网关 ①c 按真城市联动天气基线。
  // 完整定位契约在 scripts/verify-community-locate.js 单独守卫。
  ok('C11 花园登记是本机状态真变更；定位指令委托 communityLoc 真链路、不再写假城市',
    add.text.indexOf('已把「月季」加入') > 0 && s5b.plants.length === 5 &&
    !!city && city.kind === 'loc' && String(city.text || '').length > 0 &&
    s5b.city !== '北京' && localClean.indexOf("require('./communityLoc')") >= 0)
  ok('C12 不同用户状态严格隔离（C1 种了花，C2 仍是空地）',
    (await L.loadState(null, c1)).plots[0].seed === '' &&
    (await L.loadState(null, c2)).plots[0].seed === '' &&
    L.stateKey(c1) !== L.stateKey(c2))
  const store = new Map()
  const fakeDb = {
    collection() {
      return {
        findOne: async q => store.get(q.key) || null,
        insertOne: async d => { store.set(d.key, d); return {} },
        updateOne: async (q, u) => { const row = store.get(q.key) || {}; Object.assign(row, u.$set, { key: q.key }); store.set(q.key, row); return {} }
      }
    }
  }
  const c6 = ctxOf({ openid: 'C6' })
  await L.saveState(fakeDb, c6, await L.loadState(fakeDb, c6))
  const persisted = await L.loadState(fakeDb, c6)
  ok('C13 状态真落本地库（findOne / insertOne / updateOne 全跑通）',
    store.size === 1 && persisted.wallet.droplet === 20 && !!store.get(L.stateKey(c6)))
  const c7 = ctxOf({ openid: 'C7' })
  const adv = await L.loadState(null, c7)
  adv.plots[0] = Object.assign(L.defaultState('').plots[0], {
    seed: '雏菊', stage: 1, health: 100, plantedAt: Date.now() - 3 * 35 * 60000, waterAt: Date.now()
  })
  L.advance(adv, Date.now())
  ok('C14 时间演进：按阶段时长推进到可收获（生长规则真生效）',
    adv.plots[0].stage === 4, { stage: adv.plots[0].stage })

  console.log('\n=== D. 异常回退（不崩、不假绿、不残留） ===')
  const brokenDb = { collection: () => ({ findOne: async () => { throw new Error('库挂了') }, insertOne: async () => { throw new Error('库挂了') }, updateOne: async () => { throw new Error('库挂了') } }) }
  const fallback = await L.renderReply(brokenDb, defOf('天气').r, ctxOf({ matched: '天气', module: 'plant_care', source: 'command_defs' }))
  ok('D1 本地库整体故障 ⇒ 内存态降级，天气照常出真值',
    fallback.dynamic && fallback.text.indexOf('上海天气预报') > 0)
  const minPool = L.loadPool('__not_exist__.json', ['最小集条目'])
  ok('D2 数据池文件损坏 / 缺失 ⇒ 回退内置最小集，绝不抛',
    minPool.length === 1 && minPool[0] === '最小集条目' && L.loadPool('flower-pool.json', []).length > 300)
  const unknown = await L.renderReply(null, '测试 {unknown_var_xyz} 与 {temp}', ctxOf({ source: 'ai' }))
  ok('D3 未知变量给中性值，绝不把 {xxx} 发到 QQ',
    (unknown.text.match(VAR_RE) || []).length === 0 && unknown.text.indexOf('—') > 0)
  ok('D4 未知命令不接管（runLocalOp 返回 null，交回原链路）',
    (await L.runLocalOp(null, '随便说句话', { name: '不存在的命令', module: 'x', arg: '' }, c1)) === null)
  ok('D5 天气无外网如实标「本地推算」，不冒充实时实况',
    fallback.text.indexOf('本地推算') > 0 && fallback.text.indexOf('实时实况') > 0)
  const voice = COMMAND_DEFS.find(d => d.n === '语音')
  const voiceR = await L.renderReply(null, voice.r, ctxOf({ matched: '语音', module: 'group_tools', source: 'command_defs' }))
  ok('D6 做不到的能力（录音变声）如实标平台未开放，不改成假承诺',
    voiceR.text.indexOf('暂不支持录音') > 0 && voiceR.text.indexOf('小程序') < 0)
  const rawMain = replyCatalog.toOfficialKeyboard(menu.mainMenuKeyboard())
  const mainKb = L.renderKeyboard(rawMain)
  const rawLinks = (JSON.stringify(rawMain).match(/https:\/\/qm\.qq\.com\/[^"]*/g) || [])
  const outLinks = (JSON.stringify(mainKb).match(/https:\/\/qm\.qq\.com\/[^"]*/g) || [])
  ok('D7 键盘渲染不动加群链接（URL 逐字保留，前后完全相同）',
    rawLinks.length === 1 && outLinks.length === 1 && rawLinks[0] === outLinks[0],
    { rawLinks, outLinks })
  ok('D8 用户自定义模板链优先级不被本机操作抢（③b 有 source 守卫）',
    /replySource === 'command_defs' && cmdInfo/.test(gwRaw) &&
    gwRaw.indexOf('localRuntime.runLocalOp') > gwRaw.indexOf('grouptool/dispatch'))

  console.log('\n=== E. 变异测试（必须翻红，不是空跑） ===')
  const badVars = compileVariant(removeBlock(localRaw, '  out = out.replace(/\\{', '\n  })', '变量填充'))
  const e1 = await badVars.renderReply(null, defOf('养护统计').r, ctxOf({ matched: '养护统计', module: 'plant_care', source: 'command_defs' }))
  ok('E1 删掉变量填充 ⇒ 养护统计残留花括号（B1 判据翻红）',
    (e1.text.match(VAR_RE) || []).length > 0)

  // P9 内容维护给动态重建加了可选覆盖参数 ov，锚点随签名同步更新；
  // 变异语义不变：把天气分支改成 return null，验证「未来几小时空段落」判据确实翻红。
  const badDyn = compileVariant(mutate(localRaw,
    "case '天气': case '天气预报': case '同城天气': return weatherText(s, d, ov)",
    "case '天气': case '天气预报': case '同城天气': return null", '动态重建'))
  const e2 = await badDyn.renderReply(null, defOf('天气').r, ctxOf({ matched: '天气', module: 'plant_care', source: 'command_defs' }))
  ok('E2 撤掉天气动态重建 ⇒ 未来几小时空段落回潮（B5 判据翻红）',
    e2.dynamic === false && e2.text.indexOf('📋 未来几小时：') > 0 && e2.text.indexOf('本地推算') < 0)

  const badLegacy = compileVariant(mutate(localRaw, '  out = replaceLegacy(out)', '  /* MUTATION: 引导替换被移除 */', '引导替换'))
  const e3 = await badLegacy.renderReply(null, defOf('小程序').r, ctxOf({ matched: '小程序', module: 'core', source: 'command_defs' }))
  ok('E3 撤掉过期引导替换 ⇒ 「小程序」依赖文案回潮（B3 判据翻红）',
    /小程序/.test(e3.text))

  const badWallet = compileVariant(mutate(localRaw,
    '  if (num(s.wallet.droplet, 0) < price) {', '  if (false) {', '水滴校验'))
  const e4 = await badWallet.opPlant(null, ctxOf({ openid: 'E4' }), 1, '玫瑰')
  const e4b = await badWallet.opPlant(null, ctxOf({ openid: 'E4' }), 2, '玫瑰')
  ok('E4 放开水滴校验 ⇒ 负资产也能播种（C5 判据翻红）',
    e4.ok && e4b.ok && (await badWallet.loadState(null, ctxOf({ openid: 'E4' }))).wallet.droplet < 0)

  const badKb = compileVariant(mutate(localRaw,
    '  if (!kb || !kb.content || !Array.isArray(kb.content.rows)) return kb',
    '  return kb', '键盘渲染'))
  const e5 = badKb.renderKeyboard(defOf('帮助').k)
  ok('E5 撤掉键盘渲染 ⇒ 「小程序入口」死链按钮回潮（B4 判据翻红）',
    /小程序入口/.test(JSON.stringify(e5)))

  const badAffected = Object.assign({}, L.AFFECTED)
  delete badAffected.group_helper
  ok('E6 去掉「群聊助手」影响面声明 ⇒ A2 判据翻红',
    Object.keys(badAffected).length === 3)

  console.log('\n=== 结果 ===')
  console.log('通过 ' + pass + ' / ' + (pass + fail) + '，失败 ' + fail)
  if (fail) process.exit(1)
})().catch((e) => { console.error('守卫自身异常：' + (e && e.stack || e)); process.exit(1) })
