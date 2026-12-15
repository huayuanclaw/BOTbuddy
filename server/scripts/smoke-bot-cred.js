'use strict'
// 机器人凭据链路冒烟（走真实 HTTP，不 mock）
// 覆盖：库里凭据 → 请求上下文注入 → selfcheck/token_info 反映真实状态 →
//       verify 真去换 token → webhook 按 appId 找到该机器人的 secret →
//       回调地址自动带 ?appId=。
//
// 用法：node scripts/smoke-bot-cred.js
//   需先起一份后端：PORT=3100 SCHEDULER_OFF=1 node src/index.js
//   环境变量：API_BASE（默认 http://127.0.0.1:3100）、TEST_UID（默认取首个「有激活机器人」的用户）
const path = require('path')
const { MongoClient } = require('mongodb')

const ROOT = path.join(__dirname, '..')
try { process.loadEnvFile(path.join(ROOT, '.env')) } catch (e) {}

const API = (process.env.API_BASE || 'http://127.0.0.1:3100').replace(/\/$/, '')
const jwt = require('jsonwebtoken')

let pass = 0, fail = 0
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  [ok] ' + name) }
  else { fail++; console.log('  [FAIL] ' + name + (extra ? ' → ' + JSON.stringify(extra).slice(0, 300) : '')) }
}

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

  // 选一台「真实用户」的机器人：ownerUserId 能在 users 里查到、appId 是 8~12 位数字、
  // appId 与 botAppId 一致（排除 bot_demo_1 这类演示数据）、有 secret。
  // 不这么筛的话会选中别的测试账号留下的假 appId，校验必然 100016，把冒烟带偏。
  const users = await db.collection('users').find({}).toArray()
  const uidSet = new Set(users.map(u => String(u._id)))
  const all = await db.collection('user_bots').find({}).toArray()
  let bot = all.find(b =>
    /^\d{8,12}$/.test(String(b.appId)) && b.appSecret &&
    String(b.appId) === String(b.botAppId) && uidSet.has(String(b.ownerUserId))
  )
  if (!bot) bot = all.find(b => /^\d{8,12}$/.test(String(b.appId)) && b.appSecret)
  if (!bot) { console.error('[skip] 库里没有可用的机器人（appId + appSecret），先绑定一台再跑'); process.exit(1) }
  const uid = process.env.TEST_UID || bot.ownerUserId
  const user = await db.collection('users').findOne({ _id: uid })
  const token = jwt.sign({ uid: uid, username: (user && user.username) || uid }, process.env.JWT_SECRET || 'CHANGE_ME_IN_PROD', { expiresIn: '10m' })

  // 先把它置为未激活，验证 mybot/list 的自愈逻辑真的会激活
  await db.collection('user_bots').updateMany({ ownerUserId: uid }, { $set: { isActive: false } })

  console.log('[1] mybot/list 自愈激活')
  const list = await call('mybot/list', {}, token)
  check('接口 ok', list.ok === true, list)
  check('自动激活了某台机器人', String(list.data && list.data.autoActivated) !== '', list.data)
  const activeAfter = await db.collection('user_bots').findOne({ ownerUserId: uid, isActive: true })
  check('库里确实落成 isActive=true', !!activeAfter)

  console.log('[2] mybot/selfcheck 反映真实凭据')
  const sc = await call('mybot/selfcheck', {}, token)
  const byKey = {}
  ;((sc.data && sc.data.checklist) || []).forEach(x => { byKey[x.key] = x })
  check('已绑定并激活', byKey.bot && byKey.bot.passed, byKey.bot)
  check('App ID 格式正确', byKey.appid && byKey.appid.passed, byKey.appid)
  check('App Secret 已填写', byKey.secret && byKey.secret.passed, byKey.secret)
  check('QQ 凭据可用（不再恒 false）', byKey.qq && byKey.qq.passed, byKey.qq)
  check('凭据来源=bot', sc.data && sc.data.credentialSource === 'bot', sc.data && sc.data.credentialSource)

  console.log('[3] settings/token_info 按机器人凭据返回（脱敏）')
  const ti = await call('settings/token_info', {}, token)
  check('tokenStatus=configured', ti.data && ti.data.tokenStatus === 'configured', ti)
  check('source=bot', ti.data && ti.data.source === 'bot', ti.data && ti.data.source)
  check('secretLength>0', ti.data && ti.data.secretLength > 0, ti.data && ti.data.secretLength)
  check('不回传完整 secret', JSON.stringify(ti).indexOf(bot.appSecret) < 0)

  console.log('[4] mybot/verify 真去换 token（网络受限时如实失败，不假绿）')
  const vf = await call('mybot/verify', { appId: String(bot.appId) }, token)
  check('configured=true（确实发起了真实校验）', vf.data && vf.data.configured === true, vf)
  check('结果二选一：verified=true，或给出非空 error', !!(vf.data && (vf.data.verified === true || (vf.data.error && String(vf.data.error).length > 0))), vf.data)
  const dbBot = await db.collection('user_bots').findOne({ appId: String(bot.appId) })
  check('库里状态与结果一致', (vf.data && vf.data.verified) ? dbBot.status === 'online' : dbBot.status === 'offline', { verified: vf.data && vf.data.verified, status: dbBot.status })
  if (!(vf.data && vf.data.verified)) {
    check('失败原因已落库（lastError 非空）', !!dbBot.lastError, dbBot.lastError)
    console.log('      └ 本次校验返回：' + String((vf.data && vf.data.error) || '(无 error 字段)').slice(0, 200))
    console.log('      └ 库里 lastError：' + String(dbBot.lastError).slice(0, 200))
  }

  console.log('[5] webhook 按 ?appId= 找到该机器人 secret（不再一律 503）')
  const wr = await fetch(API + '/webhook/qq?appId=' + bot.appId, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ op: 0, t: 'PING' })
  })
  const wj = await wr.json().catch(() => ({}))
  check('不是 503 not-configured', wr.status !== 503, { status: wr.status, body: wj })
  check('是 401（说明已拿到 secret，只是没签名）', wr.status === 401, { status: wr.status })

  const wr2 = await fetch(API + '/webhook/qq?appId=9999999999', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ op: 0 })
  })
  check('未绑定的 appId 返回 404（不拿别人的 secret 凑）', wr2.status === 404, { status: wr2.status })

  console.log('[6] 回调地址自带 ?appId=')
  const cb = await call('mybot/callback_url', {}, token)
  check('URL 含 appId 参数', !!(cb.data && cb.data.webhookUrl && cb.data.webhookUrl.indexOf('appId=' + bot.appId) > 0), cb.data)

  await c.close()
  console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败')
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error('[fatal] ' + (e && e.stack || e)); process.exit(1) })
