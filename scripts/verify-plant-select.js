#!/usr/bin/env node
'use strict'
// 守卫：桌面自托管后端「种植 → 选择花卉」链路。
//
// 实测现象（2026-11-06 15:52）：QQ 群里点「🌱 种植」（data = `菜单 种植`）没有出现
//   花卉选择列表；原小程序 webhook 的 _ggSeedSelect 能列「第 1/4 页，共 35 种」。
// 根因：桌面端 COMMAND_DEFS 只有按钮指向「菜单 种植」，没有这条命令定义；
//   replyCatalog.matchCommand 全串不命中 → 退化首词命中「菜单」⇒ 回一级菜单 / 兜底。
// 修法：新增 server/src/gardenPlant.js（对齐 webhook 的分页 + 按钮契约），
//   在 qqGateway.js 回复链里插到静态 command_defs 之前；种子目录只读真值，不编造。
//
// 2026-11-07 追加：用户截图指出「输入种植应该先选地块」。
//   旧版 parse 把入口命令直接定成第 1 块地，跳过云端 _ggPlantGuide 的选地块步骤。
//   本守卫的 parse / resolve 断言随三步链（选地块 → 选花卉 → 本机播种）同步更新；
//   完整「先选地块」端到端与变异测试见 scripts/verify-plant-land-first.js。
//
// 跑法：cd E:/Desktop/BOTbuddy && node scripts/verify-plant-select.js

const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const R = p => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')
const gp = require('../server/src/gardenPlant')
const seedCatalog = require('../server/src/data/seedCatalog')
const replyCatalog = require('../server/src/replyCatalog')

let pass = 0, fail = 0
const fails = []
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else {
    fail++; fails.push(name)
    console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra).slice(0, 320)))
  }
}

// 逐字符状态机剔注释：保留字符串里的 // 与 /*，绝不整段吞代码
function stripComments(src) {
  let out = '', state = 'code', quote = ''
  for (let i = 0; i < src.length; i++) {
    const c = src[i], n = src[i + 1]
    if (state === 'code' && (c === '"' || c === "'" || c === '`')) { quote = c; state = 'str'; out += c; continue }
    if (state === 'str') {
      out += c
      if (c === '\\') { out += (n || ''); i++; continue }
      if (c === quote) { state = 'code'; quote = '' }
      continue
    }
    if (state === 'code' && c === '/' && n === '/') { state = 'line'; i++; continue }
    if (state === 'code' && c === '/' && n === '*') { state = 'block'; i++; continue }
    if (state === 'line') { if (c === '\n') { state = 'code'; out += c } continue }
    if (state === 'block') { if (c === '*' && n === '/') { state = 'code'; i++; out += ' ' } continue }
    out += c
  }
  return out
}

console.log('\n=== A. 守卫自身不骗人（先断言提取数 > 0）===')
const gwRaw = R('server/src/qqGateway.js')
const gw = stripComments(gwRaw)
ok('A1 剔注释后网关保有率 ≥60%', gw.length / gwRaw.length >= 0.6,
  { raw: gwRaw.length, clean: gw.length })
ok('A2 真 require 到 gardenPlant / seedCatalog / replyCatalog',
  typeof gp.resolve === 'function' && typeof seedCatalog.loadSeeds === 'function' &&
  typeof replyCatalog.matchCommand === 'function')
ok('A3 已核对种子真值提取数 ≥ 9', seedCatalog.VERIFIED_SEEDS.length >= 9,
  seedCatalog.VERIFIED_SEEDS.length)
ok('A4 静态命令库确实仍会退化首词（说明为什么必须插在它前面）', (() => {
  const c = replyCatalog.matchCommand('菜单 种植')
  return !!c && c.name === '菜单' && c.arg === '种植'
})(), replyCatalog.matchCommand('菜单 种植'))

