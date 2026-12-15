// MongoDB 本地实例管理（免安装 zip 版，不注册系统服务、不需要管理员权限）。
//
// 为什么不用 msiexec 装 MSI / 不用 sc create 注册服务：
//   两条路都要 UAC 提权，非交互环境直接失败；而且会把「项目依赖」塞进系统服务，
//   换机器/删项目时留下垃圾。zip 版解压在项目 .tools/ 下，数据在 .data/mongodb/，
//   整个项目目录搬走就能带走，卸载 = 删目录。
//
// 用法：
//   node server/scripts/mongo.js start    启动（已在跑则直接返回）
//   node server/scripts/mongo.js status   查端口 + 版本
//   node server/scripts/mongo.js stop     按 pid 文件停止
'use strict'
const { spawn, spawnSync } = require('child_process')
const path = require('path')
const fs = require('fs')
const net = require('net')

const ROOT = path.join(__dirname, '..', '..')
const TOOLS = path.join(ROOT, '.tools', 'mongodb')
// 打包改造：打包态由 Electron paths.js 注入 BOTBUDDY_MONGO_DBPATH（%APPDATA%/mongodb）
// 与 BOTBUDDY_MONGO_BIN（resources/mongod/mongod.exe）。开发态无这些 env → 原仓库相对路径，零回归。
const DB_PATH = process.env.BOTBUDDY_MONGO_DBPATH || path.join(ROOT, '.data', 'mongodb')
const LOG_PATH = path.join(DB_PATH, 'mongod.log')
const PID_PATH = path.join(DB_PATH, 'mongod.pid')
const PORT = Number(process.env.MONGO_PORT || 27017)

function findMongod() {
  // 打包态：paths.js 已确认二进制存在后注入的精确路径，最高优先。
  const packaged = String(process.env.BOTBUDDY_MONGO_BIN || '').trim()
  if (packaged && fs.existsSync(packaged)) return packaged
  const direct = path.join(TOOLS, 'bin', 'mongod.exe')
  if (fs.existsSync(direct)) return direct
  if (!fs.existsSync(TOOLS)) return null
  // zip 解压后是 mongodb-windows-x86_64-<ver>/bin/mongod.exe
  const dirs = fs.readdirSync(TOOLS).filter(function (d) {
    return d.indexOf('mongodb') === 0 && fs.statSync(path.join(TOOLS, d)).isDirectory()
  })
  for (const d of dirs) {
    const p = path.join(TOOLS, d, 'bin', 'mongod.exe')
    if (fs.existsSync(p)) return p
  }
  return null
}

function portOpen(port, timeoutMs) {
  return new Promise(function (resolve) {
    const s = net.connect({ host: '127.0.0.1', port: port })
    let done = false
    const finish = (v) => { if (!done) { done = true; s.destroy(); resolve(v) } }
    s.setTimeout(timeoutMs || 800)
    s.on('connect', () => finish(true))
    s.on('timeout', () => finish(false))
    s.on('error', () => finish(false))
  })
}

async function status() {
  const open = await portOpen(PORT)
  const exe = findMongod()
  const pid = fs.existsSync(PID_PATH) ? String(fs.readFileSync(PID_PATH, 'utf8')).trim() : ''
  let version = ''
  if (exe) {
    // mongod --version 会写进 stderr，用 sync 取（很快）
    const r = spawnSync(exe, ['--version'], { encoding: 'utf8', timeout: 5000 })
    const m = /db version v([^\s]+)/.exec((r.stdout || '') + (r.stderr || ''))
    if (m) version = m[1]
  }
  console.log(JSON.stringify({
    port: PORT, listening: open, binary: exe || '(未安装，先解压 zip 到 .tools/mongodb)', version: version, pidFile: pid || '(无)'
  }, null, 2))
  return open
}

