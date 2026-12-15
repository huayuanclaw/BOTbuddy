/**
 * 守卫：会话页「晚到回复」静默轮询（2026-12-11）
 * ------------------------------------------------------------------
 * 事故背景：单聊/群聊/频道私信开启 AI 后，QQ 端机器人能自动回复并落库，
 * 但桌面会话页只在 onLoad 拉一次 ⇒ 用户开着页面等回复时，晚到的那条永远不显示。
 * 真机写库实验复现：落库一条新私信 4 秒后，已打开的会话 bubbles 14→14 不变。
 *
 * 本守卫锁定：
 *   ① 会话页有 setInterval 静默轮询，且 onHide/onUnload 停表（不烧额度、不叠加定时器）；
 *   ② 三条会话分支（friend/group/dm）各自复用既有真源 action，不新造接口；
 *   ③ 只在消息 id 序列变化时才 setData + scrollBottom（避免打断输入焦点/滚动）；
 *   ④ sending / msgsLoading / 无选中会话 / 并发 四种情况一律跳过；
 *   ⑤ 轮询失败静默，绝不弹错打扰用户；
 *   ⑥ 6 处变异必须翻红（含「删掉轮询」「无条件 setData」「不停表」）。
 *
 * 手法：正则锚定 + 抽取 refreshActive 函数体用 vm 真跑（注入受控 call/setData），
 *       全程不发 QQ、不碰真实用户库。
 */
'use strict'
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const R = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const CHAT = R('desktop/src/pages/c2c/Chat.page.tsx')
const DASH = R('desktop/src/pages/dashboard/Dashboard.page.tsx')

let pass = 0, fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ❌ ' + name + (detail ? '\n       ↳ ' + detail : '')) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }
function mutate(src, from, to) {
  if (src.indexOf(from) < 0) throw new Error('变异锚点不存在: ' + from.slice(0, 60))
  return src.replace(from, to)
}