console.log('\n=== B. 命令解析真跑（parse）===')
const parseCases = [
  // 入口：一律先选地块，绝不偷偷替用户定第 1 块地
  ['菜单 种植', { kind: 'land' }],
  ['/菜单 种', { kind: 'land' }],
  ['菜单 plant', { kind: 'land' }],
  ['选地 种植', { kind: 'land' }],
  ['种植', { kind: 'land' }],
  ['种', { kind: 'land' }],
  ['播种', { kind: 'land' }],
  ['种花', { kind: 'land' }],
  ['plant', { kind: 'land' }],
  ['选花', { kind: 'land' }],
  ['select_flower', { kind: 'land' }],
  // 按钮 data：选地块 → 选花卉 → 真播种 / 翻页
  ['选花 3 2', { kind: 'select', land: 3, page: 2 }],
  ['种子页 2 4', { kind: 'select', land: 2, page: 4 }],
  ['选花种 1 玫瑰', { kind: 'picked', land: 1, name: '玫瑰' }],
  ['选花 99 1', { kind: 'select', land: 1, page: 1 }],
  // 兼容云端选地按钮 data「种 <地块号>」
  ['种 3', { kind: 'select', land: 3, page: 1 }],
  ['种植 6', { kind: 'select', land: 6, page: 1 }],
  ['全收', null],
  ['帮助', null],
  ['种 玫瑰 3', null],   // 带花名/地块的老写法交回原链路，不抢
  ['', null]
]
for (const [input, expect] of parseCases) {
  const got = gp.parse(input)
  const same = expect === null ? got === null :
    !!got && got.kind === expect.kind && got.land === expect.land &&
    (expect.page === undefined || got.page === expect.page) &&
    (expect.name === undefined || got.name === expect.name)
  ok('B parse(' + JSON.stringify(input) + ') → ' + JSON.stringify(expect), same, got)
}

console.log('\n=== C. 分页与键盘（用 35 条假 crops 证明「第 1/4 页」真能出来）===')
const fakeSeeds = Array.from({ length: 35 }, (_, i) => ({
  name: '花' + (i + 1), icon: '🌸', price: 10 + i, currency: 'droplet', levelRequired: 1 + (i % 6)
}))
function rowsOf(r) { return (r.keyboard && r.keyboard.content && r.keyboard.content.rows) || [] }
function buttonsOf(r) { return rowsOf(r).reduce((a, row) => a.concat(row.buttons || []), []) }
function checkKeyboard(name, r) {
  const rows = rowsOf(r)
  const btns = buttonsOf(r)
  const ids = btns.map(b => b.id)
  ok(name + '：官方键盘结构（content.rows）', rows.length > 0 && btns.length > 0)
  ok(name + '：总行数 ≤5、每行 ≤5（QQ 硬限制）',
    rows.length <= gp.MAX_ROWS && rows.every(x => (x.buttons || []).length <= 5),
    { rows: rows.length, per: rows.map(x => (x.buttons || []).length) })
  ok(name + '：按钮 id 唯一、data 非空、官方字段齐全',
    new Set(ids).size === ids.length && btns.every(b =>
      b.id && b.render_data && b.action && b.action.type === 2 &&
      b.action.permission && b.action.data && b.action.enter === true))
}
const p1 = gp.buildSelection(fakeSeeds, 1, 1, 'crops')
ok('C1 第 1 页文案含「（第 1/4 页，共 35 种）」（对齐小程序截图）',
  p1.content.indexOf('（第 1/4 页，共 35 种）') >= 0,
  p1.content.split('\n').slice(0, 6))
ok('C2 首行「🌱 为第1块地挑选种子」与说明行都在（本机直接播种口径）',
  p1.content.indexOf('🌱 为第1块地挑选种子') === 0 && p1.content.indexOf('点下方花卉即可在本机完成播种') > 0 &&
  p1.content.indexOf('请到小程序') < 0)
ok('C3 每页 9 个花卉、3 列×3 行',
  buttonsOf(p1).filter(b => b.id.indexOf('gp_seed_') === 0).length === 9 &&
  rowsOf(p1).slice(0, 3).every(r => r.buttons.length === 3))
ok('C4 翻页按钮 data = `种子页 <地块> <下一页>`',
  buttonsOf(p1).some(b => b.action.data === '种子页 1 2'))
checkKeyboard('C5 第 1 页', p1)
const p4 = gp.buildSelection(fakeSeeds, 1, 4, 'crops')
ok('C6 第 4 页显示 8 个（35-27）与「上一页」',
  p4.content.indexOf('（第 4/4 页，共 35 种）') >= 0 &&
  buttonsOf(p4).filter(b => b.id.indexOf('gp_seed_') === 0).length === 8 &&
  buttonsOf(p4).some(b => b.action.data === '种子页 1 3'))
checkKeyboard('C7 第 4 页', p4)
ok('C8 超界页码被夹到最后一页', gp.buildSelection(fakeSeeds, 1, 99, 'crops').content.indexOf('第 4/4 页') > 0)
ok('C9 本机目录如实写共 N 种，且不再提示「等小程序同步」（小程序已停运）',
  (() => { const r = gp.buildSelection(seedCatalog.VERIFIED_SEEDS, 1, 1, 'local_catalog')
    return r.content.indexOf('（共 9 种）') > 0 && r.content.indexOf('种子目录由本机生成并维护') > 0 &&
      r.content.indexOf('同步后会显示全量目录') < 0 && r.content.indexOf('背包库存以小程序为准') < 0 })())

