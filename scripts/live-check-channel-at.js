'use strict'
// 频道 @机器人 链路只读体检（真库，不发送任何消息）
//
// 用途：用户在子频道里 @了机器人却没反应时，先跑这个脚本定位卡在哪一环：
//   ① 事件订阅：intents 有没有包含 PUBLIC_GUILD_MESSAGES(1<<30) / GUILD_MESSAGES(1<<9)
//   ② 事件入站：channel_messages 里有没有 direction:in 的记录（有没有真收到事件）
//   ③ 回复出站：channel_messages 里有没有 direction:out（网关回没回、delivered 是 true 还是 false）
//
// 逐项如实输出，0 条就写 0 条，绝不编造「应该能收到」。
//
// 运行：node scripts/live-check-channel-at.js
//       node scripts/live-check-channel-at.js 1903406947   （指定 AppID）
const path = require('path')

function line(s) {
  // 同步写 fd 1：脚本被 Ctrl+C / 超时杀掉时，管道里的异步缓冲会整段丢失，
  // 那会让「跑挂了」看起来像「什么都没输出」，白白浪费排查时间。
  try { require('fs').writeSync(1, String(s) + '\n') } catch (e) { console.log(s) }
}

(async () => {
  process.chdir(path.join(__dirname, '..'))
  try { process.loadEnvFile('.env') } catch (e) { try { process.loadEnvFile('server/.env') } catch (e2) { /* 无 .env 走默认 */ } }
  const db = require(path.join(__dirname, '..', 'server/src/db.js'))
  const gw = require(path.join(__dirname, '..', 'server/src/qqGateway.js'))
  await db.connect()
  const coll = (n) => db.collection(n)

  const want = String(process.argv[2] || process.env.LIVE_APPID || '')
  const bots = await coll('user_bots').find({ appSecret: { $exists: true, $ne: '' } }).toArray()
  const real = bots.filter(b => /^\d{8,12}$/.test(String(b.appId || '')) && String(b.appSecret || '').length >= 16)
  // 优先挑「激活 + 网关在线」那台 —— 激活但连不上的机器人（未发布 / 被停用）体检出来全是 0 条，
  // 会让人误以为「频道功能没生效」。LIVE_APPID 显式指定时以参数为准。
  const active = real.filter(b => b.isActive === true)
  const online = active.filter(b => String(b.status || '') === 'online')
  let bot = want ? real.find(b => String(b.appId) === want) : (online[0] || active[0] || real[0])
  if (!bot) {
    line('没有可体检的机器人：库里 ' + bots.length + ' 台，其中凭据完整的 ' + real.length + ' 台' +
      (want ? '，且没有 AppID=' + want : ''))
    process.exitCode = 2
    return
  }
  const appId = String(bot.appId)
  line('机器人：' + (bot.nickname || appId) + '（appId=' + appId.slice(0, 4) + '****' + appId.slice(-2) +
    '，isActive=' + !!bot.isActive + '，status=' + String(bot.status || '—') + '）')
  if (String(bot.status || '') !== 'online') {
    line('⚠️ 这台机器人的网关连接**不是在线状态**（后端日志常见原因：未完成发布 / 被停用）。')
    line('   连不上就收不到任何事件，下面的 0 条不代表频道功能失效。要测另一台请带参数：')
    line('   node scripts/live-check-channel-at.js <appId>')
  }
  if (!want) {
    const others = real.filter(b => String(b.appId) !== appId).map(b => String(b.appId) + '(' + String(b.status || '—') + ')')
    if (others.length) line('   （其它可用机器人：' + others.slice(0, 5).join('、') + '）')
  }

  /* ① 事件订阅 */
  const row = await coll('bot_config').findOne({ botAppId: appId, type: 'intents_config' }).catch(() => null)
  const cfg = (row && row.intents) || null
  const bits = await gw.intentsFor(db, appId)
  const has = (b) => (bits & b) === b
  line('')
  line('① 事件订阅（intents=' + bits + '）')
  line('   ' + (has(1 << 30) ? '✅' : '❌') + ' PUBLIC_GUILD_MESSAGES(1<<30)：子频道内 @机器人（AT_MESSAGE_CREATE）')
  line('   ' + (has(1 << 9) ? '✅' : '⬜') + ' GUILD_MESSAGES(1<<9)：频道内全部消息（仅私域可订阅，收到每条都会进回复链）')
  line('   ' + (has(1 << 25) ? '✅' : '⬜') + ' GROUP_AND_C2C_EVENT(1<<25)：群 @ / 单聊')
  line('   配置来源：' + (cfg ? 'bot_config.intents_config（设置页保存过）' : '默认集合（未保存过配置）'))
  if (!has(1 << 30)) {
    line('   ⚠️ 频道@消息未订阅 → 子频道里 @机器人 收不到任何事件。到「设置 → Intents」勾上「频道@消息」并保存，再点网关「重连」。')
  }

  /* ② 事件入站 + ③ 回复出站 */
  const cols = ['channel_messages']
  line('')
  line('② 入站 / ③ 出站（channel_messages）')
  let any = 0
  for (const c of cols) {
    const n = await coll(c).countDocuments().catch(() => -1)
    line('   ' + c + '：' + (n < 0 ? '读取失败' : n + ' 条'))
    if (n > 0) {
      const rows = await coll(c).find({ botAppId: appId }).sort({ createdAt: -1 }).limit(5).toArray().catch(() => [])
      for (const r of rows) {
        any++
        const tail = String(r.channelId || '').slice(-6)
        line('     · ' + new Date(r.createdAt).toLocaleString('zh-CN') + ' ' + r.direction +
          ' 频道…' + tail + ' 文本=' + JSON.stringify(String(r.cleanContent || r.content || '').slice(0, 24)) +
          (r.direction === 'out'
            ? ' ok=' + r.ok + ' delivered=' + r.delivered + (r.auditPending ? ' 审核中 msgId=' + r.auditId : '')
            : ''))
      }
    }
  }
  if (!any) {
    line('   （0 条：这台机器人还没收到过频道消息事件）')
    line('   → 请到子频道里 @机器人 说一句「帮助」，然后重跑本脚本；若仍为 0 条，看 ① 的订阅与网关状态。')
  }

  /* ⑤ 网关事件脚印：事件到底有没有下发、被哪道门拦下（读后端日志尾部） */
  line('')
  line('⑤ 网关事件脚印（data/backend.log 尾部：← 收到 / 丢弃 / 忽略事件）')
  try {
    const fs = require('fs')
    const logPath = path.join(__dirname, '..', 'data', 'backend.log')
    const st = fs.statSync(logPath)
    // 只读尾部 200KB：日志上百万行，全量读会拖住体检
    const start = Math.max(0, st.size - 200 * 1024)
    const fd = fs.openSync(logPath, 'r')
    const buf = Buffer.alloc(st.size - start)
    fs.readSync(fd, buf, 0, buf.length, start)
    fs.closeSync(fd)
    const lines = buf.toString('utf8').split(/\r?\n/)
      .filter(l => l.indexOf('← ') >= 0 || l.indexOf('丢弃') >= 0 || l.indexOf('忽略事件') >= 0 || l.indexOf('事件处理异常') >= 0)
      .slice(-12)
    if (!lines.length) {
      line('   （日志尾部没有任何事件脚印：说明这段时间一个事件都没到网关进程）')
      line('   → 若是刚重启后端，请 @机器人 一次后重跑；仍为空则说明平台没在推事件。')
    } else {
      for (const l of lines) line('   ' + l.replace(/^\[gateway\s*/, '[').slice(0, 160))
    }
  } catch (e) {
    line('   读取日志失败：' + String((e && e.message) || e))
  }

  /* 网关在线状态（同进程外查不到 registry，这里只看库里最近活动时间） */
  line('')
  line('④ 最近活动')
  line('   user_bots.lastEventAt=' + (bot.lastEventAt ? new Date(bot.lastEventAt).toLocaleString('zh-CN') : '—') +
    ' / lastReplyAt=' + (bot.lastReplyAt ? new Date(bot.lastReplyAt).toLocaleString('zh-CN') : '—'))
  line('   网关连接状态请在桌面端「设置 → 事件网关」看（脚本是新进程，取不到运行中的连接表）。')

  line('')
  line('结论：' + (has(1 << 30)
    ? (any ? '订阅到位，且已有频道消息记录 —— 链路已跑通。' : '订阅到位，但还没有频道消息记录 —— 去子频道 @机器人 试一次。')
    : '订阅缺 PUBLIC_GUILD_MESSAGES，先修 Intents 再试。'))

  // Mongo 连接不关，脚本跑完也不退出（表现成超时被杀，像卡死）。这里显式关闭。
  await closeDb(db)
})().catch(async (e) => {
  console.error('脚本异常：', (e && e.stack) || e)
  process.exitCode = 1
})

async function closeDb(db) {
  try {
    const d = db.db()
    if (d && d.client && typeof d.client.close === 'function') await d.client.close()
  } catch (e) { /* 已关闭 / 内存库无需关闭 */ }
}
