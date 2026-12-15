#!/usr/bin/env node
/**
 * 守卫：admin.js 纯函数抽取（P2-2）
 *
 * 背景：pages/admin/admin.js 曾把 14 个「零外部依赖」的纯函数与 2900+ 行业务逻辑
 *       混在一个 3000 行的 Page 里。P2-2 把它们原样搬到 pages/admin/lib/admin-pure.js，
 *       Page 上按原方法名直挂引用（调用点零改动）。本守卫防止回归。
 *
 * 断言：
 *   A. 结构 —— lib/admin-pure.js 存在；admin.js 有 require 锚点；Page 上 14 个方法名
 *      各直挂引用 1 次；admin.js 内不再出现同名方法定义
 *   B. 纯度 —— lib 内函数体不引用 this / wx. / getApp / api. / setData /
 *      pluginRegistry / _cmdModulesLocal / fmtCST / console
 *   C. 真跑 —— 进程内假 require 加载 admin.js 源码，断言 Page 上 14 个方法
 *      === lib 导出（同一函数对象），并逐个带参调用不抛异常
 *
 * 用法：node scripts/verify-admin-pure.js      EXIT 0 = 全通过
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.join(__dirname, '..')
const A = path.join(ROOT, 'miniprogram', 'pages', 'admin', 'admin.js')
const LIB = path.join(ROOT, 'miniprogram', 'pages', 'admin', 'lib', 'admin-pure.js')

const NAMES = ['_fmtUptimeText', '_eventName', '_relativeTimeText', '_filterCollectionList',
  '_fmtCollectionSize', '_shortGroupId', 'noop', '_cmdSourceHintText', '_mergeCmdSources',
  '_cmdMatch', '_exportISO', '_exportTimestamp', '_typeToIdx', '_mdKbNewEmptyRow',
  // 2026-10-20 P2 操作审计：后台「审计日志」Tab 展示层纯函数
  '_auditCat', '_auditActionLabel', '_fmtAuditDetail']

let fails = 0
const ok = (cond, msg) => { console.log((cond ? '  ✅ ' : '  ❌ ') + msg); if (!cond) fails++ }
const sec = (t) => console.log('\n' + t)

/* ── A. 结构 ── */
sec('A. 结构')
ok(fs.existsSync(LIB), 'lib/admin-pure.js 存在')
const admin = fs.readFileSync(A, 'utf8')
const lib = fs.readFileSync(LIB, 'utf8')

ok(/const _pure = require\('\.\/lib\/admin-pure\.js'\)/.test(admin),
  "admin.js 含 require('./lib/admin-pure.js')")
ok(/^  data: require\('\.\/admin-data\.js'\),\s*$/m.test(admin), 'admin.js 保留 data 外置锚点')

let aBad = 0
for (const n of NAMES) {
  const def = (admin.match(new RegExp('^  ' + n + '\\s*\\(', 'gm')) || []).length
  const ref = (admin.match(new RegExp('^  ' + n + ': _pure\\.' + n + ',', 'gm')) || []).length
  if (def !== 0 || ref !== 1) { console.log('    ⚠️ ' + n + ' def=' + def + ' ref=' + ref); aBad++ }
}
ok(aBad === 0, '17 个方法：admin.js 内无同名定义，且直挂引用各 1 处')

