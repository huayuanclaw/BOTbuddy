'use strict'
// 守卫：后端代码更新后必须自动换进程，杜绝「未知 action: group/profile_set」。
//
// 实测现象（2026-11-06 12:52）：前端 dist 已是新版，点「保存群资料」却弹
//   「未知 action: group/profile_set」；/health 只回 {ok,ts}，监听 3000 的
//   node.exe PID 8316 启动于 12:10:46，而 groups.js 是 12:39:44 才改的。
// 根因：Node 不热加载 handler 表；backend.js 以前只要 /health 通就复用旧进程，
//   而后端是 detached + unref 独立进程，关窗重开也不会被换掉。
// 修复口径：
//   ① server/src/buildFingerprint.js：递归 server/src 下 .js 算稳定指纹；
//   ② /health 回 build/pid/startedAt，旧版无 build ⇒ 判版本落后；
//   ③ backend.js 启动时 + 每 20s 比对指纹，落后则三道校验后安全重启旧进程；
//   ④ preload/main 暴露 restartBackend，api.ts 遇 404「未知 action」自愈一次，
//      绝不重放请求（写操作可能已送达）。
// 跑法：cd E:/Desktop/BOTbuddy && node desktop/scripts/verify-backend-hotswap.js

const fs = require('fs')
const path = require('path')
const os = require('os')
const vm = require('vm')

const DESKTOP = path.join(__dirname, '..')
const ROOT = path.join(DESKTOP, '..')
const R = p => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')
const SERVER = p => R('server/src/' + p)
const CLIENT = p => R('desktop/src/' + p)
const ELECTRON = p => R('desktop/electron/' + p)

let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra).slice(0, 320))) }
}
function check(name, fn) {
  try { ok(name, !!fn()) }
  catch (e) { fail++; console.log('  ✗ ' + name + '  → 抛错 ' + e.message) }
}

// 逐字符状态机剔注释：保留字符串里的 // 与 /*，避免正则把后面的代码整段吞掉
function stripComments(src) {
  let out = '', state = 'code', quote = ''
  for (let i = 0; i < src.length; i++) {
    const c = src[i], n = src[i + 1]
    if (state === 'code' && (c === '"' || c === "'" || c === '`')) { quote = c; state = 'str'; out += c; continue }
    if (state === 'str') {
      out += c
      if (c === '\\') { out += (n || ''); i++; continue }
      if (c === quote) { state = 'code'; quote = '' }
      continue
    }
    if (state === 'code' && c === '/' && n === '/') { state = 'line'; i++; continue }
    if (state === 'code' && c === '/' && n === '*') { state = 'block'; i++; continue }
    if (state === 'line') { if (c === '\n') { state = 'code'; out += c } continue }
    if (state === 'block') { if (c === '*' && n === '/') { state = 'code'; i++; out += ' ' } continue }
    out += c
  }
  return out
}

// vm 真跑 CommonJS 模块（注入可控 require / __dirname），比正则看源码可靠
function loadModule(file, overrides) {
  const code = fs.readFileSync(file, 'utf8')
  const mod = { exports: {} }
  const sandbox = Object.assign({
    module: mod, exports: mod.exports,
    __dirname: path.dirname(file), __filename: file,
    require: (name) => require(name),
    console, process, Buffer, Date, Math, JSON, Promise,
    setTimeout, clearTimeout, setInterval, clearInterval
  }, overrides || {})
  vm.runInNewContext(code, sandbox, { filename: file })
  return mod.exports
}

const fpRaw = SERVER('buildFingerprint.js')
const idxRaw = SERVER('index.js')
const backendRaw = ELECTRON('backend.js')
const mainRaw = ELECTRON('main.js')
const preloadRaw = ELECTRON('preload.js')
const apiRaw = CLIENT('lib/api.ts')
const groupsRaw = SERVER('actions/groups.js')

console.log('=== 0. 提取器自证（防恒真断言）===')
const probe = 'const a = "http://x/*y*/"; // 注释里写 group/profile_set\nlet b = 1 /* 块注释 */\nfunction f(){ return b }'
const strippedProbe = stripComments(probe)
ok('0.1 状态机剔注释：字符串里的 /* 不被误判，注释内容真被剔掉',
  strippedProbe.indexOf('注释里写') < 0 &&
  strippedProbe.indexOf('http://x/*y*/') >= 0 &&
  strippedProbe.indexOf('function f') >= 0)
