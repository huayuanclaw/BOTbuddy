'use strict'
// 守卫：桌面安装包全链路契约锁。
// 运行：node scripts/verify-packaging.js
// 铁律：
//   ① 先自证提取非空，再断言，避免空串假绿。
//   ② 真跑纯函数（seedImport.revive / BSON 往返），不写真实库。
//   ③ 变异翻红：喂违规样本必须被检测器抓到。
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.join(__dirname, '..')
const D = path.join(ROOT, 'desktop')
let pass = 0, fail = 0
function ok(cond, msg) {
  if (cond) { pass++; console.log('  ✅ ' + msg) }
  else { fail++; console.log('  ❌ ' + msg) }
}
function read(p) { try { return fs.readFileSync(p, 'utf8') } catch (e) { return '' } }
function loadCJS(src, extras) {
  const module = { exports: {} }
  const sb = Object.assign({ module, exports: module.exports, require, console, process, Buffer, Date, Array, Object, String, Number, __dirname: path.join(ROOT, 'server', 'src') }, extras || {})
  vm.createContext(sb)
  new vm.Script(src, { filename: 'm.js' }).runInContext(sb)
  return module.exports
}

const pkg = JSON.parse(read(path.join(D, 'package.json')))
const pathsSrc = read(path.join(D, 'electron', 'paths.js'))
const mainSrc = read(path.join(D, 'electron', 'main.js'))
const indexSrc = read(path.join(ROOT, 'server', 'src', 'index.js'))
const seedSrc = read(path.join(ROOT, 'server', 'src', 'seedImport.js'))
const exportSrc = read(path.join(ROOT, 'scripts', 'export-packaged-seed.js'))

console.log('=== A. 打包清单完整性 ===')
const extra = Array.from(pkg.build && pkg.build.extraResources || [])
ok(extra.length >= 6, 'extraResources 非空（先自证 ' + extra.length + ' 条）')
const serverRule = extra.find(r => String(r.from) === '../server')
ok(!!serverRule && Array.isArray(serverRule.filter) && serverRule.filter.indexOf('!.env') >= 0 && serverRule.filter.indexOf('!**/.env') >= 0,
  'server 打包规则显式排除 .env（防真实密钥进安装包）')
const mongoRule = extra.find(r => String(r.to) === 'mongod')
ok(!!mongoRule, 'mongod 作为独立资源打包')
const dlls = ['msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll']
for (const d of dlls) {
  ok(mongoRule && mongoRule.filter.indexOf(d) >= 0, 'mongod 运行库 ' + d + ' 随包（目标机无 VC++ 也能起）')
}
const seedRule = extra.find(r => String(r.to) === 'seed-data/seed-data.json')
ok(!!seedRule && String(seedRule.from) === 'assets/seed-data.json', '业务数据快照随包进 seed-data/')
ok(fs.existsSync(path.join(D, 'assets', 'seed-data.json')), '种子文件真实存在')
const iconRule = extra.find(r => String(r.to) === 'assets/icon.ico')
ok(!!iconRule && fs.existsSync(path.join(D, 'assets', 'icon.ico')), '安装图标存在且随包')
ok(pkg.build && pkg.build.nsis && pkg.build.nsis.oneClick === false, 'NSIS 安装包非 one-click（可选安装目录，符合使用习惯）')
ok(pkg.build && pkg.build.win && pkg.build.win.signAndEditExecutable === false,
  'Windows 跳过 rcedit/signtool 工具链（非管理员机 winCodeSign 含 macOS symlink 会解压失败）')
const ico = fs.readFileSync(path.join(D, 'assets', 'icon.ico'))
ok(ico.readUInt16LE(4) >= 1 && ico[6] === 0 && ico[7] === 0,
  '安装图标 ICO 宽高字节为 0（=256×256），electron-builder 不会因 249 拒绝')

console.log('\n=== B. 打包态路径隔离（Program Files 只读）===')
ok(/BOTBUDDY_SERVER_DIR/.test(pathsSrc) && /BOTBUDDY_DATA_DIR/.test(pathsSrc) && /BOTBUDDY_MONGO_DBPATH/.test(pathsSrc),
  'paths.js 注入 server / data / mongodb 三条路径 env')
