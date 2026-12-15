// 自托管定时调度器（替代 CloudBase 的 qq-bot-scheduler 定时触发器）
//
// 设计取舍（为什么长这样）：
//  1. node-cron 只负责「每分钟叫我一次」。真正的「这一分钟该不该跑」由各域自己的
//     scanDue 判定——因为要判定的是**库里的记录**（每条有自己的 cron / hour:minute /
//     time），不是进程内注册的表达式。把两者混在一起，就变成「改配置要重启进程」。
//  2. 业务逻辑一行都不在这里写：全部复用 actions/*.scanXxx（与手动触发同一个函数）。
//     调度器只做「顺序 + 锁 + 日志 + 异常隔离」四件事。
//  3. 单轮失败必须隔离：某条订阅抓不到，不能让早报和关键词也跟着不跑。
//  4. 幂等：同一分钟只完整跑一轮（进程内 planKey 防抖 + 库锁防多进程）。
//  5. 如实记录：每一域实际做了什么、失败原因原文，都进 scheduler_runs，供「系统自检」读。
const cron = require('node-cron')
const { planKeyOf, bjPartsOf } = require('./cron-match')

const LOCK_ID = 'scheduler_tick'
const LOCK_TTL_MS = 40000 // 小于 60s：上一轮卡死时不至于永久锁死
const RUNS_KEEP = 200

const state = {
  started: false,
  task: null,
  lastTickAt: 0,
  lastPlanKey: '',
  lastResult: null,
  runs: 0,      // 本进程 tick 次数（**不是**持久累计：重启归零，历史在 scheduler_runs 集合里）
  totalSend: 0, // 累计真实发送成功数
  lastError: '',
  ticking: false,
}

function collOf(db) {
  return function (name) { return db.collection(name) }
}

// 库锁：热重载 / 双开进程时，避免两个 tick 同时抓取同一批源（会把源站打限流）
async function acquireLock(coll, nowMs) {
  const prev = await coll('cron_locks').findOne({ _id: LOCK_ID })
  if (prev && prev.at) {
    const age = nowMs - new Date(prev.at).getTime()
    if (age >= 0 && age < LOCK_TTL_MS) return false
  }
  await coll('cron_locks').updateOne(
    { _id: LOCK_ID },
    { $set: { at: new Date(nowMs), pid: process.pid } },
    { upsert: true },
  )
  return true
}

async function releaseLock(coll) {
  // 🚨 必须把 at 拨回「很久以前」：TTL 判定读的是 at，只写 releasedAt 的话，
  //    下一次 tick 看到 at 还是几秒前 ⇒ 判为「别的进程正在跑」⇒ 整轮静默跳过。
  //    （踩过：手动 tick 连点两次，第二次起五域全空，而返回里只有 skipped、不报错。）
  await coll('cron_locks').updateOne(
    { _id: LOCK_ID },
    { $set: { at: new Date(0), releasedAt: new Date() } },
  ).catch(function () {})
}

// 单个域的包装：异常隔离 + 计时 + 结果归一
async function runStep(name, fn) {
  const t0 = Date.now()
  try {
    const r = await fn()
    return { name: name, ok: true, ms: Date.now() - t0, result: r || {} }
  } catch (e) {
    const msg = String((e && e.message) || e)
    console.error('[scheduler] ' + name + ' 失败：', e)
    return { name: name, ok: false, ms: Date.now() - t0, error: msg, result: {} }
  }
}

