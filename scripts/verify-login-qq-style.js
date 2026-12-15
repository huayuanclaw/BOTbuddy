'use strict'
/* eslint-disable no-console */
// 守卫：登录页按 QQ 登录窗口风格重排（2026-12-10）
//
// 用户诉求：先参照 QQ 登录窗口优化，随后要求「只保留中间登录部分、旁边不需要」。
// 本守卫锁定三件事：
//   ① 单栏 QQ 式骨架（渐变底 + 一张居中白卡 + 卡片内表单），卡片外不得再出现
//      顶栏、右栏或任何旁侧装饰；注册入口由卡片内的 seg 页签承担；
//   ② **不能摆假二维码**：本机账号体系没有扫码/短信通道，界面上不得出现
//      二维码、扫一扫字样，也不得塞 img/canvas 冒充扫码区；
//   ③ 最近登录账号下拉只来自本机真实登录记录，绝不编造账号；
//      账号密码 / 记住密码 / 找回密码等既有 77 条契约不被视觉改造破坏。
//
// 口径：TSX 用 typescript 真编译 + vm 真跑渲染树与控制器；CSS 剔注释后看契约；
//       6 处变异必须翻红。全程不联网、不发 QQ、不碰真实用户库。
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ROOT = path.join(__dirname, '..')
const ts = require(path.join(ROOT, 'desktop', 'node_modules', 'typescript'))

const P = {
  login: 'desktop/src/pages/login/Login.page.tsx',
  css: 'desktop/src/pages/login/Login.css',
}
const read = k => fs.readFileSync(path.join(ROOT, P[k]), 'utf8').replace(/\r\n/g, '\n')
const SRC = { login: read('login'), css: read('css') }

let pass = 0, fail = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; bad.push(name); console.log('  ✗ ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 260))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

// 剔注释（CSS 只有 /* */；TSX 用与 verify-login-desktop 同源的四态状态机）
function stripComments(s) {
  let out = '', st = 'code', quote = ''
  for (let i = 0; i < s.length; i++) {
    const c = s[i], n = s[i + 1]
    if (st === 'code') {
      if (c === '/' && n === '/') { st = 'line'; out += '  '; i++; continue }
      if (c === '/' && n === '*') { st = 'block'; out += '  '; i++; continue }
      if (c === "'" || c === '"' || c === '`') { st = 'str'; quote = c; out += c; continue }
      out += c; continue
    }
    if (st === 'line') { if (c === '\n') { st = 'code'; out += '\n' } else out += ' '; continue }
    if (st === 'block') { if (c === '*' && n === '/') { st = 'code'; out += '  '; i++ } else out += (c === '\n' ? '\n' : ' '); continue }
    if (st === 'str') {
      out += c
      if (c === '\\') { out += (s[i + 1] || ''); i++; continue }
      if (c === quote) st = 'code'
      continue
    }
  }
  return out
}
const CODE = { login: stripComments(SRC.login), css: stripComments(SRC.css) }

function compile(src, file) {
  return ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React }
  }).outputText
}
// React.Fragment 若 stub 成 undefined，渲染树会在该节点断掉 ⇒ 断言假绿。
const h = (type, props, ...children) => ({
  type: (type === undefined || type === null) ? 'fragment' : type,
  props: props || {}, children,
})
const SECURITY_MODULE = (function () {
  const src = fs.readFileSync(path.join(ROOT, 'desktop/src/lib/security.ts'), 'utf8')
  const mod = { exports: {} }
  const sb = {
    exports: mod.exports, module: mod, console,
    require: () => ({}),
    String, Number, Array, Object, Math, RegExp, Error, Boolean, Date, JSON,
    Promise, Map, Set, parseInt, parseFloat, isFinite,
  }
  vm.runInNewContext(compile(src, 'security.ts'), sb, { filename: 'security.ts' })
  return mod.exports
})()

