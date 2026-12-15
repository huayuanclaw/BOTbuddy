/**
 * verify-visual-style-switch.js
 * ─────────────────────────────────────────────────────────────
 * 守卫目标：桌面端「多种可选视觉风格」端到端契约。
 *
 * A. 真源：12 种风格（经典配色 8 + 水墨国风 4）定义完整、默认 paper、明暗仍沿用 app_theme_mode。
 * B. 纯函数真跑：read/apply 的持久化、事件广播、DOM class 切换、非法值 fail-safe。
 * C. CSS：每种风格 = 强调色 + 一整套底色（深/浅各一套，day 定义在后必胜）；选中态三重标识。
 * D. 接线：App 挂 style- class 并监听两个事件；设置页按分区渲染选择器并回读偏好。
 * E. 变异翻红：去掉 class / 事件 / 选中态 / 亮色变体都必须被检出。
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const LIB_TS = path.join(ROOT, 'desktop/src/lib/visualStyle.ts')
const APP = path.join(ROOT, 'desktop/src/App.tsx')
const SETTINGS = path.join(ROOT, 'desktop/src/pages/settings/Settings.page.tsx')
const CSS = path.join(ROOT, 'desktop/src/global.css')

let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.error('  ✗ ' + name + (extra ? ' → ' + extra : '')) }
}
function mutate(src, from, to) {
  if (src.indexOf(from) < 0) throw new Error('变异锚点未命中: ' + from.slice(0, 60))
  return src.replace(from, to)
}

const libSrc = fs.readFileSync(LIB_TS, 'utf8')
const appSrc = fs.readFileSync(APP, 'utf8')
const setSrc = fs.readFileSync(SETTINGS, 'utf8')
const cssSrc = fs.readFileSync(CSS, 'utf8')

// ── A. 真源 ───────────────────────────────────────────────────
console.log('A. 真源：风格定义与默认')
const IDS = [
  'paper', 'ocean', 'forest', 'plum', 'amber', 'ink', 'rose', 'sky',
  'gold', 'lilac', 'celadon', 'cinnabar'
]
ok('A0 真源文件存在且非空', libSrc.length > 2000)
ok('A1 默认风格为 paper', /DEFAULT_VISUAL_STYLE:\s*VisualStyleId\s*=\s*'paper'/.test(libSrc))
for (const id of IDS) {
  const re = new RegExp("id:\\s*'" + id + "',\\s*name:\\s*'[^']+',\\s*desc:\\s*'[^']+',\\s*swatch:\\s*\\['#[0-9a-fA-F]{6}',\\s*'#[0-9a-fA-F]{6}'\\]")
  ok('A2 风格 ' + id + ' 定义完整（name/desc/双预览色）', re.test(libSrc))
}
ok('A3 风格数恰好 12（不多不少）',
  (libSrc.match(/id:\s*'(?:paper|ocean|forest|plum|amber|ink|rose|sky|gold|lilac|celadon|cinnabar)'/g) || []).length === 12)
ok('A4 明暗仍沿用 app_theme_mode（未另起真源）', /APPEARANCE_KEY\s*=\s*'app_theme_mode'/.test(libSrc) && !/app_visual_theme_mode/.test(libSrc))
ok('A5 两套事件名独立', /VISUAL_STYLE_EVENT\s*=\s*'botbuddy:visual-style'/.test(libSrc) && /APPEARANCE_EVENT\s*=\s*'botbuddy:appearance-mode'/.test(libSrc))
// 分组：经典配色 8 个、水墨国风 4 个；每个风格都必须带 group 与 panel（设置页预览底色）
const GROUP_OF = {
  paper: 'classic', ocean: 'classic', forest: 'classic', plum: 'classic', amber: 'classic',
  ink: 'classic', rose: 'classic', sky: 'classic',
  gold: 'inkwash', lilac: 'inkwash', celadon: 'inkwash', cinnabar: 'inkwash'
}
ok('A6 每个风格都归入合法分区（classic / inkwash）',
  IDS.every((id) => new RegExp("id:\\s*'" + id + "'[^}]*group:\\s*'" + GROUP_OF[id] + "'").test(libSrc)))
ok('A7 每个风格都带 panel 预览底色（设置页色块用）',
  IDS.every((id) => new RegExp("id:\\s*'" + id + "'[^}]*panel:\\s*'#[0-9a-fA-F]{6}'").test(libSrc)))
ok('A8 分区表两行齐全（经典配色 / 水墨国风）',
  /id:\s*'classic',\s*name:\s*'经典配色'/.test(libSrc) && /id:\s*'inkwash',\s*name:\s*'水墨国风'/.test(libSrc))
ok('A9 提供按分区取风格的导出（visualStylesOf）',
  /export function visualStylesOf\(group: string\)/.test(libSrc))

// ── B. 纯函数真跑 ────────────────────────────────────────────
console.log('B. 纯函数真跑：持久化 / 广播 / DOM class / fail-safe')
const ts = require(path.join(ROOT, 'desktop/node_modules/typescript'))
function loadModule(src) {
  const js = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019 }
  }).outputText
  const store = {}
  const dispatched = []
  const cls = ['app-shell', 'style-paper']
  const shell = {
    classList: {
      remove(c) { const i = cls.indexOf(c); if (i >= 0) cls.splice(i, 1) },
      add(c) { if (cls.indexOf(c) < 0) cls.push(c) }
    }
  }
  const sandbox = {
    exports: {},
    localStorage: {
      getItem(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null },
      setItem(k, v) { store[k] = String(v) }
    },
    document: { querySelector(s) { return s === '.app-shell' ? shell : null } },
    window: { dispatchEvent(e) { dispatched.push(e && e.detail) } },
    CustomEvent: function (type, opt) { this.type = type; this.detail = opt && opt.detail }
  }
  vm.runInNewContext(js, sandbox)
  return { M: sandbox.exports, store, dispatched, cls }
}
{
  const { M, store, dispatched, cls } = loadModule(libSrc)
  ok('B1 空存储 → 默认 paper', M.readVisualStyle() === 'paper')
  store[M.VISUAL_STYLE_KEY] = 'ocean'
  ok('B2 合法偏好回填', M.readVisualStyle() === 'ocean')
  store[M.VISUAL_STYLE_KEY] = 'bogus'
  ok('B3 非法偏好不生效（fail-safe）', M.readVisualStyle() === 'paper')

  const r1 = M.applyVisualStyle('forest')
  ok('B4 切换合法风格 → ok:true 且 id 正确', r1.ok === true && r1.id === 'forest')
  ok('B5 偏好已落盘', store[M.VISUAL_STYLE_KEY] === 'forest')
  ok('B6 事件广播到 App', dispatched[dispatched.length - 1] === 'forest')
  ok('B7 DOM class 同步为 style-forest', cls.indexOf('style-forest') >= 0 && cls.indexOf('style-paper') < 0, cls.join(' '))

  const r2 = M.applyVisualStyle('plum')
  ok('B8 连续切换不残留旧风格 class', cls.indexOf('style-plum') >= 0 && cls.indexOf('style-forest') < 0, cls.join(' '))

  const r3 = M.applyVisualStyle('bogus')
  ok('B9 非法切换 → ok:false 且回默认', r3.ok === false && r3.id === 'paper')
  ok('B10 非法切换写回 paper（不写坏 storage）', store[M.VISUAL_STYLE_KEY] === 'paper')
  ok('B11 非法切换也广播默认（App 与设置页不错位）', dispatched[dispatched.length - 1] === 'paper')

  const r4 = M.applyAppearanceMode('dark')
  ok('B12 明暗切换沿用 app_theme_mode', store[M.APPEARANCE_KEY] === 'dark' && r4.id === 'dark')
  ok('B13 明暗走独立事件', dispatched[dispatched.length - 1] === 'dark')
  const r5 = M.applyAppearanceMode('nonsense')
  ok('B14 非法明暗 → system 且不抛错', r5.ok === false && r5.id === 'system')
}

// ── C. CSS 契约 ──────────────────────────────────────────────
console.log('C. CSS：风格只换变量 / 明暗成组 / 选中态清晰')
ok('C1 :root 定义 --style-accent 中间变量', /--style-accent:\s*#c98a4b/.test(cssSrc))
ok('C2 :root 的 --accent 引用中间变量', /--accent:\s*var\(--style-accent\)/.test(cssSrc))
ok('C3 亮色态也引用同一中间变量', /\.app-shell\.day\s*\{[\s\S]{0,900}--accent:\s*var\(--style-accent\)/.test(cssSrc))
ok('C4 --accent-soft 按中间 rgb 生成（暗/亮各一处）',
  (cssSrc.match(/--accent-soft:\s*rgba\(var\(--style-accent-rgb\),\s*\.\d+\)/g) || []).length === 2)
for (const id of IDS) {
  ok('C5 .app-shell.style-' + id + ' 规则存在', new RegExp('\\.app-shell\\.style-' + id + '\\s*\\{').test(cssSrc))
  if (id !== 'paper') {
    ok('C6 style-' + id + '.day 亮色变体存在（不成黑底黑字）',
      new RegExp('\\.app-shell\\.style-' + id + '\\.day\\s*\\{').test(cssSrc))
  }
}
// C7 语义（2026-12-11 起）：风格不再只换强调色，而是**必须**换掉整套底色。
//   paper 作为默认保留原「暖纸」观感 ⇒ 明确不覆盖底色；
//   其余风格深色、浅色各一套，缺任一侧都会出现「切了风格只有按钮变色」或黑底黑字。
ok('C7a paper 不覆盖底色（保留默认暖纸观感）',
  !/\.app-shell\.style-paper\s*\{[^}]*--bg\s*:/.test(cssSrc))
for (const id of IDS) {
  if (id === 'paper') continue
  const dark = ((cssSrc.match(new RegExp('\\.app-shell\\.style-' + id + '\\s*\\{([^}]*)\\}')) || [])[1]) || ''
  const light = ((cssSrc.match(new RegExp('\\.app-shell\\.style-' + id + '\\.day\\s*\\{([^}]*)\\}')) || [])[1]) || ''
  const need = ['--bg', '--bg-1', '--bg-2', '--border', '--text', '--text-2']
  ok('C7b style-' + id + ' 深色覆盖整套底色（' + need.join('/') + '）',
    need.every((v) => new RegExp('\\' + v + '\\s*:').test(dark)), dark.slice(0, 80))
  ok('C7c style-' + id + ' 浅色也覆盖整套底色（day 不成黑底黑字）',
    need.every((v) => new RegExp('\\' + v + '\\s*:').test(light)), light.slice(0, 80))
}
ok('C12 每个风格 day 变体定义在基础规则之后（浅色必胜，不被深色覆盖）',
  IDS.filter((i) => i !== 'paper').every((id) => {
    const a = cssSrc.indexOf('.app-shell.style-' + id + ' {')
    const b = cssSrc.indexOf('.app-shell.style-' + id + '.day {')
    return a >= 0 && b > a
  }))
ok('C8 风格选择器带页面前缀（不与通用 chip/preset 撞名）', /\.page-settings\s+\.ps-style-card/.test(cssSrc))
ok('C9 选中态三重标识（selected + ✓ + aria 由 JSX 提供）',
  /\.ps-style-card\.selected\s*\{[^}]*border-color[^}]*\}/.test(cssSrc) && /\.ps-style-on/.test(cssSrc))
ok('C10 明暗选中态有独立样式', /\.page-settings\s+\.ps-appearance\s+\.chip\.on/.test(cssSrc))
ok('C11 硬编码陶土色不再散落（仅 paper 默认保留）',
  (cssSrc.match(/#c98a4b/g) || []).length === 1 && (cssSrc.match(/rgba\(201,138,75/g) || []).length === 0)

// ── D. 接线 ──────────────────────────────────────────────────
console.log('D. 接线：App 全局 class + 设置页选择器')
ok('D1 App 引入真源读取与事件名', /from '@\/lib\/visualStyle'/.test(appSrc) && /readVisualStyle\(\)/.test(appSrc))
ok('D2 App state 从偏好初始化', /useState<string>\(\(\)\s*=>\s*readVisualStyle\(\)\)/.test(appSrc))
ok('D3 app-shell className 带 style- 前缀', /className=\{'app-shell qq-shell style-' \+ visualStyle/.test(appSrc))
ok('D4 App 监听视觉风格事件并 setVisualStyle', /addEventListener\(VISUAL_STYLE_EVENT,\s*onStyle\)/.test(appSrc) && /setVisualStyle\(isVisualStyle/.test(appSrc))
ok('D5 App 监听明暗事件并 setThemeMode', /addEventListener\(APPEARANCE_EVENT,\s*onAppearance\)/.test(appSrc) && /setThemeMode\(isAppearanceMode/.test(appSrc))
ok('D6 监听有对称解绑（不泄漏）', /removeEventListener\(VISUAL_STYLE_EVENT/.test(appSrc) && /removeEventListener\(APPEARANCE_EVENT/.test(appSrc))
ok('D7 设置页引入真源四项能力',
  /VISUAL_STYLES/.test(setSrc) && /APPEARANCE_MODES/.test(setSrc) &&
  /applyVisualStyle,\s*applyAppearanceMode/.test(setSrc) &&
  /VISUAL_STYLE_GROUPS/.test(setSrc) && /visualStylesOf/.test(setSrc))
ok('D8 设置页 data 四项齐备', /visualStyle:\s*readVisualStyle\(\)/.test(setSrc) && /visualStyles:\s*VISUAL_STYLES/.test(setSrc) && /appearanceMode:\s*readAppearanceMode\(\)/.test(setSrc) && /appearanceModes:\s*APPEARANCE_MODES/.test(setSrc))
ok('D9 onLoad / onShow 都回读偏好', /onLoad[\s\S]{0,600}visualStyle:\s*readVisualStyle\(\)/.test(setSrc) && /onShow\(\)[\s\S]{0,220}visualStyle:\s*readVisualStyle\(\)/.test(setSrc))
ok('D10 两个点击方法取 dataset 而非同批 setData 回读', /dataset\.style/.test(setSrc) && /dataset\.mode/.test(setSrc))
ok('D11 风格卡片按分区逐项渲染且可访问性标识完整',
  /d\.visualStyleGroups\.map/.test(setSrc) && /items\.map/.test(setSrc) &&
  /aria-pressed=\{d\.visualStyle === s\.id\}/.test(setSrc) && /✓ 当前使用/.test(setSrc))
ok('D11b 卡片带整套底色预览色块（panel → swatch 渐变）',
  /ps-style-thumb/.test(setSrc) && /linear-gradient\(135deg, ' \+ s\.panel/.test(setSrc))
ok('D11c 分组标题与副标题渲染（参照 QQ 主题面板分区）',
  /ps-style-group/.test(setSrc) && /\{g\.name\}/.test(setSrc) && /\{g\.desc\}/.test(setSrc))
ok('D12 明暗三档逐项渲染', /d\.appearanceModes\.map/.test(setSrc) && /data-mode=\{m\.id\}/.test(setSrc))
ok('D13 原有功能入口未被挤掉', /toggleSection/.test(setSrc) && /reloadAll\(\)/.test(setSrc) && /QQP_URL_DASHBOARD/.test(setSrc))

// ── E. 变异翻红 ──────────────────────────────────────────────
console.log('E. 变异翻红')
{
  const badApp = mutate(appSrc, "'app-shell qq-shell style-' + visualStyle", "'app-shell qq-shell '")
  ok('M1 App 去掉 style- class → D3 翻红', !/className=\{'app-shell qq-shell style-' \+ visualStyle/.test(badApp))
  const badSet = mutate(setSrc, "(d.visualStyle === s.id ? ' selected' : '')", "''")
  ok('M2 设置页去掉选中态 → D11 契约翻红', !/d\.visualStyle === s\.id \? ' selected'/.test(badSet))
  const badCss = mutate(cssSrc, '.app-shell.style-plum.day {', '.app-shell.style-plum.night {')
  ok('M3 删亮色变体 → C6 翻红', !/\.app-shell\.style-plum\.day\s*\{/.test(badCss))
  const badLib = mutate(libSrc,
    'window.dispatchEvent(new CustomEvent(VISUAL_STYLE_EVENT, { detail: safe }))',
    '/* removed */')
  const { M, dispatched } = loadModule(badLib)
  M.applyVisualStyle('ocean')
  ok('M4 去掉事件广播 → 真跑无 detail（翻红）', dispatched.length === 0, JSON.stringify(dispatched))
  const badFallback = mutate(libSrc, "return isVisualStyle(v) ? v : DEFAULT_VISUAL_STYLE", "return 'ocean'")
  const { M: M2, store } = loadModule(badFallback)
  store[M2.VISUAL_STYLE_KEY] = 'bogus'
  ok('M5 非法偏好不回默认 → 真跑翻红', M2.readVisualStyle() === 'ocean')

  // M6：删掉某风格的深色底色 → 「整套底色」判据必须翻红
  const badBg = mutate(cssSrc, '--bg:#141a21; ', '')
  ok('M6 删掉青屿深色 --bg → C7b 判据翻红',
    /\.app-shell\.style-ocean\s*\{[^}]*--bg\s*:/.test(cssSrc) &&
    !/\.app-shell\.style-ocean\s*\{[^}]*--bg\s*:/.test(badBg))

  // M7：把 day 变体提到文件最前（浅色会被深色覆盖）→ C12 顺序判据必须翻红
  const dayBlock = (cssSrc.match(/\.app-shell\.style-ocean\.day\s*\{[^}]*\}/) || [''])[0]
  const reordered = dayBlock ? dayBlock + '\n' + cssSrc.replace(dayBlock, '') : cssSrc
  const orderOk = (s) => {
    const a = s.indexOf('.app-shell.style-ocean {')
    const b = s.indexOf('.app-shell.style-ocean.day {')
    return a >= 0 && b > a
  }
  ok('M7 把 day 变体提到最前 → C12 顺序判据翻红', orderOk(cssSrc) && !!dayBlock && !orderOk(reordered))
}

console.log('\n结果：' + pass + ' PASS / ' + fail + ' FAIL')
process.exit(fail === 0 ? 0 : 1)
