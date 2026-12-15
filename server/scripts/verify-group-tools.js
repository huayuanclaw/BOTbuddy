// 群工具后端守卫：真 require 模块、真 dispatch、真查库断言。
// 运行：node server/scripts/verify-group-tools.js
//
// 用 MONGO_URI=mongodb://127.0.0.1:1 强制走内存回退；用 db.MemCollection
// 搭一套独立 store（不碰 db.js 的演示数据），保证 fail-closed 与隔离可测。
process.env.MONGO_URI = 'mongodb://127.0.0.1:1'

const fs = require('fs')
const path = require('path')
const db = require('../src/db')
const specs = require('../src/data/groupToolSpecs')
const groupTools = require('../src/actions/groupTools')

let pass = 0, failn = 0
function assert(name, cond, info) {
  if (cond) { pass++; return }
  failn++
  let tail = ''
  if (info !== undefined) {
    try { tail = ' → ' + JSON.stringify(info) } catch (e) { tail = ' → ' + String(info) }
  }
  console.log('  ✗ ' + name + tail)
}
function section(t) { console.log('\n── ' + t + ' ──') }

// 独立内存集合：同名 coll 复用同一 MemCollection 实例，保证跨调用持久化
const store = new Map()
function coll(name) {
  if (!store.has(name)) store.set(name, new db.MemCollection(name))
  return store.get(name)
}

const H = {}
groupTools.regAll(function (name, fn) { H[name] = fn })

const UA = { uid: 'ownerA', botAppId: 'botA' }   // 正常租户
const UB = { uid: 'ownerB', botAppId: 'botB' }   // 另一租户（换用户 + 换 bot）
const UC = { uid: 'ownerB', botAppId: 'botA' }   // 同 bot 不同 owner
const UD = { uid: 'ownerC', botAppId: 'botC' }   // 无违禁词规则的租户
const NOBOT = { uid: 'ownerA' }                  // 缺 botAppId
const NOUSER = {}                                // 缺 uid

async function call(action, payload, user) {
  const h = H[action]
  if (!h) throw new Error('未注册 action: ' + action)
  return await h({ payload: payload || {}, user: user || UA, coll: coll, db: function () { return {} } })
}
async function D(cmd, extra, user) {
  const p = Object.assign({ cmd: cmd, text: cmd, groupId: 'g', openid: 'u', nick: ' tester' }, extra || {})
  return call('grouptool/dispatch', p, user)
}
function Dd(r) { return r && r.data && r.data.data ? r.data.data : {} }
function seedPoints(groupId, userId, points, nick) {
  return coll('userPoints').insertOne({
    _id: 'pts_' + groupId + '_' + userId, groupId: groupId, userId: userId,
    nickname: nick || userId, points: points,
  })
}
function wfRule(id, word, matchType, action) {
  return coll('word_filters').insertOne({
    _id: id, id: id, ownerUserId: 'ownerA', botAppId: 'botA',
    word: word, matchType: matchType, action: action || 'recall',
    priority: 0, enabled: true, groupId: '',
  })
}

