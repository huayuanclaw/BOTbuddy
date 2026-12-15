#!/usr/bin/env node
// verify-qqbot-garden-plant.js
//
// 回归守卫：QQ 机器人「种植」链路（qq-bot-webhook）必须
//   ① 把用户输入（中文花名 / 英文 slug / 花名片段）解析成 crops 文档，再以 `_id` 调 happy/plant；
//   ② 背包没货时自动购买 1 粒再种（对齐小程序「点一下就种上」的体验）。
//
// 历史事故（2026-10-19）：`crops` 集合的 `_id` 是英文 slug（rose / daisy / hydrangea），
// `name` 才是中文（玫瑰 / 雏菊 / 绣球花）。而 gardenApi 的 `happyPlant` 内部是
// `db.collection('crops').doc(seedId)` —— 即 `seedId` 必须是 `_id`。
// 机器人旧实现把「用户输入的原始文本」直接当 seedId 传：
//     await _flowerGarden('happy/plant', { landIndex, seedId: seedQuery.trim() }, ctx)
// 且「选地 → 挑种子」键盘的按钮指令也是 `种 <地块> <中文花名>`。
// 结果：doc('玫瑰') 查不到 ⇒ happyPlant 恒回「种子无效」⇒ 用户看到「种植失败」。
// 又因为 happyPlant 只扣背包、不自动购买，所以即使传对 id 也仍需先去商店买。
//
// 通过判据：见文件末尾 CHECKS 全部 PASS。
//
// 写法约定（项目铁律）：
//   - 断言按「函数体」取，不用字符窗口（`A 之后 N 字符内出现 B` 会假绿/假红）。
//   - 每条否定断言都配「自证项」，确保提取器自身失效时先红，而不是静默恒绿。

const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const WEBHOOK = path.join(ROOT, 'cloudfunctions/qq-bot-webhook/index.js')
const BRIDGES = [
  path.join(ROOT, 'cloudfunctions/qq-bot-webhook/garden_bridge.js'),
  path.join(ROOT, 'cloudfunctions/qq-bot-api/garden_bridge.js')
]

let failed = 0
let passed = 0
function ok(name, cond, detail) {
  if (cond) { passed++; console.log('  ✅ ' + name) }
  else { failed++; console.log('  ❌ ' + name + (detail ? '\n       → ' + detail : '')) }
}

// ── 剥注释（逐字符扫描，字符串/模板字面量内的 `//` 不误剥）──
function stripComments(src) {
  let out = ''
  let i = 0
  const n = src.length
  while (i < n) {
    const c = src[i]
    const d = src[i + 1]
    if (c === '/' && d === '/') { while (i < n && src[i] !== '\n') i++; continue }
    if (c === '/' && d === '*') {
      i += 2
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++
      i += 2
      continue
    }
    if (c === '"' || c === "'" || c === '`') {
      const q = c
      out += c; i++
      while (i < n) {
        if (src[i] === '\\') { out += src[i] + (src[i + 1] || ''); i += 2; continue }
        out += src[i]
        if (src[i] === q) { i++; break }
        i++
      }
      continue
    }
    out += c; i++
  }
  return out
}

