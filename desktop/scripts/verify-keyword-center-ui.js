#!/usr/bin/env node
/**
 * 桌面端「关键词订阅」布局层级 + 配置契约守卫
 * ------------------------------------------------------------------
 * 参照 E:/Desktop/BOTbuddy 小程序/miniprogram/pages/subscribe/keyword/index/index.wxml
 * 钉住桌面端 SubscribeKeyword.page.tsx / keywordConfig.ts / keyword.css 的落地结果。
 *
 * 守卫自身铁律（吃过大亏，别退化）：
 *   · 先断言「提取数 > 0」，再谈内容断言 —— 否则提取器坏了会全绿假通过。
 *   · 注释剔除用逐字符状态机（识别字符串/模板串/块注释），不用裸正则行过滤。
 *   · 自证剔除后代码保有率 ≥60% 且关键 token 未丢，防「剔过头 ⇒ 否定断言恒真」。
 *   · 配置纯函数用 TypeScript transpileModule 转译后在 vm 里**真跑**，不靠正则猜行为。
 *   · 断言窗口不写死字符数：方法窗口按「下一个同级方法」切分。
 *
 * 运行：node desktop/scripts/verify-keyword-center-ui.js
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ts = require('typescript')

const ROOT = path.join(__dirname, '..')
const PROJECT = path.join(__dirname, '..', '..')
const P = (...a) => path.join(ROOT, ...a)
const RP = (...a) => path.join(PROJECT, ...a)
const REF = path.join(__dirname, '..', '..', '..', 'BOTbuddy 小程序', 'miniprogram', 'pages', 'subscribe', 'keyword', 'index', 'index.wxml')

function read(p) { return fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n') }

let pass = 0, fail = 0, skip = 0
const fails = []
function assert(name, cond, detail) {
  if (cond) { pass++; console.log('  [OK] ' + name) }
  else { fail++; fails.push(name + (detail ? ' -> ' + detail : '')); console.log('  [FAIL] ' + name + (detail ? ' -> ' + detail : '')) }
}
function skipIt(name, why) { skip++; console.log('  [SKIP] ' + name + ' (' + why + ')') }

/** 逐字符状态机剔注释：code / line / block / 单引号 / 双引号 / 模板串。 */
function stripComments(src) {
  let out = ''
  let i = 0
  let st = 'code'
  while (i < src.length) {
    const c = src[i], n = src[i + 1]
    if (st === 'code') {
      if (c === '/' && n === '/') { st = 'line'; i += 2; continue }
      if (c === '/' && n === '*') { st = 'block'; i += 2; continue }
      if (c === "'" || c === '"' || c === '`') { st = c === "'" ? 'sq' : (c === '"' ? 'dq' : 'tpl'); out += c; i++; continue }
      out += c; i++; continue
    }
    if (st === 'line') { if (c === '\n') { st = 'code'; out += c } i++; continue }
    if (st === 'block') {
      if (c === '*' && n === '/') { st = 'code'; i += 2; continue }
      if (c === '\n') out += c
      i++; continue
    }
    out += c
    if (c === '\\' && i + 1 < src.length) { out += src[i + 1]; i += 2; continue }
    const q = st === 'sq' ? "'" : (st === 'dq' ? '"' : '`')
    if (c === q) st = 'code'
    i++
  }
  return out
}

