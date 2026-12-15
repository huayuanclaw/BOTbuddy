#!/usr/bin/env node
/**
 * 桌面端「页签按钮风格」守卫
 * ------------------------------------------------------------------
 * 目标：顶部页签按钮（订阅中心 / 群管理 / 全站 .tabs）与侧栏 .nav-item 同源：
 *   方角 + 3px 左侧竖条 + accent-soft 浅底 + 深色加粗字，
 *   替代旧版「999px 胶囊 + 实心棕底白字」。
 *
 * 守卫自身铁律（吃过大亏，别退化）：
 *   · 先断言「提取数 > 0」再谈内容断言 —— 提取器坏了会全绿假通过。
 *   · CSS 注释用**逐字符状态机**剔除：本次改动说明里就写着「999px 胶囊」，
 *     不剔注释的话「已去掉胶囊」断言会被注释文本直接骗成假失败。
 *   · 自证剔除后保有率 ≥60%，并用「正文仍有 999px、注释里没有」双向证明没吞正文。
 *   · blockOf 按花括号配对真取规则块，不用裸正则猜块边界。
 *
 * 运行：node desktop/scripts/verify-tab-button-style.js
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const P = (...a) => path.join(ROOT, ...a)
const read = p => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n')

let pass = 0, fail = 0
const fails = []
function assert(name, cond, detail) {
  if (cond) { pass++; console.log('  [OK] ' + name) }
  else { fail++; fails.push(name + (detail ? ' -> ' + detail : '')); console.log('  [FAIL] ' + name + (detail ? ' -> ' + detail : '')) }
}
function section(t) { console.log('\n-- ' + t) }

/** 逐字符状态机：code / 块注释 / 单双引号字符串。保留换行，注释位补空格。 */
function stripCssComments(src) {
  let out = '', i = 0, state = 'code', quote = ''
  while (i < src.length) {
    const c = src[i], n = src[i + 1]
    if (state === 'code') {
      if (c === '/' && n === '*') { state = 'block'; out += '  '; i += 2; continue }
      if (c === '"' || c === "'") { state = 'string'; quote = c; out += c; i++; continue }
      out += c; i++
    } else if (state === 'block') {
      if (c === '*' && n === '/') { state = 'code'; out += '  '; i += 2; continue }
      out += (c === '\n' || c === '\r') ? c : ' '
      i++
    } else {
      if (c === '\\') { out += c + (n || ''); i += 2; continue }
      out += c
      if (c === quote) state = 'code'
      i++
    }
  }
  return out
}

function esc(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') }

/** 按 selector 所在行 + 花括号配对取规则体；取不到返回 ''，交给上层自证。 */
function blockOf(src, selector) {
  const re = new RegExp('(?:^|\\n)[ \\t]*' + esc(selector) + '[ \\t]*\\{', 'm')
  const m = re.exec(src)
  if (!m) return ''
  const start = m.index + m[0].length
  let i = start, depth = 1
  while (i < src.length && depth > 0) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') depth--
    i++
  }
  return src.slice(start, Math.max(start, i - 1))
}

const cssRaw = read(P('src/global.css'))
const css = stripCssComments(cssRaw)

const tab = blockOf(css, '.tab')
const tabHover = blockOf(css, '.tab:hover')
const tabActive = blockOf(css, '.tab.active')
const tabs = blockOf(css, '.tabs')
const segTab = blockOf(css, '.seg.tab')
const navItem = blockOf(css, '.nav-item')
const navHover = blockOf(css, '.nav-item:hover')
const navActive = blockOf(css, '.nav-item.active, .nav-item.router-link-active')

