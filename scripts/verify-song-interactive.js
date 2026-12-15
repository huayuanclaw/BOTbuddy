#!/usr/bin/env node
/**
 * 点歌交互卡守卫（桌面端）
 * ─────────────────────────────────────────────────────────────
 * 锁死主人 2026-11-17 的需求：「点歌功能升级（对齐小程序 pages/music/index）」。
 * 事故背景：QQ 里发「点歌 猫和老鼠」只回一段纯文本歌单，**下面没有任何按钮**，
 * 用户只能干看着；grouptool 的 handleSong 又只认本地 8 首种子，搜不到真实曲目。
 *
 * 断言分组：
 *   A 口令识别：点歌 / 点歌 <歌名> / 点歌榜 / 选歌 N / 点歌页 N / 队列 / 切歌 / 清空 / 取消点歌
 *     —— 整串匹配，绝不误伤「菜单 互动娱乐」「真心话 历史」；「点歌榜」不得被当成搜「榜」
 *   B 候选卡几何：9 首/页（3 列 × 3 行）、绝对序号不漂移、≤5 行 ≤3 列、按钮 data 与口令同源
 *   C 真落库（隔离 botAppId）：入队字段齐全 / 重复不排队 / 越界如实 / 缓存过期提示重搜 /
 *     只能取消自己点的 / 队列上限
 *   D 网关接线：真数据卡在模板链之后（用户自定义优先）、在群工具 dispatch 之前；
 *     按钮回调链也接了点歌（否则点了没反应）
 *   E 推送：卡片有封面尺寸、正文无裸链、拿不到 songmid 不挂按钮；只消费「有目标 + 2 小时内」的歌；
 *     调度器真的每分钟跑这一步
 *   F 变异翻红：列数改成 5 / 删掉「点歌榜」前置判定 → 必须变红
 */
'use strict'

const path = require('path')
const fs = require('fs')
const ROOT = path.resolve(__dirname, '..')
const MOD = path.join(ROOT, 'server/src/songCard.js')
const PUSH = path.join(ROOT, 'server/src/actions/songPush.js')

function fresh(mod) {
  delete require.cache[require.resolve(mod)]
  return require(mod)
}
const S = fresh(MOD)
const P = fresh(PUSH)

let pass = 0
const fails = []
function ok(name, cond, extra) {
  if (cond) { pass++; return true }
  fails.push(name + (extra ? ' → ' + extra : ''))
  return false
}

// ── A. 口令识别 ───────────────────────────────────────────
const I = (t) => S.intentOf(t)
ok('A1 点歌 → 帮助卡', I('点歌') && I('点歌').kind === 'help')
ok('A2 点歌 稻香 → 搜索', I('点歌 稻香') && I('点歌 稻香').kind === 'search' && I('点歌 稻香').keyword === '稻香')
ok('A3 点歌榜 → 榜单（不能被当成搜「榜」）', I('点歌榜') && I('点歌榜').kind === 'rank', JSON.stringify(I('点歌榜')))
ok('A4 选歌 3 → 入队第 3 首', I('选歌 3') && I('选歌 3').kind === 'pick' && I('选歌 3').index === 3)
ok('A5 点歌页 2 → 翻页', I('点歌页 2') && I('点歌页 2').kind === 'page' && I('点歌页 2').page === 2)
ok('A6 队列 / 播放队列 / 队列 2', I('队列').kind === 'queue' && I('播放队列').kind === 'queue' && I('队列 2').page === 2)
ok('A7 切歌', I('切歌') && I('切歌').kind === 'next')
ok('A8 清空队列', I('清空队列') && I('清空队列').kind === 'clear')
ok('A9 取消点歌 2', I('取消点歌 2') && I('取消点歌 2').kind === 'cancel' && I('取消点歌 2').index === 2)
ok('A10 不误伤：菜单 / 真心话历史 / 帮助 / 抽卡', !I('菜单 互动娱乐') && !I('真心话 历史') && !I('帮助') && !I('抽卡'),
  JSON.stringify([I('菜单 互动娱乐'), I('真心话 历史'), I('帮助'), I('抽卡')]))
