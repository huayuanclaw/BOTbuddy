// mybot/* + settings/* + admin/check actions：设置页核心切片（P3）
// 契约对齐小程序 pages/settings/settings.js + cloudfunctions/qq-bot-api/index.js 的
// handleMyBotList|Add|Delete|Switch|GetActive|Verify / handleSettingsIntentsGet|Set|TokenInfo。
//
// ⚠️ 安全边界（REFERENCE.md「云函数安全边界」）：
//   ① 归属只用服务端查库得到的 ownerUserId + botAppId；入站 appId 只是「操作目标」，
//      必须先查到归属当前用户的记录才允许 switch/delete，绝不信任入站 ownerUserId。
//   ② admin/check 唯一入口 fail-closed：只认库里 users.platformAdmin === true，
//      不从 payload 读任何管理员标记。
//   ③ 诊断信息绝不回整串 token / secret，只给长度 + 前 6 位（maskSecret）。
const qq = require('../qqClient')
const { scope, guard, ok, fail, maskSecret, newId } = require('./_common')

const VALID_APPID = /^\d{8,12}$/

// 凭据 / 激活机器人一变，事件网关就得重建：旧连接还握着旧 secret（QQ 侧已失效），
// 不重建会出现「校验通过了但依然收不到消息」。
// 网关是可选的旁路（GATEWAY_OFF=1 时不存在），它失败绝不能让保存凭据失败。
//
// ⚠️ 「停掉其它连接」必须按 ownerUserId 限定在自己名下：
//    早期写成「停掉除 appId 以外的所有网关」，等于任一用户点一次校验/切换，
//    就把别人正在收消息的机器人一起踢下线（表现：别人的机器人 online 突然变 reconnect，
//    没有任何报错，只有『怎么又不回消息了』）。多租户串扰，比功能缺失更难查。
async function kickGateway(appId, onlyThisOne, ownerUserId) {
  try {
    const gw = require('../qqGateway')
    if (onlyThisOne && ownerUserId) {
      const mine = await require('../db').collection('user_bots').find({ ownerUserId }).toArray()
      const ids = new Set(mine.map((b) => String(b.appId)))
      for (const s of gw.statusAll()) {
        if (String(s.appId) !== String(appId) && ids.has(String(s.appId))) gw.stopOne(s.appId)
      }
    }
    gw.restart(require('../db'), String(appId)).catch(() => {})
  } catch (e) { /* 忽略：网关不可用不影响凭据保存 */ }
}

// QQ Intents 标志位（与真实 INTENT_BITS 同名，供设置页复选框渲染）
// 官方 event-emit.html 的位定义：
//   PUBLIC_GUILD_MESSAGES(1<<30) → AT_MESSAGE_CREATE（子频道内 @机器人），**基础权限默认可用**
//   GUILD_MESSAGES(1<<9)        → MESSAGE_CREATE（频道内全部消息），**仅私域机器人**可订阅
// 之前清单里没有 PUBLIC_GUILD_MESSAGES，用户根本看不到「频道 @机器人」这一项，
// 也就无从判断频道回复到底订没订；GUILD_MESSAGES 的说明又写成「需申请的消息权限」，
// 与官方「仅私域可设置」不符。这里按官方原文改正，并把频道 @ 单独列出来。
const INTENT_FLAGS = [
  { key: 'PUBLIC_GUILD_MESSAGES', label: '频道@消息', desc: '子频道内 @机器人 后被动回复（基础权限，默认开着）', defaultOn: true },
  { key: 'GUILD_MESSAGES', label: '频道全部消息', desc: '仅私域机器人可订阅；订阅后频道内每条消息都会进回复链' },
  { key: 'GUILDS', label: '频道事件', desc: '频道 / 子频道创建、变更、删除' },
  { key: 'GUILD_MEMBERS', label: '频道成员', desc: '成员加入 / 离开' },
  { key: 'DIRECT_MESSAGE', label: '频道私信', desc: '频道内私信（DIRECT_MESSAGE_CREATE）' },
  { key: 'GROUP_AT_MESSAGE_CREATE', label: '群聊@消息', desc: '群里 @ 机器人的消息' },
  // 官方 c2c_msg_receive.html / c2c_msg_reject.html：C2C_MSG_RECEIVE / C2C_MSG_REJECT
  // 与单聊消息同属 GROUP_AND_C2C_EVENT (1<<25)，勾选这一项才会收到用户在资料卡
  // 开启/关闭「主动消息」的回调；关掉这一项，好友的开关状态就不会再更新。
  { key: 'C2C_MESSAGE_CREATE', label: '单聊消息', desc: '私聊机器人；同一 1<<25 位还会收到「主动消息」开启/关闭事件（C2C_MSG_RECEIVE / REJECT）' }
]

