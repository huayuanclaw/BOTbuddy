#!/usr/bin/env node
/**
 * 群工具「功能项」卡片守卫
 * ─────────────────────────────────────────────────────────────
 * 锁死主人 2026-11-17 三轮反馈的两个点：
 *   1. 点分类页里的功能按钮后，**下面必须有按钮**（不能只有一段说明就断掉）；
 *      典型：图1「🤖 机器人养成」只回文字 → 图2 带 投喂/安抚/玩耍/返回。
 *   2. 功能说明要按小程序 category 的详情（desc / detail / highlights）升级，
 *      且文案不出现接口编号、英文字段、`pet/status` 这类技术串。
 *
 * 断言分组：
 *   A 真源完整性：41 个功能口令都能产出键盘（≥2 钮 / ≤5 行 / ≤15 钮 / 末行含返回+主菜单）
 *   B 无死钮：动作按钮的 data 必须能命中命令库或组工具 spec（真实可执行）
 *   C 详情卡：有小程序 detail 的项产出「要点」卡，且正文已人话化
 *   D 命令库落盘：commandDefs 覆盖后，有定义的项全部带键盘；原生键盘不被覆盖
 *   E 网关接线：qqGateway 的 ③b / ③c 兜底分支存在且按来源收敛
 *   F 变异翻红：拆掉关键实现后断言必须变红
 */
'use strict'

const path = require('path')
const fs = require('fs')
const ROOT = path.resolve(__dirname, '..')

const IC = require(path.join(ROOT, 'server/src/data/groupItemCards.js'))
const G = require(path.join(ROOT, 'server/src/data/groupMenuCategories.js'))
const S = require(path.join(ROOT, 'server/src/data/groupToolSpecs.js'))
const { COMMAND_DEFS } = require(path.join(ROOT, 'server/src/data/commandDefs.js'))

let pass = 0
const fails = []
function ok(name, cond, extra) {
  if (cond) { pass++; return true }
  fails.push(name + (extra ? ' → ' + extra : ''))
  return false
}

// ── 可达口令集合（动作按钮必须落在这里，否则就是点了没反应的死钮）──
const reachable = new Set()
for (const d of COMMAND_DEFS) {
  reachable.add(d.n)
  for (const a of (d.a || [])) reachable.add(a)
}
for (const s of S.SPECS) for (const c of (s.cmd || [])) reachable.add(c)

function rowsOf(kb) { return (kb && kb.content && kb.content.rows) || [] }
function labelsOf(kb) {
  const out = []
  for (const r of rowsOf(kb)) for (const b of (r.buttons || [])) out.push((b.render_data && b.render_data.label) || '')
  return out
}
function countOf(kb) { return labelsOf(kb).length }

const ITEMS = []
for (const cat of G.CATEGORIES) for (const it of cat.items) ITEMS.push({ cat, it })

// ── A. 每项都能产出键盘 ────────────────────────────────────
ok('A0 功能项总数 = 41', ITEMS.length === 41, String(ITEMS.length))
for (const { cat, it } of ITEMS) {
  const kb = IC.buildKeyboard(it.data)
  const rows = rowsOf(kb)
  const labels = labelsOf(kb)
  ok('A1 ' + it.label + ' 有键盘', !!kb && rows.length > 0)
  ok('A2 ' + it.label + ' 按钮数 ≥2', labels.length >= 2, String(labels.length))
  ok('A3 ' + it.label + ' 行数 ≤5', rows.length <= 5, String(rows.length))
  ok('A4 ' + it.label + ' 按钮数 ≤15', labels.length <= 15, String(labels.length))
  ok('A5 ' + it.label + ' 末行含返回', labels.some(l => /返回/.test(l)), labels.join('|'))
  ok('A6 ' + it.label + ' 末行含主菜单', labels.some(l => /主菜单/.test(l)))
  const back = rows[rows.length - 1].buttons.find(b => /返回/.test((b.render_data || {}).label || ''))
  // 「标签」这类口令在多个分类里都存在（群务管理 / 数据标签），
  // 返回只要指向**包含该口令的任一分类**即算正确。
  const catsOfCmd = G.CATEGORIES.filter(c => c.items.some(x => x.data === it.data)).map(c => c.cmd)
  ok('A7 ' + it.label + ' 返回指向本分类', !!back && catsOfCmd.indexOf(back.action.data) >= 0,
    back ? back.action.data + ' ∉ ' + JSON.stringify(catsOfCmd) : 'missing')
}

