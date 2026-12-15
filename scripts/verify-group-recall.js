#!/usr/bin/env node
/* eslint-disable */
/**
 * 群撤回消息守卫（DELETE /v2/groups/{group_openid}/messages/{message_id}）
 *
 * 依据官方文档（2026-11-20 核对）：
 *   https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_openid_messages_message_id.delete.html
 *   · 10 QPS；发送超过 2 分钟不可撤回；
 *   · 群管理员可撤自己+普通成员消息（成员 ID 取自群事件 d.id）；普通成员只能撤自己发的；
 *   · 成功 HTTP 200 无响应体；失败 40061001 参数无效 / 40062003 无权限 /
 *     40064004 超时 / 50065001 撤回失败请重试。
 *
 * 本守卫锁住的核心缺陷（历史 bug）：旧 recallGroupMessage 用 apiFetch 后不检查 r.ok / code，
 * 任何失败都 return {recalled:true} —— 把官方失败伪装成成功（违反 fail-closed 铁律）。
 *
 * 运行：node scripts/verify-group-recall.js
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const F = {
  qq: path.join(ROOT, 'server/src/qqClient.js'),
  groups: path.join(ROOT, 'server/src/actions/groups.js'),
  page: path.join(ROOT, 'desktop/src/pages/group/Group.page.tsx'),
}
let pass = 0
const fails = []
function ok(name, cond, extra) {
  if (cond) { pass++ } else { fails.push(name + (extra ? '\n       → ' + extra : '')) }
}
function read(p) { return fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n') }
function balanced(src, open, oc, cc) {
  let d = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === oc) d++
    else if (src[i] === cc) { d--; if (d === 0) return src.slice(open, i + 1) }
  }
  return ''
}
function grabFn(src, name) {
  const re = new RegExp('(?:^|\\n)\\s*async\\s+function\\s+' + name + '\\s*\\(')
  const m = re.exec(src)
  if (!m) throw Error('miss ' + name)
  const open = src.indexOf('{', m.index + m[0].length)
  return src.slice(m.index, open) + balanced(src, open, '{', '}')
}

const QQ_SRC = read(F.qq)
const GROUPS_SRC = read(F.groups)
const PAGE_SRC = read(F.page)

console.log('=========== 群撤回消息守卫（官方 DELETE /messages/{id}）===========')
console.log('\n[A] 源码契约：官方路径 / 4 错误码人话 / 响应检查')

// A1 官方路径与 DELETE 方法
ok('A1 撤回走 DELETE /v2/groups/{gid}/messages/{mid}',
  /method: 'DELETE'/.test(QQ_SRC) &&
  /'\/v2\/groups\/'\s*\+\s*groupOpenid\s*\+\s*'\/messages\/'\s*\+\s*messageId/.test(QQ_SRC))

// A2 四个官方错误码均有人话映射
const CODE_HINTS = {
  40061001: '参数无效', 40062003: '无操作权限|群管理员',
  40064004: '撤回时限|2 分钟', 50065001: '撤回失败'
}
Object.keys(CODE_HINTS).forEach(c => {
  ok('A2 ERR_HINTS 含官方错误码 ' + c,
    new RegExp('\\b' + c + ':').test(QQ_SRC) && new RegExp(CODE_HINTS[c]).test(QQ_SRC))
})

// A3 真跑 hintOf 四码确实翻人话（不是只 grep）
let qqReal
try { qqReal = require(F.qq) } catch (e) { ok('A3 qqClient 可加载', false, String(e)) }
if (qqReal) {
  Object.keys(CODE_HINTS).forEach(c => {
    const h = qqReal.hintOf(Number(c), '')
    ok('A3 hintOf(' + c + ') 翻人话', new RegExp(CODE_HINTS[c]).test(h), h)
  })
  // A3b 未知码回退：不编造人话，用 fallback
  ok('A3b 未知码用 fallback（不编造）', qqReal.hintOf(99999999, 'FALLBACK') === 'FALLBACK')
}

// A4 撤回函数必须检查 r.ok 与 code（核心 fail-closed 修复）
const recallBody = grabFn(QQ_SRC, 'recallGroupMessage')
ok('A4a 撤回函数检查 !r.ok', /!r\.ok/.test(recallBody))
ok('A4b 撤回函数解析响应体 code', /j\.code/.test(recallBody) && /j\.err_code/.test(recallBody))
ok('A4c 失败码非 0 时抛错', /String\(code\)\s*!==\s*'0'/.test(recallBody) && /throw new Error/.test(recallBody))
ok('A4d 走 hintOf 翻人话', /hintOf\(/.test(recallBody))

// A5 action 层 idSafe 门禁保持（回归 verify-group-admin 的约束）
const recallAction = (() => {
  const i = GROUPS_SRC.indexOf("reg('group/recall'")
  return i < 0 ? '' : GROUPS_SRC.slice(i, GROUPS_SRC.indexOf("\n  reg('", i + 10) < 0 ? i + 600 : GROUPS_SRC.indexOf("\n  reg('", i + 10))
})()
ok('A5 group/recall action 对 gid/mid 过 idSafe', /idSafe\(payload\.groupOpenid/.test(recallAction) && /idSafe\(payload\.messageId/.test(recallAction))

// A6 前端 UI 展示权限/ID 来源文档要点
ok('A6 前端撤回说明含消息 ID 来源与权限提示', /群事件/.test(PAGE_SRC) && /群管理员/.test(PAGE_SRC) && /普通成员/.test(PAGE_SRC))

console.log('\n[B] 真跑 recallGroupMessage（vm 桩 apiFetch / getAppToken）')
async function main() {
  function loadFn(stubs, source) {
    const src = '(function(){' + grabFn(source || QQ_SRC, 'recallGroupMessage') + '\nreturn recallGroupMessage})()'
    const ctx = Object.assign({
      Math, Number, String, Buffer, JSON, Error, Date, Promise,
      safe: async (fn, mock) => { try { return { ok: true, configured: true, data: await fn() } } catch (e) { return { ok: false, configured: true, error: String(e && e.message || e) } } },
      isMock: () => false,
      getAppToken: async () => 'token', currentCred: () => ({ appId: 'app' }),
      hintOf: (c, m) => qqReal.hintOf(c, m)
    }, stubs || {})
    return vm.runInNewContext(src, ctx)
  }
  const GID = 'B2C3D4E5F6', MID = 'ABCDEF012345'

  // B1 成功：HTTP 200 无响应体 → recalled:true
  {
    const apiFetch = async () => ({ ok: true, status: 200, json: async () => ({}) })
    const fn = loadFn({ apiFetch })
    const r = await fn(GID, MID)
    ok('B1 成功（200 空体）→ recalled:true', r.ok && r.data.recalled === true && r.data.messageId === MID, r)
  }
  // B2 HTTP 200 + 业务 code 40064004（超 2 分钟）→ ok:false，不伪装
  {
    const apiFetch = async () => ({ ok: true, status: 200, json: async () => ({ code: 40064004, message: 'timeout' }) })
    const fn = loadFn({ apiFetch })
    const r = await fn(GID, MID)
    ok('B2 200+code 40064004 → ok:false 且人话含时限', !r.ok && /2 分钟|时限/.test(r.error), r)
  }
  // B3 HTTP 403（无权限）无响应体 → ok:false
  {
    const apiFetch = async () => ({ ok: false, status: 403, json: async () => ({}) })
    const fn = loadFn({ apiFetch })
    const r = await fn(GID, MID)
    ok('B3 HTTP 403 → ok:false，不返回 recalled:true', !r.ok && /403/.test(r.error), r)
  }
  // B4 HTTP 200 + code 40062003（无权限）→ ok:false 且人话含管理员
  {
    const apiFetch = async () => ({ ok: true, status: 200, json: async () => ({ code: 40062003 }) })
    const fn = loadFn({ apiFetch })
    const r = await fn(GID, MID)
    ok('B4 code 40062003 → ok:false 且人话含群管理员', !r.ok && /管理员/.test(r.error), r)
  }
  // B5 上游 50065001 → ok:false
  {
    const apiFetch = async () => ({ ok: true, status: 200, json: async () => ({ err_code: 50065001 }) })
    const fn = loadFn({ apiFetch })
    const r = await fn(GID, MID)
    ok('B5 err_code 50065001 → ok:false 且人话含重试', !r.ok && /重试/.test(r.error), r)
  }
  // B6 网络异常 apiFetch 抛错 → ok:false（safe 兜底）
  {
    const apiFetch = async () => { throw new Error('ECONNRESET') }
    const fn = loadFn({ apiFetch })
    const r = await fn(GID, MID)
    ok('B6 网络异常 → ok:false，不伪装成功', !r.ok && /ECONNRESET/.test(r.error), r)
  }

  console.log('\n[C] 变异翻红：抹掉响应检查必须失败')
  // C1 把 recallBody 里的「if (!r.ok || ...) throw」整段抹掉 → 所有失败都被当成功
  const mutant = recallBody.replace(/if \(!r\.ok[\s\S]*?\n    \}\n/, '')
  const okBlockGone = !/!r\.ok/.test(mutant)
  let mutantReportsSuccess = false
  try {
    const fn = loadFn({ apiFetch: async () => ({ ok: false, status: 403, json: async () => ({}) }) }, mutant)
    const r = await fn(GID, MID)
    mutantReportsSuccess = !!(r.ok && r.data.recalled === true)
  } catch (e) { /* 变异后语法坏也算翻红证据不足，靠 okBlockGone 兜底 */ }
  ok('C1 变异（去响应检查）→ 403 被误判成功（证明守卫锚点有效）',
    okBlockGone && mutantReportsSuccess,
    { okBlockGone, mutantReportsSuccess })

  const total = pass + fails.length
  console.log('\n结果: 通过 ' + pass + ' / 失败 ' + fails.length + '（共 ' + total + '）')
  if (fails.length) {
    console.log('\n失败明细：')
    fails.forEach((f, i) => console.log('  ' + (i + 1) + '. ' + f))
    process.exit(1)
  }
  console.log('全部通过 ✅')
}
main().catch(e => { console.error(e); process.exit(1) })