/** 方法窗口：从「\n  name(」切到下一个同级方法，绝不写死字符数。 */
function methodWindow(src, name) {
  const plain = src.indexOf('\n  ' + name + '(')
  const asyncAt = src.indexOf('\n  async ' + name + '(')
  const start = plain >= 0 ? plain : asyncAt   // async 方法名前面还有一层前缀
  if (start < 0) return ''
  const rest = src.slice(start + 3)
  const m = /\n  (?:async )?[A-Za-z_][A-Za-z0-9_]*\s*\(/.exec(rest)
  return m ? rest.slice(0, m.index) : rest
}

console.log('\n============ 桌面端关键词订阅 · 布局/配置守卫 ============')

// ══════════ 0. 素材与提取器自证 ══════════
const pageRaw = read(P('src', 'pages', 'subscribe', 'SubscribeKeyword.page.tsx'))
const cfgRaw = read(P('src', 'pages', 'subscribe', 'keywordConfig.ts'))
const cssRaw = read(P('src', 'pages', 'subscribe', 'keyword.css'))
const mainRaw = read(P('src', 'main.tsx'))
const sharedRaw = read(P('src', 'pages', 'subscribe', 'shared.tsx'))
const homeCfgRaw = read(P('src', 'pages', 'subscribe', 'subscribeConfig.ts'))
const homeCssRaw = read(P('src', 'pages', 'subscribe', 'subscribe.css'))
const serverKw = stripComments(read(RP('server', 'src', 'actions', 'keyword.js')))
const page = stripComments(pageRaw)
const cfgSrc = stripComments(cfgRaw)
const cssCode = stripComments(cssRaw)
const renderAt = page.indexOf('render(ctx: any)')
const renderSrc = renderAt >= 0 ? page.slice(renderAt) : ''

console.log('\n-- 0. 提取器自证（防止守卫自己骗自己）')
assert('0.1 页面源码非空', pageRaw.length > 1000, '长度 ' + pageRaw.length)
assert('0.2 剔除注释后仍保有 ≥60% 正文', page.length >= pageRaw.length * 0.6,
  (100 * page.length / pageRaw.length).toFixed(1) + '%')
assert('0.3 区块标记可提取（数量 > 0）', (page.match(/kwc-[a-z0-9-]+/g) || []).length > 0)
assert('0.4 文件头块注释确被剔除（状态机生效）', page.indexOf('层级顺序（与参考 wxml 一致') < 0)
assert('0.5 剔除后关键 token 未丢', ['Page({', 'render(ctx', 'kwc-page', 'keyword_subscribe/config_get']
  .every(t => page.indexOf(t) >= 0))
assert('0.6 render 区块可定位且非空', renderAt >= 0 && renderSrc.length > 1000,
  'renderAt=' + renderAt + ' len=' + renderSrc.length)
assert('0.7 方法窗口提取器自证：能切出 onFilterChange 且不含下一方法',
  methodWindow(page, 'onFilterChange').indexOf('rebuildSubs') >= 0 &&
  methodWindow(page, 'onFilterChange').indexOf('loadTargets') < 0)
assert('0.7b 方法窗口能命中 async 方法（kwPushNow / saveCfg）',
  methodWindow(page, 'kwPushNow').indexOf('filterByPushKind') >= 0 &&
  methodWindow(page, 'saveCfg').indexOf('validCron5') >= 0)
assert('0.8 参考 WXML 可读', fs.existsSync(REF) && fs.readFileSync(REF, 'utf8').length > 1000)

// ══════════ A. 配置模块转译后 vm 真跑 ══════════
console.log('\n-- A. 配置纯函数（TypeScript 转译 + vm 真跑）')
let cfg = null
try {
  const js = ts.transpileModule(cfgRaw, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
  }).outputText
  const exportsObj = {}
  const sandbox = { exports: exportsObj, module: { exports: exportsObj }, console, require }
  vm.runInNewContext(js, sandbox, { filename: 'keywordConfig.ts' })
  cfg = sandbox.module.exports
} catch (e) { cfg = null }
assert('A0 配置模块可转译并在 vm 里真跑', !!cfg && typeof cfg === 'object')
const FN = ['validCron5', 'presetLabelOf', 'parsePlainCron', 'timeFromCron', 'dowLabel', 'dowPrefix',
  'cronFromTime', 'cronLabel', 'effectiveTimeText', 'cronSummary', 'repeatToDow', 'dowToRepeat',
  'parseCronTimeRepeat', 'cronFromTimeRepeat', 'kwScheduleCron', 'cfgIdxOf', 'pushToIdxOf',
  'sourceLabel', 'styleLabel', 'subView', 'filterSubs', 'filterByPushKind', 'tail4',
  'c2cRecency', 'buildC2COptions', 'pushResultSummary']
assert('A0b 26 个纯函数全部导出（先断言提取数 > 0）',
  !!cfg && FN.filter(k => typeof cfg[k] === 'function').length === FN.length,
  cfg ? FN.filter(k => typeof cfg[k] !== 'function').join(',') : 'cfg 为空')

