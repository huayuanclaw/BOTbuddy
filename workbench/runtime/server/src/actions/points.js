// 统一积分钱包 actions（pointsHub 的 HTTP 面，2026-11-19）
// 归属铁律：botAppId 只来自服务端解析的 user；userId 是 QQ 端用户 openid（群成员维度）。
// 桌面端是 bot 主人：可查任意成员余额 / 手工调账 / 配置消耗表 / 查榜。
// 官方广告上报接口 points/ad_report 同域保留（transactionId 幂等，见 pointsHub.adReport）。
const { guard, ok, fail } = require('./_common')
const hub = require('../pointsHub')

function regAll(reg) {
  // 余额 + 最近流水
  reg('points/balance', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const uid = String((payload && payload.userId) || '').trim()
    if (!uid) return fail('缺少 userId（群成员 openid）', 400)
    const bal = await hub.balance(coll, user.botAppId, uid)
    const rows = await hub.history(coll, user.botAppId, uid, (payload && payload.limit) || 10)
    return ok({ userId: uid, balance: bal, history: rows })
  })

  // 手工调账（正=发放，负=扣回）：owner 运营入口，流水 src=manual
  reg('points/earn', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const p = payload || {}
    const uid = String(p.userId || '').trim()
    const delta = Math.floor(hub.num(p.delta, 0))
    if (!uid) return fail('缺少 userId', 400)
    if (!delta) return fail('delta 必须为非零整数', 400)
    if (delta > 0) {
      const bal = await hub.earn(coll, user.botAppId, uid, String(p.nick || ''), delta,
        String(p.reason || '手工发放'), { src: 'manual', groupId: String(p.groupId || '') })
      return ok({ balance: bal }, '已发放 +' + delta + ' 积分（当前 ' + bal + '）')
    }
    const r = await hub.spend(coll, user.botAppId, uid, String(p.nick || ''), -delta,
      String(p.reason || '手工扣回'), { src: 'manual', groupId: String(p.groupId || '') })
    if (!r.ok) return fail(r.message, 400)
    return ok({ balance: r.balance }, '已扣回 ' + (-delta) + ' 积分（当前 ' + r.balance + '）')
  })

  // 最近流水（单独拉，翻页用 limit）
  reg('points/history', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const uid = String((payload && payload.userId) || '').trim()
    if (!uid) return fail('缺少 userId', 400)
    return ok({ userId: uid, history: await hub.history(coll, user.botAppId, uid, (payload && payload.limit) || 20) })
  })

  // 跨群积分榜
  reg('points/rank', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    return ok({ top: await hub.rank(coll, user.botAppId, (payload && payload.topN) || 10) })
  })

  // 消耗/奖励配置读
  reg('points/configGet', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    return ok({ costs: await hub.getCosts(coll, user.botAppId), defaults: hub.DEFAULT_COSTS })
  })

  // 消耗/奖励配置写：逐键校验范围（COST_LIMITS），未知键拒绝（防脏数据进库）
  reg('points/configSet', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const costs = (payload && payload.costs) || {}
    const clean = {}
    for (const k of Object.keys(hub.DEFAULT_COSTS)) {
      if (costs[k] == null) continue
      const v = Math.floor(hub.num(costs[k], NaN))
      if (!isFinite(v)) return fail('配置项 ' + k + ' 必须是数字', 400)
      if (v < hub.COST_LIMITS[0] || v > hub.COST_LIMITS[1]) {
        return fail('配置项 ' + k + ' 超出范围 ' + hub.COST_LIMITS.join('~'), 400)
      }
      clean[k] = v
    }
    const unknown = Object.keys(costs).filter(function (k) { return hub.DEFAULT_COSTS[k] == null })
    if (unknown.length) return fail('未知配置项：' + unknown.join(','), 400)
    await coll(hub.COL_CFG).updateOne({ _id: 'pcfg_' + String(user.botAppId || '') },
      { $set: { costs: clean, updatedAt: new Date() } }, { upsert: true })
    return ok({ costs: await hub.getCosts(coll, user.botAppId) }, '积分配置已保存')
  })

  // 官方广告获取积分接口（保留）：transactionId 幂等，重复上报如实拒绝
  reg('points/ad_report', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const r = await hub.adReport(coll, user.botAppId, payload || {})
    if (!r.ok) return fail(r.message, 400)
    return ok({ balance: r.balance, amount: r.amount }, '广告奖励 +' + r.amount + ' 积分（当前 ' + r.balance + '）')
  })
}

module.exports = { regAll }
