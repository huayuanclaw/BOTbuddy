'use strict'
/* eslint-disable no-console */
// 守卫：订阅直发「只推送最新生成的一条」（2026-11-17 用户需求）
//
// 故障背景：用户群里出现「海蒂的花园 一口气更新了 8 条」批量汇总；同一条 B站视频
// 又被两个 bot（1903408736 花园小助手 / 1903406947 BOTbuddy）各推一次到不同群，
// 且 CloudBase qq-bot-scheduler 的 5 分钟 timer 仍在独立扫描（小程序解绑不影响触发器）。
//
// 本守卫只锁【直发只推 1 条 + 游标整批推进】这一处改动：
//   · vm 真跑 subscribe.js（假库 / 假抓取源 / 假 QQ），断言 QQ 实际收到的 markdown；
//   · 游标必须用【整批 fresh】推进，否则未推的旧条目下轮判新 ⇒ 反复推送；
//   · 7 组变异必须翻红。全程离线，不发真实 QQ、不联网。
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.join(__dirname, '..')
const SRC = path.join(ROOT, 'server', 'src')
const CURSOR_P = path.join(SRC, 'subCursor.js')
const SUB_P = path.join(SRC, 'actions', 'subscribe.js')
const CARD_P = path.join(SRC, 'subCard.js')
const COMMON_P = path.join(SRC, 'actions', '_common.js')
const read = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n')
const CURSOR_SRC = read(CURSOR_P)
const SUB_SRC = read(SUB_P)

let pass = 0, fail = 0
const bad = []
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; bad.push(name); console.log('  ✗ ' + name + (detail ? '  → ' + String(detail).slice(0, 240) : '')) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }
function mutate(src, from, to, label) {
  if (src.indexOf(from) < 0) throw new Error(label + ' 变异锚点不存在')
  return src.replace(from, to)
}
// 同一行在 check_now / scanFeeds 各出现一次时，只改【最后一处】(scanFeeds)，否则变异打偏 ⇒ 假绿
function mutateLast(src, from, to, label) {
  const i = src.lastIndexOf(from)
  if (i < 0) throw new Error(label + ' 变异锚点不存在')
  return src.slice(0, i) + to + src.slice(i + from.length)
}

const NOW = Date.UTC(2026, 10, 17, 12, 0, 0)
const D = (y, mo, d, h, mi) => Date.UTC(y, mo - 1, d, h, mi)
const HIST = [
  { id: 'h1', title: '历史视频一', url: 'https://www.bilibili.com/video/h1', ts: D(2026, 10, 1, 18, 0), kind: '视频' },
  { id: 'h2', title: '历史视频二', url: 'https://www.bilibili.com/video/h2', ts: D(2026, 10, 2, 18, 0), kind: '视频' },
]
// 三条同时判新；freshItems 返回按 ts 倒序 ⇒ [n3, n2, n1]，n3 是最新生成的那条
const N1 = { id: 'n1', title: '新视频最早', url: 'https://www.bilibili.com/video/n1', ts: D(2026, 11, 17, 9, 0), kind: '视频' }
const N2 = { id: 'n2', title: '新视频中间', url: 'https://www.bilibili.com/video/n2', ts: D(2026, 11, 17, 10, 0), kind: '视频' }
const N3 = { id: 'n3', title: '新视频最新', url: 'https://www.bilibili.com/video/n3', ts: D(2026, 11, 17, 11, 0), kind: '视频' }
const FRESH = [N3, N2, N1]

