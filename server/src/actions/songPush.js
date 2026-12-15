/**
 * 点歌队列消费（每分钟一首）—— 把 song_queue 里排到的歌真推送到群里。
 *
 * 为什么需要：卡片文案一直承诺「选中后自动排队，机器人约每 1 分钟推送一首」，
 * 但桌面端此前**没有任何消费方**：队列只增不减，点完永远收不到歌（前端承诺 = 假话）。
 *
 * 推送形态与小程序 2026-10-21 定稿一致：**不发音频文件**，发「封面 + 歌名 + ▶ 播放按钮」卡片。
 *   · 音源（web-music-api）只给 songId / cover / duration，不给播放直链；
 *   · 播放入口只认 QQ音乐按「歌名 + 歌手」真命中的 songmid（media.resolveQQMusicUrl），
 *     拿不到就**不挂按钮**，绝不用搜索页凑死链。
 *
 * 安全边界：
 *   · 只消费「有群目标 + 2 小时内入队」的歌 —— 历史测试残留（无 groupId / 很旧）不会被翻出来乱推；
 *   · 每目标 55 秒最多一首；同一目标上一首标 done，队列顺序不跳；
 *   · 发送失败写 pushTries，连续 3 次才标 failed，绝不无限每分钟外呼；
 *   · 缺凭据 / MOCK ⇒ 一律不算成功。
 */

const QUEUE_COLL = 'song_queue'
const STATE_COLL = 'song_push_state'
const MIN_GAP_MS = 55 * 1000
const FRESH_MS = 2 * 3600 * 1000
const MAX_FAIL = 3

function num(v, d) {
  if (v === null || v === undefined || v === '') return d === undefined ? 0 : d
  const n = Number(v)
  return isFinite(n) ? n : (d === undefined ? 0 : d)
}
function str(v) { return String(v == null ? '' : v).trim() }
function tOf(v) {
  const t = new Date(v == null ? 0 : v).getTime()
  return isFinite(t) ? t : 0
}

function buildCard(row, remain, playUrl) {
  const subCard = require('../subCard')
  const title = str(row.title)
  const singer = str(row.singer)
  const who = str(row.nick)
  const head = '🎵 正在播放'
  // 歌名本身可能带《》，避免《《…》》
  const name = (/^《/.test(title) ? title : ('《' + title + '》')) + (singer ? ' - ' + singer : '')
  const meta = [who ? '点歌 · ' + who : '点歌', remain > 0 ? ('队列还有 ' + remain + ' 首') : '这是最后一首'].join(' · ')
  const coverMd = subCard.imgMd(str(row.cover), '封面', 300, 300)
  // 链接只走键盘按钮（正文出现裸链会被 QQ 染成一整条蓝色 URL）；拿不到 songmid 就不挂按钮。
  const card = subCard.cardGeneric({
    head: head, title: name, coverMd: coverMd, meta: meta,
    url: str(playUrl), buttonLabel: '▶ 播放音乐'
  })
  // cardGeneric 的时间行是订阅口径（🕒）；点歌这里语义是「谁点的 / 还剩几首」，换成 🎵
  card.markdown = String(card.markdown || '').replace('🕒 ', '🎵 ')
  if (card.c2cMarkdown) card.c2cMarkdown = String(card.c2cMarkdown).replace('🕒 ', '🎵 ')
  return card
}

/**
 * 消费一轮。coll 为 (name) => collection，与 actions 约定一致。
 * 返回 { pushed, skipped, failed, details }
 */
