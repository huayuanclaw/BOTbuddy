'use strict'
// BOTbuddy 桌面版一键启动器
// ---------------------------------------------------------------------------
// 为什么需要它：项目还没跑过 electron-builder 打包（desktop/release/ 为空），
// 所以磁盘上**没有**可双击的 BOTbuddy.exe。开发态的 electron.exe 不能直接双击
// （双击只会打开 Electron 默认空窗口，因为它不知道项目在哪，且宿主可能注入
// ELECTRON_RUN_AS_NODE=1 让它退化成纯 Node 秒退）。
//
// 这个脚本按顺序把三件事做掉，然后自己退出：
//   1) MongoDB（端口 27017，已在跑就复用）
//   2) 后端 Express（端口 3000，已在跑就复用；日志写 ../data/backend.log）
//   3) Electron 桌面窗口
//
// 双击入口：桌面「BOTbuddy」快捷方式 → node.exe launch-app.js
const { spawn, spawnSync } = require('child_process')
const path = require('path')
const fs = require('fs')
const net = require('net')

const DESKTOP = path.join(__dirname, '..')
const ROOT = path.join(DESKTOP, '..')
const SERVER = path.join(ROOT, 'server')
const DATA = path.join(ROOT, 'data')
const NODE = process.execPath
const API_PORT = Number(process.env.PORT || 3000)
const MONGO_PORT = Number(process.env.MONGO_PORT || 27017)

if (!fs.existsSync(DATA)) fs.mkdirSync(DATA, { recursive: true })
const LAUNCH_LOG = path.join(DATA, 'launch.log')

function bjNow() {
  // 北京时间（宿主 TZ 不可信，统一 +8h 后取 UTC 字段）
  const d = new Date(Date.now() + 8 * 3600 * 1000)
  const p = (n) => String(n).padStart(2, '0')
  return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) +
    ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + ':' + p(d.getUTCSeconds())
}

function log(msg) {
  const line = '[' + bjNow() + '] ' + msg
  console.log(line)
  try { fs.appendFileSync(LAUNCH_LOG, line + '\r\n') } catch (e) {}
}

function portOpen(port, timeoutMs) {
  return new Promise(function (resolve) {
    const s = net.connect({ host: '127.0.0.1', port: port })
    let done = false
    const finish = (v) => { if (!done) { done = true; s.destroy(); resolve(v) } }
    s.setTimeout(timeoutMs || 600)
    s.on('connect', () => finish(true))
    s.on('timeout', () => finish(false))
    s.on('error', () => finish(false))
  })
}

async function waitPort(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await portOpen(port)) return true
    await new Promise((r) => setTimeout(r, 300))
  }
  return portOpen(port)
}

function fail(msg, hint) {
  log('[错误] ' + msg)
  if (hint) log('[提示] ' + hint)
  // 不在这里 pause：双击时由 launch.bat 的 `if errorlevel 1 ... pause` 兜住，
  // 两处都 pause 会连按两次回车才能关窗；直接跑 node 时日志里也有完整原因。
  const sep = '='.repeat(60)
  console.error(sep)
  console.error('启动失败：' + msg)
  if (hint) console.error('处理建议：' + hint)
  console.error(sep)
  process.exit(1)
}

