/**
 * QQ 端自主定时任务向导 端到端守卫（2026-11-18）
 *
 * 锁死主人本轮需求（5 张截图）：
 *  1. 定时任务也能在 QQ 端设置，私聊 / QQ 群都能配（真写 scheduled_tasks）；
 *  2. 可自主选模块（桌面 44 模块真源 daily.MODULE_META：29 内置 + 15 个 ShowAPI 在线插件）；
 *  3. 可设推送时间（hour/minute/weekdays，严格校验不静默回落）；
 *  4. 可选内容源（每日早报 / 多媒体推送 / 新闻速递 / 自定义文本）；
 *  5. 订阅方式参考订阅中心（分步向导卡片 + 整串口令 + 分页）。
 *  闭环：QQ 建的任务与软件端同源，到点由 scheduler.scanDue 捡起真推送。
 *
 * 真库隔离：所有写库用假 botAppId（__QQTASK_GUARD__），跑完 deleteMany 清理，
 * 绝不碰真实 owner u_c95eb3c63c35d743 / botAppId 1903406947。发送全用桩。
 */
const fs = require('fs')
const path = require('path')
const ROOT = path.join(__dirname, '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')

let pass = 0, fail = 0
const fails = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  [OK] ' + name) }
  else { fail++; fails.push(name + (detail ? ' -> ' + detail : '')); console.log('  [FAIL] ' + name + (detail ? ' -> ' + detail : '')) }
}

const T = require('../server/src/qqTaskPush')
const ACTIONS = require('../server/src/actions')
const daily = require('../server/src/daily')

console.log('\n======== QQ 端自主定时任务向导 端到端守卫 ========')

// ── A. 整串口令，绝不误伤自然语言 ──────────────────────
console.log('\n-- A. 口令整串匹配')
ok('A1 定时推送/定时任务/定时列表 = menu',
  ['定时推送', '定时任务', '定时列表', '定时'].every(t => T.intentOf(t).kind === 'menu'))
ok('A2 新建/取消/保存 精确识别',
  T.intentOf('定时新建').kind === 'new' && T.intentOf('取消定时').kind === 'cancel'
  && T.intentOf('定时保存').kind === 'save')
ok('A3 选源：中英别名归一',
  T.intentOf('定时源 dailyReport').value === 'dailyReport'
  && T.intentOf('定时源 每日早报').value === 'dailyReport'
  && T.intentOf('定时源 自定义文本').value === 'text'
  && T.intentOf('定时源 webSearch').value === 'webSearch')
ok('A4 模块勾选/分页/全选/清空',
  T.intentOf('定时模块 date').kind === 'module' && T.intentOf('定时模块 date').value === 'date'
  && T.intentOf('定时模块页 2').page === 2
  && T.intentOf('定时全选').on === true && T.intentOf('定时清空模块').on === false)
ok('A5 时间/重复日严格解析',
  T.intentOf('定时时间 08:30').hour === 8 && T.intentOf('定时时间 08:30').minute === 30
  && T.intentOf('定时每天').value.length === 0
  && JSON.stringify(T.intentOf('定时周 1,3,5').value) === '[1,3,5]')
ok('A6 管理/启停/删除带序号',
  T.intentOf('定时管理 2').page === 2 && T.intentOf('定时启停 1').no === 1
  && T.intentOf('定时删除 3').no === 3)
ok('A7 自然语言不误伤（帮我设置个定时任务 / 今天定时了吗）',
  T.intentOf('帮我设置个定时任务') === null && T.intentOf('今天定时了吗') === null
  && T.intentOf('定时') && T.intentOf('设置闹钟') === null,
  JSON.stringify([T.intentOf('帮我设置个定时任务'), T.intentOf('今天定时了吗'), T.intentOf('设置闹钟')]))
ok('A8 非法时间给明确报错，不静默吞掉也不进草稿',
  T.intentOf('定时时间 abc') === null
  && T.intentOf('定时时间 25:99').kind === 'timeInvalid'
  && T.intentOf('定时时间 08:99').kind === 'timeInvalid')

// ── A2. 内容源参数口令（新闻关键词 / 条数 / 媒体类型 / 来源渠道）──
console.log('\n-- A2. 内容源参数口令')
ok('A9 关键词整串识别（中英/多词/含空格）',
  T.intentOf('定时关键词 AI').kind === 'keyword' && T.intentOf('定时关键词 AI').value === 'AI'
  && T.intentOf('定时关键词 AI,航天 2026').value === 'AI,航天 2026'
  && T.intentOf('定时关键词') === null)
ok('A10 条数 1-10，超范围明确报错',
  T.intentOf('定时条数 8').kind === 'count' && T.intentOf('定时条数 8').value === 8
  && T.intentOf('定时条数 1').value === 1 && T.intentOf('定时条数 10').value === 10
  && T.intentOf('定时条数 0').kind === 'countInvalid'
  && T.intentOf('定时条数 11').kind === 'countInvalid'
  && T.intentOf('定时条数 abc') === null)
ok('A11 媒体类型：中文/key 归一，非法不识别',
  T.intentOf('定时类型 图片').kind === 'mediaType' && T.intentOf('定时类型 图片').value === 'image'
  && T.intentOf('定时类型 video').value === 'video' && T.intentOf('定时类型 音频').value === 'audio'
  && T.intentOf('定时类型 图片视频') === null)
ok('A12 新闻来源渠道：中英归一/去重/默认/非法',
  T.intentOf('定时来源 新浪,百度').kind === 'sources'
  && JSON.stringify(T.intentOf('定时来源 新浪,百度').value) === '["sina_news","baidu_news"]'
  && JSON.stringify(T.intentOf('定时来源 weibo,知乎,weibo').value) === '["weibo","zhihu"]'
  && JSON.stringify(T.intentOf('定时来源默认').value) === '["sina_news","baidu_news"]'
  && T.intentOf('定时来源 某不知名站').kind === 'sourcesInvalid')
