// keyword_subscribe/* actions：关键词订阅（群成员自助订阅 · 多用户版）
//
// 归属：只按 botAppId（QQ 端自助订阅没有登录态，写进来的记录没有可用 ownerUserId）
// 去重键（与小程序完全一致，改这里前先读注释）：
//   频道           → channelId（一个频道一条）
//   私聊「全部用户」 → pushTo=c2c + c2cAll=true（无成员 ID 可作键）
//   私聊单成员      → pushTo=c2c + userOpenid（私聊与群无关，不带 groupOpenid）
//   群             → 有成员用 (groupOpenid + userOpenid)，否则 groupOpenid（群广播）
const { guard, ok, fail, newId } = require('./_common')
const feeds = require('../feeds')
const cronP = require('../cron-match')
const botCred = require('../botCredential')
// 「全部群聊 / 全部私聊」展开真源（与 subscribe.js / tasks.js 共用同一套口径）
const allTargets = require('../allTargets')

const COL_SUB = 'keyword_subs'
const COL_CFG = 'bot_config'
const KW_CFG_TYPE = 'keyword_subscribe'
const KW_SOURCES = ['sina_news', 'weibo', 'baidu_news', 'zhihu']
const KW_SOURCE_LABELS = { sina_news: '新浪新闻', weibo: '微博', baidu_news: '百度新闻', zhihu: '知乎' }
const KW_DEFAULT_SOURCES = ['sina_news', 'baidu_news']
const KW_MAX_KEYWORDS = 20
const KW_PUSH_DEFAULT = 'group'
const KW_STYLE_LIST = 'list'
const KW_STYLE_CARD = 'card'

function kwWhere(user, extra) {
  const appId = String((user && user.botAppId) || '').trim()
  return Object.assign(appId ? { botAppId: appId } : { botAppId: '__NO_BOT__' }, extra || {})
}
function normPushTo(v) { return v === 'c2c' ? 'c2c' : (v === 'channel' ? 'channel' : KW_PUSH_DEFAULT) }
function normStyle(v) { return String(v == null ? '' : v).trim() === KW_STYLE_CARD ? KW_STYLE_CARD : KW_STYLE_LIST }
function styleLabel(v) { return normStyle(v) === KW_STYLE_CARD ? '图片卡片' : '文字列表' }
function normSources(arr) {
  const out = (Array.isArray(arr) ? arr : []).filter(function (s) { return KW_SOURCES.indexOf(String(s)) >= 0 })
  return out.length ? out : KW_DEFAULT_SOURCES.slice()
}
function splitKeywords(raw) {
  const arr = Array.isArray(raw) ? raw : String(raw == null ? '' : raw).split(/[\s,，、]+/)
  return arr.map(function (s) { return String(s || '').trim() }).filter(Boolean).slice(0, KW_MAX_KEYWORDS)
}
// 5 段标准 cron（只用于「到点判定」，不引第三方库）
function validCron(cron) {
  if (typeof cron !== 'string') return false
  const parts = cron.trim().split(/\s+/)
  if (parts.length !== 5) return false
  for (const p of parts) {
    if (!p) return false
    if (!/^[\d*?,\/-]+$/.test(p)) return false
  }
  return true
}
// 订阅级推送时间归一：'' = 跟随全局；非法值统一夹成 ''（读取路径绝不把坏表达式传给调度器）
function subCron(v) {
  const s = String(v == null ? '' : v).trim()
  if (!s) return ''
  return validCron(s) ? s : ''
}
function kwDeco(r) {
  const o = r || {}
  const pushTo = normPushTo(o.pushTo)
  return {
    _id: o._id || '',
    id: o._id || '',
    groupOpenid: o.groupOpenid || '',
    channelId: o.channelId || '',
    userOpenid: o.userOpenid || '',
    c2cAll: o.c2cAll === true,
    groupAll: o.groupAll === true,
    userName: o.userName || '',
    keywords: Array.isArray(o.keywords) ? o.keywords : [],
    sources: Array.isArray(o.sources) && o.sources.length ? o.sources : KW_DEFAULT_SOURCES.slice(),
    pushTo: pushTo,
    pushToLabel: pushTo === 'channel' ? '推到频道' : (pushTo === 'c2c' ? '私聊成员' : '发到群'),
    style: normStyle(o.style),
    styleLabel: styleLabel(o.style),
    cron: subCron(o.cron),
    enabled: o.enabled !== false,
    createdAt: o.createdAt || null,
    updatedAt: o.updatedAt || null,
  }
}
function targetLabelOf(d) {
  if (!d) return ''
  if (d.pushTo === 'channel') return '频道 ' + String(d.channelId || '').slice(0, 12)
  if (d.pushTo === 'c2c') return d.c2cAll ? '私聊 · 全部用户' : ('私聊 ' + String(d.userOpenid || '').slice(0, 12))
  if (d.groupAll) return '群 · 全部群聊'
  return '群 ' + String(d.groupOpenid || '').slice(0, 12) + (d.userOpenid ? (' @' + String(d.userOpenid).slice(0, 8)) : '（群广播）')
}

