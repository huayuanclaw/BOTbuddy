'use strict'
// 频道成员头像「只读核对」真机联调（2026-12-09）
//
// 背景：消息页「频道私信」的成员列表头像全是灰圆 —— 需要判断到底是
//   ① member_list 压根不返回 avatar（只有 get_member 详情才给）；
//   ② 返回了 avatar 但 URL 加载不了（域名/防盗链/协议）；
//   ③ 成员本身没设头像（avatar 空串，应回退首字占位）。
// 本脚本只读：只调 listMembers / getMember，绝不发送任何消息，也不打印 secret。
//
// 跑法：cd E:/Desktop/BOTbuddy && node scripts/live-check-channel-members.js
// 可选环境变量：LIVE_APPID（指定机器人）、LIVE_GUILD（指定频道）

const path = require('path')
const ROOT = path.join(__dirname, '..')
if (typeof process.loadEnvFile === 'function') {
  try { process.loadEnvFile(path.join(ROOT, 'server', '.env')) } catch (e) { /* 凭据可能在库里 */ }
}

const db = require(path.join(ROOT, 'server/src/db'))
const qq = require(path.join(ROOT, 'server/src/qqClient'))
const channelApi = require(path.join(ROOT, 'server/src/channelApi'))

function line(s) { process.stdout.write(s + '\n') }

// 官方接口偶发长时间不响应：每个网络调用都套 25s 超时，避免整个脚本被外部杀掉后丢日志
function withTimeout(p, ms, tag) {
  return Promise.race([
    p,
    new Promise((_, rej) => setTimeout(() => rej(new Error((tag || '调用') + ' 超时 ' + ms + 'ms')), ms))
  ])
}

// 选机器人：4 个凭据行里只有一个是「桌面端正在用的」。
// 判据 = 它的 appId / botAppId 在 known_channels 里有落库记录（channel/sync 用 user.botAppId 写）。
async function pickBot(coll) {
  const want = String(process.env.LIVE_APPID || '').trim()
  const rows = await coll('user_bots').find({}).toArray().catch(() => [])
  const known = await coll('known_channels').find({}).toArray().catch(() => [])
  const knownIds = new Set(known.map(r => String((r && r.botAppId) || '')).filter(Boolean))
  const good = rows.filter(r => r && r.appId && (r.appSecret || r.secret))
  if (!good.length) return null
  if (want) return good.filter(r => String(r.appId) === want)[0] || null
  // 演示行（botAppId=bot_demo_*）也 active，但调官方必然 100007，必须排在真实机器人后面
  const score = r => (/^\d{5,}$/.test(String(r.botAppId || '')) ? 2 : 0)
    + (knownIds.has(String(r.appId || '')) || knownIds.has(String(r.botAppId || '')) ? 2 : 0)
    + (r.isActive || r.active ? 1 : 0)
  return good.slice().sort((a, b) => score(b) - score(a))[0]
}

// 只探测 URL 可达性：HEAD 不行再 GET Range 前 64 字节，绝不下载整图
async function probe(url) {
  const u = String(url || '')
  if (!u) return '空地址'
  try {
    let r = await fetch(u, { method: 'HEAD', signal: AbortSignal.timeout(10000) })
    if (r.status === 405 || r.status === 403) r = await fetch(u, { headers: { Range: 'bytes=0-63' }, signal: AbortSignal.timeout(10000) })
    const ct = r.headers.get('content-type') || ''
    return 'HTTP ' + r.status + ' · ' + ct
  } catch (e) {
    return '请求失败：' + String((e && e.message) || e)
  }
}

