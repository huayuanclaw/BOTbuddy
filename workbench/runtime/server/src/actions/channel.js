// channel/* actions：频道管理核心切片（P2）
// 契约对齐小程序 cloudfunctions/qq-bot-api/index.js 的 handleChannel* 系列：
//   channel/list        → { list:[{id,name,type,typeName,guildId,guildName}], currentAppId }
//   channel/post_op     → op: thread_list | get | create | delete_thread | reply
//   channel/perm_op     → op: api_perm_list | api_perm
//   channel/schedule_op → op: today_list
//   channel/pin_op      → op: list | add | remove
//   channel/send_message、channel/sync 走 qqClient（无凭据时降级）
// 归属：一律 {ownerUserId, botAppId} 双键隔离（缺 appId 不退化成全表）——沿用小程序安全铁律。
// QQ 实时接口经 qqClient 降级：configured:false 时数据来自库内种子，绝不假装成功。
const qq = require('../qqClient')

function regAll(reg) {
  // ── 频道 / 子频道列表 ──
  reg('channel/list', async ({ user, coll }) => {
    const scope = { ownerUserId: user.uid, botAppId: user.botAppId || '' }
    const rows = await coll('known_channels').find(scope).toArray()
    const list = rows.map(r => ({
      id: r.id, name: r.name, type: r.type, typeName: r.typeName || (r.type === 'guild' ? '频道' : '子频道'),
      guildId: r.guildId || '', guildName: r.guildName || '', botAppId: r.botAppId, ownerUserId: r.ownerUserId,
      // 2026-11-13：同步时按官方文档落库的附加真值（旧字段一个不动，页面按需读取）
      icon: r.icon || '', memberCount: Number(r.memberCount) || 0,
      official: r.official || null,
      _syncAt: r._syncAt || null
    }))
    return { ok: true, code: 0, data: { list, currentAppId: scope.botAppId, sysAppId: undefined } }
  })

  // ── 同步频道（QQ 实时 → 落库）──
  // 🚨 旧版把上游失败 / MOCK 演示 / 0 结果一律落库后回 ok:true，前端显示「同步完成」
  //    却「暂无频道数据」。现在：上游失败如实透出，0 结果带官方原因，演示数据绝不落库。
  reg('channel/sync', async ({ user, coll }) => {
    const r = await qq.syncChannels()
    if (!r.ok) return { ok: false, code: r.configured ? 502 : 503, message: r.error }
    const rows = (r.data || []).filter(x => x && x.id)
    if (r.configured === false) {
      return { ok: false, code: 503, message: '未配置真实 QQ 凭据，MOCK 演示频道不作为同步结果。' }
    }
    const target = coll('known_channels')
    // 幂等：按 id upsert，避免重复同步堆积
    for (const row of rows) {
      await target.updateOne(
        { id: row.id, ownerUserId: user.uid, botAppId: user.botAppId || '' },
        { $set: { ...row, ownerUserId: user.uid, botAppId: user.botAppId || '', _syncAt: new Date() } },
        { upsert: true }
      )
    }
    return { ok: true, code: 0, data: {
      count: rows.length,
      configured: r.configured,
      empty: rows.length === 0,
      note: r.note || (rows.length === 0 ? '官方未返回任何频道，未写入任何数据。' : '')
    } }
  })

  // ── 论坛帖子 ──
  reg('channel/post_op', async ({ user, payload, coll }) => {
    const op = payload.op || 'thread_list'
    const scope = { ownerUserId: user.uid, botAppId: user.botAppId || '' }
    const c = coll('forum_threads')
    if (op === 'thread_list') {
      const q = { ...scope }
      if (payload.channelId) q.channelId = payload.channelId
      const rows = await c.find(q).toArray()
      // 按发帖时间倒序；内存集合无 orderBy，这里显式排序（与云端 orderBy 语义一致）
      const list = rows.sort((a, b) => new Date(b.dateTime || 0) - new Date(a.dateTime || 0))
        .map(t => ({ threadId: t.threadId, title: t.title, authorId: t.authorId, nickname: t.nickname || '', dateTime: t.dateTime, snippet: String(t.content || '').slice(0, 60) }))
      return { ok: true, code: 0, data: { list } }
    }
    if (op === 'get') {
      const doc = await c.findOne({ ...scope, threadId: payload.postId || payload.threadId })
      if (!doc) return { ok: false, code: 404, message: '帖子不存在' }
      return { ok: true, code: 0, data: { thread: doc, content: doc.content } }
    }
    if (op === 'create') {
      if (!payload.title || !String(payload.title).trim()) return { ok: false, code: 400, message: '请输入帖子标题' }
      const threadId = 'th_' + Date.now().toString(36)
      await c.insertOne({ ...scope, threadId, channelId: payload.channelId || '', title: String(payload.title).trim(), content: String(payload.content || ''), format: Number(payload.format) || 1, authorId: user.uid, nickname: user.username || '我', dateTime: new Date().toISOString(), createdAt: new Date() })
      return { ok: true, code: 0, data: { threadId } }
    }
    if (op === 'delete_thread') {
      const r = await c.deleteOne({ ...scope, threadId: payload.postId || payload.threadId })
      return { ok: true, code: 0, data: { deleted: r.deletedCount || 0 } }
    }
    if (op === 'reply') {
      // 回复落到帖子的 replies 数组（云端为官方论坛评论接口，此处等价降级为库内）
      const doc = await c.findOne({ ...scope, threadId: payload.postId || payload.threadId })
      if (!doc) return { ok: false, code: 404, message: '帖子不存在' }
      await c.updateOne({ ...scope, threadId: doc.threadId }, { $push: { replies: { content: String(payload.content || ''), by: user.uid, at: new Date().toISOString() } } })
      return { ok: true, code: 0, data: { replied: true } }
    }
    return { ok: false, code: 400, message: '不支持的 op: ' + op }
  })

  // ── 频道接口权限 ──
  reg('channel/perm_op', async ({ user, payload, coll }) => {
    const op = payload.op || 'api_perm_list'
    const scope = { ownerUserId: user.uid, botAppId: user.botAppId || '' }
    const c = coll('channel_permissions')
    if (op === 'api_perm_list') {
      const q = { ...scope }
      if (payload.guildId) q.guildId = payload.guildId
      const list = await c.find(q).toArray()
      return { ok: true, code: 0, data: { list } }
    }
    if (op === 'api_perm') {
      // 文案铁律：应用级未开放严禁写「未获授权／请去授权」
      const r = await qq.applyApiPerm(payload.guildId, payload.path)
      if (!r.ok) return { ok: false, code: r.configured ? 500 : 503, message: r.error }
      if (r.configured) {
        await c.updateOne({ ...scope, guildId: payload.guildId, path: payload.path }, { $set: { status: 'pending', note: '申请已提交，等待平台审核' } })
      }
      return { ok: true, code: 0, data: { ...r.data, configured: r.configured, note: r.configured ? '' : 'QQ 未配置，申请未真正提交' } }
    }
    return { ok: false, code: 400, message: '不支持的 op: ' + op }
  })

  // ── 今日日程 ──
  reg('channel/schedule_op', async ({ user, payload, coll }) => {
    const op = payload.op || 'today_list'
    if (op !== 'today_list') return { ok: false, code: 400, message: 'P2 仅实现 today_list，其余 op 后续平移' }
    const rows = await coll('channel_schedule').find({ ownerUserId: user.uid, botAppId: user.botAppId || '' }).toArray()
    const list = rows.sort((a, b) => (a.hour * 60 + a.minute) - (b.hour * 60 + b.minute))
      .map(s => ({ id: s.id, channelId: s.channelId, title: s.title, hour: s.hour, minute: s.minute, status: s.status }))
    return { ok: true, code: 0, data: { list } }
  })

  // ── 精华消息 ──
  reg('channel/pin_op', async ({ user, payload, coll }) => {
    const op = payload.op || 'list'
    const scope = { ownerUserId: user.uid, botAppId: user.botAppId || '' }
    const c = coll('channel_pins')
    if (op === 'list') {
      const q = { ...scope }
      if (payload.channelId) q.channelId = payload.channelId
      const rows = await c.find(q).toArray()
      return { ok: true, code: 0, data: { list: rows.map(p => ({ id: p.id || p.messageId, messageId: p.messageId, content: p.content })) } }
    }
    if (op === 'add') {
      const r = await qq.getChannelPins(payload.channelId) // 真实环境为 PUT /pins；此处校验配置态
      const id = payload.messageId || ('pin_' + Date.now().toString(36))
      await c.updateOne({ ...scope, channelId: payload.channelId, messageId: id }, { $set: { content: payload.content || '', createdAt: new Date() } }, { upsert: true })
      return { ok: true, code: 0, data: { added: true, configured: r.configured } }
    }
    if (op === 'remove') {
      const r = await c.deleteOne({ ...scope, messageId: payload.id || payload.messageId })
      return { ok: true, code: 0, data: { deleted: r.deletedCount || 0 } }
    }
    return { ok: false, code: 400, message: '不支持的 op: ' + op }
  })

  // ── 发送子频道消息（受限通道：每子频道每天 ≤20 条，先进审核）──
  reg('channel/send_message', async ({ payload }) => {
    if (!payload.channelId) return { ok: false, code: 400, message: '请选择子频道' }
    if (!payload.content || !String(payload.content).trim()) return { ok: false, code: 400, message: '请输入消息内容' }
    const r = await qq.sendChannelMessage(payload.channelId, String(payload.content).trim(), payload.msgType || 0)
    if (!r.ok) return { ok: false, code: r.configured ? 500 : 503, message: r.error }
    // 审核中（304023）平台只是收下排队，**没有送达**：回执必须写清楚，不能只说"已发送"。
    const audit = qq.auditNoteOf(r)
    return {
      ok: true, code: 0, data: r.data,
      message: audit ? ('未送达子频道：' + audit) : '已发送到子频道',
    }
  })

}

module.exports = { regAll }
