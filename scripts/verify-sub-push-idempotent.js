/**
 * 守卫：订阅推送的**幂等与不重复发送**（2026-10-06）
 *
 * 锁两个真实 bug（都是「群里出现多条相同内容」）：
 *
 * 【bug1】`digest_send_now` 的 live 兜底不推进判新游标
 *   队列为空时它会**现场真抓**并把最新若干条当「今日汇总」发出去，
 *   但只写了 `pendingDigestDate`、**没写 `lastPushedItemId`**
 *   ⇒ 游标原地不动 ⇒ 再点一次「立即推送汇总」会把同一批再发一遍；
 *     到点扫描也会因 `_subNewItems` 认为「都是新的」而重复入队/发送。
 *
 * 【bug2】`_subDeliverOne` 三级降级在「QQ 已收到但客户端超时」时**重复发**
 *   `SUB_SEND_TIMEOUT_MS = 4000`，而带封面 markdown 实测就要 3~4s ⇒ 卡在边界。
 *   旧代码把超时当失败 → 降级重发 → **一次调用发出 2~3 条**。
 *   正确口径（项目既有约定，见 `_taskSendErrText` 的超时条目）：
 *   **超时 ≠ 失败**；超时即认定已发出、不再重发，并如实留痕「可能已发出」。
 *
 * 判定要点（都踩过坑，别改回去）：
 *   · 超时判定必须用 **`e.__timeout` 标记**，不能靠字符串匹配 'timeout'
 *     （平台错误里也可能带这个词 ⇒ 误判成超时 ⇒ 该降级的也不降级了）。
 *   · 只拦**超时**；确定性失败（封面取不到/markdown 被拒/无权限）**仍要降级**，
 *     那类重发是安全的，误关降级会造成「一次都发不出去」。
 */
'use strict'
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const read = (p) => (fs.existsSync(p) ? fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n') : '')

let pass = 0
let fail = 0
const bad = []
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log('  ✅ ' + name) } else { fail++; bad.push(name); console.log('  ❌ ' + name + (detail ? '\n       ↳ ' + detail : '')) }
}

const IDX = read('cloudfunctions/qq-bot-api/index.js')

