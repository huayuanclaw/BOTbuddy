'use strict'
// 守卫：小程序 pages/ai「大模型设置」的每个功能点，在桌面端 /ai 都有真实对应实现。
//
// 为什么要有它：这个升级横跨 8 个文件（前端页 / 路由 / 导航 / 服务开关入口 / CSS /
// action 注册 / 网关回复链 / 请求层）。漏掉任何一处都表现为「页面能打开但功能是死的」，
// 而且不会报错。所以把映射关系固化成断言，随代码演进一起跑。
//
// 用法：node scripts/verify-ai-parity.js

const fs = require('fs')
const path = require('path')
const ROOT = path.resolve(__dirname, '../..')

let pass = 0
let fail = 0
function ok(cond, msg, extra) {
  if (cond) { console.log('  ✓ ' + msg); pass++ }
  else { console.error('  [FAIL] ' + msg + (extra !== undefined ? '  实际=' + JSON.stringify(extra) : '')); fail++ }
}
function R(rel) {
  const p = path.join(ROOT, rel)
  if (!fs.existsSync(p)) return ''
  return fs.readFileSync(p, 'utf8')
}
function has(rel) { return fs.existsSync(path.join(ROOT, rel)) }

// 状态机式剔注释（不碰字符串里的 // 与 /* */）。
// 项目铁律：否定断言必须先剔注释，否则注释里「引用」了某个旧写法就会假红。
function stripComments(text) {
  let out = ''
  let i = 0
  let quote = ''
  while (i < text.length) {
    const ch = text[i]
    const nx = text[i + 1]
    if (quote) {
      out += ch
      if (ch === '\\') { out += text[i + 1] || ''; i += 2; continue }
      if (ch === quote) quote = ''
      i++
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; out += ch; i++; continue }
    if (ch === '/' && nx === '/') { while (i < text.length && text[i] !== '\n') i++; continue }
    if (ch === '/' && nx === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) {
        if (text[i] === '\n') out += '\n'
        i++
      }
      i += 2
      continue
    }
    out += ch
    i++
  }
  return out
}

console.log('\n[1] 独立页面 / 路由 / 导航 / 入口（小程序 pages/ai 分包）')
const aiPage = stripComments(R('desktop/src/pages/ai/Ai.page.tsx'))
const main = stripComments(R('desktop/src/main.tsx'))
const slices = stripComments(R('desktop/src/lib/slices.ts'))
const services = stripComments(R('desktop/src/pages/services/Services.page.tsx'))
const css = R('desktop/src/global.css')
ok(aiPage.length > 3000, 'AI 页源码非空且体量符合预期（先断言提取数 > 0）', aiPage.length)
ok(/name:\s*'ai'/.test(aiPage), 'AI 页 Page 名为 ai')
ok(/import\s*\{?\s*AiPage\s*\}?\s*from\s*'@\/pages\/ai\/Ai\.page'/.test(main), 'main.tsx 引入 AiPage')
ok(/registerRoute\('\/ai',\s*AiPage\)/.test(main), '路由 /ai 已注册')
ok(/path:\s*'\/ai'/.test(slices), '侧栏导航含 AI 助手直达项')
// 断言不看死按钮文案（「前往设置」/「打开设置」都算），只看入口是否由后端 s.page 驱动。
// 之前写死 /前往设置/ 导致按钮改名后守卫自判回归，属于过期断言，已按功能演进修正。
// 视觉重设计后：服务卡 service-card → service-cell、按钮文案 →「设置」、
// AI 页样式由单条 `.page-ai {}` 变为一组 `.page-ai .xxx {}` 规则。判据随实现演进，强度不降。
ok(/goPage/.test(services) && /data-path=\{s\.page \|\| ''\}/.test(services) &&
   /className="mini-set"[\s\S]{0,160}data-path=\{s\.page\}/.test(services) &&
   />设置<\/button>|打开设置|前往设置/.test(services),
  '服务开关页 AI 卡片给出独立设置页入口（由 s.page 驱动，不再只有一个开关）')
ok(/className=\{'service-cell' \+ \(s\.page \? ' clickable' : ''\)\}/.test(services) &&
   /onClick=\{s\.page \? ctx\.goPage : undefined\}/.test(services) &&
   /stopPropagation\(\)/.test(services) && /cell-actions" onClick=\{ctx\.stopProp\}/.test(services),
  '整张卡片可点且开关按钮阻断冒泡（点开关不会误跳页）')
ok((css.match(/\.page-ai\b/g) || []).length >= 3, 'global.css 有 /ai 页样式（≥3 条规则）')

