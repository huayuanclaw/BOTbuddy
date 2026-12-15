'use strict'
// 隔离冒烟：从 desktop/release/isolated-install（= NSIS 安装解压结果）启动一套完全独立实例，
// 只从安装包目录读只读资源，所有可写落独立 userData，端口 3107/27099，跑完清理自己起的进程。
// 绝不触碰开发态正在运行的 3000/27017 实例。
//
// 用法：node scripts/smoke-isolated-package.js [--keep]
//   --keep  保留 userData 与进程，供人工继续检查（默认清理）。

const path = require('path')
const fs = require('fs')
const os = require('os')
const net = require('net')
const http = require('http')
const { spawn } = require('child_process')

const ROOT = path.join(__dirname, '..')
const PKG = path.join(ROOT, 'desktop', 'release', 'isolated-install')
const RES = path.join(PKG, 'resources')
const SERVER = path.join(RES, 'server')
const MONGOD = path.join(RES, 'mongod', 'mongod.exe')
const SEED = path.join(RES, 'seed-data', 'seed-data.json')
const NODE = process.execPath // 用当前 node（非 Electron），避免 RUND_AS_NODE 干扰

const API_PORT = 3107
const MONGO_PORT = 27099
const USERDATA = path.join(os.tmpdir(), 'botbuddy-smoke-userdata-' + process.pid)
const DATA_DIR = path.join(USERDATA, 'data')
const DB_PATH = path.join(USERDATA, 'mongodb')
const KEEP = process.argv.includes('--keep')

const results = []
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail: detail || '' })
  console.log((cond ? '  [OK] ' : '  [XX] ') + name + (detail ? ' — ' + detail : ''))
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
function waitPort(port, ms) {
  const end = Date.now() + ms
  return (async () => {
    while (Date.now() < end) {
      if (await portOpen(port)) return true
      await new Promise(r => setTimeout(r, 250))
    }
    return false
  })()
}
function health() {
  return new Promise(function (resolve) {
    const req = http.get({ host: '127.0.0.1', port: API_PORT, path: '/health', timeout: 1500 }, (res) => {
      let buf = ''
      res.on('data', d => { buf += d })
      res.on('end', () => {
        let j = null
        try { j = JSON.parse(buf) } catch (e) {}
        resolve({ status: res.statusCode, json: j, body: buf.slice(0, 400) })
      })
    })
    req.on('error', e => resolve({ status: 0, err: e.code || e.message }))
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, err: 'timeout' }) })
  })
}

const spawned = [] // 本脚本起的进程 pid（只清这些）
function track(child, label) {
  if (child && child.pid) spawned.push({ pid: child.pid, label })
  return child
}
function killOwn() {
  for (const p of spawned) {
    try { process.kill(p.pid, 'SIGTERM') } catch (e) {}
  }
}

