#!/usr/bin/env node
/* QQ 发消息「失败原因必须可见」守卫
 *
 * 背景（线上事故）：桌面「公众号订阅 → 解析并发送」只提示
 *   「发送失败（已按卡片→无封面→纯文本逐层尝试）：card: 发送未成功；text: 发送未成功」
 * 一句都指不出原因。根因不在降级链，而在 qqClient 的发消息实现：
 *   自己 apiFetch 后只取 `j.id` —— 上游 4xx 时响应体是 {code,message}，`id` 为空，
 *   于是被上层当成「已调用但没有 id」，**官方错误码被彻底丢弃**。
 *
 * 🚨 本守卫锁四条不可退让的边界：
 *   ① HTTP 非 2xx 必须抛错，且错误里带官方 code + 人话原因（hintOf）。
 *   ② HTTP 200 但 body.code≠0 也必须抛错（QQ 有些错误走 200）。
 *   ③ 没有 message_id 不得当成功（旧实现返回空串 → 上层判「发送未成功」却无原因）。
 *   ④ 304023（频道消息审核中）不是失败，不得抛错，保留 audit 语义。
 * 另锁：群 / 频道 / 单聊 / 富媒体 / 富媒体raw 五处发送都不许再自己解析 `j.id`。
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '../..')
const QQ_PATH = path.join(ROOT, 'server/src/qqClient.js')
const LINK_PATH = path.join(ROOT, 'server/src/actions/linkparser.js')
const src = fs.readFileSync(QQ_PATH, 'utf8')

let pass = 0
const fails = []
function ok(cond, name, why) {
  if (cond) { pass++; console.log('  ✅ ' + name) } else {
    fails.push(name); console.log('  ❌ ' + name + (why ? '\n       ↳ ' + why : ''))
  }
}
function eq(actual, expect, name) {
  ok(actual === expect, name, '实际=' + JSON.stringify(actual) + ' 期望=' + JSON.stringify(expect))
}

/** 从 startIdx 处的第一个 { 开始配平取整块（跳过字符串与注释） */
function extractBlock(s, startIdx) {
  const open = s.indexOf('{', startIdx)
  if (open < 0) return ''
  let depth = 0, i = open, quote = '', esc = false
  for (; i < s.length; i++) {
    const ch = s[i]
    if (quote) {
      if (esc) { esc = false; continue }
      if (ch === '\\') { esc = true; continue }
      if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue }
    if (ch === '/' && s[i + 1] === '/') { while (i < s.length && s[i] !== '\n') i++; continue }
    if (ch === '/' && s[i + 1] === '*') { i = s.indexOf('*/', i) + 1; continue }
    if (ch === '{') depth++
    else if (ch === '}') { depth--; if (depth === 0) return s.slice(open, i + 1) }
  }
  return ''
}

function funcBlock(name, asyncFn) {
  const re = new RegExp((asyncFn ? 'async\\s+' : '') + 'function\\s+' + name + '\\s*\\(')
  const m = re.exec(src)
  if (!m) return ''
  // head 只取到 `{` 之前（不含花括号），花括号由 extractBlock 提供，否则拼出 `{{`
  const headEnd = src.indexOf('{', m.index + m[0].length - 1)
  return (asyncFn ? 'async function ' : 'function ') + name
    + src.slice(m.index + m[0].length - 1, headEnd)
    + extractBlock(src, m.index)
}