section('A · 静态锚点（轮询接线与生命周期）')
ok('A1 定义轮询间隔常量 CHAT_POLL_MS', /const CHAT_POLL_MS = \d+/.test(CHAT))
ok('A2 onLoad 启动轮询', /onLoad\(\)\s*\{[\s\S]{0,600}?this\.startPolling\(\)/.test(CHAT))
ok('A3 onShow 也刷新一次并重启轮询（从其它页回来补齐晚到消息）',
  /onShow\(\)\s*\{[\s\S]{0,300}?this\.refreshActive\(\)/.test(CHAT) &&
  /onShow\(\)\s*\{[\s\S]{0,300}?this\.startPolling\(\)/.test(CHAT))
ok('A4 onHide / onUnload 都停表',
  // onHide 在 2026-12-11 之后还要收掉资料卡小窗（离开消息页），故停表只要求是**第一条**语句
  /onHide\(\)\s*\{\s*this\.stopPolling\(\)/.test(CHAT) &&
  // onUnload 在 2026-12-11 之后还要解绑「经典/效率模式」事件监听，故停表不再是整个函数体，
  // 只要求它是 onUnload 的**第一条**语句（解绑在它之后，顺序反了就会先丢监听再停表）。
  /onUnload\(\)\s*\{\s*this\.stopPolling\(\)/.test(CHAT))
ok('A5 startPolling 先停后起，避免定时器叠加',
  /startPolling\(\)\s*\{[\s\S]{0,120}?this\.stopPolling\(\)[\s\S]{0,200}?setInterval\(/.test(CHAT))
ok('A6 stopPolling 真清 clearInterval 并置空',
  /stopPolling\(\)[\s\S]{0,200}?clearInterval\(t\)[\s\S]{0,80}?= null/.test(CHAT))
ok('A7 轮询范式与既有仪表盘一致（setInterval + 停表）',
  /setInterval\(/.test(DASH) && /clearInterval\(/.test(DASH))

section('B · 三条会话分支复用真源 action')
ok('B1 friend 分支走 c2c/history', /activeKind === 'friend'[\s\S]{0,120}?call\('c2c\/history'/.test(CHAT))
ok('B2 group 分支走 group/messages', /activeKind === 'group'[\s\S]{0,120}?call\('group\/messages'/.test(CHAT))
ok('B3 dm 分支走 channel/op dm_history（本地留档，官方无私信历史接口）',
  /activeKind === 'dm'[\s\S]{0,260}?call\('channel\/op'[\s\S]{0,200}?op: 'dm_history'/.test(CHAT))
// 只检查 refreshActive 方法体内出现的 call（整文件还有其它合法 action）
const METHOD_SRC = (() => {
  const i = CHAT.indexOf('async refreshActive()')
  const start = CHAT.indexOf('{', i)
  let depth = 0
  for (let p = start; p < CHAT.length; p++) {
    if (CHAT[p] === '{') depth++
    else if (CHAT[p] === '}') { depth--; if (depth === 0) return CHAT.slice(i, p + 1) }
  }
  return ''
})()
ok('B4 不新造后端 action（refreshActive 内 call 的 action 都来自既有 action 表）',
  (METHOD_SRC.match(/call\('[a-z0-9\/\-]+'/g) || []).length === 3 &&
  (METHOD_SRC.match(/call\('[a-z0-9\/\-]+'/g) || []).every(s =>
    /c2c\/history|group\/messages|channel\/op/.test(s)))

section('C · refreshActive 真跑（vm 注入受控依赖）')
// 抽取方法体：从 "async refreshActive() {" 到其匹配的结束大括号（按大括号配平）
function extractMethod(src, sig) {
  const i = src.indexOf(sig)
  if (i < 0) throw new Error('方法不存在: ' + sig)
  const start = src.indexOf('{', i)
  let depth = 0, end = -1
  for (let p = start; p < src.length; p++) {
    if (src[p] === '{') depth++
    else if (src[p] === '}') { depth--; if (depth === 0) { end = p + 1; break } }
  }
  return src.slice(i, end)
}
const methodSrc = extractMethod(CHAT, 'async refreshActive()')

// 把方法体里的 TS 类型注解、this.xxx 换成注入变量后，用 new Function 编译成可调用函数。
// 这是「真跑」：if 判据、call 调用、setData 都由注入的受控函数执行，不是字符串匹配。
function compile(method) {
  let body = method.replace(/^async\s+\w+\([^)]*\)\s*\{/, '').replace(/\}\s*$/, '')
  // 去掉 TS 类型标注（as 断言 + 箭头函数参数 (m: any)）
  body = body.replace(/\s+as\s+any\[\]/g, '').replace(/\s+as\s+any/g, '')
  body = body.replace(/\(m:\s*any\)/g, '(m)').replace(/\(a:\s*any,\s*b:\s*any\)/g, '(a, b)')
  // this → ctx（含 `const self = this as any` 这种独立 this）
  body = body.replace(/\bthis\b/g, 'ctx')
  const fn = new Function('ctx', 'call', 'tailOf', 'dmKey', 'Date',
    'return (async () => { ' + body + ' })()')
  return async (ctx, call, helpers) => fn(ctx, call, helpers.tailOf, helpers.dmKey, helpers.Date)
}

function makeCtx(overrides) {
  return Object.assign({
    data: {
      sending: false, msgsLoading: false, activeKind: 'friend', activeId: 'U1',
      msgs: [], dmGuildId: 'G1', dmSessions: {}
    },
    setData(p) { Object.assign(this.data, p); (this.setDataCalls ||= []).push(p) },
    scrollBottom() { this.scrolled = (this.scrolled || 0) + 1 },
    setDataCalls: [], scrolled: 0
  }, overrides || {})
}
const HELPERS = {
  Date,
  tailOf: (s) => String(s || '').slice(-4).toUpperCase(),
  dmKey: (g, u) => String(g || '') + '|' + String(u || '')
}
const ids = (rows) => rows.map(r => String(r.id || r.msgId || '')).join('|')

;(async () => {
  let fn
  try { fn = compile(methodSrc) } catch (e) { ok('C0 refreshActive 可被 vm 编译', false, e.message) }

  if (fn) {
    ok('C0 refreshActive 可被 vm 编译', true)

    // 晚到的回复：old 1 条，上游返回 2 条 ⇒ 必须 setData 且 scrollBottom
    {
      const ctx = makeCtx({ data: makeCtx().data })
      ctx.data.msgs = [{ id: 'm1', content: 'old' }]
      const upstream = [{ id: 'm1', content: 'old' }, { id: 'm2', content: '晚到的AI回复' }]
      await fn(ctx, async () => ({ ok: true, data: upstream }), HELPERS)
      ok('C1 晚到回复出现时 setData 更新消息流', ctx.data.msgs.length === 2)
      ok('C2 有新消息才滚动到底', ctx.scrolled === 1)
    }
    // 上游没变化 ⇒ 不 setData、不滚动（防打断输入）
    {
      const ctx = makeCtx()
      ctx.data.msgs = [{ id: 'm1', content: 'old' }]
      await fn(ctx, async () => ({ ok: true, data: [{ id: 'm1', content: 'old' }] }), HELPERS)
      ok('C3 消息无变化时不 setData（不打断输入焦点）', ctx.setDataCalls.length === 0)
      ok('C4 消息无变化时不滚动', ctx.scrolled === 0)
    }
    // sending=true ⇒ 整段跳过，一次 call 都不发
    {
      const ctx = makeCtx()
      ctx.data.sending = true
      let called = 0
      await fn(ctx, async () => { called++; return { ok: true, data: [] } }, HELPERS)
      ok('C5 发送中跳过轮询（不与乐观回显竞争）', called === 0)
    }
    // 无选中会话 ⇒ 跳过
    {
      const ctx = makeCtx()
      ctx.data.activeId = ''
      let called = 0
      await fn(ctx, async () => { called++; return { ok: true, data: [] } }, HELPERS)
      ok('C6 无选中会话时跳过', called === 0)
    }
    // msgsLoading ⇒ 跳过
    {
      const ctx = makeCtx()
      ctx.data.msgsLoading = true
      let called = 0
      await fn(ctx, async () => { called++; return { ok: true, data: [] } }, HELPERS)
      ok('C7 正在加载历史时跳过', called === 0)
    }
    // 并发去重
    {
      const ctx = makeCtx()
      ctx._refreshing = true
      let called = 0
      await fn(ctx, async () => { called++; return { ok: true, data: [] } }, HELPERS)
      ok('C8 上一轮未结束时跳过（并发去重）', called === 0)
    }
    // dm 分支用 dm_history，且带 dmsGuildId
    {
      const ctx = makeCtx()
      ctx.data.activeKind = 'dm'
      ctx.data.activeId = '344141980731161528'
      ctx.data.dmSessions = { 'G1|344141980731161528': { dmsGuildId: 'DMS_9' } }
      let gotPayload = null
      await fn(ctx, async (a, p) => { gotPayload = { a, p }; return { ok: true, data: { list: [] } } }, HELPERS)
      ok('C9 dm 分支调用 channel/op + dm_history',
        gotPayload && gotPayload.a === 'channel/op' && gotPayload.p.op === 'dm_history')
      ok('C10 dm 分支带上缓存的私信会话 id',
        gotPayload && gotPayload.p.dmsGuildId === 'DMS_9', JSON.stringify(gotPayload))
    }
    // 上游失败 ⇒ 静默，不 setData、不抛
    {
      const ctx = makeCtx()
      let threw = false
      try { await fn(ctx, async () => ({ ok: false, message: '上游 500' }), HELPERS) } catch (e) { threw = true }
      ok('C11 上游失败静默（不 setData、不抛错）',
        !threw && ctx.setDataCalls.length === 0)
    }
  }

  section('D · 变异翻红（6 处）')
  // D1：把 onLoad 段里的 startPolling 调用整体去掉，A2 正则应失配
  {
    const onLoadOnly = CHAT.slice(0, CHAT.indexOf('onShow()'))
    const broken = onLoadOnly.replace(/this\.startPolling\(\)/g, '')
    ok('D1 删掉 onLoad 的 startPolling 调用 → A2 翻红',
      /onLoad\(\)\s*\{[\s\S]{0,600}?this\.startPolling\(\)/.test(onLoadOnly) &&
      !/onLoad\(\)\s*\{[\s\S]{0,600}?this\.startPolling\(\)/.test(broken))
  }
  // 源文件是 CRLF，跨行变异一律走正则（不用写死 \n 的字面量锚点）
  ok('D2 删掉 onUnload 停表 → A4 翻红',
    !/onUnload\(\)\s*\{\s*this\.stopPolling\(\)/.test(
      CHAT.replace(/onUnload\(\)\s*\{[\s\S]{0,20}?this\.stopPolling\(\)/, 'onUnload() {')))
  ok('D3 去掉「消息变化才 setData」判据 → 方法体内条件判据全消失',
    (() => {
      const m = METHOD_SRC.split('if (cur !== next)').join('if (true)')
      return (METHOD_SRC.match(/if \(cur !== next\)/g) || []).length === 3 &&
        (m.match(/if \(true\)/g) || []).length === 3 &&
        !/if \(cur !== next\)/.test(m)
    })())
  ok('D4 去掉 sending 跳过 → 反例文本不再出现',
    !/d\.sending \|\| !d\.activeKind/.test(mutate(CHAT, "if (d.sending || !d.activeKind || !d.activeId || d.msgsLoading) return", "if (!d.activeId) return")))
  ok('D5 三条分支改错 action（c2c/history→不存在）→ B1 翻红',
    !/activeKind === 'friend'[\s\S]{0,120}?call\('c2c\/history'/.test(
      mutate(CHAT, "call('c2c/history', { limit: 100, direction: 'all', peerOpenid: d.activeId })", "call('__WRONG__', {})")))
  ok('D6 dm 分支丢掉 dmsGuildId → 方法体内锚点翻红',
    /dmsGuildId: String\(sess\.dmsGuildId \|\| ''\)/.test(METHOD_SRC) &&
    !/dmsGuildId: String\(sess\.dmsGuildId \|\| ''\)/.test(
      mutate(METHOD_SRC, "dmsGuildId: String(sess.dmsGuildId || ''), limit: 100", "limit: 100")))

  console.log('\n结果：' + pass + ' / ' + (pass + fail) + ' 通过，失败 ' + fail)
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error('ERR', e); process.exit(1) })
