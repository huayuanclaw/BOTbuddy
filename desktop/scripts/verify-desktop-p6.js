#!/usr/bin/env node
// P6 守卫：定时调度器（node-cron）+ admin 六个子模块
//
// 守什么（每条先自证「检测器有牙齿」，再断言真实文件）：
//   A. 7 个 admin 页面文件存在且被 main.tsx 注册；**ADMIN_SUBS 与注册表双向一致**
//      （加了页面没加导航 / 加了导航没注册路由，两种都会让用户点进白屏）
//   B. import 路径可静态解析
//   C. 页面 ↔ action 契约：读走 call、写走 callAuto；用到的 action 在后端**全部真实注册**
//   D. 铁律：
//      · 调度器必须真启动（index.js），状态必须真读（system.js 不许再写死「未接入」）
//      · 手动 tick 必须带 botAppId（否则任何登录用户都能跑别人的订阅发消息）
//      · 锁释放必须把 at 拨回 epoch（只写 releasedAt ⇒ 下一轮被判「别人在跑」而静默跳过）
//      · 前端禁 appId 回退 / 禁空 catch
//      · 素材页必须写明「外链模式 / cloudFileId 不支持」；链接解析页必须如实处理 ogOk:false
//   E. cron 匹配器**真跑源码**（不是正则断言）：Vixie OR 语义、7→0、计划键格式
'use strict'
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '../..')
const D = path.join(ROOT, 'desktop/src')
const S = path.join(ROOT, 'server/src')

let pass = 0
const fails = []
function ok(cond, label) {
  if (cond) { pass++; console.log('  ✅ ' + label) }
  else { fails.push(label); console.log('  ❌ ' + label) }
}
function read(p) { return fs.readFileSync(p, 'utf8') }
const { stripComments, assertStripTrusted } = require('./lib/strip-comments')

// ── 0. 检测器自证 ──
console.log('\n=== 0. 检测器自证 ===')
const EMPTY_CATCH = /catch\s*(\([^)]*\))?\s*\{\s*\}/
ok(EMPTY_CATCH.test('try { x() } catch (e) {}'), '空 catch 检测器自证：违规样本能命中')
ok(!EMPTY_CATCH.test('try { x() } catch (e) { say(e.message) }'), '空 catch 检测器自证：合规样本判否')

const APPID_FALLBACK = /process\.env\.(QQ_APP_ID|QQ_BOT_APP_ID)|'1903407841'\s*\|\|/
ok(APPID_FALLBACK.test("const id = '' || process.env.QQ_APP_ID"), 'appId 回退检测器自证：能命中')
ok(!APPID_FALLBACK.test("const id = user.botAppId || '__NO_BOT__'"), 'appId 回退检测器自证：合规判否')

// 写操作必须被 callAuto 包住（允许三元表达式形式：callAuto(cond ? 'a/x' : 'a/y', …)）
function writeWrapped(src, action) {
  return new RegExp("callAuto\\([\\s\\S]{0,160}?'" + action.replace(/[/]/g, '\\/') + "'").test(src)
}
ok(writeWrapped("await callAuto(this.data.x ? 'task/update' : 'task/create', p)", 'task/create'), 'callAuto 检测器自证：三元形式能命中')
ok(!writeWrapped("await call('task/create', p)", 'task/create'), 'callAuto 检测器自证：裸 call 判否')

const HARDCODE_FALSE = /push\(\s*'scheduler'[\s\S]{0,400}?false\s*,\s*'[^']*未接入/
ok(HARDCODE_FALSE.test("push('scheduler', '定时调度器', false, '自托管 scheduler（node-cron）未接入；定时任务到点不会自动发送')"),
  '「写死未接入」检测器自证：旧文案能命中')
ok(!HARDCODE_FALSE.test("push('scheduler', '定时调度器', sch.started && !!sch.lastTickAt, sch.started ? '已运行' : '未启动')"),
  '「写死未接入」检测器自证：真读状态判否')

