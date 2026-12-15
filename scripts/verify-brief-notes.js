#!/usr/bin/env node
/**
 * verify-brief-notes.js —— 简洁说明块守卫。
 *
 * 用户反馈：群管理 / 频道等页面把官方说明整段铺出来，页面像说明书。
 * 方案：统一用 BriefNote —— 默认一行摘要，点「详情」就地展开，完整口径不丢。
 *
 * 断言：
 *   A. 组件与全局样式契约（自动摘要 / 可展开 / aria-expanded / 限高滚动）
 *   B. 页面覆盖：长说明块已迁移，非动态说明不再整段常驻
 *   C. vm 真跑：默认收起、点按钮展开、再点收起
 *   D. 变异翻红：抹掉展开区 / 抹掉点击切换后，行为必须被打回原形
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ts = require(path.join(__dirname, '..', 'desktop', 'node_modules', 'typescript'))

const ROOT = path.resolve(__dirname, '..')
const COMP = path.join(ROOT, 'desktop', 'src', 'components', 'BriefNote.tsx')
const CSS = path.join(ROOT, 'desktop', 'src', 'global.css')
const SRC_ROOT = path.join(ROOT, 'desktop', 'src')

let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (extra ? '\n    ' + extra : '')) }
}
function section(s) { console.log('\n' + s) }

const CODE = fs.readFileSync(COMP, 'utf8')
const CSS_SRC = fs.readFileSync(CSS, 'utf8')

section('A. 组件与样式契约')
ok('A1 BriefNote 默认收起且支持自动摘要',
  /useState\(false\)/.test(CODE) && /summary \|\| autoSummary\(children\)/.test(CODE))
ok('A2 展开区只在 open 时渲染，并保留完整 children',
  /\{open && <div className="brief-note-body">\{children\}<\/div>\}/.test(CODE))
ok('A3 折叠按钮可访问性完整（type=button + aria-expanded）',
  /type="button"/.test(CODE) && /aria-expanded=\{open\}/.test(CODE) && /收起' : '详情/.test(CODE))
ok('A4 全局样式：单行省略 + 限高滚动 + 两种语气',
  /\.brief-note-summary[\s\S]{0,200}text-overflow: ellipsis/.test(CSS_SRC) &&
  /\.brief-note-body[\s\S]{0,220}max-height: 220px/.test(CSS_SRC) &&
  /\.brief-note\.is-warn/.test(CSS_SRC))

section('B. 页面覆盖')
const files = []
;(function walk(d) {
  for (const n of fs.readdirSync(d)) {
    const p = path.join(d, n)
    if (fs.statSync(p).isDirectory()) walk(p)
    else if (/\.tsx$/.test(n)) files.push(p)
  }
})(SRC_ROOT)
const users = files.filter(f => f !== COMP && fs.readFileSync(f, 'utf8').includes('<BriefNote'))
ok('B1 至少 10 个页面已接入 BriefNote', users.length >= 10, '实际 ' + users.length + ' 个')

const clsRe = /(?:^|\s)(?:hint|gec-note|gmg-hint|gmg-tip|gt-notice|psh-hint|psh-pv-tip|subnav-hint)(?:\s|$)/
const leftovers = []
for (const f of files) {
  const src = fs.readFileSync(f, 'utf8')
  const openRe = /<div\b([^>]*?)>/g
  let om
  while ((om = openRe.exec(src))) {
    const cm = om[1].match(/className="([^"]*)"/)
    if (!cm || !clsRe.test(cm[1])) continue
    const openEnd = om.index + om[0].length
    let depth = 1, closeIdx = -1
    const tokRe = /<\/?div\b/g
    tokRe.lastIndex = openEnd
    let t
    while ((t = tokRe.exec(src))) {
      if (t[0].startsWith('</')) { depth--; if (depth === 0) { closeIdx = t.index; break } }
      else depth++
    }
    if (closeIdx < 0) continue
    const inner = src.slice(openEnd, closeIdx)
    if (/\b(?:d|ctx|data)\.[A-Za-z_$]+\b/.test(inner)) continue // 动态错误/状态提示不折叠
    if (/⚠️/.test(inner)) continue                                // 高危配置提醒常驻
    const text = inner.replace(/<[^>]*>/g, ' ').replace(/\{[^}]*\}/g, ' ').replace(/\s+/g, ' ').trim()
    if (text.length < 80) continue
    const line = src.slice(0, om.index).split('\n').length
    leftovers.push(path.relative(ROOT, f) + ':' + line + ' ' + text.slice(0, 60))
  }
}
ok('B2 静态长说明不再整段常驻（动态错误/高危提醒除外）', leftovers.length === 0, leftovers.join('\n'))

section('C. vm 真跑：折叠交互')
const h = (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity) })
function makeEnv(src) {
  let state = false
  const compiled = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React }
  }).outputText
  const sandbox = {
    module: { exports: {} }, exports: {}, console,
    String, Number, Boolean, Object, Array, JSON, Math, RegExp, Error,
    require: n => {
      if (n === 'react') return {
        createElement: h, Fragment: 'fragment',
        default: { createElement: h, Fragment: 'fragment' },
        isValidElement: x => !!(x && typeof x === 'object' && 'props' in x),
        useState: () => [state, next => { state = typeof next === 'function' ? next(state) : next }],
      }
      if (n === '@/components/Icon') return { Ico: 'ico' }
      throw new Error('未打桩模块: ' + n)
    },
  }
  vm.runInNewContext(compiled, sandbox, { filename: 'BriefNote.tsx' })
  const Comp = sandbox.module.exports.default || sandbox.exports.default
  const render = props => Comp(Object.assign({ children: '完整官方口径详情正文' }, props))
  const nodes = tree => {
    const out = []
    ;(function walk(n) {
      if (n == null || typeof n === 'boolean') return
      if (Array.isArray(n)) { n.forEach(walk); return }
      if (typeof n === 'object' && n.type) { out.push(n); n.children.forEach(walk) }
    })(tree)
    return out
  }
  const find = (tree, cls) => nodes(tree).find(n => String(n.props.className || '').split(/\s+/).includes(cls))
  return {
    render,
    click: tree => { const btn = find(tree, 'brief-note-toggle'); if (!btn) throw new Error('找不到折叠按钮'); btn.props.onClick() },
    find,
    nodes,
  }
}
const env = makeEnv(CODE)
const props = { summary: '短摘要', api: 'GET /x' }
const closed = env.render(props)
ok('C1 默认只有摘要，不渲染详情正文',
  !!env.find(closed, 'brief-note-summary') && !env.find(closed, 'brief-note-body') &&
  JSON.stringify(closed).includes('短摘要') && !JSON.stringify(closed).includes('完整官方口径详情正文'))
env.click(closed)
const opened = env.render(props)
ok('C2 点「详情」后完整正文就地展开，按钮变「收起」',
  !!env.find(opened, 'brief-note-body') && JSON.stringify(opened).includes('完整官方口径详情正文') &&
  JSON.stringify(opened).includes('收起'))
env.click(opened)
const reclosed = env.render(props)
ok('C3 再点一次可收起，避免长期占屏', !env.find(reclosed, 'brief-note-body'))

section('D. 变异翻红')
const bodyAnchor = '{open && <div className="brief-note-body">{children}</div>}'
const clickAnchor = 'onClick={() => setOpen(v => !v)}'
ok('D0 变异锚点唯一存在', CODE.includes(bodyAnchor) && CODE.includes(clickAnchor))
const mutBody = CODE.replace(bodyAnchor, '{false && <div className="brief-note-body">{children}</div>}')
const envBody = makeEnv(mutBody)
envBody.click(envBody.render(props))
ok('D1 抹掉展开区 → 点击后详情仍不出现（证明 C2 有意义）',
  !envBody.find(envBody.render(props), 'brief-note-body'))
const mutClick = CODE.replace(clickAnchor, 'onClick={() => {}}')
const envClick = makeEnv(mutClick)
envClick.click(envClick.render(props))
ok('D2 抹掉点击切换 → 详情永远打不开（证明 C2/C3 有意义）',
  !envClick.find(envClick.render(props), 'brief-note-body'))

console.log('\n========================================')
console.log('结果: ' + pass + '/' + (pass + fail) + ' 通过' + (fail ? '，失败 ' + fail : '，全绿'))
process.exit(fail ? 1 : 0)
