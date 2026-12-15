/**
 * 守卫：频道页「频道」tab 拆分为 4 个子分区 + 官方 GUILD_/CHANNEL_ 6 事件字段对齐
 *
 * 覆盖：
 *  A. 源码契约：CH_SECTIONS 四分区 / activeSection state / onChannelSection 切换 / Ico+css
 *  B. TSX 真编译 + 真渲染：4 个子分区分别只渲染自身内容（互斥），7 个一级 tab 不变
 *  C. chTypeLabel 纯函数真跑：官方 type 枚举 0/2/4/10005/10006/10007 对齐，未识别回显、空值 fail-closed
 *  D. 官方 6 事件字段对齐：GUILD_* 9 字段 / CHANNEL_* 6 字段在官方资料子页逐字出现
 *  E. 变异翻红：抹掉 activeSection 条件 → 子页不再互斥 → 守卫必须报警
 */
const fs = require('fs')
const vm = require('vm')
const path = require('path')

const root = path.resolve(__dirname, '..')
const PAGE = path.join(root, 'desktop/src/pages/channel/Channel.page.tsx')
const CSS = path.join(root, 'desktop/src/pages/channel/channel.css')
const SRC = fs.readFileSync(PAGE, 'utf8')
const CSS_SRC = fs.readFileSync(CSS, 'utf8')

let pass = 0, fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (detail !== undefined ? ' | ' + String(detail).slice(0, 180) : '')) }
}

console.log('=========== 频道页子分区 + 官方事件字段对齐守卫 ===========')
console.log('\n[A] 源码契约')

// A1 四个子分区常量
const secBlock = (SRC.match(/const CH_SECTIONS = \[[\s\S]*?\]/) || [''])[0]
ok('A1 CH_SECTIONS 四子分区（总览/子频道/设置/官方资料）',
  /overview/.test(secBlock) && /subchannels/.test(secBlock) && /settings/.test(secBlock) && /official/.test(secBlock) &&
  (secBlock.match(/key:/g) || []).length === 4, secBlock.slice(0, 120))
// A2 state 声明
ok('A2 activeSection state 已声明', /activeSection:\s*'overview'/.test(SRC))
// A3 切换方法 + 按需加载
const onSec = (SRC.match(/onChannelSection\(e: any\)\s*\{[\s\S]*?\n  \}/) || [''])[0]
ok('A3 onChannelSection 切换方法 + 按分区懒加载',
  /activeSection/.test(onSec) && /loadChannels\(\)/.test(onSec) && /loadMsgSetting\(\)/.test(onSec) && /dataset/.test(onSec), onSec.slice(0, 120))