// ── B. 动作按钮全部可达（无死钮）────────────────────────────
// 可达 = 组工具 spec 里有该口令，或命令库能命中（含带参：'真心话 历史' 命中
// 命令库「真心话」并把 历史 当 arg）。两者都不沾 = 点了没反应的死钮。
const { matchCommand } = require(path.join(ROOT, 'server/src/replyCatalog.js'))
function reachableCmd(v) {
  const bare = String(v == null ? '' : v).trim()
  if (!bare) return false
  if (reachable.has(bare)) return true
  try { return !!matchCommand(bare) } catch (e) { return false }
}
for (const { it } of ITEMS) {
  for (const a of (IC.ITEM_ACTIONS[it.data] || [])) {
    ok('B1 ' + it.data + ' 动作「' + a[0] + '」可达', reachableCmd(a[1]), JSON.stringify(a[1]))
  }
}
// 明确不造死钮的项：老模板 #公告# / #群发# / 禁言 保留在分类页，但不挂成动作
ok('B2 群公告 不含 #公告# 动作', !(IC.ITEM_ACTIONS['群公告'] || []).some(a => String(a[1]).trim() === '#公告#'))
ok('B3 未实现的打赏无动作', (IC.ITEM_ACTIONS['打赏'] || []).length === 0)
ok('B4 未实现的求签无动作', (IC.ITEM_ACTIONS['求签'] || []).length === 0)

// ── C. 详情卡（小程序 category 的 detail + highlights）──────
const petCard = IC.buildCard('宠物')
ok('C1 宠物有详情卡', !!petCard)
ok('C2 宠物卡含要点', !!petCard && petCard.r.indexOf('**要点**') >= 0)
ok('C3 宠物卡含投喂/安抚/玩耍三钮', !!petCard &&
  ['🍖 投喂', '🤗 安抚', '🎾 玩耍'].every(l => labelsOf(petCard.k).indexOf(l) >= 0))
ok('C4 宠物卡不含接口串', !!petCard && !/[a-z]+\/[a-z_]+/i.test(petCard.r.replace(/`[^`]*[\u4e00-\u9fa5][^`]*`/g, '')))
ok('C5 卡片正文无「小程序」措辞', ITEMS.every(({ it }) => {
  const c = IC.buildCard(it.data)
  return !c || c.r.indexOf('小程序') < 0
}))
ok('C6 卡片正文无英文字段', ITEMS.every(({ it }) => {
  const c = IC.buildCard(it.data)
  return !c || !/`[a-z]+\/[a-z_]+`/.test(c.r)
}))
// 有 catalog 详情的项必须产出详情卡（否则说明对齐断了）
const withDetail = ITEMS.filter(({ it }) => IC.buildCard(it.data))
ok('C7 详情卡覆盖 ≥20 项', withDetail.length >= 20, String(withDetail.length))

// 兜底卡：没有实现的口令也要有出口
for (const c of ['打赏', '求签', '花语占卜']) {
  const fb = IC.buildFallbackCard(c)
  ok('C8 ' + c + ' 有未接入兜底卡', !!fb && fb.r.indexOf('暂未接入') >= 0)
  ok('C9 ' + c + ' 兜底卡仍带返回', !!fb && labelsOf(fb.k).some(l => /返回/.test(l)))
}

// ── D. commandDefs 覆盖结果 ────────────────────────────────
// 与实现同口径：只按同名命令覆盖，不按别名反查（别名跨模块复用，
// 反查会把花园助手 / 同城助手的卡片键盘改坏）。
const defOf = (c) => COMMAND_DEFS.find(x => x.n === c)
let covered = 0
const noKb = []
for (const { it } of ITEMS) {
  const d = defOf(it.data)
  if (!d) continue
  covered++
  if (!countOf(d.k)) noKb.push(it.data)
}
ok('D1 有定义的项全部带键盘', noKb.length === 0, JSON.stringify(noKb))
ok('D2 覆盖项数 ≥25', covered >= 25, String(covered))
// 原生键盘不被覆盖（真心话 4 钮 / 幸运花 9 钮 / 互助 4 钮）——
// 这三条原地保留自己的键盘，不被功能卡键盘替换。
for (const [n, min] of [['真心话', 4], ['幸运花', 9]]) {
  const d = defOf(n)
  ok('D3 ' + n + ' 原生键盘保留 ≥' + min, !!d && countOf(d.k) >= min, d ? String(countOf(d.k)) : 'no-def')
}
// 别名词条不被误伤：给「运势」挂键盘不能改到别的模块的「占卜」(plant_care)
const zhanbu = COMMAND_DEFS.find(x => x.n === '占卜')
ok('D3b 「占卜」键盘未被运势覆盖', !!zhanbu &&
  !((zhanbu.k && zhanbu.k.content.rows) || []).some(r => (r.buttons || []).some(b =>
    ['🍖 投喂', '🎴 抽一次'].indexOf((b.render_data || {}).label) >= 0)))
