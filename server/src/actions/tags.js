// 成员标签管理 tags/*（对齐小程序 pages/admin/tags 与云端 group_services.tag*）
//
// 集合（沿用云端，不新建）：
//   groupTags（标签定义） / userTags（成员-标签关系） / groupMembers（成员昵称）
// 计数策略：userTags 是唯一真源，groupTags.userCount 只是缓存；
// 每次读取都在用户侧用 count 重算（云端 _tagDecorate 同口径），避免缓存漂移成「显示 0 人」。
const { guard, ok, fail } = require('./_common')

const COL_TAGS = 'groupTags'
const COL_USER_TAGS = 'userTags'
const COL_MEMBERS = 'groupMembers'
const COL_MSG = 'messageLogs'
const COL_POINTS = 'userPoints'

const CATEGORIES = {
  role: { name: '角色', icon: '👑', color: '#6c5ce7' },
  interest: { name: '兴趣', icon: '🎯', color: '#00b894' },
  activity: { name: '活跃度', icon: '📊', color: '#fdcb6e' },
  custom: { name: '自定义', icon: '🏷️', color: '#e17055' },
}
const PRESET_TAGS = [
  { name: '群主', category: 'role', color: '#6c5ce7', icon: '👑' },
  { name: '管理员', category: 'role', color: '#0984e3', icon: '🛡️' },
  { name: '活跃分子', category: 'activity', color: '#00b894', icon: '🔥' },
  { name: '潜水员', category: 'activity', color: '#b2bec3', icon: '🤿' },
  { name: '新人', category: 'role', color: '#fdcb6e', icon: '🌱' },
  { name: '老成员', category: 'role', color: '#e17055', icon: '🏅' },
  { name: '游戏达人', category: 'interest', color: '#a29bfe', icon: '🎮' },
  { name: '音乐爱好者', category: 'interest', color: '#fd79a8', icon: '🎵' },
  { name: '技术控', category: 'interest', color: '#74b9ff', icon: '💻' },
  { name: '话痨', category: 'activity', color: '#ff6b6b', icon: '💬' },
]

function catInfo(c) { return CATEGORIES[c] || CATEGORIES.custom }
function ownedBy(rec, appId) {
  if (!rec) return false
  if (!rec.botAppId) return true
  return String(rec.botAppId) === String(appId || '')
}
// 活跃度：发言数（≤50）+ 最近发言时效（≤30）
function activityScore(msgCount, lastMsgAt) {
  let s = Math.min(50, Number(msgCount) || 0)
  if (lastMsgAt) {
    const ts = (lastMsgAt instanceof Date) ? lastMsgAt.getTime() : Number(lastMsgAt)
    if (ts) {
      const days = (Date.now() - ts) / 86400000
      if (days < 1) s += 30
      else if (days < 3) s += 20
      else if (days < 7) s += 10
    }
  }
  return Math.min(100, Math.max(0, Math.round(s)))
}
function levelOf(score) {
  if (score >= 80) return { level: 'S', label: '核心成员', icon: '👑' }
  if (score >= 60) return { level: 'A', label: '活跃成员', icon: '⭐' }
  if (score >= 40) return { level: 'B', label: '普通成员', icon: '👤' }
  if (score >= 20) return { level: 'C', label: '边缘成员', icon: '🌱' }
  return { level: 'D', label: '潜水成员', icon: '🤿' }
}

async function countUsers(coll, groupId, tagName) {
  const rows = await coll(COL_USER_TAGS).find({ groupId: groupId, tag: tagName }).toArray()
  return rows.length
}

async function decorate(coll, groupId, tag) {
  const out = Object.assign({}, tag, { id: tag._id, categoryInfo: catInfo(tag.category) })
  out.userCount = await countUsers(coll, groupId, tag.name)
  return out
}

