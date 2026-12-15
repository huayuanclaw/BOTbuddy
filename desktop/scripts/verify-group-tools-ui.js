'use strict'
// 群工具中心 UI 守卫（静态 + 源码级混合）。
// 所有断言都建立在「先剔注释」后的源码文本上，避免把注释里的词误判成实现。
// 前置断言保证「提取数 > 0」，防止空文件 / 文件缺失导致全绿假象。
// 结尾打印 === N 通过 / M 失败 ===，有失败则 exit(1)。

const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const SRC = path.join(ROOT, 'src')
const FILES = {
  data: path.join(SRC, 'data', 'groupTools.ts'),
  center: path.join(SRC, 'pages', 'group', 'GroupTools.page.tsx'),
  detail: path.join(SRC, 'pages', 'group', 'GroupToolDetail.page.tsx'),
  toolsCss: path.join(SRC, 'pages', 'group', 'group-tools.css'),
  slices: path.join(SRC, 'lib', 'slices.ts'),
}

let pass = 0
let fail = 0
const failures = []
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  [OK] ' + name) }
  else {
    fail++
    const msg = name + (extra ? '  -> ' + extra : '')
    failures.push(msg)
    console.log('  [XX] ' + msg)
  }
}
function has(code, s) { return code.indexOf(s) >= 0 }
function count(code, re) { return (code.match(re) || []).length }

// ── 字符串感知的剔注释状态机（自包含，不依赖其它文件）──
// 只在代码态识别 // 与 /* */；' " ` 字符串内一律原样保留。
function stripComments(src) {
  const s = String(src)
  let out = ''
  let i = 0
  let st = 0 // 0=code 1=' 2=" 3=` 4=// 5=/* */
  const n = s.length
  while (i < n) {
    const c = s[i]
    const c2 = s[i + 1]
    if (st === 0) {
      if (c === '/' && c2 === '/') { st = 4; i += 2; continue }
      if (c === '/' && c2 === '*') { st = 5; i += 2; continue }
      if (c === "'") { st = 1; out += c; i++; continue }
      if (c === '"') { st = 2; out += c; i++; continue }
      if (c === '`') { st = 3; out += c; i++; continue }
      out += c; i++; continue
    }
    if (st === 4) { if (c === '\n') { st = 0; out += c } i++; continue }
    if (st === 5) { if (c === '*' && c2 === '/') { st = 0; i += 2 } else i++; continue }
    if (c === '\\') { out += c + (c2 === undefined ? '' : c2); i += 2; continue }
    if ((st === 1 && c === "'") || (st === 2 && c === '"') || (st === 3 && c === '`')) {
      st = 0; out += c; i++; continue
    }
    out += c; i++
  }
  return out
}

// 提取 export function xxx(...) { ... } 的函数体（花括号计数，字符串已剔注释风险低）
function fnBody(code, name) {
  const re = new RegExp('export function ' + name + '\\s*\\(')
  const m = re.exec(code)
  if (!m) return null
  const open = code.indexOf('{', m.index)
  if (open < 0) return null
  let depth = 0
  for (let i = open; i < code.length; i++) {
    if (code[i] === '{') depth++
    else if (code[i] === '}') { depth--; if (depth === 0) return code.slice(open + 1, i) }
  }
  return null
}

// 合规黑名单：审核已下架的功能名（精确到功能名，避免误伤 detail 文案里的普通词）
const BANNED = ['竞猜下注', '下注', '赔率', '盘口', '打赏', '红包', '匿名悄悄话', '今日话题', '群友互助']

console.log('=== 群工具中心 UI 守卫 ===')

// ─────────────────────────────────────────────────────────
// 0. 读文件 + 剔注释 + 前置断言（防止空文件全绿）
// ─────────────────────────────────────────────────────────
const raw = {}
const code = {}
for (const k of Object.keys(FILES)) {
  ok('[' + k + '] 文件存在', fs.existsSync(FILES[k]), FILES[k])
  raw[k] = fs.existsSync(FILES[k]) ? fs.readFileSync(FILES[k], 'utf8') : ''
  code[k] = stripComments(raw[k])
  ok('[' + k + '] 原始文本非空', raw[k].length > 0, 'len=' + raw[k].length)
  ok('[' + k + '] 剔注释后文本非空', code[k].length > 0, 'len=' + code[k].length)
  const ratio = code[k].length / Math.max(1, raw[k].length)
  ok('[' + k + '] 剔注释自证（剩余 >= 60%）', ratio >= 0.6, Math.round(ratio * 100) + '%')
}

