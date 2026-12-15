/**
 * 只读核对：好友列表是否真的「全部用户」+ 官方用户资料能否拉到真值
 * ------------------------------------------------------------------
 * 用途：不启动桌面端、不动任何业务数据，直接拿真库跑 c2c/peers 与 c2c/refresh_profiles。
 *   node scripts/live-check-c2c-peers.js            # 只跑 c2c/peers（不联网）
 *   node scripts/live-check-c2c-peers.js --profile  # 额外对 1 个好友拉一次官方资料（会写本地缓存）
 *
 * 🚨 只挑「真实机器人」：判据 = botAppId 纯数字 且 known_channels 有落库记录
 *    （isActive 会把演示行 bot_demo_1 选出来，调官方必 100007）。
 */
const path = require('path')
try { process.loadEnvFile(path.join(process.cwd(), 'server', '.env')) } catch (e) { /* 无 .env 用默认 */ }
const db = require('../server/src/db')
const c2c = require('../server/src/actions/c2c')

const withProfile = process.argv.includes('--profile')

async function pickBot() {
  const bots = await db.collection('user_bots').find({}).toArray()
  const known = await db.collection('known_channels').find({}).toArray().catch(() => [])
  const knownIds = new Set(known.map(r => String((r && r.botAppId) || '')).filter(Boolean))
  const good = bots.filter(b => b && b.appId && (b.appSecret || b.secret))
  const score = b => (/^\d{5,}$/.test(String(b.botAppId || '')) ? 2 : 0)
    + (knownIds.has(String(b.appId || '')) || knownIds.has(String(b.botAppId || '')) ? 2 : 0)
    + (b.isActive || b.active ? 1 : 0)
  return good.slice().sort((a, b) => score(b) - score(a))[0] || null
}

async function main() {
  await db.connect()
  const handlers = {}
  c2c.regAll((n, fn) => { handlers[n] = fn })
  const bot = await pickBot()
  if (!bot) { console.log('没有可用机器人凭据'); process.exit(1) }
  const owner = String(bot.ownerUserId || '')
  const botAppId = String(bot.botAppId || bot.appId || '')
  console.log('机器人：appId=' + bot.appId + ' botAppId=' + botAppId + ' owner=' + owner)
  const user = { uid: owner, botAppId }
  const coll = (n) => db.collection(n)

  const r = await handlers['c2c/peers']({ user, payload: {}, coll })
  const d = (r && r.data) || {}
  console.log('\n── c2c/peers ──')
  console.log('好友总数 total=' + d.total + '，返回 ' + ((d.list || []).length) + ' 个，待补官方资料 ' + d.needProfile)
  ;(d.list || []).forEach((p, i) => {
    console.log(
      String(i + 1).padStart(2) + '. ' + String(p.name || '(无真名)').slice(0, 18).padEnd(20)
      + ' 尾号 ' + String(p.openid).slice(-6)
      + ' 消息 ' + String(p.msgCount).padStart(4)
      + ' 未读 ' + p.unread
      + ' 被动 ' + (p.passive ? 'Y' : 'N')
      + ' 官方 ' + (p.profileAt ? '已同步' : '未同步')
      + ' 主动推送 ' + (p.allowProactiveMsg === null ? '未知' : (p.allowProactiveMsg ? '是' : '否'))
      + ' | ' + String(p.preview || '').slice(0, 24)
    )
  })

  // 对照：旧实现（最近 100 条消息里出现过的人）有多少个 —— 用来证明「不是同一个数」
  const rows = await db.collection('c2c_history').find({ ownerUserId: owner, botAppId }).toArray()
  const t = x => new Date(x.sendTime || x.receiveTime || x._createTime || 0).getTime()
  rows.sort((a, b) => t(b) - t(a))
  const oldSet = new Set()
  for (const x of rows.slice(0, 100)) {
    const o = String(x.targetOpenid || x.fromOpenid || '')
    if (o) oldSet.add(o)
  }
  console.log('\n对照：旧实现（最近 100 条）只能看到 ' + oldSet.size + ' 个，现实现 ' + (d.total || 0) + ' 个')

  if (withProfile) {
    const target = (d.list || []).find(p => !p.profileAt) || (d.list || [])[0]
    if (!target) { console.log('\n没有好友可拉资料'); process.exit(0) }
    console.log('\n── c2c/refresh_profiles（只拉 1 个）──')
    console.log('目标：' + String(target.name || '(无真名)') + ' 尾号 ' + String(target.openid).slice(-6))
    const pr = await handlers['c2c/refresh_profiles']({
      user, payload: { openids: [target.openid], force: true, limit: 1 }, coll
    })
    console.log(JSON.stringify((pr && pr.data) || pr, null, 2))
    const after = await handlers['c2c/peers']({ user, payload: {}, coll })
    const hit = ((after && after.data && after.data.list) || []).find(x => x.openid === target.openid)
    console.log('拉完后该好友：name=' + (hit && hit.name) + ' avatar=' + String((hit && hit.avatar) || '').slice(0, 56)
      + ' allowProactiveMsg=' + (hit && hit.allowProactiveMsg))
  }
  process.exit(0)
}

main().catch(e => { console.error('ERR', (e && e.stack) || e); process.exit(1) })