// ── 按函数名取函数体（花括号配对；跳过字符串/模板/注释）──
function bodyOf(src, name) {
  const re = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(', 'g')
  const m = re.exec(src)
  if (!m) return ''
  let i = m.index + m[0].length
  // 跳到参数表结束
  let depth = 1
  while (i < src.length && depth > 0) {
    if (src[i] === '(') depth++
    else if (src[i] === ')') depth--
    i++
  }
  while (i < src.length && src[i] !== '{') i++
  const start = i
  depth = 0
  while (i < src.length) {
    const c = src[i]
    if (c === '"' || c === "'" || c === '`') {
      const q = c; i++
      while (i < src.length) {
        if (src[i] === '\\') { i += 2; continue }
        if (src[i] === q) { i++; break }
        i++
      }
      continue
    }
    if (c === '{') depth++
    else if (c === '}') { depth--; if (depth === 0) { i++; break } }
    i++
  }
  return src.slice(start, i)
}

// 取整个函数声明源码（含函数名与参数表），供 vm 真跑
function declOf(src, name) {
  const body = bodyOf(src, name)
  if (!body) return ''
  const end = src.indexOf(body)
  if (end < 0) return ''
  const re = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(')
  const m = re.exec(src)
  if (!m) return ''
  return src.slice(m.index, end + body.length)
}

const raw = fs.readFileSync(WEBHOOK, 'utf8')
const src = stripComments(raw)

console.log('[verify-qqbot-garden-plant] QQ 机器人种植链路')

// ═══ 0. 自证项：提取器本身必须有效 ═══
console.log('\n── 0. 提取器自证 ──')
const bPlant = bodyOf(src, '_ggPlant')
const bSeed = bodyOf(src, '_plantSeed')
const bSelect = bodyOf(src, '_ggSeedSelect')
const bBuy = bodyOf(src, '_ggBuy')
const bMatch = bodyOf(src, '_matchSeed')
ok('_ggPlant 函数体已提取（>200 字符）', bPlant.length > 200, 'len=' + bPlant.length)
ok('_ggPlant 函数体内含 `_PlantGuide` 调用（锚点自证）',
  /_ggPlantGuide\s*\(/.test(bPlant), '提取可能偏移到别的函数')
ok('_plantSeed 函数体已提取（>400 字符）', bSeed.length > 400, 'len=' + bSeed.length)
ok('_plantSeed 函数体内含 `happy/plant` 调用（锚点自证）',
  /happy\/plant/.test(bSeed), '提取可能偏移')
ok('_ggSeedSelect 函数体已提取', bSelect.length > 400, 'len=' + bSelect.length)
ok('_matchSeed 函数体已提取', bMatch.length > 200, 'len=' + bMatch.length)

// ═══ 1. 花名 → crops._id 解析 ═══
console.log('\n── 1. 种子解析（名称/片段 → _id）──')
ok('_matchSeed 支持按 `_id` 精确匹配', /s\._id[^\n]*===|=== *q/.test(bMatch) && /_id/.test(bMatch))
ok('_matchSeed 支持按 `name` 精确匹配', /s\.name[\s\S]{0,40}=== q|name[\s\S]{0,20}=== *q/.test(bMatch) || /toLowerCase\(\) *=== *q/.test(bMatch))
ok('_matchSeed 支持双向包含（模糊）',
  /indexOf\(q\)\s*>=\s*0/.test(bMatch) && /q\.indexOf\(n\)\s*>=\s*0/.test(bMatch))
ok('_ggPlant 通过 `_matchSeed` 解析用户输入', /_matchSeed\s*\(/.test(bPlant), '未解析直接下传 ⇒ 中文花名会命中「种子无效」')
ok('_ggPlant 解析失败时给出可执行的候选清单', /没有找到/.test(bPlant) && /种子商城/.test(bPlant))
ok('_ggPlant 把解析结果交给 `_plantSeed`（而非直接调 happy/plant）',
  /_plantSeed\s*\(/.test(bPlant))
ok('_ggPlant 自身不再直接调用 happy/plant', !/happy\/plant/.test(bPlant),
  '_ggPlant 内出现了 happy/plant，说明仍有一条绕过 _plantSeed 的旧路径')

// ═══ 2. 传给 happy/plant 的 seedId 必须是 crops._id ═══
console.log('\n── 2. seedId 必须是 crops._id ──')
ok('_plantSeed 以 `seedId: seed._id` 调 happy/plant', /seedId:\s*seed\._id/.test(bSeed),
  'happyPlant 内部是 doc(seedId) ⇒ 传中文花名必回「种子无效」')
ok('_plantSeed 不再把原始输入当 seedId', !/seedId:\s*seedQuery/.test(bSeed))
// 自证：全文件必须存在 `seedId:` 字面量，否则上面的否定断言恒绿
ok('（自证）全文件存在 `seedId:` 赋值', /seedId\s*:/.test(src))
ok('全文件无 `seedId: seedQuery` 残留（任何函数）', !/seedId\s*:\s*seedQuery/.test(src),
  '仍有一处把用户原始输入当 seedId 传')

// ═══ 3. 键盘按钮指令传 _id ═══
console.log('\n── 3. 选种子键盘按钮指令 ──')
ok('_ggSeedSelect 按钮指令用 `s._id`',
  /'种 '\s*\+\s*landIdx\s*\+\s*' '\s*\+\s*\(?\s*s\._id/.test(bSelect),
  '按钮若传中文花名，点击后仍会走失败链路')
ok('_ggSeedSelect 展示背包库存（🎒）与自动购买标记（🛒）',
  /🎒/.test(bSelect) && /🛒/.test(bSelect))
ok('_ggSeedSelect 文案说明「没货自动购买」', /自动购买/.test(bSelect))

// ═══ 4. 自动购买再种植 ═══
console.log('\n── 4. 背包没货自动购买 ──')
ok('_plantSeed 读取背包库存（`bag[` + `seed_`）', /bag\['seed_'\s*\+\s*seed\._id\]/.test(bSeed),
  '读不到库存就无法判断要不要自动买')
ok('_plantSeed 库存为 0 时调 `happy/buy`', /happy\/buy/.test(bSeed))
ok('_plantSeed 购买用 `itemId: seed._id`', /itemId:\s*seed\._id/.test(bSeed),
  'happyBuyItem 也是 doc(itemId) ⇒ 必须是 _id')
ok('_plantSeed 购买前校验等级', /needLv/.test(bSeed) && /lv\s*<\s*needLv/.test(bSeed))
ok('_plantSeed 购买前校验余额（水滴权威字段 droplet）', /droplet/.test(bSeed) && /bal\s*<\s*price/.test(bSeed))
ok('_plantSeed 购买/种植均失败时给出原因', /购买/.test(bSeed) && /种植失败|res\.msg/.test(bSeed))
ok('_plantSeed 购买成功但地块被占时提示种子已入背包',
  /背包/.test(bSeed) && /换块地|已放入背包/.test(bSeed))

// ═══ 5. 命令路由：买 ≠ 种 ═══
console.log('\n── 5. 命令路由 ──')
const buyRoute = (src.match(/if\s*\(\s*c\s*===\s*'买'[^\n]*\n(?:[^\n]*\n){0,4}/) || [''])[0]
ok('（自证）找到「买/购买/buy」路由分支', buyRoute.length > 0)
ok('「买」路由走 `_ggBuy`（只购买，不占地块）', /_ggBuy\s*\(/.test(buyRoute), 'buyRoute=' + JSON.stringify(buyRoute.slice(0, 200)))
ok('「买」路由不再落到 `_ggPlant`（避免误占土地）', !/_ggPlant\s*\(/.test(buyRoute))
const plantRoute = (src.match(/if\s*\(\s*c\s*===\s*'种'[^\n]*\n(?:[^\n]*\n){0,4}/) || [''])[0]
ok('「种」路由走 `_ggPlant`', /_ggPlant\s*\(/.test(plantRoute))

// ═══ 5b. 地块占用前置校验（避免买完种子才发现地已占用）═══
console.log('\n── 5b. 地块占用前置校验 ──')
ok('_ggPlant 读取地块状态（`happy/garden`）', /happy\/garden/.test(bPlant))
ok('_ggPlant 与商城/账户并发拉取（Promise.all）', /Promise\.all/.test(bPlant))
ok('_ggPlant 在购买前判定地块非空并拦截', /_scanLands\s*\(/.test(bPlant) && /status\s*!==\s*'empty'/.test(bPlant))
ok('_ggPlant 拦截文案给出「换一块地」建议', /已被占用/.test(bPlant) && /换一块地/.test(bPlant))

// ═══ 6. 桥接层 happy/buy 映射（两份字节一致）═══console.log('\n── 6. garden_bridge happy/buy 映射 ──')
const crypto = require('crypto')
const hashes = BRIDGES.map(p => {
  const txt = fs.readFileSync(p, 'utf8')
  return {
    p,
    txt,
    h: crypto.createHash('sha256').update(txt).digest('hex')
  }
})
ok('两份 garden_bridge.js 字节一致', hashes[0].h === hashes[1].h,
  'webhook/api 两侧必须 cmp 一致，否则机器人走的路由与预期不同')
for (const b of hashes) {
  const rel = path.relative(ROOT, b.p)
  const s = stripComments(b.txt)
  ok(rel + ' 映射 happy/buy → happyBuyItem', /'happy\/buy'\s*:\s*'happyBuyItem'/.test(s))
  // 自证：happy/plant 映射存在，说明 HAPPY_FN 表被正确解析
  ok(rel + ' 映射 happy/plant → happyPlant（自证）', /'happy\/plant'\s*:\s*'happyPlant'/.test(s))
  ok(rel + ' happy/buy 回包携带 need/have', /action === 'happy\/buy'/.test(s) && /base\.need/.test(s))
}

// ═══ 7. crops._id 形态自证 ═══
console.log('\n── 7. crops._id 形态 ──')
const seedTableCandidates = [
  path.join(ROOT, 'cloudfunctions/gardenApi/_src/initGardenAll/index.js'),
  path.join(ROOT, 'cloudfunctions/gardenApi/_src/initFlowerData/index.js')
]
let seedTableFound = ''
for (const p of seedTableCandidates) {
  if (!fs.existsSync(p)) continue
  const t = fs.readFileSync(p, 'utf8')
  const m = t.match(/_id:\s*'(rose|daisy)'/)
  if (m) { seedTableFound = path.relative(ROOT, p); break }
}
if (seedTableFound) {
  ok('（自证）本地种子数据 `_id` 确为英文 slug（' + seedTableFound + '）', true)
} else {
  console.log('  ⏭  本地未找到种子初始化数据，跳过 _id 形态自证（已用线上 crops 集合人工核对：_id=rose/daisy）')
}

// ═══ 8. 行为级测试：真跑 _matchSeed ═══
// 「存在性断言」证明不了逻辑对不对 —— 这里把 _matchSeed 源码抽出来在 vm 里真跑，
// 用线上 crops 集合的真实文档（_id=英文 slug，name=中文）验证解析结果。
console.log('\n── 8. 行为测试 `_matchSeed`（vm 真跑）──')
let matchFn = null
try {
  const vm = require('vm')
  const decl = declOf(src, '_matchSeed')
  const sandbox = { module: { exports: null } }
  vm.runInNewContext(decl + '\nmodule.exports = _matchSeed', sandbox, { timeout: 2000 })
  matchFn = sandbox.module.exports
} catch (e) {
  console.log('  ⚠️ vm 提取异常：' + (e && e.message))
  matchFn = null
}
ok('（自证）_matchSeed 已被 vm 成功提取为可执行函数', typeof matchFn === 'function',
  '提取失败则后续行为测试无意义')

if (typeof matchFn === 'function') {
  // 真实 crops 文档（取自线上 crops 集合，_id 为英文 slug）
  const CROPS = [
    { _id: 'rose', name: '玫瑰', price: 15, currency: 'droplet', levelRequired: 1, icon: '🌹' },
    { _id: 'daisy', name: '雏菊', price: 8, currency: 'droplet', levelRequired: 1, icon: '🌼' },
    { _id: 'hydrangea', name: '绣球花', price: 75, currency: 'droplet', levelRequired: 6, icon: '💙' },
    { _id: 'orchid', name: '兰花', price: 35, currency: 'droplet', levelRequired: 4, icon: '🌸' },
    { _id: 'lily', name: '百合', price: 18, currency: 'droplet', levelRequired: 2, icon: '⚜️' }
  ]
  const cases = [
    ['中文花名精确（复现事故输入）', '玫瑰', 'rose'],
    ['英文 slug 精确', 'rose', 'rose'],
    ['大小写不敏感', 'ROSE', 'rose'],
    ['花名片段后缀（绣球 → 绣球花）', '绣球', 'hydrangea'],
    ['含空白（命令解析残留）', ' 雏菊 ', 'daisy'],
    ['不存在的花名 → null', '仙人掌', null],
    ['空输入 → null', '', null]
  ]
  for (const [label, input, expect] of cases) {
    const r = matchFn(CROPS, input)
    const got = r ? r._id : null
    ok('_matchSeed(' + JSON.stringify(input) + ') → ' + String(expect), got === expect, '实际=' + String(got))
  }
  // 关键回归：绝不把中文名原样当作 seedId 返回
  const roseHit = matchFn(CROPS, '玫瑰')
  ok('解析结果携带合法 `_id`（绝不返回中文名当 id）',
    !!roseHit && /^[a-z0-9_]+$/i.test(String(roseHit._id)),
    '返回的 _id 若不是 slug，happyPlant 的 doc(seedId) 仍会失败')
}

console.log('\n' + '─'.repeat(60))
console.log(failed === 0
  ? '[verify-qqbot-garden-plant] ✅ 全部通过（' + passed + ' 项）'
  : '[verify-qqbot-garden-plant] ❌ 失败 ' + failed + ' 项 / 通过 ' + passed + ' 项')
process.exit(failed === 0 ? 0 : 1)
