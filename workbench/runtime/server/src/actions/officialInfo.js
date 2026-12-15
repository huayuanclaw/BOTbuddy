// officialInfo/* actions：按 QQ 官方 OpenAPI 文档「真实获取」群信息 / 群内状态 /
// 频道详情 / 子频道列表 / 已登记群的官方资料批量补齐。
//
// 背景（2026-11-13）：桌面端既有 group/info、group/bot_state 刻意零平台调用，只回本地
// 事件真值 + 8 个恒 not-available 的平台字段清单（历史 11253 白名单结论，59/0 守卫锁定）。
// 用户要求「按官方文档获取」，因此这里做**独立通道**：groups.js 一字不动，新 action
// 真调官方端点、逐字段按文档映射；11253 / 无凭据 / 上游失败 / 空响应 / 空列表一律
// fail-closed 且如实标注。
//
// 官方文档（2026-11-13 实测取回，11-16 新增用户基本信息）：
//   GET /v2/users/{user_openid}/info         10 QPS  响应 4 字段（40184001 无好友关系）
//   GET /v2/groups/{group_openid}/info        30 QPM  响应 7 字段（11253 仅白名单机器人可用）
//   GET /v2/groups/{group_openid}/bot_state   30 QPM  响应 5 字段（11253 仅白名单机器人可用）
//   GET /guilds/{guild_id}                    50 QPS  响应 9 字段（无 /v2 前缀）
//   GET /guilds/{guild_id}/channels           50 QPS  响应 channels[12 字段]（无 /v2 前缀）
//   GET /users/@me/guilds                            机器人已加入频道列表（无 /v2 前缀）
//   POST /v2/generate_url_link                50 QPS  请求 callback_data → 响应 data.url（生成分享链接）
//
// 铁律：
//   ① 归属只按登录态 user（guard）+ 当前机器人凭据（入口 withBotCredential 已绑定），不跨函数判权；
//   ② 路径参数必须过 [A-Za-z0-9_-] 白名单，绝不把任意输入拼进 URL（防路径穿越 / SSRF）；
//   ③ 绝不编造：无任何真实响应时 fields[].value 恒 null、rows 恒 []、state='unavailable'；
//   ④ MOCK / 演示数据不算成功；0 结果不报「同步完成」；
//   ⑤ 群列表官方 enrich 带 60s 短缓存 + 50 群上限 + 10 并发，避免打爆官方 30 QPM。
const qq = require('../qqClient')
const { guard, ok, fail } = require('./_common')
const F = require('../data/officialApiFields')
const groupRegistry = require('../groupRegistry')
// 退群纠偏单一真源：与 12 个群级 action 共用同一套「非群成员 / 资源不存在」识别与三键回写。
// groups.js 不反向 require officialInfo，无循环依赖。
const groupActions = require('./groups')

// 官方 id 都是平台下发的 opaque 串，只允许安全字符；长度上限防止超长 URL。
function safeId(v, max) {
  const s = String(v == null ? '' : v).trim()
  if (!s) return ''
  if (s.length > (max || 128)) return ''
  return /^[A-Za-z0-9_-]+$/.test(s) ? s : ''
}

function hintFor(r, denied) {
  if (denied) return F.GROUP_11253_HINT
  if (r && r.configured === false) {
    return '当前机器人没有真实 AppSecret，无法调用官方接口。请到「我的机器人」补全凭据并校验通过。'
  }
  return '调用官方接口失败，原因见上方；未拿到真值前不展示任何推测内容。'
}

// 把 qqClient 的 {ok, configured, data, error} 统一翻成前端展示结构（单对象）。
// 🚨 只有 ok && configured===true && data 非空对象才算 available；其余一律 unavailable。
function toView(api, target, r, spec, extraHint) {
  const hasData = !!(r && r.ok && r.configured !== false && r.data && typeof r.data === 'object')
  const reason = hasData ? '' : String((r && r.error) || '官方接口未返回数据（fail-closed，不编造）')
  const denied = F.isPermissionDenied(reason)
  return {
    api, target,
    state: hasData ? 'available' : 'unavailable',
    configured: !!(r && r.configured),
    denied, reason,
    hint: extraHint ? String(extraHint) : hintFor(r, denied),
    fields: F.buildRows(spec, hasData ? r.data : null, hasData, reason),
    fetched_at: new Date().toISOString(),
    source: 'qq-official-openapi'
  }
}

