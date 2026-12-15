#!/usr/bin/env node
/**
 * 桌面端「订阅中心」布局层级 + 配置契约守卫
 * ------------------------------------------------------------------
 * 参照 E:/Desktop/BOTbuddy 小程序/miniprogram/pages/subscribe/index/index.wxml 的区块层级，
 * 钉住桌面端 Subscribe.page.tsx / subscribeConfig.ts / subscribe.css 的落地结果。
 *
 * 守卫自身铁律（吃过大亏，别退化）：
 *   · 先断言「提取数 > 0」，再谈内容断言 —— 否则提取器坏了会全绿假通过。
 *   · 注释剔除用**逐字符状态机**（识别字符串/模板串/块注释），不用裸正则行过滤：
 *     历史上 `/*` 混在 JSX 文本里曾吞掉后面上百行，守卫集体自判回归。
 *   · 自证剔除后代码保有率 ≥60%，证明剔除器没吞正文。
 *   · 配置纯函数用 TypeScript transpileModule 转译后在 vm 里**真跑**，不拿副本自判、不靠正则猜。
 *   · async 全部 await；断言窗口不写死字符数。
 *
 * 运行：node desktop/scripts/verify-subscribe-center-ui.js
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ts = require('typescript')

const ROOT = path.join(__dirname, '..')
const PROJECT = path.join(__dirname, '..', '..')
const P = (...a) => path.join(ROOT, ...a)
const RP = (...a) => path.join(PROJECT, ...a)
const REF = path.join(__dirname, '..', '..', '..', 'BOTbuddy 小程序', 'miniprogram', 'pages', 'subscribe', 'index', 'index.wxml')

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
    // 字符串内：反斜杠转义连吃两个字符，避免把 \' 当作结束引号
    out += c
    if (c === '\\' && i + 1 < src.length) { out += src[i + 1]; i += 2; continue }
    const q = st === 'sq' ? "'" : (st === 'dq' ? '"' : '`')
    if (c === q) st = 'code'
    i++
  }
  return out
}

console.log('\n============ 桌面端订阅中心 · 布局/配置守卫 ============')

// ══════════ 0. 素材与提取器自证 ══════════
const pageRaw = read(P('src', 'pages', 'subscribe', 'Subscribe.page.tsx'))
const cfgRaw = read(P('src', 'pages', 'subscribe', 'subscribeConfig.ts'))
const cssRaw = read(P('src', 'pages', 'subscribe', 'subscribe.css'))
const sharedRaw = read(P('src', 'pages', 'subscribe', 'shared.tsx'))
const mainRaw = read(P('src', 'main.tsx'))
const slicesRaw = read(P('src', 'lib', 'slices.ts'))
const serverSub = read(RP('server', 'src', 'actions', 'subscribe.js'))
const serverGroup = read(RP('server', 'src', 'actions', 'groups.js'))
const serverChan = read(RP('server', 'src', 'actions', 'channel.js'))

const page = stripComments(pageRaw)
console.log('\n-- 0. 提取器自证（防止守卫自己骗自己）')
assert('0.1 页面源码非空', pageRaw.length > 1000, '长度 ' + pageRaw.length)
assert('0.2 剔除注释后仍保有 ≥60% 正文（剔除器没吞代码）',
  page.length >= pageRaw.length * 0.6,
  (100 * page.length / pageRaw.length).toFixed(1) + '%')
assert('0.3 剔除注释后区块标记仍可提取（数量 > 0）',
  (page.match(/subc-[a-z0-9-]+/g) || []).length > 0)
assert('0.4 页面确实剔掉了文件头块注释（状态机生效）',
  page.indexOf('层级（与参考 wxml 1:1') < 0)

// ══════════ A. 配置模块：转译后 vm 真跑 ══════════
console.log('\n-- A. 配置模块纯函数（TypeScript 转译 → vm 真跑）')
let cfg = null
try {
  const js = ts.transpileModule(cfgRaw, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
  }).outputText
  const exportsObj = {}
  const sandbox = { exports: exportsObj, module: { exports: exportsObj }, console, require }
  vm.runInNewContext(js, sandbox, { filename: 'subscribeConfig.ts' })
  cfg = sandbox.module.exports
} catch (e) { cfg = null }
assert('A0 配置模块可转译并在 vm 里真跑', !!cfg && typeof cfg === 'object')
const FN = ['normalizeChannels', 'channelPickerView', 'extractQuickUid',
  'normalizeQuickUid', 'quickUidError', 'countByType', 'quickFirstMissing', 'mergeDigestTpls']
assert('A0b 8 个纯函数全部导出（先断言提取数 > 0）',
  !!cfg && FN.filter(k => typeof cfg[k] === 'function').length === FN.length,
  cfg ? FN.filter(k => typeof cfg[k] !== 'function').join(',') : 'cfg 为空')

if (cfg) {
  // ① 目标类型 / 页签 / 模板
  // 2026-11-19：QQ私聊(c2c) 目标上线（候选来自 c2c_history），恰为三项；顺序即下拉顺序。
  assert('A1 推送目标恰为「QQ群 / QQ频道 / QQ私聊」三项（c2c 私聊订阅上线后同批更新）',
    cfg.SUB_TARGET_TYPES.length === 3 &&
    cfg.SUB_TARGET_TYPES.map(x => x.value).join(',') === 'group,channel,c2c')
  assert('A2 四个页签；微博带 onlyIfData（存量数据仍可管理、无存量不占位）',
    cfg.SUB_TABS.length === 4 && cfg.SUB_TABS.filter(x => x.onlyIfData).map(x => x.key).join(',') === 'weibo')
  assert('A3 汇总模板 6 项且键与云端 DIGEST_TPLS 同口径',
    cfg.DIGEST_TEMPLATES.length === 6 &&
    cfg.DIGEST_TEMPLATES.map(x => x.key).join(',') === 'plain,card,daily,literary,tech,mini')
  assert('A3b 六个模板键在后端 DIGEST_TPL_META 里都有名字',
    cfg.DIGEST_TEMPLATES.every(t => serverSub.indexOf(t.key) >= 0))

  // ② 页面入口已下线（2026-11-19：与左侧栏重复；导航统一走 SubNav，链接解析在后台管理侧栏）
  assert('A4 入口配置已下线（SUB_FLOW_ENTRIES / SUB_ENTRY_GROUPS 不再存在）',
    cfg.SUB_FLOW_ENTRIES === undefined && cfg.SUB_ENTRY_GROUPS === undefined)
  assert('A4b 页面不再渲染入口块（is-entry / ent-group / openFlow / openEntry 全部移除）',
    page.indexOf('is-entry') < 0 && page.indexOf('subc-ent-group') < 0 &&
    page.indexOf('ctx.openFlow') < 0 && page.indexOf('ctx.openEntry') < 0 &&
    page.indexOf('withTarget') < 0)

  // ③ action 名全部是后端已登记接口，不新增后端
  const backendAll = serverSub + '\n' + serverGroup + '\n' + serverChan
  const subActs = Object.keys(cfg.SUB_ACTIONS).map(k => cfg.SUB_ACTIONS[k])
  assert('A6 action 清单提取数 > 0', subActs.length > 0)
  const missAct = subActs.filter(a => backendAll.indexOf("reg('" + a + "'") < 0)
  assert('A6b 全部 action 在后端已登记（本页不新增后端接口）',
    missAct.length === 0, missAct.join(','))

  // ④ 目标契约：入口带参已随入口块下线；t1 供 quickFirstMissing 真跑用
  const t1 = { type: 'group', id: '群 123', label: '祝桥群' }

  // ⑤ 频道归一化 + 两级联动真跑
  const rawChans = [
    { id: 'g1', name: '频道本体', type: 'guild', guildId: 'G1', guildName: 'G1' },
    { id: 'c1', name: '综合', type: 0, guildId: 'G1', guildName: 'G1' },
    { id: 'c2', name: '论坛', type: 10007, guildId: 'G1', guildName: 'G1' },
    { id: 'c3', name: '语音房', type: 2, guildId: 'G1', guildName: 'G1' },
    { id: 'c4', name: '闲聊', type: '0', guildId: 'G2', guildName: 'G2' },
    { id: 'c4', name: '闲聊重复', type: 0, guildId: 'G2', guildName: 'G2' }
  ]
  const chans = cfg.normalizeChannels(rawChans)
  assert('A8 normalizeChannels 滤掉 Guild 本体 / 不可推类型 / 重复 id',
    chans.length === 3 && chans.map(c => c.id).join(',') === 'c1,c2,c4', chans.map(c => c.id).join(','))
  assert('A8b 形态随类型变化（文字·消息 / 论坛·发帖）且 label 带 Guild 前缀',
    chans[0].typeName === '文字·消息' && chans[1].typeName === '论坛·发帖' &&
    chans[0].label.indexOf('G1 / 综合') === 0)
  const v1 = cfg.channelPickerView(chans, '', '', { autoSoleGuild: false, autoFirst: false })
  assert('A8c 两级第一级列出 2 个 Guild，首项是「选择频道」占位',
    v1.guilds.length === 2 && v1.guildNames[0] === '选择频道')
  const v2 = cfg.channelPickerView(chans, 'G2', '', { autoSoleGuild: true, autoFirst: true })
  assert('A9 选 G2 后子频道只剩 c4，autoFirst 自动带出 c4',
    v2.subs.length === 1 && v2.channelId === 'c4' && v2.guildIndex === 2)
  const v3 = cfg.channelPickerView(chans, 'G1', 'c9', { autoSoleGuild: true, autoFirst: true })
  assert('A9b 失效 channelId 被清空后自动落到该 Guild 第一个子频道',
    v3.channelId === 'c1' && v3.subDisabled === false)
  const inserted = [{ id: 'c0', name: '新子频道', type: 0, guildId: 'G1', guildName: 'G1' }].concat(chans)
  const v4 = cfg.channelPickerView(inserted, 'G1', 'c2', { autoFirst: true })
  assert('A9c 列表前面插入一项后仍按 id 命中 c2（下标会漂移，真值不会）',
    v4.channelId === 'c2' && v4.subNames.indexOf('c2') < 0)

  // ⑥ 剪贴板解析 / UID 校验 / 缺失项 / 计数 / 模板兜底
  assert('A10 B站主页链接 → UID', cfg.extractQuickUid('https://space.bilibili.com/1131457022?spm=1').uid === '1131457022')
  assert('A10b 纯数字（带空格）→ UID 且 type 为空（沿用当前平台）',
    cfg.extractQuickUid('  12345678  ').uid === '12345678' && cfg.extractQuickUid('  12345678  ').type === '')
  assert('A10c 微博链接仍能识别（存量管理路径）', cfg.extractQuickUid('https://weibo.com/u/1234567890').type === 'weibo')
  assert('A10d RSS / 无关文本如实返回，不乱猜',
    cfg.extractQuickUid('https://x.com/rss.xml').isFeed === true && cfg.extractQuickUid('今天天气不错') === null)
  assert('A11 UID 只留数字、超 12 位截断并如实标记',
    cfg.normalizeQuickUid('abc123456789012345').uid === '123456789012' &&
    cfg.normalizeQuickUid('abc123456789012345').truncated === true)
  assert('A11b >11 位给出核对提示，正常 UID 无误报',
    cfg.quickUidError('123456789012') !== '' && cfg.quickUidError('1131457022') === '')
  const baseArgs = { targetType: 'group', target: t1, uid: '1131457022', type: 'bilibili', name: '', groupCount: 1, channelCount: 0 }
  assert('A12 合法入参无缺失项', cfg.quickFirstMissing(baseArgs) === '')
  assert('A12b 无目标 / UID 太短 / 非数字 / 微博缺名称 都给具体原因',
    cfg.quickFirstMissing(Object.assign({}, baseArgs, { target: null })).indexOf('选择目标群') >= 0 &&
    cfg.quickFirstMissing(Object.assign({}, baseArgs, { uid: '12' })).indexOf('位数不足') >= 0 &&
    cfg.quickFirstMissing(Object.assign({}, baseArgs, { uid: 'abcdef' })).indexOf('纯数字') >= 0 &&
    cfg.quickFirstMissing(Object.assign({}, baseArgs, { type: 'weibo', name: '' })).indexOf('请填写博主名称') >= 0)
  assert('A12c 频道目标无候选时给出「同步频道」指引',
    cfg.quickFirstMissing(Object.assign({}, baseArgs, { targetType: 'channel', channelCount: 0 })).indexOf('同步频道') >= 0)
  const rows = [{ type: 'bilibili' }, { type: 'bilibili' }, { type: 'weibo' }, { type: 'wechatMp' }]
  assert('A13 countByType 四种计数正确',
    JSON.stringify(cfg.countByType(rows)) === JSON.stringify({ all: 4, bilibili: 2, weibo: 1, wechatMp: 1 }))
  assert('A13b 云端模板清单为空 / 含未知键时都回落到本地同口径 6 项',
    cfg.mergeDigestTpls([]).length === 6 &&
    cfg.mergeDigestTpls([{ key: 'unknown' }]).length === 6 &&
    cfg.mergeDigestTpls([{ key: 'plain', name: '服务端名' }])[0].name === '服务端名')
}

// ══════════ B. 页面布局层级与绑定（剔注释后的源码） ══════════
console.log('\n-- B. 布局层级 / 事件绑定 / 样式闭环')

/**
 * 只从 render(ctx) 函数体里判层级顺序。
 * 🚨 不能拿整页 indexOf：方法里也会出现 '.subc-kb-card'（滚动定位用），
 *    它比 render 早 → 顺序断言会被自己写的方法骗成 FAIL（守卫自判回归）。
 *    用配平花括号结构化提取，不写死字符窗口。
 */
