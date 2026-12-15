// 调度器心跳观察器：等 N 秒后对比 scheduler/status 的 runs 计数，
// 用来证明「node-cron 真的在自动 tick」，而不是只有手动调用才跑。
//   node server/scripts/sched-watch.js [等待秒数]
// 判据：runs 增长 且 lastPlanKey 变化 ⇒ 自动 tick 有效；否则打印 NO 并非零退出。
const BASE = process.env.API_BASE || 'http://127.0.0.1:3000/api'
const WAIT = Math.max(30, Math.min(300, Number(process.argv[2]) || 75))

async function api(action, data, token) {
  const body = { action, ...(data || {}) }
  if (token) body.token = token
  const r = await fetch(BASE, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return r.json()
}

;(async () => {
  const U = 'watch_' + Date.now().toString(36)
  const reg = await api('auth/register', { username: U, password: 'SchedWatch-2026' })
  const tk = reg.data && reg.data.token
  if (!tk) { console.error('无法登录：', reg.message); process.exit(1) }

  const s1 = await api('scheduler/status', {}, tk)
  console.log('T0  runs=' + s1.data.runs + '  planKey=' + s1.data.lastPlanKey + '  started=' + s1.data.started)
  await new Promise(function (r) { setTimeout(r, WAIT * 1000) })
  const s2 = await api('scheduler/status', {}, tk)
  console.log('T1  runs=' + s2.data.runs + '  planKey=' + s2.data.lastPlanKey)

  const grew = Number(s2.data.runs) > Number(s1.data.runs)
  const moved = String(s2.data.lastPlanKey) !== String(s1.data.lastPlanKey)
  console.log('AUTO_TICK=' + (grew && moved ? 'YES' : 'NO'))
  if (s2.data.last) {
    console.log('lastSteps=' + (s2.data.last.steps || []).map(function (s) {
      return s.name + ':' + (s.ok ? 'ok' : 'ERR') + '(scan ' + s.scanned + ', due ' + s.due + ')'
    }).join(' '))
    if (s2.data.last.failedSteps && s2.data.last.failedSteps.length) {
      console.log('failedSteps=' + s2.data.last.failedSteps.join(' | '))
    }
  }
  process.exit(grew && moved ? 0 : 1)
})().catch(function (e) { console.error('观察失败：', e); process.exit(1) })