ok('A11 @ 前缀清洗后仍命中', I('<@!8D04C8D4> 点歌 晴天') && I('<@!8D04C8D4> 点歌 晴天').keyword === '晴天')
ok('A12 空串 / 空白 → null', !I('') && !I('   '))

// ── B. 候选卡几何 ─────────────────────────────────────────
const fakeList = []
for (let i = 1; i <= 10; i++) fakeList.push({ title: '歌' + i, singer: '歌手' + i, duration: 60 + i, songId: 's' + i, source: 'netease' })
const c1 = S.searchCard('测试', fakeList.slice(0, 9), 1)
const c2 = S.searchCard('测试', fakeList, 1)
const c3 = S.searchCard('测试', fakeList, 2)
const rowsOf = (c) => c.keyboard.content.rows
const btnsOf = (c) => [].concat.apply([], rowsOf(c).map(r => r.buttons))
ok('B1 9 首 1 页；10 首 2 页', c1.content.indexOf('（第 1/1 页）') < 0 && c2.content.indexOf('（第 1/2 页）') >= 0 && c3.content.indexOf('（第 2/2 页）') >= 0,
  c2.content.split('\n')[0] + ' / ' + c3.content.split('\n')[0])
ok('B2 第二页首项是第 10 首（绝对序号不漂移）', /10\. 歌10/.test(c3.content), c3.content.split('\n')[2])
const nums1 = btnsOf(c1).map(b => b.action.data).filter(d => /^选歌 /.test(d))
const nums3 = btnsOf(c3).map(b => b.action.data).filter(d => /^选歌 /.test(d))
ok('B3 第一页数字钮 1~9', nums1.join(',') === '选歌 1,选歌 2,选歌 3,选歌 4,选歌 5,选歌 6,选歌 7,选歌 8,选歌 9', nums1.join(','))
ok('B4 第二页数字钮只 10（不出现 1~9）', nums3.join(',') === '选歌 10', nums3.join(','))
ok('B5 每行 ≤3 钮、总行 ≤5', [c1, c2, c3].every(c => rowsOf(c).every(r => r.buttons.length <= 3) && rowsOf(c).length <= 5),
  [c1, c2, c3].map(c => rowsOf(c).length + '行/' + Math.max.apply(null, rowsOf(c).map(r => r.buttons.length)) + '列').join(' '))
ok('B6 首页无「上一页」、末页无「下一页」',
  btnsOf(c2).every(b => b.render_data.label.indexOf('上一页') < 0) &&
  btnsOf(c3).every(b => b.render_data.label.indexOf('下一页') < 0))
ok('B7 翻页按钮 data = 点歌页 N', btnsOf(c2).some(b => b.action.data === '点歌页 2') && btnsOf(c3).some(b => b.action.data === '点歌页 1'))
ok('B8 每张卡都有主菜单出口', [c1, c2, c3].every(c => btnsOf(c).some(b => b.action.data === '菜单')))
ok('B9 条目带时长', /1\. 歌1 - 歌手1（1:01）/.test(c1.content), c1.content.split('\n')[2])
// B10/B11：主人 2026-11-17 明确要求——点「🎵 点歌」**不直接发送**，
// 只把 `点歌 ` 前缀填进输入框，等补完歌名自己发（enter:false + 尾随空格 = 填框按钮约定）。
const helpBtns = btnsOf(S.helpCard())
const fillBtns = helpBtns.filter(b => /点歌/.test(b.render_data.label) && /^点歌\s*$/.test(String(b.action.data)))
ok('B10 「🎵 点歌」是填框钮：data=点歌␣ 且 enter:false',
  fillBtns.length === 1 && fillBtns[0].action.data === '点歌 ' && fillBtns[0].action.enter === false,
  JSON.stringify(fillBtns.map(b => ({ d: b.action.data, e: b.action.enter }))))