if (cfg) {
  // ── 常量口径 ──
  assert('A1 来源清单 4 项、默认 2 项（与后端 KW_SOURCES 同源）',
    cfg.KW_SOURCES.join(',') === 'sina_news,weibo,baidu_news,zhihu' &&
    cfg.KW_DEFAULT_SOURCES.join(',') === 'sina_news,baidu_news' &&
    serverKw.indexOf("const KW_SOURCES = ['sina_news', 'weibo', 'baidu_news', 'zhihu']") >= 0)
  assert('A2 cron 预设 6 项且末项为 custom 占位',
    cfg.KW_CRON_PRESETS.length === 6 && cfg.KW_CRON_PRESETS[5].key === 'custom' &&
    cfg.KW_CRON_PRESETS[0].cron === '0 8 * * *')
  assert('A3 推送方式三态（group / channel / c2c），弹层与全局同序',
    cfg.KW_PUSH_TOS.map(x => x.val).join(',') === 'group,channel,c2c' &&
    cfg.KW_PUSH_TOS_CFG.map(x => x.val).join(',') === 'group,channel,c2c' &&
    cfg.cfgIdxOf('channel') === 1 && cfg.pushToIdxOf('c2c') === 2)
  assert('A4 星期 UI 顺序周一→周日，cron 编号 [1..6,0]',
    cfg.KW_WEEKDAY_LABELS[0] === '周一' && cfg.KW_WEEKDAY_LABELS[6] === '周日' &&
    cfg.KW_WEEKDAY_CRON_DAYS.join(',') === '1,2,3,4,5,6,0')
  assert('A5 筛选档位基名 3 项（全部 / 频道 / 私聊）',
    cfg.KW_FILTER_BASE.length === 3 && cfg.KW_FILTER_BASE[1].indexOf('频道') >= 0 && cfg.KW_FILTER_BASE[2].indexOf('私聊') >= 0)

  // ── cron 纯函数真跑 ──
  assert('A6 validCron5：合法 5 段判真，4 段 / 非法字符判否',
    cfg.validCron5('0 8 * * *') === true && cfg.validCron5('0 8 * *') === false &&
    cfg.validCron5('abc x * * *') === false && cfg.validCron5('') === false)
  assert('A7 cronFromTime：小时不补零（与预设字符串严格相等）',
    cfg.cronFromTime('8:00') === '0 8 * * *' && cfg.cronFromTime('08:00') === '0 8 * * *' &&
    cfg.presetLabelOf(cfg.cronFromTime('8:00')) === '每天 08:00')
  assert('A8 cronFromTime：整点口径 + 非法输入夹成空串（不写坏调度器）',
    cfg.cronFromTime('13:30') === '0 13 * * *' && cfg.timeFromCron('0 13 * * *') === '13:00' &&
    cfg.cronFromTime('25:00') === '' && cfg.cronFromTime('abc') === '' && cfg.cronFromTime('') === '')
  assert('A9 cronLabel：跟随全局 / 预设 / 工作日 / 复合 cron 原样',
    cfg.cronLabel('') === '跟随全局' && cfg.cronLabel('0 8 * * *') === '每天 08:00' &&
    cfg.cronLabel('0 8 * * 1-5') === '工作日 08:00' && cfg.cronLabel('0 * * * *') === '每小时' &&
    cfg.cronLabel('*/5 * * * *') === '*/5 * * * *')
  assert('A10 effectiveTimeText：跟随全局时写出全局生效时间（不是只甩四个字）',
    cfg.effectiveTimeText('', '0 8 * * *') === '跟随全局 · 每天 08:00' &&
    cfg.effectiveTimeText('0 20 * * *', '0 8 * * *') === '每天 20:00')
  assert('A11 cronSummary：折叠头摘要含总开关 + 全局时间',
    cfg.cronSummary(true, '0 8 * * *') === '已开启 · 每天 08:00' &&
    cfg.cronSummary(false, '0 8 * * *') === '已关闭 · 每天 08:00')
  assert('A12 dowLabel / dowPrefix：工作日 / 周末 / 自定义星期列表',
    cfg.dowLabel('1-5') === '工作日 ' && cfg.dowLabel('6,7') === '周末 ' &&
    cfg.dowLabel('1,3,5') === '周一、周三、周五 ' && cfg.dowLabel('*') === '' &&
    cfg.dowPrefix('1-5') === '工作日 ')
  assert('A13 repeatToDow / dowToRepeat 往返一致，自定义无选中返回空串',
    cfg.repeatToDow(0, []) === '*' && cfg.repeatToDow(1, []) === '1-5' &&
    cfg.repeatToDow(2, []) === '6,7' && cfg.repeatToDow(3, [1, 3, 5]) === '1,3,5' &&
    cfg.repeatToDow(3, []) === '' && cfg.dowToRepeat('1-5').repeat === 1 &&
    cfg.dowToRepeat('6,7').repeat === 2 && cfg.dowToRepeat('1,3,5').repeat === 3 &&
    cfg.dowToRepeat('*').repeat === 0)
  assert('A14 cronFromTimeRepeat / parseCronTimeRepeat 真跑（7 归一成 0）',
    cfg.cronFromTimeRepeat('09:00', 1, []) === '0 9 * * 1-5' &&
    cfg.cronFromTimeRepeat('09:00', 3, [1, 3, 5]) === '0 9 * * 1,3,5' &&
    cfg.cronFromTimeRepeat('09:00', 3, []) === '' &&
    JSON.stringify(cfg.parseCronTimeRepeat('0 9 * * 1-5')) === JSON.stringify({ time: '09:00', repeat: 1, days: [1, 2, 3, 4, 5] }) &&
    cfg.parseCronTimeRepeat('*/5 * * * *') === null)
  assert('A15 parsePlainCron：复杂 cron 不硬解析成整点',
    cfg.parsePlainCron('0 8 * * *') !== null && cfg.parsePlainCron('*/5 * * * *') === null &&
    cfg.parsePlainCron('0 25 * * *') === null)

  // ── c2c 选项 ──
  const u = [
    { id: 'OPENID_AA11', name: '小明', lastTime: 1000000000000 },
    { id: 'OPENID_BB22', name: '', lastTime: 1000000000000 }
  ]
  const opts = cfg.buildC2COptions(u, 1000000000000 + 3600000)
  assert('A16 buildC2COptions：最近用户在前、全部用户与手动输入在后（全部用户绝不放首位）',
    opts.length === 4 && opts[0].openid === 'OPENID_AA11' &&
    opts[2].key === cfg.C2C_ALL_KEY && opts[3].key === cfg.C2C_MANUAL_KEY &&
    opts[0].label.indexOf('尾号 AA11') >= 0 && opts[0].label.indexOf('1 小时前') >= 0)
  const optsEmpty = cfg.buildC2COptions([], 1000000000000)
  assert('A17 无人私聊过时只留「全部用户 + 手动输入」，默认落在手动输入',
    optsEmpty.length === 2 && optsEmpty[0].key === cfg.C2C_MANUAL_KEY &&
    optsEmpty[1].key === cfg.C2C_ALL_KEY)

  // ── 订阅卡片视图映射 ──
  const opt = {
    groups: [{ id: 'G1', name: '一号群' }],
    channels: [{ id: 'C1', name: '公告子频道', label: '花园 / 公告子频道' }],
    globalCron: '0 8 * * *'
  }
  const vGroup = cfg.subView({ id: 's1', pushTo: 'group', groupOpenid: 'G1', keywords: ['暴雨', '台风'], sources: ['sina_news'], style: 'list', cron: '' }, opt)
  const vChan = cfg.subView({ id: 's2', pushTo: 'channel', channelId: 'C1', keywords: ['台风'], sources: ['weibo'], style: 'card', cron: '0 20 * * *' }, opt)
  const vAll = cfg.subView({ id: 's3', pushTo: 'c2c', c2cAll: true, keywords: ['停课'], sources: ['sina_news'], style: 'list', cron: '' }, opt)
  assert('A18 subView：群广播 / 频道 / 私聊全部用户的展示文案各自正确',
    vGroup.whoText === '群广播' && vGroup.pushToText === '群广播' && vGroup.targetText === '一号群' &&
    vGroup.kwText === '暴雨、台风' && vGroup.srcText === '新浪新闻' && vGroup.styleText === '文字列表' &&
    vGroup.timeText === '跟随全局 · 每天 08:00' && vGroup.timeIsGlobal === true &&
    vChan.isChannel === true && vChan.whoText === '频道订阅' && vChan.targetText === '花园 / 公告子频道' &&
    vChan.styleText === '图片卡片' && vChan.timeText === '每天 20:00' && vChan.timeIsGlobal === false &&
    vAll.whoText === '全部用户' && vAll.pushToText === '私聊 · 全部用户')

  // ── 四档筛选（防「选了具体群却仍显示频道订阅」回归）──
  const mapped = [vGroup, vChan, vAll,
    cfg.subView({ id: 's4', pushTo: 'group', groupOpenid: 'G2', keywords: ['雨'], sources: ['sina_news'], cron: '' }, opt),
    cfg.subView({ id: 's5', pushTo: 'c2c', userOpenid: 'U9', keywords: ['晴'], sources: ['sina_news'], cron: '' }, opt)]
  const groups = [{ id: 'G1', name: '一号群' }, { id: 'G2', name: '二号群' }]
  const f0 = cfg.filterSubs(mapped, 0, groups)
  const f1 = cfg.filterSubs(mapped, 1, groups)
  const f2 = cfg.filterSubs(mapped, 2, groups)
  const f3 = cfg.filterSubs(mapped, 3, groups)
  const f4 = cfg.filterSubs(mapped, 4, groups)
  assert('A19 filterSubs：全部档频道置底、频道档只频道、私聊档只私聊',
    f0.length === 5 && f0[4].id === 's2' && f1.length === 1 && f1[0].id === 's2' &&
    f2.length === 2 && f2.every(x => x.pushTo === 'c2c'))
  assert('A20 filterSubs：具体群档只含该群群订阅（不含频道、不含私聊、不含别群）',
    f3.length === 1 && f3[0].id === 's1' && f4.length === 1 && f4[0].id === 's4')

  // ── 一键推送三开关 ──
  assert('A21 filterByPushKind：三开关按订阅自身 pushTo 分类，组合可叠加',
    cfg.filterByPushKind(mapped, true, true, true).length === 5 &&
    cfg.filterByPushKind(mapped, false, true, false).length === 1 &&
    cfg.filterByPushKind(mapped, true, false, false).length === 2 &&
    cfg.filterByPushKind(mapped, false, false, true).length === 2 &&
    cfg.filterByPushKind(mapped, false, false, false).length === 0)

  // ── 结果条聚合 ──
  const r1 = cfg.pushResultSummary(3, 0, 0, [])
  const r2 = cfg.pushResultSummary(2, 1, 0, [])
  const r3 = cfg.pushResultSummary(1, 0, 2, ['小明', '小红'])
  assert('A22 pushResultSummary：全成功 / 部分降级 / 有失败三态如实区分',
    r1.type === 'success' && r2.type === 'degraded' && r3.type === 'fail' &&
    r3.detail.indexOf('小明、小红') >= 0 && r3.title.indexOf('2 失败') >= 0)
  assert('A23 kwScheduleCron：星期写在第 5 段（下标 4），不落进月域',
    cfg.kwScheduleCron('08:00', 0) === '0 8 * * *' &&
    cfg.kwScheduleCron('08:00', 1) === '0 8 * * 1-5' &&
    cfg.kwScheduleCron('20:00', 2) === '0 20 * * 6,7' &&
    cfg.kwScheduleCron('25:00', 1) === '' &&
    cfg.kwScheduleCron('08:00', 1).split(' ')[3] === '*' &&
    cfg.cronLabel(cfg.kwScheduleCron('08:00', 1)) === '工作日 08:00')
}

