// subscribe/* actions：订阅中心（动态订阅 / 公众号 / 汇总 / 历史）
//
// 归属铁律（与小程序云端完全一致）：
//   查询/判权**只用 botAppId**，ownerUserId 仅作审计写回。
//   理由：QQ 端（webhook → 跨函数调用）没有小程序登录态、拿不到 userId；
//   若按 {ownerUserId, botAppId} 双条件查，QQ 端写的订阅在桌面端「看不见」、反之亦然 ——
//   同一条订阅因入口不同而分裂成两份，比隔离不足更糟。而 user_bots.appId 库内全局唯一
//   ⇒ 单按 botAppId 隔离，强度与双键等价，不会串号。
//
// 另一条铁律：**抓不到就如实讲**。所有 check/send 失败都带可读原因 + 原始错误留痕，
// 绝不把「我抓不到」说成「没有新内容」。
const { guard, ok, fail, newId } = require('./_common')
const feeds = require('../feeds')
const subCard = require('../subCard')
// 判新唯一真源：指纹集合 + 时间水位，取代按 id 位置截断的旧游标（乱序历史源会反复全量推）
const subCursor = require('../subCursor')
// 「全部群聊 / 全部私聊」哨兵展开真源（与 keyword.js / tasks.js 共用同一套口径）
const allTargets = require('../allTargets')

const COL_SUB = 'subscribe_sources'
const COL_CFG = 'bot_config'
const MP_CFG_TYPE = 'wechat_mp_source'
const SUB_TYPES = ['bilibili', 'weibo', 'wechatMp']
const SUB_TYPE_LABEL = { bilibili: 'B站UP主', weibo: '微博博主', wechatMp: '公众号' }
const MP_DIGEST_HOURS = [6, 8, 12, 18, 20, 22]
const MAX_PENDING = 20
const LOG_MAX = 60
const AGG_MAX = 8
const DAY_LABEL = ['日', '一', '二', '三', '四', '五', '六']
const DIGEST_TPLS = ['plain', 'card', 'daily', 'literary', 'tech', 'mini']
const DIGEST_TPL_DEF = 'plain'
const DIGEST_TPL_META = {
  plain: { name: '简约版', icon: '📄', desc: '纯文字，极简清爽' },
  card: { name: '卡片版', icon: '🎴', desc: '带封面与摘要，视觉强' },
  daily: { name: '日报版', icon: '📰', desc: '分组编号，像报纸' },
  literary: { name: '文艺版', icon: '🌸', desc: '留白排版，有诗意' },
  tech: { name: '科技版', icon: '💻', desc: '终端风，极客感' },
  mini: { name: '极简版', icon: '🎯', desc: '只有标题+链接' },
}

