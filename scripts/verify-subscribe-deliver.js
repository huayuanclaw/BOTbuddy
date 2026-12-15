// 守卫：订阅中心「推送失败」根因回归（2026-11-07）
//
// 复现的真实故障：
//   ① scheduler → scanFeeds/scanDigests 脱离 /api 请求，qqClient 的 AsyncLocalStorage 为空
//      ⇒ 回退 .env（本机为空）⇒ isMock() 恒 true ⇒ 库里有 AppSecret 也全部记成
//      「QQ 未配置凭据（MOCK 模式）」，pushCount 恒 0、pushFailCount 一路涨到 50。
//   ② friendlyErr 用 /未配置|文章源/ 一刀切，把上面的 QQ 凭据错误翻成
//      「未配置公众号文章源，请到「文章源设置」配置」⇒ B站订阅被指错方向。
//
// 守卫口径（铁律）：假库 + 假 QQ 客户端 + 假抓取源，**require 真实 subscribe.js 真跑**
// scanFeeds/deliver；不用整页计数、不用正则判功能；async 全部 await；每条断言都可复现。
const path = require('path')
const fs = require('fs')

const SRC = path.join(__dirname, '..', 'server', 'src')
const FEEDS_P = path.join(SRC, 'feeds.js')
const QQ_P = path.join(SRC, 'qqClient.js')
const SUB_P = path.join(SRC, 'actions', 'subscribe.js')

let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (extra ? '  → ' + String(extra).slice(0, 200) : '')) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

/* ── 极简假库：只实现 handlers 用到的 find/findOne/updateOne/insertOne ── */
function match(doc, q) {
  for (const k in (q || {})) {
    const c = q[k]
    const v = doc[k]
    if (c && typeof c === 'object' && !Array.isArray(c)) {
      for (const op in c) {
        if (op === '$ne') { if (v === c[op]) return false }
        else if (op === '$in') { if ((c[op] || []).indexOf(v) < 0) return false }
        else if (op === '$gte') { if (!(v >= c[op])) return false }
        else return false
      }
    } else if (v !== c) return false
  }
  return true
}
class FakeColl {
  constructor(name, docs) {
    this.name = name
    this.docs = (docs || []).map(function (d) { return Object.assign({}, d) })
  }
  find(q) {
    const rows = this.docs.filter(function (d) { return match(d, q) })
    return { toArray: async function () { return rows.map(function (d) { return Object.assign({}, d) }) } }
  }
  async findOne(q) { const rows = await this.find(q).toArray(); return rows[0] || null }
  async updateOne(q, upd) {
    const doc = this.docs.filter(function (d) { return match(d, q) })[0]
    if (!doc) return { matched: 0 }
    if (upd && upd.$set) Object.assign(doc, upd.$set)
    if (upd && upd.$inc) for (const k in upd.$inc) doc[k] = (Number(doc[k]) || 0) + upd.$inc[k]
    return { matched: 1 }
  }
  async insertOne(d) { this.docs.push(Object.assign({}, d)); return { inserted: 1 } }
}
function makeDb(subs, bots) {
  const map = {
    subscribe_sources: new FakeColl('subscribe_sources', subs),
    user_bots: new FakeColl('user_bots', bots),
    bot_config: new FakeColl('bot_config', []),
    scheduler_runs: new FakeColl('scheduler_runs', []),
  }
  return function coll(name) { return map[name] || (map[name] = new FakeColl(name, [])) }
}

/* ── 假 QQ 客户端：模拟「定时侧没有 /api 凭据上下文」── */
const state = { binds: [], sends: [], result: null, cur: { appId: '', secret: '', source: 'none' } }
const fakeQq = {
  withBotCredential(cred, fn) { state.binds.push(Object.assign({}, cred)); return fn() },
  currentCred() { return Object.assign({}, state.cur) },
  async sendGroupMessage(id, content) {
    state.sends.push({ id: id, content: content, cred: state.binds[state.binds.length - 1] || null })
    return state.result || { ok: true, configured: true, data: { message_id: 'msg_real' } }
  },
  async sendChannelMessage(id, content) { return this.sendGroupMessage(id, content) },
}