function buildWorld(src, o) {
  o = o || {}
  const calls = [], credOps = [], modals = [], toasts = [], navs = [], tokens = []
  const storage = Object.assign({}, o.storage || {})
  const botApi = o.noBotApi ? undefined : {
    credentialGet: async () => ({ ok: true, data: { username: 'saved_user', password: 'saved_pw' } }),
    credentialSet: async cred => { credOps.push(['set', cred]); return { ok: true } },
    credentialClear: async () => { credOps.push(['clear']); return { ok: true } },
  }
  const wx = {
    getStorageSync: k => storage[k],
    setStorageSync: (k, v) => { storage[k] = v },
    removeStorageSync: k => { delete storage[k] },
    showToast: x => { toasts.push(x) },
    showModal: async x => { modals.push(x); return { confirm: true } },
    reLaunch: x => { navs.push(x) },
  }
  const stubs = {
    react: { createElement: h, Fragment: 'fragment', default: { createElement: h, Fragment: 'fragment' } },
    '@/wx/page-runtime': { Page: spec => spec },
    '@/wx': { wx },
    '@/lib/api': {
      call: async (action, data) => {
        calls.push({ action, data })
        return { ok: true, data: { token: 'tk', user: { username: 'u' } } }
      },
      setToken: t => { tokens.push(t) },
    },
    './Login.css': {},
    '@/lib/security': SECURITY_MODULE,
  }
  const mod = { exports: {} }
  const sandbox = {
    exports: mod.exports, module: mod, console,
    require: name => {
      if (Object.prototype.hasOwnProperty.call(stubs, name)) return stubs[name]
      throw new Error('未打桩的模块: ' + name)
    },
    window: botApi ? { botApi } : {},
    setTimeout, Promise, Date, JSON, String, Number, Array, Object, Math, RegExp,
    Error, Boolean, isFinite, parseInt, parseFloat, Map, Set,
  }
  vm.runInNewContext(compile(src, 'Login.page.tsx'), sandbox, { filename: 'Login.page.tsx' })
  return { spec: mod.exports.LoginPage, calls, credOps, modals, toasts, navs, tokens, storage }
}
function treeNodes(node, out) {
  out = out || []
  if (node == null || typeof node === 'boolean') return out
  if (Array.isArray(node)) { node.forEach(n => treeNodes(n, out)); return out }
  if (typeof node === 'object' && node.type) { out.push(node); treeNodes(node.children, out) }
  return out
}
function allText(node) {
  if (node == null || typeof node === 'boolean') return ''
  if (Array.isArray(node)) return node.map(allText).join('')
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (typeof node === 'object' && node.children) return allText(node.children)
  return ''
}
function clsOf(n) { return String((n.props || {}).className || '') }
function byCls(nodes, c) { return nodes.filter(n => clsOf(n).split(/\s+/).indexOf(c) >= 0) }
function render(w, over) {
  const data = Object.assign({}, w.spec.data, over || {})
  const ctx = Object.assign({}, w.spec, { data, setData(patch) { Object.assign(data, patch) } })
  const tree = w.spec.render(ctx)
  return { data, ctx, tree, nodes: treeNodes(tree), text: allText(tree) }
}
function makeInst(w, over) {
  const data = Object.assign({}, w.spec.data, over || {})
  const inst = { data, setData(patch) { Object.assign(data, patch) } }
  for (const k of Object.keys(w.spec)) {
    if (k === 'data' || k === 'render' || k === 'name') continue
    if (typeof w.spec[k] === 'function') inst[k] = w.spec[k].bind(inst)
  }
  return inst
}

