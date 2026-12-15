'use strict'
/* eslint-disable no-console */
// 守卫：订阅中心「只推送自上次成功推送后新增的内容」（2026-11-09）
//
// 复现的真实故障（用户截图）：群里收到「海蒂的花园 一口气更新了 8 条」，
// 8 条日期跨 11/10/3/8/2/6/12 月且完全乱序 —— 是历史归档，不是新内容。
// 根因：旧 newItems(items, cursor) 靠「遍历遇到上次游标 id 就 break」判新增，
// 隐含 (a) 列表按时间倒序 (b) 游标那条仍在窗口内；乱序归档源 / 游标滚出窗口时
// break 永不触发 ⇒ 整页历史当新增下发，推完又把 fresh[0]（未必最新）写成新游标 ⇒ 反复推。
//
// 守卫口径：vm 真跑 subCursor 纯函数 + 假库 / 假 QQ / 假抓取源真跑 subscribe.js，
// 断言「QQ 实际收到几条、是哪几条」；不做纯字符串功能断言；async 全部 await；
// 12 组变异必须翻红。全程不联网、不发真实 QQ。
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.join(__dirname, '..')
const SRC = path.join(ROOT, 'server', 'src')
const CURSOR_P = path.join(SRC, 'subCursor.js')
const SUB_P = path.join(SRC, 'actions', 'subscribe.js')
const FEEDS_P = path.join(SRC, 'feeds.js')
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

/* ── 状态机剔注释：必须跳过字符串字面量与正则字面量 ──
   （'https://…' 里的 // 曾被当成行注释吃掉整行代码 ⇒ 假绿；
     /[?#].*$/、/^https?:\/\// 这类正则里的引号也会骗过只认字符串的状态机） */
function stripComments(s) {
  let out = '', st = 'code'
  for (let i = 0; i < s.length; i++) {
    const c = s[i], n = s[i + 1]
    if (st === 'code') {
      if (c === '/' && n === '/') { st = 'line'; out += '  '; i++; continue }
      if (c === '/' && n === '*') { st = 'block'; out += '  '; i++; continue }
      if (c === "'" || c === '"' || c === '`') { st = 'str'; out += c; continue }
      if (c === '/') { st = 'regex'; out += c; continue }   // 可能是正则，也可能是除号；引号态统一处理
      out += c; continue
    }
    if (st === 'line') { if (c === '\n') { st = 'code'; out += '\n' } else out += ' '; continue }
    if (st === 'block') { if (c === '*' && n === '/') { st = 'code'; out += '  '; i++ } else out += (c === '\n' ? '\n' : ' '); continue }
    if (st === 'str') {
      out += c
      if (c === '\\') { out += (s[i + 1] || ''); i++; continue }
      // 只在同种引号闭合时退出（模板串里出现单引号不误退）
      if ((c === "'" || c === '"' || c === '`')) { st = 'code' }
      continue
    }
    if (st === 'regex') {
      out += c
      if (c === '\\') { out += (s[i + 1] || ''); i++; continue }
      if (c === '[') { st = 'regexClass'; continue }
      if (c === '/') { st = 'code'; continue }
      if (c === '\n') { st = 'code'; continue }
      continue
    }
    if (st === 'regexClass') {
      out += c
      if (c === '\\') { out += (s[i + 1] || ''); i++; continue }
      if (c === ']') st = 'regex'
      continue
    }
  }
  return out
}
const SUB_CODE = stripComments(SUB_SRC)
const CURSOR_CODE = stripComments(CURSOR_SRC)
ok('A0 剔注释状态机自证：保留率 ≥55% 且无行注释残留，判真源函数体完整',
  CURSOR_CODE.length >= CURSOR_SRC.length * 0.55 && SUB_CODE.length >= SUB_SRC.length * 0.55 &&
  !/^[ \t]*\/\//m.test(CURSOR_CODE) && /function freshItems\s*\(/.test(CURSOR_CODE),
  'cursor=' + Math.round(CURSOR_CODE.length / CURSOR_SRC.length * 100) + '% sub=' + Math.round(SUB_CODE.length / SUB_SRC.length * 100) + '%')

