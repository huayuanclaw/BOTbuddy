/**
 * 守卫：群消息发送的 msg_type 组包（server/src/qqClient.js）
 * ------------------------------------------------------------------
 * 用户实测（2026-12-09）：群聊发文本报「请求数据异常」，官方业务码 40011000。
 *
 * 根因：桌面「消息」页群聊输入条传的是字符串别名 msgType='text'（与单聊同一套语义），
 *   而 sendGroupMessage 的 else 分支把它当数字直接塞进请求体，于是 msg_type 变成 "text"。
 *   官方 msg_type 只认数字：0 文本 / 2 markdown / 7 富媒体 / 8 卡片 ⇒ 参数校验直接失败。
 *   其它调用点（网关传 0、订阅传结构化对象、关键词传 markdown 对象）本来就对，
 *   所以只有「桌面群聊输入条」这一条链路坏 —— 这也是为什么群推送一直正常。
 *
 * 手法：用 TS 的 AST 从 qqClient.js 原样取出函数，配 stub 依赖在 vm 里真跑，
 *   直接捕获最终要发给官方的请求体。不靠读源码自判。再做变异翻红。
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')
let ts = null
try { ts = require('typescript') } catch (e) {
  try { ts = require(path.join(__dirname, '..', 'desktop', 'node_modules', 'typescript')) } catch (e2) { ts = null }
}

const ROOT = path.resolve(__dirname, '..')
const SRC_PATH = 'server/src/qqClient.js'
const src = fs.readFileSync(path.join(ROOT, SRC_PATH), 'utf8')

let pass = 0, fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ❌ ' + name + (detail ? '\n       ↳ ' + detail : '')) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

// 用 AST 原样抠函数源码（绝不用大括号计数器：字符串里的大括号会带偏）
function grab(code, names) {
  const sf = ts.createSourceFile('x.js', code, ts.ScriptTarget.ES2020, true, ts.ScriptKind.JS)
  const out = {}
  const walk = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name && names.indexOf(node.name.text) >= 0) {
      out[node.name.text] = node.getText(sf)
    }
    ts.forEachChild(node, walk)
  }
  walk(sf)
  return out
}

// 沙箱：stub 掉上游依赖，只留被测函数真跑
function makeSandbox(code) {
  const captured = []
  const sandbox = {
    console, Date, Math, JSON, Number, String, Boolean, Array, Object, RegExp, Error, Promise, Set, Map,
    safe: async (fn) => {
      try { return { ok: true, configured: true, data: await fn() } }
      catch (e) { return { ok: false, configured: true, error: String((e && e.message) || e) } }
    },
    postMessageJson: async (p, body) => { captured.push({ path: p, body }); return { message_id: 'm_ok' } },
    bumpMsgSeq: () => 1,
    mdContent: (m) => (typeof m === 'string' ? m : String((m && m.content) || '')),
    kbLib: { normalizeOfficial: (k) => k }
  }
  const parts = grab(code, ['sendGroupMessage', 'groupMsgTypeNum'])
  if (Object.keys(parts).length < 2) return null
  const mod = parts.groupMsgTypeNum + '\n' + parts.sendGroupMessage +
    '\nmodule.exports = { sendGroupMessage, groupMsgTypeNum }'
  sandbox.module = { exports: {} }
  sandbox.exports = sandbox.module.exports
  try { vm.runInNewContext(mod, sandbox, { timeout: 5000 }) } catch (e) {
    console.log('    vm 运行失败：' + e.message)
    return null
  }
  return { M: sandbox.module.exports, captured }
}

const S = makeSandbox(src)
section('A. 装载')
ok('A0 两个函数从 qqClient.js 原样取出并在 vm 真跑',
  !!S && typeof S.M.sendGroupMessage === 'function', ts ? 'AST 提取失败' : '未安装 typescript')
if (!S) { console.log('\n结果: ' + pass + ' 通过 / ' + fail + ' 失败'); process.exit(1) }

const N = S.M.groupMsgTypeNum
section('B. msg_type 归一化（官方只认数字）')
ok('B1 数字原样透传 0/2/7/8', [0, 2, 7, 8].every(v => N(v) === v))
ok("B2 字符串 'text' → 0（本次报错的直接成因）", N('text') === 0)
ok("B3 字符串 'markdown' → 2", N('markdown') === 2)
ok("B4 字符串 'card'/'ark' → 8", N('card') === 8 && N('ark') === 8)
ok("B5 字符串 'image'/'file'/'media' → 7", N('image') === 7 && N('file') === 7 && N('media') === 7)
ok('B6 大小写/空白不敏感', N('TEXT') === 0 && N('Markdown') === 2 && N(' 2 ') === 2)
ok('B7 未知/空/null/undefined → 0（文本兜底，绝不产生非法值）',
  [N(''), N(null), N(undefined), N('乱写')].every(v => v === 0))

section('C. 真跑 sendGroupMessage，直接看请求体')
async function send(args) {
  const s = makeSandbox(src)
  await s.M.sendGroupMessage.apply(null, args)
  return { body: (s.captured[0] || {}).body, path: (s.captured[0] || {}).path }
}

async function main() {
  const c1 = await send(['GID1', '测试', 'text', 'MSG1'])
  ok("C1 文本别名 'text' → msg_type 是数字 0（不是字符串）",
    c1.body && c1.body.msg_type === 0, JSON.stringify(c1.body))
  ok('C2 content 原样字符串', c1.body && c1.body.content === '测试')
  ok('C3 msg_id / msg_seq 都带上（被动回复）',
    c1.body && c1.body.msg_id === 'MSG1' && c1.body.msg_seq === 1)
  ok('C4 路径带群 openid', c1.path === '/v2/groups/GID1/messages')

  const c2 = await send(['GID1', 'hello', 0])
  ok('C5 数字 0 仍原样（既有调用点不受影响）', c2.body && c2.body.msg_type === 0)

  const c3 = await send(['GID1', '正文', undefined, 'MSG2'])
  ok("C6 msgType 缺省 → 0（groups.js 的缺省路径）", c3.body && c3.body.msg_type === 0)

  const c4 = await send(['GID1', 12345, 'text'])
  ok('C7 数字 content 也转字符串（否则同样判参数异常）', c4.body && c4.body.content === '12345')

  const c5 = await send(['GID1', { markdown: '**粗**', msgId: 'MSG3' }])
  ok('C8 结构化 markdown → msg_type=2 且 content 必须空',
    c5.body && c5.body.msg_type === 2 && c5.body.content === '' &&
    c5.body.markdown && c5.body.markdown.content === '**粗**', JSON.stringify(c5.body))

  const c6 = await send(['GID1', { card: { title: 't' } }])
  ok('C9 结构化 card → msg_type=8 且 content 空',
    c6.body && c6.body.msg_type === 8 && c6.body.content === '')

  // 大小写变体归一成 2 后，正文必须挪进 markdown、content 清空 ——
  // 只把数字改对、字段放错，官方照样判参数异常。
  const c7 = await send(['GID1', '**粗体**', 'Markdown'])
  ok('C10 别名大小写变体 Markdown → msg_type=2 且正文进 markdown.content、content 为空',
    c7.body && c7.body.msg_type === 2 && c7.body.content === '' &&
    c7.body.markdown && c7.body.markdown.content === '**粗体**', JSON.stringify(c7.body))

  section('D. 富媒体发送不再「假绿」（静态接线断言）')
  const fnSrc = (grab(src, ['sendUrlMedia']).sendUrlMedia) || ''
  ok('D1 检查了响应状态', /if \(!r\.ok \|\| !fid\)/.test(fnSrc))
  ok('D2 拿不到文件标识一律视为失败',
    /j\.file_uuid \|\| j\.file_info \|\| j\.message_id/.test(fnSrc))
  ok('D3 错误信息带 HTTP 状态与官方 code（如实上报，不静默）',
    /HTTP ' \+ r\.status/.test(fnSrc) && /code ' \+ code/.test(fnSrc))

  section('E. 变异翻红')
  const m1code = src.replace(
    'const mt = groupMsgTypeNum((opts && opts.msgType) || msgType)',
    'const mt = (opts && opts.msgType) || msgType || 0'
  )
  const m1 = m1code === src ? null : makeSandbox(m1code)
  if (m1) await m1.M.sendGroupMessage('GID1', '测试', 'text', 'MSG1')
  ok("E1 变异「不做归一化」→ msg_type 退回字符串 'text'（线上报错的形态）",
    !!(m1 && m1.captured[0] && m1.captured[0].body.msg_type === 'text'),
    JSON.stringify(m1 && m1.captured[0] && m1.captured[0].body))

  const m2code = src.replace(
    "const text = raw == null ? '' : String(raw)",
    'const text = raw'
  )
  const m2 = m2code === src ? null : makeSandbox(m2code)
  if (m2) await m2.M.sendGroupMessage('GID1', 12345, 'text')
  ok('E2 变异「content 不转字符串」→ 数字原样进请求体',
    !!(m2 && m2.captured[0] && m2.captured[0].body.content === 12345))

  const m3code = src.replace('  return 0\n}', '  return undefined\n}')
  const m3 = m3code === src ? null : makeSandbox(m3code)
  const m3v = m3 ? m3.M.groupMsgTypeNum('乱写') : 0
  ok('E3 变异「未知值不兜底」→ 返回 undefined（请求体出现非法值）', m3v === undefined, String(m3v))

  console.log('\n结果: ' + pass + ' 通过 / ' + fail + ' 失败')
  process.exit(fail ? 1 : 0)
}

main().catch(e => { console.error('ERR', e && e.stack || e); process.exit(1) })
