#!/usr/bin/env node
/* eslint-disable */
/**
 * 一次性数据修复：把 known_groups 中 alive=false 但 lastActive!==false 的历史脏数据
 * 统一为 lastActive=false（旧 groupRegistry.learnGroup 把 lastActive 写死 true 留下）。
 *
 * 默认 dry-run，只打印不写库。确认无误后加 --apply 才真正写。
 * 严格限定：只动 alive===false 且 lastActive!==false 的记录；不删数据、不碰其它字段；
 * 归属只按命令行 --bot-app-id 精筛（不传则不写，fail-closed）。
 *
 * 用法：
 *   node scripts/fix-stale-group-lastactive.js                     # dry-run（默认）
 *   node scripts/fix-stale-group-lastactive.js --bot-app-id 1903406947 --apply
 */
const path = require('path')
const { MongoClient } = require(path.join(__dirname, '..', 'server', 'node_modules', 'mongodb'))

const argv = process.argv.slice(2)
const apply = argv.includes('--apply')
const ai = argv.indexOf('--bot-app-id')
const botAppId = ai >= 0 ? argv[ai + 1] : ''
const MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017'
const DB = process.env.MONGO_DB || 'botbuddy'

;(async () => {
  const c = new MongoClient(MONGO_URI, { serverSelectionTimeoutMS: 4000 })
  await c.connect()
  const db = c.db(DB)
  const where = { alive: false, lastActive: { $ne: false } }
  if (botAppId) where.botAppId = botAppId
  const rows = await db.collection('known_groups').find(where).toArray()
  console.log('匹配记录:', rows.length, '| botAppId=' + (botAppId || '(未指定)') + ' | 模式=' + (apply ? 'APPLY' : 'DRY-RUN'))
  rows.forEach(r => console.log('  ', String(r.groupOpenid || r.groupId || '').slice(0, 16),
    (r.name || '').slice(0, 20), 'alive=' + r.alive, 'lastActive=' + r.lastActive, 'botAppId=' + r.botAppId))

  if (!apply) {
    console.log('\n[DRY-RUN] 未写库。确认后加 --apply 并指定 --bot-app-id。')
    await c.close()
    return
  }
  if (!botAppId) {
    console.error('\n[拒绝] --apply 必须同时指定 --bot-app-id（fail-closed，防止全库误改）。')
    await c.close()
    process.exit(1)
  }
  const r = await db.collection('known_groups').updateMany(where, {
    $set: { lastActive: false, lastActiveFixedAt: new Date(), lastActiveFixReason: 'backfill-after-learnGroup-fix' }
  })
  console.log('\n[APPLY] 已修正 ' + r.modifiedCount + ' 条。')
  await c.close()
})().catch(e => { console.error('FAILED', e.message); process.exit(1) })