const sources = [fpRaw, idxRaw, backendRaw, mainRaw, preloadRaw, apiRaw, groupsRaw]
ok('0.2 七份源码全部读到且剔注释后保有率 ≥ 60%',
  sources.every(s => s.length > 200) &&
  sources.every(s => stripComments(s).length >= s.length * 0.6),
  sources.map(s => s.length))
ok('0.3 关键字面量在源码里都能提取到（先证明提取数 > 0）',
  ['buildFingerprint', "reg('group/profile_set'", 'restartBackend', 'versionOf', '未知 action:'].every(k =>
    [fpRaw, idxRaw, backendRaw, mainRaw, preloadRaw, apiRaw, groupsRaw].some(s => s.indexOf(k) >= 0)))

// ── A. 指纹算法：用临时目录 vm 真跑，验证稳定 / 敏感 / 排除规则 ──
console.log('=== A. buildFingerprint.js（vm 真跑）===')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'botbuddy-fp-'))
try {
  const fpFile = path.join(ROOT, 'server', 'src', 'buildFingerprint.js')
  fs.writeFileSync(path.join(tmp, 'a.js'), 'module.exports = 1\n')
  fs.mkdirSync(path.join(tmp, 'sub'))
  fs.writeFileSync(path.join(tmp, 'sub', 'b.js'), 'module.exports = 2\n')
  const fpMod = loadModule(fpFile, { __dirname: tmp, require: (n) => require(n) })
  ok('A1 提取到 2 个 .js 源文件（递归 + 排序）',
    typeof fpMod.buildFingerprint === 'function' &&
    typeof fpMod.collectSourceFiles === 'function' &&
    fpMod.collectSourceFiles().length === 2 &&
    fpMod.collectSourceFiles()[0] < fpMod.collectSourceFiles()[1])
  const fp1 = fpMod.buildFingerprint()
  ok('A2 同一目录指纹稳定且为 16 位十六进制', /^[0-9a-f]{16}$/.test(fp1) && fp1 === fpMod.buildFingerprint(), fp1)
  fs.writeFileSync(path.join(tmp, 'sub', 'b.js'), 'module.exports = 999\n')
  const fp2 = fpMod.buildFingerprint()
  ok('A3 文件内容变化 ⇒ 指纹变化', fp2 !== fp1)
  fs.writeFileSync(path.join(tmp, 'c.js'), 'module.exports = 3\n')
  const fp3 = fpMod.buildFingerprint()
  ok('A4 新增源文件 ⇒ 指纹变化', fp3 !== fp2)
  fs.mkdirSync(path.join(tmp, 'node_modules'))
  fs.writeFileSync(path.join(tmp, 'node_modules', 'evil.js'), 'module.exports = 4\n')
  fs.mkdirSync(path.join(tmp, '.hidden'))
  fs.writeFileSync(path.join(tmp, '.hidden', 'x.js'), 'module.exports = 5\n')
  ok('A5 node_modules / 隐藏目录被排除（改配置不该触发换版）',
    fpMod.collectSourceFiles().length === 3 && fpMod.buildFingerprint() === fp3)
  ok('A6 空目录返回空串（调用方应 fail-closed 放弃判版本）',
    loadModule(fpFile, { __dirname: fs.mkdtempSync(path.join(os.tmpdir(), 'botbuddy-empty-')), require: (n) => require(n) }).buildFingerprint() === '')
} catch (e) {
  fail++; console.log('  ✗ A 组抛错 → ' + e.message)
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch (e) { /* 临时目录清理失败不影响判据 */ }
}

