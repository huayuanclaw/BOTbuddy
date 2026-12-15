#!/usr/bin/env node
/* ==========================================================================
 * scripts/verify-input-box.js
 * 「输入框内的文字溢出 / 压边」守卫 —— 固化自 2026-09-28 定时任务页实战。
 *
 * ── 根因模型（与「原生 input 默认高到底是多少」无关，永远成立）──
 *   单行 <input> 若没有高度来源，WeChat 会回落到「≈1.4 倍字号」的原生默认高度；
 *   而竖向 padding 是**从这个高度里扣掉**的：
 *       可用内容高 = (height | min-height | 原生默认高) − 竖向 padding
 *   只要「可用内容高 < font-size」，字就放不下 ⇒ 压在/溢出上下边框。
 *   实测：font-size 28rpx、竖向 padding 14rpx×2
 *         ⇒ 原生默认高 ≈39rpx − 28rpx = 11rpx ≪ 28rpx ⇒ 必然溢出（那张截图就是）。
 *
 * ── 判据（逐元素核验，不靠手写白名单）──
 *   D 段遍历所有 wxml 里的真实 <input>：解析其「生效样式 + 直接父容器」，
 *   要么「可用内容高 ≥ font-size」，要么「无显式高度但直接父容器是 display:flex」
 *   （此时子项被 align-items:stretch 撑高，高度来自行高而非原生默认值）。
 * ========================================================================== */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const MP = path.join(ROOT, 'miniprogram')

let pass = 0, fail = 0
const failures = []
function assert(name, cond) {
  if (cond) { pass++; console.log('  ✅ ' + name) }
  else { fail++; failures.push(name); console.log('  ❌ ' + name) }
}
const near = (a, b) => Math.abs(a - b) < 0.001

