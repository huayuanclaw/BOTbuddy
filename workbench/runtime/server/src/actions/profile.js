// auth/profile_* + profile/notification* actions：个人中心核心切片（P3）
// 契约对齐小程序 pages/profile/{profile,edit,notifications,security}.js +
// cloudfunctions/qq-bot-api/index.js 的 handleAuthProfileGet|Update / handleProfileNotifications|Read。
//
// ⚠️ profile_update 只接受白名单字段：绝不允入站改 username / passwordHash / platformAdmin / role，
//    否则「改昵称」会变成提权入口。
const bcrypt = require('bcryptjs')
const { guard, ok, fail } = require('./_common')
const avatarStore = require('../avatarStore')

const PROFILE_FIELDS = ['nickname', 'avatar', 'bio', 'phone']

function profileView(u) {
  return {
    userId: u._id || u.userId, username: u.username,
    nickname: u.nickname || u.username, avatar: u.avatar || '', bio: u.bio || '',
    phone: u.phone || '', email: u.email || '', loginType: u.loginType || 'local',
    hasPassword: !!u.passwordHash,
    binds: { phone: !!(u.phone), email: !!(u.email), wechat: false, qq: false },
    lastLogin: u.lastLogin || null
  }
}

function regAll(reg) {
  reg('auth/profile_get', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    const u = await coll('users').findOne({ _id: user.uid })
    if (!u) return fail('用户不存在', 404)
    return ok(profileView(u))
  })

  reg('auth/profile_update', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const u = await coll('users').findOne({ _id: user.uid })
    if (!u) return fail('用户不存在', 404)
    const patch = {}
    for (const k of PROFILE_FIELDS) {
      if (payload[k] !== undefined) patch[k] = String(payload[k] == null ? '' : payload[k]).trim()
    }
    if (patch.phone && !/^1\d{10}$/.test(patch.phone)) return fail('手机号格式错误')
    if (!Object.keys(patch).length) return fail('没有需要更新的字段')
    patch._updateTime = new Date()
    await coll('users').updateOne({ _id: user.uid }, { $set: patch })
    return ok({ user: profileView(Object.assign({}, u, patch)) }, '个人资料已更新')
  })

  // 头像直传：前端选本地图片 → data URL → 服务端校验魔数后落盘 → 写 profile.avatar。
  // 不把 base64 塞进用户文档，也不接受 svg/javascript 等可执行内容。
  reg('profile/avatar_upload', async ({ payload, user, coll, req }) => {
    const g = guard(user); if (g) return g
    const parsed = avatarStore.parseDataUrl(payload && payload.dataUrl)
    if (!parsed.ok) return fail(parsed.error)
    const u = await coll('users').findOne({ _id: user.uid })
    if (!u) return fail('用户不存在', 404)
    const saved = avatarStore.saveAvatar(user.uid, parsed)
    if (!saved.ok) return fail(saved.error)
    const url = avatarStore.avatarUrl(req, saved.filename)
    if (!url) return fail('头像地址生成失败')
    try {
      await coll('users').updateOne({ _id: user.uid }, { $set: { avatar: url, _updateTime: new Date() } })
    } catch (e) {
      avatarStore.removeAvatar(user.uid, url)
      return fail('头像保存失败')
    }
    // 只清理自己的旧本地头像，绝不动外部 URL 或其他账号的文件。
    if (u.avatar && u.avatar !== url) avatarStore.removeAvatar(user.uid, u.avatar)
    return ok({ url, avatar: url, bytes: saved.bytes }, '头像已上传')
  })

  reg('auth/change_password', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const u = await coll('users').findOne({ _id: user.uid })
    if (!u) return fail('用户不存在', 404)
    if (!u.passwordHash) return fail('当前账号未设置密码', 400)
    if (!bcrypt.compareSync(String(payload.oldPassword || ''), u.passwordHash)) return fail('原密码不正确', 403)
    const next = String(payload.newPassword || '')
    if (next.length < 6) return fail('新密码至少 6 位')
    await coll('users').updateOne({ _id: user.uid }, { $set: { passwordHash: bcrypt.hashSync(next, 8), _updateTime: new Date() } })
    return ok(null, '密码已修改')
  })

  reg('auth/bind_email', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    const email = String(payload.email || '').trim()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail('邮箱格式错误')
    // TODO: 真实环境需校验验证码（auth/send_code 下发的 code），此处仅校验格式
    await coll('users').updateOne({ _id: user.uid }, { $set: { email, _updateTime: new Date() } })
    return ok({ email }, '邮箱已绑定')
  })

  reg('profile/notifications', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    const rows = await coll('user_notifications').find({ userId: { $in: [user.uid, '_all'] } }).toArray()
    const list = rows
      .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0))
      .slice(0, 50)
      .map(n => ({ id: n.id, title: n.title, content: n.content, type: n.type || 'system', read: !!n.read, createdAt: n.createdAt }))
    return ok({ list, unread: list.filter(n => !n.read).length })
  })

  reg('profile/notification_read', async ({ payload, user, coll }) => {
    const g = guard(user); if (g) return g
    if (!payload.id) return ok(null, 'ok')
    // 只能标记「发给本人或全体」的通知，不能改他人通知
    const n = await coll('user_notifications').findOne({ id: payload.id })
    if (!n || (n.userId !== user.uid && n.userId !== '_all')) return ok(null, 'ok')
    // 写回条件也带上归属，避免仅凭 id 改到他人通知（前置已校验，这里再兜一层）
    await coll('user_notifications').updateOne({ id: payload.id, userId: n.userId }, { $set: { read: true } })
    return ok(null, 'ok')
  })

  reg('settings/smtp_task_query', async ({ user }) => {
    const g = guard(user); if (g) return g
    return ok({ status: 'not_configured', tasks: [], note: '自托管环境未接入 SMTP 任务队列' })
  })
}

module.exports = { regAll, PROFILE_FIELDS }
