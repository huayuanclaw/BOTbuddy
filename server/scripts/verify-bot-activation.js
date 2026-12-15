'use strict'
// 守卫：新加的机器人必须抢过「激活位」。
//
// 为什么需要它：mybot/add 的新增分支早期写的是 `isActive: !hasActive`（已有激活就不抢）。
// 后果很隐蔽——旧机器人 secret 已失效、用户又加了一台好的，界面显示新机器人 online，
// 但 authUser 取到的仍是旧的那台 ⇒ 凭据注入/WebSocket 网关全走旧机器人
// ⇒ 「一切看起来都配好了，就是收不到消息」。看代码很容易滑过去，必须真跑一次。
//
// 实现：进程内内存库（MONGO_URI 指向不可达端口强制回退），直接调 dispatch('mybot/add')，
// 把「能不能换 token」这一步打桩掉（本守卫不依赖外网）。
//
// 用法：node scripts/verify-bot-activation.js

process.env.MONGO_URI = 'mongodb://127.0.0.1:1'
process.env.MONGO_DB = 'guard_bot_activation'

const qq = require('../src/qqClient')
qq.verifyCredential = async () => ({ ok: true, tokenLength: 32 })

const db = require('../src/db')
const { dispatch } = require('../src/actions')

let pass = 0
let fail = 0

// 状态机式去注释（不碰字符串里的 // 与 /* */）：行注释、块注释都剔掉，保留换行以便定位。
function stripComments(text) {
  let out = ''
  let i = 0
  let quote = ''
  while (i < text.length) {
    const ch = text[i]
    const nx = text[i + 1]
    if (quote) {
      out += ch
      if (ch === '\\') { out += text[i + 1] || ''; i += 2; continue }
      if (ch === quote) quote = ''
      i++
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; out += ch; i++; continue }
    if (ch === '/' && nx === '/') {
      while (i < text.length && text[i] !== '\n') i++
      continue
    }
    if (ch === '/' && nx === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) {
        if (text[i] === '\n') out += '\n'
        i++
      }
      i += 2
      continue
    }
    out += ch
    i++
  }
  return out
}
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✅ ' + name) }
  else { fail++; console.log('  ❌ ' + name + (detail ? ' → ' + detail : '')) }
}

;(async function main() {
  console.log('=== 机器人激活位归属（真跑 mybot/add）===')
  await db.connect()
  const coll = db.collection.bind(db)
  const uid = 'u_guard_activation'
  const user = { uid, username: 'guard' }

  const add = (appId, nickname) => dispatch('mybot/add', {
    payload: { appId, appSecret: 'S'.repeat(32), nickname },
    user,
    coll
  })

  const a = await add('1111111111', '第一台')
  ok('第一台添加成功', a && a.ok === true, JSON.stringify(a).slice(0, 160))
  let rows = await coll('user_bots').find({ ownerUserId: uid }).toArray()
  ok('第一台被激活', rows.length === 1 && rows[0].isActive === true)

  const b = await add('2222222222', '第二台')
  ok('第二台添加成功', b && b.ok === true, JSON.stringify(b).slice(0, 160))
  rows = await coll('user_bots').find({ ownerUserId: uid }).toArray()
  const byApp = {}
  rows.forEach((r) => { byApp[String(r.appId)] = r })
  ok('第二台抢到激活位', byApp['2222222222'] && byApp['2222222222'].isActive === true)
  ok('第一台被停用（不是「两台都激活」）', byApp['1111111111'] && byApp['1111111111'].isActive === false)
  ok('激活位只剩一台', rows.filter((r) => r.isActive).length === 1)

  const list = await dispatch('mybot/list', { payload: {}, user, coll })
  const star = ((list.data && list.data.bots) || []).filter((x) => x.isActive)
  ok('mybot/list 里星标也是第二台', star.length === 1 && String(star[0].appId) === '2222222222',
    JSON.stringify(star.map((x) => x.appId)))

  // 源码级兜底：不许再出现「已有激活就不抢」的写法
  // ⚠️ 必须先剔注释再断言：这条旧写法在代码注释里正当地出现过（解释这次修复），
  //    不剔注释就会把「解释」当成「实现」误报——守卫自己骗自己是这套系统最常见的坑。
  const fs = require('fs')
  const path = require('path')
  const raw = fs.readFileSync(path.join(__dirname, '..', 'src', 'actions', 'settings.js'), 'utf8')
  const src = stripComments(raw)
  ok('剔除注释后仍保有足量源码（剔注释没剔坏）', src.length > raw.length * 0.5, raw.length + ' → ' + src.length)
  ok('源码里没有 isActive: !hasActive 这种旧写法', src.indexOf('isActive: !hasActive') < 0)

  // 多租户串扰：切换/校验时会「停掉其它网关」，但必须只停同一个 owner 名下的，
  // 否则 A 用户点一下校验，B 用户正在收消息的机器人被踢下线（无报错，只表现为不回复）。
  ok('kickGateway 收 ownerUserId', /function kickGateway\(appId, onlyThisOne, ownerUserId\)/.test(src))
  ok('停其它连接前先按 owner 过滤（ids.has）', /ids\.has\(String\(s\.appId\)\)/.test(src))
  ok('三处调用都传了 user.uid', (src.match(/kickGateway\(appId, true, user\.uid\)/g) || []).length === 3,
    String((src.match(/kickGateway\(appId, true(?!, user\.uid\))/g) || []).length))

  console.log('\n' + (fail ? '❌ ' : '✅ ') + '机器人激活位守卫：' + pass + ' 通过 / ' + fail + ' 失败')
  process.exit(fail ? 1 : 0)
})().catch((e) => { console.error('[fatal] ' + ((e && e.stack) || e)); process.exit(1) })