/* ── 判据函数（供变异测试复用） ── */
const noFakeCode = nodes => {
  const panel = byCls(nodes, 'login-panel')[0]
  if (!panel) return false
  const sub = treeNodes(panel)
  return !/二维码|扫一扫|扫码登录/.test(allText(panel)) &&
    !sub.some(n => n.type === 'img' || n.type === 'canvas')
}
// 「只需要保留中间部分登录」：白卡里只有一个表单栏，卡片外不许再有顶栏/右栏
const singleCardOk = nodes => {
  const panel = byCls(nodes, 'login-panel')[0]
  if (!panel) return false
  const sub = treeNodes(panel)
  return byCls(sub, 'login-main').length === 1 &&
    byCls(sub, 'login-aside').length === 0 &&
    byCls(nodes, 'login-topbar').length === 0
}
const avatarOk = nodes => {
  const av = byCls(nodes, 'login-avatar')[0]
  return !!av && allText(av) === 'A'
}
const recoverLinkOk = nodes => {
  const link = byCls(nodes, 'login-field-link')[0]
  return !!link && /忘记密码？/.test(allText(link)) && link.props.onClick === 'onGoRecover'
}
// ctx 上的方法在 vm 里是同一个函数引用，比较名字更稳：render 时把方法名挂到 stub 上
function namedCtx(w, over) {
  const data = Object.assign({}, w.spec.data, over || {})
  const ctx = Object.assign({}, w.spec, { data, setData(patch) { Object.assign(data, patch) } })
  for (const k of Object.keys(w.spec)) {
    if (typeof w.spec[k] === 'function' && k !== 'render') ctx[k] = k
  }
  const tree = w.spec.render(ctx)
  return { data, ctx, tree, nodes: treeNodes(tree), text: allText(tree) }
}
const cssBareOk = c => /\.content\.content-bare\s*\{\s*padding:\s*0/.test(c)
const cssSkelOk = c =>
  c.indexOf('width: min(480px, 100%)') >= 0 &&
  c.indexOf('display: block') >= 0 &&
  c.indexOf('@media (max-width: 820px)') >= 0 &&
  c.indexOf('.login-aside') < 0 &&
  c.indexOf('.login-topbar') < 0 &&
  c.indexOf('grid-template-columns') < 0
const cssThemeOk = c => /\.login-wrap\s*\{[\s\S]*?--lg-panel:/.test(c) &&
  /\.app-shell:not\(\.day\)\s+\.login-wrap\s*\{[\s\S]*?--lg-panel:/.test(c) &&
  (c.match(/--lg-text:/g) || []).length >= 2
const cssButtonOk = c => /\.login-wrap\s+\.btn\.submit\s*\{[^}]*linear-gradient/.test(c) &&
  /\.login-field\s*\{[^}]*border-radius:\s*12px/.test(c) &&
  /\.login-wrap\s+\.login-remember\s+input\[type="checkbox"\]\s*\{[^}]*border-radius:\s*50%/.test(c)
const cssLegacyOk = c => /\.app-shell\.day \.seg-item\.on \{[^}]*var\(--accent-soft\)[^}]*var\(--text\)/.test(c) &&
  /\.login-row/.test(c) && /\.login-warn/.test(c)

/* ── A. 源码契约（剔注释后） ── */
section('A. 源码契约：既有能力不被视觉改造破坏')
ok('A1 界面源码不含「桌面版 / 手机号 / 验证码」（剔注释后）',
  !/桌面版|手机号|验证码/.test(CODE.login))
ok('A2 标题契约 <h2>BOTbuddy 智能工作平台</h2> 原样保留',
  /<h2>BOTbuddy 智能工作平台<\/h2>/.test(CODE.login))
ok('A3 不引入任何图片/画布假二维码',
  !/<img|<canvas|二维码|扫一扫|qrcode/i.test(CODE.login))
ok('A4 最近账号只从本机存储读，密码不进列表',
  /RECENT_KEY/.test(CODE.login) && /_rememberRecent/.test(CODE.login) &&
  !/setStorageSync\(RECENT_KEY[^\n]*password/.test(CODE.login))
ok('A5 render 期引用的 d.* 全在 data 声明（防黑屏）', (() => {
  const refs = Array.from(new Set((SRC.login.match(/\bd\.([A-Za-z_]\w*)/g) || []).map(s => s.slice(2))))
  const declared = Object.keys(buildWorld(SRC.login).spec.data)
  return refs.length > 12 && refs.every(k => declared.indexOf(k) >= 0)
})())

/* ── B. vm 真跑渲染树：QQ 式双栏 ── */
section('B. vm 真跑渲染树：单栏卡 / 徽标 / 找回入口 / 无假二维码')
const W = buildWorld(SRC.login)
const WN = buildWorld(SRC.login)
const R = namedCtx(WN, { tab: 'login', username: 'admin', notice: '' })
ok('B1 根节点是 .login-wrap，白卡内只有登录表单栏，没有右栏/顶栏',
  byCls(R.nodes, 'login-wrap').length === 1 && singleCardOk(R.nodes))
ok('B2 注册入口由卡片内 seg 页签承担，窗口角落不再另摆旁侧入口',
  (() => {
    const reg = byCls(R.nodes, 'seg-item').filter(n => /注册账号/.test(allText(n)))[0]
    return !!reg && reg.props['data-tab'] === 'register' && reg.props.onClick === 'onTab' &&
      byCls(R.nodes, 'login-top-register').length === 0
  })())
ok('B3 彩色字标与副标题都在卡片内',
  byCls(R.nodes, 'login-logo').length === 1 && /BOTbuddy 智能工作平台/.test(R.text))
ok('B4 仍是 seg tab 容器 + 2 个页签，文案对齐 QQ「账密登录 | 注册账号」',
  byCls(R.nodes, 'seg').length === 1 && byCls(R.nodes, 'seg-item').length === 2 &&
  /账密登录/.test(R.text) && /注册账号/.test(R.text))
ok('B5 账号框首字徽标随输入变化（admin → A）', avatarOk(R.nodes))
ok('B6 密码框内嵌「忘记密码？」并真绑 onGoRecover', recoverLinkOk(R.nodes))
ok('B7 蓝色主按钮文案仍是「登录」，className 保留 btn submit',
  (() => {
    const b = R.nodes.filter(n => /\bsubmit\b/.test(clsOf(n)))[0]
    return !!b && /^登录$/.test(allText(b).trim())
  })())
ok('B8 卡片内无二维码/扫一扫字样、无 img/canvas 冒充扫码区', noFakeCode(R.nodes))
ok('B9 整页渲染文本不含禁用词',
  !/桌面版|手机号|验证码|二维码|扫一扫/.test(R.text), R.text.slice(0, 200))
ok('B10 注册 / 找回两个视图仍是同一张单栏卡（不黑屏、不冒出旁栏）',
  singleCardOk(namedCtx(WN, { tab: 'register' }).nodes) &&
  singleCardOk(namedCtx(WN, { tab: 'recover' }).nodes))
ok('B11 找回视图有「← 返回登录」并真绑 onBackLogin',
  (() => {
    const r = namedCtx(WN, { tab: 'recover' })
    const b = byCls(r.nodes, 'login-back')[0]
    return !!b && /返回登录/.test(allText(b)) && b.props.onClick === 'onBackLogin'
  })())

/* ── C. vm 真跑控制器：最近账号只记真账号 ── */
section('C. vm 真跑控制器：最近登录账号 / 切换页签 / 不存密码')
const W2 = buildWorld(SRC.login)
const empty = namedCtx(W2, { tab: 'login', recentUsers: [], recentOpen: false })
ok('C1 无历史账号时，下拉按钮与列表都不渲染（不编造账号）',
  byCls(empty.nodes, 'login-field-more').length === 0 &&
  byCls(empty.nodes, 'login-recent').length === 0)
const two = namedCtx(W2, { tab: 'login', recentUsers: ['alice', 'bob'], recentOpen: false })
ok('C2 有 2 个真实历史账号才出现下拉按钮；未展开时不渲染列表',
  byCls(two.nodes, 'login-field-more').length === 1 && byCls(two.nodes, 'login-recent').length === 0)
const opened = namedCtx(W2, { tab: 'login', recentUsers: ['alice', 'bob'], recentOpen: true })
ok('C3 展开后列出 2 项真实账号、data-name 正确、带点击空白关闭遮罩',
  (() => {
    const items = byCls(opened.nodes, 'login-recent-item')
    return items.length === 2 && items.map(n => n.props['data-name']).join(',') === 'alice,bob' &&
      byCls(opened.nodes, 'login-recent-mask').length === 1
  })())
;(async () => {
  const w3 = buildWorld(SRC.login)
  const i3 = makeInst(w3, { tab: 'login', username: '', recentUsers: ['alice'], recentOpen: false })
  i3.onToggleRecent()
  ok('C4a onToggleRecent 真的把下拉打开', i3.data.recentOpen === true)
  i3.onCloseRecent()
  ok('C4b onCloseRecent 真的把下拉关掉', i3.data.recentOpen === false)
  i3.onToggleRecent()
  i3.onPickRecent({ currentTarget: { dataset: { name: 'bob' } } })
  ok('C4c 点选历史账号真回填 username 并收起下拉',
    i3.data.username === 'bob' && i3.data.recentOpen === false)
  i3.onPickRecent({ currentTarget: { dataset: {} } })
  ok('C4d 空 data-name 不乱改账号（fail-closed）', i3.data.username === 'bob')

  const w4 = buildWorld(SRC.login)
  const i4 = makeInst(w4, { tab: 'login', username: 'carol', password: 'pw123456', remember: false })
  await i4.onSubmit()
  const list = w4.storage.login_recent
  ok('C5 登录成功真跑：最近账号只写账号名，列表里没有密码',
    Array.isArray(list) && list.indexOf('carol') === 0 &&
    JSON.stringify(list).indexOf('pw123456') < 0 &&
    w4.calls.some(c => c.action === 'auth/login'), JSON.stringify(list))

  const w5 = buildWorld(SRC.login, { storage: { login_recent: ['a', 'b', 'c', 'd', 'e'] } })
  const i5 = makeInst(w5, {})
  i5._rememberRecent('a')
  ok('C6a 重复账号去重且不改变顺序', w5.storage.login_recent.join(',') === 'a,b,c,d,e')
  i5._rememberRecent('z')
  ok('C6b 新账号插到最前且列表上限 5 条', w5.storage.login_recent.join(',') === 'z,a,b,c,d')

  const w6 = buildWorld(SRC.login)
  const i6 = makeInst(w6, { tab: 'login' })
  i6.onGoRegister()
  const toReg = i6.data.tab === 'register'
  i6.onGoLogin()
  ok('C7 顶部注册 / 返回登录入口真切 tab（不是装饰按钮）', toReg && i6.data.tab === 'login')

  /* ── D. CSS 契约 ── */
  section('D. CSS 契约：渐变铺满 / 单栏卡 / 明暗两套 / 既有规则保留')
  ok('D1 .content.content-bare 清掉全局内边距，渐变铺满', cssBareOk(CODE.css))
  ok('D2 单栏 480px 白卡 + 窄窗口适配 + 无右栏/顶栏 CSS', cssSkelOk(CODE.css))
  ok('D3 明暗两套 --lg-* 都显式给出前景色（不会白底白字）', cssThemeOk(CODE.css))
  ok('D4 蓝色渐变主按钮 + 胶囊输入框 + 圆形勾选', cssButtonOk(CODE.css))
  ok('D5 verify-login-desktop 的 A22 三条历史规则仍保留', cssLegacyOk(CODE.css))

  /* ── E. 变异翻红 ── */
  section('E. 变异测试（必须翻红）')
  function mutate(src, from, to, label) {
    const out = src.replace(from, to)
    ok('M0 替换生效自证 · ' + label, out !== src)
    return out
  }
  const m1 = mutate(SRC.login, '          </section>\n        </div>\n\n        {recentOn &&',
    '          </section>\n          <aside className="login-aside" />\n        </div>\n\n        {recentOn &&', 'E1 重新冒出旁栏')
  ok('E1 右栏重新出现 → B1 单栏判据翻红',
    singleCardOk(R.nodes) && !singleCardOk(namedCtx(buildWorld(m1), { tab: 'login', username: 'admin' }).nodes))
  const m2 = mutate(SRC.login,
    '<button className="login-field-link" onClick={ctx.onGoRecover}>忘记密码？</button>',
    '<span className="login-field-link">找回密码</span>', 'E2 找回入口被换掉')
  ok('E2 密码框找回入口丢失 → B6 判据翻红',
    recoverLinkOk(R.nodes) && !recoverLinkOk(namedCtx(buildWorld(m2), { tab: 'login' }).nodes))
  const m3 = mutate(SRC.login,
    '<span className="login-avatar" aria-hidden="true">{initial}</span>', '', 'E3 首字徽标被删')
  ok('E3 账号框首字徽标消失 → B5 判据翻红',
    avatarOk(R.nodes) && !avatarOk(namedCtx(buildWorld(m3), { tab: 'login', username: 'admin' }).nodes))
  const m4 = mutate(SRC.login, 'recentUsers: [] as string[]', "recentUsers: ['假账号'] as string[]", 'E4 编造历史账号')
  ok('E4 凭空塞一个历史账号 → C1「无历史不渲染」翻红',
    byCls(empty.nodes, 'login-field-more').length === 0 &&
    byCls(namedCtx(buildWorld(m4), { tab: 'login' }).nodes, 'login-field-more').length === 1)
  const m5 = mutate(SRC.css, '.content.content-bare { padding: 0; }', '', 'E5 去掉内边距清零')
  ok('E5 渐变不再铺满 → D1 判据翻红',
    cssBareOk(CODE.css) && !cssBareOk(stripComments(m5)))
  const m6 = mutate(SRC.login, '本机账号体系 · 账号与数据仅保存在这台电脑', '扫描二维码登录', 'E6 摆假二维码')
  ok('E6 界面出现「二维码」→ B8 不编造判据翻红',
    noFakeCode(R.nodes) && !noFakeCode(namedCtx(buildWorld(m6), { tab: 'login' }).nodes))

  console.log('\n========================================')
  console.log('结果：' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) { console.log('失败项：\n  - ' + bad.join('\n  - ')); process.exitCode = 1 }
})().catch(e => {
  console.error('守卫自身异常：', e && e.stack)
  process.exitCode = 1
})
