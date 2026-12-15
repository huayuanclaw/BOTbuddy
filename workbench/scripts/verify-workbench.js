// 工作台发布包守卫：静态核验「可发布 / 可共享 / 原功能零回归」。
// 与项目既有 222 个 verify-*.js 同风格：真读磁盘、逐条断言、带变异自证防恒真假绿。
//
// 用法：node scripts/verify-workbench.js（须先跑 node scripts/sync.js）
// 退出码：全部通过 0，有失败 1。

const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const PROJECT = path.join(ROOT, '..')
let total = 0, pass = 0, fail = 0

function ok(cond, label, extra) {
  total++
  if (cond) { pass++; console.log('  ✓ ' + label) }
  else { fail++; console.error('  ✗ ' + label + (extra ? ' · ' + extra : '')) }
}
function section(t) { console.log('\n' + t) }
function read(rel, base) { try { return fs.readFileSync(path.join(base || ROOT, rel), 'utf8') } catch (e) { return '' } }
function exists(rel) { return fs.existsSync(path.join(ROOT, rel)) }
function json(rel) { try { return JSON.parse(read(rel)) } catch (e) { return null } }
// 只剔「整行 // 注释」与块注释，不动字符串里的 http:// —— 项目守卫铁律：
// 断言必须打在真实代码上，注释里出现同名字符串不能算数（否则恒真假绿/假红）。
function stripComments(src) {
  // 块注释必须起始于行首（可带缩进）。否则像云数据面路径 /.cloud/** 里的 /* 会被
  // 误判成注释开头，一路吃到后面的 */，把整段真实代码都删掉 —— 守卫会假红/假绿。
  // （接入云适配层时实测抓到：3 段误匹配吃掉 client() 初始化代码。）
  const s = String(src || '').replace(/^[\t ]*\/\*[\s\S]*?\*\/[^\n]*/gm, '')
  return s.replace(/^[\t ]*\/\/.*$/gm, '')
}
function code(rel, base) { return stripComments(read(rel, base)) }

function walk(dir, base, out) {
  if (!fs.existsSync(dir)) return out
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.git', 'data', '__pycache__'].indexOf(e.name) >= 0) continue
    const rel = base ? base + '/' + e.name : e.name
    if (e.isDirectory()) walk(path.join(dir, e.name), rel, out)
    else out.push(rel)
  }
  return out
}
const FILES = walk(ROOT, '', [])

/* ── 可复用的检测函数（E 节会拿违规样本自证它们能翻红）── */
const BANNED_DEPS = ['mongodb', 'mongoose', 'mysql2', 'pg', 'ioredis', 'redis', 'kafkajs', '@prisma/client']
function hasBannedDep(pkg) {
  const deps = Object.assign({}, (pkg && pkg.dependencies) || {}, (pkg && pkg.devDependencies) || {})
  return BANNED_DEPS.some(d => Object.prototype.hasOwnProperty.call(deps, d))
}
function hasLocalDbConnection(text) {
  return /(mongodb|mysql|postgres(?:ql)?|redis|amqp):\/\/(?:127\.0\.0\.1|localhost|mongo|db|redis|mysql|postgres)(?::|\/)/i.test(String(text || ''))
}
function hasMiniProgramMarker(list) {
  return list.some(f => /^(project\.config\.json|app\.json|app\.wxss|app\.acss|app\.ttss)$/.test(path.basename(f)))
}

/* ═══════════ A. 发布包结构 ═══════════ */
section('A. 发布包结构完整性')
const MANIFEST = json('workbuddy.json')
const PKG = json('package.json')
ok(!!MANIFEST, 'A1 workbuddy.json 存在且为合法 JSON')
ok(!!MANIFEST && ['schema', 'id', 'name', 'version', 'type', 'entry', 'api', 'runtime', 'sharing', 'security'].every(k => MANIFEST[k] !== undefined),
  'A2 workbuddy.json 十个必需字段齐全')
