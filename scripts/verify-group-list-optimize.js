#!/usr/bin/env node
/* eslint-disable */
/**
 * 群列表优化守卫（官方文档驱动 · 2026-11-20）
 *
 * 依据：
 *   · join_request_list：GET /v2/groups/{gid}/join_request_list，30 QPM，需群管理员；
 *     JoinRequest 字段 join_request_id/risk_tips/union_openid/member_openid/username/
 *     apply_at/apply_source/invited_by/bot/verify_info；响应 list + next_cursor。
 *   · group_add_robot：GROUP_ADD_ROBOT 事件体 d 含 timestamp(Unix 秒)/op_member_openid/
 *     union_group_openid；这些真值本地已落 webhook_events.d，此前群列表没用。
 *
 * 锁定四项改动：
 *   ① 入群审批字段 snake/camel 错配修复（来源恒显主动申请、审批参数取不到）；
 *   ② 官方资料未获取的长技术错误收敛成人话短提示（不再把 11253 原文铺卡片）；
 *   ③ 入群事件真值 GROUP_ADD_ROBOT → 群卡片 joinedAt/invitedByShort（脱敏尾号）；
 *   ④ 选中群待审批角标（一次一群，失败 -1 不显示，fail-closed）。
 *
 * 运行：node scripts/verify-group-list-optimize.js
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const F = {
  qq: path.join(ROOT, 'server/src/qqClient.js'),
  groups: path.join(ROOT, 'server/src/actions/groups.js'),
  registry: path.join(ROOT, 'server/src/groupRegistry.js'),
  fields: path.join(ROOT, 'server/src/data/officialApiFields.js'),
  page: path.join(ROOT, 'desktop/src/pages/group/Group.page.tsx'),
  css: path.join(ROOT, 'desktop/src/pages/group/group.css'),
}
let pass = 0
const fails = []
function ok(name, cond, extra) {
  if (cond) { pass++ } else { fails.push(name + (extra ? '\n       → ' + extra : '')) }
}
function read(p) { return fs.readFileSync(p, 'utf8').replace(/\0/g, '').replace(/\r\n/g, '\n') }
function balanced(src, open, oc, cc) {
  let d = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === oc) d++
    else if (src[i] === cc) { d--; if (d === 0) return src.slice(open, i + 1) }
  }
  return ''
}
function grabFn(src, name, isAsync) {
  const re = new RegExp('(?:^|\\n)\\s*' + (isAsync ? 'async\\s+' : '') + 'function\\s+' + name + '\\s*\\(')
  const m = re.exec(src)
  if (!m) throw Error('miss ' + name)
  const open = src.indexOf('{', m.index + m[0].length)
  return src.slice(m.index, open) + balanced(src, open, '{', '}')
}

const QQ_SRC = read(F.qq)
const REG_SRC = read(F.registry)
const PAGE_SRC = read(F.page)
const CSS_SRC = read(F.css)
const FIELDS_SRC = read(F.fields)
const GROUPS_SRC = read(F.groups)

console.log('======== 群列表优化守卫（官方文档 join_request_list / group_add_robot）========')

/* ── A. 入群审批字段 snake/camel 错配修复 ── */
section('A. 入群审批字段错配修复')
const OFFICIAL_JOIN_FIELDS = ['join_request_id', 'risk_tips', 'union_openid', 'member_openid', 'username', 'apply_at', 'apply_source', 'invited_by', 'bot', 'verify_info']
const fieldsMod = require(F.fields)
ok('A1 JOIN_REQUEST_FIELDS 覆盖官方文档 10 字段',
  OFFICIAL_JOIN_FIELDS.every(k => fieldsMod.JOIN_REQUEST_FIELDS.some(f => f.key === k)),
  fieldsMod.JOIN_REQUEST_FIELDS.map(f => f.key))
