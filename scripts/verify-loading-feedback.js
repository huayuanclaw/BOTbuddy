'use strict'
// 守卫：全局「处理中」反馈的形状与触发面。
// 背景（用户截图）：发一条聊天消息就弹一层**纯白方块**，深色主题下白底浅字几乎看不见，
// 而且遮罩把正在看的历史记录整片盖住 —— 这是 wx/ui.tsx 里 loadingBox 的白底 + 继承文字色造成的。
//
// 本守卫锁四件事：
//   A. 全局 loading 已改成「深色胶囊 + 转圈」，不再有白底方块；
//   B. callAuto / callWithLoading 支持 opts.mask=false，且默认仍然是「有遮罩」（不能一刀切全关）；
//   C. 「发送文字」的三条链路（消息页输入条 / 单聊控制台 / 群管理发群消息）都必须显式关掉遮罩；
//   D. 关掉遮罩的地方必须有防重复提交的 busy 态（否则用户连点会发两条）。
//
// 变异翻红：把 mask 判定改回恒真、或摘掉任一发送点的 { mask: false }，断言必须变红。

const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ROOT = path.join(__dirname, '..')
const ts = require(path.join(ROOT, 'desktop', 'node_modules', 'typescript'))

let pass = 0, fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  [OK] ' + name) }
  else { fail++; console.log('  [XX] ' + name + (detail ? ' — ' + detail : '')) }
}

const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8')
const API = read('desktop/src/lib/api.ts')
const UI = read('desktop/src/wx/ui.tsx')
const CSS = read('desktop/src/global.css')
const CHAT = read('desktop/src/pages/c2c/Chat.page.tsx')
const C2C = read('desktop/src/pages/c2c/C2c.page.tsx')
const GROUP = read('desktop/src/pages/group/Group.page.tsx')

// ── A. 视觉：胶囊 + 转圈，不再有白底方块 ───────────────────────────────
ok('A1 loading 走 .wx-mask-loading / .wx-loading-pill（不再是白底方块）',
  UI.indexOf('wx-mask-loading') >= 0 && UI.indexOf('wx-loading-pill') >= 0)
ok('A2 loading 带转圈元素 .wx-spinner', /wx-spinner/.test(UI))
ok('A3 旧的 loadingBox（background #fff）已删除',
  UI.indexOf('loadingBox') < 0, 'ui.tsx 仍残留 loadingBox')
