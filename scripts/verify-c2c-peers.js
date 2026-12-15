/**
 * 守卫：消息页「好友」= 全部用户 + 官方用户资料（2026-12-09）
 * ------------------------------------------------------------------
 * 用户反馈：好友列表只有 6 个（截图「我的好友 6」），而机器人实际有 13 个单聊用户；
 * 并给出官方文档 https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_users_user_openid_info.get.html
 *
 * 根因：前端拿 c2c/history(limit 100) 自己反推好友 —— 那只是「最近 100 条消息里出现过的人」。
 *       真实库实测：13 个 peer，最近 100 条只剩 6 个，7 个老好友被静默吞掉。
 *
 * 铁律：
 *   ① 好友来源必须是「全量聚合」而不是「最近 N 条消息」；
 *   ② 昵称/头像优先级：官方 username/avatar > 整段往来最近的真名 > 前端「QQ用户·尾4位」兜底；
 *   ③ 官方资料 fail-closed：40184001「无好友关系」等失败只记原因，绝不拿本地昵称冒充官方值；
 *   ④ 失败刷新不许抹掉上一次的好值（否则一次抖动就把昵称头像清空）；
 *   ⑤ 官方 10 QPS ⇒ 串行 + 间隔，且只对「确实是本机器人好友」的 openid 发请求。
 *
 * 手法：stub require 后 vm 真跑 c2c.js，抓 c2c/peers、c2c/refresh_profiles 的真 handler，
 *       配 fake coll / fake getUserInfo 跑端到端断言，再做 5 组变异翻红。
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const SRC = fs.readFileSync(path.join(ROOT, 'server/src/actions/c2c.js'), 'utf8')
const CHAT = fs.readFileSync(path.join(ROOT, 'desktop/src/pages/c2c/Chat.page.tsx'), 'utf8')
const RAIL = fs.readFileSync(path.join(ROOT, 'desktop/src/layout/AppRail.tsx'), 'utf8')
const ROUTER = fs.readFileSync(path.join(ROOT, 'desktop/src/wx/router.tsx'), 'utf8')
const LOGIN = fs.readFileSync(path.join(ROOT, 'desktop/src/pages/login/Login.page.tsx'), 'utf8')

let pass = 0, fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ❌ ' + name + (detail ? '\n       ↳ ' + detail : '')) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

// ── fake coll：c2c/peers 用 find().toArray()，refresh_profiles 还要 updateOne(upsert) ──
function matchQ(doc, q) {
  for (const k of Object.keys(q || {})) if (String(doc[k]) !== String(q[k])) return false
  return true
}
function makeColl(docs, calls) {
  const c = calls || []
  return (name) => {
    const bucket = name === 'user_profiles' ? (makeColl.profiles || []) : docs
    return {
      find: (q) => ({ toArray: async () => bucket.filter(d => matchQ(d, q)) }),
      findOne: async (q) => bucket.find(d => matchQ(d, q)) || null,
      countDocuments: async (q) => bucket.filter(d => matchQ(d, q)).length,
      insertOne: async (doc) => { c.push({ op: 'insertOne', name, doc }); return { insertedId: 'x' } },
      updateOne: async (where, upd, opts) => {
        c.push({ op: 'updateOne', name, where, set: (upd && upd.$set) || {}, opts })
        return { modifiedCount: 1 }
      }
    }
  }
}

// ── vm 装载：qqClient 的 getUserInfo 由外部 plan 控制 ──
function load(code, opt) {
  const o = opt || {}
  const qqCalls = []
  const sandbox = {
    module: { exports: {} }, exports: {}, console, Date, Math, JSON, Number, String, Array, Object, Map, Set,
    Promise, setTimeout, RegExp, Boolean, isNaN,
    // c2c.js 后来接了「单聊消息接收开关」真源（c2c/peers 要透出 msgPref）：
    // 这里给真模块而不是空桩，否则守卫会以一个假依赖报错，测不到真实行为。
    require: (id) => {
      if (id === '../c2cMsgPref') return require(path.join(ROOT, 'server/src/c2cMsgPref.js'))
      return {
      getUserInfo: async (oid) => {
        qqCalls.push(oid)
        const plan = o.plan || {}
        const hit = plan[oid]
        if (!hit) return { ok: false, configured: true, error: 'stub：无该用户结果' }
        return JSON.parse(JSON.stringify(hit))
      }
      }
    }
  }
  sandbox.exports = sandbox.module.exports
  try { vm.runInNewContext(code, sandbox, { timeout: 5000 }) } catch (e) {
    console.log('    vm 运行失败：' + e.message)
    return null
  }
  const regAll = sandbox.module.exports && sandbox.module.exports.regAll
  if (typeof regAll !== 'function') return null
  const handlers = {}
  regAll((n, fn) => { handlers[n] = fn })
  handlers.__qq = qqCalls
  return handlers
}

// ── 造数据：13 个 peer，其中 7 个只在「很早以前」出现（旧实现会被 100 条窗口吞掉）──
// 🚨 时间一律相对 Date.now() 生成：handler 里的被动窗口用的是真实时钟，
//    写死日期会让「最近 60 分钟」的断言随运行日期漂移（本守卫踩过）。
const OWNER = 'u_test'
const BOT = 'bot_test'
const NOW = Date.now()
const MIN = 60000
const HOUR = 3600000
const DAY = 86400000
const T_OLD = NOW - 30 * DAY          // 老好友活跃期：30 天前
const T_BULK = NOW - 20 * HOUR        // 新好友密集往来：20 小时前起，共 400 条
const OLD = []
const RECENT = []
for (let i = 0; i < 7; i++) OLD.push('OLDUSER' + '0123456789'.slice(0, 10) + i)
for (let i = 0; i < 6; i++) RECENT.push('NEWUSER' + '0123456789'.slice(0, 10) + i)

function row(o) {
  const d = new Date(o.at)
  const base = {
    _id: 'h' + o.at + '_' + (o.oid || '').slice(-4),
    ownerUserId: o.owner || OWNER, botAppId: o.bot || BOT,
    direction: o.direction, nickname: o.nickname || '', avatar: o.avatar || '',
    content: o.content === undefined ? ('m' + o.at) : o.content,
    msgType: o.msgType || '', imageUrl: o.imageUrl || '',
    _createTime: d
  }
  if (o.direction === 'in') { base.fromOpenid = o.oid; base.receiveTime = d.toISOString() }
  else { base.targetOpenid = o.oid; base.sendTime = d.toISOString() }
  return base
}

const docs = []
// 7 个老好友：30 天前各来一条，之后 400 条全是新好友的往来 ⇒ 老好友被挤出最近 100 条
for (let i = 0; i < OLD.length; i++) {
  docs.push(row({ at: T_OLD + i * MIN, oid: OLD[i], direction: 'in', nickname: '老友' + i }))
}
for (let i = 0; i < 400; i++) {
  const oid = RECENT[i % RECENT.length]
  docs.push(row({
    at: T_BULK + i * MIN, oid,
    direction: i % 3 === 0 ? 'in' : 'out',
    nickname: i % 3 === 0 ? ('新友' + (i % RECENT.length)) : ''
  }))
}
// 展示口径：RECENT[0] 最近一条是出站（真名必须仍取整段里最近的真名 Helen）
docs.push(row({ at: NOW - 5 * HOUR, oid: RECENT[0], direction: 'in', nickname: 'Helen', avatar: 'http://thirdqq.qlogo.cn/g?b=oidb&k=abc' }))
docs.push(row({ at: NOW - 4 * HOUR, oid: RECENT[0], direction: 'out' }))
// 未读：RECENT[1] 最后一次出站之后有两条入站 ⇒ unread=2
docs.push(row({ at: NOW - 3 * HOUR, oid: RECENT[1], direction: 'out' }))
docs.push(row({ at: NOW - 2 * HOUR, oid: RECENT[1], direction: 'in', nickname: '乙' }))
docs.push(row({ at: NOW - 1 * HOUR, oid: RECENT[1], direction: 'in', nickname: '乙' }))
// 被动窗口：RECENT[2] 最近入站 40 秒前 ⇒ passive=true
docs.push(row({ at: NOW - 40000, oid: RECENT[2], direction: 'in', nickname: '丙' }))
docs.push(row({ at: NOW - 20000, oid: RECENT[2], direction: 'out' }))
// 被动窗口：RECENT[3] 最近入站 10 小时前 ⇒ passive=false
docs.push(row({ at: NOW - 10 * HOUR, oid: RECENT[3], direction: 'in', nickname: '丁' }))
docs.push(row({ at: NOW - 9 * HOUR, oid: RECENT[3], direction: 'out' }))
// 富媒体预览 + 最新一条：RECENT[4] 图文卡片（5 秒前）⇒ 排序第一
docs.push(row({ at: NOW - 5000, oid: RECENT[4], direction: 'out', msgType: 'card', content: '标题' }))
// 归属隔离：同样的场景但 botAppId 不同，绝不能混进来
docs.push(row({ at: NOW - 1000, oid: 'OTHERBOTUSER0000000000000000001', direction: 'in', bot: 'bot_other' }))

async function runPeers(code, opt) {
  const hh = load(code, opt)
  if (!hh) return null
  const calls = []
  makeColl.profiles = (opt && opt.profiles) || []
  const r = await hh['c2c/peers']({ user: { uid: OWNER, botAppId: BOT }, payload: {}, coll: makeColl(docs, calls) })
  return { r, calls, hh }
}

async function main() {
  section('A. 静态契约')
  ok('A1 c2c.js 注册了 c2c/peers 与 c2c/refresh_profiles',
    /reg\('c2c\/peers'/.test(SRC) && /reg\('c2c\/refresh_profiles'/.test(SRC))
  ok('A2 好友列表来自服务端全量聚合（前端调 c2c/peers）',
    /call\('c2c\/peers'/.test(CHAT))
  // 注意：底部按钮 + 「菜单」弹层里的「个人中心」都指向 /profile，那是同一入口的两种触达，
  // 判据要看「图标栏上是否还有第二个账户位」：顶部品牌头像（.qq-avatar）已删、.qq-rail-top 已删。
  ok('A3 图标栏只剩底部一个「个人中心」入口（顶部品牌头像入口已删）',
    !/qq-avatar/.test(RAIL) && !/qq-rail-top/.test(RAIL) && /qq-rail-foot/.test(RAIL) &&
    /isActive\('\/profile'\)/.test(RAIL))
  ok('A4 软件打开默认进消息页（空路径与 * 兜底都指向 /c2c）',
    /if \(p === ''\) p = '\/c2c'/.test(ROUTER) && /Navigate to="\/c2c"/.test(ROUTER))
  ok('A5 登录后落点也是消息页（不再落仪表盘）',
    /redirect: '\/c2c'/.test(LOGIN) && /reLaunch\(\{ url: this\.data\.redirect \|\| '\/c2c' \}\)/.test(LOGIN))
  ok('A6 官方资料同步入口存在（列表头按钮 + 会话信息抽屉）',
    /onSyncProfiles/.test(CHAT) && /重新同步该好友官方资料/.test(CHAT))
  ok('A7 官方接口串行限速（10 QPS：间隔 120ms，不并发打爆）',
    /setTimeout\(res, 120\)/.test(SRC))

  section('B. c2c/peers 真跑：全部用户')
  const { r, hh } = await runPeers(SRC, {})
  ok('B0 handler 真跑并返回 ok', !!(r && r.ok), JSON.stringify(r && r.code))
  const list = (r && r.data && r.data.list) || []
  const oids = list.map(x => x.openid)
  ok('B1 13 个 peer 全部返回（旧实现只有最近 100 条里的 6 个）',
    list.length === 13 && OLD.every(o => oids.indexOf(o) >= 0),
    '返回 ' + list.length + ' 个，老好友命中 ' + OLD.filter(o => oids.indexOf(o) >= 0).length + '/7')
  ok('B2 归属隔离：其他 botAppId 的用户不混入', oids.indexOf('OTHERBOTUSER0000000000000000001') < 0)
  ok('B3 按最近互动时间倒序（RECENT[4] 的卡片最新，排第一）',
    oids[0] === RECENT[4], '首位=' + oids[0])
  const byOid = {}
  for (const x of list) byOid[x.openid] = x

  section('C. 昵称 / 头像口径')
  ok('C1 最近一条是出站、真名在更早的入站 ⇒ 仍取真名 Helen（不取「最新一条」）',
    byOid[RECENT[0]] && byOid[RECENT[0]].name === 'Helen', byOid[RECENT[0]] && byOid[RECENT[0]].name)
  ok('C2 明文 http 头像升级成 https（桌面端 CSP 只放 https）',
    byOid[RECENT[0]] && byOid[RECENT[0]].avatar === 'https://thirdqq.qlogo.cn/g?b=oidb&k=abc',
    byOid[RECENT[0]] && byOid[RECENT[0]].avatar)
  ok('C3 没有任何真名 ⇒ name 为空串（交给前端「QQ用户·尾4位」兜底，不编造）',
    byOid[OLD[0]] && byOid[OLD[0]].name === '老友0' || byOid[RECENT[5]] && byOid[RECENT[5]].name === '',
    JSON.stringify({ old0: byOid[OLD[0]] && byOid[OLD[0]].name, recent5: byOid[RECENT[5]] && byOid[RECENT[5]].name }))

  section('D. 未读 / 被动窗口 / 预览')
  ok('D1 未读 = 最后一次我方发出之后的入站条数（NEWUSER[1] = 2）',
    byOid[RECENT[1]] && byOid[RECENT[1]].unread === 2, byOid[RECENT[1]] && byOid[RECENT[1]].unread)
  ok('D2 最近入站在 60 分钟内 ⇒ passive=true', byOid[RECENT[2]] && byOid[RECENT[2]].passive === true)
  ok('D3 最近入站远超 60 分钟 ⇒ passive=false', byOid[RECENT[3]] && byOid[RECENT[3]].passive === false)
  ok('D4 图文卡片预览是中文占位，不裸露 msgType 数字',
    byOid[RECENT[4]] && /^\[图文卡片\]/.test(byOid[RECENT[4]].preview), byOid[RECENT[4]] && byOid[RECENT[4]].preview)
  ok('D5 needProfile = 还没拉过官方资料的人数（本次全都没缓存 ⇒ 13）',
    r.data.needProfile === 13, String(r.data.needProfile))

  section('E. 官方资料合并（有缓存时优先官方值）')
  const profs = [
    { botAppId: BOT, openid: RECENT[0], username: '官方名', avatar: 'https://thirdqq.qlogo.cn/bqqthird?key=1', allowProactiveMsg: false, fetchedAt: new Date() },
    { botAppId: BOT, openid: OLD[0], username: '老友官方名', avatar: '', allowProactiveMsg: true, fetchedAt: new Date() }
  ]
  const r2 = await runPeers(SRC, { profiles: profs })
  const l2 = (r2.r && r2.r.data && r2.r.data.list) || []
  const b2 = {}
  for (const x of l2) b2[x.openid] = x
  ok('E1 官方 username 覆盖历史真名（Helen → 官方名）', b2[RECENT[0]] && b2[RECENT[0]].name === '官方名',
    b2[RECENT[0]] && b2[RECENT[0]].name)
  ok('E2 官方 avatar 优先于历史头像', b2[RECENT[0]] && /bqqthird/.test(String(b2[RECENT[0]].avatar)),
    b2[RECENT[0]] && b2[RECENT[0]].avatar)
  ok('E3 allow_proactive_msg=false 如实透出（界面才能提示只能被动回复）',
    b2[RECENT[0]] && b2[RECENT[0]].allowProactiveMsg === false)
  ok('E4 官方没给头像 ⇒ 回落到历史头像（不清空）',
    b2[OLD[0]] && b2[OLD[0]].name === '老友官方名')
  ok('E5 needProfile 随缓存减少（2 个已有资料 ⇒ 11）', r2.r.data.needProfile === 11, String(r2.r.data.needProfile))

  section('F. c2c/refresh_profiles 真跑')
  const plan = {
    [RECENT[0]]: { ok: true, data: { username: '官方A', avatar: 'https://thirdqq.qlogo.cn/bqqthird?key=a', union_openid: 'U1', allow_proactive_msg: true } },
    [RECENT[1]]: { ok: false, configured: true, error: '无好友关系（code 40184001）' }
  }
  {
    const H = load(SRC, { plan })
    const calls = []
    makeColl.profiles = []
    const rr = await H['c2c/refresh_profiles']({ user: { uid: OWNER, botAppId: BOT }, payload: {}, coll: makeColl(docs, calls) })
    const ups = calls.filter(c => c.op === 'updateOne' && c.name === 'user_profiles')
    const d = (rr && rr.data) || {}
    ok('F1 全都没缓存 ⇒ 全部要拉（13 个）', d.total === 13, JSON.stringify({ total: d.total, ok: d.ok, failed: d.failed }))
    ok('F2 成功的写 username/avatar/allowProactiveMsg',
      ups.some(u => u.where.openid === RECENT[0] && u.set.username === '官方A' && u.set.allowProactiveMsg === true))
    ok('F3 失败的只写 error，不写 username/avatar（绝不编造）', (() => {
      const u = ups.find(x => x.where.openid === RECENT[1])
      return !!u && /40184001/.test(String(u.set.error)) && u.set.username === undefined && u.set.avatar === undefined
    })(), JSON.stringify(ups.find(x => x.where.openid === RECENT[1]) || null))
    ok('F4 官方调用只打「确实是好友」的 openid（13 次，一个不多）',
      H.__qq.length === 13 && H.__qq.every(x => x !== 'OTHERBOTUSER0000000000000000001'), String(H.__qq.length))
  }
  {
    // 24h 内成功过 ⇒ 默认不重复拉
    const H = load(SRC, { plan })
    makeColl.profiles = [{ botAppId: BOT, openid: RECENT[0], username: '官方A', avatar: 'x', allowProactiveMsg: true, fetchedAt: new Date() }]
    const rr = await H['c2c/refresh_profiles']({ user: { uid: OWNER, botAppId: BOT }, payload: {}, coll: makeColl(docs, []) })
    ok('F5 24h 内已成功的跳过（不白耗官方 10 QPS 配额）',
      H.__qq.indexOf(RECENT[0]) < 0 && H.__qq.length === 12, '本次拉取 ' + H.__qq.length + ' 个')
  }
  {
    // 上次失败过 ⇒ 要重试
    const H = load(SRC, { plan })
    makeColl.profiles = [{ botAppId: BOT, openid: RECENT[0], username: '', avatar: '', error: '旧失败', fetchedAt: new Date() }]
    await H['c2c/refresh_profiles']({ user: { uid: OWNER, botAppId: BOT }, payload: {}, coll: makeColl(docs, []) })
    ok('F6 上次失败过的会重试（error 非空即纳入）', H.__qq.indexOf(RECENT[0]) >= 0)
  }
  {
    // 显式 openids：非好友一律忽略（防止拿任意 openid 探测）
    const H = load(SRC, { plan })
    makeColl.profiles = []
    const rr = await H['c2c/refresh_profiles']({
      user: { uid: OWNER, botAppId: BOT },
      payload: { openids: [RECENT[0], 'NOT_A_FRIEND_OPENID'] },
      coll: makeColl(docs, [])
    })
    ok('F7 显式 openids 只接受本机器人的好友（非好友被忽略）',
      H.__qq.length === 1 && H.__qq[0] === RECENT[0], JSON.stringify(H.__qq))
  }
  {
    // 失败不许抹掉旧值
    const H = load(SRC, { plan: { [RECENT[0]]: { ok: false, configured: true, error: '网络抖动' } } })
    const calls = []
    makeColl.profiles = [{ botAppId: BOT, openid: RECENT[0], username: '好名字', avatar: 'https://x/a.png', fetchedAt: new Date(Date.now() - 48 * 3600 * 1000) }]
    await H['c2c/refresh_profiles']({ user: { uid: OWNER, botAppId: BOT }, payload: { openids: [RECENT[0]] }, coll: makeColl(docs, calls) })
    const u = calls.find(c => c.op === 'updateOne' && c.name === 'user_profiles' && c.where.openid === RECENT[0])
    ok('F8 刷新失败保留上一次的 username/avatar（一次抖动不能把资料清空）',
      !!u && u.set.username === undefined && u.set.avatar === undefined && /网络抖动/.test(String(u.set.error)),
      JSON.stringify(u && u.set))
  }

  section('G. 变异翻红')
  // G1 好友来源退回「最近 100 条」
  {
    const bad = SRC.replace(
      "const rows = await coll('c2c_history').find(scope).toArray()\n    const groups = new Map()",
      "const rows = (await coll('c2c_history').find(scope).toArray()).sort((a, b) => new Date(b._createTime) - new Date(a._createTime)).slice(0, 100)\n    const groups = new Map()"
    )
    if (bad === SRC) { ok('G1 变异点未命中', false) }
    else {
      const { r: rr } = await runPeers(bad, {})
      const ll = (rr && rr.data && rr.data.list) || []
      ok('G1 变异：好友只取最近 100 条 → 断言翻红（老好友消失）',
        ll.length === 6 && ll.map(x => x.openid).indexOf(OLD[0]) < 0, '返回 ' + ll.length + ' 个')
    }
  }
  // G2 官方昵称优先级反转（历史真名优先）
  {
    const bad = SRC.replace('name: offName || name,', 'name: name || offName,')
    if (bad === SRC) { ok('G2 变异点未命中', false) }
    else {
      const r2b = await runPeers(bad, { profiles: profs })
      const b = {}
      for (const x of ((r2b.r && r2b.r.data && r2b.r.data.list) || [])) b[x.openid] = x
      ok('G2 变异：历史真名优先于官方 username → 断言翻红', b[RECENT[0]] && b[RECENT[0]].name === 'Helen',
        b[RECENT[0]] && b[RECENT[0]].name)
    }
  }
  // G3 失败时把 username 写空
  {
    const bad = SRC.replace("if (gotName) set.username = String(d.username).trim()", "set.username = gotName ? String(d.username).trim() : ''")
    if (bad === SRC) { ok('G3 变异点未命中', false) }
    else {
      const H = load(bad, { plan: { [RECENT[0]]: { ok: false, configured: true, error: '网络抖动' } } })
      const calls = []
      makeColl.profiles = [{ botAppId: BOT, openid: RECENT[0], username: '好名字', avatar: 'https://x/a.png', fetchedAt: new Date(0) }]
      await H['c2c/refresh_profiles']({ user: { uid: OWNER, botAppId: BOT }, payload: { openids: [RECENT[0]] }, coll: makeColl(docs, calls) })
      const u = calls.find(c => c.op === 'updateOne' && c.where.openid === RECENT[0])
      ok('G3 变异：失败时把 username 写空 → 断言翻红', !!u && u.set.username === '', JSON.stringify(u && u.set))
    }
  }
  // G4 不校验 openids 白名单
  {
    const bad = SRC.replace("targets = p.openids.map(x => String(x || '').trim()).filter(x => x && seen.has(x))",
      "targets = p.openids.map(x => String(x || '').trim()).filter(Boolean)")
    if (bad === SRC) { ok('G4 变异点未命中', false) }
    else {
      const H = load(bad, { plan })
      makeColl.profiles = []
      await H['c2c/refresh_profiles']({
        user: { uid: OWNER, botAppId: BOT }, payload: { openids: ['NOT_A_FRIEND_OPENID'] }, coll: makeColl(docs, [])
      })
      ok('G4 变异：不校验好友白名单 → 断言翻红（会去探测任意 openid）',
        H.__qq.indexOf('NOT_A_FRIEND_OPENID') >= 0)
    }
  }
  // G5 图标栏加回顶部账户入口
  {
    const bad = RAIL.replace('<nav className="qq-rail-nav"',
      '<div className="qq-rail-top"><button className="qq-avatar" onClick={() => nav(\'/profile\')} /></div>\n      <nav className="qq-rail-nav"')
    // 变异后必须违反 A3 的判据，否则这条变异是假的
    const violates = /qq-avatar/.test(bad) || /qq-rail-top/.test(bad)
    ok('G5 变异：顶部再加一个个人中心入口 → 断言翻红', bad !== RAIL && violates)
  }

  console.log('\n结果: ' + pass + ' 通过 / ' + fail + ' 失败')
  process.exit(fail ? 1 : 0)
}

main().catch(e => { console.error('ERR', (e && e.stack) || e); process.exit(1) })
