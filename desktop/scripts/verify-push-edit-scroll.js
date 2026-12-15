'use strict'
// 守卫：定时内容推送页「编辑」按钮 → 自动把上方编辑卡滚回视口顶部。
//
// 实测现象（2026-11-09 12:22 截图）：任务卡片在页面底部，点「编辑」只把数据载入
//   上方的编辑卡，视口仍停在底部，用户得自己手动上拉才能看见「编辑推送」表单。
// 修法：编辑卡挂稳定锚点 #psh-editor；openEdit 载入数据后延迟一帧（DOM 切成编辑态
//   之后再滚）调用 scrollIntoView({behavior:'smooth', block:'start'})；拿不到锚点或
//   抛错时如实写进状态行，绝不静默吞错；CSS 给 scroll-margin-top 留出顶部呼吸空间。
// 跑法：cd E:/Desktop/BOTbuddy && node desktop/scripts/verify-push-edit-scroll.js

const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ts = require('typescript')

const ROOT = path.join(__dirname, '..', '..')
const R = p => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')
const SRC = {
  page: R('desktop/src/pages/subscribe/SubscribePush.page.tsx'),
  css: R('desktop/src/pages/subscribe/push.css')
}
const compile = (src, removeComments) => ts.transpileModule(src, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020,
    jsx: ts.JsxEmit.React, removeComments: !!removeComments
  }
}).outputText
const stripCssBlockComments = s => s.replace(/\/\*[\s\S]*?\*\//g, '')
const CODE = { page: compile(SRC.page, true), css: stripCssBlockComments(SRC.css) }

let pass = 0, fail = 0
const bad = []
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else {
    fail++; bad.push(name)
    console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra).slice(0, 320)))
  }
}
function section(t) { console.log('\n=== ' + t + ' ===') }
function replaceOnce(src, from, to, label) {
  const i = src.indexOf(from)
  if (i < 0) throw new Error('变异锚点未找到: ' + label)
  if (src.indexOf(from, i + 1) >= 0) throw new Error('变异锚点不唯一: ' + label)
  return src.slice(0, i) + to + src.slice(i + from.length)
}

/* ═══════════ A. 源码契约（先自证没吞代码，再验滚动口径） ═══════════ */
section('A. 源码契约（锚点唯一 / 延迟一帧 / block:start / 失败不吞错）')
ok('A0 交叉自证：注释探针被剔除，关键代码 token 仍在（TS removeComments 没吞代码）',
  SRC.page.indexOf('不让用户手动上拉') >= 0 && CODE.page.indexOf('不让用户手动上拉') < 0 &&
  SRC.css.indexOf('顶部留一点呼吸空间') >= 0 && CODE.css.indexOf('顶部留一点呼吸空间') < 0 &&
  CODE.page.indexOf('scrollToEditor') >= 0 && CODE.page.indexOf('psh-editor') >= 0 &&
  CODE.page.indexOf('scrollIntoView') >= 0 && CODE.css.indexOf('scroll-margin-top') >= 0)

ok('A1 编辑卡有且只有一个稳定锚点 id="psh-editor"',
  (SRC.page.match(/id="psh-editor"/g) || []).length === 1 &&
  (CODE.page.match(/id:\s*"psh-editor"/g) || []).length === 1 &&
  /className="card psh-card" id="psh-editor"/.test(SRC.page))

const openEditAt = SRC.page.indexOf('openEdit(e: any)')
const scrollDefAt = SRC.page.indexOf('scrollToEditor() {', openEditAt)
const toggleAt = SRC.page.indexOf('async toggleTask(e: any)', scrollDefAt)
const openEditBlock = SRC.page.slice(openEditAt, scrollDefAt)
const scrollBlock = SRC.page.slice(scrollDefAt, toggleAt)
ok('A2 openEdit 载入任务数据后真的调用 this.scrollToEditor()',
  openEditAt >= 0 && scrollDefAt > openEditAt && toggleAt > scrollDefAt &&
  openEditBlock.indexOf('editingId: id') >= 0 &&
  openEditBlock.indexOf('this.scrollToEditor()') >= 0)

ok('A3 scrollToEditor 按锚点找编辑卡、平滑滚到视口顶部（不是 center）',
  /document\.getElementById\('psh-editor'\)/.test(scrollBlock) &&
  /scrollIntoView\(\{ behavior: 'smooth', block: 'start' \}\)/.test(scrollBlock) &&
  !/block:\s*'center'/.test(scrollBlock))

ok('A4 setData 同步但 DOM 更新在下一帧 ⇒ 必须延迟滚动（80ms）',
  /setTimeout\(/.test(scrollBlock) && /\}, 80\)/.test(scrollBlock) &&
  (scrollBlock.match(/setTimeout\(/g) || []).length === 1)