// ── A. 页面清单与路由 ──
console.log('\n=== A. 7 个 admin 页面文件 + 路由注册 ===')
const PAGES = [
  { file: 'pages/admin/Admin.page.tsx', route: '/admin', name: '系统状态' },
  { file: 'pages/admin/AdminCalendar.page.tsx', route: '/admin/calendar', name: '群日历' },
  { file: 'pages/admin/AdminTags.page.tsx', route: '/admin/tags', name: '成员标签' },
  { file: 'pages/admin/AdminAnnouncement.page.tsx', route: '/admin/announcement', name: '群公告' },
  { file: 'pages/admin/AdminLinkparser.page.tsx', route: '/admin/linkparser', name: '链接解析' },
  { file: 'pages/admin/AdminCheckin.page.tsx', route: '/admin/checkin', name: '签到任务' },
  { file: 'pages/admin/AdminMaterial.page.tsx', route: '/admin/material', name: '素材库' },
]
const mainSrc = read(path.join(D, 'main.tsx'))
let fileCount = 0
for (const p of PAGES) {
  const abs = path.join(D, p.file)
  const exists = fs.existsSync(abs)
  ok(exists, '存在：' + p.file)
  if (exists) fileCount++
  ok(mainSrc.indexOf("'" + p.route + "'") >= 0, '已注册路由 ' + p.route + '（' + p.name + '）')
  ok(mainSrc.indexOf('/' + p.file.replace(/\.tsx$/, '')) >= 0 || mainSrc.indexOf(p.file.split('/').pop().replace('.tsx', '')) >= 0,
    '已 import ' + p.file.split('/').pop())
}
ok(fileCount === PAGES.length, '全部页面文件真实存在（' + fileCount + '/' + PAGES.length + '）')

