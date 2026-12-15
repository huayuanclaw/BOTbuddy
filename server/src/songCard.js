/**
 * 点歌（music）交互卡 —— 真搜索 → 候选序号按钮 → 点序号入队 → 队列 / 切歌 / 取消 / 榜单
 *
 * 背景（主人 2026-11-17 截图 + 小程序 pages/music/index/index.js）：
 *   QQ 里发「点歌 猫和老鼠」只回一段纯文本歌单（1. xxx - xxx (0:25)），**下面没有按钮**，
 *   用户只能干看着，点歌流程直接断在这；小程序那边是「搜索 → 点候选 → 入队 → 看队列」的闭环。
 *
 * 本模块职责（全部真数据，绝不编造）：
 *   1. 搜索走 server/src/actions/media.js 的 searchExternal('audio')（web-music-api：
 *      netease / kuwo / migu 真实结果，带歌手 / 时长 / songId / 封面）；
 *   2. 候选卡：每页 9 首（3 列 × 3 行）+ 翻页行，按钮 data = 「选歌 N」，选中即入队；
 *   3. 队列卡：真读写 song_queue（与 grouptool 的 handleSong 同一集合 / 同一 scope），
 *      支持切歌 / 取消自己点的 / 清空 / 点歌榜；
 *   4. 候选列表缓存进 song_search_cache（30 分钟），过期如实提示重搜，绝不拿旧序号误导。
 *
 * 铁律：搜不到 / 音源只回演示数据 / 没有 bot 归属 ⇒ 如实说明并给出口，绝不假装成功。
 */

const QUEUE_COLL = 'song_queue'
const CACHE_COLL = 'song_search_cache'
const hub = require('./pointsHub')   // 统一积分钱包：点歌入队扣费（2026-11-19）
const PICK_PAGE = 9          // 3 列 × 3 行（QQ 键盘单行上限 3 钮，见 keyboard.js）
const PICK_COLS = 3
const QUEUE_PAGE = 8
const CACHE_TTL_MS = 30 * 60 * 1000
const QUEUE_LIMIT = 20
const MAX_PICK_TOTAL = 27    // 最多 3 页，再多也没人翻
const MAX_KEYWORD = 40

