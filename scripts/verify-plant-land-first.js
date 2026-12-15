#!/usr/bin/env node
'use strict'
// 守卫：输入「种植」必须先出「选择地块」，再选花卉，最后本机真播种。
//
// 实测现象（2026-11-07 用户截图）：发送「菜单 种植」，云端正确回复是
//   「🌱 种植 — 选择地块」+ 6 块地按钮；桌面端却直接跳到
//   「🌱 为第1块地挑选种子」，等于偷偷替用户定死第 1 块地。
// 根因：server/src/gardenPlant.js 的 parse 把入口命令直接解析成
//   {kind:'select', land:1, page:1}，漏掉云端 _ggPlantGuide 的选地步骤。
// 修法：入口统一 kind:'land' → buildLandSelection()（逐字对齐云端
//   titles.plant / tips.plant / _buildLandKeyboard('plant')），
//   点地块才进选花卉，点花卉才真播种。
//
// 跑法：cd E:/Desktop/BOTbuddy && node scripts/verify-plant-land-first.js

const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const R = p => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')
const gp = require('../server/src/gardenPlant')
const local = require('../server/src/localRuntime')

let pass = 0, fail = 0
const fails = []
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else {
    fail++; fails.push(name)
    console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra).slice(0, 340)))
  }
}
function section(s) { console.log('\n=== ' + s + ' ===') }

// 剔注释状态机：跳过字符串字面量 + 正则字面量（正则里的反引号 / 双引号
// 会让「只认字符串」的状态机从那一行起卡死，否定断言拿注释自命中）。
// 复用 scripts/verify-news-push.js 已验证的写法：先判行/块注释，
// 再用「out 末尾有效字符」判定 / 是不是正则起始，并跳字符类与转义。
function stripJsComments(src) {
  let out = '', i = 0, state = 'code', quote = '', inClass = false
  const likelyRegex = function () {
    let j = out.length - 1
    while (j >= 0 && /\s/.test(out[j])) j--
    const p = j >= 0 ? out[j] : ''
    if (p === '') return true
    if ('=([{,:;!?&|+-*%~^<>'.indexOf(p) >= 0) return true
    return /(?:return|typeof|case|delete|void|throw|in|of|new)\s$/.test(out.slice(Math.max(0, out.length - 14)))
  }
  while (i < src.length) {
    const c = src[i], n = src[i + 1]
    if (state === 'code') {
      if (c === '/' && n === '/') { state = 'line'; i += 2; continue }
      if (c === '/' && n === '*') { state = 'block'; i += 2; continue }
      if (c === "'" || c === '"' || c === '`') { state = 'string'; quote = c; out += c; i++; continue }
      if (c === '/' && likelyRegex()) { state = 'regex'; inClass = false; out += c; i++; continue }
      out += c; i++; continue
    }
    if (state === 'string') {
      out += c
      if (c === '\\') { out += (n || ''); i += 2; continue }
      if (c === quote) { state = 'code'; quote = '' }
      i++; continue
    }
    if (state === 'regex') {
      out += c
      if (c === '\\') { out += (n || ''); i += 2; continue }
      if (c === '[') { inClass = true; i++; continue }
      if (c === ']') { inClass = false; i++; continue }
      if (c === '/' && !inClass) {
        let k = i + 1
        while (k < src.length && /[a-z]/i.test(src[k])) { out += src[k]; k++ }
        state = 'code'; i = k; continue
      }
      i++; continue
    }
    if (state === 'line' && c === '\n') { state = 'code'; out += '\n'; i++; continue }
    if (state === 'block' && c === '*' && n === '/') { state = 'code'; i += 2; continue }
    i++
  }
  return out
}

const P = {
  plant: 'server/src/gardenPlant.js',
  gateway: 'server/src/qqGateway.js',
  menu: 'server/src/data/menuCatalog.js',
  cloud: 'cloudfunctions/qq-bot-webhook/index.js',
}
const raw = {}, code = {}
for (const k of Object.keys(P)) {
  raw[k] = R(P[k])
  code[k] = stripJsComments(raw[k])
}

