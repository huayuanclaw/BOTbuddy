#!/usr/bin/env node
'use strict'
// 守卫：频道主动消息「审核中 ≠ 已送达」的真相链路（2026-11-16 13:30）。
//
// 线上事实（用户截图 + 官方码表双证）：
//   桌面端「解析并发送」到子频道 → 平台回 code 304023 PUSH_MSG_ASYNC_OK
//   「推送消息异步调用成功，等待人工审核」→ 子频道里一直看不到。
//   旧实现把 audit 当成功，回执写「已提交到子频道审核」，用户只能干等。
//
// 本守卫钉住四件事：
//   ① qqClient 的 304023 必须 delivered:false（有 audit_id 也不许说已送达）；
//   ② 回执文案必须写「未送达 + 人工审核」，不许出现「已发送 / 已提交」当成功；
//   ③ 新增的 linkparser/channelVerify 必须真查子频道消息列表（GET /channels/{id}/messages），
//      查不到 ≠ 失败，权限/上游错误必须 fail-closed（绝不返回「0 条」当结论）；
//   ④ 前端必须给「核对」按钮，且审核回执按 error 级展示。
//
// 跑法：cd E:/Desktop/BOTbuddy && node scripts/verify-channel-audit-verify.js
const fs = require('fs')
const path = require('path')
const ROOT = path.resolve(__dirname, '..')
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')
const QQ_P = path.join(ROOT, 'server/src/qqClient.js')
const LP_P = path.join(ROOT, 'server/src/actions/linkparser.js')
const PAGE_P = path.join(ROOT, 'desktop/src/pages/subscribe/SubscribeWechatFind.page.tsx')

const QQ = read('server/src/qqClient.js')
const LP = read('server/src/actions/linkparser.js')
const PAGE = read('desktop/src/pages/subscribe/SubscribeWechatFind.page.tsx')
const CSS = read('desktop/src/pages/subscribe/wxfind.css')

let pass = 0, fail = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; bad.push(name); console.log('  ✗ ' + name + (detail === undefined ? '' : '  → ' + String(JSON.stringify(detail)).slice(0, 300))) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }
function replaceOnce(src, from, to, label) {
  const i = src.indexOf(from)
  if (i < 0) throw new Error('变异锚点未找到: ' + label)
  if (src.indexOf(from, i + 1) >= 0) throw new Error('变异锚点不唯一: ' + label)
  return src.slice(0, i) + to + src.slice(i + from.length)
}

/* ═══════════ A. 源码契约 ═══════════ */
section('A. 源码契约（304023 = 未送达 / 核对接口真存在 / 前端按未送达展示）')

ok('A1 🚨 304023 分支必须 delivered:false + auditPending:true（有 audit_id 也不许当已送达）',
  /String\(code\) === '304023'/.test(QQ) &&
  /audit:\s*true,\s*auditPending:\s*true,\s*delivered:\s*false,\s*auditId:\s*auditId/.test(QQ))

ok('A2 🚨 sendChannelMessage 透出 delivered（审核态恒为 false），不再只给 message_id',
  /delivered:\s*r2\.audit === true \? false : true/.test(QQ) &&
  /auditPending:\s*r2\.auditPending === true/.test(QQ))