// ── B. backend.js 版本判定与安全识别（vm 真跑，不碰真实进程）──
console.log('=== B. backend.js 纯函数（vm 真跑）===')
const FAKE_BUILD = 'abc123def4567890'
function loadBackend(fpImpl) {
  const fakeFs = {
    existsSync: () => true, mkdirSync: () => {}, appendFileSync: () => {},
    openSync: () => 1, closeSync: () => {}, readFileSync: () => Buffer.from(''), readdirSync: () => []
  }
  const fakeChild = { spawn: () => ({ pid: 1, unref() {}, on() {} }), execFileSync: () => '' }
  const fakeNet = { connect: () => ({ setTimeout() {}, on() {}, destroy() {} }) }
  const fakeHttp = { get: () => ({ on() {} }), request: () => ({ on() {}, end() {} }) }
  const req = (name) => {
    if (name === 'fs') return fakeFs
    if (name === 'child_process') return fakeChild
    if (name === 'net') return fakeNet
    if (name === 'http') return fakeHttp
    if (name === path.join(ROOT, 'server', 'src', 'buildFingerprint')) return { buildFingerprint: fpImpl }
    return require(name)
  }
  return loadModule(path.join(ROOT, 'desktop', 'electron', 'backend.js'), { require: req })
}
const B = loadBackend(() => FAKE_BUILD)
ok('B1 导出包含新增的版本/重启接口',
  ['diskBuild', 'versionOf', 'looksLikeOurApi', 'listeningPid', 'commandLineOf', 'probeIsOurApi', 'stopApi', 'restart']
    .every(k => typeof B[k] === 'function'))
ok('B2 diskBuild 拿到当前磁盘指纹', B.diskBuild() === FAKE_BUILD)
ok('B3 旧版后端（无 build）判成版本落后',
  B.versionOf({ ok: true, build: '' }).stale === true &&
  B.versionOf({ ok: true }).stale === true)
ok('B4 版本一致 ⇒ 不重启', B.versionOf({ ok: true, build: FAKE_BUILD }).stale === false)
ok('B5 版本不同 ⇒ 需换版', B.versionOf({ ok: true, build: 'olddeadbeef0000' }).stale === true)
const BEmpty = loadBackend(() => '')
ok('B6 磁盘指纹算不出 ⇒ fail-closed 不重启（宁可用旧进程也不误杀）',
  BEmpty.versionOf({ ok: true, build: '' }).stale === false)
ok('B7 真命令行（含引号/盘符）识别为本后端',
  B.looksLikeOurApi('"C:\\Program Files\\nodejs\\node.exe" E:\\Desktop\\BOTbuddy\\server\\src\\index.js'))
ok('B8 PowerShell 折行后的命令行仍被识别（去掉所有空白再比）',
  B.looksLikeOurApi('"C:\\Program Files\\nodejs\\node.exe" E:\\Desktop\\BOTbuddy\\server\\src\\i\nndex.js'))
ok('B9 正斜杠路径也识别', B.looksLikeOurApi('/opt/botbuddy/server/src/index.js'))
ok('B10 别人的服务一律不识别（拒绝终止）',
  !B.looksLikeOurApi('python.exe D:\\other\\app.py') &&
  !B.looksLikeOurApi('') &&
  !B.looksLikeOurApi(null))
ok('B11 netstat 无输出时 listeningPid 返回 0（不瞎猜 PID）', B.listeningPid() === 0)

// ── C. /health handler 真跑：必须回报 build/pid/startedAt ──
console.log('=== C. /health（vm 真跑 handler）===')
const hStart = idxRaw.indexOf("app.get('/health'")
const hEnd = idxRaw.indexOf('const port =', hStart)
const healthSnippet = hStart >= 0 && hEnd > hStart ? idxRaw.slice(hStart, hEnd) : ''
ok('C1 从 index.js 提取到完整 /health 调用（不写死字符窗）',
  healthSnippet.length > 80 && healthSnippet.indexOf('res.json') >= 0, { hStart, hEnd, len: healthSnippet.length })
let healthPath = '', healthHandler = null, healthBody = null
check('C2 handler 真跑并捕获响应体', () => {
  const appStub = { get: (p, h) => { healthPath = p; healthHandler = h } }
  vm.runInNewContext(healthSnippet, {
    app: appStub, BUILD_ID: 'vmbuild00000001', STARTED_AT: 1234,
    process: { pid: 4242 }, Date
  })
  healthHandler(null, { json: (o) => { healthBody = o } })
  return typeof healthHandler === 'function' && !!healthBody
})
ok('C3 /health 返回 ok / ts / build / pid / startedAt 五字段',
  healthPath === '/health' && healthBody.ok === true &&
  typeof healthBody.ts === 'number' && healthBody.build === 'vmbuild00000001' &&
  healthBody.pid === 4242 && healthBody.startedAt === 1234, healthBody)