// 给成员打标签（单条幂等）：内部函数，批量接口直接复用，避免两条路径算法不一致
async function addUserTag(coll, opts) {
  const groupId = String(opts.groupId || '')
  const userId = String(opts.userId || '')
  const tagName = String(opts.tagName || '')
  const rows = await coll(COL_USER_TAGS).find({ groupId: groupId, userId: userId, tag: tagName }).toArray()
  if (rows.length) return { ok: false, reason: '用户已有该标签', dup: true }
  const doc = {
    _id: 'ut_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    botAppId: String(opts.botAppId || ''),
    groupId: groupId, userId: userId, tag: tagName,
    nickname: String(opts.nickname || userId).slice(0, 40),
    source: String(opts.source || 'manual'),
    createdAt: new Date(),
  }
  await coll(COL_USER_TAGS).insertOne(doc)
  // 计数缓存增量更新（读路径仍会重算，这里只是让「其它读法」不至于全是 0）
  const tag = (await coll(COL_TAGS).find({ groupId: groupId, name: tagName }).toArray())[0]
  if (tag) await coll(COL_TAGS).updateOne({ _id: tag._id }, { $set: { userCount: (Number(tag.userCount) || 0) + 1 } })
  return { ok: true, id: doc._id }
}

function regAll(reg) {
  // ── 元信息（分类 / 预设），供前端渲染 ──
  reg('tags/meta', async ({ user }) => {
    const g = guard(user); if (g) return g
    return ok({
      categories: Object.keys(CATEGORIES).map(function (k) { return Object.assign({ key: k }, CATEGORIES[k]) }),
      presets: PRESET_TAGS,
    })
  })

  // ── 列表 ──
  reg('tags/list', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    if (!groupId) return fail('缺少 groupId', 400)
    const rows = (await coll(COL_TAGS).find({ groupId: groupId }).toArray())
      .filter(function (r) { return ownedBy(r, user.botAppId) })
      .sort(function (a, b) { return new Date(a.createdAt || 0) - new Date(b.createdAt || 0) })
    const list = []
    for (const t of rows) list.push(await decorate(coll, groupId, t))
    return ok(list)
  })

  // ── 新建 ──
  reg('tags/create', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    const name = String(payload.name || '').trim().slice(0, 20)
    if (!groupId || !name) return fail('缺少 groupId 或 name', 400)
    const dup = await coll(COL_TAGS).find({ groupId: groupId, name: name }).toArray()
    if (dup.length) return fail('标签已存在', 400)
    const cat = String(payload.category || 'custom')
    const info = catInfo(cat)
    const doc = {
      _id: 'tag_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      botAppId: String(user.botAppId || ''),
      groupId: groupId, name: name,
      category: CATEGORIES[cat] ? cat : 'custom',
      icon: String(payload.icon || info.icon).slice(0, 4),
      color: String(payload.color || info.color).slice(0, 12),
      description: String(payload.description || '').slice(0, 200),
      visibility: String(payload.visibility || 'all'),
      isPreset: false, userCount: 0,
      createdAt: new Date(),
    }
    await coll(COL_TAGS).insertOne(doc)
    const back = await coll(COL_TAGS).findOne({ _id: doc._id })
    if (!back) return fail('标签写入未生效', 500)
    return ok({ _id: doc._id, id: doc._id, tag: await decorate(coll, groupId, back) }, '已创建')
  })

  // ── 一键初始化预设 ──
  reg('tags/initPreset', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    if (!groupId) return fail('缺少 groupId', 400)
    const exist = (await coll(COL_TAGS).find({ groupId: groupId }).toArray()).map(function (t) { return t.name })
    const added = []
    for (const p of PRESET_TAGS) {
      if (exist.indexOf(p.name) >= 0) continue
      await coll(COL_TAGS).insertOne({
        _id: 'tag_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6) + '_' + added.length,
        botAppId: String(user.botAppId || ''),
        groupId: groupId, name: p.name, category: p.category,
        icon: p.icon, color: p.color, description: '',
        visibility: 'all', isPreset: true, userCount: 0, createdAt: new Date(),
      })
      added.push(p.name)
    }
    return ok({ added: added, count: added.length }, '已初始化 ' + added.length + ' 个预设标签')
  })

  // ── 更新 ──
  reg('tags/update', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const tagId = String(payload.tagId || payload.id || '')
    if (!tagId) return fail('缺少 tagId', 400)
    const row = await coll(COL_TAGS).findOne({ _id: tagId })
    if (!row) return fail('标签不存在', 404)
    if (!ownedBy(row, user.botAppId)) return fail('无权修改该标签', 403)
    const up = payload.updates || {}
    const patch = {}
    for (const k of ['name', 'category', 'color', 'icon', 'description', 'visibility']) {
      if (up[k] !== undefined && up[k] !== null) patch[k] = up[k]
    }
    // 改名要同步关系表：否则 userTags 里还挂着旧名 ⇒ 标签「人间蒸发」但计数还在
    if (patch.name && patch.name !== row.name) {
      const rels = await coll(COL_USER_TAGS).find({ groupId: row.groupId, tag: row.name }).toArray()
      for (const r of rels) await coll(COL_USER_TAGS).updateOne({ _id: r._id }, { $set: { tag: patch.name } })
    }
    patch.updateTime = new Date()
    await coll(COL_TAGS).updateOne({ _id: tagId }, { $set: patch })
    const back = await coll(COL_TAGS).findOne({ _id: tagId })
    return ok({ tag: await decorate(coll, back.groupId, back) }, '已更新')
  })

  // ── 删除（连带清关系）──
  reg('tags/delete', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    const tagId = String(payload.tagId || payload.id || '')
    if (!groupId || !tagId) return fail('缺少参数', 400)
    const row = await coll(COL_TAGS).findOne({ _id: tagId })
    if (!row) return fail('标签不存在', 404)
    if (!ownedBy(row, user.botAppId)) return fail('无权删除该标签', 403)
    const rels = await coll(COL_USER_TAGS).find({ groupId: groupId, tag: row.name }).toArray()
    for (const r of rels) await coll(COL_USER_TAGS).deleteOne({ _id: r._id })
    await coll(COL_TAGS).deleteOne({ _id: tagId })
    return ok({ deleted: 1, removedRelations: rels.length }, '已删除（同时移除 ' + rels.length + ' 条成员标签）')
  })

  // ── 给成员打标签 ──
  reg('tags/addUserTag', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    const userId = String(payload.userId || '')
    const tagName = String(payload.tagName || '')
    if (!groupId || !userId || !tagName) return fail('缺少参数', 400)
    const r = await addUserTag(coll, { ...payload, groupId: groupId, userId: userId, tagName: tagName, botAppId: user.botAppId })
    if (!r.ok) return fail(r.reason, r.dup ? 400 : 500)
    return ok({ id: r.id }, '打标签成功')
  })

  // ── 批量打标签 ──
  reg('tags/batchAdd', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    const tagName = String(payload.tagName || '')
    const ids = Array.isArray(payload.userIds) ? payload.userIds.map(String).filter(Boolean) : []
    if (!groupId || !tagName) return fail('缺少参数', 400)
    if (!ids.length) return fail('请先选择要打标签的成员', 400)
    if (ids.length > 200) return fail('单次最多 200 人', 400)
    const nickMap = (payload.nicknameMap && typeof payload.nicknameMap === 'object') ? payload.nicknameMap : {}
    const results = []
    for (const uid of ids) {
      const r = await addUserTag(coll, {
        botAppId: user.botAppId, groupId: groupId, userId: uid,
        tagName: tagName, nickname: nickMap[uid] || uid, source: String(payload.source || 'manual'),
      })
      results.push({ userId: uid, success: !!r.ok, reason: r.reason || '' })
    }
    const n = results.filter(function (x) { return x.success }).length
    return ok({ results: results, count: n, skipped: results.length - n }, '成功为 ' + n + ' 人添加标签' + (results.length - n ? ('，跳过 ' + (results.length - n) + ' 人（多数是已有该标签）') : ''))
  })

  // ── 移除成员标签 ──
  reg('tags/removeUserTag', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    const userId = String(payload.userId || '')
    const tagName = String(payload.tagName || '')
    if (!groupId || !userId || !tagName) return fail('缺少参数', 400)
    const rows = await coll(COL_USER_TAGS).find({ groupId: groupId, userId: userId, tag: tagName }).toArray()
    if (!rows.length) return fail('该成员没有这个标签', 404)
    for (const r of rows) await coll(COL_USER_TAGS).deleteOne({ _id: r._id })
    const tag = (await coll(COL_TAGS).find({ groupId: groupId, name: tagName }).toArray())[0]
    if (tag) await coll(COL_TAGS).updateOne({ _id: tag._id }, { $set: { userCount: Math.max(0, (Number(tag.userCount) || 0) - rows.length) } })
    return ok({ removed: rows.length }, '移除标签成功')
  })

  // ── 某成员的标签（含未打标的完整画像入口在 tags/profile）──
  reg('tags/getUserTags', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    const userId = String(payload.userId || '')
    if (!groupId || !userId) return fail('缺少参数', 400)
    const rows = await coll(COL_USER_TAGS).find({ groupId: groupId, userId: userId }).toArray()
    return ok(rows.map(function (r) {
      return { id: r._id, tag: r.tag, source: r.source || 'manual', createdAt: r.createdAt || null }
    }))
  })

  // ── 按标签查成员 ──
  reg('tags/getUsersByTag', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    const tagName = String(payload.tagName || '')
    if (!groupId || !tagName) return fail('缺少参数', 400)
    const limit = Math.max(1, Math.min(500, Number(payload.limit) || 50))
    const rows = (await coll(COL_USER_TAGS).find({ groupId: groupId, tag: tagName }).toArray()).slice(0, limit)
    const out = []
    for (const u of rows) {
      let nickname = u.nickname || ''
      if (!nickname) {
        const m = (await coll(COL_MEMBERS).find({ groupId: groupId, userId: u.userId }).toArray())[0]
        nickname = (m && m.nickname) || ''
      }
      out.push({ userId: u.userId, nickname: nickname || u.userId, tag: u.tag, source: u.source || 'manual' })
    }
    return ok(out)
  })

  // ── 高级搜索：关键词 + 多标签（AND）──
  reg('tags/search', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    if (!groupId) return fail('缺少 groupId', 400)
    const limit = Math.max(1, Math.min(500, Number(payload.limit) || 200))
    const kw = String(payload.keyword || '').trim().toLowerCase()
    const filter = Array.isArray(payload.tagFilter) ? payload.tagFilter.map(String).filter(Boolean) : []
    const members = (await coll(COL_MEMBERS).find({ groupId: groupId }).toArray()).slice(0, limit)
    const rels = await coll(COL_USER_TAGS).find({ groupId: groupId }).toArray()
    const byUser = {}
    for (const r of rels) { (byUser[r.userId] = byUser[r.userId] || []).push(r.tag) }
    const out = []
    for (const m of members) {
      const nick = String(m.nickname || '')
      if (kw && nick.toLowerCase().indexOf(kw) < 0) continue
      const tags = byUser[m.userId] || []
      if (filter.length && !filter.every(function (f) { return tags.indexOf(f) >= 0 })) continue
      out.push({ userId: m.userId, nickname: nick || m.userId, avatar: m.avatar || '', tags: tags })
    }
    return ok(out)
  })

  // ── 成员画像 ──
  reg('tags/profile', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    const userId = String(payload.userId || '')
    if (!groupId || !userId) return fail('缺少参数', 400)
    const member = (await coll(COL_MEMBERS).find({ groupId: groupId, userId: userId }).toArray())[0] || {}
    const tagRows = await coll(COL_USER_TAGS).find({ groupId: groupId, userId: userId }).toArray()
    const msgs = await coll(COL_MSG).find({ groupId: groupId, userId: userId }).toArray()
    let lastMsgAt = null
    for (const m of msgs) {
      const t = new Date(m.createdAt || 0).getTime()
      if (t && (!lastMsgAt || t > lastMsgAt)) lastMsgAt = t
    }
    const pts = (await coll(COL_POINTS).find({ groupId: groupId, userId: userId }).toArray())[0] || {}
    const score = activityScore(msgs.length, lastMsgAt)
    return ok({
      userId: userId,
      nickname: member.nickname || userId,
      avatar: member.avatar || '',
      joinTime: member.joinTime || null,
      tags: tagRows.map(function (r) { return { tag: r.tag, source: r.source || 'manual' } }),
      totalMessages: msgs.length,
      lastMessageAt: lastMsgAt,
      points: Number(pts.points) || 0,
      activityScore: score,
      level: levelOf(score),
    })
  })

  // ── 智能打标（近 7 天发言量自动归类）──
  // 云端用 aggregate group by，自托管侧改 JS 归并：集合小、且不依赖 Mongo 聚合管道
  // （内存库没有 aggregate，写成聚合会让「演示模式」下这个功能直接不可用）。
  reg('tags/autoAssign', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    if (!groupId) return fail('缺少 groupId', 400)
    const weekAgo = Date.now() - 7 * 86400000
    const msgs = (await coll(COL_MSG).find({ groupId: groupId }).toArray())
      .filter(function (m) { return new Date(m.createdAt || 0).getTime() >= weekAgo })
      .slice(0, 20000)
    const cnt = {}
    for (const m of msgs) { const u = String(m.userId || ''); if (u) cnt[u] = (cnt[u] || 0) + 1 }
    const details = []
    for (const uid of Object.keys(cnt)) {
      const n = cnt[uid]
      const tagName = n >= 100 ? '活跃分子' : (n >= 30 ? '话痨' : (n < 5 ? '潜水员' : null))
      if (!tagName) continue
      const exist = await coll(COL_USER_TAGS).find({ groupId: groupId, userId: uid, tag: tagName }).toArray()
      if (exist.length) continue
      const m = (await coll(COL_MEMBERS).find({ groupId: groupId, userId: uid }).toArray())[0]
      const nickname = (m && m.nickname) || uid
      await addUserTag(coll, { botAppId: user.botAppId, groupId: groupId, userId: uid, tagName: tagName, nickname: nickname, source: 'auto' })
      details.push({ userId: uid, nickname: nickname, tagName: tagName, messages: n })
    }
    return ok({ assigned: details.length, details: details, scannedMessages: msgs.length },
      '自动打标完成，共 ' + details.length + ' 人')
  })

  // ── 统计 ──
  reg('tags/stats', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    if (!groupId) return fail('缺少 groupId', 400)
    const tags = (await coll(COL_TAGS).find({ groupId: groupId }).toArray()).filter(function (r) { return ownedBy(r, user.botAppId) })
    const rels = await coll(COL_USER_TAGS).find({ groupId: groupId }).toArray()
    const perTag = {}
    for (const r of rels) perTag[r.tag] = (perTag[r.tag] || 0) + 1
    const list = tags.map(function (t) {
      return { name: t.name, icon: t.icon, color: t.color, category: t.category, count: perTag[t.name] || 0 }
    }).sort(function (a, b) { return b.count - a.count })
    const categoryStats = {}
    for (const t of tags) {
      const c = catInfo(t.category)
      categoryStats[c.name] = (categoryStats[c.name] || 0) + (perTag[t.name] || 0)
    }
    const uniq = {}
    for (const r of rels) uniq[r.userId] = 1
    const members = await coll(COL_MEMBERS).find({ groupId: groupId }).toArray()
    return ok({
      tags: list,
      categoryStats: categoryStats,
      totalMembers: members.length,
      taggedMembers: Object.keys(uniq).length,
      relations: rels.length,
    })
  })

  // ── 导出名单 ──
  reg('tags/export', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    const tagName = String(payload.tagName || '')
    if (!groupId || !tagName) return fail('缺少参数', 400)
    const rows = (await coll(COL_USER_TAGS).find({ groupId: groupId, tag: tagName }).toArray()).slice(0, 500)
    const lines = rows.map(function (u) { return (u.nickname || u.userId) + ' (' + u.userId + ')' })
    return ok({ count: rows.length, text: lines.join('\n'), tagName: tagName })
  })
}

module.exports = { regAll, CATEGORIES, PRESET_TAGS, COL_TAGS, COL_USER_TAGS, activityScore, levelOf }