async function main() {
  // 内存回退前置
  try { await db.connect() } catch (e) { /* 已在 catch 内置 _memory */ }
  assert('MONGO_URI 强制内存回退', db.isMemory() === true, db.isMemory())
  assert('真实 MemCollection 可用', typeof db.MemCollection === 'function')
  assert('regAll 注册了 action', Object.keys(H).length >= 12, Object.keys(H).length)

  // ══ A. SPEC 前置断言 ══
  section('A. SPEC 规格与索引')
  const st = specs.stats()
  assert('stats().tools === 23', st.tools === 23, st.tools)
  assert('4 大分类', st.categories === 4, st.categories)
  assert('interact 分类 8 项', st.byCategory.interact === 8, st.byCategory)
  assert('manage 分类 8 项', st.byCategory.manage === 8)
  assert('data 分类 3 项', st.byCategory.data === 3)
  assert('scheduled 分类 4 项', st.byCategory.scheduled === 4)
  assert('命令数 > 0', st.commands > 0, st.commands)
  assert('all() 返回 23 项', specs.all().length === 23)
  const idsOk = specs.all().every(function (s) { return s.id && Array.isArray(s.cmd) && s.cmd.length && Array.isArray(s.configFields) && s.defaults && typeof s.defaults === 'object' })
  assert('每个 spec 结构完整（id/cmd/configFields/defaults）', idsOk)
  const catIds = specs.CATEGORIES.map(function (c) { return c.id }).join(',')
  assert('分类 id 正确', catIds === 'interact,manage,data,scheduled', catIds)
  const catNames = specs.CATEGORIES.map(function (c) { return c.name }).join(',')
  assert('分类名称正确', catNames === '互动娱乐,群务管理,数据标签,定时订阅', catNames)
  assert('byId(lottery) 命中', !!specs.byId('lottery'))
  assert('byCmd(抽卡) → lottery', specs.byCmd('抽卡') && specs.byCmd('抽卡').id === 'lottery')
  assert('byCmd(今日运势) → fortune', specs.byCmd('今日运势') && specs.byCmd('今日运势').id === 'fortune')
  assert('byCmd(签到榜) → dashboard', specs.byCmd('签到榜') && specs.byCmd('签到榜').id === 'dashboard')
  const cmds = specs.allCmds()
  const dup = cmds.filter(function (c, i) { return cmds.indexOf(c) !== i })
  assert('命令无重复（byCmd 可 unambiguous）', dup.length === 0, dup)
  assert('标注已有/新增实现', st.existing > 0 && st.added > 0, { existing: st.existing, added: st.added })

  // ══ B. fail-closed ══
  section('B. 缺 botAppId / 缺 uid 一律 fail-closed')
  let r
  r = await call('grouptool/catalog', {}, NOUSER); assert('catalog 无登录态被拒', r.ok === false, r.code)
  r = await call('grouptool/config_get', { toolId: 'fortune' }, NOBOT); assert('config_get 缺 botAppId 被拒', r.ok === false, r.code)
  r = await call('grouptool/config_set', { toolId: 'fortune', config: { rewardScale: 2 } }, NOBOT); assert('config_set 缺 botAppId 被拒', r.ok === false, r.code)
  r = await call('grouptool/dispatch', { cmd: '运势', text: '运势' }, NOBOT); assert('dispatch 缺 botAppId 被拒', r.ok === false, r.code)
  r = await call('grouptool/state', {}, NOBOT); assert('state 缺 botAppId 被拒', r.ok === false, r.code)
  r = await call('grouptool/wordfilter_check', { text: 'x' }, NOBOT); assert('wordfilter_check 缺 botAppId 被拒', r.ok === false, r.code)
  r = await call('grouptool/catalog', {}, { botAppId: 'botA' }); assert('有 botAppId 但缺 uid 仍被拒', r.ok === false, r.code)
  r = await call('grouptool/catalog', {}, UA)
  assert('catalog 正常返回 4 分类 23 项', r.ok === true && r.data.categories.length === 4 &&
    r.data.categories.reduce(function (n, c) { return n + c.items.length }, 0) === 23)
  const statuses = r.data.categories.reduce(function (a, c) { return a.concat(c.items.map(function (i) { return i.status })) }, [])
  assert('catalog status 只取 已配置/未配置/已有实现', statuses.every(function (s) { return ['已配置', '未配置', '已有实现'].indexOf(s) >= 0 }), statuses)
  assert('catalog available 如实标注', r.data.categories.some(function (c) { return c.items.some(function (i) { return i.available === false }) }))

  // ══ C. config_get / config_set（校验、clamp、隔离）══
  section('C. 配置读写 / clamp / 隔离')
  r = await call('grouptool/config_set', { toolId: 'fortune', config: { rewardScale: 3 } })
  assert('config_set 合法值往返', r.ok === true && r.data.config.rewardScale === 3, r.data && r.data.config && r.data.config.rewardScale)
  r = await call('grouptool/config_get', { toolId: 'fortune' })
  assert('config_get 读回一致', r.ok === true && r.data.config.rewardScale === 3)
  r = await call('grouptool/config_get', { toolId: 'fortune' }, UB)
  assert('换用户 + 换 bot 读不到（隔离）', r.data.config.rewardScale === 1, r.data.config.rewardScale)
  r = await call('grouptool/config_get', { toolId: 'fortune' }, UC)
  assert('同 bot 不同 owner 读不到（隔离）', r.data.config.rewardScale === 1, r.data.config.rewardScale)
  r = await call('grouptool/config_set', { toolId: 'fortune', config: { rewardScale: 99 } })
  assert('越界值 99 被 clamp 到 5', r.ok === true && r.data.config.rewardScale === 5 && r.data.clamped.length > 0, r.data && r.data.config && r.data.config.rewardScale)
  r = await call('grouptool/config_get', { toolId: 'fortune' })
  assert('读路径同样夹紧，不落 99', r.data.config.rewardScale === 5, r.data.config.rewardScale)
  r = await call('grouptool/config_set', { toolId: 'fortune', config: { rewardScale: 'abc' } })
  assert('非法值 abc 被拒绝（不静默吞掉）', r.ok === false, r.message)
  r = await call('grouptool/config_set', { toolId: 'lottery', config: { dailyLimit: 7 } })
  assert('enum 非法值 7 被拒绝', r.ok === false, r.message)
  r = await call('grouptool/config_set', { toolId: 'lottery', config: { dailyLimit: 5 } })
  assert('enum 合法值 5 生效', r.ok === true && r.data.config.dailyLimit === 5)
  r = await call('grouptool/config_get', { toolId: '不存在' })
  assert('未知 toolId 返回 404/失败', r.ok === false)
  r = await call('grouptool/config_set', { toolId: 'lottery', config: { pool: [{ rarity: 'N', score: 1, weight: 0 }] } })
  assert('卡池权重和 = 0 被拒绝', r.ok === false, r.message)
  r = await call('grouptool/config_set', { toolId: 'antispam', config: { rateLimit: { maxMessages: 9 } } })
  assert('嵌套 dotted 配置写入生效', r.ok === true && r.data.config.rateLimit.maxMessages === 9, r.data && r.data.config && r.data.config.rateLimit)
  r = await call('wordfilter/config_set', { defaultAction: 'mute' })
  assert('别名 wordfilter/config_set 转发生效', r.ok === true && r.data.config.defaultAction === 'mute', r.data && r.data.config && r.data.config.defaultAction)
  r = await call('wordfilter/config_get', {})
  assert('别名 wordfilter/config_get 转发一致', r.ok === true && r.data.config.defaultAction === 'mute')

  // ══ D. dispatch 真实交互处理器 ══
  section('D. dispatch 真实交互')
  // 运势：同日幂等 / 隔天刷新 / 维度
  const f1 = await D('运势', { groupId: 'gFort', openid: 'fu1', nick: '小运', date: '2026-11-04' })
  const f2 = await D('运势', { groupId: 'gFort', openid: 'fu1', nick: '小运', date: '2026-11-04' })
  assert('运势一人一天一次（同日幂等 content 相同）', f1.data.handled === true && f1.data.content === f2.data.content)
  assert('运势幂等命中缓存', Dd(f2).cached === true, Dd(f2).cached)
  assert('运势输出 5 个维度', Dd(f1).dimensions && Object.keys(Dd(f1).dimensions).length === 5, Dd(f1).dimensions)
  const f3 = await D('运势', { groupId: 'gFort', openid: 'fu1', nick: '小运', date: '2026-11-05' })
  assert('运势隔天刷新（确定性 seed 变化）', Dd(f3).seed !== Dd(f1).seed, { a: Dd(f1).seed, b: Dd(f3).seed })
  assert('运势奖励真写入签到同源积分', typeof Dd(f1).points === 'number' && Dd(f1).points >= Dd(f1).reward)

  // 抽卡：权重和 / 扣积分 / dailyLimit
  const zeroCfg = { ownerUserId: 'ownerA', botAppId: 'botA', toolId: 'lottery' }
  const cfgDoc = await coll('group_tool_configs').findOne(zeroCfg)
  assert('抽卡配置文档已落库', !!cfgDoc)
  await coll('group_tool_configs').updateOne(zeroCfg, { $set: { config: Object.assign({}, cfgDoc.config, { pool: [{ rarity: 'N', score: 1, weight: 0 }] }) } })
  const z = await D('抽卡', { groupId: 'gLot', openid: 'lot1', nick: '抽卡君', date: '2026-11-04' })
  assert('dispatch 对权重和 0 如实拒绝（handled:false + note）', z.data.handled === false && !!z.data.note, z.data.note)
  await call('grouptool/config_set', { toolId: 'lottery', config: { pool: [{ rarity: 'N', score: -5, weight: 100 }], costPoints: 10, dailyLimit: 3, pityEnabled: false } })
  await seedPoints('gLot', 'lot1', 1000, '抽卡君')
  const l1 = await D('抽卡', { groupId: 'gLot', openid: 'lot1', nick: '抽卡君', date: '2026-11-04' })
  assert('抽卡权重和 > 0 才执行', l1.data.handled === true && Dd(l1).totalWeight === 100, Dd(l1).totalWeight)
  assert('抽卡按权重真随机（本例必出 N）', Dd(l1).results && Dd(l1).results[0].rarity === 'N')
  assert('抽卡真扣积分（balance 按公式）', Dd(l1).balance === 985, Dd(l1).balance)
  const ptsDoc = await coll('userPoints').findOne({ _id: 'pts_gLot_lot1' })
  assert('抽卡改动真落 userPoints 库', ptsDoc && ptsDoc.points === 985, ptsDoc && ptsDoc.points)
  await D('抽卡', { groupId: 'gLot', openid: 'lot1', nick: '抽卡君', date: '2026-11-04' })
  await D('抽卡', { groupId: 'gLot', openid: 'lot1', nick: '抽卡君', date: '2026-11-04' })
  const l4 = await D('抽卡', { groupId: 'gLot', openid: 'lot1', nick: '抽卡君', date: '2026-11-04' })
  assert('抽卡 dailyLimit=3 生效（第 4 次被拦）', Dd(l4).limited === true, Dd(l4))

  // 真心话：加题 / 题库 / 抽题可抽到
  const aq = await D('真心话加题', { text: '真心话加题 你最想去哪里旅行', groupId: 'gTd', openid: 'td1', nick: '出题人' })
  assert('真心话加题真落库', aq.data.handled === true && Dd(aq).text === '你最想去哪里旅行', Dd(aq).text)
  assert('加题文本不含命令前缀', Dd(aq).text.indexOf('加题') < 0, Dd(aq).text)
  const qs = await D('题库', { groupId: 'gTd', openid: 'td1' })
  assert('题库列出新增题目', qs.data.handled === true && Dd(qs).list.some(function (x) { return x.text === '你最想去哪里旅行' }))
  const draw = await D('真心话', { groupId: 'gTd', openid: 'td1', nick: '抽题人' })
  assert('抽题池包含新增题（可抽到）', Dd(draw).pool && Dd(draw).pool.indexOf('你最想去哪里旅行') >= 0, Dd(draw).poolSize)
  const hist = await D('历史', { groupId: 'gTd', openid: 'td1' })
  assert('抽题历史真留痕', hist.data.handled === true && Dd(hist).total >= 1)

  // 点歌：队列增删查有序
  await D('点歌', { text: '点歌 晴天', groupId: 'gSong', openid: 's1', nick: '点歌人' })
  await D('点歌', { text: '点歌 稻香', groupId: 'gSong', openid: 's2', nick: '点歌人' })
  await D('点歌', { text: '点歌 海阔天空', groupId: 'gSong', openid: 's3', nick: '点歌人' })
  const q1 = await D('队列', { groupId: 'gSong', openid: 's1' })
  assert('点歌队列增删查顺序正确', Dd(q1).titles.join('|') === '晴天|稻香|海阔天空', Dd(q1).titles)
  const nx = await D('切歌', { groupId: 'gSong', openid: 's1' })
  assert('切歌移除首首', Dd(nx).played && Dd(nx).played.title === '晴天' && Dd(nx).remaining === 2, Dd(nx))
  const q2 = await D('队列', { groupId: 'gSong', openid: 's1' })
  assert('切歌后剩余顺序正确', Dd(q2).titles.join('|') === '稻香|海阔天空', Dd(q2).titles)
  const cl = await D('清空队列', { groupId: 'gSong', openid: 's1' })
  assert('清空队列真生效', cl.data.handled === true && Dd(cl).cleared === 3, Dd(cl).cleared)

  // 积分 / 榜单：真统计降序
  await seedPoints('gRank', 'u1', 50, '甲')
  await seedPoints('gRank', 'u2', 200, '乙')
  await seedPoints('gRank', 'u3', 100, '丙')
  const rk = await D('积分榜', { groupId: 'gRank', openid: 'u1' })
  assert('榜单按真实积分降序', Dd(rk).top.map(function (x) { return x.points }).join(',') === '200,100,50', Dd(rk).top)
  const rk2 = await D('积分', { groupId: 'gRank', rankType: 'points' })
  assert('榜单只读查询（积分口径）一致', rk2.data.handled === true && Dd(rk2).field === 'points')

  // 活跃度：读 group_messages 真统计 1/7/30 天
  const now = Date.now()
  await coll('group_messages').insertOne({ _id: 'gm1', groupId: 'gAct', userId: 'u1', ts: now - 1000 })
  await coll('group_messages').insertOne({ _id: 'gm2', groupId: 'gAct', userId: 'u1', ts: now - 3 * 86400000 })
  await coll('group_messages').insertOne({ _id: 'gm3', groupId: 'gAct', userId: 'u2', ts: now - 20 * 86400000 })
  const ac = await D('活跃度', { groupId: 'gAct', openid: 'u1', now: now })
  assert('活跃度 1/7/30 天真统计', Dd(ac).windows && Dd(ac).windows.map(function (w) { return w.count }).join(',') === '1,2,3', Dd(ac).windows && Dd(ac).windows.map(function (w) { return w.count }))

  // 防刷屏：未超频不命中 / 超频命中并处罚级别
  await call('grouptool/config_set', { toolId: 'antispam', config: { rateLimit: { timeWindow: 10, maxMessages: 5 } } })
  const sp1 = await D('防刷屏', { text: 'msg1', groupId: 'gSpam', openid: 'spam1', now: now })
  assert('防刷屏未超频不误报', Dd(sp1).matched === false, Dd(sp1).matched)
  let spN
  for (let i = 2; i <= 6; i++) spN = await D('防刷屏', { text: 'msg' + i, groupId: 'gSpam', openid: 'spam1', now: now + i })
  assert('防刷屏超频命中', Dd(spN).matched === true, Dd(spN).matched)
  assert('防刷屏返回处罚级别', Dd(spN).penalty && Dd(spN).penalty.level >= 1, Dd(spN).penalty)
  const asp = await call('antispam/stats', { groupId: 'gSpam' })
  assert('防刷屏统计采样数真实', asp.ok === true && Dd(asp).total >= 6, Dd(asp).total)

  // 入群欢迎：{nick} 替换 + 落库
  await call('grouptool/config_set', { toolId: 'welcome', config: { welcomeText: '欢迎 {nick} 加入大家庭！' } })
  const wc = await D('入群欢迎', { groupId: 'gWel', openid: 'w1', nick: '小明' })
  assert('欢迎语 {nick} 占位替换', wc.data.handled === true && wc.data.content.indexOf('小明') >= 0 && wc.data.content.indexOf('{nick}') < 0, wc.data.content)
  const wlogs = await call('welcome/logs', {})
  assert('欢迎流水真落库', wlogs.ok === true && wlogs.data.list.some(function (x) { return x.nick === '小明' }))

  // 广播台：群列表 + 开关 + 发送记录
  const bl = await D('广播', { groupId: 'gBc', openid: 'b1' })
  assert('广播台群列表自动纳入', bl.data.handled === true && Dd(bl).groups.some(function (g) { return g.groupId === 'gBc' && g.enabled === true }), Dd(bl).groups)
  const bs = await call('broadcast/send', { content: '测试群发', groupId: 'gBc', openid: 'b1' })
  assert('广播台发送记录真落库', bs.data.handled === true && Dd(bs).groupCount === 1, Dd(bs).groupCount)
  const bh = await call('broadcast/getHistory', {})
  assert('广播台历史可查', bh.data.handled === true && Dd(bh).list.length >= 1)
  const bt = await D('广播', { groupId: 'gBc', openid: 'b1', action: 'toggle' })
  assert('广播台开关真生效', Dd(bt).groups.some(function (g) { return g.groupId === 'gBc' && g.enabled === false }), Dd(bt).groups)
  const bs2 = await call('broadcast/send', { content: '关闭后群发', groupId: 'gBc', openid: 'b1' })
  assert('关闭后不再推送到该群', Dd(bs2).groupCount === 0, Dd(bs2).groupCount)

  // 宠物 / 摇一摇 / 变声 / 沉默 / 祈福：状态与流水
  const p1 = await D('投喂', { groupId: 'gState', openid: 'p1' })
  const p2 = await D('投喂', { groupId: 'gState', openid: 'p1' })
  assert('宠物投喂状态真递增', Dd(p2).hunger > Dd(p1).hunger, { a: Dd(p1).hunger, b: Dd(p2).hunger })
  const sh1 = await D('摇一摇', { groupId: 'gState', openid: 'p1' })
  const sh2 = await D('摇一摇', { groupId: 'gState', openid: 'p1' })
  assert('摇一摇流水真递增', Dd(sh2).total === Dd(sh1).total + 1)
  const vc = await D('变声', { groupId: 'gState', openid: 'p1' })
  assert('变声状态真落库', vc.data.handled === true && Dd(vc).total >= 1)
  const si = await D('沉默', { groupId: 'gState', openid: 'p1' })
  assert('沉默状态真落库', si.data.handled === true && Dd(si).active === true)
  const pr = await D('祈福', { groupId: 'gState', openid: 'p1' })
  assert('祈福状态真落库', pr.data.handled === true && Dd(pr).total >= 1 && Dd(pr).streak >= 1)

  // 未实现 / 已有实现 / 未识别 → 如实 handled:false
  const uc = await D('卧底', { groupId: 'g', openid: 'u' })
  assert('dispatch 对未实现工具如实 handled:false + note', uc.data.handled === false && !!uc.data.note, uc.data.note)
  const ck = await D('群签到', { groupId: 'g', openid: 'u' })
  assert('dispatch 对已有实现工具如实指向对应 action', ck.data.handled === false && /checkin/.test(ck.data.note), ck.data.note)
  const un = await call('grouptool/dispatch', { cmd: 'no_such_cmd_zzz', text: 'no_such_cmd_zzz' })
  assert('dispatch 未识别指令返回 handled:false', un.data.handled === false)

  // ══ E. wordfilter_check 三种匹配 + 不误报 + 不支持标注 ══
  section('E. 违禁词命中判定')
  await wfRule('f1', '赌博', 'exact', 'recall')
  await wfRule('f2', '广告', 'fuzzy', 'mute')
  await wfRule('f3', '^http', 'regex', 'warn')
  await wfRule('f4', 'xx', 'pinyin', 'warn')
  await wfRule('f5', 'yy', 'combo', 'block')
  let w
  w = await call('grouptool/wordfilter_check', { text: '赌博', groupId: 'gWf', openid: 'u1' })
  assert('exact 真命中', w.data.matched === true && w.data.action === 'recall', w.data)
  w = await call('grouptool/wordfilter_check', { text: '这是一条广告哦', groupId: 'gWf', openid: 'u1' })
  assert('fuzzy 真命中', w.data.matched === true && w.data.action === 'mute', w.data.action)
  w = await call('grouptool/wordfilter_check', { text: 'http://x.com', groupId: 'gWf', openid: 'u1' })
  assert('regex 真命中', w.data.matched === true && w.data.action === 'warn', w.data.action)
  w = await call('grouptool/wordfilter_check', { text: 'zzzz 无匹配内容', groupId: 'gWf', openid: 'u1' })
  assert('无命中不误报 matched:false', w.data.matched === false, w.data.matched)
  assert('pinyin/combo 如实标不支持', w.data.unsupported.indexOf('pinyin') >= 0 && w.data.unsupported.indexOf('combo') >= 0, w.data.unsupported)
  w = await call('grouptool/wordfilter_check', { text: '赌博', groupId: 'gWf', openid: 'u1' }, UD)
  assert('无规则租户不误报（按 owner/bot 隔离）', w.data.matched === false && w.data.ruleCount === 0, w.data.ruleCount)

  // ══ F. logs / state / clear ══
  section('F. 流水 / 状态 / 清空')
  const lg = await call('grouptool/logs', {})
  assert('交互流水真留痕', lg.ok === true && lg.data.total > 0, lg.data.total)
  const stt = await call('grouptool/state', {})
  assert('state 返回 23 个工具状态', stt.ok === true && stt.data.list.length === 23)
  assert('state 今日命中数真查库', stt.data.totalToday > 0, stt.data.totalToday)
  const nc = await call('grouptool/logs_clear', {})
  assert('logs_clear 无 confirm 被拒', nc.ok === false)
  const clr = await call('grouptool/logs_clear', { confirm: true })
  assert('logs_clear 真清空', clr.ok === true && clr.data.cleared > 0, clr.data.cleared)
  const lg2 = await call('grouptool/logs', {})
  assert('清空后流水为空', lg2.data.total === 0, lg2.data.total)

  // ══ G. 别名转发 ══
  section('G. 小程序同名别名')
  const REQUIRED = [
    'lottery/pool_get', 'lottery/pool_set', 'lottery/templates', 'lottery/history', 'lottery/stats',
    'fortune3/get', 'fortune3/getToday', 'fortune3/getConfig', 'fortune3/updateConfig',
    'truthDare/getQuestion', 'truthDare/addQuestion', 'truthDare/getQuestions', 'truthDare/getHistory',
    'song/search', 'song/add', 'song/list', 'song/next', 'song/clear',
    'antispam/getConfig', 'antispam/updateConfig', 'antispam/stats',
    'welcome/getConfig', 'welcome/updateConfig', 'welcome/logs',
    'activity/stats', 'activity/poke', 'broadcast/send', 'broadcast/getHistory',
    'dashboard/stats', 'dashboard/realtime', 'dashboard/compare',
    'pet/status', 'pet/feed', 'shake/cast', 'voice/transform',
    'wordfilter/config_get', 'wordfilter/config_set', 'wordfilter/export', 'wordfilter/priority',
  ]
  const missing = REQUIRED.filter(function (a) { return typeof H[a] !== 'function' })
  assert('全部小程序别名已注册（' + REQUIRED.length + ' 个）', missing.length === 0, missing)
  r = await call('fortune3/updateConfig', { rewardScale: 4 })
  assert('fortune3/updateConfig 转发生效', r.ok === true && r.data.config.rewardScale === 4)
  r = await call('fortune3/getConfig', {})
  assert('fortune3/getConfig 转发一致', r.ok === true && r.data.config.rewardScale === 4)
  r = await call('lottery/templates', {})
  assert('lottery/templates 返回 4 套模板', r.ok === true && r.data.list.length === 4)
  r = await call('lottery/pool_get', {})
  assert('lottery/pool_get 转发返回 pool', r.ok === true && Array.isArray(r.data.pool))
  r = await call('song/add', { song: '孤勇者', groupId: 'gAlias', openid: 'a1', nick: '别名' })
  assert('song/add 转发真入队', r.data.handled === true)
  r = await call('song/list', { groupId: 'gAlias' })
  assert('song/next 前队列含新增歌曲', r.data.data && r.data.data.titles.indexOf('孤勇者') >= 0)
  r = await call('song/next', { groupId: 'gAlias' })
  assert('song/next 转发切歌', r.data.handled === true)
  r = await call('song/clear', { groupId: 'gAlias' })
  assert('song/clear 转发清空', r.data.handled === true)
  r = await call('wordfilter/export', {})
  assert('wordfilter/export 转发导出规则', r.data.handled === true && Dd(r).total >= 5, Dd(r).total)
  r = await call('wordfilter/priority', { id: 'f1', priority: 7 })
  assert('wordfilter/priority 真改优先级', r.data.handled === true && Dd(r).priority === 7, Dd(r))
  const pf = await coll('word_filters').findOne({ _id: 'f1' })
  assert('优先级真落库', pf && pf.priority === 7, pf && pf.priority)
  const aliasCmds = [
    ['dashboard/stats', {}], ['dashboard/realtime', { groupId: 'gDash' }], ['dashboard/compare', { groupId: 'gDash' }],
    ['pet/status', { groupId: 'gAlias' }], ['pet/feed', { groupId: 'gAlias' }],
    ['shake/cast', { groupId: 'gAlias' }], ['voice/transform', { groupId: 'gAlias' }],
    ['activity/stats', { groupId: 'gAlias' }], ['activity/poke', { groupId: 'gAlias' }],
    ['welcome/getConfig', {}], ['antispam/getConfig', {}],
    ['truthDare/getQuestion', { groupId: 'gAlias' }],
    ['truthDare/getQuestions', { groupId: 'gAlias' }],
    ['truthDare/getHistory', { groupId: 'gAlias' }],
    ['broadcast/getHistory', {}], ['fortune3/get', { groupId: 'gAlias', openid: 'a1' }],
    ['fortune3/getToday', { groupId: 'gAlias', openid: 'a1' }],
    ['lottery/history', { groupId: 'gAlias', openid: 'a1' }],
    ['lottery/stats', { groupId: 'gAlias' }],
  ]
  let aliasBad = []
  for (const pair of aliasCmds) {
    const rr = await call(pair[0], pair[1])
    // 交互别名返回 handled:true；配置类别名（getConfig）返回 config 对象，二者都算真响应
    const real = rr.ok && (rr.data.handled === true || (rr.data.config && typeof rr.data.config === 'object'))
    if (!real) aliasBad.push(pair[0])
  }
  assert('其余别名全部真响应（' + aliasCmds.length + ' 个）', aliasBad.length === 0, aliasBad)

  // ══ H. 合规红线 ══
  section('H. 合规红线（黑名单）')
  const srcActions = fs.readFileSync(path.join(__dirname, '../src/actions/groupTools.js'), 'utf8')
  const srcSpecs = fs.readFileSync(path.join(__dirname, '../src/data/groupToolSpecs.js'), 'utf8')
  // 守卫自身持有黑名单词是允许的；被检的是模块与 SPEC 源码
  const BLACK = ['竞猜', '下注', '赔率', '红包', '打赏', '转账', '悬赏', '匿名悄悄话', '今日话题', '群友互助']
  for (const w of BLACK) {
    assert('合规: 「' + w + '」不在 groupTools.js', srcActions.indexOf(w) < 0)
    assert('合规: 「' + w + '」不在 groupToolSpecs.js', srcSpecs.indexOf(w) < 0)
  }
  assert('无被下架玩法 action 名', !/reg\(['"](bet2|anonymous|topic2|help|community|tip)\//.test(srcActions))
  assert('SPEC 无被下架玩法 id', !specs.all().some(function (s) { return /bet2|anonymous|topic2|help|community/i.test(s.id) }))
  r = await call('grouptool/catalog', {}, UA)
  const allTiles = r.data.categories.reduce(function (a, c) { return a.concat(c.items.map(function (i) { return i.id + ':' + i.name })) }, [])
  assert('catalog 无被下架玩法磁贴', !/bet2|anonymous|topic2|help|community|竞猜|下注|赔率|红包|打赏|转账|悬赏|匿名|今日话题|群友互助/.test(allTiles.join('|')))
}

main().then(function () {
  console.log('\n=== ' + pass + ' 通过 / ' + failn + ' 失败 ===')
  process.exit(failn ? 1 : 0)
}).catch(function (e) {
  failn++
  console.error('守卫异常：' + (e && e.stack ? e.stack : e))
  console.log('\n=== ' + pass + ' 通过 / ' + failn + ' 失败 ===')
  process.exit(1)
})