// ── 归属：只按 botAppId（缺 appId ⇒ 永不命中的条件，绝不退化成全表）──
function subWhere(user, extra) {
  const appId = String((user && user.botAppId) || '').trim()
  const base = appId ? { botAppId: appId } : { botAppId: '__NO_BOT__' }
  return Object.assign(base, extra || {})
}
function auditScope(user) {
  return { ownerUserId: (user && user.uid) || '', botAppId: (user && user.botAppId) || '' }
}
// 🚨 私聊目标（c2c）2026-11-18：个人用户也要能订阅推送。
// 三种目标共用 pushTargetType + pushTargetId 真值；c2c 另写 userOpenid 兼容旧读法。
// 绝不把 c2c 归一成 group —— 那会把私聊消息发到同名群里（真事故口径）。
function normTargetType(v) {
  const s = String(v || '').trim()
  return s === 'channel' || s === 'c2c' ? s : 'group'
}
function subTarget(rec) {
  const r = rec || {}
  const type = normTargetType(r.pushTargetType)
  const id = String(r.pushTargetId || (type === 'group' ? (r.groupId || '') : '') || r.userOpenid || '').trim()
  const label = String(r.pushTargetLabel || (type === 'group' ? (r.groupName || '') : '') || '').trim()
  // 全部目标：哨兵 id 保留原值，展示标签用统一真源（不依赖客户端传 label）
  const all = allTargets.isAll(id) && (type === 'group' || type === 'c2c')
  return { type, id, label: all ? allTargets.allLabel(type) : label, all: all }
}
function targetFromPayload(p) {
  const e = p || {}
  const type = normTargetType(e.pushTargetType || e.targetType)
  const id = String(e.pushTargetId || e.targetId || (type === 'group' ? (e.groupId || '') : '') || e.userOpenid || '').trim()
  const rawLabel = String(e.pushTargetLabel || (type === 'group' ? (e.groupName || '') : '') || '').trim()
  const all = allTargets.isAll(id) && (type === 'group' || type === 'c2c')
  return { type, id, label: all ? allTargets.allLabel(type) : rawLabel, all: all }
}
function digestTplKey(v) {
  const s = String(v || '').trim()
  return DIGEST_TPLS.indexOf(s) >= 0 ? s : DIGEST_TPL_DEF
}
function daysOf(rec) {
  const a = Array.isArray(rec && rec.digestDays) ? rec.digestDays : []
  const out = []
  for (const d of a) {
    const n = Number(d)
    if (n >= 0 && n <= 6 && out.indexOf(n) < 0) out.push(n)
  }
  out.sort(function (x, y) { return x - y })
  return out
}
function daysText(days) {
  const a = Array.isArray(days) ? days : []
  if (!a.length) return '每天'
  if (a.length === 5 && a.join(',') === '1,2,3,4,5') return '工作日'
  if (a.length === 2 && a.join(',') === '0,6') return '周末'
  return '每周' + a.map(function (d) { return DAY_LABEL[d] || '' }).join('、')
}
function dayKey(ms) {
  const d = new Date((Number(ms) || Date.now()) + 8 * 3600 * 1000)
  const p = function (n) { return String(n).padStart(2, '0') }
  return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate())
}
function hhmm8(ms) {
  const d = new Date((Number(ms) || 0) + 8 * 3600 * 1000)
  const p = function (n) { return String(n).padStart(2, '0') }
  return p(d.getUTCHours()) + ':' + p(d.getUTCMinutes())
}
function agoText(ms) {
  const t = Number(ms) || 0
  if (!t) return ''
  const d = Date.now() - t
  if (d < 60000) return '刚刚'
  if (d < 3600000) return Math.floor(d / 60000) + ' 分钟前'
  if (d < 86400000) return Math.floor(d / 3600000) + ' 小时前'
  return Math.floor(d / 86400000) + ' 天前'
}
function feedHost(u) {
  const s = String(u || '').trim()
  if (!s) return ''
  const m = s.match(/^https?:\/\/([^/?#]+)/i)
  return m ? String(m[1] || '').slice(0, 80) : ''
}
// 技术错误串 → 用户能看懂的话（原始串仍留在 lastFeedError / lastPushError 供排障）
//
// 🚨 2026-11-07：旧版用 /未配置|文章源/ 一刀切，把「QQ 未配置凭据（MOCK 模式）」
//    也翻译成「未配置公众号文章源」⇒ B站订阅被误导去「文章源设置」，真正坏掉的
//    QQ 凭据链路永远看不见。现在按 kind=feed|push 分流：凭据类优先、公众号文案
//    必须精确命中、发送侧错误绝不套用抓取侧的解释。
function friendlyErr(err, kind) {
  const s = String(err || '').trim()
  if (!s) return ''
  // ① 凭据/机器人归属：不管出现在哪一侧，都不能说成「文章源没配」
  if (/QQ 未配置凭据|QQ API 未配置|MOCK 模式|AppID|AppSecret|App Secret|没有可用 QQ 凭据|缺少所属机器人|未绑定激活机器人/.test(s)) {
    return '本机未配置该机器人的 QQ 凭据（AppID / AppSecret），消息未下发；请到「我的机器人」添加并校验凭据'
  }
  // ② 发送侧：QQ 开放平台错误码 / 网络问题，按平台语义讲
  if (kind === 'push') {
    if (/11253|610009|平台未向本应用开放/.test(s)) return '平台未向本应用开放该接口，群主动消息无法下发'
    if (/100016/.test(s)) return '机器人 AppID / AppSecret 不正确，请到「我的机器人」重新填写并校验'
    if (/11298/.test(s)) return '本机公网 IP 不在该机器人的 IP 白名单里，请到 QQ 开放平台添加'
    if (/40034105|未绑定用户/.test(s)) return '目标用户/群未与该机器人建立会话，无法主动下发'
    if (/没有推送目标|缺少所属机器人|未提供|未加载/.test(s)) return s
    if (/message_id/.test(s)) return 'QQ 接口未返回 message_id，发送结果不确定（按失败处理，下一轮重试）'
    if (/超时|timeout|TIMEDOUT|ETIMEDOUT|请求超时|50[34]/.test(s)) return 'QQ 接口超时，稍后自动重试'
    if (/ENOTFOUND|ECONN|网络|network|DNS|socket/.test(s)) return 'QQ 接口网络异常，稍后自动重试'
    return 'QQ 消息发送失败' + (s.length <= 80 ? '：' + s : '')
  }
  // ③ 抓取侧：公众号自建服务必须明确命中（不能只凭「未配置」三个字）
  if (/公众号文章服务|文章源设置|自建服务|未配置公众号文章源/.test(s)) return '未配置公众号文章源，请到「文章源设置」配置'
  if (/聚合源|请在订阅里填写/.test(s)) return '微博需填写 https 聚合源(RSS)地址：微博无公开接口，匿名抓取被风控拦截'
  if (/432|-100|未登录|需要登录|请登录|登录后|login|身份/.test(s)) return '源平台需登录态，平台限制无法自动抓取'
  if (/-352|-799|412|限流|频繁|rate.?limit|风控|banned|触发风控/.test(s)) return '源平台限流，稍后自动重试'
  if (/超时|timeout|TIMEDOUT|ETIMEDOUT|请求超时|50[34]/.test(s)) return '抓取超时，稍后自动重试'
  if (/ENOTFOUND|ECONN|网络异常|network|DNS|socket/.test(s)) return '网络异常，稍后自动重试'
  return '抓取异常，已安排重试'
}
// 状态文案：抓取/发送失败 > 已推送 > 已建基线 > 已检查无可推 > 从未检查
function pushStatusText(x) {
  const r = x || {}
  const feedErr = String(r.lastFeedError || '')
  const sendErr = String(r.lastPushError || '')
  const err = feedErr || sendErr
  if (err) {
    const sendOnly = !!(sendErr && !feedErr)
    // 修复后残留的历史凭据错误：那次失败发生在旧代码下，之后已经有过一次正常检查，
    // 不能再写成「本轮发送失败」把用户指去配凭据。但也绝不冒充「已推送」——
    // pushCount / lastPushAt 一个都不动，等下次真发成功才清 lastPushError。
    const failAt = r.lastPushFailAt ? new Date(r.lastPushFailAt).getTime() : 0
    const checkAt = r.lastCheckedAt ? new Date(r.lastCheckedAt).getTime() : 0
    const cfgErr = /QQ 未配置凭据|QQ API 未配置|MOCK 模式|没有可用 QQ 凭据|App Secret|AppID/.test(sendErr)
    if (sendOnly && cfgErr && failAt && checkAt > failAt) {
      return '⚠️ 上次发送失败（' + agoText(failAt) + '，凭据问题）' +
        ' · 最近检查正常（' + agoText(checkAt) + '），暂无新内容可推；下次有新投稿会自动重试'
    }
    const who = sendOnly ? '发送' : '抓取'
    let text = '⚠️ 本轮' + who + '失败' +
      (r.lastPushAt ? '（上次推送 ' + agoText(new Date(r.lastPushAt).getTime()) + '）' : '') +
      '：' + friendlyErr(err, sendOnly ? 'push' : 'feed')
    // 抓取和发送都失败时别把发送失败藏起来（旧版只显示抓取错误）
    if (feedErr && sendErr) text += '；另有发送失败：' + friendlyErr(sendErr, 'push')
    return text
  }
  if (r.lastPushAt) {
    return '✅ 上次推送 ' + agoText(new Date(r.lastPushAt).getTime()) +
      '（累计 ' + (Number(r.pushCount) || 0) + ' 条）' + (r.lastPushNote ? ' · ' + String(r.lastPushNote) : '')
  }
  if (r.lastPushedItemId) return '⏳ 已建立基线，等待新投稿'
  if (r.lastCheckedAt) return '⏳ 已检查，暂无可推内容'
  return '⏳ 等待首次抓取'
}
function pendingOf(rec) {
  const a = Array.isArray(rec && rec.pendingItems) ? rec.pendingItems : []
  return a.filter(function (x) { return x && x.id }).slice(-MAX_PENDING)
}
function mergePending(rec, items) {
  const cur = pendingOf(rec)
  const seen = {}
  for (const x of cur) seen[x.id] = 1
  for (const x of (items || [])) if (x && x.id && !seen[x.id]) { cur.push(x); seen[x.id] = 1 }
  return cur.slice(-MAX_PENDING)
}
// 判新统一委托 subCursor：只返回「自上次成功推送后新增」的条目（新→旧）。
// 旧实现按 id 位置 break，遇到乱序历史源 / 游标滚出窗口会把整页历史当成新增反复下发。
function newItems(items, rec) {
  return subCursor.freshItems(items, rec)
}
function subDeco(x) {
  const t = subTarget(x)
  const tpl = digestTplKey(x.digestTpl)
  const days = daysOf(x)
  return {
    _id: x._id,
    id: x._id,
    pushTargetType: t.type,
    pushTargetId: t.id,
    pushTargetLabel: t.label,
    pushTargetTypeName: t.type === 'channel' ? '频道' : (t.type === 'c2c' ? '私聊' : '群'),
    type: x.type || 'bilibili',
    typeLabel: SUB_TYPE_LABEL[x.type] || '订阅源',
    // name / uid 是**列表卡片**直接绑定的字段（小程序 subscribe/index.wxml 与桌面列表都读它）；
    // targetName 是同一份数据的另一别名，两处都保留以免任一入口显示空白。
    name: x.name || ((SUB_TYPE_LABEL[x.type] || '') + (x.uid || '')),
    targetId: x.uid || '',
    targetName: x.name || ((SUB_TYPE_LABEL[x.type] || '') + (x.uid || '')),
    groupId: t.type === 'group' ? t.id : String(x.groupId || ''),
    groupName: t.type === 'group' ? t.label : String(x.groupName || ''),
    uid: x.uid || '',
    // 聚合源只回显 host：第三方 RSS 常把 token 放在 path/query，原样回显等于把凭据送到前端
    hasFeed: !!String(x.feedUrl || '').trim(),
    feedHost: feedHost(x.feedUrl),
    enabled: x.enabled !== false,
    createdAt: x.createdAt ? new Date(x.createdAt).toISOString() : '',
    pushCount: Number(x.pushCount) || 0,
    lastPushAt: x.lastPushAt ? new Date(x.lastPushAt).toISOString() : '',
    lastPushTitle: String(x.lastPushTitle || ''),
    lastPushNote: String(x.lastPushNote || ''),
    lastCheckedAt: x.lastCheckedAt ? new Date(x.lastCheckedAt).toISOString() : '',
    lastFeedSource: String(x.lastFeedSource || ''),
    lastFeedError: String(x.lastFeedError || ''),
    hasBaseline: !!x.lastPushedItemId,
    pushStatusText: pushStatusText(x),
    digest: !!x.digest,
    digestHour: Number(x.digestHour) || 0,
    digestTpl: tpl,
    digestTplName: DIGEST_TPL_META[tpl].name,
    digestDays: days,
    digestDaysText: daysText(days),
    digestTitleOnly: !!x.digestTitleOnly,
    digestNoUpdateNotify: !!x.digestNoUpdateNotify,
    pushItemCount: Number(x.pushItemCount) || 0,
    pushFailCount: Number(x.pushFailCount) || 0,
    pendingCount: Array.isArray(x.pendingItems) ? x.pendingItems.length : 0,
  }
}

// ── 配置读写（bot_config，per-botAppId 单键，不新建集合）──
async function getCfg(coll, appId, type) {
  const rows = await coll(COL_CFG).find({ appId: String(appId || ''), type: type }).toArray()
  return (rows && rows[0]) || null
}
async function setCfg(coll, appId, type, patch) {
  const cur = await getCfg(coll, appId, type)
  const now = new Date()
  if (cur && cur._id) {
    await coll(COL_CFG).updateOne({ _id: cur._id }, { $set: Object.assign({}, patch, { updateTime: now }) })
    return (await coll(COL_CFG).findOne({ _id: cur._id })) || null
  }
  const doc = Object.assign({ _id: newId('cfg'), appId: String(appId || ''), type: type, createTime: now, updateTime: now }, patch)
  await coll(COL_CFG).insertOne(doc)
  return (await coll(COL_CFG).findOne({ _id: doc._id })) || null
}
async function mpCfg(coll, appId) {
  return await getCfg(coll, appId, MP_CFG_TYPE)
}
// 取条目（三源统一入口）
async function feedOf(rec, cfg) {
  const type = String(rec.type || '')
  if (type === 'weibo') return await feeds.weiboFeedItems(rec.uid, rec.feedUrl, 10)
  if (type === 'wechatMp') return await feeds.wechatMpFeedItems(rec.uid, rec.name, cfg, 10)
  return await feeds.biliFeedItems(rec.uid, rec.name, 10)
}
// 拿单条订阅（判权靠服务端查库比对 botAppId，绝不信任入参里的归属）
async function owned(user, coll, id) {
  const sid = String(id || '')
  // ① 先按归属查：跨 bot 的记录根本不会被读出来（判权在查询条件里，不靠事后比对）
  const rec = await coll(COL_SUB).findOne(subWhere(user, { _id: sid }))
  if (rec) return { rec: rec }
  // ② 只在「没命中」时才做一次存在性探测，用来区分 404 与 403（不读业务字段、不回传任何内容）
  const exists = await coll(COL_SUB).findOne({ _id: sid })
  if (exists) return { error: fail('无权操作该订阅', 403) }
  return { error: fail('订阅不存在或已被删除', 404) }
}
// 目标下的全部订阅（筛选口径必须与 list 一致：群查 groupId、频道查 pushTargetId）
async function targetSubs(user, coll, type, id) {
  const tgtId = String(id || '').trim()
  const tgtType = normTargetType(type)
  // 粗筛字段必须覆盖三种目标的老/新记录：群查 groupId（pushTargetId 也可能有）、
  // 频道查 pushTargetId、私聊查 pushTargetId 或 userOpenid；精筛统一交给下面的 subTarget。
  const extra = !tgtId ? {} : (tgtType === 'channel' ? { pushTargetId: tgtId }
    : (tgtType === 'c2c' ? { $or: [{ pushTargetId: tgtId }, { userOpenid: tgtId }] } : { groupId: tgtId }))
  const rows = await coll(COL_SUB).find(subWhere(user, extra)).toArray()
  return rows.filter(function (r) {
    if (!tgtId) return true
    const t = subTarget(r)
    return t.type === tgtType && String(t.id) === tgtId
  }).sort(function (a, b) { return new Date(b.createdAt || 0) - new Date(a.createdAt || 0) })
}

function regAll(reg) {
  // ── 列表：按目标筛选，返回 { list, total } ──
  reg('subscribe/list', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const tgtType = normTargetType(payload.pushTargetType || payload.targetType)
    const tgtId = String(payload.pushTargetId || payload.targetId || payload.groupId || '').trim()
    // 🚨 群/频道必须用不同字段查：新老记录都有 groupId（只按 pushTargetId 查群 ⇒ 旧订阅一夜消失）
    // 🚨 但只按字段查还不够：**群记录也写 pushTargetId**，若群里恰好有个 id 与某子频道同名，
    //    只按 pushTargetId 查频道就会把群订阅一起查出来（列表串台）。
    //    ⇒ 统一走 targetSubs()：字段粗筛 + 归一化 (type,id) 精筛，唯一实现，别复制第二份。
    const rows = tgtId
      ? await targetSubs(user, coll, tgtType, tgtId)
      : await coll(COL_SUB).find(subWhere(user, {})).toArray()
    const list = rows.map(function (r) { return subDeco(r) })
      .sort(function (a, b) { return new Date(b.createdAt || 0) - new Date(a.createdAt || 0) })
    return ok({ list: list, total: list.length })
  })

  // ── 开关 ──
  reg('subscribe/toggle', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const id = String(payload.id || '').trim()
    if (!id) return fail('缺少订阅 id', 400)
    const o = await owned(user, coll, id)
    if (o.error) return o.error
    const next = o.rec.enabled === false
    await coll(COL_SUB).updateOne({ _id: id }, { $set: { enabled: next, updateTime: new Date() } })
    // update 命中 0 条不报错 ⇒ 必回读确认
    const back = await coll(COL_SUB).findOne({ _id: id })
    if (!back || back.enabled !== next) return fail('状态更新未生效，请重试', 500)
    return ok({ id: id, enabled: next }, next ? '订阅已启用' : '订阅已暂停')
  })

  // ── 删除 ──
  reg('subscribe/delete', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const id = String(payload.id || '').trim()
    if (!id) return fail('缺少订阅 id', 400)
    const o = await owned(user, coll, id)
    if (o.error) return o.error
    await coll(COL_SUB).deleteOne({ _id: id })
    const back = await coll(COL_SUB).findOne({ _id: id })
    if (back) return fail('删除未生效，请重试', 500)
    return ok({ id: id }, '订阅已取消')
  })

  // ── 添加（B站 / 微博 / 公众号 共用底层）──
  async function addSub(user, coll, type, payload) {
    const uid = String(payload.uid || '').trim()
    const name = String(payload.name || '').trim()
    const want = targetFromPayload(payload)
    if (SUB_TYPES.indexOf(type) < 0) return fail('不支持的订阅平台: ' + type, 400)
    if (!uid) return fail(type === 'wechatMp' ? '请输入公众号 fakeid 或 RSS 地址' : '请输入UP主/博主ID', 400)
    if (!want.id) return fail('请先选择推送目标（群 / QQ 频道子频道 / 私聊用户）', 400)
    if (type === 'bilibili' && !/^\d+$/.test(uid)) {
      return fail('B站 UID 应为纯数字（主页 space.bilibili.com/<数字>）', 400)
    }
    // 公众号：标识可以是 fakeid 或 http(s) Feed 地址；**名称必填**（微信无公开接口可反查）
    if (type === 'wechatMp') {
      if (!name) return fail('请填写公众号名称（公众号无法自动识别，需手动填写）', 400)
      if (uid.length > 300) return fail('公众号标识过长（fakeid 或 Feed 地址请控制在 300 字符内）', 400)
      if (feeds.isHttpUrl(uid) && /\s/.test(uid)) return fail('Feed 地址里有空格或非法字符，请重新复制', 400)
    }
    const feedUrl = String(payload.feedUrl || '').trim().slice(0, 300)
    if (feedUrl && feedUrl.indexOf('https://') !== 0) {
      return fail('聚合源地址必须是 https 链接（云端只允许 https 出站）', 400)
    }
    // 🚨 标识本身也可能是 Feed 地址（公众号 fakeid 之外的形态）。http:// 必须当场拒收：
    //    存进去不会报错，但每次抓取都会失败 ⇒ 用户得到一个「永远不推送」的死订阅，
    //    且失败原因是"网络错误"，根本看不出是协议问题。
    if (feeds.isHttpUrl(uid) && uid.indexOf('https://') !== 0) {
      return fail('聚合源地址必须是 https 链接（http 会被拒绝：服务端只允许 https 出站）', 400)
    }
    const digest = !!(payload.digest === true || payload.digest === 'true')
    const hourIn = Number(payload.digestHour)
    const digestHour = MP_DIGEST_HOURS.indexOf(hourIn) >= 0 ? hourIn : 20
    const digestTpl = digestTplKey(payload.digestTpl)

    // 频道目标归属必须服务端查库（channel id 是客户端任意字符串，不校验会往别人频道里推）
    if (want.type === 'channel') {
      const rows = await coll('known_channels').find({ botAppId: String(user.botAppId || '') }).toArray()
      const hit = rows.filter(function (c) { return String(c && c.id) === want.id })[0]
      if (!hit) return fail('该子频道不属于当前机器人（或尚未同步），请到「频道」页点「同步频道」后重试', 400)
      if (!want.label) want.label = String(hit.name || hit.channelName || '')
    }
    // 私聊目标同样必须服务端查库：openid 是客户端字符串，不校验就能往任意用户发订阅推送。
    // QQ 私聊订阅前 c2c_history 已由网关镜像入站消息，故真实用户一定能通过；桌面端候选也来自同一集合。
    // 🚨「全部私聊」是哨兵，没有单一用户可校验：跳过单点查库；真实名单在**推送时**动态展开（非快照）。
    if (want.type === 'c2c' && !want.all) {
      const rows = await coll('c2c_history').find(subWhere(user, {})).toArray()
      const hit = rows.filter(function (h) {
        return String(h && (h.fromOpenid || h.targetOpenid || h.fromUserId || h.toUserId || '')) === want.id
      })[0]
      if (!hit) return fail('该私聊用户尚未与机器人建立会话，请先给机器人发一条消息后重试', 400)
      if (!want.label) want.label = String(hit.nickname || hit.fromNickname || hit.toNickname || '')
    }

    // 幂等：本 bot + 同源 的全部记录，再按**归一化目标**比对（新旧两种形态都认）
    const all = await coll(COL_SUB).find(subWhere(user, { type: type, uid: uid })).toArray()
    const dup = all.filter(function (r) {
      const t = subTarget(r)
      return t.type === want.type && t.id === want.id
    })[0]
    if (dup) {
      if (dup.enabled === false) {
        await coll(COL_SUB).updateOne({ _id: dup._id }, { $set: { enabled: true, updateTime: new Date() } })
        return ok({ id: dup._id, resumed: true, item: subDeco(Object.assign({}, dup, { enabled: true })) }, '已恢复该订阅')
      }
      return fail('该' + (want.type === 'channel' ? '子频道' : (want.type === 'c2c' ? '私聊用户' : '群')) + '已订阅过这个' + (SUB_TYPE_LABEL[type] || '订阅源'), 400)
    }

    // 名称：没填就真取一次（B站可自动识别；取不到才用占位名，绝不阻塞添加）
    let finalName = name
    let nameAuto = false
    if (!finalName && type === 'bilibili') {
      try {
        const info = await feeds.biliUserInfo(uid, { timeoutMs: 4000 })
        if (info && info.name) { finalName = info.name; nameAuto = true }
      } catch (e) {
        console.warn('[SUB-ADD] 自动获取昵称失败（用占位名）：' + String((e && e.message) || e))
      }
    }

    const doc = Object.assign({ _id: newId('sub') }, auditScope(user), {
      // groupId/groupName 继续写入（群目标时）：旧版前端与 QQ 端 bot_* 都按它查
      pushTargetType: want.type,
      pushTargetId: want.id,
      pushTargetLabel: want.label,
      groupId: want.type === 'group' ? want.id : '',
      groupName: want.type === 'group' ? want.label : '',
      userOpenid: want.type === 'c2c' ? want.id : '',
      userNickname: want.type === 'c2c' ? want.label : '',
      type: type, uid: uid,
      feedUrl: (type === 'weibo') ? feedUrl : '',
      name: finalName || ((type === 'bilibili' ? 'UP主' : (type === 'wechatMp' ? '公众号' : '博主')) + uid),
      nameAuto: nameAuto,
      digest: digest,
      digestHour: digest ? digestHour : 0,
      digestTpl: digestTpl,
      digestDays: [],
      digestTitleOnly: false,
      digestNoUpdateNotify: false,
      pendingItems: [],
      pendingDigestDate: '',
      enabled: true,
      pushCount: 0, pushItemCount: 0, pushFailCount: 0,
      pushLog: [],
      // 判新基线：首次订阅整批记入 seenIds + 水位，绝不回溯历史内容。
      lastPushedItemId: '', seenIds: [], lastPushTs: 0, lastBaselineAt: 0,
      createdAt: new Date(),
    })
    await coll(COL_SUB).insertOne(doc)
    const back = await coll(COL_SUB).findOne({ _id: doc._id })
    if (!back) return fail('订阅写入未生效，请重试', 500)
    return ok({ id: doc._id, item: subDeco(back), nameAuto: nameAuto },
      nameAuto ? ('已添加（自动识别：' + back.name + '）') : '订阅已添加')
  }

  reg('subscribe/add_bili', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return fail('未绑定激活机器人，无法添加订阅', 400)
    return await addSub(user, coll, 'bilibili', payload)
  })
  reg('subscribe/add_weibo', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return fail('未绑定激活机器人，无法添加订阅', 400)
    return await addSub(user, coll, 'weibo', payload)
  })
  reg('subscribe/add_wechatmp', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return fail('未绑定激活机器人，无法添加订阅', 400)
    return await addSub(user, coll, 'wechatMp', payload)
  })

  // ═══════════════════════════════════════════════════════════
  //  QQ 端专属 bot_* action（2026-11-18）
  //  webhook 没有小程序登录态，`guard(user)` 会因缺 uid 把 QQ 端全部挡在 401。
  //  云端旧版做法是 qq-bot-api 的 subscribe/bot_* 路由：显式 botAppId + 服务端查
  //  user_bots 反推 owner（只做审计）。本地照同一口径，判权仍只有 botAppId 一个键，
  //  与桌面端读写同一个 subscribe_sources —— QQ 订阅天然出现在软件端，无需同步层。
  //  🚨 绝不接受调用方传 ownerUserId：那等于让 webhook 事件自己指定归属。
  async function botScope(coll, payload) {
    const appId = String((payload && payload.botAppId) || '').trim()
    if (!appId) return null
    let row = null
    try {
      row = await coll('user_bots').findOne({ appId: appId }) ||
        await coll('user_bots').findOne({ botAppId: appId })
    } catch (e) { return null }
    if (!row) return null
    return { uid: String(row.ownerUserId || ''), botAppId: String(row.botAppId || row.appId || appId) }
  }

  reg('subscribe/bot_list', async ({ payload, coll }) => {
    const u = await botScope(coll, payload)
    if (!u) return fail('机器人未绑定（botAppId 无效）', 400)
    const t = targetFromPayload(payload)
    const rows = t.id ? await targetSubs(u, coll, t.type, t.id)
      : await coll(COL_SUB).find(subWhere(u, {})).toArray()
    const list = rows.map(function (r) { return subDeco(r) })
      .sort(function (a, b) { return new Date(b.createdAt || 0) - new Date(a.createdAt || 0) })
    return ok({
      list: list, total: list.length,
      enabledCount: list.filter(function (x) { return x.enabled }).length,
      biliCount: list.filter(function (x) { return x.type === 'bilibili' }).length,
      weiboCount: list.filter(function (x) { return x.type === 'weibo' }).length,
      mpCount: list.filter(function (x) { return x.type === 'wechatMp' }).length
    })
  })

  const botAdd = function (type) {
    return async function ({ payload, coll }) {
      const u = await botScope(coll, payload)
      if (!u) return fail('机器人未绑定（botAppId 无效）', 400)
      const p = Object.assign({}, payload || {})
      // QQ handler 传 groupId / userOpenid 简写；归一化成 pushTargetType 后再走同一 addSub。
      if (!p.pushTargetType && !p.targetType) {
        if (p.userOpenid) p.pushTargetType = 'c2c'
        else if (p.groupId) p.pushTargetType = 'group'
      }
      return await addSub(u, coll, type, p)
    }
  }
  reg('subscribe/bot_add_bili', botAdd('bilibili'))
  reg('subscribe/bot_add_weibo', botAdd('weibo'))

  reg('subscribe/bot_toggle', async ({ payload, coll }) => {
    const u = await botScope(coll, payload)
    if (!u) return fail('机器人未绑定（botAppId 无效）', 400)
    const id = String((payload && (payload.id || payload._id)) || '').trim()
    if (!id) return fail('缺少订阅 id', 400)
    const o = await owned(u, coll, id)
    if (o.error) return o.error
    const next = o.rec.enabled === false
    await coll(COL_SUB).updateOne({ _id: id }, { $set: { enabled: next, updateTime: new Date() } })
    const back = await coll(COL_SUB).findOne({ _id: id })
    if (!back || back.enabled !== next) return fail('状态更新未生效，请重试', 500)
    return ok({ id: id, enabled: next }, next ? '订阅已启用' : '订阅已暂停')
  })

  reg('subscribe/bot_delete', async ({ payload, coll }) => {
    const u = await botScope(coll, payload)
    if (!u) return fail('机器人未绑定（botAppId 无效）', 400)
    const id = String((payload && (payload.id || payload._id)) || '').trim()
    if (!id) return fail('缺少订阅 id', 400)
    const o = await owned(u, coll, id)
    if (o.error) return o.error
    await coll(COL_SUB).deleteOne({ _id: id })
    const back = await coll(COL_SUB).findOne({ _id: id })
    if (back) return fail('删除未生效，请重试', 500)
    return ok({ id: id }, '订阅已取消')
  })

  reg('subscribe/bot_toggle_all', async ({ payload, coll }) => {
    const u = await botScope(coll, payload)
    if (!u) return fail('机器人未绑定（botAppId 无效）', 400)
    const t = targetFromPayload(payload)
    const rows = t.id ? await targetSubs(u, coll, t.type, t.id)
      : await coll(COL_SUB).find(subWhere(u, {})).toArray()
    if (!rows.length) return ok({ total: 0, updated: 0 }, '当前目标还没有订阅，先加一个吧')
    const enabled = payload.enabled !== false
    for (const r of rows) {
      await coll(COL_SUB).updateOne({ _id: r._id }, { $set: { enabled: enabled, updateTime: new Date() } })
    }
    // 批量写必须回读确认：updateOne 命中 0 条不报错，不能把「什么都没改」说成成功。
    const after = await coll(COL_SUB).find({ _id: { $in: rows.map(function (r) { return r._id }) } }).toArray()
    const updated = after.filter(function (x) { return (x.enabled !== false) === enabled }).length
    if (!updated) return fail('批量更新未生效，请重试', 500)
    return ok({ total: rows.length, updated: updated },
      enabled ? ('已启用 ' + updated + ' 条订阅') : ('已暂停 ' + updated + ' 条订阅'))
  })

  // ── 按 UID 反查昵称（只读，不写库）──
  reg('subscribe/resolve', async ({ user, payload }) => {
    const g = guard(user); if (g) return g
    const type = String(payload.type || 'bilibili')
    const uid = String(payload.uid || '').trim()
    if (SUB_TYPES.indexOf(type) < 0) return fail('不支持的订阅平台: ' + type, 400)
    if (!uid) return fail('请输入UP主/博主ID', 400)
    if (type === 'wechatMp') {
      // 微信无公开接口 ⇒ 如实降级，绝不拿别的东西冒充名称
      return ok({ type: type, uid: uid, resolved: false, name: '', face: '', numeric: false,
        reason: '公众号无法自动识别名称（微信无公开接口），请在「名称」里手动填写' })
    }
    if (type === 'weibo') {
      return ok({ type: type, uid: uid, resolved: false, name: '', face: '', numeric: /^\d+$/.test(uid),
        reason: '微博接口需登录态，暂无法自动获取昵称，请在「名称」里手动填写' })
    }
    if (!/^\d+$/.test(uid)) return fail('B站 UID 应为纯数字（主页 space.bilibili.com/<数字>）', 400)
    try {
      const info = await feeds.biliUserInfo(uid)
      return ok({ type: type, uid: uid, resolved: true, name: info.name, face: info.face, sign: info.sign, numeric: true, source: 'bilibili' }, '已识别：' + info.name)
    } catch (e) {
      return fail('未能自动获取昵称：' + String((e && e.message) || e) + '（可在「名称」里手动填写）', 502)
    }
  })

  // ── 公众号文章源配置（读取：令牌一个字符都不回显）──
  reg('subscribe/wechatmp_cfg_get', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    const cfg = await mpCfg(coll, user.botAppId)
    return ok({
      appId: user.botAppId || '',
      cfg: {
        baseUrl: String((cfg && cfg.baseUrl) || ''),
        hasToken: !!String((cfg && cfg.token) || ''),
        enabled: !(cfg && cfg.enabled === false),
      },
    })
  })

  reg('subscribe/wechatmp_cfg_set', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return fail('未绑定激活机器人，无法保存', 400)
    const baseUrl = String(payload.baseUrl || '').trim().replace(/\/+$/, '')
    const enabled = payload.enabled !== false
    const tokenIn = String(payload.token || '')
    if (baseUrl && !feeds.isHttpUrl(baseUrl)) {
      return fail('服务地址必须是 http(s) 链接（例：https://wechat.example.com）', 400)
    }
    const cur = await mpCfg(coll, user.botAppId)
    // 令牌留空 = 不改动（前端只回显「有没有配过」，用户没改就别把库里的令牌清掉）
    const back = await setCfg(coll, user.botAppId, MP_CFG_TYPE, {
      baseUrl: baseUrl,
      token: tokenIn ? tokenIn : String((cur && cur.token) || ''),
      enabled: enabled,
    })
    if (!back || String(back.baseUrl || '') !== baseUrl) return fail('配置写入后回读不一致，请重试', 500)
    return ok({
      appId: user.botAppId,
      cfg: { baseUrl: String(back.baseUrl || ''), hasToken: !!String(back.token || ''), enabled: !(back.enabled === false) },
    }, baseUrl ? '文章源已保存' : '已清空文章源（公众号将只认 RSS 地址订阅）')
  })

  // ── 搜公众号（只有配了自建服务才可能成功）──
  reg('subscribe/wechatmp_search', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const kw = String(payload.keyword || '').trim()
    if (!kw) return fail('请输入公众号名称关键词', 400)
    const cfg = await mpCfg(coll, user.botAppId)
    const base = (cfg && cfg.enabled !== false) ? String(cfg.baseUrl || '').trim().replace(/\/+$/, '') : ''
    if (!feeds.isHttpUrl(base)) {
      return fail('未配置公众号文章服务：请先在「文章源设置」里填入自建服务地址（或改用 RSS 地址订阅）', 400)
    }
    const url = base + '/api/public/searchbiz?query=' + encodeURIComponent(kw) + '&begin=0&count=10&action=search_biz'
    const hdr = { Accept: 'application/json, text/plain, */*', Referer: base + '/' }
    // 令牌只走 Header，绝不拼进 URL
    if (String(cfg && cfg.token || '').trim()) hdr.Authorization = 'Bearer ' + String(cfg.token).trim()
    const r = await feeds.httpGet(url, hdr, 6000)
    if (!r || r.status !== 200) {
      return fail('搜索公众号失败：服务返回 HTTP ' + ((r && r.status) || 0) + '（请确认服务已启动且已扫码登录）', 502)
    }
    let j = null
    try { j = JSON.parse(r.body) } catch (e) { j = null }
    if (!j) return fail('搜索公众号失败：服务返回非 JSON', 502)
    const raw = (j.data && (j.data.list || j.data.bizs)) || j.list || (Array.isArray(j.data) ? j.data : (Array.isArray(j) ? j : []))
    const list = (Array.isArray(raw) ? raw : []).map(function (x) {
      return {
        name: feeds.stripTags((x && (x.nickname || x.name)) || ''),
        uid: String((x && (x.fakeid || x.fakeId || x.id || x.biz)) || ''),
        avatar: feeds.httpsify(feeds.absUrl((x && (x.round_head_img || x.avatar || x.head_img)) || '')),
        desc: feeds.stripTags((x && (x.signature || x.desc || x.intro)) || '').slice(0, 60),
      }
    }).filter(function (x) { return !!x.uid && !!x.name })
    if (!list.length) {
      const msg = String((j && (j.message || j.msg)) || '')
      return ok({ list: [], raw: msg.slice(0, 140) },
        msg ? ('没搜到该公众号（服务返回：' + msg.slice(0, 60) + '）') : '没搜到该公众号，换个关键词试试')
    }
    return ok({ list: list }, '搜到 ' + list.length + ' 个公众号')
  })

  // ── 汇总模板：切换 + 预览 ──
  reg('subscribe/digest_tpl_set', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const id = String(payload.id || payload.subId || '').trim()
    if (!id) return fail('缺少订阅 ID', 400)
    const tpl = digestTplKey(payload.digestTpl)
    const o = await owned(user, coll, id)
    if (o.error) return o.error
    await coll(COL_SUB).updateOne({ _id: id }, { $set: { digestTpl: tpl, updateTime: new Date() } })
    const back = await coll(COL_SUB).findOne({ _id: id })
    if (!back || digestTplKey(back.digestTpl) !== tpl) return fail('模板写入未生效，请重试', 500)
    return ok({ id: id, digestTpl: tpl, digestTplName: DIGEST_TPL_META[tpl].name },
      '汇总模板已切换为「' + DIGEST_TPL_META[tpl].name + '」')
  })

  // 预览必须走**与到点推送同一条渲染路径**，否则「预览好看、到点是另一回事」
  reg('subscribe/digest_preview', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const id = String(payload.id || payload.subId || '').trim()
    if (!id) return fail('缺少订阅 ID', 400)
    const tpl = digestTplKey(payload.digestTpl)
    const o = await owned(user, coll, id)
    if (o.error) return o.error
    const rec = o.rec
    let items = pendingOf(rec)
    let from = 'queue'
    if (!items.length && (payload.live === true || payload.live === 'true' || payload.live === 1)) {
      const cfg = await mpCfg(coll, user.botAppId)
      const feed = await feedOf(rec, cfg).catch(function (e) { return { items: [], reason: String((e && e.message) || e) } })
      items = (feed && feed.items) || []
      from = 'live'
      if (!items.length) return fail('这次没抓到内容：' + String((feed && feed.reason) || '源未返回条目'), 502)
    }
    if (!items.length) {
      return ok({
        empty: true, tpl: tpl, from: 'none',
        hint: '还没有攒到待发内容（白天采集到新文章后才会入队）。可点「拉真实最新」用源里当前最新的几篇试看。',
        items: [], markdown: '', plain: '',
      }, '暂无可预览内容')
    }
    const card = renderDigest(rec.type || 'wechatMp', rec.name || '', items.slice(0, 5), tpl, { titleOnly: !!rec.digestTitleOnly })
    return ok({
      empty: false, tpl: card.tpl, tplName: DIGEST_TPL_META[card.tpl].name, from: from,
      count: items.length,
      markdown: card.markdown,
      plain: card.plain,
      hasCover: !!(items[0] && items[0].cover),
      items: items.slice(0, 5).map(function (x) { return { title: x.title, url: x.url, ts: x.ts } }),
    })
  })

  // ── 详情：一条订阅的全部回显 + 待发队列 ──
  reg('subscribe/detail', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const id = String(payload.id || payload.subId || '').trim()
    if (!id) return fail('缺少订阅 id', 400)
    const o = await owned(user, coll, id)
    if (o.error) return o.error
    const rec = o.rec
    const pend = pendingOf(rec)
    const tplKey = digestTplKey(rec.digestTpl)
    return ok({
      item: subDeco(rec),
      stats: {
        pendingCount: pend.length,
        pushCount: Number(rec.pushCount) || 0,
        digest: !!rec.digest,
        digestHour: Number(rec.digestHour) || 0,
        digestTpl: tplKey,
        digestTplName: DIGEST_TPL_META[tplKey].name,
        hasBaseline: !!rec.lastPushedItemId,
        lastCheckedText: agoText(rec.lastCheckedAt ? new Date(rec.lastCheckedAt).getTime() : 0),
        lastPushText: agoText(rec.lastPushAt ? new Date(rec.lastPushAt).getTime() : 0),
        lastFeedError: String(rec.lastFeedError || ''),
        lastPushError: String(rec.lastPushError || ''),
        pushStatusText: pushStatusText(rec),
        sourceKind: feeds.isHttpUrl(rec.uid) ? 'rss' : (rec.type === 'wechatMp' ? 'wechat-api' : String(rec.type || '')),
      },
      // 待发队列（真实条目；空就是空，绝不造几条给你看）
      pending: pend.slice(-10).reverse().map(function (x) {
        return { title: String(x.title || ''), url: String(x.url || ''), ts: x.ts ? new Date(Number(x.ts)).toISOString() : '' }
      }),
    })
  })

  // ── 立即检查：真抓一次（不受降频限制，用户点了就是要现在查）──
  reg('subscribe/check_now', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const id = String(payload.id || payload.subId || '').trim()
    if (!id) return fail('缺少订阅 id', 400)
    const o = await owned(user, coll, id)
    if (o.error) return o.error
    const rec = o.rec
    const now = new Date()
    const cfg = await mpCfg(coll, user.botAppId)
    let feed = null
    try {
      feed = await feedOf(rec, cfg)
    } catch (e) {
      feed = { items: [], diag: [], source: '', reason: String((e && e.message) || e) }
    }
    const items = (feed && feed.items) || []
    const latest = items[0] || null
    const reason = String((feed && feed.reason) || '源未返回条目')
    // 检查状态照常回写（失败原因如实，绝不美化成「没更新」）
    await coll(COL_SUB).updateOne({ _id: id }, {
      $set: {
        lastCheckedAt: now,
        lastFeedSource: (feed && feed.source) || '',
        lastFeedError: latest ? '' : reason,
        updateTime: now,
      },
    })
    if (!latest) return fail('这次没抓到内容：' + reason, 502)
    // 首次订阅：整批记入基线（指纹集合 + 时间水位），一条都不推，绝不回溯历史
    if (!subCursor.hasBaseline(rec)) {
      await coll(COL_SUB).updateOne({ _id: id }, {
        $set: Object.assign({}, subCursor.baselinePatch(rec, items, now), { updateTime: now }),
      })
      return ok({ baseline: true, checked: items.length }, '已建立基线：' + items.length + ' 条历史内容已记入，下次起只推送新增')
    }
    const fresh = newItems(items, rec)
    if (!fresh.length) {
      return ok({ added: 0, checked: items.length, pendingCount: pendingOf(rec).length }, '已是最新，本次没有新文章')
    }
    if (rec.digest) {
      const queue = mergePending(rec, fresh)
      // 入队只「认领」指纹防重复入队；水位与游标留到真正发送成功后再推进。
      await coll(COL_SUB).updateOne({ _id: id }, {
        $set: Object.assign({ pendingItems: queue, updateTime: now }, subCursor.claimPatch(rec, fresh)),
      })
      return ok({ added: fresh.length, pendingCount: queue.length, queued: true, checked: items.length },
        '新增 ' + fresh.length + ' 篇进入今日汇总（队列共 ' + queue.length + ' 篇，' + (Number(rec.digestHour) || 20) + ':00 发出）')
    }
    // 非汇总：立刻发一条（与到点推送同一条降级链）。只推最新一条；游标仍按整批 fresh 推进。
    const toPush = pushOnlyLatest(fresh)
    const card = await renderCard(rec.type, rec.name || '', toPush)
    const dr = await deliver(user, rec, card, coll)
    if (!dr.ok) {
      // 🚨 失败零推进：不动 seenIds / 水位 / 游标，下一轮同一批自动重试，不漏也不重
      await coll(COL_SUB).updateOne({ _id: id }, {
        $set: { lastPushError: String(dr.err || '').slice(0, 200), lastPushFailAt: now, pushFailCount: (Number(rec.pushFailCount) || 0) + 1, updateTime: now },
      })
      return fail('检查到 ' + fresh.length + ' 条更新（只推最新 1 条），但发送失败：' + dr.err + '（下一轮会自动重试）', 502)
    }
    await coll(COL_SUB).updateOne({ _id: id }, {
      $set: Object.assign({
        lastPushAt: now,
        lastPushTitle: String((toPush[0] || {}).title || '').slice(0, 80),
        pushCount: (Number(rec.pushCount) || 0) + 1,
        pushItemCount: (Number(rec.pushItemCount) || 0) + toPush.length,
        lastPushError: '',
        lastPushNote: String(dr.note || '').slice(0, 120),
        pushLog: pushLogAppend(rec, toPush),
        updateTime: now,
      }, subCursor.advancePatch(rec, fresh, now)),
    })
    return ok({ pushed: true, count: toPush.length, fresh: fresh.length, note: dr.note || '' }, '已推送最新 1 条更新')
  })

  // ── 立即推送今日汇总 ──
  reg('subscribe/digest_send_now', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const id = String(payload.id || payload.subId || '').trim()
    if (!id) return fail('缺少订阅 id', 400)
    const o = await owned(user, coll, id)
    if (o.error) return o.error
    const rec = o.rec
    const now = new Date()
    let items = pendingOf(rec)
    let from = 'queue'
    if (!items.length) {
      const cfg = await mpCfg(coll, user.botAppId)
      const feed = await feedOf(rec, cfg).catch(function (e) { return { items: [], reason: String((e && e.message) || e) } })
      const live = (feed && feed.items) || []
      if (!live.length) return fail('待发队列是空的，现场也没抓到内容：' + String((feed && feed.reason) || '源未返回条目'), 502)
      from = 'live'
      // 🚨 现场抓取同样不能把整页历史归档当「今日汇总」发出去
      if (!subCursor.hasBaseline(rec)) {
        await coll(COL_SUB).updateOne({ _id: id }, {
          $set: Object.assign({}, subCursor.baselinePatch(rec, live, now), { updateTime: now }),
        })
        return ok({ baseline: true, checked: live.length }, '已建立基线：本次抓到 ' + live.length + ' 条历史内容，暂不推送')
      }
      items = subCursor.freshItems(live, rec)
      if (!items.length) return ok({ pushed: false, added: 0 }, '已是最新，没有新增内容可汇总推送')
      // live 路径刻意不预先认领：发送失败时零推进，下次点击仍能重新判新拿到同一批（不遗漏）
    }
    const tg = subTarget(rec)
    if (!tg.id) return fail('该订阅没有推送目标（群 / 子频道），请删除后重新添加', 400)
    const card = renderDigest(rec.type || 'wechatMp', rec.name || '', items, rec.digestTpl, { titleOnly: !!rec.digestTitleOnly })
    const dr = await deliver(user, rec, card, coll)
    if (!dr.ok) {
      // 失败零推进；队列路径的 pendingItems 原样保留，到点扫描会重发
      await coll(COL_SUB).updateOne({ _id: id }, {
        $set: { lastPushError: String(dr.err || '').slice(0, 200), pushFailCount: (Number(rec.pushFailCount) || 0) + 1, updateTime: now },
      })
      return fail('汇总发送失败：' + dr.err + '（队列已保留，到点会再试）', 502)
    }
    await coll(COL_SUB).updateOne({ _id: id }, {
      $set: Object.assign({
        // 真发成功才推进判新游标与水位，再点一次不会重复发、到点扫描也不会重复入队
        lastPushAt: now,
        lastPushTitle: '今日汇总 ' + items.length + ' 篇',
        pushCount: (Number(rec.pushCount) || 0) + 1,
        pushItemCount: (Number(rec.pushItemCount) || 0) + items.length,
        lastPushError: '',
        lastPushNote: String(dr.note || '').slice(0, 120),
        pushLog: pushLogAppend(rec, items),
        pendingItems: [],
        pendingDigestDate: dayKey(now),
        updateTime: now,
      }, subCursor.advancePatch(rec, items, now)),
    })
    return ok({ pushed: true, count: items.length, from: from, note: dr.note || '' },
      '已推送今日汇总（' + items.length + ' 篇' + (from === 'live' ? '，队列为空·现场抓取' : '') + '）')
  })

  // ── 汇总配置（单条）：开关 + 时刻 + 模板 + 频率 + 高级项 ──
  reg('subscribe/digest_cfg_set', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const id = String(payload.id || payload.subId || '').trim()
    if (!id) return fail('缺少订阅 id', 400)
    const o = await owned(user, coll, id)
    if (o.error) return o.error
    const rec = o.rec
    const has = function (k) { return Object.prototype.hasOwnProperty.call(payload || {}, k) }
    const digest = !!(payload.digest === true || payload.digest === 'true')
    const hourIn = Number(payload.digestHour)
    const hour = MP_DIGEST_HOURS.indexOf(hourIn) >= 0 ? hourIn : (Number(rec.digestHour) || 20)
    const tpl = digestTplKey(payload.digestTpl)
    const days = daysOf({ digestDays: has('digestDays') ? (payload.digestDays || []) : rec.digestDays })
    const titleOnly = has('digestTitleOnly') ? (payload.digestTitleOnly === true || payload.digestTitleOnly === 'true') : !!rec.digestTitleOnly
    const noNotify = has('digestNoUpdateNotify') ? (payload.digestNoUpdateNotify === true || payload.digestNoUpdateNotify === 'true') : !!rec.digestNoUpdateNotify
    await coll(COL_SUB).updateOne({ _id: id }, {
      $set: {
        digest: digest, digestHour: digest ? hour : 0, digestTpl: tpl,
        digestDays: days, digestTitleOnly: titleOnly, digestNoUpdateNotify: noNotify,
        updateTime: new Date(),
      },
    })
    const back = await coll(COL_SUB).findOne({ _id: id })
    if (!back || !!back.digest !== digest || digestTplKey(back.digestTpl) !== tpl ||
      (digest && Number(back.digestHour) !== hour) ||
      daysOf(back).join(',') !== days.join(',') ||
      !!back.digestTitleOnly !== titleOnly || !!back.digestNoUpdateNotify !== noNotify) {
      return fail('汇总配置写入未生效，请重试', 500)
    }
    return ok({
      id: id, digest: digest, digestHour: digest ? hour : 0, digestTpl: tpl, digestTplName: DIGEST_TPL_META[tpl].name,
      digestDays: daysOf(back), digestDaysText: daysText(daysOf(back)),
      digestTitleOnly: titleOnly, digestNoUpdateNotify: noNotify,
    }, digest
      ? ('已开启每日汇总：' + daysText(daysOf(back)) + ' ' + hour + ':00 合并成一条推送（' + DIGEST_TPL_META[tpl].name + '）')
      : '已关闭每日汇总（改为有新文章即刻推送）')
  })

  // ── 批量汇总配置（时间设置页）：同一套配置写到该目标下**全部**订阅 ──
  // 必须批量：配置存在每条订阅上，用户心智是「给这个群设几点推」；
  // 只改一条 ⇒ 同群其它订阅仍按各自时刻走，用户会看到「明明设了 20:00，早上 8 点也收到」。
  reg('subscribe/digest_cfg_batch', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const tgtType = normTargetType(payload.pushTargetType || payload.targetType)
    const tgtId = String(payload.pushTargetId || payload.targetId || payload.groupId || '').trim()
    if (!tgtId) return fail('缺少推送目标（群 / 子频道）', 400)
    if (!user.botAppId) return fail('未取到机器人归属，请重新登录后再试', 403)
    const subs = await targetSubs(user, coll, tgtType, tgtId)
    if (!subs.length) return fail('该目标下还没有订阅，无法设置推送时间', 404)
    const has = function (k) { return Object.prototype.hasOwnProperty.call(payload || {}, k) }
    const digest = payload.digest === true || payload.digest === 'true'
    const hourIn = Number(payload.digestHour)
    const hour = MP_DIGEST_HOURS.indexOf(hourIn) >= 0 ? hourIn : 20
    // digestTpl 传了才写：时间设置页只管频率/时刻/高级项，
    // 顺手统一模板会把用户在不同公众号上挑的 6 种模板一次「改时间」抹平
    const wantTpl = has('digestTpl') ? digestTplKey(payload.digestTpl) : ''
    const days = daysOf({ digestDays: has('digestDays') ? (payload.digestDays || []) : [] })
    const titleOnly = payload.digestTitleOnly === true || payload.digestTitleOnly === 'true'
    const noNotify = payload.digestNoUpdateNotify === true || payload.digestNoUpdateNotify === 'true'
    const now = new Date()
    const patch = {
      digest: digest, digestHour: digest ? hour : 0,
      digestDays: days, digestTitleOnly: titleOnly, digestNoUpdateNotify: noNotify,
      updateTime: now,
    }
    if (wantTpl) patch.digestTpl = wantTpl
    const failed = []
    for (const s of subs) {
      try {
        await coll(COL_SUB).updateOne({ _id: s._id }, { $set: patch })
        // 逐条回读确认（改的是多条，更要核）
        const b = await coll(COL_SUB).findOne({ _id: s._id })
        const good = b && !!b.digest === digest && daysOf(b).join(',') === days.join(',') &&
          !!b.digestTitleOnly === titleOnly && !!b.digestNoUpdateNotify === noNotify &&
          (!digest || Number(b.digestHour) === hour) &&
          (!wantTpl || digestTplKey(b.digestTpl) === wantTpl)
        if (!good) failed.push(String(s.name || s._id))
      } catch (e) { failed.push(String(s.name || s._id)) }
    }
    const applied = subs.length - failed.length
    if (!applied) return fail('写入未生效，请重试', 500)
    return ok({
      applied: applied, total: subs.length, failed: failed,
      digest: digest, digestHour: digest ? hour : 0,
      digestTpl: wantTpl || '', digestTplName: wantTpl ? DIGEST_TPL_META[wantTpl].name : '',
      tplUntouched: !wantTpl,
      digestDays: days, digestDaysText: daysText(days),
      digestTitleOnly: titleOnly, digestNoUpdateNotify: noNotify,
    }, digest
      ? ('已设置『' + daysText(days) + ' ' + hour + ':00』推送，应用到该目标下 ' + applied + ' 条订阅' + (failed.length ? ('（' + failed.length + ' 条未生效）') : ''))
      : ('已关闭每日汇总，应用到该目标下 ' + applied + ' 条订阅'))
  })

  // ── 推送历史（只读）：聚合该目标下全部订阅的推送明细 ──
  reg('subscribe/history', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const tgtType = normTargetType(payload.pushTargetType || payload.targetType)
    const tgtId = String(payload.pushTargetId || payload.targetId || payload.groupId || '').trim()
    const subs = await targetSubs(user, coll, tgtType, tgtId)
    const all = []
    const accountSeen = {}
    for (const s of subs) {
      const acc = String(s.name || '') || SUB_TYPE_LABEL[s.type] || ''
      if (acc) accountSeen[acc] = 1
      const log = Array.isArray(s.pushLog) ? s.pushLog : []
      for (const e of log) {
        const ts = Number(e && e.ts) || 0
        if (!ts) continue
        all.push({
          title: String((e && e.t) || ''),
          url: String((e && e.u) || ''),
          cover: feeds.httpsify((e && e.c) || ''),
          digest: String((e && e.d) || ''),
          account: String((e && e.a) || '') || acc,
          type: String(s.type || ''),
          ts: ts,
        })
      }
    }
    // 统计用累计计数（不受明细 60 条上限影响，永不缩水）
    const todayK = dayKey(Date.now())
    const weekFrom = Date.now() - 7 * 86400000
    let totalPushed = 0, todayPushed = 0, weekPushed = 0, failCount = 0
    for (const s of subs) {
      totalPushed += Number(s.pushItemCount) || 0
      failCount += Number(s.pushFailCount) || 0
      if (String(s.pushDayKey || '') === todayK) todayPushed += Number(s.pushDayCount) || 0
      for (const e of (Array.isArray(s.pushLog) ? s.pushLog : [])) {
        const ts = Number(e && e.ts) || 0
        if (ts >= weekFrom) weekPushed++
      }
    }
    const days = Math.max(0, Math.min(3650, Number(payload.days) || 0))
    const from = days ? (Date.now() - days * 86400000) : 0
    const account = String(payload.account || '').trim()
    let list = all.filter(function (x) { return x.ts >= from && (!account || x.account === account) })
    list = list.sort(function (a, b) { return b.ts - a.ts })
    const pageSize = Math.max(1, Math.min(50, Number(payload.pageSize) || 20))
    const page = Math.max(1, Number(payload.page) || 1)
    const slice = list.slice((page - 1) * pageSize, page * pageSize)
    const yKey = dayKey(Date.now() - 86400000)
    const labelOf = function (k) {
      if (k === todayK) return '今天'
      if (k === yKey) return '昨天'
      const p = String(k).split('-')
      const d = new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2])))
      return Number(p[1]) + '月' + Number(p[2]) + '日 周' + (DAY_LABEL[d.getUTCDay()] || '')
    }
    const groups = []
    const idxOf = {}
    for (const it of slice) {
      const k = dayKey(it.ts)
      if (idxOf[k] === undefined) {
        idxOf[k] = groups.length
        groups.push({ dayKey: k, dayLabel: labelOf(k), articles: [] })
      }
      groups[idxOf[k]].articles.push(Object.assign({}, it, {
        dayKey: k, timeText: hhmm8(it.ts), tsText: hhmm8(it.ts),
      }))
    }
    return ok({
      timeline: groups,
      accounts: Object.keys(accountSeen),
      stats: { totalPushed: totalPushed, todayPushed: todayPushed, weekPushed: weekPushed, failCount: failCount },
      page: page, pageSize: pageSize,
      hasMore: (page * pageSize) < list.length,
      matched: list.length,
      retained: all.length,
      logCap: LOG_MAX,
      hint: '每条订阅最多保留最近 ' + LOG_MAX + ' 条推送明细，更早的已被滚动覆盖；上方「累计」为订阅以来的总数。',
    })
  })

  // ── 汇总模板清单（前端下拉直接取，避免两处硬编码）──
  reg('subscribe/digest_tpls', async ({ user }) => {
    const g = guard(user); if (g) return g
    return ok({
      list: DIGEST_TPLS.map(function (k) { return { key: k, name: DIGEST_TPL_META[k].name, icon: DIGEST_TPL_META[k].icon, desc: DIGEST_TPL_META[k].desc } }),
      hours: MP_DIGEST_HOURS.slice(),
      default: DIGEST_TPL_DEF,
      types: SUB_TYPES.map(function (k) { return { key: k, label: SUB_TYPE_LABEL[k] } }),
    })
  })
}

