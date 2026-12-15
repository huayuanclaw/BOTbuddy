// 统一积分回复卡 pointsReply（2026-11-19）：QQ 端「签到 / 我的积分 / 积分榜 / 积分说明」真数据接管。
// 位置约定与 songCard 相同：排在 ① 模板链之后，只接管「无回复 / 内置默认文案」——
// 用户自定义口令一律优先，绝不抢软件里能改的内容。
// 签到直接复用 checkin/* 真实现（连签/宝箱/成就 + 统一钱包入账），绝不另开假账。
// 私聊（c2c）也能签到（2026-11-19）：以 c2c_<openid> 为独立 scope，与群签到数据隔离；
// 签到卡追加花园资产行（金币/水滴/花园等级），读本机花园 localRuntime 真状态。
const hub = require('./pointsHub')
const localRuntime = require('./localRuntime')

function num(v, d) { return hub.num(v, d) }
function btn(label, data, enter) {
  return {
    id: 'pb_' + Math.random().toString(36).slice(2, 8),
    render_data: { label: label, visited_label: label },
    action: { type: 2, permission: { type: 2 }, data: data, reply: true,
      enter: enter !== false, unsupport_tips: '请升级QQ客户端' },
  }
}
function keyboard(rows) {
  return { content: { rows: rows.map(function (r) { return { buttons: r } }) } }
}

// 口令意图：整串匹配，绝不前缀误伤（铁律：/整串/，前缀匹配会劫持自然语言）
function intentOf(text) {
  const t = String(text || '').trim()
  if (!t) return null
  if (/^(?:每日签到|群签到|签到)$/.test(t)) return { kind: 'checkin' }
  if (/^(?:我的积分|查积分|积分余额|💰\s*我的积分)$/.test(t)) return { kind: 'balance' }
  if (/^(?:积分榜|积分排行|🏆\s*积分排行)$/.test(t)) return { kind: 'rank' }
  if (/^(?:积分说明|积分规则|📖\s*积分说明)$/.test(t)) return { kind: 'help' }
  return null
}

function fmtTs(ts) {
  if (!ts) return ''
  const d = new Date(ts + 8 * 3600 * 1000)
  const p = function (n) { return String(n).padStart(2, '0') }
  return (d.getUTCMonth() + 1) + '-' + p(d.getUTCDate())
}

// 花园资产行（2026-11-19）：签到卡顺带显示花园钱包（金币/水滴/花园等级）。
// 数据与本机花园游戏同源同库（localRuntime · garden_runtime_state，按 botAppId+openid 隔离）；
// 从没玩过花园的用户读到的是初始资产（💧20 / 🪙50 / Lv.1），是真实默认值不是编造。
// 任何异常都降级为空串：花园故障绝不阻断签到本身。
async function gardenAssetsLine(coll, ctx) {
  try {
    if (!coll || !ctx || !String(ctx.openid || '') || !String(ctx.botAppId || '')) return ''
    const s = await localRuntime.loadState(coll, { botAppId: ctx.botAppId, openid: ctx.openid })
    const w = (s && s.wallet) || {}
    const p = (s && s.profile) || {}
    return '\n🌸 花园资产：🪙 金币 ' + num(w.gold, 0) + ' · 💧 水滴 ' + num(w.droplet, 0) +
      ' · 🌱 花园等级 Lv.' + num(p.level, 1)
  } catch (e) { return '' }
}

async function balanceCard(coll, ctx) {
  const uid = String(ctx.openid || '')
  const bal = await hub.balance(coll, ctx.botAppId, uid)
  const rows = await hub.history(coll, ctx.botAppId, uid, 5)
  const costs = await hub.getCosts(coll, ctx.botAppId)
  const lines = ['⭐ **我的积分**', '', '当前余额：**' + bal + ' 分**', '']
  if (rows.length) {
    lines.push('📜 最近记录：')
    for (const r of rows.slice(0, 3)) {
      lines.push('• ' + (r.delta >= 0 ? '+' : '') + r.delta + ' ' + r.reason + '（' + (fmtTs(r.ts) || '刚发生') + '）')
    }
  } else {
    lines.push('（还没有积分记录，发「签到」赚第一笔！）')
  }
  lines.push('', '💡 赚积分：每日签到 / 群签到 / 官方广告奖励；花积分：点歌 ' + costs.song_pick +
    ' · 宠物投喂 ' + costs.pet_feed + ' · 订阅 ' + costs.subscribe_add + '（发「积分说明」看全部）')
  return {
    content: lines.join('\n'),
    keyboard: keyboard([
      [btn('✅ 每日签到', '签到'), btn('🏆 积分排行', '积分榜')],
      [btn('📖 积分说明', '积分说明'), btn('⬅️ 返回主菜单', '菜单', false)],
    ]),
    source: 'points_card',
  }
}