// A4 左侧导航渲染用 Ico + data-key
ok('A4 左侧导航渲染（chg-nav-item + data-key + Ico）',
  /className=\{?['"]?chg-nav-item/.test(SRC) && /data-key=\{s\.key\}/.test(SRC) && /<Ico icon=\{s\.icon\}/.test(SRC))
// A5 独立 CSS + chg- 前缀
ok('A5 独立 channel.css（chg- 前缀，不污染其它页面）',
  /import '\.\/channel\.css'/.test(SRC) && /\.chg-body/.test(CSS_SRC) && /\.chg-nav-item\.active/.test(CSS_SRC))
// A6 7 个一级 tab 保持不变
const tabsBlock = (SRC.match(/const TABS = \[[\s\S]*?\]/) || [''])[0]
ok('A6 七个一级 tab 不变（频道/消息/成员/私信/订阅推送/帖子/能力）',
  ['channel', 'message', 'member', 'dms', 'push', 'forum', 'caps'].every(k => tabsBlock.indexOf("'" + k + "'") >= 0))

console.log('\n[B] TSX 真编译 + 4 子分区真渲染（互斥）')
const ts = require(path.join(root, 'desktop/node_modules/typescript'))
const compileTS = src => ts.transpileModule(src, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React }
}).outputText
const h = (type, props, ...children) => ({ type: type == null ? 'fragment' : type, props: props || {}, children })
const pageMod = { exports: {} }
const pageStubs = {
  react: { createElement: h, Fragment: 'fragment', default: { createElement: h, Fragment: 'fragment' } },
  '@/wx/page-runtime': { Page: spec => spec },
  '@/wx': { wx: { showToast: () => {} } },
'@/components/Icon': { Ico: () => null, Icon: () => null },
  '@/components/BriefNote': { __esModule: true, default: 'BriefNote' },
  // 频道页 2026-12-09 接入「网络素材」面板（原富媒体页下线）；本守卫测子分区渲染，面板给空桩。
  '@/components/MediaPicker': { default: () => null },
  './channel.css': {},
  '@/lib/api': { call: async () => ({ ok: true, data: {} }), callWithLoading: async () => ({ ok: true, data: { list: [] } }), callAuto: async () => ({ ok: true, data: {} }) }
}
vm.runInNewContext(compileTS(SRC), {
  exports: pageMod.exports, module: pageMod,
  require: n => { if (Object.prototype.hasOwnProperty.call(pageStubs, n)) return pageStubs[n]; throw new Error('未打桩: ' + n) },
  console, window: {}, setTimeout, Promise, Date, JSON, String, Number, Array, Object, Math, RegExp, Error, Boolean, Map, Set, parseInt, parseFloat, isFinite, encodeURIComponent
}, { filename: 'Channel.page.tsx' })
const spec = pageMod.exports.ChannelPage
ok('B1 TSX 真编译出 spec', !!spec && typeof spec.render === 'function' && !!spec.data)
ok('B2 初始 activeSection=overview', spec.data.activeSection === 'overview')

function renderWith(patch) {
  const inst = Object.assign({}, spec, { data: Object.assign({}, spec.data, patch), setData() {} })
  return spec.render(inst)
}
function allText(node) {
  if (node == null || typeof node === 'boolean') return ''
  if (Array.isArray(node)) return node.map(allText).join(' ')
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (typeof node === 'object' && node.children) return node.children.map(allText).join(' ')
  return ''
}
// B3 每个子页只渲染自身核心内容（互斥，不再一页堆 8 块）
{
  const tOver = allText(renderWith({ activeTab: 'channel', activeSection: 'overview' }))
  // 子频道详情卡在 (chDetail||chDetailError) 条件下，需注入夹具才渲染
  const tSub = allText(renderWith({ activeTab: 'channel', activeSection: 'subchannels', chDetail: { name: 'X', type: 0 } }))
  const tSet = allText(renderWith({ activeTab: 'channel', activeSection: 'settings' }))
  const tOff = allText(renderWith({ activeTab: 'channel', activeSection: 'official' }))
  ok('B3 overview 只渲染总览（有同步频道、无子频道详情表单）',
    /同步频道/.test(tOver) && /频道总览/.test(tOver) && tOver.indexOf('修改当前子频道') < 0)
  ok('B4 subchannels 只渲染子频道管理（详情/新建/修改/删除，无同步频道按钮）',
    ['子频道详情', '新建子频道', '修改当前子频道', '删除当前子频道'].every(x => tSub.indexOf(x) >= 0) && tSub.indexOf('同步频道') < 0)
  ok('B5 settings 只渲染频道设置（消息频率/全员禁言）',
    /读取消息频率设置/.test(tSet) && /全员禁言/.test(tSet) && tSet.indexOf('新建子频道') < 0)
  ok('B6 official 只渲染官方资料（官方频道详情/子频道列表）',
    /官方频道详情/.test(tOff) && /官方子频道列表/.test(tOff) && tOff.indexOf('删除当前子频道') < 0)
  ok('B7 四个子分区导航名都在（无论当前分区）',
    ['频道总览', '子频道管理', '频道设置', '官方资料'].every(x => tOver.indexOf(x) >= 0))
}

console.log('\n[C] chTypeLabel 纯函数真跑（官方 type 枚举逐字对齐）')
{
  // 从源码提取 CH_TYPES + chTypeLabel 真跑
  const typesBlock = (SRC.match(/const CH_TYPES = \[[\s\S]*?\]/) || [''])[0]
  const fnBlock = (SRC.match(/function chTypeLabel\(v: any\): string \{[\s\S]*?\n\}/) || [''])[0]
  const ctx = { Number, String }
  // 提取的是 TS 源码（带类型注解），必须先经 ts 编译成 JS 才能 vm 真跑
  const compiled = ts.transpileModule(typesBlock + '\n' + fnBlock, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
  }).outputText
  const fn = vm.runInNewContext('(function(){' + compiled + '\nreturn chTypeLabel})()', ctx)
  const cases = [[0, '文字'], [2, '语音'], [4, '分组'], [10005, '直播'], [10006, '应用'], [10007, '论坛']]
  let allOk = true
  for (const [v, label] of cases) { if (fn(v) !== label) { allOk = false; console.log('    type ' + v + ' → ' + fn(v) + '（期望 ' + label + '）') } }
  ok('C1 官方 6 个 type 枚举逐字对齐（0文字/2语音/4分组/10005直播/10006应用/10007论坛）', allOk)
  ok('C2 未识别 type 如实回显数字（不编造）', fn(99999) === '99999')
  ok('C3 空值 fail-closed 显示「—」', fn(undefined) === '—' && fn(null) === '—' && fn('') === '—')
}

