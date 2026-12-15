#!/usr/bin/env node
/* eslint-disable */
/**
 * 群审批/禁言/策略守卫（官方文档 2026-11-20 核对，9 接口）：
 *   POST /v2/groups/{gid}/approval_join_request/{mid}（60QPM，管理员，op=approve|decline，
 *        decline 可带 join_request_id/reject_reason/add_to_member_blacklist）
 *   GET  /v2/groups/{gid}/restrict_chat_setting（30QPM，global_rule{mode,schedule_rules,recurring_rules}+members[]）
 *   POST /v2/groups/{gid}/restrict_chat_setting（60QPM，members[] op=add|update|del，≤20，≤30天）
 *   GET  /v2/groups/join_approval_strategy（60QPM，cursor+limit≤50，strategies[]+next_cursor）
 *   POST /v2/groups/join_approval_strategy（group_openids|group_ids 二选一互斥，≤100，每bot≤20）
 *   PATCH/DELETE /v2/groups/join_approval_strategy/{id}（60QPM）
 *   POST .../{id}/execute（60QPM，异步约10分钟，无请求体）
 *   POST .../{id}/whitelist_users（op=add|del，≤10000，总量10W）
 *
 * 锁住的历史缺陷：
 *   ①delete/update strategy 裸 apiFetch 不检查 r.ok → 11253/404/5xx 全伪装「已删除/已修改」；
 *   ②getMuteSetting 空响应 fail-open 成 {mode:'none',members:[]} → 截图「none · 0」假成功；
 *   ③muteMember 只有 add/del 无 update（文档三操作）；execute 多传官方不认的 openids；
 *   ④白名单单次上限只在 action 层、总量 10W 全链路无校验；策略 UI 只能停用不能启用。
 *
 * 运行：node scripts/verify-group-approval-mute-strategy.js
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
function read(p) { return fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n').replace(/\0/g, '') }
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

console.log('=========== 群审批/禁言/策略守卫（官方 9 接口）===========')
console.log('\n[A] 源码契约：文档字段 / 响应校验 / fail-closed')

// A1 禁言读取空响应 fail-closed
const gms = grabFn(QQ_SRC, 'getMuteSetting', true)
ok('A1 禁言读取空响应 fail-closed（不再伪装 none/0）',
  /!d\.global_rule && !Array\.isArray\(d\.members\)/.test(gms) && /throw new Error/.test(gms))
ok('A2 禁言读取透出官方 global_rule 定时/周期规则 + members 全字段',
  /schedule_rules/.test(gms) && /recurring_rules/.test(gms) && /mute_expire_at|members/.test(gms))

// A3 成员禁言 op=add|update|del + 30 天上限
const mm = grabFn(QQ_SRC, 'muteMember', true)
ok('A3 成员禁言支持 op=add|update|del',
  /'add', 'update', 'del'/.test(mm) && /\['add', 'update', 'del'\]/.test(mm))
ok('A4 成员禁言限制 ≤30 天',
  /30 \* 24 \* 3600/.test(mm) && /throw new Error/.test(mm))

// A5 update/delete strategy 检查 r.ok（fail-closed）
const upd = grabFn(QQ_SRC, 'updateJoinApprovalStrategy', true)
const del = grabFn(QQ_SRC, 'deleteJoinApprovalStrategy', true)
ok('A5 PATCH 策略检查 r.ok===false',
  /r\.ok === false/.test(upd) && /throw new Error/.test(upd))
ok('A6 DELETE 策略检查 r.ok===false（不再无条件 deleted:true）',
  /r\.ok === false/.test(del) && /throw new Error/.test(del))

// A7 update 支持 group_action
ok('A7 PATCH 策略支持官方 group_action(op=add|del)',
  /group_action/.test(upd) && /group_openids/.test(upd) && /group_ids/.test(upd))

// A8 execute 无请求体
const exe = grabFn(QQ_SRC, 'executeJoinApprovalStrategy', true)
ok('A8 execute 无 openids 请求体（官方文档 execute 无 body）',
  /\/execute', \{\}/.test(exe) && !/b\.openids/.test(exe))

// A9 白名单单次 ≤10000
const wl = grabFn(QQ_SRC, 'setStrategyWhitelist', true)
ok('A9 白名单单次 ≤10000（qqClient 层也校验）',
  /ids\.length > 10000/.test(wl) && /throw new Error/.test(wl))

// A10 策略列表 limit ≤50
const list = grabFn(QQ_SRC, 'listJoinApprovalStrategies', true)
ok('A10 策略列表 limit 钳制 1~50', /Math\.min\(50/.test(list) && /Math\.max\(1/.test(list))

// A11 审批请求体字段
const apj = grabFn(QQ_SRC, 'approveJoinRequest', true)
ok('A11 审批支持 op/join_request_id/reject_reason/add_to_member_blacklist',
  /join_request_id/.test(apj) && /reject_reason/.test(apj) && /add_to_member_blacklist/.test(apj))

// A12~A17：2026-12-12 按官方文档复核补齐的防线
ok('A12 审批 op 严格校验（非法值绝不静默当 approve）',
  /op !== 'approve' && op !== 'decline'/.test(apj) && /throw new Error/.test(apj))
const createS = grabFn(QQ_SRC, 'createJoinApprovalStrategy', true)
ok('A13 创建策略：group_openids / group_ids 二选一互斥且各 ≤100',
  /gos\.length && gids\.length/.test(createS) && /> 100/.test(createS) && /b\.group_openids = gos/.test(createS))
ok('A14 创建/修改策略 expire_at 校验 RFC3339',
  /expire_at 必须是 RFC3339/.test(createS) && /expire_at 必须是 RFC3339/.test(upd))
ok('A15 PATCH group_action 群标识互斥并校验 op',
  /group_action 的 group_openids 与 group_ids 互斥/.test(upd) && /group_action\.op 只能是 add \/ del/.test(upd))
const gjr = grabFn(QQ_SRC, 'getJoinRequests', true)
ok('A16 入群申请列表传官方 cursor+limit（默认20/最大50）',
  /'cursor=' \+ encodeURIComponent/.test(gjr) && /Math\.min\(50/.test(gjr) && /'limit=' \+ lim/.test(gjr))
ok('A17 白名单号码必须为 QQ 数字串', /白名单只能填/.test(wl) && /5~12 位 QQ 号码/.test(wl))
// 说明块已统一为 BriefNote（默认一行摘要 + 点「详情」展开），守卫改按块校验：
// 官方口径仍必须留在详情里，且 11253 只能写成条件返回，不能写成必然前提。
const NOTE_BLOCKS = PAGE_SRC.match(/<BriefNote[\s\S]*?<\/BriefNote>/g) || []
const approvalNotes = NOTE_BLOCKS.filter(b => /approval_join_request/.test(b))
const strategyNotes = NOTE_BLOCKS.filter(b => /join_approval_strategy/.test(b))
const checkedNotes = [...approvalNotes, ...strategyNotes]
ok('A18 审批/策略说明不再把 11253 写成必然前提（实测接口对本机器人可用）',
  approvalNotes.length === 1 && strategyNotes.length === 1 && checkedNotes.every(b => /若返回 11253/.test(b)) &&
  !checkedNotes.some(b => /属应用级白名单（11253）|属内邀能力（11253）/.test(b)), checkedNotes.join('\n'))

console.log('\n[B] 纯函数真跑：响应解析 / URL / 请求体')

// qqClient 真跑夹具：stub apiGet/apiPostJson/apiFetch/safe + 环境桩
function loadQq(names, handler) {
  const calls = []
  const ctx = {
    String, Number, Math, Array, Object, isFinite, encodeURIComponent, Date, JSON,
    apiGet: async (p) => { calls.push({ kind: 'get', path: p }); return handler(p) },
    apiPostJson: async (p, b) => { calls.push({ kind: 'post', path: p, body: b }); return handler(p, b) },
    apiFetch: async (p, init) => { calls.push({ kind: init.method || 'get', path: p, body: init.body ? JSON.parse(init.body) : undefined }); return handler(p, init) },
    getAppToken: async () => 'tk',
    currentCred: () => ({ appId: 'app' }),
    hintOf: (c, f) => 'HINT:' + (f || c),
    safe: async (fn) => { try { return { ok: true, configured: true, data: await fn() } } catch (e) { return { ok: false, configured: true, error: String((e && e.message) || e) } } }
  }
  const src = grabFn(QQ_SRC, 'rfc3339Beijing', false) + '\n' + names.map(n => grabFn(QQ_SRC, n, true)).join('\n')
  const factory = vm.runInNewContext('(function(){' + src + '\nreturn {' + names.join(',') + '}})()', ctx)
  return { fns: factory, calls }
}

;(async () => {
  // B1 禁言读取：正常响应保留字段
  {
    const { fns } = loadQq(['getMuteSetting'], () => ({ data: { global_rule: { mode: 'schedule', schedule_rules: [1], recurring_rules: [2] }, members: [{ member_openid: 'X', mute_expire_at: 't' }] } }))
    const r = await fns.getMuteSetting('G')
    ok('B1 禁言读取保留 mode/规则/members', r.ok && r.data.mode === 'schedule' && r.data.schedule_rules.length === 1 && r.data.members.length === 1, JSON.stringify(r))
  }
  // B2 禁言读取：空响应 fail-closed
  {
    const { fns } = loadQq(['getMuteSetting'], () => ({ data: {} }))
    const r = await fns.getMuteSetting('G')
    ok('B2 禁言空响应 → ok:false（不显示 none·0 假成功）', r.ok === false && /fail-closed/.test(r.error), r.error)
  }
  // B3 成员禁言 op=update 请求体
  {
    const { fns, calls } = loadQq(['muteMember'], () => ({}))
    const r = await fns.muteMember('G', 'M', { op: 'update', duration: 300 })
    const body = calls[0].body
    ok('B3 成员禁言 update → members[0].op=update + mute_expire_at',
      r.ok && body.members[0].op === 'update' && !!body.members[0].mute_expire_at, JSON.stringify(body))
  }
  // B4 成员禁言 >30天 fail-closed
  {
    const { fns } = loadQq(['muteMember'], () => ({}))
    const r = await fns.muteMember('G', 'M', { op: 'add', duration: 31 * 24 * 3600 })
    ok('B4 超过 30 天 → ok:false', r.ok === false && /30 天/.test(r.error), r.error)
  }
  // B5 delete strategy：HTTP 403 → fail-closed
  {
    const resp = { ok: false, status: 403, json: async () => ({}) }
    const { fns } = loadQq(['deleteJoinApprovalStrategy'], () => resp)
    const r = await fns.deleteJoinApprovalStrategy('S')
    ok('B5 DELETE 策略 HTTP403 → ok:false（不再伪 deleted:true）', r.ok === false && /HTTP 403/.test(r.error), r.error)
  }
  // B6 delete strategy：成功 → deleted:true
  {
    const resp = { ok: true, status: 200, json: async () => ({}) }
    const { fns } = loadQq(['deleteJoinApprovalStrategy'], () => resp)
    const r = await fns.deleteJoinApprovalStrategy('S')
    ok('B6 DELETE 策略 HTTP200 → deleted:true', r.ok === true && r.data.deleted === true, JSON.stringify(r))
  }
  // B7 PATCH strategy：HTTP 404 → fail-closed
  {
    const resp = { ok: false, status: 404, json: async () => ({}) }
    const { fns } = loadQq(['updateJoinApprovalStrategy'], () => resp)
    const r = await fns.updateJoinApprovalStrategy('S', { isEnable: 'off' })
    ok('B7 PATCH 策略 HTTP404 → ok:false', r.ok === false && /HTTP 404/.test(r.error), r.error)
  }
  // B8 execute 无请求体
  {
    const { fns, calls } = loadQq(['executeJoinApprovalStrategy'], () => ({}))
    await fns.executeJoinApprovalStrategy('S')
    const c = calls[0]
    ok('B8 execute POST body={}（无 openids）', c.kind === 'post' && /\/execute$/.test(c.path) && JSON.stringify(c.body) === '{}', JSON.stringify(c))
  }
  // B9 白名单 10001 → fail-closed
  {
    const big = Array.from({ length: 10001 }, (_, i) => String(i))
    const { fns } = loadQq(['setStrategyWhitelist'], () => ({}))
    const r = await fns.setStrategyWhitelist('S', 'add', big)
    ok('B9 白名单 10001 个 → ok:false', r.ok === false && /10000/.test(r.error), r.error)
  }
  // B10 审批请求体带 decline 字段
  {
    const { fns, calls } = loadQq(['approveJoinRequest'], () => ({}))
    await fns.approveJoinRequest('G', 'M', { op: 'decline', joinRequestId: 'J', rejectReason: 'r', addToBlacklist: true })
    const body = calls[0].body
    ok('B10 审批 decline 带 join_request_id/reject_reason/add_to_member_blacklist',
      body.op === 'decline' && body.join_request_id === 'J' && body.reject_reason === 'r' && body.add_to_member_blacklist === true, JSON.stringify(body))
  }
  // B11 入群申请分页：游标与 limit 真跑
  {
    const { fns, calls } = loadQq(['getJoinRequests'], () => ({ list: [{ join_request_id: 'J', member_openid: 'M', username: 'n' }], next_cursor: 'CUR2' }))
    const r = await fns.getJoinRequests('G', 'CUR1', 30)
    ok('B11 申请列表带 cursor/limit 且透出 next_cursor',
      /cursor=CUR1/.test(calls[0].path) && /limit=30/.test(calls[0].path) && r.data.list.length === 1 && r.data.next_cursor === 'CUR2', JSON.stringify(calls))
  }
  // B12 审批非法 op fail-closed（不静默通过）
  {
    const { fns, calls } = loadQq(['approveJoinRequest'], () => ({}))
    const r = await fns.approveJoinRequest('G', 'M', { op: 'APPROVE_TYPO' })
    ok('B12 审批非法 op → ok:false 且零请求下发', r.ok === false && calls.length === 0 && /op 非法/.test(r.error), JSON.stringify(r))
  }
  // B13 策略创建群标识互斥 / 过期时间格式
  {
    const { fns, calls } = loadQq(['createJoinApprovalStrategy'], () => ({ strategy_id: 'st1' }))
    const both = await fns.createJoinApprovalStrategy({ groupOpenids: ['G1'], groupIds: ['12345'] })
    const badTime = await fns.createJoinApprovalStrategy({ groupOpenids: ['G1'], expireAt: '2027-01-01' })
    const good = await fns.createJoinApprovalStrategy({ groupOpenids: ['G1'], expireAt: '2027-08-05T15:30:16+08:00', isEnable: 'on' })
    ok('B13 创建策略互斥/时间格式 fail-closed，合法请求正常下发',
      both.ok === false && /互斥/.test(both.error) && badTime.ok === false && /RFC3339/.test(badTime.error) &&
      good.ok === true && calls.length === 1 && calls[0].body.is_enable === 'on', JSON.stringify({ both, badTime, good, calls }))
  }
  // B14 PATCH group_action 互斥 fail-closed
  {
    const { fns, calls } = loadQq(['updateJoinApprovalStrategy'], () => ({}))
    const r = await fns.updateJoinApprovalStrategy('S', { groupAction: { op: 'add', groupOpenids: ['G1'], groupIds: ['12345'] } })
    ok('B14 PATCH group_action 双群标识 → ok:false 且零下发', r.ok === false && calls.length === 0 && /互斥/.test(r.error), JSON.stringify(r))
  }
  // B15 白名单非法号码 fail-closed
  {
    const { fns, calls } = loadQq(['setStrategyWhitelist'], () => ({}))
    const r = await fns.setStrategyWhitelist('S', 'add', ['12345', 'abc'])
    ok('B15 白名单非数字号码 → ok:false 且零下发', r.ok === false && calls.length === 0 && /QQ 号码/.test(r.error), JSON.stringify(r))
  }

  console.log('\n[C] 变异翻红：抹掉 DELETE 策略 r.ok 检查，HTTP403 应被伪成功')
  {
    const mutated = del.replace(/if \(r && r\.ok === false\)[^\n]*\n/, '')
    const resp = { ok: false, status: 403, json: async () => ({}) }
    const ctx = {
      String, Number, Array, Object, Date, JSON,
      apiFetch: async () => resp,
      getAppToken: async () => 'tk', currentCred: () => ({ appId: 'app' }), hintOf: (c, f) => 'HINT:' + (f || c),
      safe: async (fn) => { try { return { ok: true, data: await fn() } } catch (e) { return { ok: false, error: String(e) } } }
    }
    const mfn = vm.runInNewContext('(function(){' + mutated + '\nreturn deleteJoinApprovalStrategy})()', ctx)
    const mr = await mfn('S')
    ok('C1 变异后 HTTP403 仍 deleted:true（守卫确实依赖 r.ok 检查）', mr.ok === true && mr.data.deleted === true, JSON.stringify(mr))
  }
  // C2 抹掉 op 校验：非法 op 会被静默批成 approve ⇒ B12 必须翻红
  {
    const mutated = apj.replace("if (op !== 'approve' && op !== 'decline')", 'if (false)')
    const calls = []
    const ctx = {
      String, Number, Math, Array, Object, Date, JSON,
      apiPostJson: async (p, b) => { calls.push({ p, b }); return {} },
      getAppToken: async () => 'tk', currentCred: () => ({ appId: 'app' }),
      hintOf: (c, f) => String(f || c),
      safe: async (fn) => { try { return { ok: true, data: await fn() } } catch (e) { return { ok: false, error: String(e.message || e) } } }
    }
    const fn = vm.runInNewContext('(function(){' + mutated + '\nreturn approveJoinRequest})()', ctx)
    const r = await fn('G', 'M', { op: 'APPROVE_TYPO' })
    ok('C2 变异掉 op 校验后非法值被批成 approve（守卫确实依赖该校验）',
      r.ok === true && calls.length === 1 && calls[0].b.op === 'APPROVE_TYPO', JSON.stringify({ r, calls }))
  }
  // C3 抹掉创建策略互斥校验：双群标识会被静默下发（官方会报错）⇒ A13/B13 必须翻红
  {
    const mutated = createS.replace('if (gos.length && gids.length)', 'if (false)')
    const calls = []
    const ctx = {
      String, Number, Math, Array, Object, Date, JSON,
      apiPostJson: async (p, b) => { calls.push({ p, b }); return {} },
      getAppToken: async () => 'tk', currentCred: () => ({ appId: 'app' }), hintOf: (c, f) => String(f || c),
      safe: async (fn) => { try { return { ok: true, data: await fn() } } catch (e) { return { ok: false, error: String(e.message || e) } } }
    }
    const fn = vm.runInNewContext('(function(){' + mutated + '\nreturn createJoinApprovalStrategy})()', ctx)
    const r = await fn({ groupOpenids: ['G1'], groupIds: ['12345'] })
    ok('C3 变异掉互斥校验后非法双群标识不再被拒（守卫确实依赖该校验）',
      r.ok === true && calls.length === 1, JSON.stringify({ r, calls }))
  }

  const total = pass + fails.length
  console.log('\n========================================')
  console.log('结果: ' + pass + '/' + total + ' 通过' + (fails.length ? '，失败 ' + fails.length : '，全绿'))
  if (fails.length) { fails.forEach(f => console.log('  ✗ ' + f)); process.exit(1) }
  process.exit(0)
})().catch(e => { console.error('守卫异常:', e); process.exit(2) })