let FEED_ITEMS = []
let ACTIVE = null
const common = require(COMMON_P)
const realCard = require(CARD_P)
const fakeFeeds = {
  isHttpUrl: s => /^https?:\/\//i.test(String(s || '')),
  httpsify: s => String(s || ''), stripTags: s => String(s || ''), absUrl: s => String(s || ''),
  sortByTsDesc: a => (Array.isArray(a) ? a.slice() : []),
  httpGet: async () => ({ status: 200, body: '{}' }),
  biliUserInfo: async () => ({ name: '海蒂的花园' }),
  biliFeedItems: async () => ({ items: FEED_ITEMS.slice(), diag: [], source: 'bilibili' }),
  weiboFeedItems: async () => ({ items: [], diag: [], source: '', reason: '未配置' }),
  wechatMpFeedItems: async () => ({ items: [], diag: [], source: '', reason: '未配置' }),
  rssFeedItems: async () => ({ items: [], diag: [], source: '', reason: '无条目' }),
}
const fakeCard = { buildCard: (type, name, items) => realCard.buildCard(type, name, items, { probe: false }) }
const fakeQq = {
  withBotCredential(cred, fn) { ACTIVE.binds.push(Object.assign({}, cred)); return fn() },
  currentCred() { return Object.assign({}, ACTIVE.cur) },
  async sendGroupMessage(id, opts) {
    ACTIVE.sends.push({ id: id, opts: opts })
    return ACTIVE.result || { ok: true, configured: true, data: { message_id: 'msg_x' } }
  },
  async sendChannelMessage(id, opts) { return this.sendGroupMessage(id, opts) },
}
function sandbox(mod, req) {
  return {
    module: mod, exports: mod.exports, require: req, console: console,
    Date: Date, Math: Math, JSON: JSON, Object: Object, Array: Array,
    String: String, Number: Number, Boolean: Boolean, RegExp: RegExp,
    Error: Error, Promise: Promise, Map: Map, Set: Set,
    isFinite: isFinite, parseInt: parseInt, parseFloat: parseFloat,
    setTimeout: setTimeout, clearTimeout: clearTimeout, Buffer: Buffer, process: process,
  }
}
function buildWorld(cursorCode, subCode) {
  const cm = { exports: {} }
  vm.runInNewContext(cursorCode, sandbox(cm, () => { throw new Error('subCursor 无依赖') }), { filename: 'subCursor.js' })
  const cursor = cm.exports
  const sm = { exports: {} }
  const req = (name) => {
    if (name === './_common') return common
    if (name === '../feeds') return fakeFeeds
    if (name === '../subCard') return fakeCard
    if (name === '../subCursor') return cursor
    if (name === '../qqClient') return fakeQq
    return require(path.join(SRC, name))
  }
  vm.runInNewContext(subCode, sandbox(sm, req), { filename: 'subscribe.js' })
  const sub = sm.exports
  const handlers = {}
  sub.regAll((action, fn) => { handlers[action] = fn })
  return { cursor: cursor, sub: sub, handlers: handlers }
}
const W = buildWorld(CURSOR_SRC, SUB_SRC)

