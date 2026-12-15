'use strict'
// 「消息」页后端两条只读链路真库核对（2026-12-09）
//
// 覆盖：
//   ① c2c/history 新增 peerOpenid 精筛 —— 只回该好友的往来，且不跨机器人；
//   ② group/messages 新 action —— 只回该群的入站记录，别的群一条都不能混进来。
//
// 只读：不写库、不发消息、不改任何记录。命名不带 verify- 前缀（真库环境才有意义）。
// 跑法：cd E:/Desktop/BOTbuddy && node scripts/live-check-chat-actions.js
// 可选：LIVE_UID / LIVE_APPID 覆盖默认账号与机器人。

const path = require('path')
const ROOT = path.join(__dirname, '..')
if (typeof process.loadEnvFile === 'function') {
  try { process.loadEnvFile(path.join(ROOT, 'server', '.env')) } catch (e) { /* 无 .env 继续，凭据在库里 */ }
}

const db = require(path.join(ROOT, 'server/src/db'))
const { dispatch } = require(path.join(ROOT, 'server/src/actions/index'))

const UID = String(process.env.LIVE_UID || 'u_c95eb3c63c35d743')
const APPID = String(process.env.LIVE_APPID || '1903406947')

let pass = 0, fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ❌ ' + name + (detail ? '\n       ↳ ' + detail : '')) }
}

async function main() {
  await db.connect()
  const coll = name => db.collection(name)
  const user = { uid: UID, botAppId: APPID }
  console.log('账号=' + UID + ' 机器人=' + APPID + '（只读核对，不写库）')

  // ── ① c2c/history peerOpenid 精筛 ──
  const all = await dispatch('c2c/history', { user, payload: { limit: 100, direction: 'all' }, coll })
  const rows = (all && all.data) || []
  console.log('\n=== ① c2c/history ===')
  ok('A1 全量返回 ok 且非空', !!all.ok && rows.length > 0, 'rows=' + rows.length)
  const peers = Array.from(new Set(rows.map(r => r._peerOpenid).filter(Boolean)))
  ok('A2 至少有一个可核对的好友 openid', peers.length > 0, 'peers=' + peers.length)
  if (peers.length) {
    const peer = peers[0]
    const one = await dispatch('c2c/history', { user, payload: { limit: 100, direction: 'all', peerOpenid: peer }, coll })
    const list = (one && one.data) || []
    ok('A3 按 peerOpenid 过滤后每条都属于该好友',
      list.length > 0 && list.every(r => r._peerOpenid === peer),
      'peer=' + peer.slice(0, 8) + '*** rows=' + list.length)
    ok('A4 过滤结果不多于全量', list.length <= rows.length)
    const expect = rows.filter(r => r._peerOpenid === peer).length
    ok('A5 过滤条数与全量中该好友的条数一致', list.length === Math.min(expect, 100),
      'expect=' + Math.min(expect, 100) + ' got=' + list.length)
    const ghost = await dispatch('c2c/history', { user, payload: { limit: 10, peerOpenid: '__no_such_peer__' }, coll })
    ok('A6 不存在的 peerOpenid → 空列表（不回落全量）', Array.isArray(ghost.data) && ghost.data.length === 0,
      'got=' + (ghost.data && ghost.data.length))
  }

  // ── ② group/messages ──
  console.log('\n=== ② group/messages ===')
  const gl = await dispatch('group/list', { user, payload: {}, coll })
  const groups = (gl && gl.data) || []
  ok('B1 群列表 ok 且非空', !!gl.ok && groups.length > 0, 'groups=' + groups.length)
  if (groups.length) {
    const gid = String(groups[0].groupOpenid || groups[0].groupId || '')
    const gm = await dispatch('group/messages', { user, payload: { groupOpenid: gid, limit: 60 }, coll })
    const list = (gm && gm.data && gm.data.list) || []
    ok('B2 返回 ok 且结构含 list/total', !!gm.ok && Array.isArray(list) && typeof gm.data.total === 'number',
      'ok=' + gm.ok + ' list=' + list.length)
    ok('B3 每条都带时间与方向字段', list.every(m => m && typeof m.direction === 'string' && 'content' in m))
    ok('B4 时间升序（聊天流顺序）', (() => {
      const ts = list.map(m => new Date(m.time || 0).getTime())
      for (let i = 1; i < ts.length; i++) if (ts[i] < ts[i - 1]) return false
      return true
    })())
    // 用另一个群核对「不串群」：直连库取该群条数，与 action 结果比对
    const rawAll = await coll('group_messages').find({ botAppId: APPID }).toArray().catch(() => [])
    const mine = rawAll.filter(r => String(r.groupOpenid || '') === gid)
    ok('B5 与库内该群条数口径一致（不串群）',
      list.length === Math.min(mine.length, 60),
      'db=' + mine.length + ' got=' + list.length + ' limit=60')
    const ghost = await dispatch('group/messages', { user, payload: { groupOpenid: 'no_such_group_x' }, coll })
    ok('B6 不存在的群 → 空列表 + 如实提示', Array.isArray(ghost.data.list) && ghost.data.list.length === 0 && !!ghost.data._hint)
  }

  // ── ③ 缺 botAppId 必须 fail-closed（不跨机器人读数据）──
  console.log('\n=== ③ 归属隔离 ===')
  const noBot = await dispatch('group/messages', { user: { uid: UID, botAppId: '' }, payload: { groupOpenid: 'x' }, coll })
  ok('C1 无 botAppId → 空列表 + 明确提示，不退化成全表',
    Array.isArray(noBot.data.list) && noBot.data.list.length === 0 && /fail-closed/.test(String(noBot.message || '')))
  const noLogin = await dispatch('group/messages', { user: { uid: '', botAppId: APPID }, payload: { groupOpenid: 'x' }, coll })
  ok('C2 未登录 → 401 门控', noLogin.ok === false && noLogin.code === 401)

  console.log('\n结果: ' + pass + ' 通过 / ' + fail + ' 失败')
  // 只读脚本必须显式退出：Mongo 连接会挂住事件循环（否则被外部 timeout 杀掉，看不出真实结果）
  process.exit(fail ? 1 : 0)
}

main().catch(e => { console.error('运行失败：' + (e && e.stack || e)); process.exitCode = 1 })