function bodyOf(src, name) {
  const m = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(').exec(src)
  if (!m) return ''
  const po = src.indexOf('(', m.index)
  let pd = 0, pe = -1
  for (let i = po; i < src.length; i++) { if (src[i] === '(') pd++; else if (src[i] === ')') { pd--; if (!pd) { pe = i; break } } }
  if (pe < 0) return ''
  const bo = src.indexOf('{', pe)
  let d = 0
  for (let i = bo; i < src.length; i++) { if (src[i] === '{') d++; else if (src[i] === '}') { d--; if (!d) return src.slice(m.index, i + 1) } }
  return ''
}

console.log('══════ 守卫：订阅推送幂等 / 不重复发送 ══════')

const deliver = bodyOf(IDX, '_subDeliverOne')
const digest = bodyOf(IDX, 'handleSubscribeDigestSendNow')
const subTo = bodyOf(IDX, '_subTimeout')
const chan = bodyOf(IDX, '_subSendChannel')
const okPatch = bodyOf(IDX, '_subPushOkPatch')

ok('I0 四个函数都提取到了（提取器失效时不得静默为真）',
  deliver.length > 200 && digest.length > 200 && subTo.length > 50 && chan.length > 200 && okPatch.length > 50,
  'deliver=' + deliver.length + ' digest=' + digest.length + ' subTo=' + subTo.length + ' chan=' + chan.length)

// ── bug2：超时不降级 ──
ok('I1 _subTimeout 给超时错误打 __timeout 标记（不靠字符串匹配）',
  /__timeout\s*=\s*true/.test(subTo) && /reject\(e\)/.test(subTo))

ok('I2 群目标：捕获到 __timeout 立即返回 ok:true，**不进下一级降级**',
  (function () {
    const i = deliver.indexOf('__timeout')
    if (i < 0) return false
    // ⚠️ 窗口要给够：分支里有一段较长的解释性注释（讲清「为什么超时不能降级」），
    //    窗口太窄就会在注释里找不到 return ⇒ 假红。
    const seg = deliver.slice(Math.max(0, i - 200), i + 900)
    const retAt = seg.indexOf('return { ok: true')
    const errAt = seg.indexOf('err +=')
    return retAt >= 0 && (errAt < 0 || retAt < errAt)
  })(),
  '未在超时分支立即 return ok:true ⇒ 仍会继续降级重发')

ok('I3 超时分支的 note 必须如实说明「可能已发出、未重复发送」（不能悄悄当成功）',
  /已发出|可能已(?:收到|送达|受理)/.test(deliver) && /未重复发送/.test(deliver))

ok('I4 论坛子频道：超时同样不降级（否则重复发帖）',
  /__timeout/.test(chan) && /未重复提交|可能已受理/.test(chan))

ok('I5 文字子频道：超时同样不降级（否则重复发消息）',
  (function () {
    const segs = chan.split('__timeout')
    return segs.length >= 3
  })(),
  '只处理了论坛分支，文字子频道仍会超时重发')

ok('I6 超时判定**不得**用字符串匹配（平台错误可能也含 timeout 一词 ⇒ 误判）',
  !/\.message\s*&&\s*\/timeout/i.test(deliver) && !/indexOf\(['"]timeout/.test(deliver))

// ── bug1：digest_send_now 推进游标 ──
// ⚠️ 断言「写了某字段」前必须**先剥注释**：本函数体里有一段很长的解释性注释，
//    里面把 `lastPushedItemId` 写了好几遍（说明为什么要写它）。
//    不剥注释时，即使把真正的赋值删掉，I7 仍会因为注释里出现该词而通过（第一版就踩了）。
//    与 verify-subscribe-push 的 stripComments 同款做法。
const stripC = (s) => s.replace(/^[ \t]*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')
const digestCode = stripC(digest)

ok('I7 digest_send_now 写库块含 lastPushedItemId 赋值（bug1 核心；已剥注释）',
  /lastPushedItemId\s*:/.test(digestCode))

ok('I8 游标写在**发送成功之后**的分支里（失败必须留重试）',
  (function () {
    const failAt = digestCode.indexOf('if (!dr.ok)')
    const at = digestCode.indexOf('lastPushedItemId')
    return failAt > 0 && at > failAt
  })(),
  '游标写在了失败分支里 ⇒ 发送失败也推进游标 ⇒ 消息永久丢失')

ok('I9 游标取 items[0].id（最新一条，与 push_scan 同口径：新→旧序）',
  /lastPushedItemId\s*:\s*String\(\(items\[0\]\s*&&\s*items\[0\]\.id\)/.test(digestCode))

ok('I10 取不到 id 时写空串（不写脏值、不猜）',
  /lastPushedItemId[\s\S]{0,120}\|\|\s*''\s*\)/.test(digestCode))

ok('I11 游标与清队在同一批 update 里（原子，不可只清队不推游标）',
  (function () {
    // ⚠️ 必须在**函数体内**量距离，不能在全文件里 indexOf ——
    //    文件里还有多处 `pendingItems: []`（如 resume 幂等分支），量出来是几十万 ⇒ 恒假红。
    const i = digestCode.indexOf('pendingItems: []')
    const j = digestCode.indexOf('lastPushedItemId')
    return i > 0 && j > 0 && Math.abs(i - j) < 900
  })(), '两者不在同一批 update 里 ⇒ 可能只清队不推游标 ⇒ 同一批内容会被重复发')

ok('I12 _subPushOkPatch 不写游标（职责单一，游标由各调用方显式写）',
  !/lastPushedItemId/.test(okPatch))

// ── 真跑：超时只发一次，确定性失败仍降级 ──
ok('I13 真跑 _subDeliverOne：超时只发 1 次 + 判成功（修复前发 3 次）', (function () {
  try {
    const calls = []
    const client = {
      sendGroupMessage() { calls.push(1); return calls.length === 1 ? new Promise(() => {}) : Promise.resolve({ id: 'x' }) },
    }
    const sb = {
      console, Promise, Error, String, Object, Math, Date, isFinite,
      SUB_SEND_TIMEOUT_MS: 4000,
      _subTimeout: (p, ms, tag) => new Promise((res, rej) => {
        const t = setTimeout(() => { const e = new Error(tag + ' timeout'); e.__timeout = true; rej(e) }, ms)
        p.then(v => { clearTimeout(t); res(v) }, e => { clearTimeout(t); rej(e) })
      }),
      _dailyBotClient: async () => null,
      _subSendChannel: async () => ({ ok: true }),
      _errStr: (e) => String((e && e.message) || e),
    }
    const ctx = vm.createContext(sb)
    const f = new vm.Script('(function(){ var __f = ' + deliver + '; return __f; })()').runInContext(ctx)
    const card = { markdown: { content: 'A' }, fallbackMarkdown: { content: 'B' }, plain: 'C' }
    return f('app', { type: 'group', id: 'g' }, card, '', 60, { client }).then((r) => {
      if (calls.length !== 1) { ok('I13 真跑 _subDeliverOne：超时只发 1 次 + 判成功（修复前发 3 次）', false, '实际发了 ' + calls.length + ' 次'); return true }
      if (r.ok !== true) { ok('I13 真跑 _subDeliverOne：超时只发 1 次 + 判成功（修复前发 3 次）', false, 'ok=' + r.ok); return true }
      // 反向对照：确定性失败必须**仍**降级（否则一次都发不出去）
      const c2 = []
      const client2 = { sendGroupMessage() { c2.push(1); return Promise.reject(new Error('被拒')) } }
      return f('app', { type: 'group', id: 'g' }, card, '', 60, { client: client2 }).then((r2) => {
        if (c2.length < 2) { ok('I13 真跑 _subDeliverOne：超时只发 1 次 + 判成功（修复前发 3 次）', false, '确定性失败被误关降级，只发 ' + c2.length + ' 次'); return true }
        if (r2.ok !== false) { ok('I13 真跑 _subDeliverOne：超时只发 1 次 + 判成功（修复前发 3 次）', false, '确定性失败却判成功'); return true }
        ok('I13 真跑 _subDeliverOne：超时发 1 次判成功 / 确定性失败仍降级 3 次', true)
        return true
      })
    })
  } catch (e) {
    ok('I13 真跑 _subDeliverOne：超时只发 1 次 + 判成功（修复前发 3 次）', false, 'vm 抛错：' + e.message)
    return true
  }
})())

// I13 是异步的：等它落地再汇总
Promise.resolve().then(async () => {
  // 给 I13 的 promise 链一点时间
  await new Promise((r) => setTimeout(r, 400))
  console.log('')
  if (fail) {
    console.log('❌ ' + fail + ' 项未通过' + (bad.length ? '：\n  - ' + bad.join('\n  - ') : ''))
    process.exit(1)
  }
  console.log('✅ 全部 ' + pass + ' 项通过')
  process.exit(0)
})