function extractRenderBody(src) {
  const i = src.indexOf('render(ctx')
  if (i < 0) return ''
  const brace = src.indexOf('{', i)
  if (brace < 0) return ''
  let d = 0
  for (let k = brace; k < src.length; k++) {
    if (src[k] === '{') d++
    else if (src[k] === '}') { d--; if (d === 0) return src.slice(brace, k + 1) }
  }
  return ''
}
const renderBody = extractRenderBody(page)
assert('B0 render 函数体提取成功且首尾区块都在（先断言提取数 > 0）',
  renderBody.length > 2000 && renderBody.indexOf('subc-header') >= 0 && renderBody.indexOf('subc-mask') >= 0,
  '长度 ' + renderBody.length)

const BLOCKS = [
  ['subc-header', '顶部标题 + 添加'],
  ['subc-picker', '推送目标选择器'],
  ['subc-kb-card', '快捷订阅折叠面板'],
  ['subc-tabs', '类型切换页签'],
  ['subc-list', '订阅列表'],
  ['subc-empty', '空状态'],
  ['subc-mask', '弹窗']
]
let cursor = -1
const orderBad = []
for (const [mark, label] of BLOCKS) {
  const at = renderBody.indexOf(mark)
  if (at < 0 || at <= cursor) orderBad.push(label + '(' + mark + ')')
  if (at > cursor) cursor = at
}
assert('B1 七段区块按顺序出现且全部存在（入口块已下线，导航走左侧栏）',
  orderBad.length === 0, orderBad.join(' | '))