// 静态说明被升级成详情卡（无动态实现的项）
const petDef = defOf('宠物')
ok('D4 宠物静态说明升级为详情卡', !!petDef && petDef.r.indexOf('**要点**') >= 0)
// 有群工具动态实现的项正文不动（真数据优先）
const checkinDef = defOf('群签到')
ok('D5 群签到正文未被静态卡覆盖', !!checkinDef && checkinDef.r.indexOf('**要点**') < 0)

// ── E. 网关接线 ────────────────────────────────────────────
const gw = fs.readFileSync(path.join(ROOT, 'server/src/qqGateway.js'), 'utf8')
ok('E1 网关有功能键盘兜底 ③b', gw.indexOf('groupItemKeyboardForBot') >= 0)
ok('E2 网关有未接入兜底卡 ③c', gw.indexOf('groupItemCardForBot') >= 0)
ok('E3 ③c 在 ③b 之前', gw.indexOf('groupItemCardForBot') < gw.indexOf('groupItemKeyboardForBot'))
ok('E4 ③b 按来源收敛', gw.indexOf("replySource.indexOf('grouptool:') === 0") > 0)
const rc = require(path.join(ROOT, 'server/src/replyCatalog.js'))
ok('E5 replyCatalog 导出 groupItemKeyboardForBot', typeof rc.groupItemKeyboardForBot === 'function')
ok('E6 replyCatalog 导出 groupItemCardForBot', typeof rc.groupItemCardForBot === 'function')

// ── F. 变异翻红 ────────────────────────────────────────────
function mutateReplace(obj, file, from, to, name) {
  const abs = path.join(ROOT, file)
  const src = fs.readFileSync(abs, 'utf8')
  if (src.indexOf(from) < 0) { fails.push('F 变异锚点缺失：' + name); return }
  fs.writeFileSync(abs, src.replace(from, to))
  delete require.cache[require.resolve(abs)]
  let red = false
  try {
    const m = require(abs)
    const kb = m.buildKeyboard('宠物')
    red = !kb || labelsOf(kb).some(l => /主菜单/.test(l)) === false
  } catch (e) { red = true }
  fs.writeFileSync(abs, src)
  delete require.cache[require.resolve(abs)]
  ok('F1 变异翻红：' + name, red)
}
mutateReplace(IC, 'server/src/data/groupItemCards.js',
  "      officialButton('🏠 主菜单', '帮助', 'gi_' + it.cmd + '_home'),",
  "      // mutated", '去掉主菜单钮')

// 变异：命令库不再补键盘 → D1 应翻红
;(function () {
  const abs = path.join(ROOT, 'server/src/data/commandDefs.js')
  const src = fs.readFileSync(abs, 'utf8')
  const anchor = '        if (kb) def.k = kb'
  if (src.indexOf(anchor) < 0) { fails.push('F 变异锚点缺失：命令库补键盘'); return }
  fs.writeFileSync(abs, src.replace(anchor, '        if (false && kb) def.k = kb'))
  delete require.cache[require.resolve(abs)]
  let red = false
  try {
    const m = require(abs)
    const d = m.COMMAND_DEFS.find(x => x.n === '宠物')
    red = !d || !((d.k && d.k.content && d.k.content.rows) || []).length
  } catch (e) { red = true }
  fs.writeFileSync(abs, src)
  delete require.cache[require.resolve(abs)]
  ok('F2 变异翻红：命令库不补键盘', red)
})()

// ── 结果 ──────────────────────────────────────────────────
console.log('[verify-group-item-cards] pass=' + pass + ' fail=' + fails.length)
if (fails.length) {
  for (const f of fails.slice(0, 40)) console.log('  ✗ ' + f)
  process.exit(1)
}