async function getCfg(coll, appId) {
  const rows = await coll(COL_CFG).find({ appId: String(appId || ''), type: KW_CFG_TYPE }).toArray()
  return (rows && rows[0]) || {}
}

// 兜底新闻必须显式标注：检索接口异常时抓到的是「最新滚动新闻」，不是关键词命中结果。
// 绝不静默把不相关内容当关键词快讯发出去（抓不到就如实讲，是本项目铁律）。
// 判定与文案收口在 feeds.kwFetchNotice：新闻速递（tasks.js）走同一份，避免两处漂移。
function kwFetchNotice(fetched) {
  return feeds.kwFetchNotice(fetched)
}

// ── 单条执行：手动「按定时规则跑一遍」与定时 scanDue 共用这一条路径 ──
// 抽出来的原因：两份实现必然漂移（手动能推、定时漏推），这类 bug 在订阅域已经踩过一次。
async function runOneKw(rec, cfg, opts) {
  const o = opts || {}
  const d = kwDeco(rec)
  const max = Math.min(10, Math.max(1, Number(o.maxItems || cfg.maxItems) || 5))
  const diag = []
  let fetched = null
  try {
    fetched = await feeds.kwFetchItems(d.keywords, d.sources, max, diag)
  } catch (e) {
    fetched = { items: [], used: [], reasons: [String((e && e.message) || e)] }
  }
  if (!fetched.items.length) {
    return { ok: false, reason: (fetched.reasons || []).slice(0, 2).join('；') || '源未返回条目', diag: diag }
  }
  const body = fetched.items.map(function (x, i) {
    return (i + 1) + '. [' + String(x.title || '').slice(0, 80) + '](' + String(x.url || '') + ')'
  }).join('\n')
  const notice = kwFetchNotice(fetched)
  const markdown = '📡 **关键词快讯** · ' + d.keywords.join('、') + '\n\n' + (notice ? notice + '\n\n' : '') + body

  // ──「全部群聊 / 全部私聊」：推送时动态展开为真实目标名单（非快照）──
  // 展开失败或空名单一律判失败，不把无目标计成推送成功。
  const isAll = d.pushTo === 'c2c' ? d.c2cAll : (d.pushTo === 'group' ? d.groupAll : false)
  let targets = []
  if (isAll) {
    const kind = d.pushTo === 'c2c' ? 'c2c' : 'group'
    try {
      targets = await allTargets.expandTargets(o.coll, rec.botAppId, kind)
    } catch (e) {
      return { ok: false, reason: '展开' + allTargets.allLabel(kind) + '失败：' + String((e && e.message) || e), diag: diag }
    }
    if (!targets.length) {
      return { ok: false, reason: kind === 'c2c'
        ? '当前没有私聊过机器人的用户，无法推送「全部私聊」'
        : '当前没有可用的群，无法推送「全部群聊」', diag: diag }
    }
  } else {
    targets = [{ type: d.pushTo, id: d.pushTo === 'channel' ? d.channelId : (d.pushTo === 'c2c' ? d.userOpenid : d.groupOpenid) }]
  }

  let qq = null
  try { qq = require('../qqClient') } catch (e) { qq = null }
  if (!qq) return { ok: false, reason: '未加载 QQ 客户端模块', diag: diag }

  // 🚨 定时侧（scanDue）脱离 /api，没有 AsyncLocalStorage 上下文：不按订阅自己的
  //    botAppId 重绑凭据就会走 MOCK。缺凭据直接判失败，不调用 QQ 接口。
  const gate = await botCred.resolve(o.coll, String(rec.botAppId || '').trim())
  if (!gate.ok) return { ok: false, reason: gate.err, diag: diag }
  const sent = await botCred.run(gate, async function () {
    const rs = []
    for (const t of targets) {
      let r = null
      if (t.type === 'channel') r = await qq.sendChannelMessage(t.id, markdown)
      else if (t.type === 'c2c') r = await qq.sendC2cMessage(t.id, markdown)
      else r = await qq.sendGroupMessage(t.id, markdown)
      // 🚨 真发成功即留档本地库（桌面消息页唯一数据源；官方无历史拉取）。
      //    MOCK / 失败 / channel 一律不写；归属用订阅记录自身的 botAppId/ownerUserId。
      if (r && r.ok && r.configured !== false && r.data &&
          (r.data.message_id || r.data.messageId || r.data.noContent) && t.type !== 'channel') {
        try {
          const pr = require('../pushRecord')
          await pr.recordPushOut({
            coll: o.coll, botAppId: rec.botAppId, ownerUserId: rec.ownerUserId,
            targetType: t.type === 'c2c' ? 'c2c' : 'group', targetId: t.id,
            body: markdown, mode: 'markdown',
            msgId: String(r.data.message_id || r.data.messageId || ''),
          })
        } catch (e) { /* 留档失败不影响发送结果 */ }
      }
      rs.push(r)
    }
    return rs
  })
  if (!sent.ok) return { ok: false, reason: sent.err, diag: diag }
  const rs = sent.value || []

  // 三级判定：ok + configured + message_id（MOCK 一律判失败）。
  // 单聊 qqClient 回 messageId（驼峰）；单聊成功还常为 HTTP 204 No Content（官方无 message_id，
  // noContent=true 即已送达）——缺 id 绝不判失败，否则降级重发会一次连发多条重复推送。
  const good = function (r) {
    return !!(r && r.ok && r.configured !== false && r.data &&
      (r.data.message_id || r.data.messageId || r.data.noContent))
  }
  const results = rs.map(function (r) {
    return { ok: good(r), reason: String((r && (r.error || r.message)) || 'MOCK 模式未真正下发') }
  })
  const summ = allTargets.summarize(results, isAll)
  if (!summ.ok) return { ok: false, reason: summ.err || results[0].reason, diag: diag }
  return { ok: true, count: fetched.items.length, used: fetched.used || [], diag: diag,
    note: summ.note, sentTargets: targets.length }
}