// ── 云端真值提取：真求值 titles / tips，不靠正则猜字符串 ──
function extractObject(src, decl) {
  const a = src.indexOf(decl)
  if (a < 0) return null
  const open = src.indexOf('{', a)
  if (open < 0) return null
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(a, i + 1) }
  }
  return null
}
const cloudSeg = (() => {
  const a = raw.cloud.indexOf('function _ggLandSelect(mode, ctx)')
  const b = raw.cloud.indexOf('async function _ggLandSelectAsync', a)
  return a >= 0 && b > a ? raw.cloud.slice(a, b) : ''
})()
const titlesSrc = extractObject(cloudSeg, 'const titles =')
const tipsSrc = extractObject(cloudSeg, 'const tips =')
let CLOUD = null
if (titlesSrc && tipsSrc) {
  try { CLOUD = new Function(titlesSrc + '\n' + tipsSrc + '\nreturn { titles, tips }')() }
  catch (_) { CLOUD = null }
}

function rowsOf(r) { return (r && r.keyboard && r.keyboard.content && r.keyboard.content.rows) || [] }
function buttonsOf(r) { return rowsOf(r).reduce((a, row) => a.concat(row.buttons || []), []) }
const LAND_BTNS = r => buttonsOf(r).filter(b => /^gp_land_[0-9]+$/.test(b.id))
const THROW_DB = { collection() { throw new Error('选地块入口不该读库') } }

// 判据集中一处：原版必须 true，任何变异必须 false。
async function judge(mod) {
  try {
    const q = mod.parse('菜单 种植')
    if (!q || q.kind !== 'land') return false
    const r = mod.buildLandSelection()
    const rows = rowsOf(r), btns = buttonsOf(r), lands = LAND_BTNS(r)
    if (r.content.indexOf('## ' + mod.LAND_TITLE) !== 0) return false
    if (r.content.indexOf('操作步骤：选择地块 → 选择花卉 → 自动种植') < 0) return false
    if (r.content.indexOf('👇 请选择要操作的地块') < 0) return false
    if (rows.length !== 3 || btns.length !== 7 || lands.length !== 6) return false
    if (![1, 2, 3, 4, 5, 6].every(n => lands.some(b => b.action.data === '选花 ' + n + ' 1'))) return false
    if (!btns.some(b => b.id === 'gp_land_back' && b.action.data === '花园游戏')) return false
    if (!lands.every(b => {
      const p = mod.parse(b.action.data)
      return !!p && p.kind === 'select' && p.page === 1 && p.land === Number(b.id.slice(8))
    })) return false
    const r1 = await mod.resolve(THROW_DB, '菜单 种植')
    if (!r1 || r1.source !== 'garden_plant:land_select') return false
    const r2 = await mod.resolve(THROW_DB, '种植')
    if (!r2 || r2.source !== 'garden_plant:land_select') return false
    return true
  } catch (_) { return false }
}

function compilePlant(src) {
  const m = { exports: {} }
  const fakeRequire = p => {
    if (p === './data/seedCatalog') return { loadSeeds: async () => ({ seeds: [], source: 'local_catalog' }) }
    if (p === './localRuntime') return { opPlant: async () => ({ ok: true, text: '已在第 1 块地播下' }) }
    throw new Error('unexpected require ' + p)
  }
  new Function('module', 'exports', 'require', src)(m, m.exports, fakeRequire)
  return m.exports
}
function variant(src, from, to) {
  if (src.indexOf(from) < 0) return src
  return src.replace(from, to)
}

