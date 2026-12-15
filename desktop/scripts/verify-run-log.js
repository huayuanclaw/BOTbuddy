#!/usr/bin/env node
/**
 * verify-run-log.js —— 「运行日志没有及时更新」回归守卫（2026-11-06）
 * ─────────────────────────────────────────────────────────────────────────────
 * 报障：日志页永远停在昨天的「执行命令 / 生成运行日报」，刷新按钮点了也没变化。
 * 根因不是刷新慢：全后端只有 commands.js / control.js 两处写 bot_logs，
 * 网关消息、webhook 回调、AI 调用、发送失败都落在别的集合，页面永远读不到新行。
 *
 * 本守卫锁三件事（真跑 handler + 假库端到端，不靠正则自嗨）：
 *   ① log/recent 聚合真实事件源、按双键隔离、时间倒序、发送失败/AI 失败可见；
 *   ② runLog.js 统一写入 fail-closed（缺双键不写）、extra 不能伪造归属、写故障不抛；
 *   ③ 前端默认自动刷新、切页停表、并发去重、失败不弹窗、状态可见。
 * 静态判据一律先用状态机剔注释（否则注释里的示例代码会自证通过）。
 */
'use strict'

const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..', '..')
const SERVER = path.join(ROOT, 'server', 'src')
const DESKTOP = path.join(ROOT, 'desktop', 'src')

let pass = 0
const fails = []
function ok(cond, name) {
  if (cond) { pass++; console.log('  ✅ ' + name) }
  else { fails.push(name); console.log('  ❌ ' + name) }
}

/** 状态机剔注释：正确处理字符串里的 // 与模板串，避免把整段代码吃掉 */
function stripComments(src) {
  let out = ''
  let state = 'code'
  let quote = ''
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    const n = src[i + 1]
    if (state === 'code') {
      if (c === '/' && n === '/') { state = 'line'; i++; continue }
      if (c === '/' && n === '*') { state = 'block'; i++; continue }
      if (c === '"' || c === "'" || c === '`') { state = 'str'; quote = c; out += c; continue }
      out += c
    } else if (state === 'str') {
      out += c
      if (c === '\\') { out += (src[i + 1] || ''); i++; continue }
      if (c === quote) state = 'code'
    } else if (state === 'line') {
      if (c === '\n') { state = 'code'; out += c }
    } else if (state === 'block') {
      if (c === '\n') out += c
      if (c === '*' && n === '/') { state = 'code'; i++ }
    }
  }
  return out
}

/** 假库：mongo=true 模拟 Mongo cursor（sort/limit），否则模拟内存集合（只有 toArray） */
function makeColl(docs, opts) {
  const o = opts || {}
  const writes = []
  function match(doc, q) {
    if (!q) return true
    for (const k in q) {
      const cond = q[k]
      const val = doc[k]
      if (cond && typeof cond === 'object' && !Array.isArray(cond)) {
        for (const op in cond) {
          if (op === '$in') { if (cond[op].indexOf(val) < 0) return false }
          else if (op === '$ne') { if (val === cond[op]) return false }
          else if (op === '$gte') { if (!(val >= cond[op])) return false }
          else return false
        }
      } else if (val !== cond) return false
    }
    return true
  }
  const coll = (name) => {
    const rowsOf = (q) => (docs[name] || []).filter((d) => match(d, q))
    const base = {
      findOne: async (q) => rowsOf(q)[0] || null,
      insertOne: async (d) => {
        if (o.failWrite) throw new Error('假库写故障')
        writes.push({ name, doc: d })
        return { insertedId: 'fake_' + writes.length }
      },
      insertMany: async (arr) => { for (const d of arr) await base.insertOne(d); return { insertedCount: arr.length } },
      updateOne: async () => ({}),
      deleteOne: async () => ({}),
      countDocuments: async (q) => rowsOf(q).length
    }
    if (o.mongo) {
      base.find = (q) => {
        let cur = rowsOf(q).slice()
        const cursor = {
          sort(s) {
            const field = Object.keys(s || {})[0] || '_createTime'
            cur.sort((a, b) => new Date(b[field] || 0) - new Date(a[field] || 0))
            return cursor
          },
          limit(n) { cur = cur.slice(0, n); return cursor },
          toArray: async () => cur
        }
        return cursor
      }
    } else {
      base.find = (q) => ({ toArray: async () => rowsOf(q).slice() })
    }
    return base
  }
  return { coll, writes, match, db: { collection: coll } }
}

