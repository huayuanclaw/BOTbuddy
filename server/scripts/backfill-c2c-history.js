'use strict'
// 把网关已经收到的 c2c_messages 回填进单聊页的数据源 c2c_history（幂等：按 srcMsgId 去重）。
//
// 为什么需要：网关早期只写 c2c_messages（原始事件流），而「单聊」页读 c2c_history
// ⇒ 机器人明明在 QQ 里回复了，页面「最近用户/收件箱/发送历史」全是空的。
// 实时镜像已经补上（qqGateway.mirrorC2cHistory），这个脚本负责把历史那几条也搬过去。
//
// 用法：node scripts/backfill-c2c-history.js [appId]
const path = require('path')
const { MongoClient } = require('mongodb')

const ROOT = path.join(__dirname, '..')
try { process.loadEnvFile(path.join(ROOT, '.env')) } catch (e) {}

const onlyAppId = process.argv[2] ? String(process.argv[2]) : ''

;(async function main() {
  const c = new MongoClient(process.env.MONGO_URI || 'mongodb://127.0.0.1:27017', { serverSelectionTimeoutMS: 4000 })
  await c.connect()
  const db = c.db(process.env.MONGO_DB || 'botbuddy')

  const q = { direction: { $in: ['in', 'out'] } }
  if (onlyAppId) q.appId = onlyAppId
  const rows = await db.collection('c2c_messages').find(q).sort({ createdAt: 1 }).toArray()
  console.log('c2c_messages 待处理 ' + rows.length + ' 条')

  let added = 0
  let skipped = 0
  for (const r of rows) {
    const appId = String(r.appId || r.botAppId || '')
    const bot = await db.collection('user_bots').findOne({ appId })
    if (!bot) { console.log('  ! 无归属，跳过 appId=' + appId); skipped++; continue }
    const ownerUserId = String(bot.ownerUserId)
    const botAppId = String(bot.botAppId || bot.appId || appId)
    const srcMsgId = r.direction === 'in' ? String(r.msgId || '') : 'out:' + String(r.replyTo || '')
    if (!srcMsgId) { skipped++; continue }

    const dup = await db.collection('c2c_history').findOne({ ownerUserId, botAppId, srcMsgId })
    if (dup) { skipped++; continue }

    const when = r.createdAt ? new Date(r.createdAt) : new Date()
    const id = 'h_' + when.getTime().toString(36) + Math.random().toString(36).slice(2, 5)
    const doc = {
      _id: id, id, ownerUserId, botAppId,
      direction: r.direction, msgType: 'text',
      content: String(r.content || ''), nickname: '', srcMsgId,
      _createTime: when
    }
    if (r.direction === 'in') {
      doc.fromOpenid = String(r.openid || '')
      doc.receiveTime = when.toISOString()
      doc.status = 'received'
    } else {
      doc.targetOpenid = String(r.openid || '')
      doc.sendTime = when.toISOString()
      doc.status = r.ok === false ? 'failed' : 'sent'
      doc.messageId = String(r.msgId || '')
      doc.recallableUntil = new Date(when.getTime() + 120000)
    }
    await db.collection('c2c_history').insertOne(doc)
    added++
  }

  console.log('回填完成：新增 ' + added + ' 条，跳过 ' + skipped + ' 条')
  const total = await db.collection('c2c_history').countDocuments()
  console.log('c2c_history 现有 ' + total + ' 条')
  await c.close()
})().catch((e) => { console.error('[fatal] ' + ((e && e.stack) || e)); process.exit(1) })
