// 定点断言：口令页「选择 Slot」弹层（commands.js）—— 回归守卫。
//
// 用法：node scripts/verify-commands-slot-picker.js
//
// 为什么必须自动化（2026-09-27 实战）：
//   现象：弹层恒显示「暂无已保存的模板」，一个 slot 都点不到。
//   根因**不在 UI**，而在数据源选错：
//     · commands.js#loadMdSlots() 用 `md/template_list` 当列表源 —— 它只返回
//       「本人已保存」的模板，新用户恒为空对象 ⇒ 列表恒空；
//     · 后端其实早有 `md/template_known_slots`（= 菜单节点 + 命令库全部命令 +
//       键盘按钮 slot + 本人已保存，实测 329 条），admin.js 口令中心用的就是它。
//   另有两处连带缺陷，修一个不够：
//     · 列表无搜索：329 条铺开无法浏览 ⇒ 必须有关键词过滤；
//     · loadSlotTemplate 缺「默认模板」回退：点未保存过的 slot 只会弹
//       「模板不存在或为空」—— 列表满了却依然点不出东西（admin.js 有第 ② 级取数）。
//   本脚本把这三条写成显式断言，并**从真实源码提取函数真跑**。
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const MP = path.join(ROOT, 'miniprogram')
const CMD_JS = path.join(MP, 'pages', 'commands', 'commands.js')
const CMD_WXML = path.join(MP, 'pages', 'commands', 'commands.wxml')
const CATALOG = path.join(ROOT, 'cloudfunctions', 'qq-bot-api', 'command_catalog.js')

let failures = 0
function check(cond, label) {
  if (cond) { console.log('  OK   ' + label); return true }
  console.log('  FAIL ' + label); failures++; return false
}
const read = (p) => fs.readFileSync(p, 'utf8')

// 防漂移断言只针对**代码**：本模块注释里大量解释「旧写法为什么错」，
// 不剥注释会把解释性文字当成违规命中。
const stripComments = (s) => s.replace(/^[ \t]*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')

// 括号配平提取（对象字面量/嵌套分支会让非贪婪正则在第一个 } 处误截断）
function extractMethod(src, name) {
  const re = new RegExp('(?:^|\\n)[ \\t]*(?:async\\s+)?' + name + '\\s*\\([^)]*\\)\\s*\\{')
  const m = re.exec(src)
  if (!m) throw new Error('未能从源码提取方法 ' + name + '（改了方法定义格式？）')
  const open = src.indexOf('{', m.index)
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(m.index, i + 1) }
  }
  throw new Error('方法 ' + name + ' 括号不闭合')
}

// '  async foo(a) {…}' → 真函数
function toFn(src) {
  const s = src.trim().replace(/^(async\s+)?/, (_, a) => (a || '') + 'function ')
  return new Function('return (' + s + ')')()
}

// 假页面实例：只实现 setData 与 data
function makePage(initial) {
  const page = {
    data: Object.assign({}, initial),
    setData(patch, cb) { Object.assign(this.data, patch); if (cb) cb() }
  }
  return page
}

// 假 wx：记录 toast
function makeWx(log) {
  return { showToast: (o) => log.push(o && o.title), showModal: () => {}, chooseImage: () => {} }
}
const makeLoading = () => ({ show() {}, hide() {}, _t: 0 })

