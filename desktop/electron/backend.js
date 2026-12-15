'use strict'
// 后端守护（Electron 主进程内）
// ---------------------------------------------------------------------------
// 为什么要有它：桌面程序此前只靠 launch.bat 顺手把后端带起来。后端进程一旦死掉
// （崩溃 / 任务管理器结束 / 开发时手动 kill），已经开着的窗口就只剩一句
// 「网络请求失败，请检查后端服务是否启动」，而且**没有任何自愈路径**——
// 用户看到的「我的机器人 (0)」其实就是后端不在、接口全空。
//
// 现在：程序启动时先确保「MongoDB + Express」就绪；运行中每 20s 探活，
// 连续两次探不到就自动重启（最多 5 次，成功即清零）。
const { spawn, execFileSync } = require('child_process')
const net = require('net')
const http = require('http')
const path = require('path')
const fs = require('fs')

const DESKTOP = path.join(__dirname, '..')
// 打包改造：打包态由 paths.js 注入 BOTBUDDY_SERVER_DIR / BOTBUDDY_DATA_DIR，
// 只读 server 在 resources/，可写 data 在 %APPDATA%/BOTbuddy。开发态无这些 env → 原仓库相对路径，零回归。
const ROOT = path.join(DESKTOP, '..')
const SERVER = process.env.BOTBUDDY_SERVER_DIR || path.join(ROOT, 'server')
const DATA = process.env.BOTBUDDY_DATA_DIR || path.join(ROOT, 'data')
const API_PORT = Number(process.env.BOTBUDDY_API_PORT || 3000)
const MONGO_PORT = Number(process.env.MONGO_PORT || 27017)
const API_BASE = 'http://127.0.0.1:' + API_PORT
const LOG_PATH = path.join(DATA, 'backend.log')
const SELF_LOG = path.join(DATA, 'backend-supervisor.log')
// 与后端进程共用同一份指纹算法（跨目录 require，零依赖）：两端必须算出同一个值。
const { buildFingerprint } = require(path.join(SERVER, 'src', 'buildFingerprint'))

const MAX_RESTARTS = 5
let restartCount = 0
let ensurePromise = null
let watchTimer = null
let failStreak = 0
let mongoFailStreak = 0
const MAX_MONGO_RESTARTS = 5
let mongoRestarts = 0

function bjNow() {
  const d = new Date(Date.now() + 8 * 3600 * 1000)
  const p = (n) => String(n).padStart(2, '0')
  return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) +
    ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + ':' + p(d.getUTCSeconds())
}

function log(msg) {
  const line = '[' + bjNow() + '] ' + msg
  console.log('[backend] ' + msg)
  try {
    if (!fs.existsSync(DATA)) fs.mkdirSync(DATA, { recursive: true })
    fs.appendFileSync(SELF_LOG, line + '\r\n')
  } catch (e) { /* 日志失败不阻塞业务 */ }
}

// ── 找 node 解释器 ─────────────────────────────────────────────
// 打包后磁盘上没有独立 node.exe，此时用 Electron 自己的可执行文件 +
// ELECTRON_RUN_AS_NODE=1 退化成纯 Node 跑（行为等价，且不依赖 PATH）。
function nodeRun() {
  const cands = [process.env.BOTBUDDY_NODE, 'C:\\Program Files\\nodejs\\node.exe', 'C:\\Program Files (x86)\\nodejs\\node.exe']
  for (const c of cands) {
    if (c && fs.existsSync(c)) return { exe: c, env: {} }
  }
  return { exe: process.execPath, env: { ELECTRON_RUN_AS_NODE: '1' } }
}

// 🚨 args 必须显式传递：mongo.js 入口是 process.argv[2] || 'status'，
//    不传参就只查状态不启动——历史上的「MongoDB 起不来」就是这里漏传 'start'。
function spawnNode(scriptRel, extraEnv, args) {
  const n = nodeRun()
  const out = fs.openSync(LOG_PATH, 'a')
  const child = spawn(n.exe, [path.join(SERVER, scriptRel)].concat(args || []), {
    cwd: SERVER,
    env: Object.assign({}, process.env, n.env, extraEnv || {}),
    detached: true,
    stdio: ['ignore', out, out],
    windowsHide: true
  })
  child.unref()
  try { fs.closeSync(out) } catch (e) {}
  child.on('error', (e) => log('启动 ' + scriptRel + ' 失败: ' + e.message))
  return child.pid
}