// ══════════ B. 布局层级 / 事件绑定 ══════════
console.log('\n-- B. 布局层级（与参考 WXML 顺序一致）')
const BLOCKS = [
  ['kwc-header', '① header + 副标题'],
  ['kwc-cfg-head', '③ 全局配置折叠头'],
  ['kwc-cfg-body', '③ 全局配置展开体'],
  ['kwc-card-head', '④ 订阅者列表头 + 添加'],
  ['kwc-empty', '④ 空态'],
  ['kwc-sub-item', '④ 订阅者卡片'],
  ['kwc-seg', '⑤ 一键推送段控'],
  ['kwc-push-go', '⑤ 立即推送 / 设置定时'],
  ['kwc-mask', '⑥ 新增编辑弹层'],
  ['kwc-push-bar', '⑦ 底部结果条']
]
let order = -1, orderOk = true, firstBad = ''
for (const [mark, label] of BLOCKS) {
  const at = renderSrc.indexOf(mark)
  assert('B1 区块存在：' + label, at >= 0, mark)
  if (at <= order) { orderOk = false; if (!firstBad) firstBad = mark }
  order = at
}
assert('B1z 区块顺序严格递增（层级不可调换）', orderOk, firstBad)
assert('B2 折叠头含摘要 + 脏标记 + 箭头（收起也能看见总开关与时间）',
  renderSrc.indexOf('kwc-cfg-summary') >= 0 && renderSrc.indexOf('kwc-cfg-dirty') >= 0 &&
  renderSrc.indexOf('kwc-cfg-arrow') >= 0 && page.indexOf('cronSummary') >= 0)