ok('C4 旧版单点探活写法已被替换（不再只回 ok+ts）',
  idxRaw.indexOf("app.get('/health', (_req, res) => res.json({ ok: true, ts: Date.now() }))") < 0)
ok('C5 /health 在 app.listen 之前注册', hStart >= 0 && hEnd > hStart && idxRaw.indexOf('app.listen(', hEnd) > hEnd)

// ── D. 自证：当前磁盘 action 表里真的有 group/profile_set ──
console.log('=== D. action 注册自证（真 require + 假库端到端）===')
const actions = require(path.join(ROOT, 'server', 'src', 'actions'))
const needed = ['group/profile_set', 'group/events', 'group/welcome_save', 'group/welcome_delete', 'group/sync', 'group/diagnose']
ok('D1 本轮新增 6 个 action 全部真实注册（先断言提取数 > 0）',
  needed.length === 6 && needed.every(a => typeof actions.handlers[a] === 'function'),
  needed.filter(a => typeof actions.handlers[a] !== 'function'))
const unknown = actions.dispatch('__guard_unknown_action__', {})
ok('D2 调度器只对未注册 action 回「未知 action」',
  unknown && unknown.code === 404 && String(unknown.message).indexOf('未知 action') >= 0)

// ── E. 源码接线断言（剔注释后）──
console.log('=== E. 源码接线（剔注释后）===')
const backend = stripComments(backendRaw)
const index = stripComments(idxRaw)
const api = stripComments(apiRaw)
const main = stripComments(mainRaw)
const preload = stripComments(preloadRaw)
const ensurePart = backend.slice(backend.indexOf('async function ensureOnce'), backend.indexOf('function ensure('))
const watchPart = backend.slice(backend.indexOf('function startWatch'), backend.indexOf('function stopWatch'))
ok('E1 ensureOnce 的健康分支先做版本比对',
  ensurePart.indexOf('versionOf(h)') >= 0 && ensurePart.indexOf('requestRestart(h, v.want)') >= 0)
ok('E2 版本一致才复用旧进程（不再无条件 started:false）',
  ensurePart.indexOf("note: '已在 ' + API_BASE + ' 运行（代码版本一致）'") >= 0)
ok('E3 20s 守护也检查版本落后（改后端代码不必关窗）',
  watchPart.indexOf('versionOf(h)') >= 0 && watchPart.indexOf('requestRestart(h, v.want)') >= 0)
ok('E4 终止旧进程前有三道安全校验',
  backend.indexOf('listeningPid()') >= 0 &&
  backend.indexOf('commandLineOf(pid)') >= 0 &&
  backend.indexOf('probeIsOurApi()') >= 0 &&
  backend.indexOf('拒绝盲杀端口占用者') >= 0 &&
  backend.indexOf('拒绝终止') >= 0)
ok('E5 重启后必须校验新进程版本一致才判成功',
  backend.indexOf("String(h2.build || '') !== want") >= 0 && backend.indexOf('restartCount = 0') >= 0)
ok('E6 重启串行化，避免启动/守护/界面自愈并发抢端口',
  backend.indexOf('function serializeRestart') >= 0 && backend.indexOf('restartPromise') >= 0)
ok('E7 后端 require 了同一份指纹模块',
  index.indexOf("require('./buildFingerprint')") >= 0 && index.indexOf('BUILD_ID') >= 0)
ok('E8 IPC 通道两端都接上',
  main.indexOf("ipcMain.handle('backend/restart'") >= 0 &&
  preload.indexOf('restartBackend:') >= 0 &&
  preload.indexOf("ipcRenderer.invoke('backend/restart')") >= 0)
ok('E9 api.ts 只认 404「未知 action」才自愈',
  api.indexOf("result.code === 404") >= 0 && api.indexOf("rawMsg.indexOf('未知 action:') >= 0") >= 0)
