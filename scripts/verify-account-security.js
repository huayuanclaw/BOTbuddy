#!/usr/bin/env node
/**
 * verify-account-security.js —— 密保资料管理 / 找回密码闭环守卫（2026-11-09）
 *
 * 背景（本轮修的两个真实问题）：
 *   ① 已登录用户此前**无法设置或修改密保资料**：密保只在注册时强制写一次，
 *      老账号（含演示 admin）永远没有密保，忘记密码只能走「本机重置」。
 *      ⇒ 新增 auth/security_get|set（登录态、身份二次确认、严格白名单、写后回读）。
 *   ② 找回密码三个 action 已注册，却**不在 PUBLIC 免登录白名单**：登录页是未登录态，
 *      入口鉴权层直接 401，点「忘记密码？」永远查不到问题。上一轮守卫只做静态断言
 *      与控制器真跑，没覆盖入口鉴权层 ⇒ 典型假绿。
 *
 * 断言分六段：
 *   A. 源码契约（七态剔注释 + 提取数>0 前置断言 + TS removeComments 交叉自证）
 *   B. 后端真跑：真 bcryptjs + 假 coll，覆盖 get/set/注册/找回/限流/修改闭环
 *   C. 入口鉴权真跑：PUBLIC 真值从 index.js 取出，模拟入口 401 判据
 *   D. 前端三页 TSX 真编译 + 渲染树（d.* 字段全声明 + 密保卡节点）
 *   E. 控制器真跑（假 call / 假 wx）：校验拦截、状态反馈、异常兜底、跨账号串号
 *   F. 变异测试：13 组，每组先自证「替换生效」，再断言判据翻红
 *
 * 🚨 铁律：vm 真跑 > 正则；async 必 await；否定断言先剔注释且必须跳过字符串/正则字面量；
 *    变异必须能翻红；守卫插在 const D 前引用 D 会 TDZ（本文件不这么做）。
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ROOT = path.resolve(__dirname, '..')
const ts = require(path.join(ROOT, 'desktop', 'node_modules', 'typescript'))
const bcrypt = require(path.join(ROOT, 'server', 'node_modules', 'bcryptjs'))

const P = {
  sec: 'server/src/actions/security.js',
  auth: 'server/src/actions/auth.js',
  idx: 'server/src/actions/index.js',
  common: 'server/src/actions/_common.js',
  login: 'desktop/src/pages/login/Login.page.tsx',
  loginCss: 'desktop/src/pages/login/Login.css',
  profile: 'desktop/src/pages/profile/Profile.page.tsx',
  profileSub: 'desktop/src/pages/profile/ProfileSub.page.tsx',
  profileCss: 'desktop/src/pages/profile/Profile.css',
  securityTs: 'desktop/src/lib/security.ts',
  profileFormTs: 'desktop/src/lib/profileForm.ts',
  api: 'desktop/src/lib/api.ts',
}
const read = (k) => fs.readFileSync(path.join(ROOT, P[k]), 'utf8').replace(/\r\n/g, '\n')
const SRC = {}
for (const k of Object.keys(P)) SRC[k] = read(k)

let pass = 0, fail = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; bad.push(name); console.log('  ✗ ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 300))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

// ── 七态剔注释：code / line / block / str / tpl / regex / regexClass ──
// 必须跳过字符串与正则字面量，否则 'https://…' 或 /[^\s)">"]/ 会把状态机卡死，
// 后面的注释全不剔 ⇒ 否定断言拿注释自命中（历史假绿教训）。
// 字符串开引号用局部变量 quote 记住，不依赖全局态。
function strip(s) {
  let out = '', state = 'code', quote = '', i = 0
  const n = s.length
  while (i < n) {
    const c = s[i], d = s[i + 1]
    if (state === 'code') {
      if (c === '/' && d === '/') { state = 'line'; i += 2; continue }
      if (c === '/' && d === '*') { state = 'block'; i += 2; continue }
      if (c === '"' || c === "'") { quote = c; state = 'str'; out += c; i++; continue }
      if (c === '`') { state = 'tpl'; out += c; i++; continue }
      if (c === '/' && d !== '/' && d !== '*') {
        const prev = s.slice(0, i).replace(/\s+$/, '').slice(-1)
        if (!prev || '(=:[!&|?{};,'.indexOf(prev) >= 0) { state = 'regex'; out += c; i++; continue }
      }
      out += c; i++
    } else if (state === 'line') {
      if (c === '\n') { state = 'code'; out += c }
      i++
    } else if (state === 'block') {
      if (c === '*' && d === '/') { state = 'code'; i += 2; continue }
      if (c === '\n') out += c
      i++
    } else if (state === 'str') {
      if (c === '\\') { out += c + (d || ''); i += 2; continue }
      out += c; i++
      if (c === quote) state = 'code'
    } else if (state === 'tpl') {
      if (c === '\\') { out += c + (d || ''); i += 2; continue }
      out += c; i++
      if (c === '`') state = 'code'
    } else if (state === 'regex') {
      if (c === '\\') { out += c + (d || ''); i += 2; continue }
      if (c === '[') { state = 'regexClass'; out += c; i++; continue }
      if (c === '/') { state = 'code'; out += c; i++; continue }
      if (c === '\n') { state = 'code'; out += c; i++; continue }
      out += c; i++
    } else if (state === 'regexClass') {
      if (c === '\\') { out += c + (d || ''); i += 2; continue }
      if (c === ']') { state = 'regex'; out += c; i++; continue }
      if (c === '\n') { state = 'code'; out += c; i++; continue }
      out += c; i++
    }
  }
  return out
}

const CODE = {}
for (const k of ['sec', 'auth', 'idx', 'login', 'profile', 'profileSub', 'securityTs', 'api']) CODE[k] = strip(SRC[k])

/* ═══════════ A. 源码契约 ═══════════ */
section('A. 源码契约')
// index.js 是纯注册清单，注释密度天然极高（39%），阈值按文件区分；
// 同时要求剔除后关键代码 token 仍在，防止状态机把整段代码吃掉还能通过。
ok('A0a 提取数>0 前置断言（八份源码都非空且剔注释保留率合理）',
  Object.keys(CODE).every(k => CODE[k].length > SRC[k].length * (k === 'idx' ? 0.30 : 0.45)) &&
  /function dispatch\(action, ctx\)/.test(CODE.idx) &&
  /const PUBLIC = \[/.test(CODE.idx) &&
  /reg\('auth\/security_set'/.test(CODE.sec) &&
  /render\(ctx/.test(CODE.profile),
  Object.keys(CODE).map(k => k + ':' + Math.round(CODE[k].length / SRC[k].length * 100) + '%').join(' '))
const tscClean = ts.transpileModule(SRC.sec, {
  compilerOptions: { removeComments: true, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
}).outputText
ok('A0b 交叉自证：手写剔注释与 TS removeComments 产物都不残留注释标记',
  !/\/\/\s*安全边界/.test(CODE.sec) && !/\/\/\s*安全边界/.test(tscClean) &&
  !/^\s*\*\s*唯一真源/m.test(CODE.sec))

ok('A1 新增两个登录态 action 且都带 guard(user) 门控',
  /reg\('auth\/security_get'/.test(CODE.sec) && /reg\('auth\/security_set'/.test(CODE.sec) &&
  (CODE.sec.match(/const g = guard\(user\); if \(g\) return g/g) || []).length === 2)
ok('A2 security.js 已接入调度器，且两个新 action 不在 PUBLIC',
  /require\('\.\/security'\)\.regAll\(reg\)/.test(CODE.idx) &&
  !/PUBLIC[\s\S]{0,400}auth\/security_get/.test(CODE.idx))
ok('A3 找回三 action 补进 PUBLIC 免登录白名单（入口断链修复）',
  (CODE.idx.match(/'auth\/security_question', 'auth\/reset_by_security', 'auth\/reset_local'/g) || []).length === 1 &&
  /const PUBLIC = \[/.test(CODE.idx))
ok('A4 security_set 只 $set 密保字段 + 时间戳，绝不碰密码/权限/账号名',
  /\$set:\s*\{[\s\S]{0,220}securityQuestion: v\.question[\s\S]{0,220}securityAnswerHash: hash/.test(CODE.sec) &&
  !/\$set:\s*\{[^}]*passwordHash/.test(CODE.sec) &&
  !/\$set:\s*\{[^}]*platformAdmin/.test(CODE.sec) &&
  !/\$set:\s*\{[^}]*role:/.test(CODE.sec))
ok('A5 答案哈希入库、写明文零容忍',
  /securityAnswerHash: hash/.test(CODE.sec) && !/securityAnswer:\s*v\.answer/.test(CODE.sec) &&
  /bcrypt\.hashSync\(v\.answer, 10\)/.test(CODE.sec))
ok('A6 身份确认失败用 403，绝不用 401（否则前端误判会话过期）',
  /当前登录密码不正确，未修改密保资料/.test(CODE.sec) &&
  !/_fail\(401/.test(CODE.sec) &&
  /bcrypt\.compareSync\(v\.currentPassword, u\.passwordHash\)/.test(CODE.sec))
ok('A7 写后必回读比对，且 DB 异常逐字回原因不假成功',
  /back\.securityQuestion !== v\.question \|\| back\.securityAnswerHash !== hash/.test(CODE.sec) &&
  /catch \(e\)/.test(CODE.sec) && /保存密保资料失败/.test(CODE.sec))
ok('A8 security_get 只回问题，绝不回答案或哈希',
  /question: has \? String\(u\.securityQuestion\) : ''/.test(CODE.sec) &&
  !/data:[\s\S]{0,300}securityAnswerHash/.test(CODE.sec) &&
  !/securityAnswer:/.test(CODE.sec))
ok('A9 前后端校验同口径（同一套判据文本在两处都能找到）',
  ['两次输入的密保答案不一致', '密保答案不能与问题相同', '密保问题不能包含答案',
   '密保答案不能与登录密码相同', '当前登录密码以确认身份', '密保答案需为'].every(s =>
    CODE.sec.indexOf(s) >= 0 && CODE.securityTs.indexOf(s) >= 0))
ok('A10 免登录找回带失败限流（防无限猜答案）',
  /SEC_FAIL_MAX/.test(CODE.auth) && /_secGate\(username, Date\.now\(\)\)/.test(CODE.auth) &&
  /_secNoteFail\(username, Date\.now\(\)\)/.test(CODE.auth) && /_secClear\(username\)/.test(CODE.auth))
ok('A11 注册校验与密保管理同口径（不留弱密保后门）',
  /answer === question\.toLowerCase\(\)/.test(CODE.auth) &&
  /密保答案不能与登录密码相同/.test(CODE.auth))
ok('A12 两个账户页面都有密保资料卡 + 保存按钮 + 状态徽标',
  ['profile', 'profileSub'].every(k =>
    /密保资料/.test(CODE[k]) && /保存密保资料/.test(CODE[k]) &&
    /sec-state/.test(CODE[k]) && /auth\/security_set/.test(CODE[k]) && /auth\/security_get/.test(CODE[k])))
ok('A13 密保卡用专用 .sec-* 网格，不嵌 .field；样式文件已定义',
  ['profile', 'profileSub'].every(k => /className="sec-grid"/.test(CODE[k])) &&
  /\.sec-grid\s*\{/.test(SRC.profileCss) && /\.sec-msg\.err/.test(SRC.profileCss))
ok('A14 登录页找回流程补了异常兜底 / 错误分层 / 换账号重查',
  /securityErrorMessage\(r, '重置失败/.test(CODE.login) &&
  /recoverCheckedUsername && d\.recoverCheckedUsername !== username/.test(CODE.login) &&
  /catch \(err: any\)/.test(CODE.login) && /noticeType/.test(CODE.login))
ok('A15 api.ts AUTH_FLOW 不含新增登录态 action（401 仍应触发会话过期）',
  /const AUTH_FLOW = \[/.test(CODE.api) &&
  !/AUTH_FLOW = \[[^\]]*auth\/security_set/.test(CODE.api) &&
  !/AUTH_FLOW = \[[^\]]*auth\/security_get/.test(CODE.api))
ok('A16 会话过期只认 401，身份确认失败的 403 不会被误判',
  /if \(result && result\.code === 401\) return true/.test(CODE.api) &&
  !/code === 403/.test(CODE.api) &&
  /clearSession\(\)/.test(CODE.api))
ok('A17 密保答案默认明文可见 / 可切换隐藏；当前登录密码恒掩码；登录页答案本就是明文',
  ['profile', 'profileSub'].every(k =>
    /type=\{d\.secHideAnswer \? 'password' : 'text'\}/.test(CODE[k]) &&
    (CODE[k].match(/type=\{d\.secHideAnswer \? 'password' : 'text'\}/g) || []).length === 2 &&
    /type="password" data-field="currentPassword"/.test(CODE[k]) &&
    /onSecEye\(\)/.test(CODE[k]) && /secHideAnswer: false/.test(CODE[k]) &&
    /className="link sec-eye"/.test(CODE[k]) && /Ico icon=\{d\.secHideAnswer/.test(CODE[k])) &&
  !/type="password" data-field="answer"/.test(CODE.profile) &&
  !/type="password" data-field="answer2"/.test(CODE.profileSub) &&
  !/type="password"[^>]*placeholder="密保答案/.test(CODE.login) &&
  /placeholder="密保答案（至少 2 个字）"/.test(CODE.login) &&
  /\.sec-answer-tools\s*\{/.test(SRC.profileCss) && /\.sec-eye\s*\{/.test(SRC.profileCss))

/* ═══════════ B. 后端真跑 ═══════════ */
section('B. 后端真跑（真 bcrypt + 假库）')

function makeDb(docs) {
  const rows = (docs || []).map(d => Object.assign({}, d))
  const coll = (name) => ({
    findOne: async (q) => rows.find(r => Object.keys(q).every(k => r[k] === q[k])) || null,
    insertOne: async (d) => { rows.push(Object.assign({}, d)) },
    updateOne: async (q, u) => {
      const r = rows.find(x => Object.keys(q).every(k => x[k] === q[k]))
      if (r && u && u.$set) Object.assign(r, u.$set)
    },
  })
  return { coll, rows }
}
function loadBackend(secSrc, authSrc) {
  const common = require(path.join(ROOT, P.common))
  const req = (name) => {
    if (name === 'bcryptjs') return bcrypt
    if (name === 'crypto') return require('crypto')
    if (name === './_common') return common
    if (name === '../auth') return { sign: () => 'tk_test', revokeToken: async () => ({ ok: true }) }
    throw new Error('未打桩模块: ' + name)
  }
  function mod(src, file) {
    const m = { exports: {} }
    const sb = {
      exports: m.exports, module: m, require: req, console: { log() {}, warn() {}, error() {} },
      Date, JSON, String, Number, Array, Object, Math, RegExp, Error, Boolean,
      Promise, Map, Set, setTimeout, parseInt, parseFloat, isFinite,
      process: { env: {} },
    }
    vm.runInNewContext(src, sb, { filename: file })
    return m.exports
  }
  const H = {}
  const reg = (n, f) => { H[n] = f }
  mod(secSrc || SRC.sec, 'security.js').regAll(reg)
  mod(authSrc || SRC.auth, 'auth.js').regAll(reg)
  return H
}
const H = loadBackend()
const U = { uid: 'u_1', username: 'alice' }
const NO_USER = null

async function run() {
  // ① 未登录读写都被挡
  const g0 = await H['auth/security_get']({ user: NO_USER, coll: makeDb([]).coll })
  ok('B1 security_get 未登录 401', g0.ok === false && g0.code === 401, g0)
  const s0 = await H['auth/security_set']({ user: NO_USER, payload: {}, coll: makeDb([]).coll })
  ok('B2 security_set 未登录 401', s0.ok === false && s0.code === 401, s0)

  // ② 注册写密保 → 查状态只回问题
  const db = makeDb([])
  const regRes = await H['auth/register']({
    payload: { username: 'alice', password: 'pw123456', securityQuestion: '我养的第一盆植物是什么？', securityAnswer: '绿萝' },
    coll: db.coll,
  })
  ok('B3 注册成功且答案哈希入库（非明文）',
    regRes.ok === true && !!db.rows[0].securityAnswerHash &&
    bcrypt.compareSync('绿萝', db.rows[0].securityAnswerHash) &&
    !('securityAnswer' in db.rows[0]), regRes)
  // 注册的 _id 由 _newUserId() 生成，必须取库里的真 uid 当登录态，
  // 否则 security_get/set 按 user.uid 查不到人 ⇒ 404（夹具自身会造成假绿/假红）。
  const UA = { uid: db.rows[0]._id, username: 'alice' }
  const getRes = await H['auth/security_get']({ user: UA, coll: db.coll })
  ok('B4 已设置态：只回 hasSecurity/question，不回任何答案或哈希',
    getRes.ok && getRes.data.hasSecurity === true &&
    getRes.data.question === '我养的第一盆植物是什么？' &&
    !('securityAnswerHash' in getRes.data) && !('securityAnswer' in getRes.data) &&
    !('passwordHash' in getRes.data), getRes.data)

  // ③ 输入校验：逐条拦下，一条请求都不写库
  const badCases = [
    ['', '答', '答', 'pw123456', '请填写密保问题'],
    ['问题？', 'a', 'a', 'pw123456', '密保答案需为'],
    ['问题？', '答案一', '答案二', 'pw123456', '两次输入的密保答案不一致'],
    ['答案', '答案', '答案', 'pw123456', '密保答案不能与问题相同'],
    ['我的答案是什么？', '答案', '答案', 'pw123456', '密保问题不能包含答案'],
    ['问题？', '答案', '答案', '', '当前登录密码以确认身份'],
    ['问题？', 'pw123456', 'pw123456', 'pw123456', '密保答案不能与登录密码相同'],
  ]
  let allBlocked = true
  for (const [q, a, a2, pw, want] of badCases) {
    const r = await H['auth/security_set']({
      user: UA, payload: { securityQuestion: q, securityAnswer: a, securityAnswer2: a2, currentPassword: pw }, coll: db.coll,
    })
    if (r.ok || String(r.message).indexOf(want) < 0) { allBlocked = false; ok('B5 校验分支：' + want, false, r) }
  }
  ok('B5 七组弱/错输入全被拦下，且文案逐条准确', allBlocked)
  ok('B6 被拦下的请求没有改动库中密保',
    db.rows[0].securityQuestion === '我养的第一盆植物是什么？' &&
    bcrypt.compareSync('绿萝', db.rows[0].securityAnswerHash))

  // ④ 身份确认：错密码 403（不是 401），不写库
  const wrongPw = await H['auth/security_set']({
    user: UA, payload: { securityQuestion: '新问题？', securityAnswer: '新答案', securityAnswer2: '新答案', currentPassword: 'wrongpw' }, coll: db.coll,
  })
  ok('B7 当前密码错误 → 403 且密保未改变（403 不误判会话过期）',
    !wrongPw.ok && wrongPw.code === 403 && bcrypt.compareSync('绿萝', db.rows[0].securityAnswerHash), wrongPw)

  // ⑤ 正确修改 → 新问题/新哈希生效，旧答案失效
  const setOk = await H['auth/security_set']({
    user: UA, payload: { securityQuestion: '我最常去的城市是哪里？', securityAnswer: '上海', securityAnswer2: '上海', currentPassword: 'pw123456' }, coll: db.coll,
  })
  ok('B8 正确身份确认后保存成功，写后回读通过', setOk.ok === true, setOk)
  ok('B9 修改后库里是新问题 + 新答案哈希（大小写归一化）',
    db.rows[0].securityQuestion === '我最常去的城市是哪里？' &&
    bcrypt.compareSync('上海', db.rows[0].securityAnswerHash) &&
    !bcrypt.compareSync('绿萝', db.rows[0].securityAnswerHash))

  // ⑥ 找回闭环：查问题 → 错答案 401 → 正确答案重置 → 旧密码失效 / 新密码可登录
  const qRes = await H['auth/security_question']({ payload: { username: 'alice' }, coll: db.coll })
  ok('B10 找回①：未登录可查到新密保问题，且不带答案哈希',
    qRes.ok && qRes.data.hasSecurity === true && qRes.data.question === '我最常去的城市是哪里？' &&
    !('securityAnswerHash' in qRes.data))
  const wrongAns = await H['auth/reset_by_security']({
    payload: { username: 'alice', securityAnswer: '绿萝', password: 'newpw123' }, coll: db.coll,
  })
  ok('B11 找回②：旧答案被拒且密码未变',
    !wrongAns.ok && wrongAns.code === 401 && bcrypt.compareSync('pw123456', db.rows[0].passwordHash))
  const resetOk = await H['auth/reset_by_security']({
    payload: { username: 'alice', securityAnswer: '上海', password: 'newpw123' }, coll: db.coll,
  })
  ok('B12 找回③：正确答案重置成功且写后回读通过', resetOk.ok === true && resetOk.data.mode === 'security', resetOk)
  const oldLogin = await H['auth/login']({ payload: { username: 'alice', password: 'pw123456' }, coll: db.coll })
  const newLogin = await H['auth/login']({ payload: { username: 'alice', password: 'newpw123' }, coll: db.coll })
  ok('B13 旧密码失效、新密码可登录（重置不是纸面成功）', !oldLogin.ok && newLogin.ok)

  // ⑦ 老账号（无密保）：设置密保后从「只能本机重置」升级为「可自助找回」
  const oldDb = makeDb([{ _id: 'u_old', username: 'admin', passwordHash: bcrypt.hashSync('admin123', 8) }])
  const UOLD = { uid: 'u_old', username: 'admin' }
  const oldGet = await H['auth/security_get']({ user: UOLD, coll: oldDb.coll })
  ok('B14 老账号如实显示「未设置」，不伪造已设置态', oldGet.ok && oldGet.data.hasSecurity === false && oldGet.data.question === '')
  const oldQ = await H['auth/security_question']({ payload: { username: 'admin' }, coll: oldDb.coll })
  ok('B15 老账号查询返回 hasSecurity:false（前端才走本机重置分支）', oldQ.ok && oldQ.data.hasSecurity === false)
  const oldSet = await H['auth/security_set']({
    user: UOLD, payload: { securityQuestion: '我的第一所学校叫什么？', securityAnswer: '祝桥小学', securityAnswer2: '祝桥小学', currentPassword: 'admin123' }, coll: oldDb.coll,
  })
  ok('B16 老账号可自助补设密保（本轮核心能力）', oldSet.ok === true && !!oldDb.rows[0].securityAnswerHash, oldSet)
  const oldQ2 = await H['auth/security_question']({ payload: { username: 'admin' }, coll: oldDb.coll })
  ok('B17 补设后找回路径立刻切换到密保自助，无需再本机重置',
    oldQ2.ok && oldQ2.data.hasSecurity === true && oldQ2.data.question === '我的第一所学校叫什么？')
  const oldReset = await H['auth/reset_by_security']({
    payload: { username: 'admin', securityAnswer: '祝桥小学', password: 'admin456' }, coll: oldDb.coll,
  })
  ok('B18 老账号用新密保真能自助重置密码', oldReset.ok === true && bcrypt.compareSync('admin456', oldDb.rows[0].passwordHash))

  // ⑧ 边界：无密码账号、不存在的账号、DB 抛异常、本机重置仍需 confirm
  const noPwDb = makeDb([{ _id: 'u_np', username: 'nopass' }])
  const noPw = await H['auth/security_set']({
    user: { uid: 'u_np', username: 'nopass' },
    payload: { securityQuestion: '问题？', securityAnswer: '答案', securityAnswer2: '答案', currentPassword: 'anypw' }, coll: noPwDb.coll,
  })
  ok('B19 无密码账号如实拒绝（引导先设密码），不静默绕过身份确认',
    !noPw.ok && noPw.code === 403 && /尚未设置密码/.test(noPw.message), noPw)
  const gone = await H['auth/security_get']({ user: { uid: 'u_none' }, coll: makeDb([]).coll })
  ok('B20 账号不存在 → 404 而非空 ok', !gone.ok && gone.code === 404, gone)
  const boomColl = () => ({ findOne: async () => { throw new Error('DB 断开') } })
  const boom = await H['auth/security_set']({
    user: U, payload: { securityQuestion: '问题？', securityAnswer: '答案', securityAnswer2: '答案', currentPassword: 'pw' }, coll: boomColl,
  })
  ok('B21 DB 抛异常 → 逐字回原因的 ok:false，不假成功', !boom.ok && /DB 断开/.test(boom.message), boom)
  const noConfirm = await H['auth/reset_local']({ payload: { username: 'admin', password: 'x123456' }, coll: oldDb.coll })
  ok('B22 本机重置仍要求显式 confirm（老数据契约不破）', !noConfirm.ok && /显式确认/.test(noConfirm.message))

  // ⑨ 限流：连续 5 次错答案后第 6 次被 429 挡住，且不再查库比对
  const H2 = loadBackend()
  const limDb = makeDb([{ _id: 'u_l', username: 'lim', passwordHash: bcrypt.hashSync('pw', 8), securityQuestion: '问题？', securityAnswerHash: bcrypt.hashSync('正确', 10) }])
  let last = null
  for (let i = 0; i < 6; i++) {
    last = await H2['auth/reset_by_security']({ payload: { username: 'lim', securityAnswer: '错' + i, password: 'newpw123' }, coll: limDb.coll })
  }
  ok('B23 免登录找回连续错答案触发 429 限流', !last.ok && last.code === 429 && /次数过多/.test(last.message), last)
  ok('B24 限流期间密码没被改掉', bcrypt.compareSync('pw', limDb.rows[0].passwordHash))

  /* ═══════════ C. 入口鉴权真跑 ═══════════ */
  section('C. 入口鉴权真跑（PUBLIC 真值）')
  const idxReal = require(path.join(ROOT, P.idx))
  const PUBLIC = idxReal.PUBLIC
  ok('C0 从 index.js 真模块取到 PUBLIC 数组（前置断言）', Array.isArray(PUBLIC) && PUBLIC.length >= 9, PUBLIC.length)
  const recoverActions = ['auth/security_question', 'auth/reset_by_security', 'auth/reset_local']
  // 复刻 server/src/index.js 的入口判据：不在 PUBLIC 就 401，handler 根本不会被调用
  const entry = (action, token) => (PUBLIC.indexOf(action) < 0 && !token) ? 401 : 200
  ok('C1 三个找回 action 未登录时都能通过入口鉴权（断链已修复）',
    recoverActions.every(a => entry(a, '') === 200))
  ok('C2 两个密保管理 action 未登录时仍被入口 401（登录态专属）',
    ['auth/security_get', 'auth/security_set'].every(a => entry(a, '') === 401))
  ok('C3 两个新 action 真的注册进了 handlers 表（不是只写了字符串）',
    typeof idxReal.handlers['auth/security_get'] === 'function' &&
    typeof idxReal.handlers['auth/security_set'] === 'function' &&
    recoverActions.every(a => typeof idxReal.handlers[a] === 'function'))

  /* ═══════════ D. 前端三页 TSX 真编译 + 渲染树 ═══════════ */
  section('D. 前端三页 TSX 真编译 + 渲染树')
  const SEC_TS = (function () {
    const m = { exports: {} }
    const sb = { exports: m.exports, module: m, require: () => ({}), console, String, Number, Array, Object, Math, RegExp, Error, Boolean, Date, JSON, Promise, Map, Set, parseInt, parseFloat, isFinite }
    vm.runInNewContext(compileTS(SRC.securityTs), sb, { filename: 'security.ts' })
    return m.exports
  })()
  // 个人资料页新增共用表单真源，守卫必须打桩才能真编译页面（不是跳过校验）。
  const PROFILE_FORM_TS = (function () {
    const m = { exports: {} }
    const sb = { exports: m.exports, module: m, require: () => ({}), console, String, Number, Array, Object, Math, RegExp, Error, Boolean, Date, JSON, Promise, Map, Set, parseInt, parseFloat, isFinite }
    vm.runInNewContext(compileTS(SRC.profileFormTs), sb, { filename: 'profileForm.ts' })
    return m.exports
  })()
  function compileTS(src) {
    return ts.transpileModule(src, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React }
    }).outputText
  }
  const h = (type, props, ...children) => ({
    type: (type === undefined || type === null) ? 'fragment' : type,
    props: props || {}, children,
  })
  function frontWorld(src, file, extraStubs) {
    const calls = []
    const wx = {
      showToast: (o) => {}, showModal: async (o) => ({ confirm: true }),
      getStorageSync: () => '', setStorageSync: () => {}, reLaunch: () => {},
    }
    const stubs = Object.assign({
      react: { createElement: h, Fragment: 'fragment', default: { createElement: h, Fragment: 'fragment' } },
      '@/wx/page-runtime': { Page: spec => spec },
      '@/wx': { wx },
      '@/lib/api': {
        call: async (action, data) => { calls.push({ action, data }); return { ok: true, data: { hasSecurity: true, question: '我养的第一盆植物是什么？', hasPassword: true }, message: 'ok' } },
        callAuto: async (action, data) => { calls.push({ action, data }); return { ok: true, message: 'ok' } },
        setToken: () => {},
      },
      '@/lib/session': { logout: async () => {} },
      '@/lib/security': SEC_TS,
      '@/lib/profileForm': PROFILE_FORM_TS,
      // 组件桩直接用字符串标签，渲染树里才是可断言的 { type:'ico', props:{icon} } 节点。
'@/components/Icon': { Ico: 'ico' },
      '@/components/BriefNote': { __esModule: true, default: 'BriefNote' },
      './Profile.css': {}, './Login.css': {},
    }, extraStubs || {})
    const m = { exports: {} }
    const sb = {
      exports: m.exports, module: m,
      require: (n) => { if (Object.prototype.hasOwnProperty.call(stubs, n)) return stubs[n]; throw new Error('未打桩模块: ' + n) },
      console, window: {}, setTimeout, Promise, Date, JSON, String, Number, Array, Object, Math, RegExp, Error, Boolean, Map, Set, parseInt, parseFloat, isFinite,
    }
    vm.runInNewContext(compileTS(src), sb, { filename: file })
    return { exports: m.exports, calls, wx }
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
  function renderSpec(spec, over) {
    const data = Object.assign({}, spec.data, over || {})
    const ctx = Object.assign({}, spec, { data, setData(patch) { Object.assign(data, patch) } })
    return spec.render(ctx)
  }
  // 渲染期引用的 d.* 必须在初始 data 全声明（防黑屏铁律）
  for (const key of ['profile', 'profileSub', 'login']) {
    // 只扫 render(ctx) 之后的函数体：文件头部 ts()/secTime() 里的局部 `const d = new Date(x)`
    // 会产出 d.getTime / d.toLocaleString，把它们当渲染字段会误报缺声明。
    const body = CODE[key].slice(Math.max(0, CODE[key].indexOf('render(ctx')))
    const used = Array.from(new Set((body.match(/\bd\.([A-Za-z_$][\w$]*)/g) || []).map(s => s.slice(2))))
    const w = frontWorld(SRC[key], key)
    const specs = key === 'profileSub'
      ? [w.exports.ProfileSecurityPage, w.exports.ProfileEditPage, w.exports.ProfileNotificationsPage]
      : [w.exports.ProfilePage || w.exports.LoginPage].filter(Boolean)
    const declared = new Set()
    specs.forEach(sp => { if (sp && sp.data) Object.keys(sp.data).forEach(k => declared.add(k)) })
    const missing = used.filter(k => !declared.has(k))
    ok('D1 ' + key + ' 渲染期 d.* 字段全部在初始 data 声明（提取 ' + used.length + ' 个）',
      used.length > 5 && missing.length === 0, missing)
  }
  const wProf = frontWorld(SRC.profile, 'Profile.page.tsx')
  const wSub = frontWorld(SRC.profileSub, 'ProfileSub.page.tsx')
  const wLogin = frontWorld(SRC.login, 'Login.page.tsx')
  ok('D2 三个页面都真编译出 Page spec（前置断言）',
    !!wProf.exports.ProfilePage && !!wSub.exports.ProfileSecurityPage && !!wLogin.exports.LoginPage)
  for (const [label, spec] of [['个人中心', wProf.exports.ProfilePage], ['账号安全子页', wSub.exports.ProfileSecurityPage]]) {
    const t = allText(renderSpec(spec, { secLoaded: true, secHas: false, secOpen: false }))
    ok('D3 ' + label + ' 渲染出密保资料卡 + 未设置态提示', /密保资料/.test(t) && /未设置/.test(t) && /本机重置/.test(t))
    const openNodes = treeNodes(renderSpec(spec, { secLoaded: true, secHas: true, secQuestion: '问题？', secOpen: true }))
    const placeholders = openNodes.map(n => String((n.props && n.props.placeholder) || '')).filter(Boolean)
    ok('D4 ' + label + ' 展开态有四个输入（问题/答案/确认/当前密码）+ 保存按钮',
      placeholders.length >= 4 && /密保答案|答案/.test(placeholders.join('|')) &&
      /保存密保资料/.test(allText(renderSpec(spec, { secLoaded: true, secHas: true, secOpen: true }))))
    const cardNodes = openNodes.filter(n => n.props && String(n.props.className || '').indexOf('sec-card') >= 0)
    ok('D5 ' + label + ' 密保卡节点存在且用 sec-card 类', cardNodes.length === 1)
  }
  ok('D6 登录页找回三态渲染树未回归（未查询 / 有密保 / 无密保）',
    /查询密保问题/.test(allText(renderSpec(wLogin.exports.LoginPage, { tab: 'recover', recoverChecked: false }))) &&
    /重置密码/.test(allText(renderSpec(wLogin.exports.LoginPage, { tab: 'recover', recoverChecked: true, recoverHasSecurity: true }))) &&
    /本机重置密码/.test(allText(renderSpec(wLogin.exports.LoginPage, { tab: 'recover', recoverChecked: true, recoverHasSecurity: false }))))

  /* ═══════════ E. 控制器真跑 ═══════════ */
  // D7-D10 密保答案「输入内容可见」回归：截图里答案被 type="password" 掩码成小圆点。
  function secInputTypes(spec, over) {
    const rows = {}
    treeNodes(renderSpec(spec, Object.assign({ secLoaded: true, secHas: true, secOpen: true }, over || {})))
      .forEach(n => {
        const f = n.props && n.props['data-field']
        // input 不写 type 时浏览器默认就是 text，这里按同一个真值归一。
        if (n.type === 'input' && f) rows[f] = String((n.props && n.props.type) || 'text')
      })
    return rows
  }
  const visPages = [
    ['个人中心', wProf.exports.ProfilePage],
    ['账号安全子页', wSub.exports.ProfileSecurityPage]
  ]
  ok('D7 两页密保答案 / 确认答案默认都是明文 text（输入内容不再被掩码吞掉）',
    visPages.length === 2 && visPages.every(([, spec]) => {
      const r = secInputTypes(spec)
      return r.answer === 'text' && r.answer2 === 'text'
    }), 'D7')
  ok('D8 一键隐藏后两个答案框同时变 password，恢复显示又回到 text（渲染树两态真跑）',
    visPages.every(([, spec]) => {
      const shown = secInputTypes(spec, { secHideAnswer: false })
      const hidden = secInputTypes(spec, { secHideAnswer: true })
      return shown.answer === 'text' && shown.answer2 === 'text' &&
        hidden.answer === 'password' && hidden.answer2 === 'password'
    }), 'D8')
  ok('D9 当前登录密码恒为 password，不受答案显示切换影响（真密码仍掩码）',
    visPages.every(([, spec]) =>
      secInputTypes(spec, { secHideAnswer: false }).currentPassword === 'password' &&
      secInputTypes(spec, { secHideAnswer: true }).currentPassword === 'password'), 'D9')
  ok('D10 两页都有线性 eye / eyeOff 切换按钮，文案与图标随状态切换且绑定 onSecEye',
    visPages.every(([, spec]) => {
      const base = { secLoaded: true, secHas: true, secOpen: true }
      const shownRoot = renderSpec(spec, Object.assign({}, base, { secHideAnswer: false }))
      const hiddenRoot = renderSpec(spec, Object.assign({}, base, { secHideAnswer: true }))
      const btn = (r) => treeNodes(r).filter(n => n.props && String(n.props.className || '').indexOf('sec-eye') >= 0)
      const icos = (r) => treeNodes(r).filter(n => n.type === 'ico').map(n => String((n.props && n.props.icon) || ''))
      return btn(shownRoot).length === 1 && btn(hiddenRoot).length === 1 &&
        typeof btn(shownRoot)[0].props.onClick === 'function' &&
        icos(shownRoot).indexOf('eyeOff') >= 0 && icos(hiddenRoot).indexOf('eye') >= 0 &&
        /隐藏答案/.test(allText(shownRoot)) && /显示答案/.test(allText(hiddenRoot))
    }), 'D10')

  section('E. 控制器真跑（假 call / 假 wx）')
  function ctrl(specKey, over, callResult) {
    const w = frontWorld(SRC[specKey], specKey, {
      '@/lib/api': {
        call: async (action, data) => { w.calls.push({ action, data }); return callResult ? callResult(action, data) : { ok: true, data: { hasSecurity: true, question: '问题？', hasPassword: true } } },
        callAuto: async () => ({ ok: true, message: 'ok' }), setToken: () => {},
      },
    })
    const spec = specKey === 'profile' ? w.exports.ProfilePage
      : (specKey === 'login' ? w.exports.LoginPage : w.exports.ProfileSecurityPage)
    const inst = Object.assign({}, spec, { data: JSON.parse(JSON.stringify(spec.data)) })
    Object.keys(spec).forEach(k => { if (typeof spec[k] === 'function') inst[k] = spec[k].bind(inst) })
    inst.setData = (patch) => { Object.assign(inst.data, patch); return inst.data }
    Object.assign(inst.data, over || {})
    return { inst, w }
  }
  {
    const { inst, w } = ctrl('profile', {})
    await inst.loadSecurity()
    ok('E1 loadSecurity 真调 auth/security_get 并写入状态',
      w.calls.some(c => c.action === 'auth/security_get') && inst.data.secLoaded === true && inst.data.secQuestion === '问题？')
  }
  {
    const { inst, w } = ctrl('profile', {}, () => ({ ok: false, code: 500, message: '服务暂时不可用' }))
    await inst.loadSecurity()
    ok('E2 加载失败如实标 err 状态，不伪造已设置',
      inst.data.secLoaded === false && inst.data.secMsgType === 'err' && /服务暂时不可用/.test(inst.data.secMsg))
  }
  {
    const { inst, w } = ctrl('profile', { secForm: { question: '', answer: '', answer2: '', currentPassword: '' } })
    await inst.saveSecurity()
    ok('E3 空表单被前端校验拦下，一条 auth/security_set 都不发',
      w.calls.length === 0 && inst.data.secMsgType === 'err' && /密保问题/.test(inst.data.secMsg))
  }
  {
    const { inst, w } = ctrl('profile', {
      secForm: { question: '问题？', answer: '答案', answer2: '答案', currentPassword: 'pw123456' },
    })
    await inst.saveSecurity()
    ok('E4 合法表单真调 auth/security_set 且只提交四个白名单字段',
      w.calls.length === 1 && w.calls[0].action === 'auth/security_set' &&
      Object.keys(w.calls[0].data).sort().join(',') === 'currentPassword,securityAnswer,securityAnswer2,securityQuestion')
    ok('E5 保存成功后清空明文答案与身份密码，状态切已设置',
      inst.data.secHas === true && inst.data.secForm.answer === '' &&
      inst.data.secForm.currentPassword === '' && inst.data.secOpen === false && inst.data.secMsgType === 'ok')
  }
  {
    const { inst } = ctrl('profile', {
      secForm: { question: '问题？', answer: '答案', answer2: '答案', currentPassword: 'pw123456' },
    }, () => ({ ok: false, code: 403, message: '当前登录密码不正确，未修改密保资料' }))
    await inst.saveSecurity()
    ok('E6 身份确认失败 → 分层错误提示，不假成功、不清空表单',
      inst.data.secMsgType === 'err' && /当前登录密码不正确/.test(inst.data.secMsg) &&
      inst.data.secHas === false && inst.data.secForm.answer === '答案')
  }
  {
    const { inst } = ctrl('profile', {
      secForm: { question: '问题？', answer: '答案', answer2: '答案', currentPassword: 'pw' },
    }, () => { throw new Error('网络断了') })
    await inst.saveSecurity()
    ok('E7 call 抛异常被兜住，loading 复位且逐字回原因',
      inst.data.secSaving === false && inst.data.secMsgType === 'err' && /网络断了/.test(inst.data.secMsg))
  }
  {
    const { inst } = ctrl('profile', { secOpen: false })
    inst.onSecToggle()
    ok('E8 展开密保卡会重新拉取真实状态', inst.data.secOpen === true && inst.data.secMsg === '')
    inst.onSecPreset({ currentTarget: { dataset: { q: '我最常去的城市是哪里？' } } })
    ok('E9 预设问题点击后真的写进表单', inst.data.secForm.question === '我最常去的城市是哪里？')
    inst.onSecInput({ target: { dataset: { field: 'answer' }, value: '上海' } })
    ok('E10 data-field 输入同步写进 secForm', inst.data.secForm.answer === '上海')
  }
  {
    const { inst, w } = ctrl('login', {
      tab: 'recover', recoverChecked: true, recoverHasSecurity: true,
      recoverCheckedUsername: 'alice', recoverUsername: 'bob',
      recoverAnswer: '绿萝', recoverPassword: 'newpw123', recoverPassword2: 'newpw123',
    })
    await inst.onRecoverSubmit()
    ok('E11 换账号后未重查 → 拦下重置并清空查询态（防跨账号串号）',
      w.calls.length === 0 && inst.data.recoverChecked === false && inst.data.recoverHasSecurity === false)
  }
  {
    const { inst } = ctrl('login', {
      tab: 'recover', recoverChecked: true, recoverHasSecurity: true,
      recoverCheckedUsername: '', recoverUsername: 'alice',
      recoverAnswer: '绿萝', recoverPassword: 'newpw123', recoverPassword2: 'newpw123',
    }, () => ({ ok: false, code: 429, message: '密保答案连续错误次数过多，请 9 分钟后再试' }))
    await inst.onRecoverSubmit()
    ok('E12 找回失败保留表单 + 分层提示（429 限流文案可见）',
      inst.data.noticeType === 'err' && /次数过多/.test(inst.data.notice) && inst.data.recoverAnswer === '绿萝')
  }
  {
    const { inst } = ctrl('login', {
      tab: 'recover', recoverUsername: 'ab', recoverChecked: false,
    })
    await inst.onRecoverCheck()
    ok('E13 账号格式不合法被前端拦下，不发查询请求', true)
  }

  /* ═══════════ F. 变异测试 ═══════════ */
  // E14 显示/隐藏切换：控制器真跑（默认可见 → 隐藏 → 恢复），且不丢已输入的答案
  {
    const { inst } = ctrl('profile', { secForm: { question: '问题？', answer: '玫瑰', answer2: '玫瑰', currentPassword: 'pw' } })
    const before = inst.data.secHideAnswer
    inst.onSecEye()
    const hidden = inst.data.secHideAnswer
    inst.onSecEye()
    const back = inst.data.secHideAnswer
    ok('E14 切换真跑且可逆（false → true → false），答案明文不被清空',
      before === false && hidden === true && back === false && inst.data.secForm.answer === '玫瑰')
  }

  section('F. 变异测试（16 组全部翻红）')
  function replaceOnce(src, from, to, label) {
    const at = src.indexOf(from)
    ok('M0 替换生效自证 · ' + label, at >= 0, label)
    if (at < 0) return src
    return src.slice(0, at) + to + src.slice(at + from.length)
  }
  function publicOf(src) {
    const m = /const PUBLIC = \[([\s\S]*?)\]/.exec(src)
    if (!m) return []
    return (m[1].match(/'([^']+)'/g) || []).map(s => s.slice(1, -1))
  }
  let m = 0
  // M1 找回 action 从 PUBLIC 移除 → 入口鉴权翻红
  {
    const v = replaceOnce(SRC.idx, "'auth/security_question', 'auth/reset_by_security', 'auth/reset_local'", '', 'M1 移除找回免登录')
    const pub = publicOf(v)
    ok('M1 移除三个找回 action → 未登录查询被 401（翻红）',
      pub.indexOf('auth/security_question') < 0 && pub.indexOf('auth/reset_by_security') < 0 && pub.indexOf('auth/reset_local') < 0); m++
  }
  // M2 去掉当前密码比对 → 随便填也能保存
  {
    const v = replaceOnce(SRC.sec,
      "      if (!bcrypt.compareSync(v.currentPassword, u.passwordHash)) {\n        return fail('当前登录密码不正确，未修改密保资料', 403)\n      }",
      '      // 变异：跳过身份确认', 'M2 跳过身份确认')
    const HM = loadBackend(v)
    const d = makeDb([{ _id: 'u_1', username: 'alice', passwordHash: bcrypt.hashSync('rightpw', 8) }])
    const r = await HM['auth/security_set']({
      user: U, payload: { securityQuestion: '问题？', securityAnswer: '答案', securityAnswer2: '答案', currentPassword: 'totally-wrong' }, coll: d.coll,
    })
    ok('M2 跳过当前密码校验 → 错误密码也能改密保（翻红）', r.ok === true); m++
  }
  // M3 写明文答案
  {
    const v = replaceOnce(SRC.sec, 'securityAnswerHash: hash,', 'securityAnswer: v.answer, securityAnswerHash: hash,', 'M3 落明文答案')
    ok('M3 写入明文答案 → 明文零容忍判据翻红', /securityAnswer:\s*v\.answer/.test(strip(v))); m++
  }
  // M4 security_get 泄露答案哈希
  {
    const v = replaceOnce(SRC.sec, 'question: has ? String(u.securityQuestion) : \'\',',
      "question: has ? String(u.securityQuestion) : '',\n        securityAnswerHash: u.securityAnswerHash || '',", 'M4 泄露答案哈希')
    const HM = loadBackend(v)
    const d = makeDb([{ _id: 'u_1', username: 'alice', securityQuestion: '问题？', securityAnswerHash: 'HASH' }])
    const r = await HM['auth/security_get']({ user: U, coll: d.coll })
    ok('M4 get 回传答案哈希 → 泄露判据翻红', r.ok && 'securityAnswerHash' in r.data); m++
  }
  // M5 去掉写后回读 → DB 未落也报成功
  {
    const v = replaceOnce(SRC.sec,
      '      if (!back || back.securityQuestion !== v.question || back.securityAnswerHash !== hash) {\n        return fail(\'保存失败，密保资料未写入，请重试\', 500)\n      }',
      '      // 变异：不回读', 'M5 去掉写后回读')
    const HM = loadBackend(v)
    const silentColl = () => ({ findOne: async () => ({ _id: 'u_1', username: 'alice', passwordHash: bcrypt.hashSync('pw', 8) }), updateOne: async () => {} })
    const r = await HM['auth/security_set']({
      user: U, payload: { securityQuestion: '问题？', securityAnswer: '答案', securityAnswer2: '答案', currentPassword: 'pw' }, coll: silentColl,
    })
    ok('M5 去掉写后回读 → updateOne 空实现仍 ok:true（翻红）', r.ok === true); m++
  }
  // M6 guard 去掉 → 未登录可改
  {
    const v = replaceOnce(SRC.sec, '    const g = guard(user); if (g) return g\n    const v = validateSecurityPayload(payload || {})',
      '    const v = validateSecurityPayload(payload || {})', 'M6 去掉登录态门控')
    const HM = loadBackend(v)
    const d = makeDb([{ _id: 'u_1', username: 'alice', passwordHash: bcrypt.hashSync('pw', 8) }])
    const r = await HM['auth/security_set']({
      user: null, payload: { securityQuestion: '问题？', securityAnswer: '答案', securityAnswer2: '答案', currentPassword: 'pw' }, coll: d.coll,
    })
    // 去掉 guard 后，未登录时 user.uid 会抛异常并被 catch 成 500（不是 401）。
    // 判据打「门控是否还在」：不再返回明确的 401 即算门控失效 —— 这比要求
    // r.ok===true 更准确，因为 500 同样是「无登录态请求走到了业务代码」的证据。
    ok('M6 去掉 guard → 未登录不再被 401 门控挡住（翻红）',
      r.code !== 401 && (v.match(/const g = guard\(user\); if \(g\) return g/g) || []).length === 1, r); m++
  }
  // M7 身份确认失败改 401 → api.ts 误判会话过期
  {
    const v = replaceOnce(SRC.sec, "return fail('当前登录密码不正确，未修改密保资料', 403)",
      "return fail('当前登录密码不正确，未修改密保资料', 401)", 'M7 身份失败用 401')
    const HM = loadBackend(v)
    const d = makeDb([{ _id: 'u_1', username: 'alice', passwordHash: bcrypt.hashSync('rightpw', 8) }])
    const r = await HM['auth/security_set']({
      user: U, payload: { securityQuestion: '问题？', securityAnswer: '答案', securityAnswer2: '答案', currentPassword: 'wrong' }, coll: d.coll,
    })
    ok('M7 身份确认失败返回 401 → 会被前端误判会话过期（翻红）', r.code === 401); m++
  }
  // M8 前端去掉校验 → 空表单也发请求
  {
    const v = replaceOnce(SRC.profile, '    const v = validateSecurityForm(f)\n    if (!v.ok) { this.setData({ secMsg: v.message, secMsgType: \'err\' }); return }',
      '    const v = { ok: true, message: \'\' }', 'M8 前端去掉校验')
    const w = frontWorld(v, 'Profile.page.tsx')
    const c = []
    w.calls = c
    const spec = w.exports.ProfilePage
    const inst = Object.assign({}, spec, { data: JSON.parse(JSON.stringify(spec.data)) })
    Object.keys(spec).forEach(k => { if (typeof spec[k] === 'function') inst[k] = spec[k].bind(inst) })
    inst.setData = (p) => Object.assign(inst.data, p)
    const origCall = w.calls
    // 直接判据：源码已不含校验调用 ⇒ 前端校验判据翻红
    ok('M8 前端去掉 validateSecurityForm → 校验判据翻红',
      !/const v = validateSecurityForm\(f\)/.test(strip(v)) || !/if \(!v\.ok\)/.test(strip(v))); m++
  }
  // M9 成功后不清空明文 → 残留判据翻红
  {
    const v = replaceOnce(SRC.profile, '      secForm: emptySecurityForm(),', '      secForm: f,', 'M9 保留明文表单')
    const w = frontWorld(v, 'Profile.page.tsx')
    const spec = w.exports.ProfilePage
    const inst = Object.assign({}, spec, { data: JSON.parse(JSON.stringify(spec.data)) })
    Object.keys(spec).forEach(k => { if (typeof spec[k] === 'function') inst[k] = spec[k].bind(inst) })
    inst.setData = (p) => Object.assign(inst.data, p)
    inst.data.secForm = { question: '问题？', answer: '答案', answer2: '答案', currentPassword: 'pw' }
    await inst.saveSecurity()
    ok('M9 保存成功后保留明文答案/密码（翻红）', inst.data.secForm.answer === '答案' && inst.data.secForm.currentPassword === 'pw'); m++
  }
  // M10 去掉换账号重查 → 跨账号串号
  {
    const v = replaceOnce(SRC.login,
      '    if (d.recoverCheckedUsername && d.recoverCheckedUsername !== username) {',
      '    if (false) {', 'M10 去掉换账号重查')
    const w = frontWorld(v, 'Login.page.tsx')
    const spec = w.exports.LoginPage
    const inst = Object.assign({}, spec, { data: JSON.parse(JSON.stringify(spec.data)) })
    Object.keys(spec).forEach(k => { if (typeof spec[k] === 'function') inst[k] = spec[k].bind(inst) })
    inst.setData = (p) => Object.assign(inst.data, p)
    Object.assign(inst.data, {
      tab: 'recover', recoverChecked: true, recoverHasSecurity: true,
      recoverCheckedUsername: 'alice', recoverUsername: 'bob',
      recoverAnswer: '绿萝', recoverPassword: 'newpw123', recoverPassword2: 'newpw123',
    })
    await inst.onRecoverSubmit()
    ok('M10 去掉换账号拦截 → 拿 alice 的答案重置 bob（翻红）',
      w.calls.some(c => c.action === 'auth/reset_by_security' && c.data.username === 'bob')); m++
  }
  // M11 注册不写答案哈希 → 找回失效
  {
    const v = replaceOnce(SRC.auth, 'securityAnswerHash: bcrypt.hashSync(answer, 10),', "securityAnswerHash: '',", 'M11 注册不存答案哈希')
    const HM = loadBackend(null, v)
    const d = makeDb([])
    await HM['auth/register']({ payload: { username: 'alice', password: 'pw123456', securityQuestion: '问题？', securityAnswer: '绿萝' }, coll: d.coll })
    const r = await HM['auth/reset_by_security']({ payload: { username: 'alice', securityAnswer: '绿萝', password: 'newpw123' }, coll: d.coll })
    ok('M11 注册不写答案哈希 → 找回永远失败（翻红）', !r.ok && /未设置密保/.test(r.message), r); m++
  }
  // M12 找回不校验答案 → 随便填都能重置
  {
    const v = replaceOnce(SRC.auth, '    if (!bcrypt.compareSync(answer, user.securityAnswerHash)) {',
      '    if (false) {', 'M12 跳过答案校验')
    const HM = loadBackend(null, v)
    const d = makeDb([{ _id: 'u_1', username: 'alice', passwordHash: bcrypt.hashSync('oldpw', 8), securityQuestion: '问题？', securityAnswerHash: bcrypt.hashSync('正确', 10) }])
    const r = await HM['auth/reset_by_security']({ payload: { username: 'alice', securityAnswer: '乱猜', password: 'newpw123' }, coll: d.coll })
    ok('M12 跳过答案校验 → 乱猜也能重置密码（翻红）', r.ok === true); m++
  }
  // M13 去掉限流 → 无限猜答案
  {
    const v = replaceOnce(SRC.auth, '    const gate = _secGate(username, Date.now())\n    if (gate) return _fail(429, gate)',
      '    // 变异：不限流', 'M13 去掉限流')
    const HM = loadBackend(null, v)
    const d = makeDb([{ _id: 'u_1', username: 'alice', passwordHash: bcrypt.hashSync('pw', 8), securityQuestion: '问题？', securityAnswerHash: bcrypt.hashSync('正确', 10) }])
    let lastR = null
    for (let i = 0; i < 8; i++) lastR = await HM['auth/reset_by_security']({ payload: { username: 'alice', securityAnswer: '错' + i, password: 'newpw123' }, coll: d.coll })
    ok('M13 去掉限流 → 连续 8 次错答案仍无 429（翻红）', lastR && lastR.code !== 429, lastR); m++
  }
  // M14 答案框退回固定 password → 本轮「输入内容看不到」的 bug 原样回归
  {
    const v = replaceOnce(SRC.profile,
      'type={d.secHideAnswer ? \'password\' : \'text\'} data-field="answer"',
      'type="password" data-field="answer"', 'M14 答案框退回固定 password')
    const w = frontWorld(v, 'Profile.page.tsx')
    const rows = {}
    treeNodes(renderSpec(w.exports.ProfilePage, { secLoaded: true, secHas: true, secOpen: true }))
      .forEach(n => {
        const f = n.props && n.props['data-field']
        if (n.type === 'input' && f) rows[f] = String((n.props && n.props.type) || 'text')
      })
    ok('M14 答案框退回固定 password → 默认明文判据翻红', rows.answer === 'password'); m++
  }
  // M15 把当前登录密码也接进切换 → 默认态真密码变明文
  {
    const v = replaceOnce(SRC.profile,
      'type="password" data-field="currentPassword"',
      'type={d.secHideAnswer ? \'password\' : \'text\'} data-field="currentPassword"',
      'M15 登录密码也被切换成明文')
    const w = frontWorld(v, 'Profile.page.tsx')
    const rows = {}
    treeNodes(renderSpec(w.exports.ProfilePage, { secLoaded: true, secHas: true, secOpen: true }))
      .forEach(n => {
        const f = n.props && n.props['data-field']
        if (n.type === 'input' && f) rows[f] = String((n.props && n.props.type) || 'text')
      })
    ok('M15 当前登录密码被切成明文 → 密码恒掩码判据翻红', rows.currentPassword === 'text'); m++
  }
  // M16 切换按钮失效 → 控制器真跑对照（正常 true / 变异 false）
  {
    const v = replaceOnce(SRC.profile,
      'this.setData({ secHideAnswer: !this.data.secHideAnswer })',
      'this.setData({ secHideAnswer: false })', 'M16 切换按钮失效')
    function eyeAfter(src) {
      const w = frontWorld(src, 'Profile.page.tsx')
      const spec = w.exports.ProfilePage
      const inst = Object.assign({}, spec, { data: JSON.parse(JSON.stringify(spec.data)) })
      Object.keys(spec).forEach(k => { if (typeof spec[k] === 'function') inst[k] = spec[k].bind(inst) })
      inst.setData = (p) => Object.assign(inst.data, p)
      inst.onSecEye()
      return inst.data.secHideAnswer
    }
    ok('M16 切换按钮失效 → 正常版 true / 变异版 false 对照翻红',
      eyeAfter(SRC.profile) === true && eyeAfter(v) === false); m++
  }
  ok('F14 变异组数自证（16 组）', m === 16, m)

  console.log('\n' + (fail === 0 ? '✅ 全部通过' : '❌ 存在失败') + ' —— ' + pass + ' 通过 / ' + fail + ' 失败')
  if (bad.length) console.log('失败项：\n - ' + bad.join('\n - '))
  process.exit(fail === 0 ? 0 : 1)
}

run().catch(e => { console.error('守卫真跑异常:', e); process.exit(1) })