async function main() {
  const rawJs = read(CMD_JS)
  const js = stripComments(rawJs)
  const wxml = read(CMD_WXML)
  const rawWxml = wxml

  // ══════════════════════════════════════════════════════
  console.log('\n① 数据源契约（防漂移：不得回退到 template_list 当列表源）')
  const loadSrc = extractMethod(js, 'loadMdSlots')
  check(/md\/template_known_slots/.test(loadSrc), 'loadMdSlots 调用了「已知 slot 全集」md/template_known_slots')
  check(/md\/template_list/.test(loadSrc), 'loadMdSlots 仍取 template_list（仅用于打「已保存」标）')
  check(/mdSlots:\s*all/.test(loadSrc), 'mdSlots（弹层列表源）取自全集 all，而非 template_list 的 keys')
  check(/mdSlotSavedMap/.test(loadSrc), 'loadMdSlots 产出 mdSlotSavedMap（给已保存的 slot 打标）')
  check(/_applySlotFilter\(\)/.test(loadSrc), 'loadMdSlots 末尾调用 _applySlotFilter() 生成分组')
  check(loadSrc.lastIndexOf('_applySlotFilter()') > loadSrc.indexOf('catch'),
    '_applySlotFilter() 在 try/catch 之外（分组异常不被吞掉、误报成「列表加载失败」）')

  // 反过来：mdSlots 绝不能再被 template_list 的 keys 直接驱动
  check(!/mdSlots:\s*slots\b/.test(js), '不存在「mdSlots: Object.keys(template_list)」式旧写法（回归点）')

  // ══════════════════════════════════════════════════════
  console.log('\n② 后端前提：knownSlots 确有大量可选 slot')
  let catalog = null
  try { catalog = require(CATALOG) } catch (e) { catalog = null }
  if (catalog && typeof catalog.knownSlots === 'function') {
    const known = catalog.knownSlots()
    check(known.length >= 200, 'catalog.knownSlots() 条数 ' + known.length + ' ≥ 200（列表源真的有料）')
    check(known[0] === '帮助' && known[1] === '菜单', '前两项是「帮助」「菜单」（与 admin 口令中心同一份）')
    check(known.indexOf('菜单 花园助手') >= 0, '含「菜单 花园助手」（截图里用户看到的那批）')
    const withSaved = catalog.knownSlots(['菜单 花园助手', '我的自定义模板X'])
    check(withSaved.length === known.length + 1, '已保存项与全集去重（只多出 1 个自定义 slot）')
    check(withSaved[withSaved.length - 1] === '我的自定义模板X', '自定义已保存 slot 追加在末尾（全集里没有的）')
  } else {
    check(false, '无法加载 command_catalog.js（路径变了？）')
  }

  // ══════════════════════════════════════════════════════
  // ══════════════════════════════════════════════════════
  // 分组函数：真源码提取，作为公共依赖供 ③④⑤⑥ 复用
  const filterFn = toFn(extractMethod(js, '_applySlotFilter'))
  // loadMdSlots 内部会调 this._applySlotFilter() —— 假页面必须挂上真实现，
  // 否则会被 loadMdSlots 的 catch 吞掉并伪装成「列表加载失败」。
  const wireFilter = (page) => { page._applySlotFilter = function () { return filterFn.call(this) }; return page }

  console.log('\n③ loadMdSlots 真跑（假 api 驱动）')
  const KNOWN = ['帮助', '菜单', '菜单 花园助手', '菜单 绑定', '菜单 花园游戏', 'ai_chat', '签到', '打卡', 'menu_1', 'menu_2']
  let callLog = []
  const fakeApi = {
    call: async (action) => {
      callLog.push(action)
      if (action === 'md/template_known_slots') return { ok: true, data: KNOWN.slice() }
      if (action === 'md/template_list') {
        return { ok: true, data: { '菜单 绑定': { content: 'x' }, '我的自定义模板X': { content: 'y' } } }
      }
      return { ok: false }
    }
  }
  const pageB = wireFilter(makePage({ mdSlotKeyword: '', mdSlotCmdExpanded: false }))
  // loadMdSlots 体内用自由变量 api（不是 this.api）⇒ 必须注入，再 call(pageB) 绑 this
  const loadFn = new Function('api', 'return (' + loadSrc.trim().replace(/^(async\s+)/, '$1function ') + ')')(fakeApi)
  await loadFn.call(pageB)
  check(callLog.indexOf('md/template_known_slots') >= 0, 'loadMdSlots 真的请求了 md/template_known_slots')
  check(pageB.data.mdSlotTotal === KNOWN.length + 1, 'mdSlotTotal = 全集 10 + 集外自定义 1 = 11')
  check(pageB.data.mdSlotSavedCount === 2, 'mdSlotSavedCount = 2（本人保存过 2 个）')
  check(pageB.data.mdSlots.length === 11, 'mdSlots 长度为 11')
  check(pageB.data.mdSlots[0] === '我的自定义模板X', '集外的已保存 slot 排在最前（便于回点）')
  check(pageB.data.mdSlotSavedMap['菜单 绑定'] === true && pageB.data.mdSlotSavedMap['签到'] === undefined,
    'mdSlotSavedMap 只标已保存的 slot')
  check(pageB.data.mdSlotGroups.length === 3, '生成 3 组（已保存 / 菜单节点 / 命令与按钮）')
  check(pageB.data.mdSlotGroups[0].key === 'saved' && pageB.data.mdSlotGroups[0].count === 2,
    '第 1 组＝已保存（2 个）')
  check(/共 11 个可用 slot/.test(pageB.data.mdSlotHint), 'hint 报告总数：' + pageB.data.mdSlotHint)
  check(pageB.data.mdSlotGroups[0].items.every(i => i.saved === true), '已保存组内每项 saved=true（wxml 据此打标）')

  // ══════════════════════════════════════════════════════
  console.log('\n④ _applySlotFilter 分组与去重')
  const pageC = makePage({
    mdSlotKeyword: '',
    mdSlotCmdExpanded: false,
    mdSlotSavedCount: 1,
    mdSlotSavedMap: { '签到': true },
    mdSlots: ['帮助', '菜单', '菜单 花园助手', '签到', 'ai_chat', 'menu_1']
  })
  filterFn.call(pageC)
  const g = {}
  pageC.data.mdSlotGroups.forEach(x => { g[x.key] = x })
  check(g.saved && g.saved.items.length === 1 && g.saved.items[0].name === '签到', '已保存组只含「签到」')
  check(g.menu.items.map(i => i.name).join(',') === '帮助,菜单,菜单 花园助手', '菜单节点组＝帮助/菜单/菜单 花园助手')
  check(g.cmd.items.map(i => i.name).join(',') === 'ai_chat,menu_1', '命令/按钮组＝其余')
  const allNames = pageC.data.mdSlotGroups.reduce((a, x) => a.concat(x.items.map(i => i.name)), [])
  check(new Set(allNames).size === allNames.length, '同一 slot 不跨组重复出现')
  check(allNames.length === 6, '6 个 slot 全部有归属（已保存项不再落回菜单组）')

  // ══════════════════════════════════════════════════════
  console.log('\n⑤ 搜索过滤')
  const pageD = makePage({
    mdSlotKeyword: '菜单', mdSlotCmdExpanded: false, mdSlotSavedCount: 0,
    mdSlotSavedMap: {}, mdSlots: ['帮助', '菜单', '菜单 花园助手', '菜单 绑定', 'ai_chat']
  })
  filterFn.call(pageD)
  const dNames = pageD.data.mdSlotGroups.reduce((a, x) => a.concat(x.items.map(i => i.name)), [])
  check(dNames.length === 3 && dNames.indexOf('ai_chat') < 0, '关键词「菜单」只命中 3 条含菜单的 slot')
  check(/匹配 3 个/.test(pageD.data.mdSlotHint), 'hint 报告匹配数：' + pageD.data.mdSlotHint)

  const pageE = makePage({
    mdSlotKeyword: 'AI', mdSlotCmdExpanded: false, mdSlotSavedCount: 0,
    mdSlotSavedMap: {}, mdSlots: ['ai_chat', 'AI助手', '签到']
  })
  filterFn.call(pageE)
  const eNames = pageE.data.mdSlotGroups.reduce((a, x) => a.concat(x.items.map(i => i.name)), [])
  check(eNames.length === 2, '英文搜索大小写不敏感（AI 命中 ai_chat + AI助手）')

  const pageF = makePage({
    mdSlotKeyword: 'zzz不存在', mdSlotCmdExpanded: false, mdSlotSavedCount: 0,
    mdSlotSavedMap: {}, mdSlots: ['帮助', '签到']
  })
  filterFn.call(pageF)
  check(pageF.data.mdSlotGroups.length === 0, '无匹配时分组为空')
  check(/无匹配/.test(pageF.data.mdSlotHint), '无匹配时提示换关键词（不是静默空列表）')

  // ══════════════════════════════════════════════════════
  console.log('\n⑥ 折叠：命令组默认只渲染前 30 条')
  const many = []
  for (let i = 0; i < 40; i++) many.push('cmd_' + i)
  const mkPageFold = (expanded, kw) => makePage({
    mdSlotKeyword: kw || '', mdSlotCmdExpanded: expanded, mdSlotSavedCount: 0,
    mdSlotSavedMap: {}, mdSlots: ['帮助'].concat(many)
  })
  const pFold = mkPageFold(false)
  filterFn.call(pFold)
  const cmdG1 = pFold.data.mdSlotGroups.find(x => x.key === 'cmd')
  check(cmdG1.items.length === 30 && cmdG1.more === 10, '默认渲染 30 条、more=10')
  check(cmdG1.canCollapse === false, '未展开时不给「收起」入口')

  const pFold2 = mkPageFold(true)
  filterFn.call(pFold2)
  const cmdG2 = pFold2.data.mdSlotGroups.find(x => x.key === 'cmd')
  check(cmdG2.items.length === 40 && cmdG2.more === 0, '展开后 40 条全出、more=0')
  check(cmdG2.canCollapse === true, '展开后给「收起」入口')

  const pFold3 = mkPageFold(false, 'cmd_')
  filterFn.call(pFold3)
  const cmdG3 = pFold3.data.mdSlotGroups.find(x => x.key === 'cmd')
  check(cmdG3.items.length === 40, '搜索时不折叠（先把命中结果全给用户）')

  // ══════════════════════════════════════════════════════
  console.log('\n⑦ loadSlotTemplate：缺默认模板回退＝列表点不出东西')
  const loadTplSrc = extractMethod(js, 'loadSlotTemplate')
  check(/md\/template_get_default/.test(loadTplSrc), 'loadSlotTemplate 有第 ② 级取数 md/template_get_default')
  check(/isCustom/.test(loadTplSrc), '区分「自定义模板」与「默认模板」')

  const mkLoader = (getRes, defRes) => {
    const log = []
    const api = {
      call: async (action) => (action === 'md/template_get' ? getRes : (action === 'md/template_get_default' ? defRes : { ok: false }))
    }
    const fn = new Function('api', 'loading', 'wx', 'return (' + loadTplSrc.trim().replace(/^(async\s+)/, '$1function ') + ')')
    return { fn: fn(api, makeLoading(), makeWx(log)), log }
  }
  // 场景 A：本人没保存过 → 回退到默认模板（真实菜单卡片）
  const A = mkLoader({ ok: true, data: null }, { ok: true, data: { content: '# 花园助手菜单', keyboard: null } })
  const pageA2 = makePage({ mdContent: '', kbRows: [] })
  await A.fn.call(pageA2, '菜单 花园助手')
  check(pageA2.data.mdContent === '# 花园助手菜单', '未保存过的 slot 也能载入默认内容（编辑起点）')
  check(String(A.log[0]).indexOf('默认模板') >= 0, 'toast 标明「已载入默认模板」')

  // 场景 B：本人保存过 → 用自定义，且不再请求 default
  let askedDefault = false
  const apiB = { call: async (a2) => { if (a2 === 'md/template_get_default') askedDefault = true; return { ok: true, data: { content: '# 我的自定义', keyboard: null } } } }
  const fnB = new Function('api', 'loading', 'wx', 'return (' + loadTplSrc.trim().replace(/^(async\s+)/, '$1function ') + ')')(apiB, makeLoading(), makeWx([]))
  const pageB2 = makePage({ mdContent: '', kbRows: [] })
  await fnB.call(pageB2, '签到')
  check(pageB2.data.mdContent === '# 我的自定义', '已保存的 slot 载入自定义模板')
  check(askedDefault === false, '已有自定义模板时不再多打一次 default 请求（省一次往返）')

  // 场景 C：两级都空 → 明确提示，不静默
  const C = mkLoader({ ok: true, data: null }, { ok: true, data: null })
  const pageC2 = makePage({ mdContent: '', kbRows: [] })
  await C.fn.call(pageC2, '不存在的东西')
  check(C.log.length === 1 && /暂无默认模板/.test(C.log[0]), '两级都空时明确提示「暂无默认模板」')

  // ══════════════════════════════════════════════════════
  console.log('\n⑧ wxml 契约')
  check(/mdSlotGroups/.test(wxml), 'wxml 绑定 mdSlotGroups')
  check(/data-slot="\{\{slot\.name\}\}"/.test(wxml), '列表项 data-slot 绑 slot.name（picker 取值的唯一来源）')
  check(/bindtap="pickSlot"/.test(wxml), '列表项绑 pickSlot')
  check(/bindinput="onMdSlotKeyword"/.test(wxml), '有关键词输入框绑 onMdSlotKeyword')
  check(/bindtap="toggleMdSlotCmdGroup"/.test(wxml), '有「展开其余 N 个」绑 toggleMdSlotCmdGroup')
  check(/slot\.saved/.test(wxml), '已保存项渲染「已保存」标记')
  check(/grp\.more > 0/.test(wxml) && /grp\.canCollapse/.test(wxml), '折叠/收起两个入口都在')
  check(!/暂无已保存的模板/.test(rawWxml), '🔴 回归点：不再出现「暂无已保存的模板」文案')
  check(/保存/.test(wxml) && /删除/.test(wxml), '保存/删除操作栏保留')

  // wxml 绑定的方法必须在 js 里真实存在（含本次新增的三个）
  // 例外：navTo 由 app.js 全局注入到所有 Page（顶部横向导航），不是本页方法。
  const GLOBAL_BOUND = new Set(['navTo'])
  const appJs = read(path.join(MP, 'app.js'))
  check(/this\.navTo\s*=/.test(appJs), 'app.js 仍在全局注入 navTo（白名单不失效）')
  const bound = new Set()
  for (const m of rawWxml.matchAll(/\b(?:bind|catch)[a-zA-Z]*\s*=\s*"([^"{}]+)"/g)) bound.add(m[1])
  const missing = []
  for (const n of bound) {
    if (GLOBAL_BOUND.has(n)) continue
    if (!new RegExp('(?:^|\\n)[ \\t]*(?:async\\s+)?' + n + '\\s*\\(').test(rawJs)) missing.push(n)
  }
  check(missing.length === 0, 'wxml 里 ' + (bound.size - GLOBAL_BOUND.size) + ' 个页面级事件绑定在 js 中都有实现' + (missing.length ? '（缺：' + missing.join(',') + '）' : ''))
  for (const n of ['showSlotList', 'hideSlotList', 'pickSlot', 'loadSlotTemplate', 'onMdSlotKeyword', 'clearMdSlotKeyword', 'toggleMdSlotCmdGroup', '_applySlotFilter', 'onMdSlotName', 'saveAsTemplate', 'deleteCurrentTemplate']) {
    check(new RegExp('(?:^|\\n)[ \\t]*(?:async\\s+)?' + n + '\\s*\\(').test(rawJs), 'commands.js 定义了 ' + n)
  }

  // ══════════════════════════════════════════════════════
  console.log('\n⑨ 打开弹层即刷新（否则保存过的新 slot 要重进页面才出现）')
  const showSrc = extractMethod(js, 'showSlotList')
  check(/showSlotPicker:\s*true/.test(showSrc), 'showSlotList 打开弹层')
  check(/loadMdSlots\(\)/.test(showSrc), 'showSlotList 顺带刷新 slot 列表')
  check(/_applySlotFilter\(\)/.test(showSrc), 'showSlotList 先用本地缓存同步渲染（零等待）')
  check(/正在加载 slot 列表/.test(showSrc), '无缓存时提示「正在加载」而非「暂无可选 slot」（正在加载≠没有）')
  check(/if \(\(this\.data\.mdSlots \|\| \[\]\)\.length\)/.test(showSrc), '无缓存时跳过分组（不闪「共 0 个可用 slot」）')
  check(!/mdKeywordFilter/.test(showSrc), '弹层搜索用独立字段 mdSlotKeyword，不串命令库的 mdKeywordFilter')

  console.log('\n' + (failures ? '❌ 失败 ' + failures + ' 条' : '✅ 全部通过'))
  process.exit(failures ? 1 : 0)
}

main().catch(e => { console.error('脚本异常：', e); process.exit(1) })