ok('A5 拿不到锚点 / DOM 抛错都如实提示，绝不静默吞错',
  (scrollBlock.match(/请手动上拉查看/g) || []).length === 2 &&
  /catch\s*\{/.test(scrollBlock) && /'warn'/.test(scrollBlock) &&
  /if \(!el \|\| typeof el\.scrollIntoView !== 'function'\)/.test(scrollBlock))

ok('A6 #psh-editor 有 scroll-margin-top（顶部留白，编辑区标题不被裁）',
  /#psh-editor\s*\{[^}]*scroll-margin-top:\s*12px/.test(CODE.css))

ok('A7 底部「编辑」按钮仍绑 ctx.openEdit，数据载入链路没被改丢',
  /onClick=\{ctx\.openEdit\}>编辑</.test(SRC.page) &&
  CODE.page.indexOf('openEdit') >= 0)

/* ═══════════ 真编译 + 渲染树 + 控制器公共设施 ═══════════ */
function frontWorld(src, opt) {
  opt = opt || {}
  const calls = [], timers = [], lookups = [], scrolls = []
  const h = (type, props, ...children) => ({ type, props: props || {}, children })
  const fakeEl = { scrollIntoView: o => scrolls.push(o) }
  const m = { exports: {} }
  const stubs = {
    react: { createElement: h, Fragment: 'fragment', default: { createElement: h } },
    '@/components/Icon': { Ico: 'ico', iconNode: () => null },
    '@/wx/page-runtime': { Page: spec => spec },
    '@/wx': { wx: { showModal: async () => ({ confirm: false }), showToast: () => {} } },
    '@/lib/api': {
      // task/list 必须回数组：toggleTask 成功后会真的 loadTasks()，回 {} 会抛 .filter 不是函数
      call: async action => {
        calls.push(action)
        const data = action === 'task/list' ? [] : { modulesMeta: [], templatesMeta: [], cities: [] }
        return { ok: true, data }
      },
      callAuto: async action => { calls.push(action); return { ok: true, ran: true } }
    },
    '@/data/daily-modules': {
      pushCapsuleSources: () => [{ key: 'webSearch', label: '网上搜索', icon: 'search' }],
      taskSourceDef: k => ({ key: k, label: String(k), icon: 'news', desc: '说明', mediaTypes: [{ key: 'image', label: '图片', icon: 'image' }] }),
      PUSH_REPEAT: [{ label: '每天', val: null }, { label: '工作日', val: [1, 2, 3, 4, 5] }, { label: '周末', val: [0, 6] }, { label: '自定义', val: [] }],
      PUSH_COUNTS: [{ label: '3 条', val: 3 }, { label: '5 条', val: 5 }],
      PUSH_WEB_IMG_COUNTS: [{ label: '1 张', val: 1 }, { label: '3 张', val: 3 }],
      WEEK_FULL: ['日', '一', '二', '三', '四', '五', '六'],
      autoReportLabel: () => '早报'
    },
    './shared': {
      SubNav: () => null,
      loadTargetOptions: async () => ({ groups: [], channels: [] }),
      targetFromQuery: () => ({ pushTargetType: 'group', pushTargetId: '' }),
      targetLabelOf: () => '未选择', go: () => {}, fmtTime: () => '11-09 10:00'
    },
    './push.css': {}
  }
  const sb = {
    exports: m.exports, module: m, console,
    require: n => {
      if (Object.prototype.hasOwnProperty.call(stubs, n)) return stubs[n]
      throw new Error('未打桩的模块: ' + n)
    },
    document: {
      getElementById: id => {
        lookups.push(id)
        if (opt.domThrows) throw new Error('DOM 不可用')
        return opt.domMissing ? null : fakeEl
      }
    },
    // 打桩成「只登记不自动执行」：断言延迟参数后由测试手动触发，避免异步竞态假绿
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length },
    Promise, Date, JSON, String, Number, Array, Object, Math, RegExp, Error,
    Boolean, Map, Set, parseInt, parseFloat, isFinite
  }
  vm.runInNewContext(compile(src, false), sb, { filename: 'SubscribePush.page.tsx' })
  return { exports: m.exports, calls, timers, lookups, scrolls }
}
function treeNodes(node, out) {
  out = out || []
  if (node == null || typeof node === 'boolean') return out
  if (Array.isArray(node)) { node.forEach(n => treeNodes(n, out)); return out }
  if (typeof node === 'object' && node.type) { out.push(node); treeNodes(node.children, out) }
  return out
}
function allText(node) {
  if (node == null || typeof node === 'boolean') return ''
  if (Array.isArray(node)) return node.map(allText).join('')
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (typeof node === 'object' && node.children) return allText(node.children)
  return ''
}
const TASK = {
  id: 't1', name: '多媒体推送', hour: 10, minute: 0, weekdays: [],
  source: { type: 'song', keyword: '花好月圆', songs: [] },
  targetGroups: ['g1'], targetChannels: [], targetC2C: [],
  enabled: true, runCount: 4, successCount: 4, failCount: 0,
  timeText: '10:00', repeatText: '每天', summary: '早餐音乐'
}
function ctrl(src, opt, over) {
  const w = frontWorld(src, opt)
  const spec = w.exports.SubscribePushPage
  if (!spec || !spec.render) throw new Error('真编译没拿到 SubscribePushPage spec')
  const data = JSON.parse(JSON.stringify(spec.data))
  Object.assign(data, over || {})
  const inst = Object.assign({}, spec, { data })
  Object.keys(spec).forEach(k => { if (typeof spec[k] === 'function') inst[k] = spec[k].bind(inst) })
  inst.setData = (patch, cb) => {
    Object.keys(patch || {}).forEach(k => {
      if (k.indexOf('form.') === 0) data.form[k.slice(5)] = patch[k]
      else data[k] = patch[k]
    })
    if (cb) cb()
    return data
  }
  return { inst, w }
}
const EDIT_EVENT = { currentTarget: { dataset: { id: 't1' } } }

/* ═══════════ B. TSX 真编译 + 渲染树（上下关系真验） ═══════════ */
section('B. TSX 真编译 + 渲染树')
{
  const w = frontWorld(SRC.page)
  const spec = w.exports.SubscribePushPage
  const data = Object.assign({}, spec.data, { tasks: [TASK], groups: [], channels: [] })
  const ctx = Object.assign({}, spec, { data, setData() {} })
  const nodes = treeNodes(spec.render(ctx))
  const editor = nodes.filter(n => n.props && n.props.id === 'psh-editor')
  const editBtns = nodes.filter(n => n.props && n.props.onClick === ctx.openEdit && allText(n) === '编辑')
  ok('B0 渲染树真拿到节点（前置断言，提取数 > 0）', nodes.length > 50, nodes.length)
  ok('B1 渲染树里编辑卡真带 id="psh-editor"', editor.length === 1)
  ok('B2 底部任务卡的「编辑」按钮真绑 openEdit', editBtns.length === 1)
  ok('B3 编辑卡在渲染树前序中确实位于「编辑」按钮之上（不是靠文案猜）',
    editor.length === 1 && editBtns.length === 1 && nodes.indexOf(editor[0]) < nodes.indexOf(editBtns[0]),
    { editor: nodes.indexOf(editor[0]), btn: nodes.indexOf(editBtns[0]) })
  const editTitle = treeNodes(spec.render(Object.assign({}, ctx, {
    data: Object.assign({}, data, { editingId: 't1' })
  })))
  ok('B4 编辑态标题仍随 editingId 切到「编辑推送」（滚动没破坏编辑态）',
    editTitle.some(n => allText(n) === '编辑推送') && editTitle.some(n => allText(n) === '保存修改'))
}

/* ═══════════ C. 控制器真跑（成功 / 无锚点 / 抛错 / 不误滚） ═══════════ */
section('C. 控制器真跑')
{
  const { inst, w } = ctrl(SRC.page, {}, { tasks: [TASK] })
  inst.openEdit(EDIT_EVENT)
  ok('C1 点「编辑」仍真载入任务数据（滚动只是增强，不改数据契约）',
    inst.data.editingId === 't1' && inst.data.form.name === '多媒体推送' &&
    inst.data.form.hour === '10' && inst.data.form.minute === '00' &&
    inst.data.form.songKw === '花好月圆' && inst.data.showForm === true)
  ok('C2 点「编辑」真排了一个 80ms 的延迟滚动任务',
    w.timers.length === 1 && w.timers[0].ms === 80, w.timers.map(t => t.ms))
  w.timers.forEach(t => t.fn())
  ok('C3 延迟到点后按唯一锚点找到编辑卡', w.lookups.length === 1 && w.lookups[0] === 'psh-editor', w.lookups)
  ok('C4 平滑上拉到视口顶部（behavior:smooth / block:start）',
    w.scrolls.length === 1 && w.scrolls[0].behavior === 'smooth' && w.scrolls[0].block === 'start', w.scrolls)
  ok('C5 成功滚动时不弹「请手动上拉」提示', !/请手动上拉查看/.test(String(inst.data.msg || '')))
}
{
  const { inst, w } = ctrl(SRC.page, { domMissing: true }, { tasks: [TASK] })
  inst.openEdit(EDIT_EVENT); w.timers.forEach(t => t.fn())
  ok('C6 拿不到锚点时如实提示手动上拉，不静默吞错、不假装滚成功',
    /请手动上拉查看/.test(String(inst.data.msg || '')) && inst.data.msgType === 'warn' && w.scrolls.length === 0)
}
{
  const { inst, w } = ctrl(SRC.page, { domThrows: true }, { tasks: [TASK] })
  inst.openEdit(EDIT_EVENT); w.timers.forEach(t => t.fn())
  ok('C7 DOM 抛错时 catch 同样如实提示（不崩、不静默）',
    /请手动上拉查看/.test(String(inst.data.msg || '')) && inst.data.msgType === 'warn')
}
{
  const { inst, w } = ctrl(SRC.page, {}, { tasks: [TASK] })
  inst.toggleTask(EDIT_EVENT)
  ok('C8 点「暂停」等其它操作不会误触发回到编辑区',
    w.timers.filter(t => t.ms === 80).length === 0 && w.lookups.length === 0)
}

/* ═══════════ D. 变异测试（7 组全部翻红） ═══════════ */
section('D. 变异测试（7 组全部翻红）')
let m = 0
function openAndFire(src, opt) {
  const { inst, w } = ctrl(src, opt || {}, { tasks: [TASK] })
  inst.openEdit(EDIT_EVENT)
  w.timers.forEach(t => t.fn())
  return { inst, w }
}
{
  const v = replaceOnce(SRC.page, '    this.scrollToEditor()\n', '', 'M1 去掉自动滚动')
  const { w } = openAndFire(v)
  ok('M1 去掉 this.scrollToEditor() → 无延迟任务 / 无锚点查询 / 无滚动（翻红）',
    w.timers.length === 0 && w.lookups.length === 0 && w.scrolls.length === 0); m++
}
{
  const v = replaceOnce(SRC.page,
    "el.scrollIntoView({ behavior: 'smooth', block: 'start' })",
    "el.scrollIntoView({ behavior: 'smooth', block: 'center' })", 'M2 改成滚到中部')
  const { w } = openAndFire(v)
  ok('M2 block:start 改成 center → 顶部对齐判据翻红',
    w.scrolls.length === 1 && w.scrolls[0].block === 'center'); m++
}
{
  const v = replaceOnce(SRC.page, "document.getElementById('psh-editor')",
    "document.getElementById('psh-tasks')", 'M3 锚点换成列表卡')
  const { w } = openAndFire(v)
  ok('M3 锚点换成别的卡 → 唯一锚点判据翻红',
    w.lookups.length === 1 && w.lookups[0] === 'psh-tasks'); m++
}
{
  const v = replaceOnce(SRC.page, '    }, 80)', '    }, 0)', 'M4 去掉延迟')
  const { w } = openAndFire(v)
  ok('M4 延迟 80ms 改成 0 → 「DOM 更新后再滚」判据翻红',
    w.timers.length === 1 && w.timers[0].ms === 0 && w.scrolls.length === 1); m++
}
{
  const v = replaceOnce(SRC.page, 'id="psh-editor"', 'id="psh-editor-x"', 'M5 改掉锚点 id')
  const w = frontWorld(v)
  const spec = w.exports.SubscribePushPage
  const data = Object.assign({}, spec.data, { tasks: [TASK] })
  const nodes = treeNodes(spec.render(Object.assign({}, spec, { data, setData() {} })))
  ok('M5 编辑卡 id 改掉 → 渲染树找不到锚点（翻红）',
    nodes.filter(n => n.props && n.props.id === 'psh-editor').length === 0); m++
}
{
  const v = replaceOnce(SRC.css, 'scroll-margin-top: 12px', 'scroll-margin-top: 0', 'M6 去掉顶部留白')
  ok('M6 去掉 scroll-margin-top → 顶部留白判据翻红',
    !/#psh-editor\s*\{[^}]*scroll-margin-top:\s*12px/.test(stripCssBlockComments(v))); m++
}
{
  const from = "        if (!el || typeof el.scrollIntoView !== 'function') {\n" +
    "          this.say('编辑内容已载入上方「编辑推送」卡片，请手动上拉查看', 'warn')\n" +
    "          return\n        }"
  const to = "        if (!el || typeof el.scrollIntoView !== 'function') {\n          return\n        }"
  const v = replaceOnce(SRC.page, from, to, 'M7 静默吞错')
  const { inst } = openAndFire(v, { domMissing: true })
  ok('M7 无锚点时静默吞错 → 状态反馈判据翻红（msg 为空）',
    !/请手动上拉查看/.test(String(inst.data.msg || ''))); m++
}
ok('D8 变异组数自证（7 组）', m === 7, m)

console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===')
if (fail) { bad.forEach(b => console.log('   - ' + b)); process.exitCode = 1 }