// ── 探活 ───────────────────────────────────────────────────────
function portOpen(port, timeoutMs) {
  return new Promise(function (resolve) {
    const s = net.connect({ host: '127.0.0.1', port: port })
    let done = false
    const finish = (v) => { if (!done) { done = true; s.destroy(); resolve(v) } }
    s.setTimeout(timeoutMs || 700)
    s.on('connect', () => finish(true))
    s.on('timeout', () => finish(false))
    s.on('error', () => finish(false))
  })
}

function httpHealth(timeoutMs) {
  return new Promise(function (resolve) {
    const req = http.get(API_BASE + '/health', { timeout: timeoutMs || 1500 }, (res) => {
      let buf = ''
      res.on('data', (d) => { buf += d })
      res.on('end', () => {
        let j = null
        try { j = JSON.parse(buf) } catch (e) { /* 端口上可能是第三方服务：解析不了就当没有版本信息 */ }
        resolve({
          ok: res.statusCode === 200,
          status: res.statusCode,
          body: buf.slice(0, 300),
          build: j && j.build ? String(j.build) : '',
          pid: j && j.pid ? Number(j.pid) : 0,
          startedAt: j && j.startedAt ? Number(j.startedAt) : 0
        })
      })
    })
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, reason: 'timeout' }) })
    req.on('error', (e) => resolve({ ok: false, reason: e.code || e.message }))
  })
}

async function waitPort(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await portOpen(port)) return true
    await new Promise((r) => setTimeout(r, 300))
  }
  return false
}

async function waitHealth(timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if ((await httpHealth(1200)).ok) return true
    await new Promise((r) => setTimeout(r, 400))
  }
  return false
}

// ── 代码版本：探活通过 ≠ 跑的是当前磁盘上的代码 ─────────────────
// Node 把 actions/* 的 handler 表钉在内存里，改 .js 不会热加载。
// 旧进程（/health 没有 build 字段）一律判成「版本落后」：这正是界面弹
// 「未知 action: group/profile_set」的原因——前端 dist 换了，后端进程没换。
function diskBuild() {
  try { return buildFingerprint() } catch (e) {
    log('后端代码指纹计算失败：' + ((e && e.message) || e))
    return ''
  }
}

// 算不出磁盘指纹就绝不重启（fail-closed）：宁可继续用旧进程，也不误杀端口上的服务。
function versionOf(h) {
  const want = diskBuild()
  if (!want) return { stale: false, want: '', got: (h && h.build) || '' }
  const got = (h && h.build) || ''
  return { stale: got !== want, want: want, got: got }
}

// ── 定位旧进程（安全优先，绝不因为「端口被占」就盲杀别人的服务）──
function listeningPid() {
  if (process.platform !== 'win32') return 0
  try {
    const out = execFileSync('netstat', ['-ano', '-p', 'tcp'], {
      encoding: 'utf8', timeout: 5000, windowsHide: true
    })
    const lines = String(out || '').split(/\r?\n/)
    for (const line of lines) {
      const m = /^\s*TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/i.exec(line)
      if (m && Number(m[1]) === API_PORT) return Number(m[2]) || 0
    }
  } catch (e) { log('netstat 定位端口占用者失败：' + ((e && e.message) || e)) }
  return 0
}

function commandLineOf(pid) {
  // PowerShell 控制台输出会按宽度折行（index.js 被拆成 i\nndex.js），
  // 所以下面判匹配时先去掉所有空白，把折行拼回去。
  try {
    const ps = '$p = Get-CimInstance Win32_Process -Filter "ProcessId=' + pid +
      '"; if ($p) { ($p.CommandLine | Out-String -Width 4096).Trim() }'
    const out = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      encoding: 'utf8', timeout: 6000, windowsHide: true
    })
    return String(out || '').trim()
  } catch (e) { /* 策略禁用 PowerShell 时退回 wmic */ }
  try {
    const out = execFileSync('wmic', ['process', 'where', 'ProcessId=' + pid, 'get', 'CommandLine', '/value'], {
      encoding: 'utf8', timeout: 6000, windowsHide: true
    })
    const m = /CommandLine=(.+)/i.exec(String(out || ''))
    return m ? m[1].trim() : ''
  } catch (e) { return '' }
}