const qjBody = grabFn(QQ_SRC, 'getJoinRequests', true)
ok('A2 getJoinRequests 走官方 /join_request_list 路径', /\/join_request_list/.test(qjBody))
ok('A3 保留官方 snake_case 真值字段（审批回传用）',
  /join_request_id:/.test(qjBody) && /member_openid:/.test(qjBody))
ok('A4 输出 camelCase 镜像（修复来源恒显主动申请 / 审批参数取不到）',
  /joinRequestId:/.test(qjBody) && /memberOpenid:/.test(qjBody) && /applySource:/.test(qjBody))
ok('A5 透出 risk_tips / union_openid / invited_by / bot / verify_info',
  /risk_tips:/.test(qjBody) && /union_openid:/.test(qjBody) && /invited_by:/.test(qjBody) &&
  /bot:/.test(qjBody) && /verify_info:/.test(qjBody))
ok('A6 返回 next_cursor + count（官方文档分页）',
  /next_cursor/.test(qjBody) && /count:/.test(qjBody))
ok('A7 前端审批同时兼容 snake/camel（fallback）',
  /req\.memberOpenid\s*\|\|\s*req\.member_openid/.test(PAGE_SRC) &&
  /req\.joinRequestId\s*\|\|\s*req\.join_request_id/.test(PAGE_SRC))
ok('A8 前端展示验证消息 / 安全提示 / 机器人标记',
  /verify_message/.test(PAGE_SRC) && /risk_tips/.test(PAGE_SRC) && /机器人账号/.test(PAGE_SRC))
ok('A9 前端 applySource 区分 invited/self_apply（不再恒显主动申请）',
  /applySource === 'invited'/.test(PAGE_SRC) && /self_apply/.test(PAGE_SRC))

/* ── B. 官方资料未获取提示收敛 ── */
section('B. 官方资料失败提示收敛成人话')
ok('B1 卡片不再铺原始长错误（去掉 40 字截断原文）',
  !/officialReason\ ?\)\s*\?\s*String\(g\.officialReason\)\.slice\(0, 40\)/.test(PAGE_SRC) &&
  !/未获取（\{g\.officialReason/.test(PAGE_SRC))
ok('B2 11253 收敛为人话短提示', /本应用未开放（11253）/.test(PAGE_SRC) && /11253\|平台未向本应用开放/.test(PAGE_SRC))
ok('B3 610009 单独提示', /接口不存在（610009）/.test(PAGE_SRC))
ok('B4 原始原因仍保留在 title 供 hover 查看（完整原因不丢）', /title=\{reason \|\| undefined\}/.test(PAGE_SRC))

/* ── C. 入群事件真值（GROUP_ADD_ROBOT）── */
section('C. GROUP_ADD_ROBOT 事件真值进入群列表')
ok('C1 groupRegistry 导出 groupJoinInfoFromEvents', /groupJoinInfoFromEvents,/.test(REG_SRC))
ok('C2 纯函数识别官方 GROUP_ADD_ROBOT / group_add kind',
  /GROUP_ADD_ROBOT/.test(grabFn(REG_SRC, 'groupJoinInfoFromEvents')) &&
  /group_add/.test(grabFn(REG_SRC, 'groupJoinInfoFromEvents')))
ok('C3 取官方秒级 timestamp（<1e12 乘 1000）', /n < 1e12 \? n \* 1000 : n/.test(REG_SRC))
ok('C4 op_member_openid 只留脱敏尾号，不落全文', /op\.slice\(-4\)/.test(REG_SRC) && /尾号/.test(REG_SRC))
ok('C4b 纯函数内部 botAppId 归属兜底（判权不跨函数）',
  /function groupJoinInfoFromEvents\(rows, botAppId\)/.test(REG_SRC) &&
  /if \(wantBot && b !== wantBot && a !== wantBot\) continue/.test(REG_SRC) &&
  /groupJoinInfoFromEvents\(rows, s\.botAppId\)/.test(GROUPS_SRC))