assert('B1b 左侧栏五个子页标签齐全（导航统一入口）',
  ['订阅列表', '公众号', '关键词', '定时推送', '每日早报']
    .every(t => sharedRaw.indexOf("label: '" + t + "'") >= 0))
assert('B1c 「+ 添加」只展开面板并滚动，不跳已移除的 add 页',
  page.indexOf("onClick={ctx.openQuickAdd}") >= 0 &&
  page.indexOf("querySelector('.subc-kb-card')") >= 0 &&
  page.indexOf('/subscribe/add') < 0)
assert('B1d 频道目标是「频道 → 子频道」两级、群目标是单级',
  page.indexOf('pickGuild') >= 0 && page.indexOf('pickChannel') >= 0 &&
  page.indexOf('pickTarget') >= 0)
assert('B1e 列表项含启停开关 + 删除 + 文章源修复入口 + 汇总模板入口',
  ['subc-switch', 'ctx.deleteSubscribe', 'ctx.openMpCfg', 'ctx.openDigestTpl']
    .every(k => page.indexOf(k) >= 0))
assert('B1f 两个弹窗各自有保存动作且模板预览走云端同一渲染函数',
  page.indexOf('ctx.saveMpCfg') >= 0 && page.indexOf('ctx.saveDigestTpl') >= 0 &&
  page.indexOf("'subscribe/digest_preview'") >= 0)