// 列表态：数组响应 → 列定义 + 逐行字段。0 结果 / 失败一律 rows=[]（绝不填演示行）。
function toListView(api, target, r, spec, extraHint) {
  const okShape = !!(r && r.ok && r.configured !== false)
  const list = okShape && Array.isArray(r.data) ? r.data : []
  const reason = okShape
    ? (list.length ? '' : '官方接口返回空列表（0 条），按 fail-closed 处理，不编造任何数据。')
    : String((r && r.error) || '官方接口未返回数据（fail-closed，不编造）')
  const denied = F.isPermissionDenied(reason)
  const built = F.buildListRows(spec, list, okShape, reason)
  return {
    api, target,
    state: built.state,
    configured: !!(r && r.configured),
    denied,
    reason: built.reason,
    hint: extraHint ? String(extraHint) : hintFor(r, denied),
    columns: built.columns,
    rows: built.rows,
    count: built.count,
    fetched_at: new Date().toISOString(),
    source: 'qq-official-openapi'
  }
}

// ── 群列表官方 enrich 的短缓存 ────────────────────────────────────────
// 前端 loadGroups() 会在 onLoad / onShow / 切 Tab 反复调用；官方 /info 只有 30 QPM，
// 不做缓存会立刻限流。缓存键带 {ownerUserId, botAppId, ids}，绝不跨用户 / 跨机器人命中。
const ENRICH_TTL = 60 * 1000
const ENRICH_MAX = 50
const ENRICH_BATCH = 10
const enrichCache = new Map()
function _resetEnrichCache() { enrichCache.clear() }

async function enrichGroupIds(ids, cacheKey) {
  const hit = enrichCache.get(cacheKey)
  if (hit && Date.now() - hit.at < ENRICH_TTL) return hit.value
  const list = []
  for (let i = 0; i < ids.length; i += ENRICH_BATCH) {
    const batch = ids.slice(i, i + ENRICH_BATCH)
    const part = await Promise.all(batch.map(async id => {
      let r
      try { r = await qq.getGroupInfo(id) }
      catch (e) { r = { ok: false, configured: true, error: String((e && e.message) || e) } }
      const has = !!(r && r.ok && r.configured !== false && r.data)
      const reason = has ? '' : String((r && r.error) || '官方接口未返回数据（fail-closed，不编造）')
      return {
        groupOpenid: id,
        state: has ? 'available' : 'unavailable',
        configured: !!(r && r.configured),
        denied: F.isPermissionDenied(reason),
        // 官方「机器人非群成员 / 群已注销 / 资源不存在」= 机器人已不在该群的可靠信号。
        // 只标记、不在此写库（enrichGroupIds 无归属上下文）；由 group/official_list 按三键纠偏。
        botLeft: !has && groupActions.isBotNotInGroupError({ error: reason }),
        reason,
        fields: F.buildRows(F.GROUP_INFO_FIELDS, has ? r.data : null, has, reason),
        official: has ? r.data : null
      }
    }))
    list.push(...part)
  }
  const available = list.filter(x => x.state === 'available').length
  const denied = list.some(x => x.denied)
  const value = {
    api: F.GROUP_INFO_API,
    state: available ? (available === list.length ? 'available' : 'partial') : 'unavailable',
    configured: list.some(x => x.configured),
    denied,
    count: list.length,
    available,
    list,
    note: available
      ? ('已按官方文档补齐 ' + available + '/' + list.length + ' 个群的官方资料；其余群的原因逐条保留。')
      : (denied ? F.GROUP_11253_HINT : '官方群资料接口未返回任何真值，群列表保持本地事件真值，不编造。'),
    fetched_at: new Date().toISOString(),
    source: 'qq-official-openapi'
  }
  enrichCache.set(cacheKey, { at: Date.now(), value })
  return value
}