ok('C5 群列表合并 joinedAt/invitedByShort/joinInfoSource',
  /joinedAt: jf\.joinedAt/.test(GROUPS_SRC) && /invitedByShort: jf\.invitedByShort/.test(GROUPS_SRC))
ok('C6 前端卡片展示入群时间/邀请人', /g\.joinedAt/.test(PAGE_SRC) && /g\.invitedByShort/.test(PAGE_SRC))

/* ── D. 待审批角标 fail-closed ── */
section('D. 选中群待审批角标（一次一群 + fail-closed）')
ok('D1 有 pendingJoinCount state（含 -1 不可用哨兵）', /pendingJoinCount: 0/.test(PAGE_SRC) && /-1 表示接口不可用/.test(PAGE_SRC))
ok('D2 loadPendingJoinCount 一次一群（非批量 N+1）', /async loadPendingJoinCount\(gid: string\)/.test(PAGE_SRC))
ok('D3 失败/无凭据置 -1 不显示角标（不编造 0）', /pendingJoinCount: -1/.test(PAGE_SRC) && /fail-closed/.test(PAGE_SRC))
ok('D4 角标仅选中群且 count>=0 渲染', /d\.selectedGroupId === gid && d\.pendingJoinCount >= 0/.test(PAGE_SRC))
ok('D5 切换选中群刷新角标', /this\.loadPendingJoinCount\(gid\)/.test(PAGE_SRC))
ok('D6 CSS 定义 gmg-join-inline / gmg-join-badge', /\.gmg-join-inline/.test(CSS_SRC) && /\.gmg-join-badge/.test(CSS_SRC))