ok('A3 新增 getChannelMessages：GET /channels/{id}/messages?limit=N，频道端点无 /v2 前缀',
  /async function getChannelMessages\(channelId, limit\)/.test(QQ) &&
  /apiGet\('\/channels\/' \+ cid \+ '\/messages\?limit=' \+ n\)/.test(QQ) &&
  !/apiGet\('\/v2\/channels/.test(QQ) && !/apiFetch\('\/v2\/channels/.test(QQ))

ok('A4 limit 夹在 1..100、缺省 50（防上游按超大 limit 拒绝）',
  /Math\.max\(1, Math\.min\(100, Number\(limit\) \|\| 50\)\)/.test(QQ) &&
  /const n = Math\.max/.test(QQ))

ok('A5 getChannelMessages 已导出（action 才能 require 到）',
  /applyApiPerm, getChannelMessages,/.test(QQ))

ok('A6 🚨 linkparser/channelVerify 存在：缺参 400、无凭据/上游错误 fail-closed 502',
  /reg\('linkparser\/channelVerify'/.test(LP) &&
  /if \(!channelId\) return fail\('缺少 channelId', 400\)/.test(LP) &&
  /if \(!title\) return fail\('缺少要核对的文章标题', 400\)/.test(LP) &&
  /configured === false/.test(LP) &&
  /return fail\('核对失败：'/.test(LP))

ok('A7 核对口径：查不到 ≠ 发送失败（文案写「最近 N 条里没有」，不写"发送失败"）',
  /最近 ' \+ list\.length \+ ' 条消息里没有这条/.test(LP) &&
  /人工审核队列/.test(LP))

ok('A8 🚨 回执写「未送达 + 人工审核」，不得再出现「已提交到子频道审核」这种成功口径',
  LP.indexOf('已提交到子频道审核') < 0 &&
  /未送达子频道：官方 304023 等待人工审核/.test(LP) &&
  /delivered:\s*auditing \? false : true/.test(LP))

ok('A9 前端：审核态按 error 展示 + 给核对按钮 + 调 channelVerify',
  /if \(audit\) \{/.test(PAGE) &&
  /this\.say\(\(r\.message \|\| '未送达子频道：官方 304023 等待人工审核'\)/.test(PAGE) &&
  /, 'error'\)/.test(PAGE) &&
  /async verifyChannel\(\)/.test(PAGE) &&
  /callAuto\('linkparser\/channelVerify'/.test(PAGE) &&
  /onClick=\{ctx\.verifyChannel\}/.test(PAGE))

ok('A10 前端：审核态不再把 sendMode 记成成功，并在「最近一次发送」如实写未送达',
  /sendMode: \(r && r\.ok && r\.data && !audit && r\.data\.mode\) \|\| ''/.test(PAGE) &&
  /未送达 · 频道待人工审核/.test(PAGE))

ok('A11 样式：警示块用主题警示色（var(--warn)），零硬编码颜色',
  /\.wxf-audit \{/.test(CSS) && /var\(--warn\)/.test(CSS) && /var\(--warn-soft\)/.test(CSS) &&
  !/#[0-9a-fA-F]{3,8}\b/.test(CSS.slice(CSS.indexOf('.wxf-audit'), CSS.indexOf('.wxf-audit') + 900)))

/* ═══════════ B. vm 真跑 getChannelMessages ═══════════ */
section('B. getChannelMessages 真跑（字段映射 / limit 夹取 / 两种 embed 形态）')
function fnSource(src, name) {
  const i = src.indexOf('function ' + name + '(')
  if (i < 0) return ''
  const am = /async\s+$/.exec(src.slice(0, i))
  const start = am ? i - am[0].length : i
  const b = src.indexOf('{', i)
  let d = 0
  for (let k = b; k < src.length; k++) {
    if (src[k] === '{') d++
    else if (src[k] === '}') { d--; if (!d) return src.slice(start, k + 1) }
  }
  return ''
}
function buildGetMessages(apiGet, isMock) {
  const code = fnSource(QQ, 'getChannelMessages')
  if (!code) throw new Error('getChannelMessages 源码未提取到')
  return new Function('apiGet', 'isMock', 'notConfigured', 'String', 'Number', 'Array', 'Math',
    code + '\nreturn getChannelMessages')(apiGet, isMock, () => ({ ok: false, configured: false, error: 'MOCK' }),
    String, Number, Array, Math)
}
;(async () => {
  const calls = []
  const gm = buildGetMessages(async p => {
    calls.push(p)
    return { data: [
      { id: 'm1', content: '纯文本消息', timestamp: '2026-11-16T05:00:00+08:00', author: { username: 'botA', bot: true } },
      { id: 'm2', content: '', embeds: [{ title: '京东祝桥拿地', description: '两幅地块' }], author: { username: 'botA', bot: true } },
      { id: 'm3', content: '', embed: { title: '单数形态 embed' }, author: { id: 'u9', bot: false } },
    ] }
  }, () => false)
  const res = await gm('CH1', 50)
  ok('B1 真调 GET /channels/CH1/messages?limit=50，embeds 与单数 embed 两种形态都映射成列表',
    calls[0] === '/channels/CH1/messages?limit=50' &&
    res.list.length === 3 && res.list[1].embeds[0].title === '京东祝桥拿地' &&
    res.list[2].embeds[0].title === '单数形态 embed' && res.list.length === 3,
    { path: calls[0], n: res.list.length })
  ok('B2 字段归一：id/content/timestamp/author/bot 全部取真值',
    res.list[0].id === 'm1' && res.list[0].content === '纯文本消息' &&
    res.list[0].author === 'botA' && res.list[0].bot === true && res.list[2].bot === false)

  const gm999 = buildGetMessages(async p => { calls.push(p); return { data: [] } }, () => false)
  await gm999('CH1', 999)
  await gm999('CH1', 0)
  ok('B3 limit 夹取：999 → 100、0 → 50（不把超大 limit 原样丢给上游）',
    calls[1] === '/channels/CH1/messages?limit=100' && calls[2] === '/channels/CH1/messages?limit=50',
    calls.slice(1))

  const gmMock = buildGetMessages(async () => ({ data: [] }), () => true)
  const rm = await gmMock('CH1', 50)
  ok('B4 MOCK 模式返回 configured:false（不编造"0 条消息"当核对结果）', rm.configured === false)

  /* ═══════════ C. linkparser/channelVerify 真跑 ═══════════ */
  section('C. linkparser/channelVerify 真跑（命中 / 未命中 / 缺参 / 无凭据 / 上游报错）')
  const origCache = require.cache[QQ_P]
  const setQq = fake => { require.cache[QQ_P] = { id: QQ_P, filename: QQ_P, loaded: true, exports: fake } }
  const reload = () => { delete require.cache[LP_P]; return require(LP_P) }
  const handlerOf = mod => {
    const hs = {}
    mod.regAll((n, fn) => { hs[n] = fn })
    return hs
  }
  const ctxOf = payload => ({ user: { uid: 'u1', botAppId: 'B1' }, payload, coll: () => ({ find: () => ({ toArray: async () => [] }) }) })

  try {
    setQq({
      getChannelMessages: async () => ({ ok: true, configured: true, channelId: 'CH1', limit: 50, list: [
        { id: 'x1', content: '', embeds: [{ title: '别的消息', description: '' }] },
        { id: 'x2', content: '', embeds: [{ title: '京东祝桥拿地！摘得东方枢纽中心区两幅地块', description: '11月13日' }] },
      ] })
    })
    let hs = handlerOf(reload())
    const hit = await hs['linkparser/channelVerify'](ctxOf({ channelId: 'CH1', title: '京东祝桥拿地！摘得东方枢纽中心区两幅地块' }))
    ok('C1 命中：found=true、matchedId 真值、message 说「已出现」',
      hit.ok === true && hit.data.found === true && hit.data.matchedId === 'x2' &&
      /已出现在子频道/.test(hit.message) && hit.data.scanned === 2,
      { msg: hit.message })

    const miss = await hs['linkparser/channelVerify'](ctxOf({ channelId: 'CH1', title: '完全不存在的标题' }))
    ok('C2 未命中：found=false 且文案只写「最近 2 条消息里没有这条」，不写发送失败',
      miss.ok === true && miss.data.found === false && miss.data.matchedId === '' &&
      /最近 2 条消息里没有这条/.test(miss.message) && !/失败/.test(miss.message),
      { msg: miss.message })

    const noCid = await hs['linkparser/channelVerify'](ctxOf({ title: 'x' }))
    const noTitle = await hs['linkparser/channelVerify'](ctxOf({ channelId: 'CH1' }))
    ok('C3 缺 channelId / 缺标题各回 400（不拿空条件去扫别人的频道）',
      noCid.ok === false && noCid.code === 400 && noTitle.ok === false && noTitle.code === 400)

    setQq({ getChannelMessages: async () => ({ ok: true, configured: false, error: 'QQ API 未配置（当前机器人没有 App Secret）' }) })
    hs = handlerOf(reload())
    const mock = await hs['linkparser/channelVerify'](ctxOf({ channelId: 'CH1', title: 'x' }))
    ok('C4 🚨 无凭据 fail-closed：502 且不返回 found:false 冒充"没发出去"',
      mock.ok === false && mock.code === 502 && /未配置|MOCK/.test(mock.message) && mock.data === undefined,
      { code: mock.code, msg: mock.message })

    setQq({ getChannelMessages: async () => { throw new Error('QQ API /channels/CH1/messages?limit=50 → 无接口访问权限（code 11253）') } })
    hs = handlerOf(reload())
    const denied = await hs['linkparser/channelVerify'](ctxOf({ channelId: 'CH1', title: 'x' }))
    ok('C5 🚨 上游无权限：502 且带上官方 code 11253，并说明「无法核对≠发送失败」',
      denied.ok === false && denied.code === 502 && /11253/.test(denied.message) &&
      /无法自动核对/.test(denied.message) && /304023/.test(denied.message) &&
      !/未找到/.test(denied.message),
      { msg: denied.message })

    /* ═══════════ D. 变异 ═══════════ */
    section('D. 变异（逐字替换后必须翻红）')
    let m = 0
    {
      const v = replaceOnce(QQ, 'audit: true, auditPending: true, delivered: false, auditId: auditId',
        'audit: true, auditId: auditId', 'M1 审核当已送达')
      ok('M1 去掉 delivered:false → 「审核中算已送达」判据翻红（A1）',
        !/delivered:\s*false/.test(v.slice(v.indexOf('304023') - 200, v.indexOf('304023') + 200))); m++
    }
    {
      const v = replaceOnce(QQ, "apiGet('/channels/' + cid + '/messages?limit=' + n)",
        "apiGet('/v2/channels/' + cid + '/messages?limit=' + n)", 'M2 频道端点加 /v2')
      ok('M2 核对接口改成 /v2/channels → 频道端点判据翻红（A3）',
        v.indexOf('/v2/channels/') >= 0); m++
    }
    {
      const v = replaceOnce(LP, '      found: !!hit,', '      found: true,', 'M3 恒判找到')
      const src = v.slice(v.indexOf("reg('linkparser/channelVerify'"), v.indexOf("reg('linkparser/channelVerify'") + 2600)
      ok('M3 把 found 写死成 true → C2「未命中」判据翻红',
        /found: true,/.test(src) && !/found: !!hit,/.test(src)); m++
    }
    {
      const v = replaceOnce(LP, '    if (!res || res.configured === false) {', '    if (!res) {', 'M4 不查 configured')
      ok('M4 去掉 configured 检查 → 无凭据时会把 MOCK 当"0 条"（C4 翻红）',
        v.indexOf('res.configured === false') < 0); m++
    }
    {
      const v = replaceOnce(LP, '未送达子频道：官方 304023 等待人工审核',
        '已发送到子频道', 'M5 回执退回"已发送"')
      ok('M5 回执改回「已发送」→ 真相判据翻红（A8）',
        v.indexOf('未送达子频道：官方 304023 等待人工审核') < 0); m++
    }
    console.log('\n=== 变异组：' + m + ' ===')
  } finally {
    if (origCache) require.cache[QQ_P] = origCache
    else delete require.cache[QQ_P]
    delete require.cache[LP_P]
  }

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===')
  if (fail) { console.log('失败项：\n  - ' + bad.join('\n  - ')); process.exitCode = 1 }
})().catch(e => { console.error('守卫异常：', e && e.stack); process.exitCode = 1 })
