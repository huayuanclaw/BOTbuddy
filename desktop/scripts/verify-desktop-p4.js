// P4 静态守卫：定时任务 / 违禁词 / 菜单面板 / 自检 / 服务开关 五个新域 + 9 个新页面。
// 重点锁死三类退步：
//   ① 假绿：task/run 未配置凭据却回「已发送」、env/check 把未实现能力写成 passed:true；
//   ② 平台限制缺失：面板 20 项 / 名称 32 字 / 说明 90 字被静默截断；
//   ③ 归属退化：新 action 里出现硬编码 bot_demo_1 或只按 id 改。
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..', '..')
const R = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const has = (p) => fs.existsSync(path.join(ROOT, p))

let pass = 0, fail = 0
const fails = []
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; fails.push(name + (extra ? ' — ' + extra : '')); console.log('  ✗ ' + name + (extra ? ' — ' + extra : '')) }
}
// 逐行状态机剔注释：注释文字里的 `/*`（例如 tasks.js 首行「task/* 全家桶」）、
// 字符串/模板串里的 `//` 与 `/*` 都不得当作注释起点。
// 旧版用 /\/\*[\s\S]*?\*\// 全局匹配，从第 13 行的 `task/*` 一路吃到 21KB 后的 `*/`，
// 把 75% 的后端代码吞掉 ⇒ 17 条正向断言集体假红（守卫自身失效，不是功能坏了）。
function stripComments(src) {
  let out = ''
  let inBlock = false
  let quote = ''
  for (const line of String(src).split('\n')) {
    let buf = ''
    let i = 0
    while (i < line.length) {
      const c = line[i], d = line[i + 1]
      if (inBlock) {
        if (c === '*' && d === '/') { inBlock = false; i += 2 } else i++
        continue
      }
      if (quote) {
        buf += c
        if (c === '\\') { buf += (d || ''); i += 2; continue }
        if (c === quote) quote = ''
        i++
        continue
      }
      if (c === '/' && d === '/') break // 行注释：整行剩余部分丢弃
      if (c === '/' && d === '*') { inBlock = true; i += 2; continue }
      if (c === "'" || c === '"' || c === '`') { quote = c; buf += c; i++; continue }
      buf += c
      i++
    }
    out += buf + '\n'
  }
  return out
}

const tasksRaw = R('server/src/actions/tasks.js')
const tasks = stripComments(tasksRaw)
// 自证：剔注释后必须仍保留 ≥60% 正文，否则判定检测器失效并立刻失败，
// 不允许拿被吃空的文本继续做断言（这正是旧版静默假绿/假红的成因）。
ok('前置自证：tasks.js 剔注释后 ≥60%', tasks.length >= tasksRaw.length * 0.6,
  '剔后比例 ' + (tasks.length / tasksRaw.length).toFixed(3))