async function main() {
  log('=== BOTbuddy 启动开始（root=' + ROOT + '）===')

  // ---- 1) MongoDB ----
  if (await portOpen(MONGO_PORT)) {
    log('[1/3] MongoDB 已在 127.0.0.1:' + MONGO_PORT + ' 运行，复用')
  } else {
    log('[1/3] 启动 MongoDB ...')
    const r = spawnSync(NODE, [path.join(SERVER, 'scripts', 'mongo.js'), 'start'], {
      cwd: SERVER, stdio: 'inherit', timeout: 60000
    })
    if (r.status !== 0 || !(await waitPort(MONGO_PORT, 15000))) {
      fail('MongoDB 启动失败', '手动执行：cd ' + SERVER + ' && npm run mongo；日志见 .data/mongodb/mongod.log')
    }
    log('[1/3] MongoDB 就绪')
  }

  // ---- 2) 后端 ----
  if (await portOpen(API_PORT)) {
    log('[2/3] 后端已在 127.0.0.1:' + API_PORT + ' 运行，复用')
  } else {
    log('[2/3] 启动后端 ...')
    if (!fs.existsSync(path.join(SERVER, 'src', 'index.js'))) fail('找不到后端入口 ' + path.join(SERVER, 'src', 'index.js'))
    const out = fs.openSync(path.join(DATA, 'backend.log'), 'a')
    const child = spawn(NODE, [path.join(SERVER, 'src', 'index.js')], {
      cwd: SERVER, detached: true, windowsHide: true, stdio: ['ignore', out, out]
    })
    child.unref()
    log('[2/3] 后端 pid=' + child.pid + '，等待端口就绪 ...')
    if (!(await waitPort(API_PORT, 30000))) {
      fail('后端 30s 内没起来（端口 ' + API_PORT + '）', '看日志：' + path.join(DATA, 'backend.log'))
    }
    log('[2/3] 后端就绪 http://127.0.0.1:' + API_PORT)
  }

  // ---- 3) 桌面窗口 ----
  const distIndex = path.join(DESKTOP, 'dist', 'index.html')
  if (!fs.existsSync(distIndex)) {
    log('[3/3] 首次运行，构建前端（约 10s）...')
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm'
    const b = spawnSync(npmCmd, ['run', 'build'], { cwd: DESKTOP, stdio: 'inherit', timeout: 300000 })
    if (b.status !== 0) fail('前端构建失败', 'cd ' + DESKTOP + ' && npm run build 查看完整报错')
  } else {
    log('[3/3] 前端产物已存在（改过源码请先 npm run build）')
  }

  let electronExe
  try {
    electronExe = require(path.join(DESKTOP, 'node_modules', 'electron'))
  } catch (e) {
    fail('找不到 Electron（依赖未安装）', 'cd ' + DESKTOP + ' && npm install')
  }
  if (typeof electronExe !== 'string' || !fs.existsSync(electronExe)) {
    fail('Electron 可执行文件路径异常：' + electronExe, 'cd ' + DESKTOP + ' && npm install')
  }

  const env = Object.assign({}, process.env)
  delete env.ELECTRON_RUN_AS_NODE // 不清掉 Electron 会退化纯 Node，app 为 undefined 秒退

  log('[3/3] 打开桌面窗口 ...')
  const app = spawn(electronExe, [DESKTOP], {
    cwd: DESKTOP, env: env, detached: true, stdio: 'ignore', windowsHide: false
  })
  // 不用 unref 立刻撒手：先观察 1.8s，能抓住「秒退」这类失败（dist 缺失、
  // ELECTRON_RUN_AS_NODE 残留等），否则用户只会看到「点了没反应」。
  let exitCode = null
  app.on('exit', (code) => { exitCode = code })
  await new Promise((r) => setTimeout(r, 1800))
  if (exitCode !== null) {
    if (exitCode === 0) {
      // 单实例锁：已有窗口在跑时新进程会主动退出，这属于正常（等于把旧窗口叫到前台）
      log('已有一个 BOTbuddy 窗口在运行，本次启动已让位于它（退出码 0）')
      process.exit(0)
    }
    fail('Electron 启动后立刻退出（code=' + exitCode + '）', '手动排查：cd ' + DESKTOP + ' && npm run electron:start')
  }
  app.unref()
  log('=== 启动完成，本窗口可关闭（窗口 pid=' + app.pid + '）===')
  await new Promise((r) => setTimeout(r, 800))
  process.exit(0)
}

main().catch((e) => fail('启动异常：' + (e && e.stack || e)))