/* ── 0. 文件收集 ── */
function walk(dir, ext, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) { if (!/node_modules|\.git/.test(e.name)) walk(p, ext, out) }
    else if (e.name.endsWith(ext)) out.push(p)
  }
  return out
}
const stripComments = s => s.replace(/\/\*[\s\S]*?\*\//g, '')

const wxssFiles = []
const appWxss = path.join(MP, 'app.wxss')
if (fs.existsSync(appWxss)) wxssFiles.push(appWxss)
wxssFiles.push(...walk(path.join(MP, 'styles'), '.wxss'))
wxssFiles.push(...walk(path.join(MP, 'pages'), '.wxss'))
wxssFiles.push(...walk(path.join(MP, 'components'), '.wxss'))

/* ── 1. 解析 wxss → 归一化选择器 → 合并声明（顺序近似 @import 语义）── */
const normSel = s => s.trim().toLowerCase().replace(/\s*([>+~,])\s*/g, '$1').replace(/\s+/g, ' ')
const merged = new Map()
const RULE = /([^{}]+)\{([^{}]*)\}/g
for (const f of wxssFiles) {
  const src = stripComments(fs.readFileSync(f, 'utf8'))
  let m
  while ((m = RULE.exec(src))) {
    for (let sel of m[1].split(',')) {
      sel = normSel(sel)
      if (!sel || /^@/.test(sel)) continue
      if (!merged.has(sel)) merged.set(sel, { props: new Map(), file: f })
      const rec = merged.get(sel)
      for (const d of m[2].split(';')) {
        const i = d.indexOf(':')
        if (i < 0) continue
        const k = d.slice(0, i).trim().toLowerCase()
        if (k) rec.props.set(k, d.slice(i + 1).trim())
      }
    }
  }
}
const prop = (sel, p) => {
  const r = merged.get(normSel(sel))
  return r && r.props.has(p) ? r.props.get(p) : null
}
const toRpx = v => {
  if (v == null) return null
  const s = String(v).trim()
  if (/^-?[\d.]+rpx$/.test(s)) return parseFloat(s)
  if (/^-?[\d.]+px$/.test(s)) return parseFloat(s) * 2
  if (/^-?[\d.]+$/.test(s)) return parseFloat(s) * 2
  return null
}
function verticalPadding(v) {
  if (v == null) return null
  const parts = String(v).trim().split(/\s+/).map(toRpx)
  if (parts.some(x => x == null)) return null
  if (parts.length === 1) return parts[0] * 2
  if (parts.length === 2) return parts[0] * 2
  if (parts.length === 3) return parts[0] + parts[2]
  return parts[0] + parts[2]
}

/* ── 2. 核心不变式 ── */
const NATIVE_DEFAULT_RATIO = 1.4      // 实测：28rpx 字号 → 原生默认高 ≈39rpx
const usableHeight = o => (o.height != null ? o.height
  : o.minHeight != null ? o.minHeight
    : o.fontSize * NATIVE_DEFAULT_RATIO) - (o.vpad || 0)
const fits = o => usableHeight(o) >= o.fontSize

/* ═════════ A. 判据有效性（回放修复前的旧规则，必须判为溢出）═════════ */
console.log('\n── A. 判据有效性')
{
  const old = { fontSize: 28, vpad: verticalPadding('14rpx 18rpx'), height: null, minHeight: null }
  assert('A1 旧 .f-input（无高度来源 + 竖向 padding 28rpx）被判为溢出', fits(old) === false)
  assert('A2 旧规则可用内容高仅 ' + usableHeight(old).toFixed(1) + 'rpx < 字号 28rpx（≈11rpx，与截图实测 ≈18px/40rpx 高的框一致）',
    usableHeight(old) < 28)
  const now = { fontSize: 28, vpad: verticalPadding('0 18rpx'), height: toRpx('76rpx') }
  assert('A3 修复后（height 76rpx + 竖向 padding 0）可用高 76rpx ≥ 28rpx', fits(now) === true)
}

/* ═════════ B. tasks 页契约 ═════════ */
console.log('\n── B. tasks 页输入框契约')
{
  const h = toRpx(prop('.f-input', 'height'))
  const lh = toRpx(prop('.f-input', 'line-height'))
  const vp = verticalPadding(prop('.f-input', 'padding'))
  const fs = toRpx(prop('.f-input', 'font-size'))
  assert('B1 .f-input 有显式 height 且 = 76rpx', near(h, 76))
  assert('B2 line-height 与 height 等高（垂直居中，避免被截断）', near(lh, h))
  assert('B3 .f-input 竖向 padding = 0（不许再从高度里扣空间）', near(vp, 0))
  assert('B4 .f-input 可用高(' + (h - vp) + 'rpx) ≥ 字号(' + fs + 'rpx)',
    near(fs, 28) && fits({ height: h, vpad: vp, fontSize: fs }))
  const ws = String(prop('.f-input', 'white-space') || '')
  assert('B5 .f-input 为 nowrap（单行输入绝不折行）', ws.indexOf('nowrap') >= 0)
  assert('B6 .f-input 不再使用 pre-wrap（长值换行后会被 overflow:visible 泄到框外）',
    ws.indexOf('pre-wrap') < 0)
  assert('B7 .f-input 保留 box-sizing: border-box',
    String(prop('.f-input', 'box-sizing')) === 'border-box')
  assert('B8 .f-input 保留 min-width: 0（flex 内可收缩）',
    String(prop('.f-input', 'min-width')) === '0')

  /* 2026-10-10：「自定义文本」内容类型下线 ⇒ .f-textarea 已整体移除，
     断言由「textarea 契约」改为「textarea 不得复现」的新契约。 */
  assert('B9 「自定义文本」已下线：wxss 不再定义 .f-textarea 的 height/min-height/white-space',
    prop('.f-textarea', 'height') == null
    && prop('.f-textarea', 'min-height') == null
    && prop('.f-textarea', 'white-space') == null)
  assert('B10 焦点态有边框反馈（.f-input:focus）', !!prop('.f-input:focus', 'border-color'))
}

/* ═════════ C. wxml 绑定 ═════════ */
console.log('\n── C. wxml 绑定')
{
  const wxml = fs.readFileSync(path.join(MP, 'pages/tasks/tasks.wxml'), 'utf8')
  assert('C1 任务名称仍是 <input class="f-input"> + maxlength="-1"',
    /<input class="f-input"[^>]*maxlength="-1"/.test(wxml))
  assert('C2 弹窗不再有「自定义文本」<textarea>（该内容类型已下线，只保留每日早报）',
    !/<textarea/.test(wxml))
  assert('C3 input 上没有内联 style 高度（高度只由 wxss 统一控制）',
    !/<input class="f-input"[^>]*style="/.test(wxml))
}

/* ═════════ D. 逐元素核验：所有真实 <input> ═════════ */
console.log('\n── D. 全项目 <input> 逐元素核验')
{
  const TAG = /<(\/?)([a-zA-Z][\w-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/g
  const VOID = /^(input|textarea|image|icon|progress|br)$/
  const els = []                                   // 收集到的 input 元素
  for (const f of walk(path.join(MP, 'pages'), '.wxml').concat(walk(path.join(MP, 'components'), '.wxml'))) {
    const s = fs.readFileSync(f, 'utf8')
    const stack = []
    let m
    TAG.lastIndex = 0
    while ((m = TAG.exec(s))) {
      const closing = m[1] === '/', tag = m[2].toLowerCase(), attrs = m[3], selfClose = m[4] === '/'
      if (closing) {
        for (let i = stack.length - 1; i >= 0; i--) if (stack[i].tag === tag) { stack.length = i; break }
        continue
      }
      const cls = (/class="([^"]*)"/.exec(attrs) || [, ''])[1].trim().split(/\s+/).filter(Boolean)
      if (tag === 'input') {
        const line = s.slice(0, m.index).split('\n').length
        els.push({
          file: path.relative(ROOT, f).replace(/\\/g, '/'), line, cls,
          parentCls: stack.length ? stack[stack.length - 1].cls : [],
          ancestors: stack.flatMap(x => x.cls),
        })
      }
      if (!selfClose && !VOID.test(tag)) stack.push({ tag, cls })
    }
  }

  /* 解析某个元素的生效样式：低优先级（全局/祖先）→ 高优先级（自身类） */
  function effectOf(el) {
    const eff = {}
    const apply = sel => {
      for (const k of ['height', 'min-height', 'padding', 'font-size', 'white-space']) {
        const v = prop(sel, k)
        if (v != null) eff[k] = v
      }
    }
    apply('input')
    if (el.parentCls.length) apply('.' + el.parentCls[el.parentCls.length - 1] + ' input')
    else apply('page input')
    for (const a of el.ancestors) apply('.' + a + ' input')
    for (const c of el.cls) { apply('.' + c); apply('input.' + c) }
    return eff
  }
  /* 直接父容器能否把子项「纵向 stretch 撑高」——三个条件缺一不可：
     ① display:flex  ② 主轴不是 column（column 时交叉轴是横向，撑不到高度）
     ③ align-items 为 stretch / 未声明（center / flex-start 会让子项按内容高）
     ⚠️ 只认「直接父」，因为 stretch 只作用于直接子项。 */
  const isStretchedByParent = el => {
    const p = el.parentCls[el.parentCls.length - 1]
    if (!p) return false
    const disp = String(prop('.' + p, 'display') || '')
    if (disp.indexOf('flex') < 0) return false
    if (String(prop('.' + p, 'flex-direction') || '').indexOf('column') >= 0) return false
    const ai = String(prop('.' + p, 'align-items') || 'stretch')
    return ai.indexOf('stretch') >= 0
  }

  let ok = 0, stretched = 0
  for (const el of els) {
    const eff = effectOf(el)
    const h = toRpx(eff.height), mh = toRpx(eff['min-height'])
    const fs = toRpx(eff['font-size']) || 28
    const vp = verticalPadding(eff.padding) || 0
    const where = el.file + ':' + el.line + ' [' + (el.cls.join('.') || '(无类)') + ']'
    if (h != null || mh != null) {
      ok++
      assert('D ' + where + ' 可用高(' + (h != null ? h : mh) + '−' + vp + '=' +
        usableHeight({ height: h, minHeight: mh, fontSize: fs, vpad: vp }) + 'rpx) ≥ 字号 ' + fs + 'rpx',
      fits({ height: h, minHeight: mh, fontSize: fs, vpad: vp }))
    } else if (vp === 0) {
      ok++   // 没有竖向 padding，原生默认高足够，无风险
    } else if (isStretchedByParent(el)) {
      stretched++
      assert('D ' + where + ' 无高度来源，但直接父 .' + el.parentCls[el.parentCls.length - 1] +
        '（flex 行 + align-items:stretch）会撑高 → 安全', true)
    } else {
      assert('D ' + where + ' 无高度来源且父容器非 flex → 竖向 padding ' + vp +
        'rpx 会把原生默认高(≈' + (fs * NATIVE_DEFAULT_RATIO).toFixed(1) + 'rpx)吃光，文字必然压边', false)
    }
  }
  console.log('   （共核验 ' + els.length + ' 个 <input>：显式高度/无竖向 padding ' + ok +
    ' 个，靠 flex stretch 兜底 ' + stretched + ' 个）')
}

/* ═════════ E. 反例守卫（防止回退到会溢出的写法）═════════ */
console.log('\n── E. 反例守卫')
{
  const sx = stripComments(fs.readFileSync(path.join(MP, 'pages/tasks/tasks.wxss'), 'utf8'))
  const fInputBlock = (sx.match(/\.f-input\s*\{[^}]*\}/) || [''])[0]
  assert('E1 .f-input 块内不得出现竖向 padding（padding: N rpx N rpx）',
    !/padding\s*:\s*(?!0\s)[\d.]+rpx\s+/.test(fInputBlock))
  assert('E2 .f-input 块内不得出现 pre-wrap', fInputBlock.indexOf('pre-wrap') < 0)
  assert('E3 wxss 里不得再出现 .f-textarea 选择器（文本输入已下线，防残留样式复活）',
    !/\.f-textarea\b/.test(sx))
  assert('E4 .f-input 自身声明 box-sizing / min-width / white-space（不再靠共用块继承）',
    /box-sizing\s*:\s*border-box/.test(fInputBlock)
    && /min-width\s*:\s*0/.test(fInputBlock)
    && /white-space\s*:\s*nowrap/.test(fInputBlock))
  assert('E5 .f-input 规则块能被解析到（选择器被拆错时要报错，而不是静默跳过）',
    fInputBlock.length > 0)
  assert('E6 不得把 .f-input 的 height 改回 auto/none', /height\s*:\s*76rpx/.test(fInputBlock))
}

console.log('\n' + '='.repeat(62))
console.log('输入框溢出守卫：通过 ' + pass + ' 条，失败 ' + fail + ' 条')
if (fail) { console.log('失败项：\n  - ' + failures.join('\n  - ')); process.exit(1) }
console.log('✅ 全部通过')