// 一轮完整扫描
// opts: { now, dryRun, skip:['feeds',...], only:['tasks'] }
async function tick(db, opts) {
  const o = opts || {}
  const nowMs = Number(o.now) || Date.now()
  const planKey = planKeyOf(nowMs)
  const coll = collOf(db)

  // ① 同一分钟只完整跑一轮：node-cron 与手动 tick 可能在同一分钟各叫一次
  if (!o.force && !o.dryRun && state.lastPlanKey === planKey) {
    return { ok: true, skipped: 'same-minute', planKey: planKey, steps: [] }
  }
  if (state.ticking) {
    return { ok: true, skipped: 'already-running', planKey: planKey, steps: [] }
  }

  // ② 库锁（dryRun 不写库，不参与锁）
  if (!o.dryRun) {
    const got = await acquireLock(coll, nowMs)
    if (!got) return { ok: true, skipped: 'locked-by-other-process', planKey: planKey, steps: [] }
  }

  state.ticking = true
  const steps = []
  const only = Array.isArray(o.only) && o.only.length ? o.only : null
  const skip = Array.isArray(o.skip) ? o.skip : []
  const want = function (n) { return (only ? only.indexOf(n) >= 0 : true) && skip.indexOf(n) < 0 }

  try {
    // 顺序有讲究：先抓取入队，再发汇总 —— 否则 20:00 的汇总发出去时，
    // 20:00 这一轮刚抓到的新文章还在路上，会「晚一天才到」。
    if (want('feeds')) {
      steps.push(await runStep('feeds', async function () {
        return await require('./actions/subscribe').scanFeeds(coll, { now: nowMs, dryRun: o.dryRun, botAppId: o.botAppId })
      }))
    }
    if (want('digests')) {
      steps.push(await runStep('digests', async function () {
        return await require('./actions/subscribe').scanDigests(coll, { now: nowMs, dryRun: o.dryRun, botAppId: o.botAppId, force: !!o.forceDigest })
      }))
    }
    if (want('daily')) {
      steps.push(await runStep('daily', async function () {
        return await require('./actions/daily').scanDue(coll, { now: nowMs, dryRun: o.dryRun, botAppId: o.botAppId, forcePeriod: o.forcePeriod })
      }))
    }
    if (want('keyword')) {
      steps.push(await runStep('keyword', async function () {
        return await require('./actions/keyword').scanDue(coll, { now: nowMs, dryRun: o.dryRun, botAppId: o.botAppId })
      }))
    }
    if (want('tasks')) {
      steps.push(await runStep('tasks', async function () {
        return await require('./actions/tasks').scanDue(coll, { now: nowMs, dryRun: o.dryRun, botAppId: o.botAppId })
      }))
    }
    // 点歌队列消费（每分钟最多一首 / 每目标）：卡片一直承诺「约 1 分钟推送一首」，
    // 但此前桌面端没有任何消费方 ⇒ 队列只增不减、点完永远收不到歌。真推「封面 + ▶ 播放」卡片。
    if (want('song')) {
      steps.push(await runStep('song', async function () {
        return await require('./actions/songPush').scanDue(coll, { now: nowMs, dryRun: o.dryRun })
      }))
    }

    const failed = steps.filter(function (s) { return !s.ok })
    const sent = steps.reduce(function (n, s) {
      const r = s.result || {}
      return n + (Number(r.sent) || 0) + (Number(r.pushed) || 0)
    }, 0)
    const out = {
      ok: failed.length === 0,
      planKey: planKey,
      now: new Date(nowMs).toISOString(),
      steps: steps,
      sent: sent,
      failedSteps: failed.map(function (s) { return s.name + ': ' + s.error }),
    }
    state.lastTickAt = nowMs
    // 手动 tick（带 botAppId 或 markPlan=false）不占用全局计划键，避免「用户点一下」把本分钟的定时侧吃掉
    if (o.markPlan !== false && !o.botAppId) state.lastPlanKey = planKey
    state.lastResult = out
    state.runs++
    state.totalSend += sent
    state.lastError = failed.length ? out.failedSteps.join(' | ') : ''

    // 落库（保留最近 RUNS_KEEP 条）：供「系统自检」与日志页读，不新建关系型结构
    if (!o.dryRun) {
      await coll('scheduler_runs').insertOne({
        _id: 'run_' + nowMs + '_' + Math.random().toString(36).slice(2, 8),
        at: new Date(nowMs),
        planKey: planKey,
        ok: out.ok,
        sent: sent,
        steps: steps.map(function (s) {
          const r = s.result || {}
          return {
            name: s.name, ok: s.ok, ms: s.ms, error: s.error || '',
            scanned: Number(r.scanned) || 0, due: Number(r.due) || 0,
            pushed: Number(r.pushed) || 0, queued: Number(r.queued) || 0,
            sent: Number(r.sent) || 0, failed: Number(r.failed) || 0,
            missed: Number(r.missed) || 0, skipped: Number(r.skipped) || 0,
          }
        }),
      }).catch(function () {})
      // 裁剪：超过上限就删最旧的（内存与 Mongo 都支持 deleteOne）
      try {
        const all = await coll('scheduler_runs').find({}).toArray()
        if (all.length > RUNS_KEEP) {
          all.sort(function (a, b) { return new Date(a.at || 0) - new Date(b.at || 0) })
          for (const row of all.slice(0, all.length - RUNS_KEEP)) {
            await coll('scheduler_runs').deleteOne({ _id: row._id })
          }
        }
      } catch (e) { /* 裁剪失败不影响主流程 */ }
    }
    return out
  } finally {
    state.ticking = false
    if (!o.dryRun) await releaseLock(coll)
  }
}