// 事件绑定 → spec 方法实现（在剔注释后的源码里找，不靠整页计数）
const handlers = Array.from(new Set(
  Array.from(page.matchAll(/on(?:Click|Change|Error)=\{ctx\.([A-Za-z0-9_]+)\}/g)).map(m => m[1])
))
assert('B2 事件绑定提取数 > 0', handlers.length > 0)
const missHandler = handlers.filter(h => !new RegExp('(?:^|\\n)\\s*(?:async\\s+)?' + h + '\\s*\\(').test(page))
assert('B2b ' + handlers.length + ' 个 ctx.* 事件绑定在 spec 里都有实现（无死按钮）',
  missHandler.length === 0, missHandler.join(','))

// CSS 类覆盖
const clsTokens = Array.from(new Set(
  Array.from(page.matchAll(/subc-[a-z0-9-]+/g)).map(m => m[0])
))
assert('B3 样式类提取数 > 0（且足够覆盖整页）', clsTokens.length >= 30, '实际 ' + clsTokens.length)
const missCls = clsTokens.filter(c => !new RegExp('\\.' + c.replace(/-/g, '\\-') + '[\\s,{:.]').test(cssRaw))
assert('B3b ' + clsTokens.length + ' 个 .subc-* 类在 subscribe.css 里都有定义（漏定义 = 静默无样式）',
  missCls.length === 0, missCls.join(','))
