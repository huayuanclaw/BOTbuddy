// allTargets.js —— 「全部群聊 / 全部私聊」推送目标展开真源
//
// 🚨 单一真源：公众号订阅(subscribe.js) / 关键词订阅(keyword.js) / 定时任务(tasks.js)
//    三处共用同一套展开与判定，避免「一处能推全部、另一处漏推」的漂移。
//
// 设计口径（沿用 keyword.js 既有 c2cAll 注释）：
//   · 哨兵值 __all__ 只在**推送那一刻**动态展开为当前真实目标名单（名单不是快照）——
//     新增群 / 新私聊用户后，无需重新编辑订阅即可收到推送。
//   · fail-closed：展开后没有任何真实目标 ⇒ 返回空数组，由调用方如实报失败；绝不编造目标。
//   · 展开只按 botAppId（缺则 __NO_BOT__）隔离，不跨机器人取群 / 私聊。
//
// 三处「全部」的表示方式不同，但展开/聚合共用本模块：
//   公众号：pushTargetType='group'|'c2c' + pushTargetId='__all__'
//   关键词：pushTo='group' + groupAll=true / pushTo='c2c' + c2cAll=true（保留既有布尔口径）
//   定时任务：targetGroups / targetC2C 数组里含 '__all__'
const ALL_KEY = '__all__'

function isAll(v) {
  return String(v == null ? '' : v).trim() === ALL_KEY
}

function allLabel(type) {
  return type === 'c2c' ? '全部私聊' : (type === 'group' ? '全部群聊' : '全部')
}

function scopeOf(botAppId) {
  const appId = String(botAppId || '').trim()
  return appId ? { botAppId: appId } : { botAppId: '__NO_BOT__' }
}

/**
 * 动态展开「全部」为真实目标；返回 [{ type:'group'|'c2c', id, label }]。
 * · 全部群：known_groups 中 alive!==false 的群，取 groupId（兼容 groupOpenid / id）。
 * · 全部私聊：c2c_history 中与机器人会话过的用户，按方向取 openid 去重（与 task/c2c_targets 同口径）。
 */
async function expandTargets(coll, botAppId, type) {
  const scope = scopeOf(botAppId)
  const out = []
  const seen = Object.create(null)
  if (type === 'c2c') {
    const rows = await coll('c2c_history').find(scope).toArray()
    for (const r of rows) {
      const inbound = r.direction !== 'out'
      const id = String((inbound
        ? (r.fromOpenid || r.fromUserId)
        : (r.targetOpenid || r.toUserId)) || '').trim()
      if (!id || seen[id]) continue
      seen[id] = 1
      const nick = String(r.nickname || r.fromNickname || r.toNickname || '').trim()
      out.push({ type: 'c2c', id: id, label: nick || ('QQ用户·' + id.slice(-4)) })
    }
  } else if (type === 'group') {
    const rows = await coll('known_groups').find(Object.assign({}, scope, { alive: { $ne: false } })).toArray()
    for (const r of rows) {
      const id = String(r.groupId || r.groupOpenid || r.id || '').trim()
      if (!id || seen[id]) continue
      seen[id] = 1
      out.push({ type: 'group', id: id, label: String(r.name || r.groupName || id) })
    }
  }
  return out
}

/**
 * 逐目标发送结果 → 聚合断言。
 * · 单目标(allOn=false)：完全沿用原有单目标判定（保持既有成功/失败语义不变）。
 * · 多目标(allOn=true)：全成功 ok；全失败 fail；部分成功 ok 且 note 说明成功/失败数。
 *   0 个目标（展开为空）fail-closed。
 */
function summarize(results, allOn) {
  const list = Array.isArray(results) ? results : []
  const total = list.length
  const okN = list.filter(function (r) { return r && r.ok }).length
  const failN = total - okN
  if (!allOn) {
    const r = list[0] || {}
    return { ok: !!r.ok, note: String(r.note || ''), err: String(r.err || '') }
  }
  if (!total) return { ok: false, err: '「全部」展开后没有任何真实目标' }
  if (failN === 0) return { ok: true, note: '已推送全部 ' + total + ' 个目标' }
  if (okN === 0) return { ok: false, err: '全部 ' + total + ' 个目标均发送失败' }
  return { ok: true, note: '成功 ' + okN + ' / 失败 ' + failN + '（共 ' + total + ' 个目标）' }
}

module.exports = {
  ALL_KEY, isAll, allLabel, scopeOf, expandTargets, summarize
}