async function main() {
  console.log('=== BOTbuddy 打包隔离冒烟 ===')
  console.log('安装包目录:', PKG)
  console.log('独立 userData:', USERDATA)
  console.log('端口: API=' + API_PORT + ' / MONGO=' + MONGO_PORT + '\n')

  // 0) 前置：只读资源齐全 + 端口空闲
  console.log('[0] 前置检查')
  check('隔离包存在', fs.existsSync(PKG))
  check('app.asar 存在', fs.existsSync(path.join(RES, 'app.asar')))
  check('随包 mongod 存在', fs.existsSync(MONGOD))
  check('server 入口存在', fs.existsSync(path.join(SERVER, 'src', 'index.js')))
  const busyApi = await portOpen(API_PORT), busyMongo = await portOpen(MONGO_PORT)
  check('API 端口 ' + API_PORT + ' 空闲', !busyApi, busyApi ? '被占用，中止' : '')
  check('Mongo 端口 ' + MONGO_PORT + ' 空闲', !busyMongo, busyMongo ? '被占用，中止' : '')
  if (busyApi || busyMongo) { console.log('端口不空闲，拒绝继续以免干扰现有实例'); return finish(1) }

  // 全新 userData
  if (fs.existsSync(USERDATA)) fs.rmSync(USERDATA, { recursive: true, force: true })
  fs.mkdirSync(DATA_DIR, { recursive: true })
  fs.mkdirSync(DB_PATH, { recursive: true })

  const env = Object.assign({}, process.env, {
    BOTBUDDY_PACKAGED: '1',
    BOTBUDDY_RESOURCES_DIR: RES,
    BOTBUDDY_SERVER_DIR: SERVER,
    BOTBUDDY_DATA_DIR: DATA_DIR,
    BOTBUDDY_PERSIST_DIR: DATA_DIR,
    BOTBUDDY_MONGO_DBPATH: DB_PATH,
    BOTBUDDY_MONGO_BIN: MONGOD,
    MONGO_PORT: String(MONGO_PORT),
    MONGO_URI: 'mongodb://127.0.0.1:' + MONGO_PORT,
    PORT: String(API_PORT),
    BOTBUDDY_API_PORT: String(API_PORT),
    MONGO_CACHE_GB: '1'
  })
  // 确保不会被宿主注入的 RUND_AS_NODE 影响
  delete env.ELECTRON_RUN_AS_NODE

  // 1) 首次运行：把配置模板种子拷进 userData（等价 paths.js 的 seedUserData）
  console.log('\n[1] 首次运行：配置模板 → 独立 userData')
  const tpl = path.join(RES, 'config-template')
  if (fs.existsSync(tpl)) {
    for (const name of fs.readdirSync(tpl)) {
      const s = path.join(tpl, name), d = path.join(DATA_DIR, name)
      if (fs.statSync(s).isFile() && !fs.existsSync(d)) fs.copyFileSync(s, d)
    }
  }
  const tplFiles = fs.existsSync(tpl) ? fs.readdirSync(tpl) : []
  check('配置模板已复制到 userData', tplFiles.length > 0 && fs.readdirSync(DATA_DIR).length >= tplFiles.length,
    tplFiles.length + ' 个模板文件')

  // 2) 起随包 mongod（隔离 dbpath + 隔离端口）
  console.log('\n[2] 启动随包 mongod')
  const mlog = fs.openSync(path.join(USERDATA, 'mongod-stdout.log'), 'a')
  const m = track(spawn(MONGOD, [
    '--dbpath', DB_PATH, '--port', String(MONGO_PORT), '--bind_ip', '127.0.0.1',
    '--wiredTigerCacheSizeGB', '1', '--logpath', path.join(DB_PATH, 'mongod.log')
  ], { cwd: DB_PATH, env, stdio: ['ignore', mlog, mlog], windowsHide: true }), 'mongod')
  const mongoUp = await waitPort(MONGO_PORT, 30000)
  check('随包 mongod 在隔离端口启动', mongoUp, mongoUp ? ('pid=' + m.pid) : '启动超时')
  if (!mongoUp) return finish(1)

  // 3) 起后端（用隔离 env，导入种子）
  console.log('\n[3] 启动后端（首次，触发种子导入）')
  const blog = fs.openSync(path.join(USERDATA, 'backend-stdout.log'), 'a')
  const b1 = track(spawn(NODE, [path.join(SERVER, 'src', 'index.js')], {
    cwd: SERVER, env, stdio: ['ignore', blog, blog], windowsHide: true
  }), 'backend#1')
  const apiUp = await waitPort(API_PORT, 30000)
  check('后端在隔离端口启动', apiUp, apiUp ? ('pid=' + b1.pid) : '启动超时')
  if (!apiUp) {
    try { console.log(fs.readFileSync(path.join(USERDATA, 'backend-stdout.log'), 'utf8').slice(-1500)) } catch (e) {}
    return finish(1)
  }
  const h = await health()
  check('/health 返回 200', h.status === 200, JSON.stringify(h.json || h.err || h.body).slice(0, 200))
  check('/health 报告 PID = 本脚本启动的后端', h.json && Number(h.json.pid) === b1.pid,
    'health.pid=' + (h.json && h.json.pid) + ' / spawned=' + b1.pid)
  check('/health buildFingerprint 非空', !!(h.json && h.json.build), String(h.json && h.json.build))

  // 4) 种子导入落库验证
  console.log('\n[4] 种子导入验证')
  await new Promise(r => setTimeout(r, 800))
  const marker = path.join(DATA_DIR, '.seed-imported')
  check('种子导入 marker 落盘', fs.existsSync(marker), fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8').trim().slice(0, 120) : '无 marker')

  // 用 server 自带 mongodb 驱动直连隔离库核对文档数（不经过 API，避免鉴权干扰）
  // 种子期望值：36 集合 / 931 文档，按集合名逐个核对“种子文档确实落库”。
  // 注意：库总数会 > 931 —— 后端 seedIfEmpty() 在真 Mongo 模式也会补演示集合、
  // 加上 MongoDB 系统集合，这是后端固有行为，不能拿库总数硬断言种子数。
  const seedPayload = JSON.parse(fs.readFileSync(SEED, 'utf8'))
  const seedExpect = {}
  for (const name of Object.keys(seedPayload.collections)) {
    seedExpect[name] = Array.isArray(seedPayload.collections[name]) ? seedPayload.collections[name].length : 0
  }
  const probe = path.join(USERDATA, 'probe.js')
  fs.writeFileSync(probe, [
    "const {MongoClient}=require(" + JSON.stringify(path.join(SERVER, 'node_modules', 'mongodb')) + ");",
    "const expect=" + JSON.stringify(seedExpect) + ";",
    "(async()=>{const c=new MongoClient('mongodb://127.0.0.1:" + MONGO_PORT + "',{serverSelectionTimeoutMS:3000});",
    "await c.connect();const db=c.db('botbuddy');const cols=await db.listCollections().toArray();",
    "const names=new Set(cols.map(x=>x.name));let docs=0;for(const x of cols){docs+=await db.collection(x.name).countDocuments()}",
    "let present=0,exact=0;const missing=[],mismatch=[];",
    "for(const [name,n] of Object.entries(expect)){",
    "  if(!names.has(name)){missing.push(name);continue}",
    "  present++;const got=await db.collection(name).countDocuments();",
    "  if(got>=n) exact++; else mismatch.push(name+':'+got+'<'+n)",
    "}",
    "const users=await db.collection('users').find({}).limit(3).toArray();",
    "const bots=await db.collection('user_bots').countDocuments();",
    "console.log(JSON.stringify({totalCollections:cols.length,totalDocs:docs,seedCollections:Object.keys(expect).length,",
    "present,exact,missing,mismatch,users:users.map(u=>({_id:u._id,hasPwd:!!u.passwordHash})),bots}));",
    "await c.close()})().catch(e=>{console.error(e.message);process.exit(1)})"
  ].join('\n'))
  const probeOut = await new Promise(function (resolve) {
    const out = []
    const cp = spawn(NODE, [probe], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    cp.stdout.on('data', d => out.push(d.toString()))
    cp.stderr.on('data', d => out.push(d.toString()))
    cp.on('close', code => resolve({ code, text: out.join('') }))
  })
  let stats = null
  try { stats = JSON.parse(probeOut.text.trim().split('\n').pop()) } catch (e) {}
  check('直连隔离库成功', probeOut.code === 0 && !!stats, probeOut.text.trim().slice(0, 200))
  check('种子 36 个集合全部落库', stats && stats.present === stats.seedCollections && stats.missing.length === 0,
    stats ? (stats.present + '/' + stats.seedCollections + ' 落库，缺失=' + JSON.stringify(stats.missing)) : '')
  check('每个种子集合文档数达标（≥种子期望）', stats && stats.exact === stats.seedCollections && stats.mismatch.length === 0,
    stats ? (stats.exact + '/' + stats.seedCollections + ' 达标，不足=' + JSON.stringify(stats.mismatch)) : '')
  check('marker 文档总数 = 931（与种子一致）', fs.existsSync(marker) && JSON.parse(fs.readFileSync(marker, 'utf8')).docs === 931,
    fs.existsSync(marker) ? JSON.parse(fs.readFileSync(marker, 'utf8')).docs + '' : '无')
  check('真实账号可见（admin，含密码哈希）', stats && stats.users.some(u => u._id === 'admin' && u.hasPwd),
    stats ? JSON.stringify(stats.users) : '')
  check('机器人配置可见（user_bots>0）', stats && stats.bots > 0, stats ? ('实际 ' + stats.bots) : '')

  // 5) 幂等：重启后端，种子不应重复导入
  console.log('\n[5] 幂等验证（重启后端，种子应跳过）')
  try { process.kill(b1.pid, 'SIGTERM') } catch (e) {}
  await new Promise(r => setTimeout(r, 1200))
  const blog2 = fs.openSync(path.join(USERDATA, 'backend-stdout2.log'), 'a')
  const b2 = track(spawn(NODE, [path.join(SERVER, 'src', 'index.js')], {
    cwd: SERVER, env, stdio: ['ignore', blog2, blog2], windowsHide: true
  }), 'backend#2')
  const apiUp2 = await waitPort(API_PORT, 25000)
  check('后端二次启动成功', apiUp2, apiUp2 ? ('pid=' + b2.pid) : '启动超时')
  if (apiUp2) {
    const probeOut2 = await new Promise(function (resolve) {
      const out = []
      const cp = spawn(NODE, [probe], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
      cp.stdout.on('data', d => out.push(d.toString()))
      cp.stderr.on('data', d => out.push(d.toString()))
      cp.on('close', code => resolve({ code, text: out.join('') }))
    })
    let stats2 = null
    try { stats2 = JSON.parse(probeOut2.text.trim().split('\n').pop()) } catch (e) {}
    const before = stats ? stats.totalDocs : -1
    const after = stats2 ? stats2.totalDocs : -2
    check('重启后库文档总数不增（种子未重复导入）', stats2 && after === before,
      '重启前 ' + before + ' / 重启后 ' + after)
    check('重启后 seed 集合文档仍达标', stats2 && stats2.exact === stats2.seedCollections,
      stats2 ? (stats2.exact + '/' + stats2.seedCollections) : probeOut2.text.trim().slice(0, 150))
  }

  const failed = results.filter(r => !r.ok)
  console.log('\n=== 结果: ' + (results.length - failed.length) + '/' + results.length + ' 通过 ===')
  return finish(failed.length ? 1 : 0)
}

function finish(code) {
  if (!KEEP) {
    console.log('\n[清理] 终止本脚本启动的进程 …')
    killOwn()
    setTimeout(() => {
      try { fs.rmSync(USERDATA, { recursive: true, force: true }); console.log('[清理] 已删除独立 userData') } catch (e) { console.log('[清理] 删除失败: ' + e.message) }
      process.exit(code)
    }, 800)
  } else {
    console.log('\n[--keep] 保留进程与 userData: ' + USERDATA)
    console.log('手动清理: 结束 pid ' + spawned.map(p => p.pid).join(', ') + ' 后删除该目录')
    process.exit(code)
  }
}

main().catch(e => { console.error('冒烟脚本异常:', e); finish(1) })
