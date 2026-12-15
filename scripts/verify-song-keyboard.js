#!/usr/bin/env node
/**
 * scripts/verify-song-keyboard.js
 *
 * 点歌候选键盘「整齐度」定点断言（可复跑；退出码非 0 = 有异常）。
 *
 * 为什么要这么写：group_tools.js 是工厂函数（module.exports = function(db, _, opts)），
 * 所以可以注入「桩 db（含真实内存存储）+ 桩 callApi + 真实形态的 kbBtn」，
 * 然后调用**真实 dispatcher**，拿到真实的 {content, keyboard} 做断言 ——
 * 这比 grep / 读代码强得多，能把「5 列 2 行、每行 ≤5、总行 ≤5、翻页按钮整行、
 * 翻页后绝对序号不漂移」这些几何与语义一起证死。
 *
 * 覆盖的平台硬约束（bot.q.qq.com/wiki → 消息按钮）：
 *   · content.rows 最多 5 行
 *   · 每行 buttons 最多 5 个
 *
 * 用法：node scripts/verify-song-keyboard.js
 */

const path = require('path')
const fs = require('fs')

const ROOT = path.resolve(__dirname, '..')
const GROUP_TOOLS = path.join(ROOT, 'cloudfunctions', 'qq-bot-webhook', 'group_tools.js')
const SCHEDULER = path.join(ROOT, 'cloudfunctions', 'qq-bot-scheduler', 'index.js')
const API_INDEX = path.join(ROOT, 'cloudfunctions', 'qq-bot-api', 'index.js')

let pass = 0
let fail = 0
const failures = []

function ok(cond, label, extra) {
  if (cond) { pass++; return true }
  fail++
  failures.push(label + (extra ? '  → ' + extra : ''))
  return false
}
function eq(actual, expected, label) {
  return ok(actual === expected, label, '期望 ' + JSON.stringify(expected) + '，实际 ' + JSON.stringify(actual))
}
// 从源码里按「函数签名 → 大括号配对」截出函数体。
// 用途：把断言锁在 jobSongConsume **内部**，避免全文扫描时被别处（图片/视频）的 sendGroupMedia 掩护。
// 调用方必须先自证截取结果长度合理（正则/配对写错会返回 ''，断言会 100% 恒真）。
function _sliceFn(src, signature) {
  const i = src.indexOf(signature)
  if (i < 0) return ''
  const start = src.indexOf('{', i + signature.length)
  if (start < 0) return ''
  let depth = 0
  for (let p = start; p < src.length; p++) {
    const c = src[p]
    if (c === '{') depth++
    else if (c === '}') { depth--; if (depth === 0) return src.slice(i, p + 1) }
  }
  return ''
}

// ─────────────────────────────────────────────────────────────
// 桩件：命令算子 / 内存版 db / callApi
// ─────────────────────────────────────────────────────────────

// db.command（本项目聚合受限，只用等值 + 少量算子；这里给广义代理即可）
const CMD = new Proxy({}, {
  get: () => (...args) => ({ __cmd: args })
})

function clone(v) {
  if (v instanceof Date) return new Date(v.getTime())
  if (Array.isArray(v)) return v.map(clone)
  if (v && typeof v === 'object') {
    const o = {}
    for (const k of Object.keys(v)) o[k] = clone(v[k])
    return o
  }
  return v
}
function matchOne(doc, cond) {
  if (!cond || typeof cond !== 'object') return true
  return Object.keys(cond).every((k) => {
    const want = cond[k]
    const got = doc[k]
    if (want && typeof want === 'object' && want.__cmd) return true   // 算子条件一律放行（本测试不依赖）
    return JSON.stringify(got) === JSON.stringify(want)
  })
}