function match(doc, q) {
  for (const k in (q || {})) {
    const c = q[k], v = doc[k]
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
  constructor(docs) { this.docs = (docs || []).map(d => Object.assign({}, d)) }
  find(q) { const rows = this.docs.filter(d => match(d, q)); return { toArray: async () => rows.map(d => Object.assign({}, d)) } }
  async findOne(q) { const r = await this.find(q).toArray(); return r[0] || null }
  async updateOne(q, upd) {
    const doc = this.docs.filter(d => match(d, q))[0]
    if (!doc) return { matched: 0 }
    if (upd && upd.$set) Object.assign(doc, upd.$set)
    if (upd && upd.$inc) for (const k in upd.$inc) doc[k] = (Number(doc[k]) || 0) + upd.$inc[k]
    return { matched: 1 }
  }
  async insertOne(d) { this.docs.push(Object.assign({}, d)); return { inserted: 1 } }
  async countDocuments(q) { return (await this.find(q).toArray()).length }
}
const BOTS = [{ _id: 'b1', appId: 'app_real', botAppId: 'app_real', appSecret: 'sec_real', isActive: true }]
function mkRec(patch) {
  return Object.assign({
    _id: 'sub_a', botAppId: 'app_real', type: 'bilibili', uid: '334945087', name: '海蒂的花园',
    pushTargetType: 'group', pushTargetId: 'GRP_A', pushTargetLabel: '测试群',
    enabled: true, digest: false, checkIntervalMin: 5,
    lastCheckedAt: 0, pendingItems: [], pushLog: [],
    pushCount: 0, pushItemCount: 0, pushFailCount: 0,
    lastPushedItemId: '', seenIds: [], lastPushTs: 0, lastBaselineAt: 0,
  }, patch || {})
}
function mkDb(recs) {
  const map = {
    subscribe_sources: new FakeColl(recs), user_bots: new FakeColl(BOTS),
    bot_config: new FakeColl([]), scheduler_runs: new FakeColl([]), known_channels: new FakeColl([]),
  }
  return name => map[name] || (map[name] = new FakeColl([]))
}
let TICK = 0
function reset(items, result) {
  FEED_ITEMS = (items || []).slice()
  TICK = 0
  ACTIVE = { sends: [], binds: [], result: result || null, cur: { appId: '', secret: '', source: 'none' } }
}
function nextNow() { TICK++; return NOW + TICK * 10 * 60000 }
async function scan(world, recs, opts) {
  ACTIVE.sends.length = 0
  const coll = mkDb(recs)
  const out = await world.sub.scanFeeds(coll, Object.assign({ now: nextNow(), dryRun: false }, opts || {}))
  return { out, back: await coll('subscribe_sources').findOne({ _id: 'sub_a' }), sends: ACTIVE.sends.slice() }
}
async function call(world, action, recs, payload, result) {
  reset(FEED_ITEMS, result)
  const coll = mkDb(recs)
  const out = await world.handlers[action]({ user: { uid: 'u1', botAppId: 'app_real' }, payload: payload || {}, coll })
  return { out, back: await coll('subscribe_sources').findOne({ _id: 'sub_a' }), sends: ACTIVE.sends.slice() }
}
const sentMd = (r) => r.sends.map(s => String((s.opts && (s.opts.markdown || s.opts.content)) || '')).join('\n')
const basedRec = () => Object.assign({}, mkRec(), W.cursor.baselinePatch({}, HIST, NOW))

/* ── A. 源码契约 ── */
section('A. 源码契约：只推最新 + 整批推进游标')
ok('A1 pushOnlyLatest 已定义并导出', /function pushOnlyLatest\s*\(/.test(SUB_SRC) &&
  /pushOnlyLatest,/.test(SUB_SRC) && typeof W.sub.pushOnlyLatest === 'function')
ok('A2 纯函数：3 条只取 1 条且是 fresh[0]（最新）；单条 / 空数组原样',
  JSON.stringify(W.sub.pushOnlyLatest(FRESH)) === JSON.stringify([N3]) &&
  JSON.stringify(W.sub.pushOnlyLatest([N1])) === JSON.stringify([N1]) &&
  JSON.stringify(W.sub.pushOnlyLatest([])) === '[]')
ok('A3 直发分支把 toPush 交给 renderCard，同时用整批 fresh 推进游标',
  /renderCard\(rec\.type, rec\.name \|\| '', toPush\)/.test(SUB_SRC) &&
  /advancePatch\(rec, fresh, nowMs\)/.test(SUB_SRC))
ok('A4 check_now 同样只推 1 条 + 整批 fresh 推进',
  /renderCard\(rec\.type, rec\.name \|\| '', toPush\)/.test(SUB_SRC) &&
  /advancePatch\(rec, fresh, now\)/.test(SUB_SRC))
ok('A5 pushLog / lastPushTitle / pushItemCount 记的也是实际下发的 toPush（不虚记未推条目）',
  /pushLog: pushLogAppend\(rec, toPush\)/.test(SUB_SRC) &&
  /lastPushTitle: String\(\(toPush\[0\] \|\| \{\}\)\.title/.test(SUB_SRC) &&
  /pushItemCount: \(Number\(rec\.pushItemCount\) \|\| 0\) \+ toPush\.length/.test(SUB_SRC))

/* ── B. vm 真跑 scanFeeds：QQ 实际收到什么 ── */
section('B. 真跑定时抓取：只推最新 1 条，旧条目不回流')
;(async () => {
  reset(HIST.concat(FRESH))
  const first = await scan(W, [basedRec()])
  const md = sentMd(first)
  ok('B1 同时新增 3 条 → QQ 只收到 1 张卡片，且是最新那条（卡片样式 = 更新了新视频）',
    first.sends.length === 1 && md.indexOf('新视频最新') >= 0 &&
    md.indexOf('新视频中间') < 0 && md.indexOf('新视频最早') < 0 &&
    md.indexOf('更新了新视频') >= 0 && md.indexOf('一口气更新了') < 0,
    'sends=' + first.sends.length + ' md=' + md.slice(0, 180))
  ok('B2 out.details 如实区分「下发 1 条 / 判新 3 条」',
    first.out.pushed === 1 && first.out.details.some(d => d.pushed === 1 && d.fresh === 3),
    JSON.stringify(first.out.details))
  ok('B3 游标按【整批 3 条】推进：seenIds 三条齐、水位 = 最新 ts、lastPushedItemId = n3',
    ['n1', 'n2', 'n3'].every(id => first.back.seenIds.indexOf('id:' + id) >= 0) &&
    first.back.lastPushTs === N3.ts && first.back.lastPushedItemId === 'n3',
    'seen=' + JSON.stringify(first.back.seenIds) + ' cursor=' + first.back.lastPushedItemId)
  ok('B4 pushLog 只记实际下发的 1 条，pushItemCount 只 +1',
    (first.back.pushLog || []).length === 1 && first.back.pushLog[0].id === undefined &&
    first.back.pushLog[0].t === '新视频最新' && first.back.pushItemCount === 1,
    JSON.stringify(first.back.pushLog))

  // 同一批内容再抓一轮（时间推进，绕过节流）：必须 0 条新增、QQ 零下发
  const second = await scan(W, [first.back])
  ok('B5 下一轮抓到同样 3 条 → 0 条新增、QQ 不再收到（旧条目不回流造成重复推送）',
    second.out.pushed === 0 && second.sends.length === 0 && second.back.pushCount === 1,
    'pushed=' + second.out.pushed + ' sends=' + second.sends.length)

  // 失败重试：零推进 + 下轮仍推最新 1 条
  reset(HIST.concat(FRESH), { ok: false, configured: true, error: 'QQ API 500' })
  const failed = await scan(W, [basedRec()])
  ok('B6 发送失败 → 零推进（seenIds / 水位 / 游标原地不动）',
    failed.out.failed === 1 && failed.back.pushCount === 0 &&
    failed.back.seenIds.indexOf('id:n3') < 0 &&
    failed.back.lastPushTs === basedRec().lastPushTs &&
    failed.back.lastPushedItemId === basedRec().lastPushedItemId,
    JSON.stringify({ pushCount: failed.back.pushCount, seen: failed.back.seenIds }))
  FEED_ITEMS = HIST.concat(FRESH)
  ACTIVE.result = null
  const retried = await scan(W, [failed.back])
  ok('B7 失败后重试仍只推最新 1 条（不漏、不重、不刷屏）',
    retried.sends.length === 1 && sentMd(retried).indexOf('新视频最新') >= 0 &&
    sentMd(retried).indexOf('新视频最早') < 0)

  // 单条场景不能退化
  reset(HIST.concat([N1]))
  const one = await scan(W, [basedRec()])
  ok('B8 只新增 1 条时照常推这 1 条（不因"只推最新"而丢单条）',
    one.sends.length === 1 && sentMd(one).indexOf('新视频最早') >= 0 &&
    one.back.pushItemCount === 1)

  // check_now 手动立即检查
  reset(HIST.concat(FRESH))
  const manual = await call(W, 'subscribe/check_now', [basedRec()], { id: 'sub_a' })
  ok('C1 手动「立即检查」同样只推最新 1 条 + 整批推进游标',
    manual.sends.length === 1 && sentMd(manual).indexOf('新视频最新') >= 0 &&
    ['n1', 'n2', 'n3'].every(id => manual.back.seenIds.indexOf('id:' + id) >= 0) &&
    manual.back.lastPushedItemId === 'n3',
    'sends=' + manual.sends.length + ' cursor=' + manual.back.lastPushedItemId)

  /* ── D. 变异：必须翻红 ── */
  section('D. 变异测试：回退到批量 / 错序 / 部分推进都必须翻红')
  const m1 = buildWorld(CURSOR_SRC, mutate(SUB_SRC,
    '  return arr.length > 1 ? arr.slice(0, 1) : arr',
    '  return arr', 'M1 退回批量'))
  reset(HIST.concat(FRESH))
  const r1 = await scan(m1, [basedRec()])
  ok('M1 pushOnlyLatest 退回整批 → 「一口气更新了 3 条」刷屏（翻红）',
    sentMd(r1).indexOf('一口气更新了 3 条') >= 0, sentMd(r1).slice(0, 160))

  const m2 = buildWorld(CURSOR_SRC, mutate(SUB_SRC,
    '  return arr.length > 1 ? arr.slice(0, 1) : arr',
    '  return arr.length > 1 ? arr.slice(-1) : arr', 'M2 取最旧'))
  reset(HIST.concat(FRESH))
  const r2 = await scan(m2, [basedRec()])
  ok('M2 误取最旧一条 → 推的不是最新生成内容（翻红）',
    sentMd(r2).indexOf('新视频最早') >= 0 && sentMd(r2).indexOf('新视频最新') < 0)

  const m3 = buildWorld(CURSOR_SRC, mutate(SUB_SRC,
    '      }, subCursor.advancePatch(rec, fresh, nowMs)),\n    })\n    out.pushed++',
    '      }, subCursor.advancePatch(rec, toPush, nowMs)),\n    })\n    out.pushed++', 'M3 部分推进'))
  // ts=0 条目不受水位过滤，只能靠 seenIds 去重 ⇒ 精确暴露「游标只推进已推条目」的漏洞
  const N0 = { id: 'n0', title: '无时间新内容', url: 'https://www.bilibili.com/video/n0', ts: 0, kind: '视频' }
  const feedNoTs = HIST.concat([N3, N0])
  reset(feedNoTs)
  const a3 = await scan(W, [basedRec()])
  const b3 = await scan(W, [a3.back])
  reset(feedNoTs)
  const v3a = await scan(m3, [basedRec()])
  const v3b = await scan(m3, [v3a.back])
  ok('M3 游标只按已推条目推进 → 无时间戳内容绕过水位回流重推（翻红）',
    a3.sends.length === 1 && b3.sends.length === 0 &&
    v3a.sends.length === 1 && v3b.sends.length === 1 &&
    sentMd(v3b).indexOf('无时间新内容') >= 0,
    'normal=' + b3.sends.length + ' mutated=' + v3b.sends.length)

  const m4 = buildWorld(CURSOR_SRC, mutate(SUB_SRC,
    '      }, subCursor.advancePatch(rec, fresh, now)),\n    })\n    return ok({ pushed: true',
    '      }, subCursor.advancePatch(rec, toPush, now)),\n    })\n    return ok({ pushed: true', 'M4 check_now 部分推进'))
  reset(HIST.concat(FRESH))
  const a4 = await call(m4, 'subscribe/check_now', [basedRec()], { id: 'sub_a' })
  const b4 = await scan(m4, [a4.back])
  ok('M4 手动检查游标部分推进 → 下一定时轮重复推旧内容（翻红）',
    a4.sends.length === 1 && b4.sends.length === 1)

  const m5 = buildWorld(CURSOR_SRC, mutate(SUB_SRC,
    "    // 非汇总：立刻发一条（与到点推送同一条降级链）。只推最新一条；游标仍按整批 fresh 推进。\n    const toPush = pushOnlyLatest(fresh)",
    "    // 非汇总：立刻发一条（与到点推送同一条降级链）。只推最新一条；游标仍按整批 fresh 推进。\n    const toPush = fresh", 'M5 check_now 不裁条'))
  reset(HIST.concat(FRESH))
  const r5 = await call(m5, 'subscribe/check_now', [basedRec()], { id: 'sub_a' })
  ok('M5 手动检查绕过只推最新 → 汇总卡刷屏（翻红）',
    sentMd(r5).indexOf('一口气更新了 3 条') >= 0)

  const m6 = buildWorld(CURSOR_SRC, mutateLast(SUB_SRC,
    '        pushLog: pushLogAppend(rec, toPush),',
    '        pushLog: pushLogAppend(rec, fresh),', 'M6 虚记未推条目'))
  reset(HIST.concat(FRESH))
  const r6 = await scan(m6, [basedRec()])
  ok('M6 pushLog 把未推送的 3 条都记成已推 → 账实不符（翻红）',
    (r6.back.pushLog || []).length === 3 && r6.sends.length === 1)

  const m7 = buildWorld(CURSOR_SRC, mutateLast(SUB_SRC,
    '        lastPushTitle: String((toPush[0] || {}).title || \'\').slice(0, 80),',
    '        lastPushTitle: (\'更新了 \' + fresh.length + \' 条\'),', 'M7 标题回退批量'))
  reset(HIST.concat(FRESH))
  const r7 = await scan(m7, [basedRec()])
  ok('M7 状态标题回退「更新了 N 条」→ 与实际下发 1 条矛盾（翻红）',
    /更新了 3 条/.test(r7.back.lastPushTitle || ''))

  console.log('\n========================================')
  console.log('结果：' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) { console.log('失败项：' + bad.join('；')); process.exitCode = 1 }
})().catch(e => {
  console.error('\n守卫执行异常：' + (e && e.stack ? e.stack : e))
  process.exitCode = 1
})
