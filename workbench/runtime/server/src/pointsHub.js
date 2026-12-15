// 统一积分钱包 pointsHub（2026-11-19 用户需求：打造一套完善的积分系统）
//
// 一个用户一个钱包（botAppId + userId，跨群跨模块）：
//   ✅ 赚：每日签到（checkin/*）、花园签到（localRuntime opSignIn）、群签到、官方广告上报（幂等）
//   ✅ 花：点歌入队、宠物投喂/安抚/玩耍/换种类/改名、群成员自助订阅、抽卡等
//   ✅ 查：我的积分（余额+最近流水）、积分榜（跨群 TOP N）
//
// 集合（不沿用按群的 userPoints —— 那是按群记账的老账本，统一钱包跨群一份）：
//   points_accounts  钱包（_id = pa_<botAppId>_<userId>）
//   points_ledger    流水（每笔含 delta / balance / src / reason / groupId）
//   points_config    每 botAppId 消耗与奖励配置（缺省走 DEFAULT_COSTS）
//
// 🚨 铁律：fail-closed —— 余额不足一律拒绝（绝不赊账、绝不编造成功）；
//    广告上报靠 ledger 唯一 _id 幂等，重复上报如实拒绝，绝不重复加分。
// 🚨 delta/amount 必须是有限正数；非法输入一律 no-op / 拒绝，不静默放行。

const COL_ACC = 'points_accounts'
const COL_LEDGER = 'points_ledger'
const COL_CFG = 'points_config'

// 消耗/奖励默认表（points_config.costs 可按 botAppId 覆盖；0 = 该功能免积分）
const DEFAULT_COSTS = {
  song_pick: 5,        // 点歌入队（一首）
  pet_feed: 2,         // 宠物投喂
  pet_soothe: 2,       // 宠物安抚（摸摸头）
  pet_play: 2,         // 宠物玩耍
  pet_species: 10,     // 宠物换种类
  pet_rename: 5,       // 宠物改名
  subscribe_add: 10,   // 群成员自助订阅（加一条订阅）
  ad_reward: 5,        // 官方广告上报一次的奖励
}
const COST_LIMITS = [0, 100000]

function num(v, d) {
  const n = Number(v)
  return isFinite(n) ? n : d
}
function accId(botAppId, userId) {
  return 'pa_' + String(botAppId || '') + '_' + String(userId || '')
}

// 读某 botAppId 的消耗配置（DEFAULT_COSTS 打底，库里 costs 逐键覆盖并夹紧）
async function getCosts(coll, botAppId) {
  const merged = Object.assign({}, DEFAULT_COSTS)
  try {
    const row = await coll(COL_CFG).findOne({ _id: 'pcfg_' + String(botAppId || '') })
    const costs = (row && row.costs) || {}
    for (const k of Object.keys(merged)) {
      if (costs[k] == null) continue
      const v = num(costs[k], merged[k])
      merged[k] = Math.min(Math.max(v, COST_LIMITS[0]), COST_LIMITS[1])
    }
  } catch (e) { /* 配置读不到就走默认，不阻断 */ }
  return merged
}
async function getCost(coll, botAppId, key) {
  const costs = await getCosts(coll, botAppId)
  return num(costs[key], 0)
}

// 余额：没有账户就是 0（只读，不建账户）
async function balance(coll, botAppId, userId) {
  try {
    const r = await coll(COL_ACC).findOne({ _id: accId(botAppId, userId) })
    return r ? Math.max(0, num(r.points, 0)) : 0
  } catch (e) { return 0 }
}

async function readAccount(coll, botAppId, userId) {
  return await coll(COL_ACC).findOne({ _id: accId(botAppId, userId) })
}