async function rankCard(coll, ctx) {
  const top = await hub.rank(coll, ctx.botAppId, 10)
  const lines = ['🏆 **积分排行**（全服 TOP ' + Math.max(top.length, 1) + '）', '']
  if (top.length) {
    const medal = ['🥇', '🥈', '🥉']
    for (const r of top) {
      lines.push((medal[r.rank - 1] || r.rank + '.') + ' ' + (r.nickname || r.userId) + '　' + r.points + ' 分')
    }
  } else {
    lines.push('（还没有人攒下积分，发「签到」抢第一！）')
  }
  lines.push('', '💡 发「签到」每日赚积分，连续签到有加成')
  return {
    content: lines.join('\n'),
    keyboard: keyboard([
      [btn('💰 我的积分', '我的积分'), btn('✅ 每日签到', '签到')],
      [btn('⬅️ 返回主菜单', '菜单', false)],
    ]),
    source: 'points_card',
  }
}

async function helpCard(coll, ctx) {
  const costs = await hub.getCosts(coll, ctx.botAppId)
  const lines = ['📖 **积分说明**', '',
    '⭐ 一个账号一份积分，跨群通用。', '',
    '✅ 怎么赚：',
    '• 每日签到：基础 ' + 10 + ' 分起步，连续越多加成越多（群配置决定）',
    '• 官方广告奖励：每次 +' + costs.ad_reward + ' 分（走官方广告组件）', '',
    '💸 怎么花（管理员可在后台调整）：',
    '• 点歌入队：' + costs.song_pick + ' 分 / 首',
    '• 宠物：投喂 ' + costs.pet_feed + ' · 安抚 ' + costs.pet_soothe + ' · 玩耍 ' + costs.pet_play +
      ' · 换种类 ' + costs.pet_species + ' · 改名 ' + costs.pet_rename,
    '• 群成员自助订阅：' + costs.subscribe_add + ' 分 / 条', '',
    '💡 余额不足时功能会如实拒绝，先「签到」攒一攒～']
  return {
    content: lines.join('\n'),
    keyboard: keyboard([
      [btn('✅ 每日签到', '签到'), btn('💰 我的积分', '我的积分'), btn('🏆 积分排行', '积分榜')],
      [btn('⬅️ 返回主菜单', '菜单', false)],
    ]),
    source: 'points_card',
  }
}

// 签到：复用 checkin/* 真实现（不重算连签 / 不另开账本）
// 私聊（c2c）也能签到：groupId 为空时以 c2c_<openid> 作独立签到 scope，
// 与群签到数据完全隔离（连签/宝箱/排行互不污染）；群聊口径一字不变。
async function doCheckin(coll, ctx) {
  const actions = require('./actions')
  const uid = String(ctx.openid || '')
  const gid = String(ctx.groupId || '')
  if (!gid && !uid) {
    return { content: '⚠️ 无法定位会话与用户，暂不支持签到。', source: 'points_card' }
  }
  const scope = gid || ('c2c_' + uid)
  const res = await actions.dispatch('checkin/do', {
    user: { uid: ctx.ownerUserId, botAppId: ctx.botAppId },
    payload: { groupId: scope, userId: uid, nickname: String(ctx.nick || '') },
    coll: coll,
  })
  const gLine = await gardenAssetsLine(coll, ctx)
  if (!res || !res.ok) {
    // 已签过 / 功能关闭等情形也带上花园资产，口径与成功卡一致
    return {
      content: '⚠️ ' + ((res && res.message) || '签到失败，请稍后再试') + gLine,
      keyboard: keyboard([[btn('💰 我的积分', '我的积分'), btn('⬅️ 返回主菜单', '菜单', false)]]),
      source: 'points_card',
    }
  }
  return {
    content: String(res.data && res.data.message || '✅ 签到成功！') + gLine,
    keyboard: keyboard([
      [btn('💰 我的积分', '我的积分'), btn('🏆 积分排行', '积分榜')],
      [btn('⬅️ 返回主菜单', '菜单', false)],
    ]),
    source: 'points_card',
  }
}

async function resolve(db, text, ctx) {
  const it = intentOf(text)
  if (!it) return null
  if (!db || typeof db.collection !== 'function') return null
  const c = ctx || {}
  if (!c.botAppId) return null   // 没有 bot 归属就不动账
  const coll = function (n) { return db.collection(n) }
  try {
    if (it.kind === 'balance') return await balanceCard(coll, c)
    if (it.kind === 'rank') return await rankCard(coll, c)
    if (it.kind === 'help') return await helpCard(coll, c)
    if (it.kind === 'checkin') return await doCheckin(coll, c)
  } catch (e) {
    return { content: '⚠️ 积分服务暂时不可用：' + String((e && e.message) || e), source: 'points_card' }
  }
  return null
}

module.exports = { intentOf, resolve }
