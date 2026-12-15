/**
 * 只读探测：富媒体上传到底卡在哪一步（不发任何消息）
 * ------------------------------------------------------------------
 * 用途：定时推送能发图/音/视频，而会话内搜索直发失败 —— 先分清是
 *   「搜索没给可用 URL」还是「上传接口不收」还是「发消息接口不收」。
 *
 * 🚨 只做上传（srv_send_msg=false），绝不调用 /messages ⇒ 不会往任何人会话里发消息。
 * 🚨 只挑「真实机器人」：botAppId 纯数字 且 known_channels 有落库记录。
 *
 *   node scripts/probe-media-upload.js
 */
const path = require('path')
try { process.loadEnvFile(path.join(process.cwd(), 'server', '.env')) } catch (e) { /* 无 .env */ }
const db = require('../server/src/db')
const cred = require('../server/src/botCredential')
const qq = require('../server/src/qqClient')
const media = require('../server/src/actions/media')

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
  const coll = (n) => db.collection(n)
  const bot = await pickBot()
  if (!bot) { console.log('没有可用机器人凭据'); process.exit(1) }
  const botAppId = String(bot.botAppId || bot.appId || '')
  console.log('机器人：appId=' + bot.appId + ' botAppId=' + botAppId)

  const gate = await cred.resolve(coll, botAppId)
  if (!gate.ok) { console.log('凭据不可用：' + gate.err); process.exit(1) }

  // 取一个真实好友 openid（只读；上传到 /files 不会发消息）
  const peer = await coll('c2c_history').findOne(
    { botAppId, targetOpenid: { $nin: ['', null] } }, { sort: { _id: -1 } })
  const openid = String((peer && peer.targetOpenid) || '')
  console.log('取样好友 openid=' + (openid ? openid.slice(0, 8) + '…' : '（无）'))

  // 取一个真实群号
  const g = await coll('known_groups').findOne({ botAppId })
  const groupId = String((g && (g.groupOpenid || g.groupId || g.id)) || '')
  console.log('取样群 group=' + (groupId ? groupId.slice(0, 10) + '…' : '（无）'))

  console.log('\n── 搜索一张图（看返回的 URL 是否可直取）──')
  const r = await media.searchExternal('image', '早安', 1)
  const first = (r.list || [])[0] || {}
  console.log('搜索结果 ' + (r.list || []).length + ' 条；第一条：' + String(first.url || '').slice(0, 90))
  console.log('note: ' + String(r.note || '').slice(0, 120))

  console.log('\n── A. 直接把搜索结果 URL 交给上传接口（= 旧做法，让 QQ 自己下载）──')
  const show = (tag, up) => console.log('  ' + tag + ' → ' + (up && up.ok ? 'ok ' : 'NO ') + JSON.stringify(up && (up.data || up.error || up)).slice(0, 260))
  if (first.url) {
    const up = await cred.run(gate, () => qq.uploadC2cFile(openid, { fileType: 1, url: first.url }))
    show('A', up)
  }

  console.log('\n── B. 先把图取回本地转 base64 再上传（= 现在的做法）──')
  if (first.url) {
    const grab = await media._grabImage(first.url)
    if (!grab.ok) {
      console.log('  取回失败：' + grab.error)
    } else {
      console.log('  取回 ' + Math.round(grab.size / 1024) + 'KB ' + grab.type)
      const up2 = await cred.run(gate, () => qq.uploadC2cFile(openid, {
        fileType: 1, fileData: grab.fileData, fileName: 'probe.jpg'
      }))
      show('B', up2)
    }
  }

  console.log('\n── C. 群聊：同一张图走 /v2/groups/{gid}/files ──')
  if (groupId && first.url) {
    const grab = await media._grabImage(first.url)
    if (grab.ok) {
      const up3 = await cred.run(gate, () => qq.sendUrlMedia('group', groupId, first.url, 1, false, grab.fileData))
      show('C', up3)
    }
  }

  console.log('\n── D. 音频（点歌）链路 ──')
  try {
    const cands = await media.searchSongCandidates('起风了', 3)
    const s = (cands && cands.list && cands.list[0]) || (Array.isArray(cands) ? cands[0] : null)
    console.log('  候选：' + (s ? String(s.title || s.name || '') + ' / ' + String(s.singer || s.artist || '') : '（无）'))
    if (s) {
      const st = await media.getSongStream(s.songId || s.id || s.mid || s.url)
      console.log('  取流：' + (st && st.ok ? 'ok ' + Math.round((st.size || 0) / 1024) + 'KB ' + String(st.mime || '') : 'NO ' + ((st && st.error) || '未知')))
    }
  } catch (e) { console.log('  音频探测异常：' + e.message) }

  await db.close && await db.close()
  process.exit(0)
}

main().catch(e => { console.log('ERR ' + (e && e.stack || e)); process.exit(1) })