// ── 推送日志追加（有界滚动，与小程序同口径）──
function pushLogAppend(rec, items) {
  const cur = Array.isArray(rec && rec.pushLog) ? rec.pushLog.slice() : []
  const now = Date.now()
  for (const x of (items || [])) {
    cur.push({
      t: String(x.title || '').slice(0, 120),
      u: String(x.url || ''),
      c: String(x.cover || ''),
      d: rec.type === 'wechatMp' ? '1' : '',
      a: String(rec.name || ''),
      ts: Number(x.ts) || now,
    })
  }
  return cur.slice(-LOG_MAX)
}

// ── 卡片渲染：与小程序云端 _subCard / _subCardMulti **同一套契约** ──
// 🚨 2026-11-07：旧版在这里拼 `[标题](url)` 裸链接，deliver 又以 msg_type=0 纯文本发出，
//    QQ 里 `**` 不渲染、链接变成一长串蓝色 URL（用户截图里的样子）。
//    现在统一走 ../subCard：封面（带显式尺寸）+ 加粗标题 + 时间/类型 + 「▶ 打开视频」键盘，
//    正文绝不出现裸链接；预览与到点推送共用本出口，绝不另写一份排版。
async function renderCard(type, name, items) {
  return subCard.buildCard(type, name, items)
}