// 启动：每分钟 tick 一次（node-cron 的 6 段表达式：秒 分 时 日 月 周）
function start(db, opts) {
  if (state.started) return { ok: true, note: '已在运行' }
  const o = opts || {}
  // 启动时先补一轮（进程重启后 ≤30 分钟的迟到任务，靠 tasks.scanDue 的宽限期补发）
  if (o.catchUp !== false) {
    setTimeout(function () {
      tick(db, { force: true }).catch(function (e) { console.error('[scheduler] 启动补跑失败：', e) })
    }, Number(o.catchUpDelayMs) || 3000)
  }
  state.task = cron.schedule('* * * * *', function () {
    tick(db).catch(function (e) { console.error('[scheduler] tick 异常：', e) })
  }, { scheduled: true })
  state.started = true
  console.log('[scheduler] 已启动（每分钟 tick，时区判定用北京时间）')
  return { ok: true }
}

function stop() {
  if (state.task && typeof state.task.stop === 'function') state.task.stop()
  state.task = null
  state.started = false
  console.log('[scheduler] 已停止')
}

function status() {
  const r = state.lastResult
  return {
    started: state.started,
    ticking: state.ticking,
    runs: state.runs,
    totalSend: state.totalSend,
    lastTickAt: state.lastTickAt ? new Date(state.lastTickAt).toISOString() : '',
    lastPlanKey: state.lastPlanKey,
    lastError: state.lastError,
    last: r ? {
      ok: r.ok, planKey: r.planKey, sent: r.sent,
      steps: (r.steps || []).map(function (s) {
        const x = s.result || {}
        return {
          name: s.name, ok: s.ok, ms: s.ms, error: s.error || '',
          scanned: Number(x.scanned) || 0, due: Number(x.due) || 0,
          pushed: Number(x.pushed) || 0, queued: Number(x.queued) || 0,
          sent: Number(x.sent) || 0, failed: Number(x.failed) || 0,
          missed: Number(x.missed) || 0, skipped: Number(x.skipped) || 0,
        }
      }),
      failedSteps: r.failedSteps || [],
    } : null,
  }
}

// 仅供测试：重置进程内状态（不触碰库）
function _resetForTest() {
  state.lastTickAt = 0
  state.lastPlanKey = ''
  state.lastResult = null
  state.runs = 0
  state.totalSend = 0
  state.lastError = ''
  state.ticking = false
}

// 下一次「有活要干」的时刻（给配置页展示；只按分钟粒度粗算）
function bjNowParts(ms) { return bjPartsOf(ms == null ? Date.now() : ms) }

module.exports = { start, stop, tick, status, _resetForTest, bjNowParts }