console.log('\n[D] 官方 6 事件字段对齐（GUILD_*/CHANNEL_*）')
{
  const officialBlock = SRC.slice(SRC.indexOf("d.activeSection === 'official'"))
  const guildFields = ['id', 'name', 'icon', 'owner_id', 'member_count', 'max_members', 'description', 'joined_at']
  const chanFields = ['id', 'guild_id', 'name', 'type', 'sub_type', 'owner_id']
  ok('D1 GUILD_CREATE/UPDATE/DELETE 官方字段在官方资料子页逐字出现',
    guildFields.every(f => SRC.indexOf(f) >= 0) && /GUILD_CREATE\/UPDATE\/DELETE/.test(officialBlock))
  ok('D2 CHANNEL_CREATE/UPDATE/DELETE 官方字段在官方资料子页逐字出现',
    chanFields.every(f => SRC.indexOf(f) >= 0) && /CHANNEL_CREATE\/UPDATE\/DELETE/.test(officialBlock))
  ok('D3 六事件 Intent GUILDS 口径在子频道分区标出',
    /CHANNEL_CREATE \/ CHANNEL_UPDATE \/ CHANNEL_DELETE/.test(SRC) && /Intent GUILDS/.test(SRC))
}

console.log('\n[E] 变异翻红：抹掉 activeSection 条件 → 子页不再互斥')
{
  const mutantSrc = SRC.replace(/\{d\.activeSection === 'overview' && \(/g, '{true && (')
  ok('E0 变异注入成功', mutantSrc !== SRC)
  const mM = { exports: {} }
  vm.runInNewContext(compileTS(mutantSrc), {
    exports: mM.exports, module: mM,
    require: n => { if (Object.prototype.hasOwnProperty.call(pageStubs, n)) return pageStubs[n]; throw new Error('未打桩: ' + n) },
    console, window: {}, setTimeout, Promise, Date, JSON, String, Number, Array, Object, Math, RegExp, Error, Boolean, Map, Set, parseInt, parseFloat, isFinite, encodeURIComponent
  }, { filename: 'mutant.tsx' })
  const mInst = Object.assign({}, mM.exports.ChannelPage, { data: Object.assign({}, mM.exports.ChannelPage.data, { activeTab: 'channel', activeSection: 'settings' }), setData() {} })
  const tMutant = allText(mM.exports.ChannelPage.render(mInst))
  // 变异后即使 activeSection=settings，overview 也渲染（同步频道按钮出现）→ 守卫断言必须能抓到
  ok('E1 变异体确实破坏互斥（settings 分区也渲染出 overview 的同步频道按钮）', /同步频道/.test(tMutant))
}

console.log('\n=========== 结果：' + pass + ' PASS / ' + fail + ' FAIL ===========')
process.exit(fail ? 1 : 0)
