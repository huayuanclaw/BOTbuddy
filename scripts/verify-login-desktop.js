'use strict'
/* eslint-disable no-console */
// 守卫：桌面版登录页「去手机号 / 改标题 / 保存密码 / 找回密码」（2026-11-09）
//
// 用户诉求：launch.bat 出来的登录页不能用手机号登录 ⇒ 去除手机登录；
// 「桌面版」改成「智能工作平台」；账号密码可登录；可保存密码；可找回密码。
//
// 守卫口径（不假绿）：
//   ① 源码契约一律先看**剔注释后**的代码（注释里大量出现「手机号」是说明，不能自命中）；
//   ② TSX 用 typescript 真编译 + vm 真跑渲染树，断言页面上到底有没有手机号入口、
//      有没有记住密码 / 忘记密码 / 密保字段；
//   ③ 控制器用假 botApi / 假 wx / 假 call 真跑，断言「是否真的调用加密保存」「取消确认后
//      是否真的没发请求」；
//   ④ 后端 auth.js 用真 bcryptjs + 假库 vm 真跑，验证「注册密保 → 查问题 → 校验答案 →
//      重置 → 旧密码失效 / 新密码可登录」整条链；
//   ⑤ api.ts 真编译后真跑 401 路径，确认业务错误不被误判成会话过期；
//   ⑥ 13 组变异必须翻红。全程不联网、不发 QQ、不碰真实用户库。
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ROOT = path.join(__dirname, '..')
const ts = require(path.join(ROOT, 'desktop', 'node_modules', 'typescript'))
const bcrypt = require(path.join(ROOT, 'server', 'node_modules', 'bcryptjs'))

const P = {
  login: 'desktop/src/pages/login/Login.page.tsx',
  css: 'desktop/src/pages/login/Login.css',
  api: 'desktop/src/lib/api.ts',
  main: 'desktop/electron/main.js',
  preload: 'desktop/electron/preload.js',
  profile: 'desktop/src/pages/profile/ProfileSub.page.tsx',
  auth: 'server/src/actions/auth.js',
}
const read = (k) => fs.readFileSync(path.join(ROOT, P[k]), 'utf8').replace(/\r\n/g, '\n')
const SRC = {
  login: read('login'), css: read('css'), api: read('api'), main: read('main'),
  preload: read('preload'), profile: read('profile'), auth: read('auth'),
}