let store = {}
function makeDb() {
  function queryOf(col, cond) {
    let limitN = Infinity
    const api = {
      where(c) { return queryOf(col, Object.assign({}, cond, c)) },
      orderBy() { return api },
      skip() { return api },
      field() { return api },
      limit(n) { limitN = n; return api },
      async get() {
        const rows = (store[col] || []).filter((d) => matchOne(d, cond)).slice(0, limitN)
        return { data: rows.map(clone) }
      },
      async count() { return { total: (store[col] || []).filter((d) => matchOne(d, cond)).length } },
      async remove() {
        const keep = (store[col] || []).filter((d) => !matchOne(d, cond))
        const removed = (store[col] || []).length - keep.length
        store[col] = keep
        return { stats: { removed } }
      },
      async add({ data }) {
        store[col] = store[col] || []
        const _id = 'stub_' + (store[col].length + 1) + '_' + Math.random().toString(36).slice(2, 8)
        store[col].push(Object.assign({ _id }, clone(data)))
        return { _id }
      },
      doc(id) {
        return {
          async get() { return { data: (store[col] || []).find((d) => d._id === id) || null } },
          async update({ data }) {
            const row = (store[col] || []).find((d) => d._id === id)
            if (row) Object.assign(row, clone(data))
            return { stats: { updated: row ? 1 : 0 } }
          },
          async set({ data }) {
            store[col] = (store[col] || []).filter((d) => d._id !== id)
            store[col].push(Object.assign({ _id: id }, clone(data)))
            return {}
          },
          async remove() {
            store[col] = (store[col] || []).filter((d) => d._id !== id)
            return {}
          }
        }
      }
    }
    return api
  }
  return {
    command: CMD,
    collection: (col) => queryOf(col, {}),
    async createCollection(col) { store[col] = store[col] || []; return {} },
    async collectionExists() { return true },
    serverDate: () => new Date(),
    RegExp: (o) => o
  }
}

// 与 index.js 的 _kbBtn 保持同形（id / render_data / action），保证断言读的是真实契约
let _seq = 0
function kbBtn(label, data, enter) {
  _seq += 1
  return {
    id: 'kb_btn_' + _seq,
    render_data: { label: label, visited_label: label, style: 1 },
    action: {
      type: 2,
      permission: { type: 2 },
      data: String(data),
      enter: enter !== false,
      click_limit: 10,
      reply: true,
      at_bot_show_channel_list: false,
      unsupport_tips: '请升级QQ客户端'
    }
  }
}

const SONG_CACHE = 'song_search_cache'
let capturedAdds = []       // song/add 收到的 payload
let capturedSearches = []   // music/search 收到的 payload
function makeCallApi(getList) {
  return async (route, payload) => {
    if (route === 'music/search') {
      capturedSearches.push(payload)
      return { ok: true, data: { list: getList() } }
    }
    if (route === 'song/add') { capturedAdds.push(payload); return { ok: true, data: { queueAhead: 0 } } }
    return { ok: false, message: 'stub 未实现：' + route }
  }
}

// ─────────────────────────────────────────────────────────────
// 断言辅助
// ─────────────────────────────────────────────────────────────
function rowsOf(card) {
  return (card && card.keyboard && card.keyboard.content && card.keyboard.content.rows) || []
}
function labels(row) { return row.buttons.map((b) => b.render_data.label) }
function datas(row) { return row.buttons.map((b) => b.action.data) }

// 键盘通用合法性（对每一张产出的卡都跑）
function assertKeyboardLegal(card, tag) {
  const rows = rowsOf(card)
  ok(rows.length >= 1, tag + '：至少 1 行按钮')
  ok(rows.length <= 5, tag + '：总行数 ≤5（官方硬约束）', '实际 ' + rows.length)
  rows.forEach((r, i) => {
    ok(Array.isArray(r.buttons) && r.buttons.length >= 1, tag + '：第 ' + (i + 1) + ' 行非空')
    ok(r.buttons.length <= 5, tag + '：第 ' + (i + 1) + ' 行按钮 ≤5（官方硬约束）', '实际 ' + r.buttons.length)
    r.buttons.forEach((b) => {
      ok(!!(b.render_data && b.render_data.label), tag + '：按钮有 label')
      ok(b.action.type === 2, tag + '：按钮为指令按钮 type=2')
      ok(!!b.action.data, tag + '：按钮有 action.data')
    })
  })
  const ids = rows.reduce((a, r) => a.concat(r.buttons.map((b) => b.id)), [])
  eq(new Set(ids).size, ids.length, tag + '：按钮 id 全局唯一')
  ok(String(card.content || '').length > 0, tag + '：content 非空')
}