ok('A4 胶囊样式存在且是圆角胶囊', /\.wx-loading-pill\s*\{[\s\S]*?border-radius:\s*999px/.test(CSS))
ok('A5 胶囊显式指定前景色（不继承 body 的浅色文字，深色/浅色主题都可读）',
  /\.wx-loading-pill\s*\{[\s\S]*?color:\s*#f4eee2/.test(CSS))
ok('A6 胶囊背景是深色半透明（不是 #fff）',
  /\.wx-loading-pill\s*\{[\s\S]*?background:\s*rgba\(26,\s*22,\s*18,\s*\.9\)/.test(CSS))
ok('A7 转圈有 keyframes 动画', /@keyframes\s+wx-spin/.test(CSS))
ok('A8 尊重 prefers-reduced-motion（弱动效不硬转）',
  /prefers-reduced-motion[\s\S]*?wx-spinner/.test(CSS))

// ── B. 行为：mask 开关（vm 真跑 api.ts 的 callAuto / callWithLoading）─────
function extractFn(src, name) {
  const sf = ts.createSourceFile(name + '.ts', src, ts.ScriptTarget.ES2020, true, ts.ScriptKind.TS)
  let out = null
  ;(function walk(n) {
    if (ts.isFunctionDeclaration(n) && n.name && n.name.text === name) out = n.getText(sf)
    ts.forEachChild(n, walk)
  })(sf)
  return out
}

function buildModule(fnSrc, implSrc) {
  const code = 'const call = (a, d) => globalThis.__callImpl(a, d)\n' + fnSrc + '\nmodule.exports = { ' +
    (fnSrc.indexOf('callWithLoading') >= 0 ? 'callWithLoading' : 'callAuto') + ' }'
  const js = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText
  const calls = []
  const toasts = []
  const sb = {
    module: { exports: {} }, exports: {},
    window: { __botUI: { loading: (s, t) => calls.push([s, t]), toast: o => toasts.push(o) } },
    __callImpl: async () => (implSrc === 'fail' ? { ok: false, message: 'boom' } : { ok: true }),
    Promise, JSON, String, Object, Date, console
  }
  sb.globalThis = sb
  vm.runInNewContext(js, sb)
  return { M: sb.module.exports, calls, toasts }
}

const autoSrc = extractFn(API, 'callAuto')
const withSrc = extractFn(API, 'callWithLoading')
ok('B0 能提取到 callAuto / callWithLoading 源码', !!autoSrc && !!withSrc)

async function runBehavior() {
  const a1 = buildModule(autoSrc, 'ok')
  await a1.M.callAuto('x/y', {}, '发送中...')
  ok('B1 默认行为仍是「弹遮罩」并成对关闭（没有一刀切全关）',
    a1.calls.length === 2 && a1.calls[0][0] === true && a1.calls[1][0] === false, JSON.stringify(a1.calls))

  const a2 = buildModule(autoSrc, 'ok')
  await a2.M.callAuto('x/y', {}, '发送中...', { mask: false })
  ok('B2 mask:false 时完全不碰 loading（连 hide 都不调，避免误关别人的遮罩）',
    a2.calls.length === 0, JSON.stringify(a2.calls))

  const a3 = buildModule(autoSrc, 'fail')
  const r3 = await a3.M.callAuto('x/y', {}, '发送中...', { mask: false })
  ok('B3 mask:false 且失败时：仍不弹遮罩，但错误照旧 toast 出来',
    a3.calls.length === 0 && a3.toasts.length === 1 && a3.toasts[0].title === 'boom' && r3.ok === false,
    JSON.stringify({ calls: a3.calls, toasts: a3.toasts }))

  const w1 = buildModule(withSrc, 'ok')
  await w1.M.callWithLoading('x/y', {}, '发送中...', { mask: false })
  ok('B4 callWithLoading 同样支持 mask:false', w1.calls.length === 0, JSON.stringify(w1.calls))
}

// ── C. 三条「发送文字」链路必须关掉遮罩 ────────────────────────────────
// 只统计「发送」类 callAuto：refresh_profiles / dm_recall 不是发送，
// 它们有自己的 busy 标记，不在这条不变量里（旧实现按全量 callAuto 计数，
// 2026-12-09 接入网络素材面板后总数从 5 变 7 就误报，属于口径错不是功能坏）。
const SEND_ACTIONS = ['c2c/send', 'group/send_message', 'media/send_url']
function countSendMask(src) {
  let total = 0, off = 0
  for (const a of SEND_ACTIONS) {
    const head = "callAuto('" + a + "'"
    let i = src.indexOf(head)
    while (i >= 0) {
      total++
      // 同一个调用点内（300 字符窗口）必须出现 mask:false，跨调用不算
      if (src.slice(i, i + head.length + 300).indexOf('{ mask: false }') >= 0) off++
      i = src.indexOf(head, i + head.length)
    }
  }
  return { total, off }
}
const sendMask = countSendMask(CHAT)
ok('C1 消息页所有发送调用都关掉遮罩（文本/富媒体/群/素材面板）',
  sendMask.total >= 5 && sendMask.off === sendMask.total,
  'total=' + sendMask.total + ' off=' + sendMask.off)

ok('C2 单聊控制台发送关掉遮罩', /callAuto\('c2c\/send',\s*payload,\s*'发送中\.\.\.',\s*\{ mask: false \}\)/.test(C2C))

ok('C3 群管理「发送群消息」关掉遮罩',
  /callWithLoading\('group\/send_message'[\s\S]{0,400}?\{ mask: false \}/.test(GROUP))

// ── D. 关掉遮罩的地方必须有防重复提交 ─────────────────────────────────
ok('D1 消息页发送有 sending 态且按钮禁用', /sending:\s*true/.test(CHAT) && /disabled=\{d\.sending/.test(CHAT))
ok('D2 群管理发群消息有 sendMsgBusy 防重（入参即挡）',
  /if\s*\(this\.data\.sendMsgBusy\)\s*return/.test(GROUP))
ok('D3 群管理发送按钮按 busy 禁用并显示「发送中…」',
  /disabled=\{d\.sendMsgBusy\}/.test(GROUP) && /发送中…/.test(GROUP))

// ── E. 变异翻红 ───────────────────────────────────────────────────────
function mutate(fnSrc, from, to, check) {
  const bad = fnSrc.replace(from, to)
  if (bad === fnSrc) return { red: false, why: '变异点未命中: ' + from }
  const m = buildModule(bad, 'ok')
  return { red: true, pass: check(m) }
}

async function runMutations() {
  const m1 = mutate(autoSrc, 'const useMask = opts.mask !== false', 'const useMask = true', m => {
    // 恒真 ⇒ mask:false 也会弹遮罩
    return m.M.callAuto('x/y', {}, 't', { mask: false }).then(() => m.calls.length > 0)
  })
  const r1 = m1.red ? await m1.pass : false
  ok('E1 变异「mask 判定恒真」→ B2 断言翻红', r1 === true, JSON.stringify(m1))

  // 必须摘「发送」调用上的那一处：文件里第一处 mask:false 是 refresh_profiles（非发送），
  // 摘它不会让 C1 翻红，变异就成了摆设。
  const badChat = CHAT.replace(/(callAuto\('c2c\/send'[\s\S]{0,300}?)\{ mask: false \}/, '$1')
  const badMask = countSendMask(badChat)
  ok('E2 变异「摘掉消息页一处 mask:false」→ C1 断言翻红', badMask.off < badMask.total,
    'off=' + badMask.off + '/' + badMask.total)

  const badGroup = GROUP.replace('if (this.data.sendMsgBusy) return', '')
  ok('E3 变异「摘掉群发防重」→ D2 断言翻红',
    !/if\s*\(this\.data\.sendMsgBusy\)\s*return/.test(badGroup))

  const badUi = UI.replace('wx-loading-pill', 'loadingBox')
  ok('E4 变异「改回白底方块」→ A1 断言翻红',
    !(badUi.indexOf('wx-mask-loading') >= 0 && badUi.indexOf('wx-loading-pill') >= 0))
}

runBehavior()
  .then(runMutations)
  .then(() => {
    console.log('\n结果: ' + pass + ' 通过 / ' + fail + ' 失败')
    process.exit(fail ? 1 : 0)
  })
  .catch(e => { console.error('ERR', e && e.stack || e); process.exit(1) })