const MODIFIERS = ['is-err', 'is-ok', 'is-busy', 'is-main', 'is-wide', 'is-entry', 'active', 'on']
const missMod = MODIFIERS.filter(m => !new RegExp('\\.' + m + '[\\s,{:.]').test(cssRaw))
assert('B3c 8 个状态修饰类都有样式定义', missMod.length === 0, missMod.join(','))
assert('B3d 页面引入了专用样式且样式走纸语变量（深/亮主题自动跟随）',
  pageRaw.indexOf("import './subscribe.css'") >= 0 &&
  (cssRaw.match(/var\(--/g) || []).length >= 30)
assert('B3e 弹窗 fixed 居中且自身可滚动（杜绝「点击无反应 / 黑屏」）',
  /\.subc-mask\s*\{[^}]*position:\s*fixed[^}]*align-items:\s*center/.test(cssRaw) &&
  /\.subc-modal\s*\{[^}]*max-height:\s*88vh[^}]*overflow-y:\s*auto/.test(cssRaw))

// 参考文件交叉验证（存在才比，不存在不算失败）
if (fs.existsSync(REF)) {
  const ref = read(REF)
  const refBlocks = ['group-picker', 'is-entry', 'ent-group', 'kb-card', 'tab-bar', 'subscribe-list', 'mp-mask', 'tpl-grid']
  let rc = -1
  const refBad = []
  for (const m of refBlocks) {
    const at = ref.indexOf(m)
    if (at < 0 || at <= rc) refBad.push(m)
    if (at > rc) rc = at
  }
  assert('B4 参考 wxml 的 8 个区块本身按同顺序出现（守卫对齐的是真参考）',
    refBad.length === 0, refBad.join(','))
} else skipIt('B4 参考 wxml 交叉验证', '小程序目录不在本机')