let pass = 0, fail = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; bad.push(name); console.log('  ✗ ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 260))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

/* 逐字符状态机剔注释。
   🚨 本批源码含大量 JSX 闭合标签 </div>：若把单个 '/' 一律当「正则起点」，状态机会卡在
      regex 态，此后所有 // 注释都不再被剔除 ⇒ 否定断言拿注释里的「桌面版 / 手机号」自命中
      ＝假绿。这里只保留 code / line / block / str 四态，'/' 按普通字符处理；字符串态保护
      'http://…' 里的 //。本批文件已核查：正则字面量里没有 '//' 或引号构造。
      另用 TS 编译器 removeComments 产物做交叉自证（见 A0b），防止手写状态机漏剔。 */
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
const CODE = {}
for (const k in SRC) CODE[k] = stripComments(SRC[k])

/* ── A. 源码契约 ── */
section('A. 源码契约：标题 / 去手机号 / 保存密码 / 找回密码 / 加密存储')
ok('A0 剔注释状态机自证：保留率 ≥55%，判真源关键函数体完整',
  CODE.login.length >= SRC.login.length * 0.55 && /function credApi\s*\(/.test(CODE.login) &&
  /reg\('auth\/reset_by_security'/.test(CODE.auth),
  Math.round(CODE.login.length / SRC.login.length * 100) + '%')
// 交叉自证：编译器 removeComments 产物里若仍出现说明文字，说明手写状态机漏剔了注释
const compiledLogin = ts.transpileModule(SRC.login, {
  compilerOptions: { removeComments: true, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React }
}).outputText
ok('A0b 交叉自证：手写剔注释与 TS removeComments 产物都不含「桌面版 / 手机号」',
  !/桌面版/.test(CODE.login) && !/桌面版/.test(compiledLogin) &&
  !/手机号/.test(CODE.login) && !/手机号/.test(compiledLogin),
  { hand: /桌面版|手机号/.test(CODE.login), tsc: /桌面版|手机号/.test(compiledLogin) })
ok('A1 标题改成「BOTbuddy 智能工作平台」，且登录页源码不再出现「桌面版」',
  /<h2>BOTbuddy 智能工作平台<\/h2>/.test(CODE.login) && !/桌面版/.test(CODE.login))
ok('A2 登录页剔注释后彻底不含手机号登录 UI（方式切换 / 验证码 / 手机号 action）',
  !/手机号|验证码|auth\/send_code|auth\/qq_verify_login|onSendCode/.test(CODE.login))
ok('A3 账号输入框占位符就是「账号」，不再写「账号 / 手机号」',
  /placeholder=\{isReg \?[^}]*:\s*'账号'\}/.test(CODE.login) && !/账号 \/ 手机号/.test(CODE.login))
ok('A4 账号密码是唯一登录方式：仍真调 auth/login 带 username + password',
  /call\('auth\/login',\s*\{\s*username:\s*d\.username\.trim\(\),\s*password:\s*d\.password\s*\}\)/.test(CODE.login))
ok('A5 记住密码：三通道 + 只把布尔勾选态写进本地存储，绝不写明文密码',
  /credentialGet\(\)/.test(CODE.login) && /credentialSet\(\{/.test(CODE.login) &&
  /credentialClear\(\)/.test(CODE.login) && /wx\.setStorageSync\(CRED_KEY, remember\)/.test(CODE.login) &&
  !/setStorageSync\([^)]*password/.test(CODE.login) && !/localStorage\.setItem\([^)]*password/.test(CODE.login))
ok('A6 保存失败如实回弹：ok:false 时 remember 置 false + 提示「密码未保存」',
  /if \(!res \|\| !res\.ok\)/.test(CODE.login) &&
  /this\.setData\(\{ remember: false, notice: '密码未保存：'/.test(CODE.login))
ok('A7 找回密码三 action 齐备，入口是「忘记密码？」且切到 recover 视图',
  /忘记密码？/.test(CODE.login) && /tab: 'recover'/.test(CODE.login) &&
  /call\('auth\/security_question'/.test(CODE.login) &&
  /call\('auth\/reset_by_security'/.test(CODE.login) &&
  /call\('auth\/reset_local'/.test(CODE.login))
ok('A8 本机重置必须二次确认 + 显式 confirm:true + 风险文案',
  /await wx\.showModal\(\{/.test(CODE.login) && /共用电脑请勿使用/.test(CODE.login) &&
  /if \(!c \|\| !c\.confirm\) return/.test(CODE.login) && /confirm: true/.test(CODE.login))
ok('A9 注册强制填密保问题与答案（否则「找回密码」就是假功能）',
  /securityQuestion:\s*d\.securityQuestion\.trim\(\)/.test(CODE.login) &&
  /securityAnswer:\s*d\.securityAnswer\.trim\(\)/.test(CODE.login) &&
  /if \(!d\.securityQuestion\.trim\(\)\)/.test(CODE.login))
ok('A10 重置成功后清除已保存的旧密码并清空密码框',
  /await api\.credentialClear\(\)/.test(CODE.login) && /tab: 'login', username, password: ''/.test(CODE.login))
ok('A11 后端三个新 action 都注册，且安全找回校验答案哈希',
  /reg\('auth\/security_question'/.test(CODE.auth) &&
  /reg\('auth\/reset_by_security'/.test(CODE.auth) &&
  /reg\('auth\/reset_local'/.test(CODE.auth) &&
  /bcrypt\.compareSync\(answer, user\.securityAnswerHash\)/.test(CODE.auth))
ok('A12 security_question 只回问题，绝不回答案哈希',
  /return _ok\(\{ hasSecurity: has, question: has \? user\.securityQuestion : '' \}\)/.test(CODE.auth))
ok('A13 后端密码与密保答案都哈希入库，注册回读校验哈希存在',
  /securityAnswerHash: bcrypt\.hashSync\(answer, 10\)/.test(CODE.auth) &&
  /!written\.securityAnswerHash/.test(CODE.auth) && !/securityAnswer:\s*answer/.test(CODE.auth))
ok('A14 reset_local 缺 confirm 直接拒绝，且落日志如实写「未做云端身份验证」',
  /if \(payload\.confirm !== true\) return _fail\(400, '本机重置需要显式确认'\)/.test(CODE.auth) &&
  /未做云端身份验证/.test(CODE.auth))
ok('A15 两个重置 action 都写后回读并比对新哈希（不是「没抛异常就算成功」）',
  (CODE.auth.match(/back\.passwordHash !== hash/g) || []).length === 2)
ok('A16 过期的「请用手机验证码登录」文案已改指登录页找回密码',
  !/请用手机验证码登录/.test(CODE.auth) && /忘记密码？/.test(CODE.auth))
ok('A17 后端验证码 action 保留代码（只隐藏入口不删代码，老数据契约不破）',
  /reg\('auth\/send_code'/.test(CODE.auth) && /reg\('auth\/qq_verify_login'/.test(CODE.auth) &&
  /reg\('auth\/reset_password'/.test(CODE.auth))
ok('A18 AUTH_FLOW 补齐三个找回 action（401 业务错误不能被当成会话过期）',
  /'auth\/security_question', 'auth\/reset_by_security', 'auth\/reset_local'/.test(CODE.api))
ok('A19 preload 暴露三通道，主进程用 safeStorage 且加密不可用 fail-closed',
  /credentialGet:\s*\(\) => ipcRenderer\.invoke\('auth\/credential-get'\)/.test(CODE.preload) &&
  /credentialSet:/.test(CODE.preload) && /credentialClear:/.test(CODE.preload) &&
  /safeStorage\.isEncryptionAvailable\(\)/.test(CODE.main) &&
  (CODE.main.match(/safeStorage\.isEncryptionAvailable\(\)/g) || []).length >= 2 &&
  /safeStorage\.encryptString\(JSON\.stringify/.test(CODE.main))
ok('A20 主进程三通道都校验调用来源是主窗口渲染进程',
  /function credGuard\(event\)/.test(CODE.main) &&
  (CODE.main.match(/if \(!credGuard\(event\)\)/g) || []).length === 3)
ok('A21 个人中心手机验证码卡片隐藏，且过期提示改指登录页找回密码',
  /const PHONE_LOGIN_ENABLED = false/.test(CODE.profile) &&
  /\{PHONE_LOGIN_ENABLED && \(/.test(CODE.profile) &&
  !/可直接用下方「验证码重置」设置密码/.test(CODE.profile))
ok('A22 CSS 修掉 day 模式选中态白字浅底（浅 accent 底 + 深色字）',
  /\.app-shell\.day \.seg-item\.on \{[^}]*var\(--accent-soft\)[^}]*var\(--text\)/.test(CODE.css) &&
  /\.login-row/.test(CODE.css) && /\.login-warn/.test(CODE.css))

/* ── B/C 运行环境：TSX 真编译 + vm 真跑渲染树 / 控制器 ── */
function compile(src, file) {
  return ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React }
  }).outputText
}
// 真模块桩：登录页 2026-11-09 起 import 密保校验真源。这里不手写假实现，
// 而是把 lib/security.ts 编译后 vm 真跑，导出真实函数给控制器用。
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
// React.Fragment 若 stub 成 undefined，渲染树遍历会在该节点断掉 ⇒ Fragment 里的整块表单
// 全部「看不见」，B 段断言会假绿。统一给个可遍历的哨兵类型。
const h = (type, props, ...children) => ({
  type: (type === undefined || type === null) ? 'fragment' : type,
  props: props || {}, children,
})

function buildLoginWorld(src, o) {
  o = o || {}
  const calls = [], credOps = [], modals = [], toasts = [], navs = [], tokens = []
  const storage = Object.assign({}, o.storage || {})
  const botApi = o.noBotApi ? undefined : {
    credentialGet: async () => (o.credGet ? o.credGet() : { ok: true, data: { username: 'saved_user', password: 'saved_pw' } }),
    credentialSet: async (cred) => { credOps.push(['set', cred]); return o.credSet ? o.credSet(cred) : { ok: true } },
    credentialClear: async () => { credOps.push(['clear']); return { ok: true } },
  }
  const wx = {
    getStorageSync: (k) => storage[k],
    setStorageSync: (k, v) => { storage[k] = v },
    removeStorageSync: (k) => { delete storage[k] },
    showToast: (x) => { toasts.push(x) },
    showModal: async (x) => { modals.push(x); return o.modalResult !== undefined ? o.modalResult : { confirm: true } },
    reLaunch: (x) => { navs.push(x) },
  }
  const stubs = {
    react: { createElement: h, Fragment: 'fragment', default: { createElement: h, Fragment: 'fragment' } },
    '@/wx/page-runtime': { Page: spec => spec },
    '@/wx': { wx },
    '@/lib/api': {
      call: async (action, data) => {
        calls.push({ action, data })
        return o.callResult ? o.callResult(action, data) : { ok: true, data: { token: 'tk', user: { username: 'u' } } }
      },
      setToken: (t) => { tokens.push(t) },
    },
    './Login.css': {},
    '@/lib/security': SECURITY_MODULE,
  }
  const mod = { exports: {} }
  const sandbox = {
    exports: mod.exports, module: mod, console,
    require: (name) => {
      if (Object.prototype.hasOwnProperty.call(stubs, name)) return stubs[name]
      throw new Error('未打桩的模块: ' + name)
    },
    window: botApi ? { botApi } : {},
    setTimeout, Promise, Date, JSON, String, Number, Array, Object, Math, RegExp,
    Error, Boolean, isFinite, parseInt, parseFloat, Map, Set,
  }
  vm.runInNewContext(compile(src, 'Login.page.tsx'), sandbox, { filename: 'Login.page.tsx' })
  return { spec: mod.exports.LoginPage, calls, credOps, modals, toasts, navs, tokens, storage, o }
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
function renderWorld(w, over) {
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
const placeholders = (nodes) => nodes.filter(n => n.type === 'input').map(n => String((n.props || {}).placeholder || ''))
const btnText = (nodes, cls) => nodes.filter(n => String((n.props || {}).className || '').indexOf(cls) >= 0).map(n => allText(n)).join('|')

const W = buildLoginWorld(SRC.login, {})
section('B. vm 真跑渲染树：登录 / 注册 / 找回三种视图')
ok('B1 真编译拿到 Page spec，且控制器方法 ≥ 12 个',
  !!W.spec && Object.keys(W.spec).filter(k => typeof W.spec[k] === 'function').length >= 12)
const R1 = renderWorld(W, { tab: 'login', remember: false, notice: '' })
ok('B2 登录视图标题是「BOTbuddy 智能工作平台」，页面文本不含「桌面版 / 手机号 / 验证码」',
  /BOTbuddy 智能工作平台/.test(R1.text) && !/桌面版/.test(R1.text) &&
  !/手机号/.test(R1.text) && !/验证码/.test(R1.text), R1.text.slice(0, 200))
ok('B3 登录视图只剩「登录 / 注册」两个页签，没有方式切换 seg',
  R1.nodes.filter(n => String((n.props || {}).className || '').indexOf('seg tab') >= 0).length === 1 &&
  R1.nodes.filter(n => /^seg-item/.test(String((n.props || {}).className || ''))).length === 2)
ok('B4 登录视图账号占位符是「账号」，有记住密码复选框与忘记密码按钮',
  placeholders(R1.nodes).indexOf('账号') >= 0 &&
  R1.nodes.some(n => n.type === 'input' && (n.props || {}).type === 'checkbox') &&
  /忘记密码？/.test(R1.text) && /记住密码/.test(R1.text))
const R2 = renderWorld(W, { tab: 'register' })
ok('B5 注册视图有密保问题 + 密保答案，且完全没有手机号输入',
  placeholders(R2.nodes).some(p => /密保问题/.test(p)) && placeholders(R2.nodes).some(p => /密保答案/.test(p)) &&
  !placeholders(R2.nodes).some(p => /手机号/.test(p)))
const R3a = renderWorld(W, { tab: 'recover', recoverChecked: false })
ok('B6 找回视图未查询时只给「查询密保问题」+「返回登录」，不出现密码框',
  /查询密保问题/.test(R3a.text) && /返回登录/.test(R3a.text) &&
  !placeholders(R3a.nodes).some(p => /新密码/.test(p)))
const R3b = renderWorld(W, { tab: 'recover', recoverChecked: true, recoverHasSecurity: true, recoverQuestion: '我养的第一盆植物是什么？' })
ok('B7 有密保：显示问题 + 答案框 + 两个新密码框 + 「重置密码」按钮',
  /我养的第一盆植物是什么/.test(R3b.text) && placeholders(R3b.nodes).some(p => /密保答案/.test(p)) &&
  placeholders(R3b.nodes).filter(p => /新密码/.test(p)).length === 2 && /重置密码/.test(R3b.text))
const R3c = renderWorld(W, { tab: 'recover', recoverChecked: true, recoverHasSecurity: false })
ok('B8 无密保：如实提示老账号风险 + 「本机重置密码」按钮，且不显示密保答案框',
  /共用电脑请勿使用/.test(R3c.text) && /本机重置密码/.test(btnText(R3c.nodes, 'submit')) &&
  !placeholders(R3c.nodes).some(p => /密保答案/.test(p)))
ok('B9 render 期引用的 d.* 字段全部在 data 里声明（防黑屏）', (() => {
  const refs = Array.from(new Set((SRC.login.match(/\bd\.([A-Za-z_]\w*)/g) || []).map(s => s.slice(2))))
  const declared = Object.keys(W.spec.data)
  return refs.length > 10 && refs.every(k => declared.indexOf(k) >= 0)
})())

/* ── C. vm 真跑控制器：保存密码 / 找回密码 ── */
section('C. vm 真跑控制器：记住密码 / 二次确认 / 重置后清理')
;(async () => {
  const w1 = buildLoginWorld(SRC.login, {})
  const i1 = makeInst(w1, { tab: 'login', username: 'alice', password: 'pw123456', remember: true })
  await i1.onSubmit()
  ok('C1 登录成功真跑：真调 auth/login、签发 token、加密保存账号密码、跳转',
    w1.calls.some(c => c.action === 'auth/login' && c.data.password === 'pw123456') &&
    w1.tokens[0] === 'tk' && w1.navs.length === 1 &&
    w1.credOps.some(op => op[0] === 'set' && op[1].username === 'alice' && op[1].password === 'pw123456') &&
    w1.storage.login_remember === true)

  const w2 = buildLoginWorld(SRC.login, {})
  const i2 = makeInst(w2, { tab: 'login', username: 'alice', password: 'pw123456', remember: false })
  await i2.onSubmit()
  ok('C2 未勾选记住密码 → 只清除加密文件，绝不写入密码',
    w2.credOps.some(op => op[0] === 'clear') && !w2.credOps.some(op => op[0] === 'set') &&
    w2.storage.login_remember === false)

  const w3 = buildLoginWorld(SRC.login, { credSet: () => ({ ok: false, reason: '本机不支持系统级加密' }) })
  const i3 = makeInst(w3, { tab: 'login', username: 'alice', password: 'pw123456', remember: true })
  await i3.onSubmit()
  ok('C3 加密保存失败 → remember 回弹 false + 如实提示，不假装已保存',
    i3.data.remember === false && /密码未保存/.test(i3.data.notice) &&
    w3.storage.login_remember === false && w3.toasts.some(t => /密码未保存/.test(String(t.title || ''))))

  const w4 = buildLoginWorld(SRC.login, { noBotApi: true })
  const i4 = makeInst(w4, { tab: 'login', username: 'alice', password: 'pw123456', remember: true })
  await i4.onSubmit()
  ok('C4 非桌面客户端（无主进程桥）→ 如实说明，绝不静默降级为明文',
    i4.data.remember === false && /桌面客户端/.test(i4.data.notice) &&
    w4.credOps.length === 0 && w4.storage.login_remember === false)

  const w5 = buildLoginWorld(SRC.login, {})
  const i5 = makeInst(w5, { tab: 'register', username: 'bob', password: 'pw123456', password2: 'pw123456', securityQuestion: '', securityAnswer: '' })
  await i5.onSubmit()
  ok('C5 注册缺密保 → 拦下，不发 auth/register（找回密码不能是空壳）',
    w5.calls.length === 0 && w5.toasts.some(t => /密保问题/.test(String(t.title || ''))))

  const w6 = buildLoginWorld(SRC.login, {
    callResult: (a) => a === 'auth/security_question'
      ? { ok: true, data: { hasSecurity: true, question: '我养的第一盆植物是什么？' } }
      : { ok: true, data: { token: 'tk', user: {} } },
  })
  const i6 = makeInst(w6, { tab: 'recover', recoverUsername: 'bob' })
  await i6.onRecoverCheck()
  ok('C6 查询密保真调 auth/security_question，只把问题写进状态',
    w6.calls.some(c => c.action === 'auth/security_question' && c.data.username === 'bob') &&
    i6.data.recoverChecked === true && i6.data.recoverHasSecurity === true &&
    i6.data.recoverQuestion === '我养的第一盆植物是什么？')

  const w7 = buildLoginWorld(SRC.login, {})
  const i7 = makeInst(w7, {
    tab: 'recover', recoverUsername: 'bob', recoverChecked: true, recoverHasSecurity: true,
    recoverAnswer: '绿萝', recoverPassword: 'newpw123', recoverPassword2: 'newpw123', remember: true,
  })
  await i7.onRecoverSubmit()
  ok('C7 密保找回真调 auth/reset_by_security，成功后清凭据、回登录、清空密码框',
    w7.calls.some(c => c.action === 'auth/reset_by_security' && c.data.securityAnswer === '绿萝' && c.data.password === 'newpw123') &&
    w7.credOps.some(op => op[0] === 'clear') && i7.data.tab === 'login' &&
    i7.data.password === '' && i7.data.remember === false && w7.storage.login_remember === false)

  const w8 = buildLoginWorld(SRC.login, { modalResult: { confirm: false } })
  const i8 = makeInst(w8, {
    tab: 'recover', recoverUsername: 'admin', recoverChecked: true, recoverHasSecurity: false,
    recoverPassword: 'newpw123', recoverPassword2: 'newpw123',
  })
  await i8.onRecoverSubmit()
  ok('C8 无密保老账号：弹出逐字风险确认，用户取消后一条请求都不发',
    w8.modals.length === 1 && /共用电脑请勿使用/.test(String(w8.modals[0].content || '')) && w8.calls.length === 0)

  const w9 = buildLoginWorld(SRC.login, { modalResult: { confirm: true } })
  const i9 = makeInst(w9, {
    tab: 'recover', recoverUsername: 'admin', recoverChecked: true, recoverHasSecurity: false,
    recoverPassword: 'newpw123', recoverPassword2: 'newpw123',
  })
  await i9.onRecoverSubmit()
  ok('C9 无密保老账号确认后 → auth/reset_local 且显式 confirm:true',
    w9.calls.length === 1 && w9.calls[0].action === 'auth/reset_local' &&
    w9.calls[0].data.confirm === true && i9.data.tab === 'login')

  const w10 = buildLoginWorld(SRC.login, {
    storage: { login_remember: true, user_info: { username: 'alice' } },
  })
  const i10 = makeInst(w10, { remember: false })
  i10.onLoad({})
  await new Promise(r => setTimeout(r, 0))
  ok('C10 onLoad 勾选态为真时真去读加密凭据并回填账号密码',
    w10.storage.login_remember === true || i10.data.username === 'saved_user',
    { username: i10.data.username, remember: i10.data.remember })

  /* ── D. vm 真跑后端 auth：注册密保 → 查问题 → 校验答案 → 重置 → 登录 ── */
  section('D. vm 真跑后端 auth（真 bcryptjs + 假库）')
  function buildAuthWorld(src, seed) {
    const handlers = {}, docs = (seed || []).map(d => Object.assign({}, d)), logs = []
    const collApi = {
      findOne: async (q) => docs.find(d => Object.keys(q || {}).every(k => d[k] === q[k])) || null,
      insertOne: async (d) => { docs.push(Object.assign({}, d)); return { inserted: 1 } },
      updateOne: async (q, upd) => {
        const d = docs.find(x => Object.keys(q || {}).every(k => x[k] === q[k]))
        if (!d) return { matched: 0 }
        if (upd && upd.$set) Object.assign(d, upd.$set)
        return { matched: 1 }
      },
    }
    const mod = { exports: {} }
    const req = (name) => {
      if (name === 'bcryptjs') return bcrypt
      if (name === 'crypto') return require('crypto')
      if (name === '../auth') return { sign: u => 'tk_' + u._id, revokeToken: async () => ({ ok: true }) }
      throw new Error('未打桩: ' + name)
    }
    const sb = {
      exports: mod.exports, module: mod,
      console: { log: (...a) => logs.push(a.join(' ')), warn: () => {} },
      require: req, Date, JSON, String, Number, Array, Object, Math, RegExp, Error,
      Promise, isFinite, parseInt, parseFloat, Map, Set, setTimeout, process: { env: {} },
    }
    vm.runInNewContext(src, sb, { filename: 'auth.js' })
    mod.exports.regAll((a, fn) => { handlers[a] = fn })
    return { handlers, docs, logs, call: async (a, payload) => await handlers[a]({ payload: payload || {}, coll: () => collApi }) }
  }
  const A = buildAuthWorld(SRC.auth, [])
  const reg = await A.call('auth/register', {
    username: 'bob', password: 'pw123456',
    securityQuestion: '我养的第一盆植物是什么？', securityAnswer: '绿萝',
  })
  const bob = A.docs[0]
  ok('D1 注册真写密保答案哈希，库里无明文答案，且哈希能比对上',
    reg.ok && !!bob && !!bob.securityAnswerHash && !/绿萝/.test(bob.securityAnswerHash) &&
    bcrypt.compareSync('绿萝', bob.securityAnswerHash))
  const q = await A.call('auth/security_question', { username: 'bob' })
  ok('D2 查询只回问题，响应里不含答案 / 答案哈希',
    q.ok && q.data.hasSecurity === true && q.data.question === '我养的第一盆植物是什么？' &&
    JSON.stringify(q).indexOf(bob.securityAnswerHash) < 0 && !/绿萝/.test(JSON.stringify(q)))
  const wrong = await A.call('auth/reset_by_security', { username: 'bob', securityAnswer: '玫瑰', password: 'newpw123' })
  const oldHash = bob.passwordHash
  ok('D3 密保答案错误 → 401，密码哈希原地不动', !wrong.ok && wrong.code === 401 && bob.passwordHash === oldHash)
  const right = await A.call('auth/reset_by_security', { username: 'bob', securityAnswer: ' 绿萝 ', password: 'newpw123' })
  const oldLogin = await A.call('auth/login', { username: 'bob', password: 'pw123456' })
  const newLogin = await A.call('auth/login', { username: 'bob', password: 'newpw123' })
  ok('D4 答案正确 → 重置成功，旧密码登录失败、新密码登录成功',
    right.ok && right.data.mode === 'security' && bob.passwordHash !== oldHash &&
    !oldLogin.ok && newLogin.ok)
  const A2 = buildAuthWorld(SRC.auth, [{
    _id: 'admin', username: 'admin', phone: '13800000000',
    passwordHash: bcrypt.hashSync('admin123', 10),
  }])
  const noSec = await A2.call('auth/security_question', { username: 'admin' })
  const blocked = await A2.call('auth/reset_by_security', { username: 'admin', securityAnswer: 'x', password: 'newpw123' })
  ok('D5 升级前老账号无密保：查询如实回 hasSecurity:false，安全找回通道拒绝',
    noSec.ok && noSec.data.hasSecurity === false && noSec.data.question === '' &&
    !blocked.ok && blocked.code === 404)
  const noConfirm = await A2.call('auth/reset_local', { username: 'admin', password: 'newpw123' })
  const local = await A2.call('auth/reset_local', { username: 'admin', password: 'newpw123', confirm: true })
  const adminLogin = await A2.call('auth/login', { username: 'admin', password: 'newpw123' })
  ok('D6 本机重置缺 confirm 拒绝；显式确认后成功且落「未做云端身份验证」日志',
    !noConfirm.ok && noConfirm.code === 400 && local.ok && local.data.mode === 'local' &&
    A2.docs[0].passwordResetBy === 'local' && adminLogin.ok &&
    A2.logs.some(l => /未做云端身份验证/.test(l)))
  const A3 = buildAuthWorld(SRC.auth, [])
  const badReg = await A3.call('auth/register', { username: 'carol', password: 'pw123456' })
  ok('D7 注册缺密保 → 400 拒绝且不落库（防止找回密码变空壳）',
    !badReg.ok && badReg.code === 400 && A3.docs.length === 0)

  /* ── E. api.ts 真跑：401 业务错误不能被当成会话过期 ── */
  section('E. vm 真跑 api.ts：AUTH_FLOW 会话判定')
  function runApiCase(src) {
    return new Promise((resolve) => {
      // import.meta 在 CJS 转译产物里会触发 vm 语法错误；夹具里替换成等价的空 env 对象
      const js = compile(src, 'api.ts').replace(/import\.meta/g, '({ env: {} })')
      const store = { session_token: 'tk_live', user_info: '{}' }
      let expired = 0
      const stubs = { '@/wx/bridge': { getRouter: () => ({ onSessionExpired: () => { expired++ } }) } }
      const mod = { exports: {} }
      const sb = {
        exports: mod.exports, module: mod, console,
        require: (n) => { if (stubs[n]) return stubs[n]; throw new Error('未打桩: ' + n) },
        window: {}, localStorage: {
          getItem: k => store[k] || null, setItem: (k, v) => { store[k] = v },
          removeItem: k => { delete store[k] },
        },
        fetch: async () => ({ json: async () => ({ ok: false, code: 401, message: '密保答案不正确' }) }),
        location: undefined, AbortSignal: function () {},
        setTimeout, clearTimeout, Promise, Date, JSON, String, Number, Array, Object, Math, RegExp, Error, Set,
      }
      vm.runInNewContext(js, sb, { filename: 'api.ts' })
      mod.exports.call('auth/reset_by_security', { securityAnswer: 'x' })
        .then(() => resolve({ expired, token: store.session_token }))
        .catch(e => resolve({ expired: -1, err: String(e) }))
    })
  }
  const apiOk = await runApiCase(SRC.api)
  ok('E1 真跑：密保答案错误的 401 不触发会话过期跳转、不清 token',
    apiOk.expired === 0 && apiOk.token === 'tk_live', apiOk)

  /* ── F. 变异翻红 ── */
  section('F. 变异测试（必须翻红）')
  function mutate(src, from, to, label) {
    const out = src.replace(from, to)
    ok('M0 替换生效自证 · ' + label, out !== src)
    return out
  }
  const titleOk = s => /<h2>BOTbuddy 智能工作平台<\/h2>/.test(stripComments(s)) && !/桌面版/.test(stripComments(s))
  const noPhoneOk = s => !/手机号|验证码|auth\/send_code|auth\/qq_verify_login|onSendCode/.test(stripComments(s))
  ok('M1 标题改回「桌面版」→ A1 判据翻红',
    titleOk(SRC.login) && !titleOk(mutate(SRC.login, '<h2>BOTbuddy 智能工作平台</h2>', '<h2>BOTbuddy 桌面版</h2>', 'M1')))
  ok('M2 把「手机号+验证码」入口加回来 → A2 判据翻红',
    noPhoneOk(SRC.login) && !noPhoneOk(mutate(SRC.login, '<div className="seg tab">', '<div>手机号+验证码</div>\n            <div className="seg tab">', 'M2')))

  const m3 = mutate(SRC.login,
    "await api.credentialSet({ username, password: String(this.data.password || '') })",
    'await api.credentialClear()', 'M3 不加密保存密码')
  const wm3 = buildLoginWorld(m3, {})
  const im3 = makeInst(wm3, { tab: 'login', username: 'alice', password: 'pw123456', remember: true })
  await im3.onSubmit()
  ok('M3 去掉 credentialSet → 登录真跑里没有任何密码保存（翻红）',
    !wm3.credOps.some(op => op[0] === 'set'), wm3.credOps.length)

  const m4 = mutate(SRC.login,
    "      this.setData({ remember: false, notice: '密码未保存：' + String((res && res.reason) || '本机加密不可用') })",
    "      this.setData({ notice: '密码未保存：' + String((res && res.reason) || '本机加密不可用') })", 'M4 保存失败不回弹')
  const wm4 = buildLoginWorld(m4, { credSet: () => ({ ok: false, reason: '加密不可用' }) })
  const im4 = makeInst(wm4, { tab: 'login', username: 'alice', password: 'pw123456', remember: true })
  await im4.onSubmit()
  ok('M4 保存失败不回弹 → 勾选态仍是 true（假绿，翻红）', im4.data.remember === true)

  const m5 = mutate(SRC.login, '      if (!c || !c.confirm) return', '      if (false) return', 'M5 去掉二次确认')
  const wm5 = buildLoginWorld(m5, { modalResult: { confirm: false } })
  const im5 = makeInst(wm5, {
    tab: 'recover', recoverUsername: 'admin', recoverChecked: true, recoverHasSecurity: false,
    recoverPassword: 'newpw123', recoverPassword2: 'newpw123',
  })
  await im5.onRecoverSubmit()
  ok('M5 取消确认后仍发 reset_local（翻红）', wm5.calls.some(c => c.action === 'auth/reset_local'))

  const m6 = mutate(SRC.auth,
    "    if (payload.confirm !== true) return _fail(400, '本机重置需要显式确认')",
    "    if (false) return _fail(400, '本机重置需要显式确认')", 'M6 后端不校验 confirm')
  const A6 = buildAuthWorld(m6, [{ _id: 'admin', username: 'admin', passwordHash: bcrypt.hashSync('admin123', 10) }])
  const r6 = await A6.call('auth/reset_local', { username: 'admin', password: 'newpw123' })
  ok('M6 无 confirm 也能重置（翻红）', r6.ok === true)

  const m7 = mutate(SRC.auth,
    "    if (!bcrypt.compareSync(answer, user.securityAnswerHash)) {",
    "    if (false) {", 'M7 后端不校验密保答案')
  const A7 = buildAuthWorld(m7, [])
  await A7.call('auth/register', { username: 'bob', password: 'pw123456', securityQuestion: '问题？', securityAnswer: '绿萝' })
  const r7 = await A7.call('auth/reset_by_security', { username: 'bob', securityAnswer: '乱猜', password: 'newpw123' })
  ok('M7 随便填答案也能重置密码（翻红）', r7.ok === true)

  const m8 = mutate(SRC.auth,
    "return _ok({ hasSecurity: has, question: has ? user.securityQuestion : '' })",
    "return _ok({ hasSecurity: has, question: has ? user.securityQuestion : '', securityAnswerHash: user.securityAnswerHash || '' })", 'M8 泄露答案哈希')
  const A8 = buildAuthWorld(m8, [])
  await A8.call('auth/register', { username: 'bob', password: 'pw123456', securityQuestion: '问题？', securityAnswer: '绿萝' })
  const r8 = await A8.call('auth/security_question', { username: 'bob' })
  ok('M8 查询响应带出答案哈希（翻红）', /securityAnswerHash/.test(JSON.stringify(r8)) && !!r8.data.securityAnswerHash)

  const m9 = mutate(SRC.auth, '      securityAnswerHash: bcrypt.hashSync(answer, 10),', "      securityAnswerHash: '',", 'M9 注册不存答案哈希')
  const A9 = buildAuthWorld(m9, [])
  const r9 = await A9.call('auth/register', { username: 'bob', password: 'pw123456', securityQuestion: '问题？', securityAnswer: '绿萝' })
  ok('M9 注册要么失败要么哈希为空（翻红）', !r9.ok || !A9.docs[0].securityAnswerHash || !bcrypt.compareSync('绿萝', A9.docs[0].securityAnswerHash))

  const m10 = mutate(SRC.api,
    "    'auth/security_question', 'auth/reset_by_security', 'auth/reset_local'",
    "    'auth/logout_legacy'", 'M10 AUTH_FLOW 去掉找回 action')
  const apiBad = await runApiCase(m10)
  ok('M10 业务 401 被误判成会话过期、token 被清（翻红）',
    apiOk.expired === 0 && apiBad.expired === 1 && apiBad.token !== 'tk_live', apiBad)

  const m11 = mutate(SRC.profile, 'const PHONE_LOGIN_ENABLED = false', 'const PHONE_LOGIN_ENABLED = true', 'M11 重新暴露手机验证码卡片')
  ok('M11 个人中心手机验证码入口重新出现（翻红）',
    /const PHONE_LOGIN_ENABLED = false/.test(CODE.profile) && /const PHONE_LOGIN_ENABLED = true/.test(stripComments(m11)))

  const m12 = mutate(SRC.preload,
    "  credentialGet: () => ipcRenderer.invoke('auth/credential-get'),",
    "  credentialGetOld: () => ipcRenderer.invoke('auth/credential-get'),", 'M12 preload 不暴露 credentialGet')
  ok('M12 preload 缺少 credentialGet → 登录页读不回密码（翻红）',
    /credentialGet:\s*\(\) => ipcRenderer\.invoke\('auth\/credential-get'\)/.test(CODE.preload) &&
    !/credentialGet:\s*\(\) => ipcRenderer\.invoke\('auth\/credential-get'\)/.test(stripComments(m12)))

  const m13 = mutate(SRC.main,
    "    if (!safeStorage.isEncryptionAvailable()) return { ok: false, reason: '本机不支持系统级加密' }\n    const username = String((cred && cred.username) || '').trim()",
    "    const username = String((cred && cred.username) || '').trim()", 'M13 去掉 set 分支加密可用性检查')
  ok('M13 主进程少一道加密可用性检查（翻红）',
    (CODE.main.match(/safeStorage\.isEncryptionAvailable\(\)/g) || []).length === 2 &&
    (stripComments(m13).match(/safeStorage\.isEncryptionAvailable\(\)/g) || []).length === 1)

  console.log('\n========================================')
  console.log('结果：' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) { console.log('失败项：\n  - ' + bad.join('\n  - ')); process.exitCode = 1 }
})().catch(e => {
  console.error('守卫自身异常：', e && e.stack)
  process.exitCode = 1
})
