'use strict'
/**
 * 打包路径改造守卫（2026-11-19）
 * ─────────────────────────────────────────────────────────────────────────
 * A. paths.js 纯计算：开发态 = 仓库相对路径；打包态 = resources 只读 + %APPDATA% 可写。
 * B. env 注入链：main.js 在 require('./backend') 前调 paths.installEnv()；
 *    backend.js / mongo.js / db.js / index.js 都读对应 env 覆盖默认路径。
 * C. electron-builder 配置：files 含 assets；extraResources 含 server/mongod/配置模板，
 *    且排除敏感运行数据（data/*.json、.env）。
 * D. 源码契约 + 变异翻红。
 *
 * 运行：node scripts/verify-packaging-paths.js
 */
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')

const ROOT = path.join(__dirname, '..')
const R = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const PATHS_JS = R('desktop/electron/paths.js')
const MAIN_JS = R('desktop/electron/main.js')
const BACKEND_JS = R('desktop/electron/backend.js')
const MONGO_JS = R('server/scripts/mongo.js')
const DB_JS = R('server/src/db.js')
const INDEX_JS = R('server/src/index.js')
const PKG = JSON.parse(R('desktop/package.json'))

let pass = 0, fail = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  [ok] ' + name) }
  else { fail++; bad.push(name); console.log('  [FAIL] ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 300))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

function loadPaths(env) {
  const file = path.join(ROOT, 'desktop/electron/paths.js')
  const script = 'const m=require(' + JSON.stringify(file) + ');process.stdout.write(JSON.stringify(m.resolveAll()))'
  const e = Object.assign({}, process.env, env || {})
  delete e.BOTBUDDY_PACKAGED
  delete e.BOTBUDDY_RESOURCES_DIR
  if (env && env.BOTBUDDY_PACKAGED) e.BOTBUDDY_PACKAGED = env.BOTBUDDY_PACKAGED
  if (env && env.BOTBUDDY_RESOURCES_DIR) e.BOTBUDDY_RESOURCES_DIR = env.BOTBUDDY_RESOURCES_DIR
  return JSON.parse(execFileSync(process.execPath, ['-e', script], { cwd: ROOT, env: e }).toString())
}

// ── A. paths.js 纯计算 ──
section('A. paths.js 路径计算')
const dev = loadPaths({})
ok('A1 开发态 packaged=false', dev.packaged === false, dev.packaged)
ok('A2 开发态 server=仓库/server', dev.server === path.join(ROOT, 'server'), dev.server)
ok('A3 开发态 data=仓库/data', dev.data === path.join(ROOT, 'data'), dev.data)
ok('A4 开发态 mongoDbPath=仓库/.data/mongodb', dev.mongoDbPath === path.join(ROOT, '.data', 'mongodb'), dev.mongoDbPath)
const FAKE_RES = path.join(ROOT, 'desktop', 'release', 'win-unpacked', 'resources')
const prod = loadPaths({ BOTBUDDY_PACKAGED: '1', BOTBUDDY_RESOURCES_DIR: FAKE_RES })
ok('A5 打包态 packaged=true', prod.packaged === true, prod.packaged)
ok('A6 打包态 server 在 resources 下', prod.server === path.join(FAKE_RES, 'server'), prod.server)
ok('A7 打包态 data 在 userData(BOTbuddy) 下', /BOTbuddy/.test(prod.data), prod.data)
ok('A8 打包态 mongoDbPath 独立于 data', prod.mongoDbPath !== prod.data && /mongodb/.test(prod.mongoDbPath), prod.mongoDbPath)
ok('A9 打包态 mongoBin 指向 resources/mongod', /mongod/.test(prod.mongoBin), prod.mongoBin)

// ── B. env 注入链 ──
section('B. env 注入链')
ok('B1 main.js 在 require(backend) 前调 installEnv()',
  /require\('\.\/paths'\)\.installEnv\(\)[\s\S]{0,120}?const backend = require\('\.\/backend'\)/.test(MAIN_JS))
ok('B2 backend.js 用 BOTBUDDY_SERVER_DIR 覆盖 SERVER', /process\.env\.BOTBUDDY_SERVER_DIR/.test(BACKEND_JS))
ok('B3 backend.js 用 BOTBUDDY_DATA_DIR 覆盖 DATA', /process\.env\.BOTBUDDY_DATA_DIR/.test(BACKEND_JS))
ok('B4 mongo.js 用 BOTBUDDY_MONGO_DBPATH 覆盖 DB_PATH', /process\.env\.BOTBUDDY_MONGO_DBPATH/.test(MONGO_JS))
ok('B5 mongo.js findMongod 优先 BOTBUDDY_MONGO_BIN', /BOTBUDDY_MONGO_BIN/.test(MONGO_JS) && /findMongod/.test(MONGO_JS))
ok('B6 db.js 用 BOTBUDDY_PERSIST_DIR 覆盖落盘目录', /process\.env\.BOTBUDDY_PERSIST_DIR/.test(DB_JS))
ok('B7 index.js .env 优先读可写 data 目录', /BOTBUDDY_DATA_DIR/.test(INDEX_JS))
ok('B8 paths.js 注入全部 5 个 env',
  ['BOTBUDDY_PACKAGED', 'BOTBUDDY_SERVER_DIR', 'BOTBUDDY_DATA_DIR', 'BOTBUDDY_PERSIST_DIR', 'BOTBUDDY_MONGO_DBPATH']
    .every(k => PATHS_JS.indexOf(k) >= 0))

// ── C. electron-builder 配置 ──
section('C. 打包配置')
ok('C1 files 含 assets（托盘图标入 asar）', (PKG.build.files || []).some(f => /assets/.test(f)), PKG.build.files)
ok('C2 extraResources 含 server', (PKG.build.extraResources || []).some(r => /server/.test(r.to || '')), PKG.build.extraResources)
ok('C3 extraResources 含 mongod.exe', (PKG.build.extraResources || []).some(r => /mongod/.test(r.to || '')), PKG.build.extraResources)
ok('C4 extraResources 含配置模板', (PKG.build.extraResources || []).some(r => /config-template/.test(r.to || '')), PKG.build.extraResources)
ok('C5 server filter 排除 .data（不带运行数据库）',
  (PKG.build.extraResources || []).some(r => /server/.test(r.to || '') && (r.filter || []).some(f => /\.data/.test(f))),
  (PKG.build.extraResources || []).find(r => /server/.test(r.to || '')))
ok('C6 server filter 排除 *.log',
  (PKG.build.extraResources || []).some(r => /server/.test(r.to || '') && (r.filter || []).some(f => /\.log/.test(f))))
ok('C7 win target 为 nsis x64', JSON.stringify(PKG.build.win).indexOf('nsis') >= 0 && JSON.stringify(PKG.build.win).indexOf('x64') >= 0, PKG.build.win)
ok('C8 mac target dmg 存在', !!PKG.build.mac && JSON.stringify(PKG.build.mac).indexOf('dmg') >= 0, PKG.build.mac)
ok('C9 linux target AppImage 存在', !!PKG.build.linux && JSON.stringify(PKG.build.linux).indexOf('AppImage') >= 0, PKG.build.linux)
ok('C10 无 data/*.json 直接入包（敏感运行数据不分发）',
  !(PKG.build.extraResources || []).some(r => /data/.test(r.from || '') && !/server/.test(r.from || '')),
  PKG.build.extraResources)

// ── D. 变异翻红（配置被破坏时守卫能发现）──
section('D. 变异翻红')
const mutPkg = JSON.parse(JSON.stringify(PKG))
mutPkg.build.extraResources = mutPkg.build.extraResources.filter(r => !/mongod/.test(r.to || ''))
ok('D1 去掉 mongod extraResource 后 C3 应失败',
  !(mutPkg.build.extraResources || []).some(r => /mongod/.test(r.to || '')),
  '模拟移除')
const mutBackend = BACKEND_JS.replace("const SERVER = process.env.BOTBUDDY_SERVER_DIR ||", "const SERVER =")
ok('D2 backend 去掉 env 覆盖后 B2 应失败',
  /const SERVER = process\.env\.BOTBUDDY_SERVER_DIR/.test(BACKEND_JS) && !/const SERVER = process\.env\.BOTBUDDY_SERVER_DIR/.test(mutBackend))
const mutMongo = MONGO_JS.replace("const DB_PATH = process.env.BOTBUDDY_MONGO_DBPATH ||", "const DB_PATH =")
ok('D3 mongo 去掉 env 覆盖后 B4 应失败',
  /const DB_PATH = process\.env\.BOTBUDDY_MONGO_DBPATH/.test(MONGO_JS) && !/const DB_PATH = process\.env\.BOTBUDDY_MONGO_DBPATH/.test(mutMongo))

console.log('\n================ 结果 ================')
console.log('PASS=' + pass + '  FAIL=' + fail)
if (bad.length) { console.log('失败项:\n - ' + bad.join('\n - ')); process.exitCode = 1 }