/* ── E. 纯函数真跑 ── */
section('E. groupJoinInfoFromEvents 真跑（vm）')
async function main() {
  // 提取纯函数 + 其依赖的 groupOpenidFrom/isRealGroupOpenid + fmtBj
  const fnSrc = grabFn(REG_SRC, 'groupJoinInfoFromEvents') + '\n' +
    grabFn(REG_SRC, 'groupOpenidFrom') + '\n' +
    grabFn(REG_SRC, 'isRealGroupOpenid') + '\n' +
    grabFn(REG_SRC, 'fmtBj')
  const ctx = { Map, String, Number, Array, Date, isFinite, Object }
  const fn = vm.runInNewContext('(function(){' + fnSrc + '\nreturn groupJoinInfoFromEvents})()', ctx)

  const GID = 'A1B2C3D4E5F6A1B2C3D4E5F6A1B2C3D4'
  const OTHER = 'FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF'
  // 官方 GROUP_ADD_ROBOT：timestamp 秒 + op_member_openid
  const rows = [
    { botAppId: 'botA', ownerUserId: 'u1', t: 'GROUP_ADD_ROBOT', d: { group_openid: GID, timestamp: 1784570534, op_member_openid: 'OPMEMBERABCDEF123456' } },
    { botAppId: 'botA', ownerUserId: 'u1', kind: 'group_add', d: { group_openid: OTHER, timestamp: 1784570600, op_member_openid: 'XYZXYZXYZ123456789' } },
    { botAppId: 'botB', ownerUserId: 'u2', t: 'GROUP_ADD_ROBOT', d: { group_openid: GID, timestamp: 1700000000, op_member_openid: 'OTHERBOTUSER1234' } }, // 别的机器人：应被排除
  ]
  const map = fn(rows, 'botA')
  const info = map.get(GID)
  ok('E1 提取到本 bot 的入群事件', !!info, Array.from(map.keys()))
  ok('E2 官方秒级 timestamp 转北京时间（2026 年）', !!info && /^2026-/.test(info.joinedAt), info && info.joinedAt)
  ok('E3 邀请人脱敏尾号（只留 4 位大写，无全文 openid）',
    !!info && /尾号 3456$/.test(info.invitedByShort) && !/OPMEMBERABCDEF/.test(JSON.stringify(info)),
    info && info.invitedByShort)
  ok('E4 source 标记 group-add-event', !!info && info.source === 'group-add-event', info && info.source)
  ok('E5 别的机器人事件不计入（双键隔离）', !JSON.stringify(Array.from(map.entries())).includes('OTHERBOTUSER'))
  const otherInfo = map.get(OTHER)
  ok('E6 另一群也独立提取', !!otherInfo && /^2026-/.test(otherInfo.joinedAt))

  // E7 无 timestamp 时退化本地接收时间，不崩
  const noTs = fn([{ botAppId: 'botA', t: 'GROUP_ADD_ROBOT', receivedAt: '2026-07-20T10:00:00Z', d: { group_openid: GID, op_member_openid: 'ABCDEFGHIJ1234' } }], 'botA')
  const nInfo = noTs.get(GID)
  ok('E7 无官方 timestamp 退化本地时间', !!nInfo && /^2026-/.test(nInfo.joinedAt), nInfo && nInfo.joinedAt)

  // E8 变异翻红：抹掉 group_add 识别 → GID 提取不到（证明守卫锚点有效）
  const mutantSrc = fnSrc.replace(/const isBotAdd =[\s\S]*?\n\s*if \(!isBotAdd\) continue/, 'if (true) continue')
  const mutantFn = vm.runInNewContext('(function(){' + mutantSrc + '\nreturn groupJoinInfoFromEvents})()', ctx)
  const mutantMap = mutantFn(rows, 'botA')
  ok('E8 变异（去 bot_add 识别）→ 提取不到入群信息（翻红）', mutantMap.size === 0, Array.from(mutantMap.keys()))

  /* ── F. getJoinRequests 字段映射真跑（vm） ── */
  section('F. getJoinRequests 官方字段映射真跑（vm 桩 apiGet）')
  const qfnSrc = qjBody
  const qctx = {
    String, Number, Array, Object, Date, isFinite,
    safe: async (fn, mock) => { try { return { ok: true, configured: true, data: await fn() } } catch (e) { return { ok: false, error: String(e) } } },
    apiGet: async () => ({
      data: {
        list: [{
          join_request_id: 'JR1', risk_tips: '可疑', union_openid: 'U1', member_openid: 'M1',
          username: '张三', apply_at: '2026-08-05T14:19:09+08:00', apply_source: 'invited',
          invited_by: 'INV1', bot: false, verify_info: { method: 'verify_message', verify_message: '你好' }
        }],
        next_cursor: 'CUR2'
      }
    })
  }
  const qfn = vm.runInNewContext('(function(){' + qfnSrc + '\nreturn getJoinRequests})()', qctx)
  const qraw = await qfn(GID)
  const qr = qraw.data || qraw
  const item = (qr.list || [])[0]
  ok('F1 真跑拿到 1 条申请 + count', qr.list.length === 1 && qr.count === 1, qr)
  ok('F2 username/apply_source 官方值正确', item.username === '张三' && item.apply_source === 'invited', item)
  ok('F3 camelCase 镜像正确（修来源恒显主动申请）', item.applySource === 'invited' && item.memberOpenid === 'M1' && item.joinRequestId === 'JR1', item)
  ok('F4 官方全字段透出（risk/union/invited/bot/verify）',
    item.risk_tips === '可疑' && item.union_openid === 'U1' && item.invited_by === 'INV1' && item.bot === false && item.verify_info.verify_message === '你好', item)
  ok('F5 next_cursor 透出', qr.next_cursor === 'CUR2', qr.next_cursor)

  const total = pass + fails.length
  console.log('\n结果: 通过 ' + pass + ' / 失败 ' + fails.length + '（共 ' + total + '）')
  if (fails.length) {
    console.log('\n失败明细：')
    fails.forEach((f, i) => console.log('  ' + (i + 1) + '. ' + f))
    process.exit(1)
  }
  console.log('全部通过 ✅')
}
function section(t) { console.log('\n' + t) }
main().catch(e => { console.error(e); process.exit(1) })
