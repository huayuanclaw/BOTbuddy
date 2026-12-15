// admin/* actions：后台管理。
// 原 admin/stats 是「单用户视角」（按 ownerUserId / scope 隔离），供桌面端旧卡片使用；
// 2026-11-24 起新增 admin/platform/* 一组「平台全局视角」接口：
//   - 统计覆盖全工作平台（所有已注册用户 / 机器人 / 群 / 订阅源），不再按当前账号隔离；
//   - 支持管理员查看并修改平台级用户与机器人数据（白名单字段，敏感字段只读脱敏）。
// 安全：平台级接口全部经 requireAdmin() 服务端查库判定，fail-closed，绝不从 payload 读角色。
const qq = require('../qqClient')
const db = require('../db')
const { scope, guard, ok, fail } = require('./_common')

// 服务端管理员判定：只认库里 users.platformAdmin === true。
// 与 settings.js 的 admin/check 同口径；绝不信任 payload / token 里的角色字段。
async function requireAdmin(user, coll) {
  const g = guard(user); if (g) return g
  try {
    const u = await coll('users').findOne({ _id: user.uid })
    if (!(u && u.platformAdmin === true)) {
      return { ok: false, code: 403, message: '仅平台管理员可访问后台数据' }
    }
  } catch (e) {
    // fail-closed：判定异常一律拒绝，不降级放行
    return { ok: false, code: 403, message: '管理员身份校验失败，已拒绝' }
  }
  return null
}

// 脱敏：用户列表绝不回传密码哈希 / 密保答案等敏感字段（只回是否存在）
function publicUser(u) {
  if (!u) return null
  return {
    _id: u._id,
    username: u.username || '',
    phone: u.phone || '',
    registeredFrom: u.registeredFrom || '',
    createdAt: u.createdAt || '',
    platformAdmin: !!u.platformAdmin,
    hasPassword: !!u.passwordHash,
    hasSecurityQuestion: !!(u.securityQuestion || u.securityAnswerHash)
  }
}

// 脱敏：机器人列表的 appSecret 只回掩码，避免后台页面泄漏密钥明文
function publicBot(b) {
  if (!b) return null
  const secret = String(b.appSecret || '')
  return {
    _id: b._id,
    botAppId: b.botAppId || b.appId || '',
    appId: b.appId || '',
    appSecretMask: secret ? (secret.slice(0, 3) + '****' + secret.slice(-3)) : '',
    nickname: b.nickname || '',
    ownerUserId: b.ownerUserId || '',
    isSystem: !!b.isSystem,
    isActive: !!b.isActive,
    environment: b.environment || '',
    status: b.status || '',
    createdAt: b.createdAt || '',
    lastVerifiedAt: b.lastVerifiedAt || '',
    lastError: b.lastError || ''
  }
}