async function scanDue(coll, opts) {
  const o = opts || {}
  const now = Number(o.now) || Date.now()
  const out = { pushed: 0, skipped: 0, failed: 0, details: [] }

  let rows = []
  try { rows = await coll(QUEUE_COLL).find({ status: 'queued' }).toArray() } catch (e) {
    return Object.assign(out, { error: String((e && e.message) || e) })
  }
  // 只认「有目标 + 新鲜」的队列行
  const usable = rows.filter(function (r) {
    if (!r) return false
    const gid = str(r.groupId)
    if (!gid) return false
    const at = tOf(r.createdAt)
    return at > 0 && (now - at) <= FRESH_MS
  })
  if (!usable.length) return out

  // 按「目标」分组，组内按 pos 排队
  const groups = {}
  for (const r of usable) {
    const tt = str(r.targetType) === 'c2c' ? 'c2c' : 'group'
    const key = str(r.botAppId) + '|' + str(r.ownerUserId) + '|' + tt + '|' + str(r.groupId)
    if (!groups[key]) groups[key] = { key: key, botAppId: str(r.botAppId), ownerUserId: str(r.ownerUserId), targetType: tt, groupId: str(r.groupId), rows: [] }
    groups[key].rows.push(r)
  }

  const qq = require('../qqClient')
  const botCred = require('../botCredential')
  const media = require('./media')

  for (const key of Object.keys(groups)) {
    const g = groups[key]
    g.rows.sort(function (a, b) { return num(a.pos, 0) - num(b.pos, 0) || tOf(a.createdAt) - tOf(b.createdAt) })

    // 节流：同一目标 55 秒最多一首
    let st = null
    try { st = await coll(STATE_COLL).findOne({ _id: 'sps_' + key }) } catch (e) { st = null }
    const last = tOf(st && st.lastPushAt)
    if (last && (now - last) < MIN_GAP_MS) { out.skipped++; continue }

    const pick = g.rows[0]
    const remain = g.rows.length - 1

    if (o.dryRun) {
      out.details.push({ key: key, title: str(pick.title), dryRun: true })
      continue
    }

    // 上一首「播放中」→ done（一首一分钟），再把这首标 playing
    try {
      await coll(QUEUE_COLL).updateMany(
        { ownerUserId: g.ownerUserId, botAppId: g.botAppId, groupId: g.groupId, status: 'playing' },
        { $set: { status: 'done', playedAt: new Date(now) } }
      )
      await coll(QUEUE_COLL).updateOne({ _id: pick._id }, { $set: { status: 'playing', startedAt: new Date(now) } })
    } catch (e) { /* 状态流转失败不阻断推送，下一轮会再试 */ }

    // 播放入口：只认 QQ音乐真命中的 songmid
    let playUrl = ''
    try { playUrl = str(await media.resolveQQMusicUrl(str(pick.title), str(pick.singer), 2000)) } catch (e) { playUrl = '' }
    const card = buildCard(pick, remain, playUrl)

    let sent = null
    try {
      const gate = await botCred.resolve(coll, g.botAppId)
      const wrapped = await botCred.run(gate, async function () {
        if (g.targetType === 'c2c') {
          // 单聊接口不认 keyboard：链接改走 markdown 超链接（cardGeneric 已备好 c2cMarkdown）
          return await qq.sendC2cMessage(g.groupId, card.c2cMarkdown || card.markdown, 'markdown')
        }
        return await qq.sendGroupMessage(g.groupId, { markdown: card.markdown, keyboard: card.keyboard || null })
      })
      sent = wrapped && wrapped.ok ? wrapped.value : { ok: false, configured: false, error: wrapped && wrapped.err }
    } catch (e) {
      sent = { ok: false, error: String((e && e.message) || e) }
    }

    const good = !!(sent && sent.ok && sent.configured !== false && !sent.error)
    if (good) {
      out.pushed++
      out.details.push({ key: key, title: str(pick.title), ok: true })
      // 🚨 发出去的歌卡必须同步留档：桌面「消息」页只读本地库，官方无历史拉取接口。
      //    正文/键盘取真正下发的那一份（群用 markdown + keyboard，单聊用 c2cMarkdown）。
      try {
        const pr = require('../pushRecord')
        const sd = (sent && sent.data) || {}
        await pr.recordPushOut({
          coll, botAppId: g.botAppId, ownerUserId: g.ownerUserId,
          targetType: g.targetType, targetId: g.groupId,
          body: g.targetType === 'c2c' ? (card.c2cMarkdown || card.markdown) : card.markdown,
          keyboard: g.targetType === 'c2c' ? null : (card.keyboard || null),
          mode: 'card', msgId: String(sd.message_id || sd.messageId || ''), url: str(playUrl),
        })
      } catch (e) { /* 留档失败不影响本首已发出去 */ }
      try {
        await coll(QUEUE_COLL).updateOne({ _id: pick._id }, { $set: { pushedAt: new Date(now), pushError: '' } })
        await coll(STATE_COLL).updateOne(
          { _id: 'sps_' + key },
          { $set: { ownerUserId: g.ownerUserId, botAppId: g.botAppId, groupId: g.groupId, lastPushAt: new Date(now) } },
          { upsert: true }
        )
      } catch (e) { /* 状态写失败不影响本首已发出去 */ }
    } else {
      out.failed++
      const err = str(sent && (sent.error || sent.note || sent.message)) || '发送未成功'
      out.details.push({ key: key, title: str(pick.title), ok: false, error: err })
      // 回滚成 queued 并记账，连续 3 次才放弃，避免每分钟外呼打爆接口
      const tries = num(pick.pushTries, 0) + 1
      try {
        await coll(QUEUE_COLL).updateOne({ _id: pick._id }, {
          $set: {
            status: tries >= MAX_FAIL ? 'failed' : 'queued',
            pushTries: tries, pushError: err.slice(0, 200)
          }
        })
      } catch (e) { /* ignore */ }
    }
  }
  return out
}

module.exports = { QUEUE_COLL, STATE_COLL, MIN_GAP_MS, FRESH_MS, MAX_FAIL, buildCard, scanDue }
