'use strict'
// 用「能换到 token 的那份密钥」修正 user_bots 里的错误 AppSecret，并重建 WebSocket 网关连接。
// 用法：node scripts/fix-gateway-cred.js <uid> <appId> [envFile]
//   默认 envFile = 仓库根 .env（里面的 QQ_APP_SECRET 为历史可用值）
// 铁律：
//   1. 先真换 token，换不到就中止，绝不把无效密钥写进库；
//   2. 全程不打印明文密钥（只给长度 + 前 4 位 + sha256 前 8 位）；
//   3. 只改指定 uid + appId 那一条，按 appId 归属，不动别人的机器人。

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

function fp(s) {
  return 'len=' + s.length + ' prefix=' + s.slice(0, 4) + ' sha=' + crypto.createHash('sha256').update(s).digest('hex').slice(0, 8)
}

function readSecret(file) {
  const txt = fs.readFileSync(file, 'utf8')
  const m = txt.match(/^\s*QQ_APP_SECRET\s*=\s*(.+?)\s*$/m)
  if (!m) throw new Error('在 ' + file + ' 里找不到 QQ_APP_SECRET')
  return m[1].replace(/^["']|["']$/g, '')
}

async function call(action, payload, token) {
  const r = await fetch(API + '/api', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({ action, token }, payload || {}))
  })
  return r.json().catch(() => ({}))
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

;(async function main() {
  if (!uid || !appId) {
    console.error('用法：node scripts/fix-gateway-cred.js <uid> <appId> [envFile]')
    process.exit(2)
  }

  const secret = readSecret(envFile)
  console.log('[1] 候选密钥 ' + fp(secret) + '  来源 ' + envFile)

  console.log('[2] 真换 token …')
  const r = await fetch('https://api.bot.qq.com/app/getAppAccessToken', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ appId, clientSecret: secret })
  })
  const body = await r.json().catch(() => ({}))
  if (!body.access_token) {
    console.error('    ✗ 换 token 失败：HTTP ' + r.status + ' code=' + body.code + ' ' + (body.message || ''))
    console.error('    中止：不写入无效密钥')
    process.exit(1)
  }
  console.log('    ✓ 换到 access_token（' + body.access_token.length + ' 字符，expires_in=' + body.expires_in + 's）')

  const c = new MongoClient(process.env.MONGO_URI || 'mongodb://127.0.0.1:27017', { serverSelectionTimeoutMS: 4000 })
  await c.connect()
  const db = c.db(process.env.MONGO_DB || 'botbuddy')

  const before = await db.collection('user_bots').findOne({ ownerUserId: uid, appId })
  if (!before) {
    console.error('[3] ✗ 库里没有 ' + uid + ' / ' + appId + ' 的绑定')
    await c.close(); process.exit(1)
  }
  console.log('[3] 修正前：' + fp(String(before.appSecret || '')) + '  status=' + (before.status || '-'))
  await db.collection('user_bots').updateOne(
    { ownerUserId: uid, appId },
    { $set: { appSecret: secret, isActive: true, status: 'unknown', lastError: '', updatedAt: new Date().toISOString() } }
  )
  const after = await db.collection('user_bots').findOne({ ownerUserId: uid, appId })
  console.log('    修正后：' + fp(String(after.appSecret || '')))

  const user = await db.collection('users').findOne({ _id: uid })
  const token = jwt.sign({ uid, username: (user && user.username) || uid }, process.env.JWT_SECRET || 'CHANGE_ME_IN_PROD', { expiresIn: '10m' })

  console.log('[4] 后端复核 mybot/verify …')
  const vf = await call('mybot/verify', { appId }, token)
  console.log('    verified=' + (vf.data && vf.data.verified) + '  ' + (vf.message || ''))

  console.log('[5] 重建网关连接 …')
  const rs = await call('gateway/restart', { appId }, token)
  console.log('    ' + (rs.ok ? '已下发重建' : '重建失败：' + rs.message))

  console.log('[6] 观察网关状态（最多 20s）')
  let last = ''
  for (let i = 0; i < 10; i++) {
    await sleep(2000)
    const st = await call('gateway/status', {}, token)
    const g = ((st.data && st.data.gateways) || []).find((x) => String(x.appId) === appId)
    if (!g) { console.log('    (' + (i + 1) + ') 无该机器人网关条目（GATEWAY_OFF=' + (st.data && st.data.offline) + '）'); continue }
    const line = g.state + ' | err=' + (g.lastError || '-') + ' | session=' + (g.sessionId || '-') + ' | seq=' + g.seq
    if (line !== last) { console.log('    (' + (i + 1) + ') ' + line); last = line }
    if (g.state === 'online') break
  }

  await c.close()
})().catch((e) => { console.error('[fatal] ' + ((e && e.stack) || e)); process.exit(1) })