function regAll(reg) {
  // ── 兼容保留：桌面端旧「系统状态」卡片仍在调；口径维持单用户，不改动其返回契约 ──
  reg('admin/stats', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    const uid = user.uid
    const s = scope(user)
    const [bot, groupCount, subCount, botCount] = await Promise.all([
      coll('user_bots').findOne({ ownerUserId: uid, isActive: true }),
      coll('known_groups').countDocuments({ ...s, alive: { $ne: false } }),
      coll('subscribe_sources').countDocuments(s),
      coll('user_bots').countDocuments({ ownerUserId: uid })
    ])
    const data = {
      version: process.env.APP_VERSION || '0.1.0-desktop',
      dataMode: require('../cloudDb').enabled() ? 'cloud' : (db.isMemory() ? 'memory' : 'mongodb'),
      qqConfigured: qq.configured,
      bot: bot ? {
        appId: bot.botAppId || bot.appId,
        nickname: bot.nickname || '',
        isSystem: !!bot.isSystem,
        isActive: !!bot.isActive
      } : null,
      counts: { bots: botCount, groups: groupCount, subscriptions: subCount },
      generatedAt: new Date().toISOString()
    }
    return { ok: true, code: 0, data }
  })

  // ── 平台级统计：覆盖全工作平台，按管理员权限门控 ──
  reg('admin/platform/stats', async ({ user, coll }) => {
    const deny = await requireAdmin(user, coll); if (deny) return deny
    const [users, bots, groups, subs] = await Promise.all([
      coll('users').find({}).toArray(),
      coll('user_bots').find({}).toArray(),
      coll('known_groups').find({}).toArray(),
      coll('subscribe_sources').find({}).toArray()
    ])
    // bots 已是全部机器人，直接用它算在线数；不再重复查一次 user_bots（原 allBots 与之完全相同）
    const onlineBots = bots.filter(b => b.status === 'online' && b.isActive !== false).length
    const adminCount = users.filter(u => u.platformAdmin === true).length
    return ok({
      version: process.env.APP_VERSION || '0.1.0-desktop',
      dataMode: require('../cloudDb').enabled() ? 'cloud' : (db.isMemory() ? 'memory' : 'mongodb'),
      qqConfigured: qq.configured,
      counts: {
        users: users.length,
        admins: adminCount,
        bots: bots.length,
        botsOnline: onlineBots,
        groups: groups.filter(g => g.alive !== false).length,
        subscriptions: subs.length
      },
      generatedAt: new Date().toISOString()
    })
  })

  // ── 平台用户列表（脱敏）──
  reg('admin/platform/users', async ({ user, coll }) => {
    const deny = await requireAdmin(user, coll); if (deny) return deny
    const users = await coll('users').find({}).toArray()
    users.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')))
    return ok({ list: users.map(publicUser), total: users.length })
  })

  // ── 平台机器人列表（脱敏）──
  reg('admin/platform/bots', async ({ user, coll }) => {
    const deny = await requireAdmin(user, coll); if (deny) return deny
    const bots = await coll('user_bots').find({}).toArray()
    bots.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')))
    return ok({ list: bots.map(publicBot), total: bots.length })
  })

  // ── 管理员修改平台用户：仅白名单字段，敏感字段（密码/密保/用户名）一律不可改 ──
  reg('admin/platform/user-update', async ({ payload, user, coll }) => {
    const deny = await requireAdmin(user, coll); if (deny) return deny
    const id = String((payload && payload.id) || '')
    if (!id) return fail('缺少用户 id')
    const target = await coll('users').findOne({ _id: id })
    if (!target) return fail('用户不存在', 404)
    // 不允许通过后台修改内置 admin 的用户名/密码，也不接受任何敏感字段
    const patch = {}
    if (payload.phone !== undefined) patch.phone = String(payload.phone || '')
    if (payload.platformAdmin !== undefined) patch.platformAdmin = payload.platformAdmin === true
    if (Object.keys(patch).length === 0) return fail('没有可更新的字段')
    patch.updatedAt = new Date().toISOString()
    await coll('users').updateOne({ _id: id }, { $set: patch })
    const fresh = await coll('users').findOne({ _id: id })
    return ok(publicUser(fresh), '用户已更新')
  })

  // ── 管理员修改平台机器人：仅白名单字段，appSecret 不可改 ──
  reg('admin/platform/bot-update', async ({ payload, user, coll }) => {
    const deny = await requireAdmin(user, coll); if (deny) return deny
    const id = String((payload && payload.id) || '')
    if (!id) return fail('缺少机器人 id')
    const target = await coll('user_bots').findOne({ _id: id })
    if (!target) return fail('机器人不存在', 404)
    const patch = {}
    if (payload.nickname !== undefined) patch.nickname = String(payload.nickname || '').slice(0, 40)
    if (payload.isActive !== undefined) patch.isActive = payload.isActive === true
    if (payload.environment !== undefined) patch.environment = String(payload.environment || 'production').slice(0, 40)
    if (Object.keys(patch).length === 0) return fail('没有可更新的字段')
    patch.updatedAt = new Date().toISOString()
    await coll('user_bots').updateOne({ _id: id }, { $set: patch })
    const fresh = await coll('user_bots').findOne({ _id: id })
    return ok(publicBot(fresh), '机器人已更新')
  })
}

module.exports = { regAll }
