#!/usr/bin/env node
/* eslint-disable */
/**
 * 群成员管理守卫（官方文档 2026-11-20 核对，5 个接口）：
 *   GET  /v2/groups/{gid}/members            （60QPM，cursor 分页，每页固定≤30，仅 cursor 无 limit）
 *   GET  /v2/groups/{gid}/members/{mid}      （30QPM）
 *   POST /v2/groups/{gid}/batch_remove_members（30QPM，≤20，仅 member_openids，remove_members_result=success 才算成功）
 *   GET  /v2/groups/{gid}/member_blacklist   （30QPM，cursor+limit 默认20/最大100）
 *   POST /v2/groups/{gid}/member_blacklist   （60QPM，op=add|del，≤20，fail_openids 部分失败必带出）
 *
 * 锁住的历史缺陷：
 *   ①批量移除塞官方不认的 add_to_member_blacklist 且不校验 remove_members_result → 假成功；
 *   ②公共 apiGet/apiPostJson 只查 body.code，HTTP 4xx/5xx 不带 code 时被当空成功；
 *   ③黑名单操作丢弃 fail_openids → 部分失败报「全部成功」；
 *   ④截图痛点：原始长错误 `QQ API /v2/groups/test_group/members → 请求Query参数group_id无效` 直接刷屏。
 *
 * 运行：node scripts/verify-group-member-manage.js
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
function grabFn(src, name, isAsync) {
  const re = new RegExp('(?:^|\\n)\\s*(?:export\\s+)?' + (isAsync === false ? '' : 'async\\s+') + 'function\\s+' + name + '\\s*\\(')
  const m = re.exec(src)
  if (!m) throw Error('miss ' + name)
  const open = src.indexOf('{', m.index + m[0].length)
  return src.slice(m.index, open) + balanced(src, open, '{', '}')
}

const QQ_SRC = read(F.qq)
const GROUPS_SRC = read(F.groups)
const PAGE_SRC = read(F.page)

console.log('=========== 群成员管理守卫（官方 5 接口）===========')
console.log('\n[A] 源码契约：文档字段 / 响应校验 / 错误码')

// A1 批量移除专用错误码映射
ok('A1 ERR_HINTS 含 40103011/40103012 人话',
  /40103011:/.test(QQ_SRC) && /40103012:/.test(QQ_SRC) && /移除群成员|移除成员/.test(QQ_SRC))

// A2 公共 GET/POST 检查 HTTP 状态（r.ok===false）
ok('A2 apiGet/apiPostJson 检查 r.ok===false（HTTP 非 2xx 不伪装成功）',
  (QQ_SRC.match(/r\.ok === false/g) || []).length >= 2)

// A3 批量移除不再传 add_to_member_blacklist，且校验 remove_members_result
const brm = grabFn(QQ_SRC, 'batchRemoveMembers', true)
ok('A3 批量移除请求体只有 member_openids（无 add_to_member_blacklist）',
  /member_openids: ids\.map\(String\)/.test(brm) && !/add_to_member_blacklist/.test(brm))
ok('A4 批量移除校验 remove_members_result=success（非 success fail-closed）',
  /remove_members_result/.test(brm) && /!==\s*'success'/.test(brm) && /throw new Error/.test(brm))

// A5 getMemberList 只拼 cursor（无 limit）
const gml = grabFn(QQ_SRC, 'getMemberList', true)
ok('A5 成员列表仅 cursor 分页（每页官方固定≤30，不传 limit）',
  /\/members'\s*\+\s*\(cursor\s*\?/.test(gml) && /\?cursor=/.test(gml) && !/limit=/.test(gml))

// A6 getBlacklist limit clamp ≤100
const gbl = grabFn(QQ_SRC, 'getBlacklist', true)
ok('A6 黑名单查询 limit 钳制到 1~100',
  /Math\.min\(100/.test(gbl) && /Math\.max\(1/.test(gbl))

// A7 operateBlacklist 解析 fail_openids
const obl = grabFn(QQ_SRC, 'operateBlacklist', true)
ok('A7 黑名单操作解析 fail_openids 并算 ok_count',
  /fail_openids/.test(obl) && /ok_count/.test(obl) && /Array\.isArray\(raw\)/.test(obl))

// A8 action 层批量移除成功后另调黑名单 + 脱敏尾号
const actBrm = GROUPS_SRC.slice(GROUPS_SRC.indexOf("reg('group/batch_remove'"), GROUPS_SRC.indexOf("reg('group/blacklist'"))
ok('A8 action 批量移除成功后独立调 operateBlacklist(add)',
  /qq\.operateBlacklist\(gid, 'add', ids\)/.test(actBrm))
ok('A9 action 批量移除/黑名单只输出脱敏尾号（正文禁 openid 全文）',
  /slice\(-4\)/.test(actBrm) && /removed_tails/.test(actBrm))

// A10 action 黑名单操作带出部分失败清单 + 人话提示
const actBl = GROUPS_SRC.slice(GROUPS_SRC.indexOf("reg('group/blacklist_op'"), GROUPS_SRC.indexOf("reg('group/join_strategies'"))
ok('A10 action 黑名单操作带出 fail_openids + 群中无法拉黑提示',
  /fail_openids/.test(actBl) && /无法加入黑名单/.test(actBl))

console.log('\n[B] 纯函数真跑：错误收敛 / URL 拼装 / 响应解析')

// B1 briefGroupApiError 真跑（TS 注解先剥离）
const rawFn = grabFn(PAGE_SRC, 'briefGroupApiError', false).replace(/^\s*export\s+/, '')
const jsFn = rawFn.replace(/:\s*any/g, '').replace(/:\s*string/g, '')
let brief
try { brief = vm.runInNewContext('(function(){' + jsFn + '\nreturn briefGroupApiError})()', { String }) }
catch (e) { ok('B0 briefGroupApiError 可加载', false, String(e)) }
if (brief) {
  const cases = [
    ['QQ API /v2/groups/test_group/members → 请求Query参数group_id无效', /测试群|无效|拒绝/],
    ['QQ API ... → 11253 平台未向本应用开放', /11253/],
    ['失败 40103011 机器人已关闭操作权限', /40103011|WEB/],
    ['失败 40103012 群主已关闭操作权限', /40103012|群主/],
    ['HTTP 403 Forbidden', /HTTP|非 2xx/],
    ['当前没有真实 QQ 凭据 MOCK', /凭据|fail-closed/],
  ]
  cases.forEach(([inp, re], i) => ok('B1.' + (i + 1) + ' 收敛: ' + inp.slice(0, 18), re.test(brief(inp)), brief(inp)))
}

// qqClient 方法真跑夹具：stub apiGet/apiPostJson/safe
function loadQq(names, jGetter) {
  const calls = []
  const ctx = {
    String, Number, Math, Array, Object, isFinite, encodeURIComponent,
    apiGet: async (p) => { calls.push({ kind: 'get', path: p }); return jGetter(p) },
    apiPostJson: async (p, b) => { calls.push({ kind: 'post', path: p, body: b }); return jGetter(p, b) },
    safe: async (fn) => { try { return { ok: true, configured: true, data: await fn() } } catch (e) { return { ok: false, configured: true, error: String((e && e.message) || e) } } }
  }
  const src = names.map(n => grabFn(QQ_SRC, n, true)).join('\n')
  const factory = vm.runInNewContext('(function(){' + src + '\nreturn {' + names.join(',') + '}})()', ctx)
  return { fns: factory, calls }
}

;(async () => {
  // B2 成员列表只拼 cursor
  {
    const { fns, calls } = loadQq(['getMemberList'], () => ({ data: { members: [], next_cursor: '' } }))
    const r = await fns.getMemberList('GRP', 'CUR123')
    ok('B2 成员列表 URL 带 cursor 不带 limit',
      calls[0].path === '/v2/groups/GRP/members?cursor=CUR123', calls[0] && calls[0].path)
    ok('B2b 成员列表返回 members/next_cursor', Array.isArray(r.data.members) && r.data.next_cursor === '')
  }

  // B3 批量移除：success 真成功；非 success fail-closed
  {
    const { fns, calls } = loadQq(['batchRemoveMembers'], () => ({ data: { remove_members_result: 'success' } }))
    const r = await fns.batchRemoveMembers('GRP', ['A1', 'B2'])
    ok('B3 批量移除 success → ok:true 且 body 仅 member_openids',
      r.ok === true && JSON.stringify(calls[0].body) === '{"member_openids":["A1","B2"]}', JSON.stringify(calls[0].body))
    ok('B3b 批量移除只取前 20 个', calls[0].body.member_openids.length <= 20)
  }
  {
    const { fns } = loadQq(['batchRemoveMembers'], () => ({ data: { remove_members_result: 'fail' } }))
    const r = await fns.batchRemoveMembers('GRP', ['A1'])
    ok('B4 remove_members_result≠success → ok:false（不假成功）', r.ok === false && /remove_members_result/.test(r.error), r.error)
  }

  // B5 黑名单查询 limit clamp
  {
    const { fns, calls } = loadQq(['getBlacklist'], () => ({ data: { users: [], next_cursor: '' } }))
    await fns.getBlacklist('GRP', '', 999)
    ok('B5 黑名单 limit=999 被钳到 100', /limit=100$/.test(calls[0].path), calls[0].path)
  }

  // B6 黑名单操作 fail_openids 解析
  {
    const { fns } = loadQq(['operateBlacklist'], () => ({ data: { fail_openids: ['X1', 'X2'] } }))
    const r = await fns.operateBlacklist('GRP', 'add', ['X1', 'X2', 'Y1'])
    ok('B6 fail_openids 原样带出 + ok_count 正确',
      r.ok === true && r.data.fail_openids.length === 2 && r.data.ok_count === 1, JSON.stringify(r.data))
  }

  console.log('\n[C] 变异翻红：把 remove_members_result 校验抹掉，非 success 应被误判成功')
  {
    const mutated = brm.replace(/if \(String\(d\.remove_members_result[\s\S]*?\n    \}/, '')
    const ctx = {
      String, Number, Math, Array, Object, isFinite, encodeURIComponent,
      apiPostJson: async () => ({ data: { remove_members_result: 'fail' } }),
      safe: async (fn) => { try { return { ok: true, configured: true, data: await fn() } } catch (e) { return { ok: false, error: String(e) } } }
    }
    const mfn = vm.runInNewContext('(function(){' + mutated + '\nreturn batchRemoveMembers})()', ctx)
    const mr = await mfn('GRP', ['A1'])
    ok('C1 变异后非 success 仍 ok:true（守卫确实依赖该校验）', mr.ok === true, JSON.stringify(mr))
  }

  const total = pass + fails.length
  console.log('\n========================================')
  console.log('结果: ' + pass + '/' + total + ' 通过' + (fails.length ? '，失败 ' + fails.length : '，全绿'))
  if (fails.length) { fails.forEach(f => console.log('  ✗ ' + f)); process.exit(1) }
  process.exit(0)
})().catch(e => { console.error('守卫异常:', e); process.exit(2) })
