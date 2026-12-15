'use strict'
// 统一路径解析（打包态 / 开发态）—— 打包改造核心（2026-11-19）
// ---------------------------------------------------------------------------
// 开发态（!app.isPackaged）：一切沿用仓库相对结构，零回归。
//   ROOT      = <repo>            （desktop/..）
//   SERVER    = <repo>/server
//   MONGO_BIN = <repo>/.tools/mongodb/.../mongod.exe  （由 mongo.js 自行 findMongod）
//   DATA      = <repo>/data
//   MONGO_DB  = <repo>/.data/mongodb
//
// 打包态（app.isPackaged）：只读资源随包进 resources/，可写数据改到 userData
// （Program Files 无写权限，必须隔离，否则日志/数据库写入失败 → 后端起不来）。
//   RES       = process.resourcesPath
//   SERVER    = <RES>/server            （extraResources 带 server/** 含 node_modules）
//   MONGO_BIN = <RES>/mongod/mongod.exe （extraResources 带 mongod.exe）
//   DATA      = <userData>/data
//   MONGO_DB  = <userData>/mongodb
//
// 所有下游（backend.js / mongo.js / server 的 db.js、index.js）通过环境变量覆盖默认路径：
//   BOTBUDDY_SERVER_DIR / BOTBUDDY_MONGO_BIN / BOTBUDDY_DATA_DIR / BOTBUDDY_MONGO_DBPATH
// 这些 env 由本模块在第 1 步 installEnv() 注入，且只在打包态设置；开发态不设 = 走原逻辑。
const path = require('path')
const fs = require('fs')

let _electron = null
try { _electron = require('electron') } catch (e) { /* 非 Electron 进程（守卫）里也可用本模块做纯计算 */ }

function isPackaged() {
  if (_electron && typeof _electron.app !== 'undefined') return !!_electron.app.isPackaged
  return process.env.BOTBUDDY_PACKAGED === '1'
}

function userDataDir() {
  if (_electron && _electron.app && typeof _electron.app.getPath === 'function') return _electron.app.getPath('userData')
  // 守卫 / 非 Electron：退化到临时目录，保证可计算
  return path.join(require('os').tmpdir(), 'BOTbuddy-packaged-test')
}

function resourcesDir() {
  // BOTBUDDY_RESOURCES_DIR 供守卫 / 自定义安装目录覆盖；正常打包用 process.resourcesPath。
  const override = String(process.env.BOTBUDDY_RESOURCES_DIR || '').trim()
  if (override) return override
  if (process.resourcesPath) return process.resourcesPath
  // 守卫场景：仓库根（extraResources 源）
  return path.join(__dirname, '..', '..', '..')
}

function resolveAll() {
  const DESKTOP = path.join(__dirname, '..')
  const REPO_ROOT = path.join(DESKTOP, '..')
  const RES = resourcesDir()
  const packaged = isPackaged()
  if (!packaged) {
    return {
      packaged: false,
      desktop: DESKTOP,
      root: REPO_ROOT,
      server: path.join(REPO_ROOT, 'server'),
      data: path.join(REPO_ROOT, 'data'),
      mongoDbPath: path.join(REPO_ROOT, '.data', 'mongodb'),
      mongoBin: '', // 开发态由 mongo.js findMongod() 自行扫描 .tools
      resources: RES,
      userData: ''
    }
  }
  const ud = userDataDir()
  return {
    packaged: true,
    desktop: DESKTOP,
    root: RES,
    server: path.join(RES, 'server'),
    data: path.join(ud, 'data'),
    mongoDbPath: path.join(ud, 'mongodb'),
    mongoBin: path.join(RES, 'mongod', 'mongod.exe'),
    resources: RES,
    userData: ud
  }
}

/** 在 require('./backend') 之前调用：把解析出的路径注入 process.env 供下游读取。 */
function installEnv() {
  const p = resolveAll()
  if (p.packaged) {
    process.env.BOTBUDDY_PACKAGED = '1'
    process.env.BOTBUDDY_SERVER_DIR = p.server
    process.env.BOTBUDDY_DATA_DIR = p.data
    process.env.BOTBUDDY_PERSIST_DIR = p.data
    process.env.BOTBUDDY_MONGO_DBPATH = p.mongoDbPath
    if (p.mongoBin && fs.existsSync(p.mongoBin)) process.env.BOTBUDDY_MONGO_BIN = p.mongoBin
    // 首次运行：把随包的种子 data/config 模板复制到可写目录（不覆盖已有）
    seedUserData(p)
  }
  return p
}

/** 首次运行把只读模板拷到 userData；已有文件绝不覆盖（用户配置/数据优先）。 */
function seedUserData(p) {
  try {
    fs.mkdirSync(p.data, { recursive: true })
    fs.mkdirSync(p.mongoDbPath, { recursive: true })
    const seed = path.join(p.resources, 'config-template')
    if (fs.existsSync(seed)) {
      for (const name of fs.readdirSync(seed)) {
        const src = path.join(seed, name)
        const dst = path.join(p.data, name)
        if (fs.statSync(src).isFile() && !fs.existsSync(dst)) fs.copyFileSync(src, dst)
      }
    }
  } catch (e) { /* 种子复制失败不阻断启动，后端会按需重建 */ }
}

module.exports = { isPackaged, resolveAll, installEnv, seedUserData }