// 分类 / 磁贴 / 元数据 提取（后面所有断言都依赖这些"提取数 > 0"）
const catRe = /\{\s*id:\s*'([^']+)'\s*,\s*name:\s*'[^']+'\s*,\s*icon:/g
const itemRe = /\{\s*id:\s*'([^']+)'\s*,\s*name:\s*'[^']+'\s*,\s*emoji:/g
const starts = []
for (const m of code.data.matchAll(catRe)) starts.push({ i: m.index, type: 'cat', id: m[1] })
for (const m of code.data.matchAll(itemRe)) starts.push({ i: m.index, type: 'item', id: m[1] })
starts.sort((a, b) => a.i - b.i)
const cats = starts.filter(s => s.type === 'cat')
const items = starts.filter(s => s.type === 'item')
starts.forEach((s, k) => { s.body = code.data.slice(s.i, k + 1 < starts.length ? starts[k + 1].i : code.data.length) })
const navMetaCount = count(code.slices, /path:\s*'\//g)

console.log('  -- 前置断言（提取数必须 > 0，否则后续断言全绿无意义）--')
ok('前置：提取到 4 个分类（>0）', cats.length > 0, 'got=' + cats.length)
ok('前置：提取到 23 个磁贴（>0）', items.length > 0, 'got=' + items.length)
ok('前置：NAV_META 提取到条目（>0）', navMetaCount > 0, 'got=' + navMetaCount)

// ─────────────────────────────────────────────────────────
// 1. groupTools.ts：4 分类 / 23 磁贴 / 字段齐全 / 合规
// ─────────────────────────────────────────────────────────
console.log('  -- groupTools.ts 数据 --')
ok('分类数 = 4', cats.length === 4, 'got=' + cats.length)
ok('磁贴数 = 23', items.length === 23, 'got=' + items.length)
ok('导出 GROUP_TOOL_CATEGORIES', has(code.data, 'export const GROUP_TOOL_CATEGORIES'))
ok('导出 ALL_TOOLS', has(code.data, 'export const ALL_TOOLS'))
ok('导出 toolById', /export function toolById/.test(code.data))
ok('导出 toolByCmd', /export function toolByCmd/.test(code.data))
ok('ALL_TOOLS 由 GROUP_TOOL_CATEGORIES 派生（不写死）', /ALL_TOOLS[^=]*=[\s\S]{0,120}GROUP_TOOL_CATEGORIES\.reduce/.test(code.data))
ok('TOOL_TOTAL 由 ALL_TOOLS.length 派生（不写死 23）', /TOOL_TOTAL[^=]*=\s*ALL_TOOLS\.length/.test(code.data))
ok('toolByCmd 支持多别名拆分匹配', /toolByCmd[\s\S]{0,400}split\(/.test(code.data))

// 字段计数：interface 里的 `detail: string` 不匹配 `detail: '`，只数真实字面量
ok('detail 字段 23 个', count(code.data, /detail:\s*'/g) === 23, 'got=' + count(code.data, /detail:\s*'/g))
ok('highlights 字段 23 个', count(code.data, /highlights:\s*\[/g) === 23, 'got=' + count(code.data, /highlights:\s*\[/g))
ok('cmd 字段 23 个', count(code.data, /cmd:\s*'/g) === 23, 'got=' + count(code.data, /cmd:\s*'/g))
ok('path 字段 23 个', count(code.data, /path:\s*'/g) === 23, 'got=' + count(code.data, /path:\s*'/g))
ok('iconClass 字段 23 个', count(code.data, /iconClass:\s*'/g) === 23, 'got=' + count(code.data, /iconClass:\s*'/g))
ok('emoji 字段 23 个', count(code.data, /emoji:\s*'/g) === 23, 'got=' + count(code.data, /emoji:\s*'/g))
ok('action 字段 23 个', count(code.data, /action:\s*null/g) === 23, 'got=' + count(code.data, /action:\s*null/g))
ok('page 字段 23 个', count(code.data, /page:\s*\d/g) === 23, 'got=' + count(code.data, /page:\s*\d/g))
ok('desc 字段 23 个', count(code.data, /desc:\s*'/g) === 23, 'got=' + count(code.data, /desc:\s*'/g))

// 逐磁贴检查字段齐全（不是只数总数）
const REQUIRED_FIELDS = ['detail:', 'highlights:', 'cmd:', 'path:', 'iconClass:', 'action:', 'page:', 'desc:']
for (const f of REQUIRED_FIELDS) {
  ok('每个磁贴都含 ' + f, items.length > 0 && items.every(it => it.body.indexOf(f) >= 0))
}

// 分类 id 与每类数量（8 / 8 / 3 / 4）
const EXPECT_CAT = { interact: 8, manage: 8, data: 3, scheduled: 4 }
for (const id of Object.keys(EXPECT_CAT)) {
  ok('分类 id "' + id + '" 存在', cats.some(c => c.id === id))
}
const catCounts = cats.map((c, k) => {
  const next = cats[k + 1] ? cats[k + 1].i : Infinity
  return { id: c.id, n: items.filter(it => it.i > c.i && it.i < next).length }
})
for (const c of catCounts) {
  ok('分类 "' + c.id + '" 磁贴数 = ' + EXPECT_CAT[c.id], c.n === EXPECT_CAT[c.id], 'got=' + c.n)
}

const bannedInData = BANNED.filter(w => has(code.data, w))
ok('groupTools.ts 合规黑名单零残留', bannedInData.length === 0, bannedInData.join(','))

// ─────────────────────────────────────────────────────────
// 2. GroupTools.page.tsx：门控 / 分类卡 / 弹层 / 三态
// ─────────────────────────────────────────────────────────
console.log('  -- GroupTools.page.tsx 群工具中心 --')
const C = code.center
ok('导出 GroupToolsPage', /export const GroupToolsPage\s*=\s*Page\(/.test(C))
ok('使用 Page({...}) 范式', has(C, 'Page({'))
ok('标题「群工具」', has(C, '<h2') && has(C, '群工具'))
ok('配置完成度「已启用 X / 总数」', has(C, '已启用') && has(C, 'TOOL_TOTAL'))
ok('调 grouptool/state', has(C, "'grouptool/state'"))
ok('调 grouptool/catalog 兜底', has(C, "'grouptool/catalog'"))
ok('调 mybot/check 做 needBot 门控', has(C, "'mybot/check'") && has(C, 'needBot'))
ok('needBot 门控横幅走纸语语义竖条（.gt-notice.is-warn，无行内硬编码色）',
  has(C, 'className="gt-notice is-warn"') && has(C, 'd.needBot') && !has(C, '#e6a23c'))
ok('门控文案引导去「设置」绑定', has(C, '前往「设置」绑定机器人'))
ok('未绑定时禁用配置操作（disabled）', /disabled=\{d\.needBot\}/.test(C))
ok('4 张分类卡 + count 角标', has(C, 'cats.map') && has(C, 'countBadge') && has(C, 'c.items.length'))
ok('分类切换 tabs', has(C, 'className="tabs"') && has(C, "className={'tab '"))
ok('磁贴网格复用 .cards / .card 基类并追加 .gt-* 版式',
  has(C, 'className="cards gt-grid"') && has(C, 'className="card gt-tile"'))
ok('磁贴显示线性图标 / name / desc / cmd（不再是裸 emoji 文本节点）',
  has(C, '<Ico icon={t.emoji}') && has(C, 't.name') && has(C, 't.desc') && has(C, 't.cmd') &&
  !/>\{t\.emoji\}</.test(C))
ok('状态徽标三态「已配置 / 待配置 / 已有模块」', has(C, '已配置') && has(C, '待配置') && has(C, '已有模块'))
ok('详情弹层：detail 全文', has(C, 'detail.detail'))
ok('详情弹层：highlights 列表', has(C, 'detail.highlights.map'))
ok('详情弹层：群内指令', has(C, '群内指令') && has(C, 'detail.cmd'))
ok('详情弹层：状态', has(C, 'ctx.statusOf(detail.id)'))
ok('详情弹层：打开设置按钮', has(C, '打开设置'))
ok('打开设置跳 /group/tool?id=', has(C, "'/group/tool?id='"))
ok('详情弹层：复制指令按钮', has(C, '复制指令'))
ok('复制指令用 wx.setClipboardData', has(C, 'setClipboardData'))
ok('剪贴板不可用时降级提示', has(C, '请手动复制') && has(C, 'fallback'))
ok('刷新按钮重新拉数据', has(C, '刷新') && has(C, 'reload()'))
ok('三态之一：加载中', has(C, '加载中'))
ok('三态之一：失败如实显示', has(C, '接口不可用') && has(C, 'd.error'))
ok('三态之一：空态', has(C, '暂无磁贴'))
ok('状态取不到显示 0 并注明未加载', has(C, '未加载') && /stateLoaded\s*\?\s*d\.enabled\s*:\s*0/.test(C))
ok('返回群管理链接 /group', has(C, "'/group'") && has(C, '返回群管理'))
const bannedInCenter = BANNED.filter(w => has(C, w))
ok('GroupTools.page.tsx 合规黑名单零残留', bannedInCenter.length === 0, bannedInCenter.join(','))

// ── 纸语风格 / 线性图标（2026-11-06：群工具页并入软件统一设计系统）──
// 🚨 本段位于第 3 段之前，详情页源码请用 code.detail，别引用后面才声明的 D（TDZ）。
const G = code.toolsCss
const DT = code.detail
ok('两页都引入 group-tools.css',
  has(C, "import './group-tools.css'") && has(DT, "import './group-tools.css'"))
ok('group-tools.css 存在且含完整 .gt-* 命名空间',
  G.length > 3000 && ['gt-mask', 'gt-dialog', 'gt-grid', 'gt-tile', 'gt-cat', 'gt-kv', 'gt-dialog-foot']
    .every(k => has(G, '.' + k)))
ok('中心页零硬编码主题色（深色弹层 / 微信绿 / Element 橙绝迹）',
  ['#1c1c33', '#e8e8f0', '#07c160', '#e6a23c', 'rgba(7,193,96'].every(s => !has(C, s)))
ok('详情弹层改用 .gt-mask / .gt-dialog，彻底删除 MASK/BOX 内联对象',
  has(C, 'className="gt-mask"') && has(C, 'className="gt-dialog"') &&
  !has(C, 'style={MASK}') && !has(C, 'style={BOX}') && !has(C, 'const MASK'))
ok('五个图标位全部走 Ico（分类卡 / 页签 / 磁贴 / 弹层 / 详情页）',
  has(C, '<Ico icon={c.icon} size={17} />') && has(C, '<Ico icon={c.icon} size={13} />') &&
  has(C, '<Ico icon={t.emoji} size={17} />') && has(C, '<Ico icon={detail.emoji} size={21} />') &&
  has(DT, '<Ico icon={tool.emoji} size={21} />'))
ok('无裸 emoji 文本节点（t.emoji / detail.emoji / tool.emoji 都只作 icon 属性）',
  !/>\{t\.emoji\}</.test(C) && !/>\{detail\.emoji\}</.test(C) && !/>\{tool\.emoji\}</.test(DT))
ok('状态徽标「待配置」为中性，不再套错误红 .badge.bad',
  has(C, "s === ST_MODULE ? 'warn' : ''") && !/: 'bad'/.test(C))
ok('界面不再展示小程序内部 fc-* 类名',
  !has(C, 't.iconClass') && !has(DT, 'tool.iconClass'))
ok('桌面端如实标「原小程序页面」，不再写「小程序路径：」',
  has(C, '原小程序页面') && has(DT, '原小程序页面') &&
  !has(C, '小程序路径：') && !has(DT, '小程序路径：'))
ok('group-tools.css 零 hex 硬编码色，rgba 只用于遮罩（真解析后再判）',
  !/#[0-9a-fA-F]{3,8}\b/.test(G) && count(G, /rgba?\(/g) === 1 &&
  /\.gt-mask\s*\{[\s\S]{0,260}rgba\(0,\s*0,\s*0,\s*\.46\)/.test(G))

// ─────────────────────────────────────────────────────────
// 3. GroupToolDetail.page.tsx：配置表单 / 试运行 / 交互记录
// ─────────────────────────────────────────────────────────
console.log('  -- GroupToolDetail.page.tsx 通用配置页 --')
const D = code.detail
ok('导出 GroupToolDetailPage', /export const GroupToolDetailPage\s*=\s*Page\(/.test(D))
ok('按 id 查工具（toolById / GROUP_TOOL_CATEGORIES）', has(D, 'toolById') && has(D, 'GROUP_TOOL_CATEGORIES'))
ok('onLoad(query) 取 id', /onLoad\(query/.test(D))
ok('找不到显示明确错误', has(D, '未找到工具'))
ok('读配置 grouptool/config_get', has(D, "'grouptool/config_get'"))
ok('保存配置 grouptool/config_set', has(D, "'grouptool/config_set'"))
ok('配置表单用 .field / .input', has(D, 'className="field"') && has(D, 'className="input"'))
ok('表单支持文本/数字/开关/下拉四种类型', has(D, "'text'") && has(D, "'number'") && has(D, "'switch'") && has(D, "'select'"))
ok('保存回显服务端 clamp 结果', /clamp/.test(D))
ok('保存回显服务端拒绝结果', has(D, '服务端拒绝的字段'))
ok('保存用服务端回包覆盖表单（体现 clamp 后真值）', /serverConfig/.test(D))
ok('列出该工具所有 cmd（cmdList 拆分多别名）', has(D, 'cmdList') && has(D, 'split('))
ok('群内指令区 + 试运行按钮', has(D, '群内指令') && has(D, '试运行'))
ok('试运行调 grouptool/dispatch', has(D, "'grouptool/dispatch'"))
ok('试运行如实展示返回 content', has(D, 'content') && has(D, 'dispatchResult.content'))
ok('未实现时显示 note，不许假成功', has(D, '未实现') && has(D, 'note') && has(D, 'implemented'))
ok('交互记录调 grouptool/logs', has(D, "'grouptool/logs'"))
ok('交互记录区展示流水', has(D, '交互记录') && has(D, 'className="grid"'))
ok('清空按钮调 grouptool/logs_clear', has(D, "'grouptool/logs_clear'") && has(D, '清空'))
ok('返回群工具中心 /group/tools', has(D, "'/group/tools'"))
const bannedInDetail = BANNED.filter(w => has(D, w))
ok('GroupToolDetail.page.tsx 合规黑名单零残留', bannedInDetail.length === 0, bannedInDetail.join(','))

// ─────────────────────────────────────────────────────────
// 4. slices.ts：3 个桩已落地 + NAV_META + 真过滤
// ─────────────────────────────────────────────────────────
console.log('  -- slices.ts 三个桩 + 元数据 --')
const S = code.slices
ok('导出 NAV_META', /export const NAV_META/.test(S))
ok('导出 BASE_NAV_PAGES 且同源派生', /export const BASE_NAV_PAGES[^=]*=\s*Object\.values\(NAV_META\)/.test(S))
// P9 新增 /content「内容维护」常开导航项：19 → 20。计数随功能演进同步更新，
// 但「每项都有 key / path」的严格等式不变，不许靠放宽判据换绿。
ok('NAV_META 覆盖 20 项（原有 19 项 + P9 内容维护）', navMetaCount === 20, 'got=' + navMetaCount)
// 全文件 `key:'` 计数会把 slices.ts 里其它元数据对象的 key 一起算进来（现已 24 个），
// 属于计数口径过期，不是导航项缺 key。改为只在 NAV_META 块内统计，判据更严。
const navBlock = (S.match(/export const NAV_META[\s\S]*?\n\}/) || [''])[0]
ok('前置：NAV_META 块提取成功（提取数 > 0）', navBlock.length > 1000, navBlock.length)
const navKeys = count(navBlock, /key:\s*'/g)
ok('NAV_META 每项都有 key（块内 key 数 = path 数 = 20）',
  navKeys === 20 && navKeys === count(navBlock, /path:\s*'\//g), 'got=' + navKeys)
ok('P9 内容维护导航项：/content 常开可见（locked + primary）',
  /content:\s*\{[^\n]*path:\s*'\/content'[^\n]*tier:\s*'primary'[^\n]*locked:\s*true/.test(navBlock))
const botCount = count(S, /requiresBot:\s*true/g)
ok('requiresBot 项数量 > 0', botCount > 0, 'got=' + botCount)
ok('requiresBot 项数量 = 13（小程序口径）', botCount === 13, 'got=' + botCount)
ok('badgeKey 元数据存在（pendingEvents / unreadCount）', has(S, 'pendingEvents') && has(S, 'unreadCount'))
ok('导出 getSliceByRoute', /export function getSliceByRoute/.test(S))
ok('导出 resolveEnabled', /export function resolveEnabled/.test(S))
ok('导出 sliceNavPages', /export function sliceNavPages/.test(S))
ok('导出 navRequiresBot', /export function navRequiresBot/.test(S))
ok('navRequiresBot 复用 getSliceByRoute', /function navRequiresBot[\s\S]{0,200}getSliceByRoute\(/.test(S))

// 三个桩不再成立（状态机剔注释后按函数体匹配）
const gb = fnBody(S, 'getSliceByRoute')
const rb = fnBody(S, 'resolveEnabled')
const sb = fnBody(S, 'sliceNavPages')
ok('getSliceByRoute 函数体已提取', !!gb)
ok('getSliceByRoute 不再是「return null」桩', !!gb && gb.trim() !== 'return null' && !/\breturn\s+null\b/.test(gb))
ok('getSliceByRoute 真查 NAV_META', !!gb && has(gb, 'NAV_META'))
ok('resolveEnabled 函数体已提取', !!rb)
ok('resolveEnabled 不再是「return userEnabled || {}」桩', !!rb && !/return\s+userEnabled\s*\|\|\s*\{\}/.test(rb))
ok('resolveEnabled 真过滤（filter）', !!rb && (has(rb, 'filter') || has(rb, 'isEnabled')))
ok('sliceNavPages 函数体已提取', !!sb)
ok('sliceNavPages 不再是「return pages」桩', !!sb && gb !== sb && !/\breturn\s+pages\b/.test(sb))
ok('sliceNavPages 真过滤（filter）', !!sb && has(sb, 'filter'))
ok('源码不含裸 return null 桩语句', !/\breturn\s+null\b/.test(S))
ok('源码不含裸 return pages 桩语句', !/\breturn\s+pages\b/.test(S))

// 真过滤三要素 + 向后兼容
ok('过滤逻辑涉及 enabledSlices', has(S, 'enabledSlices'))
ok('过滤逻辑涉及 locked', has(S, 'meta.locked'))
ok('过滤逻辑涉及 hidden', has(S, 'meta.hidden'))
ok('resolveEnabled 参数可省略（pages?）', /function resolveEnabled\s*\(\s*pages\?:/.test(S))
ok('sliceNavPages 参数可省略（pagesOrEnabled?）', /function sliceNavPages\s*\(\s*pagesOrEnabled\?:/.test(S))
ok('无参时以 BASE_NAV_PAGES 为默认（返回全部 19 项）', /Array\.isArray\(pages\)\s*\?\s*pages\s*:\s*BASE_NAV_PAGES/.test(S) || /let list[^=]*=\s*BASE_NAV_PAGES/.test(S))
const bannedInSlices = BANNED.filter(w => has(S, w))
ok('slices.ts 合规黑名单零残留', bannedInSlices.length === 0, bannedInSlices.join(','))

// ─────────────────────────────────────────────────────────
// 结论
// ─────────────────────────────────────────────────────────
console.log('')
if (failures.length) {
  console.log('失败明细：')
  failures.forEach(f => console.log('  - ' + f))
}
console.log('=== ' + pass + ' 通过 / ' + fail + ' 失败 ===')
if (fail > 0) process.exit(1)