console.log('\n=== A. vm 真跑 postMessageJson：四类响应逐一验 ===')
{
  const hintsIdx = src.search(/const ERR_HINTS\s*=\s*\{/)
  const hintsSrc = hintsIdx >= 0 ? 'const ERR_HINTS = ' + extractBlock(src, hintsIdx) : ''
  const hintFn = funcBlock('hintOf', false)
  const postFn = funcBlock('postMessageJson', true)
  ok(!!hintsSrc && !!hintFn && !!postFn, 'A0 提取到 ERR_HINTS / hintOf / postMessageJson')

  const sandbox = {
    JSON, String, Number, Object, Promise, globalThis: null, __resp: null, __path: '', __body: '',
    // postMessageJson 失败时会打一行日志（便于事后查 backend.log），vm 里给个空壳即可
    console: { error: function () {}, log: function () {}, warn: function () {} }
  }
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)
  const code = [
    hintsSrc,
    hintFn,
    postFn,
    'async function getAppToken(){ return "tk" }',
    'function currentCred(){ return { appId: "app1" } }',
    'async function apiFetch(path, init){ globalThis.__path = path; globalThis.__body = init && init.body; return globalThis.__resp() }',
    'this.__fn = postMessageJson;'
  ].join('\n')
  vm.runInContext(code, sandbox)

  const mkResp = (status, obj) => ({ ok: status >= 200 && status < 300, status: status, json: async () => obj })
  const run = async (resp) => {
    sandbox.__resp = () => resp
    try {
      const r = await sandbox.__fn('/v2/groups/g1/messages', { msg_type: 0, content: 'hi' })
      return { threw: false, r }
    } catch (e) {
      return { threw: true, msg: String((e && e.message) || e) }
    }
  }

  const main = async () => {
    // ① 正常：200 + id
    const a = await run(mkResp(200, { id: 'msg_1' }))
    ok(!a.threw, 'A1 200 + id 不抛错')
    eq(a.r && a.r.message_id, 'msg_1', 'A2 成功路径返回 message_id')
    eq(a.r && a.r.audit, false, 'A3 成功路径 audit=false')
    ok(String(sandbox.__path).indexOf('/v2/groups/g1/messages') >= 0, 'A4 打的是群消息端点')
    ok(String(sandbox.__body).indexOf('"content":"hi"') >= 0, 'A5 body 原样序列化发出')

    // ② 400 + 官方 code ⇒ 必须带 code 与 hint
    const b = await run(mkResp(400, { code: 11253, message: '接口无权限' }))
    ok(b.threw, 'A6 HTTP 400 抛错（不再静默）')
    ok(/11253/.test(b.msg || ''), 'A7 错误里带官方 code 11253', b.msg)
    ok(/平台未向本应用开放该接口/.test(b.msg || ''), 'A8 错误里带人话原因（hintOf）', b.msg)
    ok(/HTTP 400/.test(b.msg || ''), 'A9 错误里带 HTTP 状态', b.msg)

    // ③ 400 但上游没给 code ⇒ 仍要能看出是 HTTP 层失败
    const c = await run(mkResp(400, {}))
    ok(c.threw, 'A10 400 空响应体也抛错')
    ok(/HTTP 400/.test(c.msg || ''), 'A11 空响应体时用 HTTP 状态兜底', c.msg)

    // ④ 200 但 body.code≠0（QQ 有些错误走 200）
    const d = await run(mkResp(200, { code: 100016, message: 'secret invalid' }))
    ok(d.threw, 'A12 200 + code≠0 也抛错')
    ok(/100016/.test(d.msg || ''), 'A13 带出 code 100016', d.msg)
    ok(/App Secret/.test(d.msg || ''), 'A14 100016 翻成「App Secret 不正确」人话', d.msg)

    // ⑤ 2xx 空体 = 官方单聊「204 No Content 已送达」，不是失败；
    //    有响应体却缺 message_id 才是异常，必须抛错（不把未知响应当成功）。
    const e0 = await run(mkResp(204, {}))
    ok(!e0.threw && !!(e0.r && e0.r.noContent === true && e0.r.delivered === true),
      'A15 2xx 空体按官方单聊「已送达」放行（不是失败）', JSON.stringify(e0))
    const e = await run(mkResp(200, { foo: 'bar' }))
    ok(e.threw && /未返回 message_id/.test(e.msg || ''),
      'A16 有响应体但缺 message_id ⇒ 抛错且明确指向「未返回 message_id」', e.msg)

    // ⑥ 304023 / 304024 审核中 ⇒ 不抛错、audit=true、保留官方审核单号
    const f = await run(mkResp(200, { code: 304023, data: { message_audit: { audit_id: 'AUD_23' } } }))
    ok(!f.threw, 'A17 304023 审核中不抛错（不是失败）')
    eq(f.r && f.r.audit, true, 'A18 304023 保留 audit=true')
    eq(f.r && f.r.auditId, 'AUD_23', 'A18-1 304023 透出 message_audit.audit_id')
    const f2 = await run(mkResp(200, { code: 304024, data: { message_audit: { audit_id: 'AUD_24' } } }))
    ok(!f2.threw && !!(f2.r && f2.r.audit === true && f2.r.delivered === false),
      'A18-2 304024 回复消息审核中同样不是失败、且未送达', JSON.stringify(f2))
    eq(f2.r && f2.r.auditId, 'AUD_24', 'A18-3 304024 透出审核单号')

    // ⑦ 主动消息配额：本次线上失败最可能的真凶，必须翻成人话（否则用户只会反复重试）
    ok(/每月仅 4 条主动消息/.test(String(sandbox.hintOf(40073001))),
      'A19 40073001 翻成「每个群每月仅 4 条主动消息」', String(sandbox.hintOf(40073001)))
    ok(/频控冷却/.test(String(sandbox.hintOf(40034122))),
      'A20 40034122 翻成「平台频控冷却中」', String(sandbox.hintOf(40034122)))
  }
  main().then(finish).catch((e) => { ok(false, 'A 段执行异常', String((e && e.stack) || e)); finish() })
}

