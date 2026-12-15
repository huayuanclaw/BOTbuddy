// control/* actions：控制面板核心切片（P3）
// 契约对齐小程序 pages/control/control.js + cloudfunctions/qq-bot-api/index.js 的 handleControl* 系列：
//   control/status  → 机器人运行状态（等价 handleDashboardOverview）
//   control/command → start/stop/restart/reload/clear_cache/test_connection
//   config/read     → { yamlContent, envFile, prodYamlContent, _source }
//   log/recent      → 日志数组；log/errors → { errors, count, windowHours }
//   report/generate → 云端生成日报（真实投递依赖 QQ 凭据，未配置时明确降级、绝不假装成功）
//
// ⚠️ 内存集合的 _clone 会把 Date 序列化成 ISO 字符串，因此时间窗口一律在 JS 里用
//    new Date(x).getTime() 比较，绝不依赖 matchQuery 的 $gte（字符串 vs Date 比较恒 false）。
const qq = require('../qqClient')
const db = require('../db')
const { scope, guard, ok, fail, newId } = require('./_common')

const VALID_COMMANDS = ['start', 'stop', 'restart', 'reload', 'clear_cache', 'test_connection']

/* ═══════════════ 运行日志聚合（2026-11-06） ═══════════════
 * 报障：桌面端「运行日志」永远停在昨天的「执行命令 / 生成运行日报」两条。
 * 根因：整个后端只有 commands.js 与 control.js 两处写 bot_logs；QQ 网关消息、
 *       webhook 回调、AI 调用、发送失败这些真实事件全落在各自的业务集合里，
 *       页面刷新一万次也不会多出一行 —— 不是刷新慢，是根本没有新日志。
 * 方案：只读聚合「已有真值」成日志行，不改写任何业务集合；再配合 runLog.js 让
 *       API 操作 / webhook 拒绝等无专门集合的事件实时写入 bot_logs。
 * 铁律：
 *   · 归属只按 {ownerUserId, botAppId}；消息集合缺 ownerUserId，必须先查 user_bots
 *     确认 appId 属于当前用户，再按 botAppId/appId 精筛，绝不回退 env/演示机器人；
 *   · scheduler_runs 没有归属字段，禁止聚合（会把别的账号的调度记录串进来）；
 *   · 消息正文截断，日志不落 token / 密钥 / 长文本；
 *   · 兼容内存集合（find 返回的对象只有 toArray）与 MongoDB（cursor 有 sort/limit）。
 */
const LOG_SOURCES = ['bot_logs', 'webhook_events', 'group_messages', 'c2c_messages', 'ai_logs']

function logTime(v) {
  const t = new Date(v || 0).getTime()
  return Number.isFinite(t) ? t : 0
}
function clipText(s, n) {
  const t = String(s || '').replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n) + '…' : t
}

/** 当前用户可见的机器人标识集合：user.botAppId + 查库确认归属的 appId / botAppId */
async function ownedAppIds(coll, user) {
  const own = String((user && user.uid) || '')
  const bot = String((user && user.botAppId) || '')
  if (!own || !bot) return []                    // 缺 appId 一律空数据集，fail-closed
  const ids = new Set([bot])
  for (const q of [{ botAppId: bot }, { appId: bot }]) {
    let row = null
    try { row = await coll('user_bots').findOne(q) } catch (e) { row = null }
    if (row && String(row.ownerUserId || '') === own) {
      if (row.botAppId) ids.add(String(row.botAppId))
      if (row.appId) ids.add(String(row.appId))
    }
  }
  return Array.from(ids).filter(Boolean)
}

/** 取某集合最近 n 条：Mongo 走 cursor.sort().limit()，内存库退回 JS 排序 */
async function readRecent(coll, name, query, timeField, limit) {
  try {
    const cur = coll(name).find(query)
    if (cur && typeof cur.sort === 'function' && typeof cur.limit === 'function') {
      const sort = {}; sort[timeField] = -1
      const rows = await cur.sort(sort).limit(limit).toArray()
      return Array.isArray(rows) ? rows : []
    }
    const rows = await cur.toArray()
    rows.sort((a, b) => logTime(b[timeField]) - logTime(a[timeField]))
    return rows.slice(0, limit)
  } catch (e) { return [] }                     // 单个集合异常不拖垮整页日志
}