ok(!!PKG && PKG.main === 'index.js' && !!(PKG.scripts && PKG.scripts.start), 'A3 package.json 的 main / scripts.start 正确')
ok(exists('index.js'), 'A4 发布入口 index.js 存在')
ok(exists('public/index.html'), 'A5 前端静态入口 public/index.html 存在')
ok(FILES.some(f => /^public\/assets\/.*\.js$/.test(f)), 'A6 public/assets 含构建出的 JS（不是空包）')
for (const [i, rel] of ['index.js', 'actions/index.js', 'db.js', 'workbench.js', 'workbench-bootstrap.js'].entries()) {
  ok(exists('runtime/server/src/' + rel), 'A7.' + (i + 1) + ' runtime/server/src/' + rel + ' 已同步')
}
ok(exists('SYNC_META.json'), 'A8 已跑过 sync.js（SYNC_META.json 存在）')

/* ═══════════ B. 发布预检查规避（本改造最关键的三类风险）═══════════ */
section('B. 发布预检查规避')
ok(!hasMiniProgramMarker(FILES), 'B1 发布包内无 project.config.json / app.json 等小程序标记（否则被判成小程序、拿不到分享链接）',
  FILES.filter(f => /project\.config\.json|app\.(json|wxss|acss|ttss)$/.test(f)).join(','))
ok(FILES.filter(f => /(^|\/)docker-compose[^/]*\.ya?ml$/.test(f)).length === 0, 'B2 发布包内无 docker-compose（否则被判依赖外部容器）')
ok(!FILES.some(f => /(^|\/)\.env$/.test(f)), 'B3 发布包内无真实 .env（只保留 .env.example 占位模板）')
const envTexts = FILES.filter(f => /\.env/i.test(f) || /docker-compose/i.test(f)).map(f => read(f)).join('\n')
ok(!hasLocalDbConnection(envTexts), 'B4 所有 .env* / compose 文件里没有指向本机的数据库连接串')
ok(!hasBannedDep(PKG), 'B5 package.json 未声明 mongodb / mongoose / pg / redis 等被拒驱动')
ok(!exists('prisma/schema.prisma'), 'B6 无非 sqlite 的 prisma schema')
ok(!hasLocalDbConnection(read('.env.example')), 'B7 .env.example 里没有 localhost 连接串字面量（连注释也不能写）')
const ENTRY_CODE = code('index.js')
ok(ENTRY_CODE.indexOf('WORKBENCH_ROOT') >= 0 &&
   ENTRY_CODE.indexOf('WORKBENCH_ROOT') < ENTRY_CODE.indexOf("require('./runtime/server/src/index.js')"),
  'B8 环境变量注入发生在 require 业务模块之前（db.js 顶层读常量的铁律）')

