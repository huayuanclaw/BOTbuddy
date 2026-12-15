'use strict'
// 一键体检 + 修复指定用户机器人绑定状态（真连线上 3000 后端，不是模拟）
// 用法：node scripts/check-bot.js [uid] [appId]
//   默认取「最后一个真实用户（_id 以 u_ 开头）+ 其名下 appId 为 8~12 位数字的机器人」
const path = require('path')
const { MongoClient } = require('mongodb')
const jwt = require('jsonwebtoken')

const ROOT = path.join(__dirname, '..')
try { process.loadEnvFile(path.join(ROOT, '.env')) } catch (e) {}

const API = (process.env.API_BASE || 'http://127.0.0.1:3000').replace(/\/$/, '')

async function call(action, payload, token) {
  const r = await fetch(API + '/api', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({ action, token }, payload || {}))
  })
  return r.json().catch(() => ({}))
}

;(async function main() {
  const c = new MongoClient(process.env.MONGO_URI || 'mongodb://127.0.0.1:27017', { serverSelectionTimeoutMS: 4000 })
  await c.connect()
  const db = c.db(process.env.MONGO_DB || 'botbuddy')

  let uid = process.argv[2]
  let appId = process.argv[3]
  if (!uid) {
    const bots = await db.collection('user_bots').find({}).toArray()
    const real = bots.filter(b => /^u_/.test(String(b.ownerUserId)) && /^\d{8,12}$/.test(String(b.appId)) && b.appSecret)
    if (!real.length) { console.error('没有找到真实用户的机器人绑定'); process.exit(1) }
    uid = real[real.length - 1].ownerUserId
    appId = appId || real[real.length - 1].appId
  }
  const user = await db.collection('users').findOne({ _id: uid })
  const token = jwt.sign({ uid: uid, username: (user && user.username) || uid }, process.env.JWT_SECRET || 'CHANGE_ME_IN_PROD', { expiresIn: '10m' })

  console.log('用户：' + uid + '（' + ((user && user.username) || '?') + '）  机器人：' + (appId || '(自动)'))
  console.log('后端：' + API + '\n')

  console.log('[1] 机器人列表（会自愈激活）')
  const list = await call('mybot/list', {}, token)
  const bots = (list.data && list.data.bots) || []
  bots.forEach(b => console.log('    ' + (b.isActive ? '★' : ' ') + ' ' + b.nickname + ' · ' + b.appId + ' · ' + b.status + (b.lastError ? ' · ' + String(b.lastError).slice(0, 60) : '')))
  if (list.data && list.data.autoActivated) console.log('    → 已自动激活 ' + list.data.autoActivated)

  console.log('\n[2] 部署自检')
  const sc = await call('mybot/selfcheck', {}, token)
  const byKey = {}
  ;((sc.data && sc.data.checklist) || []).forEach(x => { byKey[x.key] = x })
  console.log('    凭据来源：' + (sc.data && sc.data.credentialSource) + '  appId=' + (sc.data && sc.data.appId))
  ;((sc.data && sc.data.checklist) || []).forEach(x => {
    console.log('    ' + (x.passed ? '✅' : '⚠️') + ' ' + x.label + (!x.passed && x.detail ? ' · ' + x.detail : ''))
  })

  console.log('\n[3] Token 信息（脱敏）')
  const ti = await call('settings/token_info', {}, token)
  console.log('    tokenStatus=' + (ti.data && ti.data.tokenStatus) + ' source=' + (ti.data && ti.data.source) + ' appId=' + (ti.data && ti.data.appId) + ' secretLen=' + (ti.data && ti.data.secretLength))

  console.log('\n[4] 真实校验（会去 bots.qq.com 换 token）')
  const vf = await call('mybot/verify', appId ? { appId: appId } : {}, token)
  console.log('    verified=' + (vf.data && vf.data.verified) + ' configured=' + (vf.data && vf.data.configured))
  console.log('    ' + (vf.message || ''))
  if (vf.data && vf.data.error) console.log('    错误：' + String(vf.data.error).slice(0, 200))

  console.log('\n[5] 回调地址')
  const cb = await call('mybot/callback_url', {}, token)
  console.log('    ' + (cb.data && cb.data.webhookUrl))

  await c.close()
})().catch(e => { console.error('[fatal] ' + (e && e.stack || e)); process.exit(1) })
