/**
 * verify-audit-log.js
 * ─────────────────────────────────────────────────────────────
 * 守卫目标：P2 操作审计日志（2026-10-20，走查报告 P2 第二项）。
 *
 * 背景：管理操作（机器人增删 / 命令·菜单·面板变更 / 推送触发）原先无任何审计痕迹——
 * 出问题时只能靠翻 bot_logs 运行日志猜「谁改了什么」，且删除类操作连痕迹都没有。
 * 本次：① 云函数新增 admin_audit_logs 集合 + _audit 旁路助手（写入失败绝不阻断主流程），
 * 在 11 个关键 handler 成功路径埋点；② audit/list 查询路由（仅平台管理员）；
 * ③ 后台新增「审计日志」Tab（类别筛选 + 展示行映射，展示层纯函数在 lib/admin-pure.js）。
 *
 * 验证方式：
 *   A. 云函数：COL_AUDIT 常量 + _audit 助手（try/catch 兜底 + 旁路容错）+ 11 个 handler
 *      各带精确 action 埋点（定义锚定提取，防路由表 handleXxx(event) 抢匹配）+
 *      handleAuditList 管理员门 + 路由注册。
 *   B. vm 真跑 _audit 4 场景：带 ctx 不重复查库 / 无 ctx 尽力解析 / 写库失败不抛 /
 *      身份解析失败仍落库（旁路容错）。
 *   C. 前端：admin-pure 三函数已登记（verify-admin-pure.js 同步 17 项）+ admin.js
 *      挂载 + _applyTab 惰性加载 + loadAuditLogs 映射字段 + _applyAuditFilter 真跑
 *      + admin-data tabs/data + wxml/wxss 双向锁（@import 链解析）。
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '../miniprogram')
const CF_JS = path.resolve(__dirname, '../cloudfunctions/qq-bot-api/index.js')
const ADMIN_JS = path.join(ROOT, 'pages/admin/admin.js')
const ADMIN_DATA = path.join(ROOT, 'pages/admin/admin-data.js')
const ADMIN_WXML = path.join(ROOT, 'pages/admin/admin.wxml')
const ADMIN_WXSS = path.join(ROOT, 'pages/admin/admin.wxss')
const PURE_LIB = path.join(ROOT, 'pages/admin/lib/admin-pure.js')

let failures = 0
function assert(cond, msg) {
  if (cond) console.log('  ✓ ' + msg)
  else { console.error('  [FAIL] ' + msg); failures++ }
}

// 定义锚定提取：只匹配 `async function NAME(` / `function NAME(`。
// 🚨 云函数路由表里写着 `case 'x': return await handleX(event)` —— 普通提取器
//    会抢到调用行，括号配平抓到后面毫不相干的一大段 ⇒ 断言恒绿/恒红。
function extractFnBodyDef(src, name) {
  const re = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(')
  const m = re.exec(src)
  if (!m) return null
  let i = m.index + m[0].length - 1
  let depth = 0, end = -1
  for (; i < src.length; i++) {
    if (src[i] === '(') depth++
    else if (src[i] === ')') { depth--; if (depth === 0) { end = i; break } }
  }
  if (end < 0) return null
  let j = end + 1
  while (j < src.length && src[j] !== '{') j++
  let k = j, d = 0, bodyEnd = -1
  for (; k < src.length; k++) {
    if (src[k] === '{') d++
    else if (src[k] === '}') { d--; if (d === 0) { bodyEnd = k; break } }
  }
  if (bodyEnd < 0) return null
  return src.slice(j, bodyEnd + 1)
}

const cfSrc = fs.readFileSync(CF_JS, 'utf8')
const adminJs = fs.readFileSync(ADMIN_JS, 'utf8')
const adminData = fs.readFileSync(ADMIN_DATA, 'utf8')
const wxml = fs.readFileSync(ADMIN_WXML, 'utf8')
const wxss = fs.readFileSync(ADMIN_WXSS, 'utf8')

// ═══════════════════════════════════════════════════════════════
console.log('A. 云函数：审计集合 + 旁路助手 + 11 处埋点 + 查询路由')
assert(/const COL_AUDIT\s*=\s*'admin_audit_logs'/.test(cfSrc),
  "COL_AUDIT = 'admin_audit_logs'（审计集合常量）")

const auditBody = extractFnBodyDef(cfSrc, '_audit')
assert(!!auditBody, '_audit() 助手可提取（定义锚定）')
if (auditBody) {
  assert(/try\s*\{/.test(auditBody) && /catch\s*\(/.test(auditBody) && /console\.warn/.test(auditBody),
    '_audit 写入失败只 console.warn（旁路铁律：审计失败绝不阻断主流程、不改变返回值）')
  assert(/action:/.test(auditBody) && /detail:/.test(auditBody) && /ownerUserId:/.test(auditBody) && /botAppId:/.test(auditBody) && /at:/.test(auditBody),
    '_audit 记录五要素：action/detail/ownerUserId/botAppId/at')
  // 旁路容错：身份解析失败不能把异常抛出（try/catch 包裹 _mybotUser/_activeBotAppId）
  assert((auditBody.match(/try\s*\{/g) || []).length >= 3,
    '_audit 内层对身份解析各有 try 容错（' + (auditBody.match(/try\s*\{/g) || []).length + ' 处 try：外层 + ownerUserId + botAppId）')
}

// 11 处埋点：handler → 期望 action（定义锚定提取后断言精确 action 串）
const AUDIT_POINTS = [
  ['handleMyBotAdd', 'bot.add'],
  ['handleMyBotDelete', 'bot.delete'],
  ['handleMyBotSwitch', 'bot.switch'],
  ['handleCommandAdd', 'command.add'],
  ['handleCommandUpdate', 'command.update'],
  ['handleCommandDelete', 'command.delete'],
  ['handleMenuSet', 'menu.set'],
  ['handleMenuClear', 'menu.clear'],
  ['handlePanelSet', 'panel.set'],
  ['handlePanelDelete', 'panel.delete'],
  ['handleDailyReportSend', 'daily.send']
]
let pointBad = []
for (const [handler, action] of AUDIT_POINTS) {
  const body = extractFnBodyDef(cfSrc, handler)
  if (!body) { pointBad.push(handler + '(提取失败)'); continue }
  if (body.indexOf("_audit(event, '" + action + "'") < 0) pointBad.push(handler + '(缺 ' + action + ')')
}
assert(pointBad.length === 0,
  '11 个 handler 各带精确 action 埋点（bot.add/delete/switch · command.add/update/delete · menu.set/clear · panel.set/delete · daily.send）'
  + (pointBad.length ? '；问题: ' + pointBad.join(', ') : ''))

// 查询路由：仅平台管理员
const listBody = extractFnBodyDef(cfSrc, 'handleAuditList')
assert(!!listBody, 'handleAuditList() 可提取')
if (listBody) {
  assert(/_isPlatformAdmin\(event, u\)/.test(listBody) && /fail\('无权限', 403\)/.test(listBody),
    'audit/list 有平台管理员门（_isPlatformAdmin + 403；非管理员看不到审计）')
  assert(/COL_AUDIT/.test(listBody) && /orderBy\('_createTime', 'desc'\)/.test(listBody),
    'audit/list 按 _createTime 倒序取最新 N 条（不带 orderBy 的 limit 非确定性，项目铁律）')
}
assert(/case 'audit\/list':\s*return await handleAuditList\(event\)/.test(cfSrc),
  "路由表注册 case 'audit/list'（前端 api.call('audit/list') 有着落）")
// 自证：路由探测器有效（正对照，防恒绿）
assert(/case 'audit\/list':\s*return await handleAuditList\(event\)/.test("case 'audit/list':           return await handleAuditList(event)"),
  '自证：audit/list 路由探测器对标准写法有效（正对照）')

// ═══════════════════════════════════════════════════════════════
console.log('B. vm 真跑 _audit 4 场景')
// 🚨 顶层 await 写在裸块里会被 Node 模块探测误判为 ESM（require 全失效）
//    ⇒ 整段包 async IIFE（commands-panel 守卫同款教训）。
;(async () => {
if (auditBody) {
  const runAudit = (sandboxExtra, args) => {
    const added = []
    const sandbox = Object.assign({
      // 🚨 模块级常量必须注入沙箱：_audit 体里 db.collection(COL_AUDIT) 引用了它，
      //    不注入 ⇒ ReferenceError 被自己的 try/catch 吞掉 ⇒ added 永远为空 ⇒ 假绿/假红。
      COL_AUDIT: 'admin_audit_logs',
      db: {
        collection(name) {
          return { add: async (o) => { added.push({ name, data: o && o.data }); if (sandbox.__addThrows) throw new Error('mock add fail') } }
        }
      },
      _ensureCol: async () => {},
      _mybotUser: async () => { sandbox.__userCalls = (sandbox.__userCalls || 0) + 1; if (sandbox.__userThrows) throw new Error('mock user fail'); return { userId: 'U1' } },
      _activeBotAppId: async () => { sandbox.__appCalls = (sandbox.__appCalls || 0) + 1; return 'APP1' },
      console: { warn: () => {}, log: () => {}, error: () => {} }
    }, sandboxExtra)
    const fn = vm.runInNewContext('(async function (event, action, detail, ctx) ' + auditBody + ')', sandbox)
    return { fn, added, sandbox }
  }
  // 场景 1：带 ctx ⇒ 直接用，不重复查库（每 handler 已解析过身份）
  {
    const { fn, added, sandbox } = runAudit({}, [{}])
    await fn({}, 'bot.add', { appId: '123', verified: true }, { ownerUserId: 'U9', botAppId: 'APP9' })
    assert(added.length === 1 && added[0].name === 'admin_audit_logs',
      'vm 真跑：_audit 写入 admin_audit_logs 一条')
    const d = added[0] && added[0].data
    assert(!!d && d.action === 'bot.add' && d.ownerUserId === 'U9' && d.botAppId === 'APP9' && d.detail && d.detail.appId === '123',
      'vm 真跑：带 ctx ⇒ action/detail/ownerUserId/botAppId 全部落库')
    // 🚨 不能用 d.at instanceof Date：vm 沙箱里的 Date 是另一个 realm 的构造器，
    //    跨 realm instanceof 恒 false（vm 守卫经典坑）⇒ 用 [object Date] 标签判断。
    assert(!!d && Object.prototype.toString.call(d.at) === '[object Date]' && !isNaN(d.at.getTime()),
      'vm 真跑：at 是有效 Date（[object Date] 标签 + getTime 可解析）')
    assert(sandbox.__userCalls === undefined || sandbox.__userCalls === 0,
      'vm 真跑：带 ctx 不再查 _mybotUser/_activeBotAppId（不重复查库）')
  }
  // 场景 2：无 ctx ⇒ 尽力解析身份（menu.set 等无登录态路由也要能记）
  {
    const { fn, added } = runAudit({}, [{}])
    await fn({}, 'menu.set', { count: 3 }, null)
    const d = added[0] && added[0].data
    assert(!!d && d.ownerUserId === 'U1' && d.botAppId === 'APP1',
      'vm 真跑：无 ctx ⇒ 尽力解析出 ownerUserId/botAppId（旁路不丢归属）')
  }
  // 场景 3：写库失败 ⇒ 不抛出（旁路铁律：主流程继续）
  {
    const { fn, added } = runAudit({ __addThrows: true }, [{}])
    let threw = false
    try { await fn({}, 'bot.delete', { id: 'x' }, { ownerUserId: 'U1' }) } catch (e) { threw = true }
    assert(!threw, 'vm 真跑：add 抛错时 _audit 自己不抛（写入失败绝不阻断主流程）')
  }
  // 场景 4：身份解析失败 ⇒ 仍落库、归属留空（旁路容错）
  {
    const { fn, added } = runAudit({ __userThrows: true }, [{}])
    let threw = false
    try { await fn({}, 'daily.send', { groupId: 'G1' }, null) } catch (e) { threw = true }
    const d = added[0] && added[0].data
    assert(!threw && !!d && d.action === 'daily.send' && d.ownerUserId === '',
      'vm 真跑：身份解析抛错仍落库（ownerUserId 留空；旁路容错不丢操作记录）')
  }
}

console.log('C. 前端：admin.js 挂载 + Tab 惰性加载 + 数据字段')
;['_auditCat', '_auditActionLabel', '_fmtAuditDetail'].forEach(n => {
  assert(new RegExp('^  ' + n + ': _pure\\.' + n + ',', 'm').test(adminJs),
    'admin.js 直挂 ' + n + '（纯函数引用，不重新定义）')
})
assert(/if \(tab === 'audit' && this\.data\.auditLogsAll\.length === 0\)[\s\S]{0,80}this\.loadAuditLogs\(\)/.test(adminJs),
  "_applyTab 含 audit 惰性加载分支（空数据才拉，切回不重复请求）")
assert(/api\.call\('audit\/list', \{ limit: 200 \}\)/.test(adminJs),
  "loadAuditLogs 调 api.call('audit/list', { limit: 200 })（云端路由有着落）")
;['_actionLabel', '_cat', '_detailText', '_timeText'].forEach(f => {
  assert(new RegExp(f + ':').test(adminJs), 'loadAuditLogs 映射 ' + f + ' 展示字段')
})
assert(/auditLogs: f === 'all' \? all : all\.filter\(l => l\._cat === f\)/.test(adminJs),
  '_applyAuditFilter 按 _cat 客户端过滤（服务端不带 action where，规避复合索引）')

// admin-data：tabs 白名单 + 初始 data（防 wxml 读 undefined）
assert(/'audit'/.test(adminData.match(/tabs: \[[^\]]*\]/)[0]),
  "admin-data tabs 含 'audit'（_applyTab 白名单 ⇒ ?tab=audit 深链合法）")
;['auditLogsAll', 'auditLogs', 'auditFilter', 'auditLoading'].forEach(f => {
  assert(new RegExp('\\b' + f + ':').test(adminData), 'admin-data 含 ' + f + ' 初始字段')
})

// ═══════════════════════════════════════════════════════════════
console.log('D. vm 真跑：_applyAuditFilter 过滤正确性')
{
  // 提取 _applyAuditFilter 方法体（普通提取器：Page 方法，无双写问题）
  const re = /[^\w.$]_applyAuditFilter\s*\(/
  const m = re.exec(adminJs)
  assert(!!m, '_applyAuditFilter() 可提取')
  if (m) {
    let i = m.index + m[0].length - 1, depth = 0, end = -1
    for (; i < adminJs.length; i++) {
      if (adminJs[i] === '(') depth++
      else if (adminJs[i] === ')') { depth--; if (depth === 0) { end = i; break } }
    }
    let j = end + 1
    while (adminJs[j] !== '{') j++
    let k = j, d = 0, bodyEnd = -1
    for (; k < adminJs.length; k++) {
      if (adminJs[k] === '{') d++
      else if (adminJs[k] === '}') { d--; if (d === 0) { bodyEnd = k; break } }
    }
    const body = adminJs.slice(j, bodyEnd + 1)
    const fn = vm.runInNewContext('(function () ' + body + ')', {})
    const mk = (cat) => ({ _cat: cat })
    const ctx = { data: { auditFilter: 'bot', auditLogsAll: [mk('bot'), mk('command'), mk('bot')] }, setData(o) { this._last = o } }
    fn.call(ctx)
    assert(ctx._last.auditLogs.length === 2 && ctx._last.auditLogs.every(l => l._cat === 'bot'),
      'vm 真跑：auditFilter=bot ⇒ 只留 bot 类 2 条（command 被滤掉）')
    ctx.data.auditFilter = 'all'
    fn.call(ctx)
    assert(ctx._last.auditLogs.length === 3,
      'vm 真跑：auditFilter=all ⇒ 全量 3 条（筛选不是硬编码某个类）')
  }
}

// ═══════════════════════════════════════════════════════════════
console.log('E. wxml/wxss：审计 Tab 双向锁 + 筛选 chips')
assert(/item==='audit'\?'审计日志':/.test(wxml),
  "wxml Tab 标签映射含 audit → '审计日志'（不加就是 Tab 栏空白项）")
assert(/wx:if="\{\{activeTab==='audit'\}\}"/.test(wxml),
  "wxml 含审计 Tab 内容块（activeTab==='audit'）")
assert(/bindtap="loadAuditLogs"/.test(wxml), '审计卡有刷新按钮（loadAuditLogs 真被调用）')
const chipCount = (wxml.match(/class="audit-chip /g) || []).length
assert(chipCount === 6, '筛选 chips 6 个（全部/机器人/命令/菜单/面板/推送，与 _auditCat 口径一致；实际 ' + chipCount + '）')
assert(/bindtap="onAuditFilter"/.test(wxml) && /data-cat="/.test(wxml),
  'chips 带 onAuditFilter + data-cat（筛选入口活着）')
assert(/wx:for="\{\{auditLogs\}\}"/.test(wxml) && /audit-badge audit-cat-\{\{item\._cat\}\}/.test(wxml),
  '审计列表 wx:for 渲染 + 类别徽标类名动态绑定（audit-cat-{{item._cat}}）')
assert(/wx:if="\{\{item\._detailText\}\}"/.test(wxml) && /wx:if="\{\{item\.botAppId\}\}"/.test(wxml),
  'detail/botAppId 行按条件渲染（空值不占位）')

// 双向锁：wxml 审计区块引用的类都真在 wxss 链（页面 + @import + app.wxss）定义。
// ⚠️ 单双引号 @import 都要认（admin.wxss 若无 import 也合法，链上仍有 app.wxss 全局类）。
function resolveWxssChain(entryFile) {
  const seen = new Set()
  const out = []
  function walk(file) {
    if (seen.has(file)) return
    seen.add(file)
    let src = ''
    try { src = fs.readFileSync(file, 'utf8') } catch (e) { return }
    out.push(src)
    const importRe = /@import\s+["']([^"']+)["']/g
    let mm
    while ((mm = importRe.exec(src)) !== null) {
      const spec = mm[1]
      const abs = spec.charAt(0) === '/'
        ? path.join(ROOT, spec.replace(/^\//, ''))
        : path.resolve(path.dirname(file), spec)
      walk(abs)
    }
  }
  walk(entryFile)
  walk(path.join(ROOT, 'app.wxss'))
  return out.join('\n')
}
const allWxss = resolveWxssChain(ADMIN_WXSS)
const auditBlock = wxml.slice(wxml.indexOf("activeTab==='audit'"), wxml.indexOf('</block>', wxml.indexOf("activeTab==='audit'")))
const usedClasses = new Set()
const classRe = /class="([^"]+)"/g
let cm
while ((cm = classRe.exec(auditBlock)) !== null) {
  cm[1].split(/\s+/).filter(Boolean).forEach(c => {
    // 排除动态/条件 token：含 {{ }} 表达式或 ? 三元的类名不是静态类，
    // 由下面的 audit-cat-* 六类显式校验覆盖（audit-cat-{{item._cat}}）
    if (!/\{|\?/.test(c)) usedClasses.add(c)
  })
}
// 动态类别类（audit-cat-{{item._cat}}）在 wxss 是 .audit-badge.audit-cat-xxx 六类，逐个验
;['bot', 'command', 'menu', 'panel', 'push', 'other'].forEach(cat => {
  usedClasses.add('audit-cat-' + cat)
})
assert(usedClasses.size >= 15, '自证：审计区块提取到 ' + usedClasses.size + ' 个待验类（防逐类校验恒绿）')
const missing = []
usedClasses.forEach(c => {
  if (!new RegExp('\\.' + c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[\\s,{:.]').test(allWxss)) missing.push(c)
})
assert(missing.length === 0, '双向锁：审计区块所有类均在 wxss 链定义' + (missing.length ? '（缺失：' + missing.join(', ') + '）' : ''))
assert(!new RegExp('\\.audit-nonexistent-xyz[\\s,{:.]').test(allWxss),
  '自证：.audit-nonexistent-xyz 不在 wxss 链（探测器对未定义类有效，防双向锁恒绿）')

console.log('')
if (failures === 0) { console.log('✅ verify-audit-log: ALL PASS'); process.exit(0) }
else { console.error('❌ verify-audit-log: ' + failures + ' 项失败'); process.exit(1) }
})();