// 序号行断言：从 from 起，按 5 列排，labels 与 data 必须连续且绝对
function assertNumberRows(rows, from, count, tag) {
  const expectRows = Math.ceil(count / 5)
  ok(rows.length >= expectRows, tag + '：序号行数 ≥' + expectRows, '实际 ' + rows.length)
  const flat = []
  for (let i = 0; i < expectRows; i++) flat.push(rows[i])
  flat.forEach((r, i) => {
    const size = Math.min(5, count - i * 5)
    eq(r.buttons.length, size, tag + '：第 ' + (i + 1) + ' 行按钮数')
  })
  const nums = flat.reduce((a, r) => a.concat(labels(r)), [])
  const wantNums = []
  const wantDatas = []
  for (let i = 0; i < count; i++) { wantNums.push(String(from + i)); wantDatas.push('选歌 ' + (from + i)) }
  eq(nums.join(','), wantNums.join(','), tag + '：序号 label 连续且绝对')
  const ds = flat.reduce((a, r) => a.concat(datas(r)), [])
  eq(ds.join(','), wantDatas.join(','), tag + '：序号按钮 data 正确')
}

// 找翻页行（含「上一页/下一页」的行）
function pagerRow(card) {
  return rowsOf(card).find((r) => labels(r).some((l) => /上一页|下一页/.test(l))) || null
}

// ─────────────────────────────────────────────────────────────
// 主流程
// ─────────────────────────────────────────────────────────────
// durOf(i) 可给每首注入时长（秒）；不给则为 0 = 「时长未知」（线上旧缓存行的真实情形）
function makeSongs(n, durOf) {
  const out = []
  for (let i = 1; i <= n; i++) out.push({
    songId: 'sid_' + i, songName: '歌曲' + i, singer: '歌手' + i,
    duration: durOf ? (Number(durOf(i)) || 0) : 0
  })
  return out
}

