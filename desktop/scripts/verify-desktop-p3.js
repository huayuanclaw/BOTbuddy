// 守卫：P3（control / commands / settings / profile / plugins）桌面移植的「全链路契约锁」。
// 运行：node desktop/scripts/verify-desktop-p3.js
// 设计原则（沿用项目守卫铁律）：
//   ① 先断言「提取数 > 0」，否则一切断言都在空串上跑 ⇒ 假绿。
//   ② 锚在真正持有逻辑的位置（切函数体 / 真跑模块），不用裸 basename includes。
//   ③ 双向锁「前端出现的 action 字面量 ↔ 后端真实注册的 handlers」，不只是数文件存在。
//   ④ 锁本轮真实踩过的坑：authUser 漏 await、空串塞进查询条件、Date 与 $gte 比较、
//      空骨架 ok:true 假绿、整串 secret 出服务端。
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '../..')
const D = path.join(ROOT, 'desktop/src')
const S = path.join(ROOT, 'server/src')

let pass = 0, fail = 0
function ok(cond, msg) {
  if (cond) { pass++; console.log('  ✅ ' + msg) }
  else { fail++; console.log('  ❌ ' + msg) }
}
function read(p) { try { return fs.readFileSync(p, 'utf8') } catch (e) { return '' } }

const main = read(path.join(D, 'main.tsx'))
const slices = read(path.join(D, 'lib/slices.ts'))
const css = read(path.join(D, 'global.css'))
const idx = read(path.join(S, 'actions/index.js'))
const serverEntry = read(path.join(S, 'index.js'))
const auth = read(path.join(S, 'auth.js'))
const common = read(path.join(S, 'actions/_common.js'))
const db = read(path.join(S, 'db.js'))

const PAGES = ['control', 'commands', 'settings', 'profile', 'plugins']
const pageSrc = {}
for (const p of PAGES) pageSrc[p] = read(path.join(D, 'pages', p, p[0].toUpperCase() + p.slice(1) + '.page.tsx'))
const actSrc = {}
for (const p of PAGES) actSrc[p] = read(path.join(S, 'actions', p + '.js'))