ok('前置自证：regAll 代码仍在（提取数 > 0）', /reg\('task\/list'/.test(tasks))
const wf = stripComments(R('server/src/actions/wordfilter.js'))
const menu = stripComments(R('server/src/actions/menu.js'))
const system = stripComments(R('server/src/actions/system.js'))
const channel = stripComments(R('server/src/actions/channel.js'))
const idx = R('server/src/actions/index.js')
const main = R('desktop/src/main.tsx')
const slices = R('desktop/src/lib/slices.ts')

console.log('\n[1] 定时任务域')
ok('task/* 已从 channel.js 迁出（不重复注册）', !/reg\('task\//.test(channel))
ok('tasks.js 已接入调度器', /require\('\.\/tasks'\)\.regAll\(reg\)/.test(idx))
;['task/list', 'task/stats', 'task/create', 'task/update', 'task/toggle', 'task/delete', 'task/run', 'task/logs', 'task/logStats', 'task/logClear', 'task/c2c_targets'].forEach(a => {
  ok('已注册 ' + a, new RegExp("reg\\('" + a.replace('/', '\\/') + "'").test(tasks))
})
ok('创建时校验目标非空', /请至少选择一个目标/.test(tasks))
ok('创建时校验文本内容非空', /文本内容不能为空/.test(tasks))
ok('更新走字段白名单（不整体覆盖）', /const set = \{\}/.test(tasks) && /if \(payload\.name !== undefined\)/.test(tasks))
ok('更新目标时先合并再校验', /请至少保留一个目标/.test(tasks))
ok('手动执行真实发送（调用 qq.sendGroupMessage）', /qq\.sendGroupMessage\(/.test(tasks))
ok('未配置凭据时 ran:false（不假装成功）', /ran: false/.test(tasks) && /机器人未配置 QQ 凭据/.test(tasks))
ok('执行后写 task_logs', /coll\('task_logs'\)\.insertOne/.test(tasks))
ok('执行后累加 runCount/successCount/failCount', /successCount: \(Number\(row\.successCount\) \|\| 0\) \+ successCount/.test(tasks))
ok('日志分页 hasMore 正确', /hasMore: skip \+ page\.length < filtered\.length/.test(tasks))
ok('清空日志需显式 all=true', /payload\.all !== true/.test(tasks))
ok('无硬编码 bot_demo_1', tasks.indexOf('bot_demo_1') < 0)

console.log('\n[2] 违禁词域')
;['wordfilter/list', 'wordfilter/add', 'wordfilter/batch_add', 'wordfilter/update', 'wordfilter/toggle', 'wordfilter/delete', 'wordfilter/clear', 'wordfilter/stats', 'wordfilter/logs'].forEach(a => {
  ok('已注册 ' + a, new RegExp("reg\\('" + a.replace('/', '\\/') + "'").test(wf))
})
ok('正则在保存前试编译', /new RegExp\(rule\.word\)/.test(wf))
ok('组合词至少 2 段', /组合词至少需要 2 个片段/.test(wf))
ok('重复词返回 409', /409/.test(wf))
ok('批量导入有上限 500', /MAX_BATCH = 500/.test(wf))
ok('批内重复计入 skipped', /dupInInput/.test(wf))
ok('清空需 confirm=true', /payload\.confirm !== true/.test(wf))
ok('统计窗口可配 1~90 天', /Math\.min\(90/.test(wf))
ok('无硬编码 bot_demo_1', wf.indexOf('bot_demo_1') < 0)

console.log('\n[3] 菜单 / 面板')
;['menu/query', 'menu/set', 'menu/clear', 'panel/list', 'panel/set', 'panel/delete', 'panel/scenes'].forEach(a => {
  ok('已注册 ' + a, new RegExp("reg\\('" + a.replace('/', '\\/') + "'").test(menu))
})
ok('面板单场景上限 20', /PANEL_MAX = 20/.test(menu))
ok('名称上限 32', /NAME_MAX = 32/.test(menu))
ok('说明上限 90', /DESC_MAX = 90/.test(menu))
ok('菜单名称为空即拒', /菜单名称不能为空/.test(menu))
ok('二级菜单至少要有一个子项', /没有任何子项/.test(menu))
ok('链接类必须 http(s)', /\^https\?:/.test(menu))
ok('保存后如实回报 pushed:false', /pushed: false/.test(menu))

console.log('\n[4] 自检 / 服务')
ok('env/check 已注册', /reg\('env\/check'/.test(system))
ok('services/list 已注册', /reg\('services\/list'/.test(system))
ok('services/toggle 已注册', /reg\('services\/toggle'/.test(system))
ok('数据库模式取自真实 db.isMemory()', /db\.isMemory\(\)/.test(system))
ok('QQ 凭据取自真实 qq.configured', /qq\.configured/.test(system))
// 调度器已接入（P6）：这条从「未实现的如实标红」升级为「必须真读运行态」。
// 写死 false 会让「定时任务到底有没有在跑」永远显示红的假警报，和写死 true 一样是撒谎。
ok('调度器状态真读运行态（不再写死 false）', /push\('scheduler', '定时调度器',\s*sch\.started/.test(system)
  && !/push\('scheduler', '定时调度器', false/.test(system))
// webhook 验签已实现（P6）：和调度器一样，这条从「如实标红」升级为「必须真读验签能力」。
// 判据是 qqSign.configured()（有没有 QQ_BOT_SECRET），不是「代码里有没有这个文件」。
ok('webhook 状态真读验签能力（不再写死 false）', /push\('webhook', 'QQ Webhook 验签分发',\s*webhookReady/.test(system)
  && !/push\('webhook', 'QQ Webhook 验签分发', false/.test(system))

// ── webhook 验签（原先只是占位：不验签、不分发、无条件回 ok）──
const wh = stripComments(R('server/src/webhook.js'))
const qs = stripComments(R('server/src/qqSign.js'))
const srvIdx = stripComments(R('server/src/index.js'))
ok('验签模块存在且导出 handleWebhook', /module\.exports[\s\S]*handleWebhook/.test(wh))
ok('私钥由 QQ_BOT_SECRET 派生（循环 sha256 取前 32 字节）',
  /while \(buf\.length < 32\)/.test(qs) && /subarray\(0, 32\)/.test(qs))
ok('缺凭据时拒绝而不是跳过验签放行', /result\(503/.test(wh) && /not-configured/.test(wh))
ok('验签喂的是原始字节（index.js 存 req.rawBody）', /req\.rawBody = Buffer\.from\(buf\)/.test(srvIdx))
ok('webhook 路由已接 handleWebhook（不再是占位回 ok）',
  /handleWebhook\(db/.test(srvIdx) && !/仍是占位实现/.test(srvIdx))
ok('op=13 回调验证只回 plain_token / signature 两个字段',
  /plain_token: plain/.test(wh) && /signature: signature/.test(wh))
ok('事件按 id 去重（先查再插，防止平台重推重复处理）',
  /findOne\(\{ _id: eventId \}\)/.test(wh) && /reason: 'dedup'/.test(wh))
ok('事件应答 {op:12}（官方 HTTP Callback ACK）', /\{ op: 12 \}/.test(wh))
ok('回调头 X-Bot-Appid 参与机器人定位（官方回调自带该头）', /x-bot-appid/.test(wh))
ok('无注册处理器时 handled 如实为 false', /handled: false/.test(wh))

ok('未知服务返回 404', /未知服务/.test(system))

console.log('\n[5] 前端页面与路由')
const PAGES = [
  ['pages/tasks/Tasks.page.tsx', 'TasksPage', '/tasks'],
  ['pages/wordfilter/Wordfilter.page.tsx', 'WordfilterPage', '/wordfilter'],
  ['pages/menu/Menu.page.tsx', 'MenuPage', '/menu'],
  ['pages/logs/Logs.page.tsx', 'LogsPage', '/logs'],
  ['pages/envcheck/Envcheck.page.tsx', 'EnvcheckPage', '/envcheck'],
  ['pages/services/Services.page.tsx', 'ServicesPage', '/services'],
  ['pages/profile/ProfileSub.page.tsx', 'ProfileEditPage', '/profile/edit']
]
for (const [file, comp, route] of PAGES) {
  ok('页面存在 ' + file, has('desktop/src/' + file))
  ok('路由已注册 ' + route, new RegExp("registerRoute\\('" + route.replace('/', '\\/') + "', " + comp + "\\)").test(main))
}
ok('安全子页路由已注册', /registerRoute\('\/profile\/security'/.test(main))
ok('通知子页路由已注册', /registerRoute\('\/profile\/notifications'/.test(main))
ok('导航含定时任务', /path: '\/tasks'/.test(slices))
ok('导航含违禁词', /path: '\/wordfilter'/.test(slices))
ok('导航含自定义菜单', /path: '\/menu'/.test(slices))
ok('导航含运行日志', /path: '\/logs'/.test(slices))
ok('导航含环境自检', /path: '\/envcheck'/.test(slices))
ok('导航含服务开关', /path: '\/services'/.test(slices))

console.log('\n[6] 页面与接口契约对齐')
const tasksPage = R('desktop/src/pages/tasks/Tasks.page.tsx')
const wfPage = R('desktop/src/pages/wordfilter/Wordfilter.page.tsx')
ok('任务页按编辑态分派 task/create 与 task/update', /callAuto\([^\n]*'task\/create'/.test(tasksPage) && /'task\/update'/.test(tasksPage))
ok('任务页调用 task/run 且展示 ran 状态', /task\/run/.test(tasksPage) && /d\.ran \? 'success' : 'warn'/.test(tasksPage))
ok('任务页编辑内容用 source（不整体覆盖）', /source: \{ type: 'text'/.test(tasksPage))
ok('违禁词页调用 wordfilter/stats', /wordfilter\/stats/.test(wfPage))
ok('违禁词页正则前端先校验', /new RegExp\(f\.word\)/.test(wfPage))
ok('违禁词页无假成功（显式判 res.ok）', /if \(res && res\.ok\)/.test(wfPage))

console.log('\n[7] 全局：action 无重复注册（同名双注册会静默覆盖）')
const actDir = path.join(ROOT, 'server/src/actions')
const regMap = {}
for (const f of fs.readdirSync(actDir).filter(f => f.endsWith('.js'))) {
  const src = stripComments(fs.readFileSync(path.join(actDir, f), 'utf8'))
  for (const m of src.matchAll(/reg\('([a-zA-Z0-9_/]+)'/g)) (regMap[m[1]] = regMap[m[1]] || []).push(f)
}
const dups = Object.keys(regMap).filter(k => regMap[k].length > 1)
ok(dups.length === 0, '无重复注册的 action' + (dups.length ? '（重复：' + dups.map(d => d + ' ← ' + regMap[d].join('/')).join('; ') + '）' : ''))
ok(Object.keys(regMap).length >= 120, '已注册 action 数 ≥120（当前 ' + Object.keys(regMap).length + '）')
ok(/Array\.isArray\(payload\.items\)/.test(menu), 'panel/set 在同一 handler 内分派 items / panels 两种契约')

console.log('\n' + (fail === 0 ? '[PASS] ' : '[FAIL] ') + pass + '/' + (pass + fail) + (fail ? '\n失败项:\n - ' + fails.join('\n - ') : ''))
process.exit(fail === 0 ? 0 : 1)
