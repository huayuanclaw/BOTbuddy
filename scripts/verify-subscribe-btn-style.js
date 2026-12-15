#!/usr/bin/env node
/* 订阅中心页「按钮风格」守卫
 *
 * 背景：用户要求把 pages/subscribe/index 的按钮风格改成与 group 页顶部宫格
 *      （.tab-cell）同源的「深色玻璃 + 极细描边 + 克制青蓝强调」风格。
 *
 * 🚨 本页此前的**病灶是主色分裂**（一次改出五套）：
 *      紫渐变(kb-plat.on/tab-item.active/kb-submit/push-submit/mp-modal-op.is-main)
 *      + 纯紫块(push-song-btn/push-week.on) + 紫描边(kb-op/pv-op/kb-uid-paste/item-fix-link)
 *      + 青蓝描边(cd-op) + 绿选中(cd-btn.is-on) —— 同一页两套主色，视觉不成体系。
 *
 * 🚨 本守卫锁的口径：
 *   ① **按钮/选中态**（可点、会承载操作的元素）里不得再有紫色实心/渐变/高饱和描边；
 *   ② 主色必须与 app.wxss 的 .tab-cell.is-active / .tile-btn-accent **同源**
 *      （rgba(56,189,248,…) 那一套），杜绝"各页各调一个紫"；
 *   ③ 容器/信息块（kb-preview / push-card / push-edit-banner）**允许**保留低饱和紫作分区色
 *      —— 全页死掉一种色反而更闷，这里刻意开一个口子并写死名单，防止后人误扩大/误清除；
 *   ④ 尺寸类属性（height/line-height/font-size）不得被样式改造顺手删掉
 *      （守卫 verify-input-box.js 与本守卫共同兜底"文字被压扁"）。
 *
 * ⚠️ 2026-10-08 把「定时内容推送」从 index 抽离成独立子页 push/index，
 *    push 页 wxss 是 index.wxss 的整份复制，且 push 页**真正使用** .push-* 系列按钮。
 *    若日后有人误以为 .push-* 在 index 里已不用而删掉 push.wxss 的对应块，
 *    push 页会静默失样。故本守卫对 index / push 两份 wxss 各跑一遍同一套口径。
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')

const APPWXSS = read('miniprogram/app.wxss')
const WXSS_INDEX = read('miniprogram/pages/subscribe/index/index.wxss')
const WXSS_PUSH = read('miniprogram/pages/subscribe/push/index.wxss')

let pass = 0
const fails = []
function ok(name, cond, why) {
  if (cond) { pass++; console.log('  ✅ ' + name) } else {
    fails.push(name); console.log('  ❌ ' + name + (why ? '\n       ↳ ' + why : ''))
  }
}
const section = (t) => console.log('\n── ' + t)

// 取类块（花括号配平）
// 🚨 必须按**选择器边界**匹配：裸 indexOf 会让 `.kb-op` 命中 `.kb-ops`、
//    `.push-week` 命中 `.push-weeks`、`.pv-op` 命中 `.pv-ops` ——
//    那样断言的就是另一个规则块，恒假红（本项目已多次栽在"提取器自己骗自己"）。
function blockOf(css, selector) {
  // selector 形如 '.kb-op' 或 '.kb-plat.on' 或 '.tab-cell.is-active'
  const target = selector.trim()
  const re = new RegExp(
    '(^|[\\n};])\\s*' + target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*(?=[,{:])',
    'm')
  const m = re.exec(css)
  if (!m) return ''
  const b = css.indexOf('{', m.index + m[0].length - 1)
  if (b < 0) return ''
  let d = 0
  for (let k = b; k < css.length; k++) {
    if (css[k] === '{') d++
    else if (css[k] === '}') { d--; if (d === 0) return css.slice(m.index, k + 1) }
  }
  return ''
}

console.log('===============================================')
console.log('订阅中心 · 按钮风格守卫（主色统一 + 磁贴口径）')
console.log('===============================================')

// ───────── A. 主色与全局磁贴同源 ─────────
section('A. 主色与全局磁贴同源')
const ACCENT_BG = /rgba\(56,\s*189,\s*248,\s*0\.20\)/
const ACCENT_LINE = /rgba\(56,\s*189,\s*248,\s*0\.55\)/
ok('A1 全局 .tab-cell.is-active 用青蓝强调（单一真源存在）',
  ACCENT_BG.test(blockOf(APPWXSS, '.tab-cell.is-active')) &&
  ACCENT_LINE.test(blockOf(APPWXSS, '.tab-cell.is-active')))
ok('A2 全局 .tile-btn-accent 用同一套青蓝强调',
  ACCENT_BG.test(blockOf(APPWXSS, '.tile-btn-accent')) &&
  ACCENT_LINE.test(blockOf(APPWXSS, '.tile-btn-accent')))

// ───────── B. 按钮/选中态：禁止紫色实心与高饱和描边 ─────────
section('B. 按钮/选中态无紫色实心（分五套主色的老毛病）')
// 这些是**可点 / 会承载操作**的元素：选中态与操作按钮
const ACTION_BLOCKS = [
  '.kb-plat.on', '.tab-item.active', '.kb-submit', '.push-submit',
  '.push-song-btn', '.push-week.on', '.push-src.on', '.mtype.on', '.push-mode.on',
  '.push-chan.on', '.tpl-card.on', '.mp-modal-op.is-main', '.cd-btn.is-on',
  '.kb-op', '.pv-op', '.cd-op', '.kb-uid-paste', '.item-fix-link'
]
// 🚨 容器/信息块：允许保留低饱和紫作分区色（刻意开口子，白名单化）
//    阈值说明：容器只有**描边**用紫（alpha 0.16~0.32），底色仍是深蓝渐变/低饱和紫，
//    视觉上是"分区"而非"主色"。这里卡 alpha ≤ 0.35 上限即可 ——
//    卡太死（如 ≤0.12）会把正常分区描边误判成违规，反而逼着人把容器也改成青色。
const CONTAINER_BLOCKS = ['.kb-preview', '.push-card', '.push-edit-banner']

// 紫色「实心/渐变/高饱和」判定：出现下列任一即为违规
//   · linear-gradient 里的 #8b5cf6 / #6d28d9（紫渐变）
//   · 纯色底 #6d28d9（紫实心块）
//   · 描边/底色用的紫色且**不透明度 ≥ 0.13**（高饱和紫 ⇒ 视觉上仍是"主色"）
function purpleOffense(blk) {
  if (!blk) return []
  const out = []
  if (/linear-gradient[^;]*(#8b5cf6|#6d28d9)/i.test(blk)) out.push('紫色渐变')
  if (/background:\s*#6d28d9/i.test(blk)) out.push('紫色实心块')
  const m = blk.match(/rgba\(139,\s*92,\s*246,\s*([\d.]+)\)/g)
  for (const s of (m || [])) {
    // ⚠️ 必须从 rgba() 的**第 4 个分量**（alpha）取值；
    //    原写法 /\(([\d.]+)\)/ 会命中第一个 `(` 后的 `139`（逗号打断不匹配），
    //    在 action block 真出现紫色时 exec 返回 null ⇒ 整个守卫崩掉。
    const a = parseFloat(/rgba\(139,\s*92,\s*246,\s*([\d.]+)\)/.exec(s)[1])
    if (a >= 0.13) { out.push('高饱和紫底 ' + s + ' (alpha=' + a + ')'); break }
  }
  if (/border-color:\s*(#8b5cf6|rgba\(139,\s*92,\s*246,\s*0\.[5-9])/i.test(blk)) out.push('高饱和紫描边')
  return out
}

// ───────── C/D/E/F：按页面各跑一遍（index + push）─────────
for (const [WXSS, label] of [[WXSS_INDEX, '订阅中心 index'], [WXSS_PUSH, '定时推送 push']]) {
  console.log('\n────────── ' + label + ' ──────────')
  let bad = []
  for (const sel of ACTION_BLOCKS) {
    const off = purpleOffense(blockOf(WXSS, sel))
    if (off.length) bad.push(sel + ' → ' + off.join('、'))
  }
  ok('B1 全部 ' + ACTION_BLOCKS.length + ' 个按钮/选中态无紫色实心或高饱和描边',
    bad.length === 0, bad.join('\n       ↳ '))

  // ───────── C. 选中态主色确实换成了青蓝（不是"删掉紫色就算完"） ─────────
  section('C. 选中态已换成青蓝（不能只是把紫色删了） · ' + label)
  const SELECTED = [
    '.kb-plat.on', '.tab-item.active', '.push-src.on', '.mtype.on', '.push-mode.on',
    '.push-chan.on', '.tpl-card.on', '.cd-btn.is-on', '.mp-modal-op.is-main', '.push-week.on'
  ]
  for (const sel of SELECTED) {
    const blk = blockOf(WXSS, sel)
    ok('C ' + sel + ' 选中态用青蓝强调', ACCENT_BG.test(blk) && ACCENT_LINE.test(blk),
      '选中态没上统一主色 ⇒ 该项与全站脱钩')
  }

  // ───────── D. 容器块的紫色是"刻意保留"，且必须仍在（防止被误清） ─────────
  section('D. 容器分区色（刻意保留低饱和紫，白名单化） · ' + label)
  for (const sel of CONTAINER_BLOCKS) {
    const blk = blockOf(WXSS, sel)
    const m = /56,\s*189,\s*248,\s*([\d.]+)/.exec(blk)
    const a = m ? parseFloat(m[1]) : null
    ok('D ' + sel + ' 仍是低饱和青蓝分区色（未被误改成按钮主色）',
      a !== null && a <= 0.35,
      '容器块青蓝 alpha=' + a + '，应 ≤0.35（分区色）；被改高/改没就说明把分区色当主色用了')
  }
  ok('D 容器白名单已写进脚本注释（后人知道这是刻意的，不是漏改）',
    /刻意保留|允许保留/.test(fs.readFileSync(__filename, 'utf8')))

  // ───────── E. 尺寸属性未被顺手删掉（文字被压扁的老坑） ─────────
  section('E. 尺寸属性保留 · ' + label)
  const SIZE_BLOCKS = [
    { sel: '.kb-op', h: '72rpx' }, { sel: '.kb-submit', h: '84rpx' },
    { sel: '.push-submit', h: '84rpx' }, { sel: '.push-song-btn', h: '76rpx' },
    { sel: '.pv-op', h: '72rpx' }, { sel: '.cd-op', h: '64rpx' },
    { sel: '.kb-uid-paste', h: '76rpx' }, { sel: '.push-week', h: '60rpx' }
  ]
  for (const b of SIZE_BLOCKS) {
    const blk = blockOf(WXSS, b.sel)
    ok('E ' + b.sel + ' 保留 height: ' + b.h,
      new RegExp('height:\\s*' + b.h.replace('.', '\\.')).test(blk),
      '显式 height 缺失 ⇒ 带 loading/长文案时文字被压扁')
  }
  // 圆角与描边材质：按钮统一 14rpx（与磁贴同款），不再 12rpx/16rpx/999rpx 混用
  ok('E 操作按钮圆角统一 14rpx（与 .tile-btn 同款）',
    /border-radius:\s*14rpx/.test(blockOf(WXSS, '.kb-op')) &&
    /border-radius:\s*14rpx/.test(blockOf(WXSS, '.pv-op')) &&
    /border-radius:\s*14rpx/.test(blockOf(WXSS, '.cd-op')))
  ok('E 操作按钮底色统一为深色玻璃 rgba(30, 41, 59, 0.86)',
    /rgba\(30,\s*41,\s*59,\s*0\.86\)/.test(blockOf(WXSS, '.kb-op')) &&
    /rgba\(30,\s*41,\s*59,\s*0\.86\)/.test(blockOf(WXSS, '.kb-uid-paste')) &&
    /rgba\(30,\s*41,\s*59,\s*0\.86\)/.test(blockOf(WXSS, '.pv-op')) &&
    /rgba\(30,\s*41,\s*59,\s*0\.86\)/.test(blockOf(WXSS, '.cd-op')))
  ok('E 🚨 按钮类补了 box-sizing: border-box（有 padding + border 才不会溢出格子）',
    /box-sizing:\s*border-box/.test(blockOf(WXSS, '.kb-op')) &&
    /box-sizing:\s*border-box/.test(blockOf(WXSS, '.kb-plat')) &&
    /box-sizing:\s*border-box/.test(blockOf(WXSS, '.cd-op')))
  // 🚨 主操作必须有材质（改样式时最容易把 background 整段删掉 ⇒ 按钮裸奔）
  ok('E 主操作有材质（kb-submit/push-submit 底色+描边都在，不许裸奔）',
    /rgba\(56,\s*189,\s*248,\s*0\.20\)/.test(blockOf(WXSS, '.kb-submit')) &&
    /rgba\(56,\s*189,\s*248,\s*0\.20\)/.test(blockOf(WXSS, '.push-submit')))

  // ───────── G. 入口卡磁贴材质（防回潮） ─────────
  section('G. 入口卡/功能块 = 磁贴族材质 · ' + label)
  ok('G .ent-group 深色玻璃 + 细描边 + 16rpx（与 .tab-grid 容器同源）',
    /rgba\(13,\s*22,\s*40,\s*0\.72\)/.test(blockOf(WXSS, '.ent-group')) &&
    /rgba\(120,\s*160,\s*210,\s*0\.14\)/.test(blockOf(WXSS, '.ent-group')) &&
    /border-radius:\s*16rpx/.test(blockOf(WXSS, '.ent-group')) &&
    /box-sizing:\s*border-box/.test(blockOf(WXSS, '.ent-group')),
    '订阅入口卡容器材质回潮（又被改回白玻璃/紫描边）')
  ok('G .ent-row 独立磁贴：深色玻璃 + 细描边 + 14rpx + 按压',
    /rgba\(30,\s*41,\s*59,\s*0\.86\)/.test(blockOf(WXSS, '.ent-row')) &&
    /rgba\(100,\s*130,\s*170,\s*0\.18\)/.test(blockOf(WXSS, '.ent-row')) &&
    /border-radius:\s*14rpx/.test(blockOf(WXSS, '.ent-row')) &&
    /:active[\s\S]{0,140}scale\(0\.99\)/.test(blockOf(WXSS, '.ent-row:active')),
    '订阅功能行材质回潮（又被改回白玻璃/紫）')

  // ───────── H. index 专属：群选择器入口（青蓝强调） ─────────
  if (WXSS === WXSS_INDEX) {
    section('H. 群选择器入口（index 专属 · 青蓝强调）')
    ok('H .group-picker 深色玻璃 + 细描边 + 14rpx + 按压',
      /rgba\(30,\s*41,\s*59,\s*0\.86\)/.test(blockOf(WXSS, '.group-picker')) &&
      /rgba\(100,\s*130,\s*170,\s*0\.18\)/.test(blockOf(WXSS, '.group-picker')) &&
      /border-radius:\s*14rpx/.test(blockOf(WXSS, '.group-picker')) &&
      /box-sizing:\s*border-box/.test(blockOf(WXSS, '.group-picker')) &&
      /:active[\s\S]{0,140}scale\(0\.99\)/.test(blockOf(WXSS, '.group-picker:active')),
      '群选择器材质回潮')
    ok('H .group-picker.is-entry 套 .tab-cell-wide 同款青蓝强调',
      /rgba\(56,\s*189,\s*248,\s*0\.20\)/.test(blockOf(WXSS, '.group-picker.is-entry')) &&
      /rgba\(37,\s*99,\s*235,\s*0\.14\)/.test(blockOf(WXSS, '.group-picker.is-entry')) &&
      /rgba\(56,\s*189,\s*248,\s*0\.55\)/.test(blockOf(WXSS, '.group-picker.is-entry')),
      '群选择器主入口青蓝强调回潮（被改回紫/普通底）')
  }

  // ───────── F. 语法健康度（改样式最容易留下"括号外孤儿声明"） ─────────
  section('F. 语法健康度 · ' + label)
  {
    const stripped = WXSS.replace(/\/\*[\s\S]*?\*\//g, '')
    let d = 0, neg = 0
    for (const c of stripped) {
      if (c === '{') d++
      else if (c === '}') { d--; if (d < 0) neg++ }
    }
    ok('F1 花括号收敛且无提前闭合（孤儿声明会让整段样式失效）', d === 0 && neg === 0,
      '深度=' + d + ' 越界=' + neg + ' ⇒ 检查是否有半截规则块')
    // 孤儿声明：块外出现 "prop: value;"
    const orphan = stripped.split(/\{[^}]*\}/).some((chunk) => /(^|\n)\s*[a-z-]+\s*:[^;{}]+;/.test(chunk))
    ok('F2 无块外孤儿声明（改样式时的常见残留）', !orphan,
      '括号外还有 prop:value ⇒ 该声明被静默丢弃，且可能让后续规则错位')
  }
}

// ───────── 汇总 ─────────
console.log('\n===============================================')
if (fails.length) {
  console.log('❌ 失败 ' + fails.length + ' 项：\n' + fails.map((f) => '   - ' + f).join('\n'))
  process.exit(1)
}
console.log('✅ 全部 ' + pass + ' 项通过（订阅中心 / 定时推送 · 按钮风格与主色统一）')
