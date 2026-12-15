/* 定点断言：早报「模块选择器」选中态可辨识度修复是否全部落地，且两页口径不分叉
 *
 * 背景（2026-09-29）：定时任务页（pages/tasks）的早报模块磁贴**选中态太弱** ——
 *   只有一层很淡的紫背景 + 淡描边，在暗色弹窗里几乎看不出「哪个选了」，
 *   用户无法确认已选哪 4 个模块。
 * 改法：对齐「每日早报」子页（pages/subscribe/daily）的「内容模块」选择器：
 *   分类筛选 Tab + 选中 = 紫实底 + 紫描边 + 右上角 ✓ 角标。
 *
 * 🚨 本守卫同时锁两件事：
 *   ① 改动本身落地（Tab / ✓ 角标 / 类名闭环）；
 *   ② 两页口径不分叉（同一视觉两处实现，改其一必然漂移 —— 本项目的经典退化）。
 * 🚨 类名闭环断言必须带「提取数 > 0」前置断言：否则一旦正则失效，
 *   「缺失列表为空」会被当成通过（守卫自身骗人，本项目已有教训）。
 */
const fs = require('fs')
const path = require('path')
const ROOT = path.resolve(__dirname, '..')
const MP = path.join(ROOT, 'miniprogram')

const read = (rel) => fs.readFileSync(path.join(MP, rel), 'utf8')
const stripComments = (s) => s.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '')

let pass = 0, fail = 0
function check(label, cond, detail) {
  if (cond) { pass++; console.log('  ✅ ' + label) }
  else { fail++; console.log('  ❌ ' + label + (detail ? '  → ' + detail : '')) }
}

const tasksJs = read('pages/tasks/tasks.js')
const tasksWxml = stripComments(read('pages/tasks/tasks.wxml'))
const tasksWxss = stripComments(read('pages/tasks/tasks.wxss'))
const dailyWxml = stripComments(read('pages/subscribe/daily/index.wxml'))
const dailyWxss = stripComments(read('pages/subscribe/daily/index.wxss'))

console.log('=== A. 定时任务页 · 选中态可见性 ===')
// A1 选中态必须是「青蓝实底 + 青蓝描边」而不只是淡背景：描边要 3rpx（1rpx 在深色里等于看不见）
check('A1 tasks.wxss 定义 .dm-item.checked 为青蓝实底 + 3rpx 青蓝描边',
  /\.dm-item\.checked\s*\{[^}]*background:\s*rgba\(56,\s*189,\s*248[^)]*\)[^}]*border-color:\s*#38bdf8/.test(tasksWxss) &&
  /\.dm-item\s*\{[^}]*border:\s*3rpx solid transparent/.test(tasksWxss))
// A2 必须有 ✓ 角标，且**只在选中时**出现（恒显=噪声，恒隐=没改）
check('A2 tasks.wxml 选中项带 ✓ 角标（wx:if="{{m.checked}}"）',
  /<view class="dm-check" wx:if="\{\{m\.checked\}\}">✓<\/view>/.test(tasksWxml))
check('A3 tasks.wxss 定义 .dm-check 角标（圆形青蓝底白字）',
  /\.dm-check\s*\{[^}]*position:\s*absolute[^}]*border-radius:\s*50%[^}]*background:\s*#38bdf8/.test(tasksWxss))
// A4 角标压在外侧 ⇒ 必须给网格留白，否则被弹窗的 overflow-y:auto 裁掉（会只剩半个 ✓）
check('A4 .dm-grid 留白容纳外溢角标（padding 8rpx）',
  /\.dm-grid\s*\{[^}]*padding:\s*8rpx 8rpx 0/.test(tasksWxss))