ok('A13 参数口令不误伤自然语言',
  T.intentOf('帮我设置个定时条数提醒') === null
  && T.intentOf('今天的关键词是什么') === null
  && T.intentOf('定时条数') === null)
ok('A14 归一函数与条数区间真源',
  T.normSourceKey('新浪新闻') === 'sina_news' && T.normSourceKey('ZHihu') === 'zhihu'
  && T.normSourceKey('未知') === ''
  && T.normMediaType('IMAGE') === 'image' && T.normMediaType('音频') === 'audio'
  && T.countRangeOf('news', '').max === 10
  && T.countRangeOf('webSearch', 'image').max === 3
  && T.countRangeOf('webSearch', 'video').max === 1
  && T.countRangeOf('webSearch', 'audio').max === 1)

// ── B. 目标推导：群里=本群，私聊=自己 ──────────────────
console.log('\n-- B. 推送目标推导')
const tgGroup = T.targetOf({ scene: 'group', groupId: 'g_qtask_guard', openid: 'o1' })
const tgC2C = T.targetOf({ scene: 'c2c', openid: 'o_c2c_guard' })
ok('B1 群里 → targetGroups=[本群]，c2c 为空', tgGroup && tgGroup.targetGroups.length === 1
  && tgGroup.targetGroups[0] === 'g_qtask_guard' && tgGroup.targetC2C.length === 0, JSON.stringify(tgGroup))
ok('B2 私聊 → targetC2C=[自己]，群为空', tgC2C && tgC2C.targetC2C.length === 1
  && tgC2C.targetC2C[0] === 'o_c2c_guard' && tgC2C.targetGroups.length === 0, JSON.stringify(tgC2C))
ok('B3 无群 openid 不猜目标（返回 null）', T.targetOf({ scene: 'group', groupId: '' }) === null)
ok('B4 草稿 key 按目标隔离（群/私聊不同）',
  T.draftKeyOf({ scene: 'group', groupId: 'g1' }) === 'group:g1'
  && T.draftKeyOf({ scene: 'c2c', openid: 'o1' }) === 'c2c:o1')

// ── C. 44 模块真源（29 内置 + 15 个 ShowAPI 在线插件）/ 内容源 4 种 ──────────
console.log('\n-- C. 模块与内容源真源')
ok('C1 模块真源 44 项、8 分类（15 个在线插件已接入）',
  Object.keys(daily.MODULE_META).length === 44
  && new Set(Object.keys(daily.MODULE_META).map(k => daily.MODULE_META[k].category)).size === 8)
ok('C2 截图里的代表模块都在（日期农历/早安问候/天气/每日一言/养护知识）',
  ['date', 'greeting', 'weather', 'quote', 'plantcare'].every(k => !!daily.MODULE_META[k]))
ok('C3 4 种内容源齐全',
  ['dailyReport', 'webSearch', 'news', 'text'].every(k => !!T.SRC_LABEL[k]))
ok('C4 默认草稿：早报源 + 4 默认模块 + 08:00',
  T.blankDraft().source.type === 'dailyReport'
  && T.blankDraft().source.modules.length === 4
  && T.blankDraft().hour === 8 && T.blankDraft().minute === 0)
ok('C5 默认草稿带内容源参数字段（关键词/条数/媒体类型/来源）',
  T.blankDraft().source.keyword === ''
  && T.blankDraft().source.count === 5
  && T.blankDraft().source.mediaType === 'image'
  && Array.isArray(T.blankDraft().source.sources))
ok('C6 来源/媒体类型真源对齐 keyword.js 与桌面 daily-modules.ts',
  JSON.stringify(T.NEWS_SOURCES.map(s => s.key)) === '["sina_news","baidu_news","weibo","zhihu"]'
  && JSON.stringify(T.NEWS_DEFAULT_SOURCES) === '["sina_news","baidu_news"]'
  && JSON.stringify(T.MEDIA_TYPES.map(m => m.key)) === '["image","video","audio"]'
  && T.MEDIA_TYPES[0].maxCount === 3 && T.MEDIA_TYPES[1].maxCount === 1)

// ── D. 源码契约：真数据链、双链接线、同源、到点执行 ──────
console.log('\n-- D. 真数据链与接线')
const gw = read('server/src/qqGateway.js')
const tp = read('server/src/qqTaskPush.js')
const tk = read('server/src/actions/tasks.js')
ok('D1 网关文本链接了 qqTaskPush（①f，静态命令之前）',
  gw.indexOf("require('./qqTaskPush')") >= 0 && gw.indexOf('qqTaskPush.resolve(db, content') >= 0
  && gw.indexOf('qqTaskPush.intentOf(content)') >= 0)