async function main() {
  await db.connect()
  const coll = name => db.collection(name)
  const bot = await pickBot(coll)
  if (!bot) { line('未在 user_bots 找到带 AppID/AppSecret 的机器人 → 无法真调（fail-closed）'); process.exitCode = 1; return }
  line('机器人 appId=' + String(bot.appId).slice(0, 6) + '***（secret 长度 ' + String(bot.appSecret || bot.secret || '').length + '，不打印）')

  await qq.withBotCredential({ appId: bot.appId, secret: bot.appSecret || bot.secret }, async () => {
    // 挑频道：优先环境变量 → 库里 known_channels 的 guild 行
    let gid = String(process.env.LIVE_GUILD || '').trim()
    if (!gid) {
      const known = await coll('known_channels').find({}).toArray().catch(() => [])
      // 归属键两套：落库用 user.botAppId，凭据行用 appId —— 两者都要认，否则会「0 条」误判
      const ids = [String(bot.appId || ''), String(bot.botAppId || '')].filter(Boolean)
      let mine = known.filter(r => r && r.id && ids.indexOf(String(r.botAppId || '')) >= 0)
      if (!mine.length) mine = known.filter(r => r && r.id)
      const guildRow = mine.filter(r => String(r.type) === 'guild')[0]
      gid = guildRow ? String(guildRow.id) : (mine[0] ? String(mine[0].guildId || mine[0].id) : '')
      line('库里 known_channels：总 ' + known.length + ' 条，匹配 ' + mine.length + ' 条，选中频道 ' + (guildRow ? (guildRow.name || gid) : gid))
    }
    if (!gid) { line('没有可用频道 → 先到「频道管理」同步一次'); process.exitCode = 2; return }

    // ① 列表接口原样
    let arr = []
    try {
      arr = await withTimeout(channelApi.listMembers(gid, '', 5), 25000, 'member_list')
      line('① GET /guilds/' + gid + '/members?limit=5 → 返回 ' + (Array.isArray(arr) ? arr.length : 0) + ' 人')
      const raw = (Array.isArray(arr) ? arr : []).slice(0, 3)
      raw.forEach(function (m, i) {
        const u = (m && m.user) || {}
        line('   [' + i + '] 原始 keys=' + Object.keys(m || {}).join(',') + ' | user.keys=' + Object.keys(u).join(','))
        line('        id=' + String(u.id || '').slice(0, 10) + '*** username=' + JSON.stringify(String(u.username || '')) +
          ' nick=' + JSON.stringify(String(m.nick || '')) +
          ' avatar=' + JSON.stringify(String(u.avatar || '')))
      })
      if (!raw.length) line('   ⚠️ 0 人：可能无成员读取权限（仅私域）')
    } catch (e) {
      line('① 列表读取失败：' + String((e && e.message) || e))
      process.exitCode = 2
      return
    }

    const list = Array.isArray(arr) ? arr : []
    const withAvatar = list.filter(m => m && m.user && m.user.avatar)
    line('② 列表中带 avatar 的人数：' + withAvatar.length + ' / ' + list.length)

    // ② 详情接口对比（用户给的正是 get_member 文档）
    if (list[0] && list[0].user && list[0].user.id) {
      try {
        const one = await withTimeout(channelApi.getMember(gid, String(list[0].user.id)), 25000, 'get_member')
        const u = (one && one.user) || {}
        line('③ GET /guilds/' + gid + '/members/{user_id} → avatar=' + JSON.stringify(String(u.avatar || '')))
        line('   列表 vs 详情 avatar 是否一致：' + (String((list[0].user || {}).avatar || '') === String(u.avatar || '') ? '一致' : '不一致'))
      } catch (e) {
        line('③ 详情读取失败：' + String((e && e.message) || e))
      }
    }

    // ③ 头像 URL 可达性（决定前端是「加载失败」还是「本就没图」）
    const probes = withAvatar.slice(0, 3)
    if (!probes.length) {
      line('④ 无需探测：列表没有返回任何 avatar 地址')
    } else {
      for (let i = 0; i < probes.length; i++) {
        const u = probes[i].user.avatar
        line('④ 头像[' + i + '] ' + u)
        line('   可达性：' + await probe(u))
      }
    }
    line('结论：' + (withAvatar.length
      ? '列表接口返回 avatar → 前端应能显示；若仍灰圆则是加载/渲染问题'
      : '列表接口不返回 avatar → 头像只能逐个调详情接口（get_member）补，或回退首字占位'))
  })
}

main().catch(e => { console.error('脚本异常：', e && e.stack); process.exitCode = 1 })