/* ── A. 源码契约（剔注释后判，否定断言不会被注释自命中） ── */
section('A. 源码契约：判新唯一真源与四条路径接入')
ok('A1 桌面端不再有按位置 break 的旧判新（函数体内无 break / cursor 比较）', (() => {
  const m = /function newItems\s*\([\s\S]{0,400}?\n\}/.exec(SUB_CODE)
  const body = m ? m[0] : ''
  return !!body && !/break/.test(body) && !/===\s*String\(cursor/.test(body) &&
    /subCursor\.freshItems\s*\(\s*items\s*,\s*rec\s*\)/.test(body)
})())
ok('A2 唯一真源 subCursor.js 同时提供基线 / 认领 / 成功推进三种补丁',
  /function baselinePatch\s*\(/.test(CURSOR_CODE) && /function claimPatch\s*\(/.test(CURSOR_CODE) &&
  /function advancePatch\s*\(/.test(CURSOR_CODE) && /function freshItems\s*\(/.test(CURSOR_CODE))
ok('A3 freshItems 双判据：指纹命中跳过 + 时间水位跳过（缺一不可）',
  /seenSet\s*\(\s*rec\s*\)/.test(CURSOR_CODE) && /waterTs\s*\(\s*rec\s*\)/.test(CURSOR_CODE) &&
  /keys\.some\s*\(/.test(CURSOR_CODE) && /t\s*&&\s*water\s*&&\s*t\s*<=\s*water/.test(CURSOR_CODE))
ok('A4 判新增前先按 ts 倒序排序，游标取真正最新一条（不再依赖源顺序）',
  /sortByTsDesc\s*\(\s*items\s*\)/.test(CURSOR_CODE) && /return tb - ta/.test(CURSOR_CODE))
ok('A5 首次订阅整批建基线：check_now / scanFeeds / digest_send_now 三处都调 baselinePatch',
  (SUB_CODE.match(/subCursor\.baselinePatch\s*\(/g) || []).length === 3 &&
  /if \(!subCursor\.hasBaseline\(rec\)\)/.test(SUB_CODE))
ok('A6 只有真发成功才推进：advancePatch 恰好 4 处（立即检查 / 立即汇总 / 定时抓取 / 定时汇总）',
  (SUB_CODE.match(/subCursor\.advancePatch\s*\(/g) || []).length === 4)
ok('A7 失败分支零推进：两处直发失败分支内不含 advancePatch / claimPatch', (() => {
  const segs = SUB_CODE.split(/if \(!dr\.ok\) \{/).slice(1)
  return segs.length >= 3 && segs.slice(0, 3).every(s => {
    const body = s.slice(0, s.indexOf('\n    }'))
    return !/subCursor\.(advancePatch|claimPatch)/.test(body)
  })
})())
ok('A8 汇总入队只「认领」不推进水位：claimPatch 恰好 2 处，且函数体刻意不写 lastPushTs',
  (SUB_CODE.match(/subCursor\.claimPatch\s*\(/g) || []).length === 2 &&
  (() => { const m = /function claimPatch\s*\([\s\S]{0,400}?\n\}/.exec(CURSOR_CODE); return !!m && !/lastPushTs\s*:/.test(m[0]) })())
ok('A9 digest_send_now 的现场抓取兜底也走判新，不再整页历史当汇总发', (() => {
  // 只在 digest_send_now 这一段里判，别误伤 check_now / scanFeeds 的正常取列表
  const a = SUB_CODE.indexOf("reg('subscribe/digest_send_now'")
  const b = SUB_CODE.indexOf("reg('subscribe/digest_cfg_set'", a)
  const body = a >= 0 && b > a ? SUB_CODE.slice(a, b) : ''
  return !!body && /const live = \(feed && feed\.items\) \|\| \[\]/.test(body) &&
    /items = subCursor\.freshItems\(live, rec\)/.test(body) && !/items = live\b/.test(body)
})(), 'digest_send_now 段未提取到或缺少 freshItems(live, rec)')
ok('A10 新订阅初始化判新字段（seenIds / lastPushTs / lastBaselineAt 全空）',
  /lastPushedItemId: '', seenIds: \[\], lastPushTs: 0, lastBaselineAt: 0/.test(SUB_CODE))
ok('A11 scanDigests 成功才按实际条目推进水位（空汇总不推进）',
  /items\.length \? subCursor\.advancePatch\(rec, items, nowMs\) : \{\}/.test(SUB_CODE))
ok('A12 水位不得超前当前时刻（防脏时间戳把后续新内容全挡死）',
  /return Math\.min\(v, n\)/.test(CURSOR_CODE) && /clampWater/.test(CURSOR_CODE))
ok('A13 老记录兼容：水位退到 lastPushAt / lastBaselineAt',
  /r\.lastPushAt/.test(CURSOR_CODE) && /r\.lastBaselineAt/.test(CURSOR_CODE))
ok('A14 主题文案不变：仍复用 subCard / renderDigest（预览与实发同一排版）',
  (SUB_CODE.match(/await renderCard\(/g) || []).length === 2 &&
  (SUB_CODE.match(/await deliver\((?:user|null), rec, card, coll\)/g) || []).length === 4)
ok('A15 scanFeeds 截断前按检查时间排序：从未检查者排最前（不被老订阅挤掉）',
  /const checkedAtOf = function/.test(SUB_CODE) &&
  /rows\.sort\(function \(a, b\) \{ return \(checkedAtOf\(a\) - checkedAtOf\(b\)\) \|\| \(createdAtOf\(a\) - createdAtOf\(b\)\) \}\)/.test(SUB_CODE) &&
  /rows\.slice\(0, limit\)/.test(SUB_CODE))

/* ── B/C/D 运行环境：vm 真跑 + 假库 / 假 QQ / 假抓取源 ── */
const NOW = Date.UTC(2026, 10, 9, 0, 0, 0)   // 2026-11-09，晚于所有历史与新条目
const D = (y, mo, d, h, mi) => Date.UTC(y, mo - 1, d, h, mi)
// 截图同款：8 条跨月乱序历史归档（都是往年，ts 一律早于 NOW；顺序刻意打乱，不是倒序）
const HIST = [
  { id: 'h1', title: '绣球到手养护上岸指南', url: 'https://mp.weixin.qq.com/s/h1', ts: D(2025, 11, 6, 18, 5), kind: '视频' },
  { id: 'h2', title: '第2波9块9，13万棵月季来啦', url: 'https://mp.weixin.qq.com/s/h2', ts: D(2025, 10, 31, 18, 5), kind: '视频' },
  { id: 'h3', title: '我们努力了18年，为建这一座花园', url: 'https://mp.weixin.qq.com/s/h3', ts: D(2025, 3, 13, 11, 57), kind: '视频' },
  { id: 'h4', title: '去年80个朱顶红后续', url: 'https://mp.weixin.qq.com/s/h4', ts: D(2025, 8, 21, 17, 47), kind: '视频' },
  { id: 'h5', title: '朱顶红烂心还能救吗', url: 'https://mp.weixin.qq.com/s/h5', ts: D(2025, 2, 8, 20, 40), kind: '视频' },
  { id: 'h6', title: '年年复花的郁金香', url: 'https://mp.weixin.qq.com/s/h6', ts: D(2025, 11, 4, 18, 10), kind: '视频' },
  { id: 'h7', title: '甜到拉丝，无花果到底怎么种', url: 'https://mp.weixin.qq.com/s/h7', ts: D(2025, 6, 20, 18, 32), kind: '视频' },
  { id: 'h8', title: '直立月季冬剪示范', url: 'https://mp.weixin.qq.com/s/h8', ts: D(2025, 12, 12, 18, 24), kind: '视频' },
]
const NEW1 = { id: 'n1', title: '今日新视频：冬季月季修剪', url: 'https://mp.weixin.qq.com/s/n1', ts: D(2026, 11, 8, 7, 0), kind: '视频' }
const NEW2 = { id: 'n2', title: '今日新视频：绣球调蓝实操', url: 'https://mp.weixin.qq.com/s/n2', ts: D(2026, 11, 8, 7, 30), kind: '视频' }

let FEED_ITEMS = []
let ACTIVE = null
const state = () => ACTIVE
const fakeFeeds = {
  isHttpUrl: s => /^https?:\/\//i.test(String(s || '')),
  httpsify: s => String(s || ''),
  stripTags: s => String(s || ''),
  absUrl: s => String(s || ''),
  sortByTsDesc: a => (Array.isArray(a) ? a.slice() : []),
  httpGet: async () => ({ status: 200, body: '{}' }),
  biliUserInfo: async () => ({ name: 'UP主' }),
  biliFeedItems: async () => ({ items: FEED_ITEMS.slice(), diag: [], source: 'bilibili' }),
  weiboFeedItems: async () => ({ items: [], diag: [], source: '', reason: '微博需聚合源' }),
  wechatMpFeedItems: async () => ({ items: [], diag: [], source: '', reason: '未配置公众号文章服务' }),
  rssFeedItems: async () => ({ items: [], diag: [], source: '', reason: '无条目' }),
}
const realCard = require(CARD_P)
const fakeCard = {
  buildCard: (type, name, items) => realCard.buildCard(type, name, items, { probe: false }),
}
const fakeQq = {
  withBotCredential(cred, fn) { ACTIVE.binds.push(Object.assign({}, cred)); return fn() },
  currentCred() { return Object.assign({}, ACTIVE.cur) },
  async sendGroupMessage(id, opts) {
    ACTIVE.sends.push({ id: id, opts: opts })
    return ACTIVE.result || { ok: true, configured: true, data: { message_id: 'msg_real' } }
  },
  async sendChannelMessage(id, opts) { return this.sendGroupMessage(id, opts) },
}
const common = require(COMMON_P)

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
  vm.runInNewContext(cursorCode, sandbox(cm, () => { throw new Error('subCursor 不应有依赖') }), { filename: 'subCursor.js' })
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

/* ── 假库 ── */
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
  find(q) {
    const rows = this.docs.filter(d => match(d, q))
    return { toArray: async () => rows.map(d => Object.assign({}, d)) }
  }
  async findOne(q) { const r = await this.find(q).toArray(); return r[0] || null }
  async updateOne(q, upd) {
    const doc = this.docs.filter(d => match(d, q))[0]
    if (!doc) return { matched: 0 }
    if (upd && upd.$set) Object.assign(doc, upd.$set)
    if (upd && upd.$inc) for (const k in upd.$inc) doc[k] = (Number(doc[k]) || 0) + upd.$inc[k]
    return { matched: 1 }
  }
  async insertOne(d) { this.docs.push(Object.assign({}, d)); return { inserted: 1 } }
  async deleteOne(q) { const i = this.docs.findIndex(d => match(d, q)); if (i >= 0) this.docs.splice(i, 1); return { deleted: 1 } }
  async countDocuments(q) { return (await this.find(q).toArray()).length }
}
const BOTS = [{ _id: 'b1', appId: 'app_real', botAppId: 'app_real', appSecret: 'sec_real', isActive: true }]
function mkRec(patch) {
  return Object.assign({
    _id: 'sub_a', botAppId: 'app_real', type: 'bilibili', uid: '123', name: '海蒂的花园',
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
const titlesSent = () => ACTIVE.sends.map(s => String((s.opts && s.opts.markdown) || (s.opts && s.opts.content) || '')).join('\n')
// 🚨 每轮必须真实推进时间：scanFeeds 有 checkIntervalMin 节流，
//    若每轮都传同一个 NOW，第 2 轮起全被 skipped ⇒ 「0 条下发」是假绿。
function nextNow() { TICK++; return NOW + TICK * 10 * 60000 }
async function scan(world, recs, opts) {
  const coll = mkDb(recs)
  const out = await world.sub.scanFeeds(coll, Object.assign({ now: nextNow(), dryRun: false }, opts || {}))
  const back = await coll('subscribe_sources').findOne({ _id: 'sub_a' })
  return { out, back, coll, sends: ACTIVE.sends.slice() }
}

/* ── B. vm 真跑 subCursor 纯函数 ── */
section('B. 真跑判真源：首次 / 乱序历史 / 重复 / 新内容')
const C = W.cursor
ok('B1 首次订阅（无基线）freshItems 返回空数组 —— 一条历史都不推',
  JSON.stringify(C.freshItems(HIST, {})) === '[]')
const bp = C.baselinePatch({}, HIST, NOW)
ok('B2 基线把整批 8 条都记入 seenIds（不是只记 1 条），水位取批次最大 ts',
  bp.seenIds.filter(k => /^id:h\d$/.test(k)).length === 8 &&
  bp.lastPushTs === Math.min(Math.max.apply(null, HIST.map(x => x.ts)), NOW),
  JSON.stringify({ n: bp.seenIds.length, w: bp.lastPushTs }))
const recAfterBase = Object.assign({}, mkRec(), bp)
ok('B3 重复触发：基线后再抓同样 8 条 → 0 条新增', C.freshItems(HIST, recAfterBase).length === 0)
ok('B4 乱序不敏感：把 8 条顺序反转 / 洗牌，仍是 0 条新增',
  C.freshItems(HIST.slice().reverse(), recAfterBase).length === 0 &&
  C.freshItems([HIST[3], HIST[0], HIST[7], HIST[2], HIST[5]], recAfterBase).length === 0)
ok('B5 新内容及时：追加 1 条更新视频 → 恰好 1 条，且就是那条', (() => {
  const f = C.freshItems(HIST.concat([NEW1]), recAfterBase)
  return f.length === 1 && f[0].id === 'n1'
})())
ok('B6 新→旧排序：同时来 2 条新内容，fresh[0] 是较新的那条（游标不会倒退）', (() => {
  const f = C.freshItems([NEW1].concat(HIST, [NEW2]), recAfterBase)
  return f.length === 2 && f[0].id === 'n2' && f[1].id === 'n1'
})())
// 模拟源 id 不稳定：8 条历史全部换 id / 换 url / 换标题，但 ts 不变
const REID = HIST.map((h, i) => ({ id: 'x' + i, title: '改标题' + i, url: 'https://x/' + i, ts: h.ts, kind: '视频' }))
ok('B7 仅靠时间水位也能挡住「换了全部指纹」的历史归档（旧游标必然全量误推）',
  C.freshItems(REID, recAfterBase).length === 0)
const ZERO = HIST.concat([{ id: 'z0', title: '无时间的历史条目', url: 'https://mp.weixin.qq.com/s/z0', ts: 0 }])
const recZero = Object.assign({}, mkRec(), C.baselinePatch({}, ZERO, NOW))
ok('B8 ts=0 的历史条目靠指纹去重（水位对它无效，仍 0 条新增）',
  C.freshItems(ZERO, recZero).length === 0)
const adv = C.advancePatch(recAfterBase, [NEW1, NEW2], NOW)
ok('B9 成功推进：seenIds 合并新条目、水位前进到本批最大 ts、游标取最新一条',
  adv.seenIds.indexOf('id:n1') >= 0 && adv.seenIds.indexOf('id:n2') >= 0 &&
  adv.seenIds.filter(k => /^id:h\d$/.test(k)).length === 8 &&
  adv.lastPushTs === NEW2.ts && adv.lastPushedItemId === 'n2', JSON.stringify(adv).slice(0, 200))
const cl = C.claimPatch(recAfterBase, [NEW1])
ok('B10 汇总入队只认领：seenIds 含新条目，但完全不碰 lastPushTs / lastPushedItemId',
  cl.seenIds.indexOf('id:n1') >= 0 && !('lastPushTs' in cl) && !('lastPushedItemId' in cl))
ok('B11 推进后再抓同样的新内容 → 0 条（成功推送后不重复）',
  C.freshItems(HIST.concat([NEW1, NEW2]), Object.assign({}, recAfterBase, adv)).length === 0)
ok('B12 水位不被未来时间戳污染：clampWater 把 NOW+10 天夹回 NOW',
  C.clampWater(NOW + 10 * 86400000, NOW) === NOW)
ok('B13 老记录兜底：只有 lastPushAt 时水位等于该时刻（升级后历史也不回流）',
  C.waterTs({ lastPushAt: new Date(D(2026, 11, 6, 20, 0)) }) === D(2026, 11, 6, 20, 0))
ok('B14 seenIds 有界：一次塞 500 条后不超上限，且最近的仍在', (() => {
  const many = Array.from({ length: 500 }, (_, i) => ({ id: 'm' + i, title: 't' + i, ts: NOW - i * 1000 }))
  const p = C.baselinePatch({}, many, NOW)
  return p.seenIds.length <= C.SEEN_MAX && p.seenIds.indexOf('id:m0') >= 0
})())

/* ── C. 假 QQ 真跑 scanFeeds：QQ 实际收到什么 ── */
section('C. 真跑定时抓取：首次 / 重复触发 / 新内容 / 失败重试')
;(async () => {
  reset(HIST)
  let r = await scan(W, [mkRec()])
  ok('C1 首次订阅 + 8 条乱序历史 → QQ 收到 0 条，且建立基线（out.baseline=1）',
    r.sends.length === 0 && r.out.baseline === 1 && r.out.pushed === 0 &&
    r.back.seenIds.filter(k => /^id:h\d$/.test(k)).length === 8, JSON.stringify(r.out.details))
  ok('C2 首次不写 pushCount / lastPushAt（建基线不等于推送）',
    (Number(r.back.pushCount) || 0) === 0 && !r.back.lastPushAt)

  const recBase = Object.assign({}, r.back)
  FEED_ITEMS = HIST.slice()
  ACTIVE.sends.length = 0
  r = await scan(W, [recBase])
  ok('C3 重复触发（源一模一样）→ 0 条下发，pushCount 不涨',
    r.sends.length === 0 && r.out.pushed === 0 && (Number(r.back.pushCount) || 0) === 0)

  FEED_ITEMS = HIST.concat([NEW1])
  ACTIVE.sends.length = 0
  r = await scan(W, [r.back])
  const t3 = titlesSent()
  ok('C4 新增 1 条 → QQ 恰好收到 1 条，且只含新标题、不含 8 条历史标题',
    r.sends.length === 1 && r.out.pushed === 1 &&
    /冬季月季修剪/.test(t3) && !/绣球到手养护上岸指南/.test(t3) && !/一口气更新了 8/.test(t3),
    t3.slice(0, 180))
  ok('C5 成功后游标取真正最新一条、水位前进、seenIds 记入 n1',
    String(r.back.lastPushedItemId) === 'n1' && r.back.lastPushTs === NEW1.ts &&
    r.back.seenIds.indexOf('id:n1') >= 0, JSON.stringify({ c: r.back.lastPushedItemId, w: r.back.lastPushTs }))

  FEED_ITEMS = HIST.concat([NEW1])
  ACTIVE.sends.length = 0
  r = await scan(W, [r.back])
  ok('C6 推送成功后再触发同一批 → 0 条（不重复下发）',
    r.sends.length === 0 && r.out.pushed === 0)

  // 失败重试：新内容 + QQ 报错
  reset(HIST)
  let base = await scan(W, [mkRec()])
  FEED_ITEMS = HIST.concat([NEW1])
  ACTIVE.sends.length = 0
  ACTIVE.result = { ok: false, configured: true, error: 'QQ API 500' }
  let rf = await scan(W, [base.back])
  ok('C7 发送失败 → 判新游标 / 水位 / seenIds 三项全部原地不动（零推进）',
    rf.out.failed === 1 && rf.out.pushed === 0 &&
    String(rf.back.lastPushedItemId) === String(base.back.lastPushedItemId) &&
    rf.back.lastPushTs === base.back.lastPushTs &&
    JSON.stringify(rf.back.seenIds) === JSON.stringify(base.back.seenIds),
    JSON.stringify({ c: rf.back.lastPushedItemId, w: rf.back.lastPushTs }))
  ACTIVE.sends.length = 0
  ACTIVE.result = null
  let rr = await scan(W, [rf.back])
  ok('C8 失败重试：恢复后同一批只发 1 条（不遗漏）',
    rr.sends.length === 1 && rr.out.pushed === 1 && /冬季月季修剪/.test(titlesSent()))
  ACTIVE.sends.length = 0
  rr = await scan(W, [rr.back])
  ok('C9 重试成功后再触发 → 0 条（不重复）', rr.sends.length === 0 && rr.out.pushed === 0)

  // 源 id 全变 + 乱序：旧逻辑必然「一口气更新了 8 条」
  FEED_ITEMS = REID.slice().reverse()
  ACTIVE.sends.length = 0
  r = await scan(W, [rr.back])
  ok('C10 历史归档换个 id 再乱序返回 → 仍 0 条（时间水位兜底）',
    r.sends.length === 0 && r.out.pushed === 0, JSON.stringify(r.out.details))

  /* ── D. check_now / digest_send_now / scanDigests 真跑 ── */
  section('D. 真跑立即检查 / 立即汇总 / 到点汇总')
  const USER = { botAppId: 'app_real', uid: 'u1' }
  const call = async (world, action, recs, payload) => {
    const coll = mkDb(recs)
    const res = await world.handlers[action]({ user: USER, payload: payload || {}, coll: coll })
    return { res, coll, back: await coll('subscribe_sources').findOne({ _id: 'sub_a' }), sends: ACTIVE.sends.slice() }
  }
  // 汇总真跑必须用同一个 coll：scanDigests 的 $set 要能被后续 scan 读到，否则是假绿。
  const digest = async (world, rec, opts) => {
    const coll = mkDb([rec])
    const out = await world.sub.scanDigests(coll, Object.assign({ now: NOW, force: true }, opts || {}))
    return { out, back: await coll('subscribe_sources').findOne({ _id: 'sub_a' }), sends: ACTIVE.sends.slice() }
  }

  reset(HIST)
  let d = await call(W, 'subscribe/check_now', [mkRec()], { id: 'sub_a' })
  ok('D1 立即检查·首次订阅 → 0 条下发，回 baseline:true，整批 8 条记入 seenIds',
    d.sends.length === 0 && d.res.ok && d.res.data.baseline === true &&
    d.back.seenIds.filter(k => /^id:h\d$/.test(k)).length === 8, JSON.stringify(d.res).slice(0, 160))

  FEED_ITEMS = HIST.slice()
  ACTIVE.sends.length = 0
  d = await call(W, 'subscribe/check_now', [d.back], { id: 'sub_a' })
  ok('D2 立即检查·重复点击 → added:0、0 条下发',
    d.sends.length === 0 && d.res.ok && d.res.data.added === 0)

  FEED_ITEMS = HIST.concat([NEW1])
  ACTIVE.sends.length = 0
  d = await call(W, 'subscribe/check_now', [d.back], { id: 'sub_a' })
  ok('D3 立即检查·新增 1 条 → 恰好 1 条，且是新内容',
    d.sends.length === 1 && /冬季月季修剪/.test(titlesSent()))

  reset(HIST)
  d = await call(W, 'subscribe/digest_send_now', [mkRec({ digest: true })], { id: 'sub_a' })
  ok('D4 立即汇总·队列空且首次订阅：现场抓到 8 条历史 → 建基线、0 条下发（不把归档当汇总发）',
    d.sends.length === 0 && d.res.ok && d.res.data.baseline === true, JSON.stringify(d.res).slice(0, 160))

  FEED_ITEMS = HIST.slice()
  ACTIVE.sends.length = 0
  d = await call(W, 'subscribe/digest_send_now', [d.back], { id: 'sub_a' })
  ok('D5 立即汇总·重复点击 → pushed:false、0 条下发（不重复）',
    d.sends.length === 0 && d.res.ok && d.res.data.pushed === false, JSON.stringify(d.res).slice(0, 160))

  FEED_ITEMS = HIST.concat([NEW1])
  ACTIVE.sends.length = 0
  d = await call(W, 'subscribe/digest_send_now', [d.back], { id: 'sub_a' })
  const dt = titlesSent()
  ok('D6 立即汇总·现场抓到 1 条新内容 → 只汇总这 1 条，不含历史标题',
    d.sends.length === 1 && /冬季月季修剪/.test(dt) && !/绣球到手养护上岸指南/.test(dt), dt.slice(0, 180))

  // 汇总模式：入队只认领，到点发送成功才推进；发送失败队列保留
  reset(HIST)
  let q = await scan(W, [mkRec({ digest: true, digestHour: 20 })])
  ok('D7 汇总模式首次订阅 → 入队 0 条、0 条下发',
    q.sends.length === 0 && q.back.pendingItems.length === 0)
  FEED_ITEMS = HIST.concat([NEW1])
  ACTIVE.sends.length = 0
  q = await scan(W, [q.back])
  ok('D8 汇总模式遇新内容 → 只入队 1 条，且此刻不下发',
    q.sends.length === 0 && q.back.pendingItems.length === 1 &&
    q.back.pendingItems[0].id === 'n1' && q.out.queued === 1)
  ACTIVE.sends.length = 0
  const dg = await digest(W, q.back)
  ok('D9 到点汇总 force 发送成功（sent=1），成功后才清队列并推进水位',
    dg.out.sent === 1 && dg.sends.length === 1 && dg.back.pendingItems.length === 0 &&
    dg.back.lastPushTs === NEW1.ts, JSON.stringify(dg.out.details))

  // D10：真实线上故障复现——96 条启用订阅、每轮只扫 60 条，新订阅排在库尾。
  // 旧实现按自然顺序 slice ⇒ 末尾订阅永远不被抓取，界面一直「等待首次抓取」。
  const FAIR_RECS = Array.from({ length: 60 }, function (_, i) {
    return mkRec({ _id: 'old_' + i, lastCheckedAt: new Date(NOW - 60000), name: '老订阅' + i })
  }).concat([mkRec({ _id: 'sub_a', lastCheckedAt: 0, createdAt: new Date(NOW), name: '新订阅' })])
  reset(HIST)
  const fairColl = mkDb(FAIR_RECS)
  const fairOut = await W.sub.scanFeeds(fairColl, { now: NOW })
  const fairBack = await fairColl('subscribe_sources').findOne({ _id: 'sub_a' })
  ok('D10 60 条近期已检查订阅排在库前时，库尾首次订阅仍被抓取并建立基线',
    fairOut.scanned === 61 && fairOut.baseline === 1 && !!fairBack.lastCheckedAt &&
    fairOut.details.some(function (x) { return x.id === 'sub_a' && x.baseline === true }),
    JSON.stringify({ scanned: fairOut.scanned, baseline: fairOut.baseline, checked: !!fairBack.lastCheckedAt }))

  /* ── E. 变异翻红：每组都必须让判据失效 ── */
  section('E. 变异测试（源码 / 真跑双判据，必须翻红）')
  function mutate(src, from, to, label) {
    const out = src.replace(from, to)
    ok('M0 替换生效自证 · ' + label, out !== src)
    return out
  }
  // 纯函数级探针
  const histZeroSeen = C.freshItems(ZERO, recZero).length           // 正常 0
  const reidFresh = C.freshItems(REID, recAfterBase).length          // 正常 0
  const firstFresh = C.freshItems(HIST, {}).length                   // 正常 0

  const m1 = mutate(CURSOR_SRC, 'if (keys.some(function (k) { return !!seen[k] })) continue', 'if (false) continue', 'M1 删指纹判据')
  const w1 = buildWorld(m1, SUB_SRC)
  ok('M1 删掉「指纹命中跳过」→ ts=0 的历史条目被重复判新（翻红）',
    histZeroSeen === 0 && w1.cursor.freshItems(ZERO, recZero).length > 0)

  const m2 = mutate(CURSOR_SRC, 'if (t && water && t <= water) continue', 'if (false) continue', 'M2 删水位判据')
  const w2 = buildWorld(m2, SUB_SRC)
  ok('M2 删掉「早于水位判历史」→ 换 id 的历史归档被判新（翻红）',
    reidFresh === 0 && w2.cursor.freshItems(REID, recAfterBase).length === 8)

  const m3 = mutate(CURSOR_SRC, 'seenIds: mergeSeen(rec, sorted),\n    lastPushTs: clampWater(top || t, t)',
    'seenIds: mergeSeen(rec, sorted.slice(0, 1)),\n    lastPushTs: clampWater(top || t, t)', 'M3 基线只记 1 条')
  const w3 = buildWorld(m3, SUB_SRC)
  const rec3 = Object.assign({}, mkRec(), w3.cursor.baselinePatch({}, ZERO, NOW))
  ok('M3 首次基线只记 1 条 → 其余历史（含 ts=0）漏网（翻红）',
    histZeroSeen === 0 && w3.cursor.freshItems(ZERO, rec3).length > 0)

  const m4 = mutate(CURSOR_SRC, 'if (!hasBaseline(rec)) return []', 'if (false) return []', 'M4 取消首次基线')
  const w4 = buildWorld(m4, SUB_SRC)
  ok('M4 取消「首次订阅不回溯」→ 8 条历史全被判新（翻红）',
    firstFresh === 0 && w4.cursor.freshItems(HIST, {}).length === 8)

  const m5 = mutate(CURSOR_SRC, 'return Math.min(v, n)', 'return v', 'M5 水位允许超前')
  const w5 = buildWorld(m5, SUB_SRC)
  const futureTs = NOW + 10 * 86400000
  ok('M5 允许水位超前 → 未来时间戳把后续正常新内容挡死（翻红）', (() => {
    const p = w5.cursor.advancePatch(recAfterBase, [{ id: 'f', ts: futureTs }], NOW)
    const rec = Object.assign({}, recAfterBase, p)
    const good = C.freshItems([{ id: 'g', ts: NOW + 86400000, title: '后来新内容' }], recAfterBase)
    const blocked = w5.cursor.freshItems([{ id: 'g', ts: NOW + 86400000, title: '后来新内容' }], rec)
    return good.length === 1 && blocked.length === 0
  })())

  const m6 = mutate(CURSOR_SRC,
    'return {\n    seenIds: mergeSeen(rec, sorted),\n    lastPushTs: clampWater(nextWater, now),',
    'return {\n    seenIds: (rec && rec.seenIds) || [],\n    lastPushTs: clampWater(nextWater, now),', 'M6 成功推进不记指纹')
  const w6 = buildWorld(m6, SUB_SRC)
  // ts=0 的条目不受时间水位约束：正常版把 url/title 辅助指纹一并记住，源换个 id 也认得出；
  // 变异版只剩 lastPushedItemId 那一枚 id ⇒ 换个 id 就当新内容重复下发。
  const SAME = { id: 'p1', title: '同文换 id', url: 'https://mp.weixin.qq.com/s/same', ts: 0 }
  const SAME_REID = { id: 'p2', title: '同文换 id', url: 'https://mp.weixin.qq.com/s/same', ts: 0 }
  const p6 = w6.cursor.advancePatch(recAfterBase, [SAME], NOW)
  const p6ok = C.advancePatch(recAfterBase, [SAME], NOW)
  ok('M6 advancePatch 不合并 seenIds → 推过的内容换个 id 又被判新（翻红）',
    p6ok.seenIds.indexOf('title:同文换 id') >= 0 && p6.seenIds.indexOf('title:同文换 id') < 0 &&
    C.freshItems([SAME_REID], Object.assign({}, recAfterBase, p6ok)).length === 0 &&
    w6.cursor.freshItems([SAME_REID], Object.assign({}, recAfterBase, p6)).length === 1)

  // 集成级变异：真跑 scanFeeds / action，断言 QQ 实际下发条数被改变。
  // 防御纵深：只删掉 SUB 层「首次建基线」分支并不会刷屏，因为判真源 freshItems 自带
  // hasBaseline 判空兜底；要真正翻红必须打到判真源的基线判据本身。
  const m7sub = mutate(SUB_SRC,
    '    if (!subCursor.hasBaseline(rec)) {\n      await coll(COL_SUB).updateOne({ _id: rec._id }, {',
    '    if (false) {\n      await coll(COL_SUB).updateOne({ _id: rec._id }, {', 'M7a 去掉定时抓取的基线分支')
  const w7sub = buildWorld(CURSOR_SRC, m7sub)
  reset(HIST)
  const r7sub = await scan(w7sub, [mkRec()])
  ok('M7a 只删 SUB 层基线分支 → 仍 0 条（判真源基线判空兜底，防御纵深）',
    r7sub.sends.length === 0 && r7sub.out.pushed === 0, 'sends=' + r7sub.sends.length)

  const m7 = mutate(CURSOR_SRC,
    "  return !!(String(r.lastPushedItemId || '').trim() || r.lastBaselineAt ||",
    "  return true || !!(String(r.lastPushedItemId || '').trim() || r.lastBaselineAt ||", 'M7 首次订阅被误判为老订阅')
  const w7 = buildWorld(m7, SUB_SRC)
  reset(HIST)
  const r7 = await scan(w7, [mkRec()])
  ok('M7 首次订阅被当成老订阅（基线判据失效）→ 8 条历史整页刷屏（真跑翻红）',
    r7.sends.length > 0 && r7.out.pushed > 0, 'sends=' + r7.sends.length)

  const m8 = mutate(SUB_SRC, 'items = subCursor.freshItems(live, rec)', 'items = live', 'M8 汇总现场抓取不判新')
  const w8 = buildWorld(CURSOR_SRC, m8)
  reset(HIST)
  const d8 = await call(w8, 'subscribe/digest_send_now', [Object.assign({}, mkRec({ digest: true }), C.baselinePatch({}, HIST, NOW))], { id: 'sub_a' })
  ok('M8 digest_send_now 现场抓取不判新 → 8 条历史被当汇总发出（真跑翻红）',
    d8.sends.length === 1 && /一口气|绣球到手养护上岸指南/.test(titlesSent()), titlesSent().slice(0, 160))

  const m9 = mutate(SUB_SRC, 'items.length ? subCursor.advancePatch(rec, items, nowMs) : {}', '{}', 'M9 到点汇总不推进')
  const w9 = buildWorld(CURSOR_SRC, m9)
  // 换皮历史归档：发布时间晚于「基线水位」、早于「本批成功推进后的水位」，且指纹全新。
  // 正常版靠推进后的水位挡住；变异版水位停在基线 ⇒ 重新入队，历史又会被汇总发出去。
  const ARCH = { id: 'arch', title: '换皮历史归档', url: 'https://x/arch', ts: D(2026, 3, 1, 9, 0) }
  async function runDigestThenRescan(world) {
    reset(HIST.concat([NEW1]))
    const q = await scan(world, [Object.assign({}, mkRec({ digest: true }), C.baselinePatch({}, HIST, NOW))])
    ACTIVE.sends.length = 0
    const dg = await digest(world, q.back)
    FEED_ITEMS = HIST.concat([NEW1, ARCH])
    ACTIVE.sends.length = 0
    const again = await scan(world, [dg.back])
    return { q, dg, again }
  }
  const n9 = await runDigestThenRescan(W)
  const v9 = await runDigestThenRescan(w9)
  ok('M9 到点汇总不推进水位 → 换皮历史归档被重新入队（真跑翻红）',
    n9.dg.out.sent === 1 && n9.again.out.queued === 0 &&
    v9.dg.out.sent === 1 && v9.again.out.queued === 1,
    'normal=' + n9.again.out.queued + ' mutated=' + v9.again.out.queued)

  const m10 = mutate(SUB_SRC,
    '          pushFailCount: (Number(rec.pushFailCount) || 0) + 1, updateTime: now,\n        },\n      })\n      out.failed++',
    '          pushFailCount: (Number(rec.pushFailCount) || 0) + 1, updateTime: now,\n          seenIds: subCursor.advancePatch(rec, fresh, nowMs).seenIds,\n          lastPushTs: subCursor.advancePatch(rec, fresh, nowMs).lastPushTs,\n        },\n      })\n      out.failed++', 'M10 失败分支推进游标')
  const w10 = buildWorld(CURSOR_SRC, m10)
  reset(HIST)
  const b10 = await scan(w10, [mkRec()])
  FEED_ITEMS = HIST.concat([NEW1])
  ACTIVE.sends.length = 0
  ACTIVE.result = { ok: false, configured: true, error: 'QQ API 500' }
  const f10 = await scan(w10, [b10.back])
  ok('M10 失败分支偷偷推进游标 → 消息永久丢失（真跑翻红）',
    f10.back.seenIds.indexOf('id:n1') >= 0 || String(f10.back.lastPushedItemId) === 'n1',
    'seen=' + JSON.stringify(f10.back.seenIds) + ' cursor=' + f10.back.lastPushedItemId)

  const m11 = mutate(SUB_SRC, 'return subCursor.freshItems(items, rec)',
    "  const out = []\n  for (const it of (items || [])) {\n    if (!it || !it.id) continue\n    if (String(it.id) === String((rec && rec.lastPushedItemId) || '')) break\n    out.push(it)\n  }\n  return out", 'M11 退回位置游标')
  const w11 = buildWorld(CURSOR_SRC, m11)
  reset(REID.slice().reverse())
  const b11 = await scan(w11, [Object.assign({}, mkRec(), C.baselinePatch({}, HIST, NOW))])
  ok('M11 退回「按位置 break」→ 换 id 的乱序历史被整页重推（真跑翻红）',
    b11.sends.length > 0 && b11.out.pushed > 0, 'sends=' + b11.sends.length)

  // 🚨 该行在 check_now 与 scanFeeds 里逐字相同，必须用 _id: rec._id 的上下文精确定位到
  //    scanFeeds 那一处，否则 replace 只改到 check_now ⇒ 真跑没被变异 ⇒ 假绿。
  const m12 = mutate(SUB_SRC,
    'await coll(COL_SUB).updateOne({ _id: rec._id }, {\n        $set: Object.assign({ pendingItems: queue, updateTime: now }, subCursor.claimPatch(rec, fresh)),',
    'await coll(COL_SUB).updateOne({ _id: rec._id }, {\n        $set: { pendingItems: queue, updateTime: now },', 'M12 汇总入队不认领')
  const w12 = buildWorld(CURSOR_SRC, m12)
  async function runQueueTwice(world) {
    reset(HIST.concat([NEW1]))
    const a = await scan(world, [Object.assign({}, mkRec({ digest: true }), C.baselinePatch({}, HIST, NOW))])
    ACTIVE.sends.length = 0
    const b = await scan(world, [a.back])
    return { a, b }
  }
  const n12 = await runQueueTwice(W)
  const v12 = await runQueueTwice(w12)
  ok('M12 汇总入队不认领指纹 → 第 2 轮重复入队（真跑翻红）',
    n12.a.out.queued === 1 && n12.b.out.queued === 0 &&
    v12.a.out.queued === 1 && v12.b.out.queued === 1,
    'normal=' + n12.b.out.queued + ' mutated=' + v12.b.out.queued)

  const m13 = mutate(SUB_SRC,
    'rows.sort(function (a, b) { return (checkedAtOf(a) - checkedAtOf(b)) || (createdAtOf(a) - createdAtOf(b)) })',
    'rows.sort(function (a, b) { return 0 })', 'M13 取消检查时间排序')
  const w13 = buildWorld(CURSOR_SRC, m13)
  reset(HIST)
  const unfairColl = mkDb(FAIR_RECS)
  const unfairOut = await w13.sub.scanFeeds(unfairColl, { now: NOW })
  const unfairBack = await unfairColl('subscribe_sources').findOne({ _id: 'sub_a' })
  ok('M13 取消按检查时间排序 → 库尾首次订阅被 60 条老订阅挤掉（真跑翻红）',
    fairOut.baseline === 1 && unfairOut.baseline === 0 && !unfairBack.lastCheckedAt,
    'normal=' + fairOut.baseline + ' mutated=' + unfairOut.baseline)

  console.log('\n========================================')
  console.log('结果：' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) { console.log('失败项：\n  - ' + bad.join('\n  - ')); process.exitCode = 1 }
})().catch(e => {
  console.error('守卫自身异常：', e && e.stack)
  process.exitCode = 1
})