/* ── B. 纯度 ── */
sec('B. 纯度（lib 内函数体不得引用外部状态）')
const BAD = [
  [/this\b/, 'this'],
  [/\bwx\b\s*\./, 'wx.'],
  [/\bgetApp\s*\(/, 'getApp'],
  [/\bapi\s*\./, 'api.'],
  [/\bsetData\b/, 'setData'],
  [/\bpluginRegistry\b/, 'pluginRegistry'],
  [/_cmdModulesLocal\s*\(/, '_cmdModulesLocal'],
  [/\bfmtCST\w*\b/, 'fmtCST'],
  [/\bconsole\b/, 'console'],
]
const libBody = lib.slice(lib.indexOf('module.exports'), lib.lastIndexOf('}'))
let bBad = 0
for (const [re, label] of BAD) {
  const m = libBody.match(re)
  if (m) { console.log('    ⚠️ lib 函数体出现 ' + label); bBad++ }
}
ok(bBad === 0, 'lib 函数体零外部依赖引用')

/* ── C. 真跑 ── */
sec('C. 真跑（假 require 加载 admin.js + 逐函数调用）')
let realLib = null
try {
  realLib = require(LIB)
} catch (e) { ok(false, 'lib 可被 require：' + e.message) }

if (realLib) {
  const sample = {
    _fmtUptimeText: [1],
    _eventName: ['ADD', null, null],
    _relativeTimeText: [Date.now(), Date.now()],
    _filterCollectionList: [[], 'a'],
    _fmtCollectionSize: [1024],
    _shortGroupId: ['abcdef'],
    noop: [],
    _cmdSourceHintText: ['local', []],
    _mergeCmdSources: [[], []],
    _cmdMatch: [{ name: 'a' }, 'a'],
    _exportISO: [],
    _exportTimestamp: [],
    _typeToIdx: [2],
    _mdKbNewEmptyRow: [],
    _auditCat: ['bot.add'],
    _auditActionLabel: ['command.add'],
    _fmtAuditDetail: [{ appId: '123' }],
  }
  const sandbox = {
    require: (id) => {
      if (id === '../../utils/request') return { call: async () => ({}), isCloudMode: () => true }
      if (id === '../../utils/time') return { fmtCST: (x) => String(x), fmtCSTShort: (x) => String(x) }
      if (id === '../../plugins/index') return { list: () => [] }
      if (id === './admin-data.js') return {}
      if (id === './admin-cmd-modules.js') return []
      if (id === './lib/admin-pure.js') return realLib
      throw new Error('未预期的 require: ' + id)
    },
    Page: (o) => { sandbox.__page = o },
    console: { log: () => {}, warn: () => {}, error: () => {} },
    module: { exports: {} },
    exports: {},
    wx: {},
    getApp: () => ({}),
  }
  try {
    vm.createContext(sandbox)
    new vm.Script(admin, { filename: 'admin.js' }).runInContext(sandbox)
    ok(!!sandbox.__page, 'admin.js 可为 Page() 正常求值（语法/require 路径/顶层代码均无异常）')
  } catch (e) {
    ok(false, 'admin.js 求值失败：' + e.message)
  }
  const page = sandbox.__page || {}
  let same = 0, missing = []
  for (const n of NAMES) {
    if (page[n] === realLib[n] && typeof page[n] === 'function') same++
    else missing.push(n)
  }
  ok(same === NAMES.length, 'Page 上 17 个方法均 === lib 导出（同一函数对象）' + (missing.length ? '；缺: ' + missing.join(',') : ''))

  let callBad = []
  for (const n of NAMES) {
    try {
      const fn = realLib[n]
      if (typeof fn !== 'function') throw new Error('非函数')
      fn.apply(null, sample[n] || [])
    } catch (e) { callBad.push(n + '(' + e.message + ')') }
  }
  ok(callBad.length === 0, '17 个纯函数带参调用均不抛异常' + (callBad.length ? '；异常: ' + callBad.join(' / ') : ''))

  // 抽样行为（锁定搬迁前的实测输出，防实现漂移）
  const now = 1700000000000
  const behavior = [
    [realLib._fmtUptimeText(45) === '45秒', '_fmtUptimeText(45) === "45秒"'],
    [realLib._fmtUptimeText(90000) === '1天1小时', '_fmtUptimeText(90000) === "1天1小时"'],
    [realLib._relativeTimeText(now - 30000, now) === '刚刚', '_relativeTimeText(-30s) === "刚刚"'],
    [realLib._relativeTimeText(now - 3600000, now) === '1 小时前', '_relativeTimeText(-1h) === "1 小时前"'],
    [realLib._fmtCollectionSize(0) === '0B', '_fmtCollectionSize(0) === "0B"'],
    [realLib._fmtCollectionSize(1048576) === '1.00MB', '_fmtCollectionSize(1MB) === "1.00MB"'],
    [realLib._shortGroupId('') === '--', '_shortGroupId("") === "--"'],
    [realLib._cmdMatch({ name: 'Foo' }, 'foo') === true, '_cmdMatch 大小写不敏感命中'],
    [realLib._mdKbNewEmptyRow().length === 4, '_mdKbNewEmptyRow() 返回 4 行'],
    // P2 审计展示层：类别归一 / 标签映射 / detail 紧凑化
    [realLib._auditCat('bot.add') === 'bot' && realLib._auditCat('command.update') === 'command' &&
     realLib._auditCat('menu.clear') === 'menu' && realLib._auditCat('panel.set') === 'panel' &&
     realLib._auditCat('daily.send') === 'push' && realLib._auditCat('weird') === 'other',
     '_auditCat 六类归一（bot/command/menu/panel/push/other）'],
    [realLib._auditActionLabel('command.add') === '新增命令' &&
     realLib._auditActionLabel('daily.send') === '手动推送早报' &&
     realLib._auditActionLabel('no.such') === 'no.such',
     '_auditActionLabel 已知映射 + 未知回退原值（不显示「未知操作」除非真空）'],
    [realLib._fmtAuditDetail({ appId: '123', verified: true }) === 'appId=123 · verified=true',
     '_fmtAuditDetail 紧凑 k=v 串'],
    [realLib._fmtAuditDetail({ list: [1, 2, 3] }) === 'list=3 项', '_fmtAuditDetail 数组取 length'],
    [realLib._fmtAuditDetail({}) === '' && realLib._fmtAuditDetail(null) === '', '_fmtAuditDetail 空 → 空串（wxml 隐藏该行）'],
    [realLib._fmtAuditDetail({ s: 'x'.repeat(60) }).indexOf('…') > 0, '_fmtAuditDetail 超长值截断带省略号'],
  ]
  let behBad = 0
  for (const [cond, msg] of behavior) { if (!cond) { console.log('    ⚠️ ' + msg); behBad++ } }
  ok(behBad === 0, '抽样行为与搬迁前实测一致')
}

/* ── 汇总 ── */
console.log('\n' + (fails === 0 ? '✅ verify-admin-pure：全部通过' : '❌ verify-admin-pure：' + fails + ' 项失败'))
process.exit(fails === 0 ? 0 : 1)