// ══════════════════ A. 守卫自身 + 云端契约 ══════════════════
;(async () => {
  section('A. 守卫自身不骗人 + 逐字对齐云端 _ggPlantGuide')
  ok('A0 4 份源码都读到、剔注释保留率 ≥60%',
    Object.keys(P).length === 4 && Object.keys(P).every(k => code[k].length >= raw[k].length * 0.6),
    Object.keys(P).map(k => k + ':' + (code[k].length / raw[k].length).toFixed(2)))
  ok('A0b 剔注释状态机自证：字符串里的 // 与正则里的反引号都不会卡死',
    (() => {
      const s = "const u = 'https://a.com' // 真注释\nconst re = /`|\\x22/g // 真注释2\nlet x = 1\n"
      const c = stripJsComments(s)
      return c.indexOf('https://a.com') > 0 && c.indexOf('真注释') < 0 && c.indexOf('let x = 1') > 0
    })())
  ok('A1 云端 titles/tips 对象真求值成功（不是正则猜）',
    !!CLOUD && CLOUD.titles && CLOUD.tips && !!CLOUD.titles.plant && !!CLOUD.tips.plant,
    CLOUD && { title: CLOUD.titles.plant, tipLen: CLOUD.tips.plant.length })
  ok('A2 桌面端 LAND_TITLE 与云端 titles.plant 逐字一致',
    !!CLOUD && gp.LAND_TITLE === CLOUD.titles.plant, { local: gp.LAND_TITLE, cloud: CLOUD && CLOUD.titles.plant })
  ok('A3 桌面端 LAND_TIP 与云端 tips.plant 逐字一致（含三行换行）',
    !!CLOUD && gp.LAND_TIP === CLOUD.tips.plant, { local: gp.LAND_TIP, cloud: CLOUD && CLOUD.tips.plant })
  ok('A4 云端入口路由：「菜单 种植」/「种 无参数」都走 _ggPlantGuide',
    /if \(m === '种植' \|\| m === 'plant' \|\| m === '种'\) return _ggPlantGuide\(ctx\)/.test(raw.cloud) &&
    /if \(\(arg \|\| ''\)\.trim\(\) === ''\) return _ggPlantGuide\(ctx\)/.test(raw.cloud))
  ok('A5 云端 _ggPlantGuide 本体就是 _ggLandSelect(\'plant\')',
    /function _ggPlantGuide\(ctx\) \{ return _ggLandSelect\('plant', ctx\) \}/.test(raw.cloud))
  ok('A6 云端 _buildLandKeyboard(plant) 显示 6 块地、label 不带状态 emoji',
    /const freeOnly = \(mode === 'plant'\)/.test(raw.cloud) &&
    /if \(mode !== 'plant' && land && land\.status !== 'empty'\) label \+= _landEmoji\(land\)/.test(raw.cloud) &&
    /rows\.push\(\{ buttons: \[_kbBtn\('⬅️ 返回花园', '花园游戏'\)\] \}\)/.test(raw.cloud))
  ok('A7 主菜单「🌱 种植」按钮 data 仍是「菜单 种植」（入口不换）',
    /\{ label: '🌱 种植', data: '菜单 种植' \}/.test(code.menu))
  ok('A8 网关带 keyboard 走 sendRichMessage + msgType:markdown（## 标题真渲染成卡片）',
    /\(officialKeyboard \|\| markdownReply\)\s*\?\s*qq\.sendRichMessage\(\{/.test(code.gateway) &&
    /msgType: 'markdown', msgId/.test(code.gateway) &&
    /officialKeyboard\s*=\s*keyboardLib\.toOfficial\(plant\.keyboard\)/.test(code.gateway))
  ok('A9 judge(原版) 必须为真（判据自证，避免空数组 every 假绿）',
    await judge(gp) === true)

  // ══════════════════ B. 所有入口都先出选地块 ══════════════════
  section('B. 入口真跑：11 个写法一律先选地块，绝不跳到第 1 块地')
  const ENTRIES = ['菜单 种植', '菜单 种', '菜单 plant', '/菜单 种植', '选地 种植',
    '种植', '种', '播种', '种花', 'plant', '选花']
  for (const input of ENTRIES) {
    const r = await gp.resolve(THROW_DB, input)
    const rows = rowsOf(r), lands = LAND_BTNS(r)
    ok('B ' + JSON.stringify(input) + ' → 选地块卡片（6 块地 / 3 行 / 不读库）',
      !!r && r.source === 'garden_plant:land_select' &&
      r.content.indexOf('## ' + gp.LAND_TITLE) === 0 &&
      r.content.indexOf(gp.LAND_TIP) > 0 && r.content.indexOf(gp.LAND_PROMPT) > 0 &&
      r.content.indexOf('为第') < 0 && r.content.indexOf('挑选种子') < 0 &&
      rows.length === 3 && lands.length === 6 &&
      rows[2].buttons.length === 1 && rows[2].buttons[0].action.data === '花园游戏',
      r && { source: r.source, head: r.content.split('\n')[0], rows: rows.length })
  }
  ok('B12 键盘硬限制：总行数 ≤5、每行 ≤5、按钮 id 唯一、官方字段齐全',
    (() => {
      const r = gp.buildLandSelection(), rows = rowsOf(r), btns = buttonsOf(r)
      const ids = btns.map(b => b.id)
      return rows.length <= gp.MAX_ROWS && rows.every(x => x.buttons.length <= 5) &&
        new Set(ids).size === ids.length && btns.every(b =>
          b.id && b.render_data && b.render_data.label &&
          b.action && b.action.type === 2 && b.action.permission &&
          b.action.data && b.action.enter === true)
    })())
  ok('B13 地块按钮 label 逐字「第N块地」，与云端 plant 模式一致',
    LAND_BTNS(gp.buildLandSelection()).map(b => b.render_data.label).join('|') ===
      '第1块地|第2块地|第3块地|第4块地|第5块地|第6块地')

  // ══════════════════ C. 三步闭环真跑 ══════════════════
  section('C. 选地块 → 选花卉 → 本机真播种（全链路闭环）')
  const step1 = await gp.resolve(null, '菜单 种植')
  const land3 = LAND_BTNS(step1).find(b => b.action.data === '选花 3 1')
  ok('C1 第 3 块地按钮存在且 data 指向选花页', !!land3 && gp.parse(land3.action.data).land === 3)
  const step2 = await gp.resolve(null, land3.action.data)
  ok('C2 点第 3 块地 → 「为第3块地挑选种子」，不是第 1 块地',
    step2.source === 'garden_plant:local_catalog' &&
    step2.content.indexOf('🌱 为第3块地挑选种子') === 0 &&
    step2.content.indexOf('为第1块地') < 0,
    step2.content.split('\n')[0])
  const flower = buttonsOf(step2).find(b => b.id.indexOf('gp_seed_') === 0)
  ok('C3 选花卉页有真实种子按钮，data 是「选花种 3 <花名>」',
    !!flower && /^选花种 3 /.test(flower.action.data) &&
    gp.parse(flower.action.data).kind === 'picked' && gp.parse(flower.action.data).land === 3,
    flower && flower.action.data)
  const ctx = { botAppId: 'LAND_GUARD', openid: 'U_LAND_FIRST', groupOpenid: '' }
  const step3 = await gp.resolve(null, flower.action.data, ctx)
  ok('C4 点花卉真播种：第 3 块地扣费写入本机状态，不假绿',
    step3.content.indexOf('已在第 3 块地播下') > 0 &&
    step3.content.indexOf('尚未接入') < 0 && step3.content.indexOf('小程序') < 0,
    step3.content.split('\n')[0])
  const st = await local.loadState(null, ctx)
  ok('C5 本机 plots[2] 真的有种子（不是只回一句成功文案）',
    !!st.plots[2].seed && st.plots[2].stage >= 1, { seed: st.plots[2].seed, stage: st.plots[2].stage })
  const again = await gp.resolve(null, flower.action.data, ctx)
  ok('C6 同一块地重复播种如实拒绝', again.content.indexOf('未能播种') > 0 && again.content.indexOf('已经种了') > 0)
  const back = buttonsOf(step2).find(b => b.id === 'gp_land')
  ok('C7 选花卉页「换地块」data = 菜单 种植 → 回到选地块',
    !!back && back.action.data === '菜单 种植' && gp.parse(back.action.data).kind === 'land')
  ok('C8 「返回花园」data = 花园游戏 不被种植链抢（交回原链路）',
    gp.parse('花园游戏') === null && (await gp.resolve(null, '花园游戏')) === null)
  ok('C9 云端选地按钮「种 4」兼容：进第 4 块地选花页',
    gp.parse('种 4').land === 4 &&
    (await gp.resolve(null, '种 4')).content.indexOf('🌱 为第4块地挑选种子') === 0)
  ok('C10 带花名的老写法「种 玫瑰 3」仍交回原链路，不被抢', gp.parse('种 玫瑰 3') === null)

  // ══════════════════ D. 变异测试（必须翻红） ══════════════════
  section('D. 变异测试：8 组改回旧写法 / 删关键分支，判据必须翻红')
  const variants = [
    ['D1 把「菜单 种植」改回直接选第1块地',
      "if (m === '种植' || m === '种' || m === 'plant') return { kind: 'land' }",
      "if (m === '种植' || m === '种' || m === 'plant') return { kind: 'select', land: 1, page: 1 }"],
    ['D2 把「种植」无参数改回直接选第1块地',
      "if (h === '种植' || h === 'plant' || h === '播种' || h === '种花' || h === '种') {\n      return { kind: 'land' }",
      "if (h === '种植' || h === 'plant' || h === '播种' || h === '种花' || h === '种') {\n      return { kind: 'select', land: 1, page: 1 }"],
    ['D3 去掉 Markdown 标题 ##（截图卡片标题没了）',
      "content: ['## ' + LAND_TITLE, '', LAND_TIP, '', LAND_PROMPT].join('\\n')",
      "content: [LAND_TITLE, '', LAND_TIP, '', LAND_PROMPT].join('\\n')"],
    ['D4 抹掉「选择地块 → 选择花卉」操作步骤',
      "'操作步骤：选择地块 → 选择花卉 → 自动种植\\n' +",
      "'操作步骤：直接种花\\n' +"],
    ['D5 6 个地块按钮 data 全写死第 1 块地',
      "cur.push(btn('gp_land_' + i, '第' + i + '块地', '选花 ' + i + ' 1'))",
      "cur.push(btn('gp_land_' + i, '第' + i + '块地', '选花 1 1'))"],
    ['D6 删掉「返回花园」行',
      "rows.push({ buttons: [btn('gp_land_back', '⬅️ 返回花园', '花园游戏')] })",
      ""],
    ['D7 撤掉 resolve 的 land 分支（入口又去读种子目录）',
      "if (q.kind === 'land') {\n    return Object.assign(buildLandSelection(), { source: 'garden_plant:land_select' })\n  }",
      ""],
    ['D8 只给 5 块地',
      'const MAX_LAND = 6', 'const MAX_LAND = 5'],
  ]
  for (const [name, from, to] of variants) {
    const v = variant(raw.plant, from, to)
    ok(name + '：变异源确实替换成功', v !== raw.plant, { found: raw.plant.indexOf(from) })
    ok(name + '：judge 翻红', await judge(compilePlant(v)) === false)
  }

  section('结果')
  console.log('通过 ' + pass + ' / ' + (pass + fail) + '，失败 ' + fail)
  if (fail) { console.log('失败项：\n - ' + fails.join('\n - ')); process.exitCode = 1 }
})().catch(e => { console.error('守卫异常：', e); process.exitCode = 1 })