// action 字面量提取：覆盖 call/callAuto/callWithLoading 调用、三元分支、注释里的契约说明
const ACTION_RE = /['"]((?:auth|admin|cmd|command|config|control|dashboard|group|keyword|log|md|music|mybot|panel|plugin|profile|report|settings|slice|task|channel|c2c|subscribe)\/[a-z0-9_\/]+)['"]/g
function actionsOf(src) {
  const out = new Set(); let m
  const re = new RegExp(ACTION_RE.source, 'g')
  while ((m = re.exec(src)) !== null) out.add(m[1])
  return out
}

console.log('\n=== A. 页面与路由（先自证提取数 > 0）===')
for (const p of PAGES) {
  const src = pageSrc[p]
  ok(src.length > 2000, p + ' 页面源码非空（' + src.length + ' 字符）')
  ok(/Page\(\{/.test(src), p + ' 使用 Page() 运行时')
  ok(/render\s*\(\s*ctx\s*:/.test(src) || /render\s*\(ctx\s*\)/.test(src), p + ' 提供 render(ctx) 视图')
  ok(main.indexOf("registerRoute('/" + p + "'") >= 0, 'main.tsx 注册 /' + p + ' 路由')
  ok(main.indexOf('@/pages/' + p + '/' + p[0].toUpperCase() + p.slice(1) + '.page') >= 0, 'main.tsx import ' + p + ' 页面')
}
ok(slices.indexOf("key: 'control'") >= 0 && slices.indexOf("key: 'plugins'") >= 0, '侧栏导航补齐 control / plugins')
ok(/page-control .grid|page-control, .page-commands/.test(css), 'global.css 含 P3 页面样式')
ok(/await authUser\(payload\)/.test(serverEntry), 'server/index.js 已 await authUser（否则身份解析恒为 Promise）')

console.log('\n=== B. 前端 action ↔ 后端 handler 双向对齐（真跑 dispatcher）===')
// 真跑：直接 require 调度器拿 handlers 全集，胜过对源码做正则计数
let handlers = {}
try { handlers = require(path.join(S, 'actions/index.js')).handlers || {} } catch (e) { console.log('  ⚠️ require actions 失败: ' + e.message) }
const handlerNames = Object.keys(handlers)
ok(handlerNames.length >= 90, 'dispatcher 真实注册 action 数 ' + handlerNames.length + '（P1/P2 43 + P3 ≥47）')

const frontActions = new Set()
for (const p of PAGES) for (const a of actionsOf(pageSrc[p])) frontActions.add(a)
ok(frontActions.size >= 25, '前端 5 页提取到 action 字面量 ' + frontActions.size + ' 个（先自证非空）')
const missingBackend = Array.from(frontActions).filter(a => handlerNames.indexOf(a) < 0)
ok(missingBackend.length === 0, '前端调用的每个 action 后端都有实现' + (missingBackend.length ? '（缺：' + missingBackend.join(', ') + '）' : ''))

const backActions = new Set()
for (const p of PAGES) for (const a of actionsOf(actSrc[p])) backActions.add(a)
ok(backActions.size >= 40, '后端 5 模块提取到 action 字面量 ' + backActions.size + ' 个（先自证非空）')
const missingFrontOrUnreg = Array.from(backActions).filter(a => handlerNames.indexOf(a) < 0)
ok(missingFrontOrUnreg.length === 0, '后端模块声明的每个 action 都真实注册' + (missingFrontOrUnreg.length ? '（缺：' + missingFrontOrUnreg.join(', ') + '）' : ''))
for (const p of PAGES) {
  ok(idx.indexOf("require('./" + p + "').regAll(reg)") >= 0, 'index.js 注册 ' + p + '.regAll')
  ok(/function regAll\(reg\)/.test(actSrc[p]) || /function regAll\s*\(/.test(actSrc[p]), p + ' 模块导出 regAll(reg)')
}

console.log('\n=== C. 安全铁律（真跑 _common / 各模块导出）===')
let commonMod = {}, settingsMod = {}, profileMod = {}, pluginsMod = {}, commandsMod = {}
try {
  commonMod = require(path.join(S, 'actions/_common.js'))
  settingsMod = require(path.join(S, 'actions/settings.js'))
  profileMod = require(path.join(S, 'actions/profile.js'))
  pluginsMod = require(path.join(S, 'actions/plugins.js'))
  commandsMod = require(path.join(S, 'actions/commands.js'))
} catch (e) { console.log('  ⚠️ require 模块失败: ' + e.message) }

ok(typeof commonMod.scope === 'function' &&
  commonMod.scope({ uid: 'u1', botAppId: 'b1' }).ownerUserId === 'u1' &&
  commonMod.scope({ uid: 'u1', botAppId: 'b1' }).botAppId === 'b1', '_common.scope 真跑：双键 = {ownerUserId, botAppId}')
ok(commonMod.scope({ uid: 'u1' }).botAppId === '', '_common.scope 真跑：缺 appId ⇒ 空串（fail-closed，不回退系统机器人）')
ok(commonMod.guard(null) && commonMod.guard(null).code === 401, '_common.guard 真跑：无登录态返回 401')
ok(commonMod.guard({ uid: 'u1' }) === null, '_common.guard 真跑：有登录态放行')
const masked = commonMod.maskSecret('abcdefghijk')
ok(masked.length === 11 && masked.prefix === 'abcdef' && JSON.stringify(masked).indexOf('abcdefghijk') < 0,
  '_common.maskSecret 真跑：只给长度 + 前 6 位，绝不回完整凭证')
ok(!/botAppId\s*=\s*process\.env\.QQ_APP_ID/.test(common), '_common 不把环境变量 AppID 当归属回退（注释提及不算）')
ok(/async function authUser/.test(auth) && /await collection\('user_bots'\)\.findOne/.test(auth),
  'authUser 是 async 且真 await 查库（切换机器人后归属键才会更新）')
ok(/let botAppId = ''/.test(auth), 'authUser 无激活机器人时返回空串，不硬编码 bot_demo_1')
ok(/platformAdmin === true/.test(actSrc.settings) && !/payload\.isAdmin|payload\.role/.test(actSrc.settings),
  'admin/check 唯一入口 fail-closed：只认库里 platformAdmin，不读入站管理员标记')
ok(/ownerUserId: user\.uid, appId/.test(actSrc.settings), 'mybot/switch|delete 先按 ownerUserId 校验目标归属（拒绝越权）')
ok(!/appSecret\s*:/.test(actSrc.settings.slice(0, actSrc.settings.indexOf('function regAll'))),
  'mybot/list 的 botView 不返回 appSecret')
ok(/maskSecret/.test(actSrc.settings) && /secretLength|secretPrefix/.test(actSrc.settings), 'token_info 只回长度与前缀')
ok(profileMod.PROFILE_FIELDS && profileMod.PROFILE_FIELDS.indexOf('passwordHash') < 0 &&
  profileMod.PROFILE_FIELDS.indexOf('platformAdmin') < 0 && profileMod.PROFILE_FIELDS.indexOf('role') < 0,
  'profile_update 白名单不含 passwordHash / platformAdmin / role（防提权）')
ok(pluginsMod.SLICE_MANIFEST && pluginsMod.SLICE_MANIFEST.length >= 10 &&
  !pluginsMod.SLICE_MANIFEST.some(s => /运势|fortune/i.test(s.id + s.name + s.desc)),
  '插片清单无「每日运势」等封建迷信公开页入口')

console.log('\n=== D. 命令库云端瘦包契约 ===')
ok(commandsMod.BUILTIN_MODULES && commandsMod.BUILTIN_MODULES.length >= 3, '云端提供内置模块基线（真跑导出）')
ok(/builtinModules/.test(actSrc.commands) && /builtinModules/.test(idx + actSrc.commands),
  'command/list 返回 builtinModules（桌面端 merged 模式依赖）')
ok(!/admin-cmd-modules/.test(pageSrc.commands) && !/admin-cmd-modules/.test(pageSrc.settings),
  'P3 页面未 require 已下线的 328KB 本地镜像')
ok(!/TODO: 平移 qq-bot-api _buildCommandCatalog/.test(idx) && !/data: \{ enabled: \{\} \}/.test(idx),
  '四处 ok:true 空骨架已删除（不再「连通但无数据」假绿）')
ok(handlerNames.indexOf('command/list') >= 0 && handlerNames.indexOf('slice/list') >= 0 &&
  handlerNames.indexOf('mybot/check') >= 0 && handlerNames.indexOf('dashboard/overview') >= 0,
  '四个被替代的 action 均由真实实现注册')

console.log('\n=== E. 本轮反模式锁（防止同类 bug 复发）===')
// 先逐行剔注释（注释里会写「不能这么写 { id: payload.id || '' }」这类反例说明），
// 再只在「查询调用的参数对象」里查该反模式；insertOne 的字段默认值不算违规。
function stripComments(src) {
  return src.split(/\r?\n/).filter(l => !/^\s*(\/\/|\/\*|\*|\*\/)/.test(l)).join('\n')
}
const EMPTY_IN_QUERY = /(?:find|findOne|updateOne|deleteOne|countDocuments)\s*\(\s*\{[^)]{0,300}?payload\.\w+\s*\|\|\s*''/
const badFiles = PAGES.filter(p => EMPTY_IN_QUERY.test(stripComments(actSrc[p])))
ok(badFiles.length === 0, '后端查询条件无「空串塞进查询」反模式（已剔注释）' + (badFiles.length ? '（' + badFiles.join(', ') + '）' : ''))
// 自证这条锁真能抓到反例，否则等于没锁（喂一段真实违规样本）
ok(EMPTY_IN_QUERY.test("const x = await coll('t').findOne({ ownerUserId: u, id: payload.id || '', slot: payload.slot || '' })"),
  '反模式检测器自证：喂违规样本能命中（不是恒 false 的假绿）')
ok(Object.values(actSrc).every(s => s.indexOf('$or: undefined') < 0), '无 $or: undefined 脏条件（内存 db 不支持 $or）')
ok(/\.getTime\(\)/.test(actSrc.control) && !/\$gte\s*:/.test(actSrc.control),
  'control 时间窗口在 JS 里比 .getTime()，不用 $gte 查询（内存集合 Date 已变 ISO 字符串）')
ok(Object.values(pageSrc).every(s => s.indexOf('encodeURIComponent') < 0), 'P3 页面无 openid urlencode')
ok(/P3 种子/.test(db), 'db.js 含 P3 种子数据')
ok(/appId: '1903407841'/.test(db), '种子 appId 为 8~12 位纯数字（对齐 VALID_APPID 校验）')
ok(/ownerUserId: 'other'/.test(db), '种子含他人机器人（用于越权拒绝回归）')

console.log('\n=== G. P1/P2 双键隔离系统性整改（防回退）===')
const gGroups = read(path.join(S, 'actions/groups.js'))
const gSub = read(path.join(S, 'actions/subscribe.js'))
const gAdmin = read(path.join(S, 'actions/admin.js'))
const gC2c = read(path.join(S, 'actions/c2c.js'))
const gChannel = read(path.join(S, 'actions/channel.js'))
ok(/find\(\{ \.\.\.scope\(user\), alive/.test(gGroups), 'group/list 按双键过滤（原为全表 find，会串别人的群）')
ok(/group_welcomes'\)\.find\(scope\(user\)\)/.test(gGroups), 'group/welcome_list 按双键过滤')
ok(!/bot_demo_1/.test(stripComments(gSub)), 'subscribe 代码（剔注释后）不含「硬编码回退系统机器人」')
// 🚨 2026-11 修正：订阅域归属铁律是「只按 botAppId」（QQ 端 webhook 无小程序登录态，
//    双键查会把同一条订阅分裂两份）⇒ 断言改为锁住 subWhere/auditScope，而**不是**锁 scope(user)。
//    同时锁「缺 appId 用永不命中的哨兵值」：绝不退化成全表、也绝不回退系统机器人。
{
  const gSubNoC = stripComments(gSub)
  const subWhereUses = (gSubNoC.match(/subWhere\(user/g) || []).length
  ok(subWhereUses >= 5, 'subscribe 查询一律走 subWhere(user…) 的 botAppId 单键（实测 ' + subWhereUses + ' 处）')
  ok(/botAppId:\s*'__NO_BOT__'/.test(gSubNoC), '缺 appId 时用 __NO_BOT__ 哨兵（永不命中，绝不退化成全表）')
  ok(!/\.\.\.scope\(user\)/.test(gSubNoC), 'subscribe 查询不使用 {ownerUserId,botAppId} 双键（会分裂同一条订阅）')
  // 自证：把哨兵换成空字符串（= 退化成全表）时上面那条正则必须抓不到 ⇒ 检测器有牙齿
  ok(!/botAppId:\s*'__NO_BOT__'/.test("const base = appId ? { botAppId: appId } : { botAppId: '' }"),
    '哨兵检测器自证：喂「空 appId 退化全表」样本能判否')
}
ok(/countDocuments\(\{ \.\.\.s, alive/.test(gAdmin), 'admin/stats 群数按 bot 隔离（管理端数字不许全表 count）')
ok(/id, ownerUserId: user\.uid, botAppId: user\.botAppId/.test(gC2c), 'c2c/recall 写回带双键')
const gTasks = stripComments(fs.readFileSync(path.join(ROOT, 'server/src/actions/tasks.js'), 'utf8'))
ok(/scope\(user\)/.test(gTasks) && (gTasks.match(/\.\.\.scope\(user\)/g) || []).length >= 5, 'task/* 写回一律带 {ownerUserId,botAppId} 双键')
const allActionSrc = Object.values(actSrc).concat([gGroups, gSub, gAdmin, gC2c, gChannel]).join('\n')
ok(!/\|\| 'bot_demo_1'/.test(allActionSrc), '全部 action 模块无「缺 appId 回退系统机器人」写法')
// 业务集合的查询不得只按 id（切 bot 会串数据）；允许 updateOne 第一参为含 botAppId 的对象
// 只拦「查询对象里除 id 外什么都没有」的写法；{ id, ownerUserId, botAppId } 是合规的
const BIZ = /'(known_groups|scheduled_subscriptions|scheduled_tasks|c2c_history|custom_commands|keywords|md_templates|plugins|slice_enabled)'\)\.(find|findOne|countDocuments|deleteOne|updateOne)\(\{\s*(?:id|id:\s*payload\.id)\s*\}\)/
ok(!BIZ.test(allActionSrc), '业务集合查询不存在「只按 id」写法（切 bot 会串数据）')
ok(BIZ.test("coll('scheduled_subscriptions').findOne({ id })"), '业务集合检测器自证：喂违规样本能命中')

console.log('\n=== H. TSX import 路径静态解析（无 tsc 时抓编译级路径错误）===')
// 桌面端依赖装不上时无法跑 tsc --noEmit，但 import 路径写错是最常见的编译失败来源。
// 这里按 vite.config.ts 的 alias（'@' → src）真实解析到磁盘文件，比正则断言有牙齿。
function resolveImport(spec, fromFile) {
  if (!spec.startsWith('.') && !spec.startsWith('@/')) return true // 第三方包，交给 npm
  const base = spec.startsWith('@/')
    ? path.join(D, spec.slice(2))
    : path.resolve(path.dirname(fromFile), spec)
  const candidates = [base, base + '.tsx', base + '.ts', base + '.js', base + '.jsx', base + '.css',
    path.join(base, 'index.tsx'), path.join(base, 'index.ts')]
  return candidates.some(c => { try { return fs.statSync(c).isFile() } catch (e) { return false } })
}
const IMPORT_RE = /from\s+['"]([^'"]+)['"]/g
let importCount = 0
const broken = []
for (const p of PAGES) {
  const file = path.join(D, 'pages', p, p[0].toUpperCase() + p.slice(1) + '.page.tsx')
  let m
  const re = new RegExp(IMPORT_RE.source, 'g')
  while ((m = re.exec(pageSrc[p])) !== null) {
    importCount++
    if (!resolveImport(m[1], file)) broken.push(p + ': ' + m[1])
  }
}
ok(importCount >= 10, 'P3 五页提取到 import 语句 ' + importCount + ' 条（先自证非空）')
ok(broken.length === 0, '所有本地 import 都能解析到真实文件' + (broken.length ? '（缺：' + broken.join(', ') + '）' : ''))
ok(fs.existsSync(path.join(D, 'wx/page-runtime.tsx')) && fs.existsSync(path.join(D, 'lib/api.ts')),
  'Page 运行时与 api.ts 路径存在（alias @ → src 与 vite.config.ts 一致）')

console.log('\n=== F. 结果 ===')
console.log('  通过 ' + pass + ' / ' + (pass + fail))
if (fail) { console.log('  ❌ 失败 ' + fail + ' 项'); process.exit(1) }
console.log('  ✅ P3 守卫全部通过')