console.log('\n=== D. 种子数据不编造 ===')
const V = seedCatalog.VERIFIED_SEEDS
const byName = n => V.find(s => s.name === n)
ok('D1 9 条真值与线上 crops / 小程序截图一致（价格·等级·图标）',
  byName('雏菊').price === 8 && byName('雏菊').levelRequired === 1 &&
  byName('绣球花').price === 75 && byName('绣球花').levelRequired === 6 &&
  byName('玫瑰').price === 15 && byName('兰花').price === 35 &&
  byName('木槿').price === 20 && byName('百合').price === 18 &&
  byName('康乃馨').price === 16 && byName('花毛茛').price === 28 &&
  byName('勿忘我').price === 12 && byName('玫瑰').icon === '🌹')
ok('D2 未核对 slug 的 4 条不带 _id（绝不伪造英文 id）',
  ['木槿', '康乃馨', '花毛茛', '勿忘我'].every(n => !byName(n)._id))
ok('D3 已核对的 5 条 _id 都是小写 slug',
  ['雏菊', '绣球花', '玫瑰', '兰花', '百合'].every(n => /^[a-z0-9_]+$/.test(byName(n)._id || '')))
ok('D4 normalizeSeed 拒绝中文名冒充 _id',
  seedCatalog.normalizeSeed({ name: '玫瑰', _id: '玫瑰', price: 15 })._id === undefined)
ok('D5 normalizeSeed 不把 NaN / 负价 / 缺等级编成数字',
  seedCatalog.normalizeSeed({ name: '测试', price: 'abc' }).price === null &&
  seedCatalog.normalizeSeed({ name: '测试', price: -3 }).price === null &&
  seedCatalog.normalizeSeed({ name: '测试' }).levelRequired === null)
ok('D6 无 name 的脏文档被丢弃', seedCatalog.normalizeSeed({ price: 3 }) === null)
ok('D7 提供 crops 导出文件通道（data/crops.json）且 fromFile 永不抛',
  String(seedCatalog.CROPS_FILE).replace(/\\/g, '/').endsWith('data/crops.json') &&
  Array.isArray(seedCatalog.fromFile()), seedCatalog.CROPS_FILE)
const seedSrc = stripComments(R('server/src/data/seedCatalog.js'))
ok('D8 loadSeeds 优先级：本机导入 crops（Mongo → 文件）→ 本机生成目录（三处锚点齐全）',
  /db\.collection\('crops'\)/.test(seedSrc) && /fromFile\(\)/.test(seedSrc) &&
  /local\.SEEDS\.map/.test(seedSrc) && /source: 'local_catalog'/.test(seedSrc) &&
  seedSrc.indexOf("db.collection('crops')") < seedSrc.indexOf('const fileSeeds = fromFile()'))