assert('B3 全局配置设置项齐全：总开关 / 来源 / 三态推送 / 两级频道 / 条数 / cron 预设 / 自定义',
  ['总开关', '抓取来源', '默认推送方式', '默认频道（Guild）', '默认子频道（Channel）',
    '单条最多条目', '推送时间（定时发送）', '自定义时间', '当前生效：']
    .every(t => renderSrc.indexOf(t) >= 0))
assert('B4 全局配置动作：保存配置 / 按定时规则跑一遍 / 新增订阅 都绑定了方法',
  renderSrc.indexOf('ctx.saveCfg') >= 0 && renderSrc.indexOf('ctx.runScheduled') >= 0 &&
  renderSrc.indexOf('ctx.openAdd') >= 0)
assert('B5 订阅者四档筛选 + 说明文字（筛选查看只过滤视图）',
  renderSrc.indexOf('ctx.onFilterChange') >= 0 && renderSrc.indexOf('筛选查看') >= 0 &&
  renderSrc.indexOf('两者互不影响') >= 0 && page.indexOf('KW_FILTER_BASE.concat') >= 0)
assert('B6 订阅卡片信息层：who / 频道 tag / meta / 生效时间 / 关键词 / 开关 / 编辑测试删除',
  ['kwc-sub-name', 'kwc-tag-ch', 'kwc-sub-meta', 'kwc-sub-time', 'kwc-sub-kw',
    'ctx.toggleSub', 'ctx.editSub', 'ctx.testPush', 'ctx.removeSub'].every(t => renderSrc.indexOf(t) >= 0))