ok('D2 网关按钮回调链也接了 qqTaskPush（handleInteractionEvent）',
  (gw.match(/qqTaskPush\.resolve\(ddb/g) || []).length >= 1)
ok('D3 qqTaskPush 走 dispatch，不自行读写任务集合',
  tp.indexOf("require('./actions').dispatch") >= 0
  && (tp.match(/collection\('scheduled_tasks'/g) || []).length === 0)
ok('D4 task/bot_* 六个 action 齐全',
  ['bot_meta', 'bot_list', 'bot_create', 'bot_toggle', 'bot_delete', 'bot_draft']
    .every(a => tk.indexOf("reg('task/" + a + "'") >= 0))
ok('D5 botScope 只按 botAppId 反推归属，拒绝调用方传 ownerUserId',
  tk.indexOf("findOne({ appId: appId })") >= 0 && tk.indexOf('botAppId 无效') >= 0)
ok('D6 bot_create 写 scheduled_tasks 且带 botAppId（软件端同源）',
  tk.indexOf("coll('scheduled_tasks').insertOne(doc)") >= 0
  && tk.indexOf('ownerUserId: u.uid, botAppId: u.botAppId') >= 0)
ok('D7 到点执行仍走 scanDue → buildTaskContent 同链（未另起炉灶）',
  read('server/src/scheduler.js').indexOf("require('./actions/tasks').scanDue") >= 0
  && read('server/src/actions/tasks.js').indexOf('buildTaskContent(coll, source') >= 0)
ok('D8 订阅中心的「定时推送」按钮指向定时任务向导',
  read('server/src/qqSubscribe.js').indexOf("data: '定时任务'") >= 0
  && read('server/src/qqSubscribe.js').indexOf('直接在本群配定时任务') >= 0)
ok('D9 静态 commandDefs 的「定时任务」仍在（软件端/模板优先，① 未抢）',
  read('server/src/data/commandDefs.js').indexOf('定时任务') >= 0)
// 🚨 字段映射契约：QQ save 必须按源类型分流，news 写 keywords、webSearch 写 keyword/mediaType/count，
//    绝不能把所有源都塞进 src.content（本轮真 bug 根因）。执行链 buildTaskContentRaw 读的正是这些字段。
ok('D10 save 按源分流写字段（news→keywords / webSearch→keyword+mediaType+count）',
  tp.indexOf("src.keywords = kw ? kw.split") >= 0
  && tp.indexOf('src.keyword = kw') >= 0
  && tp.indexOf('src.mediaType = mt.key') >= 0
  && tp.indexOf("delete src.keyword") >= 0
  && tp.indexOf('countRangeOf') >= 0)
ok('D11 执行链确实消费 source.keywords / keyword / mediaType / count（非 content）',
  (tk.match(/src\.keywords/g) || []).length >= 2
  && tk.indexOf('String(src.keyword') >= 0
  && tk.indexOf('src.mediaType') >= 0
  && tk.indexOf('src.count') >= 0)
ok('D12 bot_meta 暴露 paramMeta 参数元数据（4 来源/3 媒体类型/条数区间）',
  tk.indexOf('paramMeta') >= 0 && tk.indexOf('newsSources') >= 0
  && tk.indexOf('mediaTypes') >= 0 && tk.indexOf('newsCount') >= 0)

// ── E. 真库端到端：QQ 建任务 → 同源读出 → 草稿 → 启停删除 → 构建 ──
console.log('\n-- E. 真库端到端（隔离 botAppId，桩发送）')
;(async function () {
  let MongoClient = null
  try { MongoClient = require(path.join(ROOT, 'server/node_modules/mongodb')).MongoClient } catch (e) { MongoClient = null }
  if (!MongoClient) {
    ok('E0 MongoDB 可用', false, '未找到 mongodb 驱动')
    return finish()
  }
  const TAG = '__QQTASK_GUARD__'
  let cli = null, db = null
  try {
    cli = new MongoClient('mongodb://127.0.0.1:27017', { serverSelectionTimeoutMS: 2500 })
    await cli.connect()
    db = cli.db('botbuddy')
    await db.command({ ping: 1 })
  } catch (e) {
    console.log('  · MongoDB 未启动，跳过 E 段落实测')
    try { if (cli) await cli.close() } catch (e2) { /* ignore */ }
    return finish()
  }

  const coll = (n) => db.collection(n)
  try {
    await coll('user_bots').deleteMany({ appId: TAG })
    await coll('user_bots').deleteMany({ botAppId: TAG })
    await coll('scheduled_tasks').deleteMany({ botAppId: TAG })
    await coll('task_drafts').deleteMany({ botAppId: TAG })
    await coll('user_bots').insertOne({
      _id: TAG + '_bot', appId: TAG, botAppId: TAG, ownerUserId: TAG + '_owner',
      appSecret: 'stub_secret_for_guard', isActive: true
    })

    const call = (action, payload) => ACTIONS.dispatch(action, {
      user: { uid: '', botAppId: TAG },
      payload: Object.assign({ botAppId: TAG }, payload || {}),
      coll: coll
    })

    // 元数据：QQ 端真拿到 44 模块与 4 源
    const meta = await call('task/bot_meta', {})
    ok('E1 bot_meta 返回 44 模块 / 4 内容源',
      !!(meta && meta.ok && meta.data.modules.length === 44 && meta.data.sources.length === 4),
      JSON.stringify(meta && meta.data && { m: meta.data.modules.length, s: meta.data.sources.length }))

    // ── QQ 群建一个每日早报任务（带模块 + 时间 + 目标）──
    const src = { type: 'dailyReport', modules: ['date', 'greeting', 'weather', 'quote'], template: 'simple', city: '北京' }
    const r1 = await call('task/bot_create', {
      name: 'QQ群早报', hour: 8, minute: 0, weekdays: [], source: src,
      targetGroups: ['g_qtask_guard'], targetC2C: []
    })
    ok('E2 QQ 群定时任务真写入', !!(r1 && r1.ok && r1.data && r1.data.timeText === '08:00'),
      JSON.stringify(r1 && { ok: r1.ok, msg: r1.message, t: r1.data && r1.data.timeText }))
    // ── QQ 私聊建一个自定义文本任务 ──
    const r2 = await call('task/bot_create', {
      name: '私聊提醒', hour: 21, minute: 30, weekdays: [1, 3, 5],
      source: { type: 'text', content: '今天记得浇水' }, content: '今天记得浇水',
      targetGroups: [], targetC2C: ['o_c2c_guard']
    })
    ok('E3 QQ 私聊定时任务真写入', !!(r2 && r2.ok), JSON.stringify(r2 && { ok: r2.ok, msg: r2.message }))

    // 原始库字段：同源 + 目标 + botAppId
    const raw = await coll('scheduled_tasks').find({ botAppId: TAG }).toArray()
    const gRow = raw.filter(x => (x.targetGroups || []).indexOf('g_qtask_guard') >= 0)[0]
    const cRow = raw.filter(x => (x.targetC2C || []).indexOf('o_c2c_guard') >= 0)[0]
    ok('E4 群任务落 targetGroups + botAppId（软件端同源）',
      !!(gRow && gRow.botAppId === TAG && gRow.source.type === 'dailyReport' && gRow.source.modules.length === 4),
      JSON.stringify(gRow && { bot: gRow.botAppId, type: gRow.source.type, mods: gRow.source.modules.length }))
    ok('E5 私聊任务落 targetC2C + weekdays',
      !!(cRow && (cRow.targetC2C || [])[0] === 'o_c2c_guard' && JSON.stringify(cRow.weekdays) === '[1,3,5]'),
      JSON.stringify(cRow && { c2c: cRow.targetC2C, wd: cRow.weekdays }))

    // 软件端同源读出：bot_list 按目标各读到 1 条
    const lg = await call('task/bot_list', { targetGroups: ['g_qtask_guard'], targetC2C: [] })
    const lc = await call('task/bot_list', { targetGroups: [], targetC2C: ['o_c2c_guard'] })
    ok('E6 软件端同源读出：群 1 条', !!(lg && lg.ok && lg.data.list.length === 1), JSON.stringify(lg && lg.data && lg.data.total))
    ok('E7 软件端同源读出：私聊 1 条', !!(lc && lc.ok && lc.data.list.length === 1), JSON.stringify(lc && lc.data && lc.data.total))
    ok('E8 不串目标：私聊列表看不到群任务', !(lc.data.list[0] && (lc.data.list[0].targetGroups || []).length))

    // 草稿按目标隔离
    await call('task/bot_draft', { op: 'set', draftKey: 'group:g_qtask_guard', draft: { name: '群草稿' } })
    await call('task/bot_draft', { op: 'set', draftKey: 'c2c:o_c2c_guard', draft: { name: '私聊草稿' } })
    const dg = await call('task/bot_draft', { op: 'get', draftKey: 'group:g_qtask_guard' })
    const dc = await call('task/bot_draft', { op: 'get', draftKey: 'c2c:o_c2c_guard' })
    ok('E9 草稿按目标隔离不串味', dg.data.draft.name === '群草稿' && dc.data.draft.name === '私聊草稿',
      JSON.stringify([dg.data.draft, dc.data.draft]))

    // 启停 / 删除
    const toggled = await call('task/bot_toggle', { id: gRow.id, targetGroups: ['g_qtask_guard'], targetC2C: [] })
    const afterToggle = await coll('scheduled_tasks').findOne({ id: gRow.id })
    ok('E10 启停真生效', !!(toggled && toggled.ok) && afterToggle.enabled === false)
    const cross = await call('task/bot_toggle', { id: gRow.id, targetGroups: ['OTHER_GROUP'], targetC2C: [] })
    ok('E11 跨目标启停被拒（不串改别人的任务）', !(cross && cross.ok), JSON.stringify(cross && cross.message))
    const del = await call('task/bot_delete', { id: cRow.id, targetGroups: [], targetC2C: ['o_c2c_guard'] })
    ok('E12 删除真生效', !!(del && del.ok) && !(await coll('scheduled_tasks').findOne({ id: cRow.id })))

    // ── 到点构建 + 投递闭环（桩 qqClient + botCredential，真调 executeTask）──
    // 🚨 tasks.js 顶部静态 require('../qqClient')，必须在注入桩之后清缓存重新加载，
    //    否则 dispatcher 早先绑定的真客户端会把桩指挥成 MOCK（fail-closed 是正确保护，非 bug）。
    const qqPath = require.resolve('../server/src/qqClient')
    const tasksPath = require.resolve('../server/src/actions/tasks')
    const credPath = require.resolve('../server/src/botCredential')
    const realQq = require.cache[qqPath]
    const realTasks = require.cache[tasksPath]
    const realCred = require.cache[credPath]
    const sent = []
    const stubQq = {
      withBotCredential: async (cred, fn) => fn(),
      currentCred: () => ({ appId: TAG, environment: 'production' }),
      sendGroupMessage: async (gid, opts) => { sent.push({ gid, opts }); return { ok: true, configured: true, data: { message_id: 'stub_g_' + sent.length } } },
      sendC2cMessage: async (oid, content, msgType) => { sent.push({ oid, content, msgType }); return { ok: true, configured: true, data: { message_id: 'stub_c_' + sent.length } } },
      sendChannelMessage: async () => { throw new Error('不应走频道') },
      auditNoteOf: () => ''
    }
    require.cache[qqPath] = { id: qqPath, filename: qqPath, loaded: true, exports: stubQq }
    delete require.cache[tasksPath]
    delete require.cache[credPath]
    try {
      const TASKS = require('../server/src/actions/tasks')
      // 恢复群任务启用后真执行一次（构建 dailyReport：真模块渲染，桩发送）
      await coll('scheduled_tasks').updateOne({ id: gRow.id }, { $set: { enabled: true, lastRunKey: '' } })
      const row = await coll('scheduled_tasks').findOne({ id: gRow.id })
      const exec = await TASKS.executeTask(coll, row, { trigger: 'manual' })
      ok('E13 到点执行真构建 + 真投递（同 scheduler 链）', !!(exec && exec.ran && exec.successCount >= 1),
        JSON.stringify(exec && { ran: exec.ran, ok: exec.ok, succ: exec.successCount, reason: exec.reason }))
      ok('E14 群任务投递到本群 openid', sent.some(s => s.gid === 'g_qtask_guard'),
        JSON.stringify(sent.map(s => s.gid || s.oid)))
    } finally {
      if (realQq) require.cache[qqPath] = realQq
      else delete require.cache[qqPath]
      if (realTasks) require.cache[tasksPath] = realTasks
      else delete require.cache[tasksPath]
      if (realCred) require.cache[credPath] = realCred
      else delete require.cache[credPath]
    }

    // 非法时刻：bot_create 必须 400，绝不静默回落 08:00
    const badTime = await call('task/bot_create', {
      name: '坏时间', hour: 99, minute: 0, source: { type: 'text', content: 'x' },
      targetGroups: ['g_qtask_guard'], targetC2C: []
    })
    ok('E15 非法小时被拒（不静默回落 08:00）', !(badTime && badTime.ok), JSON.stringify(badTime && badTime.message))
    const noTarget = await call('task/bot_create', {
      name: '无目标', hour: 8, minute: 0, source: { type: 'text', content: 'x' }
    })
    ok('E16 无目标被拒', !(noTarget && noTarget.ok), JSON.stringify(noTarget && noTarget.message))

    // ── E17+: 🚨 真跑 QQ 向导全流程，验证参数从口令 → 草稿 → 落库 → 执行链的字段闭环 ──
    // 这是本轮 bug 的核心回归：旧版把关键词写进 src.content，执行链读 keywords ⇒ 参数全丢。
    const ctxGroup = { botAppId: TAG, scene: 'group', groupId: 'g_param_guard', openid: 'o_guard', nick: '守卫' }
    const runWizard = async (seq) => {
      let last = null
      for (const s of seq) last = await T.resolve(db, s, ctxGroup)
      return last
    }
    // 新闻速递：关键词 + 条数 + 来源渠道 + 时间 + 保存
    await runWizard([
      '定时新建', '定时源 news', '定时关键词 祝桥,地铁', '定时条数 7',
      '定时来源 新浪,百度', '定时名称 新闻参数守卫', '定时下一步', '定时时间 09:45', '定时保存'
    ])
    const newsRow = (await coll('scheduled_tasks').find({ botAppId: TAG, name: '新闻参数守卫' }).toArray())[0]
    ok('E17 新闻源：关键词/条数/来源真落库（非 content）',
      !!(newsRow && newsRow.source.type === 'news'
        && JSON.stringify(newsRow.source.keywords) === '["祝桥","地铁"]'
        && newsRow.source.count === 7
        && JSON.stringify(newsRow.source.sources) === '["sina_news","baidu_news"]'
        && newsRow.source.keyword === undefined),
      JSON.stringify(newsRow && newsRow.source))
    // 多媒体推送：关键词 + 条数 + 媒体类型（切视频→条数应被 clamp 成 1）
    await runWizard([
      '定时新建', '定时源 webSearch', '定时关键词 城市夜景', '定时条数 3',
      '定时类型 视频', '定时名称 媒体参数守卫', '定时下一步', '定时时间 10:15', '定时保存'
    ])
    const mediaRow = (await coll('scheduled_tasks').find({ botAppId: TAG, name: '媒体参数守卫' }).toArray())[0]
    ok('E18 多媒体源：关键词/媒体类型/条数真落库（视频固定 1 条）',
      !!(mediaRow && mediaRow.source.type === 'webSearch'
        && mediaRow.source.keyword === '城市夜景'
        && mediaRow.source.mediaType === 'video'
        && mediaRow.source.count === 1
        && mediaRow.source.content === undefined),
      JSON.stringify(mediaRow && mediaRow.source))

    // 执行链真消费：桩 feeds.kwFetchItems，用 E17 落库的 source 调 buildTaskContent，
    // 断言它按关键词检索（标题含关键词），证明参数确实喂进了构建链而非被忽略。
    const feedsPath = require.resolve('../server/src/feeds')
    const realFeeds = require.cache[feedsPath]
    const kwSeen = { kws: null, n: null }
    require.cache[feedsPath] = { id: feedsPath, filename: feedsPath, loaded: true, exports: Object.assign({}, require('../server/src/feeds'), {
      kwFetchItems: async (kws, sources, n) => {
        kwSeen.kws = kws; kwSeen.n = n
        return { items: kws.map((k, i) => ({ title: k + ' 真检索条目 ' + i, url: 'https://example.com/' + i })), used: ['sina_news'], reasons: [] }
      },
      kwFetchNotice: () => ''
    }) }
    delete require.cache[tasksPath]
    delete require.cache[credPath]
    try {
      const TASKS2 = require('../server/src/actions/tasks')
      const built = await TASKS2.buildTaskContent(coll, newsRow.source, { botAppId: TAG, ownerUserId: TAG + '_owner' })
      ok('E19 执行链真按关键词检索（关键词/条数喂进 feeds.kwFetchItems）',
        !!(built && built.ok
          && JSON.stringify(kwSeen.kws) === '["祝桥","地铁"]'
          && kwSeen.n === 7
          && built.text.indexOf('祝桥') >= 0),
        JSON.stringify({ ok: built && built.ok, kwSeen: kwSeen, text: built && String(built.text).slice(0, 80) }))
      ok('E20 新闻构建结果挂 article 卡片（链接收进按钮，正文不裸奔）',
        !!(built && built.preview && built.preview.kind === 'news'
          && built.media && built.media.kind === 'article'
          && built.card && built.card.buttonLabel === '▶ 查看全文'
          && /^https?:\/\//.test(String(built.card.url || ''))),
        JSON.stringify(built && { kind: built.preview && built.preview.kind, media: built.media, btn: built.card && built.card.buttonLabel, url: built.card && built.card.url }))
    } finally {
      if (realFeeds) require.cache[feedsPath] = realFeeds
      else delete require.cache[feedsPath]
      if (realTasks) require.cache[tasksPath] = realTasks
      else delete require.cache[tasksPath]
      if (realCred) require.cache[credPath] = realCred
      else delete require.cache[credPath]
    }

    // ── F. 双端同源：向导按钮落命令库 + 软件改动回吐 QQ（2026-11-18）──
    // 主人截图反馈「生成的菜单按钮没有在软件里面生成」，本轮把它整棵树接进命令库，
    // 并让 qqTaskPush 优先读命令库 ⇒ 软件里改文案 / 排序 / 启停，QQ 端立刻跟着变。
    console.log('\n-- F. 双端同源（向导按钮落库 + 回吐）')
    const WIZ = require('../server/src/data/taskWizardSpec')
    const seed = require('../desktop/src/data/builtinCommands.json')
    const gmod = seed.filter((m) => m.id === 'menu_group_tools')[0] || { commands: [] }
    const byName = (n) => gmod.commands.filter((c) => c.name === n)[0]
    const rowsOfC = (c) => ((c && c.keyboard && c.keyboard.content && c.keyboard.content.rows) || [])

    ok('F1 命令库种子收录向导 6 个节点（定时任务 + 5 步）',
      [WIZ.ROOT_NAME].concat(WIZ.STEPS.map((s) => s.name)).every((n) => !!byName(n)),
      [WIZ.ROOT_NAME].concat(WIZ.STEPS.map((s) => s.name)).filter((n) => !byName(n)).join(','))
    ok('F2 「定时任务」不再是自引用死按钮（level 3 / 上级=定时订阅 / 5 行键盘）',
      (() => {
        const c = byName(WIZ.ROOT_NAME)
        return !!(c && c.level === 3 && c.parent === WIZ.ROOT_PARENT && rowsOfC(c).length === 5
          && rowsOfC(c).reduce((n, r) => n + r.buttons.length, 0) === 9)
      })(),
      JSON.stringify(byName(WIZ.ROOT_NAME) && { lv: byName(WIZ.ROOT_NAME).level, p: byName(WIZ.ROOT_NAME).parent, rows: rowsOfC(byName(WIZ.ROOT_NAME)).length }))
    ok('F3 其它命令不得再把「定时任务」当别名（否则菜单视图被别名抢先命中）',
      gmod.commands.every((c) => c.name === WIZ.ROOT_NAME || (c.aliases || []).indexOf(WIZ.ROOT_NAME) < 0),
      gmod.commands.filter((c) => (c.aliases || []).indexOf(WIZ.ROOT_NAME) >= 0).map((c) => c.name).join(','))
    // 库里每一个按钮点下去都必须真的有用：要么命中山 intentOf，要么是「只填输入框」的模板钮
    const wizBtns = []
    for (const s of WIZ.STEPS) for (const b of WIZ.flatRows(WIZ.keyboardOf(s.name))) wizBtns.push(b)
    for (const b of WIZ.flatRows(WIZ.keyboardOf(WIZ.ROOT_NAME))) wizBtns.push(b)
    const deadBtns = wizBtns.filter((b) => {
      if (/[ 　]$/.test(b.data)) return false                  // 模板钮：只填框，不发消息
      if (b.data === '帮助' || b.data === '菜单 群工具') return false // 全局导航
      return !T.intentOf(b.data)
    })
    ok('F4 向导按钮全部指向真实口令（' + wizBtns.length + ' 钮无死链）',
      deadBtns.length === 0, deadBtns.map((b) => b.label + '=' + b.data).join(' | '))
    ok('F5 44 个模块全部进库（可逐条编辑 / 停用）',
      gmod.commands.filter((c) => /^定时模块\s+\S+$/.test(c.name)).length === 44,
      String(gmod.commands.filter((c) => /^定时模块\s+\S+$/.test(c.name)).length))
    // F22~F25 「软件设置的内容不对」事故（2026-11-18）：向导条目此前无 reply，
    // 被 commandLibrary ④ 段挂 contentRef=群工具 ⇒ 编辑器里显示成「群聊助手功能总览」，
    // 与 QQ 端真实向导卡对不上。锁定：向导条目必须自带真实语义 reply。
    const twCmds = gmod.commands.filter((c) => c.source === 'task_wizard')
    ok('F22 向导条目（' + twCmds.length + ' 条）全部自带真实语义 reply（不再继承群工具总览）',
      twCmds.length > 0 && twCmds.every((c) => c.reply && !c.contentRef),
      twCmds.filter((c) => !c.reply || c.contentRef).map((c) => c.name).join(','))
    ok('F23 模板钮 reply 必须写明「只填口令前缀」（不让人以为点了就触发）',
      twCmds.filter((c) => c.template).every((c) => /只填口令前缀/.test(c.reply)),
      twCmds.filter((c) => c.template && !/只填口令前缀/.test(c.reply)).map((c) => c.name).join(','))
    ok('F24 root「定时任务」的 reply 描述向导入口（新建/管理）',
      /向导入口/.test(String((byName(WIZ.ROOT_NAME) || {}).reply || '')),
      String((byName(WIZ.ROOT_NAME) || {}).reply || '').slice(0, 40))
    // 定时订阅三兄弟卡：QQ 端发这些口令命中的是 L2 别名持有者（早报/订阅/群日程）
    // 的精确回复 ⇒ contentRef 必须指向 L2 真源而不是模块锚点。
    const SIB_REF = { 每日早报: '早报', 订阅中心: '订阅', 群日历: '群日程' }
    const sibBad = Object.keys(SIB_REF).filter((n) => {
      const c = gmod.commands.filter((x) => x.name === n && x.level >= 3)[0]
      return !c || c.contentRef !== SIB_REF[n]
    })
    ok('F25 三兄弟卡 contentRef 指向 L2 别名真源（早报/订阅/群日程）',
      sibBad.length === 0, sibBad.join(','))
    const gtools = gmod.commands.filter((c) => c.source === 'group_tools' && !SIB_REF[c.name])
    ok('F26 群工具磁贴口令（' + gtools.length + ' 条）自带功能真源 reply（不再显示功能总览）',
      gtools.length > 0 && gtools.every((c) => c.reply && /功能口令/.test(c.reply) && !c.contentRef),
      gtools.filter((c) => !c.reply || !/功能口令/.test(c.reply)).slice(0, 8).map((c) => c.name).join(','))

    const S = { ownerUserId: TAG + '_owner', botAppId: TAG }
    // F6 软件端改文案：编辑「定时任务」这条内置命令 = 同名 custom_commands 覆盖行
    await coll('custom_commands').insertOne({ ...S, module: 'menu_group_tools', name: WIZ.ROOT_NAME, enabled: true,
      keyboard: { content: { rows: [{ buttons: [{ render_data: { label: '🎯 改过的入口' }, action: { type: 2, data: '定时新建' } }] }] } } })
    let wiz1 = await call('task/bot_wizard', {})
    ok('F6 软件端改文案 → QQ 端按钮文案跟着变',
      !!(wiz1 && wiz1.ok && wiz1.data.steps.root.length === 1 && wiz1.data.steps.root[0].label === '🎯 改过的入口'),
      JSON.stringify(wiz1 && wiz1.data && wiz1.data.steps.root))
    await coll('custom_commands').deleteMany({ ...S, name: WIZ.ROOT_NAME })

    // F7 软件端停用某个按钮 → QQ 键盘里真的消失
    await coll('custom_commands').insertOne({ ...S, module: 'menu_group_tools', name: '定时保存', enabled: false })
    wiz1 = await call('task/bot_wizard', {})
    ok('F7 软件端停用按钮 → QQ 端不再出现（定时保存）',
      !!(wiz1 && wiz1.ok && JSON.stringify(wiz1.data.steps).indexOf('定时保存') < 0),
      JSON.stringify(wiz1 && wiz1.data && wiz1.data.steps.time))
    await coll('custom_commands').deleteMany({ ...S, name: '定时保存' })

    // F8 软件端排序 → QQ 端顺序跟着变（order 是桌面端 ensureCmdIds 的 seed_<module>_<name> id）
    const seedId = (n) => 'seed_menu_group_tools_' + String(n).replace(/[^a-zA-Z0-9\u4e00-\u9fa5]/g, '_')
    await coll('bot_config').deleteMany({ ...S, type: 'command_order_override' })
    await coll('bot_config').insertOne({ ...S, type: 'command_order_override',
      order: { menu_group_tools: [seedId('定时推送'), seedId('定时新建')] }, moduleOrder: [], disabledModules: [] })
    wiz1 = await call('task/bot_wizard', {})
    ok('F8 软件端排序 → QQ 端按钮顺序跟着变',
      !!(wiz1 && wiz1.ok && wiz1.data.steps.root[0] && wiz1.data.steps.root[0].data === '定时推送'),
      JSON.stringify(wiz1 && wiz1.data && wiz1.data.steps.root.map((b) => b.data)))
    await coll('bot_config').deleteMany({ ...S, type: 'command_order_override' })

    // F9 QQ 端真渲染：键盘必须 ≤5 行 × ≤3 列（QQ 硬上限），模块必须分页
    const chk = (kb) => Array.isArray(kb) && kb.length > 0 && kb.length <= 5 &&
      kb.every((r) => Array.isArray(r) && r.length <= 3 && r.length > 0)
    const cMenu = await T.resolve(db, '定时任务', ctxGroup)
    ok('F9 「定时任务」卡片键盘 ≤5 行 × ≤3 列', chk(cMenu && cMenu.keyboard),
      JSON.stringify(cMenu && cMenu.keyboard && cMenu.keyboard.map((r) => r.length)))
    const cSrc = await T.resolve(db, '定时选内容源', ctxGroup)
    ok('F10 「选内容源」卡片直接可用（4 个源都在）',
      !!(cSrc && chk(cSrc.keyboard)
        && JSON.stringify(cSrc.keyboard).indexOf('定时源 dailyReport') >= 0
        && JSON.stringify(cSrc.keyboard).indexOf('定时源 text') >= 0),
      JSON.stringify(cSrc && cSrc.keyboard))
    const cMod = await T.resolve(db, '定时选模块', ctxGroup)
    const modCnt = (cMod && cMod.keyboard) ? JSON.stringify(cMod.keyboard).split('定时模块 ').length - 1 : 0
    ok('F11 「选模块」每页 6 个 + 键盘合法（44 模块分 8 页）',
      !!(cMod && chk(cMod.keyboard) && modCnt === 6),
      JSON.stringify({ rows: cMod && cMod.keyboard && cMod.keyboard.length, mods: modCnt }))
    const cMod5 = await T.resolve(db, '定时模块页 5', ctxGroup)
    const modCnt5 = (cMod5 && cMod5.keyboard) ? JSON.stringify(cMod5.keyboard).split('定时模块 ').length - 1 : 0
    ok('F12 第 5 页仍可访问且键盘合法（44 = 6×7 + 2）',
      !!(cMod5 && chk(cMod5.keyboard) && modCnt5 === 6), String(modCnt5))
    const cMod8 = await T.resolve(db, '定时模块页 8', ctxGroup)
    const modCnt8 = (cMod8 && cMod8.keyboard) ? JSON.stringify(cMod8.keyboard).split('定时模块 ').length - 1 : 0
    ok('F12b 末页可访问且键盘合法（末页 2 个在线插件）',
      !!(cMod8 && chk(cMod8.keyboard) && modCnt8 === 2), String(modCnt8))
    await T.resolve(db, '定时源 news', ctxGroup)
    const cPar = await T.resolve(db, '定时配参数', ctxGroup)
    ok('F13 「配参数」news 只显示来源渠道、不显示媒体类型',
      !!(cPar && chk(cPar.keyboard)
        && JSON.stringify(cPar.keyboard).indexOf('定时来源 sina_news') >= 0
        && JSON.stringify(cPar.keyboard).indexOf('定时类型') < 0),
      JSON.stringify(cPar && cPar.keyboard))

    // F14 变异翻红：改掉真源里的 ROOT_NAME ⇒「定时任务」不再拿到向导键盘（注入必须真实生效）
    ;(() => {
      const specPath = require.resolve('../server/src/data/taskWizardSpec')
      const libPath = require.resolve('../server/src/data/commandLibrary')
      const realSpec = require.cache[specPath]
      const realLib = require.cache[libPath]
      try {
        const stubbed = Object.assign({}, WIZ, { ROOT_NAME: '定时任务_不存在', ROOT_PARENT: '定时订阅' })
        require.cache[specPath] = { id: specPath, filename: specPath, loaded: true, exports: stubbed }
        delete require.cache[libPath]
        const L2 = require('../server/src/data/commandLibrary')
        const m2 = L2.buildCommandModules().filter((m) => m.id === 'menu_group_tools')[0]
        const c2 = m2.commands.filter((c) => c.name === '定时任务')[0]
        ok('F14 变异：换掉真源 ROOT_NAME → 「定时任务」拿不到键盘（注入真实生效）',
          !(c2 && rowsOfC(c2).length > 0), JSON.stringify(c2 && { lv: c2.level }))
      } finally {
        if (realSpec) require.cache[specPath] = realSpec; else delete require.cache[specPath]
        if (realLib) require.cache[libPath] = realLib; else delete require.cache[libPath]
      }
    })()

    // F15 后端内置模块（command/list 的 builtin 基线）也必须带键盘：
    // 桌面端是「种子骨架 + 后端同名覆盖」合并，后端若把 keyboard 抹掉，
    // 软件菜单视图就下钻不进向导（只有完整列表能看到，仍不够）。
    const LIB = require('../server/src/data/commandLibrary')
    const libMod = LIB.buildCommandModules().filter((m) => m.id === 'menu_group_tools')[0]
    const libHasKb = (n) => {
      const c = libMod.commands.filter((x) => x.name === n)[0]
      return !!(c && rowsOfC(c).length > 0)
    }
    const wizNodes = [WIZ.ROOT_NAME].concat(WIZ.STEPS.map((s) => s.name))
    ok('F15 后端内置模块 6 个向导节点都带键盘（软件菜单视图可逐级下钻）',
      wizNodes.every(libHasKb), wizNodes.filter((n) => !libHasKb(n)).join(','))

    // F16~F18 编辑链：向导节点是「纯菜单锚点」（只挂键盘、没有正文），
    // 历史上 command/add 与前端都硬性要求 reply 非空 ⇒ 改文案一律存不上。
    // 现在两处同口径放宽：带键盘可空回复；无键盘仍必须写回复。
    const uid = TAG + '_owner'
    const DISP = (action, payload) => ACTIONS.dispatch(action, {
      user: { uid, botAppId: TAG },
      payload: Object.assign({ botAppId: TAG }, payload || {}),
      coll: coll
    })
    const S2 = { ownerUserId: uid, botAppId: TAG }
    const addKb = await DISP('command/add', {
      name: '定时选内容源', reply: '', module: 'menu_group_tools', parent: '定时任务', upsert: true,
      keyboard: { content: { rows: [{ buttons: [
        { render_data: { label: '🎯 选内容源（改过）' }, action: { type: 2, data: '定时源 dailyReport' } }
      ] }] } }
    })
    ok('F16 纯菜单节点（空回复 + 带键盘）能保存 —— 软件里改文案不再被回复校验挡住',
      !!(addKb && addKb.ok), JSON.stringify(addKb))
    const wiz2 = await call('task/bot_wizard', {})
    ok('F17 步骤级改文案立即回吐 QQ（选内容源卡片只剩改过的那一个按钮）',
      !!(wiz2 && wiz2.ok && wiz2.data.steps.source.length === 1
        && wiz2.data.steps.source[0].label === '🎯 选内容源（改过）'),
      JSON.stringify(wiz2 && wiz2.data && wiz2.data.steps.source))
    await coll('custom_commands').deleteMany({ ...S2, name: '定时选内容源' })
    const addNoKb = await DISP('command/add', { name: '__wiz_no_kb__', reply: '', module: 'menu_group_tools' })
    ok('F18 无回复又无键盘仍然拦住（普通命令校验没被放松）',
      !!(addNoKb && !addNoKb.ok && /回复内容/.test(String(addNoKb.message))), JSON.stringify(addNoKb))
    await coll('custom_commands').deleteMany({ ...S2, name: '__wiz_no_kb__' })

    // F19~F21 菜单视图可达性：数据落库还不够，桌面菜单视图是按
    // parent === 父卡片「标签去 emoji」逐级建树的（Commands.page.tsx matchKeyOf）。
    // 父链断一环，整棵向导树在软件里就依然点不进去（本轮真实踩坑）。
    const labelKey = (s) => String(s || '').replace(/^[^\u4e00-\u9fa5A-Za-z0-9]+/, '').trim() || String(s || '')
    const parentCmd = byName(WIZ.ROOT_PARENT)
    ok('F19 父节点「' + WIZ.ROOT_PARENT + '」真实存在，且是定时任务的上级',
      !!(parentCmd && String(byName(WIZ.ROOT_NAME).parent) === WIZ.ROOT_PARENT))
    const subs = gmod.commands.filter((c) => String(c.parent || '') === WIZ.ROOT_PARENT)
    ok('F20 「' + WIZ.ROOT_PARENT + '」层与 QQ 对齐（' + subs.length + ' 张卡：向导 + 3 个既有入口）',
      subs.length === 4 && (WIZ.SUBTREE_SIBLINGS || []).every((n) => subs.some((c) => c.name === n)),
      subs.map((c) => c.name).join(','))
    const badStepKb = WIZ.STEPS.map((s) => ({ s, kids: gmod.commands.filter((c) => String(c.parent || '') === labelKey(s.label)) }))
      .filter((x) => x.kids.length === 0 || x.kids.some((k) => !k.name || !k.label))
    ok('F21 每个步骤卡片的子按钮都挂在「标签键」上（菜单视图能下钻，不是 0 子按钮）',
      badStepKb.length === 0, badStepKb.map((x) => x.s.name + ':' + x.kids.length).join(','))
  } finally {
    await coll('user_bots').deleteMany({ appId: TAG })
    await coll('user_bots').deleteMany({ botAppId: TAG })
    await coll('scheduled_tasks').deleteMany({ botAppId: TAG })
    await coll('task_drafts').deleteMany({ botAppId: TAG })
    await coll('custom_commands').deleteMany({ botAppId: TAG })
    await coll('bot_config').deleteMany({ botAppId: TAG })
    try { await cli.close() } catch (e) { /* ignore */ }
  }
  finish()
})().catch(e => { ok('E-异常', false, String((e && e.stack) || e)); finish() })

function finish() {
  console.log('\n[verify-qq-task-push] pass=' + pass + ' fail=' + fail)
  if (fails.length) { console.log('失败项：\n - ' + fails.join('\n - ')); process.exitCode = 1 }
}
