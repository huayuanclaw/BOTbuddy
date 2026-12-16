#!/usr/bin/env node
/**
 * verify-garden-game-desktop.js —— 桌面花友游戏后端 action 守卫。
 *
 * 断言：
 *   A. 契约：gardenGame/* 六个 action 注册、登录门控、不进 PUBLIC、复用 localRuntime
 *   B. 身份隔离：主人维度 botAppId|u:<uid>，与 QQ openid 空间不重叠
 *   C. 视图真跑：stateView 把 6 地块编译为阶段/进度/钱包/商店（VM 真跑）
 *   D. handler 真跑：state / plant / care / harvest / clear / signin / exchange 全流程
 *   E. 变异翻红：抹掉关键实现后对应断言必须翻红（防假绿）
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const BE = path.join(ROOT, 'server', 'src', 'actions', 'gardenGame.js')
const IDX = path.join(ROOT, 'server', 'src', 'actions', 'index.js')

let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (extra ? '\n    ' + extra : '')) }
}
function section(s) { console.log('\n' + s) }

const be = fs.readFileSync(BE, 'utf8')
const idx = fs.readFileSync(IDX, 'utf8')

// ── 内存 DB：支持 findOne / updateOne / insertOne ──
function memDb() {
  const store = new Map()
  const coll = (name) => {
    if (!store.has(name)) store.set(name, [])
    const rows = store.get(name)
    return {
      findOne: async (q) => rows.find(r => Object.keys(q).every(k => String(r[k]) === String(q[k]))) || null,
      updateOne: async (q, u, opts) => {
        let r = rows.find(x => Object.keys(q).every(k => String(x[k]) === String(q[k])))
        if (r) Object.assign(r, u.$set || {})
        else if (opts && opts.upsert) { r = Object.assign({}, q, u.$set || {}); rows.push(r) }
        return { matchedCount: r ? 1 : 0 }
      },
      insertOne: async (r) => { rows.push(r); return { insertedId: r._id } },
      deleteOne: async (q) => {
        const i = rows.findIndex(x => Object.keys(q).every(k => String(x[k]) === String(q[k])))
        if (i >= 0) rows.splice(i, 1)
        return { deletedCount: i >= 0 ? 1 : 0 }
      },
      find: (q) => ({ toArray: async () => rows.filter(r => !q || Object.keys(q).every(k => String(r[k]) === String(q[k]))) })
    }
  }
  return { coll, store }
}

// ── 用真实 localRuntime 源码 VM 加载（不是重写）──
function loadRealLocalRuntime() {
  const src = fs.readFileSync(path.join(ROOT, 'server', 'src', 'localRuntime.js'), 'utf8')
  const module = { exports: {} }
  const sandbox = {
    module, exports: module.exports, require: (name) => {
      if (name === 'fs') return fs
      if (name === 'path') return path
      if (name === './serviceKeys') return { GARDEN_SVC_KEY: '' }
      throw new Error('unexpected require: ' + name)
    },
    __dirname: path.join(ROOT, 'server', 'src'), Date, Math, JSON, Number, String, Array, Object, Map,
    isFinite, parseInt, parseFloat, setTimeout, console
  }
  vm.runInNewContext(src, sandbox, { filename: 'localRuntime.js' })
  return module.exports
}

function loadAction(srcText, lr) {
  const module = { exports: {} }
  const handlers = {}
  const reg = (name, fn) => { handlers[name] = fn }
  const sandbox = {
    module, exports: module.exports, reg,
    require: (name) => {
      if (name === './_common') return {
        guard: (u) => (u && u.uid) ? null : { ok: false, code: 401, message: '请先登录后再操作' },
        ok: (data, message) => ({ ok: true, code: 0, data: data === undefined ? null : data, message: message || 'ok' }),
        fail: (message, code) => ({ ok: false, code: code || 400, message: message || '操作失败' })
      }
      if (name === '../localRuntime') return lr
      if (name === '../contentStore') throw new Error('no content')
      throw new Error('unexpected require: ' + name)
    },
    Date, Math, JSON, Number, String, Array, Object, parseInt, isFinite
  }
  vm.runInNewContext(srcText, sandbox, { filename: 'gardenGame.js' })
  module.exports.regAll(reg)
  return { handlers, api: module.exports }
}

;(async () => {
  section('A. 后端契约')
  ok('A1 注册 state/plant/care/harvest/clear/signin/exchange 七个 action',
    ['state', 'plant', 'care', 'harvest', 'clear', 'signin', 'exchange'].every(k => be.indexOf("reg('gardenGame/" + k + "'") >= 0))
  ok('A2 每个 handler 都过 guard 登录态',
    (be.match(/const g = guard\(user\); if \(g\) return g/g) || []).length >= 7)
  ok('A3 已注册到 index', /require\('\.\/gardenGame'\)\.regAll\(reg\)/.test(idx))
  const pub = idx.slice(idx.indexOf('const PUBLIC = ['), idx.indexOf('const PUBLIC = [') + 900)
  ok('A4 七个 action 都不进 PUBLIC', !/gardenGame\//.test(pub))
  ok('A5 复用 localRuntime 真函数（非重写玩法）',
    /lr\.advance\(/.test(be) && /lr\.opPlant\(/.test(be) && /lr\.opHarvest\(/.test(be) &&
    /lr\.opSignIn\(/.test(be) && /lr\.opExchange\(/.test(be) && /lr\.seedsOf\(/.test(be) &&
    /lr\.findSeed\(/.test(be))

  section('B. 身份隔离')
  const lr = loadRealLocalRuntime()
  const { handlers, api } = loadAction(be, lr)
  const user = { uid: '10086', botAppId: '1903408736', nick: '花友' }
  const db = memDb()
  const c = api.gardenCtx(user, db.coll, null)
  ok('B1 桌面 key = botAppId|u:<uid>，与 QQ openid 不重叠',
    c.botAppId === '1903408736' && c.openid === 'u:10086')
  ok('B2 loadState 真落到 garden_runtime_state 集合（同一张表）',
    lr.stateKey(c) === '1903408736|u:10086')
  const s0 = await lr.loadState({ collection: db.coll }, c)
  ok('B3 新档真实默认值（水滴20/金币50/雏菊1）',
    s0.wallet.droplet === 20 && s0.wallet.gold === 50 && s0.inventory['雏菊'] === 1)
  ok('B4 6 块空地', s0.plots.length === 6 && s0.plots.every(p => !p.seed))

  section('C. 视图真跑（VM 真跑 stateView）')
  const ctx = (payload) => ({ user, coll: db.coll, payload: payload || {} })
  let st = await handlers['gardenGame/state'](ctx())
  ok('C1 state 登录态 + 激活机器人返回 ok', st.ok && st.data && st.data.plots.length === 6)
  ok('C2 视图含钱包/等级/商店/图鉴/统计',
    st.data.wallet.droplet === 20 && st.data.profile.level === 1 &&
    st.data.shop.length >= 9 && Array.isArray(st.data.collection) && st.data.stats.empty === 6)
  ok('C3 今日未签到', st.data.profile.todaySigned === false)
  ok('C4 无激活机器人 fail-closed',
    (await handlers['gardenGame/state']({ user: { uid: '10086' }, coll: db.coll })).data === null)
  ok('C5 未登录 401',
    (await handlers['gardenGame/state']({ user: null, coll: db.coll })).code === 401)

  section('D. handler 真跑（全流程）')
  // 签到
  let sg = await handlers['gardenGame/signin'](ctx())
  ok('D1 签到成功 +5 水滴 +2 金币', sg.ok && /签到成功/.test(sg.message))
  st = await handlers['gardenGame/state'](ctx())
  ok('D2 签到后资产真变化 + 今日已签', st.data.wallet.droplet === 25 && st.data.wallet.gold === 52 && st.data.profile.todaySigned === true)
  let sg2 = await handlers['gardenGame/signin'](ctx())
  ok('D3 重复签到如实标注（repeat）', sg2.ok && sg2.data.repeat === true)
  // 播种
  let pl = await handlers['gardenGame/plant'](ctx({ land: 1, seed: '雏菊' }))
  ok('D4 播种成功 + 扣 8 水滴（20+5-8=17）', pl.ok && pl.data.seed === '雏菊')
  st = await handlers['gardenGame/state'](ctx())
  ok('D5 播种后地块有花 + 阶段=种子(1) + 钱包17',
    st.data.plots[0].seed === '雏菊' && st.data.plots[0].stage === 1 && st.data.wallet.droplet === 17)
  ok('D6 成长进度有意义（0-100）', st.data.plots[0].progress >= 0 && st.data.plots[0].progress <= 100)
  // 单块养护
  let ca = await handlers['gardenGame/care'](ctx({ kind: 'water', land: 1 }))
  ok('D7 单块浇水成功', ca.ok && /第 1 块地浇水完成/.test(ca.message))
  // 空地养护拒绝
  let ca2 = await handlers['gardenGame/care'](ctx({ kind: 'water', land: 2 }))
  ok('D8 空地养护被拒绝（fail-closed）', !ca2.ok)
  // 收获未绽放拒绝
  let hv = await handlers['gardenGame/harvest'](ctx({ land: 1 }))
  ok('D9 未绽放不可收获', !hv.ok)
  // 把 plantedAt 拨回足够久，模拟绽放后收获
  const c2 = api.gardenCtx(user, db.coll, null)
  const dbObj = { collection: db.coll }
  const grown = await lr.loadState(dbObj, c2)
  grown.plots[0].plantedAt = Date.now() - 1000 * 60 * 60 * 3  // 雏菊 35min/阶：3h 到 stage4 且未达 6 阶枯萎阈值
  await lr.saveState(dbObj, c2, grown)
  st = await handlers['gardenGame/state'](ctx())
  ok('D10 时间推进后第 1 块地绽放', st.data.plots[0].stage === 4 && st.data.plots[0].bloomed === true)
  hv = await handlers['gardenGame/harvest'](ctx({ land: 1 }))
  ok('D11 收获成功 + 地块清空', hv.ok)
  st = await handlers['gardenGame/state'](ctx())
  ok('D12 收获后地块回到空地 + 水滴增加',
    st.data.plots[0].seed === '' && st.data.wallet.droplet > 17)
  // 兑换
  let ex = await handlers['gardenGame/exchange'](ctx({ mode: 'gold' }))
  ok('D13 兑换走真函数（金币足够则成功）', ex.ok && /兑换完成/.test(ex.message))
  // 铲除空地不误伤
  let cl = await handlers['gardenGame/clear'](ctx({}))
  ok('D14 无枯萎时一键铲除不误伤生长花卉', cl.ok && cl.data.count === 0)
  // 未登录写拒绝
  ok('D15 未登录 plant 401',
    (await handlers['gardenGame/plant']({ user: null, coll: db.coll, payload: { land: 1, seed: '雏菊' } })).code === 401)
  ok('D16 无机器人 plant 400',
    (await handlers['gardenGame/plant']({ user: { uid: '1' }, coll: db.coll, payload: { land: 1, seed: '雏菊' } })).code === 400)

  section('E. 变异翻红')
  const actionNames = ['state', 'plant', 'care', 'harvest', 'clear', 'signin', 'exchange']
  const mutantNoGuard = be.replace(/const g = guard\(user\); if \(g\) return g/g, '')
  const mg = loadAction(mutantNoGuard, lr).handlers
  ok('E1 抹掉 guard 后未登录 state 不再 401（断言应翻红）',
    (await mg['gardenGame/state']({ user: null, coll: db.coll })).code !== 401)
  // 未绑定时必须有 u: 前缀；抹掉后裸 uid 与 QQ openid 空间重叠 → 断言应翻红。
  const mutantNoPrefix = be.replace(
    "const who = oid && oid.indexOf('u:') !== 0 ? oid : ('u:' + uid)",
    "const who = oid && oid.indexOf('u:') !== 0 ? oid : uid")
  const mp = loadAction(mutantNoPrefix, lr)
  ok('E2 抹掉 u: 前缀后 openid 与 QQ 空间重叠（断言应翻红）',
    mp.api.gardenCtx(user, db.coll, null).openid === '10086')
  const mutantView = be.replace(/return ok\(stateView\(s, ov, Date\.now\(\), owner\)\)/, 'return ok({ plots: [] })')
  const mv = loadAction(mutantView, lr).handlers
  ok('E3 抹掉 stateView 后 plots 变空（断言应翻红）',
    !(await mv['gardenGame/state'](ctx())).data.plots.length)
  const mutantOps = be.replace(/lr\.opHarvest\(db, await ctxOf\(user, coll, ov\), land \|\| null\)/, 'Promise.resolve({ ok: true, text: "假收获" })')
  const mo = loadAction(mutantOps, lr).handlers
  ok('E4 收获改假函数后不再走真源（断言应翻红）',
    !/余额|收获/.test((await mo['gardenGame/harvest'](ctx({ land: 1 }))).message || '') ||
    !(await mo['gardenGame/harvest'](ctx({ land: 1 }))).data.text.match(/水滴/))

  section('F. uid ↔ QQ openid 映射真跑')
  const REAL_OID = 'a'.repeat(32)
  const bindDb = memDb()
  const bindApi = loadAction(be, lr)
  const bctx = (payload, u) => ({ user: u || user, coll: bindDb.coll, payload: payload || {} })
  // A. 注册与门控
  ok('F1 三个绑定 action 已注册且过 guard',
    ['garden/openidBind', 'garden/openidBindSet', 'garden/openidUnbind'].every(n => typeof handlers[n] === 'function') &&
    (be.match(/const g = guard\(user\); if \(g\) return g/g) || []).length >= 10)
  ok('F2 绑定 action 不进 PUBLIC', !/garden\/openid/.test(pub))
  // B. 无私聊往来 → 候选为空、未绑定
  const emptyBind = await bindApi.handlers['garden/openidBind'](bctx())
  ok('F3 无私聊往来时候选为空、未绑定',
    emptyBind.ok && emptyBind.data.bound === false && emptyBind.data.candidates.length === 0)
  // C. 注入真实私聊往来（c2c_history），候选应读到真名
  const hist = bindDb.coll('c2c_history')
  await hist.insertOne({ ownerUserId: '10086', botAppId: '1903408736', targetOpenid: REAL_OID, nickname: '花友QQ' })
  const cand = await bindApi.handlers['garden/openidBind'](bctx())
  ok('F4 候选读真实私聊好友（含真名、未占用）',
    cand.ok && cand.data.candidates.length === 1 &&
    cand.data.candidates[0].openid === REAL_OID && cand.data.candidates[0].nick === '花友QQ' && !cand.data.candidates[0].taken)
  // D. 绑定写入真源并回读
  const didBind = await bindApi.handlers['garden/openidBindSet'](bctx({ openid: REAL_OID }))
  ok('F5 绑定成功写入 garden_openid_bind',
    didBind.ok && didBind.data.bound === true && didBind.data.binding.openid === REAL_OID)
  const afterBind = await bindApi.handlers['garden/openidBind'](bctx())
  ok('F6 绑定真源回读一致',
    afterBind.ok && afterBind.data.bound === true && afterBind.data.binding.openid === REAL_OID)
  // E. 绑定后 ctx 与 QQ 侧同源
  const boundCtx = await bindApi.api.ctxOf(user, bindDb.coll, null)
  ok('F7 绑定后 ctx.openid = 真实 openid，与 QQ 侧 stateKey 同源',
    boundCtx.openid === REAL_OID && lr.stateKey(boundCtx) === '1903408736|' + REAL_OID)
  // F. fail-closed：非法格式 / 非好友一律拒
  const badFmt = await bindApi.handlers['garden/openidBindSet'](bctx({ openid: 'not-an-openid' }))
  ok('F8 非法格式 openid 被拒', !badFmt.ok)
  const notFriend = await bindApi.handlers['garden/openidBindSet'](bctx({ openid: 'b'.repeat(32) }))
  ok('F9 非私聊好友 openid 被拒（不编造候选）', !notFriend.ok)
  // G. 唯一性：另一账户不能绑同一 openid
  const otherUser = { uid: '20086', botAppId: '1903408736', nick: '别人' }
  const otherBind = await bindApi.handlers['garden/openidBindSet'](bctx({ openid: REAL_OID }, otherUser))
  ok('F10a 非好友账户绑同一 openid 被拒（候选防线）', !otherBind.ok)
  await bindDb.coll('c2c_history').insertOne({ ownerUserId: '20086', botAppId: '1903408736', targetOpenid: REAL_OID, nickname: '花友QQ' })
  const otherBind2 = await bindApi.handlers['garden/openidBindSet'](bctx({ openid: REAL_OID }, otherUser))
  ok('F10b 是好友但 openid 已被占用时拒绝（唯一性防线 409）', !otherBind2.ok && otherBind2.code === 409)
  // H. 解绑回退 u:<uid>
  const didUnbind = await bindApi.handlers['garden/openidUnbind'](bctx())
  ok('F11 解绑成功', didUnbind.ok && didUnbind.data.bound === false)
  const unboundCtx = await bindApi.api.ctxOf(user, bindDb.coll, null)
  ok('F12 解绑后回退 u:<uid>，历史存档隔离不丢', unboundCtx.openid === 'u:10086')
  // I. 变异翻红：抹掉同源逻辑后 F7 应失败
  const mutSame = be.replace(
    "const who = oid && oid.indexOf('u:') !== 0 ? oid : ('u:' + uid)",
    "const who = 'u:' + uid")
  const mutCtx = await loadAction(mutSame, lr).api.ctxOf(user, bindDb.coll, null)
  ok('F13 抹掉绑定同源逻辑后 F7 应翻红', mutCtx.openid === 'u:10086' && mutCtx.openid !== REAL_OID)

  console.log('\n' + '='.repeat(50))
  console.log('通过 ' + pass + ' / 失败 ' + fail)
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e); process.exit(1) })