// 写流水（含 balance 快照）。extra 里带 src / groupId / reason / refId 等。
async function pushLedger(coll, doc) {
  const id = doc._id || ('pl_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8))
  await coll(COL_LEDGER).insertOne(Object.assign({ _id: id }, doc, { _id: id, createdAt: new Date() }))
  return id
}

// 加积分：delta 必须 > 0。返回新余额。
async function earn(coll, botAppId, userId, nick, delta, reason, meta) {
  const d = Math.floor(num(delta, 0))
  const uid = String(userId || '')
  if (!uid || d <= 0) return balance(coll, botAppId, uid)
  const acc = await readAccount(coll, botAppId, uid)
  const next = Math.max(0, num(acc && acc.points, 0)) + d
  if (acc && acc._id) {
    await coll(COL_ACC).updateOne({ _id: acc._id },
      { $set: { points: next, nickname: nick || acc.nickname || uid, updatedAt: new Date() } })
  } else {
    await coll(COL_ACC).insertOne({
      _id: accId(botAppId, uid), botAppId: String(botAppId || ''), userId: uid,
      nickname: nick || uid, points: next, createdAt: new Date(), updatedAt: new Date(),
    })
  }
  await pushLedger(coll, {
    botAppId: String(botAppId || ''), userId: uid, delta: d, balance: next,
    src: String((meta && meta.src) || 'earn'), reason: String(reason || '积分入账'),
    groupId: String((meta && meta.groupId) || ''), refId: String((meta && meta.refId) || ''),
  })
  return next
}

// 扣积分：fail-closed —— 余额不足返回 {ok:false,...}，绝不扣成负数、绝不假装成功。
async function spend(coll, botAppId, userId, nick, amount, reason, meta) {
  const amt = Math.floor(num(amount, 0))
  const uid = String(userId || '')
  if (!uid || amt <= 0) return { ok: true, balance: await balance(coll, botAppId, uid), free: true }
  const acc = await readAccount(coll, botAppId, uid)
  const cur = Math.max(0, num(acc && acc.points, 0))
  if (cur < amt) {
    return {
      ok: false, balance: cur,
      message: '积分不足：本次需要 ' + amt + '，当前 ' + cur + '。发「签到」赚积分；连续签到有加成哦～',
    }
  }
  const next = cur - amt
  if (acc && acc._id) {
    await coll(COL_ACC).updateOne({ _id: acc._id },
      { $set: { points: next, nickname: nick || acc.nickname || uid, updatedAt: new Date() } })
  } else {
    // 没账户却要花钱：余额 0 必然 < amt，上面已经拒了；这里兜底不建账
    return { ok: false, balance: 0, message: '积分不足：本次需要 ' + amt + '，当前 0。发「签到」赚积分～' }
  }
  await pushLedger(coll, {
    botAppId: String(botAppId || ''), userId: uid, delta: -amt, balance: next,
    src: String((meta && meta.src) || 'spend'), reason: String(reason || '积分消耗'),
    groupId: String((meta && meta.groupId) || ''), refId: String((meta && meta.refId) || ''),
  })
  return { ok: true, balance: next }
}

// 最近流水（新→旧）
async function history(coll, botAppId, userId, limit) {
  const n = Math.min(Math.max(num(limit, 10), 1), 50)
  try {
    const rows = await coll(COL_LEDGER).find(
      { botAppId: String(botAppId || ''), userId: String(userId || '') })
      .sort({ createdAt: -1 }).limit(n).toArray()
    return rows.map(function (r) {
      return { delta: num(r.delta, 0), balance: num(r.balance, 0), src: r.src || '',
        reason: r.reason || '', groupId: r.groupId || '',
        ts: (r.createdAt && r.createdAt.getTime()) || 0 }
    })
  } catch (e) { return [] }
}

// 积分榜（跨群 TOP N，只看本 bot）
async function rank(coll, botAppId, topN) {
  const n = Math.min(Math.max(num(topN, 10), 1), 50)
  try {
    const rows = await coll(COL_ACC).find({ botAppId: String(botAppId || '') })
      .sort({ points: -1 }).limit(n).toArray()
    return rows.map(function (r, i) {
      return { rank: i + 1, userId: r.userId || '', nickname: r.nickname || r.userId || '',
        points: Math.max(0, num(r.points, 0)) }
    })
  } catch (e) { return [] }
}

// ── 官方广告获取积分接口（保留，幂等）──────────────────────────
// 官方广告组件回调 / 小程序激励视频上报都走 points/ad_report action：
//   payload = { userId, transactionId, platform? }；奖励额度 = 配置 ad_reward。
// 幂等：ledger _id = 'plad_<botAppId>_<transactionId>'，重复键 = 已发放，如实拒绝。
async function adReport(coll, botAppId, payload) {
  const p = payload || {}
  const uid = String(p.userId || '')
  const tx = String(p.transactionId || '').trim()
  if (!uid) return { ok: false, message: '缺少 userId（广告奖励必须落到具体用户）' }
  if (!tx) return { ok: false, message: '缺少 transactionId（广告上报必须幂等可追溯）' }
  const lid = 'plad_' + String(botAppId || '') + '_' + tx
  try {
    // 🚨 幂等靠「先查再插 + 唯一 _id」双保险：进程内内存库 Map.set 覆盖不报错，
    //    必须先查一次（与 checkin 抢锁同一套路）；真库再靠重复键兜底。
    const existed = await coll(COL_LEDGER).findOne({ _id: lid })
    if (existed) return { ok: false, message: '该广告奖励已发放过（transactionId 已存在），不重复加分' }
    const amt = await getCost(coll, botAppId, 'ad_reward')
    if (amt <= 0) return { ok: false, message: '广告奖励未开放（ad_reward 配置为 0）' }
    const acc = await readAccount(coll, botAppId, uid)
    const cur = Math.max(0, num(acc && acc.points, 0))
    const next = cur + amt
    await pushLedger(coll, {
      _id: lid, botAppId: String(botAppId || ''), userId: uid, delta: amt, balance: next,
      src: 'ad', reason: '官方广告奖励', groupId: String(p.groupId || ''),
      refId: tx, platform: String(p.platform || 'qq_official'),
    })
    if (acc && acc._id) {
      await coll(COL_ACC).updateOne({ _id: acc._id },
        { $set: { points: next, nickname: String(p.nick || '') || acc.nickname || uid, updatedAt: new Date() } })
    } else {
      await coll(COL_ACC).insertOne({
        _id: accId(botAppId, uid), botAppId: String(botAppId || ''), userId: uid,
        nickname: String(p.nick || '') || uid, points: next, createdAt: new Date(), updatedAt: new Date(),
      })
    }
    return { ok: true, balance: next, amount: amt }
  } catch (e) {
    // Mongo 重复键 = 同一 transactionId 已发放过；进程内内存库 Map.set 覆盖不报错，
    // 所以先查一次再兜底（与 checkin 抢锁同一套路）。
    const dup = await coll(COL_LEDGER).findOne({ _id: lid }).catch(function () { return null })
    if (dup) return { ok: false, message: '该广告奖励已发放过（transactionId 已存在），不重复加分' }
    return { ok: false, message: '广告奖励入账失败：' + (e && e.message || '未知错误') }
  }
}

module.exports = {
  COL_ACC, COL_LEDGER, COL_CFG, DEFAULT_COSTS, COST_LIMITS,
  num, accId, getCosts, getCost, balance, earn, spend, history, rank, adReport,
}
