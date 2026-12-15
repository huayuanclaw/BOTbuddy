'use strict'
/**
 * 守卫：定时推送「创建推送」必须有可见反馈 + 名称有默认值（2026-12-10）
 * ─────────────────────────────────────────────────────────────────────
 * 用户诉求：「勾选了这个（在线插件 5 项），创建推送不行，检测错误」。
 *
 * 真机取证（隔离实例 + CDP，真实后端）：
 *   · 勾选 5 个在线插件本身是生效的（已选 9/44，5 个点亮）；
 *   · 点「创建推送」时名称默认是空串 ⇒ 校验直接 return，只把文案写进页面顶部的
 *     `.psh-msg` 横幅；本页很长（44 个模块 + 预览面板），用户在底部点按钮时
 *     完全看不到 ⇒ 表现就是「按钮点了没反应」；
 *   · 填了名称后又被「请选择推送目标」拦下（目标默认也不选），同样是看不见的提示。
 *
 * 本守卫真跑（不是正则猜）：
 *   A 源码契约：默认名 / toast + 滚动 / 每个校验分支定位字段 / 锚点 id / CSS 口径
 *   B 页面真跑：onLoad 填默认名；空名称与空目标都被拦且不落库；齐了才 task/create；
 *              成功滚到「已创建的推送」；在线插件超 4 个当场警告
 *   C 变异：去掉默认名 / 去掉 toast / 去掉字段定位 ⇒ 对应判据必须翻红
 *
 * 运行：node scripts/verify-push-create-feedback.js   （退出码 0 = 全通过）
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ts = require(path.join(path.resolve(__dirname, '..'), 'desktop', 'node_modules', 'typescript'))

const ROOT = path.resolve(__dirname, '..')
const R = p => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')
const pageRaw = R('desktop/src/pages/subscribe/SubscribePush.page.tsx')
const cssRaw = R('desktop/src/pages/subscribe/push.css')

let pass = 0, fail = 0
const fails = []
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; fails.push(name); console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra).slice(0, 260))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

// ════════════════ A. 源码契约 ════════════════
section('A. 源码契约')
ok('A1 源码读到且非空', pageRaw.length > 20000 && cssRaw.length > 8000, { page: pageRaw.length, css: cssRaw.length })
ok('A2 有默认名 helper，且 onLoad / resetForm 都会填（空名称不再必踩）',
  /function defaultNameOf\(/.test(pageRaw) &&
  /if \(!String\(this\.data\.form\.name \|\| ''\)\.trim\(\)\)[\s\S]{0,120}defaultNameOf/.test(pageRaw) &&
  /resetForm\(\)[\s\S]{0,200}defaultNameOf/.test(pageRaw))
ok('A3 say() 走全局 toast（与 callAuto 同一通道），失败类还会滚动提示条',
  /say\(text: string, type = 'info'\)[\s\S]{0,900}__botUI[\s\S]{0,200}ui\.toast\(\{ title: t/.test(pageRaw) &&
  /type === 'error' \|\| type === 'warn'[\s\S]{0,220}scrollIntoView/.test(pageRaw))
ok('A4 save() 每个校验分支都定位到具体控件（markFieldErr）',
  /markFieldErr\(sel: string\)/.test(pageRaw) &&
  (pageRaw.match(/markFieldErr\('/g) || []).length >= 7,
  (pageRaw.match(/markFieldErr\('/g) || []).length)
ok('A5 渲染锚点齐全：提示条 id、目标 select data-field、任务列表 id',
  /id="psh-msg"/.test(pageRaw) && /data-field="target"/.test(pageRaw) && /id="psh-tasks"/.test(pageRaw))
ok('A6 在线插件超上限有当场提示 + 计数标记',
  /sa > SA_LIMIT/.test(pageRaw) && /单次最多真查/.test(pageRaw) &&
  /psh-mods-count' \+ \(saSel > SA_LIMIT/.test(pageRaw))
ok('A7 CSS：提示条 sticky / 警告态 / 字段高亮，且无硬编码色值',
  /\.psh-msg \{[\s\S]{0,400}position: sticky/.test(cssRaw) &&
  /\.psh-msg\.is-warn/.test(cssRaw) &&
  /\.is-field-err/.test(cssRaw) &&
  !/#([0-9a-fA-F]{3,8})\b/.test(cssRaw) && !/rgba?\(/.test(cssRaw))

// ════════════════ B. 页面真跑 ════════════════
section('B. 页面真跑（ts.transpileModule → vm）')

function compile(src) {
  return ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React }
  }).outputText
}

// 极简 DOM/UI 桩：记录 toast、scrollIntoView、classList 操作
function makeHarness(source) {
  const TOASTS = []
  const SCROLLS = []
  const CLASSES = {}
  const els = {}
  function fakeEl(key) {
    if (els[key]) return els[key]
    const classes = new Set()
    CLASSES[key] = classes
    els[key] = {
      key,
      className: '',
      classList: {
        add: c => classes.add(c),
        remove: c => classes.delete(c),
        contains: c => classes.has(c)
      },
      scrollIntoView: () => SCROLLS.push(key),
      focus: () => { },
      value: ''
    }
    return els[key]
  }
  const API_CALLS = []
  let API_HANDLER = async () => ({ ok: true, data: {} })
  const stubs = {
    react: { createElement: () => null, Fragment: 'fragment', default: { createElement: () => null } },
'@/components/Icon': { Ico: () => null, iconNode: () => null },
    '@/components/BriefNote': { __esModule: true, default: 'BriefNote' },
    '@/wx/page-runtime': { Page: s => s },
    '@/wx': { wx: { showModal: async () => ({ confirm: false }) } },
    '@/lib/api': {
      call: async (action, payload) => { API_CALLS.push({ action, payload }); return API_HANDLER(action, payload) },
      callAuto: async (action, payload) => { API_CALLS.push({ action, payload }); return API_HANDLER(action, payload) }
    },
    '@/data/daily-modules': {
      pushCapsuleSources: () => [{ key: 'webSearch', label: '网上搜索', icon: 'search' }],
      taskSourceDef: k => ({ key: k, label: String(k), icon: 'news', desc: '说明', mediaTypes: [{ key: 'image', label: '图片', icon: 'image' }] }),
      PUSH_REPEAT: [{ label: '每天', val: null }, { label: '工作日', val: [1, 2, 3, 4, 5] }, { label: '周末', val: [6, 7] }, { label: '自定义', val: [] }],
      PUSH_COUNTS: [{ label: '3 条', val: 3 }], PUSH_WEB_IMG_COUNTS: [{ label: '1 张', val: 1 }],
      WEEK_FULL: ['日', '一', '二', '三', '四', '五', '六'],
      autoReportLabel: h => (Number(h) >= 5 && Number(h) < 11 ? '每日早报' : (Number(h) >= 11 && Number(h) < 15 ? '每日午报' : '每日晚报'))
    },
    './shared': {
      SubNav: () => null, loadTargetOptions: async () => ({ groups: [{ id: 'g1', name: '测试群' }], channels: [] }),
      targetFromQuery: () => ({ pushTargetType: 'group', pushTargetId: '' }),
      targetLabelOf: () => '未选择', go: () => {}, fmtTime: () => '12-10 11:00'
    },
    './subscribeConfig': {
      ALL_TARGET_KEY: '__all__',
      allTargetLabel: t => (t === 'c2c' ? '全部私聊' : '全部群聊'),
      isAllTarget: id => String(id == null ? '' : id).trim() === '__all__',
      withAllOption: list => list
    },
    './push.css': {}
  }
  const sandbox = {
    exports: {}, module: { exports: {} }, console,
    require: n => {
      if (Object.prototype.hasOwnProperty.call(stubs, n)) return stubs[n]
      throw new Error('未打桩的模块: ' + n)
    },
    window: { __botUI: { toast: o => TOASTS.push(o) } },
    document: { getElementById: k => fakeEl('#' + k), querySelector: k => fakeEl(k) },
    setTimeout: () => 0, clearTimeout: () => { }, Promise, Date, JSON, String, Number, Array, Object, Math, RegExp, Error,
    encodeURIComponent, isFinite, parseInt, parseFloat
  }
  vm.runInNewContext(source, sandbox, { filename: 'SubscribePush.page.tsx' })
  const EX = Object.assign({}, sandbox.module.exports, sandbox.exports)
  return { spec: EX.SubscribePushPage, TOASTS, SCROLLS, CLASSES, API_CALLS, setHandler: f => { API_HANDLER = f } }
}

function mkCtx(h, dataPatch) {
  const ctx = Object.assign({}, h.spec)
  ctx.data = Object.assign({
    loading: false, msg: '', msgType: 'info', groups: [], channels: [], tType: 'group', tId: '',
    repeatIdx: 0, modulesMeta: [], templatesMeta: [], cities: [], preview: null, previewing: false,
    pvOpen: true, pvReal: false, pvAt: '', pvErr: '', pvTip: '', pvBodyOpen: false,
    pvCard: { head: '', title: '', meta: '', cover: '', buttonLabel: '', url: '', bullets: [], hasCover: false, mode: '', detail: '' },
    pvSig: '', pvLastAt: 0, tasks: [], editingId: '', showForm: true
  }, ctx.data || {}, dataPatch || {})
  ctx.setData = function (patch) {
    Object.keys(patch || {}).forEach(k => {
      if (k.indexOf('.') < 0) { this.data[k] = patch[k]; return }
      const parts = k.split('.')
      let cur = this.data
      for (let i = 0; i < parts.length - 1; i++) cur = cur[parts[i]] = cur[parts[i]] || {}
      cur[parts[parts.length - 1]] = patch[k]
    })
  }
  return ctx
}

const FIVE_SA = ['sa_dream', 'sa_horoscope', 'sa_almanacOnline', 'sa_onlineNews', 'sa_recipeOnline']

;(async () => {
  const h = makeHarness(compile(pageRaw))

  // B1 onLoad 自动补默认名
  h.setHandler(async (action) => (action === 'task/list'
    ? { ok: true, data: [] }
    : { ok: true, data: { modulesMeta: [], templatesMeta: [], cities: [] } }))
  const c1 = mkCtx(h, {})
  c1.data.form = { capsule: 'dailyReport', srcKey: 'dailyReport', name: '', hour: '08', minute: '00', weekdays: [], kw: '', count: 5, mediaKind: 'image', url: '', urlTitle: '', midList: '', songKw: '', content: '', customText: '', modules: [], template: 'simple', city: '北京' }
  await c1.onLoad({})
  await new Promise(r => setImmediate(r))
  await new Promise(r => setImmediate(r))
  ok('B1 onLoad 后名称已有默认值（不再空着被静默拦住）', String(c1.data.form.name || '').trim() === '每日早报', c1.data.form.name)

  // B2 名称清空后点创建 ⇒ 拦住 + toast + 定位名称框 + 不落库
  h.API_CALLS.length = 0; h.TOASTS.length = 0; h.SCROLLS.length = 0
  const c2 = mkCtx(h, { tId: 'g1' })
  c2.data.form = Object.assign({}, c1.data.form, { name: '' })
  await c2.save()
  const createCalls2 = h.API_CALLS.filter(x => /task\/(create|update)/.test(x.action))
  ok('B2 名称为空：不调用 task/create（不落半成品）', createCalls2.length === 0, h.API_CALLS.map(x => x.action))
  ok('B3 名称为空：文案进横幅 + 弹 toast + 定位并高亮名称框',
    /请填写推送名称/.test(String(c2.data.msg)) &&
    h.TOASTS.some(t => /请填写推送名称/.test(String(t.title))) &&
    h.SCROLLS.indexOf('input[data-field="name"]') >= 0 &&
    h.CLASSES['input[data-field="name"]'].has('is-field-err'),
    { msg: c2.data.msg, toasts: h.TOASTS.length, scrolls: h.SCROLLS })

  // B4 未选目标 ⇒ 拦住 + 定位目标下拉 + 提示条滚动
  h.API_CALLS.length = 0; h.TOASTS.length = 0; h.SCROLLS.length = 0
  const c3 = mkCtx(h, { tId: '' })
  c3.data.form = Object.assign({}, c1.data.form, { name: '每日早报' })
  await c3.save()
  ok('B4 未选目标：不落库 + toast + 高亮目标下拉 + 滚到提示条',
    h.API_CALLS.filter(x => /task\/create/.test(x.action)).length === 0 &&
    /请选择推送目标/.test(String(c3.data.msg)) &&
    h.TOASTS.some(t => /请选择推送目标/.test(String(t.title))) &&
    h.CLASSES['[data-field="target"]'].has('is-field-err') &&
    h.SCROLLS.indexOf('#psh-msg') >= 0,
    { msg: c3.data.msg, scrolls: h.SCROLLS })

  // B5 名称 + 目标齐了 ⇒ 真调 task/create，模块一个不丢，成功后滚到任务列表
  h.API_CALLS.length = 0; h.TOASTS.length = 0; h.SCROLLS.length = 0
  h.setHandler(async (action) => {
    if (action === 'task/create') return { ok: true, code: 0, message: '任务已创建', data: { id: 'task_x' } }
    if (action === 'task/list') return { ok: true, code: 0, data: [] }
    return { ok: true, data: {} }
  })
  const c4 = mkCtx(h, { tId: 'g1' })
  c4.data.form = Object.assign({}, c1.data.form, { name: '每日早报', modules: FIVE_SA.slice() })
  await c4.save()
  const created = h.API_CALLS.filter(x => x.action === 'task/create')[0]
  ok('B5 校验通过后真调 task/create，5 个在线插件模块原样带上（不被截断）',
    !!created && (created.payload.source.modules || []).length === 5 &&
    FIVE_SA.every(k => created.payload.source.modules.indexOf(k) >= 0) &&
    created.payload.source.type === 'dailyReport',
    created && created.payload.source)
  ok('B6 创建成功后滚到「已创建的推送」，并弹成功 toast',
    h.SCROLLS.indexOf('#psh-tasks') >= 0 && h.TOASTS.some(t => /任务已创建/.test(String(t.title))),
    { scrolls: h.SCROLLS, toasts: h.TOASTS.map(t => t.title) })

  // B7 在线插件勾到第 5 个 ⇒ 当场警告（不是等发出去才少一段）
  h.TOASTS.length = 0
  const c5 = mkCtx(h, { tId: 'g1' })
  c5.data.form = Object.assign({}, c1.data.form, { modules: FIVE_SA.slice(0, 4) })
  c5.toggleModule({ currentTarget: { dataset: { key: 'sa_poison' } } })
  ok('B7 在线插件第 5 个：警告「最多真查 4 个」且 msgType=warn',
    /最多真查 4 个/.test(String(c5.data.msg)) && c5.data.msgType === 'warn' &&
    h.TOASTS.some(t => /最多真查 4 个/.test(String(t.title))),
    { msg: c5.data.msg, type: c5.data.msgType })
  c5.toggleModule({ currentTarget: { dataset: { key: 'sa_poison' } } })
  ok('B8 回落到 4 个以内：警告自动撤掉，不挂旧提示',
    String(c5.data.msg) === '' && c5.data.msgType === 'warn', { msg: c5.data.msg })

  // ════════════════ C. 变异测试 ════════════════
  section('C. 变异：改坏实现，判据必须翻红')

  // C1 去掉默认名 ⇒ B1 判据翻红
  const noDefault = compile(pageRaw.replace(/function defaultNameOf\(f: any\) \{/, 'function defaultNameOf(f: any) { return \'\''))
  ok('C1 变异源替换成功（默认名返回空）', noDefault.indexOf("return ''") >= 0)
  const h2 = makeHarness(noDefault)
  h2.setHandler(async (action) => (action === 'task/list'
    ? { ok: true, data: [] }
    : { ok: true, data: { modulesMeta: [], templatesMeta: [], cities: [] } }))
  const m1 = mkCtx(h2, {})
  m1.data.form = Object.assign({}, c1.data.form, { name: '' })
  await m1.onLoad({})
  await new Promise(r => setImmediate(r)); await new Promise(r => setImmediate(r))
  ok('C2 默认名返回空 ⇒ B1 翻红（名称仍为空）', String(m1.data.form.name || '').trim() === '')

  // C3 去掉 toast ⇒ A3/B3 判据翻红
  const noToast = compile(pageRaw.replace(/ui\.toast\(\{ title: t, icon: type === 'success' \? 'success' : 'none' \}\)/, 'void 0'))
  ok('C3 变异源替换成功（去掉 toast）', noToast.indexOf('ui.toast(') < 0)
  const h3 = makeHarness(noToast)
  h3.setHandler(async () => ({ ok: true, data: {} }))
  const m2 = mkCtx(h3, { tId: 'g1' })
  m2.data.form = Object.assign({}, c1.data.form, { name: '' })
  await m2.save()
  ok('C4 去掉 toast ⇒ 空名称时不再有可见气泡（B3 翻红）', h3.TOASTS.length === 0, h3.TOASTS)

  // C5 去掉字段定位 ⇒ B4 判据翻红
  const noMarkSrc = pageRaw.replace(/markFieldErr\(sel: string\) \{/, 'markFieldErr(sel: string) { return')
  const noMark = compile(noMarkSrc)
  ok('C5 变异源替换成功（markFieldErr 空实现）', /markFieldErr\(sel: string\) \{ return/.test(noMarkSrc))
  const h4 = makeHarness(noMark)
  h4.setHandler(async () => ({ ok: true, data: {} }))
  const m3 = mkCtx(h4, { tId: '' })
  m3.data.form = Object.assign({}, c1.data.form, { name: '每日早报' })
  await m3.save()
  ok('C6 markFieldErr 空实现 ⇒ 目标下拉不再高亮（B4 翻红）',
    !(h4.CLASSES['[data-field="target"]'] || new Set()).has('is-field-err'))

  console.log('\n──────────────────────────────')
  console.log('通过 ' + pass + ' / 失败 ' + fail)
  if (fails.length) console.log('失败项：' + fails.join('；'))
  if (fail) process.exitCode = 1
})().catch(e => { console.error(e); process.exitCode = 1 })
