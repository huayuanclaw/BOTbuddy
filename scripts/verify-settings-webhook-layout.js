'use strict'
/**
 * 守卫：设置页「认证与连接」Webhook 行布局（截图：宽屏逐字竖排 / 窄屏输入框被挤出）
 *   根因：global.css 的 .field label 固定 64px + flex-shrink:0 + 不换行控制，
 *         长说明「必须带 ?appId=，否则服务端找不到该机器人的 Secret 验签」
 *         被塞进 label ⇒ 逐字竖排；.field 又是单行 flex ⇒ input 被挤出容器。
 *   修复：短标签 + 独立说明行 + 整行输入框（.ps-webhook-*，仅 .page-settings 子树）。
 *
 * 覆盖：
 *   A. 源码契约：短标签 / 说明逐字保留 / 只读输入框独占行 / CSS 仅作用于设置页 / 全局 .field 未被改
 *   B. Settings TSX 真编译 + 渲染：结构、文本、input 属性与父子关系
 *   C. 变异翻红：说明塞回 label / 去掉 flex 列 / 去掉输入框宽度
 *
 * 运行：node scripts/verify-settings-webhook-layout.js
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const P = {
  page: 'desktop/src/pages/settings/Settings.page.tsx',
  css: 'desktop/src/global.css',
}
const SRC = {}
for (const k of Object.keys(P)) SRC[k] = fs.readFileSync(path.join(ROOT, P[k]), 'utf8')
const ts = require(path.join(ROOT, 'desktop/node_modules/typescript'))

let pass = 0, fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (detail !== undefined ? ' | ' + String(JSON.stringify(detail)).slice(0, 260) : '')) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

// 源码契约判据（A 段验真值，C 段验变异体翻红）
function pageContract(s) {
  return /<label>Webhook 回调地址<\/label>/.test(s) &&
    !/<label>Webhook 回调地址（必须带/.test(s) &&
    /className="ps-webhook-field"/.test(s) &&
    /className="ps-webhook-head"/.test(s) &&
    /必须带 \?appId=，否则服务端找不到该机器人的 Secret 验签/.test(s) &&
    /<input className="input" readOnly value=\{d\.webhookUrl\} \/>/.test(s)
}
function cssContract(s) {
  const rule = (sel, prop) => {
    const i = s.indexOf(sel)
    if (i < 0) return false
    const end = s.indexOf('}', i)
    return end > i && new RegExp(prop).test(s.slice(i, end))
  }
  return rule('.page-settings .ps-webhook-field {', 'flex-direction:\\s*column') &&
    rule('.page-settings .ps-webhook-head {', 'flex-wrap:\\s*wrap') &&
    rule('.page-settings .ps-webhook-head .meta {', 'word-break:\\s*break-word') &&
    rule('.page-settings .ps-webhook-field > .input {', 'width:\\s*100%') &&
    rule('.page-settings .ps-webhook-field > .input {', 'box-sizing:\\s*border-box') &&
    rule('.page-settings .ps-webhook-field > .input {', 'min-width:\\s*0')
}

// ── TSX 渲染桩 ──
const h = (type, props, ...children) => ({ type: type == null ? 'fragment' : type, props: props || {}, children })
function loadPage(src) {
  const out = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React }
  }).outputText
  const stubs = {
    react: { createElement: h, Fragment: 'fragment', default: { createElement: h, Fragment: 'fragment' } },
    '@/wx/page-runtime': { Page: s => s },
    '@/wx': { wx: { showToast: () => {}, setClipboardData: () => {} } },
    '@/lib/api': { call: async () => ({ ok: true, data: {} }), callAuto: async () => ({ ok: true, data: {} }) },
    '@/lib/session': { logout: async () => {} },
    '@/wx/bridge': { getRouter: () => ({ navigate: () => {} }) },
    '@/lib/visualStyle': {
      VISUAL_STYLES: [{ id: 'paper', name: '纸语', desc: '默认', swatch: ['#000000', '#ffffff'] }],
      VISUAL_STYLE_GROUPS: [{ id: 'classic', name: '经典配色', desc: '柔和现代色系' }],
      visualStylesOf: () => [{ id: 'paper', name: '纸语', desc: '默认', swatch: ['#000000', '#ffffff'], panel: '#111111' }],
      APPEARANCE_MODES: [{ id: 'system', name: '跟随系统' }, { id: 'light', name: '浅色' }, { id: 'dark', name: '深色' }],
      readVisualStyle: () => 'paper', readAppearanceMode: () => 'system',
      applyVisualStyle: id => ({ ok: true, id }), applyAppearanceMode: id => ({ ok: true, id }),
      STYLE_FOCUS_KEY: 'bb_focus_settings'
    },
    '@/lib/botGate': { writeBotGate: () => ({ hasBot: true, checked: true }) },
    // 长说明统一收进可折叠的 BriefNote（2026-12-12 简洁化改造）：真跑渲染时会走到它
    '@/components/BriefNote': { __esModule: true, default: 'BriefNote' },
  }
  const m = { exports: {} }
  new Function('require', 'module', 'exports', out)(
    n => { if (Object.prototype.hasOwnProperty.call(stubs, n)) return stubs[n]; if (n.endsWith('.css')) return {}; throw new Error('未打桩: ' + n) },
    m, m.exports)
  return m.exports.SettingsPage
}
function allText(n) {
  if (n == null || typeof n === 'boolean') return ''
  if (Array.isArray(n)) return n.map(allText).join(' ')
  if (typeof n === 'string' || typeof n === 'number') return String(n)
  if (typeof n === 'object' && n.children) return n.children.map(allText).join(' ')
  return ''
}
function nodes(n, out) {
  out = out || []
  if (!n || typeof n !== 'object') return out
  if (Array.isArray(n)) { n.forEach(x => nodes(x, out)); return out }
  if (n.type) { out.push(n); nodes(n.children, out) }
  return out
}
const WEBHOOK = 'http://localhost:3000/webhook/qq?appId=1903406947'

;(async () => {

console.log('=========== 设置页 Webhook 布局守卫 ===========')

section('A. 源码契约')
ok('A1 长说明已从 64px label 拆出：短标签 + 独立说明行（2026-12-12 补 BriefNote 折叠块）', pageContract(SRC.page))
ok('A2 官方说明逐字保留（?appId= / Secret 验签 / sharecode），未因布局优化丢信息',
  /必须带 \?appId=，否则服务端找不到该机器人的 Secret 验签/.test(SRC.page) &&
  /WorkBuddy 托管链接还必须带 sharecode/.test(SRC.page) &&
  /当前接入方式默认是 WebSocket/.test(SRC.page))
ok('A3 CSS 只作用于设置页 .ps-webhook-*：列布局 / 说明换行 / 输入框满宽',
  cssContract(SRC.css) &&
  !/\.field\s+label\s*\{[^}]*width:\s*100%/.test(SRC.css))
ok('A4 全局 .field label 仍是原 64px 规则，未波及其它短标签表单',
  /\.field label \{ width: 64px; flex-shrink: 0;/.test(SRC.css))
ok('A5 所有新规则都限定在 .page-settings 子树（无全局类名泄漏）',
  (() => {
    const rules = SRC.css.split('\n').filter(l => /\.ps-webhook-/.test(l) && /\{/.test(l))
    return rules.length >= 4 && rules.every(l => /^\.page-settings \.ps-webhook-/.test(l.trim()))
  })())

section('B. Settings TSX 真编译 + 渲染')
{
  const spec = loadPage(SRC.page)
  ok('B1 TSX 真编译出 spec，初始 expanded.authInfo=false（默认收起）',
    !!spec && typeof spec.render === 'function' && spec.data.expanded.authInfo === false)
  const inst = Object.assign({}, spec, {
    data: Object.assign({}, spec.data, {
      expanded: Object.assign({}, spec.data.expanded, { authInfo: true }),
      webhookUrl: WEBHOOK,
      tokenInfo: { configured: true, source: 'bot', appId: '1903406947', secretLength: 32, secretPrefix: 'Qi0las' }
    }),
    setData() {}
  })
  const tree = spec.render(inst)
  const ns = nodes(tree, [])
  const field = ns.find(x => x.props && x.props.className === 'ps-webhook-field')
  ok('B2 渲染出 .ps-webhook-field 容器，Webhook 区块可见',
    !!field && /Webhook 回调地址/.test(allText(tree)) && /认证与连接/.test(allText(tree)))
  const head = field && field.children.find(x => x && x.props && x.props.className === 'ps-webhook-head')
  const label = head && head.children.find(x => x && x.type === 'label')
  const labelText = allText(label)
  ok('B3 label 是短标签（≤12 字），不再逐字竖排长说明',
    labelText === 'Webhook 回调地址' && labelText.length <= 12, labelText)
  ok('B4 说明在独立 meta 行，关键文本完整可见',
    /必须带 \?appId=，否则服务端找不到该机器人的 Secret 验签/.test(allText(head)) &&
    !!head.children.find(x => x && x.props && /\bmeta\b/.test(String(x.props.className || ''))))
  const direct = (field ? field.children : []).filter(x => x && typeof x === 'object')
  const input = direct.find(x => x.type === 'input')
  ok('B5 输入框是 field 的直接子节点（独占整行）、只读且 value 为真实地址',
    !!input && input.props.readOnly === true && input.props.value === WEBHOOK &&
    /input/.test(String(input.props.className || '')), input && input.props)
  ok('B6 输入框不再嵌在旧 .field 单行 flex 里',
    !ns.some(x => x.props &&
      String(x.props.className || '').split(/\s+/).indexOf('field') >= 0 &&
      x.children.some(c => c && c.type === 'input' && c.props.value === WEBHOOK)))
}

section('C. 变异翻红（确认判据不是假绿）')
{
  const mutant = SRC.page.replace(
    /<label>Webhook 回调地址<\/label>/,
    '<label>Webhook 回调地址（仅切换成 Webhook 接入时才需要）</label>')
  ok('C1 把长说明塞回 label（复现截图）→ 源码契约翻红',
    mutant !== SRC.page && pageContract(mutant) === false)
  ok('C2 去掉 CSS flex 列 → 布局契约翻红',
    cssContract(SRC.css.replace(
      '.page-settings .ps-webhook-field { display: flex; flex-direction: column;',
      '.page-settings .ps-webhook-field { display: flex; flex-direction: row;')) === false)
  ok('C3 去掉输入框满宽 → 布局契约翻红',
    cssContract(SRC.css.replace('width: 100%; min-width: 0; box-sizing: border-box;', 'width: auto;')) === false)
  ok('C4 变异后 TSX 仍可编译（判据红来自结构而非语法错误）',
    (() => { try { loadPage(mutant); return true } catch (e) { return false } })())
}

console.log('\n=========== 结果：' + pass + ' PASS / ' + fail + ' FAIL ===========')
process.exit(fail ? 1 : 0)

})().catch(e => { console.error(e); process.exit(1) })