assert('B7 一键推送三开关各有 data-kind 且实时计数',
  ['data-kind="group"', 'data-kind="channel"', 'data-kind="c2c"', 'kwFilteredCount', 'kwc-push-go']
    .every(t => renderSrc.indexOf(t) >= 0) &&
  // recomputeKwCount 是内部派生方法（this 调用），不在 render 里绑定
  page.indexOf('recomputeKwCount()') >= 0 && page.indexOf('filterByPushKind(this.data.allSubs') >= 0)
assert('B8 弹层三步分区恰好 3 段（① 推送到哪里 / ② 推什么 / ③ 备注）',
  (renderSrc.match(/kwc-modal-sec/g) || []).length === 3 &&
  renderSrc.indexOf('① 推送到哪里') >= 0 && renderSrc.indexOf('② 推什么') >= 0 &&
  renderSrc.indexOf('③ 备注') >= 0)
assert('B9 弹层目标字段按三态互斥：频道两级 / 私聊对象 / 群 + 成员 OpenID',
  renderSrc.indexOf('目标频道（Guild）') >= 0 && renderSrc.indexOf('私聊对象') >= 0 &&
  renderSrc.indexOf('目标群') >= 0 && renderSrc.indexOf('成员 OpenID（选填）') >= 0 &&
  renderSrc.indexOf('addIsChannel &&') >= 0 && renderSrc.indexOf('addIsC2c &&') >= 0 &&
  renderSrc.indexOf('addIsGroup &&') >= 0)
assert('B10 订阅级推送时间：跟随全局 / 自定义 + 四种重复 + 星期选择',
  ['跟随全局', '自定义时间', '工作日', '周末', '自定义', 'kwc-weekdays', 'addCronPreview']
    .every(t => renderSrc.indexOf(t) >= 0))
assert('B11 抓取探测（只抓不发）保留在「② 推什么」内，逐源给结果',
  renderSrc.indexOf('ctx.probeFetch') >= 0 && renderSrc.indexOf('perSource') >= 0 &&
  renderSrc.indexOf('抓取探测（只抓不发）') >= 0)
assert('B12 结果条三态样式 + 关闭动作',
  renderSrc.indexOf('ctx.dismissPushStatus') >= 0 && renderSrc.indexOf("is-' + ps.type") >= 0 &&
  cssRaw.indexOf('.kwc-push-bar.is-success') >= 0 && cssRaw.indexOf('.kwc-push-bar.is-degraded') >= 0 &&
  cssRaw.indexOf('.kwc-push-bar.is-fail') >= 0)