async function start() {
  if (await portOpen(PORT)) { console.log('[mongo] 已在 127.0.0.1:' + PORT + ' 运行，跳过启动'); return true }
  const exe = findMongod()
  if (!exe) {
    console.error('[mongo] 找不到 mongod.exe。请把 zip 解压到 ' + TOOLS)
    return false
  }
  fs.mkdirSync(DB_PATH, { recursive: true })

  // 🚨 Windows 上 mongod **不支持 --fork**（那是 Linux 的），必须自己起独立进程。
  //    detached + unref 让 mongod 脱离当前 node 进程独立存活；否则脚本一退出数据库就没了。
  // 🚨 历史 OOM 止血：默认 cache ≈ (RAM-1GB)/2（本机 15.7G → 7.5G），与
  //    Electron/Vite 构建争内存，日志出现 6 次 FTDC "out of memory" fatal。
  //    本库数据集仅 ~13MB，显式限制为 4GB（可用 MONGO_CACHE_GB 覆盖）。
  const CACHE_GB = Number(process.env.MONGO_CACHE_GB || 4)
  const child = spawn(exe, [
    '--dbpath', DB_PATH,
    '--port', String(PORT),
    '--bind_ip', '127.0.0.1',
    '--wiredTigerCacheSizeGB', String(CACHE_GB),
    '--logpath', LOG_PATH,
    '--logappend'
  ], { detached: true, stdio: 'ignore', windowsHide: true })
  child.unref()
  fs.writeFileSync(PID_PATH, String(child.pid))

  // 等端口真的起来再报成功（mongod 启动要建 journal，几百毫秒到数秒）
  for (let i = 0; i < 40; i++) {
    await new Promise(r => setTimeout(r, 250))
    if (await portOpen(PORT)) {
      console.log('[mongo] 已启动 pid=' + child.pid + ' dbpath=' + DB_PATH + ' log=' + LOG_PATH)
      return true
    }
  }
  console.error('[mongo] 启动超时，请查看日志：' + LOG_PATH)
  return false
}

async function stop() {
  if (!fs.existsSync(PID_PATH)) { console.error('[mongo] 没有 pid 文件，可能不是本脚本启动的'); return false }
  const pid = Number(String(fs.readFileSync(PID_PATH, 'utf8')).trim())
  if (!pid) { console.error('[mongo] pid 文件内容非法'); return false }

  // 🚨 Windows 上 process.kill(pid) 常因 EPERM 失败（进程由更高完整性级别启动），
  //    taskkill 也可能「拒绝访问」。最可靠的是走 MongoDB 协议发 shutdown：
  //    mongod 自己刷盘、干净退出，还能避免强杀导致的 FTDC unclean shutdown。
  //    shutdown 会让连接断开，驱动必然抛 socket 错——这是预期行为，不算失败。
  let stopped = false
  try {
    const { MongoClient } = require(path.join(ROOT, 'server', 'node_modules', 'mongodb'))
    const c = new MongoClient('mongodb://127.0.0.1:' + PORT, { serverSelectionTimeoutMS: 2000 })
    try {
      await c.connect()
      await c.db('admin').command({ shutdown: 1 })
    } catch (e) {
      // ECONNRESET / socket closed 都表示 shutdown 已生效
      stopped = true
    }
    try { await c.close() } catch (e) {}
    stopped = true
  } catch (e) {
    // mongodb 驱动不可用（打包态可能未随包）：回退 process.kill
  }

  if (!stopped) {
    try {
      process.kill(pid)
      stopped = true
    } catch (e) {
      console.error('[mongo] 停止失败：' + e.message)
      return false
    }
  }

  // 等端口真正释放（shutdown 是异步的），最多 10s
  for (let i = 0; i < 40; i++) {
    await new Promise(r => setTimeout(r, 250))
    if (!(await portOpen(PORT))) break
  }
  try { fs.unlinkSync(PID_PATH) } catch (e) {}
  console.log('[mongo] 已停止 pid=' + pid + '（端口已释放）')
  return true
}

;(async function main() {
  const cmd = process.argv[2] || 'status'
  let okRun = false
  if (cmd === 'start') okRun = await start()
  else if (cmd === 'stop') okRun = await stop()
  else okRun = await status()
  process.exit(okRun ? 0 : 1)
})()