console.log('\n=== E. 真实 resolve 端到端（含 Mongo crops 优先）===')
;(async () => {
  const r1 = await gp.resolve(null, '菜单 种植')
  ok('E1 resolve(菜单 种植) 先返回选地块卡片（3 行键盘：6 块地 + 返回花园）',
    !!r1 && r1.source === 'garden_plant:land_select' &&
    r1.content.indexOf('## ' + gp.LAND_TITLE) === 0 && rowsOf(r1).length === 3,
    r1 && r1.source)
  ok('E1b 选地块卡片 6 个地块按钮 data = 选花 <N> 1，末行返回花园',
    (() => {
      const b = buttonsOf(r1)
      return b.length === 7 && [1, 2, 3, 4, 5, 6].every(n =>
        b.some(x => x.action.data === '选花 ' + n + ' 1')) &&
        b[6].action.data === '花园游戏'
    })(), buttonsOf(r1).map(x => x.action.data))
  ok('E2 未命中时交回原链路（全收 / 帮助 不被抢）',
    (await gp.resolve(null, '全收')) === null && (await gp.resolve(null, '帮助')) === null)
  const fakeDb = {
    collection(name) {
      if (name !== 'crops') throw new Error('不应读其它集合: ' + name)
      return { find: () => ({ toArray: async () => fakeSeeds.map((s, i) => Object.assign({ _id: 'slug_' + i }, s)) }) }
    }
  }
  const r2 = await gp.resolve(fakeDb, '选花 2 2')
  ok('E3 本地 crops 有 35 种时优先用真实全量并出现第 2/4 页',
    r2.source === 'garden_plant:crops' && r2.content.indexOf('（第 2/4 页，共 35 种）') > 0,
    r2.source)
  const brokenDb = { collection: () => ({ find: () => ({ toArray: async () => { throw new Error('库挂了') } }) }) }
  const r3 = await gp.resolve(brokenDb, '种植')
  ok('E4 入口先出选地块、不读种子目录；DB 挂了照样给 6 块地',
    r3.source === 'garden_plant:land_select' && buttonsOf(r3).length === 7,
    r3.source)
  const r3b = await gp.resolve(brokenDb, '选花 1 1')
  ok('E4b 进到选花卉页仍保留 crops 故障回落本机目录（27 种，不等小程序同步）',
    r3b.source === 'garden_plant:local_catalog' && r3b.content.indexOf('共 27 种') > 0,
    r3b.source)
  const guardCtx = { botAppId: 'GUARD', openid: 'U_PLANT' }
  const local = require('../server/src/localRuntime')
  const r4 = await gp.resolve(null, '选花种 1 玫瑰', guardCtx)
  ok('E5 点选花卉在本机真实播种：回显真扣费，且不再叫用户去小程序',
    r4.content.indexOf('已在第 1 块地播下') > 0 &&
    r4.content.indexOf('💧 消耗 15') > 0 &&
    r4.content.indexOf('尚未接入花园播种接口') < 0 &&
    r4.content.indexOf('请在 BOTbuddy 小程序') < 0 &&
    r4.content.indexOf('自动购买 1 粒') < 0,
    r4.content.split('\n')[0])
  const planted = await local.loadState(null, guardCtx)
  ok('E5b 地块 / 水滴真的写入本机状态（不是只回一句成功文案）',
    planted.plots[0].seed === '玫瑰' && planted.plots[0].stage === 1 && planted.wallet.droplet === 5,
    { seed: planted.plots[0].seed, droplet: planted.wallet.droplet })
  const r5 = await gp.resolve(null, '选花种 1 玫瑰', guardCtx)
  ok('E5c 同一块地重复播种如实拒绝，绝不假绿',
    r5.content.indexOf('未能播种') > 0 && r5.content.indexOf('已经种了') > 0)

  console.log('\n=== F. 网关接入位置（静态判据 + 自证）===')
  const iTpl = gw.indexOf('replyCatalog.lookupTemplate(db, replyCatalog.normalize(content)')
  const iPlant = gw.indexOf('gardenPlant.resolve(db, content, localCtx)')
  const iStatic = gw.indexOf('replyCatalog.matchCommand(content)')
  ok('F1 三处锚点都提取到（自证）', iTpl > 0 && iPlant > 0 && iStatic > 0, { iTpl, iPlant, iStatic })
  ok('F2 种植选花排在静态 command_defs 之前（否则被「菜单」首词退化吞掉）',
    iPlant > 0 && iStatic > 0 && iPlant < iStatic)
  ok('F3 用户自定义模板链仍优先（不覆盖用户配置）', iTpl > 0 && iPlant > iTpl)
  ok('F4 命中后同时下发官方键盘与 replySource',
    /officialKeyboard\s*=\s*keyboardLib\.toOfficial\(plant\.keyboard\)/.test(gw) &&
    /replySource\s*=\s*plant\.source/.test(gw))
  ok('F5 异常只记日志不吞掉整条回复链', /log\(String\(cred\.appId\), '种植选花失败：'/.test(gw))

  console.log('\n=== G. 不回归既有链路 ===')
  const all = await gp.resolve(null, '菜单 花园游戏')
  ok('G1 二级菜单「菜单 花园游戏」不被抢', all === null)
  ok('G2 群聊 @ 前缀清洗后仍能命中', gp.parse('<@!123> 菜单 种植') !== null)
  ok('G3 选花卉页键盘按钮 data 全部可被 parse 重新解析（闭环）', (() => {
    const list = buttonsOf(p1)
    return list.filter(b => b.id.indexOf('gp_seed_') === 0).every(b => {
      const q = gp.parse(b.action.data)
      return !!q && q.kind === 'picked' && q.land === 1 && q.name.length > 0
    }) && list.filter(b => b.action.data.indexOf('种子页') === 0).every(b => {
      const q = gp.parse(b.action.data)
      return !!q && q.kind === 'select' && q.page === 2
    })
  })())
  ok('G4 选地块卡片 6 个按钮全部闭环到第 2 步「选花 <N> 1」', (() => {
    const list = buttonsOf(gp.buildLandSelection())
    const lands = list.filter(b => /^gp_land_[0-9]+$/.test(b.id))
    return lands.length === 6 && lands.every(b => {
      const q = gp.parse(b.action.data)
      return !!q && q.kind === 'select' && q.page === 1 && q.land >= 1 && q.land <= 6
    }) && list.some(b => b.id === 'gp_land_back' && b.action.data === '花园游戏')
  })())

  console.log('\n=== 结果 ===')
  console.log('通过 ' + pass + ' / ' + (pass + fail) + '，失败 ' + fail)
  if (fail) { console.log('失败项：\n - ' + fails.join('\n - ')); process.exitCode = 1 }
})()
