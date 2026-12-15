'use strict'
// 论坛帖子「只读」真机联调（2026-11-16）
//
// 验证链路与频道页「帖子」Tab 完全一致：
//   Channel.page.tsx → channel/op thread_list / thread_get
//     → channelApi.listForumThreads / getForumThread
//     → GET /channels/{cid}/threads、GET /channels/{cid}/threads/{tid}
//
// 只读：绝不发帖 / 删帖 / 改任何库记录。命名 live-check-*，不进 verify 通配。
// 跑法：cd E:/Desktop/BOTbuddy && NODE_OPTIONS= node scripts/live-check-forum-threads.js
// 可选：LIVE_APPID=...（指定机器人）、LIVE_CHANNEL=...（指定论坛子频道 id）
const path = require('path')
const ROOT = path.join(__dirname, '..')
if (typeof process.loadEnvFile === 'function') {
  try { process.loadEnvFile(path.join(ROOT, 'server', '.env')) } catch (e) { /* 凭据可能在库里 */ }
}

const db = require(path.join(ROOT, 'server/src/db'))
const qq = require(path.join(ROOT, 'server/src/qqClient'))
const api = require(path.join(ROOT, 'server/src/channelApi'))
const { regAll } = require(path.join(ROOT, 'server/src/actions/channelOps'))

const line = s => console.log(s)

async function main() {
  await db.connect()
  const coll = name => db.collection(name)
  const want = String(process.env.LIVE_APPID || '').trim()
  const bots = await coll('user_bots').find({}).toArray().catch(() => [])
  const good = bots.filter(b => b && b.appId && (b.appSecret || b.secret))
  if (!good.length) { line('FAIL：user_bots 里没有真实凭据的机器人（fail-closed）'); process.exitCode = 1; return }
  let bot = want ? good.filter(b => String(b.appId) === want)[0] : null
  if (!want) {
    // 默认挑「真有论坛子频道」的机器人，别误选只有 demo 种子的第一个 bot
    for (const b of good) {
      const n = await coll('known_channels').countDocuments({ botAppId: String(b.appId), type: '10007' }).catch(() => 0)
      if (n > 0) { bot = b; break }
    }
    bot = bot || (good.filter(b => b.isActive || b.active)[0] || good[0])
  }
  if (!bot) { line('FAIL：LIVE_APPID=' + want + ' 没有匹配到带凭据的机器人'); process.exitCode = 1; return }
  line('机器人 appId=' + String(bot.appId).slice(0, 6) + '***（secret 长度 ' + String(bot.appSecret || bot.secret || '').length + '，不打印）')

  await qq.withBotCredential({ appId: bot.appId, secret: bot.appSecret || bot.secret }, async () => {
    const known = await coll('known_channels').find({}).toArray().catch(() => [])
    const mine = known.filter(r => r && r.id && String(r.botAppId || '') === String(bot.appId))
    const forums = mine.filter(r => String(r.type) === '10007')
    const picked = String(process.env.LIVE_CHANNEL || '').trim()
      ? forums.filter(r => String(r.id) === String(process.env.LIVE_CHANNEL))[0]
      : forums[0]
    line('该机器人 known_channels=' + mine.length + '，论坛子频道(type 10007)=' + forums.length)
    if (!picked) {
      line('FAIL：没有可核对的论坛子频道（传 LIVE_CHANNEL 指定，或先在频道页同步）')
      process.exitCode = 1
      return
    }
    line('核对子频道：' + (picked.name || '') + ' (' + picked.id + ')')

    // ① 先打官方原始端点，确认顶层结构（不经过 action 包装）
    try {
      const raw = await api.listForumThreads(picked.id)
      line('① GET /channels/' + picked.id + '/threads → threads=' +
        ((raw.threads || []).length) + '，is_finish=' + raw.is_finish +
        '，首条字段=' + JSON.stringify(Object.keys((raw.threads && raw.threads[0]) || {})) +
        '，thread_info 字段=' + JSON.stringify(Object.keys(((raw.threads && raw.threads[0] && raw.threads[0].thread_info) || {}))))
    } catch (e) {
      line('① 官方原始读取失败：' + String((e && e.message) || e))
      line('结论：fail-closed；页面会如实显示这条官方错误码，不会显示「暂无帖子」。')
      process.exitCode = 2
      return
    }

    // ② 再跑页面同款 action，核对字段归一化与 RichText 扁平化
    const handlers = {}
    regAll((name, fn) => { handlers[name] = fn })
    const run = payload => handlers['channel/op']({
      user: { uid: 'live-check', botAppId: String(bot.appId) },
      payload,
      coll: name => db.collection(name)
    })
    const r = await run({ op: 'thread_list', channelId: picked.id })
    if (!r || !r.ok) {
      line('② channel/op thread_list 失败：' + ((r && r.message) || '未知错误'))
      process.exitCode = 2
      return
    }
    const list = (r.data && r.data.list) || []
    line('② 页面同款 thread_list → ' + list.length + ' 条：' + (r.message || ''))
    list.slice(0, 10).forEach((t, i) => {
      line('   [' + i + '] ' + t.threadId.slice(0, 24) + '… | ' + t.title + ' | ' + t.authorId +
        ' | ' + t.dateTime + ' | ' + JSON.stringify(String(t.snippet || '').slice(0, 80)))
    })
    if (!list.length) { line('   官方确实返回 0 条帖子（不是解析失败）。'); return }

    const first = list[0]
    const d = await run({ op: 'thread_get', channelId: picked.id, threadId: first.threadId })
    if (!d || !d.ok) { line('③ thread_get 失败：' + ((d && d.message) || '未知错误')); process.exitCode = 2; return }
    line('③ thread_get ' + first.threadId.slice(0, 24) + '… → ' + JSON.stringify(String((d.data.thread.contentText || '').slice(0, 160))))
    line('结论：官方帖子列表 / 详情在真凭据下可读，页面与 action 解析一致。')
  })
}

main()
  .catch(e => { console.error('脚本异常：', e && (e.stack || e)); process.exitCode = 1 })
  .then(() => { setTimeout(() => process.exit(process.exitCode || 0), 50) })