function botView(b) {
  return {
    id: b._id || b.id, appId: b.appId || '', nickname: b.nickname || b.appId || '未命名',
    environment: b.environment || 'production', isActive: !!b.isActive,
    status: b.status || 'offline', lastVerifiedAt: b.lastVerifiedAt || null, lastError: b.lastError || ''
    // ⚠️ appSecret 绝不出现在列表响应里
  }
}

function regAll(reg) {
  // ── 我的机器人 ──
  reg('mybot/list', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    const rows = await coll('user_bots').find({ ownerUserId: user.uid }).toArray()
    const valid = rows.filter(b => b.appId && VALID_APPID.test(String(b.appId)))
    // 自愈：名下已有机器人，却一条都没激活 ⇒ 自动激活最近添加的那条。
    // 不加这一步的话，服务端 authUser 拿不到 botAppId ⇒ 所有业务域返回空数据集、
    // 自检永远「未绑定激活机器人」，用户看到的就是「机器人不能用」。
    let autoActivated = ''
    if (valid.length && !valid.some(b => b.isActive)) {
      const pick = valid.slice().sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0))[0]
      await coll('user_bots').updateOne({ ownerUserId: user.uid, appId: pick.appId }, { $set: { isActive: true } })
      pick.isActive = true
      autoActivated = String(pick.appId)
    }
    const bots = valid.map(botView)
    return ok({ bots, total: bots.length, autoActivated },
      autoActivated ? ('已自动激活 ' + autoActivated + '（名下无激活机器人时自愈）') : 'ok')
  })

  reg('mybot/check', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    const rows = await coll('user_bots').find({ ownerUserId: user.uid }).toArray()
    const active = rows.find(b => b.isActive) || null
    return ok({ hasBot: !!active, activeBot: active ? botView(active) : null, totalBots: rows.length })
  })

  reg('mybot/add', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const appId = String(payload.appId || '').trim()
    const appSecret = String(payload.appSecret || '').trim()
    if (!appId || !appSecret) return fail('App ID 和 App Secret 必填')
    if (!VALID_APPID.test(appId)) return fail('App ID 格式错误：应为 8~12 位纯数字')
    const c = coll('user_bots')
    // 全局唯一：不允许两个用户绑同一个 QQ 机器人；但**自己重复提交要当成「更新凭据」**——
    // QQ 平台重置 App Secret 后旧值立即失效，而绑定关系不该逼用户先删再加
    // （删还删不掉：激活中的机器人有保护）。这正是「secret 失效后无路可走」的成因。
    const existing = await c.findOne({ appId })
    if (existing && String(existing.ownerUserId) !== String(user.uid)) {
      return fail('该 App ID 的机器人已被其他账号绑定', 409)
    }
    const nickname = String(payload.nickname || '').trim() || appId
    const environment = payload.environment === 'sandbox' ? 'sandbox' : 'production'

    let id = ''
    let rebind = false
    if (existing) {
      rebind = true
      id = String(existing._id)
      const all = await c.find({ ownerUserId: user.uid }).toArray()
      for (const b of all) {
        if (String(b._id) !== id && b.isActive) await c.updateOne({ _id: b._id }, { $set: { isActive: false } })
      }
      await c.updateOne({ _id: existing._id }, {
        $set: {
          appSecret, botAppId: appId, nickname, environment,
          isActive: true, status: 'offline', lastError: '', updatedAt: new Date()
        }
      })
    } else {
      id = newId('ub')
      // 新加的这台一律抢过激活位：用户点「添加」的语义就是「我要用这台」。
      // 早期写成 isActive: !hasActive（已有激活就不抢），后果是「旧机器人 secret 已失效、
      // 又加了一台好的」时，激活位还压在坏的那台上 ⇒ 界面显示新机器人 online，
      // 但凭据注入/网关仍取旧的 ⇒ 照旧收不到消息，且看不出为什么。
      const all = await c.find({ ownerUserId: user.uid }).toArray()
      for (const b of all) {
        if (b.isActive) await c.updateOne({ _id: b._id }, { $set: { isActive: false } })
      }
      await c.insertOne({
        _id: id,
        ownerUserId: user.uid, botAppId: appId, appId, appSecret,
        nickname, environment,
        status: 'offline', isActive: true, lastError: '', createdAt: new Date()
      })
    }

    // 存完立刻真校验一次：让用户马上知道「这个 secret 到底能不能用」，
    // 而不是先看到「已添加」，再点校验才发现 100016。
    const v = await qq.verifyCredential(appId, appSecret)
    const errText = v.ok ? '' : String(v.error || '').slice(0, 300).split(appSecret).join('***')
    await c.updateOne({ _id: id }, {
      $set: {
        lastVerifiedAt: new Date(),
        status: v.ok ? 'online' : 'offline',
        lastError: v.ok ? '' : (errText || '未通过校验')
      }
    })
    // 凭据一变，事件网关必须重建：旧连接还握着旧 secret（QQ 侧已失效），
    // 不重建的话「校验通过」了却依然收不到消息。
    const saved = await c.findOne({ appId })
    if (saved && saved.isActive) kickGateway(appId, true, user.uid)

    if (v.ok) {
      return ok({ id, appId, rebind, verified: true, tokenLength: v.tokenLength }, rebind ? '凭据已更新，校验通过（已拿到 access_token）' : '机器人已添加并校验通过')
    }
    return ok({ id, appId, rebind, verified: false, error: errText },
      (rebind ? '凭据已更新，但校验未通过：' : '机器人已添加，但校验未通过：') + errText)
  })

  // 单独改 Secret：不必重填昵称/环境，也不必先删再加
  reg('mybot/update_secret', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const appId = String(payload.appId || '').trim()
    const appSecret = String(payload.appSecret || '').trim()
    if (!appId || !appSecret) return fail('App ID 和 App Secret 必填')
    const c = coll('user_bots')
    const b = await c.findOne({ ownerUserId: user.uid, appId })
    if (!b) return fail('机器人不存在或无权修改', 404)
    await c.updateOne({ _id: b._id }, { $set: { appSecret, updatedAt: new Date() } })
    const v = await qq.verifyCredential(appId, appSecret)
    const errText = v.ok ? '' : String(v.error || '').slice(0, 300).split(appSecret).join('***')
    await c.updateOne({ _id: b._id }, {
      $set: { lastVerifiedAt: new Date(), status: v.ok ? 'online' : 'offline', lastError: v.ok ? '' : (errText || '未通过校验') }
    })
    if (!v.ok) return ok({ verified: false, error: errText }, '校验未通过：' + errText)
    if (b.isActive) kickGateway(appId, true, user.uid)
    return ok({ verified: true, tokenLength: v.tokenLength }, '凭据已更新并通过校验')
  })

  reg('mybot/switch', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const appId = String(payload.appId || '').trim()
    if (!appId) return fail('缺少要切换的 App ID')
    const c = coll('user_bots')
    // 必须先确认目标归属当前用户：入站只给「操作目标」，判权在服务端查库
    const target = await c.findOne({ ownerUserId: user.uid, appId })
    if (!target) return fail('机器人不存在或无权切换', 404)
    const all = await c.find({ ownerUserId: user.uid }).toArray()
    for (const b of all) {
      await c.updateOne({ ownerUserId: user.uid, appId: b.appId }, { $set: { isActive: b.appId === appId } })
    }
    // 切换后 token 里不含 botAppId，下一次请求 authUser 会重新查库取到新的激活机器人
    // 网关同步：旧机器人必须断开（否则两台同时收消息），新机器人立刻连上
    kickGateway(appId, true, user.uid)
    return ok({ appId, botAppId: target.botAppId || appId, nickname: target.nickname || appId }, '已切换激活机器人')
  })

  reg('mybot/delete', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const appId = String(payload.appId || '').trim()
    if (!appId) return fail('缺少要删除的 App ID')
    const c = coll('user_bots')
    const target = await c.findOne({ ownerUserId: user.uid, appId })
    if (!target) return fail('机器人不存在或无权删除', 404)
    if (target.isActive) return fail('不能删除当前激活的机器人，请先切换到其它机器人', 409)
    await c.deleteOne({ ownerUserId: user.uid, appId })
    try { require('../qqGateway').stopOne(appId) } catch (e) {}
    return ok(null, '机器人绑定已删除')
  })

  reg('mybot/get_active', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    const b = await coll('user_bots').findOne({ ownerUserId: user.uid, isActive: true })
    if (!b) return ok({ active: null }, '暂无激活机器人')
    // 凭证只读展示也必须脱敏：只给长度 + 前 6 位
    return ok({
      active: {
        appId: b.appId, nickname: b.nickname || b.appId, environment: b.environment || 'production',
        botAppId: b.botAppId || b.appId, secret: maskSecret(b.appSecret)
      }
    })
  })

  reg('mybot/verify', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const appId = String(payload.appId || '').trim()
    const b = appId
      ? await coll('user_bots').findOne({ ownerUserId: user.uid, appId })
      : await coll('user_bots').findOne({ ownerUserId: user.uid, isActive: true })
    if (!b) return fail('机器人不存在或无权校验', 404)

    // 🚨 真校验：拿 appId + secret 去换 app_access_token，换到才算通过。
    //    旧实现是「只要 configured 就写 online」，等于永远绿 —— 凭据错了也显示在线。
    const v = await qq.verifyCredential(b.appId, b.appSecret)
    const errText = v.ok ? '' : String(v.error || '').slice(0, 300).split(String(b.appSecret || '\u0000')).join('***')

    await coll('user_bots').updateOne(
      { ownerUserId: user.uid, appId: b.appId },
      { $set: { lastVerifiedAt: new Date(), status: v.ok ? 'online' : 'offline', lastError: errText } }
    )
    if (!v.configured) {
      return ok({ verified: false, configured: false, status: 'offline', reason: v.error },
        '未发起真实校验：' + v.error)
    }
    if (!v.ok) {
      return ok({ verified: false, configured: true, status: 'offline', appId: b.appId, error: errText },
        '凭证校验失败：' + errText)
    }
    return ok({
      verified: true, configured: true, status: 'online', appId: b.appId,
      tokenLength: v.tokenLength, tokenPrefix: v.tokenPrefix
    }, '凭证校验通过（已成功获取 app_access_token）')
  })

  // 公网回调基址：优先显式配置；托管工作台没有环境变量注入时，按本次请求的
  // X-Forwarded-* / Host 推导。绝不能把 http://localhost:3000 展示给用户去填 QQ 平台——
  // localhost 指向 QQ 服务器自己，永远收不到回调（截图里那个地址就是旧逻辑的占位值）。
  function publicBaseOf(req, payload) {
    // 最高优先级：浏览器显式传入的 location.origin（沙箱反向代理会改写后端 Host，
    // 服务端自己推导会得到内网 sandbox 域名，QQ 平台无法访问）。
    const fromBrowser = String((payload && payload.publicBase) || '').trim()
    if (/^https:\/\//i.test(fromBrowser)) return { base: fromBrowser.replace(/\/+$/, ''), source: 'browser' }
    const configured = String(process.env.PUBLIC_API_BASE || '').trim()
    if (configured) return { base: configured.replace(/\/+$/, ''), source: 'env' }
    const h = (req && req.headers) || {}
    const proto = String(h['x-forwarded-proto'] || (req && req.protocol) || 'http').split(',')[0].trim()
    const host = String(h['x-forwarded-host'] || h.host || '').split(',')[0].trim()
    if (host) return { base: proto + '://' + host, source: 'request' }
    return { base: 'http://localhost:' + (process.env.PORT || 3000), source: 'local' }
  }

  // WorkBuddy 分享链接要求每个请求带 ?sharecode=…，否则平台网关在到达后端前就 403。
  // 回调地址同样要带它；从 /api 的 query 或 Referer 里取，取不到就明确提示。
  function shareCodeOf(req, payload) {
    let sc = String((payload && payload.sharecode) || '')
    if (!sc) sc = String((req && req.query && req.query.sharecode) || '')
    if (!sc) {
      const ref = String(((req && req.headers) || {}).referer || '')
      try { sc = new URL(ref).searchParams.get('sharecode') || '' } catch (e) { /* 非 URL 忽略 */ }
    }
    return sc
  }

  reg('mybot/callback_url', async ({ user, coll, req, payload }) => {
    const g = guard(user); if (g) return g
    const { base, source } = publicBaseOf(req, payload)
    const sc = shareCodeOf(req, payload)
    const bot = await coll('user_bots').findOne({ ownerUserId: user.uid, isActive: true })
    // 🚨 必须带上 ?appId=：回调体的 d 里没有 appid，多机器人共用同一 URL 时
    //    服务端只能靠这个参数找到该机器人自己的 App Secret 来验签，否则一律 503。
    //    托管分享模式还必须带 sharecode，否则平台网关 403「链接不完整」。
    const parts = []
    if (bot && bot.appId) parts.push('appId=' + encodeURIComponent(bot.appId))
    if (sc) parts.push('sharecode=' + encodeURIComponent(sc))
    const url = base + '/webhook/qq' + (parts.length ? ('?' + parts.join('&')) : '')
    const hosted = (source === 'request' || source === 'browser') && /^https:\/\//i.test(base)
    return ok({
      webhookUrl: url,
      appId: bot ? bot.appId : '',
      https: /^https:\/\//i.test(base),
      baseSource: source,
      shareCodeRequired: hosted && !sc,
      note: !bot
        ? '尚未绑定激活机器人，先绑定再复制地址'
        : hosted
          ? 'WorkBuddy 托管地址已自动推导：整条（含 ?appId= 与 sharecode）填到 QQ 开放平台 → 开发设置 → 事件订阅与回调 → Webhook 回调地址。当前接入方式默认是 WebSocket，只有切换成 Webhook 才需要填。'
          : source === 'local'
            ? '当前是本机地址：QQ 服务器无法访问 localhost。桌面端请用 WebSocket 接入；若要 Webhook，请部署到公网 HTTPS 并配置 PUBLIC_API_BASE。'
            : '把该地址（含 ?appId=）填到 QQ 开放平台 → 机器人 → 开发设置 → 回调地址，必须是公网可访问的 HTTPS'
    })
  })

  reg('mybot/selfcheck', async ({ user, coll, req, payload }) => {
    const g = guard(user); if (g) return g
    const bot = await coll('user_bots').findOne({ ownerUserId: user.uid, isActive: true })
    const cred = qq.currentCred()
    const { base, source } = publicBaseOf(req, payload)
    const sc = shareCodeOf(req, payload)
    const publicHttps = /^https:\/\//i.test(base) && source !== 'local'
    const checklist = [
      { key: 'login', label: '账号已登录', passed: true },
      { key: 'bot', label: '已绑定并激活机器人', passed: !!bot, detail: bot ? (bot.nickname || bot.appId) : '名下没有激活的机器人' },
      { key: 'appid', label: 'App ID 格式正确（8~12 位数字）', passed: !!bot && VALID_APPID.test(String(bot.appId || '')) },
      { key: 'secret', label: 'App Secret 已填写', passed: !!bot && !!(bot.appSecret) },
      { key: 'qq', label: 'QQ 凭据可用（来源：' + (cred.source === 'bot' ? '机器人自身' : cred.source === 'env' ? '.env' : '无') + '）', passed: qq.configured },
      { key: 'verified', label: '凭据已通过真实校验（成功换到 token）', passed: !!bot && bot.status === 'online', detail: bot && bot.lastError ? bot.lastError : '' },
      {
        key: 'webhook',
        label: '回调地址可达（公网 HTTPS' + ((source === 'request' || source === 'browser') ? '，含 sharecode' : '') + '）',
        passed: publicHttps && !!sc && source !== 'local',
        detail: base + ((source === 'request' || source === 'browser')
          ? (sc ? '（来自浏览器实际访问地址 + sharecode）' : '（缺少 sharecode，QQ 回调会被平台拦截）')
          : (source === 'env' ? '（来自 PUBLIC_API_BASE）' : '（本机占位地址，QQ 无法访问）'))
      }
    ]
    return ok({
      checklist, passed: checklist.every(x => x.passed), configured: qq.configured,
      credentialSource: cred.source, appId: cred.appId || ''
    })
  })

  // ── Token / Intents ──
  reg('settings/token_info', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    // 铁律：诊断信息禁整串 token，只许长度 + 前 6 位。
    // 凭据来源必须按「当前激活机器人」取，不再只读 .env（否则库里填了也永远显示未配置）。
    const cred = qq.currentCred()
    const masked = maskSecret(cred.secret)
    return ok({
      tokenStatus: qq.configured ? 'configured' : 'not_configured',
      tokenOk: qq.configured ? true : null,
      fetchedAt: new Date().toISOString(),
      source: cred.source, appId: cred.appId || '',
      secretLength: masked.length, secretPrefix: masked.prefix, configured: masked.configured,
      note: '仅返回长度与前缀，不返回完整凭证'
    })
  })

  reg('dashboard/refresh_token', async ({ user }) => {
    const g = guard(user); if (g) return g
    const cred = qq.currentCred()
    if (!qq.configured) return ok({ refreshed: false, configured: false, reason: '当前机器人没有 App Secret，.env 也未配置' }, '未刷新')
    // 真去换一次 token（缓存里有效的会直接命中），失败如实返回
    const v = await qq.verifyCredential(cred.appId, cred.secret)
    return ok({
      refreshed: v.ok, configured: true, source: cred.source,
      error: v.ok ? '' : v.error
    }, v.ok ? 'Token 已刷新' : '刷新失败：' + v.error)
  })

  reg('settings/intents_get', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return ok({ intents: [], _error: 'NO_ACTIVE_BOT' }, '请先选择一个机器人')
    const row = await coll('bot_config').findOne({ ...scope(user), type: 'intents_config' })
    const cfg = (row && row.intents) || {}
    return ok({
      // defaultOn 的项（频道@消息）缺省视为开启：老配置里没有这个 key，
      // 显示成未勾选会与实际订阅状态相反，用户会以为频道 @ 收不到。
      intents: INTENT_FLAGS.map(f => ({ ...f, enabled: f.defaultOn ? cfg[f.key] !== false : !!cfg[f.key] })),
      rawValue: (row && row.rawValue) || 0, _scopedTo: user.botAppId
    })
  })

  reg('settings/intents_set', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    if (!user.botAppId) return fail('请先选择一个机器人')
    const intents = payload.intents
    if (!intents || typeof intents !== 'object' || Array.isArray(intents)) return fail('缺少 intents 配置对象')
    // 只接受白名单内的 key，避免把任意字段写进配置
    const clean = {}
    for (const f of INTENT_FLAGS) if (Object.prototype.hasOwnProperty.call(intents, f.key)) clean[f.key] = !!intents[f.key]
    const s = scope(user)
    const c = coll('bot_config')
    const row = await c.findOne({ ...s, type: 'intents_config' })
    if (row) await c.updateOne({ ...s, type: 'intents_config' }, { $set: { intents: clean, rawValue: 0, _updateTime: new Date() } })
    else await c.insertOne({ ...s, type: 'intents_config', intents: clean, rawValue: 0, _updateTime: new Date() })
    return ok({ intents: clean }, 'Intents 配置已保存（作用于当前激活机器人）')
  })

  // ── 事件网关（WebSocket）──
  // 程序收消息只有两条路：公网 webhook，或出站 WS。桌面端没有公网地址 ⇒ 网关是唯一活路。
  reg('gateway/status', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    const rows = await coll('user_bots').find({ ownerUserId: user.uid }).toArray()
    const ids = new Set(rows.map((b) => String(b.appId)))
    const all = require('../qqGateway').statusAll().filter((s) => ids.has(String(s.appId)))
    return ok({
      gateways: all,
      offline: String(process.env.GATEWAY_OFF || '') === '1'
    })
  })

  reg('gateway/restart', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    let appId = String(payload.appId || '').trim()
    if (!appId) {
      const b = await coll('user_bots').findOne({ ownerUserId: user.uid, isActive: true })
      appId = String((b && b.appId) || '')
    }
    if (!appId) return fail('没有可重连的机器人')
    const own = await coll('user_bots').findOne({ ownerUserId: user.uid, appId })
    if (!own) return fail('机器人不存在或无权操作', 404)
    const r = await require('../qqGateway').restart(require('../db'), appId)
    if (!r.ok) return fail(r.error || '重连失败')
    return ok({ status: r.status }, '网关已重建，正在连接 QQ')
  })

  // ── 管理员判定：唯一入口，fail-closed ──
  reg('admin/check', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    let isAdmin = false
    try {
      const u = await coll('users').findOne({ _id: user.uid })
      isAdmin = !!(u && u.platformAdmin === true)
    } catch (e) { isAdmin = false }
    // 绝不从 payload 读 isAdmin / role / level
    return ok({ isAdmin, checked: true })
  })
}

module.exports = { regAll, INTENT_FLAGS }