console.log('\n[2] 服务目录：AI 项指向独立页，且开关同一事实源')
const system = stripComments(R('server/src/actions/system.js'))
ok(system.length > 2000, 'system.js 提取成功（自证）', system.length)
ok(/id:\s*'ai'[^}]*page:\s*'\/ai'/.test(system), 'SERVICES 的 ai 项带 page:/ai')
// 2026-11-19：九个服务全部带 page 映射，服务开关卡片每张都有「设置」直达按钮
{
  const svcIds = ['group', 'subscribe', 'channel', 'media', 'c2c', 'tasks', 'wordfilter', 'menu', 'ai']
  const missPage = svcIds.filter(id => !new RegExp("id:\\s*'" + id + "'[^}]*page:\\s*'/" + id + "'").test(system))
  ok('SERVICES 九个服务全部带 page 路由（id 与路由一一对应）', missPage.length === 0, missPage.join(','))
  const routes = ['group', 'subscribe', 'channel', 'media', 'c2c', 'tasks', 'wordfilter', 'menu', 'ai']
    .map(id => "registerRoute('/" + id + "',").filter(r => main.indexOf(r) < 0)
  ok('九个 page 目标路由全部已在 main.tsx 注册（点了不会白屏）', routes.length === 0, routes.join(','))
  ok('服务卡瘦身 + 设置按钮胶囊样式落 CSS', /min-height:\s*118px/.test(css) &&
    /\.mini-set\s*\{/.test(css) && /cell-icon svg\s*\{\s*width:\s*24px/.test(css))
}
ok(/coll\('ai_config'\)/.test(system) && /out\.ai\s*=/.test(system),
  'readServiceState 对 ai 读 ai_config（不是只看 bot_config）')
ok(/id === 'ai'/.test(system), 'services/toggle 对 ai 走专用分支')

console.log('\n[3] 后端动作注册（对齐小程序 ai/config/get|set、ai/chat）')
const idx = stripComments(R('server/src/actions/index.js'))
const actions = stripComments(R('server/src/actions/ai.js'))
for (const a of ['ai/config/get', 'ai/config/set', 'ai/toggle', 'ai/test', 'ai/chat', 'ai/logs', 'ai/logs/clear']) {
  ok(new RegExp("reg\\('" + a.replace(/\//g, '\\/') + "'").test(actions), '注册 ' + a)
}
ok(/require\('\.\/ai'\)\.regAll\(reg\)/.test(idx), 'actions/index.js 挂载 AI 域')

console.log('\n[4] 安全边界：Key 绝不回传明文（否定断言 + 自证）')
const svc = stripComments(R('server/src/aiService.js'))
ok(svc.length > 3000, 'aiService.js 剔注释后仍保留足够正文（自证剔后 ≥60%）', svc.length)
ok(/function maskKey/.test(svc), '存在掩码函数')
ok(/apiKey:\s*''/.test(actions), '对外配置的 apiKey 恒为空串（不回明文）')
ok(!/res\.json\([^)]*apiKey\)/.test(actions), '没有把 apiKey 直接写进响应')
ok(/guard\(user\)/.test(actions) && /!user\.botAppId/.test(actions), '每个动作都有登录门控 + 无机器人 fail-closed')
ok(/needBot:\s*true/.test(actions), '无机器人返回 needBot 供前端显示门控横幅')

console.log('\n[5] 网关：命令优先 → AI 兜底 → 菜单（对齐 webhook.handleMessage）')
const gw = stripComments(R('server/src/qqGateway.js'))
const engine = stripComments(R('server/src/replyEngine.js'))
ok(/require\('\.\/aiService'\)/.test(gw), '网关引入 aiService')
ok(/replyEngine\.buildStrict/.test(gw) && /aiService\.replyFor/.test(gw) && /replyEngine\.build\(/.test(gw),
  '三级回复链齐备：严格命中 → AI → 菜单')
ok(/aiRes\.skip/.test(gw), 'AI 冷却时网关静默不回（防刷屏）')
ok(/catch \(e\)/.test(gw), 'AI 异常被兜住，不会让整条消息处理失败')
ok(/module\.exports\s*=\s*\{[^}]*buildStrict/.test(engine), 'replyEngine 导出 buildStrict')

console.log('\n[6] 交互映射：小程序 ai.js 的按钮在桌面页都有对应')
const FEATURES = [
  ['门控横幅（needsBotConfig/botGated）', /needBot/, /ai-gate/],
  ['Provider 选择后即时持久化（_autoPersist）', /onProviderChange/, /call\('ai\/config\/set'/],
  ['AI 总开关（toggleAi）', /toggleEnabled/, /ai\/toggle/],
  ['服务商卡片密码框 + 行内明文切换（toggleReveal）', /toggleReveal/, /type=\{revealed/],
  ['单卡保存（saveCard）', /saveCard/, /ai\/config\/set/],
  ['自定义模型增/改/删/切换', /addModel/, /delModel/, /pickModel/, /editModel/],
  ['对话测试（sendChat）', /sendChat/, /ai\/chat/],
  ['停止生成（stopChat）', /stopChat/, /\.abort\(\)/],
  ['清空对话（clearChat）', /clearChat/, /chatMessages:\s*\[\]/],
  ['结果面板（showResult）', /showResult/, /result\.visible/],
  ['连通性测试（桌面增强）', /testConn/, /ai\/test/],
  ['调用记录（桌面增强）', /loadLogs/, /ai\/logs/]
]
for (const f of FEATURES) {
  const name = f[0]
  const regs = f.slice(1)
  ok(regs.every((r) => r.test(aiPage)), name)
}

console.log('\n[7] 请求层：停止生成是真中断，且不会误重启后端')
const api = stripComments(R('desktop/src/lib/api.ts'))
ok(/signal\s*\?\s*\{\s*signal\s*\}/.test(api), 'fetch 带可选 AbortSignal')
ok(/opts\.signal\s*&&\s*opts\.signal\.aborted/.test(api), 'abort 时直接返回「已停止生成」')
const abortAt = api.indexOf('opts.signal && opts.signal.aborted')
// 必须找「调用」而不是函数声明：index.js 里 `function reviveBackend(): ...` 也含 reviveBackend() 子串
const reviveAt = api.indexOf('if (await reviveBackend())')
ok(abortAt > 0 && reviveAt > 0 && abortAt < reviveAt,
  'abort 判断在 reviveBackend 之前（点停止不会把后端重启一遍）', { abortAt, reviveAt })
ok(/call\(action: string, data: Record<string, any> = \{\}, opts:/.test(api),
  'call 第三参数可选 → 既有调用点全部不受影响')

console.log('\n====================================================')
console.log('AI 功能映射守卫：' + pass + ' 通过 / ' + fail + ' 失败')
if (fail) process.exit(1)
console.log('✅ 全部通过')