ok(/BOTBUDDY_PERSIST_DIR/.test(pathsSrc), 'paths.js 注入持久化目录（头像/用户数据不写只读区）')
ok(/seedUserData/.test(pathsSrc) && /config-template/.test(pathsSrc), '首次运行把配置模板拷到可写 userData')
ok(/require\('\.\/paths'\)\.installEnv\(\)/.test(mainSrc), 'main.js 在 require backend 之前安装路径 env')
ok(/NODE_ENV|BOTBUDDY_NODE/.test(indexSrc + mainSrc) || /ELECTRON_RUN_AS_NODE/.test(read(path.join(D, 'electron', 'backend.js'))),
  '后端用 Electron 退化 Node，目标机无需装 Node')

console.log('\n=== C. 数据快照导出（只读 + 剔除噪音）===')
ok(exportSrc.length > 1200, '导出脚本非空（先自证）')
const excludeM = /const EXCLUDE = \/([^/]+)\//.exec(exportSrc)
ok(!!excludeM, '导出脚本含显式排除规则')
const excl = excludeM ? excludeM[1] : ''
ok(/c2c_history/.test(excl) && /webhook_events/.test(excl) && /_cache/.test(excl),
  '历史消息 / webhook 事件 / 缓存一律不进种子')
ok(/passwordHash|users/.test(exportSrc) && /user_bots/.test(exportSrc), '账号与机器人配置随包（换机开箱即用）')
const seed = JSON.parse(read(path.join(D, 'assets', 'seed-data.json')))
ok(seed && seed.format === 'botbuddy-seed/1' && seed.count > 0, '种子格式合法且非空（' + (seed && seed.count) + ' 条）')
ok(seed.collections && seed.collections.users && seed.collections.user_bots, '种子含 users / user_bots')
ok(!seed.collections.c2c_history && !seed.collections.webhook_events, '种子不含历史消息 / 事件噪音')

console.log('\n=== D. 首次导入幂等（真跑）===')
ok(seedSrc.length > 1500, '导入模块非空（先自证）')
const si = loadCJS(seedSrc)
ok(si && typeof si.importSeed === 'function' && typeof si.revive === 'function', 'seedImport 导出 importSeed / revive')
const d = si.revive({ $date: 1700000000000 })
ok(d instanceof Date && d.getTime() === 1700000000000, 'revive 真跑：$date 还原为 Date')
const oid = si.revive({ $oid: '507f1f77bcf86cd799439011' })
ok(oid && oid._bsontype === 'ObjectId', 'revive 真跑：$oid 还原为 ObjectId')
const nested = si.revive({ a: [{ $date: 1 }], b: { $oid: '507f1f77bcf86cd799439011' } })
ok(nested.a[0] instanceof Date && nested.b && nested.b._bsontype === 'ObjectId', 'revive 真跑：嵌套结构递归还原')
ok(/BOTBUDDY_PACKAGED/.test(seedSrc) && /markerPath/.test(seedSrc), '导入仅打包态 + marker 幂等锁')
ok(/deleteMany\(\{\}\)/.test(seedSrc) && /insertMany/.test(seedSrc), '真实账号覆盖演示 admin（先清后写）')
const clearLoop = /await db\.collection\(name\)\.deleteMany\(\{\}\)/.test(seedSrc)
ok(clearLoop, '每个待导集合导入前都清空（防 db 演示种子 _id 撞键导致半途失败）')
ok(/index/.test(indexSrc) && /importSeed/.test(indexSrc), '后端启动序列挂载种子导入')

console.log('\n=== E. 反模式锁（变异翻红）===')
const hasEnvExclusion = (s) => /!\ \*\*\/\.env/.test(s) || /!\*\*\/\.env/.test(s)
ok(hasEnvExclusion(JSON.stringify(extra)), 'env 排除检测器：当前配置命中')
ok(!hasEnvExclusion(JSON.stringify([{ from: '../server', to: 'server', filter: ['**/*'] }])),
  '变异翻红：去掉 .env 排除必须被抓到')
const hasDlls = (s) => dlls.every(x => s.indexOf(x) >= 0)
ok(hasDlls(JSON.stringify(extra)), 'DLL 检测器：当前配置命中')
ok(!hasDlls(JSON.stringify([{ from: '../.tools/.../mongod.exe', to: 'mongod/mongod.exe' }])),
  '变异翻红：只打包 mongod.exe 不打包 DLL 必须被抓到')

console.log('\n=== F. 结果 ===')
console.log('  通过 ' + pass + ' / ' + (pass + fail))
if (fail) { console.log('  ❌ 失败 ' + fail + ' 项'); process.exit(1) }
console.log('  ✅ 打包守卫全部通过')