const allCards = [S.helpCard(), c1, c2, S.queueCard(fakeList.slice(0, 3), 1), S.rankCard([])]
ok('B11 点歌各卡不再有「裸点歌」按钮（点了只发两个字）',
  allCards.every(c => btnsOf(c).every(b => String(b.action.data) !== '点歌')))
ok('B12 帮助卡示例按钮仍点击即发（enter:true，真搜）',
  btnsOf(S.helpCard()).filter(b => /^点歌 \S/.test(String(b.action.data))).length === 3 &&
  btnsOf(S.helpCard()).filter(b => /^点歌 \S/.test(String(b.action.data))).every(b => b.action.enter === true))

// ── C/D/E 需要真库与源码，异步收尾 ─────────────────────────
;(async function () {
  let MongoClient = null
  try { MongoClient = require(path.join(ROOT, 'server/node_modules/mongodb')).MongoClient } catch (e) { MongoClient = null }

  if (MongoClient) {
    const TAG = '__SONG_GUARD__'
    let cli = null, db = null
    try {
      cli = new MongoClient('mongodb://127.0.0.1:27017', { serverSelectionTimeoutMS: 2500 })
      await cli.connect()
      db = cli.db('botbuddy')
      await db.command({ ping: 1 })
    } catch (e) {
      console.log('  · MongoDB 未启动，跳过 C 段落库实测')
      db = null
      try { if (cli) await cli.close() } catch (e2) { /* ignore */ }
    }
    if (db) {
      const ctx = { ownerUserId: 'u_guard', botAppId: TAG, groupId: 'g_guard', targetType: 'group', openid: 'u_guard', nick: '守卫' }
      const list = [{ title: '晴天', singer: '周杰伦', songId: '186016', source: 'netease', duration: 269, cover: 'https://p1.music.126.net/a.jpg' }]
      const deps = { search: async () => ({ list: list, mock: false, sources: ['netease'] }) }
      // 统一积分（2026-11-19）后点歌入队要扣 song_pick 分：守卫账号先充值准备金，
      // 否则 fail-closed 拒绝入队、C3 doc 为 null 直接崩（守卫滞后于实现须同批修）。
      const hubG = fresh(path.join(ROOT, 'server/src/pointsHub.js'))
      await db.collection('points_accounts').deleteMany({ botAppId: TAG })
      await db.collection('points_ledger').deleteMany({ botAppId: TAG })
      await hubG.earn((n) => db.collection(n), TAG, ctx.openid, '守卫', 1000, '守卫准备金', { src: 'guard_seed' })
      try {
        let r = await S.resolve(db, '点歌 晴天', ctx, deps)
        ok('C1 搜索卡带数字钮', btnsOf(r).some(b => b.action.data === '选歌 1'), r.content.split('\n')[0])

        r = await S.resolve(db, '选歌 1', ctx, deps)
        ok('C2 点序号真入队', /已入队/.test(r.content) && /第 1 位/.test(r.content), r.content.split('\n')[0])
        const doc = await db.collection('song_queue').findOne({ botAppId: TAG })
        ok('C3 队列文档字段齐全（歌名/歌手/songId/时长/封面/目标/点歌人）',
          !!doc && doc.title === '晴天' && doc.singer === '周杰伦' && doc.songId === '186016' &&
          Number(doc.duration) === 269 && !!doc.cover && doc.groupId === 'g_guard' && doc.nick === '守卫',
          doc && JSON.stringify({ t: doc.title, s: doc.singer, id: doc.songId, d: doc.duration, g: doc.groupId }))
        ok('C4 状态是 queued 且带 pos', !!doc && doc.status === 'queued' && Number(doc.pos) === 1, doc && doc.status + '/' + doc.pos)
        const seedCost = await hubG.getCost((n) => db.collection(n), TAG, 'song_pick')
        const accAfter = await db.collection('points_accounts').findOne({ botAppId: TAG })
        ok('C2b 点歌入队真扣统一积分（song_pick，余额快照一致）',
          !!accAfter && accAfter.points === 1000 - seedCost, accAfter && (accAfter.points + ' / 应为 ' + (1000 - seedCost)))

        r = await S.resolve(db, '选歌 1', ctx, deps)
        ok('C5 重复点同一首不重复排队', /已经在队列里/.test(r.content), r.content.split('\n')[0])

        r = await S.resolve(db, '选歌 9', ctx, deps)
        ok('C6 越界序号如实提示', /只有 1 首/.test(r.content), r.content.split('\n')[0])

        r = await S.resolve(db, '队列', ctx)
        ok('C7 队列卡显示点歌人与时长', /晴天 - 周杰伦（4:29）/.test(r.content) && /守卫/.test(r.content), r.content)

        // 取消：别人点的不能取消
        await db.collection('song_queue').insertOne({
          _id: 'sq_other', id: 'sq_other', ownerUserId: 'u_guard', botAppId: TAG, groupId: 'g_guard',
          title: '别人的歌', singer: '', pos: 2, status: 'queued', by: 'u_other', nick: '别人', createdAt: new Date()
        })
        r = await S.resolve(db, '取消点歌 2', ctx)
        ok('C8 只能取消自己点的', /只能取消自己点的/.test(r.content), r.content.split('\n')[0])
        r = await S.resolve(db, '取消点歌 1', ctx)
        const cancelled = await db.collection('song_queue').findOne({ _id: doc._id })
        ok('C9 取消自己点的真写库', /已取消/.test(r.content) && cancelled && cancelled.status === 'cancelled', r.content.split('\n')[0])

        // 上限
        const bulk = []
        for (let i = 0; i < S.QUEUE_LIMIT; i++) bulk.push({ _id: 'sq_bulk_' + i, id: 'sq_bulk_' + i, ownerUserId: 'u_guard', botAppId: TAG, groupId: 'g_guard', title: 'X' + i, singer: '', pos: 100 + i, status: 'queued', createdAt: new Date() })
        await db.collection('song_queue').insertMany(bulk)
        r = await S.resolve(db, '选歌 1', ctx, deps)
        ok('C10 队列满时如实拒绝', /队列已满/.test(r.content), r.content.split('\n')[0])
        await db.collection('song_queue').deleteMany({ botAppId: TAG })

        // 音源只回演示数据 → 拒绝，绝不糊弄
        r = await S.resolve(db, '点歌 测试', ctx, { search: async () => ({ list: [{ title: '演示', url: 'https://example.invalid/x.mp3' }], mock: true }) })
        ok('C11 演示数据一律拒绝', /演示数据/.test(r.content), r.content.split('\n')[2])
        // 搜不到
        r = await S.resolve(db, '点歌 测试', ctx, { search: async () => ({ list: [], mock: false }) })
        ok('C12 搜不到如实说明', /搜不到/.test(r.content), r.content.split('\n')[2])

        // 缓存过期
        await db.collection('song_search_cache').updateOne(
          { _id: S.cacheId(ctx) },
          { $set: { createdAt: new Date(Date.now() - (S.CACHE_TTL_MS + 60000)) } }
        )
        r = await S.resolve(db, '点歌页 2', ctx)
        ok('C13 缓存过期提示重搜（不拿旧序号误导）', /过期|分钟前搜的/.test(r.content), r.content.split('\n')[0])

        // 无 db / 无 botAppId → 让原链路接管
        ok('C14 无数据库 → null', (await S.resolve(null, '点歌 晴天', ctx)) === null)
        ok('C15 无 botAppId → null（不写无主账）', (await S.resolve(db, '点歌 晴天', { ownerUserId: 'u_guard', botAppId: '' })) === null)
        ok('C16 非点歌口令 → null', (await S.resolve(db, '菜单 互动娱乐', ctx)) === null)
      } finally {
        try { await db.collection('song_queue').deleteMany({ botAppId: TAG }) } catch (e) { /* ignore */ }
        try { await db.collection('song_search_cache').deleteMany({ botAppId: TAG }) } catch (e) { /* ignore */ }
        try { await db.collection('points_accounts').deleteMany({ botAppId: TAG }) } catch (e) { /* ignore */ }
        try { await db.collection('points_ledger').deleteMany({ botAppId: TAG }) } catch (e) { /* ignore */ }
        try { await cli.close() } catch (e) { /* ignore */ }
      }
    }
  }

  // ── D. 网关接线 ─────────────────────────────────────────
  const gw = fs.readFileSync(path.join(ROOT, 'server/src/qqGateway.js'), 'utf8')
  ok('D1 网关 require songCard', /const songCard = require\('\.\/songCard'\)/.test(gw))
  const iTpl = gw.indexOf('replyCatalog.lookupTemplate(db, replyCatalog.normalize(content)')
  const iSong = gw.indexOf('songCard.intentOf(content)')
  const iGt = gw.indexOf("actions.dispatch('grouptool/dispatch'")
  ok('D2 点歌卡在模板链之后（用户自定义优先）', iTpl > 0 && iSong > iTpl, iTpl + ' / ' + iSong)
  ok('D3 点歌卡在群工具 dispatch 之前', iSong > 0 && iGt > 0 && iSong < iGt, iSong + ' / ' + iGt)
  ok('D4 只在内置默认 / 未命中时才接管', /replySource === 'builtin_default'/.test(gw.slice(iSong, iSong + 120)), gw.slice(iSong, iSong + 120))
  ok('D5 归属按 botAppId（historyScope）', gw.slice(iSong - 400, iSong + 200).indexOf('historyScope(db, cred.appId)') >= 0)
  ok('D6 命中后挂 replySource / 键盘', /replySource = songR\.source/.test(gw) && /keyboardLib\.toOfficial\(songR\.keyboard\)/.test(gw))
  const iResolveSong = gw.indexOf('songCard.resolve(ddb, resolvedText')
  const iCatalogResolve = gw.indexOf('return replyCatalog.resolve(resolvedText, ddb, cctx)')
  ok('D7 按钮回调链也走点歌（否则点了没反应）', iResolveSong > 0 && iCatalogResolve > iResolveSong, iResolveSong + ' / ' + iCatalogResolve)

  // ── E. 推送 ─────────────────────────────────────────────
  const card = P.buildCard({ title: '晴天', singer: '周杰伦', nick: '小明', cover: 'http://p1.music.126.net/a.jpg' }, 2, 'https://y.qq.com/n/ryqq/songDetail/abc')
  ok('E1 封面片段带显式尺寸（手机端才会显示）', /!\[封面 #300px #300px\]\(https:\/\/p1\.music\.126\.net\/a\.jpg\)/.test(card.markdown), card.markdown)
  ok('E2 标题 / 点歌人 / 剩余首数齐全', /《晴天》 - 周杰伦/.test(card.markdown) && /小明/.test(card.markdown) && /队列还有 2 首/.test(card.markdown))
  ok('E3 正文无裸链（链接只走按钮）', card.markdown.indexOf('y.qq.com') < 0)
  ok('E4 播放按钮是跳转类型（type=0）', !!(card.keyboard && card.keyboard.content.rows[0].buttons[0].action.type === 0))
  ok('E5 拿不到 songmid 就不挂按钮（绝不给死链）', P.buildCard({ title: 'x' }, 0, '').keyboard === null)
  ok('E6 已带书名号的歌名不再套一层', /\*\*《稻香》童声 - X\*\*/.test(P.buildCard({ title: '《稻香》童声', singer: 'X' }, 0, '').markdown), P.buildCard({ title: '《稻香》童声', singer: 'X' }, 0, '').markdown)

  const sch = fs.readFileSync(path.join(ROOT, 'server/src/scheduler.js'), 'utf8')
  ok('E7 调度器每分钟消费点歌队列', /want\('song'\)/.test(sch) && /actions\/songPush'\)\.scanDue/.test(sch))

  if (MongoClient) {
    let cli2 = null
    try {
      cli2 = new MongoClient('mongodb://127.0.0.1:27017', { serverSelectionTimeoutMS: 2000 })
      await cli2.connect()
      const db2 = cli2.db('botbuddy')
      await db2.command({ ping: 1 })
      const TAG = '__SONG_PUSH_GUARD__'
      try {
        await db2.collection('song_queue').insertMany([
          { _id: 'sq_g1', id: 'sq_g1', ownerUserId: 'u_guard', botAppId: TAG, groupId: 'g_push', targetType: 'group', title: 'A', pos: 1, status: 'queued', createdAt: new Date() },
          { _id: 'sq_g2', id: 'sq_g2', ownerUserId: 'u_guard', botAppId: TAG, groupId: '', targetType: 'group', title: '无目标', pos: 2, status: 'queued', createdAt: new Date() },
          { _id: 'sq_g3', id: 'sq_g3', ownerUserId: 'u_guard', botAppId: TAG, groupId: 'g_push', targetType: 'group', title: '三小时前', pos: 3, status: 'queued', createdAt: new Date(Date.now() - 3 * 3600 * 1000) }
        ])
        const plan = await P.scanDue((n) => db2.collection(n), { dryRun: true })
        const picked = (plan.details || []).map(d => d.title)
        ok('E8 只消费「有目标 + 2 小时内」的歌', picked.length === 1 && picked[0] === 'A', JSON.stringify(picked))
      } finally {
        try { await db2.collection('song_queue').deleteMany({ botAppId: TAG }) } catch (e) { /* ignore */ }
        try { await db2.collection('song_push_state').deleteMany({ botAppId: TAG }) } catch (e) { /* ignore */ }
        try { await cli2.close() } catch (e) { /* ignore */ }
      }
    } catch (e) { /* 无库跳过 */ }
  }

  // ── F. 变异翻红 ─────────────────────────────────────────
  const src = fs.readFileSync(MOD, 'utf8')
  // F1: 每行 5 个数字钮（旧云端列数）→ B5 应翻红
  try {
    const m = src.replace('const PICK_COLS = 3', 'const PICK_COLS = 5')
    ok('F1 变异锚点存在（列数）', m !== src)
    fs.writeFileSync(MOD, m)
    let red = false
    try {
      const M = fresh(MOD)
      red = M.searchCard('t', fakeList.slice(0, 9), 1).keyboard.content.rows.some(r => r.buttons.length > 3)
    } catch (e) { red = true }
    ok('F2 变异翻红：每行 5 钮', red)
  } finally {
    fs.writeFileSync(MOD, src)
    fresh(MOD)
  }
  // F2: 「点歌榜」前置判定被删 → A3 应翻红（被当成搜「榜」）
  try {
    const m = src.replace("  if (/^(点歌榜|点歌排行|点歌排行榜)$/.test(t)) return { kind: 'rank' }", '')
    ok('F3 变异锚点存在（点歌榜判定）', m !== src)
    fs.writeFileSync(MOD, m)
    let red = false
    try {
      const M = fresh(MOD)
      red = !M.intentOf('点歌榜') || M.intentOf('点歌榜').kind !== 'rank'
    } catch (e) { red = true }
    ok('F4 变异翻红：点歌榜被当成搜索', red)
  } finally {
    fs.writeFileSync(MOD, src)
    fresh(MOD)
  }

  console.log('[verify-song-interactive] pass=' + pass + ' fail=' + fails.length)
  if (fails.length) {
    for (const f of fails.slice(0, 40)) console.log('  ✗ ' + f)
    process.exit(1)
  }
})()
