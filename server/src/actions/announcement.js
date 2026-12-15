// 群公告 announcement/*（对齐小程序 pages/admin/announcement 与云端 announcement*）
//
// 集合：groupAnnouncements（公告） / announcementTemplates（模板）
// 状态：published（已发） / scheduled（待发，带 scheduleTime）
// 🚨 publish 只回「组装好的文本」，**不在这里真发**：发送由调用方（群发接口）完成。
//    这样「发布」与「发到哪个群」解耦，避免一次误点就推到全部群。
const { guard, ok, fail } = require('./_common')

const COL_ANN = 'groupAnnouncements'
const COL_TPL = 'announcementTemplates'
const STATUS_LABEL = { published: '已发布', scheduled: '待发布', draft: '草稿' }

function ownedBy(rec, appId) {
  if (!rec) return false
  if (!rec.botAppId) return true
  return String(rec.botAppId) === String(appId || '')
}
function deco(r) {
  return Object.assign({}, r, {
    id: r._id,
    statusLabel: STATUS_LABEL[r.status] || r.status || '',
    scheduleTimeStr: r.scheduleTime ? new Date(Number(r.scheduleTime)).toISOString() : '',
    images: Array.isArray(r.images) ? r.images : [],
    summary: String(r.content || '').replace(/\s+/g, ' ').slice(0, 60),
  })
}

function regAll(reg) {
  reg('announcement/create', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    const title = String(payload.title || '').trim().slice(0, 80)
    if (!groupId || !title) return fail('缺少 groupId 或 title', 400)
    const content = String(payload.content || '').slice(0, 5000)
    if (!content.trim()) return fail('公告正文不能为空', 400)
    const scheduleTime = payload.scheduleTime ? Number(payload.scheduleTime) : null
    const now = Date.now()
    const doc = {
      _id: 'ann_' + now.toString(36) + Math.random().toString(36).slice(2, 6),
      botAppId: String(user.botAppId || ''),
      groupId: groupId, title: title, content: content,
      images: Array.isArray(payload.images) ? payload.images.slice(0, 9) : [],
      scheduleTime: scheduleTime,
      status: scheduleTime ? 'scheduled' : 'published',
      publishedAt: scheduleTime ? null : new Date(now),
      publishCount: 0,
      createdAt: new Date(now),
    }
    await coll(COL_ANN).insertOne(doc)
    const back = await coll(COL_ANN).findOne({ _id: doc._id })
    if (!back) return fail('公告写入未生效', 500)
    return ok({ _id: doc._id, id: doc._id, announcement: deco(back) }, scheduleTime ? '已设为定时公告' : '已创建')
  })

  reg('announcement/list', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    if (!groupId) return fail('缺少 groupId', 400)
    const status = String(payload.status || 'all')
    let rows = (await coll(COL_ANN).find({ groupId: groupId }).toArray()).filter(function (r) { return ownedBy(r, user.botAppId) })
    if (status !== 'all') rows = rows.filter(function (r) { return r.status === status })
    rows.sort(function (a, b) { return new Date(b.createdAt || 0) - new Date(a.createdAt || 0) })
    return ok(rows.map(deco))
  })

  // 发布：更新状态并回传「可直接发送的文本」，真正做到发由上层决定
  reg('announcement/publish', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const id = String(payload.announcementId || payload.id || '')
    if (!id) return fail('缺少 announcementId', 400)
    const row = await coll(COL_ANN).findOne({ _id: id })
    if (!row) return fail('公告不存在', 404)
    if (!ownedBy(row, user.botAppId)) return fail('无权发布该公告', 403)
    await coll(COL_ANN).updateOne({ _id: id }, {
      $set: {
        status: 'published', publishedAt: new Date(),
        publishCount: (Number(row.publishCount) || 0) + 1, updateTime: new Date(),
      },
    })
    const text = '📢 ' + row.title + '\n\n' + row.content
    return ok({ message: text, text: text, title: row.title, publishCount: (Number(row.publishCount) || 0) + 1 }, '已标记为已发布（正文见下，请复制到群发或交给定时任务）')
  })

  reg('announcement/delete', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const id = String(payload.announcementId || payload.id || '')
    if (!id) return fail('缺少 announcementId', 400)
    const row = await coll(COL_ANN).findOne({ _id: id })
    if (!row) return fail('公告不存在或已删除', 404)
    if (!ownedBy(row, user.botAppId)) return fail('无权删除该公告', 403)
    const r = await coll(COL_ANN).deleteOne({ _id: id })
    if (!r || !r.deletedCount) return fail('删除未生效，请重试', 500)
    return ok({ deleted: 1 }, '已删除')
  })

  reg('announcement/saveTemplate', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    const title = String(payload.title || '').trim().slice(0, 80)
    if (!groupId || !title) return fail('缺少参数', 400)
    // 同名模板覆盖，避免点两次「存为模板」堆出一堆同名条目
    const exist = (await coll(COL_TPL).find({ groupId: groupId }).toArray()).filter(function (t) { return ownedBy(t, user.botAppId) && t.title === title })[0]
    if (exist) {
      await coll(COL_TPL).updateOne({ _id: exist._id }, {
        $set: { content: String(payload.content || '').slice(0, 5000), images: Array.isArray(payload.images) ? payload.images.slice(0, 9) : [], updateTime: new Date() },
      })
      return ok({ _id: exist._id, id: exist._id, overwritten: true }, '同名模板已覆盖')
    }
    const now = Date.now()
    const doc = {
      _id: 'atpl_' + now.toString(36) + Math.random().toString(36).slice(2, 6),
      botAppId: String(user.botAppId || ''),
      groupId: groupId, title: title,
      content: String(payload.content || '').slice(0, 5000),
      images: Array.isArray(payload.images) ? payload.images.slice(0, 9) : [],
      useCount: 0, createdAt: new Date(now),
    }
    await coll(COL_TPL).insertOne(doc)
    return ok({ _id: doc._id, id: doc._id }, '已保存为模板')
  })

  reg('announcement/templates', async ({ user, payload, coll }) => {
    const g = guard(user); if (g) return g
    const groupId = String(payload.groupId || '')
    if (!groupId) return fail('缺少 groupId', 400)
    const rows = (await coll(COL_TPL).find({ groupId: groupId }).toArray())
      .filter(function (r) { return ownedBy(r, user.botAppId) })
      .sort(function (a, b) { return new Date(b.createdAt || 0) - new Date(a.createdAt || 0) })
    return ok(rows.map(function (r) { return Object.assign({}, r, { id: r._id }) }))
  })

  // 到点扫描：把已到时间的定时公告标记为已发布，并返回可发送列表
  reg('announcement/checkScheduled', async ({ user, coll }) => {
    const g = guard(user); if (g) return g
    const now = Date.now()
    const rows = (await coll(COL_ANN).find({ status: 'scheduled' }).toArray())
      .filter(function (r) { return ownedBy(r, user.botAppId) })
      .filter(function (r) { return Number(r.scheduleTime) > 0 && Number(r.scheduleTime) <= now })
    const out = []
    for (const ann of rows) {
      await coll(COL_ANN).updateOne({ _id: ann._id }, {
        $set: { status: 'published', publishedAt: new Date(), publishCount: (Number(ann.publishCount) || 0) + 1 },
      })
      out.push({ id: ann._id, groupId: ann.groupId, title: ann.title, text: '📢 ' + ann.title + '\n\n' + ann.content })
    }
    return ok({ count: out.length, list: out }, out.length ? ('有 ' + out.length + ' 条定时公告到点') : '没有到点的定时公告')
  })
}

module.exports = { regAll, COL_ANN, COL_TPL }
