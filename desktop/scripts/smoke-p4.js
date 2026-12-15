// P4 冒烟：定时任务 / 违禁词 / 菜单面板 / 自检 / 服务开关，全部打真实 HTTP。
// 用法：后端已启动后 `node desktop/scripts/smoke-p4.js`（API_BASE 可覆盖）
const BASE = process.env.API_BASE || 'http://127.0.0.1:3000/api'
const U = 'p4_' + Date.now().toString(36)
const PW = 'p4-pass-2026'
// 每次跑用新的 10 位 AppID：mybot/add 要求全局唯一，固定值会让第二次跑挂
const APPID = String(Math.floor(1000000000 + Math.random() * 8999999999))

async function api(action, data, token) {
  const body = { action, ...(data || {}) }
  if (token) body.token = token
  const r = await fetch(BASE, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return r.json()
}

let pass = 0, fail = 0
const fails = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; fails.push(name + (detail ? ' — ' + detail : '')); console.log('  ✗ ' + name + (detail ? ' — ' + detail : '')) }
}

;(async () => {
  // 准备：注册一个干净账号，再给它挂一台机器人（走 mybot/add 会校验 8~12 位数字 AppID）
  const reg = await api('auth/register', { username: U, password: PW })
  const token = reg.data && reg.data.token
  ok('准备：注册测试账号', !!token, JSON.stringify(reg).slice(0, 100))

  const addBot = await api('mybot/add', { appId: APPID, appSecret: 'test-secret-abc' }, token)
  ok('准备：绑定机器人', addBot.ok, JSON.stringify(addBot).slice(0, 100))
  const sw = await api('mybot/switch', { appId: APPID }, token)
  ok('准备：切换为激活机器人', sw.ok, JSON.stringify(sw).slice(0, 100))

  // ── 定时任务 ──
  console.log('\n[1] 定时任务')
  const t0 = await api('task/list', {}, token)
  ok('空账号任务列表为空数组', t0.ok && Array.isArray(t0.data) && t0.data.length === 0)

  const badCreate = await api('task/create', { name: '缺目标', hour: 8, minute: 0, content: 'x' }, token)
  ok('无目标被拒（400）', badCreate.code === 400, JSON.stringify(badCreate).slice(0, 100))

  const created = await api('task/create', {
    name: 'P4 冒烟任务', hour: 9, minute: 15, weekdays: [1, 3, 5],
    content: '这是一条冒烟测试内容', targetGroups: [APPID + '_grp'], retryCount: 1
  }, token)
  const taskId = created.data && created.data.id
  ok('创建任务成功', created.ok && !!taskId, JSON.stringify(created).slice(0, 140))
  ok('任务时间/重复文案正确', created.data && created.data.timeText === '09:15' && created.data.repeatText.indexOf('一') >= 0, JSON.stringify(created.data && { t: created.data.timeText, r: created.data.repeatText }))

  const stats1 = await api('task/stats', {}, token)
  ok('统计：total=1 / active=1', stats1.ok && stats1.data.total === 1 && stats1.data.active === 1, JSON.stringify(stats1.data))

  const ran = await api('task/run', { id: taskId }, token)
  // 这条不能锁死 ran:false —— 有没有凭据是运行态决定的：
  //   无凭据 ⇒ ran:false 且必须给出 reason；有凭据 ⇒ ran:true 且必须真的吐出逐目标结果。
  // 锁死 false 等于「永远不许用户配好凭据」，功能一升级就误报回归。
  const ranData = (ran && ran.data) || {}
  const ranHonest = ran.ok && (
    ranData.ran === false
      ? !!ranData.reason
      : (ranData.ran === true && Array.isArray(ranData.results) && ranData.results.length > 0 &&
         (Number(ranData.successCount || 0) + Number(ranData.failCount || 0)) === ranData.results.length)
  )
  ok('立即执行如实回报（无凭据 ran:false；有凭据 ran:true + 逐目标结果）', ranHonest, JSON.stringify(ran).slice(0, 200))

  const logs = await api('task/logs', { limit: 10 }, token)
  ok('执行日志已落库', logs.ok && (logs.data.list || []).length === 1 && logs.data.stats.runs === 1, JSON.stringify(logs.data && logs.data.stats))
  ok('日志里记录了未配置原因', logs.ok && logs.data.list.length > 0 && JSON.stringify(logs.data.list[0]).indexOf('configured') >= 0)

  const tog = await api('task/toggle', { id: taskId }, token)
  ok('暂停任务', tog.ok && tog.data.enabled === false)

  const upd = await api('task/update', { id: taskId, name: '改名后', source: { type: 'text', content: '新内容' } }, token)
  ok('仅改内容不丢目标群', upd.ok && (upd.data.targetGroups || []).length === 1, JSON.stringify(upd.data && upd.data.targetGroups))

  const logStats = await api('task/logStats', {}, token)
  ok('日志容量统计可用', logStats.ok && typeof logStats.data.avgDuration === 'number', JSON.stringify(logStats.data))

  const c2c = await api('task/c2c_targets', {}, token)
  ok('私聊目标接口可用', c2c.ok && Array.isArray(c2c.data))

  const cleared = await api('task/logClear', {}, token)
  ok('未确认的清空被拒（400）', cleared.code === 400)

  // ── 违禁词 ──
  console.log('\n[2] 违禁词')
  const wfBad = await api('wordfilter/add', { word: '', matchType: 'exact' }, token)
  ok('空词被拒（400）', wfBad.code === 400)

  const wfRegexBad = await api('wordfilter/add', { word: '([', matchType: 'regex' }, token)
  ok('非法正则在保存前被拒', wfRegexBad.code === 400 && /正则/.test(wfRegexBad.message || ''), JSON.stringify(wfRegexBad).slice(0, 100))

  const wf = await api('wordfilter/add', { word: '加微信', matchType: 'fuzzy', ruleAction: 'mute', priority: 10, muteMin: 5 }, token)
  ok('新增违禁词成功', wf.ok && wf.data.action === 'mute' && wf.data.muteDuration === 300, JSON.stringify(wf.data))

  const wfDup = await api('wordfilter/add', { word: '加微信' }, token)
  ok('重复词被拒（409）', wfDup.code === 409)

  const wfBatch = await api('wordfilter/batch_add', { text: '代开发票,刷单\n免费领 代开发票' }, token)
  ok('批量导入去重正确（新增 3 跳过 1）', wfBatch.ok && wfBatch.data.added === 3 && wfBatch.data.skipped === 1, JSON.stringify(wfBatch.data))

  const wfList = await api('wordfilter/list', {}, token)
  ok('列表返回 4 条', wfList.ok && wfList.data.length === 4, JSON.stringify(wfList.data && wfList.data.length))

  const wfTog = await api('wordfilter/toggle', { id: wf.data.id }, token)
  ok('停用规则', wfTog.ok && wfTog.data.enabled === false)

  const wfStats = await api('wordfilter/stats', { days: 30 }, token)
  ok('统计结构完整', wfStats.ok && Array.isArray(wfStats.data.dailyStats) && wfStats.data.dailyStats.length === 30 && typeof wfStats.data.totalHits === 'number')

  const wfLogs = await api('wordfilter/logs', { limit: 10 }, token)
  ok('命中日志可分页', wfLogs.ok && Array.isArray(wfLogs.data.list))

  // ── 菜单 / 面板 ──
  console.log('\n[3] 菜单与面板')
  const menuBad = await api('menu/set', { buttons: [{ type: 'menu', name: '空子菜单', sub_menu_items: [] }] }, token)
  ok('空子菜单被拒', menuBad.code === 400, JSON.stringify(menuBad).slice(0, 100))

  const menuSet = await api('menu/set', { buttons: [
    { type: 'send_message', name: '🌿我的花园', send_message: '/菜单 我的花园' },
    { type: 'menu', name: '📋更多', sub_menu_items: [{ type: 'send_message', name: '签到', send_message: '/签到' }] }
  ] }, token)
  ok('保存菜单成功', menuSet.ok && menuSet.data.pushed === false, JSON.stringify(menuSet).slice(0, 120))

  const menuQ = await api('menu/query', {}, token)
  ok('菜单回读一致', menuQ.ok && menuQ.data.buttons.length === 2 && menuQ.data.configured === true)

  const panelBad = await api('panel/set', { scene: 'group', panels: Array.from({ length: 21 }, (_, i) => ({ type: 'command', name: 'p' + i, command: '/x' })) }, token)
  ok('面板超 20 项被拒（平台限制）', panelBad.code === 400, JSON.stringify(panelBad).slice(0, 100))

  const panelSet = await api('panel/set', { scene: 'group', panels: [{ type: 'command', name: '签到', desc: '每日签到', command: '/签到' }] }, token)
  ok('保存面板成功', panelSet.ok && panelSet.data.panels.length === 1)

  const panelList = await api('panel/list', { scene: 'group' }, token)
  ok('面板回读 + 限制元信息', panelList.ok && panelList.data.limit === 20 && panelList.data.nameMax === 32)

  const panelDel = await api('panel/delete', { id: panelSet.data.panels[0].id }, token)
  ok('删除面板项', panelDel.ok && panelDel.data.deleted === 1)

  // ── 自检 / 服务开关 ──
  console.log('\n[4] 自检与服务开关')
  const env = await api('env/check', {}, token)
  ok('自检返回 9 项', env.ok && env.data.total >= 9, JSON.stringify({ p: env.data && env.data.passed, t: env.data && env.data.total }))
  // 这三条曾经写死「必须标红」，那是「功能未实现」时代的断言。
  // 调度器已接 node-cron、MongoDB 已接上之后，再锁 false 就是把升级判成回归。
  // 正确的判据是「状态与自己的说明必须一致」——不许谎报，也不许假装未实现。
  const checkBy = (k) => (env.data.checks || []).find(c => c.key === k) || {}
  const sch = checkBy('scheduler')
  ok('调度器检查项如实反映运行态（启动/未启动与 detail 一致）',
    !!sch.key && (sch.passed ? /已运行|已启动/.test(sch.detail) : /未启动/.test(sch.detail)),
    JSON.stringify(sch))
  const wc = checkBy('webhook')
  ok('webhook 检查项如实反映（有 secret=验签就绪，没有=说明会 503）',
    !!wc.key && (wc.passed ? /验签就绪/.test(wc.detail) : /503/.test(wc.detail)),
    JSON.stringify(wc))
  const dbc = checkBy('db')
  ok('数据库检查项如实反映运行态（MongoDB/内存与 detail 一致）',
    !!dbc.key && (dbc.passed ? /MongoDB 已连接/.test(dbc.detail) : /内存/.test(dbc.detail)),
    JSON.stringify(dbc))

  const svc = await api('services/list', {}, token)
  ok('服务清单 9 项', svc.ok && svc.data.length === 9, JSON.stringify(svc.data && svc.data.length))

  // P7 起 AI 开关以 ai_config.aiEnabled 为唯一事实源，且未配置时 fail-closed。
  // 旧断言「干净账号直接开启就成功」是过期断言（守卫自判回归），这里改为先验证拒绝、
  // 写入完整配置后再验证开启与持久化 —— 与 /ai 页、services/list 的真实契约一致。
  const svcTogUnconfigured = await api('services/toggle', { id: 'ai', enabled: true }, token)
  ok('未配置 AI 时开启被如实拒绝（fail-closed）',
    svcTogUnconfigured.code === 400 && /还不能开启|配置/.test(svcTogUnconfigured.message || ''),
    JSON.stringify(svcTogUnconfigured).slice(0, 140))

  const cfgSet = await api('ai/config/set', {
    activeProvider: 'deepseek',
    providers: { deepseek: { apiKey: 'p4-smoke-key', baseUrl: 'https://api.example.com/v1', model: 'deepseek-chat' } }
  }, token)
  ok('准备：写入一份完整 AI 配置', !!cfgSet.ok, JSON.stringify(cfgSet).slice(0, 140))

  const svcTog = await api('services/toggle', { id: 'ai', enabled: true }, token)
  ok('配置完成后可开启 ai 服务', svcTog.ok && svcTog.data.enabled === true, JSON.stringify(svcTog).slice(0, 140))

  const svcEcho = await api('services/list', {}, token)
  ok('开关状态已持久化（services/list 与 ai_config 同源）',
    svcEcho.ok && !!svcEcho.data.find(s => s.id === 'ai' && s.enabled === true))

  const svcBad = await api('services/toggle', { id: 'nope', enabled: true }, token)
  ok('未知服务被拒（404）', svcBad.code === 404)

  // ── 归属隔离 ──
  console.log('\n[5] 双键隔离')
  const other = await api('auth/register', { username: U + '_b', password: PW })
  const tok2 = other.data && other.data.token
  const t2 = await api('task/list', {}, tok2)
  ok('另一个账号看不到别人的任务', t2.ok && t2.data.length === 0)
  const wf2 = await api('wordfilter/list', {}, tok2)
  ok('另一个账号看不到别人的违禁词', wf2.ok && wf2.data.length === 0)

  console.log('\n' + (fail === 0 ? '[PASS] ' : '[FAIL] ') + pass + '/' + (pass + fail) + (fail ? '\n失败项:\n - ' + fails.join('\n - ') : ''))
  process.exit(fail === 0 ? 0 : 1)
})().catch(e => { console.error('冒烟异常:', e); process.exit(1) })