/* ═══════════ C. 运行契约 ═══════════ */
section('C. 单端口 HTTP 服务与工作台接口')
const IDX = code('runtime/server/src/index.js')
const WB = code('runtime/server/src/workbench.js')
const BOOT = code('runtime/server/src/workbench-bootstrap.js')
const ENTRY = ENTRY_CODE
const PRELOAD = code('desktop/electron/preload.js', PROJECT)
ok(/app\.post\('\/api'/.test(IDX) && /webhook\/qq/.test(IDX) && /app\.get\('\/health'/.test(IDX),
  'C1 原有 POST /api、/webhook/qq、GET /health 三入口仍在')
ok(/const port = process\.env\.PORT \|\| 3000/.test(IDX) && /'0\.0\.0\.0'/.test(IDX),
  'C2 监听 PORT 且工作台模式绑定 0.0.0.0')
ok(/WORKBENCH_MODE/.test(IDX) && /WORKBENCH\.install\(app/.test(IDX), 'C3 index.js 以 WORKBENCH_MODE 条件挂载工作台')
ok(['/workbench/manifest.json', '/workbench/bootstrap.js', '/workbench/health', "app.use('/api'"].every(s => WB.indexOf(s) >= 0),
  'C4 workbench.js 提供 manifest / bootstrap / health / 共享策略中间件')
ok(BOOT.indexOf('__WB_ALLOWED_HOSTS__') >= 0 && /\.replace\(\/__WB_ALLOWED_HOSTS__\/g,\s*hosts\)/.test(WB),
  'C5 bootstrap 占位符由服务端全局替换（白名单可配置，且不漏进浏览器）')
// 垫片契约必须逐项对齐 preload.js，页面 TSX 才能零改动复用。
const EXPECTED = ['baseUrl', 'isElectron', 'proxy', 'ensureBackend', 'restartBackend', 'credentialGet', 'credentialSet',
  'credentialClear', 'readClipboard', 'openExternal', 'checkUrl', 'wxCheckUrl', 'wxOpenExternal', 'onWxNotice']
ok(EXPECTED.every(k => new RegExp('(^|\\n)\\s*' + k + '\\s*[:,]').test(PRELOAD)),
  'C6 期望清单与真实 preload.js 一致（清单没过期）')
ok(EXPECTED.every(k => new RegExp('(^|\\n)\\s*' + k + '\\s*:').test(BOOT)),
  'C7 Web 垫片 14 项契约与 preload.js 全对齐', EXPECTED.filter(k => !new RegExp('(^|\\n)\\s*' + k + '\\s*:').test(BOOT)).join(','))
ok(/credentialSet\(\)\s*\{\s*return Promise\.resolve\(NO_STORE\)/.test(BOOT) && !/localStorage\s*(\.|\[)/.test(BOOT),
  'C8 密码 fail-closed：无任何 localStorage 读写、不提供系统级加密存储')
ok(/BOTBUDDY_PERSIST_COLLS/.test(ENTRY) && /process\.env\.PORT/.test(IDX),
  'C9 发布入口设置全集合落盘，端口来自 PORT')
// 网页版公众号搜索：没有 Electron webview 时必须走服务端只读搜索，不能只剩「内嵌页不可用」
const WX_ACTION = code('runtime/server/src/actions/wxSearch.js')
const WX_LIB = code('runtime/server/src/wxSearch.js')
ok(WX_ACTION.indexOf("'linkparser/wxSearch'") >= 0 && WX_LIB.indexOf('searchSogouWechat') >= 0,
  'C10 网页版公众号搜文章的服务端动作已随包发布（isElectron=false 可用）')

/* ═══════════ D. 原项目零回归 ═══════════ */
section('D. 原功能 / 数据 / 启动链路兼容')
ok(/let WORKBENCH = null/.test(IDX) && /if \(String\(process\.env\.WORKBENCH_MODE \|\| ''\) === '1'\)/.test(IDX),
  'D1 桌面版不设 WORKBENCH_MODE 时工作台模块完全不加载')
ok(/const host = WORKBENCH \? '0\.0\.0\.0' : undefined/.test(IDX),
  'D2 桌面版 Express 默认 host 不变（只有工作台显式绑 0.0.0.0）')
const DB = code('runtime/server/src/db.js')
ok(/BOTBUDDY_PERSIST_COLLS \|\| 'users'/.test(DB) && /_shouldPersist/.test(DB),
  'D3 db.js 默认仍只落 users；全集合落盘是显式开关')
const ACT = code('runtime/server/src/actions/index.js')
ok(["'auth/login'", "'auth/register'", "'auth/logout'", 'auth/security_question'].every(s => ACT.indexOf(s) >= 0),
  'D4 原 PUBLIC 白名单未改（登录 / 注册 / 登出 / 找回密码契约保留）')
// sync 保真：工作台后端源码必须与项目根 server/src 逐字节一致。
let byteSame = true, diff = ''
for (const rel of ['index.js', 'db.js', 'workbench.js', 'workbench-bootstrap.js', 'workbuddyCloud.js', 'aiService.js', 'actions/index.js']) {
  const a = path.join(PROJECT, 'server', 'src', rel)
  const b = path.join(ROOT, 'runtime', 'server', 'src', rel)
  if (!fs.existsSync(a) || !fs.existsSync(b) || !fs.readFileSync(a).equals(fs.readFileSync(b))) { byteSame = false; diff = rel; break }
}
ok(byteSame, 'D5 工作台后端源码与 server/src 逐字节一致（无第二套实现）', diff)
ok(!!MANIFEST && MANIFEST.sharing.allowRegistration === true && MANIFEST.sharing.requireLogin === true,
  'D6 共享已开放自助注册、仍强制登录（主人明确确认后方可开启）')
ok(/!share\.allowRegistration/.test(WB) && /registerDeniedMessage/.test(WB),
  'D7 注册门控由 sharing.allowRegistration 驱动而非硬编码 403（改成 false 可一键回退）')

/* ═══════════ E. 变异自证（防恒真假绿）═══════════ */
section('E. 检测函数变异自证')
ok(hasBannedDep({ dependencies: { mongodb: '^6.8.0' } }) === true, 'E1 注入 mongodb 依赖 → 必须翻红')
ok(hasBannedDep({ dependencies: { express: '^4' } }) === false, 'E2 正常依赖 → 不误报')
ok(hasLocalDbConnection('MONGO_URI=mongodb://127.0.0.1:27017') === true, 'E3 注入本机连接串 → 必须翻红')
ok(hasLocalDbConnection('JWT_SECRET=REPLACE_ME') === false, 'E4 普通占位配置 → 不误报')
ok(hasMiniProgramMarker(['index.html', 'project.config.json']) === true, 'E5 注入小程序标记 → 必须翻红')
ok(hasMiniProgramMarker(['index.html', 'workbuddy.json']) === false, 'E6 正常文件列表 → 不误报')
// 固化真实缺陷：垫片里占位符出现两次时，非全局替换会把注释换掉、代码里的漏给浏览器。
const TWO_MARKS = '/* __WB_ALLOWED_HOSTS__ */ var A = __WB_ALLOWED_HOSTS__'
ok(TWO_MARKS.replace('__WB_ALLOWED_HOSTS__', '[]').indexOf('__WB_ALLOWED_HOSTS__') >= 0 &&
   TWO_MARKS.replace(/__WB_ALLOWED_HOSTS__/g, '[]').indexOf('__WB_ALLOWED_HOSTS__') < 0,
   'E7 占位符出现两处时「只替换第一处」必须翻红（冒烟第 6 项的回归守卫）')

/* ═══════════ G. 云服务接入（真实云，非本地降级）═══════════ */
section('G. 云服务接入')
const CC = json('cloud-config.json')
const CLOUD = code('runtime/server/src/workbuddyCloud.js')
const AIS = code('runtime/server/src/aiService.js')
ok(!!CC && !!(CC.endpoint && CC.publishableKey && CC.oauthRelayBaseUrl),
  'G1 cloud-config.json 含 publicConfig 三要素（断言不打印任何值）')
ok(!!PKG && !!(PKG.dependencies && PKG.dependencies['@tencent-ai/workbuddy-cloud-sdk']),
  'G2 发布包声明官方 SDK 依赖（非手写 fetch / 非 CloudBase 客户端）')
ok(/createWorkBuddyCloud\(\{[\s\S]*?endpoint: cfg\.endpoint[\s\S]*?oauthRelayBaseUrl: cfg\.oauthRelayBaseUrl[\s\S]*?publishableKey: cfg\.publishableKey/.test(CLOUD),
  'G3 唯一 client 用 publicConfig 的 endpoint / oauthRelayBaseUrl / publishableKey 初始化')
ok(!/workbuddy\.link|workbuddy\.host/.test(CLOUD),
  'G4 云适配层无硬编码端点字面量（端点只来自 cloud-config.json）')
ok(/WORKBENCH_MODE/.test(CLOUD) && /_wbCloud\.enabled\(\)/.test(AIS),
  'G5 云能力仅工作台模式启用，桌面版不加载 SDK（零回归底线）')
ok(/CLOUD_BASE/.test(CLOUD) && /c0\.chatOnce\(opts\)/.test(AIS) && /c0\.recordMetric\(rec\)/.test(AIS),
  'G6 现有 AI 调用链（ai/test、ai/chat、replyFor）与留痕链路已接云')
ok((CLOUD.match(/chat\.completions\.create\(/g) || []).length === 1 &&
   /messages\[0\]\.role !== 'system'/.test(CLOUD),
  'G7 每个云模型调用点都以 system 作为 messages[0]（SDK 不自动补）')
ok(exists('scripts/smoke-cloud.js') && exists('runtime/server/src/workbuddyCloud.js'),
  'G8 云冒烟脚本与云适配层已随包同步')

/* ═══════════ H. 出站 WebSocket 探针（只读诊断，决策云端能否承载机器人）═══════════ */
{
  section('H. 出站 WebSocket 探针')
  const PROBE = read('runtime/server/src/wsProbe.js')
  ok(exists('runtime/server/src/wsProbe.js') && PROBE.indexOf('module.exports') > 0,
    'H1 探针模块已随包同步（wsProbe.js）')
  ok(WB.indexOf("app.get('/workbench/ws-probe'") >= 0,
    'H2 探针以只读 GET /workbench/ws-probe 挂载，不改任何业务 handler')
  ok(/TIMEOUT_MS = 18000/.test(PROBE) && /holdMs.*12000/.test(PROBE),
    'H3 探针有严格总超时与保持时长上限（<= 20s，不拖垮单端口服务）')
  const PROBE_CODE = PROBE.split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
  // 排除单/双引号字符串后再查凭据引用：hint 文案里提到 AppSecret 是允许的说明文字。
  const PROBE_NOSTR = PROBE_CODE.replace(/'[^']*'|"[^"]*"|`[^`]*`/g, "''")
  ok(!/\bappSecret\b|\bapp_access_token\b|\.secret\b|process\.env\.[A-Z_]*(KEY|SECRET|TOKEN)/i.test(PROBE_NOSTR),
    'H4 探针代码不读取任何机器人凭据（剥离注释与文案后无 secret/token 引用）')
  ok(/op: 1, d: null/.test(PROBE) && !/op: 2/.test(PROBE),
    'H5 探针只发心跳 op1、不发 Identify op2（诊断不等于上线）')
  ok(/cloudGatewayFeasible/.test(PROBE) && /qqLongHold/.test(PROBE),
    'H6 判定基于真实 QQ 网关握手 + 长连接保持（非公共 echo 辅助参照）')
  ok(!!PKG && !!PKG.dependencies && !!PKG.dependencies.ws,
    'H7 ws 包作为全局 WebSocket 的跨 Node 版本兜底已列入依赖')
  // 线上探针已证实云端可承载长连接 ⇒ 网关 + 调度器默认开启（云端单实例，无重复推送风险）。
  ok(/process\.env\.GATEWAY_OFF = '0'/.test(ENTRY) && /process\.env\.SCHEDULER_OFF = '0'/.test(ENTRY),
    'H8 云端默认开启事件网关与定时调度器（单实例，自检可转绿）')
  // JWT 自包含引导：平台无环境变量注入 ⇒ 入口生成强随机值并持久化，重启 token 不失效。
  ok(/require\('crypto'\)/.test(ENTRY) && /randomBytes\(48\)/.test(ENTRY) &&
    /data', '\.jwt-secret'/.test(ENTRY) && /process\.env\.JWT_SECRET = secret/.test(ENTRY),
    'H9 JWT 密钥自包含：首次启动生成强随机值、持久化到 data/.jwt-secret、重启复用')
  // 数据持久化自检：判据含「全集合落盘」，不再只认 MongoDB（文案也随判据更新）。
  const SYS = read('runtime/server/src/actions/system.js')
  ok(/push\('db', '数据持久化'/.test(SYS) && /!memory \|\| persistAll/.test(SYS) &&
    /BOTBUDDY_PERSIST_COLLS/.test(SYS),
    'H10 数据库自检判据对齐真实需求（MongoDB 或全集合落盘），未写死 passed:true')

  // 托管工作台没有环境变量注入：回调地址必须按请求 Host 推导，并带 sharecode。
  const SET = code('runtime/server/src/actions/settings.js')
  ok(/function publicBaseOf\(req, payload\)/.test(SET) && /payload\.publicBase/.test(SET) &&
    /x-forwarded-proto/.test(SET) && /mybot\/callback_url', async \(\{ user, coll, req, payload \}\)/.test(SET),
    'H11 回调地址优先用浏览器真实 origin（沙箱 Host 会被代理改写）')
  ok(/sharecode=' \+ encodeURIComponent\(sc\)/.test(SET) && /parts\.push\('appId='/.test(SET),
    'H12 回调地址同时携带 appId 与 sharecode（少一个都会被平台/后端拦截）')
  ok(/key: 'webhook'[\s\S]{0,400}publicHttps && !!sc && source !== 'local'/.test(SET),
    'H13 部署自检的回调项按公网地址 + sharecode 判定，不再只看 PUBLIC_API_BASE')
  const BOOT = code('runtime/server/src/workbench-bootstrap.js')
  ok(/baseUrl: '\/api' \+ \(wbShareCode/.test(BOOT) && /get\('sharecode'\)/.test(BOOT),
    'H14 浏览器垫片把页面 sharecode 透传到 /api')
  const DASH = code('runtime/server/src/actions/dashboard.js')
  ok(/intentsText/.test(DASH) && /群\/单聊/.test(DASH),
    'H15 网关状态把 Intents 翻译成「群/单聊是否订阅」，避免在线却不回消息无从排查')
  // 4014 降级防护：高权限位连累单聊位被砍；降级后必须显式告警，不能再显示绿色「在线」骗人。
  const GW = code('runtime/server/src/qqGateway.js')
  ok(/PRIVILEGED_BITS\s*=/.test(GW) && /fullIntents & ~PRIVILEGED_BITS/.test(GW) &&
    /afterPrivileged/.test(GW) && /intentsDegraded/.test(GW) && /desiredIntents/.test(GW),
    'H15a 网关首连剔除需审批的高权限位保单聊，4014 分层降级且暴露降级状态')
  ok(/c2cOn/.test(SYS) && /\(1 << 25\)/.test(SYS) && /单聊\/群@已订阅/.test(SYS),
    'H15b 自检判据含单聊位：在线但未订阅单聊/群@ 判失败并给可操作提示')
  ok(/const degraded = connected && !c2cOn/.test(DASH) && /在线·未订阅单聊/.test(DASH),
    'H15c 仪表盘在单聊位缺失时改警告徽章，不再误报绿色在线')

  // 云端持久化：发布沙箱每次重建容器，data/ 不保留 ⇒ 账号 / 凭据必须存云表。
  const CDB = code('runtime/server/src/cloudDb.js')
  const DB = code('runtime/server/src/db.js')
  ok(!!CDB && /workbench_docs/.test(CDB) && /function enabled\(\)/.test(CDB),
    'H16 云端文档集合适配器已随包发布（workbench_docs）')
  ok(/collection\(name\)[\s\S]{0,160}BOTBUDDY_CLOUD_DB/.test(DB),
    'H17 db.collection() 按开关切换到云端，桌面版零回归')
  ok(/process\.env\.BOTBUDDY_CLOUD_DB/.test(ENTRY) && /getSystemValue\('jwt_secret'\)/.test(ENTRY),
    'H18 发布入口开启云端持久化，JWT 密钥跨容器保留（用户 token 不失效）')
  const API_METHODS = ['insertOne', 'insertMany', 'findOne', 'find(', 'countDocuments',
    'updateOne', 'findOneAndUpdate', 'deleteOne', 'deleteMany', 'updateMany']
  ok(API_METHODS.every(m => CDB.indexOf(m) >= 0),
    'H19 云端集合实现 MongoDB 同构 API（业务 action 零改动）')
}

/* ═══════════ F. 上传前发布检查（仅 WB_RELEASE_CHECK=1 时执行）═══════════
 * 日常开发态 data/ 里有调试数据属正常，不该让守卫恒红；但发布前必须过这一关。 */
if (process.env.WB_RELEASE_CHECK === '1') {
  section('F. 上传前发布检查')
  const dataFiles = walk(path.join(ROOT, 'data'), '', [])
  ok(dataFiles.filter(f => /\.json$/i.test(f)).length === 0,
    'F1 data/ 内无运行时 JSON（含演示账号与业务数据，绝不能随包上传）',
    '先跑 node scripts/sync.js --clean-data')
  ok(FILES.filter(f => /^public\//.test(f)).length >= 2, 'F2 public/ 前端产物已随包准备')
  ok(FILES.filter(f => /^runtime\/server\/src\//.test(f)).length >= 50, 'F3 runtime/ 后端源码已随包准备')
  ok(!!PKG && !hasBannedDep(PKG), 'F4 发布依赖清单干净')
  console.log('  ℹ 上传目录：' + ROOT)
  console.log('  ℹ 发布参数：directory=本目录, language=node, port=PORT(3000), startCmd="node index.js", installCmd="npm install --omit=dev", appName="BOTbuddy工作台"')
  console.log('  ℹ JWT 密钥已由入口自包含引导（H9）；平台仍不注入其它环境变量，公网共享前需按 README 收紧演示账号与开放注册策略')
}

console.log('\n' + (fail === 0 ? '✅' : '❌') + ' 工作台守卫：' + pass + '/' + total + (fail ? '，失败 ' + fail + ' 项' : ' 全通过'))
if (fail === 0 && process.env.WB_RELEASE_CHECK === '1') console.log('🚀 发布前检查通过，可以执行「上传共享」。')
process.exit(fail === 0 ? 0 : 1)