// 2026-11-17 用户需求：只推送最新生成的一条，不再「一口气更新了 N 条」。
// subCursor.freshItems 已按 ts 倒序（新→旧），fresh[0] 就是最新那条。
// 🚨 调用方务必用【整批 fresh】推进游标（advancePatch/claimPatch），只用 toPush 推进会让
//    未推送的旧条目下一轮继续判新 ⇒ 反复推送同一批，正好与本次去重目标相反。
function pushOnlyLatest(items) {
  const arr = Array.isArray(items) ? items.filter(Boolean) : []
  return arr.length > 1 ? arr.slice(0, 1) : arr
}

// ── 汇总卡片渲染（6 种模板；预览与到点推送**同一条路径**）──
function renderDigest(type, name, items, tplKey, opts) {
  const tpl = digestTplKey(tplKey)
  const arr = Array.isArray(items) ? items.slice(0, AGG_MAX) : []
  const titleOnly = !!(opts && opts.titleOnly)
  const nameS = String(name || '')
  const one = function (x, i) {
    const t = String(x.title || '').slice(0, 90)
    const u = String(x.url || '')
    const d = titleOnly ? '' : String(x.digest || '').slice(0, 60)
    if (tpl === 'mini') return '- ' + t + (u ? ' → ' + u : '')
    if (tpl === 'daily') return (i + 1) + '. **' + t + '**' + (d ? '\n   ' + d : '') + (u ? '\n   ' + u : '')
    if (tpl === 'literary') return '· ' + t + (u ? '\n  ' + u : '')
    if (tpl === 'tech') return '> ' + t + (u ? ('\n> ' + u) : '')
    if (tpl === 'card') return '**[ ' + t + ' ]**' + (d ? '\n' + d : '') + (u ? '\n' + u : '')
    return '- ' + t + (u ? ' ' + u : '')
  }
  const headMap = {
    plain: '📄 **' + nameS + ' · 今日汇总**',
    card: '🎴 **' + nameS + '** ｜ 今日 ' + arr.length + ' 篇',
    daily: '📰 **' + nameS + ' 日报** ｜ ' + dayKey(Date.now()),
    literary: '🌸 ' + nameS + '\n　今日为你读 ' + arr.length + ' 篇',
    tech: '💻 `' + nameS + ' // digest ' + arr.length + '`',
    mini: '🎯 ' + nameS,
  }
  const head = headMap[tpl] || headMap.plain
  const body = arr.map(one).join('\n' + (tpl === 'daily' ? '\n' : ''))
  const markdown = head + '\n\n' + body
  const plain = (head.replace(/[*`#>]/g, '').trim() + '\n' + arr.map(function (x, i) {
    return (i + 1) + '. ' + String(x.title || '') + (x.url ? (' ' + x.url) : '')
  }).join('\n'))
  return { tpl: tpl, markdown: markdown, plain: plain, shown: arr.length }
}

// ── 按订阅记录自身 botAppId 取 QQ 凭据（定时侧专用）──
// 🚨 2026-11-07 根因：/api 分发处会用 qq.withBotCredential 绑定「当前登录用户」的机器人，
//    但 scheduler → scanFeeds / scanDigests 是**脱离 HTTP 请求**跑的，AsyncLocalStorage
//    为空 ⇒ qqClient 只能回退 .env（本机为空）⇒ isMock() 恒 true ⇒ 每条订阅都被判
//    「QQ 未配置凭据（MOCK 模式）」，库里明明存着 AppSecret 却永远用不上（pushCount 恒 0）。
// 归属铁律：只按记录自身 botAppId 查库；缺 appId / 查不到 secret ⇒ fail-closed，
//    绝不回退 .env、绝不借用演示机器人，也绝不因为 /api 上下文存在就跳过校验。
async function recCredential(coll, rec) {
  const appId = String((rec && rec.botAppId) || '').trim()
  if (!appId || typeof coll !== 'function') return null
  let row = null
  try {
    const bots = coll('user_bots')
    row = await bots.findOne({ appId: appId }) || await bots.findOne({ botAppId: appId })
  } catch (e) { return null }
  if (!row || !String(row.appSecret || '').trim()) return null
  return {
    appId: String(row.appId || appId),
    secret: String(row.appSecret),
    environment: row.environment === 'sandbox' ? 'sandbox' : 'production',
    source: 'subscription',
  }
}

// ── 投递：真发。**MOCK 一律判失败**，绝不假装成功 ──
// 🚨 qqClient 的 safe() 在未配置凭据时返回 { ok:true, configured:false, data:<演示数据> }，
//    若只看 ok 就会把「压根没发出去」记成「已推送」—— 典型假绿。故必须三级判定：
//    configured:false ⇒ 失败；有 configured 但没 message_id ⇒ 失败（结果不确定）；否则成功。
async function deliver(user, rec, card, coll) {
  const tg = subTarget(rec)
  if (!tg.id) return { ok: false, err: '该订阅没有推送目标' }
  let qq = null
  try { qq = require('../qqClient') } catch (e) { qq = null }
  if (!qq) return { ok: false, err: '未加载 QQ 客户端模块' }
  const need = tg.type === 'channel' ? 'sendChannelMessage' : (tg.type === 'c2c' ? 'sendC2cMessage' : 'sendGroupMessage')
  if (typeof qq[need] !== 'function') {
    return { ok: false, err: '当前 QQ 客户端未提供 ' + need + '，无法发送到该目标（' + tg.type + '）' }
  }

  const recAppId = String((rec && rec.botAppId) || '').trim()
  if (!recAppId) {
    return { ok: false, err: '该订阅缺少所属机器人（botAppId），按失败处理：请删除后重新添加' }
  }
  const cred = await recCredential(coll, rec)
  // 请求上下文里已经绑了「同一台机器人」的凭据就直接复用（避免每条都查库）；
  // 绑的是别的机器人、或定时侧没有上下文时，必须用记录自己的凭据重绑，防串号。
  const cur = (typeof qq.currentCred === 'function') ? qq.currentCred() : null
  const bound = !!cur && !!cur.secret && String(cur.appId || '') === String((cred && cred.appId) || recAppId)
  if (!cred && !bound) {
    return { ok: false, err: '订阅所属机器人 ' + recAppId + ' 在本机没有可用 QQ 凭据（AppID/AppSecret）；请到「我的机器人」添加并校验凭据' }
  }

  // ──「全部群聊 / 全部私聊」：推送时动态展开为当前真实目标名单（名单不是快照）──
  // 单目标时 targets=[tg]，后续逐目标发送路径与改造前完全一致。
  // 展开失败 / 空名单 ⇒ fail-closed，绝不编造目标或记成「已推送」。
  let targets = [tg]
  if (tg.all) {
    try {
      targets = await allTargets.expandTargets(coll, rec.botAppId, tg.type)
    } catch (e) {
      return { ok: false, err: '展开全部目标失败：' + String((e && e.message) || e) }
    }
    if (!targets.length) {
      return { ok: false, err: tg.type === 'c2c'
        ? '当前没有私聊过机器人的用户，无法推送「全部私聊」'
        : '当前没有可用的群，无法推送「全部群聊」（请先在「群管理」同步群列表）' }
    }
  }

  // ── 结构化发送：订阅卡片一律先走 Markdown（msg_type=2）+ 键盘，链接不落在正文 ──
  //    🚨 旧版把 Markdown 文本当纯文本外发 ⇒ 加粗符号与行内链接全部裸奔（用户截图）。
  //       现在按 QQ 官方 v2 组包（见 qqClient.js）；注释里不复述旧调用，避免守卫自命中。
  const md = String((card && card.markdown) || '')
  const noImgMd = String((card && card.fallbackMarkdown) || '')
  const plain = String((card && card.plain) || md.replace(/\*\*/g, '').replace(/!\[[^\]]*\]\([^)]*\)/g, '').trim())
  const keyboard = (card && card.keyboard) || null

  // target 参数化：单目标时就是 tg，全部目标时是展开后的每一个真实目标。
  const sendOne = async function (target, opts, c2cText) {
    let r
    if (target.type === 'channel') r = await qq.sendChannelMessage(target.id, opts)
    else if (target.type === 'c2c') {
      // 🚨 单聊接口不认 keyboard，markdown 也必须当字符串传；msgType 必须是 'markdown'/'text'
      //    字符串（传数字 0 会被 qqClient 当成非文本并把 content 清空 —— tasks.js 踩过的坑）。
      r = await qq.sendC2cMessage(target.id, String(c2cText || opts.content || ''),
        Object.prototype.hasOwnProperty.call(opts, 'markdown') ? 'markdown' : 'text')
    } else r = await qq.sendGroupMessage(target.id, opts)
    if (!r || !r.ok) {
      const err = String((r && (r.error || r.message)) || '发送未成功')
      // 超时 ≠ 失败：QQ 可能已收下，绝不能降级重发（一次调用刷 2~3 条）
      return { ok: false, err: err, noFallback: /timeout|ETIMEDOUT|TIMEDOUT|abort/i.test(err) }
    }
    if (r.configured === false) {
      return { ok: false, err: 'QQ 未配置凭据（MOCK 模式），消息并未真正下发；请到「我的机器人」填真实 AppID / AppSecret', noFallback: true }
    }
    // 🚨 单聊成功时官方回 HTTP 204 No Content（无 message_id）——这是「已送达」语义，
    //    必须判成功并**停止降级**。旧实现把它当失败 ⇒ 三级降级每级都真发一遍（用户一次
    //    收到 3 条重复消息），且整条记失败零推进游标，下一轮又重发（真库 fail=52/ok=0 实证）。
    const d = r.data || {}
    const mid = d.message_id || d.messageId
    if (!mid && !(target.type === 'c2c' && d.noContent)) {
      return { ok: false, err: 'QQ 接口未返回 message_id，发送结果不确定（按失败处理，下一轮重试）' }
    }
    // 频道主动消息审核中（304023）：平台只收下排队，审核通过前频道里看不到 ——
    // 把真实状态带回 note，任务日志里就不会再写出一条"已推送"的假成功。
    const audit = (typeof qq.auditNoteOf === 'function') ? qq.auditNoteOf(r) : ''
    // pending=审核中（未送达）：不能留档成桌面已发消息，否则桌面显示与 QQ 不一致。
    if (audit) return { ok: true, note: audit, pending: true }
    // 带出真正下发的正文 / 键盘 / message_id，供 sendTarget 留档（与 QQ 同一份）。
    const body = Object.prototype.hasOwnProperty.call(opts, 'markdown')
      ? String(opts.markdown || '')
      : String(opts.content || c2cText || '')
    return {
      ok: true, note: String((r.data && r.data.note) || ''),
      mid: String(mid || ''),
      body: target.type === 'c2c' ? String(c2cText || body) : body,
      keyboard: target.type === 'group' ? (opts.keyboard || null) : null,
    }
  }

  // 与小程序 _subDeliverOne 同款三级降级：带图卡片 → 无图卡片 → 纯文本。
  // 第三方封面取不到会让整条 markdown 被平台拒 ⇒ 必须逐级退，绝不一次失败就判死。
  // c2c 专用文本在 subCard 里已备好（链接写成 markdown 超链接，不靠 keyboard）。
  // 老卡或没有该字段时如实退回同一份 md/plain，绝不编造链接。
  const c2cMd = String((card && card.c2cMarkdown) || md)
  const c2cNoImg = String((card && card.c2cFallbackMarkdown) || noImgMd || c2cMd)
  const tries = [{ opts: { markdown: md, keyboard: keyboard }, c2c: c2cMd, tag: 'card' }]
  if (noImgMd && noImgMd !== md) tries.push({ opts: { markdown: noImgMd, keyboard: keyboard }, c2c: c2cNoImg, tag: 'card-noimg' })
  tries.push({ opts: { content: plain }, c2c: plain, tag: 'text' })

  // 单个目标：三级降级（带图卡片 → 无图卡片 → 纯文本），判定与改造前逐字一致。
  const sendTarget = async function (target) {
    const errs = []
    for (const t of tries) {
      let r
      try {
        r = await sendOne(target, t.opts, t.c2c)
      } catch (e) {
        const s = String((e && e.message) || e)
        if (/timeout|ETIMEDOUT|TIMEDOUT|abort/i.test(s)) {
          return { ok: true, note: '已发出（发送超时未回执，QQ 侧可能已收到，未重复发送）' }
        }
        errs.push(t.tag + ': ' + s)
        continue
      }
      if (r.ok) {
        const note = t.tag === 'text' ? 'Markdown 卡片未被平台接受，已用纯文本兜底发送'
          : (t.tag === 'card-noimg' ? '封面图未被平台接受，已用无图卡片发送' : String(r.note || ''))
        // 🚨 真发成功即留档（审核态 pending / channel 除外）：桌面「消息」页只读本地库，
        //    官方无历史拉取接口，只发不写 ⇒ QQ 里有订阅卡片、桌面会话一条没有。
        if (!r.pending && target.type !== 'channel') {
          try {
            const pr = require('../pushRecord')
            await pr.recordPushOut({
              coll, botAppId: rec.botAppId, ownerUserId: rec.ownerUserId,
              targetType: target.type === 'c2c' ? 'c2c' : 'group', targetId: target.id,
              body: String(r.body || ''), keyboard: r.keyboard || null,
              mode: t.tag === 'text' ? 'text' : 'markdown', msgId: r.mid || '',
              url: String((card && card.url) || ''),
            })
          } catch (e) { /* 留档失败不影响发送结果 */ }
        }
        return { ok: true, note: note }
      }
      errs.push(t.tag + ': ' + r.err)
      if (r.noFallback) break   // MOCK / 超时：绝不继续降级，更不能把演示数据记成成功
    }
    return { ok: false, err: errs.join(' / ') || '消息发送失败（未知原因）' }
  }
  // 逐目标发送 + 聚合：单目标时结果结构与改造前完全一致；全部目标时汇总成功/失败数。
  const send = async function () {
    const results = []
    for (const target of targets) {
      const r = await sendTarget(target)
      results.push({ target: target, ok: r.ok, note: r.note || '', err: r.err || '' })
    }
    return allTargets.summarize(results, !!tg.all)
  }
  try {
    return bound ? await send() : await qq.withBotCredential(cred, send)
  } catch (e) {
    return { ok: false, err: String((e && e.message) || e) }
  }
}

// ══════════════════════════════════════════════════════════════════════════
// 定时侧执行器（供 scheduler.js 调用）
//
// 为什么放在这里而不是 scheduler 里：feedOf / newItems / mergePending / deliver /
// renderDigest / daysOf 全是本模块私有件。若在 scheduler 里重写一遍，就会出现
// 「手动检查」与「到点推送」两条路径判定不一致——同一篇文章手动能推、到点漏推。
// 导出的是**同一套函数**，scheduler 只负责「什么时候调用」。
//
// 与 action 的区别：这里没有登录态 user，归属靠记录自身的 botAppId（写库时就定了），
// 绝不从任何入参推断归属。
// ══════════════════════════════════════════════════════════════════════════

// 抓取扫描：按记录自身的检查间隔，逐条抓取 → 建基线 / 入汇总队列 / 直发
// opts: { now, intervalMin, limit, dryRun }
async function scanFeeds(coll, opts) {
  const o = opts || {}
  const nowMs = Number(o.now) || Date.now()
  const now = new Date(nowMs)
  const defInterval = Math.max(3, Math.min(180, Number(o.intervalMin) || 15))
  const limit = Math.max(1, Math.min(200, Number(o.limit) || 60))
  const dryRun = !!o.dryRun

  // 传入 botAppId ⇒ 只跑这一台机器人的订阅（手动 tick 用）；不传 ⇒ 全表（本机调度器用）
  const w = { enabled: { $ne: false } }
  if (o.botAppId) w.botAppId = String(o.botAppId)
  const rows = await coll(COL_SUB).find(w).toArray()
  const out = { scanned: rows.length, due: 0, fetched: 0, baseline: 0, queued: 0, pushed: 0, failed: 0, skipped: 0, details: [] }

  // 🚨 96 条订阅、每轮最多扫 60 条：绝不能按库的自然顺序直接 slice，否则后加的订阅
  //    永远排在 60 名外，界面一直显示「等待首次抓取」。检查时间从旧到新，
  //    从未检查的（lastCheckedAt 缺失）排最前；同一档再按创建时间从旧到新。
  const checkedAtOf = function (r) {
    const t = r && r.lastCheckedAt ? new Date(r.lastCheckedAt).getTime() : 0
    return isFinite(t) ? t : 0
  }
  const createdAtOf = function (r) {
    const t = r && r.createdAt ? new Date(r.createdAt).getTime() : 0
    return isFinite(t) ? t : 0
  }
  rows.sort(function (a, b) { return (checkedAtOf(a) - checkedAtOf(b)) || (createdAtOf(a) - createdAtOf(b)) })

  // 同一 bot 的公众号配置只取一次（一次扫描几十条记录，别每条都查库）
  const cfgCache = {}
  async function cfgOf(appId) {
    const k = String(appId || '')
    if (!(k in cfgCache)) cfgCache[k] = await mpCfg(coll, k).catch(function () { return null })
    return cfgCache[k]
  }

  for (const rec of rows.slice(0, limit)) {
    const tg = subTarget(rec)
    if (!tg.id) { out.skipped++; out.details.push({ id: rec._id, skip: '没有推送目标' }); continue }

    // 间隔判定：记录自带的 checkIntervalMin 优先（5~180 夹取），否则用扫描默认值
    const every = Math.max(5, Math.min(180, Number(rec.checkIntervalMin) || defInterval))
    const last = rec.lastCheckedAt ? new Date(rec.lastCheckedAt).getTime() : 0
    if (last && (nowMs - last) < every * 60000) { out.skipped++; continue }
    out.due++

    if (dryRun) { out.details.push({ id: rec._id, dry: true, name: rec.name || '' }); continue }

    let feed = null
    try {
      feed = await feedOf(rec, await cfgOf(rec.botAppId))
    } catch (e) {
      feed = { items: [], diag: [], source: '', reason: String((e && e.message) || e) }
    }
    const items = (feed && feed.items) || []
    const reason = String((feed && feed.reason) || '源未返回条目')

    // 检查状态照常回写（失败原因如实记录，绝美化成「没更新」）
    await coll(COL_SUB).updateOne({ _id: rec._id }, {
      $set: {
        lastCheckedAt: now,
        lastFeedSource: (feed && feed.source) || '',
        lastFeedError: items.length ? '' : reason,
        updateTime: now,
      },
    })

    if (!items.length) {
      out.failed++
      out.details.push({ id: rec._id, ok: false, reason: reason })
      continue
    }
    out.fetched++

    // 首次订阅：整批记入基线，一条不推，绝不回溯历史
    if (!subCursor.hasBaseline(rec)) {
      await coll(COL_SUB).updateOne({ _id: rec._id }, {
        $set: Object.assign({}, subCursor.baselinePatch(rec, items, now), { updateTime: now }),
      })
      out.baseline++
      out.details.push({ id: rec._id, ok: true, baseline: true, count: items.length })
      continue
    }

    const fresh = newItems(items, rec)
    if (!fresh.length) {
      out.details.push({ id: rec._id, ok: true, fresh: 0 })
      continue
    }

    // 汇总模式：只入队，等 digestHour 到点统一发；只认领指纹，不推进水位 / 游标
    if (rec.digest) {
      const queue = mergePending(rec, fresh)
      await coll(COL_SUB).updateOne({ _id: rec._id }, {
        $set: Object.assign({ pendingItems: queue, updateTime: now }, subCursor.claimPatch(rec, fresh)),
      })
      out.queued++
      out.details.push({ id: rec._id, ok: true, queued: fresh.length, pending: queue.length })
      continue
    }

    // 直发模式：与「立即检查」同一条降级链。只推最新一条；游标仍按整批 fresh 推进。
    const toPush = pushOnlyLatest(fresh)
    const card = await renderCard(rec.type, rec.name || '', toPush)
    const dr = await deliver(null, rec, card, coll)
    if (!dr.ok) {
      // 🚨 失败零推进：seenIds / 水位 / 游标原地不动，下一轮同一批自动重试
      await coll(COL_SUB).updateOne({ _id: rec._id }, {
        $set: {
          lastPushError: String(dr.err || '').slice(0, 200), lastPushFailAt: now,
          pushFailCount: (Number(rec.pushFailCount) || 0) + 1, updateTime: now,
        },
      })
      out.failed++
      out.details.push({ id: rec._id, ok: false, reason: String(dr.err || '发送失败') })
      continue
    }
    await coll(COL_SUB).updateOne({ _id: rec._id }, {
      $set: Object.assign({
        lastPushAt: now,
        lastPushTitle: String((toPush[0] || {}).title || '').slice(0, 80),
        pushCount: (Number(rec.pushCount) || 0) + 1,
        pushItemCount: (Number(rec.pushItemCount) || 0) + toPush.length,
        lastPushError: '',
        lastPushNote: String(dr.note || '').slice(0, 120),
        pushLog: pushLogAppend(rec, toPush),
        updateTime: now,
      }, subCursor.advancePatch(rec, fresh, nowMs)),
    })
    out.pushed++
    out.details.push({ id: rec._id, ok: true, pushed: toPush.length, fresh: fresh.length })
  }
  return out
}

// 汇总扫描：只在「整点且该记录 digestHour 命中」的分钟里发，按日去重
// opts: { now, force(boolean: 忽略小时/周几限制), dryRun }
async function scanDigests(coll, opts) {
  const o = opts || {}
  const nowMs = Number(o.now) || Date.now()
  const now = new Date(nowMs)
  const bj = bjPartsOfLocal(nowMs)
  const key = dayKey(nowMs) + ' ' + String(bj.hour).padStart(2, '0')
  const force = !!o.force

  const w = { enabled: { $ne: false }, digest: true }
  if (o.botAppId) w.botAppId = String(o.botAppId)
  const rows = await coll(COL_SUB).find(w).toArray()
  const out = { scanned: rows.length, due: 0, sent: 0, empty: 0, failed: 0, skipped: 0, details: [] }

  for (const rec of rows) {
    if (!rec.digest) continue
    const hour = Number(rec.digestHour) || 20
    // 到点判定：必须是整点那一分钟（tick 每分钟一次，避免同一小时被触发 60 次）
    if (!force) {
      if (bj.minute !== 0) { out.skipped++; continue }
      if (hour !== bj.hour) { out.skipped++; continue }
      const days = daysOf(rec)
      if (days.length && days.indexOf(bj.dow) < 0) { out.skipped++; continue }
    }
    // 🚨 去重键是「计划日期 + 计划时刻」，不是「当前分钟」：
    //    若拿当前分钟做键，tick 在 20:00 跑完后 20:01 又会再算一次「没发过」。
    if (!force && String(rec.lastDigestKey || '') === key) { out.skipped++; continue }
    out.due++

    let items = pendingOf(rec)
    if (!items.length) {
      // 队列空：默认发一条「今日无更新」；记录上关掉了 no-update-notify 之外的场景才静默
      if (rec.digestNoUpdateNotify) { out.skipped++; out.details.push({ id: rec._id, skip: '无更新且已关闭空推送' }); continue }
      out.empty++
    }

    const tg = subTarget(rec)
    if (!tg.id) { out.failed++; out.details.push({ id: rec._id, ok: false, reason: '没有推送目标' }); continue }

    const card = items.length
      ? renderDigest(rec.type || 'wechatMp', rec.name || '', items, rec.digestTpl, { titleOnly: !!rec.digestTitleOnly })
      : {
        tpl: 'empty',
        markdown: '📭 **' + String(rec.name || '') + ' · 今日无更新**\n\n今天还没有新内容，明天再看。',
        plain: String(rec.name || '') + ' · 今日无更新\n今天还没有新内容，明天再看。',
        shown: 0,
      }
    const dr = await deliver(null, rec, card, coll)
    if (!dr.ok) {
      await coll(COL_SUB).updateOne({ _id: rec._id }, {
        $set: {
          lastPushError: String(dr.err || '').slice(0, 200), lastPushFailAt: now,
          pushFailCount: (Number(rec.pushFailCount) || 0) + 1, updateTime: now,
        },
      })
      out.failed++
      out.details.push({ id: rec._id, ok: false, reason: String(dr.err || '发送失败') })
      continue
    }
    // 发送成功才清队列 + 记去重键 + 推进判新水位（失败保留队列，下一轮/下一天还能补）
    await coll(COL_SUB).updateOne({ _id: rec._id }, {
      $set: Object.assign({
        pendingItems: [],
        lastDigestKey: key,
        lastPushAt: now,
        lastPushTitle: items.length ? ('汇总 ' + items.length + ' 篇') : '今日无更新',
        pushCount: (Number(rec.pushCount) || 0) + 1,
        pushItemCount: (Number(rec.pushItemCount) || 0) + items.length,
        lastPushError: '',
        lastPushNote: String(dr.note || '').slice(0, 120),
        pushLog: items.length ? pushLogAppend(rec, items) : (rec.pushLog || []),
        updateTime: now,
      }, items.length ? subCursor.advancePatch(rec, items, nowMs) : {}),
    })
    out.sent++
    out.details.push({ id: rec._id, ok: true, count: items.length })
  }
  return out
}

// 本地极简北京时间字段（避免为了 6 行代码去 require 一个新模块，语义见 cron-match.bjPartsOf）
function bjPartsOfLocal(ms) {
  const d = new Date((Number(ms) || Date.now()) + 8 * 3600 * 1000)
  return { hour: d.getUTCHours(), minute: d.getUTCMinutes(), dow: d.getUTCDay(), dom: d.getUTCDate(), month: d.getUTCMonth() + 1, year: d.getUTCFullYear() }
}

module.exports = {
  regAll, subDeco, renderCard, pushOnlyLatest, renderDigest, DIGEST_TPL_META, DIGEST_TPLS, MP_DIGEST_HOURS, SUB_TYPE_LABEL,
  // 状态文案 / 投递（守卫脚本真跑用）
  friendlyErr, pushStatusText, recCredential, deliver,
  // 定时侧
  scanFeeds, scanDigests, subTarget, daysOf, dayKey, deliver,
}
