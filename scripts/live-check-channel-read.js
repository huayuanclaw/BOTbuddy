'use strict'
// 频道消息「只读核对」真机联调（2026-11-16）
//
// 背景：桌面端发公众号卡片到子频道 → 官方 304023「等待人工审核」，频道里一直看不到。
//       新加的「核对」按钮依赖 GET /channels/{channel_id}/messages?limit=N。
//       这个接口对公域 / 私有权限要求不同，**必须在真实凭据下试一次**才知道能不能用。
//
// 本脚本只读：只调 getChannelList / getChannelMessages，绝不发送任何消息。
// 命名不带 verify- 前缀，不进离线全量回归（无凭据环境下不假红）。
//
// 跑法：cd E:/Desktop/BOTbuddy && node scripts/live-check-channel-read.js
// 可选环境变量：LIVE_APPID（指定机器人）、LIVE_CHANNEL（指定子频道）

const path = require('path')
const ROOT = path.join(__dirname, '..')
if (typeof process.loadEnvFile === 'function') {
  try { process.loadEnvFile(path.join(ROOT, 'server', '.env')) } catch (e) { /* 没有 .env 也继续，凭据可能在库里 */ }
}

const db = require(path.join(ROOT, 'server/src/db'))
const qq = require(path.join(ROOT, 'server/src/qqClient'))

function line(s) { console.log(s) }

async function pickBot(coll) {
  const want = String(process.env.LIVE_APPID || '').trim()
  const rows = await coll('user_bots').find({}).toArray().catch(() => [])
  const good = rows.filter(r => r && r.appId && (r.appSecret || r.secret))
  if (!good.length) return null
  if (want) return good.filter(r => String(r.appId) === want)[0] || null
  return good.filter(r => r.isActive || r.active)[0] || good[0]
}

async function main() {
  await db.connect()
  const coll = name => db.collection(name)
  const bot = await pickBot(coll)
  if (!bot) { line('未在 user_bots 找到带 AppID/AppSecret 的机器人 → 无法真调（fail-closed）'); process.exitCode = 1; return }
  line('使用机器人 appId=' + String(bot.appId).slice(0, 6) + '***（secret 长度 ' + String(bot.appSecret || bot.secret || '').length + '，不打印）')

  await qq.withBotCredential({ appId: bot.appId, secret: bot.appSecret || bot.secret }, async () => {
    // ① 先拿频道列表（GET /users/@me/guilds + /guilds/{id}/channels）
    let guilds = null
    try { guilds = await qq.getGuildList() } catch (e) { line('读频道列表失败：' + e.message) }
    if (guilds && guilds.ok === false) line('   读频道列表失败：' + (guilds.error || ''))
    const glist = (guilds && guilds.data) || []
    line('① 机器人所在频道（guild）数：' + glist.length + (glist[0] ? '，首个=' + (glist[0].name || glist[0].id) : ''))

    // guilds 接口对「群机器人 / 未发布频道能力」常回 100007，不代表没有子频道：
    // 库里 known_channels 是 channel/sync 落过的真实记录，优先用它挑一个文字子频道。
    if (!glist.length) {
      const known = await coll('known_channels').find({}).toArray().catch(function () { return [] })
      const mine = known.filter(function (r) { return String(r.botAppId || '') === String(bot.appId) && r.id })
      line('   known_channels 总数 ' + known.length + '，属于本机器人 ' + mine.length + '（botAppId=' + String(bot.botAppId || '') + ' / appId=' + String(bot.appId || '').slice(0, 6) + '***）')
      const textKnown = mine.filter(function (r) { return String(r.type) === '0' || String(r.type) === '10007' })
      const k = textKnown[0] || mine[0]
      if (!k) { line('   known_channels 里也没有该机器人的子频道 → 无法核对（先到频道页「同步」）'); return }
      line('   改用库里记录的子频道：' + (k.name || '') + ' (' + k.id + ')')
      try {
        const r0 = await qq.getChannelMessages(k.id, 50)
        const l0 = (r0 && r0.list) || []
        line('③ GET /channels/' + k.id + '/messages?limit=50 → 成功，返回 ' + l0.length + ' 条')
        l0.slice(0, 8).forEach(function (m, i) {
          const emb = (m.embeds || []).map(function (e) { return e.title }).filter(Boolean).join(' | ')
          line('   [' + i + '] ' + (m.timestamp || '-') + ' bot=' + (m.bot ? '1' : '0') + ' content=' + JSON.stringify(String(m.content || '').slice(0, 40)) + (emb ? ' embed=' + JSON.stringify(emb.slice(0, 40)) : ''))
        })
        line('结论：核对按钮在本机可用（能读到子频道消息）。')
      } catch (e) {
        line('③ 读取失败：' + String((e && e.message) || e))
        line('结论：核对按钮在本机不可用；UI 会如实显示该错误码，不会假装没找到。')
        process.exitCode = 2
      }
      return
    }
    const gid = glist[0].id || glist[0].guild_id
    let chans = []
    try {
      const cl = await qq.getChannelList(gid)
      if (cl && cl.ok === false) line('   读子频道失败：' + (cl.error || ''))
      chans = (cl && cl.data) || []
    } catch (e) { line('读子频道列表失败：' + e.message) }
    line('② 该频道子频道数：' + chans.length)
    const textOnes = chans.filter(c => String(c.type) === '0' || String(c.type) === '10007')
    const pick = String(process.env.LIVE_CHANNEL || '').trim()
      ? chans.filter(c => String(c.id) === String(process.env.LIVE_CHANNEL))[0]
      : (textOnes[0] || chans[0])
    if (!pick) { line('   没有可读的子频道'); return }
    line('   读取子频道：' + (pick.name || '') + ' (' + pick.id + '，type=' + pick.type + ')')

    // ③ 真读最近消息（核对面板的底层调用）
    try {
      const r = await qq.getChannelMessages(pick.id, 50)
      const list = (r && r.list) || []
      line('③ GET /channels/' + pick.id + '/messages?limit=50 → 成功，返回 ' + list.length + ' 条')
      list.slice(0, 8).forEach(function (m, i) {
        const emb = (m.embeds || []).map(e => e.title).filter(Boolean).join(' | ')
        line('   [' + i + '] ' + (m.timestamp || '-') + ' bot=' + (m.bot ? '1' : '0') +
          ' content=' + JSON.stringify(String(m.content || '').slice(0, 40)) + (emb ? ' embed=' + JSON.stringify(emb.slice(0, 40)) : ''))
      })
      if (!list.length) line('   ⚠️ 0 条：可能该子频道确实没消息，或审核中的那条还没落地')
      line('结论：核对按钮在本机可用（能读到子频道消息）。')
    } catch (e) {
      line('③ 读取失败：' + String((e && e.message) || e))
      line('结论：核对按钮在本机不可用 —— 该接口多半需要私域机器人/额外权限；UI 会如实显示这条错误码，不会假装"没找到"。')
      process.exitCode = 2
    }
  })
}

main().catch(e => { console.error('脚本异常：', e && e.stack); process.exitCode = 1 })
  // Mongo 连接会一直挂住事件循环：显式收尾，脚本才有一条明确的退出码
  .then(() => { setTimeout(() => process.exit(process.exitCode || 0), 50) })