function regAll(reg) {
  // ── 用户基本信息：官方 GET /v2/users/{user_openid}/info（4 字段，11-16 新增）──
  // 登录态专属（不进 PUBLIC）；目标 openid 走与群/频道相同的白名单，绝不拼进未校验的 URL。
  reg('c2c/official_info', async ({ user, payload }) => {
    const g = guard(user); if (g) return g
    const p = payload || {}
    const uid = safeId(p.userOpenid || p.openid || p.targetOpenid, 128)
    if (!uid) return fail('缺少合法的 user_openid（只允许字母、数字、下划线与连字符）', 400)
    let r
    try { r = await qq.getUserInfo(uid) }
    catch (e) { r = { ok: false, configured: true, error: String((e && e.message) || e) } }
    return ok(toView(F.USER_INFO_API, uid, r, F.USER_INFO_FIELDS),
      r && r.ok ? '已按官方文档获取用户基本信息' : '按官方文档调用未拿到真值，原因已如实返回')
  })

  // ── 生成分享链接：官方 POST /v2/generate_url_link（邀请用户添加机器人为好友）──
  // 登录态专属（不进 PUBLIC）；callback_data 由 wrapper 按 UTF-8 字节 ≤32 校验并原样透传，
  // 这里不截断、不编造。只有拿到官方 data.url（http(s)）才算 available，其余一律 fail-closed。
  reg('c2c/official_share_link', async ({ user, payload }) => {
    const g = guard(user); if (g) return g
    const p = payload || {}
    const cb = p.callbackData == null ? '' : String(p.callbackData)
    let r
    try { r = await qq.generateUrlLink(cb) }
    catch (e) { r = { ok: false, configured: true, error: String((e && e.message) || e) } }
    const hasUrl = !!(r && r.ok && r.configured !== false && r.data && /^https?:\/\//i.test(String(r.data.url || '')))
    const reason = hasUrl ? '' : String((r && r.error) || '官方接口未返回分享链接（fail-closed，不编造）')
    return ok({
      api: F.GENERATE_URL_LINK_API,
      state: hasUrl ? 'available' : 'unavailable',
      configured: !!(r && r.configured),
      callback_data: cb,
      url: hasUrl ? String(r.data.url) : '',
      reason,
      hint: hasUrl ? '' : '请确认当前机器人的 AppID/AppSecret 已校验通过、callback_data 不超过 32 字节；生成失败请稍后重试。',
      fields: F.buildRows(F.SHARE_LINK_FIELDS, hasUrl ? r.data : null, hasUrl, reason),
      fetched_at: new Date().toISOString(),
      source: 'qq-official-openapi'
    }, hasUrl ? '已按官方文档生成分享链接' : '生成分享链接未拿到真值，原因已如实返回')
  })

  // ── 群基本信息：官方 GET /v2/groups/{group_openid}/info ──
  reg('group/official_info', async ({ user, payload }) => {
    const g = guard(user); if (g) return g
    const p = payload || {}
    const gid = safeId(p.groupOpenid || p.groupId, 128)
    if (!gid) return fail('缺少合法的 group_openid（只允许字母、数字、下划线与连字符）', 400)
    let r
    try { r = await qq.getGroupInfo(gid) }
    catch (e) { r = { ok: false, configured: true, error: String((e && e.message) || e) } }
    return ok(toView(F.GROUP_INFO_API, gid, r, F.GROUP_INFO_FIELDS),
      r && r.ok ? '已按官方文档获取群基本信息' : '按官方文档调用未拿到真值，原因已如实返回')
  })

  // ── 群资料「获取并保存」：按官方 GET /v2/groups/{group_openid}/info 取真值后落平台槽位 ──
  // 🚨 官方值必须写 platformMemberCount / nameSource='platform'，不能走 group/profile_set
  //    的手动槽位；否则手动优先级会永远压住后续官方同步，且来源标签会撒谎。
  // 无凭据 / 11253 / 空响应 / 群未登记一律 fail-closed，绝不写任何推测值。
  reg('group/official_apply', async ({ user, coll, payload }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return fail('未绑定激活机器人，不能同步官方群资料', 403)
    const p = payload || {}
    const gid = safeId(p.groupOpenid || p.groupId, 128)
    if (!gid) return fail('缺少合法的 group_openid（只允许字母、数字、下划线与连字符）', 400)
    const where = { ownerUserId: user.uid, botAppId: user.botAppId, groupOpenid: gid }
    const doc = await coll('known_groups').findOne(where)
    if (!doc) return { ok: false, code: 404, message: '未找到该群记录（只能同步本机器人已登记的群）' }

    let r
    try { r = await qq.getGroupInfo(gid) }
    catch (e) { r = { ok: false, configured: true, error: String((e && e.message) || e) } }
    const has = !!(r && r.ok && r.configured !== false && r.data && typeof r.data === 'object' && Object.keys(r.data).length)
    if (!has) {
      const reason = String((r && r.error) || '官方接口未返回数据（fail-closed，不编造）')
      const denied = F.isPermissionDenied(reason)
      return ok({
        api: F.GROUP_INFO_API, target: gid, state: 'unavailable',
        configured: !!(r && r.configured), denied, reason,
        hint: hintFor(r, denied),
        fields: F.buildRows(F.GROUP_INFO_FIELDS, null, false, reason),
        fetched_at: new Date().toISOString(), source: 'qq-official-openapi',
        applied: false, saved: null
      }, '按官方文档调用未拿到真值，群资料未改动')
    }

    const d = r.data
    const name = String(d.group_name || '').trim()
    const count = Number(d.group_member_num) || 0
    const now = new Date()
    const patch = {
      updatedAt: now,
      officialName: name,
      officialMemberCount: count,
      officialGroupInfo: d,
      officialFetchedAt: now,
      // 官方真值落平台槽位；清空手动槽位，保证 displayGroupProfile 按平台口径生效
      manualMemberCount: 0,
      platformMemberCount: count,
      memberCount: count,
      memberCountSource: count > 0 ? 'platform' : 'unknown',
      name: name || ('群 · ' + groupRegistry.shortGroupId(gid)),
      nameSource: name ? 'platform' : 'placeholder',
      alive: true,
      lastActive: true,
      lastSeen: now
    }
    await coll('known_groups').updateOne(where, { $set: patch })
    const updated = Object.assign({}, doc, patch)
    const saved = groupRegistry.displayGroupProfile(updated, 0)
    return ok({
      api: F.GROUP_INFO_API, target: gid, state: 'available',
      configured: true, denied: false, reason: '', hint: '',
      fields: F.buildRows(F.GROUP_INFO_FIELDS, d, true, ''),
      official: d, applied: true, saved,
      groupOpenid: gid,
      fetched_at: now.toISOString(), source: 'qq-official-openapi'
    }, '已按官方文档获取群名和人数并保存')
  })

  // ── 机器人在群内状态：官方 GET /v2/groups/{group_openid}/bot_state（5 字段）──
  reg('group/official_bot_state', async ({ user, payload }) => {
    const g = guard(user); if (g) return g
    const p = payload || {}
    const gid = safeId(p.groupOpenid || p.groupId, 128)
    if (!gid) return fail('缺少合法的 group_openid（只允许字母、数字、下划线与连字符）', 400)
    let r
    try { r = await qq.getBotState(gid) }
    catch (e) { r = { ok: false, configured: true, error: String((e && e.message) || e) } }
    return ok(toView(F.GROUP_BOT_STATE_API, gid, r, F.GROUP_BOT_STATE_FIELDS),
      r && r.ok ? '已按官方文档获取机器人群内状态' : '按官方文档调用未拿到真值，原因已如实返回')
  })

  // ── 群列表官方资料批量补齐：以 group/list 同源的 known_groups 为输入 ──
  // 不改动 group/list 的任何既有字段：前端只把结果挂到每行的 official* 附加字段上。
  reg('group/official_list', async ({ user, coll, payload }) => {
    const g = guard(user); if (g) return g
    const p = payload || {}
    const scope = { ownerUserId: user.uid, botAppId: user.botAppId || '' }
    let ids = []
    if (Array.isArray(p.groupOpenids) && p.groupOpenids.length) {
      ids = p.groupOpenids.map(x => safeId(x, 128)).filter(Boolean)
    } else {
      const rows = await coll('known_groups').find({ ...scope, alive: { $ne: false } }).toArray()
      ids = rows.map(x => safeId(x.groupOpenid || x.groupId || x._id, 128)).filter(Boolean)
    }
    ids = Array.from(new Set(ids)).slice(0, ENRICH_MAX)
    if (!ids.length) {
      return ok({ api: F.GROUP_INFO_API, state: 'unavailable', configured: false, denied: false,
        count: 0, available: 0, list: [],
        note: '当前机器人名下没有已登记的群：QQ 官方不提供「机器人所在群列表」接口，群由收到的群事件自动登记。请先在群里 @ 机器人发一条消息。',
        fetched_at: new Date().toISOString(), source: 'qq-official-openapi' },
      '当前机器人名下没有已登记的群')
    }
    const cacheKey = scope.ownerUserId + '|' + scope.botAppId + '|' + ids.join(',')
    const v = await enrichGroupIds(ids, cacheKey)

    // ── 自动更新：官方核验判定「机器人已不在该群」的，按 {ownerUserId,botAppId,groupOpenid}
    //    三键精确回写 alive=false（不删数据、可逆：重新收到该群事件会自动复活）。
    //    这是打开群列表就会触发的全量核验，正好补上「退群事件在离线期间丢失」的缺口；
    //    与 12 个群级 action 共用同一 markLeftIfNotMember 口径（含 11253 排除，绝不误伤）。
    //    归属隔离：markLeftIfNotMember 内部按 scope(user) 精筛，只动当前用户 + 当前机器人的记录。
    let leftCount = 0
    for (const row of (v.list || [])) {
      if (!row || !row.botLeft) continue
      const corrected = await groupActions.markLeftIfNotMember(
        coll, user, row.groupOpenid, { error: row.reason })
      // 只有真正写库成功（__leftMarked===true）才计数：归属不符 / 查无记录 / 非退群文案均不算
      if (corrected && corrected.__leftMarked === true) leftCount++
    }
    if (leftCount > 0) {
      // 缓存里的 list 仍带旧值；清掉后下次打开重新核验，alive=false 的群已被 group/list 过滤
      _resetEnrichCache()
      v.note = String(v.note || '') + ' 已自动更新 ' + leftCount + ' 个机器人已不在的群。'
    }
    return ok(v, v.note)
  })

  // ── 频道详情：官方 GET /guilds/{guild_id} ──
  reg('channel/official_info', async ({ user, payload }) => {
    const g = guard(user); if (g) return g
    const p = payload || {}
    const gid = safeId(p.guildId || p.id, 128)
    if (!gid) return fail('缺少合法的 guild_id（只允许字母、数字、下划线与连字符）', 400)
    let r
    try { r = await qq.getGuildDetail(gid) }
    catch (e) { r = { ok: false, configured: true, error: String((e && e.message) || e) } }
    return ok(toView(F.GUILD_DETAIL_API, gid, r, F.GUILD_DETAIL_FIELDS),
      r && r.ok ? '已按官方文档获取频道详情' : '按官方文档调用未拿到真值，原因已如实返回')
  })

  // ── 子频道列表：官方 GET /guilds/{guild_id}/channels（Channel 12 字段）──
  reg('channel/official_channels', async ({ user, payload }) => {
    const g = guard(user); if (g) return g
    const p = payload || {}
    const gid = safeId(p.guildId || p.id, 128)
    if (!gid) return fail('缺少合法的 guild_id（只允许字母、数字、下划线与连字符）', 400)
    let r
    try { r = await qq.getChannelList(gid) }
    catch (e) { r = { ok: false, configured: true, error: String((e && e.message) || e) } }
    const v = toListView(F.GUILD_CHANNELS_API, gid, r, F.GUILD_CHANNEL_FIELDS)
    return ok(v, v.state === 'available'
      ? ('已按官方文档获取 ' + v.count + ' 个子频道')
      : '按官方文档调用未拿到子频道列表，原因已如实返回')
  })
}

module.exports = { regAll, safeId, toView, toListView, _resetEnrichCache }