async function run() {
  console.log('=== 点歌候选键盘定点断言 ===\n')

  let songs = makeSongs(20)
  const mod = require(GROUP_TOOLS)
  const g = mod(makeDb(), CMD, { kbBtn: kbBtn, callApi: makeCallApi(() => songs) })

  const ctx = {
    scene: 'group',
    targetId: 'B39894C15EA4E4267C105A20DDA42F29',
    userKey: 'STUB_OPENID_A',
    botAppId: '1903406947',
    nickname: '测试者'
  }

  // ── 场景 1：20 首 → 第 1 页 ──
  capturedSearches = []
  const card1 = await g.dispatch('点歌 晴天', ctx)
  ok(card1 && typeof card1 === 'object' && card1.keyboard, 'S1：点歌返回带键盘的卡片')
  eq(capturedSearches.length, 1, 'S1：发起 1 次音乐搜索')
  if (capturedSearches[0]) {
    eq(capturedSearches[0].keyword, '晴天', 'S1：搜索关键词透传')
    eq(capturedSearches[0].limit, 20, 'S1：搜索 limit = SONG_PICK_TOTAL(20)')
    eq(capturedSearches[0].merge, true, 'S1：开启多源合并（单源只回 9 条，凑不满一页）')
  }
  assertKeyboardLegal(card1, 'S1')
  const rows1 = rowsOf(card1)
  assertNumberRows(rows1, 1, 10, 'S1')
  const pg1 = pagerRow(card1)
  ok(!!pg1, 'S1：存在翻页行')
  if (pg1) {
    eq(pg1.buttons.length, 1, 'S1：第 1 页翻页行只有「下一页」→ 单按钮整行铺满（对齐参考图）')
    ok(/下一页/.test(labels(pg1)[0]), 'S1：翻页按钮文案含「下一页」')
    eq(datas(pg1)[0], '翻页 2', 'S1：下一页 data 指向第 2 页')
  }
  ok(/第 1\/2 页/.test(card1.content), 'S1：content 标注页码 1/2')
  ok(/tips：点击序号点歌/.test(card1.content), 'S1：content 带 tips 行')
  ok(/30 分钟内有效/.test(card1.content), 'S1：content 标注有效期 30 分钟（本轮由 5 分钟放宽）')
  ok(/1\. 歌曲1 - 歌手1/.test(card1.content), 'S1：content 列出本页歌曲')
  ok(!/11\. 歌曲11/.test(card1.content), 'S1：content 不泄漏第 2 页歌曲')
  eq(labels(rows1[0]).join(','), '1,2,3,4,5', 'S1：第一行 = 1~5（5 列）')
  eq(labels(rows1[1]).join(','), '6,7,8,9,10', 'S1：第二行 = 6~10（5 列）')

  // ── 场景 2：20 首 → 第 2 页（翻页按钮走真实 dispatcher） ──
  const card2 = await g.dispatch('翻页 2', ctx)
  ok(card2 && card2.keyboard, 'S2：翻页返回带键盘的卡片')
  assertKeyboardLegal(card2, 'S2')
  const rows2 = rowsOf(card2)
  assertNumberRows(rows2, 11, 10, 'S2')
  const pg2 = pagerRow(card2)
  ok(!!pg2, 'S2：存在翻页行')
  if (pg2) {
    eq(pg2.buttons.length, 1, 'S2：末页只回「上一页」→ 单按钮整行')
    eq(datas(pg2)[0], '翻页 1', 'S2：上一页 data 指回第 1 页')
  }
  ok(/第 2\/2 页/.test(card2.content), 'S2：content 标注页码 2/2')
  ok(/20\. 歌曲20/.test(card2.content), 'S2：content 列出末页歌曲')

  // ── 场景 3：越界页码 ──
  const card3 = await g.dispatch('翻页 3', ctx)
  ok(typeof card3 === 'string' && /只有 2 页/.test(card3), 'S3：越界页码给出「只有 2 页」提示')

  // ── 场景 4：绝对序号不漂移（第 2 页的「选歌 12」必须入队第 12 首） ──
  capturedAdds = []
  const pick = await g.dispatch('选歌 12', ctx)
  ok(typeof pick === 'string' && /已入队/.test(pick), 'S4：「选歌 12」入队成功')
  eq(capturedAdds.length, 1, 'S4：song/add 被调用 1 次')
  if (capturedAdds[0]) {
    eq(capturedAdds[0].songName, '歌曲12', 'S4：跨页后绝对序号未漂移（12 → 歌曲12）')
    eq(capturedAdds[0].songId, 'sid_12', 'S4：携带精确 songId（避免同名错版）')
  }

  // ── 场景 5：13 首 → 两页，末页只有 3 个序号 ──
  songs = makeSongs(13)
  const c5a = await g.dispatch('点歌 测试', ctx)
  assertKeyboardLegal(c5a, 'S5a')
  assertNumberRows(rowsOf(c5a), 1, 10, 'S5a')
  const c5b = await g.dispatch('翻页 2', ctx)
  assertKeyboardLegal(c5b, 'S5b')
  const rows5b = rowsOf(c5b)
  eq(rows5b[0].buttons.length, 3, 'S5b：末页序号行只有 3 个（11~13）')
  eq(labels(rows5b[0]).join(','), '11,12,13', 'S5b：末页序号 = 11~13')

  // ── 场景 6：正好 10 首 → 单页、无翻页行（不出现多余按钮） ──
  songs = makeSongs(10)
  const c6 = await g.dispatch('点歌 测试', ctx)
  assertKeyboardLegal(c6, 'S6')
  const rows6 = rowsOf(c6)
  eq(rows6.length, 3, 'S6：10 首 = 2 行序号 + 1 行导航（无翻页行）')
  assertNumberRows(rows6, 1, 10, 'S6')
  eq(pagerRow(c6), null, 'S6：单页不渲染翻页行')
  ok(!/第 1\/1 页/.test(c6.content), 'S6：单页不显示页码后缀')

  // ── 场景 7：3 首 → 一行排 3 个，不参差（也不翻页） ──
  songs = makeSongs(3)
  const c7 = await g.dispatch('点歌 测试', ctx)
  assertKeyboardLegal(c7, 'S7')
  const rows7 = rowsOf(c7)
  eq(rows7[0].buttons.length, 3, 'S7：3 首时序号行 = 1 行 3 个')
  eq(pagerRow(c7), null, 'S7：无翻页行')

  // ── 场景 8：裸数字选歌（既有路径）仍然可用 ──
  songs = makeSongs(20)
  await g.dispatch('点歌 测试', ctx)
  capturedAdds = []
  const bare = await g.dispatch('15', ctx)
  ok(typeof bare === 'string' && /已入队/.test(bare), 'S8：裸数字「15」仍被解释为选歌')
  if (capturedAdds[0]) eq(capturedAdds[0].songName, '歌曲15', 'S8：裸数字 15 → 歌曲15（缓存已扩到 20 首）')

  // ── 场景 9：压根没有列表（别人 / 从没搜过）→ 给可行动指引，且不再甩「已过期」 ──
  capturedAdds = []
  const ctxB = Object.assign({}, ctx, { userKey: 'STUB_OPENID_B' })
  const noList = await g.dispatch('翻页 2', ctxB)
  ok(typeof noList === 'string' && /没有找到可用的候选列表/.test(noList), 'S9：无列表时翻页提示「没有找到可用的候选列表」')
  ok(!/已过期/.test(String(noList)), 'S9：不再使用误导性的「已过期」文案')
  const noList2 = await g.dispatch('选歌 1', ctxB)
  ok(typeof noList2 === 'string' && /没有找到可用的候选列表/.test(noList2), 'S9b：无列表时「选歌 1」同样给出重搜指引')
  eq(capturedAdds.length, 0, 'S9c：无列表时不产生任何入队请求')

  // 时间旅行助手：把「本人那一行」的 searchedAt/expireAt 拨到过去
  function ageCache(userKey, msAgo) {
    const row = (store[SONG_CACHE] || []).find((d) => d.userKey === userKey)
    if (!row) return false
    row.searchedAt = new Date(Date.now() - msAgo)
    row.expireAt = new Date(Date.now() - msAgo + 30 * 60 * 1000)
    return true
  }

  // ── 场景 10：过期但仍在硬上限内 → 仍可按「当时看到的那个序号」选中（本轮核心修复） ──
  songs = makeSongs(20)
  await g.dispatch('点歌 测试', ctx)
  ok(ageCache(ctx.userKey, 93 * 60 * 1000), 'S10：把缓存拨到 93 分钟前')
  capturedAdds = []
  const stalePick = await g.dispatch('选歌 12', ctx)
  ok(typeof stalePick === 'string' && /已入队/.test(stalePick), 'S10：93 分钟前的列表点「选歌 12」仍能入队（旧实现必报「已过期」）')
  ok(/93 分钟前搜的/.test(String(stalePick)), 'S10：诚实标注「这份列表是 93 分钟前搜的」')
  if (capturedAdds[0]) eq(capturedAdds[0].songName, '歌曲12', 'S10：过期未导致序号错位')
  const stalePage = await g.dispatch('翻页 2', ctx)
  ok(stalePage && /第 2\/2 页/.test(stalePage.content), 'S10b：过期后翻页仍可用')
  ok(/93 分钟前搜的/.test(String(stalePage.content)), 'S10c：翻页卡同样带「稍旧」说明')

  // ── 场景 11：超过硬上限（24 小时）→ 明确拒绝，必须重搜 ──
  ok(ageCache(ctx.userKey, 25 * 60 * 60 * 1000), 'S11：把缓存拨到 25 小时前')
  capturedAdds = []
  const tooOld = await g.dispatch('选歌 1', ctx)
  ok(typeof tooOld === 'string' && /25 小时前搜的/.test(tooOld), 'S11：超硬上限时说明「25 小时前搜的」')
  ok(/请重新发送/.test(String(tooOld)), 'S11：超硬上限时引导重新搜索')
  eq(capturedAdds.length, 0, 'S11：超硬上限时拒绝入队（不拿陈年老列表乱点）')

  // ── 场景 12：同一份列表可连点几首（本轮去掉「选完即毁」） ──
  songs = makeSongs(20)
  await g.dispatch('点歌 测试', ctx)
  capturedAdds = []
  const p1 = await g.dispatch('选歌 1', ctx)
  const p2 = await g.dispatch('选歌 2', ctx)
  ok(typeof p1 === 'string' && /已入队/.test(p1), 'S12：第 1 首入队成功')
  ok(typeof p2 === 'string' && /已入队/.test(p2), 'S12：紧接着第 2 首也能入队（旧实现第二首必报「已过期」）')
  eq(capturedAdds.length, 2, 'S12：两次入队请求都发出')
  if (capturedAdds[1]) eq(capturedAdds[1].songName, '歌曲2', 'S12：第二次选中的是第 2 首')

  // ── 场景 13：裸数字闸门保持原严格度（窗口仍 5 分钟，不吃掉其它功能的答案数字） ──
  songs = makeSongs(20)
  await g.dispatch('点歌 测试', ctx)
  ok(ageCache(ctx.userKey, 10 * 60 * 1000), 'S13：把缓存拨到 10 分钟前（已出 5 分钟窗口、但未过期）')
  capturedAdds = []
  await g.dispatch('3', ctx)
  eq(capturedAdds.length, 0, 'S13：出窗口后裸数字不再被解释为选歌')
  capturedAdds = []
  const explicit = await g.dispatch('选歌 3', ctx)
  ok(typeof explicit === 'string' && /已入队/.test(explicit), 'S13b：但显式的「选歌 3」仍然可用')

  // ── 场景 14：旧行兼容（线上存量行没有 searchedAt，须回退用 _updateTime 估龄） ──
  // 这是真实发生的情况：改版前写入的缓存行只有 _updateTime/expireAt，
  // 若估龄失败会退化成 ageMs=0 → 误判「刚搜的」，或反过来把旧行当超期拒绝。
  songs = makeSongs(20)
  await g.dispatch('点歌 测试', ctx)
  {
    const row = (store[SONG_CACHE] || []).find((d) => d.userKey === ctx.userKey)
    ok(!!row, 'S14：找到本人缓存行')
    delete row.searchedAt                                        // 模拟改版前的旧行
    row._updateTime = new Date(Date.now() - 110 * 60 * 1000)      // 110 分钟前搜的
    row.expireAt = new Date(Date.now() - 110 * 60 * 1000 + 30 * 60 * 1000)
  }
  capturedAdds = []
  const legacy = await g.dispatch('选歌 5', ctx)
  ok(typeof legacy === 'string' && /已入队/.test(legacy), 'S14：旧行（无 searchedAt）也能按旧序号选中')
  ok(/110 分钟前搜的/.test(String(legacy)), 'S14：旧行按 _updateTime 正确估龄为 110 分钟')
  if (capturedAdds[0]) eq(capturedAdds[0].songName, '歌曲5', 'S14：旧行选中的是第 5 首')

  // ── 场景 15：候选列表标注真实时长 + 超长歌打标（本轮新增） ──
  // 时长用线上实测样本：219s = 《天下》（可播）、302s = 《我们都一样》（被 QQ 拒）
  songs = makeSongs(20, (i) => (i === 3 ? 302 : (i === 2 ? 219 : 0)))
  const c15 = await g.dispatch('点歌 时长', ctx)
  ok(/2\. 歌曲2 - 歌手2 \(3:39\)/.test(c15.content), 'S15：正常歌标注真实时长 (3:39)')
  // 2026-10-21：点歌改为「封面卡片 + ▶ 播放」跳 QQ音乐 ⇒ 长歌照样能听完整版，
  //   候选卡不再给超 5 分钟的歌打 ⚠️；旧提示「点了只能收到文字提示，无法内嵌播放」属误导，已删。
  ok(c15.content.length > 40, 'S15b-0 自证：候选卡正文非空（否则下面的否定断言恒真）', c15.content.length + ' 字符')
  ok(/3\. 歌曲3 - 歌手3 \(5:02\)(?!.*⚠️)/.test(c15.content), 'S15b：超 5 分钟的歌标注时长，但不再打 ⚠️')
  ok(!/无法内嵌播放/.test(c15.content), 'S15c：不再出现「无法内嵌播放」误导文案')
  ok(/tips：点击序号点歌/.test(c15.content), 'S15c-2：仍保留点歌 tips（自证正文结构没被改坏）')
  ok(/1\. 歌曲1 - 歌手1(?!.*⚠️)/.test(c15.content), 'S15d：时长未知的歌不显示时长、不误打 ⚠️')
  const c15b = await g.dispatch('翻页 2', ctx)
  assertKeyboardLegal(c15b, 'S15e')
  ok(/20\. 歌曲20 - 歌手20/.test(c15b.content), 'S15e：第 2 页同样渲染且不崩')

  // ── 场景 16：选歌时把时长透传给入队接口（省一次搜索 + 供推送侧提前判定） ──
  capturedAdds = []
  await g.dispatch('选歌 2', ctx)
  eq(capturedAdds.length, 1, 'S16：song/add 被调用')
  if (capturedAdds[0]) eq(capturedAdds[0].duration, 219, 'S16：duration 透传（219s）')
  capturedAdds = []
  await g.dispatch('选歌 1', ctx)   // 1 号时长未知
  if (capturedAdds[0]) ok(capturedAdds[0].duration === undefined, 'S16b：时长未知时不塞 duration 字段')

  // ── 场景 17：两处阈值常量必须一致（webhook 显示侧 / scheduler 判定侧无法共享常量） ──
  const gsrc = fs.readFileSync(GROUP_TOOLS, 'utf8')
  const ssrc = fs.readFileSync(SCHEDULER, 'utf8')
  const secWebhook = Number((gsrc.match(/const SONG_VOICE_MAX_SEC = (\d+)/) || [])[1] || 0)
  const secSched = Number((ssrc.match(/const QQ_VOICE_MAX_SEC = (\d+)/) || [])[1] || 0)
  ok(secWebhook > 0, 'S17：webhook 侧 SONG_VOICE_MAX_SEC 已定义')
  ok(secSched > 0, 'S17b：scheduler 侧 QQ_VOICE_MAX_SEC 已定义')
  eq(secWebhook, secSched, 'S17c：两处阈值一致（防「双白名单漂移」）')
  ok(secSched <= 300 && secSched >= 280, 'S17d：阈值取在 [280,300] 内（实测平台上限约 300s，与文案「5 分钟」一致）')

  // ── 场景 18：从 scheduler 源码「抠出」songFileType 并真实执行（不是另写一份副本） ──
  const fnSrc = (ssrc.match(/function songFileType\(order\) \{[\s\S]*?\n\}/) || [])[0]
  ok(!!fnSrc, 'S18：能从源码定位 songFileType')
  const extSrc = (ssrc.match(/function _mediaExt\(s\) \{[\s\S]*?\n\}/) || [])[0]
  ok(!!extSrc, 'S18b：能从源码定位 _mediaExt')
  let ft = null
  if (fnSrc && extSrc) {
    const extsExpr = (ssrc.match(/const QQ_VOICE_EXTS = (\[[^\]]*\])/) || [])[1]
    const softExpr = (ssrc.match(/const QQ_VOICE_SOFT_LIMIT = ([^\n\/]+)/) || [])[1]
    const maxSecExpr = (ssrc.match(/const QQ_VOICE_MAX_SEC = (\d+)/) || [])[1]
    try {
      ft = new Function('return (function(){\n' +
        'const QQ_VOICE_EXTS = ' + extsExpr + '\n' +
        'const QQ_VOICE_SOFT_LIMIT = ' + softExpr + '\n' +
        'const QQ_VOICE_MAX_SEC = ' + maxSecExpr + '\n' +
        extSrc + '\n' + fnSrc + '\nreturn songFileType\n})()')()
    } catch (e) {
      ok(false, 'S18c：源码重建 songFileType 失败', (e && e.message) || String(e))
    }
  }
  if (ft) {
    eq(ft({ audioExt: 'mp3', audioDuration: 219, audioSize: 3506721 }), 3, 'S18c：219s《天下》→ 3（语音条可内嵌播放）')
    eq(ft({ audioExt: 'mp3', audioDuration: 257, audioSize: 4124047 }), 3, 'S18d：257s《最美的太阳》→ 3（实测通过）')
    eq(ft({ audioExt: 'mp3', audioDuration: 302, audioSize: 4848788 }), 0, 'S18e：302s《我们都一样》→ 0（实测被 QQ 拒，必须提前拦）')
    eq(ft({ audioExt: 'mp3', audioDuration: 319, audioSize: 5105833 }), 0, 'S18f：319s《屋顶》→ 0')
    eq(ft({ audioExt: 'mp3', audioDuration: secSched + 1 }), 0, 'S18g：刚越界 1 秒 → 0')
    eq(ft({ audioExt: 'mp3', audioDuration: secSched }), 3, 'S18h：正好等于阈值 → 仍按可播处理')
    eq(ft({ audioExt: 'mp3', audioDuration: 0, audioSize: 1000 }), 3, 'S18i：时长未知 → 保守按可播（有兜底接住）')
    eq(ft({ audioExt: 'flac', audioDuration: 200 }), 4, 'S18j：非支持格式 → 4（不可内嵌）')
    eq(ft({ audioExt: 'mp3', audioSize: 19 * 1024 * 1024 }), 4, 'S18k：体积超 18MB 软限 → 4')
    eq(ft(null), 4, 'S18l：空订单 → 4（不崩）')
  }

  // ── 场景 19：推送侧不得再以任何 file_type 投递音频 ──
  // 2026-10-21 定稿：语音通道官方定义 file_type=3 只认 silk，我方 mp3 实测一律 50035006
  //   （上传成功、发送失败；同尺寸 16k 单声道 WAV 可发 ⇒ mp3 被语音通道转码拒绝，与时长无关）；
  //   file_type=4 虽能发，但群里显示「文件名 + 下载图标」，主人明确拒收。
  //   ⇒ 改为「封面卡片 + ▶ 播放按钮(type=0)」跳 QQ音乐播放页；没有链接时给纯文本 + 诚实说明。
  //   以下断言按**函数体**做（不是全文），否则别处的 sendGroupMedia（图片/视频）会互相掩护。
  ok(!/\[3, 4\]/.test(ssrc), 'S19：已移除「file_type=3 失败 → 回退 4」的降级链')
  ok(!/fileType: 4/.test(ssrc), 'S19b：源码中不再存在以 4 发送音频的调用')
  const sb = _sliceFn(ssrc, 'async function jobSongConsume(client, groups, bot)')
  ok(sb.length > 3000, 'S19c-0 自证：成功截出 jobSongConsume 函数体', sb.length + ' 字符')
  ok(/没匹配到 QQ音乐版本/.test(sb), 'S19c：无播放入口时给出诚实说明（不静默丢消息）')
  ok(/_sendSongCard\(client, isC2C, order, qmUrl/.test(sb), 'S19d：有 QQ音乐链接 ⇒ 走「封面卡片 + ▶ 播放」')
  ok(/sendGroupMessage\(order\.groupId, \{ content \}\)/.test(sb), 'S19d-2：无链接 ⇒ 纯文本兜底（正文不含裸链）')
  // 否定断言必须配自证：先剔行注释（注释里提到 sendGroupMedia 会假红），再确认扫到了足够多行
  const sbNoCmt = sb.replace(/^[ \t]*\/\/.*$/gm, '')
  const sbLines = (sbNoCmt.match(/\n/g) || []).length
  ok(sbLines > 40, 'S19e-0 自证：剔除行注释后仍有足够行数参与扫描', sbLines + ' 行')
  ok(!/sendGroupMedia\(/.test(sbNoCmt) && !/sendC2CMedia\(/.test(sbNoCmt),
    'S19e：jobSongConsume 内不再发送任何音频文件（file_type 3/4 全无）')

  // ── 场景 20：api 侧已把时长落库（否则推送侧永远判不出来） ──
  const asrc = fs.readFileSync(API_INDEX, 'utf8')
  ok(/doc\.audioDuration = Number\(song\.duration\)/.test(asrc), 'S20：_enrichSongMedia 落库 audioDuration')
  ok(/duration: Number\(it\.duration\) \|\| 0/.test(asrc), 'S20b：_mapSongItem 保留 duration（候选侧才能显示时长）')
  ok(/audioDuration: Number\(event && event\.duration\)/.test(asrc), 'S20c：handleSongAdd 接受调用方带来的 duration')
  ok(/if \(doc\.audioDuration\) upd\.audioDuration = doc\.audioDuration/.test(asrc), 'S20d：补全后回写 audioDuration')

  // ── 渲染预览（人工核对用） ──
  songs = makeSongs(20, (i) => (i === 3 ? 302 : (i === 2 ? 219 : 205)))
  const preview = await g.dispatch('点歌 晴天', ctx)
  console.log('--- 候选卡 content（第 1 页）---')
  console.log(preview.content)
  console.log('--- 键盘排布（□=按钮）---')
  rowsOf(preview).forEach((r, i) => {
    console.log('第' + (i + 1) + '行: ' + labels(r).map((l) => '[' + l + ']').join(' '))
  })

  console.log('\n--- 断言汇总 ---')
  console.log('通过 ' + pass + ' 项，失败 ' + fail + ' 项')
  if (fail) {
    console.log('\n失败明细：')
    failures.forEach((f) => console.log('  ✗ ' + f))
    process.exit(1)
  }
  console.log('✅ 全部通过：5 列 × 2 行整齐排布 + 翻页行 + 绝对序号不漂移 + 过期列表可按旧序号选中 + 可连点')
}

run().catch((e) => {
  console.error('断言脚本自身异常：', e)
  process.exit(2)
})