function timeOf(v) { const t = new Date(v || 0).getTime(); return Number.isFinite(t) ? t : 0 }

async function main() {
  /* ── ① 真跑 control.js 的 handler ── */
  const controlPath = path.join(SERVER, 'actions', 'control.js')
  const control = require(controlPath)
  const handlers = {}
  control.regAll((a, f) => { handlers[a] = f })
  ok(Object.keys(handlers).length >= 5,
    '自证：control 模块真注册了 handler（' + Object.keys(handlers).length + ' 个）')
  ok(typeof handlers['log/recent'] === 'function' && typeof handlers['log/errors'] === 'function',
    '自证：log/recent 与 log/errors 两个 handler 都在')

  const T0 = Date.now()
  const at = (ms) => new Date(T0 - ms)
  const docs = {
    user_bots: [
      { ownerUserId: 'admin', botAppId: '1903408736', appId: '1903408736', appSecret: 'fake' },
      { ownerUserId: 'other', botAppId: 'bot_other', appId: '1903408737', appSecret: 'fake' }
    ],
    bot_logs: [
      { _id: 'b1', ownerUserId: 'admin', botAppId: '1903408736', level: 'INFO', action: 'command', message: '执行命令 查频道', _createTime: at(26 * 3600000) },
      { _id: 'b2', ownerUserId: 'other', botAppId: 'bot_other', level: 'ERROR', action: 'hack', message: '他人日志·不得出现', _createTime: at(60000) }
    ],
    webhook_events: [
      { _id: 'w1', ownerUserId: 'admin', botAppId: '1903408736', t: 'GROUP_AT_MESSAGE_CREATE', handled: true, receivedAt: at(60000) },
      { _id: 'w2', ownerUserId: 'other', botAppId: 'bot_other', t: 'C2C_MESSAGE_CREATE', handled: true, receivedAt: at(45000) }
    ],
    group_messages: [
      { _id: 'g1', botAppId: '1903408736', direction: 'in', cleanContent: '你是谁？', content: '<@!abc> 你是谁？', createdAt: at(30000) },
      { _id: 'g2', botAppId: '1903408736', direction: 'out', ok: false, error: '11253 平台未开放', replySource: 'ai', createdAt: at(20000) },
      { _id: 'g3', botAppId: 'bot_other', direction: 'in', cleanContent: '别人的群消息', createdAt: at(10000) }
    ],
    c2c_messages: [
      { _id: 'c1', botAppId: '1903408736', direction: 'in', cleanContent: '帮助', createdAt: at(40000) }
    ],
    ai_logs: [
      { _id: 'a1', ownerUserId: 'admin', botAppId: '1903408736', ok: false, error: '大模型返回内容为空', createdAt: at(15000) }
    ],
    known_groups: [], scheduled_tasks: [], bot_control: [], bot_config: []
  }
  const user = { uid: 'admin', botAppId: '1903408736' }

  for (const mongo of [false, true]) {
    const fake = makeColl(docs, { mongo })
    const tag = mongo ? 'Mongo cursor' : '内存集合'
    const res = await handlers['log/recent']({ payload: { limit: 100 }, user, coll: fake.coll })
    ok(res && res.ok === true && Array.isArray(res.data), tag + '：log/recent 仍返回数组契约')
    const rows = (res && res.data) || []
    ok(rows.length >= 5, tag + '：聚合出足够多的运行记录（' + rows.length + ' 条）')
    const sources = new Set(rows.map((r) => r.source))
    for (const src of ['bot_logs', 'webhook_events', 'group_messages', 'c2c_messages', 'ai_logs']) {
      ok(sources.has(src), tag + '：提取到来源 ' + src + '（提取数 > 0）')
    }
    ok(rows.every((r, i) => i === 0 || timeOf(rows[i - 1]._createTime) >= timeOf(r._createTime)),
      tag + '：按时间倒序（最新在最上）')
    ok(rows[0] && timeOf(rows[0]._createTime) >= T0 - 60000,
      tag + '：最新一条是「刚刚」发生的真事件，不是昨天的命令')
    const text = rows.map((r) => r.message).join('\n')
    ok(text.indexOf('他人日志') < 0 && text.indexOf('别人的群消息') < 0,
      tag + '：他人 / 其他机器人的记录被双键挡住')
    ok(rows.some((r) => r.level === 'ERROR' && r.message.indexOf('发送失败') >= 0),
      tag + '：消息发送失败映射为 ERROR')
    ok(rows.some((r) => r.level === 'ERROR' && r.message.indexOf('AI 调用失败') >= 0),
      tag + '：AI 失败映射为 ERROR（可据此排查群里不回复）')
    ok(rows.some((r) => r.message.indexOf('你是谁') >= 0),
      tag + '：入站消息清洗后可见')
    ok(rows.every((r) => String(r.message).length <= 200), tag + '：日志正文已截断')

    const errRes = await handlers['log/errors']({ payload: { hours: 24, limit: 50 }, user, coll: fake.coll })
    ok(errRes && errRes.ok && errRes.data && errRes.data.count >= 2,
      tag + '：错误汇总覆盖聚合来源（count=' + (errRes && errRes.data && errRes.data.count) + '）')
    const errText = ((errRes && errRes.data && errRes.data.errors) || []).map((r) => r.message).join('\n')
    ok(errText.indexOf('他人日志') < 0, tag + '：错误汇总同样不串他人数据')

    const noBot = await handlers['log/recent']({ payload: { limit: 100 }, user: { uid: 'admin', botAppId: '' }, coll: fake.coll })
    ok(noBot && noBot.ok && noBot.data.length === 0, tag + '：缺 botAppId 一律空数据集（fail-closed）')
  }

  /* ── ② runLog.js 统一写入 ── */
  const runLog = require(path.join(SERVER, 'runLog.js'))
  runLog._resetForTest()
  const fake = makeColl(docs)
  ok(await runLog.write(fake.db, { ownerUserId: '', botAppId: '1903408736' }, 'INFO', 'api:x', '缺归属') === false
    && fake.writes.length === 0, 'runLog：缺 ownerUserId 不写（fail-closed）')
  ok(await runLog.write(fake.db, { ownerUserId: 'admin', botAppId: '' }, 'INFO', 'api:x', '缺归属') === false
    && fake.writes.length === 0, 'runLog：缺 botAppId 不写（fail-closed）')
  ok(await runLog.write(fake.db, { uid: 'admin', botAppId: '1903408736' }, 'INFO', 'api:test', '执行操作') === true,
    'runLog：双键齐全才写成功')
  const w = fake.writes[0]
  ok(w && w.name === 'bot_logs' && w.doc.ownerUserId === 'admin' && w.doc.botAppId === '1903408736'
    && w.doc.level === 'INFO' && w.doc.source === 'live' && w.doc._createTime instanceof Date,
    'runLog：写入字段含双键 / 级别 / source=live / 时间')
  await runLog.write(fake.db, { uid: 'admin', botAppId: '1903408736' }, 'INFO', 'api:test', 'm',
    { ownerUserId: 'other', botAppId: 'hack', level: 'ERROR' })
  ok(fake.writes[1].doc.ownerUserId === 'admin' && fake.writes[1].doc.botAppId === '1903408736'
    && fake.writes[1].doc.level === 'INFO', 'runLog：extra 不能伪造归属或级别')
  runLog._resetForTest()
  ok(await runLog.writeForApp(fake.db, '1903408736', 'ERROR', 'webhook', '验签失败') === true,
    'runLog：按 appId 查库反查归属后可写')
  ok(await runLog.writeForApp(fake.db, 'not-exist', 'ERROR', 'webhook', '无主') === false,
    'runLog：查不到机器人归属不写，不回退 env/演示机器人')
  const broken = makeColl(docs, { failWrite: true })
  ok(await runLog.write(broken.db, { uid: 'admin', botAppId: '1903408736' }, 'INFO', 'x', 'm') === false,
    'runLog：写库故障只返回 false，不抛异常、不拖垮接口')

  /* ── ③ 静态判据（先剔注释）── */
  const readClean = (p) => {
    const raw = fs.readFileSync(p, 'utf8')
    const clean = stripComments(raw)
    ok(clean.length >= raw.length * 0.6,
      '自证：剔注释后仍保留 ≥60% 代码（' + path.basename(p) + '）')
    return clean
  }
  const pageClean = readClean(path.join(DESKTOP, 'pages', 'logs', 'Logs.page.tsx'))
  ok(/autoRefresh:\s*true/.test(pageClean), '前端：默认开启自动刷新（不用手动点「开启」）')
  ok(/const\s+REFRESH_MS\s*=\s*10000/.test(pageClean), '前端：刷新间隔 10 秒')
  ok(/onHide\s*\(\)\s*\{\s*this\.stopTimer\(\)/.test(pageClean), '前端：onHide 停表')
  ok(/onUnload\s*\(\)\s*\{\s*this\.stopTimer\(\)/.test(pageClean), '前端：onUnload 停表')
  ok(/if\s*\(self\._refreshing\)\s*return/.test(pageClean), '前端：轮询与手动刷新并发去重')
  ok(/lastRefreshText/.test(pageClean) && /newCount/.test(pageClean), '前端：最后更新时间 / 新增条数可见')
  ok(/isNew/.test(pageClean), '前端：新日志高亮')
  ok(/call\('log\/recent'/.test(pageClean), '前端：仍走 log/recent 契约')
  ok(!/showModal\(\{\s*title:\s*'日志加载失败'/.test(pageClean), '前端：刷新失败改为内联提示，不弹窗打断')
  ok(/d\.filter === l\.key \? 'ok' : ''/.test(pageClean),
    '前端：筛选未选中态不再套错误红圈（信息/警告不再显示成错误）')

  const ctrlClean = readClean(controlPath)
  ok(/collectLogEntries/.test(ctrlClean), '后端：存在聚合入口 collectLogEntries')
  ok(/ownedAppIds/.test(ctrlClean), '后端：appId 归属先查库再精筛')
  ok(/LOG_SOURCES\s*=\s*\[[^\]]*'group_messages'[^\]]*'ai_logs'/.test(ctrlClean),
    '后端：来源白名单含消息 / 回调 / AI')
  ok(!/LOG_SOURCES\s*=\s*\[[^\]]*scheduler_runs/.test(ctrlClean),
    '后端：无归属的 scheduler_runs 禁止聚合')
  const idxClean = readClean(path.join(SERVER, 'index.js'))
  ok(/runLog\.writeForUser/.test(idxClean), '后端：API 层统一写入（失败 + 关键写操作）')
  ok(/runLog\.writeForApp/.test(idxClean), '后端：webhook 拒绝分支写入 ERROR')
  ok(/LOG_IGNORE/.test(idxClean), '后端：高频读接口不写日志（避免自刷屏）')

  console.log('\n──────────────────────────────────────────────────────')
  if (!fails.length) {
    console.log('✅ verify-run-log：' + pass + '/' + pass + ' 全部通过')
    process.exit(0)
  } else {
    console.log('❌ verify-run-log：' + fails.length + ' 项失败（通过 ' + pass + '）')
    fails.forEach((f) => console.log('   · ' + f))
    process.exit(1)
  }
}

main().catch((e) => {
  console.error('❌ verify-run-log 执行异常：', e)
  process.exit(1)
})