// A5 选中文字提亮 + 长标签可折行（「历史上的今天」这类 6 字标签不能溢出/被裁）
check('A5 选中项文字提亮（.dm-item.checked .dm-name）',
  /\.dm-item\.checked \.dm-name\s*\{[^}]*color:\s*#fff/.test(tasksWxss))
check('A6 .dm-name 在折行兜底清单内（word-break/overflow-wrap）',
  /\.dm-cat-label,\s*\.dm-name,/.test(tasksWxss))
// A7 已选数量必须始终可见（用户要能一眼确认选了几个）
check('A7 标题右侧显示「已选 N 个」', /class="dm-count">已选 \{\{moduleCount\}\} 个/.test(tasksWxml))

console.log('\n=== B. 分类筛选 Tab ===')
check('B1 tasks.wxml 有分类 Tab 行且有激活态',
  /class="dm-tab \{\{activeCategory === item \? 'active' : ''\}\}"/.test(tasksWxml) &&
  /bindtap="switchCategory"/.test(tasksWxml))
check('B2 分类集合由模块数据派生（categoryList = 全部 + 各分组）',
  /categoryList:\s*\['全部'\]\.concat\(groups\.map\(g => g\.category\)\)/.test(tasksJs))
check('B3 只渲染可见分组（visibleGroups）而非全量',
  /wx:for="\{\{visibleGroups\}\}"/.test(tasksWxml) && !/wx:for="\{\{moduleGroups\}\}"/.test(tasksWxml))
check('B4 switchCategory 不改勾选（只动 activeCategory/visibleGroups）',
  (() => {
    const m = tasksJs.match(/switchCategory\(e\)\s*\{[\s\S]*?\n {2}\},/)
    if (!m) return false
    return !/checked|'form\.source\.modules'/.test(m[0])
  })())
// B5 「全部」分类下才显示分组标题（否则单分类 Tab 里重复显示分类名，看着像两级标题）
check('B5 分组标题仅在「全部」下显示',
  /class="dm-cat-label" wx:if="\{\{activeCategory === '全部'\}\}"/.test(tasksWxml))

console.log('\n=== C. 单一刷新入口（防「勾选态漏同步」回归）===')
check('C1 tasks.js 有 _refreshModuleView 统一入口',
  /_refreshModuleView\(modules, pickedKeys\)\s*\{/.test(tasksJs))
check('C2 toggleModule 走统一入口（不再自己 setData 三处）',
  (() => {
    const m = tasksJs.match(/toggleModule\(e\)\s*\{[\s\S]*?\n {2}\},/)
    if (!m) return false
    return /_refreshModuleView\(modules\)/.test(m[0]) && !/setData/.test(m[0])
  })())
check('C3 _applyModules 也走统一入口（两条路径同一出口）',
  (() => {
    const m = tasksJs.match(/_applyModules\(keys\)\s*\{[\s\S]*?\n {2}\},/)
    if (!m) return false
    return /_refreshModuleView\(modules\)/.test(m[0]) && !/setData/.test(m[0])
  })())
check('C4 统一入口一次同步 4 个渲染字段 + 表单值',
  /sourceModules:\s*modules,[\s\S]{0,600}moduleCount:\s*picked\.length,[\s\S]{0,120}'form\.source\.modules':\s*picked/.test(tasksJs))
// C5 当前分类失效时兜底回「全部」（否则渲染空网格 ⇒ 用户以为模块全丢了）
check('C5 分类失效兜底回「全部」',
  /groups\.some\(g => g\.category === cur\)/.test(tasksJs))

console.log('\n=== D. 旧实现必须清干净（防样式残留互相覆盖）===')
check('D1 tasks.wxml 不再使用旧磁贴类 .m-cell/.m-group',
  !/\bm-cell\b|\bm-group\b|\bm-ico\b|\bm-txt\b|\bm-cat\b|\bm-grid\b/.test(tasksWxml))
check('D2 tasks.wxss 不再定义旧磁贴类',
  !/^\.m-(group|cat|grid|cell|ico|txt)\b/m.test(tasksWxss))

console.log('\n=== E. 类名闭环（wxml 用到 ⇒ wxss 必须有定义）===')
// 🚨 提取数 > 0 前置断言：正则写坏时不能「零缺失 = 通过」
const usedClasses = (tasksWxml.match(/class="([^"]*)"/g) || [])
  .map((s) => s.replace(/^class="|"$/g, ''))
  // 🚨 必须先剥模板表达式再按空白切：先切会把 {{a === b}} 切碎，碎片反而更难滤
  .map((s) => s.replace(/\{\{[\s\S]*?\}\}/g, ' '))
  .flatMap((s) => s.split(/\s+/))
  .map((s) => s.trim())
  .filter((s) => s.indexOf('dm-') === 0)
check('E1 从 tasks.wxml 提取到 dm- 类（提取数 > 0 前置断言）',
  usedClasses.length > 0, '实际提取 ' + usedClasses.length + ' 个')
const uniq = Array.from(new Set(usedClasses))
const missing = uniq.filter((c) => !new RegExp('\\.' + c + '(?=[\\s,{:.])').test(tasksWxss))
check('E2 tasks.wxml 用到的每个 dm- 类都在 tasks.wxss 有定义',
  uniq.length > 0 && missing.length === 0, '缺失：' + missing.join(', '))

console.log('\n=== F. 两页口径不分叉（同一视觉两处实现，改其一必漂移）===')
check('F1 两页选中项都带 ✓ 角标',
  /dm-check/.test(tasksWxml) && /class="module-check" wx:if="\{\{item\.checked\}\}">✓<\/view>/.test(dailyWxml))
check('F2 两页选中态都是青蓝实底 + 青蓝描边',
  /\.dm-item\.checked\s*\{[^}]*border-color:\s*#38bdf8/.test(tasksWxss) &&
  /\.module-item\.checked\s*\{[^}]*border-color:\s*#38bdf8/.test(dailyWxss))
check('F3 两页 Tab 激活态同款青蓝渐变',
  /\.dm-tab\.active\s*\{[^}]*linear-gradient\(135deg,\s*#38bdf8,\s*#2563eb\)/.test(tasksWxss) &&
  /\.category-tab\.active\s*\{[^}]*linear-gradient\(135deg,\s*#38bdf8,\s*#2563eb\)/.test(dailyWxss))

console.log('\n=== G. 纯逻辑真跑（注入伪 this，钉住「切分类后勾选丢失」这一类回归）===')
// 正则守卫看不出「切分类把勾选冲掉了」——这类 UI 最易犯、又只在这条链路上暴露，
// 所以把 4 个方法从源码里提取出来真跑（页面对象不 require 得到，只能提取 + 注入伪 this）。
function extractMethod(src, name) {
  const m = new RegExp('\\n {2}' + name + '\\(([^)]*)\\)\\s*\\{').exec(src)
  if (!m) return ''
  const open = src.indexOf('{', m.index)
  let d = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') d++
    else if (src[i] === '}') { d--; if (d === 0) return name + '(' + m[1] + ') ' + src.slice(open, i + 1) }
  }
  return ''
}
function applyPatch(data, patch) {
  for (const k of Object.keys(patch)) {
    if (k.indexOf('.') < 0) { data[k] = patch[k]; continue }
    const parts = k.split('.')
    let cur = data
    for (let i = 0; i < parts.length - 1; i++) { if (!cur[parts[i]]) cur[parts[i]] = {}; cur = cur[parts[i]] }
    cur[parts[parts.length - 1]] = patch[k]
  }
}
const NAMES = ['_applyModules', '_refreshModuleView', 'switchCategory', 'toggleModule']
const bodies = NAMES.map((n) => extractMethod(tasksJs, n))
check('G0 四个方法都从源码提取到（提取数 > 0 前置断言）',
  bodies.length === NAMES.length && bodies.every(Boolean),
  '空提取：' + NAMES.filter((n, i) => !bodies[i]).join(', '))
try {
  const DMOD = require(path.join(MP, 'data/daily-modules.js'))
  const ALL = Object.keys(DMOD.DAILY_MODULES).map((k) => Object.assign({ key: k }, DMOD.DAILY_MODULES[k]))
  const factory = new Function('ALL_MODULES', 'groupByCategory',
    'return { ' + bodies.join(',\n') + ' }')
  const makeCtx = () => {
    const ctx = {
      data: {
        sourceModules: [], moduleGroups: [], moduleCount: 0,
        activeCategory: '全部', categoryList: ['全部'], visibleGroups: [],
        form: { source: { modules: [] } }
      },
      setData(p) { applyPatch(this.data, p) }
    }
    Object.assign(ctx, factory(ALL, DMOD.groupByCategory))
    return ctx
  }
  const pick = (ctx, key) => ctx.switchCategory({ currentTarget: { dataset: { key: key } } })
  const hit = (ctx, key) => ctx.toggleModule({ currentTarget: { dataset: { key: key } } })
  const selOf = (ctx) => ctx.data.form.source.modules.slice().sort().join(',')
  const defs = DMOD.defaultModuleKeys()

  const ctx = makeCtx()
  ctx._applyModules(defs)
  check('G1 应用默认模块 ⇒ 计数 / 表单 / 勾选三处一致',
    ctx.data.moduleCount === defs.length && selOf(ctx) === defs.slice().sort().join(','))
  check('G2 categoryList = 「全部」+ 各分组，且 visibleGroups 覆盖全部分组',
    ctx.data.categoryList[0] === '全部' &&
    ctx.data.categoryList.length === ctx.data.moduleGroups.length + 1 &&
    ctx.data.visibleGroups.length === ctx.data.moduleGroups.length)

  const before = selOf(ctx)
  pick(ctx, '工具')
  check('G3 切分类只改展示：勾选与计数一字不动',
    selOf(ctx) === before && ctx.data.moduleCount === defs.length)
  check('G4 切分类后只渲染该分组',
    ctx.data.visibleGroups.length === 1 && ctx.data.visibleGroups[0].category === '工具')

  hit(ctx, 'countdown')
  check('G5 勾选后计数 +1 且同步进表单',
    ctx.data.moduleCount === defs.length + 1 && ctx.data.form.source.modules.indexOf('countdown') >= 0)
  check('G6 切回「全部」后勾选仍在（跨分类不丢）', (() => {
    pick(ctx, '全部')
    const vis = ctx.data.visibleGroups.reduce((a, g) => a.concat(g.items), [])
    return vis.filter((i) => i.checked).map((i) => i.key).sort().join(',') === selOf(ctx)
  })())

  pick(ctx, '这个分类不存在')
  ctx._applyModules(['date'])
  check('G7 分类失效时兜底回「全部」（绝不渲染空网格）',
    ctx.data.activeCategory === '全部' && ctx.data.visibleGroups.length === ctx.data.moduleGroups.length)
  check('G8 兜底后计数正确（只勾 date）', ctx.data.moduleCount === 1 && selOf(ctx) === 'date')
} catch (e) {
  check('G9 真跑未抛异常', false, (e && e.message) || String(e))
}

/* 汇总 */
const total = pass + fail
console.log('\n' + (fail === 0 ? '✅ 全部通过' : '❌ 存在失败') + ' —— ' + pass + '/' + total)
process.exit(fail === 0 ? 0 : 1)
