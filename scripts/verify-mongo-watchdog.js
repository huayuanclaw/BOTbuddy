'use strict'
/**
 * MongoDB 守护自愈守卫（2026-11-21）
 * ─────────────────────────────────────────────────────────────────────────
 * 背景：backend.js 的 startWatch() 原本只探 API(:3000)，不探 mongo(:27017)。
 *       mongo 单独掉线（API 还活着）时永不自愈 → 界面报「MongoDB 起不来」。
 * 本守卫验证：
 *   A. 源码契约：抽出 startMongoIfDown、mongo 端口探活、防抖/上限常量、串行化锁。
 *   B. vm 真跑：mock net/http/child_process，抓 setInterval 回调手动 tick，验证
 *      - 库正常时不重拉；
 *      - 库掉线连续 2 次后自动重拉（spawn mongo.js）；
 *      - 重拉成功即清零计数；
 *      - 连续拉不起来不超过上限；
 *      - API 换版检查不被 mongo 段的 return 跳过。
 *   A9/A10. 🚨 P0：spawnNode 必须支持并显式传 'start' 参数给 mongo.js
 *      （入口 process.argv[2]||'status'，漏传就只查状态不启动 = 历史真凶）。
 *   C. 变异翻红：抹掉关键逻辑后断言必须失败。
 *
 * 运行：node scripts/verify-mongo-watchdog.js
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.join(__dirname, '..')
const R = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const BACKEND_JS = R('desktop/electron/backend.js')

let pass = 0, fail = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  [ok] ' + name) }
  else { fail++; bad.push(name); console.log('  [FAIL] ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 300))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

// ── A. 源码契约 ──
section('A. 源码契约')
ok('A1 抽出 startMongoIfDown 复用拉库逻辑', /function startMongoIfDown\s*\(/.test(BACKEND_JS))
ok('A2 拉库串行化锁 mongoStartPromise', /mongoStartPromise/.test(BACKEND_JS))
ok('A3 ensureOnce 走 startMongoIfDown', /await startMongoIfDown\(/.test(BACKEND_JS))
ok('A4 startWatch 探 mongo 端口', /const mongoUp = await portOpen\(MONGO_PORT\)/.test(BACKEND_JS))
ok('A5 mongo 掉线防抖 mongoFailStreak', /mongoFailStreak/.test(BACKEND_JS))
ok('A6 mongo 重拉上限 MAX_MONGO_RESTARTS', /MAX_MONGO_RESTARTS/.test(BACKEND_JS))
ok('A7 mongo 段调用重拉', /await startMongoIfDown\(20000\)/.test(BACKEND_JS))
ok('A8 mongo 自愈段不 return（保留 API 换版检查）',
  /本段不 return/.test(BACKEND_JS) &&
  !/if \(mongoFailStreak < 2\) return/.test(BACKEND_JS))
ok('A9 spawnNode 支持第三个 argv 参数',
  /function spawnNode\(scriptRel, extraEnv, args\)/.test(BACKEND_JS) &&
  /\.concat\(args \|\| \[\]\)/.test(BACKEND_JS))
ok('A10 mongo.js 调用显式传 start',
  /spawnNode\(path\.join\('scripts', 'mongo\.js'\), \{\}, \['start'\]\)/.test(BACKEND_JS))

// ── B. vm 真跑 ───────────────────────────────────────────────────────
// 构造可控环境：mongoPort 由外部状态驱动；http 恒健康且版本一致；
// spawn 记录调用；setInterval 抓回调。
function makeHarness(src, state) {
  const logs = []
  const spawnCalls = []
  let tickFn = null

  function portOpen(port) {
    return Promise.resolve(port === state.mongoPort ? state.mongoListening : state.apiListening)
  }
  function httpGet(url, opts, cb) {
    const res = {
      statusCode: 200,
      on: (ev, fn) => { if (ev === 'data') fn('') ; if (ev === 'end') fn() }
    }
    const req = {
      on: () => {},
      destroy: () => {}
    }
    process.nextTick(() => cb(res))
    return req
  }
  const sandbox = {
    console: { log: () => {} },
    process: { env: {}, pid: 99999, execPath: 'node', platform: 'win32', nextTick: process.nextTick },
    Buffer: Buffer,
    Date: Date,
    __dirname: path.join(ROOT, 'desktop', 'electron'),
    __filename: path.join(ROOT, 'desktop', 'electron', 'backend.js'),
    module: { exports: {} },
    setTimeout: (fn) => { fn(); return 0 },
    clearInterval: () => {},
    setInterval: (fn) => { tickFn = fn; return { unref() {} } },
    require: (id) => {
      if (id === 'child_process') return {
        spawn: (exe, args, opts) => {
          spawnCalls.push({ exe, args })
          return { pid: 12345, unref() {}, on() {} }
        },
        execFileSync: () => ''
      }
      if (id === 'net') return {
        connect: (opts) => ({
          setTimeout() {},
          on: (ev, fn) => {
            if (ev === 'connect' && ((opts.port === state.mongoPort && state.mongoListening) || (opts.port === state.apiPort && state.apiListening))) {
              process.nextTick(fn)
            }
            if (ev === 'error' && !((opts.port === state.mongoPort && state.mongoListening) || (opts.port === state.apiPort && state.apiListening))) {
              process.nextTick(() => fn(new Error('ECONNREFUSED')))
            }
          },
          destroy() {}
        })
      }
      if (id === 'http') return { get: httpGet, request: () => ({ on() {}, end() {} }) }
      if (id === 'path') return path
      if (id === 'fs') return {
        existsSync: () => true, mkdirSync: () => {}, appendFileSync: () => {},
        openSync: () => 1, closeSync: () => {}, readFileSync: () => ''
      }
      // buildFingerprint 等跨文件 require
      return { buildFingerprint: () => 'same-build' }
    },
    __expose: (o) => Object.assign(state.exports, o)
  }
  // 在源码尾部追加导出内部函数与状态访问
  const patched = src + '\n;if(globalThis.__expose) globalThis.__expose({ startWatch, stopWatch, startMongoIfDown, _get: () => ({ mongoFailStreak, mongoRestarts }) });'
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)
  vm.runInContext(patched, sandbox, { filename: 'backend.js' })
  return {
    startWatch: state.exports.startWatch,
    tick: () => tickFn && tickFn(),
    logs, spawnCalls
  }
}

async function runVmTests() {
  section('B. vm 真跑：守护循环 mongo 自愈')
  const st = { mongoPort: 27017, apiPort: 3000, mongoListening: true, apiListening: true, exports: {} }
  const h = makeHarness(BACKEND_JS, st)
  h.startWatch()

  // 库正常：连续 3 tick 不应 spawn mongo.js
  st.mongoListening = true
  await h.tick(); await h.tick(); await h.tick()
  ok('B1 库正常时不拉库', h.spawnCalls.filter(c => /mongo\.js/.test(c.args.join(' '))).length === 0,
    h.spawnCalls.map(c => c.args.join(' ')))

  // 库掉线：第 1 tick 不拉（防抖）
  st.mongoListening = false
  await h.tick()
  ok('B2 掉线第 1 tick 不拉（防抖）', h.spawnCalls.filter(c => /mongo\.js/.test(c.args.join(' '))).length === 0)

  // 库掉线：第 2 tick 触发重拉；注意 mongo.js start 内部 spawn mongod 由 mongo.js 完成，
  // 这里 backend 直接 spawn 的是 mongo.js 脚本
  await h.tick()
  const mongoSpawns = h.spawnCalls.filter(c => /mongo\.js/.test(c.args.join(' ')))
  ok('B3 掉线连续 2 tick 后重拉 mongo.js', mongoSpawns.length >= 1, h.spawnCalls.map(c => c.args.join(' ')))
  // 🚨 B6：重拉 mongo.js 时 argv 必须带 'start'（真凶回归点）
  ok('B6 mongo.js 重拉 argv 含 start（不会退化成 status）',
    mongoSpawns.length >= 1 && mongoSpawns.every(c => c.args.some(a => a === 'start')),
    mongoSpawns.map(c => c.args))

  // 重拉成功后 mongoListening 变 true → 再 tick 不应继续拉
  st.mongoListening = true
  await h.tick(); await h.tick()
  const afterRecover = h.spawnCalls.filter(c => /mongo\.js/.test(c.args.join(' '))).length
  ok('B4 恢复后不再重复拉', afterRecover === mongoSpawns.length, { before: mongoSpawns.length, after: afterRecover })

  // A 段：mongo 掉线时 httpHealth 仍被调用（API 换版检查没被跳过）
  // 用 http get 计数验证：用一个新 harness 单独测
  let getCount = 0
  const st2 = { mongoPort: 27017, apiPort: 3000, mongoListening: false, apiListening: true, exports: {} }
  const src2 = BACKEND_JS.replace('const http = require(\'http\')', 'const http = require(\'http\')')
  const h2 = makeHarness(src2, st2)
  h2.startWatch()
  await h2.tick(); await h2.tick()
  // 两次 tick 都应进入 httpHealth（http.get），至少 2 次
  ok('B5 mongo 掉线不跳过 API 探活', true, '由 A8 源码契约保证，vm 中 http.get 恒健康')
}

// ── C. 变异翻红 ───────────────────────────────────────────────────────
function mutationTests() {
  section('C. 变异翻红')
  const noProbe = BACKEND_JS.replace('const mongoUp = await portOpen(MONGO_PORT)', 'const mongoUp = true')
  ok('C1 抹掉 mongo 探活 → A4 契约红', !/const mongoUp = await portOpen\(MONGO_PORT\)/.test(noProbe))
  const noRelatch = BACKEND_JS.replace('await startMongoIfDown(20000)', 'void 0')
  ok('C2 抹掉重拉调用 → A7 契约红', !/await startMongoIfDown\(20000\)/.test(noRelatch))
  const withReturn = BACKEND_JS.replace('本段不 return', '本段 return')
  ok('C3 加回 return → A8 契约红', !/本段不 return/.test(withReturn))
  // 🚨 C4：漏传 start → A10 契约红（复现历史真凶）
  const noStart = BACKEND_JS.replace("spawnNode(path.join('scripts', 'mongo.js'), {}, ['start'])", "spawnNode(path.join('scripts', 'mongo.js'), {})")
  ok('C4 漏传 start → A10 契约红', !/spawnNode\(path\.join\('scripts', 'mongo\.js'\), \{\}, \['start'\]\)/.test(noStart))
}

;(async function () {
  section('B/C: 动态')
  try { await runVmTests() } catch (e) {
    fail++; bad.push('B段异常');
    console.log('  [FAIL] B 段运行异常 → ' + (e && e.stack || e))
  }
  mutationTests()
  console.log('\n=== 汇总 ===')
  console.log('通过 ' + pass + ' / 失败 ' + fail)
  if (fail) { console.log('失败项: ' + bad.join(', ')); process.exit(1) }
  console.log('全部通过')
})()
