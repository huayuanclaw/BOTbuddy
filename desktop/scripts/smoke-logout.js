#!/usr/bin/env node
// 退出登录冒烟（走真实 HTTP，覆盖 PUBLIC 白名单 + authUser 吊销判定两条真实链路）
//
// 守什么：
//   1. 登录拿到的 token 能调受保护接口（基线，防止「一上来就全 401」也算通过）
//   2. auth/logout 之后，**同一张 token 再调受保护接口必须被拒** —— 这条是核心：
//      只清 localStorage 的假登出会在这里立刻露馅
//   3. 重复登出幂等（already:true，不报错、不写第二条记录）
//   4. 过期/伪造的 token 登出：不报 401 吓人，而是 ok + revoked:false + 原因
//   5. 没带 token：400（不是 500）
//   6. 吊销记录**真的落库**（token_revocations 里能查到 jti）⇒ 重启后端也失效
//   7. 加 jti 之前签发的旧 token 也能被吊销（sha256 兜底路径）
//
// 用法：node desktop/scripts/smoke-logout.js   （需后端在 3000 运行）
'use strict'
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '../..')
const API = process.env.API_BASE || 'http://127.0.0.1:3000/api'
const PWD = process.env.DEMO_ADMIN_PASSWORD || 'admin123'

let pass = 0
const fails = []
function ok(cond, label) {
  if (cond) { pass++; console.log('  ✅ ' + label) }
  else { fails.push(label); console.log('  ❌ ' + label) }
}

async function post(body) {
  const r = await fetch(API, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  })
  const json = await r.json().catch(function () { return {} })
  return { status: r.status, json }
}
const login = async function () {
  const r = await post({ action: 'auth/login', username: 'admin', password: PWD })
  return (r.json.data && r.json.data.token) || ''
}
// 受保护接口：用「读自己的资料」，不碰机器人数据，避免污染业务集合
const protectedCall = async function (token) {
  const r = await post({ action: 'auth/profile_get', token })
  return r.json
}

function jwtSecret() {
  try {
    const env = fs.readFileSync(path.join(ROOT, 'server/.env'), 'utf8')
    const m = /^JWT_SECRET=(.+)$/m.exec(env)
    if (m) return m[1].trim()
  } catch (e) { /* 下面回退到默认值 */ }
  return process.env.JWT_SECRET || 'CHANGE_ME_IN_PROD'
}

;(async function main() {
  console.log('=== 退出登录冒烟 ===')

  // ── 1. 基线：登录 + token 可用 ──
  const t1 = await login()
  ok(!!t1, '登录成功并拿到 token')
  if (!t1) { console.log('\n登录失败，后续断言无意义'); process.exit(1) }
  const before = await protectedCall(t1)
  ok(before.ok === true, '基线：登出前该 token 可以调受保护接口')

  // ── 2. 登出：必须真的作废 ──
  const out = await post({ action: 'auth/logout', token: t1 })
  ok(out.json.ok === true, 'auth/logout 返回 ok')
  ok(out.json.data && out.json.data.revoked === true, 'data.revoked === true（服务端确实吊销了）')
  ok(!!(out.json.data && out.json.data.jti), '返回了 jti（可用于核对吊销记录）')
  const jti = out.json.data && out.json.data.jti

  const after = await protectedCall(t1)
  ok(after.ok !== true, '🚨 登出后同一 token 再调受保护接口被拒（假登出会在这里通过，就是失败）')
  ok(after.code === 401, '拒绝码是 401（会话失效），不是 500')

  // ── 3. 幂等 ──
  const again = await post({ action: 'auth/logout', token: t1 })
  ok(again.json.ok === true, '重复登出不报错')
  ok(again.json.data && again.json.data.already === true, '重复登出标记 already:true')

  // ── 4. 伪造/过期 token ──
  const bad = await post({ action: 'auth/logout', token: 'aaa.bbb.ccc' })
  ok(bad.json.ok === true, '无法解析的 token 登出仍返回 ok（目标「它不能再用」本就成立）')
  ok(bad.json.data && bad.json.data.revoked === false, '但如实标 revoked:false')
  ok(/过期|无效/.test(String(bad.json.data && bad.json.data.reason)), '给出原因：' + String(bad.json.data && bad.json.data.reason))

  // ── 5. 不带 token ──
  const none = await post({ action: 'auth/logout' })
  ok(none.json.ok === false, '不带 token 登出判失败（不是假装成功）')
  ok(none.json.code === 400, '返回 400 而不是 500')

  // ── 6. 吊销记录落库 ──
  try {
    const { MongoClient } = require(path.join(ROOT, 'server/node_modules/mongodb'))
    const cli = new MongoClient(process.env.MONGO_URI || 'mongodb://127.0.0.1:27017')
    await cli.connect()
    const row = await cli.db(process.env.MONGO_DB || 'botbuddy').collection('token_revocations').findOne({ _id: jti })
    await cli.close()
    ok(!!row, '吊销记录已落 MongoDB（token_revocations._id = jti）⇒ 重启后端后依然失效')
    ok(!!row && row.uid === 'admin', '吊销记录带 uid（可按用户审计）')
    ok(!!row && !!row.exp, '吊销记录带 exp（到期后可清理）')
  } catch (e) {
    ok(false, '查 MongoDB 失败：' + (e && e.message))
  }

  // ── 7. 旧 token（无 jti）也能吊销：sha256 兜底 ──
  const jwt = require(path.join(ROOT, 'server/node_modules/jsonwebtoken'))
  const legacy = jwt.sign({ uid: 'admin', username: 'admin' }, jwtSecret(), { expiresIn: '1h' })
  const lb = await protectedCall(legacy)
  ok(lb.ok === true, '旧格式 token（无 jti）登出前可用')
  const lout = await post({ action: 'auth/logout', token: legacy })
  ok(lout.json.data && lout.json.data.revoked === true, '旧格式 token 也能被吊销（sha256 兜底路径生效）')
  ok(String(lout.json.data && lout.json.data.jti).indexOf('h_') === 0, '兜底 jti 以 h_ 前缀标识')
  const la = await protectedCall(legacy)
  ok(la.ok !== true, '旧格式 token 吊销后同样被拒')

  // ── 8. 重新登录不受影响（别把用户锁在门外）──
  const t3 = await login()
  const r3 = await protectedCall(t3)
  ok(r3.ok === true, '重新登录后新 token 正常可用（吊销只针对那一张票）')

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fails.length + ' 失败 ===')
  if (fails.length) { fails.forEach(function (f) { console.log('  - ' + f) }); process.exit(1) }
})().catch(function (e) {
  console.error('冒烟异常：' + (e && e.stack || e))
  process.exit(1)
})