// ── 小工具 ────────────────────────────────────────────────
function num(v, d) {
  if (v === null || v === undefined || v === '') return d === undefined ? 0 : d
  const n = Number(v)
  return isFinite(n) ? n : (d === undefined ? 0 : d)
}
function str(v) { return String(v == null ? '' : v).trim() }
function fmtDur(sec) {
  const s = Math.max(0, Math.round(num(sec, 0)))
  if (!s) return ''
  const m = Math.floor(s / 60), q = s % 60
  return m + ':' + String(q).padStart(2, '0')
}
function norm(s) { return String(s || '').replace(/[\s\-_.·、,，。()（）\[\]【】《》'"!?！？]/g, '').toLowerCase() }
// 歌名本身可能就带《》（如「《稻香》童声」），再套一层会变成《《稻香》童声》
function quote(t) {
  const x = str(t)
  // 已经整体被书名号包住就不再套一层；只带内部书名号（《稻香》童声）也保持原样，绝不删字
  return /^《/.test(x) ? x : ('《' + x + '》')
}
function btn(label, data) {
  return {
    // id 必须给：缺 id 的指令按钮在 QQ 客户端会退化成「只把文本填进输入框」，
    // 点了不发送（2026-11-17 事故）。这里留空，由 keyboard() 统一按位置编号。
    render_data: { label: label, visited_label: label, style: 1 },
    action: { type: 2, permission: { type: 2 }, unsupport_tips: '请更新QQ版本以使用此功能', data: data, enter: true, reply: false }
  }
}
// 填框按钮（主人 2026-11-17 明确要求）：点「🎵 点歌」**不要**直接把「点歌」发出去，
// 只把 `点歌 ` 前缀填进输入框，等用户补完歌名自己发送。与项目既有 kbFill / `查新闻 ` /
// `订阅 ` 同约定：enter:false + data 尾随空格。前缀写死在函数里，调用方不可能漏掉空格。
function fillBtn(label) {
  const b = btn(label, '点歌 ')
  b.action.enter = false
  return b
}
function keyboard(rows) {
  let seq = 0
  return {
    content: {
      rows: rows.map(function (bs) {
        return {
          buttons: bs.map(function (b) {
            seq += 1
            if (!b.id) b.id = 'sk_' + seq
            return b
          })
        }
      })
    }
  }
}

// ── 口令识别（整串匹配，绝不误伤「菜单 互动娱乐」「真心话 历史」这类）──
function intentOf(text) {
  const raw = str(text)
  if (!raw) return null
  // 群里入站文本可能带 <@!xxx> 前缀
  const t = raw.replace(/^<@!?[0-9A-Za-z]+>\s*/, '').replace(/\s+/g, ' ').trim()
  if (!t) return null

  if (/^(点歌说明|怎么点歌|点歌帮助)$/.test(t)) return { kind: 'help' }
  if (/^点歌$/.test(t)) return { kind: 'help' }
  // 「点歌榜」必须在「点歌 <歌名>」之前判定，否则会被当成搜「榜」
  if (/^(点歌榜|点歌排行|点歌排行榜)$/.test(t)) return { kind: 'rank' }

  let m = t.match(/^选歌\s*(\d{1,3})$/)
  if (m) return { kind: 'pick', index: num(m[1], 0) }
  m = t.match(/^点歌页\s*(\d{1,2})$/)
  if (m) return { kind: 'page', page: num(m[1], 1) }
  m = t.match(/^(?:队列|播放队列|播放列表)(?:\s+(\d{1,2}))?$/)
  if (m) return { kind: 'queue', page: num(m[1], 1) }
  if (/^切歌$/.test(t)) return { kind: 'next' }
  if (/^清空队列$/.test(t)) return { kind: 'clear' }
  m = t.match(/^取消点歌\s*(\d{1,3})$/)
  if (m) return { kind: 'cancel', index: num(m[1], 0) }

  m = t.match(/^(?:点歌|搜歌|搜索歌曲|找歌)\s+(.{1,40})$/)
  if (m) {
    const kw = str(m[1])
    if (!kw) return null
    if (/^(榜|排行|排行榜)$/.test(kw)) return { kind: 'rank' }
    return { kind: 'search', keyword: kw.slice(0, MAX_KEYWORD) }
  }
  return null
}

// ── 存储 ──────────────────────────────────────────────────
function baseScope(ctx) {
  return { ownerUserId: str(ctx.ownerUserId), botAppId: str(ctx.botAppId) }
}
function targetId(ctx) {
  return str(ctx.target || ctx.groupId || ctx.openid)
}
function targetType(ctx) {
  return str(ctx.targetType) === 'c2c' ? 'c2c' : 'group'
}
function cacheId(ctx) {
  return 'ssc_' + str(ctx.botAppId) + '_' + targetType(ctx) + '_' + targetId(ctx) + '_' + (str(ctx.openid) || 'anon')
}

async function readQueue(coll, ctx) {
  const q = Object.assign(baseScope(ctx), { groupId: targetId(ctx) })
  const rows = await coll(QUEUE_COLL).find(q).toArray()
  return rows
    .filter(function (r) { return r && r.status !== 'done' && r.status !== 'cancelled' })
    .sort(function (a, b) { return num(a.pos, 0) - num(b.pos, 0) || new Date(a.createdAt || 0) - new Date(b.createdAt || 0) })
}

async function saveCache(coll, ctx, keyword, list) {
  const id = cacheId(ctx)
  const doc = {
    ownerUserId: baseScope(ctx).ownerUserId,
    botAppId: baseScope(ctx).botAppId,
    targetType: targetType(ctx),
    groupId: targetId(ctx),
    userId: str(ctx.openid),
    keyword: keyword,
    list: list,
    createdAt: new Date()
  }
  try {
    await coll(CACHE_COLL).updateOne({ _id: id }, { $set: doc }, { upsert: true })
  } catch (e) { /* 缓存写失败不影响本次返回，只是下次得重搜 */ }
  return id
}

async function loadCache(coll, ctx) {
  let row = null
  try { row = await coll(CACHE_COLL).findOne({ _id: cacheId(ctx) }) } catch (e) { row = null }
  if (!row || !Array.isArray(row.list) || !row.list.length) return null
  const age = Date.now() - new Date(row.createdAt || 0).getTime()
  return { list: row.list, keyword: str(row.keyword), age: age, stale: !(age >= 0 && age <= CACHE_TTL_MS) }
}

// ── 卡片 ──────────────────────────────────────────────────
function navRow(page, pageCount) {
  const bs = []
  if (page > 1) bs.push(btn('⬅️ 上一页', '点歌页 ' + (page - 1)))
  if (page < pageCount) bs.push(btn('➡️ 下一页', '点歌页 ' + (page + 1)))
  bs.push(btn('🏠 主菜单', '菜单'))
  return bs
}

// 候选卡：list 为全量候选（已截到 MAX_PICK_TOTAL），page 为 1 基
function searchCard(keyword, list, page) {
  const all = Array.isArray(list) ? list : []
  const pageCount = Math.max(1, Math.ceil(all.length / PICK_PAGE))
  const p = Math.min(Math.max(1, num(page, 1)), pageCount)
  const start = (p - 1) * PICK_PAGE
  const end = Math.min(start + PICK_PAGE, all.length)
  const lines = ['🎵 **搜索「' + keyword + '」**' + (pageCount > 1 ? '（第 ' + p + '/' + pageCount + ' 页）' : ''), '']
  for (let i = start; i < end; i++) {
    const s = all[i] || {}
    const dur = fmtDur(s.duration)
    lines.push((i + 1) + '. ' + str(s.title) + (str(s.singer) ? ' - ' + str(s.singer) : '') + (dur ? '（' + dur + '）' : ''))
  }
  lines.push('')
  lines.push('👇 点序号入队（' + Math.round(CACHE_TTL_MS / 60000) + ' 分钟内有效）' + (pageCount > 1 ? '，点「下一页」看更多' : ''))
  const rows = []
  for (let i = start; i < end; i += PICK_COLS) {
    const row = []
    for (let j = i; j < Math.min(i + PICK_COLS, end); j++) row.push(btn(String(j + 1), '选歌 ' + (j + 1)))
    rows.push(row)
  }
  rows.push(navRow(p, pageCount))
  return { content: lines.join('\n'), keyboard: keyboard(rows.slice(0, 5)) }
}

function helpCard() {
  const lines = [
    '🎵 **点歌**',
    '',
    '点「🎵 点歌」只填好「点歌 」不发送，补上歌名再发即可；',
    '也可以直接发「点歌 歌名」。出候选后点序号入队。',
    '',
    '• 看队列：`队列`',
    '• 切歌：`切歌`',
    '• 取消自己点的：`取消点歌 序号`',
    '• 榜单：`点歌榜`',
    '',
    '👇 没想好点哪首？点下面「示例」先看看真实候选',
    '',
    '💡 队列按顺序自动推送，一首约 1 分钟；同一目标最多排 ' + QUEUE_LIMIT + ' 首'
  ]
  return {
    content: lines.join('\n'),
    keyboard: keyboard([
      [fillBtn('🎵 点歌'), btn('📋 播放队列', '队列'), btn('🏆 点歌榜', '点歌榜')],
      [btn('🌤 示例·晴天', '点歌 晴天'), btn('🌾 示例·稻香', '点歌 稻香'), btn('🌙 示例·后来', '点歌 后来')],
      [btn('⬅️ 返回互动娱乐', '菜单 互动娱乐'), btn('🏠 主菜单', '菜单')]
    ])
  }
}

function queueCard(queue, page) {
  const pageCount = Math.max(1, Math.ceil(queue.length / QUEUE_PAGE))
  const p = Math.min(Math.max(1, num(page, 1)), pageCount)
  const start = (p - 1) * QUEUE_PAGE
  const slice = queue.slice(start, start + QUEUE_PAGE)
  const lines = ['📋 **播放队列**（共 ' + queue.length + ' 首' + (pageCount > 1 ? ' · 第 ' + p + '/' + pageCount + ' 页' : '') + '）', '']
  if (!slice.length) {
    lines.push('（队列是空的，发「点歌 歌名」点一首）')
  } else {
    for (let i = 0; i < slice.length; i++) {
      const s = slice[i] || {}
      const n = start + i + 1
      const dur = fmtDur(s.duration)
      const who = str(s.nick)
      lines.push((n === 1 && s.status === 'playing' ? '▶️ ' : '') + n + '. ' + str(s.title) +
        (str(s.singer) ? ' - ' + str(s.singer) : '') + (dur ? '（' + dur + '）' : '') +
        (who ? ' — ' + who : ''))
    }
    lines.push('')
    lines.push('💡 「切歌」跳过当前；「取消点歌 序号」只取消自己点的')
  }
  const rows = [
    [btn('⏭️ 切歌', '切歌'), btn('🧹 清空队列', '清空队列'), fillBtn('🎵 点歌')],
    [btn('⬅️ 上页', '队列 ' + Math.max(1, p - 1)), btn('➡️ 下页', '队列 ' + Math.min(pageCount, p + 1)), btn('🏠 主菜单', '菜单')]
  ]
  return { content: lines.join('\n'), keyboard: keyboard(rows) }
}

function rankCard(list) {
  const lines = ['🏆 **点歌榜**', '']
  if (!list.length) lines.push('（还没有人点过歌）')
  else list.slice(0, 10).forEach(function (x, i) { lines.push((i + 1) + '. ' + x.name + ' ×' + x.count) })
  return {
    content: lines.join('\n'),
    keyboard: keyboard([
      [fillBtn('🎵 点歌'), btn('📋 播放队列', '队列'), btn('🏠 主菜单', '菜单')]
    ])
  }
}

// ── 分支实现 ──────────────────────────────────────────────
async function doSearch(coll, ctx, keyword, page, deps) {
  const search = deps.search || async function (kw) {
    const media = require('./actions/media')
    // 多源合并（netease/kuwo/migu）：单源只回 9 条，原唱常常排在第 10 位之后
    if (typeof media.searchSongCandidates === 'function') return await media.searchSongCandidates(kw)
    return await media.searchExternal('audio', kw, 1)
  }
  let r = null
  try { r = await search(keyword) } catch (e) { r = null }
  if (!r || !Array.isArray(r.list) || !r.list.length) {
    const why = (r && r.mock) ? '音源这次只回了演示数据，已拒绝采用' : '音源没有返回结果'
    return {
      content: '🎵 **搜索「' + keyword + '」**\n\n⚠️ 暂时搜不到这首歌：' + why + '。\n\n💡 换个关键词（歌名或歌手）再试一次',
      keyboard: keyboard([
        [fillBtn('🎵 重新点歌'), btn('📋 播放队列', '队列'), btn('🏠 主菜单', '菜单')]
      ]),
      source: 'song_card'
    }
  }
  if (r.mock) {
    return {
      content: '🎵 **搜索「' + keyword + '」**\n\n⚠️ 音乐搜索源暂时不可达，不能拿演示数据糊弄你。\n\n💡 请稍后再试，或先在软件里检查网络 / 音源',
      keyboard: keyboard([[fillBtn('🎵 重新点歌'), btn('🏠 主菜单', '菜单')]]),
      source: 'song_card'
    }
  }
  const list = r.list
    .filter(function (x) { return x && str(x.title) && !/example\.invalid/i.test(str(x.url)) })
    .slice(0, MAX_PICK_TOTAL)
    .map(function (x) {
      return {
        title: str(x.title), singer: str(x.artist || x.singer),
        songId: str(x.songId), source: str(x.source),
        duration: num(x.duration, 0), cover: str(x.cover)
      }
    })
  if (!list.length) {
    return {
      content: '🎵 **搜索「' + keyword + '」**\n\n⚠️ 没搜到可用的曲目（结果里没有完整歌名）。\n\n💡 换个歌名或歌手再试',
      keyboard: keyboard([[fillBtn('🎵 重新点歌'), btn('🏠 主菜单', '菜单')]]),
      source: 'song_card'
    }
  }
  await saveCache(coll, ctx, keyword, list)
  return Object.assign(searchCard(keyword, list, page || 1), { source: 'song_card', data: { keyword: keyword, total: list.length } })
}

async function doPage(coll, ctx, page) {
  const cache = await loadCache(coll, ctx)
  if (!cache) {
    return {
      content: '⌛ 候选列表已经过期了（只保留 ' + Math.round(CACHE_TTL_MS / 60000) + ' 分钟）。\n\n💡 重新发「点歌 歌名」即可刷新',
      keyboard: keyboard([[fillBtn('🎵 重新点歌'), btn('🏠 主菜单', '菜单')]]),
      source: 'song_card'
    }
  }
  if (cache.stale) {
    return {
      content: '⌛ 这份候选列表是 ' + Math.round(cache.age / 60000) + ' 分钟前搜的，序号可能已经不准了。\n\n💡 请重新发「点歌 ' + cache.keyword + '」',
      keyboard: keyboard([[fillBtn('🎵 重新点歌'), btn('🏠 主菜单', '菜单')]]),
      source: 'song_card'
    }
  }
  return Object.assign(searchCard(cache.keyword, cache.list, page), { source: 'song_card' })
}

async function doPick(coll, ctx, index, deps) {
  const cache = await loadCache(coll, ctx)
  if (!cache) {
    return {
      content: '⌛ 没有可用的候选列表（可能已过期）。\n\n💡 先发「点歌 歌名」搜一次，再点序号',
      keyboard: keyboard([[fillBtn('🎵 点歌'), btn('🏠 主菜单', '菜单')]]),
      source: 'song_card'
    }
  }
  if (cache.stale) {
    return {
      content: '⌛ 这份候选列表是 ' + Math.round(cache.age / 60000) + ' 分钟前搜的，序号可能已经不准了。\n\n💡 请重新发「点歌 ' + cache.keyword + '」',
      keyboard: keyboard([[fillBtn('🎵 重新点歌'), btn('🏠 主菜单', '菜单')]]),
      source: 'song_card'
    }
  }
  const list = cache.list
  const idx = num(index, 0)
  if (!(idx >= 1) || idx > list.length) {
    return {
      content: '⚠️ 这份列表只有 ' + list.length + ' 首，请点 1~' + list.length + ' 的序号。\n\n💡 重新发「点歌 ' + cache.keyword + '」可刷新候选',
      keyboard: keyboard([[fillBtn('🎵 重新点歌'), btn('🏠 主菜单', '菜单')]]),
      source: 'song_card'
    }
  }
  const song = list[idx - 1]
  const queue = await readQueue(coll, ctx)
  const dup = queue.filter(function (r) { return norm(r.title) === norm(song.title) && norm(r.singer) === norm(song.singer) })[0]
  if (dup) {
    return {
      content: 'ℹ️ ' + quote(song.title) + '已经在队列里了（第 ' + (queue.indexOf(dup) + 1) + ' 位），不重复排队。\n\n💡 发「队列」看排队情况',
      keyboard: keyboard([
        [btn('📋 播放队列', '队列'), fillBtn('🎵 再点一首'), btn('🏠 主菜单', '菜单')]
      ]),
      source: 'song_card'
    }
  }
  if (queue.length >= QUEUE_LIMIT) {
    return {
      content: '⚠️ 队列已满（上限 ' + QUEUE_LIMIT + ' 首），先等播放或让管理员「清空队列」。',
      keyboard: keyboard([[btn('📋 播放队列', '队列'), btn('🏠 主菜单', '菜单')]]),
      source: 'song_card'
    }
  }
  const maxPos = queue.reduce(function (m, r) { return Math.max(m, num(r.pos, 0)) }, 0)
  // 🚨 统一积分扣费（2026-11-19）：点歌入队消耗 song_pick 配置积分，不足如实拒绝（fail-closed）；
  //    扣费在入队之前 —— 绝不出现「歌排上了、分没扣到」的半截状态。配置为 0 或匿名路径不扣。
  let costNote = ''
  const songCost = await hub.getCost(coll, str(ctx.botAppId), 'song_pick')
  if (songCost > 0 && str(ctx.openid) && str(ctx.openid) !== 'anon') {
    const pr = await hub.spend(coll, str(ctx.botAppId), str(ctx.openid), str(ctx.nick), songCost,
      '点歌入队', { src: 'song', groupId: targetId(ctx), refId: song.songId || song.title })
    if (!pr.ok) {
      return {
        content: '⚠️ ' + pr.message + '\n\n💡 发「签到」赚积分：每日签到 / 群签到 / 官方广告奖励都行',
        keyboard: keyboard([[btn('✅ 每日签到', '签到'), btn('💰 我的积分', '我的积分')], [btn('🏠 主菜单', '菜单')]]),
        source: 'song_card'
      }
    }
    costNote = '\n💰 本次点歌消耗 ' + songCost + ' 积分（余额 ' + pr.balance + '）'
  }
  const id = 'sq_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
  const doc = Object.assign(baseScope(ctx), {
    _id: id, id: id,
    groupId: targetId(ctx), targetType: targetType(ctx),
    title: song.title, singer: song.singer, songId: song.songId, source: song.source,
    duration: song.duration, cover: song.cover,
    by: str(ctx.openid), nick: str(ctx.nick),
    pos: maxPos + 1, status: 'queued', createdAt: new Date()
  })
  try {
    await coll(QUEUE_COLL).insertOne(doc)
  } catch (e) {
    // 同 _id 撞车（同一毫秒连点）时换一个 id 重试一次
    doc._id = 'sq_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
    doc.id = doc._id
    try { await coll(QUEUE_COLL).insertOne(doc) } catch (e2) {
      return {
        content: '⚠️ 入队失败：写库没成功，请稍后再点一次。',
        keyboard: keyboard([[btn('📋 播放队列', '队列'), btn('🏠 主菜单', '菜单')]]),
        source: 'song_card'
      }
    }
  }
  const after = await readQueue(coll, ctx)
  const ahead = Math.max(0, after.findIndex(function (r) { return r._id === doc._id }))
  const eta = ahead > 0 ? ('前面还有 ' + ahead + ' 首，约 ' + ahead + ' 分钟后推送') : '马上就会推送（约 1 分钟内）'
  const lines = [
    '✅ **' + quote(song.title) + '已入队**' + (song.singer ? ' - ' + song.singer : ''),
    '',
    '🎵 第 ' + (ahead + 1) + ' 位 · ' + eta,
    costNote,
    '',
    '💡 发「队列」看排队情况'
  ]
  return {
    content: lines.join('\n'),
    keyboard: keyboard([
      [btn('📋 播放队列', '队列'), fillBtn('🎵 再点一首'), btn('⏭️ 切歌', '切歌')],
      [btn('🏠 主菜单', '菜单')]
    ]),
    source: 'song_card',
    data: { id: doc._id, title: song.title, queueSize: after.length, queueAhead: ahead }
  }
}

async function doQueue(coll, ctx, page) {
  const queue = await readQueue(coll, ctx)
  return Object.assign(queueCard(queue, page), { source: 'song_card', data: { total: queue.length } })
}

async function doNext(coll, ctx) {
  const queue = await readQueue(coll, ctx)
  const head = queue[0]
  if (!head) {
    return {
      content: '🎵 播放队列是空的，没有可切的歌。\n\n💡 发「点歌 歌名」点一首',
      keyboard: keyboard([[fillBtn('🎵 点歌'), btn('🏠 主菜单', '菜单')]]),
      source: 'song_card'
    }
  }
  try {
    await coll(QUEUE_COLL).updateOne({ _id: head._id }, { $set: { status: 'done', playedAt: new Date() } })
  } catch (e) {
    return {
      content: '⚠️ 切歌没写成功，请稍后再试。',
      keyboard: keyboard([[btn('📋 播放队列', '队列'), btn('🏠 主菜单', '菜单')]]),
      source: 'song_card'
    }
  }
  const rest = queue.slice(1)
  const lines = ['⏭️ 已切过' + quote(head.title), '']
  lines.push(rest[0] ? ('▶️ 下一首：' + quote(rest[0].title) + (str(rest[0].singer) ? ' - ' + str(rest[0].singer) : '')) : '（队列已空）')
  lines.push('')
  lines.push('💡 剩余 ' + rest.length + ' 首')
  return {
    content: lines.join('\n'),
    keyboard: keyboard([
      [btn('📋 播放队列', '队列'), fillBtn('🎵 点歌'), btn('🏠 主菜单', '菜单')]
    ]),
    source: 'song_card',
    data: { played: str(head.title), next: rest[0] ? str(rest[0].title) : '', remaining: rest.length }
  }
}

async function doCancel(coll, ctx, index) {
  const queue = await readQueue(coll, ctx)
  const idx = num(index, 0)
  if (!(idx >= 1) || idx > queue.length) {
    return {
      content: '⚠️ 队列里没有第 ' + idx + ' 首（当前共 ' + queue.length + ' 首）。',
      keyboard: keyboard([[btn('📋 播放队列', '队列'), btn('🏠 主菜单', '菜单')]]),
      source: 'song_card'
    }
  }
  const row = queue[idx - 1]
  const me = str(ctx.openid)
  if (str(row.by) && me && str(row.by) !== me) {
    return {
      content: '⚠️ 第 ' + idx + ' 首是' + (str(row.nick) ? '「' + str(row.nick) + '」' : '别人') + '点的，只能取消自己点的。',
      keyboard: keyboard([[btn('📋 播放队列', '队列'), btn('🏠 主菜单', '菜单')]]),
      source: 'song_card'
    }
  }
  try {
    await coll(QUEUE_COLL).updateOne({ _id: row._id }, { $set: { status: 'cancelled', cancelledAt: new Date() } })
  } catch (e) {
    return {
      content: '⚠️ 取消失败：写库没成功，请稍后再试。',
      keyboard: keyboard([[btn('📋 播放队列', '队列'), btn('🏠 主菜单', '菜单')]]),
      source: 'song_card'
    }
  }
  return {
    content: '🗑️ 已取消' + quote(row.title) + '\n\n💡 队列还剩 ' + (queue.length - 1) + ' 首',
    keyboard: keyboard([[btn('📋 播放队列', '队列'), fillBtn('🎵 点歌'), btn('🏠 主菜单', '菜单')]]),
    source: 'song_card'
  }
}

async function doClear(coll, ctx) {
  const q = Object.assign(baseScope(ctx), { groupId: targetId(ctx) })
  let n = 0
  try {
    const r = await coll(QUEUE_COLL).deleteMany(q)
    n = num(r && r.deletedCount, 0)
  } catch (e) {
    return {
      content: '⚠️ 清空失败：写库没成功，请稍后再试。',
      keyboard: keyboard([[btn('📋 播放队列', '队列'), btn('🏠 主菜单', '菜单')]]),
      source: 'song_card'
    }
  }
  return {
    content: '🧹 播放队列已清空（' + n + ' 首）',
    keyboard: keyboard([[fillBtn('🎵 点歌'), btn('🏠 主菜单', '菜单')]]),
    source: 'song_card'
  }
}

async function doRank(coll, ctx) {
  const q = Object.assign(baseScope(ctx), { groupId: targetId(ctx) })
  let rows = []
  try { rows = await coll(QUEUE_COLL).find(q).toArray() } catch (e) { rows = [] }
  const by = {}
  for (const r of rows) {
    if (r.status === 'cancelled') continue
    const k = str(r.nick) || '匿名'
    by[k] = (by[k] || 0) + 1
  }
  const list = Object.keys(by).map(function (k) { return { name: k, count: by[k] } })
    .sort(function (a, b) { return b.count - a.count })
  return Object.assign(rankCard(list), { source: 'song_card', data: { list: list } })
}

/**
 * 主入口。命中返回 { content, keyboard, source, data }，否则 null（让原链路接管）。
 * ctx: { ownerUserId, botAppId, groupId|target, targetType, openid, nick }
 * deps: { search } 仅测试注入用，生产不传。
 */
async function resolve(db, text, ctx, deps) {
  const it = intentOf(text)
  if (!it) return null
  if (!db || typeof db.collection !== 'function') return null
  const c = ctx || {}
  if (!baseScope(c).botAppId) return null       // 没有 bot 归属：不读不写
  const coll = function (n) { return db.collection(n) }
  const d = deps || {}

  if (it.kind === 'help') return Object.assign(helpCard(), { source: 'song_card' })
  if (it.kind === 'rank') return await doRank(coll, c)
  if (it.kind === 'search') return await doSearch(coll, c, it.keyword, 1, d)
  if (it.kind === 'page') return await doPage(coll, c, it.page)
  if (it.kind === 'pick') return await doPick(coll, c, it.index, d)
  if (it.kind === 'queue') return await doQueue(coll, c, it.page)
  if (it.kind === 'next') return await doNext(coll, c)
  if (it.kind === 'cancel') return await doCancel(coll, c, it.index)
  if (it.kind === 'clear') return await doClear(coll, c)
  return null
}

module.exports = {
  QUEUE_COLL, CACHE_COLL, PICK_PAGE, PICK_COLS, QUEUE_PAGE, CACHE_TTL_MS, QUEUE_LIMIT, MAX_PICK_TOTAL,
  num, fmtDur, norm, intentOf, searchCard, helpCard, queueCard, rankCard,
  readQueue, cacheId, loadCache, saveCache, resolve
}
