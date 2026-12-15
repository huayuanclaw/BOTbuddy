'use strict'
// 运维排查：机器人绑定与凭据现状（只读，不改库）
// 用法：node scripts/inspect-bots.js
const path = require('path')
const fs = require('fs')
const { MongoClient } = require('mongodb')

const ROOT = path.join(__dirname, '..')
try { process.loadEnvFile(path.join(ROOT, '.env')) } catch (e) {}
const URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017'
const DB = process.env.MONGO_DB || 'botbuddy'

function mask(s) {
  if (!s) return '(空)'
  const str = String(s)
  return 'len=' + str.length + ' prefix=' + str.slice(0, 6) + '…'
}

;(async function main() {
  const c = new MongoClient(URI, { serverSelectionTimeoutMS: 4000 })
  await c.connect()
  const db = c.db(DB)
  console.log('[db] ' + URI + ' / ' + DB)

  const users = await db.collection('users').find({}).project({ uid: 1, username: 1, platformAdmin: 1, activeBotAppId: 1, phone: 1 }).toArray()
  console.log('\n== users (' + users.length + ') ==')
  users.forEach(u => console.log('  uid=' + u.uid + ' username=' + (u.username || '-') + ' admin=' + !!u.platformAdmin + ' activeBotAppId=' + (u.activeBotAppId || '(空)') + ' phone=' + (u.phone || '-')))

  const bots = await db.collection('user_bots').find({}).toArray()
  console.log('\n== user_bots (' + bots.length + ') ==')
  bots.forEach(b => {
    console.log('  _id=' + b._id)
    console.log('    ownerUserId=' + (b.ownerUserId || '(空)') + ' appId=' + (b.appId || '(空)') + ' botAppId=' + (b.botAppId || '(空)'))
    console.log('    nickname=' + (b.nickname || '-') + ' env=' + (b.environment || '-') + ' status=' + (b.status || '-') + ' isActive=' + !!b.isActive)
    console.log('    appSecret=' + mask(b.appSecret) + ' lastError=' + (b.lastError || '-') + ' lastVerifiedAt=' + (b.lastVerifiedAt || '-'))
  })

  const cols = await db.listCollections().toArray()
  console.log('\n== collections (' + cols.length + ') ==')
  console.log('  ' + cols.map(x => x.name).join(', '))
  await c.close()
})().catch(e => { console.error('[fatal] ' + e.message); process.exit(1) })