// ══════════════════════════════════════════════════════════════════════════
// 定时侧执行器（供 scheduler.js 调用）
//
// 到点判定用 5 段 cron 逐条匹配（记录级 cron 优先，空则跟随全局配置）。
// 去重键 = 「计划日期 + 计划时刻」（planKey），不是「当前分钟」——
// 后者会让 tick 在 08:00 跑完后 08:01 又判一次「没跑过」，一分钟内连推两条。
// ══════════════════════════════════════════════════════════════════════════
async function scanDue(coll, opts) {
  const o = opts || {}
  const nowMs = Number(o.now) || Date.now()
  const now = new Date(nowMs)
  const planKey = cronP.planKeyOf(nowMs)
  const parts = cronP.bjPartsOf(nowMs)
  const force = !!o.force
  const limit = Math.max(1, Math.min(50, Number(o.limit) || 20))

  const w = { enabled: { $ne: false } }
  if (o.botAppId) w.botAppId = String(o.botAppId)
  const rows = await coll(COL_SUB).find(w).toArray()
  const out = { scanned: rows.length, due: 0, pushed: 0, failed: 0, skipped: 0, details: [] }
  const cfgCache = {}
  async function cfgOf(appId) {
    const k = String(appId || '')
    if (!(k in cfgCache)) cfgCache[k] = await getCfg(coll, k).catch(function () { return {} })
    return cfgCache[k] || {}
  }

  for (const rec of rows.slice(0, limit)) {
    const cfg = await cfgOf(rec.botAppId)
    // 全局关闭 ⇒ 该 app 下所有关键词订阅都不跑（与手动「按定时规则跑一遍」同一判据）
    if (cfg && cfg.enabled === false) { out.skipped++; continue }
    const expr = String(rec.cron || '').trim() || String(cfg.cron || '0 8 * * *')
    if (!force && !cronP.cronMatches(expr, parts)) { out.skipped++; continue }
    if (!force && String(rec.lastFireKey || '') === planKey) { out.skipped++; continue }
    out.due++

    const r = await runOneKw(rec, cfg, { maxItems: cfg.maxItems, coll: coll })
    if (!r.ok) {
      out.failed++
      // 失败也记 lastFireKey：避免同一分钟内反复重试打爆源站；
      // lastError 留痕，供列表页显示「上次为什么没推」
      await coll(COL_SUB).updateOne({ _id: rec._id }, {
        $set: { lastFireKey: planKey, lastRunAt: now, lastError: String(r.reason || '').slice(0, 200), updateTime: now },
      })
      out.details.push({ id: rec._id, ok: false, reason: r.reason })
      continue
    }
    await coll(COL_SUB).updateOne({ _id: rec._id }, {
      $set: {
        lastFireKey: planKey, lastRunAt: now, lastPushAt: now,
        pushCount: (Number(rec.pushCount) || 0) + 1,
        lastPushTitle: '关键词快讯 · ' + r.count + ' 条',
        lastError: '', updateTime: now,
      },
    })
    out.pushed++
    out.details.push({ id: rec._id, ok: true, count: r.count, used: r.used || [] })
  }
  return out
}