const pageFiles = []
;(function walk(dir) {
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f)
    if (fs.statSync(p).isDirectory()) walk(p)
    else if (/\.tsx?$/.test(f)) pageFiles.push(p)
  }
})(P('src/pages'))
const pageSrc = pageFiles.map(read)
const tabsCount = pageSrc.reduce((n, s) => n + (s.match(/className="tabs"/g) || []).length, 0)
const tabBtnCount = pageSrc.reduce((n, s) => n + (s.match(/className=\{['"]tab/g) || []).length, 0)
const activeExpr = pageSrc.reduce((n, s) => n + (s.match(/'\s?active'/g) || []).length, 0)

section('0. 提取器自证（先证明拿到的是真东西）')
const keepRatio = cssRaw.length ? css.length / cssRaw.length : 0
assert('0.1 CSS 注释剔除后保有率 ≥60%（证明没吞正文）', keepRatio >= 0.6, '实际 ' + (keepRatio * 100).toFixed(1) + '%')
assert('0.2 注释探针「999px 胶囊」已被剔除（否则新风格断言会被注释骗到）', css.indexOf('999px 胶囊') < 0)
const bodyPills = (css.match(/border-radius:\s*999px/g) || []).length
assert('0.3 正文里非页签胶囊仍 ≥5 处（证明剔除器只剔注释、改动范围可控）', bodyPills >= 5, '实际 ' + bodyPills)
assert('0.4 四个页签规则块 + 侧栏对照块全部提取到（提取数 > 0）',
  [tab, tabHover, tabActive, tabs, segTab, navItem, navHover, navActive].every(b => b.length > 0),
  'tab=' + tab.length + ' hover=' + tabHover.length + ' active=' + tabActive.length +
  ' tabs=' + tabs.length + ' seg=' + segTab.length + ' nav=' + navActive.length)
assert('0.5 页面侧提取数：.tabs 容器 ≥10、页签按钮 ≥20、active 表达式 ≥10',
  tabsCount >= 10 && tabBtnCount >= 20 && activeExpr >= 10,
  'tabs=' + tabsCount + ' btn=' + tabBtnCount + ' active=' + activeExpr)

section('A. 新风格：与侧栏 .nav-item 同源')
assert('A1 .tab 去掉胶囊圆角（border-radius: 0，块内无 999px）',
  /border-radius:\s*0/.test(tab) && !/999px/.test(tab))
assert('A2 .tab 有 3px transparent 左竖条占位，切换选中不左右跳宽',
  /border-left:\s*3px solid transparent/.test(tab))
assert('A3 .tab 扁平无实心底（background: transparent）', /background:\s*transparent/.test(tab))
assert('A4 .tab 有图标/文字间距 gap，与侧栏 gap 语义一致',
  /gap:\s*7px/.test(tab) && /gap:\s*11px/.test(navItem))
assert('A5 .tab:hover 与 .nav-item:hover 同源（bg-hover 淡底 + text 深色字）',
  /var\(--bg-hover\)/.test(tabHover) && /var\(--bg-hover\)/.test(navHover) &&
  /var\(--text\)/.test(tabHover) && /var\(--text\)/.test(navHover))
const SHARED = ['var(--accent-soft)', 'var(--text)', 'font-weight: 600', 'border-left-color: var(--accent)']
assert('A6 .tab.active 与 .nav-item.active 四个 token 完全一致（单一设计语言）',
  SHARED.every(t => tabActive.indexOf(t) >= 0 && navActive.indexOf(t) >= 0),
  SHARED.filter(t => tabActive.indexOf(t) < 0 || navActive.indexOf(t) < 0).join(' / '))
assert('A7 选中态用 accent 竖条而非整块实心棕底',
  /border-left-color:\s*var\(--accent\)/.test(tabActive) && !/background:\s*var\(--accent\)/.test(tabActive))
assert('A8 页签族不再出现白字 #fff8f1', !/#fff8f1/.test(tab + tabHover + tabActive + tabs))
assert('A9 页签族只用 CSS 变量取色，日/夜主题自动适配（无硬编码色值）',
  !/#[0-9a-fA-F]{3,8}\b/.test(tab + tabHover + tabActive + tabs))
assert('A10 .tabs 收口成导航条：细底线 + 紧间距（gap ≤ 2px）',
  /border-bottom:\s*1px solid var\(--border-soft\)/.test(tabs) &&
  (/gap:\s*0px/.test(tabs) || /gap:\s*1px/.test(tabs) || /gap:\s*2px/.test(tabs)))
const navTabPlain = blockOf(css, '.tabs > .tab:not(.active)')
assert('A11 导航条内非选中页签无边框（与侧栏一致、避免与容器底线成双线），独立页签仍保留细框',
  /border-color:\s*transparent/.test(navTabPlain) &&
  /border:\s*1px solid var\(--border-soft\)/.test(tab))

section('B. 旧风格清理与改动边界')
assert('B1 单一真源：不再存在 .tabs .tab.active 重复覆盖', !/\.tabs\s+\.tab\.active\s*\{/.test(css))
assert('B2 页签族四个规则块都不含 999px 胶囊', [tab, tabHover, tabActive, tabs].every(b => !/999px/.test(b)))
assert('B3 登录页误挂 .tab 的 .seg 容器已剥离按钮皮肤',
  /display:\s*flex/.test(segTab) && /background:\s*none/.test(segTab) &&
  /border:\s*0/.test(segTab) && /padding:\s*0/.test(segTab) && /border-radius:\s*0/.test(segTab))
assert('B4 只改页签族：.badge / .chip 等非页签胶囊保持原样',
  /\.badge\s*\{[^}]*999px/.test(css) && /\.chip\s*\{[^}]*999px/.test(css))
const subCss = read(P('src/pages/subscribe/subscribe.css'))
const kwCss = read(P('src/pages/subscribe/keyword.css'))
assert('B5 订阅中心 / 关键词页的独立命名空间样式未被污染（无裸 .tab 规则）',
  !/(^|\n)\s*\.tab\s*\{/.test(subCss) && !/(^|\n)\s*\.tab\s*\{/.test(kwCss))

section('C. 页面契约未变（本轮不动任何 TSX / 功能）')
const subNav = read(P('src/pages/subscribe/shared.tsx'))
const group = read(P('src/pages/group/Group.page.tsx'))
assert('C1 订阅中心 SubNav 仍用共享 .tabs/.tab（截图 1 的生效路径）',
  /className="tabs"/.test(subNav) && /className=\{'tab'/.test(subNav) && /SUB_NAV/.test(subNav))
assert('C2 群管理 Tab 仍用共享 .tabs/.tab（截图 2 的生效路径）',
  /className="tabs"/.test(group) && /className=\{'tab'/.test(group) && /switchTab/.test(group))
const inlineStyled = pageFiles.filter((p, i) => /className=\{['"]tab[^>]{0,240}style=/.test(pageSrc[i]))
assert('C3 没有页签按钮写内联背景/圆角（皮肤只在 global.css 一处）',
  inlineStyled.length === 0, inlineStyled.map(p => path.basename(p)).join(','))
assert('C4 页面仍按状态生成 active 类（选中逻辑未被样式改造破坏）', activeExpr >= 10, '实际 ' + activeExpr)

console.log('\n===============================================')
if (fail === 0) {
  console.log('[PASS] 全部通过：' + pass + ' 条断言')
  process.exit(0)
} else {
  console.log('[FAIL] 失败 ' + fail + ' 条 / 共 ' + (pass + fail) + ' 条')
  fails.forEach(f => console.log('   - ' + f))
  process.exit(1)
}