// ══════════ C. 接入闭环：路由 / 侧栏 / 目标参数 ══════════
console.log('\n-- C. 现有项目接入闭环')
assert('C1 /subscribe 路由已注册且指向 Subscribe.page',
  mainRaw.indexOf("registerRoute('/subscribe', SubscribePage)") >= 0 &&
  mainRaw.indexOf("@/pages/subscribe/Subscribe.page") >= 0)
assert('C2 侧栏配置里订阅中心为常开主导航',
  slicesRaw.indexOf("subscribe:   { key: 'subscribe'") >= 0 &&
  slicesRaw.indexOf("path: '/subscribe'") >= 0)
const navRoutes = (sharedRaw.match(/path: '(\/subscribe[^']*)'/g) || []).map(s => s.replace(/path: '|'/g, ''))
assert('C3 左侧栏订阅路由提取数 = 5', navRoutes.length === 5, navRoutes.join(','))
const missRoute = navRoutes.filter(r => mainRaw.indexOf("registerRoute('" + r + "'") < 0)
assert('C3b 五个子页路由全部已注册（点了不会白屏）', missRoute.length === 0, missRoute.join(','))
assert('C3c 订阅列表页不再内嵌 /admin/linkparser 入口（后台管理侧栏承载）',
  page.indexOf('/admin/linkparser') < 0)
assert('C4 withTarget 拼的键与 shared.tsx targetFromQuery 读的键一致',
  sharedRaw.indexOf('query.pushTargetType') >= 0 &&
  sharedRaw.indexOf('query.pushTargetId') >= 0 &&
  sharedRaw.indexOf('query.label') >= 0)

// ══════════ D. 安全 / 数据边界 ══════════
console.log('\n-- D. 安全与数据边界')
assert('D1 页面不直连数据库、不回退演示机器人',
  page.indexOf('collection(') < 0 && page.indexOf('bot_demo_1') < 0 && page.indexOf('process.env') < 0)
// 🚨 判据只看代码事实，不看注释文字：page 已剔注释，依赖注释里的说明会假 FAIL。
assert('D2 文章源令牌只上传不回显，且输入框是 password',
  page.indexOf("mpCfgToken: ''") >= 0 && page.indexOf('type="password"') >= 0 &&
  page.indexOf("placeholder={d.mpCfgHasToken ? '已保存过令牌，留空则不改动' : '可留空'}") >= 0)
assert('D3 列表查询只按 pushTargetType + pushTargetId（群/频道不混查）',
  page.indexOf('pushTargetType: t.type, pushTargetId: t.id') >= 0)
// 页面调用点保留字面量（既有 p5 守卫静态核对「读 call / 写 callAuto」）；
// 配置清单反向校验：页面里出现的每个 action 字面量都必须在清单里 ⇒ 两处不会漂移。
const pageActs = Array.from(new Set(
  Array.from(page.matchAll(/'((?:subscribe|group|channel)\/[a-z_]+)'/g)).map(m => m[1])
))
assert('D4 页面 action 字面量提取数 > 0（先自证提取器）',
  pageActs.length >= 10, '实际 ' + pageActs.length)
const allowedActs = cfg ? Object.keys(cfg.SUB_ACTIONS).map(k => cfg.SUB_ACTIONS[k]) : []
const strayActs = pageActs.filter(a => allowedActs.indexOf(a) < 0)
assert('D4b ' + pageActs.length + ' 个页面 action 全部登记在配置清单里（配置 ↔ 实现不漂移）',
  strayActs.length === 0, strayActs.join(','))
assert('D4c 写操作一律 callAuto（失败有 toast，与 p5 守卫同口径）',
  !/(?:^|[^t])\bcall\(\s*'subscribe\/(?:toggle|delete|add_bili|add_weibo|wechatmp_cfg_set|digest_tpl_set)'/.test(page))

console.log('\n===============================================')
if (fail === 0) {
  console.log('[PASS] 全部通过：' + pass + ' 条断言' + (skip ? ' / ' + skip + ' 条 SKIP' : ''))
  process.exit(0)
} else {
  console.log('[FAIL] 失败 ' + fail + ' 条 / 共 ' + (pass + fail) + ' 条')
  fails.forEach(f => console.log('   - ' + f))
  process.exit(1)
}