function regAll(reg) {
  // ── 全局配置：读 ──
  reg('keyword_subscribe/config_get', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return fail('未绑定激活机器人，请先选择机器人', 401)
    const cfg = await getCfg(coll, user.botAppId)
    if (!cfg._id) {
      return ok({
        config: {
          enabled: false, sources: KW_DEFAULT_SOURCES.slice(), maxItems: 5, cron: '0 8 * * *',
          pushTargetType: 'group', pushTargetId: '', pushTo: KW_PUSH_DEFAULT,
        },
        meta: { sources: KW_SOURCES.map(function (k) { return { key: k, label: KW_SOURCE_LABELS[k] } }), maxKeywords: KW_MAX_KEYWORDS },
      })
    }
    const pushTo = normPushTo(cfg.pushTo)
    return ok({
      config: {
        enabled: cfg.enabled !== false,
        sources: normSources(cfg.sources),
        maxItems: Number(cfg.maxItems) || 5,
        cron: cfg.cron || '0 8 * * *',
        // pushTargetType 一律由 pushTo 派生：两字段各自归一会出现「pushTo=group 但 type=channel」的矛盾记录
        pushTargetType: pushTo === 'channel' ? 'channel' : 'group',
        pushTargetId: cfg.pushTargetId || '',
        pushTo: pushTo,
      },
      meta: { sources: KW_SOURCES.map(function (k) { return { key: k, label: KW_SOURCE_LABELS[k] } }), maxKeywords: KW_MAX_KEYWORDS },
    })
  })

  // ── 全局配置：存（upsert + 回读）──
  reg('keyword_subscribe/config_set', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return fail('未绑定激活机器人，请先选择机器人', 401)
    const sources = normSources(payload.sources)
    const maxItems = Math.min(20, Math.max(1, Number(payload.maxItems) || 5))
    const cronRaw = String(payload.cron || '0 8 * * *').trim()
    // 非法 cron 直接拒收：存进去就是「启用着却永不推送」的静默死订阅
    if (!validCron(cronRaw)) return fail('定时表达式格式不正确（需 5 段标准 cron，如 0 8 * * *）', 400)
    const pushTo = normPushTo(payload.pushTo)
    const pushTargetId = String(payload.pushTargetId || '').trim()
    if (pushTo === 'channel' && !pushTargetId) {
      return fail('默认推送方式选了「推到频道」，请先选择具体频道', 400)
    }
    const patch = {
      enabled: payload.enabled !== false,
      sources: sources, maxItems: maxItems, cron: cronRaw,
      pushTo: pushTo,
      pushTargetType: pushTo === 'channel' ? 'channel' : 'group',
      pushTargetId: pushTargetId,
      updateTime: new Date(),
    }
    const cur = await getCfg(coll, user.botAppId)
    if (cur && cur._id) {
      await coll(COL_CFG).updateOne({ _id: cur._id }, { $set: patch })
    } else {
      await coll(COL_CFG).insertOne(Object.assign({ _id: newId('kwcfg'), appId: user.botAppId, type: KW_CFG_TYPE, createTime: new Date() }, patch))
    }
    const back = await getCfg(coll, user.botAppId)
    if (!back || !back._id || String(back.cron || '') !== cronRaw) return fail('配置写入未生效，请重试', 500)
    return ok({
      config: {
        enabled: back.enabled !== false, sources: normSources(back.sources), maxItems: Number(back.maxItems) || 5,
        cron: back.cron, pushTo: normPushTo(back.pushTo), pushTargetId: String(back.pushTargetId || ''),
        pushTargetType: normPushTo(back.pushTo) === 'channel' ? 'channel' : 'group',
      },
    }, '配置已保存')
  })

  // ── 订阅列表 ──
  reg('keyword_subscribe/list', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const go = String(payload.groupOpenid || '').trim()
    const extra = go ? { groupOpenid: go } : {}
    const rows = await coll(COL_SUB).find(kwWhere(user, extra)).toArray()
    const list = rows.map(function (r) { return kwDeco(r) })
      .sort(function (a, b) { return new Date(b.createdAt || 0) - new Date(a.createdAt || 0) })
    return ok({ list: list, total: list.length })
  })

  // ── 新增（管理端代加 / 自助订阅共用底层）──
  async function addKw(user, coll, p) {
    let groupOpenid = String(p.groupOpenid || '').trim()
    let userOpenid = String(p.userOpenid || '').trim()
    const channelId = String(p.channelId || '').trim()
    const keywords = splitKeywords(p.keywords)
    const pushTo = normPushTo(p.pushTo)
    // 「全部用户 / 全部群聊」：推送时动态展开为当前真实名单（名单不是快照）
    const c2cAll = pushTo === 'c2c' && p.c2cAll === true
    const groupAll = pushTo === 'group' && p.groupAll === true
    if (!keywords.length) return fail('请至少填写一个关键词', 400)
    if (pushTo === 'channel') {
      if (!channelId) return fail('请选择频道', 400)
    } else if (pushTo === 'c2c') {
      if (!c2cAll && !userOpenid) return fail('缺少订阅成员标识（私聊需要成员 OpenID）', 400)
    } else if (!groupAll && !groupOpenid) return fail('请选择群', 400)
    // 目标字段按 pushTo 归一，残留旧目标会让后续 test_push 的分支走错
    if (pushTo === 'c2c') groupOpenid = ''
    if (c2cAll) { userOpenid = ''; groupOpenid = '' }
    if (groupAll) { groupOpenid = ''; userOpenid = '' }
    const rawCron = String(p.cron == null ? '' : p.cron).trim()
    if (rawCron && !validCron(rawCron)) return fail('推送时间表达式不正确（需 5 段标准 cron，如 0 8 * * *）', 400)
    // 去重键：见文件头
    const dedupe = pushTo === 'channel'
      ? kwWhere(user, { channelId: channelId })
      : (pushTo === 'c2c'
        ? (c2cAll ? kwWhere(user, { pushTo: 'c2c', c2cAll: true }) : kwWhere(user, { pushTo: 'c2c', userOpenid: userOpenid }))
        : (groupAll ? kwWhere(user, { pushTo: 'group', groupAll: true })
          : (userOpenid
            ? kwWhere(user, { groupOpenid: groupOpenid, userOpenid: userOpenid })
            : kwWhere(user, { groupOpenid: groupOpenid }))))
    const existing = await coll(COL_SUB).find(dedupe).toArray()
    const sources = normSources(p.sources)
    if (existing.length) {
      const one = existing[0]
      const patch = {
        keywords: keywords, sources: sources, pushTo: pushTo, style: normStyle(p.style),
        enabled: true, updateTime: new Date(),
      }
      // cron 只在显式传了才改：否则成员重复发「订阅 关键词」会静默清掉后台设的自定义时间
      if (p.cron !== undefined) patch.cron = rawCron
      if (pushTo === 'channel') { patch.channelId = channelId; patch.groupOpenid = '' } else { patch.groupOpenid = groupOpenid; patch.channelId = '' }
      // c2cAll / groupAll 必须显式写（含 false）：「全部 → 指定目标」时旧 true 残留会继续按全部展开
      if (pushTo === 'c2c') { patch.c2cAll = c2cAll; patch.userOpenid = userOpenid } else { patch.c2cAll = false }
      if (pushTo === 'group') { patch.groupAll = groupAll } else { patch.groupAll = false }
      await coll(COL_SUB).updateOne({ _id: one._id }, { $set: patch })
      const back = await coll(COL_SUB).findOne({ _id: one._id })
      return ok({ id: one._id, item: kwDeco(back || one), updated: true }, '已更新该成员的关键词订阅')
    }
    const doc = Object.assign({ _id: newId('kw') }, { ownerUserId: user.uid || '', botAppId: user.botAppId || '' }, {
      groupOpenid: pushTo === 'channel' ? '' : groupOpenid,
      channelId: pushTo === 'channel' ? channelId : '',
      userOpenid: userOpenid,
      c2cAll: c2cAll,
      groupAll: groupAll,
      userName: String(p.userName || '').trim(),
      keywords: keywords,
      sources: sources,
      pushTo: pushTo,
      style: normStyle(p.style),
      cron: rawCron, // '' = 跟随全局默认
      enabled: true,
      createdAt: new Date(),
      updateTime: new Date(),
    })
    await coll(COL_SUB).insertOne(doc)
    const back = await coll(COL_SUB).findOne({ _id: doc._id })
    if (!back) return fail('订阅写入未生效，请重试', 500)
    return ok({ id: doc._id, item: kwDeco(back) }, '已添加关键词订阅')
  }

  reg('keyword_subscribe/add', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return fail('未绑定激活机器人，请先选择机器人', 401)
    return await addKw(user, coll, payload)
  })

  // ── 编辑（白名单逐字段；非法 cron 拒收）──
  reg('keyword_subscribe/update', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const id = String(payload.id || '').trim()
    if (!id) return fail('缺少订阅 ID', 400)
    const rec = await coll(COL_SUB).findOne({ _id: id })
    if (!rec) return fail('订阅不存在', 404)
    if (String(rec.botAppId || '') !== String(user.botAppId || '')) return fail('无权修改该订阅', 403)
    const has = function (k) { return Object.prototype.hasOwnProperty.call(payload || {}, k) }
    const patch = { updateTime: new Date() }
    if (has('keywords')) patch.keywords = splitKeywords(payload.keywords)
    if (has('sources')) patch.sources = normSources(payload.sources)
    if (has('pushTo')) patch.pushTo = normPushTo(payload.pushTo)
    if (has('channelId')) patch.channelId = String(payload.channelId || '').trim()
    if (has('groupOpenid')) patch.groupOpenid = String(payload.groupOpenid || '').trim()
    if (has('userOpenid')) patch.userOpenid = String(payload.userOpenid || '').trim()
    if (has('c2cAll')) patch.c2cAll = payload.c2cAll === true
    if (has('groupAll')) patch.groupAll = payload.groupAll === true
    if (has('userName')) patch.userName = String(payload.userName || '').trim()
    if (has('enabled')) patch.enabled = !!payload.enabled
    if (has('style')) patch.style = normStyle(payload.style)
    if (has('cron')) {
      const raw = String(payload.cron == null ? '' : payload.cron).trim()
      if (raw && !validCron(raw)) return fail('推送时间表达式不正确（需 5 段标准 cron，如 0 8 * * *）', 400)
      patch.cron = raw
    }
    await coll(COL_SUB).updateOne({ _id: id }, { $set: patch })
    const back = await coll(COL_SUB).findOne({ _id: id })
    if (!back) return fail('更新后回读失败，请重试', 500)
    return ok({ item: kwDeco(back) }, '已更新')
  })

  // ── 删除 ──
  reg('keyword_subscribe/remove', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const id = String(payload.id || '').trim()
    if (!id) return fail('缺少订阅 ID', 400)
    const rec = await coll(COL_SUB).findOne({ _id: id })
    if (!rec) return fail('订阅不存在', 404)
    if (String(rec.botAppId || '') !== String(user.botAppId || '')) return fail('无权删除该订阅', 403)
    await coll(COL_SUB).deleteOne({ _id: id })
    const back = await coll(COL_SUB).findOne({ _id: id })
    if (back) return fail('删除未生效，请重试', 500)
    return ok({ id: id }, '已删除')
  })

  // ── 测试推送：真抓 + 真发；不发则如实失败 ──
  reg('keyword_subscribe/test_push', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const id = String(payload.id || '').trim()
    if (!id) return fail('缺少订阅 ID', 400)
    const rec = await coll(COL_SUB).findOne({ _id: id })
    if (!rec) return fail('订阅不存在', 404)
    const d = kwDeco(rec)
    if (String(rec.botAppId || '') !== String(user.botAppId || '')) return fail('该订阅不属于当前机器人', 403)
    const keywords = d.keywords || []
    if (!keywords.length) return fail('该订阅没有关键词', 400)
    const maxItems = Math.min(20, Math.max(1, Number(payload.maxItems) || 5))
    const diag = []
    const fetched = await feeds.kwFetchItems(keywords, d.sources, maxItems, diag)
    const items = fetched.items
    if (!items.length) {
      const labels = d.sources.map(function (k) { return KW_SOURCE_LABELS[k] || k })
      return fail(
        '抓取未返回内容（关键词：' + keywords.join('、') + '；已尝试来源：' + labels.join('、') + '）。' +
        (fetched.reasons.length ? ('原因：' + fetched.reasons.slice(0, 3).join('；')) : '可能该关键词暂无结果，可换关键词或稍后重试。'),
        502
      )
    }
    // 目标校验前置：宁可在这一步报「缺目标」，也不要等发送时才炸
    if (d.pushTo === 'channel' && !d.channelId) return fail('该订阅缺少频道目标', 400)
    if (d.pushTo === 'c2c' && !d.userOpenid && !d.c2cAll) return fail('该订阅缺少成员 OpenID', 400)
    if (d.pushTo === 'group' && !d.groupOpenid && !d.groupAll) return fail('该订阅缺少群目标', 400)

    // 「全部」动态展开为真实目标（与定时 scanDue 同一口径）
    const isAll = d.pushTo === 'c2c' ? d.c2cAll : (d.pushTo === 'group' ? d.groupAll : false)
    let targets = []
    if (isAll) {
      const kind = d.pushTo === 'c2c' ? 'c2c' : 'group'
      try {
        targets = await allTargets.expandTargets(coll, rec.botAppId, kind)
      } catch (e) {
        return fail('展开' + allTargets.allLabel(kind) + '失败：' + String((e && e.message) || e), 502)
      }
      if (!targets.length) return fail(kind === 'c2c'
        ? '当前没有私聊过机器人的用户，无法测试「全部私聊」'
        : '当前没有可用的群，无法测试「全部群聊」', 400)
    } else {
      targets = [{ type: d.pushTo, id: d.pushTo === 'channel' ? d.channelId : (d.pushTo === 'c2c' ? d.userOpenid : d.groupOpenid) }]
    }

    const usedSources = fetched.used.length ? fetched.used : d.sources
    const usedLabels = usedSources.map(function (k) { return KW_SOURCE_LABELS[k] || k })
    const head = '📡 **关键词快讯**（测试推送）'
    const body = items.map(function (x, i) {
      return (i + 1) + '. [' + String(x.title || '').slice(0, 80) + '](' + String(x.url || '') + ')'
    }).join('\n')
    const notice = kwFetchNotice(fetched)
    const markdown = head + '\n来源：' + usedLabels.join('、') + '\n\n' + (notice ? notice + '\n\n' : '') + body
    // 真发：按订阅自己的 botAppId 重绑凭据，走与订阅相同的三级判定（MOCK 判失败）
    let qq = null
    try { qq = require('../qqClient') } catch (e) { qq = null }
    if (!qq) return fail('未加载 QQ 客户端模块', 500)
    const gate = await botCred.resolve(coll, String(rec.botAppId || '').trim())
    if (!gate.ok) return fail(gate.err, 502)
    const sent = await botCred.run(gate, async function () {
      const rs = []
      for (const t of targets) {
        let r = null
        try {
          if (t.type === 'channel') r = await qq.sendChannelMessage(t.id, markdown)
          else if (t.type === 'c2c') r = await qq.sendC2cMessage(t.id, markdown)
          else r = await qq.sendGroupMessage(t.id, markdown)
        } catch (e) {
          r = { ok: false, error: String((e && e.message) || e) }
        }
        // 🚨 测试推送真发成功同样留档（与定时 scanDue 同口径，桌面会话里才看得到）
        if (r && r.ok && r.configured !== false && r.data &&
            (r.data.message_id || r.data.messageId || r.data.noContent) && t.type !== 'channel') {
          try {
            const pr = require('../pushRecord')
            await pr.recordPushOut({
              coll, botAppId: rec.botAppId, ownerUserId: rec.ownerUserId,
              targetType: t.type === 'c2c' ? 'c2c' : 'group', targetId: t.id,
              body: markdown, mode: 'markdown',
              msgId: String(r.data.message_id || r.data.messageId || ''),
            })
          } catch (e) { /* 留档失败不影响发送结果 */ }
        }
        rs.push(r)
      }
      return rs
    })
    if (!sent.ok) return fail(sent.err, 502)
    const rs = sent.value || []
    const good = function (r) {
      return !!(r && r.ok && r.configured !== false && r.data &&
        (r.data.message_id || r.data.messageId || r.data.noContent))
    }
    const results = rs.map(function (r) {
      return { ok: good(r), reason: String((r && (r.error || r.message)) || 'MOCK 模式未真正下发') }
    })
    const summ = allTargets.summarize(results, isAll)
    if (!summ.ok) return fail(summ.err || (results[0] && results[0].reason) || '发送失败', 502)
    const audit = (typeof qq.auditNoteOf === 'function') ? qq.auditNoteOf(rs[0]) : ''
    return ok({
      pushed: true, count: items.length, target: d.pushTo, targetLabel: targetLabelOf(d),
      style: d.style, styleLabel: styleLabel(d.style),
      usedSources: usedLabels, diag: diag.slice(0, 6), sentTargets: targets.length,
    }, (audit ? '未送达' + targetLabelOf(d) + '：' + audit : ('已推送到' + targetLabelOf(d))) +
      '（' + items.length + ' 条 · 测试' + (summ.note ? ' · ' + summ.note : '') + '）')
  })

  // ── 抓取探测（只抓不发）：逐源回答「哪个源真的能出数」──
  reg('keyword_subscribe/fetch_probe', async ({ user, payload }) => {
    const g = guard(user); if (g) return g
    const keywords = splitKeywords(payload.keywords || payload.kw || '测试')
    if (!keywords.length) return fail('缺少关键词', 400)
    const sources = normSources(payload.sources)
    const maxItems = Math.min(20, Math.max(1, Number(payload.maxItems) || 5))
    const diag = []
    const r = await feeds.kwFetchItems(keywords, sources, maxItems, diag)
    // 再逐源单独试一遍：诊断要回答「哪个源能出数」，而不只是「整体有没有结果」
    const perSource = []
    for (const src of KW_SOURCES) {
      const one = []
      let n = 0
      try {
        const rr = await feeds.kwFetchItems([keywords[0]], [src], maxItems, one)
        n = rr.items.length
        if (!n && rr.reasons.length) one.push({ tag: 'kw:' + src + ':why', status: 0, msg: rr.reasons[0] })
      } catch (e) { n = -1 }
      perSource.push({ src: src, label: KW_SOURCE_LABELS[src] || src, count: n, diag: one.slice(0, 4) })
    }
    const usedLabels = r.used.map(function (k) { return KW_SOURCE_LABELS[k] || k })
    return ok({
      keywords: keywords, probeWord: keywords[0],
      configured: sources.map(function (k) { return KW_SOURCE_LABELS[k] || k }),
      used: usedLabels,
      count: r.items.length,
      sample: r.items.slice(0, 5),
      reasons: r.reasons,
      perSource: perSource,
      diag: diag.slice(0, Math.max(1, Number(payload.diagLimit) || 24)),
    }, r.items.length ? ('抓到 ' + r.items.length + ' 条（出数源：' + (usedLabels.join('、') || '无') + '）') : '所有源都没抓到内容')
  })

  // ── 立即按定时规则跑一遍（手动触发口；与定时 scanDue 共用 runOneKw，判定完全一致）──
  reg('keyword_subscribe/run_scheduled', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return fail('未绑定激活机器人，请先选择机器人', 401)
    const cfg = await getCfg(coll, user.botAppId)
    if (!cfg || cfg.enabled === false) return fail('关键词订阅未启用（请先在配置里打开）', 400)
    const rows = await coll(COL_SUB).find(kwWhere(user, { enabled: true })).toArray()
    if (!rows.length) return fail('还没有启用中的关键词订阅', 400)
    const out = { checked: rows.length, pushed: 0, failed: 0, results: [] }
    for (const rec of rows.slice(0, 20)) {
      const r = await runOneKw(rec, cfg, { maxItems: cfg.maxItems, coll: coll })
      if (r.ok) { out.pushed++; out.results.push({ id: rec._id, ok: true, count: r.count, used: r.used || [] }) }
      else { out.failed++; out.results.push({ id: rec._id, ok: false, reason: r.reason }) }
    }
    return ok(out, '本轮检查 ' + out.checked + ' 条：成功 ' + out.pushed + '，失败 ' + out.failed)
  })
}

module.exports = {
  regAll, kwDeco, KW_SOURCES, KW_SOURCE_LABELS, KW_DEFAULT_SOURCES,
  // 定时侧
  scanDue,
}