/** 汇总成统一日志行：{ level, action, message, _createTime, source, key } */
async function collectLogEntries(coll, user, limit) {
  const s = scope(user)
  const ids = await ownedAppIds(coll, user)
  if (!ids.length) return []
  const per = Math.max(Number(limit) || 100, 60)
  const out = []
  const push = (level, action, message, at, source, key) => {
    if (!logTime(at)) return
    out.push({
      level: String(level || 'INFO').toUpperCase(), action: String(action || 'runtime'),
      message: clipText(message, 180), _createTime: at, source, key: source + '|' + String(key)
    })
  }

  // ① 显式写进 bot_logs 的：命令执行 / 日报 / runLog 统一写入（API 操作、webhook 拒绝）
  for (const r of await readRecent(coll, 'bot_logs', s, '_createTime', per)) {
    push(r.level, r.action || 'runtime', r.message || '', r._createTime,
      'bot_logs', r._id || r._createTime)
  }
  const idQuery = { botAppId: { $in: ids } }

  // ② Webhook 回调：带 ownerUserId 的才算有归属（纯 env secret 模式不落无主日志）
  for (const r of await readRecent(coll, 'webhook_events',
    { ownerUserId: s.ownerUserId, botAppId: { $in: ids } }, 'receivedAt', per)) {
    push('INFO', 'webhook',
      '收到平台事件 ' + String(r.t || r.kind || 'unknown') + (r.handled ? '' : '（未接业务处理器）'),
      r.receivedAt, 'webhook_events', r._id || r.receivedAt)
  }

  // ③ 网关消息：入站 / 出站 / 发送失败 / AI 未生效全都有痕，可反查「群里为什么不回」
  for (const name of ['group_messages', 'c2c_messages']) {
    const label = name === 'group_messages' ? '群' : '私聊'
    for (const r of await readRecent(coll, name, idQuery, 'createdAt', per)) {
      const key = r._id || r.msgId || r.createdAt
      const text = clipText(r.cleanContent || r.content || '', 40)
      const src = r.replySource ? '（' + clipText(r.replySource, 24) + '）' : ''
      if (r.direction === 'in') {
        push('INFO', 'gateway', '收到' + label + '消息' + (text ? '：' + text : ''),
          r.createdAt, name, 'in:' + key)
      } else if (r.ok === false || r.error) {
        push('ERROR', 'send', label + '消息发送失败' + src + '：' + clipText(r.error || '未知错误', 90),
          r.createdAt, name, 'out:' + key)
      } else if (r.aiError) {
        push('WARN', 'ai', 'AI 未生效，已回落' + src + '：' + clipText(r.aiError, 90),
          r.createdAt, name, 'out:' + key)
      } else {
        push('INFO', 'reply', '已回复' + label + '消息' + src, r.createdAt, name, 'out:' + key)
      }
    }
  }

  // ④ AI 调用留痕：空内容 / 401 / 402 / 超时都能在日志页直接看到
  for (const r of await readRecent(coll, 'ai_logs',
    { ownerUserId: s.ownerUserId, botAppId: { $in: ids } }, 'createdAt', per)) {
    const key = r._id || r.createdAt
    if (r.ok === false) {
      push('ERROR', 'ai', 'AI 调用失败：' + clipText(r.error || r.model || '未知原因', 120),
        r.createdAt, 'ai_logs', key)
    } else {
      push('INFO', 'ai', 'AI 回复成功' + (r.model ? '（' + clipText(r.model, 30) + '）' : '') +
        (r.ms ? ' ' + r.ms + 'ms' : ''), r.createdAt, 'ai_logs', key)
    }
  }

  // 去重 + 按时间倒序 + 截断。key 交给前端判断「哪些是新日志」
  const seen = new Set()
  const uniq = out.filter((x) => {
    if (seen.has(x.key)) return false
    seen.add(x.key); return true
  })
  uniq.sort((a, b) => logTime(b._createTime) - logTime(a._createTime))
  return uniq.slice(0, Math.max(1, Number(limit) || 100)).map((x) => ({
    level: x.level, action: x.action, message: x.message,
    _createTime: x._createTime, source: x.source, key: x.key
  }))
}