function finish() {
  console.log('\n=== B. 静态锚点：五处发送统一走 postMessageJson ===')
  ok(/return await postMessageJson\('\/v2\/groups\/' \+ groupOpenid \+ '\/messages', body\)/.test(src),
    'B1 sendGroupMessage 走统一入口')
  // 2026-11-16：频道增加 50056→纯文本的重试后，path 抽成局部变量，断言跟着结构走，
  // 但仍钉死「频道路径 = /channels/{cid}/messages」且走统一入口（D2/D3 再做函数体内核）。
  ok(/const path = '\/channels\/' \+ channelId \+ '\/messages'[\s\S]{0,400}postMessageJson\(path, body\)/.test(src),
    'B2 sendChannelMessage 走统一入口（频道路径无 /v2，见 D 段）')
  ok(/postMessageJson\('\/v2\/users\/' \+ targetOpenid \+ '\/messages', body\)/.test(src),
    'B3 sendC2cMessage 走统一入口')
  ok(/const r2 = await postMessageJson\(path, body\)[\s\S]{0,120}messageId: r2.message_id/.test(src),
    'B4 sendRichMessage 走统一入口且回填 messageId')
  ok(/const r2 = await postMessageJson\(path, body\)[\s\S]{0,160}message_id:\s*r2\.message_id \|\| r2\.auditId/.test(src),
    'B5 sendChannelMessageRaw 走统一入口并透出审核单号')
  // 旧缺陷形态必须绝迹：自己解析 id 后静默返回空串
  ok(!/return \{ message_id: j\.id \|\| '' \}/.test(src), 'B6 不再有「只取 j.id、失败返回空串」的旧实现')
  ok(!/return \{ messageId: j\.id \|\| ''/.test(src), 'B7 单聊不再有同类旧实现')
  ok(/function postMessageJson\(path, body\)[\s\S]{0,1800}hintOf\(code/.test(src),
    'B8 postMessageJson 内部用 hintOf 翻官方错误码')
  // 失败必须落日志：否则线上出事 backend.log 一片空白，只能靠用户截图猜（本次事故即如此）
  const logCount = (src.match(/console\.error\('\[qqClient\] 消息发送失败 /g) || []).length
  eq(logCount, 3, 'B9 三条失败分支都落日志（HTTP 失败 / code≠0 / 缺 message_id）')

  console.log('\n=== C. 上层如实透出（linkparser 降级链）===')
  const link = fs.readFileSync(LINK_PATH, 'utf8')
  ok(/errs\.push\(t\.mode \+ '：' \+ String\(\(r && \(r\.error \|\| r\.message\)\) \|\| '发送未成功'\)\)/.test(link),
    'C1 降级链把每层的 r.error 带进最终提示（不是只写「发送未成功」）')
  ok(/return failWithMd\('发送失败（已按卡片→无封面→纯文本逐层尝试）：' \+ errs\.join\('；'\)/.test(link),
    'C2 最终错误拼上每层原因')
  ok(/if \(r && r\.configured === false\)/.test(link),
    'C3 MOCK / 无凭据仍当场判失败（不降级、不算已发送）')

  // ── D. 官方端点路径契约 ────────────────────────────────────────────
  // 2026-11-16 实际事故：频道推送报 HTTP 404 + code 11001「不支持的调用」，
  // 根因是写成 /v2/channels/...。官方频道端点是**无 v2 前缀**的 /channels/...：
  //   · 官方文档「发送子频道消息」= POST /channels/{channel_id}/messages
  //   · botpy SDK：post_message → /channels/{channel_id}/messages
  //   · 官方 OAS：POST /channels/{channel_id}/messages
  // 群 /v2/groups、单聊 /v2/users 才带 v2。此前 verify-channel-deliver 只锚了
  // _resolveTaskChannels，没锚 qqClient 真实请求路径，故该 bug 长期未被拦。
  console.log('\n=== D. 官方端点路径契约：频道侧无 /v2 前缀 ===')
  const stripComment = (s) => s.split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n')
  const codeOnly = stripComment(src)

  ok(!/\/v2\/channels/.test(codeOnly),
    'D1 代码中不再出现 /v2/channels（注释除外）')

  const scm = funcBlock('sendChannelMessage', true) || ''
  ok(scm.length > 200, 'D2-0 提取自证：拿到 sendChannelMessage 函数体')
  // 锚定必须从**引号开头**：否则 /v2/channels/... 里的 "channels/" 会从中间被匹配上，
  // 变异成 /v2 前缀也照样绿（本段首版即踩此坑，已修）。
  ok(/'\/channels\/' \+ channelId \+ '\/messages'/.test(scm),
    'D2 sendChannelMessage 走 POST /channels/{cid}/messages')
  ok(!/\/v2\//.test(stripComment(scm)),
    'D3 sendChannelMessage 体内不含任何 /v2/ 路径')

  const pins = funcBlock('getChannelPins', true) || ''
  ok(/'\/channels\/' \+ channelId \+ '\/pins'/.test(pins),
    'D4 getChannelPins 走 /channels/{cid}/pins（同样无 v2）')

  const thr = funcBlock('getForumThreads', true) || ''
  // 2026-11-16：实现加了 trim/黑名单白名单后局部变量改叫 cid，判据同步接受 cid / channelId；
  // 路径仍必须从引号开头严格匹配（变异成 /v2 必红），并禁止回潮到错误的 j.data 解析。
  ok(/'\/channels\/' \+ (?:channelId|cid) \+ '\/threads'/.test(thr) &&
    !/j\.data\s*\|\|\s*\[\]/.test(thr) && /Array\.isArray\(j\.threads\)/.test(thr),
    'D5 getForumThreads 走 /channels/{cid}/threads（无 v2，且按官方 threads 解析）')

  const raw = funcBlock('sendChannelMessageRaw', true) || ''
  ok(raw.length > 100, 'D6-0 提取自证：拿到 sendChannelMessageRaw 函数体')
  ok(/targetType === 'channel' \? '\/channels\/' \+ targetId \+ '\/messages'/.test(raw),
    'D6 sendChannelMessageRaw 频道分支无 /v2')
  ok(/'\/v2\/users\/' \+ targetId/.test(raw) && /'\/v2\/groups\/' \+ targetId/.test(raw),
    'D7 群 / 单聊仍保留 /v2 前缀（没有被误删）')

  // 频道接口官方字段集无 msg_type（群/单聊才有），带上属脏 payload
  ok(!/msg_type/.test(stripComment(scm)),
    'D8 频道 payload 不含 msg_type（与官方字段集一致）')

  console.log('\n===============================================')
  console.log(fails.length === 0
    ? '全部通过 ' + pass + ' / ' + pass
    : '失败 ' + fails.length + ' 条 / 共 ' + (pass + fails.length))
  if (fails.length) { fails.forEach((f) => console.log(' - ' + f)); process.exit(1) }
}
