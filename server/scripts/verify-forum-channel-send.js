#!/usr/bin/env node
/* 守卫：论坛子频道（type 10007）必须走官方发帖接口 PUT /channels/{cid}/threads。
 *
 * 线上事故（2026-11-16）：公众号文章推送到「祝桥社区」（142036180，known_channels.type=10007）
 * 一直「发送成功但频道里看不到」。机器人在私域、intents 全对仍复现。真因：所有子频道一律打
 * POST /channels/{cid}/messages，而**论坛频道没有消息流**，打 messages 只会拿到 HTTP 200 +
 * code 304023（push message is waiting for audit）、没有 message_id、内容永不出现——把
 * 「接口用错」的假成功误当成"等待人工审核"。
 *
 * 🚨 锁四条不可退让的边界（真跑 + 变异翻红，缺一不可）：
 *   ① sendChannelMessage 先看 known_channels 的 type；10007 ⇒ 走 publishForumThread（PUT /threads）。
 *   ② 论坛发帖 body = {title, content, format}，成功只认真实 task_id；无 task_id 一律抛错。
 *   ③ 论坛发帖返回的 audit=false / delivered=true / mode=thread，绝不再报 304023「未送达」。
 *   ④ 非论坛 / 查不到 type / DB 未连接 ⇒ 保守回落原文字子频道 messages 路径，绝不阻断发送。
 * 另锁：linkparser.sendArticleCard 对 thread 回执写「已发布帖子」，不弹审核核对框、不自称公域。
 */
'use strict'
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..', '..')
const QQ_P = path.join(ROOT, 'server/src/qqClient.js')
const LINK_P = path.join(ROOT, 'server/src/actions/linkparser.js')
const SRC = fs.readFileSync(QQ_P, 'utf8')
const LINK_SRC = fs.readFileSync(LINK_P, 'utf8')

let pass = 0, fail = 0
const failures = []
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; failures.push(name); console.log('  ✗ ' + name + (extra === undefined ? '' : ' → ' + JSON.stringify(extra))) }
}
function section(s) { console.log('\n=== ' + s + ' ===') }

// 用假 fetch 真跑 qqClient：捕获请求，控制返回体。
async function withFakeFetch(handler, fn) {
  const real = global.fetch
  global.fetch = handler
  try { return await fn() } finally { global.fetch = real }
}
function tokenFetch() {
  return async function (url) {
    if (String(url).indexOf('getAppAccessToken') >= 0) {
      return { status: 200, ok: true, json: async () => ({ access_token: 'tk_f', expires_in: 7200 }) }
    }
    return { status: 500, ok: false, json: async () => ({}) }
  }
}