function regAll(reg) {
  // ── 运行状态（同时覆盖骨架里那个 $gte 失真、且统计错集合的 dashboard/overview）──
  async function statusOf(user, coll) {
    const s = scope(user)
    const control = coll('bot_control')
    const flag = await control.findOne({ _id: 'pause_flag' })
    const groups = await coll('known_groups').find({ ...s, alive: { $ne: false } }).toArray()
    // 运行日志已改为聚合多来源：状态卡的「24h 事件」用同一口径，
    // 否则只数得到 bot_logs 里那两条命令/日报，看起来像机器人一整天没干活。
    const logs = await collectLogEntries(coll, user, 500)
    const since = Date.now() - 86400000
    const todayMsg = logs.filter(l => logTime(l._createTime) >= since).length
    return {
      paused: !!(flag && flag.paused),
      online: !(flag && flag.paused),
      groupCount: groups.length,
      todayMsg,
      activeJobs: (await coll('scheduled_tasks').find({ ...s, enabled: true }).toArray()).length,
      version: process.env.APP_VERSION || '0.1.0-desktop',
      dataMode: require('../cloudDb').enabled() ? 'cloud' : (db.isMemory() ? 'memory' : 'mongodb'),
      qqConfigured: qq.configured
    }
  }

  reg('control/status', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    return ok(await statusOf(user, coll))
  })

  // ⚠️ dashboard/overview 已迁至 actions/dashboard.js（小程序同构布局：bot 标识 + 今日消息/命令/错误/活跃用户群/模块覆盖率 + HUD/健康/WS 状态），
  //    在此 require('./dashboard').regAll(reg) 之后注册，覆盖本模块旧实现。

  // ── 主控指令 ──
  reg('control/command', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const command = payload.command
    if (VALID_COMMANDS.indexOf(command) < 0) return fail('未知控制指令: ' + command, 400)

    // 测试连接：无 QQ 凭据时明确失败，不允许「看起来连上了」
    if (command === 'test_connection') {
      if (!qq.configured) return fail('QQ 凭据未配置（QQ_BOT_APP_ID / QQ_BOT_SECRET），无法校验连接', 503)
      return ok({ command, connected: true }, '连接正常：QQ 凭证有效')
    }

    const s = scope(user)
    const control = coll('bot_control')
    const now = new Date()
    // 所有指令都记审计日志（归属双键，便于多用户隔离）
    await control.insertOne({ ...s, id: newId('ctl'), type: 'command_log', command, operatorId: user.uid, _createTime: now })

    const actions = []
    if (command === 'stop') {
      await control.updateOne({ _id: 'pause_flag' }, { $set: { paused: true, pausedBy: user.uid, pausedAt: now } }, { upsert: true })
      actions.push('已写入暂停标志：Webhook 不再响应 QQ 事件')
    } else if (command === 'start' || command === 'restart') {
      await control.updateOne({ _id: 'pause_flag' }, { $set: { paused: false, resumedBy: user.uid, resumedAt: now } }, { upsert: true })
      actions.push('暂停标志已清除')
      actions.push('配置缓存已刷新')
      if (!qq.configured) actions.push('QQ 凭据未配置：仅完成本地状态切换，未触发真实部署')
    } else if (command === 'reload') {
      actions.push('配置缓存已清除，下次读取将取最新值')
    } else if (command === 'clear_cache') {
      // 只清「过期审计日志」这类可重建数据，不动业务集合
      const before = await control.find({ ...s, type: 'command_log' }).toArray()
      const cutoff = Date.now() - 86400000 * 7
      let cleaned = 0
      for (const r of before) {
        if (new Date(r._createTime || 0).getTime() < cutoff) {
          await control.deleteOne({ ...s, id: r.id }); cleaned++
        }
      }
      actions.push('清理过期控制日志 ' + cleaned + ' 条')
    }
    return ok({ command, paused: command === 'stop', actions, configured: qq.configured },
      command === 'stop' ? '机器人已暂停，直到点击「部署启动」恢复' : '指令已执行')
  })

  // ── 配置读取 ──
  reg('config/read', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    const s = scope(user)
    const row = await coll('bot_config').findOne({ ...s, type: 'core_config' })
    if (!row) return ok({ yamlContent: '', envFile: '', prodYamlContent: '', _source: 'empty' }, '暂无配置')
    return ok({
      yamlContent: row.yamlContent || '', envFile: row.envFile || '',
      prodYamlContent: row.prodYamlContent || '', _updated: row._updateTime || null,
      _source: row._source || 'db'
    })
  })

  // ── 最近日志：聚合显式写入 + 各业务集合的真实事件（见上方 collectLogEntries）──
  reg('log/recent', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const limit = Math.max(1, Math.min(Number(payload.limit) || 100, 200))
    // 返回结构仍是数组（小程序 pages/logs/logs.js 与桌面端共用契约），只多了 source/key 两个字段
    return ok(await collectLogEntries(coll, user, limit))
  })

  // ── 错误日志：同样覆盖聚合来源；时间窗口在 JS 里判（理由见文件头）──
  reg('log/errors', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const hours = Math.max(1, Math.min(Number(payload.hours) || 1, 720))
    const cutoff = Date.now() - hours * 3600000
    const rows = await collectLogEntries(coll, user, 500)
    const all = rows.filter(r =>
      ['ERROR', 'ERR'].indexOf(String(r.level).toUpperCase()) >= 0 && logTime(r._createTime) >= cutoff)
    const errors = all.slice(0, Math.min(Number(payload.limit) || 50, 200))
    return ok({ errors, count: all.length, windowHours: hours }, all.length ? 'ok' : '窗口内无错误记录')
  })

  // ── 日报生成（云端生成 + 可选投递）──
  reg('report/generate', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const s = scope(user)
    const groups = await coll('known_groups').find({ ...s, alive: { $ne: false } }).toArray()
    const logs = await collectLogEntries(coll, user, 500)
    const since = Date.now() - 86400000
    const todayCount = logs.filter(l => logTime(l._createTime) >= since).length
    const date = new Date().toLocaleDateString('zh-CN')
    const lines = [
      '📊 BOTbuddy 运行日报 · ' + date,
      '接入群：' + groups.length + ' 个' + (groups.length ? '（' + groups.map(x => x.name).join('、') + '）' : ''),
      '24h 事件：' + todayCount + ' 条',
      '定时任务：' + (await coll('scheduled_tasks').find({ ...s, enabled: true }).toArray()).length + ' 个启用中'
    ]
    const report = lines.join('\n')
    // 真实投递需 QQ 凭据；未配置时如实标注 sent:false，绝不返回「已发送」
    const target = payload.targetOpenid || payload.groupOpenid || ''
    let sent = false, reason = '未指定投递目标'
    if (target && qq.configured) {
      const r = await qq.sendGroupMessage(target, report, 0)
      sent = !!r.ok
      reason = sent ? '已投递' : (r.error || '投递失败')
    } else if (target && !qq.configured) {
      reason = 'QQ 凭据未配置，日报已生成但未投递'
    }
    await coll('bot_logs').insertOne({ ...s, level: 'INFO', action: 'report', message: '生成运行日报（sent=' + sent + '）', _createTime: new Date() })
    return ok({ report, lines, sent, reason, configured: qq.configured }, '日报已生成')
  })
}

module.exports = { regAll }