function looksLikeOurApi(cmd) {
  const s = String(cmd || '').toLowerCase().replace(/\//g, '\\').replace(/\s+/g, '')
  return s.indexOf('server\\src\\index.js') >= 0
}

// 用一个不存在的 action 探 /api：本项目鉴权层固定回「未登录或登录已过期」，
// 若进了分发则回「未知 action」。两条都是本项目独有文案，第三方占端口的服务
// 几乎不可能返回，作为「能不能终止这个进程」的最后一道闸。
function probeIsOurApi(timeoutMs) {
  return new Promise(function (resolve) {
    const body = JSON.stringify({ action: '__botbuddy_build_probe__' })
    const req = http.request({
      host: '127.0.0.1', port: API_PORT, path: '/api', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
      timeout: timeoutMs || 1500
    }, function (res) {
      let buf = ''
      res.on('data', function (d) { buf += d })
      res.on('end', function () {
        let msg = ''
        try { msg = String((JSON.parse(buf) || {}).message || '') } catch (e) { msg = '' }
        resolve(msg.indexOf('未登录或登录已过期') >= 0 || msg.indexOf('未知 action') >= 0)
      })
    })
    req.on('timeout', function () { req.destroy(); resolve(false) })
    req.on('error', function () { resolve(false) })
    req.end(body)
  })
}

async function waitPortClosed(timeoutMs) {
  const deadline = Date.now() + (timeoutMs || 8000)
  while (Date.now() < deadline) {
    if (!(await portOpen(API_PORT))) return true
    await new Promise(function (r) { setTimeout(r, 250) })
  }
  return false
}

// 三道校验全过才动手：端口 owner 一致 + 命令行是本项目后端 + /api 特征匹配。
async function stopApi(pid) {
  if (!pid || Number(pid) === Number(process.pid)) {
    return { ok: false, reason: '无法定位旧后端进程 PID（拒绝盲杀端口占用者）' }
  }
  const owner = listeningPid()
  if (owner && Number(owner) !== Number(pid)) {
    return { ok: false, reason: '端口 ' + API_PORT + ' 的监听者 PID(' + owner + ') 与健康检查报告的 PID(' + pid + ') 不一致' }
  }
  const cmd = commandLineOf(pid)
  if (cmd && !looksLikeOurApi(cmd)) {
    return { ok: false, reason: '端口 ' + API_PORT + ' 上的进程不是 BOTbuddy 后端，拒绝终止：' + cmd.slice(0, 120) }
  }
  if (!(await probeIsOurApi())) {
    return { ok: false, reason: '无法确认端口 ' + API_PORT + ' 上是 BOTbuddy 后端（/api 特征不匹配），拒绝终止' }
  }
  try { process.kill(Number(pid), 'SIGTERM') } catch (e) {
    return { ok: false, reason: '终止旧后端失败：' + ((e && e.message) || e) }
  }
  const closed = await waitPortClosed(8000)
  return closed ? { ok: true, pid: Number(pid) } : { ok: false, reason: '旧后端未释放端口 ' + API_PORT }
}

// ── 换版重启（串行化：启动检查 / 20s 守护 / 界面自愈可能同时触发）──
let restartPromise = null
function serializeRestart(fn) {
  if (restartPromise) return restartPromise
  restartPromise = Promise.resolve().then(fn)
    .catch(function (e) { return { ok: false, reason: String((e && e.message) || e) } })
    .then(function (r) { restartPromise = null; return r })
  return restartPromise
}

async function restartApi(h, want) {
  if (!want) return { ok: false, reason: '无法计算磁盘代码指纹，拒绝重启' }
  if (h && h.ok) {
    const pid = Number(h.pid) || listeningPid()
    log('后端代码版本不一致（运行=' + (h.build || '旧版无指纹') + ' / 磁盘=' + want + '），准备换版 pid=' + pid)
    const stopped = await stopApi(pid)
    if (!stopped.ok) return stopped
  } else if (await portOpen(API_PORT)) {
    return { ok: false, reason: '端口 ' + API_PORT + ' 被未知程序占用且 /health 不可用，拒绝终止' }
  }
  const pid = spawnNode(path.join('src', 'index.js'), {})
  const up = await waitHealth(20000)
  if (!up) return { ok: false, reason: '新后端启动超时，见 data/backend.log' }
  const h2 = await httpHealth(1500)
  if (!h2.ok || String(h2.build || '') !== want) {
    return { ok: false, reason: '新后端启动后版本仍不一致（运行=' + (h2.build || '无') + ' / 磁盘=' + want + '），见 data/backend.log' }
  }
  restartCount = 0
  failStreak = 0
  return { ok: true, pid: pid, build: want }
}

function requestRestart(h, want) {
  return serializeRestart(function () { return restartApi(h, want) })
}

// 界面发现「未知 action」时调用：无条件换到当前磁盘代码（同样走上面三道校验）。
async function restart() {
  const want = diskBuild()
  if (!want) return { ok: false, reason: '无法计算磁盘代码指纹' }
  const h = await httpHealth(1500)
  const r = await requestRestart(h, want)
  log('界面自愈重启后端：' + (r.ok ? '成功 pid=' + r.pid : '失败 ' + r.reason))
  return r
}

// ── MongoDB 拉起（启动检查 / 运行中守护共用，串行化避免重复 spawn）──
// 🚨 数据库必须先起：db.js 连不上 Mongo 会静默退化成内存库，
//    那种「能登录但数据全空」的假象比直接报错更难查。
// 🚨 mongo 单独掉线时（API 还活着），startWatch 只探 API 不会触发 ensure，
//    所以守护循环必须单独探 mongo 端口——否则库掉了永不自愈。
let mongoStartPromise = null
function startMongoIfDown(timeoutMs) {
  if (mongoStartPromise) return mongoStartPromise
  mongoStartPromise = (async () => {
    if (await portOpen(MONGO_PORT)) return { up: true, already: true, pid: 0 }
    log('MongoDB 未运行，正在启动 …')
    const pid = spawnNode(path.join('scripts', 'mongo.js'), {}, ['start'])
    const up = await waitPort(MONGO_PORT, timeoutMs || 25000)
    return { up: up, already: false, pid: pid }
  })().then((r) => { mongoStartPromise = null; return r }, (e) => {
    mongoStartPromise = null
    throw e
  })
  return mongoStartPromise
}

async function ensureOnce(opts) {
  const o = opts || {}
  const steps = []

  const mongo = await startMongoIfDown(o.mongoTimeout || 25000)
  if (mongo.already) {
    steps.push({ name: 'mongo', ok: true, note: '已在 ' + MONGO_PORT + ' 运行' })
  } else {
    steps.push({ name: 'mongo', ok: mongo.up, note: mongo.up ? ('已启动（mongod pid=' + mongo.pid + '）') : '启动超时，见 .data/mongodb/mongod.log' })
    if (!mongo.up) return { ok: false, steps: steps, reason: 'MongoDB 起不来' }
  }

  const h = await httpHealth(1200)
  if (h.ok) {
    const v = versionOf(h)
    if (v.stale) {
      // 端口上活着的是旧代码进程：不能像以前那样直接复用，否则新 action 永远 404。
      const r = await requestRestart(h, v.want)
      steps.push({
        name: 'api', ok: !!r.ok,
        note: r.ok ? ('代码已更新，旧后端已自动换版（pid=' + r.pid + '）') : ('版本落后且换版失败：' + r.reason)
      })
      return { ok: !!r.ok, steps: steps, started: !!r.ok, reason: r.ok ? '' : r.reason }
    }
    steps.push({ name: 'api', ok: true, note: '已在 ' + API_BASE + ' 运行（代码版本一致）' })
    restartCount = 0
    return { ok: true, steps: steps, started: false }
  }

  // 端口被别的东西占着：不能再起一个（EADDRINUSE），如实报错
  if (await portOpen(API_PORT)) {
    steps.push({ name: 'api', ok: false, note: '端口 ' + API_PORT + ' 已被其他程序占用，且 /health 不是本后端' })
    return { ok: false, steps: steps, reason: '端口被占用' }
  }

  log('后端未运行，正在启动 …')
  const pid = spawnNode(path.join('src', 'index.js'), {})
  const up = await waitHealth(o.apiTimeout || 20000)
  steps.push({ name: 'api', ok: up, note: up ? '已启动（pid=' + pid + '）' : '启动超时，见 data/backend.log' })
  if (up) restartCount = 0
  return { ok: up, steps: steps, started: up, reason: up ? '' : '后端启动超时' }
}

function ensure(opts) {
  if (ensurePromise) return ensurePromise
  ensurePromise = ensureOnce(opts)
    .catch((e) => ({ ok: false, steps: [], reason: String((e && e.message) || e) }))
    .then((r) => {
      ensurePromise = null
      log('依赖检查 ' + (r.ok ? '通过' : '失败(' + r.reason + ')') +
        (r.steps || []).map((s) => ' | ' + s.name + '=' + (s.ok ? 'ok' : 'fail')).join(''))
      return r
    })
  return ensurePromise
}

// ── 运行中守护 ─────────────────────────────────────────────────
function startWatch() {
  if (watchTimer) return
  watchTimer = setInterval(async () => {
    // 🚨 mongo 单独探活：API 活着不代表库活着。库掉了会退化成内存库，
    //    必须在这里单独重拉，且不碰 API（避免把健康后端一起拉倒）。
    //    本段不 return，保证后面的 API 换版检查照常执行。
    const mongoUp = await portOpen(MONGO_PORT)
    if (!mongoUp) {
      mongoFailStreak++
      // 连续 2 次（40s）探不到才动手，避免瞬时抖动误判
      if (mongoFailStreak >= 2) {
        if (mongoRestarts >= MAX_MONGO_RESTARTS) {
          log('MongoDB 掉线重拉已达上限 ' + MAX_MONGO_RESTARTS + ' 次，停止（见 .data/mongodb/mongod.log）')
        } else {
          mongoRestarts++
          log('探活失败：MongoDB 端口 ' + MONGO_PORT + ' 不通，第 ' + mongoRestarts + ' 次重拉')
          const r = await startMongoIfDown(20000)
          if (r.up) {
            mongoFailStreak = 0
            mongoRestarts = 0
            log('MongoDB 已恢复（pid=' + r.pid + '）')
          } else {
            log('MongoDB 重拉失败（mongod 起不来），下个周期重试')
          }
        }
      }
    } else {
      mongoFailStreak = 0
      mongoRestarts = 0
    }

    const h = await httpHealth(1500)
    if (h.ok) {
      const v = versionOf(h)
      if (v.stale) {
        // 开发/升级时改了 server/src 下的代码：不必关窗重开，20s 内自动换版。
        if (restartCount >= MAX_RESTARTS) { log('已达重启上限 ' + MAX_RESTARTS + ' 次，停止自动换版'); return }
        restartCount++
        log('检测到后端代码已更新（运行=' + (v.got || '旧版无指纹') + ' / 磁盘=' + v.want + '），第 ' + restartCount + ' 次自动换版')
        const r = await requestRestart(h, v.want)
        if (!r.ok) log('换版失败：' + r.reason)
        return
      }
      failStreak = 0
      return
    }
    failStreak++
    if (failStreak < 2) return
    if (restartCount >= MAX_RESTARTS) { log('已达重启上限 ' + MAX_RESTARTS + ' 次，停止自动重启'); return }
    restartCount++
    log('探活失败(' + (h.reason || h.status) + ')，第 ' + restartCount + ' 次自动重启')
    await ensure({ apiTimeout: 20000 })
  }, 20000)
  if (watchTimer.unref) watchTimer.unref()
}

function stopWatch() {
  if (watchTimer) { clearInterval(watchTimer); watchTimer = null }
}

module.exports = {
  ensure, startWatch, stopWatch, restart, httpHealth, versionOf, diskBuild,
  looksLikeOurApi, listeningPid, commandLineOf, probeIsOurApi, stopApi,
  API_BASE, LOG_PATH, SELF_LOG
}