// ══════════ C. 样式闭环 ══════════
console.log('\n-- C. 样式闭环（.kwc-* 独立命名空间）')
const used = Array.from(new Set((page.match(/kwc-[a-z0-9-]+/g) || []))).sort()
assert('C1 页面用到的类名提取数 > 0', used.length > 20, '提取到 ' + used.length + ' 个')
const missing = used.filter(c => cssRaw.indexOf('.' + c) < 0)
assert('C2 页面每个 .kwc-* 类都有样式定义', missing.length === 0, missing.join(','))
assert('C3 样式不污染其它页面（剔注释后不出现 .subc- / 裸 .card{ / 裸 .tabs{）',
  !/\.subc-/.test(cssCode) && !/\n\.card\s*\{/.test(cssCode) && !/\n\.tabs\s*\{/.test(cssCode))
assert('C4 弹窗 fixed 居中 + 自身滚动（规避「点击无反应 / 黑屏」）',
  /\.kwc-mask\s*\{[^}]*position:\s*fixed/s.test(cssRaw) &&
  /\.kwc-mask\s*\{[^}]*align-items:\s*center/s.test(cssRaw) &&
  /\.kwc-modal\s*\{[^}]*max-height:[^}]*overflow-y:\s*auto/s.test(cssRaw))
assert('C5 结果条 fixed 底部常驻',
  /\.kwc-push-bar\s*\{[^}]*position:\s*fixed/s.test(cssRaw) &&
  /\.kwc-push-bar\s*\{[^}]*bottom:/s.test(cssRaw))
assert('C6 全部颜色走纸语变量，无硬编码十六进制色值（除纯白按钮字色）',
  (cssRaw.match(/#[0-9a-fA-F]{3,8}/g) || []).filter(x => x.toLowerCase() !== '#fffdf8').length === 0)
assert('C7 页面确实 import 了专用样式', page.indexOf("import './keyword.css'") >= 0)

// ══════════ D. 契约与铁律 ══════════
console.log('\n-- D. 后端契约与项目铁律')
const ACTIONS = cfg ? Object.keys(cfg.KW_ACTIONS || {}).map(k => cfg.KW_ACTIONS[k]) : []
assert('D0 action 清单提取数 > 0（先断言提取器没坏）', ACTIONS.length === 9, '提取到 ' + ACTIONS.length)
assert('D1 9 个 action 全部是后端已登记项（页面不调用不存在的接口）',
  ACTIONS.length === 9 && ACTIONS.every(a => serverKw.indexOf("reg('" + a + "'") >= 0),
  ACTIONS.filter(a => serverKw.indexOf("reg('" + a + "'") < 0).join(','))
assert('D2 9 个 action 字面量全部出现在页面源码（双向防漂移）',
  ACTIONS.every(a => page.indexOf("'" + a + "'") >= 0),
  ACTIONS.filter(a => page.indexOf("'" + a + "'") < 0).join(','))
const WRITES = ['config_set', 'add', 'update', 'remove', 'test_push', 'run_scheduled']
assert('D3 6 个写操作一律走 callAuto（与 verify-desktop-p5 同判据）',
  WRITES.every(w => new RegExp("callAuto\\([\\s\\S]{0,120}?'keyword_subscribe/" + w + "'").test(page)),
  WRITES.filter(w => !new RegExp("callAuto\\([\\s\\S]{0,120}?'keyword_subscribe/" + w + "'").test(page)).join(','))
const EMPTY_CATCH = /catch\s*(\([^)]*\))?\s*\{\s*\}/
assert('D3b 空 catch 检测器自证', EMPTY_CATCH.test('try { x() } catch (e) {}') &&
  !EMPTY_CATCH.test('try { x() } catch (e) { say(e.message) }'))
assert('D4 页面无空 catch（不静默吞错）', !EMPTY_CATCH.test(page))
assert('D5 一键推送三开关真实生效：按筛选逐条 test_push，不是「摆开关但后端全量推」',
  methodWindow(page, 'kwPushNow').indexOf('filterByPushKind(') >= 0 &&
  methodWindow(page, 'kwPushNow').indexOf("call('keyword_subscribe/test_push'") >= 0 &&
  methodWindow(page, 'kwPushNow').indexOf('run_scheduled') < 0)
assert('D6 筛选查看只做本地重建（弱网不会出现「下拉换了、列表没变」）',
  methodWindow(page, 'onFilterChange').indexOf('rebuildSubs') >= 0 &&
  methodWindow(page, 'onFilterChange').indexOf('loadSubs(') < 0)
assert('D7 频道目标两级联动的真值存 id、下标只做展示',
  page.indexOf('channelPickerView') >= 0 && page.indexOf("'cfg.pushTargetId'") >= 0 &&
  page.indexOf("'form.addChannelId'") >= 0 && page.indexOf('normalizeChannels') >= 0)
assert('D8 判权不跨函数：页面不碰 ownerUserId / 不回退演示机器人',
  page.indexOf('ownerUserId') < 0 && page.indexOf('bot_demo_1') < 0)
assert('D9 全局配置改动需显式保存，未保存如实标脏（不假装已生效）',
  page.indexOf('cfgDirty') >= 0 && page.indexOf('markDirty') >= 0 &&
  renderSrc.indexOf('kwc-cfg-dirty') >= 0 && page.indexOf("'保存中...'") >= 0)
assert('D10 复杂 cron 编辑回填原样保留，不静默改成「跟随全局」',
  page.indexOf('复杂表达式') >= 0 && page.indexOf('kept ||') >= 0)
assert('D11 非法 cron 拒收（不写坏调度器）',
  page.indexOf('validCron5') >= 0 && methodWindow(page, 'saveCfg').indexOf('5 段标准 cron') >= 0)
assert('D12 「私聊全部用户」扇出未接入时如实提示，不写「已支持」',
  renderSrc.indexOf('暂未接入') >= 0 && serverKw.indexOf('扇出未接入') >= 0)
assert('D13 归属按 botAppId：后端 kwWhere 缺 appId 走 __NO_BOT__ 哨兵',
  serverKw.indexOf('__NO_BOT__') >= 0 && serverKw.indexOf('botAppId: appId') >= 0)
assert('D14 定时推送的星期域由 kwScheduleCron 统一构造（不手拼 parts[3] 月域）',
  methodWindow(page, 'kwSetSchedule').indexOf('kwScheduleCron(') >= 0 &&
  methodWindow(page, 'kwSetSchedule').indexOf('parts[3]') < 0 &&
  page.indexOf('kwScheduleCron(t, Number(this.data.kwRepeatIdx)') >= 0)
assert('D15 频道两级回填用 subs.findIndex(id) 取下标，不用 subNames.indexOf(id)（后者恒 -1）',
  (page.match(/v\.subs\.findIndex\(c => c\.id === v\.channelId\)/g) || []).length === 3 &&
  page.indexOf('subNames.indexOf(v.channelId)') < 0)
assert('D16 子频道列表为空时下拉强制落到占位项（无游离选中值）',
  page.indexOf('cfgChans.length ? (d.cfgSubIndex < 0 ? -1 : d.cfgSubIndex) : -1') >= 0 &&
  page.indexOf('addChans.length ? (f.addSubIndex < 0 ? -1 : f.addSubIndex) : -1') >= 0)

// ══════════ E. 与参考页 / 既有模块对齐 ══════════
console.log('\n-- E. 参考页对齐与既有模块零改动')
if (fs.existsSync(REF)) {
  const ref = read(REF)
  const refMarks = ['kw-config-head', 'kw-config-body', 'kw-card-head', 'kw-sub-item', 'kw-seg', 'kw-mask', 'kw-push-bar']
  let ro = -1, rok = true
  for (const m of refMarks) {
    const at = ref.indexOf(m)
    if (at <= ro) rok = false
    ro = at
  }
  assert('E1 参考 WXML 的 7 个关键区块存在且顺序递增（判据来源可信）',
    ro > 0 && rok, 'last=' + ro)
  assert('E2 参考页的「筛选查看 / 三步弹层 / 三开关 / 结果条」在桌面页都有对应实现',
    ref.indexOf('筛选查看') >= 0 && ref.indexOf('① 推送到哪里') >= 0 &&
    ref.indexOf('kwGroupOn') >= 0 && ref.indexOf('kw-push-bar') >= 0 &&
    renderSrc.indexOf('筛选查看') >= 0 && renderSrc.indexOf('① 推送到哪里') >= 0 &&
    page.indexOf('kwGroupOn') >= 0 && renderSrc.indexOf('kwc-push-bar') >= 0)
} else skipIt('E1/E2 参考页断言', '参考 WXML 不存在')

assert('E3 路由 /subscribe/keyword 仍已注册', mainRaw.indexOf("'/subscribe/keyword'") >= 0)
assert('E4 子导航与候选加载仍复用 shared.tsx，未复制粘贴',
  page.indexOf("import { SubNav } from './shared'") >= 0 && sharedRaw.indexOf('SUB_NAV') >= 0 &&
  sharedRaw.indexOf("'/subscribe/keyword'") >= 0)
assert('E5 订阅中心主页配置与样式保持原样（本轮未改动无关模块）',
  homeCfgRaw.indexOf('export const SUB_ACTIONS') >= 0 &&
  homeCssRaw.indexOf('.subc-page') >= 0 &&
  cssCode.indexOf('.subc-') < 0 && page.indexOf('.subc-') < 0)
assert('E6 与上一轮口径一致：本页 onLoad 不读 query（订阅中心不带目标参数）',
  methodWindow(page, 'onLoad').indexOf('query') < 0 &&
  methodWindow(page, 'onLoad').indexOf('loadAll()') >= 0)

console.log('\n' + '─'.repeat(56))
console.log('共 ' + (pass + fail) + ' 条断言，失败 ' + fail + ' 条，跳过 ' + skip + ' 条')
if (fails.length) { console.log('\n失败清单：'); fails.forEach(f => console.log('  · ' + f)) }
process.exit(fail ? 1 : 0)
