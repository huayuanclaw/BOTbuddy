// 桌面花友游戏 · gardenGame/*
// ------------------------------------------------------------------
// 真源复用 server/src/localRuntime.js（与 QQ「花园游戏」命令同一套状态函数、
// 同一张 garden_runtime_state 集合、同一阶段推进 / 钱包 / 种子目录规则），
// 不重写玩法逻辑、不另建一套库。
//
// 🚨 身份维度（与 botCheckin「主人维度 vs 群维度刻意分开」同一范式）：
//   QQ 侧按 botAppId|<QQ openid> 隔离；桌面账号是 uid（注册手机号）。
//   - 未绑定：桌面用 botAppId|u:<uid> 作状态 key，与 QQ 花园物理隔离、绝不串号；
//   - 已绑定（garden/openidBind）：桌面改用 botAppId|<真实 QQ openid>，
//     与 QQ 侧 stateKey 完全一致 —— 两边读写同一条 garden_runtime_state 记录，
//     真正「同一账号同一份花园」。绑定关系存 garden_openid_bind，按 botAppId|uid 隔离。
//   绑定候选只认该 bot 真实私聊往来过的 openid，且一个 openid 只能被一个账户绑定（防串号）。
//
// fail-closed：无登录 / 无激活机器人时，读返回空态提示，写直接拒绝；
// 不退化成全表查询，不编造奖励，所有写操作都经 localRuntime 真函数落盘。
const { guard, ok, fail } = require('./_common')

const lr = require('../localRuntime')

function num(v, d) { const n = Number(v); return isFinite(n) ? n : d }
function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)) }

/** 头像 URL 安全校验：与 c2c.js safeAvatar 同口径，只放行 https（http 自动升级），其它一律丢弃。
 *  官方 QQ 头像是 https://thirdqq.qlogo.cn/bqqthird/...，绝不放行 data:/javascript:/本地路径。 */