// E10（2026-11-13 修订）：api.ts 已把「永久 Set 只自愈一次」升级为
// 「按 action 记冷却 + 连续失败上限」——旧 Set 会被一次瞬时 404 永久毒死该 action。
// 守卫必须锁住新契约的四道防线，而不是把实现回退或放宽阈值。
const UPGRADE_GUARDS = [
  ['同 action 冷却 60s（瞬时 404 只进冷却，不永久毒死）',
    'if (Date.now() - last < UPGRADE_COOLDOWN) return false',
    'UPGRADED_AT.get(action)'],
  ['连续失败达上限才永久放弃，成功清零',
    'if ((UPGRADED_FAILS.get(action) || 0) >= UPGRADE_MAX_FAILS) return false',
    'UPGRADED_FAILS.set(action, done ? 0 : f + 1)'],
  ['全局 30s 节流（防前端 bug 反复重启后端）',
    'if (Date.now() - backendUpgradeAt < 30000) return false',
    'backendUpgradeAt = Date.now()'],
  ['并发去重（同时多个 404 只重启一次）',
    'if (backendUpgradePromise) return backendUpgradePromise',
    'backendUpgradePromise = null']
]
const guardHit = (src, anchors) => anchors.every(a => src.indexOf(a) >= 0)
for (const [name, ...anchors] of UPGRADE_GUARDS) {
  ok('E10 ' + name, guardHit(api, anchors), anchors.filter(a => api.indexOf(a) < 0))
}
// 变异自证：逐字抽掉任一防线，该条必须翻红、其余保持绿（证明断言不是恒真）
for (let i = 0; i < UPGRADE_GUARDS.length; i++) {
  const anchors = UPGRADE_GUARDS[i].slice(1)
  const mutated = api.replace(anchors[0], '/* MUTATION: guard removed */')
  ok('E10-M' + (i + 1) + ' 变异：抽掉防线 ' + (i + 1) + ' 后翻红且不影响其它防线',
    mutated !== api && !guardHit(mutated, anchors) &&
    UPGRADE_GUARDS.every((g, j) => j === i || guardHit(mutated, g.slice(1))))
}
ok('E11 自愈分支不重放请求（沿用「只在 fetch 抛错时重放一次」铁律）',
  api.indexOf('requestBackendUpgrade(action)') >= 0 &&
  api.indexOf('await reviveBackend()') >= 0 &&
  api.indexOf('刚才的操作未执行，请再点一次') >= 0)
ok('E12 自愈失败时给出可执行的退出重开指引',
  api.indexOf('托盘 → 退出') >= 0)

;(async function endToEnd() {
  console.log('=== F. 假库端到端 ===')
  const fakeColl = () => ({
    findOne: async () => null,
    find: () => ({ toArray: async () => [] }),
    updateOne: async () => ({}),
    deleteMany: async () => ({ deletedCount: 0 }),
    countDocuments: async () => 0
  })
  const ctx = {
    user: { uid: 'u_real', botAppId: '1903408736' },
    payload: { groupOpenid: 'GID_TEST' },
    coll: fakeColl
  }
  const r = await actions.dispatch('group/profile_set', ctx)
  ok('F1 真跑 group/profile_set 不是「未知 action」（证明 404 只可能来自旧进程）',
    r && String(r.message || '').indexOf('未知 action') < 0, r)
  ok('F2 未登记群仍被拒绝（双键归属没被换版逻辑破坏）',
    r && r.ok === false && String(r.message || '').indexOf('未找到该群记录') >= 0, r)
  const r2 = await actions.dispatch('group/events', ctx)
  ok('F3 group/events 也是真 handler（不是 404 空壳）',
    r2 && String(r2.message || '').indexOf('未知 action') < 0, r2)

  console.log('\n=== 结果：' + pass + '/' + (pass + fail) + ' 通过，' + fail + ' 失败 ===')
  if (fail) process.exitCode = 1
})().catch(e => {
  fail++
  console.log('  ✗ F 组抛错 → ' + (e && e.stack || e))
  console.log('\n=== 结果：' + pass + '/' + (pass + fail) + ' 通过，' + fail + ' 失败 ===')
  process.exitCode = 1
})