/* ── 假抓取源：固定返回一条新投稿，不碰外网 ── */
const fakeFeeds = {
  isHttpUrl: function (s) { return /^https?:\/\//i.test(String(s || '')) },
  stripTags: function (s) { return String(s || '') },
  absUrl: function (s) { return String(s || '') },
  httpsify: function (s) { return String(s || '') },
  httpGet: async function () { return { status: 200, body: '{}' } },
  biliUserInfo: async function () { return { name: 'UP主' } },
  biliFeedItems: async function () {
    return {
      items: [{ id: 'BV_NEW', title: '新投稿', url: 'https://www.bilibili.com/video/BV_NEW', ts: Date.now(), kind: '视频' }],
      diag: [], source: 'bilibili',
    }
  },
  weiboFeedItems: async function () { return { items: [], diag: [], source: '', reason: '微博需聚合源' } },
  wechatMpFeedItems: async function () { return { items: [], diag: [], source: '', reason: '未配置公众号文章服务' } },
  rssFeedItems: async function () { return { items: [], diag: [], source: '', reason: '无条目' } },
}

function injectModule(p, exportsObj) {
  require.cache[p] = { id: p, filename: p, loaded: true, exports: exportsObj, children: [], paths: [] }
}
injectModule(FEEDS_P, fakeFeeds)
injectModule(QQ_P, fakeQq)
const sub = require(SUB_P)

function resetState() {
  state.binds = []
  state.sends = []
  state.result = null
  state.cur = { appId: '', secret: '', source: 'none' }
}
const NOW = Date.now()
function mkRec(patch) {
  return Object.assign({
    _id: 'sub_a', botAppId: 'app_real', type: 'bilibili', uid: '123', name: '测试UP',
    pushTargetType: 'group', pushTargetId: 'GRP_A', pushTargetLabel: '测试群',
    enabled: true, digest: false, checkIntervalMin: 5,
    lastCheckedAt: new Date(NOW - 3600 * 1000),
    lastPushedItemId: 'BV_OLD',
    pendingItems: [], pushLog: [], pushCount: 0, pushFailCount: 0, pushItemCount: 0,
  }, patch || {})
}
const BOTS = [
  { _id: 'b_a', appId: 'app_real', botAppId: 'app_real', appSecret: 'sec_real', isActive: true },
  { _id: 'b_b', appId: 'app_other', botAppId: 'app_other', appSecret: 'sec_other', isActive: true },
]
const OLD_MOCK = 'QQ 未配置凭据（MOCK 模式），消息并未真正下发；请到「设置」填真实 AppID / Secret'
const MP_UNCFG = '未配置公众号文章服务（自建服务未填或已停用）：请到「文章源设置」填地址，或改用 RSS 地址订阅'
const BILI_412 = 'B站投稿接口均未成功：归档接口 412、搜索接口 412（搜索接口限流较严，稍后自动重试）'

async function main() {
  section('A. 文案分流：错译不得复发')
  ok('A1 QQ 凭据错误不再被说成「未配置公众号文章源」',
    !/文章源|公众号/.test(sub.friendlyErr(OLD_MOCK, 'push')) && /QQ 凭据/.test(sub.friendlyErr(OLD_MOCK, 'push')),
    sub.friendlyErr(OLD_MOCK, 'push'))
  ok('A2 B站「本轮发送失败」显示真实凭据原因',
    /^⚠️ 本轮发送失败/.test(sub.pushStatusText({ type: 'bilibili', lastPushError: OLD_MOCK })) &&
    !/文章源设置/.test(sub.pushStatusText({ type: 'bilibili', lastPushError: OLD_MOCK })),
    sub.pushStatusText({ type: 'bilibili', lastPushError: OLD_MOCK }))
  ok('A3 公众号未配置仍准确指向「文章源设置」（不回归）',
    /未配置公众号文章源/.test(sub.pushStatusText({ type: 'wechatMp', lastFeedError: MP_UNCFG })),
    sub.pushStatusText({ type: 'wechatMp', lastFeedError: MP_UNCFG }))
  ok('A4 B站 412 仍显示「源平台限流」（不回归）',
    /^⚠️ 本轮抓取失败/.test(sub.pushStatusText({ type: 'bilibili', lastFeedError: BILI_412 })) &&
    /源平台限流/.test(sub.pushStatusText({ type: 'bilibili', lastFeedError: BILI_412 })))
  ok('A5 抓取与发送同时失败时两条都显示，不再藏起发送错误',
    /另有发送失败/.test(sub.pushStatusText({ type: 'bilibili', lastFeedError: BILI_412, lastPushError: OLD_MOCK })) &&
    !/文章源设置/.test(sub.pushStatusText({ type: 'bilibili', lastFeedError: BILI_412, lastPushError: OLD_MOCK })))
  ok('A6 发送侧 11253 按平台口径写「未向本应用开放」',
    /平台未向本应用开放/.test(sub.friendlyErr('QQ API /v2/groups/x/messages → 平台未向本应用开放该接口（11253）', 'push')))
  ok('A7 发送侧 11298 指向 IP 白名单',
    /IP 白名单/.test(sub.friendlyErr('QQ API → 11298 IP 白名单', 'push')))
  ok('A8 无错误时状态仍是「已推送 / 等待首次抓取」，不被历史文案污染',
    /✅ 上次推送/.test(sub.pushStatusText({ lastPushAt: new Date(NOW - 60000), pushCount: 2 })) &&
    /等待首次抓取/.test(sub.pushStatusText({})))
  const stale = {
    type: 'bilibili', lastPushError: OLD_MOCK,
    lastPushFailAt: new Date(NOW - 3600 * 1000), lastCheckedAt: new Date(NOW - 60000),
  }
  ok('A9 历史凭据错误 + 之后检查正常 ⇒ 标「上次失败」并等待重试，不冒充成功、不再指挥去配凭据',
    /^⚠️ 上次发送失败/.test(sub.pushStatusText(stale)) &&
    /最近检查正常/.test(sub.pushStatusText(stale)) &&
    !/请到「我的机器人」/.test(sub.pushStatusText(stale)) &&
    !/✅/.test(sub.pushStatusText(stale)), sub.pushStatusText(stale))
  ok('A10 失败晚于最近检查 ⇒ 仍按「本轮发送失败」如实报警',
    /^⚠️ 本轮发送失败/.test(sub.pushStatusText(Object.assign({}, stale, {
      lastPushFailAt: new Date(NOW), lastCheckedAt: new Date(NOW - 60000),
    }))))

  section('B. 定时侧真跑：凭据按记录自身 botAppId 绑定')
  resetState()
  let coll = makeDb([mkRec()], BOTS)
  let out = await sub.scanFeeds(coll, { now: NOW, dryRun: false })
  let back = await coll('subscribe_sources').findOne({ _id: 'sub_a' })
  ok('B1 无 /api 上下文时也能真推送（pushed=1）', out.pushed === 1 && out.failed === 0, JSON.stringify(out.details))
  ok('B2 绑定的是该记录自己的 AppID / Secret',
    state.binds.length === 1 && state.binds[0].appId === 'app_real' && state.binds[0].secret === 'sec_real' &&
    state.binds[0].source === 'subscription', JSON.stringify(state.binds))
  ok('B3 真发时带上了目标群与订阅凭据',
    state.sends.length === 1 && state.sends[0].id === 'GRP_A' && state.sends[0].cred.appId === 'app_real')
  ok('B4 只有真发成功才写 pushCount / 清 lastPushError',
    back.pushCount === 1 && back.lastPushError === '' && back.lastPushedItemId === 'BV_NEW',
    JSON.stringify({ pushCount: back.pushCount, err: back.lastPushError }))
  ok('B5 成功后状态行是「✅ 上次推送」', /✅ 上次推送/.test(sub.pushStatusText(back)))

  section('C. fail-closed：绝不借用别的机器人 / 绝不假装成功')
  resetState()
  coll = makeDb([mkRec()], [])
  out = await sub.scanFeeds(coll, { now: NOW })
  back = await coll('subscribe_sources').findOne({ _id: 'sub_a' })
  ok('C1 库里查不到该 bot 的 Secret ⇒ 不发送', state.sends.length === 0 && out.pushed === 0)
  ok('C2 如实写「没有可用 QQ 凭据」，pushCount 仍为 0',
    /没有可用 QQ 凭据/.test(String(back.lastPushError || '')) && back.pushCount === 0,
    String(back.lastPushError || ''))
  ok('C3 该错误不会再被翻成公众号文章源', !/文章源设置/.test(sub.pushStatusText(back)))

  resetState()
  coll = makeDb([mkRec({ botAppId: '', _id: 'sub_nobot' })], BOTS)
  out = await sub.scanFeeds(coll, { now: NOW })
  back = await coll('subscribe_sources').findOne({ _id: 'sub_nobot' })
  ok('C4 缺 botAppId 的订阅 fail-closed，不拿 app_other 的凭据顶上',
    state.sends.length === 0 && /缺少所属机器人/.test(String(back.lastPushError || '')),
    String(back.lastPushError || ''))

  resetState()
  state.result = { ok: true, configured: false, data: { message_id: 'mock_msg' } }
  coll = makeDb([mkRec()], BOTS)
  out = await sub.scanFeeds(coll, { now: NOW })
  back = await coll('subscribe_sources').findOne({ _id: 'sub_a' })
  ok('C5 qqClient 返回 configured:false（MOCK）⇒ 不写成功',
    out.pushed === 0 && back.pushCount === 0 && /MOCK/.test(String(back.lastPushError || '')))

  resetState()
  state.result = { ok: false, configured: true, error: 'QQ API → 平台未向本应用开放该接口（11253）' }
  coll = makeDb([mkRec()], BOTS)
  out = await sub.scanFeeds(coll, { now: NOW })
  back = await coll('subscribe_sources').findOne({ _id: 'sub_a' })
  ok('C6 QQ 接口真实报错原样留痕，并按平台口径翻译',
    out.pushed === 0 && /11253/.test(String(back.lastPushError || '')) &&
    /平台未向本应用开放/.test(sub.pushStatusText(back)))

  section('D. 多机器人不串号 / 已绑定上下文可复用')
  resetState()
  coll = makeDb([
    mkRec({ _id: 'sub_a', botAppId: 'app_real', pushTargetId: 'GRP_A' }),
    mkRec({ _id: 'sub_b', botAppId: 'app_other', pushTargetId: 'GRP_B' }),
  ], BOTS)
  out = await sub.scanFeeds(coll, { now: NOW })
  const a = await coll('subscribe_sources').findOne({ _id: 'sub_a' })
  const b = await coll('subscribe_sources').findOne({ _id: 'sub_b' })
  ok('D1 两条订阅都推送成功', out.pushed === 2 && a.pushCount === 1 && b.pushCount === 1)
  ok('D2 每条消息绑定各自机器人（按发送顺序一一对应）',
    state.sends.length === 2 && state.sends[0].cred.secret === 'sec_real' && state.sends[1].cred.secret === 'sec_other',
    JSON.stringify(state.sends.map(function (x) { return x.cred && x.cred.appId })))

  resetState()
  state.cur = { appId: 'app_real', secret: 'sec_real', source: 'bot' }   // 模拟 /api 已注入
  coll = makeDb([mkRec()], [])                                          // 库里故意查不到
  out = await sub.scanFeeds(coll, { now: NOW })
  ok('D3 请求上下文已绑同一台机器人时直接复用，不重复查库',
    out.pushed === 1 && state.binds.length === 0 && state.sends.length === 1)

  section('E. B站短窗口风控闸门（412）')
  delete require.cache[FEEDS_P]
  const realFeeds = require(FEEDS_P)
  realFeeds.resetBiliGate()
  const hits = []
  const fakeGet = async function () { hits.push(Date.now()); return { status: 200, body: '{"code":0}' } }
  await Promise.all([
    realFeeds.biliGet('u1', {}, 1000, fakeGet),
    realFeeds.biliGet('u2', {}, 1000, fakeGet),
  ])
  ok('E1 并发抓取被串行化，两次请求间隔 ≥ 1000ms',
    hits.length === 2 && (hits[1] - hits[0]) >= 1000, JSON.stringify(hits))
  realFeeds.resetBiliGate()
  await realFeeds.biliGet('u3', {}, 1000, async function () { return { status: 412, body: '{"code":-412}' } })
  ok('E2 命中 412 后进入短冷却', realFeeds.biliCooldownLeft() > 0)
  realFeeds.resetBiliGate()
  ok('E3 冷却可复位（下轮扫描不背上一轮的账）', realFeeds.biliCooldownLeft() === 0)
  const feedsSrc = fs.readFileSync(FEEDS_P, 'utf8')
  const biliFn = feedsSrc.slice(feedsSrc.indexOf('async function biliFeedItems'), feedsSrc.indexOf('// ── 通用 RSS 抓取'))
  ok('E4 投稿列表三条请求全部走闸门（u1 / 重试 / 搜索）',
    (biliFn.match(/await biliGet\(/g) || []).length === 3 && !/await httpGet\(u[12]/.test(biliFn))
  const subSrc = fs.readFileSync(SUB_P, 'utf8')
  ok('E5 四条投递路径全部拿到 coll（立即检查 / 立即汇总 / 定时抓取 / 定时汇总）',
    (subSrc.match(/await deliver\((?:user|null), rec, card, coll\)/g) || []).length === 4)

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===')
  if (fail) process.exitCode = 1
}

main().catch(function (e) {
  console.error('守卫自身异常：', e && e.stack)
  process.exitCode = 1
})
