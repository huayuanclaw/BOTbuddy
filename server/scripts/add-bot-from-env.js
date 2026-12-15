'use strict'
// 用「能换到 token 的那份密钥」把机器人绑定/切换为当前激活（走真实 mybot/add 接口，不手改库）。
// 用法：node scripts/add-bot-from-env.js <uid> <appId> [envFile] [nickname]
//   默认 envFile = 仓库根 .env（QQ_APP_SECRET）
// 为什么不用手改库：mybot/add 会「停用其余机器人 + 真校验 + 重建网关事件连接」，
// 手改只会漏掉其中一步，表现就是「界面显示已绑定但仍收不到消息」。
const path = require('path')
const fs = require('fs')
const crypto = require('crypto')
const { MongoClient } = require('mongodb')
const jwt = require('jsonwebtoken')

const ROOT = path.join(__dirname, '..')
const REPO_ROOT = path.join(ROOT, '..')
try { process.loadEnvFile(path.join(ROOT, '.env')) } catch (e) {}

const API = (process.env.API_BASE || 'http://127.0.0.1:3000').replace(/\/$/, '')
const uid = process.argv[2]
const appId = String(process.argv[3] || '').trim()
const envFile = process.argv[4] || path.join(REPO_ROOT, '.env')
const nickname = process.argv[5] || ''

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const fp = (s) => 'len=' + s.length + ' prefix=' + s.slice(0, 4) + ' sha=' + crypto.createHash('sha256').update(s).digest('hex').slice(0, 8)

function readSecret(file) {
  const m = fs.readFileSync(file, 'utf8').match(/^\s*QQ_APP_SECRET\s*=\s*(.+?)\s*$/m)
  if (!m) throw new Error('在 ' + file + ' 里找不到 QQ_APP_SECRET')
  return m[1].replace(/^["']|["']$/g, '').trim()
}

async function call(action, payload, token) {
  const r = await fetch(API + '/api', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({ action, token }, payload || {}))
  })
  return r.json().catch(() => ({}))
}

;(async function main() {
  if (!uid || !appId) { console.error('用法：node scripts/add-bot-from-env.js <uid> <appId> [envFile] [nickname]'); process.exit(2) }
  const secret = readSecret(envFile)
  console.log('候选密钥 ' + fp(secret) + '  来源 ' + envFile)

  const c = new MongoClient(process.env.MONGO_URI || 'mongodb://127.0.0.1:27017', { serverSelectionTimeoutMS: 4000 })
  await c.connect()
  const db = c.db(process.env.MONGO_DB || 'botbuddy')
  const user = await db.collection('users').findOne({ _id: uid })
  if (!user) { console.error('用户不存在：' + uid); await c.close(); process.exit(1) }
  const token = jwt.sign({ uid, username: user.username || uid }, process.env.JWT_SECRET || 'CHANGE_ME_IN_PROD', { expiresIn: '10m' })

  console.log('[1] mybot/add（会停用其余机器人 + 真校验 + 重建网关）…')
  const add = await call('mybot/add', { appId, appSecret: secret, nickname: nickname || appId }, token)
  console.log('    ok=' + add.ok + '  ' + (add.message || ''))

  console.log('[2] 机器人列表')
  const list = await call('mybot/list', {}, token)
  ;((list.data && list.data.bots) || []).forEach((b) => {
    console.log('    ' + (b.isActive ? '★' : ' ') + ' ' + b.nickname + ' · ' + b.appId + ' · ' + b.status + (b.lastError ? ' · ' + String(b.lastError).slice(0, 70) : ''))
  })

  console.log('[3] 观察网关状态（最多 24s）')
  let last = ''
  let ready = false
  for (let i = 0; i < 12; i++) {
    await sleep(2000)
    const st = await call('gateway/status', {}, token)
    const g = ((st.data && st.data.gateways) || []).find((x) => String(x.appId) === appId)
    if (!g) { console.log('    (' + (i + 1) + ') 尚无该机器人网关条目'); continue }
    const line = g.state + ' | err=' + (g.lastError || '-') + ' | session=' + (g.sessionId || '-') + ' | seq=' + g.seq + ' | attempts=' + g.attempts
    if (line !== last) { console.log('    (' + (i + 1) + ') ' + line); last = line }
    // qqGateway 的状态取值只有 idle/connecting/online/reconnecting/error/stopped，
    // 收到平台 READY 后置为 online（带 sessionId + seq）——不存在 'ready' 这个名字。
    if (g.state === 'online') { ready = true; break }
  }
  console.log(ready ? '[4] ✓ 网关已 online（session+seq 就绪，能收事件）' : '[4] ✗ 未在 24s 内连上，看上面的 lastError')

  await c.close()
})().catch((e) => { console.error('[fatal] ' + ((e && e.stack) || e)); process.exit(1) })