function safeAvatar(v) {
  const s = String(v || '').trim()
  if (!s) return ''
  if (/^https:\/\//i.test(s)) return s
  if (/^http:\/\//i.test(s)) return 'https://' + s.slice(7)
  return ''
}

/** 桌面主人维度的 ctx：openid 加 'u:' 前缀，确保与 QQ openid 空间不重叠 */
function gardenCtx(user, coll, content, boundOpenid) {
  const bot = String((user && user.botAppId) || '')
  const uid = String((user && user.uid) || '')
  // 已绑定真实 QQ openid 时直接用它 → stateKey = bot|openid，与 QQ 侧完全同源；
  // 未绑定（或传入伪 u: 空间）回退 u:<uid>，保持历史桌面存档不丢、绝不与 QQ 串号。
  const oid = String(boundOpenid || '').trim()
  const who = oid && oid.indexOf('u:') !== 0 ? oid : ('u:' + uid)
  return {
    botAppId: bot,
    openid: who,
    nick: (user && user.nick) || '',
    content: content || null,
    _db: { collection: coll }
  }
}
function hasBot(user) { return !!(user && user.uid && user.botAppId) }

// ── uid ↔ QQ openid 绑定真源 ────────────────────────────────────────────
// 集合 garden_openid_bind，每条 { botAppId, uid, key, openid, nick, boundAt }。
// key = botAppId|uid（与 stateKey 同构）；openid 全局唯一（一个 QQ 只能绑一个桌面账户）。
const BIND_COLL = 'garden_openid_bind'
const BIND_KEY = (bot, uid) => String(bot || '') + '|' + String(uid || '')
const BIND_RE = /^[0-9a-f]{16,48}$/i   // QQ openid 形态：16~48 位十六进制，排除 'u:' 伪空间

function normalizeBind(row) {
  if (!row) return null
  const openid = String(row.openid || '').trim()
  if (!openid) return null
  return {
    openid,
    nick: String(row.nick || '').trim(),
    avatar: safeAvatar(row.avatar),
    boundAt: num(row.boundAt, 0)
  }
}

/** 读取当前账户在其 bot 下的绑定；任何异常一律当「未绑定」，不编造。 */
async function readBinding(coll, user) {
  if (!hasBot(user)) return null
  try {
    const row = await coll(BIND_COLL).findOne({ key: BIND_KEY(user.botAppId, user.uid) })
    return normalizeBind(row)
  } catch (e) { return null }
}

/** 读取 openid 已被谁绑定（用于唯一性校验）；返回 uid 或 ''。 */
async function boundOwner(coll, botAppId, openid) {
  try {
    const row = await coll(BIND_COLL).findOne({ botAppId: String(botAppId || ''), openid: String(openid || '') })
    return row ? String(row.uid || '') : ''
  } catch (e) { return '' }
}

/** 候选 QQ：只认该 bot 真实私聊往来过的 openid（c2c_history）+ 官方资料缓存（user_profiles）。 */
async function candidatePeers(coll, user) {
  if (!hasBot(user)) return []
  const botAppId = String(user.botAppId || '')
  const out = new Map()
  try {
    const rows = await coll('c2c_history').find({ ownerUserId: user.uid, botAppId }).toArray()
    for (const r of rows) {
      const oid = String(r.targetOpenid || r.fromOpenid || r.userOpenid || '').trim()
      if (!oid || oid.indexOf('u:') === 0 || out.has(oid)) continue
      const nick = String(r.nickname || '').trim()
      const avatar = safeAvatar(r.avatar)
      out.set(oid, { openid: oid, nick: nick && !/^QQ用户·[0-9a-f]{4}$/i.test(nick) ? nick : '', avatar })
    }
  } catch (e) { /* 读失败不编造候选 */ }
  try {
    const ps = await coll('user_profiles').find({ botAppId }).toArray()
    for (const p of ps) {
      const oid = String(p.openid || '').trim()
      if (!oid || oid.indexOf('u:') === 0) continue
      const cur = out.get(oid) || { openid: oid, nick: '', avatar: '' }
      // 官方资料缓存（GET /v2/users/{openid}/info）昵称/头像优先，与 c2c.js 同口径；
      // 官方兜底名（QQ用户·xxxx）不算真名，不覆盖历史真名。
      const offNick = String(p.username || '').trim()
      if (offNick && !/^QQ用户·[0-9a-f]{4}$/i.test(offNick)) cur.nick = offNick
      const offAvatar = safeAvatar(p.avatar)
      if (offAvatar) cur.avatar = offAvatar
      out.set(oid, cur)
    }
  } catch (e) { /* 官方资料缓存读失败不影响候选 */ }
  return [...out.values()]
}

/** 内容维护覆盖层（可选）：/content 页编辑的种子目录 / 公告同步作用于桌面花园 */
async function loadContent(db, user) {
  try {
    const store = require('../contentStore')
    return await store.overridesFor(db, { botAppId: String(user.botAppId || '') })
  } catch (e) { return null }
}

/**
 * 单块地的前端视图：阶段文字 + 当前阶段进度百分比 + 到下一阶段剩余分钟。
 * 进度公式与 localRuntime.advance 完全一致（elapsed / seed.minutes 档位），
 * 保证「界面看到的成长」与「QQ 花园命令算出的成长」是同一条时间线。
 */
function plotView(p, seed, now) {
  const base = { seed: '', icon: '', stage: 0, health: 0, plantedAt: 0, waterAt: 0, fertAt: 0, pestAt: 0 }
  const q = Object.assign({}, base, p || {})
  const out = {
    seed: q.seed, icon: q.icon, stage: q.stage, health: num(q.health, 0),
    plantedAt: num(q.plantedAt, 0), waterAt: num(q.waterAt, 0),
    fertAt: num(q.fertAt, 0), pestAt: num(q.pestAt, 0),
    stageText: '', progress: 0, minutesLeft: 0, bloomed: false, dead: false,
    secondsToNext: 0
  }
  if (!q.seed) { out.stageText = '空闲'; return out }
  if (q.stage === -1) { out.stageText = '枯萎'; out.dead = true; return out }
  const step = Math.max(1, num(seed && seed.minutes, 30)) * 60000
  const elapsed = Math.max(0, num(now, Date.now()) - num(q.plantedAt, Date.now()))
  const grown = Math.min(4, 1 + Math.floor(elapsed / step))
  if (q.stage >= 4) {
    out.stageText = '绽放'; out.bloomed = true; out.progress = 100; out.minutesLeft = 0
    return out
  }
  const start = (Math.max(1, grown) - 1) * step
  const span = step
  out.stageText = lr.STAGE_TEXT[num(q.stage, 1)] || '生长'
  out.progress = Math.round(clamp((elapsed - start) / span * 100, 0, 100))
  out.secondsToNext = Math.max(0, Math.ceil((start + span - elapsed) / 1000))
  out.minutesLeft = Math.ceil(out.secondsToNext / 60)
  return out
}

/** 把 localRuntime 的原始 state 编译成前端可直渲的视图（不写库） */
function stateView(s, ov, now, owner) {
  const t = num(now, Date.now())
  const plots = (s.plots || []).map((p, i) => {
    const seed = p && p.seed ? lr.findSeed(p.seed, ov) : null
    return Object.assign({ land: i + 1 }, plotView(p, seed, t), {
      seedInfo: seed ? {
        name: seed.name, icon: seed.icon, price: num(seed.price, 0),
        levelRequired: num(seed.levelRequired, 1), minutes: num(seed.minutes, 30)
      } : null
    })
  })
  const w = s.wallet || {}
  const pf = s.profile || {}
  const shop = lr.seedsOf(ov).map(x => ({
    name: x.name, icon: x.icon, price: num(x.price, 0),
    levelRequired: num(x.levelRequired, 1), minutes: num(x.minutes, 30),
    owned: num((s.inventory || {})[x.name], 0)
  }))
  const records = s.records || {}
  return {
    plots: plots,
    wallet: {
      droplet: num(w.droplet, 0), gold: num(w.gold, 0), points: num(w.points, 0)
    },
    profile: {
      level: num(pf.level, 1), exp: num(pf.exp, 0),
      need: 50 + num(pf.level, 1) * 50,
      signStreak: num(pf.signStreak, 0), signDays: num(pf.signDays, 0),
      lastSignDate: pf.lastSignDate || '',
      todaySigned: pf.lastSignDate === lr.dateStr(new Date(t)),
      // 绑定 QQ 用户的官方头像/昵称（未绑定为空 → 前端回退 emoji，不编造）
      avatar: (owner && owner.avatar) || '',
      ownerName: (owner && owner.nick) || '',
      bound: !!(owner && owner.openid)
    },
    inventory: Object.assign({}, s.inventory || {}),
    shop: shop,
    collection: (s.plants || []).map(p => Object.assign({}, p)),
    records: {
      water: (records.water || []).slice(0, 12),
      fertilize: (records.fertilize || []).slice(0, 12),
      pest: (records.pest || []).slice(0, 12),
      clean: (records.clean || []).slice(0, 12)
    },
    stats: {
      bloomed: plots.filter(p => p.bloomed).length,
      growing: plots.filter(p => p.seed && p.stage > 0 && p.stage < 4).length,
      dead: plots.filter(p => p.dead).length,
      empty: plots.filter(p => !p.seed).length
    },
    city: s.city || '',
    updatedAt: num(s.updatedAt, 0)
  }
}

/** 花园操作统一取 ctx：已绑定则用真实 QQ openid（与 QQ 侧同源），否则 u:<uid>。 */
async function ctxOf(user, coll, content) {
  const b = await readBinding(coll, user)
  return gardenCtx(user, coll, content, b && b.openid)
}

function regAll(reg) {
  // 读：当前账户的 QQ 绑定状态（真源回读，不缓存）
  reg('garden/openidBind', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    if (!hasBot(user)) return ok({ bound: false, binding: null, candidates: [] })
    let binding = await readBinding(coll, user)
    const candidates = await candidatePeers(coll, user)
    // 历史绑定记录可能没有头像：从候选 / 官方资料缓存补一次，不编造（拿不到就是空）
    if (binding && !binding.avatar) {
      const hit = candidates.find(p => p.openid === binding.openid)
      if (hit && hit.avatar) binding = Object.assign({}, binding, { avatar: hit.avatar })
    }
    // 给前端标注每个候选是否已被别的账户占用（占用则不可选，防串号）
    const list = []
    for (const p of candidates) {
      const owner = await boundOwner(coll, user.botAppId, p.openid)
      list.push({ openid: p.openid, nick: p.nick, avatar: p.avatar || '', taken: !!owner && String(owner) !== String(user.uid) })
    }
    return ok({ bound: !!binding, binding, candidates: list })
  })

  // 绑定：只允许候选里真实往来过的 openid；格式合法；且未被别的账户占用。
  reg('garden/openidBindSet', async ({ user, coll, payload }) => {
    const g = guard(user); if (g) return g
    if (!hasBot(user)) return fail('未绑定激活机器人，无法绑定花园账号', 400)
    const openid = String(((payload && payload.openid) || '')).trim()
    if (!BIND_RE.test(openid)) return fail('QQ openid 格式不正确', 400)
    const candidates = await candidatePeers(coll, user)
    if (!candidates.some(p => p.openid === openid)) return fail('该 QQ 不是本机器人的私聊好友，无法绑定', 400)
    const owner = await boundOwner(coll, user.botAppId, openid)
    if (owner && String(owner) !== String(user.uid)) return fail('该 QQ 已绑定其他账户', 409)
    // 先解除本账户旧绑定（一个账户一个 QQ），再写新绑定
    const old = await readBinding(coll, user)
    if (old && old.openid === openid) return ok({ bound: true, binding: old }, '已绑定该 QQ')
    const hit = candidates.find(p => p.openid === openid) || {}
    const row = {
      botAppId: String(user.botAppId), uid: String(user.uid),
      key: BIND_KEY(user.botAppId, user.uid), openid,
      nick: hit.nick || '', avatar: safeAvatar(hit.avatar),
      boundAt: Date.now()
    }
    await coll(BIND_COLL).updateOne({ key: row.key }, { $set: row }, { upsert: true })
    return ok({ bound: true, binding: normalizeBind(row) }, '绑定成功：桌面花园已与 QQ 花园合为同一账号')
  })

  // 解绑：删除本账户绑定，回退 u:<uid>（历史桌面存档保留，不丢数据）
  reg('garden/openidUnbind', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    if (!hasBot(user)) return fail('未绑定激活机器人', 400)
    const b = await readBinding(coll, user)
    try { await coll(BIND_COLL).deleteOne({ key: BIND_KEY(user.botAppId, user.uid) }) } catch (e) {}
    return ok({ bound: false, previous: b }, b ? '已解绑，花园回到本机独立存档' : '当前没有绑定')
  })

  // 读：编译后的花园全文（地块成长进度 / 钱包 / 等级 / 商店 / 图鉴 / 记录）
  reg('gardenGame/state', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    if (!hasBot(user)) return ok(null, '未绑定激活机器人，花园数据不可用')
    const db = { collection: coll }
    const ov = await loadContent(db, user)
    const c = await ctxOf(user, coll, ov)
    // 当前绑定用户的头像/昵称：真源读绑定记录，历史无头像则从官方资料缓存补一次
    const b = await readBinding(coll, user)
    let owner = b || null
    if (owner && !owner.avatar) {
      try {
        const prof = await coll('user_profiles').findOne({ botAppId: String(user.botAppId || ''), openid: owner.openid })
        const av = prof ? safeAvatar(prof.avatar) : ''
        if (av) owner = Object.assign({}, owner, { avatar: av })
      } catch (e) { /* 资料缓存读失败不影响花园主流程 */ }
    }
    // advance 只做时间推算，不落库：只读请求不写盘，写操作时各 op 自行 advance+save
    const s = lr.advance(await lr.loadState(db, c), Date.now(), ov)
    return ok(stateView(s, ov, Date.now(), owner))
  })

  // 播种：{ land:1-6, seed:'玫瑰' }
  reg('gardenGame/plant', async ({ user, coll, payload }) => {
    const g = guard(user); if (g) return g
    if (!hasBot(user)) return fail('未绑定激活机器人，无法种花', 400)
    const land = clamp(parseInt(String((payload && payload.land) || ''), 10) || 0, 1, 6)
    const seed = String(((payload && payload.seed) || '')).trim()
    if (!land || !seed) return fail('请选择地块和种子', 400)
    const db = { collection: coll }
    const ov = await loadContent(db, user)
    const r = await lr.opPlant(db, await ctxOf(user, coll, ov), land, seed)
    return r.ok ? ok({ land, seed: r.seed && r.seed.name, text: r.text }, r.text)
                : fail(r.text, 400)
  })

  // 养护：{ kind:'water'|'fertilize'|'pesticide'，可选 land }
  // localRuntime.opCare 是「全场养护」；单块养护走 payload.land 时不改别的地块。
  reg('gardenGame/care', async ({ user, coll, payload }) => {
    const g = guard(user); if (g) return g
    if (!hasBot(user)) return fail('未绑定激活机器人，无法养护', 400)
    const kind = String(((payload && payload.kind) || '')).trim()
    if (['water', 'fertilize', 'pesticide'].indexOf(kind) < 0) return fail('未知养护方式', 400)
    const db = { collection: coll }
    const ov = await loadContent(db, user)
    const c = await ctxOf(user, coll, ov)
    const land = clamp(parseInt(String((payload && payload.land) || ''), 10) || 0, 0, 6)
    let r
    if (land >= 1) {
      // 单块：构造只含目标地块的临时 ctx 视图不可行（opCare 遍历全 plots），
      // 这里直接在真源 state 上改单块并走 saveState，规则值取 opCare 同一 cfg。
      const cfg = {
        water: { key: 'waterAt', health: 15, exp: 1, rec: 'water', label: '浇水' },
        fertilize: { key: 'fertAt', health: 10, exp: 2, rec: 'fertilize', label: '施肥' },
        pesticide: { key: 'pestAt', health: 8, exp: 2, rec: 'pest', label: '打药' }
      }[kind]
      const s = lr.advance(await lr.loadState(db, c), Date.now(), ov)
      const p = s.plots[land - 1]
      if (!p || !p.seed || p.stage < 0) return fail('第 ' + land + ' 块地没有正在生长的花', 400)
      p[cfg.key] = Date.now()
      p.health = clamp(num(p.health, 0) + cfg.health, 0, 100)
      s.profile.exp = num(s.profile.exp, 0) + cfg.exp
      const need = () => 50 + num(s.profile.level, 1) * 50
      while (s.profile.exp >= need()) { s.profile.exp -= need(); s.profile.level = num(s.profile.level, 1) + 1 }
      const recs = s.records[cfg.rec] || []
      recs.unshift({ at: Date.now(), date: lr.dateStr(), text: cfg.label + '：第 ' + land + ' 块地 ' + (p.icon || '🌱') + p.seed })
      s.records[cfg.rec] = recs.slice(0, 30)
      await lr.saveState(db, c, s)
      r = { ok: true, text: '✅ 第 ' + land + ' 块地' + cfg.label + '完成，健康 +' + cfg.health + '，经验 +' + cfg.exp }
    } else {
      r = await lr.opCare(db, c, kind)
    }
    return r.ok ? ok({ land: land || 0, kind, text: r.text }, r.text) : fail(r.text, 400)
  })

  // 收获：{ land? } 不传 land = 一键收获全部绽放地块（复用 opHarvest）
  reg('gardenGame/harvest', async ({ user, coll, payload }) => {
    const g = guard(user); if (g) return g
    if (!hasBot(user)) return fail('未绑定激活机器人，无法收获', 400)
    const land = clamp(parseInt(String(((payload && payload.land) || '')), 10) || 0, 0, 6)
    const db = { collection: coll }
    const ov = await loadContent(db, user)
    const r = await lr.opHarvest(db, await ctxOf(user, coll, ov), land || null)
    return r.ok ? ok({ text: r.text }, r.text) : fail(r.text, 400)
  })

  // 铲除：{ land? } 不传 / all = 一键铲除全部枯萎（复用 opClearAll）
  reg('gardenGame/clear', async ({ user, coll, payload }) => {
    const g = guard(user); if (g) return g
    if (!hasBot(user)) return fail('未绑定激活机器人，无法铲除', 400)
    const raw = String(((payload && payload.land) || ''))
    const all = raw === 'all' || raw === '0' || !raw
    const db = { collection: coll }
    const ov = await loadContent(db, user)
    const c = await ctxOf(user, coll, ov)
    const r = all
      ? await lr.opClearAll(db, c)
      : await lr.opClear(db, c, clamp(parseInt(raw, 10) || 0, 1, 6))
    return r.ok ? ok({ count: num(r.count, 0), text: r.text }, r.text) : fail(r.text, 400)
  })

  // 签到（复用 opSignIn：连续天数 / 水滴 +5 / 金币 +2 / 积分 +1，真源同一套）
  reg('gardenGame/signin', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    if (!hasBot(user)) return fail('未绑定激活机器人，无法签到', 400)
    const db = { collection: coll }
    const ov = await loadContent(db, user)
    const r = await lr.opSignIn(db, await ctxOf(user, coll, ov))
    return r.ok ? ok({ repeat: !!r.repeat, text: r.text }, r.text) : fail(r.text, 400)
  })

  // 兑换：{ mode:'all'|'gold'|'point'|'default' } 复用 opExchange
  reg('gardenGame/exchange', async ({ user, coll, payload }) => {
    const g = guard(user); if (g) return g
    if (!hasBot(user)) return fail('未绑定激活机器人，无法兑换', 400)
    const mode = String(((payload && payload.mode) || 'default')).trim()
    const db = { collection: coll }
    const ov = await loadContent(db, user)
    const r = await lr.opExchange(db, await ctxOf(user, coll, ov), mode)
    return r.ok ? ok({ text: r.text }, r.text) : fail(r.text, 400)
  })
}

module.exports = {
  regAll, gardenCtx, ctxOf, plotView, stateView,
  readBinding, boundOwner, candidatePeers, normalizeBind, BIND_COLL, BIND_RE,
  loaderName: 'gardenGame'
}