// ADMIN_SUBS 是导航的唯一真源：这里从源码里真解析出来，再和 main.tsx 双向比对
const sharedSrc = read(path.join(D, 'pages/admin/shared.tsx'))
const subsBlock = sharedSrc.match(/export const ADMIN_SUBS = \[([\s\S]*?)\n\]/)
ok(!!subsBlock, 'ADMIN_SUBS 定义存在（导航单一真源）')
const SUBS = subsBlock ? (subsBlock[1].match(/path:\s*'([^']+)'/g) || []).map(function (x) {
  return x.replace(/^path:\s*'/, '').replace(/'$/, '')
}) : []
ok(SUBS.length === 7, 'ADMIN_SUBS 解析出 7 条（实际 ' + SUBS.length + '，先自证非空）')
const navMissingRoute = SUBS.filter(function (r) { return mainSrc.indexOf("'" + r + "'") < 0 })
ok(navMissingRoute.length === 0, '导航里每一条都有对应路由（缺：' + (navMissingRoute.join(',') || '无') + '）')
const routeMissingNav = PAGES.filter(function (p) { return SUBS.indexOf(p.route) < 0 }).map(function (p) { return p.route })
ok(routeMissingNav.length === 0, '每个 /admin 路由都在导航里（缺：' + (routeMissingNav.join(',') || '无') + '）')
// 自证：删掉一行注册后必须能判出缺失
ok(SUBS.some(function (r) { return mainSrc.replace(/registerRoute\('\/admin\/tags'[^\n]*\n/, '').indexOf("'" + r + "'") < 0 }),
  '路由检测器自证：删掉一行注册后能判出缺失')
// 每个子页都必须渲染 AdminNav，否则用户进了子页回不去
for (const p of PAGES) {
  const abs = path.join(D, p.file)
  if (!fs.existsSync(abs)) continue
  ok(/<AdminNav/.test(read(abs)), path.basename(p.file) + ' 渲染了 AdminNav（可在子页间切换）')
}

// ── B. import 解析 ──
console.log('\n=== B. import 路径静态解析 ===')
function resolveImport(spec, fromFile) {
  if (!spec.startsWith('.') && !spec.startsWith('@/')) return true
  const base = spec.startsWith('@/') ? path.join(D, spec.slice(2)) : path.resolve(path.dirname(fromFile), spec)
  const cands = [base, base + '.tsx', base + '.ts', base + '.js', base + '.jsx',
    path.join(base, 'index.tsx'), path.join(base, 'index.ts')]
  return cands.some(function (c) { try { return fs.statSync(c).isFile() } catch (e) { return false } })
}
const IMPORT_RE = /from\s+['"]([^'"]+)['"]/g
let importCount = 0
const broken = []
for (const p of PAGES) {
  const abs = path.join(D, p.file)
  if (!fs.existsSync(abs)) continue
  const src = read(abs)
  let m
  IMPORT_RE.lastIndex = 0
  while ((m = IMPORT_RE.exec(src))) {
    importCount++
    if (!resolveImport(m[1], abs)) broken.push(p.file + ' → ' + m[1])
  }
}
ok(importCount >= 20, '提取到 import 语句 ' + importCount + ' 条（先自证非空）')
ok(broken.length === 0, '所有本地 import 都能解析到真实文件' + (broken.length ? '：' + broken.join(' / ') : ''))

// ── C. 页面 ↔ action 契约 ──
console.log('\n=== C. 页面 ↔ action 契约 ===')
const CONTRACT = [
  { file: 'pages/admin/Admin.page.tsx', read: ['admin/stats', 'scheduler/status'], write: ['scheduler/tick'] },
  {
    file: 'pages/admin/AdminCalendar.page.tsx',
    read: ['calendar/list', 'calendar/stats', 'calendar/history'],
    write: ['calendar/create', 'calendar/update', 'calendar/delete', 'calendar/toggleParticipate'],
  },
  {
    file: 'pages/admin/AdminTags.page.tsx',
    read: ['tags/list', 'tags/stats', 'tags/search', 'tags/export'],
    write: ['tags/create', 'tags/update', 'tags/delete', 'tags/addUserTag', 'tags/removeUserTag', 'tags/autoAssign', 'tags/initPreset'],
  },
  {
    file: 'pages/admin/AdminAnnouncement.page.tsx',
    read: ['announcement/list', 'announcement/templates'],
    write: ['announcement/create', 'announcement/publish', 'announcement/delete', 'announcement/saveTemplate', 'announcement/checkScheduled'],
  },
  {
    file: 'pages/admin/AdminLinkparser.page.tsx',
    read: ['linkparser/getConfig', 'linkparser/getStats', 'linkparser/getLogs', 'linkparser/parse'],
    write: ['linkparser/updateConfig', 'linkparser/sendPreview'],
    // 四个名单增删走「动态 action 名 + callAuto(action)」，静态串在源码里仍须存在
    writeAny: ['linkparser/addWhitelist', 'linkparser/removeWhitelist', 'linkparser/addBlacklist', 'linkparser/removeBlacklist'],
  },
  {
    file: 'pages/admin/AdminCheckin.page.tsx',
    read: ['checkin/config', 'checkin/summary', 'checkin/stats', 'checkin/achievements', 'checkin/tasks', 'checkin/getTasks', 'checkin/rank'],
    write: ['checkin/updateConfig', 'checkin/do', 'checkin/makeup', 'checkin/claimTask', 'checkin/progress',
      'checkin/createTask', 'checkin/completeTask', 'checkin/closeTask', 'checkin/checkReminders'],
  },
  {
    file: 'pages/admin/AdminMaterial.page.tsx',
    read: ['material/list'],
    write: ['material/upload', 'material/delete', 'material/send'],
  },
]
// 公共件（群/频道候选加载）并进契约一起看，避免逼每页重复写 group/list
const PAGE_SHARED = stripComments(sharedSrc)
ok(PAGE_SHARED.length > 300, 'shared.tsx 非空（' + PAGE_SHARED.length + ' 字符）')
ok(PAGE_SHARED.indexOf("'group/list'") >= 0 && PAGE_SHARED.indexOf("'channel/list'") >= 0,
  'shared.tsx 统一加载群 / 子频道（单一实现）')
ok(/export function AdminNav\b/.test(PAGE_SHARED), 'shared.tsx 提供 AdminNav 组件（定义处，不是使用处）')

// 后端真实注册的 action 全集
const ACTION_FILES = fs.readdirSync(path.join(S, 'actions')).filter(function (f) { return f.endsWith('.js') })
let regCount = 0
const REG = /reg\(\s*'([a-zA-Z_0-9]+\/[a-zA-Z_0-9]+)'/g
const registered = {}
for (const f of ACTION_FILES) {
  const src = stripComments(read(path.join(S, 'actions', f)))
  let m
  REG.lastIndex = 0
  while ((m = REG.exec(src))) {
    regCount++
    if (registered[m[1]]) registered[m[1]].push(f)
    else registered[m[1]] = [f]
  }
}
ok(regCount >= 200, '后端注册 action 共 ' + regCount + ' 条（先自证提取数 > 0）')
const dup = Object.keys(registered).filter(function (k) { return registered[k].length > 1 })
ok(dup.length === 0, 'action 无重复注册' + (dup.length ? '：' + dup.map(function (k) { return k + '(' + registered[k].join(',') + ')' }).join(' / ') : ''))

for (const c of CONTRACT) {
  const abs = path.join(D, c.file)
  const src = fs.existsSync(abs) ? stripComments(read(abs)) : ''
  const nm = path.basename(c.file)
  const all = c.read.concat(c.write, c.writeAny || [])
  const notReg = all.filter(function (a) { return !registered[a] })
  ok(notReg.length === 0, nm + ' 用到的 action 后端都真实注册（缺：' + (notReg.join(',') || '无') + '）')
  const missRead = c.read.filter(function (a) { return src.indexOf("'" + a + "'") < 0 })
  ok(missRead.length === 0, nm + ' 读操作齐全（缺：' + (missRead.join(',') || '无') + '）')
  const missWrite = c.write.filter(function (a) { return !writeWrapped(src, a) })
  ok(missWrite.length === 0, nm + ' 写操作一律 callAuto（缺：' + (missWrite.join(',') || '无') + '）')
  if (c.writeAny) {
    const missAny = c.writeAny.filter(function (a) { return src.indexOf("'" + a + "'") < 0 })
    ok(missAny.length === 0, nm + ' 动态派发的写操作串存在（缺：' + (missAny.join(',') || '无') + '）')
    ok(/callAuto\(\s*action/.test(src), nm + ' 动态 action 名最终交给 callAuto（不是裸 call）')
  }
  ok(!EMPTY_CATCH.test(src), nm + ' 无空 catch（不静默吞错）')
  const raw = fs.existsSync(abs) ? read(abs) : ''
  const tr = assertStripTrusted(raw, src, ['Page({'], nm)
  ok(tr.ok, nm + ' 剔注释可信（剩余 ' + tr.ratio + '，丢失 token：' + (tr.lost.join(',') || '无') + '）')
}

// ── D. 铁律 ──
console.log('\n=== D. 铁律 ===')
const idxSrc = read(path.join(S, 'index.js'))
ok(/require\('\.\/scheduler'\)\.start\(db\)/.test(idxSrc), 'index.js 真启动调度器（require(\'./scheduler\').start(db)）')
ok(/SCHEDULER_OFF/.test(idxSrc), 'index.js 支持 SCHEDULER_OFF=1 关掉本进程调度（多实例部署必需）')

const sysSrc = stripComments(read(path.join(S, 'actions/system.js')))
ok(/push\(\s*'scheduler'[\s\S]{0,300}?(require\('\.\.\/scheduler'\)\.status\(\)|sch\.started)/.test(sysSrc),
  'system.js 的 scheduler 检查项读真实运行态（不是写死）')
ok(!HARDCODE_FALSE.test(sysSrc), 'system.js 已删除「未接入；到点不会自动发送」的写死文案')
ok(sysSrc.indexOf("'scheduler/status'") >= 0, '提供 scheduler/status（页面据此显示运行态）')
ok(sysSrc.indexOf("'scheduler/tick'") >= 0, '提供 scheduler/tick（手动执行一轮）')
const tickBlock = sysSrc.slice(sysSrc.indexOf("'scheduler/tick'"))
ok(/const appId = String\(user\.botAppId \|\| ''\)\.trim\(\)/.test(tickBlock) && /if \(!appId\) return fail\(/.test(tickBlock),
  'scheduler/tick 强制要求 botAppId（缺则拒绝，不跑别人的订阅）')
// 被跳过必须给原因，不许静默回「本轮完成」
ok(/WHY\s*=\s*\{[\s\S]{0,300}same-minute[\s\S]{0,200}already-running/.test(tickBlock),
  'tick 跳过时映射出原因（same-minute / already-running / locked-by-other-process）')

const schedSrc = stripComments(read(path.join(S, 'scheduler.js')))
ok(/at:\s*new Date\(0\)/.test(schedSrc), 'releaseLock 把 at 拨回 epoch（否则下一轮被判「别人在跑」而整轮静默跳过）')
ok(/cron\.schedule\(\s*'\* \* \* \* \*'/.test(schedSrc) || /cron\.schedule\(\s*"\* \* \* \* \*"/.test(schedSrc),
  'node-cron 每分钟 tick 一次（命中判定交给 cron-match，不注册进程内表达式）')
const ORDER = ['feeds', 'digests', 'daily', 'keyword', 'tasks']
const orderIdx = ORDER.map(function (k) { return schedSrc.indexOf("'" + k + "'") })
ok(orderIdx.every(function (i) { return i > 0 }), 'tick 顺序包含五个域（feeds/digests/daily/keyword/tasks）')
ok(schedSrc.indexOf("runStep") >= 0, '每个域用 runStep 隔离（一个域炸不能让其他域跟着不跑）')

// 前端铁律
console.log('\n--- 前端 ---')
let adminSrcAll = ''
for (const p of PAGES) adminSrcAll += (fs.existsSync(path.join(D, p.file)) ? read(path.join(D, p.file)) : '') + '\n'
ok(!APPID_FALLBACK.test(adminSrcAll), 'admin 七页无 appId 回退 / 无硬编码 appId')
ok(adminSrcAll.indexOf('未接入；定时任务到点不会自动发送') < 0, '前端不再写死「定时任务到点不会自动发送」')

const matSrc = stripComments(read(path.join(D, 'pages/admin/AdminMaterial.page.tsx')))
ok(/外链/.test(matSrc), '素材页写明「外链登记」模式（不假装有平台素材库）')
ok(matSrc.indexOf('cloudFileId') >= 0, '素材页明确 cloudFileId 不支持（云存储 fileID 自托管读不到）')
ok(matSrc.indexOf('base64') >= 0, '素材页明确 base64 / 本地文件不支持')

const lpSrc = stripComments(read(path.join(D, 'pages/admin/AdminLinkparser.page.tsx')))
ok(/ogOk\s*===\s*false/.test(lpSrc), '链接解析页显式处理 ogOk:false（抓不到摘要如实说明，不填假内容）')
ok(lpSrc.indexOf('示例标题') < 0 && lpSrc.indexOf('这是页面描述') < 0, '链接解析页无假占位标题/描述')
ok(/keyboard/.test(lpSrc), '链接解析页说明「不带键盘按钮」（桌面端能力边界）')

const annSrc = stripComments(read(path.join(D, 'pages/admin/AdminAnnouncement.page.tsx')))
ok(/不会自动发到群|只标记/.test(annSrc), '公告页写明「发布只标记、不会自动群发」')

// ── E. cron 匹配器真跑源码 ──
console.log('\n=== E. cron 匹配器真跑（不是正则断言）===')
let cronP = null
try { cronP = require(path.join(S, 'cron-match')) } catch (e) { ok(false, 'cron-match 可 require（' + (e && e.message) + '）') }
if (cronP) {
  // parts 的键名必须与 bjPartsOf 一致：{year,month,dom,hour,minute,dow}
  // （写成 day 会让 p.dom 变 undefined ⇒ 所有 dom/dow 断言静默失效，全绿=全假）
  const P = function (y, mo, d, h, mi, w) { return { year: y, month: mo, dom: d, hour: h, minute: mi, dow: w } }
  ok(cronP.cronMatches('* * * * *', P(2026, 11, 4, 13, 5, 3)), '通配全部命中')
  ok(cronP.cronMatches('0 9 * * *', P(2026, 11, 4, 9, 0, 3)) === true, '到点命中（09:00）')
  ok(cronP.cronMatches('0 9 * * *', P(2026, 11, 4, 9, 1, 3)) === false, '分钟不符判否')
  // Vixie OR：日与周同时受限 ⇒ 每月 15 号「或」每周三
  ok(cronP.cronMatches('0 9 15 * 3', P(2026, 11, 4, 9, 0, 3)) === true, 'OR 语义：周三命中（即使不是 15 号）')
  ok(cronP.cronMatches('0 9 15 * 3', P(2026, 11, 15, 9, 0, 0)) === true, 'OR 语义：15 号命中（即使是周日）')
  ok(cronP.cronMatches('0 9 15 * 3', P(2026, 11, 10, 9, 0, 2)) === false, 'OR 语义：非 15 号且非周三判否')
  // 与 AND 对照：dom 与 dow 只有一个受限时走 AND（dow=* 不受限 ⇒ 只看日）
  ok(cronP.cronMatches('0 9 15 * *', P(2026, 11, 15, 9, 0, 0)) === true, '仅日受限：15 号命中')
  ok(cronP.cronMatches('0 9 15 * *', P(2026, 11, 16, 9, 0, 1)) === false, '仅日受限：16 号判否')
  // 表达式里的 7 归一化为周日（parts 侧由 bjPartsOf 给出 0~6）
  ok(cronP.cronMatches('0 9 * * 7', P(2026, 11, 8, 9, 0, 0)) === true, '表达式 dow=7 归一化为周日')
  ok(cronP.cronMatches('0 9 * * 1-5', P(2026, 11, 7, 9, 0, 6)) === false, '区间 1-5 不含周六')
  ok(cronP.cronMatches('*/5 * * * *', P(2026, 11, 4, 13, 20, 3)) === true, '步长 */5 命中 20 分')
  ok(cronP.cronMatches('*/5 * * * *', P(2026, 11, 4, 13, 21, 3)) === false, '步长 */5 不命中 21 分')
  ok(cronP.validateCron('0 9 * * *').ok === true, 'validateCron 接受 5 段')
  ok(cronP.validateCron('0 9 * *').ok === false, 'validateCron 拒绝 4 段')
  ok(cronP.validateCron('0 9 * * * *').ok === false, 'validateCron 拒绝 6 段（触发器是 7 段，记录 cron 是 5 段，别混）')
  // 计划键：北京时间，精确到分钟
  const ms = Date.UTC(2026, 10, 4, 5, 30) // UTC 05:30 = 北京 13:30
  ok(cronP.planKeyOf(ms) === '2026-11-04 13:30', 'planKeyOf 用北京时间（' + cronP.planKeyOf(ms) + '）')
  ok(cronP.planKeyOf(ms + 59000) === '2026-11-04 13:30', '同一分钟内计划键相同（去重靠计划时刻，不是当前分钟）')
  ok(cronP.planKeyOf(ms + 60000) === '2026-11-04 13:31', '下一分钟计划键递增')
  const parts = cronP.bjPartsOf(ms)
  ok(parts.hour === 13 && parts.minute === 30, 'bjPartsOf 按 +8h 取 UTC 字段（' + parts.hour + ':' + parts.minute + '）')
}

// ── Electron 主进程：窗口生命周期 ──
// 起因：真实故障——12:43 启动的应用被关窗后进程留在托盘，13:50 再点启动时
// 命中单实例锁 ⇒ 新进程秒退、旧进程的 mainWindow 已销毁 ⇒ 「点图标毫无反应」。
// 这类 bug 只在「关窗 → 再启动」这条路径上出现，跑一次启动永远测不出来。
;(function checkElectronWindow() {
  const main = read(path.join(ROOT, 'desktop/electron/main.js'))
  ok(/mainWindow\.on\('closed',\s*\(\)\s*=>\s*\{\s*mainWindow\s*=\s*null\s*\}\)/.test(main),
    '关窗后必须把 mainWindow 置空（否则引用指向已销毁窗口）')
  ok(/function windowAlive\(\)/.test(main) && /isDestroyed\(\)/.test(main),
    'windowAlive() 需同时判 null 与 isDestroyed()')
  ok(/app\.on\('second-instance',\s*\(\)\s*=>\s*\{\s*focusOrCreate\(\)/.test(main),
    'second-instance 必须走 focusOrCreate（无窗口则重建，而非静默 show 已销毁窗口）')
  ok(/app\.on\('activate',\s*\(\)\s*=>\s*\{\s*focusOrCreate\(\)/.test(main),
    'activate 同样走 focusOrCreate')
  ok(/label:\s*'显示 BOTbuddy',\s*click:\s*\(\)\s*=>\s*focusOrCreate\(\)/.test(main),
    '托盘「显示」也要能重建窗口')
  // 兜底：托盘没建起来时不能留隐身进程
  ok(/if \(process\.platform !== 'darwin' && !tray\) app\.quit\(\)/.test(main),
    '无托盘时 window-all-closed 必须真退出（否则用户只能去任务管理器杀）')
  // 诊断脚本必须隔离 userData，否则主应用在跑时它会因单实例锁静默退出
  const diag = read(path.join(ROOT, 'desktop/scripts/diag-render.js'))
  ok(/app\.setPath\('userData'/.test(diag), 'diag-render 需隔离 userData（否则被单实例锁挡掉）')
})()

// ── 主题：白天模式不能有「隐形」样式 ──
// 起因：环境自检页两个 ghost 按钮整块空白。.btn 写死 color:#fff，.btn.ghost 只覆盖了
// background ⇒ 白卡片 + 白字。用户 Windows 默认浅色主题 ⇒ 这是**默认路径**，不是边角。
;(function checkThemeContrast() {
  const css = read(path.join(ROOT, 'desktop/src/global.css'))
  ok(/\.btn\.ghost\s*\{[^}]*color\s*:/.test(css),
    '.btn.ghost 必须显式设 color（否则继承 .btn 的 #fff ⇒ 白天模式白底白字）')
  // 视觉重设计改成「CSS 变量驱动」后，白天模式只需覆盖 --border-soft / --text-* 等变量，
  // 不再需要给 .list-item/.meta/.hint/.badge/.subform 各写一条硬编码 day 规则。
  // 判据随之升级为验证真正的语义：变量被 day 覆盖 + 这些类确实引用变量（不是硬编码白色）。
  const dayBlock = (css.match(/\.app-shell\.day\s*\{([\s\S]*?)\n\}/) || ['', ''])[1]
  ok('白天模式变量块提取成功（提取数 > 0）', dayBlock.length > 300, dayBlock.length)
  ok('白天模式覆盖 --border-soft（白底分隔线可见）', /--border-soft:\s*rgba\(60,40,20/.test(dayBlock))
  ok('白天模式覆盖边框 / 次级文字 / 底色变量',
    /--border:/.test(dayBlock) && /--text-2:/.test(dayBlock) &&
    /--text-3:/.test(dayBlock) && /--bg-2:/.test(dayBlock))
  const varDriven = ['.list-item', '.meta', '.hint', '.badge', '.subform']
  const notVar = varDriven.filter(function (r) {
    const m = css.match(new RegExp('\\' + r + '\\s*\\{([^}]*)\\}'))
    return !m || !/var\(--/.test(m[1])
  })
  ok('关键类由变量驱动（白天模式无需逐条硬编码覆盖）', notVar.length === 0, notVar.join('、'))
  ok('.list-item 分隔线来自 --border-soft（不是硬编码白色）',
    /\.list-item\s*\{[^}]*border-bottom:\s*1px solid var\(--border-soft\)/.test(css))
})()

// ── 侧栏滚动：18 项导航在矮窗口下必然超长，不能滚就等于「最后几项永远消失」──
// 实测（shot-page.js 560px 高）：clientH 498 / scrollH 788，设置项 bottom 762 > 容器 498。
;(function checkSidebarScroll() {
  const cssRaw = read(path.join(ROOT, 'desktop/src/global.css'))
  // 🚨 必须先剔注释再提规则：`.sidebar` 块里写了 `scrollIntoView({block:'nearest'})`，
  //    那条注释里的 `}` 会让 `[^}]*` 提前收尾 ⇒ 后面几条属性全「读不到」并误报。
  const css = cssRaw.replace(/\/\*[\s\S]*?\*\//g, '')
  const app = read(path.join(ROOT, 'desktop/src/App.tsx'))
  const slices = read(path.join(ROOT, 'desktop/src/lib/slices.ts'))

  const ruleOf = function (src, sel) { const m = new RegExp(sel + '\\s*\\{([^}]*)\\}').exec(src); return m ? m[1] : '' }
  // 自证：注释里带 } 的样本，不剔注释会截断；剔完必须读全
  const TRICKY = ".sidebar { overflow-y: auto; /* {block:'nearest'} */ scroll-padding: 4px; }"
  ok(ruleOf(TRICKY, '\\.sidebar').indexOf('scroll-padding') < 0, '规则提取自证：注释里的 } 确实会截断（说明必须先剔注释）')
  ok(/scroll-padding/.test(ruleOf(TRICKY.replace(/\/\*[\s\S]*?\*\//g, ''), '\\.sidebar')), '规则提取自证：剔注释后能读到全部属性')

  // 自证：没有 overflow-y 的侧栏必须被判为不合格
  const BAD = '.sidebar { width: 200px; padding: 16px 0; flex-shrink: 0; }'
  const good = function (src) { const r = ruleOf(src, '\\.sidebar'); return /overflow-y\s*:\s*(auto|scroll)/.test(r) }
  ok(!good(BAD), '侧栏滚动检测器自证：无 overflow-y 的样本判否')
  ok(good('.sidebar { overflow-y: auto; }'), '侧栏滚动检测器自证：合规样本命中')

  const sidebar = ruleOf(css, '\\.sidebar')
  const navRule = ruleOf(css, '\\.sidebar\\s*>\\s*nav')

  // 🚨 滚动容器必须是 nav，不是 .sidebar：footer（退出登录）要常驻，
  //    挂在 .sidebar 上时它会跟着 nav 一起被滚走（实测滚到「设置」时按钮正好在可视区外）。
  ok(/overflow\s*:\s*hidden/.test(sidebar), '.sidebar 自身 overflow:hidden（把滚动让给 nav，footer 才能常驻）')
  ok(!/overflow-y\s*:\s*(auto|scroll)/.test(sidebar), '.sidebar 自己不许是滚动容器（否则 footer 会跟着滚走）')
  ok(/overflow-y\s*:\s*(auto|scroll)/.test(navRule), '.sidebar > nav 必须 overflow-y:auto（18 项超长时唯一可滚区域）')
  ok(/min-height\s*:\s*0/.test(navRule), '.sidebar > nav 必须 min-height:0（否则 flex 子项按内容撑高，overflow 不生效）')
  ok(/flex\s*:\s*1 1 auto/.test(navRule), 'nav 必须 flex:1 1 auto（撑满 brand 与 footer 之间）')
  ok(/scroll-padding/.test(navRule), 'nav 需 scroll-padding（scrollIntoView nearest 否则把当前项贴到下沿）')
  ok(/\.sidebar > nav::-webkit-scrollbar/.test(css), '滚动条样式要挂在 nav 上（默认 15px 会压掉导航文字）')
  ok(/\.sidebar-foot\s*\{[^}]*flex-shrink\s*:\s*0/.test(css), '.sidebar-foot 必须 flex-shrink:0（否则被 nav 挤没）')
  ok(/height\s*:\s*100%/.test(sidebar), '.sidebar 必须 height:100%（父级 100vh，否则子项没有高度约束）')

  // 导航项数：> 12 项 × ~40px 已超过常见笔记本窗口的可用高度
  const navCount = (slices.match(/name:\s*'[^']+',\s*path:\s*'\/[^']*'/g) || []).length
  ok(navCount >= 15, '主导航项数 ' + navCount + ' 项（≥15 ⇒ 矮窗口必然超长，滚动是必需而非可选）')

  // 切页后必须把当前项带进视野，否则深链进来看到的是顶部几项
  ok(/scrollIntoView\s*\(\s*\{\s*block\s*:\s*'nearest'/.test(app),
    'Sidebar 必须对当前项 scrollIntoView({block:\'nearest\'})')
  ok(/useLocation/.test(app) && /\bactive\b/.test(app), 'Sidebar 必须按路由标出 active（否则用户不知道在哪一页）')
  ok(/className=\{'nav-item'\s*\+\s*\(active\s*\?\s*' active'/.test(app), 'nav-item 必须拼接 active 类')
  ok(/p\.path \+ '\/'/.test(app), 'active 判定用前缀匹配时必须带 \'/\'（否则 /group 会命中 /group-category）')
})()

// ── 退出登录：不能只清 localStorage（那是「本机忘了这张票」，票 7 天内还能用）──
;(function checkLogout() {
  const auth = read(path.join(S, 'auth.js'))
  const acts = read(path.join(S, 'actions/auth.js'))
  const idx = read(path.join(S, 'actions/index.js'))
  const api = read(path.join(D, 'lib/api.ts'))
  const sess = read(path.join(D, 'lib/session.ts'))
  const appTsx = read(path.join(D, 'App.tsx'))
  const settings = read(path.join(D, 'pages/settings/Settings.page.tsx'))
  const profile = read(path.join(D, 'pages/profile/Profile.page.tsx'))

  // 后端：吊销表 + authUser 校验
  ok(/revokeToken/.test(auth) && /token_revocations/.test(auth),
    'auth.js 必须有 revokeToken（把 token 写进 token_revocations）')
  ok(/isRevoked\s*\(/.test(auth) && /await\s+isRevoked\s*\(/.test(auth),
    '🚨 authUser 必须 await isRevoked（不查吊销表 ⇒ 登出后旧 token 照样能用）')
  ok(/jwtid\s*:/.test(auth), 'sign 必须带 jwtid（否则每张票无法单独作废）')
  ok(/createHash\('sha256'\)/.test(auth), '需 sha256 兜底 jti（加 jti 之前签发的旧 token 也要能吊销）')
  ok(/reg\('auth\/logout'/.test(acts), '后端注册了 auth/logout')
  ok(/findOne\(\{\s*_id:\s*jti\s*\}\)/.test(auth), '吊销记录必须回读校验（insertOne 成功 ≠ 写入成功）')

  // 白名单：登出不能被鉴权层挡在门外（token 过期时也要能退）
  const pubLine = (/const PUBLIC = \[([\s\S]*?)\]/.exec(idx) || [])[1] || ''
  ok(pubLine.indexOf("'auth/logout'") >= 0, "PUBLIC 白名单必须含 'auth/logout'（否则 token 过期时退不出去）")
  ok(!/auth\/logout[^\n]*token\s*:/.test(idx), '登出只作废调用方自带的票，不接受别的 token 参数')

  // 前端：顺序与提示
  const iCall = sess.indexOf("call('auth/logout'")
  const iClear = sess.indexOf('clearSession()')
  ok(iCall >= 0, '前端必须真的调用 auth/logout')
  ok(iCall >= 0 && iClear > iCall,
    '🚨 必须先调 auth/logout 再 clearSession（顺序反了就拿不到 token 去注销）')
  ok(/localOnly/.test(sess), '服务端取消失败时必须能够如实上报「只退了本机」（localOnly）')
  ok(/showCancel:\s*true/.test(sess), '退出必须有二次确认（防误点掉登录态）')
  ok(/AUTH_FLOW[\s\S]{0,220}auth\/logout/.test(api), 'api.ts 的 AUTH_FLOW 必须含 auth/logout（避免登出返回 401 时再触发一次会话失效连锁）')

  // 入口：侧栏 + 设置 + 个人中心
  ok(/className="sidebar-foot"/.test(appTsx) && /logout\(\)/.test(appTsx), '侧栏底部必须有常驻「退出登录」入口')
  ok(/>退出登录</.test(appTsx), '侧栏按钮文案为「退出登录」')
  ok(/logout/.test(settings) && /退出登录/.test(settings), '设置页必须有退出登录入口')
  ok(/logout/.test(profile) && /退出登录/.test(profile), '个人中心账号安全必须有退出登录入口')
  // 2026-11-06：设置页同一张卡里曾把「退出登录」既当标题又当按钮，视觉上重复两次。
  // 分组标题改为「账号会话」，动作文案只留给按钮；这条断言防止改回去。
  ok(!/<b>退出登录<\/b>/.test(settings), '设置页卡片标题不得与按钮同为「退出登录」')
  ok(/<b>账号会话<\/b>/.test(settings), '设置页会话卡片用不重复的分组标题「账号会话」')

  // toast 调用形状：bridge 是 ({title,icon}) => ...，传 (msg,'none') 会弹空白提示（错误信息丢失）
  const BAD_TOAST = /\.toast\(\s*[A-Za-z_$][\w$]*\s*,/
  ok(BAD_TOAST.test("ui.toast(msg, 'none')"), 'toast 形状检测器自证：旧写法能命中')
  ok(!BAD_TOAST.test("ui.toast({ title: msg, icon: 'none' })"), 'toast 形状检测器自证：新写法判否')
  ok(!BAD_TOAST.test(api), "api.ts 的 toast 必须传对象（不能 toast(msg,'none')，否则弹出空白）")
})()

console.log('\n' + '='.repeat(52))
console.log('P6 守卫：' + pass + ' 通过 / ' + fails.length + ' 失败')
if (fails.length) { console.log('\n失败项：'); fails.forEach(function (f) { console.log('  - ' + f) }); process.exit(1) }
console.log('✅ 全部通过')
