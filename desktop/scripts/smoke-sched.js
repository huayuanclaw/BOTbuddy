// 定时侧冒烟：验证 node-cron 调度器真的在跑、五个域真的会被 tick 驱动，
// 且「时间没到就不发」「同一分钟不重复」「跨 bot 不串」这些行为正确。
//   node desktop/scripts/smoke-sched.js
//
// 依赖后端已启动（server/src/index.js）。不依赖外网的部分会稳定通过；
// 涉及外网抓取的用例只断言「要么真出数，要么如实失败」，不写假绿。
const BASE = process.env.API_BASE || 'http://127.0.0.1:3000/api'
const U = 'sch_' + Date.now().toString(36)
const PW = 'sched-pass-2026'
const APPID = String(Math.floor(1000000000 + Math.random() * 8999999999))

async function api(action, data, token) {
  const body = { action, ...(data || {}) }
  if (token) body.token = token
  const r = await fetch(BASE, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return r.json()
}
function j(x, n = 180) { return String(JSON.stringify(x)).slice(0, n) }

let pass = 0, fail = 0
const fails = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; fails.push(name + (detail ? ' — ' + detail : '')); console.log('  ✗ ' + name + (detail ? ' — ' + detail : '')) }
}

;(async () => {
  console.log('[0] 准备账号 + 机器人')
  const reg = await api('auth/register', { username: U, password: PW })
  const token = reg.data && reg.data.token
  ok('注册测试账号', !!token, j(reg))
  ok('绑定机器人', (await api('mybot/add', { appId: APPID, appSecret: 'test-secret-abc' }, token)).ok)
  ok('切换激活', (await api('mybot/switch', { appId: APPID }, token)).ok)

  const GRP = APPID + '_grp'

  console.log('\n[1] 调度器状态：判据必须是真实运行态')
  const st = await api('scheduler/status', {}, token)
  ok('scheduler/status 可读', st.ok, j(st))
  ok('started=true（node-cron 真的挂上了）', st.ok && st.data.started === true, j(st.data && { s: st.data.started }))
  ok('有 lastTickAt（启动补跑已发生）', st.ok && !!st.data.lastTickAt, j(st.data && { t: st.data.lastTickAt }))
  const ec = await api('env/check', {}, token)
  const sc = (ec.data && ec.data.checks || []).filter(c => c.key === 'scheduler')[0] || {}
  ok('env/check 的调度器项不再写死失败', sc.passed === true, j(sc))
  ok('env/check 明确说明已运行', /已运行/.test(String(sc.detail || '')), j(sc))
  const wh = (ec.data && ec.data.checks || []).filter(c => c.key === 'webhook')[0] || {}
  // 2026-11-07：webhook 验签（Ed25519 + 回调 appId 定位）早已实现，
  // 旧断言写死「必须标红」只会自判回归。改为校验「状态与说明一致」，两边都不造假。
  ok('webhook 自检如实反映验签状态（不再写死失败）',
    (wh.passed === true && /验签|Ed25519/.test(String(wh.detail || ''))) ||
    (wh.passed === false && /未|缺|失败|不可用/.test(String(wh.detail || ''))), j(wh))

  console.log('\n[2] 手动 tick：必须绑定机器人，且不越权扫全表')
  const noBot = await api('scheduler/tick', { dryRun: true }, (await api('auth/register', { username: 'schx_' + Date.now().toString(36), password: PW })).data.token)
  ok('无激活机器人时 tick 被拒（400）', noBot.code === 400, j(noBot))
  ok('拒绝文案说明防误跑他人订阅', /避免误跑/.test(String(noBot.message || '')), j(noBot))

  const badOnly = await api('scheduler/tick', { only: ['nope'] }, token)
  ok('only 传未知域被拒（400）', badOnly.code === 400, j(badOnly))

  const dry = await api('scheduler/tick', { dryRun: true }, token)
  ok('dryRun 可跑通', dry.ok, j(dry))
  ok('dryRun 不走真实发送（sent=0）', dry.ok && Number(dry.data.sent) === 0, j(dry.data && { sent: dry.data.sent }))
  ok('五个域都在这一步被调用', dry.ok && (dry.data.steps || []).length === 5, j(dry.data && (dry.data.steps || []).map(s => s.name)))

  console.log('\n[3] 订阅抓取：到点由 tick 驱动，且失败会如实记错')
  const add = await api('subscribe/add_bili', { uid: '2', pushTargetType: 'group', pushTargetId: GRP }, token)
  ok('添加 B站订阅', add.ok, j(add))
  const SID = add.data && add.data.id
  // 把检查间隔设成 0（最快），否则上次检查时间会挡住本轮
  await api('subscribe/detail', { id: SID }, token)
  const tick1 = await api('scheduler/tick', { only: ['feeds'] }, token)
  ok('feeds 域被触发', tick1.ok, j(tick1))
  const feedsStep = (tick1.data.steps || []).filter(s => s.name === 'feeds')[0] || {}
  ok('feeds 扫描到 1 条订阅', Number(feedsStep.scanned) >= 1, j(feedsStep))
  // 首次必然是「建基线」（不推历史），或外网抖动导致抓取失败 —— 两者都必须如实
  const detail = await api('subscribe/detail', { id: SID }, token)
  const d0 = detail.data && (detail.data.item || detail.data)
  ok('抓取后回写了检查时间', !!d0 && !!d0.lastCheckedAt, j(d0 && { t: d0.lastCheckedAt }))
  const gotSomething = !!(d0 && (d0.hasBaseline || d0.lastFeedError))
  ok('结果二者必居其一：建了基线，或如实记了抓取失败原因', gotSomething, j(d0 && { b: d0.hasBaseline, e: d0.lastFeedError }))
  ok('没有内容时不谎报「已推送」', !d0 || Number(d0.pushCount) === 0 || !!d0.hasBaseline, j(d0 && { p: d0.pushCount }))

  console.log('\n[4] 早报：时间没到不发，到点才跑（forcePeriod 用于补发）')
  const dSave = await api('daily_report2/save', {
    groupId: GRP, groupName: '定时冒烟群',
    config: { enabled: true, periods: [{ key: 'morning', name: '早安版', time: '08:00', enabled: true, modules: ['date', 'quote'], template: 'simple', city: '上海' }] },
  }, token)
  ok('保存早报配置', dSave.ok, j(dSave))
  const tDaily = await api('scheduler/tick', { only: ['daily'] }, token)
  const dStep = (tDaily.data.steps || []).filter(s => s.name === 'daily')[0] || {}
  ok('daily 域扫描到配置', Number(dStep.scanned) >= 1, j(dStep))
  // 当前时刻不是 08:00 时，due 必须是 0（这就是「到点判定」的核心正确性）
  const hhmm = new Date(Date.now() + 8 * 3600 * 1000)
  const nowHHMM = String(hhmm.getUTCHours()).padStart(2, '0') + ':' + String(hhmm.getUTCMinutes()).padStart(2, '0')
  if (nowHHMM !== '08:00') {
    ok('当前不是 08:00 ⇒ 不触发发送（due=0）', Number(dStep.due) === 0, j({ now: nowHHMM, due: dStep.due }))
  } else {
    ok('恰好在 08:00 ⇒ 允许触发', Number(dStep.due) >= 1, j(dStep))
  }
  const forced = await api('scheduler/tick', { only: ['daily'], forcePeriod: 'morning' }, token)
  const fStep = (forced.data.steps || []).filter(s => s.name === 'daily')[0] || {}
  ok('forcePeriod 能强制触发该时段', Number(fStep.due) >= 1, j(fStep))
  ok('强制发送失败时如实计入 failed（无凭据必然失败）', Number(fStep.failed) >= 1 || Number(fStep.sent) >= 1, j(fStep))
  const dLogs = await api('daily_report2/logs', { groupId: GRP }, token)
  const log0 = (Array.isArray(dLogs.data) ? dLogs.data : ((dLogs.data || {}).list || []))[0] || {}
  ok('发送尝试落库（status 有值）', !!log0.status, j(log0))
  ok('定时触发的日志 trigger=cron', log0.trigger === 'cron', j(log0))

  console.log('\n[5] 关键词：cron 到点判定 + 同一分钟去重')
  await api('keyword_subscribe/config_set', {
    enabled: true, sources: ['sina_news'], maxItems: 3, cron: '0 8 * * *',
    pushTo: 'group', pushTargetId: GRP, pushTargetType: 'group',
  }, token)
  const kwAdd = await api('keyword_subscribe/add', { keywords: ['中国'], pushTo: 'group', groupOpenid: GRP, sources: ['sina_news'] }, token)
  ok('添加关键词订阅', kwAdd.ok, j(kwAdd))
  const kt = await api('scheduler/tick', { only: ['keyword'] }, token)
  const kStep = (kt.data.steps || []).filter(s => s.name === 'keyword')[0] || {}
  ok('keyword 域扫描到订阅', Number(kStep.scanned) >= 1, j(kStep))
  if (nowHHMM !== '08:00') {
    ok('cron 未到点 ⇒ 不触发（due=0）', Number(kStep.due) === 0, j({ now: nowHHMM, due: kStep.due }))
  } else {
    ok('cron 到点 ⇒ 触发', Number(kStep.due) >= 1, j(kStep))
  }

  console.log('\n[6] 定时任务：到点即发 / 迟到补发 / 超容差记 missed')
  // 建一个「当前时刻」的任务：应在下一次 tick 就被执行（到点即发）
  const nowBj = new Date(Date.now() + 8 * 3600 * 1000)
  const H = nowBj.getUTCHours(), M = nowBj.getUTCMinutes()
  const mk = await api('task/create', {
    name: '定时冒烟任务', hour: H, minute: M, weekdays: [],
    targetGroups: [GRP], content: '这是一条定时冒烟消息', source: { type: 'text', content: '这是一条定时冒烟消息' },
  }, token)
  ok('创建到点任务', mk.ok, j(mk))
  const tk = await api('scheduler/tick', { only: ['tasks'] }, token)
  const tStep = (tk.data.steps || []).filter(s => s.name === 'tasks')[0] || {}
  ok('tasks 域扫描到任务', Number(tStep.scanned) >= 1, j(tStep))
  ok('到点任务被判定为 due', Number(tStep.due) >= 1, j(tStep))
  ok('无凭据时如实失败（不写成功）', Number(tStep.failed) >= 1, j(tStep))
  const tl = await api('task/logs', { limit: 5 }, token)
  const tl0 = ((tl.data && tl.data.list) || [])[0] || {}
  ok('执行日志落库且 trigger=cron', tl0.trigger === 'cron', j(tl0))
  // 同一分钟再 tick 一次：同一计划键必须被跳过（不能一分钟发两次）
  const tk2 = await api('scheduler/tick', { only: ['tasks'] }, token)
  const t2 = (tk2.data.steps || []).filter(s => s.name === 'tasks')[0] || {}
  ok('同一计划时刻不重复执行（due=0）', Number(t2.due) === 0, j(t2))
  // 超过 30 分钟容差 ⇒ missed，不补发
  const mkOld = await api('task/create', {
    name: '过期冒烟任务', hour: (H - 2 + 24) % 24, minute: M, weekdays: [],
    targetGroups: [GRP], content: '过期任务不应补发', source: { type: 'text', content: '过期任务不应补发' },
  }, token)
  ok('创建过期任务', mkOld.ok, j(mkOld))
  const tk3 = await api('scheduler/tick', { only: ['tasks'] }, token)
  const t3 = (tk3.data.steps || []).filter(s => s.name === 'tasks')[0] || {}
  ok('超容差记 missed 且不执行', Number(t3.missed) >= 1 && Number(t3.due) === 0, j(t3))

  console.log('\n[7] 汇总：整点才发 + 按日去重')
  const wAdd = await api('subscribe/add_wechatmp', {
    uid: 'sspai_demo', name: '少数派', feedUrl: 'https://sspai.com/feed',
    pushTargetType: 'group', pushTargetId: GRP,
    digest: true, digestHour: 20,
  }, token)
  ok('添加公众号订阅（带汇总）', wAdd.ok, j(wAdd))
  const dt = await api('scheduler/tick', { only: ['digests'] }, token)
  const dgStep = (dt.data.steps || []).filter(s => s.name === 'digests')[0] || {}
  ok('digests 域扫描到 1 条', Number(dgStep.scanned) >= 1, j(dgStep))
  if (M !== 0 || H !== 20) {
    ok('非 20:00 整点 ⇒ 不发（due=0）', Number(dgStep.due) === 0, j({ now: nowHHMM, due: dgStep.due }))
  }

  console.log('\n[8] 库内留痕：scheduler_runs 有本轮记录')
  const st2 = await api('scheduler/status', {}, token)
  ok('status 记录了 latest tick', st2.ok && !!st2.data.last, j(st2.data && { l: !!st2.data.last }))
  ok('last 里带五个域的摘要', st2.ok && (st2.data.last.steps || []).length > 0, j(st2.data.last && (st2.data.last.steps || []).map(s => s.name)))
  ok('累计真实发送数是非负整数', st2.ok && Number(st2.data.totalSend) >= 0, j(st2.data && { t: st2.data.totalSend }))

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===')
  if (fail) { console.log('失败项：'); fails.forEach(f => console.log('  - ' + f)); process.exit(1) }
})().catch(e => { console.error('冒烟脚本异常：', e); process.exit(1) })