async function main() {
  section('A. 源码结构锚点')
  ok('A1 qqClient 含 knownChannelType（按子频道 type 分派真源）', /function\s+knownChannelType\s*\(/.test(SRC))
  ok('A2 qqClient 含 publishForumThread（论坛发帖）', /function\s+publishForumThread\s*\(/.test(SRC))
  ok('A3 论坛走 PUT /channels/{cid}/threads（不是 /messages）', /method:\s*'PUT'/.test(SRC) && /\/threads'/.test(SRC))
  ok('A4 论坛 type 判据为 10007', /10007/.test(SRC))
  ok('A5 成功只认真实 task_id', /task_id/.test(SRC) && /if\s*\(!taskId\)/.test(SRC))
  ok('A6 导出 knownChannelType / publishForumThread', /knownChannelType,\s*publishForumThread/.test(SRC))
  ok('A7 linkparser 对 thread 回执写「已发布」且不弹审核框', /已发布到论坛子频道/.test(LINK_SRC) && /isThread/.test(LINK_SRC))
  ok('A8 linkparser 审核文案去掉「公域机器人」误述', LINK_SRC.indexOf('公域机器人主动消息必须人工审核') < 0)
  ok('A9 论坛正文把原文做成可点 Markdown 链接（[📖 阅读原文](url)）', /\[📖 阅读原文\]/.test(SRC) && /阅读原文/.test(SRC))
  ok('A10 linkparser 把原文作为独立 link 字段下传，不混进 embed/text', /link:\s*link/.test(LINK_SRC) && /link:\s*cc\.link/.test(LINK_SRC))

  section('B. publishForumThread 真跑（mock fetch）')
  const QQ = require(QQ_P)
  const cases = [
    { name: 'B1 结构化 embed → title 取 embed.title、content 含摘要 + 封面，format=3',
      input: { embed: { title: '文章标题', description: '文章摘要', thumbnail: { url: 'https://qpic.cn/c.jpg' }, prompt: '公众号' }, content: '正文' },
      chk: (cap, r) => {
        const b = cap.body
        return cap.method === 'PUT' && /\/channels\/142036180\/threads$/.test(cap.url) &&
          b.title === '文章标题' && b.format === 3 && b.content.indexOf('文章摘要') >= 0 &&
          b.content.indexOf('https://qpic.cn/c.jpg') >= 0 && r.message_id === 'T1' && r.mode === 'thread' && r.delivered === true && r.audit === false
      } },
    { name: 'B2 纯文本 → title 兜底、format=3、成功返回 task_id',
      input: { opts: null, text: '纯文本正文' },
      chk: (cap, r) => cap.body.title && cap.body.content === '纯文本正文' && cap.body.format === 3 && r.message_id === 'T1' },
  ]
  for (const c of cases) {
    let cap = null
    const inOpts = c.input.opts === undefined ? c.input : c.input.opts
    const inText = c.input.text === undefined ? null : c.input.text
    const r = await withFakeFetch(async (url, init) => {
      if (String(url).indexOf('getAppAccessToken') >= 0) return { status: 200, ok: true, json: async () => ({ access_token: 'tk', expires_in: 7200 }) }
      cap = { url: String(url), method: (init && init.method) || 'GET', body: JSON.parse((init && init.body) || '{}') }
      return { status: 200, ok: true, json: async () => ({ task_id: 'T1', create_time: 'x' }) }
    }, () => QQ.withBotCredential({ appId: 'a', secret: 's' }, () => QQ.publishForumThread('142036180', inOpts, inText)))
    ok(c.name, !!cap && c.chk(cap, r), { cap, r })
  }
  // B3 上游未返回 task_id ⇒ 必须抛错（publishForumThread 直接抛，safe 在 sendChannelMessage 层）
  const noTask = await withFakeFetch(async (url) => {
    if (String(url).indexOf('getAppAccessToken') >= 0) return { status: 200, ok: true, json: async () => ({ access_token: 'tk', expires_in: 7200 }) }
    return { status: 200, ok: true, json: async () => ({ create_time: 'x' }) }
  }, async () => {
    try { await QQ.withBotCredential({ appId: 'a', secret: 's' }, () => QQ.publishForumThread('142036180', { content: 'x' }, null)); return { threw: false } }
    catch (e) { return { threw: true, error: String(e && e.message || e) } }
  })
  ok('B3 发帖未返回 task_id ⇒ 抛错（不把不确定当成功）', noTask.threw === true && /task_id/.test(noTask.error || ''), noTask)
  // B4 HTTP 200 + code≠0 ⇒ 抛错带官方 code
  const codeErr = await withFakeFetch(async (url) => {
    if (String(url).indexOf('getAppAccessToken') >= 0) return { status: 200, ok: true, json: async () => ({ access_token: 'tk', expires_in: 7200 }) }
    return { status: 200, ok: true, json: async () => ({ code: 11253, message: 'no perm' }) }
  }, async () => {
    try { await QQ.withBotCredential({ appId: 'a', secret: 's' }, () => QQ.publishForumThread('142036180', { content: 'x' }, null)); return { threw: false } }
    catch (e) { return { threw: true, error: String(e && e.message || e) } }
  })
  ok('B4 HTTP 200 + code≠0 ⇒ 抛错且带官方 code', codeErr.threw === true && /11253/.test(codeErr.error || ''), codeErr)
  // B5 真实原文 → 正文追加可点 Markdown 链接
  let cap5 = null
  const r5 = await withFakeFetch(async (url, init) => {
    if (String(url).indexOf('getAppAccessToken') >= 0) return { status: 200, ok: true, json: async () => ({ access_token: 'tk', expires_in: 7200 }) }
    cap5 = { url: String(url), method: (init && init.method) || 'GET', body: JSON.parse((init && init.body) || '{}') }
    return { status: 200, ok: true, json: async () => ({ task_id: 'T5' }) }
  }, () => QQ.withBotCredential({ appId: 'a', secret: 's' }, () => QQ.publishForumThread('142036180', {
    embed: { title: '文章标题', description: '摘要', prompt: '公众号' }, content: '文章标题\n摘要',
    link: 'https://mp.weixin.qq.com/s?src=11&new=1'
  }, null)))
  ok('B5 带真实原文 → 正文含可点链接，& 先转义成 &amp;（防 &times 被 QQ 吞成 ×）',
    !!cap5 && cap5.body.content.indexOf('[📖 阅读原文](https://mp.weixin.qq.com/s?src=11&amp;new=1)') >= 0 &&
    r5.message_id === 'T5', { cap5, r5 })
  let cap5b = null
  await withFakeFetch(async (url, init) => {
    if (String(url).indexOf('getAppAccessToken') >= 0) return { status: 200, ok: true, json: async () => ({ access_token: 'tk', expires_in: 7200 }) }
    cap5b = { body: JSON.parse((init && init.body) || '{}') }
    return { status: 200, ok: true, json: async () => ({ task_id: 'T5B' }) }
  }, () => QQ.withBotCredential({ appId: 'a', secret: 's' }, () => QQ.publishForumThread('142036180', {
    content: '正文', link: 'https://mp.weixin.qq.com/s?a=1&timestamp=2&new=1'
  }, null)))
  ok('B5b 微信原文典型多 & 参数 → 每个 & 都转义，&times 绝不被吞',
    !!cap5b && cap5b.body.content.indexOf('[📖 阅读原文](https://mp.weixin.qq.com/s?a=1&amp;timestamp=2&amp;new=1)') >= 0, cap5b)
  // B6 非法 link（非 http / 带空格 / 带右括号）绝不注入，fail-closed
  for (const bad of ['javascript:alert(1)', 'https://x.cn/a b', 'https://x.cn/a)', 'ftp://x.cn/a']) {
    let cap6 = null
    await withFakeFetch(async (url, init) => {
      if (String(url).indexOf('getAppAccessToken') >= 0) return { status: 200, ok: true, json: async () => ({ access_token: 'tk', expires_in: 7200 }) }
      cap6 = { body: JSON.parse((init && init.body) || '{}') }
      return { status: 200, ok: true, json: async () => ({ task_id: 'T6' }) }
    }, () => QQ.withBotCredential({ appId: 'a', secret: 's' }, () => QQ.publishForumThread('142036180', { content: '正文', link: bad }, null)))
    ok('B6 非法 link 不注入正文：' + bad, !!cap6 && cap6.body.content.indexOf('阅读原文') < 0, cap6)
  }

  section('C. sendChannelMessage 分派真跑（stub db.known_channels）')
  // knownChannelType 内部 lazy require('./db')：注入假 db 模块到 require.cache，
  // 让 type 来自真实查库路径（真跑而非改导出引用）。
  const DB_P = require.resolve(path.join(ROOT, 'server/src/db'))
  const origDb = require.cache[DB_P]
  let fakeType = ''
  const fakeDb = { isMemory: () => false, collection: (name) => {
    if (name !== 'known_channels') return { findOne: async () => null }
    return { findOne: async () => fakeType ? { id: 'C', type: fakeType } : null }
  } }
  require.cache[DB_P] = { id: DB_P, filename: DB_P, loaded: true, exports: fakeDb }
  const restoreDb = () => { if (origDb) require.cache[DB_P] = origDb; else delete require.cache[DB_P] }
  try {
    // C1 论坛 type ⇒ 走 /threads，拿 task_id，不是 304023
    fakeType = '10007'
    let cap1 = null
    const c1 = await withFakeFetch(async (url, init) => {
      if (String(url).indexOf('getAppAccessToken') >= 0) return { status: 200, ok: true, json: async () => ({ access_token: 'tk', expires_in: 7200 }) }
      cap1 = { url: String(url), method: (init && init.method) || 'GET', body: JSON.parse((init && init.body) || '{}') }
      return { status: 200, ok: true, json: async () => ({ task_id: 'T_F' }) }
    }, () => QQ.withBotCredential({ appId: 'a', secret: 's' }, () => QQ.sendChannelMessage('c_forum', { embed: { title: 'T' }, content: 'news' })))
    ok('C1 论坛子频道 → PUT /threads，mode=thread、audit=false、delivered=true',
      !!cap1 && /\/threads$/.test(cap1.url) && cap1.method === 'PUT' && c1.ok === true &&
      c1.data.mode === 'thread' && c1.data.audit === false && c1.data.delivered === true && c1.data.message_id === 'T_F', { cap1, c1 })
    // C2 文字 type ⇒ 回落 /messages（原路径不变）
    fakeType = '0'
    let cap2 = null
    const c2 = await withFakeFetch(async (url, init) => {
      if (String(url).indexOf('getAppAccessToken') >= 0) return { status: 200, ok: true, json: async () => ({ access_token: 'tk', expires_in: 7200 }) }
      cap2 = { url: String(url), method: (init && init.method) || 'GET', body: JSON.parse((init && init.body) || '{}') }
      return { status: 200, ok: true, json: async () => ({ id: 'M_TEXT' }) }
    }, () => QQ.withBotCredential({ appId: 'a', secret: 's' }, () => QQ.sendChannelMessage('c_text', {
      content: 'hi', link: 'https://mp.weixin.qq.com/s?FORUM_ONLY'
    })))
    ok('C2 文字子频道 → POST /messages（原路径零改动，link 绝不进 HTTP body 触发 304003）',
      !!cap2 && /\/channels\/c_text\/messages$/.test(cap2.url) && cap2.method === 'POST' &&
      c2.data.message_id === 'M_TEXT' && cap2.body.link === undefined &&
      JSON.stringify(cap2.body).indexOf('mp.weixin.qq.com') < 0, { cap2, c2 })
    // C3 查不到 type ⇒ 保守回落 messages
    fakeType = ''
    let cap3 = null
    const c3 = await withFakeFetch(async (url, init) => {
      if (String(url).indexOf('getAppAccessToken') >= 0) return { status: 200, ok: true, json: async () => ({ access_token: 'tk', expires_in: 7200 }) }
      cap3 = { url: String(url), method: (init && init.method) || 'GET' }
      return { status: 200, ok: true, json: async () => ({ id: 'M_FALLBACK' }) }
    }, () => QQ.withBotCredential({ appId: 'a', secret: 's' }, () => QQ.sendChannelMessage('c_unknown', { content: 'hi' })))
    ok('C3 查不到 type ⇒ 保守回落 POST /messages，绝不阻断发送',
      !!cap3 && /\/channels\/c_unknown\/messages$/.test(cap3.url) && c3.data.message_id === 'M_FALLBACK', { cap3, c3 })
    // C4 直播 type ⇒ 明确失败，不假装成功（需带凭据，否则 safe 先返回 mock）
    fakeType = '10005'
    const c4 = await QQ.withBotCredential({ appId: 'a', secret: 's' }, () => QQ.sendChannelMessage('c_live', { content: 'hi' }))
    ok('C4 直播子频道 → 明确失败（不猜接口、不假成功）', c4.ok === false && /直播/.test(c4.error || ''), c4)
  } finally { restoreDb() }

  section('D. 变异翻红（真改源码后真跑，必须翻红）')
  const vm = require('vm')
  function funcBlock(name, s) {
    const source = s || SRC
    const re = new RegExp('(?:^|\\n)\\s*(?:async\\s+)?function\\s+' + name + '\\s*\\(')
    const m = re.exec(source)
    if (!m) return ''
    // 保留 async 前缀：从行首的 (async )?function 整体开始截，否则 await 落进非 async 函数。
    let start = m.index + (m[0].match(/^\s*/) || [''])[0].length
    if (source.slice(Math.max(0, start - 6), start) === 'async ') start -= 6
    const brace = source.indexOf('{', start)
    let depth = 0, i = brace, q = '', esc = false
    for (; i < source.length; i++) {
      const ch = source[i]
      if (q) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === q) q = ''; continue }
      if (ch === '"' || ch === "'" || ch === '`') { q = ch; continue }
      if (ch === '/' && source[i + 1] === '/') { while (i < source.length && source[i] !== '\n') i++; continue }
      if (ch === '/' && source[i + 1] === '*') { i = source.indexOf('*/', i) + 1; continue }
      if (ch === '{') depth++
      else if (ch === '}') { depth--; if (depth === 0) return source.slice(start, i + 1) }
    }
    return ''
  }
  function mutateOnce(s, from, to) {
    const i = s.indexOf(from)
    if (i < 0) return null
    return s.slice(0, i) + to + s.slice(i + from.length)
  }
  // 用 vm 真跑一个「给定源码」的 sendChannelMessage：db type 返回 10007，看最终打到哪个端点。
  async function probeEndpoint(srcVariant) {
    const gk = funcBlock('knownChannelType', srcVariant), gf = funcBlock('publishForumThread', srcVariant), gs = funcBlock('sendChannelMessage', srcVariant)
    if (!gk || !gf || !gs) return { error: 'extract-failed' }
    const md = funcBlock('mdContent', srcVariant) || 'function mdContent(x){return String((x&&x.content)||x||"")}'
    const sandbox = {
      JSON, String, Number, Object, Set, Map, Date, RegExp, Promise, Error, Array, encodeURIComponent,
      console: { log: () => {}, error: () => {}, warn: () => {} },
      __cap: [], __resp: null, __type: '10007', require: (n) => {
        if (n === './db') return { isMemory: () => false, collection: () => ({ findOne: async () => ({ type: sandbox.__type }) }) }
        throw new Error('unexpected require ' + n)
      }
    }
    sandbox.globalThis = sandbox
    vm.createContext(sandbox)
    const code = [
      md, gk, gf, gs,
      'async function getAppToken(){return "tk"}',
      'function currentCred(){return {appId:"a"}}',
      'function isMock(){return false}',
      'async function apiFetch(path,init){globalThis.__cap.push({path:String(path),method:(init&&init.method)||"GET",body:JSON.parse((init&&init.body)||"{}")});return globalThis.__resp()}',
      'async function safe(fn,m){try{return {ok:true,configured:true,data:await fn()}}catch(e){return {ok:false,error:String(e.message||e)}}}',
      'function hintOf(c,f){return f||("code "+c)}',
      'this.__run=()=>sendChannelMessage("c_forum",{content:"x",link:"https://mp.weixin.qq.com/s?M5"})',
    ].join('\n')
    vm.runInContext(code, sandbox)
    sandbox.__resp = () => ({ ok: true, status: 200, json: async () => ({ task_id: 'T_M' }) })
    await sandbox.__run()
    return sandbox.__cap
  }
  // M1 正常版：论坛 type ⇒ 命中 /threads
  const normalCap = await probeEndpoint(SRC)
  ok('M1 正常版真跑：论坛命中 PUT /threads（对照组）',
    Array.isArray(normalCap) && normalCap.some(c => /\/threads$/.test(c.path) && c.method === 'PUT'), normalCap)
  // M2 把 10007 分派去掉 ⇒ 论坛不再走 /threads（假成功复现）⇒ 变异必须翻红
  // 说明：去掉分派后走 postMessageJson("/messages")，该函数未注入本 vm，故 apiFetch 无捕获；
  // 关键翻红判据是「不再命中 /threads」——即论坛发帖路径被拿掉。
  const mutatedM2 = mutateOnce(SRC, "if (ctype === '10007') {", "if (false) {")
  const m2Cap = mutatedM2 ? await probeEndpoint(mutatedM2) : null
  ok('M2 去掉 10007 分派 → 不再有 /threads（翻红：论坛发帖路径消失）',
    Array.isArray(m2Cap) && !m2Cap.some(c => /\/threads$/.test(c.path)), m2Cap)
  // M3 把 /threads 改回 /messages ⇒ 真跑路径变 messages（翻红）
  const mutatedM3 = mutateOnce(SRC, "const path = '/channels/' + channelId + '/threads'", "const path = '/channels/' + channelId + '/messages'")
  const m3Cap = mutatedM3 ? await probeEndpoint(mutatedM3) : null
  ok('M3 发帖路径 /threads→/messages → 真跑命中 messages（翻红）',
    Array.isArray(m3Cap) && !m3Cap.some(c => /\/threads$/.test(c.path)) && m3Cap.some(c => /\/messages$/.test(c.path)), m3Cap)
  // M4 linkparser 把 thread 误标审核（还原旧 bug）⇒ 静态锚点翻红
  const mutatedM4 = LINK_SRC.replace('audit: auditing && !isThread', 'audit: auditing')
  ok('M4 linkparser 去掉 !isThread → 论坛帖被误标审核（翻红：锚点消失）',
    mutatedM4 !== LINK_SRC && /audit:\s*auditing[,}]/.test(mutatedM4))
  // M5 正常版论坛正文必须含可点链接（对照组）
  const normalThread = normalCap && normalCap.find(c => /\/threads$/.test(c.path))
  ok('M5 正常版真跑：论坛帖子正文含 [📖 阅读原文](原文链接)（对照组）',
    !!normalThread && String((normalThread.body || {}).content || '').indexOf('[📖 阅读原文](https://mp.weixin.qq.com/s?M5)') >= 0, normalThread)
  // M6 真改源码去掉链接追加 → 真跑正文不再有链接（翻红）
  const mutatedM6 = mutateOnce(SRC, "body += (body ? '\\n\\n' : '') + '[📖 阅读原文](' + mdLink + ')'", '')
  const m6Cap = mutatedM6 ? await probeEndpoint(mutatedM6) : null
  const m6Thread = m6Cap && m6Cap.find(c => /\/threads$/.test(c.path))
  ok('M6 变异去掉阅读原文追加 → 真跑正文无链接（翻红）',
    !!mutatedM6 && !!m6Thread && String((m6Thread.body || {}).content || '').indexOf('阅读原文') < 0, m6Thread)

  section('汇总')
  console.log('  ' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) { console.log('  失败项：' + failures.join('；')); process.exit(1) }
  console.log('  ✅ 论坛子频道发帖接口分派守卫全部通过')
  process.exit(0)
}

main().catch(e => { console.error('\n  ✗ FATAL：' + (e && e.stack ? e.stack : e)); process.exit(1) })
