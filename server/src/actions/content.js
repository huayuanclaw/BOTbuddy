// 统一内容维护 content/*：我的花园 / 花园游戏 / 同城助手的可编辑内容。
//
// 数据集合：bot_content，键 {ownerUserId, botAppId, key}。
// 与云端无关：这是桌面自托管独有的能力（小程序停运后不再有云端内容维护入口）。
// 保存后 QQ 网关每条消息实时读库覆盖，因此无需重启、无需改源码。
const { guard, ok, fail } = require('./_common')
const store = require('../contentStore')

function ctxOf(user) {
  return { uid: String((user && user.uid) || ''), botAppId: String((user && user.botAppId) || '') }
}

function regAll(reg) {
  reg('content/list', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    const ctx = ctxOf(user)
    if (!ctx.botAppId) return fail('未绑定激活机器人，无法读取内容维护数据', 400)
    const data = await store.list(coll, ctx)
    return ok(data)
  })

  reg('content/save', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const ctx = ctxOf(user)
    if (!ctx.botAppId) return fail('未绑定激活机器人，无法保存内容', 400)
    const p = payload || {}
    const r = await store.save(coll, ctx, String(p.key || ''), p.value)
    if (r.error) return fail(r.error, 400)
    const pv = await store.previewFor(coll, ctx, p.key, p.value)
    return ok({
      item: r.item,
      persisted: r.persisted,
      preview: pv.error ? null : pv,
      previewError: pv.error || ''
    }, r.persisted ? '已保存并生效，QQ 回复将立即使用新内容' : '已保存到本机内存（数据库不可用，未持久化），当前会话内生效')
  })

  reg('content/reset', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const ctx = ctxOf(user)
    if (!ctx.botAppId) return fail('未绑定激活机器人，无法恢复默认', 400)
    const key = String((payload && payload.key) || '')
    const r = await store.reset(coll, ctx, key)
    if (r.error) return fail(r.error, 400)
    return ok({ item: r.item, persisted: r.persisted }, '已恢复内置默认内容')
  })

  reg('content/preview', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const ctx = ctxOf(user)
    if (!ctx.botAppId) return fail('未绑定激活机器人，无法预览', 400)
    const p = payload || {}
    const key = String(p.key || '')
    if (!store.BY_KEY[key]) return fail('未知内容项：' + key, 400)
    const hasValue = Object.prototype.hasOwnProperty.call(p, 'value')
    const r = hasValue
      ? await store.previewFor(coll, ctx, key, p.value)
      : await store.previewFor(coll, ctx, key)
    if (r.error) return fail(r.error, 400)
    return ok(r)
  })
}

module.exports = { regAll }
